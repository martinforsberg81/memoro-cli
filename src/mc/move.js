/**
 * The move: main's newest commit goes to memoro's `production`, is tested whole
 * once, is repaired there, and what was not green is run again at the new head,
 * at most three runs. A move after one that ended untested goes on from that
 * whole test: its reds, what changed since, the core and the rule check. A move with the
 * source `production` takes nothing from main and tests what the branch holds. The runner takes one step at a time from the record
 * (`move-record.js`), so a move continues after a restart. A deploy whose suites
 * or rehearsal are red reopens the same steps under its own record
 * (`deployRed`).
 */
import { randomUUID } from 'node:crypto';
import { availableParallelism, uptime } from 'node:os';

import { writeJsonAtomic } from './atomic-write.js';
import { requestDeployRepair } from './deploy-repair.js';
import { addClaimGroup, claimFullRun, liveClaims, releaseClaim } from './full-run-claim.js';
import { run as runGit } from './git.js';
import { FINISHED, readMainMends, requestMainRepair } from './main-repair.js';
import {
  MOVE_REPO, MOVE_RUNS, isTested, memberList, redCount, redWords, moveEnded, movesPath, nextSlot, openMove, readMovesRecord, shortSha, slotAt, testCount,
} from './move-record.js';
import { fullRun, repairFromRun, runOfReport } from './nightly-loop.js';
import { appendNightlyLog } from './nightly.js';
import { readNightlyHistory } from './nightly-history.js';
import { mcHome, workRoot } from './paths.js';
import { pickOnto, pushProduction } from './production-branch.js';
import { PRODUCTION_BRANCH } from './production-name.js';
import { addRepairs, endRepairRecord, openRepairRecord, readProductionRepairs, recordName } from './production-repair.js';
import { fullRunLanes, runGate } from './repo-gate.js';
import { realLock } from './runner-lock.js';

export const MOVE_POLL_MS = 15_000;
export const MOVE_LANES = 8;
const LINES_KEPT = 20;
/** Members of a red that no test run measures: the deploy measures them again itself. */
const NOT_RUN = /^(suite|rehearsal|check):/u;

function updateMoves({ root = mcHome(), lock = realLock }, change) {
  return lock(root, () => {
    const record = readMovesRecord({ root });
    const result = change(record);
    writeJsonAtomic(movesPath(root), record);
    return result;
  }, { name: 'moves', strict: true });
}

const updateMove = (store, id, change) => updateMoves(store, (record) => {
  const move = record.moves.find((one) => one.id === id);
  if (!move || moveEnded(move)) return null;
  change(move);
  return structuredClone(move);
});

const newMove = ({ why, source = 'main', checks = [], picks = [], now }) => ({
  id: randomUUID(), kind: 'move', at: now().toISOString(), why, state: 'waiting',
  commit: null, head: null, red: [], unanswered: [], runs: [], lines: [], ...(source === 'production' ? { source } : {}), ...(checks.length ? { checks } : {}), ...(picks.length ? { picks } : {}),
});

/** What a run after repairs measures again of the reds: files and commands of the plan, never test names. */
const membersOf = (outcome) => (outcome.red_members?.length ? outcome.red_members : outcome.red || []);

/** The last move, when it ended untested after a whole test that was measured: the next one goes on from that test. */
const wholeBefore = (moves, id) => {
  const last = moves.filter((move) => move.id !== id && moveEnded(move)).at(-1);
  return last?.state === 'untested' && last.whole ? last : null;
};

const onePerKey = (checks) => [...new Map(checks.map((check) => [check.key, check])).values()];

/** Main is taken when any of what the move answers asked for main. */
const sourceOf = (...asked) => (asked.every((one) => one === 'production') ? 'production' : 'main');

/** A move added to the record, carrying what was asked to wait for it. */
function addMove(record, { why, source = 'main', checks = [], now }) {
  const { due } = record;
  const move = newMove({ why, source: due ? sourceOf(source, due.source) : source, checks: onePerKey([...(due?.checks || []), ...checks]), now });
  if (due?.id) move.id = due.id;
  record.moves.push(move);
  record.due = null;
  return move;
}

/**
 * The open move, or a new one. A start during a move is that move. `source` is
 * `main`, which the move takes to `production` first, or `production`: what it
 * holds already is tested and repaired, and nothing is taken from main.
 */
export function startMove({ root, lock } = {}, { why, source = 'main', checks = [], now = () => new Date() }) {
  return updateMoves({ root, lock }, (record) => {
    const open = openMove(record.moves);
    if (open) return { move: open, started: false };
    return { move: addMove(record, { why, source, checks, now }), started: true };
  });
}

/**
 * A move that has to start after the one in progress has ended, or now where
 * none is. `id` is the move's, also before it has started. A check a move or
 * the waiting one already holds is not asked for again: `id` is then null.
 */
/**
 * A move of the version `production` holds with `picks`, commits of main, put on
 * it: the repair of its deploy, without the rest of main. What waits to be moved
 * from main (`due`) goes on waiting.
 */
export function movePicks({ root, lock } = {}, { why, picks, now = () => new Date() }) {
  return updateMoves({ root, lock }, (record) => {
    const move = newMove({ why, source: 'production', picks, now });
    // One that has pushed nothing yet waits its turn; nothing else can be open on a held version.
    const open = openMove(record.moves);
    if (open && open.state !== 'waiting') return null;
    if (open) backToDue(record, open);
    record.moves.push(move);
    return structuredClone(move);
  });
}

/** A move that has not taken anything yet is one still to start, under the same id. */
function backToDue(record, move) {
  record.moves = record.moves.filter((one) => one !== move);
  const { due } = record;
  record.due = { id: move.id, why: move.why, source: sourceOf(move.source || 'main', due?.source || move.source || 'main'), checks: onePerKey([...(move.checks || []), ...(due?.checks || [])]) };
}

export function moveNext({ root, lock } = {}, { why, source = 'main', checks = [], now = () => new Date() }) {
  return updateMoves({ root, lock }, (record) => {
    const held = new Set([...record.moves.flatMap((one) => one.checks || []), ...(record.due?.checks || [])].map((check) => check.key));
    const fresh = checks.filter((check) => !held.has(check.key));
    if (checks.length && !fresh.length) return { id: null, move: null, started: false };
    if (!openMove(record.moves)) {
      const move = addMove(record, { why, source, checks: fresh, now });
      return { id: move.id, move, started: true };
    }
    record.due = {
      id: record.due?.id || randomUUID(), why: record.due?.why || why, source: record.due ? sourceOf(source, record.due.source) : source, checks: [...(record.due?.checks || []), ...fresh],
    };
    return { id: record.due.id, move: null, started: false };
  });
}

const sha1 = (answer) => (answer.status === 0 ? String(answer.stdout || '').trim() || null : null);

/** `origin`'s main and `production` as last fetched: whether main lacks something `production` has, or holds the same. */
export function productionState(path, { git = runGit } = {}) {
  const main = sha1(git(path, ['rev-parse', '--verify', '--quiet', 'refs/remotes/origin/main']));
  const production = sha1(git(path, ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${PRODUCTION_BRANCH}`]));
  const behind = Boolean(main && production) && git(path, ['merge-base', '--is-ancestor', production, main]).status === 1;
  const same = Boolean(main && production) && git(path, ['diff', '--quiet', production, main]).status === 0;
  return { main, production, behind, same };
}

const fetchOrigin = (path, git) => git(path, ['fetch', '--quiet', '--prune', 'origin']).status === 0;
const historyOf = (repo, root) => () => readNightlyHistory(repo.path, { root }).runs;

/**
 * Main's content is what a tested `production` holds: `production` takes main's
 * commit without a test and keeps its verdict. False where the push failed.
 */
export function carryForward(repo, state, { root = mcHome(), lock, git = runGit, now = () => new Date() } = {}) {
  if (state.main === state.production) return true;
  if (!pushProduction({ path: repo.path, sha: state.main, git }).ok) return false;
  updateMoves({ root, lock }, (record) => {
    record.moves.push({
      ...newMove({ why: 'same content', now }), state: 'tested', carried: true,
      commit: state.main, head: state.main, ended_at: now().toISOString(),
    });
  });
  return true;
}

/**
 * The scheduled move. Decided once per time: a time while a move, a way back or
 * a deploy is in progress is skipped, and so is one no runner saw.
 * `{ step: 'none' | 'skipped' | 'still' | 'started', move }`.
 */
export function startScheduledMove(repo, {
  root = mcHome(), now = () => new Date(), lock, git = runGit, busy = () => false, hold = () => null, runs = historyOf(repo, root), say = () => {},
} = {}) {
  const slot = slotAt(now());
  if (!slot) return { step: 'none' };
  const record = readMovesRecord({ root });
  if (record.slot === slot) return { step: 'none' };
  const stamp = (step, start = false, source = 'main') => updateMoves({ root, lock }, (stored) => {
    if (stored.slot === slot) return { step: 'none' };
    stored.slot = slot;
    if (!start || openMove(stored.moves)) return { step: start ? 'skipped' : step };
    // What waits for main goes on waiting while `production` is tested again.
    if (source === 'production') {
      const move = newMove({ why: 'schedule', source, now });
      stored.moves.push(move);
      return { step, move };
    }
    return { step, move: addMove(stored, { why: 'schedule', now }) };
  });
  if (openMove(record.moves) || busy()) return stamp('skipped');
  const held = hold();
  if (held?.untested) {
    const again = stamp('started', true, 'production');
    if (again.move) say(`mc: ${recordName(again.move)} tests what ${PRODUCTION_BRANCH} holds, with nothing taken from main — ${held.why}`);
    return again;
  }
  if (held) {
    const skipped = stamp('skipped');
    if (skipped.step === 'skipped') say(`mc: main is not moved to ${PRODUCTION_BRANCH} — ${held.why}`);
    return skipped;
  }
  // A main that cannot be read decides nothing: it is read again within the time.
  if (!fetchOrigin(repo.path, git)) return { step: 'none' };
  const state = productionState(repo.path, { git });
  if (!state.main) return { step: 'none' };
  if (state.behind) return stamp('skipped');
  if (state.same && isTested(state.production, { moves: record.moves, runs: runs() })) {
    carryForward(repo, state, { root, lock, git, now });
    return stamp('still');
  }
  const decided = stamp('started', true);
  if (decided.move) say(`mc: ${recordName(decided.move)} starts`);
  return decided;
}

const processAlive = (pid) => {
  try { process.kill(pid, 0); return true; } catch (error) { return error?.code === 'EPERM'; }
};

/** The core, the named members and the tests the repairs' changes reach, at `head` (Martin, 2026-12-26); with `rules`, the declared sweep too. */
export async function runAfterRepairs({ repo, head, since, members, rules = false, root, env, say, signal, onSpawn, onPlan, gate = runGate }) {
  const lanes = Math.min(fullRunLanes({ ...env, MC_FULL_RUN_LANES: env.MC_FULL_RUN_LANES || String(MOVE_LANES) }), Math.max(1, availableParallelism() - 1));
  return gate({
    repoPath: repo.path, full: true, sweep: { members, since, rules, onPlan }, isolated: true, mode: 'sweep', holdLease: false, signals: false,
    lanes, signal, expectedSha: head, onSpawn, root, env: { ...env, MC_TEST_LANES: String(lanes) }, onProgress: say,
  });
}

/**
 * The runner's pass — the scheduled move where one is due, then the open move's
 * next step — with the move's test narrated in the nightly log like any full run's.
 */
export function loggedMove({ root = mcHome(), say = () => {}, repo = null, ...rest } = {}) {
  if (!repo) return { step: 'none' };
  const write = (message) => {
    try { appendNightlyLog(`${new Date().toISOString()}  ${message}\n`, { root }); } catch { /* a log that cannot be written is not a test that failed */ }
  };
  const told = (message) => { write(message); say(message); };
  if (!rest.shouldStop?.()) {
    try {
      startScheduledMove(repo, { root, now: rest.now, lock: rest.lock, busy: rest.busy, hold: rest.hold, say: told });
    } catch (error) { told(`mc: no move started — ${error?.message || error}`); }
  }
  return advanceMove(repo, { root, ...rest, narrate: write, say: told });
}

/**
 * The runner's step: end the open move, wait, or start its next test in
 * `running` (the map of the full runs this runner holds, by repository path).
 * `repo` is memoro's `{ name, path }`; `busy` is true while a deploy ships.
 */
export function advanceMove(repo, options = {}) {
  const {
    root = mcHome(), env = process.env, say = () => {}, narrate = say, running = new Map(), signal = null, handover = null,
    shouldStop = () => false, busy = () => false, hold = () => null, run = fullRun, again = runAfterRepairs, repair = requestMainRepair,
    repairFullRun = requestDeployRepair, readMends = readMainMends, git = runGit, claims = {}, lock, now = () => new Date(), runs = historyOf(repo, root),
    pid = process.pid, alive = processAlive, bootedAt = Date.now() - uptime() * 1000, mendRoot = workRoot(env),
  } = options;
  const store = { root, lock };
  let record = readMovesRecord({ root });
  let move = openMove(record.moves);
  // Main waits behind a version that has not had its answer: nothing is pushed over it, and the move is due again.
  const takesMain = move ? move.state === 'waiting' && move.source !== 'production' : record.due && record.due.source !== 'production';
  if (takesMain && hold()) {
    if (move) updateMoves(store, (stored) => { const one = stored.moves.find((entry) => entry.id === move.id); if (one?.state === 'waiting') backToDue(stored, one); });
    return { step: 'held' };
  }
  if (!move && record.due) move = startMove(store, { why: record.due.why, source: record.due.source, now }).move;
  if (!move) return { step: 'none' };
  if (running.has(repo.path) || shouldStop()) return { step: 'wait' };

  const tell = (line) => {
    updateMoves(store, (stored) => {
      const one = stored.moves.find((entry) => entry.id === move.id);
      if (one) one.lines = [...(one.lines || []), line].slice(-LINES_KEPT);
    });
    say(line);
  };
  const change = (apply) => {
    move = updateMove(store, move.id, apply) || move;
    return move;
  };
  const mends = () => readMends({ root: mendRoot, repo: repo.name }).filter((entry) => entry.production === move.id);
  const production = (request, at) => repair({ ...request, production: { record: move.id, run: String(at) }, root: mendRoot });
  const repairsMade = () => readProductionRepairs({ root: mendRoot }).records.find((one) => one.id === move.id)?.repairs.length || 0;

  const end = (state, { reason = null, line }) => {
    change((one) => { one.state = state; one.ended_at = now().toISOString(); one.reason = reason; delete one.test; });
    // A deploy's repairs go back when the deploy has ended (`closeDeployCycle`).
    if (move.kind === 'move') endRepairRecord({ id: move.id, root: mendRoot, now });
    tell(line);
    return { step: 'ended', move };
  };
  const untested = (reason, tail = '') => end('untested', { reason, line: `mc: ${recordName(move)} ended untested: ${reason}${tail}` });
  const stillRed = (members) => untested(
    `${memberList(members)} ${members.length === 1 ? 'is' : 'are'} still red after ${MOVE_RUNS} runs`,
    `${repairsMade() ? ' — the repairs made go back to main' : ''}${move.kind === 'move' ? `; the next move is at ${nextSlot(now())}` : ''}`,
  );

  if (move.state === 'waiting') {
    if (busy() || !fetchOrigin(repo.path, git)) return { step: 'wait' };
    const state = productionState(repo.path, { git });
    if (!state.main) return { step: 'wait' };
    const own = move.source === 'production' && Boolean(state.production);
    if (state.behind && !own) {
      if (!move.waiting) {
        const back = readProductionRepairs({ root: mendRoot }).backs.findLast((one) => one.state !== 'landed');
        change((one) => { one.waiting = true; });
        tell(`mc: ${recordName(move)} waits for the repairs before to reach main${back?.pr ? ` (${repo.name}#${back.pr})` : ''}`);
      }
      return { step: 'wait' };
    }
    if (own && move.picks?.length && !move.put) {
      const made = pickOnto({ path: repo.path, onto: state.production, picks: move.picks, git });
      if (made.wait) {
        if (!move.waiting) {
          change((one) => { one.waiting = true; });
          tell(`mc: the repair of the deploy is not on ${PRODUCTION_BRANCH} yet — ${made.why}; tried again`);
        }
        return { step: 'wait' };
      }
      if (!made.ok) return untested(made.why);
      // Written before it is pushed: a step cut in between pushes the same commits, never a second set.
      change((one) => { one.put = { onto: state.production, head: made.head, picked: made.picked }; });
    }
    const { put } = move;
    const target = put?.head || (own ? state.production : state.main);
    const changes = !own && state.production
      ? sha1(git(repo.path, ['rev-list', '--first-parent', '--count', `${state.production}..${state.main}`])) : null;
    const pushed = own && !put ? { ok: true } : pushProduction({ path: repo.path, sha: target, git });
    if (!pushed.ok) {
      say(`mc: ${put ? 'the repair of the deploy' : 'main'} could not be moved to ${PRODUCTION_BRANCH} — ${pushed.why}`);
      return { step: 'wait' };
    }
    openRepairRecord({ id: move.id, kind: 'move', at: move.at, root: mendRoot });
    // A version already tested whole is not tested whole again for what came after it (Martin, 2026-12-25).
    const tested = own ? put?.onto || state.production : null;
    const before = tested && isTested(tested, { moves: record.moves, runs: runs() })
      ? { commit: tested, red: [], unanswered: [] } : wholeBefore(record.moves, move.id);
    const from = before && git(repo.path, ['merge-base', '--is-ancestor', before.commit, target]).status === 0 ? before : null;
    change((one) => {
      Object.assign(one, { state: 'testing', commit: target, head: target, ...(own ? {} : { main: state.main }) });
      if (from) Object.assign(one, { state: 'repairing', ...(put ? {} : { rules: true }), commit: from.commit, whole: true, red: [...from.red], members: [...(from.members || from.red)], unanswered: [...from.unanswered] });
      delete one.waiting;
    });
    if (put?.picked.length) addRepairs({ id: move.id, head: target, repairs: put.picked, root: mendRoot, now });
    // The reds of a check after a deploy are this move's from the start.
    if (move.checks?.length) production({ repo: repo.name, base: target, checks: move.checks }, 'whole');
    const tests = from ? `only what changed since the whole test of ${shortSha(from.commit)} is tested, ${put ? 'and the core' : 'with its reds, the core and the rule check'}` : 'one whole test of it';
    tell(own ? `mc: ${PRODUCTION_BRANCH} at ${shortSha(target)}, ${put ? 'its deploy\'s repair and nothing else' : 'nothing'} taken from main — ${tests}`
      : `mc: main moved to ${PRODUCTION_BRANCH} at ${shortSha(target)}${changes ? ` (${changes} change${changes === '1' ? '' : 's'})` : ''} — ${tests}; main stays open`);
  }

  if (move.state === 'repairing') {
    const own = mends();
    const failed = own.find((entry) => entry.state === 'dropped' || entry.state === 'Martin');
    if (failed) {
      return untested(failed.failures >= 2
        ? `the repair of ${failed.file} failed twice (${failed.session_log || 'no session log'})`
        : `the repair of ${failed.file} was dropped (${failed.reason || 'no reason recorded'})`);
    }
    if (own.some((entry) => !FINISHED.includes(entry.state))) return { step: 'wait' };
    if (!fetchOrigin(repo.path, git)) return { step: 'wait' };
    const head = productionState(repo.path, { git }).production;
    if (!head) return { step: 'wait' };
    change((one) => { one.state = 'running'; one.head = head; });
  }

  const last = move.runs.at(-1);
  const current = move.state === 'testing' ? move.test : (last && !last.result ? last : null);
  if (current && current.pid !== pid && Date.parse(current.started_at) >= bootedAt && alive(current.pid)) return { step: 'wait' };
  // A test of main already running is waited for, never followed: the move measures its own head.
  if (liveClaims({ root, ...claims }).some((claim) => claim.repo === repo.name)) return { step: 'wait' };

  const started = { started_at: now().toISOString(), pid };
  const state = { measuring: false, repo: repo.name, sha: move.state === 'testing' ? move.commit : move.head, since: started.started_at };
  const minutes = () => Math.max(0, Math.round((now().getTime() - Date.parse(started.started_at)) / 60_000));

  async function wholeTest() {
    change((one) => { one.test = started; });
    const sha = move.commit;
    const outcome = await run(repo, {
      root, sha, pin: true, env: { ...env, MC_FULL_RUN_LANES: env.MC_FULL_RUN_LANES || String(MOVE_LANES) },
      say: narrate, narrate, earlySay: say, repair: (request) => production(request, 'whole'), claims, signal, handover,
      onMeasuring: () => { state.measuring = true; },
    });
    // A run cut by a stop, or one of another starter's that was followed, is not this test.
    if (signal?.aborted || !outcome || outcome.joined) return;
    wholeResult(outcome);
  }

  function wholeResult(outcome) {
    const red = outcome.red || [];
    const unanswered = (outcome.unanswered || []).filter((member) => !red.includes(member));
    const measured = Array.isArray(outcome.red) || (unanswered.length > 0 && outcome.tests > 0);
    const namesNothing = !red.length && !unanswered.length && (outcome.stopped_at || outcome.verdict === 'red');
    if (!measured || namesNothing) {
      const reason = [outcome.stopped_at || 'no result', outcome.reason].filter(Boolean).join(': ');
      if (move.unmeasured) return void untested(`the whole test could not be measured twice in a row (${reason})`);
      change((one) => { one.unmeasured = reason; delete one.test; });
      return void tell(`mc: whole test of ${shortSha(move.commit)} could not be measured (${reason}) — made once more`);
    }
    if (!red.length && !unanswered.length && !mends().length) {
      return void end('tested', { line: `mc: whole test of ${shortSha(move.commit)}: GREEN, ${minutes()} min — ${PRODUCTION_BRANCH} holds a tested version` });
    }
    change((one) => { one.state = 'repairing'; one.whole = true; one.red = red; one.members = membersOf(outcome); one.unanswered = unanswered; delete one.test; delete one.unmeasured; });
    if (red.length) tell(`mc: whole test of ${shortSha(move.commit)}: RED in ${redWords(membersOf(outcome))} — repaired on ${PRODUCTION_BRANCH}`);
    if (unanswered.length) tell(`mc: whole test of ${shortSha(move.commit)}: ${testCount(unanswered.length)} gave no verdict — run with the reds after the repairs`);
  }

  async function runAgain() {
    const n = last && !last.result ? last.n : move.runs.length + 1;
    const head = move.head;
    const taken = claimFullRun({ repo: repo.name, sha: head, kind: 'sweep', verb: 'move', root, ...claims });
    if (!taken.claimed) {
      if (taken.reservation) releaseClaim(taken.reservation, { root, ...claims });
      return;
    }
    let report;
    try {
      state.measuring = true;
      change((one) => { one.runs[n - 1] = { n, head, ...started, result: null }; });
      const named = [...new Set([...(move.members || move.red), ...move.unanswered])].filter((member) => !NOT_RUN.test(member));
      const repairs = repairsMade();
      report = await again({
        repo, head, since: move.commit, members: named, ...(move.rules ? { rules: true } : {}), root, env, say: narrate, signal,
        onSpawn: (pgid) => addClaimGroup(taken.claim, pgid, { root, ...claims }),
        onPlan: ({ changed }) => tell(`mc: ${PRODUCTION_BRANCH} at ${shortSha(head)} after ${repairs} repair${repairs === 1 ? '' : 's'} — running again: ${[
          move.red.length ? `what was red (${redCount(move.members || move.red)})` : null,
          move.unanswered.length ? `${testCount(move.unanswered.length)} without a verdict` : null,
          `${testCount(changed)} in the core and of what the ${move.rules ? 'changes' : 'repairs'} reach`,
          move.rules ? 'the rule check' : null,
        ].filter(Boolean).join(', ')}`),
      });
    } finally {
      releaseClaim(taken.claim, { root, ...claims });
    }
    if (signal?.aborted) return;
    runResult(n, head, report);
  }

  function runResult(n, head, report) {
    const measured = runOfReport(repo, report, { root, startedAt: Date.parse(started.started_at), clock: () => now().getTime() });
    repairFromRun(repo, report, measured, {
      repair: (request) => (n < MOVE_RUNS ? production(request, n) : { skipped: 'the last run' }), repairFullRun, env,
    });
    const red = measured.red || [];
    const green = measured.verdict === 'green' && !red.length && !measured.unanswered && !measured.stopped_at;
    const reason = green || red.length ? null
      : [measured.stopped_at || 'not every member gave a verdict', measured.reason].filter(Boolean).join(': ');
    change((one) => {
      Object.assign(one.runs[n - 1], { ended_at: now().toISOString(), result: green ? 'green' : red.length ? 'red' : 'unmeasured', ...(red.length ? { red } : {}), ...(reason ? { reason } : {}) });
      one.members = [...new Set([...(one.members || one.red), ...(red.length ? membersOf(measured) : [])])];
      one.red = [...new Set([...one.red, ...red])];
    });
    const label = `mc: run ${n} of ${MOVE_RUNS}`;
    if (green) {
      return void end('tested', {
        line: `${label} GREEN at ${shortSha(head)}, ${minutes()} min — ${PRODUCTION_BRANCH} holds a tested version${move.kind === 'move' && repairsMade() ? '; the repairs go back to main' : ''}`,
      });
    }
    if (red.length) {
      tell(`${label} RED at ${shortSha(head)} in ${redWords(membersOf(measured))}${n < MOVE_RUNS ? ` — repaired on ${PRODUCTION_BRANCH}` : ''}`);
      if (n >= MOVE_RUNS) return void stillRed(red);
      return void change((one) => { one.state = 'repairing'; });
    }
    tell(`${label} at ${shortSha(head)} could not be measured (${reason})`);
    if (move.runs[n - 2]?.result === 'unmeasured') return void untested(`the run after the repairs could not be measured twice in a row (${reason})`);
    if (n >= MOVE_RUNS) return void untested(`the last of ${MOVE_RUNS} runs could not be measured (${reason})`);
    return undefined;
  }

  const kind = move.state === 'testing' ? 'test' : 'run';
  const step = kind === 'test' ? wholeTest : runAgain;
  const measured = step().catch((error) => {
    if (signal?.aborted) return;
    const reason = error?.message || String(error);
    if (move.state === 'testing') wholeResult({ red: null, stopped_at: 'threw', reason });
    else runResult(last && !last.result ? last.n : move.runs.length, move.head, { ok: false, stopped_at: 'threw', reason });
  }).catch((error) => say(`the move's test could not be recorded — ${error?.message || error}`));
  const tracked = measured.finally(() => running.delete(repo.path));
  Object.defineProperties(tracked, Object.fromEntries(Object.keys(state).map((key) => [key, { get: () => state[key] }])));
  running.set(repo.path, tracked);
  return { step: kind, move, done: tracked };
}

/**
 * A red suite or rehearsal of a deploy: repaired on `production` under the
 * deploy's own record and run again with what the move that made `head` ran, at
 * most `MOVE_RUNS` runs for the deploy. `{ move }`, or `{ refused }` when the
 * runs are used.
 */
export function deployRed({ deploy, head, suites = [], checks = [] }, {
  root = mcHome(), lock, now = () => new Date(), env = process.env, mendRoot = workRoot(env), repair = requestMainRepair,
} = {}) {
  const id = `deploy-${deploy}`;
  const move = updateMoves({ root, lock }, (record) => {
    let entry = record.moves.find((one) => one.id === id);
    // Still red and no run is left: the version is untested, and the desk has its one item.
    if (entry && entry.runs.length >= MOVE_RUNS) {
      const red = [...suites.map((suite) => `suite:${suite.name}`), ...checks.map((check) => check.key)];
      Object.assign(entry, {
        state: 'untested', ended_at: now().toISOString(),
        reason: `${memberList(red)} ${red.length === 1 ? 'is' : 'are'} still red after ${MOVE_RUNS} runs`,
      });
      return null;
    }
    if (!entry) {
      const made = record.moves.findLast((one) => one.head === head && moveEnded(one));
      entry = {
        ...newMove({ why: 'red before the deploy', now }), id, kind: 'deploy', commit: made?.commit || head, head,
        red: [...(made?.red || [])], members: [...(made?.members || made?.red || [])], whole: Boolean(made?.whole), unanswered: [...(made?.unanswered || [])], deploy,
      };
      record.moves.push(entry);
    }
    Object.assign(entry, { state: 'repairing', head });
    delete entry.ended_at;
    delete entry.reason;
    return structuredClone(entry);
  });
  if (!move) return { refused: `${MOVE_RUNS} runs are used` };
  openRepairRecord({ id, kind: 'deploy', at: move.at, root: mendRoot });
  repair({ repo: MOVE_REPO, base: head, suites, checks, production: { record: id, run: String(move.runs.length + 1) }, root: mendRoot });
  return { move, run: move.runs.length + 1 };
}

/** The deploy has ended, shipped or not: its open cycle is dropped and its repairs go back to main. */
export function closeDeployCycle(deploy, { root = mcHome(), lock, now = () => new Date(), env = process.env, mendRoot = workRoot(env) } = {}) {
  const id = `deploy-${deploy}`;
  updateMoves({ root, lock }, (record) => {
    record.moves = record.moves.filter((one) => one.id !== id || moveEnded(one));
  });
  endRepairRecord({ id, root: mendRoot, now });
}
