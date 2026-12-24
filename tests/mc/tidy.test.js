import { cwdsOfUser } from '../../src/mc/standing.js';
/**
 * `mc tidy` (tidy.js): one list, written first, decided purely, and each
 * entry asked again at removal.
 *
 * 2026-09-26: an ad-hoc loop meant to remove orphaned transcripts deleted
 * nearly all of `~/.claude/projects`, `memory/` included. These tests are
 * mostly about what survives.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs, {
  chmodSync, existsSync, linkSync, lstatSync, lutimesSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync,
  truncateSync, unlinkSync, utimesSync, writeFileSync,
} from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { gzipSync } from 'node:zlib';

import { parseArgs as parseTidyArgs, realDisk, tidyCommand } from '../../src/mc/commands/tidy.js';
import { runBackup } from '../../src/mc/backup.js';
import { useGitRunner } from '../../src/mc/git.js';
import { setLogPath } from '../../src/mc/logger.js';
import { clockTime, diskSummary } from '../../src/mc/disk-pressure.js';
import { goalJson } from './_helpers/goal-file.js';
import { addGoalWorktree } from '../../src/mc/goals.js';
import { repoFileSlug } from '../../src/mc/repo-snapshot.js';
import { defaultRepos } from '../../src/mc/repos.js';
import { createExport } from '../../src/mc/scratch.js';
import { blobId as gitBlobId, gitModel } from './_helpers/git-model.js';
import { codeRepository, gitOk as g, stateTransport } from './_helpers/backup-git.js';
import { fakeGitModel } from '../_fake-git-default.mjs';
import { openFilesIn, openFilesReader } from '../../src/mc/standing.js';
import { releaseWorktree } from '../../src/mc/work-area.js';
import {
  LIST_KEEP, PROGRAMME_TRANSCRIPT_KEEP_MS, applyTidy, areaOf, gatherTidyFacts, openFilesAmong, orphanSlug, outsideRoots, runTidy,
  staleGateCacheEntry, tidyPlan, tidyRoots,
} from '../../src/mc/tidy.js';

setLogPath(join(mkdtempSync(join(tmpdir(), 'mc-tidy-log-')), 'mc.log'));

const NOW = Date.parse('2026-10-12T12:00:00Z');
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const OLD = NOW - 30 * DAY;
const RECENT = NOW - 2 * DAY;
const ROOT = '/w';
const ID = (n) => `3f9d2c81-0000-4000-8000-${String(n).padStart(12, '0')}`;

function facts(parts = {}) {
  return { now: NOW, work_root: ROOT, projects_root: '/c/projects', transcripts: [], leftovers: [], ...parts };
}
const transcript = (n, over = {}) => ({
  path: `/c/projects/-p/${ID(n)}.jsonl`, id: ID(n), cwd: '/elsewhere', cwd_exists: true, mtime_ms: OLD, bytes: 10, ...over,
});
const paths = (items) => items.map((item) => item.path);
const keptOf = (list, path) => list.kept.find((item) => item.path === path);
const ruled = (list, rule) => list.targets.filter((item) => item.rule === rule);

describe('tidyPlan — loose transcripts (L), first match wins', () => {
  it('T1: no cwd is kept, quietly', () => {
    const plan = tidyPlan(facts({ transcripts: [transcript(1, { cwd: null, cwd_exists: null })] }));
    assert.deepEqual(plan.targets, []);
    assert.equal(plan.kept[0].rule, 'T1');
  });
  it('T2: touched within --days is kept, even when its directory is gone; --days decides', () => {
    const one = transcript(1, { cwd: '/gone', cwd_exists: false, mtime_ms: RECENT });
    assert.equal(tidyPlan(facts({ transcripts: [one] })).kept[0].rule, 'T2');
    assert.equal(tidyPlan(facts({ transcripts: [one] }), { days: 1 }).targets.length, 1);
  });
  it('T3: an old transcript whose directory is gone goes; one that could not be stat-ed is kept', () => {
    const plan = tidyPlan(facts({ transcripts: [transcript(1, { cwd: '/gone', cwd_exists: false }), transcript(2, { cwd: '/x', cwd_exists: null })] }));
    assert.deepEqual(plan.targets.map((item) => [item.rule, item.kind, item.why]), [['T3', 'transcript', 'its directory is gone']]);
    assert.equal(keptOf(plan, transcript(2).path).rule, 'error');
    assert.match(keptOf(plan, transcript(2).path).why, /^error: could not tell/u);
  });
  it('T4: inside the work root, every one but the area\'s latest goes', () => {
    const plan = tidyPlan(facts({
      transcripts: [
        transcript(1, { cwd: `${ROOT}/work/a/repo`, mtime_ms: OLD }),
        transcript(2, { cwd: `${ROOT}/work/a`, mtime_ms: OLD - DAY }),
        transcript(3, { cwd: `${ROOT}/work/a/repo/src`, mtime_ms: OLD - 2 * DAY }),
      ],
    }));
    assert.deepEqual(paths(plan.targets).sort(), [transcript(2).path, transcript(3).path]);
    assert.equal(plan.targets[0].why, 'older than 14 days and not work/a\'s latest');
    assert.equal(keptOf(plan, transcript(1).path).rule, 'T4');
    assert.equal(areaOf(`${ROOT}/plan/mc/x`, ROOT), 'plan/mc');
    assert.equal(areaOf(`${ROOT}/step/p/memoro`, ROOT), 'step/p');
    assert.equal(areaOf(`${ROOT}/legacy/memoro`, ROOT), 'legacy');
    assert.equal(areaOf(`${ROOT}/work`, ROOT), null);
    assert.equal(areaOf(ROOT, ROOT), null);
    assert.equal(areaOf(`${ROOT}-other/x`, ROOT), null);
  });
  it('T5: an old transcript outside the work root whose directory exists is kept', () => {
    assert.equal(tidyPlan(facts({ transcripts: [transcript(1, { cwd: '/Users/x' })] })).kept[0].rule, 'T5');
  });
  it('an error reading a transcript keeps it with the error', () => {
    const plan = tidyPlan(facts({ transcripts: [transcript(1, { error: 'EACCES', cwd: '/gone', cwd_exists: false })] }));
    assert.deepEqual(plan.targets, []);
    assert.deepEqual(plan.kept[0], { path: transcript(1).path, rule: 'error', why: 'error: EACCES' });
  });
  it('an old <uuid>/ with no transcript goes; a recent one or one that errored stays', () => {
    const plan = tidyPlan(facts({
      leftovers: [
        { path: `/c/projects/-p/${ID(1)}`, newest_ms: OLD, bytes: 3 },
        { path: `/c/projects/-p/${ID(2)}`, newest_ms: RECENT, bytes: 3 },
        { path: `/c/projects/-p/${ID(3)}`, error: 'EACCES' },
      ],
    }));
    assert.deepEqual(plan.targets.map((item) => [item.path, item.kind]), [[`/c/projects/-p/${ID(1)}`, 'leftover']]);
    assert.equal(keptOf(plan, `/c/projects/-p/${ID(3)}`).rule, 'error');
  });
});

describe('--days', () => {
  it('mc tidy takes 14 by default, a whole number, at least 1, and no name', () => {
    for (const [parse, head] of [[parseTidyArgs, []]]) {
      assert.equal(parse([...head]).days, 14);
      assert.equal(parse([...head, '--days', '3']).days, 3);
      assert.ok(parse([...head, '--days', '0']).error);
      assert.ok(parse([...head, '--days', 'x']).error);
      assert.ok(parse([...head, 'name']).error);
    }
    assert.equal(parseTidyArgs(['--apply', '--json']).apply, true);
    assert.equal(parseTidyArgs(['--apply', '--json']).json, true);
  });
});

/* ---------------------------------------------------------- filesystem */

/**
 * A temp home: the work root, `~/.claude`, and `MC_REPOS_HOME` with both
 * repositories. git is faked: it lists each repository's worktrees and names
 * the repository that owns a compare tree.
 */
function machine() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'mc-tidy-')));
  const work = join(home, 'mc');
  const claude = join(home, 'claude');
  const projects = join(claude, 'projects');
  const reposHome = join(home, 'repos');
  for (const dir of [work, projects, join(reposHome, 'memoro'), join(reposHome, 'memoro-cli')]) mkdirSync(dir, { recursive: true });
  const env = { ...process.env, HOME: home, MC_WORK_ROOT: work, CLAUDE_CONFIG_DIR: claude, CODEX_HOME: join(home, 'codex'), MC_REPOS_HOME: reposHome, MC_HOME: join(home, 'mchome') };
  const worktrees = { memoro: [], 'memoro-cli': [] };
  const nameOf = (cwd) => (cwd.endsWith('memoro-cli') ? 'memoro-cli' : 'memoro');
  const m = {
    home, work, projects, env, worktrees,
    worktreeState: {},
    cwds: [{ pid: 1, cwd: '/' }],
    released: [],
    pruned: [],
    fetches: [],
    fetchFails: false,
  };
  m.write = (path, text = 'x', at = OLD) => {
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, text);
    utimesSync(path, new Date(at), new Date(at));
  };
  m.head = (cwd) => `${JSON.stringify({ type: 'user', cwd, message: { content: 'hi' } })}\n`;
  m.git = (cwd, args) => {
    if (args[0] === 'worktree') return [cwd, ...worktrees[nameOf(cwd)]].map((path) => `worktree ${path}\nHEAD abc\n`).join('\n');
    if (args[0] === 'rev-parse' && args.includes('--git-common-dir')) return `${join(reposHome, 'memoro')}/.git\n`;
    return null;
  };
  m.inspect = (path, name) => ({
    is_git: true, path, repo: name, branch: name, git_common_dir: '/fake/.git',
    uncommitted: 0, unmerged_commits: 0, landed: 'landed', ...m.worktreeState[name],
  });
  m.doors = (over = {}) => ({
    env, now: NOW, git: m.git, cwds: () => m.cwds, inspect: m.inspect, pullAtTip: () => null, command: () => 'claude',
    filesOpen: (paths) => new Map(paths.map((path) => [path, []])),
    release: (wt) => { m.released.push(wt.path); rmSync(wt.path, { recursive: true }); return true; },
    removeWorktree: (owner, path) => { m.released.push(path); rmSync(path, { recursive: true }); return true; },
    prune: (repoPaths) => { m.pruned.push(...repoPaths); },
    ...over,
  });
  m.cleanup = () => rmSync(home, { recursive: true, force: true });
  return m;
}

/**
 * A dry run writes the list; the apply then runs `use` once, after the list is
 * written and before the first target's turn, as work the runner starts beside
 * a cleanup would. `refused` is what stayed, each path with why.
 */
function usedBeforeItsTurn(doors, use) {
  let used = false;
  const { list, outcome } = runTidy({ openIn: () => [], ...doors, apply: true, progress: ({ phase }) => {
    if (phase !== 'removing' || used) return;
    used = true;
    use();
  } });
  const refused = Object.fromEntries(outcome.applied.filter((item) => !item.ok).map((item) => [item.path, item.why]));
  return { list, outcome, refused };
}

/** A goal of programme `programme` in layout 2, with its GOAL.json at `stage` and `status`. */
function goal(m, name, stage = 'build', { programme = 'mc', status = 'ready', text = null } = {}) {
  m.write(join(m.work, 'programs', programme, 'goals', name, 'GOAL.json'), text ?? goalJson({ stage, status }), NOW);
}

describe('(G) planning transcripts', () => {
  it('the newest of a directory stays at any age, and so does anything within 72 hours; memory/ is never listed', () => {
    const m = machine();
    try {
      assert.equal(PROGRAMME_TRANSCRIPT_KEEP_MS, 72 * HOUR);
      const mc = join(m.work, 'plan', 'mc');
      const staff = join(m.work, 'plan', 'staff');
      mkdirSync(mc, { recursive: true });
      mkdirSync(staff, { recursive: true });
      const one = join(m.projects, '-mc-plan-mc');
      const two = join(m.projects, '-mc-plan-staff');
      m.write(join(one, `${ID(1)}.jsonl`), m.head(mc), NOW - 5 * DAY);
      m.write(join(two, `${ID(2)}.jsonl`), m.head(staff), NOW - 10 * HOUR);
      m.write(join(two, `${ID(3)}.jsonl`), m.head(staff), NOW - 4 * DAY);
      m.write(join(two, `${ID(4)}.jsonl`), m.head(staff), NOW - 4 * DAY - HOUR);
      m.write(join(two, 'memory', 'MEMORY.md'), '# memory', OLD);
      const { list } = runTidy(m.doors());
      assert.deepEqual(paths(ruled(list, 'G')).sort(), [join(two, `${ID(3)}.jsonl`), join(two, `${ID(4)}.jsonl`)]);
      assert.equal(keptOf(list, join(one, `${ID(1)}.jsonl`)).why, 'the newest of its directory');
      assert.equal(keptOf(list, join(two, `${ID(2)}.jsonl`)).rule, 'G');
      const all = [...list.targets, ...list.kept].map((item) => item.path);
      assert.ok(!all.some((path) => path.includes('memory')), 'memory/ is never read');
    } finally { m.cleanup(); }
  });

  it('put to use before its turn, a transcript or its leftover stays: the newest left, its directory back, its transcript back', () => {
    const m = machine();
    try {
      const staff = join(m.work, 'plan', 'staff');
      mkdirSync(staff, { recursive: true });
      const two = join(m.projects, '-mc-plan-staff');
      m.write(join(two, `${ID(2)}.jsonl`), m.head(staff), NOW - 10 * HOUR);
      m.write(join(two, `${ID(3)}.jsonl`), m.head(staff), NOW - 4 * DAY);
      const gone = join(m.home, 'gone');
      const loose = join(m.projects, '-gone', `${ID(5)}.jsonl`);
      m.write(loose, m.head(gone), OLD);
      const leftover = join(m.projects, '-left', ID(6));
      m.write(join(leftover, 'tool.txt'), 'x', OLD);
      utimesSync(leftover, new Date(OLD), new Date(OLD));
      const { refused } = usedBeforeItsTurn(m.doors(), () => {
        rmSync(join(two, `${ID(2)}.jsonl`));
        mkdirSync(gone);
        writeFileSync(`${leftover}.jsonl`, m.head(gone));
      });
      assert.deepEqual(refused, {
        [join(two, `${ID(3)}.jsonl`)]: 're-check: it is now the newest beside it',
        [loose]: 're-check: its directory is back',
        [leftover]: 're-check: a transcript is beside it again',
      });
      for (const path of Object.keys(refused)) assert.ok(existsSync(path), path);
    } finally { m.cleanup(); }
  });
});

/** How often each path was asked about while `run` ran. */
function lookedAt(t, run) {
  const real = fs.lstatSync;
  const looks = new Map();
  const mock = t.mock.method(fs, 'lstatSync', (path, options) => {
    looks.set(path, (looks.get(path) || 0) + 1);
    return real(path, options);
  });
  syncBuiltinESMExports();
  try { return { result: run(), looks }; } finally { mock.mock.restore(); syncBuiltinESMExports(); }
}

/** `inspect` and `pullAtTip` that note, in `asked`, each checkout git and GitHub are asked about. */
function askedOf(m, inspect = m.inspect) {
  const asked = [];
  return { asked, doors: {
    inspect: (path, name) => { asked.push(`git ${path}`); return inspect(path, name); },
    pullAtTip: (wt) => { asked.push(`GitHub ${wt.path}`); return null; },
  } };
}

/** A planning area of programme mc, its own checkouts, three extra worktrees, and a work area. */
function planArea(m) {
  const area = join(m.work, 'plan', 'mc');
  for (const name of ['memoro', 'memoro-cli', 'wt-a', 'wt-b', 'wt-c']) m.write(join(area, name, '.git'), 'gitdir: /fake');
  m.write(join(m.work, 'work', 'x', 'memoro', '.git'), 'gitdir: /fake');
  m.worktreeState['wt-b'] = { uncommitted: 2 };
  m.cwds = [{ pid: 1, cwd: '/' }, { pid: 4242, cwd: join(area, 'wt-c', 'src') }];
  return area;
}

describe('(X), (W), (S) and (R): areas and worktrees', () => {
  it('a merged clean worktree goes; dirty, in use, a checkout and a work area stay', () => {
    const m = machine();
    try {
      const area = planArea(m);
      m.worktrees.memoro.push('/private/tmp/claude-501/agent-1');
      const { list } = runTidy(m.doors());
      assert.deepEqual(list.targets.map((item) => [item.path, item.kind, item.rule]), [[join(area, 'wt-a'), 'plan-worktree', 'X']]);
      assert.equal(keptOf(list, join(area, 'wt-b')).why, '2 uncommitted');
      assert.equal(keptOf(list, join(area, 'wt-c')).why, 'in use by claude');
      assert.equal(keptOf(list, join(area, 'memoro')).rule, 'plan-checkout');
      assert.equal(keptOf(list, join(area, 'memoro-cli')).rule, 'plan-checkout');
      // The runner's run is no person's: a retired workarea that could go is listed and kept.
      assert.equal(keptOf(list, join(m.work, 'work', 'x')).rule, 'W');
      assert.match(keptOf(list, join(m.work, 'work', 'x')).why, /only a person's mc tidy --apply removes one/u);
      assert.equal(keptOf(list, '/private/tmp/claude-501/agent-1').rule, 'foreign-worktree');
    } finally { m.cleanup(); }
  });

  it('git is not asked about a plan worktree in use, and only the one that goes is weighed', (t) => {
    const m = machine();
    try {
      const area = planArea(m);
      for (const name of ['wt-a', 'wt-b', 'wt-c']) m.write(join(area, name, 'src', 'deep.js'), 'x'.repeat(100));
      const { asked, doors } = askedOf(m);
      const { result, looks } = lookedAt(t, () => runTidy(m.doors(doors)));
      assert.deepEqual(asked.filter((line) => line.includes('/wt-')), [`git ${join(area, 'wt-a')}`, `git ${join(area, 'wt-b')}`]);
      assert.equal(keptOf(result.list, join(area, 'wt-c')).why, 'in use by claude');
      assert.deepEqual(['wt-a', 'wt-b', 'wt-c'].filter((name) => looks.has(join(area, name, 'src', 'deep.js'))), ['wt-a']);
      assert.ok(result.list.targets.find((item) => item.path === join(area, 'wt-a')).bytes >= 100);
    } finally { m.cleanup(); }
  });

  it('an lsof that throws keeps every plan worktree', () => {
    const m = machine();
    try {
      const area = planArea(m);
      const { list } = runTidy(m.doors({ cwds: () => { throw new Error('lsof: not found'); } }));
      assert.deepEqual(ruled(list, 'X'), []);
      for (const name of ['wt-a', 'wt-b', 'wt-c']) assert.equal(keptOf(list, join(area, name)).rule, 'error');
    } finally { m.cleanup(); }
  });

  it('the apply removes the worktree through git, prunes both repositories, and leaves the rest', () => {
    const m = machine();
    try {
      const area = planArea(m);
      const { outcome } = runTidy({ ...m.doors(), apply: true });
      assert.deepEqual(m.released, [join(area, 'wt-a')]);
      assert.deepEqual(m.pruned, [join(m.home, 'repos', 'memoro'), join(m.home, 'repos', 'memoro-cli')]);
      assert.deepEqual({ removed: outcome.removed, kept: outcome.kept }, { removed: 1, kept: 0 });
      for (const name of ['memoro', 'memoro-cli', 'wt-b', 'wt-c']) assert.ok(existsSync(join(area, name)));
      assert.ok(existsSync(join(m.work, 'work', 'x', 'memoro')));
    } finally { m.cleanup(); }
  });

  it('put to use before its turn, a plan worktree stays: a process stands in it', () => {
    const m = machine();
    try {
      const area = planArea(m);
      const { refused } = usedBeforeItsTurn(m.doors(), () => { m.cwds.push({ pid: 99, cwd: join(area, 'wt-a', 'src') }); });
      assert.deepEqual(refused, { [join(area, 'wt-a')]: 're-check: process 99 stands in it' });
      assert.deepEqual(m.released, []);
    } finally { m.cleanup(); }
  });
});

/**
 * What is left under `~/mc/work/` after the workareas were retired: one that
 * may go, and one of each reason to stay. `inspect` answers per path, so each
 * area's checkout says its own thing.
 */
function retiredAreas(m) {
  const at = (name, repo = 'memoro') => join(m.work, 'work', name, repo);
  for (const name of ['landed', 'dirty', 'ahead', 'notes', 'busy']) m.write(join(at(name), '.git'), 'gitdir: /fake');
  m.write(join(m.work, 'work', 'landed', '.mc.json'), '{}');
  m.write(join(m.work, 'work', 'notes', 'notes.md'), 'mine');
  m.cwds = [{ pid: 1, cwd: '/' }, { pid: 77, cwd: join(m.work, 'work', 'busy') }];
  const state = { [at('dirty')]: { uncommitted: 3 }, [at('ahead')]: { unmerged_commits: 2, landed: 'ahead' } };
  const inspect = (path, name) => ({ ...m.inspect(path, name), ...state[path] });
  return { at, inspect };
}

describe('(U) a step area left from the retired project steps', () => {
  it('is listed with its verdict, and only a person\'s apply removes one', () => {
    const m = machine();
    try {
      for (const name of ['orphan', 'dirty-orphan']) m.write(join(m.work, 'step', name, 'memoro-cli', '.git'), 'gitdir: /fake');
      const dirty = join(m.work, 'step', 'dirty-orphan', 'memoro-cli');
      const inspect = (path, name) => ({ ...m.inspect(path, name), ...(path === dirty ? { uncommitted: 1 } : {}) });
      const { list } = runTidy(m.doors({ inspect, person: true }));
      assert.deepEqual(ruled(list, 'U').map((item) => [item.path, item.kind, item.why]),
        [[join(m.work, 'step', 'orphan'), 'orphan-step-area', 'a step area left from the retired project steps: memoro-cli landed with nothing uncommitted']]);
      assert.equal(keptOf(list, join(m.work, 'step', 'dirty-orphan')).why, 'a step area left from the retired project steps; memoro-cli: 1 uncommitted');
      // The runner's apply takes none of them.
      const runner = runTidy({ ...m.doors({ inspect }), apply: true });
      assert.deepEqual(ruled(runner.list, 'U'), []);
      assert.ok(existsSync(join(m.work, 'step', 'orphan', 'memoro-cli')));
      const person = runTidy({ ...m.doors({ inspect }), person: true, apply: true });
      assert.deepEqual(person.outcome.applied.map((item) => [item.path, item.ok]), [[join(m.work, 'step', 'orphan'), true]]);
      assert.equal(existsSync(join(m.work, 'step', 'orphan')), false);
    } finally { m.cleanup(); }
  });

  it('put to use before its turn, it stays: a process stands in it', () => {
    const m = machine();
    try {
      const orphan = join(m.work, 'step', 'orphan');
      m.write(join(orphan, 'memoro-cli', '.git'), 'gitdir: /fake');
      const { refused } = usedBeforeItsTurn({ ...m.doors(), person: true }, () => { m.cwds.push({ pid: 99, cwd: orphan }); });
      assert.deepEqual(refused, { [orphan]: 're-check: process 99 stands in it' });
      assert.ok(existsSync(join(orphan, 'memoro-cli')));
    } finally { m.cleanup(); }
  });
});

describe('(W) what is left under ~/mc/work/', () => {
  it('without --apply lists every one, says why each stays or goes, and removes nothing', () => {
    const m = machine();
    try {
      const { at, inspect } = retiredAreas(m);
      const { list, outcome } = runTidy(m.doors({ inspect, person: true }));
      assert.equal(outcome, null);
      const area = (name) => join(m.work, 'work', name);
      assert.deepEqual(ruled(list, 'W').map((item) => [item.path, item.kind]), [[area('landed'), 'work-area']]);
      assert.equal(list.targets.find((item) => item.rule === 'W').why, 'a retired workarea: memoro landed with nothing uncommitted');
      assert.equal(keptOf(list, area('dirty')).why, 'memoro: 3 uncommitted');
      assert.equal(keptOf(list, area('ahead')).why, 'memoro: 2 commits main lacks');
      assert.equal(keptOf(list, area('notes')).why, 'it holds more than checkouts: notes.md');
      assert.equal(keptOf(list, area('busy')).why, 'process 77 stands in it');
      for (const name of ['landed', 'dirty', 'ahead', 'notes', 'busy']) {
        assert.equal(keptOf(list, area(name))?.rule ?? 'W', 'W', `${name} is listed under W`);
        assert.ok(existsSync(at(name)), `${name} is still there`);
      }
      assert.deepEqual(m.released, []);
    } finally { m.cleanup(); }
  });

  it('git is asked only of an area nobody stands in that holds nothing but checkouts, and only one that goes is weighed', (t) => {
    const m = machine();
    try {
      const { at, inspect } = retiredAreas(m);
      const deep = join(at('landed'), 'src', 'deep.js');
      m.write(deep, 'x'.repeat(100));
      const { asked, doors } = askedOf(m, inspect);
      const runner = lookedAt(t, () => runTidy(m.doors(doors)));
      assert.deepEqual(asked.sort(), ['ahead', 'dirty', 'landed'].map((name) => `git ${at(name)}`));
      assert.deepEqual(ruled(runner.result.list, 'W'), []);
      assert.equal(runner.looks.has(deep), false, 'the runner\'s run keeps it, so it is not weighed');
      const person = lookedAt(t, () => runTidy(m.doors({ ...doors, person: true })));
      assert.equal(person.looks.get(deep), 1);
      assert.ok(ruled(person.result.list, 'W')[0].bytes >= 100);
    } finally { m.cleanup(); }
  });

  it('a person\'s --apply hands the landed one back to git and removes it, and leaves every other', () => {
    const m = machine();
    try {
      const { at, inspect } = retiredAreas(m);
      const { outcome } = runTidy({ ...m.doors({ inspect }), person: true, apply: true });
      assert.deepEqual(m.released, [at('landed')]);
      assert.equal(existsSync(join(m.work, 'work', 'landed')), false);
      assert.deepEqual(outcome.applied.map((item) => [item.path, item.ok]), [[join(m.work, 'work', 'landed'), true]]);
      for (const name of ['dirty', 'ahead', 'notes', 'busy']) assert.ok(existsSync(at(name)), `${name} is still there`);
    } finally { m.cleanup(); }
  });

  it('the runner\'s apply removes none of them', () => {
    const m = machine();
    try {
      const { at, inspect } = retiredAreas(m);
      const { list } = runTidy({ ...m.doors({ inspect }), apply: true });
      assert.deepEqual(ruled(list, 'W'), []);
      assert.deepEqual(m.released, []);
      assert.ok(existsSync(at('landed')));
    } finally { m.cleanup(); }
  });

  it('mc tidy is a person\'s unless MC_HEADLESS says it is a session\'s', async () => {
    const asked = [];
    const tidy = (opts) => { asked.push(opts.person); return { list: { targets: [], kept: [] }, listPath: '/l.json', outcome: null }; };
    const stdout = { write: () => {} };
    await tidyCommand({ apply: false, days: 14 }, { stdout, tidy, docker: async () => null, env: {} });
    await tidyCommand({ apply: false, days: 14 }, { stdout, tidy, docker: async () => null, env: { MC_HEADLESS: '1' } });
    assert.deepEqual(asked, [true, false]);
  });

  it('put to use before its turn, a retired workarea stays: its checkout is read again', () => {
    const m = machine();
    try {
      const { at, inspect } = retiredAreas(m);
      const area = join(m.work, 'work', 'landed');
      let dirty = false;
      const read = (path, name) => ({ ...inspect(path, name), ...(dirty && path.startsWith(area) ? { uncommitted: 1 } : {}) });
      const { refused } = usedBeforeItsTurn({ ...m.doors({ inspect: read }), person: true }, () => { dirty = true; });
      assert.deepEqual(refused, { [area]: 're-check: memoro: 1 uncommitted' });
      assert.ok(existsSync(at('landed')));
      assert.deepEqual(m.released, []);
    } finally { m.cleanup(); }
  });
});

/** A programme's own two checkouts under programs/ in layout 2, clean and landed. */
function checkoutsOf(m, programme = 'mc') {
  layout2(m);
  const area = join(m.work, 'programs', programme);
  for (const name of ['memoro', 'memoro-cli']) {
    m.write(join(area, name, '.git'), 'gitdir: /fake');
    ageTree(join(area, name), OLD);
  }
  return area;
}

/** A planning session of `programme` on record: a foreground `mc plan` (`pid`), or a lane file from before 2026-11-07 naming a runner plan session. */
function planRecord(m, { foreground = null, runner = null }) {
  if (foreground) m.write(join(m.work, 'runner', 'foreground', `${foreground.pid}.json`), JSON.stringify({ verb: 'plan', programme: foreground.programme, pid: foreground.pid }), NOW);
  if (runner) m.write(join(m.work, 'runner', `current-${runner.repo ?? 'memoro'}.json`), JSON.stringify({ kind: 'plan', programme: runner.programme, session_pid: runner.pid }), NOW);
}

describe('(I) a planning area\'s own checkouts, while no planning session of their programme runs and they are untouched', () => {
  it('a clean, landed checkout untouched for 72 hours is an (I) target, and the apply releases it through git', () => {
    const m = machine();
    try {
      const area = checkoutsOf(m);
      const { list, outcome } = runTidy({ ...m.doors(), apply: true });
      assert.deepEqual(list.targets.map((item) => [item.path, item.kind, item.rule]), [
        [join(area, 'memoro'), 'plan-checkout', 'I'], [join(area, 'memoro-cli'), 'plan-checkout', 'I'],
      ]);
      assert.equal(list.targets[0].why, 'no planning session of its programme is running, untouched for 72 hours');
      assert.ok(list.targets.every((item) => item.bytes > 0), 'weighed, since the rule takes them');
      assert.deepEqual(m.released, [join(area, 'memoro'), join(area, 'memoro-cli')]);
      assert.equal(outcome.removed, 2);
      assert.equal(existsSync(join(area, 'memoro')), false);
    } finally { m.cleanup(); }
  });

  it('an open goal in the programme does not hold an idle checkout: the rule reads use, not goals', () => {
    for (const [stage, status] of [['build', 'ready'], ['review', 'ready'], ['merge', 'ready'], ['build', 'blocked'], ['build', 'Martin']]) {
      const m = machine();
      try {
        const area = checkoutsOf(m);
        goal(m, 'open', stage, { status });
        goal(m, 'landed', 'done');
        const { list } = runTidy(m.doors());
        assert.deepEqual(paths(ruled(list, 'I')), [join(area, 'memoro'), join(area, 'memoro-cli')], `${stage} · ${status}`);
      } finally { m.cleanup(); }
    }
  });

  it('every goal done or dropped lets both go; another programme\'s open goal does not hold them', () => {
    const m = machine();
    try {
      const area = checkoutsOf(m);
      goal(m, 'one', 'done');
      goal(m, 'two', 'dropped');
      goal(m, 'elsewhere', 'build', { programme: 'staff' });
      const { list } = runTidy(m.doors());
      assert.deepEqual(paths(ruled(list, 'I')), [join(area, 'memoro'), join(area, 'memoro-cli')]);
    } finally { m.cleanup(); }
  });

  it('a checkout touched within 72 hours is kept, exactly 72 hours is kept, and the age is waived in a pressure pass', () => {
    const m = machine();
    try {
      const area = checkoutsOf(m);
      m.write(join(area, 'memoro', 'notes.md'), 'x', NOW - 2 * HOUR);
      utimesSync(join(area, 'memoro'), new Date(NOW - 72 * HOUR), new Date(NOW - 72 * HOUR));
      utimesSync(join(area, 'memoro-cli'), new Date(NOW - 72 * HOUR), new Date(NOW - 72 * HOUR));
      const regular = runTidy(m.doors());
      assert.deepEqual(ruled(regular.list, 'I'), []);
      assert.equal(keptOf(regular.list, join(area, 'memoro')).why, 'touched within the last 72 hours');
      assert.equal(keptOf(regular.list, join(area, 'memoro-cli')).why, 'touched within the last 72 hours', 'exactly 72 hours is kept');
      const pressured = runTidy({ ...m.doors(), pressure: true });
      assert.deepEqual(paths(ruled(pressured.list, 'I')), [join(area, 'memoro'), join(area, 'memoro-cli')]);
      assert.match(pressured.list.targets[0].why, /pressure pass; age exception/u);
    } finally { m.cleanup(); }
  });

  it('git and GitHub are asked only about a checkout nobody uses and nobody touched, and a young tree is left at its first new file', (t) => {
    const cases = {
      'in use by claude': (m, area) => { m.cwds = [{ pid: 1, cwd: '/' }, { pid: 4242, cwd: area }]; },
      'a foreground plan session of it is running': (m) => planRecord(m, { foreground: { pid: process.pid, programme: 'mc' } }),
      'touched within the last 72 hours': (m, area) => {
        for (const name of ['memoro', 'memoro-cli']) utimesSync(join(area, name, 'a-new'), new Date(NOW - HOUR), new Date(NOW - HOUR));
      },
      'cannot tell whether main has this content — its merge against origin/main conflicts; left for a person': () => {},
    };
    const answers = {};
    for (const [why, use] of Object.entries(cases)) {
      const m = machine();
      try {
        const area = checkoutsOf(m);
        for (const name of ['memoro', 'memoro-cli']) {
          m.worktreeState[name] = { unmerged_commits: 1, landed: 'conflict' };
          for (const file of ['a-new', 'z-old']) m.write(join(area, name, file), 'x');
          ageEverything(join(area, name), OLD);
        }
        use(m, area);
        const { asked, doors } = askedOf(m);
        const { result, looks } = lookedAt(t, () => runTidy(m.doors(doors)));
        for (const name of ['memoro', 'memoro-cli']) assert.equal(keptOf(result.list, join(area, name)).why, why);
        answers[why] = [asked.map((line) => line.replace(`${area}/`, '')), looks.has(join(area, 'memoro', 'a-new')), looks.has(join(area, 'memoro', 'z-old'))];
      } finally { m.cleanup(); }
    }
    assert.deepEqual(Object.values(answers), [
      [[], false, false], [[], false, false], [[], true, false],
      [['git memoro', 'GitHub memoro', 'git memoro-cli', 'GitHub memoro-cli'], true, true],
    ]);
  });

  it('a live foreground plan record keeps both, and says so; a runner lane file names no planning session (the runner starts none since 2026-11-07)', () => {
    const m = machine();
    try {
      const area = checkoutsOf(m);
      planRecord(m, { foreground: { pid: process.pid, programme: 'mc' } });
      const { list } = runTidy(m.doors());
      assert.deepEqual(ruled(list, 'I'), []);
      assert.equal(keptOf(list, join(area, 'memoro')).why, 'a foreground plan session of it is running');
      assert.equal(keptOf(list, join(area, 'memoro-cli')).why, 'a foreground plan session of it is running');
    } finally { m.cleanup(); }
    const n = machine();
    try {
      const area = checkoutsOf(n);
      planRecord(n, { runner: { pid: process.pid, programme: 'mc' } });
      const { list } = runTidy(n.doors());
      assert.deepEqual(paths(ruled(list, 'I')).sort(), [join(area, 'memoro'), join(area, 'memoro-cli')].sort(), 'a lane file from before, naming a plan kind, holds nothing');
    } finally { n.cleanup(); }
  });

  it('a plan record of a dead process, or of another programme, holds nothing', () => {
    const m = machine();
    try {
      const area = checkoutsOf(m);
      planRecord(m, { foreground: { pid: 2147483646, programme: 'mc' } });
      planRecord(m, { runner: { pid: 2147483646, programme: 'mc', repo: 'memoro-cli' } });
      planRecord(m, { foreground: { pid: process.pid, programme: 'staff' } });
      const { list } = runTidy(m.doors());
      assert.deepEqual(paths(ruled(list, 'I')), [join(area, 'memoro'), join(area, 'memoro-cli')]);
    } finally { m.cleanup(); }
  });

  it('a commit main lacks keeps that checkout only, with the commit count as its why', () => {
    const m = machine();
    try {
      const area = checkoutsOf(m);
      m.worktreeState.memoro = { unmerged_commits: 2, landed: 'ahead' };
      const { list } = runTidy(m.doors());
      assert.deepEqual(paths(ruled(list, 'I')), [join(area, 'memoro-cli')]);
      assert.equal(keptOf(list, join(area, 'memoro')).why, '2 commits main lacks');
    } finally { m.cleanup(); }
  });

  it('a process standing in the programme\'s directory keeps both, though it stands in neither checkout', () => {
    const m = machine();
    try {
      const area = checkoutsOf(m);
      m.cwds = [{ pid: 1, cwd: '/' }, { pid: 4242, cwd: join(area, 'memoro-cli', 'src') }];
      const { list } = runTidy(m.doors());
      assert.deepEqual(ruled(list, 'I'), []);
      assert.equal(keptOf(list, join(area, 'memoro')).why, 'in use by claude');
      assert.equal(keptOf(list, join(area, 'memoro-cli')).why, 'in use by claude');
    } finally { m.cleanup(); }
  });

  it('an uncommitted change keeps that checkout only', () => {
    const m = machine();
    try {
      const area = checkoutsOf(m);
      m.worktreeState.memoro = { uncommitted: 3 };
      const { list } = runTidy(m.doors());
      assert.deepEqual(ruled(list, 'I').map((item) => item.path), [join(area, 'memoro-cli')]);
      assert.equal(keptOf(list, join(area, 'memoro')).why, '3 uncommitted');
    } finally { m.cleanup(); }
  });

  it('an lsof that fails keeps both, with the error', () => {
    const m = machine();
    try {
      const area = checkoutsOf(m);
      const { list } = runTidy(m.doors({ cwds: () => { throw new Error('lsof: not found'); } }));
      assert.deepEqual(ruled(list, 'I'), []);
      for (const name of ['memoro', 'memoro-cli']) {
        assert.equal(keptOf(list, join(area, name)).rule, 'error');
        assert.equal(keptOf(list, join(area, name)).why, 'error: lsof could not say who stands in it');
      }
    } finally { m.cleanup(); }
  });

  it('a planning session started between the list and the apply keeps both: the apply asks again', () => {
    const m = machine();
    try {
      checkoutsOf(m);
      const { listPath, facts } = runTidy(m.doors());
      planRecord(m, { foreground: { pid: process.pid, programme: 'mc' } });
      const outcome = applyTidy({ listPath, facts, ...m.doors() });
      assert.deepEqual(m.released, []);
      assert.equal(outcome.removed, 0);
      assert.equal(outcome.applied.length, 2);
      assert.ok(outcome.applied.every((item) => !item.ok && item.why === 're-check: a foreground plan session of it is running'), JSON.stringify(outcome.applied));
    } finally { m.cleanup(); }
  });

  it('outsideRoots accepts a checkout at <plan root>/<programme>/memoro and refuses another directory of the programme', () => {
    const m = machine();
    try {
      const area = checkoutsOf(m);
      m.write(join(area, 'other', '.git'), 'gitdir: /fake');
      const roots = tidyRoots(m.env);
      assert.equal(Object.hasOwn(roots, 'compare'), false);
      assert.deepEqual(tidyPlan(facts({ [['compare', '_worktrees'].join('')]: [{ path: join(m.home, 'compare', 'stray') }] })).targets, []);
      assert.equal(outsideRoots({ kind: 'plan-checkout', path: join(area, 'memoro') }, roots), null);
      assert.match(outsideRoots({ kind: 'plan-checkout', path: join(area, 'other') }, roots), /^not the shape a plan-checkout has/u);
    } finally { m.cleanup(); }
  });

  it('put to use before its turn, a checkout stays: its branch moved, or a file in it is open', () => {
    const m = machine();
    try {
      const area = checkoutsOf(m);
      let open = false;
      const openIn = (path) => (open && path === join(area, 'memoro-cli') ? [99] : []);
      const { refused } = usedBeforeItsTurn(m.doors({ openIn }), () => {
        m.worktreeState.memoro = { branch: 'other' };
        open = true;
      });
      assert.deepEqual(refused, {
        [join(area, 'memoro')]: 're-check: its branch or HEAD changed since the list',
        [join(area, 'memoro-cli')]: 're-check: process 99 holds a file open in it',
      });
      assert.deepEqual(m.released, []);
    } finally { m.cleanup(); }
  });
});

/** `~/mc/runner/layout.json` saying layout 2 (ruling 51). */
function layout2(m) {
  m.write(join(m.work, 'runner', 'layout.json'), JSON.stringify({ schema: 'mc-layout', version: 2 }), NOW);
}

/** A registered, synthetic goal worktree and the Git/process answers it needs. */
function planGoalTree(m, { name = 'draft', stage = 'draft', status = 'ready', recent = false, ignored = '', dirty = '', own = '0', pushed = null, advertised = pushed !== null, cwd = '/', open = [], registration = true, metadata = null } = {}) {
  layout2(m);
  const dir = join(m.work, 'programs', 'mc', 'goals', name);
  const path = join(dir, 'memoro');
  const owner = join(m.home, 'repos', 'memoro');
  mkdirSync(owner, { recursive: true });
  const json = metadata ?? goalJson({ stage, status, repos: ['memoro'] });
  m.write(join(dir, 'GOAL.json'), json, recent ? NOW : OLD);
  m.write(join(dir, 'LOG.md'), '# Goal\n', recent ? NOW : OLD);
  m.write(join(path, '.git'), 'gitdir: /fake/admin/worktrees/draft\n', recent ? NOW : OLD);
  ageTree(dir, recent ? NOW : OLD);
  m.planGoalStates ||= new Map();
  m.planGoalStates.set(path, { name, owner, ignored, dirty, own, pushed, advertised, cwd, open, registration, branch: `goal/${name}`, head: 'a'.repeat(40) });
  m.cwds = [{ pid: 1, cwd: '/' }, ...[...m.planGoalStates.values()].filter((state) => state.cwd !== '/').map((state, index) => ({ pid: 9001 + index, cwd: state.cwd }))];
  const prior = m.git;
  const git = (at, args) => {
    if (args[0] === 'fetch') { m.fetches.push([at, ...args]); return m.fetchFails ? null : ''; }
    if (at === owner && args[0] === 'worktree' && args[1] === 'list') return `${owner}\n` + [...m.planGoalStates.values()].filter((state) => state.registration).map((state) => `worktree ${join(m.work, 'programs', 'mc', 'goals', state.name, 'memoro')}\nHEAD ${'a'.repeat(40)}\n`).join('\n');
    if (at === owner && args[0] === 'ls-remote') {
      return [...m.planGoalStates.values()].filter((state) => state.advertised).map((state) => `${'a'.repeat(40)}\trefs/heads/goal/${state.name}\n`).join('');
    }
    const state = m.planGoalStates.get(at);
    if (state && args[0] === 'rev-parse' && args.includes('--abbrev-ref')) return state.branch;
    if (state && args[0] === 'rev-parse' && args.includes('HEAD')) return state.head;
    if (state && args[0] === 'rev-parse' && args.includes('--git-common-dir')) return owner;
    if (state && args[0] === 'status') return args.includes('--ignored=matching') ? state.ignored : state.dirty;
    if (state && args[0] === 'rev-list') {
      // Ahead of origin/main by `own`; on origin/goal/<name> by `pushed` (null: no such remote branch).
      if (args.includes('origin/main..HEAD')) return state.own;
      if (args.includes(`origin/goal/${state.name}..HEAD`)) return state.pushed;
      return null;
    }
    return prior(at, args);
  };
  return {
    dir, path, owner, metadata: json,
    doors: (over = {}) => m.doors({ repos: [{ name: 'memoro', path: owner }], git, openIn: (candidate) => m.planGoalStates.get(candidate)?.open || [], goalWorktreeLock: (fn) => fn(), ...over }),
  };
}

function ageTree(directory, at) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) if (entry.isDirectory()) ageTree(join(directory, entry.name), at);
  utimesSync(directory, new Date(at), new Date(at));
}

/** Every file and directory under `directory`, and `directory` itself, last touched at `at`. */
function ageEverything(directory, at) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) ageEverything(path, at);
    else utimesSync(path, new Date(at), new Date(at));
  }
  utimesSync(directory, new Date(at), new Date(at));
}

describe('(P) automatic plan goal worktree release', () => {
  it('selects a clean old plan checkout unattended and receipts its identity without changing goal documents or branch policy', () => {
    const m = machine();
    try {
      const f = planGoalTree(m);
      const docs = [readFileSync(join(f.dir, 'GOAL.json')), readFileSync(join(f.dir, 'LOG.md'))];
      const preview = runTidy(f.doors());
      const target = preview.list.targets.find((item) => item.kind === 'plan-goal-worktree');
      assert.deepEqual(preview.list.targets.filter((item) => item.kind === 'plan-goal-worktree').map((item) => item.path), [f.path], JSON.stringify(preview.list.kept.filter((item) => item.path.includes('/goals/'))));
      assert.equal(preview.list.person, false);
      assert.deepEqual([target.stage, target.status, target.branch, target.head, target.owner], ['draft', 'ready', 'goal/draft', 'a'.repeat(40), f.owner]);
      assert.equal(target.metadata, f.metadata);
      assert.ok(target.identity && target.activity < NOW - 72 * HOUR);
      const applied = applyTidy({ listPath: preview.listPath, facts: preview.facts, ...f.doors() });
      assert.deepEqual(applied.applied.map((item) => [item.path, item.ok]), [[f.path, true]], JSON.stringify(applied.applied));
      assert.equal(existsSync(f.path), false);
      assert.deepEqual([readFileSync(join(f.dir, 'GOAL.json')), readFileSync(join(f.dir, 'LOG.md'))], docs);
      assert.equal(m.released.includes(f.path), true, 'removal uses the checkout-only worktree door');
    } finally { m.cleanup(); }
  });

  it('limits lock-held discovery to the selected goal and rechecks changes made at lock acquisition', () => {
    const m = machine();
    try {
      const first = planGoalTree(m, { name: 'first' });
      const second = planGoalTree(m, { name: 'second' });
      let locked = null;
      const locks = [];
      const unrelated = [];
      const base = first.doors();
      const doors = first.doors({
        git: (at, args) => {
          if (locked && at !== first.owner && at !== locked) { unrelated.push(['git', at]); throw new Error('unrelated Git inventory under runner lock'); }
          return base.git(at, args);
        },
        openIn: (at) => {
          if (locked && at !== locked && at !== dirname(locked)) { unrelated.push(['open', at]); throw new Error('unrelated open-file inventory under runner lock'); }
          return [];
        },
        filesOpen: () => { assert.equal(locked, null, 'generated-file inventory stays outside runner lock'); return new Map(); },
        goalWorktreeLock: (fn) => {
          locked = [first.path, second.path][locks.length];
          locks.push(locked);
          try { return fn(); } finally { locked = null; }
        },
        removeWorktree: (owner, path) => {
          assert.equal(locked, path, 'removal must share the candidate recheck lease');
          return base.removeWorktree(owner, path);
        },
      });
      const preview = runTidy(doors);
      assert.deepEqual(preview.list.targets.map((item) => item.path), [first.path, second.path]);
      const applied = applyTidy({ listPath: preview.listPath, facts: preview.facts, ...doors });
      assert.deepEqual(applied.applied.map((item) => [item.path, item.ok]), [[first.path, true], [second.path, true]], JSON.stringify(applied.applied));
      assert.deepEqual(locks, [first.path, second.path]);
      assert.deepEqual(unrelated, [], 'unrelated inventory must not hold up allocation/admission');

      const race = planGoalTree(m, { name: 'race' });
      const state = m.planGoalStates.get(race.path);
      const previewRace = runTidy(race.doors());
      for (const change of ['head', 'stage', 'dirty', 'ignored', 'own', 'cwd', 'open']) {
        const result = applyTidy({ listPath: previewRace.listPath, facts: previewRace.facts, ...race.doors({
          goalWorktreeLock: (fn) => {
            if (change === 'stage') m.write(join(race.dir, 'GOAL.json'), goalJson({ stage: 'build', repos: ['memoro'] }), OLD);
            else if (change === 'cwd') m.cwds.push({ pid: 90, cwd: race.dir });
            else state[change] = { head: 'b'.repeat(40), dirty: '?? note', ignored: '!! local.db', own: '1', open: [44] }[change];
            return fn();
          },
        }) });
        assert.deepEqual(result.applied.map((item) => [item.path, item.ok]), [[race.path, false]], change);
        assert.equal(existsSync(race.path), true, change);
        Object.assign(state, { head: 'a'.repeat(40), dirty: '', ignored: '', own: '0', open: [] });
        m.cwds = [{ pid: 1, cwd: '/' }];
        m.write(join(race.dir, 'GOAL.json'), race.metadata, OLD);
        ageTree(race.dir, OLD);
      }
    } finally { m.cleanup(); }
  });

  it('keeps a candidate at the 72-hour boundary in ordinary tidy, retains recent ones, and allows younger safe trees only in pressure', () => {
    const m = machine();
    try {
      const recent = planGoalTree(m, { name: 'recent', recent: true });
      const atBoundary = planGoalTree(m, { name: 'boundary' });
      // Bring the newest activity on the boundary goal exactly to the cutoff.
      utimesSync(join(atBoundary.dir, 'GOAL.json'), new Date(NOW - 72 * HOUR), new Date(NOW - 72 * HOUR));
      utimesSync(join(atBoundary.dir, 'LOG.md'), new Date(NOW - 72 * HOUR), new Date(NOW - 72 * HOUR));
      const regular = runTidy(recent.doors());
      assert.deepEqual(regular.list.targets.filter((item) => item.kind === 'plan-goal-worktree').map((item) => item.path), []);
      assert.equal(keptOf(regular.list, recent.path).why, 'goal/worktree touched within the last 72 hours');
      assert.equal(keptOf(regular.list, atBoundary.path).why, 'goal/worktree touched within the last 72 hours', 'exactly 72 hours is retained');
      const pressured = runTidy({ ...recent.doors(), pressure: true });
      assert.deepEqual(pressured.list.targets.filter((item) => item.kind === 'plan-goal-worktree').map((item) => item.path).sort(), [recent.path, atBoundary.path].sort());
      assert.match(pressured.list.targets.find((item) => item.path === recent.path).why, /pressure pass; age exception/u);
      const withoutPressureAuthority = applyTidy({ listPath: pressured.listPath, facts: pressured.facts, ...recent.doors() });
      assert.equal(withoutPressureAuthority.applied[0].ok, false, 'a pressure preview alone cannot authorize a younger apply');
      assert.equal(existsSync(recent.path), true);
      const pressureApply = runTidy({ ...recent.doors(), pressure: true, apply: true });
      assert.deepEqual(pressureApply.outcome.applied.filter((item) => item.ok).map((item) => item.path).sort(), [recent.path, atBoundary.path].sort());
    } finally { m.cleanup(); }
  });

  it('keeps invalid/missing metadata, non-plan stage, dirty, untracked, ignored, ahead, active and uncertain candidates', () => {
    const m = machine();
    try {
      const cases = [
        planGoalTree(m, { name: 'wrong-stage', stage: 'build' }),
        planGoalTree(m, { name: 'wrong-branch' }),
        planGoalTree(m, { name: 'dirty', dirty: ' M source.js\n' }),
        planGoalTree(m, { name: 'untracked', dirty: '?? note.txt\n' }),
        planGoalTree(m, { name: 'ignored', ignored: '!! local.db\n' }),
        planGoalTree(m, { name: 'ahead', own: '1' }),
        planGoalTree(m, { name: 'active', cwd: join(m.work, 'programs', 'mc', 'goals', 'active') }),
        planGoalTree(m, { name: 'open', open: [44] }),
        planGoalTree(m, { name: 'uncertain-owner', registration: false }),
      ];
      const invalid = planGoalTree(m, { name: 'invalid', metadata: '{not json' });
      const missing = planGoalTree(m, { name: 'missing' });
      unlinkSync(join(missing.dir, 'GOAL.json'));
      m.planGoalStates.get(cases[1].path).branch = 'main';
      const facts = runTidy(cases[0].doors()).list;
      assert.deepEqual(facts.targets.filter((item) => item.kind === 'plan-goal-worktree').map((item) => item.path), []);
      for (const item of [...cases, invalid, missing]) assert.ok(keptOf(facts, item.path) || facts.kept.some((entry) => entry.path === item.dir), item.path);
      for (const [item, reason] of [
        [cases[0], /stage is build/u], [cases[2], /tracked or untracked changes/u], [cases[3], /tracked or untracked changes/u],
        [cases[4], /ignored files/u], [cases[5], /commits beyond origin\/main/u], [cases[6], /live session cwd/u],
        [cases[7], /holds a goal\/worktree file open/u], [cases[8], /registered worktree/u],
      ]) assert.match(keptOf(facts, item.path).why, reason, item.path);
      const wrongBranch = runTidy(cases[1].doors()).list;
      assert.match(keptOf(wrongBranch, cases[1].path).why, /branch is main/u);
      assert.match(facts.kept.find((entry) => entry.path === invalid.dir).why, /metadata invalid/u);
      assert.match(facts.kept.find((entry) => entry.path === missing.dir).why, /metadata unreadable/u);

      const safe = planGoalTree(m, { name: 'safe' });
      const uncertain = runTidy(safe.doors({ cwds: () => { throw new Error('lsof unavailable'); } })).list;
      assert.deepEqual(uncertain.targets.filter((item) => item.kind === 'plan-goal-worktree').map((item) => item.path), []);
      assert.match(keptOf(uncertain, safe.path).why, /could not establish live session cwd evidence/u);
      const openUnknown = runTidy(safe.doors({ openIn: () => null })).list;
      assert.match(keptOf(openUnknown, safe.path).why, /open-file evidence is uncertain/u);
    } finally { m.cleanup(); }
  });

  it('does not count the attached dependency link as ignored files, and still keeps any other ignored entry', () => {
    const m = machine();
    try {
      const attached = planGoalTree(m, { name: 'attached', ignored: '!! node_modules/\n' });
      m.write(join(attached.path, 'node_modules', '.memoro-deps.json'), '{}\n', OLD);
      ageTree(attached.dir, OLD);
      const unmarked = planGoalTree(m, { name: 'unmarked', ignored: '!! node_modules/\n' });
      const mixed = planGoalTree(m, { name: 'mixed', ignored: '!! node_modules/\n!! .mc/local.json\n' });
      m.write(join(mixed.path, 'node_modules', '.memoro-deps.json'), '{}\n', OLD);
      ageTree(mixed.dir, OLD);
      const facts = runTidy(attached.doors()).list;
      assert.deepEqual(facts.targets.filter((item) => item.kind === 'plan-goal-worktree').map((item) => item.path), [attached.path]);
      assert.match(keptOf(facts, unmarked.path).why, /ignored files \(node_modules\/\)/u);
      assert.match(keptOf(facts, mixed.path).why, /ignored files \(\.mc\/local\.json\)/u);
    } finally { m.cleanup(); }
  });

  it('a checkout whose commits beyond origin/main are all on its pushed branch is released after one fetch of its owning repository; unpushed commits keep it', () => {
    const m = machine();
    try {
      const pushed = planGoalTree(m, { name: 'pushed', own: '2', pushed: '0' });
      const unpushed = planGoalTree(m, { name: 'unpushed', own: '2', pushed: '1' });
      const preview = runTidy(pushed.doors());
      assert.deepEqual(paths(ruled(preview.list, 'P')), [pushed.path], JSON.stringify(preview.list.kept.filter((item) => item.path.includes('/goals/'))));
      assert.match(preview.list.targets.find((item) => item.path === pushed.path).why, /2 commits, all on origin\/goal\//u);
      assert.match(keptOf(preview.list, unpushed.path).why, /commits beyond origin\/main \(2\) that are not on origin\/goal\//u);
      assert.deepEqual(m.fetches, [[pushed.owner, 'fetch', '-q', 'origin']], 'one fetch, at the owning repository and in no checkout');
      const applied = applyTidy({ listPath: preview.listPath, facts: preview.facts, ...pushed.doors() });
      assert.deepEqual(applied.applied.map((item) => [item.path, item.ok]), [[pushed.path, true]], JSON.stringify(applied.applied));
      assert.deepEqual(m.released, [pushed.path], 'the pushed checkout leaves through the worktree door');
      assert.equal(existsSync(unpushed.path), true);
    } finally { m.cleanup(); }
  });

  it('a fetch that fails keeps an ahead checkout and says so, and a checkout with nothing beyond origin/main needs no fetch', () => {
    const m = machine();
    try {
      const ahead = planGoalTree(m, { name: 'ahead', own: '1', pushed: '0' });
      m.fetchFails = true;
      const failed = runTidy(ahead.doors()).list;
      assert.deepEqual(ruled(failed, 'P'), []);
      assert.match(keptOf(failed, ahead.path).why, /commits beyond origin\/main \(1\) and the fetch of origin failed/u, 'a remote branch that says 0 is no evidence once the fetch failed');
      assert.equal(m.fetches.length, 1);
    } finally { m.cleanup(); }
    const quiet = machine();
    try {
      const level = planGoalTree(quiet, { name: 'level', own: '0' });
      assert.deepEqual(paths(ruled(runTidy(level.doors()).list, 'P')), [level.path]);
      assert.deepEqual(quiet.fetches, [], 'nothing beyond origin/main, so no fetch');
    } finally { quiet.cleanup(); }
  });

  it('a stale tracking ref does not prove that the pushed branch still exists on origin', () => {
    const m = machine();
    try {
      const stale = planGoalTree(m, { name: 'stale', own: '1', pushed: '0', advertised: false });
      const facts = runTidy(stale.doors()).list;
      assert.deepEqual(ruled(facts, 'P'), []);
      assert.match(keptOf(facts, stale.path).why, /commits beyond origin\/main \(1\) that are not on origin\/goal\/stale/u);
      assert.deepEqual(m.fetches, [[stale.owner, 'fetch', '-q', 'origin']]);
    } finally { m.cleanup(); }
  });

  it('rebuildable ignored residue does not keep a checkout, and any other ignored entry still does', () => {
    const m = machine();
    try {
      const residue = planGoalTree(m, { name: 'residue', ignored: ['!! .venv-fonts/', '!! .wrangler/', '!! node_modules/', '!! public/dist/', '!! scripts/dev/local-schema.sql', '!! scripts/x/__pycache__/', '!! __pycache__/'].join('\n') + '\n' });
      m.write(join(residue.path, 'node_modules', '.memoro-deps.json'), '{}\n', OLD);
      ageTree(residue.dir, OLD);
      const local = planGoalTree(m, { name: 'local', ignored: '!! .wrangler/\n!! .mc/local.json\n' });
      const venv = planGoalTree(m, { name: 'venv', ignored: '!! scripts/admin/_venv/\n' });
      // What a desk worktree may also hold is still unknown in a goal worktree.
      const generated = ['node_modules', 'wrangler.staging.json', 'tail-worker/wrangler.staging.json', 'infra/google/.terraform/', 'infra/google/.build/']
        .map((entry, i) => [entry, planGoalTree(m, { name: `generated-${i}`, ignored: `!! ${entry}\n` })]);
      symlinkSync(m.work, join(generated[0][1].path, 'node_modules'));
      lutimesSync(join(generated[0][1].path, 'node_modules'), new Date(OLD), new Date(OLD));
      utimesSync(generated[0][1].path, new Date(OLD), new Date(OLD));
      const facts = runTidy(residue.doors()).list;
      for (const [entry, tree] of generated) assert.ok(keptOf(facts, tree.path).why.endsWith(`ignored files (${entry})`), keptOf(facts, tree.path).why);
      assert.deepEqual(paths(ruled(facts, 'P')), [residue.path], JSON.stringify(facts.kept.filter((item) => item.path.includes('/goals/'))));
      assert.match(keptOf(facts, local.path).why, /ignored files \(\.mc\/local\.json\)$/u);
      assert.doesNotMatch(keptOf(facts, local.path).why, /wrangler/u, 'the residue entry is not named');
      assert.match(keptOf(facts, venv.path).why, /ignored files \(scripts\/admin\/_venv\/\)$/u);
    } finally { m.cleanup(); }
  });

  it('rechecks metadata, stage, HEAD, identity and activity after preview, and suppresses a nested cache target', () => {
    const m = machine();
    try {
      const f = planGoalTree(m);
      const preview = runTidy(f.doors());
      const state = m.planGoalStates.get(f.path);
      state.head = 'b'.repeat(40);
      const changedHead = applyTidy({ listPath: preview.listPath, facts: preview.facts, ...f.doors() });
      assert.equal(changedHead.applied[0].ok, false);
      assert.match(changedHead.applied[0].why, /HEAD|identity|activity/u);
      state.head = 'a'.repeat(40);
      const changedStage = runTidy(f.doors());
      m.write(join(f.dir, 'GOAL.json'), goalJson({ stage: 'build', status: 'ready', repos: ['memoro'] }), OLD);
      const stageRefused = applyTidy({ listPath: changedStage.listPath, facts: changedStage.facts, ...f.doors() });
      assert.match(stageRefused.applied[0].why, /stage/u);
      m.write(join(f.dir, 'GOAL.json'), f.metadata, OLD);
      ageTree(f.dir, OLD);
      const changedMetadata = runTidy(f.doors());
      m.write(join(f.dir, 'GOAL.json'), goalJson({ stage: 'draft', status: 'blocked', repos: ['memoro'] }), OLD);
      ageTree(f.dir, OLD);
      assert.match(applyTidy({ listPath: changedMetadata.listPath, facts: changedMetadata.facts, ...f.doors() }).applied[0].why, /metadata/u);
      m.write(join(f.dir, 'GOAL.json'), f.metadata, OLD);
      ageTree(f.dir, OLD);
      const changedIdentity = runTidy(f.doors());
      m.write(join(f.path, '.git'), 'gitdir: /fake/admin/worktrees/replaced\n', OLD);
      assert.match(applyTidy({ listPath: changedIdentity.listPath, facts: changedIdentity.facts, ...f.doors() }).applied[0].why, /identity/u);
      m.write(join(f.path, '.git'), 'gitdir: /fake/admin/worktrees/draft\n', OLD);
      ageTree(f.dir, OLD);
      const changedActivity = runTidy(f.doors());
      utimesSync(join(f.dir, 'LOG.md'), new Date(NOW - HOUR), new Date(NOW - HOUR));
      assert.match(applyTidy({ listPath: changedActivity.listPath, facts: changedActivity.facts, ...f.doors() }).applied[0].why, /72 hours|activity/u);
      assert.deepEqual(m.released, []);
      assert.equal(existsSync(f.path), true);

      // A cache fact beneath a selected checkout contributes no duplicate removal or estimate.
      const second = planGoalTree(m, { name: 'nested' });
      const nestedFacts = gatherTidyFacts(second.doors());
      nestedFacts.cache_items = [{ path: join(second.path, 'DerivedData'), kind: 'spm-cache', active: false, open: [], newest_ms: OLD, bytes: 9, identity: 'nested' }];
      const plan = tidyPlan(nestedFacts);
      assert.deepEqual(plan.targets.filter((item) => item.path.startsWith(second.path)).map((item) => item.path), [second.path]);
    } finally { m.cleanup(); }
  });
});

describe('(P) one look at each goal checkout', () => {
  it('walks a tree once for its age, bytes and identity, and asks the owning repository once for all its checkouts', (t) => {
    const m = machine();
    try {
      const first = planGoalTree(m, { name: 'first', own: '2', pushed: '0' });
      const second = planGoalTree(m, { name: 'second', own: '2', pushed: '0' });
      const deep = join(first.path, 'src', 'deep.js');
      m.write(deep, 'x'.repeat(100), OLD);
      ageEverything(first.dir, OLD);
      const asked = [];
      const base = first.doors();
      const { result, looks } = lookedAt(t, () => tidyPlan(gatherTidyFacts(first.doors({ git: (at, args) => {
        if (at === first.owner && ['fetch', 'ls-remote'].includes(args[0])) asked.push(args[0]);
        return base.git(at, args);
      } }))));
      assert.deepEqual(paths(result.targets.filter((item) => item.kind === 'plan-goal-worktree')).sort(), [first.path, second.path].sort());
      assert.deepEqual(asked.sort(), ['fetch', 'ls-remote']);
      assert.equal(looks.get(deep), 1);
      assert.ok(result.targets.find((item) => item.path === first.path).bytes >= 100);
    } finally { m.cleanup(); }
  });

  it('leaves a tree that is too young at its first new file, before git is asked about it', (t) => {
    const m = machine();
    try {
      const f = planGoalTree(m);
      m.write(join(f.path, 'a-new'), 'new', OLD);
      m.write(join(f.path, 'z-old'), 'old', OLD);
      ageEverything(f.dir, OLD);
      utimesSync(join(f.path, 'a-new'), new Date(NOW - HOUR), new Date(NOW - HOUR));
      const asked = [];
      const base = f.doors();
      const { result, looks } = lookedAt(t, () => runTidy(f.doors({ git: (at, args) => {
        if (at === f.path || (at === f.owner && ['fetch', 'ls-remote'].includes(args[0]))) asked.push(args[0]);
        return base.git(at, args);
      } })));
      assert.equal(keptOf(result.list, f.path).why, 'goal/worktree touched within the last 72 hours');
      assert.equal(looks.get(join(f.path, 'a-new')), 1);
      assert.equal(looks.has(join(f.path, 'z-old')), false);
      assert.deepEqual(asked, []);
    } finally { m.cleanup(); }
  });
});

describe('(P) goal checkouts that cannot start a session now: Martin, a later phase, a blocked goal kept', () => {
  it('releases a clean, old checkout of a goal waiting on Martin or in a later phase; keeps a current-phase goal, a blocked one, and a review that can run', () => {
    const m = machine();
    try {
      goal(m, 'lowest', 'build');
      const martin = planGoalTree(m, { name: 'martin', metadata: goalJson({ stage: 'build', status: 'Martin', repos: ['memoro'] }) });
      const later = planGoalTree(m, { name: 'later', metadata: goalJson({ stage: 'build', status: 'ready', phase: 2, repos: ['memoro'] }) });
      const current = planGoalTree(m, { name: 'current', metadata: goalJson({ stage: 'build', status: 'ready', repos: ['memoro'] }) });
      const blocked = planGoalTree(m, { name: 'blocked', metadata: goalJson({ stage: 'build', status: 'blocked', phase: 2, repos: ['memoro'] }) });
      const review = planGoalTree(m, { name: 'review', metadata: goalJson({ stage: 'review', status: 'ready', repos: ['memoro'] }) });
      const { list } = runTidy(martin.doors());
      assert.deepEqual(paths(ruled(list, 'P')).sort(), [martin.path, later.path].sort());
      assert.equal(list.targets.find((item) => item.path === martin.path).why, 'clean inactive goal checkout, status Martin, which waits on a person, untouched for 72 hours');
      assert.equal(list.targets.find((item) => item.path === later.path).why, 'clean inactive goal checkout, phase 2 is above the programme\'s lowest unfinished phase 1, untouched for 72 hours');
      assert.equal(keptOf(list, current.path).why, 'goal stage is build, not draft, and a session can start it');
      assert.equal(keptOf(list, blocked.path).why, 'goal is blocked: its checkout stays while its obstacle awaits an owner');
      assert.equal(keptOf(list, review.path).why, 'goal stage is review, not draft, and a session can start it');
    } finally { m.cleanup(); }
  });

  it('a later-phase goal waits for the phases below it: once the lower goal is done, its checkout is kept as a session can start', () => {
    const m = machine();
    try {
      goal(m, 'lowest', 'done');
      const later = planGoalTree(m, { name: 'later', metadata: goalJson({ stage: 'build', status: 'ready', phase: 2, repos: ['memoro'] }) });
      const { list } = runTidy(later.doors());
      assert.deepEqual(ruled(list, 'P'), [], 'phase 2 is the lowest unfinished now');
      assert.equal(keptOf(list, later.path).why, 'goal stage is build, not draft, and a session can start it');
    } finally { m.cleanup(); }
  });

  it('a real checkout of a later-phase goal is released by git worktree remove; its branch re-adds it at the same HEAD', () => {
    const m = machine();
    try {
      layout2(m);
      const run = (cwd, args) => spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' } });
      const origin = join(m.home, 'origin.git');
      const seed = join(m.home, 'seed');
      const owner = join(m.home, 'repos', 'memoro');
      const path = join(m.work, 'programs', 'mc', 'goals', 'real', 'memoro');
      mkdirSync(seed, { recursive: true });
      run(seed, ['init', '-q', '-b', 'main']);
      writeFileSync(join(seed, 'README.md'), 'a repository\n');
      run(seed, ['add', 'README.md']);
      run(seed, ['commit', '-q', '-m', 'first']);
      run(m.home, ['clone', '-q', '--bare', seed, origin]);
      run(m.home, ['clone', '-q', origin, owner]);
      // The runner's goal checkout: from origin/main, on goal/real, as addGoalWorktree makes it.
      assert.equal(run(owner, ['worktree', 'add', '-q', '-b', 'goal/real', path, 'origin/main']).status, 0);
      const head = run(path, ['rev-parse', 'HEAD']).stdout.trim();
      m.write(join(m.work, 'programs', 'mc', 'goals', 'real', 'GOAL.json'), goalJson({ stage: 'build', status: 'ready', phase: 2, repos: ['memoro'] }), OLD);
      m.write(join(m.work, 'programs', 'mc', 'goals', 'real', 'LOG.md'), '# Goal\n', OLD);
      goal(m, 'lowest', 'build');
      ageEverything(join(m.work, 'programs', 'mc', 'goals', 'real'), OLD);
      const doors = m.doors({
        repos: [{ name: 'memoro', path: owner }],
        git: (cwd, args) => { const r = run(cwd, args); return r.status === 0 ? r.stdout : null; },
        openIn: () => [],
        goalWorktreeLock: (fn) => fn(),
        removeWorktree: (repo, target) => run(repo, ['worktree', 'remove', target]).status === 0,
      });
      const preview = runTidy(doors);
      assert.deepEqual(paths(ruled(preview.list, 'P')), [path], JSON.stringify(preview.list.kept.filter((item) => item.path.includes('/goals/'))));
      const applied = applyTidy({ listPath: preview.listPath, facts: preview.facts, ...doors });
      assert.deepEqual(applied.applied.map((item) => [item.path, item.ok]), [[path, true]], JSON.stringify(applied.applied));
      assert.equal(existsSync(path), false, 'the checkout is gone');
      assert.equal(run(owner, ['show-ref', '--verify', '--quiet', 'refs/heads/goal/real']).status, 0, 'the branch stays');
      const again = addGoalWorktree({
        git: (cwd, args) => { const r = run(cwd, args); return { ok: r.status === 0, stdout: r.stdout, stderr: r.stderr }; },
        bare: owner, path, goal: 'real',
      });
      assert.deepEqual([again.ok, again.existed, again.branch], [true, true, 'goal/real']);
      assert.equal(run(path, ['rev-parse', 'HEAD']).stdout.trim(), head, 'the same HEAD');
      assert.equal(run(path, ['rev-parse', '--abbrev-ref', 'HEAD']).stdout.trim(), 'goal/real');
    } finally { m.cleanup(); }
  });

  it('a modeled checkout with a commit pushed to origin/goal/<goal> is released, and its branch with the commit stays', () => {
    const m = machine();
    try {
      layout2(m);
      const run = (cwd, args) => spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' } });
      const origin = join(m.home, 'origin.git');
      const seed = join(m.home, 'seed');
      const owner = join(m.home, 'repos', 'memoro');
      const goals = join(m.work, 'programs', 'mc', 'goals');
      mkdirSync(seed, { recursive: true });
      run(seed, ['init', '-q', '-b', 'main']);
      writeFileSync(join(seed, 'README.md'), 'a repository\n');
      run(seed, ['add', 'README.md']);
      run(seed, ['commit', '-q', '-m', 'first']);
      run(m.home, ['clone', '-q', '--bare', seed, origin]);
      run(m.home, ['clone', '-q', origin, owner]);
      goal(m, 'lowest', 'build');
      // A goal checkout from origin/main on goal/<name>, as addGoalWorktree makes it.
      const checkout = (name) => {
        m.write(join(goals, name, 'GOAL.json'), goalJson({ stage: 'build', status: 'ready', phase: 2, repos: ['memoro'] }), OLD);
        m.write(join(goals, name, 'LOG.md'), '# Goal\n', OLD);
        const path = join(goals, name, 'memoro');
        assert.equal(run(owner, ['worktree', 'add', '-q', '-b', `goal/${name}`, path, 'origin/main']).status, 0);
        return path;
      };
      const commit = (path, file) => {
        writeFileSync(join(path, file), `${file}\n`);
        assert.equal(run(path, ['add', file]).status, 0);
        assert.equal(run(path, ['commit', '-q', '-m', file]).status, 0);
        return run(path, ['rev-parse', 'HEAD']).stdout.trim();
      };
      // `real` has its one commit pushed; `unpushed` has one pushed and one that is not.
      const real = checkout('real');
      const pushedHead = commit(real, 'pushed.txt');
      assert.equal(run(real, ['push', '-q', 'origin', 'goal/real']).status, 0);
      const unpushed = checkout('unpushed');
      commit(unpushed, 'first.txt');
      assert.equal(run(unpushed, ['push', '-q', 'origin', 'goal/unpushed']).status, 0);
      commit(unpushed, 'second.txt');
      ageEverything(join(goals, 'real'), OLD);
      ageEverything(join(goals, 'unpushed'), OLD);
      const doors = m.doors({
        repos: [{ name: 'memoro', path: owner }],
        git: (cwd, args) => { const r = run(cwd, args); return r.status === 0 ? r.stdout : null; },
        openIn: () => [],
        goalWorktreeLock: (fn) => fn(),
        removeWorktree: (repo, target) => run(repo, ['worktree', 'remove', target]).status === 0,
      });
      const preview = runTidy(doors);
      assert.deepEqual(paths(ruled(preview.list, 'P')), [real], JSON.stringify(preview.list.kept.filter((item) => item.path.includes('/goals/'))));
      assert.match(preview.list.targets.find((item) => item.path === real).why, /1 commit, all on origin\/goal\/real/u);
      assert.match(keptOf(preview.list, unpushed).why, /commits beyond origin\/main \(2\) that are not on origin\/goal\/unpushed/u);
      const applied = applyTidy({ listPath: preview.listPath, facts: preview.facts, ...doors });
      assert.deepEqual(applied.applied.map((item) => [item.path, item.ok]), [[real, true]], JSON.stringify(applied.applied));
      assert.equal(existsSync(real), false, 'the checkout is gone');
      const ref = run(owner, ['show-ref', '--verify', 'refs/heads/goal/real']);
      assert.equal(ref.status, 0, 'the branch stays');
      assert.ok(ref.stdout.startsWith(pushedHead), 'and still names the pushed commit');
      const again = addGoalWorktree({
        git: (cwd, args) => { const r = run(cwd, args); return { ok: r.status === 0, stdout: r.stdout, stderr: r.stderr }; },
        bare: owner, path: real, goal: 'real',
      });
      assert.deepEqual([again.ok, again.existed, again.branch], [true, true, 'goal/real']);
      assert.equal(run(real, ['rev-parse', 'HEAD']).stdout.trim(), pushedHead, 'the same HEAD');
    } finally { m.cleanup(); }
  });
});

describe('layout 2: programs/, runner/step/ and runner/deps/', () => {
  it('every spelling is its own area, never one bucket for programs/ or runner/', () => {
    assert.equal(areaOf(`${ROOT}/programs/p`, ROOT), 'programs/p');
    assert.equal(areaOf(`${ROOT}/programs/p/project`, ROOT), 'programs/p');
    assert.equal(areaOf(`${ROOT}/runner/step/x/memoro`, ROOT), 'runner/step/x');
    assert.equal(areaOf(`${ROOT}/runner/deps/deps-a/memoro`, ROOT), 'runner/deps/deps-a');
    assert.equal(areaOf(`${ROOT}/programs`, ROOT), null);
    assert.equal(areaOf(`${ROOT}/runner/step`, ROOT), null);
    assert.equal(areaOf(`${ROOT}/runner/deps`, ROOT), null);
    assert.equal(areaOf(`${ROOT}/runner/log`, ROOT), 'runner', 'no area: the first segment, as before');
    assert.equal(areaOf(`${ROOT}/brief`, ROOT), 'brief');
  });

  it('a transcript standing in programs/<p> falls under G, and the newest of each programme stays', () => {
    const plan = tidyPlan(facts({
      transcripts: [
        transcript(1, { path: `/c/projects/-w-programs-a/${ID(1)}.jsonl`, cwd: `${ROOT}/programs/a`, mtime_ms: OLD }),
        transcript(2, { path: `/c/projects/-w-programs-a/${ID(2)}.jsonl`, cwd: `${ROOT}/programs/a`, mtime_ms: OLD - DAY }),
        transcript(3, { path: `/c/projects/-w-programs-b/${ID(3)}.jsonl`, cwd: `${ROOT}/programs/b/memoro`, mtime_ms: OLD - 2 * DAY }),
      ],
    }));
    assert.deepEqual(plan.targets.map((item) => [item.path, item.rule]), [[`/c/projects/-w-programs-a/${ID(2)}.jsonl`, 'G']]);
    assert.match(plan.targets[0].why, /\(programs\/a\)$/u);
    assert.equal(keptOf(plan, `/c/projects/-w-programs-a/${ID(1)}.jsonl`).why, 'the newest of its directory');
    assert.equal(keptOf(plan, `/c/projects/-w-programs-b/${ID(3)}.jsonl`).why, 'the newest of its directory');
  });

  it('T4 keeps the newest of each runner/step and runner/deps area, not one for all of runner/', () => {
    const plan = tidyPlan(facts({
      transcripts: [
        transcript(1, { cwd: `${ROOT}/runner/step/a/memoro`, mtime_ms: OLD }),
        transcript(2, { cwd: `${ROOT}/runner/step/a`, mtime_ms: OLD - DAY }),
        transcript(3, { cwd: `${ROOT}/runner/step/b/memoro`, mtime_ms: OLD - 2 * DAY }),
        transcript(4, { cwd: `${ROOT}/runner/deps/deps-a/memoro`, mtime_ms: OLD - 3 * DAY }),
      ],
    }));
    assert.deepEqual(paths(plan.targets), [transcript(2).path]);
    assert.equal(plan.targets[0].why, 'older than 14 days and not runner/step/a\'s latest');
    for (const n of [1, 3, 4]) assert.equal(keptOf(plan, transcript(n).path).rule, 'T4');
  });

  it('X walks programs/: the goals directory is skipped, a merged worktree goes through the root check', () => {
    const m = machine();
    try {
      layout2(m);
      const area = join(m.work, 'programs', 'mc');
      for (const name of ['memoro', 'memoro-cli', 'wt-a']) m.write(join(area, name, '.git'), 'gitdir: /fake');
      goal(m, 'layout', 'build');
      const { list, outcome } = runTidy({ ...m.doors(), apply: true });
      assert.deepEqual(list.targets.map((item) => [item.path, item.kind, item.rule]), [[join(area, 'wt-a'), 'plan-worktree', 'X']]);
      assert.equal(keptOf(list, join(area, 'memoro')).rule, 'plan-checkout');
      assert.ok(![...list.targets, ...list.kept].some((item) => item.path.startsWith(join(area, 'goals'))), 'the goals directory is not a worktree');
      assert.deepEqual(outcome.applied.map((item) => [item.path, item.ok]), [[join(area, 'wt-a'), true]]);
      assert.ok(existsSync(join(area, 'goals', 'layout', 'GOAL.json')));
    } finally { m.cleanup(); }
  });
});

describe('(K) slug directories no repository mc knows has, under the gate, its cache and the selection state', () => {
  /** The one repository the tests know: its bare path and its checkout. */
  const repos = (m) => [{ name: 'memoro', path: join(m.home, 'repos', 'memoro.git'), checkout: join(m.home, 'repos', 'memoro') }];

  /** A slug directory with one file in it, its directories last touched at `at` too: `newestMtime` reads them. */
  function slugTree(m, path, at = OLD) {
    m.write(join(path, 'node_modules', 'x.js'), 'x', at);
    for (const dir of [path, join(path, 'node_modules')]) utimesSync(dir, new Date(at), new Date(at));
    return path;
  }

  it('gatherTidyFacts names the slug directories of the three roots, and knows the ones a repository mc knows has', () => {
    const m = machine();
    try {
      const known = repoFileSlug(repos(m)[0].path);
      slugTree(m, join(m.work, 'gate', known));
      slugTree(m, join(m.work, 'gate', `${known}-freshen`));
      slugTree(m, join(m.work, 'gate', 'old-12345678'));
      slugTree(m, join(m.work, 'gate-cache', 'memoro-a66fc130'));
      slugTree(m, join(m.home, 'mchome', 'selection', 'memoro-1ee6756a'));
      m.write(join(m.work, 'gate', 'stray.txt'));
      const items = Object.fromEntries(gatherTidyFacts(m.doors({ repos: repos(m) })).cache_slugs.map((item) => [item.slug, item]));
      assert.deepEqual(Object.keys(items).sort(), [known, `${known}-freshen`, 'memoro-1ee6756a', 'memoro-a66fc130', 'old-12345678'].sort());
      assert.equal(items[known].known, true);
      assert.equal(items[`${known}-freshen`].known, true);
      assert.equal(items['old-12345678'].known, false);
      assert.deepEqual(items['old-12345678'].live, []);
      assert.equal(items['memoro-1ee6756a'].kind, 'selection-slug');
      assert.equal(items['memoro-1ee6756a'].path, join(m.home, 'mchome', 'selection', 'memoro-1ee6756a'));
      assert.equal(items['memoro-a66fc130'].kind, 'gate-cache-slug');
    } finally { m.cleanup(); }
  });

  it('a root that cannot be read gives no items, and the plan keeps the rest', () => {
    const m = machine();
    try {
      const facts = gatherTidyFacts(m.doors({ repos: repos(m) }));
      assert.deepEqual(facts.cache_slugs, []);
    } finally { m.cleanup(); }
  });

  it('orphanSlug keeps a known slug, a slug with a process in it, and one touched within a day; it throws on an error', () => {
    const orphan = { path: '/x/gate/old-12345678', kind: 'gate-slug', slug: 'old-12345678', known: false, live: [], newest_ms: OLD, bytes: 0 };
    assert.deepEqual(orphanSlug({ ...orphan, known: true }, NOW), { target: false, why: 'a repository mc knows uses it' });
    assert.deepEqual(orphanSlug({ ...orphan, live: [42, 77] }, NOW), { target: false, why: 'process 42, 77 stands in it' });
    assert.deepEqual(orphanSlug({ ...orphan, newest_ms: NOW - HOUR }, NOW), { target: false, why: 'touched in the last day' });
    assert.deepEqual(orphanSlug(orphan, NOW), { target: true, why: 'no repository mc knows has the slug old-12345678' });
    assert.throws(() => orphanSlug({ ...orphan, error: 'EACCES: permission denied' }, NOW), /EACCES/u);
    assert.throws(() => orphanSlug({ ...orphan, live: null }, NOW), /could not tell whether a process stands in it/u);
  });

  it('tidyPlan removes one unknown slug under each root and keeps the known ones, by rule K', () => {
    const slug = (kind, name, over = {}) => ({ path: `/x/${kind}/${name}`, kind, slug: name, known: false, live: [], newest_ms: OLD, bytes: 7, ...over });
    const items = ['gate-cache-slug', 'gate-slug', 'selection-slug'].flatMap((kind) => [
      slug(kind, 'memoro.git-17111bc1', { known: true, newest_ms: null, bytes: 0 }),
      slug(kind, 'old-12345678'),
    ]);
    const plan = tidyPlan(facts({ cache_slugs: items }));
    assert.deepEqual(ruled(plan, 'K').map((item) => [item.path, item.kind, item.bytes]), [
      ['/x/gate-cache-slug/old-12345678', 'gate-cache-slug', 7],
      ['/x/gate-slug/old-12345678', 'gate-slug', 7],
      ['/x/selection-slug/old-12345678', 'selection-slug', 7],
    ]);
    for (const kind of ['gate-cache-slug', 'gate-slug', 'selection-slug']) {
      assert.equal(keptOf(plan, `/x/${kind}/memoro.git-17111bc1`).rule, 'K');
      assert.equal(keptOf(plan, `/x/${kind}/memoro.git-17111bc1`).why, 'a repository mc knows uses it');
    }
  });

  it('outsideRoots accepts a direct child of the selection root and refuses one nested two levels deep', () => {
    const m = machine();
    try {
      const roots = tidyRoots(m.env);
      const direct = join(roots.selection, 'memoro-1ee6756a');
      const nested = join(roots.selection, 'memoro-1ee6756a', 'deeper');
      mkdirSync(nested, { recursive: true });
      assert.equal(outsideRoots({ kind: 'selection-slug', path: direct }, roots), null);
      assert.match(outsideRoots({ kind: 'selection-slug', path: nested }, roots), /^not the shape a selection-slug has/u);
    } finally { m.cleanup(); }
  });

  it('--apply removes an unknown slug tree that is read-only inside, and keeps a known one', () => {
    const m = machine();
    try {
      const known = slugTree(m, join(m.work, 'gate', repoFileSlug(repos(m)[0].path)));
      const orphan = slugTree(m, join(m.work, 'gate', 'old-12345678'));
      const inner = join(orphan, 'node_modules');
      chmodSync(join(inner, 'x.js'), 0o444);
      chmodSync(inner, 0o555);
      chmodSync(orphan, 0o555);
      const { outcome } = runTidy({ ...m.doors({ repos: repos(m) }), apply: true });
      assert.equal(existsSync(orphan), false);
      assert.equal(outcome.applied.find((item) => item.path === orphan).ok, true);
      assert.ok(existsSync(known));
    } finally { m.cleanup(); }
  });

  it('put to use before its turn, a slug directory stays: a repository mc knows has its slug now', () => {
    const m = machine();
    try {
      const known = repos(m);
      const late = { name: 'late', path: join(m.home, 'repos', 'late.git'), checkout: join(m.home, 'repos', 'late') };
      const orphan = slugTree(m, join(m.work, 'gate', repoFileSlug(late.path)));
      const { refused } = usedBeforeItsTurn(m.doors({ repos: known }), () => { known.push(late); });
      assert.deepEqual(refused, { [orphan]: 're-check: a repository mc knows uses it' });
      assert.ok(existsSync(orphan));
    } finally { m.cleanup(); }
  });
});

describe('(A) gate-cache entries under a known slug, by their last use', () => {
  const repos = (m) => [{ name: 'memoro', path: join(m.home, 'repos', 'memoro.git'), checkout: join(m.home, 'repos', 'memoro') }];
  const entry = (over = {}) => ({ path: '/x/gate-cache/memoro.git-17111bc1/k', key: 'k', staging: false, at: null, newest_ms: OLD, bytes: 0, ...over });

  /** A known slug's cache: one entry used two days ago, one whose meta says OLD, one with no meta, and a staging a killed store left. */
  function cacheOf(m) {
    const cache = join(m.work, 'gate-cache', repoFileSlug(repos(m)[0].path));
    const dirs = { used: join(cache, 'used'), idle: join(cache, 'idle'), bare: join(cache, 'bare'), staging: join(cache, 'killed.tmp-4242') };
    m.write(join(dirs.used, 'meta.json'), JSON.stringify({ key: 'used', at: NOW - 2 * DAY }));
    m.write(join(dirs.idle, 'meta.json'), JSON.stringify({ key: 'idle', at: OLD }));
    for (const dir of Object.values(dirs)) if (dir !== dirs.used) m.write(join(dir, 'node_modules', 'x.js'), 'x', OLD);
    for (const dir of Object.values(dirs)) utimesSync(dir, new Date(OLD), new Date(OLD));
    return dirs;
  }

  it('staleGateCacheEntry: used in the last fourteen days is kept, unused for fifteen is a target; meta.at beats the directory', () => {
    assert.deepEqual(staleGateCacheEntry(entry({ at: NOW - 13 * DAY }), NOW), { target: false, why: 'used in the last 14 days' });
    assert.deepEqual(staleGateCacheEntry(entry({ at: NOW - 15 * DAY }), NOW), { target: true, why: 'no round has used it for 15 days' });
    assert.equal(staleGateCacheEntry(entry({ at: NOW - HOUR, newest_ms: OLD }), NOW).target, false);
  });

  it('staleGateCacheEntry: without a meta its directory\'s mtime decides', () => {
    assert.deepEqual(staleGateCacheEntry(entry({ at: null, newest_ms: OLD }), NOW), { target: true, why: 'no round has used it for 30 days' });
  });

  it('staleGateCacheEntry: staging is a target once a day old, and kept while a store may be running', () => {
    assert.deepEqual(staleGateCacheEntry(entry({ staging: true, newest_ms: NOW - HOUR }), NOW), { target: false, why: 'a store may be running' });
    assert.deepEqual(staleGateCacheEntry(entry({ staging: true, newest_ms: NOW - 2 * DAY }), NOW), { target: true, why: 'a store that never finished' });
  });

  it('staleGateCacheEntry: an error throws, and a time that is not known is never a target', () => {
    assert.throws(() => staleGateCacheEntry(entry({ error: 'EACCES: permission denied' }), NOW), /EACCES/u);
    assert.throws(() => staleGateCacheEntry(entry({ at: null, newest_ms: null }), NOW), /could not tell when it was last used/u);
  });

  it('tidyPlan: a target is rule A under its kind, a keep is A, and an error keeps with its error', () => {
    const cache = (key, over = {}) => ({ path: `/x/gate-cache/memoro.git-17111bc1/${key}`, key, staging: key.includes('.tmp-'), at: null, newest_ms: OLD, bytes: 9, ...over });
    const plan = tidyPlan(facts({
      gate_cache_entries: [cache('used', { at: NOW - 2 * DAY }), cache('idle', { at: OLD }), cache('killed.tmp-4242'), cache('broken', { error: 'EACCES' })],
    }));
    assert.deepEqual(plan.targets.map((item) => [item.path, item.kind, item.rule, item.why, item.bytes]), [
      [cache('idle').path, 'gate-cache-entry', 'A', 'no round has used it for 30 days', 9],
      [cache('killed.tmp-4242').path, 'gate-cache-entry', 'A', 'a store that never finished', 9],
    ]);
    assert.equal(keptOf(plan, cache('used').path).rule, 'A');
    assert.equal(keptOf(plan, cache('used').path).why, 'used in the last 14 days');
    assert.deepEqual(keptOf(plan, cache('broken').path), { path: cache('broken').path, rule: 'error', why: 'error: EACCES' });
  });

  it('gatherTidyFacts judges every entry of a known slug: meta.at decides, a missing meta falls back to the mtime, staging by its age', () => {
    const m = machine();
    try {
      const { used, idle, bare, staging } = cacheOf(m);
      const items = Object.fromEntries(gatherTidyFacts(m.doors({ repos: repos(m) })).gate_cache_entries.map((item) => [item.key, item]));
      assert.equal(items.used.at, NOW - 2 * DAY);
      assert.equal(items.bare.at, null);
      assert.equal(items.bare.newest_ms, OLD);
      assert.equal(items['killed.tmp-4242'].staging, true);
      const { list } = runTidy(m.doors({ repos: repos(m) }));
      assert.deepEqual(ruled(list, 'A').map((item) => item.path).sort(), [idle, bare, staging].sort());
      assert.ok(ruled(list, 'A').every((item) => item.kind === 'gate-cache-entry' && item.bytes > 0));
      assert.equal(keptOf(list, used).rule, 'A');
      assert.equal(keptOf(list, used).why, 'used in the last 14 days');
    } finally { m.cleanup(); }
  });

  it('--apply removes a stale entry through rmTree, read-only files and all, and keeps the one used', () => {
    const m = machine();
    try {
      const { used, idle } = cacheOf(m);
      chmodSync(join(idle, 'node_modules', 'x.js'), 0o444);
      chmodSync(join(idle, 'node_modules'), 0o555);
      chmodSync(idle, 0o555);
      const { outcome } = runTidy({ ...m.doors({ repos: repos(m) }), apply: true });
      assert.equal(existsSync(idle), false);
      assert.equal(outcome.applied.find((item) => item.path === idle).ok, true);
      assert.ok(existsSync(used));
    } finally { m.cleanup(); }
  });

  it('outsideRoots accepts <gate-cache>/<slug>/<key> as an entry and refuses <gate-cache>/<slug> as one', () => {
    const m = machine();
    try {
      const roots = tidyRoots(m.env);
      const entryPath = join(roots.gate_cache, 'memoro-a66fc130', 'k1');
      mkdirSync(entryPath, { recursive: true });
      assert.equal(outsideRoots({ kind: 'gate-cache-entry', path: entryPath }, roots), null);
      assert.match(outsideRoots({ kind: 'gate-cache-entry', path: join(roots.gate_cache, 'memoro-a66fc130') }, roots), /^not the shape a gate-cache-entry has/u);
    } finally { m.cleanup(); }
  });

  it('put to use before its turn, an entry stays: a round used it, a process stands in it, or a file in it is open', () => {
    const m = machine();
    try {
      const { idle, bare, staging } = cacheOf(m);
      let open = false;
      const openIn = (path) => (open && path === staging ? [99] : []);
      const { refused } = usedBeforeItsTurn(m.doors({ repos: repos(m), openIn }), () => {
        writeFileSync(join(idle, 'meta.json'), JSON.stringify({ key: 'idle', at: NOW }));
        m.cwds.push({ pid: 99, cwd: bare });
        open = true;
      });
      assert.deepEqual(refused, {
        [idle]: 're-check: used in the last 14 days',
        [bare]: 're-check: process 99 stands in it',
        [staging]: 're-check: process 99 holds a file open in it',
      });
      for (const path of Object.keys(refused)) assert.ok(existsSync(path), path);
    } finally { m.cleanup(); }
  });
});

describe('the list file and the apply', () => {
  it('a dry run writes the list whole, every target and keep with its rule', () => {
    const m = machine();
    try {
      const area = planArea(m);
      const { list, listPath, outcome } = runTidy(m.doors());
      assert.equal(outcome, null);
      assert.equal(listPath, join(m.work, 'runner', 'tidy', '20261012T120000Z.json'));
      const written = JSON.parse(readFileSync(listPath, 'utf8'));
      assert.deepEqual(written, list);
      assert.equal(written.rules_version, 17, 'rules version 17 adds desk targets to the list');
      assert.equal(written.person, false, 'the list says whose run it was');
      assert.equal(written.pressure, false);
      for (const item of written.targets) assert.deepEqual(Object.keys(item).sort(), ['bytes', 'kind', 'path', 'rule', 'why']);
      for (const item of written.kept) assert.deepEqual(Object.keys(item).sort(), ['path', 'rule', 'why']);
      assert.ok(written.targets.length > 0, 'it has a target to list');
      assert.ok(existsSync(join(area, 'wt-a')), 'a dry run removes nothing');
      assert.equal(runTidy(m.doors()).listPath, join(m.work, 'runner', 'tidy', '20261012T120000Z-2.json'));
    } finally { m.cleanup(); }
  });

  it('the list is written before the first removal, and applied is appended to it', () => {
    const m = machine();
    try {
      // Two transcripts whose directory is gone (T3), each with its <uuid>/ beside it.
      const mine = [1, 2].flatMap((n) => {
        const file = join(m.projects, '-gone', `${ID(n)}.jsonl`);
        m.write(file, m.head(join(m.home, 'gone')));
        m.write(join(m.projects, '-gone', ID(n), 'tool.txt'));
        return [file, join(m.projects, '-gone', ID(n))];
      });
      const order = [];
      const write = (path, value) => { order.push(['write', value.applied ? 'applied' : 'list']); mkdirSync(join(path, '..'), { recursive: true }); writeFileSync(path, JSON.stringify(value)); };
      const remove = (path) => { order.push(['remove', path]); rmSync(path, { recursive: true }); };
      const { listPath, outcome } = runTidy({ ...m.doors(), apply: true, write, remove });
      assert.deepEqual(order[0], ['write', 'list']);
      assert.deepEqual(order.at(-1), ['write', 'applied']);
      assert.ok(order.slice(1, -1).every(([what]) => what === 'remove'));
      for (const file of mine) assert.equal(existsSync(file), false, file);
      const written = JSON.parse(readFileSync(listPath, 'utf8'));
      assert.equal(written.applied.length, 2);
      assert.ok(written.applied.every((item) => item.ok));
      assert.equal(outcome.removed, 2);
    } finally { m.cleanup(); }
  });

  it('a rule that flips between the list and the apply keeps its target', () => {
    const m = machine();
    try {
      const area = planArea(m);
      const { listPath, facts } = runTidy(m.doors());
      m.worktreeState['wt-a'] = { uncommitted: 1 };
      const outcome = applyTidy({ listPath, facts, ...m.doors() });
      assert.deepEqual(m.released, []);
      assert.ok(existsSync(join(area, 'wt-a')));
      assert.deepEqual(outcome.applied, [{ path: join(area, 'wt-a'), ok: false, why: 're-check: 1 uncommitted' }]);
      assert.equal(outcome.kept, 1);
    } finally { m.cleanup(); }
  });

  it('a hand-edited list naming a path outside the roots, or the wrong shape inside one, is refused', () => {
    const m = machine();
    try {
      const outside = join(m.home, 'elsewhere', 'precious.json');
      const memory = join(m.projects, '-p', 'memory', `${ID(7)}.jsonl`);
      const project_log = join(m.home, 'repos', 'memoro-cli', 'docs', 'project', 'project_log.md');
      for (const path of [outside, memory, project_log]) m.write(path);
      mkdirSync(join(m.work, 'runner', 'projects'), { recursive: true });
      const listPath = join(m.work, 'runner', 'tidy', '20261012T110000Z.json');
      m.write(listPath, JSON.stringify({
        at: 'x', rules_version: 1, kept: [],
        targets: [
          { path: outside, kind: 'register', rule: 'P', why: 'edited', bytes: 1 },
          { path: memory, kind: 'transcript', rule: 'T3', why: 'edited', bytes: 1 },
          { path: project_log, kind: 'session-log', rule: 'P', why: 'edited', bytes: 1 },
          { path: join(m.work, 'work'), kind: 'work-area', rule: 'W', why: 'edited', bytes: 1 },
        ],
      }));
      const outcome = applyTidy({ listPath, facts: {}, ...m.doors() });
      assert.equal(outcome.removed, 0);
      assert.ok(outcome.applied.every((item) => !item.ok && /^(refused|error): /u.test(item.why)), JSON.stringify(outcome.applied));
      for (const path of [outside, memory, project_log]) assert.ok(existsSync(path), path);
    } finally { m.cleanup(); }
  });

  it(`the newest ${LIST_KEEP} list files are kept`, () => {
    const m = machine();
    try {
      for (let n = 0; n < LIST_KEEP + 3; n += 1) m.write(join(m.work, 'runner', 'tidy', `202609${String(n + 1).padStart(2, '0')}T000000Z.json`), '{}');
      const { listPath } = runTidy({ ...m.doors(), apply: true });
      const left = readdirSync(join(m.work, 'runner', 'tidy')).sort();
      assert.equal(left.length, LIST_KEEP);
      assert.equal(left.at(-1), listPath.split('/').at(-1));
    } finally { m.cleanup(); }
  });
});

describe('the printout', () => {
  const list = {
    at: 'x', rules_version: 1, days: 14,
    targets: [
      ...Array.from({ length: 12 }, (_, n) => ({ path: `/c/projects/-p/${ID(n)}.jsonl`, kind: 'transcript', rule: 'T3', why: 'its directory is gone', bytes: 1e8 })),
      { path: '/w/plan/mc/wt-a', kind: 'plan-worktree', rule: 'X', why: '#12 merged at this tip', bytes: 2e9 },
    ],
    kept: [
      { path: '/w/work/x', rule: 'W', why: 'memoro: 3 uncommitted' },
      { path: '/w/programs/mc/memoro', rule: 'plan-checkout', why: 'its programme has a goal that is not finished' },
      { path: '/w/plan/mc/wt-b', rule: 'X', why: '2 uncommitted' },
    ],
  };
  const capture = () => { const out = []; return { out, stdout: { write: (text) => out.push(text) } }; };

  const noDocker = async () => null;

  it('says after the disk line that a cleanup is going, and how far it has come', async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'mc-tidy-claim-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    mkdirSync(join(root, 'runner'), { recursive: true });
    const since = '2026-08-29T11:34:00Z';
    writeFileSync(join(root, 'runner', 'cleanup.json'), JSON.stringify({
      pid: process.pid, token: 't', kind: 'for space', since, before_bytes: null, progress: { phase: 'removing', total: 340, removed: 129, at: since },
    }));
    const { out, stdout } = capture();
    await tidyCommand({ apply: false, days: 14 }, {
      stdout, tidy: () => ({ list, listPath: '/w/runner/tidy/l.json', outcome: null }), docker: noDocker, disk: () => realDisk({ MC_WORK_ROOT: root }),
    });
    const lines = out.join('').split('\n');
    const at = lines.findIndex((line) => line.startsWith('disk: '));
    assert.equal(lines[at + 1], `disk: cleaning since ${clockTime(since)} (for space) — 129 of 340 removed, unknown back (measured)`);
  });

  it('a dry run gives counts and bytes per rule, the first ten targets, the keeps worth reading, and the list', async () => {
    const { out, stdout } = capture();
    const code = await tidyCommand({ apply: false, days: 14 }, { stdout, tidy: () => ({ list, listPath: '/w/runner/tidy/l.json', outcome: null }), docker: noDocker });
    const text = out.join('');
    assert.equal(code, 0);
    assert.match(text, /T3 +12 /u);
    assert.match(text, /X +1 /u);
    assert.match(text, /the first 10 of 13/u);
    assert.match(text, /X {2}\/w\/plan\/mc\/wt-b — 2 uncommitted/u);
    assert.match(text, /W {2}\/w\/work\/x — memoro: 3 uncommitted/u, 'a retired workarea kept is said, with why');
    assert.doesNotMatch(text, /programs\/mc\/memoro/u, 'a checkout kept for an open goal is the ordinary case');
    assert.match(text, /list: \/w\/runner\/tidy\/l\.json/u);
  });

  it('--apply says what it freed and what the re-check kept; --json is the list', async () => {
    const outcome = { applied: [{ path: '/w/plan/mc/wt-a', ok: false, why: 're-check: 1 uncommitted' }], freed: 1.2e9, removed: 12, kept: 1 };
    const { out, stdout } = capture();
    assert.equal(await tidyCommand({ apply: true, days: 14 }, { stdout, tidy: () => ({ list, listPath: '/l.json', outcome }), docker: noDocker }), 1);
    assert.match(out.join(''), /freed 1\.20 GB in 12 items \(estimated from the list\), kept 1 on re-check/u);
    const json = capture();
    await tidyCommand({ json: true, days: 14 }, { stdout: json.stdout, tidy: () => ({ list, listPath: '/l.json', outcome: null }), docker: noDocker });
    assert.deepEqual(JSON.parse(json.out.join('')), list);
  });

  it('mc tidy shows only current disk state while --json keeps named cleanup and refusal history', async () => {
    const at = { at: '2026-10-12T11:00:00.000Z', trigger: 'monitor', measured_delta_bytes: 3e9, estimate_bytes: 11e9, failed: true };
    const refusal = { at: '2026-10-12T10:00:00.000Z', available_bytes: 25.3e9, reason: 'below 30 GB' };
    const cases = [
      [45e9, null, ['disk: 45.0 GB free (measured) — healthy; cleanup below 30.0 GB, reserve 20.0 GB']],
      [39.5e9, { status: 'healthy', shortfall_bytes: 0.5e9, last_cleanup: { ...at, outcome: 'shortfall' }, last_refusal: refusal }, [
        'disk: 39.5 GB free (measured) — healthy; cleanup below 30.0 GB, reserve 20.0 GB',
      ]],
      [20e9, { status: 'healthy', last_cleanup: { ...at, outcome: 'shortfall' }, last_refusal: refusal }, [
        'disk: 20.0 GB free (measured) — cleanup below 30.0 GB; new work allowed at 20.0 GB',
      ]],
      [17e9, { status: 'pressure', cooldown_until: '2026-10-12T12:05:00.000Z', last_cleanup: { ...at, outcome: 'shortfall' }, last_refusal: refusal }, [
        'disk: 17.0 GB free (measured) — below 20.0 GB: new sessions, deploys and Docker starts wait',
        'disk: next pass after 2026-10-12T12:05Z',
      ]],
      [17e9, { status: 'pressure', cooldown_until: '2026-10-12T11:59:00.000Z', last_cleanup: { ...at, outcome: 'shortfall' }, last_refusal: refusal }, [
        'disk: 17.0 GB free (measured) — below 20.0 GB: new sessions, deploys and Docker starts wait',
      ]],
      [null, { status: 'pressure', last_cleanup: { ...at, outcome: 'shortfall' }, last_refusal: refusal }, [
        'disk: free space could not be measured — new sessions, deploys and Docker starts are refused',
      ]],
    ];
    for (const [free, state, lines] of cases) {
      const disk = () => diskSummary({ path: '/w/runner/scratch', stateDir: '/w/runner', read: () => JSON.stringify(state), freeBytes: () => free, nowMs: NOW });
      const { out, stdout } = capture();
      await tidyCommand({ apply: false, days: 14 }, { stdout, tidy: () => ({ list, listPath: '/l.json', outcome: null }), docker: noDocker, disk });
      const said = out.join('').split('\n').filter((line) => line.startsWith('disk:'));
      assert.deepEqual(said, lines);
      const json = capture();
      await tidyCommand({ json: true, days: 14 }, { stdout: json.stdout, tidy: () => ({ list, listPath: '/l.json', outcome: null }), docker: noDocker, disk });
      const parsed = JSON.parse(json.out.join(''));
      assert.deepEqual([parsed.disk.available_bytes, parsed.disk.status, parsed.disk.last_cleanup?.measured_delta_bytes ?? null, parsed.disk.last_cleanup?.estimate_bytes ?? null, parsed.disk.last_cleanup?.failed ?? null, parsed.disk.last_refusal?.available_bytes ?? null],
        [free, free == null ? 'unknown' : free >= 30e9 ? 'healthy' : 'pressure', state?.last_cleanup ? 3e9 : null, state?.last_cleanup ? 11e9 : null, state?.last_cleanup ? true : null, state?.last_refusal?.available_bytes ?? null]);
      assert.deepEqual(parsed.targets, list.targets, 'the list is unchanged beside it');
    }
  });

  const pruned = (ok = true) => ({
    up: true, apply: true, reclaimable: null, reason: null,
    pruned: [{ what: 'images', ok, reclaimed: ok ? '12.4GB' : null, detail: ok ? null : 'daemon gone' }],
  });

  it('mc tidy asks Docker too, without starting it, and a failed prune exits 1', async () => {
    const asked = [];
    const docker = async (options) => { asked.push(options); return pruned(false); };
    const { out, stdout } = capture();
    const outcome = { applied: [], freed: 0, removed: 0, kept: 0 };
    assert.equal(await tidyCommand({ apply: true, days: 14 }, { stdout, tidy: () => ({ list, listPath: '/l.json', outcome }), docker }), 1);
    assert.deepEqual(asked, [{ apply: true }], 'no start: only --docker may start the runtime');
    assert.match(out.join(''), /docker: the images prune failed — daemon gone/u);
  });

  it('--docker runs Docker alone; with --apply it may start the runtime', async () => {
    let files = 0;
    const asked = [];
    const docker = async (options) => { asked.push(options); return pruned(); };
    const { out, stdout } = capture();
    const code = await tidyCommand({ apply: true, docker: true, days: 14 }, { stdout, tidy: () => { files += 1; }, docker });
    assert.equal(code, 0);
    assert.equal(files, 0, 'no list is written and no file removed');
    assert.equal(asked[0].apply, true);
    assert.equal(asked[0].start.run, 'mc tidy --docker');
    assert.match(out.join(''), /images unused for 3 days pruned — 12\.4GB reclaimed/u);

    const dry = capture();
    const stopped = { up: false, apply: false, reclaimable: null, pruned: [], reason: 'orbstack is not running' };
    assert.equal(await tidyCommand({ docker: true, days: 14 }, { stdout: dry.stdout, docker: async (options) => { asked.push(options); return stopped; } }), 0);
    assert.equal(asked[1].start, null, 'a dry run never starts it');
    assert.match(dry.out.join(''), /nothing pruned — orbstack is not running \(mc tidy --docker --apply starts it\)/u);
  });

  it('--docker takes --apply and --json, not --days', () => {
    assert.equal(parseTidyArgs(['--docker']).docker, true);
    assert.equal(parseTidyArgs(['--docker', '--apply']).apply, true);
    assert.ok(parseTidyArgs(['--docker', '--days', '3']).error);
    assert.equal(parseTidyArgs([]).docker, false);
  });
});

describe('(S) worktrees and DerivedData in ended runner sessions\' scratch directories', () => {
  /**
   * `~/mc/runner/scratch/` with one session directory per case. `git` answers
   * for each worktree by its path: status, HEAD and refs; the owning fake
   * repository records registrations, retained refs and removals.
   */
  function scratchMachine() {
    const m = machine();
    const root = tidyRoots(m.env).scratch;
    const answers = {};
    const opens = {};
    const removed = [];
    const refs = {};
    const refWrites = [];
    const actions = [];
    // The processes that exist, by pid, with their command lines: a runner pid is alive only when it is here.
    const processes = { 4242: 'node /opt/homebrew/bin/mc run', 5151: 'zsh -l' };
    const marker = (over = {}) => JSON.stringify({ schema: 'mc-scratch', version: 1, owner: 'runner', runner_pid: 4242, session: 'goal:mc/x', kind: 'build', stem: 's', started: '2026-10-12T08:00:00Z', ended: '2026-10-12T09:00:00Z', exit: 0, ...over });
    const area = (stem, { record = marker(), worktree = null, derived = false, evidence = true } = {}) => {
      const dir = join(root, stem);
      mkdirSync(dir, { recursive: true });
      if (record !== null) writeFileSync(join(dir, '.mc-scratch.json'), record);
      if (evidence) {
        writeFileSync(join(dir, 'gate.log'), 'red'); writeFileSync(join(dir, 'fault.patch'), 'diff');
        mkdirSync(join(m.work, 'runner', 'log'), { recursive: true });
        writeFileSync(join(m.work, 'runner', 'log', stem + '.json.err'), 'finished stderr');
        writeFileSync(join(m.work, 'runner', 'log', stem + '.jsonl'), 'finished stream');
      }
      if (worktree) {
        m.write(join(dir, 'replay', '.git'), 'gitdir: /fake', NOW);
        m.write(join(dir, 'replay', 'src.js'), 'x', NOW);
        answers[join(dir, 'replay')] = { status: '', refs: 'refs/heads/goal/x\n', head: 'a'.repeat(40), ...worktree };
      }
      if (derived) m.write(join(dir, 'DerivedData', 'Build', 'app.o'), 'o'.repeat(100), NOW);
      return dir;
    };
    const git = (cwd, args) => {
      const answer = answers[cwd];
      if (!answer) {
        if (args[0] === 'worktree' && args[1] === 'list') {
          return Object.entries(answers).filter(([, value]) => value.registered !== false).map(([path, value]) => 'worktree ' + path + '\nHEAD ' + value.head + '\n').join('\n');
        }
        if (args[0] === 'rev-parse' && args.includes('--verify')) return refs[cwd + ':' + args.at(-1)] ? refs[cwd + ':' + args.at(-1)] + '\n' : null;
        if (args[0] === 'update-ref') {
          const key = cwd + ':' + args[1];
          if (args[3] !== '0'.repeat(args[2].length) || refs[key]) return null;
          refs[key] = args[2]; refWrites.push([cwd, args[1], args[2], args[3]]); actions.push(['retain', cwd, args[1]]); return '';
        }
        return m.git(cwd, args);
      }
      if (args[0] === 'status') return answer.gitStatusFails ? null : answer.status;
      if (args[0] === 'rev-parse' && args.includes('--verify')) return answer.head + '\n';
      if (args[0] === 'for-each-ref') return answer.refs;
      if (args[0] === 'rev-parse' && args.includes('--git-common-dir')) return `${join(m.home, 'repos', 'memoro')}/.git\n`;
      return null;
    };
    const doors = (over = {}) => m.doors({
      git, openIn: (path) => (path in opens ? opens[path] : []),
      removeWorktree: (owner, path) => { removed.push([owner, path]); actions.push(['remove', owner, path]); rmSync(path, { recursive: true }); return true; },
      alive: (pid) => pid in processes,
      commandLine: (pid) => { if (!(pid in processes)) throw new Error(`no process ${pid}`); return processes[pid]; },
      ...over,
    });
    return { m, root, area, marker, answers, opens, removed, refs, refWrites, actions, doors, processes };
  }
  const exists = (path) => existsSync(path);

  it('an ended session\'s clean referenced worktree and DerivedData go; its logs, patch and record stay; every uncertain case stays with its reason', () => {
    const s = scratchMachine();
    try {
      const ended = s.area('ended', { worktree: {}, derived: true });
      const live = s.area('live', { derived: true });
      s.m.cwds = [{ pid: 1, cwd: '/' }, { pid: 50, cwd: join(live, 'sub') }];
      const running = s.area('running', { record: s.marker({ ended: undefined }), derived: true });
      const legacy = s.area('legacy', { record: null, derived: true, worktree: {} });
      mkdirSync(join(legacy, 'memory'), { recursive: true });
      writeFileSync(join(legacy, 'memory', 'MEMORY.md'), 'private note');
      writeFileSync(join(legacy, 'other-evidence.txt'), 'keep');
      const noReceipt = s.area('no-receipt', { record: null, worktree: {}, evidence: false });
      const unreadable = s.area('unreadable', { record: '{', derived: true });
      const foreign = s.area('foreign', { record: s.marker({ owner: 'person' }), derived: true });
      const dirty = s.area('dirty', { worktree: { status: ' M src.js\n' } });
      const orphan = s.area('orphan', { worktree: { refs: '' } });
      const open = s.area('open', { derived: true });
      s.opens[join(open, 'DerivedData')] = [77];
      const unknownOpen = s.area('unknown-open', { derived: true });
      s.opens[join(unknownOpen, 'DerivedData')] = null;

      const { list, outcome } = runTidy({ apply: true, ...s.doors() });
      assert.equal(list.person, false, 'ordinary unattended tidy selects rule S without person authority');
      assert.deepEqual(ruled(list, 'S').map((item) => [item.path, item.kind]).sort(), [
        [join(ended, 'DerivedData'), 'scratch-derived'], [join(ended, 'replay'), 'scratch-worktree'],
        [join(legacy, 'replay'), 'scratch-worktree'], [join(orphan, 'replay'), 'scratch-worktree'],
      ]);
      assert.equal(outcome.removed, 4);
      assert.deepEqual(s.removed, [
        [join(s.m.home, 'repos', 'memoro'), join(ended, 'replay')],
        [join(s.m.home, 'repos', 'memoro'), join(legacy, 'replay')],
        [join(s.m.home, 'repos', 'memoro'), join(orphan, 'replay')],
      ], 'every replay is removed through git in its actual owning repository');
      assert.ok(!exists(join(ended, 'replay')) && !exists(join(ended, 'DerivedData')));
      assert.ok(!exists(join(legacy, 'replay')) && exists(join(legacy, 'DerivedData')));
      const owner = join(s.m.home, 'repos', 'memoro');
      assert.deepEqual(s.refWrites, [[owner, 'refs/mc/retained-replay/' + 'a'.repeat(40), 'a'.repeat(40), '0'.repeat(40)]]);
      assert.ok(s.actions.findIndex((action) => action[0] === 'retain') < s.actions.findIndex((action) => action[2] === join(orphan, 'replay')), 'retention precedes detached worktree removal');
      for (const kept of ['gate.log', 'fault.patch', '.mc-scratch.json']) assert.ok(exists(join(ended, kept)), `${kept} stays`);
      for (const kept of ['gate.log', 'fault.patch']) assert.ok(exists(join(legacy, kept)), `legacy ${kept} stays`);
      for (const receipt of ['legacy.json.err', 'legacy.jsonl']) assert.ok(exists(join(s.m.work, 'runner', 'log', receipt)), `${receipt} stays`);
      for (const kept of ['memory/MEMORY.md', 'other-evidence.txt']) assert.ok(exists(join(legacy, kept)), `${kept} stays`);
      for (const receipt of ['ended.json.err', 'ended.jsonl']) assert.ok(exists(join(s.m.work, 'runner', 'log', receipt)), `${receipt} stays`);

      const why = (path) => keptOf(list, path)?.why;
      assert.equal(why(join(live, 'DerivedData')), 'process 50 stands in its scratch directory');
      assert.equal(why(join(running, 'DerivedData')), 'goal:mc/x has not recorded an end');
      assert.equal(why(join(legacy, 'DerivedData')), 'marker-less scratch data is not adopted');
      assert.match(why(join(noReceipt, 'replay')), /no-receipt\.json\.err/u);
      assert.match(why(join(unreadable, 'DerivedData')), /^its scratch directory's ownership record cannot be read/u);
      assert.equal(why(join(foreign, 'DerivedData')), 'its scratch directory\'s owner is not clear');
      assert.equal(why(join(dirty, 'replay')), '1 uncommitted change(s)');
      assert.equal(why(join(open, 'DerivedData')), 'process 77 holds a file open in it');
      assert.equal(why(join(unknownOpen, 'DerivedData')), 'error: could not tell whether a file in it is open');
      for (const dir of [live, running, legacy, unreadable, foreign, open, unknownOpen]) assert.ok(exists(join(dir, 'DerivedData')), `${dir} keeps its DerivedData`);
      for (const dir of [dirty, noReceipt]) assert.ok(exists(join(dir, 'replay', 'src.js')), `${dir} keeps its worktree`);
    } finally { s.m.cleanup(); }
  });

  it('a session with no recorded end counts as ended once its runner is gone, and a live runner, a standing process, an open file or an uncommitted change keeps it', () => {
    const s = scratchMachine();
    try {
      const gone = s.area('gone', { record: s.marker({ ended: undefined, runner_pid: 5150 }), worktree: {}, derived: true });
      const reused = s.area('reused', { record: s.marker({ ended: undefined, runner_pid: 5151 }), worktree: {} });
      const standing = s.area('standing', { record: s.marker({ ended: undefined, runner_pid: 5152 }), derived: true });
      s.m.cwds.push({ pid: 50, cwd: join(standing, 'sub') });
      const dirty = s.area('dirty', { record: s.marker({ ended: undefined, runner_pid: 5153 }), worktree: { status: ' M src.js\n' } });
      const open = s.area('open', { record: s.marker({ ended: undefined, runner_pid: 5154 }), derived: true });
      s.opens[join(open, 'DerivedData')] = [77];
      const live = s.area('live', { record: s.marker({ ended: undefined }), derived: true });

      const { list } = runTidy(s.doors());
      assert.deepEqual(ruled(list, 'S').map((item) => item.path).sort(), [join(gone, 'DerivedData'), join(gone, 'replay'), join(reused, 'replay')].sort());
      const targetOf = (path) => ruled(list, 'S').find((item) => item.path === path)?.why;
      assert.equal(targetOf(join(gone, 'DerivedData')), 'rebuildable DerivedData of session goal:mc/x, whose owning runner is gone (runner pid 5150 is not alive)');
      assert.equal(targetOf(join(gone, 'replay')), 'a clean worktree of session goal:mc/x, whose owning runner is gone (runner pid 5150 is not alive), its HEAD on refs/heads/goal/x');
      assert.equal(targetOf(join(reused, 'replay')), 'a clean worktree of session goal:mc/x, whose owning runner is gone (runner pid 5151 now runs zsh, not an mc runner), its HEAD on refs/heads/goal/x');
      assert.equal(keptOf(list, join(live, 'DerivedData'))?.why, 'goal:mc/x has not recorded an end');
      assert.equal(keptOf(list, join(standing, 'DerivedData'))?.why, 'process 50 stands in its scratch directory');
      assert.equal(keptOf(list, join(dirty, 'replay'))?.why, '1 uncommitted change(s)');
      assert.equal(keptOf(list, join(open, 'DerivedData'))?.why, 'process 77 holds a file open in it');
      for (const dir of [gone, reused, standing, dirty, open, live]) assert.ok(exists(dir), `${dir} is not removed by a list`);
    } finally { s.m.cleanup(); }
  });

  it('git is not asked about a worktree with a file open in it', () => {
    const s = scratchMachine();
    try {
      const open = join(s.area('open', { worktree: { status: ' M src.js\n' } }), 'replay');
      s.opens[open] = [77];
      const asked = [];
      const base = s.doors();
      const { list } = runTidy(s.doors({ git: (cwd, args) => { if (cwd === open) asked.push(args[0]); return base.git(cwd, args); } }));
      assert.equal(keptOf(list, open).why, 'process 77 holds a file open in it');
      assert.deepEqual(asked, []);
    } finally { s.m.cleanup(); }
  });

  it('an lsof that fails, including partial stdout, keeps every one with the error', () => {
    const s = scratchMachine();
    try {
      const ended = s.area('ended', { worktree: {}, derived: true });
      const partial = cwdsOfUser({ run: () => { throw Object.assign(new Error('partial'), { stdout: 'p111\nn/elsewhere\n' }); } });
      assert.deepEqual([...partial], [{ pid: 111, cwd: '/elsewhere' }]);
      const { list } = runTidy({ apply: true, ...s.doors({ cwds: () => partial }) });
      assert.deepEqual(ruled(list, 'S'), []);
      assert.equal(keptOf(list, join(ended, 'DerivedData')).why, 'error: lsof could not say who stands in it');
      assert.ok(exists(join(ended, 'replay', 'src.js')) && exists(join(ended, 'DerivedData')));
    } finally { s.m.cleanup(); }
  });

  it('the apply refuses a target whose owner changed since the list, and one whose path escapes the scratch root through a symlink', () => {
    const s = scratchMachine();
    try {
      const ended = s.area('ended', { derived: true });
      const escaped = s.area('escaped', { record: null, worktree: {} });
      const outside = join(s.m.home, 'elsewhere');
      mkdirSync(outside, { recursive: true });
      writeFileSync(join(outside, '.mc-scratch.json'), s.marker());
      s.m.write(join(outside, 'DerivedData', 'keep.o'), 'o', NOW);
      const externalWorktree = join(outside, 'external-replay');
      symlinkSync(outside, join(s.root, 'escape'));

      const { list, listPath, facts } = runTidy(s.doors());
      assert.deepEqual(ruled(list, 'S').map((item) => item.path).sort(), [join(ended, 'DerivedData'), join(s.root, 'escape', 'DerivedData'), join(escaped, 'replay')]);
      // Replace the listed checkout with a symlink to a real directory outside scratch.
      renameSync(join(escaped, 'replay'), externalWorktree);
      symlinkSync(externalWorktree, join(escaped, 'replay'));
      // Another session takes the directory over between the list and the apply.
      writeFileSync(join(ended, '.mc-scratch.json'), s.marker({ session: 'goal:mc/y', started: '2026-10-12T11:00:00Z' }));
      const { applied } = applyTidy({ listPath, facts, ...s.doors() });
      const outcomeOf = (path) => applied.find((item) => item.path === path);
      assert.deepEqual(outcomeOf(join(ended, 'DerivedData')), { path: join(ended, 'DerivedData'), ok: false, why: 're-check: its scratch directory\'s owner changed since the list' });
      assert.deepEqual(outcomeOf(join(s.root, 'escape', 'DerivedData')).ok, false);
      assert.match(outcomeOf(join(s.root, 'escape', 'DerivedData')).why, /^refused: not under /u);
      assert.equal(outcomeOf(join(escaped, 'replay')).ok, false);
      assert.match(outcomeOf(join(escaped, 'replay')).why, /^refused: not under /u);
      assert.ok(exists(join(ended, 'DerivedData')) && exists(join(outside, 'DerivedData', 'keep.o')));
    } finally { s.m.cleanup(); }
  });

  it('legacy completion needs both exact regular receipts and refuses dirty, active or open sessions', () => {
    const s = scratchMachine();
    try {
      const clean = s.area('clean-legacy', { record: null, worktree: {} });
      const noErr = s.area('no-err', { record: null, worktree: {} });
      unlinkSync(join(s.m.work, 'runner', 'log', 'no-err.json.err'));
      const noStream = s.area('no-stream', { record: null, worktree: {} });
      unlinkSync(join(s.m.work, 'runner', 'log', 'no-stream.jsonl'));
      const invalidReceipt = s.area('invalid-receipt', { record: null, worktree: {} });
      const escapedReceipt = join(s.m.home, 'outside.jsonl');
      s.m.write(escapedReceipt, 'not an in-root receipt');
      unlinkSync(join(s.m.work, 'runner', 'log', 'invalid-receipt.jsonl'));
      symlinkSync(escapedReceipt, join(s.m.work, 'runner', 'log', 'invalid-receipt.jsonl'));
      const noRegistration = s.area('no-registration', { record: null, worktree: { registered: false } });
      const gitFailure = s.area('git-failure', { record: null, worktree: { gitStatusFails: true } });
      const dirty = s.area('dirty-legacy', { record: null, worktree: { status: '?? new.js\n' } });
      const open = s.area('open-legacy', { record: null, worktree: {} });
      s.opens[open] = [91];
      const unknownOpen = s.area('unknown-open-legacy', { record: null, worktree: {} });
      s.opens[unknownOpen] = null;
      const active = s.area('active-legacy', { record: null, worktree: {} });
      s.m.cwds.push({ pid: 92, cwd: join(active, 'replay', 'src') });

      const { list, outcome } = runTidy({ apply: true, ...s.doors() });
      for (const dir of [noErr, noStream, invalidReceipt, noRegistration, gitFailure, dirty, open, unknownOpen, active]) assert.ok(exists(join(dir, 'replay', 'src.js')), `${dir} keeps its worktree`);
      assert.deepEqual(ruled(list, 'S').map((item) => item.path), [join(clean, 'replay')]);
      assert.deepEqual(outcome.applied.map((item) => [item.path, item.ok]), [[join(clean, 'replay'), true]]);
      assert.match(keptOf(list, join(noErr, 'replay')).why, /no-err\.json\.err/u);
      assert.match(keptOf(list, join(noStream, 'replay')).why, /no-stream\.jsonl/u);
      assert.match(keptOf(list, join(invalidReceipt, 'replay')).why, /stream receipt is not a regular file/u);
      assert.match(keptOf(list, join(noRegistration, 'replay')).why, /does not register/u);
      assert.match(keptOf(list, join(gitFailure, 'replay')).why, /git status could not be read/u);
      assert.equal(keptOf(list, join(dirty, 'replay')).why, '1 uncommitted change(s)');
      assert.equal(keptOf(list, join(open, 'replay')).why, 'process 91 holds a file open in its scratch session');
      assert.match(keptOf(list, join(unknownOpen, 'replay')).why, /could not tell whether a file in its scratch session is open/u);
      assert.equal(keptOf(list, join(active, 'replay')).why, 'process 92 stands in its scratch directory');
    } finally { s.m.cleanup(); }
  });

  it('dry-run creates no retention ref; apply refuses a changed HEAD, session identity or receipt', () => {
    const s = scratchMachine();
    try {
      const legacy = s.area('legacy', { record: null, worktree: { refs: '' } });
      const { list, listPath, facts } = runTidy(s.doors());
      assert.deepEqual(ruled(list, 'S').map((item) => item.path), [join(legacy, 'replay')]);
      assert.deepEqual(s.refs, {}, 'dry-run does not create any refs');
      s.answers[join(legacy, 'replay')].head = 'b'.repeat(40);
      const changedHead = applyTidy({ listPath, facts, ...s.doors() });
      assert.equal(changedHead.applied[0].ok, false);
      assert.match(changedHead.applied[0].why, /HEAD/u);
      assert.ok(exists(join(legacy, 'replay', 'src.js')));

      s.answers[join(legacy, 'replay')].head = 'a'.repeat(40);
      const identityPlan = runTidy(s.doors());
      const gitEntry = join(legacy, 'replay', '.git');
      unlinkSync(gitEntry);
      writeFileSync(gitEntry, 'gitdir: /replacement');
      const staleIdentity = applyTidy({ listPath: identityPlan.listPath, facts: identityPlan.facts, ...s.doors() });
      assert.equal(staleIdentity.applied[0].ok, false);
      assert.match(staleIdentity.applied[0].why, /identity/u);
      assert.ok(exists(join(legacy, 'replay', 'src.js')));

      const sessionPlan = runTidy(s.doors());
      const previousSession = legacy + '-old';
      renameSync(legacy, previousSession);
      mkdirSync(legacy);
      renameSync(join(previousSession, 'replay'), join(legacy, 'replay'));
      const replacedSession = applyTidy({ listPath: sessionPlan.listPath, facts: sessionPlan.facts, ...s.doors() });
      assert.equal(replacedSession.applied[0].ok, false);
      assert.match(replacedSession.applied[0].why, /identity/u);
      assert.ok(exists(join(legacy, 'replay', 'src.js')), 'the original replay under a replaced session survives');
      assert.ok(exists(join(previousSession, 'gate.log')), 'the previous session evidence survives');
      assert.deepEqual(s.removed, []);
      assert.deepEqual(s.refs, {}, 'a refused session replacement creates no retention refs');

      const refreshed = runTidy(s.doors());
      const receipt = join(s.m.work, 'runner', 'log', 'legacy.json.err');
      unlinkSync(receipt);
      writeFileSync(receipt, 'replacement receipt with different size');
      const stale = applyTidy({ listPath: refreshed.listPath, facts: refreshed.facts, ...s.doors() });
      assert.equal(stale.applied[0].ok, false);
      assert.match(stale.applied[0].why, /receipt/u);
      assert.ok(exists(join(legacy, 'replay', 'src.js')));
    } finally { s.m.cleanup(); }
  });

  it('a failed retention or non-forced Git removal keeps the replay worktree', () => {
    const s = scratchMachine();
    try {
      const legacy = s.area('legacy', { record: null, worktree: { refs: '' } });
      const plan = runTidy(s.doors());
      const failingGit = (cwd, args) => {
        if (args[0] === 'update-ref') return null;
        return s.doors().git(cwd, args);
      };
      const notRetained = applyTidy({ listPath: plan.listPath, facts: plan.facts, ...s.doors({ git: failingGit }) });
      assert.equal(notRetained.applied[0].ok, false);
      assert.match(notRetained.applied[0].why, /could not be retained/u);
      assert.ok(exists(join(legacy, 'replay', 'src.js')));

      const next = runTidy(s.doors());
      const refused = applyTidy({ listPath: next.listPath, facts: next.facts, ...s.doors({ removeWorktree: () => false }) });
      assert.deepEqual(refused.applied[0], { path: join(legacy, 'replay'), ok: false, why: 'git worktree remove refused' });
      assert.ok(exists(join(legacy, 'replay', 'src.js')));
    } finally { s.m.cleanup(); }
  });

  it('outsideRoots takes <scratch>/<stem>/<worktree> and <scratch>/<stem>/DerivedData, and nothing shallower or otherwise named', () => {
    const s = scratchMachine();
    try {
      const dir = s.area('ended', { worktree: {}, derived: true });
      const roots = tidyRoots(s.m.env);
      assert.equal(outsideRoots({ kind: 'scratch-worktree', path: join(dir, 'replay') }, roots), null);
      assert.equal(outsideRoots({ kind: 'scratch-derived', path: join(dir, 'DerivedData') }, roots), null);
      assert.match(outsideRoots({ kind: 'scratch-derived', path: join(dir, 'replay') }, roots), /^not the shape a scratch-derived has/u);
      assert.match(outsideRoots({ kind: 'scratch-worktree', path: dir }, roots), /^not the shape a scratch-worktree has/u);
    } finally { s.m.cleanup(); }
  });

  it('put to use before its turn, both kinds stay: the replay is dirty, the session of the DerivedData runs again', () => {
    const s = scratchMachine();
    try {
      const replay = s.area('replay', { worktree: {} });
      const built = s.area('built', { derived: true });
      const { refused } = usedBeforeItsTurn(s.doors(), () => {
        s.answers[join(replay, 'replay')].status = ' M src.js\n';
        writeFileSync(join(built, '.mc-scratch.json'), s.marker({ ended: undefined }));
      });
      assert.deepEqual(refused, {
        [join(replay, 'replay')]: 're-check: it has uncommitted changes',
        [join(built, 'DerivedData')]: 're-check: goal:mc/x has not recorded an end',
      });
      for (const path of Object.keys(refused)) assert.ok(existsSync(path), path);
      assert.deepEqual(s.removed, []);
    } finally { s.m.cleanup(); }
  });
});

describe('(S-whole) an ended runner session\'s scratch directory, taken whole once it is idle and unnamed', () => {
  /**
   * `~/mc/runner/scratch/` with session directories. A session's age is set last, on the directory and its
   * direct entries, since that is what S-whole reads. Git is faked per worktree path; lsof is a map of
   * `openIn` answers; a runner pid is alive only when it is in `processes`.
   */
  function wholeMachine() {
    const m = machine();
    const scratch = tidyRoots(m.env).scratch;
    const processes = { 4242: 'node /opt/homebrew/bin/mc run', 5151: 'zsh -l' };
    const opens = {};
    const answers = {};
    const marker = (over = {}) => JSON.stringify({ schema: 'mc-scratch', version: 1, owner: 'runner', runner_pid: 4242, session: 'goal:mc/x', kind: 'build', stem: 's', started: '2026-10-01T08:00:00Z', ended: '2026-10-01T09:00:00Z', exit: 0, ...over });
    const session = (stem, { record = marker(), at = OLD, files = { 'gate.log': 'red' }, extra = null } = {}) => {
      const dir = join(scratch, stem);
      mkdirSync(dir, { recursive: true });
      if (record !== null) writeFileSync(join(dir, '.mc-scratch.json'), record);
      for (const [name, text] of Object.entries(files)) m.write(join(dir, name), text, at);
      if (extra) extra(dir);
      for (const name of readdirSync(dir)) utimesSync(join(dir, name), new Date(at), new Date(at));
      utimesSync(dir, new Date(at), new Date(at));
      return dir;
    };
    const git = (cwd, args) => {
      const answer = answers[cwd];
      if (!answer) {
        if (args[0] === 'worktree' && args[1] === 'list') return Object.keys(answers).map((path) => `worktree ${path}\nHEAD ${'a'.repeat(40)}\n`).join('\n');
        return m.git(cwd, args);
      }
      if (args[0] === 'status') return answer.status;
      if (args[0] === 'rev-parse' && args.includes('--verify')) return `${'a'.repeat(40)}\n`;
      if (args[0] === 'for-each-ref') return answer.refs;
      if (args[0] === 'rev-parse' && args.includes('--git-common-dir')) return `${join(m.home, 'repos', 'memoro')}/.git\n`;
      return null;
    };
    const doors = (over = {}) => m.doors({
      git, openIn: (path) => (path in opens ? opens[path] : []),
      alive: (pid) => pid in processes,
      commandLine: (pid) => { if (!(pid in processes)) throw new Error(`no process ${pid}`); return processes[pid]; },
      ...over,
    });
    return { m, scratch, session, marker, answers, opens, processes, doors };
  }

  it('an ended, unnamed session untouched for seven days goes whole; the others are listed with their own reasons', () => {
    const w = wholeMachine();
    try {
      const aged = w.session('aged', { at: OLD });
      const sixDays = w.session('six-days', { at: NOW - 6 * DAY });
      const gone = w.session('gone-runner', { record: w.marker({ ended: undefined, runner_pid: 9999 }), at: OLD });
      const legacy = w.session('legacy', { record: null, at: OLD });
      const running = w.session('running', { record: w.marker({ ended: undefined }), at: OLD });
      const unreadable = w.session('unreadable', { record: '{', at: OLD });
      const foreign = w.session('foreign', { record: w.marker({ owner: 'person' }), at: OLD });
      const { list } = runTidy(w.doors());
      assert.deepEqual(list.targets.filter((item) => item.kind === 'scratch-session').map((item) => item.path).sort(), [aged, gone, legacy].sort());
      assert.equal(list.targets.find((item) => item.path === gone).rule, 'S-whole');
      assert.match(list.targets.find((item) => item.path === gone).why, /^session goal:mc\/x, whose owning runner is gone \(runner pid 9999 is not alive\), untouched for 7 days$/u);
      assert.equal(keptOf(list, sixDays).why, 'touched in the last 7 days');
      assert.equal(keptOf(list, sixDays).rule, 'recent');
      assert.equal(keptOf(list, running).why, 'goal:mc/x has not recorded an end');
      assert.equal(keptOf(list, running).rule, 'S');
      assert.match(keptOf(list, unreadable).why, /^its scratch directory's ownership record cannot be read/u);
      assert.equal(keptOf(list, foreign).why, 'its scratch directory\'s owner is not clear');
      assert.ok(existsSync(aged) && existsSync(legacy), 'a plan removes nothing');
    } finally { w.m.cleanup(); }
  });

  it('one too young for this pass, or still holding a worktree, is not weighed; the pressure pass takes and weighs the five-day-old one', (t) => {
    const w = wholeMachine();
    try {
      const files = { 'logs/run/deep.log': 'x'.repeat(100) };
      const aged = w.session('aged', { files });
      const fiveDays = w.session('five-days', { at: NOW - 5 * DAY, files });
      const holding = w.session('holding', { files, extra: (dir) => w.m.write(join(dir, 'a', 'b', '.git'), 'gitdir: x') });
      const opened = [];
      const pass = (over = {}) => {
        opened.length = 0;
        const { result, looks } = lookedAt(t, () => runTidy(w.doors({ openIn: (path) => { opened.push(path); return []; }, ...over })));
        const dirs = [aged, fiveDays, holding];
        return { list: result.list, weighed: dirs.filter((dir) => looks.has(join(dir, 'logs/run/deep.log'))), opened: dirs.filter((dir) => opened.includes(dir)) };
      };
      const daily = pass();
      assert.equal(keptOf(daily.list, fiveDays).why, 'touched in the last 7 days');
      assert.equal(keptOf(daily.list, holding).why, 'still holds a git worktree (a/b)');
      assert.deepEqual([daily.weighed, daily.opened], [[aged], [aged, holding]]);
      const pressed = pass({ pressure: true });
      assert.deepEqual(pressed.weighed, [aged, fiveDays]);
      assert.ok(pressed.list.targets.find((item) => item.path === fiveDays).bytes >= 100);
    } finally { w.m.cleanup(); }
  });

  it('a goal or waiting proposal that names a session keeps it; a done or dropped goal and an archived proposal do not', () => {
    const w = wholeMachine();
    try {
      const inLog = w.session('in-log', { at: OLD });
      const inJson = w.session('in-goal-json', { at: OLD });
      const inProposal = w.session('in-proposal', { at: OLD });
      const inDone = w.session('in-done', { at: OLD });
      const inDropped = w.session('in-dropped', { at: OLD });
      const inArchive = w.session('in-archive', { at: OLD });
      const recentNamed = w.session('recent-named', { at: NOW - DAY });
      goal(w.m, 'live', 'build');
      w.m.write(join(w.m.work, 'programs', 'mc', 'goals', 'live', 'LOG.md'), `Scratch: ${inLog}\nAlso ${recentNamed}\n`, NOW);
      goal(w.m, 'json-names', 'build', { text: JSON.stringify({ ...JSON.parse(goalJson({ stage: 'build', status: 'ready' })), title: 'Names in-goal-json' }) });
      goal(w.m, 'finished', 'done');
      w.m.write(join(w.m.work, 'programs', 'mc', 'goals', 'finished', 'LOG.md'), `Scratch: ${inDone}\n`, NOW);
      goal(w.m, 'dropped-goal', 'dropped');
      w.m.write(join(w.m.work, 'programs', 'mc', 'goals', 'dropped-goal', 'LOG.md'), `Scratch: ${inDropped}\n`, NOW);
      w.m.write(join(w.m.work, 'areas', 'memoro-cli', 'system', 'proposals', 'waiting.md'), `Names ${inProposal}\n`, NOW);
      w.m.write(join(w.m.work, 'areas', 'memoro-cli', 'system', 'proposals', 'archive', 'old.md'), `Names ${inArchive}\n`, NOW);
      const { list } = runTidy(w.doors());
      assert.deepEqual(list.targets.filter((item) => item.kind === 'scratch-session').map((item) => item.path).sort(), [inDone, inDropped, inArchive].sort());
      assert.equal(keptOf(list, inLog).why, 'named by goal mc/live LOG.md: kept until that goal is finished or the proposal leaves');
      assert.equal(keptOf(list, inLog).rule, 'S-named');
      assert.equal(keptOf(list, recentNamed).rule, 'S-named', 'a reference wins over age: a recent named session says so');
      assert.match(keptOf(list, recentNamed).why, /^named by goal mc\/live LOG\.md/u);
      assert.match(keptOf(list, inJson).why, /^named by goal mc\/json-names GOAL\.json/u);
      assert.match(keptOf(list, inProposal).why, /^named by waiting proposal /u);
    } finally { w.m.cleanup(); }
  });

  it('a session still holding a worktree, a live process, an open file or an unknown open file is kept with that reason', () => {
    const w = wholeMachine();
    try {
      const deep = w.session('deep', { at: OLD, extra: (dir) => { mkdirSync(join(dir, 'a', 'b'), { recursive: true }); writeFileSync(join(dir, 'a', 'b', '.git'), 'gitdir: x'); } });
      const dirty = w.session('dirty-replay', { at: OLD, extra: (dir) => {
        mkdirSync(join(dir, 'replay'));
        writeFileSync(join(dir, 'replay', '.git'), 'gitdir: x');
        w.answers[join(dir, 'replay')] = { status: ' M src.js\n', refs: 'refs/heads/x\n' };
      } });
      const live = w.session('live', { at: OLD });
      w.m.cwds = [{ pid: 1, cwd: '/' }, { pid: 50, cwd: join(live, 'sub') }];
      const open = w.session('open', { at: OLD });
      w.opens[open] = [77];
      const unknown = w.session('unknown-open', { at: OLD });
      w.opens[unknown] = null;
      const legacyDerived = w.session('legacy-derived', { record: null, at: OLD, files: { 'DerivedData/Build/app.o': 'o' } });
      const control = w.session('control', { at: OLD });
      const { list } = runTidy(w.doors());
      assert.deepEqual(list.targets.filter((item) => item.kind === 'scratch-session').map((item) => item.path), [control]);
      assert.match(keptOf(list, deep).why, /^still holds a git worktree \(a\/b\)$/u);
      assert.equal(keptOf(list, dirty).why, 'kept for its own reason by rule S: 1 uncommitted change(s)');
      assert.equal(keptOf(list, dirty).rule, 'S');
      assert.equal(keptOf(list, live).why, 'process 50 stands in it');
      assert.equal(keptOf(list, open).why, 'process 77 holds a file open in it');
      assert.match(keptOf(list, unknown).why, /^error: could not tell whether a file in it is open|^could not tell whether a file in it is open/u);
      assert.equal(keptOf(list, legacyDerived).why, 'kept for its own reason by rule S: marker-less scratch data is not adopted');
    } finally { w.m.cleanup(); }
  });

  it('under pressure 72 hours is enough; the routine pass still waits seven days', () => {
    const w = wholeMachine();
    try {
      const threeDays = w.session('three-days', { at: NOW - 3 * DAY });
      const routine = runTidy(w.doors()).list;
      assert.equal(routine.targets.some((item) => item.path === threeDays), false);
      assert.equal(keptOf(routine, threeDays).why, 'touched in the last 7 days');
      const pressure = runTidy({ ...w.doors(), pressure: true }).list;
      assert.equal(pressure.pressure, true);
      assert.deepEqual(pressure.targets.filter((item) => item.kind === 'scratch-session').map((item) => item.path), [threeDays]);
      assert.match(pressure.targets[0].why, /untouched for 72 hours/u);
    } finally { w.m.cleanup(); }
  });

  it('the apply keeps a session that was touched or named after the list was written', () => {
    const w = wholeMachine();
    try {
      const touched = w.session('touched', { at: OLD });
      const named = w.session('named', { at: OLD });
      const idle = w.session('idle', { at: OLD });
      const { listPath, facts } = runTidy(w.doors());
      writeFileSync(join(touched, 'later.txt'), 'written after the list');
      w.m.write(join(w.m.work, 'areas', 'memoro-cli', 'system', 'proposals', 'waiting.md'), `Names ${named}\n`, NOW);
      const { applied } = applyTidy({ listPath, facts, ...w.doors() });
      const result = new Map(applied.map((item) => [item.path, item]));
      assert.equal(result.get(touched).ok, false);
      assert.match(result.get(touched).why, /^re-check: it was written to since the list/u);
      assert.equal(result.get(named).ok, false);
      assert.match(result.get(named).why, /^re-check: named by waiting proposal/u);
      assert.equal(result.get(idle).ok, true);
      assert.ok(existsSync(touched) && existsSync(named), 'kept sessions stay');
      assert.equal(existsSync(idle), false, 'the idle one goes whole');
    } finally { w.m.cleanup(); }
  });

  it('a goal file that exists but cannot be read keeps every session, not only the ones it might name', () => {
    const w = wholeMachine();
    try {
      const aged = w.session('aged', { at: OLD });
      mkdirSync(join(w.m.work, 'programs', 'mc', 'goals', 'broken', 'GOAL.json'), { recursive: true });
      const { list } = runTidy(w.doors());
      assert.equal(list.targets.some((item) => item.kind === 'scratch-session'), false);
      assert.equal(keptOf(list, aged).rule, 'error');
      assert.match(keptOf(list, aged).why, /^error: a goal or proposal that may name it cannot be read/u);
    } finally { w.m.cleanup(); }
  });

  it('a goal whose GOAL.json is missing or does not parse is read as unfinished: what it names is kept, nothing else is held', () => {
    const w = wholeMachine();
    try {
      const aged = w.session('aged', { at: OLD });
      const named = w.session('named', { at: OLD });
      w.m.write(join(w.m.work, 'programs', 'mc', 'goals', 'broken', 'GOAL.json'), '{', NOW);
      w.m.write(join(w.m.work, 'programs', 'mc', 'goals', 'broken', 'LOG.md'), `Scratch ${named}\n`, NOW);
      w.m.write(join(w.m.work, 'programs', 'mc', 'goals', 'no-goal-json', 'LOG.md'), 'a log with no goal file\n', NOW);
      const { list } = runTidy(w.doors());
      assert.deepEqual(list.targets.filter((item) => item.kind === 'scratch-session').map((item) => item.path), [aged]);
      assert.match(keptOf(list, named).why, /^named by goal mc\/broken LOG\.md/u);
      assert.equal(list.kept.some((item) => item.rule === 'error'), false, 'no error: the goal is read, not refused');
    } finally { w.m.cleanup(); }
  });

  it('a clean ended worktree goes through git first, and then the directory it stood in goes whole', () => {
    const w = wholeMachine();
    try {
      const dir = w.session('clean', { at: OLD, extra: (d) => {
        mkdirSync(join(d, 'replay'));
        writeFileSync(join(d, 'replay', '.git'), 'gitdir: x');
        w.answers[join(d, 'replay')] = { status: '', refs: 'refs/heads/goal/x\n' };
      } });
      const { outcome } = runTidy({ apply: true, ...w.doors() });
      assert.deepEqual(outcome.applied.map((item) => [item.path, item.ok]), [[join(dir, 'replay'), true], [dir, true]]);
      assert.equal(existsSync(dir), false);
    } finally { w.m.cleanup(); }
  });

  it('put to use before its turn, a session directory stays: written to, running again, or named by a log', () => {
    const w = wholeMachine();
    try {
      const named = w.session('name-later');
      const written = w.session('written');
      const resumed = w.session('resumed');
      const { refused } = usedBeforeItsTurn(w.doors(), () => {
        goal(w.m, 'later');
        w.m.write(join(w.m.work, 'programs', 'mc', 'goals', 'later', 'LOG.md'), `Scratch ${named}\n`, NOW);
        w.m.write(join(written, 'more.txt'), 'x', NOW);
        writeFileSync(join(resumed, '.mc-scratch.json'), w.marker({ ended: undefined }));
      });
      assert.deepEqual(Object.keys(refused).sort(), [named, resumed, written].sort());
      assert.match(refused[named], /^re-check: named by goal mc\/later LOG\.md/u);
      assert.equal(refused[written], 're-check: it was written to since the list');
      assert.equal(refused[resumed], 're-check: goal:mc/x has not recorded an end');
      for (const path of Object.keys(refused)) assert.ok(existsSync(path), path);
    } finally { w.m.cleanup(); }
  });
});

/**
 * (C) Codex session transcripts: `$CODEX_HOME/sessions/YYYY/MM/DD/*.jsonl`, on a temporary Codex home. The
 * sqlite databases beside it are never touched.
 */
describe('(C) Codex session transcripts older than seven days, not held open', () => {
  it('an old transcript goes, and the date directory it empties with it; every other entry stays', () => {
    const m = machine();
    try {
      const sessions = join(m.env.CODEX_HOME, 'sessions');
      const file = (rel, at, text = 'transcript') => { m.write(join(sessions, rel), text, at); return join(sessions, rel); };
      const oldEmptied = file('2026/09/01/old.jsonl', OLD);
      const oldBeside = file('2026/09/20/old.jsonl', OLD);
      const youngBeside = file('2026/09/20/young.jsonl', NOW - 6 * DAY);
      const open = file('2026/09/10/open.jsonl', OLD);
      const linked = join(sessions, '2026/09/10/link.jsonl');
      const outside = join(m.home, 'outside.jsonl');
      m.write(outside, 'outside', OLD);
      symlinkSync(outside, linked);
      const notes = file('2026/09/10/notes.txt', OLD);
      const sqlite = join(m.env.CODEX_HOME, 'thread_history_1.sqlite');
      const logs = join(m.env.CODEX_HOME, 'logs_1.sqlite');
      m.write(sqlite, 'db', OLD);
      m.write(logs, 'db', OLD);
      const emptyOld = join(sessions, '2026/08/15');
      mkdirSync(emptyOld, { recursive: true });
      utimesSync(emptyOld, new Date(OLD), new Date(OLD));
      const emptyRecent = join(sessions, '2026/09/25');
      mkdirSync(emptyRecent, { recursive: true });
      utimesSync(emptyRecent, new Date(RECENT), new Date(RECENT));
      const doors = m.doors({ filesOpen: (paths) => new Map(paths.map((path) => [path, path === open ? [77] : []])) });

      const dry = runTidy(doors);
      const codex = dry.list.targets.filter((item) => item.rule === 'C').map((item) => [item.kind, item.path]).sort();
      assert.deepEqual(codex, [
        ['codex-session-day', emptyOld], ['codex-session-day', join(sessions, '2026/09/01')],
        ['codex-transcript', oldBeside], ['codex-transcript', oldEmptied],
      ].sort());
      assert.equal(keptOf(dry.list, youngBeside).why, 'touched in the last 7 days');
      assert.equal(keptOf(dry.list, open).why, 'process 77 holds it open');
      assert.equal(keptOf(dry.list, linked).why, 'a symbolic link is not a target');
      assert.match(keptOf(dry.list, notes).why, /^not a session transcript/u);
      assert.equal(keptOf(dry.list, join(sessions, '2026/09/20')).why, 'holds 1 kept entry, such as young.jsonl');
      assert.equal(keptOf(dry.list, join(sessions, '2026/09/10')).rule, 'C');
      assert.equal(keptOf(dry.list, emptyRecent).why, 'empty, touched in the last 7 days');
      assert.equal(dry.list.targets.some((item) => item.path === sqlite || item.path === logs), false);

      const { applied } = applyTidy({ listPath: dry.listPath, facts: dry.facts, ...doors });
      assert.ok(applied.every((item) => item.ok), JSON.stringify(applied.filter((item) => !item.ok)));
      assert.equal(existsSync(oldEmptied), false);
      assert.equal(existsSync(join(sessions, '2026/09/01')), false, 'the date directory it emptied goes');
      assert.equal(existsSync(oldBeside), false);
      assert.equal(existsSync(emptyOld), false, 'an empty date directory untouched for seven days goes');
      for (const kept of [youngBeside, open, linked, notes, sqlite, logs, emptyRecent, join(sessions, '2026/09/10'), join(sessions, '2026/09/20')]) {
        assert.ok(existsSync(kept), `${kept} stays`);
      }
    } finally { m.cleanup(); }
  });

  it('put to use before its turn, a transcript and an empty day stay: a file open, a process standing', () => {
    const m = machine();
    try {
      const sessions = join(m.env.CODEX_HOME, 'sessions');
      const old = join(sessions, '2026/09/01/old.jsonl');
      m.write(old, 'transcript', OLD);
      const empty = join(sessions, '2026/08/15');
      mkdirSync(empty, { recursive: true });
      utimesSync(empty, new Date(OLD), new Date(OLD));
      let open = false;
      const filesOpen = (paths) => new Map(paths.map((path) => [path, open && path === old ? [99] : []]));
      const { refused } = usedBeforeItsTurn(m.doors({ filesOpen }), () => {
        open = true;
        m.cwds.push({ pid: 99, cwd: empty });
      });
      assert.equal(refused[old], 're-check: process 99 holds a file open in it');
      assert.equal(refused[empty], 're-check: process 99 stands in it');
      for (const path of [old, empty]) assert.ok(existsSync(path), path);
    } finally { m.cleanup(); }
  });
});

/**
 * (T) agy's `brain/<UUID>/.system_generated/`, on a temporary home: the whole directory goes once old and not held open;
 * the transcripts under it, the conversation databases and every other file under `~/.gemini` are never read or removed.
 */
describe('(T) agy generated files older than seven days, not held open', () => {
  it('an old directory goes whole; recent, open, off-shape and every other file under ~/.gemini stays', () => {
    const m = machine();
    try {
      const agy = join(m.home, '.gemini', 'antigravity-cli');
      const brain = join(agy, 'brain');
      const tree = (n, at) => {
        const generated = join(brain, ID(n), '.system_generated');
        m.write(join(generated, 'logs', 'transcript.jsonl'), '{}\n', at);
        m.write(join(generated, 'steps', '1.txt'), 'step', at);
        ageEverything(generated, at);
        return generated;
      };
      const old = tree(1, OLD);
      const young = tree(2, NOW - 6 * DAY);
      const open = tree(3, OLD);
      const linked = tree(4, OLD);
      m.write(join(m.home, 'outside'), 'outside', OLD);
      symlinkSync(join(m.home, 'outside'), join(linked, 'link'));
      // An old tree with a link in it: adding the link wrote to the directory, and a young tree is left unread.
      utimesSync(linked, new Date(OLD), new Date(OLD));
      const unreadable = tree(5, OLD);
      const database = join(agy, 'conversations', `${ID(1)}.db`);
      const settings = join(agy, 'settings.json');
      const hooks = join(m.home, '.gemini', 'config', 'hooks.json');
      const sibling = join(brain, ID(1), 'notes.txt');
      for (const path of [database, settings, hooks, sibling]) m.write(path, 'keep', OLD);
      const asked = [];
      const doors = m.doors({ filesOpen: (paths) => {
        asked.push(paths);
        return new Map(paths.map((path) => [path, path.startsWith(open) ? [77] : []]));
      } });

      const dry = runTidy(doors);
      const rule = dry.list.targets.filter((item) => item.rule === 'T');
      assert.deepEqual(rule.map((item) => [item.kind, item.path]).sort(), [['agy-system-generated', old], ['agy-system-generated', unreadable]].sort());
      assert.equal(keptOf(dry.list, young).why, 'touched in the last 7 days');
      assert.equal(keptOf(dry.list, open).why, 'process 77 holds a file in it open');
      assert.match(keptOf(dry.list, linked).why, /^holds a symbolic link \(link\)/u);
      assert.equal(asked.length >= 1, true, 'the old enough are asked about in one batch');
      assert.equal(asked.flat().every((path) => path.includes('.system_generated')), true, 'only paths inside .system_generated are asked about');

      const { applied } = applyTidy({ listPath: dry.listPath, facts: dry.facts, ...doors });
      assert.ok(applied.filter((item) => item.path.includes('.system_generated')).every((item) => item.ok), JSON.stringify(applied.filter((item) => !item.ok)));
      assert.equal(existsSync(old), false);
      assert.equal(existsSync(unreadable), false);
      for (const kept of [young, open, linked, database, settings, hooks, sibling, join(brain, ID(1))]) assert.ok(existsSync(kept), `${kept} stays`);
    } finally { m.cleanup(); }
  });

  it('what cannot be told keeps the directory with its why, and a tree changed since the list is refused at apply', () => {
    const m = machine();
    try {
      const brain = join(m.home, '.gemini', 'antigravity-cli', 'brain');
      const generated = join(brain, ID(1), '.system_generated');
      m.write(join(generated, 'logs', 'transcript.jsonl'), '{}\n', OLD);
      ageEverything(generated, OLD);

      const unsure = runTidy(m.doors({ filesOpen: () => null }));
      assert.equal(unsure.list.targets.some((item) => item.rule === 'T'), false);
      assert.match(keptOf(unsure.list, generated).why, /^error: could not tell whether a process holds it open/u);

      const dry = runTidy(m.doors());
      assert.deepEqual(dry.list.targets.filter((item) => item.rule === 'T').map((item) => item.path), [generated]);
      m.write(join(generated, 'logs', 'late.jsonl'), 'new', NOW);
      const { applied } = applyTidy({ listPath: dry.listPath, facts: dry.facts, ...m.doors() });
      assert.deepEqual(applied.map((item) => [item.path, item.ok]), [[generated, false]]);
      assert.match(applied[0].why, /^re-check: /u);
      assert.ok(existsSync(generated));
    } finally { m.cleanup(); }
  });

  it('only a path of the exact shape is a target', () => {
    const m = machine();
    try {
      const brain = join(m.home, '.gemini', 'antigravity-cli', 'brain');
      const generated = join(brain, ID(1), '.system_generated');
      m.write(join(generated, 'a.txt'), 'x', OLD);
      const roots = gatherTidyFacts(m.doors()).roots;
      assert.equal(outsideRoots({ kind: 'agy-system-generated', path: generated }, roots), null);
      assert.match(outsideRoots({ kind: 'agy-system-generated', path: join(generated, 'a.txt') }, roots), /not the shape/u);
      assert.match(outsideRoots({ kind: 'agy-system-generated', path: join(brain, ID(1)) }, roots), /not the shape/u);
      assert.match(outsideRoots({ kind: 'agy-system-generated', path: join(m.home, '.gemini', 'antigravity-cli') }, roots), /not under/u);
    } finally { m.cleanup(); }
  });

  it('put to use before its turn, a generated tree stays: it was written to, or a file in it is open', () => {
    const m = machine();
    try {
      const brain = join(m.home, '.gemini', 'antigravity-cli', 'brain');
      const [written, held] = [1, 2].map((n) => {
        const generated = join(brain, ID(n), '.system_generated');
        m.write(join(generated, 'logs', 'transcript.jsonl'), '{}\n', OLD);
        ageEverything(generated, OLD);
        return generated;
      });
      let open = false;
      const filesOpen = (paths) => new Map(paths.map((path) => [path, open && path.startsWith(held) ? [99] : []]));
      const { refused } = usedBeforeItsTurn(m.doors({ filesOpen }), () => {
        m.write(join(written, 'logs', 'late.jsonl'), 'new', NOW);
        open = true;
      });
      assert.deepEqual(refused, {
        [written]: 're-check: it was written to since the list',
        [held]: 're-check: process 99 holds a file open in it',
      });
      for (const path of Object.keys(refused)) assert.ok(existsSync(path), path);
    } finally { m.cleanup(); }
  });
});

describe('(F) old Wrangler logs, MC shots and Codex generated images', () => {
  function generated(m) {
    const logs = join(m.home, 'Library', 'Preferences', '.wrangler', 'logs');
    const shots = join(m.env.MC_HOME, 'shots');
    const codex = join(m.env.CODEX_HOME, 'generated_images');
    const oldLog = join(logs, 'old.log');
    const oldShot = join(shots, 'nested', 'old.png');
    const directShot = join(shots, 'direct.png');
    const boundaryShot = join(shots, 'nested', 'boundary.png');
    const oldGroup = join(codex, ID(70));
    const oldImage = join(oldGroup, 'image.webp');
    const recentGroup = join(codex, ID(71));
    const recentImage = join(recentGroup, 'new.jpeg');
    const recentMetadataGroup = join(codex, ID(72));
    const recentMetadataImage = join(recentMetadataGroup, 'old.png');
    const recentMetadata = join(recentMetadataGroup, 'metadata.json');
    for (const [path, at] of [[oldLog, OLD], [oldShot, OLD], [directShot, OLD], [boundaryShot, NOW - 72 * HOUR], [oldImage, OLD], [recentImage, RECENT], [recentMetadataImage, OLD], [recentMetadata, RECENT]]) m.write(path, 'not inspected', at);
    m.write(join(shots, '.browser-profile', 'cookie.png'), 'protected', OLD);
    m.write(join(shots, 'sessions', 'state.png'), 'protected', OLD);
    m.write(join(shots, 'nested', 'not-image.jpg'), 'protected', OLD);
    m.write(join(logs, 'nested', 'not-direct.log'), 'protected', OLD);
    m.write(join(oldGroup, 'metadata.json'), 'protected', OLD);
    m.write(join(recentGroup, 'new.jpeg'), 'not inspected', RECENT);
    utimesSync(oldGroup, new Date(OLD), new Date(OLD));
    utimesSync(recentGroup, new Date(RECENT), new Date(RECENT));
    utimesSync(recentMetadataGroup, new Date(OLD), new Date(OLD));
    return { logs, shots, codex, oldLog, oldShot, directShot, boundaryShot, oldGroup, oldImage, recentGroup, recentImage, recentMetadataImage, recentMetadata };
  }

  it('previews only old approved regular files, preserves the exact cutoff and recent Codex group, and does not mutate', () => {
    const m = machine();
    try {
      const f = generated(m);
      const { list } = runTidy(m.doors({ openIn: () => [] }));
      const selected = list.targets.filter((item) => item.rule === 'F');
      assert.deepEqual(selected.map((item) => item.path).sort(), [f.oldImage, f.oldLog, f.oldShot, f.directShot].sort());
      assert.ok(selected.every((item) => item.bytes > 0 && /older than 72 hours/u.test(item.why)));
      assert.equal(list.person, false, 'unattended passes still preview eligible file candidates');
      for (const path of [f.oldImage, f.oldLog, f.oldShot, f.directShot, f.boundaryShot, f.recentImage, f.recentMetadataImage, join(f.oldGroup, 'metadata.json'), join(f.shots, '.browser-profile', 'cookie.png'), join(f.shots, 'sessions', 'state.png'), join(f.shots, 'nested', 'not-image.jpg'), join(f.logs, 'nested', 'not-direct.log')]) assert.ok(existsSync(path), `${path} remains after preview`);
      assert.match(keptOf(list, f.boundaryShot).why, /last 72 hours/u);
      assert.match(keptOf(list, f.recentImage).why, /session group was touched/u);
      assert.match(keptOf(list, f.recentMetadataImage).why, /session group was touched/u);
    } finally { m.cleanup(); }
  });

  it('apply removes eligible files but refuses files touched, replaced or opened since the preview', () => {
    const m = machine();
    try {
      const f = generated(m);
      const preview = runTidy(m.doors({ openIn: () => [] }));
      assert.deepEqual(preview.list.targets.filter((item) => item.rule === 'F').map((item) => item.path).sort(), [f.oldImage, f.oldLog, f.oldShot, f.directShot].sort());
      utimesSync(f.oldLog, new Date(NOW - HOUR), new Date(NOW - HOUR));
      rmSync(f.oldShot);
      m.write(f.oldShot, 'replacement', OLD);
      const applying = applyTidy({ listPath: preview.listPath, facts: preview.facts, ...m.doors({ openIn: (path) => path === f.oldGroup ? [77] : [] }) });
      const result = new Map(applying.applied.map((item) => [item.path, item]));
      assert.equal(result.get(f.directShot).ok, true);
      assert.equal(existsSync(f.directShot), false, 'the direct screenshot is removed from the written list');
      assert.equal(result.get(f.oldLog).ok, false);
      assert.match(result.get(f.oldLog).why, /file identity changed since the list/u);
      assert.equal(result.get(f.oldShot).ok, false);
      assert.match(result.get(f.oldShot).why, /identity changed/u);
      assert.equal(result.get(f.oldImage).ok, false);
      assert.match(result.get(f.oldImage).why, /process 77 holds/u);
      for (const path of [f.oldLog, f.oldShot, f.oldImage]) assert.ok(existsSync(path), `${path} is preserved`);
    } finally { m.cleanup(); }
  });

  it('sweeps old shot videos and sidecars, but keeps younger files and arbitrary text', () => {
    const m = machine();
    try {
      const shots = join(m.env.MC_HOME, 'shots');
      const suffixes = ['mp4', 'webm', 'chapters.txt', 'srt'];
      const old = suffixes.map((suffix) => join(shots, 'nested', `old.${suffix}`));
      const recent = suffixes.map((suffix) => join(shots, `recent.${suffix}`));
      const text = join(shots, 'old.txt');
      for (const path of [...old, text]) m.write(path, 'not inspected', NOW - 73 * HOUR);
      for (const path of recent) m.write(path, 'not inspected', NOW - 71 * HOUR);
      const doors = m.doors({ openIn: () => [] });
      const { list, listPath, facts } = runTidy(doors);
      assert.deepEqual(list.targets.filter((item) => item.rule === 'F').map((item) => item.path).sort(), old.toSorted());
      const { applied } = applyTidy({ listPath, facts, ...doors });
      assert.deepEqual(applied.filter((item) => item.ok).map((item) => item.path).sort(), old.toSorted());
      for (const path of old) assert.equal(existsSync(path), false, path);
      for (const path of [...recent, text]) assert.equal(existsSync(path), true, path);
    } finally { m.cleanup(); }
  });

  it('deletes only regular in-root targets and keeps active or uncertain inventories', () => {
    const m = machine();
    try {
      const f = generated(m);
      const outside = join(m.home, 'outside.png');
      m.write(outside, 'outside', OLD);
      symlinkSync(outside, join(f.shots, 'nested', 'escape.png'));
      const dry = runTidy(m.doors({ openIn: () => [] }));
      assert.deepEqual(dry.list.targets.filter((item) => item.rule === 'F').map((item) => item.path).sort(), [f.oldImage, f.oldLog, f.oldShot, f.directShot].sort());
      const written = JSON.parse(readFileSync(dry.listPath, 'utf8'));
      written.targets.push({ path: join(f.shots, 'nested', 'escape.png'), kind: 'mc-shot', rule: 'F', why: 'injected escaped path', bytes: 1 });
      writeFileSync(dry.listPath, JSON.stringify(written));
      const result = applyTidy({ listPath: dry.listPath, facts: dry.facts, ...m.doors({ openIn: (path) => path === f.logs ? null : [] }) });
      assert.equal(result.applied.find((item) => item.path === f.oldImage).ok, true);
      assert.equal(result.applied.find((item) => item.path === f.oldShot).ok, true);
      assert.equal(result.applied.find((item) => item.path === f.directShot).ok, true);
      assert.equal(result.applied.find((item) => item.path === f.oldLog).ok, false);
      assert.equal(result.applied.find((item) => item.path === join(f.shots, 'nested', 'escape.png')).ok, false);
      assert.ok(existsSync(f.oldLog) && existsSync(outside));
      assert.equal(existsSync(f.oldImage), false);
      assert.equal(existsSync(f.oldShot), false);
      assert.equal(existsSync(f.directShot), false);
      assert.ok(existsSync(f.oldGroup) && existsSync(join(f.oldGroup, 'metadata.json')), 'the Codex group directory and metadata stay');
      assert.match(outsideRoots({ kind: 'mc-shot', path: join(f.shots, 'nested', 'escape.png') }, tidyRoots(m.env)), /symbolic link/u);
    } finally { m.cleanup(); }
  });

  it('keeps an old image when a process cwd is inside its Codex session subtree', () => {
    const m = machine();
    try {
      const f = generated(m);
      m.cwds = [{ pid: 88, cwd: join(f.oldGroup, 'writer') }];
      const { list } = runTidy(m.doors({ openIn: () => [] }));
      assert.equal(list.targets.some((item) => item.path === f.oldImage), false);
      assert.match(keptOf(list, f.oldImage).why, /cwd in the approved subtree/u);
      assert.ok(existsSync(f.oldImage));
    } finally { m.cleanup(); }
  });

  it('skips missing approved roots and reports a generated-root read failure as kept', () => {
    const m = machine();
    try {
      const absent = gatherTidyFacts(m.doors({ openIn: () => [] }));
      assert.deepEqual(absent.generated_files, [], 'missing roots are ordinary and safe');
      const f = generated(m);
      const { list } = runTidy(m.doors({ openIn: () => [], readDir: (path, options) => {
        if (path === f.shots) throw new Error('EACCES');
        return readdirSync(path, options);
      } }));
      assert.equal(list.targets.some((item) => item.kind === 'mc-shot'), false);
      assert.match(keptOf(list, f.shots).why, /error: EACCES/u);
      assert.ok(existsSync(f.oldShot));
    } finally { m.cleanup(); }
  });

  it('put to use before its turn, a log, a shot and an image stay: a file open, or the image group touched', () => {
    const m = machine();
    try {
      const f = generated(m);
      let open = false;
      const openIn = (path) => (open && path === f.oldLog ? [99] : []);
      const filesOpen = (paths) => new Map(paths.map((path) => [path, open && path === f.directShot ? [99] : []]));
      const { refused } = usedBeforeItsTurn(m.doors({ openIn, filesOpen }), () => {
        open = true;
        m.write(join(f.oldGroup, 'metadata.json'), 'again', NOW);
      });
      assert.deepEqual(refused, {
        [f.oldLog]: 're-check: process 99 holds a file open in it',
        [f.directShot]: 're-check: process 99 holds a file open in it',
        [f.oldImage]: 're-check: its Codex image session group was touched in the last 72 hours',
      });
      for (const path of Object.keys(refused)) assert.ok(existsSync(path), path);
    } finally { m.cleanup(); }
  });

  it('one read of open files serves removals for ten seconds from when it is done, however long it took', () => {
    for (const [between, expected] of [[0, 1], [11_000, 2]]) {
      const m = machine();
      try {
        generated(m);
        let time = 0;
        let applying = false;
        let reads = 0;
        const filesOpen = (paths) => {
          if (applying) { reads += 1; time += 15_000; }
          return new Map(paths.map((path) => [path, []]));
        };
        const { outcome } = runTidy({ ...m.doors({ openIn: () => [], filesOpen, clock: () => time }), apply: true,
          progress: ({ phase }) => { if (phase === 'removing') { applying = true; time += between; } } });
        assert.equal(outcome.removed, 4, `both screenshots, the log and the image go (${between} ms between)`);
        assert.equal(reads, expected, `${between} ms between removals`);
      } finally { m.cleanup(); }
    }
  });

  it('a target replaced before its turn stays, whatever its rule', () => {
    const m = machine();
    try {
      const f = generated(m);
      const { refused } = usedBeforeItsTurn(m.doors({ openIn: () => [] }), () => {
        rmSync(f.oldLog);
        m.write(f.oldLog, 'another file', OLD);
      });
      assert.deepEqual(refused, { [f.oldLog]: 're-check: it was replaced or changed since the list' });
      assert.ok(existsSync(f.oldLog));
    } finally { m.cleanup(); }
  });
});

describe('(B) exact rebuildable caches', () => {
  const nativePaths = [
    'native-phone/derived', 'native-phone/packages/repositories', 'native-phone/packages/artifacts',
    'native-phone/authorization-home/Library/Caches/org.swift.swiftpm', 'native-phone/host/ios/App/App/public',
  ];
  function cacheMachine() {
    const m = machine();
    const dir = join(m.work, 'runner/scratch/ended');
    const marker = { schema: 'mc-scratch', version: 1, owner: 'runner', session: 'goal:phone/probe', stem: 'ended',
      started: new Date(NOW - 2 * HOUR).toISOString(), ended: new Date(NOW - HOUR).toISOString(), exit: 0 };
    m.write(join(dir, '.mc-scratch.json'), JSON.stringify(marker), NOW - HOUR);
    goal(m, 'probe', 'done', { programme: 'phone' });
    const native = nativePaths.map((rel) => join(dir, rel));
    const wt = join(m.work, 'self/memoro');
    m.worktrees.memoro.push(wt);
    const bundle = join(wt, '.wrangler/dev-server/measure/bundle');
    const shared = [
      join(m.home, 'Library/Caches/org.swift.swiftpm'), join(m.env.MC_HOME, 'build/ios-derived'),
      join(m.home, 'Library/Containers/com.apple.CoreDevice.CoreDeviceService/Data/Library/Caches/AppInstallationBinaryDeltas'),
      join(m.home, 'Library/Containers/com.apple.mediaanalysisd/Data/Library/Caches/com.apple.mediaanalysisd/com.apple.e5rt.e5bundlecache'),
    ];
    const targets = [...native, bundle, ...shared];
    for (const path of targets) {
      m.write(join(path, 'nested/output'), 'generated', OLD);
      for (const child of [join(path, 'nested'), path]) utimesSync(child, new Date(OLD), new Date(OLD));
    }
    const protectedPaths = ['build.log', 'fault.patch', 'native-phone/manifest.json', 'native-phone/host/ios/App/App/Probe.swift',
      'native-phone/host/public/source.js', 'native-phone/authorization-home/.netrc'].map((rel) => join(dir, rel));
    for (const path of protectedPaths) m.write(path, 'keep', OLD);
    m.write(join(wt, '.wrangler/dev-server/state/local.sqlite'), 'local data', OLD);
    m.write(join(wt, '.wrangler/dev-server/measure/generated.dev.vars'), 'settings', OLD);
    const doors = (over = {}) => m.doors({ openIn: () => [], servers: () => [], ...over });
    return { m, dir, marker, wt, native, bundle, shared, targets, protectedPaths, doors };
  }

  it('previews and removes only approved caches, retaining source, logs, ownership, credentials and local server data', () => {
    const s = cacheMachine();
    try {
      const preview = runTidy(s.doors());
      assert.deepEqual(ruled(preview.list, 'B').map((x) => x.path).sort(), [...s.targets].sort());
      assert.ok(s.targets.every(existsSync), 'preview does not delete');
      const goals = join(s.m.work, 'programs/phone/goals');
      mkdirSync(join(goals, '.archive')); renameSync(join(goals, 'probe'), join(goals, '.archive/probe'));
      const result = applyTidy({ listPath: preview.listPath, facts: preview.facts, ...s.doors() });
      assert.ok(result.applied.filter((x) => s.targets.includes(x.path)).every((x) => x.ok));
      for (const path of s.targets) assert.equal(existsSync(path), false, path);
      for (const path of [...s.protectedPaths, join(s.dir, '.mc-scratch.json'),
        join(s.wt, '.wrangler/dev-server/state/local.sqlite'), join(s.wt, '.wrangler/dev-server/measure/generated.dev.vars')]) {
        assert.ok(existsSync(path), `${path} stays`);
      }
    } finally { s.m.cleanup(); }
  });

  it('removes a selected parent worktree without separately listing its nested bundle cache', () => {
    const s = cacheMachine();
    try {
      const area = join(tidyRoots(s.m.env).plan, 'idle'); mkdirSync(area, { recursive: true });
      const wt = join(area, 'memoro'); renameSync(s.wt, wt); s.m.worktrees.memoro = [wt];
      s.m.write(join(wt, '.git'), 'gitdir: /fake');
      ageEverything(wt, OLD);
      const bundle = join(wt, '.wrangler/dev-server/measure/bundle');
      const preview = runTidy(s.doors({ person: true }));
      assert.ok(preview.list.targets.some((x) => x.path === wt && x.rule === 'I'), 'the containing checkout is eligible');
      assert.equal(preview.list.targets.some((x) => x.path === bundle), false, 'the parent already accounts for this cache');
      const applied = applyTidy({ listPath: preview.listPath, facts: preview.facts, ...s.doors() });
      assert.ok(applied.applied.every((x) => x.ok), 'removing the parent must not leave a false missing-cache failure');
      assert.equal(existsSync(wt), false);
      assert.equal(applied.kept, 0);
    } finally { s.m.cleanup(); }
  });

  it('retains native compilation evidence while its goal needs review and rechecks reopened goals at removal', () => {
    const s = cacheMachine();
    try {
      goal(s.m, 'probe', 'review', { programme: 'phone' });
      assert.deepEqual(ruled(runTidy(s.doors()).list, 'B').filter((x) => x.kind === 'native-cache'), [], 'an ended build session may still supply the next review');
      goal(s.m, 'probe', 'done', { programme: 'phone' });
      const preview = runTidy(s.doors());
      goal(s.m, 'probe', 'build', { programme: 'phone' });
      const applied = applyTidy({ listPath: preview.listPath, facts: preview.facts, ...s.doors() });
      for (const path of s.native) {
        assert.equal(applied.applied.find((x) => x.path === path).ok, false, path);
        assert.ok(existsSync(path));
      }
    } finally { s.m.cleanup(); }
  });

  it('walks no cache whose owner is unfinished, that is in use, or that has a file open', (t) => {
    const s = cacheMachine();
    try {
      goal(s.m, 'probe', 'review', { programme: 'phone' });
      const [open, serving, ...idle] = s.shared;
      s.m.cwds.push({ pid: 90, cwd: join(s.m.env.MC_HOME, 'build/memoro') });
      const { result, looks } = lookedAt(t, () => runTidy(s.doors({
        openIn: (path) => (path === open ? [51] : []), servers: (wt) => (wt === s.wt ? [{ pid: 7 }] : []),
      })));
      assert.deepEqual(ruled(result.list, 'B').map((x) => x.path).sort(), [...idle].sort());
      assert.deepEqual(s.targets.filter((path) => looks.has(join(path, 'nested/output'))).sort(), [...idle].sort());
      assert.equal(keptOf(result.list, open).why, 'a file is open in its owner directory');
      assert.equal(keptOf(result.list, serving).why, 'a process or dev server is using its owner directory');
    } finally { s.m.cleanup(); }
  });

  it('keeps native outputs without ended ownership, with active/open owners, and when process evidence is incomplete', () => {
    const s = cacheMachine();
    try {
      const cases = ['running', 'missing', 'malformed', 'foreign', 'version', 'future', 'active', 'open', 'uncertain', 'goal-missing', 'goal-invalid'];
      const paths = new Map();
      for (const name of cases) {
        const dir = join(s.m.work, 'runner/scratch', name);
        const path = join(dir, nativePaths[0]); paths.set(name, path);
        s.m.write(join(path, 'app.o'));
        const marker = { ...s.marker, stem: name };
        if (name === 'running') delete marker.ended;
        if (name === 'foreign') marker.owner = 'someone-else';
        if (name === 'version') marker.version = 2;
        if (name === 'future') marker.ended = new Date(NOW + HOUR).toISOString();
        if (name.startsWith('goal-')) marker.session = 'goal:phone/' + name;
        if (name === 'goal-invalid') goal(s.m, name, 'done', { programme: 'phone', text: '{invalid' });
        if (name !== 'missing') s.m.write(join(dir, '.mc-scratch.json'), name === 'malformed' ? '{broken' : JSON.stringify(marker));
      }
      s.m.cwds.push({ pid: 50, cwd: join(s.m.work, 'runner/scratch/active/other') });
      const { list } = runTidy(s.doors({ openIn: (path) => path.endsWith('/open') ? [51] : path.endsWith('/uncertain') ? null : [] }));
      assert.deepEqual(ruled(list, 'B').filter((x) => x.kind === 'native-cache').map((x) => x.path).sort(), [...s.native].sort());
      for (const [name, path] of paths) {
        assert.ok(existsSync(path), name);
        assert.ok(keptOf(list, path), name);
      }
      s.m.cwds = Object.assign([{ pid: 1, cwd: '/' }], { complete: false });
      assert.deepEqual(ruled(runTidy(s.doors()).list, 'B'), [], 'partial cwd evidence never proves inactivity');
    } finally { s.m.cleanup(); }
  });

  it('keeps warm shared caches, live dev bundles, open files and unknown inventories', () => {
    const s = cacheMachine();
    try {
      // A new nested file keeps the whole cache even when the root itself looks old.
      s.m.write(join(s.shared[2], 'new.bin'), 'new', NOW - 72 * HOUR);
      utimesSync(s.shared[2], new Date(OLD), new Date(OLD));
      s.m.cwds.push({ pid: 90, cwd: join(s.m.env.MC_HOME, 'build/memoro') });
      const { list } = runTidy(s.doors({
        servers: () => [{ pid: 91 }],
        openIn: (path) => {
          if (path === s.shared[0]) return [92];
          if (path === s.shared[3]) throw new Error('unreadable');
          return [];
        },
      }));
      for (const path of [s.bundle, ...s.shared]) {
        assert.ok(keptOf(list, path), path);
        assert.ok(existsSync(path), path);
      }
      assert.deepEqual(ruled(list, 'B').map((x) => x.path).sort(), [...s.native].sort());
      s.m.worktrees.memoro = [];
      assert.equal(ruled(runTidy(s.doors()).list, 'B').some((x) => x.path === s.bundle), false, 'unregistered worktrees are not adopted');
    } finally { s.m.cleanup(); }
  });

  it('rechecks ownership, complete cache identity, dev-server state and exact path boundaries at apply', () => {
    const s = cacheMachine();
    try {
      const preview = runTidy(s.doors());
      s.m.write(join(s.dir, '.mc-scratch.json'), JSON.stringify({ ...s.marker, session: 'goal:phone/new-owner' }));
      s.m.write(join(s.shared[0], 'nested/output'), 'changed', OLD);
      renameSync(s.shared[1], s.shared[1] + '.previous');
      s.m.write(join(s.shared[1], 'nested/output'), 'replacement', OLD);
      for (const p of [s.shared[1], join(s.shared[1], 'nested')]) utimesSync(p, new Date(OLD), new Date(OLD));
      const outside = join(s.m.home, 'outside'); s.m.write(join(outside, 'keep'), 'outside');
      rmSync(s.shared[2], { recursive: true }); symlinkSync(outside, s.shared[2]);
      // Even an in-root parent symlink is refused, not followed to the formerly approved cache.
      const parent = join(s.m.home, 'Library/Containers/com.apple.mediaanalysisd/Data/Library/Caches');
      renameSync(parent, parent + '.saved'); symlinkSync(parent + '.saved', parent);
      const written = JSON.parse(readFileSync(preview.listPath, 'utf8'));
      written.targets.push({ path: join(s.m.home, 'Library/Containers'), kind: 'device-delta-cache', rule: 'B' });
      writeFileSync(preview.listPath, JSON.stringify(written));
      const result = applyTidy({ listPath: preview.listPath, facts: preview.facts, ...s.doors({ servers: () => [{ pid: 99 }] }) });
      for (const path of s.targets) {
        assert.equal(result.applied.find((x) => x.path === path).ok, false, path);
        assert.ok(existsSync(path), path);
      }
      assert.equal(result.applied.at(-1).ok, false, 'a forged parent target is not allowed');
      assert.equal(readFileSync(join(outside, 'keep'), 'utf8'), 'outside');
    } finally { s.m.cleanup(); }
  });

  it('refreshes activity again at each removal and unlinks inner cache symlinks without touching their targets', () => {
    const s = cacheMachine();
    try {
      const outside = join(s.m.home, 'outside.txt'); s.m.write(outside, 'keep');
      symlinkSync(outside, join(s.native[0], 'external-link'));
      let busy = false;
      const doors = s.doors({
        openIn: (path) => path === s.dir && busy ? [88] : [],
        remove: (path) => { rmSync(path, { recursive: true }); if (path === s.native[0]) busy = true; },
      });
      const preview = runTidy(doors);
      const result = applyTidy({ listPath: preview.listPath, facts: preview.facts, ...doors });
      assert.equal(result.applied.find((x) => x.path === s.native[0]).ok, true);
      for (const path of s.native.slice(1)) {
        assert.equal(result.applied.find((x) => x.path === path).ok, false, path);
        assert.ok(existsSync(path));
      }
      assert.equal(readFileSync(outside, 'utf8'), 'keep');
    } finally { s.m.cleanup(); }
  });
});

describe('file-scoped screenshot open-file evidence', () => {
  it('cleans closed old shots despite unrelated subtree failures and preserves opened or uncertain files', () => {
    const m = machine();
    try {
      const root = join(m.env.MC_HOME, 'shots');
      const closed = join(root, 'old.png'); const opened = join(root, 'nested/open.png');
      const hidden = join(root, '.browser-profile/keep.png');
      for (const p of [closed, opened, hidden]) m.write(p);
      const doors = m.doors({
        openIn: () => { throw new Error('whole subtree cannot be inventoried'); },
        filesOpen: (paths) => {
          assert.deepEqual([...paths].sort(), [closed, opened].sort(), 'hidden profiles never enter lsof');
          return new Map([[closed, []], [opened, [77]]]);
        },
      });
      const preview = runTidy(doors);
      assert.deepEqual(ruled(preview.list, 'F').map((x) => x.path), [closed]);
      const uncertain = applyTidy({ listPath: preview.listPath, facts: preview.facts, ...doors, filesOpen: () => null });
      assert.equal(uncertain.applied.find((x) => x.path === closed).ok, false);
      assert.ok(existsSync(closed) && existsSync(opened) && existsSync(hidden));
      const applied = applyTidy({ listPath: preview.listPath, facts: preview.facts, ...doors });
      assert.equal(applied.applied.find((x) => x.path === closed).ok, true);
      assert.ok(!existsSync(closed) && existsSync(opened) && existsSync(hidden));
    } finally { m.cleanup(); }
  });

  it('answers for every directory from one lsof read, and doubts only a warning that can concern the directory', () => {
    const m = machine();
    try {
      const [held, closed, sibling, odd] = ['a', 'b', 'a-sibling', 'å'].map((name) => {
        m.write(join(m.home, name, 'file.png'));
        return realpathSync(join(m.home, name));
      });
      const warn = (mount) => `lsof: WARNING: can't stat() overlay file system ${mount}\n      Output information may be incomplete.\n`;
      const docker = warn('/run/docker/netns/default') + warn('/var/lib/docker/rootfs/overlayfs/1');
      // `a.x` sorts between `a` and what is under it, and holds nothing of `a`. Pid 41 holds only `a` itself,
      // which sorts before pid 42's files under it, and stays after 42 as lsof named them.
      const listing = `p42\0\nf3\0n${held}/file.png\0\nf4\0n${held}/deep/er\0\np43\0\nn/proc/43/cwd (readlink: Permission denied)\0\nf3\0n${held}.x/file\0\np41\0\nfcwd\0n${held}\0\n`;
      const calls = [];
      const reader = (result) => openFilesReader({ run: (cmd, args) => {
        calls.push(args);
        return args.includes('+D') ? { status: 1, stdout: '', stderr: '' } : result;
      } });
      const open = reader({ status: 0, stdout: listing, stderr: docker });
      assert.deepEqual([held, closed, sibling].map(open), [[42, 41], [], []]);
      assert.equal(calls.length, 1);
      assert.deepEqual(open(odd), []);
      assert.deepEqual(calls[1].slice(-2), ['+D', odd], 'a name lsof escapes is asked about by itself');
      assert.equal(open(join(m.home, 'gone')), null);

      for (const result of [
        { status: 0, stdout: listing, stderr: warn(dirname(closed)) },
        { status: 0, stdout: listing, stderr: warn(join(closed, 'mount')) },
        { status: 0, stdout: listing, stderr: `${docker}lsof: no pwd entry for UID 7\n` },
        { status: 1, stdout: listing, stderr: '' }, { status: 0, stdout: listing.slice(0, -1), stderr: '' },
        { status: 0, stdout: `x${listing}`, stderr: '' }, { status: 0, stdout: '', stderr: '' }, { error: new Error('timeout') },
      ]) assert.equal(reader(result)(closed), null);

      const scan = (stderr) => openFilesIn(closed, { run: () => ({ status: 1, stdout: '', stderr }) });
      assert.deepEqual(scan(docker), []);
      assert.equal(scan(warn(closed)), null);
      const batch = (stderr) => openFilesAmong([join(closed, 'file.png')], { run: () => ({ status: 1, stdout: '', stderr }) });
      assert.deepEqual([...batch(docker).values()], [[]]);
      assert.equal(batch(warn(closed)), null);
    } finally { m.cleanup(); }
  });

  it('answers a cleanup\'s questions about files and directories from that one read', () => {
    const m = machine();
    try {
      const roots = tidyRoots(m.env);
      const shot = join(roots.shots, 'old.png');
      const heldShot = join(roots.shots, 'held.png');
      const rollout = join(roots.codex_sessions, '2026', '09', '01', `rollout-${ID(1)}.jsonl`);
      const [closed, held] = [1, 2].map((n) => join(roots.agy_brain, ID(n), '.system_generated'));
      const log = join(roots.wrangler_logs, 'old.log');
      for (const path of [log, shot, heldShot, rollout, join(closed, 'steps', '1.txt'), join(held, 'steps', '1.txt')]) m.write(path);
      for (const tree of [closed, held]) ageEverything(tree, OLD);
      const listing = `p42\0\nf3\0n${heldShot}\0\nf4\0n${join(held, 'steps', '1.txt')}\0\n`;
      const calls = [];
      const openIn = openFilesReader({ run: (cmd, args) => { calls.push(args); return { status: 0, stdout: listing, stderr: '' }; } });

      const { list } = runTidy(m.doors({ openIn, filesOpen: undefined }));

      assert.equal(calls.length, 1);
      const targets = new Set(list.targets.map((item) => item.path));
      for (const path of [log, shot, rollout, closed]) assert.ok(targets.has(path), `${path} is a target`);
      for (const path of [heldShot, held]) assert.match(keptOf(list, path).why, /process 42/u);
    } finally { m.cleanup(); }
  });

  it('bounds exact-file lsof batches, accepts mixed open/closed results and rejects malformed or failed evidence', () => {
    const m = machine();
    try {
      const paths = Array.from({ length: 105 }, (_, i) => join(m.home, i === 7 ? 'file\np777.png' : `file-${i}.png`));
      for (const p of paths) m.write(p);
      const calls = [];
      const opened = openFilesAmong(paths, { run: (cmd, args) => {
        assert.equal(cmd, 'lsof'); assert.ok(!args.includes('+D'));
        const files = args.slice(args.indexOf('--') + 1); calls.push(files);
        return calls.length === 1 ? { status: 1, stdout: `p42\0\nf19\0n${files[7]}\0\np43\0\nfmem\0n${files[7]}\0\n`, stderr: '' }
          : { status: 1, stdout: '', stderr: '' };
      } });
      assert.deepEqual(calls.map((x) => x.length), [100, 5]);
      assert.deepEqual([...opened].filter(([, pids]) => pids.length), [[paths[7], [42, 43]]]);
      const real = realpathSync(paths[0]);
      for (const result of [
        { status: 0, stdout: `p42\0n${real}\0`, stderr: 'partial inventory' },
        { status: 1, stdout: `p42\0n${real}\0`, stderr: 'partial inventory' },
        { status: 2, stdout: `p42\0n${real}\0` },
        { status: 0, stdout: `n${real}\0` },
        { status: 0, stdout: 'p42\0n/outside\0' },
        { status: 0, stdout: '' }, { status: 2 }, { error: new Error('timeout') },
      ]) assert.equal(openFilesAmong([paths[0]], { run: () => result }), null);
      assert.equal(openFilesAmong([paths[0]], { run: () => { throw new Error('spawn failed'); } }), null);
      assert.deepEqual(openFilesAmong([], { run: () => assert.fail('empty inventory spawns nothing') }), new Map());
    } finally { m.cleanup(); }
  });
});

describe('(S) registered source exports (scratch.js) in the routine and pressure passes', () => {
  /**
   * A tidy machine with the memoro-cli repository the model Git answers for. Each
   * session is a runner scratch directory; `exportIn` makes a real export in it,
   * `end` records the session's end. Runner pid 4242 is alive and runs `mc run`.
   */
  function exportMachine() {
    const m = machine();
    const git = gitModel();
    git.commit('one', { 'src/a.js': 'committed a\n', 'src/b.js': 'committed b\n' });
    const scratch = tidyRoots(m.env).scratch;
    const session = (stem, over = {}) => {
      const dir = join(scratch, stem);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, '.mc-scratch.json'), JSON.stringify({
        schema: 'mc-scratch', version: 1, owner: 'runner', runner_pid: 4242, session: `goal:mc/${stem}`, kind: 'build', stem, started: '2026-10-12T08:00:00Z', ...over,
      }));
      writeFileSync(join(dir, 'gate.log'), 'red');
      return dir;
    };
    const end = (dir) => {
      const marker = JSON.parse(readFileSync(join(dir, '.mc-scratch.json'), 'utf8'));
      writeFileSync(join(dir, '.mc-scratch.json'), JSON.stringify({ ...marker, ended: '2026-10-12T09:00:00Z', exit: 0 }));
    };
    const exportIn = (dir, paths = ['src']) => createExport({
      scratch: dir, env: m.env, repos: defaultRepos(m.env), repoName: 'memoro-cli', ref: 'HEAD', paths,
      git: { text: (cwd, args) => git.text(cwd, args), blobs: (cwd, shas) => git.blobs(cwd, shas) }, now: NOW,
    });
    const exportDoors = (over = {}) => m.doors({
      git: (cwd, args) => git.text(cwd, args),
      openIn: (path) => (m.openHeld?.[path] ?? []),
      alive: (pid) => pid === 4242,
      commandLine: () => 'node /opt/homebrew/bin/mc run',
      ...over,
    });
    return { m, git, scratch, session, end, exportIn, exportDoors, blobId: gitBlobId };
  }
  const present = (path) => existsSync(path);
  const targetsOf = (list, kind) => list.targets.filter((item) => item.kind === kind).map((item) => item.path).sort();

  it('a ready export of an ended session is the one export target: its tree goes, and its receipt, the session\'s evidence and a running session\'s export stay', async () => {
    const x = exportMachine();
    try {
      const ended = x.session('ended');
      const endedMade = await x.exportIn(ended);
      x.end(ended);
      const running = x.session('running');
      const runningMade = await x.exportIn(running);
      const { list, outcome } = runTidy({ apply: true, ...x.exportDoors() });
      assert.deepEqual(targetsOf(list, 'scratch-export'), [endedMade.path]);
      assert.equal(ruled(list, 'S').find((item) => item.kind === 'scratch-export').rule, 'S');
      assert.deepEqual(outcome.applied.filter((item) => item.path === endedMade.path).map((item) => item.ok), [true]);
      assert.equal(present(endedMade.path), false, 'the ended session\'s tree is gone');
      assert.equal(readFileSync(join(ended, 'gate.log'), 'utf8'), 'red', 'its evidence stays');
      assert.match(readFileSync(join(ended, '.mc-exports', `${endedMade.id}.json`), 'utf8'), /"state": "released"/u, 'its receipt stays');
      assert.equal(readFileSync(join(runningMade.path, 'src', 'a.js'), 'utf8'), 'committed a\n', 'the running session\'s tree is intact');
      assert.equal(keptOf(list, runningMade.path).why, 'goal:mc/running has not recorded an end');
    } finally { x.m.cleanup(); }
  });

  it('the content of an export is verified only when its session has ended, nobody stands in it and no file in it is open', async (t) => {
    const x = exportMachine();
    try {
      const made = {};
      for (const name of ['ended', 'live', 'open', 'running']) {
        const dir = x.session(name);
        made[name] = (await x.exportIn(dir)).path;
        if (name !== 'running') x.end(dir);
      }
      x.m.cwds.push({ pid: 50, cwd: join(made.live, 'src') });
      x.m.openHeld = { [made.open]: [77] };
      const { result, looks } = lookedAt(t, () => runTidy(x.exportDoors()));
      assert.deepEqual(targetsOf(result.list, 'scratch-export'), [made.ended]);
      assert.deepEqual(Object.keys(made).filter((name) => looks.has(join(made[name], 'src', 'a.js'))), ['ended']);
      assert.equal(keptOf(result.list, made.live).why, 'process 50 stands in it');
      assert.equal(keptOf(result.list, made.open).why, 'process 77 holds a file open in it');
    } finally { x.m.cleanup(); }
  });

  it('active, open, incomplete, unregistered, malformed and runner-crash exports: the exact targets, and every other byte survives', async () => {
    const x = exportMachine();
    try {
      const ok = x.session('ok'); const okMade = await x.exportIn(ok); x.end(ok);
      const live = x.session('live'); const liveMade = await x.exportIn(live); x.end(live);
      x.m.cwds.push({ pid: 50, cwd: join(liveMade.path, 'src') });
      const open = x.session('open'); const openMade = await x.exportIn(open); x.end(open);
      x.m.openHeld = { [openMade.path]: [77] };
      const incomplete = x.session('incomplete'); x.end(incomplete);
      const half = join(incomplete, 'exports', 'abcdef012345-0123456789abcdef');
      mkdirSync(half, { recursive: true }); writeFileSync(join(half, 'partial.js'), 'half');
      const unregistered = x.session('unregistered'); x.end(unregistered);
      mkdirSync(join(unregistered, 'exports', 'whatever'), { recursive: true }); writeFileSync(join(unregistered, 'exports', 'whatever', 'keep.txt'), 'mine');
      const malformed = x.session('malformed'); const malformedMade = await x.exportIn(malformed); x.end(malformed);
      writeFileSync(join(malformed, '.mc-exports', `${malformedMade.id}.json`), '{broken');
      const crashed = x.session('crashed', { runner_pid: 9999 }); const crashedMade = await x.exportIn(crashed);
      const running = x.session('running'); const runningMade = await x.exportIn(running);

      const { list, outcome } = runTidy({ apply: true, ...x.exportDoors() });
      assert.deepEqual(targetsOf(list, 'scratch-export'), [okMade.path, crashedMade.path].sort(), 'exactly the ready ended export and the crashed runner\'s export');
      assert.deepEqual(outcome.applied.filter((item) => [okMade.path, crashedMade.path].includes(item.path)).map((item) => [item.path, item.ok]).sort(), [[okMade.path, true], [crashedMade.path, true]].sort());
      assert.equal(keptOf(list, liveMade.path).why, 'process 50 stands in it');
      assert.equal(keptOf(list, openMade.path).why, 'process 77 holds a file open in it');
      assert.match(keptOf(list, malformedMade.path).why, /broken|JSON|Unexpected|receipt/u);
      assert.equal(keptOf(list, runningMade.path).why, 'goal:mc/running has not recorded an end');
      assert.equal(present(okMade.path), false);
      assert.equal(present(crashedMade.path), false, 'the runner that owned it is gone: its export goes');
      assert.equal(readFileSync(join(liveMade.path, 'src', 'a.js'), 'utf8'), 'committed a\n', 'the standing process\'s export keeps its bytes');
      assert.equal(readFileSync(join(openMade.path, 'src', 'a.js'), 'utf8'), 'committed a\n', 'the open file\'s export keeps its bytes');
      assert.equal(readFileSync(join(runningMade.path, 'src', 'a.js'), 'utf8'), 'committed a\n', 'the running session\'s export keeps its bytes');
      assert.equal(readFileSync(join(malformedMade.path, 'src', 'a.js'), 'utf8'), 'committed a\n', 'the malformed receipt\'s export keeps its bytes');
      assert.equal(readFileSync(join(half, 'partial.js'), 'utf8'), 'half', 'an incomplete directory is not a target');
      assert.equal(readFileSync(join(unregistered, 'exports', 'whatever', 'keep.txt'), 'utf8'), 'mine', 'an arbitrary exports directory is not a target');
      assert.equal(readFileSync(join(malformed, 'gate.log'), 'utf8'), 'red');
    } finally { x.m.cleanup(); }
  });

  it('the pressure pass selects exactly the routine pass\'s exports and weakens none of their safeguards', async () => {
    const x = exportMachine();
    try {
      const ok = x.session('ok'); const okMade = await x.exportIn(ok); x.end(ok);
      const live = x.session('live'); const liveMade = await x.exportIn(live);
      const half = join(x.session('incomplete'), 'exports', 'abcdef012345-0123456789abcdef');
      mkdirSync(half, { recursive: true });
      x.m.cwds.push({ pid: 50, cwd: join(liveMade.path, 'src') });
      const routine = runTidy({ apply: false, ...x.exportDoors() }).list;
      const pressure = runTidy({ apply: true, pressure: true, ...x.exportDoors() }).list;
      assert.deepEqual(targetsOf(pressure, 'scratch-export'), targetsOf(routine, 'scratch-export'));
      assert.deepEqual(targetsOf(pressure, 'scratch-export'), [okMade.path]);
      assert.equal(present(liveMade.path), true, 'a standing process keeps its export under pressure');
      assert.equal(present(half), true, 'an incomplete directory stays under pressure');
    } finally { x.m.cleanup(); }
  });

  it('an export changed between the list and the apply is retained with its reason: changed content, replaced receipt, or another owner', async () => {
    const x = exportMachine();
    try {
      const contentDir = x.session('content'); const contentMade = await x.exportIn(contentDir); x.end(contentDir);
      const receiptDir = x.session('receipt'); const receiptMade = await x.exportIn(receiptDir); x.end(receiptDir);
      const ownerDir = x.session('owner'); const ownerMade = await x.exportIn(ownerDir); x.end(ownerDir);
      const { listPath, facts } = runTidy({ apply: false, ...x.exportDoors() });
      writeFileSync(join(contentMade.path, 'src', 'a.js'), 'Xommitted a\n');
      const receiptFile = join(receiptDir, '.mc-exports', `${receiptMade.id}.json`);
      writeFileSync(receiptFile, readFileSync(receiptFile, 'utf8').replace('"state": "ready"', '"state": "ready", "note": "edited"'));
      const ownerFile = join(ownerDir, '.mc-scratch.json');
      writeFileSync(ownerFile, JSON.stringify({ ...JSON.parse(readFileSync(ownerFile, 'utf8')), session: 'goal:mc/someone-else' }));
      const { applied } = applyTidy({ listPath, facts, ...x.exportDoors() });
      const outcome = (path) => applied.find((item) => item.path === path);
      assert.equal(outcome(contentMade.path).ok, false);
      assert.match(outcome(contentMade.path).why, /changed content: src\/a\.js/u);
      assert.equal(outcome(receiptMade.path).ok, false);
      assert.match(outcome(receiptMade.path).why, /receipt or export identity changed/u);
      assert.equal(outcome(ownerMade.path).ok, false);
      assert.match(outcome(ownerMade.path).why, /owning session of this export changed/u);
      for (const kept of [contentMade.path, receiptMade.path, ownerMade.path]) assert.equal(present(kept), true, `${kept} survives`);
      assert.equal(readFileSync(join(contentMade.path, 'src', 'a.js'), 'utf8'), 'Xommitted a\n', 'the changed bytes are not overwritten');
    } finally { x.m.cleanup(); }
  });
  it('ordinary and pressure apply recheck content, ownership and cwd after another candidate was inspected', async () => {
    for (const pressure of [false, true]) {
      for (const change of ['content', 'owner', 'cwd', 'unknown-open']) {
        const x = exportMachine();
        try {
          const firstDir = x.session('a-first'); const first = await x.exportIn(firstDir); x.end(firstDir);
          const secondDir = x.session('z-second'); const second = await x.exportIn(secondDir); x.end(secondDir);
          const preview = runTidy({ pressure, ...x.exportDoors() });
          assert.deepEqual(targetsOf(preview.list, 'scratch-export'), [first.path, second.path].sort());
          let changed = false;
          const outcome = applyTidy({ listPath: preview.listPath, facts: preview.facts, pressure, ...x.exportDoors({
            openIn: (path) => {
              if (path === first.path && !changed) {
                changed = true;
                if (change === 'content') writeFileSync(join(second.path, 'src/a.js'), 'NEW USER EVIDENCE');
                if (change === 'owner') {
                  const p = join(secondDir, '.mc-scratch.json');
                  writeFileSync(p, JSON.stringify({ ...JSON.parse(readFileSync(p)), session: 'goal:mc/replacement' }));
                }
                if (change === 'cwd') x.m.cwds.push({ pid: 81, cwd: join(second.path, 'src') });
              }
              return change === 'unknown-open' && changed && path === second.path ? null : [];
            },
          }) });
          assert.equal(present(join(second.path, 'src/a.js')), true, `${pressure}/${change}: changed or occupied candidate survives`);
          assert.equal(readFileSync(join(second.path, 'src/a.js'), 'utf8'), change === 'content' ? 'NEW USER EVIDENCE' : 'committed a\n');
          assert.deepEqual(outcome.applied.filter((item) => item.kind === 'scratch-export' || [first.path, second.path].includes(item.path)).map((item) => [item.path, item.ok]).sort(), [[first.path, true], [second.path, false]].sort());
          assert.equal(readFileSync(join(firstDir, 'gate.log'), 'utf8'), 'red');
          assert.equal(present(first.path), false);
        } finally { x.m.cleanup(); }
      }
    }
  });

});

describe('(P) goal checkouts in a programme whose record states its phases', () => {
  const RECORD = { schema: 'mc-programme', version: 1, horizon: null, end: 'Done when it holds.', state: 'open', created: '2026-11-14T10:20:30Z', created_by: 'person', phases: { order: 'stated', after: { 3: [1, 2], 5: [4] } } };
  /** Phases 1 and 2 in build, 3 in build after 1 and 2, 4 done, 5 in build after 4: a clean checkout of each unfinished goal, 30 days old. */
  function arranged(m, record) {
    m.write(join(m.work, 'programs', 'mc', 'PROGRAMME.json'), record ?? `${JSON.stringify(RECORD, null, 2)}\n`, OLD);
    const trees = {};
    for (const [name, phase] of [['one', 1], ['two', 2], ['three', 3], ['five', 5]]) {
      trees[name] = planGoalTree(m, { name, metadata: goalJson({ stage: 'build', status: 'ready', phase, repos: ['memoro'] }) });
    }
    m.write(join(m.work, 'programs', 'mc', 'goals', 'four', 'GOAL.json'), goalJson({ stage: 'done', status: 'ready', phase: 4, repos: ['memoro'] }), OLD);
    return trees;
  }

  it('keeps the checkout of a phase that is open beside a lower phase, and lists the one whose phase waits, saying for which phases', () => {
    const m = machine();
    try {
      const trees = arranged(m);
      const { list } = runTidy(trees.one.doors());
      assert.deepEqual(paths(ruled(list, 'P')), [trees.three.path], 'only the phase-3 checkout is released');
      assert.match(list.targets.find((item) => item.path === trees.three.path).why, /phase 3 waits for phase 1, 2 of its programme/u);
      for (const name of ['one', 'two', 'five']) assert.equal(keptOf(list, trees[name].path).why, 'goal stage is build, not draft, and a session can start it', name);
    } finally { m.cleanup(); }
  });

  it('gives no phase as a ground when the programme\'s record is invalid', () => {
    const m = machine();
    try {
      const trees = arranged(m, '{ not json');
      const { list } = runTidy(trees.one.doors());
      assert.deepEqual(ruled(list, 'P'), [], 'nothing is released on the ground of the phase');
      for (const name of ['one', 'two', 'three', 'five']) assert.ok(keptOf(list, trees[name].path), name);
    } finally { m.cleanup(); }
  });
});

describe('(E) ended work with backed-up records', () => {
  function endedMachine(t) {
    const m = machine();
    t.after(m.cleanup);
    layout2(m);
    const roots = tidyRoots(m.env);
    const backup = roots.backup;
    const run = (cwd, args, { encoding = 'utf8' } = {}) => spawnSync('git', [
      '-C', cwd, '-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgSign=false', ...args,
    ], {
      encoding,
      env: { ...m.env, GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.invalid',
        GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.invalid' },
    });
    const good = (cwd, ...args) => {
      const result = run(cwd, args);
      assert.equal(result.status, 0, String(result.stderr));
      return String(result.stdout).trim();
    };
    mkdirSync(backup, { recursive: true });
    good(backup, 'init', '-q', '--initial-branch=main');
    const git = (cwd, args, options) => {
      if (cwd !== backup) return m.git(cwd, args);
      const result = run(cwd, args, options);
      return result.status === 0 ? result.stdout : null;
    };
    const snapshot = () => {
      good(backup, 'add', '-A');
      good(backup, 'commit', '-qm', 'Fixture snapshot');
      const head = good(backup, 'rev-parse', 'HEAD');
      good(backup, 'update-ref', 'refs/remotes/origin/main', head);
      return head;
    };
    const record = (path, text, pushed = text) => {
      m.write(path, text);
      if (pushed !== null) m.write(join(backup, 'mc', path.slice(m.work.length + 1)), pushed);
    };
    const runnerLog = roots.ended_log;
    const pair = (stem, { at = NOW - 15 * DAY, session, ended = true, gzip = false } = {}) => {
      const stream = join(runnerLog, stem + (gzip ? '.jsonl.gz' : '.jsonl'));
      const stderr = join(runnerLog, stem + '.json.err');
      m.write(stream, gzip ? gzipSync('runner output\n') : 'runner output\n', at);
      m.write(stderr, 'runner errors\n', at);
      if (session) m.write(join(roots.scratch, stem, '.mc-scratch.json'), JSON.stringify({
        schema: 'mc-scratch', version: 1, owner: 'runner', session, stem,
        started: new Date(at - HOUR).toISOString(), ended: ended ? new Date(at).toISOString() : null,
      }), NOW);
      return [stream, stderr];
    };
    return { ...m, roots, backup, good, git, record, snapshot, pair, options: (over) => m.doors({ git, ...over }) };
  }

  function residueFixture(m, dir, { goalUnit = false } = {}) {
    const stale = join(dir, 'stale');
    m.write(join(stale, '.git'), `gitdir: ${join(m.work, 'pruned-admin')}\n`);
    m.write(join(stale, 'source.js'), 'code\n');
    const copy = join(dir, goalUnit ? 'memoro.incomplete-example' : 'exported-app');
    if (!goalUnit) m.write(join(copy, 'package.json'), '{}\n');
    m.write(join(copy, 'src', 'index.js'), 'code\n');
    const targets = new Map([
      [stale, 'checkout'],
      [copy, 'checkout'],
      [join(dir, 'node_modules'), 'node_modules'],
      [join(dir, '.wrangler'), '.wrangler'],
      [join(dir, 'shots'), 'shots'],
      [join(dir, 'output', 'corpus.data'), 'binary'],
      [join(dir, 'output', 'huge.txt'), 'over 50 MB'],
      // A named rebuildable tree under evidence/ still goes whole: the evidence rule keeps loose files only.
      [join(dir, 'evidence', 'app', 'node_modules'), 'node_modules'],
    ]);
    m.write(join(dir, 'node_modules', 'dep', 'index.js'));
    m.write(join(dir, '.wrangler', 'session.data'));
    m.write(join(dir, 'shots', 'playback.png'));
    m.write(join(dir, 'evidence', 'app', 'node_modules', 'dep', 'blob.bin'), '\0dep');
    m.write(join(dir, 'output', 'corpus.data'), Buffer.from([255, 0, 9]));
    const huge = join(dir, 'output', 'huge.txt');
    m.write(huge, 'not a small text record');
    // Real text beyond the limit; the over-size check is not just the NUL test.
    truncateSync(huge, 60 * 1024 * 1024);
    writeFileSync(huge, Buffer.alloc(8000, 'a'), { flag: 'r+' });
    m.write(join(dir, 'designs', 'concept.png'), Buffer.from([137, 80, 78, 71, 0, 9]));
    m.write(join(dir, 'evidence', 'note.md'), 'evidence\n');
    return targets;
  }

  function snapshotRecords(root, gone = new Set()) {
    const kept = {};
    const walk = (path) => {
      if (gone.has(path)) return;
      for (const entry of readdirSync(path, { withFileTypes: true })) {
        const child = join(path, entry.name);
        if (gone.has(child)) continue;
        if (entry.isDirectory()) walk(child);
        else if (entry.isSymbolicLink()) kept[child] = 'link';
        else kept[child] = createHash('sha256').update(readFileSync(child)).digest('hex');
      }
    };
    walk(root);
    return kept;
  }

  it('previews and removes precisely the ended, backed-up residue and pairs', (t) => {
    const m = endedMachine(t);
    const archivedGoal = join(m.roots.ended_programs, 'example', 'goals', '.archive', 'finished');
    const programme = join(m.roots.ended_archive, 'programs', 'network');
    const liveGoal = join(m.roots.ended_programs, 'example', 'goals', 'live');
    const refusedGoal = join(m.roots.ended_programs, 'example', 'goals', 'refused');
    const legacy = join(m.roots.ended_archive, 'goals-plain-cleanup-20261102');
    const project = join(m.roots.ended_archive, 'projects', 'old');
    const innerGoal = join(programme, 'goals', '.archive', 'inner');
    m.record(join(archivedGoal, 'LOG.md'), 'done\n');
    m.record(join(programme, 'README.md'), 'archived\n');
    m.record(join(programme, 'LOG.md'), 'programme log\n');
    m.record(join(liveGoal, 'LOG.md'), 'in progress\n');
    m.record(join(refusedGoal, 'LOG.md'), 'archive refused\n');
    m.write(join(refusedGoal, 'GOAL.json'), goalJson({ stage: 'done' }));
    m.write(join(refusedGoal, 'evidence.bin'), '\0');
    m.record(join(legacy, 'README.md'), 'legacy archive\n');
    m.record(join(project, 'README.md'), 'old project\n');
    m.record(join(innerGoal, 'LOG.md'), 'inner new log\n', 'inner old log\n');
    m.write(join(innerGoal, 'kept.bin'), '\0');
    const expected = new Map([...residueFixture(m, archivedGoal, { goalUnit: true }), ...residueFixture(m, programme)]);
    // Every loose file under evidence/ stays, whatever it is (Martin, 2026-12-21).
    // (A file over 50 MB there is kept by the same check; none is made here, since every kept file is hashed below.)
    const heldEvidence = [archivedGoal, programme].map((dir) => join(dir, 'evidence', 'corpus.data'));
    for (const path of heldEvidence) m.write(path, Buffer.from([255, 0, 9]));
    residueFixture(m, liveGoal, { goalUnit: true });
    for (const unit of [legacy, project]) {
      const binary = join(unit, 'old.bin');
      m.write(binary, '\0');
      expected.set(binary, 'binary');
    }
    for (const [slug, state, days, target] of [
      ['reached-old', 'reached', 31, true], ['reached-young', 'reached', 29, false],
      ['open', 'open', 31, false], ['dropped', 'dropped', 1, true],
    ]) {
      const dir = join(m.roots.ended_horizons, slug);
      m.record(join(dir, 'horizon.json'), JSON.stringify({
        schema: 'mc-desk-horizon', version: 1, slug, state, reached_at: new Date(NOW - days * DAY).toISOString(),
      }));
      m.write(join(dir, 'evidence', 'corpus.bin'), '\0frag');
      m.write(join(dir, 'evidence', 'description.txt'), 'text evidence\n');
      m.write(join(dir, 'scratch.bin'), '\0frag');
      if (target) { expected.set(join(dir, 'scratch.bin'), 'binary'); heldEvidence.push(join(dir, 'evidence', 'corpus.bin')); }
    }
    const excluded = join(programme, 'goals', '.archive', 'exploration-cost-budget', 'evidence', 'production-head-41d4fb9d60.json');
    m.record(join(dirname(dirname(excluded)), 'LOG.md'), 'archived\n');
    m.write(excluded, Buffer.from([0, 1, 0]));
    const link = join(archivedGoal, 'shots-link');
    symlinkSync(liveGoal, link);
    const protectedTree = join(programme, 'nested', 'shots');
    m.write(join(protectedTree, 'designs', 'kept.png'), '\0');
    const evidenceMedia = [
      join(programme, 'evidence', 'media', 'fr-a2-01', 'scene-1-narration-cast.wav'),
      join(programme, 'evidence', 'media', 'fr-a2-01', 'scene-1.png'),
    ];
    for (const path of evidenceMedia) m.write(path, '\0RIFF');
    const checkoutUnit = join(m.roots.ended_archive, 'programs', 'checkout-unit');
    m.record(join(checkoutUnit, 'README.md'), 'archive record\n');
    m.write(join(checkoutUnit, '.git', 'HEAD'), 'ref: refs/heads/main\n');
    m.write(join(checkoutUnit, 'tracked.bin'), '\0');
    const archivePair = m.pair('goal-example-finished-20260920T120000Z', { session: 'goal:example/finished', gzip: true });
    const programmeStem = 'programme-network-20260925T120000Z-00112233';
    const programmePair = m.pair(programmeStem);
    m.write(join(m.roots.ended_log, programmeStem + '.json'), JSON.stringify({ session_id: ID(1) }));
    m.write(join(m.roots.ended_log, 'runs.tsv'), `ts\tname\tsession\n2026-09-25\tprogramme:network\t${ID(1)}\n`);
    const oldPair = m.pair('archive-example-20260927T120000Z-00112233');
    const youngPair = m.pair('archive-example-20260929T120000Z-00112233', { at: NOW - 13 * DAY });
    const livePair = m.pair('goal-example-live-20260920T120000Z', { session: 'goal:example/live' });
    const unknownPair = m.pair('goal-example-unknown-20260920T120000Z');
    const openPair = m.pair('archive-open-20260920T120000Z-00112233');
    const activePair = m.pair('goal-example-finished-20260921T120000Z', { session: 'goal:example/finished', ended: false });
    const receiptStem = 'archive-s-20260920T120000Z-00112233';
    const sPair = m.pair(receiptStem);
    const replay = join(m.roots.scratch, receiptStem, 'replay');
    m.write(join(replay, '.git'), 'gitdir: /fake', NOW);
    for (const pair of [archivePair, programmePair, oldPair]) expected.set(pair[0], 'runner transcript');
    const options = m.options({ openIn: () => [], filesOpen: (paths) => new Map(paths.map((path) => [path, path === openPair[1] ? [42] : []])) });
    m.snapshot();
    const dry = runTidy(options);
    const list = JSON.parse(readFileSync(dry.listPath, 'utf8'));
    const targets = list.targets.filter(({ rule }) => rule === 'E');
    assert.deepEqual(new Map(targets.map(({ path, class: kind }) => [path, kind])), expected);
    assert.ok(targets.every(({ kind }) => kind === 'ended'));
    for (const [path, why] of [
      [link, 'symbolic link'], [protectedTree, 'design picture'], [excluded, 'excluded by backup-scope'],
      ...[...evidenceMedia, ...heldEvidence].map((path) => [path, 'evidence']),
      [checkoutUnit, 'unit is itself a checkout'],
      [innerGoal, 'not yet in mc-state'], [youngPair[0], '14 days'], [livePair[0], 'live owner'],
      [unknownPair[0], 'owner unknown'], [openPair[0], 'open'], [activePair[0], 'finalized'], [sPair[0], 'rule S'],
    ]) assert.ok(keptOf(list, path)?.why.includes(why), `${path}: ${keptOf(list, path)?.why}`);
    const companions = [archivePair, programmePair, oldPair].map((pair) => pair[1]);
    const removed = new Set([...expected.keys(), ...companions]);
    for (const path of removed) assert.equal(existsSync(path), true, `dry run kept ${path}`);
    const evidenceDirs = [m.roots.ended_archive, m.roots.ended_programs, m.roots.ended_horizons, m.roots.ended_log];
    const records = evidenceDirs.map((dir) => snapshotRecords(dir, removed));
    const apply = runTidy({ ...options, apply: true, daily: true });
    const applied = apply.outcome.applied.filter(({ path }) => expected.has(path));
    assert.deepEqual(new Set(applied.filter(({ ok }) => ok).map(({ path }) => path)), new Set(expected.keys()), JSON.stringify(applied.filter(({ ok }) => !ok)));
    for (const path of removed) assert.equal(existsSync(path), false, path);
    assert.deepEqual(evidenceDirs.map((dir) => snapshotRecords(dir)), records);
  });

  it('rechecks pushed records and changed files at apply and does not run in pressure or manual apply', (t) => {
    const m = endedMachine(t);
    const archived = (slug) => join(m.roots.ended_programs, 'example', 'goals', '.archive', slug);
    const stale = archived('stale');
    const published = archived('published');
    const recent = archived('recent');
    const record = join(published, 'LOG.md');
    m.record(join(stale, 'LOG.md'), 'new log\n', 'old log\n');
    m.record(record, 'old log\n', 'old log\n');
    m.record(join(recent, 'LOG.md'), 'unchanged log\n');
    const oldHead = m.snapshot();
    m.record(record, 'new log\n', 'new log\n');
    const newHead = m.snapshot();
    const binaries = [stale, published, recent].map((dir) => join(dir, 'binary'));
    for (const path of binaries) m.write(path, '\0old');
    const opts = m.options();
    const dry = runTidy(opts);
    assert.deepEqual(paths(ruled(dry.list, 'E')), binaries.slice(1));
    assert.equal(keptOf(dry.list, stale)?.why, 'not yet in mc-state');
    const noE = runTidy({ ...opts, apply: true, daily: true, pressure: true });
    assert.deepEqual(ruled(noE.list, 'E'), []);
    for (const path of binaries) assert.ok(existsSync(path), path);
    assert.deepEqual(paths(ruled(runTidy({ ...opts, apply: true }).list, 'E')), []);
    m.good(m.backup, 'update-ref', 'refs/remotes/origin/main', oldHead, newHead);
    m.write(binaries[2], '\0new');
    const answer = applyTidy({ ...opts, listPath: dry.listPath, facts: dry.facts, daily: true });
    assert.deepEqual(answer.applied.map(({ path, ok, why }) => [path, ok, why]), [
      [binaries[1], false, 're-check: not yet in mc-state'],
      [binaries[2], false, 're-check: file identity changed'],
    ]);
    assert.deepEqual(binaries.map((path) => readFileSync(path, 'utf8')), ['\0old', '\0old', '\0new']);
  });

  it('does not discard a recognized checkout with dirty or unpushed work', (t) => {
    const m = endedMachine(t);
    const dir = join(m.roots.ended_archive, 'programs', 'example');
    m.record(join(dir, 'README.md'), 'ended\n');
    m.snapshot();
    const [admin, dirty, unpushed, landed, pushed] = ['admin', 'dirty', 'unpushed', 'landed', 'pushed'].map((name) => join(dir, name));
    for (const checkout of [admin, dirty, landed, unpushed]) m.write(join(checkout, '.git', 'HEAD'), 'ref: refs/heads/main\n');
    m.write(join(dirty, 'file.txt'), 'uncommitted');
    m.write(join(unpushed, 'new.txt'), 'new');
    const common = join(admin, '.git');
    const gitdir = join(common, 'worktrees', 'pushed');
    m.write(join(gitdir, 'HEAD'), 'ref: refs/heads/advertised\n');
    m.write(join(pushed, '.git'), `gitdir: ${gitdir}\n`);
    const head = 'a'.repeat(40);
    const git = (cwd, args, options) => {
      if (args[0] !== '--no-optional-locks') return m.git(cwd, args, options);
      switch (args[4]) {
        case 'rev-parse':
          if (args.includes('--show-toplevel')) return cwd;
          if (args.includes('--git-common-dir')) return cwd === pushed ? common : join(cwd, '.git');
          return head;
        case 'status': return cwd === dirty ? ' M file.txt\n' : '';
        case 'worktree': return cwd === admin ? `worktree ${admin}\0\0worktree ${pushed}\0\0` : `worktree ${cwd}\0\0`;
        case 'rev-list': return cwd === landed || cwd === dirty ? '0\n' : '1\n';
        case 'for-each-ref': return `${head} advertised\n`;
        case 'ls-remote': return [landed, pushed].includes(cwd) ? `${head}\trefs/heads/advertised\n` : '';
        default: throw new Error(`unexpected Git read: ${args.join(' ')}`);
      }
    };
    const options = m.options({ git, removeWorktree: (repo, path) => {
      assert.equal(repo, common);
      assert.equal(path, pushed);
      rmSync(path, { recursive: true });
      return true;
    } });
    const result = runTidy({ ...options, apply: true, daily: true });
    assert.deepEqual(paths(ruled(result.list, 'E')), [landed, pushed]);
    assert.equal(keptOf(result.list, dirty)?.why, 'uncommitted changes');
    assert.equal(keptOf(result.list, unpushed)?.why, 'commits not established on main or a pushed branch');
    assert.equal(keptOf(result.list, admin)?.why, 'Git directory may own other worktrees');
    assert.deepEqual(result.outcome.applied.map(({ path, ok }) => [path, ok]), [[landed, true], [pushed, true]]);
    assert.equal(readFileSync(join(dirty, 'file.txt'), 'utf8'), 'uncommitted');
    assert.equal(readFileSync(join(unpushed, 'new.txt'), 'utf8'), 'new');
    assert.equal(existsSync(pushed), false);
    assert.equal(existsSync(landed), false);
    assert.equal(existsSync(common), true);
  });

  it('keeps a linked checkout whose HEAD only a stale local origin/main contains', (t) => {
    const m = endedMachine(t);
    const dir = join(m.roots.ended_archive, 'programs', 'example');
    m.record(join(dir, 'README.md'), 'ended\n');
    m.snapshot();
    const common = join(m.work, 'repo.git');
    const gitdir = join(common, 'worktrees', 'detached');
    const linked = join(dir, 'detached');
    m.write(join(gitdir, 'HEAD'), 'b'.repeat(40) + '\n');
    m.write(join(linked, '.git'), `gitdir: ${gitdir}\n`);
    const head = 'b'.repeat(40);
    let advertisedMain = 'a'.repeat(40);
    const git = (cwd, args, options) => {
      if (cwd !== linked) return m.git(cwd, args, options);
      const verb = args.find((arg) => ['rev-parse', 'status', 'for-each-ref', 'ls-remote', 'rev-list'].includes(arg));
      switch (verb) {
        case 'rev-parse': return args.includes('--show-toplevel') ? cwd : args.includes('--git-common-dir') ? common : head;
        case 'status': return '';
        // The local tracking ref was moved to HEAD; origin itself is one commit behind.
        case 'rev-list': return '0\n';
        case 'for-each-ref': return `${head} main\n`;
        case 'ls-remote': return `${advertisedMain}\trefs/heads/main\n`;
        default: throw new Error(`unexpected Git read: ${args.join(' ')}`);
      }
    };
    const opts = m.options({ git, removeWorktree: (repo, path) => { rmSync(path, { recursive: true }); return true; } });
    const kept = runTidy({ ...opts, apply: true, daily: true });
    assert.deepEqual(paths(ruled(kept.list, 'E')), []);
    assert.equal(keptOf(kept.list, linked)?.why, 'commits not established on main or a pushed branch');
    assert.equal(existsSync(linked), true);

    advertisedMain = head;
    const removed = runTidy({ ...opts, apply: true, daily: true });
    assert.deepEqual(removed.outcome.applied.map(({ path, ok }) => [path, ok]), [[linked, true]]);
    assert.equal(existsSync(linked), false);
  });

  it('proves all work in a standalone repository is pushed, including unchecked-out branches', (t) => {
    const m = endedMachine(t);
    const unit = join(m.roots.ended_archive, 'programs', 'example');
    const checkout = join(unit, 'checkout');
    m.record(join(unit, 'README.md'), 'ended\n');
    m.snapshot();
    const main = 'a'.repeat(40);
    let work = 'b'.repeat(40);
    let tracked = work;
    let pushed = null;
    const workRef = join(checkout, '.git', 'refs', 'heads', 'work');
    m.write(join(checkout, '.git', 'HEAD'), 'ref: refs/heads/main\n');
    m.write(workRef, work + '\n');
    // A stale local tracking ref does not turn the unchecked-out work into a backup.
    const opts = m.options({ git: (cwd, args, options) => {
      if (cwd !== checkout) return m.git(cwd, args, options);
      const verb = args.find((arg) => ['rev-parse', 'status', 'worktree', 'for-each-ref', 'ls-remote', 'rev-list'].includes(arg));
      switch (verb) {
        case 'rev-parse': return args.includes('--show-toplevel') ? cwd : args.includes('--git-common-dir') ? join(cwd, '.git') : main;
        case 'status': return '';
        case 'worktree': return `worktree ${cwd}\0\0`;
        case 'for-each-ref': return `${main} main\n${tracked} work\n`;
        case 'ls-remote': return `${main}\trefs/heads/main\n${pushed ? pushed + '\trefs/heads/work\n' : ''}`;
        case 'rev-list': {
          // HEAD/main is always covered. The separate branch has one further
          // tip, which Git only includes when asked about the repository's refs.
          const exclude = args.includes('--not') ? args.slice(args.indexOf('--not') + 1) : [];
          return args.includes('--all') && !exclude.includes(work) ? '1\n' : '0\n';
        }
        default: throw new Error(`unexpected Git read: ${args.join(' ')}`);
      }
    } });
    const refused = runTidy({ ...opts, apply: true, daily: true });
    assert.deepEqual(paths(ruled(refused.list, 'E')), []);
    assert.match(keptOf(refused.list, checkout)?.why, /commits not established/u);
    assert.equal(readFileSync(workRef, 'utf8'), work + '\n');

    pushed = work;
    const dry = runTidy(opts);
    assert.deepEqual(paths(ruled(dry.list, 'E')), [checkout]);

    work = 'c'.repeat(40);
    m.write(workRef, work + '\n');
    const answer = applyTidy({ ...opts, listPath: dry.listPath, facts: dry.facts, daily: true });
    assert.deepEqual(answer.applied.map(({ path, ok, why }) => [path, ok, why]),
      [[checkout, false, 're-check: commits not established on main or a pushed branch']]);
    assert.equal(readFileSync(workRef, 'utf8'), work + '\n');
    pushed = tracked = work;
    const applied = runTidy({ ...opts, apply: true, daily: true });
    assert.deepEqual(applied.outcome.applied.map(({ path, ok }) => [path, ok]), [[checkout, true]]);
    assert.equal(existsSync(checkout), false);
  });

  it('keeps both files when a pair opens, its open evidence fails, or S needs it during apply', (t) => {
    const m = endedMachine(t);
    const unit = join(m.roots.ended_archive, 'programs', 'example');
    const shots = join(unit, 'shots');
    m.record(join(unit, 'README.md'), 'ended\n');
    m.write(join(shots, 'picture.png'), '\0');
    m.snapshot();
    const stems = ['stream', 'stderr', 'unknown', 's-receipt', 'closed'].map((name) => `archive-${name}-20260920T120000Z`);
    const pairs = stems.map((stem) => m.pair(stem));
    const survivors = pairs.slice(0, -1).flat();
    const content = survivors.map((path) => readFileSync(path));
    let removing = false;
    const opts = m.options({
      filesOpen: (paths) => {
        const open = new Map(paths.map((path) => [path, []]));
        if (removing) {
          open.set(pairs[0][0], [42]);
          open.set(pairs[1][1], [43]);
          open.delete(pairs[2][1]);
        }
        return open;
      },
      remove: (path) => {
        rmSync(path, { recursive: true });
        if (path === shots) {
          removing = true;
          m.write(join(m.roots.scratch, stems[3], 'replay', '.git'), 'gitdir: /fake', NOW);
        }
      },
    });
    const result = runTidy({ ...opts, apply: true, daily: true });
    assert.deepEqual(paths(ruled(result.list, 'E')), [shots, ...pairs.map(([path]) => path).sort()]);
    const why = new Map(result.outcome.applied.map((item) => [item.path, item.ok ? null : item.why]));
    assert.deepEqual(pairs.map(([path]) => why.get(path)), [
      're-check: transcript pair is open', 're-check: transcript pair is open',
      're-check: could not establish open-file evidence', 're-check: rule S still needs its runner receipt', null,
    ]);
    assert.deepEqual(survivors.map((path) => readFileSync(path)), content);
    assert.ok(pairs[4].every((path) => !existsSync(path)));
  });

  it('keeps legacy pairs when S cannot list its scratch root', (t) => {
    const m = endedMachine(t);
    const stem = 'archive-s-20260920T120000Z';
    const pair = m.pair(stem);
    assert.deepEqual(paths(ruled(runTidy(m.options()).list, 'E')), [pair[0]], 'absent scratch root is not an error');
    m.write(join(m.roots.scratch, stem, 'replay', '.git'), 'gitdir: /fake', NOW);
    assert.equal(keptOf(runTidy(m.options()).list, pair[0])?.why, 'rule S still needs its runner receipt');
    const unreadable = m.options({ readDir: (path, options) => {
      if (path === m.roots.scratch) throw Object.assign(new Error('EACCES: scratch root'), { code: 'EACCES' });
      return readdirSync(path, options);
    } });
    const result = runTidy({ ...unreadable, apply: true, daily: true });
    assert.deepEqual(paths(ruled(result.list, 'E')), []);
    assert.equal(keptOf(result.list, pair[0])?.why, 'rule S receipt inventory unavailable: EACCES: scratch root');
    assert.ok(pair.every(existsSync));
  });

  it('put to use before its turn, a record pair and a file stay: the goal is live again, or the file is open', (t) => {
    const m = endedMachine(t);
    const archived = join(m.roots.ended_programs, 'example', 'goals', '.archive', 'finished');
    m.record(join(archived, 'LOG.md'), 'archived\n');
    const binary = join(archived, 'old.bin');
    m.write(binary, '\0');
    const [stream] = m.pair('goal-example-finished-20260920T120000Z', { session: 'goal:example/finished' });
    m.snapshot();
    let open = false;
    const openIn = (path) => (open && path === binary ? [99] : []);
    const { refused } = usedBeforeItsTurn({ ...m.options({ openIn }), daily: true }, () => {
      mkdirSync(join(m.roots.ended_programs, 'example', 'goals', 'finished'), { recursive: true });
      open = true;
    });
    assert.deepEqual(refused, {
      [stream]: 're-check: live owner',
      [binary]: 're-check: process 99 holds a file open in it',
    });
    for (const path of Object.keys(refused)) assert.ok(existsSync(path), path);
  });
});

describe('Y — landed and ended local branches', () => {
  function fixture(t) {
    const started = Date.now();
    const root = mkdtempSync(join(tmpdir(), 'mc-tidy-branches-'));
    const home = join(root, 'home');
    const env = {
      HOME: home, MC_HOME: join(home, '.memoro', 'mc'), MC_WORK_ROOT: join(home, 'mc'), CODEX_HOME: join(home, '.codex'),
    };
    const state = join(root, 'mc-state.git');
    const model = fakeGitModel();
    const reflogs = new Map();
    const gc = [];
    const restore = useGitRunner((cwd, args, opts) => {
      if (args[0] === 'reflog') {
        const ref = args.at(-1);
        const record = reflogs.get(ref);
        if (args[1] === 'exists') return { status: record ? 0 : 1, stdout: '' };
        // An empty reflog file exists but shows no entry, as in mc-server's bare repositories.
        return { status: 0, stdout: record.empty ? '' : `${record.tip}\t${ref}@{${record.at / 1000}}\n` };
      }
      if (args[0] === 'gc') { gc.push({ cwd, args }); return { status: 0, stdout: '' }; }
      return model.runner(cwd, args, opts);
    });
    t.after(() => { restore(); rmSync(root, { recursive: true, force: true }); });
    g(root, 'init', '-q', '--bare', state);
    const transport = stateTransport(state, model);
    const { bare, shas, work } = codeRepository({ root, env }, [
      ['squashed', 'merged.txt', 'merged by squash\n'],
      ['recent', 'recent.txt', 'newer than two weeks\n'],
      ['retired', 'ended.txt', 'keep this work\n'],
      ['on-disk', 'checkout.txt', 'open worktree\n'],
      ['goal/live', 'goal.txt', 'live goal\n'],
      ['old-project-branch', 'project.txt', 'converted project branch\n'],
      ['open-pr', 'pr.txt', 'still under review\n'],
      ['leaky', 'key.txt', `${'-----BEGIN '}PRIVATE KEY-----\n`],
    ], { withOrigin: true });
    const main = g(bare, 'rev-parse', 'main');
    g(bare, 'update-ref', 'refs/heads/ancestor', main);
    g(bare, 'update-ref', 'refs/heads/default', main);
    const upstream = join(root, 'upstream.git');
    g(upstream, 'update-ref', 'refs/heads/default', main);
    g(upstream, 'symbolic-ref', 'HEAD', 'refs/heads/default');
    g(bare, 'update-ref', 'refs/mc/keep', main);
    g(work, 'checkout', '-q', '-b', 'after-merge', 'squashed');
    writeFileSync(join(work, 'later.txt'), 'new work since merging\n');
    g(work, 'add', '-A');
    g(work, 'commit', '-qm', 'More work');
    g(work, 'push', '-q', 'origin', 'after-merge');
    shas['after-merge'] = g(work, 'rev-parse', 'HEAD');
    g(bare, 'worktree', 'add', '-q', join(root, 'held'), 'on-disk');
    const ref = (branch) => `refs/heads/${branch}`;
    const path = (branch) => join(bare, ref(branch));
    const local = model.repoByPath(bare);
    const remote = model.repoByPath(state);
    const setDate = (branch, days) => { local.commits.get(shas[branch]).at = (NOW - days * DAY) / 1000; };
    const reflog = (branch, record, tail = '') => {
      const path = join(bare, 'logs', ref(branch));
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, (record.empty ? '' :
        `${main} ${record.tip} Tidy Fixture <fixture@example.invalid> ${record.at / 1000} +0000\tupdate\n`) + tail);
      reflogs.set(ref(branch), record);
    };
    setDate('recent', 13);
    setDate('retired', 15);
    setDate('after-merge', 30);
    reflog('after-merge', { at: NOW - 13 * DAY, tip: shas['after-merge'] });
    reflog('retired', { empty: true });
    const goal = join(env.MC_WORK_ROOT, 'programs', 'p', 'goals', 'live', 'GOAL.json');
    mkdirSync(dirname(goal), { recursive: true });
    writeFileSync(goal, goalJson({ stage: 'build', status: 'ready', repos: ['memoro'] }));
    const converted = join(dirname(goal), '..', 'old-project-1');
    mkdirSync(converted);
    writeFileSync(join(converted, 'GOAL.json'), goalJson({ stage: 'build', status: 'ready', repos: ['memoro'] }));
    writeFileSync(join(converted, 'LOG.md'), '## 2026-10-11T12:00Z · runner · build · ready\n\nDone: converted from project p/old-project, step 1, phase 1\n');
    const project = join(converted, '..', '..', 'old-project');
    mkdirSync(project);
    writeFileSync(join(project, 'PLAN.json'), JSON.stringify({ steps: [{}] }));
    writeFileSync(join(project, 'STATE.json'), JSON.stringify({ steps: [{ branch: 'old-project-branch' }] }));
    const pulls = [
      { number: 7, state: 'MERGED', headRefName: 'squashed', headRefOid: shas.squashed, baseRefName: 'main' },
      { number: 6, state: 'MERGED', headRefName: 'after-merge', headRefOid: shas.squashed, baseRefName: 'main' },
      { number: 8, state: 'OPEN', headRefName: 'open-pr', headRefOid: shas['open-pr'], baseRefName: 'main' },
    ];
    const options = {
      env, now: NOW, branchPulls: () => pulls, branchTransport: transport,
      repos: [], cwds: () => [], filesOpen: () => [], prune: () => {}, goalWorktreeLock: (fn) => fn(),
    };
    const list = () => runTidy(options);
    const apply = (over = {}) => runTidy({ ...options, ...over, daily: true, apply: true });
    const remaining = () => [...local.refs.keys()].filter((name) => name.startsWith('refs/heads/')).sort();
    t.diagnostic(`Y fixture setup: ${Date.now() - started} ms`);
    return { env, options, transport, state, remote, local, shas, bare, model, gc, pulls, ref, path, list, apply, remaining, setDate, reflog };
  }

  it('only removes landed heads and old unowned heads with a verified archive', (t) => {
    const m = fixture(t);
    const arch = 'refs/archived/memoro/retired';
    m.model.calls.length = 0;
    const dry = m.list();
    const asked = (command) => m.model.calls.filter(({ args }) => args.includes(command)).length;
    assert.deepEqual(['diff-tree', 'cat-file', 'diff', 'ls-tree'].map(asked), [1, 1, 0, 0], 'one read per kind of question, not per commit');
    assert.deepEqual(ruled(dry.list, 'Y').map(({ path, kind, why }) => [path, kind, why]), [
      [m.path('ancestor'), 'branch', 'landed: ancestor of main'],
      [m.path('squashed'), 'branch', 'landed: merged as #7'],
      [m.path('retired'), 'branch', `ended: keep in mc-state as ${arch} before deletion`],
    ]);
    const survives = {
      'after-merge': 'changed within 14 days', default: 'default branch', 'goal/live': 'live goal', leaky: 'matches private-key',
      main: 'repository HEAD', 'old-project-branch': 'live goal', 'on-disk': 'worktree', 'open-pr': 'open pull request', recent: 'changed within 14 days',
    };
    for (const [branch, why] of Object.entries(survives)) assert.equal(keptOf(dry.list, m.path(branch))?.why, why);
    assert.deepEqual([...m.remote.refs], [], 'dry run does not store branches');
    assert.deepEqual(m.gc, []);
    const lsRemote = m.transport.lsRemote;
    let verified = 0;
    m.transport.lsRemote = (args) => {
      if (args.pattern === 'refs/archived/memoro/*' && m.remote.refs.has(arch)) {
        verified += 1;
        assert.equal(m.local.refs.get(m.ref('retired')), m.shas.retired, 'the branch exists at exact-tip verification');
        assert.equal(m.remote.refs.get(arch), m.shas.retired);
      }
      return lsRemote(args);
    };
    const done = m.apply();
    assert.equal(verified, 1, 'one verification read after the push');
    assert.deepEqual(paths(done.outcome.applied.filter(({ ok }) => ok)), paths(ruled(dry.list, 'Y')));
    assert.equal(done.outcome.applied.find(({ path }) => path === m.path('retired')).why, `ended: kept in mc-state as ${arch}`);
    assert.deepEqual(m.remaining(), Object.keys(survives).map(m.ref).sort());
    assert.ok(m.local.refs.has('refs/mc/keep'));
    assert.equal(m.remote.refs.get(arch), m.shas.retired);
    assert.deepEqual(m.gc, [{ cwd: m.bare, args: ['gc'] }], 'one gc, using Git’s default prune grace');
    assert.deepEqual(done.list.gc, [{ repo: 'memoro', bytes: 0 }]);
    // ls-remote also matches a pattern after a slash; even an archive that
    // matches the unpublished glob is outside the backup's prune namespace.
    const suffixMatch = 'refs/archived/memoro/nested/refs/unpublished/memoro/retired';
    m.remote.refs.set(suffixMatch, m.shas.retired);
    m.remote.refs.set('refs/unpublished/memoro/retired', m.shas.retired);
    assert.equal(runBackup({ env: m.env, remote: m.state, transport: m.transport, print: () => {}, warn: () => {} }), 0);
    assert.equal(m.remote.refs.get(arch), m.shas.retired);
    assert.equal(m.remote.refs.get(suffixMatch), m.shas.retired);
    assert.equal(m.remote.refs.has('refs/unpublished/memoro/retired'), false);
  });

  for (const failure of ['push refusal', 'lost acknowledgement', 'mismatched verification']) {
    it(`keeps an ended branch after ${failure}, then finishes on retry`, (t) => {
      const m = fixture(t);
      const arch = 'refs/archived/memoro/retired';
      if (failure === 'push refusal') m.transport.refuse = 'receiver refused the update';
      else if (failure === 'lost acknowledgement') {
        // The receiver stores the tip, but the push reports failure: Y has no
        // success for it and keeps the branch; the retry confirms and deletes.
        const push = m.transport.push;
        m.transport.push = (args) => {
          m.transport.push = push;
          push(args);
          return { ok: false, reason: 'connection closed before acknowledgement' };
        };
      } else {
        const lsRemote = m.transport.lsRemote;
        m.transport.lsRemote = (args) => {
          if (args.pattern !== 'refs/archived/memoro/*' || !m.remote.refs.has(arch)) return lsRemote(args);
          m.transport.lsRemote = lsRemote;
          return { ok: true, refs: new Map([[arch, m.shas.recent]]) };
        };
      }
      const keep = m.apply().outcome.applied.find(({ path }) => path === m.path('retired'));
      assert.equal(keep.ok, false);
      assert.match(keep.why, { 'push refusal': /archive push failed: receiver refused/u,
        'lost acknowledgement': /archive push failed: connection closed/u }[failure] ?? /archive verification failed/u);
      assert.equal(m.local.refs.get(m.ref('retired')), m.shas.retired);
      assert.ok(m.apply().outcome.applied.some(({ path, ok }) => path === m.path('retired') && ok));
      assert.equal(m.local.refs.has(m.ref('retired')), false);
      assert.equal(m.remote.refs.get(arch), m.shas.retired);
      assert.deepEqual(m.transport.pushed, [arch], 'retry does not rewrite a stored tip');
    });
  }

  it('keeps every branch when GitHub is unreadable, and does not ask GitHub under pressure', (t) => {
    const m = fixture(t);
    const before = m.remaining();
    let asked = 0;
    const branchPulls = () => { asked += 1; throw new Error('GitHub unavailable'); };
    const kept = m.apply({ branchPulls }).list;
    assert.deepEqual(ruled(kept, 'Y'), []);
    assert.deepEqual(kept.kept.filter(({ rule }) => rule === 'Y').map(({ path, why }) => [path, why]),
      before.map((ref) => [join(m.bare, ref), 'read failed: GitHub unavailable']));
    assert.deepEqual(m.remaining(), before);
    assert.deepEqual([...m.remote.refs], []);
    const pressure = runTidy({ ...m.options, branchPulls, apply: true, daily: true, pressure: true });
    assert.equal(asked, 1, 'daily asked once, in its one inventory; pressure did not ask');
    assert.deepEqual(ruled(pressure.list, 'Y'), []);
    assert.deepEqual(m.remaining(), before);
    assert.deepEqual(m.gc, []);
  });

  for (const archiveUnavailable of [false, true]) {
    it(`deletes landed heads ${archiveUnavailable ? 'when the archive read fails' : 'without any ended candidate'}`, (t) => {
      const m = fixture(t);
      if (archiveUnavailable) m.transport.lsRemote = () => ({ ok: false, reason: 'mc-state unavailable' });
      else for (const branch of ['retired', 'leaky']) m.setDate(branch, 13);
      const { list, outcome } = m.apply();
      assert.deepEqual(outcome.applied.map(({ path, ok }) => [path, ok]), [
        [m.path('ancestor'), true], [m.path('squashed'), true],
      ]);
      for (const branch of ['ancestor', 'squashed']) assert.equal(m.local.refs.has(m.ref(branch)), false);
      assert.equal(m.local.refs.get(m.ref('retired')), m.shas.retired);
      assert.equal(keptOf(list, m.path('retired'))?.why,
        archiveUnavailable ? 'read failed: mc-state unavailable' : 'changed within 14 days');
      assert.deepEqual(m.transport.pushed, []);
      assert.deepEqual(m.gc, [{ cwd: m.bare, args: ['gc'] }]);
    });
  }

  it('keeps old branches whose reflogs are malformed, even if Git shows an earlier valid entry', (t) => {
    const m = fixture(t);
    const broken = 'malformed reflog entry\n';
    m.reflog('retired', { empty: true }, broken);
    m.reflog('after-merge', { tip: m.shas['after-merge'], at: OLD }, broken);
    const { list } = m.apply();
    for (const branch of ['retired', 'after-merge']) {
      assert.match(keptOf(list, m.path(branch))?.why ?? '', /^read failed: ambiguous reflog/u);
      assert.equal(m.local.refs.get(m.ref(branch)), m.shas[branch]);
    }
    assert.deepEqual(m.transport.pushed, []);
  });

  for (const stored of ['refs/unpublished/memoro/leaky', 'refs/archived/memoro/leaky', 'refs/unpublished/memoro-cli/leaky']) {
    it(`keeps and does not push a branch rejected by today's scan even if ${stored} holds its tip`, (t) => {
      const m = fixture(t);
      m.remote.refs.set(stored, m.shas.leaky);
      const { list } = m.apply();
      assert.equal(keptOf(list, m.path('leaky'))?.why, 'matches private-key');
      assert.equal(m.local.refs.get(m.ref('leaky')), m.shas.leaky);
      assert.deepEqual(m.transport.pushed, ['refs/archived/memoro/retired']);
      assert.deepEqual([...m.remote.refs], [[stored, m.shas.leaky], ['refs/archived/memoro/retired', m.shas.retired]]);
    });
  }

  it('archives a reused branch name under its tip and does not delete a tip that moves during verification', (t) => {
    const m = fixture(t);
    const base = 'refs/archived/memoro/retired';
    assert.ok(m.apply().outcome.applied.some(({ path, ok }) => path === m.path('retired') && ok));
    const newTip = m.shas['open-pr'];
    const suffix = `${base}@${newTip.slice(0, 7)}`;
    g(m.bare, 'update-ref', m.ref('retired'), newTip);
    const lsRemote = m.transport.lsRemote;
    m.transport.lsRemote = (args) => {
      if (args.pattern === 'refs/archived/memoro/*' && m.remote.refs.has(suffix)) {
        m.transport.lsRemote = lsRemote;
        g(m.bare, 'update-ref', m.ref('retired'), m.shas.recent, newTip);
      }
      return lsRemote(args);
    };
    const kept = m.apply().outcome.applied.find(({ path }) => path === m.path('retired'));
    assert.equal(kept.ok, false);
    assert.match(kept.why, /branch deletion refused: .*tip changed/u);
    assert.equal(m.local.refs.get(m.ref('retired')), m.shas.recent);
    assert.equal(m.remote.refs.get(base), m.shas.retired);
    assert.equal(m.remote.refs.get(suffix), newTip);
    // Retry at the archived tip: no second push, then deletion.
    g(m.bare, 'update-ref', m.ref('retired'), newTip);
    assert.ok(m.apply().outcome.applied.some(({ path, ok }) => path === m.path('retired') && ok));
    assert.deepEqual(m.transport.pushed, [base, suffix]);
  });
});

describe('D — finished desk and runner checkouts', () => {
  it('releases only the eligible checkouts, archives unlanded tips first, and preserves design and job records', async (t) => {
    const started = Date.now();
    const root = mkdtempSync(join(tmpdir(), 'mc-tidy-desk-'));
    const home = join(root, 'home');
    const env = {
      HOME: home, MC_HOME: join(home, '.memoro', 'mc'), MC_WORK_ROOT: join(home, 'mc'),
      CODEX_HOME: join(home, '.codex'), CLAUDE_CONFIG_DIR: join(home, '.claude'),
    };
    const roots = tidyRoots(env);
    const model = fakeGitModel();
    const restore = useGitRunner((cwd, args, opts) => args[0] === 'reflog' && args[1] === 'exists'
      ? { status: 1, stdout: '' } : model.runner(cwd, args, opts));
    t.after(() => { restore(); rmSync(root, { recursive: true, force: true }); });
    const state = join(root, 'mc-state.git');
    g(root, 'init', '-q', '--bare', state);
    const transport = stateTransport(state, model);
    const remote = model.repoByPath(state);
    const { bare, shas } = codeRepository({ root, env }, [
      ['older', 'squashed.txt', 'squash merged\n'],
      ['recent-landing', 'recent.txt', 'recently squash merged\n'],
      ['closed', 'closed.txt', 'closed before landing\n'],
    ], { withOrigin: true });
    const local = model.repoByPath(bare);
    const main = g(bare, 'rev-parse', 'main');
    const archive = 'refs/archived/memoro/closed';
    const old = (path, days) => {
      if (lstatSync(path).isDirectory()) for (const name of readdirSync(path)) old(join(path, name), days);
      utimesSync(path, (NOW - days * DAY) / 1000, (NOW - days * DAY) / 1000);
    };
    const write = (path, body) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, body); };
    const add = (path, branch) => {
      if (!local.refs.has(`refs/heads/${branch}`)) g(bare, 'update-ref', `refs/heads/${branch}`, main);
      g(bare, 'worktree', 'add', '-q', path, branch);
      return path;
    };
    const desk = (name) => add(join(roots.desk_work, name, 'memoro'), name);
    const older = desk('older');
    const younger = desk('younger');
    const recentLanding = desk('recent-landing');
    const dirty = desk('dirty');
    write(join(dirty, 'a.txt'), 'local changes');
    const masked = new Map([
      [desk('assume-unchanged'), 'h a.txt\0'],
      [desk('skip-worktree'), 'S a.txt\0'],
      [desk('unreadable-index'), null],
    ]);
    for (const path of masked.keys()) write(join(path, 'a.txt'), 'masked local edit\n');
    const ignored = desk('ignored');
    write(join(ignored, 'local.db'), 'ignored but irreplaceable');
    const checkedOut = desk('closed');
    const empty = desk('empty');
    const review = desk('open-pr');
    const busy = desk('busy');
    const moved = desk('changed-after-list');
    const indexChanged = desk('index-changed-after-list');
    const partial = desk('branch-refused');
    const curation = add(join(roots.desk_curation, 'turn', 'memoro'), 'curation');
    g(checkedOut, 'checkout', '-q', 'closed');
    write(join(checkedOut, 'later.txt'), 'an unpushed tip');
    g(checkedOut, 'add', '-A');
    g(checkedOut, 'commit', '-qm', 'Unpushed work');
    const closedTip = g(checkedOut, 'rev-parse', 'HEAD');
    assert.notEqual(closedTip, shas.closed);
    local.commits.get(closedTip).at = (NOW - 15 * DAY) / 1000;
    const detached = join(roots.desk_work, 'detached', 'memoro');
    g(bare, 'worktree', 'add', '-q', '--detach', detached, shas.closed);
    write(join(detached, 'detached.txt'), 'only in this checkout');
    g(detached, 'add', '-A');
    g(detached, 'commit', '-qm', 'Detached work');

    const binary = Buffer.from([0, 10, 255]);
    const design = (name, days) => {
      const path = join(roots.desk_design, name);
      write(join(path, 'notes.txt'), 'design text\n');
      write(join(path, 'sample.bin'), binary);
      write(join(path, 'designs', 'sample.png'), binary);
      write(join(path, 'node_modules', 'pkg.js'), 'dependency');
      write(join(path, 'large.txt'), Buffer.alloc(8192, 65)); // Not in the binary class; only size qualifies it.
      truncateSync(join(path, 'large.txt'), 60_000_000);
      old(path, days);
      return path;
    };
    const recentDesign = design('young', 29);
    const oldDesign = design('old', 31);
    const externalBinary = join(root, 'outside-design.bin');
    const hardLinkedDesign = join(oldDesign, 'hard.bin');
    write(externalBinary, binary);
    chmodSync(externalBinary, 0o400);
    linkSync(externalBinary, hardLinkedDesign);
    old(oldDesign, 31);

    const job = (name, state, days) => {
      const dir = join(roots.desk_jobs, name);
      const checkout = add(join(dir, 'work', 'memoro'), name);
      const raw = state && `{ "state": "${state}" }\n`;
      const timeline = '{"event":"fixture"}\n';
      if (state) write(join(dir, 'state.json'), raw);
      write(join(dir, 'timeline.jsonl'), timeline);
      write(join(dir, 'tmp', 'temp'), binary);
      write(join(dir, 'elsewhere.bin'), binary);
      old(dir, days);
      return { dir, checkout, raw, timeline, tmp: join(dir, 'tmp') };
    };
    const done = job('old-done', 'done', 8);
    const failed = job('old-failed', 'failed', 8);
    const recent = job('recent-done', 'done', 6);
    const running = job('running', 'running', 8);
    const unknown = job('unknown', null, 8);
    for (const path of [
      older, recentLanding, dirty, ...masked.keys(), ignored, checkedOut, empty, review, busy, moved, indexChanged, partial, curation, detached,
    ]) old(path, 4);
    old(younger, 2);

    const pulls = [
      { number: 7, state: 'MERGED', headRefName: 'older', headRefOid: shas.older, baseRefName: 'main',
        mergedAt: new Date(NOW - 4 * DAY).toISOString() },
      { number: 8, state: 'OPEN', headRefName: 'open-pr' },
      { number: 9, state: 'CLOSED', headRefName: 'closed', headRefOid: shas.closed },
      { number: 10, state: 'MERGED', headRefName: 'recent-landing', headRefOid: shas['recent-landing'], baseRefName: 'main',
        mergedAt: new Date(NOW - 2 * DAY).toISOString() },
    ];
    const releases = [];
    const options = {
      env, now: NOW, repos: [], branchPulls: () => pulls, branchTransport: transport,
      cwds: () => [{ cwd: home }, { cwd: join(busy, 'child') }],
      git: (cwd, args) => {
        if (args.includes('status')) {
          if (masked.has(cwd)) return ''; // Git's porcelain can miss edits under these index flags.
          if (cwd === ignored) return '!! local.db\n';
        }
        if (args.includes('ls-files') && masked.has(cwd)) return masked.get(cwd);
        const result = model.runner(cwd, args, {});
        return result.status === 0 ? result.stdout : null;
      },
      filesOpen: () => [], openIn: () => [], prune: () => {}, goalWorktreeLock: (fn) => fn(),
      release(wt, { expectedTip, branchHold }) {
        const { path, branch } = wt;
        assert.equal(local.refs.get(`refs/heads/${branch}`), expectedTip);
        if (branch === 'closed') assert.equal(remote.refs.get(archive), closedTip, 'archive must verify before release');
        const result = releaseWorktree(wt, {
          expectedTip, branchHold: branch === 'branch-refused' ? () => 'fixture branch refusal' : branchHold,
        });
        releases.push([path, result.checkout, result.branch]);
        return result;
      },
    };
    t.diagnostic(`D fixture setup: ${Date.now() - started} ms`);

    const dry = runTidy(options);
    const designTargets = ['large.txt', 'node_modules', 'sample.bin'].map((name) => join(oldDesign, name));
    const releasable = [older, checkedOut, empty, curation, done.checkout, failed.checkout];
    const expected = [...releasable, moved, indexChanged, partial, ...designTargets, done.tmp, failed.tmp].sort();
    const d = ruled(dry.list, 'D');
    assert.deepEqual(paths(d).sort(), expected);
    assert.deepEqual([...new Set(d.map(({ kind }) => kind))], ['desk']);
    assert.equal(d.find(({ path }) => path === older).why, 'landed: merged as #7');
    assert.match(d.find(({ path }) => path === checkedOut).why, /keep in mc-state/u);
    assert.equal(remote.refs.has(archive), false, 'a dry run does not write an archive');
    for (const path of masked.keys()) assert.match(keptOf(dry.list, path)?.why || '', /index/u, path);
    for (const [path, why] of [
      [younger, /changed within 3 days/u], [recentLanding, /landed within 3 days/u], [dirty, /tracked or untracked/u], [ignored, /ignored files/u],
      [review, /open pull request/u], [busy, /process stands/u], [detached, /detached/u],
      [recentDesign, /within 30 days/u], [recent.dir, /within 7 days/u],
      [running.dir, /not finished/u], [unknown.dir, /unreadable state.json/u],
      [hardLinkedDesign, /hard link/u],
    ]) assert.match(keptOf(dry.list, path)?.why || '', why, path);

    const pressure = runTidy({ ...options, apply: true, daily: true, pressure: true });
    assert.deepEqual(ruled(pressure.list, 'D'), []);
    assert.equal(releases.length, 0);
    write(join(moved, 'a.txt'), 'another checkout version');
    old(moved, 4); // Backdated and clean again below: metadata alone still invalidates the list.
    write(join(moved, 'a.txt'), 'one\n');
    old(moved, 4);
    masked.set(indexChanged, 'h a.txt\0'); // Only the Git index changed, outside the checkout.
    const applied = applyTidy({ ...options, listPath: dry.listPath, facts: dry.facts, daily: true });
    const outcome = new Map(applied.applied.map((item) => [item.path, item]));
    assert.deepEqual(paths(applied.applied.filter(({ ok }) => ok)).sort(), expected.filter((path) => path !== moved && path !== indexChanged));
    assert.deepEqual(releases.sort(), [...releasable.map((path) => [path, true, true]), [partial, true, false]].sort());
    assert.match(outcome.get(moved)?.why, /changed since the list/u);
    assert.match(outcome.get(indexChanged)?.why, /re-check: index entries/u);
    assert.equal(outcome.get(partial)?.why, 'checkout removed, branch kept: fixture branch refusal');
    assert.equal(outcome.get(partial)?.checkout_removed, true);
    assert.equal(outcome.get(partial)?.branch_removed, false);
    assert.equal(local.refs.get('refs/heads/branch-refused'), main);
    assert.equal(remote.refs.get(archive), closedTip);
    for (const path of [...releasable, partial, ...designTargets, done.tmp, failed.tmp]) assert.equal(existsSync(path), false, path);
    for (const [name, path] of Object.entries({ older, closed: checkedOut, empty, curation, 'old-done': done.checkout, 'old-failed': failed.checkout })) {
      assert.equal(local.refs.has(`refs/heads/${name}`), false, path);
    }
    for (const path of [younger, recentLanding, dirty, ignored, review, busy, moved, detached, recent.checkout, running.checkout, unknown.checkout]) {
      assert.equal(existsSync(path), true, path);
    }
    for (const path of masked.keys()) {
      assert.equal(readFileSync(join(path, 'a.txt'), 'utf8'), path === indexChanged ? 'one\n' : 'masked local edit\n');
      assert.equal(local.refs.get(`refs/heads/${path.split('/').at(-2)}`), main);
    }
    for (const path of [recentDesign, oldDesign]) {
      assert.equal(readFileSync(join(path, 'notes.txt'), 'utf8'), 'design text\n');
      assert.deepEqual(readFileSync(join(path, 'designs', 'sample.png')), binary);
    }
    assert.deepEqual(readFileSync(join(recentDesign, 'sample.bin')), binary);
    assert.deepEqual(readFileSync(hardLinkedDesign), binary);
    assert.deepEqual(readFileSync(externalBinary), binary);
    assert.equal(lstatSync(externalBinary).mode & 0o777, 0o400);
    for (const j of [done, failed, recent, running, unknown]) {
      assert.equal(readFileSync(join(j.dir, 'timeline.jsonl'), 'utf8'), j.timeline);
      assert.deepEqual(readFileSync(join(j.dir, 'elsewhere.bin')), binary);
      if (j.raw) assert.equal(readFileSync(join(j.dir, 'state.json'), 'utf8'), j.raw);
      else assert.equal(existsSync(join(j.dir, 'state.json')), false);
    }
    for (const j of [recent, running, unknown]) assert.deepEqual(readFileSync(join(j.tmp, 'temp')), binary);

    let printed = '';
    await tidyCommand({ apply: true }, {
      stdout: { write: (text) => { printed += text; } }, docker: () => null,
      tidy: () => ({ list: applied.list, listPath: dry.listPath, outcome: applied }),
    });
    assert.match(printed, /checkout removed, branch kept: fixture branch refusal/u);
  });

  it('reads a desk worktree’s age and cleanliness from the work, and removes a detached one whose commit is in main', (t) => {
    const root = mkdtempSync(join(tmpdir(), 'mc-tidy-work-'));
    const home = join(root, 'home');
    const env = {
      HOME: home, MC_HOME: join(home, '.memoro', 'mc'), MC_WORK_ROOT: join(home, 'mc'),
      CODEX_HOME: join(home, '.codex'), CLAUDE_CONFIG_DIR: join(home, '.claude'),
    };
    const roots = tidyRoots(env);
    const model = fakeGitModel();
    const restore = useGitRunner((cwd, args, opts) => args[0] === 'reflog' && args[1] === 'exists'
      ? { status: 1, stdout: '' } : model.runner(cwd, args, opts));
    t.after(() => { restore(); rmSync(root, { recursive: true, force: true }); });
    const state = join(root, 'mc-state.git');
    g(root, 'init', '-q', '--bare', state);
    const { bare, work } = codeRepository({ root, env }, [], { withOrigin: true });
    const local = model.repoByPath(bare);
    const write = (path, body) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, body); };
    write(join(work, '.gitignore'), 'node_modules\n.wrangler/\npublic/dist/\nwrangler.staging.json\n.terraform/\n.build/\nlocal.db\n');
    for (const file of ['src/code.js', 'public/page.html', 'tail-worker/tail.js', 'infra/google/versions.tf']) write(join(work, file), `${file}\n`);
    g(work, 'add', '-A');
    g(work, 'commit', '-qm', 'A tree with generated places');
    g(work, 'push', '-q', 'origin', 'main');
    g(work, 'push', '-q', 'upstream', 'main');
    g(bare, 'update-ref', 'refs/remotes/origin/main', g(work, 'rev-parse', 'HEAD'));
    const main = g(bare, 'rev-parse', 'main');

    const ignored = new Map();
    const at = (path, days) => {
      const when = new Date(NOW - days * DAY);
      if (lstatSync(path).isDirectory()) for (const name of readdirSync(path)) at(join(path, name), days);
      lutimesSync(path, when, when);
    };
    const add = (path, name, { detach = false } = {}) => {
      if (!detach) g(bare, 'update-ref', `refs/heads/${name}`, main);
      g(bare, 'worktree', 'add', '-q', ...(detach ? ['--detach', path, main] : [path, name]));
      return path;
    };
    const desk = (name, options) => add(join(roots.desk_work, name, 'memoro'), name, options);
    /** An ignored file written yesterday, and the line `git status --ignored=matching` names it by. */
    const leave = (tree, file, body = 'generated\n', entry = file) => {
      write(join(tree, file), body);
      lutimesSync(join(tree, file), new Date(NOW - DAY), new Date(NOW - DAY));
      ignored.set(tree, [...(ignored.get(tree) || []), `!! ${entry}`]);
    };
    const tfstate = 'infra/google/.terraform/terraform.tfstate';
    const terraform = (tree, fields) => leave(tree, tfstate, JSON.stringify({ version: 3, ...fields }), 'infra/google/.terraform/');
    const server = (tree) => leave(tree, '.wrangler/state/local.sqlite', 'rows', '.wrangler/');
    const tracked = (tree) => utimesSync(join(tree, 'src', 'code.js'), new Date(NOW - DAY), new Date(NOW - DAY));

    const dependencies = join(root, 'shared-deps');
    write(join(dependencies, 'pkg', 'index.js'), 'a dependency');
    const trees = {};
    for (const name of ['rebuilt', 'generated', 'tracked', 'unknown', 'resource', 'local-backend', 'unlanded', 'open-pr']) trees[name] = desk(name);
    for (const name of ['detached', 'detached-too', 'detached-ahead', 'detached-tracked']) trees[name] = desk(name, { detach: true });
    // The model names a worktree's admin directory after its folder, so the one with a rebase waiting gets its own.
    trees['detached-rebase'] = add(join(roots.desk_work, 'detached-rebase', 'rebasing'), 'detached-rebase', { detach: true });
    trees.curation = add(join(roots.desk_curation, 'turn', 'memoro'), 'curation');
    trees['curation-generated'] = add(join(roots.desk_curation, 'second', 'memoro'), 'curation-generated');
    trees['curation-detached'] = add(join(roots.desk_curation, 'third', 'memoro'), 'curation-detached', { detach: true });
    for (const name of ['unlanded', 'detached-ahead']) {
      write(join(trees[name], 'new.txt'), 'not in main\n');
      g(trees[name], 'add', '-A');
      g(trees[name], 'commit', '-qm', `Work in ${name}`);
    }
    local.commits.get(g(trees.unlanded, 'rev-parse', 'HEAD')).at = (NOW - DAY) / 1000;
    for (const tree of Object.values(trees)) at(tree, 4);

    // Written after the ageing, so the directories they are made in are new too.
    server(trees.rebuilt);
    const built = trees.generated;
    server(built);
    leave(built, 'public/dist/app.js', 'bundle', 'public/dist/');
    symlinkSync(dependencies, join(built, 'node_modules'));
    lutimesSync(join(built, 'node_modules'), new Date(NOW - DAY), new Date(NOW - DAY));
    ignored.set(built, [...ignored.get(built), '!! node_modules']);
    leave(built, 'wrangler.staging.json');
    leave(built, 'tail-worker/wrangler.staging.json');
    leave(built, 'infra/google/.build/plan', 'plan', 'infra/google/.build/');
    terraform(built, { backend: { type: 'gcs' }, modules: [{ path: ['root'], resources: {} }] });
    // What OpenTofu and the deploy scripts wrote counts for age, unlike what a server rebuilds.
    at(join(built, 'infra'), 4);
    at(join(built, 'wrangler.staging.json'), 4);
    at(join(built, 'tail-worker'), 4);
    for (const name of ['tracked', 'curation']) server(trees[name]);
    tracked(trees.tracked);
    tracked(trees['detached-tracked']);
    leave(trees.unknown, 'local.db', 'irreplaceable');
    at(trees.unknown, 4);
    terraform(trees.resource, { backend: { type: 'gcs' }, resources: [{ type: 'google_project' }] });
    terraform(trees['local-backend'], { backend: { type: 'local' } });
    for (const name of ['resource', 'local-backend']) at(join(trees[name], 'infra'), 4);
    leave(trees['curation-generated'], 'wrangler.staging.json');
    at(join(trees['curation-generated'], 'wrangler.staging.json'), 4);
    at(trees['curation-generated'], 4);
    const admin = readFileSync(join(trees['detached-rebase'], '.git'), 'utf8').replace('gitdir: ', '').trim();
    mkdirSync(join(admin, 'rebase-merge'), { recursive: true });

    const options = {
      env, now: NOW, repos: [], branchTransport: stateTransport(state, model),
      branchPulls: () => [{ number: 8, state: 'OPEN', headRefName: 'open-pr' }],
      cwds: () => [{ cwd: home }], filesOpen: () => [], openIn: () => [], prune: () => {}, goalWorktreeLock: (fn) => fn(),
      git: (cwd, args) => {
        const result = model.runner(cwd, args, {});
        if (result.status !== 0) return null;
        return args.includes('status') ? `${result.stdout}${(ignored.get(cwd) || []).map((line) => `${line}\n`).join('')}` : result.stdout;
      },
    };
    const dry = runTidy(options);
    const releasable = ['rebuilt', 'generated', 'detached', 'detached-too'].map((name) => trees[name]);
    assert.deepEqual(paths(ruled(dry.list, 'D')).sort(), [...releasable].sort(), JSON.stringify(dry.list.kept));
    for (const [name, why] of [
      ['tracked', /changed within 3 days/u], ['unknown', /ignored files/u], ['resource', /ignored files/u], ['local-backend', /ignored files/u],
      ['unlanded', /changed within 14 days/u], ['open-pr', /open pull request/u], ['detached-ahead', /commit is not in main/u],
      ['detached-rebase', /git operation is in progress/u], ['detached-tracked', /changed within 3 days/u],
      ['curation', /changed within 3 days/u], ['curation-generated', /ignored files/u], ['curation-detached', /^detached checkout$/u],
    ]) assert.match(keptOf(dry.list, trees[name])?.why || '', why, name);

    // A server writing between the list and its use grows the bytes and changes no work.
    write(join(trees.rebuilt, '.wrangler', 'state', 'local.sqlite'), 'more rows than before');
    const applied = applyTidy({ ...options, listPath: dry.listPath, facts: dry.facts, daily: true });
    assert.deepEqual(paths(applied.applied.filter(({ ok }) => ok)).sort(), [...releasable].sort(), JSON.stringify(applied.applied));
    for (const [name, path] of Object.entries(trees)) assert.equal(existsSync(path), !releasable.includes(path), name);
    assert.equal(local.refs.has('refs/heads/rebuilt'), false);
    assert.equal(readFileSync(join(dependencies, 'pkg', 'index.js'), 'utf8'), 'a dependency', 'the link leaves, not what it names');
  });
});
