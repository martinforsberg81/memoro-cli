/** Evidence carried by the fenced local programme move, not by the repository PR. */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { archivedProgramsHome } from './paths.js';

const FILE = '.archive-receipt.json';
const SCHEMA = 'mc-programme-archive-receipt';
const CACHE_LIMIT = 2000;
const oid = (value) => typeof value === 'string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u.test(value);

// Immutable git ancestry checks keyed per git runner function so repeated
// live-page draws do not re-verify the same `(commit, main, tree, path)` tuple,
// while distinct test git stubs remain isolated.
const verifiedCache = new WeakMap();

function cacheFor(git) {
  let cache = verifiedCache.get(git);
  if (!cache) {
    cache = new Map();
    verifiedCache.set(git, cache);
  }
  return cache;
}

function remember(cache, key, value) {
  if (cache.size >= CACHE_LIMIT) cache.clear();
  cache.set(key, value);
}

function treesAt(git, repo, commit, paths) {
  if (!paths.length) return new Map();
  const out = git(repo.path, ['ls-tree', '-d', '--full-tree', commit, '--', ...paths]);
  if (out === null) return null;
  const trees = new Map();
  for (const row of out.split('\n')) {
    if (!row) continue;
    const [entry, name] = row.split('\t');
    const tree = entry?.match(/^040000 tree ([0-9a-f]+)$/u)?.[1];
    if (name && oid(tree)) trees.set(name, tree);
  }
  return trees;
}

function treeAt(git, repo, commit, path) {
  return treesAt(git, repo, commit, [path])?.get(path) ?? null;
}

/** Inspect the pinned main revisions from the repository step. */
export function writeArchiveReceipt(dir, programme, inspections, git) {
  const path = `docs/project/${programme}`;
  const entries = [];
  for (const repo of inspections) {
    const { commit } = repo;
    if (!oid(commit)) continue;
    const tree = treeAt(git, repo, commit, path);
    const identity = git(repo.path, ['remote', 'get-url', 'origin']);
    if (tree && identity) entries.push({ repository: repo.name, identity, path, commit, tree });
  }
  writeFileSync(join(dir, FILE), `${JSON.stringify({ schema: SCHEMA, version: 1, programme, entries }, null, 2)}\n`);
}

/**
 * Which of `programmes` are proven shelved in `repo`, batched per repository
 * and receipt commit so a page draw reads receipts once and only inspects
 * commits that actually touched the shelved paths (`--full-history`).
 */
export function shelvedProgrammes(programmes, repo, { env, git }) {
  const shelved = new Set();
  const wanted = new Set((programmes || []).filter(Boolean));
  if (!wanted.size) return shelved;

  let names;
  try { names = readdirSync(archivedProgramsHome(env)); } catch { return shelved; }

  const receipts = [];
  for (const name of names) {
    let receipt;
    try { receipt = JSON.parse(readFileSync(join(archivedProgramsHome(env), name, FILE), 'utf8')); } catch { continue; }
    if (receipt?.schema !== SCHEMA || receipt.version !== 1 || !wanted.has(receipt.programme) || !Array.isArray(receipt.entries)) continue;
    receipts.push(receipt);
  }
  if (!receipts.length) return shelved;

  const identity = git(repo.path, ['remote', 'get-url', 'origin']);
  const main = git(repo.path, ['rev-parse', 'origin/main']);
  if (!identity || !oid(main)) return shelved;

  const cache = cacheFor(git);
  const byCommit = new Map();
  const pendingPaths = new Set();

  for (const receipt of receipts) {
    const programme = receipt.programme;
    if (shelved.has(programme)) continue;
    const path = `docs/project/${programme}`;
    for (const entry of receipt.entries) {
      if (!entry || entry.repository !== repo.name || entry.identity !== identity || entry.path !== path || !oid(entry.commit) || !oid(entry.tree)) continue;
      const key = `${repo.path}\0${identity}\0${main}\0${entry.commit}\0${entry.tree}\0${path}`;
      if (cache.has(key)) {
        if (cache.get(key)) { shelved.add(programme); break; }
        continue;
      }
      let bucket = byCommit.get(entry.commit);
      if (!bucket) { bucket = []; byCommit.set(entry.commit, bucket); }
      bucket.push({ programme, path, commit: entry.commit, tree: entry.tree, key });
      pendingPaths.add(path);
    }
  }
  if (!byCommit.size) return shelved;

  const mainTrees = treesAt(git, repo, main, [...pendingPaths]);
  if (mainTrees === null) return shelved;

  for (const [commit, entries] of byCommit) {
    const onMain = [];
    for (const entry of entries) {
      if (shelved.has(entry.programme)) continue;
      if (mainTrees.get(entry.path) !== entry.tree) { remember(cache, entry.key, false); continue; }
      onMain.push(entry);
    }
    if (!onMain.length) continue;

    if (git(repo.path, ['merge-base', '--is-ancestor', commit, main]) === null) {
      for (const entry of onMain) remember(cache, entry.key, false);
      continue;
    }

    const commitTrees = treesAt(git, repo, commit, [...new Set(onMain.map((entry) => entry.path))]);
    if (commitTrees === null) continue;
    const matching = [];
    for (const entry of onMain) {
      if (commitTrees.get(entry.path) !== entry.tree) { remember(cache, entry.key, false); continue; }
      matching.push(entry);
    }
    if (!matching.length) continue;

    const paths = [...new Set(matching.map((entry) => entry.path))];
    const history = git(repo.path, ['rev-list', '--ancestry-path', '--full-history', `${commit}..${main}`, '--', ...paths]);
    if (history === null) continue;
    const commits = history ? history.split('\n').filter(Boolean) : [];
    if (!commits.length) {
      for (const entry of matching) { remember(cache, entry.key, true); shelved.add(entry.programme); }
      continue;
    }
    if (!commits.every(oid)) continue;

    const alive = new Set(paths);
    let failed = false;
    for (const sha of commits) {
      const trees = treesAt(git, repo, sha, [...alive]);
      if (trees === null) { failed = true; break; }
      for (const path of [...alive]) if (!trees.has(path)) alive.delete(path);
      if (!alive.size) break;
    }
    if (failed) continue;
    for (const entry of matching) {
      const ok = alive.has(entry.path);
      remember(cache, entry.key, ok);
      if (ok) shelved.add(entry.programme);
    }
  }

  return shelved;
}

/** A shelf proves only this exact repository tree, with a directory throughout its ancestry. */
export function shelvedMembership(programme, repo, { env, git }) {
  return shelvedProgrammes([programme], repo, { env, git }).has(programme);
}
