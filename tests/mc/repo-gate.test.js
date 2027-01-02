/**
 * The gate round as a machine — what it must do, and what it must not be able
 * to do.
 *
 * The verdict half: ONE tree, the candidate with the current base merged into
 * it, and what went red in it named at every level. There is no baseline and
 * no comparison — ruled by Martin on 2026-08-31. The one exception is ruling
 * 44 § 4, revised 2026-11-04: exact-base standing-red evidence for unchanged
 * test files can exempt the same failures without replaying main; a red file the
 * change touches is red as before, which tests below pin. A run that never finished is still treated as
 * no evidence rather than as a clean sweep: it is the quiet failure worth
 * guarding, and with one side it is the whole verdict.
 *
 * The safety half: the lease is taken as the *area* that asked and given back
 * in every exit including a crash, and there is no path through this module
 * that merges anything — not behind a flag, not behind an option. That is
 * asserted against the calls it makes and against its own source, because the
 * one review this step cannot survive is "it looked like it only checked".
 */
import assert from 'node:assert/strict';
import { spawn as spawnChild, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, utimesSync, writeFileSync, watch } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';

import { addArea, fixture as repoFixture } from './_helpers/repo-fixture.js';
import { gateLines } from '../../src/mc/commands/repo.js';
import { runOfReport } from '../../src/mc/nightly-loop.js';
import { runMcCli } from './_helpers/mc-cli.js';
import { VERB_MODULES } from '../../src/mc-verbs.js';
import { directGitDir, executedTimeoutOf, executionIdentity, gateRoot, nodeTestArgv, nodeTestFlags, resolveTestPlan, runGate, selectFiles, selectionState, realSuite, realTests, suiteEnv, suiteProgressLine, suiteTimeoutMs, TEST_TIMEOUT_MS, ROUND_STALL_MS, testBatches, testLanes, verdictFor, verdictHeadline, verdictPhrase } from '../../src/mc/repo-gate.js';
import { runSessionGate } from '../../src/mc/session-gate-run.js';
import { measurementCheckoutPath } from '../../src/mc/measurement-checkout.js';
import { measureDocs } from '../../src/mc/docs-measure.js';
import { freshenBranchForLanding } from '../../src/mc/repo-freshen.js';
import { settleRed } from '../../src/mc/gate-settle.js';
import { gateLines as sessionGateLines, summarizeGate } from '../../src/mc/gate-local.js';
import { spawnedBatch } from './_helpers/spawned-batch.js';

/**
 * One real `runSessionGate` over `files` in `cwd`: its receipt, and the run's result
 * (which names the red tests; the receipt keeps only the members and the identity).
 * The candidate is a fixed identity (no git is asked), and the work root is temporary.
 */
async function receiptThrough(cwd, files, flags, run) {
  const candidate = { repository: '/repo/.git', tree: 'c'.repeat(40), fingerprint: 'bytes' };
  const work = join(cwd, 'work');
  let saved = null;
  const result = await runSessionGate({ cwd, files, flags, gate: { root: work, repo: 'repo' }, measurement: { repo: 'repo', run, base: 'b'.repeat(40), candidate } }, {
    snapshot: () => candidate, write: () => {}, record: () => {}, env: { PATH: process.env.PATH, MC_WORK_ROOT: work, MC_HOME: work },
    persist: ({ receipt }) => { saved = receipt; return join(work, `${run}.json`); },
  });
  return { receipt: saved, result };
}
import { fileOutcomes, outputCut, progressTracker, readTooSlow } from '../../src/mc/test-times.js';
import { gateReceipt, persistGateReceipt, recordReceiptGreen } from '../../src/mc/session-gate-evidence.js';
import { declarationFor } from '../../src/mc/repo-gate-table.js';
import { claimLease, readLease } from '../../src/mc/repo-lease.js';
import { redNames, redTests, tapTotals } from '../../src/mc/tap-red.js';
import { readMainRed, recordMainRed } from '../../src/mc/selector-miss.js';
import { recordRound } from '../../src/mc/repo-round-log.js';
import { gateLockPath, runningRound, takeGateLock } from '../../src/mc/gate-lock.js';
import { GATE_MEASUREMENT_VERSION, findGreen, findGreenForHead, greensPath, gateConfiguration, recordGreen, selectionHash } from '../../src/mc/gate-greens.js';

/**
 * `mc <verb> …` as the binary runs it, in this process: the module
 * `VERB_MODULES` dispatches the word to, its `run` with the arguments after
 * it, and what it wrote. A process per call cost a node start each; the
 * grammar is the verb's own, and the dispatch is the table's.
 */
async function verb([name, ...argv]) {
  const module = await import(new URL(VERB_MODULES[name].replace('./', '../../src/'), import.meta.url));
  const out = [];
  const err = [];
  const status = await module.run(argv, { stdout: { write: (text) => { out.push(text); } }, stderr: { write: (text) => { err.push(text); } } });
  return { status, stdout: out.join(''), stderr: err.join('') };
}

const AREA = { name: 'klient-guard', kind: 'work-area' };
const OTHER = { name: 'pm', kind: 'work-area' };

/** TAP for a run with these suites red, and a summary at the end. */
function tapWith(red, { finished = true, tests = 100 } = {}) {
  const lines = ['TAP version 13'];
  let index = 0;
  for (const name of red) {
    const [suite, test] = name.split(' › ');
    index += 1;
    lines.push(`# Subtest: ${suite}`);
    if (test) {
      lines.push(`    # Subtest: ${test}`, `    not ok 1 - ${test}`);
    }
    lines.push(`not ok ${index} - ${suite}`);
  }
  lines.push(`1..${index}`);
  if (finished) lines.push(`# tests ${tests}`, `# pass ${tests - red.length}`, `# fail ${red.length}`);
  return lines.join('\n');
}

/**
 * A repository, a lease store, and a git/gh/suite the test decides the answers
 * for. Every call is recorded, so "what did the round actually run?" is a
 * question about a list rather than about a mock's expectations.
 */
function fixture({
  candidateRed = [],
  candidateFinished = true,
  conflict = false,
  pr = { number: 400, headRefName: 'feature', baseRefName: 'main', headRefOid: 'abc1234', state: 'OPEN', title: 'a change' },
  prStatus = 0,
  changed = [],
  ownRed = [],
  ownFinished = true,
  // What `git ls-remote origin refs/heads/<head>` answers: the branch as
  // pushed, which for some seconds after a push is ahead of what GitHub's
  // API says the pull request's head is.
  pushed = '',
} = {}) {
  const root = mkdtempSync(join(tmpdir(), 'mc-repo-gate-'));
  const repoPath = join(root, 'repo');
  const mcHome = join(root, 'home');
  // The work root, because that is where the candidate is built: under
  // `<work root>/gate/`, so the one dependency tree mc keeps at
  // `<work root>/node_modules` is above it and node's parent walk finds it.
  const workRoot = join(root, 'work');
  mkdirSync(repoPath, { recursive: true });
  mkdirSync(mcHome, { recursive: true, mode: 0o700 });
  mkdirSync(workRoot, { recursive: true });
  // The gate runs whatever the repository calls its full suite.
  writeJson(join(repoPath, 'package.json'), { name: 'repo', scripts: { test: 'node --test tests/' } });

  const calls = [];
  const candidateDir = measurementCheckoutPath(repoPath, workRoot);
  let detached = false;
  let merging = false;
  const localSha = pushed || pr.headRefOid;
  const git = (args, opts = {}) => {
    calls.push({ tool: 'git', args, cwd: opts.cwd });
    if (args[0] === 'checkout') { detached = args.includes('--detach'); return { status: 0, stdout: '', stderr: '' }; }
    if (args[0] === 'rev-parse' && args.includes('--verify')) return { status: merging && args.at(-1) === 'MERGE_HEAD' ? 0 : 1, stdout: '', stderr: '' };
    if (args[0] === 'rev-parse' && (args[1]?.startsWith('refs/heads/') || (args[1] === 'HEAD' && !detached))) return { status: 0, stdout: localSha, stderr: '' };
    if (args[0] === 'worktree' && args[1] === 'add') {
      const dir = args[args.length - 2];
      mkdirSync(dir, { recursive: true });
      // A worktree carries its `.git` file and the repository's manifest, as a real one would.
      writeFileSync(join(dir, '.git'), 'gitdir: fake\n');
      writeFileSync(join(dir, 'package.json'), readFileSync(join(repoPath, 'package.json')));
      return { status: 0, stdout: '', stderr: '' };
    }
    if (args[0] === 'worktree' && args[1] === 'remove') {
      rmSync(args[args.length - 1], { recursive: true, force: true });
      return { status: 0, stdout: '', stderr: '' };
    }
    if (args[0] === 'merge') {
      if (args[1] === '--abort') { merging = false; return { status: 0, stdout: '', stderr: '' }; }
      merging = conflict;
      return conflict
        ? { status: 1, stdout: 'CONFLICT (content): Merge conflict in src/x.js', stderr: '' }
        : { status: 0, stdout: '', stderr: '' };
    }
    if (args[0] === 'diff') {
      return { status: 0, stdout: changed.map((file) => `${file}\n`).join(''), stderr: '' };
    }
    if (args[0] === 'rev-parse') {
      // `origin/main` is asked in the repository itself; HEAD is asked in the
      // one worktree the round builds.
      return { status: 0, stdout: `${opts.cwd === repoPath ? 'base1111' : 'cand2222'}\n`, stderr: '' };
    }
    if (args[0] === 'symbolic-ref') return { status: 0, stdout: 'origin/main\n', stderr: '' };
    if (args[0] === 'ls-remote') return { status: 0, stdout: pushed ? `${pushed}\t${args[2]}\n` : '', stderr: '' };
    return { status: 0, stdout: '', stderr: '' };
  };

  const gh = (args, opts = {}) => {
    calls.push({ tool: 'gh', args, cwd: opts.cwd });
    if (prStatus !== 0) return { status: prStatus, stdout: '', stderr: 'gh: could not resolve to a PullRequest' };
    return { status: 0, stdout: JSON.stringify(pr), stderr: '' };
  };

  const suite = ({ cwd }) => {
    calls.push({ tool: 'suite', cwd });
    return Promise.resolve({ code: 1, tap: tapWith(candidateRed, { finished: candidateFinished }) });
  };

  const tests = ({ cwd, files, flags = [] }) => {
    calls.push({ tool: 'tests', cwd, files, flags });
    return Promise.resolve({ code: ownRed.length ? 1 : 0, tap: tapWith(ownRed, { finished: ownFinished, tests: files.length * 3 }) });
  };

  return {
    root,
    repoPath,
    mcHome,
    workRoot,
    candidateDir,
    calls,
    git,
    gh,
    suite,
    tests,
    progress: [],
    lease: () => readLease(repoPath, { root: mcHome }),
    ran: (tool) => calls.filter((call) => call.tool === tool),
    run: (extra = {}) => runGate({
      repoPath,
      candidateCwds: () => [],
      pr: 400,
      holder: AREA,
      root: mcHome,
      env: { ...process.env, MC_WORK_ROOT: workRoot },
      git,
      gh,
      suite,
      tests,
      ...extra,
    }),
    cleanup() { try { rmSync(root, { recursive: true, force: true }); } catch { /* gone */ } },
  };
}

function writeJson(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

describe('the round decides on the one tree it measured', () => {
  it('a candidate with nothing red is green', async () => {
    const fx = fixture({ candidateRed: [] });
    try {
      const report = await fx.run();
      assert.equal(report.ok, true, report.reason || '');
      assert.equal(report.stopped_at, null);
      assert.equal(report.verdict, 'green');
      assert.equal(report.merged, false, 'the gate must never report a merge');
      assert.equal(report.candidate.commit, 'cand2222');
    } finally { fx.cleanup(); }
  });

  it('any red on the candidate is red, and the names are in the reason', async () => {
    const fx = fixture({ candidateRed: ['old world › two', 'old world'] });
    try {
      const report = await fx.run();
      assert.equal(report.ok, false);
      assert.equal(report.stopped_at, 'red');
      assert.equal(report.verdict, 'red');
      assert.deepEqual(report.candidate.red, ['old world › two', 'old world']);
      assert.match(report.reason, /2 tests red: old world › two, old world/u);
    } finally { fx.cleanup(); }
  });

  /**
   * The consequence of the 2026-08-31 ruling, pinned rather than left to be
   * discovered: a test that is red on main and inside this change's reach
   * makes the round red. The differential form passed exactly this case, at
   * the price of a second worktree and a second suite run to find out. The
   * repair is a selector that reaches fewer unrelated tests, not a second
   * measurement here.
   */
  it('a test that was already red on main is red here — it is not subtracted', async () => {
    const fx = fixture({ candidateRed: ['old world › one', 'old world'] });
    try {
      const report = await fx.run();
      assert.equal(report.ok, false);
      assert.equal(report.stopped_at, 'red');
      assert.deepEqual(report.candidate.red, ['old world › one', 'old world']);
      assert.equal(fx.ran('suite').length, 1, 'and nothing was run to ask whether main carried it');
    } finally { fx.cleanup(); }
  });

  it('every level of the run is read, not only the top', async () => {
    // A red test reddens its suite too, and a report that named only the top
    // level would say "old world" and leave the reader to find the test.
    const fx = fixture({ candidateRed: ['old world › writes the manifest', 'old world'] });
    try {
      const report = await fx.run();
      assert.ok(report.candidate.red.includes('old world › writes the manifest'));
    } finally { fx.cleanup(); }
  });
});

describe('the round measures a state worth measuring', () => {
  it('merges the current base into the candidate before running it', async () => {
    const fx = fixture();
    try {
      await fx.run();
      const merge = fx.ran('git').find((call) => call.args[0] === 'merge');
      assert.ok(merge, 'the base was never merged into the candidate');
      assert.deepEqual(merge.args, ['merge', '--no-edit', 'origin/main']);
      assert.match(merge.cwd, /candidate$/u, 'the merge must happen in the throwaway candidate, not in the repository');

      // And it happened before the suite ran, or the round measured the wrong tree.
      const order = fx.calls.map((call) => `${call.tool}:${call.args?.[0] ?? call.cwd.split('/').pop()}`);
      assert.ok(order.indexOf('git:merge') < order.findIndex((step) => step.startsWith('suite:')));
    } finally { fx.cleanup(); }
  });

  it('fetches before it builds the candidate — no remembered main merged in', async () => {
    const fx = fixture();
    try {
      await fx.run();
      const git = fx.ran('git').map((call) => call.args.join(' '));
      const fetched = git.findIndex((line) => line.startsWith('fetch origin'));
      const built = git.findIndex((line) => line.startsWith('checkout --detach'));
      assert.ok(fetched !== -1, 'it never fetched');
      assert.ok(fetched < built, 'the candidate was built from a remembered ref');
    } finally { fx.cleanup(); }
  });

  /**
   * The 2× this step removed. One worktree, one prepare, one suite run — on
   * memoro the second side was a second `npm ci` for a 492 MB tree and a
   * second 233.6 s of tests for every pull request.
   */
  it('all round kinds keep one standing checkout, detach per use and never move a session branch', async () => {
    const fx = fixture();
    try {
      const env = { ...process.env, MC_WORK_ROOT: fx.workRoot, MC_HOME: fx.mcHome };
      assert.equal((await fx.run()).ok, true);
      assert.equal((await fx.run({ pr: null, full: true })).ok, true);
      assert.equal((await fx.run({ prs: [400, 401] })).ok, true);
      const docs = await measureDocs({ repoPath: fx.repoPath, pr: 400, headRef: 'feature', headSha: 'abc1234', base: 'main', env,
        deps: { git: fx.git, candidateCwds: () => [], declaration: () => ({ ok: true, declaration: { select: 'select' } }),
          select: async ({ cwd }) => { fx.calls.push({ tool: 'docs', cwd }); return { ok: true, files: [] }; } } });
      assert.equal(docs.ok, true, docs.reason);
      const freshen = await freshenBranchForLanding({ repoPath: fx.repoPath, branch: 'feature', base: 'main', env, git: fx.git, candidateCwds: () => [] });
      assert.equal(freshen.ok, true, freshen.reason);
      const git = fx.ran('git');
      assert.deepEqual(git.filter(({ args }) => args[0] === 'worktree' && args[1] === 'add'), [
        { tool: 'git', args: ['worktree', 'add', '--detach', fx.candidateDir, 'abc1234'], cwd: fx.repoPath },
      ], 'first use only');
      assert.deepEqual(git.filter(({ args }) => args[0] === 'checkout').map(({ args, cwd }) => [args, cwd]),
        ['abc1234', 'origin/main', 'origin/main', 'abc1234', 'base1111'].map(sha => [['checkout', '--detach', sha], fx.candidateDir]));
      assert.deepEqual(fx.ran('suite').map(({ cwd }) => cwd), [fx.candidateDir, fx.candidateDir, fx.candidateDir]);
      assert.deepEqual(fx.ran('docs').map(({ cwd }) => cwd), [fx.candidateDir]);
      assert.deepEqual(git.filter(({ args }) => args[0] === 'push').map(({ cwd }) => cwd), [fx.candidateDir]);
      assert.deepEqual(git.filter(({ args }) => args[0] === 'worktree' && args[1] === 'remove'), []);
      assert.deepEqual(git.filter(({ args }) => ['update-ref', 'branch'].includes(args[0])), []);
      assert.equal(existsSync(fx.candidateDir), true);
    } finally { fx.cleanup(); }
  });

  // Martin, 2026-11-13: the scheduled full run neither shares nor waits for the
  // merge lane's lock, and never stands in the merger's measurement checkout.
  it('the scheduled full run takes no round lock, runs beside a merge round in its own checkout, at its declared lanes', async () => {
    const fx = fixture();
    try {
      const lock = gateLockPath(fx.mcHome, 'repo');
      mkdirSync(dirname(lock), { recursive: true });
      writeFileSync(lock, JSON.stringify({ pid: process.ppid, repo: 'repo', pr: 7, since: '2026-11-13T10:00:00.000Z' }));
      const lines = [];
      const report = await fx.run({ pr: null, full: true, isolated: true, holdLease: false, lanes: 2, onProgress: (line) => lines.push(line) });
      assert.equal(report.ok, true, report.reason);
      assert.equal(report.lanes, 2);
      assert.deepEqual(fx.ran('suite').map((call) => call.cwd), [measurementCheckoutPath(fx.repoPath, fx.workRoot, 'full')]);
      assert.ok(lines.some((line) => line.startsWith('using the full run\'s own measurement checkout')), lines.join('\n'));
      assert.equal(JSON.parse(readFileSync(lock, 'utf8')).pr, 7, 'the merge round\'s lock was touched');
      assert.equal(fx.lease().held, false, 'a lease was taken');
      // A person's --full is still a round in the lane.
      assert.equal((await fx.run({ pr: null, full: true })).stopped_at, 'busy');
    } finally { fx.cleanup(); }
  });

  // B5, 2026-11-16: a suite's orphaned child (parent 1, cwd in the full run's own
  // worktree) held the worktree and stopped every later full run at 'worktree'.
  const orphans = (fx, { groupOfChild }) => {
    const dir = measurementCheckoutPath(fx.repoPath, fx.workRoot, 'full');
    const standing = [];
    const killed = [];
    return {
      killed,
      standing,
      options: {
        pr: null, full: true, isolated: true, holdLease: false, lanes: 2,
        candidateCwds: () => standing.map((one) => ({ ...one })),
        processGroupOf: async (pid) => (pid === 777 ? groupOfChild : null),
        killProcess: (pid) => { killed.push(pid); standing.splice(0, standing.length, ...standing.filter((one) => one.pid !== pid)); return true; },
        suite: ({ cwd, times }) => {
          // The round's own spawn (group leader 555) leaves a child standing in its worktree.
          times.spawned(555);
          standing.push({ pid: 777, cwd: join(dir, 'src') });
          return fx.suite({ cwd });
        },
      },
    };
  };

  it('a full run ends what its own spawn left standing in its own worktree, so the next run measures', async () => {
    const fx = fixture();
    try {
      const own = orphans(fx, { groupOfChild: 555 });
      const first = await fx.run(own.options);
      assert.equal(first.ok, true, first.reason);
      assert.deepEqual(own.killed, [777], 'the orphan of the round\'s own spawn was ended');
      assert.deepEqual(own.standing, []);
      const second = await fx.run({ ...own.options, suite: fx.suite });
      assert.notEqual(second.stopped_at, 'worktree', 'the next full run was held by a process the last one left');
      assert.equal(second.ok, true, second.reason);
    } finally { fx.cleanup(); }
  });

  it('a process of a live session in the full run\'s worktree is never ended, and the next run stops at worktree naming it', async () => {
    const fx = fixture();
    try {
      const own = orphans(fx, { groupOfChild: 9999 });
      await fx.run(own.options);
      assert.deepEqual(own.killed, [], 'a process of another group was ended');
      assert.equal(own.standing.length, 1);
      const second = await fx.run({ ...own.options, suite: fx.suite });
      assert.equal(second.stopped_at, 'worktree');
      assert.match(second.reason, /is in use by pid 777/u);
    } finally { fx.cleanup(); }
  });

  // The same B5, replayed with real processes: a command started by the round's own
  // spawn starts a `node -e` in the worktree and exits, so the child's parent is gone
  // and it is reparented (to 1, or the session's subreaper). Nothing here is faked:
  // the lookup is lsof and `ps -o pgid`, and the end is SIGKILL.
  const alive = (pid) => {
    const stat = spawnSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' }).stdout.trim();
    return stat !== '' && !stat.startsWith('Z');
  };
  const parentOf = (pid) => Number(spawnSync('ps', ['-o', 'ppid=', '-p', String(pid)], { encoding: 'utf8' }).stdout.trim()) || null;
  const gone = async (pid) => {
    for (let i = 0; i < 50 && alive(pid); i++) await new Promise((resolve) => setTimeout(resolve, 20));
    return !alive(pid);
  };
  const leaver = (fx) => {
    const script = join(fx.root, 'leave.mjs');
    const pids = join(fx.root, 'left.txt');
    writeFileSync(script, [
      "import { spawn } from 'node:child_process';",
      "import { writeFileSync } from 'node:fs';",
      "const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120000)'], { cwd: process.cwd(), stdio: 'ignore' });",
      'writeFileSync(process.argv[2], `${process.pid} ${child.pid}`);',
      'child.unref();',
    ].join('\n'));
    const left = () => readFileSync(pids, 'utf8').trim().split(' ').map(Number);
    return { command: `node "${script}" "${pids}"`, left, kill: () => { try { process.kill(left()[1], 'SIGKILL'); } catch { /* gone or never started */ } } };
  };
  const realFull = { pr: null, full: true, isolated: true, holdLease: false, lanes: 2, candidateCwds: undefined };

  it('a full run ends the real orphan its own suite spawn left standing in its worktree, so the next run measures', async () => {
    const fx = fixture();
    const leave = leaver(fx);
    const progress = [];
    try {
      const env = { ...process.env, MC_WORK_ROOT: fx.workRoot };
      const first = await fx.run({ ...realFull, onProgress: (line) => progress.push(line),
        suite: async ({ cwd, times }) => {
          const ran = await realSuite({ cwd, times, env, command: leave.command });
          assert.equal(ran.code, 0, ran.tap);
          const [parent, orphan] = leave.left();
          assert.ok(alive(orphan), 'the orphan is standing when the suite returns');
          assert.notEqual(parentOf(orphan), parent, 'the orphan\'s parent is gone');
          return fx.suite({ cwd });
        } });
      assert.equal(first.ok, true, first.reason);
      const [, orphan] = leave.left();
      assert.ok(await gone(orphan), `pid ${orphan}, left by the round's own suite, is still standing`);
      assert.ok(progress.some((line) => line.includes(`ended pid ${orphan}`)), progress.join('\n'));
      const second = await fx.run({ ...realFull, suite: fx.suite });
      assert.notEqual(second.stopped_at, 'worktree', second.reason);
      assert.equal(second.ok, true, second.reason);
    } finally { leave.kill(); fx.cleanup(); }
  });

  it('a full run ends the real orphan a declared command gate left standing in its worktree', async () => {
    const fx = fixture();
    const leave = leaver(fx);
    try {
      writeJson(join(fx.mcHome, 'repo-gates.json'), { repo: { prepare: null, prepare_why: 'a test', extra_gates: [{ name: 'leaver', command: leave.command }], merge_log: null } });
      const first = await fx.run({ ...realFull, suite: fx.suite });
      assert.equal(first.ok, true, first.reason);
      assert.equal(first.extra_gates?.[0]?.ok, true, JSON.stringify(first.extra_gates));
      const [, orphan] = leave.left();
      assert.ok(await gone(orphan), `pid ${orphan}, left by the round's own command gate, is still standing`);
      writeJson(join(fx.mcHome, 'repo-gates.json'), { repo: { prepare: null, prepare_why: 'a test', extra_gates: [], merge_log: null } });
      const second = await fx.run({ ...realFull, suite: fx.suite });
      assert.notEqual(second.stopped_at, 'worktree', second.reason);
      assert.equal(second.ok, true, second.reason);
    } finally { leave.kill(); fx.cleanup(); }
  });

  it('a real process of a live session in the full run\'s worktree is never ended, and the next run stops at worktree naming it', async () => {
    const fx = fixture();
    let live = null;
    try {
      const env = { ...process.env, MC_WORK_ROOT: fx.workRoot };
      const first = await fx.run({ ...realFull,
        suite: async ({ cwd, times }) => {
          // The round has a group of its own, so the end is asked; the live process is in none of the round's.
          await realSuite({ cwd, times, env, command: 'true' });
          live = spawnChild(process.execPath, ['-e', 'setTimeout(() => {}, 120000)'], { cwd, stdio: 'ignore' });
          return fx.suite({ cwd });
        } });
      assert.equal(first.ok, true, first.reason);
      assert.ok(alive(live.pid), 'a live session\'s process was ended');
      const second = await fx.run({ ...realFull, suite: fx.suite });
      assert.equal(second.stopped_at, 'worktree');
      assert.match(second.reason, new RegExp(`is in use by pid ${live.pid}`, 'u'));
    } finally { try { live?.kill('SIGKILL'); } catch { /* gone */ } fx.cleanup(); }
  });

  it('heals a dirty or unfinished checkout and recreates a missing or orphaned checkout before measuring', async () => {
    for (const kind of ['dirty', 'MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'missing', 'orphaned']) {
      const fx = fixture();
      try {
        assert.equal((await fx.run()).ok, true);
        const recreated = kind === 'missing' || kind === 'orphaned';
        if (recreated) rmSync(fx.candidateDir, { recursive: true });
        // The worktree gone but a stray file left behind (seen: only .test-timing).
        if (kind === 'orphaned') mkdirSync(join(fx.candidateDir, '.test-timing'), { recursive: true });
        let tracked = kind === 'dirty';
        let untracked = kind === 'dirty';
        let operation = kind.endsWith('_HEAD') ? kind : null;
        const ignored = join(fx.candidateDir, 'node_modules');
        if (!recreated) mkdirSync(ignored);
        const report = await fx.run({
          git: (args, opts) => {
            const run = fx.git(args, opts);
            if (args[0] === 'rev-parse' && args.includes('--verify')) return { ...run, status: args.at(-1) === operation ? 0 : 1 };
            if (['merge', 'cherry-pick', 'revert'].includes(args[0]) && args[1] === '--abort') operation = null;
            if (args[0] === 'reset' && args[1] === '--hard') tracked = false;
            if (args[0] === 'clean' && args[1] === '-fd') untracked = false;
            return run;
          },
          suite: ({ cwd }) => {
            assert.equal(cwd, fx.candidateDir);
            assert.equal(tracked, false, 'tracked dirt must be healed before the suite');
            assert.equal(untracked, false, 'untracked dirt must be healed before the suite');
            assert.equal(operation, null, 'unfinished operation must be aborted before the suite');
            return fx.suite({ cwd });
          },
        });
        assert.equal(report.ok, true, `${kind}: ${report.reason}`);
        const git = fx.ran('git');
        assert.deepEqual(git.filter(({ args }) => args[0] === 'reset').map(({ args }) => args), [['reset', '--hard'], ['reset', '--hard']]);
        assert.deepEqual(git.filter(({ args }) => args[0] === 'clean').map(({ args }) => args), [['clean', '-fd'], ['clean', '-fd']]);
        assert.deepEqual(git.filter(({ args }) => args[0] === 'worktree' && args[1] === 'add').map(({ args }) => args),
          Array.from({ length: recreated ? 2 : 1 }, () => ['worktree', 'add', '--detach', fx.candidateDir, 'abc1234']));
        if (!recreated) assert.equal(existsSync(ignored), true, 'ignored dependencies stay');
      } finally { fx.cleanup(); }
    }
  });

  it('refuses a foreign process by pid or unknown activity before changing the standing checkout', async () => {
    for (const kind of ['busy', 'unknown activity']) {
      const fx = fixture();
      try {
        const report = await fx.run({ candidateCwds: () => {
          if (kind === 'unknown activity') throw new Error('lsof failed');
          return [{ pid: 123, cwd: join(fx.candidateDir, 'src') }];
        } });
        assert.equal(report.stopped_at, 'worktree', kind);
        if (kind === 'busy') assert.match(report.reason, /is in use by pid 123/u);
        assert.deepEqual(fx.ran('suite'), []);
        assert.deepEqual(fx.ran('git').filter(({ args }) => ['checkout', 'merge', 'reset', 'clean', 'worktree'].includes(args[0])), []);
      } finally { fx.cleanup(); }
    }
  });

  it('leaves the measured checkout detached after a red verdict, conflict or exception and heals next use', async () => {
    for (const kind of ['red', 'conflict', 'exception']) {
      const fx = fixture({ candidateRed: kind === 'red' ? ['broken'] : [], conflict: kind === 'conflict' });
      try {
        if (kind === 'exception') await assert.rejects(fx.run({ suite: () => { throw new Error('suite crashed'); } }), /suite crashed/u);
        else assert.equal((await fx.run()).ok, false);
        assert.deepEqual(fx.ran('git').filter(({ args }) => args[0] === 'checkout').map(({ args }) => args), [['checkout', '--detach', 'abc1234']]);
        assert.equal(existsSync(fx.candidateDir), true);
        assert.equal(fx.lease().held, false);
        await fx.run();
        if (kind === 'conflict') assert.ok(fx.ran('git').some(({ args }) => args[0] === 'merge' && args[1] === '--abort'));
        assert.deepEqual(fx.ran('git').filter(({ args }) => args[0] === 'worktree' && args[1] === 'remove'), []);
      } finally { fx.cleanup(); }
    }
  });

  it('a conflict with the base stops the round before any suite runs', async () => {
    const fx = fixture({ conflict: true });
    try {
      const report = await fx.run();
      assert.equal(report.ok, false);
      assert.equal(report.stopped_at, 'merge');
      assert.match(report.reason, /conflicts with origin\/main/u);
      assert.deepEqual(fx.ran('suite'), [], 'it spent a suite run on a tree it could not build');
    } finally { fx.cleanup(); }
  });
});

describe('a run that did not run is not evidence', () => {
  it('stops rather than reading an empty red set as a clean sweep', async () => {
    // A run that dies on a missing dependency or a syntax error produces no
    // failures at all, and with one side that empty set IS the verdict — a
    // confident green from a suite that never ran, which is the worst thing
    // this could report.
    const fx = fixture({ candidateFinished: false });
    try {
      const report = await fx.run();
      assert.equal(report.ok, false);
      assert.equal(report.stopped_at, 'suite');
      assert.match(report.reason, /never reached its own summary/u);
    } finally { fx.cleanup(); }
  });

  it('a repository with no suite of its own is a stop, not a pass', async () => {
    const fx = fixture();
    try {
      // A manifest with nothing to install, so the declaration check passes and
      // the round gets as far as looking for a suite — and finds none.
      writeJson(join(fx.repoPath, 'package.json'), { name: 'repo' });
      const report = await fx.run();
      assert.equal(report.ok, false);
      assert.equal(report.stopped_at, 'suite');
      assert.match(report.reason, /no npm test script/u);
    } finally { fx.cleanup(); }
  });

  it('a repository mc cannot reason about at all is a stop before any work', async () => {
    const fx = fixture();
    try {
      rmSync(join(fx.repoPath, 'package.json'), { force: true });
      const report = await fx.run();
      assert.equal(report.ok, false);
      assert.equal(report.stopped_at, 'declaration');
      assert.match(report.reason, /no package.json for mc to reason about/u);
      // And it cost nothing: no worktrees, no suite, not even a question to gh.
      assert.deepEqual(fx.ran('suite'), []);
      assert.deepEqual(fx.ran('gh'), []);
    } finally { fx.cleanup(); }
  });
});

describe('the lease is held as the area, and always given back', () => {
  it('is taken in the name it was handed, not the process\'s directory', async () => {
    // The known trap: the round lives in temporary worktrees outside the work
    // root, where `currentHolder()` answers `user@host`. The holder is read once
    // by the caller and carried, so the lease names the area doing the work.
    const fx = fixture();
    let heldBy = null;
    try {
      await fx.run({ onProgress: () => { heldBy = heldBy ?? fx.lease().holder; } });
      assert.equal(heldBy, 'klient-guard');
      assert.doesNotMatch(String(heldBy), /@/u, 'it fell back to user@host');
    } finally { fx.cleanup(); }
  });

  it('gives it back after a green round', async () => {
    const fx = fixture();
    try {
      const report = await fx.run();
      assert.equal(report.ok, true);
      assert.equal(fx.lease().held, false);
    } finally { fx.cleanup(); }
  });

  it('gives it back after a red round', async () => {
    const fx = fixture({ candidateRed: ['new thing › broke', 'new thing'] });
    try {
      await fx.run();
      assert.equal(fx.lease().held, false);
    } finally { fx.cleanup(); }
  });

  it('gives it back when the round throws half way through', async () => {
    // An interrupted round that keeps the lease is a repository nobody else
    // can gate until a human works out who is holding it and why.
    const fx = fixture();
    try {
      const boom = () => { throw new Error('the machine went away'); };
      await assert.rejects(() => fx.run({ suite: boom }), /the machine went away/u);
      assert.equal(fx.lease().held, false, 'the lease outlived the round');
    } finally { fx.cleanup(); }
  });

  it('refuses when somebody else is holding it, and runs nothing', async () => {
    const fx = fixture();
    try {
      claimLease({ repoPath: fx.repoPath, errand: 'their own round', holder: OTHER, root: fx.mcHome });
      const report = await fx.run();
      assert.equal(report.ok, false);
      assert.equal(report.stopped_at, 'lease');
      assert.match(report.reason, /held by pm .*their own round”/u);
    } finally { fx.cleanup(); }
  });

  // 2026-11-14: `mc test memoro --full` stopped twice at `lease` because the
  // merger held the repository. A full run of the default branch is not a merge
  // round — it merges nothing and measures in its own checkout — so another
  // holder's lease is no reason to stop it.
  it('a full run that holds no lease is not stopped by another holder\'s lease', async () => {
    const fx = fixture();
    try {
      claimLease({ repoPath: fx.repoPath, errand: 'their own round', holder: OTHER, root: fx.mcHome });
      const report = await fx.run({ pr: null, full: true, isolated: true, holdLease: false, lanes: 2 });
      assert.notEqual(report.stopped_at, 'lease', report.reason);
      assert.equal(report.ok, true, report.reason);
      assert.equal(fx.lease().holder, OTHER.name, 'the other holder\'s lease is untouched');
    } finally { fx.cleanup(); }
  });

  it('has no merge path in its source at all — not even behind a flag', () => {
    // A gate that could also merge is one `if` away from merging on a verdict
    // it had not finished forming. Asserted against the file, because the
    // review this step cannot survive is "it looked like it only checked".
    const here = dirname(fileURLToPath(import.meta.url));
    const source = readFileSync(join(here, '..', '..', 'src', 'mc', 'repo-gate.js'), 'utf8');
    const code = source.replace(/\/\*[\s\S]*?\*\//gu, '').replace(/^\s*\/\/.*$/gmu, '');
    assert.doesNotMatch(code, /pr['"\s,\]]+merge/u, 'gh pr merge appears in the gate');
    assert.doesNotMatch(code, /['"]push['"]/u, 'a push appears in the gate');
  });
});

describe('what the round reports', () => {
  it('carries the red set, the commits, the base it stood on and the stop reason', async () => {
    const fx = fixture({ candidateRed: ['new thing › broke', 'new thing'] });
    try {
      const report = await fx.run();
      // Everything a surface with no judgement needs in order to report onward
      // without reading prose.
      assert.equal(report.ok, false);
      assert.equal(report.stopped_at, 'red');
      assert.equal(typeof report.reason, 'string');
      assert.deepEqual(report.candidate.red, ['new thing › broke', 'new thing']);
      assert.equal(report.candidate.commit, 'cand2222');
      assert.equal(report.candidate.is, 'pr-head-with-base-merged-in');
      // The ground, not a measurement of it: `mc merge` has to know whether
      // the base moved between the round and the landing.
      assert.deepEqual(report.base, { ref: 'origin/main', commit: 'base1111' });
      assert.equal(report.pr.head, 'feature');
      assert.equal(report.pr.base, 'main');
      assert.equal(report.full, false);
      assert.match(report.command, /npm test/u);
      assert.equal(report.holder, 'klient-guard');
      assert.equal(typeof report.duration_ms, 'number');
      // It survives the trip through a pipe intact.
      assert.deepEqual(JSON.parse(JSON.stringify(report)).candidate.red, report.candidate.red);
    } finally { fx.cleanup(); }
  });

  it('a pull request that is not open is a stop, not a green', async () => {
    const fx = fixture({ pr: { number: 400, headRefName: 'f', baseRefName: 'main', headRefOid: 'a', state: 'MERGED' } });
    try {
      const report = await fx.run();
      assert.equal(report.ok, false);
      assert.equal(report.stopped_at, 'pr');
      assert.match(report.reason, /is merged, so there is nothing to gate/u);
      assert.deepEqual(fx.ran('suite'), []);
    } finally { fx.cleanup(); }
  });

  it('a pull request gh cannot find is a stop with what gh said', async () => {
    const fx = fixture({ prStatus: 1 });
    try {
      const report = await fx.run();
      assert.equal(report.stopped_at, 'pr');
      assert.match(report.reason, /could not resolve to a PullRequest/u);
    } finally { fx.cleanup(); }
  });
});

/**
 * The verb at the command line.
 *
 * The round itself cannot be run from here — it is two full suites against a
 * real remote — so what is asserted is the grammar and the one promise the
 * grammar makes: that a verb called `merge` cannot be made to merge yet.
 */
describe('mc merge — the grammar', () => {
  it('offers two modes and no way to overrule a red gate', async () => {
    // `--check` gates and stops; without it the same round also merges.
    // What must not exist is a third mode — anything that lands a change the
    // gate called red. Overruling one is the human's call and should cost a
    // human action rather than a flag on a routine command.
    const usage = (await verb(['merge'])).stderr;
    assert.match(usage, /mc merge <repo> <pr> \[<pr>\.\.\.\] \[--check\]/u);
    for (const flag of ['--force', '--anyway', '--no-verify', '--skip-gate', '--apply']) {
      const tried = await verb(['merge', 'repo', '400', flag]);
      assert.equal(tried.status, 2, `${flag} was accepted`);
    }
  });

  it('asks for the pull request rather than guessing one', async () => {
    assert.match((await verb(['merge', 'repo'])).stderr, /which pull request\?/u);
    assert.match((await verb(['merge'])).stderr, /which repository\?/u);
    assert.match((await verb(['merge', 'repo', 'later', '--check'])).stderr, /not a pull request number/u);
  });

  it('a repository nobody has heard of is an error, not a round', async () => {
    const asked = await verb(['merge', 'nowhere-at-all', '400', '--check']);
    assert.equal(asked.status, 1);
    assert.match(asked.stderr, /no repository called "nowhere-at-all"/u);
  });

  it('leaves the other repo verbs exactly as they were', () => {
    const fx = repoFixture({ name: 'repo-gate-cli' });
    addArea(fx, 'alpha', 'alpha');
    try {
      const who = runMcCli(['repo', 'who', 'repo', '--json'], fx.env);
      assert.equal(who.status, 0, who.stderr);
      assert.equal(JSON.parse(who.stdout).held, false);
      // `--check` belongs to one verb and is refused on the others.
      assert.match(runMcCli(['repo', 'claim', 'repo', 'x', '--check'], fx.env).stderr, /--check belongs to mc merge/u);
    } finally { fx.cleanup(); }
  });
});

/**
 * The suite is started in a clean environment, not the round's own.
 *
 * Both of these were found the hard way, and the second one by this gate
 * refusing the pull request that added it.
 *
 * `NODE_TEST_CONTEXT` is set by node inside a test run, and a suite that
 * inherits it decides it is being run recursively and skips its files
 * entirely — output with no results and exit code 0.
 *
 * `--test-reporter` in an inherited `NODE_OPTIONS` becomes a second one when
 * the gate adds its own, and node rejects that outright: the suite dies before
 * running anything. Either way the gate's unfinished-run guard turns it into a
 * stop rather than a false green, which is the guard doing its job — but a
 * gate that cannot run from inside a test run cannot gate the repository whose
 * own suite is a test run.
 */
describe('what the suite inherits, and what it must not', () => {
  it('drops the test context and any reporter the caller already asked for', async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'mc-suite-env-')));
    try {
      writeFileSync(join(dir, 'one.test.js'), [
        "import assert from 'node:assert/strict';",
        "import { test } from 'node:test';",
        "test('the actual suite runs with the intended environment', () => {",
        "  assert.match(process.env.NODE_OPTIONS, /--max-old-space-size=4096/);",
        "  assert.doesNotMatch(process.env.NODE_OPTIONS, /--test-reporter=spec/);",
        "  assert.equal(process.env.MC_TEST_MODE, '1');",
        "});",
      ].join('\n'));
      const run = await realSuite({
        cwd: dir, command: 'node --test one.test.js', lanes: 1,
        env: {
          PATH: process.env.PATH,
          NODE_TEST_CONTEXT: 'child',
          NODE_OPTIONS: '--max-old-space-size=4096 --test-reporter=spec --test-reporter-destination=stdout',
          MC_HOME: join(dir, 'home'), MC_WORK_ROOT: join(dir, 'work'),
        },
      });
      assert.equal(run.code, 0, run.tap + run.stderr);
      const totals = tapTotals(run.tap);
      assert.equal(totals.finished, true, run.tap);
      assert.equal(totals.tests, 1, run.tap);
      assert.equal(totals.pass, 1, run.tap);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('the pull request\'s own tests are run, wherever they lie', () => {
  it('runs every *.test.js the PR adds or changes, and records them', async () => {
    const fx = fixture({ changed: ['src/thing.js', 'tests/ui/thing.test.js', 'tests/architecture/rule.test.mjs', 'README.md'] });
    try {
      const result = await fx.run();
      assert.equal(result.stopped_at, null, JSON.stringify(result));
      assert.deepEqual(fx.ran('tests').map((call) => call.files), [['tests/ui/thing.test.js', 'tests/architecture/rule.test.mjs']]);
      assert.ok(fx.ran('tests')[0].cwd.endsWith('candidate'), 'on the candidate, with the base merged in');
      assert.deepEqual(result.pr_tests.files, ['tests/ui/thing.test.js', 'tests/architecture/rule.test.mjs']);
      assert.equal(result.pr_tests.totals.tests, 6);
      assert.deepEqual(result.pr_tests.red, []);
    } finally { fx.cleanup(); }
  });

  it('one red among them stops the round with the whole suite green', async () => {
    const fx = fixture({ changed: ['tests/ui/thing.test.js'], ownRed: ['thing › proves the fix'] });
    try {
      const result = await fx.run();
      assert.equal(result.stopped_at, 'pr-tests');
      // One failure, two names (the parent reddens too): counted by # fail,
      // and the names said as names (2026-08-24 — "3 names but fail 2").
      assert.match(result.reason, /1 of the pull request's own tests is red — the red names, parent suites included: thing › proves the fix, thing/u);
      assert.deepEqual(result.candidate.red, [], 'the suite had nothing to say');
      assert.deepEqual(result.pr_tests.red, ['thing › proves the fix', 'thing'], 'the subtest and its parent, as node reports them');
    } finally { fx.cleanup(); }
  });

  it('a run that never summarised is a stop, not an approval', async () => {
    const fx = fixture({ changed: ['tests/ui/thing.test.js'], ownFinished: false });
    try {
      const result = await fx.run();
      assert.equal(result.stopped_at, 'pr-tests');
      assert.match(result.reason, /never reached their summary/u);
    } finally { fx.cleanup(); }
  });

  it('a PR that touches no test file is said so, and the round goes on', async () => {
    const fx = fixture({ changed: ['src/thing.js', 'tests/fixtures/data.json'] });
    try {
      const progress = [];
      const result = await fx.run({ onProgress: (line) => progress.push(line) });
      assert.equal(result.stopped_at, null);
      assert.deepEqual(result.pr_tests, { files: [], totals: null, red: [], exit_code: null });
      assert.ok(progress.some((line) => /adds or changes no test file/u.test(line)), progress.join('\n'));
      assert.deepEqual(fx.ran('tests'), []);
    } finally { fx.cleanup(); }
  });

  it('the diff is asked after the suite and before the extra gates', async () => {
    const fx = fixture({ changed: ['tests/ui/thing.test.js'] });
    try {
      await fx.run();
      const order = fx.calls.filter((call) => call.tool === 'suite' || call.tool === 'tests' || (call.tool === 'git' && call.args[0] === 'diff')).map((call) => call.tool === 'git' ? 'diff' : call.tool);
      assert.deepEqual(order, ['suite', 'diff', 'tests']);
    } finally { fx.cleanup(); }
  });
});

/**
 * A suite that cannot resolve its dependencies does not fail, it shrinks
 * (D-0152): 2162 tests and a tidy number where 206 never ran. The gate asks
 * after preparation and before the run — and asks it the way node does,
 * walking the parents, because the tree mc keeps is above the candidate and
 * not in it.
 */
describe('the dependency tree is checked before a suite is believed', () => {
  const declared = (fx, prepare) => writeJson(join(fx.mcHome, 'repo-gates.json'), {
    repo: { prepare, prepare_why: 'a test', extra_gates: [], merge_log: null },
  });
  const needsLeftPad = (fx) => writeJson(join(fx.repoPath, 'package.json'), {
    name: 'repo', scripts: { test: 'node --test tests/' }, dependencies: { left_pad: '1.0.0' },
  });

  it('stops when a prepared candidate still cannot resolve what the manifest declares', async () => {
    const fx = fixture();
    try {
      needsLeftPad(fx);
      declared(fx, 'true');
      const result = await fx.run();
      assert.equal(result.stopped_at, 'dependencies', JSON.stringify(result));
      assert.match(result.reason, /candidate declares 1 dependencies and cannot resolve 1 of them/u);
      assert.match(result.reason, /left_pad/u, 'a stop that does not name the package is one nobody can act on');
      assert.match(result.reason, /D-0152/u);
      assert.deepEqual(fx.ran('suite'), [], 'no suite was run on a tree that would have shrunk');
    } finally { fx.cleanup(); }
  });

  it('an empty node_modules is not a tree', async () => {
    // The half-installed case. This passed until 2026-09-03, because the
    // question was whether the directory existed rather than whether the
    // package was in it.
    const fx = fixture();
    try {
      needsLeftPad(fx);
      declared(fx, 'mkdir -p node_modules');
      const result = await fx.run();
      assert.equal(result.stopped_at, 'dependencies', JSON.stringify(result));
      assert.deepEqual(fx.ran('suite'), []);
    } finally { fx.cleanup(); }
  });

  it('runs when the prepare step installs it', async () => {
    const fx = fixture();
    try {
      needsLeftPad(fx);
      declared(fx, 'mkdir -p node_modules/left_pad');
      const result = await fx.run();
      assert.equal(result.stopped_at, null, JSON.stringify(result));
      assert.equal(fx.ran('suite').length, 1);
    } finally { fx.cleanup(); }
  });

  /**
   * The point of the whole project, at the level the round meets it: the
   * candidate has no `node_modules` of its own and nothing is put inside it,
   * and the suite runs anyway — because `<work root>/node_modules` is two
   * directories above `<work root>/gate/<repo>/candidate` and node walks up.
   * A declaration with nothing to prepare is then true rather than vouched.
   */
  it('a tree above the candidate is the tree, and the round needs no preparation', async () => {
    const fx = fixture();
    try {
      needsLeftPad(fx);
      declared(fx, null);
      mkdirSync(join(fx.workRoot, 'node_modules', 'left_pad'), { recursive: true });
      const progress = [];
      const result = await fx.run({ onProgress: (line) => progress.push(line) });
      assert.equal(result.stopped_at, null, JSON.stringify(result));
      assert.equal(fx.ran('suite').length, 1);
      // And the old reassurance is gone with the branch that printed it.
      assert.ok(
        !progress.some((line) => /the declaration vouches/u.test(line)),
        progress.join('\n'),
      );
    } finally { fx.cleanup(); }
  });

  it('runs in the measurement checkout under the shared dependency tree', async () => {
    const fx = fixture();
    try {
      await fx.run();
      assert.equal(fx.ran('suite')[0].cwd, fx.candidateDir);
    } finally { fx.cleanup(); }
  });
});

/**
 * One gate round at a time on this machine.
 *
 * A full suite pins the cores for a minute and a half; two rounds at once make
 * both slower and both flakier, and the flakiness lands on whichever pull
 * request happened to be measured.
 *
 * This used to be "the suite right": a lease with an errand, a liveness
 * verdict derived from the work board, a --force release, an inbox message to
 * whoever held it, a row on the page and four verbs of its own. Four hundred
 * lines of vocabulary for "one at a time", under a name (Martin, 2026-08-30)
 * *"mycket märkligt"* — and none of it was reachable except through the gate.
 * It is a file and a pid now, and what is asserted is the behaviour, which
 * did not change.
 */
describe('one gate round at a time', () => {
  it('stops before any work when another round is running, and keeps nothing', async () => {
    const fx = fixture();
    try {
      // A live round: this test's own pid is the one thing certain to be alive.
      writeFileSync(gateLockPath(fx.mcHome, 'repo'), JSON.stringify({
        pid: process.pid, repo: 'other-repo', pr: 77, since: '2026-08-30T09:00:00.000Z',
      }));
      const result = await fx.run();
      assert.equal(result.stopped_at, 'busy');
      assert.match(result.reason, /another gate round is running on this machine/u);
      assert.match(result.reason, /other-repo #77/u, 'and says which round, so the refusal is actionable');
      assert.match(result.reason, /one at a time/u);
      assert.deepEqual(fx.ran('suite'), [], 'no suite ran alongside another round');
      assert.equal(fx.lease().held, false, 'the repository lease was given back');
      assert.equal(runningRound({ root: fx.mcHome, lane: 'repo' }).pr, 77, 'and the other round was not touched');
    } finally { fx.cleanup(); }
  });

  it('takes it for the round and releases it after, whatever happened', async () => {
    const fx = fixture({ candidateRed: ['new › red'] });
    try {
      const progress = [];
      const result = await fx.run({ onProgress: (line) => progress.push(line) });
      assert.equal(result.stopped_at, 'red');
      assert.ok(progress.some((line) => /^gate round started \(pid \d+\) — one at a time/u.test(line)), progress.join('\n'));
      assert.equal(runningRound({ root: fx.mcHome, lane: 'repo' }), null, 'released even though the round was red');
    } finally { fx.cleanup(); }
  });

  it('a round whose process is gone is litter, not a holder', async () => {
    const fx = fixture();
    try {
      // What a killed round leaves behind. There is no clock that can tell a
      // slow round from a dead one — a round is supposed to take minutes — so
      // the only honest question is whether the pid exists.
      writeFileSync(gateLockPath(fx.mcHome, 'repo'), JSON.stringify({ pid: 999_999, repo: 'x', pr: 1 }));
      const result = await fx.run();
      assert.notEqual(result.stopped_at, 'busy', 'a dead round does not block the next one');
      assert.equal(runningRound({ root: fx.mcHome, lane: 'repo' }), null);
    } finally { fx.cleanup(); }
  });

  it('a lock it cannot write stops before measuring without a reservation', () => {
    const root = mkdtempSync(join(tmpdir(), 'mc-unwritable-'));
    try {
      const file = join(root, 'file');
      writeFileSync(file, 'not a directory');
      const out = takeGateLock({ repo: 'x', pr: 1, root: file, lane: 'repo' });
      assert.equal(out.ok, false);
      assert.match(out.error, /cannot reserve/u);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

/**
 * The flags the pull request's own tests run with are declared, not guessed
 * (measured 2026-08-23: memoro's runner adds `--import browser-paths`, the
 * gate ran bare; 123/123 either way for one night's files, three files in
 * the repository that need it).
 */
describe('the pull request\'s own tests run with the declared flags', () => {
  it('hands the declaration\'s pr_tests_flags to the runner, and says so', async () => {
    const fx = fixture({ changed: ['tests/ui/thing.test.js'] });
    try {
      writeJson(join(fx.mcHome, 'repo-gates.json'), {
        repo: { prepare: null, prepare_why: 'a test', extra_gates: [], merge_log: null, pr_tests_flags: ['--import', './tests/setup.mjs'] },
      });
      const progress = [];
      const result = await fx.run({ onProgress: (line) => progress.push(line) });
      assert.equal(result.stopped_at, null, JSON.stringify(result));
      assert.deepEqual(fx.ran('tests')[0].flags, ['--import', './tests/setup.mjs']);
      assert.ok(progress.includes('pr tests run with the declared flags: --import ./tests/setup.mjs'), progress.join('\n'));
    } finally { fx.cleanup(); }
  });

  it('none declared: the runner gets none, and falls back to the test script on its own', async () => {
    const fx = fixture({ changed: ['tests/ui/thing.test.js'] });
    try {
      await fx.run();
      assert.deepEqual(fx.ran('tests')[0].flags, []);
    } finally { fx.cleanup(); }
  });

  it('a wrapper test script with nothing declared is a stop, never a silent bare run (2026-08-24)', async () => {
    // memoro's scripts.test became `node scripts/testing/ci.mjs` and the
    // harvester returned [] without a word: bare `node --test`, no loader,
    // and every PR touching one of nine /js/-importing files got red
    // pr-tests that were the gate's own. Silent-empty is the worst of the
    // three outcomes — the gate says what it cannot know.
    const fx = fixture({ changed: ['tests/ui/thing.test.js'] });
    try {
      writeJson(join(fx.repoPath, 'package.json'), { name: 'repo', scripts: { test: 'node scripts/testing/ci.mjs' } });
      const result = await fx.run();
      assert.equal(result.stopped_at, 'pr-tests', JSON.stringify(result.reason));
      assert.match(result.reason, /test script is not a `node --test` line/u);
      assert.match(result.reason, /declare pr_tests_flags/u);
      assert.deepEqual(fx.ran('tests'), [], 'nothing ran bare');
    } finally { fx.cleanup(); }
  });

  it('declared flags make the wrapper script nobody\'s problem — the declaration answers', async () => {
    const fx = fixture({ changed: ['tests/ui/thing.test.js'] });
    try {
      writeJson(join(fx.repoPath, 'package.json'), { name: 'repo', scripts: { test: 'node scripts/testing/ci.mjs' } });
      writeJson(join(fx.mcHome, 'repo-gates.json'), {
        repo: { prepare: null, prepare_why: 'a test', extra_gates: [], merge_log: null, pr_tests_flags: ['--import', './x.mjs'] },
      });
      const result = await fx.run();
      assert.equal(result.stopped_at, null, JSON.stringify(result.reason));
      assert.deepEqual(fx.ran('tests')[0].flags, ['--import', './x.mjs']);
    } finally { fx.cleanup(); }
  });

  it('red own tests are counted by # fail, never by the number of red names', async () => {
    // Two failures in one suite carry three red names (the parent reddens
    // too) — and "3 of the pull request's own tests" answered a question
    // the count had not asked (2026-08-24).
    const fx = fixture({ changed: ['tests/ui/thing.test.js'], ownRed: ['one-suite › a', 'one-suite › b'] });
    try {
      const result = await fx.run();
      assert.equal(result.stopped_at, 'pr-tests');
      assert.match(result.reason, /^2 of the pull request's own tests are red — the red names, parent suites included: /u);
      assert.equal(result.pr_tests.red.length, 3, 'the names, parents included, stay in the report');
    } finally { fx.cleanup(); }
  });

  it('a batch reports every test of each file, though each file\'s report is bigger than a pipe buffer', async () => {
    // Three files of 200 tests with names of about 300 characters: ~175 KB of TAP
    // each, more than a pipe holds. Measured on macOS (node 24.10, 2026-11-07)
    // without the preload, three such files of 400 tests were cut in 8 of 10
    // batches: the count alone is not a sure proof. So each file also writes 128 KB
    // to stderr in one write and records what is still queued after it: 0 when the
    // write blocks, all of it when it does not (5 of 5 each way). The child's own
    // argv is what the test checks for `--test-force-exit`.
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'mc-stdio-cut-')));
    try {
      const names = ['one', 'two', 'three'];
      const fixture = (name) => [
        "import { writeFileSync } from 'node:fs';",
        "import { test } from 'node:test';",
        "process.stderr.write(('x'.repeat(999) + '\\n').repeat(128));",
        `writeFileSync(new URL('./argv-${name}.json', import.meta.url), JSON.stringify({ argv: process.execArgv, queued: process.stderr.writableLength }));`,
        "for (let i = 0; i < 200; i++) test(`${String(i).padStart(4, '0')} ${'n'.repeat(290)}`, () => {});",
      ].join('\n');
      for (const name of names) writeFileSync(join(dir, `${name}.test.js`), fixture(name));
      const times = { root: join(dir, 'home'), repo: 'fixture', where: 'gate' };
      const env = { PATH: process.env.PATH, MC_WORK_ROOT: join(dir, 'work') };
      const run = await realTests({ cwd: dir, files: names.map((name) => `${name}.test.js`), flags: ['--no-warnings'], env, lanes: 3, times });
      const totals = tapTotals(run.tap);
      assert.equal(totals.tests, 600, `the batch read ${totals.tests} of 600 tests`);
      assert.equal(totals.finished, true, 'the batch printed its totals');
      assert.equal(run.code, 0, JSON.stringify(run.stderr.slice(0, 300)));
      assert.deepEqual(run.cut, [], 'no file was cut');
      for (const name of names) {
        const child = JSON.parse(readFileSync(join(dir, `argv-${name}.json`), 'utf8'));
        assert.ok(child.argv.includes('--test-force-exit'), `${name} ran without --test-force-exit: ${child.argv.join(' ')}`);
        assert.equal(child.queued, 0, `${name}: a write bigger than a pipe left ${child.queued} bytes queued, so its stderr does not block`);
      }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

/**
 * Several pull requests as one candidate (A3, 2026-08-23). With eleven in
 * the queue and each round holding the suite right for 5–13 minutes, the
 * round itself was the bottleneck. The batch is one tree with all of them
 * merged in, measured once — and each pull request's own tests still run by
 * themselves, so the batch can never hide which one carried which test.
 */
describe('a batch is one candidate, and each pull request keeps its own tests', () => {
  const prs = {
    401: { number: 401, headRefName: 'one', baseRefName: 'main', headRefOid: 'sha401', state: 'OPEN', title: 'first' },
    402: { number: 402, headRefName: 'two', baseRefName: 'main', headRefOid: 'sha402', state: 'OPEN', title: 'second' },
    403: { number: 403, headRefName: 'three', baseRefName: 'main', headRefOid: 'sha403', state: 'OPEN', title: 'third' },
  };
  /** A gh that answers per number, and a diff that answers per head. */
  function batchFixture({ conflictOn = null, ownRedOn = null, bases = {} } = {}) {
    const fx = fixture({ pr: prs[401] });
    const gh = (args, opts = {}) => {
      fx.calls.push({ tool: 'gh', args, cwd: opts.cwd });
      const pr = prs[Number(args[2])];
      return { status: 0, stdout: JSON.stringify({ ...pr, baseRefName: bases[pr.number] || pr.baseRefName }), stderr: '' };
    };
    const git = (args, opts = {}) => {
      if (args[0] === 'merge') {
        fx.calls.push({ tool: 'git', args, cwd: opts.cwd });
        return args[2] === conflictOn
          ? { status: 1, stdout: `CONFLICT (content): Merge conflict in src/${conflictOn}.js`, stderr: '' }
          : { status: 0, stdout: '', stderr: '' };
      }
      if (args[0] === 'diff') {
        fx.calls.push({ tool: 'git', args, cwd: opts.cwd });
        const head = String(args[3]).split('...')[1];
        return { status: 0, stdout: `tests/${head}.test.js\nsrc/${head}.js\n`, stderr: '' };
      }
      return fx.git(args, opts);
    };
    const tests = ({ cwd, files, flags = [] }) => {
      fx.calls.push({ tool: 'tests', cwd, files, flags });
      const red = files.some((file) => file.includes(ownRedOn)) && ownRedOn ? ['own › broke'] : [];
      return Promise.resolve({ code: red.length ? 1 : 0, tap: tapWith(red, { finished: true, tests: 3 }) });
    };
    return { ...fx, run: (extra = {}) => fx.run({ pr: 401, prs: [401, 402, 403], gh, git, tests, ...extra }) };
  }

  it('builds the candidate from the base with every head merged in, in order, and runs the suite once', async () => {
    const fx = batchFixture();
    try {
      const report = await fx.run();
      assert.equal(report.ok, true, report.reason);
      const adds = fx.ran('git').filter((call) => call.args[0] === 'worktree' && call.args[1] === 'add').map((call) => call.args[call.args.length - 1]);
      assert.deepEqual(adds, ['origin/main'], 'one standing worktree on first use');
      assert.equal(fx.ran('suite')[0].cwd, fx.candidateDir);
      assert.deepEqual(fx.ran('git').filter(({ args }) => args[0] === 'worktree' && args[1] === 'remove'), []);
      assert.deepEqual(fx.ran('git').find((call) => call.args[0] === 'checkout').args, ['checkout', '--detach', 'origin/main']);
      const merges = fx.ran('git').filter((call) => call.args[0] === 'merge').map((call) => call.args[2]);
      assert.deepEqual(merges, ['sha401', 'sha402', 'sha403'], 'heads merged in the order given');
      assert.equal(fx.ran('suite').length, 1, 'one suite for the batch, not one per pull request');
      // Each pull request's own tests: its files, by its head, never the others'.
      const own = fx.ran('tests').map((call) => call.files);
      assert.deepEqual(own, [['tests/sha401.test.js'], ['tests/sha402.test.js'], ['tests/sha403.test.js']]);
      assert.deepEqual(report.prs.map((item) => [item.number, item.pr_tests.files]), [
        [401, ['tests/sha401.test.js']], [402, ['tests/sha402.test.js']], [403, ['tests/sha403.test.js']],
      ]);
      assert.ok(Object.keys(report.timings).includes('suite'), 'wall clock per step (A5)');
    } finally { fx.cleanup(); }
  });

  it('a conflict names the pull request that could not go in', async () => {
    const fx = batchFixture({ conflictOn: 'sha402' });
    try {
      const report = await fx.run();
      assert.equal(report.stopped_at, 'merge');
      assert.match(report.reason, /^#402 conflicts with origin\/main and the pull requests before it/u);
      assert.equal(fx.ran('suite').length, 0);
    } finally { fx.cleanup(); }
  });

  it('one pull request\'s own red names that pull request, not the batch', async () => {
    const fx = batchFixture({ ownRedOn: 'sha403' });
    try {
      const report = await fx.run();
      assert.equal(report.stopped_at, 'pr-tests');
      assert.match(report.reason, /^#403: \d+ of the pull request's own tests (?:is|are) red/u);
      assert.equal(report.prs[0].pr_tests.red.length, 0);
      assert.ok(report.prs[2].pr_tests.red.length > 0);
    } finally { fx.cleanup(); }
  });

  it('two bases is not one candidate', async () => {
    const fx = batchFixture({ bases: { 402: 'release' } });
    try {
      const report = await fx.run();
      assert.equal(report.stopped_at, 'pr');
      assert.match(report.reason, /2 different bases \(main, release\)/u);
    } finally { fx.cleanup(); }
  });
});

/**
 * Extra gates — what an operator declares beside the suite, run on the
 * candidate.
 *
 * They ran on both sides and were judged by the delta until 2026-08-31, for a
 * reason measured on #10909's round: an extra gate run only on the candidate
 * attributed a red main to the one PR in the room, and a track spent six
 * minutes proving its innocence. That protection went with the baseline,
 * deliberately — the ruling is that main's own red is not the round's
 * question, and a declared gate that is red on main is red here.
 */
describe('extra gates run on the candidate, and a failing one is red', () => {
  const declare = (fx, command, { name = 'contract' } = {}) => writeJson(join(fx.mcHome, 'repo-gates.json'), {
    repo: { prepare: null, prepare_why: 'a test', extra_gates: [{ name, command }], merge_log: null },
  });

  it('runs it once, in the candidate worktree, and green passes', async () => {
    const fx = fixture();
    try {
      const marker = join(fx.root, 'gate-ran.txt');
      declare(fx, `echo "$(basename "$PWD")" >> "${marker}"; exit 0`);
      const report = await fx.run({ root: fx.mcHome });
      assert.equal(report.ok, true, report.reason);
      assert.equal(report.extra_gates.length, 1);
      assert.equal(report.extra_gates[0].ok, true);
      assert.equal(report.extra_gates[0].source, 'declaration');
      assert.deepEqual(readFileSync(marker, 'utf8').trim().split('\n'), ['candidate'], 'it ran somewhere besides the candidate');
      assert.ok('extra gates' in report.timings, 'the run was not timed');
    } finally { fx.cleanup(); }
  });

  it('a failing gate is a stop, and the exit code is in the reason', async () => {
    const fx = fixture();
    try {
      declare(fx, 'exit 3');
      const report = await fx.run({ root: fx.mcHome });
      assert.equal(report.stopped_at, 'extra-gate');
      assert.match(report.reason, /^contract failed \(exit 3\)/u);
    } finally { fx.cleanup(); }
  });

  /**
   * The consequence, said in a test rather than left for somebody to find: a
   * declared gate that is red on main is red here. It was reported as main's
   * fault and let through until 2026-08-31, which took a second worktree and a
   * second run of the gate to be able to say.
   */
  it('a gate that is red on main is red here too — there is no side to blame it on', async () => {
    const fx = fixture();
    try {
      declare(fx, 'exit 1');
      const report = await fx.run({ root: fx.mcHome });
      assert.equal(report.stopped_at, 'extra-gate');
      assert.notEqual(report.stopped_at, 'extra-gate-baseline', 'the stop that named main is gone with the baseline');
    } finally { fx.cleanup(); }
  });

  it('a gate that prints TAP has its red names in the report and in the reason', async () => {
    const fx = fixture();
    try {
      const emit = String.raw`printf 'const { test } = require("node:test");\ntest("standing", () => { throw new Error("no"); });\n' > g.test.cjs; node --test g.test.cjs`;
      declare(fx, emit);
      const report = await fx.run({ root: fx.mcHome });
      assert.equal(report.stopped_at, 'extra-gate', report.reason);
      assert.deepEqual(report.extra_gates[0].red, ['standing']);
      assert.match(report.reason, /1 red: standing/u);
    } finally { fx.cleanup(); }
  });

  it('a gate with no readable TAP has no names, and is still a stop', async () => {
    const fx = fixture();
    try {
      declare(fx, 'exit 1');
      const report = await fx.run({ root: fx.mcHome });
      assert.equal(report.stopped_at, 'extra-gate');
      assert.equal(report.extra_gates[0].red, null, 'half a parse is not a name list');
    } finally { fx.cleanup(); }
  });
});

describe('a repository that selects by diff', () => {
  /**
   * The round for a repository whose suite is chosen by the change.
   *
   * The selection is read in the candidate worktree, because it is a function
   * of the diff, and it is run there and nowhere else. The command gates the
   * same answer names run beside it — read and thrown away until 2026-08-31,
   * so no round had ever run one.
   */
  function selecting({
    files, candidateRed = [], candidateTap = null, commands = undefined, scripts = {}, full = false,
    // What this fixture's repository calls its whole suite. A repository that
    // declares a selector must declare one too, or `--full` stops — so `null`
    // here is the negative case, not an omission.
    suiteCommand = 'npm run test:full',
    // Answers for the git calls a test cares about beyond the round's own —
    // `checkout`, `rev-list`, `log` — consulted first; undefined falls through.
    gitAlso = () => undefined,
    // The selector command itself, for a selection too large to `echo`.
    select = null,
    // The declaration's `retry_once` (ruling 44 § 5), when the test wants one.
    retryOnce = null,
    // What the times reporter measured of each run's tests (`testsMeasured`).
    measured = [],
  } = {}) {
    const root = mkdtempSync(join(tmpdir(), 'mc-select-'));
    const repoPath = join(root, 'repo');
    const mcHome = join(root, 'home');
    const baseRuns = [];
    mkdirSync(repoPath, { recursive: true });
    mkdirSync(mcHome, { recursive: true, mode: 0o700 });
    // The command gates run as `npm run <script>` in the candidate worktree, so
    // the scripts are real ones in a real manifest. A stub of npm would test
    // the stub; this tests the invocation the repository will actually get.
    writeJson(join(repoPath, 'package.json'), { name: 'repo', scripts: { test: 'node --test tests/', ...scripts } });
    // Where a script records that it ran, and with which arguments. Outside the
    // worktrees, so they do not affect the measured tree.
    const marks = join(root, 'marks');
    mkdirSync(marks, { recursive: true });
    // The operator table is where a repository says how it selects. `echo` is a
    // real command through a real shell — the same path a real declaration
    // takes — so this exercises the JSON contract rather than a stub of it.
    writeJson(join(mcHome, 'repo-gates.json'), {
      repo: {
        prepare: null,
        prepare_why: 'the fixture installs nothing',
        select: select ?? `echo '${JSON.stringify(commands === undefined ? { files } : { files, commands })}'`,
        select_why: 'the fixture says so',
        ...(suiteCommand === null ? {} : { suite: suiteCommand, suite_why: 'the fixture says so' }),
        extra_gates: [],
        merge_log: null,
        pr_tests_flags: ['--import', './x.mjs'],
        ...(retryOnce ? { retry_once: retryOnce } : {}),
      },
    });

    const runs = [];
    let detached = false;
    const git = (args, opts = {}) => {
      const also = gitAlso(args, opts);
      if (also !== undefined) return also;
      if (args[0] === 'checkout') { detached = args.includes('--detach'); return { status: 0, stdout: '', stderr: '' }; }
      if (args[0] === 'rev-parse' && args.includes('--verify')) return { status: 1, stdout: '', stderr: '' };
      if (args[0] === 'rev-parse' && (args[1]?.startsWith('refs/heads/') || (args[1] === 'HEAD' && !detached))) return { status: 0, stdout: 'abc1234', stderr: '' };
      if (args[0] === 'worktree' && args[1] === 'add') {
        const dir = args.at(-2);
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, '.git'), 'gitdir: fake\n');
        writeFileSync(join(dir, 'package.json'), readFileSync(join(repoPath, 'package.json')));
        for (const file of files) {
          mkdirSync(join(dir, dirname(file)), { recursive: true });
          writeFileSync(join(dir, file), '');
        }
        return { status: 0, stdout: '', stderr: '' };
      }
      if (args[0] === 'worktree' && args[1] === 'remove') {
        rmSync(args[args.length - 1], { recursive: true, force: true });
        return { status: 0, stdout: '', stderr: '' };
      }
      if (args[0] === 'diff') return { status: 0, stdout: '', stderr: '' };
      if (args[0] === 'rev-parse') {
        return { status: 0, stdout: `${opts.cwd === repoPath ? 'base1111' : 'cand2222'}\n`, stderr: '' };
      }
      if (args[0] === 'symbolic-ref') return { status: 0, stdout: 'origin/main\n', stderr: '' };
      return { status: 0, stdout: '', stderr: '' };
    };
    const gh = () => ({
      status: 0,
      stdout: JSON.stringify({ number: 7, headRefName: 'feature', baseRefName: 'main', headRefOid: 'abc1234', state: 'OPEN', title: 'a change' }),
      stderr: '',
    });
    const tests = ({ cwd, files: ran, flags }) => {
      runs.push({ files: [...ran], flags, cwd });
      return Promise.resolve({ code: candidateRed.length || candidateTap ? 1 : 0, tap: candidateTap || tapWith(candidateRed, { tests: Math.max(ran.length * 3, 1) }), tests: measured });
    };
    const suites = [];
    const suiteCommands = [];
    return {
      runs,
      suites,
      suiteCommands,
      marks,
      mcHome,
      repoPath,
      mark: (name) => (existsSync(join(marks, name)) ? readFileSync(join(marks, name), 'utf8') : null),
      baseRuns,
      report: (extra = {}) => runGate({
        candidateCwds: () => [],
        repoPath, pr: full ? null : 7, full, holder: AREA, root: mcHome, git, gh, tests,
        // Green at the base unless a test says otherwise: the red stays the change's.
        redAtBase: async ({ base, files }) => { baseRuns.push({ base, files }); return { ok: true, red: new Map(), present: files }; },
        env: { ...process.env, MC_WORK_ROOT: root, GATE_MARKS: marks },
        suite: ({ cwd, command }) => {
          if (!full) throw new Error('a selecting round must not run the whole suite');
          suites.push(cwd);
          suiteCommands.push(command);
          return Promise.resolve({ code: candidateRed.length ? 1 : 0, tap: tapWith(candidateRed, { tests: 42 }) });
        },
        ...extra,
      }),
      cleanup: () => rmSync(root, { recursive: true, force: true }),
    };
  }

  /** A script that records that it ran, with its arguments, and then exits. */
  function marking(name, exit = 0) {
    return `sh -c 'printf "%s" "$*" > "$GATE_MARKS/${name}"; exit ${exit}' sh`;
  }

  it('runs the selected list once, on the candidate, and never the whole suite', async () => {
    const files = ['tests/a.test.js', 'tests/b.test.js'];
    const fx = selecting({ files });
    try {
      const report = await fx.report();
      assert.equal(report.ok, true, report.reason);
      assert.equal(report.selection.files, 2);
      assert.equal(fx.runs.length, 1, 'the list was run twice');
      assert.deepEqual(fx.runs[0].files, files);
      assert.ok(fx.runs[0].cwd.endsWith('candidate'));
      // And with the repository's own declared flags, not a guess at them.
      assert.deepEqual(fx.runs[0].flags, ['--import', './x.mjs']);
    } finally { fx.cleanup(); }
  });

  /**
   * The flags of the tree the round measures: the source repository and the
   * operator say loader-only, and only the final candidate — after the base
   * merge — declares 1000 ms. Its declaration is written by the merge, so a
   * read before it, or of the repository instead, cannot see it.
   */
  function candidateDeclares(body, { override = ['--import', './x.mjs'] } = {}) {
    const own = 'tests/own.test.js';
    const write = (dir, text) => { mkdirSync(join(dir, '.mc'), { recursive: true }); writeFileSync(join(dir, '.mc', 'test.json'), text); };
    let headDir = null;
    const fx = selecting({
      files: [own],
      gitAlso: (args, opts) => {
        if (args[0] === 'merge') { headDir = opts.cwd; write(opts.cwd, body); return { status: 0, stdout: '', stderr: '' }; }
        if (args[0] === 'diff' && args.includes('--diff-filter=AM')) return { status: 0, stdout: `${own}\n`, stderr: '' };
        return undefined;
      },
    });
    write(fx.repoPath, JSON.stringify({ pr_tests_flags: ['--import', './x.mjs'] }));
    const table = JSON.parse(readFileSync(join(fx.mcHome, 'repo-gates.json'), 'utf8'));
    table.repo.pr_tests_flags = override;
    writeJson(join(fx.mcHome, 'repo-gates.json'), table);
    // The pull request's last round was red in `own`: the round runs it alone first.
    writeFileSync(join(fx.mcHome, 'gate-rounds.jsonl'), `${JSON.stringify({
      schema: 'mc-gate-round', version: 1, phase: 'end', at: '2026-10-16T10:00:00Z', repo: 'repo', mode: 'merge', prs: [7], ok: false, stopped_at: 'red', red_files: [own],
    })}\n`);
    return { ...fx, own, headDir: () => headDir };
  }

  it('timeout policy: previous-red, selected and own tests run with the final candidate\'s 1000 when the repository and the override say loader-only', async () => {
    const fx = candidateDeclares(JSON.stringify({ pr_tests_flags: ['--import', './x.mjs', '--test-timeout=1000'] }));
    const said = [];
    try {
      const report = await fx.report({ onProgress: (line) => said.push(line) });
      assert.equal(report.verdict, 'green', report.reason);
      const flags = ['--import', './x.mjs', '--test-timeout=1000'];
      assert.deepEqual(fx.runs.map((one) => ({ files: one.files, flags: one.flags, cwd: one.cwd })), [
        { files: [fx.own], flags, cwd: fx.headDir() }, // the previous red, alone
        { files: [fx.own], flags, cwd: fx.headDir() }, // the selection
        { files: [fx.own], flags, cwd: fx.headDir() }, // the pull request's own tests
      ]);
      assert.ok(said.includes(`timeout policy: --test-timeout=1000 from ${join(fx.headDir(), '.mc', 'test.json')} — `
        + `pr_tests_flags from the operator override ${join(fx.mcHome, 'repo-gates.json')} states no --test-timeout`), said.join('\n'));
      assert.deepEqual(report.previous_red, { files: [fx.own], red: [] });
    } finally { fx.cleanup(); }
  });

  it('timeout policy: a malformed or loosened final candidate declaration stops the round before the previous red or any test runs', async () => {
    for (const [body, override, said] of [
      ['{"pr_tests_flags": [', ['--import', './x.mjs'], 'could not be read as JSON'],
      [JSON.stringify({ pr_tests_flags: ['--import', './x.mjs', '--test-timeout=1000'] }), ['--import', './x.mjs', '--test-timeout=600000'], 'states --test-timeout=600000 (looser than the measured tree)'],
    ]) {
      const fx = candidateDeclares(body, { override });
      try {
        const report = await fx.report();
        assert.deepEqual([report.stopped_at, fx.runs], ['declaration', []], report.reason);
        assert.ok(report.reason.includes(said) && report.reason.includes(join(fx.headDir(), '.mc', 'test.json')), report.reason);
        assert.equal(report.previous_red, undefined);
      } finally { fx.cleanup(); }
    }
  });

  it('timeout policy: the round\'s script fallback keeps a script --test-timeout, and no glob as a flag', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mc-node-test-flags-'));
    try {
      writeJson(join(dir, 'package.json'), { scripts: { test: 'node --test --import ./x.mjs --test-timeout=1000 --test-reporter=spec \'tests/**/*.test.js\'' } });
      assert.deepEqual(nodeTestFlags(dir), ['--import', './x.mjs', '--test-timeout=1000']);
      writeJson(join(dir, 'package.json'), { scripts: { test: 'node --test --test-timeout tests/ --import ./x.mjs' } });
      assert.deepEqual(nodeTestFlags(dir), ['--import', './x.mjs']);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  /**
   * memoro's selector printed 1.3 MB for #12720 — a `selectedBy` list per file,
   * 1502 files — and Node's 1 MiB default buffer killed it: "exit null", and a
   * green change that could not be measured.
   */
  it('reads a selection larger than a megabyte', async () => {
    const files = ['tests/a.test.js'];
    const fx = selecting({
      files,
      select: `node -e "process.stdout.write(JSON.stringify({ files: ['tests/a.test.js'], selectedBy: 'x'.repeat(3 << 20) }))"`,
    });
    try {
      const report = await fx.report();
      assert.equal(report.ok, true, report.reason);
      assert.equal(report.selection.files, 1);
      assert.deepEqual(fx.runs[0].files, files);
    } finally { fx.cleanup(); }
  });

  /**
   * The ruling, at the level a session will meet it: a test the change reaches
   * that is already failing on main makes the round red. It is stricter than
   * the differential form and it is the point — and it is why narrowing what a
   * change reaches is the repair, in the repository's own selector.
   */
  it('a selected test that is red on main is red, and the verdict names it', async () => {
    const fx = selecting({ files: ['tests/a.test.js'], candidateRed: ['already broken'] });
    try {
      const report = await fx.report();
      assert.equal(report.ok, false);
      assert.equal(report.stopped_at, 'red');
      assert.equal(report.verdict, 'red');
      assert.match(report.reason, /already broken/u);
      assert.match(gateLines(report).join('\n'), /RED — 1 test red:\n\s+already broken/u);
    } finally { fx.cleanup(); }
  });

  it('runs the command gates the selection named, on the candidate, with the base ref they ask for', async () => {
    // The gates the selector reports beside the files. They were read and
    // dropped until 2026-08-31, so no round had ever run one: memoro's
    // selection named six on #11158 — css:lint and css:tokens among them —
    // and the verdict said nothing about any of them.
    const fx = selecting({
      files: ['tests/a.test.js'],
      commands: [
        { id: 'css-lint', packageScript: 'css:lint', passBaseRef: false, resourceClass: 'standard', selectedBy: ['css-contract'] },
        { id: 'css-tokens', packageScript: 'css:tokens', passBaseRef: true, resourceClass: 'standard', selectedBy: ['css-contract'] },
      ],
      scripts: { 'css:lint': marking('css-lint'), 'css:tokens': marking('css-tokens') },
    });
    try {
      const report = await fx.report();
      assert.equal(report.ok, true, report.reason);
      assert.equal(report.selection.commands, 2);
      const gates = report.extra_gates.filter((gate) => gate.source === 'selection');
      assert.deepEqual(gates.map((gate) => gate.name), ['css:lint', 'css:tokens'], 'in the order the selector gave');
      assert.ok(gates.every((gate) => gate.ok && gate.ran));
      assert.ok(gates.every((gate) => typeof gate.duration_ms === 'number'));
      // `--base-ref` where the selection said so, and nowhere else: a gate that
      // is differential in itself would otherwise measure the wrong two trees.
      // And it is the base *commit* the round resolved after its fetch, not
      // the ref: `origin/main` is shared with every other worktree's fetch
      // and moves under a round minutes into its suite (memoro #13032,
      // 2026-10-08: three rounds red on "does not include moving base").
      assert.equal(fx.mark('css-lint'), '');
      assert.equal(fx.mark('css-tokens'), '--base-ref base1111');
      assert.equal(gates[1].command, 'npm run css:tokens -- --base-ref base1111');
      // And the verdict counts them. What each one cost is `--json`'s since
      // 2026-08-31 — a green round says what ran, not how each part of it did.
      const lines = gateLines(report).join('\n');
      assert.match(lines, /and 2 command gates/u);
      assert.doesNotMatch(lines, /passed in/u);
    } finally { fx.cleanup(); }
  });

  it('a command gate exiting with its declared unavailable code is reported unavailable, not red', async () => {
    // memoro #13803: `sql:reference:postgres` without Docker exits 69 and the
    // selector marks it `allowUnavailable`. The same exit from a gate that did
    // not declare it is still red.
    const fx = selecting({
      files: ['tests/a.test.js'],
      commands: [
        { id: 'pg', packageScript: 'sql:reference:postgres', passBaseRef: false, resourceClass: 'heavy', selectedBy: ['pg'], allowUnavailable: true, unavailableExitCode: 69 },
        { id: 'css-lint', packageScript: 'css:lint', passBaseRef: false, resourceClass: 'standard', selectedBy: ['css-contract'] },
      ],
      scripts: { 'sql:reference:postgres': marking('pg', 69), 'css:lint': marking('css-lint') },
    });
    try {
      const report = await fx.report();
      assert.equal(report.ok, true, report.reason);
      const gates = report.extra_gates.filter((gate) => gate.source === 'selection');
      assert.deepEqual(gates.map((gate) => [gate.name, gate.ok, Boolean(gate.unavailable)]), [
        ['sql:reference:postgres', true, true], ['css:lint', true, false],
      ]);
    } finally { fx.cleanup(); }

    const undeclared = selecting({
      files: ['tests/a.test.js'],
      commands: [{ id: 'pg', packageScript: 'sql:reference:postgres', passBaseRef: false, resourceClass: 'heavy', selectedBy: ['pg'] }],
      scripts: { 'sql:reference:postgres': marking('pg', 69) },
    });
    try {
      const report = await undeclared.report();
      assert.equal(report.stopped_at, 'selected-gate');
      assert.match(report.reason, /sql:reference:postgres \(exit 69\)/u);
    } finally { undeclared.cleanup(); }
  });

  /** A docker fake that records each call, and answers `ensure` with `answer`. */
  function fakeDocker(answer = { ok: true, started: true, lease: '/l/1.json' }) {
    const calls = [];
    return {
      calls,
      ensure: async (o) => { calls.push(['ensure', o]); return answer; },
      release: (path) => { calls.push(['release', path]); return true; },
    };
  }

  it('a command gate that needs docker gets the runtime, the labels and its lease back', async () => {
    // memoro's selector says `needs: ['docker']`: the round starts the runtime for
    // itself, labels what the gate starts, and gives the lease back when it ends.
    const docker = fakeDocker();
    const fx = selecting({
      files: ['tests/a.test.js'],
      commands: [
        { id: 'pg', packageScript: 'sql:reference:postgres', passBaseRef: false, resourceClass: 'heavy', selectedBy: ['pg'], allowUnavailable: true, unavailableExitCode: 69, needs: ['docker'] },
        { id: 'css-lint', packageScript: 'css:lint', passBaseRef: false, resourceClass: 'standard', selectedBy: ['css-contract'] },
      ],
      scripts: {
        'sql:reference:postgres': 'sh -c \'printf "%s %s %s" "$MC_DOCKER_HOLDER" "$MC_DOCKER_RUN" "$MC_DOCKER_REPO" > "$GATE_MARKS/pg"\' sh',
        'css:lint': 'sh -c \'printf "%s" "${MC_DOCKER_HOLDER:-none}" > "$GATE_MARKS/css-lint"\' sh',
      },
    });
    try {
      const report = await fx.report({ docker, holderPid: 4321 });
      assert.equal(report.ok, true, report.reason);
      assert.deepEqual(docker.calls, [
        ['ensure', { pid: 4321, run: 'merge #7', repo: 'repo', root: fx.mcHome }],
        ['release', '/l/1.json'],
      ]);
      assert.equal(fx.mark('pg'), '4321 merge #7 repo');
      assert.equal(fx.mark('css-lint'), 'none');
      assert.equal(report.extra_gates.find((gate) => gate.name === 'sql:reference:postgres').docker, 'started');
    } finally { fx.cleanup(); }
  });

  it('a runtime that cannot start makes a gate that may be unavailable unavailable, and does not run it', async () => {
    const docker = fakeDocker({ ok: false, started: true, waited_ms: 1, server: null, lease: null, reason: 'orbctl start failed: boom' });
    const fx = selecting({
      files: ['tests/a.test.js'],
      commands: [
        { id: 'pg', packageScript: 'sql:reference:postgres', passBaseRef: false, resourceClass: 'heavy', selectedBy: ['pg'], allowUnavailable: true, unavailableExitCode: 69, needs: ['docker'] },
      ],
      scripts: { 'sql:reference:postgres': marking('pg', 69) },
    });
    try {
      const report = await fx.report({ docker, holderPid: 4321 });
      assert.equal(report.ok, true, report.reason);
      assert.equal(fx.mark('pg'), null, 'the gate ran with no runtime');
      assert.deepEqual(docker.calls.map(([name]) => name), ['ensure']);
      const gate = report.extra_gates.find((one) => one.name === 'sql:reference:postgres');
      assert.equal(gate.unavailable, true);
      assert.equal(gate.ran, false);
      assert.equal(gate.exit_code, 69);
      assert.match(gate.output, /docker could not be started: orbctl start failed: boom/u);
    } finally { fx.cleanup(); }
  });

  it('the same failure from a gate that did not declare unavailable is red', async () => {
    const docker = fakeDocker({ ok: false, started: false, waited_ms: 1, server: null, lease: null, reason: 'orbctl start failed: boom' });
    const fx = selecting({
      files: ['tests/a.test.js'],
      commands: [
        { id: 'pg', packageScript: 'sql:reference:postgres', passBaseRef: false, resourceClass: 'heavy', selectedBy: ['pg'], needs: ['docker'] },
      ],
      scripts: { 'sql:reference:postgres': marking('pg', 69) },
    });
    try {
      const report = await fx.report({ docker, holderPid: 4321 });
      assert.equal(report.stopped_at, 'selected-gate');
      assert.match(report.reason, /sql:reference:postgres \(exit 69\)/u);
      assert.equal(fx.mark('pg'), null, 'the gate ran with no runtime');
    } finally { fx.cleanup(); }
  });

  it('a selection without needs never asks for docker', async () => {
    const docker = fakeDocker();
    const fx = selecting({
      files: ['tests/a.test.js'],
      commands: [
        { id: 'pg', packageScript: 'sql:reference:postgres', passBaseRef: false, resourceClass: 'heavy', selectedBy: ['pg'], allowUnavailable: true, unavailableExitCode: 69 },
        { id: 'css-lint', packageScript: 'css:lint', passBaseRef: false, resourceClass: 'standard', selectedBy: ['css-contract'] },
      ],
      scripts: { 'sql:reference:postgres': marking('pg', 69), 'css:lint': marking('css-lint') },
    });
    try {
      const report = await fx.report({ docker, holderPid: 4321 });
      assert.equal(report.ok, true, report.reason);
      assert.deepEqual(docker.calls, []);
      assert.equal(fx.mark('css-lint'), '');
    } finally { fx.cleanup(); }
  });

  it('a command gate that fails is red, and the gates after it still run', async () => {
    // ci.mjs wrote the reason down where it makes the same choice about tests:
    // while anything else is red, a skipped command gate hides every contract
    // regression it would have caught.
    const fx = selecting({
      files: ['tests/a.test.js'],
      commands: [
        { id: 'i18n-contract', packageScript: 'i18n:contract', passBaseRef: false, resourceClass: 'standard', selectedBy: ['i18n'] },
        { id: 'css-lint', packageScript: 'css:lint', passBaseRef: false, resourceClass: 'standard', selectedBy: ['css-contract'] },
      ],
      scripts: { 'i18n:contract': marking('i18n', 3), 'css:lint': marking('css-lint') },
    });
    try {
      const report = await fx.report();
      assert.equal(report.ok, false);
      assert.equal(report.stopped_at, 'selected-gate');
      assert.equal(report.verdict, 'red');
      assert.match(report.reason, /i18n:contract \(exit 3\)/u);
      // The one after it ran anyway, and is reported.
      assert.equal(fx.mark('css-lint'), '');
      const gates = report.extra_gates.filter((gate) => gate.source === 'selection');
      assert.deepEqual(gates.map((gate) => gate.ok), [false, true]);
      // The verdict names the one that failed. The one that passed is in the
      // report and in `--json`, and not in a red verdict: a reader of one is
      // repairing, not auditing.
      const lines = gateLines(report).join('\n');
      assert.match(lines, /RED — 1 command gate failed:/u);
      assert.match(lines, /i18n:contract — exit 3 — npm run i18n:contract/u);
      assert.doesNotMatch(lines, /css:lint/u);
    } finally { fx.cleanup(); }
  });

  it('a round stopped before it measures anything starts no test, and ends gone', async () => {
    const fx = selecting({ files: ['tests/a.test.js'] });
    const controller = new AbortController();
    controller.abort(new Error('stop here'));
    try {
      const report = await fx.report({ signal: controller.signal });
      assert.equal(report.stopped_at, 'gone');
      assert.equal(report.reason, 'stop here');
      assert.equal(fx.runs.length, 0, 'the injected tests were never called');
    } finally { fx.cleanup(); }
  });

  it('a round stopped while its selected files run ends gone, not red', async () => {
    const fx = selecting({ files: ['tests/a.test.js'] });
    const controller = new AbortController();
    try {
      const report = await fx.report({
        signal: controller.signal,
        tests: async () => {
          controller.abort(new Error('merged on GitHub'));
          return { code: null, tap: '', aborted: true };
        },
      });
      assert.equal(report.stopped_at, 'gone');
      assert.equal(report.reason, 'merged on GitHub');
    } finally { fx.cleanup(); }
  });

  describe('command gates after the suite', () => {
    const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
    const twoGates = [
      { id: 'sql', packageScript: 'sql:pr-ci', passBaseRef: true, resourceClass: 'standard', selectedBy: ['sql'] },
      { id: 'css-lint', packageScript: 'css:lint', passBaseRef: false, resourceClass: 'standard', selectedBy: ['css-contract'] },
    ];
    /** A gate shell that takes `ms`, fails the scripts in `failing`, and records when each ran. */
    function stubShell({ ms = 150, failing = [] } = {}) {
      const ran = [];
      const run = async (command) => {
        const entry = { command, from: Date.now(), to: null };
        ran.push(entry);
        await wait(ms);
        entry.to = Date.now();
        const fails = failing.some((name) => command.includes(`npm run ${name}`));
        return { status: fails ? 2 : 0, stdout: '', stderr: fails ? 'contract broken' : '' };
      };
      return { ran, run };
    }

    it('starts no command gate before the suite run ended, and runs gates in selector order', async () => {
      const fx = selecting({ files: ['tests/a.test.js'], commands: twoGates });
      const spawns = [];
      let suiteEnded = false;
      let tick = 0;
      try {
        const report = await fx.report({
          clock: () => tick, monotonic: () => tick,
          tests: async () => {
            spawns.push('suite start');
            await new Promise(resolve => setImmediate(resolve));
            tick += 25;
            suiteEnded = true;
            spawns.push('suite end');
            return { code: 0, tap: tapWith([]) };
          },
          shell: async (command, { env }) => {
            spawns.push(command);
            assert.equal(suiteEnded, true, 'a command gate started before the suite run ended');
            assert.equal(env.MC_GATE_ROUND, 'merge');
            tick += 10;
            return { status: 0 };
          },
        });
        assert.equal(report.ok, true, report.reason);
        assert.deepEqual(spawns, ['suite start', 'suite end', 'npm run sql:pr-ci -- --base-ref base1111', 'npm run css:lint']);
        assert.equal(report.timings['selected gates'], 20);
        assert.equal(report.timings.gates_beside_suite_ms, undefined);
        const suite = report.intervals.find(one => one.step === 'suite');
        const gates = report.intervals.filter(one => one.step === 'selected gates');
        assert.ok(gates.every(one => one.start_ms >= suite.end_ms));
      } finally { fx.cleanup(); }
    });

    it('a failed gate after a green suite is selected-gate, naming every failure', async () => {
      const fx = selecting({ files: ['tests/a.test.js'], commands: twoGates });
      const gates = stubShell({ ms: 10, failing: ['sql:pr-ci', 'css:lint'] });
      try {
        const report = await fx.report({ shell: gates.run });
        assert.equal(report.ok, false);
        assert.equal(report.stopped_at, 'selected-gate');
        assert.match(report.reason, /2 command gates the selection chose failed: sql:pr-ci \(exit 2\) — contract broken, css:lint \(exit 2\) — contract broken/u);
        assert.deepEqual(report.extra_gates.map((gate) => gate.ok), [false, false]);
        // What failed is kept, not only the exit: the output's last lines, and the whole of it in a file.
        for (const gate of report.extra_gates) {
          assert.deepEqual(gate.failure.tests, []);
          assert.ok(gate.failure.tail.some((line) => line.includes('contract broken')), JSON.stringify(gate.failure));
          assert.match(readFileSync(gate.output_path, 'utf8'), /contract broken/u);
        }
      } finally { fx.cleanup(); }
    });

    // memoro#15149, 2026-11-10: test:browser-contracts exited 1, its spec
    // reporter's failing tests on stdout and a warning on stderr; the round kept
    // the warning and nothing of the failures.
    it('a failed gate keeps its spec reporter\'s failing tests, though stderr said something too', async () => {
      const fx = selecting({ files: ['tests/a.test.js'], commands: twoGates });
      const spec = [
        '▶ browser contracts', '  ✔ renders the shell (12ms)', '  ✖ the picker keeps focus (40ms)', '✖ browser contracts (60ms)',
        'ℹ tests 2', 'ℹ fail 1', '', '✖ failing tests:', '',
        'test at tests/browser/picker.test.js:31:3', '✖ the picker keeps focus (40ms)',
        '  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:', '', "  'body' !== 'input'", '',
        '      at TestContext.<anonymous> (tests/browser/picker.test.js:38:12)',
      ].join('\n');
      const shell = async (command) => (command.includes('npm run css:lint')
        ? { status: 1, stdout: spec, stderr: '(node:42) ExperimentalWarning: VM Modules is an experimental feature' }
        : { status: 0, stdout: '', stderr: '' });
      try {
        const report = await fx.report({ shell });
        assert.equal(report.stopped_at, 'selected-gate');
        assert.match(report.reason, /css:lint \(exit 1\) — red: the picker keeps focus \(40ms\)/u);
        const gate = report.extra_gates.find((one) => one.name === 'css:lint');
        assert.equal(gate.id, 'css-lint');
        assert.ok(gate.failure.spec.includes("  'body' !== 'input'"), gate.failure.spec.join('\n'));
        assert.ok(gate.failure.spec.includes('test at tests/browser/picker.test.js:31:3'));
        assert.deepEqual(gate.failure.tail, []);
        const whole = readFileSync(gate.output_path, 'utf8');
        assert.match(whole, /ExperimentalWarning/u);
        assert.match(whole, /✖ failing tests:/u);
      } finally { fx.cleanup(); }
    });

    it('a red suite followed by a failed gate is red, and the failed gate is still listed', async () => {
      const fx = selecting({ files: ['tests/a.test.js'], commands: twoGates, candidateRed: ['broken by the change'] });
      const gates = stubShell({ ms: 10, failing: ['css:lint'] });
      try {
        const report = await fx.report({ shell: gates.run });
        assert.equal(report.ok, false);
        assert.equal(report.stopped_at, 'red');
        assert.match(report.reason, /broken by the change/u);
        assert.match(report.reason, /broken by the change.* — and 1 command gate the selection chose failed: css:lint \(exit 2\) — contract broken$/u);
        assert.deepEqual(report.extra_gates.map((gate) => [gate.name, gate.ok]), [['sql:pr-ci', true], ['css:lint', false]]);
      } finally { fx.cleanup(); }
    });

    it('a gate shell that throws makes no green after a green suite', async () => {
      const fx = selecting({ files: ['tests/a.test.js'], commands: twoGates });
      let suiteDone = false;
      const tests = async ({ files: ran }) => {
        await wait(50);
        suiteDone = true;
        return { code: 0, tap: tapWith([], { tests: ran.length * 3 }) };
      };
      try {
        await assert.rejects(() => fx.report({ tests, shell: () => { throw new Error('spawn EAGAIN'); } }), /spawn EAGAIN/u);
        assert.equal(suiteDone, true, 'the round threw before the suite beside it had finished');
      } finally { fx.cleanup(); }
    });

    it('two halves that could not start report both reasons', async () => {
      const fx = selecting({ files: ['tests/a.test.js'], commands: twoGates });
      try {
        const report = await fx.report({
          tests: async () => ({ code: -1, tap: '', error: 'spawn node ENOENT' }),
          shell: async () => ({ status: null, stdout: '', stderr: 'spawn sh ENOENT' }),
        });
        assert.equal(report.ok, false);
        assert.equal(report.stopped_at, 'suite');
        assert.deepEqual(report.extra_gates.map((gate) => [gate.ran, gate.output]), [[false, 'spawn sh ENOENT'], [false, 'spawn sh ENOENT']]);
      } finally { fx.cleanup(); }
    });
  });

  it('a selector that names no commands is not a fault, and one that cannot be read is', async () => {
    const none = selecting({ files: ['tests/a.test.js'] });
    try {
      const report = await none.report();
      assert.equal(report.ok, true, report.reason);
      assert.equal(report.selection.commands, 0);
      assert.deepEqual(report.extra_gates, []);
    } finally { none.cleanup(); }

    // A `commands` that is not a list is the same kind of unreadable as a
    // missing `files`: fewer gates than the repository asked for is the
    // silence this reading exists to end.
    const unreadable = selecting({ files: ['tests/a.test.js'], commands: 'all of them' });
    try {
      const report = await unreadable.report();
      assert.equal(report.ok, false);
      assert.equal(report.stopped_at, 'selection');
      assert.match(report.reason, /`commands` field that is not a list/u);
    } finally { unreadable.cleanup(); }

    // And a command with nothing to run under it.
    const nameless = selecting({ files: ['tests/a.test.js'], commands: [{ id: 'x', passBaseRef: false }] });
    try {
      const report = await nameless.report();
      assert.equal(report.ok, false);
      assert.equal(report.stopped_at, 'selection');
      assert.match(report.reason, /no packageScript/u);
    } finally { nameless.cleanup(); }
  });

  it('a selection that cannot be read stops the round instead of measuring nothing', async () => {
    const fx = selecting({ files: [] });
    try {
      const report = await fx.report();
      assert.equal(report.ok, false);
      assert.equal(report.stopped_at, 'selection');
      assert.match(report.reason, /no test files/u);
    } finally { fx.cleanup(); }
  });

  /**
   * `mc test <repo> --full` — the one reading here that is about the code rather
   * than about a change.
   *
   * It exists because the differential round used to answer "is main red?" as a
   * side effect of every measurement, and the 2026-08-31 ruling took that away.
   * The state of main is still a real question; it is now asked for, on one
   * tree, with the repository's own whole suite, and never scheduled.
   */
  describe('--full runs the whole suite on one tree', () => {
    it('ignores the selector, runs the repository\'s own suite, and names its red', async () => {
      const fx = selecting({ files: ['tests/a.test.js'], full: true, candidateRed: ['main is red here'] });
      try {
        const report = await fx.report();
        assert.equal(report.full, true);
        assert.equal(report.selection, null, 'a --full round selects nothing');
        assert.equal(fx.runs.length, 0, 'the selected-file runner was used');
        assert.deepEqual(fx.suites.map((cwd) => cwd.split('/').pop()), ['candidate'], 'one tree');
        // The repository's own declared whole suite, not `npm test` read off
        // its manifest. That inference is what ran 6 of memoro's 2,018 files
        // and summarised them as everything (2026-09-02).
        assert.equal(report.command, 'npm run test:full');
        assert.deepEqual(fx.suiteCommands, ['npm run test:full'], 'the declared command reached the runner');
        assert.deepEqual(report.full_suite, { command: 'npm run test:full', source: 'declared' });
        assert.equal(report.stopped_at, 'red');
        assert.deepEqual(report.candidate.red, ['main is red here']);
        assert.equal(report.candidate.is, 'base-branch-as-fetched');
      } finally { fx.cleanup(); }
    });

    it('with no pull request it measures the branch origin calls its default', async () => {
      const fx = selecting({ files: ['tests/a.test.js'], full: true });
      try {
        const report = await fx.report();
        assert.equal(report.ok, true, report.reason);
        assert.equal(report.pr.number, null, 'there is no pull request to name');
        assert.deepEqual(report.base, { ref: 'origin/main', commit: 'base1111' });
        assert.equal(report.pr_tests, null, 'and no diff of its own to prove');
        assert.match(verdictHeadline(report), /over the whole suite, asked for by --full/u);
        assert.match(gateLines(report).join('\n'), /the whole suite/u);
      } finally { fx.cleanup(); }
    });

    /**
     * The shape the bug had, asserted from the outside.
     *
     * `--full` used to turn the selector off and fall to `npm test`, read off
     * `package.json`. For memoro that is `node scripts/testing/ci.mjs` — the
     * diff-selector — and a `--full` round has no diff, so it measured
     * origin/main against origin/main, ran the 6 mandatory-core files of
     * 2,018, and reported them as the whole suite. Nothing about that round
     * looked wrong: it said `full: true` while it did it.
     *
     * So the stop is the assertion, not the repair. A repository that
     * declares a selector has said that its `npm test` narrows; mc has
     * nothing honest to run for `--full` until it says what does not.
     */
    it('a declaration with a selector and no suite stops --full instead of falling back', async () => {
      const fx = selecting({ files: ['tests/a.test.js'], full: true, suiteCommand: null });
      try {
        const report = await fx.report();
        assert.equal(report.ok, false);
        assert.equal(report.stopped_at, 'suite');
        // Both fields named, because the reader has to know which one is
        // missing and which one made it necessary.
        assert.match(report.reason, /"select"/u);
        assert.match(report.reason, /"suite"/u);
        assert.match(report.reason, /will not fall back to npm test/u);
        // And where to write it: the repository's own file first, the
        // operator's table for a fact about this machine.
        assert.match(report.reason, /\.mc\/test\.json/u);
        assert.match(report.reason, /repo-gates\.json/u);
        assert.equal(fx.suites.length, 0, 'nothing was run — a stop, not a smaller measurement');
      } finally { fx.cleanup(); }
    });

    /**
     * The layer that keeps this out of a release. `suite` is read through the
     * same three files as `select` and `prepare`, so a machine-local
     * correction — a repository whose whole suite is a different command here
     * — does not wait for a version of mc.
     */
    it('the suite command is layered like the rest: the operator\'s table wins', async () => {
      const fx = selecting({ files: ['tests/a.test.js'], full: true, suiteCommand: 'npm run test:everything' });
      try {
        const report = await fx.report();
        assert.equal(report.ok, true, report.reason);
        assert.deepEqual(fx.suiteCommands, ['npm run test:everything']);
        assert.equal(report.declaration.suite, 'npm run test:everything');
        assert.match(verdictHeadline(report), /asked for by --full \(npm run test:everything\)/u);
      } finally { fx.cleanup(); }
    });

    /**
     * The reader's half. `npm run test:full` and `npm test` read the same and
     * differ by 2,015 files in memoro, so the report opens the manifest and
     * says what the script is — which is also why a repository that declares
     * `npm test` gets the exact line the report has always printed.
     */
    it('names the script behind an npm command, and a declared npm test reads as it always did', async () => {
      const fx = selecting({ files: ['tests/a.test.js'], full: true, suiteCommand: 'npm test' });
      try {
        const report = await fx.report();
        assert.equal(report.command, 'npm test  (node --test tests/)');
        // What ran is still the command, not the annotation.
        assert.deepEqual(fx.suiteCommands, ['npm test']);
        assert.deepEqual(report.full_suite, { command: 'npm test', source: 'declared' });
      } finally { fx.cleanup(); }
    });

    it('a remote that does not say which branch is default is a stop, not a guess', async () => {
      const fx = selecting({ files: ['tests/a.test.js'], full: true });
      try {
        const report = await fx.report({
          git: (args, opts = {}) => (args[0] === 'symbolic-ref'
            ? { status: 1, stdout: '', stderr: 'not a symbolic ref' }
            : { status: 0, stdout: args[0] === 'rev-parse' ? 'x\n' : '', stderr: '' }),
        });
        assert.equal(report.ok, false);
        assert.equal(report.stopped_at, 'base');
        assert.match(report.reason, /origin does not say which branch is its default/u);
      } finally { fx.cleanup(); }
    });
  });

  /**
   * #12107 on 2026-09-25: red twice on three scanners #12106 had broken and
   * never run. The verdict stays red — main's red is not the round's question
   * — but the reason says whose red it is, and the round log gets the miss.
   */
  /**
   * A selector that learns from its runs needs somewhere to keep what it
   * learned, and the candidate is thrown away after every round. mc gives it a
   * directory per repository under its own home — read by every round, written
   * only by a whole-suite run of main as fetched.
   */
  it('the selector is told where its state is, and only a run of main may write it', () => {
    const home = mkdtempSync(join(tmpdir(), 'mc-selection-state-'));
    try {
      const readOnly = selectionState({ MC_SELECTION_STATE_WRITE: '1' }, { root: home, repoPath: '/w/memoro', writes: false });
      assert.ok(readOnly.MC_SELECTION_STATE.startsWith(join(home, 'selection', 'memoro-')));
      assert.ok(existsSync(readOnly.MC_SELECTION_STATE), 'the directory is there before the selector asks for it');
      assert.equal(readOnly.MC_SELECTION_STATE_WRITE, undefined, 'an inherited write flag must not survive a round about a change');
      assert.equal(selectionState({}, { root: home, repoPath: '/w/memoro', writes: true }).MC_SELECTION_STATE_WRITE, '1');
    } finally { rmSync(home, { recursive: true, force: true }); }
  });

  describe('standing main evidence and candidate retry policy', () => {
    const scanner = 'tests/scan.test.js';
    const own = 'tests/own.test.js';
    /** TAP with a located failure in each of `files`, the way node writes it. */
    function located(files, error = []) {
      const lines = ['TAP version 13'];
      files.forEach((file, index) => {
        lines.push(`not ok ${index + 1} - a test in ${file}`, '  ---', `  location: '/somewhere/candidate/${file}:3:1'`);
        if (error.length) lines.push('  error: |-', ...error.map((line) => `    ${line}`));
        lines.push('  ...');
      });
      lines.push(`1..${files.length}`, '# tests 4', `# pass ${4 - files.length}`, `# fail ${files.length}`);
      return lines.join('\n');
    }
    // main's first parents, newest first: base1111 is the landing that broke
    // the scanner, and the one before it was green.
    const history = ['base1111full', 'good0000full'];
    // `round`, when given, is what the round's own run finds red; every run
    // after it reads `redAt` — the files alone, on the base or the candidate
    // (`cand2222`, what the fixture's `rev-parse HEAD` names). `touched` is
    // what the pull request's diff against the base lists.
    function onMain({ redAt, round = null, touched = [], error = [] }) {
      let at = 'candidate';
      let first = true;
      const gitAlso = (args) => {
        if (args[0] === 'checkout') { [at] = args.slice(-1); if (at === 'cand2222' || at === 'abc1234') at = 'candidate'; return { status: 0, stdout: '', stderr: '' }; }
        if (args[0] === 'diff') return { status: 0, stdout: touched.map((file) => `${file}\n`).join(''), stderr: '' };
        if (args[0] === 'rev-list') return { status: 0, stdout: `${history.join('\n')}\n`, stderr: '' };
        if (args[0] === 'cat-file') return { status: 0, stdout: '', stderr: '' };
        if (args[0] === 'log') return { status: 0, stdout: 'suggestion-is-a-record 2: the row\'s own verbs (#12106)\n', stderr: '' };
        if (args[0] === 'rev-parse' && args[1] === 'origin/main') return { status: 0, stdout: 'base1111full\n', stderr: '' };
        return undefined;
      };
      const tests = ({ files: ran }) => {
        const now = first && round ? round : (redAt[at] || []);
        first = false;
        const red = now.filter((file) => ran.includes(file));
        return Promise.resolve({ code: red.length ? 1 : 0, tap: located(red, error) });
      };
      return { gitAlso, tests };
    }

    // A real deep-equality diff: the first six nonblank lines are all a
    // display summary keeps, so a second difference further down is only in
    // the whole diagnostic.
    const prefix = ['Expected values to be strictly deep-equal:', '+ actual - expected', '  {',
      "+   a: 'existing regression',", "-   a: 'expected',", "    b: 'stable',"];
    const onCandidate = [...prefix, "+   z: 'new regression',", "-   z: 'expected',", '  }'];
    const onBase = [...prefix, "    z: 'expected',", '  }'];

    /** Main evidence from a measured landing, using the real parsed diagnostic. */
    function cached(fx, { commit = 'base1111full', files = [scanner], name = null, error = onCandidate, legacy = false, covered = files, green = false } = {}) {
      const parsed = redTests(located(files, error), files)
        .map((test) => ({ ...test, name: name || test.name }))
        .map(({ diagnostic, ...test }) => (legacy ? test : { ...test, diagnostic }));
      recordMainRed({ root: fx.mcHome, repo: 'repo', commit, covered, from: 'landing', result: {
        totals: { finished: true }, red_files: green ? [] : files, red_tests: green ? [] : parsed,
      } });
    }

    it('a completed main-only round records evidence without running another tree', async () => {
      const fx = selecting({ files: [scanner], full: true });
      try {
        const report = await fx.report({ suite: async ({ cwd }) => ({ code: 1, tap: located([scanner]).replaceAll('/somewhere/candidate', cwd), tests: [{ file: scanner }, { file: 'tests/green.test.js' }] }) });
        assert.equal(report.ok, false);
        const proof = readMainRed({ root: fx.mcHome, repo: 'repo', baseCommit: report.base.commit, files: [scanner] });
        assert.equal(proof.cached, true);
        assert.deepEqual(proof.red_on_main, [scanner]);
        assert.equal(proof.from, 'full');
        assert.equal(proof.inherited_from, null);
        assert.equal(readMainRed({ root: fx.mcHome, repo: 'repo', baseCommit: report.base.commit, files: ['tests/green.test.js'] }).states['tests/green.test.js'].state, 'covered_green');
      } finally { fx.cleanup(); }
    });

    // Martin, 2026-11-10: the merge judges the pull request against main. A red
    // the standing evidence does not excuse, in files the change leaves alone,
    // is run once alone at the base in a worktree of its own (`redAtBase`) —
    // never on the candidate's checkout, and never a history walk.
    for (const kind of ['not_covered', 'covered_green', 'stale', 'new failure', 'new diagnostic', 'legacy evidence', 'touched covered_red', 'matching covered_red']) {
      it(`standing main evidence is ${kind}: at most one run at the base, no history walk`, async () => {
        const { gitAlso, tests } = onMain({
          redAt: { candidate: [scanner] }, touched: kind === 'touched covered_red' ? [scanner] : [], error: onCandidate,
        });
        const calls = [];
        const fx = selecting({ files: [scanner], gitAlso: (args, options) => {
          calls.push(args); return gitAlso(args, options);
        } });
        let runs = 0;
        try {
          if (kind !== 'not_covered') cached(fx, {
            commit: kind === 'stale' ? 'old-main' : 'base1111full',
            name: kind === 'new failure' ? 'another failure' : null,
            // Differs only after the sixth nonblank line: same display lines.
            error: kind === 'new diagnostic' ? onBase : onCandidate,
            // Written before the whole diagnostic was kept: never an exemption.
            legacy: kind === 'legacy evidence',
            green: kind === 'covered_green',
          });
          if (kind === 'new diagnostic') {
            const [base] = redTests(located([scanner], onBase), [scanner]);
            const [candidate] = redTests(located([scanner], onCandidate), [scanner]);
            assert.deepEqual(base.error, candidate.error, 'the display lines alone cannot tell them apart');
          }
          const report = await fx.report({ tests: (args) => { runs++; return tests(args); } });
          assert.equal(report.ok, kind === 'matching covered_red', report.reason);
          assert.equal(runs, 1, 'the candidate checkout runs the red test once and is never moved');
          assert.deepEqual(calls.filter(args => ['checkout', 'rev-list', 'log'].includes(args[0])), [
            ['checkout', '--detach', 'abc1234'],
          ]);
          // Excused by standing evidence, or touched by the change: the base is not asked.
          const asked = !['touched covered_red', 'matching covered_red'].includes(kind);
          assert.deepEqual(fx.baseRuns, asked ? [{ base: report.base.commit, files: [scanner] }] : []);
          assert.equal(report.timings['main red'] !== undefined, asked);
          assert.equal(report.main_repair, null);
          if (kind === 'covered_green') assert.ok(report.reason.includes(`green on main at base1111full`), report.reason);
          if (kind === 'not_covered') assert.match(report.reason, /not_covered: .*unknown on main/u);
          if (kind === 'matching covered_red') assert.deepEqual(report.main_red_files, [scanner]);
          else assert.equal(report.main_red_files, null);
        } finally { fx.cleanup(); }
      });
    }

    it('a red the base has by the same names is main\'s: the round goes on and asks for main\'s repair', async () => {
      const { gitAlso, tests } = onMain({ redAt: { candidate: [scanner] }, touched: [], error: onCandidate });
      const fx = selecting({ files: [scanner], gitAlso });
      try {
        const [red] = redTests(located([scanner], onCandidate), [scanner]);
        const report = await fx.report({ tests, redAtBase: async ({ base, files }) => {
          fx.baseRuns.push({ base, files });
          return { ok: true, red: new Map([[scanner, [red.name]]]), present: files };
        } });
        assert.equal(report.ok, true, report.reason);
        assert.deepEqual(report.main_red_files, [scanner]);
        assert.deepEqual(fx.baseRuns, [{ base: report.base.commit, files: [scanner] }]);
        assert.equal(report.main_repair.base, report.base.commit);
        assert.deepEqual(report.main_repair.files, [scanner]);
        assert.deepEqual(report.main_repair.tests.map((test) => [test.file, test.name]), [[scanner, red.name]]);
        assert.deepEqual(report.main_red.red_on_main, [scanner]);
      } finally { fx.cleanup(); }
    });

    for (const [kind, answer] of [
      ['red at the base by another name', (files) => ({ ok: true, red: new Map([[files[0], ['another test']]]), present: files })],
      ['green at the base', (files) => ({ ok: true, red: new Map(), present: files })],
      ['absent at the base', () => ({ ok: true, red: new Map(), present: [] })],
      ['a base run that did not finish', () => ({ ok: false, reason: 'the run at base111 did not finish' })],
    ]) {
      it(`${kind}: the change's red, and no repair is asked for`, async () => {
        const { gitAlso, tests } = onMain({ redAt: { candidate: [scanner] }, touched: [], error: onCandidate });
        const fx = selecting({ files: [scanner], gitAlso });
        try {
          const report = await fx.report({ tests, redAtBase: async ({ files }) => answer(files) });
          assert.equal(report.ok, false);
          assert.equal(report.stopped_at, 'red');
          assert.equal(report.main_red_files, null);
          assert.equal(report.main_repair, null);
        } finally { fx.cleanup(); }
      });
    }

    it('testLanes: the free cores, between 2 and cores - 1, or MC_TEST_LANES', () => {
      assert.equal(testLanes({ cores: 8, load: 0, env: {} }), 7);
      assert.equal(testLanes({ cores: 8, load: 3.4, env: {} }), 4);
      assert.equal(testLanes({ cores: 8, load: 40, env: {} }), 2);
      assert.equal(testLanes({ cores: 2, load: 9, env: {} }), 1);
      assert.equal(testLanes({ cores: 8, load: 40, env: { MC_TEST_LANES: '5' } }), 5);
    });

    it('testLanes: a merge, check or full round takes at least four, never more than cores - 1; MC_TEST_LANES still wins', () => {
      assert.equal(testLanes({ cores: 8, load: 12, env: {}, mode: 'merge' }), 4);
      assert.equal(testLanes({ cores: 8, load: 12, env: {}, mode: 'check' }), 4);
      assert.equal(testLanes({ cores: 8, load: 12, env: {}, mode: 'full' }), 4);
      assert.equal(testLanes({ cores: 8, load: 0, env: {}, mode: 'merge' }), 7);
      assert.equal(testLanes({ cores: 4, load: 12, env: {}, mode: 'merge' }), 3);
      assert.equal(testLanes({ cores: 8, load: 12, env: { MC_TEST_LANES: '2' }, mode: 'merge' }), 2);
      assert.equal(testLanes({ cores: 8, load: 12, env: {}, mode: 'session-gate' }), 2);
    });

    it('a round names the lanes its tests run at and the load they were answered at', async () => {
      const { gitAlso, tests } = onMain({ redAt: {} });
      const fx = selecting({ files: [own], gitAlso });
      try {
        const report = await fx.report({ tests });
        assert.equal(typeof report.load, 'number');
        assert.equal(report.lanes, testLanes({ load: report.load, mode: 'merge' }));
      } finally { fx.cleanup(); }
    });

    /**
     * Ruling 44 § 5: the JSC start-up budget, `sql:pr-ci`, dead-CSS and
     * build-bundle flipped red-then-green with no change, and neither
     * `file-killed` nor `red-under-load` caught them. What the declaration
     * names `retry_once` is run once more alone before it is red.
     */
    describe('a declared timing test gets one more run alone (retry_once)', () => {
      it('a test over the 1 s indicator but under the stall guard is not red: the round is green and the report names it slow', async () => {
        const fx = selecting({ files: [own], measured: [
          { file: own, name: 'slow but passing', line: 3, seconds: 1.4, failed: false, timeout: null },
          { file: own, name: 'quick', line: 9, seconds: 0.2, failed: false, timeout: null },
        ] });
        try {
          const report = await fx.report();
          assert.equal(report.ok, true, report.reason);
          assert.equal(report.stopped_at, null);
          assert.equal(report.verdict, 'green');
          assert.equal(report.too_slow, undefined);
          assert.deepEqual(report.slow_tests, [{ file: own, name: 'slow but passing', seconds: 1.4 }]);
          const lines = gateLines(report);
          assert.doesNotMatch(lines[0], /RED/u);
          assert.ok(lines.includes(`mc: slow ${own} › slow but passing — 1.400 s`), lines.join('\n'));
          assert.ok(!lines.some((line) => /quick/u.test(line)));
        } finally { fx.cleanup(); }
      });

      it('red only in a retry_once file that passes alone: it goes on, green, and the flip is in the round\'s record', async () => {
        const { gitAlso, tests } = onMain({ redAt: {}, round: [scanner] });
        const fx = selecting({ files: [own, scanner], gitAlso, retryOnce: { files: [scanner] } });
        const said = [];
        const probed = [];
        try {
          const report = await fx.report({
            tests, onProgress: (line) => said.push(line),
            readMainEvidence: async (args) => { probed.push(args); return { red_on_main: [], breaks: [] }; },
          });
          assert.equal(report.verdict, 'green', report.reason);
          assert.deepEqual(report.flipped, { files: [scanner], names: [`a test in ${scanner}`] });
          assert.deepEqual(report.candidate.red, [], 'a flip is not counted as the candidate\'s red');
          assert.deepEqual(probed, [], 'a flip is not asked of the base');
          assert.ok(said.includes(`red only in ${scanner}, declared retry_once — running it once more alone`));
          assert.ok(said.includes(`green alone — ${scanner} flipped under load, not this round's red`));
          assert.deepEqual(report.pr_tests.files, [], 'the round went on to the pull request\'s own tests');

          recordRound(report, { root: fx.mcHome });
          const line = JSON.parse(readFileSync(join(fx.mcHome, 'gate-rounds.jsonl'), 'utf8').trim().split('\n').at(-1));
          assert.deepEqual(line.flipped, { files: [scanner], names: [`a test in ${scanner}`] });
        } finally { fx.cleanup(); }
      });

      it('red in a retry_once file that stays red alone: red as today, and that run is the sample alone', async () => {
        const { gitAlso, tests } = onMain({ redAt: { candidate: [scanner] } });
        const fx = selecting({ files: [own, scanner], gitAlso, retryOnce: { files: [scanner] } });
        const said = [];
        try {
          const report = await fx.report({ tests, onProgress: (line) => said.push(line) });
          assert.equal(report.stopped_at, 'red');
          assert.equal(report.verdict, 'red');
          assert.equal(report.flipped, null);
          assert.equal(report.reason, `1 test red: a test in ${scanner} — not_covered: ${scanner} — unknown on main at base1111full`);
          assert.deepEqual(report.head_alone, { red: [scanner] });
          assert.ok(said.includes(`red again alone: ${scanner}`));
        } finally { fx.cleanup(); }
      });

      it('a red outside the list, beside one in it, is red as today and nothing is retried', async () => {
        const { gitAlso, tests } = onMain({ redAt: { candidate: [own, scanner] } });
        const fx = selecting({ files: [own, scanner], gitAlso, retryOnce: { files: [scanner] } });
        const said = [];
        try {
          const report = await fx.report({ tests, onProgress: (line) => said.push(line) });
          assert.equal(report.stopped_at, 'red');
          assert.equal(report.flipped, null);
          assert.match(report.reason, /^2 tests red/u);
          assert.ok(!said.some((line) => /retry_once/u.test(line)), said.join('\n'));
        } finally { fx.cleanup(); }
      });

      /** A shell where each named gate fails the first `fails[name]` times it runs. */
      function flippingShell(fails) {
        const ran = [];
        const run = async (command) => {
          ran.push(command);
          const name = Object.keys(fails).find((one) => command.includes(`npm run ${one}`));
          const failing = name && fails[name] > 0;
          if (failing) fails[name] -= 1;
          return { status: failing ? 1 : 0, stdout: '', stderr: failing ? 'head does not include moving base' : '' };
        };
        return { ran, run };
      }
      const sqlGate = [{ id: 'sql-pr-ci', packageScript: 'sql:pr-ci', passBaseRef: true }];

      it('a retry_once command gate that fails and then passes alone: it goes on, green, with the flip recorded', async () => {
        const fx = selecting({ files: [own], commands: sqlGate, retryOnce: { gates: ['sql:pr-ci'] } });
        const gates = flippingShell({ 'sql:pr-ci': 1 });
        try {
          const report = await fx.report({ shell: gates.run });
          assert.equal(report.verdict, 'green', report.reason);
          assert.deepEqual(report.flipped, { gates: ['sql:pr-ci'] });
          assert.equal(gates.ran.length, 2);
          assert.equal(gates.ran[1], 'npm run sql:pr-ci -- --base-ref base1111');
          assert.equal(report.extra_gates[0].ok, false, 'the first run is listed as it was');
          assert.equal(report.extra_gates[0].retry.ok, true);
          assert.ok(report.timings['retry once'] >= 0);
        } finally { fx.cleanup(); }
      });

      it('a retry_once command gate that fails again is selected-gate as today, and an undeclared one is not retried', async () => {
        const stays = selecting({ files: [own], commands: sqlGate, retryOnce: { gates: ['sql:pr-ci'] } });
        const undeclared = selecting({ files: [own], commands: sqlGate, retryOnce: { gates: ['css:lint'] } });
        try {
          const twice = flippingShell({ 'sql:pr-ci': 2 });
          const red = await stays.report({ shell: twice.run });
          assert.equal(red.stopped_at, 'selected-gate');
          assert.equal(red.flipped, null);
          assert.equal(twice.ran.length, 2);
          assert.equal(red.extra_gates[0].retry.ok, false);

          const once = flippingShell({ 'sql:pr-ci': 1 });
          const plain = await undeclared.report({ shell: once.run });
          assert.equal(plain.stopped_at, 'selected-gate');
          assert.equal(once.ran.length, 1, 'a gate outside the list runs once');
        } finally { stays.cleanup(); undeclared.cleanup(); }
      });
    });

    /** Node 24.10 hookFailed suite: a timeout or a thrown error cancels its children. */
    function hookTimedOut(file, { failing = false, message = 'failed running before hook' } = {}) {
      const at = (line) => `      location: '/somewhere/candidate/${file}:${line}:3'`;
      const lines = ['TAP version 13', '# Subtest: bundle',
        '    # Subtest: one', '    not ok 1 - one', '      ---', "      type: 'test'", at(4), "      failureType: 'cancelledByParent'", '      ...',
        '    # Subtest: two', '    not ok 2 - two', '      ---', "      type: 'test'", at(5), "      failureType: 'cancelledByParent'", '      ...'];
      if (failing) lines.push('    # Subtest: three', '    not ok 3 - three', '      ---', "      type: 'test'", at(6), "      failureType: 'testCodeFailure'", '      ...');
      lines.push('    1..2', 'not ok 1 - bundle', '  ---', "  type: 'suite'", `  location: '/somewhere/candidate/${file}:2:1'`,
        "  failureType: 'hookFailed'", `  error: '${message}'`, '  ...', '1..1',
        `# tests ${failing ? 3 : 2}`, '# pass 0', `# fail ${failing ? 1 : 0}`, '# cancelled 2');
      return lines.join('\n');
    }

    it('a timeout-cancelled hook file green alone is green, without a main replay', async () => {
      const fx = selecting({ files: [scanner, own] });
      const runs = [];
      try {
        const report = await fx.report({ tests: async options => {
          runs.push(options);
          return { code: runs.length === 1 ? 1 : 0, tap: runs.length === 1 ? hookTimedOut(scanner) : tapWith([]) };
        } });
        assert.equal(report.verdict, 'green', report.reason);
        assert.deepEqual(report.unmeasured.files, [scanner]);
        assert.deepEqual(report.alone.files.map(row => [row.file, row.outcome]), [[scanner, 'passed']]);
        assert.equal(runs[1].env.MC_TEST_LANES, '1');
        assert.equal(runs[1].lanes, 1);
        assert.deepEqual(report.alone.files[0].argv.filter(arg => arg.startsWith('--test-timeout')), ['--test-timeout=600000']);
        // No clock bounds a round's runs: one that still progresses goes to its end (Martin, 2026-12-06).
        assert.deepEqual(runs.map(options => options.timeoutMs), [null, null]);
      } finally { fx.cleanup(); }
    });

    it('a thrown hook is red with its message, not an unmeasured hook timeout', async () => {
      const fx = selecting({ files: [scanner], candidateTap: hookTimedOut(scanner).replace('failed running before hook', 'seed exploded') });
      try {
        const report = await fx.report();
        assert.equal(report.stopped_at, 'red');
        assert.match(report.reason, /seed exploded/u);
        assert.deepEqual(report.unmeasured.files, []);
        assert.deepEqual(report.alone.files, []);
      } finally { fx.cleanup(); }
    });

    for (const outcome of ['passed', 'assertion red', 'never ends']) {
      it(`a stall-cut test ${outcome} alone uses one lane and the 600 s limit`, async () => {
        const file = 'tests/slow.test.js';
        const timeoutTap = ms => [
          'TAP version 13', '# Subtest: slow operation', 'not ok 1 - slow operation', '  ---',
          "  type: 'test'", `  location: '/somewhere/candidate/${file}:8:1'`,
          "  failureType: 'testTimeoutFailure'", `  error: 'test timed out after ${ms}ms'`, '  ...',
          '1..1', '# tests 1', '# pass 0', '# fail 1',
        ].join('\n');
        const fx = selecting({ files: [file] });
        const tablePath = join(fx.mcHome, 'repo-gates.json');
        const table = JSON.parse(readFileSync(tablePath, 'utf8'));
        table.repo.pr_tests_flags = ['--import', './x.mjs', '--test-timeout', '30000', '--test-concurrency=4'];
        writeJson(tablePath, table);
        const work = join(fx.mcHome, 'work');
        const spawns = [];
        try {
          const report = await fx.report({ env: { ...process.env, MC_WORK_ROOT: work }, tests: async options => {
            spawns.push(options);
            if (spawns.length === 1) return { code: 1, tap: timeoutTap(30000) };
            const tap = outcome === 'passed' ? tapWith([]) : outcome === 'never ends' ? timeoutTap(600000)
              : timeoutTap(30000).replace('test timed out after 30000ms', 'expected 1, actual 2');
            return { code: outcome === 'passed' ? 0 : 1, tap, batches: [spawnedBatch(options)], tests: outcome === 'passed'
              ? [{ file, name: 'slow operation', seconds: 31, failed: false, timeout: null }] : [] };
          } });
          assert.equal(report.verdict, outcome === 'passed' ? 'green' : 'red', report.reason);
          assert.equal(spawns.length, 2, 'the interrupted test must run alone');
          assert.deepEqual(spawns[1].files, [file]);
          assert.equal(spawns[1].lanes, 1);
          assert.equal(spawns[1].env.MC_TEST_LANES, '1');
          assert.deepEqual(report.alone.files[0].argv.filter(arg => arg.startsWith('--test-timeout')), ['--test-timeout=600000']);
          assert.ok(report.alone.files[0].argv.includes('--test-concurrency=1'));
          assert.ok(report.alone.files[0].argv.includes('./x.mjs'), 'the declared loader remains');
          assert.deepEqual(report.alone.files[0].argv.filter(arg => arg.startsWith('--test-concurrency')), ['--test-concurrency=1']);
          assert.deepEqual(report.unmeasured.files, [file]);
          if (outcome === 'passed') assert.deepEqual(readTooSlow({ root: work, repo: 'repo' }).map(row => [row.file, row.name, row.where]), [[file, 'slow operation', '#7']]);
          if (outcome === 'never ends') assert.match(report.reason, /never ends: slow operation/u);
        } finally { fx.cleanup(); }
      });
    }

    it('a command gate that exited 124 and passed alone is green after own tests', async () => {
      const fx = selecting({ files: [own], commands: [{ packageScript: 'browser' }],
        gitAlso: args => args[0] === 'diff' ? { status: 0, stdout: `${own}\n`, stderr: '' } : undefined });
      let calls = 0;
      const spawns = [];
      try {
        const report = await fx.report({
          tests: async ({ files }) => { spawns.push(`files: ${files.join(', ')}`); return { code: 0, tap: tapWith([]) }; },
          shell: async () => { spawns.push(`gate ${++calls}`); return { status: calls === 1 ? 124 : 0 }; },
        });
        assert.equal(report.verdict, 'green', report.reason);
        assert.deepEqual(report.unmeasured.gates, ['browser']);
        assert.deepEqual(report.alone.gates.map(row => [row.name, row.outcome]), [['browser', 'passed']]);
        assert.deepEqual(spawns, [`files: ${own}`, 'gate 1', `files: ${own}`, 'gate 2'], 'the alone gate follows the suite, first gate and own tests');
        assert.equal(calls, 2);
      } finally { fx.cleanup(); }
    });

    it('a signalled command gate is measured alone in check mode', async () => {
      const fx = selecting({ files: [own], commands: [{ packageScript: 'browser' }] });
      const spawns = [];
      try {
        const report = await fx.report({ mode: 'check', shell: async (command, options) => {
          spawns.push({ command, mode: options.env.MC_GATE_ROUND });
          return spawns.length === 1 ? { status: null, signal: 'SIGTERM' } : { status: 0 };
        } });
        assert.equal(report.ok, true, report.reason);
        assert.deepEqual(spawns, [{ command: 'npm run browser', mode: 'check' }, { command: 'npm run browser', mode: 'check' }]);
        assert.equal(report.alone.gates[0].outcome, 'passed');
      } finally { fx.cleanup(); }
    });

    it('a thrown before hook is red with its message and diagnostic, not red-under-load', async () => {
      const fx = selecting({ files: [scanner, own] });
      const message = "No dev server database matches this tree’s 412 migrations";
      const tap = hookTimedOut(scanner, { message });
      const probed = [];
      try {
        const report = await fx.report({ tests: async () => ({ code: 1, tap }),
          readMainEvidence: async (args) => { probed.push(args.files); return { red_on_main: [], breaks: [] }; } });
        assert.equal(report.stopped_at, 'red');
        assert.equal(report.verdict, 'red');
        assert.equal(report.cancelled_files, undefined);
        assert.equal(report.under_load_files, undefined);
        assert.deepEqual(report.candidate.red_files, [scanner]);
        assert.deepEqual(report.candidate.red_tests, redTests(tap, [scanner]));
        assert.deepEqual(report.candidate.red_tests.map((test) => test.error), [['hook of bundle failed:', message]]);
        assert.equal(report.candidate.red_tests[0].diagnostic, createHash('sha256').update(JSON.stringify([message])).digest('hex'));
        assert.deepEqual(probed, [[scanner]], 'ordinary main-red evidence matching receives the hook failure');
        assert.ok(report.reason.includes(`${scanner}: before hook failed — ${message}`), report.reason);
      } finally { fx.cleanup(); }
    });

    for (const [label, message, passesAlone] of [
      ['thrown before hook', 'seed failed', false],
      ['timed-out before hook', 'failed running before hook', false],
      ['cancelled hook even after passing alone', 'failed running before hook', true],
    ]) it(`session gate: ${label} is RED and its receipt is not green`, async () => {
      const root = mkdtempSync(join(tmpdir(), 'mc-hook-session-'));
      const candidate = { repository: '/repo/.git', tree: 'c'.repeat(40), fingerprint: 'bytes' };
      let output = '';
      let receipt;
      let calls = 0;
      try {
        const result = await runSessionGate({ cwd: root, files: [scanner], gate: { root, repo: 'repo' },
          measurement: { repo: 'repo', run: 'hook', base: 'b'.repeat(40), candidate } }, {
          snapshot: () => candidate, record: () => {}, env: { PATH: process.env.PATH, MC_HOME: root, MC_WORK_ROOT: root },
          persist: (value) => { receipt = value.receipt; return join(root, 'receipt.json'); },
          write: (text) => { output += text; },
          settle: (args) => settleRed({ ...args, git: async (_cwd, argv) => ({ status: 0, stdout: argv[0] === 'diff' ? scanner : '' }) }),
          tests: async ({ times, onBatch, plan, files }) => {
            const green = ++calls > 1 && passesAlone;
            onBatch?.(spawnedBatch({ plan, files }));
            const path = join(root, `times-${calls}.jsonl`);
            // Completed reporter summary at the external test-process boundary.
            writeFileSync(path, `${JSON.stringify({ file: join(root, scanner), ended: true, ok: green })}\n`);
            times.track(path); times.complete(path);
            // Also cover a successful child exit whose summary still cancels tests.
            return { code: green || message === 'failed running before hook' ? 0 : 1, tap: green ? '# tests 3\n# pass 3\n# fail 0\n# cancelled 0\n'
              : hookTimedOut(scanner, { message }).replace('# tests 2', '# tests 3').replace('# pass 0', '# pass 1') };
          },
        });
        assert.equal(calls, 2, 'the real settlement ran the file alone');
        assert.equal(result.code, 1);
        assert.equal(result.ok, false);
        assert.equal(receipt.outcome, 'red');
        if (!passesAlone) {
          assert.ok(output.includes(message), output);
          assert.deepEqual(result.red_tests.map((test) => test.error), [message === 'seed failed'
            ? ['hook of bundle failed:', message] : ['before hook of bundle failed']]);
        }
        const summary = summarizeGate(output, { exitCode: result.code });
        assert.match(sessionGateLines(summary, { command: 'tests', seconds: 0, logPath: 'log' }), /^RED /u);
        // The display must also refuse a stale/settled worker's successful exit.
        assert.equal(summarizeGate(output, { exitCode: 0 }).ok, false);
      } finally { rmSync(root, { recursive: true, force: true }); }
    });

    it('a file with a failed test beside its cancelled ones stays red', async () => {
      const fx = selecting({ files: [scanner, own] });
      try {
        const report = await fx.report({
          tests: () => Promise.resolve({ code: 1, tap: hookTimedOut(scanner, { failing: true }) }),
          readMainEvidence: async () => ({ red_on_main: [], breaks: [] }),
        });
        assert.equal(report.stopped_at, 'red');
        assert.deepEqual(report.cancelled_files, undefined);
      } finally { fx.cleanup(); }
    });

    /** TAP with `killed` ended by SIGTERM and a located failure in each of `red`, the way node 24.10 writes both. */
    function withKilled({ killed = [], red = [] }) {
      const lines = ['TAP version 13'];
      let index = 0;
      for (const file of killed) {
        index += 1;
        lines.push(`# Subtest: ${file}`, `not ok ${index} - ${file}`, '  ---', `  location: '/somewhere/candidate/${file}:1:1'`,
          "  failureType: 'testCodeFailure'", '  exitCode: ~', "  signal: 'SIGTERM'", "  error: 'test failed'", '  ...');
      }
      for (const file of red) {
        index += 1;
        lines.push(`not ok ${index} - a test in ${file}`, '  ---', `  location: '/somewhere/candidate/${file}:3:1'`, '  ...');
      }
      lines.push(`1..${index}`, '# tests 6', `# pass ${6 - index}`, `# fail ${index}`);
      return lines.join('\n');
    }

    for (const phase of ['selected', 'whole suite', 'own tests']) for (const kills of [1, 2, 3]) {
      it(`a killed file is rerun alone from ${phase}; ${kills} external kills ${kills === 3 ? 'stall' : 'then green'}`, async () => {
        const fx = selecting({ files: [scanner, own], full: phase === 'whole suite',
          gitAlso: args => phase === 'own tests' && args[0] === 'diff'
            ? { status: 0, stdout: `${scanner}\n`, stderr: '' } : undefined });
        let calls = 0;
        let candidateDir;
        const spawns = [];
        const killedRun = ({ cwd }) => {
          candidateDir = cwd;
          const killed = ++calls <= kills;
          // A real killed child has BOTH the parent's signal TAP and an
          // unfinished reporter file. Whole-suite cuts use absolute paths.
          return { code: killed ? 1 : 0,
            tap: killed ? withKilled({ killed: [scanner] }).replaceAll('/somewhere/candidate', cwd) : tapWith([]),
            cut: killed ? [phase === 'whole suite' ? join(cwd, scanner) : scanner] : [] };
        };
        try {
          const report = await fx.report({
            ...(phase === 'whole suite' ? { suite: async options => killedRun(options) } : {}),
            tests: async options => {
              spawns.push(options);
              if (phase === 'own tests' && spawns.length === 1) return { code: 0, tap: tapWith([]) };
              return killedRun(options);
            },
          });
          const file = phase === 'whole suite' ? join(candidateDir, scanner) : scanner;
          assert.equal(report.stopped_at, kills === 3 ? 'stalled' : null, report.reason);
          assert.equal(calls, kills === 3 ? 3 : kills + 1);
          assert.deepEqual(report.unmeasured.files, [file]);
          assert.deepEqual(report.alone.files.map(row => [row.file, row.outcome]),
            Array.from({ length: kills === 3 ? 2 : kills }, (_, index) =>
              [file, kills === 3 || index < kills - 1 ? 'killed' : 'passed']));
          assert.equal(report.alone.files.at(-1).outcome, kills === 3 ? 'killed' : 'passed');
          for (const options of spawns.slice(phase === 'whole suite' ? 0 : phase === 'own tests' ? 2 : 1)) {
            assert.deepEqual(options.files, [file]);
            assert.equal(options.lanes, 1);
            assert.equal(options.env.MC_TEST_LANES, '1');
          }
          for (const row of report.alone.files) assert.deepEqual(
            row.argv.filter(arg => arg.startsWith('--test-timeout')), ['--test-timeout=600000']);
        } finally { fx.cleanup(); }
      });
    }

    it('one killed and one red: red over the second alone, the killed one listed beside it', async () => {
      const fx = selecting({ files: [scanner, own] });
      const probed = [];
      try {
        const report = await fx.report({
          tests: () => Promise.resolve({ code: 1, tap: withKilled({ killed: [scanner], red: [own] }), cut: [scanner] }),
          readMainEvidence: async (args) => { probed.push(args.files); return { red_on_main: [], breaks: [] }; },
        });
        assert.equal(report.stopped_at, 'red');
        assert.equal(report.verdict, 'red');
        assert.deepEqual(report.candidate.red, [`a test in ${own}`]);
        assert.deepEqual(report.candidate.red_files, [own]);
        assert.deepEqual(report.killed_files, [{ file: scanner, signal: 'SIGTERM' }]);
        assert.deepEqual(probed, [[own]], 'only the change\'s red is asked of the base');
        assert.deepEqual(report.unmeasured.files, [scanner]);
        assert.deepEqual(report.alone.files, [], 'assertion red stops without rerunning unmeasured files');
      } finally { fx.cleanup(); }
    });

    /**
     * A full run beside the merge lane (`isolated`, no lease) measures to the end
     * of its list: the whole suite cut three files out, and each is run alone.
     * `redAlone` names the files that are red when run alone.
     */
    const fullRun = ({ files, redAlone, suiteRed = [], gates = [] }) => {
      const fx = selecting({ files, full: true, scripts: Object.fromEntries(gates.map(name => [name, 'exit 0'])) });
      const alone = [];
      const sayings = [];
      const run = (extra = {}) => fx.report({
        isolated: true, holdLease: false, onProgress: line => sayings.push(line),
        suite: async ({ cwd }) => ({ code: 1,
          tap: withKilled({ killed: files, red: suiteRed }).replaceAll('/somewhere/candidate', cwd),
          cut: files.map(file => join(cwd, file)) }),
        tests: async ({ cwd, files: ran }) => {
          alone.push(ran[0]);
          const red = redAlone.some(file => ran[0].endsWith(file));
          return { code: red ? 1 : 0, tap: red ? withKilled({ red: [ran[0].slice(cwd.length + 1)] }).replaceAll('/somewhere/candidate', cwd) : tapWith([]) };
        },
        readMainEvidence: async () => ({ red_on_main: [], breaks: [] }),
        ...extra,
      });
      return { fx, run, alone, sayings };
    };
    const a3 = 'tests/a.test.js';
    const b3 = 'tests/b.test.js';
    const c3 = 'tests/c.test.js';

    it('a full run measures every unmeasured file alone: the first and the third red, both in the red list, in the order run', async () => {
      const { fx, run, alone } = fullRun({ files: [a3, b3, c3], redAlone: [a3, c3] });
      try {
        const report = await run();
        assert.equal(alone.length, 3, 'the third file was run after the first was red');
        assert.deepEqual(report.alone.files.map(row => [basename(row.file), row.outcome]), [['a.test.js', 'failed'], ['b.test.js', 'passed'], ['c.test.js', 'failed']]);
        assert.equal(report.verdict, 'red');
        assert.equal(report.stopped_at, 'red');
        assert.deepEqual(report.alone.files.map(row => basename(row.file)), ['a.test.js', 'b.test.js', 'c.test.js'], 'the order the files were run');
        assert.deepEqual(report.candidate.red_files.map(file => basename(file)), ['a.test.js', 'c.test.js'], 'the order of the reds');
        const measured = runOfReport({ name: 'repo', path: fx.repoPath }, report);
        assert.deepEqual(measured.red, [`a test in ${a3}`, `a test in ${c3}`], 'the history row and the repair request hold both reds');
        assert.match(report.reason, /a\.test\.js/u);
        assert.match(report.reason, /c\.test\.js/u);
      } finally { fx.cleanup(); }
    });

    /** A declared extra gate, added to the fixture's operator table. */
    const declaring = (fx, gates) => {
      const tablePath = join(fx.mcHome, 'repo-gates.json');
      const table = JSON.parse(readFileSync(tablePath, 'utf8'));
      table.repo.extra_gates = gates.map(name => ({ name, command: `gate-${name}` }));
      writeJson(tablePath, table);
    };

    it('a red declared gate that ran out of time and is red alone does not hide the next unmeasured gate: it runs, and the first is a failed command', async () => {
      const { fx, run } = fullRun({ files: [a3], redAlone: [] });
      declaring(fx, ['first', 'second']);
      const shellCalls = [];
      try {
        const report = await run({
          // Neither gate finishes in the run; alone the first is red and the second green.
          suite: async () => ({ code: 0, tap: tapWith([], { tests: 42 }) }),
          shell: async command => {
            shellCalls.push(command);
            const alone = shellCalls.filter(one => one === command).length > 1;
            return { status: alone ? (command === 'gate-first' ? 1 : 0) : 124 };
          },
        });
        assert.deepEqual(shellCalls, ['gate-first', 'gate-second', 'gate-first', 'gate-second'], 'the second gate ran alone after the first was red');
        assert.deepEqual(report.alone.gates.map(row => [row.name, row.outcome]), [['first', 'failed'], ['second', 'passed']]);
        assert.equal(report.verdict, 'red', report.reason);
        assert.match(report.reason, /first/u);
        const measured = runOfReport({ name: 'repo', path: fx.repoPath }, report);
        assert.deepEqual(measured.red, ['command:first'], 'the first is among the failed commands, the second is not');
      } finally { fx.cleanup(); }
    });

    it('a red whole-suite batch with unmeasured files: the declared gates and every listed file still run, and both reds are in the result', async () => {
      const red = 'tests/red.test.js';
      const { fx, run, alone } = fullRun({ files: [a3, b3, red], redAlone: [b3] });
      declaring(fx, ['contract']);
      const shellCalls = [];
      try {
        const report = await run({
          suite: async ({ cwd }) => ({ code: 1,
            tap: withKilled({ killed: [a3, b3], red: [red] }).replaceAll('/somewhere/candidate', cwd),
            cut: [a3, b3].map(file => join(cwd, file)) }),
          shell: async command => { shellCalls.push(command); return { status: 0 }; },
        });
        assert.deepEqual(shellCalls, ['gate-contract'], 'the declared gate ran after the red batch');
        assert.deepEqual(alone.map(file => basename(file)), ['a.test.js', 'b.test.js'], 'every listed file ran alone');
        assert.equal(report.verdict, 'red');
        assert.equal(report.stopped_at, 'red');
        assert.deepEqual(report.candidate.red, [`a test in ${red}`, `a test in ${b3}`], 'the batch red, then the alone red');
        assert.deepEqual(report.candidate.red_tests.map(test => basename(test.file)), ['red.test.js', 'b.test.js']);
        assert.deepEqual(runOfReport({ name: 'repo', path: fx.repoPath }, report).red, [`a test in ${red}`, `a test in ${b3}`]);
      } finally { fx.cleanup(); }
    });

    it('a merge round stops at the first red file measured alone: the next is not run', async () => {
      const fx = selecting({ files: [a3, b3, c3] });
      const alone = [];
      try {
        const report = await fx.report({
          tests: async ({ cwd, files: ran }) => {
            if (ran.length > 1) return { code: 1, tap: withKilled({ killed: ran }), cut: ran };
            alone.push(ran[0]);
            return { code: 1, tap: withKilled({ red: ran }) };
          },
          readMainEvidence: async () => ({ red_on_main: [], breaks: [] }),
        });
        assert.equal(report.stopped_at, 'red');
        assert.deepEqual(alone, [a3], 'the second and third file were not run');
        assert.deepEqual(report.alone.files.map(row => row.file), [a3]);
        assert.deepEqual(report.candidate.red_files, [a3]);
      } finally { fx.cleanup(); }
    });

    it('two red tests in one file are cut out of the run with their names, locations and errors (ruling 44)', async () => {
      const fx = selecting({ files: [scanner, own] });
      const block = (index, name, line, error) => [
        `    # Subtest: ${name}`, `    not ok ${index} - ${name}`, '      ---', "      type: 'test'",
        `      location: '/somewhere/candidate/${own}:${line}:3'`, "      failureType: 'testCodeFailure'", '      error: |-',
        ...error.map((text) => (text ? `        ${text}` : '')), "      code: 'ERR_ASSERTION'", '      stack: |-',
        `        TestContext.<anonymous> (file:///somewhere/candidate/${own}:${line + 2}:12)`, '        Test.runInAsyncScope (node:async_hooks:214:14)',
        '      ...',
      ];
      const tap = [
        'TAP version 13', '# Subtest: s',
        ...block(1, 'a', 10, ['Expected values to be strictly equal:', '', '1 !== 2', '']),
        ...block(2, 'b', 20, ['boom']),
        '    1..2', 'not ok 1 - s', '  ---', "  type: 'suite'", `  location: '/somewhere/candidate/${own}:9:1'`,
        "  failureType: 'subtestsFailed'", "  error: '2 subtests failed'", '  ...', '1..1', '# tests 2', '# pass 0', '# fail 2',
      ].join('\n');
      try {
        const report = await fx.report({
          tests: () => Promise.resolve({ code: 1, tap }),
          readMainEvidence: async () => ({ red_on_main: [], breaks: [] }),
        });
        assert.equal(report.stopped_at, 'red');
        assert.deepEqual(report.candidate.red_files, [own]);
        assert.deepEqual(report.candidate.red_tests.map(({ diagnostic, detail, stack, tap_diagnostic, ...test }) => test), [
          { file: own, name: 's › a', own: 'a', at: `${own}:12:12`, error: ['Expected values to be strictly equal:', '1 !== 2'] },
          { file: own, name: 's › b', own: 'b', at: `${own}:22:12`, error: ['boom'] },
        ], 'the leaves, not the suite failing because of them');
        // The whole error and its stack are kept beside the display lines.
        assert.deepEqual(report.candidate.red_tests[1].detail, ['boom', `  TestContext.<anonymous> (file:///somewhere/candidate/${own}:22:12)`, '  Test.runInAsyncScope (node:async_hooks:214:14)']);
        assert.deepEqual(report.candidate.red_tests[0].tap_diagnostic, block(1, 'a', 10, ['Expected values to be strictly equal:', '', '1 !== 2', '']).slice(2));
        const [a, b] = report.candidate.red_tests.map((test) => test.diagnostic);
        assert.match(a, /^[0-9a-f]{64}$/u, 'each red test carries its whole diagnostic');
        assert.notEqual(a, b);
      } finally { fx.cleanup(); }
    });

    for (const phase of ['selected', 'whole suite', 'own tests', 'alone']) for (const siblingKilled of [false, true]) {
      it(`an unexplained output cut in ${phase} refuses measurement${siblingKilled ? ' even beside a named killed file' : ''}`, async () => {
        const fx = selecting({ files: [scanner, own], full: phase === 'whole suite',
          gitAlso: args => phase === 'own tests' && args[0] === 'diff'
            ? { status: 0, stdout: `${scanner}\n${own}\n`, stderr: '' } : undefined });
        let calls = 0;
        const cutRun = ({ cwd }) => ({ code: siblingKilled ? 1 : 0,
          tap: siblingKilled ? withKilled({ killed: [scanner] }).replaceAll('/somewhere/candidate', cwd)
            : '# tests 3\n# pass 3\n# fail 0\n',
          cut: [own, ...(siblingKilled ? [scanner] : [])] });
        try {
          const report = await fx.report({
            ...(phase === 'whole suite' ? { suite: async options => cutRun(options) } : {}),
            tests: async options => {
              calls++;
              if (phase === 'own tests' && calls === 1) return { code: 0, tap: tapWith([]) };
              if (phase === 'alone' && calls === 1) return { code: 1, tap: withKilled({ killed: [own] }), cut: [own] };
              return cutRun(options);
            },
            readMainEvidence: async () => ({ red_on_main: [], breaks: [] }),
          });
          assert.equal(report.verdict, phase === 'alone' ? 'red' : 'stopped');
          assert.equal(report.stopped_at, phase === 'alone' ? 'red' : phase === 'own tests' ? 'pr-tests' : 'suite');
          assert.match(report.reason ?? '', new RegExp(`output cut: ${own.replace(/[./]/gu, '\\$&')}`, 'u'));
        } finally { fx.cleanup(); }
      });
    }

    it('a file that failed to load is red with its error, not an output cut', async () => {
      const fx = selecting({ files: [scanner, own], full: true });
      const loadFailed = ({ cwd }) => ({ code: 1, cut: [own], tap: [
        'TAP version 13',
        `# file://${cwd}/${own}:1`,
        "# SyntaxError: The requested module './lib.mjs' does not provide an export named 'NOPE'",
        `# Subtest: ${own}`, `not ok 1 - ${own}`, '  ---', "  type: 'test'", `  location: '${cwd}/${own}:1:1'`,
        "  failureType: 'testCodeFailure'", '  exitCode: 1', '  signal: ~', "  error: 'test failed'", '  ...',
        '1..1', '# tests 1', '# pass 0', '# fail 1',
      ].join('\n') });
      try {
        const report = await fx.report({ suite: async options => loadFailed(options), tests: async options => loadFailed(options),
          readMainEvidence: async () => ({ red_on_main: [], breaks: [] }) });
        assert.equal(report.stopped_at, 'red', report.reason);
        assert.doesNotMatch(report.reason ?? '', /output cut/u);
        assert.match(report.candidate.red_tests.map(test => test.error.join(' ')).join(' '), /does not provide an export named 'NOPE'/u);
      } finally { fx.cleanup(); }
    });

    it('a whole-suite output cut names its files and carries what the run said of them', async () => {
      const fx = selecting({ files: [scanner, own], full: true });
      try {
        const report = await fx.report({
          suite: async () => ({ code: 0, tap: '# tests 3\n# pass 3\n# fail 0\n', stderr: `starting\n${own}: worker exited with code 134\nbye\n`, cut: [own] }),
          readMainEvidence: async () => ({ red_on_main: [], breaks: [] }),
        });
        assert.equal(report.stopped_at, 'suite');
        assert.deepEqual(report.cut_files, [own]);
        assert.match(report.reason ?? '', /it said: .*worker exited with code 134/u);
      } finally { fx.cleanup(); }
    });

    /** The pull request's last round, as `gate-rounds.jsonl` keeps it. */
    function lastRound(fx, line) {
      writeFileSync(join(fx.mcHome, 'gate-rounds.jsonl'), `${JSON.stringify({
        schema: 'mc-gate-round', version: 1, phase: 'end', at: '2026-10-16T10:00:00Z', repo: 'repo', mode: 'merge', ...line,
      })}\n`);
    }

    /** A runner that records what it ran and is red in `red` wherever it runs them. */
    function recording(red = []) {
      const ran = [];
      const tests = ({ files }) => {
        ran.push([...files]);
        const now = red.filter((file) => files.includes(file));
        return Promise.resolve({ code: now.length ? 1 : 0, tap: located(now) });
      };
      return { ran, tests };
    }

    it('a selected previous red still stops the round before the suite (ruling 44 § 2)', async () => {
      const fx = selecting({ files: [own, scanner] });
      const { ran, tests } = recording([own]);
      const said = [];
      try {
        lastRound(fx, { prs: [7], ok: false, stopped_at: 'red', red_files: [own] });
        const report = await fx.report({
          tests, onProgress: (line) => said.push(line), readMainEvidence: async () => ({ red_on_main: [], breaks: [] }),
        });
        assert.equal(report.stopped_at, 'red');
        assert.equal(report.verdict, 'red');
        assert.equal(report.reason, `1 test red: a test in ${own}`);
        assert.deepEqual(ran, [[own]], 'the previous red file alone, and nothing of the selection');
        assert.deepEqual(report.selection.selected, [own, scanner], 'previous red runs only inside the current scope');
        assert.deepEqual(report.candidate.red_files, [own], 'what the merger keeps in merge-red/');
        assert.deepEqual(report.previous_red, { files: [own], red: [own] });
        assert.deepEqual(report.head_alone, { red: [own] }, 'the run was alone already; it is not run a third time');
        assert.equal(typeof report.timings['previous red'], 'number');
        assert.equal(report.timings.suite, undefined);
      } finally { fx.cleanup(); }
    });

    it('a previous wide red outside the change scope is not run again', async () => {
      const fx = selecting({ files: [own], gitAlso: args => {
        if (args[0] === 'worktree' && args[1] === 'add') {
          const path = join(args.at(-2), scanner);
          mkdirSync(dirname(path), { recursive: true });
          writeFileSync(path, '');
        }
        return undefined;
      } });
      const { ran, tests } = recording([scanner]);
      try {
        lastRound(fx, { prs: [7], ok: false, stopped_at: 'red', red_files: [scanner] });
        const report = await fx.report({ tests });
        assert.equal(report.ok, true, report.reason);
        assert.deepEqual(ran, [[own]]);
        assert.equal(report.previous_red, undefined);
      } finally { fx.cleanup(); }
    });

    it('a previous red file now green: the selection runs as it always did', async () => {
      const fx = selecting({ files: [own, scanner] });
      const { ran, tests } = recording();
      const said = [];
      try {
        lastRound(fx, { prs: [7], ok: false, stopped_at: 'red', red_files: [own] });
        const report = await fx.report({ tests, onProgress: (line) => said.push(line) });
        assert.equal(report.verdict, 'green', report.reason);
        assert.deepEqual(ran, [[own], [own, scanner]]);
        assert.deepEqual(report.previous_red, { files: [own], red: [] });
        assert.ok(said.includes('previous red files green — measuring the selection'));
        assert.equal(report.selection.files, 2);
      } finally { fx.cleanup(); }
    });

    it('a previous round green, a batch, another pull request\'s or none: no extra run', async () => {
      for (const line of [
        { prs: [7], ok: true, stopped_at: null, red_files: null },
        { prs: [7, 8], ok: false, stopped_at: 'red', red_files: [own] },
        { prs: [8], ok: false, stopped_at: 'red', red_files: [own] },
        null,
      ]) {
        const fx = selecting({ files: [own, scanner] });
        const { ran, tests } = recording();
        try {
          if (line) lastRound(fx, line);
          const report = await fx.report({ tests });
          assert.equal(report.verdict, 'green', report.reason);
          assert.deepEqual(ran, [[own, scanner]], JSON.stringify(line));
          assert.equal(report.previous_red, undefined);
          assert.equal(report.timings['previous red'], undefined);
        } finally { fx.cleanup(); }
      }
    });

    it('a green round runs nothing more, and keeps the files it selected', async () => {
      const { gitAlso, tests } = onMain({ redAt: {} });
      const fx = selecting({ files: [own, scanner], gitAlso });
      try {
        const report = await fx.report({ tests });
        assert.equal(report.verdict, 'green', report.reason);
        assert.equal(report.main_red, null);
        assert.deepEqual(report.selection.selected, [own, scanner]);
        assert.equal(fx.runs.length, 0, 'the custom runner answered, and it was asked once');
      } finally { fx.cleanup(); }
    });
  });

  describe('a green mc gate measured on the same tree (ruling 44)', () => {
    const files = ['tests/a.test.js', 'tests/b.test.js'];
    const commands = [{ id: 'lint', packageScript: 'lint', passBaseRef: true }];
    const TREE = 'tree3333aaaa';
    const AT = '2026-10-17T08:00:00.000Z';

    /** The fixture, with the candidate's tree, a pull request touching its own test, and one recorded green. */
    function recorded({ green = {}, tree = TREE } = {}) {
      const fx = selecting({
        files, commands, scripts: { lint: marking('lint') },
        gitAlso: (args) => {
          if (args[0] === 'rev-parse' && args[1] === 'HEAD^{tree}') return { status: 0, stdout: `${tree}\n`, stderr: '' };
          if (args[0] === 'diff') return { status: 0, stdout: 'tests/a.test.js\nsrc/x.js\n', stderr: '' };
          return undefined;
        },
      });
      recordGreen({
        root: fx.mcHome,
        entry: {
          repo: 'repo', tree: TREE, selection: selectionHash({ files, commands }), gate_version: GATE_MEASUREMENT_VERSION,
          at: AT, session: 'gate-memory', ...green,
        },
      });
      return fx;
    }

    it('a match skips the suite and the selected command gates, runs the PR\'s own tests, and says so', async () => {
      const fx = recorded();
      const said = [];
      try {
        const report = await fx.report({ onProgress: (line) => said.push(line) });
        assert.equal(report.verdict, 'green', report.reason);
        assert.deepEqual(report.reused, { mode: 'exact', at: AT, session: 'gate-memory', covered: [] });
        assert.ok(said.includes(`the candidate's tree tree333 was measured green by mc gate at ${AT} with the same selection — not measured again`));
        assert.deepEqual(fx.runs.map((run) => run.files), [['tests/a.test.js']], 'only the pull request\'s own tests ran');
        assert.deepEqual(report.pr_tests.files, ['tests/a.test.js']);
        assert.equal(fx.mark('lint'), null, 'the selected command gate did not run');
        assert.deepEqual(report.extra_gates, []);
        assert.equal(report.candidate.tree, TREE);
        assert.equal(report.candidate.commit, 'cand2222');
        assert.deepEqual(report.candidate.red, []);
        assert.equal(verdictHeadline(report), 'GREEN — the test gate passes (measured by mc gate)');
        assert.match(gateLines(report).join('\n'), /ran none of the 2 selected test files again — mc gate measured this tree green at 2026-10-17T08:00:00\.000Z/u);
      } finally { fx.cleanup(); }
    });

    for (const [what, green, tree] of [
      ['tree', {}, 'tree4444bbbb'],
      ['selection', { selection: selectionHash({ files: ['tests/a.test.js'], commands }) }, TREE],
      ['version', { gate_version: GATE_MEASUREMENT_VERSION + 1 }, TREE],
      ['repository', { repo: 'other' }, TREE],
    ]) {
      it(`a different ${what} measures as today`, async () => {
        const fx = recorded({ green, tree });
        try {
          const report = await fx.report();
          assert.equal(report.verdict, 'green', report.reason);
          assert.equal(report.reused, null);
          assert.deepEqual(fx.runs.map((run) => run.files), [files, ['tests/a.test.js']], 'the selection ran, then the own tests');
          assert.equal(fx.mark('lint'), '--base-ref base1111', 'the selected command gate ran');
          assert.equal(verdictHeadline(report), 'GREEN — the test gate passes');
        } finally { fx.cleanup(); }
      });
    }

    it('a batch never reuses', async () => {
      const fx = recorded();
      try {
        const report = await fx.report({ prs: [7, 8] });
        assert.equal(report.reused, null);
        assertReuse(fx, report, { mode: 'none', why: 'batch' });
        assert.ok(fx.runs.some((run) => run.files.length === files.length), 'the selection ran');
      } finally { fx.cleanup(); }
    });

    it('--full never reuses', async () => {
      const fx = selecting({ files, full: true });
      try {
        const report = await fx.report();
        assert.equal(report.reused, null);
        assert.equal(fx.suites.length, 1, 'the whole suite ran');
        assertReuse(fx, report, { mode: 'none', why: 'full' });
      } finally { fx.cleanup(); }
    });

    it('a red own test is still red on a reused round', async () => {
      const fx = recorded();
      try {
        const report = await fx.report({
          tests: ({ files: ran }) => Promise.resolve({ code: 1, tap: tapWith(['an own test'], { tests: ran.length }) }),
        });
        assert.equal(report.ok, false);
        assert.equal(report.stopped_at, 'pr-tests');
        assert.deepEqual(report.reused, { mode: 'exact', at: AT, session: 'gate-memory', covered: [] });
      } finally { fx.cleanup(); }
    });
  });

  /** Exercise the durable round record, not only the in-memory decision. */
  function assertReuse(fx, report, expected) {
    assert.deepEqual(report.reuse, expected);
    recordRound(report, { root: fx.mcHome });
    const line = JSON.parse(readFileSync(join(fx.mcHome, 'gate-rounds.jsonl'), 'utf8').trim().split('\n').at(-1));
    assert.deepEqual(line.reuse, expected);
    assert.deepEqual(line.reused, report.reused, 'legacy success-only field is retained');
  }

  describe('opt-in receipt reuse', () => {
    const files = ['tests/a.test.js', 'tests/b.test.js'];
    const commands = [{ packageScript: 'lint', passBaseRef: true }];
    const tree = 'c'.repeat(40);
    function receiptRound({ limited = false, record = true, measuredFiles = files, measuredCommands = commands } = {}) {
      let repository;
      const fx = selecting({ files, commands, scripts: { lint: marking('lint'), required: marking('required') },
        gitAlso: (args) => {
          if (args[0] === 'rev-parse' && args.includes('--git-common-dir')) return { status: 0, stdout: repository };
          if (args[0] === 'rev-parse' && args[1] === 'HEAD^{tree}') return { status: 0, stdout: tree };
          if (args[0] === 'diff') return { status: 0, stdout: 'tests/a.test.js\n' };
          return undefined;
        },
      });
      mkdirSync(join(fx.repoPath, '.git'));
      repository = realpathSync(join(fx.repoPath, '.git'));
      const tablePath = join(fx.mcHome, 'repo-gates.json');
      const table = JSON.parse(readFileSync(tablePath, 'utf8'));
      table.repo.extra_gates = [{ name: 'required', command: 'npm run required' }];
      writeJson(tablePath, table);
      const declaration = declarationFor(fx.repoPath, { root: fx.mcHome }).declaration;
      // The plan the round resolves for this declaration, and the batch its spawn carries.
      const plan = resolveTestPlan({ flags: declaration.pr_tests_flags || [] });
      const identity = executionIdentity(plan);
      const evidence = { repository, run: 'gate-bound',
        sessionRun: 'session-bound', goalRevision: 1 };
      const candidate = { repository: evidence.repository, tree, fingerprint: 'raw-content' };
      const receipt = gateReceipt({ measurement: { repo: 'repo', run: evidence.run, session_run: evidence.sessionRun,
        goal_revision: evidence.goalRevision, configuration: gateConfiguration(declaration, plan.flags, identity),
        base: 'a'.repeat(40), candidate }, before: candidate, after: candidate,
        started: '2026-01-01T00:00:00Z', ended: '2026-01-01T00:00:01Z', result: { ok: true, code: 0,
          coverage: { kind: limited ? 'named' : 'affected', files: measuredFiles, commands: measuredCommands, pattern: null, flags: plan.flags, execution: identity },
          execution: { tests: { exit: 0, finished: true, totals: { tests: 2, pass: 2, fail: 0 },
            batches: measuredFiles.length ? [spawnedBatch({ plan, files: measuredFiles })] : [] },
            commands: measuredCommands.map(() => ({ exit: 0, ok: true })) } } });
      const path = persistGateReceipt({ root: fx.mcHome, receipt });
      if (record) recordReceiptGreen({ root: fx.mcHome, receipt, path });
      return { ...fx, evidence, path, tablePath, table };
    }

    it('reuses only the bound receipt while retaining PR-specific tests and required merge gates', async () => {
      const fx = receiptRound();
      try {
        const report = await fx.report({ evidence: fx.evidence });
        assert.equal(report.verdict, 'green', report.reason);
        assert.equal(report.reused.mode, 'exact');
        assert.deepEqual(report.reused.covered, files, 'the validated receipt coverage reaches the landing');
        assertReuse(fx, report, { ...report.reused });
        assert.deepEqual(fx.runs.map((run) => run.files), [['tests/a.test.js']]);
        assert.equal(fx.mark('lint'), null);
        assert.equal(fx.mark('required'), '', 'required merge gate still ran');
      } finally { fx.cleanup(); }
    });

    it('a same-tree superset receipt is exact reuse in the report and record', async () => {
      const fx = receiptRound({ measuredFiles: [...files, 'tests/extra.test.js'],
        measuredCommands: [...commands, { packageScript: 'types', passBaseRef: false }] });
      try {
        const report = await fx.report({ evidence: fx.evidence });
        assert.equal(report.verdict, 'green', report.reason);
        assert.equal(report.reused?.mode, 'exact');
        assertReuse(fx, report, { ...report.reused, superset: true });
        assert.deepEqual(fx.runs.map((run) => run.files), [['tests/a.test.js']]);
        assert.equal(fx.mark('lint'), null);
        assert.equal(fx.mark('required'), '');
      } finally { fx.cleanup(); }
    });

    for (const [what, measuredFiles, measuredCommands] of [
      ['files', [files[0]], commands],
      ['command invocation', files, [{ ...commands[0], passBaseRef: false }]],
      ['missing command', [...files, 'tests/extra.test.js'], []],
    ]) {
      it(`selection-differs (${what}) is in the report and record, with both counts`, async () => {
        const fx = receiptRound({ measuredFiles, measuredCommands });
        const said = [];
        try {
          const report = await fx.report({ evidence: fx.evidence, onProgress: line => said.push(line) });
          assert.equal(report.verdict, 'green', report.reason);
          assert.equal(report.reused, null);
          assertReuse(fx, report, { mode: 'none', why: 'selection-differs',
            receipt_files: measuredFiles.length, selected_files: files.length,
            receipt_commands: measuredCommands.length, selected_commands: commands.length });
          assert.deepEqual(fx.runs.map((run) => run.files), [files, ['tests/a.test.js']]);
          assert.ok(said.some(line => line.startsWith('session green not reused — selection-differs (receipt ')));
        } finally { fx.cleanup(); }
      });
    }

    it('no-affected-green-for-head is in the report and record without a cache entry', async () => {
      const fx = receiptRound({ record: false });
      try {
        const report = await fx.report({ evidence: fx.evidence });
        assert.equal(report.verdict, 'green', report.reason);
        assertReuse(fx, report, { mode: 'none', why: 'no-affected-green-for-head' });
        assert.deepEqual(fx.runs.map((run) => run.files), [files, ['tests/a.test.js']]);
      } finally { fx.cleanup(); }
    });

    for (const condition of ['missing', 'limited', 'legacy', 'wrong-run', 'wrong-repo', 'configuration', 'version', 'execution', 'files']) {
      it(`${condition} evidence measures the relevant selection instead`, async () => {
        const fx = receiptRound({ limited: condition === 'limited', record: condition !== 'legacy' });
        try {
          let evidence = fx.evidence;
          if (condition === 'missing') rmSync(fx.path);
          if (condition === 'wrong-run') evidence = { ...evidence, run: 'other' };
          if (condition === 'wrong-repo') evidence = { ...evidence, repository: '/another/repo/.git' };
          if (condition === 'version') {
            const receipt = JSON.parse(readFileSync(fx.path, 'utf8'));
            writeJson(fx.path, { ...receipt, gate_version: GATE_MEASUREMENT_VERSION - 1 });
          }
          if (condition === 'configuration') {
            fx.table.repo.pr_tests_flags.push('--conditions=changed');
            writeJson(fx.tablePath, fx.table);
          }
          if (condition === 'execution' || condition === 'files') {
            const receipt = JSON.parse(readFileSync(fx.path, 'utf8'));
            if (condition === 'execution') receipt.execution.tests.batches[0].forceExit = false;
            else receipt.execution.tests.finished = false;
            writeJson(fx.path, receipt);
          }
          if (condition === 'legacy') recordGreen({ root: fx.mcHome, entry: {
            repo: 'repo', tree, selection: selectionHash({ files, commands }), gate_version: GATE_MEASUREMENT_VERSION } });
          const report = await fx.report({ evidence });
          assert.equal(report.verdict, 'green', report.reason);
          assert.equal(report.reused, null);
          assertReuse(fx, report, condition === 'limited' ? { mode: 'none', why: 'no-affected-green-for-head' }
            : { mode: 'none', why: 'receipt-invalid',
              reason: ['missing', 'legacy', 'files', 'wrong-run'].includes(condition) ? 'files'
                : ['wrong-repo', 'configuration'].includes(condition) ? 'configuration' : condition });
          assert.deepEqual(fx.runs.map((run) => run.files), [files, ['tests/a.test.js']]);
          assert.equal(fx.mark('lint'), '--base-ref base1111');
          assert.equal(fx.mark('required'), '');
        } finally { fx.cleanup(); }
      });
    }
  });

  describe('a green mc gate on the pull request\'s own head, main moved since (ruling 47)', () => {
    const own = 'tests/a.test.js';
    const files = [own, 'tests/b.test.js', 'tests/c.test.js'];
    const commands = [{ id: 'lint', packageScript: 'lint', passBaseRef: true }, { id: 'types', packageScript: 'types', passBaseRef: false }];
    const HEAD_TREE = 'headtree9999';
    const GREEN_BASE = 'gbase0000';
    const AT = '2026-10-18T07:00:00.000Z';

    /**
     * A round whose candidate tree is not the green's (main was merged in),
     * whose pull request head's tree is. The selector is a script: the whole
     * selection without `--changed-path`, `delta` with it, and it writes the
     * arguments it got where the test can read them.
     */
    function moved({
      delta = { files: [] }, deltaExit = 0, mainPaths = 'src/moved.js\n', green = {}, ancestor = 0,
      declare = true, record = true,
    } = {}) {
      let fx = null;
      const dir = mkdtempSync(join(tmpdir(), 'mc-delta-sel-'));
      const script = join(dir, 'select.sh');
      const whole = JSON.stringify({ files, commands });
      writeFileSync(script, [
        'for a in "$@"; do',
        '  if [ "$a" = "--changed-path" ]; then',
        `    printf '%s' "$*" > "$GATE_MARKS/selector-delta"`,
        `    echo '${JSON.stringify(delta)}'`,
        `    exit ${deltaExit}`,
        '  fi',
        'done',
        `echo '${whole}'`,
      ].join('\n'));
      fx = selecting({
        files, commands, select: `sh ${script} --list --json --base-ref origin/main`,
        scripts: { lint: marking('lint'), types: marking('types') },
        gitAlso: (args) => {
          if (args[0] === 'rev-parse' && args[1] === 'HEAD^{tree}') return { status: 0, stdout: 'candtree1111\n', stderr: '' };
          if (args[0] === 'rev-parse' && args[1] === 'abc1234^{tree}') return { status: 0, stdout: `${HEAD_TREE}\n`, stderr: '' };
          if (args[0] === 'merge-base' && args[1] === '--is-ancestor') return { status: ancestor, stdout: '', stderr: ancestor === 1 ? '' : 'fatal' };
          if (args[0] === 'diff' && args[2] === GREEN_BASE) return { status: 0, stdout: mainPaths, stderr: '' };
          if (args[0] === 'diff') return { status: 0, stdout: `${own}\n`, stderr: '' };
          return undefined;
        },
      });
      if (declare) {
        const table = JSON.parse(readFileSync(join(fx.mcHome, 'repo-gates.json'), 'utf8'));
        // Exercise memoro-cli's shipped opt-in through the real round's delta path.
        table.repo.select_changed_path = declarationFor('/repos/memoro-cli', { root: fx.mcHome }).declaration.select_changed_path;
        writeJson(join(fx.mcHome, 'repo-gates.json'), table);
      }
      if (record) {
        recordGreen({
          root: fx.mcHome,
          entry: {
            repo: 'repo', tree: HEAD_TREE, selection: selectionHash({ files, commands }), gate_version: GATE_MEASUREMENT_VERSION,
            at: AT, session: 'delta-session', head_tree: HEAD_TREE, base: GREEN_BASE,
            files: [...files].sort(), commands: ['lint', 'types'], ...green,
          },
        });
      }
      const cleanup = fx.cleanup;
      fx.cleanup = () => { cleanup(); rmSync(dir, { recursive: true, force: true }); };
      return fx;
    }

    it('the exact match still wins, and says mode exact', async () => {
      const fx = moved();
      try {
        recordGreen({
          root: fx.mcHome,
          entry: { repo: 'repo', tree: 'candtree1111', selection: selectionHash({ files, commands }), gate_version: GATE_MEASUREMENT_VERSION, at: 'x', session: 's' },
        });
        const report = await fx.report();
        assert.equal(report.verdict, 'green', report.reason);
        assert.deepEqual(report.reused, { mode: 'exact', at: 'x', session: 's', covered: [] });
        assert.deepEqual(fx.runs.map((run) => run.files), [[own]]);
        assert.equal(fx.mark('selector-delta'), null, 'the delta was never asked');
      } finally { fx.cleanup(); }
    });

    it('main moved nothing the selection could see: nothing of the selection runs again', async () => {
      const fx = moved({ mainPaths: '' });
      const said = [];
      try {
        const report = await fx.report({ onProgress: (line) => said.push(line) });
        assert.equal(report.verdict, 'green', report.reason);
        assert.deepEqual(report.reused, { mode: 'delta', at: AT, session: 'delta-session', covered: files, delta_paths: 0, rerun_files: 0, rerun_commands: [] });
        assertReuse(fx, report, { ...report.reused });
        assert.deepEqual(fx.runs.map((run) => run.files), [[own]], 'only the pull request\'s own tests');
        assert.equal(fx.mark('lint'), null);
        assert.equal(fx.mark('selector-delta'), null, 'no paths, no selector');
        assert.ok(said.some((line) => /#7's head abc1234 was measured green by mc gate at .* — not measured again/u.test(line)), said.join('\n'));
        assert.equal(verdictHeadline(report), 'GREEN — the test gate passes (measured by mc gate)');
      } finally { fx.cleanup(); }
    });

    it('memoro-cli declaration reuses the head green across main movement reaching nothing selected', async () => {
      const fx = moved({ delta: { files: ['tests/elsewhere.test.js'] } });
      try {
        const report = await fx.report();
        assert.equal(report.verdict, 'green', report.reason);
        assert.equal(report.reused.mode, 'delta');
        assert.equal(report.reused.delta_paths, 1);
        assert.equal(report.reused.rerun_files, 0);
        assertReuse(fx, report, { ...report.reused });
        assert.deepEqual(fx.runs.map((run) => run.files), [[own]]);
        assert.equal(fx.mark('selector-delta'), "--list --json --base-ref origin/main --changed-path src/moved.js");
      } finally { fx.cleanup(); }
    });

    it('a delta reaching part of the selection runs exactly that part, and its command gates', async () => {
      const fx = moved({
        mainPaths: "src/moved.js\nsrc/it's.js\n",
        delta: { files: ['tests/b.test.js', 'tests/other.test.js'], commands: [{ id: 'types', packageScript: 'types' }] },
      });
      const said = [];
      try {
        const report = await fx.report({ onProgress: (line) => said.push(line) });
        assert.equal(report.verdict, 'green', report.reason);
        assert.deepEqual(fx.runs.map((run) => run.files), [['tests/b.test.js'], [own]], 'the intersection, then the own tests');
        assert.equal(fx.mark('types'), '', 'the reached command gate ran');
        assert.equal(fx.mark('lint'), null, 'the unreached one did not');
        assert.deepEqual(report.reused, {
          mode: 'delta', at: AT, session: 'delta-session', covered: files, delta_paths: 2, rerun_files: 1, rerun_commands: ['types'],
        });
        assert.equal(fx.mark('selector-delta'), "--list --json --base-ref origin/main --changed-path src/it's.js --changed-path src/moved.js");
        assert.ok(said.some((line) => /running 1 of the 3 selected files and 1 of 2 command gates again/u.test(line)), said.join('\n'));
        assert.equal(verdictHeadline(report), 'GREEN — the test gate passes (the rest measured by mc gate)');
        assert.match(gateLines(report).join('\n'), /ran 1 of the 3 selected test files .* mc gate measured the rest green at/u);
      } finally { fx.cleanup(); }
    });

    it('a file the green never measured runs whatever the delta reaches', async () => {
      const fx = moved({ delta: { files: [] }, green: { files: [own, 'tests/b.test.js'] } });
      try {
        const report = await fx.report();
        assert.equal(report.verdict, 'green', report.reason);
        assert.deepEqual(fx.runs.map((run) => run.files), [['tests/c.test.js'], [own]]);
      } finally { fx.cleanup(); }
    });

    it('a red in the rerun is red, as any red', async () => {
      const fx = moved({ delta: { files: ['tests/b.test.js'] } });
      try {
        const report = await fx.report({
          tests: ({ files: ran }) => Promise.resolve({ code: 1, tap: tapWith(['a moved test'], { tests: ran.length }) }),
          readMainEvidence: async () => ({ red_on_main: [], breaks: [] }),
        });
        assert.equal(report.ok, false);
        assert.equal(report.reused.mode, 'delta');
        assert.equal(report.verdict, 'red');
      } finally { fx.cleanup(); }
    });

    for (const [what, options, kind] of [
      ['the green\'s base is not an ancestor of the base', { ancestor: 1 }, 'not-ancestor'],
      ['git cannot say whether it is', { ancestor: 128 }, 'ancestry-unknown'],
      ['the selector fails for the delta', { deltaExit: 3 }, 'selector-exit'],
      ['the selector prints no files for the delta', { delta: { nope: true } }, 'selector-files'],
    ]) {
      it(`${what}: the whole selection, said`, async () => {
        const fx = moved({ delta: { files: ['tests/b.test.js'] }, ...options });
        const said = [];
        try {
          const report = await fx.report({ onProgress: (line) => said.push(line) });
          assert.equal(report.verdict, 'green', report.reason);
          assert.equal(report.reused, null);
          assert.deepEqual(fx.runs.map((run) => run.files), [files, [own]]);
          assert.equal(fx.mark('lint'), '--base-ref base1111');
          assert.ok(said.some((line) => line.startsWith('delta reuse not taken — ')), said.join('\n'));
          assertReuse(fx, report, { mode: 'none', why: 'delta-fallback', kind, reason: report.reuse?.reason });
        } finally { fx.cleanup(); }
      });
    }

    for (const [what, options] of [
      ['a green from before base and files were recorded', { green: { base: undefined, files: undefined, head_tree: undefined } }],
      ['no green for the head', { record: false }],
      ['head-green-but-no-delta-declaration: a declaration that does not say select_changed_path', { declare: false }],
    ]) {
      it(`${what}: the whole selection`, async () => {
        const fx = moved({ delta: { files: [] }, ...options });
        try {
          const report = await fx.report();
          assert.equal(report.verdict, 'green', report.reason);
          assert.equal(report.reused, null);
          assert.deepEqual(fx.runs.map((run) => run.files), [files, [own]]);
          assert.equal(fx.mark('selector-delta'), null);
          assertReuse(fx, report, { mode: 'none', ...(options.declare === false
            ? { why: 'head-green-but-no-delta-declaration' }
            : options.record === false ? { why: 'no-affected-green-for-head' }
              : { why: 'delta-fallback', kind: 'missing-base-or-files' }) });
        } finally { fx.cleanup(); }
      });
    }

    it('a batch never takes the delta', async () => {
      const fx = moved({ mainPaths: '' });
      try {
        const report = await fx.report({ prs: [7, 8] });
        assert.equal(report.reused, null);
        assert.ok(fx.runs.some((run) => run.files.length === files.length), 'the selection ran');
      } finally { fx.cleanup(); }
    });
  });
});

describe('the green record file', () => {
  it('finds a head green only with a base and files, by head_tree or tree (ruling 47)', () => {
    const root = mkdtempSync(join(tmpdir(), 'mc-greens-'));
    try {
      const v = GATE_MEASUREMENT_VERSION;
      recordGreen({ root, entry: { repo: 'r', tree: 'h', selection: 's', gate_version: v, at: 'old' } });
      assert.equal(findGreenForHead({ root, repo: 'r', headTree: 'h' }), null, 'an old record is exact-only');
      recordGreen({ root, entry: { repo: 'r', tree: 'h', head_tree: 'h', selection: 's', gate_version: v, at: '1', base: 'b', files: [] } });
      recordGreen({ root, entry: { repo: 'r', tree: 'h', head_tree: 'h', selection: 's', gate_version: v + 1, at: '2', base: 'b', files: [] } });
      recordGreen({ root, entry: { repo: 'q', tree: 'h', head_tree: 'h', selection: 's', gate_version: v, at: '3', base: 'b', files: [] } });
      assert.equal(findGreenForHead({ root, repo: 'r', headTree: 'h' }).at, '1');
      assert.equal(findGreenForHead({ root, repo: 'r', headTree: 'other' }), null);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('keeps its last 2,000 lines, and finds the last match', () => {
    const root = mkdtempSync(join(tmpdir(), 'mc-greens-'));
    try {
      // 2,005 greens: the first 1,999 as recordGreen writes them, in one
      // write (2,005 calls each read and rewrote the whole file), and the last
      // six through recordGreen, which trims the file past 2,000.
      const entry = (i) => ({ repo: 'r', tree: `t${i}`, selection: 's', gate_version: GATE_MEASUREMENT_VERSION, at: `${i}`, session: 'x' });
      mkdirSync(dirname(greensPath(root)), { recursive: true });
      writeFileSync(greensPath(root), Array.from({ length: 1999 }, (_, i) => `${JSON.stringify(entry(i))}\n`).join(''));
      for (let i = 1999; i < 2005; i += 1) recordGreen({ root, entry: entry(i) });
      const lines = readFileSync(greensPath(root), 'utf8').trim().split('\n');
      assert.equal(lines.length, 2000);
      assert.equal(JSON.parse(lines[0]).tree, 't5');
      assert.equal(findGreen({ root, repo: 'r', tree: 't4', selection: 's' }), null);
      assert.equal(findGreen({ root, repo: 'r', tree: 't2004', selection: 's' }).at, '2004');
      recordGreen({ root, entry: { repo: 'r', tree: 't2004', selection: 's', gate_version: GATE_MEASUREMENT_VERSION, at: 'later', session: 'y' } });
      assert.equal(findGreen({ root, repo: 'r', tree: 't2004', selection: 's' }).at, 'later');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

describe('mc test — the grammar', () => {
  it('is a verb of its own, and asks the same questions merge does', async () => {
    // The measurement was reachable as `mc merge --check`: a flag on the
    // verb for landing things, which is not where a person looks when the
    // question is "is this red?". Its own name, and its own usage line.
    assert.equal(VERB_MODULES.test, './mc/commands/test.js', 'mc test is not a verb the binary dispatches');
    const usage = (await verb(['test'])).stderr;
    assert.match(usage, /which repository\?/u);
    assert.match(usage, /mc test <repo> <pr>/u);
    assert.match(usage, /mc test <repo> --full/u);
    assert.doesNotMatch(usage, /--check/u);
    assert.match((await verb(['test', 'repo'])).stderr, /which pull request\?/u);
    assert.match((await verb(['test', 'repo', 'later'])).stderr, /not a pull request number/u);
    const nowhere = await verb(['test', 'nowhere-at-all', '400']);
    assert.equal(nowhere.status, 1);
    assert.match(nowhere.stderr, /no repository called "nowhere-at-all"/u);
  });

  it('has no flag that makes it land anything', async () => {
    // The one promise the name makes. `mc test` reaches `runGate`, which has
    // no merge in it — and the flags a person might reach for to change that
    // are refused at the grammar rather than somewhere deeper.
    for (const flag of ['--merge', '--land', '--force', '--apply', '--no-verify']) {
      const tried = await verb(['test', 'repo', '400', flag]);
      assert.equal(tried.status, 2, `${flag} was accepted`);
    }
    const source = readFileSync(new URL('../../src/mc/commands/test.js', import.meta.url), 'utf8');
    assert.doesNotMatch(source, /runMergeRound|pr merge|--squash/u);
  });
});

describe('a verdict says how far it reached', () => {
  it('a selected round never says GREEN without saying over what', () => {
    // "GREEN — the test gate passes" over a suite that ran 6 of 257 files is
    // the same overclaim the standing-red count had to correct once. The reach
    // is still in the verdict and it is now a count on the line under the
    // headline — `ran 6 test files (…) and 0 command gates` — rather than the
    // sentence it used to be (ruled 2026-08-31: the prose was the part a
    // reader had to weigh). Asserted where the lines are built, in
    // tests/mc/commands/gate-verdict.test.js; what is asserted here is that
    // the headline stopped carrying it twice.
    const green = verdictHeadline({ selection: { files: 6 }, pr: { base: 'main' } });
    assert.equal(green, 'GREEN — the test gate passes');
    assert.equal(verdictPhrase({ selection: { files: 1 } }), 'gate green');
  });

  it('there is no third pass any more — a round is green or it is not', () => {
    // `no-new-red` said "no dirtier than the base", and saying it cost a
    // second worktree and half the round. With one tree a pass is a pass.
    assert.equal(verdictFor({ stopped_at: null }), 'green');
    assert.equal(verdictFor({ stopped_at: 'red' }), 'red');
    assert.equal(verdictFor({ stopped_at: 'selected-gate' }), 'red');
    assert.equal(verdictFor({ stopped_at: 'lease' }), 'stopped');
    assert.doesNotMatch(verdictHeadline({ selection: null, pr: { base: 'main' } }), /NO NEW RED/u);
  });

  it('a selector that gave up says so, instead of reading as a saving', () => {
    // memoro-cli's selector returns everything whenever a changed path is not
    // source it can trace. "measured over the 258 files this change reaches"
    // is true and misleading in the same breath when 258 is the whole suite.
    const fell = verdictHeadline({ selection: { files: 258, full_suite: true }, pr: { base: 'main' } });
    assert.match(fell, /over the whole suite: the selector could not narrow this change/u);
    assert.doesNotMatch(fell, /this change reaches/u);
  });

  it('a green that went on past red on main says how many files it did not count (ruling 44 § 4)', () => {
    assert.equal(verdictHeadline({ selection: { files: 6 }, main_red_files: ['a.test.js'] }), 'GREEN — the test gate passes — 1 test file red on main, not counted');
    assert.equal(verdictHeadline({ selection: { files: 6 }, main_red_files: ['a.test.js', 'b.test.js'] }), 'GREEN — the test gate passes — 2 test files red on main, not counted');
    assert.equal(verdictHeadline({ selection: { files: 6 }, main_red_files: null }), 'GREEN — the test gate passes');
  });

  it('a round with no selection says nothing extra, because its reach is what a reader assumes', () => {
    assert.equal(verdictHeadline({ selection: null, pr: { base: 'main' } }), 'GREEN — the test gate passes');
    assert.equal(verdictPhrase({ selection: null }), 'gate green');
  });
});

/**
 * For some seconds after a push GitHub's API still names the previous commit
 * as the pull request's head. On 2026-09-03 three rounds in a row measured
 * the tree a push had just replaced and went red on the fix that was not in
 * it. The remote itself is asked, and its answer is the one measured.
 */
describe('the round measures the branch as pushed, not as GitHub remembers it', () => {
  it('prefers the remote head when it differs from headRefOid, and says so', async () => {
    const fx = fixture({ pushed: 'f'.repeat(40) });
    const progress = [];
    await fx.run({ onProgress: (line) => progress.push(line) });
    const checkout = fx.ran('git').find((call) => call.args[0] === 'checkout' && call.args.includes('--detach'));
    assert.ok(checkout, 'the candidate worktree was built');
    assert.equal(checkout.args.at(-1), 'f'.repeat(40), 'the candidate is the pushed head');
    assert.ok(progress.some((line) => /GitHub still says abc1234, origin\/feature is at fffffff: measuring the branch as pushed/u.test(line)), progress.join('\n'));
  });

  it('keeps GitHub\'s word when the remote does not answer', async () => {
    const fx = fixture();
    await fx.run();
    const checkout = fx.ran('git').find((call) => call.args[0] === 'checkout' && call.args.includes('--detach'));
    assert.equal(checkout.args.at(-1), 'abc1234');
  });
});

describe('a project log that carries a row twice', () => {
  /** The fixture's git, with the candidate's checkout carrying this log. */
  const withLog = (fx, text) => (args, opts = {}) => {
    const answer = fx.git(args, opts);
    if (args[0] === 'checkout' && args.includes('--detach')) {
      const log = join(opts.cwd, 'docs', 'project', 'project_log.md');
      mkdirSync(dirname(log), { recursive: true });
      writeFileSync(log, text);
    }
    return answer;
  };
  const HEAD = '| date | programme | project | outcome | summary | doc | pointer |\n|---|---|---|---|---|---|---|\n';
  const ROW = '| 2026-10-10 | staff | link-counts | delivered | s | none | #1 |\n';

  it('is red, naming the row and what to do, and measures nothing', async () => {
    const fx = fixture();
    try {
      const result = await fx.run({ git: withLog(fx, `${HEAD}${ROW}${ROW}`) });
      assert.equal(result.stopped_at, 'project-log');
      assert.equal(result.verdict, 'red');
      assert.equal(result.reason, 'project_log.md carries the same row twice: 2026-10-10 staff link-counts — delete the copy and push');
      assert.deepEqual(fx.ran('suite'), [], 'nothing is measured on a tree that carries the copy');
    } finally { fx.cleanup(); }
  });

  it('one of each is not a stop', async () => {
    const fx = fixture();
    try {
      const result = await fx.run({ git: withLog(fx, `${HEAD}${ROW}`) });
      assert.equal(result.stopped_at, null, JSON.stringify(result));
    } finally { fx.cleanup(); }
  });
});

describe('derived artifacts are regenerated after the base is merged in', () => {
  const declared = (fx, derived) => writeJson(join(fx.mcHome, 'repo-gates.json'), {
    repo: { prepare: null, prepare_why: 'a test', extra_gates: [], merge_log: null, derived },
  });
  /** The fixture's git, with `status` answering what the commands left. */
  const withStatus = (fx, porcelain) => {
    let committed = false;
    return (args, opts = {}) => {
      if (args[0] === 'commit') committed = true;
      if (args[0] === 'status') {
        fx.calls.push({ tool: 'git', args, cwd: opts.cwd });
        return { status: 0, stdout: committed ? '' : porcelain, stderr: '' };
      }
      return fx.git(args, opts);
    };
  };

  it('runs the declared commands in the candidate after the merge, and commits dirt inside the paths', async () => {
    const fx = fixture();
    try {
      declared(fx, [{ command: 'true', paths: ['docs/sql/'] }]);
      const result = await fx.run({ git: withStatus(fx, ' M docs/sql/snapshot.json\n') });
      assert.equal(result.stopped_at, null, JSON.stringify(result));
      assert.deepEqual(result.derived.regenerated, ['docs/sql/snapshot.json']);
      assert.equal(result.derived.commit, 'cand2222');
      const order = fx.calls.map((call) => `${call.tool}:${call.args?.[0] ?? ''}`);
      assert.ok(order.indexOf('git:merge') < order.indexOf('git:commit'), 'committed after the base was merged in');
      assert.ok(order.indexOf('git:commit') < order.indexOf('suite:'), 'and before the suite measures');
      const commit = fx.calls.find((call) => call.args?.[0] === 'commit');
      assert.match(commit.cwd, /\/candidate$/u, 'in the candidate, not in the repository');
    } finally { fx.cleanup(); }
  });

  it('a clean tree after regenerating commits nothing', async () => {
    const fx = fixture();
    try {
      declared(fx, [{ command: 'true', paths: ['docs/sql/'] }]);
      const result = await fx.run({ git: withStatus(fx, '') });
      assert.equal(result.stopped_at, null, JSON.stringify(result));
      assert.equal(result.derived.commit, null);
      assert.equal(fx.calls.some((call) => call.args?.[0] === 'commit'), false);
    } finally { fx.cleanup(); }
  });

  it('dirt outside the declared paths is a red verdict with the names', async () => {
    const fx = fixture();
    try {
      declared(fx, [{ command: 'true', paths: ['docs/sql/'] }]);
      const result = await fx.run({ git: withStatus(fx, ' M docs/sql/snapshot.json\n M src/app.js\n') });
      assert.equal(result.stopped_at, 'derived-outside');
      assert.equal(result.verdict, 'red');
      assert.match(result.reason, /src\/app\.js/u);
      assert.deepEqual(result.derived.outside, ['src/app.js']);
      assert.deepEqual(fx.ran('suite'), [], 'nothing is measured on a tree nobody declared');
      assert.equal(fx.calls.some((call) => call.args?.[0] === 'commit'), false);
    } finally { fx.cleanup(); }
  });

  it('takes derived from the candidate\'s own declaration when the repository has none (the merger\'s bare repository)', async () => {
    const fx = fixture();
    try {
      // Nothing in the repository directory or the operator table declares
      // `derived`; only the tree the base merge leaves in the candidate does.
      const status = withStatus(fx, ' M docs/sql/snapshot.json\n');
      const git = (args, opts = {}) => {
        if (args[0] === 'merge') {
          mkdirSync(join(opts.cwd, '.mc'), { recursive: true });
          writeJson(join(opts.cwd, '.mc', 'test.json'), {
            prepare: null, prepare_why: 'a test', derived: [{ command: 'true', paths: ['docs/sql/'] }],
          });
        }
        return status(args, opts);
      };
      const result = await fx.run({ git });
      assert.equal(result.stopped_at, null, JSON.stringify(result));
      assert.deepEqual(result.derived?.commands, ['true'], 'the round record shows the derived step');
      assert.deepEqual(result.derived.regenerated, ['docs/sql/snapshot.json']);
      assert.equal(result.derived.commit, 'cand2222');
      assert.deepEqual(result.declaration.derived.map((item) => item.command), ['true'], 'the recorded declaration is the candidate\'s');
    } finally { fx.cleanup(); }
  });

  it('a repository that declares none runs none', async () => {
    const fx = fixture();
    try {
      const result = await fx.run();
      assert.equal(result.derived, null);
      assert.equal(fx.calls.some((call) => call.args?.[0] === 'commit'), false);
    } finally { fx.cleanup(); }
  });
});

describe('the round awaits its children (merger-hardening step 4)', () => {
  it('a git and gh that answer with promises give the same round as sync ones', async () => {
    const fx = fixture({ changed: ['tests/a.test.js'] });
    try {
      const later = (fn) => (args, opts) => new Promise((resolve) => { setImmediate(() => resolve(fn(args, opts))); });
      const report = await fx.run({ git: later(fx.git), gh: later(fx.gh) });
      assert.equal(report.ok, true, report.reason || '');
      assert.equal(report.pr.head_sha, 'abc1234');
      assert.equal(report.base.commit, 'base1111');
      assert.equal(report.candidate.commit, 'cand2222');
      assert.deepEqual(report.pr_tests.files, ['tests/a.test.js']);
      assert.deepEqual(fx.ran('git').filter(({ args }) => args[0] === 'checkout').map(({ args }) => args), [['checkout', '--detach', 'abc1234']], 'the candidate stays detached');
    } finally { fx.cleanup(); }
  });

  it('with signals: false the round installs no SIGINT or SIGTERM handler', async () => {
    const fx = fixture();
    try {
      const before = { SIGINT: process.listenerCount('SIGINT'), SIGTERM: process.listenerCount('SIGTERM') };
      const seen = [];
      const suite = (options) => {
        seen.push({ SIGINT: process.listenerCount('SIGINT'), SIGTERM: process.listenerCount('SIGTERM') });
        return fx.suite(options);
      };
      assert.equal((await fx.run({ suite, signals: false })).ok, true);
      assert.equal((await fx.run({ suite })).ok, true);
      assert.deepEqual(seen[0], before, 'signals: false added a handler');
      assert.deepEqual(seen[1], { SIGINT: before.SIGINT + 1, SIGTERM: before.SIGTERM + 1 }, 'the default still installs one');
      assert.deepEqual({ SIGINT: process.listenerCount('SIGINT'), SIGTERM: process.listenerCount('SIGTERM') }, before, 'and takes it off again');
    } finally { fx.cleanup(); }
  });
});

describe('the suite\'s environment and its time', () => {
  it('selectFiles: main_only leaves a pull request\'s selection, unless it is all that was selected', async () => {
    const select = (files, mainOnly) => selectFiles({ command: `printf '%s' '${JSON.stringify({ files })}'`, cwd: tmpdir(), env: process.env, say: () => {}, mainOnly });
    assert.deepEqual((await select(['a.test.js', 'ratchet.test.js'], ['ratchet.test.js'])).files, ['a.test.js']);
    assert.deepEqual((await select(['ratchet.test.js'], ['ratchet.test.js'])).files, ['ratchet.test.js']);
    assert.deepEqual((await select(['a.test.js', 'ratchet.test.js'])).files, ['a.test.js', 'ratchet.test.js']);
  });

  it('directGitDir: a link to the toolchain git on macOS, nothing elsewhere or when none answers', () => {
    const home = mkdtempSync(join(tmpdir(), 'mc-direct-git-'));
    try {
      const target = join(home, 'real-git'); writeFileSync(target, '');
      assert.equal(directGitDir({ home, platform: 'linux', target: () => target }), null);
      assert.equal(directGitDir({ home, platform: 'darwin', target: () => null }), null);
      const dir = directGitDir({ home, platform: 'darwin', target: () => target });
      assert.equal(dir, join(home, 'direct-git'));
      assert.equal(readlinkSync(join(dir, 'git')), target);
      assert.equal(directGitDir({ home, platform: 'darwin', target: () => target }), dir, 'a second suite finds the link');
    } finally { rmSync(home, { recursive: true, force: true }); }
  });

  it('suiteEnv: a suite never inherits the runner\'s own ~/mc or a nested test context', () => {
  const env = suiteEnv({ MC_WORK_ROOT: '/Users/me/mc', MC_HOME: '/Users/me/.memoro/mc', NODE_TEST_CONTEXT: 'child', MC_REPOS_HOME: '/Users/me', PATH: '/bin' });
  // MC_TEST_MODE: no suite reaches the user's keychain (the secret-tool children of B5, 2026-11-15).
  assert.deepEqual(env, { MC_REPOS_HOME: '/Users/me', MC_TEST_MODE: '1', PATH: '/bin' });
  assert.equal(suiteEnv({}).MC_TEST_MODE, '1');
});

  it('suiteTimeoutMs: an hour, or MC_GATE_SUITE_MINUTES when it is a positive number', () => {
  assert.equal(suiteTimeoutMs({}), 60 * 60_000);
  assert.equal(suiteTimeoutMs({ MC_GATE_SUITE_MINUTES: '5' }), 5 * 60_000);
  assert.equal(suiteTimeoutMs({ MC_GATE_SUITE_MINUTES: '0' }), 60 * 60_000);
  assert.equal(suiteTimeoutMs({ MC_GATE_SUITE_MINUTES: 'soon' }), 60 * 60_000);
});
});

describe('the selected files run in their resource classes', () => {
  it('realTests runs a classed file in its own process after the standard batch, as one result', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mc-batches-'));
    try {
      writeFileSync(join(dir, 'a.test.js'), "import { test } from 'node:test'; test('a', () => {});\n");
      writeFileSync(join(dir, 'db.test.js'), "import { test } from 'node:test'; test('db', () => { throw new Error('no'); });\n");
      const run = await realTests({ cwd: dir, files: ['a.test.js', 'db.test.js'], flags: ['--no-warnings'], env: { PATH: process.env.PATH }, classes: { 'db.test.js': 'sqlite' }, lanes: 2 });
      const totals = tapTotals(run.tap);
      assert.equal(totals.runs, 2, 'two processes, two summaries');
      assert.equal(totals.tests, 2);
      assert.equal(totals.fail, 1);
      assert.notEqual(run.code, 0, 'the red batch\'s exit is the result\'s');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('a test that never ends is a red by name in a real child\'s receipt, and the run ends', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mc-hang-'));
    try {
      writeFileSync(join(dir, 'hang.test.js'), "import { test } from 'node:test';\ntest('hangs', async () => { setInterval(() => {}, 1000); await new Promise(() => {}); });\ntest('after', () => {});\n");
      writeFileSync(join(dir, 'ok.test.js'), "import { test } from 'node:test'; test('ok', () => {});\n");
      // The real short hanging child, through the receipt mechanism (one child, no round ceiling):
      // red by name, the two quick tests pass, and the batch record says what the child was given.
      const { receipt: hung, result: hungRun } = await receiptThrough(dir, ['hang.test.js', 'ok.test.js'], ['--no-warnings', '--test-timeout=300'], 'hang-run');
      assert.equal(hung.outcome, 'red', 'a test that never ends is red in the receipt');
      assert.equal(hung.stopped_at, null, 'the child closed on its own, not at the round ceiling');
      assert.deepEqual(hungRun.red_tests.map((test) => test.name), ['hangs']);
      assert.match(hungRun.red_tests[0].error.join(' '), /test timed out after 300ms/u, 'named by the run\'s own timeout, at the 300 ms it was given');
      assert.equal(hung.execution.tests.totals.pass, 2, 'the other tests, in both files, still pass');
      const [batch, ...settled] = hung.execution.tests.batches;
      assert.deepEqual(batch.files, ['hang.test.js', 'ok.test.js']);
      assert.equal(batch.timeoutMs, 300);
      assert.equal(batch.timeoutSource, 'declaration');
      assert.equal(batch.nodeVersion, process.version);
      assert.equal(batch.resource, 'standard');
      assert.ok(batch.argv.indexOf('--test-timeout=300') < batch.argv.indexOf('hang.test.js'), batch.argv.join(' '));
      assert.ok(batch.argv.includes('--test-force-exit') && batch.argv.includes('--no-warnings'), batch.argv.join(' '));
      // The red file is settled alone on the candidate, a second real launch under the same policy, and it is recorded.
      assert.deepEqual(settled.map((one) => one.files), [['hang.test.js']]);
      assert.deepEqual(settled.map((one) => one.timeoutMs), [300]);
      assert.equal(hung.coverage.execution.timeoutMs, 300);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, { timeout: 20_000 });

  it('a quick real child under the same declared timeout is a complete green receipt with matching metadata', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mc-quick-'));
    try {
      writeFileSync(join(dir, 'ok.test.js'), "import { test } from 'node:test'; test('ok', () => {});\n");
      const { receipt: quick } = await receiptThrough(dir, ['ok.test.js'], ['--no-warnings', '--test-timeout=300'], 'quick-run');
      assert.equal(quick.outcome, 'green');
      assert.equal(quick.exit, 0);
      assert.deepEqual(quick.coverage.execution, { timeoutMs: 300, timeoutSource: 'declaration', forceExit: true, nodeVersion: process.version });
      assert.equal(quick.execution.tests.batches.length, 1);
      assert.equal(quick.execution.tests.batches[0].timeoutMs, 300);
      assert.deepEqual(quick.execution.tests.batches[0].files, ['ok.test.js']);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, { timeout: 20_000 });

  it('timeout policy: the requested flags and the effective timeout are resolved once, each with its provenance', () => {
    const plan = (flags, script = null) => resolveTestPlan({ flags, script });
    // A declared timeout is the declaration's; the same flags as they are requested.
    assert.deepEqual(plan(['--import', './x.mjs', '--test-timeout=1000']).timeout, { ms: 1000, source: 'declaration' });
    assert.deepEqual(plan(['--import', './x.mjs', '--test-timeout', '1000']).timeout, { ms: 1000, source: 'declaration' });
    // With nothing declared, the test script's timeout stands, with its loader.
    assert.deepEqual(plan([], 'node --test --import ./x.mjs --test-timeout=1000 \'tests/**/*.test.js\''),
      { flags: ['--import', './x.mjs', '--test-timeout=1000'], timeout: { ms: 1000, source: 'script' }, invalid: null, concurrencyDeclared: false });
    // Neither states one: the round's own default, never Node's unlimited.
    assert.deepEqual(plan(['--import', './x.mjs']).timeout, { ms: TEST_TIMEOUT_MS, source: 'default' });
    assert.deepEqual(plan([], 'node --test --import ./x.mjs tests/').timeout, { ms: TEST_TIMEOUT_MS, source: 'default' });
    // A declared array that states no timeout is not completed by the script's.
    assert.deepEqual(plan(['--import', './x.mjs'], 'node --test --test-timeout=1000 tests/').timeout, { ms: TEST_TIMEOUT_MS, source: 'default' });
    // A script timeout that is not a positive integer is no declaration; a declared one that is not refuses, spawning nothing.
    assert.deepEqual(plan([], 'node --test --test-timeout=0 tests/').timeout, { ms: TEST_TIMEOUT_MS, source: 'default' });
    assert.match(plan(['--test-timeout=0']).invalid, /not a positive number of milliseconds/u);
    assert.match(plan(['--test-timeout=1000', '--test-timeout=2000']).invalid, /exactly one positive --test-timeout or none/u);
    assert.match(plan([], 'node --test --test-timeout=1000 --test-timeout=2000 tests/').invalid, /exactly one positive/u);
    assert.equal(plan(['--test-timeout=1000']).invalid, null);
    // Lanes are not identity: the same policy at other lanes is the same execution identity.
    assert.deepEqual(executionIdentity(plan(['--test-timeout=1000'])), { timeoutMs: 1000, timeoutSource: 'declaration', forceExit: true, nodeVersion: process.version });
  });

  it('timeout policy: the argv a batch spawns carries its one effective timeout, and the loader and forced exit, before the file paths', () => {
    const plan = resolveTestPlan({ flags: ['--import', './tests/_isolate-home.mjs', '--test-timeout', '1000', '--test-concurrency=3'] });
    const argv = nodeTestArgv({ plan, files: ['a.test.js', 'b.test.js'], lanes: 2, reporters: ['--test-reporter=tap'], stdioBlocking: 'stdio.mjs' });
    assert.deepEqual(argv, ['--test', '--test-reporter=tap', '--test-timeout=1000', '--test-force-exit', '--import', 'stdio.mjs',
      '--import', './tests/_isolate-home.mjs', '--test-concurrency=3', 'a.test.js', 'b.test.js']);
    assert.equal(executedTimeoutOf(argv), 1000);
    // Undeclared: the default is what is given, and its lanes are the batch's.
    const undeclared = nodeTestArgv({ plan: resolveTestPlan({}), files: ['a.test.js'], lanes: 4, stdioBlocking: 'stdio.mjs' });
    assert.deepEqual(undeclared, ['--test', '--test-concurrency=4', `--test-timeout=${TEST_TIMEOUT_MS}`, '--test-force-exit', '--import', 'stdio.mjs', 'a.test.js']);
    assert.equal(executedTimeoutOf(undeclared), TEST_TIMEOUT_MS);
  });

  it('realTests: a test cut at its limit is kept in the work root\'s too-slow file, and goes when it passes under it', async () => {
    // The real path: node reports each test's file resolved, and the row is relative to the cwd.
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'mc-too-slow-')));
    try {
      const tsv = join(dir, 'work', 'runner', 'too-slow', 'r.tsv');
      const times = { root: join(dir, 'home'), repo: 'r', where: '#7' };
      const env = { PATH: process.env.PATH, MC_WORK_ROOT: join(dir, 'work') };
      // Before the run: `quick` was cut once, and so was a test this run does not reach.
      mkdirSync(dirname(tsv), { recursive: true });
      const seen = '2026-11-03T10:00:00.000Z';
      writeFileSync(tsv, `file\ttest\tfirst_seen\tlast_seen\twhere\tlimit_ms\nslow.test.js\tquick\t${seen}\t${seen}\tgate\t100\nother.test.js\tx\t${seen}\t${seen}\tgate\t100\n`);
      writeFileSync(join(dir, 'slow.test.js'), "import { test } from 'node:test';\ntest('slow', async () => { await new Promise((r) => setTimeout(r, 2000)); });\ntest('quick', () => {});\n");
      await realTests({ cwd: dir, files: ['slow.test.js'], flags: ['--no-warnings', '--test-timeout=100'], env, times });
      const rows = readFileSync(tsv, 'utf8').trim().split('\n').map((line) => line.split('\t'));
      assert.equal(rows[0].join(','), 'file,test,first_seen,last_seen,where,limit_ms');
      assert.deepEqual(rows.slice(1).map((row) => [row[0], row[1], row[4], row[5]]), [
        ['other.test.js', 'x', 'gate', '100'],
        ['slow.test.js', 'slow', '#7', '100'],
      ], 'the test cut is added, the one that passed under its limit is gone, the one not run stays');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, { timeout: 20_000 });

  it('realTests: a round stopped from outside kills its test process at once', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mc-abort-'));
    try {
      writeFileSync(join(dir, 'slow.test.js'), "import { test } from 'node:test';\ntest('slow', async () => { await new Promise((r) => setTimeout(r, 60_000)); });\n");
      const controller = new AbortController();
      setTimeout(() => controller.abort(), 300);
      const started = Date.now();
      const run = await realTests({ cwd: dir, files: ['slow.test.js'], flags: ['--no-warnings'], env: { PATH: process.env.PATH }, lanes: 1, signal: controller.signal });
      assert.equal(run.aborted, true);
      assert.ok(Date.now() - started < 10_000, 'killed, not waited out');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, { timeout: 20_000 });

  it('realTests: a batch whose output was cut short is not counted passed, whatever its exit said', async () => {
    // Two resource classes, so two batches: the sqlite file's batch is cut, its exit reads 0 and its summary is clean.
    const run = await realTests({ cwd: '/work', files: ['a.test.js', 'db.test.js'], flags: ['--no-warnings'], lanes: 2, classes: { 'db.test.js': 'sqlite' },
      runBatch: async ({ files }) => (files.includes('db.test.js')
        ? { code: 0, tap: '# tests 1\n# pass 1\n# fail 0\n', cut: ['db.test.js'] }
        : { code: 0, tap: '# tests 1\n# pass 1\n# fail 0\n' }) });
    assert.deepEqual(run.cut, ['db.test.js']);
    assert.notEqual(run.code, 0);
  });

  it('realTests: a batch whose times file starts a file and never ends it is cut, code -1, whatever its exit said', async () => {
    // The node the batch spawns is a fake: it writes the times file its `--test-reporter-destination` names, with
    // `quits.test.js` started and no done line, and exits 0. A real node would have reported the file done.
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'mc-cut-batch-')));
    const realExecPath = process.execPath;
    try {
      const fakeNode = join(dir, 'fake-node');
      writeFileSync(fakeNode, [
        '#!/bin/sh',
        'for a in "$@"; do',
        '  case "$a" in --test-reporter-destination=*.jsonl) dest="${a#--test-reporter-destination=}" ;; esac',
        'done',
        `printf '%s\\n' '{"file":"${join(dir, 'quits.test.js')}","started":true}' > "$dest"`,
        'exit 0',
      ].join('\n') + '\n', { mode: 0o755 });
      const env = { PATH: process.env.PATH, MC_WORK_ROOT: join(dir, 'work') };
      const times = { root: join(dir, 'home'), repo: 'r', where: '#1' };
      process.execPath = fakeNode;
      const run = await realTests({ cwd: dir, files: ['quits.test.js'], flags: ['--no-warnings'], env, lanes: 1, times });
      assert.deepEqual(run.cut, ['quits.test.js']);
      assert.equal(run.code, -1, 'the exit was 0, and the cut makes it an unknown exit');
    } finally { process.execPath = realExecPath; rmSync(dir, { recursive: true, force: true }); }
  }, { timeout: 20_000 });

  it('realSuite: a whole suite whose times file starts a file and never ends it is cut, code -1, with that file named', async () => {
    // The same times file, for a suite command that names no files: the file it started is what the cut names.
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'mc-cut-suite-')));
    try {
      const env = { PATH: process.env.PATH, MC_WORK_ROOT: join(dir, 'work') };
      const started = () => `${JSON.stringify({ file: join(dir, 'quits.test.js'), started: true })}\n`;
      const times = { root: join(dir, 'home'), repo: 'r', where: '#1', track: (file) => writeFileSync(file, started()) };
      const run = await realSuite({ cwd: dir, command: 'node -e 0', env, lanes: 1, times });
      assert.equal(run.cut.length, 1, 'the one file the times file says never ended');
      assert.match(run.cut[0], /quits\.test\.js$/u);
      assert.equal(run.code, -1);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, { timeout: 20_000 });

  it('realTests: a file that only calls a helper which defines its tests is whole, not cut', async () => {
    // Node names the helper, not the file that calls it, on each test's start and done lines; the file's own ended line says it ran whole.
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'mc-helper-suite-')));
    try {
      writeFileSync(join(dir, '_helper.js'), [
        "import { describe, test } from 'node:test';",
        "export function suite() { describe('helper suite', () => { test('first', () => {}); test('second', () => {}); }); }",
      ].join('\n'));
      writeFileSync(join(dir, 'one.test.js'), "import { suite } from './_helper.js';\nsuite();\n");
      const tracker = progressTracker();
      const times = { root: join(dir, 'home'), repo: 'fixture', where: 'gate', track: tracker.track, complete: tracker.complete };
      const env = { PATH: process.env.PATH, MC_WORK_ROOT: join(dir, 'work') };
      const run = await realTests({ cwd: dir, files: ['one.test.js'], flags: ['--no-warnings'], env, lanes: 1, times });
      assert.deepEqual(run.cut, [], 'the file that only calls the helper was cut');
      assert.equal(tapTotals(run.tap).tests, 2, run.tap);
      assert.equal(run.code, 0, run.stderr);
      const progress = tracker.read();
      assert.ok(progress.finished.some((one) => one.file.endsWith('/_helper.js')), `node did not name the helper: ${JSON.stringify(progress)}`);
      assert.deepEqual(outputCut(['one.test.js'], { progress }), []);
      assert.deepEqual(fileOutcomes(['one.test.js'], { progress, outcomes: tracker.outcomes() }).map((one) => one.outcome), ['passed']);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, { timeout: 20_000 });

  it('realSuite: a test file\'s process that exited is seen while node still holds its report behind a slower file', async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'mc-suite-beat-')));
    try {
      const flag = join(dir, 'release');
      writeFileSync(join(dir, 'a-slow.test.js'), [
        "import test from 'node:test';",
        "import { existsSync } from 'node:fs';",
        `test('waits', async () => { while (!existsSync(${JSON.stringify(flag)})) await new Promise((resolve) => setTimeout(resolve, 20)); });`,
      ].join('\n'));
      writeFileSync(join(dir, 'b-fast.test.js'), "import test from 'node:test';\ntest('fast', () => {});\n");
      const tracker = progressTracker();
      const times = { root: join(dir, 'home'), repo: 'r', where: 'full', track: tracker.track, complete: tracker.complete,
        trackProcesses: tracker.trackProcesses, completeProcesses: tracker.completeProcesses };
      const env = { PATH: process.env.PATH, MC_WORK_ROOT: join(dir, 'work') };
      const run = realSuite({ cwd: dir, command: 'node --test --test-concurrency=2 a-slow.test.js b-fast.test.js', env, lanes: 2, times });
      // Node starts the two processes side by side: on a loaded host the fast one can exit before the slow one has written its start.
      let seen = tracker.processes();
      for (let i = 0; i < 500 && !(seen.exited > 0 && seen.running.length > 0); i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 20));
        seen = tracker.processes();
      }
      const reported = tracker.read();
      writeFileSync(flag, '');
      const done = await run;
      assert.equal(done.code, 0, done.tap);
      assert.equal(seen.exited, 1, 'the fast file\'s process was never seen to exit');
      assert.deepEqual(seen.running.map((file) => basename(file)), ['a-slow.test.js']);
      // The premise of the heartbeat: the reporter has nothing yet.
      assert.deepEqual(reported.finished, [], 'node reported the fast file ahead of the slow one');
      assert.equal(tracker.processes().exited, 2);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, { timeout: 20_000 });

  // Martin, 2026-11-14: a running measurement never looks stuck — files done
  // of files, elapsed and reds so far, at least once a minute.
  it('realSuite: says how far a whole suite has got at each interval, with files done and running', async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'mc-suite-progress-')));
    try {
      const flag = join(dir, 'release');
      writeFileSync(join(dir, 'a-slow.test.js'), [
        "import test from 'node:test';",
        "import { existsSync } from 'node:fs';",
        `test('waits', async () => { while (!existsSync(${JSON.stringify(flag)})) await new Promise((resolve) => setTimeout(resolve, 20)); });`,
      ].join('\n'));
      writeFileSync(join(dir, 'b-fast.test.js'), "import test from 'node:test';\ntest('fast', () => {});\n");
      const tracker = progressTracker();
      const times = { root: join(dir, 'home'), repo: 'r', where: 'full', track: tracker.track, complete: tracker.complete,
        trackProcesses: tracker.trackProcesses, completeProcesses: tracker.completeProcesses };
      const env = { PATH: process.env.PATH, MC_WORK_ROOT: join(dir, 'work') };
      const lines = [];
      const run = realSuite({ cwd: dir, command: 'node --test --test-concurrency=2 a-slow.test.js b-fast.test.js', env, lanes: 2, times, progressMs: 100, onLine: (line) => lines.push(line) });
      for (let i = 0; i < 500 && lines.filter((line) => /^progress — 1 test files done, 1 running/u.test(line)).length < 2; i += 1) await new Promise((resolve) => setTimeout(resolve, 20));
      writeFileSync(flag, '');
      const done = await run;
      assert.equal(done.code, 0, done.tap);
      const progress = lines.filter((line) => line.startsWith('progress —'));
      assert.ok(progress.length >= 2, `a line at each interval: ${JSON.stringify(lines)}`);
      for (const line of progress) assert.match(line, /^progress — \d+ test files done(, \d running)?, 0 red so far, \d+ s elapsed$/u);
      assert.ok(progress.some((line) => /1 test files done, 1 running/u.test(line)), `the fast file done, the slow one running: ${progress.join(' | ')}`);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, { timeout: 20_000 });

  it('realTests: says how far a batch of files has got at each interval — files done of files, running, reds so far', async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'mc-batch-progress-')));
    try {
      const flag = join(dir, 'release');
      writeFileSync(join(dir, 'a-slow.test.js'), [
        "import test from 'node:test';",
        "import { existsSync } from 'node:fs';",
        `test('waits', async () => { while (!existsSync(${JSON.stringify(flag)})) await new Promise((resolve) => setTimeout(resolve, 20)); });`,
      ].join('\n'));
      writeFileSync(join(dir, 'b-fast.test.js'), "import test from 'node:test';\ntest('fast', () => {});\n");
      const tracker = progressTracker();
      const times = { root: join(dir, 'home'), repo: 'r', where: 'full', track: tracker.track, complete: tracker.complete,
        trackProcesses: tracker.trackProcesses, completeProcesses: tracker.completeProcesses };
      const env = { PATH: process.env.PATH, MC_WORK_ROOT: join(dir, 'work') };
      const lines = [];
      const run = realTests({ cwd: dir, files: ['a-slow.test.js', 'b-fast.test.js'], env, lanes: 2, times, progressMs: 100, onLine: (line) => lines.push(line) });
      for (let i = 0; i < 500 && lines.filter((line) => /^progress — 1 of 2 test files done, 1 running/u.test(line)).length < 2; i += 1) await new Promise((resolve) => setTimeout(resolve, 20));
      writeFileSync(flag, '');
      const done = await run;
      assert.equal(done.code, 0, done.tap);
      const progress = lines.filter((line) => line.startsWith('progress —'));
      for (const line of progress) assert.match(line, /^progress — \d+ of 2 test files done(, \d running)?, 0 red so far, \d+ s elapsed$/u);
      assert.ok(progress.some((line) => /1 of 2 test files done, 1 running/u.test(line)), `the fast file done, the slow one running: ${JSON.stringify(lines)}`);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, { timeout: 20_000 });

  it('suiteProgressLine: counts a failed test once, not the suites that failed because of it', () => {
    const tap = [
      'TAP version 13',
      '# Subtest: outer',
      '    # Subtest: leaf one',
      '    not ok 1 - leaf one',
      '      ---',
      '      duration_ms: 1',
      '      ...',
      '    # Subtest: leaf two',
      '    ok 2 - leaf two',
      'not ok 1 - outer',
    ].join('\n');
    const dir = mkdtempSync(join(tmpdir(), 'mc-beat-'));
    try {
      const beat = join(dir, 'beat.jsonl');
      writeFileSync(beat, [
        { file: '/a.test.js', pid: 1, process: 'started' }, { file: '/a.test.js', pid: 1, process: 'exited' },
        { file: '/b.test.js', pid: 2, process: 'started' },
      ].map((entry) => JSON.stringify(entry)).join('\n'));
      assert.equal(
        suiteProgressLine({ beatFile: beat, tap, startedAt: 0, total: 250, now: 125_000 }),
        'progress — 1 of ~250 test files done, 1 running, 1 red so far, 2 min 5 s elapsed',
      );
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('realTests: a round already stopped spawns nothing', async () => {
    const controller = new AbortController();
    controller.abort(new Error('stop here'));
    const run = await realTests({ cwd: tmpdir(), files: ['never.test.js'], flags: ['--no-warnings'], env: { PATH: process.env.PATH }, signal: controller.signal });
    assert.equal(run.aborted, true);
    assert.equal(run.tap, '');
  });

  it('TEST_TIMEOUT_MS: ten minutes, the default per-test timeout of every selected file', () => {
    assert.equal(TEST_TIMEOUT_MS, 600_000);
  });

  it('testBatches: standard first at the lanes, then sqlite at the lanes and heavy one file at a time', () => {
    const files = ['a.test.js', 'db.test.js', 'b.test.js', 'build.test.js', 'odd.test.js'];
    const classes = { 'db.test.js': 'sqlite', 'build.test.js': 'heavy', 'odd.test.js': 'mystery' };
    assert.deepEqual(testBatches(files, classes, 4), [
      { name: 'standard', files: ['a.test.js', 'b.test.js', 'odd.test.js'], lanes: 4 },
      { name: 'sqlite', files: ['db.test.js'], lanes: 4 },
      { name: 'heavy', files: ['build.test.js'], lanes: 1 },
    ]);
    assert.deepEqual(testBatches(['a.test.js'], {}, 3), [{ name: 'standard', files: ['a.test.js'], lanes: 3 }]);
    assert.deepEqual(testBatches(['db.test.js'], { 'db.test.js': 'sqlite' }, 3), [{ name: 'sqlite', files: ['db.test.js'], lanes: 3 }]);
    assert.deepEqual(testBatches(['build.test.js'], { 'build.test.js': 'heavy' }, 3), [{ name: 'heavy', files: ['build.test.js'], lanes: 1 }]);
    assert.deepEqual(testBatches([], {}, 3), []);
  });
});

describe('the round stall rule in every phase, whatever child is stuck', () => {
  const CEILING_MS = 1500;
  function declare(fx, extra = {}) {
    writeJson(join(fx.mcHome, 'repo-gates.json'), { repo: {
      prepare: null, prepare_why: 'no dependencies', select: null, select_why: 'fixture',
      extra_gates: [], merge_log: null, round_timeout_ms: CEILING_MS, round_timeout_why: 'fixture', ...extra,
    } });
  }
  const selector = (commands = []) => `printf '%s\\n' '${JSON.stringify({ files: ['tests/a.test.js'], commands })}'`;
  const phases = [
    ['fetch', (fx, stuck) => ({ git: (args, opts) => args[0] === 'fetch' ? stuck() : fx.git(args, opts) })],
    ['pull request', (_fx, stuck) => ({ gh: stuck })],
    ['whole suite', (_fx, stuck) => ({ suite: stuck })],
    ['tests/a.test.js', (fx, stuck) => { declare(fx, { select: selector() }); return { tests: stuck }; }],
    ['npm run lint:x', (fx, stuck) => { declare(fx, { select: selector([{ packageScript: 'lint:x' }]) }); return { shell: stuck }; }],
    ['retry once', (fx, stuck) => {
      declare(fx, { select: selector([{ packageScript: 'lint:x' }]), retry_once: { gates: ['lint:x'] }, retry_once_why: 'fixture' });
      let call = 0;
      return { shell: () => call++ === 0 ? { status: 1 } : stuck() };
    }],
    ['tests/own.test.js', (fx, stuck) => { declare(fx, { select: selector() }); return { tests: options => options.files.includes('tests/own.test.js') ? stuck() : fx.tests(options) }; }],
  ];
  for (const [phase, make] of phases) {
    it(`a stuck child ${phase} stops stalled and releases the lane under the fixture clock`, async () => {
      const fx = fixture({ changed: ['tests/own.test.js'] });
      let now = 0;
      let poll;
      let report;
      let reached;
      const atChild = new Promise(resolve => { reached = resolve; });
      const stuck = () => { reached(); return new Promise(() => {}); };
      try {
        declare(fx);
        const round = fx.run({ ...make(fx, stuck), clock: () => now,
          armCeiling: (_fire, ms) => { assert.equal(ms, CEILING_MS); return () => {}; },
          armStall: (fire, ms) => { poll = fire; assert.equal(ms, ROUND_STALL_MS); return () => {}; },
        }).then(value => { report = value; });
        await atChild;
        poll(); // sample current progress before advancing the fixture clock
        now += ROUND_STALL_MS;
        poll();
        for (let i = 0; i < 8; i++) await new Promise(resolve => setImmediate(resolve));
        assert.ok(report, 'a child making no progress must end stalled under the fixture clock');
        await round;
        assert.equal(report.stopped_at, 'stalled');
        assert.match(report.reason, /no progress for 15 min/u);
        if (phase.includes('test.js') || phase.startsWith('npm')) assert.ok(report.reason.includes(phase), report.reason);
        assert.equal(runningRound({ root: fx.mcHome, lane: 'repo' }), null);
      } finally { fx.cleanup(); }
    });
  }
  for (const phase of ['prepare', 'selection', 'extra gates']) {
    it(`a real stuck child in ${phase} is stopped by the stall signal`, async () => {
      const fx = fixture();
      let now = 0;
      let poll;
      const flag = join(fx.root, 'flag');
      mkdirSync(flag);
      const watcher = watch(flag, () => {
        if (!existsSync(join(flag, 'started'))) return;
        poll();
        now = ROUND_STALL_MS;
        poll();
      });
      const sleeping = `: > '${join(flag, 'started')}' && exec sleep 60`;
      try {
        declare(fx, phase === 'prepare' ? { prepare: sleeping, prepare_why: 'fixture child' }
          : phase === 'selection' ? { select: sleeping, select_why: 'fixture child' }
          : { extra_gates: [{ name: 'sleeper', command: sleeping }] });
        const report = await fx.run({ clock: () => now, armCeiling: () => () => {},
          armStall: fire => { poll = fire; return () => {}; },
        });
        assert.equal(report.stopped_at, 'stalled');
        assert.ok(report.reason.includes(phase), report.reason);
        if (phase === 'extra gates') assert.ok(report.reason.includes(sleeping), report.reason);
        assert.equal(runningRound({ root: fx.mcHome, lane: 'repo' }), null);
      } finally { watcher.close(); fx.cleanup(); }
    });
  }

  it('file progress within the stall window keeps going past the ceiling and ends green', async () => {
    const fx = fixture();
    let now = 0;
    let ceiling;
    let poll;
    const lines = [];
    try {
      declare(fx, { select: selector() });
      const report = await fx.run({ clock: () => now, onProgress: line => lines.push(line),
        armCeiling: fire => { ceiling = fire; return () => {}; },
        armStall: fire => { poll = fire; return () => {}; },
        tests: async options => {
          const file = join(fx.root, 'progress.jsonl');
          options.times.track(file);
          now = 1000;
          writeFileSync(file, JSON.stringify({ file: join(options.cwd, 'tests/a.test.js'), done: true, ms: 1000 }));
          poll();
          now += ROUND_STALL_MS - 1;
          ceiling();
          poll();
          options.times.complete(file);
          return fx.tests(options);
        },
      });
      assert.equal(report.ok, true, report.reason);
      assert.ok(lines.some(line => /past its 2 s ceiling at load .*1 of 1 files finished, going on/u.test(line)), lines.join('\n'));
    } finally { fx.cleanup(); }
  });

  // 2026-11-13, mc-server: every full run was called stalled. node reports a
  // run's files in order, so a slow file ahead holds back every file behind
  // it, and memoro's runner drops mc's reporter altogether. Forward motion of
  // a whole suite is a test file's process exiting (`test-progress-preload.mjs`).
  it('a whole suite whose file processes go on exiting is not stalled while the reporter shows none; the one left running is named', async () => {
    const fx = fixture();
    let now = 0;
    let poll;
    try {
      declare(fx);
      const beat = join(fx.root, 'beat.jsonl');
      const report = await fx.run({ pr: null, full: true, clock: () => now, armCeiling: () => () => {},
        armStall: (fire) => { poll = fire; return () => {}; },
        suite: ({ cwd, times }) => {
          const write = (file, process) => appendFileSync(beat, `${JSON.stringify({ file: join(cwd, file), pid: 1, process })}\n`);
          times.trackProcesses(beat);
          write('tests/slow.test.js', 'started');
          write('tests/a.test.js', 'started');
          poll();
          // A file's process exits within the window: motion, though the
          // reporter never names a file.
          now += ROUND_STALL_MS - 1;
          write('tests/a.test.js', 'exited');
          poll();
          // A window from the start, not from that exit: a watchdog blind to
          // exits stops here, with b still in flight.
          now += ROUND_STALL_MS - 1;
          write('tests/b.test.js', 'started');
          poll();
          now += 1;
          write('tests/b.test.js', 'exited');
          poll();
          // Then a whole window with only the slow file left.
          now += ROUND_STALL_MS;
          poll();
          return new Promise(() => {});
        },
      });
      assert.equal(report.stopped_at, 'stalled');
      assert.match(report.reason, /files in flight: tests\/slow\.test\.js;/u);
    } finally { fx.cleanup(); }
  });

  // 2027-01-02, mc-server: memoro's `test:postgres-pilot` grew past the window
  // and was stopped twice while its test files went on finishing.
  it('a command gate whose own test files go on exiting is not stalled; the file left running is named', async () => {
    const fx = fixture();
    let now = 0;
    let poll;
    try {
      declare(fx, { select: selector([{ packageScript: 'test:own' }]) });
      const report = await fx.run({ clock: () => now, armCeiling: () => () => {},
        armStall: (fire) => { poll = fire; return () => {}; },
        shell: (_command, { cwd, env }) => {
          // The heartbeat as a test file's own process writes it, in the environment the gate was given.
          const { NODE_TEST_CONTEXT: _own, ...clean } = env;
          const exits = (file) => spawnSync(process.execPath, ['--test', file], { cwd, env: clean });
          mkdirSync(join(cwd, 'own'), { recursive: true });
          poll();
          for (const name of ['a', 'b']) {
            writeFileSync(join(cwd, `own/${name}.test.js`), '');
            now += ROUND_STALL_MS - 1;
            exits(`own/${name}.test.js`);
            poll();
          }
          appendFileSync(env.MC_TEST_PROGRESS, `${JSON.stringify({ file: join(cwd, 'own/slow.test.js'), pid: 1, process: 'started' })}\n`);
          now += ROUND_STALL_MS;
          poll();
          return new Promise(() => {});
        },
      });
      assert.equal(report.stopped_at, 'stalled');
      assert.match(report.reason, /files in flight: own\/slow\.test\.js; gates in flight: npm run test:own;/u);
    } finally { fx.cleanup(); }
  });
});

// A selector's stdout as the repository's selector prints it: two reasons on one
// file, a binding, impacts, a deferred member, a resource class, a pass-base gate
// and a gate that is unavailable without Docker. The normalised view is asserted
// separately from the raw bytes and the whole parsed content.
const SELECTOR_OUTPUT = {
  files: ['a.test.js', 'b.test.js', 'c.test.js'],
  deferred: ['e.test.js'],
  resourceClasses: { 'a.test.js': 'sqlite', 'b.test.js': 'standard', 'c.test.js': 'heavy' },
  impacts: { 'src/a.js': ['a.test.js'] },
  bindings: { 'a.test.js': { binding: 'src/a.js', matchedBy: 'path-prefix' } },
  why: { reason: null, selected_by: { 'a.test.js': ['imports:src/a.js', 'binding:src/a.js'], 'b.test.js': ['changed-test-file'] } },
  commands: [
    { id: 'lint', packageScript: 'lint', passBaseRef: true, selectedBy: ['changed:src/a.js'], needs: [] },
    { id: 'db', packageScript: 'check:db', selectedBy: ['binding:db'], needs: ['docker'], allowUnavailable: true, unavailableExitCode: 69 },
  ],
};

it('a selection keeps the selector output exactly, whole, independently of its normalised members', async () => {
  const text = `${JSON.stringify(SELECTOR_OUTPUT, null, 2)}\n`;
  const selected = await selectFiles({ command: 'selector', cwd: tmpdir(), env: process.env, say: () => {}, mainOnly: ['b.test.js'],
    run: async () => ({ status: 0, stdout: text, stderr: '' }) });
  assert.equal(selected.ok, true);
  // Raw: the bytes, their digest, and every field the selector said.
  assert.equal(selected.raw.text, text);
  assert.equal(selected.raw.sha256, createHash('sha256').update(text).digest('hex'));
  assert.deepEqual(selected.raw.content, SELECTOR_OUTPUT);
  // Normalised: what this gate runs, and what the pull-request filter took out.
  assert.deepEqual(selected.files, ['a.test.js', 'c.test.js']);
  assert.deepEqual(selected.mainOnlyExcluded, ['b.test.js']);
  assert.deepEqual(selected.classes, SELECTOR_OUTPUT.resourceClasses);
  assert.deepEqual(selected.commands, [
    { id: 'lint', packageScript: 'lint', passBaseRef: true, resourceClass: null, selectedBy: ['changed:src/a.js'], unavailableExitCode: null, needs: [] },
    { id: 'db', packageScript: 'check:db', passBaseRef: false, resourceClass: null, selectedBy: ['binding:db'], unavailableExitCode: 69, needs: ['docker'] },
  ]);
  // A selection that cannot be read keeps no raw output and runs nothing.
  const unreadable = await selectFiles({ command: 'selector', cwd: tmpdir(), env: process.env, say: () => {}, run: async () => ({ status: 0, stdout: '{"files":', stderr: '' }) });
  assert.equal(unreadable.ok, false);
  assert.equal(unreadable.raw, undefined);
});

// Both routes consume the repository's same change-scope answer. The fixture
// models Git; selectors and command execution are recorded at their boundaries.
describe('a merge checks the change, while the full run keeps everything', () => {
  it('a classified empty change completes the round and bare gate without inventing tests or commands', async () => {
    const fx = fixture({ changed: ['src/mc-cli.js'] });
    try {
      writeJson(join(fx.mcHome, 'repo-gates.json'), { repo: { prepare: null, prepare_why: 'fixture',
        select: 'change selector', pr_tests_flags: [], extra_gates: [] } });
      const select = request => selectFiles({ ...request, run: async () => ({ status: 0,
        stdout: JSON.stringify({ files: [], commands: [], why: { reason: 'change', unexplained: [] } }) }) });
      const forbidden = async () => { throw new Error('an empty scope must launch no check'); };
      const round = await fx.run({ select, tests: forbidden, suite: forbidden, shell: forbidden });
      assert.equal(round.ok, true, round.reason);
      assert.equal(round.selection.empty_change, true);
      assert.deepEqual(round.selection.selected, []);
      assert.equal(round.candidate.empty_change, true);
      assert.deepEqual(round.extra_gates, []);
      const session = await runSessionGate({ cwd: fx.repoPath, select: 'change selector', flags: [] },
        { snapshot: () => null, write: () => {}, select, tests: forbidden, shell: forbidden });
      assert.equal(session.ok, true, JSON.stringify(session));
      assert.deepEqual(session.coverage.files, round.selection.selected);
      assert.deepEqual(session.commands, round.extra_gates);
    } finally { fx.cleanup(); }
  });

  for (const repo of ['memoro', 'memoro-cli']) {
    it(`${repo}: merge, bare and whole-selection ask for the right scope`, async () => {
      const fx = fixture({ changed: ['src/route.js'] });
      try {
        const declaration = declarationFor(`/repos/${repo}`, { root: fx.mcHome, env: { MC_WORK_ROOT: fx.workRoot } }).declaration;
        writeJson(join(fx.mcHome, 'repo-gates.json'), { repo: { ...declaration, prepare: null, derived: [],
          pr_tests_flags: [], extra_gates: [{ name: 'legacy', command: 'must-not-run' }] } });
        const commands = [];
        const asked = [];
        const change = ['tests/route.test.js', ...(repo === 'memoro' ? ['tests/core.test.js'] : [])];
        const wide = [...change, 'tests/pin.test.js'];
        const select = request => {
          asked.push(request.command);
          return selectFiles({ ...request, run: async command => ({ status: 0, stdout: JSON.stringify({
            files: command.includes('--whole-selection') ? wide : change,
            commands: command.includes('--whole-selection') ? [{ packageScript: 'test:contract-audits' }, { packageScript: 'test:contract-d1-audits' }, { packageScript: 'test:browser-contracts' }, { packageScript: 'ci-binding' }] : [],
          }) }) });
        };
        const shell = async command => { commands.push(command); return { status: 0, stdout: '', stderr: '' }; };
        const round = await fx.run({ select, shell });
        assert.equal(round.ok, true, round.reason);
        assert.deepEqual(round.selection.selected, change);
        assert.equal(asked[0], declaration.select);
        assert.deepEqual(commands, []);
        for (const whole of [false, true]) {
          const files = [];
          const result = await runSessionGate({ cwd: fx.repoPath, select: whole ? declaration.select_whole : declaration.select, defer: false,
            flags: [], base: 'base1111' }, {
            snapshot: () => null, write: () => {}, select, shell,
            tests: async request => { files.push(...request.files); return { code: 0, tap: tapWith([], { tests: request.files.length }) }; },
          });
          assert.equal(result.ok, true, JSON.stringify(result));
          assert.deepEqual(files, whole ? wide : change);
        }
        assert.deepEqual(asked, [declaration.select, declaration.select, declaration.select_whole]);
        assert.deepEqual(commands, ["npm run 'test:contract-audits'", "npm run 'test:contract-d1-audits'", "npm run 'test:browser-contracts'", "npm run 'ci-binding'"]);
      } finally { fx.cleanup(); }
    });
  }
  it('hands off only a completed assertion file while the full plan is still running', async () => {
    const fx = fixture();
    const red = 'tests/a-ordinary.test.js', later = 'tests/z-deferred.test.js', retry = 'tests/retry.test.js', cut = 'tests/cut.test.js';
    const flag = join(fx.root, 'early'), retried = join(fx.root, 'retried'), ready = join(fx.root, 'ready');
    try {
      for (const kind of ['assertion', 'retry', 'cut']) {
        const files = kind === 'assertion' ? [red, later] : [kind === 'retry' ? retry : cut];
        const commands = [{ packageScript: 'ci-binding' }];
        writeJson(join(fx.mcHome, 'repo-gates.json'), { repo: { prepare: null, prepare_why: 'fixture',
          select_full: 'record full', select: 'record change', extra_gates: [], retry_once: { files: [retry] } } });
        const observed = [], invoked = [], gates = [], results = [];
        let finished = false;
        const report = await fx.run({ pr: null, full: true, isolated: true, holdLease: false,
          lanes: 2,
          select: request => selectFiles({ ...request, run: async () => ({ status: 0, stdout: JSON.stringify({ files, commands }) }) }),
          tests: async request => {
            invoked.push([...request.files]);
            for (const file of request.files) {
              const path = join(request.cwd, file);
              mkdirSync(dirname(path), { recursive: true });
              const body = file === red ? `test('assertion', async () => { for (let i = 0; i < 100 && !existsSync(${JSON.stringify(ready)}); i++) await new Promise(resolve => setTimeout(resolve, 10)); assert.equal(1, 2); });`
                : file === later ? `test('later still running', async () => { writeFileSync(${JSON.stringify(ready)}, '');
                    for (let i = 0; i < 100 && !existsSync(${JSON.stringify(flag)}); i++) await new Promise(resolve => setTimeout(resolve, 10));
                    assert.ok(existsSync(${JSON.stringify(flag)})); });`
                : file === retry ? `test('flips', () => { const seen = existsSync(${JSON.stringify(retried)}); writeFileSync(${JSON.stringify(retried)}, ''); assert.ok(seen); });`
                : "test('cut before summary', () => process.exit(0));";
              writeFileSync(path, `import test from 'node:test'; import assert from 'node:assert/strict'; import { existsSync, writeFileSync } from 'node:fs';\n${body}`);
            }
            const result = await realTests(request); results.push(result); return result;
          },
          onRed: member => { observed.push([member.file, member.commit, finished, member.tests[0].name]); writeFileSync(flag, ''); },
          shell: async command => { gates.push(command); return { status: 1, stdout: 'command red', stderr: '' }; },
        });
        finished = true;
        assert.deepEqual(report.selection.selected, files);
        assert.deepEqual(gates, ["npm run ci-binding"]);
        assert.equal(report.ok, false);
        if (kind === 'assertion') {
          assert.deepEqual(observed, [[red, 'base1111', false, 'assertion']], JSON.stringify({ report, results }, null, 2));
          assert.deepEqual(report.candidate.red_files, [red]);
          assert.deepEqual(report.candidate.totals, { tests: 2, pass: 1, fail: 1, cancelled: 0, runs: 1, finished: true });
          assert.deepEqual(invoked, [files]);
        } else {
          assert.deepEqual(observed, []);
          if (kind === 'retry') {
            assert.deepEqual(report.flipped.files, [retry]);
            assert.deepEqual(invoked, [[retry], [retry]]);
          } else assert.deepEqual(report.cut_files, [cut]);
        }
      }
    } finally { fx.cleanup(); }
  });

  it('the full plan retains ordinary, deferred and main-only tests plus every command suite', async () => {
    const fx = fixture();
    try {
      const all = ['tests/unit.test.js', 'tests/deferred.test.js', 'tests/main-only.test.js'];
      const commands = ['ci-binding', 'test:contract-audits', 'test:contract-d1-audits', 'test:browser-contracts'];
      writeJson(join(fx.mcHome, 'repo-gates.json'), { repo: { prepare: null, prepare_why: 'fixture',
        select: 'record change', select_full: 'record full', main_only: ['tests/main-only.test.js'], extra_gates: [],
        full_tests_imports: ['./scan-trace.mjs'] } });
      const asked = [];
      const ran = [];
      const report = await fx.run({ pr: null, full: true,
        select: request => { asked.push(request); return selectFiles({ ...request,
          run: async () => ({ status: 0, stdout: JSON.stringify({ files: all, commands: commands.map(packageScript => ({ packageScript })) }) }) }); },
        shell: async command => { ran.push(command); return { status: 0, stdout: '', stderr: '' }; },
      });
      assert.equal(report.ok, true, report.reason);
      assert.deepEqual(asked.map(({ command, mainOnly }) => ({ command, mainOnly })), [{ command: 'record full', mainOnly: [] }]);
      assert.deepEqual(report.selection.selected, all);
      assert.deepEqual(fx.ran('tests').flatMap(call => call.files), all);
      assert.deepEqual(fx.ran('tests').map(call => call.flags), [['--import', './scan-trace.mjs']]);
      assert.deepEqual(ran, commands.map(name => `npm run ${name}`));
      assert.deepEqual(fx.ran('suite'), []);
    } finally { fx.cleanup(); }
  });
});
