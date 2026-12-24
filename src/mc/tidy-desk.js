/** (D) Release finished desk and runner checkouts and remove named residue. */
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, readdirSync, unlinkSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';

import { SKIPPED_DIRECTORIES } from './backup-scope.js';
import { beat } from './cleanup.js';
import { openFilesReader, standsIn } from './standing.js';
import { applyDeskWorktrees } from './tidy-branches.js';
import { checkedPath, endedFileClass, identity, treeIdentity } from './tidy-ended.js';

const DAY = 24 * 60 * 60 * 1000;
const under = (root, path) => path.startsWith(root + sep);
const absent = (error) => error?.code === 'ENOENT';
const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);

export function deskCheckoutScope(roots, path) {
  return typeof path === 'string' && path === resolve(path) &&
    ([roots.desk_work, roots.desk_curation].some((root) => under(root, path)) ||
      (under(roots.desk_jobs, path) && relative(roots.desk_jobs, path).includes(sep)));
}

/** The person's own desk worktrees, where age and cleanliness are read from the work alone. */
export function deskWorkScope(roots, path) {
  return deskCheckoutScope(roots, path) && under(roots.desk_work, path);
}

/** What a server or an install rewrites in a desk worktree: its age says nothing about the work. */
function isRebuilt(name) {
  const parts = name.split(sep);
  return parts.includes('node_modules') || parts.includes('.wrangler') || (parts[0] === 'public' && parts[1] === 'dist');
}

/** An OpenTofu directory's own state file, if any, only names where the state really is. */
function holdsNoState(file) {
  let stat;
  try { stat = lstatSync(file); }
  catch (error) { if (absent(error)) return true; throw error; }
  if (!stat.isFile()) return false;
  let state;
  try { state = JSON.parse(readFileSync(file, 'utf8')); } catch { return false; }
  const empty = (value) => value === undefined || (value !== null && typeof value === 'object' && !Object.keys(value).length);
  const backend = state?.backend?.type;
  return typeof backend === 'string' && backend !== '' && backend !== 'local' && empty(state.resources) &&
    (state.modules === undefined || (Array.isArray(state.modules) && state.modules.every((module) => module && empty(module.resources))));
}

/** The generated files a desk worktree may hold besides the rebuildable residue. */
function generatedInWork(path, line) {
  if (line === '!! node_modules') return lstatSync(join(path, 'node_modules')).isSymbolicLink();
  if (line === '!! infra/google/.terraform/') return holdsNoState(join(path, 'infra', 'google', '.terraform', 'terraform.tfstate'));
  return ['!! wrangler.staging.json', '!! tail-worker/wrangler.staging.json', '!! infra/google/.build/'].includes(line);
}

/** A rebase, bisect or merge waiting in a worktree that has no branch to hold it. */
function operationIn(path) {
  const admin = resolve(path, readFileSync(join(path, '.git'), 'utf8').replace(/^gitdir: /u, '').trim());
  return ['rebase-merge', 'rebase-apply', 'sequencer', 'BISECT_START', 'MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD']
    .some((name) => existsSync(join(admin, name)));
}

function jobOf(roots, path) {
  return under(roots.desk_jobs, path) ? join(roots.desk_jobs, relative(roots.desk_jobs, path).split(sep)[0]) : null;
}

function safePath(roots, path) {
  return checkedPath(under(roots.desk_jobs, path) || path === roots.desk_jobs ? dirname(roots.desk_jobs) : roots.root, path);
}

function idle(path, running) {
  if (!running?.length || running.complete === false) throw new Error('could not establish process evidence');
  if (running.some(({ cwd }) => typeof cwd === 'string' && standsIn(cwd, [path]))) throw new Error('a process stands in it');
}

function designFileIdentity(stat) {
  if (!stat.isFile()) throw new Error('not a regular file');
  if (stat.nlink !== 1) throw new Error('hard link');
  return identity(stat);
}

/**
 * Include descendants (and symlink metadata, not their referents) in both age and identity.
 * With `work`, what is rebuilt counts in neither, only in the bytes a removal frees.
 */
function oldTree(path, stat, cutoff, days, { checkout = false, work = false } = {}) {
  const hash = createHash('sha256');
  let bytes = 0;
  const visit = (child, entry) => {
    if (entry.dev !== stat.dev) throw new Error('another filesystem within target');
    const name = relative(path, child);
    const names = entry.isDirectory() ? readdirSync(child).sort() : [];
    if (!(work && isRebuilt(name))) {
      // A directory holding something rebuilt changes whenever the rebuild does.
      const holder = work && names.some((item) => isRebuilt(join(name, item)));
      if (!holder && (entry.mtimeMs > cutoff || (checkout && entry.mtimeMs === cutoff))) throw new Error(`changed within ${days} days`);
      hash.update(JSON.stringify([name, ...(holder ? [entry.dev, entry.ino, entry.mode] : identity(entry))]));
    }
    if (entry.isDirectory()) {
      // Unlinking a registered outer worktree must not take an inner one.
      if (checkout && child !== path && names.includes('.git')) throw new Error('nested checkout');
      for (const name of names) visit(join(child, name), lstatSync(join(child, name)));
    } else if (entry.isFile() || entry.isSymbolicLink()) bytes += entry.size;
    else throw new Error('not a regular file, directory or symbolic link');
  };
  visit(path, stat);
  return { stamp: hash.digest('hex'), bytes };
}

function jobState(roots, path) {
  const statePath = join(path, 'state.json');
  try {
    const stat = safePath(roots, statePath);
    if (!stat.isFile()) throw new Error('not a regular file');
    const raw = readFileSync(statePath, 'utf8');
    let parsed;
    try { parsed = JSON.parse(raw); } catch { throw new Error('invalid JSON'); }
    const state = parsed?.state;
    return { state, stamp: [identity(stat), createHash('sha256').update(raw).digest('hex')], mtime: stat.mtimeMs };
  } catch (error) { throw new Error(`unreadable state.json: ${error.message}`); }
}

function checkoutFacts(roots, path, branch, { now, running, git, ignoredBeyondRebuildable }) {
  const stat = safePath(roots, path);
  if (!stat.isDirectory() || !lstatSync(join(path, '.git')).isFile()) throw new Error('not a linked worktree directory');
  idle(path, running);
  const work = deskWorkScope(roots, path);
  const tree = oldTree(path, stat, now - 3 * DAY, 3, { checkout: true, work });
  const read = (args) => git(path, args, { readOnly: true });
  const common = read(['rev-parse', '--path-format=absolute', '--git-common-dir'])?.trim();
  const head = read(['rev-parse', '--verify', 'HEAD'])?.trim();
  const ref = read(['symbolic-ref', '-q', 'HEAD'])?.trim();
  if (common !== branch.repo || head !== branch.tip || ref !== branch.ref) throw new Error('owning Git directory, branch or tip changed');
  if (!branch.ref && operationIn(path)) throw new Error('a git operation is in progress in it');

  // Neither porcelain nor unforced worktree removal proves cleanliness if
  // the index says to skip checking a file. Keep such checkouts without
  // clearing their flags or writing their index.
  const index = read(['-c', 'core.fsmonitor=false', 'ls-files', '-v', '-z']);
  if (typeof index !== 'string' || (index && !index.endsWith('\0'))) throw new Error('Git could not read the index');
  if (index.split('\0').slice(0, -1).some((entry) => !entry.startsWith('H ') || entry.length < 3)) {
    throw new Error('index entries may hide changes (assume-unchanged, skip-worktree or other nonordinary state)');
  }
  const status = read([
    '-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false',
    '-c', 'core.ignoreStat=false', '-c', 'core.trustctime=true', '-c', 'core.checkStat=default',
    '-c', 'core.filemode=true', '-c', 'core.symlinks=true',
    'status', '--porcelain', '--ignored=matching', '--untracked-files=all', '--ignore-submodules=none',
  ]);
  if (status === null) throw new Error('Git could not establish cleanliness');
  const changes = ignoredBeyondRebuildable(path, status).filter((line) => !(work && generatedInWork(path, line)));
  if (changes.some((line) => !line.startsWith('!! '))) throw new Error('checkout has tracked or untracked changes');
  if (changes.length) throw new Error('checkout contains ignored files outside rebuildable directories');
  return tree;
}

export function gatherDesk(roots, branches, context) {
  const { now, running } = context;
  const targets = [];
  const kept = [];
  const keep = (path, why) => kept.push({ path, rule: 'D', why });
  const read = (path, fn, missingOk = false) => {
    try { return fn(); }
    catch (error) { if (!missingOk || !absent(error)) keep(path, error.message); return null; }
  };
  const emit = (path, more) => targets.push({ path, kind: 'desk', rule: 'D', ...more });
  const units = (path) => read(path, () => {
    safePath(roots, path);
    return readdirSync(path, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  }, true) || [];

  const jobs = new Map();
  const registered = [...branches.desk.targets.map(({ checkout }) => checkout), ...branches.desk.kept.map(({ path }) => path)];
  for (const entry of units(roots.desk_jobs)) {
    const path = join(roots.desk_jobs, entry.name);
    if (!entry.isDirectory()) { if (entry.isSymbolicLink()) keep(path, 'symbolic link'); continue; }
    read(path, () => {
      const job = jobState(roots, path);
      if (!['done', 'failed'].includes(job.state)) throw new Error('job not finished');
      idle(path, running);
      const { stamp } = oldTree(path, safePath(roots, path), now - 7 * DAY, 7);
      const receipt = { stamp, state: job.stamp };
      const why = `job ${job.state} ${new Date(job.mtime).toISOString().slice(0, 10)}`;
      jobs.set(path, { receipt, why });
      const tmp = join(path, 'tmp');
      read(tmp, () => {
        if (!safePath(roots, tmp).isDirectory()) throw new Error('not a tmp directory');
        if (readdirSync(tmp).includes('.git') || registered.some((tree) => tree === tmp || under(tmp, tree))) {
          throw new Error('tmp holds a checkout');
        }
        emit(tmp, { method: 'job-tmp', why, unit: path, receipt, ...treeIdentity(dirname(roots.desk_jobs), tmp) });
      }, true);
    });
  }

  for (const item of branches.desk.kept) kept.push(item);
  for (const branch of branches.desk.targets) {
    const path = branch.checkout;
    const job = jobOf(roots, path);
    if (job && !jobs.has(job)) { keep(path, 'its Claude job is not eligible'); continue; }
    read(path, () => {
      const snapshot = checkoutFacts(roots, path, branch, context);
      const owner = jobs.get(job);
      const jobWhy = owner?.why;
      const why = jobWhy ? `${jobWhy}; ${branch.why}` : branch.why;
      emit(path, { method: 'checkout', branch, why, jobWhy, unit: job, receipt: owner?.receipt, ...snapshot });
    });
  }

  const why = 'design work untouched 30 days';
  for (const entry of units(roots.desk_design)) {
    const unit = join(roots.desk_design, entry.name);
    if (!entry.isDirectory() && !entry.isFile()) { keep(unit, 'not a regular design-work entry'); continue; }
    read(unit, () => {
      idle(unit, running);
      const { stamp: receipt } = oldTree(unit, safePath(roots, unit), now - 30 * DAY, 30);
      const visit = (path) => read(path, () => {
        const stat = lstatSync(path);
        if (stat.isDirectory()) {
          const names = readdirSync(path).sort();
          if (names.includes('.git')) { keep(path, 'checkout'); return; }
          if (path !== unit && SKIPPED_DIRECTORIES.includes(basename(path))) {
            emit(path, { method: 'design-tree', why, unit, receipt, ...treeIdentity(roots.root, path) });
          } else {
            for (const name of names) visit(join(path, name));
          }
        } else if (stat.isFile()) {
          const file = endedFileClass(roots.root, path, stat);
          if (file.residue) emit(path, { method: 'design-file', why, unit, receipt, bytes: stat.size, stamp: designFileIdentity(stat) });
          else if (file.keep !== 'text record') keep(path, file.keep);
        } else keep(path, 'not a regular file');
      });
      visit(unit);
    });
  }
  return { targets, kept };
}

/**
 * What the inventory still names is matched against the list; then each unit is walked once, for its age and
 * that nothing in it changed, and the selected path is rechecked immediately before its removal.
 */
export function applyDesk(listed, fresh, branches, { roots, remove, release, context, cwds, openIn = openFilesReader(), ...doors }) {
  const unopened = (path) => {
    const pids = openIn(path);
    if (!Array.isArray(pids)) throw new Error('could not tell whether a file in it is open');
    if (pids.length) throw new Error(`process ${pids.join(', ')} holds a file open in it`);
  };
  const current = new Map(fresh?.targets.map((item) => [item.path, item]));
  const keeps = new Map(fresh?.kept.map((item) => [item.path, item.why]));
  const applied = new Map();
  const ready = [];
  const checkedUnits = new Set();
  const refuse = (path, why) => applied.set(path, { path, ok: false, why: `re-check: ${why}` });
  for (const target of listed) {
    const { path } = target;
    const again = current.get(path);
    if (target.rule !== 'D' || !again) { refuse(path, keeps.get(path) || 'rule D no longer holds'); continue; }
    // What is rebuilt may grow between the list and its use; a desk worktree's stamp covers the work.
    const judged = (item) => (deskWorkScope(roots, path) ? { ...item, bytes: 0 } : item);
    if (!same(judged(again), judged(target))) { refuse(path, 'target, branch or unit changed since the list'); continue; }
    ready.push(again);
  }
  const checkUnit = (unit, running, stamp, days) => {
    idle(unit, running);
    if (!checkedUnits.has(unit)) {
      const current = oldTree(unit, safePath(roots, unit), context.now - days * DAY, days);
      if (current.stamp !== stamp) throw new Error('unit changed since the list');
      checkedUnits.add(unit);
    }
  };

  const results = applyDeskWorktrees(ready.filter(({ method }) => method === 'checkout'), branches?.repositories, (item, why, branchHold) => {
    const { path, unit, branch, receipt, stamp, jobWhy } = item;
    const running = cwds();
    if (unit) {
      checkUnit(unit, running, receipt.stamp, 7);
      if (!same(jobState(roots, unit).stamp, receipt.state)) throw new Error('job state changed');
    }
    const now = checkoutFacts(roots, path, branch, { ...context, running });
    if (now.stamp !== stamp) throw new Error('checkout changed since the list');
    unopened(path);
    // Without a branch there is no tip to pin and nothing but the checkout to remove.
    if (!branch.ref) {
      const removed = release({ path, git_common_dir: branch.repo });
      return { path, ok: removed, checkout_removed: removed, branch_removed: false, why: removed ? why : 'git worktree remove refused' };
    }
    const released = release({ path, git_common_dir: branch.repo, branch: branch.ref.slice('refs/heads/'.length) },
      { expectedTip: branch.tip, branchHold });
    return { path, ok: released.checkout, checkout_removed: released.checkout, branch_removed: released.branch,
      why: released.checkout && !released.branch ? `checkout removed, branch kept: ${released.why}` :
        released.checkout ? (jobWhy ? `${jobWhy}; ${why}` : why) : released.why };
  }, doors);
  for (const [path, result] of results) applied.set(path, result);

  // The list checked whole-unit age. A removal here can
  // itself change the unit's mtime, so compare the target (and job state), not the unit again.
  const residue = ready.filter(({ method }) => method !== 'checkout');
  if (residue.length) {
    for (const { path, unit, method, why, stamp, receipt } of residue) {
      beat();
      try {
        // Asked for each target: a cleanup lasts long enough for someone to have moved in.
        let running = null;
        try { running = cwds(); } catch { /* fail closed */ }
        const job = method === 'job-tmp';
        checkUnit(unit, running, job ? receipt.stamp : receipt, job ? 7 : 30);
        const stat = safePath(roots, path);
        if (job && !same(jobState(roots, unit).stamp, receipt.state)) throw new Error('job state changed');
        const base = job ? dirname(roots.desk_jobs) : roots.root;
        const actual = method === 'design-file' ? designFileIdentity(stat) : treeIdentity(base, path).stamp;
        if (!same(stamp, actual)) throw new Error('target changed since the list');
        unopened(path);
        // A standalone file needs no chmod. In particular, never change the
        // mode of another name for its inode, even if a link just appeared.
        if (method === 'design-file') unlinkSync(path);
        else remove(path);
        try { lstatSync(path); throw new Error('still there'); }
        catch (error) { if (!absent(error)) throw error; }
        applied.set(path, { path, ok: true, why });
      } catch (error) { refuse(path, error.message); }
    }
  }
  return applied;
}
