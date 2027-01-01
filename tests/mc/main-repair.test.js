import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { answerHeldMend, answerMainMend, attributeMainRepair, landOnProduction, mainMendBranch, mainMendPrompt, mainMendReading, mainRepairWaits, publishMainMend, readMainMends,
  requestMainRepair, shapeMainRedTest, updateMainMends, wayBackHeld } from '../../src/mc/main-repair.js';
import { run as runRepo } from '../../src/mc/commands/repo.js';
import { endRepairRecord, openRepairRecord, readProductionRepairs } from '../../src/mc/production-repair.js';
import { settleProductionRepairs } from '../../src/mc/production-return.js';
import { mergesPath, parseQueue } from '../../src/mc/merge-queue.js';
import { queueMerge } from '../../src/mc/merger.js';
import { readTextOrNull } from '../../src/mc/goals.js';
import { writeJsonAtomic } from '../../src/mc/atomic-write.js';
import { realLock } from '../../src/mc/runner-lock.js';
import { repairFromRun, repairFromStop, runOfReport } from '../../src/mc/nightly-loop.js';
import { mainRedPath } from '../../src/mc/selector-miss.js';
import { redTests } from '../../src/mc/tap-red.js';
import { commandFailure, writeCommandOutput } from '../../src/mc/command-failure.js';
import { explanationOf, redDetailLines } from '../../src/mc/red-explanation.js';

function stateWith(entries = []) {
  let state = structuredClone(entries);
  return {
    root: '/fixture/home', repo: 'memoro-cli',
    read: () => ({ version: 1, entries: state }),
    write: (_path, value) => { state = structuredClone(value.entries); },
    lock: (_root, fn) => fn(),
    entries: () => structuredClone(state),
  };
}

const landed = (extra = {}) => ({ id: 'prior-id', file: 'tests/red.test.js', state: 'landed', pr: 1539,
  base: 'measured-base', landed_commit: 'repair-commit', ...extra });

describe('main-red repair evidence', () => {
  for (const [label, contains, extra] of [
    ['false', () => false, {}],
    ['true', () => true, {}],
    ['null', () => null, {}],
    ['absent', undefined, {}],
    ['no landed_commit', () => false, { landed_commit: undefined }],
  ]) {
    it(`stale report ${label} ancestry handling`, () => {
      const state = stateWith([landed(extra)]);
      const result = requestMainRepair({ ...state, base: 'reported-base', files: ['tests/red.test.js'],
        ...(contains ? { contains } : {}) });
      if (label === 'false') {
        assert.deepEqual(result.stale, ['prior-id']);
        assert.equal(result.created.length, 0);
        assert.equal(state.entries().length, 1);
      } else {
        assert.equal(result.created.length, 1);
        assert.equal(state.entries().length, 2);
      }
    });
  }

  it('stale report check member is unaffected by ancestry', () => {
    const state = stateWith([]);
    const result = requestMainRepair({ ...state, base: 'reported-base', files: [],
      checks: [{ key: 'check:part@started', part: 'part', started: 'started' }], contains: () => false });
    assert.equal(result.created.length, 1);
    assert.equal(state.entries()[0].file, 'check:part@started');
  });

  it('a red gate suite is a member of its own, deduplicated by its name while unfinished, and the prompt gives its verdict and whole output', () => {
    const state = stateWith([]);
    const suite = { name: 'msr-performance', exit: 1, verdict: ['mobile-constrained: long task 60 ms, bound 50 ms'], output_path: '/runner/deploy-prepare/2026-11-15T19-18/msr-performance.log', sha: 'abcdef1234567' };
    const first = requestMainRepair({ ...state, base: 'reported-base', files: [], suites: [suite] });
    assert.equal(first.created.length, 1);
    assert.deepEqual(state.entries()[0].suite, suite);
    assert.deepEqual(state.entries()[0].explanation, { message: suite.verdict[0], output: suite.output_path });
    assert.equal(state.entries()[0].file, 'suite:msr-performance');
    assert.equal(state.entries()[0].state, 'queued');

    const again = requestMainRepair({ ...state, base: 'reported-base', files: [], suites: [{ ...suite, exit: 2 }, { name: 'journeys', exit: 1, verdict: [], output_path: null, sha: 'abcdef1234567' }] });
    assert.deepEqual(again.open, [first.created[0]], 'the same suite joins the open member');
    assert.equal(again.created.length, 1, 'another suite is a member of its own');
    assert.deepEqual(state.entries().map((entry) => entry.file), ['suite:msr-performance', 'suite:journeys']);

    const prompt = mainMendPrompt({ repo: 'memoro', branch: 'mend/main', worktree: '/work', root: '/fixture/home', entries: state.entries() });
    assert.match(prompt, /the gate suite msr-performance was red \(exit 1\) at abcdef1/u);
    assert.match(prompt, /mobile-constrained: long task 60 ms, bound 50 ms/u);
    assert.match(prompt, /Whole output: \/runner\/deploy-prepare\/2026-11-15T19-18\/msr-performance\.log/u);
    assert.match(prompt, /the gate suite journeys was red[^\n]*\nIt stated no verdict\./u);
    assert.doesNotMatch(prompt, /mc gate --fresh suite:/u, 'a suite is not a test file to run by name');
  });

  it('landed commit is stored on every entry for the pull request', () => {
    const state = stateWith([
      { id: 'one', file: 'a.test.js', pr: 71, state: 'published' },
      { id: 'two', file: 'b.test.js', pr: 71, state: 'running' },
      { id: 'other', file: 'c.test.js', pr: 72, state: 'published' },
    ]);
    answerMainMend({ ...state, pr: 71, landed: true, commit: 'merge-sha' });
    assert.deepEqual(state.entries().map(entry => [entry.id, entry.state, entry.landed_commit]), [
      ['one', 'landed', 'merge-sha'], ['two', 'landed', 'merge-sha'], ['other', 'published', undefined],
    ]);
  });

  it('mend prompt carries the measured evidence, retained-record state and earlier finished repairs', () => {
    const recordPath = mainRedPath('/fixture/home', 'memoro-cli', 'reported-base');
    const file = 'tests/red.test.js';
    const frames = ['async TestContext.<anonymous> (file:///repo/tests/red.test.js:23:4)',
      'Test.run (node:internal/test_runner/test:1106:25)'];
    const tap = ['TAP version 13', '# Subtest: assertion', 'not ok 1 - assertion', '  ---', "  type: 'test'",
      "  location: '/repo/tests/red.test.js:3:1'", "  failureType: 'testCodeFailure'", '  error: |-',
      '    Assertion failed', '    detail line', '  stack: |-', ...frames.map(frame => `    ${frame}`),
      '  ...', '1..1', '# tests 1', '# pass 0', '# fail 1'].join('\n');
    const [parsed] = redTests(tap, [file], { cwd: '/repo' });
    const test = shapeMainRedTest(parsed);
    assert.deepEqual(test.stack, frames);
    assert.deepEqual(test.detail, ['Assertion failed', 'detail line', ...frames.map(frame => `  ${frame}`)]);
    const prompt = mainMendPrompt({ repo: 'memoro-cli', branch: 'mend/main', worktree: '/work', root: '/fixture/home',
      entries: [{ file, base: 'reported-base', tests: [test] }],
      history: [landed()], exists: (path) => path === recordPath });
    assert.match(prompt, /assertion/u);
    assert.match(prompt, /tests\/red\.test\.js:23:4/u);
    assert.match(prompt, /Assertion failed/u);
    assert.match(prompt, /detail line/u);
    assert.deepEqual(prompt.split('\n').filter(line => frames.includes(line.trim())),
      frames.map(frame => `      ${frame}`), 'stack frames in detail keep their formatting and are not printed twice');
    assert.match(prompt, new RegExp(recordPath.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'), 'u'));
    assert.match(prompt, /Earlier tests\/red\.test\.js: state landed; PR #1539; landed_commit repair-commit/u);
    assert.match(prompt, /Read where each assertion failed/u);

    const absent = mainMendPrompt({ repo: 'memoro-cli', branch: 'mend/main', worktree: '/work', root: '/fixture/home',
      entries: [{ file: 'tests/red.test.js', base: 'reported-base', tests: [{ file: 'tests/red.test.js', name: 'legacy', error: ['old error'] }] }],
      exists: () => false });
    assert.match(absent, /No retained main-red record/u);
    assert.match(absent, /legacy[\s\S]*old error/u);
  });

  it('shapes a red test to the bounded entry evidence', () => {
    const shaped = shapeMainRedTest({ file: 'tests/red.test.js', name: 'red', at: 'tests/red.test.js:1:2', error: Array.from({ length: 20 }, (_, i) => `e${i}`),
      detail: Array.from({ length: 60 }, (_, i) => `d${i}`), stack: Array.from({ length: 30 }, (_, i) => `frame${i}`) });
    assert.equal(shaped.error.length, 12);
    assert.equal(shaped.detail.length, 40);
    assert.equal(shaped.stack.length, 20);
    assert.equal(shapeMainRedTest({ file: 'f', name: 'legacy', error: ['old'] }).at, undefined);
  });

  it('mend prompt retains a Node TAP frame behind a long assertion diff', () => {
    const file = 'tests/long.test.js';
    const frame = 'async TestContext.<anonymous> (file:///repo/tests/long.test.js:99:5)';
    const tap = ['TAP version 13', '# Subtest: long assertion', 'not ok 1 - long assertion', '  ---', "  type: 'test'",
      "  location: '/repo/tests/long.test.js:3:1'", "  failureType: 'testCodeFailure'", '  error: |-',
      ...Array.from({ length: 60 }, (_, i) => `    diff ${i}`), '  stack: |-', `    ${frame}`, '  ...', '1..1', '# tests 1', '# pass 0', '# fail 1'].join('\n');
    const [parsed] = redTests(tap, [file], { cwd: '/repo' });
    const prompt = mainMendPrompt({ repo: 'memoro-cli', branch: 'mend/main', worktree: '/work', root: '/fixture/home',
      entries: [{ file, base: 'reported-base', tests: [shapeMainRedTest(parsed)] }], exists: () => false });
    assert.match(prompt, /tests\/long\.test\.js:99:5/u);
    assert.match(prompt, /async TestContext\.<anonymous> \(file:\/\/\/repo\/tests\/long\.test\.js:99:5\)/u);
  });
});

it('enriches only the delivered entry with first_red without opening a new mend', () => {
  const state = stateWith([landed()]);
  const { created, member_results } = requestMainRepair({ ...state, base: 'swept-tip', files: ['tests/red.test.js'], finder: 'the sweep of swept-t', withMembers: true });
  assert.equal(created.length, 1);
  assert.deepEqual(member_results, [{ file: 'tests/red.test.js', id: created[0], status: 'created' }]);
  const firstRed = { kind: 'at', commit: 'first-red', pr: 1234, range: null };
  assert.equal(attributeMainRepair({ ...state, id: created[0], firstRed }), true);
  assert.equal(attributeMainRepair({ ...state, id: 'gone', firstRed }), false);
  assert.deepEqual(state.entries().map(row => [row.id, row.first_red]), [['prior-id', undefined], [created[0], firstRed]]);
  assert.equal(state.entries()[1].finder, 'the sweep of swept-t');
  assert.deepEqual(state.entries()[1].explanation.first_red, firstRed);
});

describe('the explanation comes from the measuring round', () => {
  const drift = 'Operating budgets drifted from the baseline at source commit@f8aa569a11';
  const stdout = ['> memoro@0.0.0 sql:budgets:check', '> node budgets.js', '', '[DEBUG] measuring',
    drift, 'statements: 4 → 6', '[WARN] another message', '[INFO] nothing to do [object Object]'].join('\n');

  it('keeps the first non-log line and detail of a command tail; a failed output write is null', (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'mc-red-output-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const command = 'npm run sql:budgets:check';
    const failure = commandFailure({ stdout });
    const output_path = writeCommandOutput({ dir, name: 'budgets', command, exit: 1, stdout });
    assert.match(readFileSync(output_path, 'utf8'), /nothing to do \[object Object\]/u);
    const state = stateWith();
    const gate = { id: 'sql-budgets-check', packageScript: 'sql:budgets:check', command, exit_code: 1, failure, output_path };
    requestMainRepair({ ...state, base: 'measured', commands: [gate] });
    assert.deepEqual(state.entries()[0].explanation, {
      id: gate.id, exit_code: 1, message: drift, detail: [drift, 'statements: 4 → 6'], output: output_path,
    });
    const blocked = join(dir, 'not-a-directory');
    writeFileSync(blocked, 'file');
    const absent = writeCommandOutput({ dir: blocked, name: 'budgets', command, exit: 1, stdout });
    assert.equal(absent, null);
    requestMainRepair({ ...state, base: 'measured', commands: [{ ...gate, id: 'other', packageScript: 'other', output_path: absent }] });
    assert.equal(state.entries()[1].explanation.output, null);
    assert.equal(state.entries()[1].explanation.message, drift);
  });

  it('retains the first real TAP diagnostic, assertion location, values and number of further failures without changing the mend prompt', () => {
    const file = 'tests/architecture/shell-line.test.js';
    const tap = ['TAP version 13',
      '# Subtest: shell line',
      'not ok 1 - shell line', '  ---', "  type: 'test'",
      "  location: '/repo/" + file + ":3:1'", "  failureType: 'testCodeFailure'",
      '  error: |-', '    Expected values to be strictly equal:', '    13 !== 12',
      '  expected: 12', '  actual: 13', '  stack: |-',
      '    TestContext.<anonymous> (file:///repo/' + file + ':41:2)', '  ...',
      '# Subtest: another assertion', 'not ok 2 - another assertion', '  ---',
      "  location: '/repo/" + file + ":52:1'", "  error: 'second failure'", '  ...',
      '1..2', '# tests 2', '# fail 2'].join('\n');
    const state = stateWith();
    const parsed = redTests(tap, [file], { cwd: '/repo' });
    requestMainRepair({ ...state, base: 'measured', files: [file], tests: parsed.map(shapeMainRedTest), output: '/retained/tap.log' });
    const entry = state.entries()[0];
    assert.deepEqual(entry.explanation, {
      file, line: 41, name: 'shell line', message: 'Expected values to be strictly equal:',
      expected: '12', actual: '13', more: 1, output: '/retained/tap.log',
    });
    assert.deepEqual(entry.tap_diagnostic, tap.split('\n').slice(3, 15));
    const { explanation, ...raw } = entry;
    assert.deepEqual(explanationOf(raw), explanation, 'the original block can rebuild the explanation');
    assert.match(redDetailLines([{ member: file, head: 'measured', origin: 'full', explanation }])[0], /:41 — shell line — Expected values to be strictly equal: — expected 12, actual 13 \(\+1 more failing\)/u);
    const prompt = mainMendPrompt({ repo: 'memoro-cli', branch: 'mend/main', worktree: '/work', entries: [entry] });
    assert.doesNotMatch(prompt, /tap_diagnostic|no diagnostic recorded|more failing/u);
  });

  it('uses the round’s cut reason and does not invent a diagnostic for a historic red', () => {
    const state = stateWith();
    const file = 'tests/cut.test.js';
    const report = { stopped_at: 'suite', cut_files: [file], reason: 'output cut before the file summary' };
    repairFromRun({ name: state.repo, path: '/repo' }, report, { commit: 'measured', red: null }, {
      repair: request => requestMainRepair({ ...request, ...state }),
    });
    assert.deepEqual(state.entries()[0].explanation, { message: report.reason, cut: true, output: null });
    requestMainRepair({ ...state, base: 'historic', files: ['tests/legacy.test.js'] });
    assert.deepEqual(state.entries()[1].explanation, { message: 'no diagnostic recorded', output: null });
    const check = { key: 'check:writing@start', part: 'writing', why: 'write probe failed', verdict: '/retained/verdict.json' };
    requestMainRepair({ ...state, base: 'measured', checks: [check] });
    assert.deepEqual(state.entries()[2].explanation, { message: check.why, output: check.verdict });
  });

  it('replays the exact retained command report of a full run without another measurement', (t) => {
    const root = mkdtempSync(join(tmpdir(), 'mc-red-cut-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const repo = { name: 'memoro', path: '/repo' };
    const base = 'abcdef1234567';
    const command = 'sql:budgets:check';
    const member = `command:${command}`;
    const run = runOfReport(repo, { base: { commit: base }, candidate: { red: [] },
      extra_gates: [{ name: command, ok: false, exit_code: 1, failure: commandFailure({ stdout }), output_path: null }] }, { root });
    repairFromStop(repo, { state: 'red', run, mends: [] }, { root, repair: (request) => requestMainRepair({ ...request, root, repo: repo.name }) });
    const [entry] = readMainMends({ root, repo: repo.name });
    assert.equal(entry.file, member);
    assert.equal(entry.explanation.message, drift);
  });
});

const MOVE = '2027-01-05T13:00:00Z';
const RED = 'tests/lib/money.test.js';

/** A runner root with one open move, and the request the move makes for its red. */
function movingRoot(t) {
  const root = mkdtempSync(join(tmpdir(), 'mc-production-repair-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  openRepairRecord({ root, id: 'move-1', at: MOVE });
  const said = [];
  const ask = (run = 'run-1', extra = {}) => requestMainRepair({ root, repo: 'memoro', base: 'production-head', files: [RED],
    production: { record: 'move-1', run }, say: (line) => said.push(line), ...extra });
  const entries = () => readMainMends({ root, repo: 'memoro' });
  /** The runner started the entry's session and `mc publish` handed its pull request over. */
  const publish = (id, pr, owner = 'mc-run-1') => {
    let branch;
    updateMainMends({ root, repo: 'memoro' }, (all) => {
      const entry = all.find((one) => one.id === id);
      branch = mainMendBranch('memoro', [entry]);
      Object.assign(entry, { state: 'running', branch, owner, session_log: `/logs/${owner}.log` });
    });
    publishMainMend({ root, repo: 'memoro', branch, pr });
    return branch;
  };
  return { root, said, ask, entries, publish };
}

describe('a repair on production', () => {
  it('is asked once per member and run, apart from main, and refused once its move has ended', (t) => {
    const { root, said, ask, entries } = movingRoot(t);
    requestMainRepair({ root, repo: 'memoro', base: 'main-head', files: [RED] });
    const [first] = ask().created;
    assert.ok(first, 'main\'s own repair of the same file is not joined');
    assert.deepEqual(ask().open, [first], 'one request per member and run');
    assert.equal(ask('run-2').created.length, 1, 'red again in a later run is repaired again');
    assert.deepEqual(entries().map((entry) => [entry.production || 'main', entry.run || null]),
      [['main', null], ['move-1', 'run-1'], ['move-1', 'run-2']]);
    assert.deepEqual(said, Array(2).fill(`mc: ${RED} red on production (the move of 14:00) — repair queued`));
    endRepairRecord({ root, id: 'move-1' });
    assert.equal(ask('run-3').skipped, 'the move of 14:00 has ended');
    assert.equal(entries().length, 3);
    assert.match(requestMainRepair({ root, repo: 'memoro-cli', base: 'x', files: [RED], production: { record: 'move-1', run: 'run-1' } }).skipped, /no production/u);
  });

  it('never holds main\'s builds, and is told how it takes more reds and lands', (t) => {
    const { root, ask, entries } = movingRoot(t);
    ask('run-1', { files: [RED, 'tests/two.test.js'] });
    assert.deepEqual(mainRepairWaits({ repos: ['memoro'] }, { root }), []);
    const branch = mainMendBranch('memoro', entries());
    assert.match(branch, /^mend\/production-memoro-[0-9a-f]{12}$/u);
    const prompt = mainMendPrompt({ repo: 'memoro', entries: entries(), branch, worktree: '/w', root });
    for (const file of [RED, 'tests/two.test.js']) assert.ok(prompt.includes(`- ${file}\n`), file);
    assert.match(prompt, /mc repo mend production reds/u);
    assert.match(prompt, /mc repo mend production land/u);
  });

  /** An origin with a production, and a session's tree on it with its first red running. */
  function landing(t) {
    const fix = movingRoot(t);
    const origin = join(fix.root, 'origin.git'); const tree = join(fix.root, 'tree');
    const sh = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args],
      { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    const commit = (cwd, file) => { writeFileSync(join(cwd, file), file); sh(cwd, 'add', file); sh(cwd, 'commit', '-qm', file); return sh(cwd, 'rev-parse', 'HEAD'); };
    sh(fix.root, 'init', '-q', '--bare', '-b', 'production', origin);
    sh(fix.root, 'clone', '-q', origin, tree);
    const base = commit(tree, 'start'); sh(tree, 'push', '-q', 'origin', 'HEAD:production');
    fix.ask('whole', { base });
    updateMainMends({ root: fix.root, repo: 'memoro' }, (all) => { Object.assign(all[0], { state: 'running', worktree: tree, branch: 'b', owner: 's', session_log: '/l' }); });
    const outcome = async (...args) => {
      const said = { out: '', err: '' };
      const code = await runRepo(['mend', 'production', ...args], { env: { MC_ROLE: 'production-repair', MC_WORKAREA: tree }, mend: { root: fix.root },
        stdout: { write: (text) => { said.out += text; } }, stderr: { write: (text) => { said.err += text; } } });
      return { code, ...said };
    };
    return { ...fix, origin, tree, sh, commit, base, outcome, production: () => sh(origin, 'rev-parse', 'production'),
      states: () => fix.entries().map((entry) => [entry.file, entry.state]) };
  }

  it('takes the reds found while it runs, and lands each repair straight onto production', async (t) => {
    const f = landing(t);
    f.ask('whole', { base: f.base, files: ['tests/two.test.js'] });
    const more = await f.outcome('reds');
    assert.equal(more.code, 0, more.err);
    assert.match(more.out, /1 more red — yours now: tests\/two\.test\.js/u);
    assert.match((await f.outcome('land')).err, /nothing to land/u);
    const head = f.commit(f.tree, 'repair');
    assert.equal((await f.outcome('land', 'tests/unknown.test.js')).code, 1);
    assert.equal(f.production(), f.base);
    assert.equal((await f.outcome('land', RED)).code, 0);
    assert.equal(f.production(), head);
    assert.deepEqual(f.states(), [[RED, 'landed'], ['tests/two.test.js', 'running']]);
    // The same head holds the second red too: landed, and no repair of its own.
    assert.equal((await f.outcome('land')).code, 0);
    const [record] = readProductionRepairs({ root: f.root }).records;
    assert.deepEqual([record.head, record.repairs.map((one) => [one.commit, one.files])], [head, [[head, [RED]]]]);
    f.ask('whole', { base: f.base, files: ['tests/three.test.js'] });
    assert.match((await f.outcome('reds')).out, /tests\/three\.test\.js/u, 'also when all it had is landed');
  });

  it('lands nothing uncommitted, nothing that is not ahead of production, and nothing once the move has ended', async (t) => {
    const f = landing(t);
    writeFileSync(join(f.tree, 'start'), 'changed');
    assert.match((await f.outcome('land')).err, /uncommitted/u);
    writeFileSync(join(f.tree, 'start'), 'start');
    const other = join(f.root, 'other');
    f.sh(f.root, 'clone', '-q', f.origin, other);
    const theirs = f.commit(other, 'theirs'); f.sh(other, 'push', '-q', 'origin', 'HEAD:production');
    f.commit(f.tree, 'mine');
    assert.match((await f.outcome('land')).err, /does not hold production's/u);
    f.sh(f.tree, 'merge', '-q', '--no-edit', 'origin/production');
    endRepairRecord({ root: f.root, id: 'move-1' });
    assert.match((await f.outcome('land')).err, /has ended/u);
    assert.equal(f.production(), theirs);
    assert.deepEqual(f.states(), [[RED, 'running']]);
  });

  it('still unfinished when its move ends, is stopped', (t) => {
    const { root, ask, entries } = movingRoot(t);
    ask();
    updateMainMends({ root, repo: 'memoro' }, (all) => { Object.assign(all[0], { state: 'running', owner: 'mc-run-1' }); });
    endRepairRecord({ root, id: 'move-1' });
    const killed = []; const said = [];
    settleProductionRepairs({ root, repoPath: '/repo', read: readTextOrNull, write: writeJsonAtomic, lock: realLock, now: () => new Date(MOVE),
      say: (line) => said.push(line), git: () => ({ ok: false, stdout: '', stderr: '' }), gh: () => assert.fail('GitHub is not asked'),
      sessions: () => [{ name: 'mc-run-1', session_pid: 4242 }, { name: 'another', session_pid: 7 }],
      kill: (pid, signal) => killed.push([pid, signal]) });
    assert.equal(entries()[0].state, 'dropped');
    assert.deepEqual(killed, [[4242, 'SIGTERM']]);
    assert.deepEqual(said, [`mc: ${RED} was still red when the move ended — the next move finds it`]);
  });
});

describe('the way back from production', () => {
  /** An origin with main and a production one repair ahead, the move's record landed and ended, and a GitHub. */
  function returned(t) {
    const fix = movingRoot(t);
    const origin = join(fix.root, 'origin.git');
    const repo = join(fix.root, 'repo');
    const sh = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args],
      { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    const commit = (file) => { writeFileSync(join(repo, file), `${file}\n`); sh(repo, 'add', file); sh(repo, 'commit', '-qm', file); };
    sh(fix.root, 'init', '-q', '--bare', '-b', 'main', origin);
    sh(fix.root, 'clone', '-q', origin, repo);
    commit('start'); sh(repo, 'push', '-q', 'origin', 'main', 'main:production');
    sh(repo, 'checkout', '-qb', 'production'); commit('repair'); sh(repo, 'push', '-q', 'origin', 'production');
    const head = sh(repo, 'rev-parse', 'HEAD');
    sh(repo, 'checkout', '-q', 'main'); commit('newer'); sh(repo, 'push', '-q', 'origin', 'main');

    fix.ask();
    updateMainMends({ root: fix.root, repo: 'memoro' }, (entries) => landOnProduction({ root: fix.root, read: readTextOrNull, write: writeJsonAtomic }, entries, head));

    const github = { away: false, prs: [], calls: 0 };
    const gh = (_cwd, args) => {
      github.calls += 1;
      if (github.away) return { ok: false, stdout: '', stderr: 'GitHub is away' };
      const flag = (name) => args[args.indexOf(name) + 1];
      if (args[1] === 'create') {
        github.prs.push({ number: 17310 + github.prs.length, head: flag('--head'), base: flag('--base'), state: 'OPEN' });
        return { ok: true, stdout: `https://github.invalid/pull/${github.prs.at(-1).number}\n`, stderr: '' };
      }
      const value = args[1] === 'list'
        ? github.prs.filter((pr) => pr.head === flag('--head') && pr.state === 'OPEN')
        : github.prs.find((pr) => String(pr.number) === args[2]);
      return { ok: true, stdout: JSON.stringify(value), stderr: '' };
    };
    const said = [];
    // A new set of dependencies every pass, as after a restart: only what is written survives.
    const settle = () => settleProductionRepairs({ root: fix.root, repoPath: repo, gh, read: readTextOrNull, write: writeJsonAtomic, lock: realLock,
      say: (line) => said.push(line), now: () => new Date(MOVE), sessions: () => [], kill: () => {},
      git: (cwd, args) => {
        try { return { ok: true, stdout: sh(cwd, ...args), stderr: '' }; } catch (error) { return { ok: false, stdout: '', stderr: String(error.stderr) }; }
      },
      queueMerge: (job) => queueMerge({ ...job, start: () => {} }),
      pendingMerges: () => parseQueue(readTextOrNull(mergesPath(fix.root))) });
    const backs = () => readProductionRepairs({ root: fix.root }).backs;
    const queue = () => parseQueue(readTextOrNull(mergesPath(fix.root)));
    const mergeToMain = (how) => {
      sh(repo, 'fetch', '-q', 'origin'); sh(repo, 'merge', '-q', '--ff-only', 'origin/main');
      if (how === 'squash') { sh(repo, 'merge', '-q', '--squash', head); sh(repo, 'commit', '-qm', 'squashed'); }
      else sh(repo, 'merge', '-q', '--no-ff', '-m', 'the repairs', head);
      sh(repo, 'push', '-q', 'origin', 'main');
      github.prs.at(-1).state = 'MERGED';
      writeJsonAtomic(mergesPath(fix.root), []);
    };
    return { ...fix, head, sh, repo, origin, github, said, settle, backs, queue, mergeToMain };
  }

  it('is not opened without repairs, nor before the move has ended', (t) => {
    const { root, settle, backs, github } = returned(t);
    settle();
    assert.deepEqual([backs(), github.calls], [[], 0], 'the move is still running');
    updateMainMends({ root, repo: 'memoro' }, (all) => { all.length = 0; });
    writeJsonAtomic(join(root, 'runner', 'production-repairs.json'), { version: 1, records: [], backs: [] });
    openRepairRecord({ root, id: 'empty' });
    endRepairRecord({ root, id: 'empty' });
    settle();
    assert.deepEqual([backs(), github.calls], [[], 0]);
  });

  it('is opened once per head, through a restart and GitHub away, and a squashed landing is not the way back', (t) => {
    const { root, head, sh, origin, github, said, settle, backs, queue, mergeToMain } = returned(t);
    endRepairRecord({ root, id: 'move-1' });
    github.away = true;
    settle();
    assert.deepEqual(backs().map((back) => [back.head, back.pr, back.state]), [[head, null, 'open']]);
    github.away = false;
    settle();
    settle();
    const branch = `mend/back-${head.slice(0, 12)}`;
    assert.equal(sh(origin, 'rev-parse', branch), head, 'the branch is cut at production\'s head');
    assert.deepEqual(github.prs.map((pr) => [pr.number, pr.base, pr.head]), [[17310, 'main', branch]]);
    assert.deepEqual(queue().map((job) => [job.pr, job.branch]), [[17310, branch]]);
    assert.ok(said.includes('mc: the repairs go back to main through memoro#17310 (a merge commit)'));
    mergeToMain('squash');
    settle();
    settle();
    assert.equal(backs()[0].state, 'open', 'production\'s head is not in main');
    assert.equal(github.prs.length, 2);
    mergeToMain('merge');
    settle();
    assert.equal(backs()[0].state, 'landed');
    const calls = github.calls;
    settle();
    assert.deepEqual([github.calls, backs().length], [calls, 1]);
  });

  it('is mended without rewriting production, three tries, then held at the desk until its head is in main', (t) => {
    const { root, head, settle, entries, queue, publish, mergeToMain } = returned(t);
    endRepairRecord({ root, id: 'move-1' });
    settle();
    const red = () => writeJsonAtomic(mergesPath(root), queue().map((job) => ({ ...job, state: 'red', reason: 'merge conflict' })));
    red();
    settle();
    const mend = () => entries().find((entry) => entry.back === head);
    assert.equal(mend().state, 'queued');
    const prompt = mainMendPrompt({ repo: 'memoro', entries: [mend()], branch: mend().branch, worktree: '/w', root });
    assert.match(prompt, /merge origin\/main/iu);
    assert.match(prompt, /never rebase/iu);
    for (const failures of [1, 2, 3]) {
      publish(mend().id, 17310);
      answerMainMend({ root, repo: 'memoro', pr: 17310, landed: false, reason: 'still a conflict' });
      assert.deepEqual([mend().failures, mend().state], [failures, failures < 3 ? 'queued' : 'Martin']);
    }
    settle();
    assert.equal(entries().filter((entry) => entry.back === head).length, 1, 'no fourth try');
    assert.equal(wayBackHeld('memoro', mend()), 'the repairs of the move of 2027-01-05 14:00 are not back on main after 3 tries — memoro#17310');
    const drop = answerHeldMend({ root, repo: 'memoro', id: mend().id, verb: 'drop', reason: 'enough', role: 'manager' });
    assert.equal(drop.ok, false);
    assert.equal(mend().state, 'Martin');
    mergeToMain('merge');
    settle();
    assert.equal(mend().state, 'landed');
  });
});

describe('a record read for its unfinished entries only', () => {
  const entries = [
    landed({ explanation: { actual: '    {\n    },\n"' }, tests: [{ error: ['a', {}] }] }),
    { ...landed(), id: 'held', state: 'Martin', reason: 'å — ✖', checks: [] },
    { ...landed(), id: 'gone', state: 'dropped' },
    { ...landed(), id: 'open', state: 'queued', tests: [{ nested: { deep: {} } }] },
  ];
  const at = (t, text) => {
    const root = mkdtempSync(join(tmpdir(), 'mc-mend-read-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    mkdirSync(join(root, 'runner', 'main-mend'), { recursive: true });
    const path = join(root, 'runner', 'main-mend', 'memoro-cli.json');
    writeFileSync(path, text);
    return { root, repo: 'memoro-cli', path };
  };
  const written = (value) => `${JSON.stringify(value, null, 2)}\n`;

  it('gives the same entries entry by entry as a whole read, and leaves the file as it was', (t) => {
    for (const text of [written({ version: 1, entries }), JSON.stringify({ version: 1, entries }), written({ version: 1, entries: [] })]) {
      const state = at(t, text);
      const whole = readMainMends(state).filter((entry) => !['landed', 'dropped'].includes(entry.state));
      assert.deepEqual(readMainMends({ ...state, unfinished: true }), whole);
      assert.deepEqual(mainMendReading(state), { entries: whole, error: null });
      assert.equal(readFileSync(state.path, 'utf8'), text);
    }
    assert.deepEqual(readMainMends({ root: '/nonexistent', repo: 'memoro-cli', unfinished: true }), []);
  });

  it('says a file cut short or of another version is unreadable, never empty', (t) => {
    const text = written({ version: 1, entries });
    for (const broken of [text.slice(0, text.length - 40), text.slice(0, 60), '', written({ version: 2, entries })]) {
      const reading = mainMendReading(at(t, broken));
      assert.deepEqual(reading.entries, []);
      assert.ok(reading.error, JSON.stringify(broken.slice(0, 40)));
    }
  });
});
