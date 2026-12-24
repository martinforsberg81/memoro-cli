/** (E) Only positively named residue in backed-up, ended work, and finalized runner log pairs. */
import { createHash } from 'node:crypto';
import { accessSync, constants, lstatSync, readFileSync, readdirSync, realpathSync, statSync, unlinkSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';

import {
  PICTURE_EXTENSIONS, REPOSITORY_DIRECTORY, SIZE_LIMIT_BYTES, SKIPPED_DIRECTORIES,
  excludedFile, isBackupBinary, isGoalCodeCopy,
} from './backup-scope.js';
import { HORIZON_SCHEMA, validSlug } from './desk-horizons.js';
import { SCRATCH_MARKER, SCRATCH_SCHEMA } from './scratch.js';

const DAY = 24 * 60 * 60 * 1000;
const SNAPSHOT_REF = 'refs/remotes/origin/main';
const LEGACY = 'goals-plain-cleanup-20261102';
const RUNNER_STEM = /^(?:archive|manager|desk|decision|learning)-.+-\d{8}T\d{6}Z(?:-[a-f0-9]{8})?$/u;
const STREAM = /^(.+)\.jsonl(?:\.gz)?$/u;
export const ENDED_PAIR_BATCH = 50;
const ABSENT = (error) => error?.code === 'ENOENT';
const under = (root, path) => path.startsWith(root + sep);
const present = (path) => { try { lstatSync(path); return true; } catch (error) { if (ABSENT(error)) return false; throw error; } };
const missingAsEmpty = (read, empty) => {
  try { return read(); } catch (error) { if (ABSENT(error)) return empty; throw error; }
};

export function identity(stat) {
  return [stat.dev, stat.ino, stat.mode, stat.size, stat.mtimeMs, stat.ctimeMs];
}

function regular(path) {
  const stat = lstatSync(path);
  if (!stat.isFile()) throw new Error(stat.isSymbolicLink() ? 'symbolic link' : 'not a regular file');
  return stat;
}

/** Never walk through a link below the work root, including on the way to a unit or pair. */
export function checkedPath(root, path) {
  if (resolve(path) !== path || (path !== root && !under(root, path))) throw new Error('outside the work root');
  const parts = path === root ? [] : relative(root, path).split(sep);
  let current = root;
  let stat = lstatSync(current);
  for (const part of parts) {
    if (!stat.isDirectory()) throw new Error(stat.isSymbolicLink() ? 'symbolic link' : 'not a directory');
    current = join(current, part);
    stat = lstatSync(current);
  }
  if (stat.isSymbolicLink()) throw new Error('symbolic link');
  return stat;
}

function subdirs(root, path) {
  return missingAsEmpty(() => {
    if (!checkedPath(root, path).isDirectory()) throw new Error('not a directory');
    return readdirSync(path, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
  }, []);
}

function directoryClass(root, path, names) {
  const name = basename(path);
  if (names.includes('.git') || isGoalCodeCopy(relative(root, path)) ||
      name === 'design-worktree' || name === 'baseline' ||
      (names.includes('package.json') && names.includes('src') &&
       lstatSync(join(path, 'package.json')).isFile() && lstatSync(join(path, 'src')).isDirectory())) return 'checkout';
  return SKIPPED_DIRECTORIES.includes(name) ? name : null;
}

function protectedFile(root, path) {
  const rel = relative(root, path);
  if (excludedFile('mc', rel)) return 'excluded by backup-scope';
  const folders = rel.split(sep).slice(0, -1);
  const extension = basename(path).split('.').pop().toLowerCase();
  if (folders.includes('designs') && PICTURE_EXTENSIONS.includes(extension)) return 'design picture';
  return null;
}

/**
 * The positive file classes shared with ended design work. A loose file under any `evidence/` directory stays whatever
 * it is: evidence can be a release's only source (a shared chapter's media), and the backup copies no binaries (Martin,
 * 2026-12-21). It is a rule for loose files only: a named rebuildable tree under `evidence/` (a checkout,
 * `node_modules/`, `.wrangler/`, `shots/`) never reaches here and still goes whole (`treeIdentity`).
 */
export function endedFileClass(root, path, stat) {
  const keep = protectedFile(root, path);
  if (keep) return { keep };
  if (relative(root, path).split(sep).slice(0, -1).includes('evidence')) return { keep: 'evidence' };
  const binary = isBackupBinary(path);
  if (stat.size > SIZE_LIMIT_BYTES) return { residue: 'over 50 MB' };
  return binary ? { residue: 'binary' } : { keep: 'text record' };
}

/** A named whole tree cannot swallow a protected descendant, or a nested checkout whose Git was not checked. */
export function treeIdentity(root, path) {
  const hash = createHash('sha256');
  let bytes = 0;
  const visit = (child, startDevice) => {
    const stat = lstatSync(child);
    const rel = relative(path, child);
    const keep = stat.isSymbolicLink() ? 'symbolic link' : protectedFile(root, child);
    if (keep) throw new Error(rel ? `${keep} at ${rel}` : keep);
    if (stat.dev !== startDevice) throw new Error(`another filesystem at ${rel}`);
    hash.update(JSON.stringify([rel, ...identity(stat)]));
    if (stat.isDirectory()) {
      accessSync(child, constants.R_OK | constants.X_OK);
      const names = readdirSync(child).sort();
      if (rel && names.includes('.git')) throw new Error(`nested checkout at ${rel}`);
      for (const name of names) visit(join(child, name), startDevice);
    } else {
      if (!stat.isFile()) throw new Error(`not a regular file at ${rel}`);
      // rmTree may make a file writable before removing it. Do not chmod a hardlink to other work.
      if (stat.nlink > 1) throw new Error(`hard link at ${rel}`);
      accessSync(child, constants.R_OK);
      bytes += stat.size;
    }
  };
  visit(path, lstatSync(path).dev);
  return { stamp: hash.digest('hex'), bytes };
}

function advertisedTips(ask, common, remotes, tracked) {
  if (!tracked?.trim()) return [];
  if (!remotes.has(common)) remotes.set(common, ask('ls-remote', '--heads', 'origin'));
  const advertised = new Set((remotes.get(common) ?? '').trim().split('\n'));
  return tracked.trim().split('\n').flatMap((line) => {
    const [sha, branch] = line.split(' ');
    return /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/u.test(sha) && advertised.has(`${sha}\trefs/heads/${branch}`) ? [sha] : [];
  });
}

function checkoutRemoval(path, names, git, remotes) {
  if (!names.includes('.git')) return { method: 'tree' };
  const marker = join(path, '.git');
  const markerStat = lstatSync(marker);
  if (markerStat.isFile()) {
    const raw = readFileSync(marker, 'utf8');
    const gitdir = /^gitdir: (.+)\r?\n?$/u.exec(raw)?.[1];
    if (!gitdir) throw new Error('Git metadata is unreadable');
    // Archive already released the branch; a moved/pruned worktree's missing
    // administration directory is not a second repository.
    if (!missingAsEmpty(() => statSync(resolve(path, gitdir)), null)) return { method: 'tree' };
  } else if (!markerStat.isDirectory()) {
    throw new Error(markerStat.isSymbolicLink() ? 'symbolic link at .git' : 'Git marker is not a regular file or directory');
  }

  const ask = (...args) => git(path, ['--no-optional-locks', '--no-replace-objects', '-c', 'core.fsmonitor=false', ...args],
    args[0] === 'ls-remote' ? { timeoutMs: 10_000 } : undefined);
  const top = ask('rev-parse', '--show-toplevel')?.trim();
  if (!top || top !== realpathSync(path)) throw new Error('Git checkout could not be established');
  const status = ask('status', '--porcelain', '--untracked-files=all');
  if (status == null) throw new Error('could not read Git status');
  if (status.trim()) throw new Error('uncommitted changes');
  const head = ask('rev-parse', '--verify', 'HEAD')?.trim();
  const common = ask('rev-parse', '--path-format=absolute', '--git-common-dir')?.trim();
  if (!head || !common) throw new Error('could not read Git HEAD or common directory');
  const unpushed = 'commits not established on main or a pushed branch';
  const originTips = (...args) => advertisedTips(ask, common, remotes,
    ask('for-each-ref', ...args, '--format=%(objectname) %(refname:lstrip=3)', 'refs/remotes/origin/'));
  if (markerStat.isDirectory()) {
    const worktrees = ask('worktree', 'list', '--porcelain', '-z')?.split('\0').filter((line) => line.startsWith('worktree '));
    if (worktrees?.length !== 1 || worktrees[0] !== `worktree ${top}`) throw new Error('Git directory may own other worktrees');
    // Recursive removal discards the repository as well as the checkout. The
    // current HEAD alone cannot account for another branch, tag, stash or reflog.
    if (present(join(common, 'info', 'grafts'))) throw new Error('Git history has grafts');
    const pushed = [...new Set(originTips())];
    if (!pushed.length || ask('rev-list', '--count', '--max-count=1', '--all', '--reflog', head, '--not', ...pushed)?.trim() !== '0') {
      throw new Error(unpushed);
    }
  } else {
    // Removing a linked worktree preserves the common repository and its refs,
    // but a local tracking ref may be stale: only a tip origin still advertises
    // (main or a pushed branch) that contains HEAD proves the work is published.
    if (!originTips('--contains=HEAD').length) throw new Error(unpushed);
  }
  // The registration's backlink is required for a moved checkout as well:
  // ask git to remove it without --force, and leave the branch itself alone.
  return { method: markerStat.isFile() ? 'worktree' : 'tree', head, common };
}

/** Whether mc-state holds a unit record as it is on disk, listed in one git read. */
export function heldInMcState({ root, backup }, git) {
  const revision = git(backup, ['rev-parse', '--verify', `${SNAPSHOT_REF}^{commit}`])?.trim();
  const listed = revision ? git(backup, ['ls-tree', '-r', '-z', '--full-tree', revision, '--', REPOSITORY_DIRECTORY.mc]) : null;
  const blobs = new Map(String(listed ?? '').split('\0').filter(Boolean).map((entry) => {
    const tab = entry.indexOf('\t');
    return [entry.slice(tab + 1), entry.slice(0, tab).split(' ')[2]];
  }));
  return (record, content) => {
    const held = blobs.get(`${REPOSITORY_DIRECTORY.mc}/${relative(root, record)}`);
    if (!held) return false;
    try {
      const local = content ?? readFileSync(record);
      // The object id git gives these bytes, by the repository's own hash.
      return createHash(held.length === 64 ? 'sha256' : 'sha1').update(`blob ${local.length}\0`).update(local).digest('hex') === held;
    } catch { return false; }
  };
}

function authority({ inMcState, now }, unit) {
  const names = unit.kind === 'horizon' ? ['horizon.json']
    : unit.kind === 'goal' ? ['LOG.md', 'README.md'] : ['README.md', 'LOG.md'];
  try {
    const record = names.map((name) => join(unit.path, name)).find(present);
    if (!record) return { why: 'not yet in mc-state' };
    const stat = regular(record);
    if (stat.size > SIZE_LIMIT_BYTES) return { why: 'not yet in mc-state' };
    const local = readFileSync(record);
    if (unit.kind === 'horizon') {
      const horizon = JSON.parse(local.toString('utf8'));
      if (horizon?.schema !== HORIZON_SCHEMA || horizon.slug !== basename(unit.path) || !validSlug(horizon.slug)) {
        return { why: 'unreadable horizon record' };
      }
      if (horizon.state !== 'dropped' &&
          !(horizon.state === 'reached' && Date.parse(horizon.reached_at) < now - 30 * DAY)) return { skip: true };
    }
    if (!inMcState(record, local)) return { why: 'not yet in mc-state' };
    return { receipt: { path: record, identity: identity(stat) } };
  } catch (error) { return { why: `not yet in mc-state: ${error.message}` }; }
}

function programmeOwner(path, name) {
  // A programme can be shelved at <name>-N when a previous archive exists.
  const record = join(path, '.archive-receipt.json');
  if (!present(record)) return name;
  regular(record);
  const { programme } = JSON.parse(readFileSync(record, 'utf8'));
  return validSlug(programme) ? programme : null;
}

/** Identify archive units as we walk. An inner goal has its own receipt, never its programme's. */
function scanUnits(context, roots, emit) {
  const { root, running, git } = context;
  const owners = new Map();
  const remotes = new Map();
  const read = (path, fn) => {
    try { return fn(); } catch (error) { emit(path, { keep: error.message }); return null; }
  };
  const unitAt = (path, kind, programme = null) => {
    const unit = { path, kind, programme };
    Object.assign(unit, authority(context, unit));
    if (unit.why) emit(path, { keep: unit.why });
    if (unit.receipt && programme) {
      const owner = kind === 'goal' ? `goal:${programme}/${basename(path)}` : `programme:${programme}`;
      // More than one archive for the same owner is ambiguous.
      owners.set(owner, owners.has(owner) ? null : unit.receipt);
    }
    return unit;
  };
  const visit = (path, unit = null, { archive = false, goalGroup = false, programme = null } = {}) => read(path, () => {
    const names = readdirSync(path).sort();
    // An archive unit is never itself removed. If it is also a checkout,
    // do not operate inside it as if its tracked files were loose evidence.
    if (names.includes('.git')) {
      if (unit?.receipt) emit(path, { keep: 'unit is itself a checkout' });
      return;
    }
    for (const name of names) {
      const child = join(path, name);
      read(child, () => {
        const stat = lstatSync(child);
        if (stat.isSymbolicLink()) { if (unit?.receipt) emit(child, { keep: 'symbolic link' }); return; }
        if (!stat.isDirectory()) {
          if (!unit?.receipt) return;
          if (!stat.isFile()) { emit(child, { keep: 'not a regular file' }); return; }
          if (child === unit.receipt.path || (path === unit.path && ['LOG.md', 'README.md', 'GOAL.json', 'horizon.json'].includes(name))) {
            emit(child, { keep: 'unit record' }); return;
          }
          emit(child, { ...endedFileClass(root, child, stat), bytes: stat.size, stamp: identity(stat), receipt: unit.receipt });
          return;
        }

        if (goalGroup) {
          if (name === '.archive') visit(child, unit, { archive, goalGroup, programme });
          else if (!name.startsWith('.')) visit(child, unitAt(child, 'goal', programme), { archive });
          return;
        }

        // Even when a containing programme has no receipt, nested archived
        // goals may have theirs. Do not look for goals inside residue trees.
        if (!archive && !unit?.receipt) return;
        if (SKIPPED_DIRECTORIES.includes(name) && !unit?.receipt) return;
        const entries = readdirSync(child);
        const residue = directoryClass(root, child, entries);
        if (residue) {
          if (!unit?.receipt) return;
          if (!running) throw new Error('could not establish process evidence');
          if (running.some(({ cwd }) => cwd === child || under(child, cwd))) throw new Error('a process stands in it');
          const removal = residue === 'checkout' ? checkoutRemoval(child, entries, git, remotes) : { method: 'tree' };
          emit(child, { residue, ...treeIdentity(root, child), ...removal, receipt: unit.receipt });
          return;
        }
        visit(child, unit, { archive, goalGroup: archive && name === 'goals', programme });
      });
    }
  });

  for (const name of read(roots.ended_archive, () => subdirs(root, roots.ended_archive)) ?? []) {
    const path = join(roots.ended_archive, name);
    if (name === 'programs' || name === 'projects') {
      for (const slug of read(path, () => subdirs(root, path)) ?? []) {
        const programmeDir = join(path, slug);
        const programme = read(programmeDir, () => programmeOwner(programmeDir, slug));
        visit(programmeDir, unitAt(programmeDir, 'programme', programme), { archive: true, programme });
      }
    } else {
      // Only the named legacy directory is itself a unit. Other archive
      // namespaces can contain units, but are never taken on their own.
      visit(path, name === LEGACY ? unitAt(path, 'programme') : null, { archive: true, goalGroup: name === 'goals' });
    }
  }
  for (const programme of read(roots.ended_programs, () => subdirs(root, roots.ended_programs)) ?? []) {
    const archive = join(roots.ended_programs, programme, 'goals', '.archive');
    for (const goal of read(archive, () => subdirs(root, archive)) ?? []) {
      if (goal.startsWith('.')) continue;
      const path = join(archive, goal);
      visit(path, unitAt(path, 'goal', programme));
    }
  }
  for (const name of read(roots.ended_horizons, () => subdirs(root, roots.ended_horizons)) ?? []) {
    const path = join(roots.ended_horizons, name);
    const unit = unitAt(path, 'horizon');
    if (!unit.skip && unit.receipt) visit(path, unit);
  }
  return owners;
}

const ownerPattern = /^(?:goal:[a-z0-9-]+\/[a-z0-9-]+|programme:[a-z0-9-]+)$/u;

function runnerOwners(runnerLog) {
  try {
    const path = join(runnerLog, 'runs.tsv');
    regular(path);
    const [header, ...rows] = readFileSync(path, 'utf8').split('\n');
    const keys = header.split('\t');
    const name = keys.indexOf('name');
    const session = keys.indexOf('session');
    const owners = new Map();
    if (name < 0 || session < 0) return owners;
    for (const row of rows) {
      const fields = row.split('\t');
      const id = fields[session];
      if (!id || id === '-') continue;
      if (!owners.has(id)) owners.set(id, new Set());
      owners.get(id).add(fields[name]);
    }
    return owners;
  } catch { return new Map(); }
}

export function runnerScratchFinalized(marker, stem) {
  return marker?.schema === SCRATCH_SCHEMA && marker.owner === 'runner' && marker.stem === stem &&
    Number.isFinite(Date.parse(marker.started)) && Number.isFinite(Date.parse(marker.ended)) &&
    Date.parse(marker.ended) >= Date.parse(marker.started);
}

function logOwner(stem, logRoot, scratch, owners) {
  if (scratch?.marker || scratch?.marker_error) {
    const marker = scratch.marker;
    if (!runnerScratchFinalized(marker, stem)) return { keep: 'session not known to be finalized' };
    if (ownerPattern.test(marker.session)) {
      return { owner: marker.session, evidence: join(scratch.path, SCRATCH_MARKER) };
    }
  }
  // A runner summary and ledger row can outlive the scratch marker. The
  // flattened goal filename alone cannot identify its owner.
  const summary = join(logRoot, stem + '.json');
  try {
    regular(summary);
    const id = JSON.parse(readFileSync(summary, 'utf8'))?.session_id;
    const names = owners.get(id);
    if (names?.size === 1) {
      const [owner] = names;
      const [kind, value] = owner.split(':');
      if (ownerPattern.test(owner) && stem.startsWith(kind + '-' + value.replace('/', '-') + '-')) return { owner, evidence: summary };
    }
  } catch { /* no trustworthy session id */ }
  return RUNNER_STEM.test(stem) ? {} : { keep: 'owner unknown' };
}

function scanTranscripts(roots, { now, filesOpen, scratchSessions, scratchInventoryError, refs }, units, emit) {
  const logRoot = roots.ended_log;
  let files;
  try {
    if (!checkedPath(roots.root, logRoot).isDirectory()) throw new Error('not a directory');
    files = readdirSync(logRoot).sort();
  } catch (error) { if (!ABSENT(error)) emit(logRoot, { keep: error.message }); return; }
  const names = new Set(files);
  const owners = runnerOwners(logRoot);
  const scratch = new Map(scratchSessions.map((item) => [item.stem, item]));
  const candidates = [];
  for (const name of files) {
    const match = STREAM.exec(name);
    if (!match) continue;
    const stem = match[1];
    const path = join(logRoot, name);
    const err = join(logRoot, stem + '.json.err');
    const scratchItem = scratch.get(stem);
    try {
      if (names.has(stem + '.jsonl') && names.has(stem + '.jsonl.gz')) throw new Error('ambiguous transcript pair');
      const streamStat = regular(path);
      if (!names.has(basename(err))) throw new Error('transcript has no finalized stderr pair');
      const errStat = regular(err);
      accessSync(path, constants.R_OK);
      accessSync(err, constants.R_OK);
      const owner = logOwner(stem, logRoot, scratchItem, owners);
      if (owner.keep) throw new Error(owner.keep);
      let receipt;
      if (owner.owner) {
        const [kind, name] = owner.owner.split(':');
        const [programme, goal] = name.split('/');
        const live = kind === 'goal' ? join(roots.ended_programs, programme, 'goals', goal) : join(roots.ended_programs, programme);
        if (present(live)) throw new Error('live owner');
        receipt = units.get(owner.owner);
        if (!receipt) throw new Error('owner has no backed-up archive unit');
      } else if (Math.max(streamStat.mtimeMs, errStat.mtimeMs) >= now - 14 * DAY) {
        throw new Error('runner transcript retained for 14 days');
      }
      if (scratchInventoryError) throw new Error(`rule S receipt inventory unavailable: ${scratchInventoryError}`);
      if (scratchItem && !scratchItem.marker && (scratchItem.worktrees.length || scratchItem.error)) {
        throw new Error('rule S still needs its runner receipt');
      }
      if (refs?.unreadable || refs?.texts.some(({ text }) => text.includes(stem))) {
        throw new Error('live scratch reference or uncertain reference inventory');
      }
      const evidence = owner.evidence && checkedPath(roots.root, owner.evidence);
      candidates.push({ path, err, receipt, owner: owner.owner, evidence: evidence ? [owner.evidence, identity(evidence)] : null,
        residue: 'runner transcript', method: 'pair', bytes: streamStat.size + errStat.size, stamp: [identity(streamStat), identity(errStat)] });
    } catch (error) { emit(path, { keep: error.message }); }
  }
  // A failed batch need not hide independent batches of closed pairs.
  for (let offset = 0; offset < candidates.length; offset += ENDED_PAIR_BATCH) {
    const batch = candidates.slice(offset, offset + ENDED_PAIR_BATCH);
    const open = readPairOpenness(batch.flatMap(({ path, err }) => [path, err]), filesOpen);
    for (const { path, err, ...item } of batch) {
      const keep = pairOpenHold(path, err, open);
      if (keep) emit(path, { keep });
      else emit(path, { ...item, companion: err });
    }
  }
}

export function readPairOpenness(paths, filesOpen) {
  if (!paths.length) return null;
  try { return filesOpen(paths); } catch { return null; }
}

function pairOpenHold(path, companion, open) {
  const stream = open?.get?.(path);
  const stderr = open?.get?.(companion);
  if (!Array.isArray(stream) || !Array.isArray(stderr)) return 'could not establish open-file evidence';
  return stream.length || stderr.length ? 'transcript pair is open' : null;
}

export function gatherEnded(roots, context) {
  const targets = [];
  const kept = [];
  const emit = (path, { keep, residue, ...info }) => {
    if (keep) kept.push({ path, rule: 'E', why: keep });
    else targets.push({ path, kind: 'ended', rule: 'E', class: residue, why: info.owner ? `ended owner ${info.owner}` : residue, ...info });
  };
  const inMcState = heldInMcState(roots, context.git);
  const units = scanUnits({ ...context, root: roots.root, inMcState }, roots, emit);
  scanTranscripts(roots, context, units, emit);
  return { targets, kept };
}

export function outsideEndedRoots(path, roots) {
  if (typeof path !== 'string' || path !== resolve(path)) return 'not a canonical path';
  const inArchivedGoal = under(roots.ended_programs, path) &&
    /^[^/]+\/goals\/\.archive\/[^/]+\/.+/u.test(relative(roots.ended_programs, path));
  const inHorizon = under(roots.ended_horizons, path) && dirname(path) !== roots.ended_horizons;
  const inLog = dirname(path) === roots.ended_log && STREAM.test(basename(path));
  if (!inArchivedGoal && !inHorizon && !inLog && !under(roots.ended_archive, path)) return 'outside ended-work roots';
  checkedPath(roots.root, path);
  return null;
}

/** At removal nothing may have replaced the files the list recorded. */
export function removeEnded(target, { root, git, remove, removeWorktree, pairOpen, scratchReceiptHold }) {
  const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);
  const check = (path, expect) => same(identity(checkedPath(root, path)), expect);
  if (target.receipt && !check(target.receipt.path, target.receipt.identity)) return 'its unit record changed';
  if (target.evidence && !check(...target.evidence)) return 'its session record changed';
  const path = target.path;
  const stat = checkedPath(root, path);
  if (target.method === 'pair') {
    const why = pairOpenHold(path, target.companion, pairOpen) || scratchReceiptHold(STREAM.exec(basename(path))[1]);
    if (why) return why;
    if (!check(path, target.stamp[0]) || !check(target.companion, target.stamp[1])) return 'transcript pair changed';
    unlinkSync(path);
    unlinkSync(target.companion);
  } else if (stat.isDirectory()) {
    if (target.class === 'checkout') {
      let current;
      try { current = checkoutRemoval(path, readdirSync(path), git, new Map()); } catch (error) { return error.message; }
      if (current.method !== target.method || current.head !== target.head || current.common !== target.common) return 'its Git evidence changed';
    }
    if (treeIdentity(root, path).stamp !== target.stamp) return 'its tree changed';
    if (!check(target.receipt.path, target.receipt.identity)) return 'its unit record changed';
    if (target.method === 'worktree') {
      if (!removeWorktree(target.common, path)) return 'git worktree remove refused';
    } else remove(path);
  } else {
    if (!stat.isFile() || !check(path, target.stamp)) return 'file identity changed';
    unlinkSync(path);
  }
  return null;
}
