/**
 * Who stands where — by prefix, not by exact path.
 *
 * Three mechanisms rest on `lsof -d cwd`: occupation (opening a project from the
 * page refuses a workplace somebody sits in), addressing (a pane is found by where it
 * stands), and the board (which tools and suites run in which area). All
 * three asked lsof for exact directories, and lsof answers exactly: a process
 * whose cwd is `<area>/memoro-cli/src` is not standing in `<area>/memoro-cli`.
 * Measured 2026-08-23 (KP-08 point 7): a tool started one directory down
 * vanished from all three at once, and none of them could say why. mc
 * starts tools at the root, so it bit only hand-started sessions — which is
 * exactly the kind nobody is watching.
 *
 * So lsof is asked once for every cwd this user's processes hold, and the
 * match is done here: a process stands in the longest known path that is its
 * cwd or an ancestor of it. Scoped to the user because that is 77 ms against
 * 320 ms for the whole machine and 28 ms for the old exact ask — and because
 * a process somebody else owns is not one mc could address anyway.
 *
 * The directory reported is the *known* path that matched, so every caller's
 * map keyed on its own paths keeps working; the actual cwd rides along.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { userInfo } from 'node:os';

/**
 * Every process of this user with its cwd, as lsof reports them. One call.
 * `-F pn`: a pid line, then the name line for its cwd. The returned array
 * carries a non-enumerable `complete` flag: partial results are useful for
 * display, but cannot prove absence for destructive cleanup.
 */
export function cwdsOfUser({ run = execFileSync, uid = userInfo().uid } = {}) {
  let output = '';
  let complete = true;
  try {
    output = run('lsof', ['-a', '-d', 'cwd', '-u', String(uid), '-F', 'pn'], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 8 * 1024 * 1024,
    });
  } catch (error) {
    // lsof exits 1 when some process could not be read; the rest is still here.
    complete = false;
    output = error?.stdout?.toString?.() || '';
  }
  const found = [];
  let pid = null;
  for (const line of output.split('\n')) {
    if (line.startsWith('p')) { pid = Number(line.slice(1).trim()); continue; }
    if (line.startsWith('n') && pid) found.push({ pid, cwd: line.slice(1).trim() });
  }
  Object.defineProperty(found, 'complete', { value: complete });
  return found;
}

/**
 * The known path a cwd stands in: itself, or its nearest listed ancestor.
 * `null` when none. Pure, so the rule is testable without lsof.
 */
export function standsIn(cwd, paths) {
  let best = null;
  for (const path of paths) {
    if (cwd === path || cwd.startsWith(path.endsWith('/') ? path : `${path}/`)) {
      if (best === null || path.length > best.length) best = path;
    }
  }
  return best;
}

/**
 * Processes standing in any of these paths: `{ pid, directory, cwd }`, where
 * `directory` is the matched known path. The replacement for
 * `lsof -a -d cwd -- <paths>` everywhere mc asked it.
 */
export function processesStandingIn(paths, { cwds = null, run, uid } = {}) {
  if (paths.length === 0) return [];
  const all = cwds || cwdsOfUser({ ...(run ? { run } : {}), ...(uid ? { uid } : {}) });
  const found = [];
  for (const { pid, cwd } of all) {
    const directory = standsIn(cwd, paths);
    if (directory) found.push({ pid, directory, cwd });
  }
  return found;
}

/** PIDs with a file open under this directory, or null if the scan cannot establish that. */
export function openFilesIn(path, { run = spawnSync } = {}) {
  let r;
  try {
    // -t implies -w, hiding warnings that distinguish a partial scan from no matches.
    r = run('lsof', ['-nP', '+w', '-Fp', '+D', path], { encoding: 'utf8', timeout: 120_000, maxBuffer: 8 * 1024 * 1024 });
  } catch { return null; }
  if (r.error || r.signal || (r.status !== 0 && r.status !== 1)) return null;
  if (r.stderr !== '') {
    try { if (lsofDoubts(r.stderr, [realpathSync(path)])) return null; } catch { return null; }
  }
  // lsof uses exit 1 both for no matches and for failure. Only a silent
  // exit 1 is clear; it can also report a PID before exiting with that status.
  if (r.status === 1 && r.stdout === '') return [];
  if (!r.stdout?.endsWith('\n')) return null;
  const records = r.stdout.slice(0, -1).split('\n');
  if (records.some(line => !/^p[1-9][0-9]*$/u.test(line))) return null;
  const pids = records.map(line => Number(line.slice(1)));
  if (pids.some(pid => !Number.isSafeInteger(pid))) return null;
  return [...new Set(pids)];
}

const within = (path, root) => path === root || path.startsWith(root.endsWith('/') ? root : `${root}/`);

/**
 * Whether lsof's diagnostics leave these real paths in doubt. A mount this
 * user may not stat (Docker's namespaces and overlays, on every call while a
 * container runs) says nothing about a path outside it; anything else does.
 */
export function lsofDoubts(stderr, paths) {
  const lines = String(stderr ?? '').split('\n').filter((line) => line.trim());
  for (let i = 0; i < lines.length; i += 2) {
    const mount = /^lsof: WARNING: can't stat\(\) \S+ file system (\/.*)$/u.exec(lines[i])?.[1];
    if (!mount || lines[i + 1]?.trim() !== 'Output information may be incomplete.') return true;
    if (paths.some((path) => within(path, mount) || within(mount, path))) return true;
  }
  return false;
}

/** Every open file lsof can name, `{ pid, name }`, with its diagnostics; null when the read failed. */
function everyOpenFile(run) {
  let r;
  try {
    r = run('lsof', ['-nP', '+w', '-F0pn'], { encoding: 'utf8', timeout: 120_000, maxBuffer: 64 * 1024 * 1024 });
  } catch { return null; }
  if (r.error || r.signal || r.status !== 0 || !r.stdout?.endsWith('\n')) return null;
  const files = [];
  let pid = null;
  for (const raw of r.stdout.split('\0')) {
    const field = raw.replace(/^\n+/u, '');
    if (!field) continue;
    if (/^p[1-9]\d*$/u.test(field)) pid = Number(field.slice(1));
    else if (field.startsWith('n') && pid) files.push({ pid, name: field.slice(1) });
    else if (!field.startsWith('f') || !pid) return null;
  }
  // lsof always sees at least the process that asked.
  return files.length ? { files, stderr: r.stderr } : null;
}

// lsof escapes a backslash and anything outside printable ASCII, so such a name cannot be matched as text.
const MATCHABLE = /^[\x20-\x5b\x5d-\x7e]+$/u;

/**
 * `openFilesIn` for many directories: one read of every open file, made at the
 * first question and matched by path here. A scan per directory costs a whole
 * lsof each and held the runner for hours over a full inventory. One reader
 * serves a plan's inventory; the last question before a removal makes a new one
 * every ten seconds (`LAST_READ_MS` in tidy.js). `.file` answers for one file
 * itself from the same read.
 */
export function openFilesReader({ run = spawnSync } = {}) {
  let read;
  let byName;
  let sorted; // the open files by name, so that a directory is two ranges of them and not a pass over all
  const under = (root) => {
    sorted ??= read.files.map((file, at) => ({ ...file, at })).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    const found = [];
    const range = (from, matches) => {
      let low = 0;
      let high = sorted.length;
      while (low < high) {
        const middle = (low + high) >> 1;
        if (sorted[middle].name < from) low = middle + 1; else high = middle;
      }
      for (; low < sorted.length && matches(sorted[low].name); low++) found.push(sorted[low]);
    };
    const prefix = root.endsWith('/') ? root : `${root}/`;
    if (prefix !== root) range(root, (name) => name === root);
    range(prefix, (name) => name.startsWith(prefix));
    // The pids in the order lsof named them.
    return [...new Set(found.sort((a, b) => a.at - b.at).map(({ pid }) => pid))];
  };
  const answers = (real) => {
    if (read === undefined) read = everyOpenFile(run);
    return Boolean(read) && !lsofDoubts(read.stderr, [real]);
  };
  const reader = (path) => {
    let real;
    try { real = realpathSync(path); } catch { return null; }
    if (!MATCHABLE.test(real)) return openFilesIn(path, { run });
    if (!answers(real)) return null;
    return under(real);
  };
  /** The pids holding this file; null when unknown, undefined when its name cannot be matched. */
  reader.file = (path) => {
    let real;
    try { real = realpathSync(path); } catch { return null; }
    if (!MATCHABLE.test(real)) return undefined;
    if (!answers(real)) return null;
    if (!byName) {
      byName = new Map();
      for (const { pid, name } of read.files) {
        if (!byName.has(name)) byName.set(name, new Set());
        byName.get(name).add(pid);
      }
    }
    return [...(byName.get(real) || [])];
  };
  return reader;
}
