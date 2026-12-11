/**
 * `mc backup restore`: the records in mc-state put into mc on this machine.
 *
 * One run fetches the backup's `main` and its `refs/unpublished/` branches
 * into a temporary repository beside the mc home, writes each file of `main`
 * to its place — `mc/…` under the work root (`~/mc`), `memoro-mc/…` under the
 * mc home (`~/.memoro/mc`) — fetches each unpublished branch into its code
 * repository when that repository is on this machine, and ends with a reading:
 * `mc programs list`, `mc goal list`, `mc martin get` and `mc martin horizons`
 * answer, and the records that name the home the backup came from are counted.
 *
 * A machine that already holds mc state — a record the table in
 * src/mc/backup-scope.js sends to the repository, under the work root or the
 * mc home — is refused unless `--replace` is given, which first moves the
 * state aside to `<root>.before-restore-<date>`. The mc home moves whole; the
 * work root keeps mc's installation (its checkout, the code repositories and
 * the dependency install) and moves everything else. Nothing is deleted.
 *
 * Restore writes no runtime file: the runner starts clean. It records the
 * homes the records were written under (the backup's `ORIGIN-HOME`) in
 * `<mc home>/restored-from.json` (src/mc/origin-home.js), where mc reads a
 * recorded path as a live file.
 *
 * Git is reached through `run` (src/mc/git.js); the network through
 * `transport.fetchState`, which a test replaces.
 */
import {
  copyFileSync, existsSync, lstatSync, mkdirSync, openSync, closeSync, readFileSync, readSync, readdirSync, renameSync, rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { run } from './git.js';
import { mcHome, workRoot } from './paths.js';
import { BACKUP_REMOTE, codeRepositories } from './backup.js';
import { dispositionOf } from './backup-scope.js';
import { dayTime } from './backup-status.js';
import { ORIGIN_HOME_FILE, currentHome, parseOriginHome, restoredFromPath } from './origin-home.js';

const STATE_REF = 'refs/state/main';
const BINARY_PROBE = 8000;

/** Entries of the work root that are mc's installation: they stay when `--replace` moves the state aside. */
export const INSTALLATION = Object.freeze(['self', 'repos', 'bin', 'npm', 'node_modules', 'package.json', 'package-lock.json']);

function git(cwd, args, { allowFailure = false } = {}) {
  const result = run(cwd, ['-c', 'core.hooksPath=/dev/null', '-c', 'core.autocrlf=false', '-c', 'core.quotePath=false', ...args], { maxBuffer: 1024 * 1024 * 1024 });
  if (result.error && !allowFailure) throw new Error(`git ${args[0]}: ${result.error.message}`);
  if (result.status !== 0 && !allowFailure) throw new Error(`git ${args[0]}: ${String(result.stderr ?? '').trim().split('\n').pop()}`);
  return result;
}
const out = (cwd, args) => String(git(cwd, args).stdout ?? '');
const lastLine = (text) => String(text ?? '').trim().split('\n').pop() || 'no reason given';

/** The network, as real git reaches it: the backup's main and unpublished branches into `cwd`. */
export function restoreTransport() {
  return {
    fetchState({ cwd, source }) {
      const fetched = git(cwd, ['fetch', '-q', '--no-tags', source, `+refs/heads/main:${STATE_REF}`, '+refs/unpublished/*:refs/unpublished/*'], { allowFailure: true });
      return fetched.status === 0 ? { ok: true } : { ok: false, reason: lastLine(fetched.stderr) };
    },
  };
}

const display = (env, path) => {
  const home = currentHome(env);
  return path.startsWith(`${home}/`) ? `~/${path.slice(home.length + 1)}` : path;
};

const entries = (dir) => { try { return readdirSync(dir).sort(); } catch { return []; } };

/** The roots that hold mc state: a top-level entry the scope table copies, under the work root or the mc home. */
export function heldState(env) {
  const root = workRoot(env);
  const holds = (key, dir) => entries(dir).some((name) => dispositionOf(key, name)?.disposition === 'copy');
  const held = [];
  if (holds('mc', root) || holds('martin', join(root, 'martin')) || holds('runner', join(root, 'runner'))) held.push(root);
  if (holds('mc-home', mcHome(env))) held.push(mcHome(env));
  return held;
}

const localDate = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

/** `<path>.before-restore-<date>`, numbered when a restore the same day already took that name. */
function asideName(path, now) {
  const base = `${path}.before-restore-${localDate(now)}`;
  let name = base;
  for (let n = 2; existsSync(name); n += 1) name = `${base}-${n}`;
  return name;
}

/** Rename, or copy and remove when the two paths are on different file systems. */
function move(from, to) {
  mkdirSync(dirname(to), { recursive: true });
  try { renameSync(from, to); return; } catch (error) { if (error.code !== 'EXDEV') throw error; }
  const stat = lstatSync(from);
  if (stat.isDirectory()) {
    mkdirSync(to, { recursive: true });
    for (const name of readdirSync(from)) move(join(from, name), join(to, name));
    rmSync(from, { recursive: true, force: true });
  } else {
    copyFileSync(from, to);
    rmSync(from, { force: true });
  }
}

/** Move the mc home aside whole, and the work root's entries but mc's installation. Returns the new names. */
function moveAside(env, now) {
  const moved = [];
  const home = mcHome(env);
  if (existsSync(home)) {
    const to = asideName(home, now);
    move(home, to);
    moved.push(to);
  }
  const root = workRoot(env);
  const leaving = entries(root).filter((name) => !INSTALLATION.includes(name));
  if (leaving.length) {
    const to = asideName(root, now);
    mkdirSync(to, { recursive: true });
    for (const name of leaving) move(join(root, name), join(to, name));
    moved.push(to);
  }
  return moved;
}

function isText(path) {
  const fd = openSync(path, 'r');
  try {
    const probe = Buffer.alloc(BINARY_PROBE);
    const read = readSync(fd, probe, 0, BINARY_PROBE, 0);
    return !probe.subarray(0, read).includes(0);
  } finally { closeSync(fd); }
}

/** Where a file of the repository goes on this machine, or null when it is no record. */
function placeOf(env, path) {
  if (path.startsWith('mc/')) return join(workRoot(env), path.slice('mc/'.length));
  if (path.startsWith('memoro-mc/')) return join(mcHome(env), path.slice('memoro-mc/'.length));
  return null;
}

/**
 * The backup's unpublished branches into the code repositories here. A branch
 * the repository has at another commit is kept; a repository that is not here
 * keeps its branches in mc-state. Returns the lines to print and the count fetched.
 */
function restoreBranches({ env, state }) {
  const lines = [];
  let fetched = 0;
  const held = new Map();
  for (const line of out(state, ['for-each-ref', '--format=%(objectname) %(refname)', 'refs/unpublished/']).split('\n').filter(Boolean)) {
    const at = line.indexOf(' ');
    const ref = line.slice(at + 1);
    const [, , repo, ...branch] = ref.split('/');
    if (!repo || !branch.length) continue;
    if (!held.has(repo)) held.set(repo, []);
    held.get(repo).push({ ref, branch: branch.join('/'), sha: line.slice(0, at) });
  }
  const here = new Map(codeRepositories(env).map((repo) => [repo.name, repo.dir]));
  for (const [repo, branches] of held) {
    const dir = here.get(repo);
    if (!dir) { lines.push(`mc backup restore: ${repo} is not on this machine — its ${branches.length} unpublished branches stay in mc-state`); continue; }
    for (const { ref, branch, sha } of branches) {
      const existing = git(dir, ['rev-parse', '-q', '--verify', `refs/heads/${branch}^{commit}`], { allowFailure: true });
      if (existing.status === 0) {
        if (String(existing.stdout).trim() !== sha) lines.push(`mc backup restore: ${repo} branch ${branch} is here at another commit — kept; mc-state's is ${ref}`);
        continue;
      }
      git(dir, ['fetch', '-q', '--no-tags', state, `${ref}:refs/heads/${branch}`]);
      fetched += 1;
    }
  }
  return { lines, fetched };
}

/** The reading: each command answers, or the first that does not is named with its last line. */
async function reading(env) {
  const commands = [
    ['programs', ['list'], () => import('./commands/programs.js')],
    ['goal', ['list'], () => import('./commands/goal.js')],
    ['martin', ['get'], () => import('./commands/martin.js')],
    ['martin', ['horizons'], () => import('./commands/martin.js')],
  ];
  for (const [verb, argv, load] of commands) {
    let err = '';
    const sink = { write: () => true };
    const code = await (await load()).run(argv, { env, stdout: sink, stderr: { write: (text) => { err += text; return true; } } });
    if (code !== 0) return `mc ${verb} ${argv.join(' ')} did not answer (${lastLine(err)})`;
  }
  return null;
}

/**
 * One restore. Prints its lines through `print` and `warn` and returns the
 * exit code.
 */
export async function runRestore({
  env = process.env, from = null, replace = false, now = () => new Date(), transport = restoreTransport(),
  print = (line) => process.stdout.write(`${line}\n`), warn = (line) => process.stderr.write(`${line}\n`),
} = {}) {
  const held = heldState(env);
  if (held.length && !replace) {
    print(`mc backup restore: this machine already holds mc state at ${held.map((path) => display(env, path)).join(' and ')} — nothing written; --replace moves it aside first`);
    return 1;
  }
  const home = mcHome(env);
  const state = `${home}.restore-${process.pid}`;
  try {
    rmSync(state, { recursive: true, force: true });
    mkdirSync(state, { recursive: true });
    git(state, ['init', '-q', '-b', 'main']);
    const fetched = transport.fetchState({ cwd: state, source: from ?? BACKUP_REMOTE });
    if (!fetched.ok) { print(`mc backup restore: could not fetch the backup (${fetched.reason}) — nothing written`); return 1; }
    const sha = String(git(state, ['rev-parse', '-q', '--verify', `${STATE_REF}^{commit}`]).stdout).trim();
    const date = out(state, ['log', '-1', '--format=%cI', sha]).trim();

    if (held.length) for (const path of moveAside(env, now())) print(`mc backup restore: the earlier state was moved to ${display(env, path)}`);

    git(state, ['checkout', '-q', '--detach', sha]);
    const files = out(state, ['ls-tree', '-r', '--name-only', '-z', sha]).split('\0').filter(Boolean);
    const placed = [];
    let origins = [];
    for (const path of files) {
      if (path === ORIGIN_HOME_FILE) { origins = parseOriginHome(readFileSync(join(state, path), 'utf8')); continue; }
      const target = placeOf(env, path);
      if (!target) continue;
      move(join(state, path), target);
      placed.push(target);
    }

    const here = currentHome(env);
    const earlier = origins.filter((path) => path !== here);
    mkdirSync(home, { recursive: true });
    writeFileSync(restoredFromPath(env), `${JSON.stringify({ origin_homes: earlier, sha, restored_at: now().toISOString() }, null, 2)}\n`);

    const branches = restoreBranches({ env, state });
    for (const line of branches.lines) warn(line);
    if (branches.fetched) print(`mc backup restore: ${branches.fetched} unpublished branches fetched into the code repositories`);

    const naming = earlier.length
      ? placed.filter((path) => isText(path) && earlier.some((origin) => readFileSync(path, 'utf8').includes(`${origin}/`))).length
      : 0;
    const silent = await reading(env);
    const head = `mc backup restore: ${placed.length} files from ${sha.slice(0, 7)} (${dayTime(date)})`;
    if (silent) { print(`${head} — ${silent}`); return 1; }
    const named = origins.length
      ? `${naming} records name paths under ${(earlier.length ? earlier : origins).join(', ')}, read under ${here}`
      : 'the backup names no origin home, records are read as recorded';
    print(`${head} — programmes, goals, horizons and items read; ${named}`);
    return 0;
  } catch (error) {
    print(`mc backup restore: stopped (${error.message.split('\n')[0]})`);
    return 1;
  } finally {
    rmSync(state, { recursive: true, force: true });
  }
}
