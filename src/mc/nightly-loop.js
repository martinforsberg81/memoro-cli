/**
 * The full run follows main: each repository's whole suite on its main when main
 * has moved, beside everything else on the machine. One repository is not
 * followed: the runner names it (`roundRepo`), and its whole test runs in rounds
 * (`full-round.js`).
 *
 * Kept apart from the runner that calls it (`runNightly` in `run.js`), for the
 * reason the watcher's round is: a tick is a plain async function, so a test
 * can run one and read what it wrote without spawning anything. The file keeps
 * its old name, and the round log and the history keep the word `nightly`,
 * because they are what `mc test nightly status` and `mc repo status` read.
 *
 * ## What a run is
 *
 * `mc test <repo> --full` for one repository. Not a copy of that round —
 * `runGate` itself, with the same `full: true` a person's `--full` passes, so
 * the scheduled reading and the asked-for reading cannot disagree about what a
 * repository's whole suite is. It is the argument `repo-watch-loop.js` makes
 * about its own round using the ordinary aggregator, and it is why there is no
 * second implementation here to drift.
 *
 * ## When: main moved, beside all other work (Martin, 2026-11-15)
 *
 * Every chore pass of the runner asks, for each repository, whether its full run
 * is due (`fullRunDue`) and starts the ones that are without waiting for them
 * (`fullRunTick`); no clock gates the asking. On mc-server Martin ruled that
 * the full run goes beside the merges and sessions instead of behind them
 * (2026-11-13), and that it follows main instead of a day (2026-11-15).
 *
 *  - **Due when origin/main moved** since the last full run that measured
 *    something. Equal, and the tree is the one already measured: nothing runs
 *    and nothing is written. A repository never measured is due.
 *  - **At most one at a time per repository.** A repository whose run is in
 *    flight is not started again; a run that ends starts nothing after it.
 *  - **A run that stopped on a commit waits for main to move.** What stopped
 *    because of the machine rather than the tree is tried again after
 *    `FULL_RUN_RETRY_MS`. A run the runner itself cut short (STOP) is due
 *    again at once, for the runner that comes next. An UPDATE does not cut a
 *    run short: the predecessor finishes the run it measures, and a run that
 *    only waits for another or follows it is dropped by the handover signal.
 *
 * ## Beside the merge lane
 *
 * A run takes no round lock and no lease, and measures in a checkout of its
 * own (`<work root>/gate/<slug>/full`, `isolated` in `runGate`), so a merge
 * round, a session and a full run of the same repository proceed at once. It
 * runs its tests at `fullRunLanes` (2, or `MC_FULL_RUN_LANES`), which is what
 * lets it share the machine; `repo-gate.js` says why two.
 *
 * ## Reds go to a main-red mend
 *
 * The reds a measured run finds on main are main's, by construction: there is
 * no change in the tree. They are recorded as exact-commit evidence
 * (`recordMainRed`, written by the round) and handed to `requestMainRepair`,
 * the door a merge round's main red goes through: it queues a main-red mend
 * session. A red test never becomes a goal (Martin, 2026-11-13). A test that
 * never ends is red too (Martin, 2026-11-14): the files a stalled run names
 * as in flight go through the same door, the stall as their failure.
 *
 * ## What it leaves behind
 *
 * The log, which is for a person reading it, and one bounded history of runs
 * per repository (`nightly-history.js`), which is what `mc repo status` reads
 * to say what is red and since when. Every run that started goes in —
 * measured, and stopped — because a run that could not finish is not a run
 * that found nothing. A repository that was not due writes nothing: with a
 * chore pass every few minutes, a line per pass would push the measurements
 * out of the history.
 */
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { availableParallelism } from 'node:os';
import { writeJsonAtomic } from './atomic-write.js';
import { declaresSweep } from './repo-gate-table.js';
import { run as gitRun, tryGit } from './git.js';
import { mcHome, workRoot } from './paths.js';
import { appendNightlyLog, nightlyLogPath } from './nightly.js';
import { commandCutsOf, detailsOfReport, failedCommandsOf, readRedReport } from './red-explanation.js';
import { attributeMainRepair, requestMainRepair, shapeMainRedTest } from './main-repair.js';
import { openRelease, releaseRef } from './deploy-release.js';
import { FULL_RUN_FAULTS, requestDeployRepair } from './deploy-repair.js';
import { mainRecord } from './selector-miss.js';
import { nightlyReading, readNightlyHistory, recordNightlyRun } from './nightly-history.js';
import { recordRound, recordRoundStart } from './repo-round-log.js';
import { fullRunLanes, runGate } from './repo-gate.js';
import { repoStatus } from './repo-status.js';
import { currentHolder } from './work-identity.js';
import { addClaimGroup, awaitClaim, claimFullRun, claimHolder, liveClaims, releaseClaim } from './full-run-claim.js';

/**
 * How a scheduled round is written in the round log.
 *
 * `mode` is the log's word for what was asked for — a `--check` that stopped
 * at red and a merge that did are different facts — and nobody asked for this
 * one. Scheduled rounds would otherwise arrive in `mc repo rounds` as checks
 * somebody typed, and "has the gate ever caught anything?" would be answered
 * partly by rounds that were never about a change.
 */
const NIGHTLY_MODE = 'nightly';

/**
 * How long a run that stopped because of the machine — no fetch, a throw, a
 * head that could not be read — waits before it is tried again on the same
 * main. An hour: long enough that an offline machine does not start a suite
 * every chore pass, short enough that a transient failure costs one hour of
 * the meter.
 */
export const FULL_RUN_RETRY_MS = 60 * 60 * 1000;

/** Stops that are the machine's, not the tree's: tried again after `FULL_RUN_RETRY_MS`. */
export const RETRY_LATER = Object.freeze(['threw', 'fetch', 'worktree', 'lease', 'reservation', 'busy', 'base', 'pr']);
/** Stops the runner caused itself: due again at once. */
export const RETRY_NOW = Object.freeze(['gone', 'killed']);

/**
 * One full round for one repository, through the door a person's `--full`
 * goes through, beside the merge lane (`isolated`).
 *
 * The three lines around `runGate` are the same three `commands/repo.js`'s
 * `gate()` writes: who is asking, a start line before any work (a round that
 * is killed writes no end line, and the start is the only trace it leaves),
 * and the round's own line afterwards. Every gate round on this machine is
 * counted in one place, and a scheduled one that stayed out of that count
 * would make `mc repo rounds` quietly wrong about what this machine did.
 *
 * No lease (`holdLease: false`): it merges nothing, and the lease is held by
 * holder name, so the runner's run would give back the merger's lease under
 * the same name, or keep the merger out under another. No signal handlers of
 * its own (`signals: false`): the runner stops it through `signal`.
 */
export async function scheduledRound({ repoPath, root = mcHome(), env = process.env, say = () => {}, signal = null, gate = runGate, ref = null, sha = null, onSpawn = null, onRed = null } = {}) {
  const holder = currentHolder();
  const lanes = fullRunLanes(env);
  recordRoundStart({ repo: repoPath, mode: NIGHTLY_MODE, holder: holder?.name || null, prs: [] }, { root });
  const report = await gate({
    repoPath, full: true, isolated: true, holdLease: false, signals: false, lanes, signal,
    ...(onSpawn ? { onSpawn } : {}), ...(onRed ? { onRed } : {}),
    ...(ref ? { fullRef: ref, expectedSha: sha } : sha ? { expectedSha: sha } : {}),
    // The suite's own runner reads the lanes from here (memoro's `runner.mjs`,
    // memoro-cli's `npm test`); the full run's lanes win over the runner's.
    holder, root, env: { ...env, MC_TEST_LANES: String(lanes) }, onProgress: say,
  });
  recordRound(report, { mode: NIGHTLY_MODE, root });
  return report;
}

/**
 * Where the remote's default branch is right now, or null when that cannot be
 * learned.
 *
 * `git ls-remote origin HEAD` is one round-trip that fetches nothing and
 * writes nothing inside the repository. Null for every way of not knowing —
 * no network, no `origin`, a git error, a spawn failure, an answer that is not
 * a full sha — because the caller treats them all the same.
 */
export function remoteHead(repoPath) {
  try {
    const answer = tryGit(repoPath, ['ls-remote', 'origin', 'HEAD']);
    const sha = String(answer || '').trim().split(/\s+/u)[0] || '';
    return /^[0-9a-f]{40}$/u.test(sha) ? sha : null;
  } catch {
    return null;
  }
}

/**
 * Whether this repository's full run is due: `{ due, sha, why }`.
 *
 * `sha` is origin/main as `head` read it, or null. Exact string equality and
 * nothing cleverer: the probe does not fetch, so this checkout may not hold the
 * remote commit and no ancestry question could be answered.
 */
export function fullRunDue(repo, { root = mcHome(), head = remoteHead, clock = () => Date.now(), retryMs = FULL_RUN_RETRY_MS } = {}) {
  const measured = nightlyReading(repo.path, { root }).measured;
  const last = readNightlyHistory(repo.path, { root }).runs.findLast((run) => !run.ref) || null;
  let sha = null;
  try { sha = head(repo.path); } catch { sha = null; }
  if (typeof sha !== 'string' || !/^[0-9a-f]{40}$/u.test(sha)) sha = null;
  const short = sha ? sha.slice(0, 7) : null;

  if (sha && measured?.commit === sha) {
    return { due: false, sha, why: `main is still ${short}, measured ${measured.at}; not measured again` };
  }
  const lastMeasured = Array.isArray(last?.red);
  const stop = last?.stopped_at || null;
  const since = last ? clock() - Date.parse(last.at) : Infinity;
  if (last && !lastMeasured && !RETRY_NOW.includes(stop)) {
    if (sha && last.commit === sha && !RETRY_LATER.includes(stop)) {
      return { due: false, sha, why: `main is still ${short}, where the last full run stopped at ${stop} (${last.at}); the next starts when main moves` };
    }
    if ((RETRY_LATER.includes(stop) || !last.commit) && since < retryMs) {
      return { due: false, sha, why: `the last full run stopped at ${stop} (${last.at}); tried again ${Math.ceil((retryMs - since) / 60_000)} min from now` };
    }
  }
  if (!sha && last && since < retryMs) {
    return { due: false, sha, why: `origin/main could not be read; the last full run was ${last.at}, tried again within the hour` };
  }
  const why = !measured ? 'never measured'
    : sha ? `main moved to ${short} since the measurement of ${String(measured.commit || 'unknown').slice(0, 7)}`
      : 'origin/main could not be read — measured anyway';
  return { due: true, sha, why };
}

/**
 * One round's report as the run the history stores: what was measured, on which
 * commit, what was red. Shared by the runner's full run and `mc test <repo> --full`, so
 * both write the same record.
 */
export function runOfReport(repo, report, { startedAt = Date.now(), clock = () => Date.now(), root = mcHome() } = {}) {
  const failedCommands = failedCommandsOf(report);
  const testReds = report.candidate?.red;
  // Keep the names-only history small. A reference to the exact round's
  // retained evidence lets a deferred delivery (or a cut) use the diagnostic
  // even when a main mend has not been made yet.
  const commit = report.base?.commit || report.candidate?.commit || null;
  let redReport = null;
  if (failedCommands.length || report.candidate?.red?.length || report.cut_files?.length || report.stalled_files?.length) {
    try {
      redReport = join(root, 'gate-output', `red-${randomUUID()}.json`);
      const candidate = report.candidate && { red_files: report.candidate.red_files, red_tests: report.candidate.red_tests?.map(shapeMainRedTest) };
      writeJsonAtomic(redReport, { commit, red_details: detailsOfReport(report, commit), candidate, extra_gates: failedCommands.map(command => ({ ...command, name: command.packageScript, ok: false })), command_cuts: commandCutsOf(report),
        cut_files: report.cut_files, stalled_files: report.stalled_files, stopped_at: report.stopped_at,
        reason: report.reason, output_path: report.output_path }, { mode: 0o600 });
    } catch { redReport = null; }
  }
  const incomplete = report.stopped_at === 'stalled' || report.cut_files?.length;
  return {
    repo: repo.name,
    path: repo.path,
    started_at: report.started_at || new Date(startedAt).toISOString(),
    duration_ms: report.duration_ms ?? (clock() - startedAt),
    // The commit of the branch this measured. `--full` checks out the
    // default branch as `origin` fetched it, so this is the `main` the
    // answer is about — and without it a red set names no tree and cannot
    // be compared with the next run's.
    commit,
    verdict: report.verdict,
    stopped_at: report.stopped_at,
    reason: report.reason,
    ...(redReport ? { red_report: redReport } : {}),
    // The files a run never finished, for the deploy's repair of the stop (`repairFromStop`).
    ...(report.cut_files?.length ? { cut_files: [...report.cut_files] } : {}),
    ...(report.stalled_files?.length ? { stalled_files: [...report.stalled_files] } : {}),
    // The failing names, for whoever asks "since when". Names only: output
    // and stack traces turn a meter into an archive.
    red: failedCommands.length
      ? [...(testReds || []), ...failedCommands.map(command => `command:${command.packageScript}`)]
      : incomplete && !testReds?.length ? null : testReds ?? null,
    tests: report.candidate?.totals?.tests ?? null,
    ...(report.holders?.length ? { holders: report.holders } : {}),
  };
}

/**
 * One full run of one repository, its result written down, its reds handed to
 * a repair. Never throws: a round that threw is this repository's answer and
 * nothing else's, written as a run that measured nothing.
 */
export async function fullRun(repo, {
  root = mcHome(), env = process.env, say = () => {}, narrate = say, earlySay = say, round = scheduledRound,
  clock = () => Date.now(), signal = null, repair = requestMainRepair, repairFullRun = requestDeployRepair,
  sha = null, ref = null, claims = {}, handover = null, onMeasuring = null, deploy = false, deferMainRepair = false, preparation = null,
  pin = false,
} = {}) {
  // One full run of a tree at a time, whoever starts it (`full-run-claim.js`):
  // a run already measuring this main — a deploy's, a hand-typed `--full`, the
  // runner's run — is followed, and what it wrote to the history is the answer.
  // One whose process died without writing it is no answer, and this starts its
  // own.
  for (;;) {
    if (preparation && signal?.aborted) return null;
    const taken = claimFullRun({ repo: repo.name, sha, ref, verb: 'full run', root, deploy: deploy || Boolean(ref), preparation, ...claims });
    if (taken.claimed) {
      onMeasuring?.(taken.claim);
      // Each test batch and command gate group the run starts is recorded in
      // its claim, which stays live while one of them does (`full-run-claim.js`).
      const onSpawn = (pgid) => addClaimGroup(taken.claim, pgid, { root, ...claims });
      try {
        return await measure(repo, { root, env, say, narrate, earlySay, round, clock, signal, repair, repairFullRun, ref, sha, pinSha: pin || deploy || Boolean(ref), deferMainRepair, onSpawn, preparation });
      } finally {
        releaseClaim(taken.claim, { root, ...claims });
      }
    }
    const holderOf = (claim) => claimHolder(claim, { root, ...claims });
    if (taken.waitFor) {
      // Another tree of this repository is being measured, in the one
      // checkout a full run has: wait for it, then measure this one.
      const blocker = taken.waitFor.waiting ? 'deploy preparation' : 'full run';
      const otherSha = taken.waitFor.sha?.slice(0, 7) || 'main';
      const target = sha?.slice(0, 7) || 'main';
      say(taken.waitFor.waiting
        ? `${repo.name} — waiting for the deploy preparation of ${otherSha} (${holderOf(taken.waitFor)}) before measuring ${target}`
        : `${repo.name} — a full run of ${otherSha} is using the full-run checkout (${holderOf(taken.waitFor)}); waiting for it before measuring ${target}`);
      await awaitClaim(taken.waitFor, { root, ...claims, signal: handover, onWait: (ms) => say(`${repo.name} — still waiting for the ${blocker} of ${otherSha} (${holderOf(taken.waitFor)}), ${Math.round(ms / 60000)} min so far`) });
      if (handover?.aborted) {
        releaseClaim(taken.reservation, { root, ...claims });
        return dropped(repo, say);
      }
      continue;
    }
    const other = taken.joined;
    say(`${repo.name} — a full run of ${other.sha ? other.sha.slice(0, 7) : 'main'} is already being measured (${holderOf(other)}, since ${other.started}); following it, not starting a second`);
    await awaitClaim(other, { root, ...claims, signal: handover, onWait: (ms) => say(`${repo.name} — still following the full run of ${other.sha ? other.sha.slice(0, 7) : 'main'} (${holderOf(other)}), ${Math.round(ms / 60000)} min so far`) });
    if (handover?.aborted) return dropped(repo, say);
    const last = readNightlyHistory(repo.path, { root }).runs.findLast((run) =>
      (run.ref || null) === (other.ref || null) || (other.sha && run.commit === other.sha));
    if (last && Date.parse(last.at) >= Date.parse(other.started) - 1000) {
      say(`${repo.name} — the run being followed has ended`);
      return { ...last, repo: repo.name, path: repo.path, joined: true };
    }
    say(`${repo.name} — the run being followed ended without a record; starting one`);
  }
}

/**
 * The reds of a finished full run, handed to main's repair: the one door the
 * runner's run, a hand-typed `mc test <repo> --full` and a merge round's main
 * red all go through, with the same evidence.
 *
 * Shared so that the two ways of starting a full run cannot disagree about
 * what reaches the repair (mc-tests/full-run-follows-main, D3). Nothing is asked
 * of a run that measured nothing (`run.red` null), of a green one, or of one
 * without a commit.
 */
export function repairFromRun(repo, report, run, {
  repair = requestMainRepair, say = () => {}, git = (cwd, args) => spawnSync('git', args, { cwd, encoding: 'utf8' }),
  repairFullRun = null, env = process.env, deferMainRepair = false, origin = 'full',
} = {}) {
  const failedCommands = failedCommandsOf(report);
  // What was asked of main's repair, for a caller that needs to say which: `{ asked, members }` per request.
  const asks = [];
  // Main's red, repaired as work of its own: the same door a merge round's
  // main red goes through (`merger.js`, `tell`). Only a run that reached its
  // summary — a red set read off a finished suite — and names its files.
  // The files as `recordMainRed` reads them: a whole suite's result names its
  // red tests with their files (`measure`), a selected one its files as well.
  const redTests = report.candidate?.red_tests || [];
  const files = [...new Set([...(report.candidate?.red_files || []), ...redTests.map((test) => test.file)].filter(Boolean))].sort();
  if (!deferMainRepair && repair && Array.isArray(run.red) && run.commit && (files.length || failedCommands.length)) {
    const tests = redTests.map(shapeMainRedTest);
    const asked = repair({ repo: repo.name, base: run.commit, files, tests, origin, output: report.output_path ?? null,
      ...(failedCommands.length ? { cuts: commandCutsOf(report) } : {}),
      contains: (commit, base) => {
        try { const result = git(repo.path, ['merge-base', '--is-ancestor', commit, base]); return result?.status === 0 ? true : result?.status === 1 ? false : null; }
        catch { return null; }
      },
      ...(failedCommands.length ? { commands: failedCommands } : {}) });
    const where = [...files, ...failedCommands.map(command => `command:${command.packageScript}`)].join(', ');
    asks.push({ asked, members: [...files, ...failedCommands.map(command => `command:${command.packageScript}`)] });
    const created = [].concat(asked?.created || []);
    const open = [].concat(asked?.open || []);
    for (const stale of asked?.stale_members || []) say(`${stale.file}: reported at ${run.commit}, which does not contain its landed repair ${stale.landed_commit} (#${stale.pr}) — no repair opened`);
    if (created.length) say(`${repo.name}: main is red in ${where} at ${run.commit.slice(0, 7)} — main-red mend queued: ${created.join(', ')}${open.length ? `; already under way: ${open.join(', ')}` : ''}`);
    else if (open.length) say(`${repo.name}: main is red in ${where} — its main-red mend is under way: ${open.join(', ')}`);
    else if (!asked?.stale_members?.length) say(`${repo.name}: main is red in ${where} — no main-red mend requested: ${asked?.skipped || 'nothing new'}`);
  }

  // A test that never ends is a red test (Martin, 2026-11-14): a run stopped
  // as stalled names the files still in flight (`repo-gate.js`, `stopStalled`),
  // and each goes to the same main-red mend, with the stall as its failure.
  // A stall that names no file has nothing to repair; the next run, when main has moved, measures again.
  // A file the run never finished (`output cut`, `cut_files`) is the same red: a test that never ended,
  // or a file that died without a word; it goes to the mend with what the run said of it.
  const cut = report.stopped_at === 'suite' ? report.cut_files || [] : [];
  const hung = [...new Set(report.stopped_at === 'stalled' ? report.stalled_files || [] : cut)].filter(Boolean).sort();
  if (!deferMainRepair && repair && run.commit && hung.length) {
    const error = [cut.length ? `did not finish in the full run: ${report.reason || 'output cut'}` : `never ended in the full run: ${report.reason || 'stalled'}`];
    const asked = repair({ repo: repo.name, base: run.commit, files: hung, tests: hung.map((file) => ({ file, name: null, error })),
      origin, output: report.output_path ?? null, cuts: Object.fromEntries(hung.map(file => [file, report.reason || (cut.length ? 'output cut' : 'stalled')])),
      contains: (commit, base) => {
        try { const result = git(repo.path, ['merge-base', '--is-ancestor', commit, base]); return result?.status === 0 ? true : result?.status === 1 ? false : null; }
        catch { return null; }
      } });
    const where = hung.join(', ');
    asks.push({ asked, members: hung });
    const created = [].concat(asked?.created || []);
    const open = [].concat(asked?.open || []);
    for (const stale of asked?.stale_members || []) say(`${stale.file}: reported at ${run.commit}, which does not contain its landed repair ${stale.landed_commit} (#${stale.pr}) — no repair opened`);
    if (created.length) say(`${repo.name}: a test never ended in ${where} at ${run.commit.slice(0, 7)} — main-red mend queued: ${created.join(', ')}${open.length ? `; already under way: ${open.join(', ')}` : ''}`);
    else if (open.length) say(`${repo.name}: a test never ended in ${where} — its main-red mend is under way: ${open.join(', ')}`);
    else if (!asked?.stale_members?.length) say(`${repo.name}: a test never ended in ${where} — no main-red mend requested: ${asked?.skipped || 'nothing new'}`);
  }

  // A full run that cannot start for a reason of mc's own — every stop in FULL_RUN_FAULTS, the same set
  // the preparation refuses as `full-run` — is mc's fault, not main's red: it goes to the deploy mend as
  // `full-run`, with the stop and who holds the checkout. It joins the open request (one at most), and
  // never makes a deploy to retry: nothing was typed.
  if (repair && repairFullRun && FULL_RUN_FAULTS.includes(report.stopped_at)) {
    const started = run.started_at || new Date().toISOString();
    const why = report.reason || (report.stopped_at === 'worktree' ? 'its checkout is held' : `stopped at ${report.stopped_at}`);
    const asked = repairFullRun({
      row: { started, sha: run.commit || '', stopped_at: report.stopped_at, note: `full run of ${repo.name} cannot start: ${why}` },
      holder: 'the full run', origin: 'full-run', repo: repo.name, holders: report.holders || [], root: workRoot(env),
    });
    if (asked?.skipped) say(`${repo.name}: the full run cannot start (${why}) — no deploy-mend repair requested: ${asked.skipped}`);
    else say(`${repo.name}: the full run cannot start (${why}) — deploy-mend repair ${asked?.joined ? 'already under way' : 'queued'}: ${asked?.id}`);
  }
  return asks;
}

/**
 * A red or stalled full run that no main-red mend holds, handed to main's repair by the preparation
 * that finds it (the deploy that refuses on it): the file and command members `repairFromRun` makes from
 * the run's exact-commit evidence, and — when the run names neither — one `full-run:<commit>` member, a
 * check-style once-only key, so a red nothing could be mapped to still reaches a session. Once per stop:
 * what is already queued is returned as `open`, and a second preparation of the same stop creates none.
 *
 * `full` is the gate's reading (`{ state, run, commit, mends, output }`). Returns
 * `{ created, open, members, held }`: the ids made, the ids already there, the members' names, and
 * whether a mend that holds the red made the request unnecessary.
 */
export function repairFromStop(repo, full, {
  root = mcHome(), repair = requestMainRepair, say = () => {}, git, record = mainRecord, report: measured = null, release = null, origin = 'full',
} = {}) {
  const run = full?.run;
  const none = { created: [], open: [], members: [], held: false };
  if (!repair || !run?.commit || !['red', 'stalled'].includes(full.state)) return none;
  if ((full.mends || []).some((entry) => !['landed', 'dropped'].includes(entry.state))) return { ...none, held: true };
  const evidence = record(root, repo.name, run.commit);
  const names = run.red || [];
  const commands = names.filter((name) => String(name).startsWith('command:')).map((name) => name.slice('command:'.length));
  // Historic rows list TAP assertion names, not necessarily paths. Prefer
  // the retained measurement and use only unambiguous file names as a fallback.
  const files = evidence?.files?.length ? evidence.files : release
    ? names.filter((name) => /^(?!command:)[^\s›]+\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(name))
    : [];
  const report = measured || readRedReport(run) || {
    stopped_at: run.cut_files?.length ? 'suite' : full.state === 'stalled' ? 'stalled' : null, reason: run.reason,
    candidate: { red_files: files, red_tests: evidence?.tests || [] },
    extra_gates: commands.map((name) => ({ name, id: name, ok: false, command: null, exit_code: null, failure: `red in the full run of ${run.commit.slice(0, 7)}`, output_path: full.output || null })),
    stalled_files: run.stalled_files || [],
    cut_files: run.cut_files || [],
  };
  const requests = [];
  const asks = repairFromRun(repo, report, { ...run, red: names }, { repair: (request) => { const asked = repair(request); requests.push(asked); return asked; }, say, origin, ...(git ? { git } : {}) });
  let members = asks.flatMap((ask) => ask.members);
  if (!members.length) {
    // Nothing to name: the fallback is the run itself, once per commit.
    const key = `full-run:${run.commit}`;
    const asked = repair({ repo: repo.name, base: run.commit,
      ...(full.state === 'stalled' ? { cuts: { [key]: run.reason || 'did not finish' } } : {}),
      checks: [{ key, part: 'full run', why: names.length ? `red: ${names.slice(0, 20).join(', ')}` : `a ${full.state} full run that names nothing`, sha: run.commit, started: run.at || run.started_at || '', verdict: (full.output ? `whole output: ${full.output}` : ''), taken_back: false, output_path: full.output || null, finder: 'the deploy gate' }] });
    requests.push(asked);
    members = [key];
    if ([].concat(asked?.created || []).length) say(`${repo.name}: the ${full.state} full run of ${run.commit.slice(0, 7)} names no file or command — main-red mend queued: ${[].concat(asked.created).join(', ')} (${key})`);
  }
  return {
    created: requests.flatMap((asked) => [].concat(asked?.created || [])),
    open: requests.flatMap((asked) => [].concat(asked?.open || [], asked?.finished || [])),
    members, held: false,
  };
}

/** The cut uses its recorded stop; later heads use the named full run. */
export function repairReleaseRun(repo, release, run, {
  historyRoot = mcHome(), root = workRoot(), repair = requestMainRepair, say = () => {}, report = null, early = false, followHead = false, origin = 'full', ...state
} = {}) {
  if (!run?.commit || (!followHead && run.commit !== release.head)) return null;
  const verdict = run.red?.length ? 'red'
    : run.stopped_at === 'stalled' || run.stalled_files?.length || run.cut_files?.length ? 'stalled' : null;
  if (!verdict) return null;
  const asked = repairFromStop(repo, { state: verdict, run, output: nightlyLogPath(historyRoot) }, {
    root: historyRoot, report, release: release.branch, origin,
    repair: (request) => {
      const firstReds = Object.fromEntries((release.red_details || []).filter(row => row.head === run.commit && row.explanation.first_red).map(row => [row.member, row.explanation.first_red]));
      const result = repair({ ...state, ...request, firstReds, root, release: release.branch, ...(followHead ? { releaseStarted: release.row.started } : {}), early, origin });
      if (result?.skipped && result.skipped !== 'no matching release head taking repairs') {
        say(`${release.branch}: release mend not queued — ${result.skipped}`);
      }
      return result;
    },
  });
  if (asked.created.length) say(`${release.branch}: RED at ${run.commit.slice(0, 7)} — release mend queued: ${asked.members.join(', ')}`);
  return asked;
}

/** One early delivery, and the final handoff's safety net if a later cut
 * prevented the round from retaining its candidate report. */
export function earlyHandoffs(repo, { root = mcHome(), env = process.env, say = () => {}, repair = requestMainRepair,
  startedAt = Date.now(), clock = () => Date.now(), ref = null, release = null, deferMainRepair = false, earlySay = say } = {}) {
  const observed = new Map();
  const deliver = (member, early) => {
    const { file, tests, commit } = member;
    const report = { candidate: { red_files: [file], red_tests: tests }, output_path: member.output_path };
    const run = { commit, red: [file] };
    const options = { repair, say: early ? () => {} : say };
    let created, open;
    if (release) {
      const asked = repairReleaseRun(repo, release, run, { ...options, root: workRoot(env), historyRoot: root, report, early, followHead: true });
      created = asked?.created || []; open = asked?.open || [];
    } else {
      const answers = repairFromRun(repo, report, run, options);
      created = answers.flatMap(({ asked }) => asked?.created || []);
      open = answers.flatMap(({ asked }) => asked?.open || []);
    }
    if (early) {
      const target = release ? `release head ${commit.slice(0, 7)}` : commit.slice(0, 7);
      const message = `${repo.name}: ${file} red at ${target} after ${durationWords(Math.floor((clock() - startedAt) / 1000))} — ${release ? 'release' : 'main-red'} mend ${created.length ? `queued: ${created.map(id => id.slice(0, 8)).join(', ')}` : open.length ? `already requested: ${open.map(id => id.slice(0, 8)).join(', ')}` : 'not queued; the end hands it over again'}`;
      try { appendNightlyLog(`${new Date(clock()).toISOString()}  ${message}\n`, { root }); } catch { /* a log failure does not change delivery */ }
      earlySay(message);
    }
  };
  return {
    onRed(member) {
      if (!member.commit || (ref && !release) || (!ref && deferMainRepair)) return;
      observed.set(member.file, member);
      try { deliver(member, true); } catch (error) { say(`${repo.name}: early handoff failed — ${error.message}`); }
    },
    finish(report) {
      const named = new Set([...(report.candidate?.red_files || []), ...(report.candidate?.red_tests || []).map(test => test.file)]);
      for (const member of observed.values()) if (!named.has(member.file)) deliver(member, false);
    },
  };
}

/**
 * A run that only waited for another, or followed it, and was dropped by the
 * handover signal: nothing was claimed or measured, nothing is written, and
 * nothing is started after it. The next runner asks `fullRunDue` again.
 */
function dropped(repo, say) {
  say(`${repo.name} — the runner is handing over; this run waited for another and is dropped, nothing measured`);
  return null;
}

async function measure(repo, {
  root, env, say, narrate, earlySay, round, clock, signal, repair, repairFullRun, ref, sha, pinSha = false, deferMainRepair, onSpawn = null, preparation = null,
}) {
  const startedAt = clock();
  say(`${repo.name} — full run started`);
  let report = null;
  let release = null;
  try { if (repo.name === 'memoro' && ref?.startsWith('origin/release/')) release = openRelease(workRoot(env)); }
  catch (error) { say(`${ref}: could not read the release to queue repairs — ${error.message}`); }
  const matching = release && ref === releaseRef(release.branch) ? release : null;
  const early = earlyHandoffs(repo, { root, env, say, repair, startedAt, clock, ref, release: matching, deferMainRepair, earlySay });
  try {
    report = await round({ repoPath: repo.path, root, env, say: narrate, signal, ...((matching || (!ref && !deferMainRepair)) ? { onRed: early.onRed } : {}), ...(onSpawn ? { onSpawn } : {}), ...(ref ? { ref, sha } : pinSha && sha ? { sha } : {}) });
  } catch (error) {
    if (preparation && signal?.aborted) return null;
    // What it must not do is look like a run that found no failures.
    const threw = {
      repo: repo.name,
      path: repo.path,
      started_at: new Date(startedAt).toISOString(),
      duration_ms: clock() - startedAt,
      commit: null,
      verdict: 'stopped',
      stopped_at: 'threw',
      reason: error?.message || String(error),
      red: null,
      tests: null,
      ...(ref ? { ref } : {}),
    };
    recordNightlyRun(threw, { root });
    say(`${repo.name}  stopped at threw  started ${threw.started_at}  `
      + `took ${seconds(threw.duration_ms)}  ${ref || 'main'} unknown — ${threw.reason}`);
    // A round that threw is mc's own fault too: the deploy mend is asked, as for any FULL_RUN_FAULTS stop.
    early.finish({});
    if (!ref) repairFromRun(repo, { stopped_at: 'threw', reason: threw.reason }, threw, { repair, say, repairFullRun, env });
    return threw;
  }

  // A deliberately cut preparation leaves neither a partial verdict for the
  // next deploy to reuse nor a repair request from this half of the gate.
  if (preparation && signal?.aborted) return null;
  const run = runOfReport(repo, report, { startedAt, clock, root });
  if (ref) run.ref = ref;
  // The history the page reads. It is written here rather than by the round,
  // because `mc test --full` typed by a person can be asked about a pull
  // request, and red names about somebody's branch in this file would make
  // "since when" a sentence about that branch (`nightly-history.js`).
  recordNightlyRun(run, { root });
  say(line(run));
  for (const row of detailsOfReport(report, run.commit)) say(`${repo.name}: ${row.member} — ${row.explanation.message}`);

  if (!ref) repairFromRun(repo, report, run, { repair, say, repairFullRun, env, deferMainRepair });
  else if (repo.name === 'memoro' && ref.startsWith('origin/release/')) {
    const mendRoot = workRoot(env);
    try {
      if (matching) repairReleaseRun(repo, matching, run, { root: mendRoot, historyRoot: root, repair, say, report, followHead: true });
    } catch (error) { say(`${ref}: could not read the release to queue repairs — ${error.message}`); }
  }
  early.finish(report);
  return run;
}

/**
 * One chore pass's look at the full runs: every repository mc knows that is
 * due and not already running is started, and not waited for.
 *
 * `running` is the caller's own map of repository path to the promise of its
 * run, kept across passes: it is what makes "one at a time per repository"
 * true. A run that ends starts nothing after it. `done` settles when every run
 * this pass started has ended, with their records: the runner does not wait on
 * it, a test does.
 *
 * `repairFullRun` is the deploy mend a run that cannot start is handed to
 * (`requestDeployRepair` into `workRoot(env)`), passed on to every run: a
 * caller that replaces `repair` and not this still writes real requests
 * (2026-11-24: a test's thrown round queued a deploy mend on the server).
 */
export async function fullRunTick({
  root = mcHome(), env = process.env, say = () => {}, narrate = say, earlySay = say,
  repos = null, round = scheduledRound, clock = () => Date.now(), head = remoteHead,
  shouldStop = () => false, running = new Map(), signal = null, handover = null, repair = requestMainRepair,
  repairFullRun = requestDeployRepair, retryMs = FULL_RUN_RETRY_MS, claims = {}, roundRepo = null,
} = {}) {
  const at = new Date(clock()).toISOString();
  const known = unique(repos || await knownRepos({ env }));
  const started = [];
  const busy = [];
  const waiting = [];
  const leaving = () => shouldStop() || Boolean(signal?.aborted) || Boolean(handover?.aborted);

  // `running` holds one promise per repository. It carries what the runner
  // needs to know about the run it holds — `measuring` (it claimed the tree
  // and measures; false while it only waits for another run or follows it),
  // `repo`, `sha` and `since` — as properties of the promise.
  const launch = (repo, sha = null) => {
    const state = { measuring: false, repo: repo.name, sha, since: null };
    const tracked = fullRun(repo, {
      root, env, say, narrate, earlySay, round, clock, signal, handover, repair, repairFullRun, sha, claims,
      onMeasuring: (claim) => { state.measuring = true; state.sha = claim.sha || sha; state.since = claim.started || null; },
    })
      .then((ran) => (ran ? [ran] : []))
      .finally(() => { if (running.get(repo.path) === tracked) running.delete(repo.path); });
    Object.defineProperties(tracked, {
      measuring: { get: () => state.measuring },
      repo: { value: state.repo },
      sha: { get: () => state.sha },
      since: { get: () => state.since },
    });
    running.set(repo.path, tracked);
    return tracked;
  };

  const chains = [];
  let stopped = false;
  for (const repo of known) {
    if (leaving()) { stopped = true; break; }
    if (repo.name === roundRepo) { waiting.push({ repo: repo.name, why: 'its whole test runs in rounds: at night, by hand or for a typed deploy' }); continue; }
    if (running.has(repo.path)) { busy.push(repo.name); continue; }
    const due = fullRunDue(repo, { root, head, clock, retryMs });
    if (!due.due) { waiting.push({ repo: repo.name, why: due.why }); continue; }
    started.push({ repo: repo.name, why: due.why });
    chains.push(launch(repo, due.sha));
  }
  const done = Promise.all(chains).then((all) => all.flat());
  return { at, started, running: busy, waiting, stopped, done };
}

/**
 * A pass whose every word is written to the full run's log, and whose
 * summaries only are handed on.
 *
 * The log is the record of what happened — it is how the September 2026 outage
 * and the November 2026 stalls were diagnosed — so it keeps the rounds' whole
 * narration with a timestamp on each line; `say` is the caller's own channel
 * and receives the per-repository lines alone.
 */
export async function loggedTick({ root = mcHome(), say = () => {}, ...rest } = {}) {
  const write = (message) => {
    try { appendNightlyLog(`${new Date().toISOString()}  ${message}\n`, { root }); } catch { /* a log that cannot be written is not a run that failed */ }
  };
  return fullRunTick({
    root,
    ...rest,
    narrate: write,
    earlySay: say,
    say: (message) => { write(message); say(message); },
  });
}

/**
 * The repositories mc knows, offline.
 *
 * The same list `mc repo status` shows, derived from the board the way that
 * page derives it, so a repository is measured for exactly the reason it
 * appears there — and stops being measured the same way. Offline because the
 * round fetches for itself a moment later, and a pass that could not reach the
 * network should still say what it could not do rather than fail at the door.
 *
 * Exported because `mc test nightly status` reports one block per repository
 * and must report on the ones the runs will actually measure.
 */
export async function knownRepos({ env = process.env } = {}) {
  const report = await repoStatus({ env, offline: true });
  return (report.repos || []).map((repo) => ({ name: repo.name, path: repo.path }));
}

/**
 * One entry per repository name. The board can list one repository under two
 * paths (mc-server, 2026-11-13: memoro-cli as `~/mc/repos/memoro-cli.git` and
 * as `~/mc/self/memoro-cli`), and the same main measured twice at once is a
 * suite's worth of cores for nothing. The first path listed is kept.
 */
function unique(repos) {
  const seen = new Set();
  return repos.filter((repo) => {
    const key = repo.name || repo.path;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * One run, as one line: what it was, when it started, what it cost, which
 * commit of the branch it measured, and how it came out.
 *
 * All of it on one line on purpose. The start is written separately, before
 * the round, so a killed run still shows what it had begun — but a reader
 * answering "what happened" should not have to pair two lines to learn the
 * four facts.
 */
function line(run) {
  const where = run.commit ? run.commit.slice(0, 7) : 'unknown';
  const what = run.verdict === 'stopped' ? `stopped at ${run.stopped_at}` : run.verdict;
  const tail = run.verdict === 'stopped'
    ? run.reason
    : `${run.tests ?? 0} tests, ${run.red?.length ?? 0} red`
      + (run.red?.length ? `: ${run.red.slice(0, 3).join(', ')}${run.red.length > 3 ? ` and ${run.red.length - 3} more` : ''}` : '');
  return `${run.repo}  ${what}  started ${run.started_at}  took ${seconds(run.duration_ms)}  ${run.ref || 'main'} ${where} — ${tail}`;
}

function seconds(ms) {
  return `${Math.round((Number(ms) || 0) / 100) / 10}s`;
}

// The sweep has its own claim, checkout and history. Nothing in fullRunDue,
// the deploy gate or merge evidence reads this history.
function sweepPath(root, repo) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/u.test(repo)) throw new Error(`invalid sweep repository: ${repo}`);
  return join(root, 'nightly', `${repo}-sweep.json`);
}
const sweepGit = gitRun;
const shortSha = sha => sha?.slice(0, 7) || 'unknown';

export function sweepHistory(repo, { root = mcHome() } = {}) {
  try {
    const rows = JSON.parse(readFileSync(sweepPath(root, repo), 'utf8'));
    if (!Array.isArray(rows)) throw new Error('invalid sweep history');
    return rows;
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

// A later measurement of a different tip cannot acknowledge an earlier
// measured red. Only coalesce landings we have not measured yet.
function pendingSweeps(rows) {
  const pending = new Map();
  for (const row of rows) {
    if (row.delivered) pending.delete(row.commit);
    else if (row.pending_delivery || row.red.length) pending.set(row.commit, row);
  }
  return [...pending.values()];
}

function recordSweep(repo, history, row, root) {
  const rows = [...history, row];
  // Keep the latest green covering each historical member even through a
  // long sequence of reds, and keep every outstanding delivery until it is
  // acknowledged. A bounded tail suffices for the ordinary reading.
  const pending = new Set(pendingSweeps(rows));
  const keep = new Set(pending);
  const greens = new Set();
  for (const prior of [...rows].reverse()) {
    if (prior.delivered && prior.outcome === 'green') {
      const covered = prior.members.filter(member => !greens.has(member));
      covered.forEach(member => greens.add(member));
      if (covered.length) keep.add(prior);
    }
  }
  writeJsonAtomic(sweepPath(root, repo), rows.filter((prior, index, all) =>
    keep.has(prior) || index >= all.length - 100).map(prior => {
    // The latest pending row for a tip holds the combined delivery payload.
    // Older attempts remain in the history without duplicating that payload.
    if (pending.has(prior)) return prior;
    const { pending_delivery, ...measurement } = prior;
    return measurement;
  }));
}

export function sweepDeclared(repo, { root = mcHome(), git = sweepGit, sha = 'origin/main' } = {}) {
  // The runner knows bare repositories too. Read their tracked declaration,
  // not a worktree that happens to be on somebody's goal branch.
  const result = git(repo.path, ['show', `${sha}:.mc/test.json`]);
  let treeDeclaration = {};
  if (result?.status === 0) {
    try { treeDeclaration = JSON.parse(result.stdout); } catch { /* the measured tree refuses a malformed declaration */ }
  }
  return declaresSweep(repo.path, { root, treeDeclaration: treeDeclaration || {} });
}

function sweepHead(repo, git) {
  let result;
  try { result = git(repo.path, ['ls-remote', 'origin', 'refs/heads/main']); }
  catch (error) { return { reason: error.message }; }
  const sha = result?.status === 0 ? String(result.stdout).trim().split(/\s+/u)[0] : null;
  return /^[a-f0-9]{40}$/u.test(sha || '') ? { sha } : { reason: result?.error?.message || `git ls-remote exited ${result?.status ?? 'unknown'}` };
}

export async function sweepRound({ repoPath, root = mcHome(), env = process.env, say = () => {}, signal, sha, members = null, additionalMembers = [], checkout = 'sweep', ref = null, onSpawn, gate = runGate }) {
  const lanes = Math.min(fullRunLanes(env), Math.max(1, availableParallelism() - 1));
  return gate({ repoPath, full: true, sweep: { members, additionalMembers, checkout }, isolated: true,
    mode: 'sweep', holdLease: false, signals: false, lanes, signal, expectedSha: sha,
    ...(ref ? { fullRef: ref } : {}), onSpawn, root, env: { ...env, MC_TEST_LANES: String(lanes) }, onProgress: say });
}

export function sweepResult(report) {
  const files = [...new Set([...(report.candidate?.red_files || []),
    ...(report.candidate?.red_tests || []).map(test => test.file),
    ...(report.cut_files || []), ...(report.stalled_files || [])].filter(Boolean))];
  const commands = failedCommandsOf(report);
  const members = report.sweep?.members || [];
  const red = [...files, ...commands.map(command => `command:${command.packageScript}`)].filter(member => members.includes(member));
  const complete = report.sweep?.complete
    && !(report.extra_gates || []).some(gate => gate.unavailable || gate.ran === false)
    && !(report.candidate?.red?.length && !report.candidate.red_files?.length);
  return { members, red, files, commands, complete };
}

/** A release's partial measurement is never a full-run history row. The
 * preparation owns its lifecycle; the claim also protects the checkout if
 * that process dies before its child groups have ended. */
export async function releaseSweep(repo, release, {
  root = mcHome(), env = process.env, say = () => {}, signal = null, preparation = null,
  round = sweepRound, claims = {}, onSpawn = null,
} = {}) {
  const sha = release.head;
  const ref = releaseRef(release.branch);
  let claim;
  try {
    for (;;) {
      signal?.throwIfAborted();
      const taken = claimFullRun({ repo: repo.name, sha, ref, verb: 'release sweep', kind: 'sweep-release', root, preparation, ...claims });
      if (taken.claimed) { claim = taken.claim; break; }
      await awaitClaim(taken.joined || taken.waitFor, { root, ...claims, signal });
    }
    const report = await round({ repoPath: repo.path, root, env, sha, ref, checkout: 'sweep-release',
      additionalMembers: release.previous_reds ?? release.claimed_reds ?? [], say, signal,
      onSpawn: pgid => { addClaimGroup(claim, pgid, { root, ...claims }); onSpawn?.(pgid); } });
    const result = sweepResult(report);
    if (result.red.length) return { head: sha, outcome: 'red', reds: result.red, report: {
      candidate: { red_files: (report.candidate?.red_files || []).filter(file => result.red.includes(file)), red_tests: (report.candidate?.red_tests || []).filter(test => result.red.includes(test.file)) },
      extra_gates: report.extra_gates, alone: report.alone, output_path: report.output_path, cut_files: report.cut_files, stalled_files: report.stalled_files, stopped_at: report.stopped_at, reason: report.reason,
    } };
    if (result.complete && report.ok) return { head: sha, outcome: 'green' };
    return { head: sha, outcome: 'not-run', reason: report.reason || 'not completely measured' };
  } catch (error) {
    return { head: sha, outcome: 'not-run', reason: error.message };
  } finally { if (claim) releaseClaim(claim, { root, ...claims }); }
}

// Keep the evidence of a red until the receiver acknowledges it. Replaying a
// tip may find different reds (or pass); neither erases an observed failure.
// Prefer the most recent measurement of each member that is still red.
function pendingRepair(report, result, previous, history) {
  const files = result.files.filter(file => result.red.includes(file));
  const commands = result.commands.filter(command => result.red.includes(`command:${command.packageScript}`));
  const tests = (report.candidate?.red_tests || []).filter(test => result.red.includes(test.file)).map(test => shapeMainRedTest({ ...test, output_path: Object.hasOwn(test, 'output_path') ? test.output_path : report.output_path ?? null }));
  const cuts = { ...previous?.cuts };
  for (const member of result.red) delete cuts[member];
  Object.assign(cuts, commandCutsOf(report));
  for (const file of files) {
    if ([...(report.cut_files || []), ...(report.stalled_files || [])].includes(file)) {
      cuts[file] = report.reason || 'did not finish in the sweep';
      if (!tests.some(test => test.file === file)) tests.push({ file, name: null, error: [cuts[file]], output_path: report.output_path ?? null });
    }
  }
  const green = { ...previous?.green };
  for (const member of result.red) {
    if (!Object.hasOwn(green, member)) {
      green[member] = history.findLast(row => row.delivered && row.outcome === 'green' && row.members.includes(member))?.commit || null;
    }
  }
  return {
    files: [...new Set([...(previous?.files || []), ...files])],
    commands: [...(previous?.commands || []).filter(command => !result.red.includes(`command:${command.packageScript}`)), ...commands],
    tests: [...(previous?.tests || []).filter(test => !result.red.includes(test.file)), ...tests],
    incomplete: [...(previous?.incomplete || []).filter(member => !result.red.includes(member)), ...(!result.complete ? result.red : [])],
    green, cuts,
  };
}

/**
 * Bisection finds the transition. A monotonic predicate is not guaranteed by
 * test results; inspect the remaining commits too before claiming the first
 * red, rather than inventing a monotone history from a binary search.
 * Only the one member is ever executed on an attribution step.
 */
async function firstRedFor(repo, member, green, tip, { git, measureMember, signal, tipMeasured }) {
  const between = (reason) => ({ kind: 'between', commit: null, pr: null, range: [green, tip], reason });
  if (!green) return { kind: 'seen', commit: tip, pr: null, range: null, reason: 'no green sweep before' };
  if (!tipMeasured) return between('the tip could not be completely measured');
  if (green === tip) return between('the same commit measured both red and green');
  try {
    const path = git(repo.path, ['rev-list', '--first-parent', '--reverse', `${green}..${tip}`]);
    const commits = [green, ...String(path?.stdout || '').trim().split(/\s+/u).filter(Boolean)];
    if (path?.status !== 0 || commits.at(-1) !== tip) return between('first-parent history could not be read');
    const parent = git(repo.path, ['rev-parse', `${commits[1]}^1`]);
    if (parent?.status !== 0 || String(parent.stdout).trim() !== green) return between('green is not on the first-parent history');
    const measured = new Map([[0, false], [commits.length - 1, true]]);
    async function probe(index) {
      if (measured.has(index)) return measured.get(index);
      if (signal?.aborted) throw new Error('sweep stopped');
      const commit = commits[index];
      const report = await measureMember(commit, member);
      const result = sweepResult(report);
      if (report.base?.commit !== commit || !result.complete || !result.members.includes(member)) throw new Error(`${shortSha(commit)} could not measure ${member}`);
      const red = result.red.includes(member);
      measured.set(index, red);
      return red;
    }
    let a = 0;
    let b = commits.length - 1;
    while (b - a > 1) {
      const mid = Math.floor((a + b) / 2);
      if (await probe(mid)) b = mid;
      else a = mid;
    }
    // Confirm the monotonicity needed to call this the first red, including
    // both sides of the transition. Reuse the measurements already taken.
    for (let index = 1; index < commits.length - 1; index++) {
      if (await probe(index) !== (index >= b)) return between('history was not monotone');
    }
    const commit = commits[b];
    const subject = git(repo.path, ['show', '-s', '--format=%s', commit]);
    const pr = subject?.status === 0 ? /\(#(\d+)\)\s*$/u.exec(String(subject.stdout).trim()) : null;
    return { kind: 'at', commit, pr: pr ? Number(pr[1]) : null, range: null };
  } catch (error) {
    return between(error.message);
  }
}

const durationWords = seconds => `${Math.floor(seconds / 60)} min ${seconds % 60} s`;

function sweepSpeaker(repo, root, say, clock) {
  return message => {
    const line = `${new Date(clock()).toISOString()}  ${repo.name}  sweep  ${message}`;
    try {
      mkdirSync(join(root, 'nightly'), { recursive: true });
      appendFileSync(join(root, 'nightly', 'sweep.log'), `${line}\n`);
    } catch (error) { say(`sweep log could not be written: ${error.message}`); }
    say(line);
  };
}

export async function sweepRun(repo, {
  root = mcHome(), env = process.env, sha = null, say = () => {}, narrate = say,
  clock = () => Date.now(), git = sweepGit, round = sweepRound, claims = {},
  repair = requestMainRepair, attribute = attributeMainRepair, signal = null,
  handover = null, onMeasuring = null, wait = true,
} = {}) {
  const tell = sweepSpeaker(repo, root, say, clock);
  if (!sha) {
    const head = sweepHead(repo, git);
    if (!head.sha) { tell(`not run — origin/main could not be read (${head.reason}); trying again at the next pass`); return null; }
    sha = head.sha;
  }
  const stop = () => signal?.aborted || handover?.aborted;
  let claim;
  while (!stop()) {
    let result;
    try { result = claimFullRun({ repo: repo.name, sha, kind: 'sweep', verb: 'sweep', root, ...claims }); }
    catch (error) { tell(`not run  main ${shortSha(sha)} — could not claim the sweep (${error.message}); trying again at the next pass`); return null; }
    if (result.claimed) { claim = result.claim; break; }
    if (!wait) return null;
    const other = result.joined || result.waitFor;
    tell(`waiting for ${shortSha(other.sha)} (${claimHolder(other, { root, ...claims })}) — its sweep holds the checkout`);
    await awaitClaim(other, { root, ...claims, signal: signal && handover ? AbortSignal.any([signal, handover]) : signal || handover });
    if (stop()) return null;
    if (result.joined) {
      const prior = sweepHistory(repo.name, { root }).findLast(row => row.commit === sha && row.delivered && Date.parse(row.at) >= Date.parse(other.started));
      if (prior) return prior;
    }
  }
  if (!claim) return null;
  const started = clock();
  const onSpawn = pgid => addClaimGroup(claim, pgid, { root, ...claims });
  const measure = (commit, members = null) => round({ repoPath: repo.path, root, env, sha: commit, members, say: narrate, signal, onSpawn });
  try {
    onMeasuring?.(claim);
    const history = sweepHistory(repo.name, { root });
    const latest = history.findLast(row => row.delivered);
    const outstanding = pendingSweeps(history);
    // Recheck the selection under the claim: another starter could have
    // recorded a red between the chore's history read and this claim.
    if (!wait && outstanding.length && outstanding[0].commit !== sha) return null;
    const pending = outstanding.find(row => row.commit === sha);
    if (!wait && !pending && latest?.commit === sha) return latest;
    const report = await measure(sha);
    if (signal?.aborted) { tell(`not run  main ${shortSha(sha)} — stopped before it finished`); return null; }
    const result = sweepResult(report);
    if ((report.base?.commit || result.complete || result.red.length) && report.base?.commit !== sha) {
      throw new Error('the round did not measure the expected commit');
    }
    for (const omitted of report.sweep?.left_out || []) tell(`left out: ${omitted} (not in the full plan at ${shortSha(sha)})`);
    const row = { commit: sha, at: new Date(clock()).toISOString(), seconds: Math.round((clock() - started) / 1000),
      members: result.members, red: result.red, outcome: result.red.length ? 'red' : result.complete && report.ok ? 'green' : 'not run', delivered: false };
    const accepted = [];
    const errors = [];
    const delivery = pendingRepair(report, result, pending?.pending_delivery, history);
    const red = [...delivery.files, ...delivery.commands.map(command => `command:${command.packageScript}`)];
    if (red.length) {
      row.pending_delivery = delivery;
      // Journal the observed red before asking the receiver. If the starter
      // dies after either write, its successor has the tip and the evidence.
      // Even if this write fails, try the repair and the final history write.
      try { recordSweep(repo.name, history, row, root); }
      catch (error) { tell(`could not save pending delivery at ${shortSha(sha)}: ${error.message}`); }
      // One request preserves the existing mixed main/release-red rule. Its
      // receipt maps each member to its existing or newly created entry.
      const asked = repair({ repo: repo.name, root: workRoot(env), base: sha, finder: `the sweep of ${shortSha(sha)}`,
        withMembers: true, files: delivery.files, commands: delivery.commands, tests: delivery.tests, origin: 'sweep', cuts: delivery.cuts,
        contains: (commit, base) => {
          const result = git(repo.path, ['merge-base', '--is-ancestor', commit, base]);
          return result?.status === 0 ? true : result?.status === 1 ? false : null;
        } });
      if (asked?.skipped) errors.push(asked.skipped);
      else for (const member of red) {
        const answer = asked?.member_results?.find(one => one.file === member);
        if (!answer?.id || !['created', 'open', 'finished'].includes(answer.status)) errors.push(`no delivery answer for ${member}`);
        else accepted.push({ member, id: answer.id });
      }
    }
    row.delivered = !errors.length && (red.length > 0 || (result.complete && report.ok)
      || (report.stopped_at === 'selection' && report.reason === 'no sweep member is in the full plan'));
    if (row.delivered) delete row.pending_delivery;
    // A red that stopped the round still goes to mend. A mere preparation
    // or measurement fault is due again, never a delivered green.
    let historyError = null;
    try { recordSweep(repo.name, history, row, root); }
    catch (error) { historyError = error.message; row.delivered = false; }
    const commands = row.members.filter(member => member.startsWith('command:')).length;
    const counts = `${row.members.length - commands} files and ${commands} command gates ${result.complete ? 'in' : 'selected, stopped after'} ${durationWords(row.seconds)}`;
    const queued = accepted.map(one => one.id.slice(0, 8)).join(', ');
    const replayed = red.filter(member => !row.red.includes(member));
    const replay = replayed.length ? `; earlier reds at this tip: ${replayed.join(', ')}` : '';
    const mend = queued ? `; main-red mend queued: ${queued}` : '';
    if (historyError || errors.length) tell(`not delivered  main ${shortSha(sha)} — ${historyError ? `sweep history could not be written (${historyError})` : `main-red queue could not be written (${errors.join('; ')})`}; sweeping again at the next pass; ${counts}${row.red.length ? `; red: ${row.red.join(', ')}` : ''}${replay}${mend}`);
    else if (row.outcome === 'red') tell(`red  main ${shortSha(sha)} — ${row.red.length} red: ${row.red.join(', ')} — main-red mend queued: ${queued || 'none'}; ${counts}${replay}`);
    else if (row.outcome === 'green') tell(`green  main ${shortSha(sha)} — ${counts}${replay}${mend}`);
    else tell(`not run  main ${shortSha(sha)} — ${report.reason || 'not completely measured'}; ${counts}${replay}${mend}`);

    for (const row of detailsOfReport(report, sha, 'sweep')) tell(`${row.member} — ${row.explanation.message}`);

    // The durable delivery precedes attribution. A failed attribution never
    // rolls delivery back or opens a separate entry.
    if (row.delivered) for (const { member, id } of accepted) {
      if (signal?.aborted) break;
      const green = delivery.green[member];
      const first = await firstRedFor(repo, member, green, sha, {
        git, signal, tipMeasured: !delivery.incomplete.includes(member), measureMember: (commit, name) => measure(commit, [name]),
      });
      const { reason, ...firstRed } = first;
      const words = first.kind === 'at' ? `first red at ${shortSha(first.commit)}${first.pr ? ` (${repo.name}#${first.pr})` : ''}`
        : first.kind === 'between' ? `first red between ${first.range.map(shortSha).join(' and ')} (${reason})`
          : `first seen at ${shortSha(first.commit)} (${reason})`;
      tell(`${member} ${words}`);
      try {
        if (!attribute({ repo: repo.name, root: workRoot(env), id, firstRed })) tell(`could not attribute ${member}: entry ${id} not found`);
      } catch (error) { tell(`could not attribute ${member}: ${error.message}`); }
    }
    return row;
  } catch (error) {
    tell(`not run  main ${shortSha(sha)} — ${error.message}; trying again at the next pass`);
    return null;
  } finally { releaseClaim(claim, { root, ...claims }); }
}

export async function sweepTick({
  root = mcHome(), env = process.env, repos = null, running = new Map(),
  shouldStop = () => false, signal = null, handover = null, say = () => {},
  clock = () => Date.now(), git = sweepGit, declared = sweepDeclared, ...options
} = {}) {
  const started = [];
  for (const repo of unique(repos || await knownRepos({ env }))) {
    if (shouldStop() || signal?.aborted || handover?.aborted) break;
    const history = sweepHistory(repo.name, { root });
    const pending = pendingSweeps(history)[0];
    if (!pending && !declared(repo, { root, git })) continue;
    const head = sweepHead(repo, git);
    if (!head.sha) {
      sweepSpeaker(repo, root, say, clock)(`not run — origin/main could not be read (${head.reason}); trying again at the next pass`);
      continue;
    }
    if (running.has(repo.path)) continue;
    // Do not wait on someone else's tip: another pass will pick the newest
    // tip when the claim is free, unless a measured red still needs delivery.
    if (liveClaims({ root, kind: 'sweep', ...options.claims }).some(claim => claim.repo === repo.name)) continue;
    if (!pending && history.findLast(row => row.delivered)?.commit === head.sha) continue;
    const sha = pending?.commit || head.sha;
    const state = { measuring: false, repo: repo.name, sha, since: null, kind: 'sweep' };
    const tracked = sweepRun(repo, { root, env, sha, say, narrate: () => {}, clock, git, signal, handover, ...options, wait: false,
      onMeasuring: claim => { state.measuring = true; state.since = claim.started; },
    }).finally(() => { if (running.get(repo.path) === tracked) running.delete(repo.path); });
    Object.defineProperties(tracked, Object.fromEntries(Object.keys(state).map(key => [key, { get: () => state[key] }])));
    running.set(repo.path, tracked);
    started.push(tracked);
  }
  return { done: Promise.all(started) };
}

export function sweepStatus(repo, { root = mcHome(), git = sweepGit } = {}) {
  if (!sweepDeclared(repo, { root, git })) return null;
  const rows = sweepHistory(repo.name, { root });
  const green = rows.findLast(row => row.delivered && row.outcome === 'green');
  const latest = rows.at(-1);
  const claim = liveClaims({ root, kind: 'sweep' }).find(one => one.repo === repo.name);
  return `${repo.name} sweep: ${green ? `last green ${shortSha(green.commit)} at ${green.at.slice(11, 16)}` : 'no green yet'}`
    + (claim ? `; running on ${shortSha(claim.sha)} since ${claim.started.slice(11, 16)}` : latest && latest !== green ? `; last ${latest.outcome} ${shortSha(latest.commit)}${latest.delivered ? '' : ' (not delivered)'}` : '');
}
