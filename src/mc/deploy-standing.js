/**
 * The deploy that stands: a typed `mc deploy` with no tested version to ship, one
 * typed during a move, or one whose suites or rehearsal were red. It waits on a
 * move and ships the version that move tests. The runner carries it
 * (`standingStep`), so a closed terminal does not end it.
 *
 * The record (`<work root>/runner/deploy-standing.json`) holds the one standing
 * deploy and every refused version. A refused version is never picked again as
 * it stands; the deploy that refused it ships it after a green run.
 *
 * At most once: every standing deploy has a holder of its own, and a deploys row
 * with it that is no refusal means the deployer was started — no second one is.
 */

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { writeJsonAtomic } from './atomic-write.js';
import { classifyStop, closeInterrupted, requestDeployRepair } from './deploy-repair.js';
import { abandonedRow, cameBackNever, DEPLOYED, deployAlive, readDeploys, REFUSED } from './deploys.js';
import { MOVE_REPO, readMoves, readMovesRecord, shortSha, swedishClock } from './move-record.js';
import { closeDeployCycle, startMove } from './move.js';
import { mcHome, workRoot } from './paths.js';
import { readProductionRepairs, recordName } from './production-repair.js';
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

/** Stand on `move` (its id) for the deploy `holder` typed. Returns the standing deploy, `line` said. */
export function standOnMove({ root, id = randomUUID(), move, line, holder, retry = false, withoutRehearsal = '', now = () => new Date(), lock }) {
  const typed = now().toISOString();
  const deploy = {
    id, holder, runner_holder: retry ? holder : `runner for ${holder}, ${typed}`, typed_at: typed, move,
    state: 'waiting', sha: null, lines: [line], ...(retry ? { retry: true } : {}), ...(withoutRehearsal ? { without_rehearsal: withoutRehearsal } : {}),
  };
  updateStanding({ root, lock }, (record) => { record.deploy = deploy; });
  return deploy;
}

/** A standing deploy whose own run was red waits again, on `move`. */
export const standAgain = ({ root, lock }, id, { move, line }) => tell({ root, lock }, id, line, { state: 'waiting', sha: null, move });

/** Whether the standing deploy is shipping, or about to: its move is tested. No move starts or goes on meanwhile. */
export function standingShips({ root, historyRoot }) {
  const { deploy } = readStanding({ root });
  if (!standingActive(deploy)) return false;
  if (deploy.state === 'preparing') return true;
  return readMovesRecord({ root: historyRoot }).moves.some((move) => move.id === deploy.move && move.state === 'tested');
}

/** The version a standing deploy is about: the one being shipped, else its move's latest head. */
export function standingSha(deploy, historyRoot) {
  if (deploy.sha) return deploy.sha;
  const move = readMoves({ root: historyRoot }).find((one) => one.id === deploy.move);
  return move?.head || move?.commit || null;
}

/** The caller holds the lock on `root`: it is one file whatever the writer is called, so taking it again would wait on itself. */
const held = (_root, fn) => fn();

/**
 * Withdraw it under the lock the caller holds on `root`: nothing ships for this
 * command, and a move it stood on goes on. `release` ends the deploy's own
 * repairs and is called once that lock is let go.
 */
export function withdrawStanding({ root, historyRoot, reason, lock, env = process.env }) {
  const { deploy } = readStanding({ root });
  if (!standingActive(deploy)) return null;
  const own = readMoves({ root: historyRoot }).find((one) => one.id === deploy.move)?.kind === 'deploy';
  const line = `the deploy is withdrawn — ${reason}; ${own ? 'its repairs go back to main' : 'the move goes on'}`;
  if (!tell({ root, lock: held }, deploy.id, line, { state: 'withdrawn' })) return null;
  return { line, release: () => closeDeployCycle(deploy.id, { root: historyRoot, mendRoot: root, env, lock }) };
}

/** Print the standing deploy and its move as they go, until it ends. Exit 0 when it shipped. */
export async function followStanding(id, {
  root, historyRoot, stdout, stderr, sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }), pollMs = STANDING_POLL_MS, said = [],
}) {
  const printed = new Set(said.map((line) => `mc: ${line}`));
  const print = (line) => {
    if (printed.has(line)) return;
    printed.add(line);
    stdout.write(`${line}\n`);
  };
  for (;;) {
    const { deploy } = readStanding({ root });
    if (deploy?.id !== id) {
      stderr.write('mc: the deploy followed is no longer recorded — mc deploy --follow reads what stands now\n');
      return 1;
    }
    for (const line of readMoves({ root: historyRoot }).find((one) => one.id === deploy.move)?.lines || []) print(line);
    for (const line of deploy.lines) print(`mc: ${line}`);
    if (!standingActive(deploy)) return deploy.state === 'shipped' ? 0 : 1;
    await sleep(pollMs);
  }
}

/** What the shipped head is made of: main as the move took it, and the repairs on top. */
function madeOf(sha, { root, historyRoot }) {
  const made = readMoves({ root: historyRoot }).filter((one) => one.head === sha && one.state === 'tested');
  if (!made.length) return '';
  const ids = made.map((one) => one.id);
  const repairs = readProductionRepairs({ root }).records
    .filter((one) => ids.includes(one.id)).reduce((sum, one) => sum + one.repairs.length, 0);
  const { hour, minute } = swedishClock(new Date((made.find((one) => one.kind === 'move') || made[0]).at));
  const clock = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
  return ` — main as of ${clock}${repairs ? ` and ${repairs} repair${repairs === 1 ? '' : 's'}` : ''}`;
}

const sink = { write: () => true };

/**
 * The runner's step: end the standing deploy, wait, or ship the version its
 * move tested (`deployRun`, the `mc deploy` verb). Returns what it did.
 * First it closes what an interrupted deploy left running, standing or not.
 */
export async function standingStep({
  env = process.env, root = workRoot(env), historyRoot = mcHome(env), deployRun, repos, lock, say = () => {},
  alive, repair, now = () => new Date(),
}) {
  closeInterrupted({ alive, root, found: 'the runner looked', repair, say }, env);
  const { deploy } = readStanding({ root });
  if (!standingActive(deploy)) return { step: 'none' };
  const store = { root, lock };
  const end = (state, line, { technical = false } = {}) => {
    tell(store, deploy.id, line, { state, ...(technical ? { technical } : {}) });
    // Shipped or not, the repairs made for this deploy go back to main.
    closeDeployCycle(deploy.id, { root: historyRoot, mendRoot: root, env, lock, now });
    say(line);
    return { step: 'ended', state, line };
  };
  const started = () => readDeploys(env).findLast((row) => row.holder === deploy.runner_holder && row.outcome !== REFUSED);
  /** The deployer was started: what its row says is how this deploy ends. */
  const settle = (row) => {
    if (deployAlive(row, { alive })) return { step: 'wait' };
    if (row.outcome === DEPLOYED) {
      return end('shipped', `deployed ${shortSha(row.sha)} as build ${row.live_build || row.build || '?'}${madeOf(row.sha, { root, historyRoot })}`);
    }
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
  // A deploy that stood on a round, from before the move, stands on a move instead.
  if (!deploy.move) {
    const { move } = startMove({ root: historyRoot, lock }, { why: 'deploy', now });
    tell(store, deploy.id, 'the deploy stands on a move of main to production instead of a round', { state: 'waiting', sha: null, move: move.id });
    return { step: 'wait' };
  }
  const moves = readMovesRecord({ root: historyRoot });
  const move = moves.moves.find((one) => one.id === deploy.move);
  if (!move) {
    if (moves.due?.id === deploy.move) return { step: 'wait' };
    return end('nothing', 'nothing shipped: the move this deploy stood on is no longer recorded');
  }
  if (move.state === 'untested') return end('nothing', `nothing shipped: ${recordName(move)} ended untested — ${move.reason}`);
  if (move.state !== 'tested') return { step: 'wait' };

  const sha = move.head;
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
  // Red, and being repaired on production: the deploy waits again (`standAgain`).
  if (after.deploy.state === 'waiting') {
    say(after.deploy.lines.at(-1));
    return { step: 'refused' };
  }
  const refusal = refusedVersion(after, sha);
  if (deploy.retry && refusal) return end('nothing', `nothing shipped: ${shortSha(sha)} was refused by the ${refusal.by} (${refusal.why}) — that was the retry`);
  // `technical` is what a retry's request reads: a fault of mc's machinery waits on Martin, a decision ends it.
  if (stop && !BUSY.includes(stop.code)) return end('nothing', `nothing shipped: ${stop.note}`, { technical: classifyStop({ outcome: 'refused', code: stop.code }) });
  tell(store, deploy.id, null, { state: 'waiting', sha: null });
  return { step: 'wait' };
}

export const standingRepo = (repos) => repos.find((repo) => repo.name === MOVE_REPO) || null;
