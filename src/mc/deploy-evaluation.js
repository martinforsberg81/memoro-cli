/**
 * The advisory world evaluation is not a deploy-check part. The runner is
 * the sole ledger writer: five rows are written before starting a detached
 * child, then replaced atomically by its complete result or a refusal.
 * A spent start is never retried, including after a runner restart.
 */
import { spawn } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFileAtomic, writeJsonAtomic } from './atomic-write.js';
import { deploysPath, parseDeploys, readDeploys, runningDeploy } from './deploys.js';
import { deployWorktreePath } from './deploy-worktree.js';
import { declarationAt, GREEN, killGroup, judgeVersion, readVersion } from './deploy-check.js';
import { exportAtRevAsync } from './export-at-rev.js';
import { installedScript } from './merger.js';
import { processAlive } from './lease-owner.js';
import { runTool } from './child-async.js';
import { workRoot } from './paths.js';

export const WORLD_CASES = ['newsletter-mention', 'document-mention', 'project-not-organisation',
  'organisation-address', 'current-family-plan'];
const RUNS = 3;
const LIMIT_MS = 90 * 60_000;
const HEADER = ['deploy', 'sha', 'suite', 'case', 'held', 'runs', 'status', 'reason', 'at', 'pid'];
const pathOf = env => join(dirname(deploysPath(env)), 'evaluations.tsv');
const dirOf = env => join(dirname(pathOf(env)), 'evaluations');
const floorPath = env => join(workRoot(env), 'runner', 'evaluations.json');
const resultPath = (env, row) => join(dirOf(env), `${row.deploy}.json`);
const line = value => String(value ?? '').replace(/\s+/gu, ' ').trim().slice(0, 240);
const readJson = path => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; } };
const iso = now => new Date(now()).toISOString();

export function readEvaluations(env = process.env) {
  try {
    const text = readFileSync(pathOf(env), 'utf8');
    if (!text.startsWith(HEADER.join('\t') + '\n')) throw new Error('evaluation ledger header unavailable');
    return parseDeploys(text);
  }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
}

function writeRows(env, rows) {
  writeFileAtomic(pathOf(env), [HEADER.join('\t'), ...rows.map(row => HEADER.map(key => line(row[key])).join('\t'))].join('\n') + '\n');
}

function groupRows(rows) {
  const groups = new Map();
  for (const row of rows) {
    const key = `${row.deploy}:${row.sha}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  return [...groups.values()];
}

/** Strict wire contract; a missing case or invalid count cannot be green. */
export function parseWorldReport(text) {
  let report;
  try { report = JSON.parse(text); } catch { return { reason: 'suite returned no report' }; }
  if (report?.suite !== 'world') return { reason: 'suite returned the wrong report' };
  if (report.status === 'could-not-run') return { reason: line(report.reason) || 'suite did not finish' };
  if (report.status !== 'finished' || !Array.isArray(report.cases) || report.cases.length !== WORLD_CASES.length
    || WORLD_CASES.some(id => report.cases.filter(c => c?.case === id && c.runs === RUNS
      && Number.isInteger(c.held) && c.held >= 0 && c.held <= RUNS).length !== 1)) return { reason: 'suite returned incomplete case counts' };
  return { cases: report.cases };
}

export function evaluationWords(rows) {
  if (!rows?.length || rows[0].status === 'running') return '';
  const sha = rows[0].sha.slice(0, 7);
  const prefix = `evaluation after ${sha}`;
  if (rows[0].status === 'could-not-run') return `${prefix} could not run: ${rows[0].reason}`;
  const failed = rows.filter(row => Number(row.held) !== RUNS);
  return `${prefix}: ${rows.length - failed.length} of ${rows.length} cases held`
    + (failed.length ? ` — ${failed.map(row => `world:${row.case} ${row.held} of ${RUNS}`).join(', ')}` : '');
}

export function evaluationFor(row, env = process.env) {
  if (!row) return '';
  try { return evaluationWords(readEvaluations(env).filter(r => r.deploy === row.started && r.sha === row.sha)); }
  catch { return 'evaluation unavailable'; }
}

/** The local observation is independent of whether today's network reads work. */
export function evaluationConditions(env, now, since = new Date(now.getTime() - 86_400_000)) {
  const groups = groupRows(readEvaluations(env)).filter(g => g[0].status !== 'running');
  const current = groups.filter(g => Date.parse(g[0].at) >= since.getTime() && Date.parse(g[0].at) <= now.getTime());
  const failing = new Set(current.flatMap(g => g.filter(r => r.status === 'finished' && Number(r.held) !== RUNS)
    .map(r => `evaluation:world:${r.case}`)));
  if (groups.length >= 2 && groups.slice(-2).every(g => g[0].status === 'could-not-run')) failing.add('evaluation-not-run');
  return [...failing];
}

const ENTRY = fileURLToPath(new URL('./deploy-evaluation-run.js', import.meta.url));

function startDefault(row, { env }) {
  const log = join(dirOf(env), `${row.deploy}.log`);
  let fd;
  try {
    mkdirSync(dirname(log), { recursive: true });
    fd = openSync(log, 'w', 0o600);
    const script = installedScript(join('src', 'mc', 'deploy-evaluation-run.js'), ENTRY, env);
    const child = spawn(process.execPath, [script.path, JSON.stringify(row)], {
      cwd: dirname(script.path), detached: true, stdio: ['ignore', fd, fd], env,
    });
    child.unref();
    return { pid: child.pid };
  } finally { if (fd != null) closeSync(fd); }
}

/**
 * No lease on the deploy checkout: the child exports the tested revision's
 * scripts into scratch. New deploys are free to start; their start invalidates
 * an unfinished evaluation. The result is checked against the deploy ledger
 * as well as production's version.
 */
export function evaluationTick({ env = process.env, now = Date.now, alive = processAlive, kill = killGroup,
  start = startDefault, running = runningDeploy, say = () => {}, stopRequested = () => false,
  updateRequested = () => false,
} = {}) {
  let floor = readJson(floorPath(env));
  if (!floor) {
    floor = { from: iso(now) };
    writeJsonAtomic(floorPath(env), floor);
  }
  const deploys = readDeploys(env);
  let rows = readEvaluations(env);
  const settle = (group, result) => {
    const first = group[0];
    const ended = result.at || iso(now);
    const final = group.map(row => ({
      ...row, pid: '', at: ended, status: result.reason ? 'could-not-run' : 'finished',
      reason: result.reason || '', held: result.reason ? 0 : result.cases.find(c => c.case === row.case).held,
    }));
    rows = rows.map(row => row.deploy === first.deploy && row.sha === first.sha
      ? final.find(r => r.case === row.case) : row);
    writeRows(env, rows);
    say(evaluationWords(final));
  };

  const pending = groupRows(rows).find(g => g[0].status === 'running');
  if (pending) {
    const row = pending[0];
    const pid = Number(row.pid);
    const live = pid > 0 && alive(pid);
    const result = readJson(resultPath(env, row));
    const later = deploys.find(d => d.started > row.deploy && (d.outcome === 'deployed' || d.outcome === 'running'));
    const superseded = later && (!result || Date.parse(later.started) <= Date.parse(result.at));
    if (superseded || (!result && (!live || now() - Date.parse(row.at) > LIMIT_MS))) {
      if (live) kill(pid, 'SIGTERM');
      settle(pending, { reason: superseded ? 'interrupted by the next deploy' : live ? 'evaluation passed its deadline' : 'interrupted' });
    } else if (result) {
      // The child's complete report is written before it exits.
      settle(pending, { ...parseWorldReport(JSON.stringify(result.report)), at: result.at });
    } else return;
  }

  if (stopRequested() || updateRequested() || running(env, { alive })) return;
  const due = deploys.filter(d => d.outcome === 'deployed' && d.check === 'green'
    && Date.parse(d.check_at) >= Date.parse(floor.from)
    && !rows.some(r => r.deploy === d.started && r.sha === d.sha));
  for (const deploy of due) {
    const group = WORLD_CASES.map(id => ({
      deploy: deploy.started, sha: deploy.sha, suite: 'world', case: id, held: '', runs: RUNS,
      status: 'running', reason: '', at: iso(now), pid: '',
    }));
    rows.push(...group);
    // Persist the intent before spawning. Even a restart here spends it.
    writeRows(env, rows);
    if (deploys.some(d => d.outcome === 'deployed' && d.started > deploy.started)) {
      settle(group, { reason: 'superseded before evaluation' });
      continue;
    }
    try {
      const result = start(group[0], { env });
      if (!result.pid) throw new Error('suite process did not start');
      for (const row of group) row.pid = result.pid;
      writeRows(env, rows);
    } catch (error) {
      settle(group, { reason: `could not start: ${line(error.message)}` });
    }
    return;
  }
}

/** Run only in the detached entry. Export exactly the commit under evaluation. */
export async function runWorldAtDeploy(row, env, {
  path = deployWorktreePath(env), declare = declarationAt, version = readVersion, run = runTool,
  exportTree = exportAtRevAsync, signal = null,
} = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'mc-world-'));
  const refused = reason => ({ suite: 'world', status: 'could-not-run', reason });
  try {
    if (signal?.aborted) return refused('interrupted');
    const declared = declare(path, row.sha);
    const base = declared.declaration?.environments?.prod?.base_url?.replace(/\/+$/u, '');
    if (!declared.ok || !base) return refused('production declaration unavailable');
    const before = judgeVersion(await version(base), row.sha);
    if (before.verdict !== GREEN) return refused(before.why);
    for (const name of ['scripts', 'src', 'config', 'package.json']) {
      if (signal?.aborted) return refused('interrupted');
      const why = await exportTree(path, row.sha, name, dir);
      if (why) return refused(why);
    }
    const script = join(dir, 'scripts/admin/ai-tests.mjs');
    if (!existsSync(join(dir, 'scripts/admin/ai-suites/world.mjs'))) return refused('the deployed revision has no world suite');
    if (signal?.aborted) return refused('interrupted');
    const outcome = await run(process.execPath, [script, '--env', 'production', '--base-url', base, '--suite', 'world'], {
      cwd: dir, env, signal, timeoutMs: LIMIT_MS, graceMs: 180_000,
    });
    if (signal?.aborted) return refused('interrupted');
    if (outcome.signal || outcome.error || ![0, 1].includes(outcome.status)) return refused(outcome.error?.code === 'ETIMEDOUT' ? 'suite timed out' : outcome.signal ? 'suite interrupted' : 'suite process failed');
    const after = judgeVersion(await version(base), row.sha, { second: true });
    if (after.verdict !== GREEN) return refused(after.why);
    const parsed = parseWorldReport(outcome.stdout);
    return parsed.reason ? refused(parsed.reason) : { suite: 'world', status: 'finished', cases: parsed.cases };
  } catch (error) { return refused(line(error.message)); }
  finally { rmSync(dir, { recursive: true, force: true }); }
}

/** The parent's persisted pid is the permission to start. An orphan from a
 * crash between spawn and recording the pid cannot run the suite. */
export async function executeEvaluation(row, { env = process.env, pid = process.pid, run = runWorldAtDeploy, now = Date.now } = {}) {
  for (let n = 0; n < 100; n++) {
    const current = readEvaluations(env).find(r => r.deploy === row.deploy && r.sha === row.sha);
    if (!current || current.status !== 'running') return;
    if (Number(current.pid) === pid) {
      const report = await run(row, env);
      writeJsonAtomic(resultPath(env, row), { report, at: iso(now) });
      return;
    }
    if (current.pid) return;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}
