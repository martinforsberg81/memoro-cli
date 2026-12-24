/**
 * A round: at most three whole tests of memoro, carried by the runner so that a
 * closed terminal does not end it.
 *
 * Test 1 is main's commit when the round started. A red goes to the ordinary
 * main-red repair; when every repair the test asked for has landed, the next
 * test is made of main as it stood when the last of them landed. Green ends the
 * round; so do the third test, a repair that was dropped or waits on a person,
 * a red that asks for no repair, and two tests in a row that could not be
 * measured.
 *
 * A round a deploy stands on (`deploy-standing.js`) does not end at a green: it
 * ends when that version has shipped or its three tests are used. A version the
 * suites or the rehearsal refuse counts as a test used and is repaired and
 * tested again, like a red one.
 *
 * The record (`<mc home>/full-rounds.json`) is the whole truth of a round: the
 * runner takes the next step from it (`advanceRound`), a follower prints it
 * (`followRound`), and the page and the desk read it. After a restart the round
 * continues from it; a test with no result is made again, at the same number.
 */

import { randomUUID } from 'node:crypto';
import { uptime } from 'node:os';

import { writeJsonAtomic } from './atomic-write.js';
import { liveClaims } from './full-run-claim.js';
import {
  ROUNDS_SCHEMA, ROUND_REPO, ROUND_TESTS, memberList, openRound, readRounds, readRoundsRecord, roundLines, roundsPath, shortSha, testCount, testLine,
} from './full-round-record.js';
import { fullRunVerdict } from './deploy-gate.js';
import { readMainMends, requestMainRepair } from './main-repair.js';
import { fullRun, remoteHead, scheduledRound } from './nightly-loop.js';
import { appendNightlyLog } from './nightly.js';
import { readNightlyHistory } from './nightly-history.js';
import { mcHome, workRoot } from './paths.js';
import { run as runGit } from './git.js';
import { realLock } from './runner-lock.js';

export { ROUND_REPO, ROUND_TESTS, memberList, openRound, readRounds, roundLines, roundsPath };

export const ROUND_LANES = 8;
/** How often a follower reads the record. */
export const FOLLOW_MS = 5000;
/** How often the runner takes the open round's next step. */
export const ROUND_POLL_MS = 15_000;
const ROUNDS_KEPT = 50;

/** Every read-patch-write of the record: the runner, its successor and a shell may all write. */
function updateRounds({ root, lock = realLock }, change) {
  return lock(root, () => {
    const record = readRoundsRecord({ root });
    const result = change(record.rounds, record);
    writeJsonAtomic(roundsPath(root), {
      schema: ROUNDS_SCHEMA, version: 1, ...(record.night ? { night: record.night } : {}), rounds: record.rounds.slice(-ROUNDS_KEPT),
    }, { mode: 0o600 });
    return result;
  }, { name: 'full-round', strict: true });
}

const updateRound = (options, id, change) => updateRounds(options, (rounds) => {
  const round = rounds.find((one) => one.id === id);
  if (!round || round.state !== 'open') return null;
  change(round);
  return structuredClone(round);
});

const newRound = (repo, { commit, now }) => (
  { id: randomUUID(), repo: repo.name, path: repo.path, started_at: now().toISOString(), commit, tests: [], state: 'open', end: null }
);

/** The open round of `repo`, or a new one of `commit`. A start during a round is that round. */
export function startRound(repo, { root = mcHome(), commit, now = () => new Date(), lock } = {}) {
  return updateRounds({ root, lock }, (rounds) => {
    const open = openRound(rounds, repo.name);
    if (open) return { round: open, started: false };
    const round = newRound(repo, { commit, now });
    rounds.push(round);
    return { round, started: true };
  });
}

/* -------------------------------------------------------- a deploy stands on it */

/**
 * The open round of `repo`, held for the deploy that stands, or a new one.
 * `after` is a version the suites or the rehearsal refused outside a round: the
 * new round waits for its repair and measures the repaired version as test 1.
 */
export function joinRound(repo, { root = mcHome(), commit, after = null, deploy, now = () => new Date(), lock } = {}) {
  return updateRounds({ root, lock }, (rounds) => {
    const open = openRound(rounds, repo.name);
    if (open) {
      open.deploy = deploy;
      return { round: structuredClone(open), started: false };
    }
    const round = { ...newRound(repo, { commit, now }), deploy, ...(after ? { after } : {}) };
    rounds.push(round);
    return { round: structuredClone(round), started: true };
  });
}

/** The deploy lets go of its round: a shipped version ends it green, anything else leaves it to end by itself. */
export function releaseRound(id, { root = mcHome(), shipped = false, now, lock } = {}) {
  return updateRound({ root, lock }, id, (round) => {
    delete round.deploy;
    if (shipped && round.tests.at(-1)?.result === 'green') ended(round, roundEnd(round, { now }));
  });
}

/** The green test's version was refused: it counts as a test used, and its repair is what the next one waits for. */
export function refuseRoundTest(id, refusal, { root = mcHome(), lock } = {}) {
  return updateRound({ root, lock }, id, (round) => {
    const test = round.tests.at(-1);
    if (test?.result !== 'green' || test.commit !== refusal.sha) return;
    Object.assign(test, {
      result: 'refused', by: refusal.by, why: refusal.why, red: [refusal.why], mends: refusal.mends || [], unrepaired: [],
    });
  });
}

/* ----------------------------------------------------------------- the night */

/** The hour, Swedish time, from which a night's round starts, and the one from which a missed night is skipped. */
export const NIGHT_HOUR = 2;
export const NIGHT_END_HOUR = 6;

const SWEDISH = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Europe/Stockholm', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23',
});

/** The Swedish date and hour at `at`. */
export function swedishClock(at) {
  const parts = Object.fromEntries(SWEDISH.formatToParts(at).map((part) => [part.type, part.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour) };
}

/**
 * The night's round: decided once a night, at 02:00 Swedish time or, where no
 * runner was up then, by the first one that looks before 06:00. A round under
 * way is the night's. Otherwise one starts when main has moved since its last
 * green test. A main that cannot be read decides nothing: it is read again.
 * `{ step: 'none' | 'covered' | 'still' | 'started', round }`.
 */
export function startNightRound(repo, {
  root = mcHome(), now = () => new Date(), head = remoteHead, lock, say = () => {},
  runs = () => readNightlyHistory(repo.path, { root }).runs,
} = {}) {
  const { date, hour } = swedishClock(now());
  if (hour < NIGHT_HOUR || hour >= NIGHT_END_HOUR) return { step: 'none' };
  const record = readRoundsRecord({ root });
  if (record.night === date) return { step: 'none' };
  const decide = (step, commit = null) => updateRounds({ root, lock }, (rounds, stored) => {
    if (stored.night === date) return { step: 'none' };
    stored.night = date;
    const open = openRound(rounds, repo.name);
    if (open) return { step: 'covered', round: open };
    if (step !== 'started') return { step };
    const round = newRound(repo, { commit, now });
    rounds.push(round);
    return { step, round };
  });
  if (openRound(record.rounds, repo.name)) return decide('covered');
  const commit = head(repo.path);
  if (!commit) return { step: 'none' };
  const history = runs();
  const green = history.findLast((run) => run.commit && fullRunVerdict(history, run.commit).state === 'green');
  if (green?.commit === commit) return decide('still');
  const decided = decide('started', commit);
  if (decided.step === 'started') say(`night: main has moved since its last green test — round started at ${shortSha(commit)}`);
  return decided;
}

/* ------------------------------------------------------------------- the end */

const minutes = (from, to) => Math.max(0, Math.round((Date.parse(to) - Date.parse(from)) / 60_000));

/** The last thing that was decided: the last test, or the refused version a round without a test yet waits on. */
const lastOutcome = (round) => round.tests.at(-1) || (round.after ? { ...round.after, commit: round.after.sha, result: 'refused' } : null);

/**
 * Why the round is over after its last finished test, or null while it is not.
 * `mends` are main's repair entries, read by the caller.
 */
export function roundEnd(round, { mends = [], now = () => new Date() } = {}) {
  const at = now().toISOString();
  const last = lastOutcome(round);
  if (!last?.result) return null;
  const tests = round.tests.length;
  const notGreen = (reason, line) => ({ at, green: false, reason, line });
  if (last.result === 'green') {
    if (round.deploy) return null; // The deploy that stands on it ships or refuses this version first.
    return { at, green: true, reason: null, line: `round green at ${shortSha(last.commit)} after ${testCount(tests)}, ${minutes(round.started_at, at)} min` };
  }
  if (tests >= ROUND_TESTS) {
    const red = last.result === 'red' || last.result === 'refused';
    const what = red ? memberList(last.red) : `the last test could not be measured (${last.reason})`;
    const then = red ? ' — repaired on main as usual, not tested again;' : ' —';
    return notGreen(what, `round ended without green after ${testCount(tests)}: ${what}${then} mc test ${round.repo} --full starts a new round`);
  }
  if (last.result === 'unmeasured') {
    if (round.tests.at(-2)?.result !== 'unmeasured') return null;
    const what = `the whole test could not be measured twice in a row (${last.reason})`;
    return notGreen(what, `round ended without green: ${what}`);
  }
  const after = (what) => notGreen(what, `round ended without green after ${testCount(tests)}: ${what}`);
  if (last.unrepaired?.length) {
    const why = [...new Set(last.unrepaired.map((one) => one.why))].join('; ');
    return after(`${memberList(last.unrepaired.map((one) => one.member))} asked for no repair (${why})`);
  }
  if (!last.mends?.length) return after(`${memberList(last.red)} asked for no repair (no repair was made for it)`);
  for (const asked of last.mends) {
    const entry = mends.find((one) => one.id === asked.id);
    if (!entry) return after(`the repair of ${asked.member} was dropped (it is no longer recorded)`);
    if (entry.state === 'dropped') return after(`the repair of ${asked.member} was dropped (${entry.reason || 'no reason recorded'})`);
    if (entry.state === 'Martin') return after(`the repair of ${asked.member} waits on a person (${entry.reason || 'no reason recorded'})`);
  }
  return null;
}

function ended(round, end) {
  round.end = end;
  round.state = end.green ? 'green' : 'not-green';
  delete round.waiting;
}

/* ------------------------------------------------------------- the next test */

/**
 * Of commits that are all on main, the one that holds the others: main as it
 * stood when the last of them landed. Throws where git cannot answer.
 */
export function newestOnMain(repoPath, commits, { git = runGit } = {}) {
  const run = (args) => git(undefined, ['-C', repoPath, ...args]);
  const unique = [...new Set(commits.filter(Boolean))];
  if (unique.length < 2) return unique[0] || null;
  if (run(['fetch', '--quiet', 'origin']).status !== 0) throw new Error('origin could not be fetched');
  return unique.reduce((newest, commit) => {
    const result = run(['merge-base', '--is-ancestor', newest, commit]);
    if (result.status === 0) return commit;
    if (result.status === 1) return newest;
    throw new Error(`git could not compare ${shortSha(newest)} and ${shortSha(commit)}`);
  });
}

/**
 * The main-red requests of one test, gathered: which entry repairs each member,
 * and which members asked for none. The request itself is the ordinary one.
 */
function collector(repair, { mendRoot }) {
  const mends = new Map();
  const skipped = new Map();
  const ask = (request) => {
    const result = repair({ ...request, withMembers: true, root: mendRoot });
    const asked = [...(request.files || []), ...(request.commands || []).map((command) => `command:${command.packageScript}`)];
    if (result?.skipped) for (const member of asked) skipped.set(member, result.skipped);
    else for (const { file, id } of result?.member_results || []) mends.set(file, id);
    return result;
  };
  return {
    ask,
    mends: () => [...mends].map(([member, id]) => ({ member, id })),
    unrepaired: () => [...skipped].filter(([member]) => !mends.has(member)).map(([member, why]) => ({ member, why })),
  };
}

/** What one run says: green, red with its members, or not measured. */
function resultOfRun(run, asked) {
  const mends = asked.mends();
  const unrepaired = asked.unrepaired();
  const named = [...new Set([...mends.map((one) => one.member), ...unrepaired.map((one) => one.member)])];
  if (named.length || run.red?.length) {
    const red = named.length ? named : [...run.red];
    return {
      result: 'red', red, mends,
      unrepaired: named.length ? unrepaired : red.map((member) => ({ member, why: 'no repair was asked for it' })),
    };
  }
  if (run.verdict === 'red') {
    // A red that names nothing: there is nothing to ask a repair for.
    const member = run.stopped_at || 'the gate';
    return { result: 'red', red: [member], mends: [], unrepaired: [{ member, why: run.reason || 'it names nothing to repair' }] };
  }
  if (run.red?.length === 0 && !run.stopped_at) return { result: 'green' };
  return { result: 'unmeasured', reason: [run.stopped_at || 'no result', run.reason].filter(Boolean).join(': ') };
}

/** A process that holds a test: alive, and the test is from this boot, so the pid is not a reused one. */
function heldElsewhere(test, { pid, alive, bootedAt }) {
  return test.pid !== pid && Date.parse(test.started_at) >= bootedAt && alive(test.pid);
}

const processAlive = (pid) => {
  try { process.kill(pid, 0); return true; } catch (error) { return error?.code === 'EPERM'; }
};

/**
 * One step of the open round, taken by the runner: end it, wait, or start its
 * next test in `running` (the map of the full runs this runner holds, by
 * repository path). Returns what it did, for the log and the tests.
 */
export function advanceRound({
  root = mcHome(), env = process.env, say = () => {}, narrate = say, running = new Map(), signal = null, handover = null,
  shouldStop = () => false, run = fullRun, round = scheduledRound, repair = requestMainRepair,
  readMends = readMainMends, newest = newestOnMain, claims = {}, lock, now = () => new Date(),
  pid = process.pid, alive = processAlive, bootedAt = Date.now() - uptime() * 1000, mendRoot = workRoot(env),
} = {}) {
  const current = openRound(readRounds({ root }));
  if (!current) return { step: 'none' };
  if (running.has(current.path) || shouldStop()) return { step: 'wait' };
  const store = { root, lock };
  const last = current.tests.at(-1);
  if (last && !last.result && heldElsewhere(last, { pid, alive, bootedAt })) return { step: 'wait' };

  let next;
  const prior = lastOutcome(current);
  if (!prior) next = { n: 1, commit: current.commit };
  else if (last && !last.result) next = { n: last.n, commit: last.commit }; // Cut by a stop: the same test again.
  else {
    const repairs = prior.result === 'red' || prior.result === 'refused';
    const mends = repairs ? readMends({ root: mendRoot, repo: current.repo }) : [];
    const end = roundEnd(current, { mends, now });
    if (end) {
      updateRound(store, current.id, (one) => ended(one, end));
      say(end.line);
      return { step: 'ended', end };
    }
    if (prior.result === 'green') return { step: 'wait' }; // The deploy that stands on it has the next word.
    if (prior.result === 'unmeasured') next = { n: prior.n + 1, commit: prior.commit };
    else {
      const entries = prior.mends.map((asked) => mends.find((one) => one.id === asked.id));
      if (entries.some((entry) => entry.state !== 'landed')) return { step: 'wait' };
      let commit;
      try {
        commit = newest(current.path, [prior.commit, ...entries.map((entry) => entry.landed_commit)]);
      } catch (error) {
        say(`the round's next commit could not be found — ${error?.message || error}`);
        return { step: 'wait' };
      }
      next = { n: current.tests.length + 1, commit };
    }
  }

  // A test of main already running is waited for, never followed: the round
  // measures its own commit.
  if (liveClaims({ root, ...claims }).some((claim) => claim.repo === current.repo)) {
    if (!current.tests.length && !current.waiting) updateRound(store, current.id, (one) => { one.waiting = true; });
    return { step: 'wait' };
  }

  const test = { ...next, started_at: now().toISOString(), pid, result: null };
  const started = updateRound(store, current.id, (one) => { delete one.waiting; one.tests[test.n - 1] = test; });
  if (!started) return { step: 'none' };
  say(testLine(test, started.tests[test.n - 2]));

  const asked = collector(repair, { mendRoot });
  const state = { measuring: false, repo: current.repo, sha: test.commit, since: test.started_at };
  const record = (result) => {
    const done = updateRound(store, current.id, (one) => {
      Object.assign(one.tests[test.n - 1], { ...result, ended_at: now().toISOString() });
      const mends = result.result === 'red' ? readMends({ root: mendRoot, repo: one.repo }) : [];
      const end = roundEnd(one, { mends, now });
      if (end) ended(one, end);
    });
    if (!done) return;
    for (const line of [testLine(done.tests[test.n - 1], done.tests[test.n - 2]), done.end?.line]) if (line) say(line);
  };
  const measured = (async () => {
    const outcome = await run({ name: current.repo, path: current.path }, {
      root, sha: test.commit, pin: true, env: { ...env, MC_FULL_RUN_LANES: env.MC_FULL_RUN_LANES || String(ROUND_LANES) },
      say: narrate, narrate, earlySay: say, repair: asked.ask, round, claims, signal, handover,
      onMeasuring: () => { state.measuring = true; },
    });
    // A run cut by a stop, or one of another starter's that was followed, is not this test.
    if (!signal?.aborted && outcome && !outcome.joined) record(resultOfRun(outcome, asked));
  })().catch((error) => {
    if (!signal?.aborted) record({ result: 'unmeasured', reason: error?.message || String(error) });
  }).catch((error) => say(`the round's test could not be recorded — ${error?.message || error}`));
  const tracked = measured.finally(() => running.delete(current.path));
  Object.defineProperties(tracked, Object.fromEntries(Object.keys(state).map((key) => [key, { get: () => state[key] }])));
  running.set(current.path, tracked);
  return { step: 'test', test, done: tracked };
}

/**
 * The runner's step — the night's round where one is due, then the open round's
 * next — with its test's narration in the nightly log like any full run's.
 * `repo` is the repository the night tests.
 */
export function loggedRound({ root = mcHome(), say = () => {}, repo = null, head, ...rest } = {}) {
  const write = (message) => {
    try { appendNightlyLog(`${new Date().toISOString()}  ${message}\n`, { root }); } catch { /* a log that cannot be written is not a test that failed */ }
  };
  const told = (message) => { write(message); say(message); };
  if (repo && !rest.shouldStop?.()) {
    try { startNightRound(repo, { root, head, now: rest.now, lock: rest.lock, say: told }); }
    catch (error) { told(`night: no round started — ${error?.message || error}`); }
  }
  return advanceRound({ root, ...rest, narrate: write, say: told });
}

/* ------------------------------------------------------- start and follow it */

/** Print the round as it goes, until it ends. Exit code 0 when it ends green. */
export async function followRound(id, {
  root = mcHome(), json = false, stdout, stderr,
  sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }), pollMs = FOLLOW_MS,
}) {
  const printed = new Set();
  for (;;) {
    const round = readRounds({ root }).find((one) => one.id === id);
    if (!round) {
      stderr.write('mc: the round followed is no longer recorded\n');
      return 1;
    }
    if (!json) {
      for (const line of roundLines(round)) {
        if (printed.has(line)) continue;
        printed.add(line);
        stdout.write(`mc: ${line}\n`);
      }
    }
    if (round.state !== 'open') {
      if (json) stdout.write(`${JSON.stringify(round, null, 2)}\n`);
      return round.state === 'green' ? 0 : 1;
    }
    await sleep(pollMs);
  }
}

/** `mc test memoro --full`: start a round, or follow the one under way. A person's act. */
export async function roundByHand(repo, {
  env = process.env, root = mcHome(env), json = false, stdout, stderr, head = remoteHead,
  wake = () => {}, runnerAlive = () => true, sleep, pollMs, now,
}) {
  if (env.MC_HEADLESS === '1') {
    stderr.write(`mc: a whole test of ${repo.name} is started by a person, not by an unattended session\n`);
    return 2;
  }
  let round = openRound(readRounds({ root }), repo.name);
  if (!round) {
    const commit = head(repo.path);
    if (!commit) {
      stderr.write('mc: origin/main could not be read — no round started\n');
      return 1;
    }
    ({ round } = startRound(repo, { root, commit, now }));
  }
  wake();
  if (!runnerAlive()) stderr.write('mc: no runner is running — the round goes on when `mc run` does\n');
  return followRound(round.id, { root, json, stdout, stderr, sleep, pollMs });
}
