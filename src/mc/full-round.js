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
 * The record (`<mc home>/full-rounds.json`) is the whole truth of a round: the
 * runner takes the next step from it (`advanceRound`), a follower prints it
 * (`followRound`), and the page and the desk read it. After a restart the round
 * continues from it; a test with no result is made again, at the same number.
 */

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { uptime } from 'node:os';
import { join } from 'node:path';

import { writeJsonAtomic } from './atomic-write.js';
import { liveClaims } from './full-run-claim.js';
import { readMainMends, requestMainRepair } from './main-repair.js';
import { fullRun, remoteHead, scheduledRound } from './nightly-loop.js';
import { appendNightlyLog } from './nightly.js';
import { mcHome, workRoot } from './paths.js';
import { run as runGit } from './git.js';
import { realLock } from './runner-lock.js';

export const ROUND_REPO = 'memoro';
export const ROUND_TESTS = 3;
export const ROUND_LANES = 6;
/** How often a follower reads the record. */
export const FOLLOW_MS = 5000;
/** How often the runner takes the open round's next step. */
export const ROUND_POLL_MS = 15_000;
const ROUNDS_KEPT = 50;
const MEMBERS_SHOWN = 10;
const SCHEMA = 'mc-full-rounds';

export const roundsPath = (root) => join(root, 'full-rounds.json');

const readTextOrNull = (path) => {
  try { return readFileSync(path, 'utf8'); } catch (error) { if (error?.code === 'ENOENT') return null; throw error; }
};

export function readRounds({ root = mcHome() } = {}) {
  const text = readTextOrNull(roundsPath(root));
  if (text == null) return [];
  const value = JSON.parse(text);
  if (value?.schema !== SCHEMA || value.version !== 1 || !Array.isArray(value.rounds)) throw new Error(`invalid round record: ${roundsPath(root)}`);
  return value.rounds;
}

export const openRound = (rounds, repo = ROUND_REPO) => rounds.find((round) => round.repo === repo && round.state === 'open') || null;

/** Every read-patch-write of the record: the runner, its successor and a shell may all write. */
function updateRounds({ root, lock = realLock }, change) {
  return lock(root, () => {
    const rounds = readRounds({ root });
    const result = change(rounds);
    writeJsonAtomic(roundsPath(root), { schema: SCHEMA, version: 1, rounds: rounds.slice(-ROUNDS_KEPT) }, { mode: 0o600 });
    return result;
  }, { name: 'full-round', strict: true });
}

const updateRound = (options, id, change) => updateRounds(options, (rounds) => {
  const round = rounds.find((one) => one.id === id);
  if (!round || round.state !== 'open') return null;
  change(round);
  return structuredClone(round);
});

/** The open round of `repo`, or a new one of `commit`. A start during a round is that round. */
export function startRound(repo, { root = mcHome(), commit, now = () => new Date(), lock } = {}) {
  return updateRounds({ root, lock }, (rounds) => {
    const open = openRound(rounds, repo.name);
    if (open) return { round: open, started: false };
    const round = { id: randomUUID(), repo: repo.name, path: repo.path, started_at: now().toISOString(), commit, tests: [], state: 'open', end: null };
    rounds.push(round);
    return { round, started: true };
  });
}

/* ----------------------------------------------------------------- the words */

const short = (sha) => String(sha || '').slice(0, 7);

export function memberList(members) {
  const shown = members.slice(0, MEMBERS_SHOWN).join(', ');
  return members.length > MEMBERS_SHOWN ? `${shown} and ${members.length - MEMBERS_SHOWN} more` : shown;
}

const counted = (n) => `${n} test${n === 1 ? '' : 's'}`;

function testLine(test, before) {
  const head = `test ${test.n} of ${ROUND_TESTS}:`;
  const sha = short(test.commit);
  if (test.result === 'red') {
    const repairs = test.n < ROUND_TESTS && test.mends?.length && !test.unrepaired?.length ? ' — repairs are on their way' : '';
    return `${head} ${sha} RED (${test.red.length}): ${memberList(test.red)}${repairs}`;
  }
  if (test.result === 'unmeasured') return `${head} ${sha} could not be measured (${test.reason})`;
  if (test.result === 'green') return null; // The round's end says it.
  if (!before) return `${head} ${sha} — measuring`;
  return before.result === 'red'
    ? `${head} ${sha}, main as it stood when the last repair landed — measuring`
    : `${head} ${sha}, the same commit again — measuring`;
}

/** The round as text: one line per thing that has happened, the same in a terminal and on the page. */
export function roundLines(round) {
  const lines = [`round started for ${round.repo} at ${short(round.commit)} — at most ${ROUND_TESTS} whole tests; main stays open`];
  if (round.waiting && !round.tests.length) lines.push(`test 1 of ${ROUND_TESTS}: ${short(round.commit)} — waiting for the test of main already running`);
  round.tests.forEach((test, index) => {
    const line = testLine(test, round.tests[index - 1]);
    if (line) lines.push(line);
  });
  if (round.end) lines.push(round.end.line);
  return lines;
}

/* ------------------------------------------------------------------- the end */

const minutes = (from, to) => Math.max(0, Math.round((Date.parse(to) - Date.parse(from)) / 60_000));

/**
 * Why the round is over after its last finished test, or null while it is not.
 * `mends` are main's repair entries, read by the caller.
 */
export function roundEnd(round, { mends = [], now = () => new Date() } = {}) {
  const at = now().toISOString();
  const last = round.tests.at(-1);
  if (!last?.result) return null;
  const tests = round.tests.length;
  const notGreen = (reason, line) => ({ at, green: false, reason, line });
  if (last.result === 'green') {
    return { at, green: true, reason: null, line: `round green at ${short(last.commit)} after ${counted(tests)}, ${minutes(round.started_at, at)} min` };
  }
  if (tests >= ROUND_TESTS) {
    const what = last.result === 'red' ? memberList(last.red) : `the last test could not be measured (${last.reason})`;
    const then = last.result === 'red' ? ' — repaired on main as usual, not tested again;' : ' —';
    return notGreen(what, `round ended without green after ${counted(tests)}: ${what}${then} mc test ${round.repo} --full starts a new round`);
  }
  if (last.result === 'unmeasured') {
    if (round.tests.at(-2)?.result !== 'unmeasured') return null;
    const what = `the whole test could not be measured twice in a row (${last.reason})`;
    return notGreen(what, `round ended without green: ${what}`);
  }
  const after = (what) => notGreen(what, `round ended without green after ${counted(tests)}: ${what}`);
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
    throw new Error(`git could not compare ${short(newest)} and ${short(commit)}`);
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
  if (!last) next = { n: 1, commit: current.commit };
  else if (!last.result) next = { n: last.n, commit: last.commit }; // Cut by a stop: the same test again.
  else {
    const mends = last.result === 'red' ? readMends({ root: mendRoot, repo: current.repo }) : [];
    const end = roundEnd(current, { mends, now });
    if (end) {
      updateRound(store, current.id, (one) => ended(one, end));
      say(end.line);
      return { step: 'ended', end };
    }
    if (last.result === 'unmeasured') next = { n: last.n + 1, commit: last.commit };
    else {
      const entries = last.mends.map((asked) => mends.find((one) => one.id === asked.id));
      if (entries.some((entry) => entry.state !== 'landed')) return { step: 'wait' };
      let commit;
      try {
        commit = newest(current.path, [last.commit, ...entries.map((entry) => entry.landed_commit)]);
      } catch (error) {
        say(`the round's next commit could not be found — ${error?.message || error}`);
        return { step: 'wait' };
      }
      next = { n: last.n + 1, commit };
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

/** The runner's step, with its test's narration in the nightly log like any full run's. */
export function loggedRound({ root = mcHome(), say = () => {}, ...rest } = {}) {
  const write = (message) => {
    try { appendNightlyLog(`${new Date().toISOString()}  ${message}\n`, { root }); } catch { /* a log that cannot be written is not a test that failed */ }
  };
  return advanceRound({ root, ...rest, narrate: write, say: (message) => { write(message); say(message); } });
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
