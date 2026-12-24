/**
 * `mc tidy` — list first, then remove, per root (tidy.js, ruling 39).
 *
 *   mc tidy                  the dry run: what would go and what stays, by
 *                            rule, and the list file it wrote
 *   mc tidy --apply          the same list written, then removed from —
 *                            each target asked again first
 *   mc tidy --json           the list object
 *   Rebuildable caches use rule B: exact paths, fresh inactivity/identity
 *   checks, 72 hours for shared caches, finished-goal ownership for native outputs.
 *
 *   mc tidy --days <n>       how old a loose transcript must be (default 14)
 *   mc tidy --docker         Docker only: images unused for three days;
 *                            with --apply it starts the runtime
 *                            if it is down, which nothing else here does
 *
 * Without `--docker` the Docker half runs too, but only on a runtime that is
 * already up. The runner runs it once a day, and its pressure pass under
 * 30 GB (disk-pressure.js); what it applies then is never a retired workarea
 * (rule W, tidy.js), which only a person's `mc tidy --apply` removes — a
 * headless session (`MC_HEADLESS=1`) is not one.
 *
 * `--apply` is a cleanup like the runner's (cleanup.js): one at a time on the
 * machine, so while another is going it starts none and exits 1. A dry run
 * removes nothing and always runs.
 *
 * Every run begins with the disk as the policy reads it: measured free
 * bytes and current pressure (`diskSummary`) — and `--json` carries the
 * current reading plus named diagnostic history as `disk`. The list's byte
 * counts are what removal is expected to give back, never a measurement.
 */
import { readFileSync } from 'node:fs';

import { cleanupReporter, liveCleanup } from '../cleanup.js';
import { describeSize } from '../conversations.js';
import { mcCleanup } from '../disk-admission.js';
import { BY_HAND, alreadyGoingLine, diskSummary } from '../disk-pressure.js';
import { tidyDocker } from '../docker.js';
import { runnerDir, runnerScratchDir, workRoot } from '../paths.js';
import { DEFAULT_DAYS, ROUTINE, runTidy, shortPath } from '../tidy.js';
import { branchGcLine } from '../tidy-branches.js';
import { scanArgs } from './flags.js';
import { commandUsage } from '../command-help.js';

const SHOWN = 10;

export function usage() {
  return commandUsage('tidy');
}

export async function run(argv, deps = {}) {
  const stdout = deps.stdout || process.stdout;
  const stderr = deps.stderr || process.stderr;
  const opts = parseArgs(argv);
  if (opts.error) {
    stderr.write(`mc: ${opts.error}\n`);
    stderr.write(usage());
    return 2;
  }
  return tidyCommand(opts, { stdout, stderr, tidy: deps.tidy, docker: deps.docker, disk: deps.disk, cleanup: deps.cleanup });
}

/** The disk as the policy reads it here: the state file, one statfs and the claim of a cleanup going. */
export function realDisk(env) {
  return diskSummary({
    path: runnerScratchDir(env), stateDir: runnerDir(env),
    read: (path) => { try { return readFileSync(path, 'utf8'); } catch { return null; } },
    cleanup: liveCleanup(workRoot(env)),
  });
}

export function parseArgs(argv) {
  const scanned = scanArgs(argv, { booleans: ['--json', '--apply', '--docker'], values: ['--days'] });
  const opts = {
    apply: Boolean(scanned.flags.apply), json: Boolean(scanned.flags.json), docker: Boolean(scanned.flags.docker), days: DEFAULT_DAYS,
  };
  if (scanned.error) return { ...opts, error: scanned.error };
  if (scanned.positional.length) return { ...opts, error: 'mc tidy takes no name — it looks at every root' };
  if (opts.docker && scanned.flags.days != null) return { ...opts, error: '--days is about transcripts, and --docker tidies only Docker' };
  return withDays(opts, scanned.flags.days);
}

/** `--days`, checked: a whole number of days, at least one. */
export function withDays(opts, days) {
  if (days === null || days === undefined) return opts;
  if (!/^\d+$/u.test(String(days)) || Number(days) < 1) return { ...opts, error: '--days wants a whole number of days, at least 1' };
  return { ...opts, days: Number(days) };
}

/**
 * Run, then print. Exit 1
 * when an apply kept something on re-check or a Docker prune failed.
 * `docker` is `tidyDocker`; `--docker` runs nothing else. `cleanup` is the
 * claim an apply holds while it runs (`cleanup.js`).
 */
export async function tidyCommand(opts, { stdout, stderr = process.stderr, tidy = runTidy, docker = tidyDocker, env = process.env, disk = null, cleanup = null } = {}) {
  // A caller with its own tidy and no `disk` or `cleanup` is a test: no reading of this machine and no claim on it.
  const own = Boolean(tidy && tidy !== runTidy);
  const reading = (disk || (own ? () => null : () => realDisk(env)))();
  const doors = { stdout, tidy, docker, env, reading };
  const claims = opts.apply ? cleanup || (own ? null : mcCleanup({ env })) : null;
  if (!claims) return tidyRun(opts, doors);
  const taken = claims.take({ kind: BY_HAND, before_bytes: reading?.available_bytes ?? null });
  if (!taken.ok) {
    stderr.write(`mc: ${alreadyGoingLine(taken.holder)}\n`);
    return 1;
  }
  const reporter = cleanupReporter((patch) => claims.progress(taken.claim.token, patch));
  const detach = reporter.attach();
  try {
    return await tidyRun(opts, { ...doors, progress: (patch) => reporter.report(patch) });
  } finally {
    detach();
    claims.release(taken.claim.token);
  }
}

async function tidyRun(opts, { stdout, tidy, docker, env, reading, progress = null }) {
  const prune = docker || tidyDocker;
  if (opts.docker) {
    progress?.({ phase: 'docker' });
    const answer = await prune({ apply: opts.apply, start: opts.apply ? { pid: process.pid, run: 'mc tidy --docker' } : null });
    if (opts.json) stdout.write(`${JSON.stringify(answer, null, 2)}\n`);
    else {
      stdout.write(`mc tidy --docker${opts.apply ? '' : ' — dry run'}\n`);
      writeDocker(stdout, answer);
    }
    return dockerFailed(answer) ? 1 : 0;
  }
  const { list, listPath, outcome } = (tidy || runTidy)({ apply: opts.apply, days: opts.days, person: env.MC_HEADLESS !== '1', ...(progress ? { progress } : {}) });
  progress?.({ phase: 'docker' });
  const answer = await prune({ apply: opts.apply });
  const code = outcome?.kept || dockerFailed(answer) ? 1 : 0;
  if (opts.json) {
    stdout.write(`${JSON.stringify({ ...list, ...(answer ? { docker: answer } : {}), ...(reading ? { disk: reading } : {}) }, null, 2)}\n`);
    return code;
  }
  stdout.write(`mc tidy${opts.apply ? '' : ' — dry run'}\n`);
  if (reading) {
    stdout.write('\n');
    for (const line of reading.lines) stdout.write(`${line}\n`);
  }
  const byRule = new Map();
  for (const item of list.targets) {
    if (!byRule.has(item.rule)) byRule.set(item.rule, { count: 0, bytes: 0 });
    const sum = byRule.get(item.rule);
    sum.count += 1;
    sum.bytes += item.bytes || 0;
  }
  if (!byRule.size) stdout.write('\nnothing to remove\n');
  for (const [rule, sum] of byRule) {
    const gc = rule === 'Y' ? branchGcLine(outcome?.gc) : '';
    stdout.write(`  ${rule.padEnd(9)} ${String(sum.count).padStart(5)}  ${gc || (rule === 'Y' ? 'branches' : describeSize(sum.bytes))}\n`);
  }
  if (list.targets.length) {
    stdout.write(`\ntargets${list.targets.length > SHOWN ? ` — the first ${SHOWN} of ${list.targets.length}` : ''}\n`);
    for (const item of list.targets.slice(0, SHOWN)) {
      stdout.write(`  ${item.rule}  ${shortPath(item.path)} — ${describeSize(item.bytes || 0)} — ${item.why}\n`);
    }
  }
  const told = list.kept.filter((item) => !ROUTINE.has(item.rule) || (item.rule === 'B' && item.why.startsWith('error:')));
  if (told.length) {
    stdout.write('\nkept\n');
    for (const item of told) stdout.write(`  ${item.rule}  ${shortPath(item.path)} — ${item.why}\n`);
  }
  stdout.write(`\nlist: ${shortPath(listPath)}\n`);
  if (outcome) {
    for (const item of outcome.applied.filter((entry) => entry.checkout_removed && !entry.branch_removed)) {
      stdout.write(`  ${shortPath(item.path)} — ${item.why}\n`);
    }
    for (const item of outcome.applied.filter((entry) => !entry.ok)) {
      stdout.write(`  not removed  ${shortPath(String(item.path))} — ${item.why}\n`);
    }
    stdout.write(`freed ${(outcome.freed / 1e9).toFixed(2)} GB in ${outcome.removed} items (estimated from the list), kept ${outcome.kept} on re-check\n`);
  }
  if (answer) {
    stdout.write('\n');
    writeDocker(stdout, answer);
  }
  return code;
}

/** Whether Docker was asked and a prune failed. A runtime that is down is not a failure. */
function dockerFailed(answer) {
  return Boolean(answer?.pruned?.some((item) => !item.ok));
}

/** `tidyDocker`'s answer, in lines. */
function writeDocker(stdout, answer) {
  if (!answer.up || (answer.reason && !answer.pruned.length)) {
    const hint = !answer.apply && !answer.up ? ' (mc tidy --docker --apply starts it)' : '';
    stdout.write(`docker: nothing pruned — ${answer.reason}${hint}\n`);
    return;
  }
  if (answer.reclaimable) {
    stdout.write(`docker: would prune images unused for 3 days — at most ${answer.reclaimable.images}\n`);
    return;
  }
  for (const item of answer.pruned) {
    stdout.write(item.ok
      ? `docker: ${item.what} unused for 3 days pruned — ${item.reclaimed || '0B'} reclaimed\n`
      : `docker: the ${item.what} prune failed — ${item.detail}\n`);
  }
}
