/**
 * `mc run` — the runner, inside mc.
 *
 * The runner starts goal sessions: a free lane takes the next goal that could
 * start on any repository (`nextWork`, `pickWork` in lane-pick.js) — a build
 * session on an open goal (a repair after a rejection), a review session on a goal in review, or the mend session a merge failure wakes — runs it, and picks again. One session is one fresh headless
 * process in the goal's worktree. A draft gets no session, and no session
 * plans: the runner itself cuts a ready order into one goal per part
 * (`cutOrders`; Martin, 2026-11-21). The runner decides
 * nothing with a model: it reads files, runs git and gh, starts the session
 * through the launch adapter and waits for it. It is the parent of the
 * process it starts.
 *
 * Where a goal stands is its own GOAL.json and LOG.md (goals.js). A session
 * writes its entry with `mc goal log`; one that ends without a word gets a
 * runner entry, and three of those in a row stop the goal for Martin (`goalWithoutWord`).
 * A review session sends its goal to merge or to the desk;
 * a goal whose pull requests have all landed is set done (`settleLanded`); a
 * goal waiting on `after` is opened when those have landed (`releaseWaiting`).
 *
 * There is no round. Each lane is a loop on its own clock, `mc run lanes <n>`
 * of them in total, and the chores run in a loop of their own beside them.
 * `--once` is one session, for a person watching.
 *
 * The chores take away what is finished and keep the machine fit: a goal
 * done or dropped is archived at the next pass (`archiveGoalsDue`, goal-archive.js),
 * every repository is fetched and asked what is open for the page
 * (`askGithub`), a merger that should be running is started (`wakeMerger`),
 * orphaned dev processes are reaped, Docker is swept. Beside them a timer
 * reads the disk every minute (`diskTick`, disk-pressure.js), whatever the
 * chores and lanes are in, and a session starts only on a fresh admission.
 *
 * Maintenance chores ride along without opening worktrees or touching branches. `runHelperDay` is the collect: once per calendar day, in
 * the first chore loop after 05:00Z, one digest per repository into
 * the day's `~/mc/runner/log/intake/<date>/`, no model. `runIntakeDrain`
 * catalogues app suggestions in `~/mc/intake/` with jev, no model turn. `runTidyDaily` starts
 * the daily cleanup (`mc tidy --apply`) in a process of its own (cleanup.js) and goes on;
 * `runDepsDaily` is `mc deps`. Once a day each. The last a chore pass does is `runNightly`: every
 * pass starts, without waiting for it, a full run of each repository whose
 * origin/main moved since its last measured full run and that has none in
 * flight — the full run follows main (Martin, 2026-11-15), except memoro's:
 * its main is moved to `production` and tested there, four times a day and for
 * a deploy (`runMove`, move.js). `mc run stop` starts no further run and ends the
 * runs in flight before the runner leaves; `--once` runs no chores and so no
 * full run.
 *
 * The runner is worked from another terminal by files under `~/mc/runner/`,
 * all read between two picks and never mid-session: `STOP` ends it, `UPDATE`
 * makes it fast-forward mc's own checkout and hand over to a fresh process on
 * the new code. `mc run start|stop|--update` write them; the rules and the
 * handover are in run-control.js. The runner writes `UPDATE` itself only when
 * origin/main of a clean checkout that fast-forwards has moved
 * (`noticeNewCode`).
 *
 * Every process boundary is a dependency on `deps`, so a lane's pass can be
 * driven in a test with a fake git, gh and session and no network. The rules
 * themselves live in run-plan.js.
 */
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { StringDecoder } from 'node:string_decoder';
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs';
import { basename, delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { adapterOfProvider, billingProviders, declared, requireCapability, resolveLaunch } from '../adapters/index.js';
import { writeJsonAtomic } from './atomic-write.js';
import { PROVIDER_API_ENV_NAMES } from './runtime-secrets.js';
import { refusePlanOnRead } from './plan-refusal.js';
import { defaultRepos } from './brief-collect.js';
import { run as runGit } from './git.js';
import { gitDirOf } from './repos.js';
import { reap as reapDevServers } from './dev-reap.js';
import { freeMemoryPercent } from './dev-servers.js';
import { sweepDocker } from './docker.js';
import { REVIEW_CLASS } from './plan-schema.js';
import { addBranchWorktree, addGoalWorktree, appendEntry, DESK_ROLE, FINISHED, GOAL_FILE, goalBranch, goalOfRecord, goalReferences, goalSession, MEND_ROLE, PRODUCTION_ROLE, BUILD_SESSION, BUILD_SESSION_LIMIT, BUILD_SESSION_STOP, buildSessionCount, DECLINED_STOP, declinedComment, declinedModels, declineEntry, declinesWork, deskRounds, modelKey, NO_PROGRESS_LIMIT, NO_PROGRESS_SESSION, NO_PROGRESS_STOP, NO_REVIEW_PR, NO_REVIEW_PR_AGAIN, ORDER_BEFORE_FILE, PART_CHANGED, noProgressEntry, noProgressStreak, NOT_COUNTED, WAITS_FOR_MAIN, PROGRESS_AGAIN, mergeAnswered, mergeFailures, prsLanded, prState, goalName, renderGoalText, inStage, lastBuildEntry, LOG_FILE, logStamp, parseGoal, parseLog, programsGoals, phaseOpen, programmeOrder, readHold, remakeUnbuiltBranches, REVIEW_DIED_TEXT, REVIEW_FILE, REVIEW_ROLE, reviewDiedBefore, setGoalState, stageSince, stageWords, WRITING_STAGES } from './goals.js';
import { liveDocuments } from './origin-home.js';
import { phaseGoals } from './goal-convert.js';
import { cutFromOrder, lastGoal } from './goal-parts.js';
import { I18N_PATH, I18N_TITLE, readI18n, translationTargets } from './i18n-step.js';
import { I18N_COMPLETION_FILE, I18N_WAIT, isTranslationCut, readCompletion, submission, completionContext, noWorkToPublish, reusableEvidence, issueCompletion, verifyCompletion, completionBrief } from './i18n-completion.js';
import { GOAL_WORKTREE_LOCK, LOCK_HELD, realLock } from './runner-lock.js';
import { drainingOwners, drainState, drainWaiting, fullRunWords, handOver, mcCheckout, readRunner } from './run-control.js';
import { collectHelper, describeDigest, HELPER_REPOS, unreadableSections } from './helper-collect.js';
import { describeTurn, drainIntake, PROMPT_LIMIT_BYTES, runHelperTurn } from './helper-turn.js';
import { loggedTick, sweepTick } from './nightly-loop.js';
import { MOVE_POLL_MS, loggedMove } from './move.js';
import { MOVE_REPO, openMove, readMoves } from './move-record.js';
import { readStanding, standingActive, standingShips, standingStep } from './deploy-standing.js';
import { releaseTick, actTick } from './release-tag.js';
import { tagMode } from './release-switch.js';
import { SESSION_CARE_MS, lowerBrowserScopes, lowerPriority, sessionShims } from './session-priority.js';
import { realSession as headlessTurn } from './desk-learning.js';
import { rotateIfLarge } from './logger.js';
import { readDeps } from './deps.js';
import { readRecord } from './programme-record.js';
import { reconcileRepair, repairGoalAdmission } from './repair-reconcile.js';
import { programmeRepositories } from './programme-review.js';
import { repairMergeBinding } from './repair-delivery.js';
import { RUNNER_DISK, RUNNER_MEMORY, mcHome, planAreaName, programsHome, restrictedProgrammeDir, runnerDir, runnerScratchDir, workRoot } from './paths.js';
import { archiveAlone, archiveGoal, finalizeDroppedGoal, goalArchiveDue } from './goal-archive.js';
import {
  DIAGNOSE_TIMEOUT_MS, GITHUB_CAUSES, GITHUB_STATE, diagnoseGithub, failedAsk, mayAsk, nextAskAt,
} from './github-backoff.js';
import { appOn } from './github-app.js';
import { heldBy as heldByMerger, inLine, mergesPath, nextDueAt, nextJob, parseQueue } from './merge-queue.js';
import { offlineBackoffMs, onQueueNotice, queueMerge, readMerger, startMerger } from './merger.js';
import { pidAlive } from './status-collect.js';
import { linuxIdentityStatus, readLinuxIdentity, withLifecycleLock } from './linux-runner-service.js';
import { PR_LIST_ARGS } from './open-prs.js';
import { mergePrs } from './page-cache.js';
import { profileArgs } from './portrait.js';
import { DEFAULT_LANES, readLaneCount } from './lane-count.js';
import { CLOUD_LANE_BASE, STAYS_HERE_FILE, readCloudConfig } from './cloud-config.js';
import { cloudPrompt } from './cloud-prompt.js';
import { createCloudSession } from './cloud-registry.js';
import { NOT_STARTED, settleCloudSessions } from './cloud-watch.js';
import { answerMainMend, buildWaitsForMain, dropQueuedOfMain, failMainMend, mainMendBranch, mainMendPrompt, mainRepairWaits, readMainMends, removeFinishedWorktrees, updateMainMends } from './main-repair.js';
import { productionHold } from './production-hold.js';
import { settleProductionRepairs } from './production-return.js';
import { PRODUCTION_BRANCH, PRODUCTION_REPO } from './production-name.js';
import { answerDeployMend, deployMendBranch, deployMendPrompt, deployMendRelease, failDeployMend, readDeployMends, REPOS as DEPLOY_REPOS, removeCopies, retryFailed, retryHolder, retryVerdict, updateDeployMends, FINISHED as DEPLOY_MEND_FINISHED } from './deploy-repair.js';
import { deployAlive, readDeploys, runningDeploy } from './deploys.js';
import { preparationState, readPreparation } from './deploy-prepare.js';
import { deployCheckTick } from './deploy-check.js';
import { evaluationTick } from './deploy-evaluation.js';
import { SOURCE_AUTHOR_NAME, sourceAuthorBatch, runSourceAuthorWork, readSourceHealth, createSourceHealthPoll } from './source-author-work.js';
import { takeBackTick } from './take-back-run.js';
import { pickWork } from './lane-pick.js';
import { deskBudget } from './desk-budget.js';
import { legalStep, legalWork } from './legal-runner.js';
import { itemDirectory, listDeskItems, readDeskItem, syncDeskItems } from './desk-items.js';
import { followUpRound } from './follow-ups.js';
import { decisionEligible, decisionFailure, decisionPrompt, decisionUnfinished } from './desk-decision.js';
import { currentQuestion, waitsForMartinHimself } from './martin-collect.js';
import { readHorizon } from './desk-horizons.js';
import { MANAGER_CLAIM, areaPages, areaRepositories, curationDue, curationPrompt, curationState, curationWorktreesDir, headOf, proposalBacklog, readCurationState, curationStatePath, setUpCurationWorktrees, settleCurationWorktrees } from './manager-pulse.js';
import { FAILURES_TO_ITEM, archiveDue, archiveName, archiveOnOk, finishDestination, openRestrictedItem, readArchiveState, recordArchiveFailure, statedProgrammes } from './archive-turn.js';
import { archiveProgramme } from './archive-programme.js';
import { AREAS_HOME, FALLBACK_AREAS, keyProposalsDir, pageAreaOf } from './area-proposals.js';
import { runDocsMerge } from './docs-merge.js';
import { releaseWorkArea } from './work-area.js';
import { countedGoals, documentParts, cutParts, DOCUMENTATION_TITLE, orderBrief, orderText, partBrief, partLeftWords, partOfOrder, programmeDirs, programmeDue, readTurnState, recordTurnFailure, turnName } from './programme-turn.js';
import { runLearningPass } from './desk-learning.js';
import { runSignalsPass } from './desk-signals.js';
import { runRadarPass } from './radar.js';
import { reconcileLessons } from './desk-lessons.js';
import { reconcileAreaLearning } from './learning-publication.js';
import { readProgrammePriority } from './programme-priority.js';
import { seenAreas, trippedAreas } from './review-verdict.js';
import { runsKind } from './session-kind.js';
import { CREDITS_RETRY_MS, patchBillingState, planWindows, readBillingApi, readBillingState } from './billing.js';
import { MERGE_HANDOFF_FILE, withoutSessionIdentity } from './session-role.js';
import { refreshCodexCapacity } from './codex-capacity.js';
import { makeAgyUsageReader } from './agy-capacity.js';
import { makeClaudeUsageReader } from './claude-capacity.js';
import { applyCutShort, applyRefusal, CAPACITY_POLL_MS, cutShortCount, normaliseCapacity, observeClaudeStream, readCapacity, writeCapacity } from './model-capacity.js';
import { chooseCandidate } from './model-choice.js';
import { claudeHostMissing, hostRefusedStream } from './claude-host.js';
import { readModels } from './model-config.js';
import { billingRoute, billingRouteNow, disabledReserve, gatewayLaunch, gatewayRefusal, heldReserve, RESERVE_RETRY_MS, unusableCredits } from './billing-route.js';
import { instructionsFor, readCanonRole, roleFileText, roleRecord, roleSourceOf, textDigest } from './roles.js';
import { keepAwake, onACPower } from './stay-awake.js';
import { attachRepoDepsAsync } from './shared-deps.js';
import { runTool } from './child-async.js';
import { rmTree } from './rm-tree.js';
import { CLEANUP_LOCK, CLEANUP_LOCK_FILE, createCleanup, launchCleanup, processIdentity, tidyRow } from './cleanup.js';
import { dockerNote } from './cleanup-run.js';
import { DAILY, FOR_SPACE, POLL_MS as DISK_POLL_MS, createDiskPressure, gb, runStep, statfsAvailable } from './disk-pressure.js';
import { SCRATCH_MARKER, SCRATCH_SCHEMA } from './tidy.js';
import {
  DEPS_KIND, DEPS_NAME, TIDY_KIND, HELPER_KIND, HELPER_NAME, INTAKE_KIND, INTAKE_PER_ROUND, NIGHTLY_KIND, NIGHTLY_NAME, QUOTA_SLEEP_MS, RESULT_GRACE_MS, TIMEOUT_EXIT,
  BUILD_ROLES, collectNote, goalCheckInPrompt, goalMendCheckInPrompt, goalMendPrompt, goalPrompt, managerCheckInPrompt, goalDeskPrompt, goalReviewPrompt, headlessArgs, helperDue, intakeNote, nightlyDue, quietPrompt,
  readSessionOutput, sessionResult, routedSettings, streamSummary, describeSettings, describeWatch, tsvHeader, tsvRow, userMessageLine,
} from './run-plan.js';

/** How often the runner asks GitHub whether a goal's pull requests have all landed (`settleLanded`). */
export const SETTLE_EVERY_MS = 5 * 60_000;

/** A competing allocation is temporary, even during simultaneous boot starts. */
const ADMISSION_RETRY_MS = 1000;

export const REPO_NAMES = ['memoro', 'memoro-cli'];

/** The billing provider a launch is billed under; a tool whose adapter declares none is refused, naming the tool. */
const providerOf = (launch) => requireCapability(launch.id, 'BILLING_PROVIDER');
/** The variables taken out of an unattended launch's environment: every provider API key, and the tool's own declared extras. */
const dropEnv = (launch) => [...PROVIDER_API_ENV_NAMES, ...(declared(launch.id, 'LAUNCH_DROP_ENV') ?? [])];
/**
 * The interruptions a session reader names (`readSessionOutput`, run-plan.js)
 * that are the provider's ending, not the session's: a session that produced
 * nothing and ended on one is cut short (`providerCutShort`).
 */
const PROVIDER_INTERRUPTIONS = new Set(['quota', 'offline', 'login', 'server', 'credits', 'key']);
/** The dependency name a provider's capacity refresh is injected under: `refreshClaude`, `refreshCodex`. */
const refreshDep = (provider) => `refresh${provider[0].toUpperCase()}${provider.slice(1)}`;

/**
 * The capacity readers, keyed by the mechanism an adapter declares
 * (`CAPACITY_READER`). Each makes the provider's refresh for one runner.
 */
const CAPACITY_READERS = Object.freeze({
  'claude-usage': (provider, env) => makeClaudeUsageReader({ provider, env }),
  'codex-rpc': (provider, env) => () => refreshCodexCapacity({ root: runnerDir(env), lockRoot: workRoot(env) }),
  'agy-usage': (provider, env) => makeAgyUsageReader({ provider, env }),
});

/**
 * Every provider's capacity reader for one environment, by provider: what the
 * runner's ticker calls (`refresh<Provider>`), and what `mc run --billing
 * --refresh` runs once. A provider whose adapter declares no reader has none.
 */
export function capacityReaders(env = process.env) {
  return Object.fromEntries(billingProviders().flatMap((provider) => {
    const reader = CAPACITY_READERS[adapterOfProvider(provider).CAPACITY_READER];
    return reader ? [[provider, reader(provider, env)]] : [];
  }));
}

/** The role each goal session kind runs with (`goalSession`). */
const GOAL_ROLES = Object.freeze({ build: BUILD_ROLES.goal, repair: DESK_ROLE, review: REVIEW_ROLE, mend: MEND_ROLE });

/*
 * Disk: no session starts unless the shared policy admits it
 * (disk-pressure.js: 20 GB available). Below 30 GB a cleanup for space starts
 * in a process of its own (cleanup.js), and no lane waits for it.
 * 2026-10-08 a session hit ENOSPC with 118 MiB free; until 2026-11-05 the
 * line was 5 GiB, and scratch went by age alone after two days. Scratch now
 * goes only by tidy's rule S, which needs proof that its session ended.
 */

/**
 * Below this host available-memory percentage, no
 * session starts. Above the dev servers' 15 (`DEFAULT_MIN_FREE_PERCENT`,
 * dev-servers.js), so a session does not start into a machine its gate's own dev
 * server would be refused on (2026-10-10: 30 % free, swap 2.4 of 3 GB, on
 * 8 GB). Sessions already running go on.
 */
export const MEMORY_MIN_FREE_PERCENT = 20;

/** `runner.log` moves to `runner.log.1` past this size; one generation is kept. */
export const RUNNER_LOG_MAX_BYTES = 32 * 2 ** 20;

/** How often an idle lane looks again while an UPDATE waits for the quiet moment. */
export const UPDATE_POLL_MS = 30 * 1000;
/**
 * How often a draining runner says what it still waits on. Measured
 * 2026-10-05: a drain said one line when it began and nothing more for 42
 * minutes, and a silent drain is one a person force-stops.
 */
export const DRAIN_TICK_MS = 10 * 60 * 1000;
/** How often a lane held back by the total cap looks for a free slot again. */
export const TOTAL_POLL_MS = 15 * 1000;
/** How often a session's heartbeat reads the wall clock (`streamSession`). */
export const SLEEP_TICK_MS = 30 * 1000;
/** A gap between two heartbeats longer than this means the runner did not run: the machine slept. Above `sh()`'s 120 s, so a synchronous wait is never taken for one. */
export const SLEEP_GAP_MS = 3 * 60 * 1000;

/**
 * The lane total as `lanes.json` says it now (`mc run lanes`). `deps.laneCount`
 * answers `{ lanes }`, or the number itself.
 */
/** The runner's own entry point, which the end-of-session sweep runs as a child process. */
const MC_CLI = fileURLToPath(new URL('../mc-cli.js', import.meta.url));

/**
 * `mc scratch sweep` for one session's scratch directory, awaited in a bounded
 * child process: no synchronous tree read or child wait on the runner's event
 * loop. Resolves to `{ removed, kept }`, or `{ error }` when it did not run or
 * did not answer; never rejects.
 */
export async function sweepSessionExports(scratch, { run = runTool, timeoutMs = 120_000 } = {}) {
  const ran = await run(process.execPath, [MC_CLI, 'scratch', 'sweep', '--json'], {
    env: { ...process.env, MC_SCRATCH: scratch }, timeoutMs,
  });
  if (ran.status !== 0) return { error: `sweep exited ${ran.status ?? ran.signal ?? 'without a status'}: ${String(ran.stderr || ran.error?.message || '').trim().split('\n')[0] || 'no detail'}` };
  try { return JSON.parse(ran.stdout); } catch { return { error: 'sweep printed no answer' }; }
}

export function laneTotal(deps = {}) {
  const read = deps.laneCount || (() => readLaneCount({ repos: REPO_NAMES.length }));
  const value = read();
  return typeof value === 'number' ? value : value?.lanes;
}

/** How long the cloud lanes start nothing after a session that did not start or never reached this server. */
const CLOUD_PAUSE_MS = 30 * 60_000;

/** The sessions that run in the cloud, beside the total and not of it: `{ lanes, kinds, address, environment }`, no lanes when it cannot start any (docs/technical/mc-cloud.md). */
export function cloudSetting(deps = {}) {
  const config = deps.cloud?.();
  return config?.ready ? config : { lanes: 0, kinds: [] };
}

/** Short shas of two lengths name one commit when one starts the other. */
function sameCommit(a, b) {
  const [x, y] = [String(a).trim(), String(b).trim()];
  return Boolean(x && y) && (x.startsWith(y) || y.startsWith(x));
}

export { dockerNote };

/* ------------------------------------------------------------ real deps */

function sh(cmd, args, { cwd, timeout = 120_000, env } = {}) {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', timeout, maxBuffer: 64 << 20, env: env ? { ...process.env, ...env } : undefined });
  return { ok: r.status === 0, status: r.status, stdout: r.stdout || '', stderr: r.stderr || '' };
}

/** `sh` for git — the same limits and answer, started through the one git seam (git.js). */
function shGit(args, { timeout = 120_000, env } = {}) {
  const r = runGit(undefined, args, { timeoutMs: timeout, maxBuffer: 64 << 20, ...(env ? { env: { ...process.env, ...env } } : {}) });
  return { ok: r.status === 0, status: r.status, stdout: r.stdout || '', stderr: r.stderr || '' };
}

/**
 * One session: the adapter's binary with the headless argument list, and
 * nothing killed on elapsed time (ruling 18).
 *
 * For claude (`prompt` given) stdin is a pipe. The prompt goes in as the
 * first stream-json user message; every `checkInMs` while the session runs,
 * `checkIn(elapsedMinutes, count)` is written as another, and the session
 * judges its own work. A message written mid-turn is folded into that turn;
 * one written after a `result` starts a new turn — so on a `result` line
 * stdin is ended, no check-in follows, and claude exits. Not while a
 * background task runs: claude reports its set in `background_tasks_changed`
 * events, and a turn that ended with one alive is a pause — claude starts the
 * next turn itself when the task finishes — so stdin stays open. Two kills:
 * the stall guard — `stallMs` without a byte on stdout, armed at spawn and
 * reset on every chunk, SIGTERMs the child and reports `stalled` — and, once
 * the `result` has been seen, the result grace: the process gets
 * `resultGraceMs` to exit and is then killed with the result standing
 * (`lingered`, status 0, not stalled). A session waiting on a background task
 * is silent for as long as the task runs, so when the stall guard fires with
 * one alive it writes `onQuiet(minutes, tasks)` instead of killing, once per
 * silence: a session that answers it has shown it is alive, and one that does
 * not is killed at the next `stallMs`. A machine that slept is not a silent
 * session: a heartbeat every `SLEEP_TICK_MS` reads the wall clock, and when the
 * guard fires with a gap over `SLEEP_GAP_MS` inside the silence (the stall
 * timer can be the first to wake, so it looks too), it calls `onSleep(minutes)`
 * and re-arms for a full `stallMs` instead of killing.
 *
 * Codex (no `prompt`) keeps its positional prompt with stdin closed, and gets
 * neither a check-in nor a stall guard: nothing kills it.
 *
 * `spawn` and not `spawnSync`: two lanes run in this one process, and a
 * synchronous wait would hold the event loop for the whole session — the
 * second lane would never get to start. The output is collected here instead
 * of by `maxBuffer`, and capped rather than allowed to eat the machine.
 *
 * `logPath`, when given, gets every stdout chunk appended as it arrives: a
 * session that dies with the machine leaves its stream — its session id, its
 * context, its last words — on disk, where a person can read it. The log
 * is a record, not the session: a write
 * that fails is dropped and the session goes on. The resolved object carries
 * the `signal` the process ended on, if it did.
 *
 * `unsetEnv` names variables taken out of `env` before the child sees it: a
 * session on the plan is started without `ANTHROPIC_API_KEY` and
 * `ANTHROPIC_AUTH_TOKEN` even when the runner's own environment has them, so
 * an ambient provider API key cannot change its billing.
 */
export function streamSession({ bin, args, cwd, env, unsetEnv = [], prompt = null, checkInMs = 0, stallMs = 0, resultGraceMs = RESULT_GRACE_MS, checkIn = null, onQuiet = null, onSleep = null, onSpawn = null, handoff = null, signalProcess = process.kill, logPath = null, spawn: spawnFn = spawn, maxRunMs = 0 }) {
  return new Promise((resolve) => {
    const piped = prompt != null;
    let childEnv = env;
    if (env && unsetEnv.length) {
      childEnv = { ...env };
      for (const name of unsetEnv) delete childEnv[name];
    }
    const launchFailure = (error) => ({
      status: 1, stdout: '', stderr: String(error.message), spawnError: String(error.message), timedOut: false, stalled: false,
    });
    let child;
    try {
      child = spawnFn(bin, args, { cwd, stdio: [piped ? 'pipe' : 'ignore', 'pipe', 'pipe'], env: childEnv, detached: Boolean(handoff) });
    } catch (error) {
      resolve(launchFailure(error));
      return;
    }
    // A record, not the session, so a throwing recorder must not end the run.
    if (child.pid && onSpawn) { try { onSpawn(child.pid); } catch { /* recorded elsewhere */ } }
    let logFd = null;
    if (logPath) {
      try { mkdirSync(dirname(logPath), { recursive: true }); logFd = openSync(logPath, 'a'); } catch { logFd = null; }
    }
    const logChunk = (chunk) => {
      if (logFd == null) return;
      try { writeSync(logFd, chunk); } catch { /* a record, not the session */ }
    };
    const closeLog = () => {
      if (logFd == null) return;
      try { closeSync(logFd); } catch { /* already closed */ }
      logFd = null;
    };
    const cap = 256 << 20;
    const collect = (stream, onChunk) => {
      const chunks = [];
      let size = 0;
      stream.on('data', (chunk) => {
        if (size < cap) { chunks.push(chunk); size += chunk.length; }
        onChunk?.(chunk);
      });
      return () => Buffer.concat(chunks).toString('utf8');
    };
    const started = Date.now();
    let settled = false;
    let failure = null;
    let stalled = false;
    let lingered = false;
    let handedOff = false;
    let handoffTimer = null;
    let resultSeen = false;
    let stallTimer = null;
    let graceTimer = null;
    let checkInTimer = null;
    let deadlineTimer = null;
    let deadlineKill = null;
    let count = 0;
    // The background tasks claude last reported, and whether this silence has
    // already been asked about them.
    let tasks = [];
    let asked = false;
    // The heartbeat: a gap between two of its ticks over `SLEEP_GAP_MS` is a
    // sleep inside the silence, counted in `slept` until the guard reads it.
    let lastBeat = Date.now();
    let slept = 0;
    let beatTimer = null;
    const beat = () => {
      const now = Date.now();
      const gap = now - lastBeat;
      lastBeat = now;
      if (gap > SLEEP_GAP_MS) slept += gap - SLEEP_TICK_MS;
    };
    const stop = () => { clearTimeout(stallTimer); clearTimeout(graceTimer); clearInterval(checkInTimer); clearInterval(beatTimer); clearInterval(handoffTimer); clearTimeout(deadlineTimer); clearTimeout(deadlineKill); };
    const send = (text) => {
      if (!piped || resultSeen || settled || !child.stdin?.writable) return;
      child.stdin.write(userMessageLine(text));
    };
    const armStall = () => {
      if (!stallMs || stalled || resultSeen || settled) return;
      clearTimeout(stallTimer);
      stallTimer = setTimeout(() => {
        if (settled) return;
        // The gap is read here, before anything is decided: at wake the stall
        // timer can fire before the heartbeat tick that would have seen it.
        beat();
        if (slept > 0) {
          const minutes = Math.round(slept / 60_000);
          slept = 0;
          try { onSleep?.(minutes); } catch { /* a log line, not the session */ }
          armStall();
          return;
        }
        if (tasks.length && onQuiet && !asked) {
          asked = true;
          send(onQuiet(Math.round(stallMs / 60_000), tasks));
          armStall();
          return;
        }
        stalled = true;
        stop();
        child.kill('SIGTERM');
      }, stallMs);
    };
    // Lines are scanned for a `result` only while stdin is still open; a
    // partial line waits for the rest of it.
    const decoder = new StringDecoder('utf8');
    let partial = '';
    const onResultLine = () => {
      resultSeen = true;
      clearInterval(checkInTimer);
      try { child.stdin.end(); } catch { /* already closed */ }
      // The session has answered: from here the process has `resultGraceMs`
      // to exit, whatever it writes meanwhile and whether or not a stall
      // guard is set. The stall timer is dropped — the grace replaces it.
      clearTimeout(stallTimer);
      graceTimer = setTimeout(() => {
        if (settled) return;
        lingered = true;
        stop();
        child.kill('SIGTERM');
      }, resultGraceMs);
    };
    // The whole line is searched: claude writes a `result` event's `type`
    // after its usage, some 2 000 characters in, so a look at the head of the
    // line never saw one (2026-09-25).
    const scan = (chunk) => {
      logChunk(chunk);
      asked = false;
      slept = 0;
      armStall();
      if (!piped || resultSeen) return;
      const text = partial + decoder.write(chunk);
      const lines = text.split('\n');
      partial = lines.pop();
      for (const line of lines) {
        const isResult = line.includes('"type":"result"');
        if (!isResult && !line.includes('"subtype":"background_tasks_changed"')) continue;
        let event = null;
        try { event = JSON.parse(line); } catch { continue; }
        if (event?.subtype === 'background_tasks_changed') tasks = Array.isArray(event.tasks) ? event.tasks : [];
        // A resumed session whose background shell died with the previous
        // process opens with a `task_notification` and a `result` of zero turns
        // (`origin.kind: task-notification`). It answers nothing, and taking it
        // for the end killed msr-core-finish-measure on 2026-10-17. A
        // task-notification result with turns is a real end.
        else if (event?.type === 'result' && !tasks.length && event.num_turns !== 0) { onResultLine(); return; }
      }
    };
    const stdout = collect(child.stdout, scan);
    const stderr = collect(child.stderr);
    const done = (value) => { if (!settled) { settled = true; stop(); resolve(value); } };
    if (piped) {
      // A check-in written to a child that has just exited is an EPIPE on
      // the stream, not a crash of the runner and both its lanes.
      child.stdin.on('error', () => {});
      send(prompt);
      if (checkInMs && checkIn) {
        checkInTimer = setInterval(() => {
          if (settled || resultSeen) return;
          count += 1;
          send(checkIn(Math.round((Date.now() - started) / 60_000), count));
        }, checkInMs);
      }
    }
    if (stallMs) beatTimer = setInterval(beat, SLEEP_TICK_MS);
    armStall();
    // Explicit bounded planner sessions only. Signal the child started above,
    // never a process discovered by name; wait for close before releasing it.
    if (Number.isSafeInteger(maxRunMs) && maxRunMs > 0) deadlineTimer = setTimeout(() => {
      if (settled) return;
      stalled = true;
      deadlineKill = setTimeout(() => { if (!settled) child.kill('SIGKILL'); }, 1000);
      child.kill('SIGTERM');
    }, maxRunMs);
    child.on('error', (error) => {
      failure = error;
      if (!child.pid) { closeLog(); done(launchFailure(error)); }
    });
    child.on('close', (status, signal) => {
      closeLog();
      done({
        status: handedOff ? 0 : stalled ? TIMEOUT_EXIT : (lingered ? 0 : (status ?? 1)),
        stdout: stdout(),
        stderr: stderr() || (failure ? String(failure.message) : ''),
        timedOut: stalled,
        stalled,
        lingered,
        handedOff,
        signal: signal ?? null,
      });
    });
    if (handoff) handoffTimer = setInterval(() => {
      if (settled || handedOff) return;
      let complete = false;
      try { complete = handoff(); } catch { return; }
      if (!complete) return;
      handedOff = true;
      stop();
      // The gateway and coding tool share this session's own process group.
      // Release after close so no late finalizer removes the next assignment.
      const end = (signal) => {
        try { signalProcess(-child.pid, signal); }
        catch { child.kill(signal); }
      };
      deadlineKill = setTimeout(() => { if (!settled) end('SIGKILL'); }, 1000);
      end('SIGTERM');
    }, 250);
  });
}

/**
 * A headless turn the runner starts beside its lanes (intake, signals,
 * learning) is a session too: it starts behind the whole test (session-priority.js).
 */
const turnBehind = (options) => headlessTurn({ ...options, onSpawn: lowerPriority });

export function realDeps(env = process.env) {
  return {
    env,
    platform: process.platform,
    lifecycleLock: (root, transition) => withLifecycleLock(root, transition),
    identity: process.platform === 'linux' ? (pid) => readLinuxIdentity(pid) : undefined,
    now: () => new Date(),
    sleep: (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }),
    git: (cwd, args, { env } = {}) => shGit(['-C', cwd, ...args], { env }),
    gh: (cwd, args) => sh('gh', args, { cwd }),
    // Why a `gh pr list` failed: a locked keychain or a bad token, two calls
    // of two seconds at most (github-backoff.js).
    diagnoseGithub: (error) => diagnoseGithub({
      run: (cmd, args) => sh(cmd, args, { timeout: DIAGNOSE_TIMEOUT_MS }), error, app: appOn(env),
    }),
    exists: existsSync,
    // The runner's lock (runner-lock.js): every write of the merger's queue takes it.
    lock: (root, fn, options) => realLock(root, fn, options),
    // The one liveness test the page, `mc run start` and the loop's own
    // refusal all use, so a runner.json that names a pid means the same thing
    // to every reader of it.
    alive: pidAlive,
    read: (path) => { try { return readFileSync(path, 'utf8'); } catch { return null; } },
    list: (path) => { try { return readdirSync(path); } catch { return []; } },
    // What a headless Claude launch needs from the host and does not have, or null (claude-host.js).
    claudeHost: () => claudeHostMissing({
      env,
      read: (path) => { try { return readFileSync(path, 'utf8'); } catch { return null; } },
      list: (path) => { try { return readdirSync(path); } catch { return []; } },
      real: (path) => { try { return realpathSync(path); } catch { return path; } },
    }),
    // Files only, for the one caller that must not mistake a directory for an
    // item: `~/mc/intake/decisions-archive/` is an archive, not an inbox entry.
    files: (path) => {
      try { return readdirSync(path, { withFileTypes: true }).filter((e) => e.isFile()).map((e) => e.name); } catch { return []; }
    },
    write: (path, text) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); },
    append: (path, text) => { mkdirSync(dirname(path), { recursive: true }); appendFileSync(path, text); },
    // A rename, never a copy: an inbox file to its archive, a finished goal
    // to `goals/.archive/`, a dead runner's lane file to `runner/log/`.
    move: (from, to) => {
      try { mkdirSync(dirname(to), { recursive: true }); renameSync(from, to); return true; } catch { return false; }
    },
    // The chore pass's reaper: dev processes nobody owns any more.
    reapDevServers: () => reapDevServers({ dryRun: false }),
    // The chore pass's Docker sweep (docker.js): dead leases, labelled leftovers, the idle stop.
    dockerSweep: () => sweepDocker({}),
    // The two files that say a runner is here and a session is in flight. Whole
    // or not at all: `mc status` reads them while they are being written.
    writeJson: (path, value) => writeJsonAtomic(path, value, { mode: 0o644 }),
    remove: (path) => { try { rmSync(path, { force: true }); } catch { /* already gone */ } },
    // A session's scratch directory (`~/mc/runner/scratch/`): made before the
    // session, with its ownership record (`.mc-scratch.json`) that tidy's rule
    // S reads. Nothing here removes one by age.
    mkdir: (path) => { mkdirSync(path, { recursive: true }); },
    sweepExports: (scratch) => sweepSessionExports(scratch),
    // The bytes an unprivileged writer can still use on the volume holding
    // `path` — or its nearest existing parent, since scratch may not exist
    // yet. Null when nothing can be read. A deps object without it has no disk
    // policy at all, which is how a test fixture stays off this machine's disk.
    freeBytes: (path) => statfsAvailable(path),
    // The disk monitor's timer: `fn` every `ms`, unref'd, and a stop.
    every: (ms, fn) => { const timer = setInterval(fn, ms); timer.unref?.(); return () => clearInterval(timer); },
    // The cleanup, daily or for space, in a process of its own (cleanup.js):
    // how one is started, ended and recognised. A deps object without it starts
    // none, which is how a test fixture removes nothing on this machine.
    cleanup: {
      launch: (spec) => launchCleanup(spec, { root: workRoot(env), env }),
      kill: (target, signal) => process.kill(target, signal),
      identity: processIdentity,
    },
    // Host available-memory percentage (Linux MemAvailable or the existing
    // Darwin sysctl); unknown telemetry remains fail-open in memoryRoom.
    freeMemoryPercent: () => freeMemoryPercent(),
    // Read-only files and directories go too (rm-tree.js): memoro's dependency cache is read-only.
    rmTree: (path) => rmTree(path),
    pid: process.pid,
    // `~/mc/runner/billing.json` and `billing-state.json` (billing.js): the
    // mode Martin set and the plan's windows the runner has seen. A dependency
    // so a test never reads or writes the machine's own.
    billing: {
      readState: () => readBillingState({ root: runnerDir(env) }),
      readApi: () => readBillingApi({ root: runnerDir(env) }),
      patchState: (patch) => patchBillingState(patch, { root: runnerDir(env) }),
    },
    cloud: () => readCloudConfig(),
    // The model catalog (`models.json`, model-config.js) and capacity snapshot are read at launch.
    catalog: () => readModels(env),
    capacity: { read: () => readCapacity({ root: runnerDir(env) }), write: (state) => writeCapacity(state, { root: runnerDir(env) }) },
    // One reader per provider, by the mechanism its adapter declares (`CAPACITY_READER`); a dependency named `refresh<Provider>` stands in for it.
    ...Object.fromEntries(Object.entries(capacityReaders(env)).map(([provider, reader]) => [refreshDep(provider), reader])),
    deskItems: { list: () => listDeskItems({ env }), read: id => readDeskItem(id, { env }) },
    horizon: slug => readHorizon(slug, { env }),
    // A file's modification time in milliseconds, for the curation prompt's backlog.
    modified: (path) => { try { return statSync(path).mtimeMs; } catch { return 0; } },
    attachDeps: (worktree) => attachRepoDepsAsync(worktree),
    role: readCanonRole,
    launch: resolveLaunch,
    // The two halves of `mc helper --intake`, so a round can be driven in a test with
    // no production behind it and no model in it. The drain itself is not a
    // dependency — it is handed `files`, `move` and `helperTurn` above, so a
    // test's filesystem is the one it archives into and the loop is measured
    // rather than replaced.
    collect: (options) => collectHelper({ env, ...options }),
    deskSignals: { session: turnBehind, judgeSession: turnBehind },
    radar: { session: turnBehind },
    deskLearning: { session: turnBehind },
    helperTurn: (options) => runHelperTurn({ env, ...options, deps: { session: turnBehind, ...(options.deps || {}) } }),
    // The full runs' pass — each due repository's whole suite started beside
    // the merge lane — with its narration in `~/.memoro/mc/nightly/nightly.log`.
    // A dependency so a test can drive the chore without a suite behind it.
    nightlyTick: (options) => loggedTick({ env, ...options }),
    sweepTick: (options) => sweepTick({ env, ...options }),
    // A step of the move of main to `production` (`move.js`): the scheduled
    // start, then its test, its repairs and its runs. No move starts or goes on
    // while a deploy ships, so the version tested is the one shipped.
    moveTick: (options) => loggedMove({
      env, ...options,
      busy: () => preparationState(readPreparation(workRoot(env))) === 'running' || Boolean(runningDeploy(env))
        || standingShips({ root: workRoot(env), historyRoot: mcHome(env) }),
      hold: () => productionHold({ env, root: workRoot(env), historyRoot: mcHome(env) }),
    }),
    // The check after a deploy (`deploy-check.js`): started detached for a
    // deployed row without a verdict. A dependency so a test drives the chore
    // without a process behind it and without writing under the real home.
    deployCheckTick: (options) => deployCheckTick({ env, ...options }),
    evaluationTick: (options) => evaluationTick({ env, ...options }),
    sourceAuthorEnabled: () => billingRouteNow('codex', { env }).billing === 'plan',
    sourceAuthorRun: runSourceAuthorWork,
    sourceAuthorHealth: after => readSourceHealth({ env, after }),
    // The red reaction's fallback (`take-back-run.js`): started for a red row
    // whose reaction is not done. A dependency for the same reason.
    takeBackTick: (options) => takeBackTick({ env, ...options }),
    // `mc deps <repo>`'s reading, saved where `mc deps` and the page read it.
    // A dependency so a test drives the chore without npm or a remote.
    readDeps: (options) => readDeps({ env, refresh: true, ...options }),
    // runner.log to runner.log.1 past the limit (logger.js).
    rotate: (path, maxBytes) => rotateIfLarge(path, maxBytes),
    // The one door work lands through: the merger's queue (ruling 30), the
    // same call `mc merge` makes, in process because the runner is mc.
    // Dependencies so a test drives them without a real merger, suite or remote.
    queueMerge: (options) => queueMerge({ env, ...options }),
    // A deploy-mend's retry (deploy-repair.js): the deploy itself, what stands on a move and what was deployed —
    // dependencies so a test drives the retry with no production, no gate and no checkout behind it.
    standingDeploy: () => readStanding({ root: workRoot(env) }).deploy,
    openMove: () => openMove(readMoves({ root: mcHome(env) })),
    deployRun: async (argv, options) => (await import('./commands/deploy.js')).run(argv, options),
    // The typed deploy that stands on a move (`deploy-standing.js`): it ends, waits or ships what the move tested.
    standingTick: async ({ repos, deployRun, say }) => {
      if (tagMode(env)) { await actTick({ env }); await releaseTick({ env, say }); }
      return standingStep({ env, root: workRoot(env), deployRun, repos, say });
    },
    deploys: () => readDeploys(env),
    startMerger: (options) => startMerger({ env, ...options }),
    onQueueNotice: (root, told) => onQueueNotice(root, told),
    // One call after `ms`, and a stop: when a job put back in the queue may be taken again.
    after: (ms, fn) => { const timer = setTimeout(fn, ms); timer.unref?.(); return () => clearTimeout(timer); },
    pendingMerges: (root) => { try { return parseQueue(readFileSync(mergesPath(root), 'utf8')); } catch { return []; } },
    // The session — `streamSession` below. The session's Bash tool gets a
    // ten-minute ceiling instead of claude's two-minute default. Measured
    // 2026-09-01..03: with two minutes, a session ran `npm test` in the
    // background and polled it in `sleep` loops of 120 s — 212 such calls,
    // 1.9 h of 12.5 h tool time — and 17 calls were killed on the timeout
    // itself. A suite run is one call now. The same ten minutes is why
    // `DEFAULT_STALL_MINUTES` is twenty.
    //
    // `options.env` is what the runner adds for this session — `MC_GOAL`,
    // `MC_ROLE` and the rest, so `mc goal log` and `mc merge` inside it know
    // which goal they are on, and `MC_SCRATCH`, a directory outside the
    // worktree for its probes. `options.unsetEnv` is taken out of the merged
    // environment by `streamSession`.
    // Behind the whole test (session-priority.js): nice 10 from the start, and
    // a `docker` on PATH that gives its containers a smaller share.
    session: (options) => {
      const merged = { ...withoutSessionIdentity(env), BASH_DEFAULT_TIMEOUT_MS: '600000', BASH_MAX_TIMEOUT_MS: '600000', ...(options.env || {}) };
      const shims = sessionShims(mcHome(env));
      if (shims) merged.PATH = `${shims}${delimiter}${merged.PATH || ''}`;
      return streamSession({
        ...options,
        env: merged,
        onSpawn: (pid) => { lowerPriority(pid); options.onSpawn?.(pid); },
      });
    },
    lowerBrowsers: () => lowerBrowserScopes(),
    // `mc run --update`: this runner's replacement, on the code that is on
    // disk now. Node read its whole module graph at process start, so the only
    // way to run new code is to be a new process — the same argument list,
    // detached so it outlives this one, and the same stdio, which for a runner
    // `mc run start` spawned is the append handle on runner.log. `extra` is
    // `MC_RUN_SUCCESSOR_OF`, which lets it start beside this one (`runLoop`).
    respawn: ({ env: extra = {} } = {}) => {
      const child = spawn(process.execPath, process.argv.slice(1), { detached: true, stdio: 'inherit', env: { ...env, ...extra } });
      child.unref();
      return child.pid ?? null;
    },
    log: (line) => process.stdout.write(`${line}\n`),
  };
}

/* --------------------------------------------------------------- runner */

export function createRunner({ merge = true, deps = realDeps() } = {}) {
  const root = workRoot(deps.env);
  // The goals under `~/mc/programs/`, read through the runner's own env and
  // file reads: the process's env is not the runner's in a test, and a suite
  // run by the merger inherits MC_WORK_ROOT from the runner, so the runner's
  // tests once queued the real programmes' work beside their fixture's and
  // one hung for hours waiting for a STOP it never wrote (2026-10-19).
  const goals = () => programsGoals({ home: programsHome(deps.env), list: deps.list, read: deps.read });
  const paths = {
    log: join(root, 'runner', 'log'),
    scratch: runnerScratchDir(deps.env),
    runs: join(root, 'runner', 'log', 'runs.tsv'),
    runnerLog: join(root, 'runner', 'log', 'runner.log'),
    stop: join(root, 'runner', 'STOP'),
    // `mc run --update` leaves this one. It is read where STOP is read — at a
    // round boundary — because it means the same kind of thing: finish what
    // you are in, then do as you are told. See run-control.js.
    update: join(root, 'runner', 'UPDATE'),
    // What is running, for anyone who asks. runner.json says a runner is
    // here and names the pid to test; `current-<repo>.json` exists only
    // while that lane's session is in flight — one file per lane, because two
    // sessions run side by side. runs.tsv gets its row when the session is over —
    // that is too late to answer "what is running now", which is why these
    // exist.
    runner: join(root, 'runner', 'runner.json'),
    // With more than one lane per repository (`mc lanes`), the first keeps
    // the file's old name and the rest number themselves, so the page —
    // which reads `current-*.json` by name — needs no new rule.
    currentFor: (repo, lane = 0) => join(root, 'runner', lane ? `current-${repo}-${lane}.json` : `current-${repo}.json`),
    currents: () => deps.list(join(root, 'runner')).filter((file) => /^current-.+\.json$/u.test(file)).map((file) => join(root, 'runner', file)),
    // The repositories GitHub could not be asked about, and when to ask
    // again (github-backoff.js). The page draws its RUNNER line from it.
    github: join(root, 'runner', GITHUB_STATE),
    // Present while the disk is too full for a session to start; the page draws
    // its line.
    disk: join(root, 'runner', RUNNER_DISK),
    // Present while too little memory is free for a session to start.
    memory: join(root, 'runner', RUNNER_MEMORY),
  };
  const writeJson = deps.writeJson || ((path, value) => deps.write(path, `${JSON.stringify(value, null, 2)}\n`));
  const remove = deps.remove || (() => {});
  const pid = deps.pid ?? process.pid;
  const repos = defaultRepos(deps.env);
  const stamp = () => deps.now().toISOString().replace(/\.\d{3}Z$/u, 'Z');
  const say = (text) => {
    const line = `${stamp()}  ${text}`;
    deps.append(paths.runnerLog, `${line}\n`);
    deps.log(line);
  };
  const gitOut = (cwd, args) => { const r = deps.git(cwd, args); return r.ok ? String(r.stdout ?? '').trimEnd() : null; };
  // The lock every write of the merger's queue takes (runner-lock.js), through
  // this runner's dependencies: the real one only where the dependencies are
  // (`deps.lock`), because a test's work root is not a directory.
  const lock = deps.lock || ((_root, fn) => fn());
  const alive = deps.alive || pidAlive;

  // The disk policy (disk-pressure.js), on this runner's doors. Its pressure
  // pass is, in order: finished goals archived, tidy's
  // file rules, Docker's images on a runtime that is already up. Only with a
  // reader: a deps object without `freeBytes` has no disk policy.
  const cleanup = deps.cleanup ? createCleanup({
    root, read: deps.read, write: writeJson, remove: (path) => remove(path), now: () => deps.now().getTime(), pid, alive,
    identity: deps.cleanup.identity, launch: deps.cleanup.launch, kill: deps.cleanup.kill, mkdir: deps.mkdir,
    lock: (fn) => lock(root, fn, { strict: true, name: CLEANUP_LOCK, file: CLEANUP_LOCK_FILE }), say,
    died: (claim) => disk?.died("the cleanup's process ended without a result", { trigger: claim.trigger || 'cleanup' }),
    rows: { read: () => deps.read(paths.runs), append: (row) => logRun(row) },
  }) : null;
  const disk = deps.freeBytes ? createDiskPressure({
    path: paths.scratch, stateDir: join(root, 'runner'), freeBytes: deps.freeBytes, read: deps.read, writeJson,
    now: deps.now, pid, alive, identity: deps.cleanup?.identity, lock: (fn) => lock(root, fn, { strict: true, name: 'disk-pressure' }), say,
    cleanup: cleanup ? {
      current: () => cleanup.current(),
      // Archiving finished goals writes their state, so it stays here, ahead of the process that removes.
      start: async ({ trigger, available }) => cleanup.start({
        kind: FOR_SPACE, trigger, before_bytes: available,
        prior: [await runStep('archive', async () => archiveGoalsDue({ convert: false }))],
      }),
    } : { current: () => null, start: () => ({ started: false, holder: null, error: 'no cleanup process here' }) },
  }) : null;

  // Sticky: a STOP read once is a STOP for the rest of this run, whether or
  // not the file is still there. 2026-10-07 a STOP written three seconds
  // after a handover was read by eleven lanes and the chore loop, which exited
  // without a word, and removed ten minutes later — before the one lane that
  // had passed its check read it. That runner then ran twenty minutes on one
  // lane with 31 pieces of work ready, looking busy. STOP ends the runner, not the
  // lanes that happened to look.
  let stopSeen = false;
  const stopRequested = () => stopSeen || (stopSeen = deps.exists(paths.stop));
  // The origin/main shas `noticeNewCode` has already spoken about, so a
  // checkout that cannot be handed over is said once, not every pass.
  const codeNoticed = new Set();
  // Held from the moment a handover begins: `handOver` removes UPDATE as its
  // first act, and a runner that has handed over takes nothing new for the
  // rest of its life (`runLoop`, ruling 28). Let go only when the handover
  // failed and this runner goes on.
  let updateHeld = false;
  const updateRequested = () => updateHeld || deps.exists(paths.update) || Boolean(replaced());
  const holdUpdate = (on) => { updateHeld = Boolean(on); };
  /**
   * The live runner runner.json names when it is not this one, or null: a
   * runner `mc run start` (or `--update` on a stopping runner) started to take
   * over from this one (run-control.js `takeOver`). It reads as an UPDATE
   * already handed over — this runner takes no new session, finishes the ones it
   * holds, and leaves runner.json alone — because that is what it is, done
   * from outside rather than by this runner itself.
   */
  let authorityLost = false;
  function replaced() {
    let named = null;
    try { named = JSON.parse(deps.read(paths.runner) ?? ''); } catch { /* Linux fails closed below. */ }
    if (deps.platform === 'linux' && marked?.generation) {
      authorityLost ||= Number(named?.pid) !== pid || named?.generation !== marked.generation;
      return authorityLost ? { pid: named?.pid ?? null, reason: 'owner generation lost' } : null;
    }
    const other = Number(named?.pid);
    if (!Number.isInteger(other) || other <= 0 || other === pid) return null;
    return alive(other) ? { pid: other } : null;
  }

  /**
   * The 5-hour Claude quota is one budget for everything this runner starts
   * on the plan. An intake turn refused on it sleeps here (`runIntakeDrain`),
   * and a second caller joins that same sleep: one sleep, not two, and no turn
   * spent to be told the same thing again. A goal session refused on it
   * refuses its provider instead (`refuseProvider`), so the next goal routes
   * past it.
   */
  let quotaSleep = null;
  /**
   * Sleep until one minute after the reset the refusal named, or thirty
   * minutes when it named none. A pause of days goes in slices, and between
   * two of them STOP and UPDATE end it — the runner is not deaf for a week.
   *
   * The slices are `UPDATE_POLL_MS` long, not thirty minutes: measured
   * 2026-10-07, every lane went to sleep at 18:30:58 and the UPDATE written
   * at 18:41 waited for the slice to end. An UPDATE already present ends the
   * pause before any sleep — a runner told to update has nothing to wait for
   * a quota for, and when it is quiet the handover is the next thing it does.
   *
   * A lost login is the same budget in another word: every lane's claude is
   * the same login, so every lane sleeps on it, and `why` is the line that
   * says so instead of the quota's.
   */
  async function quotaPause(until = null, why = null) {
    if (quotaSleep) { await quotaSleep; return; }
    const start = deps.now().getTime();
    const named = until instanceof Date && until.getTime() > start;
    const total = named ? until.getTime() + 60_000 - start : QUOTA_SLEEP_MS;
    say(why ? `${why} — every lane sleeping ${QUOTA_SLEEP_MS / 60000}m` : (named
      ? `quota seen — every lane sleeping until ${new Date(start + total).toISOString()} (the refusal's reset)`
      : `quota/rate limit seen — every lane sleeping ${QUOTA_SLEEP_MS / 60000}m`));
    quotaSleep = (async () => {
      let slept = 0;
      for (;;) {
        if (stopRequested() || updateRequested()) return;
        // The clock and the sum of the slices: the clock is right when the
        // machine slept through some of it, the sum ends a clock that stands.
        const remaining = Math.min(start + total - deps.now().getTime(), total - slept);
        if (remaining <= 0) return;
        const slice = Math.min(remaining, UPDATE_POLL_MS);
        await deps.sleep(slice);
        slept += slice;
      }
    })();
    try { await quotaSleep; } finally { quotaSleep = null; }
  }

  /**
   * The capacity snapshot (model-capacity.js) and what the runner does with it
   * (ruling 59). A deps without one reads as nothing observed: a claude plan may
   * be bootstrapped, codex is unavailable, and nothing is written.
   */
  const capacity = deps.capacity ?? { read: () => normaliseCapacity(null), write: () => {} };
  /** One observation or refusal written to the snapshot, and whether it was; a write that fails is said, and the session goes on. */
  function observeCapacity(change) {
    try {
      // The runner's own lock (runner-lock.js, on the work root), held only
      // for this synchronous read-patch-write.
      lock(root, () => capacity.write(change(capacity.read())), { name: 'capacity-observe' });
      return true;
    } catch (error) { say(`capacity not recorded (${error?.message || error})`); return false; }
  }
  /**
   * A provider refused a session: when the read says its plan did (a quota, or
   * a login a plan-refusing tool cannot get past), that provider is refused
   * until the reset the read named, or the quota sleep from now. Only that
   * provider is refused: the other is still a candidate, which is how a goal's
   * class runs on codex the launch after claude refused. The rule is
   * `refusePlanOnRead`'s, the one every unattended caller writes; the runner
   * records it through its own capacity observation.
   */
  function refuseProvider(read, launch, billing, model = null) {
    return refusePlanOnRead({ read, launch, model, billing, now: deps.now(), say, write: (provider, until, refusedModel, cause) => observeCapacity((state) => applyRefusal(state, provider, until, refusedModel, deps.now(), cause)) });
  }
  /**
   * The API server cannot be reached (`apiInterruption` kind `offline`): no new
   * model session of any kind starts until the hold lapses. Its length is
   * `offlineBackoffMs(n)` — a minute, doubling, at most fifteen — with `n` the
   * offline endings in a row. A session that ends any other way clears it and
   * resets `n` only when it started after the hold was set; an earlier-started
   * session does not clear it. A running session is untouched. It is held in
   * memory, so a restart starts without one. The tick writes nothing while it holds.
   */
  let offlineHold = null;
  const untilText = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/u, 'Z');
  function offlineHeld() {
    return Boolean(offlineHold) && deps.now().getTime() < offlineHold.until;
  }
  function noteOfflineEnding(name, kind, { startedAt } = {}) {
    if (kind !== 'offline') {
      if (!offlineHold) return;
      if (startedAt < offlineHold.since) {
        say(`${name}: started before the offline hold was set — its ending does not clear the hold`);
        return;
      }
      offlineHold = null;
      say(`${name}: the API answers again — the offline hold is cleared`);
      return;
    }
    const n = (offlineHold?.n ?? 0) + 1;
    const wait = offlineBackoffMs(n);
    const until = deps.now().getTime() + wait;
    offlineHold = { n, until, since: deps.now().getTime() };
    say(`${name}: the API server cannot be reached — no session starts until ${untilText(until)} (n=${n}, ${wait / 1000} s)`);
  }

  /**
   * The host refuses Claude's tools (claude-host.js; mc-run.md, "Launch
   * settings"): the claude provider is refused for the offline backoff
   * (`offlineBackoffMs(n)`, `n` the refusals in a row), so codex and agy keep
   * running and no Claude session is spent. `by` is what set it: `check`, the
   * settings read before a launch, which the next passing check clears; or
   * `session`, a session whose every tool call was refused, which lapses. Held
   * in memory; the refusal itself is in the capacity snapshot.
   */
  let hostHold = null;
  function refuseClaudeHost(missing, by) {
    const nowMs = deps.now().getTime();
    if (hostHold && nowMs < hostHold.until && (hostHold.by === by || by === 'check')) {
      if (by === 'check') hostHold.by = 'check';
      return;
    }
    const n = (hostHold?.n ?? 0) + 1;
    const until = nowMs + offlineBackoffMs(n);
    const iso = new Date(until).toISOString();
    // Cause `host`: a later quota or login refusal does not replace it, and a clean usage read leaves it to this check.
    observeCapacity((state) => applyRefusal(state, 'claude', iso, null, deps.now(), 'host'));
    if (!hostHold) say(`claude set aside — the host refuses its tools: ${missing}`);
    hostHold = { n, until, iso, by, missing };
  }
  /**
   * Before a launch is chosen: what a headless Claude launch relies on from the
   * host (`deps.claudeHost`, `claudeHostMissing`). A deps without one checks
   * nothing. Missing settings refuse claude; settings that pass clear a refusal
   * the check set, and only that one.
   */
  function checkClaudeHost() {
    if (!deps.claudeHost) return;
    let missing;
    try { missing = deps.claudeHost(); } catch (error) { missing = `the host settings could not be read (${error?.message || error})`; }
    if (missing) { refuseClaudeHost(missing, 'check'); return; }
    if (hostHold?.by !== 'check') return;
    const { iso } = hostHold;
    hostHold = null;
    observeCapacity((state) => (normaliseCapacity(state).providers.claude?.refusal_until === iso ? applyRefusal(state, 'claude', null, null, deps.now()) : state));
    say('claude usable again — the host allows its tools');
  }
  /**
   * Whether a finished session was refused by the host: a claude session that
   * wrote no LOG.md entry (`spoke`) and whose every tool result is a permission
   * refusal (`hostRefusedStream`). It writes the claude refusal; a claude
   * session that ended any other way ends a run of them.
   */
  function hostRefusedEnding(name, launch, result, { spoke = false } = {}) {
    if (providerOf(launch) !== 'claude') return false;
    if (spoke || !hostRefusedStream(result?.stdout)) {
      if (hostHold?.by === 'session' && deps.now().getTime() >= hostHold.until) hostHold = null;
      return false;
    }
    let missing = null;
    try { missing = deps.claudeHost?.() ?? null; } catch { missing = null; }
    refuseClaudeHost(missing ?? `every tool call of ${name} was refused`, missing ? 'check' : 'session');
    return true;
  }

  // A refusal belongs to the reserve alone. A usable subscription of the
  // same provider still participates in the next ordinary selection.
  const reserveHolds = new Map();
  const apiOff = provider => deps.billing?.readApi?.()?.[provider] === false;
  function waitForReserve(tool) {
    const provider = declared(tool, 'BILLING_PROVIDER');
    if (apiOff(provider)) return { reason: disabledReserve(provider), retry_at: null };
    const unusable = unusableCredits(provider, deps.billing?.readState?.(), deps.now());
    if (unusable) return { reason: unusable.reason, retry_at: unusable.until };
    const until = reserveHolds.get(provider);
    if (!until || until <= deps.now().getTime()) return null;
    const retry_at = new Date(until).toISOString();
    return { reason: heldReserve(provider, retry_at), retry_at };
  }
  function blockedReserve(provider) {
    if (!provider) return null;
    if (apiOff(provider)) return disabledReserve(provider);
    const unusable = unusableCredits(provider, deps.billing?.readState?.(), deps.now());
    if (unusable) return unusable.reason;
    const until = reserveHolds.get(provider);
    return until > deps.now().getTime() ? heldReserve(provider, new Date(until).toISOString()) : null;
  }
  function reserveDenied(refusal) {
    if (refusal.wait) return refusal.wait;
    if (!refusal.unavailable || apiOff(refusal.provider)) return disabledReserve(refusal.provider);
    const until = deps.now().getTime() + RESERVE_RETRY_MS;
    reserveHolds.set(refusal.provider, until);
    return heldReserve(refusal.provider, new Date(until).toISOString());
  }
  const reserveAdmission = { blocked: blockedReserve, denied: reserveDenied };
  function runnerSession(tool, options) {
    const wait = blockedReserve(tool.reserve);
    if (wait) return Promise.resolve({ status: 1, stdout: '', stderr: '', admissionWait: wait });
    return deps.session({ bin: tool.bin, args: tool.args, ...options });
  }
  function recordReserveWait(refusal, { name, kind, settings, result, t0 }) {
    const reason = reserveDenied(refusal);
    say(`${name}: ${reason}`);
    logRun({ ts: stamp(), name, kind, exit: result.status, seconds: Math.round((deps.now().getTime() - t0) / 1000),
      pr: '-', note: reason, model: settings.model, cls: '-', tool: settings.tool, effort: settings.effort, billing: 'credits' });
    return `skipped:no-capacity (${reason})`;
  }
  function noCapacity(name, why) {
    say(`${name}: ${why} — skip`);
    return `skipped:no-capacity (${why})`;
  }

  /**
   * The candidate a catalog list runs on now, from the local catalog and snapshot (`chooseCandidate`). No turn, no account read.
   * `passBy` holds `<tool>:<model>` keys (`modelKey`) the list's candidates are judged without: the models that declined a
   * goal's build. When it leaves the list no candidate, the answer is `{ ok: false, declined: true }`, not a wait.
   * `setAside` is a reader's walk (`readerWalk`): the `{ tool, model }` candidates it set aside, which the choice is made without.
   */
  function routeClass(cls, { avoid = null, catalog = null, passBy = [], setAside = [], cloud = false } = {}) {
    // Every launch is chosen here: the host's Claude settings are read before claude can be chosen.
    checkClaudeHost();
    try {
      const saved = deps.catalog();
      let given = catalog ?? saved;
      if (passBy.length) {
        const left = (given[cls] ?? []).filter((candidate) => !passBy.includes(modelKey(candidate)));
        if (!left.length && given[cls]?.length) return { ok: false, declined: true, class: cls, reason: `every ${cls} candidate declined the work — ${passBy.join(', ')}` };
        given = { ...given, [cls]: left };
      }
      // The cloud runs only the tools whose adapter can start a session there.
      if (cloud) given = { ...given, [cls]: (given[cls] ?? []).filter((candidate) => declared(candidate.tool, 'CLOUD_SESSION')) };
      const aside = new Set((setAside ?? []).map(modelKey));
      if (aside.size) given = { ...given, [cls]: (given[cls] ?? []).filter((candidate) => !aside.has(modelKey(candidate))) };
      const chosen = chooseCandidate({ cls, catalog: given, capacity: capacity.read(), now: deps.now(), avoid, priority: saved.providerPriority ?? 'auto', launchable: (tool) => Boolean(deps.launch(tool)?.ok), waitForReserve });
      // A class sent to the API reserve waits instead when that provider's API is off.
      const provider = declared(chosen?.candidate?.tool, 'BILLING_PROVIDER');
      if (chosen?.billing === 'credits' && provider && apiOff(provider)) {
        return { ok: false, transient: true, class: cls, reason: `${chosen.why}; ${disabledReserve(provider)}`, retry_at: null };
      }
      return chosen;
    } catch (error) {
      return { ok: false, transient: true, class: cls, reason: error?.message || String(error) };
    }
  }
  /** Independent, provider-local polling; never waits for chores or a lane. */
  function startCapacityTicker() {
    if (!deps.every || !billingProviders().some((provider) => deps[refreshDep(provider)])) return () => {};
    const inFlight = new Set();
    // A reader that answered `stop` (agy's first unparsed /usage) is not called again for the life of the runner.
    const stoppedReaders = new Set();
    const lastAttempt = new Map();
    let stopped = false;
    let stopTimer = null;
    // The windows a successful read did not validate, by window name and the fixed word that refused each.
    const notRead = (unread) => {
      const parts = Object.entries(unread || {}).filter(([, word]) => typeof word === 'string' && word).map(([name, word]) => `${name} (${word})`);
      return parts.length ? `; not read: ${parts.join(', ')}` : '';
    };
    const tick = () => {
      if (stopped || stopRequested()) { stop(); return; }
      // An UPDATE pauses reads only: a handover that fails gives the runner
      // back its ticker; a successful one stops it (`runLoop`'s `update`).
      if (updateRequested()) return;
      for (const provider of billingProviders()) {
        const refresh = deps[refreshDep(provider)];
        if (!refresh || inFlight.has(provider) || stoppedReaders.has(provider)) continue;
        const item = capacity.read().providers[provider];
        const attempts = [item.observed_at, item.failure?.at, lastAttempt.get(provider)].map((at) => typeof at === 'number' ? at : Date.parse(at || '')).filter(Number.isFinite);
        if (attempts.length && deps.now().getTime() - Math.max(...attempts) < CAPACITY_POLL_MS) continue;
        lastAttempt.set(provider, deps.now().getTime());
        inFlight.add(provider);
        Promise.resolve().then(refresh).then((got) => {
          if (got?.stop) { stoppedReaders.add(provider); say(`${provider} capacity not read: ${got.why} — the reader stops until the runner restarts; the last snapshot stands`); return; }
          say(got?.ok ? `${provider} capacity read — its subscription windows are noted${notRead(got.unread)}` : `${provider} capacity not read: ${got?.why || 'no answer'} — the last snapshot stands`);
          if (got?.lifted) say(`${provider} usable again — its usage read shows no spent window (the ${got.lifted.cause} refusal until ${got.lifted.until} is lifted)`);
          for (const { model, until } of got?.liftedModels ?? []) say(`${provider}:${model} usable again — its usage read shows no spent window (the quota refusal until ${until} is lifted)`);
        }).catch((error) => say(`${provider} capacity not read: ${error?.message || error} — the last snapshot stands`)).finally(() => inFlight.delete(provider));
      }
    };
    const stop = () => { if (stopped) return; stopped = true; stopTimer?.(); };
    stopTimer = deps.every(CAPACITY_POLL_MS, tick);
    tick();
    return stop;
  }

  /* --------------------------------------------------------------- sessions */

  const lastLine = (r) => String(r.stderr || '').trim().split('\n').at(-1) || String(r.stdout || '').trim() || 'no reason given';

  /** One row in runs.tsv, header written the first time. Sessions and the chores. */
  function logRun(row) {
    if (!deps.exists(paths.runs)) deps.write(paths.runs, `${tsvHeader()}\n`);
    deps.append(paths.runs, `${tsvRow(row)}\n`);
  }

  const dashes = { turns: '-', input: '-', output: '-', cacheRead: '-', cacheWrite: '-', session: '-' };

  /**
   * What `deps.session` is handed besides the argument list: the prompt for
   * stdin, the check-in interval with the text it writes, and the stall
   * guard. A codex session gets none of it — its prompt is its last
   * positional and nothing watches it — so its stdin stays closed.
   */
  function watchFor(launch, settings, { prompt, name, onCheckIn = null, checkInText = goalCheckInPrompt }) {
    if (requireCapability(launch.id, 'WATCH') === null) return {};
    return {
      prompt,
      checkInMs: settings.checkInMinutes * 60_000,
      stallMs: settings.stallMinutes * 60_000,
      checkIn: (minutes, count) => {
        say(`${name}: check-in ${count} at ${minutes} min`);
        onCheckIn?.(count, minutes);
        return checkInText({ minutes, count });
      },
      onQuiet: (minutes, tasks) => {
        say(`${name}: silent ${minutes} min with ${tasks.length} background task(s) running — asked, not killed`);
        return quietPrompt({ minutes, tasks });
      },
      onSleep: (minutes) => { say(`${name}: machine slept ${minutes} min — stall guard re-armed`); },
    };
  }

  /**
   * A session's three log files under one stem: the stream as it came
   * (`.jsonl` — already there when the session streamed into it, and then
   * left as it is), the result read from it alone (`.json`, the summed object
   * `scripts/measure-steps.py` reads — absent when there was none), and
   * stderr (`.json.err`, where it always was).
   */
  /**
   * The end-of-session step (scratch.js): this session's own ready exports, and
   * nothing else, once its end marker and finalized logs are written. A failure
   * is recorded here as cleanup; it does not change the session's exit, its goal
   * verdict or its provider classification, and its exports stay for tidy.
   */
  async function reclaimSessionExports(scratch, name) {
    if (!scratch) return;
    let answer;
    try { answer = await deps.sweepExports(scratch); } catch (error) { answer = { error: String(error?.message || error) }; }
    if (answer?.error) { say(`${name}: scratch cleanup not completed — ${answer.error}; its exports stay for the next tidy`); return; }
    for (const item of answer?.removed || []) say(`${name}: scratch export ${item.id} released — ${item.why}`);
    for (const item of answer?.kept || []) say(`${name}: scratch export ${item.id} kept — ${item.why}`);
  }

  function writeSessionLogs(stem, result) {
    if (!deps.exists(`${stem}.jsonl`)) deps.write(`${stem}.jsonl`, result.stdout);
    // A session `mc merge` ended has no result line; its turns and usage are
    // read from the stream instead (`streamSummary`, `subtype: 'killed'`).
    const summed = sessionResult(result.stdout) || streamSummary(result.stdout);
    if (summed) deps.write(`${stem}.json`, `${JSON.stringify(summed)}\n`);
    deps.write(`${stem}.json.err`, result.stderr);
  }

  /* ------------------------------------------------------------- archiving */

  /**
   * Which follow-ups are due, and the desk items that follow from it (follow-ups.js), with no model. A repository
   * GitHub could not be asked for in this pass (`prsFailed`) is not asked about merge commits either. A failure is
   * said and costs the pass nothing: the next round tries again.
   */
  function followUpsDue(prsFailed) {
    try {
      (deps.followUpRound || followUpRound)({
        env: deps.env || process.env, root, repos, git: deps.git, gh: deps.gh, githubHeld: prsFailed, now: deps.now,
        read: deps.read, exists: deps.exists, list: deps.list, lock, writeState: writeJson, say,
      });
    } catch (error) { say(`follow-ups: not worked out — ${error?.message || error}`); }
  }

  /**
   * Every finished goal is archived at the pass, a dropped one by
   * `finalizeDroppedGoal` and a done one by `archiveGoal`, both through the
   * archive safety checks (`mc goal archive` archives one): the worktrees and
   * the branch go through git, the directory moves to `goals/.archive/`, a row
   * goes to `goals/goal_log.md`. A goal a live session owns is left for the
   * next pass, with no log entry: the session's end resolves it. Any other
   * refusal stays with the goal and is written into its LOG.md once, as a
   * runner entry, not at every pass. One archiver works at a time
   * (`archiveAlone`): a goal another process is archiving, or has archived since
   * this pass listed it, is passed over in silence. The disk-pressure step passes
   * `convert: false` and so skips `convertAfter()`.
   */
  function archiveGoalsDue({ convert = true } = {}) {
    if (convert) convertAfter();
    const all = goals();
    const now = deps.now();
    const answer = { ok: true, removed: 0, kept: [], errors: [] };
    const owned = (candidate) => stepsHeld().some((held) => held.name === goalName(candidate));
    for (const goal of all) {
      if (goal.problems.length || !FINISHED.includes(goal.stage)) continue;
      if (!goalArchiveDue({ goal }).due) continue;
      if (owned(goal)) continue;
      const archive = {
        home: programsHome(deps.env), git: deps.git, gh: deps.gh, known: () => repos.map((repo) => repo.path),
        move: (from, to) => { if (!deps.move(from, to)) throw new Error('the move failed'); },
        appendText: (path, text) => deps.append(path, text), read: deps.read, list: deps.list, write: deps.write, now,
      };
      const result = archiveAlone(goal, { root, lock, exists: deps.exists, waitMs: 0 }, () => (goal.stage === 'dropped' ? finalizeDroppedGoal(goal, {
        ...archive, allGoals: () => goalReferences({ home: programsHome(deps.env), list: deps.list, read: deps.read }),
        active: owned, root, lock,
        readQueue: deps.read,
        writeQueue: (path, entries) => writeJson(path, entries),
      }) : archiveGoal(goal, { ...archive, active: owned })));
      if (result.gone || result.busy) continue;
      if (result.refused) { refuseGoalOnce(goal, result.refused); answer.kept.push({ path: goal.dir, why: `not archived — ${result.refused}` }); continue; }
      answer.removed += 1;
      say(`${goalName(goal)}: ${goal.stage} — archived to ${result.to}`);
      for (const move of result.renumbered) say(`${goalName(move.goal)}: phase ${move.from} → ${move.to}`);
    }
    return answer;
  }

  /** `archiveGoal`'s refusal of a finished goal, written into its LOG.md unless the log already says the same last. */
  function refuseGoalOnce(goal, why) {
    const comment = `not archived — ${why}`;
    if (goal.log.findLast((entry) => entry.tool === 'runner' && entry.comment?.startsWith('not archived'))?.comment === comment) return;
    const entry = { at: logStamp(deps.now()), tool: 'runner', model: null, stage: goal.stage, status: goal.status, done: null, comment, next: null };
    appendEntry({ dir: goal.dir, entry, read: deps.read, write: deps.write });
    say(`${goalName(goal)}: ${comment}`);
  }

  /**
   * The day's collect, run at the top of a round. Returns 'ran', 'failed' or
   * null when it was not due.
   *
   * It is not a goal session: it opens no worktree, touches no
   * branch, calls no model, and its rows in runs.tsv carry `helper` in both the
   * name and the kind column. `helperDue` is the whole gate, and those rows are
   * the whole state — one per repository, written whether the collect succeeded
   * or failed, which is how a failed collect stays unretried for the rest of the
   * day.
   *
   * Reading the digest is no longer part of this. The digest lands in the inbox
   * like anything else somebody put there, and `runIntakeDrain` takes it in its
   * turn — which is what lets a round drain without collecting, and collect
   * without the day's reading being the only reading there is.
   */
  async function runHelperDay() {
    if (offlineHeld()) return null;
    const due = helperDue({ tsv: deps.read(paths.runs) || '', now: deps.now() });
    if (!due.due) return null;
    const t0 = deps.now().getTime();
    const took = () => Math.round((deps.now().getTime() - t0) / 1000);
    say('helper: the day\'s digest');

    // One digest per repository. memoro's production is the deployed service;
    // memoro-cli's is this machine, and until 2026-08-30 nothing read the
    // second — every failure in mc itself was found by a person noticing it.
    //
    // A repository that fails does not take the other down with it. The whole
    // reason the collect step reports per section instead of failing as a
    // unit is that these sources do not share a failure domain, and two
    // repositories share one even less.
    let outcome = null;
    for (const repo of HELPER_REPOS) {
      let digest = null;
      try {
        digest = await deps.collect({ now: deps.now(), repo });
      } catch (error) {
        say(`helper: ${repo}: the collect step failed — ${error?.message || error}. Not retried today.`);
        outcome = 'failed';
      }
      if (digest) {
        say(`helper: ${digest.path} — ${describeDigest(digest.data)}`);
        for (const note of digest.data.notes || []) say(`helper: ${repo}: ${note}`);
        for (const [section, source] of unreadableSections(digest.data)) say(`helper: ${repo}: ${section} not read — ${source.error}`);
        if (outcome !== 'failed') outcome = 'ran';
      }
      logRun({
        ts: stamp(), name: HELPER_NAME, kind: HELPER_KIND, exit: digest ? 0 : 1, seconds: took(), pr: '-',
        ...dashes, note: collectNote({ repo, digest }),
      });
    }
    return outcome;
  }

  /**
   * The daily cleanup, once a day by its own runs.tsv row, started as a process
   * of its own (cleanup.js), which writes that row; the runner goes on. One
   * going — any kind — starts none. Low disk is the pass for space's (`disk`).
   * Returns 'started', 'failed' when it could not be started, or null.
   */
  async function runTidyDaily() {
    if (!cleanup || cleanup.check()) return null;
    if (!nightlyDue({ tsv: deps.read(paths.runs) || '', now: deps.now(), kind: TIDY_KIND }).due) return null;
    const answer = cleanup.start({ kind: DAILY, before_bytes: disk?.measure().available ?? null });
    if (answer.started) {
      say(`tidy (daily): started beside the work, pid ${answer.holder.pid}`);
      return 'started';
    }
    if (answer.holder) return null;
    logRun(tidyRow({ ts: stamp(), seconds: 0, failed: true }));
    say(`tidy (daily): failed — ${answer.error}; next try tomorrow`);
    return 'failed';
  }

  /**
   * The deps of every repository mc knows, read once a day: `mc deps <repo>`
   * with no reuse, saved where `mc deps` and the page find it. Returns 'ran',
   * 'failed' (a repository could not be read; the others were) or null when
   * it was not due.
   *
   * Shaped like `runNightly` below: `nightlyDue` with its own kind is the
   * whole gate and the row is the whole state, written however it went, so a
   * repository that cannot be read is not retried until tomorrow. About a
   * minute a repository, most of it `npm view`.
   */
  async function runDepsDaily() {
    const due = nightlyDue({ tsv: deps.read(paths.runs) || '', now: deps.now(), kind: DEPS_KIND });
    if (!due.due || !deps.readDeps) return null;
    const t0 = deps.now().getTime();
    const took = () => Math.round((deps.now().getTime() - t0) / 1000);
    say(`deps: reading every repository${due.why ? ` — ${due.why}` : ''}`);
    const read = [];
    const failed = [];
    for (const repo of repos) {
      if (stopRequested() || updateRequested()) break;
      try {
        const { reading } = await deps.readDeps({ repoPath: repo.path, repo: repo.name });
        const counts = reading.audit?.counts || {};
        say(`deps: ${repo.name} at ${String(reading.sha).slice(0, 7)} — ${counts.critical || 0} critical, ${counts.high || 0} high`);
        read.push(repo.name);
      } catch (error) {
        say(`deps: ${repo.name} not read — ${error?.message || error}`);
        failed.push(repo.name);
      }
    }
    logRun({
      ts: stamp(), name: DEPS_NAME, kind: DEPS_KIND, exit: failed.length ? 1 : 0, seconds: took(), pr: '-',
      ...dashes,
      note: `${failed.length ? `failed,${failed.join('+')}` : `success,${read.length}-read`}`
        + `${read.length + failed.length < repos.length ? ',stopped' : ''}`,
    });
    return failed.length ? 'failed' : 'ran';
  }

  /**
   * The full runs follow main: every chore pass, each repository's whole suite on
   * its main when main moved since its last measured full run — memoro's aside,
   * whose whole test is the move's (`runMove`) — beside the
   * sessions and the merge rounds (Martin, 2026-11-15). Returns 'ran' when a run was started,
   * 'stopped', 'failed', or null when none was due.
   *
   * Not awaited. A full run takes minutes and the chore pass must not wait
   * behind it, so a pass only starts the runs that are due (`fullRunTick`) and
   * keeps them in `fullRuns`, which is what makes it one run at a time per
   * repository across passes. A row goes in runs.tsv only for a pass that
   * started one, as the record of what the pass did; nothing reads it to decide
   * the next pass (`fullRunDue` decides, per repository). `mc run stop` and UPDATE
   * are asked before each start, and the chore loop ends the runs in flight
   * (`settleFullRuns`) on STOP. UPDATE does not end a run this runner is
   * measuring: the chore loop waits for it as it waits for the sessions it holds
   * (`fullRunsMeasuring`), and only a run that waits for another or follows it is
   * dropped, by the handover signal (`fireHandover`).
   *
   * It is a meter. It commits nothing, pushes nothing, writes nothing inside a
   * repository, and takes no lock a merge round waits for.
   */
  const fullRuns = new Map();
  const sweeps = new Map();
  // Two signals (mc-tests/full-run-survives-handover, D6). The stop signal
  // reaches a measuring round and is fired by STOP alone; the handover signal
  // reaches the runs that only wait for another run or follow it, and is fired
  // by the handover and by STOP.
  const fullRunsAbort = new AbortController();
  const handoverAbort = new AbortController();
  async function runSweep() {
    if (!deps.sweepTick || stopRequested() || updateRequested()) return;
    try {
      const tick = await deps.sweepTick({
        running: sweeps, signal: fullRunsAbort.signal, handover: handoverAbort.signal,
        shouldStop: () => stopRequested() || updateRequested(), say,
      });
      tick?.done?.catch(error => say(`sweep: ${error.message}`));
    } catch (error) { say(`sweep: pass failed — ${error.message}; trying again at the next pass`); }
  }

  // The move of memoro's main to `production`: the runner starts the scheduled
  // one and takes the open one's next step, so it goes on with no terminal
  // (`move.js`). Its test is held with the other full runs, so STOP ends it and
  // UPDATE finishes it.
  function runMove() {
    if (!deps.moveTick || stopRequested() || updateRequested()) return null;
    try {
      return deps.moveTick({
        repo: repoOf(MOVE_REPO), running: fullRuns, signal: fullRunsAbort.signal, handover: handoverAbort.signal,
        shouldStop: () => stopRequested() || updateRequested(), say,
      });
    } catch (error) {
      say(`move: the pass failed — ${error?.message || error}; asked again at the next pass`);
      return null;
    }
  }

  // The deploy a person typed goes on here when nothing was green to ship, so a
  // closed terminal does not end it. One step at a time: its preparation is long.
  let standing = null;
  function runStanding() {
    if (!deps.standingTick || stopRequested() || updateRequested()) return null;
    standing ??= Promise.resolve()
      .then(() => deps.standingTick({ repos, deployRun: deps.deployRun, say: (message) => say(`deploy: ${message}`) }))
      .catch((error) => say(`deploy: the standing deploy was not continued — ${error?.message || error}`))
      .finally(() => { standing = null; });
    return standing;
  }

  /**
   * The runner's own care for its sessions, on a short timer: their browsers'
   * scopes get the lower weight.
   */
  async function sessionCare() {
    try {
      for (const name of await deps.lowerBrowsers?.() || []) say(`sessions: ${name} at a lower CPU weight`);
    } catch (error) { say(`sessions: care pass failed — ${error?.message || error}`); }
  }

  async function runNightly() {
    if (stopRequested() || updateRequested()) return null;
    // No once-a-day gate (Martin, 2026-11-15): every pass asks `fullRunDue` of
    // every repository, and only one whose main moved, or whose last run the
    // runner cut short, is started. memoro is not followed: its test is a move.
    const t0 = deps.now().getTime();
    const took = () => Math.round((deps.now().getTime() - t0) / 1000);
    let outcome = null;
    let note = '';
    try {
      const tick = await deps.nightlyTick({
        say: (message) => say(`full run: ${message}`),
        shouldStop: () => stopRequested() || updateRequested(),
        running: fullRuns,
        signal: fullRunsAbort.signal,
        handover: handoverAbort.signal,
        moveRepo: MOVE_REPO,
      });
      const started = tick?.started || [];
      if (started.length) {
        outcome = 'ran';
        note = `started,${started.map((one) => one.repo).join('+')}${tick?.running?.length ? `,running-${tick.running.join('+')}` : ''}`;
      }
      if (tick?.stopped) outcome = 'stopped';
      // A run writes its own failure; this is only what would otherwise go unseen.
      tick?.done?.catch?.((error) => say(`full run: a run failed outside its round — ${error?.message || error}`));
    } catch (error) {
      const reason = error?.message || String(error);
      say(`full run: the pass failed — ${reason}. Asked again on the next chore pass.`);
      note = `tick-failed,${reason}`;
      outcome = 'failed';
    }
    if (outcome) {
      logRun({
        ts: stamp(), name: NIGHTLY_NAME, kind: NIGHTLY_KIND, exit: outcome === 'failed' ? 1 : 0, seconds: took(), pr: '-',
        ...dashes, note,
      });
    }
    return outcome;
  }

  /**
   * The check after a deploy (`deploy-check.js`, docs/technical/mc-deploy.md,
   * *The check after a deploy*): one pass of the chore that starts it, detached,
   * for the oldest deployed row that has none, and settles what it left. It
   * starts nothing while a deploy runs, STOP or UPDATE is asked, or a check is
   * alive. A failure here is said and never stops the pass.
   */
  async function runDeployCheck() {
    if (!deps.deployCheckTick || stopRequested() || updateRequested()) return null;
    try {
      const tick = await deps.deployCheckTick({
        now: () => deps.now().getTime(),
        alive: deps.alive || pidAlive,
        stopRequested,
        updateRequested,
        say: (message) => say(message),
      });
      for (const note of tick?.notes || []) say(`deploy check: ${note}`);
      return tick;
    } catch (error) {
      say(`deploy check: the pass failed — ${error?.message || error}. Asked again on the next chore pass.`);
      return null;
    }
  }

  /**
   * The red reaction's fallback (`take-back-run.js`, docs/technical/mc-deploy.md,
   * *The take-back*): the first step of the chore pass. A reaction is started,
   * detached, for each red row whose ledger entry is not done and has no live
   * reaction; the check process normally started it already. A failure here is
   * said and never stops the pass.
   */
  function runTakeBackFallback() {
    if (!deps.takeBackTick || stopRequested() || updateRequested()) return null;
    try {
      const tick = deps.takeBackTick({
        alive: deps.alive || pidAlive, stopRequested, updateRequested, say: (message) => say(message), now: () => deps.now(),
      });
      for (const note of tick?.notes || []) say(`take back: ${note}`);
      return tick;
    } catch (error) {
      say(`take back: the pass failed — ${error?.message || error}. Asked again on the next chore pass.`);
      return null;
    }
  }

  /**
   * The full runs in flight, ended: aborted through their round's signal and
   * waited for, so the suites they started are gone before the runner is.
   * A run cut short this way is written `stopped at gone` and is due again at
   * once for the runner that comes next (`fullRunDue`).
   */
  async function settleFullRuns() {
    if (!fullRuns.size && !sweeps.size) return;
    if (fullRuns.size) say(`full run: ending ${fullRuns.size} run${fullRuns.size === 1 ? '' : 's'} in flight before the runner leaves`);
    if (sweeps.size) say(`sweep: ending ${sweeps.size} in flight before the runner leaves`);
    handoverAbort.abort(new Error('the runner is leaving'));
    fullRunsAbort.abort(new Error('the runner is leaving'));
    await Promise.allSettled([...fullRuns.values(), ...sweeps.values()]);
  }

  /**
   * The handover has started: a run that only waits for another or follows it
   * is dropped at once, writing nothing; a run this runner measures goes on and
   * is finished by this runner (`fullRunsMeasuring`).
   */
  function fireHandover() {
    handoverAbort.abort(new Error('the runner has handed over'));
  }

  /**
   * The full runs this runner is measuring — the ones it holds as it holds a
   * session: repository, commit and since when, as the run's claim says.
   */
  function fullRunsMeasuring() {
    return [...fullRuns.values(), ...sweeps.values()].filter((run) => run.measuring)
      .map((run) => ({ repo: run.repo, sha: run.sha || null, since: run.since || null, ...(run.kind ? { kind: run.kind } : {}) }));
  }

  /**
   * The inbox, drained of app suggestions: the oldest `suggestion-*` files in
   * `~/mc/intake/` up to `INTAKE_PER_ROUND`, each catalogued by jev and
   * archived under `~/mc/runner/log/intake/<date>/`. No model turn: any other
   * file waits for the desk (Martin, 2026-11-21: intake turns were waste).
   *
   * There is no day gate here and there is not meant to be — the question is
   * *is there a file?*, and a round asks it every time. Thirteen files is
   * therefore five rounds rather than thirteen days, and a round with an empty
   * inbox costs a directory listing.
   *
   * The row is `kind: intake` with the **file** in the name column: a reader of
   * runs.tsv who cannot tell thirteen turns apart has no record at all, and the
   * name column is the column for naming the thing a row is about. `intakeNote`
   * carries the outcome.
   */
  async function runIntakeDrain() {
    if (offlineHeld()) return;
    const out = await drainIntake({
      env: deps.env,
      now: deps.now,
      limit: INTAKE_PER_ROUND,
      suggestionsOnly: true,
      deps: {
        files: deps.files,
        move: deps.move,
        turn: deps.helperTurn,
        catalog: deps.catalogSuggestion,
        stop: stopRequested,
        onTurn: async ({ file, turn, archived, seconds }) => {
          logRun({
            ts: stamp(), name: file, kind: INTAKE_KIND, exit: turn.status ?? 1, seconds, pr: '-',
            turns: turn.turns ?? '-', input: turn.input ?? '-', output: turn.output ?? '-',
            cacheRead: turn.cacheRead ?? '-', cacheWrite: turn.cacheWrite ?? '-', session: turn.session ?? '-',
            note: intakeNote(turn),
          });
          for (const note of turn.groundNotes || []) say(`intake: ${note}`);
          say(turn.ok
            ? `intake: ${file} — ${describeTurn(turn)} (${seconds}s)`
            : `intake: ${file} — the turn did not finish: ${turn.reason || turn.note} (${seconds}s)`);
          // The one way the drain fails to terminate, so it is said out loud
          // rather than inferred from the same file appearing every round.
          if (!archived) say(`intake: ${file} could not be moved out of the inbox — the next round will take it again`);
          if (turn.quota && turn.quotaScope !== 'model') await quotaPause(turn.quotaReset);
        },
      },
    });
    if (out.left) say(`intake: ${out.left} file(s) still waiting`);
    return out;
  }

  async function runSignals() {
    if (!deps.deskSignals || offlineHeld() || stopRequested() || updateRequested()) return;
    try {
      const out = await runSignalsPass({ env: deps.env, now: deps.now, deps: {
        ...deps.deskSignals, route: routeClass, catalog: deps.catalog(), logRun, say, reserveAdmission,
        stopped: () => offlineHeld() || stopRequested() || updateRequested(),
        budget: options => deskBudget({ ...options, read: deps.read }),
        stderr: { write: text => say(String(text).trimEnd()) },
      } });
      if (out.started) say(`signals: pass ${out.ok ? 'completed' : 'failed'} (${out.pass.account})`);
      else if (out.reason) say(`signals: waiting — ${out.reason}`);
      if (out.quota && out.quotaScope !== 'model') await quotaPause(out.quotaReset);
    } catch (error) { say(`signals: waiting — ${error?.message || error}`); }
  }

  /** The radar, when its week's run is due: a signals pass of its own kind, under the same lock and ceiling. */
  async function runRadar() {
    if (!deps.radar || offlineHeld() || stopRequested() || updateRequested()) return;
    try {
      const out = await runRadarPass({ env: deps.env, now: deps.now, deps: {
        ...deps.radar, catalog: deps.catalog(), logRun, say, reserveAdmission,
        stopped: () => offlineHeld() || stopRequested() || updateRequested(),
        budget: options => deskBudget({ ...options, read: deps.read }),
        stderr: { write: text => say(String(text).trimEnd()) },
      } });
      if (out.started) say(`radar: run ${out.ok ? 'completed' : 'failed'} (${out.run.read} of ${out.run.total} read)`);
      else if (out.reason) say(`radar: waiting — ${out.reason}`);
      if (out.quota && out.quotaScope !== 'model') await quotaPause(out.quotaReset);
    } catch (error) { say(`radar: waiting — ${error?.message || error}`); }
  }

  /**
   * Lessons carried by a goal that is now done are `landed`, by one dropped `open` again: the runner
   * is the only writer of either (`desk-lessons.js`). Then the learning pass, when a trigger holds.
   */
  async function runLearning() {
    try {
      const changed = reconcileLessons({ env: deps.env, now: deps.now(), goals: goalReferences({ home: programsHome(deps.env), list: deps.list, read: deps.read }) });
      for (const lesson of changed) say(`lessons: ${lesson.name} is now ${lesson.state}${lesson.pr ? ` (${lesson.pr})` : ''}`);
    } catch (error) { say(`lessons: reconcile failed — ${error?.message || error}`); }
    if (offlineHeld() || stopRequested() || updateRequested()) return;
    try {
      reconcileAreaLearning({ env: deps.env, now: deps.now(), repos, gh: deps.gh, queue: deps.deskLearning?.queue, say });
      const out = await runLearningPass({ env: deps.env, now: deps.now, deps: {
        ...(deps.deskLearning || {}), repos, route: routeClass, catalog: deps.catalog(), logRun, say, reserveAdmission,
        stderr: { write: (text) => say(String(text).replace(/\n$/u, '')) },
        budget: options => deskBudget({ ...options, read: deps.read }),
      } });
      if (out.started) {
        say(`learning: pass ran (${out.reason}); exit ${out.ok ? 0 : 'non-zero'}`);
        for (const line of out.account) say(line);
      }
      else if (out.reason) say(`learning: waiting — ${out.reason}`);
      if (out.quota && out.quotaScope !== 'model') await quotaPause(out.quotaReset);
    } catch (error) { say(`learning: waiting — ${error?.message || error}`); }
  }

  /**
   * The machine's cap: at most `mc run lanes` sessions in flight anywhere, over
   * every repository and kind at once. The total is read from `lanes.json`
   * each time a slot is taken, so a new one applies to the next start without
   * a restart.
   *
   * The lane loops are that many already (`runLoop`'s `reconcile`), so in one
   * runner the count only matters in the overlap of a handover, when another
   * live runner is still finishing what it held. It is a count in two parts.
   * This process's own sessions are claims, held in `running`: a count of
   * `current-*.json` files would be the wrong instrument for them, because the
   * file is written after the session begins, so two lanes reading it in one
   * tick both see a free slot and both start. Another live runner's sessions
   * are counted by their lane files (`stepsHeld`), because after a handover
   * that runner takes no new work and its count only falls — a predecessor
   * finishing its last session while the successor starts is how two runners
   * held up to twice the cap (ruling 28).
   *
   * Taken at the last moment before the session rather than at the pick: most
   * readings between the two end in a refusal that spends no session at all.
   *
   * Admission to a free slot is FIFO. The durable waiting list also lets the
   * operator inspect held lanes.
   */
  let running = 0;
  let runningCloud = 0;
  // The cloud or the way back from it failed: no other goal is tried on it for a while.
  let cloudPauseUntil = 0;
  let seen = { held: 0, cap: null };
  /** The total as `lanes.json` says it now: an integer above 0. */
  function capNow() {
    const lanes = laneTotal(deps);
    return Number.isInteger(lanes) && lanes > 0 ? lanes : DEFAULT_LANES;
  }
  /**
   * Take a slot, or don't — in one tick, with no await between the test and the
   * take. `stepsHeld` reads its files synchronously, so that holds here too.
   */
  const waitingPath = join(root, 'runner', 'waiting.json');
  const waiters = [];
  const saveWaiters = () => writeJson(waitingPath, { waiters });
  function takeSlot(name, waiter = null) {
    const cap = capNow();
    const held = running + stepsHeld().filter((h) => h.other && !h.cloud).length;
    seen = { held, cap };
    if (held >= cap || (waiters.length && waiters[0] !== waiter)) return false;
    running += 1;
    return true;
  }
  const dropSlot = () => { running -= 1; };
  /** A place in the cloud, taken in one tick as a slot here is. A session there waits for none: its lane is its place. */
  function takeCloudSlot() {
    if (runningCloud + stepsHeld().filter((h) => h.other && h.cloud).length >= cloudSetting(deps).lanes) return false;
    runningCloud += 1;
    return true;
  }
  const dropCloudSlot = () => { runningCloud -= 1; };
  /** STOP, UPDATE and failed waits retire their tickets. No await separates
   * admission from taking a slot. */
  async function waitForSlot(name, { repo = null, lane = 0 } = {}) {
    if (takeSlot(name)) return 'ok';
    const waiter = { name, repo, lane, pid, since: stamp() };
    waiters.push(waiter);
    try {
      saveWaiters();
      say(`${name}: ${seen.held} of ${seen.cap} sessions in flight on this machine — waiting for a lane`);
      for (;;) {
        await deps.sleep(TOTAL_POLL_MS);
        if (stopRequested()) return 'stop';
        if (updateRequested()) return 'update';
        if (takeSlot(name, waiter)) return 'ok';
      }
    } finally {
      waiters.splice(waiters.indexOf(waiter), 1);
      // The file is for reading: failing to write it must not leak a taken slot.
      try { saveWaiters(); } catch (error) { say(`${name}: runner/waiting.json not written — ${error.message}`); }
    }
  }

  /**
   * One goal is in flight in one lane at a time, whatever the lanes' count
   * says. The first lane's session has written nothing yet that says the goal
   * is taken when a second lane picks, so the claim lives in this process,
   * where the lanes are: the pick takes it in the same tick it chooses
   * (`goalPass`), and a second lane picking a moment later cannot choose the
   * same goal. Two sessions in one worktree is the failure this refuses.
   */
  const claims = new Set();
  const claimRepos = new Map();
  /** The claims that are for the cloud: repositories share the lanes here and the lanes there apart. */
  const cloudClaims = new Set();
  /** The billing of a launch: the route's when it sent the class to the API reserve, otherwise the plan's until a window is full or the plan has refused. */
  async function billingFor(launch, route, model = null, { planOnly = false } = {}) {
    const provider = providerOf(launch);
    const api = deps.billing?.readApi?.();
    const read = { provider, model, capacity: capacity.read(), state: deps.billing?.readState?.(), api, now: deps.now(), runner: true };
    if (planOnly) {
      const plan = billingRoute({ ...read, api: {}, runner: false });
      return plan.billing === 'plan' ? plan : { billing: 'unavailable', why: `${plan.why}; a translation runs on subscriptions only` };
    }
    const picked = route?.billing === 'credits' ? { billing: 'credits', why: route.why } : billingRoute(read);
    const hold = picked.billing === 'credits' ? blockedReserve(provider) : null;
    if (!hold) return picked;
    // API first is a preference: a held key sends the session back to a plan that still has room.
    if (api?.[provider] === 'first' && route?.billing !== 'credits') {
      const plan = billingRoute({ ...read, api: { ...api, [provider]: true } });
      if (plan.billing === 'plan') return { billing: 'plan', why: `API first, but ${hold}` };
    }
    return { billing: 'unavailable', why: hold };
  }

  /**
   * What a refusal says about the billing it came on: a plan refusal is
   * `plan.refused_until` — its reset, or `QUOTA_SLEEP_MS` from now when it
   * named none — which moves the next launch to the API; an exhausted or
   * rejected credit is unusable for `CREDITS_RETRY_MS`, or until the date a
   * spent workspace limit names (`creditsUntil`, ruling 45 § 1). A 429 on a
   * credits session is the API's own rate limit and touches neither. Returns
   * `{ from, to }` when the next launch would get another billing than this
   * one ran on — a hand-over instead of a sleep — or null.
   */
  function recordRefusal({ name, launch, route }, { interrupted: kind, quota, quotaReset, creditsUntil }, billing) {
    if (declared(launch.id, 'PLAN_STATE') == null || !deps.billing?.patchState) return null;
    const nowMs = deps.now().getTime();
    try {
      if (quota && billing === 'plan') {
        const until = quotaReset instanceof Date && quotaReset.getTime() > nowMs ? quotaReset : new Date(nowMs + QUOTA_SLEEP_MS);
        deps.billing.patchState({ plan: { refused_until: until.toISOString() } });
      } else if ((kind === 'credits' || kind === 'key' || (quota && route)) && billing === 'credits') {
        const named = creditsUntil instanceof Date;
        const reset = named && creditsUntil.getTime() > nowMs ? creditsUntil
          : quota && quotaReset instanceof Date && quotaReset.getTime() > nowMs ? quotaReset
            : new Date(nowMs + (quota ? QUOTA_SLEEP_MS : CREDITS_RETRY_MS));
        const until = reset.toISOString();
        const why = kind === 'credits' ? (named ? 'workspace API usage limit reached' : 'credit balance too low') : kind === 'key' ? 'API key rejected' : 'API rate limit reached';
        deps.billing.patchState({ credits: { unusable_until: until, why } });
        say(`${name}: API reserve refused (${why}); recorded retry time ${until}`);
      } else {
        return null;
      }
    } catch (error) {
      say(`${name}: the refusal was not recorded (${error.message})`);
    }
    const next = billingRoute({ provider: providerOf(launch), capacity: capacity.read(), state: deps.billing.readState?.(), api: deps.billing.readApi?.(), now: deps.now(), runner: true });
    return next.billing === billing ? null : { from: billing, to: next.billing };
  }

  /** The plan's 5-hour and seven-day windows, as a claude stream last carried them: for status and subscription routing, and for the class router's snapshot (ruling 59). */
  function noteWindows({ name, launch }, stdout) {
    if (declared(launch.id, 'PLAN_STATE') !== 'claude-stream') return;
    if (deps.billing?.patchState) {
      const windows = planWindows(stdout);
      try {
        if (windows) deps.billing.patchState({ plan: { ...windows, seen: stamp() } });
      } catch (error) {
        say(`${name}: the plan's windows were not recorded (${error.message})`);
      }
    }
    observeCapacity((state) => observeClaudeStream(state, stdout, deps.now()));
  }

  /**
   * The goals a lane could start now, as `pickWork` candidates: those the
    * runner starts a session on (`goalSession`: `build · ready`, `review ·
    * ready` (a repair when REVIEW.md names what to fix), `merge · blocked` when unqueued, and `merge ·
    * ready` after a red while its pull request is out of the merger's line), on
    * one of `repos` (its first repository, or the first with a registered PR for review),
   * held by nobody — a current file on this machine, or a claim while its lane
   * is on the way to writing one — and, for a review, with a model it may run
   * on (`reviewRoute`). A review that cannot run now is left out, so it does
   * not stand in front of every other goal; why is said once, when it changes.
   * A goal waits from its last log entry. A goal in a phase after the one its
   * programme is in is no candidate (`phaseOpen`): it keeps its stage and is
   * picked once every goal in a lower phase is done or dropped, the goals of
   * one phase side by side. A goal still written with `after` is given its
   * phase first (`convertAfter`).
   */
  function goalWork({ repos: names, passed }) {
    settleLanded();
    convertAfter();
    const held = new Set([...claims, ...passed, ...stepsHeld().map((item) => item.name)]);
    const may = (goal) => {
      if (goal.stage !== 'review' || goal.status === 'blocked') return true;
      const why = reviewRoute(goal).reason ?? null;
      const name = goalName(goal);
      if (why && reviewWaits.get(name) !== why) say(`${name}: its review waits — ${why}`);
      if (why) reviewWaits.set(name, why); else reviewWaits.delete(name);
      return !why;
    };
    const merge = inLine(deps.pendingMerges ? deps.pendingMerges(root) : []);
    let all = goals();
    // Reconcile legacy pre-merge blocks without a diagnostic session. Their
    // existing obstacle and evidence remain in prior entries.
    for (const goal of all) {
      if (!goal.problems.length && goal.status === 'blocked' && goal.stage !== 'merge') {
        goalState(goal, goalName(goal), { status: 'Martin' }, {
          comment: `legacy ${goal.stage} · blocked reconciled to Martin; existing obstacle and evidence are retained above — no pre-merge mend is started`,
        });
      }
    }
    // A goal in finish · ready is one the stage went on from before it was retired, and one in build · ready that a review
    // rejected was sent there before 2026-12-26: both belong at the desk, since nothing returns to build.
    for (const goal of all) {
      if (goal.problems.length || goal.status !== 'ready' || held.has(goalName(goal)) || heldBy(goal)) continue;
      const rejected = goal.stage === 'build' && goalSession(goal, merge) === 'repair';
      if (goal.stage !== 'finish' && !rejected) continue;
      goalState(goal, goalName(goal), { stage: 'desk' }, {
        comment: rejected ? 'rejected by a review and in build — goes to the desk, which repairs what REVIEW.md names'
          : `in finish, a stage no session is started on any more — goes to the desk${goal.verdict === null ? '' : ', which repairs what REVIEW.md names'}`,
      });
    }
    all = goals();
    const programmes = [...new Set(all.map(goal => goal.programme))];
    // Each programme's record, once for this pick (D10): who may start what is read where it is decided.
    const orders = new Map(programmes.map(programme => [programme, orderOf(programme)]));
    return all.flatMap((goal) => {
      const kind = goalSession(goal, merge);
      if (!kind) return [];
      const reviewRepo = kind === 'review' ? goal.repos.find((repo) => goal.prs.some((pr) => pr.repo === repo)) : null;
      const repo = reviewRepo ?? goal.repos[0];
      const name = goalName(goal);
      if (!names.includes(repo) || held.has(name) || decisionClaimed(join(goal.dir, '.decision.json'))
        || !phaseOpen(goal, all, orders.get(goal.programme)) || heldBy(goal) || !may(goal) || heldForMain(goal)) return [];
      return [{ name, repo, kind, variant: goalVariant(kind), since: goal.log.at(-1)?.at ?? '', resumed: false, goal }];
    });
  }


  /** `programme`'s order of phases, read now from its record; an invalid one is said once while it lasts (`invalidSaid`). */
  function orderOf(programme) {
    const order = programmeOrder(programme, { home: programsHome(deps.env), read: deps.read });
    const key = order.kind === 'invalid' ? order.problems.join('; ') : null;
    if (key === null) invalidSaid.delete(programme);
    else if (invalidSaid.get(programme) !== key) {
      say(`${programme}: its record (PROGRAMME.json) is invalid — no goal is started in it until it is repaired (${key}; mc programs show ${programme})`);
      invalidSaid.set(programme, key);
    }
    return order;
  }

  /** A build or review is `goal`'s variant (a project's was the other); a repair or a mend has none (`session-kind.js`). */
  function goalVariant(kind) {
    return kind === 'build' || kind === 'review' ? 'goal' : null;
  }

  /**
   * The session a goal gets (`goalSession`): `mend` only for unqueued merge failures,
   * `review` in review, the desk's round (`repair`) in desk, and else `build`. Only a candidate of
   * `goalWork` comes here, so the merger's line is not asked again. A draft
   * has no session (null): it is its writer's to finish.
   */
  function goalKind(goal) {
    if (goal.stage === 'draft') return null;
    if (goal.stage === 'merge') return 'mend';
    if (goal.stage === 'review') return 'review';
    return goal.stage === 'desk' || goalSession(goal) === 'repair' ? 'repair' : 'build';
  }

  /**
   * One goal session, claimed for its length: `{ ran, name, goal }`, `{ stop }`,
   * or `{ ran: 0 }` when it did not start.
   */
  async function goalPass({ goal, repo }, { lane, label, cloud = false }) {
    const name = goalName(goal);
    claims.add(name);
    claimRepos.set(name, repo);
    if (cloud) cloudClaims.add(name);
    let outcome;
    try {
      outcome = await runGoal(goal, { repo, lane, cloud });
    } finally {
      claims.delete(name);
      claimRepos.delete(name);
      cloudClaims.delete(name);
    }
    if (outcome === 'stop') return { ran: 0, stop: true };
    if (outcome === 'skipped:disk' || outcome === 'skipped:disk-busy') return { ran: 0, waited: outcome };
    if (outcome !== 'ran') return { ran: 0 };
    const ran = { ran: 1, name, step: null, goal: true };
    if (stopRequested()) {
      say(`${label}: STOP — ${name} has ended, this lane takes nothing more; ${stillHeld()}`);
      return { ...ran, stop: true };
    }
    return ran;
  }

  /** The `since` of the decision claim at `path`, or now when it carries none. */
  function claimedSince(path) {
    try { return JSON.parse(deps.read(path))?.since || stamp(); } catch { return stamp(); }
  }
  function decisionClaimed(path) {
    try { const claim = JSON.parse(deps.read(path)); return Boolean(claim && alive(claim.pid)); }
    catch { return false; }
  }
  function decisionWork(names, passed = new Set()) {
    const held = new Set([...claims, ...stepsHeld().map(x => x.name)]);
    const all = goals();
    return (deps.deskItems?.list() || []).filter(item => decisionEligible(item)).flatMap(item => {
      const goal = item.kind === 'goal' ? all.find(g => `${g.programme}/${g.goal}` === item.reference && !g.problems.length) : null;
      if (item.kind === 'goal' && !goal) return [];
      if (goal && (heldBy(goal) || waitsForMartinHimself(goal.stage, currentQuestion(goal.log, goal.status)))) return [];
      const repo = goal?.repos[0] || names[0];
      const name = item.id;
      const claimName = goal ? goalName(goal) : name;
      const claimPath = join(goal?.dir || itemDirectory(item, deps.env), '.decision.json');
      if (!names.includes(repo) || passed.has(name) || held.has(claimName) || decisionClaimed(claimPath)) return [];
      return [{ name, repo, kind: 'decision', variant: null, since: item.source_at,
        decision: item, goal, claimName, claimPath, priority: 0 }];
    });
  }
  async function decisionOne(id) {
    const item = decisionWork(repos.map(x => x.name)).find(x => x.name === id);
    if (!item) return { ran: 0, reason: 'item is not eligible or is already held' };
    return decisionPass(item, { lane: `decision-${id}` });
  }
  async function decisionPass(item, { lane }) {
    const { name, repo: repoName, claimName, claimPath, goal } = item;
    const claimed = lock(root, () => {
      if (claims.has(claimName) || decisionClaimed(claimPath) || stepsHeld().some(x => x.name === claimName)) return false;
      // `since` is when the claim was taken; `session_pid` is added at spawn (`runDecision`), for `mc goal hold` to stop.
      writeJson(claimPath, { pid, item: name, since: stamp() });
      claims.add(claimName); claimRepos.set(claimName, repoName);
      return true;
    }, { strict: true, name: 'decision-claim' });
    if (!claimed) return { ran: 0 };
    try {
      const outcome = await runDecision(item, { lane });
      if (outcome === 'stop') return { ran: 0, stop: true };
      if (outcome === 'skipped:disk' || outcome === 'skipped:disk-busy') return { ran: 0, waited: outcome };
      return outcome === 'ran' ? { ran: 1, name, goal: Boolean(goal) } : { ran: 0, reason: outcome };
    } finally {
      remove(claimPath); claims.delete(claimName); claimRepos.delete(claimName);
    }
  }
  /**
   * One decision session on `item`. A goal the desk has taken over with `mc goal hold` meanwhile is the desk's:
   * the hold is read again before the session is spawned, which then starts none, and after it ends, which then
   * records no decision failure and sets no status (the hold stopped it, or the desk works on the goal now).
   */
  async function runDecision(item, { lane }) {
    const { name, repo: repoName, goal, claimPath } = item;
    const heldNow = () => Boolean(goal && readHold(goal.dir, deps.read));
    const role = deps.role('decision');
    if (!role?.overlay) return 'skipped:role-missing';
    const route = routeClass('decision');
    if (!route.ok) return noCapacity(name, route.reason);
    const settings = routedSettings(null, null, { kind: 'goal', candidate: route.candidate });
    const launch = deps.launch(settings.tool);
    if (!launch?.ok) return 'skipped:tool-missing';
    const slot = await waitForSlot(name, { repo: repoName, lane });
    if (slot !== 'ok') return slot === 'stop' ? 'stop' : 'skipped:update';
    let admission; let scratch; let marker; let result;
    const currentPath = paths.currentFor(repoName, lane);
    try {
      const picked = await billingFor(launch, route, settings.model);
      if (picked.billing === 'unavailable') return noCapacity(name, picked.why);
      admission = disk ? await disk.admit({ trigger: 'session:start', what: 'no session', hold: true }) : { admitted: true };
      if (!admission.admitted) return admission.busy ? 'skipped:disk-busy' : 'skipped:disk';
      if (offlineHeld()) return 'skipped:offline';
      if (goal) {
        const lost = placeGoalWorktrees(goal, name);
        if (lost) { say(`${name}: ${lost}`); return 'skipped:worktree'; }
      }
      const cwd = goal ? join(goal.dir, repoName) : itemDirectory(item.decision, deps.env);
      if (goal) await deps.attachDeps(cwd);
      const rechecked = await admission.recheck?.();
      if (rechecked && !rechecked.admitted) return 'skipped:disk';
      if (stopRequested()) return 'stop';
      if (updateRequested()) return 'skipped:update';
      const currentItem = deps.deskItems.read(name);
      if (!decisionEligible(currentItem)) return 'skipped:changed';
      if (heldNow()) { say(`${name}: ${goalName(goal)} was held meanwhile — no decision session is started`); return 'skipped:held'; }
      try {
        const budget = deskBudget({ env: deps.env, now: deps.now(), read: deps.read });
        if (budget.held) { say(`${name}: desk ceiling reached ($${budget.spent} of $${budget.ceiling})`); return 'skipped:desk-ceiling'; }
      } catch (error) { say(`${name}: desk ceiling unreadable — ${error.message}`); return 'skipped:desk-ceiling'; }
      const prompt = decisionPrompt(currentItem, { env: deps.env, goal });
      const instructions = instructionsFor(launch.id, role.overlay);
      const args = headlessArgs({ toolId: launch.id, adapter: launch.adapter, model: settings.model, effort: settings.effort, instructions, prompt, profileArgs, cache: role.cache });
      const stem = `decision-${name}-${stamp().replace(/[-:]/gu, '')}-${randomUUID().slice(0, 8)}`;
      const out = join(paths.log, stem);
      scratch = join(paths.scratch, stem);
      marker = { schema: SCRATCH_SCHEMA, version: 1, owner: 'runner', runner_pid: pid, session: name, kind: 'decision', stem, started: stamp() };
      deps.mkdir(scratch); writeJson(join(scratch, SCRATCH_MARKER), marker);
      const current = { name, kind: 'decision', variant: null, repo: repoName, lane, pid, worktree: cwd, started: stamp(),
        ...(goal ? { goal_reference: currentItem.reference, programme: goal.programme } : {}),
        tool: settings.tool, model: settings.model, effort: settings.effort, billing: picked.billing,
        ...(marked?.generation ? { generation: marked.generation } : {}), ...(deps.identity?.(pid) || {}),
        role: roleRecord({ name: 'decision', source: roleSourceOf(role) || 'canon', overlay: role.overlay, instructions }) };
      writeJson(currentPath, current);
      // What the goal was before the session: one that changed it produced something (`providerCutShort`).
      const goalLogBefore = goal ? deps.read(join(goal.dir, LOG_FILE)) : null;
      const goalFileBefore = goal ? deps.read(join(goal.dir, GOAL_FILE)) : null;
      say(`${name}: decision starting (${settings.tool} ${settings.model})`);
      const t0 = deps.now().getTime();
      const tool = gatewayLaunch({ provider: providerOf(launch), model: settings.model, bin: launch.spec.bin, args, billing: picked.billing, runnerAdmission: true });
      try {
        const pending = runnerSession(tool, { cwd, logPath: `${out}.jsonl`,
          onSpawn: childPid => {
            current.session_pid = childPid; writeJson(currentPath, current);
            if (claimPath) writeJson(claimPath, { pid, item: name, since: claimedSince(claimPath), session_pid: childPid });
          },
          ...watchFor(launch, settings, { prompt, name, checkInText: () => `Continue decision item ${name}. End closed or for-martin; preserve goal evidence and handoffs.`, onCheckIn: count => writeJson(currentPath, { ...current, check_ins: count }) }),
          env: { MC_HEADLESS: '1', MC_ROLE: 'decision', MC_TOOL: settings.tool, MC_MODEL: settings.model, MC_SCRATCH: scratch,
            ...(goal ? { MC_GOAL: currentItem.reference, MC_PROGRAMME: goal.programme, MC_REPO: repoName, MC_WORKAREA: cwd } : {}) },
          unsetEnv: ['MC_GOAL', 'MC_PROGRAMME', 'MC_PROJECT', 'MC_STEP', 'MC_REPO', 'MC_WORKAREA', 'MC_REVIEW_HEAD', 'MC_REVIEW_PR', 'MC_REVIEW_SEEN', 'MC_REVIEW_WRITE_BACK', 'MC_SESSION_STARTED', ...dropEnv(launch)].filter(key => !goal || !['MC_GOAL', 'MC_PROGRAMME', 'MC_REPO', 'MC_WORKAREA'].includes(key)) });
        admission.release?.();
        result = await pending;
      } catch (error) { result = { status: 1, stdout: '', stderr: error.message || String(error) }; }
      writeSessionLogs(out, result);
      const refusal = gatewayRefusal(tool, result);
      if (refusal) {
        return recordReserveWait(refusal, { name, kind: 'decision', settings, result, t0 });
      }
      const read = readSessionOutput({ toolId: launch.id, stdout: result.stdout || '', stderr: result.stderr || '', exitCode: result.status, timedOut: result.timedOut, stalled: result.stalled, now: deps.now(), model: settings.model });
      noteWindows({ name, launch }, result.stdout || '');
      noteOfflineEnding(name, read.interrupted, { startedAt: t0 });
      recordRefusal({ name, launch, route }, read, picked.billing);
      refuseProvider(read, launch, picked.billing, settings.model);
      const ended = deps.deskItems.read(name);
      // An item the session left prepared is not a successful ending.
      const unfinished = decisionUnfinished(ended);
      // What the session produced of its own: a settled item, an entry in the goal's LOG.md, or a change to its GOAL.json.
      const produced = !unfinished || Boolean(goal && (deps.read(join(goal.dir, LOG_FILE)) !== goalLogBefore || deps.read(join(goal.dir, GOAL_FILE)) !== goalFileBefore));
      // An ending the provider caused says nothing about the item (`providerCutShort`): a quota, any interruption its reader
      // names, or a session the host refused every tool (`hostRefusedEnding`). It counts for nothing and writes nothing; the
      // goal stays as it was and the item is taken again when the provider answers.
      const hostRefused = hostRefusedEnding(name, launch, result, { spoke: produced });
      const cutShort = providerCutShort({ produced, read, hostRefused });
      const seconds = Math.round((deps.now().getTime() - t0) / 1000);
      const reason = `decision session exited ${result.status ?? 1} without settling the item (${read.note}); log: ${out}.jsonl${result.stderr ? `; ${String(result.stderr).slice(0, 1000)}` : ''}`;
      // A goal held while the session ran is the desk's: its ending says nothing about the item.
      const heldEnding = unfinished && heldNow();
      if (heldEnding) say(`${name}: ${goalName(goal)} was held while the decision session ran — no failure is counted`);
      else if (cutShort) goalCutShort(goal ? `goal:${currentItem.reference}` : name, 'decision', settings, `${hostRefused ? 'host-refused' : read.note}, ${seconds} s`, goal ? 'the goal' : 'the item');
      if (cutShort !== 'host') countCutShort(launch, settings, cutShort === 'provider');
      if (unfinished && !cutShort && !heldEnding) {
        // The failure goes on the record read under the lock, by the runner's own lock and item seams; a record settled meanwhile gets none.
        // The turn ran and was paid for: a lock that cannot be had leaves the failure uncounted, never the run row below unwritten.
        let failed = { item: null, lessonError: null };
        try { failed = decisionFailure(name, { reason, at: stamp(), env: deps.env, write: deps.write, writeJson, lock, read: deps.deskItems.read, unfinished: item => decisionUnfinished(item) }); }
        catch (error) { say(`${name}: the failure was not counted — ${error.message || String(error)}`); }
        if (failed.lessonError) say(`${name}: the unsettled lesson was not written — ${failed.lessonError}`);
        if (failed.item?.state === 'for-martin' && goal) goalState(goal, `goal:${currentItem.reference}`, { status: 'Martin' }, { comment: reason });
      }
      logRun({ ...read, ts: stamp(), name, kind: 'decision', exit: result.status, seconds, pr: '-', note: hostRefused ? 'host-refused' : unfinished ? reason : ended?.state || 'item missing', model: settings.model, cls: '-', tool: settings.tool, effort: settings.effort, billing: picked.billing });
      return 'ran';
    } finally {
      remove(currentPath);
      try {
        if (scratch) { writeJson(join(scratch, SCRATCH_MARKER), { ...marker, ended: stamp(), exit: result?.status ?? null }); await reclaimSessionExports(scratch, name); }
      } finally { admission?.release?.(); dropSlot(); }
    }
  }

  /* ------------------------------------------------- the cut of a ready order */

  /** `programme`: its notice, said once while it lasts (a record that does not state the order the parts give, an unreadable state file, a horizon that is not open). */
  const turnSaid = new Map();
  const turnItems = () => { try { return deps.deskItems?.list() || []; } catch { return []; } };
  /** Whether `programme` is due the cut now, read through the runner's own list and read. */
  function turnDue(programme, items, translated) {
    const state = readTurnState({ root, programme, read: deps.read });
    return programmeDue({ programme, home: programsHome(deps.env), list: deps.list, read: deps.read, items, horizon: slug => deps.horizon?.(slug) ?? null, translated, state });
  }
  /** Each repository's i18n declaration that cannot be used, said once while it reads so. */
  const i18nSaid = new Map();
  /** The i18n declaration of a repository on its origin/main (`readI18n`), or null: one that cannot be used is no step. */
  function i18nOf({ name, path }) {
    const read = readI18n(path, { git: deps.git });
    if (!read?.error) { i18nSaid.delete(name); return read; }
    if (i18nSaid.get(name) !== read.error) say(`${name}: ${I18N_PATH} on origin/main ${read.error} — it has no i18n step until that is corrected`);
    i18nSaid.set(name, read.error);
    return null;
  }
  /** `translated(text)`: the repositories an order's text names that have the i18n step, each asked once and only when an order needs it. */
  function translatedRepos(known) {
    const asked = new Map();
    return (text) => (programmeRepositories(text, known).repos ?? []).filter((one) => {
      if (!asked.has(one.repo)) asked.set(one.repo, Boolean(i18nOf({ name: one.repo, path: known.find((repo) => repo.repo === one.repo).path })));
      return asked.get(one.repo);
    }).map((one) => one.repo);
  }
  /** A cut that could not be made, counted under the lock; one that cannot be written is said. */
  function countTurnFailure(programme, reason) {
    try {
      const failed = recordTurnFailure({ root, programme, reason, log: null, at: stamp(), env: deps.env, read: deps.read, write: deps.write, writeJson, lock, itemDirectory });
      if (failed.item) say(`${turnName(programme)}: the cut failed ${failed.count} times — desk item ${failed.item.id} (${failed.item.state}) opened`);
      return failed;
    } catch (error) { say(`${turnName(programme)}: the failure was not counted — ${error.message || String(error)}`); return null; }
  }
  /**
   * Every ready order with a part no goal names is cut here, by code: one goal per such part and one more, last, for
   * the documentation, in `build · ready` (`cutParts`, programme-turn.js). No session, no model, no lane and no `runs.tsv` row: the pick that follows reads
   * the new goals with every other goal. The cut is made under the runner lock, on a second reading of what is due.
   * A released repair order is cut from its released snapshot, and the same cut records the release as reconciled and
   * writes the order its parts give (`reconcileRepair`, repair-reconcile.js); a goal that is a part in review or merge
   * whose released part changed returns to build first. A reconciliation that refuses is a cut that failed.
   */
  function cutOrders() {
    const items = turnItems();
    const home = programsHome(deps.env);
    const known = repos.map((repo) => ({ repo: repo.name, path: repo.path }));
    const translated = translatedRepos(known);
    for (const programme of programmeDirs({ home, list: deps.list })) {
      const name = turnName(programme);
      const due = turnDue(programme, items, translated);
      if (due.notice) {
        if (turnSaid.get(programme) !== due.notice) { say(due.notice); turnSaid.set(programme, due.notice); }
      } else turnSaid.delete(programme);
      if (!due.due) continue;
      let outcome;
      try {
        outcome = lock(root, () => {
          const again = turnDue(programme, items, translated);
          if (!again.due) return { made: [] };
          let made = [];
          try {
            made = cutParts({ programme, home, list: deps.list, read: deps.read, write: deps.write, repositories: (text) => programmeRepositories(text, known), translated, now: deps.now(), ...(again.release ? { text: again.release.snapshot.text } : {}) });
            if (!again.release) return { made };
            const toBuild = (one) => goalState(one, `goal:${programme}/${one.name}`, { stage: 'build' }, { comment: `${PART_CHANGED} — back to build` }).problems?.join('; ') ?? null;
            const recorded = reconcileRepair({ dir: join(home, programme), current: again.release, root, toBuild, list: deps.list, read: deps.read, write: deps.write });
            return recorded.ok ? { made } : { made, failed: recorded.problems[0] ?? `${programme} has no valid record` };
          } catch (error) { return { made, failed: error.message || String(error) }; }
        }, { strict: true, name: 'programme-cut' });
      } catch (error) { say(`${name}: not cut now — ${error.message || String(error)}`); continue; }
      if (outcome.made.length) {
        say(`${name}: cut — ${outcome.made.map((goal) => `${goal.part ? `Part ${goal.part}` : goal.i18n ? I18N_TITLE : DOCUMENTATION_TITLE} is ${programme}/${goal.name}`).join(', ')}, in build · ready`);
      }
      if (outcome.failed) {
        const reason = `the cut could not be made: ${outcome.failed}`;
        say(`${name}: ${reason}`);
        countTurnFailure(programme, reason);
      }
    }
  }

  /* ------------------------------------------------------ programme archive turn */

  const archiveSaid = new Map();
  /** Whether `programme` is due the archive turn now, read through the runner's own list and read (archive-turn.js). */
  function archiveDueNow(programme, items = turnItems()) {
    const state = readArchiveState({ root, programme, read: deps.read });
    return archiveDue({ programme, home: programsHome(deps.env), root, list: deps.list, read: deps.read, items, state });
  }
  function archiveWork(names, passed = new Set()) {
    if (!names.length) return [];
    const held = new Set([...claims, ...stepsHeld().map(x => x.name)]);
    const items = turnItems();
    const home = programsHome(deps.env);
    // A programme whose directory has moved is still named by its state file while its record is not yet set to done.
    const programmes = [...new Set([...programmeDirs({ home, list: deps.list }), ...statedProgrammes({ root, list: deps.list })])].sort();
    return programmes.flatMap(programme => {
      const name = archiveName(programme);
      if (passed.has(name) || held.has(name)) return [];
      const due = archiveDueNow(programme, items);
      if (due.notice) {
        if (archiveSaid.get(programme) !== due.notice) { say(due.notice); archiveSaid.set(programme, due.notice); }
      } else archiveSaid.delete(programme);
      if (!due.due) return [];
      return [{ name, repo: names[0], kind: 'archive', variant: null, since: due.record?.created ?? stamp(), resumed: false,
        archiveTurn: due, programme, priority: readProgrammePriority(programme, { home, read: deps.read }) }];
    });
  }
  async function archivePass(item, { lane }) {
    const { name, repo: repoName } = item;
    const claimed = lock(root, () => {
      if (claims.has(name) || stepsHeld().some(x => x.name === name)) return false;
      claims.add(name); claimRepos.set(name, repoName);
      return true;
    }, { strict: true, name: 'archive-claim' });
    if (!claimed) return { ran: 0 };
    try {
      const outcome = await runArchive(item, { lane });
      if (outcome === 'stop') return { ran: 0, stop: true };
      if (outcome === 'skipped:disk' || outcome === 'skipped:disk-busy') return { ran: 0, waited: outcome };
      return outcome === 'ran' ? { ran: 1, name, goal: false } : { ran: 0, reason: outcome };
    } finally { claims.delete(name); claimRepos.delete(name); }
  }
  /* ------------------------------------------------------------- legal cases */

  /** One step of a legal case (legal-runner.js) in a lane: a rule reading or a stored decision towards main. */
  async function legalPass(item, { lane }) {
    const { name, repo: repoName } = item;
    const claimed = lock(root, () => {
      if (claims.has(name) || stepsHeld().some(x => x.name === name)) return false;
      claims.add(name); claimRepos.set(name, repoName);
      return true;
    }, { strict: true, name: 'legal-claim' });
    if (!claimed) return { ran: 0 };
    try {
      const slot = await waitForSlot(name, { repo: repoName, lane });
      if (slot !== 'ok') return slot === 'stop' ? { ran: 0, stop: true } : { ran: 0 };
      const currentPath = paths.currentFor(repoName, lane);
      try {
        writeJson(currentPath, { name, kind: 'legal', variant: null, repo: repoName, lane, pid, started: stamp() });
        const done = await legalStep(item.legalCase, { env: deps.env, now: deps.now });
        say(`${name}: ${done.line}`);
        return done.ran ? { ran: 1, name, goal: false } : { ran: 0, reason: done.line };
      } finally {
        remove(currentPath);
        dropSlot();
      }
    } finally { claims.delete(name); claimRepos.delete(name); }
  }

  /** The seams `archive-turn.js` takes: the runner's own file reads, writes and lock. */
  const archiveSeams = (programme) => ({ root, programme, read: deps.read, writeJson, lock });
  /** A failure of the turn, counted under the lock; one that cannot be written is said, never a missing outcome. */
  function countArchive(programme, { reason, log = null }) {
    const name = archiveName(programme);
    try {
      const failed = recordArchiveFailure({ ...archiveSeams(programme), reason, log, at: stamp(), env: deps.env, write: deps.write, itemDirectory });
      if (failed.item) say(`${name}: desk item ${failed.item.id} (${failed.item.state}) opened — ${reason}`);
      else say(`${name}: ${reason} — failure ${failed.count} of ${FAILURES_TO_ITEM}`);
      return failed;
    } catch (error) { say(`${name}: the failure was not counted — ${error.message || String(error)}`); return null; }
  }
  /** The archive itself (C3), once every goal is finished: no model, no lane slot. */
  async function attemptArchive(programme) {
    const name = archiveName(programme);
    const home = programsHome(deps.env);
    const areaName = planAreaName(programme, { root });
    const captured = [];
    const sink = { write: (text) => { captured.push(String(text)); return true; } };
    const archive = ({ fence, onShelved }) => (deps.archiveProgramme || archiveProgramme)(programme, {
      repos, env: deps.env, areaName, areaPath: join(root, areaName), stdout: sink, stderr: sink, now: deps.now, fence, onShelved,
      deps: { git: deps.git, gh: deps.gh, docsMerge: deps.docsMerge || runDocsMerge, release: deps.release || releaseWorkArea },
    });
    let result;
    try {
      result = await archiveOnOk({ ...archiveSeams(programme), home, restrictedDir: restrictedProgrammeDir(programme, deps.env),
        proposalsTarget: (record) => keyProposalsDir(pageAreaOf(record?.area, areaRepos().repos) || FALLBACK_AREAS.mc, deps.env),
        list: deps.list, write: deps.write, remove, exists: deps.exists, archive });
    } catch (error) { result = { ok: false, reason: error.message || String(error) }; }
    for (const line of captured.join('').split('\n').filter(Boolean)) say(`${name}: ${line}`);
    if (result.ok) { say(`${name}: programme archived — ${result.destination}, its record reads done`); return 'ran'; }
    if (result.stale) { say(`${name}: archive deferred — ${result.reason}`); return 'skipped:programme-changed'; }
    if (result.restricted) {
      try {
        const opened = openRestrictedItem({ ...archiveSeams(programme), entries: result.restricted, at: stamp(), env: deps.env, write: deps.write, itemDirectory });
        say(`${name}: ~/mc/restricted/${programme}/ holds data — desk item ${opened.item.id} (for-martin, reserved) opened`);
      } catch (error) { say(`${name}: the restricted-data item was not written — ${error.message || String(error)}`); }
      return 'skipped:restricted';
    }
    countArchive(programme, { reason: `archive failed: ${result.reason}` });
    return 'skipped:archive-failed';
  }
  async function runArchive(item, { lane }) {
    const { name, programme, archiveTurn: due } = item;
    if (due.mode === 'state') {
      // The directory moved and the record still reads open: that write alone.
      let finished;
      try { finished = finishDestination({ ...archiveSeams(programme), destination: due.destination, write: deps.write }); } catch (error) { finished = { ok: false, reason: error.message || String(error) }; }
      if (finished.ok) { say(`${name}: the record at ${due.destination} reads done`); return 'ran'; }
      countArchive(programme, { reason: finished.reason });
      return 'skipped:state-write';
    }
    return attemptArchive(programme);
  }


  /* ------------------------------------------------------------ manager turns */

  /** The worktrees a manager turn kept, each said once. */
  const retainedSaid = new Set();
  /** A notice, said once while it lasts: the key is its place, the text is replaced when it changes and dropped when it stops. */
  const managerSaid = new Map();
  function sayManager(notices) {
    const now = new Set(notices.map((notice) => notice.key));
    for (const notice of notices) if (managerSaid.get(notice.key) !== notice.text) { say(notice.text); managerSaid.set(notice.key, notice.text); }
    for (const key of [...managerSaid.keys()]) if (!now.has(key)) managerSaid.delete(key);
  }
  /** The repositories that declare areas and the commit each one's origin/main is at, read at most once a minute. */
  let areaMemo = null;
  function areaRepos() {
    const t = deps.now().getTime();
    if (areaMemo && t - areaMemo.at < 60_000) return areaMemo;
    const found = areaRepositories({ repos, git: deps.git });
    areaMemo = { at: t, repos: found.repos, problems: found.problems };
    return areaMemo;
  }
  /** What the manager would run now: the curation turn (D7), or null when it is not due. */
  function managerDue() {
    const notices = [];
    const state = readCurationState({ root, read: deps.read });
    const curation = curationDue({ state, now: deps.now(), repos: () => areaRepos().repos, heads: () => Object.fromEntries(areaRepos().repos.map((repo) => [repo.name, headOf({ git: deps.git, repo })])) });
    if (curation.notice) notices.push({ key: 'curation', text: curation.notice });
    sayManager(notices);
    return curation.due ? { kind: 'curation', moved: curation.moved, state } : null;
  }
  function managerWork(names, passed = new Set()) {
    if (!names.length) return [];
    const name = MANAGER_CLAIM;
    if (passed.has(name) || claims.has(name) || stepsHeld().some(x => x.name === name)) return [];
    const due = managerDue();
    if (!due) return [];
    return [{ name, repo: names[0], kind: 'manager', variant: null, since: stamp(), resumed: false, managerTurn: due, priority: 0 }];
  }
  async function managerPass(item, { lane }) {
    const { name, repo: repoName } = item;
    const claimed = lock(root, () => {
      if (claims.has(name) || stepsHeld().some(x => x.name === name)) return false;
      claims.add(name); claimRepos.set(name, repoName);
      return true;
    }, { strict: true, name: 'manager-claim' });
    if (!claimed) return { ran: 0 };
    try {
      const outcome = await runManager(item, { lane });
      if (outcome === 'stop') return { ran: 0, stop: true };
      if (outcome === 'skipped:disk' || outcome === 'skipped:disk-busy') return { ran: 0, waited: outcome };
      return outcome === 'ran' ? { ran: 1, name, goal: false } : { ran: 0, reason: outcome };
    } finally { claims.delete(name); claimRepos.delete(name); }
  }
  /**
   * One manager curation turn: one headless session of the manager role with nobody present, on the build list (as the large class was), one
   * runs.tsv row, in branch worktrees made from origin/main of every repository that declares areas.
   */
  async function runManager(item, { lane }) {
    const { name, repo: repoName, managerTurn: turn } = item;
    const turnLabel = 'manager:curation';
    const roleName = 'manager';
    const role = deps.role(roleName);
    if (!role?.overlay) { say(`${turnLabel}: ${roleFileText(roleName)} is missing on this machine, skip`); return 'skipped:role-missing'; }
    const route = routeClass('build');
    if (!route.ok) { say(`${turnLabel}: ${route.reason} — skip`); return 'skipped:no-capacity'; }
    const settings = routedSettings(null, null, { kind: 'goal', candidate: route.candidate });
    const launch = deps.launch(settings.tool);
    if (!launch?.ok) { say(`${turnLabel}: ${settings.tool} is not available on this machine (${launch?.hint || launch?.reason}), skip`); return 'skipped:tool-missing'; }
    const slot = await waitForSlot(name, { repo: repoName, lane });
    if (slot === 'stop') { say(`STOP file present (${paths.stop}) — not starting ${turnLabel}`); return 'stop'; }
    if (slot !== 'ok') { say(`${turnLabel}: UPDATE while waiting for a lane — starting no session, skip`); return 'skipped:update'; }
    let admission; let scratch; let marker; let result; let areaSet = []; let worktrees = null;
    let before = null;
    const currentPath = paths.currentFor(repoName, lane);
    try {
      const picked = await billingFor(launch, route, settings.model);
      if (picked.billing === 'unavailable') { return noCapacity(turnLabel, picked.why); }
      admission = disk ? await disk.admit({ trigger: 'session:start', what: 'no session', hold: true }) : { admitted: true };
      if (!admission.admitted) return admission.busy ? 'skipped:disk-busy' : 'skipped:disk';
      if (offlineHeld()) { say(`${turnLabel}: not started — the API server cannot be reached until ${untilText(offlineHold.until)}`); return 'skipped:offline'; }
      // Read again after admission: a curation started meanwhile leaves nothing to do (D7).
      const again = managerDue();
      if (!again || again.kind !== turn.kind) {
        say(`${turnLabel}: the curation changed during admission — the turn is deferred`);
        return 'skipped:curation-changed';
      }
      const declaring = areaRepos();
      for (const problem of declaring.problems) say(`${turnLabel}: ${problem}`);
      const stampText = stamp().replace(/[-:]/gu, '');
      let cwd; let prompt;
      before = again.state.status === 'valid' ? again.state.state : null;
      worktrees = setUpCurationWorktrees({ git: deps.git, root, stamp: stampText, repos: declaring.repos });
      if (!worktrees.ok) {
        // A fetch that fails is the network's: nothing is spent, and the next pick tries again. Any other setup
        // failure is the turn's: it is said in runner.log, the cadence starts from now so it is said once a day at
        // most, the bases stay what the last success read, and no desk item opens (D7).
        say(`${turnLabel}: no session started — ${worktrees.reason}${worktrees.fetch ? '' : '; the next turn waits for the cadence'}`);
        if (worktrees.fetch) return 'skipped:fetch';
        writeJson(curationStatePath(root), curationState({ started: stamp(), bases: before?.bases ?? {} }));
        return 'skipped:setup';
      }
      areaSet = declaring.repos;
      const backlog = proposalBacklog({ areas: join(root, AREAS_HOME), list: deps.list, modified: deps.modified ?? (() => 0) });
      prompt = curationPrompt({ paths: worktrees.paths, branches: worktrees.branches, pages: areaPages({ repos: declaring.repos, checkouts: worktrees.paths }), backlog, moved: turn.moved });
      cwd = curationWorktreesDir(root, stampText);
      // Only this attempt's provisional cadence belongs to this launch.
      const curationPath = curationStatePath(root);
      let priorCuration, startedCuration;
      lock(root, () => {
        priorCuration = deps.read(curationPath);
        writeJson(curationPath, curationState({ started: stamp(), bases: before?.bases ?? {} }));
        startedCuration = deps.read(curationPath);
      }, { strict: true, name: 'curation-admission' });
      const rechecked = await admission.recheck?.();
      if (rechecked && !rechecked.admitted) return 'skipped:disk';
      if (stopRequested()) return 'stop';
      if (updateRequested()) return 'skipped:update';
      const instructions = instructionsFor(launch.id, role.overlay);
      const args = headlessArgs({ toolId: launch.id, adapter: launch.adapter, model: settings.model, effort: settings.effort, advisor: settings.advisor, instructions, prompt, profileArgs, cache: role.cache });
      const stem = `manager-curation-${stamp().replace(/[-:]/gu, '')}-${randomUUID().slice(0, 8)}`;
      const out = join(paths.log, stem);
      scratch = join(paths.scratch, stem);
      cwd = cwd ?? scratch;
      marker = { schema: SCRATCH_SCHEMA, version: 1, owner: 'runner', runner_pid: pid, session: name, kind: 'manager', stem, started: stamp() };
      deps.mkdir(scratch); writeJson(join(scratch, SCRATCH_MARKER), marker);
      const current = { name, step: null, kind: 'manager', variant: null, programme: null, repo: repoName, lane, tool: settings.tool, model: settings.model,
        effort: settings.effort, advisor: settings.advisor, billing: picked.billing,
        check_in_minutes: requireCapability(launch.id, 'WATCH')?.checkIn ? settings.checkInMinutes : null, check_ins: 0, started: stamp(), pid, worktree: cwd,
        ...(marked?.generation ? { generation: marked.generation } : {}), ...(deps.identity?.(pid) || {}),
        role: roleRecord({ name: role.name || roleName, source: roleSourceOf(role) || 'canon', overlay: role.overlay, instructions }) };
      writeJson(currentPath, current);
      say(`${turnLabel}: curation turn starting (${describeSettings(launch.shortName, settings)}, ${describeWatch(launch.id, settings)})${picked.billing === 'credits' ? ` · on credits (${picked.why})` : ''} · large list: ${route.basis} (${route.why})`);
      const t0 = deps.now().getTime();
      const tool = gatewayLaunch({ provider: providerOf(launch), model: settings.model, bin: launch.spec.bin, args, billing: picked.billing, runnerAdmission: true });
      try {
        const pending = runnerSession(tool, { cwd, logPath: `${out}.jsonl`,
          onSpawn: childPid => { current.session_pid = childPid; writeJson(currentPath, current); },
          ...watchFor(launch, settings, { prompt, name, checkInText: managerCheckInPrompt, onCheckIn: count => writeJson(currentPath, { ...current, check_ins: count }) }),
          // Nobody watches: the hook refuses Martin's acts (HEADLESS_RULES). The manager role is what the publish guard reads.
          env: { MC_HEADLESS: '1', MC_ROLE: roleName, MC_TOOL: settings.tool, ...(settings.model ? { MC_MODEL: settings.model } : {}), MC_SCRATCH: scratch },
          unsetEnv: ['MC_HORIZON', 'MC_GOAL', 'MC_PROGRAMME', 'MC_PROJECT', 'MC_STEP', 'MC_REPO', 'MC_WORKAREA', 'MC_REVIEW_HEAD', 'MC_REVIEW_PR', 'MC_REVIEW_SEEN', 'MC_REVIEW_WRITE_BACK', 'MC_SESSION_STARTED', ...dropEnv(launch)] });
        admission.release?.();
        result = await pending;
      } catch (error) { result = { status: 1, stdout: '', stderr: error.message || String(error) }; }
      writeSessionLogs(out, result);
      const refusal = gatewayRefusal(tool, result);
      if (refusal) {
        const skipped = recordReserveWait(refusal, { name: turnLabel, kind: 'manager', settings, result, t0 });
        lock(root, () => {
          const path = curationStatePath(root);
          if (deps.read(path) !== startedCuration) return;
          if (priorCuration === null) remove(path); else deps.write(path, priorCuration);
        }, { strict: true, name: 'curation-admission' });
        return skipped;
      }
      const read = readSessionOutput({ toolId: launch.id, stdout: result.stdout || '', stderr: result.stderr || '', exitCode: result.status, timedOut: result.timedOut, stalled: result.stalled, now: deps.now(), model: settings.model });
      noteWindows({ name, launch }, result.stdout || '');
      noteOfflineEnding(name, read.interrupted, { startedAt: t0 });
      recordRefusal({ name, launch, route }, read, picked.billing);
      refuseProvider(read, launch, picked.billing, settings.model);
      const seconds = Math.round((deps.now().getTime() - t0) / 1000);
      // An ending the provider caused says nothing about the area texts (`providerCutShort`): a quota, any interruption its
      // reader names, or a session the host refused every tool (`hostRefusedEnding`) counts for nothing. The turn is what a
      // curation session produces, so none produced anything of its own.
      const hostRefused = hostRefusedEnding(turnLabel, launch, result);
      const cutShort = providerCutShort({ produced: false, read, hostRefused });
      let note = hostRefused ? 'host-refused' : read.note;
      if (cutShort) {
        // Nothing was read of the area texts: the cadence is given back.
        writeJson(curationStatePath(root), curationState({ started: before?.started ?? null, bases: before?.bases ?? {} }));
        say(`${turnLabel}: curation cut short by ${settings.tool}:${settings.model ?? '-'} (${note}) — the cadence is given back`);
      } else if (result.status === 0 && !result.timedOut) {
        writeJson(curationStatePath(root), curationState({ started: stamp(), bases: Object.fromEntries(Object.entries(worktrees.heads).filter(([, head]) => head)) }));
        note = `${read.note},curated`;
      } else {
        note = `curation session exited ${result.status ?? 1} (${read.note})`;
        say(`${turnLabel}: curation failed — ${note}; the next turn waits for the cadence`);
      }
      if (cutShort !== 'host') countCutShort(launch, settings, cutShort === 'provider');
      logRun({ ...read, ts: stamp(), name: turnLabel, kind: 'manager', exit: result.status, seconds, pr: '-', note, model: settings.model, cls: 'build', tool: settings.tool, effort: settings.effort, billing: picked.billing });
      say(`${turnLabel}: manager done rc=${result.status} ${seconds}s turns=${read.turns} note=${note}`);
      return 'ran';
    } finally {
      remove(currentPath);
      try {
        if (scratch) { writeJson(join(scratch, SCRATCH_MARKER), { ...marker, ended: stamp(), exit: result?.status ?? null }); await reclaimSessionExports(scratch, name); }
      } finally {
        try {
          if (worktrees?.ok) {
            const settled = settleCurationWorktrees({ git: deps.git, repos: areaSet, paths: worktrees.paths, branches: worktrees.branches });
            for (const keep of settled.kept) if (!retainedSaid.has(keep.path)) { retainedSaid.add(keep.path); say(`${turnLabel}: worktree ${keep.path} was kept — ${keep.why}`); }
          }
        } finally { admission?.release?.(); dropSlot(); }
      }
    }
  }

  const mendState = (repo) => ({ root, repo, read: deps.read, write: writeJson, lock });

  /** Each goal whose pick is held by main's wait is said once while it lasts, by the repairs it waits for (`waitSaid`). */
  const waitSaid = new Map();
  function heldForMain(goal) {
    const waits = buildWaitsForMain(goal, { root, read: deps.read });
    const name = goalName(goal);
    if (!waits.length) { waitSaid.delete(name); return false; }
    const key = waits.map(({ repo, ids }) => `${repo} (${ids.join(', ')})`).join('; ');
    if (waitSaid.get(name) !== key) { say(`${name}: waits for main's repair in ${key}`); waitSaid.set(name, key); }
    return true;
  }

  // An idle lane notices newly queued main reds on the existing control poll,
  // not after its ten-minute idle sleep. Unstartable existing work does not spin.
  function mainMendTicket() {
    return repos.flatMap((repo) => {
      try { return readMainMends(mendState(repo.name)).filter((entry) => entry.state === 'queued').map((entry) => entry.id); }
      catch { return []; } // mainMendWork reports the unreadable state at the next pick.
    }).sort().join(',');
  }

  function mainMendWork(names, passed) {
    const held = new Set(stepsHeld().map((item) => item.name));
    return names.flatMap((repo) => {
      let entries;
      try {
        // A runner that carries the move repairs memoro on production, not on main.
        if (repo === PRODUCTION_REPO && deps.moveTick) {
          for (const entry of dropQueuedOfMain(mendState(repo), { now: () => deps.now() })) say(`${repo}: main-red ${entry.id.slice(0, 8)} (${entry.file}) dropped — ${entry.answered.reason}`);
        }
        entries = readMainMends(mendState(repo));
      }
      catch (error) { say(`${repo}: main-mend state unreadable — ${error.message}`); return []; }
      // A dead runner's launch is an unsuccessful attempt, never a permanent running row.
      if (entries.some((entry) => entry.state === 'running' && !claims.has(entry.owner) && !held.has(entry.owner))) {
        updateMainMends(mendState(repo), (current) => {
          for (const entry of current) if (entry.state === 'running' && !claims.has(entry.owner) && !held.has(entry.owner)) failMainMend(entry, 'runner ended during the main-red session');
        });
        entries = readMainMends(mendState(repo));
      }
      const groups = new Map();
      for (const entry of entries.filter((entry) => entry.state === 'queued' && !entry.release_branch)) {
        // One session at a time on production: a red found while it runs is that session's to take
        // (`mc repo mend production reds`), and what it left is the next one's.
        if (entry.production && entries.some((one) => one.production && (one.state === 'running' || claims.has(one.owner) || held.has(one.owner)))) continue;
        const key = entry.production || entry.branch || entry.finder;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(entry);
      }
      const work = [...groups.values()].map((batch) => {
        if (batch[0].production) batch.sort((a, b) => Number(Boolean(b.branch)) - Number(Boolean(a.branch)));
        const branch = mainMendBranch(repo, batch);
        return { name: `main-red:${branch}`, repo, kind: 'mend', variant: null, since: batch[0].created,
          mainMend: batch, branch, priority: 0 };
      });
      return work.filter((item) => !passed.has(item.name) && !claims.has(item.name) && !held.has(item.name));
    });
  }

  async function mainMendPass(item, { lane }) {
    const { name, repo: repoName } = item;
    claims.add(name); claimRepos.set(name, repoName);
    try {
      const outcome = await runMainMend(item, { lane });
      if (outcome === 'stop') return { ran: 0, stop: true };
      if (outcome === 'skipped:disk' || outcome === 'skipped:disk-busy') return { ran: 0, waited: outcome };
      return outcome === 'ran' ? { ran: 1, name, step: null, goal: false } : { ran: 0 };
    } finally { claims.delete(name); claimRepos.delete(name); }
  }

  function returnMendToQueue(entry) {
    entry.state = 'queued';
    delete entry.owner;
    delete entry.session_log;
  }
  async function runMainMend(item, { lane }) {
    const { name, repo: repoName, branch } = item;
    const repo = repos.find((repo) => repo.name === repoName);
    const roleName = branch.startsWith('mend/main-') ? MEND_ROLE : PRODUCTION_ROLE;
    const role = deps.role(roleName);
    if (!role?.overlay) return 'skipped:role-missing';
    const route = routeClass('mend');
    if (!route.ok) return noCapacity(name, route.reason);
    const settings = routedSettings(null, null, { kind: 'goal', candidate: route.candidate });
    const launch = deps.launch(settings.tool);
    if (!launch?.ok) return 'skipped:tool-missing';
    const slot = await waitForSlot(name, { repo: repoName, lane });
    if (slot !== 'ok') return slot === 'stop' ? 'stop' : 'skipped:update';
    let admission;
    const currentPath = paths.currentFor(repoName, lane);
    let scratch; let marker; let out; let claimed = false; let result; let reserveRefusal; let cutShort = false;
    const ids = new Set(item.mainMend.map((entry) => entry.id));
    const state = mendState(repoName);
    /** The rows this session has, those it took while it ran included. */
    const mine = (entry) => entry.owner === name && entry.session_log === `${out}.jsonl`;
    try {
      const picked = await billingFor(launch, route, settings.model);
      if (picked.billing === 'unavailable') return noCapacity(name, picked.why);
      admission = disk ? await disk.admit({ trigger: 'session:start', what: 'no session', hold: true }) : { admitted: true };
      if (!admission.admitted) return admission.busy ? 'skipped:disk-busy' : 'skipped:disk';
      if (offlineHeld()) return 'skipped:offline';
      const worktree = item.mainMend[0].worktree || join(root, 'runner', 'work', branch.replace('/', '-'), repoName);
      if (!deps.exists(worktree)) {
        const fetched = deps.git(repo.path, ['fetch', '--quiet', 'origin']);
        if (!fetched.ok) return 'skipped:fetch';
        // A repair on production starts from production's head, and the mend of the way back from its branch.
        const [first] = item.mainMend;
        const start = first.production ? `origin/${PRODUCTION_BRANCH}` : first.back ? `origin/${branch}` : undefined;
        const added = addBranchWorktree({ git: deps.git, bare: repo.path, path: worktree, branch, ...(start ? { start } : {}) });
        if (!added.ok) { say(`${name}: worktree not made — ${added.stderr || 'git failed'}`); return 'skipped:worktree'; }
        if (first.back && added.existed && !deps.git(worktree, ['merge', '--ff-only', `origin/${branch}`]).ok) say(`${name}: ${branch} is not fast-forwarded to origin — mc publish will not force it`);
      }
      await deps.attachDeps(worktree);
      const rechecked = await admission.recheck?.();
      if (rechecked && !rechecked.admitted) return 'skipped:disk';
      if (stopRequested()) return 'stop';
      if (updateRequested()) return 'skipped:update';
      const ts = stamp().replace(/[-:]/gu, '');
      const stem = `main-red-${repoName}-${branch.split('-').at(-1)}-${ts}-${randomUUID().slice(0, 8)}`;
      out = join(paths.log, stem);
      scratch = join(paths.scratch, stem);
      marker = { schema: SCRATCH_SCHEMA, version: 1, owner: 'runner', runner_pid: pid, session: name, kind: 'mend', stem, started: stamp() };
      deps.mkdir(scratch); writeJson(join(scratch, SCRATCH_MARKER), marker);
      const entries = updateMainMends(state, (all) => {
        const batch = all.filter((entry) => ids.has(entry.id));
        if (batch.some((entry) => entry.state !== 'queued')) return [];
        for (const entry of batch) Object.assign(entry, { state: 'running', branch, worktree, owner: name, session_log: `${out}.jsonl` });
        return batch;
      });
      if (!entries.length) return 'skipped:claimed';
      claimed = true;
      const history = readMainMends(state).filter((entry) => entries.some((current) => current.file === entry.file) && ['landed', 'dropped'].includes(entry.state));
      let prompt = mainMendPrompt({ repo: repoName, entries, branch, worktree, history, exists: existsSync });
      const instructions = instructionsFor(launch.id, role.overlay);
      const argsFor = (prompt) => headlessArgs({ toolId: launch.id, adapter: launch.adapter, model: settings.model, effort: settings.effort, advisor: settings.advisor, instructions, prompt, profileArgs, cache: role.cache });
      let args = argsFor(prompt);
      if (args.some((arg) => Buffer.byteLength(arg, 'utf8') > PROMPT_LIMIT_BYTES)) {
        const promptPath = join(scratch, 'mend-prompt.md');
        deps.write(promptPath, prompt);
        prompt = `Read the complete repair task and its evidence in ${promptPath} before making changes. Follow the task there in this worktree.`;
        args = argsFor(prompt);
      }
      const current = { name, kind: 'mend', variant: null, repo: repoName, lane, pid, worktree, started: stamp(), tool: settings.tool, model: settings.model,
        effort: settings.effort, billing: picked.billing,
        ...(marked?.generation ? { generation: marked.generation } : {}), ...(deps.identity?.(pid) || {}),
        role: roleRecord({ name: roleName, source: roleSourceOf(role) || 'canon', overlay: role.overlay, instructions }) };
      writeJson(currentPath, current);
      say(`${name}: main-red mend starting (${settings.tool} ${settings.model})`);
      const t0 = deps.now().getTime();
      const tool = gatewayLaunch({ provider: providerOf(launch), model: settings.model, bin: launch.spec.bin, args, billing: picked.billing, runnerAdmission: true });
      const pending = runnerSession(tool, { cwd: worktree, logPath: `${out}.jsonl`,
        onSpawn: (childPid) => { current.session_pid = childPid; writeJson(currentPath, current); },
        ...watchFor(launch, settings, { prompt, name, checkInText: () => 'Continue the mend in this worktree. No goal or LOG.md. Run the gates and land or publish as the prompt says.' }),
        env: { MC_HEADLESS: '1', MC_ROLE: roleName, MC_REPO: repoName, MC_WORKAREA: worktree, MC_TOOL: settings.tool, MC_MODEL: settings.model, MC_SCRATCH: scratch },
        unsetEnv: ['MC_GOAL', 'MC_PROGRAMME', 'MC_PROJECT', 'MC_STEP', ...dropEnv(launch)] });
      admission.release?.();
      result = await pending;
      writeSessionLogs(out, result);
      reserveRefusal = gatewayRefusal(tool, result);
      if (reserveRefusal) {
        return recordReserveWait(reserveRefusal, { name, kind: 'mend', settings, result, t0 });
      }
      const read = readSessionOutput({ toolId: launch.id, stdout: result.stdout, stderr: result.stderr, exitCode: result.status, timedOut: result.timedOut, stalled: result.stalled, now: deps.now(), model: settings.model });
      noteWindows({ name, launch }, result.stdout);
      noteOfflineEnding(name, read.interrupted, { startedAt: t0 });
      recordRefusal({ name, launch, route }, read, picked.billing);
      refuseProvider(read, launch, picked.billing, settings.model);
      // A mend that published nothing and ended on its provider is back in its queue with no attempt spent (`providerCutShort`).
      // A main-red mend published when a row left `running`.
      const produced = readMainMends(state).some((entry) => (ids.has(entry.id) || mine(entry)) && !(entry.state === 'running' && entry.owner === name && entry.session_log === `${out}.jsonl`));
      const hostRefused = hostRefusedEnding(name, launch, result, { spoke: produced });
      const cut = providerCutShort({ produced, read, hostRefused });
      const seconds = Math.round((deps.now().getTime() - t0) / 1000);
      const note = hostRefused ? 'host-refused' : read.note;
      if (cut) {
        cutShort = true;
        say(`${name}: main-red mend cut short by ${settings.tool}:${settings.model ?? '-'} (${note}, ${seconds} s) — back in the queue, no attempt spent`);
      }
      if (cut !== 'host') countCutShort(launch, settings, cut === 'provider');
      logRun({ ts: stamp(), name, kind: 'mend', exit: result.status, seconds, pr: '-', turns: read.turns, input: read.input, output: read.output, cacheRead: read.cacheRead, cacheWrite: read.cacheWrite, session: read.session, note, model: settings.model, cls: '-', tool: settings.tool, effort: settings.effort, billing: picked.billing, cost: read.cost });
      return 'ran';
    } finally {
      try {
        const own = claimed ? readMainMends(state).filter(mine) : [];
        const landed = own.filter((entry) => entry.production && entry.state === 'landed');
        if (landed.length) say(`mc: repaired on production by one session: ${landed.map((entry) => entry.file.replace(/^command:/u, '')).join(', ')} — production at ${String(landed.at(-1).landed_commit).slice(0, 7)}`);
        const already = result && !landed.length ? repairedBefore({ mainMend: own.filter((entry) => entry.state === 'running') }, result) : null;
        // mc publish and the merger may already have advanced these rows. Never overwrite them.
        if (claimed) updateMainMends(state, (entries) => {
          for (const entry of entries) {
            if (entry.state !== 'running' || entry.owner !== name || entry.session_log !== `${out}.jsonl`) continue;
            if (reserveRefusal || cutShort) returnMendToQueue(entry);
            else if (already && !entry.check) {
              Object.assign(entry, { state: 'landed', landed_commit: already, reason: `nothing left to repair at ${already.slice(0, 7)}: an earlier repair on production holds it` });
              say(`mc: ${entry.file} needed no repair of its own — production at ${already.slice(0, 7)} holds an earlier one; it is run again there`);
            } else if (result?.spawnError) failMainMend(entry, `could not start the mend session (${result.spawnError}); inspect ${out}.json.err`);
            else failMainMend(entry, `session ended without ${entry.production ? 'landing it' : 'a published PR'} (exit ${result?.status ?? 'unknown'}); inspect ${entry.session_log}`);
          }
        });
      } finally {
        remove(currentPath);
        try {
          if (scratch) {
            writeJson(join(scratch, SCRATCH_MARKER), { ...marker, ended: stamp(), exit: result?.status ?? null });
            await reclaimSessionExports(scratch, name);
          }
        } finally { admission?.release?.(); dropSlot(); }
      }
      sweepMendWorktrees(repo, (entry) => entry.owner !== name && (claims.has(entry.owner) || stepsHeld().some((held) => held.name === entry.owner)));
    }
  }

  // ----------------------------------------------------------- deploy-mend
  // A deploy stopped by a technical fault is repaired by a goal-less mend session and shipped once more by
  // the runner (deploy-repair.js; docs/technical/mc-deploy.md, "A stop that is repaired").
  const deployMendState = () => ({ root, read: deps.read, write: writeJson, lock });
  const deployMendTree = (branch, repoName) => join(root, 'runner', 'work', branch.replace('/', '-'), repoName);

  /** The queued requests, so an idle lane notices a new one on the control poll. */
  function deployMendTicket() {
    try { return readDeployMends(deployMendState()).filter((entry) => entry.state === 'queued').map((entry) => entry.id).sort().join(','); }
    catch { return ''; } // deployMendWork reports the unreadable state at the next pick.
  }

  function deployMendWork(names, passed) {
    if (!names.includes('memoro-cli') || !DEPLOY_REPOS.every((name) => repos.some((repo) => repo.name === name))) return [];
    const held = new Set(stepsHeld().map((item) => item.name));
    const busy = (entry) => claims.has(entry.owner) || held.has(entry.owner);
    let entries;
    try { entries = readDeployMends(deployMendState()); }
    catch (error) { say(`deploy-mend state unreadable — ${error.message}`); return []; }
    // A dead runner's launch is an unsuccessful attempt, never a permanent running row.
    if (entries.some((entry) => entry.state === 'running' && !busy(entry))) {
      updateDeployMends(deployMendState(), (current) => {
        for (const entry of current) if (entry.state === 'running' && !busy(entry)) failDeployMend(entry, 'runner ended during the deploy-mend session');
      });
      entries = readDeployMends(deployMendState());
    }
    return entries.filter((entry) => entry.state === 'queued' && !busy(entry) && !deployMendRelease(entry)).map((entry) => {
      const branch = deployMendBranch(entry);
      return { name: `deploy-mend:${branch}`, repo: 'memoro-cli', kind: 'mend', variant: null, since: entry.created, deployMend: entry, branch, priority: 0 };
    }).filter((item) => !passed.has(item.name) && !claims.has(item.name) && !held.has(item.name));
  }

  async function deployMendPass(item, { lane }) {
    const { name, repo: repoName } = item;
    claims.add(name); claimRepos.set(name, repoName);
    try {
      const outcome = await runDeployMend(item, { lane });
      if (outcome === 'stop') return { ran: 0, stop: true };
      if (outcome === 'skipped:disk' || outcome === 'skipped:disk-busy') return { ran: 0, waited: outcome };
      return outcome === 'ran' ? { ran: 1, name, step: null, goal: false } : { ran: 0 };
    } finally { claims.delete(name); claimRepos.delete(name); }
  }

  async function runDeployMend(item, { lane }) {
    const { name, repo: repoName, branch } = item;
    const request = item.deployMend;
    const role = deps.role(MEND_ROLE);
    if (!role?.overlay) return 'skipped:role-missing';
    const route = routeClass('mend');
    if (!route.ok) return noCapacity(name, route.reason);
    const settings = routedSettings(null, null, { kind: 'goal', candidate: route.candidate });
    const launch = deps.launch(settings.tool);
    if (!launch?.ok) return 'skipped:tool-missing';
    const slot = await waitForSlot(name, { repo: repoName, lane });
    if (slot !== 'ok') return slot === 'stop' ? 'stop' : 'skipped:update';
    let admission;
    const currentPath = paths.currentFor(repoName, lane);
    let scratch; let marker; let out; let claimed = false; let result; let reserveRefusal; let cutShort = false;
    const state = deployMendState();
    try {
      const picked = await billingFor(launch, route, settings.model);
      if (picked.billing === 'unavailable') return noCapacity(name, picked.why);
      admission = disk ? await disk.admit({ trigger: 'session:start', what: 'no session', hold: true }) : { admitted: true };
      if (!admission.admitted) return admission.busy ? 'skipped:disk-busy' : 'skipped:disk';
      if (offlineHeld()) return 'skipped:offline';
      // Both repositories, each on the request's branch from its origin/main.
      const worktrees = DEPLOY_REPOS.map((repoNameOf) => ({ repo: repoNameOf, path: deployMendTree(branch, repoNameOf) }));
      for (const tree of worktrees) {
        const repo = repos.find((item) => item.name === tree.repo);
        if (deps.exists(tree.path)) continue;
        const fetched = deps.git(repo.path, ['fetch', '--quiet', 'origin']);
        if (!fetched.ok) return 'skipped:fetch';
        const added = addBranchWorktree({ git: deps.git, bare: repo.path, path: tree.path, branch });
        if (!added.ok) { say(`${name}: ${tree.repo} worktree not made — ${added.stderr || 'git failed'}`); return 'skipped:worktree'; }
      }
      for (const tree of worktrees) await deps.attachDeps(tree.path);
      const rechecked = await admission.recheck?.();
      if (rechecked && !rechecked.admitted) return 'skipped:disk';
      if (stopRequested()) return 'stop';
      if (updateRequested()) return 'skipped:update';
      const cwd = worktrees.find((tree) => tree.repo === repoName).path;
      const ts = stamp().replace(/[-:]/gu, '');
      const stem = `deploy-mend-${branch.split('-').at(-1)}-${ts}-${randomUUID().slice(0, 8)}`;
      out = join(paths.log, stem);
      scratch = join(paths.scratch, stem);
      marker = { schema: SCRATCH_SCHEMA, version: 1, owner: 'runner', runner_pid: pid, session: name, kind: 'mend', stem, started: stamp() };
      deps.mkdir(scratch); writeJson(join(scratch, SCRATCH_MARKER), marker);
      const claimedNow = updateDeployMends(state, (all) => {
        const entry = all.find((found) => found.id === request.id);
        if (entry?.state !== 'queued') return null;
        Object.assign(entry, { state: 'running', branch, worktrees: Object.fromEntries(worktrees.map((tree) => [tree.repo, tree.path])), owner: name, session_log: `${out}.jsonl`, prs: [] });
        return entry;
      });
      if (!claimedNow) return 'skipped:claimed';
      claimed = true;
      const prompt = deployMendPrompt({ entry: request, branch, worktrees, root });
      const instructions = instructionsFor(launch.id, role.overlay);
      const args = headlessArgs({ toolId: launch.id, adapter: launch.adapter, model: settings.model, effort: settings.effort, advisor: settings.advisor, instructions, prompt, profileArgs, cache: role.cache });
      const current = { name, kind: 'mend', variant: null, repo: repoName, lane, pid, worktree: cwd, started: stamp(), tool: settings.tool, model: settings.model,
        effort: settings.effort, billing: picked.billing,
        ...(marked?.generation ? { generation: marked.generation } : {}), ...(deps.identity?.(pid) || {}),
        role: roleRecord({ name: MEND_ROLE, source: roleSourceOf(role) || 'canon', overlay: role.overlay, instructions }) };
      writeJson(currentPath, current);
      say(`${name}: deploy-mend starting (${settings.tool} ${settings.model})`);
      const t0 = deps.now().getTime();
      const tool = gatewayLaunch({ provider: providerOf(launch), model: settings.model, bin: launch.spec.bin, args, billing: picked.billing, runnerAdmission: true });
      const pending = runnerSession(tool, { cwd, logPath: `${out}.jsonl`,
        onSpawn: (childPid) => { current.session_pid = childPid; writeJson(currentPath, current); },
        ...watchFor(launch, settings, { prompt, name, checkInText: () => 'Continue the deploy-mend in these worktrees. No goal or LOG.md. Publish with mc publish, or end with mc repo mend deploy <id> repaired.' }),
        env: { MC_HEADLESS: '1', MC_ROLE: MEND_ROLE, MC_REPO: repoName, MC_DEPLOY_MEND: request.id, MC_WORKAREA: cwd, MC_TOOL: settings.tool, MC_MODEL: settings.model, MC_SCRATCH: scratch },
        unsetEnv: ['MC_GOAL', 'MC_PROGRAMME', 'MC_PROJECT', 'MC_STEP', ...dropEnv(launch)] });
      admission.release?.();
      result = await pending;
      writeSessionLogs(out, result);
      reserveRefusal = gatewayRefusal(tool, result);
      if (reserveRefusal) {
        return recordReserveWait(reserveRefusal, { name, kind: 'mend', settings, result, t0 });
      }
      const read = readSessionOutput({ toolId: launch.id, stdout: result.stdout, stderr: result.stderr, exitCode: result.status, timedOut: result.timedOut, stalled: result.stalled, now: deps.now(), model: settings.model });
      noteWindows({ name, launch }, result.stdout);
      noteOfflineEnding(name, read.interrupted, { startedAt: t0 });
      recordRefusal({ name, launch, route }, read, picked.billing);
      refuseProvider(read, launch, picked.billing, settings.model);
      // A deploy mend that published nothing and ended on its provider is back in its queue with no attempt spent (`providerCutShort`).
      const mine = readDeployMends(state).find((found) => found.id === request.id);
      const produced = !mine || mine.state !== 'running' || mine.owner !== name || mine.session_log !== `${out}.jsonl` || (mine.prs || []).length > 0;
      const hostRefused = hostRefusedEnding(name, launch, result, { spoke: produced });
      const cut = providerCutShort({ produced, read, hostRefused });
      const seconds = Math.round((deps.now().getTime() - t0) / 1000);
      const note = hostRefused ? 'host-refused' : read.note;
      if (cut) {
        cutShort = true;
        say(`${name}: deploy mend cut short by ${settings.tool}:${settings.model ?? '-'} (${note}, ${seconds} s) — back in the queue, no attempt spent`);
      }
      if (cut !== 'host') countCutShort(launch, settings, cut === 'provider');
      logRun({ ts: stamp(), name, kind: 'mend', exit: result.status, seconds, pr: '-', turns: read.turns, input: read.input, output: read.output, cacheRead: read.cacheRead, cacheWrite: read.cacheWrite, session: read.session, note, model: settings.model, cls: '-', tool: settings.tool, effort: settings.effort, billing: picked.billing, cost: read.cost });
      return 'ran';
    } finally {
      try {
        // mc publish, the merger and the session's own `repaired` may already have advanced the row. Never overwrite them.
        if (claimed) updateDeployMends(state, (all) => {
          const entry = all.find((found) => found.id === request.id);
          if (entry?.state !== 'running' || entry.owner !== name || entry.session_log !== `${out}.jsonl`) return;
          if ((entry.prs || []).length) entry.state = 'published';
          else if (reserveRefusal || cutShort) returnMendToQueue(entry);
          else failDeployMend(entry, `session ended without a published PR or repaired (exit ${result?.status ?? 'unknown'}); inspect ${entry.session_log}`);
        });
      } finally {
        remove(currentPath);
        try {
          if (scratch) {
            writeJson(join(scratch, SCRATCH_MARKER), { ...marker, ended: stamp(), exit: result?.status ?? null });
            await reclaimSessionExports(scratch, name);
          }
        } finally { admission?.release?.(); dropSlot(); }
      }
    }
  }

  /** The reason each goal's review last waited on, so it is said once. */
  const reviewWaits = new Map();
  /** The problems each programme's invalid record was last said with, so they are said once. */
  const invalidSaid = new Map();
  /** The hold each goal was last said to be held by (`by|at`), so a hold is said once. */
  const holdsSaid = new Map();
  /**
   * Whether `goal` is held (`mc goal hold`, read now). A held goal gets no delivery or decision session;
   * the first pass that would have started one says so, once for each hold.
   */
  function goalRelease(goal, revision) {
    const dir = join(programsHome(deps.env), goal.programme);
    return repairGoalAdmission(dir, goal.goal, { read: deps.read, revision });
  }

  function heldBy(goal) {
    const name = goalName(goal);
    const programme = readRecord(join(programsHome(deps.env), goal.programme), { read: deps.read });
    const repair = programme.record?.repair && goalRelease(goal)?.problems?.[0];
    if (repair || (programme.status === 'valid' && programme.record.state === 'draft')) {
      const key = `order:${repair || goal.programme}`;
      if (holdsSaid.get(name) !== key) {
        say(`${name}: ${repair || `${goal.programme} is draft`} — no session is started`);
        holdsSaid.set(name, key);
      }
      return true;
    }
    // A goal that is a part of an order is built from its part: one whose part is no longer a heading of the order starts no session.
    if (goal.part !== undefined && !FINISHED.includes(goal.stage) && !partOfOrder(orderText({ home: programsHome(deps.env), programme: goal.programme, read: deps.read }), goal.part)) {
      const key = `part:${goal.part}`;
      if (holdsSaid.get(name) !== key) {
        say(`${name}: ${partLeftWords(goal.part)} — no session is started`);
        holdsSaid.set(name, key);
      }
      return true;
    }
    const hold = readHold(goal.dir, deps.read);
    if (!hold) { holdsSaid.delete(name); return false; }
    const key = `${hold.by}|${hold.at}`;
    if (holdsSaid.get(name) !== key) {
      say(`${name}: held by ${hold.by ?? '—'} since ${hold.at ?? '—'} — no session is started (${hold.reason ?? '—'})`);
      holdsSaid.set(name, key);
    }
    return true;
  }
  // When `settleLanded` last asked GitHub, epoch ms.
  let lastSettle = -Infinity;

  /**
   * The route a goal's review runs on: the first review candidate (`mc model`)
   * that can run on its plan now, as `{ ok, route, settings }`, or `{ reason }`
   * when it may not run now. A candidate whose model is the goal's last build
   * entry's — the heading's `<tool> <model>` — is taken only when no other
   * candidate can run on its plan; a review never waits for want of another
   * model (`chooseReview`, model-choice.js).
   */
  function reviewRoute(goal, { cloud = false } = {}) {
    const built = lastBuildEntry(goal.log);
    const route = routeClass(REVIEW_CLASS, { avoid: built?.model ? { tool: built.tool, model: built.model } : null, cloud });
    if (!route.ok) return { reason: route.reason };
    return { ok: true, route, settings: routedSettings(null, null, { kind: 'goal', candidate: route.candidate }) };
  }

  /**
   * The open pull request on a goal's branch, as `{ number, head }`, or
   * `{ error }` when GitHub cannot say, or null when there is none.
   */
  function goalPr(repo, branch) {
    const asked = deps.gh(repo.path, ['pr', 'list', '--state', 'open', '--head', branch, '--json', 'number,headRefOid']);
    if (!asked.ok) return { error: lastLine(asked) || 'gh failed' };
    try {
      const [pr] = JSON.parse(asked.stdout || '[]');
      return pr ? { number: pr.number, head: pr.headRefOid } : null;
    } catch (error) {
      return { error: error.message };
    }
  }

  /**
   * Goals written before phases, with `after`, given their phase by the depth
   * of that chain, and goals written before stages given theirs from their
   * status and log (`phaseGoals`, as `mc goal convert` does), each
   * with a runner entry. A pass with nothing to convert writes nothing.
   */
  function convertAfter() {
    const answers = phaseGoals({ home: programsHome(deps.env), list: deps.list, read: deps.read, write: deps.write, now: deps.now(), tool: 'runner' });
    for (const answer of answers) say(answer.problems ? `goal:${answer.name}: not converted — ${answer.problems.join('; ')}` : `goal:${answer.name}: phase ${answer.phase}, ${answer.stage} · ${answer.status}${answer.from ? ` (was ${answer.from})` : ''}`);
  }

  /**
   * The head a repair on production found nothing left to repair at, or null. A red is measured at the moved
   * commit, and a repair landed since can hold it. Only a session that ended well, with nothing changed, on a head
   * of production with a repair the red was not measured with; the move runs the red again there, which decides.
   */
  function repairedBefore({ mainMend }, result) {
    const [first] = mainMend;
    if (!first?.production || result.status !== 0 || result.timedOut || result.stalled) return null;
    const worktree = readMainMends(mendState(PRODUCTION_REPO)).find((entry) => entry.id === first.id)?.worktree;
    const asked = (args) => { const r = deps.git(worktree, args); return r.ok ? String(r.stdout ?? '').trim() : null; };
    const head = worktree && asked(['rev-parse', 'HEAD']);
    if (!head || asked(['status', '--porcelain']) !== '') return null;
    if (asked(['merge-base', '--is-ancestor', head, `origin/${PRODUCTION_BRANCH}`]) === null) return null;
    const newer = (entry) => entry.base !== head && asked(['merge-base', '--is-ancestor', entry.base, head]) !== null;
    return mainMend.every(newer) ? head : null;
  }

  /** The finished repairs' trees, removed by the one rule (`removeFinishedWorktrees`); `busy(entry)` is the runner's own claim on an entry's owner. */
  function sweepMendWorktrees(repo, busy) {
    const swept = removeFinishedWorktrees({ ...mendState(repo.name), repoPath: repo.path, git: deps.git, exists: deps.exists, busy,
      currents: () => paths.currents().map((path) => { try { return JSON.parse(deps.read(path))?.worktree ?? null; } catch { return null; } }) });
    for (const { path, reason } of swept.kept) say(`${repo.name}: finished main-red worktree retained at ${path} — ${reason}`);
    return swept;
  }

  /** Restore a published handoff after a crash; ordinary queueing is idempotent. */
  function settleMainMends() {
    const pending = deps.pendingMerges ? deps.pendingMerges(root) : [];
    const held = new Set(stepsHeld().map((item) => item.name));
    for (const repo of repos) {
      let entries;
      try { entries = readMainMends(mendState(repo.name)); }
      catch (error) { say(`${repo.name}: main-mend state unreadable — ${error.message}`); continue; }
      for (const pr of new Set(entries.filter((entry) => entry.state === 'published').map((entry) => entry.pr))) {
        const batch = entries.filter((entry) => entry.pr === pr && entry.state === 'published');
        if (batch.some((entry) => claims.has(entry.owner) || held.has(entry.owner))) continue;
        const job = pending.find((job) => job.repo === repo.name && Number(job.pr) === pr);
        if (job && job.state !== 'red') continue;
        const status = prState(deps.gh, repo.path, pr);
        if (status === 'MERGED' || status === 'CLOSED') answerMainMend({ ...mendState(repo.name), pr, landed: status === 'MERGED', commit: status === 'MERGED' ? mergeCommitOf(repo, pr) : null, reason: 'pull request closed without merging' });
        else if (status === 'OPEN') {
          try { deps.queueMerge({ root, repo: repo.name, repoPath: repo.path, pr, branch: batch[0].branch, holder: { name: batch[0].owner }, now: deps.now() }); }
          catch (error) { say(`${repo.name}#${pr}: main-red delivery could not be restored — ${error.message}`); }
        }
      }
      sweepMendWorktrees(repo, (entry) => claims.has(entry.owner) || held.has(entry.owner));
    }
  }

  /** The repairs on `production`: what has ended is stopped, and its landed repairs go back to main. */
  function settleProduction() {
    const repo = repos.find((one) => one.name === PRODUCTION_REPO);
    if (!repo) return;
    settleProductionRepairs({ root, repoPath: repo.path, git: deps.git, gh: deps.gh, read: deps.read, write: writeJson, lock, say, now: deps.now,
      queueMerge: deps.queueMerge, pendingMerges: (at) => deps.pendingMerges ? deps.pendingMerges(at) : [],
      sessions: () => paths.currents().map((path) => { try { return JSON.parse(deps.read(path)); } catch { return null; } }),
      kill: (pid, signal) => (deps.killSession || process.kill.bind(process))(pid, signal) });
  }

  /** The repository's checkout by name, or null. */
  const repoOf = (name) => repos.find((repo) => repo.name === name) || null;
  /** Requests being settled now: a retry is one await long, and the next five-minute pass never starts a second. */
  const deployMendSettling = new Set();

  /** The merge commit of a landed pull request, or null when GitHub cannot say yet. */
  function mergeCommitOf(repo, pr) {
    const asked = deps.gh(repo.path, ['pr', 'view', String(pr), '--json', 'mergeCommit']);
    if (!asked.ok) return null;
    try { return JSON.parse(asked.stdout || 'null')?.mergeCommit?.oid || null; } catch { return null; }
  }

  /** The merge commits of a request's landed pull requests in one repository. */
  const mergedIn = (entry, repoName) => (entry.prs || []).filter((item) => item.repo === repoName && item.state === 'landed' && item.merge).map((item) => item.merge);

  /**
   * The repaired request's two conditions (D5): the runner's own code has every landed memoro-cli merge commit
   * as an ancestor, and main, which the retry's move takes, descends from every landed memoro merge commit.
   */
  function deployMendContained(entry) {
    const own = mergedIn(entry, 'memoro-cli');
    if (own.length) {
      const dir = mcCheckout({ exists: deps.exists });
      if (!dir || !marked?.commit) return { ok: false, kind: 'handover', why: 'the runner does not know its own code' };
      deps.git(dir, ['fetch', '-q', 'origin']);
      for (const oid of own) if (!deps.git(dir, ['merge-base', '--is-ancestor', oid, marked.commit]).ok) return { ok: false, kind: 'handover', why: `the runner's code does not hold ${oid.slice(0, 8)} yet` };
    }
    const picked = mergedIn(entry, 'memoro');
    if (picked.length) {
      const repo = repoOf('memoro');
      if (!repo) return { ok: false, kind: 'green', why: 'the repair cannot be read' };
      const lacks = (commit) => picked.find((oid) => !deps.git(repo.path, ['merge-base', '--is-ancestor', oid, commit]).ok);
      const missing = lacks('origin/main');
      if (missing) return { ok: false, kind: 'green', why: `main does not hold ${missing.slice(0, 8)} yet` };
      // The retry may start a move that ships the repair: not over a typed deploy, not beside a move without it.
      if (standingActive(deps.standingDeploy?.())) return { ok: false, kind: 'green', why: 'a typed deploy stands' };
      // A move under way that lacks the repair cannot be the retry's: it is waited out.
      const move = deps.openMove?.();
      if (move?.head && lacks(move.head)) return { ok: false, kind: 'green', why: 'the move in progress does not hold the repair' };
    }
    return { ok: true };
  }

  /** What a deploy under `holder` came to, from the record: `deployed`, `running`, `failed`, `refused`, or null. */
  function deployOutcomeOf(holder) {
    const row = deps.deploys().filter((item) => item.holder === holder).at(-1);
    return row ? { row, outcome: row.outcome === 'running' && !deployAlive(row, { alive }) ? 'failed' : row.outcome } : { row: null, outcome: null };
  }

  /**
   * The one retry, through the same gate and admission, under the runner's holder. A repair outside memoro
   * retries the same version. A repair in memoro needs a tested version holding it: the retry ships that one,
   * or makes a move and stands on it (`deploy-standing.js`).
   */
  async function retryDeploy(entry) {
    const holder = retryHolder(entry);
    let stop = null;
    let stood = null;
    const text = [];
    const sink = { write: (chunk) => { text.push(String(chunk)); return true; } };
    const env = { ...deps.env }; delete env.MC_HEADLESS;
    const needs = mergedIn(entry, 'memoro');
    const version = entry.rows.filter((row) => row.origin !== 'full-run').toSorted((a, b) => String(a.started).localeCompare(String(b.started))).at(-1)?.sha || null;
    try {
      await deps.deployRun([], {
        env, stdout: sink, stderr: sink, repos, root, holder: { name: holder }, retry: true, onStop: (found) => { stop = found; },
        onStand: (deploy) => { stood = deploy; },
        ...(needs.length ? { needs } : version ? { version } : {}),
      });
    } catch (error) { text.push(error.message); }
    if (stood) return { result: 'standing', standing: stood.id };
    const tail = text.join('').trim().split('\n').slice(-6).join(' | ').slice(0, 600);
    const { row, outcome } = deployOutcomeOf(holder);
    if (outcome === 'deployed') return { result: 'deployed' };
    if (stop && !stop.technical) return { result: 'stopped', reason: stop.row?.note || tail || 'the deploy stopped' };
    return { result: 'technical', reason: `the retry stopped: ${stop?.row?.note || row?.note || tail || 'no record of why'}` };
  }

  /** Settle one request: pull requests to landed, landed to repaired, repaired to the one retry, the retry to its end. */
  async function settleDeployMend(id) {
    const find = () => readDeployMends(deployMendState()).find((entry) => entry.id === id);
    let entry = find();
    if (!entry) return;
    // A request made for a release's stop has no release to repair or to retry on: it is closed, its copies kept.
    if (deployMendRelease(entry) && ['queued', 'repaired'].includes(entry.state)) {
      updateDeployMends(deployMendState(), (all) => {
        const found = all.find((item) => item.id === id);
        if (found) Object.assign(found, { state: 'dropped', reason: 'the release branch is gone' });
      });
      say(`deploy-mend ${id}: dropped — the release branch is gone`);
      return;
    }
    const held = new Set(stepsHeld().map((item) => item.name));
    const sessionBusy = claims.has(entry.owner) || held.has(entry.owner);
    const patch = (change) => updateDeployMends(deployMendState(), (all) => { const found = all.find((item) => item.id === id); return found ? change(found) : null; });
    if (entry.state === 'published' && !sessionBusy) {
      const pending = deps.pendingMerges ? deps.pendingMerges(root) : [];
      const answers = [];
      for (const item of entry.prs || []) {
        const repo = repoOf(item.repo);
        if (!repo) continue;
        if (item.state === 'open') {
          const job = pending.find((found) => found.repo === item.repo && Number(found.pr) === item.number);
          if (job && job.state !== 'red') continue;
          const status = prState(deps.gh, repo.path, item.number);
          if (status === 'CLOSED') answers.push({ item, landed: false });
          else if (status === 'MERGED') answers.push({ item, landed: true });
          else if (status === 'OPEN') {
            try { deps.queueMerge({ root, repo: item.repo, repoPath: repo.path, pr: item.number, branch: entry.branch, holder: { name: entry.owner }, now: deps.now() }); }
            catch (error) { say(`${item.repo}#${item.number}: deploy-mend delivery could not be restored — ${error.message}`); }
          }
        }
      }
      for (const { item, landed } of answers) answerDeployMend({ ...deployMendState(), repo: item.repo, pr: item.number, landed,
        now: deps.now, reason: 'pull request closed without merging' });
      entry = find();
      if (entry.state !== 'published') return;
      // The merge commit each landed pull request left, which the retry's two conditions are read from.
      const merges = new Map();
      for (const item of entry.prs || []) if (item.state === 'landed' && !item.merge) { const oid = mergeCommitOf(repoOf(item.repo), item.number); if (oid) merges.set(`${item.repo}#${item.number}`, oid); }
      patch((found) => {
        for (const item of found.prs || []) if (merges.has(`${item.repo}#${item.number}`)) item.merge = merges.get(`${item.repo}#${item.number}`);
        if (found.state === 'published' && found.prs?.length && found.prs.every((item) => item.state === 'landed' && item.merge)) Object.assign(found, { state: 'repaired', repaired_by: 'merge' });
      });
      entry = find();
    }
    const stands = entry.state === 'retrying' && !deployMendSettling.has(`retry:${id}`) ? deps.standingDeploy?.() : null;
    const stoodFor = stands && stands.runner_holder === retryHolder(entry) ? stands : null;
    if (entry.state === 'retrying' && !deployMendSettling.has(`retry:${id}`) && (entry.standing || stoodFor)) {
      // The retry stands on a move: the standing deploy's end is the retry's.
      const { outcome } = deployOutcomeOf(retryHolder(entry));
      if (standingActive(stoodFor) || stoodFor?.state === 'release' || outcome === 'running') return;
      const said = stoodFor?.lines.at(-1) || 'the standing deploy ended without shipping';
      if (outcome === 'deployed') patch((found) => { found.state = 'deployed'; });
      else if (outcome === 'failed' || stoodFor?.technical) patch((found) => retryFailed(found, `the retry stopped: ${said}`));
      else patch((found) => { Object.assign(found, { state: 'stopped', reason: said }); });
      entry = find();
    } else if (entry.state === 'retrying' && !deployMendSettling.has(`retry:${id}`) && (entry.retry_owner === pid || !alive(Number(entry.retry_owner)))) {
      // The runner that started the retry is gone. The deploy it started may still be going, or may have finished.
      // The one retry is spent either way: never started again (D5); what did not ship waits on Martin.
      const { outcome } = deployOutcomeOf(retryHolder(entry));
      if (outcome === 'running') return;
      if (outcome === 'deployed') patch((found) => { found.state = 'deployed'; });
      else patch((found) => retryFailed(found, `runner ended during the retry; its deploy row reads ${outcome || 'nothing'}`));
      entry = find();
    }
    if (entry.state === 'repaired' && !sessionBusy) {
      const needsPick = (entry.prs || []).some((item) => item.repo === 'memoro' && item.state === 'landed');
      const repo = repoOf('memoro');
      if (needsPick && repo) deps.git(repo.path, ['fetch', '-q', 'origin']);
      const shippedSince = (at) => deps.deploys().some((row) => row.outcome === 'deployed' && Date.parse(row.ended || row.started) > Date.parse(at));
      const verdict = retryVerdict({ entry, now: deps.now(), shippedSince, contained: () => deployMendContained(entry) });
      if (verdict.drop) {
        patch((found) => { Object.assign(found, { state: 'not-retried', reason: verdict.drop, ended_at: deps.now().toISOString() }); delete found.waiting; });
        say(`deploy-mend ${id}: repaired, not retried — ${verdict.drop}`);
      } else if (verdict.wait) {
        patch((found) => { found.waiting = verdict.waiting; found.wait_reason = verdict.wait; });
        return;
      } else {
        const started = patch((found) => {
          if (found.state !== 'repaired') return null;
          Object.assign(found, { state: 'retrying', retried: true, retry_owner: pid, retry_started: stamp() });
          delete found.waiting;
          return found;
        });
        if (!started) return;
        say(`deploy-mend ${id}: retrying the deploy once as ${retryHolder(entry)}`);
        deployMendSettling.add(`retry:${id}`);
        let ended;
        try {
          ended = await retryDeploy(entry);
        } finally { deployMendSettling.delete(`retry:${id}`); }
        patch((found) => {
          if (found.state !== 'retrying') return;
          if (ended.result === 'deployed') found.state = 'deployed';
          else if (ended.result === 'standing') found.standing = ended.standing;
          else if (ended.result === 'stopped') Object.assign(found, { state: 'stopped', reason: ended.reason });
          else retryFailed(found, ended.reason);
        });
        say(`deploy-mend ${id}: the retry ${ended.result}${ended.reason ? ` — ${ended.reason}` : ''}`);
      }
      entry = find();
    }
    if (DEPLOY_MEND_FINISHED.includes(entry.state) && entry.state !== 'dropped') removeCopies({ root, id });
  }

  /** Every unfinished request's next step, and the finished requests' worktrees removed (never one with files that are not mc's). */
  async function settleDeployMends() {
    let entries;
    try { entries = readDeployMends(deployMendState()); }
    catch (error) { say(`deploy-mend state unreadable — ${error.message}`); return; }
    for (const { id } of entries) {
      if (deployMendSettling.has(id)) continue;
      deployMendSettling.add(id);
      try { await settleDeployMend(id); }
      catch (error) { say(`deploy-mend ${id}: not settled — ${error.message}`); }
      finally { deployMendSettling.delete(id); }
    }
    const held = new Set(stepsHeld().map((item) => item.name));
    const currents = paths.currents().map((path) => { try { return JSON.parse(deps.read(path))?.worktree ?? null; } catch { return null; } });
    for (const entry of readDeployMends(deployMendState())) {
      if (!DEPLOY_MEND_FINISHED.includes(entry.state) || !entry.worktrees || claims.has(entry.owner) || held.has(entry.owner)) continue;
      for (const [repoName, path] of Object.entries(entry.worktrees)) {
        const repo = repoOf(repoName);
        if (!repo || !deps.exists(path) || currents.includes(path)) continue;
        const removed = deps.git(repo.path, ['worktree', 'remove', path]);
        if (!removed.ok) say(`${repoName}: finished deploy-mend worktree retained at ${path} — ${removed.stderr?.trim() || 'git refused cleanup'}`);
      }
    }
  }

  /**
   * Goals whose every pull request (`prs`) has landed or been closed without
   * merging, with one landed, set `done` — however each landed: the merger,
   * `mc merge --docs`, `--admin`, or on GitHub by hand. The merger sets done
   * itself when the pull request it lands is the goal's last; this pass is for
   * the rest, and asks GitHub at most every `SETTLE_EVERY_MS`, only for goals
   * that are not finished and carry pull requests. A pull request GitHub
   * cannot say about leaves the goal as it is. A closed one is never queued.
   */
  function settleLanded() {
    const at = deps.now().getTime();
    if (at - lastSettle < SETTLE_EVERY_MS) return;
    lastSettle = at;
    settleMainMends();
    settleProduction();
    void settleDeployMends().catch((error) => say(`deploy-mend: not settled — ${error.message}`));
    /** GitHub's `state` of a goal's pull request — `OPEN`, `MERGED`, `CLOSED` — or null when it cannot say. */
    const readState = ({ repo: repoName, pr }) => {
      const repo = repos.find((item) => item.name === repoName);
      if (!repo) return null;
      return prState(deps.gh, repo.path, pr);
    };
    for (const goal of goals()) {
      if (goal.problems.length || FINISHED.includes(goal.stage) || !goal.prs?.length) continue;
      const repair = repairMergeBinding(goal, { read: deps.read });
      if (repair?.problem) continue;
      const settle = (change, fields) => {
        const done = () => goalState(goal, goalName(goal), change, fields);
        if (!repair) return done();
        return lock(root, () => {
          const live = repairMergeBinding(goal, { read: deps.read, revision: repair.revision });
          if (!live?.problem && JSON.stringify(live) === JSON.stringify(repair)) return done();
        }, { strict: true, name: 'repair-goal-settle' });
      };
      // Each pull request is asked once in this pass over the goal.
      const asked = new Map();
      const stateOf = (item) => {
        const key = `${item.repo}#${item.pr}`;
        if (!asked.has(key)) asked.set(key, readState(item));
        return asked.get(key);
      };
      const settled = prsLanded(goal.prs, stateOf);
      if (goal.stage === 'merge' && goal.status === 'ready' && settled.closed.length === goal.prs.length) {
        settle({ status: 'Martin' }, {
          comment: `every pull request closed without merging: ${settled.closed.join(', ')} — nothing to land; a person opens a new one (mc goal pr) and sets it ready, or drops the goal`,
        });
        continue;
      }
      // Recover the execution of an existing merge decision, including a
      // process that stopped after saving the stage but before queueing all PRs.
      // A red remains with mend until its ready handoff authorizes delivery again.
      if (goal.stage === 'merge' && goal.status === 'ready' && !mergeAnswered(goal.log.at(-1))) {
        const pending = deps.pendingMerges ? deps.pendingMerges(root) : [];
        const lastFailure = goal.log.findLastIndex(mergeAnswered);
        const repaired = goal.log.slice(lastFailure + 1).some((entry) => entry.stage === 'merge'
          && entry.status === 'ready' && entry.tool !== 'runner');
        for (const item of goal.prs) {
          const bound = repair?.prs.find(pr => pr.repo === item.repo && pr.pr === item.pr);
          if (pending.some((job) => job.repo === item.repo && Number(job.pr) === Number(item.pr)
            && (!repair || job.state === 'landing' || (job.repair_revision === repair.revision && job.sha === bound?.sha))
            && (job.state !== 'red' || !repaired))) continue;
          if (goal.log.some((entry) => String(entry.done ?? '').startsWith(`${item.repo}#${item.pr} landed `))) continue;
          // Closed without merging: the merger has nothing to land, and would answer red.
          if (stateOf(item) === 'CLOSED') { say(`${goalName(goal)}: ${item.repo}#${item.pr} closed without merging — not queued`); continue; }
          if (stateOf(item) === 'MERGED') { say(`${goalName(goal)}: ${item.repo}#${item.pr} already merged — not queued`); continue; }
          const repo = repos.find((entry) => entry.name === item.repo);
          try {
            deps.queueMerge({ root, repo: item.repo, repoPath: repo.path, pr: item.pr,
              holder: { name: `goal:${goalName(goal)}` },
              goal: { programme: goal.programme, goal: goal.goal, dir: goal.dir }, now: deps.now(),
              ...(bound ? { repairRevision: repair.revision, sha: bound.sha } : {}) });
          } catch (error) { say(`${goalName(goal)}: ${item.repo}#${item.pr} could not be queued (${error.message})`); }
        }
      }
      if (!settled.done) continue;
      settle({ stage: 'done' }, {
        done: `landed ${settled.landed.join(', ')}`,
        comment: settled.closed.length ? `closed without landing: ${settled.closed.join(', ')}` : null,
      });
    }
  }

  /** A runner entry with a stage or status change (`{ stage, status }`), said. */
  function goalState(goal, name, change, fields) {
    const entry = { at: logStamp(deps.now()), tool: 'runner', model: null, done: null, comment: null, next: null, ...fields };
    const set = setGoalState({ dir: goal.dir, ...change, entry, read: deps.read, write: deps.write });
    const words = [change.stage, change.status].filter(Boolean).join(' · ');
    say(set.problems ? `${name}: could not be set ${words} (${set.problems.join('; ')})` : `${name}: ${stageWords(set.goal)} — ${fields.done ?? fields.comment}`);
    return set;
  }

  /** The goal as GOAL.json has it now, after a session: `{ stage, status }`, the record's when it does not parse. */
  function stateNow(goal) {
    const parsed = parseGoal(deps.read(join(goal.dir, GOAL_FILE)) ?? '');
    return parsed.problems ? { stage: goal.stage, status: goal.status } : { stage: parsed.stage, status: parsed.status };
  }

  /**
   * After a review session. The review decides (`canon/roles/review-session.md`):
   * its verb moved the goal to `merge`, all registered PRs sent to merge, or to
   * `desk`; the runner reads neither its words nor any file. A review that
   * ended with the goal still in `review` died: the goal stays `review ·
   * ready` with the runner's entry, which names how the session ended
   * (`ending`: its note and seconds), and the next review runs; a second that
   * dies in the same `review` waits directly on Martin. A review cut short
   * (`cutShortSession`) never comes here.
   */
  function afterReview(goal, name, ending) {
    const now = stateNow(goal);
    if (now.stage !== 'review') { say(`${name}: the review moved it to ${now.stage}`); return; }
    if (now.status !== 'ready') return;
    const log = parseLog(deps.read(join(goal.dir, LOG_FILE)) ?? '');
    // What the dead review left in the trees (its fault replay, say) is written down here: the next review will not start on it.
    const dirty = dirtyWorktrees(goal);
    const left = dirty.length ? `; worktree not clean — ${dirtySentence(dirty)}` : '';
    // The ending sits after the unchanged opening, so `reviewDiedBefore` still reads it.
    if (reviewDiedBefore(log)) {
      goalState(goal, name, { status: 'Martin' }, { comment: `${REVIEW_DIED_TEXT} (${ending}), a second time — review recovery cannot continue${left}` });
      return;
    }
    goalState(goal, name, {}, { comment: `${REVIEW_DIED_TEXT} (${ending}) — a review runs again${left}` });
  }

  /**
   * Whether a goal session was cut short: it wrote nothing about the goal (no
   * LOG.md entry of its own, REVIEW.md as it was) and ended on a quota, any
   * interruption, or a non-zero exit. Such a session is no answer about the goal.
   */
  function cutShortSession({ spoke, verdictChanged, read, result }) {
    return !spoke && !verdictChanged && Boolean(read.quota || read.interrupted || result.status !== 0);
  }

  /**
   * Whether a session of any other kind was cut short by its provider: it
   * produced nothing of its own (`produced`: for a build or repair its LOG.md
   * entry, for a decision session its entry or a change to the goal, for a mend
   * its published PR; a curation turn never has) and it ended on a quota, on an
   * interruption its reader names (`PROVIDER_INTERRUPTIONS`), or as
   * `hostRefusedEnding`. `'host'` for the host's refusal, `'provider'` for the
   * provider's, null when it is not cut short. A non-zero exit alone is not
   * enough: a silent crash may be about the work. Such a session is no answer
   * about its work and spends nothing on it.
   */
  function providerCutShort({ produced, read, hostRefused = false }) {
    if (produced) return null;
    if (hostRefused) return 'host';
    return read.quota || PROVIDER_INTERRUPTIONS.has(read.interrupted) ? 'provider' : null;
  }

  /**
   * A goal session cut short (`cutShortSession` for a review, `providerCutShort`
   * for a build, a repair or a decision): no goal entry, no runner entry and no
   * step toward the second-death rule or the silent-build stop; the goal stays
   * as it was and the next pick takes it again. Said in runner.log only.
   */
  function goalCutShort(name, kind, settings, ending, what = 'the goal') {
    say(`${name}: ${kind} cut short by ${settings.tool}:${settings.model ?? '-'} (${ending}) — no answer about ${what}, it runs again`);
  }

  /** Sessions one `tool:model` may cut short in a row before it is set aside. */
  const CUT_SHORT_LIMIT = 2;
  /**
   * The count of sessions a model cut short in a row, kept beside its refusals
   * in the capacity snapshot (`model_cut_short`), on any goals and of any kind:
   * reviews (`cutShortSession`) and every other session cut short by its
   * provider (`providerCutShort`). A cut-short session adds one; the second in a
   * row sets the model aside for `QUOTA_SLEEP_MS` as that model's refusal
   * (`applyRefusal` with the model), so the next pick takes another candidate
   * and a broken model cannot loop. A session of that model that was not cut
   * short (`cutShort` false) resets it; null leaves it, as a host-refused ending
   * does: the host check owns that refusal.
   */
  function countCutShort(launch, settings, cutShort) {
    if (!settings.model || cutShort === null) return;
    const provider = providerOf(launch);
    const model = settings.model;
    let setAside = null;
    const recorded = observeCapacity((state) => {
      const held = cutShortCount(state, provider, model);
      if (!cutShort) return held ? applyCutShort(state, provider, model, 0) : state;
      if (held + 1 < CUT_SHORT_LIMIT) return applyCutShort(state, provider, model, held + 1);
      const nowMs = deps.now().getTime();
      const until = nowMs + QUOTA_SLEEP_MS;
      // A refusal the read already wrote that runs longer is kept, with its cause.
      const already = Date.parse(normaliseCapacity(state).providers[provider].model_refusals[model] ?? '');
      const reset = applyCutShort(state, provider, model, 0);
      if (Number.isFinite(already) && already > until) { setAside = already; return reset; }
      setAside = until;
      return applyRefusal(reset, provider, new Date(until).toISOString(), model, deps.now(), 'cut-short');
    });
    if (recorded && setAside) say(`${settings.tool}:${model} set aside until ${untilText(setAside)} — two sessions cut short in a row`);
  }

  /** After mend, a ready repair belongs to delivery again. Missing queue
   * entries are restored by settleLanded; an incomplete repair still escalates. */
  function afterMend(goal, name, { stage }) {
    const now = stateNow(goal);
    if (now.stage === stage && now.status === 'blocked') {
      goalState(goal, name, { status: 'Martin' }, { comment: 'mend left the obstacle unresolved; Martin needs to inspect LOG.md and the session log' });
      return;
    }
    if (now.stage !== stage || now.status !== 'ready') { say(`${name}: mend left it ${now.stage} · ${now.status}`); return; }
    const merge = inLine(deps.pendingMerges ? deps.pendingMerges(root) : []);
    const queued = (goal.prs ?? []).some((item) => merge.some((entry) => entry.repo === item.repo && Number(entry.pr) === Number(item.pr)));
    if (queued) goalState(goal, name, {}, { done: 'mend session took the red; the pull request is in the merger\'s line again' });
    else say(`${name}: mend completed — merge · ready; the runner will restore missing merge queue entries`);
  }

  /**
   * Every repository's worktree of a goal is there, or the reason one is not.
   * Anyone may work in a goal's worktree, so one that has gone is made again
   * rather than refused. Made before a goal's first session of any kind (`runGoal`).
   */
  function placeGoalWorktrees(goal, name) {
    for (const repoName of goal.repos) {
      const path = join(goal.dir, repoName);
      const repo = repos.find((item) => item.name === repoName);
      if (!repo) return `${repoName} is not a repository this runner knows`;
      const added = deps.lock(root, () => {
        if (deps.exists(path) && deps.git(path, ['rev-parse', '--is-inside-work-tree']).ok) return { ok: true };
        say(`${name}: ${path} is not a worktree — creating it on goal/${goal.goal}`);
        return addGoalWorktree({ git: deps.git, bare: repo.path, path, goal: goal.goal });
      }, { strict: true, name: 'goal-allocate', file: GOAL_WORKTREE_LOCK });
      if (!added.ok) return `${repoName}'s worktree could not be made (${String(added.stderr ?? '').trim() || 'git failed'})`;
    }
    return null;
  }

  /**
   * The goal's worktrees with uncommitted changes, each as `{ worktree, changed }`
   * — the paths `git status --porcelain` names. One git cannot read is dirty
   * too, as `{ worktree, changed: [], failed }`: a tree whose state is not
   * known is not vouched clean.
   */
  function dirtyWorktrees(goal) {
    const dirty = [];
    for (const repoName of goal.repos) {
      const worktree = join(goal.dir, repoName);
      const status = deps.git(worktree, ['status', '--porcelain']);
      if (!status.ok) {
        dirty.push({ worktree, changed: [], failed: String(status.stderr ?? '').trim().split('\n').at(-1) || 'git status failed' });
        continue;
      }
      const changed = String(status.stdout ?? '').split('\n').filter(Boolean).map((line) => line.slice(3));
      if (changed.length) dirty.push({ worktree, changed });
    }
    return dirty;
  }

  /** `dirtyWorktrees` said for a LOG.md entry: each worktree, and up to ten of its changed paths. */
  function dirtySentence(dirty) {
    return dirty.map(({ worktree, changed, failed }) => (failed
      ? `${worktree}: git status failed (${failed})`
      : `${worktree} has ${changed.length} uncommitted path${changed.length === 1 ? '' : 's'} — ${changed.slice(0, 10).join(', ')}${changed.length > 10 ? `, and ${changed.length - 10} more` : ''}`)).join('; ');
  }

  /**
   * The runner's own log entry, for a build session that left none: stage
   * and status unchanged. Three of them in a row in `build` set status Martin
   * — the guard against a session that
   * fails the same way for ever (the loop that ran 2 803 times); there is no
   * attempt counter, only the log. The runner's no-progress entries
   * (`afterBuild`) are not sessions that ended without a word: they are
   * skipped, so each count reads only what it counts, and so is the entry
   * that brought a goal to the desk, which may be the runner's.
   */
  function goalWithoutWord(goal, name, comment) {
    const { dir } = goal;
    const now = stateNow(goal);
    appendEntry({ dir, entry: { at: logStamp(deps.now()), tool: 'runner', model: null, ...now, done: null, comment, next: null }, read: deps.read, write: deps.write });
    say(`${name}: ${comment}`);
    const last = inStage(parseLog(deps.read(join(dir, LOG_FILE)) ?? ''), now.stage).filter((item, index) => !(index === 0 && now.stage === 'desk') && !noProgressEntry(item) && !declineEntry(item) && !i18nMachineEntry(item)).slice(-3);
    if (!WRITING_STAGES.includes(now.stage) || now.status !== 'ready' || last.length < 3 || last.some((item) => item.tool !== 'runner')) return;
    goalState(goal, name, { status: 'Martin' }, { comment: 'three sessions ended without a word — see the logs under runner/log' });
  }

  /**
   * What a build session is judged on: the number of met criteria and each
   * goal worktree's `HEAD`. A reading that cannot be had is named in `unread`
   * and the session is then not counted either way.
   */
  function progressReading(goal) {
    const parsed = parseGoal(deps.read(join(goal.dir, GOAL_FILE)) ?? '');
    const unread = [];
    let met = null;
    let total = null;
    if (parsed.problems) unread.push('GOAL.json does not parse');
    else { total = parsed.success_criteria.length; met = parsed.success_criteria.filter((item) => item.met).length; }
    const heads = goal.repos.map((repo) => {
      const read = deps.git(join(goal.dir, repo), ['rev-parse', 'HEAD']);
      const head = read.ok ? String(read.stdout ?? '').trim() : '';
      if (!head) unread.push(`HEAD of ${repo} cannot be read (${String(read.stderr ?? '').trim().split('\n').at(-1) || 'no output'})`);
      return { repo, head: head || null };
    });
    return { met, total, heads, unread };
  }

  /**
   * After a build session that wrote a log entry of its own (a quota, login or
   * offline ending is not asked about). Progress is a higher met count or any
   * `HEAD` that moved (V4: it starts the count again). A session with none gets
   * one runner entry; the third in a row (`noProgressStreak`, from LOG.md) gets
   * instead one entry with status `Martin`, which the runner starts nothing on and the
   * desk takes up. A reading that cannot be had is said in a runner entry that
   * counts neither way. A session with no progress while a main-red repair of one of the goal's repositories is
   * queued, running or published is not counted either: the runner writes `WAITS_FOR_MAIN` and the pick holds the
   * goal until that repair ends (`mainRepairWaits`, `heldForMain`). A goal the session left out of `build · ready` is not
   * the runner's to judge. Every session judged here leaves one runner entry (`BUILD_SESSION` when there is nothing
   * else to say), and the `BUILD_SESSION_LIMIT`th since the count began (`buildSessionCount`) is instead the stop
   * `BUILD_SESSION_STOP`, status `Martin`, whether or not it made progress.
   */
  function afterBuild(goal, name, before, measured = null) {
    const now = stateNow(goal);
    // A session that left its stage, as a build whose `mc goal defect` sends the goal to the desk, is not counted in the next one.
    if (!WRITING_STAGES.includes(now.stage) || now.stage !== goal.stage || now.status !== 'ready') return;
    const after = measured ?? progressReading(goal);
    const log = parseLog(deps.read(join(goal.dir, LOG_FILE)) ?? '');
    const streak = noProgressStreak(log, now.stage);
    const sessions = buildSessionCount(log, now.stage) + 1;
    const next = () => [...log].reverse().find((entry) => entry.tool !== 'runner' && entry.next)?.next ?? null;
    const limited = (lines) => {
      if (sessions < BUILD_SESSION_LIMIT) return false;
      goalState(goal, name, { status: 'Martin' }, { comment: [BUILD_SESSION_STOP, ...lines, `Last Next: ${next() ?? 'none recorded'}`].join('\n') });
      return true;
    };
    const unread = [...before.unread, ...after.unread];
    if (unread.length) {
      const said = `${NOT_COUNTED}: ${[...new Set(unread)].join('; ')}`;
      if (!limited([said])) goalState(goal, name, {}, { comment: said });
      return;
    }
    const headsText = after.heads.map(({ repo, head }) => `${repo} ${head}`).join(', ');
    const count = `met ${after.met} of ${after.total} criteria`;
    const progress = after.met > before.met || after.heads.some(({ head }, index) => head !== before.heads[index]?.head);
    if (progress) {
      if (limited([`Heads: ${headsText}`, `Criteria: ${count}`])) return;
      if (streak > 0) goalState(goal, name, {}, { comment: `${PROGRESS_AGAIN}: met ${after.met} of ${after.total} criteria (${before.met} before), heads ${headsText} — the count of sessions without progress starts again` });
      else goalState(goal, name, {}, { comment: `${BUILD_SESSION} (${sessions} of ${BUILD_SESSION_LIMIT}): ${count}, heads ${headsText}` });
      return;
    }
    const waits = mainRepairWaits(goal, { root, read: deps.read });
    if (waits.length) {
      const said = `${WAITS_FOR_MAIN} in ${waits.map(({ repo, ids }) => `${repo} (${ids.join(', ')})`).join('; ')}`;
      if (limited([said, `Heads: ${headsText}`, `Criteria: ${count}`])) return;
      goalState(goal, name, {}, { comment: `${said} — no session starts on this goal until it has ended` });
      return;
    }
    if (streak + 1 < NO_PROGRESS_LIMIT) {
      if (limited([`Heads: ${headsText}`, `Criteria: ${count}`])) return;
      goalState(goal, name, {}, { comment: `${NO_PROGRESS_SESSION} (${streak + 1} of ${NO_PROGRESS_LIMIT}): ${count}, heads ${headsText} unchanged` });
      return;
    }
    goalState(goal, name, { status: 'Martin' }, { comment: [
      NO_PROGRESS_STOP,
      `Heads: ${headsText}`,
      `Criteria: ${count}`,
      `Last Next: ${next() ?? 'none recorded'}`,
    ].join('\n') });
  }

  const i18nReopened = 'i18n completion reopens:';
  function i18nMachineEntry(item) {
    return item.tool === 'runner' && [I18N_WAIT, i18nReopened].some(prefix => item.comment?.startsWith(prefix));
  }
  const i18nReceiptPath = goal => join(goal.dir, I18N_COMPLETION_FILE);
  const i18nLog = goal => parseLog(deps.read(join(goal.dir, LOG_FILE)) ?? '');
  function i18nReceipt(goal) {
    const path = i18nReceiptPath(goal);
    const text = deps.read(path);
    return text == null && deps.exists(path) ? { error: 'the retained i18n completion receipt cannot be read' } : readCompletion(text);
  }
  const i18nRepoPath = name => repos.find(repo => repo.name === name)?.path;
  function i18nContext(goal, order) {
    const home = programsHome(deps.env);
    const parts = countedGoals({ home, programme: goal.programme, list: deps.list, read: deps.read }).filter(part => part.named.size);
    const numbers = documentParts(order);
    if (!numbers.length || !numbers.every(number => parts.some(part => part.named.has(number)))) return { error: 'the landed order parts cannot all be read' };
    return completionContext({ goal, parts, order, repoPath: i18nRepoPath, git: deps.git, gh: deps.gh,
      env: deps.env, register: deps.i18nRegister, today: deps.now().toISOString().slice(0, 10) });
  }
  function i18nWaiting(goal, name, error) {
    if (heldBy(goal) || stateNow(goal).stage !== 'build' || stateNow(goal).status !== 'ready') return;
    const comment = `${I18N_WAIT} ${error}`;
    if (i18nLog(goal).at(-1)?.comment !== comment) goalState(goal, name, {}, { comment });
  }

  /**
   * Retry a submitted handoff before another model is selected, including
   * after a runner restart. An unread dependency keeps the issued report and
   * the original progress reading. Only an unfinished translation gets the
   * ordinary afterBuild accounting, once.
   */
  async function finishTranslation(goal, name, release, { countProgress = true } = {}) {
    const log = i18nLog(goal);
    const parsed = parseGoal(deps.read(join(goal.dir, GOAL_FILE)) ?? '');
    if (parsed.problems || parsed.stage !== 'build' || parsed.status !== 'ready' || !isTranslationCut(parsed, log)) return false;
    const current = { ...goal, ...parsed, goal: goal.goal, dir: goal.dir };
    const path = i18nReceiptPath(goal);
    const receipt = i18nReceipt(goal);
    if (receipt.error) { i18nWaiting(goal, name, receipt.error); return true; }
    const report = submission(receipt, log);
    if (report === null) return false;
    if (heldBy(goal)) return true;
    const lost = placeGoalWorktrees(current, name);
    if (lost) { i18nWaiting(goal, name, lost); return true; }
    if (!receipt.submittedProgress) {
      receipt.submittedProgress = progressReading(current);
      receipt.countProgress = countProgress;
      writeJson(path, receipt);
    }
    const order = release?.snapshot ? release.snapshot.text : orderText({ home: programsHome(deps.env), programme: goal.programme, read: deps.read });
    const context = i18nContext(current, order);
    const verdict = context.error || context.refused ? context : await verifyCompletion({
      receipt, report, context, goal: current, git: deps.git, repoPath: i18nRepoPath, env: deps.env, status: deps.i18nStatus,
    });
    if (heldBy(goal) || stateNow(goal).stage !== 'build' || stateNow(goal).status !== 'ready'
      || (release?.release?.revision && goalRelease(goal, release.release.revision)?.problems)) return true;
    if (verdict.error) { i18nWaiting(goal, name, verdict.error); return true; }
    // Status runs outside the checked-out branch. Do not finish if someone
    // changed that branch during the read.
    if (!verdict.refused && !verdict.remaining.length) {
      const latest = parseGoal(deps.read(join(goal.dir, GOAL_FILE)) ?? '');
      if (latest.problems || latest.stage !== 'build' || latest.status !== 'ready' || !isTranslationCut(latest, i18nLog(goal))) return true;
      const clean = noWorkToPublish({ goal: { ...current, prs: latest.prs, repos: latest.repos }, repoPath: i18nRepoPath, git: deps.git, gh: deps.gh });
      const after = progressReading(current);
      if (clean.error || after.unread.length) {
        i18nWaiting(goal, name, [clean.error, ...after.unread].filter(Boolean).join('; '));
        return true;
      }
      if (!clean.refused && after.heads.every(({ repo, head }) => context.revisions[repo] === head)
        && JSON.stringify(latest.repos) === JSON.stringify(current.repos)) {
        // A concurrent fetch, register change or edit of the order while
        // status was running invalidates this machine reading, not the
        // submitted report. Read it again on the next pass.
        for (const [repo, sha] of Object.entries(context.revisions)) {
          const main = deps.git(join(goal.dir, repo), ['rev-parse', 'origin/main']);
          if (!main.ok || !main.stdout?.trim()) { i18nWaiting(goal, name, `${repo}: fetched main cannot be reread`); return true; }
          if (main.stdout.trim() !== sha) { i18nWaiting(goal, name, `${repo}: fetched main moved during status verification`); return true; }
        }
        let targets;
        try { targets = translationTargets({ env: deps.env, read: deps.i18nRegister, today: deps.now().toISOString().slice(0, 10) }); }
        catch (error) { targets = { error: error.message }; }
        if (targets.error) { i18nWaiting(goal, name, `register: ${targets.error}`); return true; }
        if (JSON.stringify(targets.targets.map(({ id }) => id)) !== JSON.stringify(context.targets.map(({ id }) => id))) {
          i18nWaiting(goal, name, 'register targets changed during status verification'); return true;
        }
        const nowOrder = release?.snapshot ? release.snapshot.text : orderText({ home: programsHome(deps.env), programme: goal.programme, read: deps.read });
        if (nowOrder !== order) { i18nWaiting(goal, name, 'the order changed during status verification'); return true; }
        goalState(goal, name, { stage: 'done' }, {
          done: 'Verified i18n completion without changes',
          comment: JSON.stringify({ revisions: context.revisions, targets: context.targets.map(({ id }) => id), results: verdict.results,
            english: verdict.evidence.english, checks: verdict.evidence.checks }, null, 2),
        });
        return true;
      }
      verdict.refused = clean.refused ?? 'the worktrees changed during verification';
    }
    writeJson(path, { version: 1, evidence: verdict.evidence ?? receipt.evidence });
    goalState(goal, name, {}, { comment: `${i18nReopened} ${verdict.refused ?? verdict.remaining.join('; ')}` });
    if (receipt.countProgress !== false) afterBuild(goal, name, receipt.issued.progress, receipt.submittedProgress);
    return true;
  }

  /** Issue a brief on the actual inputs it will check. For existing changes
   * the ordinary build and publication route remains the only handoff. */
  function prepareTranslation(goal, name, order) {
    const log = i18nLog(goal);
    if (!isTranslationCut(goal, log)) return {};
    const path = i18nReceiptPath(goal);
    const previous = i18nReceipt(goal);
    if (previous.error) { i18nWaiting(goal, name, previous.error); return { wait: true }; }
    const context = i18nContext(goal, order);
    if (context.error) { i18nWaiting(goal, name, context.error); return { wait: true }; }
    if (context.refused) return { brief: `\nNo no-change handoff is issued: ${context.refused}. Follow the ordinary publication and review route for changes.\n` };
    try {
      const evidence = reusableEvidence({ evidence: previous.evidence, context, goal, git: deps.git });
      const receipt = issueCompletion({ context, evidence, logLength: log.length, progress: progressReading(goal) });
      writeJson(path, receipt);
      return { targets: { targets: context.targets }, brief: completionBrief(receipt) };
    } catch (error) {
      i18nWaiting(goal, name, error.message);
      return { wait: true };
    }
  }

  /**
   * The digest of a goal's own text, what a decline holds for (`declinedModels`): for a part, the brief its session
   * reads (`partBrief`: the part and the order's shared sections), so an edit under `## Decided` is a new text; the
   * order whole for the documentation goal; else the goal's text as `mc goal show` renders it with every criterion
   * unmet and without evidence, so meeting one is no change of text. Null when it cannot be read.
   */
  function goalTextDigest(goal, release) {
    if (cutFromOrder(goal)) {
      const text = release?.snapshot ? release.snapshot.text : orderText({ home: programsHome(deps.env), programme: goal.programme, read: deps.read });
      if (lastGoal(goal)) return textDigest(text ?? null);
      const part = text === null || text === undefined ? null : partOfOrder(text, goal.part);
      return textDigest(part ? partBrief(part) : null);
    }
    if (!goal.title) return null;
    const criteria = (goal.success_criteria ?? []).map(({ criterion, check }) => ({ criterion, check, met: false }));
    return textDigest(renderGoalText(goalOfRecord({ ...goal, success_criteria: criteria })));
  }

  /**
   * After a build or repair session that declined the work (`declinesWork`): one runner entry naming its candidate and
   * the goal text it declined (`declinedComment`), and nothing counted — the next build passes that model by. A goal
   * the session left out of `build · ready` is not the runner's to answer.
   */
  function afterDecline(goal, name, candidate, digest) {
    const now = stateNow(goal);
    if (!WRITING_STAGES.includes(now.stage) || now.status !== 'ready') { say(`${name}: declined, and left ${now.stage} · ${now.status}`); return; }
    goalState(goal, name, {}, { comment: declinedComment(modelKey(candidate), digest) });
  }

  /**
   * One goal session: the lane and total caps, the class routing and the
   * billing, in the goal's worktree with the goal role. Returns 'ran', 'stop'
   * or a `skipped` word. A goal in `review` gets a review
   * session instead: the review role (`review-session:goal`), on the review model (`reviewRoute`),
   * with its pull request and head (MC_REVIEW_HEAD), and `mc goal stage
   * merge` or `mc goal stage desk` executes its decision, with `afterReview` after it. A goal in
   * `desk` gets the desk's round (`desk-round`, why it is there named in the prompt, the finish list); an unqueued
   * merge failure gets a mend session
   * (`mend-session`) and `afterMend`. Every kind runs in the goal's worktree.
   * Only a build routes on the catalog's `build` list (a goal has no class); review, repair, mend
   * and plan each route on their own catalog list, and wait
   * when it has no candidate rather than borrow `build`'s.
   *
   * A session cut off by the API is not resumed: it ends, its goal is picked
   * again, and the next session reads `LOG.md` and the branch. The worktree
   * gets no checkpoint: anyone may work in it, so a session that dies leaves
   * its work where it was, in the tree. Nothing is merged, aborted or
   * committed here for the same reason.
   */
  async function runGoal(goal, { repo: repoName, lane, cloud = false }) {
    const name = goalName(goal);
    const release = goalRelease(goal);
    if (release?.problems) return 'skipped:held';
    const revision = release?.release?.revision;
    const logPath = join(goal.dir, LOG_FILE);
    const worktree = join(goal.dir, repoName);
    const kind = goalKind(goal);
    if (!kind) return 'skipped:draft';
    const review = kind === 'review';
    const repair = kind === 'repair';
    const mend = kind === 'mend';
    if (kind === 'build' && goal.i18n && isTranslationCut(goal, i18nLog(goal))) {
      const receipt = i18nReceipt(goal);
      if (receipt.error || submission(receipt, i18nLog(goal)) !== null) {
        // Mechanical recovery has no model or billing requirement, but owns
        // the lane and worktree for as long as it reads them, also on UPDATE.
        const slot = await waitForSlot(name, { repo: repoName, lane });
        if (slot !== 'ok') return slot === 'stop' ? 'stop' : 'skipped:update';
        const path = paths.currentFor(repoName, lane);
        try {
          if (heldBy(goal)) return 'skipped:held';
          writeJson(path, { name, kind: 'build', variant: 'goal', programme: goal.programme, repo: repoName, lane, pid,
            started: stamp(), worktree, ...(deps.identity?.(pid) || {}), ...(marked?.generation ? { generation: marked.generation } : {}) });
          await finishTranslation(goal, name, release);
          return 'skipped:i18n-verification';
        } finally { remove(path); dropSlot(); }
      }
    }
    // Count failed merge results, not how many sessions attempted a repair.
    if (mend && mergeFailures(parseLog(deps.read(logPath) ?? '')) >= 3) {
      goalState(goal, name, { status: 'Martin' }, { comment: 'three failed merges; inspect LOG.md before another retry' });
      return 'skipped:recovery-limit';
    }
    const roleName = GOAL_ROLES[kind];
    const role = deps.role(roleName);
    if (!role?.overlay) { say(`${name}: ${roleFileText(roleName)} is missing on this machine, skip`); return 'skipped:role-missing'; }
    const routeList = kind === 'build' ? 'build' : repair ? 'finish' : kind;
    // A build or repair passes by every model that declined the goal's text as it is now (`declinedModels`).
    const textBefore = kind === 'build' || repair ? goalTextDigest(goal, release) : null;
    // The desk's round asks again: a model that declined the build has not seen what the review found.
    const declined = textBefore ? declinedModels(repair ? inStage(parseLog(deps.read(logPath) ?? ''), 'desk') : parseLog(deps.read(logPath) ?? ''), textBefore) : [];
    const routed = review ? reviewRoute(goal, { cloud }) : { route: routeClass(routeList, { passBy: declined, cloud }) };
    if (review && !routed.ok) { say(`${name}: its review waits — ${routed.reason}`); return 'skipped:no-capacity'; }
    const { route } = routed;
    if (route.declined) {
      if (heldBy(goal)) return 'skipped:held';
      goalState(goal, name, { status: 'Martin' }, { comment: `${DECLINED_STOP} — ${declined.join(', ')}` });
      return 'skipped:declined';
    }
    if (!route.ok) { say(`${name}: ${route.reason} — skip`); return 'skipped:no-capacity'; }
    const settings = routed.settings ?? routedSettings(null, null, { kind: 'goal', candidate: route.candidate });
    const launch = deps.launch(settings.tool);
    if (!launch?.ok) { say(`${name}: ${settings.tool} is not available on this machine (${launch?.hint || launch?.reason}), skip`); return 'skipped:tool-missing'; }
    const cwd = worktree;
    const slot = cloud ? (takeCloudSlot() ? 'ok' : 'full') : await waitForSlot(name, { repo: repoName, lane });
    if (slot === 'full') return 'skipped:cloud-full';
    if (slot === 'stop') { say(`STOP file present (${paths.stop}) — not starting ${name}`); return 'stop'; }
    if (slot !== 'ok') { say(`${name}: UPDATE while waiting for a lane — starting no session, skip`); return 'skipped:update'; }
    const freeSlot = cloud ? dropCloudSlot : dropSlot;
    if (!(await settleCloudSessions(`${goal.programme}/${goal.goal}`, { env: deps.env, now: deps.now().getTime() }))) {
      freeSlot();
      say(`${name}: a session in the cloud is on it and is waited for — nothing else is started`);
      return 'skipped:cloud-live';
    }
    // A session in the cloud is billed to the plan it is started from; there is no key there.
    const picked = await billingFor(launch, route, settings.model, { planOnly: cloud || goal.i18n === true });
    if (picked.billing === 'unavailable') {
      freeSlot();
      return noCapacity(name, picked.why);
    }
    const admission = disk ? await disk.admit({ trigger: 'session:start', what: 'no session', hold: true }) : { admitted: true };
    if (!admission.admitted) {
      freeSlot();
      if (admission.busy) return 'skipped:disk-busy';
      const line = `disk: ${gb(admission.available)} free — no session started: ${admission.reason}`;
      say(line);
      writeJson(paths.disk, { at: stamp(), free_bytes: admission.available, line });
      return 'skipped:disk';
    }
    let translationCurrent = null;
    try {
      // A hold written since the pick (or during admission) starts nothing and writes nothing on the goal (C5a).
      if (heldBy(goal)) return 'skipped:held';
      const lost = placeGoalWorktrees(goal, name);
      if (lost) {
        if (heldBy(goal)) return 'skipped:held';
        goalWithoutWord(goal, name, `no session started: ${lost}`);
        return 'skipped:worktree';
      }
      // A review starts on a clean tree only: a dirty one holds a fault or work nobody has judged (a dead review's fault replay was left there, 2026-11-06).
      const dirty = review ? dirtyWorktrees(goal) : [];
      if (dirty.length) {
        if (heldBy(goal)) return 'skipped:held';
        goalState(goal, name, { status: 'Martin' }, { comment: `the review did not start: ${dirtySentence(dirty)} — nothing is reset here; review recovery cannot safely continue` });
        return 'skipped:dirty';
      }
      // A goal's branch is made when it can start: one made at `mc goal new` in a
      // later phase is remade from origin/main before its first build, if unbuilt.
      if (kind === 'build' && !lastBuildEntry(goal.log) && !isTranslationCut(goal, goal.log)) {
        remakeUnbuiltBranches({ git: deps.git, dir: goal.dir, goal: goal.goal, repos: goal.repos, say: (repo, text) => say(`${name}: ${repo} ${text}`) });
      }
      const branch = goalBranch({ git: deps.git, dir: goal.dir, goal: goal.goal, repo: repoName });
      const repo = repos.find((item) => item.name === repoName);
      let pr = null;
      let found = null;
      if (review) {
        pr = repo ? goalPr(repo, branch) : { error: `${repoName} is not a repository this runner knows` };
        if (pr?.error) { say(`${name}: its pull request could not be read (${pr.error}) — skip`); return 'skipped:github'; }
        if (!pr) {
          if (heldBy(goal)) return 'skipped:held';
          if (deskRounds(parseLog(deps.read(logPath) ?? '')) > 0) goalState(goal, name, { status: 'Martin' }, { comment: `${NO_REVIEW_PR_AGAIN} — the desk must inspect it` });
          else goalState(goal, name, { stage: 'desk' }, { comment: `${NO_REVIEW_PR} — ${branch} goes to the desk` });
          return 'skipped:no-pr';
        }
      }
      // The untouched areas the branch changed: the one function the move out of review checks against (`review-verdict.js`).
      // A goal cut from an order has no stand and is judged by one line, `part`: no area is read for it and no write-back line asked.
      const cut = cutFromOrder(goal);
      if (review) found = cut ? { tripped: [] } : trippedAreas({ goal, dir: goal.dir, reviewRepo: repoName, head: pr.head, git: deps.git, exists: deps.exists });
      // The areas judged as the user sees it, asked once here: the prompt names them and MC_REVIEW_SEEN holds the same list.
      const judged = review && !cut ? seenAreas({ goal, dir: goal.dir, tripped: found.tripped ?? [], git: deps.git, exists: deps.exists }) : { seen: [] };
      // The write-back line: asked of a version 2 goal's review when its programme has a record, so what the programme
      // made true is checked against docs/technical goal by goal (mc-goals.md, "The verdict"). The prompt and
      // MC_REVIEW_WRITE_BACK carry the same fact.
      const writeBack = review && !cut && goal.version === 2 && readRecord(join(programsHome(deps.env), goal.programme), { read: (path) => deps.read(path) }).status === 'valid';
      // The brief is the goal as `mc goal show` renders it; a record from a test without one has none. A goal cut from
      // an order holds no text: its brief is its part and the order's shared sections, or for the last goal the
      // documentation text and the order whole, as the document has them at this moment (the released snapshot of a
      // repair programme, else README.md), read anew for every session.
      const order = cut ? (release?.snapshot ? release.snapshot.text : orderText({ home: programsHome(deps.env), programme: goal.programme, read: deps.read })) : null;
      const translation = kind === 'build' && goal.i18n ? prepareTranslation(goal, name, order) : {};
      if (translation.wait) return 'skipped:i18n-verification';
      // Attach after any fast-forward of an i18n branch, not to the old revision.
      // A session in the cloud installs its own on its machine.
      const attached = cloud ? { ok: true } : await deps.attachDeps(worktree);
      if (!attached.ok) say(`${name}: dependencies could not be attached — ${attached.why}`);
      const given = cut ? orderBrief({ goal, programme: goal.programme, home: programsHome(deps.env), text: order, env: deps.env, targets: translation.targets }) : null;
      if (cut && !given) return 'skipped:held';
      const brief = given ? given + (translation.brief ?? '') : (goal.title ? renderGoalText(liveDocuments(goalOfRecord(goal), deps.env)) : null);
      const told = { name: `${goal.programme}/${goal.goal}`, dir: goal.dir, worktree, branch, brief, part: cut ? goal.part ?? null : null, documentation: goal.documentation === true, i18n: goal.i18n === true };
      const prompt = review
        ? goalReviewPrompt({ ...told, pr: pr.number, head: pr.head, verdict: goal.verdict, tripped: found.tripped ?? [], trippedError: found.error ?? null, seen: judged.seen ?? [], seenError: judged.error ?? null, writeBack })
        : repair
        ? goalDeskPrompt({ ...told, verdict: goal.verdict, why: goal.log.findLast((entry, index) => entry.stage === 'desk' && goal.log[index - 1]?.stage !== 'desk') ?? null })
        : mend
        ? goalMendPrompt({ ...told, stage: goal.stage, status: goal.status, why: goal.log.at(-1) })
        : goalPrompt(told);
      const instructions = instructionsFor(launch.id, role.overlay);
      const args = cloud ? null : headlessArgs({ toolId: launch.id, adapter: launch.adapter, model: settings.model, effort: settings.effort, advisor: settings.advisor, instructions, prompt, profileArgs, cache: role.cache });
      const ts = stamp().replace(/[-:]/gu, '');
      // A goal's name holds a `/`, which a file stem may not.
      const stem = `goal-${goal.programme}-${goal.goal}-${ts}`;
      const out = join(paths.log, stem);
      // Before anything a launch leaves behind (the in-flight file, the scratch directory, a log entry).
      if (offlineHeld()) { say(`${name}: not started — the API server cannot be reached until ${untilText(offlineHold.until)}`); return 'skipped:offline'; }
      const entriesBefore = parseLog(deps.read(logPath) ?? '').filter((entry) => entry.tool !== 'runner').length;
      // A review that wrote its verdict wrote something about the goal (`cutShortSession`).
      const verdictPath = join(goal.dir, REVIEW_FILE);
      const verdictBefore = review ? (deps.read(verdictPath) ?? null) : null;
      // What a build session is judged on, read before it starts (`afterBuild`).
      const progressBefore = kind === 'build' || repair ? progressReading(goal) : null;
      // The round may correct its order: the README as it was when the goal came to the desk stays beside the goal, so the
      // review after it reads what was changed. Its first line names that arrival: a later session of the round keeps it.
      if (repair && !release?.snapshot) {
        // A goal with a text of its own is its own order.
        const order = cut ? orderText({ home: programsHome(deps.env), programme: goal.programme, read: deps.read }) : brief;
        const mark = `<!-- ${cut ? 'README.md' : 'The goal'} as it was when ${name.replace(/^goal:/u, '')} came to the desk, ${stageSince(goal) ?? '—'} -->\n`;
        const kept = join(goal.dir, ORDER_BEFORE_FILE);
        if (order && !String(deps.read(kept) ?? '').startsWith(mark)) deps.write(kept, `${mark}${order}`);
      }
      say(`${name}: ${kind} starting${cloud ? ' in the cloud' : ''} (${describeSettings(launch.shortName, settings)}${cloud ? '' : `, ${describeWatch(launch.id, settings)}`})${picked.billing === 'credits' ? ` · on credits (${picked.why})` : ''} · ${routeList} list: ${route.basis} (${route.why})`);
      const t0 = deps.now().getTime();
      // There exactly as long as the session is, so in flight and slot are one
      // fact, and the eligibility of this goal is that same fact.
      const currentPath = paths.currentFor(repoName, lane);
      const current = {
        name, step: null, kind, variant: goalVariant(kind), programme: goal.programme, repo: repoName, lane, tool: settings.tool, model: settings.model,
        effort: settings.effort, advisor: settings.advisor, billing: picked.billing,
        check_in_minutes: requireCapability(launch.id, 'WATCH')?.checkIn ? settings.checkInMinutes : null, check_ins: 0,
        started: stamp(), pid, worktree: cwd, ...(cloud ? { cloud: true } : {}),
        ...(revision ? { repair_revision: revision } : {}),
        ...(marked?.generation ? { generation: marked.generation } : {}),
        ...(deps.identity?.(pid) || {}),
        role: roleRecord({ name: role.name || roleName, source: roleSourceOf(role) || 'canon', overlay: role.overlay, instructions }),
      };
      writeJson(currentPath, current);
      if (kind === 'build' && goal.i18n) translationCurrent = currentPath;
      const scratch = join(paths.scratch, stem);
      // Who owns it, and later that the session ended: tidy's rule S removes a
      // worktree or DerivedData in it only on that record, never on age.
      const scratchMarker = { schema: SCRATCH_SCHEMA, version: 1, owner: 'runner', runner_pid: pid, session: name, kind, stem, started: stamp() };
      let scratchEnv = {};
      try {
        deps.mkdir(scratch);
        writeJson(join(scratch, SCRATCH_MARKER), scratchMarker);
        scratchEnv = { MC_SCRATCH: scratch };
      } catch (error) {
        say(`${name}: no scratch directory (${scratch}): ${error.message} — starting without MC_SCRATCH`);
      }
      let result;
      let reserveRefusal;
      try {
        const sessionEnv = {
          // Nobody watches: the hook refuses Martin's acts (HEADLESS_RULES).
          MC_HEADLESS: '1',
          MC_ROLE: roleName, MC_PROGRAMME: goal.programme,
          MC_GOAL: `${goal.programme}/${goal.goal}`, MC_REPO: repoName, MC_WORKAREA: worktree, MC_TOOL: settings.tool,
          // The review uses this head as context; the Stop hook reads when it began.
          ...(review ? { MC_REVIEW_HEAD: pr.head, MC_REVIEW_PR: String(pr.number), MC_SESSION_STARTED: new Date(t0).toISOString() } : {}),
          ...(review && judged.seen?.length ? { MC_REVIEW_SEEN: judged.seen.join(' ') } : {}),
          ...(writeBack ? { MC_REVIEW_WRITE_BACK: '1' } : {}),
          ...(revision ? { MC_REPAIR_REVISION: revision } : {}),
          ...(settings.model ? { MC_MODEL: settings.model } : {}),
          ...scratchEnv,
        };
        const tool = cloud
          ? { bin: process.execPath, args: [] }
          : gatewayLaunch({ provider: providerOf(launch), model: settings.model, bin: launch.spec.bin, args, billing: picked.billing, runnerAdmission: true });
        const rechecked = await admission.recheck?.();
        if (rechecked && !rechecked.admitted) {
          say(rechecked.line);
          writeJson(paths.disk, { at: stamp(), free_bytes: rechecked.available, line: rechecked.line });
          return 'skipped:disk';
        }
        // Allocation can yield. A stop, a handover or a hold during it cancels launch,
        // and the existing finally blocks release admission and the slot.
        if (stopRequested()) return 'stop';
        if (updateRequested()) return 'skipped:update';
        if (heldBy(goal) || (revision && goalRelease(goal, revision)?.problems)) return 'skipped:held';
        if (cloud) {
          const placed = placeInCloud({ goal, name, kind, roleName, branch, worktree, repoName, scratch, settings, launch, instructions, prompt, sessionEnv });
          if (placed.error) { say(`${name}: not started in the cloud — ${placed.error}`); return 'skipped:cloud'; }
          tool.args = placed.args;
        }
        const handoffPath = join(scratch, MERGE_HANDOFF_FILE);
        // A session whose `mc goal stage merge` ends it: a review, and a mend in merge.
        const canHandoff = (review || mend) && scratchEnv.MC_SCRATCH;
        if (canHandoff) remove(handoffPath);
        const pendingSession = runnerSession(tool, {
          cwd,
          logPath: `${out}.jsonl`,
          onSpawn: (childPid) => { current.session_pid = childPid; writeJson(currentPath, current); },
          handoff: canHandoff ? () => {
            try {
              const recorded = JSON.parse(deps.read(handoffPath) ?? 'null');
              return recorded?.goal === `${goal.programme}/${goal.goal}`
                && (recorded.revision ?? null) === (revision ?? null)
                && (!revision || !goalRelease(goal, revision)?.problems);
            }
            catch { return false; }
          } : null,
          // The child of a session in the cloud keeps its own limits (cloud-watch.js) and is told nothing on the way.
          ...(cloud ? {} : watchFor(launch, settings, {
            prompt, name, checkInText: mend ? goalMendCheckInPrompt : goalCheckInPrompt,
            onCheckIn: (count) => writeJson(currentPath, { ...current, check_ins: count }),
          })),
          env: sessionEnv,
          unsetEnv: dropEnv(launch),
        });
        admission.release?.();
        result = await pendingSession;
        reserveRefusal = gatewayRefusal(tool, result);
      } finally {
        if (!translationCurrent) remove(currentPath);
        if (scratchEnv.MC_SCRATCH) {
          try { writeJson(join(scratch, SCRATCH_MARKER), { ...scratchMarker, ended: stamp(), exit: result?.status ?? null }); } catch { /* kept: no end, no removal */ }
        }
      }
      const seconds = Math.round((deps.now().getTime() - t0) / 1000);
      writeSessionLogs(out, result);
      // After the end marker and the finalized logs: this session's own ready exports only (scratch.js). A failure is
      // recorded as cleanup and changes nothing about the session, the goal or the provider.
      await reclaimSessionExports(scratchEnv.MC_SCRATCH, name);
      // The cloud took no session: no answer about the goal, which this machine or a later pass takes.
      if (cloud && String(result.stdout).includes(`"${NOT_STARTED}"`)) { 
        cloudPauseUntil = deps.now().getTime() + CLOUD_PAUSE_MS;
        say(`${name}: ${lastLine(result) || 'the cloud session was not started'} — nothing more is started there for ${CLOUD_PAUSE_MS / 60_000} minutes`);
        return 'skipped:cloud';
      }
      noteWindows({ name, launch }, result.stdout);
      if (reserveRefusal) {
        return recordReserveWait(reserveRefusal, { name, kind: runsKind({ kind, variant: goalVariant(kind) }), settings, result, t0 });
      }
      const read = readSessionOutput({ toolId: launch.id, stdout: result.stdout, stderr: result.stderr, exitCode: result.status, timedOut: result.timedOut, stalled: result.stalled, now: deps.now(), model: settings.model });
      if (result.handedOff) read.note = 'success,queued';
      noteOfflineEnding(name, read.interrupted, { startedAt: t0 });
      recordRefusal({ name, launch, route }, read, picked.billing);
      refuseProvider(read, launch, picked.billing, settings.model);
      const entriesAfter = parseLog(deps.read(logPath) ?? '').filter((entry) => entry.tool !== 'runner');
      const spoke = entriesAfter.length > entriesBefore;
      const verdictChanged = review && (deps.read(verdictPath) ?? null) !== verdictBefore;
      const cutShort = cutShortSession({ spoke, verdictChanged, read, result });
      // A session the host refused every tool is no answer about the goal: no entry, no step toward any count (`hostRefusedEnding`).
      const hostRefused = hostRefusedEnding(name, launch, result, { spoke: spoke || verdictChanged });
      const ending = `${read.note}, ${seconds} s`;
      // A build or repair that wrote no entry and ended on its provider answers nothing about the goal (`providerCutShort`).
      const buildCutShort = !review && !mend && providerCutShort({ produced: spoke, read }) === 'provider';
      // A build or repair that declined the work answers nothing about the goal's progress (`afterDecline`).
      const declining = spoke && progressBefore && entriesAfter.slice(entriesBefore).some(declinesWork);
      // A goal held when its session ends belongs to its hold's owner (D2): no stage, status or entry is written here.
      const holdAtEnd = readHold(goal.dir, deps.read);
      if (revision && goalRelease(goal, revision)?.problems) say(`${name}: repair release changed while the session ran — its result cannot advance delivery`);
      else if (result.handedOff) { say(`${name}: handed to the merger — lane released`); }
      else if (holdAtEnd) say(`${name}: held by ${holdAtEnd.by ?? '—'} since ${holdAtEnd.at ?? '—'} when its session ended — stage and status stay, nothing is written`);
      else if (hostRefused) say(`${name}: ${kind} refused every tool by the host — no answer about the goal, it runs again`);
      // A quota or API ending answers nothing about the goal: the next pick takes it again.
      else if (mend && !read.quota && !read.interrupted) afterMend(goal, name, { stage: goal.stage, status: goal.status });
      // A review cut short answers nothing about the goal: no review entry, no runner entry, and not the goalWithoutWord branch.
      else if (review && cutShort) goalCutShort(name, kind, settings, ending);
      // An offline ending answers nothing about the goal, even after the review wrote something.
      else if (review && read.interrupted !== 'offline') afterReview(goal, name, ending);
      // A build cut short by its provider: no runner entry, no step toward the silent-build stop.
      else if (buildCutShort) goalCutShort(name, kind, settings, ending);
      else if (declining) afterDecline(goal, name, route.candidate, textBefore);
      else if (kind === 'build' && goal.i18n && await finishTranslation(goal, name, release, { countProgress: !read.quota && !read.interrupted })) { /* verified, waiting, or counted by the handoff */ }
      else if (spoke && progressBefore && !read.quota && !read.interrupted) afterBuild(goal, name, progressBefore);
      else if (!spoke && read.interrupted !== 'offline') goalWithoutWord(goal, name, `session ended without a log entry (exit ${result.status}, ${seconds} s)`);
      // A goal mend cut short leaves the count as it was; every other session cut short adds to it, and one that was not resets it.
      if (!hostRefused) countCutShort(launch, settings, review ? cutShort : mend ? (cutShort ? null : false) : buildCutShort);
      const note = hostRefused ? 'host-refused' : spoke ? read.note : `${read.note},no-log`;
      logRun({ ts: stamp(), name, kind: runsKind({ kind, variant: goalVariant(kind) }), exit: result.status, seconds, pr: '-', turns: read.turns, input: read.input, output: read.output, cacheRead: read.cacheRead, cacheWrite: read.cacheWrite, session: read.session, note, landSeconds: null, model: settings.model, cls: kind === 'build' ? 'build' : '-', tool: settings.tool, effort: settings.effort, billing: picked.billing, cost: read.cost });
      say(`${name}: ${kind} done rc=${result.status} ${seconds}s turns=${read.turns} note=${note}`);
      return 'ran';
    } finally {
      if (translationCurrent) remove(translationCurrent);
      admission.release?.(); freeSlot();
    }
  }


  /**
   * Makes a goal session ready to run in the cloud: its branch on GitHub, its record and ticket, and its prompt in a file
   * the child reads. Returns the child's arguments, or `{ error }`. What the session is told is what a session here is
   * told, with this machine's work root written as the cloud's.
   */
  function placeInCloud({ goal, name, kind, roleName, branch, worktree, repoName, scratch, settings, launch, instructions, prompt, sessionEnv }) {
    const config = cloudSetting(deps);
    if (!config.lanes) return { error: 'the cloud is off' };
    if (!sessionEnv.MC_SCRATCH) return { error: 'it has no scratch directory' };
    const dirty = dirtyWorktrees(goal);
    if (dirty.length) return { error: dirtySentence(dirty) };
    const pushed = deps.git(worktree, ['push', '-q', 'origin', `HEAD:refs/heads/${branch}`]);
    if (!pushed.ok) return { error: `${branch} could not be pushed: ${lastLine(pushed)}` };
    const reference = `${goal.programme}/${goal.goal}`;
    const { record, ticket } = (deps.cloudSession ?? createCloudSession)({
      goal: reference, kind, role: roleName, repo: repoName, repos: goal.repos, branch, worktree, dir: goal.dir, stage: goal.stage, part: goal.part ?? null, env: sessionEnv,
    }, { env: deps.env, now: deps.now() });
    const promptPath = join(scratch, 'cloud-prompt.txt');
    const away = (text) => String(text).replaceAll(root, '~/mc');
    deps.write(promptPath, cloudPrompt({ goal: reference, branch, role: roleName, address: config.address, ticket, instructions, task: away(prompt) }));
    say(`${name}: cloud session ${record.id}`);
    return { args: [MC_CLI, 'cloud', 'watch', record.id, '--prompt', promptPath, '--bin', launch.spec.bin, '--name', `${kind}: ${reference}`, '--model', settings.model || 'sonnet', '--effort', settings.effort || 'high', '--environment', config.environment] };
  }

  /** `github.json`: the repositories whose last ask failed, by name. Absent is none. */
  function readGithub() {
    try {
      const state = JSON.parse(deps.read(paths.github) || '{}');
      return state && typeof state === 'object' && !Array.isArray(state) ? state : {};
    } catch { return {}; }
  }

  function writeGithub(state) {
    if (Object.keys(state).length) writeJson(paths.github, state);
    else remove(paths.github);
  }

  /**
   * The merger's side of the world, read with it (ruling 30). A queue with
   * jobs and no merger alive is a merger that was killed — the machine slept,
   * somebody ended it — and one is started here, so a queued pull request
   * never waits on somebody typing `mc merge` again. Between the rounds a job
   * announces itself (`onQueueNotice`). A job another live merger holds is not
   * work for a new one, as `serve` sees it too, and one put back until later
   * gets one timer for that moment.
   */
  let stopDue = () => {};
  function wakeMerger() {
    const pending = inLine(deps.pendingMerges ? deps.pendingMerges(root) : []);
    if (!pending.length || !deps.startMerger || readMerger({ root, alive })) return;
    const now = deps.now().getTime();
    const held = heldByMerger({ pid: null, alive });
    if (!nextJob(pending, { now, held })) {
      const due = nextDueAt(pending, { now, held });
      stopDue();
      stopDue = due != null && deps.after ? deps.after(due - now, () => wakeMerger()) : () => {};
      return;
    }
    const started = deps.startMerger({ root });
    say(`merger: ${pending.length} pull request${pending.length === 1 ? '' : 's'} queued and no merger running — ${started.pid ? `started pid ${started.pid}` : `could not start one (${started.error || 'no pid'})`}`);
  }

  /**
   * Every repository fetched and asked what is open, once: one `gh pr list`
   * per repository, where the network is already being paid for by the fetch
   * beside it. What GitHub says goes to the page's cache (`mergePrs`); a
   * repository GitHub could not be asked for is named in `prsFailed` and
   * backed off (github-backoff.js). `only` narrows it to one repository —
   * what a lane re-reads, so two lanes never fetch the same repository at the
   * same moment. Returns `{ prs, prsFailed }`.
   */
  function askGithub({ only = null } = {}) {
    wakeMerger();
    const prs = [];
    const prsFailed = [];
    const github = readGithub();
    const answered = [];
    for (const repo of repos) {
      if (only && repo.name !== only) continue;
      if (!deps.exists(gitDirOf(repo))) continue;
      deps.git(repo.path, ['fetch', '-q', 'origin']);
      // A repository whose last ask failed is not asked again until its
      // backoff has run out (github-backoff.js): every ask at a locked keychain
      // left a modal and a process behind (2026-09-20).
      const held = github[repo.name];
      if (held && !mayAsk(held, deps.now())) {
        prsFailed.push(repo.name);
        say(`${repo.name}: GitHub not asked — ${held.attempts} failure(s) since ${held.since}, next ask at ${nextAskAt(held)}`);
        continue;
      }
      const asked = deps.gh(repo.path, PR_LIST_ARGS);
      try {
        if (!asked.ok) throw new Error(asked.stderr.trim().split('\n').at(-1) || 'gh pr list failed');
        prs.push(...JSON.parse(asked.stdout || '[]').map((pr) => ({ repo: repo.name, ...pr })));
        answered.push(repo.name);
        if (held) {
          delete github[repo.name];
          writeGithub(github);
          say(`${repo.name}: GitHub answers again after ${held.attempts} failure(s) since ${held.since}`);
        }
      } catch (error) {
        prsFailed.push(repo.name);
        const diagnosis = deps.diagnoseGithub ? deps.diagnoseGithub(error?.message || error) : null;
        github[repo.name] = failedAsk(held, { at: stamp(), error: error?.message || error, diagnosis });
        writeGithub(github);
        const cause = GITHUB_CAUSES[diagnosis?.cause];
        say(`${repo.name}: GitHub could not be asked what is open (${error?.message || error})${cause ? ` — ${cause.label}, ${cause.command === false ? '' : 'run: '}${cause.fix}` : ''} — next ask at ${github[repo.name].next_ask}`);
      }
    }
    // What GitHub just said is what the page draws, rather than whatever the
    // last `mc --fresh` heard (page-cache.js `mergePrs`). A cache that cannot
    // be written costs the page its freshness and the pass nothing.
    try {
      mergePrs({
        root,
        repos: answered,
        prs: prs.filter((pr) => answered.includes(pr.repo)),
        now: deps.now(),
        read: (path) => deps.read(path),
        write: writeJson,
      });
    } catch { /* the page says how old its cache is */ }
    return { prs, prsFailed };
  }

  /**
   * What a free lane takes next, on every repository (`pickWork`,
   * lane-pick.js): the goals `goalWork` says could start, each with its kind
   * and how long it has waited, against the repositories of the sessions
   * already in flight. Goal sessions and goal-less main-red mends share this pick.
   *
   * What this adds to the rule is what only the running process knows: what
   * the lanes are holding, and what this pass has already been refused on —
   * a name (`passed`), or a whole repository whose refusal was about the
   * moment (`waited`).
   */
  function nextWork({ repo = null, passed = new Set(), waited = new Map(), carry = null, cloud = false } = {}) {
    if (cloud && deps.now().getTime() < cloudPauseUntil) return null;
    const others = stepsHeld().filter((held) => held.other && held.cloud === cloud);
    const names = (repo ? [repo] : repos.map((item) => item.name)).filter((name) => !waited.has(name));
    // A ready order is cut before the goals are read, so a goal the cut makes is a candidate of this same pick.
    cutOrders();
    const items = cloud ? goalWork({ repos: names, passed }).filter(mayRunInCloud) : [...goalWork({ repos: names, passed }), ...mainMendWork(names, passed), ...deployMendWork(names, passed), ...decisionWork(names, passed), ...archiveWork(names, passed), ...managerWork(names, passed),
      ...legalWork({ repos: names, taken: new Set([...passed, ...claims, ...stepsHeld().map((x) => x.name)]), env: deps.env, now: deps.now() }), ...sourceAuthorWork(names, passed)];
    const held = [...[...claimRepos].filter(([name]) => cloudClaims.has(name) === cloud).map(([, repoName]) => repoName), ...others.map((item) => item.repo)].filter(Boolean);
    const priorities = new Map();
    for (const item of items) {
      if (item.mainMend || item.decision || item.deployMend || item.archiveTurn || item.managerTurn || item.legalCase || item.sourceAuthor) continue;
      const programme = item.goal.programme;
      if (!priorities.has(programme)) priorities.set(programme, readProgrammePriority(programme, { home: programsHome(deps.env), read: deps.read }));
      item.priority = priorities.get(programme);
    }
    return pickWork({ items, held, lanes: cloud ? cloudSetting(deps).lanes : capNow(), carry });
  }

  const sourceHealth = createSourceHealthPoll({
    read: deps.sourceAuthorHealth, now: () => deps.now().getTime(),
    onUnread: () => say('open-sources: public source health report unread; will retry'),
  });
  async function pollSourceHealth() {
    if (!repoOf('memoro') || !deps.sourceAuthorEnabled?.() || claims.has(SOURCE_AUTHOR_NAME)) return;
    await sourceHealth.poll();
  }

  function sourceAuthorWork(names, passed) {
    if (!names.includes('memoro') || !deps.sourceAuthorRun || !deps.sourceAuthorEnabled?.() || passed.has(SOURCE_AUTHOR_NAME) || claims.has(SOURCE_AUTHOR_NAME) || stepsHeld().some(item => item.name === SOURCE_AUTHOR_NAME)) return [];
    const batch = sourceAuthorBatch({ repo: repoOf('memoro'), root, git: deps.git, merges: deps.pendingMerges?.(root), health: sourceHealth.rows });
    return batch ? [{ name: SOURCE_AUTHOR_NAME, repo: 'memoro', kind: 'build', variant: 'goal', since: stamp(), priority: 0, sourceAuthor: batch }] : [];
  }

  async function sourceAuthorPass({ name, repo: repoName }, { lane }) {
    const claimed = lock(root, () => {
      if (claims.has(name) || stepsHeld().some(item => item.name === name)) return false;
      claims.add(name); claimRepos.set(name, repoName); return true;
    }, { strict: true, name: 'source-author-claim' });
    if (!claimed) return { ran: 0 };
    let slot = false, admission, currentPath;
    try {
      const waited = await waitForSlot(name, { repo: repoName, lane });
      if (waited !== 'ok') return { ran: 0, stop: waited === 'stop' };
      slot = true;
      const stopped = () => stopRequested() || updateRequested() || offlineHeld();
      if (stopped()) return { ran: 0 };
      admission = disk ? await disk.admit({ trigger: 'session:start', what: 'no session', hold: true }) : { admitted: true };
      if (!admission.admitted) return { ran: 0, waited: admission.busy ? 'skipped:disk-busy' : 'skipped:disk' };
      const repo = repoOf(repoName);
      const batch = sourceAuthorBatch({ repo, root, git: deps.git, merges: deps.pendingMerges?.(root), health: sourceHealth.rows });
      if (!batch || stopped()) return { ran: 0 };
      currentPath = paths.currentFor(repoName, lane);
      writeJson(currentPath, { name, kind: 'open-sources', repo: repoName, lane, pid, started: stamp(), tool: 'codex', billing: 'plan', worktree: batch.path,
        ...(marked?.generation ? { generation: marked.generation } : {}), ...(deps.identity?.(pid) || {}) });
      admission.release?.();
      admission = null;
      const ok = await deps.sourceAuthorRun({ repo, batch, git: deps.git, attachDeps: deps.attachDeps, env: deps.env, say, stopped, exists: deps.exists, read: deps.read });
      return ok ? { ran: 1, name, goal: false } : { ran: 0, reason: 'source-author-not-complete' };
    } catch (error) {
      say(`${name}: ${error.message}`);
      return { ran: 0, reason: 'source-author-failed' };
    } finally {
      if (currentPath) remove(currentPath);
      admission?.release?.();
      if (slot) dropSlot();
      claims.delete(name); claimRepos.delete(name);
    }
  }

  /**
   * Whether a goal session may go to the cloud: its kind is allowed there, a model that can run there is free, and it is
   * a goal of one repository — the cloud's clone — that carries no released repair and no translation, and whose
   * directory does not hold `STAYS_HERE_FILE`.
   */
  function mayRunInCloud({ goal, kind }) {
    if (deps.read(join(goal.dir, STAYS_HERE_FILE)) != null) return false;
    if (!cloudSetting(deps).kinds.includes(kind) || goal.repos.length !== 1 || goal.i18n === true || goalRelease(goal)) return false;
    return Boolean(kind === 'review' ? reviewRoute(goal, { cloud: true }).ok : routeClass(kind === 'repair' ? 'finish' : kind, { cloud: true }).ok);
  }

  /**
   * The sessions in flight on this machine, one per `current-*.json`: its
   * `name`, the `pid` of the runner holding it, and `other` when that is a
   * live runner that is not this one — the runner a handover replaced,
   * finishing what it held. A file naming a dead pid is nobody's: it is moved
   * to `runner/log/` and said, not returned — a lane killed with its runner
   * never reaches the `finally` that removes its file (`runGoal`).
   */
  function stepsHeld() {
    return paths.currents().flatMap((path) => {
      let held = null;
      try { held = JSON.parse(deps.read(path) ?? ''); } catch { held = null; }
      const owner = Number(held?.pid);
      const known = Number.isInteger(owner) && owner > 0;
      const foreign = known && owner !== pid;
      const identityStatus = foreign && deps.platform === 'linux'
        ? linuxIdentityStatus(held, deps.identity?.(owner), alive(owner)) : null;
      if (foreign && (!alive(owner) || identityStatus === 'stale')) {
        const to = join(paths.log, `dead-${basename(path, '.json')}-${owner}.json`);
        const discard = () => {
          let latest = null;
          try { latest = JSON.parse(deps.read(path) ?? ''); } catch { return false; }
          if (Number(latest?.pid) !== owner || latest?.generation !== held?.generation) return false;
          if (!deps.move?.(path, to)) remove(path);
          return true;
        };
        if (deps.platform === 'linux') {
          try { Promise.resolve(deps.lifecycleLock(root, discard)).catch(() => {}); } catch { /* retain the record if the gate fails */ }
        } else discard();
        say(`lane file ${basename(path)} names pid ${owner}, which is gone — ${held?.name || 'nothing named'}; moved to log/${basename(to)}`);
        return [];
      }
      const lane = Number.isInteger(held?.lane) && held.lane > 0 ? held.lane : 0;
      return [{ path, cloud: held?.cloud === true, programme: held?.programme, kind: held?.kind, name: held?.goal_reference ? `goal:${held.goal_reference}` : held?.name || null, repo: held?.repo || null, lane, pid: known ? owner : null, other: foreign, ...(identityStatus ? { identityStatus } : {}) }];
    });
  }

  /**
   * What this runner still has in flight, for the lines a stopping lane
   * writes: until 2026-10-10 each lane that finished its last session wrote
   * `runner exit on STOP`, five times in seven minutes, while the runner went
   * on with a session for another hour.
   */
  function stillHeld() {
    const own = stepsHeld().filter((held) => held.pid === pid).map((held) => held.name || 'a session');
    return own.length ? `the runner still finishes ${own.join(', ')}` : 'nothing else is in flight';
  }

  /**
   * The other runner holding a session in this lane, or null when nothing
   * does. A lane is a number, not a repository: its file is named for the
   * repository of the session in it (`paths.currentFor`), so a successor's lane
   * waits while its predecessor holds any session under the same number. A
   * file from before the total names a lane within its repository, and is
   * read the same way.
   */
  function laneHolder(lane) {
    return stepsHeld().find((held) => held.other && held.lane === lane) || null;
  }

  /**
   * One pass of one lane: the first goal nothing stops, run — and the answer,
   * so the lane knows whether to pick again at once or to wait.
   *
   * Returns `{ ran, stop, waited, name, goal }`. `ran` is 0 or 1: a pass ends
   * when a session has run, because the goals it was picked from have moved
   * on, and the next pick must be made against them as they are now. `waited`
   * is a refusal about the machine (disk, memory) — the lane sleeps and asks
   * again, using a short retry for temporary admission contention. A goal that
   * did not start is passed over for the rest of this pass
   * and the lane takes the next one, so one stuck goal does not stand in front
   * of the rest.
   *
   * `last` is the `{ name }` this lane ran a moment ago, which the picker
   * weighs (`pickWork`'s `carry`). `passed` seeds the names this pass already
   * has an answer for — which is how a test drives a lane without a clock.
   */
  async function pass({
    repo = null, lane = 0, tag = null, last = null, passed: already = [], cloud = false,
  } = {}) {
    const label = tag || repo || 'run';
    const passed = new Set(already);
    // The hold: a tick during it picks nothing, starts nothing, and says nothing per goal.
    if (offlineHeld()) return { ran: 0 };
    const diskWait = await diskRoom('lane');
    if (diskWait) return { ran: 0, waited: diskWait };
    // A session in the cloud uses none of this machine's memory to speak of.
    if (!cloud && !memoryRoom()) return { ran: 0, waited: 'skipped:memory' };
    for (;;) {
      if (stopRequested()) return { ran: 0, stop: true };
      // A runner that has handed over finishes the pass it is in and picks
      // nothing more (`runLoop`).
      if (updateRequested()) return { ran: 0 };
      if (offlineHeld()) return { ran: 0 };
      const pick = nextWork({ repo, passed, carry: last?.name, cloud });
      if (!pick) return { ran: 0 };
      // Goal sessions and goal-less main-red mends use the same lane admission.
      say(`${label}: next — ${pick.name} (${pick.variant ? `${pick.kind} ${pick.variant}` : pick.kind})`);
      const ran = pick.decision
        ? await decisionPass(pick, { lane })
        : pick.legalCase
        ? await legalPass(pick, { lane })
        : pick.archiveTurn
        ? await archivePass(pick, { lane })
        : pick.managerTurn
        ? await managerPass(pick, { lane })
        : pick.mainMend
        ? await mainMendPass(pick, { lane })
        : pick.deployMend
        ? await deployMendPass(pick, { lane })
        : pick.sourceAuthor
        ? await sourceAuthorPass(pick, { lane })
        : await goalPass(pick, { lane, label, cloud });
      if (ran.ran || ran.stop || ran.waited) return ran;
      passed.add(pick.name);
    }
  }

  /**
   * Whether the volume where `MC_SCRATCH` is made admits a new session now
   * (disk-pressure.js `admit`): asked at the top of a pass and again at the
   * start itself, so a pass that waited for a slot does not start on an old
   * reading. A refusal — under 20 GB, or a reading that failed — is said once per line and written to `disk.json` for the page.
   * Returns a wait reason, or null when admitted. Temporary admission
   * contention is separate from insufficient space and writes no disk hold.
   * Sessions already running go on. No policy (a fixture) is room.
   */
  let diskLine = null;
  async function diskRoom(trigger) {
    if (!disk) return null;
    const answer = await disk.admit({ trigger: `session:${trigger}`, what: 'no session' });
    if (answer.admitted) {
      diskLine = null;
      if (deps.exists(paths.disk)) remove(paths.disk);
      return null;
    }
    if (answer.busy) return 'skipped:disk-busy';
    const line = `disk: ${gb(answer.available)} free — no session started: ${answer.reason}`;
    if (line !== diskLine) say(line);
    diskLine = line;
    writeJson(paths.disk, { at: stamp(), free_bytes: answer.available, line });
    return 'skipped:disk';
  }

  /**
   * The disk monitor's tick (`runLoop`'s timer, every `POLL_MS`): a cheap
   * reading, and a cleanup for space at once below 30 GB unless the cooldown
   * holds or one is going. Independent of the chores and lanes, so a nightly or a session in
   * flight does not hide the disk. A tick while the last is running is skipped.
   */
  let ticking = null;
  function diskTick() {
    // A dead cleanup is released and a hung one ended, on the same timer.
    try { cleanup?.check(); } catch (error) { say(`disk: cleanup check failed — ${error?.message || error}`); }
    if (!disk) return Promise.resolve(null);
    if (ticking) return ticking;
    ticking = disk.poll({ trigger: 'monitor' })
      .catch((error) => { say(`disk: monitor failed — ${error?.message || error}`); return null; })
      .finally(() => { ticking = null; });
    return ticking;
  }

  /**
   * Whether enough memory is free for a session to start, read once per pass
   * after `diskRoom`: under `MEMORY_MIN_FREE_PERCENT` the line is said and
   * written to `memory.json` for the page, and the pass starts nothing. No
   * reader, or no reading, is room.
   */
  function memoryRoom() {
    let free = null;
    try { free = deps.freeMemoryPercent ? deps.freeMemoryPercent() : null; } catch { free = null; }
    if (!Number.isFinite(free) || free >= MEMORY_MIN_FREE_PERCENT) {
      if (deps.exists(paths.memory)) remove(paths.memory);
      return true;
    }
    const line = `memory: ${free}% free, below ${MEMORY_MIN_FREE_PERCENT}% — no session started`;
    say(line);
    writeJson(paths.memory, { at: stamp(), free_percent: free, line });
    return false;
  }

  /**
   * What the runner does around its lanes, in its own loop: the day's
   * collect, the inbox drained, every repository fetched and asked what is
   * open, finished goals archived, the machine swept, and the daily jobs.
   */
  async function chores() {
    if (stopRequested()) return;
    // First, before the helper day and the desk turns: a red check not yet reacted to (D8).
    runTakeBackFallback();
    // runner.log to runner.log.1 past RUNNER_LOG_MAX_BYTES, before this pass says anything.
    try { deps.rotate?.(paths.runnerLog, RUNNER_LOG_MAX_BYTES); } catch { /* the log goes on growing */ }
    await dropPredecessor();
    await runHelperDay();
    await runIntakeDrain();
    try { (deps.syncDeskItems || syncDeskItems)({ env: deps.env || process.env, reportIssue: issue => say(`martin items: source issue ${issue.path}: ${issue.error}`) }); }
    catch (error) { say(`martin items: sync failed — ${error?.message || error}`); }
    await runSignals();
    await runRadar();
    await runLearning();
    const { prsFailed } = askGithub();
    await pollSourceHealth();
    // Which follow-ups are due is read off the deploy record and the merge commits the fetch just brought.
    followUpsDue(prsFailed);
    // `askGithub()` has just fetched every repository, mc's own checkout among
    // them, so origin/main is as fresh as it gets without another fetch.
    noticeNewCode();
    // A finished goal is archived at once (`goal-archive.js`); a programme never is.
    archiveGoalsDue();
    await reapOrphans();
    await sweepDockerChore();
    await runTidyDaily();
    // Last: the full runs it starts are the long work, and are not waited
    // for. The deps reading goes first: a minute a repository.
    await runDepsDaily();
    runMove();
    runStanding();
    await runNightly();
    await runSweep();
    // Advisory, not part of the deploy's check or its take-back decision.
    // Establish its admission floor before the check can spawn a child.
    try {
      deps.evaluationTick?.({
        now: () => deps.now().getTime(), alive: deps.alive || pidAlive,
        stopRequested, updateRequested, say: message => say(message),
      });
    } catch (error) {
      say(`evaluation: the pass failed — ${error?.message || error}`);
    }
    await runDeployCheck();
  }

  /**
   * The dev processes nobody owns any more (`dev-reap.js`). A reaper failure
   * never stops a round: it is said and the pass goes on. Only when a deps
   * object carries one — a test fixture without it reaps nothing on the
   * machine running the suite.
   */
  async function reapOrphans() {
    if (!deps.reapDevServers) return;
    try {
      const reaped = (await deps.reapDevServers() || []).filter((entry) => entry.done === 'reaped');
      if (reaped.length) say(`reap: ${reaped.length} orphaned dev process(es) removed`);
    } catch (error) {
      say(`reap: failed — ${error?.message || error}`);
    }
  }

  /**
   * The container runtime's sweep (`sweepDocker`, `docker.js`): dead leases,
   * labelled leftovers, and the idle stop of an OrbStack mc started. A sweep
   * failure never stops a pass: it is said and the pass goes on. Only when a
   * deps object carries one — a test fixture without `dockerSweep` touches no
   * Docker on the machine running the suite.
   */
  async function sweepDockerChore() {
    if (!deps.dockerSweep) return;
    try {
      const outcome = await deps.dockerSweep();
      if (outcome?.line) say(outcome.line);
    } catch (error) {
      say(`docker: sweep failed — ${error?.message || error}`);
    }
  }

  /**
   * runner.json — a runner is here, and this is the pid to test for life.
   *
   * And the commit it started on, when mc runs from a checkout: a runner
   * executes the code it was spawned with, not what the checkout holds now, so
   * the page can only say *an update is available* if the runner said what it
   * is (the page's MC line). Absent from an install with no checkout.
   */
  //
  // A successor names its `predecessor` — the runner it took over from, which
  // is still finishing what it held — until that pid is gone
  // (`dropPredecessor`), so `mc run stop` and the page find both.
  let marked = null;
  // `args` are the flags it runs with, for a take-over that keeps them
  // (`mc run --update` on a stopping runner); `takeover` says this runner
  // stands down when runner.json names another (`replaced`), which is what
  // makes taking over from it safe (run-control.js `takeOver`).
  const markRunner = ({ predecessor = null, drainers = [], args = [], generation = null, commit: knownCommit = undefined } = {}) => {
    const dir = knownCommit === undefined ? mcCheckout({ exists: deps.exists }) : null;
    const commit = knownCommit === undefined && dir ? gitOut(dir, ['rev-parse', '--short', 'HEAD']) : knownCommit;
    marked = {
      pid, started: stamp(), ...(commit ? { commit } : {}), args, takeover: true, ...(predecessor ? { predecessor } : {}),
      ...(drainers.length ? { drainers } : {}),
      ...(generation ? { generation } : {}),
      ...(deps.identity?.(pid) || {}),
    };
    writeJson(paths.runner, marked);
  };
  const dropPredecessor = async () => {
    if (!marked) return;
    const owners = [...(marked.drainers || []), ...(marked.predecessor ? [marked.predecessor] : [])];
    const dead = (owner) => {
      const isAlive = alive(Number(owner.pid));
      if (deps.platform !== 'linux') return !isAlive;
      const status = linuxIdentityStatus(owner, deps.identity?.(Number(owner.pid)), isAlive);
      return status === 'dead' || status === 'stale';
    };
    const gone = owners.filter(dead);
    if (!gone.length) return;
    const prune = () => {
      let latest = null;
      try { latest = JSON.parse(deps.read(paths.runner) ?? ''); } catch { return false; }
      if (Number(latest?.pid) !== pid || latest?.generation !== marked.generation) return false;
      const retained = owners.filter((owner) => !gone.some((item) => item.pid === owner.pid && (item.generation || '') === (owner.generation || '')));
      const { predecessor: _old, ...rest } = latest;
      const immediate = latest.predecessor && retained.find((item) => item.pid === Number(latest.predecessor.pid));
      marked = { ...rest, ...(retained.length ? { drainers: retained } : {}), ...(immediate ? { predecessor: immediate } : {}) };
      writeJson(paths.runner, marked);
      return true;
    };
    try {
      const changed = deps.platform === 'linux'
        ? await (deps.lifecycleLock || ((_root, fn) => fn()))(root, prune)
        : prune();
      if (changed) say(`drainer owner(s) ${gone.map((owner) => owner.pid).join(', ')} have ended; pruning them from runner.json`);
    } catch { /* do not mutate state without the lifecycle gate */ }
  };
  /**
   * New code on origin/main of mc's own checkout is an UPDATE this runner
   * writes itself (Martin, 2026-10-18): landing a pull request is enough, and
   * the handover that follows is the ordinary one (ruling 28). Only on a
   * checkout that is clean and fast-forwards — a handover there would start
   * the successor on the old code — and one line per origin/main sha.
   */
  function noticeNewCode() {
    const dir = mcCheckout({ exists: deps.exists });
    if (!dir || !marked?.commit || updateRequested()) return;
    const main = gitOut(dir, ['rev-parse', '--short', 'origin/main']);
    if (!main || sameCommit(main, marked.commit) || codeNoticed.has(main)) return;
    codeNoticed.add(main);
    const dirty = gitOut(dir, ['status', '--porcelain']);
    const ff = deps.git(dir, ['merge-base', '--is-ancestor', 'HEAD', 'origin/main']).ok;
    if (dirty || !ff) {
      say(`update: origin/main is ${main} and this runner is on ${marked.commit}, but ${dir} ${dirty ? 'has uncommitted changes' : 'has diverged from origin/main'} — not handing over; mc run --update once it is clean`);
      return;
    }
    deps.write(paths.update, `${stamp()}\n`);
    say(`update: origin/main is ${main} and this runner is on ${marked.commit} — UPDATE written by the runner; it hands over at its next look`);
  }
  // A lane file another live runner holds is not a leftover: it is the
  // runner a handover replaced, still in that session.
  //
  // runner.json only when it is this runner's, or names nobody alive: a runner
  // that was taken over leaves the file to the one that took over, which
  // until 2026-10-10 nothing could do while this one still ran.
  // Caller holds the Linux lifecycle gate. An exiting owner is not entitled
  // to forget older, still-draining owners, even when they have no lane file.
  const retireOwner = (expectedGeneration) => {
    const current = readRunner({ paths, read: deps.read, alive, identity: deps.identity });
    if (current?.pid !== pid || current.generation !== expectedGeneration) return;
    const retained = drainingOwners(current);
    if (retained.length) {
      let raw;
      try { raw = JSON.parse(deps.read(paths.runner)); } catch { return; }
      const { predecessor: _before, drainers: _drainers, ...rest } = raw;
      writeJson(paths.runner, { ...rest, drainers: retained });
    } else remove(paths.runner);
  };
  const clearRunner = () => {
    if (deps.platform === 'linux') {
      return deps.lifecycleLock(root, () => {
        if (!marked?.generation) return;
        retireOwner(marked.generation);
        for (const path of paths.currents()) {
          let held;
          try { held = JSON.parse(deps.read(path)); } catch { continue; }
          if (Number(held?.pid) === pid && held.generation === marked.generation
            && linuxIdentityStatus(held, deps.identity?.(pid), alive(pid)) === 'same') remove(path);
        }
      });
    }
    if (!replaced()) remove(paths.runner);
    for (const held of stepsHeld()) if (!held.other) remove(held.path);
  };

  return {
    paths, repos, say, wakeMerger, pass, nextWork, decisionOne, mainMendTicket, deployMendTicket, settleDeployMends, claims, chores, diskTick, disk, runHelperDay, runIntakeDrain, runDepsDaily, runTidyDaily, runNightly, runMove, runStanding, sessionCare, runDeployCheck, runTakeBackFallback, settleFullRuns, fireHandover, fullRunsMeasuring, askGithub, stopRequested, startCapacityTicker,
    updateRequested, holdUpdate, replaced, stillHeld, stepsHeld, laneHolder, pid, generation: () => marked?.generation, markRunner, dropPredecessor, clearRunner, retireOwner,
  };
}

/**
 * The loop: `mc run lanes` lane loops, each taking the next work of any kind
 * on any repository (`nextWork`) until a STOP file appears or an UPDATE hands
 * over — or, under `--once`, one session and out.
 */
export async function runLoop({
  once = false, merge = true, idleSleepMs = 600_000,
  // The flags this run was started with, as typed, kept in runner.json so a
  // take-over can start its replacement with the same ones.
  args = [],
  // The machine's sleep, held for the length of the run. On by default,
  // because a runner that stops because the laptop dozed is the failure this
  // exists for and nobody would think to ask for the flag beforehand.
  awake = true,
  deps = realDeps(),
} = {}) {
  // The total is read live; this reading is only for the start line. It is
  // read by `reconcile` on every poll slice, which starts the lanes that are
  // missing, by each lane at the top of a pass, which ends a lane above it,
  // and by `takeSlot` each time a session is about to start.
  const laneSetting = laneTotal(deps) || DEFAULT_LANES;
  const runner = createRunner({ merge, deps });
  // runner.json read before it is written. `markRunner()` below is a
  // statement, not a claim anyone checked, so until now a second `mc run` in
  // the same work root simply overwrote the first and became invisible to
  // every reader of mc's state — measured 2026-09-02, when two runners handed
  // the same work to two sessions in one worktree 100 seconds apart. `mc run
  // start` has always refused on exactly this; the same `readRunner` answers
  // here, so the two cannot disagree about who is running.
  //
  // `--once` is refused too. It is a person watching one session rather than
  // an unattended loop, but the collision is the same one: one session, one
  // worktree, one `git add -A`, and a second session that can only stand
  // down. There is nothing about being watched that makes that safe.
  const isAlive = deps.alive || pidAlive;
  let held = readRunner({ paths: runner.paths, read: deps.read, alive: isAlive });
  // runner.json already naming this process is the start that spawned it
  // (run-control.js `spawnRunner`, or `handOver`), which writes the file the
  // moment the pid exists so nobody sees no runner in the second this one
  // takes to load. What it names as the predecessor is the runner this one is
  // taking over from.
  let replacing = null;
  if (deps.platform === 'linux') {
    const workRootPath = workRoot(deps.env);
    const reservation = deps.env?.MC_RUN_RESERVED_GENERATION;
    // Local git inspection is intentionally outside the lifecycle gate.
    const checkout = mcCheckout({ exists: deps.exists });
    const head = checkout ? deps.git(checkout, ['rev-parse', '--short', 'HEAD']) : null;
    const commit = head?.ok ? String(head.stdout ?? '').trimEnd() : null;
    let admission;
    try {
      admission = await deps.lifecycleLock(workRootPath, () => {
        const raw = deps.read(runner.paths.runner);
        if (deps.exists(runner.paths.runner) && raw == null) {
          runner.say('runner.json is unreadable — refusing Linux runner admission; inspect and repair runner/runner.json');
          return { ok: false };
        }
        let parsed = null;
        if (raw != null) {
          try { parsed = JSON.parse(raw); } catch {
            runner.say('runner.json is corrupt — refusing Linux runner admission; inspect and repair runner/runner.json');
            return { ok: false };
          }
          if (!parsed || !Number.isInteger(Number(parsed.pid)) || Number(parsed.pid) <= 0) {
            runner.say('runner.json is corrupt — refusing Linux runner admission; inspect and repair runner/runner.json');
            return { ok: false };
          }
        }
        const current = readRunner({ paths: runner.paths, read: deps.read, alive: isAlive, identity: deps.identity });
        if ([...(current?.drainers || []), current?.predecessor].some((owner) => owner?.alive && owner.identityStatus === 'unknown')) {
          runner.say('a draining runner has no verifiable Linux identity; refusing admission; inspect runner/runner.json');
          return { ok: false };
        }
        const ours = current?.pid === runner.pid;
        const reservedChild = ours && current.identityStatus === 'same' && typeof reservation === 'string' && current.generation === reservation;
        if (reservation && !reservedChild) {
          runner.say('runner spawn reservation no longer matches runner.json — refusing admission');
          return { ok: false };
        }
        const successorOf = Number(deps.env?.MC_RUN_SUCCESSOR_OF);
        const successor = current?.alive && Number.isInteger(successorOf) && successorOf === current.pid ? current : null;
        if (current?.alive && current.identityStatus === 'unknown') {
          runner.say(`runner pid ${current.pid} has no verifiable Linux process identity; refusing admission and takeover`);
          return { ok: false };
        }
        if (current?.alive && !ours && !successor) {
          runner.say(`a runner is already running — pid ${current.pid}${current.started ? `, started ${current.started}` : ''}`);
          return { ok: false };
        }
        if (!deps.identity?.(runner.pid)) {
          runner.say('cannot verify this Linux runner process identity; refusing admission');
          return { ok: false };
        }
        if (deps.exists(runner.paths.stop)) {
          if (reservedChild || successor) {
            runner.say(`STOP file present (${runner.paths.stop}) — this reserved start will not admit work`);
            if (ours && current.generation === reservation) runner.retireOwner(reservation);
            return { ok: false };
          }
          if (!current?.alive) {
            deps.remove(runner.paths.stop);
            runner.say('removed the STOP the last stop left');
          }
        }
        if (current && !current.alive && !ours) {
          runner.say(`cleared runner.json — the pid it named (${current.pid}) is gone`);
        }
        replacing = successor;
        const predecessor = successor ? {
          pid: successor.pid, started: successor.started || null,
          ...(successor.generation ? { generation: successor.generation } : {}),
          ...(successor.bootId ? { bootId: successor.bootId } : {}),
          ...(successor.starttime ? { starttime: successor.starttime } : {}),
        } : null;
        const inherited = [
          ...(current?.drainers || []).filter((owner) => owner.alive && owner.identityStatus !== 'unknown'),
          ...(current?.predecessor?.alive && current.predecessor.identityStatus !== 'unknown' ? [current.predecessor] : []),
          ...(successor ? [successor] : []),
        ];
        const unique = new Map(inherited.map((owner) => [`${owner.pid}:${owner.bootId && owner.starttime ? `${owner.bootId}:${owner.starttime}` : owner.generation || ''}`, owner]));
        runner.markRunner({ args, generation: reservation || randomUUID(), commit, ...(predecessor ? { predecessor } : {}), drainers: [...unique.values()].map(({ alive: _alive, identityStatus: _status, ...owner }) => owner) });
        return { ok: true };
      });
    } catch (error) {
      runner.say(`could not claim Linux runner lifecycle lock: ${error.message}`);
      return 2;
    }
    if (!admission.ok) return 2;
  } else {
    const ours = held?.pid === runner.pid;
    const named = ours && held.predecessor?.alive ? held.predecessor : null;
    if (ours) held = named ? { ...named, alive: true } : null;
  // The one live holder that is no refusal: the runner that has just handed
  // over to this one, which says so in the environment it spawned this
  // process with (`handOver`, `takeOver`). It keeps finishing the sessions it
  // holds; this one starts at once beside it (ruling 28).
    const successorOf = Number(deps.env?.MC_RUN_SUCCESSOR_OF);
    replacing = held?.alive && Number.isInteger(successorOf) && successorOf === held.pid ? held : null;
  // STOP at start. A successor finding one was stopped during its own
  // handover, and obeys it. Anybody else finds the one the last stop left,
  // and removes it — the way `mc run start` always has, so a foreground
  // `mc run` and a background one are the same switch. Read straight from the
  // disk: `stopRequested` is sticky, and a STOP read here must not outlive
  // its removal.
    if (deps.exists(runner.paths.stop)) {
      if (deps.env?.MC_RUN_RESERVED_GENERATION && ours) {
      runner.say(`STOP file present (${runner.paths.stop}) — this reserved start predates the stop and will not admit work`);
        const latest = readRunner({ paths: runner.paths, read: deps.read, alive: isAlive, identity: deps.identity });
        if (latest?.pid === runner.pid && latest.generation === deps.env.MC_RUN_RESERVED_GENERATION) deps.remove(runner.paths.runner);
      return 2;
    }
      if (Number.isInteger(successorOf) && successorOf > 0) {
      runner.say(`STOP file present (${runner.paths.stop}) — a stop came during the handover; this runner does not start`);
      if (ours) deps.remove(runner.paths.runner);
      return 2;
    }
      if (!held?.alive) {
      deps.remove(runner.paths.stop);
      runner.say('removed the STOP the last stop left');
    }
    }
    if (held?.alive && !replacing) {
    const stopping = deps.exists(runner.paths.stop);
    runner.say(`a runner is already ${stopping ? 'stopping' : 'running'} — pid ${held.pid}${held.started ? `, started ${held.started}` : ''}`);
    runner.say(stopping
      ? 'mc run start takes over from it at once · or wait for it to exit'
      : 'mc run stop ends it · mc run --update restarts it on the newest code');
    return 2;
    }
  // A file naming a pid that is gone is a killed runner's leftovers, not a
  // reason nothing can start: it is cleared and said, the way `mc run start`
  // clears it. `clearRunner()` takes the `current-<repo>.json` files with it,
  // which are the same runner's other leftovers and would otherwise draw a
  // session that has not been running for hours.
    if (held && !replacing && !ours) {
    runner.clearRunner();
    runner.say(`cleared runner.json — the pid it named (${held.pid}) is gone`);
    }
  }
  if (deps.platform === 'linux') runner.say(`runner start (mc run, merge=${merge ? 1 : 0} once=${once ? 1 : 0})`);
  if (replacing) runner.say(`update: taking over from pid ${replacing.pid} — it finishes the sessions it holds, this runner starts every lane it does not`);
  // Before the first round, so a run that is going to be unattended is already
  // holding the assertion by the time anybody walks away from it. `--once` is
  // a person watching one session and does not need it.
  //
  // Nothing releases this: `caffeinate -w <pid>` watches this process and
  // exits when it does, including when it is killed with a signal no handler
  // can see. A `finally` here would be a worse version of that, and would not
  // run in exactly the case that matters.
  if (awake && !once) {
    const held = (deps.keepAwake || keepAwake)({ pid: process.pid, onAC: (deps.onACPower || onACPower)() });
    runner.say(held.ok
      ? `staying awake (caffeinate ${held.flags.join(' ')} pid ${held.pid}) — ${held.note}`
      : `NOT staying awake (${held.reason}) — this machine may sleep mid-run: ${held.note}`);
  }
  if (deps.platform !== 'linux') runner.markRunner({ args, ...(replacing ? { predecessor: { pid: replacing.pid, started: replacing.started || null } } : {}) });
  let stopCapacityTicker = () => {};
  // A handover is the one exit that must not clear runner.json: the runner it
  // handed to has already written its own, and removing it on the way out
  // would leave the page saying nothing is running while something is.
  let handedOver = false;
  // When the handover happened, for the ten-minute line that follows it.
  let drainMark = null;
  // The sessions this runner holds: its own lane files, not its successor's.
  const ownInFlight = () => runner.stepsHeld().filter((held) => held.pid === runner.pid);
  // The full runs it measures: work it holds as it holds a session.
  const runs = () => runner.fullRunsMeasuring?.() || [];
  const holdingWords = () => {
    const parts = [];
    if (ownInFlight().length || !runs().length) parts.push(`${ownInFlight().length} session(s) in flight`);
    if (runs().length) parts.push(fullRunWords(runs()));
    return parts.join(' and ');
  };
  // `mc run --update`, once per runner however many lanes read it: the first
  // loop to see UPDATE starts the handover and every other one awaits the
  // same answer. From that moment the UPDATE is held (`holdUpdate`), so no
  // loop of this runner takes a session again even though `handOver` has removed
  // the file. A handover that could not start its successor (`handOver`'s
  // `{ ok: false }`) releases it: the UPDATE is taken away, it is said, and
  // the lanes go on with the code this runner holds.
  let handing = null;
  const update = () => handing || (handing = (async () => {
    runner.holdUpdate(true);
    // Taken over from outside: the handover is already done, by whoever
    // started the runner runner.json now names. Nothing to spawn.
    const by = runner.replaced();
    if (by) {
      stopCapacityTicker();
      runner.fireHandover?.();
      handedOver = true;
      drainMark = deps.now().getTime();
      runner.say(`taken over by pid ${by.pid} — finishing ${holdingWords()}, taking nothing new`);
      return true;
    }
    const handed = await (deps.handOver || handOver)({
      paths: runner.paths, deps, say: runner.say, predecessor: runner.pid, predecessorGeneration: runner.generation(), finishing: ownInFlight().length, runs: runs(),
    });
    if (handed.ok) { stopCapacityTicker(); runner.fireHandover?.(); handedOver = true; drainMark = deps.now().getTime(); return true; }
    runner.holdUpdate(false);
    deps.remove(runner.paths.update);
    handing = null;
    const commit = readRunner({ paths: runner.paths, read: deps.read, alive: () => true })?.commit;
    runner.say(`update: could not hand over — this runner keeps going on ${commit || 'the code it holds'}; mc run --update to try again`);
    return false;
  })());
  // The disk monitor (disk-pressure.js): every minute while this runner
  // runs, on its own timer, whatever the lanes and chores are in.
  const stopMonitor = !once && deps.every ? deps.every(DISK_POLL_MS, () => runner.diskTick()) : null;
  // The move's next step is taken on its own timer: a repair that lands starts
  // the next test without waiting out the chores' sleep.
  const stopMoves = !once && deps.every && deps.moveTick ? deps.every(MOVE_POLL_MS, () => { runner.runMove(); runner.runStanding(); }) : null;
  // A job queued by a session, which starts no merger itself, says so. A runner that has handed over leaves it to its successor.
  const stopNotice = !once && deps.onQueueNotice ? deps.onQueueNotice(workRoot(deps.env), () => { if (!handedOver && !runner.stopRequested()) runner.wakeMerger(); }) : null;
  const stopCare = !once && deps.every && deps.lowerBrowsers ? deps.every(SESSION_CARE_MS, () => runner.sessionCare()) : null;
  try {
    if (!once) {
      stopCapacityTicker = runner.startCapacityTicker();
      // The unattended run: `mc run lanes <n>` loops, each on its own clock,
      // each taking the next work of any kind on any repository (`pass`). The
      // chores a round used to do around its lanes run in their own loop
      // beside them. STOP and UPDATE are read between picks.
      //
      // The lanes take from one picture of everything that could start and
      // claim what they pick (`claims`), so two never hold one goal. Until 2026-11-02 there were `per_repo` loops on each repository,
      // capped by `--total`; a lane on a repository with nothing to do sat
      // idle while the other repository's work waited. Now a free lane takes
      // the next work wherever it is, and no repository takes every lane
      // while another waits (`pickWork`, lane-pick.js).
      runner.say(`lanes: ${laneSetting} in total, across every repository`);
      //
      // UPDATE hands over at once (ruling 28): the checkout is fast-forwarded,
      // the successor is started on the new code, and this runner takes no
      // new session — it finishes the passes it is in and exits, leaving
      // runner.json and the lane files to the successor. The successor starts
      // every lane whose file this runner does not hold, waits on the ones it
      // does (`laneHolder`). For a session's length two runners overlap, and runner.json
      // says so (`predecessor`).
      //
      // Three versions preceded this. On 2026-09-04, in the morning, a lane
      // that read UPDATE after an idle round left its loop and *sat*, so the
      // idle lanes took no work for the whole of a busy lane's session. Then idle
      // lanes were let to keep taking work until a quiet moment — and with
      // four lanes in steady work the quiet moment never came: an UPDATE the
      // runner wrote for itself at 09:30 was still pending two hours later,
      // running old code the whole time. Martin then chose the drain (A) over
      // an immediate handover with two runners (B): no lane started a session
      // and the handover came when nothing was in flight anywhere — which
      // left every idle lane idle for up to a session's length on every update.
      // Ruling 28 took B.
      //
      // After the handover this runner says every ten minutes what it still
      // holds — once for the runner, from whichever loop looks first, not
      // once per lane. The words are `drainWaiting`'s, the ones
      // `mc run --update` prints.
      // An idle lane's ten minutes, and the chore loop's, in slices of
      // `UPDATE_POLL_MS`: a STOP or an UPDATE ends the wait within thirty
      // seconds rather than at its end. Measured 2026-10-10: STOP at
      // 06:47:23, the chore loop read it at 06:50:43 — and a lane that has
      // just gone to sleep would have read it ten minutes late, with nothing
      // anywhere saying the order had been seen.
      //
      // Each slice also reconciles the lane set with the total, so every idle
      // lane and the idle chore loop look once per `UPDATE_POLL_MS` with no
      // loop of their own. `until` ends the wait early for a lane that a
      // lowered total has retired.
      const nap = async (ms, { until = () => false, mainRed = false } = {}) => {
        const tickets = () => `${runner.mainMendTicket()}|${runner.deployMendTicket()}`;
        const ticket = mainRed ? tickets() : null;
        // A desk act writes runner/WAKE (`wakeRunner`): a changed mark ends the idle wait at the next poll.
        const wakePath = join(dirname(runner.paths.update), 'WAKE');
        const wakeMark = () => { try { return deps.read(wakePath); } catch { return null; } };
        const woke = wakeMark();
        for (let left = ms; left > 0; left -= UPDATE_POLL_MS) {
          if (runner.stopRequested() || runner.updateRequested() || until() || (mainRed && tickets() !== ticket) || wakeMark() !== woke) return;
          reconcile();
          await deps.sleep(Math.min(left, UPDATE_POLL_MS));
        }
      };
      const lanesNow = () => laneTotal(deps) || DEFAULT_LANES;
      const drainPaths = { dir: dirname(runner.paths.update), update: runner.paths.update, runner: runner.paths.runner };
      const drainTick = () => {
        if (!handedOver) return;
        const state = drainState({ paths: drainPaths, read: deps.read, list: deps.list, now: deps.now(), alive: isAlive });
        const own = state.inFlight.filter((held) => held.pid === runner.pid);
        if (own.length === 0 && runs().length === 0) return;
        const now = deps.now().getTime();
        if (now - drainMark < DRAIN_TICK_MS) return;
        drainMark = now;
        runner.say(`update: pid ${runner.pid} still ${drainWaiting({ ...state, inFlight: own, runs: runs() })}`);
      };
      const cloudLanesNow = () => cloudSetting(deps).lanes;
      const lane = async (index, { cloud = false } = {}) => {
        // A lane at or above the total as `lanes.json` says it now. Read only
        // at the top of a pass, so a lane in a session finishes it, and a pass
        // already waiting for a slot still runs its session. Index 0 never
        // retires: the total is at least 1.
        const retired = () => (cloud ? index - CLOUD_LANE_BASE >= cloudLanesNow() : index >= lanesNow());
        // The last line this lane said about having taken nothing. An idle
        // lane looks every ten minutes and would otherwise write the same
        // sentence 144 times a day; it says it once and then goes quiet until
        // something changes.
        let quietLine = null;
        // What this lane ran a moment ago, which the next pick weighs (`pass`).
        let last = null;
        for (;;) {
          const tag = cloud ? `cloud lane ${index - CLOUD_LANE_BASE + 1}` : `lane ${index + 1}`;
          if (runner.updateRequested()) {
            if (await update()) return { update: true };
            continue;
          }
          // A lane above a lowered total leaves between passes. A successor's
          // lane waiting on its predecessor's session below is not in one, so
          // it leaves here too.
          if (retired()) {
            runner.say(`${tag}: ${cloud ? `cloud lanes is now ${cloudLanesNow()}` : `lanes is now ${lanesNow()}`} — this lane exits`);
            return { retired: true };
          }
          // A successor's lane whose number the runner it replaced still holds:
          // that runner is in a session there, and this lane starts when it ends.
          const holder = runner.laneHolder(index);
          if (holder) {
            const line = `${tag}: waiting for pid ${holder.pid} to finish ${holder.name || 'its session'}`;
            if (line !== quietLine) { runner.say(line); quietLine = line; }
            await deps.sleep(UPDATE_POLL_MS);
            if (runner.stopRequested()) { runner.say(`${tag}: STOP — this lane exits; ${runner.stillHeld()}`); return { stop: true }; }
            continue;
          }
          let r;
          // A lock somebody else kept is asked for again. Thrown on, it ended this loop, which cleared the files of the
          // sessions the other lanes were in, and the next runner started the same goals again (2026-12-27).
          try { r = await runner.pass({ lane: index, tag, last, cloud }); } catch (error) {
            if (error?.code !== LOCK_HELD) throw error;
            r = { ran: 0, waited: 'skipped:lock-held' };
          }
          // A lane that leaves says so: eleven silent exits are what made a
          // one-lane runner look like a busy one (2026-10-07). `pass` has
          // already said it when a session ran first.
          if (r.stop) { if (!r.ran) runner.say(`${tag}: STOP — taking nothing, this lane exits; ${runner.stillHeld()}`); return { stop: true }; }
          // A session ran: the goals it was picked from have moved on, so the
          // next pick is made at once rather than after a sleep nobody is
          // waiting for.
          if (r.ran) { quietLine = null; last = { name: r.name }; continue; }
          // A shared admission lease covers allocation and spawn, not the
          // session. Retry contention promptly; genuine refusals stay idle.
          last = null;
          const line = r.waited
            ? `${tag}: waiting — ${r.waited === 'skipped' ? 'nothing could be started this pass' : r.waited.slice('skipped:'.length)}`
            : `${tag}: nothing to run — sleeping`;
          if (line !== quietLine) { runner.say(line); quietLine = line; }
          if (runner.updateRequested()) continue;
          await nap(['skipped:disk-busy', 'skipped:lock-held'].includes(r.waited) ? ADMISSION_RETRY_MS : idleSleepMs, { until: retired, mainRed: true });
          if (runner.stopRequested()) { runner.say(`${tag}: STOP — this lane exits; ${runner.stillHeld()}`); return { stop: true }; }
        }
      };
      // The chore loop is the one that is never in a session, so after a
      // handover it is the ticker while the lanes sit in their sessions.
      const choreLoop = async () => {
        for (;;) {
          if (runner.stopRequested()) { await runner.settleFullRuns?.(); runner.say('chores: STOP — exiting'); return { stop: true }; }
          if (runner.updateRequested()) {
            if (!(await update())) continue;
            // A full run this runner measures is finished like a session; one
            // that only waits for another is dropped. STOP ends them all.
            runner.fireHandover?.();
            while ((ownInFlight().length > 0 || runs().length > 0) && !runner.stopRequested()) {
              drainTick();
              await deps.sleep(UPDATE_POLL_MS);
            }
            if (runner.stopRequested()) { await runner.settleFullRuns?.(); runner.say('chores: STOP — exiting'); return { stop: true }; }
            return {};
          }
          await runner.chores();
          reconcile();
          await nap(idleSleepMs);
        }
      };
      // The live lane set, keyed by index: `reconcile` starts each lane below
      // the total that is not running, and a lane above it leaves
      // the set when it retires, so a later raise starts it again. After the
      // first call nothing starts once STOP or UPDATE is read or the runner
      // has handed over. The first call starts every lane whatever it finds,
      // as the fixed set did: each lane answers a STOP or an UPDATE present
      // at start itself, and a lane started later would be one the loop
      // below has already stopped waiting for.
      const live = new Map();
      let starting = true;
      function reconcile() {
        if (!starting && (runner.stopRequested() || runner.updateRequested() || handedOver)) return;
        const n = lanesNow();
        for (let index = 0; index < n; index += 1) {
          const key = `lane#${index}`;
          if (live.has(key)) continue;
          live.set(key, lane(index).then((result) => ({ key, result })));
          if (!starting) runner.say(`lanes: ${n} in total now — lane ${index + 1} started`);
        }
        for (let index = 0; index < cloudLanesNow(); index += 1) {
          const key = `cloud#${index}`;
          if (live.has(key)) continue;
          live.set(key, lane(CLOUD_LANE_BASE + index, { cloud: true }).then((result) => ({ key, result })));
          if (!starting) runner.say(`cloud lanes: ${cloudLanesNow()} now — cloud lane ${index + 1} started`);
        }
      }
      // Until STOP, or until a handover that took and the sessions this runner
      // held have all ended.
      const chores = choreLoop();
      reconcile();
      starting = false;
      const results = [];
      while (live.size) {
        const { key, result } = await Promise.race(live.values());
        live.delete(key);
        results.push(result);
      }
      results.push(await chores);
      if (results.some((r) => r.stop)) { runner.say(`runner exit on STOP — pid ${runner.pid} has ended; mc run start starts the next`); return 0; }
      runner.say(`every session pid ${runner.pid} held has ended — exiting`);
      return 0;
    }
    // `--once`: one pick over every repository, and out. One lane, no chores
    // — a person watching one session, which is what the flag is for. A goal
    // that does not start is passed over and the next tried, as a lane does.
    const r = await runner.pass({ tag: 'once' });
    if (r.stop) { runner.say(`runner exit on STOP — pid ${runner.pid} has ended; mc run start starts the next`); return 0; }
    runner.say(r.ran ? 'once: exiting' : 'once: nothing to run');
    return 0;
  } finally {
    stopCapacityTicker();
    stopMonitor?.();
    stopNotice?.();
    stopMoves?.();
    stopCare?.();
    if (!handedOver) await runner.clearRunner();
  }
}
