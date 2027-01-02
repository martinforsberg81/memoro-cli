/**
 * The gate round, as a machine.
 *
 * The rule it enforces: a test the change reaches is either green, or the
 * round is red — unless it is red on main too and the change does not touch
 * it (ruling 44 § 4, below). Main is not measured to find that out: ruled by
 * Martin on 2026-08-31, after the differential form spent half of every
 * round's wall clock, a second worktree and a second `npm ci` answering it.
 * What is measured is the diff: the test files the repository's selector says
 * the change reaches, and the command gates it named beside them.
 *
 * The round, in order, stopping at the first red step:
 *
 *  1. take the repository's lease, so two rounds cannot measure against each
 *     other's moving main;
 *  2. read what the pull request actually is, from `gh`;
 *  3. heal mc's standing measurement checkout — its head with the current base
 *     merged into it, so what is measured is the state after merging rather
 *     than the state the author last saw;
 *  4. run what the repository's selection reached — or, with `full`, the
 *     whole suite the repository *declared*, which is the only reading here
 *     that is about the code rather than about a change. Declared, not
 *     inferred from `npm test`: that inference is what made `--full` run 6
 *     files of memoro's 2,018 and summarise them as everything;
 *  5. run the command gates the repository's selection named;
 *  6. give the lease back, whatever happened.
 *
 * There is no merge in here, and not behind a flag either. This module answers
 * one question — is this change red — and a module that could also merge would
 * be one `if` away from a round that merged on a verdict it had not finished
 * forming. Merging lives in `repo-merge.js`, which runs this and acts on the
 * report; keeping it out of here is load-bearing rather than tidy, and a test
 * asserts against this file's source that it stays out.
 *
 * It says what it measured, never "the pull request is good". Reading the diff
 * against its contract is judgement, and judgement is not mechanical; a
 * passing suite carrying an unescalated design decision is exactly the mistake
 * that conflation would license.
 *
 * Main's health is not investigated on a PR's clock (Martin, 2026-11-04).
 * Identical landings and completed full runs record exact-SHA coverage. A PR may read
 * that evidence for unchanged test files with the same failing names, but never
 * checks out main, reproduces its failures or walks its history. Missing or stale
 * evidence fails closed; it is not proof that this PR introduced the failure.
 */
import { execFile, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { availableParallelism, loadavg, tmpdir } from 'node:os';
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, watch, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { claimLease, releaseLease } from './repo-lease.js';
import { cancelledFiles, completedAssertionRed, killedFiles, loadFailedFiles, redFiles, redNames, redNamesIn, redTests, sameFailure, tapTotals } from './tap-red.js';
import { mainsOf, redAtFrozenBase } from './gate-settle.js';
import { readMainRed, recordMainRed, redAt } from './selector-miss.js';
import { shapeMainRedTest } from './main-repair.js';
import { currentHolder } from './work-identity.js';
import { describeRunning, noteGatePhase, releaseGateLock, takeGateLock } from './gate-lock.js';
import { runShell as runShellAsync, runTool } from './child-async.js';
import { runAsync as runGitAsync } from './git.js';
import { measurementCheckout, measurementCheckoutPath } from './measurement-checkout.js';
import { cwdsOfUser, processesStandingIn } from './standing.js';
import { log } from './logger.js';
import { commandExplanation } from './red-explanation.js';
import { commandFailure, combinedOutput, writeCommandOutput } from './command-failure.js';
import { mcHome, workGatePath, workRoot } from './paths.js';
import { repoFileSlug } from './repo-snapshot.js';
import { dependencyTree } from './dependency-tree.js';
import { regenerateDerived } from './repo-derived.js';
import { ensureSharedDeps } from './shared-deps.js';
import { prepareCacheDir, prepareCandidate } from './prepare-cache.js';
import { duplicateRow } from './archive-plan.js';
import { readRounds, recordRound } from './repo-round-log.js';
import { PROCESS_PROGRESS_PRELOAD, TIMES_REPORTER, answeredFiles, measuredSeconds, outputCut, recordTestTimes, recordTooSlow, progressTracker, processProgress, runProgress, slowTests, testsMeasured } from './test-times.js';
import { UNKNOWN, declarationFor, expandSweep, joinPicked, gateLaneOf, repoDeclarationPath, tablePath } from './repo-gate-table.js';
import { intakeDir } from './helper-collect.js';
import { areaKeysOnDisk, keyProposalsDir } from './area-proposals.js';
import { classifiedEmptyChange, GATE_MEASUREMENT_VERSION, commandIdentity, findGreen, findGreenForHead, gateConfiguration, selectionHash } from './gate-greens.js';
import { ensure as ensureDocker, needsDocker, release as releaseDocker } from './docker.js';
import { repoNameOf } from './repos.js';
import { nodeTestScript, scriptTimeoutAt, timeoutMs as positiveMs, timeoutValues } from './gate-local.js';

export const GATE_SCHEMA = 'mc-repo-gate';
export const GATE_VERSION = 1;

/**
 * Thrown by a phase that would start after the round was stopped from outside
 * (`runGate`'s `signal`). The round catches it and ends `stopped_at: 'gone'`.
 */
export class RoundAborted extends Error {}

/** The reason an aborted signal carries, as the round words it. */
function abortReason(signal) { return String(signal?.reason?.message || signal?.reason || 'the round was stopped'); }

/**
 * Where the throwaway worktree lives: under the work root, never inside the
 * repository.
 *
 * It lived under `mcHome()` until 2026-09-03, which is somewhere no dependency
 * tree is — so the candidate ran the same five-files-short suite every
 * workarea used to, and paid an `npm ci` of its own to stop doing it. The work
 * root is where mc keeps the one tree (`paths.js`, `WORK_GATE` beside
 * `SHARED_DEPS`), and a candidate two directories under it resolves that tree by
 * node's own parent walk.
 */
export function gateRoot(env = process.env) {
  return workGatePath(env);
}

/**
 * Run the gate round and report what it found.
 *
 * Everything the round touches outside this process is injectable — `git`,
 * `gh`, and the suite runner — because the one thing that cannot be asserted
 * in a test suite is a real forty-minute suite run against a real remote. The
 * defaults are the real thing.
 *
 * `holder` is read once, here, from wherever the caller is standing. The round
 * spends its life in temporary worktrees outside the work root, and a lease
 * taken from in there would be held by `user@host` instead of by the area
 * doing the work — a lease nobody can find the owner of. Nothing below ever
 * changes this process's working directory; every command is given its `cwd`.
 */
export async function runGate({
  repoPath,
  pr,
  // Several pull requests measured as one candidate (A3, 2026-08-23): with
  // eleven in the queue and every round 5–13 minutes holding the suite
  // right, the round — not the computation — was the bottleneck. One tree
  // with all of them merged in, the suite once, and each pull
  // request's own tests still run by themselves so the batch never hides
  // which one carried which test. `pr` alone is the single-PR round it
  // always was.
  prs = null,
  // The whole suite on one tree, instead of the files the diff reaches. It is
  // the one reading here that is about the code rather than about a change,
  // and with no pull request it measures the default branch as fetched. Asked
  // for by `mc test <repo> --full`, and taken on an interval by `mc test
  // nightly`, which calls this function with this flag rather than copying
  // what it does.
  full = false,
  // Partial execution of the full selector, always in a separate checkout.
  sweep = null,
  // The full run of the default branch — the runner's, a deploy's, a hand-typed
  // `mc test <repo> --full` — beside the merge lane rather
  // than in it (Martin, 2026-11-13): no round lock, no phase notes in the lane's
  // lock file, and its own measurement checkout (`<slug>/full`) instead of the
  // merger's (`<slug>/candidate`), so merges, sessions and full runs proceed at
  // once. Only with `full` and no pull request; the caller takes no lease for it
  // (`holdLease: false`), since it merges nothing. A `--full` asked about a pull
  // request stays in the lane.
  isolated = false,
  // An exact commit to pin for an isolated full run (a deploy's main full run):
  // measure that commit even if `origin/main` has moved on meanwhile.
  expectedSha = null,
  // The test lanes, when the caller declares them (the full run's
  // `fullRunLanes`); null asks `testLanes` for the round's mode.
  lanes: declaredLanes = null,
  // The round log's own word for what this round is (`check`, `merge`,
  // `full`, `nightly`, …) — the same word `noteGatePhase` and `takeGateLock`
  // write beside the pid, so a reader of the lock sees what a reader of the
  // round log sees. Left null, it is guessed from `full` below, which is
  // right for every caller that never named one (nightly's whole-suite
  // round included) and wrong for none: an explicit `mode` always wins.
  mode = null,
  tests = null,
  holder = currentHolder(),
  root = mcHome(),
  env = process.env,
  git = null,
  gh = null,
  suite = null,
  select = selectFiles,
  // How the command gates the selection named are run (`commandShell` when
  // null): asynchronous, after the suite has finished.
  shell: gateShell = null,
  // The `{ ensure, release }` a command gate that `needs: ['docker']` is given;
  // null means src/mc/docker.js's own, and a test hands in a fake.
  docker = null,
  // The pid a Docker lease and the `mc.holder` label name: the process running
  // this round, which is the merger's pid in a merge.
  holderPid = process.pid,
  onProgress = () => {},
  onRed = null,
  admitPr = null,
  // Stops the round from outside: step 2 of round-abort, the merger's watch.
  signal = null,
  clock = () => Date.now(),
  // Monotonic milliseconds for the intervals (`report.intervals`); the wall clock
  // above stays the round's record. Injected so a test can make both deterministic.
  monotonic = () => globalThis.performance.now(),
  // How the round's ceiling is armed: `(fire, ms) => cancel`, a timer of `ms`
  // by default. A test hands in one it fires itself, at the moment its stuck
  // child is reached, rather than waiting the ceiling out.
  armCeiling = (fire, ms) => {
    const timer = setTimeout(fire, ms);
    timer.unref?.();
    return () => clearTimeout(timer);
  },
  // Poll progress independently of the ceiling; injectable for the fixture clock.
  armStall = (fire, ms) => {
    const timer = setInterval(fire, Math.min(1000, ms));
    timer.unref?.();
    return () => clearInterval(timer);
  },
  // Whether the round owns the lease or is running inside somebody else's.
  //
  // The merge step has to hold one lease across the gate *and* the merge — a
  // round that let go in between would be measuring against a main another
  // round was free to move. So it claims first and passes `holdLease: false`,
  // and this module neither takes nor gives back what it did not claim.
  holdLease = true,
  // Whether the round installs its own SIGINT/SIGTERM handler, which gives
  // the lease and the round lock back and exits. `mc test` and `mc merge
  // --check` want that. The merger does not: its own handler lets the jobs in
  // flight finish, and a round that exits under it would end them all. With
  // `false` the `finally` below gives both back.
  signals = true,
  // Read already-measured exact-base health, without replaying main (2026-11-04).
  readMainEvidence = readMainRed,
  // Runs red files the change leaves alone at the round's base, to tell main's red
  // from the change's (Martin, 2026-11-10); a test stands in for it.
  redAtBase = redAtFrozenBase,
  // Explicit receipt binding for a caller that has one; null is every round today.
  evidence = null,
  candidateCwds = undefined,
  // How a process's group is read and how a process is ended, for the processes this round left in its worktree.
  processGroupOf = realProcessGroup,
  killProcess = realKill,
  // Told the process group of each test batch and command gate group as it starts:
  // a full run's claim records them, so a starter that is gone still holds the
  // claim while its suite lives (`full-run-claim.js`).
  onSpawn = null,
} = {}) {
  if (sweep && (!full || !isolated || holdLease || pr != null || prs?.length)) {
    throw new Error('a sweep requires an isolated full selector and its own checkout, with no pull request or lease');
  }
  const startedAt = clock();
  const origin = monotonic();
  // Where the repository may keep what it learns about its own tests between
  // rounds (MC_SELECTION_STATE), and whether this round may write there
  // (MC_SELECTION_STATE_WRITE). A directory under mc's home per repository,
  // never inside it: the candidate is healed before every round, so a
  // selector that learns from its runs has nowhere else to keep it. Written
  // only by a whole-suite run of the default branch as fetched — the nightly,
  // or a person's `--full` — because that is the one tree that is main and not
  // somebody's unlanded change. Every round reads it. What goes in it is the
  // repository's business; mc only gives it a place.
  env = selectionState(env, {
    root, repoPath, writes: !sweep && Boolean(full) && pr == null && !(Array.isArray(prs) && prs.length),
  });
  // A dev server this round's tests start waits in the admission queue as a
  // gate round, which goes ahead of screenshots after two minutes (`dev-queue.js`).
  // A session's `mc gate` has named its round already; a merge round names its own.
  if (!env.MC_GATE_ROUND) env = { ...env, MC_GATE_ROUND: `gate-${process.pid}-${startedAt}` };
  // The narration goes two places. `onProgress` is the operator's stderr and
  // scrolls away with the pane; the log keeps it under this run's id, so a
  // round that is killed still says how far it had got and what it had decided
  // by then — the thing that was missing on 2026-08-30. One funnel, so a line
  // cannot reach one and miss the other.
  // The repository's lane (gate-lock.js), which this round's lock is in.
  const lane = gateLaneOf(repoPath);
  // Beside the lane: only a whole suite of the default branch, no pull request.
  const beside = Boolean(isolated) && Boolean(full) && pr == null && !(Array.isArray(prs) && prs.length);
  // A full run measures to the end of its list (mc-tests/full-run-follows-main,
  // D2): a red suite batch, a failed declared or selected gate and a red file or
  // gate in the alone phase are each recorded here, and the round goes on. A merge
  // round and a session's gate stop at the first red, as they always did.
  const toEnd = beside;
  const reds = [];
  let measuredToEnd = false;
  const say = (message) => {
    log('gate.say', { text: message });
    if (!beside) noteGatePhase({ root, message, lane });
    try { onProgress(message); } catch { /* progress is a courtesy */ }
  };

  // Bound to the `env` this round was given rather than to the process's own.
  // A round that took an environment and then resolved its binaries against a
  // different one is answering a question nobody asked, and it is why a test
  // that put a stub `gh` on the PATH still reached the real one.
  // The round-wide stall signal exists before any child starts, and bounds
  // every await even when an injected child ignores its signal.
  const deadlineController = new AbortController();
  const stopSignal = deadlineController.signal;
  // Reporter progress names unfinished work and detects forward motion.
  const progress = progressTracker();
  const pendingTestRuns = new Set();
  let lastProgress = clock();
  let progressSeen = JSON.stringify([]);
  const progressed = () => { lastProgress = clock(); };
  const activeCommands = new Set();
  const activePhases = new Set();

  // The signal a child is started with: the caller's and the stall detector's, read
  // when the child starts, which is after `signal` is combined below.
  const childSignal = () => signal;
  // A child may ignore its signal (a stub, a process that never reads it). The
  // round must not wait for it past a stall, so the wait is cut there and
  // the round unwinds through `RoundAborted`; the child is still signalled.
  const untilStopped = (value) => new Promise((resolve, reject) => {
    const stop = () => reject(new RoundAborted(abortReason(stopSignal)));
    if (stopSignal.aborted) {
      Promise.resolve(value).catch(() => {});
      return stop();
    }
    stopSignal.addEventListener('abort', stop, { once: true });
    Promise.resolve(value).then((done) => {
      stopSignal.removeEventListener('abort', stop);
      resolve(done);
    }, (thrown) => {
      stopSignal.removeEventListener('abort', stop);
      reject(thrown);
    });
  });
  const bounded = (call) => (...args) => stopSignal.aborted
    ? Promise.reject(new RoundAborted(abortReason(stopSignal))) : untilStopped(call(...args));
  const run = (tool) => (args, options = {}) => runTool(tool, args, { cwd: options.cwd, env, signal: childSignal() });
  // The raw git is kept for the workspace's own clean-up, which runs after the
  // stall signal has fired and must not be cut short by it.
  const askGitRaw = git || ((args, options = {}) => runGitAsync(options.cwd, args, { env }));
  const askGit = bounded(askGitRaw);
  const askGh = bounded(gh || run('gh'));
  // The selector's resource classes, once the round has read them: a file
  // classed `sqlite` or `heavy` runs after the standard batch, `heavy` one at
  // a time, as memoro's own runner runs it (gate-round-under-load, item 6).
  let fileClasses = {};
  const runShell = gateShell || commandShell;

  const numbers = (Array.isArray(prs) && prs.length ? prs : [pr]).filter((n) => n !== null && n !== undefined).map(Number);
  const batch = numbers.length > 1;
  // `mc test <repo> --full` names no pull request: there is nothing to merge
  // in, and the one tree is the default branch as fetched.
  const wholeSuite = Boolean(full);
  const gateMode = mode || (sweep ? 'sweep' : wholeSuite ? 'full' : 'merge');
  // The round's lanes, answered once, and the load they were answered at: a
  // merge, check or full round runs at least `MERGE_LANES_MIN`, a session's
  // gate the free cores (`testLanes`). The round record names both.
  const load = Math.round(loadavg()[0] * 10) / 10;
  const lanes = Number.isInteger(declaredLanes) && declaredLanes > 0 ? declaredLanes : testLanes({ env, load, mode: gateMode });
  // The process groups this round's own spawns lead (`spawned`, told at each spawn):
  // what stands in the round's own worktree after it and leads back to one of these is its own.
  const ownGroups = new Set();
  let groupRecordError = null;
  // `where` names this round in the too-slow file (`recordTooSlow`): its pull requests, or the whole suite.
  const timesOf = { root, repo: lane, where: numbers.length ? numbers.map((n) => `#${n}`).join(' ') : sweep ? 'sweep' : 'full', track: progress.track, complete: progress.complete,
    trackProcesses: progress.trackProcesses, completeProcesses: progress.completeProcesses, spawned: (pid) => {
      if (!Number.isInteger(pid)) return;
      ownGroups.add(pid);
      try { onSpawn?.(pid); }
      catch (error) {
        groupRecordError = new Error(`could not record process group ${pid} in the full-run claim: ${error.message}`, { cause: error });
        throw groupRecordError;
      }
    } };
  // Every test the round's runs measured, all on the candidate: the ones over the
  // slow-test indicator are named in the report (`slow_tests`), never its red.
  const measuredTests = [];
  // What a whole test planned and which of its files answered: a member
  // without a verdict is named (`report.unanswered`) and never counted green.
  let planned = null;
  const answered = new Set();
  let returned = 0;
  let answersSaid = false;
  const noteAnswered = (result) => {
    returned++;
    if (!Array.isArray(result?.answered)) return;
    answersSaid = true;
    result.answered.forEach((file) => answered.add(file));
  };
  const withoutVerdict = () => {
    const alone = new Map(report.alone.files.filter((row) => row.outcome !== 'killed').map((row) => [row.file, row]));
    const files = planned.files.filter((file) => !alone.has(file)
      && (!answered.has(file) || report.unmeasured.files.includes(file)));
    const verdicts = new Set([
      ...report.extra_gates.filter((gate) => gate.ran !== false && gate.exit_code !== 124 && !gate.signal).map((gate) => gate.name),
      ...report.alone.gates.filter((row) => row.outcome !== 'unmeasured').map((row) => row.name),
    ]);
    return { files, commands: planned.commands.filter((name) => !verdicts.has(name)) };
  };
  const runSuite = async (options) => {
    // `times` goes to an injected suite too: it is how a suite reports its
    // files' progress to the stall watchdog, and a test drives that through it.
    // No clock in a round: a suite that still makes progress runs to its end
    // (Martin, 2026-12-06); the round's no-progress watchdog is the hang guard.
    const result = await (suite || ((one) => realSuite({ ...one, env, lanes, signal })))({ timeoutMs: null, ...options, times: timesOf });
    measuredTests.push(...(result?.tests || []));
    noteAnswered(result);
    progressed();
    return result;
  };
  const runTests = async (options) => {
    const ownProgress = progressTracker();
    const request = { files: options.files || [], progress: ownProgress };
    pendingTestRuns.add(request);
    const times = { ...timesOf,
      track: (file) => { progress.track(file); ownProgress.track(file); },
      complete: (file) => { progress.complete(file); ownProgress.complete(file); },
    };
    const result = await (tests || realTests)({ env, lanes, classes: fileClasses, signal, timeoutMs: null, ...options, times });
    progressed();
    measuredTests.push(...(result?.tests || []));
    noteAnswered(result);
    if (tapTotals(result.tap).finished && !result.aborted && !result.timedOut && !result.error) pendingTestRuns.delete(request);
    return result;
  };
  const label = sweep ? 'the sweep' : numbers.length ? (batch ? numbers.map((n) => `#${n}`).join(' ') : `#${numbers[0]}`) : 'the whole suite';
  // Where this round writes a failed command gate's whole output: one directory
  // per round under the work root's runner, named in the gate's record.
  const commandOutputDir = join(workRoot(env), 'runner', 'gate-output', `${repoNameOf(repoPath)}-${numbers.length ? numbers.join('-') : sweep ? 'sweep' : 'full'}-${new Date(Number.isFinite(startedAt) ? startedAt : Date.now()).toISOString().replace(/[:.]/gu, '-')}`);
  // What a command gate that needs Docker is leased and labelled with.
  const dockerIo = docker || { ensure: ensureDocker, release: releaseDocker };
  const dockerLabel = { run: `${gateMode} ${label}`, repo: repoNameOf(repoPath) };

  const report = {
    schema: GATE_SCHEMA,
    version: GATE_VERSION,
    repo: repoPath,
    // What was measured, as a word: the diff a pull request makes, or the
    // repository's own suite on one tree.
    full: wholeSuite && !sweep,
    ...(sweep ? { sweep: { members: [], left_out: [], complete: false } } : {}),
    pr: { number: numbers[0] ?? null, head: null, base: null, head_sha: null, title: null },
    // The batch, when there is one: every pull request's facts and its own
    // tests, in the order they were merged into the candidate. Null for a
    // single round, whose facts are `pr` and whose tests are `pr_tests`.
    prs: batch ? numbers.map((number) => ({ number, head: null, base: null, head_sha: null, title: null, pr_tests: null })) : null,
    holder: holder.name,
    ok: false,
    merged: false,
    stopped_at: null,
    reason: null,
    command: null,
    declaration: null,
    // The branch the candidate was measured against, and the commit it stood
    // at when the round fetched. Not a measurement of it — nothing is run
    // there — but `mc merge` has to know whether the ground moved between the
    // round and the landing, and this is the ground.
    base: null,
    // What the round measured, when the repository selects by diff: the files
    // the change reaches. Null when the repository has no `select`, or when
    // `--full` asked for the whole suite instead.
    selection: null,
    // What the round ran when it ran a whole suite: the command, and whether
    // the repository declared it or it is the `npm test` fallback. Null when
    // a selection ran instead.
    full_suite: null,
    extra_gates: [],
    unmeasured: { files: [], gates: [] },
    alone: { files: [], gates: [] },
    // Previously measured exact-base health, read only after a candidate red.
    // Missing or stale evidence never triggers a main run or attribution walk.
    main_red: null,
    // The red files the round went on past: exact-base standing evidence, and
    // untouched by the change (ruling 44 § 4). Named in the verdict as not
    // counted; null when there were none.
    main_red_files: null,
    // Main's red the round found by running untouched red files at its base:
    // `{ base, files, tests }`, which the merger turns into a repair goal
    // (`main-repair.js`). Null when the round found none.
    main_repair: null,
    // What was red in the round and green when run once more alone, in the
    // files and command gates the declaration names `retry_once` (ruling 44
    // § 5): `{ files, names, gates }`. Null when nothing flipped.
    flipped: null,
    // The pull request's own tests: every `*.test.js` it adds or changes, run
    // on the candidate after the suite (D-0157). `files: []` when it touches
    // none, which is said rather than left blank.
    pr_tests: null,
    // The declared derived artifacts, regenerated after the merge: which
    // files changed, and the commit that carries them in the candidate. Null
    // when the repository declares none.
    derived: null,
    candidate: null,
    // The green `mc gate` recorded, when the round took it instead of
    // measuring (`gate-greens.js`): `{ mode: 'exact', at, session }` for this
    // exact tree and selection, or `{ mode: 'delta', at, session,
    // delta_paths, rerun_files, rerun_commands }` for the pull request's own
    // head tree with only what main's movement reaches run again (ruling 47).
    // Null when it measured the whole selection.
    reused: null,
    // The reuse decision, including why a round measured instead. Kept beside
    // `reused` so existing readers retain their nullable success-only field.
    reuse: null,
    // The prefix trees of a batch candidate as it was built, `T_1..T_N`:
    // what main must be, byte for byte, after each landing. Null for a
    // single round; `T_N` equals `candidate.tree`.
    candidate_trees: null,
    // The verdict as a word a reader can branch on: `green`, `red`, or
    // `stopped`. There is no third pass any more — `no-new-red` was the
    // differential form's word for "no dirtier than main", and the round no
    // longer measures main to be able to say it.
    verdict: null,
    // Wall clock per step (A5). Four decisions about cost were taken one day
    // without a single number from the tool itself; the next one is measured.
    timings: {},
    // Every step as it ran, wall and monotonic, relative to the round's start for
    // the monotonic pair. Intervals can overlap (selection beside an earlier red), so their `ms` are not a breakdown of `duration_ms`.
    intervals: [],
    // The lanes the round's tests ran at and the load they were answered at
    // (`testLanes`); the round record names both.
    lanes,
    load,
    started_at: new Date(startedAt).toISOString(),
    finished_at: null,
    duration_ms: null,
  };
  // Every await is bounded by the stall signal, including a child that ignores it.
  const interval = (step, wallFrom, wallTo, monoFrom, monoTo) => {
    report.intervals.push({ step, start_wall: new Date(wallFrom).toISOString(), end_wall: new Date(wallTo).toISOString(),
      start_ms: monoFrom - origin, end_ms: monoTo - origin, ms: monoTo - monoFrom });
  };
  const timed = async (step, fn) => {
    if (signal?.aborted) throw new RoundAborted(abortReason(signal));
    const from = clock();
    const fromMono = monotonic();
    activePhases.add(step);
    try { return await untilStopped(fn()); } finally {
      activePhases.delete(step);
      const to = clock();
      report.timings[step] = (report.timings[step] || 0) + (to - from);
      interval(step, from, to, fromMono, monotonic());
      say(`${step} took ${seconds(report.timings[step])}`);
    }
  };

  const finish = (stoppedAt, reason) => {
    if (groupRecordError) {
      stoppedAt = 'threw';
      reason = groupRecordError.message;
    }
    // A full run's recorded reds are its answer: the end of the list is red when
    // any of them is, and a stop that ends the round early still names them.
    if (toEnd && reds.length) {
      const named = reds.map((one) => one.reason).join(' — and ');
      if (stoppedAt === null) {
        stoppedAt = reds.some((one) => one.stopped_at === 'red') ? 'red' : 'selected-gate';
        reason = named;
      } else {
        reason = `${reason}; red before it: ${named}`;
      }
    }
    if (sweep) report.sweep.complete = measuredToEnd;
    if (planned && (answersSaid || !returned)) report.unanswered = withoutVerdict();
    report.stopped_at = stoppedAt;
    const unmeasured = [...report.unmeasured.files, ...report.unmeasured.gates];
    report.reason = reason && !measuredToEnd && ['red', 'pr-tests', 'selected-gate', 'extra-gate'].includes(stoppedAt) && unmeasured.length
      ? `${reason}; not measured in the initial run: ${unmeasured.join(', ')}` : reason;
    report.slow_tests = slowTests(measuredTests);
    report.ok = stoppedAt === null;
    report.verdict = verdictFor(report);
    const ended = clock();
    report.finished_at = new Date(ended).toISOString();
    report.duration_ms = ended - startedAt;
    return report;
  };
  // A red a round stops at: the finished report, or for a full run null after the
  // red is recorded (`reds`) so that the caller goes on to the rest of its list.
  const stopsHere = (stoppedAt, reason) => {
    if (!toEnd) return finish(stoppedAt, reason);
    reds.push({ stopped_at: stoppedAt, reason });
    say(`${reason} — recorded; measuring the rest of the list`);
    return null;
  };

  if (holdLease) {
    // Taken for the length of this process, and it says so (lease-owner.js):
    // a round cut short by a kill leaves a lease its pid can answer for.
    const lease = claimLease({ repoPath, errand: `gate round for ${label}`, holder, ownerPid: process.pid, root });
    if (!lease.ok) {
      const held = lease.lease;
      return finish('lease', `${repoPath} is held by ${held.holder}${held.errand ? ` for “${held.errand}”` : ''}`);
    }
    say(`lease taken by ${holder.name}`);
  }

  // What this repository needs, read before any work is done. A round that
  // cannot know whether the suite will be complete is a round whose green
  // means nothing, so it stops here rather than after two suite runs. Read
  // before the lock.
  let declared = sweep ? null : declarationFor(repoPath, { root, env });
  if (declared && !declared.ok) {
    if (holdLease) releaseLease({ repoPath, holder, root });
    return finish('declaration', declared.reason);
  }

  // One gate round at a time per repository (gate-lock.js). A full suite
  // pins the cores for a minute and a half, and this round runs two; two
  // rounds at once make both slower and both flakier, and the flakiness lands
  // on whichever pull request happened to be measured.
  //
  // A file and a pid, and nothing else. What was here was "the suite right" —
  // a lease with an errand, a liveness verdict, a --force release, an inbox
  // message, a row on the page and four verbs of its own. Four hundred lines
  // of vocabulary for "one at a time", under a name nobody could say without
  // explaining it.
  //
  // The scheduled full run takes none of it (`isolated`): it measures main in a
  // checkout of its own and never waits for, or holds up, a merge round.
  const held = beside ? { ok: true, took: false } : takeGateLock({ repo: repoFileSlug(repoPath), pr: numbers[0] ?? null, mode: gateMode, root, lane });
  if (!held.ok) {
    if (holdLease) releaseLease({ repoPath, holder, root });
    return finish(held.error ? 'reservation' : 'busy', held.error || describeRunning(held.running, lane));
  }
  const ownGateLock = held.took;
  if (beside) say(`${sweep ? 'sweep' : 'full run'} started (pid ${process.pid}) — beside the ${lane} lane, in its own checkout, at ${lanes} test lane${lanes === 1 ? '' : 's'}`);
  else if (ownGateLock) say(`gate round started (pid ${process.pid}) — one at a time in the ${lane} lane`);
  else say('the round lock could not be written — running anyway; another round could overlap this one');

  // The repository ceiling is information, not a verdict. Only no progress
  // for the stall window stops the group and releases its lane.
  const externalSignal = signal;
  signal = externalSignal ? AbortSignal.any([externalSignal, stopSignal]) : stopSignal;
  let roundTimeoutMs = declared?.declaration.round_timeout_ms || suiteTimeoutMs(env);
  const stallMinutes = Number(env.MC_ROUND_STALL_MINUTES);
  const stallMs = Number.isFinite(stallMinutes) && stallMinutes > 0 ? stallMinutes * 60_000 : ROUND_STALL_MS;
  let stalled = false;
  let stallReason = null;
  const relativeFile = (file) => {
    const prefixes = [headDir, ...(existsSync(headDir) ? [realpathSync(headDir)] : [])];
    const prefix = prefixes.find(dir => file.startsWith(`${dir}/`));
    return prefix ? file.slice(prefix.length + 1) : file;
  };
  const pendingFiles = () => {
    const runs = progress.read();
    // A whole suite's files in flight are the ones whose process is running
    // (`processes`): the reporter names a file only once a test in it has ended.
    return [...new Set([...runs.unfinished.map(relativeFile), ...progress.processes().running.map(relativeFile), ...[...pendingTestRuns].flatMap(request => {
      const done = new Set(request.progress.read().finished.map(one => relativeFile(one.file)));
      return request.files.map(relativeFile).filter(file => !done.has(file));
    })])];
  };
  const stopStalled = (why) => {
    // Once: the poll goes on until the round unwinds, and a later poll must not
    // rewrite what was in flight at the moment the round was stopped.
    if (stalled) return;
    stalled = true;
    report.stalled_files = pendingFiles();
    report.stalled_gates = [...activeCommands];
    stallReason = `${why} — files in flight: ${nameSome(report.stalled_files) || 'none named'}; gates in flight: ${nameSome(report.stalled_gates) || 'none'}; phase: ${[...activePhases].join(', ') || 'final checks'}; load ${Math.round(loadavg()[0] * 10) / 10}`;
    deadlineController.abort(new Error(stallReason));
  };
  const sayCeiling = () => {
    const runs = progress.read();
    const finished = Math.max(runs.finished.length, progress.processes().exited);
    say(`past its ${Math.ceil(roundTimeoutMs / 1000)} s ceiling at load ${Math.round(loadavg()[0] * 10) / 10} — ${finished} of ${finished + pendingFiles().length} files finished, going on`);
  };
  let cancelCeiling = armCeiling(sayCeiling, roundTimeoutMs);
  // Forward motion is a test file the reporter finished, or a test file's
  // process that exited (`test-progress-preload.mjs`). The second is what a
  // whole suite shows while node's in-order reporter waits on a slow file ahead;
  // without it every full run longer than the window was called stalled
  // (2026-11-13: memoro's reporter is never seen at all, and memoro-cli's froze
  // at 91 files behind one that never ended).
  const cancelStall = armStall(() => {
    const signature = JSON.stringify([progress.read().finished, progress.processes().exited]);
    if (signature !== progressSeen) { progressSeen = signature; progressed(); }
    if (clock() - lastProgress >= stallMs) stopStalled(`no progress for ${stallMs / 60_000} min`);
  }, stallMs);
  // A completed command is progress; its invocation names a stalled child.
  // Its process group is the round's own, so what it leaves standing in the
  // worktree is ended with the round (`endOwnProcesses`).
  const ownSpawn = (options) => (pid) => { timesOf.spawned(pid); options?.onSpawn?.(pid); };
  // A command that runs test files of its own (memoro's `test:postgres-pilot`)
  // gets the whole suite's heartbeat: each file's process that exits is progress,
  // and the one left running is named. Without it a command longer than the stall
  // window was stopped while it still worked (2027-01-02).
  const trackedCommand = async (command, options) => {
    activeCommands.add(command);
    const beatFile = join(tmpdir(), `mc-test-progress-${randomUUID()}.jsonl`);
    const childEnv = options?.env || env;
    progress.trackProcesses(beatFile);
    try {
      const finished = await runShell(command, { ...options, onSpawn: ownSpawn(options),
        env: { ...childEnv, NODE_OPTIONS: `${childEnv.NODE_OPTIONS || ''} --import=${PROCESS_PROGRESS_PRELOAD}`.trim(), MC_TEST_PROGRESS: beatFile } });
      if (groupRecordError) {
        deadlineController.abort(groupRecordError);
        throw groupRecordError;
      }
      return finished;
    }
    finally {
      activeCommands.delete(command);
      progress.completeProcesses(beatFile);
      rmSync(beatFile, { force: true });
      progressed();
    }
  };

  // Abort through the ordinary finally path so children stop before the
  // lane is released. Exiting inside the handler skips that path.
  const onSignal = (received) => {
    log('gate.killed', { repo: repoFileSlug(repoPath), signal: received, pr: label, holder: holder?.name || null });
    try {
      recordRound({
        ok: false, stopped_at: 'killed', reason: `cut short by ${received}`, repo: repoPath,
        ...(numbers.length > 1 ? { batch: { prs: numbers, merges: [] } } : { pr: { number: numbers[0] } }),
        holder: holder?.name || null, started_at: new Date(startedAt).toISOString(),
      }, { mode: gateMode, root });
    } catch { /* abort and cleanup still run */ }
    process.exitCode = 128 + (received === 'SIGINT' ? 2 : 15);
    deadlineController.abort(new Error(`cut short by ${received}`));
  };
  const caught = signals ? ['SIGINT', 'SIGTERM'] : [];
  for (const signal of caught) process.on(signal, onSignal);

  if (declared) report.declaration = { source: declared.source, ...declared.declaration };

  const checkoutName = beside ? (sweep ? 'sweep' : FULL_RUN_CHECKOUT) : 'candidate';
  const headDir = measurementCheckoutPath(repoPath, workRoot(env), checkoutName);

  try {
    // What the pull request actually is, rather than what the caller believes.
    // A number is all the caller has; the branch, its head, and the branch it
    // is aimed at all come from the forge.
    const all = [];
    for (const number of numbers) {
      const facts = await prFacts({ gh: askGh, git: askGit, repoPath, pr: number, say });
      if (!facts.ok) return finish('pr', facts.reason);
      all.push(facts.pr);
      say(`#${facts.pr.number} — ${facts.pr.head} into ${facts.pr.base}`);
    }
    const facts = { pr: all[0] || null };
    if (facts.pr) Object.assign(report.pr, facts.pr);
    if (batch) {
      for (const [index, item] of all.entries()) Object.assign(report.prs[index], item);
      // One base, or it is not one candidate: a tree with two pull requests
      // aimed at different branches measures nothing anybody will land.
      const bases = [...new Set(all.map((item) => item.base))];
      if (bases.length > 1) return finish('pr', `the batch aims at ${bases.length} different bases (${bases.join(', ')}) — one round per base`);
    }
    for (const item of all) {
      const denied = admitPr?.(item);
      if (denied?.stop) return finish(denied.stop, denied.reason);
    }

    // Fresh, always. What is measured is the tree after the current base has
    // been merged in, and a stale remote-tracking ref is how a round measures
    // a main that moved an hour ago.
    const fetchRef = sweep ? 'origin/main' : null;
    const fetchArgs = fetchRef
      ? ['fetch', 'origin', '--no-tags', '--no-prune', `+refs/heads/${fetchRef.slice('origin/'.length)}:refs/remotes/${fetchRef}`]
      : ['fetch', 'origin', '--prune'];
    const fetched = await timed('fetch', async () => {
      const first = await askGit(fetchArgs, { cwd: repoPath });
      // Git rejected a ref update because another fetch changed its old value.
      // Re-read from origin once; never turn a failed fetch into a measurement.
      const collision = first.status !== 0 && trim(first.stderr).match(/^error: cannot lock ref 'refs\/remotes\/origin\/[^'\r\n]+': is at [0-9a-f]+ but expected [0-9a-f]+$/mu);
      if (!collision) return first;
      say(`fetch collided with a concurrent ref update; retrying once — ${collision[0]}`);
      return askGit(fetchArgs, { cwd: repoPath });
    });
    if (fetched.status !== 0) return finish('fetch', trim(fetched.stderr) || 'git fetch failed');

    // The branch the change is aimed at — or, with no pull request to ask it
    // of, the default branch as the remote itself names it. Assuming `main`
    // here would measure a tree nobody asked about on a repository that calls
    // it something else, so it is read, and a repository that will not say is
    // a stop.
    const baseRef = facts.pr ? `origin/${facts.pr.base}` : fetchRef || await defaultBaseRef({ git: askGit, repoPath });
    if (!baseRef) return finish('base', 'no pull request named a base and origin does not say which branch is its default');
    const pinSha = !facts.pr && expectedSha ? expectedSha : null;
    const resolved = await askGit(pinSha ? ['rev-parse', '--verify', `${pinSha || baseRef}^{commit}`] : ['rev-parse', baseRef], { cwd: repoPath });
    report.base = { ref: baseRef, commit: (!pinSha || resolved.status === 0) ? trim(resolved.stdout) || null : null };
    if (pinSha && (!report.base.commit || report.base.commit !== expectedSha)) {
      return finish('base', `${baseRef} does not have the expected full-run commit ${expectedSha}`);
    }

    const suitePlan = (contentDir) => {
      const selectCommand = wholeSuite ? declared.declaration.select_full : declared.declaration.select;
      const commandLine = suiteCommand({ repoPath: contentDir, declaration: declared.declaration, root });
      return { selectCommand, selects: Boolean(selectCommand), commandLine };
    };
    let planForSuite = declared && suitePlan(repoPath);
    if (planForSuite && !planForSuite.commandLine.ok && !planForSuite.selects) return finish('suite', planForSuite.commandLine.reason);

    const candidate = await measurementCheckout({
      repoPath, sha: facts.pr && !batch ? facts.pr.head_sha : pinSha ? report.base.commit : baseRef,
      git: askGit, cwds: candidateCwds, root: workRoot(env), name: checkoutName,
    });
    if (!candidate.ok) {
      // Who stands there, for the deploy mend: pid, command line and cwd.
      if (candidate.holders?.length) report.holders = candidate.holders;
      return finish('worktree', candidate.reason);
    }
    say(beside ? `using the ${sweep ? 'sweep' : 'full run'}'s own measurement checkout ${headDir}` : `using the merger's measurement checkout ${headDir}`);

    if (!facts.pr) {
      say(pinSha
        ? `measuring ${baseRef} at ${report.base.commit.slice(0, 7)} — ${sweep ? 'the sweep' : 'the whole suite'}, one tree`
        : `measuring ${baseRef} as fetched — ${sweep ? 'the sweep' : 'the whole suite'}, one tree`);
    } else if (!batch) {
      // The candidate is measured *after* merging the current base into it. A PR
      // that is green against the main its author branched from and red against
      // the main it is about to land on is exactly the collision this exists to
      // catch, and it is invisible if the head commit is tested on its own.
      const merged = await askGit(['merge', '--no-edit', baseRef], { cwd: headDir });
      if (merged.status !== 0) {
        return finish('merge', `#${facts.pr.number} conflicts with ${baseRef} — ${trim(merged.stdout) || 'merge failed'}`);
      }
      say(`merged ${baseRef} into the candidate`);
    } else {
      // The batch candidate is the base with every head merged in, in the
      // order given — the tree main would be after landing them in that
      // order. A conflict names the pull request that could not go in, so
      // the caller can fall back to one round per pull request and say so.
      report.candidate_trees = [];
      for (const item of all) {
        const merged = await askGit(['merge', '--no-edit', item.head_sha], { cwd: headDir });
        if (merged.status !== 0) {
          return finish('merge', `#${item.number} conflicts with ${baseRef} and the pull requests before it in the batch — ${trim(merged.stdout) || 'merge failed'}`);
        }
        // The prefix tree after each merge: T_i is what main must be after
        // landing the i-th pull request, byte for byte, if the sequential
        // squashes reproduce the build the suite measured. Only T_N was
        // measured; the chain is what makes each landing checkable the
        // second it happens rather than at the end (PM's ruling on the
        // tracks' disagreement, 2026-08-23).
        report.candidate_trees.push(trim((await askGit(['rev-parse', 'HEAD^{tree}'], { cwd: headDir })).stdout) || null);
        say(`merged #${item.number} (${item.head}) into the candidate`);
      }
    }

    // The tree being measured declares its own preparation, derived outputs,
    // commands and suites: read from the candidate, after the base merge and
    // before anything runs. The read before the lane is a guard only. On the
    // merger it reads a bare repository, which has no `.mc/test.json` and so
    // answers with the shipped table alone — an empty `derived`. Until
    // 2026-12-15 a pull request round kept that read, never regenerated what
    // the repository declared (memoro's asset inventory), and main went red
    // after every landing that added an asset.
    declared = declarationFor(repoPath, { root, env, contentDir: headDir });
    if (!declared.ok) return finish('declaration', declared.reason);
    report.declaration = { source: declared.source, ...declared.declaration };
    const namedCeiling = declared.declaration.round_timeout_ms || suiteTimeoutMs(env);
    if (namedCeiling !== roundTimeoutMs) {
      cancelCeiling();
      roundTimeoutMs = namedCeiling;
      cancelCeiling = armCeiling(sayCeiling, roundTimeoutMs);
    }
    planForSuite = suitePlan(headDir);
    if (!planForSuite.commandLine.ok && !planForSuite.selects) return finish('suite', planForSuite.commandLine.reason);
    const { selectCommand, selects, commandLine } = planForSuite;
    if (sweep && (!selects || (!declared.declaration.sweep && !sweep.members))) {
      return finish('selection', !selects ? 'no full selector for the sweep' : 'repository declares no sweep');
    }
    report.command = selects ? selectCommand : commandLine.command;
    // Distinct from selection.full_suite, which reports a selector that
    // could not narrow a change rather than the command we chose to run.
    if (wholeSuite && selects && !sweep) report.full_suite = { command: selectCommand, source: 'declared-plan' };
    else if (!selects) report.full_suite = { command: commandLine.run, source: commandLine.source };

    // A project log that carries a row twice. `merge=union` on it keeps both
    // sides of a conflict, so a branch that merged main in can carry a copy
    // nobody sees (2026-10-10: one row five times on memoro's main). The
    // copy is in the branch's tree, so the red is the branch's to fix.
    const logPath = join(headDir, 'docs', 'project', 'project_log.md');
    if (existsSync(logPath)) {
      const twice = duplicateRow(readFileSync(logPath, 'utf8'));
      if (twice) {
        return finish('project-log', `project_log.md carries the same row twice: ${twice.date} ${twice.programme} ${twice.project} — delete the copy and push`);
      }
    }

    // The tree the candidate resolves through, made to match the candidate.
    //
    // This is the workareas' own mechanism (`shared-deps.js`), called on the
    // repository being measured — one `node_modules` at the work root, two
    // directories above the candidate, for the workareas and the gate
    // together. A candidate whose lockfile is the one that tree holds
    // resolves through it and nothing runs.
    //
    // Read from the candidate rather than from the repository's checkout,
    // because the candidate is what is being measured: a pull request that
    // changes `package-lock.json` gets a tree installed from *its* lockfile
    // instead of a round that cannot resolve what it added. That install goes
    // in the candidate's own `node_modules` (`ownTree`) — ignored by git, so
    // neither `git status` nor `scripts/affected-tests.js` sees it, and gone
    // with the worktree at the end of the round. Until 2026-10-18 it went
    // into the shared tree and left it at the pull request's lockfile, which
    // flipped the dependencies of every live session mid-session.
    //
    // It never stops the round. Whether the suite can resolve its
    // dependencies is measured below, from the candidate, and a measurement
    // beats a report of what an install thought it did.
    const deps = await untilStopped(ensureSharedDeps({
      repo: headDir, repoName: repoNameOf(repoPath), env, install: (cwd) => npmCiAsync(cwd, childSignal(), sweep ? ownSpawn() : undefined), ownTree: headDir,
    }));
    if (deps.state === 'installed-own') say(`the candidate's own dependency tree was installed — ${deps.why}`);
    if (!deps.ok) say(`the candidate's dependency tree could not be installed — ${deps.why}`);

    // Whatever this repository needs before its suite can be believed. A
    // prepare that fails stops the round: a suite run on a tree that was not
    // prepared is exactly the incomplete run the declaration exists to
    // prevent. Once, now — it used to run in both worktrees, and on memoro
    // that was a second `npm ci` for a 492 MB tree every round.
    if (declared.declaration.prepare) {
      say(`preparing the candidate: ${declared.declaration.prepare}`);
      // `npm ci` may come from a tree installed from the same lockfile
      // (`prepare-cache.js`); the timing stays under `prepare` either way.
      const ready = await timed('prepare', async () => prepareCandidate({
        prepare: declared.declaration.prepare,
        headDir,
        cacheDir: prepareCacheDir({ repoPath, env }),
        shell: (command, options) => shell(command, { ...options, env, signal: childSignal(), onSpawn: ownSpawn(options) }),
        say,
      }));
      if (ready.status !== 0) {
        return finish('prepare', `${declared.declaration.prepare} failed in the candidate — ${trim(ready.stderr)}`);
      }
    }

    // A suite that cannot resolve its dependencies does not fail, it shrinks
    // (D-0152): the tests that need nothing run and print a number with the
    // right shape, and the rest are neither run nor counted as skipped. So it
    // is asked after preparation and before the run, from the candidate,
    // walking the parents the way node does — a tree above the worktree is a
    // tree, and this is what makes `~/mc/node_modules` usable here at all.
    //
    // There is no vouching branch any more. `prepare: null` used to buy a
    // declaration the right to run anyway, on the strength of a sentence in
    // the table — and this repository's sentence was false for months while
    // five files went unrun and uncounted, once per round, with the line
    // saying so read as reassurance. What the entry now says is what the
    // *round* must run, and whether the suite can resolve anything is
    // measured rather than declared.
    const tree = dependencyTree(headDir);
    if (tree.missing) {
      return finish('dependencies', `the candidate declares ${tree.declares} dependencies and cannot resolve `
        + `${tree.unresolved.length} of them from the worktree or any directory above it `
        + `(${nameSome(tree.unresolved)}) — a suite run there would count only what happens to run (D-0152)`);
    }

    // Files that are a function of the whole tree, regenerated on the tree
    // that is being measured (`repo-derived.js`). Merging the base in is what
    // makes them stale, so the branch cannot have them right on its own; the
    // regeneration is committed in the candidate, and `mc merge` puts the same
    // commit on the branch before it lands so main is still the measured tree.
    if (declared.declaration.derived.length) {
      const fresh = await timed('derived', async () => regenerateDerived({
        derived: declared.declaration.derived, cwd: headDir, env, git: askGit, say,
        shell: (command, options) => shell(command, { ...options, signal: childSignal(), onSpawn: ownSpawn(options) }),
      }));
      report.derived = {
        commands: declared.declaration.derived.map((item) => item.command),
        regenerated: fresh.regenerated || [],
        outside: fresh.outside || [],
        commit: fresh.commit || null,
      };
      if (!fresh.ok) return finish(fresh.kind === 'outside' ? 'derived-outside' : 'derived', fresh.reason);
      if (fresh.commit) {
        say(`regenerated ${fresh.regenerated.length} derived file${fresh.regenerated.length === 1 ? '' : 's'} after the merge and committed them in the candidate`);
        if (report.candidate_trees?.length) {
          report.candidate_trees[report.candidate_trees.length - 1] = trim((await askGit(['rev-parse', 'HEAD^{tree}'], { cwd: headDir })).stdout) || null;
        }
      } else {
        say('derived artifacts already current after the merge');
      }
    }

    // The test flags of the tree this round measures: the final candidate's
    // own `.mc/test.json`, read now — after the base merge and the derived
    // regeneration, before the previous red, the selection or the own tests
    // run — under the repository's identity, never under the directory's
    // name (`candidate`). Everything else in the declaration was read before
    // the lane was taken and stays as it was read; only the flags, and the
    // configuration a receipt is matched by, come from here. A refusal —
    // a malformed file, an override that loosens or drops the timeout
    // ambiguously — is a stop before any test is spawned.
    const measured = declarationFor(repoPath, { root, env, contentDir: headDir });
    if (!measured.ok) return finish('declaration', measured.reason);
    if (measured.notice) say(measured.notice);
    const flags = [...(measured.declaration.pr_tests_flags || []),
      ...(wholeSuite ? (measured.declaration.full_tests_imports || []).flatMap(path => ['--import', path]) : [])];
    // The same resolution the session's `mc gate` makes, on the same declared flags and
    // the candidate's own script: what a green receipt is bound to, and what the tests
    // below are spawned with (`realTests` resolves the same way from `flags` and `headDir`).
    const plan = resolveTestPlan({ flags, script: testScriptOf(headDir) });
    if (plan.invalid) return finish('declaration', `timeout policy: ${plan.invalid} — nothing was run`);
    const is = facts.pr ? 'pr-head-with-base-merged-in' : 'base-branch-as-fetched';

    // What each pull request changed against the base, asked of git once a
    // round: the red that is main's needs it to know the change left a red
    // file alone, and the pull request's own tests need it to know what to run.
    const diffs = new Map();
    const changedBy = (head) => {
      if (!diffs.has(head)) diffs.set(head, prDiff({ git: askGit, cwd: headDir, baseRef, head }));
      return diffs.get(head);
    };
    // Every path the round's change touches — a batch's is the union of its
    // pull requests' — or null when one of them could not be read.
    const touchedPaths = async () => {
      const each = await Promise.all((batch ? all.map((item) => item.head_sha) : ['HEAD']).map(changedBy));
      return each.every((diff) => diff.ok) ? new Set(each.flatMap((diff) => diff.files)) : null;
    };
    // Red files that are main's, and the round goes on past them (ruling
    // 44 § 4): named, noted for the helper, and taken out of the candidate's
    // red so nothing downstream reads a green round as a red one.
    const mainRedGoesOn = (result) => {
      const files = result.red_files;
      report.main_red_files = [...new Set([...(report.main_red_files || []), ...files])];
      say(`${files.length} red file${files.length === 1 ? '' : 's'} red on main too, untouched by this change — not this round's red: ${files.join(', ')}`);
      result.red = [];
      result.red_files = [];
      result.red_tests = [];
      return null;
    };

    // A red the round measured, and whose red it is. `alone` records the
    // previous-red phase's candidate-only run; main is never run here.
    // Returns the finished report, or null when every red file is main's and
    // the change touches none of them: the round goes on.
    const retry = declared.declaration.retry_once || { files: [], gates: [] };
    const announcedReds = new Set();
    const fileRed = wholeSuite && !sweep && !facts.pr && onRed ? (member) => {
      if (retry.files.includes(member.file) || announcedReds.has(member.file) || member.tests.some(timeoutCut)) return;
      announcedReds.add(member.file);
      const { tap, ...red } = member;
      const output_path = tap ? writeCommandOutput({ dir: commandOutputDir, name: `file-${createHash('sha256').update(member.file).digest('hex')}`,
        command: member.file, exit: 1, stdout: tap }) : null;
      try { onRed({ ...red, output_path, commit: report.base.commit }); }
      catch (error) { say(`early handoff of ${member.file} failed: ${error.message}`); }
    } : null;
    // Shared by suite, previous-red and own-test phases, without granting an
    // own-test assertion any new exemption or retry policy.
    const classifyUnmeasured = (result) => {
      const killed = result.killed_files || [];
      const cancelled = result.cancelled_files || [];
      if (killed.length) report.killed_files = [...new Map([...(report.killed_files || []), ...killed].map(one => [one.file, one])).values()];
      if (cancelled.length) report.cancelled_files = [...new Set([...(report.cancelled_files || []), ...cancelled])];
      const cut = (result.red_tests || []).filter(timeoutCut);
      const files = [...new Set([...killed.map(one => one.file), ...cancelled, ...cut.map(test => test.file).filter(Boolean)])];
      const ignored = new Set([...(result.killed_red || []), ...(result.cancelled_red || []), ...cut.map(test => test.name)]);
      // Drop parent names only when every failing leaf under them was cut.
      for (const name of result.red) {
        const leaves = (result.red_tests || []).filter(test => test.name.startsWith(`${name} › `));
        if (leaves.length && leaves.every(test => ignored.has(test.name))) ignored.add(name);
      }
      for (const file of files) if (!report.unmeasured.files.includes(file)) report.unmeasured.files.push(file);
      result.red = result.red.filter(name => !ignored.has(name));
      result.red_tests = (result.red_tests || []).filter(test => !ignored.has(test.name));
      result.red_files = (result.red_files || []).filter(file => !files.includes(file) || result.red_tests.some(test => test.file === file));
      result.unmeasured = files;
      if (files.length) say(`not measured: ${files.join(', ')} — will run alone after the suite and gates`);
    };
    // Whether every red test of `result` is red by name at the round's base,
    // in files no pull request of the round touches: run there once, alone, in
    // a temporary worktree (`redAtFrozenBase`), never on the candidate's
    // checkout. Main's files found red are put in `report.main_repair` whether
    // or not they are all of the red, so a repair is asked for either way.
    // A run that could not be made or did not finish is no evidence: false.
    const atBaseSeen = new Map();
    const redOnMainAtBase = async (result) => {
      const touched = await touchedPaths();
      if (!touched) { say('could not read what this change touches — red as before'); return false; }
      const files = result.red_files.filter((file) => !touched.has(file));
      if (!files.length) return false;
      const base = report.base.commit;
      const here = new Map(files.map((file) => [file, []]));
      for (const test of result.red_tests || []) if (here.has(test.file)) here.get(test.file).push(test.name);
      // A file already run at the base in this round is not run there again.
      const fresh = files.filter((file) => !atBaseSeen.has(file));
      if (fresh.length) {
        say(`${fresh.length} red file${fresh.length === 1 ? '' : 's'} this change does not touch — running ${fresh.length === 1 ? 'it' : 'them'} alone at the base ${base.slice(0, 7)}`);
        const baseFlags = [...withoutConcurrency(withoutTimeouts(plan.flags)), `--test-timeout=${TEST_TIMEOUT_MS}`];
        const basePlan = { ...resolveTestPlan({ flags: baseFlags }), concurrencyDeclared: false };
        const atBase = await timed('main red', () => redAtBase({
          cwd: headDir, base, files: fresh, env, signal, root: workRoot(env), id: `round-${process.pid}-${clock()}`,
          git: (dir, args) => askGitRaw(args, { cwd: dir }),
          tests: (options) => runTests({ ...options, flags: basePlan.flags, plan: basePlan, lanes: 1, env: { ...env, MC_TEST_LANES: '1' } }),
        }));
        if (!atBase.ok) { say(`could not tell whether the red is main's: ${atBase.reason} — red as before`); return false; }
        for (const file of fresh) atBaseSeen.set(file, atBase.present.includes(file) ? (atBase.red.get(file) || []) : null);
      }
      const present = files.filter((file) => atBaseSeen.get(file) !== null);
      const main = mainsOf(here, new Map(present.map((file) => [file, atBaseSeen.get(file)])), present);
      if (!main.length) { say(`not red at ${base.slice(0, 7)} by the same tests — the change's red`); return false; }
      const tests = (result.red_tests || []).filter((test) => main.includes(test.file));
      report.main_repair = {
        base, files: [...new Set([...(report.main_repair?.files || []), ...main])],
        tests: [...(report.main_repair?.tests || []), ...tests.map(shapeMainRedTest)],
      };
      // Carried into the landed commit's evidence (`recordLandingMainRed`): an untouched red stays red on main.
      report.main_red = { ...(report.main_red || {}), base, measured_at_base: true,
        red_on_main: [...new Set([...(report.main_red?.red_on_main || []), ...main])],
        tests: [...(report.main_red?.tests || []), ...tests] };
      const all = main.length === result.red_files.length;
      say(`red on main too — the same tests red alone at ${base.slice(0, 7)}: ${main.join(', ')}${all ? ' — not this round\'s red; main\'s repair is asked for' : ' — the rest is the change\'s red'}`);
      return all;
    };
    const stopRed = async (result, { alone = false, measuringAlone = false } = {}) => {
      if (!measuringAlone) classifyUnmeasured(result);
      if (!result.red.length) return null;
      const never = (result.red_tests || []).filter(test => /timed out after\s+600000\s*ms/iu.test((test.error || []).join(' ')));
      if (never.length) return stopsHere('red', `never ends: ${never.map(test => test.name).join(', ')}`);
      // Every red file in it, and every red test located in one: a red name
      // no file accounts for is nobody's to excuse.
      const within = (files) => Boolean(result.red_files?.length)
        && result.red_files.every((file) => files.has(file))
        && (result.red_tests || []).every((test) => files.has(test.file));
      // Already matched to standing exact-base evidence and left untouched
      // during this round's previous-red phase: not asked twice.
      if (within(new Set(report.main_red_files || [])) && result.red_tests?.length
        && result.red_tests.every(test => report.main_red?.tests?.some(known => sameFailure(known, test)))) {
        return mainRedGoesOn(result);
      }
      // Red only in files declared to flip under load (ruling 44 § 5): run
      // once more alone on the candidate. Green, and the round goes on with
      // the flip recorded; whatever stays red is matched only to standing
      // exact-base evidence, never to a live base run.
      let retried = false;
      if (retry.files.length && within(new Set(retry.files))) {
        const headCommit = trim((await askGit(['rev-parse', 'HEAD'], { cwd: headDir })).stdout) || null;
        if (headCommit) {
          const files = result.red_files;
          say(`red only in ${files.join(', ')}, declared retry_once — running ${files.length === 1 ? 'it' : 'them'} once more alone`);
          const ran = await timed('retry once', () => redAt({
            git: askGit, tests: runTests, cwd: headDir, commit: headCommit, files, flags,
          }));
          if (ran.ok && !ran.red.length) {
            report.flipped = { ...(report.flipped || {}), files, names: [...result.red] };
            say(`green alone — ${files.join(', ')} flipped under load, not this round's red`);
            result.red = [];
            result.red_files = [];
            result.red_tests = [];
            return null;
          }
          if (ran.ok) {
            const stayed = new Set(ran.red);
            result.red_files = files.filter((file) => stayed.has(file));
            result.red_tests = (result.red_tests || []).filter((test) => stayed.has(test.file));
            const kept = new Set(result.red_tests.map((test) => test.name));
            if (kept.size) result.red = result.red.filter((name) => kept.has(name));
            retried = true;
            report.head_alone = { red: result.red_files };
            say(`red again alone: ${result.red_files.join(', ')}`);
          } else {
            say(`could not run them once more alone: ${ran.reason}`);
          }
        }
      }
      // No main execution callbacks are passed to the evidence reader. Main
      // health is measured independently, never reproduced or bisected here.
      if (alone || retried) report.head_alone = { red: result.red_files };
      if (facts.pr && result.red_files?.length) {
        report.main_red = await readMainEvidence({
          baseCommit: report.base.commit, files: [...new Set([...result.red_files, ...(report.main_red_files || [])])], root, repo: repoPath,
        });
        const proof = report.main_red;
        if (proof?.stopped) say(proof.stopped);
        const sameFailures = proof?.cached && result.red_tests?.length && result.red_tests.every((test) =>
          proof.tests.some((known) => sameFailure(known, test)));
        if (sameFailures && within(new Set(proof.red_on_main || []))) {
          const touched = await touchedPaths();
          if (touched && !result.red_files.some((file) => touched.has(file))) return mainRedGoesOn(result);
          say(touched ? 'this change touches a red file that is red on main — red as before'
            : 'could not read what this change touches — red as before');
        }
      }
      // The merge judges the pull request against main (Martin, 2026-11-10):
      // red files the change leaves alone run once alone at the round's base.
      // Every red test red there by name is main's red, not the change's — the
      // round goes on past it, and the repair of main is asked for
      // (`report.main_repair`, `main-repair.js`); no mend is started for it.
      if (facts.pr && result.red_files?.length && report.base?.commit && within(new Set(result.red_files))) {
        if (await redOnMainAtBase(result)) return mainRedGoesOn(result);
      }
      const hooks = (result.red_tests || []).filter((test) => /^(?:\w+ )?hook of .+ failed:$/u.test(test.error?.[0] || ''));
      const hookReasons = hooks.map((test) => {
        const kind = /^(\w+) hook of /u.exec(test.error[0])?.[1] || 'before';
        return `${test.file}: ${kind} hook failed — ${test.error[1] || 'unknown error'}`;
      });
      const errors = (result.red_tests || []).filter(test => !hooks.includes(test)).flatMap(test => test.error || []);
      return stopsHere('red', `${result.red.length} test${result.red.length === 1 ? '' : 's'} red: ${nameSome(result.red)}${hookReasons.length ? `; ${hookReasons.join('; ')}` : ''}${errors.length ? ` — ${errors.join('; ')}` : ''}${mainRedClause(report.main_red)}`);
    };

    // What this change reaches, asked of the repository rather than assumed.
    let selection = null;
    if (selects) {
      selection = await timed('selection', () => select({
        command: selectCommand, cwd: headDir, env, say, mainOnly: [], signal: childSignal(),
        ...(sweep ? { run: (command, options) => shell(command, { ...options, onSpawn: ownSpawn(options) }) } : {}),
      }));
      if (!selection.ok) return finish('selection', selection.reason);
      if (sweep) {
        // The run after repairs (`sweep.since`): the named members, and the
        // core with the tests the whole difference from `since` reaches. A head
        // from before the selector knew `select_reached` answers its change scope.
        let changed = null;
        if (sweep.since) {
          for (const selector of [declared.declaration.select_reached, declared.declaration.select].filter(Boolean)) {
            const command = `${selector.replace(/\s--base-ref\s+\S+/u, '')} --base-ref ${sweep.since}`;
            changed = await timed('selection', () => select({ command,
              cwd: headDir, env, say, mainOnly: [], signal: childSignal(),
              run: (line, options) => shell(line, { ...options, onSpawn: ownSpawn(options) }) }));
            if (changed.ok) break;
          }
          if (!changed.ok) return finish('selection', changed.reason);
        }
        const picked = sweep.since
          ? joinPicked(selection, changed, expandSweep(selection, measured.declaration.sweep, sweep.members ?? []),
            sweep.rules ? expandSweep(selection, measured.declaration.sweep, null) : null)
          : expandSweep(selection, measured.declaration.sweep, sweep.members ?? null);
        report.sweep.members = picked.members;
        if (sweep.since) sweep.onPlan?.({ changed: (changed.files?.length || 0) + (changed.commands?.length || 0) });
        report.sweep.left_out = picked.leftOut;
        if (!picked.members.length) return finish('selection', 'no sweep member is in the full plan');
        selection = { ...selection, classes: { ...(changed?.classes || {}), ...(selection.classes || {}) },
          files: picked.files, commands: picked.commands, full: false };
      }
      fileClasses = selection.classes || {};
      report.selection = {
        command: selectCommand,
        files: selection.files.length,
        // The selector's own admission that it could not narrow this change,
        // carried through so the verdict does not read as a saving it is not.
        full_suite: Boolean(selection.full),
        why: selection.why,
        // The command gates the same answer named. Counted here and listed in
        // `extra_gates`, where every gate this round ran is listed.
        commands: selection.commands.length,
        // The files themselves, so a later red on main can be checked against
        // what this round actually ran (`selector-miss.js`). A count cannot
        // answer "was this test selected?".
        selected: selection.files,
        // The digest of the selector's exact stdout (`selectFiles`'s `raw`): what the
        // selection was, byte for byte, without retaining the whole reason map here.
        raw_sha256: selection.raw?.sha256 ?? null,
      };
      say(`selection: ${selection.files.length} test file${selection.files.length === 1 ? '' : 's'} ${sweep ? 'in the sweep' : 'reached by this change'}`);
      if (selection.files.length === 0 && !sweep && !classifiedEmptyChange(selection)) {
        return finish('selection', 'the repository selected no test files for this change at all — that is not a measurement');
      }
      if (classifiedEmptyChange(selection)) {
        report.selection.empty_change = true;
        say('no own tests: complete classified empty change scope; no checks executed');
      }
    }

    // The files this pull request's last round found red, alone on the
    // prepared candidate, before anything else is asked of it (ruling 44 § 2).
    // 283 pull requests needed more than one round, and each round began with
    // the whole selection although the one before had named its red files. A
    // red there is the round's red; green, and the round goes on as it always
    // did. A file the candidate no longer has is not run, and a batch has no
    // one previous round to read.
    if (facts.pr && !batch) {
      const previous = previousRedFiles({ root, repoPath, pr: facts.pr.number })
        .filter((file) => existsSync(join(headDir, file)) && (!selection || selection.files.includes(file)));
      if (previous.length) {
        say(`the last round was red in ${previous.join(', ')} — running ${previous.length === 1 ? 'it' : 'them'} alone first`);
        const first = await timed('previous red', () => measureSelected({
          tests: runTests, git: askGit, cwd: headDir, files: previous, flags, say, is, signal,
        }));
        if (!first.ok) {
          report.previous_red = { files: previous, stopped: first.reason };
          say(`the previous red files could not be measured alone — the run ${first.reason}; measuring the selection`);
        } else if (first.result.red.length) {
          report.previous_red = { files: previous, red: first.result.red_files };
          report.candidate = first.result;
          report.candidate.tree = trim((await askGit(['rev-parse', 'HEAD^{tree}'], { cwd: headDir })).stdout) || null;
          say(`${first.result.red.length} red in the previous red files — the selection is not run`);
          const stop = await stopRed(first.result, { alone: true });
          if (stop) return stop;
          say(report.flipped ? 'the previous red files flipped green alone — measuring the selection'
            : 'the previous red files are main\'s red — measuring the selection');
        } else {
          report.previous_red = { files: previous, red: [] };
          say('previous red files green — measuring the selection');
        }
      }
    }

    // A green `mc gate` already measured this exact tree with this selection
    // or a superset (`gate-greens.js`): the suite and the selected command gates
    // are not run again. The pull request's own tests and the declared gates
    // still are, below. Only a single pull request's round: a batch candidate
    // is a tree no session stood in, and `--full` asks for a measurement.
    const receiptContext = await bindReceiptRepository(askGit, repoPath, evidence === null ? null : { ...evidence,
      configuration: gateConfiguration(measured.declaration, plan.flags, executionIdentity(plan)) });
    let reused = null;
    let candidateTree = null;
    let reuseMiss = { why: batch ? 'batch' : !selection || !facts.pr ? 'full' : 'no-affected-green-for-head' };
    if (selection && facts.pr && !batch) {
      const tree = trim((await askGit(['rev-parse', 'HEAD^{tree}'], { cwd: headDir })).stdout) || null;
      candidateTree = tree;
      const green = findGreen({
        root, repo: repoNameOf(repoPath), tree, selection: selection.hash, version: GATE_MEASUREMENT_VERSION, evidence: receiptContext,
        checks: { ...selection, flags: plan.flags, execution: executionIdentity(plan) },
        onMiss: (miss) => { reuseMiss = miss; },
      });
      if (green) {
        const at = await askGit(['rev-parse', 'HEAD'], { cwd: headDir });
        reused = {
          ok: true,
          result: {
            commit: at?.status === 0 ? String(at.stdout || '').trim() : null, is, exit_code: 0, totals: null,
            red: [], red_files: [], red_tests: [], selected: selection.files.length,
            killed_files: [], killed_red: [], cancelled_files: [], cancelled_red: [],
          },
        };
        report.reused = { mode: 'exact', at: green.at ?? null, session: green.session ?? null, covered: coveredByGreen(green) };
        report.reuse = { ...report.reused, ...(green.selection !== selection.hash ? { superset: true } : {}) };
        say(`the candidate's tree ${tree.slice(0, 7)} was measured green by mc gate at ${green.at} with ${report.reuse.superset ? 'a superset of the selection' : 'the same selection'} — not measured again`);
      }
    }

    // No exact match: main moved since the session's `mc gate`, as it does on
    // almost every round (11 hits in 513). Ruling 47 reuses the green measured
    // on the pull request's own head tree and runs only what can have changed
    // verdict. Sound exactly as far as the selector is, which every round
    // already trusts for every test it does not select:
    //
    //  - a test reached only by the pull request's diff was measured green on
    //    the pull request's tree, and main's movement touches nothing the
    //    selector says reaches it;
    //  - a test reached only by main's movement was measured green when those
    //    pull requests landed;
    //  - only a test reached by both — or newly selected on the candidate —
    //    can change verdict, and those are what run.
    //
    // Anything that goes wrong on the way is a fallback to the whole
    // selection, never a green.
    let rerun = null;
    if (selection && facts.pr && !batch && !reused) {
      const delta = await timed('delta', () => deltaFromGreen({
        git: askGit, cwd: headDir, root, repo: repoNameOf(repoPath), headSha: facts.pr.head_sha,
        baseCommit: report.base.commit, derived: report.derived?.commit ? report.derived.regenerated : [],
        command: selectCommand, env, selection, evidence: receiptContext,
        allowDelta: Boolean(declared.declaration.select_changed_path), candidateTree,
      }));
      if (delta.kind === 'fallback') {
        reuseMiss = { why: 'delta-fallback', kind: delta.fallback, reason: delta.reason };
        say(`delta reuse not taken — ${delta.reason}; measuring the whole selection`);
      } else if (delta.kind === 'none') {
        if (reuseMiss.why === 'no-affected-green-for-head' && delta.miss) reuseMiss = delta.miss;
      } else if (delta.kind === 'reuse') {
        const { green } = delta;
        report.reused = {
          mode: 'delta', at: green.at ?? null, session: green.session ?? null, covered: coveredByGreen(green),
          delta_paths: delta.paths.length, rerun_files: delta.files.length, rerun_commands: delta.commands.map((entry) => entry.packageScript),
        };
        report.reuse = { ...report.reused };
        const head = String(facts.pr.head_sha || '').slice(0, 7);
        if (!delta.files.length && !delta.commands.length) {
          const at = await askGit(['rev-parse', 'HEAD'], { cwd: headDir });
          reused = {
            ok: true,
            result: {
              commit: at?.status === 0 ? String(at.stdout || '').trim() : null, is, exit_code: 0, totals: null,
              red: [], red_files: [], red_tests: [], selected: selection.files.length,
              killed_files: [], killed_red: [], cancelled_files: [], cancelled_red: [],
            },
          };
          say(`#${facts.pr.number}'s head ${head} was measured green by mc gate at ${green.at}; main moved ${delta.paths.length} path${delta.paths.length === 1 ? '' : 's'} since, reaching none of the ${selection.files.length} selected file${selection.files.length === 1 ? '' : 's'} — not measured again`);
        } else {
          rerun = { files: delta.files, commands: delta.commands };
          say(`#${facts.pr.number}'s head ${head} was measured green by mc gate at ${green.at}; main moved ${delta.paths.length} path${delta.paths.length === 1 ? '' : 's'} since — running ${delta.files.length} of the ${selection.files.length} selected file${selection.files.length === 1 ? '' : 's'} and ${delta.commands.length} of ${selection.commands.length} command gate${selection.commands.length === 1 ? '' : 's'} again`);
        }
      }
    }
    if (!report.reuse) {
      report.reuse = { mode: 'none', ...reuseMiss };
      say(`session green not reused — ${reuseMiss.why}${reuseMiss.kind ? ` (${reuseMiss.kind})` : ''}`
        + `${reuseMiss.reason ? `: ${reuseMiss.reason}` : ''}`
        + `${reuseMiss.why === 'selection-differs' ? ` (receipt ${reuseMiss.receipt_files ?? 'unknown'} files/${reuseMiss.receipt_commands ?? 'unknown'} commands; round ${reuseMiss.selected_files} files/${reuseMiss.selected_commands} commands)` : ''}`);
    }
    // What the run below measures: the whole selection, or the delta's part.
    const runFiles = rerun ? rerun.files : selection?.files;
    const runCommands = rerun ? rerun.commands : selection?.commands;
    // The declared gates this round runs: all of them in a whole test, and after
    // repairs those that are members to run again.
    const declaredGates = !sweep ? (wholeSuite || !declared.declaration.select_full ? declared.declaration.extra_gates || [] : [])
      : sweep.since ? (declared.declaration.extra_gates || []).filter((gate) => sweep.members?.includes(`command:${gate.name}`)) : [];
    if (wholeSuite && selection && (!sweep || sweep.since)) {
      planned = { files: [...(runFiles || [])], commands: [...new Set([...(runCommands || []).map((command) => command.packageScript),
        ...declaredGates.map((gate) => gate.name)])] };
    }
    // No test process is needed for a delta with only command work, or for
    // a positively classified empty change. Neither claims a test execution.
    const greenFiles = ((rerun && !rerun.files.length) || (sweep && !runFiles.length) || classifiedEmptyChange(selection)) ? {
      ok: true,
      result: {
        commit: trim((await askGit(['rev-parse', 'HEAD'], { cwd: headDir })).stdout) || null, is, exit_code: 0, totals: null,
        red: [], red_files: [], red_tests: [], selected: 0,
        ...(classifiedEmptyChange(selection) ? { empty_change: true } : {}),
        killed_files: [], killed_red: [], cancelled_files: [], cancelled_red: [],
      },
    } : null;

    // Gates follow the suite, never overlap its lanes (Martin, 2026-11-09).
    // The immutable base commit still reaches every command.
    const suiteOutputDir = !facts.pr && (wholeSuite || sweep) ? commandOutputDir : null;
    const after = reused || greenFiles || (selection
      ? await timed('suite', () => measureSelected({ tests: runTests, git: askGit, cwd: headDir, files: runFiles, flags, say, is, signal, onRed: fileRed, outputDir: suiteOutputDir }))
      : await timed('suite', () => measure({ suite: runSuite, git: askGit, cwd: headDir, command: commandLine.run, say, is, onRed: fileRed, outputDir: suiteOutputDir })));
    if (suiteOutputDir) report.output_path = after.output_path ?? null;
    const selectedGates = !reused && runCommands?.length ? await runSelectedCommands({
      commands: runCommands, cwd: headDir, env, mode: gateMode, baseRef: sweep?.since || report.base.commit || baseRef, say, timed, clock, shell: trackedCommand,
      docker: dockerIo, holderPid, dockerLabel, root, signal, outputDir: commandOutputDir,
    }) : [];
    if (signal?.aborted) {
      if (stalled) return finish('stalled', stallReason);
      return finish('gone', abortReason(signal));
    }
    report.extra_gates.push(...selectedGates);
    const gateInterrupted = gate => gate.exit_code === 124 || Boolean(gate.signal);
    const queueGate = gate => {
      if (!report.unmeasured.gates.includes(gate.name)) report.unmeasured.gates.push(gate.name);
    };
    selectedGates.filter(gateInterrupted).forEach(queueGate);
    let failedGates = selectedGates.filter(gate => !gate.ok && !gateInterrupted(gate));

    // The suite and every selected gate have now finished; a process bound is stalled.
    // A cut file is red on main as a stalled one is (`repairFromRun`): its names go with the stop.
    if (!after.ok && after.cut?.length) report.cut_files = after.cut;
    if (!after.ok) return finish(after.stalled ? 'stalled' : 'suite', `the run ${after.reason}${after.stalled ? `; files in flight: ${nameSome(pendingFiles()) || 'none named'}; load ${loadavg()[0]}` : ''}`);
    report.candidate = after.result;
    if (classifiedEmptyChange(selection)) report.candidate.empty_change = true;
    if (!facts.pr && !sweep) recordMainRed({ root, repo: repoPath, commit: report.base.commit, result: after.result, covered: after.result.covered, from: 'full' });
    // The measured tree's own hash, so a landing can later prove — not
    // assume — that main became exactly what was measured (track 3's
    // correction, 2026-08-23: "verified together" and "landed one at a
    // time" are two different claims, and only the first was measured).
    report.candidate.tree = trim((await askGit(['rev-parse', 'HEAD^{tree}'], { cwd: headDir })).stdout) || null;

    // Both halves have finished before reading standing main-red evidence.
    if (!reused) say(`${after.result.red.length} red`);
    if (after.result.red.length) {
      const stop = await stopRed(after.result);
      // The red names every gate that failed after the tests, so the session it goes to fixes them in one go (memoro #14169, 2026-10-24).
      if (stop?.stopped_at === 'red' && failedGates.length) stop.reason = `${stop.reason} — and ${failedGatesText(failedGates)}`;
      if (stop) return stop;
    }

    // Failed only in command gates declared to flip under load (ruling 44
    // § 5): those run once more, alone now the suite is done. All green, and
    // the round goes on with the flip recorded; otherwise red as below, on
    // the ones that failed again.
    if (failedGates.length && failedGates.every((gate) => retry.gates.includes(gate.name))) {
      const names = failedGates.map((gate) => gate.name);
      say(`only ${names.join(', ')} failed, declared retry_once — running ${names.length === 1 ? 'it' : 'them'} once more alone`);
      const again = await runSelectedCommands({
        commands: selection.commands.filter((entry) => names.includes(entry.packageScript)),
        cwd: headDir, env, mode: gateMode, baseRef: sweep?.since || report.base.commit || baseRef, say, clock, shell: trackedCommand,
        docker: dockerIo, holderPid, dockerLabel, root, signal, outputDir: commandOutputDir,
        timed: (step, fn) => timed('retry once', fn),
      });
      for (const gate of failedGates) {
        const second = again.find((one) => one.name === gate.name);
        gate.retry = second ? { ok: second.ok, exit_code: second.exit_code, duration_ms: second.duration_ms,
          ...(second.failure ? { failure: second.failure, output_path: second.output_path } : {}) } : null;
      }
      failedGates = failedGates.filter((gate) => !gate.retry?.ok);
      if (!failedGates.length) {
        report.flipped = { ...(report.flipped || {}), gates: names };
        say(`green alone — ${names.join(', ')} flipped under load, not this round's red`);
      }
    }

    // A command gate the selection chose is a contract about this diff, and a
    // change that breaks one is red whatever its tests did. They all ran; the
    // stop names every one that failed rather than the first.
    if (failedGates.length) {
      const stop = stopsHere('selected-gate', failedGatesText(failedGates));
      if (stop) return stop;
    }

    // The pull request's own tests (D-0157). The suite answers "did anything
    // else break?"; this answers "is this change proved?" — and a suite that
    // globs some directories and not others had answered neither for a PR
    // whose tests lived in one it did not glob: the same count as the day
    // before, with 114 new test lines. So every `*.test.js` the PR adds or
    // changes is run, wherever it lies, from the same diff that counts red.
    // A list of directories would fix yesterday's hole and make tomorrow's.
    if (facts.pr && !batch) {
      const own = await timed('pr tests', async () => ownTests({
        tests: runTests, cwd: headDir, changed: await changedBy('HEAD'), say, flags, classify: classifyUnmeasured,
      }));
      report.pr_tests = own.result;
      if (!own.ok) return finish(own.stalled ? 'stalled' : 'pr-tests', own.reason);
    } else if (batch) {
      // Each pull request's own tests, by itself: the files *it* adds or
      // changes against the base, run on the batch candidate. The suite ran
      // once for all of them; this is what keeps the batch from hiding which
      // pull request carried which test, and a red here names the one.
      for (const [index, item] of all.entries()) {
        say(`#${item.number}'s own tests`);
        const own = await timed('pr tests', async () => ownTests({
          tests: runTests, cwd: headDir, changed: await changedBy(item.head_sha), say, flags, classify: classifyUnmeasured,
        }));
        report.prs[index].pr_tests = own.result;
        if (!own.ok) return finish(own.stalled ? 'stalled' : 'pr-tests', `#${item.number}: ${own.reason}`);
      }
    }

    // Additional gates an operator declared, run on the candidate.
    //
    // They ran on both sides until 2026-08-31 and were judged by the delta,
    // for the reason the suite was: an extra gate run only on the candidate
    // had attributed a red main to the one PR in the room (#10909's round,
    // 2026-08-24). That protection is gone with the baseline, deliberately —
    // the ruling is that main's own red is not the round's question, and a
    // declared gate that is red on main is red here.
    //
    // The gates run in an environment that asks node's test runner for TAP,
    // the way the suite already does: node 24 writes its spec reporter to a
    // pipe (measured 2026-08-24 — `# tests` never appears), so without this
    // the red names silently degrade to exit codes on every gate that is a
    // node test. A command that is not node ignores the variable.
    const gateEnv = { ...env, MC_GATE_ROUND: gateMode };
    delete gateEnv.NODE_TEST_CONTEXT;
    gateEnv.NODE_OPTIONS = `${String(env.NODE_OPTIONS || '').replace(/--test-reporter(-destination)?[=\s]\S+/gu, '').trim()} --test-reporter=tap`.trim();
    for (const gate of declaredGates) {
      say(`extra gate ${gate.name}`);
      const outcome = await timed('extra gates', () => trackedCommand(gate.command, { cwd: headDir, env: gateEnv, signal }));
      const head = gateSide(outcome);
      report.extra_gates.push({
        // What an operator declared, as opposed to what the
        // repository's selector chose for this diff.
        source: 'declaration',
        name: gate.name,
        command: gate.command,
        ok: head.ok,
        exit_code: head.exit_code,
        ...(outcome.signal ? { signal: outcome.signal } : {}),
        ran: head.ran,
        // The red names when the gate printed TAP that finished, null when it
        // did not — the difference between "these failed" and "it failed".
        red: head.red,
        output: lastLines(combinedOutput(outcome)) || null,
        ...(head.ran && !head.ok ? {
          failure: commandFailure({ stdout: outcome.stdout, stderr: outcome.stderr, cwd: headDir }),
          output_path: writeCommandOutput({ dir: commandOutputDir, name: gate.name, command: gate.command, exit: head.exit_code, signal: outcome.signal, stdout: outcome.stdout, stderr: outcome.stderr }),
        } : {}),
      });
      if (gateInterrupted(report.extra_gates.at(-1))) { queueGate(report.extra_gates.at(-1)); continue; }
      if (!head.ran) return finish('extra-gate', `${gate.name} could not be run at all — that is not an approval`);
      if (!head.ok) {
        const stop = stopsHere('extra-gate', `${gate.name} failed (exit ${head.exit_code}) — ${commandExplanation(report.extra_gates.at(-1)).message}`
          + (head.red?.length ? ` — ${head.red.length} red: ${nameSome(head.red)}` : ''));
        if (stop) return stop;
      }
    }

    // The alone phase: every interruption is resolved here, serially. This
    // override is execution policy, not a loosening of the declaration floor.
    const aloneFlags = [...withoutConcurrency(withoutTimeouts(plan.flags)), `--test-timeout=${TEST_TIMEOUT_MS}`];
    const alonePlan = { ...resolveTestPlan({ flags: aloneFlags }), concurrencyDeclared: false };
    for (const file of report.unmeasured.files) {
      let kills = report.killed_files?.some(one => one.file === file) ? 1 : 0;
      for (;;) {
        const from = clock();
        const argv = nodeTestArgv({ plan: alonePlan, files: [file], lanes: 1, stdioBlocking: STDIO_BLOCKING });
        const ran = await timed('alone', () => measureSelected({
          tests: options => runTests({ ...options, flags: alonePlan.flags, plan: alonePlan, lanes: 1, env: { ...env, MC_TEST_LANES: '1' } }),
          git: askGit, cwd: headDir, files: [file], flags: alonePlan.flags, say, is, signal,
          outputDir: suiteOutputDir, outputName: `alone-${createHash('sha256').update(file).digest('hex')}-${kills}`,
        }));
        const killed = Boolean(ran.result?.killed_files?.length);
        const row = { file, outcome: killed ? 'killed' : !ran.ok || ran.result.red.length ? 'failed' : 'passed', seconds: (clock() - from) / 1000, argv: ran.result?.batches?.[0]?.argv || argv };
        report.alone.files.push(row);
        progressed();
        if (killed) {
          if (++kills >= 3) return finish('stalled', `${file} killed from outside three times; load ${loadavg()[0]}`);
          continue;
        }
        if (!ran.ok) return finish(ran.stalled ? 'stalled' : 'red', `${file}: ${ran.reason}`);
        recordTooSlow({ root: workRoot(env), repo: lane, where: timesOf.where, tests: measuredTests });
        if (ran.result.red.length) {
          if (suiteOutputDir) for (const test of ran.result.red_tests || []) test.output_path = ran.output_path;
          const stop = await stopRed(ran.result, { alone: true, measuringAlone: true });
          if (stop) { report.candidate = { ...ran.result, tree: report.candidate.tree }; return stop; }
          // A full run goes on to the next file: its reds are gathered, in the
          // order met, beside the suite batch's (the round's red list and the
          // main-red repair's files come from here).
          if (toEnd && ran.result.red.length) {
            const have = report.candidate;
            report.candidate = {
              ...have,
              red: [...(have.red || []), ...ran.result.red],
              red_files: [...new Set([...(have.red_files || []), ...(ran.result.red_files || [])])],
              red_tests: [...(have.red_tests || []), ...(ran.result.red_tests || [])],
            };
          }
        }
        break;
      }
    }
    for (const name of report.unmeasured.gates) {
      const original = report.extra_gates.find(gate => gate.name === name);
      let kills = 0;
      for (;;) {
        const from = clock();
        const [ran] = await runSelectedCommands({
          commands: [{ packageScript: name, ...selection?.commands?.find(entry => entry.packageScript === name),
            ...(original.source === 'declaration' ? { command: original.command } : {}) }],
          cwd: headDir, env, mode: gateMode, baseRef: sweep?.since || report.base.commit || baseRef, say, timed, clock, shell: trackedCommand,
          docker: dockerIo, holderPid, dockerLabel, root, signal, outputDir: commandOutputDir,
        });
        report.alone.gates.push({ name, outcome: gateInterrupted(ran) ? 'unmeasured' : ran.ok ? 'passed' : 'failed', seconds: (clock() - from) / 1000,
          ...(!gateInterrupted(ran) && !ran.ok ? { measurement: { exit_code: ran.exit_code, failure: ran.failure, output_path: ran.output_path } } : {}) });
        progressed();
        if (gateInterrupted(ran)) {
          if (++kills >= 2) return finish('stalled', `${name} interrupted three times; load ${loadavg()[0]}`);
          continue;
        }
        if (!ran.ok) {
          const stop = stopsHere('selected-gate', failedGatesText([ran]));
          if (stop) return stop;
        }
        break;
      }
    }
    measuredToEnd = true;
    return finish(null, null);
  } catch (error) {
    if (groupRecordError) return finish('threw', groupRecordError.message);
    if (error instanceof RoundAborted && stalled) return finish('stalled', stallReason);
    if (error instanceof RoundAborted) return finish('gone', error.message);
    throw error;
  } finally {
    cancelCeiling();
    cancelStall();
    for (const signal of caught) process.off(signal, onSignal);
    // What this round's own spawns left standing in its own worktree is ended
    // before the next round can find the worktree held by it. Only that: a process
    // of a live session, or of anybody else, is never ended.
    if (beside) {
      try { await endOwnProcesses({ dir: headDir, groups: ownGroups, cwds: candidateCwds, groupOf: processGroupOf, kill: killProcess, say }); }
      catch { /* a hold that is left is reported by the next round, with who holds it */ }
    }
    // Always, and last. A round that died half way through must not leave the
    // repository held by a session that is no longer running — but a round
    // running inside somebody else's lease gives back nothing, because the
    // holder is still using it.
    if (holdLease) {
      releaseLease({ repoPath, holder, root });
      say('lease released');
    }
    // And the round lock, only if this round wrote it, and only while it is
    // still ours — see releaseGateLock.
    if (ownGateLock) releaseGateLock({ root, lane });
  }
}

/**
 * What the round decided, as one word.
 *
 * Three of them, and no more. `no-new-red` was the differential form's pass —
 * "no dirtier than the branch it is aimed at" — and it took a second worktree
 * and half the round's wall clock to be able to say. A round now measures one
 * tree, so a pass is a pass: `green`.
 *
 * Anything a machine wants to branch on should branch on this rather than on
 * the prose.
 */
export function verdictFor(report) {
  if (report.stopped_at === 'red') return 'red';
  // A contract gate this change breaks is red, and the word a reader acts on
  // should not depend on whether a test or a command found it.
  if (report.stopped_at === 'selected-gate') return 'red';
  // A generator that writes outside what it declared is the change's to fix.
  if (report.stopped_at === 'derived-outside') return 'red';
  // So is a project log row its tree carries twice.
  if (report.stopped_at === 'project-log') return 'red';
  if (report.stopped_at !== null) return 'stopped';
  return 'green';
}

/**
 * The verdict as a headline.
 *
 * It used to carry a number — the standing red on the base — because "GREEN"
 * over fifty-five red names was the larger claim read out of the smaller one.
 * The round no longer measures the base, so there is no number to carry and no
 * second reading to guard against: green is green. What ran is a count on the
 * line under it, not a clause in here (2026-08-31).
 *
 * Except the red it went on past (ruling 44 § 4): test files red on main and
 * untouched by the change are not counted, and a green that does not say so
 * reads as a suite that passed.
 */
export function verdictHeadline(report) {
  const mainRed = report.main_red_files?.length || 0;
  const partly = report.reused?.mode === 'delta' && (report.reused.rerun_files || report.reused.rerun_commands?.length);
  return `GREEN — the test gate passes${scopeOf(report)}${report.reused ? (partly ? ' (the rest measured by mc gate)' : ' (measured by mc gate)') : ''}`
    + (mainRed ? ` — ${mainRed} test file${mainRed === 1 ? '' : 's'} red on main, not counted` : '');
}

/** The same statement mid-sentence, for a round that is narrating itself. */
export function verdictPhrase(report) {
  return `gate green${scopeOf(report)}`;
}

/**
 * How far the verdict reaches — the one clause of it a reader must act on.
 *
 * It used to carry the number too: *"measured over the 17 test files this
 * change reaches, not the whole suite"*. The number is still in the verdict,
 * as a count on the line saying what ran (`ranPhrase` in `commands/repo.js`),
 * which meets ruling 4's second condition without the prose around it. Ruled
 * 2026-08-31: the sentence was the part a reader had to weigh.
 *
 * What is left is an admission, and it stays because it changes what to do
 * with the verdict. A selector that gave up and returned everything must not
 * read as a narrow measurement — "the 258 files this change reaches" when 258
 * is the whole suite is true and misleading in the same breath. `--full` says
 * so for the same reason from the other side: it measured a branch, not a
 * change.
 */
function scopeOf(report) {
  // The command is on the `--full` line because "the whole suite" is now a
  // claim mc can be wrong about: it was `npm test` by assumption, and for one
  // of the two repositories mc knows that ran six files. Naming the command
  // makes the claim checkable from the verdict alone.
  if (report.full) {
    const command = report.full_suite?.command;
    return ` — over the whole suite, asked for by --full${command ? ` (${command})` : ''}`;
  }
  if (report.selection?.full_suite) return ' — over the whole suite: the selector could not narrow this change';
  return '';
}

/**
 * The whole suite, run once, with what failed read out of it.
 *
 * A run that never printed its totals did not finish — it died on a missing
 * dependency, a syntax error, a killed process — and its empty red set would
 * read as a clean sweep. With one side and nothing to compare against, that is
 * the whole verdict, so an unfinished run stops the round rather than counting
 * as evidence.
 */
function retainedSuiteOutput(run, dir, command, name = 'suite') {
  return dir && run.tap && (run.code !== 0 || !tapTotals(run.tap).finished || redNames(run.tap).length)
    ? writeCommandOutput({ dir, name, command, exit: run.code, stdout: run.tap }) : null;
}

async function measure({ suite, git, cwd, command, say, is, onRed = null, outputDir = null }) {
  const at = await git(['rev-parse', 'HEAD'], { cwd });
  const run = await suite({ cwd, command, onLine: (line) => say(line), ...(onRed ? { onRed } : {}) });
  const output_path = retainedSuiteOutput(run, outputDir, command);
  if (run.aborted) return { output_path, ok: false, aborted: true, reason: 'was stopped before it finished' };
  const totals = tapTotals(run.tap);
  if (run.timedOut) return { output_path, ok: false, stalled: true, reason: `ran past ${Math.round(run.timeoutMs / 60_000)} min and was stopped — a test that never ends` };
  const cut = unexplainedCuts(run, null, cwd);
  if (cut.length) return { output_path, ok: false, cut, reason: cutReason(cut, run) };
  if (!totals.finished) {
    return { output_path, ok: false, reason: 'never reached its own summary — the suite did not run to the end' };
  }
  if (!totals.tests) return { output_path, ok: false, reason: 'reported no tests at all' };
  return {
    ok: true, output_path,
    result: {
      // The commit of the throwaway worktree the run happened in — for a pull
      // request that is its head with the base merged into it, which is a
      // commit that exists nowhere but here and is easily mistaken for the
      // branch head. `is` says which one it is so nothing has to be inferred.
      commit: at?.status === 0 ? String(at.stdout || '').trim() : null,
      is,
      exit_code: run.code,
      totals,
      red: redNames(run.tap),
      covered: [...new Set([...(run.covered || []), ...(run.tests || []).map(test => test.file).filter(Boolean)])],
      // Each red test's failure, cut out of the run for whoever fixes it.
      red_tests: redTests(run.tap, null, { cwd }),
      // No file list to name them by: the locations as node wrote them.
      ...killedOf(run.tap, null),
    },
  };
}

/**
 * The test files this change reaches, and the command gates beside them, asked
 * of the repository.
 *
 * The command prints JSON carrying a `files` array; anything else is a stop
 * rather than an empty list, because an empty list and a list that could not be
 * read look identical to a comparison and only one of them is a measurement.
 *
 * `commands` is the other half of the same answer and was thrown away until
 * 2026-08-31: memoro's selector reported six of them on #11158 — i18n three
 * times, `sdk:check`, `css:lint`, `css:tokens`, 20.0 s in all — and no round
 * had run one since `select` was declared. A gate that reads half a selection
 * and reports a verdict is a gate that lies about what it checked.
 *
 * Run in the candidate worktree, so the diff it computes is the pull request's.
 * `run` is how the command runs, `shell` (a child) unless a test hands one in.
 */
export async function selectFiles({ command, cwd, env, say, signal, mainOnly = [], run: runCommand = shell }) {
  const run = await runCommand(command, { cwd, env, signal, timeoutMs: suiteTimeoutMs(env) });
  if (run.status !== 0) {
    return { ok: false, reason: `${command} failed in the candidate — ${trim(run.stderr) || run.error?.code || `exit ${run.status}`}` };
  }
  let parsed = null;
  try { parsed = JSON.parse(run.stdout); } catch {
    return { ok: false, reason: `${command} did not print JSON — a selection that cannot be read is not a selection` };
  }
  const files = parsed?.files;
  if (!Array.isArray(files)) {
    return { ok: false, reason: `${command} printed JSON with no \`files\` array` };
  }
  // What the repository measures on main only leaves a pull request's selection,
  // unless it is all that was selected: a gate that measures nothing says nothing.
  const named = files.map(String).filter(Boolean);
  const pullRequest = named.filter((file) => !mainOnly.includes(file));
  const clean = pullRequest.length ? pullRequest : named;
  // A selector may say it gave up and returned everything. memoro-cli's does
  // that whenever a changed path is not source it can trace, and the round has
  // to repeat the admission rather than present the whole suite as a narrow
  // measurement — "measured over the 258 files this change reaches" is true and
  // reads as a saving when 258 is the entire suite.
  const full = parsed?.why?.reason === 'full-suite';
  if (parsed?.why?.reason === 'change' && parsed.why.unexplained?.length) {
    say(`unclassified paths (not widened to the suite): ${parsed.why.unexplained.join(', ')}`);
  }

  // The gates the selector named. A repository that reports none has none —
  // that is memoro-cli's own selector, and an absent field is not a fault. A
  // `commands` that is not a list, or an entry with no script to run, is the
  // same kind of unreadable as a missing `files`: it stops, because running
  // fewer gates than the repository asked for is exactly the silence this
  // whole reading exists to end.
  const declaredCommands = parsed?.commands;
  if (declaredCommands !== undefined && !Array.isArray(declaredCommands)) {
    return { ok: false, reason: `${command} printed a \`commands\` field that is not a list — a gate list that cannot be read is not a gate list` };
  }
  const commands = (declaredCommands || []).map((entry) => ({
    id: entry?.id ? String(entry.id) : null,
    packageScript: entry?.packageScript ? String(entry.packageScript) : null,
    passBaseRef: Boolean(entry?.passBaseRef),
    resourceClass: entry?.resourceClass ? String(entry.resourceClass) : null,
    selectedBy: Array.isArray(entry?.selectedBy) ? entry.selectedBy.map(String) : [],
    // The exit code the selector says means "this gate's environment is
    // missing here" (memoro #13803: `sql:reference:postgres` without Docker
    // exits 69). Null for every gate that did not declare one.
    unavailableExitCode: entry?.allowUnavailable && Number.isInteger(entry?.unavailableExitCode) ? entry.unavailableExitCode : null,
    // What the gate needs from the machine (memoro's selector: `needs: ['docker']`).
    // Empty for every gate that says nothing.
    needs: Array.isArray(entry?.needs) ? entry.needs.map(String) : [],
  }));
  const nameless = commands.filter((entry) => !entry.packageScript);
  if (nameless.length) {
    return {
      ok: false,
      reason: `${command} named ${nameless.length} command gate${nameless.length === 1 ? '' : 's'} with no packageScript — `
        + 'mc cannot run what the selection did not name, and skipping it would be a green over an unchecked contract',
    };
  }

  say(`selection read from ${command}${full ? ' — it fell back to the whole suite' : ''}`
    + (commands.length ? `, with ${commands.length} command gate${commands.length === 1 ? '' : 's'}: ${commands.map((entry) => entry.packageScript).join(', ')}` : ''));
  // The lane each file runs in, as the selector classifies it (memoro's
  // `resourceClasses`: standard, sqlite, heavy). Absent, every file is standard.
  const classes = plainObject(parsed?.resourceClasses)
    ? Object.fromEntries(Object.entries(parsed.resourceClasses).filter(([, value]) => typeof value === 'string'))
    : {};
  // The bytes the selector printed and the parsed whole, kept before any of the
  // normalisation above: `raw.content` is every field the selector said, `files`
  // and `commands` are only what this gate runs. `mainOnlyExcluded` is what the
  // pull-request filter took out, so the execution plan can say so.
  const text = String(run.stdout);
  const raw = { text, sha256: createHash('sha256').update(text).digest('hex'), content: parsed };
  const mainOnlyExcluded = pullRequest.length ? named.filter((file) => mainOnly.includes(file)) : [];
  return { ok: true, files: clean, commands, full, why: parsed?.why ?? null, hash: selectionHash(parsed), classes, raw, mainOnlyExcluded };
}

/** A caller's binding is not a substitute for the repository Git actually
 * opened. Missing/foreign identity disables receipt reuse, never measurement. */
async function bindReceiptRepository(git, cwd, evidence) {
  if (evidence === null) return null;
  let repository = null;
  try {
    const common = await git(['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd });
    if (common?.status === 0) repository = realpathSync(trim(common.stdout));
  } catch { /* unknown repository identity cannot reuse evidence */ }
  return { ...evidence, repository: repository && repository === evidence.repository ? repository : null };
}

/** More delta paths than this and the selector is not asked: the command line would be the risk. */
export const DELTA_PATHS_MAX = 4000;

/**
 * What a green `mc gate` on the pull request's own head tree leaves to run on
 * the candidate (ruling 47), as one of:
 *
 *  - `{ kind: 'none' }` — no such green, or one measured from a base main
 *    does not descend from: the round measures as it always did;
 *  - `{ kind: 'fallback', reason }` — the green is there, but something on
 *    the way failed: the round measures as it always did, and says why;
 *  - `{ kind: 'reuse', green, paths, files, commands }` — the delta paths
 *    (what main changed since `green.base`, and what the derived commit
 *    regenerated), and the selected files and command gates to run again:
 *    the candidate's selection reached by the delta too, or not measured by
 *    the green at all. Both empty means nothing needs running.
 *
 * The delta's reach is asked of the repository's own selector, the declared
 * `select` with ` --changed-path <p>` per path, read like `selectFiles`, and
 * run by `run` as there.
 */
export async function deltaFromGreen({ git, cwd, root, repo, headSha, baseCommit, derived = [], command, env, selection, evidence = null, run: runCommand = shell, allowDelta = true, candidateTree = null }) {
  if (!headSha || !baseCommit) return { kind: 'none' };
  const tree = await git(['rev-parse', `${headSha}^{tree}`], { cwd });
  const headTree = tree?.status === 0 ? trim(tree.stdout) : null;
  if (!headTree) return { kind: 'fallback', fallback: 'head-tree', reason: `could not read the tree of ${String(headSha).slice(0, 7)}` };
  evidence = await bindReceiptRepository(git, cwd, evidence);
  let miss = { why: 'no-affected-green-for-head' };
  const green = findGreenForHead({ root, repo, headTree, version: GATE_MEASUREMENT_VERSION, evidence,
    onMiss: (reason) => { miss = reason; } });
  if (!green) return { kind: 'none', miss };
  if (!allowDelta) return { kind: 'none', miss: headTree !== candidateTree
    ? { why: 'head-green-but-no-delta-declaration' } : null };
  const ancestor = await git(['merge-base', '--is-ancestor', green.base, baseCommit], { cwd });
  if (ancestor?.status === 1) return { kind: 'fallback', fallback: 'not-ancestor', reason: `the green's base ${green.base.slice(0, 7)} is not an ancestor of ${baseCommit.slice(0, 7)}` };
  if (ancestor?.status !== 0) return { kind: 'fallback', fallback: 'ancestry-unknown', reason: `git could not say whether ${green.base.slice(0, 7)} is an ancestor of ${baseCommit.slice(0, 7)}` };
  const diff = await git(evidence === null
    ? ['diff', '--name-only', green.base, baseCommit]
    : ['diff', '--name-only', '--no-renames', '-z', green.base, baseCommit], { cwd });
  if (diff?.status !== 0) return { kind: 'fallback', fallback: 'diff', reason: `git could not diff ${green.base.slice(0, 7)}..${baseCommit.slice(0, 7)}` };
  const paths = [...new Set([
    ...(evidence === null ? String(diff.stdout || '').split('\n').map((line) => line.trim())
      : String(diff.stdout || '').split('\0')).filter(Boolean),
    ...(derived || []).map(String).filter(Boolean),
  ])].sort();

  // What the green measured, against what the candidate selects. A file or a
  // command gate it never ran is run whatever the delta reaches.
  const measuredFiles = new Set(green.files.map(String));
  const commandKey = evidence === null ? (entry) => entry.packageScript : commandIdentity;
  let measuredCommands;
  try {
    measuredCommands = evidence === null
      ? new Set((Array.isArray(green.commands) ? green.commands : []).map(String))
      : new Set(JSON.parse(readFileSync(green.receipt, 'utf8')).coverage.commands.map(commandIdentity));
  } catch { return { kind: 'fallback', fallback: 'receipt-unreadable', reason: 'the measured receipt is no longer readable' }; }
  const fresh = (reached) => ({
    files: selection.files.filter((file) => reached.files.has(file) || !measuredFiles.has(file)),
    commands: selection.commands.filter((entry) => reached.commands.has(entry.packageScript) || !measuredCommands.has(commandKey(entry))),
  });
  if (!paths.length) return { kind: 'reuse', green, paths, ...fresh({ files: new Set(), commands: new Set() }) };
  if (paths.length > DELTA_PATHS_MAX) return { kind: 'fallback', fallback: 'too-many-paths', reason: `main moved ${paths.length} paths since the green, more than ${DELTA_PATHS_MAX} to hand the selector` };

  const asked = `${command}${paths.map((path) => ` --changed-path ${shellQuote(path)}`).join('')}`;
  let run = null;
  try { run = await runCommand(asked, { cwd, env }); } catch (error) {
    return { kind: 'fallback', fallback: 'selector-run', reason: `the selector could not be run for the delta (${error.message})` };
  }
  if (run?.status !== 0) {
    return { kind: 'fallback', fallback: 'selector-exit', reason: `the selector failed for the delta — ${trim(run?.stderr) || run?.error?.code || `exit ${run?.status}`}` };
  }
  let parsed = null;
  try { parsed = JSON.parse(run.stdout); } catch { return { kind: 'fallback', fallback: 'selector-json', reason: 'the selector printed no JSON for the delta' }; }
  if (!Array.isArray(parsed?.files)) return { kind: 'fallback', fallback: 'selector-files', reason: 'the selector printed no `files` array for the delta' };
  if (parsed.commands !== undefined && !Array.isArray(parsed.commands)) {
    return { kind: 'fallback', fallback: 'selector-commands', reason: 'the selector printed a `commands` field that is not a list for the delta' };
  }
  if (evidence !== null && (parsed.full || parsed.files.some((file) => typeof file !== 'string' || !file)
    || (parsed.commands || []).some((entry) => !entry?.packageScript))) {
    return { kind: 'fallback', fallback: 'selector-uncertain', reason: 'uncertain delta selection' };
  }
  const reached = {
    files: new Set(parsed.files.map(String).filter(Boolean)),
    commands: new Set((parsed.commands || []).map((entry) => String(entry?.packageScript ?? '')).filter(Boolean)),
  };
  return { kind: 'reuse', green, paths, ...fresh(reached) };
}

/** One argument for `sh -c`, single-quoted. */
function shellQuote(value) {
  return `'${String(value).replace(/'/gu, `'\\''`)}'`;
}

/**
 * The command gates the selection named, run on the candidate and nowhere else.
 *
 * These are gates about the change rather than measurements of a tree:
 * `css:tokens` and `i18n:contract` take `--base-ref` and are differential in
 * themselves, so the base branch is a ref they are handed rather than a tree
 * anything is run in.
 *
 * Every one of them runs, and a failure does not end the loop. `ci.mjs` wrote
 * the reason down where it makes the same choice about tests: while anything
 * else is red, a skipped command gate hides every contract regression it would
 * have caught. Reported all, judged all.
 *
 * Invoked the way memoro's own `runPackageCommand` invokes them — `npm run
 * <packageScript>`, plus `-- --base-ref <ref>` when the selection said the
 * command takes one — so the gate runs the repository's command rather than an
 * approximation of it.
 */
async function runSelectedCommands({
  commands, cwd, env, baseRef, say, timed, clock, shell: run = commandShell,
  docker = null, holderPid = process.pid, dockerLabel = { run: null, repo: null }, root, signal = null, mode = 'merge',
  // Where a failed gate's whole output is written (`writeCommandOutput`); null writes none.
  outputDir = null,
}) {
  const results = [];
  // The one thing the round's environment must not carry in: node sets
  // NODE_TEST_CONTEXT inside a test run, and a command that inherits it
  // decides it is being required recursively and runs nothing at all — output
  // with no results and exit 0, which is the false green the whole module is
  // built to refuse. Everything else is the environment the round was given,
  // because that is what `runPackageCommand` passes.
  const commandEnv = { ...env, MC_GATE_ROUND: mode };
  delete commandEnv.NODE_TEST_CONTEXT;
  for (const entry of commands) {
    const invocation = entry.command || `npm run ${entry.packageScript}${entry.passBaseRef ? ` -- --base-ref ${baseRef}` : ''}`;
    // A gate that needs the container runtime is leased to this round before it
    // runs, and the lease goes back when it ends. A runtime that will not start
    // means the gate does not run: unavailable where the selector said it may
    // be, red where it did not.
    let up = null;
    if (docker && needsDocker(entry)) {
      say(`command gate ${entry.packageScript} needs docker — ensuring the runtime`);
      up = await timed('docker', () => docker.ensure({ pid: holderPid, run: dockerLabel.run, repo: dockerLabel.repo, root }));
      if (!up.ok) {
        const unavailable = entry.unavailableExitCode != null;
        results.push({
          source: 'selection',
          name: entry.packageScript,
          command: invocation,
          ok: unavailable,
          exit_code: 69,
          ran: false,
          ...(unavailable ? { unavailable: true } : {}),
          docker: up.reason,
          duration_ms: 0,
          resource_class: entry.resourceClass,
          selected_by: entry.selectedBy,
          output: `docker could not be started: ${up.reason}`,
        });
        say(`command gate ${entry.packageScript}: docker could not be started (${up.reason}) — ${unavailable ? 'unavailable on this machine, not counted red' : 'FAILED'}`);
        continue;
      }
    }
    say(`command gate ${entry.packageScript}`);
    const from = clock();
    const gateEnv = up
      ? { ...commandEnv, MC_DOCKER_HOLDER: String(holderPid), MC_DOCKER_RUN: dockerLabel.run || '', MC_DOCKER_REPO: dockerLabel.repo || '' }
      : commandEnv;
    let outcome;
    try {
      outcome = await timed('selected gates', async () => run(invocation, { cwd, env: gateEnv, signal }));
    } finally {
      if (up) docker.release(up.lease, { root });
    }
    const duration = clock() - from;
    const ran = outcome.status !== null && outcome.status !== undefined;
    // A gate the selector declared may be unavailable, exiting with exactly
    // that code: not a pass and not a red, but a gate this machine cannot run
    // (memoro's own `npm run ci` reads it the same way). It is reported as
    // unavailable and does not stop the round; under GitHub Actions the
    // repository's CI still fails on it.
    const unavailable = ran && entry.unavailableExitCode != null && outcome.status === entry.unavailableExitCode;
    results.push({
      // Which of the two kinds of gate this is. One list, because a reader
      // wants one list; the field is what tells an operator's declaration
      // apart from what the repository's selector chose for this diff.
      source: 'selection',
      name: entry.packageScript,
      command: invocation,
      ok: ran && (outcome.status === 0 || unavailable),
      exit_code: outcome.status ?? null,
      signal: outcome.signal || null,
      ran,
      ...(unavailable ? { unavailable: true } : {}),
      ...(up ? { docker: up.started ? 'started' : 'up' } : {}),
      duration_ms: duration,
      resource_class: entry.resourceClass,
      selected_by: entry.selectedBy,
      // The selector's id for the gate, which `mc gate --command` takes.
      id: entry.id ?? null,
      // The last lines it said, stdout and stderr together. The whole output
      // of a failed gate is a file (`output_path`), and what failed in it is
      // read out (`failure`), so nobody runs it again to find out.
      output: lastLines(combinedOutput(outcome)) || null,
    });
    const last = results[results.length - 1];
    if (ran && !last.ok) {
      last.failure = commandFailure({ stdout: outcome.stdout, stderr: outcome.stderr, cwd });
      last.output_path = writeCommandOutput({ dir: outputDir, name: entry.packageScript, command: invocation, exit: last.exit_code, signal: last.signal, stdout: outcome.stdout, stderr: outcome.stderr });
    }
    say(`command gate ${entry.packageScript}: ${unavailable ? 'unavailable on this machine, not counted red' : last.ok ? 'passed' : `FAILED (exit ${last.exit_code})`} in ${seconds(duration)}${last.failure ? ` — ${commandExplanation(last).message}` : ''}`);
  }
  return results;
}

/**
 * The files the selection chose, run where the selection was asked for.
 *
 * Held to the suite's rule, and for the same reason — a run that never
 * summarised, or summarised nothing, is a stop rather than an approval. That
 * matters more here than for a full suite: a selected list is short enough that
 * "no tests ran" is an easy accident and an expensive one.
 */
async function measureSelected({ tests, git, cwd, files, flags, say, is, signal = null, onRed = null, outputDir = null, outputName = 'suite' }) {
  const at = await git(['rev-parse', 'HEAD'], { cwd });
  const commit = at?.status === 0 ? String(at.stdout || '').trim() : null;
  const run = await tests({ cwd, files, flags, signal, onLine: (line) => say(line), ...(onRed ? { onRed } : {}) });
  const output_path = retainedSuiteOutput(run, outputDir, 'selected test files', outputName);
  if (run.aborted) return { output_path, ok: false, aborted: true, reason: 'was stopped before it finished' };
  const totals = tapTotals(run.tap);
  if (run.timedOut) return { output_path, ok: false, stalled: true, reason: `ran past ${Math.round(run.timeoutMs / 60_000)} min and was stopped — a test that never ends` };
  const cut = unexplainedCuts(run, files, cwd);
  if (cut.length) return { output_path, ok: false, cut, reason: cutReason(cut, run) };
  if (!totals.finished) {
    return { output_path, ok: false, reason: 'never reached its own summary — the selected files did not run to the end' };
  }
  if (!totals.tests) return { output_path, ok: false, reason: 'reported no tests at all' };
  return {
    ok: true, output_path,
    result: {
      commit, is, exit_code: run.code, totals, covered: files, red: redNames(run.tap), red_files: redFiles(run.tap, files), selected: files.length,
      red_tests: redTests(run.tap, files), batches: run.batches || [],
      ...killedOf(run.tap, files),
    },
  };
}

/**
 * The files of a run something outside it killed, and the red names they
 * account for (`killed_red`), so the verdict can tell them from the change's.
 */
function killedOf(tap, files) {
  const killed = killedFiles(tap, files);
  // A killed file is the killer's: what it cancelled is not counted twice.
  const cancelled = cancelledFiles(tap, files).filter((file) => !killed.some((one) => one.file === file));
  return {
    killed_files: killed,
    killed_red: redNamesIn(tap, killed.map((one) => one.file)),
    cancelled_files: cancelled,
    cancelled_red: redNamesIn(tap, cancelled),
  };
}

/**
 * A killed file cannot finish its reporter output. Only a signal naming that
 * same file in the parent TAP explains its cut; every other incomplete file
 * still refuses measurement. Callers separately require nonempty TAP totals.
 */
function unexplainedCuts(run, files, cwd) {
  // A killed file is measured again; a file that failed to load is red with
  // its error in the TAP (`loadFailedFiles`). Neither is a cut.
  const explained = new Set([
    ...killedFiles(run.tap, files).map(one => resolve(cwd, one.file)),
    ...loadFailedFiles(run.tap, files).map(file => resolve(cwd, file)),
  ]);
  return (run.cut || []).filter(file => !explained.has(resolve(cwd, file)));
}

/**
 * The red files of a pull request's last recorded round (`gate-rounds.jsonl`),
 * or none: only when that round ended `red` and named them. A batch's line is
 * every pull request's red at once, so a last round that was a batch gives
 * none rather than another pull request's files.
 */
export function previousRedFiles({ root = mcHome(), repoPath, pr }) {
  const repo = repoNameOf(repoPath || '');
  const number = Number(pr);
  const last = readRounds({ root }).rounds
    .filter((round) => (round.phase === 'end' || !round.phase) && round.repo === repo && (round.prs || []).map(Number).includes(number))
    .at(-1);
  if (!last || last.prs.length !== 1 || last.stopped_at !== 'red' || !Array.isArray(last.red_files)) return [];
  return [...new Set(last.red_files.filter((file) => typeof file === 'string' && file))];
}

/** What a round says of the command gates the selection chose that failed: each by name and exit code. */
function failedGatesText(gates) {
  return `${gates.length} command gate${gates.length === 1 ? '' : 's'} the selection chose failed: `
    + `${gates.map((gate) => `${gate.name} (exit ${gate.retry?.exit_code ?? gate.exit_code})${failureWords(gate.retry?.failure || gate.failure)}`).join(', ')}`;
}

/** A failed gate's failure in the reason: its red tests by name, or the spec reporter's first failing lines. */
function failureWords(failure) {
  if (!failure) return '';
  if (failure.tests?.length) return ` — red: ${nameSome(failure.tests.map((test) => test.name))}${failure.tests[0].error?.length ? ` — ${failure.tests[0].error.join('; ')}` : ''}`;
  const named = (failure.spec || []).filter((line) => /^\s*✖ /u.test(line)).map((line) => line.trim().replace(/^✖ /u, ''));
  if (named.length) return ` — red: ${nameSome(named)}`;
  const { message } = commandExplanation({ failure });
  return ` — ${message}`;
}

/** At most `count` last lines of a text. */
function lastLines(text, count = 40) {
  return String(text || '').split('\n').slice(-count).join('\n').trim();
}

/** Current producer: timeout-cancelled files with no other failure, not proof of overload.
 * `alone` renders historical reports only (retired 2026-11-04); no current caller supplies it. */
export function underLoadReason({ alone = [], cancelled = [] }) {
  const parts = [];
  if (alone.length) parts.push(`${alone.join(', ')} red in the round, green alone on the base and on the candidate`);
  if (cancelled.length) parts.push(`${cancelled.join(', ')} had tests cancelled and none failed`);
  return `${parts.join('; ')} — measured again`;
}

/**
 * What a pull request is, asked of the forge rather than assumed.
 *
 * Closed and merged ones are refused: a round against something already landed
 * measures nothing, and the answer it would give — green — is the one most
 * likely to be acted on.
 */
async function prFacts({ gh, git = null, repoPath, pr, say = () => {} }) {
  const asked = await gh(
    ['pr', 'view', String(pr), '--json', 'number,headRefName,baseRefName,headRefOid,state,title'],
    { cwd: repoPath },
  );
  if (asked.status !== 0) return { ok: false, reason: trim(asked.stderr) || `could not read #${pr}` };

  let raw = null;
  try { raw = JSON.parse(asked.stdout); } catch { return { ok: false, reason: `#${pr} came back as something other than JSON` }; }
  if (!raw?.headRefName || !raw?.baseRefName || !raw?.headRefOid) {
    return { ok: false, reason: `#${pr} did not say which branch it is` };
  }
  if (raw.state && raw.state !== 'OPEN') {
    return { ok: false, reason: `#${pr} is ${String(raw.state).toLowerCase()}, so there is nothing to gate` };
  }
  // The head as the branch actually stands, not as GitHub's API remembers
  // it. For some seconds after a push `headRefOid` is still the previous
  // commit, and a round started in that window measures the tree the push
  // replaced: on 2026-09-03 #11274, #11276 and #11275 each went red the
  // first time — the fix pushed a minute earlier was not in the candidate —
  // and green on the next round with nothing changed. `ls-remote` asks the
  // remote itself; an empty or failed answer leaves GitHub's word standing.
  let headSha = raw.headRefOid;
  if (git) {
    const remote = await git(['ls-remote', 'origin', `refs/heads/${raw.headRefName}`], { cwd: repoPath });
    const sha = remote.status === 0 ? String(remote.stdout || '').trim().split(/\s+/u)[0] : '';
    if (/^[0-9a-f]{40}$/u.test(sha) && sha !== headSha) {
      say(`#${pr} — GitHub still says ${headSha.slice(0, 7)}, origin/${raw.headRefName} is at ${sha.slice(0, 7)}: measuring the branch as pushed`);
      headSha = sha;
    }
  }
  return {
    ok: true,
    pr: {
      number: raw.number ?? Number(pr),
      head: raw.headRefName,
      base: raw.baseRefName,
      head_sha: headSha,
      title: raw.title ?? null,
    },
  };
}

/**
 * The repository's own definition of its whole suite — declared, or `npm test`.
 *
 * Still deliberately not mc's idea of how to run tests, and still deliberately
 * not a shorter command: what runs is what the repository means by "the
 * suite", so nobody keeps two definitions in agreement. What changed is where
 * that meaning is read from. `npm test` was taken as the whole suite by
 * assumption, and for memoro the assumption was false — its `npm test` is
 * `node scripts/testing/ci.mjs`, a diff-selector, and a `--full` round has no
 * diff, so it ran 6 files of 2,018 and summarised them as everything.
 *
 * So there are three answers, and the middle one is the point:
 *
 *  - a declared `suite` is the command, whichever of the three layers wrote
 *    it (`repo-gate-table.js`);
 *  - a declaration with `select` and no `suite` is a **stop**. A repository
 *    that declared a selector said, by declaring one, that `npm test` narrows
 *    — so mc has nothing honest to run for `--full` and says so, naming both
 *    fields. A stop is visible; a green off six files is not;
 *  - a declaration with neither keeps `npm test`, verbatim, exactly as before.
 *    Nothing claims to narrow there, so nothing can have narrowed it.
 *
 * `command` is for a reader and `run` is for the shell — for the `npm test`
 * answer they differ, because the script behind it is the part worth seeing.
 */
function suiteCommand({ repoPath, declaration = {}, root = mcHome() }) {
  const declared = typeof declaration.suite === 'string' && declaration.suite.trim()
    && declaration.suite !== UNKNOWN
    ? declaration.suite.trim()
    : null;
  if (declared) {
    return { ok: true, command: annotate(declared, repoPath), run: declared, source: 'declared' };
  }

  if (declaration.select) {
    return {
      ok: false,
      reason: `${repoNameOf(repoPath)} declares how it selects the tests a change reaches ("select": ${declaration.select}) `
        + 'but not what its whole suite is ("suite"), so --full has nothing to run. '
        + 'mc will not fall back to npm test here: a repository that declares a selector has already said that '
        + 'npm test narrows, and running it with no change to narrow against reports a handful of files as the whole tree. '
        + `Declare it where the fact belongs — in the repository, ${repoDeclarationPath(repoPath)}: `
        + '{"suite": "<command>", "suite_why": "<the measurement>"} '
        + `— or, if it is a fact about this machine, in ${tablePath(root)}: `
        + `{"${repoNameOf(repoPath)}": {"suite": "<command>", "suite_why": "<the measurement>"}}.`,
    };
  }

  let manifest = null;
  try { manifest = JSON.parse(readFileSync(join(repoPath, 'package.json'), 'utf8')); } catch { manifest = null; }
  const script = manifest?.scripts?.test;
  if (!script) return { ok: false, reason: `${repoPath} has no npm test script — the gate has no suite to run` };
  return { ok: true, command: `npm test  (${script})`, run: 'npm test', source: 'npm-test' };
}

/**
 * A command with the script behind it, when the command is an npm script.
 *
 * `npm run test:full` says nothing about what it runs, and what it runs is the
 * thing this whole step is about — memoro's `npm test` and `npm run test:full`
 * differ by 2,015 files and read the same. So the manifest is opened to say
 * so, for the reader only: `run` stays the command the declaration gave, and a
 * manifest that will not parse or names no such script just gives the command
 * back. This is where the `npm test  (…)` line the report has always carried
 * comes from, and a declared `npm test` still produces it byte for byte.
 */
function annotate(command, repoPath) {
  const named = /^npm\s+test$/u.test(command.trim())
    ? 'test'
    : (/^npm\s+run\s+(\S+)$/u.exec(command.trim())?.[1] ?? null);
  if (!named) return command;
  let manifest = null;
  try { manifest = JSON.parse(readFileSync(join(repoPath, 'package.json'), 'utf8')); } catch { manifest = null; }
  const script = manifest?.scripts?.[named];
  return script ? `${command}  (${script})` : command;
}

/**
 * The branch origin itself calls its default, for a reading with no pull
 * request to name one.
 *
 * Read rather than assumed: `main` is this machine's habit, not a fact about
 * every repository, and `mc test <repo> --full` measuring the wrong branch
 * would be a whole-suite answer about a tree nobody asked about. A remote that
 * does not say gives null, and the round stops rather than guessing.
 */
async function defaultBaseRef({ git, repoPath }) {
  const asked = await git(['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], { cwd: repoPath });
  const ref = asked?.status === 0 ? trim(asked.stdout) : '';
  return ref || null;
}

// findGreen/findGreenForHead already validated the receipt. Preserve its
// measured members as well as the current selector's reach in a landing.
function coveredByGreen(green) {
  if (green.receipt) {
    try {
      const receipt = JSON.parse(readFileSync(green.receipt, 'utf8'));
      return receipt.members?.files?.map(member => member.file) || receipt.coverage.files;
    } catch { /* older exact-tree entries still name their files */ }
  }
  return green.files || [];
}

/**
 * The clause a red reason gains when some of its red was main's already.
 *
 * Said in the reason because that is the line a person reads first, and the
 * question it answers — "is this my change?" — is the first one they ask.
 */
export function mainRedClause(probe) {
  if (probe?.states) {
    const source = probe.cached ? `${probe.from === 'landing' ? 'landing' : 'full run'} at ${probe.base}`
      + (probe.inherited_from ? ` (inherited from ${probe.inherited_from})` : '') : null;
    const clauses = [];
    if (probe.red_on_main.length) clauses.push(`covered_red: ${probe.red_on_main.join(', ')} — red on main; evidence written by ${source}`);
    if (probe.green_on_main.length) clauses.push(`covered_green: ${probe.green_on_main.join(', ')} — green on main at ${probe.base}; evidence written by ${source}`);
    if (probe.not_covered.length) clauses.push(`not_covered: ${probe.not_covered.join(', ')} — unknown on main at ${probe.base}`);
    return clauses.length ? ` — ${clauses.join('; ')}` : '';
  }
  if (!probe?.red_on_main?.length) return '';
  const count = probe.red_on_main.length;
  const name = (found) => (found.pr ? `#${found.pr}` : found.commit.slice(0, 7));
  // A docs-only landing the walk measured twice is named like any other, and
  // said to have landed without the suite (2026-10-10, #13310); one whose
  // second measure disagreed is a flaky test and names nobody (2026-10-06,
  // #12727).
  const blamed = probe.breaks.filter((found) => found.kind !== 'flaky');
  const flaky = new Set(probe.breaks.filter((found) => found.kind === 'flaky').map((found) => found.file)).size;
  const landings = [...new Set(blamed.map(name))];
  const unsuited = [...new Set(blamed.filter((found) => found.kind === 'docs-only-landing').map(name))];
  const misses = blamed.filter((found) => found.kind === 'not-selected').length;
  return ` — ${count} of the red files ${count === 1 ? 'is' : 'are'} red on main too`
    + (landings.length ? `, broken by ${landings.join(', ')}` : '')
    + (misses ? ` (${misses === blamed.length ? 'its' : 'partly its'} selection did not reach ${misses === 1 ? 'it' : 'them'}: a selector miss)` : '')
    + (unsuited.length ? ` (${unsuited.join(', ')} changed only docs/ and landed without the suite)` : '')
    + (flaky ? ` — ${flaky} flaky under load` : '');
}

/** The round's environment with the selection state directory in it. */
export function selectionState(env, { root, repoPath, writes }) {
  const dir = selectionStateDir({ root, repoPath });
  try { mkdirSync(dir, { recursive: true, mode: 0o700 }); } catch { /* a selector without it selects as before */ }
  const next = { ...env, MC_SELECTION_STATE: dir };
  if (writes) next.MC_SELECTION_STATE_WRITE = '1';
  else delete next.MC_SELECTION_STATE_WRITE;
  return next;
}

/**
 * The selection state directory of a repository, by its primary checkout.
 * `mc gate` selects with the same one, so a session's selection is the
 * merger's (`gate-greens.js`).
 */
export function selectionStateDir({ root, repoPath }) {
  return join(root, 'selection', repoFileSlug(repoPath));
}

function seconds(ms) {
  return `${(Math.max(0, ms) / 1000).toFixed(1)}s`;
}

function trim(value) {
  return String(value || '').trim().split('\n').slice(0, 3).join(' ');
}

/**
 * The real suite run: `npm test`, streamed, with TAP asked for through the
 * environment.
 *
 * The reporter cannot be appended to the command — node reads `--test-reporter`
 * before the file patterns, so a flag added on the end is silently ignored, and
 * a gate whose output format depended on that would parse an empty red set out
 * of a perfectly red run. `NODE_OPTIONS` reaches the same setting without
 * touching the repository's own command, which is the property worth keeping:
 * what runs is exactly `npm test`.
 *
 * Streamed rather than collected at the end because this takes tens of
 * minutes, and a round that says nothing for forty minutes is one nobody can
 * tell from a hung one.
 */
/**
 * A declared command, run where the round needs it.
 *
 * Through a shell because declarations are written the way a person writes
 * them — `npm ci`, `npm run test:msr:contract` — and splitting those by hand
 * would be a second grammar to get wrong. The strings come from mc's own table
 * or from a file only the operator can write, which is the same trust boundary
 * the suite command already sits on.
 */
/** A test file, by the name people actually give them. */
const TEST_FILE = /\.test\.(?:js|mjs|cjs)$/u;

/**
 * The paths a pull request adds or changes against the base: `{ ok, files }`.
 *
 * `baseRef...head`: what the pull request changed since it left the base, not
 * what the base changed since — on a batch candidate, HEAD carries the other
 * pull requests' files too, and a plain two-dot diff would run them under this
 * one's name.
 */
async function prDiff({ git, cwd, baseRef, head = 'HEAD' }) {
  const diff = await git(['diff', '--name-only', '--diff-filter=AM', `${baseRef}...${head}`], { cwd });
  if (diff?.status !== 0) return { ok: false, files: [] };
  return { ok: true, files: String(diff.stdout || '').split('\n').map((line) => line.trim()).filter(Boolean) };
}

/** How long an intake note or proposal about a red-on-main test keeps another from being written. */
export const RED_ON_MAIN_NOTE_DAYS = 7;

/**
 * An intake note for the helper about a test file red on main that a round
 * went on past (ruling 44 § 4) — or null when one is not written.
 *
 * One per file per week: a file at the top of `~/mc/intake/` or of an
 * area's `~/mc/areas/<repo>/<area>/proposals/` (not its archive) younger
 * than seven days that names the test path is the
 * note already, whoever wrote it. The SQL snapshot tests were red in 77 rounds
 * of 43 pull requests; 77 notes would be the noise the round just stopped
 * making. Best effort: a note that cannot be written never changes a verdict.
 */
export function noteRedOnMain({ env = process.env, now = Date.now(), repo, file, names = [], breaks = [], prs = [] }) {
  try {
    const since = now - RED_ON_MAIN_NOTE_DAYS * 24 * 60 * 60 * 1000;
    const areas = areaKeysOnDisk(env).map((key) => keyProposalsDir(key, env));
    for (const dir of [intakeDir(env), ...areas]) {
      if (!existsSync(dir)) continue;
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isFile()) continue;
        const path = join(dir, entry.name);
        try {
          if (statSync(path).mtimeMs >= since && readFileSync(path, 'utf8').includes(file)) return null;
        } catch { /* unreadable: not a note about anything */ }
      }
    }
    const dir = intakeDir(env);
    mkdirSync(dir, { recursive: true });
    const stem = `${new Date(now).toISOString().slice(0, 10)}-red-on-main-${basename(file).replace(TEST_FILE, '')}`;
    let path = join(dir, `${stem}.md`);
    for (let n = 2; existsSync(path); n += 1) path = join(dir, `${stem}-${n}.md`);
    const landing = (found) => `${found.pr ? `#${found.pr} ` : ''}${String(found.commit || '').slice(0, 7)}`
      + `${found.kind ? ` (${found.kind})` : ''}${found.subject ? ` — ${found.subject}` : ''}`;
    writeFileSync(path, [
      `# ${file} is red on main`,
      '',
      `- repo: ${repo}`,
      `- file: \`${file}\``,
      `- found by: ${prs.map((number) => `#${number}`).join(', ') || 'a round with no pull request'} — the round went on past it: red on main too, and untouched by the change (ruling 44 § 4)`,
      `- broken by: ${breaks.length ? breaks.map(landing).join('; ') : 'the probe found no landing'}`,
      '',
      'Red:',
      ...(names.length ? names : ['(no test named)']).map((name) => `- ${name}`),
      '',
    ].join('\n'));
    return path;
  } catch {
    return null;
  }
}

/**
 * The pull request's own tests, run on the candidate.
 *
 * The files come from the same diff that counts red: what the PR adds or
 * changes against the base it is measured against (`--diff-filter=AM`, so a
 * deleted test is not asked to run). Held to the suite's rule — a run that
 * never summarised, or summarised nothing, is a stop, not an approval — and
 * one red among them stops the round even with the whole suite green, because
 * the suite never ran these and its green says nothing about them.
 *
 * A PR that touches no test file is recorded as exactly that, `files: []`,
 * and the round goes on: that fact belongs to the reviewer, not to the gate.
 */
async function ownTests({ tests, cwd, changed, say, flags = [], classify = null }) {
  if (!changed.ok) {
    return { ok: false, reason: 'could not list the files the pull request changes', result: null };
  }
  const files = changed.files.filter((line) => TEST_FILE.test(line));
  if (files.length === 0) {
    say('the pull request adds or changes no test file');
    return { ok: true, result: { files, totals: null, red: [], exit_code: null } };
  }
  // No declared flags and a test script the harvester cannot read is a
  // question the gate cannot answer — and it used to answer it anyway, in
  // silence: memoro's scripts.test became a wrapper (`node
  // scripts/testing/ci.mjs`), nodeTestFlags returned [] without a word,
  // and the round ran bare `node --test` with no loader. Nine files import
  // /js/ specifiers there; every PR touching one got red pr-tests that
  // were the gate's own (measured 2026-08-24: 2 FAIL bare, 30/30 with the
  // loader). Saying so is the ruling: silent-empty is the worst of the
  // three outcomes.
  if (flags.length === 0 && testScriptShape(cwd) === 'wrapper') {
    return {
      ok: false,
      reason: `the repository's test script is not a \`node --test\` line, so the gate cannot know which loaders these tests need — declare pr_tests_flags for this repository in the gate table (an override states every field it wants)`,
      result: { files, totals: null, red: [], exit_code: null },
    };
  }
  say(`running the pull request's own tests: ${files.length} file${files.length === 1 ? '' : 's'}`);
  if (flags.length) say(`pr tests run with the declared flags: ${flags.join(' ')}`);
  const run = await tests({ cwd, files, flags, onLine: (line) => say(`pr tests: ${line}`) });
  const totals = tapTotals(run.tap);
  let red = redNames(run.tap);
  const result = { files, totals, red, exit_code: run.code, red_files: redFiles(run.tap, files), red_tests: redTests(run.tap, files), ...killedOf(run.tap, files) };
  if (run.timedOut) return { ok: false, stalled: true, reason: 'own tests reached the process bound', result };
  if (classify && totals.finished && totals.tests && red.length) {
    classify(result);
    red = result.red;
  }
  const cut = unexplainedCuts(run, files, cwd);
  if (cut.length) return { ok: false, cut, reason: cutReason(cut, run), result };
  if (!totals.finished) return { ok: false, reason: 'the pull request\'s own tests never reached their summary', result };
  if (!totals.tests) return { ok: false, reason: 'the pull request\'s own test files reported no tests at all', result };
  if (red.length) {
    const never = result.red_tests.filter(test => /timed out after\s+600000\s*ms/iu.test((test.error || []).join(' ')));
    if (never.length) return { ok: false, reason: `never ends: ${never.map(test => test.name).join(', ')}`, result };
    // Counted by the summary's own `# fail`, never by the number of red
    // names: a failing test reddens its parent suites too, so two failures
    // can carry three names — and "3 of the pull request's own tests" was
    // the gate answering with confidence a question it had miscounted
    // (2026-08-24). The names stay, said as names.
    const failed = totals.fail ?? red.length;
    return { ok: false, reason: `${failed} of the pull request's own tests ${failed === 1 ? 'is' : 'are'} red — the red names, parent suites included: ${red.slice(0, 3).join(', ')}${red.length > 3 ? ', …' : ''}${result.red_tests.length ? ` — ${result.red_tests.flatMap(test => test.error || []).join('; ')}` : ''}`, result };
  }
  return { ok: true, result };
}

/**
 * What kind of test script this repository has: a `node --test` line the
 * harvester below can read (`node-test`), something else (`wrapper` — a
 * runner like memoro's ci.mjs, whose loaders live where no heuristic
 * looks), or none at all.
 */
function testScriptShape(cwd) {
  let script = '';
  try {
    script = String(JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8')).scripts?.test || '');
  } catch { return 'none'; }
  if (!script) return 'none';
  return /^node\s+(?:.*\s)?--test(?:\s|$)/u.test(script) ? 'node-test' : 'wrapper';
}

/**
 * How the repository runs node tests, read from its own `test` script.
 *
 * A bare `node --test <file>` is not how every repository runs its tests:
 * this one needs `--import ./tests/_isolate-home.mjs` or its tests write into
 * the real home. So the flags the script gives node are kept — `--import`,
 * `--require`, `--conditions`, the experimental ones — and the globs are not,
 * since the files are the point. A script that is not a `node --test` line
 * gets bare `node --test`, and the report names the files either way.
 */
export function nodeTestFlags(cwd) {
  return scriptFlagsOf(testScriptOf(cwd));
}

/** The `test` script of the package at `cwd`, or null when there is none or it cannot be read. */
export function testScriptOf(cwd) {
  try {
    const script = JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8')).scripts?.test;
    return typeof script === 'string' && script.trim() ? script : null;
  } catch { return null; }
}

/**
 * The node flags a `node --test` script string carries, as `nodeTestFlags`
 * reads them off a package: the loaders and experimental options, and its one
 * `--test-timeout` as `--test-timeout=<ms>` (a script timeout that is not a
 * positive integer is dropped, and reads as no timeout). Empty when the script
 * is not a `node --test` line.
 */
export function scriptFlagsOf(script) {
  if (!nodeTestScript(script)) return [];
  const tokens = String(script).trim().slice(4).trim().split(/\s+/u);
  const flags = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    // The script's own per-test timeout is policy, not runner noise: kept,
    // the same way `mc gate`'s fallback keeps it (`scriptTimeoutAt`).
    const timeout = scriptTimeoutAt(tokens, i);
    if (timeout) { if (timeout.flag) flags.push(timeout.flag); i += timeout.length - 1; continue; }
    if (token === '--test' || !token.startsWith('--')) continue;
    if (token.startsWith('--test-reporter') || token.startsWith('--test-')) continue;
    if (token.includes('=')) { flags.push(token); continue; }
    flags.push(token);
    if (['--import', '--require', '--conditions', '-C', '--loader'].includes(token) && tokens[i + 1]) {
      flags.push(tokens[i + 1]);
      i += 1;
    }
  }
  return flags;
}

/**
 * The semantic test arguments of one `node --test` run, resolved once for every
 * consumer (the session's `mc gate`, the candidate round and the worker that
 * spawns the tests) — contract B of docs/technical/test-audits/timeout-enforcement-plan.md.
 *
 * - `flags`: the requested flags: the declared `pr_tests_flags` when any are
 *   declared, else the flags of the `test` script (`scriptFlagsOf`). Requested,
 *   not executed: what the receipt names as asked for.
 * - `timeout`: the effective per-test timeout `{ ms, source }`. `source` is
 *   `declaration` (the declared flags state it), `script` (the script states it
 *   and nothing is declared) or `default` (neither states one: Node would run
 *   without any per-test limit, so the round's own `TEST_TIMEOUT_MS` applies).
 * - `invalid`: a reason, when the declared flags state more than one timeout or
 *   one that is not a positive integer. An invalid plan spawns nothing. A script
 *   timeout that is not a positive integer is not a declaration: it is dropped,
 *   and the default applies.
 *
 * Node's `--test-timeout` is a default for each test and its hooks, not an
 * absolute cap on a file or on synchronous work (docs/technical/mc-merge.md).
 */
export function resolveTestPlan({ flags = [], script = null } = {}) {
  const declared = (Array.isArray(flags) ? flags : []).map(String);
  const requested = declared.length ? declared : scriptFlagsOf(script);
  const stated = timeoutValues(requested);
  let invalid = null;
  if (stated.length > 1) invalid = `${stated.map((value) => `--test-timeout=${value}`).join(' ')} — exactly one positive --test-timeout or none`;
  else if (stated.length === 1 && positiveMs(stated[0]) === null) invalid = `--test-timeout=${stated[0]} is not a positive number of milliseconds`;
  const timeout = stated.length === 1 && !invalid
    ? { ms: Number(stated[0]), source: declared.length ? 'declaration' : 'script' }
    : { ms: TEST_TIMEOUT_MS, source: 'default' };
  return { flags: requested, timeout, invalid, concurrencyDeclared: requested.some((flag) => flag.startsWith('--test-concurrency')) };
}

/**
 * What a receipt binds as the execution's stable identity: the effective
 * timeout with its provenance, that the run always forces its exit, and the
 * Node version that spawned it. Lanes (load-dependent) and reporter paths
 * (ephemeral) are not identity.
 */
export function executionIdentity(plan, nodeVersion = process.version) {
  return { timeoutMs: plan.timeout.ms, timeoutSource: plan.timeout.source, forceExit: true, nodeVersion };
}

/**
 * The argv one batch spawns: `--test`, the reporters, the lanes, the one
 * effective `--test-timeout`, `--test-force-exit`, the stdio helper, the
 * requested flags without their timeouts, then the files. The timeout always
 * precedes the file paths, and it is the only timeout Node is given.
 */
export function nodeTestArgv({ plan, files, lanes = 1, reporters = [], stdioBlocking }) {
  const concurrency = plan.concurrencyDeclared ? [] : [`--test-concurrency=${lanes}`];
  const forceExit = plan.flags.includes('--test-force-exit') ? [] : ['--test-force-exit'];
  return ['--test', ...reporters, ...concurrency, `--test-timeout=${plan.timeout.ms}`, ...forceExit,
    '--import', stdioBlocking, ...withoutTimeouts(plan.flags), ...files];
}

function withoutTimeouts(flags) {
  const kept = [];
  for (let i = 0; i < flags.length; i += 1) {
    const word = String(flags[i]);
    if (word.startsWith('--test-timeout=')) continue;
    if (word === '--test-timeout') { i += 1; continue; }
    kept.push(word);
  }
  return kept;
}

/** The alone phase owns its single lane, even if the declaration names concurrency. */
function withoutConcurrency(flags) {
  const kept = [];
  for (let i = 0; i < flags.length; i++) {
    if (flags[i] === '--test-concurrency') { i++; continue; }
    if (!flags[i].startsWith('--test-concurrency=')) kept.push(flags[i]);
  }
  return kept;
}

/** The one `--test-timeout` an argv actually carries, in ms; null when it has none or more than one. */
export function executedTimeoutOf(argv) {
  const values = argv.filter((word) => String(word).startsWith('--test-timeout=')).map((word) => Number(String(word).slice('--test-timeout='.length)));
  return values.length === 1 && Number.isInteger(values[0]) && values[0] > 0 ? values[0] : null;
}

/**
 * How long a suite may run before the round stops it: an hour, or
 * `MC_GATE_SUITE_MINUTES`. Nothing bounded it before, and a test that never
 * ends held the light lane for two and a half hours on 2026-10-19 (memoro-cli
 * #1009, a runLoop test waiting for a STOP it never wrote) with no line in
 * the log, because the TAP's detail comes only when a file finishes. A run
 * stopped here never prints its summary, so the round stops on it rather than
 * counting it red (`measure`, `measureSelected`).
 */
/**
 * Historical limit, used until 2026-11-04 for the retired base-then-candidate
 * replay (`green_alone`). Kept for compatibility; no current round reads it.
 */
export const GREEN_ALONE_MAX = 3;

/** The fewest lanes a merge, check or full round runs its tests at (`testLanes`). */
export const MERGE_LANES_MIN = 4;

/** The scheduled full run's own measurement checkout, beside the merger's `candidate`. */
export const FULL_RUN_CHECKOUT = 'full';

/**
 * The test lanes of the scheduled full run, which runs beside merges and
 * sessions (Martin, 2026-11-13): 2, or `MC_FULL_RUN_LANES`.
 *
 * Fixed rather than load-answered, so a full run's length does not depend on
 * when it started. Two is the floor `testLanes` keeps for a session's gate at
 * any load, the least this code ever measures at, and half `MERGE_LANES_MIN`,
 * which a merge round is guaranteed: with a full run and a merge round in each
 * of the two repositories at once, 2 × (2 + 4) = 12 lanes, the cores of this
 * machine, before any session's gate. A full run is a meter nobody waits for, so
 * it is the one that is slower rather than the round every step waits on.
 */
export const FULL_RUN_LANES = 2;

export function fullRunLanes(env = process.env) {
  const set = Number(env.MC_FULL_RUN_LANES);
  return Number.isInteger(set) && set > 0 ? set : FULL_RUN_LANES;
}

/**
 * How many test files a selected run takes at once. A session's gate (no
 * mode) takes the free cores: `cores - 1 - round(load1)`, between 2 and
 * `cores - 1`, so a gate started at load 40 on eight cores runs 2, not 7, and
 * does not starve the whole-tree readers that went red only under load
 * (gate-round-under-load).
 *
 * A merge, check or full round takes at least `MERGE_LANES_MIN`, never more
 * than `cores - 1`. Since 2026-10-19 every round had run at the free cores,
 * which with four step sessions holding the load at 10–16 on eight cores is
 * two lanes. Measured from the merger's log, 2026-10-20 to 24 (159 suite
 * runs): the standard batch took 178 s at the median (p90 377 s); the nightly
 * full suite, seven lanes and no sessions, runs five to eight times more tests
 * a second. The round is what every step waits for, so it gets a floor the
 * sessions' load cannot take away. Interrupted members run alone; a stalled round goes back in line.
 *
 * `MC_TEST_LANES` overrides both.
 */
export function testLanes({ cores = availableParallelism(), load = loadavg()[0], env = process.env, mode = null } = {}) {
  const set = Number(env.MC_TEST_LANES);
  if (Number.isInteger(set) && set > 0) return set;
  const most = Math.max(1, cores - 1);
  const free = Math.max(Math.min(2, most), Math.min(most, most - Math.round(Number(load) || 0)));
  if (!['merge', 'check', 'full'].includes(mode)) return free;
  return Math.min(most, Math.max(MERGE_LANES_MIN, free));
}

export function suiteTimeoutMs(env = process.env) {
  const minutes = Number(env.MC_GATE_SUITE_MINUTES);
  return (Number.isFinite(minutes) && minutes > 0 ? minutes : 60) * 60_000;
}

/**
 * One test running longer than this is a hang, not load: it is reported red by
 * name ("test timed out after 600000ms") and the round goes on, instead of the
 * whole run's hour stopping it with no name (memoro #14067, 95 minutes, 2026-10-23).
 */
export const TEST_TIMEOUT_MS = 10 * 60_000;
// A shorter execution timeout is a cut, not assertion evidence. The early
// notification and the final classification must apply the very same rule.
function timeoutCut(test) {
  const match = /(?:test )?timed out after\s+(\d+)\s*ms/iu.exec((test.error || []).join(' '));
  return match && Number(match[1]) !== TEST_TIMEOUT_MS;
}
export const ROUND_STALL_MS = 15 * 60_000;

/** The process group of `pid`, or null when it cannot be read (the process is gone). `ps` is asked asynchronously. */
function realProcessGroup(pid) {
  return new Promise((resolvePid) => {
    execFile('ps', ['-o', 'pgid=', '-p', String(pid)], (error, out) => resolvePid(error ? null : (Number(String(out).trim()) || null)));
  });
}

function realKill(pid) {
  try { process.kill(pid, 'SIGKILL'); return true; } catch { return false; }
}

/**
 * End the processes this round's own spawns left standing in its own worktree
 * (B5, 2026-11-16): the ones whose cwd is in `dir` and whose process group is one
 * a spawn of the round leads (`groups`, recorded as each started). A process of a
 * live session, or of anybody who stands there, is in no such group and is never
 * touched; what it holds is the next round's 'worktree' stop, naming its pid.
 * Returns `[{ pid, cwd }]` of what was ended.
 */
export async function endOwnProcesses({ dir, groups, cwds = cwdsOfUser, groupOf = realProcessGroup, kill = realKill, say = () => {} }) {
  if (!groups?.size) return [];
  const standing = cwds();
  if (!Array.isArray(standing)) return [];
  const ended = [];
  for (const { pid, cwd } of processesStandingIn([dir], { cwds: standing })) {
    if (pid === process.pid) continue;
    const group = await groupOf(pid);
    if (group === null || !groups.has(group)) continue;
    if (kill(pid)) {
      ended.push({ pid, cwd });
      say(`ended pid ${pid} standing in ${cwd}: it was started by this round and left behind`);
    }
  }
  return ended;
}

/**
 * The environment a suite runs in: the caller's, without what belongs to the
 * caller alone. `NODE_TEST_CONTEXT` makes a suite think it is nested and skip
 * its files (`realSuite`). `MC_WORK_ROOT` and `MC_HOME` are the runner's own
 * `~/mc`: `tests/_isolate-home.mjs` points them at a throwaway directory only
 * when they are unset, so a round the merger started handed every test the
 * real programmes, and memoro-cli's runner tests queued the real projects
 * beside their fixture's (2026-10-19).
 */
export function suiteEnv(env) {
  const clean = { ...env };
  const home = env.MC_HOME;
  for (const key of ['NODE_TEST_CONTEXT', 'MC_WORK_ROOT', 'MC_HOME']) delete clean[key];
  // A suite is a test: nothing in it reaches the machine's keychain. Without this
  // every hourly full run left `secret-tool lookup` children standing in its own
  // worktree, and the next run stopped at 'worktree' (B5, 2026-11-16).
  clean.MC_TEST_MODE = '1';
  // A test-started round must keep its model/counting shim first on PATH.
  const direct = env.MC_GIT_CALLS ? null : directGitDir({ home });
  if (direct && clean.PATH) clean.PATH = `${direct}:${clean.PATH}`;
  return clean;
}

/**
 * The toolchain's own git, once per process. Read from the two places Xcode
 * puts a developer directory (and `DEVELOPER_DIR` when set), not asked of
 * `xcode-select -p`: the merger's path starts no synchronous child
 * (child-async.test.js), and the answer is a path that exists or not.
 */
let developerGit;
function toolchainGit(env = process.env) {
  if (developerGit !== undefined) return developerGit;
  const roots = [env.DEVELOPER_DIR, '/Library/Developer/CommandLineTools', '/Applications/Xcode.app/Contents/Developer'].filter(Boolean);
  developerGit = roots.map((root) => join(root, 'usr/bin/git')).find((path) => existsSync(path)) ?? null;
  return developerGit;
}

/**
 * A directory holding only a link to the toolchain's git, for a suite's PATH.
 * macOS's `/usr/bin/git` is a shim that asks xcrun which git to run on every
 * call: 67 ms a call against 23 ms direct (2026-11-01), and memoro-cli's
 * autonomy tests make 400 calls each. One test went from 40 s to 24 s under
 * twice the load. Null off macOS and whenever the link cannot be made; a suite
 * then finds git as it always did.
 */
export function directGitDir({ home = mcHome(), platform = process.platform, target = toolchainGit } = {}) {
  if (platform !== 'darwin') return null;
  try {
    const git = target();
    if (!git) return null;
    const dir = join(home || mcHome(), 'direct-git');
    const link = join(dir, 'git');
    if (!existsSync(link)) {
      mkdirSync(dir, { recursive: true });
      try { symlinkSync(git, link); } catch (error) { if (error.code !== 'EEXIST') throw error; }
    }
    return existsSync(link) ? dir : null;
  } catch { return null; }
}

/**
 * Kills a suite that ran past its time, with everything it started: the child
 * leads its own process group (`detached`), and the group is what is killed,
 * since npm, a shell and node's per-file runners sit between it and the test.
 */
function stopAfter(child, ms, onStop) {
  // No bound (`null`): the caller's own watchdog decides when a run has hung.
  if (ms === null) return () => {};
  const timer = setTimeout(() => {
    onStop();
    try { process.kill(-child.pid, 'SIGKILL'); } catch { try { child.kill('SIGKILL'); } catch { /* gone */ } }
  }, ms);
  timer.unref?.();
  return () => clearTimeout(timer);
}

const plainObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/** The resource classes that run after the standard batch, each in its own `node --test`, in this order. */
export const LATER_CLASSES = Object.freeze(['sqlite', 'heavy']);

/** The `LATER_CLASSES` that run one file at a time; the rest run at the round's lanes. */
export const EXCLUSIVE_CLASSES = Object.freeze(['heavy']);

/**
 * The selected files split by resource class: `[{ files, lanes }]`. The
 * standard batch first at `lanes`, then `sqlite` at `lanes` and `heavy` one
 * file at a time, each class in its own batch. `sqlite` runs at the lanes
 * since 2026-10-24: its files open `:memory:` databases and share nothing, and
 * all 646 were green at four lanes twice (247 s, 300 s) against 770 s at one.
 * A file with no class, or one mc does not know, is standard.
 * Before 2026-10-19 the round ran every selected file in one `node --test` at
 * the core count, so memoro's `sqlite` and `heavy` files — exclusive for
 * correctness in its own runner — ran beside six others.
 */
export function testBatches(files, classes = {}, lanes = 1) {
  const later = new Set(LATER_CLASSES);
  const standard = files.filter((file) => !later.has(classes[file]));
  return [
    ...(standard.length ? [{ name: 'standard', files: standard, lanes }] : []),
    ...LATER_CLASSES
      .map((name) => ({ name, files: files.filter((file) => classes[file] === name) }))
      .filter(({ files: batch }) => batch.length)
      .map(({ name, files: batch }) => ({ name, files: batch, lanes: EXCLUSIVE_CLASSES.includes(name) ? 1 : lanes })),
  ];
}

/**
 * The selected files, run in their batches one after another (`testBatches`),
 * as one result: the TAP of each batch in order (`tapTotals` adds up one
 * summary per process), the first non-zero exit, and the time budget shared.
 */
export async function realTests({ cwd, files, flags = [], plan = null, onBatch = null, onLine = () => {}, env = process.env, timeoutMs = suiteTimeoutMs(env), lanes = testLanes({ env }), classes = {}, signal = null, times = null, runBatch = runTestBatch, progressMs = SUITE_PROGRESS_MS, onRed = null } = {}) {
  // Resolved once here, unless the caller resolved it (the session's worker and the
  // candidate round do, so provenance reaches the spawn): the same function as
  // `mc gate` configuration reads, so the requested policy and the spawned one agree.
  const resolved = plan ?? resolveTestPlan({ flags, script: flags.length ? null : testScriptOf(cwd) });
  if (resolved.invalid) return { code: -1, tap: '', stderr: '', error: resolved.invalid, timedOut: false, timeoutMs, tests: [], cut: [], batches: [] };
  // Nothing to run is nothing spawned: no batch is fabricated for it.
  const batches = testBatches(files, classes, lanes);
  if (!batches.length) return { code: 0, tap: '', stderr: '', timedOut: false, timeoutMs, tests: [], cut: [], batches: [] };
  // Each batch is told to the caller at its spawn (`onBatch`), so a run the caller
  // stops before it returns still says what it launched.
  const launched = [];
  const noteBatch = (batch) => { launched.push(batch); onBatch?.(batch); };
  if (batches.length === 1) {
    const only = await runBatch({ cwd, files, plan: resolved, flags: resolved.flags, onBatch: noteBatch, onLine, env, timeoutMs, lanes: batches[0].lanes, resource: batches[0].name, signal, times, progressMs, ...(onRed ? { onRed } : {}) });
    return { ...only, batches: launched };
  }
  const started = Date.now();
  let tap = '';
  let stderr = '';
  let code = 0;
  const tests = [];
  const cut = [];
  let answered = null;
  const said = () => (answered ? { answered } : {});
  for (const batch of batches) {
    const left = timeoutMs === null ? null : Math.max(1000, timeoutMs - (Date.now() - started));
    const ran = await runBatch({ cwd, files: batch.files, plan: resolved, flags: resolved.flags, onBatch: noteBatch, onLine, env, timeoutMs: left, lanes: batch.lanes, resource: batch.name, signal, times, progressMs, ...(onRed ? { onRed } : {}) });
    tap += ran.tap;
    stderr += ran.stderr || '';
    tests.push(...(ran.tests || []));
    cut.push(...(ran.cut || []));
    if (ran.answered) answered = [...(answered || []), ...ran.answered];
    if (ran.error) return { code: -1, tap, stderr, error: ran.error, tests, cut, ...said(), batches: launched };
    // A batch with an unknown exit, no summary, or a file its tracker says was cut
    // short cannot disappear behind the passing totals of another resource class.
    const totals = tapTotals(ran.tap);
    if (!code && (ran.code !== 0 || !totals.finished || !totals.tests || ran.cut?.length)) code = ran.code || -1;
    if (ran.aborted) return { code: ran.code ?? -1, tap, stderr, aborted: true, timeoutMs, tests, cut, ...said(), batches: launched };
    if (ran.timedOut) return { code, tap, stderr, timedOut: true, timeoutMs, tests, cut, ...said(), batches: launched };
  }
  return { code, tap, stderr, timedOut: false, timeoutMs, lanes, tests, cut, ...said(), batches: launched };
}

/** test-stdio-blocking.mjs, loaded by every batch (`runTestBatch`). */
const STDIO_BLOCKING = pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), 'test-stdio-blocking.mjs')).href;

function recordStartedGroup(child, recorder) {
  if (!child.pid) return null;
  try { recorder?.(child.pid); }
  catch (error) {
    try { process.kill(-child.pid, 'SIGKILL'); } catch { /* the child may have already exited */ }
    return error;
  }
  return null;
}

// A native TAP stream with in-band file boundaries. Separate reporter pipes
// cannot establish which TAP diagnostics have arrived at the instant a file's
// summary arrives. Drop our markers before the round reads its TAP.
const BOUNDED_TAP = pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), 'test-tap-reporter.mjs')).href;
function tapFileHandoff({ marker, cwd, files = null, beatFile, onRed, signal }) {
  let fileTap = '';
  const pending = new Map();
  let watcher = null;
  const close = () => { watcher?.close(); watcher = null; };
  const publish = () => {
    if (!pending.size) { close(); return; }
    // The file's summary proves its TAP ended, the existing process heartbeat
    // proves it exited rather than being killed after writing that summary.
    const exited = new Set(processProgress([beatFile]).exited.map(one => one.file));
    for (const [path, red] of pending) if (exited.has(path)) {
      pending.delete(path);
      if (!signal?.aborted) onRed(red);
    }
    if (!pending.size) close();
  };
  return {
    line(line) {
      if (!line.startsWith(`# ${marker}`)) { fileTap += `${line}\n`; return false; }
      const path = Buffer.from(line.slice(marker.length + 2), 'base64url').toString('utf8');
      const file = files ? files.find(file => path === file || path.endsWith(`/${file}`)) : relative(cwd, path);
      const red = file && completedAssertionRed(fileTap, file);
      const tap = fileTap;
      fileTap = '';
      if (red && beatFile && !signal?.aborted) {
        pending.set(path, { ...red, tap });
        // Usually the exit is already visible. If not, follow the heartbeat
        // without polling or waiting for the next (possibly slow) file's TAP.
        publish();
        if (pending.size && !watcher) {
          try { watcher = watch(beatFile, { persistent: false }, publish); watcher.on('error', close); } catch { /* end handoff remains */ }
          publish();
        }
      }
      return true;
    },
    close() { publish(); close(); },
  };
}

function runTestBatch({ cwd, files, plan = null, flags = [], onBatch = null, onLine = () => {}, env = process.env, timeoutMs = suiteTimeoutMs(env), lanes = testLanes({ env }), resource = 'standard', signal = null, times = null, progressMs = SUITE_PROGRESS_MS, onRed = null } = {}) {
  return new Promise((resolve, reject) => {
    // Stopped before it started: nothing is spawned, and no batch is recorded.
    if (signal?.aborted) return resolve({ code: null, tap: '', timedOut: false, aborted: true, timeoutMs });
    const clean = suiteEnv(env);
    const inherited = String(clean.NODE_OPTIONS || '')
      .replace(/--test-reporter(-destination)?[=\s]\S+/gu, '')
      .trim();
    // The one resolution (`resolveTestPlan`): requested flags, the effective timeout
    // with its provenance. Its argv is assembled below, and only there.
    const resolved = plan ?? resolveTestPlan({ flags, script: flags.length ? null : testScriptOf(cwd) });
    // `--test-force-exit` ends a file's process the moment its tests end, and on macOS
    // that drops a report still queued on its pipe: the batch then reads fewer tests
    // than exist and exits 0 ("output cut"). `STDIO_BLOCKING` makes stdout and stderr
    // blocking before any test runs. It comes before the declared flags, so the
    // repository's own `--import`s still load, here and in every test file.
    // The measured cost of each file (test-times.js), in a second reporter so
    // that the TAP this reads stays as it was.
    const timesFile = times ? join(tmpdir(), `mc-test-times-${randomUUID()}.jsonl`) : null;
    // Told to the caller before the run starts, so a ceiling can read what it
    // had finished while the run is still going (`runProgress`).
    if (timesFile) times.track?.(timesFile);
    // A test file's process starting and exiting, which node's reporter shows
    // only once the files before it have reported (see `realSuite`): what the
    // minute's progress line counts.
    const beatFile = times?.trackProcesses ? join(tmpdir(), `mc-test-progress-${randomUUID()}.jsonl`) : null;
    if (beatFile) times.trackProcesses(beatFile);
    const noteBeats = () => {
      if (!beatFile) return;
      times.completeProcesses?.(beatFile);
      rmSync(beatFile, { force: true });
    };
    const marker = onRed ? `mc-file-summary-${randomUUID()} ` : null;
    const tapReporter = marker ? BOUNDED_TAP : 'tap';
    const handoff = marker ? tapFileHandoff({ marker, cwd, files, beatFile, onRed, signal }) : null;
    const reporters = timesFile
      ? [`--test-reporter=${tapReporter}`, '--test-reporter-destination=stdout', `--test-reporter=${TIMES_REPORTER}`, `--test-reporter-destination=${timesFile}`]
      : [`--test-reporter=${tapReporter}`];
    // What the run measured, each test by name (`testsMeasured`), read before the
    // file goes; the tests cut at their limit go to the too-slow file (`recordTooSlow`).
    const noteTimes = () => {
      noteBeats();
      if (!timesFile) return { tests: [], cut: [] };
      let text = '';
      try { text = readFileSync(timesFile, 'utf8'); recordTestTimes({ ...times, cwd, text }); } catch { /* a run that wrote none */ }
      times.complete?.(timesFile);
      // What this batch's own times file says it finished, read before the file goes:
      // a file it never started, or with a top-level test that never ended, was cut.
      const cut = outputCut(files, { progress: runProgress([timesFile]) });
      rmSync(timesFile, { force: true });
      const tests = testsMeasured(text, cwd);
      recordTooSlow({ root: workRoot(env), repo: times.repo, where: times.where, tests });
      return { tests, cut, answered: answeredFiles(text, cwd) };
    };
    const argv = nodeTestArgv({ plan: resolved, files, lanes, reporters, stdioBlocking: STDIO_BLOCKING });
    // What this batch was actually given at the spawn: its argv (reporter destinations
    // are ephemeral and masked), the Node that ran it, the timeout Node was handed,
    // the requested policy's provenance, the resource class and the lanes.
    const record = () => {
      const concurrency = argv.find((word) => word.startsWith('--test-concurrency='));
      return { resource, files: [...files], lanes: concurrency ? Number(concurrency.slice('--test-concurrency='.length)) : null,
        node: process.execPath, nodeVersion: process.version, timeoutSource: resolved.timeout.source,
        timeoutMs: executedTimeoutOf(argv), forceExit: argv.includes('--test-force-exit'),
        argv: argv.map((word) => (word.startsWith('--test-reporter-destination=') ? '--test-reporter-destination=<ephemeral>' : word)) };
    };
    const child = spawn(process.execPath, argv, {
      cwd,
      env: { ...clean, ...(marker ? { MC_TAP_FILE_MARKER: marker } : {}), NODE_OPTIONS: beatFile ? `${inherited} --import=${PROCESS_PROGRESS_PRELOAD}`.trim() : inherited, ...(beatFile ? { MC_TEST_PROGRESS: beatFile } : {}) },
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    });
    const recordError = recordStartedGroup(child, times?.spawned);
    // Launched: this is what the batch was given, whatever becomes of it.
    onBatch?.(record());
    let timedOut = false;
    // Stopped from outside: the process group goes at once, and the close says
    // `aborted`. A child that cannot be signalled as a group is signalled alone.
    let aborted = false;
    const onAbort = () => {
      aborted = true;
      try { process.kill(-child.pid, 'SIGKILL'); } catch {
        try { child.kill('SIGKILL'); } catch { /* gone */ }
      }
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    const settle = stopAfter(child, timeoutMs, () => { timedOut = true; });
    let tap = '';
    let stderr = '';
    let pending = '';
    // A run of hundreds of files says nothing for minutes: once a minute it
    // says how far it is, from what its own times file has recorded.
    const startedAt = Date.now();
    const beat = progressMs > 0
      ? setInterval(() => {
        try {
          onLine(suiteProgressLine({ beatFile, tap, startedAt, total: files.length, exact: true }));
        } catch { /* a courtesy */ }
      }, progressMs)
      : null;
    beat?.unref?.();
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      if (!marker) tap += chunk;
      pending += chunk;
      const lines = pending.split('\n');
      pending = lines.pop() ?? '';
      for (const line of lines) {
        if (handoff?.line(line)) continue;
        if (marker) tap += `${line}\n`;
        if (/^# (tests|pass|fail) /u.test(line)) onLine(line.trim());
      }
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', (error) => { handoff?.close(); clearInterval(beat); settle(); signal?.removeEventListener('abort', onAbort); resolve({ code: -1, tap, stderr, error: error.message, aborted }); });
    // A batch whose output was cut short exits as an unknown exit, whatever its code said.
    child.on('close', (code) => {
      clearInterval(beat);
      handoff?.close();
      if (marker) tap += pending;
      const { tests, cut } = noteTimes();
      settle(); signal?.removeEventListener('abort', onAbort);
      if (recordError) return reject(recordError);
      resolve({ code: cut.length && code === 0 ? -1 : code, tap, stderr, timedOut, timeoutMs, aborted, lanes: resolved.concurrencyDeclared ? null : lanes, tests, cut });
    });
  });
}

/**
 * A declared command, through `child-async.js`: the selector, the prepare and
 * the extra gates. Its 256 MiB `maxBuffer` is kept because Node's default is
 * 1 MiB and a child that prints more is killed for it (`ENOBUFS`, status
 * null): memoro's selector printed 1.3 MB for #12720 and the round stopped
 * with nothing measured.
 */
function shell(command, options) {
  return runShellAsync(command, options);
}

/**
 * How the command gates the selection named are run after the suite. The
 * name stays for its tests; it is `child-async.js`'s `runShell`, which is
 * what every child of the round now is.
 */
export const commandShell = runShellAsync;

/**
 * `npm ci` for the candidate's own dependency tree (`shared-deps.js`),
 * without holding the event loop for up to ten minutes. `ensureSharedDeps`
 * reads a throw as the install failing, with npm's stderr as the reason.
 */
async function npmCiAsync(cwd, signal = null, onSpawn = undefined) {
  const ran = await runTool('npm', ['ci', '--no-audit', '--no-fund'], { cwd, timeoutMs: 10 * 60_000, signal, onSpawn, group: Boolean(onSpawn) });
  if (ran.status !== 0) {
    throw Object.assign(new Error(ran.error?.message || `npm ci exited ${ran.status}`), { stderr: ran.stderr });
  }
}

/**
 * An extra gate, read off the run.
 *
 * The red names are taken only from output that finished as TAP — a gate
 * that prints something TAP-like but never summarised gets `red: null`, and
 * the comparison falls back to exit codes rather than trusting half a
 * parse. stdout and stderr both, because npm puts its own banner on one and
 * node's reporter writes on the other depending on the wrapper.
 */
function gateSide(outcome) {
  const ran = outcome.status !== null && outcome.status !== undefined;
  const output = `${outcome.stdout || ''}\n${outcome.stderr || ''}`;
  const finished = tapTotals(output).finished;
  return {
    ok: ran && outcome.status === 0,
    exit_code: outcome.status ?? null,
    ran,
    red: finished ? redNames(output) : null,
  };
}

/**
 * A run whose output was cut short names the files it never finished: a file
 * never started, or a test in it never ended. What the run said of them is
 * carried with it — the lines of its output that name one of them, else its
 * last lines — so whoever repairs it reads why without running it again.
 */
export function cutReason(files, run = null) {
  const head = `output cut: ${files.join(', ')} — the run did not finish ${files.length === 1 ? 'this file' : 'these files'}`;
  const said = cutOutput(files, run);
  return said ? `${head}; it said: ${said}` : head;
}

/** At most eight lines of a run's stderr and TAP comments about the cut files, joined; empty when it said nothing. */
export function cutOutput(files, run) {
  const lines = [String(run?.stderr || ''), String(run?.tap || '').split('\n').filter(line => /^#\s/u.test(line) && !/^# (tests|suites|pass|fail|cancelled|skipped|todo|duration_ms) /u.test(line)).map(line => line.slice(2)).join('\n')]
    .join('\n').split('\n').map(line => line.trim()).filter(Boolean);
  if (!lines.length) return '';
  const names = files.map(file => basename(String(file)));
  const about = lines.flatMap((line, at) => (names.some(name => line.includes(name)) ? lines.slice(at, at + 4) : []));
  return [...new Set(about.length ? about : lines.slice(-8))].slice(0, 8).join(' | ');
}

/** A few names, and how many were not named. */
function nameSome(names) {
  return `${names.slice(0, 5).join(', ')}${names.length > 5 ? `, … and ${names.length - 5} more` : ''}`;
}

/** How often a running whole suite says how far it has got (Martin, 2026-11-14: never looks stuck). */
export const SUITE_PROGRESS_MS = 60_000;

/** The test files a repository tracks — the denominator of "files done", read once; null when it cannot say. */
function trackedTestFiles(cwd, then) {
  try {
    execFile('git', ['ls-files', '--', '*.test.js', '*.test.mjs', '*.test.cjs', '*.test.ts'], { cwd, encoding: 'utf8', timeout: 10_000 }, (error, stdout) => {
      const count = error ? 0 : String(stdout).split('\n').filter(Boolean).length;
      then(count || null);
    });
  } catch { then(null); }
}

/**
 * One line of how a whole suite is going, from what is already on disk and in
 * the TAP so far: the test files whose process has exited out of the files the
 * repository tracks, those running, the failed tests read so far and the time
 * since it started. A failed test is a leaf — `not ok` right after its own
 * `# Subtest:` — so the suites that fail because a test in them did are not
 * counted again.
 */
export function suiteProgressLine({ beatFile = null, tap = '', startedAt, total = null, now = Date.now(), exact = false }) {
  const started = new Set();
  const exited = new Set();
  if (beatFile) {
    let text = '';
    try { text = readFileSync(beatFile, 'utf8'); } catch { /* no heartbeat yet */ }
    for (const line of text.split('\n')) {
      let entry = null;
      try { entry = JSON.parse(line); } catch { continue; }
      const key = `${entry?.file}#${entry?.pid}`;
      if (entry?.process === 'started') started.add(key);
      else if (entry?.process === 'exited') exited.add(key);
    }
  }
  let red = 0;
  let before = '';
  for (const line of tap.split('\n')) {
    if (/^\s*not ok /u.test(line) && /^\s*# Subtest:/u.test(before) && before.search(/\S/u) === line.search(/\S/u)) red += 1;
    if (line.trim()) before = line;
  }
  const seconds = Math.max(0, Math.round((now - startedAt) / 1000));
  const elapsed = seconds >= 60 ? `${Math.floor(seconds / 60)} min ${seconds % 60} s` : `${seconds} s`;
  // A batch knows its files (`exact`); a whole suite's total is the tracked
  // test files, an estimate.
  const files = beatFile
    ? `${exited.size}${total ? ` of ${exact ? '' : '~'}${total}` : ''} test files done${started.size > exited.size ? `, ${started.size - exited.size} running` : ''}`
    : 'test files not counted';
  return `progress — ${files}, ${red} red so far, ${elapsed} elapsed`;
}

/**
 * The whole suite, as a process.
 *
 * `command` is what the declaration said, run through a shell because that is
 * what a declaration is — a command line somebody wrote, not an argv mc gets
 * to compose. It was `npm test` hard-coded here, which is the same assumption
 * `suiteCommand` stopped making; the default keeps that behaviour for a caller
 * that names nothing.
 */
export function realSuite({ cwd, command = 'npm test', onLine = () => {}, env = process.env, timeoutMs = suiteTimeoutMs(env), lanes = testLanes({ env }), signal = null, times = null, progressMs = SUITE_PROGRESS_MS, onRed = null } = {}) {
  return new Promise((resolve, reject) => {
    // Stopped before it started: nothing is spawned.
    if (signal?.aborted) return resolve({ code: null, tap: '', timedOut: false, aborted: true, timeoutMs });
    // The suite is started in a clean test context, not this process's.
    //
    // `NODE_TEST_CONTEXT` is set by node inside a test run, and a suite that
    // inherits it decides it is being required recursively and skips running
    // its files altogether — output with no results, exit code 0. The gate's
    // unfinished-run guard turns that into a stop rather than a false green,
    // but the round could never run at all. Which is exactly what happened the
    // first time this module's own live test tried to gate a repository.
    const clean = suiteEnv(env);
    // And any reporter the caller's own environment was already asking for.
    // Node rejects a second `--test-reporter` without a matching destination
    // (`ERR_INVALID_ARG_VALUE`) and the suite dies before running a thing — so
    // a gate run from inside a TAP-reported test run could not gate anything.
    // Found by this gate refusing this module's own pull request.
    const inherited = String(clean.NODE_OPTIONS || '')
      .replace(/--test-reporter(-destination)?[=\s]\S+/gu, '')
      .trim();
    // The measured cost of each file (test-times.js), as in `realTests`: a
    // second reporter beside the TAP, through NODE_OPTIONS since the suite is
    // a command line. `noteTimes` was called here without being defined (#1195),
    // and every full-suite round died on the close event.
    const timesFile = times ? join(tmpdir(), `mc-test-times-${randomUUID()}.jsonl`) : null;
    if (timesFile) times.track?.(timesFile);
    const marker = onRed ? `mc-file-summary-${randomUUID()} ` : null;
    const reporters = `--test-reporter=${marker ? BOUNDED_TAP : 'tap'} --test-reporter-destination=stdout${timesFile ? ` --test-reporter=${TIMES_REPORTER} --test-reporter-destination=${timesFile}` : ''}`;
    // A heartbeat per test file's process (`test-progress-preload.mjs`), beside
    // the reporter: node holds back every later file's events until the files
    // before it have reported, so the reporter alone shows no motion while a slow
    // file is ahead, and a suite whose runner drops inherited reporters (memoro's)
    // shows none at all. The round's stall watchdog reads both (2026-11-13).
    const beatFile = times?.trackProcesses ? join(tmpdir(), `mc-test-progress-${randomUUID()}.jsonl`) : null;
    if (beatFile) times.trackProcesses(beatFile);
    const preload = beatFile ? ` --import=${PROCESS_PROGRESS_PRELOAD}` : '';
    const handoff = marker ? tapFileHandoff({ marker, cwd, beatFile, onRed, signal }) : null;
    const noteBeats = () => {
      if (!beatFile) return;
      times.completeProcesses?.(beatFile);
      rmSync(beatFile, { force: true });
    };
    const noteTimes = () => {
      noteBeats();
      if (!timesFile) return { cut: [], tests: [] };
      let text = '';
      try { text = readFileSync(timesFile, 'utf8'); recordTestTimes({ ...times, cwd, text }); } catch { /* a run that wrote none */ }
      times.complete?.(timesFile);
      // A whole suite names no files, so what its times file can show is a file whose top-level test started and never ended.
      const cut = outputCut([], { progress: runProgress([timesFile]) });
      rmSync(timesFile, { force: true });
      const tests = testsMeasured(text, cwd);
      recordTooSlow({ root: workRoot(env), repo: times.repo, where: times.where, tests });
      return { cut, tests, covered: Object.keys(measuredSeconds(text, cwd)), answered: answeredFiles(text, cwd) };
    };
    const child = spawn(command, {
      cwd,
      shell: true,
      // The round's lane count, for a suite that runs its own runner (memoro's
      // `runner.mjs` reads it); a caller that set one keeps it.
      env: { MC_TEST_LANES: String(lanes), ...clean, ...(marker ? { MC_TAP_FILE_MARKER: marker } : {}), NODE_OPTIONS: `${inherited} ${reporters}${preload}`.trim(), ...(beatFile ? { MC_TEST_PROGRESS: beatFile } : {}) },
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    });
    const recordError = recordStartedGroup(child, times?.spawned);
    let timedOut = false;
    // Stopped from outside: the process group goes at once, and the close says
    // `aborted`. A child that cannot be signalled as a group is signalled alone.
    let aborted = false;
    const onAbort = () => {
      aborted = true;
      try { process.kill(-child.pid, 'SIGKILL'); } catch {
        try { child.kill('SIGKILL'); } catch { /* gone */ }
      }
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    const settle = stopAfter(child, timeoutMs, () => { timedOut = true; });

    let tap = '';
    let pending = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      if (!marker) tap += chunk;
      pending += chunk;
      const lines = pending.split('\n');
      pending = lines.pop() ?? '';
      // Only the milestones: a TAP stream is thousands of lines and the point
      // of saying anything is to show the round is alive.
      for (const line of lines) {
        if (handoff?.line(line)) continue;
        if (marker) tap += `${line}\n`;
        if (/^# (tests|pass|fail) /u.test(line)) onLine(line.trim());
      }
    });
    // Once a minute the suite says how far it has got, so that a run of tens
    // of minutes is never taken for a stuck one: the terminal following a deploy,
    // the log and the page show the last such line.
    const startedAt = Date.now();
    let total = null;
    trackedTestFiles(cwd, (count) => { total = count; });
    const beat = progressMs > 0
      ? setInterval(() => { try { onLine(suiteProgressLine({ beatFile, tap, startedAt, total })); } catch { /* a courtesy */ } }, progressMs)
      : null;
    beat?.unref?.();
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', () => { /* npm's own noise; the verdict is in the TAP */ });

    child.on('error', (error) => { handoff?.close(); clearInterval(beat); noteBeats(); settle(); signal?.removeEventListener('abort', onAbort); resolve({ code: -1, tap, stderr, error: error.message, aborted }); });
    // A suite whose output was cut short exits as an unknown exit, whatever its code said.
    child.on('close', (code) => {
      clearInterval(beat);
      handoff?.close();
      if (marker) tap += pending;
      const { cut, tests, covered } = noteTimes();
      settle(); signal?.removeEventListener('abort', onAbort);
      if (recordError) return reject(recordError);
      resolve({ code: cut.length && code === 0 ? -1 : code, tap, timedOut, timeoutMs, aborted, cut, tests, covered });
    });
  });
}
