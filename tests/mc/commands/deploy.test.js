/**
 * `mc deploy` — the reading, the gate, the deployer that runs the script
 * beside the merges, and the row it leaves behind. It asks nothing: `deps.ask`
 * is a fake that throws, so a test in which the verb asks is red.
 *
 * Nothing real is behind any of it: git, the version endpoint, the nightly
 * history and `npm run deploy` are all handed in. The lease and
 * the record are the exceptions and deliberately so — they are what this verb
 * exists to leave behind, and MC_HOME and MC_WORK_ROOT both point at throwaway
 * directories here, so the real `repo-lease.js` and the real `deploys.tsv` are
 * written and read back.
 */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { beforeEach, describe, it } from 'node:test';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';

import {
  attemptRelease, continueRelease, deployPlan, deploySource, deployWorktreePath, leftoverStamps, parseDeployArgs, planLines, readScriptOutput, run,
  deployLogPath, followDeploy, ship, spawnDeployDefault, startDeployerDefault, startPreparerDefault,
  worktreeState, DISK_BUSY_WAIT_MS, takenBackFloor,
} from '../../../src/mc/commands/deploy.js';
import { beforePath, readBeforeFile, statePath, takeBeforeReading } from '../../../src/mc/deploy-check.js';
import { classifyStop, readDeployMends, requestDeployRepair, retryVerdict } from '../../../src/mc/deploy-repair.js';
import { answerMainMend, readMainMends, requestMainRepair, updateMainMends } from '../../../src/mc/main-repair.js';
import { createDiskPressure } from '../../../src/mc/disk-pressure.js';
import { exerciseApp, gateSet, measureGate, pickCommit } from '../../../src/mc/deploy-gate.js';
import { admit, refusalText } from '../../../src/mc/dev-servers.js';
import { devPoolPath, disownReservation } from '../../../src/mc/dev-reservations.js';
import { readRelease, releaseBranch, releaseStateLine, writeRelease } from '../../../src/mc/deploy-release.js';
import { addClaimGroup, claimFullRun, releaseClaim } from '../../../src/mc/full-run-claim.js';
import { readNightlyHistory, recordNightlyRun } from '../../../src/mc/nightly-history.js';
import { fullRun, runOfReport } from '../../../src/mc/nightly-loop.js';
import { commandFailure } from '../../../src/mc/command-failure.js';
import { git as fixtureGit, makeTempRepo } from '../_helpers/git-fixture.js';
import { tryGit } from '../../../src/mc/git.js';
import {
  HOLDER_WAIT_MS, holderPath, placeWorktree, readHolder, takeHolder,
} from '../../../src/mc/deploy-worktree.js';
import { preparationLogPath, preparationPath, preparationState, prepare, readPreparation, writePreparation } from '../../../src/mc/deploy-prepare.js';
import { processAlive } from '../../../src/mc/lease-owner.js';
import { deployBar, deployProgress, readDeployProgress } from '../../../src/mc/deploy-progress.js';
import { mainWorktree } from '../../../src/mc/git.js';
import {
  DEPLOYS_HEADER, deploysPath, lastAttempt, lastDeploy, readDeploys, recordEnd, recordStart, versionCells,
} from '../../../src/mc/deploys.js';
import { endRun, startRun } from '../../../src/mc/language-runs.js';
import { claimLease, readLease, releaseLease } from '../../../src/mc/repo-lease.js';
import { setLogPath } from '../../../src/mc/logger.js';
import { realLock } from '../../../src/mc/runner-lock.js';
import { runSuites } from '../../../src/mc/test-environment.js';
import { whyCell } from '../../../src/mc/take-back.js';
import { bindRehearsal, readRehearsal, startingPoint, updateRehearsal } from '../../../src/mc/rehearsal.js';
import { readChecks, readStagingDeploy } from '../../../src/mc/rehearsal-staging.js';

const SHA = '1a2b3c4d5e6f70819293a4b5c6d7e8f900112233';
const LIVE = '9f8e7d6c5b4a39281706f5e4d3c2b1a099887766';
const PATH = '/tmp/does-not-exist/memoro';
const REPOS = [{ name: 'memoro', path: PATH }, { name: 'memoro-cli', path: '/tmp/does-not-exist/memoro-cli' }];

/** The colours `deploy.mjs` prints its landmarks in, so the parsing is tested
 * against the bytes rather than against a cleaned-up version of them. */
const CYAN = '\u001B[36m'; const RESET = '\u001B[0m'; const DIM = '\u001B[2m';
const GREEN = '\u001B[32m'; const BOLD = '\u001B[1m'; const RED = '\u001B[31m'; const YELLOW = '\u001B[33m';
const stepLine = (label) => `\n${CYAN}▸ ${label}${RESET}\n`;

/** A `deploy.mjs` that gets as far as `stopAt` and then either finishes or
 * falls over, printing what the real one prints on the way. */
function fakeScript({
  steps = [], build = '23533', commit = SHA, verify = true, code = 0, failure = '', production = '', retries = 0,
  last = '',
} = {}) {
  return async ({ onOutput }) => {
    for (const label of steps) onOutput(stepLine(label));
    for (let i = 0; i < retries; i += 1) onOutput(`${YELLOW}  ↻ wrangler deploy failed after 0s: fetch failed.${RESET}\n`);
    if (code === 0) {
      if (verify) onOutput(`${DIM}  Live /api/version verified: build ${build} · ${commit}${RESET}\n`);
      onOutput(`\n${GREEN}${BOLD}✓ Deploy complete${RESET} ${DIM}build ${build} · ${commit}${RESET}\n`);
    } else {
      onOutput(`\n${RED}✗ Deploy failed${RESET}\n${DIM}${failure}${RESET}\n`);
      if (production) onOutput(`\n  ${BOLD}Production ${RESET}${production}\n`);
    }
    if (last) onOutput(`${last}\n`);
    return { code };
  };
}

const FULL_RUN = ['Deploy source preflight', 'wrangler deploy', 'wrangler deploy (tail-worker)', 'Verify live version'];

/** `git diff HEAD --unified=0` of the tree the deploy of 957cebb left on
 * 2026-10-05, when it was killed between stamping and restoring. */
const STAMP_DIFF = [
  'diff --git a/public/sw.js b/public/sw.js',
  '--- a/public/sw.js',
  '+++ b/public/sw.js',
  '@@ -17 +17 @@',
  "-const CACHE_VERSION = 'dev-brand-thinker-warm-relief01';",
  "+const CACHE_VERSION = 'v957cebb3d0b7';",
  'diff --git a/src/version.js b/src/version.js',
  '--- a/src/version.js',
  '+++ b/src/version.js',
  '@@ -1,20 +1,6 @@',
  '-/**',
  '- * Worker version constants.',
  '+// Auto-generated by scripts/inject-version.mjs at deploy time. Do not edit.',
  ' export const VERSION = "1.0.0";',
  '-export const COMMIT = "dev";',
  '+export const COMMIT = "957cebb";',
  '+export const COMMIT_FULL = "957cebb3d0b7b294abfe5bb38bcb100eafa99b01";',
  '+export const BUILD_TIME = "2026-10-05T20:05:01.000Z";',
  '+export const BUILD_NUMBER = 24804;',
].join('\n');

let work = null;

function io() {
  const out = { stdout: '', stderr: '' };
  return { out, stdout: { write: (s) => { out.stdout += s; } }, stderr: { write: (s) => { out.stderr += s; } } };
}

/** Where `main` is checked out on the machine the test is describing. */
const MAIN_WT = '/tmp/does-not-exist/mc/plan/msr-core/memoro';
const porcelain = (stanzas) => stanzas.map((lines) => lines.join('\n')).join('\n\n');
const worktreeList = (mainAt = MAIN_WT) => porcelain([
  [`worktree ${PATH}`, 'HEAD 0000000000000000000000000000000000000000', 'branch refs/heads/language-content-open-decisions'],
  ...(mainAt ? [[`worktree ${mainAt}`, `HEAD ${SHA}`, 'branch refs/heads/main']] : []),
  ['worktree /tmp/does-not-exist/scratch', 'HEAD 1111111111111111111111111111111111111111', 'detached'],
]);

/**
 * git as the verb uses it: fetch, rev-parse, log, rev-list, plus the three
 * readings of the worktree it will run in. `state` answers `status --porcelain`
 * and the two `rev-list --count` ranges per worktree path, so a test says where
 * `main` is *and* what state it is in without a repository anywhere.
 *
 * The history the picker reads is a line of commits: `chain` is what
 * `rev-list --first-parent <live>..origin/main` lists, newest first (default: the
 * tip alone), `ancestors(a, b)` what `merge-base --is-ancestor a b` says (default:
 * yes), `unknown` the refs this checkout does not have, `head` where the worktree
 * stands, `shows` the `.mc/test.json` each commit holds and `fails` the git
 * commands (by their first words) that exit non-zero.
 */
function fakeGit({
  sha = SHA, counts = {}, subject = 'the change that would ship', fetch = true,
  worktrees = worktreeList(), state = {}, localMain = true, add = '', ff = '', diff = null,
  chain = null, ancestors = () => true, unknown = [], head = null, shows = {}, fails = [],
} = {}) {
  const calls = [];
  const at = (cwd) => state[cwd] || { dirty: [], ahead: 0, behind: 0 };
  const failing = (args) => fails.some((words) => words.split(' ').every((word, index) => args[index] === word));
  const git = (cwd, args) => {
    calls.push({ cwd, args });
    if (failing(args)) return null;
    if (args[0] === 'fetch') return fetch ? '' : null;
    if (args[0] === 'rev-parse') {
      const ref = args.at(-1);
      if (ref === 'HEAD') return head || sha;
      if (ref.endsWith('^{commit}')) return unknown.includes(ref.slice(0, -9)) ? null : ref.slice(0, -9);
      return sha;
    }
    if (args[0] === 'log') return subject;
    if (args[0] === 'worktree' && args[1] === 'list') return worktrees;
    if (args[0] === 'worktree' && args[1] === 'add') return add;
    if (args[0] === 'show-ref') return localMain ? '' : null;
    if (args[0] === 'status') return at(cwd).dirty.join('\n');
    if (args[0] === 'merge-base') return ancestors(args[2], args[3]) ? '' : null;
    if (args[0] === 'merge') return ff;
    if (args[0] === 'reset') return '';
    if (args[0] === 'clean') return '';
    if (args[0] === 'diff') return diff;
    if (args[0] === 'rev-list' && args[1] === '--first-parent') {
      // `chain` is the line of commits, or a function of the range asked for (null: git failed).
      const listed = typeof chain === 'function' ? chain(args.at(-1)) : (chain || [sha]);
      return listed === null ? null : listed.join('\n');
    }
    if (args[0] === 'rev-list') {
      const range = args.at(-1);
      if (range === 'origin/main..HEAD') return String(at(cwd).ahead);
      if (range === 'HEAD..origin/main') return String(at(cwd).behind);
      return Object.hasOwn(counts, range) ? String(counts[range]) : null;
    }
    return null;
  };
  git.calls = calls;
  return git;
}

const noNightly = () => ({ runs: 0, last: null, measured: null, red: [] });
const nightlyOn = (commit, red = 0) => () => ({
  runs: 1, last: null, red: [],
  measured: { at: '2026-09-03T02:00:00Z', outcome: red ? 'failed' : 'passed', commit, tests: 900, red },
});

/** A completed full run as the history keeps it. */
const fullRunOf = (commit = SHA, extra = {}) => ({
  at: '2026-11-14T02:00:00Z', duration_ms: 25 * 60_000, commit, outcome: 'passed', stopped_at: null, reason: null, tests: 900, red: [], ...extra,
});

/**
 * The gate's two measurements with nothing real behind them: the run history
 * and `fullRun` for the first, the shared checkout's server and the suite
 * runner for the second. `calls` records what was started, so a refusal can say
 * that nothing was — above all, that the deploy script never was.
 *
 * `served` is the commit the fake server says it was built from; `outcomes` is
 * what each declared suite does (`ok`, `red`, `skip`, `unmeasured`).
 */
function gateFake({
  runs = [fullRunOf()], started = null, mends = [], suites = ['smoke'], outcomes = {}, served = SHA, declared = null,
  appError = null, dirtyNow = [], servedDirty = undefined,
  head = SHA, branch = '', contained = true, held = {}, shown = null, checkoutFails = false, revive = null,
  staticServed = null, runner = null, origin = SHA, existing = [], place = null,
} = {}) {
  const calls = {
    fullRun: [], history: 0, servers: [], statics: [], suites: [], mends: 0, git: [], holds: [], follows: 0, ensures: [], sleeps: [], order: [],
    placed: [], stopped: [], ensuredIn: [],
  };
  // The servers the registry would list for mc's own deploy worktree: the ones already there, then those an ensure starts.
  const live = [...existing];
  const declaration = declared || { suites: suites.map((name) => ({ name })), environments: { dev: { service: 'app' } } };
  // The checkout, as the exercise places it: `checkout --detach` moves it, and the
  // fake servers are built from wherever it stands when they are (re)started.
  const checkout = { head };
  const measured = [];
  const declarationText = (at) => shown?.[at] ?? JSON.stringify({
    schema_version: 1,
    ...declaration,
    suites: declaration.suites.map((suite) => ({ argv: ['node', `${suite.name}.js`], ...suite })),
  });
  const gitIn = (worktree, args) => {
    calls.git.push({ worktree, args });
    calls.order.push(`git:${args[0]}`);
    const out = (status = 0, stdout = '', stderr = '') => ({ status, stdout, stderr });
    if (args[0] === 'show') return out(0, declarationText(args[1].split(':')[0]));
    if (args[0] === 'branch') return out(0, `${branch}\n`);
    if (args[0] === 'merge-base') return contained ? out(0) : out(1);
    if (args[0] === 'checkout') {
      if (checkoutFails) return out(1, '', 'error: cannot detach');
      checkout.head = args[2];
      return out(0);
    }
    return out(1, '', 'not faked');
  };
  // What an ensure that is not pinned does to the checkout, as `followMain` does: fast-forwards it to origin/main.
  // The shared route's checkout only: an ensure for any other worktree (mc's own deploy worktree) has no main to follow.
  const SHARED = '/tmp/does-not-exist/shared/memoro';
  const follow = (pinned, worktree = SHARED) => { if (!pinned && worktree === SHARED) { calls.follows += 1; checkout.head = origin; } };
  const startedServer = (service) => {
    const id = `${service}-${live.length + 1}`;
    live.push({ instance_id: id, service, worktree_path: 'own' });
    return id;
  };
  const resultOf = (name) => {
    const how = outcomes[name] || 'ok';
    return {
      name, ok: how === 'ok' || how === 'skip', unmeasured: how === 'unmeasured', skipped: how === 'skip',
      status: how === 'ok' ? 0 : how === 'skip' ? 78 : 1, seconds: 3, tail: outcomes[`${name}:tail`] || `${name} said ${how}\n`,
      ...(outcomes[`${name}:output`] ? { output_path: outcomes[`${name}:output`] } : {}),
    };
  };
  const gate = {
    history: () => { calls.history += 1; return { runs: [...runs, ...measured] }; },
    // A full run the gate measured is in the history from then on, as the real one writes it.
    fullRun: async (repo) => { calls.fullRun.push(repo); const run = started || fullRunOf(SHA); measured.push(run); return run; },
    readMends: () => { calls.mends += 1; return mends; },
    root: work,
    mendRoot: work,
  };
  const suiteDeps = {
    sharedWorktree: () => SHARED,
    readDeclaration: () => ({ ok: true, declaration }),
    gitIn,
    servingWorktree: (worktree, { service }) => held[service] || null,
    mainHold: (server, { now, idleMs }) => { calls.order.push('hold'); calls.holds.push({ id: server.instance_id, now, idleMs }); return server.hold ? (typeof server.hold === 'function' ? server.hold(now) : server.hold) : null; },
    now: () => calls.clock ?? 0,
    sleep: async (ms) => { calls.sleeps.push(ms); calls.clock = (calls.clock ?? 0) + ms; },
    ensureAppServer: async (worktree, declared, options = {}) => {
      calls.ensures.push({ tier: 'app', pin: options.deps?.pin === true, head: checkout.head });
      calls.ensuredIn.push(worktree);
      follow(options.deps?.pin === true, worktree);
      if (appError) return { ok: false, error: appError };
      const commit = revive && calls.servers.length ? revive(calls.servers.length) : (served === 'checkout' ? checkout.head : served);
      calls.servers.push({ worktree, commit });
      startedServer('app');
      const builtFrom = servedDirty === undefined ? { commit } : { commit, dirty: servedDirty };
      return { ok: true, server: { built_from: builtFrom, health_url: 'http://127.0.0.1:1/api/version' }, baseUrl: 'http://127.0.0.1:1' };
    },
    ensureDevServer: async (worktree, declared, options = {}) => {
      calls.ensures.push({ tier: 'static', pin: options.pin === true, head: checkout.head });
      calls.ensuredIn.push(worktree);
      follow(options.pin === true, worktree);
      if (staticServed === null) return { ok: false, error: 'no static tier in this test' };
      const commit = staticServed === 'checkout' ? checkout.head : typeof staticServed === 'function' ? staticServed(calls.statics.length) : staticServed;
      calls.statics.push({ worktree, commit });
      startedServer('static');
      return { ok: true, server: { url: 'http://127.0.0.1:2/', instance_id: 'static-1', built_from: { commit } } };
    },
    tokenFor: async () => ({ name: null, token: null, from: null }),
    head: () => checkout.head,
    dirty: () => dirtyNow,
    // mc's own deploy worktree: placed at the pick by the function ship uses (the placing itself is
    // tested in its own cases), the servers the registry lists, and the stopping of those.
    placeWorktree: ({ worktree, sha }) => {
      calls.placed.push({ worktree, sha });
      if (place) return place({ worktree, sha });
      const from = checkout.head;
      checkout.head = sha;
      return { ok: true, moved: from !== sha, how: from !== sha ? 'reset' : null, strays: [], restored: [], from };
    },
    serversFor: () => live.map((server) => ({ ...server })),
    stopServer: (server) => {
      calls.stopped.push(server.instance_id);
      live.splice(live.findIndex((one) => one.instance_id === server.instance_id), 1);
      return { ok: true, instance_id: server.instance_id };
    },
    holderLock: (root, fn) => fn(),
    answers: async () => true,
    runSuites: async (options) => {
      const { declaration: declared, worktree } = options;
      calls.suites.push({ worktree, names: declared.suites.map((suite) => suite.name) });
      // A runner of the test's own: a suite that finds its server gone calls `revive`, as the real one does.
      if (runner) return runner(options, resultOf, calls, checkout);
      return { results: declared.suites.map((suite) => resultOf(suite.name)), gone: [], skipped: [] };
    },
  };
  return { gate, suites: suiteDeps, calls, checkout };
}

/**
 * The register's lock with something that happens just before the deploy's
 * admission takes it: after the gate has passed, before the admission. Once
 * the verb stopped asking nobody stands between the two, so a test makes the
 * race through this lock; `raced.ran` says that the racing step really ran. The
 * preparation's own lock (`deploy-prepare`) is passed through untouched.
 */
function lockWithRace(race) {
  const raced = { ran: 0 };
  const lock = (root, fn, options) => {
    if (options?.name === 'deploy') { raced.ran += 1; race(); }
    return realLock(root, fn, options);
  };
  return { lock, raced };
}

/**
 * A refusing admission: the stop for a test that has to end after the gate
 * passed and before anything ships (where such a test once answered no at the
 * question). A language run, by this test process, starts at the admission
 * under the lock, so the admission refuses with exit 1 and no deployer starts;
 * `end()` ends that run again, so a later run in the same test is not refused
 * before it reads the preparation. `raced.ran` counts the admissions reached.
 * Its `startDeployer` only counts (`started`) and ships nothing, so an
 * admission that fails to refuse makes the test red, never a deploy that runs.
 */
function refusingAdmission() {
  const env = { MC_WORK_ROOT: work };
  let current = null;
  const { lock, raced } = lockWithRace(() => {
    current = startRun({ manifest: 'stop-at-admission', lang: 'sv', pid: process.pid }, env);
  });
  const end = () => {
    if (current) endRun(current, { outcome: 'done' }, env);
    current = null;
  };
  const started = [];
  const startDeployer = (job) => { started.push(job); return { pid: process.pid, inline: () => 0 }; };
  return { lock, raced, end, started, startDeployer };
}

/** The reading `deps()` hands in: the release can be taken back, as most of what is tested here is not about it. */
const CAN_BE_TAKEN_BACK = { made: true, can: true, reasons: [], why: '' };

function deps(extra = {}) {
  const fake = gateFake();
  return {
    // `MC_HEADLESS` is cleared: the suite itself may run in a headless session,
    // and a deploy there is refused before anything else (its own tests set it).
    env: { ...process.env, MC_WORK_ROOT: work, MC_HEADLESS: '' },
    // Legacy main refusals still exercise the no-cut path (e.g. the old
    // deploy's one retry). Release cases below explicitly enable cutting.
    releaseCutting: false,
    gate: fake.gate,
    suites: fake.suites,
    // No gate round is in flight and no merger waits: a deployer that a test
    // starts inline must not read this machine's live gate state and wait on it.
    runningRounds: () => ({}),
    readMerger: () => null,
    repos: REPOS,
    git: fakeGit({ counts: { [`${LIVE}..${SHA}`]: 6 } }),
    fetchVersion: async () => ({ commit: LIVE, build: 812, build_time: '2026-09-01T10:00:00Z' }),
    lastDeploy: () => null,
    nightly: nightlyOn(SHA),
    // The verb asks nothing and needs no terminal; if it ever asks, the test is red.
    ask: () => { throw new Error('mc deploy asked a question'); },
    spawnDeploy: async () => ({ code: 0 }),
    // The deployer, run in the test's own process once its row is written
    // (ruling 30): the same `ship` the detached `deploy-run.js` runs.
    startDeployer: (job, d) => ({ pid: process.pid, inline: () => ship(job, d) }),
    // The preparation, run in the test's own process: the same `prepare` the
    // detached `deploy-prepare-run.js` runs, its record written for real.
    startPreparer: (job, d) => ({ pid: process.pid, inline: () => prepare(job, { stdout: d.stdout, env: d.env, deps: d }) }),
    // The release reading runs memoro's script from git; here it is what the test says it is.
    takeBack: async () => CAN_BE_TAKEN_BACK,
    ...extra,
  };
}

beforeEach(() => {
  releaseLease({ repoPath: PATH, force: true });
  // A work root per test: the record is written for real, and one test's rows
  // are not another's.
  work = mkdtempSync(join(tmpdir(), 'mc-deploy-work-'));
});

describe('mc deploy — the arguments', () => {
  it('takes --dry-run and --json, and nothing positional', () => {
    assert.deepEqual(parseDeployArgs(['--dry-run']), {
      dryRun: true, json: false, follow: false, acceptRed: null,
    });
    assert.equal(parseDeployArgs(['--follow']).follow, true);
    assert.match(parseDeployArgs(['memoro']).error, /takes no arguments \(memoro\)/u);
    assert.match(parseDeployArgs(['--force']).error, /unknown flag: --force/u);
  });

  it('refuses a stray argument with usage, exit 2', async () => {
    const { out, stdout, stderr } = io();
    assert.equal(await run(['memoro'], { ...deps(), stdout, stderr }), 2);
    assert.match(out.stderr, /mc deploy \[--dry-run\]/u);
  });
});

describe('mc deploy — what it says before it ships', () => {
  it('names the sha, the last deployed sha and the gap', async () => {
    const plan = await deployPlan({
      path: PATH,
      env: {},
      git: fakeGit({ counts: { [`${LIVE}..${SHA}`]: 6 } }),
      fetchVersion: async () => ({ commit: LIVE, build: 812, build_time: '2026-09-01T10:00:00Z' }),
      lastDeploy: () => null,
      nightly: nightlyOn(SHA),
    });
    assert.equal(plan.sha, SHA);
    assert.equal(plan.last.sha, LIVE);
    assert.equal(plan.last.source, 'api/version');
    assert.equal(plan.gap, 6);
    const text = planLines(plan).join('\n');
    assert.match(text, new RegExp(`would deploy memoro ${SHA}`, 'u'));
    assert.match(text, /live now 9f8e7d6 \(build 812\) — api\/version/u);
    assert.match(text, /6 commits would ship/u);
  });

  it('prefers the row mc wrote over what production says it is', async () => {
    const plan = await deployPlan({
      path: PATH,
      env: {},
      git: fakeGit({ counts: { [`${LIVE}..${SHA}`]: 2 } }),
      fetchVersion: async () => { throw new Error('must not be asked'); },
      lastDeploy: () => ({ sha: LIVE, build: '77', ended: '2026-09-02T08:00:00Z', outcome: 'deployed' }),
      nightly: noNightly,
    });
    assert.equal(plan.last.source, 'deploys.tsv');
    assert.equal(plan.gap, 2);
  });

  it('reads no deps: the dry run ends without a deps line', async () => {
    const { out, stdout, stderr } = io();
    const code = await run(['--dry-run'], { ...deps(), stdout, stderr });
    assert.equal(code, 0);
    assert.doesNotMatch(out.stdout, /deps/u);
    assert.match(out.stdout, /\nmc: --dry-run — nothing was deployed\n$/u);
  });


  it('says plainly when the nightly measured another tree, and still ships', async () => {
    const older = 'abc1234000000000000000000000000000000000';
    const { out, stdout, stderr } = io();
    const code = await run([], {
      ...deps({
        git: fakeGit({ counts: { [`${LIVE}..${SHA}`]: 6, [`${older}..${SHA}`]: 6 } }),
        nightly: nightlyOn(older),
      }),
      stdout,
      stderr,
    });
    assert.equal(code, 0);
    assert.match(out.stdout, /the nightly measured abc1234, 6 commits ago; this tree was not measured whole/u);
  });

  it('says the nightly measured this tree when it did', async () => {
    const { out, stdout, stderr } = io();
    await run(['--dry-run'], { ...deps(), stdout, stderr });
    assert.match(out.stdout, /the nightly measured this tree 1a2b3c4 — 0 red/u);
  });

  it('--dry-run is the reading: it takes no lease, starts no deployer, writes no row and runs nothing', async () => {
    const { out, stdout, stderr } = io();
    let ran = 0;
    let started = 0;
    const code = await run(['--dry-run'], {
      ...deps({
        spawnDeploy: async () => { ran += 1; return { code: 0 }; },
        startDeployer: () => { started += 1; return { pid: 1 }; },
      }),
      stdout,
      stderr,
    });
    assert.equal(code, 0);
    assert.equal(started, 0, 'no deployer started');
    assert.deepEqual(readDeploys({ MC_WORK_ROOT: work }), [], 'no row, not even a refused one');
    assert.equal(ran, 0);
    assert.equal(readLease(PATH).held, false);
    assert.match(out.stdout, /--dry-run — nothing was deployed/u);
  });

  it('--dry-run says what language data waits, from the cache, before its closing line', async () => {
    const now = Date.now();
    const hoursAgo = (h) => new Date(now - h * 3600_000).toISOString();
    const said = async (language) => {
      const { out, stdout, stderr } = io();
      assert.equal(await run(['--dry-run'], { ...deps({ languageState: () => language }), stdout, stderr }), 0);
      return out.stdout;
    };
    const waiting = await said({
      languages: [
        { lang: 'fr', read_at: hoursAgo(5), waiting_rows: 0 },
        { lang: 'sv', read_at: hoursAgo(2), waiting_rows: 724 },
      ],
      last_run: null,
      open_gap: null,
    });
    // The gate's two readings (full run, suites) come between the plan and the closing line.
    assert.match(waiting, /\nmc: language — sv 724 rows waiting \(read 2h ago\) · mc language promote\n(?:mc: [^\n]*\n)*?mc: full run — [^\n]*\n(?:mc: [^\n]*\n)*?mc: --dry-run — nothing was deployed\n$/u);
    assert.match(await said({ languages: [{ lang: 'sv', read_at: hoursAgo(3), waiting_rows: 0 }], last_run: null, open_gap: null }),
      /\nmc: language — nothing waiting \(read 3h ago\)\n/u);
    assert.match(await said({ languages: [], last_run: null, open_gap: null }),
      /\nmc: language — no reading; mc language status <lang>\n/u);
    const gap = await said({
      languages: [],
      last_run: null,
      open_gap: { manifest: 'sv-forms-cutover', act: 'purge-wiktionary-forms', says: 'sv has no forms' },
    });
    assert.match(gap, /\nmc: language — sv-forms-cutover stopped after purge-wiktionary-forms: sv has no forms · mc language resume\n/u);
  });

  it('--dry-run reads the language cache itself when nothing is handed in', async () => {
    const dir = join(work, 'runner', 'log', 'language');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'status-sv.json'), JSON.stringify({
      lang: 'sv', at: new Date().toISOString(), reads: { grammar: { ok: true, status: 'ready', waiting: 12 } },
    }));
    const { out, stdout, stderr } = io();
    await run(['--dry-run', '--json'], { ...deps(), stdout, stderr });
    const json = JSON.parse(out.stdout);
    assert.equal(json.language.languages[0].lang, 'sv');
    assert.equal(json.language.languages[0].waiting_rows, 12);
    assert.equal(json.language.open_gap, null);
  });

  it('--json is the same reading as one object', async () => {
    const { out, stdout, stderr } = io();
    await run(['--dry-run', '--json'], { ...deps(), stdout, stderr });
    const json = JSON.parse(out.stdout);
    assert.equal(json.sha, SHA);
    assert.equal(json.gap, 6);
    assert.equal(json.dry_run, true);
    assert.equal(json.nightly.this_tree, true);
  });
});

describe('where main is — the lookup over git worktree list --porcelain', () => {
  it('finds the stanza whose branch is refs/heads/main', () => {
    assert.equal(mainWorktree(worktreeList()), MAIN_WT);
  });

  it('is null when no worktree has main out', () => {
    assert.equal(mainWorktree(worktreeList(null)), null);
  });

  it('skips detached and bare stanzas, and keeps a path with a space', () => {
    const text = porcelain([
      ['worktree /tmp/repo.git', 'bare'],
      ['worktree /tmp/some other/place', `HEAD ${SHA}`, 'branch refs/heads/main'],
      ['worktree /tmp/detached', `HEAD ${SHA}`, 'detached'],
    ]);
    assert.equal(mainWorktree(text), '/tmp/some other/place');
  });

  it('is not fooled by a branch whose name merely starts with main', () => {
    const text = porcelain([['worktree /tmp/a', `HEAD ${SHA}`, 'branch refs/heads/main-red-fix']]);
    assert.equal(mainWorktree(text), null);
  });

  it('is null on nothing at all, rather than a crash', () => {
    assert.equal(mainWorktree(''), null);
    assert.equal(mainWorktree(null), null);
  });
});

describe('mc deploy — the worktree the script runs in', () => {
  const MINE = deployWorktreePath(process.env);

  it('uses the worktree that has main, wherever that is', () => {
    const git = fakeGit();
    assert.deepEqual(deploySource({ path: PATH, git, env: process.env, create: true }), {
      worktree: MAIN_WT, created: false, absent: false, failed: false,
    });
    assert.equal(git.calls.some((call) => call.args[1] === 'add'), false, 'nothing is made when main is already out');
  });

  it('makes mc\'s own worktree under MC_HOME when main is checked out nowhere', () => {
    const git = fakeGit({ worktrees: worktreeList(null) });
    const source = deploySource({ path: PATH, git, env: process.env, create: true });
    assert.deepEqual(source, { worktree: MINE, created: true, absent: false, failed: false });
    assert.match(MINE, /\/deploy\/memoro$/u);
    assert.equal(MINE.startsWith(process.env.MC_HOME), true, 'under mc home, never under ~/mc');
    const add = git.calls.find((call) => call.args[1] === 'add');
    assert.equal(add.cwd, PATH, 'the checkout that owns the worktrees makes it');
    assert.deepEqual(add.args, ['worktree', 'add', MINE, 'main']);
  });

  it('makes the branch from origin/main when main does not exist locally', () => {
    const git = fakeGit({ worktrees: worktreeList(null), localMain: false });
    deploySource({ path: PATH, git, env: process.env, create: true });
    const add = git.calls.find((call) => call.args[1] === 'add');
    assert.deepEqual(add.args, ['worktree', 'add', '-b', 'main', MINE, 'origin/main']);
  });

  it('makes nothing without create — that is what --dry-run reports', () => {
    const git = fakeGit({ worktrees: worktreeList(null) });
    assert.deepEqual(deploySource({ path: PATH, git, env: process.env }), {
      worktree: MINE, created: false, absent: true, failed: false,
    });
    assert.equal(git.calls.some((call) => call.args[1] === 'add'), false);
  });

  it('says so rather than throwing when git worktree add fails', () => {
    const git = fakeGit({ worktrees: worktreeList(null), add: null });
    assert.deepEqual(deploySource({ path: PATH, git, env: process.env, create: true }), {
      worktree: MINE, created: false, absent: true, failed: true,
    });
  });

  it('reads dirty, ahead and behind in the worktree itself', () => {
    const git = fakeGit({ state: { [MAIN_WT]: { dirty: [' M src/a.js', '?? b.txt'], ahead: 2, behind: 7 } } });
    assert.deepEqual(worktreeState({ worktree: MAIN_WT, git }), {
      dirty: [' M src/a.js', '?? b.txt'], unreadable: false, ahead: 2, behind: 7,
    });
    assert.equal(git.calls.every((call) => call.cwd === MAIN_WT), true);
  });
});

describe('mc deploy — every case of where main is', () => {
  const MINE = deployWorktreePath(process.env);

  const ranIn = async (extra, argv = []) => {
    const seen = [];
    const { out, stdout, stderr } = io();
    const code = await run(argv, {
      ...deps({ ...extra, spawnDeploy: async (options) => { seen.push(options); return { code: 0 }; } }),
      stdout,
      stderr,
    });
    return { code, seen, out };
  };

  it('main in another worktree: the reading names it and the script runs there', async () => {
    const { code, seen, out } = await ranIn({});
    assert.equal(code, 0);
    assert.equal(seen[0].cwd, MAIN_WT);
    assert.match(out.stdout, new RegExp(`mc: from ${MAIN_WT} — main at origin/main`, 'u'));
  });

  it('main behind origin/main: fast-forwarded by the deployer, then the script runs there', async () => {
    const git = fakeGit({
      counts: { [`${LIVE}..${SHA}`]: 6 },
      state: { [MAIN_WT]: { dirty: [], ahead: 0, behind: 3 } },
    });
    const { code, seen, out } = await ranIn({ git });
    assert.equal(code, 0);
    assert.equal(seen[0].cwd, MAIN_WT);
    assert.match(out.stdout, /main, 3 behind origin\/main, fast-forwarded before the script runs/u);
    const ff = git.calls.find((call) => call.args[0] === 'merge');
    assert.deepEqual(ff, { cwd: MAIN_WT, args: ['merge', '--ff-only', SHA] }, 'main goes to the commit that was measured, by sha');
    assert.match(out.stdout, /fast-forwarded main in .* to 1a2b3c4/u);
  });

  /**
   * A repository whose `origin/main` moves: the runner lands #11913 between the
   * reading and the admission, as it did on 2026-09-19. HEAD is tracked per worktree
   * and `merge --ff-only origin/main` moves it to whatever `origin/main` names
   * *now* — which is what ships, and so what the row has to say.
   */
  const LATER = '8e431c6aa0b1c2d3e4f5061728394a5b6c7d8e9f';
  function movingGit({ head = SHA, behind = 3 } = {}) {
    const base = fakeGit({ counts: { [`${LIVE}..${SHA}`]: 6 }, state: { [MAIN_WT]: { dirty: [], ahead: 0, behind } } });
    let origin = SHA;
    let at = head;
    const git = (cwd, args) => {
      if (args[0] === 'rev-parse') {
        base.calls.push({ cwd, args });
        const ref = args.at(-1);
        if (ref.endsWith('^{commit}')) return ref.slice(0, -9);
        return ref === 'HEAD' ? at : origin;
      }
      if (args[0] === 'merge') {
        base.calls.push({ cwd, args });
        at = args.at(-1) === 'origin/main' ? origin : args.at(-1);
        return '';
      }
      return base(cwd, args);
    };
    git.calls = base.calls;
    git.land = () => { origin = LATER; };
    return git;
  }

  it('origin/main moving between the gate\'s end and the admission: main goes to the measured commit, not to origin/main, and that is what ships', async () => {
    const git = movingGit();
    const { lock, raced } = lockWithRace(() => git.land());
    const { code, seen, out } = await ranIn({ git, lock });
    assert.equal(raced.ran, 1, 'the race happened at the admission');
    assert.equal(code, 0);
    assert.deepEqual(git.calls.find((call) => call.args[0] === 'merge').args, ['merge', '--ff-only', SHA]);
    assert.equal(seen[0].sha, SHA, 'the script is handed the commit the full run and the suites measured');
    assert.match(out.stdout, /fast-forwarded main in .* to 1a2b3c4\n/u);
    assert.doesNotMatch(out.stdout, /main moved/u);
    assert.equal(out.stderr, '', 'informational, not a warning');
    const row = lastDeploy({ MC_WORK_ROOT: work });
    assert.equal(row.sha, SHA, 'the row records the commit that went out');
  });

  it('main already moved on by somebody else: the commit that was measured is not what stands there, so nothing runs', async () => {
    const git = movingGit({ head: LATER, behind: 0 });
    const { lock, raced } = lockWithRace(() => git.land());
    const { code, seen, out } = await ranIn({ git, lock });
    assert.equal(raced.ran, 1, 'the race happened at the admission');
    assert.equal(code, 1);
    assert.equal(seen.length, 0, 'a commit no full run and no suite has seen is not deployed');
    assert.equal(git.calls.some((call) => call.args[0] === 'merge'), false);
    assert.match(out.stderr, /main in .* stands on 8e431c6, not 1a2b3c4 — .*nothing was deployed/u);
    const row = lastAttempt({ MC_WORK_ROOT: work });
    assert.equal(row.outcome, 'failed');
    assert.equal(row.stopped_at, 'moved');
    assert.equal(row.sha, LATER, 'the row says what stood there');
  });

  it('origin/main standing still: no line about it moving', async () => {
    const git = movingGit();
    const { out } = await ranIn({ git });
    assert.match(out.stdout, /fast-forwarded main in .* to 1a2b3c4/u);
    assert.doesNotMatch(out.stdout, /main moved/u);
    assert.equal(lastDeploy({ MC_WORK_ROOT: work }).sha, SHA);
  });

  it('main dirty: a refused row naming the path and the files, and nothing runs', async () => {
    const git = fakeGit({
      counts: { [`${LIVE}..${SHA}`]: 6 },
      state: { [MAIN_WT]: { dirty: [' M src/app.js', '?? scratch.txt'], ahead: 0, behind: 0 } },
    });
    const { code, seen, out } = await ranIn({ git });
    assert.equal(code, 1);
    assert.equal(seen.length, 0, 'nothing is deployed out of a dirty tree');
    assert.equal(git.calls.some((call) => call.args[0] === 'merge'), false, 'and nobody\'s work is moved');
    const row = lastAttempt({ MC_WORK_ROOT: work });
    assert.equal(row.outcome, 'refused');
    assert.equal(row.note, `main is dirty in ${MAIN_WT} — 2 file(s)`);
    assert.match(out.stderr, /M src\/app\.js/u);
  });

  it('main dirty with nothing but a stopped deploy\'s stamps: it runs, and says so', async () => {
    const git = fakeGit({
      counts: { [`${LIVE}..${SHA}`]: 6 },
      state: { [MAIN_WT]: { dirty: ['M public/sw.js', ' M src/version.js'], ahead: 0, behind: 0 } },
      diff: STAMP_DIFF,
    });
    const { code, seen, out } = await ranIn({ git });
    assert.equal(code, 0);
    assert.equal(seen.length, 1, 'deploy.mjs restores the stamps itself before it builds');
    assert.match(out.stdout, /with the stamps a stopped deploy left in public\/sw\.js and src\/version\.js/u);
    assert.equal(lastAttempt({ MC_WORK_ROOT: work }).outcome, 'deployed');
  });

  it('mc\'s own main with nothing but untracked files: removed by the deployer, said, and it runs', async () => {
    const git = fakeGit({
      worktrees: worktreeList(MINE),
      counts: { [`${LIVE}..${SHA}`]: 6 },
      state: { [MINE]: { dirty: ['?? artifacts/', '?? public/sdk/'], ahead: 0, behind: 0 } },
    });
    const { code, seen, out } = await ranIn({ git });
    assert.equal(code, 0);
    assert.equal(seen.length, 1);
    assert.match(out.stdout, /mc's own main, 2 untracked paths removed before the script runs/u);
    assert.deepEqual(git.calls.find((call) => call.args[0] === 'clean'), { cwd: MINE, args: ['clean', '-fd'] });
    assert.match(out.stdout, /removed 2 untracked paths from mc's own main worktree:\nmc: {3}artifacts\/\nmc: {3}public\/sdk\//u);
  });

  /** A fast-forward that brings in a commit dropping lines from `.gitignore`:
   * clean before the merge, untracked files after it (#13137, 2026-10-09). */
  function ignoreDroppingGit(worktree) {
    const base = fakeGit({
      worktrees: worktreeList(worktree),
      counts: { [`${LIVE}..${SHA}`]: 6 },
      state: { [worktree]: { dirty: [], ahead: 0, behind: 1 } },
    });
    // Before the merge the tree stands on the commit before the pick, as a tree that is behind does.
    const BEFORE = 'f00dfeed0000000000000000000000000000beef';
    let merged = false;
    const git = (cwd, args) => {
      if (args[0] === 'merge') merged = true;
      if (!merged && args[0] === 'rev-parse' && args.at(-1) === 'HEAD') { base.calls.push({ cwd, args }); return BEFORE; }
      if (args[0] === 'merge-base' && args[2] === SHA && args[3] === BEFORE) { base.calls.push({ cwd, args }); return null; }
      if (args[0] === 'status' && merged) {
        base.calls.push({ cwd, args });
        return '?? artifacts/\n?? public/sdk/';
      }
      return base(cwd, args);
    };
    git.calls = base.calls;
    return git;
  }

  it('mc\'s own main dirtied by the fast-forward: the untracked files go and the script runs', async () => {
    const git = ignoreDroppingGit(MINE);
    const { code, seen, out } = await ranIn({ git });
    assert.equal(code, 0);
    assert.equal(seen.length, 1);
    const order = git.calls.map((call) => call.args[0]);
    assert.ok(order.indexOf('merge') < order.indexOf('clean'), 'cleaned after the fast-forward');
    assert.match(out.stdout, /removed 2 untracked paths from mc's own main worktree/u);
  });

  it('somebody\'s main dirtied by the fast-forward: a refused row naming the files, nothing removed, nothing runs', async () => {
    const git = ignoreDroppingGit(MAIN_WT);
    const { code, seen, out } = await ranIn({ git });
    assert.equal(code, 1);
    assert.equal(seen.length, 0);
    assert.equal(git.calls.some((call) => call.args[0] === 'clean'), false, 'nobody else\'s tree is cleaned');
    const row = lastAttempt({ MC_WORK_ROOT: work });
    assert.equal(row.outcome, 'failed', 'the deployer had its row already: the deploy started and stopped');
    assert.equal(row.stopped_at, 'dirty');
    assert.equal(row.note, `mc: main is dirty in ${MAIN_WT} after the fast-forward — 2 untracked file(s)`);
    assert.match(out.stderr, /the fast-forward left 2 untracked files .*\nmc: {3}artifacts\//u);
  });

  it('mc\'s own main with a modified tracked file: still refused, nothing removed', async () => {
    const git = fakeGit({
      worktrees: worktreeList(MINE),
      counts: { [`${LIVE}..${SHA}`]: 6 },
      state: { [MINE]: { dirty: [' M src/app.js', '?? scratch.txt'], ahead: 0, behind: 0 } },
    });
    const { code, seen } = await ranIn({ git });
    assert.equal(code, 1);
    assert.equal(seen.length, 0);
    assert.equal(git.calls.some((call) => call.args[0] === 'clean'), false);
  });

  it('main with commits not on origin/main: a refused row, and nothing runs', async () => {
    const git = fakeGit({
      counts: { [`${LIVE}..${SHA}`]: 6 },
      state: { [MAIN_WT]: { dirty: [], ahead: 2, behind: 0 } },
    });
    const { code, seen, out } = await ranIn({ git });
    assert.equal(code, 1);
    assert.equal(seen.length, 0);
    const row = lastAttempt({ MC_WORK_ROOT: work });
    assert.equal(row.outcome, 'refused');
    assert.equal(row.note, `main in ${MAIN_WT} has 2 commit(s) not on origin/main`);
    assert.match(out.stderr, /which is not that tree/u);
  });

  it('main checked out nowhere: mc makes its own worktree, says so, and runs there', async () => {
    const git = fakeGit({ worktrees: worktreeList(null), counts: { [`${LIVE}..${SHA}`]: 6 } });
    const { code, seen, out } = await ranIn({ git });
    assert.equal(code, 0);
    assert.equal(seen[0].cwd, MINE);
    assert.deepEqual(git.calls.find((call) => call.args[1] === 'add'), {
      cwd: PATH, args: ['worktree', 'add', MINE, 'main'],
    });
    assert.match(out.stdout, /made mc's own main worktree at .*\/deploy\/memoro/u);
  });

  it('mc\'s worktree already there: found like any other, and made a second time by nobody', async () => {
    const git = fakeGit({ worktrees: worktreeList(MINE), counts: { [`${LIVE}..${SHA}`]: 6 } });
    const { code, seen } = await ranIn({ git });
    assert.equal(code, 0);
    assert.equal(seen[0].cwd, MINE);
    assert.equal(git.calls.some((call) => call.args[1] === 'add'), false);
  });

  it('--dry-run names the worktree, makes nothing and moves nothing', async () => {
    const git = fakeGit({
      counts: { [`${LIVE}..${SHA}`]: 6 },
      state: { [MAIN_WT]: { dirty: [], ahead: 0, behind: 4 } },
    });
    const { out } = await ranIn({ git }, ['--dry-run']);
    assert.match(out.stdout, new RegExp(`mc: from ${MAIN_WT} — main, 4 behind`, 'u'));
    assert.equal(git.calls.some((call) => call.args[0] === 'merge'), false);
    assert.equal(git.calls.some((call) => call.args[1] === 'add'), false);
  });

  it('--dry-run with main nowhere reports the worktree it would make, and then makes it: the suites are served in it', async () => {
    const git = fakeGit({ worktrees: worktreeList(null), counts: { [`${LIVE}..${SHA}`]: 6 } });
    const { out } = await ranIn({ git }, ['--dry-run']);
    assert.match(out.stdout, /mc's own main worktree, made before the script runs/u);
    assert.deepEqual(git.calls.filter((call) => call.args[1] === 'add').map((call) => call.args), [['worktree', 'add', MINE, 'main']]);
  });

  it('--json carries the worktree and how far behind it is', async () => {
    const git = fakeGit({
      counts: { [`${LIVE}..${SHA}`]: 6 },
      state: { [MAIN_WT]: { dirty: [], ahead: 0, behind: 4 } },
    });
    const { out } = await ranIn({ git }, ['--dry-run', '--json']);
    const json = JSON.parse(out.stdout);
    assert.equal(json.worktree, MAIN_WT);
    assert.equal(json.behind, 4);
    assert.equal(json.path, PATH, 'the reads and the lease are still ~/memoro');
  });

  it('git worktree add that fails is a refused row, not a deploy from the wrong tree', async () => {
    const git = fakeGit({ worktrees: worktreeList(null), add: null, counts: { [`${LIVE}..${SHA}`]: 6 } });
    const { code, seen } = await ranIn({ git });
    assert.equal(code, 1);
    assert.equal(seen.length, 0);
    assert.match(lastAttempt({ MC_WORK_ROOT: work }).note, /could not make mc's own main worktree/u);
  });
});

describe('mc deploy — the deployer, beside the merges (ruling 30)', () => {
  it('publishes observed script steps while the deploy runs, retaining progress through noisy output', async () => {
    const env = { MC_WORK_ROOT: work };
    const { stdout, stderr } = io();
    const observed = [];
    let rounds = 0;
    let waited = false;
    const code = await run([], {
      ...deps({
        runningRound: () => rounds++ === 0 ? { repo: 'memoro', pr: 42, pid: 99 } : null,
        readMerger: () => null,
        sleep: async () => {
          waited = true;
          assert.equal(readDeployProgress(lastAttempt(env), env)?.stage, 'waiting');
        },
        spawnDeploy: async ({ onOutput }) => {
          const current = () => readDeployProgress(lastAttempt(env), env);
          observed.push(current()?.stage);
          for (const [step, stage] of [
            ['Container image pins', 'prepare'],
            ['Build the app bundle and shell', 'build'],
            ['wrangler deploy', 'publish'],
            ['Apply migrations after the build', 'publish'],
            ['wrangler deploy (tail-worker)', 'publish'],
            ['Verify live version', 'verify'],
          ]) {
            const bytes = Buffer.from(stepLine(step));
            // Including a split inside ▸ and its ANSI prefix.
            for (let i = 0; i < bytes.length; i += 2) onOutput(bytes.subarray(i, i + 2));
            assert.equal(current()?.step, step);
            assert.equal(current()?.stage, stage);
            onOutput('bundle details '.repeat(30_000) + '\n');
            assert.equal(current()?.step, step, 'verbose tool output must not replace the step');
            observed.push(current()?.stage);
          }
          return { code: 0 };
        },
      }), stdout, stderr,
    });
    assert.equal(code, 0);
    assert.equal(waited, true);
    assert.deepEqual(observed, ['prepare', 'prepare', 'build', 'publish', 'publish', 'publish', 'verify']);
  });

  it('binds progress to the attempt and pid, leaving unknown script stages unestimated', () => {
    const env = { MC_WORK_ROOT: work };
    const row = { started: '2026-11-06T10:00:00Z', pid: String(process.pid) };
    assert.equal(readDeployProgress(row, env), null);
    const progress = deployProgress({ key: row, root: work }, { env });
    progress.report('waiting', 'Waiting for deployment lane');
    assert.equal(readDeployProgress(row, env).stage, 'waiting');
    assert.equal(readDeployProgress({ ...row, started: 'next attempt' }, env), null);
    assert.equal(readDeployProgress({ ...row, pid: String(process.pid + 1) }, env), null);
    progress.output('▸ A new deploy step\n');
    const current = readDeployProgress(row, env);
    assert.equal(current.step, 'A new deploy step');
    assert.equal(current.stage, null);
    assert.equal(deployBar(current.stage), '[····]');
    assert.deepEqual(['prepare', 'build', 'publish', 'verify'].map((stage) => deployBar(stage)),
      ['[●···]', '[━●··]', '[━━●·]', '[━━━●]']);
    assert.equal(deployBar('verify', 'failed'), '[━━━●]');
    assert.equal(deployBar('verify', 'deployed'), '[━━━━]');
  });

  it('runs npm run deploy in the worktree that is main, with the environment, the row written first naming the deployer', async () => {
    const { stdout, stderr } = io();
    const seen = [];
    const env = {
      ...process.env, MC_WORK_ROOT: work, MC_HEADLESS: '', MEMORO_DEPLOY_CONTAINERS: 'always',
    };
    const code = await run([], {
      ...deps({ env }),
      stdout,
      stderr,
      spawnDeploy: async (options) => {
        seen.push({ ...options, row: lastAttempt({ MC_WORK_ROOT: work }) });
        return { code: 0 };
      },
    });
    assert.equal(code, 0);
    assert.equal(seen.length, 1);
    assert.equal(seen[0].cwd, MAIN_WT, 'the spawn runs where main is, not where the reads are');
    assert.equal(seen[0].env.MEMORO_DEPLOY_CONTAINERS, 'always');
    assert.equal(seen[0].row.outcome, 'running');
    assert.equal(seen[0].row.sha, SHA);
    assert.equal(seen[0].row.pid, String(process.pid), 'the row names the process the deploy runs in');
    assert.equal(readLease(PATH).held, false, 'no lease, at any point');
  });

  it('a lease a merge round holds is in nobody\'s way: the deploy runs at once', async () => {
    claimLease({ repoPath: PATH, errand: 'merge round for memoro #812', holder: { name: 'merger', kind: 'shell' } });
    const { out, stdout, stderr } = io();
    let ran = 0;
    const code = await run([], { ...deps({ spawnDeploy: async () => { ran += 1; return { code: 0 }; } }), stdout, stderr });
    assert.equal(code, 0);
    assert.equal(ran, 1);
    assert.doesNotMatch(out.stderr, /waiting|held by/u);
    assert.equal(readLease(PATH).holder, 'merger', 'the merge round\'s lease is left as it was');
  });

  it('a throw in the deployer completes the row as failed, and goes on up', async () => {
    const { stdout, stderr } = io();
    const git = fakeGit({ state: { [MAIN_WT]: { dirty: [], ahead: 0, behind: 2 } } });
    const throwing = (cwd, args) => {
      if (args[0] === 'merge') throw new Error('git blew up');
      return git(cwd, args);
    };
    await assert.rejects(run([], { ...deps({ git: throwing }), stdout, stderr }), /git blew up/u);
    assert.equal(readDeploys({ MC_WORK_ROOT: work })[0].outcome, 'failed');
  });

  it('returns the script\'s exit code', async () => {
    const { out, stdout, stderr } = io();
    const code = await run([], { ...deps({ spawnDeploy: async () => ({ code: 17 }) }), stdout, stderr });
    assert.equal(code, 17);
    assert.match(out.stderr, /npm run deploy exited 17/u);
  });

  it('a spawn that throws is a failed row', async () => {
    const { stdout, stderr } = io();
    await assert.rejects(run([], {
      ...deps({ spawnDeploy: async () => { throw new Error('spawn blew up'); } }),
      stdout,
      stderr,
    }), /spawn blew up/u);
    assert.equal(readDeploys({ MC_WORK_ROOT: work })[0].outcome, 'failed');
  });

  it('says so and deploys nothing when the checkout has no origin/main', async () => {
    const { out, stdout, stderr } = io();
    const code = await run([], { ...deps({ git: fakeGit({ sha: null }) }), stdout, stderr });
    assert.equal(code, 1);
    assert.match(out.stderr, /has no origin\/main/u);
  });

  it('a deployer that could not be started is a failed row and exit 1', async () => {
    const { out, stdout, stderr } = io();
    const code = await run([], { ...deps({ startDeployer: () => ({ pid: null, error: 'spawn EACCES' }) }), stdout, stderr });
    assert.equal(code, 1);
    assert.match(out.stderr, /the deployer could not be started \(spawn EACCES\) — nothing was deployed/u);
    const row = lastAttempt({ MC_WORK_ROOT: work });
    assert.equal(row.outcome, 'failed');
    assert.equal(row.stopped_at, 'start');
  });

  it('the real start: detached, the job as its argument, its output in deploy.log', () => {
    const calls = [];
    const job = { key: { started: 'x', sha: SHA }, sha: SHA, worktree: MAIN_WT, own: false, holder: 'm', json: false, root: work };
    const started = startDeployerDefault(job, {
      env: { PATH: '/bin' },
      spawnProcess: (bin, args, options) => { calls.push({ bin, args, options }); return { pid: 31337, unref() {} }; },
    });
    assert.deepEqual(started, { pid: 31337, log: deployLogPath(work) });
    assert.equal(calls[0].bin, process.execPath);
    assert.match(calls[0].args[0], /deploy-run\.js$/u);
    assert.deepEqual(JSON.parse(calls[0].args[1]), job);
    assert.equal(calls[0].options.detached, true);
    assert.equal(calls[0].options.cwd, MAIN_WT);
    assert.equal(calls[0].options.stdio[0], 'ignore', 'the deployer asks nothing');
  });

  it('the page can start a deploy without waiting: typing it is the decision, nothing is asked', async () => {
    let starts = 0;
    const { out, stdout, stderr } = io();
    const code = await run([], {
      ...deps({
        follow: false,
        startDeployer: () => { starts += 1; return { pid: 31337, log: deployLogPath(work) }; },
        alive: () => false,
        sleep: async () => assert.fail('the page must not wait for the deployer'),
      }),
      stdout, stderr,
    });
    assert.equal(code, 0);
    assert.equal(starts, 1);
    assert.equal(lastAttempt({ MC_WORK_ROOT: work }).outcome, 'running');
    assert.doesNotMatch(out.stdout, /\^C stops watching/u);
  });

  it('the terminal that typed it follows the deployer\'s log, and answers with the row', async () => {
    const env = { MC_WORK_ROOT: work };
    const log = deployLogPath(work);
    mkdirSync(join(work, 'runner', 'log'), { recursive: true });
    let polls = 0;
    const { out, stdout, stderr } = io();
    const code = await run([], {
      ...deps({
        startDeployer: () => {
          writeFileSync(log, '▸ Deploy source preflight\n');
          return { pid: 31337, log };
        },
        alive: (pid) => pid === 31337 && polls < 2,
        sleep: async () => {
          polls += 1;
          if (polls === 2) {
            writeFileSync(log, '▸ Deploy source preflight\n▸ wrangler deploy\nmc: deployed — build 1 · 1a2b3c4 verified live\n');
            const [row] = readDeploys(env);
            // Completed with the sha that shipped — main moved after the admission.
            recordEnd({ started: row.started, sha: row.sha }, { outcome: 'deployed', sha: LIVE }, env);
          }
        },
      }),
      stdout,
      stderr,
    });
    assert.equal(code, 0);
    assert.match(out.stdout, /mc: deploying 1a2b3c4 to production in its own process \(pid 31337\) — after the gate round in flight, if any; the merge queue waits for it/u);
    assert.match(out.stdout, /▸ Deploy source preflight\n▸ wrangler deploy\nmc: deployed/u);
    assert.equal(out.stdout.match(/Deploy source preflight/gu).length, 1, 'each line once');
  });

  it('the deployer waits for the gate round in flight, says so once, then builds', async () => {
    let reads = 0;
    const order = [];
    const { out, stdout } = io();
    const job = { key: { started: 'x', sha: SHA }, sha: SHA, worktree: MAIN_WT, own: true, root: work };
    const code = await ship(job, {
      ...deps(),
      stdout,
      runningRound: () => (reads++ < 3 ? { pid: 9, repo: 'memoro', pr: 13301 } : null),
      readMerger: () => ({ pid: 8 }),
      sleep: async () => { order.push('sleep'); },
      spawnDeploy: async () => { order.push('build'); return { code: 0 }; },
    });
    assert.equal(code, 0);
    assert.equal(out.stdout.match(/waiting for the gate round of memoro #13301 \(pid 9\)/gu).length, 1);
    assert.match(out.stdout, /the gate is free — deploying alone/u);
    assert.equal(order.at(-1), 'build');
    assert.equal(order.filter((step) => step === 'sleep').length, 3, 'polled until the round was gone');
  });

  it('a light round alone still makes the deployer wait, and the wait names the lane', async () => {
    let reads = 0;
    const order = [];
    const { out, stdout } = io();
    const job = { key: { started: 'x', sha: SHA }, sha: SHA, worktree: MAIN_WT, own: true, root: work };
    const code = await ship(job, {
      ...deps(),
      stdout,
      runningRounds: () => ({ memoro: null, 'memoro-cli': reads++ < 2 ? { pid: 9, repo: 'memoro-cli', pr: 838, lane: 'memoro-cli' } : null }),
      readMerger: () => null,
      sleep: async () => { order.push('sleep'); },
      spawnDeploy: async () => { order.push('build'); return { code: 0 }; },
    });
    assert.equal(code, 0);
    assert.equal(out.stdout.match(/waiting for the gate round of memoro-cli #838 in the memoro-cli lane \(pid 9\)/gu).length, 1);
    assert.equal(order.filter((step) => step === 'sleep').length, 2, 'polled until the round was gone');
    assert.equal(order.at(-1), 'build');
  });

  it('with a merger alive and the gate free, the deployer reads the gate twice a poll apart', async () => {
    let reads = 0;
    const order = [];
    const job = { key: { started: 'x', sha: SHA }, sha: SHA, worktree: MAIN_WT, own: true, root: work };
    await ship(job, {
      ...deps(),
      stdout: io().stdout,
      // Free, then a round the merger took in the window, then free again.
      runningRound: () => { reads += 1; return reads === 2 ? { pid: 9, repo: 'memoro', pr: 1 } : null; },
      readMerger: () => ({ pid: 8 }),
      sleep: async () => { order.push('sleep'); },
      spawnDeploy: async () => { order.push('build'); return { code: 0 }; },
    });
    assert.ok(reads >= 3, 'the round seen on the second read was waited for');
    assert.equal(order.at(-1), 'build');
  });

  it('the deployer holds the lane of memoro as a deploy while it builds, and gives it back', async () => {
    const calls = [];
    const job = { key: { started: 'x', sha: SHA }, sha: SHA, worktree: MAIN_WT, own: true, root: work };
    const code = await ship(job, {
      ...deps(),
      stdout: io().stdout,
      runningRound: () => null,
      readMerger: () => null,
      takeGateLock: (options) => { calls.push(['take', options.mode, options.lane]); return { ok: true, took: true }; },
      releaseGateLock: (options) => { calls.push(['release', options.lane]); return true; },
      spawnDeploy: async () => { calls.push(['build']); return { code: 3 }; },
    });
    assert.equal(code, 3);
    assert.deepEqual(calls, [['take', 'deploy', 'memoro'], ['build'], ['release', 'memoro']], 'held for the build, released even when it fails');
  });

  it('a round that took the lane between the wait and the take is waited for again', async () => {
    let takes = 0;
    const order = [];
    const job = { key: { started: 'x', sha: SHA }, sha: SHA, worktree: MAIN_WT, own: true, root: work };
    await ship(job, {
      ...deps(),
      stdout: io().stdout,
      runningRound: () => null,
      readMerger: () => null,
      takeGateLock: () => { takes += 1; order.push('take'); return takes === 1 ? { ok: false, running: { pid: 9 } } : { ok: true, took: true }; },
      releaseGateLock: () => { order.push('release'); return true; },
      // A poll apart, on a fake clock: the real one waited GATE_POLL_MS (5 s).
      sleep: async () => { order.push('sleep'); },
      spawnDeploy: async () => { order.push('build'); return { code: 0 }; },
    });
    assert.deepEqual(order, ['take', 'sleep', 'take', 'build', 'release'], 'a poll apart, not a busy loop');
  });

  it('^C stops the watching and not the deploy', async () => {
    const signals = new EventEmitter();
    const log = deployLogPath(work);
    mkdirSync(join(work, 'runner', 'log'), { recursive: true });
    writeFileSync(log, '');
    const { out, stdout } = io();
    const code = await followDeploy({
      log, pid: 31337, env: { MC_WORK_ROOT: work }, stdout,
      deps: { alive: () => true, signals, sleep: async () => { signals.emit('SIGINT'); } },
    });
    assert.equal(code, 130);
    assert.match(out.stdout, /stopped watching — the deploy goes on \(pid 31337\); mc deploy --follow watches again/u);
  });

  it('--follow with nothing running says so, headless too', async () => {
    const { out, stdout, stderr } = io();
    assert.equal(await run(['--follow'], { ...deps({ env: { ...process.env, MC_WORK_ROOT: work, MC_HEADLESS: '1' } }), stdout, stderr }), 0);
    assert.match(out.stdout, /^mc: no deploy is running$/mu);
  });

  it('--follow with nothing running says so', async () => {
    const { out, stdout, stderr } = io();
    assert.equal(await run(['--follow'], { ...deps(), stdout, stderr }), 0);
    assert.match(out.stdout, /^mc: no deploy is running$/mu);
  });
});

/**
 * The other deploy. What keeps two deploys apart is the record: a `running`
 * row whose process is alive, read once before the preparation and again under
 * the lock, where the deployer's own row is written.
 */
describe('mc deploy — one deploy at a time', () => {
  it('refuses a second deploy while one is running, with its sha and start time from deploys.tsv', async () => {
    const env = { MC_WORK_ROOT: work };
    recordStart({ sha: LIVE, holder: 'martin@laptop', started: '2026-10-07T19:14:22.167Z', pid: 4242 }, env);
    const { out, stdout, stderr } = io();
    let ran = 0;
    let started = 0;
    const code = await run([], {
      ...deps({
        alive: (pid) => pid === 4242,
        spawnDeploy: async () => { ran += 1; return { code: 0 }; },
        startDeployer: () => { started += 1; return { pid: 1 }; },
      }),
      stdout,
      stderr,
    });
    assert.equal(code, 1);
    assert.equal(ran, 0);
    assert.equal(started, 0, 'found before anything is prepared: no deployer');
    assert.match(out.stderr, /a deploy of 9f8e7d6 has been running since 2026-10-07 19:14 \(martin@laptop, pid 4242\) — one deploy at a time; nothing was deployed/u);
    const [running, refused] = readDeploys(env);
    assert.equal(running.outcome, 'running', 'the running deploy\'s row is left alone');
    assert.equal(refused.outcome, 'refused');
    assert.match(refused.note, /a deploy of 9f8e7d6 is running — started 2026-10-07T19:14:22.167Z by martin@laptop/u);
  });

  it('a deploy that started between the gate\'s end and the admission is refused under the lock, and no second deployer starts', async () => {
    const env = { MC_WORK_ROOT: work };
    const { out, stdout, stderr } = io();
    let ran = 0;
    let started = 0;
    const { lock, raced } = lockWithRace(() => recordStart({ sha: LIVE, holder: 'other', started: '2026-10-07T19:14:22.167Z', pid: 4242 }, env));
    const code = await run([], {
      ...deps({
        alive: (pid) => pid === 4242,
        lock,
        spawnDeploy: async () => { ran += 1; return { code: 0 }; },
        startDeployer: () => { started += 1; return { pid: 1 }; },
      }),
      stdout,
      stderr,
    });
    assert.equal(raced.ran, 1, 'the other deploy started at the admission');
    assert.equal(code, 1);
    assert.equal(ran, 0);
    assert.equal(started, 0, 'no second deployer');
    assert.doesNotMatch(out.stdout, /mc: deploying /u, 'the start line is not said before a refusal');
    assert.match(out.stderr, /a deploy of 9f8e7d6 has been running since 2026-10-07 19:14/u);
    assert.deepEqual(readDeploys(env).map((row) => row.outcome), ['running', 'refused'], 'the other deploy\'s row is left alone and a refusal is written');
  });

  it('refuses while a language run is alive, with a refusal row', async () => {
    const env = { MC_WORK_ROOT: work };
    startRun({ manifest: 'sv-forms-cutover', lang: 'sv', sha: SHA, holder: 'martin@laptop', pid: 4242, started: '2026-10-10T08:00:00.000Z' }, env);
    const { out, stdout, stderr } = io();
    let ran = 0;
    const code = await run([], {
      ...deps({
        alive: (pid) => pid === 4242,
        spawnDeploy: async () => { ran += 1; return { code: 0 }; },
      }),
      stdout,
      stderr,
    });
    assert.equal(code, 1);
    assert.equal(ran, 0);
    assert.match(out.stderr, /mc: a language run of sv-forms-cutover is running since 2026-10-10 08:00 \(pid 4242\) — nothing was deployed/u);
    const [refused] = readDeploys(env);
    assert.equal(refused.outcome, 'refused');
    assert.match(refused.note, /a language run of sv-forms-cutover is running — started 2026-10-10T08:00:00.000Z by martin@laptop/u);
  });

  it('a language run that started between the gate\'s end and the admission is refused under the lock', async () => {
    const env = { MC_WORK_ROOT: work };
    const { out, stdout, stderr } = io();
    let ran = 0;
    const { lock, raced } = lockWithRace(() => startRun({ manifest: 'sv-forms-cutover', lang: 'sv', pid: 4242 }, env));
    const code = await run([], {
      ...deps({
        alive: (pid) => pid === 4242,
        lock,
        spawnDeploy: async () => { ran += 1; return { code: 0 }; },
      }),
      stdout,
      stderr,
    });
    assert.equal(raced.ran, 1, 'the language run started at the admission');
    assert.equal(code, 1);
    assert.equal(ran, 0);
    assert.match(out.stderr, /a language run of sv-forms-cutover is running since/u);
  });

  it('a running row whose process is gone is closed as failed, not a deploy in progress', async () => {
    const env = { MC_WORK_ROOT: work };
    recordStart({ sha: LIVE, holder: 'martin@laptop', started: '2026-10-07T19:14:22.167Z', pid: 4242 }, env);
    const { stdout, stderr } = io();
    const code = await run([], { ...deps({ alive: () => false }), stdout, stderr });
    assert.equal(code, 0);
    const [old, now] = readDeploys(env);
    assert.equal(old.outcome, 'failed');
    assert.equal(now.outcome, 'deployed');
    assert.equal(now.pid, String(process.pid), 'the row carries the pid it runs in');
  });
});

describe('mc deploy — the record', () => {
  it('writes the row before the script starts, and completes it when it ends', async () => {
    const { out, stdout, stderr } = io();
    let midway = null;
    const script = fakeScript({ steps: FULL_RUN, build: '23533', commit: SHA });
    const code = await run([], {
      ...deps({
        holder: { name: 'martin@laptop', kind: 'shell' },
        spawnDeploy: async (options) => {
          // What a second terminal would see while the deploy is running.
          midway = lastAttempt({ MC_WORK_ROOT: work });
          return script(options);
        },
      }),
      stdout,
      stderr,
    });
    assert.equal(code, 0);

    assert.equal(midway.outcome, 'running');
    assert.equal(midway.sha, SHA);
    assert.equal(midway.holder, 'martin@laptop');
    assert.equal(midway.ended, '');

    const rows = readDeploys({ MC_WORK_ROOT: work });
    assert.equal(rows.length, 1, 'the same row, completed — not a second one');
    assert.equal(rows[0].started, midway.started);
    assert.equal(rows[0].outcome, 'deployed');
    assert.equal(rows[0].build, '23533');
    assert.equal(rows[0].live_commit, SHA);
    assert.equal(rows[0].live_build, '23533');
    assert.equal(rows[0].stopped_at, '');
    assert.equal(rows[0].note, '');
    assert.match(rows[0].ended, /^\d{4}-\d\d-\d\dT/u);
    assert.match(out.stdout, /deployed — build 23533 · 1a2b3c4 verified live/u);
  });

  it('a script that dies at wrangler deploy leaves a row that says where', async () => {
    const { out, stdout, stderr } = io();
    const code = await run([], {
      ...deps({
        spawnDeploy: fakeScript({
          steps: ['Deploy source preflight', 'Dependency preflight', 'wrangler deploy'],
          code: 1,
          failure: 'npx wrangler deploy exited 1',
        }),
      }),
      stdout,
      stderr,
    });
    assert.equal(code, 1);
    const row = lastAttempt({ MC_WORK_ROOT: work });
    assert.equal(row.outcome, 'failed');
    assert.equal(row.stopped_at, 'wrangler deploy');
    assert.equal(row.live_commit, '');
    assert.equal(row.build, '');
    assert.match(row.note, /exit 1 — npx wrangler deploy exited 1/u);
    assert.equal(lastDeploy({ MC_WORK_ROOT: work }), null, 'a failure is not what is live');
    assert.match(out.stderr, /exited 1 at wrangler deploy/u);
  });

  it('names what production runs when the script said, instead of "may be part-way"', async () => {
    const { out, stdout, stderr } = io();
    const code = await run([], {
      ...deps({
        spawnDeploy: fakeScript({
          steps: ['Deploy source preflight', 'wrangler deploy'],
          code: 1,
          failure: 'wrangler deploy failed after 3 attempts: DNS could not resolve api.cloudflare.com',
          production: 'unchanged — no new Worker version was uploaded',
          retries: 2,
        }),
      }),
      stdout,
      stderr,
    });
    assert.equal(code, 1);
    const row = lastAttempt({ MC_WORK_ROOT: work });
    assert.match(row.note, /DNS could not resolve api\.cloudflare\.com — production unchanged — no new Worker version was uploaded$/u);
    assert.match(out.stderr, /exited 1 at wrangler deploy — production unchanged — no new Worker version was uploaded/u);
    assert.doesNotMatch(out.stderr, /may be part-way/u);
  });

  it('records a green deploy that needed retries', async () => {
    const { out, stdout, stderr } = io();
    await run([], { ...deps({ spawnDeploy: fakeScript({ steps: FULL_RUN, retries: 1 }) }), stdout, stderr });
    const row = lastDeploy({ MC_WORK_ROOT: work });
    assert.equal(row.outcome, 'deployed');
    assert.equal(row.note, 'went through after 1 retry on network faults');
    assert.match(out.stdout, /verified live \(after 1 retry on network faults\)/u);
  });

  describe('a branch the script made', () => {
    const BRANCH = 'deploy-pins/1a2b3c4d5e6f-20261109-120000Z';
    const NAMED = `Deploy branch: ${BRANCH}`;
    const OPEN = { ok: true, stdout: 'https://github.com/example/memoro/pull/15170\n', text: '' };
    const GOOD_RUN = { steps: FULL_RUN };
    const FAILED_RUN = { steps: ['Deploy source preflight', 'wrangler deploy'], code: 1, failure: 'npx wrangler deploy exited 1' };

    /** gh and mc merge at their boundary; every call kept. */
    function pr({ gh = () => OPEN, merge = async () => 0 } = {}) {
      const calls = { gh: [], merge: [] };
      return {
        calls,
        gh: (args) => { calls.gh.push(args); return gh(args); },
        merge: async (args) => { calls.merge.push(args); return merge(args); },
      };
    }
    const ghFails = () => ({ ok: false, stdout: '', text: 'GraphQL: Could not resolve to a Repository' });

    for (const [name, script, expected, outcome] of [
      ['deployed', GOOD_RUN, 0, 'deployed'],
      ['failed', FAILED_RUN, 1, 'failed'],
    ]) {
      it(`a branch named by a ${name} deploy gets a pull request to main, queued, and the PR is in the output and the row`, async () => {
        const { out, stdout, stderr } = io();
        const fake = pr();
        const code = await run([], { ...deps({ spawnDeploy: fakeScript({ ...script, last: NAMED }) }), gh: fake.gh, merge: fake.merge, stdout, stderr });
        assert.equal(code, expected);
        const create = fake.calls.gh.find((args) => args[1] === 'create');
        assert.deepEqual(create.slice(0, 6), ['pr', 'create', '--base', 'main', '--head', BRANCH]);
        assert.deepEqual(fake.calls.merge, [['memoro', '15170']], 'queued for the merger');
        assert.match(out.stdout, new RegExp(`${BRANCH} → memoro#15170 https://github\\.com/example/memoro/pull/15170 — queued for the merger`, 'u'));
        const row = lastAttempt({ MC_WORK_ROOT: work });
        assert.equal(row.outcome, outcome);
        assert.match(row.note, /deploy-pins\/1a2b3c4d5e6f-20261109-120000Z landed through memoro#15170, queued/u);
      });

      it(`a ${name} deploy whose pull request cannot be opened keeps the script's exit code and outcome, and says so`, async () => {
        const { out, stdout, stderr } = io();
        const fake = pr({ gh: ghFails });
        const code = await run([], { ...deps({ spawnDeploy: fakeScript({ ...script, last: NAMED }) }), gh: fake.gh, merge: fake.merge, stdout, stderr });
        assert.equal(code, expected);
        assert.deepEqual(fake.calls.merge, [], 'nothing to queue');
        assert.match(out.stderr, /the pull request for deploy-pins\/\S+ — gh pr create failed: GraphQL: Could not resolve to a Repository; the deploy's outcome is unchanged/u);
        const row = lastAttempt({ MC_WORK_ROOT: work });
        assert.equal(row.outcome, outcome);
        assert.match(row.note, /has no pull request \(gh pr create failed/u);
      });

      it(`a ${name} deploy whose pull request cannot be queued keeps the script's exit code and outcome, and says so`, async () => {
        const { out, stdout, stderr } = io();
        const fake = pr({ merge: async () => 1 });
        const code = await run([], { ...deps({ spawnDeploy: fakeScript({ ...script, last: NAMED }) }), gh: fake.gh, merge: fake.merge, stdout, stderr });
        assert.equal(code, expected);
        assert.match(out.stderr, /mc merge memoro 15170 exited 1/u);
        const row = lastAttempt({ MC_WORK_ROOT: work });
        assert.equal(row.outcome, outcome);
        assert.match(row.note, /opened as memoro#15170, not queued/u);
      });

      it(`a ${name} deploy retains its opened PR when queueing throws, without changing the script outcome`, async () => {
        const { out, stdout, stderr } = io();
        const fake = pr({ merge: async () => { throw new Error('queue unavailable'); } });
        const code = await run([], { ...deps({ spawnDeploy: fakeScript({ ...script, last: NAMED }) }), gh: fake.gh, merge: fake.merge, stdout, stderr });
        assert.equal(code, expected);
        assert.deepEqual(fake.calls.merge, [['memoro', '15170']]);
        assert.match(out.stdout, /memoro#15170 https:\/\/github\.com\/example\/memoro\/pull\/15170 — opened, not queued/u);
        assert.match(out.stderr, /mc merge memoro 15170 failed: queue unavailable/u);
        const row = lastAttempt({ MC_WORK_ROOT: work });
        assert.equal(row.outcome, outcome);
        assert.match(row.note, /opened as memoro#15170, not queued \(mc merge memoro 15170 failed: queue unavailable\)/u);
        assert.doesNotMatch(row.note, /has no pull request/u);
      });
    }

    it('a gh that throws is a report, not a crash', async () => {
      const { out, stdout, stderr } = io();
      const fake = pr({ gh: () => { throw new Error('gh is not installed'); } });
      const code = await run([], { ...deps({ spawnDeploy: fakeScript({ ...GOOD_RUN, last: NAMED }) }), gh: fake.gh, merge: fake.merge, stdout, stderr });
      assert.equal(code, 0);
      assert.match(out.stderr, /gh is not installed/u);
      assert.equal(lastAttempt({ MC_WORK_ROOT: work }).outcome, 'deployed');
    });

    for (const [what, last] of [
      ['no branch line', ''],
      ['a branch that was not pushed', `Deploy branch not pushed: ${BRANCH} — the push failed`],
      ['a change that was not recorded', 'Deploy branch not recorded: the file differs by more than the script wrote'],
    ]) {
      it(`opens nothing for ${what}`, async () => {
        const { out, stdout, stderr } = io();
        const fake = pr();
        const code = await run([], { ...deps({ spawnDeploy: fakeScript({ ...GOOD_RUN, last }) }), gh: fake.gh, merge: fake.merge, stdout, stderr });
        assert.equal(code, 0);
        assert.deepEqual(fake.calls.gh, []);
        assert.deepEqual(fake.calls.merge, []);
        assert.doesNotMatch(out.stdout, /pull|queued/u);
        assert.equal(lastAttempt({ MC_WORK_ROOT: work }).note, '');
      });
    }

    it('reads the branch from the script\'s last line, colours or not, and only the exact line', () => {
      assert.equal(readScriptOutput(`${stepLine('Verify live version')}\n${NAMED}\n`).branch, BRANCH);
      assert.equal(readScriptOutput(`${DIM}${NAMED}${RESET}\n`).branch, BRANCH);
      assert.equal(readScriptOutput(`noise Deploy branch: ${BRANCH}\n`).branch, '');
      assert.equal(readScriptOutput('').branch, '');
    });
  });

  it('says so when a green deploy verified no live version', async () => {
    const { stdout, stderr } = io();
    await run([], { ...deps({ spawnDeploy: fakeScript({ steps: FULL_RUN, verify: false }) }), stdout, stderr });
    const row = lastDeploy({ MC_WORK_ROOT: work });
    assert.equal(row.outcome, 'deployed');
    assert.equal(row.build, '23533', 'the banner still says what shipped');
    assert.equal(row.live_commit, '', 'but nothing was verified against production');
    assert.match(row.note, /verified no live version/u);
  });

  it('--dry-run deploys nothing and records nothing', async () => {
    const { stdout, stderr } = io();
    await run(['--dry-run'], { ...deps(), stdout, stderr });
    assert.deepEqual(readDeploys({ MC_WORK_ROOT: work }), []);
  });

  it('the row it wrote is what the next reading calls live', async () => {
    const { stdout, stderr } = io();
    await run([], { ...deps({ spawnDeploy: fakeScript({ steps: FULL_RUN, build: '900' }) }), stdout, stderr });

    // No `lastDeploy` in deps this time: the verb's own default is the reader
    // in deploys.js, and it is reading the file the deploy above wrote.
    const second = deps({ git: fakeGit({ counts: { [`${SHA}..${SHA}`]: 0 } }) });
    delete second.lastDeploy;
    const { out, stdout: out2, stderr: err2 } = io();
    await run(['--dry-run'], { ...second, stdout: out2, stderr: err2 });
    assert.match(out.stdout, /live now 1a2b3c4 \(build 900\) — deploys\.tsv/u);
    assert.match(out.stdout, /nothing new would ship/u);
  });
});

describe('the spawn itself', () => {
  // The one place a real `npm run deploy` is started, against a package.json
  // that only prints. Everything the row keeps comes through this pipe, and a
  // tee that captured without echoing would leave the person watching a blank
  // terminal for twenty minutes — which no faked spawn could ever show.
  it('echoes the script to the terminal and captures it at the same time', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mc-deploy-spawn-'));
    // The script is the shell's printf, not a second node: npm's own start
    // is the cost this test cannot leave out.
    writeFileSync(join(dir, 'package.json'), JSON.stringify({
      name: 'not-really-memoro',
      private: true,
      scripts: { deploy: "printf '\\n\\033[36m▸ wrangler deploy\\033[0m\\n'; exit 3" },
    }));
    let captured = '';
    const { out, stdout, stderr } = io();
    const result = await spawnDeployDefault({
      cwd: dir, env: process.env, onOutput: (chunk) => { captured += chunk; }, stdout, stderr,
    });
    assert.equal(result.code, 3);
    assert.match(captured, /▸ wrangler deploy/u);
    assert.match(out.stdout, /▸ wrangler deploy/u);
    assert.equal(readScriptOutput(captured).stopped_at, 'wrangler deploy');
  });
});

describe('what the script said', () => {
  it('reads the step it stopped at and the version it verified, through the colours', () => {
    const said = readScriptOutput([
      stepLine('wrangler deploy'),
      stepLine('Verify live version'),
      `${DIM}  Live /api/version verified: build 23533 · ${SHA}${RESET}\n`,
      `\n${GREEN}${BOLD}✓ Deploy complete${RESET} ${DIM}build 23533 · ${SHA}${RESET}\n`,
    ].join(''));
    assert.equal(said.stopped_at, 'Verify live version');
    assert.equal(said.live_commit, SHA);
    assert.equal(said.live_build, '23533');
    assert.equal(said.build, '23533');
    assert.equal(said.verified, true);
  });

  it('keeps the failure message under ✗ Deploy failed', () => {
    const said = readScriptOutput(`${stepLine('Dependency preflight')}\n${RED}✗ Deploy failed${RESET}\n${DIM}npm run deps:ensure exited 1${RESET}\n`);
    assert.equal(said.stopped_at, 'Dependency preflight');
    assert.equal(said.failure, 'npm run deps:ensure exited 1');
    assert.equal(said.verified, false);
  });

  it('reads what production runs from the failure summary, not from a retry on the way', () => {
    const said = readScriptOutput([
      stepLine('wrangler deploy'),
      `${YELLOW}  ↻ wrangler deploy --containers-rollout=none failed after 0s: DNS could not resolve api.cloudflare.com.${RESET}\n`,
      `${DIM}    Production meanwhile: unchanged — no new Worker version was uploaded.${RESET}\n`,
      `\n${RED}${BOLD}✗ Deploy failed${RESET}\n`,
      `${DIM}wrangler deploy --containers-rollout=none failed after 3 attempts: DNS could not resolve api.cloudflare.com${RESET}\n\n`,
      `  ${BOLD}Failed at  ${RESET}wrangler deploy (attempt 3 of 3)\n`,
      `  ${BOLD}Cause      ${RESET}DNS could not resolve api.cloudflare.com — a network fault, not the build; a rerun usually goes through\n`,
      `  ${BOLD}Production ${RESET}unchanged — no new Worker version was uploaded\n`,
    ].join(''));
    assert.equal(said.stopped_at, 'wrangler deploy');
    assert.equal(said.failure, 'wrangler deploy --containers-rollout=none failed after 3 attempts: DNS could not resolve api.cloudflare.com');
    assert.equal(said.production, 'unchanged — no new Worker version was uploaded');
    assert.match(said.cause, /^DNS could not resolve api\.cloudflare\.com — a network fault/u);
    assert.equal(said.retries, 1);
  });

  it('counts the retries of a deploy that went through, and takes no production from them', () => {
    const said = readScriptOutput([
      stepLine('wrangler deploy'),
      `${YELLOW}  ↻ wrangler deploy failed after 0s: a request to Cloudflare failed (fetch failed).${RESET}\n`,
      `${DIM}    Production meanwhile: unchanged — no new Worker version was uploaded.${RESET}\n`,
      `\n${GREEN}${BOLD}✓ Deploy complete${RESET} ${DIM}build 23533 · ${SHA}${RESET}\n`,
    ].join(''));
    assert.equal(said.retries, 1);
    assert.equal(said.production, '');
    assert.equal(said.build, '23533');
  });

  it('is empty cells and not a crash when the script says none of it', () => {
    assert.deepEqual(readScriptOutput('some other tool wrote this\n'), {
      stopped_at: '', build: '', live_commit: '', live_build: '', verified: false, failure: '',
      production: '', cause: '', retries: 0, branch: '',
      versions: { before: {}, made: {}, why: ['not reported by the deploy script'] },
    });
    assert.equal(readScriptOutput('').stopped_at, '');
    assert.equal(readScriptOutput(null).build, '');
  });
});

describe('a deploy that was stopped', () => {
  // Build each fixture in the repository model: the parser reads zero-context
  // hunks derived from these files, not a diff tailored to STAMP_LINE. This
  // protects our stamp decision, not git's own diff formatting.
  const stampedRepo = () => buildStampedRepo();

  function buildStampedRepo() {
    const dir = mkdtempSync(join(tmpdir(), 'mc-deploy-stamps-'));
    const g = (...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
    g('init', '-q');
    mkdirSync(join(dir, 'public'));
    mkdirSync(join(dir, 'src'));
    writeFileSync(join(dir, 'public/sw.js'), "// shell cache\nconst CACHE_VERSION = 'dev-brand';\nconst SHELL = 1;\n");
    writeFileSync(join(dir, 'src/version.js'), '/**\n * stubs\n */\nexport const VERSION = "1.0.0";\nexport const COMMIT = "dev";\nexport const BUILD_NUMBER = 0;\n');
    g('add', '.');
    g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'base');
    writeFileSync(join(dir, 'public/sw.js'), "// shell cache\nconst CACHE_VERSION = 'v957cebb3d0b7';\nconst SHELL = 1;\n");
    writeFileSync(join(dir, 'src/version.js'), [
      '// Auto-generated by scripts/inject-version.mjs at deploy time. Do not edit.',
      'export const VERSION = "1.0.0";',
      'export const COMMIT = "957cebb";',
      'export const COMMIT_FULL = "957cebb3d0b7b294abfe5bb38bcb100eafa99b01";',
      'export const BUILD_TIME = "2026-10-05T20:05:01.000Z";',
      'export const BUILD_NUMBER = 24804;',
      '',
    ].join('\n'));
    return dir;
  }

  it('tells a deploy\'s leftover stamps from somebody\'s work', () => {
    const dir = stampedRepo();
    const state = worktreeState({ worktree: dir });
    assert.equal(state.dirty.length, 2);
    assert.equal(leftoverStamps({ worktree: dir, dirty: state.dirty }), true);

    writeFileSync(join(dir, 'public/sw.js'), "// shell cache\nconst CACHE_VERSION = 'v957cebb3d0b7';\nconst SHELL = 2;\n");
    assert.equal(leftoverStamps({ worktree: dir, dirty: worktreeState({ worktree: dir }).dirty }), false, 'an edit beside the stamp is work');
  });

  it('a stamp file beside any other change is not leftovers', () => {
    const dir = stampedRepo();
    writeFileSync(join(dir, 'notes.txt'), 'mine\n');
    assert.equal(leftoverStamps({ worktree: dir, dirty: worktreeState({ worktree: dir }).dirty }), false);
  });

  it('a row left running is closed when the next deploy takes the lease', async () => {
    const env = { MC_WORK_ROOT: work };
    recordStart({ sha: LIVE, holder: 'martin@laptop', started: '2026-10-05T20:04:38.428Z' }, env);
    const { out, stdout, stderr } = io();
    await run([], { ...deps({ spawnDeploy: fakeScript({ steps: FULL_RUN }) }), stdout, stderr });

    const [old, now] = readDeploys(env);
    assert.equal(old.outcome, 'failed');
    assert.equal(old.ended, '', 'when it stopped is not known');
    assert.match(old.note, /never came back — its process was gone when the next deploy began/u);
    assert.equal(now.outcome, 'deployed');
    assert.match(out.stdout, /the deploy of 9f8e7d6 started 2026-10-05 20:04 never came back/u);
  });

  it('says the deploy was stopped, and what production runs', async () => {
    const { out, stdout, stderr } = io();
    const script = fakeScript({
      steps: ['Deploy source preflight', 'wrangler deploy'],
      code: 130,
      failure: 'Deploy interrupted by SIGINT',
      production: 'unchanged — no new Worker version was uploaded',
    });
    const code = await run([], {
      ...deps({ spawnDeploy: async (options) => ({ ...(await script(options)), interrupted: 'SIGINT' }) }),
      stdout,
      stderr,
    });
    assert.equal(code, 130);
    assert.match(out.stderr, /the deploy was stopped by SIGINT at wrangler deploy — production unchanged/u);
    const row = lastAttempt({ MC_WORK_ROOT: work });
    assert.equal(row.outcome, 'failed');
    assert.match(row.note, /interrupted by SIGINT — production unchanged/u);
  });

  it('mc outlives ^C: it passes it on and waits for the script to finish', async () => {
    // A script that does what deploy.mjs does on a signal: say so, then exit
    // 130. Were mc to die with the signal, nothing would read that summary.
    const dir = mkdtempSync(join(tmpdir(), 'mc-deploy-signal-'));
    // The real npm invocation/tee is covered above. At this boundary use a
    // real direct child to prove OS signal delivery, waiting and pipe draining
    // without npm startup or an intermediate command shell orphaning the trap.
    writeFileSync(join(dir, 'script.sh'), [
      "trap 'echo \"✗ Deploy failed\"; echo \"Production unchanged\"; exit 130' TERM",
      'echo ready',
      'while :; do sleep 0.05; done',
      '',
    ].join('\n'));
    const signals = new EventEmitter();
    let captured = '';
    const { out, stdout, stderr } = io();
    const result = await spawnDeployDefault({
      cwd: dir,
      env: process.env,
      signals,
      spawnProcess: (command, args, options) => {
        assert.equal(command, 'npm');
        assert.deepEqual(args, ['run', 'deploy']);
        assert.equal(options.cwd, dir);
        assert.deepEqual(options.env, { ...process.env, MEMORO_DEPLOY_SKIP_REMOTE_PREFLIGHT: '1' });
        assert.deepEqual(options.stdio, ['inherit', 'pipe', 'pipe']);
        return spawn('sh', ['script.sh'], options);
      },
      stdout,
      stderr,
      onOutput: (chunk) => {
        captured += chunk;
        if (/ready/u.test(chunk)) signals.emit('SIGINT', 'SIGINT');
      },
    });
    assert.equal(result.interrupted, 'SIGINT');
    assert.equal(result.code, 130);
    assert.equal(readScriptOutput(captured).production, 'unchanged');
    assert.match(out.stderr, /mc: SIGINT — stopping the deploy; waiting for it/u);
    assert.equal(signals.listenerCount('SIGINT'), 0, 'the handlers go with the spawn');
  });
});

describe('mc deploy — the disk (disk-pressure.js)', () => {
  /** The shared policy on a fake disk and in-memory state: `frees` is what one tidy step gives back. */
  function fakeDisk(free, { frees = 0 } = {}) {
    const files = {};
    const disk = { free, ran: 0, files };
    disk.policy = createDiskPressure({
      path: '/w/runner/scratch', stateDir: '/w/runner',
      freeBytes: () => { if (disk.free instanceof Error) throw disk.free; return disk.free; },
      read: (path) => files[path] ?? null, writeJson: (path, value) => { files[path] = JSON.stringify(value); },
      now: () => Date.parse('2026-11-05T12:00:00Z'),
      steps: [{ name: 'tidy', run: async () => { disk.ran += 1; disk.free += frees; return { ok: true, removed: 1, kept: [], errors: [] }; } }],
    });
    return disk;
  }

  it('too little or unknown space keeps the deploy script unspawned, and the row and the terminal say why', async () => {
    for (const [free, said] of [
      [15e9, /^mc: disk: 15\.0 GB free — the deploy script not started: below 20\.0 GB after tidying; safe candidates are exhausted — nothing was deployed$/mu],
      [new Error('EIO'), /^mc: disk: unknown free — the deploy script not started: free space could not be measured — nothing was deployed$/mu],
    ]) {
      work = mkdtempSync(join(tmpdir(), 'mc-deploy-work-'));
      const disk = fakeDisk(free);
      let spawned = 0;
      const { out, stdout, stderr } = io();
      const code = await run([], { ...deps({ disk: disk.policy, spawnDeploy: async () => { spawned += 1; return { code: 0 }; } }), stdout, stderr });
      assert.equal(code, 1);
      assert.equal(spawned, 0, 'no script');
      assert.match(out.stderr, said);
      const [row] = readDeploys({ MC_WORK_ROOT: work });
      assert.deepEqual([row.outcome, row.stopped_at], ['failed', 'disk']);
    }
  });

  it('a pressure pass that restores 20 GB lets the script go, and the monitor reads every minute while it runs without stopping it', async () => {
    const disk = fakeDisk(19e9, { frees: 12e9 });
    const timers = [];
    let finish;
    let started;
    let heldAtSpawn = false;
    const running = new Promise((resolve) => { started = resolve; });
    const { stdout, stderr } = io();
    const shipped = run([], {
      ...deps({
        disk: disk.policy,
        every: (ms, fn) => { const timer = { ms, fn, stopped: false }; timers.push(timer); return () => { timer.stopped = true; }; },
        spawnDeploy: () => new Promise((resolve) => {
          heldAtSpawn = disk.policy.readState()?.admission_lease?.trigger === 'deploy';
          finish = resolve; started();
        }),
      }),
      stdout, stderr,
    });
    await running;
    assert.equal(disk.ran, 1, 'the pass before the spawn');
    assert.equal(heldAtSpawn, true, 'spawn is inside admission exclusion');
    assert.equal(disk.policy.readState().admission_lease, null, 'running deploy does not hold admission');
    assert.deepEqual(timers.map((timer) => timer.ms), [60_000]);
    disk.free = 17e9;
    await timers[0].fn();
    assert.equal(disk.ran, 2, 'below 20 GB during the deploy: a pass at once');
    const events = JSON.parse(disk.files['/w/runner/disk-pressure-events.json']);
    assert.deepEqual(events.map((event) => [event.trigger, event.before_bytes, event.after_bytes]), [['deploy', 19e9, 31e9], ['deploy-monitor', 17e9, 29e9]]);
    assert.equal(timers[0].stopped, false, 'the deploy is not stopped for it');
    finish({ code: 0 });
    assert.equal(await shipped, 0);
    assert.equal(timers[0].stopped, true, 'the monitor ends with the script');
  });

  // Below 20 GB the deploy waits for the cleanup going. `turn(disk, waits, going)` is what has happened on the machine at the n:th wait.
  const REFUSED = 'mc: disk: 18.2 GB free — the deploy script not started: below 20.0 GB after';
  for (const [name, kind, turn, started, said] of [
    ['on at a reading of 20 GB while the daily one still goes', 'daily', (disk, n, going) => { if (n === 2) disk.free = 20e9; return going; }, 0, null],
    ['one for space after a daily one that did not help, refused when that one ends', 'daily', (disk, n, going) => (n === 2 ? null : going?.kind === 'for space' && n === 4 ? null : going), 1,
      `${REFUSED} tidying; safe candidates are exhausted — nothing was deployed`],
    ['refused after 45 min of waiting', 'for space', (disk, n, going) => going, 0, `${REFUSED} waiting 45 min for the cleanup (pid 1234) — nothing was deployed`],
  ]) {
    it(`below 20 GB: ${name}`, async () => {
      const WAITING = 'mc: 18.2 GB free, below 20.0 GB — waiting for the cleanup (pid 1234) to make room';
      work = mkdtempSync(join(tmpdir(), 'mc-deploy-work-'));
      const files = {};
      const disk = { free: 18.2e9 };
      let going = { kind, pid: 1234 };
      let starts = 0;
      let sleeps = 0;
      let now = Date.parse('2026-11-05T12:00:00Z');
      let spawned = 0;
      const { out, stdout, stderr } = io();
      const policy = createDiskPressure({
        path: '/w/runner/scratch', stateDir: '/w/runner', freeBytes: () => disk.free,
        read: (path) => files[path] ?? null, writeJson: (path, value) => { files[path] = JSON.stringify(value); },
        now: () => now, say: (line) => stdout.write(`mc: ${line}\n`),
        cleanup: { current: () => going, start: () => { starts += 1; going = { kind: 'for space', pid: 1235 }; return { started: true, holder: going }; } },
      });
      const code = await run([], {
        ...deps({ disk: policy, every: () => () => {}, spawnDeploy: async () => { spawned += 1; return { code: 0 }; } }),
        sleep: async (ms) => { now += ms; sleeps += 1; going = turn(disk, sleeps, going); }, clock: () => now, stdout, stderr,
      });
      assert.deepEqual([code, spawned, starts], [said ? 1 : 0, said ? 0 : 1, started], name);
      assert.ok(out.stdout.split('\n').includes(WAITING), `${name}: ${out.stdout}`);
      if (said) assert.ok(out.stderr.split('\n').includes(said), `${name}: ${out.stderr}`);
      else assert.ok(sleeps === 2 && going?.pid === 1234, `${name}: on at the first reading at 20 GB, the cleanup still going`);
      if (said?.includes('45 min')) assert.equal((now - Date.parse('2026-11-05T12:00:00Z')) / 60000, 45, 'refused after 45 min, not later');
    });
  }

  it('admission held by another mc process is waited for, bounded, and only a lease still held then refuses', async () => {
    const busy = { admitted: false, busy: true, available: 312e9, reason: 'pid 336571 is admitting work', line: 'disk: 312.1 GB free — the deploy script not started: pid 336571 is admitting work' };
    for (const [busyFor, expected] of [[3, 0], [Infinity, 1]]) {
      work = mkdtempSync(join(tmpdir(), 'mc-deploy-work-'));
      let asked = 0;
      let now = 0;
      let spawned = 0;
      const disk = {
        admit: async () => { asked += 1; return asked <= busyFor ? busy : { admitted: true, available: 312e9, reason: null, release: () => {} }; },
        poll: async () => null,
      };
      const { out, stdout, stderr } = io();
      const code = await run([], {
        ...deps({ disk, every: () => () => {}, spawnDeploy: async () => { spawned += 1; return { code: 0 }; } }),
        sleep: async (ms) => { now += ms; }, clock: () => now, stdout, stderr,
      });
      assert.equal(code, expected);
      assert.equal(spawned, expected === 0 ? 1 : 0);
      assert.equal(out.stdout.match(/mc: waiting for the disk admission — pid 336571 is admitting work/gu)?.length, 1, 'said once');
      if (expected === 1) {
        assert.ok(now >= DISK_BUSY_WAIT_MS, 'refused only after the bound');
        assert.match(out.stderr, /pid 336571 is admitting work — nothing was deployed/u);
        const [row] = readDeploys({ MC_WORK_ROOT: work });
        assert.deepEqual([row.outcome, row.stopped_at], ['failed', 'disk']);
      } else assert.equal(asked, 4);
    }
  });
});

// ---------------------------------------------------------------------------
// The gate (goal mc-tests/deploy-gate): a commit ships only when exactly that
// commit has been measured whole and the app used. Every refused case asserts
// the one thing that matters most: the deploy script was never started.
// ---------------------------------------------------------------------------

const OLDER = '0123456789abcdef0123456789abcdef01234567';

/** One run of the verb with the gate faked, and everything it could have started. */
async function attempt(argv, { extra = {}, ...fakeOptions } = {}) {
  const fake = gateFake(fakeOptions);
  const spawned = [];
  const started = [];
  const { out, stdout, stderr } = io();
  const code = await run(argv, {
    ...deps({
      gate: fake.gate,
      suites: fake.suites,
      startDeployer: (job, d) => { started.push(job); return { pid: process.pid, inline: () => ship(job, d) }; },
      spawnDeploy: async (options) => { spawned.push(options); return { code: 0 }; },
      ...extra,
    }),
    stdout,
    stderr,
  });
  return {
    code, out, spawned, started, calls: fake.calls, checkout: fake.checkout, row: lastAttempt({ MC_WORK_ROOT: work }),
  };
}

const RED_RUN = (extra = {}) => fullRunOf(SHA, {
  outcome: 'failed', red: ['tests/lib/money.test.js', 'command:lint'], tests: 904, ...extra,
});
const MEND = (extra = {}) => ({
  id: 'm1', file: 'tests/lib/money.test.js', tests: ['rounds half up'], base: SHA, state: 'queued', finder: 'daily', ...extra,
});

describe('mc deploy — the full run of exactly the commit that would ship', () => {
  it('a green run of the commit ships without a question or a terminal, with one line, and the reading names the run', async () => {
    const { code, out, started, spawned, calls, row } = await attempt([]);
    assert.equal(code, 0);
    assert.equal(started.length, 1, 'the deployer started once, nothing asked');
    assert.equal(out.stdout.match(/^mc: deploying /gmu).length, 1, 'one line says it starts');
    assert.match(out.stdout, /^mc: deploying 1a2b3c4 to production in its own process \(pid \d+\)/mu);
    assert.equal(row.outcome, 'deployed');
    assert.equal(row.sha, SHA);
    assert.equal(spawned.length, 1);
    assert.equal(calls.fullRun.length, 0, 'a green run of the commit is not run again');
    assert.match(out.stdout, /mc: full run — 1a2b3c4 measured whole: green, 900 tests, 2026-11-14 02:00, took 25 min/u);
    assert.deepEqual(
      [row.full_commit, row.full_verdict, row.suites, row.accepted_red],
      [SHA, 'green', 'smoke:ok', ''],
      'the row keeps what the gate saw',
    );
  });

  it('a green run of an older commit is no answer: one is started for this commit, and followed', async () => {
    const { code, out, calls, started } = await attempt([], { runs: [fullRunOf(OLDER)] });
    assert.equal(code, 0);
    assert.deepEqual(calls.fullRun, [{ name: 'memoro', path: PATH }], 'the older commit\'s green was not accepted');
    assert.match(out.stdout, /full run — none of 1a2b3c4; starting one/u);
    assert.match(out.stdout, /measured whole just now: green/u);
    assert.equal(started.length, 1);
  });

  it('a run that measured another commit than the one that would ship refuses, naming both', async () => {
    const { code, out, spawned, started, row } = await attempt([], { runs: [], started: fullRunOf(OLDER) });
    assert.equal(code, 1);
    assert.equal(spawned.length, 0, 'the deploy script was not started');
    assert.equal(started.length, 0, 'and no deployer started');
    assert.match(out.stderr, /measured 0123456, not 1a2b3c4: main moved while it ran/u);
    assert.equal(row.outcome, 'refused');
    assert.match(row.note, /the full run measured 0123456, not 1a2b3c4/u);
    assert.equal(row.full_commit, OLDER);
  });

  it('a red run refuses, naming the commit, the red files and commands and the mend that holds them', async () => {
    const { code, out, spawned, started, row } = await attempt([], { runs: [RED_RUN()], mends: [MEND(), MEND({ id: 'm2', file: 'command:lint', state: 'running', pr: 77 })] });
    assert.equal(code, 1);
    assert.equal(spawned.length, 0, 'the deploy script was not started');
    assert.equal(started.length, 0);
    assert.doesNotMatch(out.stdout, /mc: deploying /u, 'the start line is not said before a refusal');
    assert.match(out.stderr, /1a2b3c4 measured whole: RED, 2 red/u);
    assert.match(out.stderr, /red files and commands: tests\/lib\/money\.test\.js, command:lint/u);
    assert.match(out.stderr, /main-red mend: tests\/lib\/money\.test\.js \(queued\), command:lint \(running #77\)/u);
    assert.match(out.stderr, /--accept-red "<reason>" is the only way past a red/u);
    assert.equal(row.outcome, 'refused');
    assert.deepEqual([row.full_commit, row.full_verdict, row.suites], [SHA, 'red', ''], 'the suites were not run for a deploy already refused');
  });

  it('a red run no mend names says so instead of pretending one holds it', async () => {
    const { out, spawned } = await attempt([], { runs: [RED_RUN()] });
    assert.equal(spawned.length, 0);
    assert.match(out.stderr, /red tests: tests\/lib\/money\.test\.js, command:lint/u);
    assert.match(out.stderr, /no main-red mend holds it/u);
  });

  it('a red full run no mend holds is queued by the refusal as its command members, once per stop', async () => {
    const red = () => RED_RUN({ red: ['command:lint'] });
    const first = await attempt([], { runs: [red()] });
    assert.equal(first.code, 1);
    assert.match(first.out.stderr, /mc: repair queued — main-red mend /u);
    const queuedNow = () => readMainMends({ root: work, repo: 'memoro' }).map((entry) => [entry.file, entry.state]).sort();
    assert.deepEqual(queuedNow(), [['command:lint', 'queued']]);
    const second = await attempt([], { runs: [red()] });
    assert.equal(second.code, 1);
    assert.match(second.out.stderr, /mc: repair already queued — main-red mend /u);
    assert.doesNotMatch(second.out.stderr, /repair queued —/u, 'the second preparation says it queued none');
    assert.deepEqual(queuedNow(), [['command:lint', 'queued']], 'and queued none');
  });

  it('a red full run that names nothing a mend can take is queued as full-run:<commit>, once', async () => {
    const red = () => RED_RUN({ red: ['tests/lib/money.test.js'] });
    const first = await attempt([], { runs: [red()] });
    assert.match(first.out.stderr, /mc: repair queued — main-red mend /u);
    const [entry, ...rest] = readMainMends({ root: work, repo: 'memoro' });
    assert.equal(rest.length, 0);
    assert.deepEqual([entry.file, entry.state], [`full-run:${SHA}`, 'queued']);
    await attempt([], { runs: [red()] });
    assert.equal(readMainMends({ root: work, repo: 'memoro' }).length, 1, 'the second preparation queued none');
  });

  it('a red suite is queued by the refusal as suite:<name> with its verdict and where its whole output is, once per stop', async () => {
    const dir = '/runner/deploy-prepare/2026-11-15T19-18-00-000Z';
    const outcomes = { perf: 'red', 'perf:output': `${dir}/perf.log`, 'perf:tail': 'verdict: long task 60 ms, bound 50 ms\n' };
    const first = await attempt([], { suites: ['smoke', 'perf'], outcomes });
    assert.equal(first.code, 1);
    assert.match(first.out.stderr, /mc: repair queued — main-red mend /u);
    const [entry, ...rest] = readMainMends({ root: work, repo: 'memoro' });
    assert.equal(rest.length, 0);
    assert.deepEqual([entry.file, entry.state], ['suite:perf', 'queued']);
    assert.deepEqual(entry.suite, { name: 'perf', exit: 1, verdict: ['long task 60 ms, bound 50 ms'], output_path: `${dir}/perf.log`, sha: SHA });
    const second = await attempt([], { suites: ['smoke', 'perf'], outcomes });
    assert.match(second.out.stderr, /mc: repair already queued — main-red mend /u);
    assert.equal(readMainMends({ root: work, repo: 'memoro' }).length, 1, 'the second preparation queued none');
  });

  it('a refusal keeps every earlier preparation\'s whole output; a gate that passes removes them, except what an unfinished repair names', async () => {
    const base = join(work, 'runner', 'deploy-prepare');
    const dirs = ['2026-11-13T01-00-00-000Z', '2026-11-14T01-00-00-000Z', 'HELD'].map((name) => join(base, name));
    const lay = () => { for (const dir of dirs) { mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, 'journeys.log'), 'old output\n'); } };
    lay();
    const refused = await attempt([], { suites: ['smoke', 'perf'], outcomes: { perf: 'red' } });
    assert.equal(refused.code, 1);
    assert.deepEqual(dirs.map(existsSync), [true, true, true], 'the stop is not settled: nothing is removed');

    const held = join(dirs[2], 'journeys.log');
    requestMainRepair({ root: work, repo: 'memoro', base: SHA, files: [], suites: [{ name: 'journeys', exit: 1, verdict: [], output_path: held, sha: SHA }] });
    rmSync(preparationPath(work), { force: true }); // the red suite is mended: measured again, and it ships
    const shipped = await attempt([]);
    assert.equal(shipped.code, 0, shipped.out.stderr);
    assert.deepEqual(dirs.map(existsSync), [false, false, true], 'the earlier ones are removed; the one an unfinished repair holds stays');
  });

  it('a mend a person dropped is not named as holding the red', async () => {
    const { out } = await attempt([], { runs: [RED_RUN()], mends: [MEND({ state: 'dropped' }), MEND({ id: 'm2', file: 'command:lint', state: 'running', pr: 77 })] });
    assert.match(out.stderr, /main-red mend: command:lint \(running #77\)/u);
    assert.doesNotMatch(out.stderr, /dropped|money\.test\.js \(/u);
    const alone = await attempt([], { runs: [RED_RUN()], mends: [MEND({ state: 'dropped' })] });
    assert.match(alone.out.stderr, /no main-red mend holds it/u);
  });

  it('a stalled run refuses, naming the stalled file and its mend', async () => {
    const stalled = fullRunOf(SHA, { outcome: 'stalled', red: null, stopped_at: 'stalled', reason: 'tests/slow.test.js never ended' });
    const { code, out, spawned, started, row } = await attempt([], { runs: [stalled], mends: [MEND({ file: 'tests/slow.test.js', state: 'running' })] });
    assert.equal(code, 1);
    assert.equal(spawned.length, 0, 'the deploy script was not started');
    assert.equal(started.length, 0);
    assert.match(out.stderr, /1a2b3c4 STALLED: tests\/slow\.test\.js never ended/u);
    assert.match(out.stderr, /red files and commands: tests\/slow\.test\.js/u);
    assert.match(out.stderr, /main-red mend: tests\/slow\.test\.js \(running\)/u);
    assert.equal(row.full_verdict, 'stalled');
  });

  it('a run that stopped before it measured anything is never green', async () => {
    const stopped = fullRunOf(SHA, { outcome: 'failed', red: null, stopped_at: 'install', reason: 'npm ci failed' });
    const { code, out, spawned } = await attempt([], { runs: [stopped] });
    assert.equal(code, 1);
    assert.equal(spawned.length, 0);
    assert.match(out.stderr, /stopped at install and measured nothing: npm ci failed/u);
    assert.doesNotMatch(out.stderr, /--accept-red/u, 'a run that measured nothing is not a red to accept');
    assert.match(out.stderr, /nothing to accept — mc test memoro --full measures 1a2b3c4 again and writes the history this reads/u, 'the refusal names the way out');
  });

  it('no run of the commit: one is started and followed, and a red from it refuses', async () => {
    const { code, out, spawned, calls } = await attempt([], { runs: [], started: RED_RUN(), mends: [MEND()] });
    assert.equal(calls.fullRun.length, 1);
    assert.match(out.stdout, /starting one \(mc test memoro --full, the round the daily run takes\) and following it/u);
    assert.equal(code, 1);
    assert.equal(spawned.length, 0);
    assert.match(out.stderr, /main-red mend: tests\/lib\/money\.test\.js \(queued\)/u);
  });

  it('--dry-run starts nothing and says a full run is needed', async () => {
    const { code, out, calls, spawned, started } = await attempt(['--dry-run'], { runs: [] });
    assert.equal(code, 0);
    assert.equal(calls.fullRun.length, 0, 'no full run is started by a reading');
    assert.equal(spawned.length, 0);
    assert.equal(started.length, 0);
    assert.match(out.stdout, /full run — none of 1a2b3c4: one is needed, and starts when you deploy/u);
    assert.match(out.stdout, /nothing was deployed/u);
  });

  it('--accept-red ships with every red listed, the reason in the one line, and the row keeps the reason', async () => {
    const reason = 'money rounding is tracked in #4412; the refund path is not in this release';
    const { code, out, started, spawned, row } = await attempt(['--accept-red', reason], {
      runs: [RED_RUN()], mends: [MEND()], outcomes: { smoke: 'red', 'smoke:tail': 'noise\nverdict: expected 200\nverdict: got 500\n' },
    });
    assert.equal(code, 0);
    assert.equal(started.length, 1, 'the deployer started once, nothing asked');
    assert.match(out.stdout, /mc: deploying 1a2b3c4 to production, accepting red \(money rounding is tracked in #4412/u, 'the one line names the reason');
    assert.equal(spawned.length, 1);
    assert.match(out.stdout, /accepting 2 red:/u);
    assert.match(out.stdout, /the full run of 1a2b3c4 is red \(2\)/u);
    assert.match(out.stdout, /suite smoke failed \(exit 1\):\n.*expected 200\n.*got 500/u);
    assert.match(out.stdout, new RegExp(`reason: ${reason}`, 'u'));
    assert.deepEqual([row.full_verdict, row.suites, row.accepted_red], ['red', 'smoke:red', reason]);
    assert.equal(row.outcome, 'deployed');
  });

  it('--accept-red without a reason is refused, and nothing is measured or started', async () => {
    for (const argv of [['--accept-red'], ['--accept-red', '--dry-run'], ['--accept-red', '   ']]) {
      const { code, out, spawned, calls } = await attempt(argv, { runs: [RED_RUN()] });
      assert.equal(code, 2, argv.join(' '));
      assert.match(out.stderr, /--accept-red needs a (value|reason)/u);
      assert.equal(spawned.length, 0);
      assert.equal(calls.history, 0, 'not even the history was read');
      assert.equal(calls.suites.length, 0);
    }
  });

  it('--accept-red does not carry a run that measured nothing, or another commit\'s', async () => {
    const stopped = fullRunOf(SHA, { outcome: 'failed', red: null, stopped_at: 'install', reason: 'npm ci failed' });
    const first = await attempt(['--accept-red', 'x'], { runs: [stopped] });
    assert.equal(first.code, 1);
    assert.equal(first.spawned.length, 0);
    const second = await attempt(['--accept-red', 'x'], { runs: [], started: fullRunOf(OLDER) });
    assert.equal(second.code, 1);
    assert.equal(second.spawned.length, 0);
  });
});

describe('mc deploy — the app, used, before the deployer starts', () => {
  it('all suites passing starts the deployer, each listed, on a server of the commit that would ship', async () => {
    const { code, out, started, spawned, calls, row } = await attempt([], { suites: ['smoke', 'journeys'] });
    assert.equal(code, 0);
    assert.equal(started.length, 1);
    assert.equal(spawned.length, 1);
    assert.deepEqual(calls.servers, [{ worktree: '/tmp/does-not-exist/shared/memoro', commit: SHA }], 'one server, started on the commit that would ship');
    assert.deepEqual(calls.suites[0].names, ['smoke', 'journeys']);
    assert.match(out.stdout, /suites — 2 declared, run against a local server of 1a2b3c4:/u);
    assert.match(out.stdout, /mc:   ok {2}smoke 3s\n/u);
    assert.match(out.stdout, /mc:   ok {2}journeys 3s\n/u);
    assert.equal(row.suites, 'smoke:ok,journeys:ok');
  });

  it('one failing suite refuses, naming it, the verdict lines it states and where its whole output is', async () => {
    const output = '/runner/deploy-prepare/T/journeys.log';
    const { code, out, spawned, started, row } = await attempt([], {
      suites: ['smoke', 'journeys'],
      outcomes: {
        journeys: 'red', 'journeys:output': output,
        'journeys:tail': 'step 3 failed\n}\n}\nverdict: step 3 failed\nverdict: TypeError: x is not a function\n',
      },
    });
    assert.equal(code, 1);
    assert.equal(spawned.length, 0, 'the deploy script was not started');
    assert.equal(started.length, 0);
    assert.match(out.stderr, /suite journeys failed \(exit 1\):\nmc: {5}step 3 failed\nmc: {5}TypeError: x is not a function\nmc: {5}whole output: \/runner\/deploy-prepare\/T\/journeys\.log/u);
    assert.doesNotMatch(out.stderr, /suite smoke failed/u);
    assert.equal(row.outcome, 'refused');
    assert.equal(row.suites, 'smoke:ok,journeys:red');
    assert.equal(row.output_path, output, 'the record keeps where the whole output is');
    assert.match(row.note, /step 3 failed; TypeError: x is not a function; whole output: \/runner\/deploy-prepare\/T\/journeys\.log/u);
  });

  it('a red suite whose output ends with no verdict line is refused as stating none, with where its whole output is', async () => {
    const output = '/runner/deploy-prepare/T/journeys.log';
    const { code, out, row } = await attempt([], {
      suites: ['smoke', 'journeys'], outcomes: { journeys: 'red', 'journeys:output': output, 'journeys:tail': 'step 3 failed\n}\n}\n' },
    });
    assert.equal(code, 1);
    assert.match(out.stderr, /suite journeys failed \(exit 1\) and states no verdict; whole output: \/runner\/deploy-prepare\/T\/journeys\.log/u);
    assert.doesNotMatch(out.stderr, /step 3 failed/u, 'no closing lines are passed off as a verdict');
    assert.match(row.note, /suite journeys failed \(exit 1\) and states no verdict; whole output: /u);
  });

  it('msr-performance replayed: a long dump closing in braces and then its verdict lines is refused with the verdict, in every place that names it', async () => {
    // 2026-11-15: the row said `suite msr-performance failed (exit 1):` and nothing after the colon, because the
    // last eight lines of the output were the dump's closing braces. The verdict is read from the end of the whole
    // output; a suite that states none is said so, and is not given a guess from its braces.
    const dir = '/runner/deploy-prepare/2026-11-15T19-18-00-000Z';
    const dump = `{\n"profile": "mobile-constrained",\n"pass": false,\n"longTaskMs": [60]\n${'}\n'.repeat(30)}`;
    const { code, out, row } = await attempt([], {
      suites: ['smoke', 'perf', 'closure'],
      outcomes: {
        perf: 'red', 'perf:output': `${dir}/perf.log`,
        'perf:tail': `${dump}verdict: mobile-constrained: long task 60 ms, bound 50 ms\nverdict: 1 of 4 profiles failed\n`,
        closure: 'red', 'closure:output': `${dir}/closure.log`,
        'closure:tail': `verdict: performance-long-task-duration\n${dump}`,
      },
    });
    assert.equal(code, 1);
    assert.match(out.stderr, /suite perf failed \(exit 1\):\nmc: {5}mobile-constrained: long task 60 ms, bound 50 ms\nmc: {5}1 of 4 profiles failed\nmc: {5}whole output: \/runner\/deploy-prepare\/2026-11-15T19-18-00-000Z\/perf\.log/u);
    assert.match(out.stderr, /suite closure failed \(exit 1\) and states no verdict; whole output: \/runner\/deploy-prepare\/2026-11-15T19-18-00-000Z\/closure\.log/u);
    assert.doesNotMatch(out.stderr, /performance-long-task-duration/u, 'a line that is not the closing one is not read as a verdict');
    assert.match(row.note, /suite perf failed \(exit 1\): mobile-constrained: long task 60 ms, bound 50 ms; 1 of 4 profiles failed; whole output: /u);
    assert.match(row.note, /suite closure failed \(exit 1\) and states no verdict; whole output: /u);
    assert.equal(row.output_path, `${dir}/perf.log,${dir}/closure.log`, 'the cell names where each whole output is');
    const record = JSON.stringify(readPreparation(work));
    assert.ok(record.includes('mobile-constrained: long task 60 ms, bound 50 ms'), 'deploy-prepare.json keeps the verdict');
    assert.ok(record.includes(`${dir}/perf.log`), 'and the path');
  });

  it('a suite that cannot start refuses: the server never came up', async () => {
    const { code, out, spawned, calls, row } = await attempt([], { appError: 'the dev server did not answer within 180s' });
    assert.equal(code, 1);
    assert.equal(spawned.length, 0);
    assert.equal(calls.suites.length, 0, 'no suite ran');
    assert.match(out.stderr, /the suites could not run: the dev server did not answer within 180s/u);
    assert.equal(row.suites, 'cannot-run:the dev server did not answer within 180s');
  });

  it('a suite the server left while it ran is a suite that could not run, and refuses', async () => {
    const { code, out, spawned, row } = await attempt([], { suites: ['smoke', 'journeys'], outcomes: { journeys: 'unmeasured' } });
    assert.equal(code, 1);
    assert.equal(spawned.length, 0);
    assert.match(out.stderr, /suite journeys could not run:/u);
    assert.equal(row.suites, 'smoke:ok,journeys:cannot-run');
  });

  it('a suite exiting with the skip code is named as skipped, with its reason, and does not refuse', async () => {
    const { code, out, started, spawned, row } = await attempt([], {
      suites: ['smoke', 'journeys'], outcomes: { journeys: 'skip', 'journeys:tail': 'skipped: no TC token in this environment\n' },
    });
    assert.equal(code, 0);
    assert.equal(started.length, 1);
    assert.equal(spawned.length, 1);
    assert.match(out.stdout, /mc: {3}skipped {2}journeys 3s — skipped: no TC token in this environment/u);
    assert.equal(row.suites, 'smoke:ok,journeys:skipped');
  });

  it('a server that serves another commit than the one that would ship measures nothing, and refuses', async () => {
    const { code, out, spawned, calls } = await attempt([], { served: OLDER });
    assert.equal(code, 1);
    assert.equal(spawned.length, 0);
    assert.deepEqual(calls.servers, [{ worktree: '/tmp/does-not-exist/shared/memoro', commit: OLDER }]);
    assert.equal(calls.suites.length, 0, 'no suite ran against the wrong tree');
    assert.match(out.stderr, /the app server serves 0123456, not 1a2b3c4 that would ship/u);
  });

  it('a shared checkout at the commit with uncommitted changes measures them, not the commit, and refuses', async () => {
    const { code, out, spawned, started, calls, row } = await attempt([], { dirtyNow: [' M src/app.js', '?? scratch.txt'] });
    assert.equal(code, 1);
    assert.equal(spawned.length, 0, 'the deploy script was not started');
    assert.equal(started.length, 0);
    assert.deepEqual(calls.servers, [], 'no server was asked for on a dirty tree');
    assert.equal(calls.suites.length, 0, 'no suite ran against uncommitted changes');
    assert.match(out.stderr, /the suites could not run: \/tmp\/does-not-exist\/shared\/memoro has uncommitted changes \(M src\/app\.js, \?\? scratch\.txt\)/u);
    assert.match(row.suites, /^cannot-run:/u);
  });

  it('a server of the commit that was started on uncommitted changes measures them, and refuses', async () => {
    const { code, out, spawned, calls } = await attempt([], { servedDirty: ['src/app.js'] });
    assert.equal(code, 1);
    assert.equal(spawned.length, 0, 'the deploy script was not started');
    assert.deepEqual(calls.servers, [{ worktree: '/tmp/does-not-exist/shared/memoro', commit: SHA }]);
    assert.equal(calls.suites.length, 0, 'no suite ran against the dirty server');
    assert.match(out.stderr, /the app server was started on uncommitted changes in \/tmp\/does-not-exist\/shared\/memoro \(src\/app\.js\)/u);
  });

  it('a checkout that declares no suites to run cannot be exercised, and refuses', async () => {
    const { code, out, spawned } = await attempt([], { extra: { suites: { ...gateFake().suites, readDeclaration: () => ({ ok: false, error: '/x does not declare .mc/test.json' }) } } });
    assert.equal(code, 1);
    assert.equal(spawned.length, 0);
    assert.match(out.stderr, /the suites could not run: \/x does not declare \.mc\/test\.json/u);
  });

  it('--dry-run reads both results beside today\'s reading and asks nothing', async () => {
    const { code, out, spawned, started, calls } = await attempt(['--dry-run'], { suites: ['smoke', 'journeys'], outcomes: { journeys: 'red' } });
    assert.equal(code, 0);
    assert.equal(spawned.length, 0);
    assert.equal(started.length, 0);
    assert.match(out.stdout, /the nightly measured this tree 1a2b3c4/u);
    assert.match(out.stdout, /full run — 1a2b3c4 measured whole: green/u);
    assert.match(out.stdout, /RED {2}journeys/u);
    assert.match(out.stdout, /1 red would refuse the deploy unless --accept-red "<reason>" takes them/u);
    assert.equal(calls.servers.length, 1);
  });

  it('--dry-run --json carries the gate in the one document', async () => {
    const { code, out } = await attempt(['--dry-run', '--json'], { runs: [] });
    assert.equal(code, 0);
    const doc = JSON.parse(out.stdout);
    assert.equal(doc.dry_run, true);
    assert.equal(doc.gate.full_run.state, 'needed');
    assert.deepEqual(doc.gate.suites.results.map((suite) => [suite.name, suite.state]), [['smoke', 'ok']]);
  });
});

describe('mc deploy — a headless session cannot deploy', () => {
  /** Everything the verb could touch, as a spy that records it. */
  function untouched() {
    const touched = [];
    const spy = (name) => (...args) => { touched.push([name, ...args]); throw new Error(`${name} must not be reached`); };
    return {
      touched,
      extra: {
        env: { ...process.env, MC_WORK_ROOT: work, MC_HEADLESS: '1' },
        git: spy('git'),
        fetchVersion: spy('fetchVersion'),
        gate: { history: spy('history'), fullRun: spy('fullRun'), readMends: spy('readMends') },
        suites: {
          sharedWorktree: spy('sharedWorktree'), readDeclaration: spy('readDeclaration'), ensureAppServer: spy('ensureAppServer'), runSuites: spy('runSuites'),
        },
        spawnDeploy: spy('spawnDeploy'),
        startDeployer: spy('startDeployer'),
        takeBack: spy('takeBack'),
      },
    };
  }

  for (const argv of [[], ['--accept-red', 'x']]) {
    it(`mc deploy ${argv.join(' ')} exits non-zero before any fetch, full run or suite`.replace('mc deploy ', 'the verb '), async () => {
      const spies = untouched();
      const { out, stdout, stderr } = io();
      const code = await run(argv, { ...deps(spies.extra), stdout, stderr });
      assert.equal(code, 1);
      assert.deepEqual(spies.touched, [], 'no git, history, suite or deployer call was made');
      assert.match(out.stderr, /an unattended session does not deploy/u);
      assert.match(out.stderr, /headless, MC_HEADLESS=1/u);
      assert.match(out.stderr, /mc deploy --dry-run is the reading/u);
      assert.equal(readDeploys({ MC_WORK_ROOT: work }).length, 0, 'not even a refused row: nothing was read or recorded');
    });
  }

  it('--dry-run is still allowed headless: it is a reading', async () => {
    const { code, out, spawned, started, calls } = await attempt(['--dry-run'], { extra: { env: { ...process.env, MC_WORK_ROOT: work, MC_HEADLESS: '1' } } });
    assert.equal(code, 0);
    assert.equal(spawned.length, 0);
    assert.equal(started.length, 0);
    assert.ok(calls.history > 0, 'the reading did read the history');
    assert.match(out.stdout, /nothing was deployed/u);
  });
});

// ---------------------------------------------------------------------------
// The preparation (goal deploy-survives-lost-terminal): everything before the
// admission runs in a process of its own, recorded, and a second `mc
// deploy` of the same commit joins it. On 2026-11-14 it ran in the page's own
// process and died with the SSH connection that carried it.
// ---------------------------------------------------------------------------

/**
 * A preparer that is a separate process as far as the verb can tell: a pid,
 * a log, and work that happens only when the test says (`state.pending()`).
 * Its record and history are written for real by the same `prepare`.
 */
function detachedPreparer(fake, { prepareWith = {} } = {}) {
  const state = { starts: 0, jobs: [], pending: null, up: true };
  const extra = {
    gate: fake.gate,
    suites: fake.suites,
    startPreparer: (job, d) => {
      state.starts += 1;
      state.up = true;
      state.jobs.push(job);
      mkdirSync(dirname(job.log), { recursive: true });
      writeFileSync(job.log, 'mc: full run — measuring\n');
      state.pending = async () => {
        await prepare(job, { stdout: { write() {} }, env: d.env, deps: d, ...prepareWith });
        state.up = false;
      };
      return { pid: 31337, log: job.log };
    },
    alive: (pid) => (pid === 31337 ? state.up : processAlive(pid)),
  };
  return { state, extra };
}

describe('mc deploy — the preparation, in a process of its own', () => {
  it('a cut follow leaves the preparation running; the next mc deploy joins it, measures nothing twice and reaches the admission', async () => {
    const fake = gateFake({ runs: [] });
    const { state, extra } = detachedPreparer(fake);
    // The second and third runs stop at a refusing admission (refusingAdmission):
    // what is asserted is the join and the one measurement, not the shipping.
    const stop = refusingAdmission();
    const signals = new EventEmitter();
    const first = io();
    const cut = await run([], {
      ...deps({ ...extra, signals, sleep: async () => { signals.emit('SIGINT'); } }),
      stdout: first.stdout,
      stderr: first.stderr,
    });
    assert.equal(cut, 130);
    assert.match(first.out.stdout, /preparing 1a2b3c4 in its own process \(pid 31337\).*a lost terminal does not stop it/u);
    assert.match(first.out.stdout, /stopped watching — the preparation goes on \(pid 31337\); mc deploy joins it/u);
    assert.equal(fake.calls.fullRun.length, 0, 'the watcher measured nothing: the full run is the other process\'s');
    const record = readPreparation(work);
    assert.deepEqual([record.sha, record.pid, record.stage], [SHA, 31337, 'starting']);
    assert.equal(readDeploys({ MC_WORK_ROOT: work }).length, 0, 'no deploy row: the cut watcher shipped nothing');

    // A new terminal, the same commit: joins; the process finishes while it watches.
    const second = io();
    const joined = await run([], {
      ...deps({ ...extra, lock: stop.lock, startDeployer: stop.startDeployer, sleep: async () => { await state.pending(); } }),
      stdout: second.stdout,
      stderr: second.stderr,
    });
    stop.end();
    assert.equal(joined, 1, 'stopped at the refusing admission');
    assert.equal(stop.raced.ran, 1, 'the joined preparation passed its gate and reached the admission');
    assert.equal(state.starts, 1, 'no second preparation was started');
    assert.deepEqual(fake.calls.fullRun, [{ name: 'memoro', path: PATH }], 'the full run was called once, in the preparer');
    assert.match(second.out.stdout, /1a2b3c4 is already being prepared \(.*pid 31337.*\) — following it, not starting a second/u);
    assert.match(second.out.stderr, /a language run of stop-at-admission is running since/u);
    assert.equal(stop.started.length, 0, 'the refusing admission started no deployer');

    // And once it is done, deploying goes straight to the admission.
    const third = io();
    const again = await run([], {
      ...deps({ ...extra, lock: stop.lock, startDeployer: stop.startDeployer }),
      stdout: third.stdout,
      stderr: third.stderr,
    });
    stop.end();
    assert.equal(again, 1, 'stopped at the refusing admission');
    assert.equal(stop.raced.ran, 2, 'the third run reached the admission too');
    assert.equal(state.starts, 1);
    assert.equal(fake.calls.fullRun.length, 1, 'nothing was measured again');
    assert.match(third.out.stdout, /1a2b3c4 was prepared .* — the gate's answer is read from that, nothing is measured again/u);
    assert.equal(stop.started.length, 0);
    assert.deepEqual(readDeploys({ MC_WORK_ROOT: work }).map((row) => row.outcome), ['refused', 'refused'], 'two refused rows, nothing shipped');
  });

  it('while it measures, the log — and so mc deploy, --follow and the page — has a line at least each minute', async () => {
    // A fixture round on a simulated clock: it reports its progress in minutes 1 and
    // 2, then says nothing for three minutes. The preparation's own beat fills them.
    const T0 = Date.parse('2026-11-14T10:00:00.000Z');
    let clock = 0;
    let tick = null;
    const lines = [];
    const fake = gateFake({ runs: [] });
    const gate = {
      ...fake.gate,
      fullRun: async (repo, { say }) => {
        for (let minute = 1; minute <= 5; minute += 1) {
          clock += 60_000;
          if (minute <= 2) say(`progress — ${minute * 40} of ~250 test files done, 3 running, ${minute - 1} red so far, ${minute} min 0 s elapsed`);
          else tick();
        }
        return fullRunOf(SHA);
      },
    };
    const { state, extra } = detachedPreparer({ gate, suites: fake.suites }, {
      prepareWith: {
        now: () => new Date(T0 + clock),
        beat: (fn) => { tick = fn; return () => {}; },
        stdout: { write: (text) => { lines.push({ at: clock, text: text.replace(/\n$/u, '') }); appendFileSync(state.jobs[0].log, text); } },
      },
    });
    const watched = io();
    // Stopped at a refusing admission (refusingAdmission): the log is asserted, not the shipping.
    const stop = refusingAdmission();
    const code = await run([], {
      ...deps({ ...extra, lock: stop.lock, startDeployer: stop.startDeployer, sleep: async () => { await state.pending(); } }),
      stdout: watched.stdout,
      stderr: watched.stderr,
    });
    stop.end();
    assert.equal(code, 1, 'stopped at the refusing admission');
    assert.equal(stop.raced.ran, 1, 'the preparation passed its gate and reached the admission');
    assert.equal(stop.started.length, 0, 'no deployer');
    const said = lines.filter((line) => /progress —|still preparing —/u.test(line.text));
    assert.deepEqual(said.map((line) => line.at / 60_000), [1, 2, 3, 4, 5], 'a line in each of the five minutes');
    assert.match(said[0].text, /^mc:   progress — 40 of ~250 test files done, 3 running, 0 red so far, 1 min 0 s elapsed$/u);
    assert.match(said[2].text, /^mc: still preparing — the full run, 3 min so far$/u);
    assert.match(said[4].text, /^mc: still preparing — the full run, 5 min so far$/u);
    // What the watcher shows is that log.
    for (const line of said) assert.ok(watched.out.stdout.includes(line.text), `the watcher shows: ${line.text}`);
    // No gap between lines reaches a minute and a bit.
    for (let i = 1; i < lines.length; i += 1) assert.ok(lines[i].at - lines[i - 1].at <= 60_000, `a gap of ${(lines[i].at - lines[i - 1].at) / 1000} s before: ${lines[i].text}`);
  });

  it('a finished red preparation refuses as before, and a second mc deploy refuses from it without measuring', async () => {
    const fake = gateFake({ runs: [], started: RED_RUN() });
    const { state, extra } = detachedPreparer(fake);
    const attemptOnce = async (argv, over = {}) => {
      const { out, stdout, stderr } = io();
      const started = [];
      const code = await run(argv, {
        ...deps({ ...extra, startDeployer: (job) => { started.push(job); return { pid: 1 }; }, sleep: async () => { await state.pending(); }, ...over }),
        stdout, stderr,
      });
      return { code, out, started };
    };
    const first = await attemptOnce([]);
    assert.equal(first.code, 1);
    assert.match(first.out.stderr, /1a2b3c4 measured whole: RED, 2 red/u);
    assert.equal(first.started.length, 0);
    const second = await attemptOnce([]);
    assert.equal(second.code, 1);
    assert.match(second.out.stderr, /1a2b3c4 measured whole: RED, 2 red/u);
    assert.equal(second.started.length, 0);
    assert.equal(state.starts, 1);
    assert.equal(fake.calls.fullRun.length, 1);
    assert.equal(lastAttempt({ MC_WORK_ROOT: work }).outcome, 'refused');
  });

  it('--accept-red after a red preparation that skipped the suites prepares again, and says so', async () => {
    const fake = gateFake({ runs: [], started: RED_RUN() });
    const { state, extra } = detachedPreparer(fake);
    const started = [];
    const attemptOnce = async (argv) => {
      const { out, stdout, stderr } = io();
      const code = await run(argv, {
        ...deps({ ...extra, startDeployer: (job, d) => { started.push(job); return { pid: process.pid, inline: () => ship(job, d) }; }, sleep: async () => { await state.pending(); } }),
        stdout, stderr,
      });
      return { code, out };
    };
    await attemptOnce([]);
    assert.equal(fake.calls.suites.length, 0, 'a red deploy runs no suites');
    const accepted = await attemptOnce(['--accept-red', 'known']);
    assert.equal(accepted.code, 0);
    assert.equal(state.starts, 2);
    assert.match(accepted.out.stdout, /the preparation of 1a2b3c4 skipped the suites, which --accept-red needs — preparing again/u);
    assert.equal(fake.calls.suites.length, 1);
    assert.equal(started.length, 1);
  });

  it('--accept-red joining a running preparation that then skips the suites prepares again: no throw, the suites once, one deployer', async () => {
    const fake = gateFake({ runs: [], started: RED_RUN() });
    const { state, extra } = detachedPreparer(fake);
    const signals = new EventEmitter();
    const first = io();
    const cut = await run([], {
      ...deps({ ...extra, signals, sleep: async () => { signals.emit('SIGINT'); } }),
      stdout: first.stdout,
      stderr: first.stderr,
    });
    assert.equal(cut, 130, 'the terminal is lost while the preparation runs');
    const started = [];
    const second = io();
    const accepted = await run(['--accept-red', 'known'], {
      ...deps({ ...extra, startDeployer: (job, d) => { started.push(job); return { pid: process.pid, inline: () => ship(job, d) }; }, sleep: async () => { await state.pending(); } }),
      stdout: second.stdout,
      stderr: second.stderr,
    });
    assert.equal(accepted, 0, second.out.stderr);
    assert.match(second.out.stdout, /1a2b3c4 is already being prepared .* — following it, not starting a second/u);
    assert.match(second.out.stdout, /the preparation of 1a2b3c4 skipped the suites, which --accept-red needs — preparing again/u);
    assert.equal(state.starts, 2, 'one preparation joined, one started with the suites');
    assert.equal(fake.calls.suites.length, 1, 'the suites ran once');
    assert.equal(started.length, 1, 'one deployer');
  });

  it('main moved while a preparation is still running: leaves it alone and refuses rather than replacing it', async () => {
    const fake = gateFake({ runs: [] });
    const { state, extra } = detachedPreparer(fake);
    writePreparation(work, { sha: OLDER, pid: 31337, started: new Date().toISOString(), stage: 'full-run', log: join(work, 'runner', 'log', 'old.log') });
    const { out, stdout, stderr } = io();
    const code = await run([], {
      ...deps({ ...extra, sleep: async () => { await state.pending(); } }),
      stdout, stderr,
    });
    assert.equal(code, 1, 'refused rather than replacing the live preparation');
    assert.equal(state.starts, 0, 'no second preparer started');
    assert.match(out.stderr, /a preparation of 0123456 is still running .* let it finish, or stop it with mc deploy --stop-preparation/u);
    assert.equal(readPreparation(work).sha, OLDER, 'the live preparation record is untouched');
    assert.deepEqual(readDeployMends({ root: work }), [], 'not technical — no deploy mend queued');
  });

  it('main moved after a preparation ended: starts a new preparation of the new commit', async () => {
    const fake = gateFake({ runs: [] });
    const { state, extra } = detachedPreparer(fake);
    writePreparation(work, {
      sha: OLDER, pid: 31337, started: '2026-11-14T10:00:00Z', ended: '2026-11-14T10:20:00Z',
      stage: 'done', log: join(work, 'runner', 'log', 'old.log'),
      result: { full: { state: 'red', commit: OLDER, run: fullRunOf(OLDER, { red: ['a'] }), mends: [] }, exercise: null },
    });
    const { out, stdout, stderr } = io();
    const stop = refusingAdmission();
    const code = await run([], {
      ...deps({ ...extra, lock: stop.lock, startDeployer: stop.startDeployer, sleep: async () => { await state.pending(); } }),
      stdout, stderr,
    });
    stop.end();
    assert.equal(code, 1, 'stopped at the refusing admission');
    assert.equal(stop.raced.ran, 1, 'the new preparation passed its gate and reached the admission');
    assert.equal(stop.started.length, 0, 'no deployer');
    assert.equal(state.starts, 1);
    const said = out.stdout.match(/^mc: the last preparation was of .*$/gmu);
    assert.equal(said.length, 1, 'one line');
    assert.match(said[0], /the last preparation was of 0123456, main is 1a2b3c4 now — starting a new one, of 1a2b3c4/u);
    assert.equal(readPreparation(work).sha, SHA);
  });

  it('a preparation whose process is gone is interrupted: said, and a new one starts', async () => {
    const fake = gateFake({ runs: [] });
    const { state, extra } = detachedPreparer(fake);
    state.up = false;
    writePreparation(work, { sha: SHA, pid: 4242, started: '2026-11-14T10:00:00Z', stage: 'suites', log: join(work, 'runner', 'log', 'x.log') });
    const { out, stdout, stderr } = io();
    state.up = true;
    // Stopped at a refusing admission (refusingAdmission), whose language run is
    // this test process's: alive, where the old preparation's pid 4242 is gone.
    const stop = refusingAdmission();
    const code = await run([], {
      ...deps({ ...extra, lock: stop.lock, startDeployer: stop.startDeployer, alive: (pid) => (pid === 31337 ? state.up : pid === process.pid), sleep: async () => { await state.pending(); } }),
      stdout, stderr,
    });
    stop.end();
    assert.equal(code, 1, 'stopped at the refusing admission');
    assert.equal(stop.raced.ran, 1, 'the new preparation passed its gate and reached the admission');
    assert.equal(stop.started.length, 0, 'no deployer');
    assert.match(out.stdout, /the preparation of 1a2b3c4 started 2026-11-14 10:00 was interrupted at the suites against a local server — starting a new one/u);
    assert.equal(state.starts, 1);
    assert.equal(fake.calls.fullRun.length, 1);
  });

  it('the real start: detached, the job as its argument, its output in deploy-prepare.log', () => {
    const calls = [];
    const job = { root: work, sha: SHA, path: PATH, started: '2026-11-14T10:00:00Z', acceptRed: false, log: preparationLogPath(work), holder: 'm' };
    const started = startPreparerDefault(job, {
      env: { PATH: '/bin' },
      spawnProcess: (bin, args, options) => { calls.push({ bin, args, options }); return { pid: 31337, unref() {} }; },
    });
    assert.deepEqual(started, { pid: 31337, log: preparationLogPath(work) });
    assert.equal(calls[0].bin, process.execPath);
    assert.match(calls[0].args[0], /deploy-prepare-run\.js$/u);
    assert.deepEqual(JSON.parse(calls[0].args[1]), job);
    assert.equal(calls[0].options.detached, true, 'its own process group: a lost terminal does not reach it');
    assert.equal(calls[0].options.stdio[0], 'ignore', 'the preparation asks nothing');
  });
});

// ---------------------------------------------------------------------------
// A preparation stopped on purpose (deploy-release part 3): `mc deploy
// --stop-preparation` writes the stop before it signals, a stopped preparation
// is not an interrupted one, and each preparation writes a log of its own.
// ---------------------------------------------------------------------------

const PREPARER = 31337;
/** The command line of the preparer of `job`, as `/proc` gives it. */
const preparerLine = (job) => [process.execPath, '/x/src/mc/deploy-prepare-run.js', JSON.stringify(job)];
const identity = (pid) => ({ bootId: 'fixture', starttime: String(pid) });

/** The stop's own seams: the preparer goes on the SIGTERM, every signal is recorded with the record as it stood. */
function stopSeams(state, job, extra = {}) {
  const signals = [];
  return {
    signals,
    deps: {
      alive: (pid) => (pid === PREPARER ? state.up : processAlive(pid)),
      commandLine: (pid) => (pid === PREPARER ? preparerLine(job()) : null),
      identityOf: identity,
      kill: (pid, signal) => { signals.push({ pid, signal, record: readPreparation(work) }); if (pid === PREPARER && signal === 'SIGTERM') state.up = false; },
      groupAlive: () => false,
      sleep: async () => {},
      ...extra,
    },
  };
}

describe('mc deploy --stop-preparation — a preparation stopped on purpose', () => {
  const STARTED = '2026-11-24T07:01:00.000Z';
  const recorded = (extra = {}) => {
    const job = { root: work, sha: SHA, path: PATH, started: STARTED, acceptRed: false, log: preparationLogPath(work, STARTED), holder: 'm' };
    writePreparation(work, { sha: SHA, pid: PREPARER, started: STARTED, stage: 'full-run', log: job.log, accept_red: false, holder: 'm', ...extra });
    return job;
  };

  it('writes stopped, its time and the reason before it signals, and the preparer\'s own end does not write over it', async () => {
    const job = recorded();
    const state = { up: true };
    const seams = stopSeams(state, () => job);
    const { out, stdout, stderr } = io();
    const code = await run(['--stop-preparation', 'the wrong commit'], { ...deps(seams.deps), stdout, stderr });
    assert.equal(code, 0, out.stderr);
    assert.equal(out.stdout, 'mc: stopped the preparation of 1a2b3c4 started 07:01 (pid 31337) — the wrong commit; no mend is queued\n');
    assert.deepEqual(seams.signals.map(({ pid, signal }) => [pid, signal]), [[PREPARER, 'SIGTERM']], 'one SIGTERM, to the preparer; it ended, nothing was killed');
    const atSignal = seams.signals[0].record;
    assert.deepEqual([atSignal.result, atSignal.reason, typeof atSignal.ended], ['stopped', 'the wrong commit', 'string'], 'the record said stopped when the signal was sent');
    assert.equal(preparationState(atSignal), 'stopped');

    // The preparer's measurement ends after the stop, and writes its end: refused.
    const fake = gateFake({ runs: [] });
    await prepare(job, { stdout: { write() {} }, env: { ...process.env, MC_WORK_ROOT: work }, deps: deps({ gate: fake.gate, suites: fake.suites }), beat: () => () => {} });
    assert.equal(fake.calls.fullRun.length, 1, 'the late preparer did measure');
    const after = readPreparation(work);
    assert.deepEqual([after.result, after.reason, after.ended, after.error, after.stage], ['stopped', 'the wrong commit', atSignal.ended, undefined, 'full-run'], 'the stop stands');
  });

  it('a watched preparation stopped mid-run is stopped, not interrupted: no deploy mend, and the next mc deploy starts a new one', async () => {
    const fake = gateFake({ runs: [] });
    const { state, extra } = detachedPreparer(fake);
    const stopper = io();
    let stopCode = null;
    const seams = stopSeams(state, () => state.jobs.at(-1));
    const watched = io();
    const code = await run([], {
      ...deps({
        ...extra,
        // While the terminal watches, someone else types the stop.
        sleep: async () => {
          if (stopCode !== null) return;
          stopCode = await run(['--stop-preparation', 'main is about to move'], { ...deps({ ...extra, ...seams.deps }), stdout: stopper.stdout, stderr: stopper.stderr });
        },
      }),
      stdout: watched.stdout,
      stderr: watched.stderr,
    });
    assert.equal(stopCode, 0, stopper.out.stderr);
    assert.equal(code, 1);
    assert.match(watched.out.stderr, /^mc: the preparation of 1a2b3c4 was stopped: main is about to move — nothing was deployed; mc deploy starts a new one$/mu);
    assert.doesNotMatch(watched.out.stderr + watched.out.stdout, /interrupted/u);
    assert.equal(preparationState(readPreparation(work), { alive: () => false }), 'stopped');
    assert.equal(fake.calls.fullRun.length, 0, 'the stopped preparer measured nothing');
    const row = lastAttempt({ MC_WORK_ROOT: work });
    assert.equal(row.outcome, 'refused');
    assert.match(row.note, /the preparation of 1a2b3c4 was stopped: main is about to move/u);
    assert.deepEqual(readDeployMends({ root: work }), [], 'a person\'s stop queues no deploy mend');

    // The next mc deploy names the stop and starts a new preparation.
    const stop = refusingAdmission();
    const next = io();
    const again = await run([], {
      ...deps({ ...extra, lock: stop.lock, startDeployer: stop.startDeployer, sleep: async () => { await state.pending(); } }),
      stdout: next.stdout,
      stderr: next.stderr,
    });
    stop.end();
    assert.equal(again, 1, 'stopped at the refusing admission');
    assert.equal(stop.raced.ran, 1, 'the new preparation passed its gate and reached the admission');
    assert.match(next.out.stdout, /^mc: the preparation of 1a2b3c4 started \d{4}-\d\d-\d\d \d\d:\d\d was stopped: main is about to move — starting a new one$/mu);
    assert.equal(state.starts, 2);
    assert.equal(fake.calls.fullRun.length, 1);
    assert.deepEqual(readDeployMends({ root: work }), []);
  });

  it('a preparer killed with no end record is still interrupted, and its watcher queues a mend with that preparation\'s own log', async () => {
    const fake = gateFake({ runs: [] });
    const { state, extra } = detachedPreparer(fake);
    const { out, stdout, stderr } = io();
    // The process dies under the watcher (SIGKILL, OOM): no stop was written.
    const code = await run([], { ...deps({ ...extra, sleep: async () => { state.up = false; } }), stdout, stderr });
    assert.equal(code, 1);
    assert.match(out.stderr, /the preparation of 1a2b3c4 was interrupted at .* \(its process is gone\)/u);
    assert.equal(preparationState(readPreparation(work), { alive: () => false }), 'interrupted');
    const [request, ...others] = readDeployMends({ root: work });
    assert.equal(others.length, 0);
    assert.equal(request.state, 'queued');
    assert.match(request.rows[0].note, /the preparation of 1a2b3c4 was interrupted at/u);
    assert.ok(request.rows[0].logs.includes(basename(state.jobs[0].log)), `the mend copied ${basename(state.jobs[0].log)}: ${request.rows[0].logs}`);
    assert.match(basename(state.jobs[0].log), /^deploy-prepare-2\d{3}-.+\.log$/u);
  });

  it('a watcher reads its intentional stop even if a second deploy has already started a new preparation', async () => {
    const fake = gateFake();
    const { state, extra } = detachedPreparer(fake);
    const seams = stopSeams(state, () => state.jobs[0]);
    const watched = io();
    const code = await run([], { ...deps(extra), ...watched, sleep: async () => {
      assert.equal(await run(['--stop-preparation', 'replace it'], { ...deps(seams.deps), ...io() }), 0);
      const next = io();
      const signals = new EventEmitter();
      assert.equal(await run([], { ...deps(extra), ...next, signals, sleep: async () => signals.emit('SIGINT') }), 130);
      state.up = false; // The first pid is gone; the fake reuses it for the next start.
    } });
    assert.equal(code, 1);
    assert.equal(state.starts, 2);
    assert.match(watched.out.stderr, /was stopped: replace it/u);
    assert.doesNotMatch(watched.out.stderr, /was replaced by/u);
    assert.deepEqual(readDeployMends({ root: work }), []);
  });

  it('refuses an unavailable register lock without writing intent or signalling', async () => {
    const job = recorded();
    const seams = stopSeams({ up: true }, () => job, {
      lock: (_root, fn, { strict }) => { if (strict) throw new Error('runner lock held'); return fn(); },
    });
    const output = io();
    assert.equal(await run(['--stop-preparation', 'x'], { ...deps(seams.deps), ...output }), 1);
    assert.match(output.out.stderr, /runner lock held.*nothing was stopped/u);
    assert.equal(readPreparation(work).result, undefined);
    assert.deepEqual(seams.signals, []);
  });

  it('failed or ineffective signals preserve intent but do not claim a live preparer ended', async () => {
    const job = recorded();
    let now = Date.parse('2026-11-24T07:30:00Z');
    const signals = [];
    const seams = stopSeams({ up: true }, () => job, {
      clock: () => now, sleep: async (ms) => { now += ms; },
    });
    for (const denied of [true, false]) {
      recorded();
      signals.length = 0;
      const output = io();
      const kill = (pid, signal) => {
        signals.push([pid, signal]);
        if (denied) throw Object.assign(new Error('permission denied'), { code: 'EPERM' });
      };
      assert.equal(await run(['--stop-preparation', 'x'], { ...deps({ ...seams.deps, kill }), ...output }), 1);
      assert.deepEqual(signals, [[PREPARER, 'SIGTERM'], [PREPARER, 'SIGKILL']]);
      assert.equal(readPreparation(work).result, 'stopped');
      assert.equal(output.out.stdout, '');
      assert.match(output.out.stderr, /pid 31337 is still running/u);
      if (denied) assert.match(output.out.stderr, /SIGTERM .*permission denied; SIGKILL .*permission denied/u);
    }
  });

  it('with none running it stops nothing and exits 1; a record whose pid is not its preparer is not one to stop', async () => {
    const none = io();
    const signals = [];
    const kill = (pid, signal) => { signals.push([pid, signal]); };
    assert.equal(await run(['--stop-preparation', 'x'], { ...deps({ kill }), stdout: none.stdout, stderr: none.stderr }), 1);
    assert.equal(none.out.stdout, 'mc: no preparation is running — nothing was stopped\n');

    const job = recorded();
    const reused = io();
    // The pid lives, but it is another program now (pid reuse), or a preparer of another start.
    for (const line of [['/usr/bin/vim', 'notes.txt'], preparerLine({ ...job, started: '2026-11-23T07:01:00.000Z' })]) {
      assert.equal(await run(['--stop-preparation', 'x'], { ...deps({ kill, alive: (pid) => pid === PREPARER, commandLine: () => line }), stdout: reused.stdout, stderr: reused.stderr }), 1);
    }
    assert.match(reused.out.stdout, /^mc: no preparation is running — nothing was stopped\n/u);
    assert.deepEqual(signals, [], 'nothing was signalled');
    assert.equal(readPreparation(work).ended, undefined, 'the record is untouched');
  });

  it('a blank reason or another flag exits 2, and an unattended session is refused; nothing is signalled or written', async () => {
    const job = recorded();
    const signals = [];
    const seams = { alive: (pid) => pid === PREPARER, commandLine: () => preparerLine(job), kill: (pid, signal) => { signals.push([pid, signal]); } };
    for (const argv of [['--stop-preparation', '   '], ['--stop-preparation'], ['--stop-preparation', 'x', '--follow'], ['--stop-preparation', 'x', '--accept-red', 'y'], ['--stop-preparation', 'x', '--dry-run']]) {
      const { out, stdout, stderr } = io();
      assert.equal(await run(argv, { ...deps(seams), stdout, stderr }), 2, argv.join(' '));
      assert.match(out.stderr, /--stop-preparation needs a reason and takes no other flag|--stop-preparation needs a value/u, argv.join(' '));
    }
    const headless = io();
    const code = await run(['--stop-preparation', 'x'], { ...deps({ ...seams, env: { ...process.env, MC_WORK_ROOT: work, MC_HEADLESS: '1' } }), stdout: headless.stdout, stderr: headless.stderr });
    assert.equal(code, 1);
    assert.match(headless.out.stderr, /an unattended session does not stop a preparation .*headless, MC_HEADLESS=1.*nothing was stopped/u);
    assert.deepEqual(signals, []);
    assert.equal(readPreparation(work).ended, undefined);
  });

  it('waits up to 60 s for the preparer and its full run\'s groups, then kills those still alive', async () => {
    const job = recorded();
    const { claim } = claimFullRun({ root: work, repo: 'memoro', sha: SHA, verb: 'deploy', pid: PREPARER,
      preparation: job.started, alive: (pid) => pid === PREPARER });
    for (const pgid of [5151, 5252, 5353]) addClaimGroup(claim, pgid, { root: work, identityOf: identity });
    let now = Date.parse('2026-11-24T07:30:00Z');
    const living = new Set([5151, 5252, 5353]);
    const state = { up: true };
    const seams = stopSeams(state, () => job, {
      // The preparer ends on the signal, one group ends after 10 s, the other never does.
      groupAlive: (pgid) => living.has(pgid),
      identityOf: (pid) => identity(pid === 5353 && now > Date.parse('2026-11-24T07:30:00Z') ? 53 : pid),
      clock: () => now,
      sleep: async (ms) => { now += ms; if (now - Date.parse('2026-11-24T07:30:00Z') >= 10_000) living.delete(5151); },
    });
    const kill = seams.deps.kill;
    seams.deps.kill = (pid, signal) => { kill(pid, signal); if (signal === 'SIGKILL') living.delete(-pid); };
    const { out, stdout, stderr } = io();
    assert.equal(await run(['--stop-preparation', 'too slow'], { ...deps({ ...seams.deps, gate: { root: work } }), stdout, stderr }), 0, out.stderr);
    assert.deepEqual(seams.signals.map(({ pid, signal }) => [pid, signal]), [[PREPARER, 'SIGTERM'], [-5252, 'SIGKILL']]);
    assert.equal(now - Date.parse('2026-11-24T07:30:00Z'), 60_000, 'it waited the whole 60 s, not more');
    assert.match(out.stdout, /^mc: group 5252 still ran after 60 s — killed$/mu);
    assert.ok(living.has(5353), 'the reused identifier was never signalled');
  });

  it('stopping during a real local suite kills its group, skips the next suite and unwinds the own-worktree holder and server', async () => {
    const mark = join(work, 'later');
    const declaration = { suites: [
      { name: 'active', argv: [process.execPath, '-e', 'setTimeout(() => {}, 200)'] },
      { name: 'later', argv: [process.execPath, '-e', `require('node:fs').writeFileSync(${JSON.stringify(mark)}, '')`] },
    ], environments: { dev: { service: 'app' } } };
    const existing = { instance_id: 'other-1' };
    const fake = gateFake({ declared: declaration, existing: [existing] });
    const env = { ...process.env, MC_WORK_ROOT: work };
    const job = { ...recorded({ stage: 'suites' }), ownWorktree: true };
    const controller = new AbortController();
    const processGroups = [];
    const state = { up: true };
    const stop = stopSeams(state, () => job, { kill: () => { controller.abort(new Error('test stop')); state.up = false; } });
    let request;
    const worked = await prepare(job, {
      env, stdout: io().stdout, signal: controller.signal,
      deps: { gate: fake.gate, suites: { ...fake.suites, deployWorktree: () => work, runSuites: (options) => runSuites({
        ...options,
        onSpawn: (pgid) => {
          options.onSpawn(pgid);
          processGroups.push(pgid);
          assert.ok(processAlive(pgid));
          request = run(['--stop-preparation', 'stop the suite'], { ...deps(stop.deps), ...io() });
        },
      }) } },
    });
    assert.equal(worked, 1);
    assert.equal(await request, 0);
    assert.equal(processGroups.length, 1);
    assert.equal(processAlive(processGroups[0]), false);
    assert.equal(existsSync(mark), false);
    assert.equal(readHolder(env), null);
    assert.deepEqual(fake.calls.stopped, ['app-2'], 'only the exercise’s server was stopped');
    assert.deepEqual(fake.suites.serversFor().map(({ instance_id }) => instance_id), [existing.instance_id]);
    assert.equal(readPreparation(work).result, 'stopped');
  });
});

describe('mc deploy — each preparation writes a log of its own', () => {
  it('two preparations write two log files, each named in its record', async () => {
    const fake = gateFake({ runs: [] });
    const { state, extra } = detachedPreparer(fake);
    const signals = new EventEmitter();
    await run([], { ...deps({ ...extra, signals, sleep: async () => { signals.emit('SIGINT'); } }), ...io() });
    const first = readPreparation(work);
    state.up = false;
    await new Promise((resolve) => { setTimeout(resolve, 5); });
    const stop = refusingAdmission();
    await run([], { ...deps({ ...extra, lock: stop.lock, startDeployer: stop.startDeployer, sleep: async () => { await state.pending(); } }), ...io() });
    stop.end();
    const second = readPreparation(work);
    assert.equal(state.starts, 2);
    assert.notEqual(first.started, second.started);
    assert.deepEqual([first.log, second.log], [preparationLogPath(work, first.started), preparationLogPath(work, second.started)]);
    assert.notEqual(first.log, second.log);
    assert.deepEqual(state.jobs.map((job) => job.log), [first.log, second.log], 'each preparer wrote the log its record names');
    for (const log of [first.log, second.log]) assert.ok(existsSync(log), log);
  });

  it('--follow reads the log the record names, not the shared one', async () => {
    const started = '2026-11-24T07:01:00.000Z';
    const log = preparationLogPath(work, started);
    mkdirSync(dirname(log), { recursive: true });
    writeFileSync(log, 'mc:   progress — 40 of ~250 test files done\n');
    writeFileSync(preparationLogPath(work), 'mc: an older preparation\'s line\n');
    writePreparation(work, { sha: SHA, pid: PREPARER, started, stage: 'full-run', log });
    let up = true;
    const { out, stdout, stderr } = io();
    const code = await run(['--follow'], { ...deps({ alive: (pid) => pid === PREPARER && up, sleep: async () => { up = false; } }), stdout, stderr });
    assert.equal(code, 0);
    assert.match(out.stdout, /progress — 40 of ~250 test files done/u);
    assert.doesNotMatch(out.stdout, /an older preparation's line/u);
  });

  it('a preparer removes the logs a month old, except the one its record names and those an open deploy mend names', async () => {
    const dir = join(work, 'runner', 'log');
    mkdirSync(dir, { recursive: true });
    const name = (day) => `deploy-prepare-2026-10-${day}T07-01-00.000Z.log`;
    const old = Date.now() / 1000 - 31 * 24 * 60 * 60;
    for (const day of ['10', '11', '12', '13']) {
      writeFileSync(join(dir, name(day)), 'x\n');
      utimesSync(join(dir, name(day)), old, old);
    }
    writeFileSync(join(dir, 'deploy-prepare-2026-11-23T07-01-00.000Z.log'), 'a day old\n');
    writeFileSync(join(dir, 'deploy.log'), 'not a preparation\'s\n');
    utimesSync(join(dir, 'deploy.log'), old, old);
    // An open deploy mend names day 11's log; a finished one names day 12's.
    requestDeployRepair({ row: { started: '2026-10-11T07:30:00Z', sha: SHA, outcome: 'refused', note: 'x' }, logs: [{ name: name('11'), path: join(dir, name('11')) }], root: work });
    requestDeployRepair({ row: { started: '2026-10-12T07:30:00Z', sha: OLDER, outcome: 'refused', note: 'y' }, logs: [{ name: name('12'), path: join(dir, name('12')) }], root: work, mend: {} });
    const mends = readDeployMends({ root: work });
    assert.equal(mends.length, 1, 'the second row joins the open request');
    // The record the preparer starts under names day 13's log (a record of before kept by name).
    const started = '2026-11-24T07:01:00.000Z';
    writePreparation(work, { sha: SHA, pid: PREPARER, started, stage: 'starting', log: join(dir, name('13')) });
    const fake = gateFake({ runs: [] });
    await prepare({ root: work, sha: SHA, path: PATH, started, acceptRed: false, log: join(dir, name('13')), holder: 'm' },
      { stdout: { write() {} }, env: { ...process.env, MC_WORK_ROOT: work }, deps: deps({ gate: fake.gate, suites: fake.suites }), beat: () => () => {} });
    const left = readdirSync(dir).sort();
    assert.equal(left.includes(name('10')), false, 'the 31-day-old log no one names is removed');
    for (const kept of [name('11'), name('12'), name('13'), 'deploy-prepare-2026-11-23T07-01-00.000Z.log', 'deploy.log']) assert.ok(left.includes(kept), `${kept} stays: ${left}`);
  });
});

// ---------------------------------------------------------------------------
// The newest green commit after the live one (goal mc-tests/deploy-ships-newest-green):
// what is picked, what the suites are run against, what is shipped.
// ---------------------------------------------------------------------------

const TIP = SHA;
const MID = '5b2d0000a1b2c3d4e5f60718293a4b5c6d7e8f90';
const LOW = '3c4e0000b1c2d3e4f5061728394a5b6c7d8e9fa0';
const NONE = 'ab120000c1d2e3f4051627384950a1b2c3d4e5f6';
const SHARED = '/tmp/does-not-exist/shared/memoro';
const RED_NAMES = ['tests/lib/money.test.js', 'command:lint'];
const SIX_RED = ['tests/a.test.js', 'tests/b.test.js', 'tests/c.test.js', 'tests/d.test.js', 'tests/e.test.js', 'command:lint'];
/** Commits between each pair, as `git rev-list --count` says them. */
const COUNTS = {
  [`${LIVE}..${TIP}`]: 3, [`${LIVE}..${MID}`]: 2, [`${LIVE}..${LOW}`]: 1, [`${MID}..${TIP}`]: 1, [`${LOW}..${TIP}`]: 2, [`${LOW}..${MID}`]: 1,
};
const greenRun = (commit) => fullRunOf(commit);
const redRun = (commit, red = RED_NAMES) => fullRunOf(commit, { outcome: 'failed', red, tests: 904 });
const stalledRun = (commit) => fullRunOf(commit, { outcome: 'stalled', red: null, stopped_at: 'stalled', reason: 'tests/slow.test.js never ended' });
const stoppedRun = (commit) => fullRunOf(commit, { outcome: 'failed', red: null, stopped_at: 'install', reason: 'npm ci failed' });

/** The reading of main's history over live → tip, with nothing real behind it. */
function planOf({ runs = [], chain = [TIP, MID, LOW], git = null, acceptRed = false, ...over } = {}) {
  return deployPlan({
    path: PATH,
    env: { MC_WORK_ROOT: work },
    git: git || fakeGit({ chain, counts: COUNTS }),
    fetchVersion: async () => ({ commit: LIVE, build: 812, build_time: '2026-09-01T10:00:00Z' }),
    lastDeploy: () => null,
    nightly: noNightly,
    languageState: () => null,
    history: () => runs,
    acceptRed,
    ...over,
  });
}

/**
 * A repository whose worktree walks with `merge` and `reset`: HEAD is tracked
 * for the worktree and moves to wherever either of them is asked to go, so a
 * test says where the deployer put it and what the script was handed.
 */
function walkingGit({ head = TIP, ...options } = {}) {
  const base = fakeGit({ head, ...options });
  let at = head;
  const git = (cwd, args) => {
    if (args[0] === 'rev-parse' && args.at(-1) === 'HEAD') { base.calls.push({ cwd, args }); return at; }
    const out = base(cwd, args);
    if (out !== null && (args[0] === 'reset' || args[0] === 'merge')) at = args.at(-1);
    return out;
  };
  git.calls = base.calls;
  git.head = () => at;
  return git;
}

describe('mc deploy — which commit ships: the newest one after the live commit whose full run is green', () => {
  const chain = [TIP, MID, LOW];

  it('a green tip is the pick, and nothing was passed over', () => {
    const found = pickCommit({ chain, live: LIVE, runs: [greenRun(TIP), greenRun(MID)] });
    assert.deepEqual(found, { pick: TIP, tip: TIP, passed: [] });
  });

  it('a red tip with a green commit behind it picks the green one, and says what passed the tip over', () => {
    const found = pickCommit({ chain, live: LIVE, runs: [redRun(TIP), greenRun(MID)] });
    assert.equal(found.pick, MID, 'the tip is red: it is not what ships');
    assert.equal(found.tip, TIP);
    assert.deepEqual(found.passed.map((entry) => [entry.sha, entry.state]), [[TIP, 'red']]);
  });

  it('of two green commits the newer ships, never the older', () => {
    const found = pickCommit({ chain, live: LIVE, runs: [greenRun(LOW), greenRun(MID), redRun(TIP)] });
    assert.equal(found.pick, MID);
  });

  it('a stalled, a stopped and a never-measured commit are each passed over under their own state', () => {
    const found = pickCommit({ chain: [TIP, NONE, MID, LOW], live: LIVE, runs: [stalledRun(TIP), stoppedRun(MID), greenRun(LOW)] });
    assert.equal(found.pick, LOW);
    assert.deepEqual(found.passed.map((entry) => [entry.sha, entry.state]), [[TIP, 'stalled'], [NONE, 'none'], [MID, 'unmeasured']]);
  });

  it('a green commit that does not descend from the live one is no candidate, and the next green one is', () => {
    const runs = [redRun(TIP), greenRun(MID), greenRun(LOW)];
    const found = pickCommit({ chain, live: LIVE, runs, descends: (sha) => sha !== MID });
    assert.equal(found.pick, LOW, 'production does not move backwards: MID is green and still not a candidate');
    const none = pickCommit({ chain, live: LIVE, runs, descends: () => false });
    assert.equal(none.pick, null);
    assert.deepEqual(none.passed.map((entry) => [entry.sha, entry.descends]), [[TIP, null], [MID, false], [LOW, false]]);
  });

  it('the live commit is never a candidate, however green its run', () => {
    const found = pickCommit({ chain: [TIP, LIVE], live: LIVE, runs: [redRun(TIP), greenRun(LIVE)] });
    assert.equal(found.pick, null);
    assert.deepEqual(found.passed.map((entry) => entry.sha), [TIP]);
  });

  it('with no green commit after the live one there is no pick', () => {
    assert.equal(pickCommit({ chain, live: LIVE, runs: [redRun(TIP), stalledRun(MID)] }).pick, null);
    assert.equal(pickCommit({ chain: [], live: LIVE, runs: [] }).pick, null);
  });

  it('deployPlan plans the green commit behind a red tip: its sha, the tip, and how far behind', async () => {
    const git = fakeGit({ chain, counts: COUNTS });
    const plan = await planOf({ runs: [redRun(TIP), greenRun(MID)], git });
    assert.equal(plan.sha, MID, 'the sha is the pick, not what rev-parse origin/main says');
    assert.equal(plan.short, '5b2d000');
    assert.equal(plan.tip, TIP);
    assert.equal(plan.backwards, null);
    assert.deepEqual(
      [plan.pick.older, plan.pick.green, plan.pick.behind, plan.pick.tip_state, plan.pick.tip_red],
      [true, MID, 1, 'red', RED_NAMES],
    );
    assert.equal(plan.gap, 2, 'the gap is counted to the commit that would ship');
    assert.deepEqual(
      git.calls.find((call) => call.args[0] === 'rev-list' && call.args[1] === '--first-parent').args,
      ['rev-list', '--first-parent', `${LIVE}..${TIP}`],
      'the candidates are the first-parent commits between the live one and main\'s tip',
    );
  });

  it('deployPlan asks git whether a green commit descends from the live one, and passes over one that does not', async () => {
    const git = fakeGit({ chain, counts: COUNTS, ancestors: (older, newer) => !(older === LIVE && newer === MID) });
    const plan = await planOf({ runs: [redRun(TIP), greenRun(MID), greenRun(LOW)], git });
    assert.equal(plan.sha, LOW);
    assert.ok(git.calls.some((call) => call.args.join(' ') === `merge-base --is-ancestor ${LIVE} ${MID}`), 'asked of the green commit');
  });

  it('with the live commit unknown only the tip is a candidate, and no history is walked', async () => {
    const git = fakeGit({ chain, counts: COUNTS });
    const known = await planOf({ runs: [greenRun(TIP)], git, fetchVersion: async () => null });
    assert.equal(known.sha, TIP);
    assert.equal(known.backwards, null);
    const red = await planOf({ runs: [redRun(TIP), greenRun(MID)], git, fetchVersion: async () => null });
    assert.equal(red.sha, TIP, 'an older green commit is not told apart from one already live');
    assert.equal(red.pick.green, null);
    assert.equal(git.calls.some((call) => call.args[0] === 'rev-list' && call.args[1] === '--first-parent'), false);
  });

  it('with no green commit after the live one the tip is planned as it is', async () => {
    const plan = await planOf({ runs: [redRun(TIP), redRun(MID)] });
    assert.equal(plan.sha, TIP);
    assert.equal(plan.pick.green, null);
    assert.equal(plan.pick.older, false);
    assert.equal(plan.backwards, null);
  });
});

describe('mc deploy — the reading says which commit ships, how far behind main\'s tip, and why', () => {
  const READING_HEAD = [
    'mc: live now 9f8e7d6 (build 812) — api/version, 2026-09-01 10:00',
  ];
  const NIGHTLY = 'mc: the nightly has measured nothing here — this tree was not measured whole';

  it('(a) the tip is green: it reads as it always did, with no word about the others', async () => {
    const plan = await planOf({ runs: [greenRun(TIP), greenRun(MID)] });
    assert.deepEqual(planLines(plan), [
      `mc: would deploy memoro ${TIP} — the change that would ship`,
      ...READING_HEAD,
      'mc: 3 commits would ship',
      NIGHTLY,
    ]);
  });

  it('(b) an older green commit with a red tip: how far behind and every red name', async () => {
    const drift = 'Operating budgets drifted from the baseline';
    const measured = runOfReport({ name: 'memoro', path: PATH }, { base: { commit: TIP },
      candidate: { red: ['tests/lib/money.test.js'], red_files: ['tests/lib/money.test.js'] },
      extra_gates: [{ name: 'lint', ok: false, exit_code: 1, failure: commandFailure({ stdout: drift + '\n[INFO] done' }) }] }, { root: work });
    const plan = await planOf({ runs: [measured, greenRun(MID)] });
    assert.deepEqual(planLines(plan), [
      `mc: would deploy memoro ${MID} — the change that would ship`,
      ...READING_HEAD,
      'mc: 2 commits would ship',
      'mc: 1 commit behind main\'s tip 1a2b3c4 — its full run is RED (2): tests/lib/money.test.js, command:lint',
      'mc:   command:lint (exit 1) — Operating budgets drifted from the baseline — output none',
      'mc:   tests/lib/money.test.js — no diagnostic recorded — output none',
      NIGHTLY,
    ]);
  });

  it('(c) an older green commit with a tip no full run has measured: says so', async () => {
    const plan = await planOf({ runs: [greenRun(MID)] });
    assert.deepEqual(planLines(plan), [
      `mc: would deploy memoro ${MID} — the change that would ship`,
      ...READING_HEAD,
      'mc: 2 commits would ship',
      'mc: 1 commit behind main\'s tip 1a2b3c4 — not measured: no full run of it',
      NIGHTLY,
    ]);
  });

  it('(d) nothing after the live commit is green: the tip is prepared as it is, and the reading says so', async () => {
    const plan = await planOf({ runs: [redRun(TIP), stalledRun(MID)] });
    assert.deepEqual(planLines(plan), [
      `mc: would deploy memoro ${TIP} — the change that would ship`,
      ...READING_HEAD,
      'mc: 3 commits would ship',
      'mc: no commit after the live one 9f8e7d6 has a green full run — the tip is prepared as it is',
      NIGHTLY,
    ]);
  });

  it('a stalled or stopped tip is named for what it is, not as red', async () => {
    const stalled = planLines(await planOf({ runs: [stalledRun(TIP), greenRun(MID)] }));
    assert.ok(stalled.includes('mc: 1 commit behind main\'s tip 1a2b3c4 — its full run STALLED'), stalled.join('\n'));
    const stopped = planLines(await planOf({ runs: [stoppedRun(TIP), greenRun(MID)] }));
    assert.ok(stopped.includes('mc: 1 commit behind main\'s tip 1a2b3c4 — its full run stopped at install and measured nothing'), stopped.join('\n'));
  });

  it('under --accept-red the tip is what ships, and the reading names the green commit that would have without it', async () => {
    const plan = await planOf({ runs: [redRun(TIP), greenRun(MID)], acceptRed: true });
    assert.equal(plan.sha, TIP);
    const lines = planLines(plan);
    assert.ok(lines.includes('mc: --accept-red ships main\'s tip 1a2b3c4; without it 5b2d000, 1 commit behind the tip, would ship'), lines.join('\n'));
  });

  it('every red name of the passed-over tip is listed — six, none cut', async () => {
    const plan = await planOf({ runs: [redRun(TIP, SIX_RED), greenRun(MID)] });
    const said = planLines(plan).find((line) => line.includes('its full run is RED'));
    assert.match(said, /RED \(6\):/u);
    for (const name of SIX_RED) assert.ok(said.includes(name), `${name} is named`);
    assert.doesNotMatch(said, /more|…/u);
  });
});

describe('mc deploy — the suites are run against exactly the commit that would ship', () => {
  const exercise = async (fakeOptions = {}, over = {}) => {
    const fake = gateFake({ head: TIP, ...fakeOptions });
    const said = [];
    const result = await exerciseApp({ sha: MID, env: {}, say: (line) => said.push(line), deps: fake.suites, ...over });
    return { result, fake, calls: fake.calls, said };
  };
  const checkouts = (calls) => calls.git.filter((call) => call.args[0] === 'checkout');

  it('the shared checkout is placed at the pick, detached, and every ensure serves it pinned', async () => {
    const { result, calls, fake } = await exercise({ served: 'checkout' });
    assert.equal(result.error, null);
    assert.equal(result.commit, MID, 'the suites ran against a server of the pick');
    assert.deepEqual(checkouts(calls), [{ worktree: SHARED, args: ['checkout', '--detach', MID] }]);
    assert.deepEqual(calls.ensures, [{ tier: 'app', pin: true, head: MID }], 'the ensure is pinned and finds the checkout where it was placed');
    assert.equal(calls.follows, 0, 'main was not followed');
    assert.equal(fake.checkout.head, MID);
    assert.deepEqual(result.suites.map((suite) => [suite.name, suite.state]), [['smoke', 'ok']]);
  });

  it('the declaration read first is the pick\'s own, before anything is moved', async () => {
    const { calls } = await exercise({ served: 'checkout' });
    const shows = calls.git.filter((call) => call.args[0] === 'show');
    assert.deepEqual(shows[0].args, ['show', `${MID}:.mc/test.json`]);
    assert.ok(calls.order.indexOf('git:show') < calls.order.indexOf('git:checkout'));
  });

  it('a checkout already at the pick is not moved, and no hold is asked', async () => {
    const { result, calls } = await exercise({ head: MID, served: 'checkout', held: { app: { instance_id: 'main-1', hold: 'busy' } } });
    assert.equal(result.error, null);
    assert.deepEqual(checkouts(calls), []);
    assert.equal(calls.holds.length, 0);
  });

  it('a checkout at a commit origin/main does not contain is not moved: every suite is cannot-run, with the reason', async () => {
    const { result, calls } = await exercise({ contained: false });
    assert.match(result.error, /stands on 1a2b3c4, which origin\/main does not contain — it is not moved/u);
    assert.deepEqual(result.suites, []);
    assert.deepEqual(checkouts(calls), [], 'the detach is behind the ancestor check');
    assert.deepEqual(calls.ensures, [], 'and no server was started');
    assert.ok(calls.git.some((call) => call.args.join(' ') === 'merge-base --is-ancestor HEAD origin/main'), 'the question was asked of git');
  });

  it('a checkout on another branch is not moved', async () => {
    const { result, calls } = await exercise({ branch: 'language-content-open-decisions' });
    assert.match(result.error, /is on language-content-open-decisions, not main or a detached commit of it — it is not moved/u);
    assert.deepEqual(checkouts(calls), []);
    assert.deepEqual(calls.ensures, []);
  });

  it('a checkout on main is moved, as one on no branch is', async () => {
    const { result, calls } = await exercise({ branch: 'main', served: 'checkout' });
    assert.equal(result.error, null);
    assert.equal(checkouts(calls).length, 1);
  });

  it('a detach git refuses is said, and nothing is started on the checkout', async () => {
    const { result, calls } = await exercise({ checkoutFails: true });
    assert.match(result.error, /git checkout --detach 5b2d000 failed in .*: error: cannot detach/u);
    assert.deepEqual(calls.ensures, []);
  });

  it('a dirty checkout is refused before git is asked anything about the pick', async () => {
    const { result, calls } = await exercise({ dirtyNow: [' M src/app.js'] });
    assert.match(result.error, /has uncommitted changes \(M src\/app\.js\)/u);
    assert.deepEqual(calls.git, [], 'nothing was read and nothing was moved');
  });

  it('a declaration of the pick that cannot be read refuses before anything is moved', async () => {
    const { result, calls } = await exercise({ shown: { [MID]: '{ not json' } });
    assert.match(result.error, /5b2d000:\.mc\/test\.json/u);
    assert.deepEqual(checkouts(calls), []);
    assert.deepEqual(calls.holds, []);
  });

  it('a server that serves another commit than the pick measures another tree: no suite runs', async () => {
    const { result, calls } = await exercise({ served: TIP });
    assert.match(result.error, /the app server serves 1a2b3c4, not 5b2d000 that would ship/u);
    assert.deepEqual(result.suites, []);
    assert.equal(calls.suites.length, 0);
  });

  it('through the verb: the suites of a red tip\'s older green commit are run on that commit, and the reading says so', async () => {
    const git = fakeGit({ chain: [TIP, MID], counts: COUNTS });
    const { code, out, calls, checkout } = await attempt(['--dry-run'], { extra: { git }, runs: [redRun(TIP), greenRun(MID)], head: TIP, served: 'checkout' });
    assert.equal(code, 0);
    assert.equal(calls.fullRun.length, 0);
    assert.match(out.stdout, /mc: suites — the shared checkout .* stands at 5b2d000 now \(it was at 1a2b3c4\), detached/u);
    assert.match(out.stdout, /mc: suites — 1 declared, run against a local server of 5b2d000:/u);
    assert.equal(checkout.head, MID);
  });
});

describe('mc deploy — a busy or kept main server is asked before the checkout is moved', () => {
  const exercise = async (fakeOptions, over = {}, deps = {}) => {
    const fake = gateFake({ head: TIP, served: 'checkout', ...fakeOptions });
    const said = [];
    const result = await exerciseApp({ sha: MID, env: {}, say: (line) => said.push(line), deps: { ...fake.suites, ...deps }, ...over });
    return { result, calls: fake.calls, said };
  };
  const checkoutIndex = (calls) => calls.order.indexOf('git:checkout');

  // The git calls on the shared checkout while it is held: only the read of the
  // pick's declaration; after the hold has passed, the placement and the detach.
  const gitWhileHeld = (calls) => {
    const moved = calls.git.findIndex((call) => call.args[0] !== 'show');
    return calls.git.slice(0, moved === -1 ? calls.git.length : moved).map((call) => call.args.join(' '));
  };
  const placed = (calls) => calls.git.filter((call) => call.args[0] !== 'show').map((call) => call.args[0]);

  it('a busy hold that passes is waited out, the checkout untouched until then, and the suites run at the pick', async () => {
    const { result, calls, said } = await exercise({ held: { app: { instance_id: 'main-1', hold: (now) => (now < 20_000 ? 'busy' : null) } } });
    assert.equal(result.error, null);
    assert.deepEqual(result.suites.map((suite) => `${suite.name}:${suite.state}`), ['smoke:ok'], 'the suites ran');
    assert.equal(result.commit, MID, 'against the pick');
    assert.deepEqual(calls.sleeps, [5000, 5000, 5000, 5000], 'polled until idle, on the injected clock');
    assert.ok(calls.holds.length >= 5);
    assert.ok(checkoutIndex(calls) > calls.order.lastIndexOf('hold'), 'the detach is after the last time the hold was asked');
    assert.ok(calls.order.indexOf('git:show') < calls.order.indexOf('hold'), 'the pick\'s declaration names the service whose hold is read');
    assert.deepEqual(gitWhileHeld(calls), [`show ${MID}:.mc/test.json`], 'while held, the checkout was only read');
    assert.deepEqual(placed(calls), ['branch', 'merge-base', 'checkout'], 'then placed: branch, ancestor check, detach');
    assert.deepEqual(said.filter((line) => /is held/u.test(line)), [
      'mc: suites — the main server main-1 is held (mc used it within the last 60 s); waiting for the hold to end before the checkout is moved',
    ], 'said once, and nobody is asked to do anything');
  });

  it('a kept browser\'s hold that passes is waited out like a busy one, nobody is asked to close it, and the suites run at the pick', async () => {
    const { result, calls, said } = await exercise({ held: { app: { instance_id: 'main-1', hold: (now) => (now < 45_000 ? 'kept' : null) } } });
    assert.equal(result.error, null);
    assert.deepEqual(result.suites.map((suite) => `${suite.name}:${suite.state}`), ['smoke:ok'], 'the suites ran');
    assert.equal(result.commit, MID, 'against the pick');
    assert.equal(calls.clock, 45_000, 'waited on the injected clock until the kept hold ended');
    assert.ok(checkoutIndex(calls) > calls.order.lastIndexOf('hold'), 'the detach is after the last time the hold was asked');
    assert.deepEqual(gitWhileHeld(calls), [`show ${MID}:.mc/test.json`], 'while held, the checkout was only read');
    assert.deepEqual(placed(calls), ['branch', 'merge-base', 'checkout'], 'then placed: branch, ancestor check, detach');
    assert.deepEqual(said.filter((line) => /is held/u.test(line)), [
      'mc: suites — the main server main-1 is held (a kept browser stepped on it within the last 60 s); waiting for the hold to end before the checkout is moved',
    ]);
    assert.equal(said.some((line) => /close|mc shot/u.test(line)), false, 'nobody is asked to close anything');
  });

  it('a live holder past ten minutes is waited for and said once a minute — elapsed time is never a refusal', async () => {
    for (const [kind, words] of [['busy', 'mc used it within the last 60 s'], ['kept', 'a kept browser stepped on it within the last 60 s']]) {
      const { result, calls, said } = await exercise({ held: { app: { instance_id: 'main-1', pid: 4242, hold: (now) => (now < 15 * 60_000 ? kind : null) } } }, {}, { alive: () => true });
      assert.equal(result.error, null, `${kind}: no refusal at ten minutes or after`);
      assert.deepEqual(result.suites.map((suite) => `${suite.name}:${suite.state}`), ['smoke:ok'], `${kind}: the suites ran once the hold ended`);
      assert.ok(calls.clock >= 15 * 60_000, `${kind}: waited past ten minutes on the injected clock`);
      const lines = said.filter((line) => /is held/u.test(line));
      assert.equal(lines.length, 15, `${kind}: said at the start and once a minute after, not on every poll`);
      assert.equal(lines[0], `mc: suites — the main server main-1 is held (${words}); waiting for the hold to end before the checkout is moved`);
      assert.match(lines[11], /, 11 min so far; waiting for the hold to end/u, `${kind}: the line after ten minutes still says it waits`);
      assert.equal(said.some((line) => /after 10 min of waiting|still held/u.test(line)), false, kind);
      assert.deepEqual(gitWhileHeld(calls), [`show ${MID}:.mc/test.json`], `${kind}: while held, the checkout was only read`);
    }
  });

  it('a holder whose process is gone and never released the hold is refused as stale state, at once and without a wait', async () => {
    const { result, calls } = await exercise({ held: { app: { instance_id: 'main-1', pid: 4242, hold: () => 'busy' } } }, {}, { alive: (pid) => pid !== 4242 });
    assert.match(result.error, /^stale state: the main server main-1 is held \(mc used it within the last 60 s\) by a process \(pid 4242\) that is gone and never released it/u);
    assert.deepEqual(result.suites, []);
    assert.deepEqual(calls.sleeps, [], 'nothing to wait for');
    assert.deepEqual(calls.git.map((call) => call.args.join(' ')), [`show ${MID}:.mc/test.json`], 'the shared checkout was only read');
    assert.deepEqual(calls.ensures, []);
  });

  it('the static service\'s main server is asked as well as the app\'s', async () => {
    const declared = { suites: [{ name: 'smoke' }], environments: { dev: { service: 'app', static_service: 'static' } } };
    const { result, calls, said } = await exercise({ declared, held: { static: { instance_id: 'static-9', hold: (now) => (now < 10_000 ? 'kept' : null) } } });
    assert.equal(result.error, null);
    assert.ok(said.some((line) => /the main server static-9 is held \(a kept browser stepped on it/u.test(line)));
    assert.ok(checkoutIndex(calls) > calls.order.lastIndexOf('hold'), 'the checkout moved after the hold ended');
  });

  it('no server running is no hold: nothing is asked of it and the checkout moves', async () => {
    const { result, calls } = await exercise({});
    assert.equal(result.error, null);
    assert.equal(calls.holds.length, 0);
    assert.ok(checkoutIndex(calls) > -1);
  });
});

describe('mc deploy — both tiers, and a server that leaves mid-run, stay on the pick', () => {
  const BOTH = {
    suites: [{ name: 'static-suite', server: 'static' }, { name: 'app-suite' }],
    environments: { dev: { service: 'app', static_service: 'static' } },
  };
  /** A runner that finds, before each suite after the first, its server gone — and asks for it back. */
  const leaving = (log = []) => async ({ declaration, revive }, resultOf) => {
    const results = [];
    const skipped = [];
    let broken = false;
    for (const [index, suite] of declaration.suites.entries()) {
      if (broken) { skipped.push(suite.name); continue; }
      if (index > 0) {
        const back = await revive(suite.server === 'static' ? 'static' : 'app');
        log.push({ suite: suite.name, ok: back.ok, error: back.error || null });
        if (!back.ok) { broken = true; results.push({ ...resultOf(suite.name), ok: false, unmeasured: true, status: 1 }); continue; }
      }
      results.push(resultOf(suite.name));
    }
    return { results, gone: [], skipped };
  };
  const exercise = async (fakeOptions) => {
    const fake = gateFake({ head: TIP, served: 'checkout', staticServed: 'checkout', origin: TIP, ...fakeOptions });
    const result = await exerciseApp({ sha: MID, env: {}, deps: fake.suites });
    return { result, fake, calls: fake.calls };
  };

  it('the checkout stays at the pick through the static ensure, the app ensure and a revive of each', async () => {
    const log = [];
    const declared = { suites: [{ name: 'static-suite', server: 'static' }, { name: 'app-suite' }, { name: 'static-again', server: 'static' }], environments: BOTH.environments };
    const { result, calls, fake } = await exercise({ declared, runner: leaving(log) });
    assert.equal(result.error, null);
    assert.deepEqual(calls.ensures.map((ensure) => [ensure.tier, ensure.pin, ensure.head]), [
      ['static', true, MID], ['app', true, MID], ['app', true, MID], ['static', true, MID],
    ], 'the static ensure, the app ensure, then each revive — all pinned, all at the pick');
    assert.equal(calls.follows, 0, 'followMain is not called');
    assert.equal(fake.checkout.head, MID);
    assert.deepEqual(log.map((entry) => entry.ok), [true, true]);
    assert.deepEqual(result.suites.map((suite) => suite.state), ['ok', 'ok', 'ok']);
  });

  it('an app server that comes back at another commit makes the rest cannot-run, the first included', async () => {
    const declared = { suites: [{ name: 'one' }, { name: 'two' }, { name: 'three' }], environments: { dev: { service: 'app' } } };
    const { result } = await exercise({ declared, runner: leaving(), revive: () => TIP });
    assert.deepEqual(result.suites.map((suite) => [suite.name, suite.state]), [['one', 'ok'], ['two', 'cannot-run'], ['three', 'cannot-run']]);
    assert.match(result.suites[2].tail, /never ran/u);
  });

  it('a static server that comes back at another commit makes the rest cannot-run', async () => {
    const log = [];
    const declared = { suites: [{ name: 'app-suite' }, { name: 'static-suite', server: 'static' }, { name: 'app-last' }], environments: BOTH.environments };
    const { result } = await exercise({ declared, runner: leaving(log), staticServed: (n) => (n === 0 ? MID : TIP) });
    assert.deepEqual(result.suites.map((suite) => [suite.name, suite.state]), [['app-suite', 'ok'], ['static-suite', 'cannot-run'], ['app-last', 'cannot-run']]);
    assert.match(log[0].error, /the static server serves 1a2b3c4, not 5b2d000/u);
  });

  it('a first ensure that follows main would move the checkout off the pick, and is caught', async () => {
    // An unpinned ensure fast-forwards the checkout, as `followMain` does; the served commit is then not the pick.
    const fake = gateFake({ head: TIP, served: 'checkout', origin: TIP });
    const loose = { ...fake.suites, ensureAppServer: (worktree, declared, options) => fake.suites.ensureAppServer(worktree, declared, { ...options, deps: { ...options.deps, pin: false } }) };
    const result = await exerciseApp({ sha: MID, env: {}, deps: loose });
    assert.match(result.error, /serves 1a2b3c4, not 5b2d000/u);
    assert.equal(fake.calls.follows, 1);
  });
});

describe('mc deploy — a suite that does not gate a deploy', () => {
  const WHY = 'red on the server against the live commit d1dda92 (2026-11-15); returns as a gate when green there twenty runs in a row';
  const declared = {
    suites: [{ name: 'smoke' }, { name: 'flaky', gate: false, gate_why: WHY }],
    environments: { dev: { service: 'app' } },
  };

  it('is not run, is named once with its reason, and is never a refusal — even when it would be red', async () => {
    const { code, out, spawned, calls, row } = await attempt([], { declared, outcomes: { flaky: 'red' } });
    assert.equal(code, 0);
    assert.equal(spawned.length, 1, 'the deploy went on');
    assert.deepEqual(calls.suites[0].names, ['smoke'], 'only the suites that gate were run');
    assert.match(out.stdout, /mc: suites — 1 declared, run against a local server of 1a2b3c4:/u);
    assert.match(out.stdout, /mc: suites — 1 more declared, not run: they do not gate a deploy \(gate: false on main's tip\):\nmc: {3}not a gate {2}flaky — red on the server against the live commit d1dda92/u);
    assert.equal(out.stdout.match(/not a gate {2}flaky/gu).length, 1, 'named once');
    assert.equal(row.suites, 'smoke:ok', 'the row keeps what ran');
    assert.equal(row.outcome, 'deployed');
  });

  it('a red gate suite beside it still refuses', async () => {
    const { code, spawned, out } = await attempt([], { declared, outcomes: { smoke: 'red' } });
    assert.equal(code, 1);
    assert.equal(spawned.length, 0);
    assert.match(out.out?.stderr ?? out.stderr, /suite smoke failed/u);
  });

  it('exerciseApp hands back the suites that gate, and the reason of each that does not', async () => {
    const fake = gateFake({ declared, head: MID, served: 'checkout' });
    const result = await exerciseApp({ sha: MID, env: {}, deps: fake.suites });
    assert.deepEqual(result.suites.map((suite) => suite.name), ['smoke']);
    assert.deepEqual(result.not_gate, [{ name: 'flaky', why: WHY }]);
  });
});

describe('mc deploy — which suites gate is main\'s tip\'s, not the shipped commit\'s', () => {
  const TIP_WHY = 'measures wall-clock time; the server\'s load decides its verdict (memoro #15421)';
  const env = { dev: { service: 'app' } };
  /** The `.mc/test.json` main's tip holds, as `git show origin/main:.mc/test.json` prints it. */
  const tipText = (suites) => JSON.stringify({
    schema_version: 1, environments: env, suites: suites.map((suite) => ({ argv: ['node', `${suite.name}.js`], ...suite })),
  });
  // The shipped commit (an older green pick) still makes msr-performance a gate.
  const shipped = { suites: [{ name: 'smoke' }, { name: 'msr-performance' }], environments: env };
  const tipSaysNotGate = { 'origin/main': tipText([{ name: 'smoke' }, { name: 'msr-performance', gate: false, gate_why: TIP_WHY }]) };

  it('a suite the tip declares gate: false is not run and does not refuse, though the shipped commit makes it a gate', async () => {
    const { code, out, spawned, calls, row } = await attempt([], { declared: shipped, shown: tipSaysNotGate, outcomes: { 'msr-performance': 'red' } });
    assert.equal(code, 0);
    assert.equal(spawned.length, 1, 'the deploy went on');
    assert.deepEqual(calls.suites[0].names, ['smoke'], 'only the tip\'s gates were run');
    assert.match(out.stdout, /not a gate {2}msr-performance — measures wall-clock time; the server's load decides its verdict/u, 'named with the tip\'s reason');
    assert.equal(row.suites, 'smoke:ok');
    assert.ok(calls.git.some((call) => call.args.join(' ') === 'show origin/main:.mc/test.json'), 'the gate set was read from main\'s tip');
  });

  it('the suites that run are the shipped commit\'s own: its argv, not the tip\'s', async () => {
    const shippedArgv = { suites: [{ name: 'smoke', argv: ['node', 'old-smoke.js'] }], environments: env };
    const fake = gateFake({ declared: shippedArgv, head: MID, served: 'checkout', shown: { 'origin/main': tipText([{ name: 'smoke', argv: ['node', 'new-smoke.js'] }]) } });
    let ran = null;
    const runSuites = async (options) => { ran = options.declaration.suites; return { results: [], gone: [], skipped: [] }; };
    await exerciseApp({ sha: MID, env: {}, deps: { ...fake.suites, runSuites } });
    assert.deepEqual(ran.map((suite) => suite.argv), [['node', 'old-smoke.js']]);
  });

  it('a tip gate the shipped commit does not have is named "not in this commit" and does not refuse', async () => {
    const shown = { 'origin/main': tipText([{ name: 'smoke' }, { name: 'msr-performance' }, { name: 'new-journey' }]) };
    const { code, out, spawned, calls } = await attempt([], { declared: shipped, shown });
    assert.equal(code, 0);
    assert.equal(spawned.length, 1, 'the deploy went on');
    assert.deepEqual(calls.suites[0].names, ['smoke', 'msr-performance']);
    assert.match(out.stdout, /mc: suites — 1 gate on main's tip not run: not in this commit:\nmc: {3}not in this commit {2}new-journey/u);
  });

  it('a suite of the shipped commit the tip does not declare is not run, and is named', async () => {
    const shown = { 'origin/main': tipText([{ name: 'smoke' }]) };
    const fake = gateFake({ declared: shipped, head: MID, served: 'checkout', shown, outcomes: { 'msr-performance': 'red' } });
    const result = await exerciseApp({ sha: MID, env: {}, deps: fake.suites });
    assert.deepEqual(result.suites.map((suite) => suite.name), ['smoke']);
    assert.deepEqual(result.not_on_tip, ['msr-performance']);
    assert.deepEqual(result.not_in_commit, []);
  });

  it('a tip whose declaration cannot be read refuses as cannot-run, and the shipped commit\'s is not asked in its place', async () => {
    const fake = gateFake({ declared: shipped, head: MID, served: 'checkout', shown: { 'origin/main': '{ not json' } });
    const result = await exerciseApp({ sha: MID, env: {}, deps: fake.suites });
    assert.match(result.error, /origin\/main:\.mc\/test\.json/u);
    assert.deepEqual(result.suites, []);
    assert.equal(fake.calls.suites.length, 0, 'no suite ran');
  });

  it('gateSet: the tip names the gates, the shipped commit gives the suites', () => {
    const tip = { suites: [{ name: 'a' }, { name: 'b', gate: false, gate_why: 'slow' }, { name: 'c' }] };
    const commit = { suites: [{ name: 'd', argv: ['d'] }, { name: 'b', argv: ['b'] }, { name: 'a', argv: ['a'], gate: false, gate_why: 'old' }] };
    assert.deepEqual(gateSet({ tip, shipped: commit }), {
      gating: [{ name: 'a', argv: ['a'], gate: false, gate_why: 'old' }],
      notGate: [{ name: 'b', why: 'slow' }],
      notInCommit: ['c'],
      notOnTip: ['d'],
    });
  });
});

describe('mc deploy — the deployer puts mc\'s own worktree at the pick, and nothing else', () => {
  const OWN = deployWorktreePath(process.env);
  const FOREIGN = MAIN_WT;

  /** One `ship` of MID, with the worktree at `head` and git as `options` say. */
  async function shipping({ head = TIP, worktree = OWN, own = true, dirty = [], behind = 0, ...gitOptions } = {}) {
    const git = walkingGit({ head, state: { [worktree]: { dirty, ahead: 0, behind } }, ...gitOptions });
    const spawned = [];
    const { out, stdout, stderr } = io();
    const key = { started: '2026-11-15T10:00:00.000Z', sha: MID };
    const d = {
      ...deps({ git }),
      stdout,
      stderr,
      runningRound: () => null,
      readMerger: () => null,
      spawnDeploy: async (options) => { spawned.push(options); return { code: 0 }; },
    };
    recordStart({ sha: MID, holder: 'test', pid: '', started: key.started, gate: {} }, d.env);
    const code = await ship({ key, sha: MID, worktree, own, root: work }, d);
    return { code, git, out, spawned, row: lastAttempt({ MC_WORK_ROOT: work }) };
  }
  const calls = (git, verb) => git.calls.filter((call) => call.args[0] === verb);

  it('a worktree behind the pick is fast-forwarded to it, by sha', async () => {
    const { code, git, spawned, out } = await shipping({
      head: LOW, behind: 1, ancestors: (older, newer) => !(older === MID && newer === LOW),
    });
    assert.equal(code, 0);
    assert.deepEqual(calls(git, 'merge').map((call) => call.args), [['merge', '--ff-only', MID]]);
    assert.deepEqual(calls(git, 'reset'), []);
    assert.equal(spawned[0].sha, MID);
    assert.match(out.stdout, /fast-forwarded main in .* to 5b2d000/u);
  });

  it('mc\'s own worktree at main\'s tip is put back to the pick with reset --keep, and the script runs there at the pick', async () => {
    const { code, git, spawned, out, row } = await shipping({ head: TIP });
    assert.equal(code, 0);
    assert.deepEqual(calls(git, 'reset'), [{ cwd: OWN, args: ['reset', '--keep', MID] }]);
    assert.equal(spawned.length, 1);
    assert.deepEqual([spawned[0].sha, spawned[0].cwd], [MID, OWN]);
    assert.match(out.stdout, /moved main in .* to 5b2d000/u);
    assert.equal(git.head(), MID);
    assert.equal(row.sha, MID);
  });

  it('untracked files do not stop the reset: they are removed after it, as after a fast-forward', async () => {
    const { code, git } = await shipping({ head: TIP, dirty: ['?? artifacts/'] });
    assert.equal(code, 0);
    assert.equal(calls(git, 'reset').length, 1);
  });

  it('a worktree that is not mc\'s own is never reset: the commit that stood is named and nothing ships', async () => {
    const { code, git, spawned, row, out } = await shipping({ head: TIP, worktree: FOREIGN, own: false });
    assert.equal(code, 1);
    assert.deepEqual(calls(git, 'reset'), [], 'somebody else\'s checkout is not moved');
    assert.deepEqual(calls(git, 'merge'), []);
    assert.equal(spawned.length, 0, 'the script was not started');
    assert.deepEqual([row.outcome, row.stopped_at, row.sha], ['failed', 'moved', TIP]);
    assert.match(out.stderr, /main in .* stands on 1a2b3c4, not 5b2d000/u);
  });

  it('a HEAD origin/main does not contain is not reset away', async () => {
    const { code, git, spawned, row } = await shipping({ head: TIP, ancestors: (older, newer) => newer !== 'origin/main' });
    assert.equal(code, 1);
    assert.deepEqual(calls(git, 'reset'), []);
    assert.equal(spawned.length, 0);
    assert.equal(row.stopped_at, 'moved');
  });

  it('a tracked change is never reset over, however keep-safe git says it is', async () => {
    const { code, git, spawned, row } = await shipping({ head: TIP, dirty: [' M src/app.js'] });
    assert.equal(code, 1);
    assert.deepEqual(calls(git, 'reset'), []);
    assert.equal(spawned.length, 0);
    assert.equal(row.stopped_at, 'moved');
  });

  it('a worktree whose state git cannot read is not reset', async () => {
    const { code, git, spawned } = await shipping({ head: TIP, fails: ['status'] });
    assert.equal(code, 1);
    assert.deepEqual(calls(git, 'reset'), []);
    assert.equal(spawned.length, 0);
  });

  it('a reset git refuses stops the deploy at the fast-forward, and says which commit', async () => {
    const { code, spawned, row, out } = await shipping({ head: TIP, fails: ['reset'] });
    assert.equal(code, 1);
    assert.equal(spawned.length, 0);
    assert.deepEqual([row.outcome, row.stopped_at], ['failed', 'fast-forward']);
    assert.match(out.stderr, /git reset --keep 5b2d000 failed in .* — nothing was deployed/u);
  });

  it('the script is always started with the remote preflight skipped: the reading and the gate of mc deploy, not the script, chose the commit', async () => {
    let seen = null;
    const { stdout, stderr } = io();
    await spawnDeployDefault({
      cwd: OWN,
      env: { PATH: process.env.PATH },
      stdout,
      stderr,
      spawnProcess: (command, args, options) => {
        seen = options.env;
        return spawn('sh', ['-c', 'exit 0'], { stdio: 'ignore' });
      },
    });
    assert.equal(seen.MEMORO_DEPLOY_SKIP_REMOTE_PREFLIGHT, '1');
    assert.equal(seen.PATH, process.env.PATH, 'the rest of the environment is handed on');
  });
});

describe('mc deploy — through the verb: the older green commit is prepared and shipped', () => {
  const OWN = deployWorktreePath(process.env);
  const own = (extra = {}) => walkingGit({
    chain: [TIP, MID, LOW], counts: COUNTS, worktrees: worktreeList(OWN), state: { [OWN]: { dirty: [], ahead: 0, behind: 0 } }, ...extra,
  });
  const GATED = { head: TIP, served: 'checkout' };

  it('a red tip with a green commit behind it: no full run starts, the one line names the green commit, and it ships', async () => {
    const git = own();
    const { code, out, started, spawned, calls, row, checkout } = await attempt([], { extra: { git }, runs: [redRun(TIP), greenRun(MID)], ...GATED });
    assert.equal(code, 0);
    assert.equal(calls.fullRun.length, 0, 'no full run was started: the older commit has one');
    assert.equal(started.length, 1);
    assert.match(out.stdout, /mc: deploying 5b2d000 to production in its own process/u);
    assert.match(out.stdout, /mc: 1 commit behind main's tip 1a2b3c4 — its full run is RED \(2\): tests\/lib\/money\.test\.js, command:lint/u);
    assert.match(out.stdout, /mc: full run — 5b2d000 measured whole: green/u);
    assert.equal(spawned.length, 1);
    assert.deepEqual([spawned[0].sha, spawned[0].cwd], [MID, OWN], 'the script runs at the pick, in mc\'s own worktree');
    assert.equal(row.sha, MID, 'the row names what shipped, not what origin/main says');
    assert.equal(row.outcome, 'deployed');
    assert.deepEqual(git.calls.filter((call) => call.args[0] === 'reset').map((call) => call.args), [['reset', '--keep', MID]]);
    assert.equal(checkout.head, MID, 'the suites were run against the pick');
    assert.equal(calls.suites.length, 1);
  });

  it('--accept-red ships the tip itself, gated, with every red listed, and names the green commit it passes over', async () => {
    const git = own();
    const { code, out, started, spawned, calls, row } = await attempt(['--accept-red', 'known'], {
      extra: { git }, runs: [redRun(TIP), greenRun(MID)], ...GATED, served: 'checkout',
    });
    assert.equal(code, 0);
    assert.equal(started.length, 1);
    assert.match(out.stdout, /mc: deploying 1a2b3c4 to production, accepting red \(known\) in its own process/u);
    assert.match(out.stdout, /mc: --accept-red ships main's tip 1a2b3c4; without it 5b2d000, 1 commit behind the tip, would ship/u);
    assert.match(out.stdout, /accepting 1 red:/u);
    assert.match(out.stdout, /tests\/lib\/money\.test\.js/u);
    assert.match(out.stdout, /command:lint/u);
    assert.equal(calls.fullRun.length, 0);
    assert.equal(calls.suites.length, 1, 'the tip was gated: its suites ran');
    assert.equal(spawned[0].sha, TIP);
    assert.equal(row.sha, TIP);
    assert.equal(row.accepted_red, 'known');
  });

  it('a green tip ships the tip, and says nothing of the others', async () => {
    const git = own();
    const { code, out, started, spawned, row } = await attempt([], { extra: { git }, runs: [greenRun(TIP), greenRun(MID)], ...GATED });
    assert.equal(code, 0);
    assert.equal(started.length, 1);
    assert.match(out.stdout, /mc: deploying 1a2b3c4 to production in its own process/u);
    assert.doesNotMatch(out.stdout, /behind main's tip|without it|has a green full run/u);
    assert.equal(spawned[0].sha, TIP);
    assert.equal(row.sha, TIP);
    assert.deepEqual(git.calls.filter((call) => call.args[0] === 'reset'), []);
  });

  it('with no green commit after the live one the tip is prepared as it is, and its red refuses', async () => {
    const { code, out, spawned, calls } = await attempt([], { extra: { git: own() }, runs: [redRun(TIP), stalledRun(MID)], ...GATED });
    assert.equal(code, 1);
    assert.equal(spawned.length, 0);
    assert.equal(calls.fullRun.length, 0, 'the tip has a full run: it is red');
    assert.match(out.stdout, /mc: no commit after the live one 9f8e7d6 has a green full run — the tip is prepared as it is/u);
  });
});

describe('mc deploy — production never moves backwards', () => {
  const chain = [TIP, MID, LOW];
  const walk = (extra = {}) => walkingGit({ chain, counts: COUNTS, worktrees: worktreeList(deployWorktreePath(process.env)), ...extra });

  it('the live commit is the last row\'s live_commit, which may be ahead of the sha it shipped', async () => {
    const lastRow = { sha: LOW, live_commit: MID, live_build: '900', ended: '2026-11-14T10:00:00Z' };
    const git = fakeGit({ counts: COUNTS, chain: (range) => (range === `${MID}..${TIP}` ? [TIP] : range === `${LOW}..${TIP}` ? [TIP, MID] : null) });
    const plan = await planOf({ git, runs: [redRun(TIP), greenRun(MID)], lastDeploy: () => lastRow });
    assert.deepEqual([plan.last.sha, plan.live, plan.last.build], [MID, MID, '900']);
    assert.equal(plan.backwards, null);
    assert.equal(plan.sha, TIP, 'the commit already live is no candidate, and the tip has no green one before it');
    assert.equal(plan.pick.green, null);
    assert.ok(git.calls.some((call) => call.args.join(' ') === `rev-list --first-parent ${MID}..${TIP}`));
  });

  it('a live_commit verified as <sha>-dirty is that sha: a pinned tree does not hide the commit it was built from', async () => {
    const git = fakeGit({ counts: COUNTS, chain: (range) => (range === `${MID}..${TIP}` ? [TIP] : null) });
    const plan = await planOf({ git, runs: [greenRun(TIP)], lastDeploy: () => ({ sha: MID, live_commit: `${MID}-dirty`, live_build: '900', ended: '2026-11-14T10:00:00Z' }) });
    assert.deepEqual([plan.last.sha, plan.live, plan.backwards], [MID, MID, null]);
    assert.equal(plan.sha, TIP);
  });

  it('a row that verified nothing has no live_commit, and its sha is what is live', async () => {
    const git = fakeGit({ counts: COUNTS, chain: (range) => (range === `${MID}..${TIP}` ? [TIP] : null) });
    const plan = await planOf({ git, runs: [greenRun(TIP)], lastDeploy: () => ({ sha: MID, live_commit: '', ended: '2026-11-14T10:00:00Z' }) });
    assert.deepEqual([plan.live, plan.backwards], [MID, null]);
    assert.equal(plan.sha, TIP);
  });

  for (const accept of [[], ['--accept-red', 'known']]) {
    const how = accept.length ? 'under --accept-red too' : 'with a green tip';
    it(`the tip is live: nothing newer can ship, nothing is prepared or started — ${how}`, async () => {
      const { code, out, spawned, started, calls, row } = await attempt(accept, {
        extra: { git: walk({ chain: () => [] }), fetchVersion: async () => ({ commit: TIP, build: 900, build_time: '2026-11-14T10:00:00Z' }) },
        runs: [accept.length ? redRun(TIP) : greenRun(TIP)],
      });
      assert.equal(code, 1);
      assert.deepEqual([spawned.length, started.length, calls.fullRun.length, calls.suites.length], [0, 0, 0, 0]);
      assert.deepEqual(readPreparation(work), null, 'no preparation was started');
      assert.equal(row.outcome, 'refused');
      assert.match(row.note, /the live commit 1a2b3c4 is main's tip — nothing newer can ship/u);
      assert.match(out.stderr, /nothing newer can ship — nothing was deployed/u);
    });

    it(`a tip that does not descend from the live commit is refused, naming the live commit — ${how}`, async () => {
      const git = walk({ ancestors: (older, newer) => !(older === LIVE && newer === TIP) });
      const { code, spawned, started, calls, row, out } = await attempt(accept, { extra: { git }, runs: [accept.length ? redRun(TIP) : greenRun(TIP), greenRun(MID)] });
      assert.equal(code, 1);
      assert.deepEqual([spawned.length, started.length, calls.fullRun.length, calls.suites.length], [0, 0, 0, 0]);
      assert.equal(row.outcome, 'refused');
      assert.match(row.note, /main's tip 1a2b3c4 does not descend from the live commit 9f8e7d6 .* nothing newer can ship/u);
      assert.match(out.stderr, /nothing was deployed/u);
    });
  }

  it('--dry-run reads the refusal out and deploys nothing', async () => {
    const git = walk({ chain: () => [] });
    const { code, out, spawned } = await attempt(['--dry-run'], {
      extra: { git, fetchVersion: async () => ({ commit: TIP, build: 900 }) }, runs: [greenRun(TIP)],
    });
    assert.equal(code, 0);
    assert.equal(spawned.length, 0);
    assert.match(out.stdout, /the live commit 1a2b3c4 is main's tip — nothing newer can ship/u);
    assert.match(out.stdout, /mc: --dry-run — nothing would be deployed/u);
  });

  it('a live commit this checkout does not have ships nothing: nothing newer than it can be told', async () => {
    const git = walk({ unknown: [LIVE] });
    const { code, spawned, row } = await attempt([], { extra: { git }, runs: [greenRun(TIP)] });
    assert.equal(code, 1);
    assert.equal(spawned.length, 0);
    assert.match(row.note, /9f8e7d6 is not a commit this checkout has/u);
  });

  it('a deploy that landed between the gate\'s end and the admission refuses a pick that no longer comes after what is live', async () => {
    let landed = false;
    const { lock, raced } = lockWithRace(() => { landed = true; });
    const git = walk({ ancestors: (older, newer) => !(older === TIP && newer === MID) });
    const { code, spawned, row, out } = await attempt([], {
      extra: {
        git,
        lock,
        lastDeploy: () => (landed ? { sha: TIP, live_commit: TIP, ended: '2026-11-15T09:00:00Z' } : null),
      },
      runs: [redRun(TIP), greenRun(MID)],
      head: TIP,
      served: 'checkout',
    });
    assert.equal(raced.ran, 1, 'the deploy landed at the admission');
    assert.equal(code, 1);
    assert.equal(spawned.length, 0, 'the script was not started');
    assert.equal(row.outcome, 'refused');
    assert.match(row.note, /1a2b3c4 is live now and 5b2d000 does not come after it — nothing newer can ship/u);
    assert.match(out.stderr, /nothing was deployed/u);
  });

  it('the same recheck lets a pick through that does come after the standing row', async () => {
    let landed = false;
    const { lock, raced } = lockWithRace(() => { landed = true; });
    const { code, spawned, row } = await attempt([], {
      extra: {
        git: walk(),
        lock,
        lastDeploy: () => (landed ? { sha: LOW, live_commit: LOW, ended: '2026-11-15T09:00:00Z' } : null),
      },
      runs: [redRun(TIP), greenRun(MID)],
      head: TIP,
      served: 'checkout',
    });
    assert.equal(raced.ran, 1, 'the deploy landed at the admission');
    assert.equal(code, 0);
    assert.equal(spawned.length, 1);
    assert.equal(row.sha, MID);
  });
});

// ---------------------------------------------------------------------------
// The take-back floor (goal red-release-taken-back, D7): a commit a take-back row names, and
// every commit before it, is no pick — a green run does not bring it back, and --accept-red
// does not either. The next green commit after it ships as before.
// ---------------------------------------------------------------------------

describe('mc deploy — the take-back floor', () => {
  const chain = [TIP, MID, LOW];
  // MID was taken back: LOW comes before it, TIP comes after it.
  const beforeMid = (older, newer) => !(older === TIP && newer === MID);
  const walk = (extra = {}) => walkingGit({
    chain, counts: COUNTS, worktrees: worktreeList(deployWorktreePath(process.env)), ancestors: beforeMid, ...extra,
  });

  it('pickCommit passes a commit the floor covers over with state taken-back, and the next green one ships', () => {
    const found = pickCommit({
      chain, live: LIVE, runs: [greenRun(TIP), greenRun(MID), greenRun(LOW)], takenBack: (sha) => sha === TIP || sha === MID,
    });
    assert.equal(found.pick, LOW);
    assert.deepEqual(found.passed.map((p) => [p.sha, p.state]), [[TIP, 'taken-back'], [MID, 'taken-back']]);
  });

  it('a green full run does not bring a taken-back commit back: nothing is picked', () => {
    const found = pickCommit({ chain, live: LIVE, runs: [greenRun(TIP), greenRun(MID), greenRun(LOW)], takenBack: () => true });
    assert.equal(found.pick, null);
    assert.equal(found.tip, TIP);
    assert.deepEqual(found.passed.map((p) => p.state), ['taken-back', 'taken-back', 'taken-back']);
  });

  it('without a floor the pick is as it was (the default covers nothing)', () => {
    assert.equal(pickCommit({ chain, live: LIVE, runs: [greenRun(TIP)] }).pick, TIP);
  });

  it('the plan: a tip the floor covers is taken_back, with the reason, and nothing is picked', async () => {
    const plan = await planOf({ runs: [greenRun(TIP)], takenBack: () => [TIP] });
    assert.equal(plan.sha, TIP);
    assert.match(plan.taken_back, /main's tip 1a2b3c4 is a commit that was taken back from production after its check was red.* also with --accept-red/u);
    assert.equal(plan.pick.green, null);
  });

  it('the plan: a tip after the taken-back commit is not covered, and a green tip ships', async () => {
    const plan = await planOf({ git: walk(), runs: [greenRun(TIP)], takenBack: () => [MID] });
    assert.equal(plan.taken_back, null);
    assert.equal(plan.sha, TIP);
  });

  it('the plan: a red tip after the taken-back commit with only covered commits behind it has no pick, and no take-back reason either', async () => {
    const plan = await planOf({ git: walk(), runs: [redRun(TIP), greenRun(MID), greenRun(LOW)], takenBack: () => [MID] });
    assert.equal(plan.taken_back, null);
    assert.equal(plan.pick.green, null, 'MID and LOW are covered, TIP is red');
    assert.equal(plan.sha, TIP);
  });

  it('the plan: a commit that comes before the taken-back one is named as such', async () => {
    const plan = await planOf({
      git: fakeGit({ sha: LOW, chain: [LOW], counts: COUNTS }), runs: [greenRun(LOW)], takenBack: () => [MID],
    });
    assert.match(plan.taken_back, /comes before 5b2d000, a commit that was taken back from production/u);
  });

  it('a commit this checkout does not have is no floor it can apply', () => {
    const floor = takenBackFloor({ path: PATH, git: fakeGit({ unknown: [MID] }), shas: [MID] });
    assert.equal(floor.covers(TIP), false);
  });

  for (const accept of [[], ['--accept-red', 'known']]) {
    const how = accept.length ? 'under --accept-red too' : 'with a green tip';
    it(`a tip that was taken back is refused with code taken-back, nothing is prepared or started, no deploy mend — ${how}`, async () => {
      const queued = [];
      const { code, out, spawned, started, calls, row } = await attempt(accept, {
        extra: { git: walk({ chain: [TIP] }), takenBack: () => [TIP], queueRepair: (input) => { queued.push(input); } },
        runs: [accept.length ? redRun(TIP) : greenRun(TIP)],
      });
      assert.equal(code, 1);
      assert.deepEqual([spawned.length, started.length, calls.fullRun.length, calls.suites.length], [0, 0, 0, 0]);
      assert.deepEqual(readPreparation(work), null, 'no preparation was started');
      assert.equal(row.outcome, 'refused');
      assert.match(row.note, /1a2b3c4 is a commit that was taken back from production/u);
      assert.match(out.stderr, /taken back from production .* nothing was deployed/u);
      assert.deepEqual(queued, [], 'a decision, not a fault: no deploy mend');
    });
  }

  it('a green commit after the taken-back one ships as before', async () => {
    const { code, spawned, row } = await attempt([], {
      extra: { git: walk(), takenBack: () => [MID] }, runs: [greenRun(TIP), greenRun(MID)], head: TIP, served: 'checkout',
    });
    assert.equal(code, 0);
    assert.equal(spawned.length, 1);
    assert.equal(row.sha, TIP);
  });

  it('--dry-run says the tip was taken back and writes nothing', async () => {
    const { code, out, spawned, row } = await attempt(['--dry-run'], {
      extra: { git: walk({ chain: [TIP] }), takenBack: () => [TIP] }, runs: [greenRun(TIP)],
    });
    assert.equal(code, 0);
    assert.equal(spawned.length, 0);
    assert.match(out.stdout, /a commit that was taken back from production/u);
    assert.match(out.stdout, /mc: --dry-run — nothing would be deployed/u);
    assert.equal(row, null, 'no row');
  });

  it('a take-back that landed between the reading and the admission refuses the pick', async () => {
    let landed = false;
    const { lock, raced } = lockWithRace(() => { landed = true; });
    const { code, spawned, row, out } = await attempt([], {
      extra: { git: walk({ chain: [TIP] }), lock, takenBack: () => (landed ? [TIP] : []) },
      runs: [greenRun(TIP)], head: TIP, served: 'checkout',
    });
    assert.equal(raced.ran, 1, 'the take-back landed at the admission');
    assert.equal(code, 1);
    assert.equal(spawned.length, 0);
    assert.equal(row.outcome, 'refused');
    assert.match(row.note, /1a2b3c4 is a commit that was taken back from production; nothing ships/u);
    assert.match(out.stderr, /nothing was deployed/u);
  });
});

describe('mc deploy — a preparation is reused only while the history still says what it recorded', () => {
  it('a full run written since — a red where it read green — makes it a measurement of an older state: prepared again, and refused on the red', async () => {
    const runs = [fullRunOf(SHA)];
    const fake = gateFake({ runs });
    const { state, extra } = detachedPreparer(fake);
    const started = [];
    const startDeployer = (job, d) => { started.push(job); return { pid: process.pid, inline: () => ship(job, d) }; };
    const first = io();
    const one = await run([], {
      ...deps({ ...extra, startDeployer, sleep: async () => { await state.pending(); } }),
      stdout: first.stdout,
      stderr: first.stderr,
    });
    assert.equal(one, 0, first.out.stderr);
    assert.equal(state.starts, 1);
    assert.equal(readPreparation(work).result.full.state, 'green');

    // The same commit's run is judged red afterwards (the nightly measured it again).
    runs.push(RED_RUN());
    const second = io();
    const two = await run([], {
      ...deps({ ...extra, startDeployer, sleep: async () => { await state.pending(); } }),
      stdout: second.stdout,
      stderr: second.stderr,
    });
    assert.match(second.out.stdout, /mc: the preparation of 1a2b3c4 read the full run as green, the history says red now — preparing again/u);
    assert.equal(state.starts, 2, 'it was prepared again, not reused');
    assert.equal(two, 1, 'and the red refuses');
    assert.equal(started.length, 1, 'no second deployer: the red refused');
  });

  it('while the history says what it recorded, it is reused', async () => {
    const fake = gateFake({ runs: [fullRunOf(SHA)] });
    const { state, extra } = detachedPreparer(fake);
    for (let round = 0; round < 2; round += 1) {
      const { stdout, stderr } = io();
      await run([], { ...deps({ ...extra, sleep: async () => { await state.pending(); } }), stdout, stderr });
    }
    assert.equal(state.starts, 1);
  });
});

describe('mc deploy — every red name is listed, never a few', () => {
  it('an --accept-red of a tip with six reds lists all six, where the reading and the suites\' exercise do', async () => {
    const git = walkingGit({ chain: [TIP, MID], counts: COUNTS });
    const { code, out } = await attempt(['--accept-red', 'known'], {
      extra: { git }, runs: [redRun(TIP, SIX_RED), greenRun(MID)], head: TIP, served: 'checkout',
    });
    assert.equal(code, 0);
    assert.match(out.stdout, /the full run of 1a2b3c4 is red \(6\)/u);
    const listed = out.stdout.split('\n').filter((line) => line.includes('red tests:'));
    assert.equal(listed.length, 1);
    for (const name of SIX_RED) assert.ok(listed[0].includes(name), `${name} is in the red tests line`);
  });

  it('a passed-over tip with six reds names six', async () => {
    const git = walkingGit({ chain: [TIP, MID], counts: COUNTS, worktrees: worktreeList(deployWorktreePath(process.env)) });
    const { out } = await attempt(['--dry-run'], { extra: { git }, runs: [redRun(TIP, SIX_RED), greenRun(MID)] });
    const said = out.stdout.split('\n').find((line) => line.includes('its full run is RED'));
    for (const name of SIX_RED) assert.ok(said.includes(name), `${name} is named`);
  });
});

// ---------------------------------------------------------------------------
// The own route (goal deploy-serves-its-own-checkout): where mc's own deploy worktree holds main,
// the suites run in it, placed at the pick, under its one holder — and the shared checkout is
// never read, moved, waited for or served.
// ---------------------------------------------------------------------------

describe('mc deploy — the own route: the suites run in the deploy worktree, at the pick', () => {
  let home;
  let env;
  let OWN;
  let clock;
  let slept;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'mc-deploy-home-'));
    env = { MC_HOME: home, MC_WORK_ROOT: work };
    OWN = deployWorktreePath(env);
    clock = Date.parse('2026-11-15T10:00:00.000Z');
    slept = [];
  });
  const BOTH = { suites: [{ name: 'static-suite', server: 'static' }, { name: 'app-suite' }], environments: { dev: { service: 'app', static_service: 'static' } } };
  /** A runner that finds, before each suite after the first, its server gone — and asks for it back. */
  const leaving = () => async ({ declaration, revive }, resultOf) => {
    const results = [];
    const skipped = [];
    let broken = false;
    for (const [index, suite] of declaration.suites.entries()) {
      if (broken) { skipped.push(suite.name); continue; }
      if (index > 0) {
        const back = await revive(suite.server === 'static' ? 'static' : 'app');
        if (!back.ok) { broken = true; results.push({ ...resultOf(suite.name), ok: false, unmeasured: true, status: 1 }); continue; }
      }
      results.push(resultOf(suite.name));
    }
    return { results, gone: [], skipped };
  };
  /** The exercise of MID in mc's own worktree, the clock and the sleep the test's own. */
  const exercise = async (fakeOptions = {}, { swap = {}, alive = () => false } = {}) => {
    const fake = gateFake({ head: TIP, served: 'checkout', staticServed: 'checkout', ...fakeOptions });
    const said = [];
    const deps = {
      ...fake.suites,
      now: () => clock,
      sleep: async (ms) => { slept.push({ ms, placed: fake.calls.placed.length }); clock += ms; await swap.onSleep?.(slept.length, clock); },
      alive,
      ...(typeof swap.deps === 'function' ? swap.deps(fake) : swap.deps),
    };
    const result = await exerciseApp({ sha: MID, env, own: true, say: (line) => said.push(line), deps });
    return { result, fake, calls: fake.calls, said };
  };
  const holdBy = (pid, verb = 'language', started = new Date(clock).toISOString()) => {
    mkdirSync(dirname(holderPath(env)), { recursive: true });
    writeFileSync(holderPath(env), JSON.stringify({ pid, verb, started, token: 'someone-elses' }));
  };

  it('the worktree is placed at the pick before any ensure, and every ensure and revive is given it, never the shared checkout', async () => {
    const { result, calls } = await exercise({ declared: BOTH, runner: leaving() });
    assert.equal(result.error, null);
    assert.deepEqual(calls.placed, [{ worktree: OWN, sha: MID }]);
    assert.deepEqual(calls.ensures.map((ensure) => [ensure.tier, ensure.head]), [
      ['static', MID], ['app', MID], ['app', MID],
    ], 'the static ensure, the app ensure and the revive of the app server — all after the placing');
    assert.deepEqual([...new Set(calls.ensuredIn)], [OWN]);
    assert.equal(calls.follows, 0);
    assert.deepEqual(calls.ensures.map((ensure) => ensure.pin), [false, false, false], 'the pin belongs to the shared checkout\'s route');
    assert.deepEqual(calls.suites.map((suite) => suite.worktree), [OWN]);
    assert.deepEqual(result.suites.map((suite) => suite.state), ['ok', 'ok']);
  });

  it('a worktree already at the pick is not moved, and is still the one the servers are given', async () => {
    const { result, calls, said } = await exercise({ head: MID });
    assert.equal(result.error, null);
    assert.deepEqual(calls.ensuredIn, [OWN]);
    assert.equal(said.some((line) => /stands at 5b2d000 now/u.test(line)), false);
  });

  it('a server that serves another commit than the pick makes the suites cannot-run', async () => {
    const { result, calls } = await exercise({ served: TIP });
    assert.match(result.error, /the app server serves 1a2b3c4, not 5b2d000 that would ship/u);
    assert.deepEqual(result.suites, []);
    assert.equal(calls.suites.length, 0);
  });

  it('a static server at another commit makes the app suites cannot-run, before the app server is started', async () => {
    const { result, calls } = await exercise({ declared: BOTH, staticServed: TIP });
    assert.match(result.error, /the static server serves 1a2b3c4, not 5b2d000/u);
    assert.deepEqual(calls.ensures.map((ensure) => ensure.tier), ['static']);
    assert.equal(calls.suites.length, 0);
  });

  it('a server brought back at another commit makes the rest cannot-run, the first included', async () => {
    const declared = { suites: [{ name: 'one' }, { name: 'two' }, { name: 'three' }], environments: { dev: { service: 'app' } } };
    const { result } = await exercise({ declared, runner: leaving(), revive: () => TIP });
    assert.deepEqual(result.suites.map((suite) => [suite.name, suite.state]), [['one', 'ok'], ['two', 'cannot-run'], ['three', 'cannot-run']]);
    assert.match(result.suites[2].tail, /never ran/u);
  });

  it('no git call, no read of the head and no ensure touches the shared checkout — dirty, on another branch or held', async () => {
    const reads = [];
    const trap = (name) => () => { reads.push(name); throw new Error(`the shared checkout was asked: ${name}`); };
    const { result, calls } = await exercise({
      dirtyNow: [' M src/app.js'], branch: 'language-content-open-decisions', contained: false,
      held: { app: { instance_id: 'main-1', hold: 'busy' }, static: { instance_id: 'main-2', hold: 'kept' } },
    }, { swap: { deps: { sharedWorktree: trap('sharedWorktree'), dirty: trap('dirty'), mainHold: trap('mainHold'), servingWorktree: trap('servingWorktree') } } });
    assert.equal(result.error, null);
    assert.deepEqual(reads, []);
    const shared = '/tmp/does-not-exist/shared/memoro';
    assert.deepEqual(calls.git.filter((call) => call.worktree === shared), []);
    assert.deepEqual(calls.ensuredIn.filter((worktree) => worktree === shared), []);
    assert.deepEqual(calls.holds, []);
    assert.deepEqual(calls.sleeps, [], 'no hold was waited out');
  });

  it('through the verb: the shared checkout is read by nobody, the worktree is the one served', async () => {
    const git = walkingGit({ worktrees: worktreeList(OWN), state: { [OWN]: { dirty: [], ahead: 0, behind: 0 } } });
    const reads = [];
    const trap = (name) => () => { reads.push(name); throw new Error(`the shared checkout was asked: ${name}`); };
    const fake = gateFake({ head: TIP, served: 'checkout' });
    const suites = { ...fake.suites, sharedWorktree: trap('sharedWorktree'), dirty: trap('dirty') };
    const { code, calls } = await attempt(['--dry-run'], { extra: { git, suites, env: { ...process.env, ...env, MC_HEADLESS: '' }, gate: fake.gate } });
    assert.equal(code, 0);
    assert.deepEqual(reads, []);
    assert.equal(calls.placed.length, 0, 'the verb\'s own fake gate was not the one used');
  });

  describe('placing — the function ship places with', () => {
    const placed = (state, git = {}) => ({
      deps: { placeWorktree, git: walkingGit({ head: TIP, state: { [OWN]: state }, ...git }) },
    });
    const clean = { dirty: [], ahead: 0, behind: 0 };
    const exercisePlaced = (state, git, fakeOptions = {}) => exercise({ served: MID, ...fakeOptions }, { swap: placed(state, git) });
    const resets = (result, deps) => deps;

    it('mc\'s own worktree at main\'s tip is put back to the pick, and the suites then run', async () => {
      const git = walkingGit({ head: TIP, state: { [OWN]: clean } });
      const { result, said } = await exercise({ served: MID }, { swap: { deps: { placeWorktree, git } } });
      assert.equal(result.error, null);
      assert.deepEqual(git.calls.filter((call) => call.args[0] === 'reset').map((call) => call.args), [['reset', '--keep', MID]]);
      assert.equal(git.head(), MID);
      assert.ok(said.some((line) => /the deploy worktree .* stands at 5b2d000 now \(moved back from 1a2b3c4\)/u.test(line)), said.join('\n'));
    });

    it('a worktree behind the pick is fast-forwarded to it', async () => {
      const git = walkingGit({ head: LOW, state: { [OWN]: { ...clean, behind: 1 } }, ancestors: (older, newer) => !(older === MID && newer === LOW) });
      const { result } = await exercise({ served: MID }, { swap: { deps: { placeWorktree, git } } });
      assert.equal(result.error, null);
      assert.deepEqual(git.calls.filter((call) => call.args[0] === 'merge').map((call) => call.args), [['merge', '--ff-only', MID]]);
    });

    it('untracked strays are removed and said; the suites then run', async () => {
      const git = walkingGit({ head: TIP, state: { [OWN]: { ...clean, dirty: ['?? artifacts/', '?? public/sdk/'] } } });
      const { result, said } = await exercise({ served: MID }, { swap: { deps: { placeWorktree, git } } });
      assert.equal(result.error, null);
      assert.equal(git.calls.filter((call) => call.args[0] === 'clean').length, 1);
      assert.ok(said.some((line) => /removed 2 untracked paths from mc's own main worktree/u.test(line)));
      assert.ok(said.some((line) => /mc:   artifacts\//u.test(line)));
    });

    it('modified tracked files are cannot-run, naming them; nothing is moved and no server is started', async () => {
      const git = walkingGit({ head: TIP, state: { [OWN]: { ...clean, dirty: [' M src/app.js'] } } });
      const { result, calls } = await exercise({ served: MID }, { swap: { deps: { placeWorktree, git } } });
      assert.match(result.error, /cannot be placed at 5b2d000, so no suite ran — .* has modified tracked files \(M src\/app\.js\)/u);
      assert.deepEqual(result.suites, []);
      assert.deepEqual(git.calls.filter((call) => call.args[0] === 'reset' || call.args[0] === 'merge' || call.args[0] === 'clean'), []);
      assert.deepEqual(calls.ensures, []);
    });

    it('commits origin/main lacks are cannot-run, naming how many and where main stands', async () => {
      const git = walkingGit({ head: TIP, state: { [OWN]: { ...clean, ahead: 2 } } });
      const { result, calls } = await exercise({ served: MID }, { swap: { deps: { placeWorktree, git } } });
      assert.match(result.error, /has 2 commits that origin\/main lacks — main stands on 1a2b3c4, not 5b2d000/u);
      assert.deepEqual(git.calls.filter((call) => call.args[0] === 'reset'), []);
      assert.deepEqual(calls.ensures, []);
    });

    it('a HEAD off origin/main\'s line is cannot-run, and is not reset away', async () => {
      const git = walkingGit({ head: TIP, state: { [OWN]: clean }, ancestors: (older, newer) => newer !== 'origin/main' });
      const { result } = await exercise({ served: MID }, { swap: { deps: { placeWorktree, git } } });
      assert.match(result.error, /main stands on 1a2b3c4, which origin\/main does not contain/u);
      assert.deepEqual(git.calls.filter((call) => call.args[0] === 'reset'), []);
    });

    it('a failed git reading is cannot-run, and says the state is unknown', async () => {
      const git = walkingGit({ head: TIP, state: { [OWN]: clean }, fails: ['status'] });
      const { result, calls } = await exercise({ served: MID }, { swap: { deps: { placeWorktree, git } } });
      assert.match(result.error, /git status failed in .* — what stands there is unknown/u);
      assert.deepEqual(calls.ensures, []);
    });

    it('a reset git refuses is cannot-run', async () => {
      const git = walkingGit({ head: TIP, state: { [OWN]: clean }, fails: ['reset'] });
      const { result } = await exercise({ served: MID }, { swap: { deps: { placeWorktree, git } } });
      assert.match(result.error, /could not move main in .* back to 5b2d000/u);
    });
    void placed; void exercisePlaced; void resets;
  });

  describe('the dev pool and the servers the exercise started', () => {
    it('runs the suites when a full pool frees a slot after the interactive wait would expire', async () => {
      const root = join(home, 'dev-servers');
      const began = clock;
      const pool = { root, env: { ...env, MC_DEV_MAX_SERVERS: '1' }, now: () => clock, freeMemory: () => 75, logEvent: () => {} };
      const held = await admit({ ...pool, service: 'app', worktree: '/another-worktree' });
      assert.ok(held.ok && held.reservation);
      const { result, calls } = await exercise({}, { swap: { deps: (fake) => ({
        ensureAppServer: async (worktree, declaration, options) => {
          const admitted = await admit({
            ...pool, service: 'app', worktree, waitSeconds: options.deps.admitWaitSeconds ?? 900,
            sleep: async (ms) => {
              const before = clock;
              clock += ms;
              if (before - began < 960_000 && clock - began >= 960_000) {
                disownReservation({ file: devPoolPath(root), id: held.reservation, pids: [process.pid] });
              }
              assert.ok(clock - began <= 970_000, 'the freed slot must be admitted');
            },
          });
          return admitted.ok ? fake.suites.ensureAppServer(worktree, declaration, options)
            : { ok: false, error: refusalText(admitted) };
        },
      }) } });
      assert.equal(result.error, null);
      assert.equal(result.commit, MID);
      assert.deepEqual(result.suites.map(({ state }) => state), ['ok']);
      assert.equal(calls.suites.length, 1);
      assert.equal(readHolder(env), null);
    });

    it('the servers it started are stopped after a pass, and the holder is gone', async () => {
      const { result, calls } = await exercise({ declared: BOTH });
      assert.equal(result.error, null);
      assert.deepEqual(calls.stopped, ['static-1', 'app-2']);
      assert.equal(readHolder(env), null);
    });

    it('and after a refusal', async () => {
      const { result, calls } = await exercise({ served: TIP });
      assert.match(result.error, /serves 1a2b3c4, not 5b2d000/u);
      assert.deepEqual(calls.stopped, ['app-1']);
      assert.equal(readHolder(env), null);
    });

    it('and after a ensure that failed halfway: the static tier it started is stopped', async () => {
      const { result, calls } = await exercise({ declared: BOTH, appError: 'no dev-pool slot' });
      assert.equal(result.error, 'no dev-pool slot');
      assert.deepEqual(calls.stopped, ['static-1']);
    });

    it('a server that was already there is left running', async () => {
      const there = { instance_id: 'app-0', service: 'app', worktree_path: 'own' };
      const { result, calls } = await exercise({ existing: [there] });
      assert.equal(result.error, null);
      assert.deepEqual(calls.stopped, ['app-2'], 'only the one the exercise started');
    });
  });

  describe('the holder', () => {
    it('is held while the tree is placed and while the suites run, and released after', async () => {
      const seen = {};
      const swap = {
        deps: (fake) => ({
          placeWorktree: (options) => { seen.placing = readHolder(env); return fake.suites.placeWorktree(options); },
          runSuites: async (options) => { seen.suites = readHolder(env); return fake.suites.runSuites(options); },
        }),
      };
      const { result } = await exercise({}, { swap });
      assert.equal(result.error, null);
      for (const when of ['placing', 'suites']) {
        assert.equal(seen[when]?.pid, process.pid, `held ${when}`);
        assert.equal(seen[when]?.verb, 'deploy suites');
      }
      assert.equal(readHolder(env), null, 'released once the servers are stopped');
    });

    it('a live holder is waited for — said each minute — and the exercise then runs when it is released', async () => {
      holdBy(4242, 'language');
      const { result, said, calls } = await exercise({}, {
        alive: (pid) => pid === 4242 && existsSync(holderPath(env)),
        swap: { onSleep: (n, now) => { if (now - Date.parse('2026-11-15T10:00:00.000Z') >= 130_000) rmSync(holderPath(env), { force: true }); } },
      });
      assert.equal(result.error, null, 'it ran once the holder was released');
      const waiting = said.filter((line) => /waiting for the deploy worktree — held by language \(pid 4242\), since 2026-11-15 10:00/u.test(line));
      assert.equal(waiting.length, 3, 'at the start, and each minute after');
      assert.ok(slept.length > 20, 'it looked again every few seconds');
      assert.deepEqual([...new Set(slept.map((one) => one.placed))], [0], 'nothing was placed while it waited');
      assert.equal(calls.placed.length, 1);
      assert.equal(calls.suites.length, 1);
    });

    it('a live holder past 90 minutes is still waited for — time alone is never the verdict — and nothing is placed meanwhile', async () => {
      holdBy(4242, 'deploy');
      const { result, said, calls } = await exercise({}, {
        alive: (pid) => pid === 4242 && existsSync(holderPath(env)),
        swap: { onSleep: (n, now) => { if (now - Date.parse('2026-11-15T10:00:00.000Z') >= 100 * 60_000) rmSync(holderPath(env), { force: true }); } },
      });
      assert.equal(result.error, null, 'it ran once the holder was released');
      assert.ok(clock - Date.parse('2026-11-15T10:00:00.000Z') > HOLDER_WAIT_MS, 'it waited past the old bound');
      assert.ok(said.some((line) => /waiting for the deploy worktree — held by deploy \(pid 4242\)/u.test(line)));
      assert.deepEqual([...new Set(slept.map((one) => one.placed))], [0], 'nothing was placed while it waited');
      assert.equal(calls.placed.length, 1);
    });

    it('a holder whose pid is gone is taken over, not waited for', async () => {
      holdBy(4242, 'deploy');
      const { result, said, calls } = await exercise({}, { alive: () => false });
      assert.equal(result.error, null);
      assert.deepEqual(slept, [], 'no wait');
      assert.ok(said.some((line) => /deploy \(pid 4242\), is gone — its record is taken over/u.test(line)));
      assert.equal(calls.placed.length, 1);
      assert.equal(readHolder(env), null);
    });

    it('releasing never removes a record that is another\'s', async () => {
      const taken = await takeHolder({ env, verb: 'deploy suites', pid: 111, alive: () => false });
      holdBy(222, 'language');
      assert.equal(taken.release(), false);
      assert.equal(readHolder(env).pid, 222);
    });

    it('a dry run where main is held nowhere makes mc\'s own worktree, then runs the suites in it', async () => {
      const git = walkingGit({
        head: TIP, chain: [TIP, MID], counts: COUNTS, worktrees: worktreeList(null), state: { [OWN]: { dirty: [], ahead: 0, behind: 0 } },
      });
      const { code, calls, out } = await attempt(['--dry-run'], {
        extra: { git, env: { ...process.env, ...env, MC_HEADLESS: '' } }, head: TIP, served: 'checkout',
      });
      assert.equal(code, 0, out.stderr);
      const added = git.calls.filter((call) => call.args[0] === 'worktree' && call.args[1] === 'add');
      assert.deepEqual(added.map((call) => [call.cwd, ...call.args]), [[PATH, 'worktree', 'add', OWN, 'main']]);
      assert.deepEqual(calls.placed.map((one) => one.worktree), [OWN]);
      assert.deepEqual([...new Set(calls.ensuredIn)], [OWN]);
    });
  });
});

describe('mc deploy — the deployer holds the deploy worktree, from before the placing until the script has exited', () => {
  const OWN = deployWorktreePath(process.env);
  let seen;
  async function shipping({ clock = null, sleep = null, alive = null, holdFor = null } = {}) {
    const git = walkingGit({ head: TIP, state: { [OWN]: { dirty: [], ahead: 0, behind: 0 } } });
    const { out, stdout, stderr } = io();
    const spawned = [];
    seen = {};
    const key = { started: '2026-11-15T10:00:00.000Z', sha: MID };
    const d = {
      ...deps({ git }),
      stdout,
      stderr,
      runningRound: () => null,
      readMerger: () => null,
      spawnDeploy: async (options) => { seen.script = readHolder(d.env); spawned.push(options); return { code: 0 }; },
      ...(clock ? { clock } : {}),
      ...(sleep ? { sleep } : {}),
      ...(alive ? { alive } : {}),
    };
    recordStart({ sha: MID, holder: 'test', pid: '', started: key.started, gate: {} }, d.env);
    if (holdFor) holdFor(d.env);
    const code = await ship({ key, sha: MID, worktree: OWN, own: true, root: work }, d);
    return { code, git, out, spawned, d, row: lastAttempt({ MC_WORK_ROOT: work }) };
  }

  it('the holder is taken before the tree is placed and still held while the script runs, then released', async () => {
    const { code, git, spawned, d } = await shipping();
    assert.equal(code, 0);
    assert.equal(seen.script?.pid, process.pid);
    assert.equal(seen.script?.verb, 'deploy');
    assert.equal(spawned.length, 1);
    assert.equal(readHolder(d.env), null, 'released after the script has exited');
    assert.equal(git.head(), MID);
  });

  it('a live holder is waited for, and a deployer that outlasts it ends failed, stopped_at held, with nothing placed', async () => {
    let now = Date.parse('2026-11-15T10:00:00.000Z');
    const { code, git, spawned, row, out, d } = await shipping({
      clock: () => now,
      sleep: async (ms) => { now += ms; },
      alive: (pid) => pid === 4242,
      holdFor: (env) => {
        mkdirSync(dirname(holderPath(env)), { recursive: true });
        writeFileSync(holderPath(env), JSON.stringify({ pid: 4242, verb: 'deploy suites', started: new Date(now).toISOString(), token: 'x' }));
      },
    });
    assert.equal(code, 1);
    assert.equal(spawned.length, 0, 'the script was not started');
    assert.deepEqual(git.calls.filter((call) => ['reset', 'merge', 'clean', 'checkout'].includes(call.args[0])), [], 'the tree was not touched');
    assert.deepEqual([row.outcome, row.stopped_at], ['failed', 'held']);
    assert.match(out.stdout, /mc: waiting for the deploy worktree — held by deploy suites \(pid 4242\)/u);
    assert.match(out.stderr, /the deploy worktree is held by deploy suites \(pid 4242\).* — waited 90 min — nothing was deployed; mc deploy again waits for it once more/u);
    assert.equal(readHolder(d.env)?.pid, 4242, 'the other\'s record stays');
  });

  it('a deployer waits for a holder that then lets go, and ships', async () => {
    let now = Date.parse('2026-11-15T10:00:00.000Z');
    let slept = 0;
    const { code, spawned, out } = await shipping({
      clock: () => now,
      sleep: async (ms) => { now += ms; slept += 1; if (slept === 3) rmSync(holderPath({ ...process.env, MC_WORK_ROOT: work }), { force: true }); },
      alive: (pid) => pid === 4242 && existsSync(holderPath({ ...process.env, MC_WORK_ROOT: work })),
      holdFor: (env) => {
        mkdirSync(dirname(holderPath(env)), { recursive: true });
        writeFileSync(holderPath(env), JSON.stringify({ pid: 4242, verb: 'language', started: new Date(now).toISOString(), token: 'x' }));
      },
    });
    assert.equal(code, 0);
    assert.equal(spawned.length, 1);
    assert.match(out.stdout, /waiting for the deploy worktree — held by language \(pid 4242\)/u);
  });

  it('a finished preparation reused after the worktree was moved elsewhere on origin/main\'s line still ships: ship places it at the pick again', async () => {
    const git = walkingGit({
      head: TIP, chain: [TIP, MID, LOW], counts: COUNTS, worktrees: worktreeList(OWN), state: { [OWN]: { dirty: [], ahead: 0, behind: 0 } },
    });
    const fake = gateFake({ runs: [greenRun(MID)], head: TIP, served: 'checkout' });
    const { state, extra } = detachedPreparer(fake);
    const stop = refusingAdmission();
    const first = io();
    const one = await run([], {
      ...deps({ ...extra, git, lock: stop.lock, startDeployer: stop.startDeployer, sleep: async () => { await state.pending(); } }),
      stdout: first.stdout,
      stderr: first.stderr,
    });
    stop.end();
    assert.equal(one, 1, 'stopped at the refusing admission: prepared, not shipped');
    assert.equal(state.starts, 1);
    assert.deepEqual(fake.calls.placed.map((one) => [one.worktree, one.sha]), [[OWN, MID]], 'the suites were run in the worktree at the pick');

    // Meanwhile something moved the worktree elsewhere on origin/main's line.
    git(OWN, ['reset', '--keep', LOW]);
    assert.equal(git.head(), LOW);

    const spawned = [];
    const second = io();
    const two = await run([], {
      ...deps({
        ...extra, git, spawnDeploy: async (options) => { spawned.push(options); return { code: 0 }; },
        sleep: async () => { await state.pending(); },
      }),
      stdout: second.stdout,
      stderr: second.stderr,
    });
    assert.equal(two, 0, second.out.stderr);
    assert.equal(state.starts, 1, 'the preparation was reused, not made again');
    assert.deepEqual(spawned.map((one) => [one.sha, one.cwd]), [[MID, OWN]]);
    assert.equal(git.head(), MID, 'ship placed it at the pick again');
    assert.equal(lastAttempt({ MC_WORK_ROOT: work }).outcome, 'deployed');
  });
});

describe('mc deploy — which route: mc\'s own worktree, or the person\'s checkout of main', () => {
  it('main held in a worktree that is not mc\'s own keeps the shared route: pinned, no placing, no holder', async () => {
    const takes = [];
    const fake = gateFake({ head: TIP, served: 'checkout' });
    const suites = {
      ...fake.suites,
      takeHolder: async () => { takes.push('takeHolder'); throw new Error('the holder belongs to the own route'); },
      placeWorktree: () => { takes.push('placeWorktree'); throw new Error('placing belongs to the own route'); },
    };
    const { code, calls, checkout, out } = await attempt(['--dry-run'], { extra: { git: fakeGit({ chain: [TIP, MID], counts: COUNTS }), suites, gate: fake.gate }, head: TIP, served: 'checkout' });
    assert.equal(code, 0, out.stderr);
    assert.deepEqual(takes, []);
    assert.equal(calls.placed.length, 0);
    void checkout;
  });

  it('the shared route: the checkout is detached at the pick and every ensure is pinned to it', async () => {
    const { code, calls, checkout } = await attempt(['--dry-run'], {
      extra: { git: fakeGit({ chain: [TIP, MID], counts: COUNTS }) }, runs: [redRun(TIP), greenRun(MID)], head: TIP, served: 'checkout',
    });
    assert.equal(code, 0);
    assert.deepEqual(calls.ensures.map((ensure) => ensure.pin), [true]);
    assert.deepEqual(calls.ensuredIn, [SHARED]);
    assert.equal(checkout.head, MID);
    assert.equal(calls.placed.length, 0);
  });

  it('main held in mc\'s own worktree takes the own route: placed, never the shared checkout', async () => {
    const OWN = deployWorktreePath(process.env);
    const git = walkingGit({ chain: [TIP, MID], counts: COUNTS, worktrees: worktreeList(OWN), state: { [OWN]: { dirty: [], ahead: 0, behind: 0 } } });
    const { code, calls } = await attempt(['--dry-run'], { extra: { git }, runs: [redRun(TIP), greenRun(MID)], head: TIP, served: 'checkout' });
    assert.equal(code, 0);
    assert.deepEqual(calls.placed.map((one) => one.worktree), [OWN]);
    assert.deepEqual([...new Set(calls.ensuredIn)], [OWN]);
    assert.deepEqual(calls.ensures.map((ensure) => ensure.pin), [false]);
  });
});

// ---------------------------------------------------------------------------
// Whether the release can be taken back (goal release-reads-whether-it-can-be-taken-back):
// memoro's script reads it from git, mc says it and keeps it in the row, and nothing
// about whether, when or by whom a deploy starts depends on it.
// ---------------------------------------------------------------------------

describe('mc deploy — whether the release can be taken back', () => {
  const reason = (n, extra = {}) => ({
    kind: 'migration-before',
    what: `migrations/05${String(n).padStart(2, '0')}_x.sql: \`auto before\`; the previous build is not known to run on the new schema`,
    file: `migrations/05${String(n).padStart(2, '0')}_x.sql`,
    commits: [{ sha: `abc00000${n}`, subject: `Add x${n} (#${n})` }],
    ...extra,
  });
  const cannot = (count = 1) => {
    const reasons = Array.from({ length: count }, (_, i) => reason(i + 1));
    return { made: true, can: false, reasons, why: whyCell(reasons) };
  };
  /** The first JSON object a verb printed: `--json` pretty-prints one, and a deploy prints the gate's after it. */
  const firstObject = (text) => JSON.parse(text.slice(0, text.indexOf('\n}\n') + 2));

  it('--dry-run says a release that can be taken back in one line, asks for the plan\'s range, and writes no row', async () => {
    const asked = [];
    const { code, out } = await attempt(['--dry-run'], { extra: { takeBack: async (range) => { asked.push(range); return CAN_BE_TAKEN_BACK; } } });
    assert.equal(code, 0);
    assert.deepEqual(asked, [{ path: PATH, from: LIVE, to: SHA }], 'the repository run uses, the live commit, the pick');
    assert.equal(out.stdout.match(/^mc: this release can be taken back/gmu).length, 1);
    assert.doesNotMatch(out.stdout, /cannot be taken back/u);
    assert.deepEqual(readDeploys({ MC_WORK_ROOT: work }), [], 'a reading writes nothing');
  });

  it('--dry-run says a release that cannot, with each reason and the commit that brought it', async () => {
    const { code, out } = await attempt(['--dry-run'], { extra: { takeBack: async () => cannot(2) } });
    assert.equal(code, 0);
    assert.match(out.stdout, /^mc: this release cannot be taken back — 2 changes make it so:$/mu);
    assert.match(out.stdout, /^mc:   migration-before: migrations\/0501_x\.sql: `auto before`[^\n]* \(abc000001 Add x1 \(#1\)\)$/mu);
    assert.match(out.stdout, /^mc:   migration-before: migrations\/0502_x\.sql[^\n]* \(abc000002 Add x2 \(#2\)\)$/mu);
    assert.doesNotMatch(out.stdout, /and \d+ more/u);
  });

  it('says at most five reasons and counts the rest', async () => {
    const { out } = await attempt(['--dry-run'], { extra: { takeBack: async () => cannot(8) } });
    assert.match(out.stdout, /cannot be taken back — 8 changes make it so:/u);
    assert.equal(out.stdout.match(/^mc:   migration-before: /gmu).length, 5);
    assert.match(out.stdout, /^mc:   … and 3 more$/mu);
    assert.doesNotMatch(out.stdout, /0506_x\.sql/u, 'the sixth is counted, not shown');
  });

  it('--json carries take_back, with the reasons, on the dry run and on a deploy', async () => {
    const reading = cannot(1);
    const dry = await attempt(['--dry-run', '--json'], { extra: { takeBack: async () => reading } });
    assert.deepEqual(firstObject(dry.out.stdout).take_back, reading);
    const shipped = await attempt(['--json'], { extra: { takeBack: async () => reading } });
    assert.equal(shipped.code, 0);
    assert.deepEqual(firstObject(shipped.out.stdout).take_back, reading);
  });

  it('a release that cannot be taken back is deployed as it would have been: gated, started once, nothing asked, the row keeps the reading', async () => {
    const reading = cannot(2);
    const { code, out, started, spawned, row } = await attempt([], { extra: { takeBack: async () => reading } });
    assert.equal(code, 0);
    assert.equal(started.length, 1, 'the deployer started');
    assert.equal(spawned.length, 1);
    assert.match(out.stdout, /^mc: deploying 1a2b3c4 to production/mu);
    assert.equal(row.outcome, 'deployed');
    assert.equal(row.take_back, 'no');
    assert.equal(row.take_back_why, reading.why);
    assert.match(row.take_back_why, /migration-before: migrations\/0501_x\.sql.*\(abc000001\); migration-before: migrations\/0502_x\.sql/u);
    assert.equal(row.full_verdict, 'green', 'the gate\'s cells stand beside them');
  });

  it('a release that can be taken back is a `yes` with nothing to say why', async () => {
    const { code, row } = await attempt([]);
    assert.equal(code, 0);
    assert.equal(row.take_back, 'yes');
    assert.equal(row.take_back_why, '');
  });

  it('a reading that was not made is `no` with its why — the real reading, in a repository that has no script, and with no live commit known', async () => {
    // No `takeBack` on deps: `takeBackReading` itself, over a path git has nothing in.
    const missing = await attempt([], { extra: { takeBack: undefined } });
    assert.equal(missing.code, 0, 'a reading not made does not stop the deploy');
    assert.equal(missing.started.length, 1);
    assert.equal(missing.row.take_back, 'no');
    assert.match(missing.row.take_back_why, /^reading not made: scripts\/release\/reading\.mjs is not on 1a2b3c4d5e/u);
    assert.match(missing.out.stdout, /^mc: this release is read as one that cannot be taken back — reading not made: /mu);

    const unknown = await attempt([], { extra: { takeBack: undefined, fetchVersion: async () => null } });
    assert.equal(unknown.code, 0);
    assert.equal(unknown.row.take_back, 'no');
    assert.equal(unknown.row.take_back_why, 'reading not made: no live commit is known, so there is no range to read');
  });

  it('a refusal after the reading carries both cells: a red gate, and a deploy already running', async () => {
    const reading = cannot(1);
    const red = await attempt([], { runs: [RED_RUN()], extra: { takeBack: async () => reading } });
    assert.equal(red.code, 1);
    assert.equal(red.row.outcome, 'refused');
    assert.equal(red.row.take_back, 'no');
    assert.equal(red.row.take_back_why, reading.why);

    recordStart({ sha: OLDER, holder: 'martin', pid: process.pid, started: new Date().toISOString() }, { MC_WORK_ROOT: work });
    const busy = await attempt([], { extra: { takeBack: async () => CAN_BE_TAKEN_BACK, alive: () => true } });
    assert.equal(busy.code, 1);
    assert.equal(busy.row.outcome, 'refused');
    assert.match(busy.row.note, /a deploy of 0123456 is running/u);
    assert.equal(busy.row.take_back, 'yes');
  });

  it('a pick that moves production backwards is refused without a reading: no cells, and take_back is null', async () => {
    const reads = [];
    const extra = {
      lastDeploy: () => ({ sha: SHA, build: '1', ended: '2026-11-14T08:00:00Z', outcome: 'deployed' }),
      takeBack: async (range) => { reads.push(range); return CAN_BE_TAKEN_BACK; },
    };
    const refused = await attempt([], { extra });
    assert.equal(refused.code, 1);
    assert.equal(refused.row.outcome, 'refused');
    assert.match(refused.row.note, /is main's tip — nothing newer can ship/u);
    assert.equal(refused.row.take_back, '');
    assert.equal(refused.row.take_back_why, '');
    assert.doesNotMatch(refused.out.stdout, /taken back/u);
    const json = await attempt(['--dry-run', '--json'], { extra });
    assert.equal(firstObject(json.out.stdout).take_back, null);
    assert.deepEqual(reads, [], 'nothing was read');
  });

  it('the headless refusal stays what it was: nothing is read, not the reading either', async () => {
    const { extra, touched } = (() => {
      const calls = [];
      return { touched: calls, extra: { env: { ...process.env, MC_WORK_ROOT: work, MC_HEADLESS: '1' }, takeBack: () => { calls.push('takeBack'); throw new Error('no'); } } };
    })();
    const { code, out } = await attempt([], { extra });
    assert.equal(code, 1);
    assert.deepEqual(touched, []);
    assert.match(out.stderr, /an unattended session does not deploy/u);
    assert.deepEqual(readDeploys({ MC_WORK_ROOT: work }), []);
  });

  it('a deploys.tsv with the 15-column header is given the new one, its old rows\' new cells empty, and still read by header', async () => {
    const old = DEPLOYS_HEADER.slice(0, DEPLOYS_HEADER.indexOf('accepted_red') + 1);
    assert.equal(old.length, 15);
    mkdirSync(dirname(deploysPath({ MC_WORK_ROOT: work })), { recursive: true });
    const row = ['2026-11-13T08:00:00Z', '2026-11-13T08:09:00Z', OLDER, '700', 'martin', 'deployed', OLDER, '700', '', '', '42', OLDER, 'green', 'smoke:ok', ''];
    writeFileSync(deploysPath({ MC_WORK_ROOT: work }), `${old.join('\t')}\n${row.join('\t')}\n`);

    const { code, row: now } = await attempt([], { extra: { takeBack: async () => cannot(1) } });
    assert.equal(code, 0);
    const rows = readDeploys({ MC_WORK_ROOT: work });
    assert.equal(rows.length, 2);
    assert.deepEqual(Object.keys(rows[0]), DEPLOYS_HEADER, 'the file has the new header');
    assert.deepEqual(
      [rows[0].sha, rows[0].build, rows[0].note, rows[0].take_back, rows[0].take_back_why],
      [OLDER, '700', '', '', ''],
      'the old row reads as before, its new cells empty',
    );
    assert.equal(lastDeploy({ MC_WORK_ROOT: work }).sha, SHA, 'the last deployed row is the new one');
    assert.equal(now.take_back, 'no');
  });
});

describe('mc deploy — the Worker versions the script printed', () => {
  const B = { memoro: 'b0000000-0000-4000-8000-00000000000a', 'memoro-tail': 'b0000000-0000-4000-8000-00000000000b' };
  const M = { memoro: 'c0000000-0000-4000-8000-0000000000aa', 'memoro-tail': 'c0000000-0000-4000-8000-0000000000bb' };
  const before = (w) => `Worker version before: ${w} ${B[w]}`;
  const made = (w) => `Worker version made: ${w} ${M[w]}`;
  const missingMade = (w, why) => `Worker version made: ${w} missing — ${why}`;
  const ALL = [before('memoro'), before('memoro-tail'), made('memoro'), made('memoro-tail')];
  /** A script that prints the version lines where the real one does: as they are known, and again in the closing block. */
  const printing = ({ lines = ALL, code = 0 } = {}) => async ({ onOutput }) => {
    onOutput(stepLine('Read live Worker versions'));
    for (const line of lines.filter((l) => l.includes(' before: '))) onOutput(`${line}\n`);
    onOutput(stepLine('wrangler deploy'));
    for (const line of lines.filter((l) => l.includes(' made: '))) onOutput(`\n${line}\n`);
    if (code === 0) onOutput(`\n${GREEN}${BOLD}✓ Deploy complete${RESET} ${DIM}build 23533 · ${SHA}${RESET}\n`);
    else onOutput(`\n${RED}✗ Deploy failed${RESET}\n${DIM}npx wrangler deploy exited 1${RESET}\n`);
    for (const line of lines) onOutput(`${line}\n`);
    return { code };
  };
  /** The object `--json` prints for the deploy itself: the one with `exit_code`. */
  const result = (text) => {
    const at = text.indexOf('"exit_code"');
    const start = text.lastIndexOf('\n{\n', at) + 1;
    return JSON.parse(text.slice(start, text.indexOf('\n}\n', at) + 2));
  };

  it('reads each kind and Worker, the last line winning, through the colours, and a Worker with no made line has none', () => {
    const said = readScriptOutput([
      `${before('memoro')}\n`, `${DIM}${before('memoro-tail')}${RESET}\n`,
      `${GREEN}${made('memoro')}${RESET}\n`,
      `${before('memoro')}\n`, `${DIM}${before('memoro-tail')}${RESET}\n`, `${GREEN}${made('memoro')}${RESET}\n`,
    ].join(''));
    assert.deepEqual(said.versions, { before: { memoro: B.memoro, 'memoro-tail': B['memoro-tail'] }, made: { memoro: M.memoro }, why: [] });
    assert.deepEqual(versionCells(said.versions), {
      versions_before: `memoro:${B.memoro},memoro-tail:${B['memoro-tail']}`, versions_made: `memoro:${M.memoro}`, versions_why: '',
    });
    const later = readScriptOutput(`${before('memoro')}\nWorker version before: memoro other-id\n`);
    assert.equal(later.versions.before.memoro, 'other-id', 'the last line wins');
  });

  it('reads a missing version as null with its reason, and a line that is not a whole line is not read', () => {
    const said = readScriptOutput([
      'Worker version before: memoro missing — split deployment (2 versions: a at 70%, b at 30%)',
      missingMade('memoro-tail', 'wrangler deployments status exited 1: ✘ [ERROR] boom'),
      'noise Worker version made: memoro nope',
      'Worker version made: memoro',
    ].join('\n'));
    assert.deepEqual(said.versions, {
      before: { memoro: null },
      made: { 'memoro-tail': null },
      why: ['memoro before: split deployment (2 versions: a at 70%, b at 30%)', 'memoro-tail made: wrangler deployments status exited 1: ✘ [ERROR] boom'],
    });
    assert.deepEqual(versionCells(said.versions), {
      versions_before: 'memoro:missing',
      versions_made: 'memoro-tail:missing',
      versions_why: 'memoro before: split deployment (2 versions: a at 70%, b at 30%); memoro-tail made: wrangler deployments status exited 1: ✘ [ERROR] boom',
    });
  });

  it('a script that printed no version line says so, so an empty cell is never a deploy that changed nothing', () => {
    const said = readScriptOutput(`${stepLine('wrangler deploy')}✓ Deploy complete build 1 · ${SHA}\n`);
    assert.deepEqual(said.versions, { before: {}, made: {}, why: ['not reported by the deploy script'] });
    assert.deepEqual(versionCells(said.versions), { versions_before: '', versions_made: '', versions_why: 'not reported by the deploy script' });
  });

  it('a deploy that went through writes both versions of both Workers, and none missing', async () => {
    const { code, row } = await attempt([], { extra: { spawnDeploy: printing() } });
    assert.equal(code, 0);
    assert.equal(row.outcome, 'deployed');
    assert.equal(row.versions_before, `memoro:${B.memoro},memoro-tail:${B['memoro-tail']}`);
    assert.equal(row.versions_made, `memoro:${M.memoro},memoro-tail:${M['memoro-tail']}`);
    assert.equal(row.versions_why, '');
    const stored = readDeploys({ MC_WORK_ROOT: work }).at(-1);
    assert.equal(stored.versions_before, row.versions_before, 'in the file, not only in the reading of it');
  });

  it('a deploy that failed after one Worker was made records what it knew, and why the other is missing', async () => {
    const lines = [before('memoro'), before('memoro-tail'), made('memoro'), missingMade('memoro-tail', 'forced exit before it was known whether this Worker changed')];
    const { code, row } = await attempt([], { extra: { spawnDeploy: printing({ lines, code: 1 }) } });
    assert.equal(code, 1);
    assert.equal(row.outcome, 'failed');
    assert.equal(row.versions_before, `memoro:${B.memoro},memoro-tail:${B['memoro-tail']}`);
    assert.equal(row.versions_made, `memoro:${M.memoro},memoro-tail:missing`);
    assert.equal(row.versions_why, 'memoro-tail made: forced exit before it was known whether this Worker changed');
  });

  it('a Worker the deploy did not change has no entry in versions_made', async () => {
    const { row } = await attempt([], { extra: { spawnDeploy: printing({ lines: [before('memoro'), before('memoro-tail'), made('memoro')] }) } });
    assert.equal(row.versions_made, `memoro:${M.memoro}`);
    assert.equal(row.versions_why, '');
  });

  it('a script that prints none writes versions_why, and the deploy is recorded as it was', async () => {
    const { code, row } = await attempt([], { extra: { spawnDeploy: fakeScript({ steps: FULL_RUN }) } });
    assert.equal(code, 0);
    assert.equal(row.outcome, 'deployed');
    assert.equal(row.versions_before, '');
    assert.equal(row.versions_made, '');
    assert.equal(row.versions_why, 'not reported by the deploy script');
  });

  it('a deploy that throws after the script began records what it printed; one that never began leaves the cells empty', async () => {
    const throwing = async ({ onOutput }) => { onOutput(`${before('memoro')}\n`); throw new Error('spawn exploded'); };
    await assert.rejects(attempt([], { extra: { spawnDeploy: throwing } }), /spawn exploded/u);
    const thrown = lastAttempt({ MC_WORK_ROOT: work });
    assert.equal(thrown.outcome, 'failed');
    assert.equal(thrown.versions_before, `memoro:${B.memoro}`);
    assert.equal(thrown.versions_why, '');

    const never = await attempt([], { extra: { startDeployer: () => ({ pid: null, error: 'spawn EACCES' }) } });
    assert.equal(never.row.outcome, 'failed');
    assert.deepEqual([never.row.versions_before, never.row.versions_made, never.row.versions_why], ['', '', '']);
  });

  it('a row that was refused has the three cells empty', async () => {
    const refused = await attempt([], { extra: { lastDeploy: () => ({ sha: SHA, build: '1', ended: '2026-11-14T08:00:00Z', outcome: 'deployed' }) } });
    assert.equal(refused.row.outcome, 'refused');
    assert.deepEqual([refused.row.versions_before, refused.row.versions_made, refused.row.versions_why], ['', '', '']);
  });

  it('--json carries the versions, null for a missing one', async () => {
    const lines = [before('memoro'), before('memoro-tail'), made('memoro'), missingMade('memoro-tail', 'the read failed')];
    const shipped = await attempt(['--json'], { extra: { spawnDeploy: printing({ lines }) } });
    assert.equal(shipped.code, 0);
    assert.deepEqual(result(shipped.out.stdout).versions, {
      before: { memoro: B.memoro, 'memoro-tail': B['memoro-tail'] },
      made: { memoro: M.memoro, 'memoro-tail': null },
      why: ['memoro-tail made: the read failed'],
    });
  });

  it('a deploys.tsv with the 17-column header is given the new one, its old rows\' version cells empty, and still read by header', async () => {
    const old = DEPLOYS_HEADER.slice(0, DEPLOYS_HEADER.indexOf('take_back_why') + 1);
    assert.equal(old.length, 17);
    mkdirSync(dirname(deploysPath({ MC_WORK_ROOT: work })), { recursive: true });
    const row = ['2026-11-15T08:00:00Z', '2026-11-15T08:09:00Z', OLDER, '700', 'martin', 'deployed', OLDER, '700', '', '', '42', OLDER, 'green', 'smoke:ok', '', 'yes', ''];
    writeFileSync(deploysPath({ MC_WORK_ROOT: work }), `${old.join('\t')}\n${row.join('\t')}\n`);

    const { code, row: now } = await attempt([], { extra: { spawnDeploy: printing() } });
    assert.equal(code, 0);
    const rows = readDeploys({ MC_WORK_ROOT: work });
    assert.equal(rows.length, 2);
    assert.deepEqual(Object.keys(rows[0]), DEPLOYS_HEADER, 'the file has the new header');
    assert.deepEqual(
      [rows[0].sha, rows[0].build, rows[0].take_back, rows[0].versions_before, rows[0].versions_made, rows[0].versions_why],
      [OLDER, '700', 'yes', '', '', ''],
      'the old row reads as before, its new cells empty',
    );
    assert.equal(now.versions_made, `memoro:${M.memoro},memoro-tail:${M['memoro-tail']}`);
  });
});

describe('mc deploy — a stop by a technical fault is queued for repair', () => {
  const mendRoot = () => ({ root: work });
  const queued = () => readDeployMends(mendRoot());
  const failing = { spawnDeploy: async () => ({ code: 17 }) };

  // Every stop of the table: what mc deploy does, and whether a repair is queued for it (D2).
  const technical = [
    ['a failed deploy script', () => attempt([], { extra: failing })],
    ['a deployer that could not be started', () => attempt([], { extra: { startDeployer: () => ({ pid: null, error: 'spawn EACCES' }) } })],
    ['suites that could not run', () => attempt([], { appError: 'the dev server did not answer within 180s' })],
    ['git worktree add of mc\'s own main failed', () => attempt([], { extra: { git: fakeGit({ counts: { [`${LIVE}..${SHA}`]: 6 }, worktrees: worktreeList(null), fails: ['worktree add'] }) } })],
    ['git status failed where main is', () => attempt([], { extra: { git: fakeGit({ counts: { [`${LIVE}..${SHA}`]: 6 }, fails: ['status'] }) } })],
    ['mc\'s own deploy worktree that is dirty', () => {
      const OWN = deployWorktreePath(process.env);
      return attempt([], { extra: { git: fakeGit({ counts: { [`${LIVE}..${SHA}`]: 6 }, worktrees: worktreeList(OWN), state: { [OWN]: { dirty: [' M src/app.js'], ahead: 0, behind: 0 } } }) } });
    }],
    ['mc\'s own deploy worktree that is ahead of origin/main', () => {
      const OWN = deployWorktreePath(process.env);
      return attempt([], { extra: { git: fakeGit({ counts: { [`${LIVE}..${SHA}`]: 6 }, worktrees: worktreeList(OWN), state: { [OWN]: { dirty: [], ahead: 2, behind: 0 } } }) } });
    }],
  ];
  const notTechnical = [
    ['a usage error', () => attempt(['memoro'])],
    ['--dry-run', () => attempt(['--dry-run'])],
    ['the headless refusal', () => attempt([], { extra: { env: { ...process.env, MC_WORK_ROOT: work, MC_HEADLESS: '1' } } })],
    ['a red gate suite', () => attempt([], { suites: ['smoke', 'journeys'], outcomes: { journeys: 'red', 'journeys:tail': 'step 3 failed\n' } })],
    ['a red run of the commit', () => attempt([], { runs: [RED_RUN()] })],
    ['another deploy in progress', () => {
      recordStart({ sha: LIVE, holder: 'martin@laptop', started: '2026-10-07T19:14:22.167Z', pid: 4242 }, { MC_WORK_ROOT: work });
      return attempt([], { extra: { alive: (pid) => pid === 4242 } });
    }],
    ['a language run in progress', () => {
      startRun({ manifest: 'sv-forms-cutover', lang: 'sv', sha: SHA, holder: 'martin@laptop', pid: 4242, started: '2026-10-10T08:00:00.000Z' }, { MC_WORK_ROOT: work });
      return attempt([], { extra: { alive: (pid) => pid === 4242 } });
    }],
    ['a main that is dirty in a worktree that is not mc\'s own', () => attempt([], { extra: { git: fakeGit({ counts: { [`${LIVE}..${SHA}`]: 6 }, state: { [MAIN_WT]: { dirty: [' M src/app.js'], ahead: 0, behind: 0 } } }) } })],
    ['a main that is ahead in a worktree that is not mc\'s own', () => attempt([], { extra: { git: fakeGit({ counts: { [`${LIVE}..${SHA}`]: 6 }, state: { [MAIN_WT]: { dirty: [], ahead: 2, behind: 0 } } }) } })],
    ['a pick that would move production backwards', () => attempt([], {
      extra: { git: walkingGit({ chain: () => [], counts: COUNTS, worktrees: worktreeList(deployWorktreePath(process.env)) }), fetchVersion: async () => ({ commit: TIP, build: 900, build_time: '2026-11-14T10:00:00Z' }) },
      runs: [fullRunOf(TIP)],
    })],
  ];

  // The note each stop leaves, so a row stands for the stop it names and not another one.
  const notes = {
    'git worktree add of mc\'s own main failed': /could not make mc's own main worktree/u,
    'git status failed where main is': /git status failed in/u,
    'mc\'s own deploy worktree that is dirty': /main is dirty in .*\/deploy\/memoro — 1 file/u,
    'mc\'s own deploy worktree that is ahead of origin/main': /\/deploy\/memoro has 2 commit\(s\) not on origin\/main/u,
    'a main that is dirty in a worktree that is not mc\'s own': /main is dirty in \/tmp\/does-not-exist\/mc\/plan/u,
    'a main that is ahead in a worktree that is not mc\'s own': /\/tmp\/does-not-exist\/mc\/plan\/msr-core\/memoro has 2 commit\(s\)/u,
    'a pick that would move production backwards': /nothing newer can ship/u,
  };

  for (const [name, stop] of technical) {
    it(`${name} queues one repair, with the row it left`, async () => {
      const { row } = await stop();
      assert.ok(['failed', 'refused'].includes(row.outcome), `the stop left a ${row.outcome} row`);
      if (notes[name]) assert.match(row.note, notes[name]);
      const [request] = queued();
      assert.equal(queued().length, 1);
      assert.equal(request.state, 'queued');
      assert.equal(request.rows[0].started, row.started);
      assert.equal(request.rows[0].accept_red, false);
    });
  }

  for (const [name, stop] of notTechnical) {
    it(`${name} queues nothing`, async () => {
      const { row } = await stop();
      if (notes[name]) assert.match(row?.note || '', notes[name]);
      assert.deepEqual(queued(), []);
    });
  }

  it('a second technical stop joins the open request: never a second one', async () => {
    await attempt([], { extra: failing });
    await attempt([], { extra: { startDeployer: () => ({ pid: null, error: 'spawn EACCES' }) } });
    const requests = queued();
    assert.equal(requests.length, 1);
    assert.equal(requests[0].rows.length, 2);
  });

  const heldRun = (extra = {}) => fullRunOf(SHA, {
    outcome: 'failed', red: null, stopped_at: 'worktree', reason: 'its checkout is held by a live process',
    holders: [{ pid: 4242, command: 'secret-tool lookup service memoro', cwd: '/work/memoro' }], ...extra,
  });

  it('a typed deploy whose full run could not start queues one deploy-mend request naming who held it, stays a deploy, and its one retry applies (D14)', async () => {
    const first = await attempt([], { runs: [], started: heldRun() });
    assert.equal(first.code, 1);
    assert.equal(first.spawned.length, 0);
    assert.match(first.out.stderr, /a repair of the deploy .* is queued/u);
    const [request, ...others] = queued();
    assert.equal(others.length, 0);
    assert.equal(request.state, 'queued');
    assert.equal(request.rows[0].origin, undefined, 'a typed deploy\'s row is a deploy\'s, not a full run\'s');
    assert.equal(request.rows[0].repo, 'memoro');
    assert.deepEqual(request.rows[0].holders, [{ pid: 4242, command: 'secret-tool lookup service memoro', cwd: '/work/memoro' }]);
    assert.equal(first.row.outcome, 'refused');
    await attempt([], { runs: [], started: heldRun() });
    assert.equal(queued().length, 1, 'a second attempt joins the open request');
    const verdict = retryVerdict({ entry: queued()[0], now: new Date(Date.parse(queued()[0].rows.at(-1).started) + 60_000) });
    assert.deepEqual(verdict, { retry: true }, 'the existing retry of a technical stop applies unchanged');
  });

  it('a refusal on the code red is never technical, whatever else is queued', () => {
    assert.equal(classifyStop({ outcome: 'refused', code: 'red' }), false);
    assert.equal(classifyStop({ outcome: 'refused', code: 'suites' }), true);
    assert.equal(classifyStop({ outcome: 'refused', code: 'full-run' }), true);
  });

  it('--accept-red is carried by the request, and its holder is the deploy\'s', async () => {
    await attempt(['--accept-red', 'the red is a known flake'], { runs: [RED_RUN()], extra: { ...failing, holder: { name: 'martin@laptop' } } });
    const [request] = queued();
    assert.equal(request.rows[0].accept_red, true);
    assert.equal(request.rows[0].holder, 'martin@laptop');
  });

  it('the logs of the stop are copied beside the request', async () => {
    mkdirSync(join(work, 'runner'), { recursive: true });
    await attempt([], { extra: failing });
    const [request] = queued();
    assert.match(request.rows[0].copies, /runner\/deploy-mend\/[^/]+\/\d{4}-/u);
  });

  it('a queue that cannot be written changes nothing: the exit code, the row and the output are the deploy\'s', async () => {
    const plain = await attempt([], { extra: failing });
    work = mkdtempSync(join(tmpdir(), 'mc-deploy-work-'));
    const broken = await attempt([], { extra: { ...failing, mend: { write: () => { throw new Error('disk full'); } } } });
    assert.equal(broken.code, plain.code);
    assert.equal(broken.row.outcome, plain.row.outcome);
    assert.equal(broken.row.stopped_at, plain.row.stopped_at);
    assert.equal(broken.out.stderr.replace(/\d{4}-\d\d-\d\d[ T]\d\d:\d\d\S*/gu, '#'), plain.out.stderr.replace(/\d{4}-\d\d-\d\d[ T]\d\d:\d\d\S*/gu, '#'), 'the same words on stderr');
    assert.deepEqual(queued(), []);
    // The only line a queue adds to the output is the reading line (D6); the broken queue adds none.
    assert.equal(/a repair of the deploy/u.test(broken.out.stdout), false);
  });

  it('a queue whose function throws changes nothing either', async () => {
    const { code, row } = await attempt([], { extra: { ...failing, queueRepair: () => { throw new Error('boom'); } } });
    assert.equal(code, 17);
    assert.equal(row.outcome, 'failed');
  });

  it('the reading says one line about an open repair, and no other line', async () => {
    await attempt([], { extra: failing });
    const { out } = await attempt(['--dry-run']);
    assert.match(out.stdout, /^mc: a repair of the deploy of \d{4}-\d\d-\d\d \d\d:\d\d is queued$/mu);
    const none = await (async () => { work = mkdtempSync(join(tmpdir(), 'mc-deploy-work-')); return attempt(['--dry-run']); })();
    assert.doesNotMatch(none.out.stdout, /a repair of the deploy/u);
  });

  it('the line is also said before a real deploy, and not in --json', async () => {
    await attempt([], { extra: failing });
    const real = await attempt([], { extra: failing });
    assert.match(real.out.stdout, /a repair of the deploy of .* is queued/u);
    const json = await attempt(['--dry-run', '--json']);
    assert.doesNotThrow(() => JSON.parse(json.out.stdout));
  });

  describe('the retry', () => {
    const retrying = (extra = {}) => {
      const stops = [];
      return { stops, extra: { retry: true, holder: { name: 'runner for martin, 2026-11-15T10:00' }, onStop: (stop) => stops.push(stop), ...extra } };
    };

    it('a technical stop of the retry queues nothing and says what stopped it', async () => {
      const r = retrying(failing);
      const { row } = await attempt([], { extra: r.extra });
      assert.equal(row.outcome, 'failed');
      assert.equal(row.holder, 'runner for martin, 2026-11-15T10:00');
      assert.deepEqual(queued(), [], 'no new request: the runner counts it as a failure');
      assert.equal(r.stops.length, 1);
      assert.equal(r.stops[0].technical, true);
    });

    it('a stop of the retry that is not technical is told as such, and queues nothing', async () => {
      const r = retrying();
      await attempt([], { suites: ['smoke', 'journeys'], outcomes: { journeys: 'red', 'journeys:tail': 'x\n' }, extra: r.extra });
      assert.deepEqual(queued(), []);
      assert.equal(r.stops.at(-1).technical, false);
    });

    it('goes through the gate: a red suite stops the retry before the script', async () => {
      const r = retrying();
      const { spawned, calls, code } = await attempt([], { suites: ['smoke', 'journeys'], outcomes: { journeys: 'red', 'journeys:tail': 'x\n' }, extra: r.extra });
      assert.equal(code, 1);
      assert.equal(spawned.length, 0);
      assert.ok(calls.suites.length > 0, 'the suites ran for the retry');
    });

    it('a red run of the commit refuses the retry as it refuses a typed deploy, and never accepts it', async () => {
      const r = retrying();
      const { spawned, row } = await attempt([], { runs: [RED_RUN()], extra: r.extra });
      assert.equal(spawned.length, 0);
      assert.equal(row.outcome, 'refused');
    });

    it('a retry that ships is one ordinary deployed row', async () => {
      const r = retrying();
      const { code, spawned, row } = await attempt([], { extra: r.extra });
      assert.equal(code, 0);
      assert.equal(spawned.length, 1);
      assert.equal(row.outcome, 'deployed');
      assert.deepEqual(r.stops, []);
    });
  });
});

describe('mc deploy — the check after a deploy: its verdict in the plan, the before-reading, the admission lock', () => {
  const env = () => ({ MC_WORK_ROOT: work });
  /** A deployed row of the last deploy, as deploys.tsv keeps it, with the check cells given. */
  function lastRow(cells = {}) {
    const key = recordStart({ sha: SHA, started: '2026-11-14T08:00:00.000Z', pid: 1 }, env());
    recordEnd(key, { outcome: 'deployed', ended: '2026-11-14T08:09:00.000Z', build: '900', live_commit: SHA.slice(0, 7), live_build: '900', ...cells }, env());
    return key;
  }
  /** The plan as lines, with the verb's own reader of deploys.tsv (no `lastDeploy` handed in). */
  async function plan(extra = {}) {
    const d = deps({ git: fakeGit({ counts: { [`${SHA}..${SHA}`]: 0 } }), ...extra });
    delete d.lastDeploy;
    const { out, stdout, stderr } = io();
    await run(['--dry-run'], { ...d, stdout, stderr });
    const json = io();
    await run(['--dry-run', '--json'], { ...d, stdout: json.stdout, stderr: json.stderr });
    return { text: out.stdout, json: JSON.parse(json.out.stdout) };
  }

  it('the plan line says what the check found, in the words the page uses, and --json carries the three cells', async () => {
    const cases = [
      [{ check: 'green', check_at: '2026-11-14T08:50:00.000Z', check_why: '' }, / · checked green$/mu],
      [{ check: 'red', check_at: '2026-11-14T08:50:00.000Z', check_why: 'suites: api (exit 1) red' }, / · check red: suites: api \(exit 1\) red$/mu],
      [{ check: 'could-not-run', check_at: '2026-11-14T08:50:00.000Z', check_why: 'version: production is at fedcba9, not 1a2b3c4' }, / · check could not run: version: production is at fedcba9, not 1a2b3c4$/mu],
      [{}, / · not checked$/mu],
    ];
    for (const [cells, line] of cases) {
      work = mkdtempSync(join(tmpdir(), 'mc-deploy-work-'));
      lastRow(cells);
      const { text, json } = await plan();
      assert.match(text, /^mc: live now 1a2b3c4 \(build 900\) — deploys\.tsv, 2026-11-14 08:09/mu);
      assert.match(text, line);
      assert.equal(json.last.check, cells.check || '');
      assert.equal(json.last.check_at, cells.check_at || '');
      assert.equal(json.last.check_why, cells.check_why || '');
    }
  });

  it('an attempt whose process is alive reads "checking"; one whose process is gone reads "not checked"', async () => {
    const key = lastRow();
    const state = (pid) => {
      mkdirSync(dirname(statePath(env())), { recursive: true });
      writeFileSync(statePath(env()), JSON.stringify({ from: '2026-11-14T00:00:00.000Z', attempt: { key, pid, started_at: '2026-11-14T08:10:00.000Z', deadline: 1 } }));
    };
    state(process.pid);
    assert.match((await plan()).text, / · checking$/mu);
    assert.equal((await plan()).json.last.checking, true);
    state(2 ** 22 + 12345);
    assert.match((await plan()).text, / · not checked$/mu);
  });

  it('the live line of a version-only reading (no deploys.tsv) says nothing of a check', async () => {
    const d = deps();
    const { out, stdout, stderr } = io();
    await run(['--dry-run'], { ...d, stdout, stderr });
    assert.match(out.stdout, /live now 9f8e7d6 \(build 812\) — api\/version/u);
    assert.doesNotMatch(out.stdout, /checked|not checked|checking/u);
  });

  /** The real before-reading, its script and clock faked: `survey` is what the script does. */
  const reading = (survey, extra = {}) => (options) => takeBeforeReading({
    ...options,
    exportTree: (path, sha, what, dir) => {
      if (survey.exported) return survey.exported;
      mkdirSync(dirname(join(dir, 'scripts/admin/survey-errors.mjs')), { recursive: true });
      writeFileSync(join(dir, 'scripts/admin/survey-errors.mjs'), '// stand-in');
      return null;
    },
    run: survey.run,
    boundMs: 40,
    ...extra,
  });

  it('a before-reading that fails, hangs or has no script never changes the deploy: spawned once, the same outcome, the failure in its file', async () => {
    const ok = await attempt([]);
    const cases = [
      ['a failing script', { run: async () => ({ code: 1, stdout: '', stderr: 'no token\n' }) }, /exited 1: no token/u],
      ['a hanging script', { run: () => new Promise(() => {}) }, /did not finish in 0 s/u],
      ['a missing script', { exported: 'path not in tree' }, /is not on 1a2b3c4/u],
      ['a script that throws', { run: async () => { throw new Error('spawn EACCES'); } }, /spawn EACCES/u],
    ];
    for (const [what, survey, why] of cases) {
      work = mkdtempSync(join(tmpdir(), 'mc-deploy-work-'));
      const { code, spawned, row, out } = await attempt([], { extra: { beforeReading: reading(survey) } });
      assert.equal(code, ok.code, what);
      assert.equal(spawned.length, 1, `${what}: the script was spawned`);
      assert.equal(row.outcome, ok.row.outcome, `${what}: the deploy ended the same`);
      assert.equal(row.stopped_at, ok.row.stopped_at, what);
      const file = readBeforeFile(env(), row.started);
      assert.equal(file.ok, false, what);
      assert.match(file.why, why, what);
      assert.match(out.stdout, /the error reading before the deploy was not made/u, what);
    }
  });

  it('a before-reading that works is kept for the check, and the script runs after it', async () => {
    const order = [];
    const survey = { run: async () => { order.push('survey'); return { code: 0, stdout: JSON.stringify({ totalFingerprints: 1, returnedFingerprints: 1, topFingerprints: [{ fingerprint: 'a', normalizedMessage: 'x', firstSeen: '2026-11-01 00:00:00' }] }), stderr: '' }; } };
    const { code, row } = await attempt([], {
      extra: { beforeReading: reading(survey), spawnDeploy: async () => { order.push('script'); return { code: 0 }; } },
    });
    assert.equal(code, 0);
    assert.deepEqual(order, ['survey', 'script']);
    const file = readBeforeFile(env(), row.started);
    assert.equal(file.ok, true);
    assert.deepEqual(file.survey.fingerprints.map((f) => f.fingerprint), ['a']);
    assert.ok(existsSync(beforePath(env(), row.started)));
  });

  it('a before-reading that throws is no reading and does not stop the deploy', async () => {
    const { code, spawned } = await attempt([], { extra: { beforeReading: async () => { throw new Error('boom'); } } });
    assert.equal(code, 0);
    assert.equal(spawned.length, 1);
  });

  it('a fixture with its own spawn reaches no production: without deps.beforeReading nothing is read', async () => {
    const { row } = await attempt([]);
    assert.equal(existsSync(beforePath(env(), row.started)), false);
  });

  it('the admission takes the deploys lock once: no waiting on its own hold, no runner-lock-unlocked line, one lock named deploy', async () => {
    const events = [];
    const taken = [];
    const lock = (root, fn, options) => {
      taken.push(options?.name);
      return realLock(root, fn, { ...options, log: (event, fields) => events.push({ event, fields }) });
    };
    // A writer inside the admission that takes the runner lock itself, past the
    // injected `lock`, waits out its own hold and then writes `runner-lock-unlocked`
    // through mc's logger, naming this process as the holder. That line, not the
    // wall clock, is the proof: a loaded host makes any time bound a measure of the
    // machine (the full run once took 5.7 s here with no nested take at all).
    const logFile = join(mkdtempSync(join(tmpdir(), 'mc-deploy-log-')), 'mc.log');
    setLogPath(logFile);
    let result;
    try {
      result = await attempt([], { extra: { lock } });
    } finally {
      setLogPath(null);
    }
    const { code, row } = result;
    assert.equal(code, 0);
    assert.equal(row.outcome, 'deployed');
    assert.deepEqual(events.filter((e) => e.event === 'runner-lock-unlocked'), [], 'the lock was never taken without being held');
    // The preparation takes its own lock (`deploy-prepare`), before the admission and apart from it.
    assert.deepEqual(taken.filter((name) => name === 'deploy'), ['deploy'], 'one lock for the whole admission');
    const logged = existsSync(logFile) ? readFileSync(logFile, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)) : [];
    assert.deepEqual(
      logged.filter((e) => e.event === 'runner-lock-unlocked'),
      [],
      'no writer inside the admission waited out its own hold',
    );
  });
});

// ---------------------------------------------------------------------------
// mc deploy take-back (goal red-release-taken-back, D11): the verb's own
// parser, its refusals and exit codes, headless, and --end. The take-back
// function is a fake here — its gate and its admission are take-back-run.test.js's.
// ---------------------------------------------------------------------------
describe('mc deploy take-back — the verb', () => {
  const RELEASE = {
    sha: SHA, started: '2026-11-15T10:00:00.000Z', take_back: 'yes', take_back_why: '', check: 'red',
  };
  const BEFORE = { sha: LIVE, build: '811' };
  const WORKERS = [
    { worker: 'memoro', from: 'new-1', to: 'old-1', state: 'taken-back', serving: 'old-1', why: '' },
    { worker: 'memoro-tail', from: 'new-2', to: 'old-2', state: 'taken-back', serving: 'old-2', why: '' },
  ];

  function attemptTakeBack(argv, { result, env = { ...process.env, MC_WORK_ROOT: work, MC_HEADLESS: '' }, ended = ['2026-11-15T10:00:00.000Z'], repos = REPOS } = {}) {
    const calls = { takeBack: [], endDesk: [] };
    const streams = io();
    const verb = {
      takeBack: async (args) => { calls.takeBack.push(args); return result; },
      endDesk: (args) => { calls.endDesk.push(args); return ended; },
    };
    return run(['take-back', ...argv], { ...deps({ env, repos, takeBackVerb: verb }), stdout: streams.stdout, stderr: streams.stderr })
      .then((code) => ({ code, out: streams.out, calls }));
  }

  it('parses its flags, and `mc deploy` itself gains none of them', () => {
    const parsed = parseDeployArgs(['take-back', '--dry-run', '--json', '--despite', 'known']);
    assert.deepEqual(parsed.takeBack, { dryRun: true, json: true, despite: 'known', end: null, reason: null });
    assert.equal(parseDeployArgs(['take-back']).takeBack.dryRun, false);
    for (const argv of [['--despite', 'x'], ['--end', 'x', '--reason', 'y'], ['--reason', 'y']]) {
      assert.match(parseDeployArgs(argv).error, /unknown flag/u);
    }
  });

  for (const [argv, error] of [
    [['now'], /takes no arguments \(now\)/u],
    [['--despite'], /--despite needs a value/u],
    [['--despite', '  '], /--despite needs a reason/u],
    [['--end', '2026-11-15T10:00:00.000Z'], /--end needs --reason/u],
    [['--end', 'x', '--reason', ' '], /--end needs --reason/u],
    [['--reason', 'because'], /--reason belongs to --end/u],
    [['--end', 'x', '--reason', 'y', '--despite', 'z'], /takes no --despite or --dry-run/u],
    [['--end', 'x', '--reason', 'y', '--dry-run'], /takes no --despite or --dry-run/u],
    [['--bogus'], /unknown flag: --bogus/u],
  ]) {
    it(`refuses \`${argv.join(' ')}\` with exit 2 and takes nothing back`, async () => {
      const { code, out, calls } = await attemptTakeBack(argv, { result: { status: 'taken-back' } });
      assert.equal(code, 2);
      assert.match(out.stderr, error);
      assert.deepEqual([calls.takeBack.length, calls.endDesk.length], [0, 0]);
    });
  }

  it('takes the last release back: exit 0, the function asked as a verb with the typed reason', async () => {
    const row = { started: '2026-11-15T11:00:00.000Z', outcome: 'deployed', note: 'mc: taken back 1a2b3c4 → 9f8e7d6' };
    const { code, out, calls } = await attemptTakeBack(['--despite', 'the reading is known'], {
      result: { status: 'taken-back', row, workers: WORKERS, release: RELEASE, returnsTo: BEFORE, why: '' },
    });
    assert.equal(code, 0);
    assert.equal(calls.takeBack.length, 1);
    const [asked] = calls.takeBack;
    assert.equal(asked.by, 'verb');
    assert.equal(asked.despite, true);
    assert.equal(asked.reason, 'the reading is known');
    assert.equal(asked.dryRun, false);
    assert.equal(asked.holder, 'mc deploy take-back');
    assert.equal(asked.repoPath, PATH);
    assert.match(out.stdout, /taken back — mc: taken back 1a2b3c4/u);
    assert.match(out.stdout, /memoro: new-1 → old-1 \(taken-back, serving old-1\)/u);
  });

  it('without --despite it asks with despite false and no reason', async () => {
    const { calls } = await attemptTakeBack([], { result: { status: 'taken-back', row: { note: 'n' }, workers: [], release: RELEASE, returnsTo: BEFORE } });
    assert.equal(calls.takeBack[0].despite, false);
    assert.equal(calls.takeBack[0].reason, '');
  });

  it('a take-back that ran and did not take every Worker back exits 1 and says how to finish it', async () => {
    const { code, out } = await attemptTakeBack([], {
      result: {
        status: 'failed', row: { note: 'mc: the take-back of 1a2b3c4 did not take every Worker back' }, release: RELEASE, returnsTo: BEFORE,
        workers: [WORKERS[0], { ...WORKERS[1], state: 'failed', serving: 'new-2', why: 'the call failed' }],
        why: 'mc: the take-back of 1a2b3c4 did not take every Worker back — memoro-tail failed (the call failed)',
      },
    });
    assert.equal(code, 1);
    assert.match(out.stderr, /did not take every Worker back/u);
    assert.match(out.stderr, /memoro-tail: new-2 → old-2 \(failed, serving new-2 — the call failed\)/u);
    assert.match(out.stderr, /mc deploy take-back again takes back what is still on the release/u);
  });

  it('a refusal exits 2 with its condition, and points to the hand-made take-back for a D5 failure only', async () => {
    const d5 = await attemptTakeBack([], { result: { status: 'refused', code: 'no-script', why: 'abc1234 has no scripts/release/take-back.mjs' } });
    assert.equal(d5.code, 2);
    assert.match(d5.out.stderr, /nothing was taken back — abc1234 has no scripts\/release\/take-back\.mjs/u);
    assert.match(d5.out.stderr, /docs\/runbooks\/deploy\.md/u);
    assert.match(d5.out.stderr, /mc martin get/u);
    const reading = await attemptTakeBack([], { result: { status: 'refused', code: 'reading-no', why: 'x is read as one that cannot be taken back; mc deploy take-back --despite "<reason>" takes it back anyway' } });
    assert.equal(reading.code, 2);
    assert.match(reading.out.stderr, /--despite "<reason>"/u);
    assert.doesNotMatch(reading.out.stderr, /runbooks/u);
  });

  it('an admission lost (a busy holder, a deploy running) is exit 2 and no row', async () => {
    const { code, out } = await attemptTakeBack([], { result: { status: 'not-made', code: 'held', why: 'the deploy worktree is held by a deploy' } });
    assert.equal(code, 2);
    assert.match(out.stderr, /nothing was taken back — the deploy worktree is held/u);
  });

  it('--dry-run says the row, the Workers and the reading, and writes nothing', async () => {
    const { code, out, calls } = await attemptTakeBack(['--dry-run'], {
      result: { status: 'dry-run', ok: true, workers: WORKERS, release: RELEASE, returnsTo: BEFORE, why: '' },
    });
    assert.equal(code, 0);
    assert.equal(calls.takeBack[0].dryRun, true);
    assert.match(out.stdout, /take-back \(dry run\) — 1a2b3c4 \(started 2026-11-15T10:00:00\.000Z\) back to 9f8e7d6/u);
    assert.match(out.stdout, /reading: take_back yes; check red/u);
    assert.match(out.stdout, /memoro-tail: new-2 → old-2/u);
    assert.match(out.stdout, /nothing was taken back and no row was written/u);
  });

  it('--dry-run whose script dry run is not clean exits 2', async () => {
    const { code, out } = await attemptTakeBack(['--dry-run'], { result: { status: 'dry-run', ok: false, workers: [], release: RELEASE, returnsTo: BEFORE, why: 'the script printed no JSON' } });
    assert.equal(code, 2);
    assert.match(out.stdout, /dry run is not clean — the script printed no JSON/u);
  });

  it('--json prints one object', async () => {
    const row = { started: 'r', outcome: 'deployed', note: 'n' };
    const { code, out } = await attemptTakeBack(['--json'], { result: { status: 'taken-back', row, workers: WORKERS, release: RELEASE, returnsTo: BEFORE, why: '' } });
    assert.equal(code, 0);
    const doc = JSON.parse(out.stdout);
    assert.equal(doc.status, 'taken-back');
    assert.equal(doc.row.outcome, 'deployed');
    assert.equal(doc.workers.length, 2);
    const refused = await attemptTakeBack(['--json'], { result: { status: 'refused', code: 'no-wrangler', why: 'no wrangler' } });
    assert.equal(refused.code, 2);
    assert.deepEqual(JSON.parse(refused.out.stdout), { status: 'refused', code: 'no-wrangler', why: 'no wrangler' });
  });

  it('with no checkout of memoro it refuses and calls nothing', async () => {
    const { code, out, calls } = await attemptTakeBack([], { result: { status: 'taken-back' }, repos: [] });
    assert.equal(code, 2);
    assert.match(out.stderr, /no checkout of memoro/u);
    assert.equal(calls.takeBack.length, 0);
  });

  describe('headless', () => {
    const headless = () => ({ ...process.env, MC_WORK_ROOT: work, MC_HEADLESS: '1' });
    for (const argv of [[], ['--despite', 'x'], ['--end', 'x', '--reason', 'y'], ['--json']]) {
      it(`\`take-back ${argv.join(' ')}\` is refused before anything is read: exit 2, no call, no row`, async () => {
        const { code, out, calls } = await attemptTakeBack(argv, { env: headless(), result: { status: 'taken-back' } });
        assert.equal(code, 2);
        assert.match(out.stderr, /an unattended session does not take a release back/u);
        assert.match(out.stderr, /mc deploy take-back --dry-run is the reading/u);
        assert.deepEqual([calls.takeBack.length, calls.endDesk.length], [0, 0]);
        assert.equal(readDeploys({ MC_WORK_ROOT: work }).length, 0);
      });
    }

    it('--dry-run is allowed: it is a reading', async () => {
      const { code, calls } = await attemptTakeBack(['--dry-run'], {
        env: headless(), result: { status: 'dry-run', ok: true, workers: WORKERS, release: RELEASE, returnsTo: BEFORE, why: '' },
      });
      assert.equal(code, 0);
      assert.equal(calls.takeBack[0].dryRun, true);
    });
  });

  describe('--end', () => {
    it('ends the desk entry with its reason', async () => {
      const { code, out, calls } = await attemptTakeBack(['--end', '2026-11-15T10:00:00.000Z', '--reason', 'taken back by hand'], { result: null });
      assert.equal(code, 0);
      assert.deepEqual(calls.endDesk.map((one) => [one.started, one.reason]), [['2026-11-15T10:00:00.000Z', 'taken back by hand']]);
      assert.equal(calls.takeBack.length, 0);
      assert.match(out.stdout, /the desk entry 2026-11-15T10:00:00\.000Z is ended — taken back by hand/u);
    });

    it('an entry that is not open is refused with exit 2', async () => {
      const { code, out } = await attemptTakeBack(['--end', 'nope', '--reason', 'x'], { result: null, ended: [] });
      assert.equal(code, 2);
      assert.match(out.stderr, /no open desk entry nope/u);
    });

    it('an unreadable ledger is refused in words, not thrown', async () => {
      const { LedgerError } = await import('../../../src/mc/check-red-ledger.js');
      const streams = io();
      const code = await run(['take-back', '--end', 'x', '--reason', 'y'], {
        ...deps({ takeBackVerb: { endDesk: () => { throw new LedgerError('the red ledger is not JSON'); } } }), stdout: streams.stdout, stderr: streams.stderr,
      });
      assert.equal(code, 2);
      assert.match(streams.out.stderr, /the red ledger is not JSON/u);
    });
  });
});

describe('mc deploy — cutting a measured release', () => {
  const reds = ['command:sql:budgets:check', 'tests/lib/money.test.js'];
  const at = '2026-11-23T01:10:00.000Z';

  function releaseFixture(t) {
    const fx = makeTempRepo({ name: 'release-cut' });
    t.after(fx.cleanup);
    t.after(() => rmSync(work, { recursive: true, force: true }));
    const env = { ...process.env, MC_HOME: fx.mcHome, MC_WORK_ROOT: work, MC_HEADLESS: '' };
    const live = fixtureGit(fx.dir, 'rev-parse HEAD');
    const commit = () => fixtureGit(fx.dir, 'commit --allow-empty -qm "new main tip"');
    commit();
    const older = fixtureGit(fx.dir, 'rev-parse HEAD');
    commit();
    const tip = fixtureGit(fx.dir, 'rev-parse HEAD');
    fixtureGit(fx.dir, 'push -q origin main');
    const branch = releaseBranch(tip);
    const remoteReleases = () => fixtureGit(fx.dir, 'ls-remote --heads origin').split('\n').filter((line) => line.includes('\trefs/heads/release/'));
    const root = work;
    const record = (sha, verdict) => recordNightlyRun({
      ...fullRunOf(sha, verdict), path: fx.dir, repo: 'memoro',
    }, { root: fx.mcHome });
    const history = () => readNightlyHistory(fx.dir, { root: fx.mcHome }).runs;
    const output = io();
    const calls = { full: [], ship: [], read: [], pushes: [], prepare: 0 };
    const d = deps({
      ...output, env, releaseCutting: true, clock: () => Date.parse(at),
      repos: [{ name: 'memoro', path: fx.dir }], git: (cwd, args) => {
        if (args[0] === 'push') calls.pushes.push(args.at(-1));
        return tryGit(cwd, args);
      },
      fetchVersion: async () => ({ commit: live, build: 10 }),
      nightly: noNightly, lastDeploy: () => null, holder: { name: 'the typed deploy' },
      gh: () => assert.fail('cutting or reporting a release does not call the forge'),
      takeBack: (range) => { calls.read.push([range.from, range.to]); return CAN_BE_TAKEN_BACK; },
      mainRepair: () => ({ created: [], open: [] }),
      gate: { fullRun: async (repo, options) => {
        calls.full.push(options.sha);
        assert.equal(options.sha, tip);
        return fullRun(repo, { ...options,
          round: async () => ({ base: { commit: tip }, candidate: { red: [reds[1]], red_files: [reds[1]] },
            extra_gates: [{ name: 'sql:budgets:check', ok: false }], stopped_at: 'red' }),
          repair: (req) => { if (!req?.release) calls.mainRepair = true; return {}; },
        });
      } },
      suites: gateFake({ head: older, served: older }).suites,
      startPreparer: (job, d) => {
        calls.prepare += 1;
        return { pid: process.pid, inline: () => prepare(job, { stdout: d.stdout, env: d.env, deps: d }) };
      },
      startDeployer: (job) => { calls.ship.push(job.sha); return { pid: process.pid, inline: () => 0 }; },
    });
    return { branch, tip, older, live, env, root, dir: fx.dir, record, history, output, calls, d, remoteReleases };
  }

  it('cuts at the red tip without measuring again; a second deploy reports the same release', async (t) => {
    const f = releaseFixture(t);
    f.record(f.tip, { red: reds });
    const { releaseCutting: _, ...shipped } = f.d;
    assert.equal(await run([], shipped), 0, f.output.out.stderr);
    assert.deepEqual([f.calls.full, f.calls.ship, f.calls.prepare], [[], [], 0], 'recorded verdict is the first measurement');
    assert.deepEqual(f.remoteReleases(), [`${f.tip}\trefs/heads/${f.branch}`]);
    const release = readRelease(f.root);
    assert.deepEqual({ branch: release.branch, cut: release.cut, head: release.head, state: release.state,
      live: release.live, reds: release.reds, repairs: release.repairs, claimed: release.claimed_reds }, {
      branch: f.branch, cut: { sha: f.tip, at }, head: f.tip, state: 'red', live: f.live, reds, repairs: [], claimed: reds,
    });
    const [row] = readDeploys(f.env);
    assert.deepEqual(release.row, { started: row.started, sha: row.sha });
    assert.deepEqual([row.outcome, row.full_commit, row.full_verdict, row.take_back, row.holder, row.release_branch],
      ['release-cut', f.tip, 'red', 'yes', 'the typed deploy', f.branch]);
    assert.deepEqual(f.calls.read, [[f.live, f.tip]]);
    assert.deepEqual(f.history().map(({ commit, red }) => [commit, red]), [[f.tip, reds]]);
    const short = f.tip.slice(0, 7);
    assert.equal(f.output.out.stdout, [
      `mc: main's tip ${short} is RED (2), and nothing after live ${f.live.slice(0, 7)} is green`,
      'mc:   command:sql:budgets:check — no diagnostic recorded — output none',
      'mc:   tests/lib/money.test.js — no diagnostic recorded — output none',
      `mc: cut ${f.branch} at main's tip — 2 commits would ship`,
      'mc: the release is repaired, measured and shipped by itself; mc deploy --follow watches it',
      'mc: this release can be taken back — nothing in it is one the provider cannot roll back',
      '',
    ].join('\n'));

    const second = io();
    assert.equal(await run([], { ...f.d, ...second }), 0);
    assert.equal(second.out.stdout, [
      `mc: ${f.branch} is open — cut 2026-11-23 01:10, 0 repairs landed`,
      `mc: full run of ${short} (the release head): RED (2): ${reds.join(', ')} — a repair is on its way`,
      'mc:   command:sql:budgets:check — no diagnostic recorded — output none',
      'mc:   tests/lib/money.test.js — no diagnostic recorded — output none',
      'mc: it ships by itself when it is green; mc deploy --follow watches it',
      '',
    ].join('\n'));
    const dry = io();
    assert.equal(await run(['--dry-run', '--json'], { ...f.d, ...dry }), 0);
    assert.deepEqual(JSON.parse(dry.out.stdout), { release: {
      branch: f.branch, cut: { sha: f.tip, at }, head: f.tip, state: 'red', reds, red_details: reds.map(member => ({ member, head: f.tip, origin: 'full', explanation: { message: 'no diagnostic recorded', output: null } })), repairs: [], merge_back: null,
    } });
    assert.deepEqual(readDeploys(f.env), [row]);
    assert.deepEqual(f.remoteReleases(), [`${f.tip}\trefs/heads/${f.branch}`]);
    assert.deepEqual(f.calls.pushes, [`${f.tip}:refs/heads/${f.branch}`]);
  });

  it('cuts an unmeasured tip immediately in measuring state and continues it when main moves on', async (t) => {
    const f = releaseFixture(t);
    assert.equal(await run([], f.d), 0, f.output.out.stderr);
    assert.deepEqual([f.calls.full, f.calls.ship, f.calls.prepare], [[], [], 0], 'cuts before measuring so main cannot move it');
    assert.deepEqual(f.remoteReleases(), [`${f.tip}\trefs/heads/${f.branch}`]);
    const cut = readRelease(f.root);
    assert.deepEqual({ branch: cut.branch, cut: cut.cut, head: cut.head, state: cut.state, reds: cut.reds, cut_run: cut.cut_run }, {
      branch: f.branch, cut: { sha: f.tip, at }, head: f.tip, state: 'measuring', reds: [], cut_run: null,
    });
    assert.match(f.output.out.stdout, new RegExp(
      `mc: main's tip ${f.tip.slice(0, 7)} is not measured yet, and nothing after live ${f.live.slice(0, 7)} is green\n`
      + `mc: cut ${f.branch} at main's tip — 2 commits would ship\n`
      + 'mc: the release is measured, repaired if needed and shipped by itself; mc deploy --follow watches it', 'u'));

    // Main moves on before the runner measures; a second typed deploy reports the open release instead of restarting.
    fixtureGit(f.dir, 'commit --allow-empty -qm "landed after the cut"');
    fixtureGit(f.dir, 'push -q origin main');
    const second = io();
    assert.equal(await run([], { ...f.d, ...second }), 0);
    assert.match(second.out.stdout, new RegExp(`mc: ${f.branch} is open — cut 2026-11-23 01:10, 0 repairs landed\nmc: full run of ${f.tip.slice(0, 7)} \\(the release head\\): measuring since`, 'u'));

    // The runner measures the pinned release head; when it comes back red, reds are recorded and queued on the release.
    const result = await continueRelease({ ...f.d, path: f.dir, root: f.root, mainRepair: requestMainRepair });
    assert.equal(result.result, 'stopped');
    assert.deepEqual(f.calls.full, [f.tip]);
    assert.deepEqual(f.calls.ship, []);
    const after = readRelease(f.root);
    assert.equal(after.state, 'red');
    assert.deepEqual(after.reds, [reds[1], reds[0]]);
    assert.deepEqual(f.history().map(({ commit, red }) => [commit, red]), [[f.tip, [reds[1], reds[0]]]]);
    assert.equal(f.calls.mainRepair, undefined, 'release reds go to the release, not a main mend');
    assert.deepEqual(readMainMends({ root: f.root, repo: 'memoro' }).map(({ file, release_branch }) => [file, release_branch]),
      [[reds[1], f.branch], [reds[0], f.branch]]);
  });

  it('ships an unmeasured cut directly when its first measurement is green and closes without a merge-back PR', async (t) => {
    const f = releaseFixture(t);
    assert.equal(await run([], f.d), 0, f.output.out.stderr);
    fixtureGit(f.dir, 'commit --allow-empty -qm "landed while measuring"');
    fixtureGit(f.dir, 'push -q origin main');
    const greenDeps = {
      ...f.d, path: f.dir, root: f.root,
      suites: { ...gateFake({ head: f.tip, served: f.tip }).suites, git: tryGit },
      gate: { fullRun: async (repo, options) => {
        f.calls.full.push(options.sha);
        assert.equal(options.ref, `origin/${f.branch}`);
        return fullRun(repo, { ...options,
          round: async () => ({ base: { commit: f.tip }, candidate: { red: [], red_files: [] }, extra_gates: [], stopped_at: null }),
        });
      } },
      startDeployer: (job) => {
        f.calls.ship.push(job.sha);
        return { pid: process.pid, inline: () => {
          writeRelease(f.root, { ...readRelease(f.root), state: 'deployed', build: '28500', deployer: null,
            shipped: { key: job.key, patch: { outcome: 'deployed', build: '28500' } }, row_finished: true });
          return 0;
        } };
      },
    };
    const measured = await continueRelease(greenDeps);
    assert.equal(measured.result, 'deployed');
    assert.deepEqual(f.calls.full, [f.tip]);
    assert.deepEqual(f.calls.ship, [f.tip]);
    // Because the cut commit is already an ancestor of main, return closes and deletes the branch with no forge call.
    await continueRelease({ ...greenDeps, alive: () => false });
    assert.equal(readRelease(f.root).closed, 'merged');
    assert.deepEqual(f.remoteReleases(), []);
  });

  it('forecasts an unmeasured cut on --dry-run without pushing or recording a row', async (t) => {
    const f = releaseFixture(t);
    assert.equal(await run(['--dry-run'], f.d), 0, f.output.out.stderr);
    assert.match(f.output.out.stdout, new RegExp(
      `mc: main's tip ${f.tip.slice(0, 7)} is not measured yet, and nothing after live ${f.live.slice(0, 7)} is green\n`
      + `mc: would cut ${f.branch} at main's tip — 2 commits would ship\nmc: --dry-run — nothing was cut`, 'u'));
    assert.deepEqual(f.remoteReleases(), []);
    assert.deepEqual(readDeploys(f.env), []);
    assert.equal(readRelease(f.root), null);
    assert.deepEqual([f.calls.full, f.calls.ship, f.calls.prepare], [[], [], 0]);
  });

  it('stays on the waited commit if main moves while waiting on an in-flight run of a red tip', async (t) => {
    const f = releaseFixture(t);
    f.record(f.tip, { red: reds });
    const active = claimFullRun({ root: f.env.MC_HOME, repo: 'memoro', sha: f.tip }).claim;
    let newer = null;
    const d = { ...f.d, sleep: async () => {
      fixtureGit(f.dir, 'commit --allow-empty -qm "landed while waiting"');
      newer = fixtureGit(f.dir, 'rev-parse HEAD');
      fixtureGit(f.dir, 'push -q origin main');
      f.record(f.tip, { at, red: reds });
      releaseClaim(active, { root: f.env.MC_HOME });
    } };
    assert.equal(await run([], d), 0, f.output.out.stderr);
    assert.deepEqual(f.remoteReleases(), [`${f.tip}\trefs/heads/${f.branch}`]);
    assert.equal(readRelease(f.root).cut.sha, f.tip);
    assert.match(f.output.out.stdout, new RegExp(
      `mc: main moved to ${newer.slice(0, 7)} while ${f.tip.slice(0, 7)} was measured; the newer commits wait for the release to go back to main\n`
      + `mc: cut ${f.branch} at ${f.tip.slice(0, 7)} — 2 commits would ship`, 'u'));
  });

  it('uses the verdict of a run in flight rather than cutting from its older red', async (t) => {
    const f = releaseFixture(t);
    f.record(f.tip, { red: reds });
    const active = claimFullRun({ root: f.env.MC_HOME, repo: 'memoro', sha: f.tip }).claim;
    const d = { ...f.d, suites: gateFake({ head: f.tip, served: f.tip }).suites, sleep: async () => {
      assert.deepEqual(f.remoteReleases(), []);
      f.record(f.tip, { at, red: [] });
      releaseClaim(active, { root: f.env.MC_HOME });
    } };
    assert.equal(await run([], d), 0, f.output.out.stderr);
    assert.deepEqual(f.calls.full, []);
    assert.deepEqual(f.calls.ship, [f.tip]);
    assert.deepEqual(f.remoteReleases(), []);
  });

  it('ships the newest green after live instead of cutting at a red tip', async (t) => {
    const f = releaseFixture(t);
    f.record(f.older, { red: [] });
    f.record(f.tip, { red: reds });
    assert.equal(await run([], f.d), 0, f.output.out.stderr);
    assert.deepEqual(f.calls.ship, [f.older]);
    assert.deepEqual(f.calls.full, []);
    assert.deepEqual(f.remoteReleases(), []);
    assert.equal(readRelease(f.root), null);
  });

  it('does not push or write a deploy row when forecasting a cut', async (t) => {
    const f = releaseFixture(t);
    f.record(f.tip, { red: reds });
    assert.equal(await run(['--dry-run'], f.d), 0, f.output.out.stderr);
    assert.match(f.output.out.stdout, /would cut release\/[0-9a-f]{7} at main's tip — 2 commits would ship\nmc: --dry-run — nothing was cut/u);
    assert.deepEqual(f.remoteReleases(), []);
    assert.deepEqual(readDeploys(f.env), []);
    assert.equal(readRelease(f.root), null);
    assert.deepEqual([f.calls.full, f.calls.ship, f.calls.prepare], [[], [], 0]);
  });

  it('refuses the same red tip with cutting off', async (t) => {
    const f = releaseFixture(t);
    f.record(f.tip, { red: reds });
    assert.equal(await run([], { ...f.d, releaseCutting: false }), 1);
    assert.match(f.output.out.stderr, /refused — .* is not measured whole and exercised/u);
    assert.deepEqual(f.remoteReleases(), []);
    assert.equal(readRelease(f.root), null);
    assert.deepEqual(readDeploys(f.env).map(({ full_verdict, outcome }) => [full_verdict, outcome]), [['red', 'refused']]);
  });

  function repairCommit(f) {
    fixtureGit(f.dir, `switch -qc ${f.branch} origin/${f.branch}`);
    writeFileSync(join(f.dir, 'repair.txt'), 'repair\n');
    fixtureGit(f.dir, 'add repair.txt');
    fixtureGit(f.dir, 'commit -qm repair');
    const head = fixtureGit(f.dir, 'rev-parse HEAD');
    fixtureGit(f.dir, `push -q origin ${f.branch}`);
    fixtureGit(f.dir, 'switch -q main');
    fixtureGit(f.dir, 'commit --allow-empty -qm "main keeps moving"');
    fixtureGit(f.dir, 'push -q origin main');
    return head;
  }

  for (const method of ['merge', 'squash']) {
    it(`a later deploy moves forward after a ${method === 'merge' ? 'release merge commit' : 'release squash only by refusing it'}`, async (t) => {
      const f = releaseFixture(t);
      f.record(f.tip, { red: reds });
      assert.equal(await run([], f.d), 0);
      const head = repairCommit(f);
      fixtureGit(f.dir, method === 'merge' ? `merge --no-ff -qm return ${f.branch}` : `merge --squash ${f.branch}`);
      if (method === 'squash') fixtureGit(f.dir, 'commit -qm squash');
      fixtureGit(f.dir, 'commit --allow-empty -qm next');
      fixtureGit(f.dir, 'push -q origin main');
      const next = fixtureGit(f.dir, 'rev-parse HEAD');
      const plan = await deployPlan({ path: f.dir, env: f.env, lastDeploy: () => ({ sha: head }), nightly: noNightly,
        history: () => [fullRunOf(head), fullRunOf(next)] });
      assert.equal(plan.live, head);
      if (method === 'merge') {
        assert.equal(plan.backwards, null);
        assert.equal(plan.pick.green, next);
      } else {
        assert.match(plan.backwards, /does not descend from the live commit .* shipping it would move production backwards/u);
        assert.equal(plan.pick.green, null);
      }
    });
  }

  it('returns the release before opening the pins and refuses another deploy until then', async (t) => {
    const f = releaseFixture(t);
    f.record(f.tip, { red: reds });
    assert.equal(await run([], f.d), 0);
    const head = repairCommit(f);
    const key = { started: '2026-11-23T01:11:00.000Z', sha: head };
    recordStart(key, f.env);
    writeRelease(f.root, { ...readRelease(f.root), head, state: 'deployed', build: '27914', repairs: [15820, 15821],
      shipped: { key, patch: { outcome: 'deployed', build: '27914' } }, pin_branch: 'pins/shipped' });
    fixtureGit(f.dir, `switch -qc pins/shipped ${head}`);
    writeFileSync(join(f.dir, 'pins.txt'), 'pins\n');
    fixtureGit(f.dir, 'add pins.txt');
    fixtureGit(f.dir, 'commit -qm pins');
    fixtureGit(f.dir, 'push -q origin pins/shipped');
    fixtureGit(f.dir, 'switch -q main');
    const events = [];
    let returned;
    const d = { ...f.d, path: f.dir, root: f.root,
      gh: (args) => {
        const head = args[args.indexOf('--head') + 1];
        if (args[1] === 'list') return { ok: true, stdout: '[]' };
        if (args[1] === 'create' && head === f.branch) {
          events.push('return');
          assert.equal(readDeploys(f.env).at(-1).outcome, 'running');
          return { ok: true, stdout: 'https://example.test/pull/15830' };
        }
        if (args[1] === 'view') return { ok: true, stdout: JSON.stringify({
          state: returned ? 'MERGED' : 'OPEN', baseRefName: 'main', mergeCommit: { oid: returned },
        }) };
        if (args[1] === 'create' && head === 'pins/shipped') {
          events.push('pin');
          assert.deepEqual(fixtureGit(f.dir, 'diff --name-only origin/main...origin/pins/shipped'), 'pins.txt');
          return { ok: true, stdout: 'https://example.test/pull/15832' };
        }
        assert.fail(`unexpected forge call: ${args.join(' ')}`);
      },
      queueMerge: ({ pr, branch }) => events.push([pr, branch]),
      merge: async (argv) => { events.push(argv); return 0; },
    };
    await continueRelease(d);
    assert.deepEqual(events, ['return', [15830, f.branch]]);
    assert.match(readDeploys(f.env).at(-1).note, /deployed .* as build 27914 .*2 repairs.*goes back to main through memoro#15830 \(a merge commit\)/u);
    const line = `mc: ${f.branch} is not back on main yet (memoro#15830, queued) — the next deploy waits for it; mc prs shows it`;
    const before = readDeploys(f.env).length;
    assert.equal(await run(['--dry-run'], d), 0);
    assert.equal(readDeploys(f.env).length, before);
    assert.ok(f.output.out.stdout.endsWith(`${line}\n`));
    assert.equal(await run([], d), 1);
    assert.equal(await run(['--accept-red', 'take these reds'], d), 1);
    assert.deepEqual(readDeploys(f.env).slice(-2).map(({ outcome, note }) => [outcome, note]), [['refused', line], ['refused', line]]);
    assert.equal(await run(['--follow'], { ...d, sleep: async () => {
      fixtureGit(f.dir, `merge --no-ff -qm return ${f.branch}`);
      returned = fixtureGit(f.dir, 'rev-parse HEAD');
      fixtureGit(f.dir, 'push -q origin main');
      assert.equal(fixtureGit(f.dir, `log -1 --format=%P ${returned}`).split(/\s+/u).length, 2);
      fixtureGit(f.dir, `merge-base --is-ancestor ${head} ${returned}`);
      await continueRelease(d);
      assert.equal(readRelease(f.root).closed, 'merged', f.output.out.stderr);
    } }), 0);
    assert.ok(f.output.out.stdout.endsWith(`mc: deployed ${head.slice(0, 7)} as build 27914 (${f.branch}, cut by a typed deploy 2026-11-23 01:10, 2 repairs)\nmc: ${f.branch} goes back to main through memoro#15830 (a merge commit)\n`));
    assert.deepEqual(events, ['return', [15830, f.branch], 'pin', ['memoro', '15832']], f.output.out.stderr + JSON.stringify(readRelease(f.root)));
    assert.equal(readRelease(f.root).closed, 'merged');
    assert.deepEqual(f.remoteReleases(), []);
  });

  it('drops a release with no repairs and puts its still-red main fault back in line', async (t) => {
    const f = releaseFixture(t);
    f.record(f.tip, { red: reds });
    const d = { ...f.d, mainRepair: requestMainRepair };
    assert.equal(await run([], d), 0);
    assert.equal(await run(['--drop-release', 'drop this release'], d), 0);
    assert.ok(f.output.out.stdout.endsWith(`mc: ${f.branch} dropped — drop this release; the branch was deleted\n`));
    assert.deepEqual(f.remoteReleases(), []);
    assert.deepEqual(readMainMends({ root: f.root, repo: 'memoro' }).map(({ file, state, release_branch }) => [file, state, Boolean(release_branch)]),
      [[reds[1], 'dropped', true], [reds[0], 'dropped', true], [reds[1], 'queued', false], [reds[0], 'queued', false]]);
  });

  it('drops a release with landed repairs by opening its merge-back', async (t) => {
    const f = releaseFixture(t);
    f.record(f.tip, { red: reds });
    assert.equal(await run([], f.d), 0);
    const head = repairCommit(f);
    writeRelease(f.root, { ...readRelease(f.root), head, state: 'measuring', repairs: [15820, 15821] });
    const queue = [];
    const d = { ...f.d, gh: (args) => {
      if (args[1] === 'list') return { ok: true, stdout: '[]' };
      if (args[1] === 'create') {
        assert.deepEqual(args.slice(2, 6), ['--base', 'main', '--head', f.branch]);
        return { ok: true, stdout: 'https://example.test/pull/15831' };
      }
      return { ok: true, stdout: '{"state":"OPEN","baseRefName":"main"}' };
    }, queueMerge: ({ pr, branch }) => queue.push([pr, branch]) };
    assert.equal(await run(['--drop-release', 'done waiting'], d), 0);
    assert.ok(f.output.out.stdout.endsWith(`mc: ${f.branch} dropped — done waiting; its 2 repairs go back to main through memoro#15831\n`));
    assert.deepEqual(queue, [[15831, f.branch]]);
    assert.equal(readRelease(f.root).closed, undefined);
    assert.equal(await run(['--accept-red', 'do not re-open it'], d), 1);
  });

  it('refuses to drop a deploying release and uses the running-deploy refusal for accept-red', async (t) => {
    const f = releaseFixture(t);
    f.record(f.tip, { red: reds });
    assert.equal(await run([], f.d), 0);
    const release = readRelease(f.root);
    writeRelease(f.root, { ...release, state: 'deploying' });
    const sha = f.tip.slice(0, 7);
    recordStart({ sha: f.tip, pid: process.pid, started: at }, f.env);
    assert.equal(await run(['--drop-release', 'not now'], f.d), 1);
    assert.ok(f.output.out.stderr.endsWith(`mc: ${f.branch} is deploying ${sha} — it cannot be dropped now; mc deploy --follow watches it\n`));
    assert.equal(await run(['--accept-red', 'not now'], f.d), 1);
    assert.match(f.output.out.stderr, /one deploy at a time; nothing was deployed/u);
    assert.equal(readRelease(f.root).state, 'deploying');
  });

  it('accepts the release’s recorded red at its exact head, exercising its suites and ending its mends', async (t) => {
    const f = releaseFixture(t);
    f.record(f.tip, { red: reds });
    const fake = gateFake({ head: f.tip, served: f.tip });
    const d = { ...f.d, suites: { ...fake.suites, git: tryGit }, mainRepair: requestMainRepair,
      startDeployer: (job) => {
        f.calls.ship.push(job.sha);
        return { pid: process.pid, inline: () => 0 };
      },
    };
    assert.equal(await run([], d), 0);
    assert.equal(await run(['--accept-red', 'the red is understood'], { ...d, env: { ...d.env, MC_HEADLESS: '1' } }), 1);
    assert.equal(f.calls.prepare, 0);
    assert.equal(await run(['--accept-red', 'the red is understood'], d), 0, f.output.out.stderr);
    assert.deepEqual(f.calls.ship, [f.tip]);
    assert.deepEqual(f.calls.full, []);
    assert.match(f.output.out.stdout, /accepting red \(the red is understood\)/u);
    assert.deepEqual(readMainMends({ root: f.root, repo: 'memoro' }).map(({ state }) => state), ['dropped', 'dropped']);
    const row = readDeploys(f.env).at(-1);
    assert.deepEqual([row.sha, row.full_verdict, row.accepted_red, row.release_branch], [f.tip, 'red', 'the red is understood', f.branch]);
  });

  it('a red migration drops the open release itself and queues the repair on main', async (t) => {
    const f = releaseFixture(t);
    f.record(f.tip, { red: reds });
    const fake = gateFake({ head: f.tip, served: f.tip });
    const world = stagingWorld({ failure: { ok: false, provider: false, step: 'migrations', reason: 'no such column: x', migration: 'main/0002' } });
    world.staging.commit = f.live;
    const d = { ...f.d, suites: { ...fake.suites, git: tryGit }, mainRepair: requestMainRepair,
      missingStagingKeys: () => [],
      stagingOps: () => ({ ...world.ops(), deploy: async (commit) => (commit === f.live ? { ok: true } : world.failure) }),
    };
    bindRehearsal(f.root, f.tip);
    assert.equal(await run([], d), 0);
    assert.equal(await run(['--accept-red', 'the red is understood'], d), 1);
    assert.deepEqual(f.calls.ship, []);
    assert.match(readRelease(f.root).drop_reason, /migration main\/0002 failed in the rehearsal: no such column: x/u);
    const queued = readMainMends({ root: f.root, repo: 'memoro' }).filter(({ state }) => state !== 'dropped');
    assert.equal(queued.length, 1, JSON.stringify(queued));
    assert.deepEqual(readRehearsal(f.root).blocked.repair, [queued[0].id]);
  });

  /** The release fixture with a green full run to measure, green suites and a staging in use. */
  function rehearsedRelease(t, world = stagingWorld()) {
    const f = releaseFixture(t);
    world.staging.commit = f.live;
    const mends = [];
    const d = { ...f.d, suites: { ...gateFake({ head: f.tip, served: f.tip }).suites, git: tryGit }, missingStagingKeys: () => [], stagingOps: world.ops, wake: () => {},
      queueRepair: (request) => { mends.push(request); return null; },
      gate: { fullRun: async (repo, options) => {
        f.calls.full.push(options.sha);
        return fullRun(repo, { ...options, round: async () => ({ base: { commit: f.tip }, candidate: { red: [], red_files: [] }, extra_gates: [], stopped_at: null }) });
      } } };
    const pass = () => continueRelease({ ...d, root: f.root, path: f.dir });
    return { ...f, d, world, mends, pass };
  }
  const blockedBy = (f) => updateRehearsal(f.root, (record) => ({ ...record,
    blocked: { migration: 'main/0002', reason: 'no such column: x', repair: ['m1'], at } }));

  for (const [name, red, inUse] of [
    ['an unmeasured tip', null, true], ['an unmeasured tip, before the rehearsal binds', null, false], ['a red tip', reds, true],
  ]) {
    it(`--rehearse on ${name} cuts no release, and nothing ships after it`, async (t) => {
      const f = rehearsedRelease(t);
      if (inUse) bindRehearsal(f.root, f.older);
      if (red) f.record(f.tip, { red });
      const code = await run(['--rehearse'], f.d);
      await f.pass();
      assert.deepEqual([readRelease(f.root), f.remoteReleases(), f.calls.pushes, f.calls.ship], [null, [], [], []]);
      assert.equal(code, red ? 1 : 0, f.output.out.stderr);
      if (!red) assert.deepEqual([f.world.deploys.at(-1), readRehearsal(f.root).in_use.sha], [f.tip, inUse ? f.older : f.tip]);
    });
  }

  it('--rehearse with a release open is refused, and starts no preparation of it', async (t) => {
    const f = rehearsedRelease(t);
    f.record(f.tip, { red: reds });
    assert.equal(await run([], f.d), 0, f.output.out.stderr);
    const before = readRelease(f.root);
    assert.equal(await run(['--rehearse'], f.d), 1);
    assert.match(f.output.out.stderr, /ships by itself — --rehearse ships nothing.*nothing was rehearsed/u);
    assert.deepEqual([readRelease(f.root), f.calls.prepare, f.calls.ship, f.world.deploys], [before, 0, [], []]);
  });

  it('a red migration not repaired yet: no release is cut, and one is once the repair has landed', async (t) => {
    const f = rehearsedRelease(t);
    bindRehearsal(f.root, f.older);
    blockedBy(f);
    assert.equal(await run([], { ...f.d, readMainMends: () => [{ id: 'm1', state: 'queued' }] }), 1);
    assert.match(f.output.out.stderr, /waits until the repair of migration main\/0002/u);
    assert.deepEqual([readRelease(f.root), f.calls.pushes, f.mends], [null, [], []]);
    assert.equal(await run([], { ...f.d, readMainMends: () => [{ id: 'm1', state: 'landed' }] }), 0, f.output.out.stderr);
    assert.equal(readRelease(f.root).head, f.tip);
  });

  it('a red migration not repaired yet holds an open release, also under --accept-red; it ships once the repair has landed', async (t) => {
    const f = rehearsedRelease(t);
    bindRehearsal(f.root, f.older);
    assert.equal(await run([], f.d), 0, f.output.out.stderr);
    blockedBy(f);
    let state = 'queued';
    f.d.readMainMends = () => [{ id: 'm1', state }];
    await f.pass();
    assert.equal((await attemptRelease(readRelease(f.root), { ...f.d, root: f.root, path: f.dir, follow: false, retry: true })).result, 'busy');
    assert.equal(await run(['--accept-red', 'known'], f.d), 1);
    assert.match(f.output.out.stderr, /waits until the repair of migration main\/0002/u);
    assert.deepEqual([f.calls.ship, f.calls.prepare, f.world.deploys], [[], 0, []]);
    state = 'landed';
    await f.pass();
    assert.deepEqual(f.calls.ship, [f.tip], f.output.out.stderr);
  });

  it('cuts a stalled tip and keeps all named stalled files from history', async (t) => {
    const f = releaseFixture(t);
    const stalled = ['tests/slow.test.js', 'tests/never.test.js'];
    f.record(f.tip, { red: null, stopped_at: 'stalled', stalled_files: stalled });
    assert.equal(await run([], f.d), 0, f.output.out.stderr);
    assert.deepEqual(readRelease(f.root).reds, stalled);
    assert.deepEqual(f.calls.full, []);
    assert.deepEqual(f.remoteReleases(), [`${f.tip}\trefs/heads/${f.branch}`]);
  });

  it('reads the release sweep running, red, and not run, and exposes sweeping in JSON', async () => {
    const first = { branch: releaseBranch(SHA), cut: { sha: SHA, at }, head: LIVE, state: 'sweeping',
      state_at: at, row: { started: at, sha: SHA }, reds: [], repairs: [12], merge_back: null };
    writeRelease(work, first);
    const out = io();
    const d = deps({ ...out, releaseCutting: true });
    assert.equal(await run(['--dry-run', '--json'], d), 0);
    assert.equal(JSON.parse(out.out.stdout).release.state, 'sweeping');
    const watch = io();
    const states = [
      { ...first, state: 'red', reds, sweep: { head: LIVE, outcome: 'red' } },
      { ...first, state: 'measuring', sweep: { head: LIVE, outcome: 'not-run', reason: 'checkout failed' } },
      { ...first, state: 'deployed', closed: 'merged' },
    ];
    assert.equal(await run(['--follow'], deps({ ...watch, releaseCutting: true, signals: new EventEmitter(), alive: () => false,
      sleep: async () => writeRelease(work, states.shift()) })), 0);
    assert.deepEqual(watch.out.stdout.trimEnd().split('\n').filter(line => line.includes('sweep of ')), [
      'mc: sweep of 9f8e7d6 (the release head): running since 2026-11-23 01:10',
      `mc: sweep of 9f8e7d6 (the release head): RED (2): ${reds.join(', ')} — a repair is on its way`,
      'mc: sweep of 9f8e7d6 (the release head): not run (checkout failed) — measuring the whole suite',
    ]);
  });

  it('follows a changed explanation at the same head and state, orders five causes, and keeps all in JSON', async () => {
    const removed = join(work, 'removed.log');
    const members = ['tests/z.test.js', 'command:bbb', 'tests/a.test.js', 'command:aaa', 'tests/sweep.test.js', 'command:sweep', 'tests/b.test.js'];
    const first = { branch: releaseBranch(SHA), cut: { sha: SHA, at }, head: SHA, state: 'red',
      state_at: at, row: { started: at, sha: SHA }, reds: members, repairs: [], merge_back: null,
      red_details: members.map(member => ({ member, head: SHA, origin: member.includes('sweep') ? 'sweep' : 'full',
        explanation: { message: 'original cause', output: member === 'command:sweep' ? removed : null } })),
    };
    writeRelease(work, first);
    const order = ['command:sweep', 'tests/sweep.test.js', 'command:aaa', 'command:bbb', 'tests/a.test.js', 'tests/b.test.js', 'tests/z.test.js'];
    const json = io();
    assert.equal(await run(['--json', '--dry-run'], deps({ ...json, releaseCutting: true })), 0);
    const result = JSON.parse(json.out.stdout).release;
    assert.deepEqual(result.reds, members);
    assert.deepEqual(result.red_details, order.map(member => first.red_details.find(row => row.member === member)));
    const changed = { ...first, red_details: first.red_details.map(row => row.member === 'tests/sweep.test.js'
      ? { ...row, explanation: { message: 'new measured cause', output: null } } : row) };
    const watch = io();
    const states = [changed, { ...changed, closed: 'dropped' }];
    assert.equal(await run(['--follow'], deps({ ...watch, releaseCutting: true, signals: new EventEmitter(), alive: () => false,
      sleep: async () => writeRelease(work, states.shift()) })), 1);
    const lines = watch.out.stdout.trimEnd().split('\n');
    assert.equal(lines.filter(line => line.includes('RED (7)')).length, 2);
    const causeLines = lines.filter(line => line.startsWith('mc:   '));
    assert.deepEqual(causeLines, [
      `mc:   command:sweep — original cause — output ${removed} (removed)`,
      'mc:   tests/sweep.test.js — original cause — output none',
      'mc:   command:aaa — original cause — output none',
      'mc:   command:bbb — original cause — output none',
      'mc:   tests/a.test.js — original cause — output none',
      'mc:   … and 2 more: mc deploy --json',
      `mc:   command:sweep — original cause — output ${removed} (removed)`,
      'mc:   tests/sweep.test.js — new measured cause — output none',
      'mc:   command:aaa — original cause — output none',
      'mc:   command:bbb — original cause — output none',
      'mc:   tests/a.test.js — original cause — output none',
      'mc:   … and 2 more: mc deploy --json',
    ]);
  });

  it('replaces details after a landed mend advances the release, then clears them on a green measurement', async (t) => {
    const f = releaseFixture(t);
    f.record(f.tip, { red: reds });
    const d = { ...f.d, mainRepair: requestMainRepair };
    assert.equal(await run([], d), 0);
    const before = readRelease(f.root);
    assert.deepEqual(before.red_details.map(row => [row.member, row.head]), reds.map(member => [member, f.tip]));
    const head = repairCommit(f);
    const state = { root: f.root, repo: 'memoro' };
    updateMainMends(state, entries => entries.forEach(entry => Object.assign(entry, { state: 'published', pr: 123 })));
    answerMainMend({ ...state, pr: 123, landed: true, commit: head, baseBranch: f.branch });
    const advanced = readRelease(f.root);
    assert.equal(advanced.head, head);
    assert.deepEqual(advanced.red_details, []);
    assert.deepEqual(advanced.claimed_reds, before.claimed_reds);
    const next = 'tests/next.test.js';
    requestMainRepair({ ...state, base: head, release: f.branch, files: [next], tests: [{ file: next, name: 'new assertion', error: ['new cause'] }] });
    assert.deepEqual(readRelease(f.root).red_details.map(row => [row.member, row.head, row.explanation.message]), [[next, head, 'new cause']]);
    const fake = gateFake({ head, served: head, runs: [fullRunOf(head)] });
    const shipped = await attemptRelease(readRelease(f.root), { ...d, path: f.dir, root: f.root, retry: true,
      gate: fake.gate, suites: { ...fake.suites, git: tryGit } });
    assert.equal(shipped.result, 'deployed');
    assert.deepEqual(readRelease(f.root).red_details, []);
    assert.deepEqual(readRelease(f.root).reds, []);
    assert.deepEqual(readRelease(f.root).claimed_reds, [...before.claimed_reds, next]);
  });

  it('follows release changes and the deployer log, with the exit of the watch only', async () => {
    const first = { branch: releaseBranch(SHA), cut: { sha: SHA, at }, head: SHA, state: 'red',
      state_at: at, row: { started: at, sha: SHA }, reds, repairs: [], merge_back: null };
    const log = join(work, 'release-deploy.log');
    writeFileSync(log, 'deploy progress\n');
    const out = io();
    const signals = new EventEmitter();
    const states = [
      { ...first, state: 'measuring', head: LIVE },
      { ...first, state: 'green', head: LIVE },
      { ...first, state: 'deploying', head: LIVE, deployer: { pid: 42, log } },
      { ...first, state: 'deployed', head: LIVE, build: 11, merge_back: 19 },
      { ...first, state: 'deployed', head: LIVE, build: 11, merge_back: 19, closed: 'merged' },
    ];
    writeRelease(work, first);
    const d = deps({ ...out, releaseCutting: true, signals, alive: () => false, sleep: async () => writeRelease(work, states.shift()) });
    try {
      assert.equal(await run(['--follow'], d), 0);
      assert.deepEqual(out.out.stdout.trimEnd().split('\n'), [
        'mc: release/1a2b3c4 is open — cut 2026-11-23 01:10, 0 repairs landed',
        'mc: full run of 1a2b3c4 (the release head): RED (2): command:sql:budgets:check, tests/lib/money.test.js — a repair is on its way',
      'mc:   command:sql:budgets:check — no diagnostic recorded — output none',
      'mc:   tests/lib/money.test.js — no diagnostic recorded — output none',
        'mc: full run of 9f8e7d6 (the release head): measuring since 2026-11-23 01:10',
        'mc: full run of 9f8e7d6 (the release head): green — the suites run against a local server of it',
        'mc: deploying 9f8e7d6 since 2026-11-23 01:10',
        'deploy progress',
        'mc: deployed as build 11; going back to main through memoro#19',
      ]);
      writeRelease(work, first);
      assert.equal(await run(['--follow'], { ...d, sleep: async () => signals.emit('SIGINT') }), 130);
      assert.equal(readRelease(work).state, 'red');
      assert.equal(await run(['--follow'], { ...d, sleep: async () => writeRelease(work, { ...first, closed: 'dropped' }) }), 1);
    } finally { rmSync(work, { recursive: true, force: true }); }
  });

  it('follows an open release preparation by its own log; only a typed deploy restarts it after a stop', async (t) => {
    const f = releaseFixture(t);
    f.record(f.tip, { red: reds });
    assert.equal(await run([], f.d), 0);
    const head = repairCommit(f);
    writeRelease(f.root, { ...readRelease(f.root), head, state: 'measuring', repairs: [15820] });
    const fake = gateFake({ head, served: head, runs: [fullRunOf(head)] });
    const { state, extra } = detachedPreparer(fake);
    const d = { ...f.d, ...extra, path: f.dir, root: f.root, suites: { ...extra.suites, git: tryGit } };
    const watched = io();
    const stopped = io();
    const seams = stopSeams(state, () => state.jobs[0]);
    let sawFollow;
    const result = await continueRelease({ ...d, sleep: async () => {
      const follow = run(['--follow'], { ...d, ...watched, sleep: async () => {
        assert.equal(await run(['--stop-preparation', 'hold this release'], { ...d, ...seams.deps, ...stopped }), 0);
      } });
      sawFollow = await follow;
    } });
    assert.equal(result.result, 'stopped');
    assert.equal(sawFollow, 1, watched.out.stdout);
    assert.match(watched.out.stdout, /mc: full run — measuring\nmc: the preparation .* was stopped: hold this release/u);
    assert.equal(readRelease(f.root).stop.code, 'stopped');
    assert.deepEqual(readDeployMends({ root: f.root }), []);
    assert.equal(await continueRelease(d), null, 'the runner does not restart a deliberate stop');
    const dry = io();
    assert.equal(await run(['--dry-run'], { ...d, ...dry }), 0);
    assert.match(dry.out.stdout, /was stopped: hold this release; mc deploy starts a new one/u);
    assert.equal(state.starts, 1);
    const next = io();
    assert.equal(await run([], { ...d, ...next, sleep: async () => { await state.pending(); } }), 0, next.out.stderr);
    assert.equal(state.starts, 2);
    assert.notEqual(state.jobs[0].log, state.jobs[1].log);
    assert.deepEqual(f.calls.ship, [head]);
  });

  it('gates the release head using its declaration even when main declares different suites', async () => {
    const declaration = { suites: [{ name: 'release-smoke' }], environments: { dev: { service: 'app' } } };
    const main = { schema_version: 1, suites: [{ name: 'main-smoke', argv: ['node', 'smoke.js'] }] };
    const fake = gateFake({ declared: declaration, shown: { 'origin/main': JSON.stringify(main) } });
    const result = await measureGate({ sha: SHA, path: PATH, branch: releaseBranch(SHA), deps: fake.gate, suites: fake.suites });
    assert.deepEqual(result.exercise.suites.map(({ name, state }) => [name, state]), [['release-smoke', 'ok']]);
    assert.equal(fake.calls.git.some(({ args }) => args[1] === 'origin/main:.mc/test.json'), false);
  });

  it('clears a prior technical stop when a retry hits a gate red so main-mend is queued instead of deadlocking', async (t) => {
    const f = releaseFixture(t);
    f.record(f.tip, { red: reds });
    assert.equal(await run([], f.d), 0);
    const head = repairCommit(f);
    writeRelease(f.root, {
      ...readRelease(f.root), head, state: 'measuring', repairs: [16460, 16467],
      stop: { row: '2026-11-23T01:15:00.000Z', code: 'suites', retry: false },
    });
    const fake = gateFake({
      head, served: head, runs: [fullRunOf(head)],
      suites: ['write-smoke'],
      outcomes: { 'write-smoke': 'red', 'write-smoke:tail': 'verdict: wrote a calendar export token failed — status 403\n' },
    });
    const result = await attemptRelease(readRelease(f.root), {
      ...f.d, path: f.dir, root: f.root, retry: true,
      mainRepair: requestMainRepair,
      gate: fake.gate,
      suites: { ...fake.suites, git: tryGit },
    });
    assert.equal(result.result, 'stopped');
    const after = readRelease(f.root);
    assert.equal(after.state, 'red');
    assert.equal(after.stop, null, 'the resolved prior technical stop must be cleared when entering red');
    assert.deepEqual(after.reds, ['suite:write-smoke']);
    assert.equal(after.red_details[0].explanation.message, 'wrote a calendar export token failed — status 403');
    assert.equal(after.red_details[0].head, head);
    assert.deepEqual(
      readMainMends({ root: f.root, repo: 'memoro' }).map(({ state, file, base, release_branch }) => [state, file, base, release_branch]),
      [['queued', 'suite:write-smoke', head, f.branch]],
    );
  });

  it('clears a prior technical stop when a retry passes its gate and enters deploying', async (t) => {
    const f = releaseFixture(t);
    f.record(f.tip, { red: reds });
    assert.equal(await run([], f.d), 0);
    const head = repairCommit(f);
    writeRelease(f.root, {
      ...readRelease(f.root), head, state: 'measuring', repairs: [16460, 16467],
      stop: { row: '2026-11-23T01:15:00.000Z', code: 'suites', retry: false },
    });
    const fake = gateFake({ head, served: head, runs: [fullRunOf(head)], suites: ['write-smoke'] });
    const result = await attemptRelease(readRelease(f.root), {
      ...f.d, path: f.dir, root: f.root, retry: true,
      gate: fake.gate,
      suites: { ...fake.suites, git: tryGit },
    });
    assert.equal(result.result, 'deployed');
    const after = readRelease(f.root);
    assert.equal(after.state, 'deploying');
    assert.equal(after.stop, null, 'the resolved prior technical stop must be cleared when entering deploying');
    assert.deepEqual(f.calls.ship, [head]);
  });

  it('reports suite reds and stops accurately and exits --follow on a spent retry', async () => {
    const base = {
      branch: releaseBranch(SHA), cut: { sha: SHA, at }, head: SHA, state: 'red',
      state_at: at, row: { started: at, sha: SHA }, reds: ['suite:write-smoke'],
      suite_reds: [{ name: 'write-smoke', sha: SHA }], repairs: [16460, 16467], merge_back: null,
    };
    assert.equal(
      releaseStateLine(base),
      'mc: suites of 1a2b3c4 (the release head): RED (1): suite:write-smoke — a repair is on its way',
    );
    assert.equal(
      releaseStateLine({ ...base, stop: { row: at, code: 'suites', retry: false } }),
      'mc: 1a2b3c4 (the release head): stopped (suites) — a deploy repair is on its way',
    );
    assert.equal(
      releaseStateLine({ ...base, state: 'measuring', stop: { row: at, code: 'deployer', retry: true } }),
      'mc: 1a2b3c4 (the release head): stopped (deployer) — automatic retry spent; waiting on Martin',
    );

    const spent = { ...base, state: 'measuring', stop: { row: at, code: 'deployer', retry: true } };
    writeRelease(work, spent);
    const out = io();
    const dry = io();
    try {
      const followCode = await run(['--follow'], deps({
        ...out, releaseCutting: true, alive: () => false,
        sleep: async () => assert.fail('--follow must not poll forever on a spent retry'),
      }));
      assert.equal(followCode, 1);
      assert.match(out.out.stdout, /stopped \(deployer\) — automatic retry spent; waiting on Martin/u);

      const dryCode = await run(['--dry-run'], deps({ ...dry, releaseCutting: true, alive: () => false }));
      assert.equal(dryCode, 0);
      assert.doesNotMatch(dry.out.stdout, /it ships by itself when it is green/u);
      assert.match(dry.out.stdout, /mc deploy --accept-red|mc deploy --drop-release/u);
    } finally { rmSync(work, { recursive: true, force: true }); }
  });
});

// The rehearsal on staging. The fake deployer is a staging and a production that
// hold a commit and applied migrations; the rehearsal's own code runs for real.
function stagingWorld({ applied = ['0001'], failure = null, schedule = [] } = {}) {
  const world = {
    failure, schedule, calls: [], deploys: [], marks: {},
    production: { main: [...applied] },
    staging: { commit: LIVE, migrations: { main: [...applied] } },
  };
  world.ops = () => ({
    supports: async () => true,
    state: async () => structuredClone({ staging: world.staging, production: { migrations: world.production } }),
    pause: async () => { world.calls.push('pause'); },
    purge: async () => { world.calls.push('purge'); },
    resume: async () => { world.calls.push('resume'); },
    bookmarks: async () => {
      const id = `bm-${Object.keys(world.marks).length + 1}`;
      world.marks[id] = structuredClone(world.staging.migrations.main);
      return { main: id };
    },
    restore: async (databases) => { world.calls.push('restore'); world.staging.migrations = { main: [...world.marks[databases.main]] }; },
    rebuild: async () => { world.calls.push('rebuild'); world.staging = { commit: null, migrations: { main: [] } }; },
    migrate: async (migrations) => { world.staging.migrations = structuredClone(migrations); },
    deploy: async (commit, { pinsOut } = {}) => {
      world.deploys.push(commit);
      if (world.failure && commit !== LIVE) return world.failure;
      world.staging.commit = commit;
      if (pinsOut) writeFileSync(pinsOut, '{}');
      return { ok: true };
    },
    check: async ({ known }) => {
      const failed = world.schedule.filter((name) => !known.includes(name));
      return failed.length ? { state: 'red', reason: failed.join(', ') } : { state: 'green' };
    },
    close: async () => {},
  });
  return world;
}

const rehearsalInUse = () => bindRehearsal(work, SHA);

/** `mc deploy` against a fake staging, with what reached the repair. */
async function rehearsed(argv, world, extra = {}) {
  const repairs = [];
  const result = await attempt(argv, {
    extra: {
      missingStagingKeys: () => [],
      stagingOps: world.ops,
      mainRepair: (request) => { repairs.push(request); return { created: ['m1'], open: [] }; },
      readMainMends: () => [{ id: 'm1', state: 'queued' }],
      ...extra,
    },
  });
  return { ...result, repairs };
}

describe('mc deploy — staging starts where production stands', () => {
  const production = ['0001', '0002'];
  for (const [name, before, bookmarks, how] of [
    ['a failed rehearsal left its commit and migration', { commit: TIP, main: ['0001', '0002', '0009'] }, production, 'restored'],
    ['a production deploy stopped after its migrations', { commit: TIP, main: ['0001'] }, ['0001'], 'restored'],
    ['a release went past the rehearsal', { commit: LOW, main: ['0001'] }, ['0001'], 'restored'],
    ['a bookmark was never kept', { commit: LOW, main: ['0001', '0009'] }, null, 'rebuilt'],
    ['the bookmark is older than 29 days', { commit: LOW, main: ['0001'] }, 'old', 'rebuilt'],
  ]) {
    it(`${name}: ends at production's commit and migrations`, async () => {
      const world = stagingWorld({ applied: production });
      world.staging = { commit: before.commit, migrations: { main: before.main } };
      world.marks.kept = Array.isArray(bookmarks) ? bookmarks : ['0001'];
      const age = bookmarks === 'old' ? 30 : 1;
      const at = new Date(Date.parse('2026-09-02T00:00:00Z') - age * 86_400_000).toISOString();
      const result = await startingPoint({
        ops: world.ops(), live: LIVE, now: () => Date.parse('2026-09-02T00:00:00Z'),
        bookmarks: bookmarks ? { at, sha: LOW, databases: { main: 'kept' } } : null,
      });
      assert.equal(result.how, how);
      assert.deepEqual(world.staging, { commit: LIVE, migrations: { main: production } });
      assert.deepEqual(world.deploys, [LIVE]);
      if (how === 'restored') assert.deepEqual(world.calls, ['pause', 'purge', 'restore']);
    });
  }
});

describe('mc deploy — the rehearsal before production', () => {
  it('until the first green --rehearse the reading says it is not in use, and no staging is touched', async () => {
    const world = stagingWorld();
    const before = await rehearsed([], world);
    assert.equal(before.code, 0, before.out.stderr);
    assert.match(before.out.stdout, /staging is not in use yet — mc deploy --rehearse makes the first one/u);
    assert.deepEqual([world.deploys, before.spawned.length], [[], 1]);
  });

  it('--rehearse rehearses, ships nothing and makes the rehearsal bind', async () => {
    const world = stagingWorld();
    const first = await rehearsed(['--rehearse'], world);
    assert.equal(first.code, 0, first.out.stderr);
    assert.deepEqual([first.started.length, first.spawned.length], [0, 0]);
    assert.equal(world.deploys.at(-1), SHA);
    assert.equal(readRehearsal(work).in_use.sha, SHA);
  });

  it('a network fault while staging is migrated is the provider\'s, and a migration that fails is not', () => {
    const out = (cause, ...more) => ['▸ Apply pending main D1 migrations', '✗ Deploy failed', 'wrangler d1 migrations apply failed', ...more, `  Cause   ${cause}`].join('\n');
    const lost = readStagingDeploy({ status: 1, out: out('fetch failed — a network fault, not the build') });
    assert.deepEqual([lost.provider, lost.migration, lost.reason], [true, null, 'fetch failed']);
    const broken = readStagingDeploy({ status: 1, out: out('no such column: x', 'Migration failed: main/0002') });
    assert.deepEqual([broken.provider, broken.migration, broken.reason], [false, 'main/0002', 'no such column: x']);
  });

  it('a stopped rehearsal asks for no deploy mend, whose retry would ship', async () => {
    const mends = [];
    const queueRepair = (request) => { mends.push(request); return null; };
    const world = stagingWorld({ failure: { ok: false, provider: true, step: 'wrangler deploy', reason: 'Cloudflare did not answer' } });
    assert.equal((await rehearsed(['--rehearse'], world, { queueRepair })).code, 1);
    const crashed = { queueRepair, startPreparer: () => ({ pid: null, error: 'no process' }) };
    assert.notEqual((await rehearsed(['--rehearse'], stagingWorld(), crashed)).code, 0);
    assert.deepEqual(mends, []);
    assert.notEqual((await rehearsed([], stagingWorld(), crashed)).code, 0);
    assert.equal(mends.length, 1, 'the same stop of a deploy that ships');
  });

  it('green ships the same commit, with the rehearsal\'s images, and keeps staging\'s bookmarks', async () => {
    rehearsalInUse();
    const world = stagingWorld();
    const green = await rehearsed([], world);
    assert.equal(green.code, 0, green.out.stderr);
    assert.match(green.out.stdout, /rehearsal of \w{7} green in \d+ min — deploying to production/u);
    assert.deepEqual([world.deploys.at(-1), green.started[0].sha, green.spawned[0].sha], [SHA, SHA, SHA]);
    assert.ok(green.spawned[0].env.MEMORO_DEPLOY_PINS_IN, 'production reads the images the rehearsal built');
    assert.equal(green.spawned[0].env.MEMORO_DEPLOY_PINS_IN, green.started[0].pins);
    assert.equal(readRehearsal(work).bookmarks.sha, SHA);
    assert.equal(green.row.rehearsal, 'green');
  });

  for (const [name, argv, failure, state, tries] of [
    ['red', [], { ok: false, provider: false, step: 'wrangler deploy', reason: 'startup limit' }, 'red', 1],
    ['red under --accept-red', ['--accept-red', 'known'], { ok: false, provider: false, step: 'wrangler deploy', reason: 'startup limit' }, 'red', 1],
    ['could not run, tried once more', [], { ok: false, provider: true, step: 'wrangler deploy', reason: 'Cloudflare did not answer' }, 'could-not-run', 2],
  ]) {
    it(`${name}: production's deployer never starts`, async () => {
      rehearsalInUse();
      const world = stagingWorld({ failure });
      const result = await rehearsed(argv, world);
      assert.equal(result.code, 1);
      assert.deepEqual([result.started.length, result.spawned.length], [0, 0]);
      assert.equal(world.deploys.filter((sha) => sha === SHA).length, tries);
      assert.equal(result.row.rehearsal, state);
      // A red goes to the repair a red suite gets; a fault at the provider is not in the commit.
      assert.deepEqual(result.repairs.map(({ suites }) => suites.map(({ name: suite }) => suite)),
        state === 'red' ? [['rehearsal']] : []);
      assert.match(`${result.out.stdout}${result.out.stderr}`, state === 'red'
        ? /red: wrangler deploy \(startup limit\) — production unchanged, a repair is on its way/u
        : /could not run: Cloudflare did not answer, twice — production unchanged/u);
    });
  }

  it('a schedule error that is not on the desk\'s list is red every time, and the rehearsal adds nothing', async () => {
    rehearsalInUse();
    const world = stagingWorld({ schedule: ['nightly: sweep'] });
    for (let time = 0; time < 2; time += 1) {
      const result = await rehearsed([], world);
      assert.deepEqual([result.code, result.started.length, result.row.rehearsal], [1, 0, 'red']);
      assert.deepEqual(readRehearsal(work).known_schedule_errors, []);
    }
    const listed = await rehearsed(['--known-schedule-error', 'nightly: sweep', '--reason', 'no mail on staging'], world);
    assert.equal(listed.code, 0, listed.out.stderr);
    const after = await rehearsed([], world);
    assert.deepEqual([after.code, after.started.length], [0, 1], after.out.stderr);
  });

  it('a red migration queues one repair on main, and the next deploy waits until it has landed', async () => {
    rehearsalInUse();
    const failure = { ok: false, provider: false, step: 'migrations', reason: 'no such column: x', migration: 'main/0002' };
    const world = stagingWorld({ failure });
    const first = await rehearsed([], world);
    assert.equal(first.started.length, 0);
    assert.deepEqual(first.repairs.map(({ checks }) => checks.map(({ key }) => key)), [['rehearsal:main/0002']]);

    world.failure = null;
    const waiting = await rehearsed([], world);
    assert.deepEqual([waiting.code, waiting.started.length], [1, 0]);
    assert.match(waiting.out.stderr, /waits until the repair of migration main\/0002/u);
    const landed = await rehearsed([], world, { readMainMends: () => [{ id: 'm1', state: 'landed' }] });
    assert.deepEqual([landed.code, landed.started.length], [0, 1], landed.out.stderr);
  });

  it('switched off it is not run and holds nothing, not even a failed migration\'s repair; on, it binds again', async () => {
    rehearsalInUse();
    const failure = { ok: false, provider: false, step: 'migrations', reason: 'no such column: x', migration: 'main/0002' };
    const world = stagingWorld({ failure });
    await rehearsed([], world);
    const tried = world.deploys.length;

    const unattended = await rehearsed(['--rehearsal', 'off', '--reason', 'staging is slow'], world,
      { env: { ...process.env, MC_WORK_ROOT: work, MC_HEADLESS: '1' } });
    assert.deepEqual([unattended.code, readRehearsal(work).off], [1, null]);
    assert.equal((await rehearsed(['--rehearsal', 'off'], world)).code, 2, 'off says why');

    assert.equal((await rehearsed(['--rehearsal', 'off', '--reason', 'staging is slow'], world)).code, 0);
    const off = await rehearsed([], world);
    assert.deepEqual([off.code, off.started.length, world.deploys.length], [0, 1, tried], off.out.stderr);
    assert.match(off.out.stdout, /switched off since .* \(staging is slow\) — mc deploy --rehearsal on/u);

    assert.equal((await rehearsed(['--rehearsal', 'on'], world)).code, 0);
    const on = await rehearsed([], world);
    assert.deepEqual([on.code, on.started.length], [1, 0]);
    assert.match(on.out.stderr, /waits until the repair of migration main\/0002/u);
  });

  it('without staging\'s model keys no deploy is rehearsed or stopped, and the reading names the missing ones', async () => {
    rehearsalInUse();
    const store = join(work, 'keys.env');
    writeFileSync(store, 'STAGING_OPENAI_API_KEY=a\nSTAGING_ANTHROPIC_API_KEY=\n');
    const lacking = { missingStagingKeys: undefined, env: { ...process.env, MC_WORK_ROOT: work, MC_HEADLESS: '', MC_KEYS_FILE: store } };
    const world = stagingWorld({ failure: { ok: false, provider: false, step: 'wrangler deploy', reason: 'startup limit' } });
    const shipped = await rehearsed([], world, lacking);
    assert.deepEqual([shipped.code, shipped.started.length, world.deploys], [0, 1, []], shipped.out.stderr);
    assert.match(shipped.out.stdout, /not rehearsed: staging has no STAGING_ANTHROPIC_API_KEY, STAGING_GOOGLE_AI_API_KEY$/mu);

    const asked = await rehearsed(['--rehearse'], world, lacking);
    assert.deepEqual([asked.code, world.deploys], [1, []]);

    writeFileSync(store, 'STAGING_OPENAI_API_KEY=a\nSTAGING_ANTHROPIC_API_KEY=b\nSTAGING_GOOGLE_AI_API_KEY=c\n');
    const bound = await rehearsed([], world, lacking);
    assert.deepEqual([bound.code, bound.started.length, bound.row.rehearsal], [1, 0, 'red']);
  });

  it('--without-rehearsal goes past a rehearsal that could not run, for a person only, and past no red', async () => {
    rehearsalInUse();
    const world = stagingWorld({ failure: { ok: false, provider: false, step: 'wrangler deploy', reason: 'startup limit' } });
    await rehearsed([], world);
    const pastRed = await rehearsed(['--without-rehearsal', 'in a hurry'], world);
    assert.deepEqual([pastRed.code, pastRed.started.length], [1, 0]);
    assert.match(pastRed.out.stderr, /does not go past a red/u);

    world.failure = { ...world.failure, provider: true };
    await rehearsed([], world);
    const unattended = await rehearsed(['--without-rehearsal', 'the provider is down'], world,
      { env: { ...process.env, MC_WORK_ROOT: work, MC_HEADLESS: '1' } });
    assert.deepEqual([unattended.code, unattended.started.length], [1, 0]);

    const tried = world.deploys.length;
    const person = await rehearsed(['--without-rehearsal', 'the provider is down'], world);
    assert.deepEqual([person.code, person.started.length, world.deploys.length], [0, 1, tried], person.out.stderr);
    assert.deepEqual([person.row.rehearsal, person.row.rehearsal_why], ['skipped', 'the provider is down']);
  });
});

// A release's own checks: the rehearsal's green files leave main once their
// release has shipped. The repository is the model's, the check file made up.
describe('mc deploy — a release brings one check of its own', () => {
  const CROP = 'tests/release-checks/photo-crop.mjs';

  /** A memoro whose main carries release checks, a fake staging that runs what mc does not skip, and a fake forge. */
  function fixture(t, { files = [CROP] } = {}) {
    const fx = makeTempRepo({ name: 'release-check' });
    t.after(fx.cleanup);
    const env = { ...process.env, MC_HOME: fx.mcHome, MC_WORK_ROOT: work, MC_HEADLESS: '' };
    const state = { live: fixtureGit(fx.dir, 'rev-parse HEAD'), verdict: 'green', unrun: [], ran: [], prs: [], forgeDown: false };
    const commit = (name, body = `// ${name}\n`) => {
      mkdirSync(join(fx.dir, dirname(name)), { recursive: true });
      writeFileSync(join(fx.dir, name), body);
      fixtureGit(fx.dir, `add ${name}`);
      fixtureGit(fx.dir, 'commit -qm change');
      fixtureGit(fx.dir, 'push -q origin main');
    };
    for (const file of files) commit(file);
    const world = stagingWorld();
    const ops = () => ({
      ...world.ops(),
      check: async ({ skip }) => {
        const run = fixtureGit(fx.dir, 'ls-files tests/release-checks').split('\n').filter((file) => file && !skip.includes(file));
        state.ran.push(run);
        if (state.verdict === 'red') return { state: 'red', reason: 'this release: photo crop' };
        const green = state.verdict === 'green' ? run.filter((file) => !state.unrun.includes(file)) : [];
        return { state: 'green', ...(green.length ? { green } : {}) };
      },
    });
    const gh = (args) => {
      if (state.forgeDown) return { ok: false, text: 'the forge does not answer' };
      const head = args[args.indexOf('--head') + 1];
      if (args[1] === 'list') return { ok: true, stdout: JSON.stringify(state.prs.filter((pr) => pr.head === head)) };
      const pr = { head, state: 'OPEN', url: `https://forge.invalid/memoro/pull/${17201 + state.prs.length}` };
      state.prs.push(pr);
      return { ok: true, stdout: pr.url };
    };
    let change = 0;
    const ship = async () => {
      change += 1;
      commit(`src/change-${change}.js`);
      const sha = fixtureGit(fx.dir, 'rev-parse HEAD');
      const fake = { runs: [fullRunOf(sha)], head: sha, served: sha, origin: sha };
      const result = await rehearsed([], world, {
        env, repos: [{ name: 'memoro', path: fx.dir }], git: tryGit, missingStagingKeys: () => [], stagingOps: ops, gh, merge: async () => 0,
        fetchVersion: async () => ({ commit: state.live, build: 812 }), nightly: nightlyOn(sha),
        gate: gateFake(fake).gate, suites: gateFake(fake).suites,
      });
      if (result.code === 0) state.live = sha;
      return { ...result, sha };
    };
    bindRehearsal(work, state.live);
    world.staging.commit = state.live;
    /** What each removal branch takes out of main. */
    const removes = () => fixtureGit(fx.dir, 'ls-remote --heads origin').split('\n').map((line) => line.split('refs/heads/')[1])
      .filter((branch) => branch?.startsWith('release-checks/')).map((branch) => {
        fixtureGit(fx.dir, `fetch -q origin ${branch}`);
        const changed = (filter) => fixtureGit(fx.dir, `diff --name-only ${filter} origin/main...FETCH_HEAD`).split('\n').filter(Boolean);
        // Every path the branch changes is one it deletes.
        assert.deepEqual(changed(''), changed('--diff-filter=D'));
        return changed('');
      });
    return { fx, state, commit, ship, removes };
  }

  it('red stops the release, and nothing is recorded or removed', async (t) => {
    const f = fixture(t);
    f.state.verdict = 'red';
    const stopped = await f.ship();
    assert.notEqual(stopped.code, 0);
    assert.deepEqual([f.state.ran, stopped.spawned.length, f.state.prs.length, f.removes()], [[[CROP]], 0, 0, []]);
    assert.equal(readRehearsal(work).release_checks, undefined);
  });

  it('green ships it and opens one removal naming that file alone; until it lands it is not run again', async (t) => {
    const other = 'tests/release-checks/other.mjs';
    const f = fixture(t, { files: [CROP, other] });
    f.state.unrun = [other];
    const first = await f.ship();
    assert.equal(first.code, 0, first.out.stderr);
    assert.match(first.out.stdout, new RegExp(`mc: 1 release check was green and shipped with ${first.sha.slice(0, 7)} — its removal is opened as memoro#17201`, 'u'));
    assert.deepEqual(f.removes(), [[CROP]]);

    const second = await f.ship();
    assert.equal(second.code, 0, second.out.stderr);
    assert.deepEqual([f.state.ran.at(-1), f.state.prs.length, f.removes()], [[other], 1, [[CROP]]]);
    assert.match(second.out.stdout, /1 release check shipped green and is still in main — its removal is opened as memoro#17201/u);
  });

  it('a removal that could not be opened, or was closed, is opened by the next shipped release', async (t) => {
    const f = fixture(t);
    f.state.forgeDown = true;
    const first = await f.ship();
    assert.equal(first.code, 0, first.out.stderr);
    assert.match(first.out.stderr, /its removal was not opened \(.*\); the next shipped release opens it/u);
    assert.equal(f.state.prs.length, 0);

    f.state.forgeDown = false;
    assert.equal((await f.ship()).code, 0);
    assert.deepEqual([f.state.ran.at(-1), f.state.prs.length, f.removes()], [[], 1, [[CROP]]]);

    f.state.prs[0].state = 'CLOSED';
    assert.equal((await f.ship()).code, 0);
    assert.deepEqual(f.state.prs.map((pr) => pr.state), ['CLOSED', 'OPEN']);
    assert.notEqual(f.state.prs[1].head, f.state.prs[0].head);
  });

  it('a check that did not run is never removed, and an open removal takes a later one in', async (t) => {
    const f = fixture(t);
    f.state.verdict = 'not run';
    assert.equal((await f.ship()).code, 0);
    assert.deepEqual([f.state.prs.length, f.removes()], [0, []]);

    f.state.verdict = 'green';
    assert.equal((await f.ship()).code, 0);
    const later = 'tests/release-checks/later.mjs';
    f.commit(later);
    assert.equal((await f.ship()).code, 0);
    assert.deepEqual([f.state.ran.at(-1), f.state.prs.length], [[later], 1]);
    assert.deepEqual(f.removes(), [[later, CROP]]);
  });

  it('a changed file is another check: it runs again', async (t) => {
    const f = fixture(t);
    assert.equal((await f.ship()).code, 0);
    f.commit(CROP, '// changed\n');
    f.state.verdict = 'not run';
    assert.equal((await f.ship()).code, 0);
    assert.deepEqual(f.state.ran.at(-1), [CROP]);
  });

  it('a commit with no such file ships as before', async (t) => {
    const f = fixture(t, { files: [] });
    const done = await f.ship();
    assert.equal(done.code, 0, done.out.stderr);
    assert.doesNotMatch(done.out.stdout + done.out.stderr, /release check/u);
    assert.deepEqual([f.state.ran, f.state.prs.length, f.removes(), readRehearsal(work).release_checks], [[[]], 0, [], undefined]);
  });

  it('the checks\' output names the green files, and only files under tests/release-checks', () => {
    const out = ['✔ this release: crop (a/b) — ok', `green release check: ${CROP}`, 'green release check: src/index.js',
      'green release check: tests/release-checks/../../x.mjs', 'verdict: rehearsal checks ok'].join('\n');
    assert.deepEqual(readChecks({ status: 0, out }), { state: 'green', green: [CROP] });
    assert.deepEqual(readChecks({ status: 0, out: 'verdict: rehearsal checks ok' }), { state: 'green' });
  });
});
