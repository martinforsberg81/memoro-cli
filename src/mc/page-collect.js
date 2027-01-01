import { suggestionReading } from './helper-suggestions.js';
/**
 * The page — the sections `mc` prints, gathered from files the runner, the
 * helper and the sessions already write. No model, nothing started; the only
 * writes are the two read-through caches in page-cache.js.
 *
 * One key per section, and this is all of them — the header named a
 * `DECISIONS` section for a while that `collectPage` never returned:
 *
 * runner     — one lane per repository whether or not it has a step, the
 *              runner process behind them, a pending STOP, the lane files
 *              whose process is gone, what is in production, and the day.
 * sessions   — the two desks, and everything else somebody has open,
 *              oldest first.
 * merges     — the gate rounds running now, one per lane (`runningMerges`), and the two
 *              queues behind it: what `mc merge` left for the runner's lane,
 *              and what the runner refuses to land at all.
 * intake     — the helper's newest digest per repository, what is new in it,
 *              the `!` lines split into message, fingerprint and count, and
 *              the proposals waiting in the areas.
 * checks     — per repository, the nightly's last full test and the last
 *              daily `mc deps` reading: when, of which commit, and what each
 *              found. Two file reads each; nothing is run.
 * programmes — one heading per programme, and
 *              under it one numbered row per goal (`goalsOf`): its status, its
 *              sessions, its criteria and its last entry. The number is the
 *              one the menu shows the goal by. What no kind explains is
 *              `strays`: directories and ownerless sessions.
 * language   — the language side, from files `mc language` leaves: each
 *              cached reading's numbers, the newest run, and the gap a stopped
 *              run left open (`languageState`, language-runs.js).
 * dev        — the dev servers and who holds each, and who waits for one
 *              (`readPool`, `devSection`, dev-pool.js). File reads only.
 * docker     — the runtime, its leases, images and idle stop, from state.json.
 *
 * Plus `caches` (what the two read-through caches did) and `notes` (whatever
 * could not be read).
 *
 * The builders are pure: each takes read data and returns the section, so the
 * tests feed them fixtures and never touch git, gh or tmux. `collectPage` is
 * the only part that touches the machine, and `renderPage` (page-render.js)
 * is the only part that knows how it looks.
 *
 * The readers are shared: `nowBlock` and `pidAlive`
 * come from status-collect.js, the runs.tsv parser from brief-collect.js, the
 * digest's shape from helper-collect.js.
 */
import { execFile, spawnSync } from 'node:child_process';
import { closeSync, existsSync, fstatSync, openSync, readFileSync, readSync, readdirSync } from 'node:fs';
import { run as runGitSync, runAsync as runGitAsync } from './git.js';
import { join } from 'node:path';

import {
  DAY_MS, defaultRepos, proposalSystem, runsSince, summariseRuns,
} from './brief-collect.js';
import { SESSION_KINDS, sessionKind } from './session-kind.js';
import { attemptInFlight } from './deploy-check.js';
import { evaluationFor } from './deploy-evaluation.js';
import { deployAlive, lastAttempt, lastDeploy, runningDeploy } from './deploys.js';
import { readDeployProgress } from './deploy-progress.js';
import { criteriaCount } from './criteria.js';
import { openActs, readRecord } from './programme-record.js';
import { partName, partSections, partsUncut } from './programme-turn.js';
import { archiveDue, archiveReference, failuresSinceItem, liveGoals, readArchiveState } from './archive-turn.js';
import { itemDirectory, listDeskItems } from './desk-items.js';
import { briefLineOf } from './page-desk.js';
import { horizonsDir, readHorizons } from './desk-horizons.js';
import { readProgrammePriority } from './programme-priority.js';
import { FINISHED, SEQUENTIAL, goalName, listDirsOf, outsideFinished, goalSession, mergeAnswered, phaseOpen, phaseOrder, phaseStanding, programsGoals, readHold, readTextOrNull, sessions as goalSessions, stageEntryIndex, waitsOnPerson } from './goals.js';
import { statePath } from './docker.js';
import { devSection, readPool } from './dev-pool.js';
import { GITHUB_STATE, githubFailures, mayAsk } from './github-backoff.js';
import { deployMendLine, deployMendReading } from './deploy-repair.js';
import { mainMendReading } from './main-repair.js';
import { DEFAULT_LANES, readLaneCount } from './lane-count.js';
import { readCloudConfig } from './cloud-config.js';
import { languageState } from './language-runs.js';
import { HELPER_REPOS, digestDirs, findDigest, intakeDir } from './helper-collect.js';
import { listAllProposals } from './area-proposals.js';
import {
  areasReading, depsReading, errorsReading, intakeReading, lessonsReading, maintenanceSection, proposalsReading, readAreaPages, readIntakeFiles,
  readLessons, readProposals, straysReading, testsReading,
} from './page-maintenance.js';
import { maintenanceItems } from './page-overview.js';
import {
  inLine, mergesPath, queueEntries, queueOrder, redEntries,
} from './merge-queue.js';
import { readMerger } from './merger.js';
import { runningMerges } from './merges-collect.js';
import { BUILD_LANE, runningRound } from './gate-lock.js';
import { gateLaneOf } from './repo-gate-table.js';
import { readLease } from './repo-lease.js';
import { readRounds, settleInterruptedRounds } from './repo-round-log.js';
import { preparationState, readPreparation, STAGE_WORDS } from './deploy-prepare.js';
import { readStanding, standingActive } from './deploy-standing.js';
import { outcomeLine } from './rehearsal.js';
import { duration } from './page-grid.js';
import { readLiveVersion } from './live-version.js';
import { loadSaved } from './deps.js';
import { nightlyReading } from './nightly-history.js';
import { moveEnded, readMoves } from './move-record.js';
import { liveClaims } from './full-run-claim.js';
import { watcherState } from './repo-watch.js';
import { billingStatus, providerUse } from './billing-route.js';
import { readCapacity } from './model-capacity.js';
import { readModels } from './model-config.js';
import { readBillingApi, readBillingState } from './billing.js';
import { controlPaths, drainState, mcCheckout } from './run-control.js';
import {
  PRS_STALE_SECONDS, ageWords, loadPrs, mergePrs, savePrs,
} from './page-cache.js';
import { RUNNER_DISK, RUNNER_MEMORY, mcHome, programsHome, runnerScratchDir, workRoot } from './paths.js';
import { diskSummary } from './disk-pressure.js';
import { liveCleanup } from './cleanup.js';
import { claudeSettingsPath, hookDrift, hookRegistration, hookTargets, hookTargetsDrift, readClaudeSettings } from './hooks.js';
import { listStrays } from './work-area.js';
import { DESKS, ownerOf } from './session-owner.js';
import { gitDirOf } from './repos.js';
import { OPENAI_PRICES_DATED, PRICES_DATED, rowCost } from './prices.js';
import { landedSection, readRunRows } from './landed.js';
import { readDeskCost } from './desk-cost.js';
import { readPageDesk } from './page-desk.js';
import { readGoalDeskItem } from './desk-items.js';
import { agyBrainDir } from './agy-brain.js';
import { claudeHome, codexHome } from './conversations.js';
import { PR_LIST_ARGS, parseWorktrees, prOwner } from './open-prs.js';
import { sameCommit } from './same-commit.js';
import {
  REPO_NAMES, RUNNER_MODEL, nowBlock, pidAlive, readCurrents,
} from './status-collect.js';

/** How many of each list the page names rather than counts. */
export const DECISIONS_NAMED = 3;

/* ---------------------------------------------------------------- RUNNER */

/**
 * The machine: the runner's headless sessions, one per lane (`nowBlock`), a
 * pending STOP, the lane files whose process is gone, and one line of the day
 * behind it.
 *
 * A session is one of three kinds (session-kind.js): `plan`, `build` and
 * `review`. Each carries its `kind` and `variant`, and what it works on:
 * `goal` (`mc/<goal>`). The list is `sessions`, and the day counts outcomes per kind in
 * `day.by_kind`; the page draws from these and nothing else.
 *
 * This was NOW, and NOW held two different kinds of thing at once — the
 * runner's steps and the sessions a person had open, drawn as one list of
 * dots. They answer different questions and are stopped by different things,
 * so they are two sections now: this one is what `mc run` is doing, and
 * `sessionsSection` is who is sitting where.
 *
 * `nowBlock`'s `runner` — the process, not the section — is carried as
 * `process`, because `runner.runner.alive` is a sentence nobody should have to
 * read. The rename is at this boundary only: `nowBlock` is shared with
 * `mc status` and keeps the shape it had.
 */
/**
 * Past this, a deploy that says `running` is a deploy that did not come back.
 *
 * Nothing sweeps `deploys.tsv` and nothing should: the row is what happened,
 * and a deploy whose terminal was closed half-way through wrangler is truly
 * `running` for ever. An hour is well past the longest deploy there is, so past
 * it the row is a question rather than a status.
 */
export const DEPLOY_LATE_S = 60 * 60;

const shortSha = (sha) => (sha ? String(sha).slice(0, 7) : null);

/**
 * What is in production, from the two readings that know: the last `deployed`
 * row of `deploys.tsv` and the `/api/version` the helper last cached.
 *
 * They are drawn together because the interesting case is when they differ.
 * The row says what mc shipped; the version says what is answering requests. A
 * deploy somebody made another way, a deploy that did not take, a wrangler that
 * rolled back — every one of them shows up here as two shas that are not the
 * same, and nothing else on the page would say so.
 *
 * Nothing is fetched: the version is the helper's cached reading or a deploy's
 * recorded live verification when that deploy began after the cache reading.
 * A cache read during the deploy cannot be ordered against its verification
 * from end time alone, so it is preserved. Null when neither source has anything —
 * a machine that has never deployed and never collected has nothing to say
 * about production, and a line saying "unknown" is worse than no line.
 */
/**
 * The deploy's preparation as the page shows it: the commit, the stage in
 * words, and whether it runs, is done (waiting for `mc deploy` to ship it), failed
 * or was interrupted. Null when there is none, or when it is done and old news
 * is not worth a line — a finished one stays, because `mc deploy` goes straight
 * to the deployer.
 */
/** The last non-empty line of a log, its `mc:` lead cut, and when the log was last written. */
export function lastLogLine(path) {
  if (!path) return null;
  let fd = null;
  try {
    fd = openSync(path, 'r');
    const { size, mtimeMs } = fstatSync(fd);
    const length = Math.min(size, 4096);
    const buffer = Buffer.alloc(length);
    readSync(fd, buffer, 0, length, size - length);
    const lines = buffer.toString('utf8').split('\n').map((line) => line.replace(/^mc:\s+/u, '').trim()).filter(Boolean);
    const text = lines.at(-1);
    return text ? { text: text.length > 160 ? `${text.slice(0, 159)}…` : text, at: mtimeMs } : null;
  } catch {
    return null;
  } finally {
    if (fd !== null) { try { closeSync(fd); } catch { /* gone */ } }
  }
}

export function preparationOf(record, { alive = pidAlive, now = new Date() } = {}) {
  const state = preparationState(record, { alive, now: now.getTime() });
  if (!state) return null;
  const since = Date.parse(record.started);
  // What a measuring preparation said last — its progress line (files done of
  // files, reds so far, elapsed) or its once-a-minute "still preparing" — and
  // when the log last moved.
  const last = state === 'running' ? lastLogLine(record.log) : null;
  return {
    progress: last ? last.text : null,
    progress_age_seconds: last ? Math.max(0, Math.round((now.getTime() - last.at) / 1000)) : null,
    sha: record.sha,
    short: shortSha(record.sha),
    state,
    holds: record.holds || null,
    stage: record.stage || 'starting',
    stage_words: STAGE_WORDS[record.stage] || record.stage || 'starting',
    pid: Number(record.pid) || null,
    age_seconds: Number.isNaN(since) ? null : Math.max(0, Math.round((now.getTime() - since) / 1000)),
    error: record.error || null,
    // Why a person stopped it (`mc deploy --stop-preparation`), for a stopped one.
    reason: state === 'stopped' ? record.reason || null : null,
    // The directory holding each suite's whole output (an old record has none).
    output_dir: record.output_dir || null,
    ...rehearsalWords(record, state),
  };
}

/** The rehearsal on the page's deploy line, in the words the terminal says. */
function rehearsalWords(record, state) {
  const result = record.result?.rehearsal;
  if (result) {
    return {
      rehearsal: outcomeLine(result, { ships: !record.rehearse_only }).replace(/^mc: /u, ''),
      rehearsal_state: result.state,
    };
  }
  if (state === 'running' && record.stage === 'rehearsal') {
    return { rehearsal: `rehearsing ${shortSha(record.sha)} on staging — production is not touched until it is green` };
  }
  return {};
}

/**
 * The typed deploy that stands on a move, or how it ended without shipping, in
 * the line the terminal says. An ended one is shown until a later attempt.
 */
function standingOf(deploy, attempt) {
  if (!deploy?.lines?.length || deploy.state === 'shipped') return null;
  if (!standingActive(deploy) && Date.parse(attempt?.started) > Date.parse(deploy.ended_at)) return null;
  const line = deploy.lines.at(-1);
  const link = deploy.state === 'release' && /https:\/\/github\.com\/\S+/.exec(line)?.[0];
  return { state: deploy.state, line, ...(link ? { link } : {}) };
}

/** A standing record that cannot be read leaves the page its other lines. */
function readStandingDeploy(root) {
  try {
    return readStanding({ root }).deploy;
  } catch {
    return null;
  }
}

export function productionSection({
  deploy = null, attempt = null, live = null, progress = null, now = new Date(), alive = pidAlive,
  // The deploy's preparation record (`deploy-prepare.json`) and the gate
  // rounds settled as interrupted, newest first (`settleInterruptedRounds`).
  preparation = null, interrupted = [],
  // The standing deploy's record (`deploy-standing.json`).
  standing = null,
  // The check after the deploy that is running now (`attemptInFlight`): its
  // row's key, when its process is alive. The row's own cells say the rest.
  checking = null, evaluation = '',
} = {}) {
  // Keep the first attempt even when it failed or was refused before any
  // successful deployment or production reading.
  if (!deploy?.sha && !live && !attempt && !preparation && !standing && !interrupted.length) return null;
  const at = now.getTime();
  const age = (iso) => {
    const t = Date.parse(iso);
    return Number.isNaN(t) ? null : Math.max(0, Math.round((at - t) / 1000));
  };
  const when = deploy ? (deploy.ended || deploy.started || null) : null;
  let observed = live;
  const endedAt = Date.parse(deploy?.ended);
  const startedAt = Date.parse(deploy?.started);
  const cachedAt = Date.parse(live?.fetched);
  if (deploy?.outcome === 'deployed' && deploy.live_commit && Number.isFinite(endedAt)
    && (!live || (Number.isFinite(cachedAt) && Number.isFinite(startedAt) && cachedAt < startedAt))) {
    observed = {
      commit: deploy.live_commit, short: shortSha(deploy.live_commit),
      build: deploy.live_build || null, build_time: null,
      fetched: deploy.ended, age_seconds: age(deploy.ended), source: 'deploy',
    };
  }

  // The last attempt matters only when it is not the deploy row itself: a
  // deploy in flight, or one that failed after the last good one.
  const same = deploy && attempt && attempt.started === deploy.started && attempt.sha === deploy.sha;
  const since = same ? null : attempt;
  const attemptState = (row) => ({
    sha: row.sha || null,
    short: shortSha(row.sha),
    holder: row.holder || null,
    pid: Number(row.pid) || null,
    at: row.ended || row.started || null,
    age_seconds: age(row.ended || row.started),
    stopped_at: row.stopped_at || null,
    // What the refusal said (the verdict lines of each red) and where the whole output is; an old row has neither.
    note: row.note || null,
    output_path: row.output_path || null,
  });
  const running = since?.outcome === 'running' ? attemptState(since) : null;
  // From the record: a row with a pid is late exactly when that process is
  // gone (`deployAlive`), however long it has run; a row from before the pid
  // column has only its age to go on.
  if (running) {
    running.late = since.pid
      ? !deployAlive(since, { alive })
      : running.age_seconds != null && running.age_seconds >= DEPLOY_LATE_S;
  }

  return {
    sha: deploy?.sha || null,
    short: shortSha(deploy?.sha),
    build: deploy?.build || null,
    // The verdict of the check after this deploy (D8): empty cells are "not checked".
    check: deploy?.check || '',
    check_at: deploy?.check_at || null,
    check_why: deploy?.check_why || '',
    checking: Boolean(deploy?.sha && !deploy.check && checking?.started === deploy.started),
    evaluation,
    holder: deploy?.holder || null,
    at: when,
    age_seconds: when ? age(when) : null,
    live: observed,
    // Yellow on the page: what mc last shipped is not what production answers,
    // and no machine here can tell which of the two is the one to believe. On
    // the shorter of the two, which is `/api/version`'s seven characters
    // against `deploys.tsv`'s forty — compared whole, every deploy mc ever made
    // was a mismatch.
    differs: Boolean(observed?.commit && deploy?.sha && !sameCommit(observed.commit, deploy.sha)),
    running,
    progress,
    preparation: preparationOf(preparation, { alive, now }),
    standing: standingOf(standing, attempt),
    interrupted: interrupted.slice(0, 3).map((round) => ({
      repo: round.repo, mode: round.mode, pid: round.pid, age_seconds: age(round.started), reason: round.reason,
    })),
    failed: since?.outcome === 'failed' ? attemptState(since) : null,
    attempt: attempt ? { ...attemptState(attempt), outcome: attempt.outcome } : null,
  };
}

export function runnerSection({
  runner = null, currents = [], stop = false, rows = [],
  // What STOP says: the time it was written, for the stop line's `since`.
  stopText = null,
  deploy = null, attempt = null, live = null, progress = null, repos = REPO_NAMES,
  preparation = null, interrupted = [], checking = null, standing = null, evaluation = '',
  // What `mc run lanes` set: how many sessions run at once, across every
  // repository. The rows are one per lane, so the page needs the number.
  lanes: setting = { lanes: DEFAULT_LANES },
  // What `mc cloud` set: how many run in the cloud beside them, and which kinds.
  cloud = { lanes: 0, kinds: [] },
  // `~/mc/runner/github.json` as the round left it: the repositories whose
  // last `gh pr list` failed, why, and since when (github-backoff.js).
  github = null,
  // `~/mc/runner/disk.json`: a historical refusal, never current disk state.
  disk = null,
  // `~/mc/runner/memory.json`: the same, while too little memory is free.
  memory = null,
  // The disk policy as `diskSummary` read it (disk-pressure.js): the current
  // measurement and explicitly named diagnostic history. No walk.
  pressure = null,
  now = new Date(), alive = pidAlive,
} = {}) {
  const { runner: process, steps: sessions, ...base } = nowBlock({ runner, currents, stop, rows, disk: null, memory, now, alive });
  const tokens = rows.reduce((acc, r) => ({
    input: acc.input + (Number(r.input) || 0),
    output: acc.output + (Number(r.output) || 0),
    cacheRead: acc.cacheRead + (Number(r.cache_read) || 0),
    cacheWrite: acc.cacheWrite + (Number(r.cache_write) || 0),
  }), { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
  for (const session of sessions) {
    // Every session has an owner, and a lane's is a programme: the one its
    // lane file names, else its goal's (`<programme>/<goal>`) (goal mc/no-work).
    session.owner = { kind: 'programme', name: session.programme || session.goal?.split('/')[0] || null };
    // The grid's fields (page-grid.js), under the names every section uses:
    // a goal's session is named `mc/<goal>` as its goal row is, a lane with a
    // session in it is `running`, and its progress is its clock.
    if (session.goal) session.name = session.goal;
    session.state = 'running';
    session.progress = session.elapsed_seconds == null ? null : duration(session.elapsed_seconds);
    session.prs = session.prs || [];
  }
  const stopAt = Date.parse(String(stopText ?? '').trim());
  return {
    ...base,
    // Keep the runner's old refusal available to JSON consumers as history,
    // but never expose its line/free_bytes as a current reading.
    disk: disk?.line ? { last_refusal: disk } : null,
    pressure,
    sessions,
    stop_requested: stop && !Number.isNaN(stopAt)
      ? { at: new Date(stopAt).toISOString(), age_seconds: Math.max(0, Math.round((now.getTime() - stopAt) / 1000)) }
      : null,
    lanes: lanesOfRunner(sessions.filter((session) => !session.cloud), setting),
    setting: { lanes: setting.lanes ?? DEFAULT_LANES, ...(cloud.lanes ? { cloud: { lanes: cloud.lanes, kinds: cloud.kinds } } : {}) },
    process,
    // One entry per repository the round could not ask GitHub about, while
    // that lasts: the round's `prsFailed`, carried between rounds.
    github: githubFailures(github, { now }),
    // What is in production, under the day it took to get there.
    production: productionSection({ deploy, attempt, live, progress, now, alive, preparation, interrupted, checking, standing, evaluation }),
    day: {
      ...summariseRuns(rows),
      by_kind: dayByKind(rows),
      tokens,
      // Each row at its own model's price; rows from before the model column at the runner's.
      cost: rows.reduce((sum, row) => sum + (rowCost(row, RUNNER_MODEL) ?? 0), 0),
      unpriced: rows.filter((row) => Number(row.output) > 0 && rowCost(row, RUNNER_MODEL) == null).length,
      model: 'per model',
      prices_dated: PRICES_DATED,
      openai_prices_dated: OPENAI_PRICES_DATED,
    },
  };
}

/**
 * Where a session left its work, in the order the day line names them. A
 * runs.tsv note is the session's own exit word — `success`, `timeout`,
 * `no-json`, `failed` — and after it where the step stands (run.js): `merged`,
 * `queued` for the merge queue, `built` on its branch, `open`, `red` back
 * from the merger, `blocked`, `failed`.
 */
export const DAY_OUTCOMES = Object.freeze(['merged', 'queued', 'built', 'open', 'red', 'blocked', 'failed', 'timeout']);

/**
 * One row's outcome: the last of its note's words that says where the work
 * stands; failing that, what the exit word says — `timeout` for a timeout or
 * a stall (the runner's only kill since ruling 18), `failed` for an exit that
 * is not a success, and `other` for a success that moved nothing on (a
 * goal's session, whose work is in its log, or a hand-over between billings).
 */
export function outcomeOf(row) {
  const words = String(row?.note ?? '').split(',').map((word) => word.trim());
  const where = words.slice(1).reverse().find((word) => DAY_OUTCOMES.includes(word));
  if (where) return where;
  if (words[0] === 'timeout' || words[0].startsWith('stalled')) return 'timeout';
  if (String(row?.exit ?? '0') !== '0' || words[0] !== 'success') return 'failed';
  return 'other';
}

/**
 * The day's outcomes per session kind: `{ plan, build, review }`, each with
 * `sessions` and a count per outcome (`DAY_OUTCOMES`, and `other`), so each
 * kind's outcomes add up to its sessions. A row under an old word (`step`,
 * `goal`) counts as the build it was. What is not a session of these kinds — a
 * merge round, a mend row from before 2026-11-02, the helper's turns — is `other` beside them, a count
 * and nothing more: the line before counted every row as a step, merge rounds
 * and helper turns with them.
 */
export function dayByKind(rows = []) {
  const blank = () => ({ sessions: 0, ...Object.fromEntries([...DAY_OUTCOMES, 'other'].map((word) => [word, 0])) });
  const out = { ...Object.fromEntries(SESSION_KINDS.map((kind) => [kind, blank()])), other: 0 };
  for (const row of rows) {
    const named = sessionKind(row.kind);
    if (!named) { out.other += 1; continue; }
    out[named.kind].sessions += 1;
    out[named.kind][outcomeOf(row)] += 1;
  }
  return out;
}

/**
 * The lanes, numbered through, whether or not each has a session.
 *
 * A lane is what `mc run` drives and it exists between steps as much as during
 * one, so the rows are there step or no step: a lane between steps and a lane
 * that had died used to look exactly alike, which is nothing.
 *
 * They were one row per repository lane — `memoro #2`, `memoro-cli #4` — which
 * at four lanes on each of two repositories was eight rows under a cap of five:
 * three of them could never hold a step at the same time as the rest. The rows
 * are the slots the runner can actually fill now — the total `mc run lanes`
 * set, across every repository and every kind — and a row is `lane 3` until
 * a session is in it, when the session is what the row says.
 *
 * The sessions fill from the top, oldest first, so a row only moves when one
 * above it ends. A session past the count — a runner started under a higher
 * setting than the file holds now — still gets its row: the lane file is the
 * runner saying it is there, and the page believes it over the setting.
 *
 * The lane's `session` is the same object `sessions` carries, not a copy —
 * the two cannot disagree about a lane, because there is one of it.
 */
function lanesOfRunner(sessions = [], setting = {}) {
  const slots = Number.isInteger(setting?.lanes) && setting.lanes > 0 ? setting.lanes : DEFAULT_LANES;
  const running = [...sessions].sort((a, b) => String(a.started || '').localeCompare(String(b.started || ''))
    || String(a.name).localeCompare(String(b.name)));
  return Array.from({ length: Math.max(slots, running.length) }, (_, index) => {
    const session = running[index] || null;
    return {
      number: index + 1, repo: session?.repo ?? null, lane: session?.lane ?? null, state: session ? 'running' : 'idle', session,
    };
  });
}

/* ------------------------------------------------------------- FOREGROUND */

/** The two singleton desks (session-owner.js), re-exported for the page's readers. */
export { DESKS, ownerOf };

/**
 * Who is sitting where — everything running that the runner did not start.
 *
 * Every session has an owner, and there are two kinds (goal mc/no-work): a
 * programme — a session in one of its rooms —
 * or a desk. The two desks are singletons and get a fixed row each, drawn open
 * or not: there is one helper and one brief, and *"is the helper running?"* is
 * a question an empty row answers as well as a full one. A programme's
 * sessions are drawn on its heading in PROGRAMMES.
 *
 * The register is `~/mc/runner/foreground/<pid>.json`, written by the verbs
 * that hold a terminal through `foreground.js`. An entry whose pid is not
 * alive is dropped rather than believed: a session killed with its terminal
 * never gets to remove its own file.
 *
 * What has no owner is a stray, not a session: a register entry no verb
 * explains (a `mc plan` session still open, a retired verb's), and a tmux
 * session `mc-<name>` mc did not start for anyone. They are `strays`, drawn
 * beside the directories under `~/mc` that no kind explains.
 *
 * **Every session carries its age**, which the page used to throw away. The
 * register has written `started` since it existed and nothing read it, so on
 * 2026-09-02 a `mc plan` opened three days earlier was drawn exactly like one
 * opened twenty minutes ago. The age is the whole difference between somebody
 * working here and somebody having left this open.
 */
export function sessionsSection({
  foreground = [], live = [], now = new Date(), alive = pidAlive,
} = {}) {
  const at = now.getTime();
  const age = (iso) => {
    const t = Date.parse(iso);
    return Number.isNaN(t) ? null : Math.max(0, Math.round((at - t) / 1000));
  };
  const open = foreground
    .filter((item) => alive(item.pid))
    .map((item) => ({ ...item, age_seconds: age(item.started), owner: ownerOf(item) }));

  const deskSessions = Object.fromEntries(DESKS.map((verb) => [verb,
    open.filter((item) => item.owner?.kind === 'desk' && item.owner.name === verb),
  ]));
  const desks = Object.fromEntries(DESKS.map((verb) => [verb, deskSessions[verb][0] || null]));

  // A programme's session is drawn on that programme's own heading. Keyed by
  // programme here, so the section that owns programmes never has to know how
  // a session's area is spelled.
  const programmeSessions = {};
  for (const item of open) {
    if (item.owner?.kind !== 'programme') continue;
    (programmeSessions[item.owner.name] ||= []).push(item);
  }

  // Oldest first: the one that has been open longest is the one most likely
  // to have been forgotten.
  const strays = [
    ...open.filter((item) => !item.owner).map((item) => ({
      kind: 'register', name: item.area || item.verb || '?', verb: item.verb || null, pid: item.pid, age_seconds: item.age_seconds,
    })),
    ...live.map((area) => ({
      kind: 'tmux',
      name: `mc-${area.name}`,
      verb: null,
      pid: null,
      age_seconds: area.opened_ms == null ? null : Math.max(0, Math.round((at - area.opened_ms) / 1000)),
    })),
  ].sort((a, b) => (b.age_seconds ?? -1) - (a.age_seconds ?? -1) || String(a.name).localeCompare(String(b.name)));

  const owned = open.filter((item) => item.owner);
  return {
    desks,
    desk_sessions: deskSessions,
    programme_sessions: programmeSessions,
    strays,
    count: owned.length,
  };
}

/** A pull request's number, or null when there is none to draw: `#0` and `#NaN` are not pull requests. */
function prNumber(value) {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? number : null;
}

/**
 * MERGES — one queue per repository, including idle queues. `repos[]` is
 * the page/JSON contract; aggregate fields remain for status/PR readers.
 * The running rounds and the merger's queue behind them
 * (`merges.json`, ruling 30): every pull request `mc merge` or the runner has
 * handed the merger and it has not answered yet.
 *
 * `landing` is `runningMerges`'s list (merges-collect.js) — one round per
 * gate lane, so two when a memoro and a memoro-cli round run side by side —
 * or one such object, or null. This function does not read the locks itself,
 * so its tests never touch a real one.
 *
 * `red` is what came back red and has not been queued again: inline per repository
 * until `mc merge` puts it back in line (Martin, 2026-10-10). One whose pull
 * request is no longer open is nobody's to fix and is not drawn — when the
 * open pull requests are known at all.
 *
 * `landings` is one item per pull request in a round: the first carries the
 * round's phase, age and lane, the rest `batch_of: <first pr>`.
 */
export function mergesSection({
  landing = null, queued = [], prs = [], now = new Date(), alive = pidAlive,
  repos = REPO_NAMES, pauses = {}, merger = null, history = [], goals = [], recoverySessions = [],
} = {}) {
  const all = queueEntries(queued);
  // The stage is saved before queueing. Keep the pending PRs visible even
  // during that handoff (or until the runner recovers a missing queue row).
  // Recorded failures and completed PRs retain their own outcomes.
  for (const goal of goals) {
    if (goal.stage !== 'merge' || goal.status !== 'ready' || goal.problems?.length) continue;
    for (const pr of goal.prs || []) {
      const owner = { programme: goal.programme, goal: goal.goal, dir: goal.dir };
      const recorded = all.find((item) => item.repo === pr.repo && item.pr === Number(pr.pr));
      if (recorded) { recorded.goal ||= owner; continue; }
      if (mergeAnswered(goal.log?.at(-1))) continue;
      if ((goal.log || []).some((entry) => String(entry.done || '').startsWith(`${pr.repo}#${pr.pr} landed `))) continue;
      all.push({ ...pr, pr: Number(pr.pr), state: 'queued', branch: `goal/${goal.goal}`,
        goal: owner, since: goal.log?.at(-1)?.at || null });
    }
  }
  const entries = queueOrder(inLine(all));
  const rounds = [].concat(landing || []).filter(Boolean);
  // Direct goal landing has no gate round. Its durable queue ownership is
  // sufficient evidence of an active merge; a dead owner remains waiting.
  for (const item of entries) {
    if (item.state !== 'landing' || item.merger == null || !alive(item.merger)) continue;
    if (rounds.some((round) => round.repo === item.repo && Number(round.pr) === item.pr)) continue;
    if (item.started && rounds.some((round) => round.repo === item.repo && entries.some((member) =>
      member.repo === item.repo && member.pr === Number(round.pr) && member.started === item.started))) continue;
    rounds.push({ repo: item.repo, pr: item.pr, pid: item.merger, mode: 'merge',
      since: item.started, age_seconds: item.started ? Math.max(0, Math.round((new Date(now) - Date.parse(item.started)) / 1000)) : null,
      phase: 'merging pull request' });
  }
  const ofRepo = (round, item) => !round.repo || !item.repo || round.repo === item.repo;
  const landingFor = (round) => (item) => Number(round.pr) === item.pr && item.state === 'landing' && ofRepo(round, item);
  // The one a round is landing is drawn as the round, not twice — but its
  // queue entry is where its branch is, and the open pull requests are where its title is: the row names what is landing, not only
  // its number (Martin, 2026-10-09).
  const titled = (repo, number) => prs.find((pr) => pr.repo === repo && Number(pr.number) === Number(number)) || null;
  const named = (repo, number, entry) => {
    const pr = titled(repo, number);
    const branch = entry?.branch || pr?.headRefName || null;
    return { branch, name: branch, title: pr?.title || null };
  };
  // A batch is one round, but every pull request in it keeps its own row
  // (Martin, 2026-10-10: *"den pr som mergas genom en session får behålla sin
  // rad"*). The lock names only the first; the others are the `landing`
  // entries of its repository that `markLanding` gave the same `started`.
  const members = new Set();
  const landings = rounds.flatMap((round) => {
    const own = entries.find(landingFor(round)) || null;
    if (own) members.add(own);
    const rest = own?.started
      ? entries.filter((item) => item !== own && item.state === 'landing' && item.started === own.started && ofRepo(round, item))
      : [];
    for (const item of rest) members.add(item);
    return [
      { ...round, goal: own?.goal || null, ...named(round.repo, round.pr, own), queue_since: own?.since || null },
      ...rest.map((item) => ({
        repo: item.repo || round.repo || null, pr: item.pr, mode: round.mode || null, pid: round.pid ?? null, batch_of: Number(round.pr),
        ...named(item.repo || round.repo, item.pr, item),
      })),
    ];
  });
  const isLanding = (item) => members.has(item);
  const at = now instanceof Date ? now.getTime() : Number(now);
  const ageOf = (when) => {
    const ms = Date.parse(when || '');
    return Number.isFinite(ms) ? Math.max(0, Math.round((at - ms) / 1000)) : null;
  };
  const queuedItems = entries.filter((item) => !isLanding(item)).map((item) => {
    const since = Date.parse(item.since || '');
    const deadline = item.state === 'queued' ? Date.parse(item.not_before || '') : NaN;
    const delayed = Number.isFinite(deadline) && deadline > at;
    return {
      ...item,
      title: titled(item.repo, item.pr)?.title || null,
      wait_seconds: Number.isFinite(since) ? Math.max(0, Math.round((at - since) / 1000)) : null,
      retry: delayed ? {
        eligible_at: new Date(deadline).toISOString(),
        remaining_seconds: Math.ceil((deadline - at) / 1000),
        category: item.retry_diagnostic?.category || 'unknown',
        explanation: item.retry_diagnostic?.explanation || 'Reason not recorded (legacy queue entry)',
        requeues: item.requeues || 0,
        offline: item.offline || 0,
        next: 'The merger will retry automatically when eligible; start time is not guaranteed.',
        retry_now: `mc merge ${item.repo} ${item.pr}`,
      } : null,
    };
  });
  const open = (item) => !prs.length || Boolean(titled(item.repo, item.pr));
  const reds = redEntries(all).filter(open).map((item) => {
    const answered = Date.parse(item.answered || '');
    const pr = titled(item.repo, item.pr);
    const goal = goals.find((goal) => (goal.prs || []).some((ref) => ref.repo === item.repo && Number(ref.pr) === Number(item.pr)));
    const owner = goal || item.goal;
    const session = owner && recoverySessions.find((session) =>
      (session.goal || session.name?.replace(/^goal:/u, '')) === `${owner.programme}/${owner.goal}`
      && session.kind === 'plan' && alive(session.pid));
    const recovery = session ? { state: 'running', pid: session.session_pid || session.pid,
      elapsed_seconds: session.elapsed_seconds ?? null, tool: session.tool || null, model: session.model || null }
      : { state: goal?.status === 'Martin' ? 'Martin' : goal && goal.stage === 'merge' ? 'waiting' : 'unassigned' };
    return {
      ...item,
      recovery,
      name: item.branch || pr?.headRefName || null,
      title: pr?.title || null,
      age_seconds: Number.isFinite(answered) ? Math.max(0, Math.round((at - answered) / 1000)) : null,
    };
  });
  const liveJobMerger = all.some((item) => item.merger != null && alive(item.merger));
  const mergerAlive = Boolean(merger) || liveJobMerger;
  const names = [...new Set([...REPO_NAMES, ...repos.map((repo) => repo.name || repo),
    ...all.map((item) => item.repo), ...landings.map((item) => item.repo)].filter(Boolean))];
  const repoQueues = names.map((repo) => {
    const own = (items) => items.filter((item) => item.repo === repo);
    // Every item carries the grid's fields (page-grid.js) under the names every
    // section uses: what it is (`kind`), its branch (`name`), its `state`, how
    // long it has been in it (`progress`) and its pull request. An item with no
    // pull request number — a goal's job, a red with nothing recorded — has no
    // PR cell, never `#0` or `#NaN`.
    const gridded = (item, kind, state, seconds, flags) => ({
      ...item,
      kind,
      name: item.name ?? item.branch ?? null,
      state,
      progress: seconds == null ? null : ageWords(seconds),
      prs: prNumber(item.pr) ? [{ number: prNumber(item.pr), repo, ...flags }] : [],
    });
    const active = own(landings).filter(isLandingRound).map((item) => {
      const phase = mergePhase(item.phase);
      return gridded({ ...item, queue_age_seconds: ageOf(item.queue_since), phase_words: phase },
        'gate', phase === 'landing' ? 'landing' : phase, item.age_seconds ?? null, { merging: 'landing' });
    });
    // Due work without a merger is stopped; a future retry keeps its queued
    // state even when another job makes the repository's warning visible.
    const queuedOwn = own(queuedItems);
    const stopped = !mergerAlive && !active.length && queuedOwn.some((item) => !item.retry);
    const waiting = queuedOwn.map((item) => {
      const itemStopped = stopped && !item.retry;
      return gridded(item, 'wait', itemStopped ? 'stopped' : 'queued',
        item.wait_seconds, itemStopped ? {} : { merging: 'queued' });
    });
    const red = own(reds).map((item) => gridded(item, 'red', 'red', item.age_seconds, { merge_red: item.reason || 'red' }));
    const landed = history.filter((round) => String(round.repo || '').replace(/\.git$/u, '') === repo
      && round.phase !== 'start' && round.merged?.length)
      .flatMap((round) => {
        // Round records timestamp the start. Completion is the start plus its duration.
        const ended = Date.parse(round.at) + (Number(round.duration_ms) || 0);
        return Number.isFinite(ended) ? round.merged.slice().reverse().map((pr) => ({ pr: Number(pr), at: new Date(ended).toISOString() })) : [];
      }).sort((a, b) => b.at.localeCompare(a.at));
    const last = landed[0] ? { ...landed[0], age_seconds: ageOf(landed[0].at) } : null;
    const day = new Set(landed.filter((item) => ageOf(item.at) <= DAY_MS / 1000).map((item) => item.pr)).size;
    const pause = pauses[repo] || null;
    return {
      repo,
      state: stopped ? 'stopped' : pause ? 'paused' : active.length ? 'landing'
        : waiting.length ? 'waiting' : red.length ? 'red' : 'idle',
      pause, merger_stopped: stopped, landing: active[0] || null, landings: active,
      waiting, reds: red, day_count: day, last,
      // The repository's own grid row, drawn while its queue is empty: the
      // repository by name — under 90 columns the repo column is not drawn —
      // how long ago it last landed, and that pull request.
      kind: 'idle',
      name: repo,
      progress: last ? ageWords(last.age_seconds) : null,
      prs: [...active, ...red, ...waiting].length
        ? [...active, ...red, ...waiting].flatMap((item) => item.prs)
        : (prNumber(last?.pr) ? [{ number: prNumber(last.pr), repo, merged: true }] : []),
    };
  });
  return {
    repos: repoQueues,
    // Retained for status/PR ownership readers. The MERGES drawing uses repos only.
    landing: landings[0] || null,
    landings,
    queued: { count: queuedItems.length, items: queuedItems },
    red: { count: reds.length, items: reds },
    count: landings.length + queuedItems.length,
  };
}

/** Gate-only modes measure but never land; docs rounds really do land their PR. */
function isLandingRound(round) {
  return round.pr != null && (round.mode === 'merge' || round.mode === 'docs' || !round.mode);
}

/** Short phase words shared by JSON and the page; progress messages stay in `phase`. */
export function mergePhase(phase) {
  if (/rebas|restack|conflict|merge.*(?:main|candidate)/iu.test(phase || '')) return 'rebase';
  if (/squash|push|landing|landed|merging|merged #|pr merge/iu.test(phase || '')) return 'landing';
  return phase ? 'gate' : 'landing';
}

/**
 * Read exactly the merger's pre-round barriers, without claiming or reaping anything.
 * A merge round's own lock and lease describe its landing, not another pause.
 */
export function mergePauses({
  repos = [], rounds = [], env = process.env, root = mcHome(env), now = new Date(), alive = pidAlive,
  deploy = () => runningDeploy(env, { alive }),
  round = (lane) => runningRound({ root, lane, alive }),
  lease = (repo) => readLease(repo.path, { root, now: now.getTime(), kill: (pid) => {
    if (!alive(pid)) throw new Error('process gone');
  } }),
} = {}) {
  const deploying = deploy();
  return Object.fromEntries(repos.map((repo) => {
    const lane = gateLaneOf(repo.name);
    const running = round(lane);
    const own = running && rounds.some((item) => item.repo === repo.name && isLandingRound(item)
      && item.pid === running.pid && item.pr === running.pr);
    const held = lease(repo);
    const pause = lane === BUILD_LANE && deploying
      ? { kind: 'deploy', reason: 'deploy', sha: deploying.sha || null }
      : running && !own ? { kind: 'gate', reason: 'gate round', pid: running.pid }
      : held?.held && !held.orphaned && !own ? { kind: 'lease', reason: 'lease held', holder: held.holder }
      : null;
    return [repo.name, pause];
  }));
}

/**
 * CHECKS — the two daily readings of each repository, side by side: the
 * nightly's last full test (`nightly-history.js`) and the runner's last
 * `mc deps` (`deps.js`). Each is null when it has never run.
 *
 * Only what the reading says, with its age and its commit: the page is where
 * a person sees how old each answer is, and `mc deploy` no longer prints
 * either (2026-10-09).
 */
export function checksSection({ repos = [], now = new Date() } = {}) {
  const age = (at) => {
    const ms = now.getTime() - Date.parse(at);
    return Number.isFinite(ms) ? Math.max(0, Math.round(ms / 1000)) : null;
  };
  return {
    repos: repos.map(({ name, nightly, deps }) => {
      const measured = nightly?.measured || null;
      return {
        repo: name,
        test: measured
          ? { at: measured.at, age_seconds: age(measured.at), short: measured.commit ? String(measured.commit).slice(0, 7) : null, red: measured.red }
          : null,
        deps: deps?.read_at
          ? {
            at: deps.read_at,
            age_seconds: age(deps.read_at),
            short: deps.sha ? String(deps.sha).slice(0, 7) : null,
            critical: deps.audit?.counts?.critical || 0,
            high: deps.audit?.counts?.high || 0,
            moderate: deps.audit?.counts?.moderate || 0,
            low: deps.audit?.counts?.low || 0,
          }
          : null,
      };
    }),
  };
}

/**
 * The latest move of main to production, in the words the terminal says: all of
 * them while it runs, its end after. Null where no move was made.
 */
export function moveSection(root, notes = []) {
  let move;
  try { move = readMoves({ root }).at(-1); } catch (error) { notes.push(`move record unreadable — ${error.message}`); return null; }
  if (!move?.lines?.length) return null;
  return { state: move.state, lines: moveEnded(move) ? move.lines.slice(-1) : move.lines };
}

/* ------------------------------------------------------------- PULL REQUESTS */

/**
 * Every open pull request, and whose it is (`prOwner`, open-prs.js): a
 * plan session's, a workarea's, a folder elsewhere, or nobody's. Each item
 * says whether the merger has it, and how long since anything happened on it.
 *
 * `worktrees` is `{ <repo>: [{ path, branch }] }`, one `git worktree list` per
 * repository — local, and the only way to know which folder holds a branch.
 */
export function prsSection({
  prs = [], worktrees = {}, root = '', merges = null, fetched = null, ageSeconds = null, now = new Date(),
} = {}) {
  const at = now instanceof Date ? now.getTime() : Number(now);
  const landings = merges?.landings || [].concat(merges?.landing || []);
  const queued = merges?.queued?.items || [];
  const reds = merges?.red?.items || [];
  const known = [...prs];
  // Queue records can precede the next GitHub cache refresh. The PR still
  // belongs beneath its goal and must carry the same state as the merge panel.
  for (const item of [...landings, ...queued]) {
    if (!item.goal) continue;
    if (known.some((pr) => pr.repo === item.repo && Number(pr.number) === Number(item.pr))) continue;
    known.push({ repo: item.repo, number: Number(item.pr), title: item.title,
      headRefName: item.branch || (item.goal?.goal ? `goal/${item.goal.goal}` : null) });
  }
  const items = known.map((pr) => {
    const owner = prOwner(pr, { worktrees: worktrees[pr.repo] || [], root });
    const updated = Date.parse(pr.updatedAt || '');
    const number = Number(pr.number);
    return {
      repo: pr.repo || null,
      number,
      title: pr.title || null,
      branch: pr.headRefName || null,
      draft: Boolean(pr.isDraft),
      owner,
      merging: landings.some((landing) => landing.repo === pr.repo && Number(landing.pr) === number)
        ? 'landing'
        : (queued.some((item) => item.repo === pr.repo && item.pr === number) ? 'queued' : null),
      merge_red: (() => {
        const red = reds.find((item) => item.repo === pr.repo && item.pr === number);
        return red ? red.reason || 'red' : null;
      })(),
      updated: pr.updatedAt || null,
      quiet_seconds: Number.isFinite(updated) ? Math.max(0, Math.round((at - updated) / 1000)) : null,
    };
  }).sort((a, b) => String(a.repo).localeCompare(String(b.repo)) || b.number - a.number);
  const counts = {};
  for (const item of items) counts[item.owner.kind] = (counts[item.owner.kind] || 0) + 1;
  return {
    count: items.length, counts, fetched, age_seconds: ageSeconds, items,
  };
}

/**
 * The pull requests onto the running lanes that own them, so the work a pull
 * request belongs to is read on the same line (Martin, 2026-10-09): a goal's
 * pull request is its branch's, `goal/<goal>`. Same objects as `prs.items`,
 * not copies.
 */
export function attachPrs({ programmes, runner, pulls }) {
  const goalPrs = (goal) => pulls.items.filter((item) => (item.branch === `goal/${goal.name}`
      || (goal.carries || []).some((carried) => carried.repo === item.repo && Number(carried.pr) === item.number))
    && (!goal.repos?.length || goal.repos.includes(item.repo)));
  for (const group of programmes?.programmes || []) {
    for (const goal of group.goals || []) {
      goal.prs = goalPrs(goal);
      for (const pr of goal.prs) pr.programme = group.programme;
    }
  }
  // A goal owns its PR first. The remaining programme-owned PRs need rows
  // even when the programme has no goals or no planning session left open.
  if (programmes) {
    const groups = programmes.programmes;
    const claimed = new Set(groups.flatMap((group) => (group.goals || []).flatMap((goal) => goal.prs)));
    for (const group of groups) group.prs = [];
    for (const pr of pulls.items) {
      if (claimed.has(pr)) continue;
      // A planning branch can be held in a scratch worktree, outside the
      // programme directory. Its explicit branch name still identifies it.
      const name = (pr.owner?.kind === 'plan' ? pr.owner.name : null)
        || pr.branch?.match(/^plan[/-](.+)$/u)?.[1] || null;
      pr.programme = name;
      if (!name) continue;
      let group = groups.find((item) => item.programme === name);
      if (!group) {
        group = programmesSection({ programmes: [name] }).programmes[0];
        group.prs = [];
        groups.push(group);
      }
      group.prs.push(pr);
      group.dormant = false;
    }
    groups.sort((a, b) => a.programme.localeCompare(b.programme));
    programmes.dormant = groups.filter((group) => group.dormant).length;
    programmes.active = groups.length - programmes.dormant;
  }
  // A goal's session's pull request is its branch's, `goal/<goal>`.
  for (const session of runner?.sessions || []) {
    session.prs = session.goal
      ? pulls.items.filter((item) => item.branch === `goal/${session.goal.split('/').pop()}`
        && (session.repo == null || item.repo === session.repo))
      : [];
  }
}

/* ------------------------------------------------------------------ INTAKE */

const NEW_SINCE = /^##\s+New since the last digest\b/iu;

/** How many of the digest's `!` lines the page names rather than counts. */
export const INTAKE_LOUD_NAMED = 3;

/**
 * The three parts of a digest bullet, in the order the digest writes them:
 * `` `<fingerprint>` — 41× 500 — <message> ``.
 *
 * They are split apart here so the page can put the **message** first. The
 * bullet's own order buries it behind a hash nobody reads and a count that only
 * means something once the message has been read, and at 100 columns the clip
 * was eating exactly the half that makes somebody look.
 *
 * A bullet that is not that shape — a condition that has just started failing
 * has no count. Area and critical-reason suffixes belong to the message,
 * not a new count column.
 */
function splitError(text) {
  const full = /^`([^`]+)`\s+—\s+(\d+[×x]\s+[^—]+?)\s+—\s+(.*)$/u.exec(text);
  if (full) return { message: full[3].trim(), fingerprint: full[1], count: full[2].trim() };
  const bare = /^`([^`]+)`\s+—\s+(.*)$/u.exec(text);
  if (bare) return { message: bare[2].trim(), fingerprint: bare[1], count: null };
  return { message: text, fingerprint: null, count: null };
}

/**
 * The bullets under "New since the last digest", as the digest wrote them:
 * `- ! \`<fingerprint>\` — 41× 500 — <message>` for a new fingerprint at or
 * above the threshold or a condition that has just started failing, `- ·` for
 * the rest. The marker is dropped here and kept as `loud`, so the page can
 * draw it in its own way, and the rest is split into its three parts so the
 * page can draw those in an order of its own.
 */
export function newErrorLines(text) {
  const lines = String(text || '').replace(/\r\n/gu, '\n').split('\n');
  const at = lines.findIndex((line) => NEW_SINCE.test(line));
  if (at < 0) return { lines: [], first: false };
  const out = [];
  let first = false;
  for (const line of lines.slice(at + 1)) {
    if (/^##\s/u.test(line)) break;
    if (/^_first digest/u.test(line.trim())) { first = true; continue; }
    const bullet = /^-\s+(!|·)?\s*(.*)$/u.exec(line);
    if (!bullet) continue;
    const body = bullet[2].trim();
    out.push({ loud: bullet[1] === '!', text: body, ...splitError(body) });
  }
  return { lines: out, first };
}

/** The bullets under "New since the last digest": how many, and how many loud. */
export function countNewErrors(text) {
  const { lines, first } = newErrorLines(text);
  return { count: lines.length, loud: lines.filter((line) => line.loud).length, first };
}

/**
 * What waits in `~/mc/intake/`: the newest digest with what is new in it, and
 * the proposals waiting in the areas (`~/mc/areas/<repo>/<area>/proposals/`), by file name.
 *
 * With no digest the section says so. It never prints a zero — a zero here
 * would read as "production is quiet" when it means "nobody has looked".
 */
export function intakeSection({ digests = [], proposals = [], now = new Date(), named = INTAKE_LOUD_NAMED, runs = [], intakeFiles = [] } = {}) {
  const repos = digests.map((digest) => {
    const { lines, first } = newErrorLines(digest.text);
    const loud = lines.filter((line) => line.loud);
    const age = digest.mtime_ms == null ? null : Math.max(0, Math.round((now.getTime() - digest.mtime_ms) / 1000));
    return {
      repo: digest.repo,
      ...analysisPriorities(digest.text),
      digest: digest.name,
      // The date is read off the end of the name: `errors-<repo>-<date>.md`
      // does not match a pattern anchored on `errors-` and a digit, which is
      // why the section showed no date at all once the prefix landed.
      date: dateOf(digest.name) || null,
      age_seconds: age,
      // Count the complete fingerprint table, never the delta as a total.
      errors_total: /_(?:no fingerprints|nothing failed) in the window_/u.test(digest.text) && !/_could not read:/u.test(digest.text) ? 0
        : /^fingerprint /mu.test(digest.text)
          ? [...digest.text.matchAll(/^fingerprint \S+ \d+\s*$/gmu)].length : null,
      new_errors: lines.length,
      loud: loud.length,
      // The `!` lines themselves, not just how many. A count of loud errors is
      // a number somebody has to go and look up; the line is the thing that
      // makes them look. Everything below the first few is a number again.
      //
      // In their three parts rather than as the digest's one string: the page
      // leads with the message, and a renderer that had to take the bullet
      // apart again would be a second parser of the same line.
      loud_lines: loud.slice(0, named).map(({ message, fingerprint, count }) => ({ message, fingerprint, count })),
      more_loud: Math.max(0, loud.length - named),
      first,
    };
  });
  const last = runs.reduce((latest, row) => row.kind === 'helper' && Number.isFinite(Date.parse(row.ts))
    && (!latest || Date.parse(row.ts) >= Date.parse(latest.ts)) ? row : latest, null);
  const last_run = last ? { at: last.ts, age_seconds: Math.max(0, Math.round((now.getTime() - Date.parse(last.ts)) / 1000)), ok: String(last.exit) === '0' } : null;
  return { last_run, repos, digests: repos.length,
    other_intake: intakeFiles.filter(name => !/^errors-(?:(?:memoro|memoro-cli)-)?\d{4}-\d{2}-\d{2}\.md$/u.test(name)).length,
    proposals: proposals.length, by_system: proposalCounts(proposals), proposal_files: proposalSummary(proposals) };
}

/** Severity comes from recorded analysis priorities, never hit counts or dependency audits. */
function analysisPriorities(text) {
  const section = String(text || '').split(/^## Analysis items[ \t]*\r?\n/mu)[1]?.split(/^## /mu)[0];
  if (!section || /_could not read:/u.test(section)) return { critical: null, high: null };
  if (/_no items/u.test(section)) return { critical: 0, high: 0 };
  const priorities = [...section.matchAll(/^\|\s*(critical|high|medium|low)\s*\|/gimu)].map(match => match[1].toLowerCase());
  if (!priorities.length) return { critical: null, high: null };
  return { critical: priorities.filter(priority => priority === 'critical').length,
    high: priorities.filter(priority => priority === 'high').length };
}

/** How many of the newest proposals BRIEF names. */
export const PROPOSALS_NAMED = 3;

/**
 * What waits in the areas' `proposals/`, as BRIEF's one line says it: how far back the
 * pile reaches and the newest few by name. A proposal is `<date>-<system>-<slug>.md`,
 * and what follows the date is the only title mc has without opening the file —
 * which is enough to recognise one, and reading 109 files for a line is not.
 */
function proposalSummary(files, named = PROPOSALS_NAMED) {
  const dated = files
    .map((file) => /^(\d{4}-\d{2}-\d{2})-(.+)\.md$/u.exec(file))
    .filter(Boolean)
    .map((match) => ({ date: match[1], name: match[2] }));
  return {
    oldest: dated[0]?.date ?? null,
    newest: dated.at(-1)?.date ?? null,
    newest_names: dated.slice(-named).reverse().map((item) => item.name),
  };
}

/** The proposals by the system their filename names; a name with none is `untagged`, which is where the naming rule was not followed. */
function proposalCounts(files) {
  const counts = { mc: 0, memoro: 0, untagged: 0 };
  for (const file of files) counts[proposalSystem(file) || 'untagged'] += 1;
  return counts;
}

/* ---------------------------------------------------------------------- MC */

/**
 * mc itself, for the page's last line: how long the runner has been up, the
 * commit it runs, whether `origin/main` has moved past it, and whether
 * `mc run --update` has been asked for.
 *
 * `behind` is counted from the commit the *runner* started on (`runner.json`,
 * run.js) and not from the checkout's HEAD when the two are known to differ: a
 * checkout somebody pulled by hand is already new, and the runner beside it is
 * still the old code until it hands over. A runner that never said — one
 * started before it wrote its commit — is measured by the checkout, which is
 * the best reading there is.
 *
 * `predecessor` is the runner an update replaced while it is still alive and
 * finishing the steps it held (ruling 28): its pid and those steps' names, so
 * the line can say two runners are running and why.
 *
 * `processes` are the other long-lived mc processes (`{ name, pid, commit }`:
 * the merger, the repo watcher); `behind_checkout` is those whose commit is not
 * the checkout's — each leaves for the new code at its next safe point.
 */
export function mcSection({
  process = null, commit = null, head = null, main = null, behind = null, updateText = null, drain = null, now = new Date(),
  pid = null, predecessor = null, processes = [], hooks = null,
} = {}) {
  const asked = Date.parse(String(updateText || '').trim());
  const behindCheckout = head ? processes.filter((p) => p?.commit && !sameCommit(p.commit, head)) : [];
  return {
    up_seconds: process?.alive ? process.up_seconds : null,
    // The runner's own word or nothing: the checkout's HEAD is what the *next*
    // runner would be, and drawing it as `on <sha>` would say the opposite.
    commit: commit || null,
    head: head || null,
    main: main || null,
    behind: Number.isInteger(behind) ? behind : null,
    // Only while mc's hook registration in ~/.claude/settings.json has drifted.
    ...(hooks ? { hooks } : {}),
    pid: process?.alive && Number.isInteger(pid) ? pid : null,
    ...(predecessor ? { predecessor: { pid: predecessor.pid, steps: predecessor.steps || [], runs: predecessor.runs || [] } } : {}),
    // Only while a process is behind; otherwise the line is what it was.
    ...(behindCheckout.length ? { behind_checkout: behindCheckout } : {}),
    update_requested: updateText == null ? null : {
      at: Number.isNaN(asked) ? null : new Date(asked).toISOString(),
      age_seconds: Number.isNaN(asked) ? null : Math.max(0, Math.round((now.getTime() - asked) / 1000)),
      // What the drain still waits on (run-control.js `drainState`), so the
      // line says it in the words `mc run --update` uses.
      in_flight: drain?.inFlight ?? [],
      lanes: drain?.lanes ?? null,
    },
  };
}

/* -------------------------------------------------------------- PROGRAMMES */

/**
 * How many goals of each status a set of goals holds: the heading's own count.
 */
function statusesOf(goals) {
  const out = {};
  for (const goal of goals) {
    const key = goal.status || 'unknown';
    out[key] = (out[key] || 0) + 1;
  }
  return out;
}

/**
 * A programme's record under the programmes home, each read once per call of this: `found` is what `readRecord`
 * says and `order` its phase order (`phaseOrder`), so the horizon a record names and the phases it states come from
 * the one read.
 */
function recordReader(env) {
  const seen = new Map();
  const found = (name) => {
    if (!seen.has(name)) seen.set(name, readRecord(join(programsHome(env), name), { read: (path) => readTextOrNull(path) }));
    return seen.get(name);
  };
  const home = programsHome(env);
  return { found, order: (name) => phaseOrder(found(name), { finished: (ref) => outsideFinished(ref, { home }) }) };
}

/** A programme's phase order from its record under the programmes home, each read once per call of this. */
function orderReader(env) {
  return recordReader(env).order;
}

/**
 * Phase structure and eligibility carried by JSON and drawn by the tree.
 * `order` is the programme's (`phaseOrder`): for a programme whose phases are
 * stated, or whose record is invalid, every phase's state, `after` and each
 * goal's `held` are the one rule's (`phaseStanding`), so the page cannot say
 * otherwise than the runner; a sequential programme is as it always was.
 */
function phaseSection(goals, order = SEQUENTIAL) {
  if (order.kind !== 'sequential') return statedPhaseSection(goals, order);
  const unfinished = goals.filter((goal) => !FINISHED.includes(goal.stage ?? goal.status) && !goal.problems?.length);
  const current = unfinished.length ? Math.min(...unfinished.map((goal) => goal.phase ?? 1)) : null;
  const phases = new Map();
  for (const goal of goals) {
    const finished = FINISHED.includes(goal.stage ?? goal.status);
    goal.phase = goal.problems?.length ? null : goal.phase ?? 1;
    goal.held = !finished && goal.phase != null && current != null && goal.phase > current;
    if (!phases.has(goal.phase)) phases.set(goal.phase, []);
    phases.get(goal.phase).push(goal);
  }
  return {
    current_phase: current,
    phases: [...phases].sort(([a], [b]) => a == null ? 1 : b == null ? -1 : a - b)
      .map(([number, own]) => ({ number, state: number == null ? 'invalid'
        : own.every((goal) => FINISHED.includes(goal.stage)) ? 'finished'
        : number === current ? 'current' : 'waiting', goals: own })),
  };
}

/** `phaseSection` of a programme whose record states its phases, or is invalid (every unfinished goal held). */
function statedPhaseSection(goals, order) {
  const standing = phaseStanding(goals, order);
  const byNumber = new Map(standing.phases.map((item) => [item.phase, item]));
  const phases = new Map();
  for (const goal of goals) {
    const finished = FINISHED.includes(goal.stage ?? goal.status);
    goal.phase = goal.problems?.length ? null : goal.phase ?? 1;
    goal.held = !finished && goal.phase != null && !byNumber.get(goal.phase)?.open;
    if (!phases.has(goal.phase)) phases.set(goal.phase, []);
    phases.get(goal.phase).push(goal);
  }
  return {
    ...(order.kind === 'invalid' ? { record_invalid: true } : {}),
    current_phase: standing.current,
    phases: [...phases].sort(([a], [b]) => a == null ? 1 : b == null ? -1 : a - b)
      .map(([number, own]) => ({
        number,
        state: number == null ? 'invalid' : byNumber.get(number).state,
        after: number == null ? [] : byNumber.get(number).after,
        ...(number != null && byNumber.get(number).outside ? { outside: byNumber.get(number).outside } : {}),
        goals: own,
      })),
  };
}

/**
 * Programme → phases → goals. Flat goals retain their stable menu numbers
 * (programme then name); phase groups reference those same goal objects.
 * Otherwise unexplained sessions remain programme facts; proposals are the areas'.
 */
export function programmesSection({
  programmeSessions = {}, goalRows = [], programmes = [],
  strays = [], sessionStrays = [], priority = () => 0, order = () => SEQUENTIAL,
} = {}) {

  const goalList = goalRows.map((goal) => ({ ...goal }))
    .sort((a, b) => String(a.programme).localeCompare(String(b.programme)) || a.name.localeCompare(b.name));
  let number = 0;
  for (const goal of goalList) { number += 1; goal.number = number; }
  // Assemble groups from local programme directories, goals and sessions.
  // The collector checks current membership before showing each group.
  const names = [...new Set([
    ...Object.keys(programmeSessions),
    ...goalList.map((goal) => goal.programme),
    ...programmes,
  ])].filter(Boolean).sort((a, b) => a.localeCompare(b));

  const groups = names.map((name) => {
    const goals = goalList.filter((goal) => goal.programme === name);
    return {
      programme: name,
      priority: priority(name),
      // A programme with no goal of any status. The renderer folds these into
      // one line (Martin, 2026-11-02).
      dormant: goals.length === 0,
      // How many of its goals are finished (done or dropped) and still under `goals/`: the count `a` shows.
      finished: goals.filter((goal) => FINISHED.includes(goal.stage)).length,
      goals,
      ...phaseSection(goals, order(name)),
      repos: [...new Set(goals.flatMap((goal) => goal.repos || []))].sort(),
      // The programme's other sessions, somebody's open in one of its rooms.
      sessions: programmeSessions[name] || [],
      statuses: statusesOf(goals),
    };
  });

  const dormant = groups.filter((group) => group.dormant).length;
  return {
    count: goalList.length,
    programmes: groups,
    active: groups.length - dormant,
    dormant,
    statuses: statusesOf(goalList),
    running: goalList.filter((goal) => goal.running).length,
    // What no kind explains, drawn under `not an area mc knows`: the
    // directories under `~/mc` that are no area (`listStrays`), then the
    // sessions with no owner. Nothing removes one.
    strays: [
      ...strays.map((stray) => ({ kind: 'directory', ...stray })),
      ...sessionStrays,
    ],
  };
}

/**
 * The goals under the programmes home, as PROGRAMMES draws them (`goals.js`):
 * the stage and status, the sessions, the last entry, and whether a live current file
 * names the goal. The runner names a goal session `goal:<programme>/<goal>`,
 * and a current file whose process is gone is not a session, as `nowBlock` reads
 * them. `goals` is `programsGoals`' answer, and nothing is read here.
 * `phase` is its phase; `held` whether its phase is not open (`phaseOpen`, by
 * `order(programme)`: a lower phase still to finish, or a stated phase it waits
 * for, or an invalid record), so the runner does not pick it yet.
 */
export function goalsOf({ goals = [], currents = [], alive = pidAlive, order = () => SEQUENTIAL, deskItem = readGoalDeskItem } = {}) {
  return goals.map((goal) => {
    const running = currents.some((current) => current.name === goalName(goal) && alive(current.pid));
    const sessions = goalSessions(goal.log);
    const stopped = waitsOnPerson(goal);
    const person = stopped && deskItem(goal)?.state === 'for-martin';
    return {
    name: goal.goal,
    title: goal.title || null,
    runnable: goalSession(goal) !== null,
    programme: goal.programme,
    repos: goal.repos,
    stage: goal.stage,
    status: goal.status,
    // Flat fields remain available to JSON consumers. PROGRAMMES draws the
    // title, stage, status and criteria in its own phase tree; attachPrs fills
    // each goal's PR children after both sections have been collected.
    kind: 'goal',
    repo: goal.repos?.[0] ?? null,
    state: goal.stage ?? null,
    progress: `${sessions} sess`,
    prs: [],
    // The pull requests GOAL.json says carry it: `attachPrs` finds a goal's
    // open one by these as well as by `goal/<goal>`, for a goal on a branch
    // it took over from a project (`mc goal from-project`).
    carries: goal.prs ?? [],
    phase: goal.phase ?? null,
    held: goal.problems.length === 0 && !FINISHED.includes(goal.stage) && !phaseOpen(goal, goals, order(goal.programme)),
    sessions,
    // `{ met, all }` of its success criteria; the row says `criteria <met>/<all>`.
    criteria: criteriaCount(goal),
    last: goal.log.at(-1) ?? null,
    running,
    person,
    // The source hold is also visible while preparation or decision is pending.
    question: stopped ? (goal.log.at(-1)?.comment ?? null) : null,
    // The hold `mc goal hold` wrote (`{by, tool, at, reason}`), or null.
    hold: readHold(goal.dir),
    problems: goal.problems,
    // Why the runner could not archive this finished goal, from its last
    // `not archived — …` entry after the one that set the stage; null when
    // none (`archiveRefusal`).
    archive_refused: archiveRefusal(goal),
    };
  });
}

const NOT_ARCHIVED = 'not archived — ';

/**
 * The reason of the runner's last refusal to archive a finished goal: the text
 * after `not archived — ` of the last runner entry that says so and comes after
 * the entry that set the stage (any such entry when the log has no stage entry).
 * Null for an unfinished goal or when the runner has refused nothing.
 */
export function archiveRefusal(goal) {
  if (!FINISHED.includes(goal.stage) || !goal.log) return null;
  const start = stageEntryIndex(goal);
  const after = start === null ? goal.log : goal.log.slice(start + 1);
  const entry = after.findLast((item) => item.tool === 'runner' && item.comment?.startsWith(NOT_ARCHIVED));
  return entry ? entry.comment.slice(NOT_ARCHIVED.length) : null;
}

/* ----------------------------------------------------------------- readers */

function runGit(cwd, args) {
  const r = runGitSync(undefined, ['-C', cwd, ...args]);
  return r.status === 0 ? r.stdout.trimEnd() : null;
}

function execAsync(cmd, args, opts = {}) {
  if (cmd === 'git') {
    return runGitAsync(opts.cwd, args, { timeoutMs: opts.timeout ?? 20_000, maxBuffer: opts.maxBuffer ?? (8 << 20) })
      .then((r) => ({ ok: !r.error && r.status === 0, stdout: r.stdout || '' }));
  }
  return new Promise((resolve) => {
    execFile(cmd, args, { encoding: 'utf8', timeout: 20_000, maxBuffer: 8 << 20, ...opts }, (error, stdout) => resolve({ ok: !error, stdout: stdout || '' }));
  });
}

function readJson(path) {
  try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; }
}

/**
 * The container runtime, from the state file `mc docker` and the runner write
 * (docker.js). Null when there is no file, and then the page has no docker
 * line. The leases are filtered by `alive` (`pidAlive` unless a test says
 * otherwise), because the file may be older than a holder's death: a lease
 * whose pid is gone is held by nobody, whatever the file still says.
 * `idle_stop_seconds` is set only while the runtime is up and no lease is
 * alive, the only state in which the idle stop can come.
 */
export function dockerSection({ state, now = new Date(), alive = pidAlive } = {}) {
  if (!state?.runtime) return null;
  const leases = (state.leases || []).filter((lease) => alive(lease.pid));
  const stopAt = Date.parse(state.idle_stop);
  const savedAt = Date.parse(state.at);
  return {
    kind: state.runtime.kind,
    up: state.runtime.up,
    leases: leases.map((lease) => ({ pid: lease.pid, run: lease.run, repo: lease.repo })),
    images: state.inventory?.df?.images?.count ?? null,
    idle_stop_seconds: state.runtime.up && leases.length === 0 && Number.isFinite(stopAt)
      ? Math.max(0, Math.round((stopAt - now) / 1000))
      : null,
    as_of_seconds: Number.isFinite(savedAt) ? Math.max(0, Math.round((now - savedAt) / 1000)) : null,
  };
}

/**
 * The tmux sessions that are a workarea, with when each was opened.
 * `#{session_created}` is epoch seconds, which is how long somebody has had
 * this open — the one thing about a live area the page can know for 5 ms.
 */
export function liveAreas(run = (cmd, args) => spawnSync(cmd, args, { encoding: 'utf8' })) {
  const r = run('tmux', ['ls', '-F', '#{session_name} #{session_created}']);
  if (!r || r.status !== 0) return [];
  return r.stdout.split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith('mc-'))
    .map((line) => {
      const [name, created] = line.split(/\s+/u);
      const at = Number(created) * 1000;
      return { name: name.slice(3), opened_ms: Number.isFinite(at) && at > 0 ? at : null };
    });
}

/** `~/mc/runner/foreground/<pid>.json` — the verbs that registered themselves. */
export function readForeground(dir, read = readJson, list = readdirSync) {
  let names = [];
  try { names = list(dir).filter((name) => name.endsWith('.json')).sort(); } catch { return []; }
  const out = [];
  for (const name of names) {
    const item = read(join(dir, name));
    if (item && item.pid) out.push(item);
  }
  return out;
}

/**
 * Every digest on the machine, one per repository, in `HELPER_REPOS` order.
 *
 * It read one directory and one name shape until 2026-09-05, which stopped
 * being a digest's name when the two-repository digest landed and stopped
 * being a digest's home when the inbox began to drain. Both are `findDigest`'s
 * now, so the page and the delta cannot drift apart again.
 *
 * It returns them all rather than the newest, because the newest silently hid
 * whichever repository was collected first — and memoro-cli's digest is about
 * this machine, which is the one nobody else is watching.
 */
export function readDigests(env) {
  const dirs = digestDirs(env);
  return HELPER_REPOS
    .map((repo) => { const found = findDigest(dirs, { repo }); return found && { repo, ...found }; })
    .filter(Boolean);
}

function dateOf(name) {
  return (/(\d{4}-\d{2}-\d{2})\.md$/u.exec(name) || [])[1] || '';
}

/**
 * The strays under `~/mc` (`listStrays`, work-area.js), with the two facts
 * the page says about each and nothing it would have to weigh: whether it
 * holds a checkout, and how many uncommitted changes those hold. Read-only.
 */
export function readStrays(root, { git = runGit } = {}) {
  return listStrays({ root }).map(({ name, path }) => {
    let children = [];
    try { children = readdirSync(path).filter((child) => !child.startsWith('.')); } catch { children = []; }
    const checkouts = children.filter((child) => existsSync(join(path, child, '.git')));
    const uncommitted = checkouts.reduce((sum, child) => {
      const status = git(join(path, child), ['status', '--porcelain']);
      return sum + (status ? status.split('\n').filter(Boolean).length : 0);
    }, 0);
    return { name, checkout: checkouts.length > 0, uncommitted };
  });
}

/**
 * The horizons the overview orders the programmes by, given over the final list of groups (after `attachPrs`):
 * every group gets its `number` after the goals' (`programmes.count` of them), by name, and the horizon its valid
 * record names with that horizon's state (`open`, `reached`, `dropped`, `not held`, or null when it names none).
 * Returns the top-level `horizons` object: the open horizons in the desk's order with the groups that name them,
 * `none` for every other group, the directories whose record cannot be read, and `error` when the store directory
 * exists and cannot be listed (`readHorizons` reads that as an empty store). Never throws.
 */
export function horizonsSection({ programmes, found = () => ({ status: 'none' }), env = process.env,
  document = (name) => readTextOrNull(join(programsHome(env), name, 'README.md')) } = {}) {
  let read = { horizons: [], unreadable: [] };
  let error = null;
  try {
    read = readHorizons({ env });
    try { readdirSync(horizonsDir(env)); } catch (cause) { if (cause?.code !== 'ENOENT') error = cause.message || String(cause); }
  } catch (cause) { error = cause.message || String(cause); }
  const held = new Map(read.horizons.map((item) => [item.slug, item]));
  const groups = programmes?.programmes || [];
  let number = programmes?.count ?? 0;
  for (const group of groups) {
    number += 1;
    group.number = number;
    let named = null;
    group.record_state = null;
    let held_record = null;
    try {
      const record = found(group.programme);
      if (record?.status === 'valid') {
        held_record = record.record;
        named = record.record.horizon ?? null;
        group.record_state = record.record.state;
      }
    } catch { named = null; }
    group.part_numbers = partNumbers(group, held_record?.phases);
    group.part_count = group.part_numbers.length;
    group.open_acts = held_record ? openActs(held_record).map((act) => ({ n: act.n, text: act.text, after: act.after ?? [],
      ...(act.days === undefined ? {} : { days: act.days }), ...(act.unclear?.again ? { again: act.unclear.again } : {}) })) : [];
    const draft = group.record_state === 'draft' || (group.record_state === null && !group.goals?.length);
    const order = document(group.programme) ?? '';
    group.draft_parts = draft ? partSections(order).map(([part, section]) => ({ number: part, name: partName(section) })) : [];
    group.uncut_parts = group.record_state === 'done' || (draft && !group.goals?.length) ? [] : uncutParts(group.programme, { draft, found, env });
    // `# <programme> — <aim>`, the line every README opens with.
    group.aim = /^#\s[^\n]*?\s—\s+(.+)$/mu.exec(order.split('\n', 1)[0])?.[1].trim() ?? null;
    group.horizon = named;
    group.horizon_state = named === null ? null : held.get(named)?.state ?? 'not held';
  }
  const open = read.horizons.filter((item) => item.state === 'open');
  return {
    open: open.map((item) => ({
      slug: item.slug,
      title: item.title ?? null,
      position: item.position ?? null,
      programmes: groups.filter((group) => group.horizon === item.slug).map((group) => group.programme),
    })),
    none: groups.filter((group) => !open.some((item) => item.slug === group.horizon)).map((group) => group.programme),
    unreadable: read.unreadable,
    error,
  };
}

/**
 * The parts of a programme with no goal yet (`partsUncut`), each with what its record states it waits for (`after`,
 * and `outside` still to finish). A draft's last goal is not written before its parts are, so it is not missing one.
 */
function uncutParts(programme, { draft, found, env }) {
  const home = programsHome(env);
  const parts = partsUncut({ home, programme, list: listDirsOf, read: readTextOrNull }).filter((part) => !draft || !part.documentation || part.goal);
  if (!parts.length) return parts;
  const order = phaseOrder(found(programme), { finished: (ref) => outsideFinished(ref, { home }) });
  if (order.kind === 'sequential') return parts;
  // A last goal whose new number the record does not state yet waits as the phase it still stands in does.
  return parts.map((part) => (part.goal && !order.after?.[part.number] ? part : { ...part, after: order.after?.[part.number] ?? [],
    ...(order.outside?.[part.number] ? { outside: order.outside[part.number] } : {}) }));
}

/** The parts a programme has: every phase its record states and every phase a goal of its tree is in, in order. */
function partNumbers(group, phases) {
  const numbers = new Set((group.phases || []).map((phase) => phase.number).filter((number) => number != null));
  for (const [part, after] of Object.entries(phases?.after ?? {})) for (const number of [Number(part), ...after]) numbers.add(number);
  for (const part of Object.keys(phases?.outside ?? {})) numbers.add(Number(part));
  return [...numbers].sort((a, b) => a - b);
}

/** Read the runner's archive verdict without changing its state or retrying it. */
export function archiveStatus({ programme, home, root, items, env }) {
  const list = (dir) => { try { return readdirSync(dir); } catch { return []; } };
  const read = (path) => { try { return readFileSync(path, 'utf8'); } catch (error) { if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null; throw error; } };
  const state = readArchiveState({ root, programme, read });
  const live = liveGoals({ home, programme, list }).length > 0;
  const item = items.find((entry) => entry.kind === 'archive' && entry.reference === archiveReference(programme) && entry.state !== 'closed');
  const due = archiveDue({ programme, home, root, list, read, items, state });
  // A destination belongs to a previous incarnation, not the current directory.
  const previous = state.status === 'valid' && state.state.destination && existsSync(join(home, programme));
  if (previous) return { status: 'attention', reason: 'previous archive repair' };
  if (item && !live) {
    const dir = itemDirectory(item, env);
    let text = null;
    try { text = read(join(dir, 'brief.md')); if (text === null) text = read(join(dir, 'prepared.md')); } catch { /* the desk remains the source */ }
    const first = text?.split(/\r?\n/u).find((line) => line.trim())?.trim() || '';
    const line = briefLineOf(text);
    const reason = !line || first.startsWith('#') || /^(?:verdict|reading)\s*:/iu.test(line) ? 'see the desk' : line;
    return { status: 'attention', reason };
  }
  if (due.notice) return { status: 'attention', reason: due.notice };
  if (!live && due.due && state.status === 'valid') {
    const failure = failuresSinceItem(state.state).sort((a, b) => a.at.localeCompare(b.at)).at(-1);
    if (failure) return { status: 'attention', reason: failure.reason };
  }
  return due.due && due.mode === 'archive' ? { status: 'pending' } : null;
}

/** A completed local programme is not revived by its sessions, PRs or retained tree. */
function archiveCompleted({ programme, home }) {
  const list = (dir) => { try { return readdirSync(dir); } catch { return []; } };
  const read = (path) => { try { return readFileSync(path, 'utf8'); } catch (error) { if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null; throw error; } };
  if (liveGoals({ home, programme, list }).length) return false;
  const dir = join(home, programme);
  const record = readRecord(dir, { read });
  if (record.status === 'valid' && record.record.state === 'done') return true;
  // A current directory is a successor, including one without a record.
  return !existsSync(dir);
}

// A recordless programme directory is still current membership.
function localProgrammes(home) {
  try { return readdirSync(home, { withFileTypes: true }).filter((entry) => entry.isDirectory() && !entry.name.startsWith('.')).map((entry) => entry.name); } catch { return []; }
}

/**
 * PROGRAMMES alone, from `~/mc/programs/` — the live programme directories and
 * goals — and through the same `programmesSection`, so `mc programs list` and
 * the page cannot give a programme two verdicts. Repository `docs/project/`
 * directories are history and never create live programme membership.
 */
export function readProgrammes({
  env = process.env,
  alive = pidAlive,
} = {}) {
  const root = workRoot(env);
  const currents = readCurrents(join(root, 'runner'));
  const order = orderReader(env);
  const section = programmesSection({
    goalRows: goalsOf({ goals: programsGoals({ home: programsHome(env) }), currents, alive, order }),
    programmes: localProgrammes(programsHome(env)),
    priority: (name) => readProgrammePriority(name, { home: programsHome(env) }),
    order,
  });
  section.programmes = section.programmes.filter((group) => !archiveCompleted({ programme: group.programme, home: programsHome(env) }));
  section.dormant = section.programmes.filter((group) => group.dormant).length;
  section.active = section.programmes.length - section.dormant;
  return { section, homes: {} };
}

/* ----------------------------------------------------------------- collect */

/**
 * Everything the page shows, in one object: one key per section, plus what the
 * caches did and whatever could not be read.
 *
 * Goals come from `~/mc/programs/` (`programsGoals`); open PRs come from
 * `prs.json` with their age said out loud. `fresh: true` (`--fresh`, `mc prs`) asks GitHub for all
 * of them; `fresh: 'stale'` — the page at a terminal — asks only when the
 * cache is older than `PRS_STALE_SECONDS`, and only the repositories the
 * runner's backoff (`github.json`) does not hold. `--offline` skips the fetch
 * of `origin/main` (ruling 20).
 */
export async function collectPage({
  env = process.env,
  now = new Date(),
  repos = defaultRepos(env),
  fresh = false,
  offline = false,
  git = runGit,
  run = (cmd, args) => spawnSync(cmd, args, { encoding: 'utf8' }),
  exec = execAsync,
  alive = pidAlive,
  laneCount = readLaneCount,
  cache = { loadPrs, savePrs, mergePrs },
  // `~/mc/runner/github.json`, for `fresh: 'stale'`: a repository the runner
  // is backing off from is not asked by the page either — every ask at a
  // locked keychain left a modal behind (2026-09-20).
  githubState = null,
  merges = runningMerges,
  // The checkout mc itself runs from, or null. Injected so a test never reads
  // the real one.
  checkout = mcCheckout(),
  // Injected so that no test reads the real file; an env without HOME means none is read.
  claudeSettings = () => (env.HOME ? readClaudeSettings(claudeSettingsPath(env.HOME)) : null),
  // The drift of the other tools' hook files (those of an installed tool that declares `HOOKS`); injected for the same reason.
  otherHooksDrift = () => (env.HOME
    ? hookTargetsDrift(hookTargets({ env, home: env.HOME }).filter((target) => !target.spec.always), (path) => readClaudeSettings(path))
    : null),
  // The current statfs measurement; injectable for the same real collection
  // path used by the page without depending on this machine's free space.
  diskFreeBytes = undefined,
  // The dev-server pool (dev-pool.js): injected so a test names its own main slot.
  pool = (args) => readPool(args),
  // MAINTENANCE's readers by source id (page-maintenance.js): a test replaces one to make its read fail.
  maintenanceReaders = {},
  // The views that are open. A source only the operations or the maintenance view draws is read when its view is;
  // `mc --json` asks for both and holds everything.
  views = { operations: true, maintenance: true },
} = {}) {
  const forOperations = views.operations === true;
  const forMaintenance = views.maintenance === true;
  const root = workRoot(env);
  // mc's own home — the gate locks, lanes.json, the dependency and nightly
  // readings — from the same `env`: a reader left on its default read the
  // machine's real home, and a test saw a live merge round as its own
  // (2026-10-10, 2026-10-11).
  const home = mcHome(env);
  const notes = [];
  const present = repos.filter((repo) => existsSync(gitDirOf(repo)));

  let fetched = false;
  if (!offline) {
    const results = await Promise.all(present.map((repo) => exec('git', ['-C', repo.path, 'fetch', '-q', 'origin'])
      .then((r) => { if (!r.ok) notes.push(`${repo.name}: git fetch failed`); return r.ok; })));
    fetched = present.length === 0 || results.some(Boolean);
  }

  let prs = { prs: [], fetched: null, age_seconds: null };
  const askGithub = async (targets) => {
    const asked = [];
    const answered = [];
    await Promise.all(targets.map((repo) => exec('gh', PR_LIST_ARGS, { cwd: repo.path }).then((r) => {
      try {
        if (r.ok) { asked.push(...JSON.parse(r.stdout).map((pr) => ({ repo: repo.name, ...pr }))); answered.push(repo.name); }
        else notes.push(`${repo.name}: gh pr list failed`);
      } catch { notes.push(`${repo.name}: gh pr list unreadable`); }
    })));
    return { asked, answered };
  };
  // Whether this collect went to GitHub, so a page that keeps asking on a
  // timer can hold off after a failed ask as well as after a good one.
  let askedGithub = fresh === true;
  const cached = fresh === 'stale' && !offline ? cache.loadPrs({ root, now }) : null;
  const stale = cached && (cached.age_seconds == null || cached.age_seconds >= PRS_STALE_SECONDS);
  if (fresh === true) {
    const { asked } = await askGithub(present);
    prs = cache.savePrs({ root, prs: asked, now });
  } else if (stale) {
    // Only what the runner is not backing off from; a held repository keeps
    // the entries it had, and the age says how old the list is.
    const held = githubState ?? readJson(join(root, 'runner', GITHUB_STATE)) ?? {};
    const targets = present.filter((repo) => !held[repo.name] || mayAsk(held[repo.name], now));
    const { asked, answered } = await askGithub(targets);
    askedGithub = targets.length > 0;
    prs = (answered.length ? (cache.mergePrs || mergePrs)({ root, repos: answered, prs: asked, now }) : null) || cached;
    if (answered.length < present.length) {
      const missing = present.map((repo) => repo.name).filter((name) => !answered.includes(name));
      notes.push(`PRs for ${missing.join(', ')} from cache — GitHub not answering or held back`);
    }
  } else if (cached) {
    prs = cached;
  } else {
    prs = cache.loadPrs({ root, now });
    notes.push(prs.fetched
      ? `PRs from cache, ${ageWords(prs.age_seconds)} old — --fresh asks GitHub`
      : 'no PR cache yet — --fresh asks GitHub and fills it');
  }

  let tsv = '';
  try { tsv = readFileSync(join(root, 'runner', 'log', 'runs.tsv'), 'utf8'); } catch { notes.push('no runner/log/runs.tsv'); }
  // Read once with the current header, so each row keeps its `model` for pricing (landed.js) and intake shares the parse.
  const allRunRows = readRunRows(tsv);
  const daySince = now.getTime() - DAY_MS;
  const rows = allRunRows.filter((row) => Date.parse(row.ts) >= daySince);
  const live = liveAreas(run);

  const stop = existsSync(join(root, 'runner', 'STOP'));
  const queuedForMerge = queueEntries(readJson(mergesPath(root)));
  const goals = programsGoals({ home: programsHome(env) });

  // RUNNER draws one row per lane, and the drain line counts them.
  const laneSetting = laneCount({ root: home, repos: present.length });
  const runnerFile = readJson(join(root, 'runner', 'runner.json'));
  const currents = readCurrents(join(root, 'runner'));
  const deployAttempt = lastAttempt(env);
  const recordedDeploy = lastDeploy(env);
  const runner = runnerSection({
    runner: runnerFile,
    currents,
    stop,
    stopText: stop ? readText(join(root, 'runner', 'STOP')) : null,
    rows,
    // The repositories this machine has a checkout of; the lanes are the
    // total `mc run lanes` set, across all of them.
    repos: present.map((repo) => repo.name),
    lanes: laneSetting,
    cloud: readCloudConfig(),
    github: readJson(join(root, 'runner', GITHUB_STATE)),
    disk: readJson(join(root, 'runner', RUNNER_DISK)),
    memory: readJson(join(root, 'runner', RUNNER_MEMORY)),
    pressure: diskSummary({ path: runnerScratchDir(env), stateDir: join(root, 'runner'), read: (path) => readText(path), freeBytes: diskFreeBytes, nowMs: now.getTime(), cleanup: liveCleanup(root, { read: (path) => readText(path), alive }) }),
    // Local records only: deployment, its matching progress snapshot, and
    // the version the helper's last collect cached.
    deploy: recordedDeploy,
    evaluation: evaluationFor(recordedDeploy, env),
    attempt: deployAttempt,
    progress: readDeployProgress(deployAttempt, env),
    live: readLiveVersion(env, now),
    // A preparation in flight (or finished, waiting for `mc deploy`), and the
    // gate rounds whose process died without an end — settled as interrupted
    // here, so the log says so too.
    preparation: readPreparation(root),
    standing: readStandingDeploy(root),
    interrupted: settleInterruptedRounds({ root: home, alive, now }),
    checking: attemptInFlight(env, { alive }),
    now,
    alive,
  });
  const sessions = sessionsSection({
    foreground: readForeground(join(root, 'runner', 'foreground')),
    live,
    now,
    alive,
  });

  const roundsNow = merges({ root: home, repos: present, alive, now });
  const mergesNow = mergesSection({
    landing: roundsNow, queued: queuedForMerge, prs: prs.prs, now,
    repos: repos.map((repo) => repo.name),
    pauses: mergePauses({ repos: present, rounds: roundsNow, env, root: home, now, alive }),
    merger: readMerger({ root, alive }), history: readRounds({ root: home, lists: false }).rounds,
    alive, goals, recoverySessions: runner.sessions,
  });
  const records = recordReader(env);
  const order = records.order;
  const programmes = programmesSection({
    programmeSessions: sessions.programme_sessions,
    sessionStrays: sessions.strays,
    goalRows: goalsOf({ goals, currents, alive, order, deskItem: goal => readGoalDeskItem(goal, { env }) }),
    programmes: localProgrammes(programsHome(env)),
    priority: (name) => readProgrammePriority(name, { home: programsHome(env) }),
    order,
    strays: forMaintenance ? readStrays(root, { git }) : [],
  });
  const nightlyMissing = [];
  const worktrees = Object.fromEntries(present.map((repo) => [
    repo.name, parseWorktrees(git(repo.path, ['worktree', 'list', '--porcelain'])),
  ]));
  const pulls = prsSection({
    prs: prs.prs, worktrees, root, merges: mergesNow, fetched: prs.fetched, ageSeconds: prs.age_seconds, now,
  });
  attachPrs({ programmes, runner, pulls });
  const archiveItems = listDeskItems({ env });
  for (const group of programmes.programmes) {
    group.archive = archiveStatus({ programme: group.programme, home: programsHome(env), root, items: archiveItems, env });
  }
  programmes.programmes = programmes.programmes.filter((group) => !archiveCompleted({
    programme: group.programme, home: programsHome(env),
  }));
  // A PR attached before completion filtering now belongs to the existing
  // outside-goal rows, not to an invisible programme frame.
  const visible = new Set(programmes.programmes.map((group) => group.programme));
  for (const pr of pulls.items) if (pr.programme && !visible.has(pr.programme)) pr.programme = null;
  programmes.dormant = programmes.programmes.filter((group) => group.dormant).length;
  programmes.active = programmes.programmes.length - programmes.dormant;
  const horizons = horizonsSection({ programmes, found: records.found, env });

  // The maintenance view's header rows say both, as the operations view does.
  const forProviders = forOperations || forMaintenance;
  let providerPriority = forProviders ? 'auto' : null;
  try { if (forProviders) providerPriority = readModels(env).providerPriority; } catch (error) { notes.push(`provider priority unreadable (${error.message})`); }

  const page = {
    runner,
    billing: forProviders ? billingStatus({ capacity: readCapacity({ root: join(root, 'runner') }), state: readBillingState({ root: join(root, 'runner') }), api: readBillingApi({ root: join(root, 'runner') }), now }) : null,
    // The header's short form of the providers: how much of each plan is used.
    provider_use: providerUse({ capacity: readCapacity({ root: join(root, 'runner') }), now }),
    providerPriority,
    // What waits for Martin, as the last sync left it: file reads only, no sync and no lock (page-desk.js).
    desk: readPageDesk({ env, home: programsHome(env), now }),
    sessions,
    // File reads and a signal 0 per server; one `git branch` per worktree.
    dev: !forOperations ? null : devSection({
      ...pool({ env, alive }),
      now,
      alive,
      env,
      branchOf: (worktree) => (worktree ? (git(worktree, ['branch', '--show-current']) || '').trim() || null : null),
    }),
    merges: mergesNow,
    prs: pulls,
    checks: (() => {
      const checks = checksSection({
        repos: present.map((repo) => {
          let nightly = null;
          if (forMaintenance) try { nightly = nightlyReading(repo.path, { root: home }); } catch { nightlyMissing.push(repo.name); notes.push(`${repo.name}: nightly history unreadable`); }
          return { name: repo.name, nightly, deps: forMaintenance ? loadSaved(repo.name, home) : null };
        }),
        now,
      });
      const move = forOperations ? moveSection(home, notes) : null;
      return { ...checks, main_mend: repos.map((repo) => ({ repo: repo.name, ...mainMendReading({ root, repo: repo.name }) })), deploy_mend: deployMendPage(root), ...(move ? { move } : {}) };
    })(),
    // File reads only, as the rest of the page: the runtime is never asked.
    docker: !forOperations ? null : dockerSection({ state: readJson(statePath(home)), now, alive }),
    // What landed in the last 24 hours and what each goal took (landed.js).
    landed: !forOperations ? null : landedSection({ rows: allRunRows, now }),
    // The interactive sessions' cost, from the tools' own transcripts (desk-cost.js).
    desk_cost: !forOperations ? null : readDeskCost({ root, claudeDir: claudeHome(env), codexDir: codexHome(env), agyDir: agyBrainDir(env), now, read: readText }),
    intake: !(forOperations || forMaintenance) ? null : intakeSection({ runs: allRunRows, digests: readDigests(env), proposals: listAllProposals(env).map((p) => p.file).sort(), intakeFiles: directFiles(intakeDir(env)), now }),
    // MAINTENANCE's one row per source, filled in below once the rest of the page is read (page-maintenance.js).
    maintenance: null,
    programmes,
    horizons,
    // File reads only, as DEPLOY's are: the page never runs a read.
    language: languageState(env),
    mc: !forOperations ? null : mcSection({
      process: runner.process,
      commit: runnerFile?.commit ?? null,
      pid: runnerFile?.pid ?? null,
      predecessor: runnerFile?.predecessor?.pid && alive(runnerFile.predecessor.pid)
        ? {
          pid: runnerFile.predecessor.pid,
          steps: runner.sessions.filter((session) => session.pid === runnerFile.predecessor.pid).map((session) => session.name).filter(Boolean),
          // The full runs it measures, from the claim file it wrote: a
          // predecessor that holds only a run has no lane file.
          runs: liveClaims({ root: home, alive, kind: 'all' }).filter((claim) => claim.pid === runnerFile.predecessor.pid)
            .map((claim) => ({ repo: claim.repo, sha: claim.sha || null, since: claim.started || null, ...(claim.kind ? { kind: claim.kind } : {}) })),
        }
        : null,
      ...mcReading(checkout, runnerFile?.commit ?? null, git),
      // File reads and a signal 0, as the rest of the page: no network.
      processes: [
        (() => { const m = readMerger({ root }); return m ? { name: 'merger', pid: m.pid, commit: m.commit || null } : null; })(),
        (() => { const w = watcherState({ root: home }); return w.running ? { name: 'repo watch', pid: w.pid, commit: w.commit } : null; })(),
      ].filter(Boolean),
      hooks: (() => {
        const settings = claudeSettings();
        return [settings ? hookDrift(hookRegistration(settings)) : null, otherHooksDrift()].filter(Boolean).join('; ') || null;
      })(),
      updateText: readText(join(root, 'runner', 'UPDATE')),
      drain: drainState({
        paths: controlPaths(root),
        read: readText,
        list: (dir) => { try { return readdirSync(dir); } catch { return []; } },
        now,
        lanes: laneSetting.lanes,
      }),
      now,
    }),
    caches: {
      fresh, offline, fetched, prs: { fetched: prs.fetched, age_seconds: prs.age_seconds, count: prs.prs.length, asked: askedGithub },
    },
    notes,
  };
  if (forMaintenance) page.maintenance = maintenanceSection({
    readers: {
      feedback: () => suggestionReading({ env }),
      proposals: () => proposalsReading({ areas: readProposals({ env }), now }),
      lessons: () => lessonsReading({ lessons: readLessons({ env }), now }),
      errors: () => errorsReading({ intake: page.intake }),
      tests: () => testsReading({ checks: page.checks, missing: nightlyMissing }),
      deps: () => depsReading({ checks: page.checks }),
      intake: () => intakeReading({ files: readIntakeFiles({ dir: intakeDir(env) }), now }),
      areas: () => areasReading({ ...readAreaPages({ repos: present }), now }),
      strays: () => straysReading({ items: maintenanceItems(page) }),
      ...maintenanceReaders,
    },
  });
  return page;
}

function readText(path) {
  try { return readFileSync(path, 'utf8'); } catch { return null; }
}

/**
 * The checkout's HEAD, `origin/main`, and how many commits `origin/main` is
 * past `base` — the runner's own commit, or HEAD when it never said. The page
 * has fetched by now (memoro-cli's clone is one of its repositories), so this
 * is three local reads.
 */
function mcReading(checkout, base, git) {
  if (!checkout) return { head: null, main: null, behind: null };
  const head = git(checkout, ['rev-parse', '--short', 'HEAD']);
  const main = git(checkout, ['rev-parse', '--short', 'origin/main']);
  const count = main ? git(checkout, ['rev-list', '--count', `${base || 'HEAD'}..origin/main`]) : null;
  return { head, main, behind: count != null && /^\d+$/u.test(count) ? Number(count) : null };
}

/** Direct files only: archive directories and nested files are not pending intake. */
function directFiles(dir) {
  try { return readdirSync(dir, { withFileTypes: true }).filter(entry => entry.isFile()).map(entry => entry.name); } catch { return []; }
}

/** The open deploy repair as the page shows it: its state, its reading line and, when it waits on Martin, why. */
function deployMendPage(root) {
  const reading = deployMendReading({ root });
  const entry = reading.entry;
  return { error: reading.error, state: entry?.state || null, line: deployMendLine(entry), reason: entry?.reason || null, session_log: entry?.session_log || null };
}
