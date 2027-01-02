/**
 * `mc deploy` — the one door through which memoro's `main` reaches production.
 *
 * The deploy itself is memoro's: `npm run deploy` (`scripts/deploy.mjs`, its
 * seventeen steps ending in *Verify live version*) is the whole of it, and
 * nothing here reimplements a step of it or edits it. What this verb adds is
 * what is around it — the reading before, the gate that measures the commit,
 * and the process it runs in after. It hands the script one thing:
 * `MEMORO_DEPLOY_SKIP_REMOTE_PREFLIGHT=1`, always, because the commit was
 * chosen and measured here, and the script's own fast-forward to the remote
 * main would ship another.
 *
 * Typing `mc deploy` is the decision (Martin, 2026-11-15: whoever types deploy
 * wants it): it asks nothing and needs no terminal, so it runs from a session's
 * shell as well as from a person's. Once the reading is printed and the gate
 * has passed, the deployer starts. `--dry-run` is the reading and ships
 * nothing. The runner never calls this and no role tells a session to: with
 * `MC_HEADLESS=1` it refuses before it reads anything (an unattended session
 * has nobody who typed the deploy), the reading and `--follow` excepted.
 *
 * What ships is the version `production` holds, or with `--from-main` main's
 * newest, moved there first (`move.js`). Tested and not live it ships at once;
 * otherwise, or with a move in progress, the deploy stands on a move and ships
 * what it makes (`deploy-standing.js`). `--move` moves main and ships nothing. A red suite or rehearsal is repaired on
 * `production` and run again. Production never moves backwards.
 *
 * Before it ships that commit is measured twice (`deploy-gate.js`): a full
 * run of exactly it from the history — one is started and followed when there
 * is none — and the suites memoro's `.mc/test.json` declares as gates, run
 * against a local server of it: the shared checkout is placed at it, detached,
 * and every ensure pins and never follows main. A red or stalled
 * run, a failed suite or one that cannot run refuses, naming what and the last
 * lines; a suite declared `gate: false` is not run and is never a refusal.
 * Nothing goes past a red. Both results are in the row (`full_commit`,
 * `full_verdict`, `suites`). The merge is never held by any of it.
 *
 * Where the script runs is mc's to decide, and it is always a worktree that is
 * `main`: the one where `main` is checked out — git allows one — or one mc
 * makes and keeps under `~/.memoro/mc/deploy/memoro` when nobody has `main`
 * out. It is put at the commit that was measured by the deployer before the
 * script runs — fast-forwarded to it when behind, and in mc's own worktree reset
 * back to it (`git reset --keep`) when it stands past it — and the row names the
 * sha that shipped; a dirty or diverged `main` is a refused row naming the path — except
 * that in mc's own worktree, where nobody works, files git does not know are
 * removed rather than refused (`strayPaths`). `~/memoro` stays what it always
 * was for the reads — only the spawn's cwd moved (ruling 16, 2026-09-06: two
 * deploys had failed at *Deploy source preflight* because the verb spawned the
 * script in whatever branch `~/memoro` happened to be on).
 *
 * Once admitted the deploy is its own process — the deployer, `ship` in
 * `deploy-run.js`, detached, its output in `~/mc/runner/log/deploy.log` — and
 * the terminal that typed it only watches it (`followDeploy`): ^C stops the
 * watching, not the deploy, and `mc deploy --follow` watches again (ruling 30,
 * 2026-10-09). It takes no repository lease. A merge round holds the lease for
 * its whole gate, and until then a deploy waited up to eight minutes for that
 * window and gave up with exit 3; but a merge landing on `origin/main` changes nothing the build
 * sees (ruling 26). What it does wait for is the gate round in flight, and
 * the merger starts none while it runs (`waitForGate`, 2026-10-10): beside a
 * merge round the build swapped for 26 minutes. There is no queue: what keeps two deploys apart is the
 * record — a `running` row whose process is alive (`runningDeploy`,
 * deploys.js) is a deploy in progress, and a second one is refused with its
 * sha and start time. The check and the new row are one step under the
 * register's lock, which is held for milliseconds and by no merge round.
 *
 * The record (`deploys.js`) is written around the spawn rather than after it:
 * the row exists, saying `running`, before `npm run deploy` is started, and is
 * completed however it ends. A deploy that never came back is then a row that
 * says so instead of a silence somebody has to reconstruct from
 * `/admin/deploy/logs`. A refusal — a red gate, a deploy already
 * running — is a row too: it is a deploy somebody meant to make.
 *
 * Every process boundary is on `deps` — git, the spawn, the
 * deployer, the version fetch — so the whole verb runs in a test with nothing
 * real behind it (`startDeployer` running `ship` in the test's own process).
 * The record is the exception, and deliberately so: it is what this verb
 * exists to leave behind, `env` is already the seam that points it at a
 * throwaway directory, and a faked writer would only prove that the fake was
 * called.
 *
 * Exit codes: 0 for a deploy verified, `--dry-run`, or `--follow` with none
 * running; 1 for a deploy that failed, a deploy already running or a
 * repository this machine has no checkout of, a refusal by the gate or a
 * headless session; 2 for a bad argument; 130 when the watching was stopped and the deploy goes on. Run in
 * this process (a test), the script's own exit code.
 */
import { spawn, spawnSync } from 'node:child_process';
import { closeSync, mkdirSync, openSync, readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { stripAnsi } from '../../lib/prompt.js';
import { defaultRepos } from '../brief-collect.js';
import {
  DEPLOYED, deployLogPath, FAILED, lastDeploy as lastDeployRow, readDeploys, recordEnd, recordPid, recordRefusal, recordStart, REFUSED, takenBackShas,
  runningDeploy, versionCells, withDeploysLock,
} from '../deploys.js';
import { randomUUID } from 'node:crypto';
import { attemptInFlight, checkWords, takeBeforeReading } from '../deploy-check.js';
import { evaluationFor } from '../deploy-evaluation.js';
import { stampedCommit } from '../same-commit.js';
import { DEPLOY_MODE, holdName } from '../await-deploy.js';
import { branchNamed, openBranchPr, pinNote } from '../deploy-branch.js';
import { deployProgress } from '../deploy-progress.js';
import { claimsOf, recordedGroupState } from '../full-run-claim.js';
import {
  classifyStop, closeInterrupted, deployMendLine, deployMendReading, FINISHED, gateStopCode, readDeployMends, requestDeployRepair,
} from '../deploy-repair.js';
import {
  deployWorktreePath, isOwnWorktree, leftoverStamps, placeWorktree, STAMP_FILES, strayLines, strayPaths, takeHolder, deployAlso, worktreeState,
} from '../deploy-worktree.js';
import { fullRunVerdict, gateRecord, measureGate, reds, suiteLines, suiteWords, withMendsNow } from '../deploy-gate.js';
import { outputRoot, settleOutputs } from '../gate-output.js';
import { FINISHED as MAIN_FINISHED, readMainMends, requestMainRepair } from '../main-repair.js';
import { detailsOfRun } from '../red-explanation.js';
import {
  archivePreparationStop, preparationDetails, preparationLogPath, preparationServes, preparationState, patchPreparation, readPreparation, recordLogPath, STAGE_WORDS,
  writePreparation, rehearsalStands,
} from '../deploy-prepare.js';
import {
  addKnownScheduleError, bindRehearsal, COULD_NOT_RUN, GREEN, keepBookmarks, missingStagingKeys,
  outcomeLine, readRehearsal, RED, rehearsalStandsDown, rehearsalSuite, switchRehearsal,
} from '../rehearsal.js';
import { mcDiskPressure } from '../disk-admission.js';
import { POLL_MS as DISK_POLL_MS } from '../disk-pressure.js';
import { BUILD_LANE, releaseGateLock, runningRounds, takeGateLock } from '../gate-lock.js';
import { mainWorktree, tryGit } from '../git.js';
import { baseUrl } from '../helper-collect.js';
import { processAlive } from '../lease-owner.js';
import { linuxIdentityStatus, readLinuxIdentity } from '../linux-runner-service.js';
import { languageState as readLanguageState, liveRun } from '../language-runs.js';
import { installedScript, readMerger } from '../merger.js';
import { nightlyReading, readNightlyHistory } from '../nightly-history.js';
import { takeBackCells, takeBackLines, takeBackReading } from '../take-back.js';
import { mcHome, workRoot } from '../paths.js';
import { realLock } from '../runner-lock.js';
import { wakeRunner } from '../run-control.js';
import { currentHolder } from '../repo-lease.js';
import { removeShippedChecks } from '../release-checks.js';
import {
  followStanding, readStanding, redOf, standAgain, standingActive, standOnMove, withdrawStanding,
} from '../deploy-standing.js';
import { closeDeployCycle, deployRed, moveNext, movePicks, startMove } from '../move.js';
import { isTested, MOVE_REPO, MOVE_RUNS, openMove, readMoves, withMoveVerdicts } from '../move-record.js';
import { productionHold } from '../production-hold.js';
import { readProductionRepairs } from '../production-repair.js';
import { pushProduction } from '../production-branch.js';
import { PRODUCTION_BRANCH } from '../production-name.js';
import { ghCommand } from './publish.js';
import { run as mergeRun } from './merge.js';
import { scanArgs } from './flags.js';
import { parseTakeBackArgs, runTakeBack } from './deploy-take-back.js';
import { commandUsage } from '../command-help.js';
import { tagControl, prepareTag, releaseBusy } from '../release-tag.js';
import { tagMode } from '../release-switch.js';

export {
  deployWorktreePath, isOwnWorktree, leftoverStamps, STAMP_FILES, strayPaths, worktreeState,
} from '../deploy-worktree.js';

/** The repository this verb is about. It takes no argument and never will:
 * memoro-cli is not deployed, it is installed. */
export const REPO = 'memoro';

const short = (sha) => (sha ? String(sha).slice(0, 7) : null);
// The commit a live version names. A deploy that stamps pins into its tree is
// verified as `<sha>-dirty`; the commit it was built from is the sha before it.
// `stampedCommit` (same-commit.js) is the one reading, shared with mc asc build.
const liveCommitOf = (ref) => (ref ? stampedCommit(ref).sha : ref);

const ACCEPT_RED_GONE = '--accept-red is gone: only a green version ships. mc deploy tests and repairs what production holds first';
const DROP_RELEASE_GONE = 'there is no release branch to drop — mc deploy --stop-preparation "<reason>" withdraws a standing deploy';

export function parseDeployArgs(argv) {
  // `mc deploy take-back …` is a verb of its own (deploy-take-back.js); `mc deploy` itself gains no flag.
  if (argv[0] === 'take-back') {
    const parsed = parseTakeBackArgs(argv.slice(1));
    const opts = { dryRun: Boolean(parsed.dryRun), json: Boolean(parsed.json), follow: false };
    return parsed.error ? { ...opts, error: parsed.error } : { ...opts, takeBack: parsed };
  }
  if (argv.some((arg) => arg === '--accept-red' || arg.startsWith('--accept-red='))) {
    return { dryRun: false, json: false, follow: false, error: ACCEPT_RED_GONE };
  }
  if (argv.some((arg) => arg === '--drop-release' || arg.startsWith('--drop-release='))) return { dryRun: false, json: false, follow: false, error: DROP_RELEASE_GONE };
  const scanned = scanArgs(argv, {
    booleans: ['--dry-run', '--json', '--follow', '--rehearse', '--from-main', '--move'],
    strictValues: ['--stop-preparation', '--without-rehearsal', '--known-schedule-error', '--reason', '--rehearsal'],
  });
  const opts = { dryRun: false, json: false, follow: false };
  if (scanned.error) return { ...opts, error: scanned.error };
  if (scanned.positional.length) {
    return { ...opts, error: `mc deploy takes no arguments (${scanned.positional[0]}) — it deploys memoro's production, and nothing else` };
  }
  const stopping = scanned.flags['stop-preparation'];
  const without = scanned.flags['without-rehearsal'];
  const known = scanned.flags['known-schedule-error'];
  const reason = scanned.flags.reason;
  const rehearseOnly = scanned.flags.rehearse;
  const switched = scanned.flags.rehearsal;
  if (switched !== null) {
    const off = switched === 'off';
    if ((!off && switched !== 'on') || off !== Boolean(reason?.trim()) || rehearseOnly || scanned.flags['dry-run'] || scanned.flags.follow
      || scanned.flags.json || [stopping, without, known].some((flag) => flag !== null)) {
      return { ...opts, error: '--rehearsal takes on, or off with --reason "<why>", and no other flag' };
    }
    return { ...opts, rehearsal: { on: !off, reason: off ? reason.trim() : null } };
  }
  // `--reason` belongs to `--known-schedule-error` and `--rehearsal off`; alone it is not a flag of this verb.
  if (known === null && reason !== null) return { ...opts, error: 'unknown flag: --reason' };
  if (known !== null) {
    if (!known?.trim() || !reason?.trim() || rehearseOnly || scanned.flags['dry-run'] || scanned.flags.follow || scanned.flags.json
      || [stopping, without].some((flag) => flag !== null)) {
      return { ...opts, error: '--known-schedule-error "<schedule>: <task>" needs --reason "<why>" and takes no other flag' };
    }
    return { ...opts, knownScheduleError: { name: known.trim(), reason: reason.trim() } };
  }
  if ((rehearseOnly || without !== null) && (stopping !== null || scanned.flags.follow || scanned.flags['dry-run'])) {
    return { ...opts, error: '--rehearse and --without-rehearsal cannot be combined with --dry-run, --follow or --stop-preparation' };
  }
  if (without !== null && (rehearseOnly || !without.trim())) {
    return { ...opts, error: '--without-rehearsal needs a reason and cannot be combined with --rehearse' };
  }
  if (stopping !== null && (!stopping.trim()
    || scanned.flags.follow || scanned.flags['dry-run'] || scanned.flags.json)) {
    return { ...opts, error: '--stop-preparation needs a reason and takes no other flag' };
  }
  const fromMain = scanned.flags['from-main'];
  if (fromMain && (rehearseOnly || stopping !== null || scanned.flags.follow)) {
    return { ...opts, error: '--from-main cannot be combined with --rehearse, --follow or --stop-preparation' };
  }
  if (scanned.flags.move) {
    return fromMain || rehearseOnly || stopping !== null || without !== null || scanned.flags.follow || scanned.flags['dry-run'] || scanned.flags.json
      ? { ...opts, error: '--move moves main to production, ships nothing and takes no other flag' } : { ...opts, move: true, fromMain: true };
  }
  if (stopping !== null) return { ...opts, stopPreparation: stopping.trim() };
  return {
    dryRun: scanned.flags['dry-run'], json: scanned.flags.json, follow: scanned.flags.follow,
    ...(rehearseOnly ? { rehearseOnly: true } : {}),
    ...(fromMain ? { fromMain: true } : {}),
    ...(without === null ? {} : { withoutRehearsal: without.trim() }),
  };
}

export function usage() {
  return commandUsage('deploy');
}

/** `GET /api/version` — what production says it is, public and uncached. */
async function fetchVersionDefault(env = process.env) {
  try {
    const response = await fetch(`${baseUrl(env)}/api/version`, {
      cache: 'no-store',
      headers: { 'Cache-Control': 'no-store' },
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) return null;
    return await response.json();
  } catch { return null; }
}

/** What a person or a closing terminal sends a deploy that should stop. */
const STOP_SIGNALS = ['SIGINT', 'SIGHUP', 'SIGTERM'];

/** What `mc deploy` always hands `scripts/deploy.mjs`: do not fast-forward to origin/main (the script's own switch). */
export const SKIP_REMOTE_PREFLIGHT = 'MEMORO_DEPLOY_SKIP_REMOTE_PREFLIGHT';

export function spawnDeployDefault({
  cwd, env, onOutput, stdout = process.stdout, stderr = process.stderr, signals = process,
  spawnProcess = spawn,
}) {
  return new Promise((resolve) => {
    // The environment goes through as the caller has it — MEMORO_DEPLOY_CONTAINERS and
    // wrangler's own variables are the caller's to set, not mc's to invent — with one
    // addition: MEMORO_DEPLOY_SKIP_REMOTE_PREFLIGHT=1, always. The script's remote main
    // preflight (`ensureUpToDateWithOrigin`: fetch, then fast-forward to origin/main)
    // is then skipped — it would ship the tip instead of the commit mc measured and
    // placed the worktree at. The clean-tree check still runs, and `ship` checks that
    // HEAD is the measured commit before the spawn (`moved`).
    //
    // stdout and stderr are piped rather than inherited so the row can say
    // which step it stopped at and what version was verified — every chunk is
    // echoed straight on, so the person still watches the script's own
    // seventeen steps as they happen. The cost is that the child sees a pipe
    // and not a terminal, so a tool that draws a progress bar only for a TTY
    // prints plain lines instead. stdin stays inherited: `deploy.mjs` asks
    // nothing, but wrangler's own login flow might.
    const child = spawnProcess('npm', ['run', 'deploy'], { cwd, env: { ...env, [SKIP_REMOTE_PREFLIGHT]: '1' }, stdio: ['inherit', 'pipe', 'pipe'] });
    const tee = (stream, sink) => {
      if (!stream) return;
      stream.setEncoding('utf8');
      stream.on('data', (chunk) => { sink.write(chunk); onOutput?.(chunk); });
    };
    tee(child.stdout, stdout);
    tee(child.stderr, stderr);

    // ^C, a closed terminal or a kill must not take mc down before the script:
    // the script needs the time to stop wrangler and restore its stamps, and
    // the row needs completing after it. Until 2026-10-06 mc died with the
    // signal; the row stayed `running`, the stamps stayed in the tree, and the
    // next mc deploy refused that tree as dirty. So mc waits, and passes the
    // signal on as SIGTERM — npm hands that to deploy.mjs, which says what
    // production runs and exits. A second ^C is passed on too: the script
    // takes that as "quit now" and still restores the stamps first.
    let interrupted = null;
    const ignoreWriteErrors = () => {};
    const onStop = (signal) => {
      if (!interrupted) {
        interrupted = signal;
        try {
          stderr.write(`\nmc: ${signal} — stopping the deploy; waiting for it to restore its stamps and say what production runs\n`);
        } catch { /* the terminal is gone */ }
      }
      try { child.kill('SIGTERM'); } catch { /* already gone */ }
    };
    for (const signal of STOP_SIGNALS) signals.on(signal, onStop);
    for (const sink of [stdout, stderr]) sink.on?.('error', ignoreWriteErrors);

    let settled = false;
    const settle = (result) => {
      if (settled) return;
      settled = true;
      for (const signal of STOP_SIGNALS) signals.off(signal, onStop);
      for (const sink of [stdout, stderr]) sink.off?.('error', ignoreWriteErrors);
      resolve({ ...result, interrupted });
    };
    child.on('error', (error) => settle({ code: 127, error: error?.message || String(error) }));
    // `close` rather than `exit`: it fires once the piped streams are drained,
    // so the last step header is in hand before the row is completed.
    child.on('close', (code, signal) => settle({ code: signal ? 1 : (code ?? 1), signal: signal || null }));
  });
}

/** How much of the script's chatter is kept. Everything the row needs — the
 * last step header, the verified version, the failure — is at the end of it,
 * and a container build can print megabytes before that. */
const OUTPUT_TAIL = 256 * 1024;

/**
 * What `deploy.mjs` said, in the four things the row keeps.
 *
 * The lines, read from `scripts/deploy.mjs` on 2026-09-04 and matched after
 * the colours are stripped:
 *   `▸ <label>`                                     — `step()`, its 17 headers
 *   `Live /api/version verified: build <n> · <sha>` — `verifyLiveVersion()`
 *   `✓ Deploy complete build <n> · <sha>`           — the success banner
 *   `✗ Deploy failed` + the message beneath it      — the catch at the end
 *
 * And, from 2026-10-05, the summary the script prints under `✗ Deploy failed`
 * and the retries it made on the way:
 *   `Production <what production runs now>`        — e.g. `unchanged — …`
 *   `Cause <why, and whether a rerun helps>`
 *   `↻ <wrangler call> failed after …`             — one per retry
 * And, from 2026-11-09, the last line of a deploy that made a change of its own
 * on a branch (`deploy-branch.js`):
 *   `Deploy branch: <branch>`                      — pushed; `ship` opens its pull request
 * And, from 2026-11-15, the Worker versions of the deploy, printed as they are
 * known and repeated in the closing block (the last one of a kind and a Worker
 * wins), one for each Worker, `memoro` and `memoro-tail`:
 *   `Worker version before: <worker> <id>`         — the version live before the deploy
 *   `Worker version made: <worker> <id>`           — the version the deploy made; none
 *                                                    for a Worker it did not change
 *   `… <worker> missing — <why>`                   — either, when it is not known
 * Only the summary's lines count, the ones after `✗ Deploy failed`: a retry
 * prints `Production meanwhile: …` too, and a deploy that then went through is
 * not described by it.
 *
 * Tolerant on purpose: every one of them is a line that may not be there —
 * `MEMORO_DEPLOY_SKIP_LIVE_VERSION_VERIFY` removes the verified line, a
 * script that changes its wording removes any of them — and a missing line is
 * an empty cell. A deploy that worked must never be recorded as a failure
 * because mc could not parse the banner it printed.
 */
export function readScriptOutput(text) {
  const lines = stripAnsi(String(text || '')).split('\n').map((line) => line.trim());
  let stoppedAt = '';
  let verified = null;
  let banner = null;
  let failure = '';
  let failed = false;
  let production = '';
  let cause = '';
  let retries = 0;
  const versionLines = new Map();
  const branch = branchNamed(lines);
  lines.forEach((line, index) => {
    // A Worker's version, as the script prints it first and repeats in its
    // closing block: the last line for a kind and a Worker is the one that counts.
    const version = /^Worker version (before|made): (\S+) (?:missing — (.+)|(\S+))$/u.exec(line);
    if (version) { versionLines.set(`${version[1]} ${version[2]}`, { kind: version[1], worker: version[2], why: version[3] || '', id: version[4] || null }); return; }
    const step = /^▸\s+(.+)$/u.exec(line);
    if (step) { stoppedAt = step[1].trim(); return; }
    const live = /^Live \/api\/version verified: build (\d+) · (\S+)$/u.exec(line);
    if (live) { verified = { build: live[1], commit: live[2] }; return; }
    const complete = /^✓ Deploy complete build (\d+) · (\S+)$/u.exec(line);
    if (complete) { banner = { build: complete[1], commit: complete[2] }; return; }
    if (/^↻ /u.test(line)) { retries += 1; return; }
    if (/^✗ Deploy failed$/u.test(line)) {
      failed = true;
      failure = lines.slice(index + 1).find((next) => next) || '';
      return;
    }
    if (!failed) return;
    const prod = /^Production\s+(?!meanwhile:)(.+)$/u.exec(line);
    if (prod) { production = prod[1].trim(); return; }
    const why = /^Cause\s+(.+)$/u.exec(line);
    if (why) cause = why[1].trim();
  });
  return {
    stopped_at: stoppedAt,
    // The build number that shipped: the banner's, or the verified line's when
    // the script fell over between the two.
    build: banner?.build || verified?.build || '',
    // Only what was actually verified against production goes in these two.
    // The banner is what mc stamped, which is a different claim.
    live_commit: verified?.commit || '',
    live_build: verified?.build || '',
    verified: Boolean(verified),
    failure,
    production,
    cause,
    retries,
    branch: branch || '',
    versions: workerVersions(versionLines),
  };
}

/**
 * The Worker versions the script printed, as `--json` and the row carry them:
 * `before` and `made` map a Worker to its version id, or to null when the
 * script said it is missing, and `why` holds one `<worker> before|made: <why>`
 * for each that is. A script that printed no version line says so in `why`, so
 * that an empty cell is never a deploy that printed nothing.
 */
function workerVersions(printed) {
  const versions = { before: {}, made: {}, why: [] };
  for (const { kind, worker, id, why } of printed.values()) {
    versions[kind][worker] = id;
    if (!id) versions.why.push(`${worker} ${kind}: ${why}`);
  }
  if (!printed.size) versions.why.push('not reported by the deploy script');
  return versions;
}

/**
 * The worktree `npm run deploy` will run in, in the order the ruling fixes:
 *
 * 1. wherever `main` is checked out — git allows at most one worktree per
 *    branch, so there is nothing to choose between;
 * 2. otherwise mc's own, made here when `create` is set.
 *
 * Once mc's exists, (1) always finds it and the two cases converge: a
 * `git checkout main` anywhere else is refused by git while it stands, which
 * is the point (Martin, 2026-09-06: *"Jag checkar ut main enbart för att göra
 * deploys"*).
 *
 * `--dry-run` passes `create: false` and gets the path it *would* make, with
 * `absent: true`: the reading says where the deploy would run without making a
 * directory on the way.
 */
export function deploySource({ path, git = tryGit, env = process.env, create = false }) {
  const found = mainWorktree(git(path, ['worktree', 'list', '--porcelain']));
  if (found) return { worktree: found, created: false, absent: false, failed: false };

  const mine = deployWorktreePath(env);
  if (!create) return { worktree: mine, created: false, absent: true, failed: false };

  // `main` exists locally in all but a checkout that has only ever fetched;
  // then the branch is made from `origin/main` in the same call.
  const local = git(path, ['show-ref', '--verify', '--quiet', 'refs/heads/main']) !== null;
  const args = local
    ? ['worktree', 'add', mine, 'main']
    : ['worktree', 'add', '-b', 'main', mine, 'origin/main'];
  const existing = git(mine, ['rev-parse', '--show-toplevel']) === mine;
  if (existing) return { worktree: mine, created: false, absent: false,
    failed: git(mine, local ? ['switch', 'main'] : ['switch', '-c', 'main', 'origin/main']) === null };
  const added = git(path, args);
  if (added === null) return { worktree: mine, created: false, absent: true, failed: true };
  return { worktree: mine, created: true, absent: false, failed: false };
}

/**
 * mc's own deploy worktree, where a version is measured and `npm run deploy`
 * runs on branch `production`. Made detached when it is absent and `create` is
 * set; the deployer puts it on the branch.
 */
export function productionSource({ path, git = tryGit, env = process.env, create = false }) {
  const mine = deployWorktreePath(env);
  if (git(mine, ['rev-parse', '--show-toplevel']) === mine) return { worktree: mine, created: false, absent: false, failed: false };
  if (!create) return { worktree: mine, created: false, absent: true, failed: false };
  mkdirSync(dirname(mine), { recursive: true });
  const added = git(path, ['worktree', 'add', '--detach', mine, 'origin/main']) !== null;
  return { worktree: mine, created: added, absent: !added, failed: !added };
}

/**
 * The reading of what would ship. `production` holds what a move made
 * (`move.js`): what ships is that version, tested and not live, and never main
 * itself. `fromMain` asks about main's newest, which a move takes there first.
 *
 * `version` asks about one version and no other: a standing deploy's, or the
 * same-version retry's. `needs` are commits it must hold. `plan.tip` is main's
 * newest commit, `plan.sha` what ships (what would be tested where nothing does) and
 * `plan.pick` says which it is.
 *
 * Everything it cannot answer is null rather than a guess — a deploy is not
 * the moment to invent a number — and `planLines` says the unknown out loud.
 */
export async function deployPlan({
  path, env = process.env, git = tryGit, fetchVersion = fetchVersionDefault,
  lastDeploy = lastDeployRow, nightly = nightlyReading, offline = false,
  languageState = readLanguageState, history = null, takenBack = takenBackRead,
  moves = () => readMoves({ root: mcHome(env) }), version = '', needs = [], fromMain = false,
}) {
  const fetched = offline ? false : git(path, ['fetch', 'origin', 'main', '--quiet']) !== null;
  if (!offline) git(path, ['fetch', 'origin', PRODUCTION_BRANCH, '--quiet']);
  const tip = git(path, ['rev-parse', '--verify', 'origin/main']);
  if (!tip) return { repo: REPO, path, sha: null, fetched, reason: 'no-checkout' };

  // What is live: the last deployed row's `live_commit` — what production said it ran
  // when that deploy was verified — else the sha it shipped, else what /api/version says.
  const row = lastDeploy(env);
  let last = null;
  if (row) {
    const ref = liveCommitOf(row.live_commit || row.sha);
    last = {
      sha: ref, short: short(ref), build: (row.live_commit ? row.live_build : '') || row.build || null,
      at: row.ended || row.started || null, source: 'deploys.tsv',
      // The check after the deploy (D8): what its row keeps of it, and whether one is running now.
      check: row.check || '', check_at: row.check_at || '', check_why: row.check_why || '',
      checking: !row.check && attemptInFlight(env)?.started === row.started,
      evaluation: evaluationFor(row, env),
      // A take-back row: what it took back (the floor below reads the same record).
      takes_back: row.takes_back || '', takes_back_sha: row.takes_back_sha || '', takes_back_why: row.takes_back_why || '',
    };
  } else {
    const version = await fetchVersion(env);
    if (version?.commit) {
      last = {
        sha: liveCommitOf(version.commit), short: short(version.commit), build: version.build ?? null,
        at: version.build_time || null, source: 'api/version',
      };
    }
  }

  const count = (from, to) => {
    const out = from && to ? git(path, ['rev-list', '--first-parent', '--count', `${from}..${to}`]) : null;
    const value = Number(out);
    return out !== null && Number.isFinite(value) ? value : null;
  };

  // The live commit as this checkout knows it, in full: a `live_commit` may be short.
  const liveFull = last ? (git(path, ['rev-parse', '--verify', `${last.sha}^{commit}`]) || null) : null;
  const holds = (ancestor, sha) => git(path, ['merge-base', '--is-ancestor', ancestor, sha]) !== null;
  // Nothing new is judged by content: a way back gives main the same files under another commit.
  const sameContent = (a, b) => a === b || git(path, ['diff', '--quiet', a, b]) !== null;

  // The floor (D7): a version that was taken back, one before it, or its content under another commit.
  const taken = takenBack(env);
  const floor = takenBackFloor({ path, git, shas: taken });
  const takenContent = (sha) => taken.map((one) => git(path, ['rev-parse', '--verify', `${one}^{commit}`])).some((one) => one && sameContent(one, sha));

  const record = moves();
  const runs = history ? history() : readNightlyHistory(path, { root: mcHome(env) }).runs;
  const held = git(path, ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${PRODUCTION_BRANCH}`]) || null;
  // With no live commit known there is nothing to move backwards from.
  const descends = (sha) => (liveFull ? holds(liveFull, sha) : !last);
  const ships = (sha) => isTested(sha, { moves: record, runs }) && descends(sha) && !(liveFull && sameContent(liveFull, sha))
    && !floor.covers(sha) && !takenContent(sha) && needs.every((oid) => holds(oid, sha));
  // What a move has to be made of when nothing ships: main, or what `production` holds already.
  // A deploy's repair is put on the version it repairs, which is tested and not live: the rest of main waits (Martin, 2026-12-26).
  const lacks = needs.filter((oid) => !(held && holds(oid, held)));
  const onHeld = !fromMain && lacks.length > 0 && Boolean(held) && isTested(held, { moves: record, runs }) && descends(held)
    && !(liveFull && sameContent(liveFull, held)) && !floor.covers(held) && !takenContent(held);
  const takesMain = fromMain || !held || (lacks.length > 0 && !onHeld);
  const offered = version ? [version] : [held];
  const green = offered.find((sha) => sha && ships(sha)) || null;

  let backwards = null;
  let takenBackTip = null;
  if (last && !liveFull) {
    backwards = `the live commit ${last.short} is not a commit this checkout has — nothing newer can be told from here, so nothing ships`;
  } else if (!green && !version && !openMove(record)) {
    // Nothing to deploy only when main's content is live or was taken back.
    // Whether main has something `production`, the version asked about, has not.
    const more = !takesMain && !sameContent(held, tip);
    const newer = count(held || tip, tip);
    const take = `main has ${newer === null ? 'newer changes' : `${newer} newer change${newer === 1 ? '' : 's'}`}: mc deploy --from-main takes ${newer === 1 ? 'it' : 'them'}`;
    if (liveFull && sameContent(liveFull, tip) && !more) backwards = `nothing to deploy: live is ${short(liveFull)} and main has nothing newer`;
    else if (more && liveFull && sameContent(liveFull, held)) backwards = `nothing to deploy: ${PRODUCTION_BRANCH} holds what is live, ${short(liveFull)} — ${take}`;
    else if (more && (floor.covers(held) || takenContent(held)) && !floor.covers(tip) && !takenContent(tip)) takenBackTip = `nothing to deploy: ${PRODUCTION_BRANCH} holds ${short(held)}, which was taken back — ${take}`;
    else if (more && liveFull && !holds(liveFull, held)) backwards = `${PRODUCTION_BRANCH}'s ${short(held)} does not descend from the live commit ${short(liveFull)} — ${take}`;
    else if (floor.covers(tip) || takenContent(tip)) takenBackTip = `nothing to deploy: ${short(tip)} was taken back and main has nothing newer`;
    // A live repair is on `production` before main has it back: only a live commit neither line holds is refused.
    else if (liveFull && !holds(liveFull, tip) && !(held && holds(liveFull, held))) {
      backwards = `main's tip ${short(tip)} does not descend from the live commit ${short(liveFull)} — shipping it would move production backwards, and nothing newer can ship`;
    }
  }

  // Without a tested version the plan reads what a move would be made of.
  const sha = green || (takesMain ? tip : held);
  const made = green ? record.findLast((move) => move.head === green && move.state === 'tested') : null;
  const pick = {
    tip, green, held: Boolean(green) && green === held, from: takesMain ? 'main' : 'production', ...(onHeld ? { picks: lacks } : {}),
    green_at: green ? made?.ended_at || fullRunVerdict(runs, green).run?.at || null : null,
    behind: !green || sameContent(green, tip) ? 0 : count(green, tip),
  };

  const reading = nightly(path);
  const measured = reading?.measured || null;
  const nightlyState = measured
    ? {
      commit: measured.commit, short: short(measured.commit), at: measured.at,
      red: measured.red, outcome: measured.outcome,
      this_tree: Boolean(measured.commit) && measured.commit === sha,
      behind: measured.commit === sha ? 0 : count(measured.commit, sha),
    }
    : null;

  return {
    repo: REPO,
    path,
    sha,
    short: short(sha),
    tip,
    subject: git(path, ['log', '-1', '--format=%s', sha]),
    fetched,
    last,
    live: liveFull,
    gap: last ? count(liveFull || last.sha, sha) : null,
    pick,
    backwards,
    taken_back: takenBackTip,
    nightly: nightlyState,
    // The deploy no longer promotes grammar; what waits is said here, from
    // the cache `mc language status` leaves — nothing is read anew.
    language: languageState(env),
  };
}

/** Every commit a take-back row names, from the record on disk. */
const takenBackRead = (env) => takenBackShas(readDeploys(env));

/**
 * The take-back floor over `shas` (the `takes_back_sha` of every take-back row, full or short):
 * `covers(sha)` is whether `sha` is one of them or an ancestor of one; `names(sha)` says which.
 * Resolved against the checkout, and a commit it does not have is not a floor it can apply.
 */
export function takenBackFloor({ path, git, shas = [] }) {
  const full = shas.map((sha) => git(path, ['rev-parse', '--verify', `${sha}^{commit}`])).filter(Boolean);
  const covering = (sha) => full.find((one) => one === sha || git(path, ['merge-base', '--is-ancestor', sha, one]) !== null) || null;
  return {
    covers: (sha) => covering(sha) !== null,
    names: (sha) => {
      const one = covering(sha);
      return one === sha ? 'is a commit that was taken back from production' : `comes before ${short(one)}, a commit that was taken back from production`;
    },
  };
}

/**
 * The language line: what waits from the cached readings, and the gap a
 * stopped run left open. One line per fact, never a question.
 */
function languageLines(language, now = Date.now()) {
  if (!language) return [];
  const lines = [];
  const read = (language.languages || []).filter((entry) => entry.read_at);
  if (!read.length) {
    lines.push('mc: language — no reading; mc language status <lang>');
  } else {
    const waiting = read.filter((entry) => entry.waiting_rows);
    const ago = (entry) => {
      const minutes = Math.max(0, Math.round((now - Date.parse(entry.read_at)) / 60_000));
      if (!Number.isFinite(minutes)) return 'read at an unknown time';
      if (minutes < 60) return `read ${minutes}min ago`;
      const hours = Math.round(minutes / 60);
      return `read ${hours < 48 ? `${hours}h` : `${Math.round(hours / 24)}d`} ago`;
    };
    if (waiting.length) {
      const said = waiting.map((entry) => `${entry.lang} ${entry.waiting_rows} rows waiting (${ago(entry)})`).join(', ');
      lines.push(`mc: language — ${said} · mc language promote`);
    } else {
      const newest = read.reduce((a, b) => (String(b.read_at) > String(a.read_at) ? b : a));
      lines.push(`mc: language — nothing waiting (${ago(newest)})`);
    }
  }
  const gap = language.open_gap;
  if (gap) lines.push(`mc: language — ${gap.manifest} stopped after ${gap.act}: ${gap.says} · mc language resume`);
  return lines;
}

/**
 * The one line that says where the script will run, and in what state that
 * `main` is. It is the reading, not the verdict: a dirty or diverged `main` is
 * said here and refused a moment later by `run`, so the person sees why.
 */
function sourceLine(plan) {
  const from = `mc: from ${plan.worktree} — `;
  const own = `${from}mc's own deploy worktree, on branch ${plan.on}`;
  if (plan.worktree_failed) return `${own}, which git worktree add would not make`;
  if (plan.worktree_absent) return `${own}, made before the script runs`;
  if (plan.stamps) return `${own}, with the stamps a stopped deploy left in ${STAMP_FILES.join(' and ')} — restored first`;
  if (plan.strays?.length) return `${own}, ${plan.strays.length} untracked path${plan.strays.length === 1 ? '' : 's'} removed before the script runs`;
  if (plan.dirty?.length) return `${own}, ${plan.dirty.length} uncommitted file${plan.dirty.length === 1 ? '' : 's'}`;
  if (plan.ahead) return `${own}, ${plan.ahead} commit${plan.ahead === 1 ? '' : 's'} not on origin/main`;
  return own;
}

const SWEDISH_TIME = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Stockholm', dateStyle: 'short', timeStyle: 'short' });

/** `04:12`, Swedish time, with the date before it when it was not today. */
function greenClock(at, now) {
  if (!Number.isFinite(Date.parse(at))) return 'at an unknown time';
  const said = SWEDISH_TIME.format(Date.parse(at));
  return said.slice(0, 10) === SWEDISH_TIME.format(now).slice(0, 10) ? said.slice(11) : said;
}

/** The version that ships, and what main has that it does not. */
function productionLine(plan, now, { deploying = false } = {}) {
  const { green_at: at, behind, held } = plan.pick;
  const newer = behind === null ? 'how many changes on main are not in it is unknown'
    : behind === 0 ? 'nothing on main is newer'
      : `${behind} change${behind === 1 ? '' : 's'} on main ${behind === 1 ? 'is' : 'are'} not in it`;
  const what = held ? `${PRODUCTION_BRANCH} holds ${plan.short}` : `the tested version is ${plan.short}`;
  return `mc: ${what}, tested ${greenClock(at, now)} — ${newer}${deploying ? '; deploying' : ''}`;
}

/** The reading, in the words a person decides on. */
export function planLines(plan, { now = Date.now(), deploying = false } = {}) {
  const lines = [`mc: would deploy ${plan.repo} ${plan.sha}${plan.subject ? ` — ${plan.subject}` : ''}`];
  if (!plan.fetched) lines.push('mc: could not fetch origin — this is what the checkout already had');
  if (plan.worktree_created) lines.push(`mc: made mc's own ${plan.on ? 'deploy' : 'main'} worktree at ${plan.worktree} — deploys run from it from now on`);
  if (plan.worktree) lines.push(sourceLine(plan));

  if (!plan.last) {
    lines.push('mc: what is live is unknown — no deploy of mc\'s own, and /api/version did not answer');
  } else {
    const when = plan.last.at ? `, ${String(plan.last.at).slice(0, 16).replace('T', ' ')}` : '';
    const verdict = plan.last.source === 'deploys.tsv' ? ` · ${checkWords(plan.last, { checking: plan.last.checking })}` : '';
    lines.push(`mc: live now ${plan.last.short}${plan.last.build ? ` (build ${plan.last.build})` : ''} — ${plan.last.source}${when}${verdict}`);
    if (plan.last.evaluation) lines.push(`mc: ${plan.last.evaluation}`);
    if (plan.gap === null) {
      lines.push(`mc: the gap is unknown — ${plan.last.short} is not a commit this checkout has`);
    } else if (plan.gap === 0) {
      lines.push('mc: nothing new would ship — this is already what is live');
    } else {
      lines.push(`mc: ${plan.gap} commit${plan.gap === 1 ? '' : 's'} would ship`);
    }
  }

  if (plan.last?.takes_back) lines.push(`mc: what is live is a take-back of ${short(plan.last.takes_back_sha)} (${plan.last.takes_back_why || 'no reason recorded'})`);
  if (plan.backwards) lines.push(`mc: ${plan.backwards}`);
  if (plan.taken_back) lines.push(`mc: ${plan.taken_back}`);
  if (plan.pick?.green && !plan.backwards && !plan.taken_back) lines.push(productionLine(plan, now, { deploying }));
  // What the release would be, taken back: said whether or not anything refuses (nothing does).
  lines.push(...takeBackLines(plan.take_back));

  if (!plan.nightly) {
    lines.push('mc: the nightly has measured nothing here — this tree was not measured whole');
  } else if (plan.nightly.this_tree) {
    lines.push(`mc: the nightly measured this tree ${plan.nightly.short} — ${plan.nightly.red === null ? 'no result' : `${plan.nightly.red} red`}`);
  } else {
    const ago = plan.nightly.behind === null ? 'another tree' : `${plan.nightly.behind} commit${plan.nightly.behind === 1 ? '' : 's'} ago`;
    lines.push(`mc: the nightly measured ${plan.nightly.short}, ${ago}; this tree was not measured whole`);
  }
  lines.push(...languageLines(plan.language, now));
  return lines;
}

/** The row's last cell: why it ended that way, in one line, or nothing when
 * there is nothing to say beyond `deployed`. */
function endNote({ result, said, ok, pin = null }) {
  const withPin = (text) => (pin ? [text, pinNote(said.branch, pin)].filter(Boolean).join('; ') : text);
  if (result.error) return withPin(`mc could not run npm run deploy — ${result.error}`);
  if (result.signal) return withPin(`killed by ${result.signal}`);
  if (!ok && result.interrupted && !said.failure) return withPin(`interrupted by ${result.interrupted}`);
  if (!ok) {
    const why = said.failure ? `exit ${result.code} — ${said.failure}` : `exit ${result.code}`;
    return withPin(said.production ? `${why} — production ${said.production}` : why);
  }
  // A green deploy whose live version nobody checked is worth saying: the
  // script skips its own verification on MEMORO_DEPLOY_SKIP_LIVE_VERSION_VERIFY.
  // So is one that needed retries: the count is how flaky the network was.
  const notes = [];
  if (!said.verified) notes.push('the script verified no live version');
  if (said.retries) notes.push(`went through after ${retryCount(said.retries)}`);
  return withPin(notes.join('; '));
}

function retryCount(n) {
  return `${n} retr${n === 1 ? 'y' : 'ies'} on network faults`;
}

/** The closing line of a failed deploy: where it stopped and what production
 * runs now, when the script said — and the old warning when it did not. */
function failureLine(code, said, interrupted) {
  const where = said.stopped_at ? ` at ${said.stopped_at}` : '';
  const production = said.production ? `production ${said.production}` : 'production may be part-way';
  if (interrupted) return `mc: the deploy was stopped by ${interrupted}${where} — ${production}\n`;
  return `mc: npm run deploy exited ${code}${where} — ${production}\n`;
}

/**
 * The gate for the commit that would ship: the full run, then the app used.
 *
 * Returns `{ full, exercise, lines, refusal }`. `refusal` is null when
 * the deploy may go on to ship, else `{ note, lines }` — the row's note
 * and what stderr says. A full run that measured nothing about this tree
 * (`unmeasured`, `moved`), a red or stalled run and a failed or unrunnable
 * suite each refuse: only a green commit ships. A deploy a red full run already
 * refuses does not run the suites: the answer is known and they cost minutes.
 * A dry run runs both, so that the reading shows everything.
 */
export async function gateStage({ plan, opts, env, say, deps = {}, own = false }) {
  const measured = await measureGate({
    sha: plan.sha, path: plan.path, dryRun: opts.dryRun, env, say, own,
    deps: deps.gate || {}, suites: deps.suites || {},
  });
  return judgeGate({ ...measured, plan, opts });
}

/**
 * What the two measurements mean for this deploy: the lines to say and the
 * refusal if there is one. The measuring may have
 * been done long ago, by another process (`deploy-prepare.js`); the judging is
 * always the asker's, with the asker's flags.
 */
export function judgeGate({ full, exercise, plan, opts }) {
  const lines = [...full.lines];
  const unmeasured = full.state === 'unmeasured' || full.state === 'moved';
  const redFull = full.state === 'red' || full.state === 'stalled';
  if (unmeasured || (redFull && !opts.dryRun)) {
    return { full, exercise: null, lines, refusal: refusalOf({ full, exercise: null, plan }) };
  }
  lines.push(...suiteLines(exercise, { sha: plan.sha }));

  const found = reds({ full, exercise });
  if (opts.dryRun) {
    if (found.length) lines.push(`mc: ${found.length} red would refuse the deploy`);
    return { full, exercise, lines, refusal: null };
  }
  if (!found.length) return { full, exercise, lines, refusal: null };
  return { full, exercise, lines, refusal: refusalOf({ full, exercise, plan }) };
}

function refusalOf({ full, exercise, plan }) {
  const found = reds({ full, exercise });
  const notes = [];
  if (full.state === 'unmeasured') notes.push(`no full run measured ${plan.short} — stopped at ${full.run?.stopped_at || 'an unknown step'}`);
  else if (full.state === 'moved') notes.push(`the full run measured ${short(full.run?.commit)}, not ${plan.short}`);
  // The record's note is one line: the verdict lines the failure closed with, and where its whole output is.
  for (const item of found) notes.push(item.replace(/:\n/u, ': ').split('\n').join('; '));
  const lines = [`mc: refused — ${plan.short} is not measured whole and exercised:`, ...full.lines];
  for (const suite of exercise?.suites || []) {
    if (suite.state === 'red' || suite.state === 'cannot-run') {
      const [first, ...rest] = suiteWords(suite).split('\n');
      lines.push(`mc:   ${first}`);
      for (const line of rest) lines.push(`mc:     ${line}`);
    }
  }
  if (exercise?.error) lines.push(`mc:   the suites could not run: ${exercise.error}`);
  if (exercise?.suites?.some(({ name, state }) => name === 'rehearsal' && state === 'red')) lines.push('mc: nothing goes past a red rehearsal — it is repaired and the repaired commit is rehearsed');
  else if (found.length) lines.push('mc: nothing goes past a red — it is repaired and the repaired commit is measured');
  return { note: notes.join('; ') || 'the gate refused', lines };
}

/** The gate as --json says it. */
function gateSummary(gate) {
  return {
    full_run: { state: gate.full.state, commit: gate.full.commit, run: gate.full.run, mends: gate.full.mends, output: gate.full.output || null, red_details: gate.full.red_details || detailsOfRun(gate.full.run, gate.full.mends) },
    suites: gate.exercise ? { commit: gate.exercise.commit, error: gate.exercise.error, results: gate.exercise.suites } : null,
    refused: Boolean(gate.refusal),
  };
}


const standsDown = (root, deps) => rehearsalStandsDown(root, {
  env: deps.env || process.env, ...(deps.missingStagingKeys ? { missingKeys: deps.missingStagingKeys } : {}),
});

/** Whether this deploy rehearses: unless the rehearsal stands down, or when asked to by --rehearse; never past --without-rehearsal. */
const rehearsalWanted = (root, { rehearseOnly = false, withoutRehearsal = '' }, deps) =>
  !withoutRehearsal && Boolean(rehearseOnly || !standsDown(root, deps));

/** The measured gate with the rehearsal among its suites: the record's cell, and a red one's refusal and repair. */
function withRehearsal(measured, rehearsal) {
  if (!rehearsal) return measured;
  const entry = rehearsal.state === GREEN ? { name: 'rehearsal', state: 'ok', seconds: rehearsal.minutes * 60 }
    : rehearsal.state === RED ? rehearsalSuite(rehearsal)
      : { name: 'rehearsal', state: 'cannot-run', tail: rehearsal.reason };
  return { ...measured, exercise: { ...measured.exercise, suites: [...(measured.exercise?.suites || []), entry] } };
}

/** Why `--without-rehearsal` may not go past anything here, or null. It goes past a rehearsal that could not run, and past no red. */
function withoutRefusal({ root, sha, path, git, deps, remote = null }) {
  const { last } = remote || readRehearsal(root);
  if (remote ? remote.off || !remote.in_use : standsDown(root, deps)) return null;
  if (last?.state !== COULD_NOT_RUN) {
    return last?.state === RED
      ? `--without-rehearsal does not go past a red — the rehearsal of ${short(last.sha)} was red (${last.step}: ${last.reason})`
      : '--without-rehearsal goes past a rehearsal that could not run, and none has — run mc deploy first';
  }
  if (last.sha !== sha && git(path, ['merge-base', '--is-ancestor', last.sha, sha]) === null) {
    return `--without-rehearsal goes past a rehearsal that could not run; that was of ${short(last.sha)}, which ${short(sha)} does not come after — run mc deploy first`;
  }
  return null;
}

/** The way back that waits at the desk, or null: nothing moves while it does. */
function backAtDesk({ root, deps }) {
  const back = readProductionRepairs({ root }).backs.findLast((one) => one.state !== 'landed');
  const held = back && readMainMends({ root, repo: MOVE_REPO, ...(deps.mend || {}) }).some((one) => one.back === back.head && one.state === 'Martin');
  return held ? `nothing moved: the repairs before are not back on main (${MOVE_REPO}${back.pr ? `#${back.pr}` : ''}, at the desk)` : null;
}

/**
 * What a deploy that stands waits for: the move in progress, one made as soon as
 * that has ended, or one made now — of main with `fromMain`, else of what
 * `production` holds — and the line that says which.
 */
function moveToStandOn({ open, plan, fromMain, needs = [], path, git, now = Date.now() }) {
  const whenTested = 'the deploy ships it when it is tested';
  if (!open && plan.pick?.picks) {
    return { join: false, after: false, line: `the repair of the deploy is put on ${short(plan.sha)}, which ${PRODUCTION_BRANCH} holds, with nothing else taken from main; the deploy ships it when it is tested`, would: 'put the repair on what production holds' };
  }
  if (!open && plan.pick?.from === 'production') {
    return { join: false, after: false, line: `${PRODUCTION_BRANCH} holds ${short(plan.sha)}, which is not tested — it is tested and repaired there now, with nothing taken from main; ${whenTested}`, would: 'test and repair what production holds' };
  }
  if (!open) {
    const waiting = plan.pick?.green && plan.sha !== plan.live;
    const than = waiting ? `the tested version ${short(plan.sha)} is not main's newest`
      : plan.live ? `nothing tested is newer than live ${short(plan.live)}` : 'no tested version is known';
    return { join: false, after: false, line: `${than} — moving main to production now; ${whenTested}`, would: 'move main to production' };
  }
  const at = short(open.head || open.commit);
  const holds = !open.commit || needs.every((oid) => git(path, ['merge-base', '--is-ancestor', oid, open.head || open.commit]) !== null);
  // The commit of main the move took: `commit` is what was tested whole, which can be an earlier move's.
  const took = open.main || open.commit;
  const newestIn = !fromMain || (open.source !== 'production' && (!took || took === plan.tip || git(path, ['diff', '--quiet', took, plan.tip]) !== null));
  if (!holds || !newestIn) {
    const count = Number(git(path, ['rev-list', '--first-parent', '--count', `${took || plan.live}..${plan.tip}`]));
    const newer = count ? `${count} newer change${count === 1 ? '' : 's'}` : 'newer changes';
    return { join: false, after: true, line: `a move is in progress at ${at} and main has ${newer} — the deploy ships the move made after it`, would: 'ship the move made after this one' };
  }
  if (!open.commit) return { join: true, line: open.source === 'production' ? `a move is about to start — ${whenTested}` : `a move is waiting for the repairs before to reach main — ${whenTested}`, would: 'stand on the move that waits' };
  const since = Date.parse(open.test?.started_at || open.at);
  const phase = open.state === 'testing' ? `whole test${Number.isFinite(since) ? `, ${Math.max(0, Math.round((now - since) / 60_000))} min` : ''}`
    : open.state === 'running' ? `run ${open.runs.length} of ${MOVE_RUNS}` : 'repairing';
  return { join: true, line: `a move is in progress at ${at} (${phase}) — ${whenTested}`, would: 'stand on the move in progress' };
}

export async function run(argv, deps = {}) {
  const stdout = deps.stdout || process.stdout;
  const stderr = deps.stderr || process.stderr;
  const env = deps.env || process.env;
  const opts = parseDeployArgs(argv);
  if (opts.error) {
    stderr.write(`mc: ${opts.error}\n`);
    stderr.write(usage());
    return 2;
  }
  // A deploy is refused to an unattended session (2026-11-14): refused before anything is read —
  // no fetch, no history, no full run, no suite. The reading (`--dry-run`) and
  // the watching (`--follow`) change nothing in production and stay allowed.
  if (env.MC_HEADLESS === '1' && opts.stopPreparation) {
    stderr.write('mc: an unattended session does not stop a preparation — a stop is made by whoever types it, and no one typed this (headless, MC_HEADLESS=1); nothing was stopped\n');
    return 1;
  }
  if (env.MC_HEADLESS === '1' && !opts.dryRun && !opts.follow) {
    stderr.write(opts.takeBack
      ? 'mc: an unattended session does not take a release back — a take-back is made by whoever types it, and no one typed this (headless, MC_HEADLESS=1); nothing was taken back. mc deploy take-back --dry-run is the reading.\n'
      : 'mc: an unattended session does not deploy — a deploy is made by whoever types it, and no one typed this (headless, MC_HEADLESS=1); nothing was deployed. mc deploy --dry-run is the reading.\n');
    return opts.takeBack ? 2 : 1;
  }
  if (opts.stopPreparation) return stopPreparation(opts.stopPreparation, { env, stdout, stderr, deps });
  const root = deps.root || workRoot(env);
  const lock = deps.lock || realLock;
  const byTag = tagMode(env);
  const controlPath = () => (deps.repos || defaultRepos(env)).find(repo => repo.name === REPO)?.path;
  const control = (verb, input) => (deps.tagControl || ((area, action, data) => tagControl(controlPath(), env, area, action, data)))('rehearsal', verb, input);
  let remoteRehearsal = null;
  if (byTag && (opts.knownScheduleError || opts.rehearsal || opts.rehearseOnly || opts.withoutRehearsal || opts.dryRun)) {
    try { remoteRehearsal = await control('read'); }
    catch (error) { stderr.write(`mc: ${error.message}\n`); return 1; }
  }
  if (opts.knownScheduleError) {
    const { name, reason } = opts.knownScheduleError;
    if (byTag) await control('patch', { known_schedule_errors: [...remoteRehearsal.known_schedule_errors.filter(known => known.name !== name), { name, reason, at: new Date().toISOString() }] });
    else addKnownScheduleError(root, { name, reason }, { lock });
    stdout.write(`mc: the rehearsal no longer goes red on "${name}" — ${reason}\n`);
    return 0;
  }
  if (opts.rehearsal) {
    if (byTag) await control('patch', { off: opts.rehearsal.on ? null : { reason: opts.rehearsal.reason, at: new Date().toISOString() } });
    else switchRehearsal(root, opts.rehearsal, { lock });
    if (!opts.rehearsal.on) stdout.write(`mc: the rehearsal is switched off (${opts.rehearsal.reason}) — deploys go to production without it until mc deploy --rehearsal on\n`);
    else {
      const down = byTag ? null : standsDown(root, { ...deps, env });
      stdout.write(`mc: the rehearsal is switched on\n${down ? `${down.line}\n` : ''}`);
    }
    return 0;
  }
  if (opts.rehearseOnly && !byTag) {
    const missing = (deps.missingStagingKeys || missingStagingKeys)(env);
    const why = readRehearsal(root).off ? standsDown(root, { ...deps, env }).line
      : missing.length ? `mc: staging has no ${missing.join(', ')} — it needs them before it can rehearse` : null;
    if (why) { stderr.write(`${why}\nmc: nothing was rehearsed\n`); return 1; }
  }
  const admit = (fn) => withDeploysLock(env, fn, { lock, root, name: 'deploy' });
  // A standing deploy is reported or watched, never doubled.
  const stood = deps.standing || deps.retry || opts.takeBack || opts.rehearseOnly || opts.move
    ? null : readStanding({ root }).deploy;
  if (standingActive(stood) && !opts.dryRun) {
    const busy = runningDeploy(env, { alive: deps.alive || processAlive }) ||
      preparationState(readPreparation(root), { alive: deps.alive || processAlive }) === 'running';
    if (opts.follow) {
      return busy ? follow({ env, stdout, deps })
        : followStanding(stood.id, { root, historyRoot: deps.gate?.root ?? mcHome(env), stdout, stderr, sleep: deps.sleep });
    }
    for (const line of stood.lines) stdout.write(`mc: ${line}\n`);
    stdout.write('mc: it ships by itself when it is tested, or pauses for the desk when it was repaired; mc deploy --follow watches it, --stop-preparation "<reason>" withdraws it\n');
    return 0;
  }
  if (opts.follow && byTag && readStanding({ root }).deploy?.id && readStanding({ root }).deploy?.id === readStanding({ root }).release?.id) return followStanding(readStanding({ root }).deploy.id, { root, historyRoot: deps.gate?.root ?? mcHome(env), stdout, stderr, sleep: deps.sleep });
  if (opts.follow) return follow({ env, stdout, deps });

  const repos = deps.repos || defaultRepos(env);
  const path = repos.find((repo) => repo.name === REPO)?.path;
  if (opts.takeBack) {
    return runTakeBack(opts.takeBack, { stdout, stderr, env, repoPath: path, deps: deps.takeBackVerb || {} });
  }
  if (!path) {
    stderr.write(`mc: no checkout of ${REPO} on this machine — mc deploy deploys that repository and no other\n`);
    return 1;
  }

  // `path` is used for three things that must be told apart. The git reads
  // below are refs, and refs are shared by every worktree of the repository,
  // so they stay here. Only the spawn's cwd moves.
  const git = deps.git || tryGit;
  const historyRoot = deps.gate?.root ?? mcHome(env);
  const history = () => (deps.gate?.history || readNightlyHistory)(path, { root: historyRoot }).runs;
  const moveRecord = () => readMoves({ root: historyRoot });
  // The version `production` holds, as last fetched.
  const heldRef = `refs/remotes/origin/${PRODUCTION_BRANCH}`;
  const heldNow = () => git(path, ['rev-parse', '--verify', '--quiet', heldRef]) || null;
  // A rehearsal alone takes the tested version `production` holds, and nothing during a move or a repair.
  if (opts.rehearseOnly) {
    git(path, ['fetch', 'origin', PRODUCTION_BRANCH, '--quiet']);
    const open = openMove(moveRecord());
    const busy = open && (open.kind === 'deploy' ? 'the repair of a deploy\'s red is in progress'
      : `a move is in progress${open.head || open.commit ? ` at ${short(open.head || open.commit)}` : ''}`);
    const held = heldNow();
    if (busy || !held || !isTested(held, { moves: moveRecord(), runs: history() })) {
      stderr.write(`mc: ${busy || `${PRODUCTION_BRANCH} holds no tested version`} — nothing was rehearsed\n`);
      return 1;
    }
  }
  // A retry after a repair outside memoro ships the same version while `production` still holds it, else a new move's.
  const retried = deps.version && heldNow() === deps.version ? deps.version : '';
  const version = opts.rehearseOnly ? heldNow() : deps.standing?.sha || retried;
  const base = await deployPlan({
    path,
    env,
    git,
    fetchVersion: deps.fetchVersion || fetchVersionDefault,
    lastDeploy: deps.lastDeploy || lastDeployRow,
    takenBack: deps.takenBack || takenBackRead,
    nightly: deps.nightly || nightlyReading,
    languageState: deps.languageState || readLanguageState,
    history,
    moves: moveRecord,
    version,
    needs: deps.needs || [],
    fromMain: Boolean(opts.fromMain),
  });
  if (!base.sha) {
    stderr.write(`mc: ${path} has no origin/main — mc deploy needs ${REPO}'s main checkout\n`);
    return 1;
  }
  // Where the script will run, and in what state that `main` is. A dry run
  // makes nothing, so it reports the worktree it would make rather than a
  // state it cannot read.
  const source = productionSource({ path, git, env, create: !opts.dryRun });
  const state = source.absent
    ? { dirty: [], ahead: null, behind: null }
    : worktreeState({ worktree: source.worktree, git, also: deployAlso({ worktree: source.worktree, git }) });
  const own = isOwnWorktree(source.worktree, env);
  const plan = {
    ...base,
    on: PRODUCTION_BRANCH,
    worktree: source.worktree,
    worktree_created: source.created,
    worktree_absent: source.absent,
    worktree_failed: source.failed,
    dirty: state.dirty,
    stamps: !source.absent && leftoverStamps({ worktree: source.worktree, dirty: state.dirty, git }),
    strays: (own && strayPaths(state.dirty)) || [],
    ahead: state.ahead,
    behind: state.behind,
  };
  // Whether this release can be taken back, from git alone (memoro's scripts/release/reading.mjs, run as
  // the pick has it): made once the plan is known, before anything else, and only for a pick that moves
  // production forwards. It never refuses, holds or asks — a release that cannot be taken back deploys as
  // it does today — and a reading that cannot be made is `no`, with its why.
  plan.take_back = plan.backwards || plan.taken_back
    ? null
    : await (deps.takeBack || takeBackReading)({ path, from: plan.live, to: plan.sha });
  const reading = takeBackCells(plan.take_back);

  // The gate's two measurements of the commit that would ship. A dry run makes
  // them too — the reading is only worth having with both — except that it
  // starts no full run: it says one is needed.
  const say = (line) => { if (!opts.json) stdout.write(`${line}\n`); };
  const gateDeps = { gate: deps.gate || {}, suites: deps.suites || {} };
  // With nothing tested to ship, a move in progress, or main wanted, this command stands on a move and ships
  // what it makes.
  const direct = !opts.rehearseOnly && !deps.standing && !version;
  // While a version waits for its answer main is not moved, so a move of main that has not begun is no move to stand on.
  let hold = null;
  if (direct) {
    try { hold = (deps.productionHold || productionHold)({ env, root, historyRoot }); }
    catch (error) { stderr.write(`mc: whether a version waits for its answer cannot be read (${error.message}) — nothing was moved or deployed\n`); return 1; }
  }
  const begun = direct ? openMove(moveRecord()) : null;
  const open = hold && begun?.state === 'waiting' && begun.source !== 'production' ? null : begun;
  if (hold && (opts.move || opts.fromMain)) {
    stderr.write(`mc: main is not moved to ${PRODUCTION_BRANCH} — ${hold.why}; ${hold.untested ? 'mc deploy tests and repairs it there, and ships it when it is green' : 'mc deploy ships it, or the desk closes its item'}\n`);
    return 1;
  }
  const newerWanted = opts.fromMain && !(plan.pick.held && git(path, ['diff', '--quiet', plan.sha, plan.tip]) !== null);
  const stands = direct && (Boolean(open) || !plan.pick.green || newerWanted);
  const waited = () => moveToStandOn({ open, plan, fromMain: opts.fromMain, needs: deps.needs || [], path, git });
  const wake = () => (deps.wake || wakeRunner)(root);
  /** Say what the deploy now waits for, wake the runner and follow, unless the caller does not. */
  const stoodOn = (deploy) => {
    if (opts.json) stdout.write(`${JSON.stringify({ standing: deploy }, null, 2)}\n`);
    else stdout.write(`mc: ${deploy.lines.at(-1)}\n`);
    wake();
    deps.onStand?.(deploy);
    // The retry is the runner's own call, and the runner is what carries the standing deploy: it must not wait here.
    if (deps.follow === false || deps.retry) return 0;
    return (deps.followStanding || followStanding)(deploy.id, { root, historyRoot, stdout, stderr, sleep: deps.sleep, said: deploy.lines });
  };
  const stand = () => {
    const found = waited();
    const at = { root: historyRoot, lock };
    const asked = { why: 'deploy', source: opts.fromMain ? 'main' : plan.pick.from };
    const picked = !open && plan.pick.picks ? movePicks(at, { why: 'deploy', picks: plan.pick.picks }) : null;
    const move = picked ? picked.id : found.join ? open.id : found.after ? moveNext(at, asked).id : startMove(at, asked).move.id;
    return stoodOn(standOnMove({
      root, move, line: found.line, holder: holder.name, retry: Boolean(deps.retry), withoutRehearsal: opts.withoutRehearsal, lock,
    }));
  };

  // `--move`: main to `production`, tested and repaired there. Nothing ships by it.
  if (opts.move) {
    const desk = backAtDesk({ root, deps });
    if (desk || plan.backwards || plan.taken_back) { stderr.write(`mc: ${desk || plan.backwards || plan.taken_back}\n`); return 1; }
    if (!open && plan.pick.held && !newerWanted) {
      stdout.write(`mc: nothing to move: ${PRODUCTION_BRANCH} holds main's newest, tested — mc deploy ships it\n`);
      return 0;
    }
    const found = waited();
    if (!found.join) moveNext({ root: historyRoot, lock }, { why: 'typed' });
    stdout.write(`mc: ${found.join ? 'a move that holds main\'s newest is already in progress' : found.after ? 'a move is in progress; main is moved to production when it has ended'
      : 'moving main to production now'} — nothing ships by it; mc deploy ships it\n`);
    wake();
    return 0;
  }

  // `--dry-run` is the plan alone: it starts nothing and deploys nothing, so it
  // is the safe thing to type when you are not sure.
  if (opts.dryRun) {
    if (!opts.json) {
      for (const line of planLines(plan)) stdout.write(`${line}\n`);
      repairLine({ stdout, root: deps.root || workRoot(env), deps });
      if (byTag) stdout.write(`mc: ${remoteRehearsal.off ? 'the rehearsal is switched off' : remoteRehearsal.in_use ? 'GitHub rehearses after the press if its staging keys are present' : 'the rehearsal is not in use'}\n`);
      else {
        const down = standsDown(root, { ...deps, env });
        if (down) stdout.write(`${down.line}\n`);
      }
      if (standingActive(stood)) stdout.write(`mc: a deploy stands: ${stood.lines.at(-1)}\n`);
    }
    // Production never moves backwards, and a taken-back commit does not come back: there is nothing to gate, and the reading has said why.
    if (plan.backwards || plan.taken_back) {
      if (opts.json) stdout.write(`${JSON.stringify({ ...plan, dry_run: true, gate: null }, null, 2)}\n`);
      else stdout.write('mc: --dry-run — nothing would be deployed\n');
      return 0;
    }
    if (stands) {
      if (opts.json) stdout.write(`${JSON.stringify({ ...plan, dry_run: true, gate: null, would_stand: true }, null, 2)}\n`);
      else {
        const found = waited();
        stdout.write(`mc: mc deploy would ${found.would} and ship what it makes when it is tested\n`);
        stdout.write('mc: --dry-run — nothing was started\n');
      }
      return 0;
    }
    const busy = preparationInFlight({ root: deps.root || workRoot(env), plan, alive: deps.alive || processAlive });
    if (busy && !opts.json) stdout.write(`${busy}\n`);
    // The suites run in mc's own worktree where main is held nowhere, so a dry
    // run with none makes it, as the deploy itself would: it is where the suites
    // are served (the reading is only worth having with them).
    // An absent worktree is the path mc's own would take, so `own` is already
    // true for it: what is missing is the tree itself.
    let exerciseOwn = own;
    if (source.absent && !source.failed) {
      const made = productionSource({ path, git, env, create: true });
      if (made.failed) {
        stderr.write(`mc: git worktree add ${made.worktree} failed in ${path} — the suites need mc's own deploy worktree to run in\n`);
        return 1;
      }
      exerciseOwn = isOwnWorktree(made.worktree, env);
    }
    const gate = await gateStage({ plan, opts, env, say, deps: gateDeps, own: exerciseOwn });
    if (opts.json) stdout.write(`${JSON.stringify({ ...plan, dry_run: true, gate: gateSummary(gate) }, null, 2)}\n`);
    else {
      for (const line of gate.lines) stdout.write(`${line}\n`);
      stdout.write('mc: --dry-run — nothing was deployed\n');
    }
    return 0;
  }
  const showPlan = () => {
    if (opts.json) stdout.write(`${JSON.stringify({ ...plan, dry_run: false }, null, 2)}\n`);
    else {
      for (const line of planLines(plan, { deploying: !stands && !opts.rehearseOnly })) stdout.write(`${line}\n`);
      repairLine({ stdout, root, deps });
    }
  };
  showPlan();

  // The holder is who the record names, and it is needed before it: a
  // refusal is written by somebody too.
  const holder = deps.holder || currentHolder();
  let cells = {};
  const repairRoot = deps.root || workRoot(env);
  // A refusal says why it is one by a code (`NOT_TECHNICAL`, deploy-repair.js): only a technical one queues a repair.
  // Every refusal here comes after the reading, so each carries its two cells.
  let stopFull = null;
  const refuse = (note, code = '') => {
    const row = recordRefusal({
      sha: plan.sha, holder: holder.name, note, gate: cells, takeBack: reading,
    }, env);
    deps.onRefuse?.({ note, code });
    // A mended deploy is retried as one that ships, so a stopped --rehearse asks for none.
    if (!opts.rehearseOnly) queueRepair({ row, code, holder: holder.name, deps, root: repairRoot, full: stopFull });
    return row;
  };

  // Another deploy going on is read from the record. Read here so nobody
  // prepares for nothing, and again under the lock, where the answer is final.
  const alive = deps.alive || processAlive;
  const refuseRunning = () => {
    // A language run writes to the same production: the two never overlap
    // (ruling 31), decided from the same records under the same lock.
    const language = byTag ? null : liveRun(env, { alive });
    if (language) {
      const when = String(language.started).slice(0, 16).replace('T', ' ');
      refuse(`a language run of ${language.manifest} is running — started ${language.started} by ${language.holder || 'somebody'}`, 'language');
      stderr.write(`mc: a language run of ${language.manifest} is running since ${when} (pid ${language.pid}) — nothing was deployed\n`);
      return true;
    }
    const other = runningDeploy(env, { alive });
    if (!other) return false;
    const when = String(other.started).slice(0, 16).replace('T', ' ');
    refuse(`a deploy of ${short(other.sha)} is running — started ${other.started} by ${other.holder || 'somebody'}`, 'running');
    stderr.write(`mc: a deploy of ${short(other.sha)} has been running since ${when} (${other.holder || 'holder unknown'}, pid ${other.pid}) — one deploy at a time; nothing was deployed\n`);
    return true;
  };
  if (byTag && releaseBusy(readStanding({ root }).release)) {
    stderr.write('mc: a pressed release is running — mc deploy --follow\n'); return 1;
  }
  if (refuseRunning()) return 1;

  // Production never moves backwards: a pick that is the live commit,
  // or that does not descend from it, is refused before anything is prepared or measured.
  if (plan.backwards) {
    refuse(plan.backwards, 'backwards');
    stderr.write(`mc: ${plan.backwards}${plan.backwards.startsWith('nothing to deploy') ? '' : ' — nothing was deployed'}\n`);
    return 1;
  }
  // The floor: a tip that was taken back (or comes before one) is refused as it stands,
  // with its own code — a decision, not a fault, so no deploy mend is opened for it.
  if (plan.taken_back) {
    refuse(plan.taken_back, 'taken-back');
    stderr.write(`mc: ${plan.taken_back}\n`);
    return 1;
  }

  // A standing deploy ships the version its move made, and a same-version retry that version — or nothing.
  const meant = deps.standing?.sha || retried;
  if (meant && plan.pick.green !== meant) {
    const why = `${short(meant)} is not a version this deploy can ship`;
    refuse(why, 'standing');
    stderr.write(`mc: ${why}; nothing was deployed\n`);
    return 1;
  }
  if (stands) {
    const desk = (open ? open.state === 'waiting' && open.source !== 'production' : opts.fromMain || plan.pick.from === 'main') && backAtDesk({ root, deps });
    if (desk) {
      refuse(desk, 'standing');
      stderr.write(`mc: ${desk}\n`);
      return 1;
    }
    // Standing on the repair of a red rehearsal would be a way past it.
    if (opts.withoutRehearsal && (remoteRehearsal || readRehearsal(root)).last?.state === RED) {
      const why = withoutRefusal({ root, sha: plan.tip, path, git, deps: { ...deps, env }, remote: remoteRehearsal });
      if (why) {
        refuse(why, 'rehearsal');
        stderr.write(`mc: ${why}; nothing was deployed\n`);
        return 1;
      }
    }
    return stand();
  }

  // Nothing here stashes, resets or discards anything: the worktree that has
  // `main` may well be somebody's, and a `main` that is not exactly
  // `origin/main` plus nothing is a refusal with the path in the row. The one
  // exception is untracked files in mc's own worktree, removed by the deployer
  // (`strayPaths`, `ship`).
  if (source.failed) {
    refuse(`could not make mc's own deploy worktree at ${source.worktree}`, 'worktree');
    stderr.write(`mc: git worktree add ${source.worktree} failed in ${path} — mc deploy needs a worktree to run the script in\n`);
    return 1;
  }
  const tree = `the deploy worktree ${source.worktree}`;
  if (state.unreadable) {
    refuse(`git status failed in ${source.worktree} — whether it is clean there is unknown`, 'status');
    stderr.write(`mc: git status failed in ${source.worktree}, so whether the deploy would ship a clean tree is unknown — nothing was deployed\n`);
    return 1;
  }
  if (state.dirty.length && !plan.stamps && !plan.strays.length) {
    // mc's own deploy worktree dirty or ahead is state mc owns: technical, a mend may repair it (D2, D4).
    refuse(`${tree} is dirty — ${state.dirty.length} file(s)`, own ? 'own-dirty' : 'dirty');
    stderr.write(`mc: ${tree} has ${state.dirty.length} uncommitted file${state.dirty.length === 1 ? '' : 's'}, and the deploy would ship that tree\n`);
    for (const line of state.dirty.slice(0, 5)) stderr.write(`mc:   ${line.trim()}\n`);
    if (state.dirty.length > 5) stderr.write(`mc:   … and ${state.dirty.length - 5} more\n`);
    stderr.write('mc: commit or clean it there — mc deploy moves nobody\'s work — nothing was deployed\n');
    return 1;
  }
  if (state.ahead) {
    refuse(`${tree} has ${state.ahead} commit(s) not on origin/main`, own ? 'own-ahead' : 'ahead');
    stderr.write(`mc: ${tree} has ${state.ahead} commit${state.ahead === 1 ? '' : 's'} that origin/main does not — what would ship is ${plan.short}, which is not that tree\n`);
    stderr.write('mc: push them or reset that checkout yourself — nothing was deployed\n');
    return 1;
  }

  // The commit is measured whole and the app used before anything ships — and
  // after every refusal that costs nothing to make, so a deploy already
  // running or a dirty main is not found out after a full run.
  if (opts.withoutRehearsal) {
    const why = withoutRefusal({ root, sha: plan.sha, path, git, deps, remote: remoteRehearsal });
    if (why) {
      refuse(why, 'rehearsal');
      stderr.write(`mc: ${why}; nothing was deployed\n`);
      return 1;
    }
    stdout.write(`mc: --without-rehearsal — ${plan.short} is not rehearsed; reason: ${opts.withoutRehearsal}\n`);
  }
  opts.rehearse = !byTag && rehearsalWanted(root, opts, { ...deps, env });
  // `production` follows to the version about to ship, and stays there while it is prepared and deployed.
  // It never goes back: an older tested version leaves a newer head where it is.
  const above = heldNow();
  const older = above && above !== plan.sha && git(path, ['merge-base', '--is-ancestor', plan.sha, above]) !== null;
  if (!opts.rehearseOnly && !older) {
    const moved = (deps.pushProduction || pushProduction)({ path, sha: plan.sha });
    if (!moved.ok) stderr.write(`mc: ${PRODUCTION_BRANCH} could not be moved to ${plan.short} (${moved.why}) — the deploy goes on with that commit\n`);
  }
  if (opts.rehearse && !opts.json) stdout.write(`mc: rehearsing ${plan.short} on staging — production is not touched until it is green\n`);
  const prepared = await prepareStage({
    plan, opts, env, root, holder, say, stdout, stderr, own,
    deps: { ...deps, gate: gateDeps.gate, suites: gateDeps.suites },
  });
  if (prepared.code != null) {
    if (prepared.note) refuse(prepared.note, prepared.stop || 'prepare');
    return prepared.code;
  }
  const rehearsal = opts.rehearse ? prepared.result.rehearsal : null;
  const gate = judgeGate({ ...withRehearsal(prepared.result, rehearsal?.state === RED ? rehearsal : null), plan, opts });
  const recorded = rehearsal?.state === RED ? gate : withRehearsal(gate, rehearsal);
  cells = gateRecord({ full: gate.full, exercise: recorded.exercise, rehearsal, without: opts.withoutRehearsal });
  if (opts.json) stdout.write(`${JSON.stringify({ gate: gateSummary(gate) }, null, 2)}\n`);
  else for (const line of gate.lines) stdout.write(`${line}\n`);
  if (!opts.json) {
    if (rehearsal) stdout.write(`${outcomeLine(rehearsal, { ships: !opts.rehearseOnly })}\n`);
    else if (!opts.withoutRehearsal) { const down = standsDown(root, { ...deps, env }); if (down) stdout.write(`${down.line}\n`); }
  }
  // Could not run: production untouched, and nothing is repaired — the fault is not in the commit.
  if (rehearsal?.state === COULD_NOT_RUN) {
    refuse(outcomeLine(rehearsal, { ships: !opts.rehearseOnly }).slice(4), 'rehearsal');
    stderr.write('mc: nothing was deployed\n');
    return 1;
  }
  // A red suite or rehearsal is repaired on production: the deploy stands on the runs that follow.
  // `--rehearse` alone reports, and a retry was the last attempt.
  const repairRed = (checks = []) => {
    if (opts.rehearseOnly || deps.retry) return null;
    const found = redOf({ rehearsal, exercise: gate.exercise });
    const id = deps.standing?.id || randomUUID();
    // The preparation is answered: the run that follows prepares anew.
    const preparation = readPreparation(root);
    if (preparation) patchPreparation(root, preparation.started, { answered: true }, { lock });
    const suites = (gate.exercise?.suites || [])
      .filter((suite) => suite.state === 'red' && !(rehearsal?.migration && suite.name === 'rehearsal'))
      .map((suite) => ({ name: suite.name, exit: suite.status ?? null, verdict: suite.verdict || [], output_path: suite.output_path || null, sha: plan.sha }));
    const red = `${found.by} of ${plan.short} red: ${found.why} — ${PRODUCTION_BRANCH} unchanged`;
    const held = heldNow();
    let move;
    let line;
    if (!held || held === plan.sha) {
      const made = deployRed({ deploy: id, head: plan.sha, suites, checks }, {
        root: historyRoot, lock, env, mendRoot: root,
        repair: (request) => (deps.mainRepair || requestMainRepair)({ ...request, ...(deps.mend || {}) }),
      });
      if (made.refused) {
        const why = `${found.why} is still red after ${MOVE_RUNS} runs`;
        deps.onRefuse?.({ note: why, code: 'red' });
        stderr.write(`mc: nothing shipped: ${why}\n`);
        return 1;
      }
      move = made.move.id;
      line = `${red}; repaired on production, run ${made.run} of ${MOVE_RUNS}`;
    } else {
      // An older tested version: `production` has moved on, so what is still red there is repaired by a move.
      move = startMove({ root: historyRoot, lock }, { why: 'deploy', source: 'production' }).move.id;
      line = `${red}; production holds a newer version, and the deploy ships that when it is tested`;
    }
    if (deps.standing) {
      standAgain({ root, lock }, id, { move, line });
      stderr.write(`mc: ${line}\n`);
      wake();
      return 1;
    }
    return stoodOn(standOnMove({ root, id, move, line, holder: holder.name, withoutRehearsal: opts.withoutRehearsal, lock }));
  };
  if (rehearsal?.migration) {
    const reason = `migration ${rehearsal.migration} failed in the rehearsal: ${rehearsal.reason}`;
    refuse(outcomeLine(rehearsal, { ships: !opts.rehearseOnly }).slice(4), 'rehearsal');
    stderr.write('mc: nothing was deployed\n');
    return repairRed([{
      key: `rehearsal:${rehearsal.migration}`, part: 'rehearsal', why: reason, sha: rehearsal.sha, started: rehearsal.at, verdict: [reason],
    }]) ?? 1;
  }
  if (gate.refusal) {
    const code = gateStopCode({ full: gate.full, exercise: gate.exercise });
    stopFull = gate.full;
    refuse(rehearsal?.state === RED ? outcomeLine(rehearsal, { ships: !opts.rehearseOnly }).slice(4) : gate.refusal.note, code);
    for (const line of gate.refusal.lines) stderr.write(`${line}\n`);
    if (code === 'full-run' || code === 'suites') repairLine({ stdout: stderr, root: repairRoot, deps });
    stderr.write('mc: nothing was deployed\n');
    return (code === 'red' ? repairRed() : null) ?? 1;
  }
  // The stop is settled: an earlier refused preparation's whole output is no longer wanted (a queued repair keeps its own).
  settleGateOutputs({ root, deps });
  if (byTag) {
    try {
      if (!remoteRehearsal) remoteRehearsal = await control('read');
      if (opts.rehearseOnly && remoteRehearsal.off) {
        stderr.write('mc: the rehearsal is switched off — mc deploy --rehearsal on\n'); return 1;
      }
      const notRehearsed = opts.withoutRehearsal || (!opts.rehearseOnly && (remoteRehearsal.off?.reason || (!remoteRehearsal.in_use && 'rehearsal not in use')));
      const body = [
        ...(notRehearsed ? [`NOT REHEARSED: ${notRehearsed}`] : []),
        ...planLines(plan).filter(l => /live now|would ship|production holds|tested version is|release can|release cannot|release is read|^mc:   /.test(l)).map(l => l.slice(4)),
      ].join('\n');
      const release = prepareTag({ root, path, plan, opts, holder: holder.name, cells, reading: plan.take_back, body, standing: deps.standing,
        deps: { ...deps, lock, git, ...deps.tag } });
      if (deps.standing) closeDeployCycle(deps.standing.id, { root: historyRoot, mendRoot: root, env, lock });
      wake();
      deps.onStand?.(readStanding({ root }).deploy);
      if (opts.json) stdout.write(`${JSON.stringify({ sha: release.sha, tag: release.tag, url: release.url, state: release.state })}\n`);
      else stdout.write(`mc: ${release.lines.at(-1)}\n`);
      if (deps.follow === false || deps.retry) return 1;
      return (deps.followStanding || followStanding)(release.id, { root, historyRoot, stdout, stderr, sleep: deps.sleep, said: release.lines });
    } catch (error) { stderr.write(`mc: ${error.message} — nothing was released\n`); return 1; }
  }
  if (opts.rehearseOnly) {
    if (rehearsal?.state !== GREEN) { stderr.write('mc: no rehearsal was run — mc deploy --rehearse again\n'); return 1; }
    const first = !readRehearsal(root).in_use;
    bindRehearsal(root, plan.sha, { lock });
    if (first) stdout.write('mc: the rehearsal binds from now on — every deploy rehearses first\n');
    return 0;
  }

  // The gate has passed and typing `mc deploy` was the decision: nothing is
  // asked. What happens next is the admission, and it is made now, under the
  // lock.
  // One deploy at a time, decided under the register's lock — milliseconds,
  // and nothing a merge round ever holds — rather than under the
  // repository's lease, which a merge round holds for its whole gate
  // (ruling 30: the deploy is its own process, beside the merger). Under the
  // lock the record is final: the check for a running deploy, the closing of
  // an abandoned row, the deployer's start and its row are one step.
  const startDeployer = deps.startDeployer || startDeployerDefault;
  // The same lock the row writers take, and held once: `withDeploysLock` runs
  // the writers called inside this step (`recordStart`, `closeInterrupted`,
  // `recordRefusal`) within this hold instead of waiting for it.
  const started = admit(() => {
    if (refuseRunning()) return null;
    // At most once: a withdrawn standing deploy, or one whose deployer was already started, starts none.
    if (deps.standing) {
      const record = readStanding({ root }).deploy;
      if (record?.id !== deps.standing.id || !standingActive(record)) return null;
      if (readDeploys(env).some((row) => row.holder === holder.name && row.outcome !== REFUSED)) return null;
    }
    // The ancestor rule once more, against the last deployed row as it stands now: a deploy that
    // landed since the reading may have moved production past this pick.
    const standing = (deps.lastDeploy || lastDeployRow)(env);
    const standingRef = standing ? liveCommitOf(standing.live_commit || standing.sha) : null;
    if (standingRef) {
      const standingFull = git(path, ['rev-parse', '--verify', `${standingRef}^{commit}`]);
      const forward = Boolean(standingFull) && standingFull !== plan.sha
        && git(path, ['merge-base', '--is-ancestor', standingFull, plan.sha]) !== null;
      if (!forward) {
        const why = `${short(standingRef)} is live now and ${plan.short} does not come after it — nothing newer can ship`;
        refuse(why, 'backwards');
        stderr.write(`mc: ${why}; nothing was deployed\n`);
        return null;
      }
    }
    // The floor once more: a take-back that landed since the reading is in the record now.
    const floorNow = takenBackFloor({ path, git, shas: (deps.takenBack || takenBackRead)(env) });
    if (floorNow.covers(plan.sha)) {
      const why = `${plan.short} ${floorNow.names(plan.sha)}; nothing ships`;
      refuse(why, 'taken-back');
      stderr.write(`mc: ${why}; nothing was deployed\n`);
      return null;
    }
    // A row still `running` whose process is gone is a deploy that died
    // without completing it: its repair is queued before this deployer empties
    // the log it left.
    for (const row of closeInterrupted({ alive, root, repair: deps.queueRepair, mend: deps.mend }, env)) {
      const when = String(row.started).slice(0, 16).replace('T', ' ');
      stdout.write(`mc: the deploy of ${short(row.sha)} started ${when} never came back — its row now says failed\n`);
    }
    // Before the deployer can write anything: the row exists, saying
    // `running`, before `npm run deploy` is started, and names the process the
    // deploy runs in so the next reader can tell it from one that died.
    const key = { started: new Date().toISOString(), sha: plan.sha };
    const job = {
      key, sha: plan.sha, worktree: source.worktree, own, holder: holder.name, json: opts.json, root,
      branch: PRODUCTION_BRANCH,
      ...(deps.retry ? { retry: true } : {}),
      ...(rehearsal ? { rehearsed: true, ...(rehearsal.pins ? { pins: rehearsal.pins } : {}), ...(rehearsal.green ? { checks: rehearsal.green } : {}) } : {}),
    };
    recordStart({
      sha: plan.sha, holder: holder.name, pid: process.pid, started: key.started, gate: cells, takeBack: reading,
    }, env);
    let deployer;
    try { deployer = startDeployer(job, { ...deps, stdout, stderr, env }); }
    catch (error) {
      recordEnd(key, { outcome: FAILED, stopped_at: 'start', note: `mc: the deployer could not be started (${error.message})` }, env);
      throw error;
    }
    // The one line the verb says about the start (nobody is asked): under the
    // lock, right after the deployer is started, and never before a refusal.
    if (deployer.pid) {
      recordPid(key, deployer.pid, env);
      stdout.write(`mc: deploying ${plan.short} to production in its own process (pid ${deployer.pid}) — after the gate round in flight, if any; the merge queue waits for it\n`);
    }
    return { key, deployer };
  });
  if (!started) return 1;
  const { key, deployer } = started;
  // A deployer run in this process — a test's — is run now, after its row is
  // written, and its exit code is the answer.
  if (deployer.inline) return deployer.inline();
  if (!deployer.pid) {
    const row = recordEnd(key, { outcome: FAILED, stopped_at: 'start', note: `mc: the deployer could not be started (${deployer.error || 'no pid'})` }, env);
    queueRepair({ row, holder: holder.name, deps, root });
    stderr.write(`mc: the deployer could not be started (${deployer.error || 'no pid'}) — nothing was deployed\n`);
    return 1;
  }
  // The live page resumes as soon as the deploy has started. The
  // shell command still follows by default; explicit --follow stays available.
  if (deps.follow === false) return 0;
  stdout.write(`mc: ^C stops watching, not the deploy; mc deploy --follow watches again\n`);
  return followDeploy({ log: deployer.log, pid: deployer.pid, key, env, stdout, deps });
}

/** The log of the preparation the record names, as a mend copies it: under its own name. */
function preparationLog(root) {
  const path = recordLogPath(root, readPreparation(root));
  return { name: basename(path), path };
}

/**
 * A technical stop queues one repair (`requestDeployRepair`, deploy-repair.js), the copies of the logs with it.
 * Never throws and never changes the deploy's exit code, row or output; the runner's retry queues nothing.
 */
function queueRepair({ row, code = '', holder, deps, root, full = null }) {
  try {
    if (!row) return null;
    const technical = classifyStop({ outcome: row.outcome, code });
    // The runner's retry queues nothing: it says what stopped it, and the runner counts it (D5).
    if (deps.retry) { deps.onStop?.({ row, code, technical }); return null; }
    if (!technical) return null;
    // A typed deploy refused because its full run could not start is a deploy's technical stop: its row keeps
    // origin `deploy`, so the one retry applies unchanged (D14), and it names whose checkout is held.
    const fullRun = code === 'full-run' ? { repo: REPO, holders: full?.run?.holders || [] } : {};
    return (deps.queueRepair || requestDeployRepair)({
      row, holder, root, ...(deps.mend || {}), ...fullRun,
      logs: [{ name: 'deploy.log', path: deployLogPath(root) }, preparationLog(root)],
    });
  } catch { return null; }
}

/**
 * The stop is settled — the gate is green, or a deploy ships: the whole output of the earlier refused preparations
 * is removed, except this preparation's own and what an unfinished repair names. Never throws.
 */
function settleGateOutputs({ root, deps }) {
  try {
    const held = [];
    for (const entry of readMainMends({ root, repo: REPO, ...(deps.mend || {}) })) {
      if (!MAIN_FINISHED.includes(entry.state)) held.push(entry.suite?.output_path, entry.check?.output_path);
    }
    const base = outputRoot(root);
    const pattern = new RegExp(`${base.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}/[^"\\s,;]+`, 'gu');
    for (const entry of readDeployMends({ root, ...(deps.mend || {}) })) {
      if (!FINISHED.includes(entry.state)) held.push(...(JSON.stringify(entry).match(pattern) || []));
    }
    return settleOutputs(root, { keep: readPreparation(root)?.started || null, held });
  } catch { return null; }
}

/** The one line of the reading about an open repair (D6); an unreadable state says nothing here. */
function repairLine({ stdout, root, deps }) {
  try {
    const { entry } = deployMendReading({ root, ...(deps.mend || {}) });
    const line = deployMendLine(entry);
    if (line) stdout.write(`${line}\n`);
  } catch { /* the reading goes on without it */ }
}

/** How often the deployer looks again at a gate round it is waiting for. */
export const GATE_POLL_MS = 5 * 1000;
/** How often a deploy asks again while another mc process holds disk admission. */
export const DISK_BUSY_RETRY_MS = 1000;
/** How long a deploy waits for a held disk admission before it refuses. */
export const DISK_BUSY_WAIT_MS = 10 * 60 * 1000;

/**
 * The deploy builds alone (Martin, 2026-10-10: *"den kilar in sig efter
 * pågående merge-process, kör själv, därefter fortsätter merge-kön"*). On an
 * 8 GB machine a bundle beside a merge round's `npm ci` and suite swapped for
 * 26 minutes (2026-10-10). The merger starts no round while the deploy's row
 * says `running`; this waits for the ones already in flight — any gate round,
 * `mc test`'s too, in either lane (ruling 34): a light round beside the bundle
 * is still a round beside the bundle. A session's gate is no round here. With a merger alive the gate must be free on two reads a
 * poll apart: a merger that read no deploy just before the row was written
 * takes the lock within that time.
 */
export async function waitForGate(job, deps = {}) {
  const stdout = deps.stdout || process.stdout;
  const root = job.root || workRoot(deps.env || process.env);
  // The first round in flight in any lane, heavy first, or null. The lock
  // files are in mc's home (`gate-lock.js`), not under the work root: read
  // there, this saw no round at all until 2026-10-10. The deploy goes when the
  // round is done.
  const rounds = deps.runningRounds || (() => runningRounds());
  const round = deps.runningRound || (() => Object.values(rounds() || {}).find(Boolean) || null);
  const merger = deps.readMerger || (() => readMerger({ root }));
  const sleep = deps.sleep || ((ms) => new Promise((resolve) => { setTimeout(resolve, ms); }));
  const deploy = (deps.mode ?? DEPLOY_MODE) === DEPLOY_MODE;
  let said = false;
  for (;;) {
    const running = round();
    if (!running) {
      if (said || !merger()) break;
      await sleep(GATE_POLL_MS);
      if (!round()) break;
      continue;
    }
    if (!said) {
      const after = deploy ? 'the merger starts no other while this deploy runs' : `the ${holdName({ mode: deps.mode })} takes the heavy lane after it`;
      stdout.write(`mc: waiting for the gate round of ${running.repo || 'a repository'} #${running.pr ?? '?'}${running.lane ? ` in the ${running.lane} lane` : ''} (pid ${running.pid}) to finish — ${after}\n`);
      said = true;
    }
    await sleep(GATE_POLL_MS);
  }
  if (said) stdout.write(deploy ? 'mc: the gate is free — deploying alone; the merge queue goes on after it\n' : 'mc: the gate is free — building with the heavy lane held\n');
}

/** Who holds the build lane, in words: its mode (a deploy, an iOS build) and pid. */
export function laneHolder(running) {
  const what = running?.mode || running?.repo || 'a round';
  return `${what}${running?.pr != null ? ` #${running.pr}` : ''}${running?.pid ? ` pid ${running.pid}` : ''}`;
}

/** How long it has held the lane: `40 s`, `3 min`, `2 h 5 min`; `age unknown` without a start. */
export function laneAge(since, now = new Date()) {
  const ms = now.getTime() - Date.parse(since || '');
  if (!Number.isFinite(ms) || ms < 0) return 'age unknown';
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return `${Math.floor(ms / 1000)} s`;
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

/**
 * The deploy holds the heavy lane while it builds (Martin, 2026-10-18:
 * *"Deploy ska ta tung lease"*). Waiting for the rounds in flight was not
 * enough: on 2026-10-18 the merger waited behind a deploy as it should, but
 * session `mc gate` runs went on beside the bundle, and the deploy took 40
 * minutes, the bundle alone 15. So once the gate is free the deployer takes
 * the heavy gate lock with `mode: 'deploy'`: `mc test` and the merger see a
 * heavy round, and a `mc gate` started meanwhile waits for it before its tests
 * (`await-deploy.js`). A round that took the lock between the wait and the
 * take is waited for again. True when this process holds it; a lock that
 * could not be written is no reason not to deploy.
 *
 * An iOS build holds it the same way, as `deps.mode` `'ios-build'`
 * (`buildIos`, ios-build.js; `buildSim`, ios-sim-build.js): they exclude each
 * other through this lock, and one that finds it held says once who holds it
 * and for how long (`waiting for the build lane (<holder>, <age>)`).
 */
export async function holdBuildLane(job, deps = {}) {
  const take = deps.takeGateLock || takeGateLock;
  const root = job.lockRoot || mcHome(deps.env || process.env);
  const mode = deps.mode ?? DEPLOY_MODE;
  const stdout = deps.stdout || process.stdout;
  let said = false;
  for (;;) {
    await waitForGate(job, deps);
    const held = take({ repo: mode, pr: null, mode, root, lane: BUILD_LANE });
    if (held.ok) return held.took;
    if (held.error) throw new Error(held.error);
    // Who holds it, once: a build waiting behind another looks like a hang otherwise.
    if (held.running && !said) {
      stdout.write(`mc: waiting for the build lane (${laneHolder(held.running)}, ${laneAge(held.running.since, (deps.now || (() => new Date()))())})\n`);
      said = true;
    }
    // A round that took the lane between the wait and the take: without this, a busy loop.
    await (deps.sleep || ((ms) => new Promise((resolve) => { setTimeout(resolve, ms); })))(GATE_POLL_MS);
  }
}

/**
 * Everything after the admission, in the deployer's own process: the round in
 * flight waited for (`waitForGate`), the worktree fast-forwarded to
 * `origin/main`, the script run there, the row completed with the sha that
 * shipped. No repository lease is held (rulings 26, 30), and the merger lands nothing
 * while the row says `running` — but the heavy gate lock is, for the whole deploy
 * (`holdBuildLane`), and in mc's own worktree so is the worktree's holder, taken
 * before the placing and kept until the script has exited (`takeHolder`).
 */
export async function ship(job, deps = {}) {
  let code;
  try { code = await shipJob(job, deps); } catch (error) { queueShipStop(job, deps); throw error; }
  if (code !== 0) queueShipStop(job, deps);
  return code;
}

/** The deployer's own stop is queued from the row it ended with (`failed`, any `stopped_at`); the runner's retry queues nothing. */
function queueShipStop(job, deps) {
  try {
    const env = deps.env || process.env;
    const row = readDeploys(env).findLast((item) => item.started === job.key?.started);
    queueRepair({ row, holder: job.holder, deps: { ...deps, retry: deps.retry || job.retry }, root: job.root || workRoot(env) });
  } catch { /* the deploy's own outcome is unchanged */ }
}

async function shipJob(job, deps = {}) {
  const stdout = deps.stdout || process.stdout;
  const stderr = deps.stderr || process.stderr;
  const env = deps.env || process.env;
  const git = deps.git || tryGit;
  const { key, sha, worktree, own } = job;
  const progress = deployProgress(job, { env });
  let tail = '';
  let scriptRan = false;
  let holding = false;
  let fastForwarded = false;
  let releaseHolder = null;
  // The branch the script runs on: `production`.
  const branch = job.branch || null;
  // Never throws: it runs in the `finally` that lets go of the holder and the lane.
  const detachBranch = () => {
    try {
      if (!branch || !releaseHolder || git(worktree, ['symbolic-ref', '--quiet', '--short', 'HEAD']) !== branch) return;
      if (git(worktree, ['switch', '--detach']) !== null) return;
    } catch { /* said below */ }
    stderr.write(`mc: could not detach the deploy worktree from ${branch}\n`);
  };
  try {
    progress.report('waiting', 'Waiting for deployment lane');
    holding = await holdBuildLane(job, { ...deps, stdout });
    progress.report('prepare', 'Preparing deploy worktree');
    // mc's own worktree: one holder at a time (the suites of an exercise, `mc
    // language` and this deployer never stand in it together), taken before the
    // tree is placed or read and kept until the script has exited; then placed at
    // the pick by the function the exercise placed it with (`placeWorktree`), so
    // what the suites measured and what is built are the same tree. A tree moved
    // after the measuring is put back.
    if (own) {
      const taken = await (deps.takeHolder || takeHolder)({
        env, verb: 'deploy', say: (line) => stdout.write(`${line}\n`), now: deps.clock, sleep: deps.sleep, alive: deps.alive, lock: deps.holderLock,
      });
      if (!taken.ok) {
        recordEnd(key, { outcome: FAILED, stopped_at: 'held', note: `mc: ${taken.reason}` }, env);
        stderr.write(`mc: ${taken.reason} — nothing was deployed; mc deploy again waits for it once more\n`);
        return 1;
      }
      releaseHolder = taken.release;
      const placed = placeWorktree({ worktree, sha, git,
        ...(branch ? { branch } : {}),
      });
      if (!placed.ok) {
        const stood = placed.stopped_at === 'moved' || placed.stopped_at === 'unreadable';
        recordEnd(key, {
          ...(stood && placed.head ? { sha: placed.head } : {}),
          outcome: FAILED,
          stopped_at: stood ? 'moved' : placed.stopped_at,
          note: `mc: ${placed.reason}`,
        }, env);
        if (placed.lines.length) for (const line of placed.lines) stderr.write(`${line}\n`);
        else if (placed.stopped_at === 'moved' && placed.head) {
          stderr.write(`mc: main in ${worktree} stands on ${short(placed.head)}, not ${short(sha)} — the commit the full run and the suites measured (${placed.reason}); run the deploy again — nothing was deployed\n`);
        } else stderr.write(`mc: ${placed.reason}; run the deploy again — nothing was deployed\n`);
        return 1;
      }
      if (placed.moved) stdout.write(`mc: ${placed.how === 'reset' ? 'moved' : 'fast-forwarded'} ${branch || 'main'} in ${worktree} to ${short(sha)}\n`);
      for (const line of strayLines(placed.strays)) stdout.write(`${line}\n`);
    } else {
      // Anywhere but mc's own worktree the one movement of somebody else's checkout
      // this verb may make is a fast-forward to the sha the gate measured
      // (2026-11-14) — not to whatever `origin/main` is by now, which no full run
      // and no suite has seen. `--ff-only` on a tree already proved clean and not
      // ahead, so it either fast-forwards or does nothing. A tree that stands past
      // the pick is left alone and the check below refuses it, naming the commit
      // that stood.
      const state = worktreeState({ worktree, git });
      const head = git(worktree, ['rev-parse', '--verify', 'HEAD']);
      const ancestor = (older, newer) => Boolean(older && newer) && git(worktree, ['merge-base', '--is-ancestor', older, newer]) !== null;
      const past = Boolean(head) && head !== sha && ancestor(sha, head);
      let behind = false;
      if (state.behind && !past) {
        if (git(worktree, ['merge', '--ff-only', sha]) === null) {
          recordEnd(key, { outcome: FAILED, stopped_at: 'fast-forward', note: `mc: could not fast-forward main in ${worktree} to ${short(sha)}` }, env);
          stderr.write(`mc: git merge --ff-only ${short(sha)} failed in ${worktree} — nothing was deployed\n`);
          return 1;
        }
        behind = true;
      }
      // Read again after the fast-forward, because the fast-forward can dirty
      // it: a commit that drops lines from `.gitignore` turns files that were
      // ignored a moment ago into untracked ones (2026-10-09). Somebody else's
      // checkout is theirs to look at, and mc says so instead of letting the
      // script's preflight say it later.
      const strays = strayPaths(worktreeState({ worktree, git }).dirty);
      if (strays && behind) {
        recordEnd(key, { outcome: FAILED, stopped_at: 'dirty', note: `mc: main is dirty in ${worktree} after the fast-forward — ${strays.length} untracked file(s)` }, env);
        stderr.write(`mc: the fast-forward left ${strays.length} untracked file${strays.length === 1 ? '' : 's'} in ${worktree} — likely ignored until the commit that came in:\n`);
        for (const file of strays.slice(0, 5)) stderr.write(`mc:   ${file}\n`);
        if (strays.length > 5) stderr.write(`mc:   … and ${strays.length - 5} more\n`);
        stderr.write('mc: remove them there and run this again — nothing was deployed\n');
        return 1;
      }
      if (behind) fastForwarded = true;
    }

    // What ships is what that worktree stands on now, read rather than
    // assumed — and it is the sha the gate measured, or nothing. The merger
    // lands and fetches all the time, and a main checkout moved between the
    // gate's end and the deployer's placing stands on a commit no full run and no suite has
    // seen: that is a refusal, never a deploy of "main as it is now" (which it
    // was until 2026-11-14, after two rows had named the wrong sha, 2026-09-14
    // and 2026-09-19). The row is completed with the sha that stood.
    const shipping = git(worktree, ['rev-parse', '--verify', 'HEAD']) || sha;
    if (fastForwarded) stdout.write(`mc: fast-forwarded main in ${worktree} to ${short(shipping)}\n`);
    if (shipping !== sha) {
      recordEnd(key, { sha: shipping, outcome: FAILED, stopped_at: 'moved', note: `mc: main in ${worktree} stands on ${short(shipping)}, not ${short(sha)}, the commit that was measured` }, env);
      stderr.write(`mc: main in ${worktree} stands on ${short(shipping)}, not ${short(sha)} — the commit the full run and the suites measured; run the deploy again — nothing was deployed\n`);
      return 1;
    }

    const spawnDeploy = deps.spawnDeploy || spawnDeployDefault;
    // What production's errors were in the 24 hours before this deploy, kept for
    // the check that follows it (docs/technical/mc-deploy.md, *The check after a
    // deploy*). Bounded at a minute and never anything but a note: a script that
    // fails, hangs or is missing is written into the before file and the deploy
    // goes on, as if nothing had been asked. Only the real spawn reads for real:
    // a fixture with its own spawn reads what `deps.beforeReading` gives, or
    // nothing, and no fixture reaches production.
    const beforeReading = deps.beforeReading || (deps.spawnDeploy ? null : takeBeforeReading);
    if (beforeReading) {
      progress.report('prepare', 'Reading production errors before the deploy');
      try {
        const reading = await beforeReading({ path: worktree, sha: shipping, started: key.started, env });
        if (reading && reading.ok === false) {
          (job.json ? stderr : stdout).write(`mc: the error reading before the deploy was not made (${reading.why}) — the deploy goes on; its check will say it could not compare\n`);
        }
      } catch { /* a reading that throws is a reading not made; the deploy is unchanged */ }
    }
    // The disk (disk-pressure.js), asked at the spawn itself: under 20 GB the
    // deploy waits for a cleanup for space, which runs in a process of its own,
    // and no script unless the line is restored. A reading that fails refuses
    // too. Only on the real spawn: a fixture with its own and no `disk` touches
    // no disk of this machine.
    const disk = deps.disk !== undefined ? deps.disk : (deps.spawnDeploy ? null : mcDiskPressure({ env, say: (line) => stdout.write(`mc: ${line}\n`) }));
    let diskAdmission;
    if (disk) {
      progress.report('prepare', 'Checking disk capacity');
      // Another mc process holding the admission lease is a moment, not a
      // verdict: the runner holds it through a session's allocation and spawn.
      // The deploy waits for it, bounded, as the runner itself retries; only a
      // lease still held after DISK_BUSY_WAIT_MS refuses (2026-11-14: a deploy
      // refused at 312 GB free because a lane was starting). The policy's lock
      // held past its own short wait is the same moment (2026-12-26).
      const sleep = deps.sleep || ((ms) => new Promise((resolve) => { setTimeout(resolve, ms); }));
      const clock = deps.clock || (() => Date.now());
      const asked = { trigger: 'deploy', what: 'the deploy script', hold: true, sleep, clock };
      let admitted;
      let waited = false;
      let busySince = null;
      for (;;) {
        admitted = await (disk.admitWaiting || disk.admit)(asked);
        if (admitted.admitted || !(admitted.busy || admitted.locked)) break;
        busySince ??= clock();
        if (clock() - busySince >= DISK_BUSY_WAIT_MS) break;
        if (!waited) { stdout.write(`mc: waiting for the disk admission — ${admitted.reason}\n`); waited = true; }
        await sleep(DISK_BUSY_RETRY_MS);
      }
      diskAdmission = admitted;
      if (!admitted.admitted) {
        recordEnd(key, { outcome: FAILED, stopped_at: 'disk', note: `mc: ${admitted.line}` }, env);
        stderr.write(`mc: ${admitted.line} — nothing was deployed\n`);
        return 1;
      }
    }
    const onOutput = (chunk) => {
      tail = (tail + chunk).slice(-OUTPUT_TAIL);
      progress.output(chunk);
    };
    // While the script runs, the disk is read every minute even with no
    // runner, and a cleanup for space starts below 30 GB. The deploy is never
    // stopped for it: what it already writes is its own.
    const every = deps.every || ((ms, fn) => { const timer = setInterval(fn, ms); timer.unref?.(); return () => clearInterval(timer); });
    const stopMonitor = disk ? every(DISK_POLL_MS, () => disk.poll({ trigger: 'deploy-monitor' }).catch(() => null)) : null;
    let result;
    try {
      progress.report('prepare', 'Starting deploy script');
      scriptRan = true;
      // The container images the rehearsal built are the ones production uses.
      const spawnEnv = {
        ...env,
        ...(branch ? { MEMORO_DEPLOY_BRANCH: branch } : {}),
        ...(job.pins ? { MEMORO_DEPLOY_PINS_IN: job.pins } : {}),
      };
      const pending = spawnDeploy({ cwd: worktree, env: spawnEnv, sha: shipping, onOutput, stdout, stderr });
      diskAdmission?.release?.();
      result = await pending;
    } finally {
      diskAdmission?.release?.();
      stopMonitor?.();
    }
    const said = readScriptOutput(tail);
    const ok = result.code === 0;
    // A branch the script made is landed through a pull request, whatever the
    // deploy's outcome; failing to open it changes neither the exit code nor
    // the outcome (`openBranchPr` never throws).
    const pin = said.branch
      ? await openBranchPr({
        worktree,
        branch: said.branch,
        short: short(shipping),
        repo: REPO,
        git,
        gh: deps.gh || ((args) => ghCommand(args, worktree)),
        merge: deps.merge || mergeRun,
        stdout: job.json ? stderr : stdout,
        stderr,
      })
      : null;
    recordEnd(key, {
      sha: shipping,
      outcome: ok ? DEPLOYED : FAILED,
      build: said.build,
      live_commit: said.live_commit,
      live_build: said.live_build,
      stopped_at: ok ? '' : said.stopped_at,
      note: endNote({ result, said, ok, pin }),
      ...versionCells(said.versions),
    }, env);

    if (result.error) stderr.write(`mc: could not run npm run deploy in ${worktree} — ${result.error}\n`);
    if (result.signal) stderr.write(`mc: the deploy was killed by ${result.signal}\n`);
    if (pin) {
      const out = job.json ? stderr : stdout;
      if (pin.number) out.write(`mc: ${said.branch} → ${pin.ref}${pin.url ? ` ${pin.url}` : ''}${pin.queued ? ' — queued for the merger' : ' — opened, not queued'}\n`);
      if (pin.error) stderr.write(`mc: the pull request for ${said.branch} — ${pin.error}; the deploy's outcome is unchanged\n`);
    }
    if (job.json) stdout.write(`${JSON.stringify({ sha: shipping, exit_code: result.code, deployed: ok, ...said, ...(pin ? { pin_pr: pin.number } : {}) }, null, 2)}\n`);
    else if (!ok) stderr.write(failureLine(result.code, said, result.interrupted));
    else if (said.live_commit) {
      const retried = said.retries ? ` (after ${retryCount(said.retries)})` : '';
      stdout.write(`mc: deployed ${short(said.live_commit)} as build ${said.live_build}, verified live${retried}\n`);
    }
    if (ok) {
      await keepStagingBookmarks(job, { deps, env, git, sha: shipping, stdout, stderr });
      await removeReleaseChecks(job, { deps, env, git, sha: shipping, stdout, stderr });
    }
    return result.code;
  } catch (error) {
    // A throw is not a deploy that finished: the row would otherwise stay
    // `running` for a failure mc itself caused, and the throw goes on up.
    const said = readScriptOutput(tail);
    recordEnd(key, {
      outcome: FAILED,
      stopped_at: said.stopped_at,
      note: `mc: ${error?.message || error}`,
      ...(scriptRan ? versionCells(said.versions) : {}),
    }, env);
    throw error;
  } finally {
    detachBranch();
    releaseHolder?.();
    if (holding) (deps.releaseGateLock || releaseGateLock)({ root: job.lockRoot || mcHome(env), lane: BUILD_LANE });
  }
}

/**
 * After a rehearsed commit has shipped, staging's databases are bookmarked: the
 * next rehearsal puts staging back there. Never anything but a warning — the
 * deploy is made, and staging is rebuilt when no bookmark was kept. A fixture
 * with its own spawn and no `stagingOps` reaches no staging.
 */
async function keepStagingBookmarks(job, { deps, env, git, sha, stdout, stderr }) {
  if (!job.rehearsed || (deps.spawnDeploy && !deps.stagingOps)) return;
  const say = (line) => (job.json ? stderr : stdout).write(`${line}\n`);
  let ops = null;
  try {
    const make = deps.stagingOps || (await import('../rehearsal-staging.js')).stagingOps;
    ops = make({ sha, branch: null, source: job.path, env, say, git });
    await keepBookmarks({ ops, root: job.root, sha, lock: deps.lock });
  } catch (error) {
    stderr.write(`mc: staging's bookmarks were not kept — ${error.message}; the next rehearsal rebuilds staging if it needs to\n`);
  } finally {
    try { await ops?.close?.(); } catch (error) { stderr.write(`mc: ${error.message}\n`); }
  }
}

/** The release checks a shipped rehearsal stood green on leave main through a pull request (`release-checks.js`). */
async function removeReleaseChecks(job, { deps, env, git, sha, stdout, stderr }) {
  const out = job.json ? stderr : stdout;
  await removeShippedChecks({
    root: job.root, worktree: job.worktree, sha, green: job.checks, repo: REPO, env, git,
    gh: deps.gh || ((args) => ghCommand(args, job.worktree)), merge: deps.merge || mergeRun,
    stdout: out, stderr, now: deps.clock, lock: deps.lock,
  });
}

/* ------------------------------------------------------------ preparation */

const PREPARER_RUN = fileURLToPath(new URL('../deploy-prepare-run.js', import.meta.url));

/**
 * The preparation, started detached: `deploy-prepare-run.js` with the job as
 * its one argument, its output in its own log (`job.log`, which the record
 * names: `deploy-prepare-<started>.log`). Its own process group
 * — a terminal lost on the way, over SSH or at the page, reaches only the
 * watcher. `{ pid, log }`, or `{ pid: null, error }`.
 */
export function startPreparerDefault(job, { env = process.env, spawnProcess = spawn, priority = deployPriority } = {}) {
  return startDetached(job, {
    script: join('src', 'mc', 'deploy-prepare-run.js'), fallback: PREPARER_RUN, log: job.log || preparationLogPath(job.root, job.started),
    cwd: job.path, env, spawnProcess, before: priority({ env }),
  });
}

/** One line for a preparation of `plan.sha` that is running, or null. */
function preparationInFlight({ root, plan, alive }) {
  const record = readPreparation(root);
  if (!record || record.sha !== plan.sha || preparationState(record, { alive }) !== 'running') return null;
  return `mc: ${plan.short} is being prepared (${STAGE_WORDS[record.stage] || record.stage}, pid ${record.pid}) — mc deploy joins it`;
}

function preparationStopNote(record) {
  return `the preparation of ${short(record.sha)} was stopped: ${record.reason}`;
}

function watchedStop(root, started, latest = readPreparation(root)) {
  if (latest?.started === started) return latest.result === 'stopped' ? latest : null;
  return preparationDetails(root, started).stop || null;
}

/**
 * Everything before the deployer, in a process of its own: the full run of
 * the commit that would ship and the app used (`deploy-prepare.js`).
 *
 * The record decides, under the register's lock, and exactly by sha: a
 * preparation of this commit that is running is joined (watched, not started
 * again); one that finished and answers these flags is read; anything else — none,
 * an interrupted one, a failed one, one of another main — starts a new one,
 * and says so in one line. The watching is this process's; a lost terminal
 * ends it and nothing else.
 *
 * `{ result }` when the measurements are in, else `{ code, note }`: the exit
 * code the deploy ends with and, for a refusal, the row's note.
 */
async function prepareStage({ plan, opts, env, root, holder, say, stdout, stderr, deps, own = false, again = false }) {
  const alive = deps.alive || processAlive;
  const lock = deps.lock || realLock;
  const startPreparer = deps.startPreparer || startPreparerDefault;
  const when = (at) => String(at || '').slice(0, 16).replace('T', ' ');

  const chosen = lock(root, () => {
    const record = readPreparation(root);
    const state = preparationState(record, { alive });
    const same = record?.sha === plan.sha;
    if (same && state === 'running') return { join: record };
    if (record && !same && state === 'running') return { busy: record };
    if (state === 'stopped') {
      // In particular, don't move the shared checkout while the stopped
      // preparer is still unwinding its local exercise.
      const commandLine = deps.commandLine || commandLineOf;
      const local = preparationDetails(root, record.started).groups || {};
      if ((alive(record.pid) && preparerOf(record, commandLine(record.pid))) ||
          Object.entries(local).some(([pid, identity]) => recordedGroupState(Number(pid), identity, deps) !== 'gone')) {
        return { draining: record };
      }
      archivePreparationStop(root, record);
    }
    // A finished preparation is the gate's answer only while the history still says what
    // it recorded: a full run that has been written since (a red where it read green, or
    // the other way) makes it a measurement of an older state of the same commit.
    let stale = null;
    if (same && state === 'done' && !record.answered && preparationServes(record, opts) && rehearsalStands(record.result, { rehearse: opts.rehearse, live: plan.live })) {
      const historyRoot = deps.gate?.root ?? mcHome(env);
      const runs = (deps.gate?.history || readNightlyHistory)(plan.path, { root: historyRoot }).runs;
      // Read as the preparation read it (`measureFull`): a head a move made tested has no whole run of its own.
      const now = fullRunVerdict(withMoveVerdicts(runs, { root: historyRoot }), record.sha).state;
      const then = record.result?.full?.state;
      if (now === then) return { done: record };
      stale = `mc: the preparation of ${plan.short} read the full run as ${then}, the history says ${now} now — preparing again`;
    }

    let said = stale;
    if (stale) { /* said above */ } else if (record && !same) {
      said = `mc: the last preparation was of ${short(record.sha)}${state === 'running' ? ' and is still running' : ''}, main is ${plan.short} now — starting a new one, of ${plan.short}`;
    } else if (record && state === 'stopped') {
      said = `mc: the preparation of ${plan.short} started ${when(record.started)} was stopped: ${record.reason} — starting a new one`;
    } else if (record && state === 'interrupted') {
      said = `mc: the preparation of ${plan.short} started ${when(record.started)} was interrupted at ${STAGE_WORDS[record.stage] || record.stage} — starting a new one`;
    } else if (record && state === 'failed') {
      said = `mc: the preparation of ${plan.short} failed (${record.error}) — starting a new one`;
    } else if (record && state === 'done') {
      said = `mc: the preparation of ${plan.short} no longer answers for it — preparing again`;
    }
    const started = new Date(Math.max(Date.now(), (Date.parse(record?.started) || 0) + 1)).toISOString();
    // Each preparation its own log, named in its record (`deploy-prepare.js`).
    const log = preparationLogPath(root, started);
    const job = { root, sha: plan.sha, path: plan.path, started, log, holder: holder.name, ownWorktree: own,
      ...(opts.rehearse ? { rehearse: true, live: plan.live } : {}) };
    // The record is written before the process exists, so that its first
    // word about itself finds it and a second asker finds it too.
    if (!writePreparation(root, { sha: plan.sha, pid: null, started, stage: 'starting', log, holder: holder.name,
      ...(opts.rehearseOnly ? { rehearse_only: true } : {}),
      // What `production` holds, in the terminal's words, for the page's deploy line.
      ...(plan.on && plan.pick?.green === plan.sha ? { holds: productionLine(plan, new Date()).replace(/^mc: /u, '') } : {}) })) {
      return { error: 'the preparation record could not be written' };
    }
    const preparer = startPreparer(job, { ...deps, stdout, stderr, env });
    if (preparer.pid) patchPreparation(root, started, { pid: preparer.pid }, { lock: (r, fn) => fn() });
    else patchPreparation(root, started, { stage: 'done', ended: new Date().toISOString(), error: `the preparation could not be started (${preparer.error || 'no pid'})` }, { lock: (r, fn) => fn() });
    return { started: { job, preparer }, said };
  }, { name: 'deploy-prepare', strict: true });

  if (chosen.busy) {
    const note = `a preparation of ${short(chosen.busy.sha)} is still running (${STAGE_WORDS[chosen.busy.stage] || chosen.busy.stage}, pid ${chosen.busy.pid}, since ${when(chosen.busy.started)})`;
    stderr.write(`mc: ${note} — let it finish, or stop it with mc deploy --stop-preparation "<reason>"; mc deploy --follow watches it; nothing was deployed\n`);
    return { code: 1, note, stop: 'running' };
  }
  if (chosen.draining || chosen.error) {
    const note = chosen.error || `${preparationStopNote(chosen.draining)}; its processes are still ending`;
    stderr.write(`mc: ${note} — nothing was deployed\n`);
    return { code: 1, note, stop: chosen.draining ? 'stopped' : 'prepare' };
  }

  let record;
  let watch;
  if (chosen.done) {
    say(`mc: ${plan.short} was prepared ${when(chosen.done.ended)} — the gate's answer is read from that, nothing is measured again`);
    // The measurement is read; the mends holding its red are read as they are now.
    const { result } = chosen.done;
    return { result: { ...result, full: withMendsNow(result.full, { env, deps: deps.gate || {} }) } };
  }
  if (chosen.join) {
    record = chosen.join;
    say(`mc: ${plan.short} is already being prepared (${STAGE_WORDS[record.stage] || record.stage}, pid ${record.pid}, since ${when(record.started)}) — following it, not starting a second`);
    watch = { pid: Number(record.pid), log: recordLogPath(root, record) };
  } else {
    if (chosen.said) say(chosen.said);
    const { job, preparer } = chosen.started;
    record = { started: job.started };
    if (!preparer.pid) {
      const note = `the preparation could not be started (${preparer.error || 'no pid'})`;
      stderr.write(`mc: ${note} — nothing was deployed\n`);
      return { code: 1, note, stop: 'prepare' };
    }
    say(`mc: preparing ${plan.short} in its own process (pid ${preparer.pid}) — the full run and the suites; a lost terminal does not stop it, mc deploy joins it`);
    if (preparer.inline) await preparer.inline();
    else watch = { pid: preparer.pid, log: preparer.log || job.log };
  }
  if (watch) {
    const stopped = await followLog({
      log: watch.log, pid: watch.pid, stdout, deps,
      finished: () => Boolean(watchedStop(root, record.started)),
      stopped: `the preparation goes on (pid ${watch.pid}); mc deploy joins it`,
    });
    if (stopped !== null) return { code: stopped };
  }
  const ended = readPreparation(root);
  const stopped = watchedStop(root, record.started, ended);
  if (stopped) {
    const note = preparationStopNote(stopped);
    stderr.write(`mc: ${note} — nothing was deployed; mc deploy starts a new one\n`);
    return { code: 1, note, stop: 'stopped' };
  }
  if (!ended || ended.started !== record.started) {
    // Another asker moved the record on while this one watched: main moved.
    const note = `the preparation of ${plan.short} was replaced by a newer one while it was watched`;
    stderr.write(`mc: ${note} — mc deploy again joins the newer one; nothing was deployed\n`);
    return { code: 1, note, stop: 'replaced' };
  }
  const state = preparationState(ended, { alive });
  if (state === 'done' && ended.result) {
    if (preparationServes(ended, opts)) return { result: ended.result };
    // A joined preparation was started without what this asker needs (the
    // rehearsal, say): the same rule as a finished one — prepare again. Once: a
    // preparation this asker started has its flags.
    if (!again) return prepareStage({ plan, opts, env, root, holder, say, stdout, stderr, deps, own, again: true });
    const note = `the preparation of ${plan.short} did not measure what this deploy needs`;
    stderr.write(`mc: ${note} — nothing was deployed\n`);
    return { code: 1, note, stop: 'prepare' };
  }
  const why = state === 'failed' ? `failed — ${ended.error}` : `was interrupted at ${STAGE_WORDS[ended.stage] || ended.stage} (its process is gone)`;
  const note = `the preparation of ${plan.short} ${why}`;
  stderr.write(`mc: ${note} — nothing was deployed; mc deploy starts a new one\n`);
  return { code: 1, note, stop: 'prepare' };
}

/** How long a stop waits for the preparer and its full run's groups to end before it ends them itself. */
export const STOP_WAIT_MS = 60_000;

/** A process's whole command line (Linux `/proc`), or null when it cannot be read. */
function commandLineOf(pid) {
  try { return readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0'); } catch { return null; }
}

/** The preparer's script and exact job, not arbitrary substrings of its argv. */
function preparerOf(record, argv) {
  if (!argv?.[1] || basename(argv[1]) !== basename(PREPARER_RUN)) return false;
  try {
    const job = JSON.parse(argv[2]);
    return job.sha === record.sha && job.started === record.started;
  } catch { return false; }
}

/**
 * `mc deploy --stop-preparation "<reason>"`: the preparation that is running,
 * stopped on purpose. Under the register's lock it reads the record, makes sure
 * its pid lives and is the preparer of that record's sha and start, writes
 * `ended`, `result: 'stopped'` and the reason into it, and only then sends the
 * preparer SIGTERM — so the record says `stopped` before anything ends, and the
 * preparer's own end never writes over it. Then it waits up to `STOP_WAIT_MS`
 * for the preparer and the groups its full run's claim recorded to end, and
 * kills those still alive. No mend: a stop is a person's, not a fault.
 * A standing deploy whose deployer has not started is withdrawn first; a move it stands on goes on.
 * 0 stopped or withdrawn, 1 none running.
 */
async function stopPreparation(reason, { env, stdout, stderr, deps }) {
  const root = deps.root || workRoot(env);
  const lock = deps.lock || realLock;
  const alive = deps.alive || processAlive;
  const identityOf = deps.identityOf || readLinuxIdentity;
  const kill = deps.kill || ((pid, signal) => process.kill(pid, signal));
  const commandLine = deps.commandLine || commandLineOf;
  const sleep = deps.sleep || ((ms) => new Promise((resolve) => { setTimeout(resolve, ms); }));
  const clock = deps.clock || (() => Date.now());
  const historyRoot = deps.gate?.root ?? mcHome(env);

  let withdrawn = null;
  let deploying = null;
  let stopped;
  try {
    // Under the deploys lock: the admission that starts a deployer reads the standing deploy under it.
    withDeploysLock(env, () => {
      const { deploy } = readStanding({ root });
      if (!standingActive(deploy)) return;
      deploying = readDeploys(env).findLast((row) => row.holder === deploy.runner_holder && row.outcome !== REFUSED) || null;
      if (!deploying) withdrawn = withdrawStanding({ root, historyRoot, reason, lock, env });
    }, { lock, root, name: 'deploy', strict: true });
    withdrawn?.release();
    if (withdrawn) stdout.write(`mc: ${withdrawn.line}\n`);
    else if (deploying) stdout.write(`mc: ${short(deploying.sha)} is being deployed to production — it cannot be withdrawn\n`);
    stopped = lock(root, () => {
      const record = readPreparation(root);
      if (preparationState(record, { alive }) !== 'running' || !record.pid) return null;
      const pid = Number(record.pid);
      if (!alive(pid) || !preparerOf(record, commandLine(pid))) return null;
      const identity = identityOf(pid);
      if (!writePreparation(root, { ...record, ended: new Date(clock()).toISOString(), result: 'stopped', reason })) {
        throw new Error(`the record ${record.started} could not be written`);
      }
      // Re-read just before signalling: the register lock doesn't keep a
      // process alive, or prevent its pid from being handed to another job.
      const error = preparerOf(record, commandLine(pid)) && linuxIdentityStatus(identity, identityOf(pid), true) !== 'stale'
        ? signal(pid, 'SIGTERM') : null;
      return { record, identity, error };
    }, { name: 'deploy-prepare', strict: true });
  } catch (error) {
    stderr.write(`mc: could not record the preparation stop (${error.message}) — nothing was stopped\n`);
    return 1;
  }

  if (!stopped) {
    if (withdrawn) return 0;
    stdout.write('mc: no preparation is running — nothing was stopped\n');
    return 1;
  }
  const { record, identity } = stopped;
  const pid = Number(record.pid);
  function signal(target, name) {
    try { kill(target, name); return null; }
    catch (error) { return error; }
  }
  const errors = [];
  if (stopped.error && stopped.error.code !== 'ESRCH') errors.push(`SIGTERM to pid ${pid}: ${stopped.error.message}`);
  const groups = new Map();
  const outstanding = () => {
    for (const claim of claimsOf(pid, { root: historyRoot }).filter((one) => one.preparation === record.started)) {
      for (const pgid of claim.groups || []) groups.set(pgid, claim.group_ids?.[pgid]);
    }
    for (const [pgid, id] of Object.entries(preparationDetails(root, record.started).groups || {})) groups.set(Number(pgid), id);
    const processState = () => {
      if (!alive(pid)) return 'gone';
      const status = linuxIdentityStatus(identity, identityOf(pid), true);
      if (status === 'stale') return 'gone';
      if (status === 'same' && preparerOf(record, commandLine(pid))) return 'running';
      return 'unverified';
    };
    return [
      { id: pid, name: `pid ${pid}`, state: processState },
      ...[...groups].map(([pgid, id]) => ({
        id: -pgid, name: `group ${pgid}`, state: () => recordedGroupState(pgid, id, deps),
      })),
    ].filter((target) => target.state() !== 'gone');
  };
  const wait = async (ms, poll) => {
    const deadline = clock() + ms;
    let left = outstanding();
    while (left.length && clock() < deadline) {
      await sleep(Math.min(poll, deadline - clock()));
      left = outstanding();
    }
    return left;
  };
  try {
    let left = await wait(STOP_WAIT_MS, 1000);
    const forced = [];
    for (const target of left) {
      if (target.state() !== 'running') continue; // Gone, reused, or not safe to signal.
      const error = signal(target.id, 'SIGKILL');
      if (!error) forced.push(target.name);
      else if (error.code !== 'ESRCH') errors.push(`SIGKILL to ${target.name}: ${error.message}`);
    }
    if (forced.length) left = await wait(2_000, 100);
    else left = outstanding();
    if (left.length) errors.push(left.map((target) => `${target.name} ${target.state() === 'unverified' ? 'could not be verified' : 'is still running'}`).join(', '));
    if (errors.length) stderr.write(`mc: preparation stop recorded — ${errors.join('; ')}; no mend is queued\n`);
    if (left.length) return 1;
    if (forced.length) stdout.write(`mc: ${forced.join(', ')} still ran after ${STOP_WAIT_MS / 1000} s — killed\n`);
  } catch (error) {
    stderr.write(`mc: preparation stop recorded — could not confirm its processes ended (${error.message}); no mend is queued\n`);
    return 1;
  }
  stdout.write(`mc: stopped the preparation of ${short(record.sha)} started ${String(record.started).slice(11, 16)} (pid ${pid}) — ${reason}; no mend is queued\n`);
  return 0;
}

/* --------------------------------------------------------------- deployer */

const DEPLOYER_RUN = fileURLToPath(new URL('../deploy-run.js', import.meta.url));

export { deployLogPath };

/**
 * The deployer, started detached: `deploy-run.js` with the job as its one
 * argument, its output in `deploy.log` (emptied for each deploy). Its own
 * process group, so a ^C at the terminal that typed it reaches only the
 * watcher. `{ pid, log }`, or `{ pid: null, error }`.
 *
 * stdin is closed: the script asks nothing, and a wrangler that wants a
 * login stops with its own message in the log — `wrangler login` at a
 * terminal, then `mc deploy` again.
 */
export function startDeployerDefault(job, { env = process.env, spawnProcess = spawn, priority = deployPriority } = {}) {
  return startDetached(job, {
    script: join('src', 'mc', 'deploy-run.js'), fallback: DEPLOYER_RUN, log: deployLogPath(job.root),
    cwd: job.worktree, env, spawnProcess, before: priority({ env }),
  });
}

/**
 * What puts a deploy ahead of the machine's other work, as words before its
 * command: a systemd scope whose share of the processor and the disk is a
 * hundred times the runner's. It takes nothing while the machine is idle. The
 * startup profile has ten seconds by the clock, and at load 20-36 on 12 cores
 * it ran out four times in one evening (2026-12-26); ahead of the rest it took 2.8 s.
 * With `--scope` the command keeps the pid. Empty where systemd does not answer.
 */
export function deployPriority({ env = process.env, platform = process.platform, probe = spawnSync } = {}) {
  if (platform !== 'linux') return [];
  const words = ['systemd-run', '--user', '--scope', '--quiet', '--slice=mcdeploy.slice', '-p', 'CPUWeight=10000', '-p', 'IOWeight=10000'];
  return probe(words[0], [...words.slice(1), 'true'], { env, stdio: 'ignore', timeout: 10_000 }).status === 0 ? words : [];
}

/**
 * `node <script> <job as JSON>`, detached in its own process group, stdin
 * closed, its output truncated into `log`. The script is the installed mc's,
 * like the merger's: never the asking tree's. `{ pid, log }`, or
 * `{ pid: null, error }`. The deployer's start, and the iOS builder's.
 */
export function startDetached(job, {
  script, fallback, log, cwd, env = process.env, spawnProcess = spawn, direct = false, before = [],
}) {
  let fd = null;
  try {
    mkdirSync(dirname(log), { recursive: true });
    fd = openSync(log, 'w', 0o644);
    const run = direct ? { path: fallback } : installedScript(script, fallback, env);
    const [bin, ...args] = [...before, process.execPath, run.path, JSON.stringify(job)];
    const child = spawnProcess(bin, args, {
      cwd, detached: true, stdio: ['ignore', fd, fd], env,
    });
    child.unref();
    return { pid: child.pid ?? null, log };
  } catch (error) {
    return { pid: null, log, error: error?.message || String(error) };
  } finally {
    if (fd != null) try { closeSync(fd); } catch { /* closed */ }
  }
}

/** How often the watcher reads the log again. */
const FOLLOW_POLL_MS = 500;

/**
 * Watch a deploy in its own process: the log as it grows, until the process
 * is gone, then the row's word on how it ended. ^C ends the watching and
 * nothing else. Exit 0 for `deployed`, 1 otherwise, 130 when stopped.
 */
export async function followDeploy({ log, pid, key = null, env = process.env, stdout = process.stdout, deps = {} }) {
  const stopped = await followLog({
    log, pid, stdout, deps, stopped: `the deploy goes on (pid ${pid}); mc deploy --follow watches again`,
  });
  if (stopped !== null) return stopped;
  // By its start alone: the deployer completes the row with the sha that
  // shipped, which is not the key's when `main` moved after the gate.
  const rows = readDeploys(env);
  const row = key
    ? rows.findLast((r) => r.started === key.started)
    : rows.findLast((r) => String(r.pid) === String(pid));
  return row?.outcome === DEPLOYED ? 0 : 1;
}

/**
 * The watching itself, shared with `mc asc build`: the log as it grows until
 * `pid` is gone. 130 after a ^C, saying `mc: stopped watching — <stopped>`;
 * null once the process has ended and the log is drained.
 */
export async function followLog({ log, pid, stdout = process.stdout, deps = {}, stopped: goesOn, finished = () => false }) {
  const alive = deps.alive || processAlive;
  const sleep = deps.sleep || ((ms) => new Promise((resolve) => { setTimeout(resolve, ms); }));
  const signals = deps.signals || process;
  let stopped = false;
  const onStop = () => { stopped = true; };
  for (const signal of STOP_SIGNALS) signals.on(signal, onStop);
  let offset = 0;
  const drain = () => {
    let text = '';
    try { text = readFileSync(log, 'utf8'); } catch { return; }
    if (text.length > offset) { stdout.write(text.slice(offset)); offset = text.length; }
  };
  try {
    for (;;) {
      drain();
      if (stopped) {
        stdout.write(`\nmc: stopped watching — ${goesOn}\n`);
        return 130;
      }
      if (finished() || !alive(pid)) break;
      await sleep(FOLLOW_POLL_MS);
    }
    drain();
  } finally {
    for (const signal of STOP_SIGNALS) signals.off(signal, onStop);
  }
  return null;
}

async function followPreparation(record, { root, stdout, deps }) {
  const stoppedWatching = await followLog({
    log: recordLogPath(root, record), pid: Number(record.pid), stdout, deps,
    finished: () => Boolean(watchedStop(root, record.started)),
    stopped: `the preparation goes on (pid ${record.pid}); mc deploy joins it`,
  });
  if (stoppedWatching !== null) return stoppedWatching;
  const stop = watchedStop(root, record.started);
  if (!stop) return 0;
  stdout.write(`mc: ${preparationStopNote(stop)}; mc deploy starts a new one\n`);
  return 1;
}

/** `mc deploy --follow`: the deploy going on now, watched; or a line saying none is. */
async function follow({ env, stdout, deps }) {
  const alive = deps.alive || processAlive;
  const running = runningDeploy(env, { alive });
  if (!running) {
    const root = deps.root || workRoot(env);
    const record = readPreparation(root);
    if (preparationState(record, { alive }) === 'running') {
      stdout.write(`mc: following the preparation of ${short(record.sha)} (${STAGE_WORDS[record.stage] || record.stage}, pid ${record.pid}, started ${String(record.started).slice(0, 16).replace('T', ' ')}) — mc deploy joins it\n`);
      if (record.output_dir) stdout.write(`mc: the whole output of each suite and command is kept in ${record.output_dir}\n`);
      return followPreparation(record, { root, stdout, deps });
    }
    stdout.write('mc: no deploy is running\n');
    // A refusal still standing is the thing to read next: what it said, and where the whole output is.
    const last = readDeploys(env).at(-1);
    if (last?.outcome === 'refused' && last.note) {
      stdout.write(`mc: the last attempt (${short(last.sha)}) was refused: ${last.note}\n`);
      if (last.output_path && !last.note.includes(last.output_path)) stdout.write(`mc: whole output: ${last.output_path}\n`);
    }
    return 0;
  }
  stdout.write(`mc: following the deploy of ${short(running.sha)} (pid ${running.pid}, started ${String(running.started).slice(0, 16).replace('T', ' ')})\n`);
  const root = deps.root || workRoot(env);
  return followDeploy({ log: deployLogPath(root), pid: Number(running.pid), key: { started: running.started, sha: running.sha }, env, stdout, deps });
}
