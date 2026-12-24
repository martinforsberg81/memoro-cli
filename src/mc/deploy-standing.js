/**
 * The deploy that stands: a typed `mc deploy` with nothing green to ship, or
 * whose version the suites or the rehearsal refused. It waits on a round and
 * ships the version that round makes green. The runner carries it
 * (`standingStep`), so a closed terminal does not end it.
 *
 * The record (`<work root>/runner/deploy-standing.json`) holds the one standing
 * deploy and every refused version. A refused version is never picked again.
 *
 * At most once: every standing deploy has a holder of its own, and a deploys row
 * with it that is no refusal means the deployer was started — no second one is.
 */

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { basename, join } from 'node:path';

import { writeJsonAtomic } from './atomic-write.js';
import { readPreparation, recordLogPath } from './deploy-prepare.js';
import { classifyStop, readDeployMends, requestDeployRepair, requestHolder } from './deploy-repair.js';
import {
  abandonedRow, cameBackNever, closeAbandoned, DEPLOYED, deployAlive, deployLogPath, isTakeBackRow, readDeploys, REFUSED, withDeploysLock,
} from './deploys.js';
import { joinRound, readRounds, refuseRoundTest, releaseRound } from './full-round.js';
import { ROUND_REPO, ROUND_TESTS, roundLines, shortSha, testCount } from './full-round-record.js';
import { mcHome, workRoot } from './paths.js';
import { realLock } from './runner-lock.js';

export const STANDING_SCHEMA = 'mc-deploy-standing';
const REFUSED_KEPT = 50;
/** A refusal that says another run holds production: the standing deploy tries again. */
const BUSY = ['running', 'language', 'replaced'];
const STANDING_POLL_MS = 5000;

export const standingPath = (root) => join(root, 'runner', 'deploy-standing.json');

export function readStanding({ root = workRoot() } = {}) {
  let text;
  try { text = readFileSync(standingPath(root), 'utf8'); } catch (error) {
    if (error?.code === 'ENOENT') return { deploy: null, refused: [] };
    throw error;
  }
  const value = JSON.parse(text);
  if (value?.schema !== STANDING_SCHEMA || value.version !== 1 || !Array.isArray(value.refused)) throw new Error(`invalid standing deploy: ${standingPath(root)}`);
  return { deploy: value.deploy || null, refused: value.refused };
}

function updateStanding({ root, lock = realLock }, change) {
  return lock(root, () => {
    const record = readStanding({ root });
    const result = change(record);
    writeJsonAtomic(standingPath(root), {
      schema: STANDING_SCHEMA, version: 1, deploy: record.deploy, refused: record.refused.slice(-REFUSED_KEPT),
    }, { mode: 0o600 });
    return result;
  }, { name: 'deploy-standing', strict: true });
}

/** Whether a standing deploy is still to end. */
export const standingActive = (deploy) => deploy?.state === 'waiting' || deploy?.state === 'preparing';

export const refusedVersion = (record, sha) => record.refused.find((one) => one.sha === sha) || null;

/** What refused it, from a red preparation: the rehearsal's own word, or the red suites' names. */
export function refusalOf({ rehearsal = null, exercise = null }) {
  if (rehearsal?.state === 'red') {
    const why = rehearsal.migration ? `migration ${rehearsal.migration}`
      : rehearsal.step === 'checks' ? rehearsal.reason : `${rehearsal.step} (${rehearsal.reason})`;
    return { by: 'rehearsal', why };
  }
  return { by: 'suites', why: (exercise?.suites || []).filter((suite) => suite.state === 'red').map((suite) => suite.name).join(', ') || 'a red suite' };
}

export function recordRefusedVersion({ root, lock }, refusal) {
  updateStanding({ root, lock }, (record) => {
    record.refused = [...record.refused.filter((one) => one.sha !== refusal.sha), refusal];
  });
}

/** A schedule error the desk names as known was no fault: the versions the rehearsal refused on it may ship. Returns them. */
export function liftRehearsalRefusals({ root, lock }, name) {
  return updateStanding({ root, lock }, (record) => {
    const lifted = record.refused.filter((one) => one.by === 'rehearsal' && one.why.includes(name));
    record.refused = record.refused.filter((one) => !lifted.includes(one));
    return lifted.map((one) => one.sha);
  });
}

/** One line for the person, kept on the record; `patch` changes the deploy with it. */
function tell({ root, lock }, id, line, patch = {}) {
  return updateStanding({ root, lock }, (record) => {
    if (record.deploy?.id !== id) return null;
    if (line && record.deploy.lines.at(-1) !== line) record.deploy.lines.push(line);
    Object.assign(record.deploy, patch);
    if (patch.state && !standingActive(patch)) record.deploy.ended_at = new Date().toISOString();
    return structuredClone(record.deploy);
  });
}

/**
 * Stand on the round in progress, or start one, for the deploy `holder` typed.
 * `after` is a refused version: the round waits for its repair before it
 * measures. Returns the standing deploy, its first line said.
 */
export function standForRound({ root, historyRoot, repo, commit, after = null, holder, live = null, retry = false, withoutRehearsal = '', now = () => new Date(), lock }) {
  const id = randomUUID();
  const { round } = joinRound(repo, { root: historyRoot, commit, after, deploy: id, now, lock });
  const test = round.tests.at(-1);
  const n = !test ? 1 : test.result ? test.n + 1 : test.n;
  const line = after
    ? `${after.by === 'rehearsal' ? 'rehearsal' : 'suites'} of ${shortSha(after.sha)} red: ${after.why} — production unchanged; repaired on main and tested again, test ${n} of ${ROUND_TESTS}`
    : `nothing green is newer than live ${shortSha(live) || '(unknown)'} — joining the round at ${shortSha(test?.commit || round.commit)}, test ${n} of ${ROUND_TESTS}; it ships by itself if it turns green`;
  const typed = now().toISOString();
  const deploy = {
    id, holder, runner_holder: retry ? holder : `runner for ${holder}, ${typed}`, typed_at: typed, round: round.id,
    state: 'waiting', sha: null, lines: [line], ...(retry ? { retry: true } : {}), ...(withoutRehearsal ? { without_rehearsal: withoutRehearsal } : {}),
  };
  updateStanding({ root, lock }, (record) => { record.deploy = deploy; });
  return deploy;
}

/** The version a standing deploy is about: the one being shipped, else the round's latest. */
export function standingSha(deploy, historyRoot) {
  if (deploy.sha) return deploy.sha;
  const round = readRounds({ root: historyRoot }).find((one) => one.id === deploy.round);
  return round?.tests.at(-1)?.commit || round?.commit || null;
}

/** The caller holds the lock on `root`: it is one file whatever the writer is called, so taking it again would wait on itself. */
const held = (_root, fn) => fn();

/**
 * Withdraw it under the lock the caller holds on `root`: nothing ships for this
 * command, and the round ends by itself. `release` takes it off the round and is
 * called once that lock is let go.
 */
export function withdrawStanding({ root, historyRoot, reason, lock }) {
  const { deploy } = readStanding({ root });
  if (!standingActive(deploy)) return null;
  const line = `the deploy of ${shortSha(standingSha(deploy, historyRoot))} is withdrawn — ${reason}; the round goes on`;
  if (!tell({ root, lock: held }, deploy.id, line, { state: 'withdrawn' })) return null;
  return { line, release: () => releaseRound(deploy.round, { root: historyRoot, lock }) };
}

/** Print the standing deploy and its round as they go, until it ends. Exit 0 when it shipped. */
export async function followStanding(id, {
  root, historyRoot, stdout, stderr, sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }), pollMs = STANDING_POLL_MS, said = [],
}) {
  const printed = new Set(said);
  const print = (line) => {
    if (printed.has(line)) return;
    printed.add(line);
    stdout.write(`mc: ${line}\n`);
  };
  for (;;) {
    const { deploy } = readStanding({ root });
    if (deploy?.id !== id) {
      stderr.write('mc: the deploy followed is no longer recorded — mc deploy --follow reads what stands now\n');
      return 1;
    }
    const round = readRounds({ root: historyRoot }).find((one) => one.id === deploy.round);
    for (const line of round ? roundLines(round) : []) print(line);
    for (const line of deploy.lines) print(line);
    if (!standingActive(deploy)) return deploy.state === 'shipped' ? 0 : 1;
    await sleep(pollMs);
  }
}

/** The holder of a deploy the runner started (`standForRound`, `retryHolder`): for whom, and the moment it names. */
const RUNNER_HOLDER = /^runner for (.*), (\d{4}-\d{2}-\d{2}T[\d:.]+Z)$/su;

/**
 * Close every row whose deployer is gone without ending it (killed, the power
 * lost), and queue the one repair of each: an interrupted deploy is a technical
 * stop whoever started it, and nothing is left of it to queue its own. Every
 * reader that closes a row does it here, so it does not matter which is first.
 * The repair is queued before the row is closed, in one hold of the lock: a
 * process lost in between finds the row again, and the request it joins holds it.
 *
 * No repair here for a release's row (`stopRelease` queues it), a take-back
 * (its reaction does) or the runner's one retry, which was the last attempt.
 * Returns the rows it closed, as they were.
 */
export function closeInterrupted({ alive, root, found, repair = requestDeployRepair, mend = {}, say = () => {} } = {}, env = process.env) {
  if (!readDeploys(env).some((row) => abandonedRow(row, { alive }))) return [];
  const at = root || workRoot(env);
  const queue = (row) => {
    if (row.release_branch || isTakeBackRow(row)) return;
    try {
      const [, typedBy, moment] = RUNNER_HOLDER.exec(row.holder) || [];
      const retry = moment && readDeployMends({ root: at, ...mend })
        .some((entry) => requestHolder(entry) === typedBy && entry.rows.some((one) => one.started === moment));
      if (retry) return;
      // The preparation on record is this deploy's only while no later one has begun.
      const preparation = readPreparation(at);
      const own = preparation?.started <= row.started ? recordLogPath(at, preparation) : null;
      const asked = repair({
        row, holder: typedBy || row.holder, root: at, lock: held, ...mend,
        logs: [{ name: 'deploy.log', path: deployLogPath(at) }, ...(own ? [{ name: basename(own), path: own }] : [])],
      });
      if (asked?.skipped) throw new Error(asked.skipped);
    } catch (error) { say(`no repair was queued for the interrupted deploy of ${shortSha(row.sha)} — ${error?.message || error}`); }
  };
  return withDeploysLock(env, () => closeAbandoned({ alive, found, before: (rows) => rows.forEach(queue) }, env), { root: at, strict: true });
}

const sink = { write: () => true };

/**
 * The runner's step: end the standing deploy, wait, or ship the version its
 * round made green (`deployRun`, the `mc deploy` verb). Returns what it did.
 * First it closes what an interrupted deploy left running, standing or not.
 */
export async function standingStep({
  env = process.env, root = workRoot(env), historyRoot = mcHome(env), deployRun, repos, lock, say = () => {},
  alive, repair,
}) {
  closeInterrupted({ alive, root, found: 'the runner looked', repair, say }, env);
  const record = readStanding({ root });
  const { deploy } = record;
  if (!standingActive(deploy)) return { step: 'none' };
  const store = { root, lock };
  const end = (state, line, { shipped = false, technical = false } = {}) => {
    tell(store, deploy.id, line, { state, ...(technical ? { technical } : {}) });
    releaseRound(deploy.round, { root: historyRoot, shipped, lock });
    say(line);
    return { step: 'ended', state, line };
  };
  const started = () => readDeploys(env).findLast((row) => row.holder === deploy.runner_holder && row.outcome !== REFUSED);
  /** The deployer was started: what its row says is how this deploy ends. */
  const settle = (row) => {
    if (deployAlive(row, { alive })) return { step: 'wait' };
    if (row.outcome === DEPLOYED) return end('shipped', `deployed ${shortSha(row.sha)} as build ${row.live_build || row.build || '?'}`, { shipped: true });
    // Its deployer went after this step closed what it found: the next step closes the row.
    if (abandonedRow(row, { alive })) return { step: 'wait' };
    if (cameBackNever(row)) {
      // Interrupted: the technical fault — one repair and its retry (`closeInterrupted`), never a second deployer for this command.
      return end('nothing', `nothing shipped: the deploy of ${shortSha(row.sha)} was interrupted — ${deploy.retry ? 'that was the retry' : 'a repair and one retry are queued'}`);
    }
    return end('nothing', `nothing shipped: the deploy of ${shortSha(row.sha)} failed — ${row.note || row.stopped_at || 'see mc deploy --follow'}`);
  };

  const row = started();
  if (row) return settle(row);
  const round = readRounds({ root: historyRoot }).find((one) => one.id === deploy.round);
  if (!round) return end('nothing', 'nothing shipped: the round this deploy stood on is no longer recorded');
  const test = round.tests.at(-1);
  if (round.state === 'not-green') {
    if (test?.result === 'refused') {
      return end('nothing', `nothing shipped: ${shortSha(test.commit)} was green in test ${test.n} of ${ROUND_TESTS} and refused by the ${test.by} (${test.why})`);
    }
    return end('nothing', `nothing shipped: the round ended without green after ${testCount(round.tests.length)} — ${round.end.reason}`);
  }
  if (test?.result !== 'green') return { step: 'wait' };
  const refused = refusedVersion(record, test.commit);
  if (refused) {
    refuseRoundTest(round.id, refused, { root: historyRoot, lock });
    return { step: 'wait' };
  }

  const sha = test.commit;
  tell(store, deploy.id, null, { state: 'preparing', sha });
  let stop = null;
  const runnerEnv = { ...env };
  delete runnerEnv.MC_HEADLESS;
  try {
    await deployRun(deploy.without_rehearsal ? ['--without-rehearsal', deploy.without_rehearsal] : [], {
      env: runnerEnv, stdout: sink, stderr: sink, repos, root, holder: { name: deploy.runner_holder }, follow: false,
      standing: { id: deploy.id, sha }, onRefuse: (refusal) => { stop = refusal; }, ...(deploy.retry ? { retry: true } : {}),
    });
  } catch (error) {
    say(`the standing deploy of ${shortSha(sha)} did not run — ${error?.message || error}`);
  }
  const after = readStanding({ root });
  if (after.deploy?.id !== deploy.id || !standingActive(after.deploy)) return { step: 'withdrawn' };
  const deployed = started();
  if (deployed) return settle(deployed);
  const refusal = refusedVersion(after, sha);
  if (refusal) {
    // A retry is the last attempt: it does not go on to another test.
    if (deploy.retry) return end('nothing', `nothing shipped: ${shortSha(sha)} was refused by the ${refusal.by} (${refusal.why}) — that was the retry`);
    refuseRoundTest(round.id, refusal, { root: historyRoot, lock });
    const next = test.n + 1;
    if (next <= ROUND_TESTS && refusal.mends?.length) {
      const line = `${refusal.by === 'rehearsal' ? 'rehearsal' : 'suites'} of ${shortSha(sha)} red: ${refusal.why} — production unchanged; repaired on main and tested again, test ${next} of ${ROUND_TESTS}`;
      tell(store, deploy.id, line, { state: 'waiting', sha: null });
      say(line);
    } else tell(store, deploy.id, null, { state: 'waiting', sha: null });
    return { step: 'refused' };
  }
  // `technical` is what a retry's request reads: a fault of mc's machinery waits on Martin, a decision ends it.
  if (stop && !BUSY.includes(stop.code)) return end('nothing', `nothing shipped: ${stop.note}`, { technical: classifyStop({ outcome: 'refused', code: stop.code }) });
  tell(store, deploy.id, null, { state: 'waiting', sha: null });
  return { step: 'wait' };
}

export const standingRepo = (repos) => repos.find((repo) => repo.name === ROUND_REPO) || null;
