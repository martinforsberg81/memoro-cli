/**
 * `mc helper --collect` — the daily digest of what production is telling us,
 * gathered by a script. The digest and daily signals preserve the readings;
 * jev chooses areas for previously uncategorised signals.
 *
 * memoro already records everything this reads. Nothing read it unless a
 * person did. The sources do not share one failure domain, which is why each
 * section says what it could not read rather than the run failing as a unit:
 *
 *   - error fingerprints — `scripts/admin/survey-errors.mjs`, which resolves
 *     the admin token itself and prints JSON on stdout;
 *   - the analysis items behind `/improve` — `GET /admin/analysis`, the
 *     server's own LLM pass over errors and feedback, read here rather than
 *     synced into docs/TODO.md (decision mc-2);
 *   - AI-provider error counts — `GET /admin/ai-usage/provider-errors`,
 *     using the admin token and no provider messages;
 *   - per-code error counts — `GET /admin/errors/codes`;
 *   - daily failure analytics — `GET /admin/analytics/counts` and
 *     `GET /admin/security/signin-funnel` (failure fields only);
 *   - deploys — `~/mc/runner/log/deploys.tsv`, which is what `mc deploy`
 *     wrote around the deploy itself, read from this disk;
 *   - what is live — `GET /api/version`, public like the D1 probe, kept in
 *     `~/mc/runner/version.json` (`live-version.js`) so the page can say what
 *     production answers without going to the network itself, and the second
 *     half of the deploy section;
 *   - service health — `GET /admin/health`: secrets, D1, R2, KV, both
 *     Vectorize indexes and queues, each with its own verdict;
 *   - D1 health — `GET /ping-d1`, which needs no credential at all, and is
 *     kept as the reading that does not depend on the token;
 *   - the operations projection — `GET /admin/operations/status`: the nightly
 *     scheduler and its tasks, the claims resolver, the AI batches, each with
 *     the server's own conclusion, and the incident summary.
 *
 * Which surface, and why it matters: `/admin/*` is the admin-token surface,
 * `/api/admin/*` is session-admin. Measured against production 2026-08-29,
 * `/api/admin/health`, `/api/admin/operations/status` and
 * `/api/admin/analysis` all answered 401 to a bearer token — "Not logged in
 * or session has expired." — and the digest carried a standing "Not readable"
 * section for the first two. memoro #12461 (production build 24645,
 * 2026-10-03) put `GET /admin/health` and `GET /admin/operations/status` on
 * the token surface, and both answered 200 to the token this file reads the
 * same day. The digest uses the token surface for its own reads.
 *
 * The delta is the point of the file. Neither the scripts nor the routes know
 * what a previous run saw, so the previous digest is the only baseline there
 * is — which makes this file's own format the state, and is why it carries a
 * machine-readable block at the end.
 *
 * Error collection only reads production. The sole write is the receipt for
 * suggestion ids durably copied and verified locally (Martin, 2026-11-16
 * and 2026-11-18). `/ping-kv` is not called: it writes a probe key and deletes it
 * again. `/admin/health` reads KV with a `get` of a key that does not exist,
 * so KV is reported from there.
 */
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { NO_TOKEN, readAdminToken, readAdminAccessKey } from './admin-token.js';
import { attemptInFlight, checkWords } from './deploy-check.js';
import { evaluationConditions } from './deploy-evaluation.js';
import { lastDeploy } from './deploys.js';
import { runAsync as runGitAsync } from './git.js';
import { defaultRepos } from './repos.js';
import { cliFailing, cliRows as cliCollect, renderCliSections } from './helper-cli-collect.js';
import { collectImprovementSuggestions, receiptJson } from './helper-suggestions.js';
import { failureCounts, failureCountState, failureCountSignals, renderFailureCounts } from './helper-failure-counts.js';
import { collectSignals, digestSignals, writeSignals } from './helper-signals.js';
import { writeLiveVersion } from './live-version.js';
import { mcHome, programsHome, workRoot } from './paths.js';

export const DAY_MS = 24 * 60 * 60 * 1000;

/** Fingerprints asked of `/api/admin/errors`, whose own limit caps at 200. */
export const DEFAULT_LIMIT = 50;

/** Minimum daily increase for a new or rising fingerprint to be critical. */
export const DEFAULT_THRESHOLD = 20;

/**
 * Hours after which the newest deploy either source saw is called stale. It is
 * the threshold memoro's nightly `checkDeployAge` used until that task and the
 * GitHub deploy webhook it read were removed (2026-10-03); the digest kept it.
 */
export const DEPLOY_STALE_HOURS = 36;

/**
 * The checkout the admin scripts and the local secrets file live in: memoro's
 * `checkout` (repos.js). Null in a bare layout without `self/memoro`, and then
 * the digest says the error survey cannot run.
 */
export function memoroRoot(env = process.env) {
  return env.MC_MEMORO_ROOT || defaultRepos(env).find((repo) => repo.name === 'memoro')?.checkout || null;
}

export function intakeDir(env = process.env) {
  return join(workRoot(env), 'intake');
}

/**
 * `~/mc/runner/log/intake/<date>/` — where a file goes the moment its turn
 * ends, whatever the turn returned and whether or not it succeeded.
 *
 * The precedent is `~/mc/runner/log/closed/<name>/`, which is the same idea for
 * a workarea: what a round is finished with is moved, never deleted. The
 * unconditional part is what makes the drain terminate — a file kept back
 * because its turn failed is a file the next round takes again, and the round
 * after that, forever.
 */
export function intakeArchiveDir(env = process.env, now = new Date()) {
  return join(intakeArchiveRoot(env), now.toISOString().slice(0, 10));
}

/** `~/mc/runner/log/intake/` — the day directories the drain archives into. */
export function intakeArchiveRoot(env = process.env) {
  return join(workRoot(env), 'runner', 'log', 'intake');
}

/**
 * Everywhere a digest can be, newest room first: the inbox, then the archive's
 * day directories in reverse date order.
 *
 * The collect writes a digest straight into the day's archive directory
 * (since 2026-11-21); the inbox is still read for digests written before then
 * or by `mc helper --intake` runs on older files.
 */
export function digestDirs(env = process.env, list = readdirSync) {
  const root = intakeArchiveRoot(env);
  let days = [];
  try {
    days = list(root).filter((name) => /^\d{4}-\d{2}-\d{2}$/u.test(name)).sort().reverse();
  } catch { days = []; }
  return [intakeDir(env), ...days.map((day) => join(root, day))];
}

/**
 * Digest files for one repository across every room, newest day first.
 *
 * One lookup, because two callers want the same answer and the trap is the
 * same in both: `errors-memoro-2026-08-29.md` and `errors-2026-08-30.md` sort
 * wrongly against each other as strings, so the sort is on the date in the
 * name. Ties go to the earliest directory in `dirs`, which is the inbox —
 * a file being written now beats the same date already filed away.
 */
function digestFiles(dirs, { repo = 'memoro', exclude = null } = {}) {
  const own = new RegExp(`^errors-${repo}-\\d{4}-\\d{2}-\\d{2}\\.md$`, 'u');
  const legacy = /^errors-\d{4}-\d{2}-\d{2}\.md$/u;
  const found = [];
  for (const dir of dirs) {
    let names = [];
    try { names = readdirSync(dir); } catch { continue; }
    for (const name of names) {
      if (name === exclude) continue;
      // memoro also accepts the old unprefixed name. Renaming a file whose
      // entire purpose is to be *the previous one* would otherwise throw away
      // a day of delta, and memoro-cli has no such history to adopt.
      if (!(own.test(name) || (repo === 'memoro' && legacy.test(name)))) continue;
      found.push({ name, path: join(dir, name) });
    }
  }
  // Newest first, and the sort is stable — so an equal date keeps the
  // directory order above and the inbox's copy wins over the filed one.
  found.sort((a, b) => dateIn(b.name).localeCompare(dateIn(a.name)));
  return found;
}

/** The newest digest across every room, or null. */
export function findDigest(dirs, { repo = 'memoro', exclude = null, read = readFileSync } = {}) {
  const pick = digestFiles(dirs, { repo, exclude })[0];
  if (!pick) return null;
  try {
    return { name: pick.name, path: pick.path, text: read(pick.path, 'utf8'), mtime_ms: mtimeOf(pick.path) };
  } catch { return null; }
}

function mtimeOf(path) {
  try { return statSync(path).mtimeMs; } catch { return null; }
}

/**
 * `~/mc/helper/`: where the retired desk's old conversations stand, and a state
 * home, so they are not reported as strays and nothing deletes them. The desk
 * is `mc martin`; the intake turn's material is in `~/mc/intake/`.
 */
export function helperDir(env = process.env) {
  return join(workRoot(env), 'helper');
}

/** The programmes under `~/mc/programs/`, by name: its directories, dot-directories left out. */
export function programmeNames(env = process.env) {
  try {
    return readdirSync(programsHome(env), { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
      .map((entry) => entry.name)
      .sort();
  } catch { return []; }
}

export function baseUrl(env = process.env) {
  return env.MEMORO_BASE_URL || 'https://meetmemoro.app';
}

export { NO_TOKEN, readAdminToken };

/* -------------------------------------------------------------------- state */

const STATE_OPEN = '<!-- mc-helper:state v1';
const STATE_CLOSE = '-->';

/**
 * What a digest hands the next one: the fingerprints it saw with their
 * counts, and the operational conditions that were failing when it was
 * written, and each successfully read daily window count. A delta needs a
 * baseline; a window-read marker distinguishes a measured zero from no read.
 */
export function renderState({ fingerprints = [], failing = [], windowCounts = new Map() }) {
  const lines = [STATE_OPEN];
  for (const f of fingerprints) lines.push(`fingerprint ${f.fingerprint} ${f.count}`);
  for (const name of failing) lines.push(`failing ${name}`);
  for (const [source, counts] of windowCounts) {
    lines.push(`window-read ${source}`);
    for (const [key, count] of counts) lines.push(`window-count ${source} ${key} ${count}`);
  }
  lines.push(STATE_CLOSE);
  return lines.join('\n');
}

export function parseState(text) {
  const body = String(text || '');
  const from = body.indexOf(STATE_OPEN);
  const state = { fingerprints: new Map(), failing: new Set(), windowCounts: new Map() };
  if (from < 0) return state;
  const to = body.indexOf(STATE_CLOSE, from);
  const block = body.slice(from + STATE_OPEN.length, to < 0 ? body.length : to);
  for (const line of block.split('\n')) {
    const fingerprint = line.match(/^fingerprint\s+(\S+)\s+(\d+)\s*$/u);
    if (fingerprint) { state.fingerprints.set(fingerprint[1], Number(fingerprint[2])); continue; }
    const read = line.match(/^window-read (\S+)$/u);
    if (read) { state.windowCounts.set(read[1], new Map()); continue; }
    const daily = line.match(/^window-count (\S+) (\S+) (\S+)$/u);
    if (daily && Number.isFinite(Number(daily[3])) && Number(daily[3]) >= 0) {
      state.windowCounts.get(daily[1])?.set(daily[2], Number(daily[3]));
      continue;
    }
    const failing = line.match(/^failing\s+(.+?)\s*$/u);
    if (failing) state.failing.add(failing[1]);
  }
  return state;
}

/** The repositories the helper collects for, and the order it names them in. */
export const HELPER_REPOS = Object.freeze(['memoro', 'memoro-cli']);

/**
 * One digest per repository, named for it.
 *
 * `errors-<date>.md` was the name while memoro was the only thing with a
 * production to read. memoro-cli has one too — this machine — so the name
 * carries the repository, and the two deltas cannot end up measured against
 * each other's baseline.
 */
export function digestName(now, repo = 'memoro') {
  return `errors-${repo}-${now.toISOString().slice(0, 10)}.md`;
}

/**
 * The newest digest that is not the one about to be written. Two runs on the
 * same day therefore both measure against yesterday, instead of the second
 * comparing today's file with itself and reporting nothing new.
 *
 * It takes `env` rather than one directory because the baseline is not in the
 * inbox for long: the drain archives it, and a delta measured only against
 * `~/mc/intake/` became `first: true` for both repositories every day the
 * moment the backlog cleared.
 */
export function previousDigest(env = process.env, exclude = null, repo = 'memoro') {
  return findDigest(digestDirs(env), { repo, exclude });
}

function dateIn(name) {
  return /(\d{4}-\d{2}-\d{2})\.md$/u.exec(name)?.[1] || '';
}

/* -------------------------------------------------------------------- delta */

/** One reading per earlier day, including legacy names and archived digests. */
export function digestHistory(env, now, repo) {
  const today = now.toISOString().slice(0, 10);
  const seen = new Set();
  const history = [];
  for (const file of digestFiles(digestDirs(env), { repo })) {
    const day = dateIn(file.name);
    if (day >= today || seen.has(day)) continue;
    try {
      const text = readFileSync(file.path, 'utf8');
      if (!text.includes(STATE_OPEN) || !text.includes(STATE_CLOSE, text.indexOf(STATE_OPEN))) continue;
      history.push({ ...file, day, text, state: parseState(text) });
      seen.add(day);
    } catch { /* A digest that cannot be read is not a baseline. */ }
  }
  return history;
}

/** Delta bullets are new or rising signals, never a standing fingerprint. */
export function computeDelta({ signals, previous, threshold = DEFAULT_THRESHOLD }) {
  const fresh = signals.filter((s) => s.kind === 'fingerprint' && s.trend !== 'standing')
    .map((s) => ({ ...s, fingerprint: s.key, loud: s.critical || s.increase >= threshold }));
  fresh.sort((a, b) => b.count - a.count);
  const conditions = signals.filter((s) => s.kind === 'condition' && s.trend === 'new');
  return { first: !previous, fingerprints: fresh, failing: conditions.map((s) => s.key), conditions };
}

function renderDelta(delta, threshold) {
  const out = [];
  if (delta.first) out.push('_first digest — no baseline_');
  if (!delta.fingerprints.length && !delta.failing.length) {
    if (!delta.first) out.push('_nothing new_');
    return out;
  }
  const suffix = (s) => ` — ${s.area}${s.critical ? ` — critical: ${s.criticalReason}` : ''}`;
  for (const f of delta.fingerprints) out.push(`- ${f.loud ? '!' : '·'} \`${f.key}\` — ${f.line}${suffix(f)}`);
  for (const s of delta.conditions) out.push(`- ! \`${s.key}\` — failing now, and not in the last digest${suffix(s)}`);
  out.push('', `\`!\` = a new or rising fingerprint increasing by at least ${threshold} a day, or a newly failing condition. Critical signals carry their reason.`);
  return out;
}

/* ------------------------------------------------------------ source shapes */

/** `survey-errors.mjs` output → the fingerprint rows the digest renders. */
export function errorRows(survey) {
  const top = Array.isArray(survey?.topFingerprints) ? survey.topFingerprints : [];
  return top.map((e) => ({
    fingerprint: String(e.fingerprint || ''),
    message: String(e.normalizedMessage || ''),
    count: Number(e.count) || 0,
    status: e.status || 'unknown',
    firstSeen: e.firstSeen || null,
    lastSeen: e.lastSeen || null,
  })).filter((e) => e.fingerprint);
}

/** `/admin/analysis` → the items the server's own LLM pass produced. */
export function analysisRows(analysis) {
  const items = Array.isArray(analysis?.items) ? analysis.items : [];
  return items.map((item) => ({
    priority: item.priority || 'unknown',
    title: String(item.title || '').trim(),
    category: item.category || null,
    sourceType: item.source_type || null,
    occurrences: Number(item.occurrence_count) || 0,
    files: Array.isArray(item.affected_files) ? item.affected_files : [],
    refs: Array.isArray(item.source_refs) ? item.source_refs : [],
    suggestedFix: item.suggested_fix || null,
  }));
}

/**
 * How old production is, from the two readings that do not depend on memoro
 * telling anybody: mc's own record and what production answers it is.
 *
 * `row` — the last `deployed` line of `~/mc/runner/log/deploys.tsv`
 * (`deploys.js`) — is written by `mc deploy` around the deploy itself. `live`
 * is `/api/version` (`liveVersionState`), whose `build_time` is when the build
 * production is serving was made, however it got there. The age is the
 * fresher of the two, so a deploy made some other way is not stale merely
 * because mc did not run it, and *stale* needs an age: with neither reading
 * there is nothing to call old, and the section says so instead.
 *
 * Until 2026-10-03 this also read `/admin/deploy/logs`, the `deploy:index` KV
 * key a GitHub deploy webhook was meant to fill. It never did; memoro removed
 * the webhook, the route and the nightly `checkDeployAge` that read it.
 */
export function deployState(row, { now = new Date(), live = null, staleAfterHours = DEPLOY_STALE_HOURS, checking = null } = {}) {
  const hoursSince = (when) => {
    const at = Date.parse(when);
    return Number.isNaN(at) ? null : Math.round((now.getTime() - at) / 3_600_000);
  };
  const mc = row?.sha
    ? {
      sha: row.sha,
      build: row.build || null,
      at: row.ended || row.started || null,
      holder: row.holder || null,
      liveCommit: row.live_commit || null,
      check: row.check || '',
      check_why: row.check_why || '',
      checking: !row.check && checking?.started === row.started,
    }
    : null;
  const mcAgeHours = mc?.at ? hoursSince(mc.at) : null;
  const liveAgeHours = live && !live.error && live.buildTime ? hoursSince(live.buildTime) : null;
  const ages = [mcAgeHours, liveAgeHours].filter((hours) => hours != null);
  const age = ages.length ? Math.min(...ages) : null;
  return {
    mc,
    mcAgeHours,
    liveAgeHours,
    age,
    stale: age != null && age > staleAfterHours,
    staleAfterHours,
  };
}

/** `/api/version` → what production answers it is, in the three fields it has. */
export function liveVersionState(payload) {
  return {
    commit: payload?.commit || null,
    build: payload?.build ?? null,
    buildTime: payload?.build_time || null,
  };
}

/** `/ping-d1` → D1's own verdict, and the calls it timed. */
export function healthState(ping) {
  const timings = ping?.timings || {};
  const slow = Array.isArray(ping?.slow) ? ping.slow : [];
  return { d1: ping?.d1 || (ping?.ok ? 'healthy' : 'unknown'), totalMs: timings.total ?? null, slow };
}

/** The services `/admin/health` reports, in the order the digest names them. */
export const HEALTH_SERVICES = Object.freeze(['secrets', 'd1', 'r2', 'kv', 'knowledgeBaseVectors', 'universeVectors', 'queues']);

/**
 * `/admin/health` → the overall verdict and one row per service. memoro's own
 * vocabulary is `healthy`, `degraded`, `error` and `not_configured`; a service
 * the body carries that is not in `HEALTH_SERVICES` is kept, after the known
 * ones, rather than dropped.
 */
export function serviceHealthState(body) {
  const services = body?.services && typeof body.services === 'object' ? body.services : {};
  const names = [...HEALTH_SERVICES.filter((name) => name in services),
    ...Object.keys(services).filter((name) => !HEALTH_SERVICES.includes(name))];
  return {
    status: body?.status || 'unknown',
    checkedAt: body?.checkedAt || null,
    services: names.map((name) => {
      const s = services[name] || {};
      return {
        name,
        status: s.status || 'unknown',
        latency: typeof s.latency === 'number' ? s.latency : null,
        present: typeof s.present === 'number' ? s.present : null,
        total: typeof s.total === 'number' ? s.total : null,
        missing: Array.isArray(s.missing) ? s.missing.map(String) : [],
        note: s.note || null,
        error: s.error || null,
      };
    }),
  };
}

/** memoro's own reading of a run or task status (`isFailureStatus` / `isSuccessStatus`). */
const FAILED = new Set(['failure', 'failed', 'error', 'partial']);
const DONE = new Set(['success', 'completed', 'processed']);

/** When an operation last finished, by whichever time its shape carries. */
function operationFinished(op) {
  const run = op?.latestRun || {};
  const event = op?.latestEvent || {};
  return run.finishedAt || run.processedAt || run.providerTerminalAt || event.occurredAt || run.startedAt || run.submittedAt || null;
}

/**
 * `/admin/operations/status` → one row per operation, the nightly tasks that
 * did not complete, and the incident summary. The server's `conclusion` is
 * taken as given — `ok`, `watch` or `action` with its reason codes — because
 * it is memoro's judgement of its own processes, not one to re-derive here.
 */
export function operationsState(body) {
  const ops = Array.isArray(body?.operations) ? body.operations : [];
  const rows = ops.map((op) => ({
    key: String(op.key || ''),
    label: op.label || op.key || '?',
    state: op.state || 'unknown',
    level: op.conclusion?.level || 'unknown',
    reasons: Array.isArray(op.conclusion?.reasonCodes) ? op.conclusion.reasonCodes.map(String) : [],
    runStatus: op.latestRun?.status || op.latestEvent?.status || null,
    finished: operationFinished(op),
    counts: op.counts && typeof op.counts === 'object' ? op.counts : {},
  })).filter((row) => row.key);
  const nightlyOp = ops.find((op) => op.key === 'scheduler.nightly') || null;
  const nightly = nightlyOp
    ? {
      runStatus: nightlyOp.latestRun?.status || null,
      finished: nightlyOp.latestRun?.finishedAt || null,
      total: Number(nightlyOp.counts?.tasksTotal) || 0,
      failedCount: Number(nightlyOp.counts?.tasksFailed) || 0,
      reasons: Array.isArray(nightlyOp.conclusion?.reasonCodes) ? nightlyOp.conclusion.reasonCodes.map(String) : [],
      unfinished: (Array.isArray(nightlyOp.tasks) ? nightlyOp.tasks : [])
        .filter((task) => !DONE.has(task?.status))
        .map((task) => ({ name: String(task.name || '?'), status: task.status || 'unknown', errorCode: task.errorCode || null })),
    }
    : null;
  const summary = body?.incidents?.summary && typeof body.incidents.summary === 'object' ? body.incidents.summary : {};
  return {
    generatedAt: body?.generatedAt || null,
    rows,
    nightly,
    incidents: {
      source: body?.incidents?.source || null,
      groups: Object.entries(summary).map(([status, g]) => ({
        status, count: Number(g?.count) || 0, occurrences: Number(g?.occurrences) || 0, latestSeenAt: g?.latestSeenAt || null,
      })),
      totalGroups: body?.incidents?.totalGroups ?? null,
      totalOccurrences: body?.incidents?.totalOccurrences ?? null,
    },
    warnings: Array.isArray(body?.warnings) ? body.warnings.map(String) : [],
  };
}

/**
 * The named conditions the delta watches — the operational half of "what is
 * new". Fingerprints are the other half and carry their own identity.
 *
 * Each is a name that stays the same for as long as the thing is true, so the
 * delta raises it once, the day it starts. That is why an operation memoro
 * concludes needs `action` is one name per operation and not one per reason
 * code: the claims resolver's backlog has been `action` for months, and a
 * name that changed with its counts would be "new" every day.
 */
export function failingConditions({ deploy, health, services = null, operations = null, offline = false }) {
  const failing = [];
  if (deploy?.stale) failing.push('deploy-stale');
  // With nothing on the network answering, a failed `/ping-d1` measured this
  // machine, not D1 — see `networkDown`. Nothing below is raised either: an
  // offline run read no service and no operation.
  if (health?.error) { if (!offline) failing.push('d1-unreachable'); } else if (health && health.d1 !== 'healthy') failing.push('d1-unhealthy');
  if (offline) return failing;
  if (services && !services.error) {
    for (const s of services.services || []) if (s.status !== 'healthy') failing.push(`health-${s.name}`);
  }
  if (operations && !operations.error) {
    const nightly = operations.nightly;
    if (nightly && (nightly.failedCount > 0 || FAILED.has(nightly.runStatus)
      || nightly.unfinished.some((task) => FAILED.has(task.status)))) failing.push('nightly-tasks-failed');
    if (nightly && nightly.reasons.some((code) => code === 'latest_run_stale' || code === 'no_run_data')) failing.push('nightly-stale');
    for (const row of operations.rows || []) if (row.level === 'action') failing.push(`operations-action-${row.key}`);
  }
  return failing;
}

/**
 * Whether every request to production went unanswered in this run — the
 * collector had no network, which no section can tell from a real outage on
 * its own (2026-09-15, 09-29, 10-02: all `fetch failed`, production healthy).
 * Only a request that got no response counts: a refusal or a 5xx came from
 * production, so the network was reached. A route skipped for want of a token
 * was never asked and is left out; one answer anywhere is enough to say no.
 */
export function networkDown(results) {
  const asked = results.filter((result) => result && result.error !== NO_TOKEN);
  return asked.length > 0 && asked.every((result) => !result.ok && result.unreached === true);
}

/* ------------------------------------------------------------------- render */

const clip = (text, max = 110) => {
  const one = String(text || '').replace(/\s+/gu, ' ').trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
};
const stamp = (d) => new Date(d).toISOString().replace(/\.\d{3}Z$/u, 'Z');
const short = (iso) => (iso ? String(iso).slice(0, 16).replace('T', ' ') : '—');
const sha7 = (sha) => (sha ? String(sha).slice(0, 7) : null);

export function renderDigest({
  now, since, previous, threshold, delta, errors, analysis, provider, health, deploy, live = null,
  services = { error: 'not read' }, operations = { error: 'not read' },
  mainCommit, notes = [], offline = false, failures = failureCounts(),
}) {
  const out = [];
  out.push(`# Errors and maintenance — ${stamp(now)}`, '');
  out.push(previous
    ? `Baseline: \`${previous.name}\`. Window: since ${stamp(since)}.`
    : `First digest — no baseline. Window: since ${stamp(since)}.`);
  for (const note of notes) out.push(`> ${note}`);
  out.push('');

  out.push('## New since the last digest', '');
  out.push(...renderDelta(delta, threshold));
  out.push('');

  out.push('## Error fingerprints', '');
  if (errors.error) out.push(`_could not read: ${errors.error}_`);
  else if (!errors.rows.length) out.push('_no fingerprints in the window_');
  else {
    const summary = Object.entries(errors.byStatus || {})
      .map(([status, g]) => `${status}: ${g.fingerprints} fingerprints / ${g.occurrences} occurrences`)
      .join(' · ');
    if (summary) out.push(summary, '');
    out.push('| fingerprint | hits | status | last seen | message |', '|---|---|---|---|---|');
    for (const e of errors.rows) {
      out.push(`| \`${e.fingerprint}\` | ${e.count} | ${e.status} | ${short(e.lastSeen)} | ${clip(e.message, 90)} |`);
    }
  }
  out.push('');

  out.push('## Analysis items', '');
  if (analysis.error) out.push(`_could not read: ${analysis.error}_`);
  else if (!analysis.rows.length) out.push(`_no items${analysis.message ? ` — ${clip(analysis.message)}` : ''}_`);
  else {
    if (analysis.analyzedAt) out.push(`Analysed ${short(analysis.analyzedAt)} over ${analysis.errorsAnalyzed ?? '?'} errors.`, '');
    out.push('| priority | title | occurrences | files |', '|---|---|---|---|');
    for (const item of analysis.rows) {
      out.push(`| ${item.priority} | ${clip(item.title, 80)} | ${item.occurrences} | ${clip(item.files.join(', '), 60)} |`);
    }
  }
  out.push('');

  out.push('## AI-provider errors', '');
  if (provider.error) out.push(`_could not read: ${provider.error}_`);
  else if (!provider.reasons.length) out.push('_no provider refusals in the window_');
  else {
    out.push('| provider | model | reason | calls | last seen |', '|---|---|---|---|---|');
    for (const r of provider.reasons) {
      out.push(`| ${r.provider} | ${clip(r.model, 30)} | ${clip(r.providerErrorType || r.errorCode || '—', 50)} | ${r.calls} | ${short(r.lastSeen)} |`);
    }
  }
  out.push('');

  out.push(...renderFailureCounts(failures));
  out.push('## Health', '');
  if (services.error) out.push(`\`/admin/health\`: _could not read: ${services.error}_`);
  else {
    out.push(`\`/admin/health\`: **${services.status}**${services.checkedAt ? ` (checked ${short(services.checkedAt)})` : ''}`, '');
    if (!services.services.length) out.push('_no services in the answer_');
    else {
      out.push('| service | status | detail |', '|---|---|---|');
      for (const s of services.services) out.push(`| ${s.name} | ${s.status} | ${serviceDetail(s)} |`);
    }
  }
  out.push('');
  if (health.error) out.push(`\`/ping-d1\`: _could not read: ${health.error}_`);
  else {
    out.push(`\`/ping-d1\`, which needs no credential — D1: **${health.d1}**${health.totalMs != null ? ` (${health.totalMs} ms)` : ''}${health.slow.length ? ` — slow: ${health.slow.join(', ')}` : ''}`);
  }
  out.push('', 'KV is read from `/admin/health`, which only `get`s a key. `/ping-kv` is not called: it writes a '
    + 'probe key and deletes it — a write, so the Contract keeps the helper out of it.', '');

  out.push('## Deploy', '');
  // mc's own record: what `mc deploy` wrote around the deploy it ran.
  if (deploy.mc) {
    const verified = deploy.mc.liveCommit ? `, verified live \`${sha7(deploy.mc.liveCommit)}\`` : ', no live version verified';
    out.push(`- mc's own last deploy: \`${sha7(deploy.mc.sha)}\`${deploy.mc.build ? ` build ${deploy.mc.build}` : ''} — `
      + `${short(deploy.mc.at)}${deploy.mc.holder ? ` by ${deploy.mc.holder}` : ''}${verified}`
      + `${deploy.mcAgeHours == null ? '' : ` (${deploy.mcAgeHours} h ago)`}`
      + ` · ${checkWords(deploy.mc, { checking: deploy.mc.checking })}`);
  } else {
    out.push('- mc has deployed nothing itself — `~/mc/runner/log/deploys.tsv` holds no `deployed` row. '
      + '`mc deploy` writes one before and after every deploy it runs.');
  }
  if (live?.error) out.push(`- \`/api/version\`: _could not read: ${live.error}_`);
  else if (live) {
    out.push(`- \`/api/version\`: build ${live.build ?? '?'} · \`${sha7(live.commit) || '?'}\``
      + `${live.buildTime ? `, built ${short(live.buildTime)}` : ''}`);
    // What mc's deploy shipped is what the script verified live when it did,
    // and the row's `sha` only when it verified nothing: `deploy.mjs` fetches
    // and fast-forwards to `origin/main` itself, so the two can differ for a
    // deploy that took — and that is not somebody else's deploy.
    const mcShipped = deploy.mc?.liveCommit || deploy.mc?.sha;
    // One side may be abbreviated: the same commit at two lengths is not a mismatch.
    if (live.commit && mcShipped && !sameCommit(live.commit, mcShipped)) {
      // Seven characters unless those are the same seven: then the whole of both.
      const [answers, shipped] = sha7(live.commit) === sha7(mcShipped) ? [live.commit, mcShipped] : [sha7(live.commit), sha7(mcShipped)];
      out.push(`- **Production is answering \`${answers}\`, not mc's last deploy \`${shipped}\`.** `
        + 'Somebody deployed another way, or that deploy did not take.');
    }
  }
  out.push(deploy.age == null
    ? '- Age: unknown — neither mc\'s record nor `/api/version` gave a time'
    : `- Age: ${deploy.age} h${deploy.stale ? ` — **stale**, over ${deploy.staleAfterHours} h` : ''}`);
  out.push(mainCommit
    ? `- origin/main in the local checkout: ${mainCommit}`
    : '- origin/main: not read from a local checkout');
  out.push('');

  out.push('## Operations', '');
  if (operations.error) out.push(`_could not read: ${operations.error}_`);
  else {
    if (operations.generatedAt) out.push(`\`/admin/operations/status\`, generated ${short(operations.generatedAt)}.`, '');
    for (const warning of operations.warnings) out.push(`> ${clip(warning)}`);
    if (operations.warnings.length) out.push('');
    if (!operations.rows.length) out.push('_no operations in the answer_');
    else {
      out.push('| operation | conclusion | reasons | latest run | counts |', '|---|---|---|---|---|');
      for (const row of operations.rows) {
        out.push(`| ${clip(row.label, 40)} | ${row.level} | ${clip(row.reasons.join(', ') || '—', 100)} `
          + `| ${row.runStatus || '—'} ${short(row.finished)} | ${clip(countsText(row.counts) || '—', 100)} |`);
      }
    }
    out.push('');
    const nightly = operations.nightly;
    if (!nightly) out.push('Nightly: _not in the answer_');
    else if (!nightly.unfinished.length) out.push(`Nightly: all ${nightly.total} tasks completed.`);
    else {
      out.push(`Nightly: ${nightly.unfinished.length} of ${nightly.total} tasks did not complete:`);
      for (const task of nightly.unfinished) out.push(`- \`${task.name}\` — ${task.status}${task.errorCode ? ` (${task.errorCode})` : ''}`);
    }
    out.push('');
    const inc = operations.incidents;
    if (inc.groups.length || inc.totalGroups != null) {
      const groups = inc.groups.map((g) => `${g.status} ${g.count} groups / ${g.occurrences} occurrences, latest ${short(g.latestSeenAt)}`);
      const total = inc.totalGroups != null ? `${inc.totalGroups} groups / ${inc.totalOccurrences ?? '?'} occurrences in all` : null;
      out.push(`Incidents${inc.source ? ` (${inc.source})` : ''}: ${[...groups, total].filter(Boolean).join(' · ')}`);
    } else out.push('Incidents: _none in the answer_');
  }
  out.push('');

  out.push(renderState({
    fingerprints: errors.rows, failing: failingConditions({ deploy, health, services, operations, offline }),
    windowCounts: failureCountState(failures),
  }), '');
  return out.join('\n');
}

/** One service's detail cell: latency, present-of-total, note, error — whatever it carries. */
function serviceDetail(s) {
  const parts = [];
  if (s.latency != null) parts.push(`${s.latency} ms`);
  if (s.present != null && s.total != null) parts.push(`${s.present}/${s.total} present`);
  if (s.missing.length) parts.push(`missing ${s.missing.join(', ')}`);
  if (s.note) parts.push(clip(s.note, 50));
  if (s.error) parts.push(clip(s.error, 60));
  return parts.join(', ') || '—';
}

/**
 * An operation's counts, compact: the numbers that are not zero, and the
 * failure counts even when they are, because "0 failed" is the reading.
 */
function countsText(counts) {
  return Object.entries(counts)
    .filter(([key, value]) => typeof value === 'number' && (value !== 0 || /fail/iu.test(key)))
    .map(([key, value]) => `${key} ${value}`)
    .join(', ');
}

/* ------------------------------------------------------------------ words */

/**
 * The one line a runner log and a person share: what the digest found that
 * the previous one had not. `mc helper --intake` prints it and `mc run` writes it into
 * the round's log, so the two can never describe the same digest differently.
 */
export function describeDigest({ delta, errors }) {
  if (delta.first) return `first digest, ${errors.rows.length} fingerprints — no baseline yet`;
  const loud = delta.fingerprints.filter((f) => f.loud).length;
  const rising = delta.fingerprints.filter((f) => f.trend === 'rising').length;
  const fresh = delta.fingerprints.length - rising;
  const parts = [`${fresh} new fingerprint${fresh === 1 ? '' : 's'}`];
  if (rising) parts.push(`${rising} rising`);
  if (loud) parts.push(`${loud} above the threshold`);
  if (delta.failing.length) {
    parts.push(`${delta.failing.length} newly failing condition${delta.failing.length === 1 ? '' : 's'}`);
  }
  return parts.join(', ');
}

/** Every section that could not be read, so a partial digest still complains. */
export function unreadableSections({ errors, analysis, provider, health, services, operations, failures }) {
  return [
    ['error fingerprints', errors],
    ['analysis items', analysis],
    ['AI-provider errors', provider],
    ['error codes', failures?.codes],
    ['failure analytics', failures?.analytics],
    ['client errors', failures?.clientErrors?.error === failures?.analytics?.error ? null : failures?.clientErrors],
    ['sign-in failures', failures?.signin],
    ['service health', services],
    ['D1 health', health],
    ['operations', operations],
  ].filter(([, source]) => source?.error);
}

/* ------------------------------------------------------------------ collect */

/**
 * Why a script failed, in one line: how it ended, then the first line of its
 * stderr that says anything. The last line was read until 2026-10-03 and said
 * nothing twice over — `}` closing `wranglerD1Json`'s JSON dump, and Node's
 * `Node.js v24.10.0` banner under an uncaught exception. An uncaught
 * exception's own `Error: …` line is preferred over the source location and
 * code excerpt Node prints above it.
 */
export function scriptFailure(error, stderr, timeout = null) {
  const lines = String(stderr || '').split('\n').map((line) => line.trim())
    .filter((line) => /[\p{L}\p{N}]/u.test(line) && !/^Node\.js v\d/u.test(line));
  const line = lines.find((one) => /^[\w$.]*Error\b[^:]*:/u.test(one)) || lines[0] || null;
  let how;
  if (typeof error?.code === 'number') how = `exit ${error.code}`;
  else if (error?.killed && timeout) how = `timed out after ${Math.round(timeout / 1000)} s`;
  else if (error?.signal) how = `killed by ${error.signal}`;
  else how = error?.code ? String(error.code) : 'failed';
  return clip(line ? `${how}: ${line}` : `${how}, nothing on stderr`, 160);
}

/** A memoro admin script, run in the memoro checkout, its JSON stdout parsed. */
function runScriptDefault(cwd, args, timeout) {
  return new Promise((resolve) => {
    execFile('node', args, { cwd, encoding: 'utf8', timeout, maxBuffer: 16 << 20 }, (error, stdout, stderr) => {
      if (error) {
        resolve({ ok: false, error: scriptFailure(error, stderr, timeout) });
        return;
      }
      try { resolve({ ok: true, json: JSON.parse(stdout) }); } catch { resolve({ ok: false, error: 'output was not JSON' }); }
    });
  });
}

/**
 * A GET against a memoro route. `token` is null for the public probes; a
 * route that wants one and does not get one is reported, not attempted.
 * Every call through this reader is a GET; suggestion receipts have their own bounded writer.
 */
export async function getJsonDefault(url, token) {
  if (token === null) return { ok: false, error: NO_TOKEN };
  try {
    const response = await fetch(url, {
      // Never a cached answer: the digest is a reading of production as it is
      // now, and `/api/version` in particular is only worth asking uncached.
      cache: 'no-store',
      headers: {
        'Cache-Control': 'no-store',
        ...(token ? { Authorization: `Bearer ${token}`, 'X-Operator-Purpose': 'maintenance' } : {}),
      },
      signal: AbortSignal.timeout(30_000),
    });
    const text = await response.text();
    if (!response.ok) return { ok: false, error: `${new URL(url).pathname} returned ${response.status}` };
    try { return { ok: true, json: JSON.parse(text) }; } catch { return { ok: false, error: 'response was not JSON' }; }
  } catch (error) {
    // No response at all — DNS, no route, a timeout. `networkDown` reads this.
    return { ok: false, error: clip(error?.message || String(error), 120), unreached: true };
  }
}

function runGitDefault(cwd, args) {
  return runGitAsync(undefined, ['-C', cwd, ...args], { timeoutMs: 20_000 })
    .then((r) => (r.error || r.status !== 0 ? null : String(r.stdout || '').trim()));
}

/**
 * Gather the sources and write `<work root>/runner/log/intake/<date>/errors-<repo>-<date>.md`.
 * Returns the path, the rendered text, and the data behind it.
 *
 * Nothing here is fatal on its own. A section that could not be read says so
 * in the digest and the run still succeeds.
 */
export async function collectHelper({
  env = process.env,
  now = new Date(),
  since = null,
  limit = DEFAULT_LIMIT,
  threshold = DEFAULT_THRESHOLD,
  memoro = memoroRoot(env),
  script = runScriptDefault,
  getJson = getJsonDefault,
  postJson = receiptJson,
  git = runGitDefault,
  // Which repository's production to read. memoro's includes remote sources;
  // memoro-cli's is this machine (helper-cli-collect.js). Same delta, same
  // state block, same threshold — one notion of "new since yesterday".
  repo = 'memoro',
  cli = cliCollect,
  signalDeps = {},
} = {}) {
  if (repo === 'memoro-cli') {
    return collectCli({ env, now, since, threshold, cli, signalDeps });
  }
  // Straight to the day's archive: no turn reads a digest any more (Martin, 2026-11-21); the page and the next delta find it there.
  const dir = intakeArchiveDir(env, now);
  const name = digestName(now, repo);
  const windowStart = since ? new Date(since) : new Date(now.getTime() - DAY_MS);
  const notes = [];

  const haveCheckout = Boolean(memoro) && existsSync(join(memoro, 'scripts', 'admin', 'survey-errors.mjs'));
  const where = memoro ? `no memoro checkout at ${memoro}` : 'no memoro checkout — ~/mc/self/memoro is missing';
  if (!haveCheckout) notes.push(`${where} — the error survey cannot run`);
  const token = readAdminToken(memoro, env);
  const base = baseUrl(env);
  const suggestions = await collectImprovementSuggestions({
    env, now, base, token: readAdminAccessKey(memoro, env, 'suggestions'), getJson, postJson,
  });
  if (suggestions.error) notes.push(suggestions.error);
  const missing = { ok: false, error: where };

  const [survey, providerRaw, analysisRaw, servicesRaw, operationsRaw, pingRaw, versionRaw, mainCommit, codesRaw, analyticsRaw, signinRaw] = await Promise.all([
    haveCheckout
      ? script(memoro, ['scripts/admin/survey-errors.mjs', '--env', 'production',
        '--limit', String(limit), '--since', windowStart.toISOString()], 60_000)
      : missing,
    getJson(`${base}/admin/ai-usage/provider-errors?days=1`, token),
    getJson(`${base}/admin/analysis`, token),
    // On the token surface since memoro #12461 (2026-10-03). Both are GETs
    // that read: `/admin/health` heads an R2 key and gets a KV key, it puts
    // nothing.
    getJson(`${base}/admin/health`, token),
    getJson(`${base}/admin/operations/status`, token),
    getJson(`${base}/ping-d1`, ''),
    // Public, like the D1 probe. The page cannot ask it — it is offline — so
    // this is where the answer is fetched and where its age starts counting.
    getJson(`${base}/api/version`, ''),
    haveCheckout ? git(memoro, ['log', '-1', '--format=%h %cI', 'origin/main']) : null,
    getJson(`${base}/admin/errors/codes?hours=24`, token),
    getJson(`${base}/admin/analytics/counts?days=1`, token),
    getJson(`${base}/admin/security/signin-funnel?days=1`, token),
  ]);

  const errors = survey.ok
    ? { rows: errorRows(survey.json), byStatus: survey.json?.byStatus || {} }
    : { rows: [], byStatus: {}, error: survey.error };
  const provider = providerRaw.ok
    ? { reasons: Array.isArray(providerRaw.json?.reasons) ? providerRaw.json.reasons : [] }
    : { reasons: [], error: providerRaw.error };
  const analysis = analysisRaw.ok
    ? {
      rows: analysisRows(analysisRaw.json),
      message: analysisRaw.json?.message || null,
      analyzedAt: analysisRaw.json?.analyzedAt || null,
      errorsAnalyzed: analysisRaw.json?.errorsAnalyzed ?? null,
    }
    : { rows: [], error: analysisRaw.error };
  const health = pingRaw.ok ? healthState(pingRaw.json) : { error: pingRaw.error };
  const services = servicesRaw.ok ? serviceHealthState(servicesRaw.json) : { error: servicesRaw.error };
  const operations = operationsRaw.ok ? operationsState(operationsRaw.json) : { error: operationsRaw.error };
  const live = versionRaw.ok ? liveVersionState(versionRaw.json) : { error: versionRaw.error };
  // The row is read straight from `deploys.tsv` rather than injected: `env`
  // already points the whole of mc at a throwaway work root, so a test writes
  // the file it wants read, and a faked reader would only prove the fake ran.
  const deploy = deployState(lastDeploy(env), { now, live, checking: attemptInFlight(env) });
  if (versionRaw.ok) writeLiveVersion(versionRaw.json, { env, now });

  const failures = failureCounts({ codesRaw, analyticsRaw, signinRaw });
  const requests = [providerRaw, analysisRaw, servicesRaw, operationsRaw, pingRaw, versionRaw, codesRaw, analyticsRaw, signinRaw];
  const offline = networkDown(requests);
  if (offline) {
    const asked = requests.filter((result) => result.error !== NO_TOKEN);
    const said = [...new Set(asked.map((result) => result.error))].join('; ');
    notes.push(`This machine could not reach the network in this run: all ${asked.length} requests to production `
      + `went unanswered (${said}). Nothing here says whether production is up, so \`d1-unreachable\` is not raised, `
      + 'and no service or operation condition either.');
  }

  const history = digestHistory(env, now, repo);
  const previous = history[0] ?? null;
  const failing = failingConditions({ deploy, health, services, operations, offline });
  try { failing.push(...evaluationConditions(env, now, windowStart)); }
  catch (error) { notes.push(`The evaluation ledger could not be read: ${error.message}`); }
  const signals = await collectSignals({ env, now, repo, root: intakeArchiveRoot(env), deps: signalDeps,
    signals: [
      ...digestSignals({ repo, now, fingerprints: errors.rows, failing, history, threshold }),
      ...failureCountSignals({ sources: failures, history, now, threshold, repo }),
    ],
  });
  const delta = computeDelta({ signals: signals.rows, previous, threshold });

  const text = renderDigest({
    now, since: windowStart, previous, threshold, delta,
    errors, analysis, provider, health, services, operations, deploy, live, mainCommit, notes, repo, offline, failures,
  });
  mkdirSync(dir, { recursive: true });
  const path = join(dir, name);
  writeFileSync(path, text);
  writeSignals(signals, now);
  return {
    path,
    text,
    repo,
    data: {
      since: windowStart, previous, delta, signals, errors, analysis, provider, health, services, operations, failures,
      deploy, live, mainCommit, notes, offline, suggestions,
    },
  };
}

/**
 * The memoro-cli digest: same delta, same state block, same file shape.
 *
 * It reads no network and holds no credential — everything it needs is
 * already on this disk, written by mc about itself. That is why it is the
 * cheap half and why it can run every day without asking anybody for a token.
 */
async function collectCli({ env, now, since, threshold, cli = cliCollect, signalDeps }) {
  const dir = intakeArchiveDir(env, now);
  const repo = 'memoro-cli';
  const name = digestName(now, repo);
  const windowStart = since ? new Date(since) : new Date(now.getTime() - DAY_MS);
  const measured = cli({ root: mcHome(env), work: workRoot(env), since: windowStart, now });
  const failing = cliFailing({ open: measured.open, lastRun: measured.lastRun, now });
  const history = digestHistory(env, now, repo);
  const previous = history[0] ?? null;
  const signals = await collectSignals({ env, now, repo, root: intakeArchiveRoot(env), deps: signalDeps,
    signals: digestSignals({ repo, now, fingerprints: measured.rows, failing, history, threshold }),
  });
  const delta = computeDelta({ signals: signals.rows, previous, threshold });

  const out = [];
  out.push(`# mc itself — ${stamp(now)}`, '');
  out.push(previous
    ? `Baseline: \`${previous.name}\`. Window: since ${stamp(windowStart)}.`
    : `First digest for ${repo} — no baseline. Window: since ${stamp(windowStart)}.`);
  out.push('', 'memoro-cli has no server to ask. Its production is this machine, and it records',
    'what happens in `logs/mc.log`, `gate-rounds.jsonl`, `repo-leases/leases.log` and',
    '`runner/log/runs.tsv`. This is those four, counted.', '');

  out.push('## New since the last digest', '');
  out.push(...renderDelta(delta, threshold));
  out.push('');
  out.push(...renderCliSections({ cli: measured, threshold }));
  out.push('## Failing now', '');
  if (!failing.length) out.push('_nothing_');
  else for (const one of failing) out.push(`- \`${one}\``);
  out.push('');
  out.push(renderState({ fingerprints: measured.rows, failing }));

  const text = `${out.join('\n')}\n`;
  mkdirSync(dir, { recursive: true });
  const path = join(dir, name);
  writeFileSync(path, text);
  writeSignals(signals, now);
  return {
    path,
    text,
    repo,
    data: {
      since: windowStart, previous, delta, signals, notes: measured.notes,
      errors: { rows: measured.rows, byStatus: measured.byStatus },
      open: measured.open, failing, lastRun: measured.lastRun,
    },
  };
}

/** Two shas name one commit when either is a prefix of the other. */
export function sameCommit(a, b) {
  const [x, y] = [String(a).trim().toLowerCase(), String(b).trim().toLowerCase()];
  return Boolean(x && y) && (x.startsWith(y) || y.startsWith(x));
}
