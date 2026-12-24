/**
 * The cleanup's own process, started detached by `cleanup.js`: at nice 10, its
 * output in `~/mc/runner/log/tidy.log`. It reads the claim written for it, runs
 * the daily cleanup or the one for space, writes the result — the `tidy` row of
 * `runs.tsv` and the lines of `runner.log` — and releases the claim. It needs
 * nothing of whoever started it.
 */
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

import { appendRunRow, cleanupReporter, runnerLogLine, tidyRow } from './cleanup.js';
import { diskPolicy, mcCleanup, pressureSteps } from './disk-admission.js';
import { DAILY } from './disk-pressure.js';
import { tidyDocker } from './docker.js';
import { workRoot } from './paths.js';
import { lowerPriority } from './session-priority.js';
import { branchGcLine } from './tidy-branches.js';
import { runTidy } from './tidy.js';

const message = (error) => error?.message || String(error);
const isoSeconds = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/u, 'Z');

/** The tail of the tidy line for `tidyDocker`'s answer: empty when Docker was down or not asked. */
export function dockerNote(docker) {
  if (!docker?.pruned?.length) return '';
  const parts = docker.pruned.map((item) => (item.ok ? `${item.what} ${item.reclaimed || '0B'}` : `${item.what} failed — ${item.detail}`));
  return ` · docker: ${parts.join(', ')}`;
}

/**
 * The daily cleanup: tidy's rules, then Docker's images, one row and one line
 * however it went. `doors`: `{ tidy, docker, row, say, now }`.
 */
async function daily({ claim, progress, doors }) {
  const { tidy, docker: images, row, say, now } = doors;
  let outcome = null;
  let docker = null;
  let failure = null;
  try {
    const ran = await tidy({ daily: true, progress });
    outcome = ran?.outcome || null;
    progress({ phase: 'docker' });
    docker = ran?.docker || await images();
  } catch (error) { failure = message(error); }
  const gc = branchGcLine(outcome?.gc);
  row(tidyRow({ ts: isoSeconds(now()), seconds: Math.max(0, Math.round((now() - Date.parse(claim.since)) / 1000)), outcome, gc, failed: Boolean(failure) }));
  say(failure
    ? `tidy (daily): failed — ${failure}`
    : `tidy (daily): freed ${((outcome?.freed || 0) / 1e9).toFixed(2)} GB in ${outcome?.removed || 0} items, kept ${outcome?.kept || 0} on re-check${gc ? ` · Y ${gc}` : ''}${dockerNote(docker)}`);
  return failure ? 'failed' : 'ran';
}

/** The work the claim names. `doors` are the real ones, or a test's. */
export async function runCleanup({ claim, progress = () => {}, doors }) {
  if (claim.kind === DAILY) return daily({ claim, progress, doors });
  try {
    const relief = await doors.disk.relieve({ trigger: claim.trigger || 'cleanup', before: claim.before_bytes, prior: claim.prior || [] });
    // This process has the claim, so a lease held elsewhere is no cleanup it can lean on: nothing was tidied.
    if (relief?.skipped === 'busy') throw new Error(`pid ${relief.holder.pid} holds the pressure pass; nothing was tidied`);
    return 'ran';
  } catch (error) {
    doors.say(`disk: pressure pass (${claim.trigger}) failed — ${message(error)}; ${doors.disk.died(`the cleanup failed: ${message(error)}`, { trigger: claim.trigger })}`);
    return 'failed';
  }
}

/**
 * This machine's doors for the cleanup `claim` names. Exported for a process that stands in for the
 * cleanup: it replaces every door that removes — `tidy`, `docker` and `disk`.
 */
export function realDoors({ env, root, claim, progress }) {
  const now = () => Date.now();
  const say = (line) => {
    process.stdout.write(`${isoSeconds(now())}  ${line}\n`);
    runnerLogLine(root, now(), line);
  };
  return {
    now, say,
    row: (row) => appendRunRow(root, row),
    tidy: async (options) => runTidy({ apply: true, env, ...options }),
    docker: async () => tidyDocker({ apply: true, env }),
    disk: diskPolicy({ env, say, steps: pressureSteps({ env, docker: claim.docker !== false, progress }) }),
  };
}

export async function main({ env = process.env, doors = realDoors } = {}) {
  lowerPriority(process.pid);
  const root = workRoot(env);
  const cleanup = mcCleanup({ env });
  const claim = cleanup.mine();
  if (!claim) return 0;
  const reporter = cleanupReporter((patch) => cleanup.progress(claim.token, patch));
  const detach = reporter.attach();
  const progress = (patch) => reporter.report(patch);
  try {
    return await runCleanup({ claim, progress, doors: doors({ env, root, claim, progress }) }) === 'failed' ? 1 : 0;
  } finally {
    detach();
    cleanup.release(claim.token);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  process.exitCode = await main();
}
