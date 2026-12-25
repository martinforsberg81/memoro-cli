/**
 * Whether memoro needs a new iOS binary — answered from data, without building.
 *
 * memoro's iOS app is Capacitor with `server.url` pointing at production, so
 * the binary runs whatever web code production serves. Only the native layer
 * pairs with a commit: the app-local Swift plugins, the sync script, the
 * Capacitor config and the native packages built from `node_modules`. So the
 * question is one diff: between the commit of the last shipped binary
 * (`lastShipped`, ios-builds.js) and the commit production runs
 * (`/api/version`), restricted to what memoro declares native.
 *
 * memoro is read through its declaration alone — `.mc/ios.json` on
 * `origin/main` (memoro project `ios-build-declaration`) — and never through a
 * path, bundle id or team id written here. It is read from `origin/main` and
 * not the working tree, so a stale or dirty checkout cannot change the answer.
 *
 * Every process boundary is a parameter — git, the version fetch — so the
 * whole question runs in a test against a repository the test made.
 *
 * The build (`--device`) is here too: the preflights the asking process runs
 * (`devicePreflight`), and the builder (`buildIos`) that runs in its own
 * process (`ios-build-run.js`) the way the deployer does — holding memoro's
 * lane, in mc's own worktree of the exact commit, every external command
 * through one `step`, the built app read back against the declaration
 * (`readBack`) before `devicectl` installs it. `--testflight` is the same
 * builder with a number from App Store Connect (`listBuilds`): it archives,
 * exports, reads the IPA itself back, and uploads only after a yes.
 */
import { spawn, spawnSync } from 'node:child_process';
import {
  existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, extname, isAbsolute, join, normalize, resolve } from 'node:path';

import { stripAnsi } from '../lib/prompt.js';
import { IOS_BUILD_MODE } from './await-deploy.js';
import { defaultRepos } from './brief-collect.js';
import { holdBuildLane } from './commands/deploy.js';
import { stampedCommit } from './same-commit.js';
import { BUILD_LANE, releaseGateLock } from './gate-lock.js';
import { run as runGit } from './git.js';
import { exportAtRev, reasonLine } from './export-at-rev.js';

// Both live in export-at-rev.js (the release reading needs them without this module's import of the deploy verb).
export { exportAtRev, reasonLine };
import {
  BUILT, FAILED, INSTALLED, lastShipped as lastShippedRow, recordEnd, recordStart, runningIosBuild, SEED, TESTFLIGHT,
  UPLOADED,
} from './ios-builds.js';
import { mcHome } from './paths.js';
import { defaultPackageCache, packageManifests, prefetchArtifacts } from './swiftpm.js';

/** The repository this is about, by its name in `defaultRepos`. */
export const REPO = 'memoro';

export const DECLARATION_PATH = '.mc/ios.json';

/** Every key memoro's plan declares, dotted where nested. */
export const DECLARATION_KEYS = [
  'project', 'scheme', 'bundle_id', 'team_id', 'server_url', 'setup', 'sync', 'export_options',
  'env.build_number', 'env.build_commit', 'info_plist_commit_key', 'list_builds', 'upload',
  'app_local_plugins', 'native_paths', 'native_dependency_prefixes',
];

const LIST_KEYS = new Set(['app_local_plugins', 'native_paths', 'native_dependency_prefixes']);

const short = (sha) => (sha ? String(sha).slice(0, 7) : '');

/**
 * git, returning its output or null. Its own rather than `tryGit` for the
 * buffer: `git show <rev>:package-lock.json` is megabytes, past spawnSync's
 * default, and a lockfile cut off would read as no packages at all.
 */
export function gitRead(cwd, args, { timeoutMs = 60_000 } = {}) {
  const r = runGit(cwd, args, { timeoutMs, maxBuffer: 256 * 1024 * 1024 });
  if (r.error || r.status !== 0) return null;
  return (r.stdout || '').trim();
}

/**
 * memoro's repository, found the way `mc deploy` finds it: the `path` git runs
 * in (repos.js) — the bare repository or the primary checkout; null when there
 * is none. Every read here is a ref or a `git show`, and the build's worktree
 * is made from it.
 */
export function memoroRepo(env = process.env, repos = defaultRepos(env)) {
  return repos.find((repo) => repo.name === REPO)?.path || null;
}

/** memoro's working tree on main, for the one thing that needs a directory of files: a declared script's packages. Null when there is none. */
export function memoroCheckout(env = process.env, repos = defaultRepos(env)) {
  const repo = repos.find((item) => item.name === REPO);
  return repo ? (repo.checkout === undefined ? repo.path : repo.checkout) || null : null;
}

function valueAt(object, dotted) {
  return dotted.split('.').reduce((value, part) => (value && typeof value === 'object' ? value[part] : undefined), object);
}

/** `.mc/ios.json` from `origin/main`: `{ ok, declaration }` or `{ ok: false, reason }`. */
export function readIosDeclaration(repoPath, { git = gitRead } = {}) {
  const text = git(repoPath, ['show', `origin/main:${DECLARATION_PATH}`]);
  if (text === null || text === '') {
    return { ok: false, reason: `memoro has no ${DECLARATION_PATH} on origin/main yet (memoro project ios-build-declaration)` };
  }
  return checkIosDeclaration(text, 'on origin/main');
}

/** A declaration's text, checked: `{ ok, declaration }` or `{ ok: false, reason }` naming `where` it was read. */
export function checkIosDeclaration(text, where) {
  let declaration;
  try { declaration = JSON.parse(text); } catch (error) {
    return { ok: false, reason: `memoro's ${DECLARATION_PATH} ${where} is not JSON (${error.message})` };
  }
  if (declaration?.schema_version !== 1) {
    return { ok: false, reason: `memoro's ${DECLARATION_PATH} ${where} is schema_version ${declaration?.schema_version ?? 'none'}; mc reads 1` };
  }
  for (const key of DECLARATION_KEYS) {
    const value = valueAt(declaration, key);
    const missing = LIST_KEYS.has(key) ? !Array.isArray(value) : (value === undefined || value === null || value === '');
    if (missing) return { ok: false, reason: `memoro's ${DECLARATION_PATH} ${where} has no ${key}` };
  }
  // The Mac is optional; a half-declared one would fail only after the iPhone's build.
  if (declaration.mac && !(declaration.mac.export_options && Array.isArray(declaration.mac.upload))) {
    return { ok: false, reason: `memoro's ${DECLARATION_PATH} ${where} has a mac without export_options and upload` };
  }
  return { ok: true, declaration };
}

/** Whether `path` is one the declaration calls native: an entry ending in `/`
 * is a directory and matches by prefix, any other entry matches exactly. */
export function isNativePath(path, nativePaths = []) {
  return nativePaths.some((entry) => (entry.endsWith('/') ? path.startsWith(entry) : path === entry));
}

/** `{ <name>: <version> }` for every native package in the lockfile at `rev`. */
function nativePackages({ repoPath, rev, prefixes, git }) {
  const text = git(repoPath, ['show', `${rev}:package-lock.json`]);
  let lock = {};
  try { lock = text ? JSON.parse(text) : {}; } catch { lock = {}; }
  const found = {};
  for (const [key, entry] of Object.entries(lock?.packages || {})) {
    if (!key.startsWith('node_modules/')) continue;
    const name = key.slice('node_modules/'.length);
    // A package nested under another's node_modules is that package's, not the app's.
    if (name.includes('/node_modules/')) continue;
    if (prefixes.some((prefix) => name.startsWith(prefix))) found[name] = entry?.version || '';
  }
  return found;
}

/**
 * What native differs between `from` and `to`: `{ paths, packages }`, the
 * paths as git names them and the packages as `<name> <old>→<new>` (`none`
 * for a side that does not have it). A lockfile that changed only for web
 * packages is no native change.
 */
export function nativeChanges({ repoPath, from, to, declaration, git = gitRead }) {
  const diff = git(repoPath, ['diff', '--name-only', from, to]);
  const paths = String(diff || '').split('\n').map((line) => line.trim())
    .filter((path) => path && isNativePath(path, declaration.native_paths));
  const prefixes = declaration.native_dependency_prefixes || [];
  const before = nativePackages({ repoPath, rev: from, prefixes, git });
  const after = nativePackages({ repoPath, rev: to, prefixes, git });
  const packages = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort()
    .filter((name) => before[name] !== after[name])
    .map((name) => `${name} ${before[name] || 'none'}→${after[name] || 'none'}`);
  return { paths, packages };
}

/** `GET <server_url>/api/version`, or null when production does not answer. */
export async function fetchVersionDefault(serverUrl, { fetchImpl = globalThis.fetch } = {}) {
  try {
    const response = await fetchImpl(`${String(serverUrl).replace(/\/+$/u, '')}/api/version`, {
      cache: 'no-store',
      headers: { 'Cache-Control': 'no-store' },
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) return null;
    return await response.json();
  } catch { return null; }
}

/** The directories macOS's own tools are in, in the order a login shell has them. */
export const SYSTEM_TOOL_DIRS = ['/usr/bin', '/bin', '/usr/sbin', '/sbin'];

/**
 * `env` with macOS's own tool directories ahead of the rest of PATH. The IPA
 * export runs `/usr/bin/rsync` (openrsync), which starts its other end as
 * `rsync` from PATH; a Homebrew rsync 3.x there rejects `-E`
 * (`--extended-attributes: unknown option`) and the export ends in
 * "exportArchive Copy failed" (2026-11-23, build 46).
 */
export function systemToolsFirst(env = process.env) {
  const rest = String(env.PATH || '').split(':').filter((dir) => dir && !SYSTEM_TOOL_DIRS.includes(dir));
  return { ...env, PATH: [...SYSTEM_TOOL_DIRS, ...rest].join(':') };
}

/** Said when production's stamp carries `-dirty`: what is read, and why. */
function dirtyWarning(live) {
  return `production says ${short(live)}-dirty — its deploy tree had uncommitted files; read as ${short(live)}, the commit it was built from`;
}

function changeList({ paths, packages }) {
  return [...paths, ...packages].join(', ');
}

/**
 * `mc asc build` with no flag: the answer, printed. Exit 0 in every answered
 * case, 1 when it cannot be answered — no checkout, no declaration,
 * production silent, a commit this checkout does not have.
 */
export async function iosQuestion({
  env = process.env, repos, git = gitRead, fetchVersion = fetchVersionDefault, lastShipped = lastShippedRow,
  stdout = process.stdout, stderr = process.stderr, json = false,
} = {}) {
  const repoPath = memoroRepo(env, repos || defaultRepos(env));
  if (!repoPath) {
    stderr.write(`mc: no checkout of ${REPO} on this machine — mc asc build reads that repository\n`);
    return 1;
  }
  const warnings = [];
  if (git(repoPath, ['fetch', 'origin', '--quiet'], { timeoutMs: 30_000 }) === null) {
    warnings.push('could not fetch origin — this is what the checkout already had');
  }

  const read = readIosDeclaration(repoPath, { git });
  if (!read.ok) {
    stderr.write(`mc: ${read.reason}\n`);
    return 1;
  }
  const { declaration } = read;

  const version = await fetchVersion(declaration.server_url, { env });
  const stamp = stampedCommit(version?.commit_full);
  const live = stamp.sha || null;
  if (!live) {
    stderr.write('mc: production did not answer /api/version — cannot say what the app would meet\n');
    return 1;
  }
  if (stamp.dirty) warnings.push(dirtyWarning(live));
  if (git(repoPath, ['rev-parse', '--verify', '--quiet', `${live}^{commit}`]) === null) {
    stderr.write(`mc: production runs ${short(live)}, a commit ${repoPath} does not have — cannot diff against it\n`);
    return 1;
  }

  const shipped = lastShipped(env);
  const known = shipped && git(repoPath, ['rev-parse', '--verify', '--quiet', `${shipped.sha}^{commit}`]) !== null;
  const changes = known
    ? nativeChanges({ repoPath, from: shipped.sha, to: live, declaration, git })
    : { paths: [...declaration.native_paths], packages: [] };
  const needed = changes.paths.length > 0 || changes.packages.length > 0;

  const main = git(repoPath, ['rev-parse', '--verify', '--quiet', 'origin/main']);
  const ahead = main && main !== live
    ? nativeChanges({ repoPath, from: live, to: main, declaration, git })
    : { paths: [], packages: [] };
  const aheadNative = ahead.paths.length > 0 || ahead.packages.length > 0;

  if (json) {
    stdout.write(`${JSON.stringify({
      last_shipped: shipped ? { build: shipped.build, sha: shipped.sha, at: shipped.ended || shipped.started, known } : null,
      live,
      origin_main: main || null,
      changes,
      new_binary_needed: needed,
      origin_main_native_ahead: ahead,
      warnings,
    }, null, 2)}\n`);
    return 0;
  }

  for (const warning of warnings) stdout.write(`mc: ${warning}\n`);
  if (!shipped) {
    stdout.write('mc: no shipped build is recorded — mc asc build --shipped <build> <sha> records the last one (memoro docs/releases/ios.md names it)\n');
  } else {
    const date = String(shipped.ended || shipped.started || '').slice(0, 10);
    stdout.write(`mc: last shipped: build ${shipped.build} from ${short(shipped.sha)} (${date})\n`);
    if (!known) stdout.write(`mc: ${short(shipped.sha)} is not a commit ${repoPath} has — every native path counts as changed\n`);
  }
  stdout.write(`mc: production runs: ${short(live)}\n`);
  if (needed) {
    if (changes.paths.length) stdout.write(`mc: native paths: ${changes.paths.join(', ')}\n`);
    if (changes.packages.length) stdout.write(`mc: native packages: ${changes.packages.join(', ')}\n`);
    stdout.write('mc: a new binary is needed — mc asc build --device to try it, --testflight to ship it\n');
  } else {
    stdout.write(`mc: no native change since build ${shipped.build} — mc deploy is enough\n`);
  }
  if (aheadNative) {
    stdout.write(`mc: origin/main has native changes production does not run yet (${changeList(ahead)}) — mc deploy first, then build\n`);
  }
  return 0;
}

/**
 * `mc asc build --shipped <build> <sha>`: a binary made before the verb
 * existed, written as a `seed` row so `lastShipped` has something to compare
 * against. The sha is stored whole, as the checkout resolves it.
 */
export function recordShipped({
  build, sha, env = process.env, repos, git = gitRead, stdout = process.stdout, stderr = process.stderr,
}) {
  if (!/^\d+$/u.test(String(build ?? ''))) {
    stderr.write(`mc: --shipped needs a build number of digits, not ${build ?? 'nothing'}\n`);
    return 2;
  }
  const repoPath = memoroRepo(env, repos || defaultRepos(env));
  if (!repoPath) {
    stderr.write(`mc: no checkout of ${REPO} on this machine — the sha cannot be checked\n`);
    return 1;
  }
  const full = sha ? git(repoPath, ['rev-parse', '--verify', '--quiet', `${sha}^{commit}`]) : null;
  if (!full) {
    stderr.write(`mc: ${sha || 'no sha'} is not a commit in ${repoPath} — nothing was recorded\n`);
    return 1;
  }
  const at = new Date().toISOString();
  recordStart({
    started: at, ended: at, sha: full, kind: SEED, build: String(build), outcome: UPLOADED,
    note: 'recorded by mc asc build --shipped',
  }, env);
  stdout.write(`mc: recorded build ${build} from ${short(full)} as the last shipped binary\n`);
  return 0;
}

/* ------------------------------------------------------------ the device build */

const MIN = 60 * 1000;

/** How much of a step's output is kept for the failure note; the whole of it is in the log. */
export const OUTPUT_KEEP = 64 * 1024;

/** How long a build's output may be silent before the build is stopped as stalled. */
export const STALL_MS = 5 * MIN;

/** How long a step that timed out is given between SIGTERM and SIGKILL. */
export const KILL_GRACE_MS = 10 * 1000;

/** Where the builder writes what it does: one build at a time, so one file. */
export function iosBuildLogPath(root) {
  return join(root, 'runner', 'log', 'ios-build.log');
}

/**
 * mc's own worktree of memoro that builds happen in, and the two directories
 * that stay between builds. Fixed paths: xcodebuild keys its SPM checkouts and
 * module caches by them, and a new path each time would be a cold build. Under
 * `mcHome()`, not `~/mc/`, for the reason `deployWorktreePath` gives.
 */
export function buildPaths(env = process.env) {
  const base = join(mcHome(env), 'build');
  return { worktree: join(base, REPO), derived: join(base, 'ios-derived'), spm: join(base, 'ios-spm') };
}

/** The app `xcodebuild build` leaves for a device. */
export function builtApp(derived) {
  return join(derived, 'Build', 'Products', 'Release-iphoneos', 'App.app');
}

/** Turn only a declared Node script into the local keys executor invocation. */
export function keysRunCommand(argv, cwd = process.cwd()) {
  if (!Array.isArray(argv) || argv[0] !== 'node' || !argv[1] || argv[1].startsWith('-') || argv.length < 2) {
    return { error: 'unsupported declared credential-command shape; expected node <script>' };
  }
  const script = resolve(cwd, argv[1]);
  if (!['.js', '.mjs', '.cjs'].includes(extname(script))) {
    return { error: 'unsupported declared credential-command shape; expected a Node script' };
  }
  const cli = fileURLToPath(new URL('../mc-cli.js', import.meta.url));
  return { argv: [process.execPath, cli, 'keys', 'run', script, ...argv.slice(2)] };
}

/** A command, waited for: `{ code, stdout, stderr, error }`. */
export function runSync(argv, { cwd, env = process.env, timeoutMs = 60_000, input } = {}) {
  const r = spawnSync(argv[0], argv.slice(1), {
    cwd, env, input, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024,
  });
  return {
    code: r.error ? 127 : (r.status ?? 1), stdout: r.stdout || '', stderr: r.stderr || '', error: r.error?.message || null,
  };
}

function firstLine(r) {
  const text = String(r?.error || r?.stderr || r?.stdout || '').trim();
  return text.split('\n')[0].trim() || `exit ${r?.code}`;
}

/** `xcrun xcodebuild -version` answers: null, or the line that says it does not. Never `xcode-select --install`. */
export function checkXcode({ run = runSync, env = process.env } = {}) {
  const r = run(['xcrun', 'xcodebuild', '-version'], { env, timeoutMs: 30_000 });
  return r.code === 0 ? null : `Xcode command-line build tools are not usable here: ${firstLine(r)}`;
}

/** An `<identity>:` signing identity in the keychain: null, or the line that says there is none. */
export function checkSigning({ run = runSync, env = process.env, identity = 'Apple Development' } = {}) {
  const r = run(['security', 'find-identity', '-v', '-p', 'codesigning'], { env, timeoutMs: 30_000 });
  if (r.code === 0 && r.stdout.includes(`"${identity}:`)) return null;
  return `no ${identity} signing identity in the login keychain — sign in to Xcode once (Settings → Accounts) on this Mac`;
}

/**
 * The paired iPhones in `devicectl list devices --json-output` (jsonVersion 3,
 * read on this Mac 2026-10-18 and pinned in
 * `tests/fixtures/devicectl-list-devices.json`): `result.devices[]` with
 * `identifier`, `deviceProperties.name`, `hardwareProperties.platform`,
 * `.marketingName`, `.udid` and `connectionProperties.pairingState`.
 */
export function pairedDevices(json) {
  return (json?.result?.devices || [])
    .filter((d) => d?.hardwareProperties?.platform === 'iOS' && d?.connectionProperties?.pairingState === 'paired')
    .map((d) => ({
      id: d.identifier,
      name: d.deviceProperties?.name || d.identifier,
      model: d.hardwareProperties?.marketingName || '',
      udid: d.hardwareProperties?.udid || '',
    }));
}

const NO_PHONE = 'no paired iPhone — connect and unlock it, trust this Mac';

/** The phone to install on: `{ device }`, or `{ lines }` saying why there is none or which to choose. */
export function chooseDevice({ run = runSync, env = process.env, deviceId = null, scratch = tmpdir() } = {}) {
  const dir = mkdtempSync(join(scratch, 'mc-devicectl-'));
  const out = join(dir, 'devices.json');
  try {
    const r = run(['xcrun', 'devicectl', 'list', 'devices', '--json-output', out], { env, timeoutMs: 60_000 });
    let json = null;
    try { json = JSON.parse(readFileSync(out, 'utf8')); } catch { json = null; }
    if (!json) return { lines: [`xcrun devicectl list devices gave no device list: ${firstLine(r)}`] };
    const paired = pairedDevices(json);
    const listed = paired.map((d) => `  --device-id ${d.id}   ${d.name}${d.model ? ` (${d.model})` : ''}`);
    if (deviceId) {
      const device = paired.find((d) => [d.id, d.udid, d.name].includes(deviceId));
      if (device) return { device };
      return { lines: paired.length ? [`no paired iPhone is ${deviceId} — these are:`, ...listed] : [NO_PHONE] };
    }
    if (!paired.length) return { lines: [NO_PHONE] };
    if (paired.length > 1) return { lines: [`${paired.length} paired iPhones — say which:`, ...listed] };
    return { device: paired[0] };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * The commit to build: production's, or a `--sha` production already
 * contains — the binary always pairs with the web it will meet — and in
 * either case one that is on `origin/main`. `{ sha }` or `{ line }`.
 */
export function resolveTarget({ repoPath, live, ref = null, git = gitRead }) {
  const liveFull = git(repoPath, ['rev-parse', '--verify', '--quiet', `${live}^{commit}`]);
  if (!liveFull) return { line: `production runs ${short(live)}, a commit ${repoPath} does not have — cannot build what it runs` };
  let sha = liveFull;
  if (ref) {
    sha = git(repoPath, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
    if (!sha) return { line: `${ref} is not a commit in ${repoPath} — nothing was built` };
    if (git(repoPath, ['merge-base', '--is-ancestor', sha, liveFull]) === null) {
      return { line: `production runs ${short(liveFull)}, which does not contain ${short(sha)} — mc deploy first` };
    }
  }
  if (git(repoPath, ['merge-base', '--is-ancestor', sha, 'origin/main']) === null) {
    return { line: `${short(sha)} is not on memoro's origin/main — mc asc build builds only what main has` };
  }
  return { sha };
}

/**
 * Everything `mc asc build --device` checks in the asking process before it
 * starts anything, in order, each a refusal of one line that names the fix:
 * a build already running (exit 2), Xcode, the signing identity, the phone,
 * then the commit — after a fetch, the declaration from origin/main, and
 * production's `/api/version`. `{ ok: true, repoPath, declaration, device,
 * live, sha, warnings }` or `{ ok: false, code, lines }`.
 *
 * `testflight` asks for an `Apple Distribution` identity instead of
 * `Apple Development`, and for no phone.
 */
export async function devicePreflight({
  env = process.env, repos, git = gitRead, run = runSync, fetchVersion = fetchVersionDefault,
  deviceId = null, ref = null, alive, scratch, testflight = false,
} = {}) {
  const refuse = (lines, code = 1) => ({ ok: false, code, lines: [].concat(lines) });
  const other = runningIosBuild(env, alive ? { alive } : {});
  if (other) return refuse(`an iOS build is running (pid ${other.pid}) — mc asc build --follow`, 2);
  const xcode = checkXcode({ run, env });
  if (xcode) return refuse(xcode);
  const signing = checkSigning({ run, env, identity: testflight ? 'Apple Distribution' : 'Apple Development' });
  if (signing) return refuse(signing);
  const chosen = testflight ? { device: null } : chooseDevice({ run, env, deviceId, ...(scratch ? { scratch } : {}) });
  if (!testflight && !chosen.device) return refuse(chosen.lines);

  const repoPath = memoroRepo(env, repos || defaultRepos(env));
  if (!repoPath) return refuse(`no checkout of ${REPO} on this machine — mc asc build builds from it`);
  const warnings = [];
  if (git(repoPath, ['fetch', 'origin', '--quiet'], { timeoutMs: 30_000 }) === null) {
    warnings.push('could not fetch origin — this is what the checkout already had');
  }
  const read = readIosDeclaration(repoPath, { git });
  if (!read.ok) return refuse(read.reason);
  const { declaration } = read;
  const version = await fetchVersion(declaration.server_url, { env });
  const stamp = stampedCommit(version?.commit_full);
  const live = stamp.sha || null;
  if (!live) return refuse('production did not answer /api/version — cannot say what the app would meet');
  if (stamp.dirty) warnings.push(dirtyWarning(live));
  const target = resolveTarget({ repoPath, live, ref, git });
  if (!target.sha) return refuse(target.line);
  const checkout = memoroCheckout(env, repos || defaultRepos(env));
  return { ok: true, repoPath, checkout, declaration, device: chosen.device, live, sha: target.sha, warnings };
}

/**
 * The build numbers App Store Connect has, asked through the declaration's
 * `list_builds` in memoro's checkout — its script reads the credentials
 * itself from `mc keys run`; mc reads no key. `{ ok: true,
 * versions, next }` with `next` one more than the highest, or `{ ok: false,
 * line }`. Never a file to fall back on: a number from anywhere else is one
 * two binaries could share. A failure says the numbers could not be read,
 * not that App Store Connect did not answer: the script can fail before it
 * asks.
 */
export function listBuilds({
  repoPath, checkout = repoPath, declaration, rev = null, run = runSync, git = gitRead, exportTree = exportAtRev,
  env = process.env,
}) {
  const refuse = (why) => ({ ok: false, line: `App Store Connect's build numbers could not be read (${why}) — no build number can be chosen` });
  const command = atRev([].concat(declaration.list_builds), { repoPath, checkout, rev, git, exportTree });
  if (command.missing) return refuse(command.missing);
  const mediated = keysRunCommand(command.argv, command.cwd);
  try {
    if (mediated.error) return refuse(mediated.error);
    const r = run(mediated.argv, { cwd: command.cwd, env, timeoutMs: 2 * MIN });
    if (r.code !== 0) return refuse(reasonLine(r.error || r.stderr || r.stdout) || `exit ${r.code}`);
    let json;
    try { json = JSON.parse(r.stdout); } catch { return refuse(`${declaration.list_builds.join(' ')} printed no JSON`); }
    if (!Array.isArray(json?.builds)) return refuse(`${declaration.list_builds.join(' ')} printed no builds[]`);
    const versions = json.builds.map((b) => Number.parseInt(String(b?.version ?? ''), 10)).filter(Number.isInteger);
    return { ok: true, versions, next: Math.max(0, ...versions) + 1 };
  } finally {
    if (command.dir) rmSync(command.dir, { recursive: true, force: true });
  }
}

/**
 * A declared `node <script> …`, run as `rev` has the script rather than as
 * memoro's working tree does. The declaration is read from `origin/main`, but
 * the checkout is Martin's and can stand on any branch or behind: on
 * 2026-10-18 it was `camera-test`, 23 commits behind, whose
 * `asc-list-builds.mjs` had no `--json`; on 2026-10-26 it was `main`, 57
 * behind, without the `scripts/lib/dev-vars-path.mjs` that origin/main's
 * script imports. Piping the script alone on stdin, as this once did, ran
 * main's script against the checkout's own helpers.
 *
 * So the script's whole top directory (`scripts/`) is written out as `rev`
 * has it, into a directory of its own, with `node_modules` linked to the
 * checkout's for the packages — `rev`'s script, `rev`'s relative imports,
 * the checkout's install. The cwd stays the script's directory in the
 * checkout, where a script looking for the repository finds it. `dir` is
 * the directory to remove afterwards. Anything that is not
 * `node <relative path>` runs as declared.
 *
 * The tree is read from `repoPath`, where git runs; the packages are
 * `checkout`'s, memoro's working tree on main (repos.js), since a bare
 * repository has none. Without one it refuses in words.
 *
 * `paths` are further top-level directories written out beside it, as `rev`
 * has them: the `script_paths` the declaration names (`marketing/`), which
 * memoro's App Store Connect scripts read relative to their own tree.
 */
export function atRev(argv, {
  repoPath, checkout = repoPath, rev = null, git = gitRead, exportTree = exportAtRev, paths = [],
}) {
  if (!checkout) return { missing: 'no memoro checkout to run it in — ~/mc/self/memoro is missing' };
  if (!rev || argv[0] !== 'node' || !argv[1] || argv[1].startsWith('-') || isAbsolute(argv[1])) {
    return { argv, cwd: checkout };
  }
  const script = normalize(argv[1]);
  if (script.startsWith('..')) return { argv, cwd: checkout };
  if (git(repoPath, ['cat-file', '-e', `${rev}:${script}`]) === null) return { missing: `${script} is not on ${rev}` };
  // The real path: on macOS tmpdir() is /var/folders/…, a symlink to
  // /private/var/folders/…, and Node resolves a module's import.meta.url
  // through it. memoro's scripts run main() only when import.meta.url equals
  // pathToFileURL(argv[1]), so an unresolved path made every one of them
  // exit 0 having printed nothing (mc asc status, 2026-11-03).
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'mc-ios-script-')));
  const tops = [...new Set([script.split('/')[0], ...paths.map((path) => normalize(path).split('/')[0])])]
    .filter((top) => top && !top.startsWith('..') && !isAbsolute(top));
  const why = tops.reduce((first, top) => first || exportTree(repoPath, rev, top, dir), null);
  if (why) {
    rmSync(dir, { recursive: true, force: true });
    return { missing: why };
  }
  const modules = join(checkout, 'node_modules');
  if (existsSync(modules)) symlinkSync(modules, join(dir, 'node_modules'), 'dir');
  return { argv: ['node', join(dir, script), ...argv.slice(2)], cwd: join(checkout, dirname(script)), dir };
}

/** `plutil -convert json` of a plist, parsed; throws when it will not convert. */
export function plutilJson(path) {
  const r = runSync(['plutil', '-convert', 'json', '-o', '-', path], { timeoutMs: 30_000 });
  if (r.code !== 0) throw new Error(firstLine(r));
  return JSON.parse(r.stdout);
}

/** `codesign --verify --deep --strict`: `{ ok, detail }`. */
export function codesignVerify(appDir) {
  const r = runSync(['codesign', '--verify', '--deep', '--strict', appDir], { timeoutMs: 5 * MIN });
  return { ok: r.code === 0, detail: r.code === 0 ? '' : firstLine(r) };
}

/**
 * The built app, read back against the declaration before anything installs
 * it: its own Info.plist says the declared bundle id, the commit it was told
 * and — when one was set — the build number; its `capacitor.config.json`
 * loads the declared production URL and registers every app-local plugin;
 * its signature verifies. `{ ok, problems, name, version, build }`, each
 * problem naming the field and both values.
 */
export function readBack({
  appDir, declaration, sha, build = null, info: infoPath = 'Info.plist', resources = '.',
  readFile = (path) => readFileSync(path, 'utf8'), plutil = plutilJson, codesign = codesignVerify,
}) {
  const problems = [];
  const differs = (name, actual, expected, show = (value) => value) => {
    if (actual === expected) return;
    const said = actual === undefined || actual === null || actual === '' ? 'missing' : show(actual);
    problems.push(`${name} is ${said}, expected ${show(expected)}`);
  };
  let info = null;
  try { info = plutil(join(appDir, infoPath)); } catch (error) {
    problems.push(`Info.plist could not be read (${error?.message || error})`);
  }
  if (info) {
    differs('CFBundleIdentifier', info.CFBundleIdentifier, declaration.bundle_id);
    differs(declaration.info_plist_commit_key, info[declaration.info_plist_commit_key], sha, short);
    if (build !== null && build !== undefined) differs('CFBundleVersion', String(info.CFBundleVersion ?? ''), String(build));
  }
  let config = null;
  try { config = JSON.parse(readFile(join(appDir, resources, 'capacitor.config.json'))); } catch (error) {
    problems.push(`capacitor.config.json could not be read (${error?.message || error})`);
  }
  if (config) {
    differs('server.url', config.server?.url, declaration.server_url);
    const classes = Array.isArray(config.packageClassList) ? config.packageClassList : [];
    for (const plugin of declaration.app_local_plugins) {
      if (!classes.includes(plugin)) problems.push(`packageClassList has no ${plugin}`);
    }
  }
  const signed = codesign(appDir);
  if (!signed.ok) problems.push(`codesign --verify --deep --strict failed: ${signed.detail}`);
  return {
    ok: problems.length === 0,
    problems,
    name: info?.CFBundleDisplayName || info?.CFBundleName || REPO,
    version: String(info?.CFBundleShortVersionString ?? ''),
    build: String(info?.CFBundleVersion ?? ''),
  };
}

/**
 * The one way the builder runs a command: `▸ <label>` (unless `quiet`), the
 * output streamed to the log, the last `OUTPUT_KEEP` of it kept. Past
 * `timeoutMs` the command gets SIGTERM, and SIGKILL `KILL_GRACE_MS` later.
 * Resolves `{ ok, code, signal, timedOut, stalled, error, output }`; never
 * rejects. `step.stop(signal)` passes a signal the builder received on to the
 * command running now (to its whole group when it has one; SIGKILL `graceMs`
 * later, as the stalls and timeouts get), and every step after it fails without starting.
 *
 * `silenceMs` is the stall stop: a command whose output has been silent that
 * long is stopped the same way, and `stalled` says where it stood
 * (`stallPoint`) — an `xcodebuild` that hangs at "Resolve Package Graph"
 * fails in minutes, named, instead of looking like a slow build until
 * something kills it. `group` starts the command in its own process group,
 * and both stops then go to the whole tree (`killTree`): `xcodebuild`'s
 * SwiftPM and compiler children would outlive a signal to it alone.
 */
export function makeStep({
  stdout = process.stdout, spawnProcess = spawn, graceMs = KILL_GRACE_MS, killTree = killProcessTree,
} = {}) {
  let currentStop = null; // the stop of the command running now: it knows whether that command has a group
  let halted = null;
  const step = (label, argv, {
    cwd, env = process.env, timeoutMs = 10 * MIN, quiet = false, silenceMs = 0, group = false,
  } = {}) => new Promise((resolve) => {
    if (halted) {
      resolve({ ok: false, code: 1, signal: halted, timedOut: false, error: `stopped by ${halted}`, output: '' });
      return;
    }
    if (!quiet) stdout.write(`▸ ${label}\n`);
    let output = '';
    let timedOut = false;
    let stalled = null;
    let killer = null;
    let timer = null;
    let silence = null;
    let settled = false;
    const settle = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(killer);
      clearTimeout(silence);
      currentStop = null;
      resolve({ ok: false, signal: null, error: null, ...result, timedOut, stalled, output });
    };
    let child;
    try {
      child = spawnProcess(argv[0], argv.slice(1), { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], ...(group ? { detached: true } : {}) });
    } catch (error) {
      settle({ code: 127, error: error?.message || String(error) });
      return;
    }
    const kill = (signal) => { if (group) killTree(child, signal); else { try { child.kill(signal); } catch { /* gone */ } } };
    // The stall, the timeout and the builder's own stop all come here: the signal to the group (or the command), SIGKILL after the grace.
    const stop = (signal = 'SIGTERM') => {
      kill(signal);
      clearTimeout(killer);
      killer = setTimeout(() => kill('SIGKILL'), graceMs);
    };
    currentStop = stop;
    const watch = () => {
      if (!silenceMs || stalled || timedOut) return;
      clearTimeout(silence);
      silence = setTimeout(() => {
        stalled = stallPoint(output);
        stop();
      }, silenceMs);
    };
    const keep = (chunk) => {
      if (!quiet) stdout.write(chunk);
      output = (output + chunk).slice(-OUTPUT_KEEP);
      watch();
    };
    for (const stream of [child.stdout, child.stderr]) {
      stream?.setEncoding('utf8');
      stream?.on('data', keep);
    }
    timer = setTimeout(() => {
      timedOut = true;
      clearTimeout(silence);
      stop();
    }, timeoutMs);
    watch();
    child.on('error', (error) => settle({ code: 127, error: error?.message || String(error) }));
    child.on('close', (code, signal) => settle({ ok: code === 0 && !timedOut && !stalled, code: code ?? 1, signal: signal || null }));
  });
  step.stop = (signal = 'SIGTERM') => {
    halted = signal;
    currentStop?.(signal);
  };
  return step;
}

/** A signal to a command started in its own process group, and so to every process under it; to the command alone when there is no group. */
export function killProcessTree(child, signal) {
  try { process.kill(-child.pid, signal); } catch {
    try { child.kill(signal); } catch { /* gone */ }
  }
}

/**
 * The headings `xcodebuild` prints for the stages before it compiles, which
 * are where a network wait sits.
 */
const XCODE_STAGES = /^(Resolve Package Graph|Resolved source packages|Prepare packages|Computing target dependency graph|ComputeTargetDependencyGraph|Create build description|Building targets in dependency order|Command line invocation)\b/u;

/**
 * Where silent output stood: `{ stage, line }` — the stage the last heading
 * or build task named (`Resolve Package Graph`, `CompileSwift`, …; `xcodebuild`
 * when none did) and the last line printed.
 */
export function stallPoint(output) {
  const lines = stripAnsi(String(output || '')).split('\n').map((line) => line.trimEnd()).filter((line) => line.trim());
  let stage = '';
  for (const line of lines.toReversed()) {
    const heading = XCODE_STAGES.exec(line);
    if (heading) { stage = heading[1]; break; }
    const task = /^([A-Z][a-z]+(?:[A-Z][a-z0-9]*)+)\s/u.exec(line);
    if (task) { stage = task[1]; break; }
  }
  const last = (lines.at(-1) || '').trim();
  return { stage: stage || 'xcodebuild', line: last.length > 300 ? `${last.slice(0, 297)}…` : last };
}

/** The line of a step's output that says most about why it failed. */
function tellingLine(output) {
  const lines = stripAnsi(String(output || '')).split('\n').map((line) => line.trim()).filter(Boolean);
  const line = lines.findLast((l) => /\berror\b/iu.test(l)) || lines.at(-1) || '';
  return line.length > 300 ? `${line.slice(0, 297)}…` : line;
}

/** The fix a person makes for an xcodebuild that failed on signing, or null. */
export function xcodeHint(output) {
  const text = String(output || '');
  if (/errSecInternalComponent|User interaction is not allowed/u.test(text)) {
    return 'the login keychain is locked — security unlock-keychain ~/Library/Keychains/login.keychain-db in your own terminal, then build again';
  }
  if (/No Account|requires a development team/u.test(text)) {
    return 'Xcode has no account for the team — sign in to Xcode once (Settings → Accounts) on this Mac';
  }
  return null;
}

/** The one line a failed step's row and terminal get. */
export function stepNote(label, r, timeoutMs) {
  if (r.stalled) return `${label} stalled at ${r.stalled.stage}: ${r.stalled.line || '(no output)'} — silent for ${Math.round(STALL_MS / MIN)} min, stopped`;
  let why = `exited ${r.code}`;
  if (r.timedOut) why = `timed out after ${Math.round(timeoutMs / MIN)} min`;
  else if (r.error) why = `could not start (${r.error})`;
  else if (r.signal) why = `killed by ${r.signal}`;
  const line = tellingLine(r.output);
  return `${label} ${why}${line ? ` — ${line}` : ''}`;
}

/* ------------------------------------------------------------ the TestFlight build */

/** How many archive directories are kept under `<mcHome>/build/archives/`. */
export const ARCHIVES_KEPT = 5;

/** Where a TestFlight build of number `build` archives and exports, for the iPhone and for the Mac. */
export function archivePaths(build, env = process.env) {
  const root = join(mcHome(env), 'build', 'archives');
  const dir = join(root, String(build));
  return {
    root, dir, archive: join(dir, 'App.xcarchive'), exportDir: join(dir, 'export'),
    mac: { archive: join(dir, 'App-mac.xcarchive'), exportDir: join(dir, 'export-mac') },
  };
}

/**
 * The two binaries one TestFlight build makes: the iPhone and iPad app, and
 * the Mac app when the declaration has a `mac` (its `export_options` and
 * `upload`). `suffix` tells the Mac's steps apart in the log and the register.
 * A Mac app keeps its Info.plist and resources one level down.
 */
const IPHONE = {
  suffix: '', destination: 'generic/platform=iOS', kind: 'IPA', ext: '.ipa', info: 'Info.plist', resources: '.',
  unpack: (file, dir) => ['unzip', ['unzip', '-q', '-o', file, 'Payload/App.app/*', '-d', dir]],
};
const MAC = {
  suffix: ' (Mac)', destination: 'generic/platform=macOS,variant=Mac Catalyst', kind: 'Mac package', ext: '.pkg',
  info: 'Contents/Info.plist', resources: 'Contents/Resources',
  // pkgutil makes the directory itself and refuses one that exists.
  unpack: (file, dir) => ['pkgutil', ['pkgutil', '--expand-full', file, join(dir, 'pkg')]],
};

/** The one `.app` an unpacked IPA or Mac package holds directly in a `Payload`, or null. */
export function unpackedApp(dir) {
  let found = [];
  try {
    found = readdirSync(dir, { recursive: true }).map(String)
      .filter((path) => /(?:^|\/)Payload\/[^/]+\.app$/u.test(path));
  } catch { found = []; }
  return found.length === 1 ? join(dir, found[0]) : null;
}

/** The app inside an archive. */
export function archivedApp(archive) {
  return join(archive, 'Products', 'Applications', 'App.app');
}

/**
 * Keep the `keep` newest directories under `root` (by modification time) and
 * remove the rest; `current` is always one of those kept. The names removed.
 */
export function pruneArchives(root, { current, keep = ARCHIVES_KEPT } = {}) {
  let entries = [];
  try { entries = readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => join(root, e.name)); } catch { return []; }
  const others = entries.filter((path) => path !== current)
    .map((path) => ({ path, at: statSync(path).mtimeMs }))
    .sort((a, b) => b.at - a.at)
    .map((e) => e.path);
  const doomed = others.slice(current && entries.includes(current) ? keep - 1 : keep);
  for (const path of doomed) rmSync(path, { recursive: true, force: true });
  return doomed;
}

/** `codesign -dvv` of an app: its stderr, where the `Authority=` lines are. */
export function codesignDisplay(appDir) {
  const r = runSync(['codesign', '-dvv', appDir], { timeoutMs: 2 * MIN });
  return `${r.stderr}${r.stdout}`;
}

/** The delivery id an upload printed (`Delivery UUID: <uuid>` or alike), or ''. */
export function deliveryId(output) {
  const m = /delivery[\s_-]*(?:uuid|id)\W*([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/iu.exec(stripAnsi(String(output || '')));
  return m ? m[1] : '';
}

/** The command a person runs, once App Store Connect has processed the build. */
export function attachCommand(version, build) {
  return `npm run asc:attach-build -- ${version} ${build} --wait`;
}

/**
 * The builder, in its own process (`ios-build-run.js`): memoro's lane held,
 * mc's worktree put on exactly `job.sha` with nothing generated surviving,
 * a real `npm ci`, the declaration's setup and sync with the commit in the
 * environment and no build number, `xcodebuild`, the read-back, and the
 * install. The row `recordStart` wrote is completed however it ends —
 * `installed`, or `failed` with where it stopped — and a throw does the same
 * and goes on up, as `ship` does.
 *
 * A TestFlight job (`kind: testflight`, `build: <n>`, `upload`) goes the
 * same way to the sync, which is told the number too, and then archives,
 * reads the archived app back, exports, and reads the IPA itself back
 * (`shipTestflight`).
 */
export async function buildIos(job, deps = {}) {
  const stdout = deps.stdout || process.stdout;
  const stderr = deps.stderr || process.stderr;
  const env = deps.env || process.env;
  const step = deps.step || makeStep({ stdout });
  const exists = deps.exists || existsSync;
  const { key, sha, repoPath, declaration, device } = job;
  const testflight = job.kind === TESTFLIGHT;
  const { worktree, derived, spm } = buildPaths(env);
  const app = builtApp(derived);
  let at = 'memoro lane';
  let holding = false;

  const fail = (stoppedAt, note) => {
    recordEnd(key, { outcome: FAILED, stopped_at: stoppedAt, note }, env);
    stderr.write(`mc: the build stopped at ${stoppedAt} — ${note}\n`);
    stderr.write(`mc: nothing was ${testflight ? 'uploaded' : 'installed'}\n`);
    return 1;
  };
  const run = (label, argv, options = {}) => {
    at = options.stoppedAt || label;
    const command = label === 'upload' ? keysRunCommand(argv, options.cwd || worktree) : { argv };
    if (command.error) return Promise.resolve({ ok: false, code: 1, signal: null, timedOut: false, error: command.error, output: '' });
    return step(label, command.argv, { cwd: worktree, env, ...options });
  };
  const failed = (label, r, timeoutMs, stoppedAt = label) => fail(stoppedAt, stepNote(label, r, timeoutMs));
  const xcodeFailed = (label, r, timeoutMs, stoppedAt = label) => {
    const hint = xcodeHint(r.output);
    return hint ? fail(stoppedAt, `${label} failed — ${hint}`) : failed(label, r, timeoutMs, stoppedAt);
  };
  const readBackHere = (appDir, build, { info, resources } = IPHONE) => (deps.readBack || readBack)({
    appDir, declaration, sha, build, info, resources, readFile: deps.readFile, plutil: deps.plutil, codesign: deps.codesign,
  });
  const refusedApp = (stoppedAt, what, read) => {
    for (const problem of read.problems) stderr.write(`mc:   ${problem}\n`);
    return fail(stoppedAt, `${what} is not what was declared: ${read.problems.join('; ')}`);
  };

  /** (f)–(i) for one binary: `{ file, shipped }`, or `{ code }` when it stopped. */
  const packageFor = async (platform, { archive, exportDir, exportOptions }, number) => {
    const { suffix, kind } = platform;
    const stop = (code) => ({ code });

    // (f) The archive, with the same two fixed directories as a device build.
    const archived = await run(`xcodebuild archive${suffix}`, [
      'xcodebuild', '-project', declaration.project, '-scheme', declaration.scheme, '-configuration', 'Release',
      '-destination', platform.destination, '-derivedDataPath', derived, '-clonedSourcePackagesDirPath', spm,
      '-archivePath', archive, '-allowProvisioningUpdates', 'archive',
    ], { timeoutMs: 60 * MIN, stoppedAt: `archive${suffix}` });
    if (!archived.ok) return stop(xcodeFailed(`xcodebuild archive${suffix}`, archived, 60 * MIN, `archive${suffix}`));

    // (g) The archived app read back, number and all.
    at = `read-back${suffix}`;
    stdout.write(`▸ read-back${suffix}\n`);
    const archivedDir = archivedApp(archive);
    const read = readBackHere(archivedDir, number, platform);
    if (!read.ok) return stop(refusedApp(`read-back${suffix}`, `the archived app${suffix}`, read));
    stdout.write(`mc: ${archivedDir} says ${declaration.bundle_id}, ${read.version} (${read.build}) from ${short(sha)}, ${declaration.server_url}; signed\n`);

    // (h) The export, with memoro's tracked options: the one that leaves the number alone.
    const exported = await run(`xcodebuild -exportArchive${suffix}`, [
      'xcodebuild', '-exportArchive', '-archivePath', archive,
      '-exportOptionsPlist', join(worktree, exportOptions), '-exportPath', exportDir,
      '-allowProvisioningUpdates',
    ], { timeoutMs: 30 * MIN, stoppedAt: `export${suffix}`, env: systemToolsFirst(env) });
    if (!exported.ok) return stop(xcodeFailed(`xcodebuild -exportArchive${suffix}`, exported, 30 * MIN, `export${suffix}`));

    // (i) The IPA or package itself, unpacked and read back again: an export that
    // renumbered the app, or signed it with anything but Distribution, stops here.
    const stoppedAt = `export-read-back${suffix}`;
    at = stoppedAt;
    let files = [];
    try { files = (deps.readdir || readdirSync)(exportDir).filter((name) => name.endsWith(platform.ext)); } catch { files = []; }
    if (files.length !== 1) return stop(fail(stoppedAt, `${exportDir} holds ${files.length} ${platform.ext} files, not one`));
    const file = join(exportDir, files[0]);
    const unpacked = mkdtempSync(join(deps.scratch || tmpdir(), 'mc-ipa-'));
    let shipped;
    try {
      const [label, argv] = platform.unpack(file, unpacked);
      const opened = await run(label, argv, { timeoutMs: 10 * MIN, stoppedAt });
      if (!opened.ok) return stop(failed(label, opened, 10 * MIN, stoppedAt));
      at = stoppedAt;
      stdout.write(`▸ ${kind} read-back\n`);
      const app = platform === IPHONE ? join(unpacked, 'Payload', 'App.app') : (deps.unpackedApp || unpackedApp)(unpacked);
      if (!app) return stop(fail(stoppedAt, `${file} does not hold one app`));
      shipped = readBackHere(app, number, platform);
      if (!shipped.ok) return stop(refusedApp(stoppedAt, `the app in ${file}`, shipped));
      const display = (deps.codesignDisplay || codesignDisplay)(app);
      if (!/^Authority=Apple Distribution:/mu.test(display)) {
        const authority = /^Authority=(.*)$/mu.exec(display)?.[1];
        return stop(fail(stoppedAt, `${file} is not signed by Apple Distribution (codesign -dvv says ${authority ? `Authority=${authority}` : 'no Authority'})`));
      }
    } finally {
      rmSync(unpacked, { recursive: true, force: true });
    }
    stdout.write(`mc: ${file} says ${declaration.bundle_id}, ${shipped.version} (${number}) from ${short(sha)}; signed by Apple Distribution\n`);
    return { file, shipped };
  };

  /** (f)–(k): each binary archived, exported and read back; then stop, or upload. */
  const shipTestflight = async () => {
    const number = Number(job.build);
    const paths = archivePaths(number, env);
    // A directory left by an earlier try at this number would leave a second IPA beside the new one.
    rmSync(paths.dir, { recursive: true, force: true });

    const iphone = await packageFor(IPHONE, { ...paths, exportOptions: declaration.export_options }, number);
    if (!iphone.file) return iphone.code;
    // Both are made and verified before either leaves the machine.
    const mac = declaration.mac
      ? await packageFor(MAC, { ...paths.mac, exportOptions: declaration.mac.export_options }, number)
      : null;
    if (mac && !mac.file) return mac.code;
    const { file: ipa, shipped } = iphone;

    const prune = () => {
      try {
        const removed = (deps.pruneArchives || pruneArchives)(paths.root, { current: paths.dir });
        if (removed.length) stdout.write(`mc: removed ${removed.length} old archive${removed.length === 1 ? '' : 's'}, keeping the newest ${ARCHIVES_KEPT}\n`);
      } catch (error) {
        stderr.write(`mc: old archives were not pruned: ${error?.message || error}\n`);
      }
    };
    const done = { version: shipped.version, build: String(number), artifact: ipa, stopped_at: '', note: '' };

    // (j) Nothing leaves the machine.
    if (!job.upload) {
      recordEnd(key, { outcome: BUILT, ...done }, env);
      prune();
      for (const { file } of [iphone, mac].filter(Boolean)) {
        stdout.write(`mc: built ${file} — ${shipped.name} ${shipped.version} (${number}) from ${short(sha)}; not uploaded\n`);
      }
      return 0;
    }

    // (k) The number asked again: one uploaded meanwhile is not this binary's
    // to take, and a stamped binary is not renumbered.
    at = 'number-taken';
    const checkout = job.checkout === undefined ? repoPath : job.checkout;
    const again = (deps.listBuilds || listBuilds)({
      repoPath, checkout, declaration, rev: 'origin/main', run: deps.run || runSync, git: deps.git || gitRead,
      exportTree: deps.exportTree || exportAtRev, env,
    });
    if (!again.ok) return fail('number-taken', again.line);
    if (again.versions.includes(number)) {
      return fail('number-taken', `build ${number} is in App Store Connect by now — this binary carries ${number} and is not renumbered; build again`);
    }
    const uploaded = await run('upload', [...[].concat(declaration.upload), ipa], { env, timeoutMs: 30 * MIN });
    if (!uploaded.ok) return failed('upload', uploaded, 30 * MIN);
    // The iPhone's binary is with Apple whatever becomes of the Mac's, so the
    // row says uploaded either way and names a Mac app that did not follow.
    const row = { outcome: UPLOADED, ...done, delivery: deliveryId(uploaded.output) };
    recordEnd(key, row, env);
    prune();
    stdout.write(`mc: uploaded ${shipped.name} ${shipped.version} (${number}) from ${short(sha)}\n`);
    if (mac) {
      const sent = await run('upload', [...declaration.mac.upload, mac.file], { env, timeoutMs: 30 * MIN });
      if (!sent.ok) {
        const note = `the Mac app was not uploaded: ${stepNote('upload', sent, 30 * MIN)}`;
        recordEnd(key, { ...row, note }, env);
        stderr.write(`mc: ${note}\nmc: it is built and verified at ${mac.file}; the iPhone app is uploaded\n`);
        return 1;
      }
      stdout.write(`mc: uploaded ${shipped.name} for the Mac ${mac.shipped.version} (${number}) from ${short(sha)}\n`);
    }
    stdout.write(`next, by hand when it has processed: ${attachCommand(shipped.version, number)} (in memoro)\n`);
    return 0;
  };

  try {
    holding = await (deps.holdBuildLane || holdBuildLane)(job, { ...deps, stdout, env, mode: IOS_BUILD_MODE });

    // (b) The worktree, on exactly the commit, with nothing generated left:
    // `clean -ffdx` takes `ios/` and `node_modules` with it.
    const git = (label, args, quiet = false) => run(label, ['git', ...args], { cwd: repoPath, quiet, stoppedAt: 'worktree', timeoutMs: 10 * MIN });
    // A directory there that is not a worktree of this checkout (its link
    // broken because the checkout moved or was cloned again, or never one) is
    // taken away and added afresh; `checkout` in it would only fail.
    const commonDir = async (label, dir) => {
      const r = await git(label, ['-C', dir, 'rev-parse', '--path-format=absolute', '--git-common-dir'], true);
      return r.ok ? r.output.trim() : '';
    };
    let present = exists(worktree);
    if (present) {
      const own = await commonDir('git worktree check', worktree);
      const repo = await commonDir('git repository check', repoPath);
      if (!own || !repo || own !== repo) {
        (deps.remove || ((dir) => rmSync(dir, { recursive: true, force: true })))(worktree);
        stdout.write(`mc: ${worktree} was not a worktree of ${repoPath} — added afresh\n`);
        present = false;
      }
    }
    const moves = present
      ? [['git checkout', ['-C', worktree, 'checkout', '--detach', '--force', sha]], ['git clean', ['-C', worktree, 'clean', '-ffdx']]]
      : [['git worktree prune', ['-C', repoPath, 'worktree', 'prune']], ['git worktree add', ['-C', repoPath, 'worktree', 'add', '--detach', worktree, sha]]];
    for (const [label, args] of moves) {
      const r = await git(label, args);
      if (!r.ok) return failed(label, r, 10 * MIN, 'worktree');
    }
    const head = await git('git rev-parse', ['-C', worktree, 'rev-parse', 'HEAD'], true);
    const status = await git('git status', ['-C', worktree, 'status', '--porcelain'], true);
    if (!head.ok || head.output.trim() !== sha || !status.ok || status.output.trim()) {
      const said = !head.ok || head.output.trim() !== sha ? `HEAD is ${short(head.output.trim()) || 'unknown'}` : 'it has uncommitted files';
      return fail('worktree', `${worktree} is not a clean ${short(sha)}: ${said}`);
    }
    stdout.write(`mc: ${worktree} at ${short(sha)}, clean\n`);

    // (c) A real install, never memoro's shared-cache link: a native patch
    // edits a package in node_modules in place.
    const install = await run('npm ci', ['npm', 'ci'], { timeoutMs: 30 * MIN });
    if (!install.ok) return failed('npm ci', install, 30 * MIN);

    // (d) The declaration's setup, each command as memoro wrote it.
    for (const command of [].concat(declaration.setup)) {
      const r = await run(command, ['sh', '-c', command], { timeoutMs: 10 * MIN });
      if (!r.ok) return failed(command, r, 10 * MIN);
    }

    // (e) The sync, told the commit. A device build sets no number, so the
    // declaration's default stands; one in this environment is not passed on.
    // A TestFlight build is told the number App Store Connect gave it.
    const syncEnv = { ...env, [declaration.env.build_commit]: sha };
    if (testflight) syncEnv[declaration.env.build_number] = String(job.build);
    else delete syncEnv[declaration.env.build_number];
    const sync = await run(declaration.sync, ['sh', '-c', declaration.sync], { env: syncEnv, timeoutMs: 20 * MIN });
    if (!sync.ok) return failed(declaration.sync, sync, 20 * MIN);

    // (e′) Capacitor's binary artifacts, fetched by curl and verified into
    // the SwiftPM cache the build already reads (swiftpm.js) — never left to
    // xcodebuild's own download, which stalled.
    at = 'prefetch';
    const fetched = await prefetchArtifacts({
      manifests: packageManifests({ worktree, project: declaration.project, spm }),
      cachePath: defaultPackageCache(env), step: (label, argv, options) => run(label, argv, { ...options, stoppedAt: 'prefetch' }),
      cwd: worktree, env, stdout,
    });
    if (!fetched.ok) return fail('prefetch', fetched.line);

    if (testflight) return await shipTestflight();

    // (f) The build, with the two fixed directories that keep it warm.
    const xcode = await run('xcodebuild', [
      'xcodebuild', '-project', declaration.project, '-scheme', declaration.scheme, '-configuration', 'Release',
      '-destination', 'generic/platform=iOS', '-derivedDataPath', derived, '-clonedSourcePackagesDirPath', spm,
      '-allowProvisioningUpdates', 'build',
    ], { timeoutMs: 60 * MIN });
    if (!xcode.ok) return xcodeFailed('xcodebuild', xcode, 60 * MIN);

    // (g) The app read back before anything installs it.
    at = 'read-back';
    stdout.write('▸ read-back\n');
    const read = readBackHere(app, null);
    if (!read.ok) return refusedApp('read-back', 'the built app', read);
    stdout.write(`mc: ${app} says ${declaration.bundle_id}, ${read.version} (${read.build}) from ${short(sha)}, ${declaration.server_url}; signed\n`);

    // (h) The install.
    const installed = await run('install', ['xcrun', 'devicectl', 'device', 'install', 'app', '--device', device.id, app], { timeoutMs: 10 * MIN });
    if (!installed.ok) {
      const locked = /\blocked\b/iu.test(installed.output) ? ' — unlock the iPhone and build again' : '';
      return fail('install', `${stepNote('install', installed, 10 * MIN)}${locked}`);
    }
    recordEnd(key, {
      outcome: INSTALLED, version: read.version, build: read.build, artifact: app, stopped_at: '', note: '',
    }, env);
    stdout.write(`mc: installed ${read.name} ${read.version} (${read.build}) from ${short(sha)} on ${device.name}\n`);
    return 0;
  } catch (error) {
    recordEnd(key, { outcome: FAILED, stopped_at: at, note: `mc: ${error?.message || error}` }, env);
    throw error;
  } finally {
    if (holding) (deps.releaseGateLock || releaseGateLock)({ root: job.lockRoot || mcHome(env), lane: BUILD_LANE });
  }
}
