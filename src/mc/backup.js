/**
 * `mc backup`: mc's records into the private repository mc-state.
 *
 * One run copies what src/mc/backup-scope.js sends to the repository into a
 * local clone (`~/.memoro/mc/backup/`), commits what changed, finds the
 * branches of the code repositories that are on no remote, scans every commit
 * the push would send for credentials and production query results, and
 * pushes: the records to `main`, each unpublished branch to
 * `refs/unpublished/<repo>/<branch>`. `ORIGIN-HOME` at
 * the top names the homes the records were written under, this machine's
 * first, for `mc backup restore` (src/mc/backup-restore.js). A branch that has
 * reached its origin, or is gone, leaves mc-state.
 *
 * A match stops the push of the records, and the commit is not pushed later
 * until the match is allowed in src/mc/backup-allow.js or gone from the
 * working copy: a later run that finds the records clean as they stand
 * rebuilds the unpushed commits into one from the working copy. A branch
 * holding a match is left out and named. A push that fails keeps its commit
 * for the next run. One run at a time: a second exits quietly.
 *
 * Git is reached through `run` (src/mc/git.js); the network through
 * `transport` — fetch, push and ls-remote — which a test replaces.
 */
import {
  copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync,
  rmdirSync, rmSync, utimesSync, writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { run } from './git.js';
import { mcHome, reposHome, workRoot } from './paths.js';
import {
  BACKUP_SCOPE, BINARY_PROBE_BYTES, PICTURE_EXTENSIONS, REPOSITORY_DIRECTORY, RUNTIME_FILE, SIZE_LIMIT_BYTES, SKIPPED_DIRECTORIES,
  dispositionOf, excludedFile, isBackupBinary, isGoalCodeCopy, picturesAllowed,
} from './backup-scope.js';
import { BACKUP_ALLOW } from './backup-allow.js';
import { backupStatusPath, clockTime, readBackupStatus } from './backup-status.js';
import { ORIGIN_HOME_FILE, originHomeText } from './origin-home.js';

export const BACKUP_REMOTE = 'https://github.com/martinforsberg81/mc-state.git';
const SCOPE_FILE = 'src/mc/backup-scope.js';
const ALLOW_FILE = 'src/mc/backup-allow.js';
const BATCH = 500;
const COMMIT_GROUP = 100;
const PUSH_BATCH = 500;

export function backupClonePath(env = process.env) { return join(mcHome(env), 'backup'); }
export function backupLockPath(env = process.env) { return join(mcHome(env), 'backup.lock'); }
export function configuredBackupRemote(env) {
  const clone = backupClonePath(env);
  if (!existsSync(join(clone, '.git'))) return null;
  const result = git(clone, ['config', '--get', 'remote.origin.url'], { allowFailure: true });
  if (result.status === 1 && !result.error) return null; // No setting.
  if (result.status !== 0 || result.error) throw new Error('could not read the backup origin');
  const remote = String(result.stdout).trim();
  if (!remote || remote.includes('\n')) throw new Error('ambiguous backup origin');
  return remote;
}

/**
 * What looks like a credential, or like a query result from production. Each
 * pattern is tried on every line a commit adds; a match names the pattern,
 * never the text.
 */
export const SECRET_PATTERNS = Object.freeze([
  { name: 'private-key', regex: /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/u },
  { name: 'anthropic-key', regex: /\bsk-ant-[A-Za-z0-9_-]{20,}/u },
  { name: 'openai-key', regex: /\bsk-(?:proj|svcacct|admin)-[A-Za-z0-9_-]{20,}/u },
  { name: 'github-token', regex: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,})/u },
  { name: 'aws-key', regex: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/u },
  { name: 'google-key', regex: /\bAIza[0-9A-Za-z_-]{35}\b/u },
  { name: 'slack-token', regex: /\bxox[abposr]-[A-Za-z0-9-]{10,}/u },
  { name: 'jwt', regex: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/u },
  // A Cloudflare token has no shape of its own: it is caught where it is assigned, as every `NAME=value` credential.
  { name: 'credential-assignment', regex: /\b[A-Z][A-Z0-9_]*(?:TOKEN|SECRET|PASSWORD|PASSWD|API_KEY|APIKEY|ACCESS_KEY|CREDENTIALS?)(?:=|"\s*:\s*")["']?[A-Za-z0-9_\-./+=]{16,}/u },
  // A remote D1 result (`wrangler d1 execute --remote --json`, the D1 API, a Worker's `.all()`) holds users' rows
  // beside a `meta` that says who served them: `"served_by": "v3-prod"`, `"served_by_region": "WEUR"`. The match is
  // such a member with its value where JSON has one — after `{`, `,` or the line's start, before `,`, `}` or its end,
  // its quotes escaped or not — so a document that names the key in prose is none.
  { name: 'd1-remote-result', regex: /(?:^|[{,]|\\+n)\s*\\*"served_by(?:_region\\*"\s*:\s*\\*"[A-Z]{2,8}|\\*"\s*:\s*\\*"v\d+-prod)\\*"\s*(?:$|[,}]|\\+n)/u },
]);

// ---- git ----

function git(cwd, args, { input, allowFailure = false, buffer = false } = {}) {
  const result = run(cwd, ['-c', 'core.hooksPath=/dev/null', '-c', 'core.quotePath=false', '-c', 'commit.gpgSign=false', ...args], {
    input, maxBuffer: 1024 * 1024 * 1024, encoding: buffer ? 'buffer' : 'utf8',
  });
  if (result.error && !allowFailure) throw new Error(`git ${args[0]}: ${result.error.message}`);
  if (result.status !== 0 && !allowFailure) throw new Error(`git ${args.join(' ')}: ${String(result.stderr ?? '').trim().split('\n').pop()}`);
  return result;
}
const out = (cwd, args, options) => String(git(cwd, args, options).stdout ?? '');
const revision = (cwd, rev) => {
  const result = git(cwd, ['rev-parse', '-q', '--verify', `${rev}^{commit}`], { allowFailure: true });
  return result.status === 0 ? String(result.stdout).trim() : null;
};
const zList = (text) => String(text).split('\0').filter(Boolean);
const lastLine = (text) => String(text ?? '').trim().split('\n').pop() || 'no reason given';

/** The network, as real git reaches it. Each answers `{ ok, reason }`, `lsRemote` a Map of ref → sha. */
export function gitTransport() {
  return {
    fetch({ cwd }) {
      const heads = git(cwd, ['ls-remote', 'origin', 'refs/heads/main'], { allowFailure: true });
      if (heads.status !== 0) return { ok: false, reason: lastLine(heads.stderr) };
      if (!String(heads.stdout).trim()) { git(cwd, ['update-ref', '-d', 'refs/remotes/origin/main'], { allowFailure: true }); return { ok: true }; }
      const fetched = git(cwd, ['fetch', '-q', 'origin', '+refs/heads/main:refs/remotes/origin/main'], { allowFailure: true });
      return fetched.status === 0 ? { ok: true } : { ok: false, reason: lastLine(fetched.stderr) };
    },
    push({ cwd, remote, refspecs, createOnly = false }) {
      for (let at = 0; at < refspecs.length; at += PUSH_BATCH) {
        // --no-verify: a code repository's pre-push hook guards pushes to its own origin
        // (it refuses merged branches, one GitHub lookup each); mc-state is not that origin.
        const batch = refspecs.slice(at, at + PUSH_BATCH);
        const leases = createOnly ? batch.map((spec) => `--force-with-lease=${spec.split(':')[1]}:`) : [];
        const pushed = git(cwd, ['push', '-q', '--no-verify', ...leases, '--', remote, ...batch], { allowFailure: true });
        if (pushed.status !== 0) return { ok: false, reason: lastLine(pushed.stderr) };
      }
      return { ok: true };
    },
    lsRemote({ cwd, remote, pattern }) {
      const listed = git(cwd, ['ls-remote', remote, pattern], { allowFailure: true });
      if (listed.status !== 0) return { ok: false, reason: lastLine(listed.stderr), refs: new Map() };
      const refs = new Map();
      for (const line of String(listed.stdout).split('\n').filter(Boolean)) {
        const [sha, ref, extra] = line.split('\t');
        if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(sha) || !ref?.startsWith('refs/') || extra !== undefined || refs.has(ref)) {
          return { ok: false, reason: 'ambiguous ls-remote output', refs: new Map() };
        }
        refs.set(ref, sha);
      }
      return { ok: true, refs };
    },
  };
}

// ---- the lock ----

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; }
}

/** Take the run's lock: `{ release }`, or `{ busy: started }` while a live run holds it. */
function takeLock(path, now) {
  mkdirSync(dirname(path), { recursive: true });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      writeFileSync(path, JSON.stringify({ pid: process.pid, started: now.toISOString() }), { flag: 'wx' });
      return { release: () => rmSync(path, { force: true }) };
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      let held = null;
      try { held = JSON.parse(readFileSync(path, 'utf8')); } catch { /* half-written or unreadable: stale */ }
      if (held && Number.isInteger(held.pid) && alive(held.pid)) return { busy: held.started };
      rmSync(path, { force: true });
    }
  }
  return { busy: null };
}

// ---- the copy ----

const display = (env, path) => {
  const home = env.HOME || homedir();
  return path.startsWith(`${home}/`) ? `~/${path.slice(home.length + 1)}` : path;
};

const isPicture = (name) => PICTURE_EXTENSIONS.includes(name.split('.').pop().toLowerCase());

/**
 * Copy every record the table sends to the repository into the clone and
 * delete what no longer is one. Returns the kept files' count and bytes and
 * the entries no list names.
 */
function copyRecords({ env, clone }) {
  const roots = [
    { key: 'mc', dir: workRoot(env) },
    { key: 'martin', dir: join(workRoot(env), 'martin') },
    { key: 'runner', dir: join(workRoot(env), 'runner') },
    { key: 'mc-home', dir: mcHome(env) },
  ];
  const kept = new Set();
  const unclassified = [];
  let bytes = 0;
  const keep = (source, rel, stat) => {
    const target = join(clone, rel);
    kept.add(rel);
    bytes += stat.size;
    let current = null;
    try { current = lstatSync(target); } catch { /* not copied yet */ }
    if (current?.isFile() && current.size === stat.size && Math.floor(current.mtimeMs) === Math.floor(stat.mtimeMs)) return;
    mkdirSync(dirname(target), { recursive: true });
    if (current && !current.isFile()) rmSync(target, { recursive: true, force: true });
    copyFileSync(source, target);
    utimesSync(target, stat.atime, stat.mtime);
  };
  const consider = (source, rel, name, rootKey, rootRel, line, inEntry) => {
    let stat;
    try { stat = lstatSync(source); } catch { return; }
    if (stat.isSymbolicLink()) return;
    if (stat.isDirectory()) {
      if (name === '.git' || SKIPPED_DIRECTORIES.includes(name)) return;
      let names;
      try { names = readdirSync(source); } catch { return; }
      // A directory that holds .git is a worktree or a checkout: rebuildable, never a record.
      if (names.includes('.git') || isGoalCodeCopy(rel)) return;
      for (const child of names.sort()) consider(join(source, child), `${rel}/${child}`, child, rootKey, `${rootRel}/${child}`, line, inEntry ? `${inEntry}/${child}` : child);
      return;
    }
    if (!stat.isFile()) return;
    if (RUNTIME_FILE.test(name) || excludedFile(rootKey, rootRel) || stat.size > SIZE_LIMIT_BYTES) return;
    const picture = isPicture(name) && picturesAllowed(line, inEntry ?? '');
    if (!picture && isBackupBinary(source)) return;
    keep(source, rel, stat);
  };
  for (const { key, dir } of roots) {
    let names = [];
    try { names = readdirSync(dir).sort(); } catch { continue; }
    for (const name of names) {
      const line = dispositionOf(key, name);
      if (!line) { unclassified.push(display(env, join(dir, name))); continue; }
      if (line.disposition !== 'copy') continue;
      const rootRel = key === 'martin' || key === 'runner' ? `${key}/${name}` : name;
      consider(join(dir, name), `${REPOSITORY_DIRECTORY[key]}/${name}`, name, key === 'mc-home' ? 'mc-home' : 'mc', rootRel, line, null);
    }
  }
  // The homes the records were written under, this one first: a restore reads their paths under its own home.
  const origin = originHomeText(env);
  let held = null;
  try { held = readFileSync(join(clone, ORIGIN_HOME_FILE), 'utf8'); } catch { /* not written yet */ }
  if (held !== origin) writeFileSync(join(clone, ORIGIN_HOME_FILE), origin);
  pruneClone(clone, new Set([...kept, ORIGIN_HOME_FILE]));
  return { files: kept.size, bytes, unclassified };
}

/** Delete from the clone every file that is no record any more, and the directories left empty. */
function pruneClone(clone, kept) {
  const walk = (dir, rel) => {
    let names;
    try { names = readdirSync(dir); } catch { return true; }
    let empty = true;
    for (const name of names) {
      if (!rel && name === '.git') { empty = false; continue; }
      const path = join(dir, name);
      const childRel = rel ? `${rel}/${name}` : name;
      const stat = lstatSync(path);
      if (stat.isDirectory() && !stat.isSymbolicLink()) {
        if (walk(path, childRel)) rmdirSync(path); else empty = false;
      } else if (kept.has(childRel)) empty = false;
      else rmSync(path, { force: true });
    }
    return empty;
  };
  walk(clone, '');
}

// ---- the scan ----

/** The blobs among `objects` as Buffers, by the name asked for. */
function readBlobs(cwd, objects) {
  const found = new Map();
  for (let at = 0; at < objects.length; at += BATCH) {
    const names = objects.slice(at, at + BATCH);
    // The input goes as bytes: spawnSync encodes a string input with the output encoding, and 'buffer' is none.
    let raw = git(cwd, ['cat-file', '--batch'], { input: Buffer.from(`${names.join('\n')}\n`), buffer: true }).stdout;
    raw = Buffer.isBuffer(raw) ? raw : Buffer.from(String(raw ?? ''), 'utf8');
    let offset = 0;
    for (const name of names) {
      const end = raw.indexOf(10, offset);
      if (end < 0) break;
      const header = raw.subarray(offset, end).toString('utf8').split(' ');
      offset = end + 1;
      if (header[1] === 'missing' || header.length < 3) continue;
      const size = Number(header[2]);
      if (header[1] === 'blob') found.set(name, raw.subarray(offset, offset + size));
      offset += size + 1;
    }
  }
  return found;
}

const globMatch = (pattern, path) => new RegExp(`^${pattern.split('*').map((part) => part.replace(/[.+?^${}()|[\]\\]/gu, '\\$&')).join('.*')}$`, 'u').test(path);

function allowed(allow, { repo = null, path, pattern }) {
  return allow.some((entry) => entry.pattern === pattern && (entry.repo ?? null) === repo && globMatch(entry.path, path));
}

/**
 * What each commit adds or changes against its parent, asked for them all in one
 * `diff-tree`: `sha → [{ path, before, after }]`, the blobs by object id and
 * `before` null for an added file. A commit that changes nothing is not named.
 */
function changesOf(cwd, commits) {
  const input = commits.map(({ sha, parent }) => (parent ? `${sha} ${parent}` : sha)).join('\n');
  const fields = zList(out(cwd, ['diff-tree', '--stdin', '-r', '--root', '-z', '--no-renames', '--no-abbrev'], { input: `${input}\n` }));
  const changes = new Map();
  let files;
  for (let at = 0; at < fields.length; at += 1) {
    if (!fields[at].startsWith(':')) { changes.set(fields[at], files = []); continue; }
    const [, , before, after, status] = fields[at].split(' ');
    const path = fields[at += 1];
    if (status === 'A') files.push({ path, before: null, after });
    else if (status === 'M' || status === 'T') files.push({ path, before, after });
  }
  return changes;
}

/**
 * The lines each commit adds, scanned. `commits` are `{ sha, parent }`, the
 * parent null for a root. Returns the matches, the first per file and pattern
 * in each commit: `{ sha, path, pattern }`. Git is asked once per
 * `COMMIT_GROUP` commits for their files and once for those files' contents,
 * so a long history costs no process per commit.
 */
function scanCommits({ cwd, commits, allow, repo = null }) {
  const matches = [];
  for (let at = 0; at < commits.length; at += COMMIT_GROUP) {
    const group = commits.slice(at, at + COMMIT_GROUP);
    const changes = changesOf(cwd, group);
    const blobs = readBlobs(cwd, [...new Set([...changes.values()].flat().flatMap(({ before, after }) => (before ? [before, after] : [after])))]);
    for (const { sha } of group) {
      for (const { path, before, after } of (changes.get(sha) ?? []).sort((a, b) => (a.path < b.path ? -1 : 1))) {
        const body = blobs.get(after);
        if (!body || body.subarray(0, BINARY_PROBE_BYTES).includes(0)) continue;
        const old = blobs.get(before);
        const known = new Set(old && !old.subarray(0, BINARY_PROBE_BYTES).includes(0) ? old.toString('utf8').split('\n') : []);
        const lines = body.toString('utf8').split('\n').filter((line) => !known.has(line));
        for (const { name, regex } of SECRET_PATTERNS) {
          if (!lines.some((line) => regex.test(line))) continue;
          if (allowed(allow, { repo, path, pattern: name })) continue;
          matches.push({ sha, path, pattern: name });
        }
      }
    }
  }
  return matches;
}

/** Commits as `{ sha, parent }` from `rev-list --parents` output. */
const parentsOf = (text) => String(text).split('\n').filter(Boolean).map((line) => { const [sha, parent = null] = line.split(' '); return { sha, parent }; });

// ---- the clone ----

function ensureClone(clone, remote) {
  if (existsSync(join(clone, '.git'))) return;
  mkdirSync(clone, { recursive: true });
  git(clone, ['init', '-q', '-b', 'main']);
  git(clone, ['remote', 'add', 'origin', remote]);
  git(clone, ['config', 'user.name', 'mc backup']);
  git(clone, ['config', 'user.email', 'mc-backup@localhost']);
}

function commitWorkingCopy(clone, now) {
  if (!out(clone, ['status', '--porcelain', '-z']).length) return false;
  git(clone, ['add', '-A', '-f']);
  git(clone, ['commit', '-q', '-m', `mc backup ${now.toISOString()}`]);
  return true;
}

/** The commit the push builds on: origin's main, else the clone's first commit. */
function baseOf(clone, originMain) {
  if (originMain) return originMain;
  return out(clone, ['rev-list', 'HEAD']).trim().split('\n').pop();
}

// ---- unpublished branches ----

/** The code repositories under `~/mc/repos`, as `{ name, dir }`; `mc backup restore` fetches into them too. */
export function codeRepositories(env) {
  let names = [];
  try { names = readdirSync(reposHome(env)).sort(); } catch { return []; }
  return names.filter((name) => existsSync(join(reposHome(env), name, 'HEAD')))
    .map((name) => ({ name: name.replace(/\.git$/u, ''), dir: join(reposHome(env), name) }));
}

const refMap = (cwd, prefix) => new Map(out(cwd, ['for-each-ref', '--format=%(objectname) %(refname)', prefix]).split('\n').filter(Boolean)
  .map((line) => { const at = line.indexOf(' '); return [line.slice(at + 1), line.slice(0, at)]; }));

/** The backup's credential scan, also used before tidy archives a branch. */
export function scanBranchCommits({ cwd, tips, repo, origin = refMap(cwd, 'refs/remotes/origin/').values(), allow = BACKUP_ALLOW }) {
  const input = [...new Set(tips), ...[...new Set(origin)].map((sha) => `^${sha}`)].join('\n');
  const commits = parentsOf(out(cwd, ['rev-list', '--parents', '--stdin'], { input: `${input}\n` }));
  return scanCommits({ cwd, commits, allow, repo });
}

/**
 * Each code repository's branches on no remote, against what mc-state holds:
 * the pushes to make, the refs to delete, and the branches left out.
 */
function unpublishedBranches({ env, clone, remote, transport, allow }) {
  const pushes = [];
  const deletions = [];
  const leftOut = [];
  for (const { name, dir } of codeRepositories(env)) {
    const heads = refMap(dir, 'refs/heads/');
    const origin = refMap(dir, 'refs/remotes/origin/');
    const prefix = `refs/unpublished/${name}/`;
    const listed = transport.lsRemote({ cwd: clone, remote: 'origin', pattern: `${prefix}*` });
    if (!listed.ok) throw Object.assign(new Error(listed.reason), { pushFailure: true });
    // ls-remote globs also match after a slash. An archived branch can have
    // "refs/unpublished/<repo>/" inside its name; it is not ours to prune.
    const held = new Map([...listed.refs].filter(([ref]) => ref.startsWith(prefix)));
    const unpublished = new Map([...heads].filter(([ref]) => !origin.has(`refs/remotes/origin/${ref.slice('refs/heads/'.length)}`))
      .map(([ref, sha]) => [ref.slice('refs/heads/'.length), sha]));
    for (const ref of held.keys()) if (!unpublished.has(ref.slice(prefix.length))) deletions.push(`:${ref}`);
    const changed = [...unpublished].filter(([branch, sha]) => held.get(prefix + branch) !== sha);
    if (!changed.length) continue;
    const matches = scanBranchCommits({ cwd: dir, tips: changed.map(([, sha]) => sha), origin: origin.values(), allow, repo: name });
    const refused = [];
    for (const [branch, sha] of changed) {
      const hit = matches.find((match) => match.sha === sha || git(dir, ['merge-base', '--is-ancestor', match.sha, sha], { allowFailure: true }).status === 0);
      if (hit) { refused.push(branch); leftOut.push({ repo: name, branch, pattern: hit.pattern }); }
    }
    const refspecs = changed.filter(([branch]) => !refused.includes(branch)).map(([branch, sha]) => `+${sha}:${prefix}${branch}`);
    if (refspecs.length) pushes.push({ repo: name, cwd: dir, refspecs });
  }
  return { pushes, deletions, leftOut, remote };
}

// ---- the run ----

export const formatSize = (bytes) => {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit += 1; }
  return unit === 0 ? `${value} B` : `${value.toFixed(1)} ${units[unit]}`;
};

export const leftOutLine = ({ repo, branch, pattern }) => `mc backup: ${repo} branch ${branch} matches ${pattern} — left out of the backup`;
export const unclassifiedLine = (path) => `mc backup: ${path} is in no list of ${SCOPE_FILE} — not copied`;

function writeStatus(env, status) {
  const path = backupStatusPath(env);
  mkdirSync(dirname(path), { recursive: true });
  const partial = `${path}.${process.pid}.tmp`;
  writeFileSync(partial, `${JSON.stringify(status, null, 2)}\n`);
  renameSync(partial, path);
}

/**
 * One backup run. Prints its lines through `print` (results) and `warn`
 * (warnings) and returns the exit code.
 */
export function runBackup({
  env = process.env, now = () => new Date(), transport = gitTransport(), allow = BACKUP_ALLOW, remote = null,
  print = (line) => process.stdout.write(`${line}\n`), warn = (line) => process.stderr.write(`${line}\n`),
} = {}) {
  const started = now();
  const lock = takeLock(backupLockPath(env), started);
  if (lock.busy !== undefined) {
    print(`mc backup: another run is under way (started ${lock.busy ? clockTime(lock.busy) : 'at an unknown time'})`);
    return 0;
  }
  const previous = readBackupStatus({ env }) ?? {};
  const status = { ...previous, first_run_at: previous.first_run_at ?? started.toISOString(), last_run_at: started.toISOString() };
  const fail = (reason, line) => {
    status.last_error = { at: now().toISOString(), reason };
    writeStatus(env, status);
    print(line);
    return 1;
  };
  try {
    const clone = backupClonePath(env);
    const configured = existsSync(join(clone, '.git')) ? out(clone, ['config', '--get', 'remote.origin.url'], { allowFailure: true }).trim() || null : null;
    const origin = remote ?? configured ?? BACKUP_REMOTE;
    ensureClone(clone, origin);
    if (configured && configured !== origin) git(clone, ['remote', 'set-url', 'origin', origin]);
    const fetched = transport.fetch({ cwd: clone });
    const originMain = fetched.ok ? revision(clone, 'refs/remotes/origin/main') : null;
    if (!revision(clone, 'HEAD')) {
      if (originMain) { git(clone, ['update-ref', 'refs/heads/main', originMain]); git(clone, ['read-tree', originMain]); }
      else git(clone, ['commit', '-q', '--allow-empty', '-m', 'mc-state begins']);
    }

    const copied = copyRecords({ env, clone });
    status.unclassified = copied.unclassified;
    for (const path of copied.unclassified) warn(unclassifiedLine(path));
    commitWorkingCopy(clone, started);
    if (!fetched.ok) return fail(fetched.reason, `mc backup: push failed (${fetched.reason}) — the commit is kept and goes with the next run`);

    const base = baseOf(clone, originMain);
    let head = revision(clone, 'HEAD');
    let unpushed = head !== originMain;
    if (unpushed) {
      let matches = scanCommits({ cwd: clone, commits: parentsOf(out(clone, ['rev-list', '--parents', `${base}..HEAD`])), allow });
      if (matches.length && !scanCommits({ cwd: clone, commits: [{ sha: head, parent: base }], allow }).length) {
        // The records are clean as they stand: rebuild what was never pushed from the working copy.
        git(clone, ['update-ref', 'refs/heads/main', base]);
        git(clone, ['read-tree', base]);
        commitWorkingCopy(clone, started);
        head = revision(clone, 'HEAD');
        unpushed = head !== originMain;
        matches = [];
      }
      if (matches.length) {
        for (const match of matches.slice(0, -1)) print(stopLine(match));
        const last = matches[matches.length - 1];
        return fail(`${last.path} matches ${last.pattern}`, stopLine(last));
      }
    }

    const branches = unpublishedBranches({ env, clone, remote: origin, transport, allow });
    for (const left of branches.leftOut) warn(leftOutLine(left));
    status.left_out_branches = branches.leftOut;
    if (!unpushed && !branches.pushes.length && !branches.deletions.length) {
      status.last_error = null;
      writeStatus(env, status);
      const since = previous.last_push?.at ?? status.last_run_at;
      print(`mc backup: nothing changed since ${clockTime(since)}`);
      return 0;
    }

    const changedFiles = unpushed ? zList(out(clone, ['diff', '--name-only', '-z', '--no-renames', base, head])).length : 0;
    if (unpushed) {
      const pushed = transport.push({ cwd: clone, remote: 'origin', refspecs: ['HEAD:refs/heads/main'] });
      if (!pushed.ok) return fail(pushed.reason, `mc backup: push failed (${pushed.reason}) — the commit is kept and goes with the next run`);
      git(clone, ['update-ref', 'refs/remotes/origin/main', head]);
    }
    for (const { cwd, refspecs } of branches.pushes) {
      const pushed = transport.push({ cwd, remote: origin, refspecs });
      if (!pushed.ok) return fail(pushed.reason, `mc backup: push failed (${pushed.reason}) — the commit is kept and goes with the next run`);
    }
    if (branches.deletions.length) {
      const pushed = transport.push({ cwd: clone, remote: 'origin', refspecs: branches.deletions });
      if (!pushed.ok) return fail(pushed.reason, `mc backup: push failed (${pushed.reason}) — the commit is kept and goes with the next run`);
    }
    const at = now().toISOString();
    status.last_push = {
      at, sha: head, changed: changedFiles, files: copied.files, bytes: copied.bytes,
      branches_pushed: branches.pushes.reduce((sum, push) => sum + push.refspecs.length, 0), branches_removed: branches.deletions.length,
    };
    status.last_error = null;
    writeStatus(env, status);
    print(`mc backup: pushed ${head.slice(0, 7)} — ${changedFiles} files changed, ${formatSize(copied.bytes)} in the repository`);
    return 0;
  } catch (error) {
    const reason = error.message.split('\n')[0];
    return fail(reason, `mc backup: push failed (${reason}) — the commit is kept and goes with the next run`);
  } finally {
    lock.release();
  }
}

const stopLine = ({ path, sha, pattern }) => `mc backup: stopped before pushing — ${path} in ${sha.slice(0, 7)} matches ${pattern}; allow it in ${ALLOW_FILE} with a reason, or remove it`;

export { BACKUP_SCOPE };
