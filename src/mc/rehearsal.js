/**
 * The rehearsal of a deploy on staging: before production is touched, the exact
 * commit is deployed to the staging environment and checked there.
 *
 * Everything that reaches the provider goes through `ops`
 * (`rehearsal-staging.js` runs memoro's own scripts; a test passes a fake):
 *
 *   state()            → { staging: { commit, migrations }, production: { migrations } }
 *   supports(sha)      → whether that tree's deploy script knows staging
 *   pause() purge() resume()
 *   restore(bookmarks) / bookmarks()
 *   deploy(sha, { pinsOut }) → { ok } | { ok: false, provider, step, reason, migration }
 *   migrate(sha, migrations) / rebuild(sha)
 *   check({ known, skip }) → { state: 'green' | 'red' | 'could-not-run', reason, green }
 *                        (`skip` and `green` are release check files, `release-checks.js`)
 *   close()
 *
 * `migrations` is `{ <database>: [<name>, …] }`, the names applied there.
 *
 * mc's own record is `runner/rehearsal.json`: whether the rehearsal binds yet,
 * whether a person has switched it off,
 * the desk's list of known schedule errors, the bookmarks kept when the last
 * release shipped, the last result, and a migration whose repair is waited for.
 */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { writeJsonAtomic } from './atomic-write.js';
import { readKeysDotenv } from './keys-dotenv.js';
import { processAlive } from './lease-owner.js';
import { readMainMends } from './main-repair.js';
import { realLock } from './runner-lock.js';

export const GREEN = 'green';
export const RED = 'red';
export const COULD_NOT_RUN = 'could-not-run';

/** D1 Time Travel reaches 30 days back; a bookmark older than this is not relied on. */
export const BOOKMARK_MAX_MS = 29 * 24 * 60 * 60 * 1000;

export const NOT_IN_USE_LINE = 'mc: staging is not in use yet — mc deploy --rehearse makes the first one';

/** Staging's own model keys, as memoro's `scripts/staging/provision.mjs` names them in mc-server's secret store. */
export const STAGING_KEYS = Object.freeze(['STAGING_OPENAI_API_KEY', 'STAGING_ANTHROPIC_API_KEY', 'STAGING_GOOGLE_AI_API_KEY']);

/** The names of staging's model keys the secret store lacks; a store that cannot be read lacks them all. */
export function missingStagingKeys(env = process.env) {
  let stored = {};
  try { stored = readKeysDotenv({ env, home: env.HOME }).values; } catch { /* none is there */ }
  return STAGING_KEYS.filter((name) => !stored[name]?.trim());
}

const short = (sha) => String(sha || '').slice(0, 7);

export function rehearsalPath(root) {
  return join(root, 'runner', 'rehearsal.json');
}

export function readRehearsal(root) {
  let record = {};
  try {
    const path = rehearsalPath(root);
    if (existsSync(path)) record = JSON.parse(readFileSync(path, 'utf8'));
  } catch { record = { unreadable: true }; }
  return { in_use: null, off: null, known_schedule_errors: [], bookmarks: null, last: null, blocked: null, running: null, ...record };
}

/** Read, change and write the record in one critical section. `change` returns the new record, or null to leave it. */
export function updateRehearsal(root, change, { lock = realLock } = {}) {
  return lock(root, () => {
    const current = readRehearsal(root);
    // A record that cannot be read is not overwritten: it holds the desk's list and the bookmarks.
    if (current.unreadable) throw new Error(`${rehearsalPath(root)} cannot be read`);
    const next = change(current);
    if (next) writeJsonAtomic(rehearsalPath(root), next);
    return next || current;
  }, { name: 'rehearsal', strict: true });
}

/** A person switches the rehearsal off, with why, or on again. On does not put it in use: the first green `--rehearse` does. */
export function switchRehearsal(root, { on, reason = null }, { now = () => new Date(), lock } = {}) {
  return updateRehearsal(root, (record) => ({ ...record, off: on ? null : { reason, at: now().toISOString() } }), { lock });
}

/**
 * Why no deploy is rehearsed now, or null when every deploy is: a person
 * switched it off, staging lacks its model keys, or no first green one has put
 * it in use. `{ why, line }`, the line as the terminal says it. Production is
 * never held by a rehearsal that stands down.
 */
export function rehearsalStandsDown(root, { env = process.env, missingKeys = missingStagingKeys } = {}) {
  const { off, in_use: inUse } = readRehearsal(root);
  if (off) return { why: 'off', line: `mc: the rehearsal is switched off since ${off.at.slice(0, 10)} (${off.reason}) — mc deploy --rehearsal on turns it on` };
  if (!inUse) return { why: 'not-in-use', line: NOT_IN_USE_LINE };
  const missing = missingKeys(env);
  if (missing.length) return { why: 'keys', line: `mc: not rehearsed: staging has no ${missing.join(', ')}` };
  return null;
}

/** The desk names a failed branch of the scheduled work as known, with why. A rehearsal never calls this. */
export function addKnownScheduleError(root, { name, reason }, { now = () => new Date(), lock } = {}) {
  return updateRehearsal(root, (record) => ({
    ...record,
    known_schedule_errors: [...record.known_schedule_errors.filter((known) => known.name !== name), { name, reason, at: now().toISOString() }],
  }), { lock });
}

/** The migration whose repair the next deploy waits for, or null once that repair has landed (or a person dropped it). */
export function migrationBlock(root, { mends = readMainMends } = {}) {
  const { blocked } = readRehearsal(root);
  if (!blocked) return null;
  const waiting = mends({ root, repo: 'memoro' })
    .filter((entry) => blocked.repair?.includes(entry.id) && entry.state !== 'landed' && entry.state !== 'dropped');
  // A repair that could not be queued holds the deploy too: nothing has repaired the migration.
  return !blocked.repair?.length || waiting.length ? blocked : null;
}

const sameCommit = (a, b) => Boolean(a && b) && (String(a).startsWith(b) || String(b).startsWith(a));

function sameMigrations(staging = {}, production = {}) {
  const names = new Set([...Object.keys(staging), ...Object.keys(production)]);
  return [...names].every((db) => {
    const here = new Set(staging[db] || []);
    const there = production[db] || [];
    return here.size === there.length && there.every((name) => here.has(name));
  });
}

class CouldNot extends Error {}

/** Deploy the live commit to staging while standing it at production's place; a fault at the provider ends the attempt. */
async function deployLive(ops, live) {
  const deployed = await ops.deploy(live, {});
  if (!deployed.ok && deployed.provider) throw new CouldNot(deployed.reason);
  return deployed;
}

/**
 * Staging is made to stand where production stands: the same commit and the
 * same applied migrations. Restored to the bookmarks of the last release when
 * they are young enough, else rebuilt.
 */
export async function startingPoint({ ops, live, bookmarks, say = () => {}, now = () => Date.now() }) {
  if (!live) throw new CouldNot('production\'s live commit is unknown');
  const stands = async () => {
    const state = await ops.state();
    return {
      same: sameCommit(state.staging.commit, live) && sameMigrations(state.staging.migrations, state.production.migrations),
      production: state.production.migrations,
    };
  };
  const first = await stands();
  if (first.same) return { how: 'as-it-stood' };
  // A tree without the staging target would deploy to production.
  if (!await ops.supports(live)) throw new CouldNot(`production's commit ${short(live)} has no staging target in its deploy script`);

  const kept = bookmarks && now() - Date.parse(bookmarks.at) < BOOKMARK_MAX_MS;
  if (kept) {
    say(`mc: staging differs from production — putting it back to the bookmarks of ${short(bookmarks.sha)} and deploying ${short(live)}`);
    await ops.pause();
    await ops.purge();
    await ops.restore(bookmarks.databases);
    // Refused when a Durable Object class changed since: that is the rebuild's case.
    if ((await deployLive(ops, live)).ok) {
      await ops.migrate(first.production);
      if ((await stands()).same) return { how: 'restored' };
    }
  }

  say(`mc: ${kept ? 'staging still differs from production' : 'no bookmark of staging younger than 29 days'} — rebuilding it at ${short(live)}`);
  await ops.rebuild(live);
  const deployed = await deployLive(ops, live);
  if (!deployed.ok) throw new CouldNot(`the live commit ${short(live)} could not be deployed to a rebuilt staging: ${deployed.reason}`);
  await ops.migrate(first.production);
  if (!(await stands()).same) throw new CouldNot(`staging rebuilt at ${short(live)} still differs from production`);
  return { how: 'rebuilt' };
}

const red = (step, reason, extra = {}) => ({ state: RED, step, reason, ...extra });

async function attempt({ ops, sha, live, record, say, now, pinsOut, skip }) {
  await startingPoint({ ops, live, bookmarks: record.bookmarks, say, now });
  const deployed = await ops.deploy(sha, { pinsOut });
  if (!deployed.ok) {
    if (deployed.provider) throw new CouldNot(deployed.reason);
    return red(deployed.step, deployed.reason, deployed.migration ? { migration: deployed.migration } : {});
  }
  const state = await ops.state();
  if (!sameCommit(state.staging.commit, sha)) return red('live version', `staging answers ${short(state.staging.commit) || 'nothing'}, not ${short(sha)}`);
  const missing = Object.entries(state.production.migrations)
    .flatMap(([db, names]) => names.filter((name) => !(state.staging.migrations[db] || []).includes(name)).map((name) => `${db}/${name}`));
  if (missing.length) return red('database', `not applied on staging: ${missing.join(', ')}`);
  // Turned on before the checks, also after a rehearsal that died while it was paused.
  await ops.resume();
  const checked = await ops.check({ known: record.known_schedule_errors.map(({ name }) => name), skip });
  if (checked.state === COULD_NOT_RUN) throw new CouldNot(checked.reason);
  if (checked.state !== GREEN) return red('checks', checked.reason);
  return { state: GREEN, ...(checked.green?.length ? { green: checked.green } : {}) };
}

/**
 * One rehearsal of `sha`, with production standing at `live`. A fault at the
 * provider is tried once more. One rehearsal runs at a time.
 */
export async function rehearse({
  ops, root, sha, live, say = () => {}, pinsOut = null, skip = [], now = () => Date.now(),
  alive = processAlive, pid = process.pid, lock,
}) {
  const began = now();
  const done = (result) => ({ sha, live, ...result, minutes: Math.round((now() - began) / 60000), at: new Date(now()).toISOString() });
  let other = null;
  let record;
  try {
    record = updateRehearsal(root, (current) => {
      if (current.running && current.running.pid !== pid && alive(current.running.pid)) { other = current.running; return null; }
      return { ...current, running: { pid, sha, started: new Date(began).toISOString() } };
    }, { lock });
  } catch (error) {
    return done({ state: COULD_NOT_RUN, reason: error.message });
  }
  if (other) return done({ state: COULD_NOT_RUN, reason: `a rehearsal of ${short(other.sha)} is running (pid ${other.pid})` });

  say(`mc: rehearsing ${short(sha)} on staging — production is not touched until it is green`);
  let result;
  try {
    for (let tries = 1; ; tries += 1) {
      try {
        result = await attempt({ ops, sha, live, record, say, now, pinsOut, skip });
        break;
      } catch (error) {
        const reason = error?.message || String(error);
        if (tries >= 2) { result = { state: COULD_NOT_RUN, reason: `${reason}, twice` }; break; }
        say(`mc: the rehearsal could not run: ${reason} — trying once more`);
      }
    }
  } finally {
    try { await ops.close?.(); } catch (error) { say(`mc: the deploy worktree was not put back after the rehearsal: ${error.message}`); }
  }
  const finished = done({ ...result, ...(result.state === GREEN && pinsOut && existsSync(pinsOut) ? { pins: pinsOut } : {}) });
  try {
    updateRehearsal(root, (current) => ({ ...current, running: null, last: finished }), { lock });
  } catch (error) { say(`mc: the rehearsal's result was not recorded: ${error.message}`); }
  return finished;
}

/** Staging's bookmarks are kept when production has shipped the commit the last rehearsal stood green on. */
export async function keepBookmarks({ ops, root, sha, now = () => new Date(), lock }) {
  const { last } = readRehearsal(root);
  if (last?.sha !== sha || last.state !== GREEN) return false;
  const databases = await ops.bookmarks();
  updateRehearsal(root, (record) => ({ ...record, bookmarks: { at: now().toISOString(), sha, databases } }), { lock });
  return true;
}

/** The first green `mc deploy --rehearse` is what makes the rehearsal bind. */
export function bindRehearsal(root, sha, { now = () => new Date(), lock } = {}) {
  return updateRehearsal(root, (record) => (record.in_use ? null : { ...record, in_use: { sha, at: now().toISOString() } }), { lock });
}

/** A rehearsal that did not stand green, shaped as a suite's red: the refusal and the repair that a red suite gets. */
export function rehearsalSuite(result) {
  return {
    name: 'rehearsal', state: RED, status: 1, output_path: result.output_path || null, sha: result.sha,
    verdict: [`${result.step}: ${result.reason}`], tail: `${result.step}: ${result.reason}`,
  };
}

/** The line a deploy says about how the rehearsal came out; the terminal and the page say the same words. */
export function outcomeLine(result, { ships = true } = {}) {
  const sha = short(result.sha);
  if (result.state === GREEN) return `mc: rehearsal of ${sha} green in ${result.minutes} min — ${ships ? 'deploying to production' : 'nothing is shipped'}`;
  if (result.state === COULD_NOT_RUN) {
    return `mc: rehearsal of ${sha} could not run: ${result.reason} — production unchanged; mc deploy tries again, mc deploy --without-rehearsal "<reason>" goes past it`;
  }
  const what = result.migration
    ? `migration ${result.migration} (${result.reason}) — production unchanged, the release is dropped and a repair is queued on main`
    : `${result.step === 'checks' ? result.reason : `${result.step} (${result.reason})`} — production unchanged, a repair is on its way`;
  return `mc: rehearsal of ${sha} red: ${what}`;
}
