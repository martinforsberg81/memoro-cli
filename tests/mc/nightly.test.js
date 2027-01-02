/**
 * The full run nobody asks for.
 *
 * The guarantees under test: a full run measures each repository mc knows
 * and writes down what it found — when it started, what it cost, which commit
 * of the branch it measured, and how it came out; it follows main: a pass starts
 * a run where main moved since the last measurement, or where the runner cut
 * the last one short (Martin, 2026-11-15), one at a time per repository, and a
 * run starts nothing after it; a merge round's lock does not
 * hold it back; a round that could not measure is never mistaken for one that
 * found nothing; its reds, and the files of a test that never ended, go to
 * the main-red mend (`requestMainRepair`);
 * and a STOP starts no further run.
 *
 * And where it is reached from: `mc test nightly status`, the verb whose round
 * it runs — the only word it has, since the full run is a chore of the runner
 * (`tests/mc/run.test.js`) and nothing here starts a process. `mc repo nightly`
 * is the old spelling, and it answers with the new one rather than working — a
 * legacy verb that still works is a verb nobody retires.
 */
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import { git, makeTempRepo } from './_helpers/git-fixture.js';
import { addArea, fixture, json, snapshot } from './_helpers/repo-fixture.js';
import { preloadVerbs, runVerb } from './_helpers/mc-verb.js';
import { gateLockPath } from '../../src/mc/gate-lock.js';
import { nightlyLogPath } from '../../src/mc/nightly.js';
import { nightlyReading, readNightlyHistory, recordNightlyRun } from '../../src/mc/nightly-history.js';
import { fullRun, runOfReport, fullRunDue, fullRunTick, loggedTick, repairFromRun, scheduledRound, sweepHistory, sweepRun, sweepRound, sweepStatus, sweepTick } from '../../src/mc/nightly-loop.js';
import { readDeployMends, requestDeployRepair } from '../../src/mc/deploy-repair.js';
import { checkMemberKey, landOnProduction, requestMainRepair, readMainMends, updateMainMends } from '../../src/mc/main-repair.js';
import { advanceMove, closeDeployCycle, deployRed, moveNext, movePicks, runAfterRepairs, startMove, startScheduledMove } from '../../src/mc/move.js';
import { readMovesRecord, untestedItem } from '../../src/mc/move-record.js';
import { readProductionRepairs } from '../../src/mc/production-repair.js';
import { gate } from '../../src/mc/commands/repo.js';
import { pushProduction } from '../../src/mc/production-branch.js';
import { listDeskItems, syncDeskItems, writeDeskItem } from '../../src/mc/desk-items.js';
import { productionHold } from '../../src/mc/production-hold.js';
import { addClaimGroup, awaitClaim, claimFullRun, liveClaims, releaseClaim } from '../../src/mc/full-run-claim.js';
import { processAlive } from '../../src/mc/lease-owner.js';
import { realLock } from '../../src/mc/runner-lock.js';
import { commandFailure } from '../../src/mc/command-failure.js';
import { runGate } from '../../src/mc/repo-gate.js';

await preloadVerbs('test', 'repo');

const home = () => mkdtempSync(join(tmpdir(), 'mc-nightly-'));

const REPOS = [
  { name: 'memoro', path: '/repos/memoro' },
  { name: 'memoro-cli', path: '/repos/memoro-cli' },
];

/** A gate report of the shape `runGate` returns for a `--full` round. */
function report({
  verdict = 'green', stopped_at = null, reason = null, red = [], commit = 'a'.repeat(40),
  started_at = '2026-09-03T02:00:00.000Z', duration_ms = 302_300,
} = {}) {
  return {
    full: true,
    verdict,
    stopped_at,
    reason,
    started_at,
    duration_ms,
    base: { ref: 'origin/main', commit },
    candidate: stopped_at ? null : { commit, red, totals: { tests: 17_982, finished: true } },
  };
}

const SHA = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);

/** A pass over `repos` that waits for every run it started, with what it asked and said. */
async function pass(root, extra = {}) {
  const asked = [];
  const said = [];
  const repaired = [];
  const deployRepairs = [];
  const outcome = await fullRunTick({
    root, repos: REPOS, head: () => null, say: (message) => said.push(message),
    repair: (request) => { repaired.push(request); return { created: ['mend-1'], open: [] }; },
    // Never the machine's own deploy mend: a stop here queued a real one (2026-11-24).
    repairFullRun: (request) => { deployRepairs.push(request); return { id: 'deploy-mend-1' }; },
    round: ({ repoPath }) => { asked.push(repoPath); return report(); },
    ...extra,
  });
  const runs = await outcome.done;
  return { outcome, runs, asked, said, repaired, deployRepairs };
}

describe('a full run', () => {
  it('hands over completed files early, then delivers every red including a skipped early request', async () => {
    const root = home();
    try {
      const files = ['tests/early.test.js', 'tests/skipped.test.js', 'tests/last.test.js'];
      const requests = [], said = [];
      const repair = (request) => {
        const asked = requests.length === 1 ? { skipped: 'lock busy' } : requestMainRepair({ ...request, root });
        requests.push({ files: request.files, base: request.base, asked });
        return asked;
      };
      const repo = REPOS[0];
      await fullRun(repo, { root, env: { ...process.env, MC_WORK_ROOT: root }, repair, say: line => said.push(line),
        round: options => scheduledRound({ ...options, gate: async ({ onRed }) => {
          for (const file of files.slice(0, 2)) onRed({ file, commit: SHA, tests: [{ file, name: file, error: ['assertion'] }] });
          assert.deepEqual(requests.map(request => request.files), files.slice(0, 2).map(file => [file]));
          assert.equal(readNightlyHistory(repo.path, { root }).runs.length, 0);
          assert.deepEqual(readMainMends({ root, repo: repo.name }).map(entry => entry.file), [files[0]]);
          return { ...report({ commit: SHA, red: files, verdict: 'red' }), candidate: { red: files, red_files: files,
            red_tests: files.map(file => ({ file, name: file, error: ['assertion'] })), totals: { tests: 3 } } };
        } }),
      });
      assert.deepEqual(requests.map(({ files, base }) => [files, base]), [[[files[0]], SHA], [[files[1]], SHA], [[...files].sort(), SHA]]);
      assert.deepEqual(requests[2].asked.open, requests[0].asked.created);
      assert.equal(requests[2].asked.created.length, 2);
      assert.deepEqual(readMainMends({ root, repo: repo.name }).map(entry => entry.file).sort(), [...files].sort());
      assert.equal(said.filter(line => line.includes('red at aaaaaaa after')).length, 2);
      assert.equal(readFileSync(nightlyLogPath(root), 'utf8').split('\n').filter(line => line.includes('red at aaaaaaa after')).length, 2);
      assert.equal(readNightlyHistory(repo.path, { root }).runs.at(-1).commit, SHA);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('a command-only full-run red stays red in history and queues main repair with retained diagnostics', async () => {
    const root = home();
    const drift = 'Operating budgets drifted from the baseline at source commit@f8aa569a11';
    const failure = commandFailure({ stdout: ['> sql:budgets:check', '> node budgets.js', '', drift, 'statements: 4 → 6', '[INFO] nothing to do [object Object]'].join('\n') });
    try {
      const repaired = [];
      const outcome = await loggedTick({ root, repos: [REPOS[0]], head: () => SHA, repair: request => { repaired.push(request); return { created: ['mend-1'] }; }, round: () => ({
        ...report({ verdict: 'red' }), stopped_at: 'selected-gate', reason: 'sql:budgets:check failed',
        extra_gates: [{ name: 'sql:budgets:check', id: 'sql-budgets-check', command: 'npm run sql:budgets:check',
          ok: false, exit_code: 1, failure, output_path: '/retained/full/budgets.log' }],
      }) });
      const runs = await outcome.done;
      assert.deepEqual(runs[0].red, ['command:sql:budgets:check']);
      assert.match(readFileSync(nightlyLogPath(root), 'utf8'), new RegExp('command:sql:budgets:check — ' + drift));
      assert.equal(repaired.length, 1);
      assert.equal(repaired[0].base, SHA);
      assert.deepEqual(repaired[0].files, []);
      assert.deepEqual(repaired[0].commands, [{ id: 'sql-budgets-check', packageScript: 'sql:budgets:check',
        command: 'npm run sql:budgets:check', exit_code: 1, failure, output_path: '/retained/full/budgets.log' }]);
      assert.deepEqual(readNightlyHistory('/repos/memoro', { root }).runs.at(-1).red, ['command:sql:budgets:check']);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('measures every repository mc knows and writes down what it found', async () => {
    const root = home();
    try {
      const asked = [];
      const { outcome, runs, said } = await pass(root, {
        round: ({ repoPath }) => {
          asked.push(repoPath);
          return report({ red: repoPath.endsWith('memoro') ? ['data-bus event names'] : [], verdict: repoPath.endsWith('memoro') ? 'red' : 'green' });
        },
      });
      assert.deepEqual(asked, ['/repos/memoro', '/repos/memoro-cli']);

      assert.deepEqual(outcome.started.map((one) => one.repo), ['memoro', 'memoro-cli']);
      assert.equal(runs.length, 2);

      // The four facts the log has to carry, on one line each.
      const line = said.find((message) => message.startsWith('memoro  red'));
      assert.ok(line, said.join('\n'));
      assert.match(line, /started 2026-09-03T02:00:00\.000Z/u);
      assert.match(line, /took 302\.3s/u);
      assert.match(line, /main aaaaaaa/u);
      assert.match(line, /1 red: data-bus event names/u);

      // And the round's own facts, for whoever asks "since when" next.
      const memoro = runs.find((run) => run.repo === 'memoro');
      assert.equal(memoro.commit, SHA);
      assert.deepEqual(memoro.red, ['data-bus event names']);
      assert.equal(runs.find((run) => run.repo === 'memoro-cli').verdict, 'green');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('full commands passed on their declared retry, passed alone or unavailable are not main reds', async () => {
    const root = home();
    try {
      const { runs, repaired } = await pass(root, { repos: [REPOS[0]], round: () => ({
        ...report(), extra_gates: [
          { name: 'retry', ok: false, retry: { ok: true } },
          { name: 'alone', ok: false },
          { name: 'unavailable', ok: false, unavailable: true },
        ], alone: { gates: [{ name: 'alone', outcome: 'passed' }] },
      }) });
      assert.deepEqual(runs[0].red, []);
      assert.deepEqual(repaired, []);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  // Martin, 2026-11-13: a full run does not share or wait for the merge lane.
  it('a merge round holding the repository\'s lane does not hold the full run back', async () => {
    const root = home();
    try {
      writeFileSync(gateLockPath(root, 'memoro'), JSON.stringify({
        pid: process.pid, repo: 'memoro', pr: 11082, since: '2026-09-03T02:00:00.000Z',
      }));
      const { asked } = await pass(root);
      assert.deepEqual(asked, ['/repos/memoro', '/repos/memoro-cli']);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('a round that could not measure is never a round that found nothing', async () => {
    const root = home();
    try {
      const { runs, said, deployRepairs } = await pass(root, {
        round: ({ repoPath }) => {
          if (repoPath.endsWith('/memoro')) throw new Error('git fetch failed');
          return report({ verdict: 'stopped', stopped_at: 'declaration', reason: 'memoro-cli declares select and no suite' });
        },
      });

      // Both are runs, and neither is green. A day of these reported as a
      // green streak is the false green this project exists to remove.
      const by = Object.fromEntries(runs.map((run) => [run.repo, run]));
      assert.deepEqual(runs.map((run) => run.verdict), ['stopped', 'stopped']);
      assert.equal(by.memoro.stopped_at, 'threw');
      assert.equal(by.memoro.red, null, 'a run that never ran must not carry an empty red set');
      assert.equal(by['memoro-cli'].stopped_at, 'declaration');
      assert.match(said.join('\n'), /stopped at declaration/u);
      // The throw is mc's own fault and goes to the deploy mend the caller gave, not the machine's.
      assert.deepEqual(deployRepairs.map((request) => [request.repo, request.row.stopped_at]), [['memoro', 'threw']]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('the reds it finds on main are handed to the main-red mend', async () => {
    const root = home();
    try {
      const red = { ...report({ verdict: 'red', red: ['memoro-cli › names'] }) };
      red.candidate.red_tests = [{ file: 'tests/mc/names.test.js', name: 'names', error: ['expected 1', 'got 2'] }];
      const { repaired, said } = await pass(root, { repos: [REPOS[1]], round: () => red });
      assert.deepEqual(repaired.map(({ contains, ...request }) => request), [{
        repo: 'memoro-cli', base: SHA, files: ['tests/mc/names.test.js'], origin: 'full', output: null,
        tests: [{ file: 'tests/mc/names.test.js', name: 'names', error: ['expected 1', 'got 2'] }],
      }]);
      assert.equal(typeof repaired[0].contains, 'function');
      assert.match(said.join('\n'), /main is red in tests\/mc\/names\.test\.js at aaaaaaa — main-red mend queued: mend-1/u);
    } finally { rmSync(root, { recursive: true, force: true }); }
    // A test that never ends is a red test: the files a stalled run names go
    // to the same mend, with the stall as their failure. A stall naming none asks nothing.
    const hung = home();
    try {
      const stalled = report({ verdict: 'stopped', stopped_at: 'stalled', reason: 'no progress for 15 min' });
      stalled.stalled_files = ['tests/sw.test.js'];
      const { repaired, said } = await pass(hung, { repos: [REPOS[0]], round: () => stalled });
      assert.deepEqual(repaired.map(({ contains, ...request }) => request), [{
        repo: 'memoro', base: SHA, files: ['tests/sw.test.js'], origin: 'full', output: null, cuts: { 'tests/sw.test.js': 'no progress for 15 min' },
        tests: [{ file: 'tests/sw.test.js', name: null, error: ['never ended in the full run: no progress for 15 min'] }],
      }]);
      assert.equal(typeof repaired[0].contains, 'function');
      assert.match(said.join('\n'), /a test never ended in tests\/sw\.test\.js at aaaaaaa — main-red mend queued: mend-1/u);
      const unnamed = report({ verdict: 'stopped', stopped_at: 'stalled', reason: 'no progress for 15 min' });
      const quiet = home();
      try {
        assert.deepEqual((await pass(quiet, { repos: [REPOS[0]], round: () => unnamed })).repaired, []);
      } finally { rmSync(quiet, { recursive: true, force: true }); }
    } finally { rmSync(hung, { recursive: true, force: true }); }
    // A green run asks for nothing.
    const other = home();
    try {
      assert.deepEqual((await pass(other, { repos: [REPOS[1]] })).repaired, []);
    } finally { rmSync(other, { recursive: true, force: true }); }
  });
});

describe('a full run, and whether main moved', () => {
  const seed = (root, commit = SHA, extra = {}) => recordNightlyRun({
    repo: 'memoro', path: '/repos/memoro', started_at: '2026-09-02T02:00:00.000Z', duration_ms: 300_000,
    commit, verdict: 'red', stopped_at: 'red', reason: null, red: ['data-bus event names'], tests: 17_982, ...extra,
  }, { root });

  it('the head the last measurement covered is not measured again, and nothing is written', async () => {
    const root = home();
    try {
      seed(root);
      const { outcome, asked } = await pass(root, { repos: [REPOS[0]], head: () => SHA });
      assert.deepEqual(asked, []);
      assert.deepEqual(outcome.started, []);
      assert.match(outcome.waiting[0].why, /main is still aaaaaaa, measured 2026-09-02T02:00:00\.000Z; not measured again/u);
      // A chore pass every few minutes writing "unchanged" would push the
      // measurements out of the history.
      assert.equal(readNightlyHistory('/repos/memoro', { root }).runs.length, 1);
      assert.equal(nightlyReading('/repos/memoro', { root }).measured.at, '2026-09-02T02:00:00.000Z');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('an unchanged repository does not hold up the next one', async () => {
    const root = home();
    try {
      seed(root);
      const { asked } = await pass(root, { head: () => SHA });
      assert.deepEqual(asked, ['/repos/memoro-cli']);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('a head that moved is measured exactly as before', async () => {
    const root = home();
    try {
      seed(root);
      const { runs } = await pass(root, {
        repos: [REPOS[0]], head: () => OTHER,
        round: () => report({ red: ['data-bus event names'], verdict: 'red', commit: OTHER }),
      });
      const { runs: stored } = readNightlyHistory('/repos/memoro', { root });
      assert.equal(stored.length, 2);
      assert.equal(stored[1].commit, OTHER);
      assert.deepEqual(stored[1].red, ['data-bus event names']);
      assert.equal(runs[0].verdict, 'red');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  for (const [name, probe] of [
    ['null', () => null],
    ['a throw', () => { throw new Error('Could not resolve host: github.com'); }],
    ['a differently-cased sha', () => SHA.toUpperCase()],
  ]) {
    it(`a head that cannot be read (${name}) is measured, not skipped`, async () => {
      const root = home();
      try {
        seed(root);
        const { asked } = await pass(root, { repos: [REPOS[0]], head: probe });
        assert.deepEqual(asked, ['/repos/memoro']);
        assert.equal(readNightlyHistory('/repos/memoro', { root }).runs.length, 2);
      } finally { rmSync(root, { recursive: true, force: true }); }
    });
  }

  it('a repository never measured is measured, whatever the head', async () => {
    const root = home();
    try {
      const { asked } = await pass(root, { repos: [REPOS[0]], head: () => SHA });
      assert.deepEqual(asked, ['/repos/memoro']);
      assert.equal(readNightlyHistory('/repos/memoro', { root }).runs.length, 1);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('a history of nothing but stopped rounds has no commit to compare and is measured', async () => {
    const root = home();
    try {
      recordNightlyRun({
        repo: 'memoro', path: '/repos/memoro', started_at: '2026-09-02T02:00:00.000Z', duration_ms: 1,
        commit: SHA, verdict: 'stopped', stopped_at: 'fetch', reason: 'offline', red: null, tests: null,
      }, { root });
      const { asked } = await pass(root, { repos: [REPOS[0]], head: () => SHA });
      assert.deepEqual(asked, ['/repos/memoro']);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('a run that stalled on a commit is not started again on it: the next waits for main to move', async () => {
    const root = home();
    try {
      seed(root, OTHER);
      seed(root, SHA, { started_at: '2026-09-03T02:00:00.000Z', verdict: 'stopped', stopped_at: 'stalled', reason: 'no progress for 15 min', red: null, tests: null });
      const still = await pass(root, { repos: [REPOS[0]], head: () => SHA });
      assert.deepEqual(still.asked, []);
      assert.match(still.outcome.waiting[0].why, /where the last full run stopped at stalled .*the next starts when main moves/u);
      const moved = await pass(root, { repos: [REPOS[0]], head: () => 'c'.repeat(40) });
      assert.deepEqual(moved.asked, ['/repos/memoro']);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

describe('a full run follows main: a pass starts what main or the runner left undone', () => {
  const MINUTES_AGO = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();
  const seedAt = (root, minutes, extra = {}) => recordNightlyRun({
    repo: 'memoro', path: '/repos/memoro', started_at: MINUTES_AGO(minutes), duration_ms: 60_000,
    commit: SHA, verdict: 'green', stopped_at: null, reason: null, red: [], tests: 17_982, ...extra,
  }, { root });

  it('main moved: started though the last run began minutes ago', async () => {
    const root = home();
    try {
      seedAt(root, 5);
      const { asked, outcome } = await pass(root, { repos: [REPOS[0]], head: () => OTHER });
      assert.deepEqual(asked, ['/repos/memoro']);
      assert.match(outcome.started[0].why, /main moved to bbbbbbb since the measurement of aaaaaaa/u);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  for (const stop of ['gone', 'killed']) {
    it(`a run the runner cut short (${stop}) is started at once, on the same commit and minutes later`, async () => {
      const root = home();
      try {
        seedAt(root, 20, { commit: OTHER });
        seedAt(root, 3, { verdict: 'stopped', stopped_at: stop, reason: 'the runner ended it', red: null, tests: null });
        const { asked } = await pass(root, { repos: [REPOS[0]], head: () => SHA });
        assert.deepEqual(asked, ['/repos/memoro']);
      } finally { rmSync(root, { recursive: true, force: true }); }
    });
  }

  it('a repository whose run is in flight is not started, though main moved', async () => {
    const root = home();
    try {
      seedAt(root, 5);
      const running = new Map([['/repos/memoro', new Promise(() => {})]]);
      const { asked, outcome } = await pass(root, { repos: [REPOS[0]], head: () => OTHER, running });
      assert.deepEqual(asked, []);
      assert.deepEqual(outcome.running, ['memoro']);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('main\'s move starts no whole test of the repository a move of main tests', async () => {
    const root = home();
    try {
      seedAt(root, 5);
      const { asked, outcome } = await pass(root, { head: () => OTHER, moveRepo: 'memoro' });
      assert.deepEqual(asked, ['/repos/memoro-cli']);
      assert.match(outcome.waiting[0].why, /a move of main to production/u);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('a main that is the measured commit is not started, minutes or days after the run', async () => {
    const root = home();
    try {
      seedAt(root, 5);
      assert.deepEqual((await pass(root, { repos: [REPOS[0]], head: () => SHA })).asked, []);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('a run that stopped on this commit by something other than the runner is not started again on it', async () => {
    const root = home();
    try {
      seedAt(root, 20, { commit: OTHER });
      seedAt(root, 3, { verdict: 'stopped', stopped_at: 'stalled', reason: 'no progress for 15 min', red: null, tests: null });
      assert.deepEqual((await pass(root, { repos: [REPOS[0]], head: () => SHA })).asked, []);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

describe('a full run, one at a time per repository', () => {
  it('a repository whose run is in flight is not started again', async () => {
    const root = home();
    try {
      const running = new Map([['/repos/memoro', new Promise(() => {})]]);
      const { outcome, asked } = await pass(root, { running });
      assert.deepEqual(asked, ['/repos/memoro-cli']);
      assert.deepEqual(outcome.running, ['memoro']);
      // Its own run is gone from the map once it has ended; the other is untouched.
      assert.deepEqual([...running.keys()], ['/repos/memoro']);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('a run that ends starts nothing after it, even though main moved meanwhile', async () => {
    const root = home();
    try {
      // main moves from a… to b… while the first run measures a…, then stays.
      let main = SHA;
      const asked = [];
      const { runs } = await pass(root, {
        repos: [REPOS[0]],
        head: () => main,
        round: () => {
          const measured = main;
          asked.push(measured);
          main = OTHER;
          return report({ commit: measured });
        },
      });
      assert.deepEqual(asked, [SHA], 'the next pass, not this run, measures the moved main');
      assert.deepEqual(runs.map((run) => run.commit), [SHA]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

describe('a full run, one at a time per tree — whoever starts it', () => {
  // The other starter's claim, written the way `mc deploy`'s preparation or a
  // hand-typed `--full` writes it; `alive` says which pids are running.
  const OTHER_PID = 4242;
  const STARTED = new Date('2026-09-03T02:00:00.000Z');
  const held = (root, { sha = SHA, alive = () => true } = {}) => claimFullRun({
    repo: 'memoro', sha, verb: 'mc deploy', root, pid: OTHER_PID, alive, now: () => STARTED,
  }).claim;
  const REPO = REPOS[0];
  /** What the run being followed leaves behind when it ends: its answer, its claim given back. */
  const finish = (root, claim, extra = {}) => {
    recordNightlyRun({
      repo: 'memoro', path: REPO.path, started_at: '2026-09-03T02:00:01.000Z', duration_ms: 1000,
      commit: SHA, verdict: 'green', stopped_at: null, reason: null, red: [], tests: 17_982, ...extra,
    }, { root });
    releaseClaim(claim, { root, alive: () => true });
  };

  it('a second starter of a tree already being measured follows the run and calls the round once', async () => {
    const root = home();
    try {
      const claim = held(root);
      let rounds = 0;
      const said = [];
      const slept = [];
      const run = await fullRun(REPO, {
        root, sha: SHA, say: (message) => said.push(message), repair: null,
        round: () => { rounds += 1; return report(); },
        claims: { alive: () => true, pollMs: 1, sleep: async (ms) => { slept.push(ms); finish(root, claim); } },
      });
      assert.equal(rounds, 0, 'the follower measures nothing of its own');
      assert.equal(slept.length, 1, 'it waited for the run, once');
      assert.equal(run.joined, true);
      assert.equal(run.commit, SHA);
      assert.deepEqual(run.red, []);
      assert.match(said.join('\n'), /already being measured \(pid 4242, since 2026-09-03T02:00:00.000Z\); following it, not starting a second/u);
      assert.equal(readNightlyHistory(REPO.path, { root }).runs.length, 1, 'one answer in the history, not two');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('a follower of a long run says each minute that it is still following', async () => {
    const root = home();
    try {
      const claim = held(root);
      const said = [];
      let at = 0;
      let polls = 0;
      await fullRun(REPO, {
        root, sha: SHA, say: (message) => said.push(message), repair: null, round: () => report(),
        claims: {
          alive: () => true, pollMs: 1, clock: () => at,
          sleep: async () => { at += 20_000; polls += 1; if (polls === 10) finish(root, claim); },
        },
      });
      const still = said.filter((message) => /still following the full run of/u.test(message));
      assert.equal(still.length, 3, `one line per minute over 200 s: ${said.join(' | ')}`);
      assert.match(still[0], /still following the full run of aaaaaaa \(pid 4242\), 1 min so far/u);
      assert.match(still[2], /3 min so far/u);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('two starters of the same sha at once call the round once', async () => {
    const root = home();
    try {
      let rounds = 0;
      let release;
      const gate = new Promise((resolve) => { release = resolve; });
      const claims = { alive: () => true, pollMs: 1, sleep: async () => { await gate; } };
      const round = async () => { rounds += 1; await gate; return report({ started_at: new Date().toISOString() }); };
      const first = fullRun(REPO, { root, sha: SHA, say: () => {}, repair: null, round, claims });
      // The same process holds both claims in this test: a claim is told apart by its start,
      // so the second starter's own pid is another process.
      const second = fullRun(REPO, { root, sha: SHA, say: () => {}, repair: null, round, claims: { ...claims, pid: 9999 } });
      await new Promise((resolve) => { setTimeout(resolve, 20); });
      release();
      const [a, b] = await Promise.all([first, second]);
      assert.equal(rounds, 1, 'one full run for one tree');
      assert.equal([a, b].filter((run) => run.joined).length, 1);
      assert.deepEqual(liveClaims({ root, alive: () => true }), [], 'both claims are given back');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('a run of another sha waits for the one in flight: the full-run checkout is never prepared under it', async () => {
    const root = home();
    try {
      const claim = held(root, { sha: OTHER });
      const events = [];
      const said = [];
      const run = await fullRun(REPO, {
        root, sha: SHA, say: (message) => said.push(message), repair: null,
        round: () => { events.push('round'); return report(); },
        claims: { alive: () => true, pollMs: 1, sleep: async () => { events.push('wait'); releaseClaim(claim, { root, alive: () => true }); } },
      });
      assert.deepEqual(events, ['wait', 'round'], 'measured only after the other tree\'s run had ended');
      assert.notEqual(run.joined, true, 'another tree\'s answer is no answer to this one');
      assert.match(said.join('\n'), /a full run of bbbbbbb is using the full-run checkout \(pid 4242\); waiting for it before measuring aaaaaaa/u);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('a claim whose process died is no claim, and a follower whose run left no answer starts its own', async () => {
    const root = home();
    try {
      // Dead before anyone looked: nothing to join.
      held(root, { alive: () => false });
      let rounds = 0;
      await fullRun(REPO, {
        root, sha: SHA, say: () => {}, repair: null,
        round: () => { rounds += 1; return report(); },
        claims: { alive: (pid) => pid !== OTHER_PID, pollMs: 1, sleep: async () => {} },
      });
      assert.equal(rounds, 1, 'a dead claimant is ignored');

      // Alive when joined, gone without a word: the follower measures.
      const root2 = home();
      try {
        const claim = held(root2);
        let up = true;
        const said = [];
        await fullRun(REPO, {
          root: root2, sha: SHA, say: (message) => said.push(message), repair: null,
          round: () => { rounds += 1; return report(); },
          claims: { alive: (pid) => (pid === OTHER_PID ? up : true), pollMs: 1, sleep: async () => { up = false; } },
        });
        assert.equal(rounds, 2, 'the run that left no record is run again');
        assert.match(said.join('\n'), /ended without a record; starting one/u);
        assert.ok(claim);
      } finally { rmSync(root2, { recursive: true, force: true }); }
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  // A starter killed (SIGKILL, OOM) while its suite runs on in the full-run
  // checkout: the claim holds while a group its run recorded lives.
  const SUITE = 7001;
  it('a claim whose starter is dead and one of whose groups lives is live for all four checks, and void when all are gone', async () => {
    const root = home();
    try {
      const claim = held(root, { sha: OTHER });
      addClaimGroup(claim, SUITE, { root });
      const living = new Set([SUITE]);
      const checks = { alive: () => false, groupAlive: (pgid) => living.has(pgid) };

      assert.deepEqual(liveClaims({ root, ...checks }).map((one) => [one.pid, one.groups]), [[OTHER_PID, [SUITE]]], 'liveClaims: held by its group');
      const second = claimFullRun({ repo: 'memoro', sha: SHA, verb: 'mc deploy', root, pid: 5555, ...checks });
      assert.equal(second.claimed, false, 'claimFullRun: the checkout is not given to another tree');
      assert.equal(second.waitFor?.pid, OTHER_PID);

      // Another run's release keeps it; its own release while the group lives keeps it, released.
      const other = claimFullRun({ repo: 'memoro-cli', sha: SHA, verb: 'full run', root, pid: 6666, alive: () => true, groupAlive: checks.groupAlive }).claim;
      releaseClaim(other, { root, ...checks });
      assert.deepEqual(liveClaims({ root, ...checks }).map((one) => one.pid), [OTHER_PID], 'releaseClaim of another run keeps it');
      releaseClaim(claim, { root, ...checks });
      assert.deepEqual(liveClaims({ root, alive: () => true, groupAlive: checks.groupAlive }).map((one) => [one.pid, one.released]), [[OTHER_PID, true]], 'releaseClaim of its own: kept while the group lives');

      let polls = 0;
      await awaitClaim(claim, { root, ...checks, pollMs: 1, sleep: async () => { polls += 1; if (polls === 3) living.delete(SUITE); } });
      assert.equal(polls, 3, 'awaitClaim waited until the group was gone');

      assert.deepEqual(liveClaims({ root, ...checks }), [], 'all gone: no claim');
      assert.equal(claimFullRun({ repo: 'memoro', sha: SHA, verb: 'mc deploy', root, pid: 5555, ...checks }).claimed, true, 'all gone: the checkout is free');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('a run waiting for a stopped starter\'s suite says so, and measures once the group is gone', async () => {
    const root = home();
    try {
      const claim = held(root, { sha: OTHER });
      addClaimGroup(claim, SUITE, { root });
      const living = new Set([SUITE]);
      const events = [];
      const said = [];
      await fullRun(REPO, {
        root, sha: SHA, say: (message) => said.push(message), repair: null,
        round: () => { events.push('round'); return report(); },
        claims: { alive: (pid) => pid !== OTHER_PID, groupAlive: (pgid) => living.has(pgid), pollMs: 1, sleep: async () => { events.push('wait'); living.delete(SUITE); } },
      });
      assert.deepEqual(events, ['wait', 'round'], 'measured only after the orphaned suite had ended');
      assert.match(said.join('\n'), /a full run of bbbbbbb is using the full-run checkout \(the suite of a stopped starter \(group 7001\)\); waiting for it before measuring aaaaaaa/u);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  function spawnFixture() {
    const root = home();
    const dir = join(root, 'repo');
    mkdirSync(dir);
    const commandMark = join(root, 'command-pid');
    writeFileSync(join(root, 'repo-gates.json'), JSON.stringify({
      repo: {
        prepare: null, prepare_why: 'fixture installs nothing',
        select_full: 'printf \'{"files":["tests/tiny.test.cjs"]}\\n\'',
        extra_gates: [{ name: 'fixture-gate', command: `printf '%s' "$$" > "${commandMark}"` }],
        merge_log: null,
      },
    }));
    const fakeGit = (args) => {
      if (args[0] === 'worktree' && args[1] === 'add') {
        const checkout = args.at(-2);
        mkdirSync(join(checkout, 'tests'), { recursive: true });
        writeFileSync(join(checkout, '.git'), 'gitdir: fixture\n');
        writeFileSync(join(checkout, 'tests', 'tiny.test.cjs'), "require('node:test')('tiny', () => {});\n");
      }
      const stdout = args[0] === 'symbolic-ref' ? 'origin/main' : args[0] === 'rev-parse' ? SHA : '';
      return { status: args[0] === 'rev-parse' && args.includes('--verify') ? 1 : 0, stdout, stderr: '' };
    };
    const round = (args) => scheduledRound({
      ...args, gate: (options) => runGate({ ...options, git: fakeGit, candidateCwds: () => [] }),
    });
    const run = (lock) => fullRun({ name: 'memoro', path: dir }, {
      root, env: { ...process.env, MC_HOME: root, MC_WORK_ROOT: root }, sha: SHA, repair: null, claims: { lock }, round,
    });
    return { root, commandMark, run, cleanup: () => rmSync(root, { recursive: true, force: true }) };
  }

  it('a real full-run batch and command gate add their live groups to the claim as they spawn', async () => {
    const fx = spawnFixture();
    const started = [];
    const observed = new Set();
    const lock = (root, fn, options) => realLock(root, () => {
      const answer = fn();
      for (const held of liveClaims({ root })) for (const pgid of held.groups || []) {
        if (observed.has(pgid)) continue;
        observed.add(pgid);
        started.push([pgid, processAlive(pgid)]);
      }
      return answer;
    }, options);
    try {
      const result = await fx.run(lock);
      assert.equal(result.verdict, 'green', result.reason);
      assert.equal(result.tests, 1, 'the real batch ran its test');
      assert.equal(started.length, 2, 'test batch and command gate each reached the claim');
      assert.deepEqual(started.map(([, live]) => live), [true, true]);
      assert.equal(started.at(-1)[0], Number(readFileSync(fx.commandMark, 'utf8')), 'the command observed the same group');
      assert.deepEqual(liveClaims({ root: fx.root }), [], 'given back at the end, its groups gone');
    } finally { fx.cleanup(); }
  });

  it('a real full run cuts its child and refuses when the batch group cannot be recorded', async () => {
    const fx = spawnFixture();
    let writes = 0;
    const lock = (root, fn, options) => realLock(root, () => {
      if (liveClaims({ root }).length && ++writes === 1) throw new Error('claim disk is full');
      return fn();
    }, options);
    try {
      const result = await fx.run(lock);
      assert.equal(result.stopped_at, 'threw', result.reason);
      const [, pgid] = result.reason.match(/could not record process group (\d+) in the full-run claim: claim disk is full/u) || [];
      assert.ok(pgid, result.reason);
      assert.equal(processAlive(Number(pgid)), false);
      assert.equal(existsSync(fx.commandMark), false, 'no later command gate was started');
    } finally { fx.cleanup(); }
  });
});

describe('a full run, and a STOP', () => {
  it('a STOP that is already there starts nothing', async () => {
    const root = home();
    try {
      const { outcome, asked } = await pass(root, { shouldStop: () => true });
      assert.deepEqual(asked, []);
      assert.equal(outcome.stopped, true);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('a STOP during a run leaves one run written', async () => {
    const root = home();
    try {
      let main = SHA;
      let stop = false;
      const asked = [];
      await pass(root, {
        repos: [REPOS[0]], head: () => main, shouldStop: () => stop,
        round: ({ repoPath }) => { asked.push(repoPath); main = OTHER; stop = true; return report(); },
      });
      assert.deepEqual(asked, ['/repos/memoro']);
      assert.equal(readNightlyHistory('/repos/memoro', { root }).runs.length, 1);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

describe('the log', () => {
  it('holds the round\'s whole narration, while the caller is handed the summaries alone', async () => {
    const root = home();
    try {
      const said = [];
      const outcome = await loggedTick({
        root,
        repos: [REPOS[0]],
        head: () => null,
        say: (message) => said.push(message),
        round: ({ say }) => { say('fetch took 1.1s'); say('# tests 17982'); return report(); },
      });
      await outcome.done;
      assert.equal(said.length, 2, said.join('\n'));
      assert.match(said[0], /^memoro — full run started$/u);
      assert.match(said[1], /^memoro {2}green {2}started .* main aaaaaaa/u);
      const log = readFileSync(nightlyLogPath(root), 'utf8');
      assert.match(log, /\d{4}-\d\d-\d\dT[\d:.]+Z {2}fetch took 1\.1s\n/u);
      assert.match(log, /# tests 17982/u);
      assert.match(log, /memoro {2}green/u);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

describe('the scheduled round', () => {
  it('runs beside the merge lane: no lease, no lock, its own checkout, at the full run\'s lanes', async () => {
    const root = home();
    try {
      const asked = [];
      const gate = (options) => { asked.push(options); return report(); };
      await scheduledRound({ repoPath: '/repos/memoro', root, env: { MC_FULL_RUN_LANES: '3' }, gate });
      assert.equal(asked.length, 1);
      const [options] = asked;
      assert.equal(options.full, true);
      assert.equal(options.isolated, true);
      assert.equal(options.holdLease, false);
      assert.equal(options.signals, false);
      assert.equal(options.lanes, 3);
      assert.equal(options.env.MC_TEST_LANES, '3');
      await scheduledRound({ repoPath: '/repos/memoro', root, env: {}, gate });
      assert.equal(asked[1].lanes, 2, 'the declared default is two lanes');
      assert.equal(asked[1].expectedSha, undefined);
      await scheduledRound({ repoPath: '/repos/memoro', root, env: {}, sha: SHA, gate });
      assert.equal(asked[2].fullRef, undefined);
      assert.equal(asked[2].expectedSha, SHA, 'a requested sha on main is passed through to pin the checkout');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

describe('the verbs', () => {
  it('start and stop are gone: they exit 2 with the usage, and start nothing', async () => {
    const fx = fixture({ name: 'nightly' });
    try {
      for (const argv of [['start'], ['stop'], ['start', '--interval', '1']]) {
        const out = (await runVerb(['test', 'nightly', ...argv], fx.env));
        assert.equal(out.status, 2, `${argv.join(' ')}: ${out.stdout}`);
        assert.match(out.stderr, /usage — mc test dev/u);
        assert.doesNotMatch(out.stderr, /mc test nightly (start|stop) \[/u);
      }
      assert.equal(existsSync(join(fx.mcHome, 'nightly', 'nightly.json')), false, 'a pid file was written');
    } finally { fx.cleanup(); }
  });

  it('the old spelling says where it went, and starts nothing', async () => {
    const fx = fixture({ name: 'nightly' });
    try {
      const moved = (await runVerb(['repo', 'nightly', 'start', '--interval', '3600'], fx.env));
      assert.equal(moved.status, 2, moved.stdout);
      assert.match(moved.stderr, /mc repo nightly is now mc test nightly/u);
      assert.equal(existsSync(join(fx.mcHome, 'nightly', 'nightly.json')), false);
      assert.equal((await runVerb(['repo', 'nightly', 'status'], fx.env)).status, 2);
    } finally { fx.cleanup(); }
  });
});

/**
 * The question the meter exists for, asked where the meter is read.
 *
 * Until 2026-09-04 "red, and since when" was printed only by `mc repo status`.
 * A person who typed `nightly start` should be able to type `nightly status`
 * and read what it found.
 */
describe('mc test nightly status — red, and since when', () => {
  const DAY = 24 * 60 * 60 * 1000;
  const ago = (days) => new Date(Date.now() - days * DAY).toISOString();

  const record = (fx, at, red, commit) => recordNightlyRun({
    repo: 'repo', path: fx.dir, started_at: at, duration_ms: 302_300,
    commit, verdict: red.length ? 'red' : 'green', stopped_at: red.length ? 'red' : null,
    reason: null, red, tests: 2445,
  }, { root: fx.mcHome });

  it('prints each repository\'s last measured run, and the oldest red with its date', async () => {
    const fx = fixture({ name: 'nightly' });
    addArea(fx, 'alpha', 'alpha');
    try {
      // Two runs, the second red on a name the first was also red on: the
      // streak began at the first, not at the most recent.
      const first = ago(3);
      record(fx, first, ['data-bus event names'], 'a'.repeat(40));
      record(fx, ago(1), ['data-bus event names'], 'b'.repeat(40));

      const page = (await runVerb(['test', 'nightly', 'status'], fx.env));
      assert.equal(page.status, 0, page.stderr);
      assert.match(page.stdout, /runner stopped {2}— no full run will start until mc run start/u);
      assert.match(page.stdout, /full run\s+.*1 red of 2,445\s+bbbbbbb/u);
      // The streak reaches the oldest run kept, so the date is a floor — said
      // as one, with the name it is about.
      assert.match(page.stdout, /since at least 3d ago\s+data-bus event names/u);

      const state = json((await runVerb(['test', 'nightly', 'status', '--json'], fx.env)));
      assert.equal(state.runner.running, false);
      assert.equal(state.cadence, 'daily');
      const reading = state.repos.repo;
      assert.equal(reading.runs, 2);
      assert.equal(reading.measured.commit, 'b'.repeat(40));
      assert.equal(reading.measured.red, 1);
      assert.equal(reading.red[0].name, 'data-bus event names');
      // The whole point: the first run that saw it, not the most recent.
      assert.equal(reading.red[0].since, first);
      assert.equal(reading.red[0].since_commit, 'a'.repeat(40));
    } finally { fx.cleanup(); }
  });

  it('a repository nobody has measured is named anyway, rather than left out', async () => {
    const fx = fixture({ name: 'nightly' });
    addArea(fx, 'alpha', 'alpha');
    try {
      const page = (await runVerb(['test', 'nightly', 'status'], fx.env));
      assert.equal(page.status, 0, page.stderr);
      assert.match(page.stdout, /full run\s+never — the runner's chore takes it when it is due/u);
      assert.deepEqual(json((await runVerb(['test', 'nightly', 'status', '--json'], fx.env))).repos.repo, {
        runs: 0, last: null, measured: null, red: [],
      });
    } finally { fx.cleanup(); }
  });

  it('says a repository was skipped because nothing changed, and still shows the last measurement', async () => {
    const fx = fixture({ name: 'nightly' });
    addArea(fx, 'alpha', 'alpha');
    try {
      record(fx, ago(2), ['data-bus event names'], 'a'.repeat(40));
      recordNightlyRun({
        repo: 'repo', path: fx.dir, started_at: ago(1), duration_ms: 400,
        commit: 'a'.repeat(40), verdict: 'stopped', stopped_at: 'unchanged',
        reason: 'main is still aaaaaaa, last measured x', red: null, tests: null,
      }, { root: fx.mcHome });

      const page = (await runVerb(['test', 'nightly', 'status'], fx.env));
      assert.equal(page.status, 0, page.stderr);
      assert.match(page.stdout, /full run\s+.*1 red of 2,445\s+aaaaaaa/u);
      assert.match(page.stdout, /skipped, nothing changed/u);
      assert.doesNotMatch(page.stdout, /last tried/u);
    } finally { fx.cleanup(); }
  });

  it('says the full runs are the runner\'s chore, and follow main, while the runner runs', async () => {
    const fx = fixture({ name: 'nightly' });
    addArea(fx, 'alpha', 'alpha');
    try {
      const runner = join(fx.workRoot, 'runner');
      mkdirSync(join(runner, 'log'), { recursive: true });
      writeFileSync(join(runner, 'runner.json'), JSON.stringify({ pid: process.pid, started: '2026-09-19T08:00:00Z' }));
      const started = new Date(Date.now() - 2 * 3_600_000).toISOString();
      const tsv = 'ts\tname\tkind\texit\tseconds\tpr\tturns\tinput\toutput\tcache_read\tcache_write\tsession\tnote\n'
        + `${started}\tnightly\tnightly\t0\t1\t-\t-\t-\t-\t-\t-\t-\tstarted,memoro\n`;
      writeFileSync(join(runner, 'log', 'runs.tsv'), tsv);

      const page = (await runVerb(['test', 'nightly', 'status'], fx.env));
      assert.equal(page.status, 0, page.stderr);
      assert.match(page.stdout, /runner running {2}pid \d+/u);
      assert.match(page.stdout, /the full runs are its chore/u);
      assert.match(page.stdout, /follows main: a full run of each repository whose origin\/main moved since its last measured full run/u);
      assert.match(page.stdout, /the last was started 2 h ago/u);
      assert.doesNotMatch(page.stdout, /due in/u);
      assert.match(page.stdout, /\n {4}full run\s+never/u, 'the per-repository block is still there');
      const state = json((await runVerb(['test', 'nightly', 'status', '--json'], fx.env)));
      assert.equal(state.runner.running, true);
      assert.equal(state.tick.last_started, started);

      // A STOP beside a live runner: on its way out, no further full run.
      writeFileSync(join(runner, 'STOP'), '');
      assert.match((await runVerb(['test', 'nightly', 'status'], fx.env)).stdout, /runner stopping.*no further full run will start/u);
    } finally { fx.cleanup(); }
  });

  it('says the runner is stopped, and that no full run will start, when no runner is alive', async () => {
    const fx = fixture({ name: 'nightly' });
    addArea(fx, 'alpha', 'alpha');
    try {
      const runner = join(fx.workRoot, 'runner');
      mkdirSync(runner, { recursive: true });
      // A pid file a dead runner left behind: nobody has that pid.
      writeFileSync(join(runner, 'runner.json'), JSON.stringify({ pid: 2_147_483_000, started: '2026-09-19T08:00:00Z' }));
      const page = (await runVerb(['test', 'nightly', 'status'], fx.env));
      assert.equal(page.status, 0, page.stderr);
      assert.match(page.stdout, /runner stopped {2}— no full run will start until mc run start/u);
      assert.match(page.stdout, /full run\s+never/u, 'the readings are printed whatever the runner is doing');
    } finally { fx.cleanup(); }
  });
});

describe('repairFromRun stale report wiring', () => {
  const repo = { name: 'memoro-cli', path: '/fixture/repo' };
  const reported = 'reported-base';
  const stateFor = (file) => {
    let entries = [{ id: `prior-${file}`, file, state: 'landed', pr: 1539, landed_commit: 'landed-fix', base: 'old-base' }];
    return {
      state: { root: '/fixture/home', repo: repo.name, read: () => ({ version: 1, entries }),
        write: (_path, value) => { entries = value.entries; }, lock: (_root, fn) => fn() },
      entries: () => entries,
    };
  };
  const run = { commit: reported, red: ['red'] };

  for (const [label, file, report] of [
    ['ordinary red', 'tests/stale.test.js', { candidate: { red_files: ['tests/stale.test.js'], red_tests: [{ file: 'tests/stale.test.js', name: 'red', error: ['bad'] }] } }],
    ['stalled file', 'tests/stalled.test.js', { stopped_at: 'stalled', stalled_files: ['tests/stalled.test.js'], reason: 'timeout' }],
    ['cut file', 'tests/cut.test.js', { stopped_at: 'suite', cut_files: ['tests/cut.test.js'], reason: 'the run output cut: tests/cut.test.js' }],
    ['command member', 'command:ci:fast', { extra_gates: [{ id: 'ci-fast', name: 'ci:fast', command: 'npm run ci:fast', ok: false }] }],
  ]) {
    it(`stale report ${label} with exit 1 opens nothing and names the landed repair`, () => {
      const mem = stateFor(file); const lines = [];
      repairFromRun(repo, report, run, { say: (line) => lines.push(line),
        git: (cwd, args) => { assert.equal(cwd, repo.path); assert.deepEqual(args, ['merge-base', '--is-ancestor', 'landed-fix', reported]); return { status: 1 }; },
        repair: (request) => requestMainRepair({ ...request, ...mem.state }) });
      assert.equal(mem.entries().length, 1);
      assert.ok(lines.some(line => line.includes(`${file}: reported at ${reported}, which does not contain its landed repair landed-fix (#1539) — no repair opened`)), lines.join('\n'));
    });
  }

  for (const status of [0, 128]) {
    it(`stale report ordinary red with ancestry exit ${status} safely opens a fresh entry`, () => {
      const file = 'tests/stale.test.js'; const mem = stateFor(file);
      repairFromRun(repo, { candidate: { red_files: [file], red_tests: [{ file, name: 'red', error: ['bad'] }] } }, run, {
        git: () => ({ status }), repair: (request) => requestMainRepair({ ...request, ...mem.state }) });
      assert.equal(mem.entries().length, 2);
      assert.equal(mem.entries()[1].state, 'queued');
    });
  }

  it('a file the full run never finished goes to the main-red mend with what the run said', () => {
    const file = 'tests/cut.test.js'; let entries = [];
    const reason = 'the run output cut: tests/cut.test.js — the run did not finish this file; it said: Error: boom';
    repairFromRun(repo, { stopped_at: 'suite', cut_files: [file], reason }, { commit: reported, red: null }, {
      repair: (request) => requestMainRepair({ ...request, root: '/fixture/home', repo: repo.name,
        read: () => ({ version: 1, entries }), write: (_path, value) => { entries = value.entries; }, lock: (_root, fn) => fn() }),
      git: () => ({ status: 1 }) });
    assert.equal(entries.length, 1);
    assert.equal(entries[0].file, file);
    assert.match(JSON.stringify(entries[0]), /did not finish in the full run: .*it said: Error: boom/u);
  });

  it('full-run place and stack reach the entry through the measured evidence shaper', () => {
    const file = 'tests/stack.test.js'; let entries = [];
    const report = { candidate: { red_files: [file], red_tests: [{ file, name: 'long assertion', at: `${file}:99:5`,
      error: Array.from({ length: 60 }, (_, i) => `diff ${i}`), detail: Array.from({ length: 60 }, (_, i) => `diff ${i}`), stack: ['async TestContext.<anonymous> (tests/stack.test.js:99:5)'] }] } };
    repairFromRun(repo, report, run, { repair: (request) => requestMainRepair({ ...request, root: '/fixture/home', repo: repo.name,
      read: () => ({ version: 1, entries }), write: (_path, value) => { entries = value.entries; }, lock: (_root, fn) => fn() }), git: () => ({ status: 1 }) });
    assert.equal(entries[0].tests[0].at, `${file}:99:5`);
    assert.equal(entries[0].tests[0].detail.length, 40);
    assert.deepEqual(entries[0].tests[0].stack, ['async TestContext.<anonymous> (tests/stack.test.js:99:5)']);
  });
});

describe('a full run that cannot start is the deploy mend\'s', () => {
  const repo = { name: 'memoro', path: '/fixture/repo' };
  const holders = [{ pid: 4711, command: 'secret-tool lookup', cwd: '/work/full/src' }];
  const stopped = (extra = {}) => ({ stopped_at: 'worktree', reason: 'its checkout is in use by pid 4711', holders, ...extra });
  const run = { commit: 'abc1234def', started_at: '2026-11-16T04:00:00.000Z', red: [] };
  const setup = () => {
    const work = mkdtempSync(join(tmpdir(), 'nightly-fullrun-'));
    const lock = (_root, fn) => fn();
    const said = [];
    const ask = (report, extra = {}) => repairFromRun(repo, report, run, {
      say: (line) => said.push(line), env: { ...process.env, MC_WORK_ROOT: work }, repair: () => ({ created: [], open: [] }),
      repairFullRun: (request) => requestDeployRepair({ ...request, root: work, lock }), ...extra });
    return { work, said, ask, mends: () => readDeployMends({ root: work }), cleanup: () => rmSync(work, { recursive: true, force: true }) };
  };

  it('queues one deploy-mend request naming the holders and where they stand, and a second stop joins it', () => {
    const fx = setup();
    try {
      fx.ask(stopped());
      const [request] = fx.mends();
      assert.equal(request.state, 'queued');
      assert.equal(request.rows[0].origin, 'full-run');
      assert.deepEqual(request.rows[0].holders, holders);
      assert.match(request.rows[0].note, /^full run of memoro cannot start: its checkout is in use by pid 4711/u);
      assert.ok(fx.said.some((line) => /deploy-mend repair queued/u.test(line)), fx.said.join('\n'));

      fx.ask(stopped());
      assert.equal(fx.mends().length, 1, 'a second attempt queued a second request');
      assert.equal(fx.mends()[0].rows.length, 1);
      assert.ok(fx.said.some((line) => /deploy-mend repair already under way/u.test(line)), fx.said.join('\n'));
    } finally { fx.cleanup(); }
  });

  it('every stop of mc\'s own is asked — threw, lease, reservation and base as well as worktree — each as a full run', () => {
    for (const stopped_at of ['threw', 'lease', 'reservation', 'base']) {
      const fx = setup();
      try {
        fx.ask({ stopped_at, reason: `the round stopped at ${stopped_at}` });
        const [request, ...others] = fx.mends();
        assert.equal(others.length, 0, stopped_at);
        assert.deepEqual([request.rows[0].origin, request.rows[0].repo, request.rows[0].stopped_at], ['full-run', 'memoro', stopped_at]);
        assert.match(request.rows[0].note, new RegExp(`^full run of memoro cannot start: the round stopped at ${stopped_at}`, 'u'));
      } finally { fx.cleanup(); }
    }
  });

  it('a round that threw is asked by the full run itself, as a full run', async () => {
    const fx = setup();
    const root = mkdtempSync(join(tmpdir(), 'nightly-threw-'));
    try {
      const run = await fullRun(repo, {
        root, env: { ...process.env, MC_WORK_ROOT: fx.work }, say: (line) => fx.said.push(line),
        round: async () => { throw new Error('the round fell over'); }, repair: () => ({ created: [], open: [] }),
        repairFullRun: (request) => requestDeployRepair({ ...request, root: fx.work, lock: (_root, fn) => fn() }),
      });
      assert.equal(run.stopped_at, 'threw');
      const [request, ...others] = fx.mends();
      assert.equal(others.length, 0);
      assert.deepEqual([request.rows[0].origin, request.rows[0].stopped_at], ['full-run', 'threw']);
      assert.match(request.rows[0].note, /^full run of memoro cannot start: the round fell over/u);
    } finally { rmSync(root, { recursive: true, force: true }); fx.cleanup(); }
  });

  it('only a stop of mc\'s own is asked: a red run, a stalled run and a fetch failure are not', () => {
    const fx = setup();
    try {
      for (const report of [{ stopped_at: 'fetch', reason: 'offline' }, { stopped_at: 'busy', reason: 'a round holds the lane' }, { stopped_at: null }]) fx.ask(report);
      assert.deepEqual(fx.mends(), []);
      fx.ask(stopped(), { repairFullRun: null });
      assert.deepEqual(fx.mends(), [], 'with no deploy-mend door nothing is asked');
    } finally { fx.cleanup(); }
  });
});

/**
 * mc-tests/full-run-survives-handover. The handover signal reaches the runs
 * that only wait for another run or follow it, and nothing else: a run that
 * measures goes on, and the run record the runner reads carries what it needs.
 */
describe('a full run, and a runner handover', () => {
  const PREDECESSOR = 4242;
  const STARTED = new Date('2026-09-03T02:00:00.000Z');
  const REPO = REPOS[0];
  /** The predecessor's claim: a live process of another runner, measuring `sha`. */
  const heldBy = (root, sha = SHA) => claimFullRun({
    repo: 'memoro', sha, verb: 'full run', root, pid: PREDECESSOR, alive: () => true, now: () => STARTED,
  }).claim;
  /** What the predecessor leaves when it ends: its answer in the history, its claim given back. */
  const ends = (root, claim, commit = SHA) => {
    recordNightlyRun({
      repo: 'memoro', path: REPO.path, started_at: '2026-09-03T02:00:01.000Z', duration_ms: 1000,
      commit, verdict: 'green', stopped_at: null, reason: null, red: [], tests: 17_982,
    }, { root });
    releaseClaim(claim, { root, alive: () => true });
  };
  const noRound = (asked) => ({ repoPath }) => { asked.push(repoPath); return report(); };

  it('a run waiting for another sha is dropped by the handover signal: no round, nothing written, the claim it waited on kept', async () => {
    const root = home();
    try {
      const claim = heldBy(root, SHA);
      const handover = new AbortController();
      const asked = [];
      const said = [];
      const run = await fullRun(REPO, {
        root, sha: OTHER, say: (message) => said.push(message), repair: null, round: noRound(asked), handover: handover.signal,
        claims: { alive: () => true, pollMs: 1, sleep: async () => { handover.abort(new Error('handover')); } },
      });
      assert.equal(run, null, 'a dropped run has no answer');
      assert.deepEqual(asked, [], 'it measured nothing');
      assert.deepEqual(readNightlyHistory(REPO.path, { root }).runs, [], 'it wrote nothing');
      assert.deepEqual(liveClaims({ root, alive: () => true }).map((one) => one.pid), [PREDECESSOR], 'the measuring predecessor\'s claim is untouched, and no claim of its own was taken');
      assert.match(said.join('\n'), /waiting for it before measuring bbbbbbb[\s\S]*the runner is handing over; this run waited for another and is dropped, nothing measured/u);
      assert.ok(claim);
      releaseClaim(claim, { root, alive: () => true });
      assert.deepEqual(liveClaims({ root, alive: () => true }), [], 'the waited-on claim has ended');
      assert.deepEqual(asked, [], 'the claim it waited on ending afterwards starts nothing');
      assert.deepEqual(readNightlyHistory(REPO.path, { root }).runs, [], 'and writes nothing');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('a run following another of the same sha is dropped by the handover signal, and does not start the round when the followed run later ends', async () => {
    const root = home();
    try {
      const claim = heldBy(root, SHA);
      const handover = new AbortController();
      const asked = [];
      const run = await fullRun(REPO, {
        root, sha: SHA, say: () => {}, repair: null, round: noRound(asked), handover: handover.signal,
        claims: { alive: () => true, pollMs: 1, sleep: async () => { handover.abort(new Error('handover')); } },
      });
      assert.equal(run, null);
      assert.deepEqual(asked, []);
      assert.deepEqual(readNightlyHistory(REPO.path, { root }).runs, []);
      ends(root, claim);
      assert.deepEqual(asked, [], 'the followed run ending afterwards starts nothing');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('a handover signal that has fired does not reach a round this runner measures: the round runs to its answer under the stop signal alone', async () => {
    const root = home();
    try {
      const handover = new AbortController();
      const stop = new AbortController();
      const claimed = [];
      let signalSeen = null;
      const run = await fullRun(REPO, {
        root, sha: SHA, say: () => {}, repair: null, handover: handover.signal, signal: stop.signal,
        onMeasuring: (claim) => claimed.push(claim.sha),
        round: ({ signal }) => { signalSeen = signal; handover.abort(new Error('handover')); return report(); },
      });
      assert.equal(signalSeen, stop.signal, 'the round holds the stop signal');
      assert.equal(signalSeen.aborted, false, 'the handover did not reach it');
      assert.equal(run.commit, SHA);
      assert.deepEqual(claimed, [SHA], 'the run said it measures');
      assert.equal(readNightlyHistory(REPO.path, { root }).runs.length, 1, 'the answer is written');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('the run the tick holds says whether it measures, and what: repository, commit, since when', async () => {
    const root = home();
    try {
      const running = new Map();
      const release = [];
      const waiter = heldBy(root, SHA);
      const outcome = await fullRunTick({
        root, repos: [REPO], head: () => OTHER, running, say: () => {}, repair: null,
        claims: { alive: () => true, pollMs: 1, sleep: () => new Promise((resolve) => { release.push(resolve); }) },
        round: () => report(),
      });
      const tracked = running.get(REPO.path);
      await new Promise((resolve) => { setImmediate(resolve); });
      assert.equal(tracked.measuring, false, 'a run waiting for another sha measures nothing');
      assert.equal(tracked.repo, 'memoro');
      assert.equal(tracked.sha, OTHER);
      ends(root, waiter, SHA);
      for (const wake of release) wake();
      const runs = await outcome.done;
      assert.equal(runs.length, 1);
      assert.equal(running.size, 0, 'a finished run leaves the map');

      // A run that claims the tree says so, with the claim's own commit and start.
      const measuringRoot = home();
      try {
        const seen = [];
        const running2 = new Map();
        const second = await fullRunTick({
          root: measuringRoot, repos: [REPO], head: () => SHA, running: running2, say: () => {}, repair: null,
          claims: { alive: () => true, now: () => STARTED },
          round: async () => {
            await new Promise((resolve) => { setImmediate(resolve); });
            const tracked2 = running2.get(REPO.path);
            seen.push({ measuring: tracked2.measuring, repo: tracked2.repo, sha: tracked2.sha, since: tracked2.since });
            return report();
          },
        });
        await second.done;
        assert.deepEqual(seen, [{ measuring: true, repo: 'memoro', sha: SHA, since: STARTED.toISOString() }]);
      } finally { rmSync(measuringRoot, { recursive: true, force: true }); }
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('a tick whose handover signal has fired starts nothing', async () => {
    const root = home();
    try {
      const handover = new AbortController();
      handover.abort(new Error('handover'));
      const { outcome, asked } = await pass(root, { handover: handover.signal });
      assert.deepEqual(asked, []);
      assert.equal(outcome.stopped, true);
      assert.deepEqual(outcome.started, []);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('no second run measures the tree while a predecessor does, across two handovers; the newer main is measured once, after it ended', async () => {
    const root = home();
    try {
      // The predecessor measures A. Main has moved to B, so a successor waits for A.
      const claim = heldBy(root, SHA);
      const asked = [];
      const first = new AbortController();
      const one = await fullRunTick({
        root, repos: [REPO], head: () => OTHER, say: () => {}, repair: null, round: noRound(asked), handover: first.signal,
        claims: { alive: () => true, pollMs: 1, sleep: async () => { first.abort(new Error('handover 1')); } },
      });
      assert.deepEqual(await one.done, [], 'the first successor was handed over from and dropped what it waited for');
      // The next handover: the predecessor is still measuring, so the next runner waits as well.
      const second = new AbortController();
      const two = await fullRunTick({
        root, repos: [REPO], head: () => OTHER, say: () => {}, repair: null, round: noRound(asked), handover: second.signal,
        claims: { alive: () => true, pollMs: 1, sleep: async () => { second.abort(new Error('handover 2')); } },
      });
      assert.deepEqual(await two.done, []);
      assert.deepEqual(asked, [], 'across both handovers no round was started beside the measuring run');
      assert.deepEqual(liveClaims({ root, alive: () => true }).map((one) => one.pid), [PREDECESSOR]);
      assert.equal(readNightlyHistory(REPO.path, { root }).runs.length, 0);
      // The predecessor ends and writes A. The runner after it measures B, once.
      ends(root, claim, SHA);
      const measureB = ({ repoPath }) => { asked.push(repoPath); return report({ commit: OTHER, started_at: '2026-09-03T03:00:00.000Z' }); };
      const { outcome } = await pass(root, { repos: [REPO], head: () => OTHER, round: measureB });
      assert.deepEqual(outcome.started.map((one) => one.repo), ['memoro']);
      assert.deepEqual(asked, [REPO.path], 'the newer main is measured once');
      const settled = await pass(root, { repos: [REPO], head: () => OTHER, round: measureB });
      assert.deepEqual(settled.outcome.started, [], 'and not again');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('a run ended through the stop signal is written stopped at gone and is due again at once', async () => {
    const root = home();
    try {
      const stop = new AbortController();
      const handover = new AbortController();
      let seen = null;
      const running = new Map();
      const outcome = await fullRunTick({
        root, repos: [REPO], head: () => SHA, say: () => {}, repair: null, running, signal: stop.signal, handover: handover.signal,
        // A round as the real one ends on its signal: stopped, `gone`.
        round: ({ signal }) => new Promise((resolve) => {
          seen = signal;
          signal.addEventListener('abort', () => resolve(report({ verdict: 'stopped', stopped_at: 'gone', reason: 'the runner ended it', commit: SHA })), { once: true });
        }),
      });
      await new Promise((resolve) => { setImmediate(resolve); });
      handover.abort(new Error('handover'));
      await new Promise((resolve) => { setImmediate(resolve); });
      assert.equal(seen.aborted, false, 'the handover alone does not end the round');
      stop.abort(new Error('STOP'));
      const [run] = await outcome.done;
      assert.equal(seen.aborted, true, 'STOP reached the measuring round');
      assert.equal(run.stopped_at, 'gone');
      assert.equal(readNightlyHistory(REPO.path, { root }).runs.at(-1).stopped_at, 'gone');
      assert.equal(fullRunDue(REPO, { root, head: () => SHA }).due, true, 'due again for the next runner');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('awaitClaim without a signal returns only when the claim ends, and with one when the signal fires', async () => {
    const root = home();
    try {
      const claim = heldBy(root, SHA);
      let polls = 0;
      await awaitClaim(claim, { root, alive: () => true, pollMs: 1, sleep: async () => { polls += 1; if (polls === 3) releaseClaim(claim, { root, alive: () => true }); } });
      assert.equal(polls, 3, 'it waited for the claim to end, not for anything else');
      const held = heldBy(root, SHA);
      const signal = new AbortController();
      let more = 0;
      await awaitClaim(held, { root, alive: () => true, pollMs: 1, signal: signal.signal, sleep: async () => { more += 1; if (more === 2) signal.abort(new Error('handover')); } });
      assert.equal(more, 2);
      assert.deepEqual(liveClaims({ root, alive: () => true }).map((one) => one.pid), [PREDECESSOR], 'the claim it waited on is still held');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

describe('the partial sweep after each landing', () => {
  const REPO = REPOS[1];
  const COMMITS = ['a', 'b', 'c', 'd', 'e'].map(c => c.repeat(40));
  const [A, B, C, D, E] = COMMITS;
  const FILE = 'tests/architecture/one.test.js';
  const COMMAND = 'command:test:audit';
  const MEMBERS = [FILE, COMMAND];
  function sweepReport(sha, members = MEMBERS, reds = []) {
    const red = members.filter(member => reds.includes(member));
    const files = red.filter(member => !member.startsWith('command:'));
    return {
      ok: !red.length, base: { commit: sha }, verdict: red.length ? 'red' : 'green',
      sweep: { members, left_out: [], complete: true },
      candidate: { red: files, red_files: files, red_tests: files.map(file => ({ file, name: 'bad', error: ['bad'] })) },
      extra_gates: members.includes(COMMAND) ? [{ name: 'test:audit', id: 'audit', ok: !red.includes(COMMAND), exit_code: red.includes(COMMAND) ? 1 : 0,
        ...(red.includes(COMMAND) ? { failure: commandFailure({ stdout: 'Operating budgets drifted from the baseline\n[INFO] done [object Object]' }) } : {}) }] : [],
    };
  }
  function fx(t, reds = () => []) {
    const root = home();
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const events = [];
    let tip = A;
    const running = new Map();
    const env = { MC_WORK_ROOT: root, MC_HOME: root };
    const options = {
      root, env, repos: [REPO], running, declared: () => true,
      clock: () => Date.parse('2026-12-20T19:12:40Z'),
      git: (_path, args) => {
        if (args[0] === 'ls-remote') return { status: 0, stdout: `${tip} refs/heads/main` };
        if (args[0] === 'rev-list') {
          const [from, to] = args.at(-1).split('..');
          return { status: 0, stdout: COMMITS.slice(COMMITS.indexOf(from) + 1, COMMITS.indexOf(to) + 1).join('\n') };
        }
        if (args[0] === 'rev-parse') return { status: 0, stdout: COMMITS[COMMITS.indexOf(args[1].slice(0, -2)) - 1] };
        if (args[0] === 'show' && args[1].endsWith(':.mc/test.json')) return { status: 0, stdout: '{"sweep":{"files":["tests/**"]}}' };
        if (args[0] === 'show') return { status: 0, stdout: args.at(-1) === B ? 'Fix one (#42)' : 'Commit without a PR' };
        return { status: 0 };
      },
      round: async ({ sha, members }) => { events.push(['round', sha, members]); return sweepReport(sha, members || MEMBERS, reds(sha)); },
      repair: request => { events.push(['repair', request.base, [...request.files, ...request.commands.map(command => `command:${command.packageScript}`)], request.finder]); return requestMainRepair(request); },
      say: line => events.push(['say', line]),
    };
    return { root, events, options, running, setTip: sha => { tip = sha; }, rows: () => sweepHistory(REPO.name, { root }),
      entries: () => readMainMends({ root, repo: REPO.name }),
      run: (sha, extra = {}) => sweepRun(REPO, { ...options, sha, ...extra }),
      tick: async extra => sweepTick({ ...options, ...extra }) };
  }

  it('sweeps memoro-cli after a landing and never memoro, whose sweep is its move\'s rule check', async t => {
    const f = fx(t);
    const measured = [];
    const round = ({ sha }) => { measured.push(sha); return sweepReport(sha); };
    const got = await f.tick({ round, repos: [REPOS[0]] });
    await got.done;
    assert.deepEqual([measured, sweepHistory(REPOS[0].name, { root: f.root })], [[], []]);
    await (await f.tick({ round, repos: REPOS })).done;
    assert.deepEqual(measured, [A]);
  });

  it('measures memoro\'s main by hand, from a sweep or a whole test, and asks for no repair', async t => {
    const f = fx(t);
    const memoro = REPOS[0];
    const red = () => sweepReport(A, MEMBERS, [FILE]);
    const said = /measured main at aaaaaaa: RED \(1\): tests\/architecture\/one\.test\.js — a measurement; nothing is repaired or moved/u;
    const row = await sweepRun(memoro, { ...f.options, sha: A, round: red });
    assert.deepEqual([row.red, row.delivered, row.pending_delivery], [[FILE], true, undefined]);
    assert.match(f.events.map(([, line]) => line).join('\n'), said);
    let printed = '';
    const code = await gate({ repo: 'memoro', check: true, full: true }, {
      stdout: { write: text => { printed += text; } }, stderr: { write: () => {} },
      resolveRepo: async () => memoro.path, env: {}, historyRoot: f.root, root: f.root, runGate: async () => red(),
      repair: request => { f.events.push(['repair', request.base]); },
    });
    assert.equal(code, 1);
    assert.match(printed, said);
    assert.equal(f.events.some(([kind]) => kind === 'repair'), false);
    assert.deepEqual(readMainMends({ root: f.root, repo: memoro.name }), []);
  });

  it('coalesces two moves during a sweep into one next sweep of the newest tip', async t => {
    const f = fx(t);
    let resolve;
    const measured = [];
    const round = ({ sha }) => {
      measured.push(sha);
      return sha === A ? new Promise(done => { resolve = () => done(sweepReport(A)); }) : sweepReport(sha);
    };
    const first = await f.tick({ round });
    f.setTip(B);
    await (await f.tick({ round })).done;
    f.setTip(C);
    await (await f.tick({ round })).done;
    assert.deepEqual(measured, [A]);
    assert.match(sweepStatus(REPO, { root: f.root, git: f.options.git }), /memoro-cli sweep: no green yet; running on aaaaaaa/u);
    resolve();
    await first.done;
    await (await f.tick({ round })).done;
    await (await f.tick({ round })).done;
    assert.deepEqual(measured, [A, C]);
    assert.deepEqual(f.rows().map(row => row.commit), [A, C]);
    assert.equal(sweepStatus(REPO, { root: f.root, git: f.options.git }), 'memoro-cli sweep: last green ccccccc at 19:12');
  });

  it('delivers both reds at the tip before measuring either history, with independent attribution', async t => {
    const f = fx(t, sha => [ ...(sha !== A ? [FILE] : []), ...([D, E].includes(sha) ? [COMMAND] : []) ]);
    await f.run(A);
    f.events.length = 0;
    await f.run(E);
    const events = f.events.filter(event => event[0] !== 'say');
    assert.deepEqual(events.slice(0, 2), [
      ['round', E, null], ['repair', E, MEMBERS, 'the sweep of eeeeeee'],
    ]);
    assert.ok(events.slice(2).every(event => event[2].length === 1), 'each attribution measures only its member');
    assert.deepEqual(f.entries().map(row => [row.file, row.first_red]), [
      [FILE, { kind: 'at', commit: B, pr: 42, range: null }],
      [COMMAND, { kind: 'at', commit: D, pr: null, range: null }],
    ]);
    assert.ok(f.events.some(event => event[0] === 'say' && event[1].endsWith('command:test:audit first red at ddddddd')));
    assert.match(readFileSync(join(f.root, 'nightly', 'sweep.log'), 'utf8'), /command:test:audit — Operating budgets drifted from the baseline/u);
    assert.equal(f.entries().find(row => row.file === COMMAND).explanation.message, 'Operating budgets drifted from the baseline');
    assert.deepEqual(f.rows().at(-1).red, MEMBERS);
  });

  it('does not claim the first red across a non-monotone history', async t => {
    const f = fx(t, sha => [B, D, E].includes(sha) ? [FILE] : []);
    await f.run(A);
    await f.run(E);
    assert.deepEqual(f.entries()[0].first_red, { kind: 'between', commit: null, pr: null, range: [A, E] });
    assert.ok(f.events.some(event => event[0] === 'say' && event[1].includes('history was not monotone')));
  });

  it('attributes between when an intermediate commit cannot measure the member', async t => {
    const f = fx(t, sha => sha === E ? [FILE] : []);
    await f.run(A);
    const round = args => args.sha === C ? { ...sweepReport(C, []), sweep: { members: [], left_out: [FILE], complete: false } }
      : f.options.round(args);
    await f.run(E, { round });
    assert.deepEqual(f.entries()[0].first_red, { kind: 'between', commit: null, pr: null, range: [A, E] });
  });

  it('records first seen without a delivered green covering the member', async t => {
    const f = fx(t, () => [FILE]);
    await f.run(C);
    assert.deepEqual(f.entries()[0].first_red, { kind: 'seen', commit: C, pr: null, range: null });
    assert.deepEqual(f.events.filter(event => event[0] === 'round'), [['round', C, null]]);
  });

  it('does not use a previous green for a member absent from that sweep', async t => {
    const f = fx(t, sha => sha === B ? [COMMAND] : []);
    await f.run(A, { round: () => sweepReport(A, [FILE]) });
    await f.run(B);
    assert.deepEqual(f.entries()[0].first_red, { kind: 'seen', commit: B, pr: null, range: null });
    assert.equal(f.events.filter(event => event[0] === 'round').length, 1);
  });

  it('UPDATE lets the claimed sweep finish; STOP does not deliver an interrupted one', async t => {
    const f = fx(t);
    const handover = new AbortController();
    const stop = new AbortController();
    const first = await f.tick({ handover: handover.signal, signal: stop.signal, round: ({ signal }) => {
      handover.abort();
      assert.equal(signal.aborted, false);
      return sweepReport(A);
    } });
    await first.done;
    assert.equal(f.rows().at(-1).delivered, true);
    f.setTip(B);
    await (await f.tick({ handover: handover.signal })).done;
    assert.equal(f.rows().length, 1);
    const interrupted = await f.tick({ signal: stop.signal, round: () => {
      stop.abort();
      return sweepReport(B, MEMBERS, [FILE]);
    } });
    await interrupted.done;
    assert.equal(f.rows().length, 1);
    assert.deepEqual(f.entries(), []);
  });

  it('replays an undelivered sweep without opening a second entry for the already delivered member', async t => {
    const f = fx(t, sha => sha === A ? MEMBERS : []);
    let skip = true;
    const repair = request => {
      const answer = f.options.repair(request);
      // The receiver wrote the entries but the caller never got a durable
      // delivery acknowledgement. The retry must join the very same entries.
      return skip ? { skipped: 'write failed' } : answer;
    };
    await (await f.tick({ repair })).done;
    assert.equal(f.rows().at(-1).delivered, false);
    const first = f.entries().map(row => row.id);
    assert.deepEqual(f.entries().map(row => row.file), MEMBERS);
    skip = false;
    f.setTip(B);
    f.setTip(C);
    // A successor has no in-memory state from the failed delivery. Only the
    // unmeasured B is coalesced, not the measured red at A.
    await (await f.tick({ repair, running: new Map() })).done;
    assert.equal(f.rows().at(-1).commit, A);
    assert.equal(f.rows().at(-1).delivered, true);
    assert.deepEqual(f.entries().map(row => row.file), MEMBERS);
    assert.deepEqual(f.entries().map(row => row.id), first);
    await (await f.tick({ repair })).done;
    await (await f.tick({ repair })).done;
    assert.equal(f.rows().at(-1).commit, C);
    assert.equal(f.rows().at(-1).delivered, true);
    assert.deepEqual(f.entries().map(row => row.file), MEMBERS);
    assert.deepEqual(f.entries().map(row => row.id), first);
    assert.deepEqual(f.events.filter(event => event[0] === 'round'), [['round', A, null], ['round', A, null], ['round', C, null]]);
  });

  it('keeps the measured red through an interrupted delivery and a later green replay', async t => {
    let red = true;
    const f = fx(t, sha => sha === A && red ? MEMBERS : []);
    let saved;
    await (await f.tick({ repair: () => {
      // The receiver never acknowledged (or even wrote) the reds. The
      // observations must already be durable at this boundary.
      saved = f.rows().at(-1);
      throw new Error('injected interruption');
    } })).done;
    assert.ok(saved, 'the measured reds must be recorded before invoking the receiver');
    assert.equal(saved.commit, A);
    assert.equal(saved.delivered, false);
    assert.deepEqual(saved.red, MEMBERS);
    assert.deepEqual(f.entries(), []);
    red = false;
    f.setTip(B);
    // Even an intervening manual measurement of the newer, green tip
    // cannot acknowledge the older red.
    await f.run(B);
    await (await f.tick({ running: new Map() })).done;
    assert.deepEqual(f.events.filter(event => event[0] === 'repair'), [
      ['repair', A, MEMBERS, 'the sweep of aaaaaaa'],
    ]);
    assert.deepEqual(f.entries().map(row => [row.file, row.base, row.first_red]), MEMBERS.map(member =>
      [member, A, { kind: 'seen', commit: A, pr: null, range: null }]));
    assert.equal(f.entries()[0].tests[0].name, 'bad');
    assert.equal(f.entries()[1].command.id, 'audit');
    assert.equal(f.rows().at(-1).commit, A);
    assert.equal(f.rows().at(-1).delivered, true);
    assert.equal(f.rows().at(-1).outcome, 'green');
    await (await f.tick()).done;
    await (await f.tick()).done;
    assert.deepEqual(f.events.filter(event => event[0] === 'round'), [
      ['round', A, null], ['round', B, null], ['round', A, null], ['round', B, null],
    ]);
  });

  it('a successor leaves the sweep checkout alone while a predecessor or its child group holds the claim', async t => {
    const f = fx(t);
    let leader = true; let group = true;
    const claims = { alive: pid => pid === 12345 ? leader : true, groupAlive: () => group, identityOf: () => null };
    const held = claimFullRun({ repo: REPO.name, kind: 'sweep', sha: A, root: f.root, pid: 12345, ...claims }).claim;
    addClaimGroup(held, 12346, { root: f.root, ...claims });
    f.setTip(B);
    await (await f.tick({ claims })).done;
    leader = false;
    await (await f.tick({ claims })).done;
    assert.deepEqual(f.events.filter(event => event[0] === 'round'), []);
    // A full run can claim its different checkout while the sweep is held.
    const full = claimFullRun({ repo: REPO.name, sha: B, root: f.root, ...claims });
    assert.equal(full.claimed, true);
    assert.equal(liveClaims({ root: f.root, ...claims }).length, 1);
    group = false;
    await (await f.tick({ claims })).done;
    assert.deepEqual(f.events.filter(event => event[0] === 'round'), [['round', B, null]]);
    releaseClaim(full.claim, { root: f.root, ...claims });
  });

  it('uses the full executor in its own checkout but writes no full-run or main-red evidence', async t => {
    const f = fx(t);
    const dir = join(f.root, 'repo');
    mkdirSync(dir);
    writeFileSync(join(f.root, 'repo-gates.json'), JSON.stringify({ repo: {
      prepare: null, prepare_why: 'fixture installs nothing',
      select_full: 'fixture selector', sweep: { files: ['tests/architecture/**'], gates: ['audit'] }, sweep_why: 'fixture',
    } }));
    const calls = [];
    const git = (args, { cwd }) => {
      if (args[0] === 'worktree' && args[1] === 'add') {
        const checkout = args.at(-2);
        calls.push(['checkout', checkout]);
        mkdirSync(join(checkout, 'tests', 'architecture'), { recursive: true });
        writeFileSync(join(checkout, '.git'), 'gitdir: fixture\n');
        writeFileSync(join(checkout, FILE), "require('node:test')('one', () => {});\n");
      }
      return { status: args[0] === 'rev-parse' && args.includes('--verify') && args.includes('-q') ? 1 : 0,
        stdout: args[0] === 'symbolic-ref' ? 'origin/main' : args[0] === 'rev-parse' ? A : '', stderr: '' };
    };
    const repo = { name: 'repo', path: dir };
    const row = await sweepRun(repo, { ...f.options, sha: A, round: args => sweepRound({ ...args, gate: opts => runGate({
      ...opts, git, candidateCwds: () => [],
      select: async () => ({ ok: true, files: [FILE, 'tests/unrelated.test.js'], commands: [
        { id: 'audit', packageScript: 'test:audit', command: 'printf audit' },
        { id: 'other', packageScript: 'test:other', command: 'printf other' },
      ], classes: { [FILE]: 'heavy' } }),
      tests: async ({ files }) => { calls.push(['tests', files]); return { status: 0, tap: 'TAP version 13\n1..1\n# tests 1\n# pass 1\n# fail 0\n' }; },
      shell: async command => { calls.push(['command', command]); return { status: 0, stdout: 'ok', stderr: '' }; },
    }) }) });
    assert.equal(row.outcome, 'green');
    assert.deepEqual(row.members, MEMBERS);
    assert.match(calls[0][1], /\/sweep$/u);
    assert.deepEqual(calls.slice(1), [['tests', [FILE]], ['command', 'printf audit']]);
    assert.deepEqual(readNightlyHistory(dir, { root: f.root }).runs, []);
    assert.equal(existsSync(join(f.root, 'main-red')), false);
    assert.equal(existsSync(join(f.root, 'gate-greens.jsonl')), false);
    assert.equal(fullRunDue(repo, { root: f.root, head: () => A }).due, true);
  });
});

/** A repository with two commits on main behind a bare local origin, and what origin's production holds. */
function productionFixture(t) {
  const repo = makeTempRepo({ name: 'production' });
  t.after(repo.cleanup);
  const first = git(repo.dir, 'rev-parse HEAD');
  git(repo.dir, 'commit -q --allow-empty -m second');
  git(repo.dir, 'push -q origin main');
  const second = git(repo.dir, 'rev-parse HEAD');
  const bare = join(repo.root, 'origin.git');
  const holds = () => { try { return git(bare, 'rev-parse --verify --quiet refs/heads/production') || null; } catch { return null; } };
  return { ...repo, first, second, bare, holds };
}

describe('the push to production', () => {
  it('git refuses a push of a commit that is not a descendant of what production holds', (t) => {
    const f = productionFixture(t);
    assert.equal(pushProduction({ path: f.dir, sha: f.second }).ok, true);
    git(f.dir, `checkout -q -b side ${f.first}`);
    git(f.dir, 'commit -q --allow-empty -m side');
    const side = git(f.dir, 'rev-parse HEAD');
    assert.equal(git(f.dir, 'rev-parse HEAD^'), f.first);
    for (const sha of [side, f.first]) {
      const pushed = pushProduction({ path: f.dir, sha });
      assert.equal(pushed.ok, false);
      assert.match(pushed.why, /rejected|failed to push/u);
    }
    assert.equal(f.holds(), f.second);
  });
});

/** memoro's repository, a fake clock, a fake whole test and run after repairs, and Part 1's repairs. */
function moveFixture(t) {
  const f = productionFixture(t);
  const repo = { name: 'memoro', path: f.dir };
  const env = { MC_WORK_ROOT: f.root, MC_HOME: f.root };
  const said = [];
  const whole = [];
  const reruns = [];
  const outcomes = { whole: [], again: [] };
  const clock = { at: '2027-01-05T13:00:00.000Z' };
  const now = () => new Date(clock.at);
  const run = async (measured, { sha, repair }) => {
    whole.push(sha);
    const { red = [], files = red, unanswered = [], stopped_at = null } = outcomes.whole.shift() || {};
    if (red.length) repair({ repo: measured.name, base: sha, files });
    return { repo: measured.name, commit: sha, red: stopped_at ? null : red, red_members: files, unanswered, stopped_at, tests: 100,
      verdict: stopped_at ? 'stopped' : red.length ? 'red' : 'green' };
  };
  const again = async ({ head, since, members, onPlan }) => {
    reruns.push({ head, since, members });
    onPlan({ changed: 14 });
    const outcome = outcomes.again.shift() || {};
    const verdict = outcome.stopped_at ? 'stopped' : outcome.red ? 'red' : 'green';
    const result = report({ ...outcome, verdict, commit: head });
    if (outcome.red) result.candidate.red_files = outcome.red;
    if (outcome.unanswered) result.unanswered = { files: outcome.unanswered, commands: [] };
    return { ...result, ok: !outcome.stopped_at };
  };
  const tick = async (extra = {}) => {
    const got = advanceMove(repo, { root: f.root, env, say: (line) => said.push(line), now, run, again, runs: () => [], ...extra });
    await got.done;
    return got.step;
  };
  const move = () => readMovesRecord({ root: f.root }).moves.at(-1);
  const scheduled = (at, extra = {}) => {
    clock.at = at;
    return startScheduledMove(repo, { root: f.root, now, runs: () => [], ...extra }).step;
  };
  const queued = () => readMainMends({ root: f.root, repo: 'memoro' }).filter((entry) => entry.state === 'queued');
  /** Whether the move had repairs of its own, and every one is free to go back to main. */
  const freed = () => {
    const { records } = readProductionRepairs({ root: f.root });
    return records.length > 0 && records.every((record) => Boolean(record.ended));
  };
  /** What the deploy mend was asked for: who asked, and where the run stopped. */
  const deployMends = () => readDeployMends({ root: f.root }).flatMap((mend) => mend.rows.map((row) => [row.origin, row.stopped_at]));
  let branches = 0;
  /** A commit on top of what `production` holds, pushed there. */
  const commitOnProduction = () => {
    const name = `repair-${++branches}`;
    git(f.dir, 'fetch -q origin');
    git(f.dir, `checkout -q -b ${name} ${f.holds()}`);
    writeFileSync(join(f.dir, `${name}.txt`), `${name}\n`);
    git(f.dir, `add ${name}.txt`);
    git(f.dir, `commit -q -m ${name}`);
    git(f.dir, 'push -q origin HEAD:production');
    git(f.dir, 'checkout -q main');
    return f.holds();
  };
  /** Every queued repair lands on `production`, as Part 1's mend does. */
  const land = () => {
    const head = commitOnProduction();
    updateMainMends({ root: f.root, repo: 'memoro' }, (entries) => landOnProduction({ root: f.root }, entries.filter((entry) => entry.state === 'queued'), head));
    return head;
  };
  return { ...f, repo, said, whole, reruns, outcomes, clock, now, tick, move, scheduled, queued, freed, deployMends, commitOnProduction, land };
}

describe('a move of main to production', () => {
  it('starts at 02:00 Swedish time only, once a day, and not when that has passed', (t) => {
    const f = moveFixture(t);
    for (const at of ['2027-01-05T00:59:00.000Z', '2027-01-05T07:00:00.000Z', '2027-01-05T13:00:00.000Z', '2027-01-05T19:00:00.000Z', '2027-01-05T01:12:00.000Z']) assert.equal(f.scheduled(at), 'none', at);
    assert.equal(f.scheduled('2027-01-05T01:00:00.000Z'), 'started');
    assert.equal(f.scheduled('2027-01-05T01:05:00.000Z'), 'none', 'one time starts one move');
    assert.equal(f.scheduled('2027-01-06T01:00:00.000Z'), 'skipped', 'a move is in progress');
    assert.equal(readMovesRecord({ root: f.root }).moves.length, 1);
    assert.equal(f.holds(), null, 'the start alone moves nothing');
  });

  it('is skipped while a deploy ships, and for nothing new only when production is tested', async (t) => {
    const f = moveFixture(t);
    assert.equal(f.scheduled('2027-01-05T01:00:00.000Z', { busy: () => true }), 'skipped');
    assert.equal(f.scheduled('2027-01-06T01:00:00.000Z'), 'started');
    assert.deepEqual([await f.tick({ busy: () => true }), f.holds(), f.whole], ['wait', null, []], 'a deploy that began after the start holds production still');
    f.outcomes.whole.push({ stopped_at: 'killed' }, { stopped_at: 'killed' });
    assert.deepEqual([await f.tick(), await f.tick()], ['test', 'test']);
    assert.equal(f.move().state, 'untested');
    assert.ok(f.freed(), 'what was repaired goes back to main');
    assert.match(f.said.at(-1), /ended untested: the whole test could not be measured twice in a row \(killed\)$/u);
    assert.match(untestedItem(readMovesRecord({ root: f.root }).moves).line, /^memoro has no tested version since 2027-01-06 02:00 — the move of 02:00 ended untested: /u);
    assert.equal(f.scheduled('2027-01-07T01:00:00.000Z'), 'started', 'nothing new, and untested: made again');
    assert.equal(await f.tick(), 'test');
    assert.equal(f.move().state, 'tested');
    assert.equal(untestedItem(readMovesRecord({ root: f.root }).moves), null);
    assert.equal(f.scheduled('2027-01-08T01:00:00.000Z'), 'still', 'nothing new, and tested: no move');
    git(f.dir, 'commit -q --allow-empty -m same');
    git(f.dir, 'push -q origin main');
    const same = git(f.dir, 'rev-parse HEAD');
    for (const at of ['2027-01-09T01:00:00.000Z', '2027-01-10T01:00:00.000Z']) {
      assert.deepEqual([f.scheduled(at), f.holds()], ['still', same], 'a new commit with tested content is taken without a test');
    }
    assert.equal(f.whole.length, 3);
  });

  it('is not moved over a repaired version until the desk has answered', async (t) => {
    const f = moveFixture(t);
    const env = { MC_WORK_ROOT: f.root, MC_HOME: f.root };
    const hold = () => productionHold({ env, root: f.root, historyRoot: f.root });
    startMove({ root: f.root }, { why: 'schedule', now: f.now });
    f.outcomes.whole.push({ red: ['tests/a.test.js'] });
    await f.tick({ hold });
    const head = f.land();
    assert.deepEqual([await f.tick({ hold }), f.move().state, hold().sha], ['run', 'tested', head]);
    git(f.dir, 'merge -q -m back origin/production');
    git(f.dir, 'commit -q --allow-empty -m newer');
    git(f.dir, 'push -q origin main');
    assert.equal(f.scheduled('2027-01-06T01:00:00.000Z', { hold }), 'skipped');
    const asked = moveNext({ root: f.root }, { why: 'typed', now: f.now });
    assert.deepEqual([await f.tick({ hold }), await f.tick({ hold }), f.holds()], ['held', 'held', head], 'production stands still');
    assert.deepEqual([readMovesRecord({ root: f.root }).due.id, f.move().head], [asked.id, head], 'what was asked for waits, and no move is open');

    syncDeskItems({ env, home: f.root, root: f.root, mc: f.root });
    const item = listDeskItems({ env }).find((one) => one.kind === 'production-repaired');
    assert.ok(hold(), 'an open item is no answer');
    writeDeskItem({ ...item, state: 'closed' }, { env });
    assert.equal(hold(), null);
    assert.equal(await f.tick({ hold }), 'test');
    assert.deepEqual([f.move().id, f.holds()], [asked.id, git(f.dir, 'rev-parse main')]);
  });

  it('is not moved over a version that is not tested green: that one is tested again, and main waits', async (t) => {
    const f = moveFixture(t);
    const env = { MC_WORK_ROOT: f.root, MC_HOME: f.root };
    const hold = () => productionHold({ env, root: f.root, historyRoot: f.root });
    startMove({ root: f.root }, { why: 'typed', now: f.now });
    f.outcomes.whole.push({ stopped_at: 'killed' }, { stopped_at: 'killed' });
    assert.deepEqual([await f.tick({ hold }), await f.tick({ hold }), f.move().state], ['test', 'test', 'untested']);
    const held = f.holds();
    git(f.dir, 'commit -q --allow-empty -m newer');
    git(f.dir, 'push -q origin main');
    const asked = moveNext({ root: f.root }, { why: 'typed', now: f.now });
    assert.ok(asked.started, 'asked for before the runner looks');
    assert.deepEqual([await f.tick({ hold }), f.holds(), readMovesRecord({ root: f.root }).due.id], ['held', held, asked.id]);

    assert.equal(f.scheduled('2027-01-06T01:00:00.000Z', { hold }), 'started');
    assert.deepEqual([await f.tick({ hold }), f.move().state, f.move().source, f.holds(), f.whole.at(-1)], ['test', 'tested', 'production', held, held]);
    assert.equal(readMovesRecord({ root: f.root }).due.id, asked.id, 'main still waits its turn');
    assert.equal(await f.tick({ hold }), 'test');
    assert.deepEqual([f.move().id, f.holds()], [asked.id, git(f.dir, 'rev-parse main')], 'green: main is taken');
  });

  it('puts the repair of a deploy alone on the version it repairs, and leaves the rest of main', async (t) => {
    const f = moveFixture(t);
    startMove({ root: f.root }, { why: 'schedule', now: f.now });
    await f.tick();
    const held = f.holds();
    git(f.dir, 'config user.name mc');
    git(f.dir, 'config user.email mc@example.test');
    const commit = (name) => {
      writeFileSync(join(f.dir, name), `${name}\n`);
      git(f.dir, `add ${name}`);
      git(f.dir, `commit -q -m ${name}`);
      git(f.dir, 'push -q origin main');
      return git(f.dir, 'rev-parse HEAD');
    };
    commit('newer.txt');
    const repair = commit('deploy-repair.txt');
    commit('newest.txt');
    movePicks({ root: f.root }, { why: 'deploy', picks: [repair], now: f.now });
    assert.equal(await f.tick({ hold: () => ({ sha: held, why: 'being repaired' }) }), 'run', 'the hold stops main, not the repair');
    const head = f.holds();
    assert.equal(git(f.dir, `rev-parse ${head}^`), held);
    assert.equal(git(f.dir, `diff --name-only ${held} ${head}`), 'deploy-repair.txt');
    assert.deepEqual([f.move().state, f.move().head, f.reruns, f.whole.length], ['tested', head, [{ head, since: held, members: [] }], 1]);
    assert.deepEqual(readProductionRepairs({ root: f.root }).records.at(-1).repairs.map((one) => [one.commit, one.from]), [[head, repair]], 'the desk hears of it and it goes back');

    writeFileSync(join(f.dir, 'newest.txt'), 'changed\n');
    git(f.dir, 'commit -q -a -m needs-more');
    git(f.dir, 'push -q origin main');
    movePicks({ root: f.root }, { why: 'deploy', picks: [git(f.dir, 'rev-parse HEAD')], now: f.now });
    assert.deepEqual([await f.tick(), f.move().state, f.holds()], ['ended', 'untested', head]);
    assert.match(f.said.at(-1), /does not apply to [0-9a-f]{7} without the rest of main/u);
  });

  it('moves production forward to main and calls a green whole test tested', async (t) => {
    const f = moveFixture(t);
    startMove({ root: f.root }, { why: 'schedule', now: f.now });
    assert.equal(await f.tick(), 'test');
    assert.deepEqual([f.holds(), f.whole, f.move().state, f.move().head], [f.second, [f.second], 'tested', f.second]);
    assert.match(f.said[0], /^mc: main moved to production at [0-9a-f]{7} — one whole test of it; main stays open$/u);
    assert.match(f.said.at(-1), /: GREEN, 0 min — production holds a tested version$/u);
    assert.equal(await f.tick(), 'none');
  });

  it('repairs reds on production and runs them and the silent members again, without a second whole test', async (t) => {
    const f = moveFixture(t);
    startMove({ root: f.root }, { why: 'schedule', now: f.now });
    f.outcomes.whole.push({ red: ['tests/a.test.js'], unanswered: ['tests/b.test.js'] });
    await f.tick();
    assert.deepEqual([f.move().state, f.queued().map((entry) => [entry.file, entry.production])], ['repairing', [['tests/a.test.js', f.move().id]]]);
    assert.ok(f.said.some((line) => /: 1 test gave no verdict — run with the reds after the repairs$/u.test(line)), f.said.join('\n'));
    assert.equal(await f.tick(), 'wait', 'the repair is not landed');
    const head = f.land();
    assert.equal(await f.tick(), 'run');
    assert.deepEqual(f.reruns, [{ head, since: f.second, members: ['tests/a.test.js', 'tests/b.test.js'] }]);
    assert.ok(f.said.some((line) => /after 1 repair — running again: what was red \(1 test file\), 1 test without a verdict, 14 tests in the core and of what the repairs reach$/u.test(line)), f.said.join('\n'));
    assert.deepEqual([f.move().state, f.move().head, f.whole.length], ['tested', head, 1]);
    assert.match(f.said.at(-1), /^mc: run 1 of 3 GREEN at [0-9a-f]{7}, 0 min — production holds a tested version; the repairs go back to main$/u);
    assert.ok(readProductionRepairs({ root: f.root }).records.every((record) => record.ended), 'the repairs are free to go back');
  });

  it('counts a silent member as never green, and makes at most three runs', async (t) => {
    const f = moveFixture(t);
    startMove({ root: f.root }, { why: 'schedule', now: f.now });
    f.outcomes.whole.push({ unanswered: ['tests/b.test.js'] });
    await f.tick();
    assert.equal(f.move().state, 'repairing', 'no red is not green while a member is silent');
    f.outcomes.again.push({ red: ['tests/a.test.js'] }, { stopped_at: 'killed' }, { red: ['tests/a.test.js'] });
    assert.equal(await f.tick(), 'run');
    assert.equal(f.queued().length, 1);
    f.land();
    assert.equal(await f.tick(), 'run');
    assert.equal(await f.tick(), 'run');
    assert.deepEqual([f.move().state, f.move().runs.map((entry) => entry.result)], ['untested', ['red', 'unmeasured', 'red']]);
    assert.match(f.said.at(-1), /ended untested: tests\/a\.test\.js is still red after 3 runs — the repairs made go back to main; the next move is at 02:00$/u);
    assert.ok(f.freed(), 'the repairs made are free to go back');
    assert.deepEqual([await f.tick(), f.reruns.length, f.queued().length], ['none', 3, 0]);
  });

  it('does not count a run green while a member of it gave no verdict', async (t) => {
    const f = moveFixture(t);
    startMove({ root: f.root }, { why: 'schedule', now: f.now });
    f.outcomes.whole.push({ unanswered: ['tests/b.test.js'] });
    await f.tick();
    f.outcomes.again.push({ unanswered: ['tests/b.test.js'] });
    assert.equal(await f.tick(), 'run');
    assert.deepEqual([f.move().state, f.move().runs.map((entry) => entry.result)], ['running', ['unmeasured']]);
    assert.equal(await f.tick(), 'run');
    assert.equal(f.move().state, 'tested');
  });

  it('ends untested on a repair that failed twice or was dropped', async (t) => {
    for (const [fault, words] of [
      [{ state: 'dropped', failures: 2, session_log: '/logs/mend.log' }, /the repair of tests\/a\.test\.js failed twice \(\/logs\/mend\.log\)$/u],
      [{ state: 'dropped', failures: 0, reason: 'not a fault of the code' }, /the repair of tests\/a\.test\.js was dropped \(not a fault of the code\)$/u],
    ]) {
      const f = moveFixture(t);
      startMove({ root: f.root }, { why: 'schedule', now: f.now });
      f.outcomes.whole.push({ red: ['tests/a.test.js'] });
      await f.tick();
      updateMainMends({ root: f.root, repo: 'memoro' }, (entries) => { Object.assign(entries[0], fault); });
      await f.tick();
      assert.equal(f.move().state, 'untested');
      assert.ok(f.freed(), 'the repairs made are free to go back');
      assert.match(f.said.at(-1), words);
      assert.equal(f.reruns.length, 0);
    }
  });

  it('names the reds by file in the run after repairs, and in the reading of a report', async (t) => {
    const f = moveFixture(t);
    startMove({ root: f.root }, { why: 'schedule', now: f.now });
    f.outcomes.whole.push({ red: ['adds up › with tax', 'command:css:lint'], files: ['tests/a.test.js', 'command:css:lint'] });
    await f.tick();
    f.land();
    await f.tick();
    assert.deepEqual(f.reruns.map((entry) => entry.members), [['tests/a.test.js', 'command:css:lint']]);
    const read = report({ verdict: 'red', red: ['adds up › with tax'], commit: f.second });
    read.candidate.red_files = ['tests/a.test.js'];
    assert.deepEqual(runOfReport(f.repo, read, { root: f.root }).red_members, ['tests/a.test.js']);
  });

  it('goes on from the whole test of a move that ended untested, over what came to main since', async (t) => {
    const f = moveFixture(t);
    startMove({ root: f.root }, { why: 'schedule', now: f.now });
    f.outcomes.whole.push({ red: ['tests/a.test.js'], unanswered: ['tests/b.test.js'] });
    await f.tick();
    updateMainMends({ root: f.root, repo: 'memoro' }, (entries) => { Object.assign(entries[0], { state: 'dropped', failures: 2 }); });
    await f.tick();
    assert.equal(f.move().state, 'untested');
    git(f.dir, 'commit -q --allow-empty -m next');
    git(f.dir, 'push -q origin main');
    const head = git(f.dir, 'rev-parse HEAD');
    startMove({ root: f.root }, { why: 'deploy', now: f.now });
    assert.equal(await f.tick(), 'run');
    assert.deepEqual([f.holds(), f.whole.length], [head, 1], 'no second whole test');
    assert.deepEqual(f.reruns, [{ head, since: f.second, members: ['tests/a.test.js', 'tests/b.test.js'] }]);
    assert.deepEqual([f.move().state, f.move().head], ['tested', head]);
    startMove({ root: f.root }, { why: 'schedule', now: f.now });
    assert.equal(await f.tick(), 'test', 'after a tested version the next move is tested whole');
  });

  it('carries the reds of a check that came during a move into the next one, which repairs them', async (t) => {
    const f = moveFixture(t);
    startMove({ root: f.root }, { why: 'schedule', now: f.now });
    const started = '2027-01-05T12:00:00.000Z';
    const check = { key: checkMemberKey('health', started), part: 'health', why: 'no answer', sha: f.second, started,
      verdict: '/logs/verdict.md', taken_back: false, finder: 'the check of a deploy' };
    const due = moveNext({ root: f.root }, { why: 'red check after a deploy', checks: [check], now: f.now });
    assert.equal(due.started, false);
    assert.equal(await f.tick(), 'test');
    assert.deepEqual([f.move().state, f.queued()], ['tested', []], 'the move in progress is not the one that repairs it');
    assert.equal(await f.tick(), 'test', 'nothing new on main, and still a move');
    assert.deepEqual([f.move().id, f.move().checks, f.queued().map((entry) => [entry.file, entry.production])], [due.id, [check], [[check.key, due.id]]]);
    assert.equal(f.move().state, 'repairing', 'a green whole test does not answer a red check');
    f.land();
    assert.equal(await f.tick(), 'run');
    assert.deepEqual([f.reruns.map((entry) => entry.members), f.move().state], [[[]], 'tested']);
  });

  it('tests and repairs what production holds without taking main, also while its repairs are not back', async (t) => {
    const f = moveFixture(t);
    startMove({ root: f.root }, { why: 'schedule', now: f.now });
    f.outcomes.whole.push({ red: ['tests/a.test.js'] });
    await f.tick();
    const repaired = f.land();
    updateMainMends({ root: f.root, repo: 'memoro' }, (entries) => { Object.assign(entries[0], { state: 'dropped', failures: 0, reason: 'x' }); });
    await f.tick();
    assert.equal(f.move().state, 'untested');
    git(f.dir, 'commit -q --allow-empty -m newer');
    git(f.dir, 'push -q origin main');
    startMove({ root: f.root }, { why: 'deploy', source: 'production', now: f.now });
    assert.equal(await f.tick(), 'run');
    assert.deepEqual([f.holds(), f.move().state, f.move().head, f.whole.length], [repaired, 'tested', repaired, 1]);
    assert.deepEqual(f.reruns, [{ head: repaired, since: f.second, members: ['tests/a.test.js'] }]);
    // A red check after a deploy of that version: repaired on it, with no second whole test and nothing from main.
    const check = { key: checkMemberKey('health', f.clock.at), part: 'health', why: 'no answer', sha: repaired, started: f.clock.at, verdict: '/v.md', taken_back: false, finder: 'the check of a deploy' };
    moveNext({ root: f.root }, { why: 'red check after a deploy', source: 'production', checks: [check], now: f.now });
    assert.equal(await f.tick(), 'wait', 'the repair is asked for at once');
    assert.deepEqual([f.holds(), f.queued().map((entry) => entry.file)], [repaired, [check.key]]);
    const again = f.land();
    assert.equal(await f.tick(), 'run');
    assert.deepEqual([f.move().state, f.move().head, f.whole.length, f.reruns.at(-1).since], ['tested', again, 1, repaired]);
  });

  it('asks the deploy mend for a whole test, or a run after repairs, that cannot start', async (t) => {
    const whole = moveFixture(t);
    startMove({ root: whole.root }, { why: 'schedule', now: whole.now });
    const round = async () => report({ verdict: 'stopped', stopped_at: 'worktree' });
    assert.equal(await whole.tick({ run: (repo, options) => fullRun(repo, { ...options, round }) }), 'test');
    assert.deepEqual(whole.deployMends(), [['full-run', 'worktree']]);

    const after = moveFixture(t);
    startMove({ root: after.root }, { why: 'schedule', now: after.now });
    after.outcomes.whole.push({ unanswered: ['tests/b.test.js'] });
    after.outcomes.again.push({ stopped_at: 'worktree' });
    assert.deepEqual([await after.tick(), after.deployMends(), await after.tick()], ['test', [], 'run']);
    assert.deepEqual(after.deployMends(), [['full-run', 'worktree']]);
  });

  it('measures after repairs at production\'s head: the named members and what changed since main', async () => {
    const asked = [];
    await runAfterRepairs({ repo: { path: '/repos/memoro' }, head: OTHER, since: SHA, members: ['tests/a.test.js'], root: '/nowhere', env: {},
      gate: async (options) => { asked.push(options); } });
    assert.deepEqual(asked.map(({ repoPath, full, expectedSha, sweep }) => [repoPath, full, expectedSha, sweep.members, sweep.since]),
      [['/repos/memoro', true, OTHER, ['tests/a.test.js'], SHA]]);
  });

  it('waits for the repairs before to reach main before production takes anything', async (t) => {
    const f = moveFixture(t);
    assert.equal(pushProduction({ path: f.dir, sha: f.second }).ok, true);
    const ahead = f.commitOnProduction();
    assert.equal(f.scheduled('2027-01-06T01:00:00.000Z'), 'skipped', 'a scheduled time on the way back is skipped');
    startMove({ root: f.root }, { why: 'deploy', now: f.now });
    assert.deepEqual([await f.tick(), await f.tick(), f.holds()], ['wait', 'wait', ahead]);
    assert.equal(f.said.filter((line) => line.includes('waits for the repairs before to reach main')).length, 1);
    git(f.dir, `push -q origin ${ahead}:refs/heads/main`);
    assert.equal(await f.tick(), 'test');
    assert.deepEqual([f.holds(), f.move().state], [ahead, 'tested']);
  });

  it('repairs a red suite of a deploy on production, at most three runs, and frees the repairs when it ends', async (t) => {
    const f = moveFixture(t);
    startMove({ root: f.root }, { why: 'schedule', now: f.now });
    await f.tick();
    const red = (head) => deployRed({ deploy: 'one', head, suites: [{ name: 'chat answers', exit: 1 }] }, { root: f.root, now: f.now, mendRoot: f.root });
    let head = f.second;
    for (let n = 1; n <= 3; n += 1) {
      assert.equal(red(head).run, n);
      assert.equal(f.queued().length, 1);
      head = f.land();
      assert.equal(await f.tick(), 'run');
      assert.equal(f.move().state, 'tested');
    }
    assert.deepEqual(f.reruns.map((entry) => entry.members), [[], [], []], 'the suite itself is measured by the deploy');
    assert.equal(red(head).refused, '3 runs are used');
    assert.ok(!readProductionRepairs({ root: f.root }).records.find((one) => one.id === 'deploy-one').ended);
    closeDeployCycle('one', { root: f.root, now: f.now, mendRoot: f.root });
    assert.ok(readProductionRepairs({ root: f.root }).records.find((one) => one.id === 'deploy-one').ended);
  });
});
