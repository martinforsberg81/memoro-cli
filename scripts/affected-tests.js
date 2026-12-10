#!/usr/bin/env node
/**
 * Repository-owned test planning. The command defaults to the change's own
 * tests: changed tests and one-hop source importers at head, with deleted
 * sources resolved against the base. A changed npm package is a source for
 * tests that import it directly. No pin/data edge or transitive closure.
 * Unclassified paths are reported, never silently treated as explained.
 *
 * --whole-selection retains the wider import/pin/data graph and conservative
 * full-suite fallback. --full lists every tracked test without reading a diff.
 * The exported selectAffected API keeps its historical wide default for callers
 * doing wide measurements; scope: 'change' opts into the merge contract.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const TEST_FILE = /\.test\.(?:js|mjs|cjs)$/u;
const SOURCE_FILE = /\.(?:js|mjs|cjs)$/u;
/** This script, as a path in the repository it measures: the same in any root. */
const SELF = relative(ROOT, fileURLToPath(import.meta.url));

/** Module specifiers, static and dynamic, with a literal path. */
const IMPORTS = [
  /(?:^|[\n;])\s*import\s[\s\S]*?from\s*(['"])([^'"]+)\1/gu,
  /(?:^|[\n;])\s*import\s*(['"])([^'"]+)\1/gu,
  /(?:^|[\n;])\s*export\s[\s\S]*?from\s*(['"])([^'"]+)\1/gu,
  /\bimport\(\s*(['"])([^'"]+)\1\s*\)/gu,
  /\brequire\(\s*(['"])([^'"]+)\1\s*\)/gu,
];

/**
 * A path literal with at least one directory segment. Single names ('index.js')
 * are excluded: across a few thousand files they are ambiguous, and inventing a
 * pin nobody makes is its own kind of wrong answer.
 */
const PIN_TOKEN = /(?:\.{1,2}\/)?(?:[A-Za-z0-9_@.-]+\/)+[A-Za-z0-9_@.-]+\.[A-Za-z0-9]{1,6}/gu;

/** A quoted string that is, or begins with, a tracked directory. */
const DIR_TOKEN = /['"`]((?:[A-Za-z0-9_@.-]+\/)*[A-Za-z0-9_@.-]+)(?:\/[^'"`]*)?['"`]/gu;

/**
 * Where this repository keeps **data** — files a module reads rather than
 * imports, and whose reach is therefore exactly the set of files that name
 * them.
 *
 * This list is the whole of what widened the third edge, and it is a list on
 * purpose. Measured 2026-08-30: 17 of the last 20 merges ran the whole suite,
 * and 51 of the 63 paths that forced them were under `docs/`. The reason was
 * never that a doc is dangerous — it was that the fallback asked "is this
 * source?" instead of "does anything read this?". Every one of those docs is
 * named by the test that checks it, or sits in a directory a module names.
 *
 * What is deliberately **not** here is everything else: `package.json`, the
 * lockfile, `.github/`, a tool config. A manifest changes what every test runs
 * *inside*, so who happens to name it understates its reach by a mile, and the
 * honest answer for one is still the whole suite. Adding a directory here is a
 * claim that a change under it can only reach the files that read it — make it
 * deliberately, or not at all.
 */
const DATA_DIRS = ['docs/', 'canon/', 'changelog.d/', '.claude/', '.mc/'];

function git(root, args, input) {
  return execFileSync('git', args, { cwd: root, input, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
}

function tracked(root) {
  return git(root, ['ls-files', '-z']).split('\0').filter(Boolean);
}

/** What this branch changes against the base, the same set the gate compares. */
function changedAgainst(root, baseRef) {
  const mergeBase = git(root, ['merge-base', baseRef, 'HEAD']).trim();
  const committed = git(root, ['diff', '--no-renames', '--name-only', '-z', `${mergeBase}...HEAD`]).split('\0');
  const working = [
    git(root, ['diff', '--no-renames', '--name-only', '-z']),
    git(root, ['diff', '--cached', '--no-renames', '--name-only', '-z']),
    git(root, ['ls-files', '--others', '--exclude-standard', '-z']),
  ].flatMap(output => output.split('\0'));
  return { mergeBase, paths: [...new Set([...committed, ...working].filter(Boolean))] };
}

/** A specifier resolved to a repo-relative path, or null when it leaves the repo. */
function resolveSpecifier(root, fromFile, specifier) {
  if (!specifier.startsWith('.')) return null;
  const target = resolve(root, dirname(fromFile), specifier);
  const rel = relative(root, target);
  if (rel.startsWith('..')) return null;
  for (const candidate of [rel, `${rel}.js`, join(rel, 'index.js')]) {
    if (existsSync(join(root, candidate))) return candidate;
  }
  return null;
}

function readOr(root, path, fallback = '') {
  try { return readFileSync(join(root, path), 'utf8'); } catch { return fallback; }
}

/** Direct imports of one file, as repo-relative paths. */
function importsOf(root, path, cache) {
  if (cache.has(path)) return cache.get(path);
  const source = readOr(root, path);
  const found = new Set();
  for (const pattern of IMPORTS) {
    pattern.lastIndex = 0;
    for (const match of source.matchAll(pattern)) {
      const target = resolveSpecifier(root, path, match[2]);
      if (target) found.add(target);
    }
  }
  const list = [...found];
  cache.set(path, list);
  return list;
}

/** Every source file a test reaches through imports, transitively. */
function closureOf(root, entry, cache) {
  const seen = new Set();
  const stack = [entry];
  while (stack.length) {
    const path = stack.pop();
    for (const next of importsOf(root, path, cache)) {
      if (seen.has(next)) continue;
      seen.add(next);
      stack.push(next);
    }
  }
  return seen;
}

/** Tracked files a test names as a literal path, minus the ones it imports. */
function pinsOf(root, path, trackedSet, imported) {
  const source = readOr(root, path);
  const pins = new Set();
  for (const token of source.match(PIN_TOKEN) ?? []) {
    for (const candidate of [token.replace(/^\.\//u, ''), relative(root, resolve(root, dirname(path), token))]) {
      if (trackedSet.has(candidate) && !imported.has(candidate)) { pins.add(candidate); break; }
    }
  }
  return pins;
}

/**
 * Tracked directories a file names as a literal — how a *directory* of data is
 * read. `readCanonRole` opens `canon/roles/<kind>.md` with the name built at
 * run time, so no literal ever spells the file; what the source does spell is
 * the directory, and that is the only written-down link between the two.
 *
 * What the literal does *not* say is which of the two things naming a directory
 * means, and the answer differs by a factor of fifty. See `opensFile` and
 * `walksTree` in `selectAffected`, where the two are told apart by depth.
 */
function dirsOf(root, path, dirSet) {
  const source = readOr(root, path);
  const named = new Set();
  for (const [, token] of source.matchAll(DIR_TOKEN)) if (dirSet.has(token)) named.add(token);
  return named;
}

/** Every directory that has a tracked file under it. */
function trackedDirs(all) {
  const dirs = new Set();
  for (const path of all) {
    const parts = path.split('/');
    for (let i = 1; i < parts.length; i += 1) dirs.add(parts.slice(0, i).join('/'));
  }
  return dirs;
}

/** Read base test blobs in one Git process, not one process per test. */
function baseTestSources(root, ref, paths) {
  if (!paths.length) return new Map();
  const output = Buffer.from(git(root, ['cat-file', '--batch'], paths.map(path => `${ref}:${path}\n`).join('')));
  const sources = new Map();
  let offset = 0;
  for (const path of paths) {
    const end = output.indexOf(10, offset);
    const header = output.subarray(offset, end).toString('utf8');
    const match = /^\S+ blob (\d+)$/u.exec(header);
    if (!match) throw new Error(`Cannot read base test ${path}: ${header}`);
    const size = Number(match[1]);
    offset = end + 1;
    sources.set(path, output.subarray(offset, offset + size).toString('utf8'));
    offset += size + 1;
  }
  return sources;
}

/** Changed package sources resolved at the repository root in an npm lockfile. */
function changedRootPackages(root, baseRef) {
  function packageEntries(lockfile) {
    return new Map(Object.entries(JSON.parse(lockfile).packages ?? {})
      .filter(([path, entry]) => /^node_modules\/(?:@[^/]+\/)?[^/]+$/u.test(path) && !entry.link)
      .map(([path, { version, resolved, integrity }]) => [path, JSON.stringify([version, resolved, integrity])]));
  }
  const before = attempt(() => packageEntries(git(root, ['show', `${baseRef}:package-lock.json`])));
  const after = attempt(() => packageEntries(readFileSync(join(root, 'package-lock.json'), 'utf8')));
  if (!before || !after) return new Set();
  return new Set([...new Set([...before.keys(), ...after.keys()])]
    .filter((path) => before.get(path) !== after.get(path)));
}

function npmPackagePath(specifier) {
  return 'node_modules/' + specifier.split('/').slice(0, specifier.startsWith('@') ? 2 : 1).join('/');
}

/** The merge contract: changed tests and one-hop source importers only. */
function selectChange({ root, baseRef, mergeBase, changed, all, testFiles }) {
  const changedSet = new Set(changed);
  const changedPackages = changedSet.has('package-lock.json')
    ? changedRootPackages(root, mergeBase || baseRef)
    : new Set();
  const source = path => SOURCE_FILE.test(path) && !TEST_FILE.test(path);
  const deleted = changed.filter(path => source(path) && !existsSync(join(root, path)));
  const before = deleted.length ? (mergeBase || git(root, ['merge-base', baseRef, 'HEAD']).trim()) : null;
  const oldFiles = before ? git(root, ['ls-tree', '-r', '--name-only', '-z', before]).split('\0').filter(Boolean) : [];
  const oldTests = oldFiles.filter(path => TEST_FILE.test(path));
  const oldSources = before ? baseTestSources(root, before, oldTests) : new Map();
  const selectedBy = {};
  const imports = (test, text, known, packages = null) => {
    const found = new Set();
    for (const pattern of IMPORTS) {
      pattern.lastIndex = 0;
      for (const match of text.matchAll(pattern)) {
        const specifier = match[2];
        if (!specifier.startsWith('.')) {
          if (packages) {
            const path = npmPackagePath(specifier);
            if (packages.has(path)) found.add(path);
          }
          continue;
        }
        const path = relative(root, resolve(root, dirname(test), specifier));
        if (path.startsWith('..')) continue;
        const target = [path, `${path}.js`, `${path}.mjs`, `${path}.cjs`, join(path, 'index.js')].find(p => known.has(p));
        if (target) found.add(target);
      }
    }
    return found;
  };
  const known = new Set(all);
  const oldKnown = new Set(oldFiles);
  for (const test of testFiles.filter(path => existsSync(join(root, path)))) {
    const reasons = changedSet.has(test) ? ['changed-test-file'] : [];
    for (const path of imports(test, readOr(root, test), known, changedPackages)) {
      if (changedPackages.has(path) || (changedSet.has(path) && source(path))) reasons.push(`imports:${path}`);
    }
    if (oldSources.has(test)) {
      for (const path of imports(test, oldSources.get(test), oldKnown)) {
        if (deleted.includes(path)) reasons.push(`base-imports:${path}`);
      }
    }
    if (reasons.length) selectedBy[test] = reasons;
  }
  // Classification still reports uncertainty, but never widens a change into
  // the estate. Documents/configuration are not source modules or test files.
  const unexplained = changed.filter(path => {
    if (DATA_DIRS.some(prefix => path.startsWith(prefix)) || /^(?:README|AGENTS|CLAUDE)\.md$/u.test(path)) return false;
    return !SOURCE_FILE.test(path) || !['src/', 'scripts/', 'tests/'].some(prefix => path.startsWith(prefix));
  });
  return { files: Object.keys(selectedBy).sort(), why: {
    reason: 'change', base_ref: baseRef, merge_base: mergeBase, changed: changed.length,
    test_files: testFiles.length, selected_by: selectedBy, unexplained,
  } };
}

export function selectAffected({ baseRef = 'origin/main', changedPaths = [], root = ROOT, scope = 'whole' } = {}) {
  const all = scope === 'change'
    ? [...new Set([...tracked(root), ...git(root, ['ls-files', '--others', '--exclude-standard', '-z']).split('\0').filter(Boolean)])]
    : tracked(root);
  const trackedSet = new Set(all);
  const testFiles = all.filter((path) => TEST_FILE.test(path));
  // `--changed-path`, as memoro's `ci.mjs --list` takes it: the paths are named,
  // not read off the diff — `mc gate`'s incremental run asks what changed
  // since its last red tree, which no base ref describes.
  const { mergeBase, paths: changed } = changedPaths.length
    ? { mergeBase: null, paths: [...new Set(changedPaths)] }
    : changedAgainst(root, baseRef);
  const changedSet = new Set(changed);
  if (scope === 'change') return selectChange({ root, baseRef, mergeBase, changed, all, testFiles });
  if (scope !== 'whole') throw new Error(`Unknown selection scope: ${scope}`);
  // What a literal may name. `ls-files` no longer lists a path the change
  // deleted, but a module that spells one is still its reader — and that
  // deletion is precisely what breaks it. Indexing pins against the tracked
  // set alone drops the edge, and a deleted file then looks unread for a
  // reason that is about bookkeeping rather than about the code.
  const nameable = new Set([...all, ...changed]);

  // Who reads what, computed once: every tracked module's literal file and
  // directory references. This is the third edge, and it is the only one that
  // can see a data file at all — nothing imports `canon/roles/brief.md`, and
  // nothing ever will.
  const dirSet = trackedDirs([...nameable]);
  const namesFile = new Map();
  const namesDir = new Map();
  // Every module but this one. `DATA_DIRS` above spells `docs/` and `canon/`
  // as *classifications*, not as places this script opens — and counting them
  // would make this file a reader of every document in the repository, so no
  // doc could ever be unexplained and the fallback would never fire again. It
  // is the one file here whose path literals are about paths rather than to
  // them; a second such file would silently narrow a selection, which is the
  // direction that matters.
  for (const file of all.filter((path) => SOURCE_FILE.test(path) && path !== SELF)) {
    for (const pin of pinsOf(root, file, nameable, new Set())) {
      if (!namesFile.has(pin)) namesFile.set(pin, new Set());
      namesFile.get(pin).add(file);
    }
    for (const dir of dirsOf(root, file, dirSet)) {
      if (!namesDir.has(dir)) namesDir.set(dir, new Set());
      namesDir.get(dir).add(file);
    }
  }

  /**
   * The modules that **open this file**: ones naming it outright, and ones
   * naming the directory it sits directly in. That second case is the one
   * `dirsOf` exists for — `canon/roles/${kind}.md` is a join away from a
   * literal, and a module that does that join opens the file on behalf of
   * everything that calls it. So this edge travels the import graph, exactly
   * like a pin.
   */
  const opensFile = (path) => {
    const readers = new Set(namesFile.get(path) ?? []);
    const parent = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : null;
    if (parent !== null) for (const reader of namesDir.get(parent) ?? []) readers.add(reader);
    return readers;
  };

  /**
   * The files that **walk a tree** this path is somewhere under, at any depth.
   *
   * A different fact, and it must not travel the same way. `src/mc/run.js`
   * spells `docs/project/` to build a plan's path; measured 2026-08-30, one new
   * document two levels below it selected 57 of this repository's 250 test
   * files, every one of them for the same reason — they import `run.js`, or
   * import something that does. None of them reads that document. Walking a
   * tree gives a caller no dependency on any one file in it, so this edge stops
   * at whoever spelled the directory: a test that scans `docs/project` selects,
   * and a test that merely reaches a module which builds paths under it does
   * not.
   */
  const walksTree = (path) => {
    const readers = new Set();
    const parts = path.split('/');
    // From two segments up. A one-segment literal — `'docs'`, `'src'` — is a
    // segment handed to `join()` far more often than a tree anybody reads, the
    // same ambiguity `PIN_TOKEN` refuses for `'index.js'`; and claiming a tree
    // from one hands its author every file in the repository underneath it.
    // `opensFile` still honours it, because there the reach is one directory's
    // own files and `changelog.d/<entry>.md` is exactly that shape.
    for (let i = 2; i < parts.length; i += 1) {
      for (const reader of namesDir.get(parts.slice(0, i).join('/')) ?? []) readers.add(reader);
    }
    return readers;
  };

  /** Anything that reads this path at all, either way — the fail-closed question. */
  const readersOf = (path) => new Set([...opensFile(path), ...walksTree(path)]);

  /**
   * This path is not in the tree any more — deleted by the change, whether the
   * deletion is committed or still only in the working tree. Asked of the tree
   * rather than of git's rename/delete bookkeeping, because that is the fact
   * the rule below needs: nothing can read what is not there.
   */
  const gone = (path) => !trackedSet.has(path) && !existsSync(join(root, path));

  // Anything the three edges cannot explain. A manifest, a lockfile, a
  // workflow, a config: real changes whose reach is not written down anywhere
  // this script can read, so it stops claiming to know and runs everything.
  // Data under `DATA_DIRS` is the exception, and only while something names it:
  // a doc nothing reads at all is still an unanswered question, not an inert
  // one.
  const unexplained = changed.filter((path) => {
    if (SOURCE_FILE.test(path)
      && (path.startsWith('src/') || path.startsWith('tests/') || path.startsWith('scripts/'))) {
      // A deleted source can break an importer even when its spelling cannot
      // be recovered as a text pin (for example, an extensionless import in a
      // wrapper). Without a parser or the old file contents, the safe answer
      // is the whole suite rather than an empty affected set.
      return gone(path);
    }
    if (DATA_DIRS.some((dir) => path.startsWith(dir)) && readersOf(path).size > 0) return false;
    // A file that is **gone**, and that nothing names. The fallback above asks
    // "does anything read this?" and treats no answer as no knowledge — right
    // for a file that is still there, because the reader may be an edge this
    // script cannot see. A deletion is the one case where the empty answer is
    // the whole answer: there is nothing left to read, and no reader to break.
    // Scoped to non-source on purpose. A deleted module *can* break its
    // importers, and would look unread here for the wrong reason — the import
    // edges resolve against files that exist, so a deleted one has no readers
    // by construction. Data has no such edge to lose.
    if (gone(path) && readersOf(path).size === 0) return false;
    return true;
  });

  if (unexplained.length > 0) {
    return {
      files: testFiles,
      why: {
        reason: 'full-suite',
        base_ref: baseRef,
        merge_base: mergeBase,
        changed: changed.length,
        unexplained,
        note: 'a changed path is not source this script can trace, so the whole suite runs',
      },
    };
  }

  const cache = new Map();
  const selected = new Set();
  const because = {};
  for (const test of testFiles) {
    const reasons = [];
    if (changedSet.has(test)) reasons.push('changed-test-file');
    const imported = closureOf(root, test, cache);
    const hitImports = [...imported].filter((path) => changedSet.has(path));
    if (hitImports.length) reasons.push(`imports:${hitImports.slice(0, 3).join(',')}`);
    const hitPins = [...pinsOf(root, test, nameable, imported)].filter((path) => changedSet.has(path));
    if (hitPins.length) reasons.push(`pins:${hitPins.slice(0, 3).join(',')}`);
    // Data the test never names itself, but something in its closure opens:
    // `canon/roles/brief.md` is opened by `src/mc/commands/brief.js`, so every
    // test that reaches that module reaches the file too. A tree the test
    // itself walks counts as well — and a tree something in its closure walks
    // does not, which is the whole of the difference between 57 files and 3.
    const reach = new Set([test, ...imported]);
    const hitData = changed.filter((path) => !SOURCE_FILE.test(path)
      && ([...opensFile(path)].some((reader) => reach.has(reader)) || walksTree(path).has(test)));
    if (hitData.length) reasons.push(`reads:${hitData.slice(0, 3).join(',')}`);
    if (reasons.length) { selected.add(test); because[test] = reasons; }
  }

  return {
    files: [...selected].sort(),
    why: {
      reason: 'affected',
      base_ref: baseRef,
      merge_base: mergeBase,
      changed: changed.length,
      test_files: testFiles.length,
      selected_by: because,
    },
  };
}

/**
 * The command: `argv` without node and the script, the answer on `stdout`.
 * `root` is the repository it measures, this script's own by default; a test
 * names its fixture's, and runs it in its own process.
 */
export function main(argv, { root = ROOT, stdout = process.stdout } = {}) {
  if (argv.includes('--full')) {
    stdout.write(`${JSON.stringify({ files: tracked(root).filter(path => TEST_FILE.test(path)).sort(), commands: [], why: { reason: 'full-suite' } })}\n`);
    return 0;
  }
  const baseIndex = argv.indexOf('--base-ref');
  const baseRef = baseIndex >= 0 ? argv[baseIndex + 1] : 'origin/main';
  const changedPaths = argv.flatMap((word, index) => (word === '--changed-path' && argv[index + 1] ? [argv[index + 1].replace(/^\.\//u, '')] : []));
  const scope = argv.includes('--whole-selection') ? 'whole' : 'change';
  const result = selectAffected({ baseRef, changedPaths, root, scope });
  if (argv.includes('--why')) {
    stdout.write(`${result.why.reason === 'full-suite'
      ? `the whole suite: ${result.why.unexplained.length} changed path(s) this script cannot trace — ${result.why.unexplained.slice(0, 5).join(', ')}`
      : `${result.files.length} of ${result.why.test_files} test files, from ${result.why.changed} changed path(s)`}\n`);
    if (result.why.reason === 'change' && result.why.unexplained.length) {
      stdout.write(`unclassified paths (not widened to the suite): ${result.why.unexplained.join(', ')}\n`);
    }
    for (const [file, reasons] of Object.entries(result.why.selected_by ?? {})) {
      stdout.write(`  ${file} — ${reasons.join('; ')}\n`);
    }
    return 0;
  }
  stdout.write(`${JSON.stringify(result)}\n`);
  return 0;
}

// Through `realpathSync`, because macOS hands out `/var/...` for a directory
// whose real path is `/private/var/...`: comparing the two as written makes
// this script a silent no-op anywhere under a temporary directory, which is
// exactly where its own tests run it.
const invokedAs = process.argv[1] ? attempt(() => realpathSync(process.argv[1])) : null;
const selfPath = attempt(() => realpathSync(fileURLToPath(import.meta.url)));
if (invokedAs && selfPath && invokedAs === selfPath) {
  process.exit(main(process.argv.slice(2)));
}

function attempt(fn) {
  try { return fn(); } catch { return null; }
}
