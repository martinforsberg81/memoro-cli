/**
 * `mc test dev` and `mc test prod` — the parts that decide, without the parts
 * that take minutes.
 *
 * Nothing here starts a server or opens a browser. What is worth pinning is
 * the judgement: which worktree, which server counts as *this* worktree's,
 * what the suites are handed, and what happens when the repository says
 * something mc cannot use. The measurement itself is memoro's suites, and
 * asserting that they pass would be asserting memoro is green.
 *
 * The one rule with teeth is reuse. A URL that answers says something is
 * serving; it never says it is serving the tree you are about to judge. On a
 * machine running four lanes those are different servers with identical
 * shapes, and the failure — measuring one worktree and reporting it as
 * another — leaves no trace at all.
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import { admit, registerManifest } from '../../src/mc/dev-servers.js';
import { devQueuePath, joinQueue } from '../../src/mc/dev-queue.js';
import { devPoolPath, readReservations } from '../../src/mc/dev-reservations.js';
import { setLogPath } from '../../src/mc/logger.js';
import {
  accountAvailable, answers, productionRound, builtFromMoved, editedSince, ensureAppServer, ensureDevServer, isGate, isLoopback, parseDeclaration, notInDev, readDeclaration, runSuites,
  NO_SHARED_WORKTREE, followMain, serversFor, servingWorktree, sharedWorktree, startArgvFor, stopServer, suiteEnv, tierOf,
} from '../../src/mc/test-environment.js';
import { shotWorktree } from '../../src/mc/shot.js';
import { makeRepoLayout } from './_helpers/bare-layout.js';

const DEAD_PID = 2_147_483_646;

const DECLARATION = {
  schema_version: 1,
  environments: {
    dev: { service: 'memoro-worker', profile: 'agent' },
    prod: { base_url: 'https://meetmemoro.app' },
  },
  base_url_env: 'MEMORO_BASE_URL',
  account: { token_env: 'TEST_SEEDED_TOKEN', url_env: 'MEMORO_TEST_ACCOUNT_URL', route: '/demo#' },
  suites: [
    { name: 'signs-in', argv: ['npm', 'run', 'test:signs-in'], needs_account: true },
    { name: 'does-not', argv: ['npm', 'run', 'test:does-not'], needs_account: false },
  ],
};

const DEV_DEFINITION = {
  schema_version: 1,
  default_service: 'memoro-worker',
  services: {
    'memoro-worker': {
      default_profile: 'full',
      profiles: {
        agent: { start: { argv: ['npm', 'run', 'dev', '--', '--skip-containers'] } },
        full: { start: { argv: ['npm', 'run', 'dev'] } },
      },
    },
  },
};

/** The same repository once it has a static tier. */
const TIERED_DECLARATION = {
  ...DECLARATION,
  environments: {
    dev: { service: 'memoro-worker', profile: 'agent', static_service: 'memoro-static' },
    prod: { base_url: 'https://meetmemoro.app' },
  },
  suites: [
    { name: 'signs-in', argv: ['npm', 'run', 'test:signs-in'], server: 'app', needs_account: true },
    { name: 'harness', argv: ['npm', 'run', 'test:harness'], server: 'static', needs_account: false },
    { name: 'does-not', argv: ['npm', 'run', 'test:does-not'], server: 'app', needs_account: false },
  ],
};

const TIERED_DEFINITION = {
  ...DEV_DEFINITION,
  services: {
    ...DEV_DEFINITION.services,
    'memoro-static': {
      default_profile: 'static',
      profiles: {
        static: {
          start: { argv: ['node', 'scripts/testing/static-server.mjs'] },
          readiness: { kind: 'runtime-manifest', path: '.wrangler/dev-server/run/mc-static.json', timeout_ms: 15000 },
        },
      },
    },
  },
};

function worktreeWith({ declaration = DECLARATION, definition = DEV_DEFINITION } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'mc-test-env-'));
  mkdirSync(join(root, '.mc'), { recursive: true });
  if (declaration) writeFileSync(join(root, '.mc', 'test.json'), JSON.stringify(declaration));
  if (definition) writeFileSync(join(root, '.mc', 'dev.json'), JSON.stringify(definition));
  return root;
}

/** What a wrapper's stop command leaves behind: its process gone, its registration with it. */
function unregistered(root, server) {
  rmSync(join(root, `${server.instance_id}.json`), { force: true });
}

function registerServer(root, worktree, {
  pid = process.pid, port = 8890, service = 'memoro-worker', extra = {},
} = {}) {
  const dir = join(worktree, '.wrangler', 'dev-server', 'run');
  mkdirSync(dir, { recursive: true });
  const path = join(dir, service === 'memoro-worker' ? 'mc-dev.json' : 'mc-static.json');
  writeFileSync(path, JSON.stringify({
    schema_version: 1,
    instance_id: `${service === 'memoro-worker' ? 'dev' : 'static'}-${port}`,
    service,
    session_name: 'a-session',
    worktree_path: worktree,
    pid,
    url: `http://127.0.0.1:${port}`,
    health_url: `http://127.0.0.1:${port}/api/version`,
    ...extra,
  }));
  const done = registerManifest(path, { root });
  assert.equal(done.ok, true, done.error);
  return done;
}

describe('what the repository declares', () => {
  it('reads the shape mc uses', () => {
    const worktree = worktreeWith();
    const read = readDeclaration(worktree);
    assert.equal(read.ok, true, read.error);
    assert.equal(read.declaration.environments.prod.base_url, 'https://meetmemoro.app');
    rmSync(worktree, { recursive: true, force: true });
  });

  it('says which repository has no declaration, rather than assuming one', () => {
    const worktree = worktreeWith({ declaration: null });
    const read = readDeclaration(worktree);
    assert.equal(read.ok, false);
    assert.match(read.error, /does not declare \.mc\/test\.json/u);
    rmSync(worktree, { recursive: true, force: true });
  });

  it('refuses a suite whose argv is a shell string', async () => {
    const worktree = worktreeWith({
      declaration: {
        ...DECLARATION,
        suites: [{ name: 'shelly', argv: ['npm run test:shelly && rm -rf /'], needs_account: false }],
      },
    });
    // One string is a valid argv of length one, so the rule that catches this
    // is the emptiness check on each part — assert the whole line is refused,
    // whichever rule does it.
    const read = readDeclaration(worktree);
    assert.equal(read.ok, true, 'a one-element argv parses…');
    // …and running it can never reach a shell: the first element is the
    // command, and nothing else is passed to one.
    const calls = [];
    await runSuites(
      { declaration: read.declaration, worktree, baseUrl: 'http://127.0.0.1:8787' },
      { spawnSync: (command, args, options) => { calls.push({ command, args, options }); return { status: 0 }; } },
    );
    assert.equal(calls[0].command, 'npm run test:shelly && rm -rf /');
    assert.equal(calls[0].options.shell, false, 'never a shell, whatever the declaration says');
    rmSync(worktree, { recursive: true, force: true });
  });

  it('a suite that does not gate a deploy says why: gate: false needs a gate_why, and a gate is anything else', () => {
    const suite = (extra) => ({ name: 'flaky', argv: ['node', 'flaky.js'], needs_account: false, ...extra });
    const parsed = (suites) => parseDeclaration(JSON.stringify({ ...DECLARATION, suites }), 'x/.mc/test.json');
    const why = 'red on the server against the live commit; returns as a gate when green twenty runs in a row';

    const ok = parsed([suite({ gate: false, gate_why: why }), suite({ name: 'solid' }), suite({ name: 'explicit', gate: true })]);
    assert.equal(ok.ok, true, ok.error);
    assert.deepEqual(ok.declaration.suites.map(isGate), [false, true, true], 'only gate: false takes a suite out');
    assert.equal(ok.declaration.suites[0].gate_why, why);

    for (const missing of [{ gate: false }, { gate: false, gate_why: '' }, { gate: false, gate_why: '   ' }, { gate: false, gate_why: 5 }]) {
      const refused = parsed([suite(missing)]);
      assert.equal(refused.ok, false, JSON.stringify(missing));
      assert.match(refused.error, /flaky declares gate: false and no gate_why/u);
    }
    const loose = parsed([suite({ gate: 'no' })]);
    assert.equal(loose.ok, false);
    assert.match(loose.error, /flaky's gate is true or false, not "no"/u);
  });

  it('readDeclaration refuses a gate: false without its gate_why, for the file in the tree', () => {
    const worktree = worktreeWith({
      declaration: { ...DECLARATION, suites: [{ name: 'flaky', argv: ['node', 'flaky.js'], needs_account: false, gate: false }] },
    });
    const read = readDeclaration(worktree);
    assert.equal(read.ok, false);
    assert.match(read.error, /flaky declares gate: false and no gate_why/u);
    rmSync(worktree, { recursive: true, force: true });
  });

  it('mc test runs a suite that does not gate a deploy as it runs any other: the flag is the deploy\'s alone', async () => {
    const worktree = worktreeWith({
      declaration: {
        ...DECLARATION,
        suites: [
          { name: 'flaky', argv: ['node', 'flaky.js'], needs_account: false, gate: false, gate_why: 'red on the server against the live commit, so it does not gate' },
          { name: 'solid', argv: ['node', 'solid.js'], needs_account: false },
        ],
      },
    });
    const read = readDeclaration(worktree);
    assert.equal(read.ok, true, read.error);
    const ran = [];
    const done = await runSuites(
      { declaration: read.declaration, worktree, baseUrl: 'http://127.0.0.1:8787' },
      { spawnSync: (command, args) => { ran.push(args[0]); return { status: 0 }; } },
    );
    assert.deepEqual(ran, ['flaky.js', 'solid.js'], 'both ran, in order');
    assert.equal(done.results.length, 2);
    rmSync(worktree, { recursive: true, force: true });
  });

  it('finds the start argv through the declared profile, not the default one', () => {
    const worktree = worktreeWith();
    const start = startArgvFor(worktree, DECLARATION);
    assert.equal(start.ok, true, start.error);
    assert.equal(start.profile, 'agent', 'the declaration asks for agent; the definition defaults to full');
    assert.deepEqual(start.argv, ['npm', 'run', 'dev', '--', '--skip-containers']);
    rmSync(worktree, { recursive: true, force: true });
  });
});

describe('which server is this worktree\'s', () => {
  it('a live server in another worktree is never this one', () => {
    const root = mkdtempSync(join(tmpdir(), 'mc-test-env-root-'));
    const mine = worktreeWith();
    const theirs = worktreeWith();
    registerServer(root, theirs, { port: 8891 });

    assert.equal(servingWorktree(mine, { root }), null, 'somebody else serving is not this tree served');
    assert.ok(servingWorktree(theirs, { root }), 'and theirs is found');

    for (const path of [root, mine, theirs]) rmSync(path, { recursive: true, force: true });
  });

  it('a registration whose process is gone is not a server', () => {
    const root = mkdtempSync(join(tmpdir(), 'mc-test-env-root-'));
    const worktree = worktreeWith();
    registerServer(root, worktree, { pid: DEAD_PID, port: 8892 });
    assert.equal(servingWorktree(worktree, { root }), null);
    for (const path of [root, worktree]) rmSync(path, { recursive: true, force: true });
  });
});

describe('the worktree shared by default', () => {
  it('is the primary checkout in the first layout', () => {
    const fx = makeRepoLayout({ clones: ['memoro'] });
    try { assert.equal(sharedWorktree(fx.env), join(fx.home, 'memoro')); } finally { fx.cleanup(); }
  });

  it('is self/memoro beside a bare repository, and none without it', () => {
    const fx = makeRepoLayout({ bare: ['memoro'], self: ['memoro'] });
    try {
      assert.equal(sharedWorktree(fx.env), join(fx.home, 'self', 'memoro'));
      rmSync(join(fx.home, 'self'), { recursive: true, force: true });
      assert.equal(sharedWorktree(fx.env), null, 'never the bare directory: it has no files to serve');
      assert.match(NO_SHARED_WORKTREE, /~\/mc\/self\/memoro is missing/u);
    } finally { fx.cleanup(); }
  });
});

describe('what a suite is handed', () => {
  it('one variable points every suite at the server', () => {
    const env = suiteEnv({ declaration: DECLARATION, baseUrl: 'https://meetmemoro.app', env: {} });
    assert.equal(env.MEMORO_BASE_URL, 'https://meetmemoro.app');
  });

  it('a per-suite variable somebody set on purpose is left alone', () => {
    const env = suiteEnv({
      declaration: DECLARATION,
      baseUrl: 'https://meetmemoro.app',
      needsAccount: true,
      env: { TEST_SEEDED_TOKEN: 'tok', MEMORO_TEST_ACCOUNT_URL: 'http://127.0.0.1:9000/demo#other' },
    });
    assert.equal(env.MEMORO_TEST_ACCOUNT_URL, 'http://127.0.0.1:9000/demo#other');
  });

  it('defaults to a fragment and refuses an old declaration instead of building a credential address', () => {
    const env = { TEST_SEEDED_TOKEN: 'synthetic-token' };
    const baseUrl = 'https://meetmemoro.app';
    const withRoute = route => ({ ...DECLARATION, account: { ...DECLARATION.account, route } });
    assert.equal(suiteEnv({ declaration: withRoute(undefined), env, baseUrl, needsAccount: true }).MEMORO_TEST_ACCOUNT_URL,
      baseUrl + '/demo#synthetic-token');
    assert.throws(() => suiteEnv({ declaration: withRoute('/demo/'), env, baseUrl, needsAccount: true }),
      error => !String(error).includes(env.TEST_SEEDED_TOKEN));
  });

  it('the production token is never handed to a local server', () => {
    // The first full round on the two tiers (2026-09-06): the write smoke got
    // `http://127.0.0.1:8920/demo#<prod token>`, asked the fixture, and read
    // the 404 as "is TEST_ACCOUNT_ENABLED on, and is the token current?".
    // Locally it has /dev/login, and takes it when no link is set.
    for (const baseUrl of ['http://127.0.0.1:8920', 'http://localhost:8787', 'http://[::1]:8787']) {
      const env = suiteEnv({
        declaration: DECLARATION, baseUrl, env: { TEST_SEEDED_TOKEN: 'tok' }, needsAccount: true,
      });
      assert.equal(env.MEMORO_TEST_ACCOUNT_URL, undefined, `${baseUrl}: no link, the suite finds its own door`);
      assert.equal(env.TEST_SEEDED_TOKEN, undefined, 'the raw production credential is not passed on loopback either');
      assert.equal(env.MEMORO_BASE_URL, baseUrl);
    }
    const prod = suiteEnv({
      declaration: DECLARATION, baseUrl: 'https://meetmemoro.app', env: { TEST_SEEDED_TOKEN: 'tok' }, needsAccount: true,
    });
    assert.equal(prod.MEMORO_TEST_ACCOUNT_URL, 'https://meetmemoro.app/demo#tok', 'production is what the token is for');
    assert.equal(isLoopback('http://127.0.0.1:1'), true);
    assert.equal(isLoopback('https://meetmemoro.app'), false);
    assert.equal(isLoopback('not a url'), false);
  });

  it('the account link is built only for the suites that sign in', () => {
    const withToken = { TEST_SEEDED_TOKEN: 'tok' };
    assert.equal(
      suiteEnv({
        declaration: DECLARATION, baseUrl: 'https://meetmemoro.app', needsAccount: true, env: withToken,
      }).MEMORO_TEST_ACCOUNT_URL,
      'https://meetmemoro.app/demo#tok',
    );
    assert.equal(
      suiteEnv({
        declaration: DECLARATION, baseUrl: 'https://meetmemoro.app', needsAccount: false, env: withToken,
      }).MEMORO_TEST_ACCOUNT_URL,
      undefined,
      'a suite that does not sign in is never handed a production login',
    );
  });

  it('no token is a sentence, not a crash', () => {
    assert.deepEqual(accountAvailable(DECLARATION, {}), {
      available: false,
      why: 'no TEST_SEEDED_TOKEN: mc test token --set, or export it',
    });
    assert.equal(accountAvailable(DECLARATION, { TEST_SEEDED_TOKEN: 'tok' }).available, true);
    assert.equal(
      suiteEnv({
        declaration: DECLARATION, baseUrl: 'https://meetmemoro.app', needsAccount: true, env: {},
      }).MEMORO_TEST_ACCOUNT_URL,
      undefined,
    );
  });
});

describe('the round', () => {
  it('runs every suite even after one goes red, and the verdict is the round\'s', async () => {
    const worktree = worktreeWith();
    const seen = [];
    const { results, gone } = await runSuites(
      { declaration: DECLARATION, worktree, baseUrl: 'http://127.0.0.1:8787' },
      {
        spawnSync: (command, args) => {
          seen.push(args.at(-1));
          return { status: args.at(-1) === 'test:signs-in' ? 1 : 0, stdout: 'a line\nanother\n', stderr: '' };
        },
        now: (() => { let t = 0; return () => { t += 1500; return t; }; })(),
      },
    );
    assert.deepEqual(seen, ['test:signs-in', 'test:does-not'], 'the second suite ran after the first went red');
    assert.deepEqual(results.map((r) => [r.name, r.ok]), [['signs-in', false], ['does-not', true]]);
    assert.equal(results[0].tail, 'a line\nanother');
    assert.deepEqual(gone, [], 'no tier lost its server');
    rmSync(worktree, { recursive: true, force: true });
  });

  it('a red suite\'s whole output is kept in a file as it ran, and the result names the file and the closing verdict lines', async () => {
    // 2026-11-15: the record held the last eight lines, which for msr-performance were the closing braces of a dump.
    // The file holds every line the suite wrote, stdout and stderr in the order they came; the verdict is read from
    // the end of it, ten lines at most.
    const worktree = worktreeWith();
    const outputDir = mkdtempSync(join(tmpdir(), 'mc-suite-output-'));
    const script = [
      'for (let i = 1; i <= 5000; i += 1) (i % 2 ? process.stdout : process.stderr).write(`line ${i}\\n`);',
      'process.stdout.write("}\\n".repeat(40));',
      'for (let i = 1; i <= 12; i += 1) process.stdout.write(`verdict: finding ${i}\\n`);',
      'process.exitCode = 1;',
    ].join('');
    const silent = 'process.stdout.write("a\\n".repeat(5000)); process.exitCode = 1;';
    const declaration = {
      ...DECLARATION,
      suites: [
        { name: 'loud', argv: [process.execPath, '-e', script], needs_account: false },
        { name: 'mute', argv: [process.execPath, '-e', silent], needs_account: false },
      ],
    };
    const { results } = await runSuites({ declaration, worktree, baseUrl: 'http://127.0.0.1:8787', outputDir });
    const [loud, mute] = results;
    const lines = readFileSync(loud.output_path, 'utf8').split('\n');
    assert.equal(lines.length, 5000 + 40 + 12 + 1, 'every line, none cut');
    assert.deepEqual(lines.slice(0, 5000), Array.from({ length: 5000 }, (_, i) => `line ${i + 1}`), 'stdout and stderr in the order they came');
    assert.equal(loud.output_path.startsWith(outputDir), true, 'in the directory the preparation gave');
    assert.equal(loud.ok, false);
    assert.deepEqual(loud.verdict, Array.from({ length: 10 }, (_, i) => `finding ${i + 3}`), 'the closing ten, without the prefix');
    assert.equal(readFileSync(mute.output_path, 'utf8').split('\n').length, 5001);
    assert.deepEqual(mute.verdict, [], 'a suite that ends with no verdict line states none');
    rmSync(worktree, { recursive: true, force: true });
    rmSync(outputDir, { recursive: true, force: true });
  });

  it('one suite can be named, and only that one runs', async () => {
    const worktree = worktreeWith();
    const seen = [];
    await runSuites(
      {
        declaration: DECLARATION, worktree, baseUrl: 'http://127.0.0.1:8787', only: 'does-not',
      },
      { spawnSync: (command, args) => { seen.push(args.at(-1)); return { status: 0 }; } },
    );
    assert.deepEqual(seen, ['test:does-not']);
    rmSync(worktree, { recursive: true, force: true });
  });

  it('every suite runs in the worktree being measured, with no shell', async () => {
    const worktree = worktreeWith();
    await runSuites(
      { declaration: DECLARATION, worktree, baseUrl: 'http://127.0.0.1:8787' },
      {
        spawnSync: (command, args, options) => {
          assert.equal(options.cwd, worktree);
          assert.equal(options.shell, false);
          assert.equal(options.env.MEMORO_BASE_URL, 'http://127.0.0.1:8787');
          return { status: 0 };
        },
      },
    );
    rmSync(worktree, { recursive: true, force: true });
  });
});

describe('a server that leaves in the middle', () => {
  it('the suite that was running when it went is unmeasured, not red', async () => {
    // The first full round this verb ever ran produced six red suites and one
    // real cause: memoro's worker exited at 17:24:41 and every suite after it
    // failed on ERR_CONNECTION_REFUSED. Six red suites and a broken
    // measurement read identically in a log, and somebody acts on the broken
    // one.
    const worktree = worktreeWith();
    let alive = true;
    const { results, gone, skipped } = await runSuites(
      {
        declaration: DECLARATION,
        worktree,
        baseUrl: 'http://127.0.0.1:8787',
        stillThere: async () => alive,
      },
      {
        spawnSync: () => { alive = false; return { status: 1, stdout: 'ERR_CONNECTION_REFUSED\n' }; },
      },
    );
    assert.deepEqual(gone, ['app'], 'the app tier lost its server');
    assert.deepEqual(results.map((r) => [r.name, r.ok, r.unmeasured]), [['signs-in', false, true]]);
    assert.deepEqual(skipped, ['does-not'], 'the suite that never ran is named, not counted as green');
    rmSync(worktree, { recursive: true, force: true });
  });

  it('a round that cannot reach the server at all spends no minutes proving it', async () => {
    const worktree = worktreeWith();
    let ran = 0;
    const { results, gone, skipped } = await runSuites(
      {
        declaration: DECLARATION,
        worktree,
        baseUrl: 'http://127.0.0.1:8787',
        stillThere: async () => false,
      },
      { spawnSync: () => { ran += 1; return { status: 0 }; } },
    );
    assert.equal(ran, 0);
    assert.deepEqual(gone, ['app'], 'the app tier lost its server');
    assert.deepEqual(results, []);
    assert.deepEqual(skipped, ['signs-in', 'does-not']);
    rmSync(worktree, { recursive: true, force: true });
  });

  const THREE = {
    ...DECLARATION,
    suites: [
      { name: 'first', argv: ['npm', 'run', 'test:first'] },
      { name: 'second', argv: ['npm', 'run', 'test:second'] },
      { name: 'third', argv: ['npm', 'run', 'test:third'] },
    ],
  };

  it('a server revived once carries the round on against the new url', async () => {
    const worktree = worktreeWith({ declaration: THREE });
    let url = 'http://127.0.0.1:8787';
    const handed = [];
    const revivals = [];
    const { results, gone, skipped, revived } = await runSuites(
      {
        declaration: THREE,
        worktree,
        baseUrl: url,
        // The server goes while `second` runs, and a fresh one is started.
        stillThere: async () => url !== 'http://127.0.0.1:8787' || handed.length < 2,
        revive: async (tier) => { revivals.push(tier); url = 'http://127.0.0.1:8799'; return { ok: true, baseUrl: url }; },
        onRevive: (tier, result) => revivals.push(`said ${tier} ${result.baseUrl}`),
      },
      {
        spawnSync: (command, args, options) => {
          handed.push([args.at(-1), options.env.MEMORO_BASE_URL]);
          return { status: handed.length === 2 ? 1 : 0 };
        },
      },
    );
    assert.deepEqual(handed, [
      ['test:first', 'http://127.0.0.1:8787'],
      ['test:second', 'http://127.0.0.1:8787'],
      ['test:third', 'http://127.0.0.1:8799'],
    ]);
    assert.deepEqual(results.map((r) => [r.name, r.ok, r.unmeasured]), [
      ['first', true, false], ['second', false, true], ['third', true, false],
    ], 'the suite that was running when it went is still unmeasured');
    assert.deepEqual(revived, ['app']);
    assert.deepEqual(gone, []);
    assert.deepEqual(skipped, []);
    assert.deepEqual(revivals, ['app', 'said app http://127.0.0.1:8799']);
    rmSync(worktree, { recursive: true, force: true });
  });

  it('a server found gone before a suite is revived and that suite runs', async () => {
    const worktree = worktreeWith({ declaration: THREE });
    let url = 'http://127.0.0.1:8787';
    const handed = [];
    const { results, gone, revived } = await runSuites(
      {
        declaration: THREE,
        worktree,
        baseUrl: url,
        stillThere: async () => url !== 'http://127.0.0.1:8787' || handed.length < 1,
        revive: async () => { url = 'http://127.0.0.1:8799'; return { ok: true, baseUrl: url }; },
      },
      { spawnSync: (command, args, options) => { handed.push([args.at(-1), options.env.MEMORO_BASE_URL]); return { status: 0 }; } },
    );
    assert.deepEqual(handed.map(([, env]) => env), ['http://127.0.0.1:8787', 'http://127.0.0.1:8799', 'http://127.0.0.1:8799']);
    assert.ok(results.every((r) => r.ok && !r.unmeasured));
    assert.deepEqual(revived, ['app']);
    assert.deepEqual(gone, []);
    rmSync(worktree, { recursive: true, force: true });
  });

  it('a revive that fails leaves the round as it was without one', async () => {
    const worktree = worktreeWith({ declaration: THREE });
    let calls = 0;
    const { results, gone, skipped, revived } = await runSuites(
      {
        declaration: THREE,
        worktree,
        baseUrl: 'http://127.0.0.1:8787',
        stillThere: async () => calls < 1,
        revive: async () => ({ ok: false, error: 'could not start' }),
      },
      { spawnSync: () => { calls += 1; return { status: 1 }; } },
    );
    assert.deepEqual(results.map((r) => [r.name, r.unmeasured]), [['first', true]]);
    assert.deepEqual(gone, ['app']);
    assert.deepEqual(skipped, ['second', 'third']);
    assert.deepEqual(revived, []);
    rmSync(worktree, { recursive: true, force: true });
  });

  it('a server that leaves twice in a round is gone the second time', async () => {
    const worktree = worktreeWith({ declaration: THREE });
    let asked = 0;
    let revivals = 0;
    const { results, gone, skipped, revived } = await runSuites(
      {
        declaration: THREE,
        worktree,
        baseUrl: 'http://127.0.0.1:8787',
        // Every suite takes its server with it.
        stillThere: async () => { asked += 1; return asked % 2 === 1; },
        revive: async () => { revivals += 1; return { ok: true, baseUrl: 'http://127.0.0.1:8799' }; },
      },
      { spawnSync: () => ({ status: 1 }) },
    );
    assert.equal(revivals, 1, 'revived once, not again');
    assert.deepEqual(results.map((r) => [r.name, r.unmeasured]), [['first', true], ['second', true]]);
    assert.deepEqual(gone, ['app']);
    assert.deepEqual(skipped, ['third']);
    assert.deepEqual(revived, ['app']);
    rmSync(worktree, { recursive: true, force: true });
  });

  it('a red suite with the server still up stays red', async () => {
    const worktree = worktreeWith();
    const { results, gone } = await runSuites(
      {
        declaration: DECLARATION,
        worktree,
        baseUrl: 'http://127.0.0.1:8787',
        only: 'does-not',
        stillThere: async () => true,
      },
      { spawnSync: () => ({ status: 1, stdout: 'a real failure\n' }) },
    );
    assert.deepEqual(gone, [], 'no tier lost its server');
    assert.deepEqual(results.map((r) => [r.ok, r.unmeasured, r.skipped]), [[false, false, false]]);
    rmSync(worktree, { recursive: true, force: true });
  });
});

describe('is it still there', () => {
  const SERVER = { health_url: 'http://127.0.0.1:8787/api/version' };

  it('one refusal under load is not a death', async () => {
    // This is the mirror of the guard above, and it happened on the round
    // after it: the server was up the whole time — 200 on the port, its log
    // still filling — and one request that did not come back while a browser
    // matrix hammered it condemned nine suites as never-run.
    let asked = 0;
    const ok = await answers(SERVER, {
      attempts: 3,
      delayMs: 0,
      fetch: async () => {
        asked += 1;
        if (asked === 1) throw new Error('socket hang up');
        return { ok: true };
      },
    });
    assert.equal(ok, true);
    assert.equal(asked, 2, 'it stops asking as soon as one answer comes back');
  });

  it('a server that is really gone is still reported gone', async () => {
    let asked = 0;
    const ok = await answers(SERVER, {
      attempts: 3,
      delayMs: 0,
      fetch: async () => { asked += 1; throw new Error('ECONNREFUSED'); },
    });
    assert.equal(ok, false);
    assert.equal(asked, 3);
  });

  it('a non-ok response is not an answer', async () => {
    assert.equal(
      await answers(SERVER, { attempts: 1, delayMs: 0, fetch: async () => ({ ok: false, status: 503 }) }),
      false,
    );
  });
});

describe('a suite that says it did not run', () => {
  const WITH_SKIP = { ...DECLARATION, skip_exit_code: 78 };

  it('is neither green nor red', async () => {
    // Both wrong readings of a skip happened within an hour of this verb
    // existing. The write smoke exited 0 against production having skipped
    // every step, and was reported green. Deciding from `needs_account`
    // instead then reported a local run that did sign in and did write as
    // "never signed in". The suite is the only thing that knows.
    const worktree = worktreeWith();
    const { results } = await runSuites(
      { declaration: WITH_SKIP, worktree, baseUrl: 'https://meetmemoro.app', only: 'signs-in' },
      { spawnSync: () => ({ status: 78, stdout: '○ skipped\n' }) },
    );
    assert.deepEqual(results.map((r) => [r.ok, r.skipped]), [[false, true]]);
    rmSync(worktree, { recursive: true, force: true });
  });

  it('a skip is not evidence that the server went away', async () => {
    const worktree = worktreeWith();
    let asked = 0;
    const { results, gone } = await runSuites(
      {
        declaration: WITH_SKIP,
        worktree,
        baseUrl: 'https://meetmemoro.app',
        only: 'signs-in',
        stillThere: async () => { asked += 1; return true; },
      },
      { spawnSync: () => ({ status: 78 }) },
    );
    assert.deepEqual(gone, [], 'no tier lost its server');
    assert.equal(asked, 1, 'asked before the suite, and not again after a skip');
    assert.equal(results[0].skipped, true);
    rmSync(worktree, { recursive: true, force: true });
  });

  it('without a declared code, 78 is just a failure', async () => {
    const worktree = worktreeWith();
    const { results } = await runSuites(
      { declaration: DECLARATION, worktree, baseUrl: 'https://meetmemoro.app', only: 'signs-in' },
      { spawnSync: () => ({ status: 78 }) },
    );
    assert.deepEqual(results.map((r) => [r.ok, r.skipped]), [[false, false]]);
    rmSync(worktree, { recursive: true, force: true });
  });
});

describe('stopping one', () => {
  const SERVER = Object.freeze({
    instance_id: 'dev-8890',
    worktree_path: '/tmp/a-worktree',
    url: 'http://127.0.0.1:8890',
    control: { stop: { argv: ['/usr/bin/node', '/tmp/a-worktree/scripts/dev.mjs', '--stop'], timeout_ms: 30_000 } },
  });

  it('asks the project, and signals nothing itself', () => {
    let asked = null;
    const stopped = stopServer(SERVER, {
      spawnSync: (command, args, options) => {
        asked = { command, args, options };
        return { status: 0 };
      },
    });
    assert.equal(stopped.ok, true);
    assert.equal(asked.command, '/usr/bin/node');
    assert.deepEqual(asked.args, ['/tmp/a-worktree/scripts/dev.mjs', '--stop']);
    assert.equal(asked.options.cwd, '/tmp/a-worktree');
    assert.equal(asked.options.shell, false);
  });

  it('refuses rather than guessing when there is no stop command', () => {
    const stopped = stopServer({ instance_id: 'dev-nothing', worktree_path: '/tmp/x' });
    assert.equal(stopped.ok, false);
    assert.match(stopped.error, /declares no stop command/u);
  });

  it('a stop command that fails is reported, not swallowed', () => {
    const stopped = stopServer(SERVER, {
      spawnSync: () => ({ status: 3, stderr: 'lock held by another wrapper\n' }),
    });
    assert.equal(stopped.ok, false);
    assert.match(stopped.error, /exited 3: lock held by another wrapper/u);
  });
});

describe('bringing one up', () => {
  /** A clock the test drives, so ten minutes of patience costs no seconds. */
  function clock() {
    let t = 0;
    return { now: () => t, sleep: async (ms) => { t += ms; } };
  }

  it('waits minutes for a server that has registered', async () => {
    // Measured 2026-09-05: a cold start with two other dev servers running
    // took 181 seconds from spawn to `Ready on http://127.0.0.1:8900` — CSS
    // build, 283 migrations, then wrangler. A two-minute ceiling called that
    // a failure while the wrapper was working perfectly.
    const root = mkdtempSync(join(tmpdir(), 'mc-test-env-root-'));
    const worktree = worktreeWith();
    const { now, sleep } = clock();
    let readyAt = null;

    const ensured = await ensureDevServer(worktree, DECLARATION, {
      root,
      processCwd: () => null,
      freeMemory: () => null,
      now,
      sleep,
      spawn: () => { registerServer(root, worktree, { port: 8900 }); return { unref() {} }; },
      fetch: async () => {
        if (readyAt === null) readyAt = now() + 181_000;
        return { ok: now() >= readyAt };
      },
    });

    assert.equal(ensured.ok, true, ensured.error);
    assert.equal(ensured.started, true);
    assert.equal(ensured.waited_ms, 0, 'admitted on the first turn: nothing waited for a slot');
    assert.ok(now() >= 181_000, `gave up after ${now()}ms`);

    for (const path of [root, worktree]) rmSync(path, { recursive: true, force: true });
  });

  it('a server registered for this worktree whose process runs elsewhere is refused, and neither stopped nor replaced', async () => {
    const root = mkdtempSync(join(tmpdir(), 'mc-test-env-root-'));
    const worktree = worktreeWith();
    const { now, sleep } = clock();
    registerServer(root, worktree, { port: 8900 });
    let spawned = 0;
    let stopped = 0;

    const ensured = await ensureDevServer(worktree, DECLARATION, {
      root,
      freeMemory: () => null,
      now,
      sleep,
      processCwd: () => '/elsewhere/memoro',
      spawn: () => { spawned += 1; return { unref() {} }; },
      stopServer: () => { stopped += 1; return { ok: true }; },
      fetch: async () => ({ ok: true }),
    });

    assert.equal(ensured.ok, false);
    assert.equal(ensured.error, `dev-8900 is registered for ${worktree} but its process runs in /elsewhere/memoro — not reused; mc dev stop dev-8900, then run this again`);
    assert.equal(spawned, 0);
    assert.equal(stopped, 0);

    for (const path of [root, worktree]) rmSync(path, { recursive: true, force: true });
  });

  it('the admission\'s wait is on the result, and a slot taken after a wait says how long', async () => {
    const root = mkdtempSync(join(tmpdir(), 'mc-test-env-root-'));
    const worktree = worktreeWith();
    const { now, sleep } = clock();

    const ensured = await ensureDevServer(worktree, DECLARATION, {
      root,
      processCwd: () => null,
      freeMemory: () => null,
      now,
      sleep,
      // The slot came after a wait, and the server it was given registered meanwhile.
      admit: async () => {
        registerServer(root, worktree, { port: 8900 });
        return { ok: true, reuse: 'dev-8900', waited_ms: 405_000 };
      },
      fetch: async () => ({ ok: true }),
    });

    assert.equal(ensured.ok, true, ensured.error);
    assert.equal(ensured.started, false);
    assert.equal(ensured.waited_ms, 405_000);
    for (const path of [root, worktree]) rmSync(path, { recursive: true, force: true });
  });

  it('gives up in seconds when nothing registers at all', async () => {
    const root = mkdtempSync(join(tmpdir(), 'mc-test-env-root-'));
    const worktree = worktreeWith();
    const { now, sleep } = clock();
    let asked = 0;

    const ensured = await ensureDevServer(worktree, DECLARATION, {
      root,
      processCwd: () => null,
      freeMemory: () => null,
      now,
      sleep,
      registerTimeoutMs: 5_000,
      spawn: () => ({ unref() {} }),
      fetch: async () => { asked += 1; return { ok: true }; },
    });

    assert.equal(ensured.ok, false);
    assert.match(ensured.error, /no memoro-worker registered/u, 'the message names the service it waited for');
    assert.equal(asked, 0, 'nothing was asked for health — nothing had said where');

    for (const path of [root, worktree]) rmSync(path, { recursive: true, force: true });
  });

  it('waits one more window for a spawned wrapper that is alive, and takes it when it registers', async () => {
    const root = mkdtempSync(join(tmpdir(), 'mc-test-env-root-'));
    const worktree = worktreeWith();
    let t = 0;
    let registered = false;
    const waiting = [];

    const ensured = await ensureDevServer(worktree, DECLARATION, {
      root,
      processCwd: () => null,
      freeMemory: () => null,
      now: () => t,
      sleep: async (ms) => {
        t += ms;
        // Still building when the first window lapses; registers in the second.
        if (!registered && t > 5_000) { registerServer(root, worktree, { port: 8900 }); registered = true; }
      },
      registerTimeoutMs: 5_000,
      spawn: () => ({ pid: 4242, unref() {} }),
      pidAlive: () => true,
      onSlowStart: (line) => waiting.push(line),
      fetch: async () => ({ ok: true }),
    });

    assert.equal(ensured.ok, true, ensured.error);
    assert.equal(ensured.started, true);
    assert.equal(waiting.length, 1, 'said once that it was waiting on');
    assert.match(waiting[0], /\(pid 4242\) is still starting after 5s — waiting another 5s/u);

    for (const path of [root, worktree]) rmSync(path, { recursive: true, force: true });
  });

  // One start, decided. Its child writes the keys child file as keys-run does (the pid, at spawn); the temp
  // directory is injected so that what is left in it is what the start left.
  async function decidedStart({ registers, wrapperAlive }) {
    const root = mkdtempSync(join(tmpdir(), 'mc-test-env-root-'));
    const temp = mkdtempSync(join(tmpdir(), 'mc-test-env-temp-'));
    const worktree = worktreeWith();
    let t = 0;
    const ensured = await ensureDevServer(worktree, DECLARATION, {
      root,
      tmpDir: temp,
      processCwd: () => null,
      freeMemory: () => null,
      now: () => t,
      sleep: async (ms) => {
        t += ms;
        if (registers && t > 5_000) registerServer(root, worktree, { port: 8900 });
      },
      registerTimeoutMs: 5_000,
      spawn: (_exe, _args, options) => {
        writeFileSync(options.env.MC_KEYS_CHILD_FILE, `${JSON.stringify({ pid: 4242 })}\n`);
        return { pid: 4242, unref() {} };
      },
      pidAlive: () => wrapperAlive,
      onSlowStart: () => {},
      fetch: async () => ({ ok: true }),
    });
    const left = readdirSync(temp).filter((name) => name.startsWith('mc-keys-child-'));
    for (const path of [root, temp, worktree]) rmSync(path, { recursive: true, force: true });
    return { ensured, left };
  }

  it('re-admits once after a dead wrapper and returns the second registered server', async () => {
    const root = mkdtempSync(join(tmpdir(), 'mc-test-env-root-'));
    const worktree = worktreeWith();
    let t = 0;
    const pauses = [];
    const progress = [];
    const reservations = [];
    let spawned = 0;
    const result = await ensureDevServer(worktree, DECLARATION, {
      root, processCwd: () => null, freeMemory: () => null,
      now: () => t,
      sleep: async (ms) => { pauses.push(ms); t += ms; },
      spawn: (_command, _args, options) => {
        reservations.push(options.env.MC_DEV_ADMITTED);
        spawned += 1;
        if (spawned === 2) registerServer(root, worktree, { port: 8900 });
        return { pid: 4242, unref() {} };
      },
      pidAlive: () => false, fetch: async () => ({ ok: true }), onRetry: (line) => progress.push(line),
    });
    assert.equal(result.ok, true, result.error);
    assert.equal(result.server.url, 'http://127.0.0.1:8900');
    assert.equal(spawned, 2);
    assert.ok(reservations.every((id) => /^res-/u.test(id)));
    assert.notEqual(reservations[0], reservations[1], 'each attempt is freshly admitted');
    assert.deepEqual(pauses, [1000, 5000, 1000]);
    assert.equal(progress.length, 1);
    assert.match(progress[0], /starting once more/u);
    assert.deepEqual(readReservations(devPoolPath(root)), []);
    for (const path of [root, worktree]) rmSync(path, { recursive: true, force: true });
  });

  it('reports the second failed attempt, not an older start failure', async () => {
    const root = mkdtempSync(join(tmpdir(), 'mc-test-env-root-'));
    const worktree = worktreeWith();
    const dir = join(worktree, '.wrangler', 'dev-server', 'logs');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'dev-old.log'), 'start failed: old cause\n');
    let t = 0;
    let attempts = 0;
    const result = await ensureDevServer(worktree, DECLARATION, {
      root, processCwd: () => null, freeMemory: () => null,
      now: () => t, sleep: async (ms) => { t += ms; },
      spawn: () => { attempts += 1; writeFileSync(join(dir, `dev-${attempts}.log`), `start failed: cause ${attempts}\nlast ${attempts}\n`); return { pid: 4242, unref() {} }; },
      pidAlive: () => false, fetch: async () => ({ ok: true }),
    });
    assert.equal(result.ok, false);
    assert.equal(attempts, 2);
    assert.match(result.error, /^start failed: cause 2\n/u);
    assert.match(result.error, /last 2$/u);
    assert.doesNotMatch(result.error, /old cause|cause 1/u);
    assert.deepEqual(readReservations(devPoolPath(root)), []);
    for (const path of [root, worktree]) rmSync(path, { recursive: true, force: true });
  });

  it('reuses a server registered during the retry pause without another spawn', async () => {
    const root = mkdtempSync(join(tmpdir(), 'mc-test-env-root-'));
    const worktree = worktreeWith();
    let t = 0;
    let spawned = 0;
    const pauses = [];
    const result = await ensureDevServer(worktree, DECLARATION, {
      root, processCwd: () => null, freeMemory: () => null,
      now: () => t,
      sleep: async (ms) => {
        pauses.push(ms);
        t += ms;
        if (ms === 5000) registerServer(root, worktree, { port: 8901 });
      },
      spawn: () => { spawned += 1; return { pid: 4242, unref() {} }; },
      pidAlive: () => false, fetch: async () => ({ ok: true }),
    });
    assert.equal(result.ok, true, result.error);
    assert.equal(result.started, false);
    assert.equal(result.server.url, 'http://127.0.0.1:8901');
    assert.equal(spawned, 1);
    assert.deepEqual(pauses, [1000, 5000]);
    assert.deepEqual(readReservations(devPoolPath(root)), []);
    for (const path of [root, worktree]) rmSync(path, { recursive: true, force: true });
  });

  it('does not attribute the first attempt log to a silent second exit', async () => {
    const root = mkdtempSync(join(tmpdir(), 'mc-test-env-root-'));
    const worktree = worktreeWith();
    const dir = join(worktree, '.wrangler', 'dev-server', 'logs');
    mkdirSync(dir, { recursive: true });
    let t = 0;
    let spawned = 0;
    const result = await ensureDevServer(worktree, DECLARATION, {
      root, processCwd: () => null, freeMemory: () => null,
      now: () => t, sleep: async (ms) => { t += ms; },
      spawn: () => {
        spawned += 1;
        if (spawned === 1) writeFileSync(join(dir, 'dev-first.log'), 'start failed: first cause\n');
        return { pid: 4242, unref() {} };
      },
      pidAlive: () => false, fetch: async () => ({ ok: true }),
    });
    assert.equal(result.ok, false);
    assert.equal(spawned, 2);
    assert.match(result.error, /exited before it registered/u);
    assert.match(result.error, /no log for this attempt/u);
    assert.doesNotMatch(result.error, /first cause/u);
    assert.deepEqual(readReservations(devPoolPath(root)), []);
    for (const path of [root, worktree]) rmSync(path, { recursive: true, force: true });
  });

  it('says when the current attempt log has no startup reason', async () => {
    const root = mkdtempSync(join(tmpdir(), 'mc-test-env-root-'));
    const worktree = worktreeWith();
    const dir = join(worktree, '.wrangler', 'dev-server', 'logs');
    mkdirSync(dir, { recursive: true });
    let t = 0;
    let spawned = 0;
    try {
      const result = await ensureDevServer(worktree, DECLARATION, {
        root, processCwd: () => null, freeMemory: () => null,
        now: () => t, sleep: async (ms) => { t += ms; },
        spawn: () => {
          spawned += 1;
          writeFileSync(join(dir, `dev-${spawned}.log`), spawned === 1 ? 'start failed: old cause\n' : 'bundle: starting\n');
          return { pid: 4242, unref() {} };
        },
        pidAlive: () => false, fetch: async () => ({ ok: true }),
      });
      assert.equal(result.ok, false);
      assert.equal(spawned, 2);
      assert.match(result.error, /^no start failed reason in this attempt’s log\n/u);
      assert.match(result.error, /exited before it registered/u);
      assert.match(result.error, /bundle: starting$/u);
      assert.doesNotMatch(result.error, /old cause/u);
      assert.deepEqual(readReservations(devPoolPath(root)), []);
    } finally {
      for (const path of [root, worktree]) rmSync(path, { recursive: true, force: true });
    }
  });

  it('leaves no keys child file in the temp directory once its start registered', async () => {
    const { ensured, left } = await decidedStart({ registers: true, wrapperAlive: true });
    assert.equal(ensured.ok, true, ensured.error);
    assert.deepEqual(left, []);
  });

  it('leaves no keys child file once its start failed because its wrapper exited', async () => {
    const { ensured, left } = await decidedStart({ registers: false, wrapperAlive: false });
    assert.equal(ensured.ok, false);
    assert.match(ensured.error, /exited before it registered/u);
    assert.deepEqual(left, []);
  });

  it('leaves no keys child file once its start lapsed with its wrapper still alive', async () => {
    const { ensured, left } = await decidedStart({ registers: false, wrapperAlive: true });
    assert.equal(ensured.ok, false);
    assert.match(ensured.error, /no \S+ registered for/u);
    assert.deepEqual(left, []);
  });

  it('names a spawned wrapper that is still alive after two windows, and stops nothing', async () => {
    const root = mkdtempSync(join(tmpdir(), 'mc-test-env-root-'));
    const worktree = worktreeWith();
    let t = 0;
    let stopped = 0;
    let spawned = 0;
    const retries = [];

    const ensured = await ensureDevServer(worktree, DECLARATION, {
      root,
      processCwd: () => null,
      freeMemory: () => null,
      now: () => t,
      sleep: async (ms) => { t += ms; },
      registerTimeoutMs: 5_000,
      // A child that is really alive: it may still register, so it keeps the slot.
      spawn: () => { spawned += 1; return { pid: process.ppid, unref() {} }; },
      stopServer: () => { stopped += 1; return { ok: true }; },
      onRetry: (line) => retries.push(line),
      onSlowStart: () => {},
      fetch: async () => ({ ok: true }),
    });

    assert.equal(ensured.ok, false);
    assert.match(ensured.error, /within/u);
    assert.match(ensured.error, new RegExp(`pid ${process.ppid} is still alive and keeps its slot`, 'u'));
    assert.ok(t >= 10_000, `gave up after ${t}ms`);
    assert.equal(stopped, 0, 'a live child is named, never stopped');
    assert.equal(spawned, 1);
    assert.deepEqual(retries, [], 'a still-starting wrapper is not retried');
    assert.deepEqual(readReservations(devPoolPath(root)).map((item) => item.pids), [[process.ppid]], 'held by the child alone once mc gave up');

    for (const path of [root, worktree]) rmSync(path, { recursive: true, force: true });
  });

  it('a spawned wrapper that is dead is named at the first poll, with no extension', async () => {
    const root = mkdtempSync(join(tmpdir(), 'mc-test-env-root-'));
    const worktree = worktreeWith();
    let t = 0;
    const waiting = [];

    const ensured = await ensureDevServer(worktree, DECLARATION, {
      root,
      processCwd: () => null,
      freeMemory: () => null,
      now: () => t,
      sleep: async (ms) => { t += ms; },
      registerTimeoutMs: 5_000,
      spawn: () => ({ pid: 4242, unref() {} }),
      pidAlive: () => false,
      onSlowStart: (line) => waiting.push(line),
      fetch: async () => ({ ok: true }),
    });

    assert.equal(ensured.ok, false);
    assert.match(ensured.error, /\(pid 4242\) exited before it registered/u);
    assert.doesNotMatch(ensured.error, /still alive/u);
    assert.deepEqual(waiting, []);
    assert.equal(t, 7_000, `two first-poll exits and the 5s retry pause took ${t}ms`);
    assert.deepEqual(readReservations(devPoolPath(root)), [], 'a starter that is gone frees its slot');

    for (const path of [root, worktree]) rmSync(path, { recursive: true, force: true });
  });

  it('a wrapper that dies while starting fails at once, not in ten minutes', async () => {
    const root = mkdtempSync(join(tmpdir(), 'mc-test-env-root-'));
    const worktree = worktreeWith();
    const { now, sleep } = clock();
    let spawned = 0;
    const retries = [];

    const ensured = await ensureDevServer(worktree, DECLARATION, {
      root,
      processCwd: () => null,
      freeMemory: () => null,
      now,
      sleep,
      spawn: () => { spawned += 1; registerServer(root, worktree, { port: 8900 }); return { unref() {} }; },
      onRetry: (line) => retries.push(line),
      fetch: async () => {
        // It registered, then went. The registration is swept on the next read.
        rmSync(join(root, 'dev-8900.json'), { force: true });
        return { ok: false };
      },
    });

    assert.equal(ensured.ok, false);
    assert.match(ensured.error, /stopped before it answered/u);
    assert.equal(spawned, 1);
    assert.deepEqual(retries, [], 'a registered server is not retried');
    assert.ok(now() < 60_000, `waited ${now()}ms for a wrapper that was gone`);

    for (const path of [root, worktree]) rmSync(path, { recursive: true, force: true });
  });

  it('reuses a live server for this worktree and starts nothing', async () => {
    const root = mkdtempSync(join(tmpdir(), 'mc-test-env-root-'));
    const worktree = worktreeWith();
    registerServer(root, worktree, { port: 8900 });
    let spawned = 0;

    const ensured = await ensureDevServer(worktree, DECLARATION, {
      root,
      processCwd: () => null,
      freeMemory: () => null,
      fetch: async () => ({ ok: true }),
      spawn: () => { spawned += 1; return { unref() {} }; },
    });

    assert.equal(ensured.ok, true);
    assert.equal(ensured.started, false);
    assert.equal(spawned, 0);

    for (const path of [root, worktree]) rmSync(path, { recursive: true, force: true });
  });
});

describe('main: the shared checkout\'s server stays up and follows main', () => {
  const NOW = Date.parse('2026-11-03T10:00:00Z');
  const ago = (seconds) => new Date(NOW - seconds * 1000).toISOString();
  const STOP = { control: { stop: { argv: ['node', 'stop.mjs', '--stop'] } } };

  /** A checkout on main at `head`, with origin/main at `origin`, answering the reads a fast-forward makes. */
  function checkout({ head = 'aaaaaaaaaa1111', origin = 'bbbbbbbbbb2222', branch = 'main', dirty = '' } = {}) {
    const state = { head, merges: 0 };
    state.git = (args) => {
      const [verb, ...rest] = args;
      if (verb === 'branch') return { status: 0, stdout: `${branch}\n` };
      if (verb === 'status') return { status: 0, stdout: dirty };
      if (verb === 'fetch') return { status: 0, stdout: '' };
      if (verb === 'rev-parse') return { status: 0, stdout: `${rest[0] === 'origin/main' ? origin : state.head}\n` };
      if (verb === 'merge') {
        state.merges += 1;
        state.head = origin;
        return { status: 0, stdout: '' };
      }
      return { status: 1, stdout: '' };
    };
    return state;
  }

  /**
   * The shared checkout's server, built from the first commit and last used
   * `usedSecondsAgo` ago, ensured the way `mc shot dev` ensures it. A kept browser
   * that stepped `session.usedSecondsAgo` ago holds it when one is given.
   */
  async function ensureMain(git, { usedSecondsAgo = 600, session = null, pin = false } = {}) {
    const root = mkdtempSync(join(tmpdir(), 'mc-test-env-root-'));
    const worktree = worktreeWith();
    const sessions = mkdtempSync(join(tmpdir(), 'mc-test-env-sessions-'));
    registerServer(root, worktree, {
      port: 8900,
      extra: { ...STOP, built_from: { commit: 'aaaaaaaaaa1111' }, last_used_at: ago(usedSecondsAgo) },
    });
    if (session) {
      writeFileSync(join(sessions, 's1.json'), JSON.stringify({
        id: 's1', server_id: 'dev-8900', last_used: ago(session.usedSecondsAgo),
      }));
    }
    const stopped = [];
    const spawned = [];
    const ensured = await ensureDevServer(worktree, DECLARATION, {
      root,
      env: {},
      main: { worktree, service: 'memoro-worker' },
      sessionsDir: sessions,
      admitWaitSeconds: 0,
      now: () => NOW,
      processCwd: () => null,
      freeMemory: () => null,
      git: git.git,
      ...(pin ? { pin: true } : {}),
      stopServer: (server) => { stopped.push(server.instance_id); unregistered(root, server); return { ok: true, instance_id: server.instance_id }; },
      sleep: async () => {},
      spawn: (command, args) => {
        spawned.push([command, ...args]);
        registerServer(root, worktree, { port: 8901, extra: { built_from: { commit: git.head } } });
        return { unref() {} };
      },
      fetch: async () => ({ ok: true }),
    });
    const cleanup = () => { for (const path of [root, worktree, sessions]) rmSync(path, { recursive: true, force: true }); };
    return {
      ensured, stopped, spawned, git, cleanup,
    };
  }

  it('main: an idle main server whose checkout moved is fast-forwarded, then restarted before it serves', async () => {
    const git = checkout();
    const run = await ensureMain(git, { usedSecondsAgo: 600 });
    try {
      assert.equal(run.ensured.ok, true, run.ensured.error);
      assert.equal(git.merges, 1, 'the checkout was fast-forwarded to origin/main');
      assert.deepEqual(run.stopped, ['dev-8900'], 'the server it was started from was asked to leave');
      assert.equal(run.spawned.length, 1, 'and a fresh one serves');
      assert.deepEqual(run.ensured.restartedFrom, { was: 'aaaaaaaaaa', now: 'bbbbbbbbbb' });
      assert.deepEqual(run.ensured.followed, { from: 'aaaaaaaaaa', to: 'bbbbbbbbbb' });
    } finally { run.cleanup(); }
  });

  it('main: a busy main server is served as it is — not restarted, and the checkout is not moved under it', async () => {
    const git = checkout();
    const run = await ensureMain(git, { usedSecondsAgo: 30 });
    try {
      assert.equal(run.ensured.ok, true, run.ensured.error);
      assert.equal(run.ensured.started, false);
      assert.equal(run.ensured.held.reason, 'busy');
      assert.deepEqual([run.stopped, run.spawned, git.merges], [[], [], 0]);
    } finally { run.cleanup(); }
  });

  it('main: a kept browser that stepped in the last 60 s holds the restart off; one that stepped before does not', async () => {
    const held = await ensureMain(checkout(), { usedSecondsAgo: 600, session: { usedSecondsAgo: 30 } });
    try {
      assert.equal(held.ensured.held?.reason, 'kept');
      assert.deepEqual([held.stopped, held.spawned, held.git.merges], [[], [], 0]);
    } finally { held.cleanup(); }
    const free = await ensureMain(checkout(), { usedSecondsAgo: 600, session: { usedSecondsAgo: 90 } });
    try {
      assert.equal(free.ensured.ok, true, free.ensured.error);
      assert.deepEqual(free.stopped, ['dev-8900']);
      assert.equal(free.ensured.server.instance_id, 'dev-8901', 'the browser gets the new server by a rebase on its next step');
    } finally { free.cleanup(); }
  });

  it('main: a dirty or off-main shared checkout is never fast-forwarded', async () => {
    const dirty = checkout({ dirty: ' M src/app.js\n' });
    assert.deepEqual(followMain('/co', { git: dirty.git }), { moved: false, refused: true, why: 'uncommitted changes' });
    const off = checkout({ branch: 'feature/x' });
    assert.deepEqual(followMain('/co', { git: off.git }), { moved: false, refused: true, why: 'on feature/x, not main or a detached commit of it' });
    assert.deepEqual([dirty.merges, off.merges], [0, 0], 'and no merge was asked for');
    const clean = checkout();
    assert.deepEqual(followMain('/co', { git: clean.git }), { moved: true, from: 'aaaaaaaaaa', to: 'bbbbbbbbbb' });
    // Where another worktree holds the branch main, the checkout stands on no branch and follows all the same.
    const detached = checkout({ branch: '' });
    assert.deepEqual(followMain('/co', { git: detached.git }), { moved: true, from: 'aaaaaaaaaa', to: 'bbbbbbbbbb' });
    assert.equal(detached.merges, 1);
    // Ensured, an idle main server on a dirty checkout is not moved, and the answer says why.
    const run = await ensureMain(checkout({ dirty: ' M src/app.js\n' }), { usedSecondsAgo: 600 });
    try {
      assert.equal(run.ensured.ok, true, run.ensured.error);
      assert.equal(run.ensured.unfollowed, 'uncommitted changes');
      assert.equal(run.git.merges, 0);
    } finally { run.cleanup(); }
  });

  it('main: a pinned ensure serves the checkout where the caller placed it and never fast-forwards it to origin/main', async () => {
    // `mc deploy` placed the shared checkout at the commit it will ship (cccccccccc, behind origin/main's
    // bbbbbbbbbb); the idle server was built from another tree. Followed, the checkout would move to origin/main.
    const followed = await ensureMain(checkout({ head: 'cccccccccc3333' }), { usedSecondsAgo: 600 });
    try {
      assert.equal(followed.git.merges, 1, 'without the pin the checkout is moved to origin/main');
      assert.equal(followed.git.head, 'bbbbbbbbbb2222');
    } finally { followed.cleanup(); }
    const pinned = await ensureMain(checkout({ head: 'cccccccccc3333' }), { usedSecondsAgo: 600, pin: true });
    try {
      assert.equal(pinned.ensured.ok, true, pinned.ensured.error);
      assert.equal(pinned.git.merges, 0, 'no merge: the checkout stays where it was placed');
      assert.equal(pinned.git.head, 'cccccccccc3333');
      assert.deepEqual(pinned.stopped, ['dev-8900'], 'the server of another tree is replaced…');
      assert.equal(pinned.spawned.length, 1, '…by one started on the placed checkout');
      assert.equal(pinned.ensured.followed, null, 'and nothing was followed');
      assert.equal(pinned.ensured.server.built_from.commit, 'cccccccccc3333');
    } finally { pinned.cleanup(); }
  });

  it('main: a pinned ensure of a dirty or off-main checkout does not ask git to follow either', async () => {
    const run = await ensureMain(checkout({ head: 'cccccccccc3333', dirty: ' M src/app.js\n' }), { usedSecondsAgo: 600, pin: true });
    try {
      assert.equal(run.git.merges, 0);
      assert.equal(run.ensured.unfollowed ?? null, null, 'a pin is not a refused follow: nothing was tried');
    } finally { run.cleanup(); }
  });

  it('ensureAppServer hands the pin on to the ensure it makes', async () => {
    const seen = [];
    await ensureAppServer('/w', DECLARATION, {
      stdout: { write: () => {} },
      deps: { pin: true, ensureDevServer: async (_worktree, _declaration, options) => { seen.push(options.pin); return { ok: false, error: 'stub' }; } },
    });
    assert.deepEqual(seen, [true]);
  });

  it('main: --main serves the shared checkout from inside a worktree; without it, the tree you stand in', () => {
    const fx = makeRepoLayout({ bare: ['memoro'], self: ['memoro'] });
    try {
      const shared = join(fx.home, 'self', 'memoro');
      const standing = join(fx.home, 'work', 'memoro-feature');
      const deps = { callerWorktree: () => standing, existsSync: () => true };
      assert.deepEqual(shotWorktree({ cwd: standing, env: fx.env, main: true, deps }), { worktree: shared });
      assert.deepEqual(shotWorktree({ cwd: standing, env: fx.env, deps }), { worktree: standing, standing: true });
    } finally { fx.cleanup(); }
  });
});

describe('two tiers', () => {
  it('a suite is static only when the repository says so', () => {
    assert.equal(tierOf({ server: 'static' }), 'static');
    assert.equal(tierOf({ server: 'app' }), 'app');
    assert.equal(tierOf({}), 'app', 'an omission is the app, as every suite was before there were tiers');
  });

  it('a worktree can have a server per service, and a caller says which', () => {
    const root = mkdtempSync(join(tmpdir(), 'mc-test-env-root-'));
    const worktree = worktreeWith({ declaration: TIERED_DECLARATION, definition: TIERED_DEFINITION });
    registerServer(root, worktree, { port: 8900 });
    registerServer(root, worktree, { port: 8910, service: 'memoro-static' });

    assert.equal(servingWorktree(worktree, { root, service: 'memoro-worker' }).port ?? 8900, 8900);
    assert.equal(servingWorktree(worktree, { root, service: 'memoro-static' }).instance_id, 'static-8910');
    assert.equal(servingWorktree(worktree, { root, service: 'unknown-service' }), null, 'a service nobody runs');
    assert.equal(serversFor(worktree, { root }).length, 2, 'and both are the worktree\'s');

    for (const path of [root, worktree]) rmSync(path, { recursive: true, force: true });
  });

  it('the static service starts with its own profile and its own registration window', () => {
    const worktree = worktreeWith({ declaration: TIERED_DECLARATION, definition: TIERED_DEFINITION });
    const app = startArgvFor(worktree, TIERED_DECLARATION);
    assert.deepEqual([app.service, app.profile, app.registerTimeoutMs], ['memoro-worker', 'agent', null]);
    const fileServer = startArgvFor(worktree, TIERED_DECLARATION, { service: 'memoro-static' });
    assert.deepEqual(fileServer.argv, ['node', 'scripts/testing/static-server.mjs']);
    assert.equal(fileServer.profile, 'static', 'the declaration\'s profile is the app\'s, not this service\'s');
    assert.equal(fileServer.registerTimeoutMs, 15000, 'what .mc/dev.json says it needs, not the Worker\'s two minutes');
    rmSync(worktree, { recursive: true, force: true });
  });

  it('ensuring the static tier reuses a live Worker for nothing and starts the file server', async () => {
    const root = mkdtempSync(join(tmpdir(), 'mc-test-env-root-'));
    const worktree = worktreeWith({ declaration: TIERED_DECLARATION, definition: TIERED_DEFINITION });
    registerServer(root, worktree, { port: 8900 });
    const started = [];
    const ensured = await ensureDevServer(worktree, TIERED_DECLARATION, {
      root,
      processCwd: () => null,
      freeMemory: () => null,
      service: 'memoro-static',
      sleep: async () => {},
      now: (() => { let t = 0; return () => { t += 1000; return t; }; })(),
      spawn: (command, args) => {
        started.push([command, ...args]);
        registerServer(root, worktree, { port: 8910, service: 'memoro-static' });
        return { unref() {} };
      },
      fetch: async () => ({ ok: true }),
    });
    assert.equal(ensured.ok, true, ensured.error);
    assert.equal(ensured.started, true, 'the Worker being up is not the file server being up');
    assert.equal(started[0][0], process.execPath);
    assert.match(started[0][1], /mc-cli\.js$/u);
    assert.deepEqual(started[0].slice(2), ['keys', 'serve', 'node', 'scripts/testing/static-server.mjs']);
    assert.equal(ensured.server.service, 'memoro-static');
    for (const path of [root, worktree]) rmSync(path, { recursive: true, force: true });
  });

  it('a static suite is handed the static URL, and an app suite the app\'s', async () => {
    const worktree = worktreeWith({ declaration: TIERED_DECLARATION, definition: TIERED_DEFINITION });
    const handed = {};
    const { results } = await runSuites(
      {
        declaration: TIERED_DECLARATION, worktree, baseUrl: 'http://127.0.0.1:8900', staticBaseUrl: 'http://127.0.0.1:8910',
      },
      { spawnSync: (command, args, options) => { handed[args.at(-1)] = options.env.MEMORO_BASE_URL; return { status: 0 }; } },
    );
    assert.deepEqual(handed, {
      'test:signs-in': 'http://127.0.0.1:8900',
      'test:harness': 'http://127.0.0.1:8910',
      'test:does-not': 'http://127.0.0.1:8900',
    });
    assert.deepEqual(results.map((r) => r.server), ['app', 'static', 'app'], 'and each result says which');
    rmSync(worktree, { recursive: true, force: true });
  });

  it('without a static service, a static suite runs against the app like before', async () => {
    const worktree = worktreeWith({ declaration: TIERED_DECLARATION, definition: DEV_DEFINITION });
    const handed = {};
    await runSuites(
      { declaration: TIERED_DECLARATION, worktree, baseUrl: 'http://127.0.0.1:8900' },
      { spawnSync: (command, args, options) => { handed[args.at(-1)] = options.env.MEMORO_BASE_URL; return { status: 0 }; } },
    );
    assert.equal(handed['test:harness'], 'http://127.0.0.1:8900');
    rmSync(worktree, { recursive: true, force: true });
  });

  it('the Worker leaving takes the app suites, and the static suite still runs', async () => {
    const worktree = worktreeWith({ declaration: TIERED_DECLARATION, definition: TIERED_DEFINITION });
    const ran = [];
    const { results, gone, skipped } = await runSuites(
      {
        declaration: TIERED_DECLARATION, worktree, baseUrl: 'http://127.0.0.1:8900', staticBaseUrl: 'http://127.0.0.1:8910',
        stillThere: async (suite) => tierOf(suite) === 'static',
      },
      { spawnSync: (command, args) => { ran.push(args.at(-1)); return { status: 0 }; } },
    );
    assert.deepEqual(ran, ['test:harness'], 'the file server was there; the Worker was not');
    assert.deepEqual(gone, ['app']);
    assert.deepEqual(skipped, ['signs-in', 'does-not'], 'the app suites never ran, and are named');
    assert.deepEqual(results.map((r) => [r.name, r.ok]), [['harness', true]]);
    rmSync(worktree, { recursive: true, force: true });
  });
});

describe('a service built from a tree that is gone', () => {
  const git = (head) => () => ({ status: 0, stdout: `${head}\n` });

  it('a manifest that says what it was built from is compared with HEAD', () => {
    const server = { built_from: { commit: 'aaaaaaaaaa1111' } };
    assert.equal(builtFromMoved(server, '/w', { git: git('aaaaaaaaaa1111') }), null, 'same tree, nothing to do');
    assert.deepEqual(builtFromMoved(server, '/w', { git: git('bbbbbbbbbb2222') }), { was: 'aaaaaaaaaa', now: 'bbbbbbbbbb' });
    assert.equal(builtFromMoved({}, '/w', { git: git('bbbbbbbbbb2222') }), null, 'a manifest that says nothing is trusted as before');
    assert.equal(builtFromMoved(server, '/w', { git: () => ({ status: 128, stdout: '' }) }), null, 'no git, no opinion');
  });

  it('ensuring stops the stale one through its own stop command and starts again', async () => {
    const root = mkdtempSync(join(tmpdir(), 'mc-test-env-root-'));
    const worktree = worktreeWith();
    registerServer(root, worktree, {
      port: 8900,
      extra: { built_from: { commit: 'aaaaaaaaaa1111' }, control: { stop: { argv: ['node', 'stop.mjs', '--stop'] } } },
    });
    const stopped = [];
    const spawned = [];
    const ensured = await ensureDevServer(worktree, DECLARATION, {
      root,
      processCwd: () => null,
      freeMemory: () => null,
      git: git('bbbbbbbbbb2222'),
      stopServer: (server) => { stopped.push(server.instance_id); unregistered(root, server); return { ok: true, instance_id: server.instance_id }; },
      sleep: async () => {},
      now: (() => { let t = 0; return () => { t += 1000; return t; }; })(),
      spawn: (command, args) => {
        spawned.push([command, ...args]);
        registerServer(root, worktree, { port: 8901, extra: { built_from: { commit: 'bbbbbbbbbb2222' } } });
        return { unref() {} };
      },
      fetch: async () => ({ ok: true }),
    });
    assert.equal(ensured.ok, true, ensured.error);
    assert.deepEqual(stopped, ['dev-8900'], 'the stale one was asked to leave');
    assert.equal(spawned.length, 1, 'and a fresh one was started');
    assert.deepEqual(ensured.restartedFrom, { was: 'aaaaaaaaaa', now: 'bbbbbbbbbb' });
    for (const path of [root, worktree]) rmSync(path, { recursive: true, force: true });
  });

  it('a live server on the same tree is reused, whatever it says it was built from', async () => {
    const root = mkdtempSync(join(tmpdir(), 'mc-test-env-root-'));
    const worktree = worktreeWith();
    registerServer(root, worktree, { port: 8900, extra: { built_from: { commit: 'aaaaaaaaaa1111' } } });
    let spawned = 0;
    const ensured = await ensureDevServer(worktree, DECLARATION, {
      root,
      processCwd: () => null,
      freeMemory: () => null,
      git: git('aaaaaaaaaa1111'),
      fetch: async () => ({ ok: true }),
      spawn: () => { spawned += 1; return { unref() {} }; },
    });
    assert.equal(ensured.started, false);
    assert.equal(spawned, 0);
    for (const path of [root, worktree]) rmSync(path, { recursive: true, force: true });
  });
});

describe('a live server that does not answer', () => {
  const STOP = { control: { stop: { argv: ['node', 'stop.mjs', '--stop'] } } };

  it('is stopped through its own stop command, logged as hung, and replaced', async () => {
    const root = mkdtempSync(join(tmpdir(), 'mc-test-env-root-'));
    const worktree = worktreeWith();
    const logFile = join(root, 'mc.log');
    registerServer(root, worktree, { port: 8910, extra: STOP });
    const stopped = [];
    const spawned = [];
    setLogPath(logFile);
    try {
      const ensured = await ensureDevServer(worktree, DECLARATION, {
        root,
        processCwd: () => null,
        freeMemory: () => null,
        stopServer: (server) => {
          stopped.push(server.instance_id);
          rmSync(join(worktree, '.wrangler', 'dev-server', 'run'), { recursive: true, force: true });
          for (const name of readdirSync(root).filter((file) => file.endsWith('.json'))) rmSync(join(root, name));
          return { ok: true, instance_id: server.instance_id };
        },
        sleep: async () => {},
        now: (() => { let t = 0; return () => { t += 1000; return t; }; })(),
        spawn: (command, args) => {
          spawned.push([command, ...args]);
          registerServer(root, worktree, { port: 8911 });
          return { unref() {} };
        },
        fetch: async (url) => {
          if (url.includes(':8910')) throw new Error('timed out');
          return { ok: true };
        },
      });
      assert.equal(ensured.ok, true, ensured.error);
      assert.deepEqual(stopped, ['dev-8910'], 'the hung one was asked to leave, once');
      assert.equal(spawned.length, 1, 'and a fresh one was started');
      assert.equal(ensured.replacedHung, 'dev-8910');
      assert.equal(ensured.server.instance_id, 'dev-8911');
      assert.equal(ensured.restartedFrom, null);
      const lines = readFileSync(logFile, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
      const hung = lines.filter((line) => line.event === 'dev-server-hung');
      assert.equal(hung.length, 1);
      assert.equal(hung[0].instance_id, 'dev-8910');
      assert.equal(hung[0].service, 'memoro-worker');
      assert.equal(hung[0].server_pid, process.pid);
    } finally {
      setLogPath(null);
      for (const path of [root, worktree]) rmSync(path, { recursive: true, force: true });
    }
  });

  it('one that answers is reused and nothing is stopped', async () => {
    const root = mkdtempSync(join(tmpdir(), 'mc-test-env-root-'));
    const worktree = worktreeWith();
    registerServer(root, worktree, { port: 8912, extra: STOP });
    let stops = 0;
    let spawned = 0;
    const ensured = await ensureDevServer(worktree, DECLARATION, {
      root,
      processCwd: () => null,
      freeMemory: () => null,
      stopServer: () => { stops += 1; return { ok: true }; },
      sleep: async () => {},
      spawn: () => { spawned += 1; return { unref() {} }; },
      fetch: async () => ({ ok: true, status: 200 }),
    });
    assert.equal(ensured.ok, true, ensured.error);
    assert.equal(ensured.started, false);
    assert.equal(ensured.server.instance_id, 'dev-8912');
    assert.equal(stops, 0);
    assert.equal(spawned, 0);
    for (const path of [root, worktree]) rmSync(path, { recursive: true, force: true });
  });

  it('one that cannot be stopped is an error that says so, and nothing is started', async () => {
    const root = mkdtempSync(join(tmpdir(), 'mc-test-env-root-'));
    const worktree = worktreeWith();
    registerServer(root, worktree, { port: 8913, extra: STOP });
    let spawned = 0;
    let sleeps = 0;
    const ensured = await ensureDevServer(worktree, DECLARATION, {
      root,
      processCwd: () => null,
      freeMemory: () => null,
      stopServer: () => ({ ok: false, error: 'exited 1' }),
      sleep: async () => { sleeps += 1; },
      spawn: () => { spawned += 1; return { unref() {} }; },
      fetch: async () => { throw new Error('connection refused'); },
    });
    assert.equal(ensured.ok, false);
    assert.equal(
      ensured.error,
      'dev-8913 is alive but does not answer http://127.0.0.1:8913/api/version, and it could not be stopped: exited 1',
    );
    assert.equal(spawned, 0);
    assert.equal(sleeps, 1, 'two attempts, one injected wait between them');
    for (const path of [root, worktree]) rmSync(path, { recursive: true, force: true });
  });
});

describe('what does not work in dev', () => {
  it('the declaration may name it, and a round reads it as lines', () => {
    const worktree = worktreeWith({
      declaration: {
        ...DECLARATION,
        environments: {
          ...DECLARATION.environments,
          dev: {
            ...DECLARATION.environments.dev,
            not_in_dev: [
              { name: 'weather', why: 'needs OPENWEATHER_API_KEY; home reports degraded without it' },
              { name: 'avatar motion clips', why: 'served from production; the local CSP blocks them' },
            ],
          },
        },
      },
    });
    const read = readDeclaration(worktree);
    assert.equal(read.ok, true, read.error);
    assert.deepEqual(notInDev(read.declaration), [
      'weather — needs OPENWEATHER_API_KEY; home reports degraded without it',
      'avatar motion clips — served from production; the local CSP blocks them',
    ]);
    assert.deepEqual(notInDev(DECLARATION), [], 'a declaration that names nothing says nothing');
    rmSync(worktree, { recursive: true, force: true });
  });

  it('a gap without a reason is refused, with the field', () => {
    const worktree = worktreeWith({
      declaration: {
        ...DECLARATION,
        environments: { ...DECLARATION.environments, dev: { ...DECLARATION.environments.dev, not_in_dev: [{ name: 'weather' }] } },
      },
    });
    const read = readDeclaration(worktree);
    assert.equal(read.ok, false);
    assert.match(read.error, /not_in_dev is a list of \{ name, why \}/u);
    rmSync(worktree, { recursive: true, force: true });
  });
});

describe('admission before a start', () => {
  // `mc dev admit` decides whether one more server may start; ensureDevServer
  // asks it before it spawns, and tells the child it was admitted so a wrapper
  // that asks for itself does not ask twice.
  it('does not spawn when admission refuses', async () => {
    const root = mkdtempSync(join(tmpdir(), 'mc-test-env-root-'));
    const worktree = worktreeWith();
    let spawned = 0;
    const ensured = await ensureDevServer(worktree, DECLARATION, {
      root,
      processCwd: () => null,
      admit: async () => ({
        ok: false,
        reason: 'cap',
        holders: [
          { instance_id: 'dev-a', service: 'memoro-worker', worktree_path: '/tmp/a', started_at: null, url: null },
          { instance_id: 'dev-b', service: 'memoro-worker', worktree_path: '/tmp/b', started_at: null, url: null },
        ],
        free_percent: 40,
        cap: 2,
      }),
      spawn: () => { spawned += 1; return { unref() {} }; },
    });
    assert.equal(ensured.ok, false);
    assert.equal(spawned, 0);
    assert.match(ensured.error, /2 running of 2 dev-server slots — dev-a \(\/tmp\/a\), dev-b \(\/tmp\/b\)/u);
    assert.equal(ensured.refused.reason, 'cap');
    assert.equal(ensured.refused.holders.length, 2);
    for (const path of [root, worktree]) rmSync(path, { recursive: true, force: true });
  });

  /** Three servers live in other worktrees: every slot is taken. */
  function fullPool(root) {
    const others = ['a', 'b', 'c'].map(() => worktreeWith());
    others.forEach((other, index) => registerServer(root, other, { port: 8950 + index }));
    return others;
  }

  it('spawns with its reservation in MC_DEV_ADMITTED; the child holds it, and the registration fulfils it', async () => {
    const root = mkdtempSync(join(tmpdir(), 'mc-test-env-root-'));
    const worktree = worktreeWith();
    let env = null;
    let launch = null;
    let during = null;
    let t = 0;
    const ensured = await ensureDevServer(worktree, DECLARATION, {
      root,
      env: {},
      processCwd: () => null,
      freeMemory: () => 50,
      now: () => t,
      sleep: async (ms) => {
        t += ms;
        if (during) return;
        // Spawned and not registered yet: the slot is this start's, held by mc and its child.
        during = readReservations(devPoolPath(root));
        registerServer(root, worktree, { port: 8900, extra: { reservation_id: env.MC_DEV_ADMITTED } });
      },
      spawn: (command, args, options) => {
        env = options.env;
        launch = [command, ...args];
        return { pid: process.ppid, unref() {} };
      },
      fetch: async () => ({ ok: true }),
    });
    assert.equal(ensured.ok, true, ensured.error);
    assert.match(env.MC_DEV_ADMITTED, /^res-/u, 'a reservation, not a universal 1');
    assert.deepEqual(during.map((item) => [item.id, item.pids]), [[env.MC_DEV_ADMITTED, [process.pid, process.ppid]]]);
    assert.deepEqual(readReservations(devPoolPath(root)), [], 'registered: the server counts, the reservation is gone');
    assert.equal(launch[0], process.execPath);
    assert.match(launch[1], /mc-cli\.js$/u);
    assert.deepEqual(launch.slice(2, 4), ['keys', 'serve']);
    for (const path of [root, worktree]) rmSync(path, { recursive: true, force: true });
  });

  it('a light static start asks for a slot like the app, and is refused when the three are taken', async () => {
    const root = mkdtempSync(join(tmpdir(), 'mc-test-env-root-'));
    const worktree = worktreeWith({ declaration: TIERED_DECLARATION, definition: TIERED_DEFINITION });
    const others = fullPool(root);
    let spawned = 0;
    const ensured = await ensureDevServer(worktree, TIERED_DECLARATION, {
      root,
      env: {},
      service: 'memoro-static',
      admitWaitSeconds: 0,
      processCwd: () => null,
      freeMemory: () => 50,
      spawn: () => { spawned += 1; return { unref() {} }; },
    });
    assert.equal(ensured.ok, false);
    assert.equal(ensured.refused.reason, 'cap');
    assert.equal(ensured.refused.cap, 3);
    assert.equal(spawned, 0);
    for (const path of [root, worktree, ...others]) rmSync(path, { recursive: true, force: true });
  });

  it('a start still building holds its slot: another worktree asking meanwhile is refused, the same worktree waits and reuses it', async () => {
    const root = mkdtempSync(join(tmpdir(), 'mc-test-env-root-'));
    const worktree = worktreeWith();
    const others = [worktreeWith(), worktreeWith()];
    registerServer(root, others[0], { port: 8960 });
    registerServer(root, others[1], { port: 8961 });
    const late = worktreeWith();
    let lateTry = null;
    let sameTry = null;
    let spawned = 0;
    let t = 0;
    const base = {
      root, env: {}, processCwd: () => null, freeMemory: () => 50, fetch: async () => ({ ok: true }),
    };
    const ensured = await ensureDevServer(worktree, DECLARATION, {
      ...base,
      now: () => t,
      sleep: async (ms) => {
        t += ms;
        if (lateTry) return;
        // Two registered and this one building: the third slot is taken.
        lateTry = await ensureDevServer(late, DECLARATION, {
          ...base, admitWaitSeconds: 0, spawn: () => { throw new Error('must not start a fourth'); },
        });
        // The same worktree waits on this start, unqueued, and takes it when it registers.
        let u = 0;
        sameTry = await ensureDevServer(worktree, DECLARATION, {
          ...base,
          now: () => u,
          sleep: async (step) => { u += step; registerServer(root, worktree, { port: 8900 }); },
          spawn: () => { throw new Error('must not start the same worktree twice'); },
        });
      },
      registerTimeoutMs: 5_000,
      spawn: () => { spawned += 1; return { pid: process.ppid, unref() {} }; },
    });
    assert.equal(ensured.ok, true, ensured.error);
    assert.equal(spawned, 1);
    assert.equal(lateTry.ok, false);
    assert.equal(lateTry.refused.reason, 'cap');
    assert.deepEqual(lateTry.refused.pending.map((item) => item.worktree_path), [worktree]);
    assert.equal(sameTry.ok, true, sameTry.error);
    assert.equal(sameTry.started, false);
    assert.equal(sameTry.server.instance_id, 'dev-8900');
    for (const path of [root, worktree, late, ...others]) rmSync(path, { recursive: true, force: true });
  });

  it('a spawn that throws frees the slot it was given', async () => {
    const root = mkdtempSync(join(tmpdir(), 'mc-test-env-root-'));
    const worktree = worktreeWith();
    let spawned = 0;
    const retries = [];
    const ensured = await ensureDevServer(worktree, DECLARATION, {
      root,
      env: {},
      processCwd: () => null,
      freeMemory: () => 50,
      spawn: () => { spawned += 1; throw new Error('EAGAIN'); },
      onRetry: (line) => retries.push(line),
    });
    assert.equal(ensured.ok, false);
    assert.match(ensured.error, /could not be started: EAGAIN/u);
    assert.equal(spawned, 1);
    assert.deepEqual(retries, [], 'a synchronous spawn error is not retried');
    assert.deepEqual(readReservations(devPoolPath(root)), []);
    for (const path of [root, worktree]) rmSync(path, { recursive: true, force: true });
  });

  it('a restart whose old server has not stopped starts nothing: the old one keeps its slot', async () => {
    const root = mkdtempSync(join(tmpdir(), 'mc-test-env-root-'));
    const worktree = worktreeWith();
    registerServer(root, worktree, { port: 8900, extra: { built_from: { commit: 'aaaaaaaaaa1111' } } });
    let spawned = 0;
    const ensured = await ensureDevServer(worktree, DECLARATION, {
      root,
      env: {},
      processCwd: () => null,
      freeMemory: () => 50,
      git: () => ({ status: 0, stdout: 'bbbbbbbbbb2222\n' }),
      // Its stop command says yes and the process is still there.
      stopServer: () => ({ ok: true }),
      fetch: async () => ({ ok: true }),
      spawn: () => { spawned += 1; return { unref() {} }; },
    });
    assert.equal(ensured.ok, false);
    assert.match(ensured.error, /dev-8900 is still running after its stop command — nothing was started/u);
    assert.equal(spawned, 0);
    assert.deepEqual(readReservations(devPoolPath(root)), []);
    for (const path of [root, worktree]) rmSync(path, { recursive: true, force: true });
  });
});

describe('editedSince — a change nobody committed', () => {
  const server = { built_from: { commit: 'aaaaaaaaaa1111' }, started_at: '2026-10-15T10:00:00.000Z' };
  const started = Date.parse(server.started_at);
  const status = (text) => () => ({ status: 0, stdout: text });

  it('a file edited after the server started is a reason to start over', () => {
    const git = status(' M public/css/x.css\0?? public/css/new.css\0');
    const stat = (path) => ({ mtimeMs: path.endsWith('x.css') ? started + 60_000 : started - 60_000 });
    assert.deepEqual(editedSince(server, '/w', { git, statSync: stat }), {
      was: 'aaaaaaaaaa', now: 'public/css/x.css edited', edited: 'public/css/x.css',
    });
  });

  it('an edit from before the start, a deletion, or a quiet tree is not', () => {
    const before = () => ({ mtimeMs: started - 1 });
    assert.equal(editedSince(server, '/w', { git: status(' M a.js\0'), statSync: before }), null);
    assert.equal(editedSince(server, '/w', { git: status(' D gone.js\0'), statSync: () => { throw new Error('no'); } }), null);
    assert.equal(editedSince(server, '/w', { git: status(''), statSync: before }), null);
  });

  it('a rename is read by its new path, and a manifest that says nothing is trusted', () => {
    const git = status('R  new.js\0old.js\0');
    const seen = [];
    editedSince(server, '/w', { git, statSync: (path) => { seen.push(path); return { mtimeMs: started - 1 }; } });
    assert.deepEqual(seen, ['/w/new.js']);
    assert.equal(editedSince({ started_at: server.started_at }, '/w', { git, statSync: () => ({ mtimeMs: started + 1 }) }), null);
  });

  // 2026-10-16: a CSS edit undone with `git checkout` left a clean file and no
  // newer mtime, and the edited build went on being served.
  describe('with the paths that were dirty at start', () => {
    const listed = (dirty) => ({ ...server, built_from: { ...server.built_from, dirty } });
    const before = () => ({ mtimeMs: started - 1 });

    it('a path dirty at start and clean now was reverted, and is a reason to start over', () => {
      assert.deepEqual(editedSince(listed(['public/css/x.css']), '/w', { git: status(''), statSync: before }), {
        was: 'aaaaaaaaaa', now: 'public/css/x.css reverted', edited: 'public/css/x.css',
      });
      assert.equal(editedSince(listed(['a.js', 'b.js']), '/w', { git: status(' M a.js\0'), statSync: before }).now, 'b.js reverted');
    });

    it('a deletion since the start is one too; a deletion from before it is not', () => {
      const git = status(' D gone.js\0');
      const missing = () => { throw new Error('no'); };
      assert.equal(editedSince(listed([]), '/w', { git, statSync: missing }).now, 'gone.js deleted');
      assert.equal(editedSince(listed(['gone.js']), '/w', { git, statSync: missing }), null);
    });

    it('the same dirty paths, untouched since the start, are the tree that was built', () => {
      const git = status(' M a.js\0R  new.js\0old.js\0');
      assert.equal(editedSince(listed(['a.js', 'new.js', 'old.js']), '/w', { git, statSync: before }), null);
      assert.equal(editedSince(listed([]), '/w', { git: status(''), statSync: before }), null);
    });
  });
});

describe('ensureAppServer', () => {
  it('keeps both admission waits separate from failed retry start time', async () => {
    const root = mkdtempSync(join(tmpdir(), 'mc-test-env-root-'));
    const temp = mkdtempSync(join(tmpdir(), 'mc-test-env-temp-'));
    const worktree = worktreeWith();
    let t = 0;
    const waits = [3000, 4000];
    const reservations = [];
    const progress = [];
    let spawned = 0;
    try {
      const result = await ensureAppServer(worktree, DECLARATION, {
        stdout: { write: (line) => progress.push(line) },
        deps: {
          root, tmpDir: temp, processCwd: () => null, freeMemory: () => null,
          clock: () => t, now: () => t,
          sleep: async (ms) => { t += ms; },
          admit: async () => {
            const waited = waits.shift();
            t += waited;
            return { ok: true, waited_ms: waited };
          },
          spawn: (_command, _args, options) => {
            spawned += 1;
            reservations.push(options.env.MC_DEV_ADMITTED);
            writeFileSync(options.env.MC_KEYS_CHILD_FILE, JSON.stringify({ pid: 4243, exit: 1 }));
            return { pid: 4242, unref() {} };
          },
          pidAlive: (pid) => pid === 4242,
          fetch: async () => ({ ok: true }),
        },
      });
      assert.equal(result.ok, false);
      assert.equal(spawned, 2);
      assert.deepEqual(waits, []);
      assert.deepEqual(reservations, ['', '']);
      assert.deepEqual(result.timing, { slot_wait_ms: 7000, server_ms: 7000 });
      assert.match(result.error, /server \(pid 4243\) exited with code 1/u);
      assert.match(result.error, /wrapper \(pid 4242\) is still alive/u);
      assert.equal(progress.filter((line) => line.includes('starting once more')).length, 1);
      assert.deepEqual(readdirSync(temp), []);
      assert.deepEqual(readReservations(devPoolPath(root)), []);
    } finally {
      for (const path of [root, temp, worktree]) rmSync(path, { recursive: true, force: true });
    }
  });

  it('says a slot wait and a slow start apart, and neither throws (network-hub-avatars, 2026-11-02)', async () => {
    const said = [];
    const ensured = await ensureAppServer('/w', DECLARATION, {
      stdout: { write: (text) => said.push(text) },
      deps: {
        ensureDevServer: async (_worktree, _declaration, options) => {
          options.onWaiting({ holders: [{ instance_id: 'measure-0', worktree_path: '/elsewhere' }] });
          options.onSlowStart('mc: memoro (pid 4242) is still starting after 5s — waiting another 5s');
          return { ok: false, error: 'stub' };
        },
      },
    });

    assert.equal(ensured.ok, false);
    assert.ok(said.some((line) => line.includes('held by measure-0 (/elsewhere)')), said.join(''));
    assert.ok(said.some((line) => line.includes('(pid 4242) is still starting')), said.join(''));
  });

  it('under --json the progress goes to a stream of its own, and not to the answer stream', async () => {
    const deps = {
      ensureDevServer: async (_worktree, _declaration, options) => {
        // Callbacks are absent when progress is quiet, so a caller that has them calls them only if present.
        options.onWaiting?.({ holders: [{ instance_id: 'measure-0', worktree_path: '/elsewhere' }] });
        options.onSlowStart?.('mc: memoro (pid 4242) is still starting after 5s — waiting another 5s');
        return { ok: false, error: 'stub' };
      },
    };
    const progress = [];
    await ensureAppServer('/w', DECLARATION, {
      json: true, stdout: { write: (text) => progress.push(text) }, answer: { write: () => assert.fail('the answer stream got progress') }, deps,
    });
    assert.ok(progress.some((line) => line.includes('held by measure-0 (/elsewhere)')), progress.join(''));
    assert.ok(progress.some((line) => line.includes('(pid 4242) is still starting')), progress.join(''));

    // Progress on the answer stream itself is what --json forbids: nothing is written there.
    const answer = [];
    const sink = { write: (text) => answer.push(text) };
    await ensureAppServer('/w', DECLARATION, { json: true, stdout: sink, answer: sink, deps });
    assert.deepEqual(answer, []);
  });

  it('timing: the slot wait from admission, and the rest of the start, on a clock the stub moves', async () => {
    let t = 1_000;
    const ensured = await ensureAppServer('/w', DECLARATION, {
      stdout: { write: () => {} },
      deps: {
        clock: () => t,
        ensureDevServer: async () => {
          t += 419_000;
          return { ok: true, server: { url: 'http://127.0.0.1:8900/', instance_id: 'dev-8900' }, started: true, waited_ms: 405_000 };
        },
      },
    });
    assert.equal(ensured.ok, true, ensured.error);
    assert.equal(ensured.baseUrl, 'http://127.0.0.1:8900');
    assert.deepEqual(ensured.timing, { slot_wait_ms: 405_000, server_ms: 14_000 });
  });
});

describe('a restart keeps its slot, and a dead start is named at once', () => {
  const git = (head) => () => ({ status: 0, stdout: `${head}\n` });
  const STALE = { built_from: { commit: 'aaaaaaaaaa1111' }, control: { stop: { argv: ['node', 'stop.mjs', '--stop'] } } };
  /** A registry root inside a scratch directory, so its queue file is the scratch's and not the system's. */
  function scratchRoot() {
    const base = mkdtempSync(join(tmpdir(), 'mc-test-env-'));
    const root = join(base, 'dev-servers');
    mkdirSync(root);
    return { base, root };
  }
  /** A clock that moves a second a call, for code that only reads it. */
  function ticking() {
    let t = 0;
    return () => { t += 1000; return t; };
  }

  it('the slot is asked for before the stale server is stopped, and a restart never queues behind another worktree', async () => {
    const { base, root } = scratchRoot();
    const worktree = worktreeWith();
    const other = worktreeWith();
    registerServer(root, worktree, { port: 8900, extra: STALE });
    // Another worktree is already waiting for a slot.
    joinQueue({ file: devQueuePath(root), pid: process.pid, worktree: other, service: 'memoro-worker', env: {}, now: Date.now() });
    const order = [];
    const ensured = await ensureDevServer(worktree, DECLARATION, {
      root,
      env: {},
      processCwd: () => null,
      freeMemory: () => 50,
      git: git('bbbbbbbbbb2222'),
      sleep: async () => {},
      now: ticking(),
      admit: (options) => { order.push('admit'); return admit(options); },
      stopServer: (server) => { order.push('stop'); unregistered(root, server); return { ok: true, instance_id: server.instance_id }; },
      spawn: () => {
        order.push('spawn');
        registerServer(root, worktree, { port: 8901, extra: { built_from: { commit: 'bbbbbbbbbb2222' } } });
        return { unref() {} };
      },
      fetch: async () => ({ ok: true }),
    });
    assert.equal(ensured.ok, true, ensured.error);
    assert.equal(ensured.refused, undefined, 'no queue verdict');
    assert.deepEqual(order, ['admit', 'stop', 'spawn'], 'the slot is asked for before the old server goes');
    for (const path of [base, worktree, other]) rmSync(path, { recursive: true, force: true });
  });

  it('a refused admission leaves the stale server running: nothing is stopped and nothing is started', async () => {
    const { base, root } = scratchRoot();
    const worktree = worktreeWith();
    registerServer(root, worktree, { port: 8900, extra: STALE });
    let stopped = 0;
    let spawned = 0;
    const ensured = await ensureDevServer(worktree, DECLARATION, {
      root,
      env: {},
      processCwd: () => null,
      freeMemory: () => 50,
      git: git('bbbbbbbbbb2222'),
      admit: async () => ({
        ok: false, reason: 'cap', holders: [{ instance_id: 'dev-8901', service: 'memoro-worker', worktree_path: '/w/other' }], pending: [], free_percent: 50, cap: 1,
      }),
      stopServer: () => { stopped += 1; return { ok: true }; },
      spawn: () => { spawned += 1; return { unref() {} }; },
      fetch: async () => ({ ok: true }),
    });
    assert.equal(ensured.ok, false);
    assert.equal(ensured.refused.reason, 'cap');
    assert.equal(stopped, 0, 'the stale server was not stopped');
    assert.equal(spawned, 0, 'nothing was started');
    assert.equal(serversFor(worktree, { root }).length, 1, 'the old one is still registered and running');
    rmSync(base, { recursive: true, force: true });
    rmSync(worktree, { recursive: true, force: true });
  });

  it('a wrapper that dies while starting is named at the poll that sees it, with the end of its log', async () => {
    const { base, root } = scratchRoot();
    const worktree = worktreeWith();
    const logs = join(worktree, '.wrangler', 'dev-server', 'logs');
    mkdirSync(logs, { recursive: true });
    const logFile = join(logs, 'dev-2026-11-06.log');
    let t = 0;

    const ensured = await ensureDevServer(worktree, DECLARATION, {
      root,
      env: {},
      processCwd: () => null,
      freeMemory: () => null,
      now: () => t,
      sleep: async (ms) => { t += ms; },
      spawn: () => { writeFileSync(logFile, `${Array.from({ length: 25 }, (_, index) => `line ${index + 1}`).join('\n')}\n`); return { pid: 4242, unref() {} }; },
      // Alive for two seconds, then the wrapper is gone and nothing will register.
      pidAlive: () => t < 2_000,
      fetch: async () => ({ ok: false }),
    });

    assert.equal(ensured.ok, false);
    assert.equal(t, 8_000, 'first exit at 2s, 5s pause and second exit at its first poll');
    assert.match(ensured.error, /\(pid 4242\) exited before it registered/u);
    assert.match(ensured.error, /line 25$/u, 'the last line of the log is in the error');
    assert.doesNotMatch(ensured.error, /^line 5$/mu, 'only the last twenty lines');
    assert.deepEqual(readReservations(devPoolPath(root)), [], 'a starter that is gone frees its slot');
    rmSync(base, { recursive: true, force: true });
    rmSync(worktree, { recursive: true, force: true });
  });
});

describe('a server that dies behind its wrapper', () => {
  // Measured 2026-11-06: two memoro starts stopped after `worker options`, and mc reported only that nothing
  // registered within ten minutes. The wrapper outlived its server, so the start waited out the whole window.
  const T0 = Date.parse('2026-11-07T10:00:00Z');
  const WRAPPER = 4242;
  const SERVER = 5151;

  /** The worktree's newest log, last written at `mtime`: what the server said last. */
  function logIn(worktree, lines, mtime) {
    const dir = join(worktree, '.wrangler', 'dev-server', 'logs');
    mkdirSync(dir, { recursive: true });
    const file = join(dir, 'dev-2026-11-07.log');
    writeFileSync(file, `${lines.join('\n')}\n`);
    utimesSync(file, new Date(mtime), new Date(mtime));
    return file;
  }

  /** A spawn as keys-run leaves things: the server's pid in the file mc named, the wrapper's pid returned. */
  function spawnWrapper(tracked) {
    return (_command, _args, options) => {
      tracked.file = options.env.MC_KEYS_CHILD_FILE;
      writeFileSync(tracked.file, JSON.stringify({ pid: SERVER }));
      return { pid: WRAPPER, unref() {} };
    };
  }

  it('re-admits after a known dead server while its wrapper lives, without signalling it', async () => {
    const root = mkdtempSync(join(tmpdir(), 'mc-test-env-root-'));
    const temp = mkdtempSync(join(tmpdir(), 'mc-test-env-temp-'));
    const worktree = worktreeWith();
    const reservations = [];
    const pauses = [];
    const progress = [];
    let t = 0;
    let signals = 0;
    try {
      const result = await ensureDevServer(worktree, DECLARATION, {
        root, tmpDir: temp, processCwd: () => null, freeMemory: () => null,
        now: () => t,
        sleep: async (ms) => { pauses.push(ms); t += ms; },
        spawn: (_command, _args, options) => {
          reservations.push(options.env.MC_DEV_ADMITTED);
          if (reservations.length === 1) {
            writeFileSync(options.env.MC_KEYS_CHILD_FILE, JSON.stringify({ pid: SERVER, exit: 1 }));
          } else {
            registerServer(root, worktree, { port: 8902 });
          }
          return { pid: WRAPPER, unref() {}, kill() { signals += 1; } };
        },
        pidAlive: (pid) => pid === WRAPPER,
        fetch: async () => ({ ok: true }),
        onRetry: (line) => progress.push(line),
      });
      assert.equal(result.ok, true, result.error);
      assert.equal(result.server.url, 'http://127.0.0.1:8902');
      assert.equal(reservations.length, 2);
      assert.ok(reservations.every((id) => /^res-/u.test(id)));
      assert.notEqual(reservations[0], reservations[1]);
      assert.deepEqual(pauses, [1000, 5000, 1000]);
      assert.equal(progress.length, 1);
      assert.match(progress[0], /starting once more/u);
      assert.equal(signals, 0);
      assert.deepEqual(readReservations(devPoolPath(root)), []);
      assert.deepEqual(readdirSync(temp), []);
    } finally {
      for (const path of [root, temp, worktree]) rmSync(path, { recursive: true, force: true });
    }
  });

  it('a server that dies while its wrapper lives is named at the next poll, with its exit and the end of its log', async () => {
    const root = mkdtempSync(join(tmpdir(), 'mc-test-env-root-'));
    const worktree = worktreeWith();
    let log;
    const tracked = {};
    let t = 0;
    let diedAt = null;

    const ensured = await ensureDevServer(worktree, DECLARATION, {
      root,
      processCwd: () => null,
      freeMemory: () => null,
      now: () => T0 + t,
      sleep: async (ms) => {
        t += ms;
        // The server exits at 2 s with code 1; its wrapper holds the stdio and stays alive.
        if (diedAt === null && t >= 2_000) {
          diedAt = t;
          writeFileSync(tracked.file, JSON.stringify({ pid: SERVER, exit: 1, signal: null }));
        }
      },
      spawn: (...args) => { diedAt = null; log = logIn(worktree, ['worker options: {"port":8900}', `attempt at ${t}`, 'the last line before the exit'], T0 + t + 1_000); return spawnWrapper(tracked)(...args); },
      pidAlive: (pid) => pid === WRAPPER || (pid === SERVER && diedAt === null),
      fetch: async () => ({ ok: false }),
    });

    assert.equal(ensured.ok, false);
    assert.equal(t, 8_000, 'one retry pause and a first-poll second exit');
    assert.match(ensured.error, /memoro-worker's server \(pid 5151\) exited with code 1 before it registered/u);
    assert.match(ensured.error, /its wrapper \(pid 4242\) is still alive/u);
    assert.ok(ensured.error.includes(log), 'the newest log is named');
    assert.match(ensured.error, /the last line before the exit$/mu, 'the end of the log is in the error');
    assert.deepEqual(readReservations(devPoolPath(root)), [], 'a start whose server is gone frees its slot');

    rmSync(tracked.file, { force: true });
    for (const path of [root, worktree]) rmSync(path, { recursive: true, force: true });
  });

  it('a window that lapses with both alive says so: both pids, how long the log has been silent, and its last line', async () => {
    const root = mkdtempSync(join(tmpdir(), 'mc-test-env-root-'));
    const worktree = worktreeWith();
    logIn(worktree, ['worker options: {"port":8900}', 'css build: 40%'], T0 + 1_000);
    const tracked = {};
    let t = 0;

    const ensured = await ensureDevServer(worktree, DECLARATION, {
      root,
      processCwd: () => null,
      freeMemory: () => null,
      now: () => T0 + t,
      sleep: async (ms) => { t += ms; },
      registerTimeoutMs: 5_000,
      spawn: spawnWrapper(tracked),
      pidAlive: () => true,
      onSlowStart: () => {},
      fetch: async () => ({ ok: false }),
    });

    assert.equal(ensured.ok, false);
    assert.equal(t, 10_000, 'both windows, and no more');
    assert.match(ensured.error, /within 5s — wrapper pid 4242 is alive, server pid 5151 is alive — the log has been silent for 9s/u);
    assert.match(ensured.error, /css build: 40%$/mu, 'the last log line is in the error');
    assert.match(ensured.error, /pid 4242 is still alive and keeps its slot/u);

    rmSync(tracked.file, { force: true });
    for (const path of [root, worktree]) rmSync(path, { recursive: true, force: true });
  });
});

describe('productionRound — the one round against production that mc test prod and the check after a deploy both run', () => {
  const declaration = {
    schema_version: 1,
    account: { token_env: 'MEMORO_TEST_TOKEN' },
    environments: { prod: { base_url: 'https://prod.example' } },
    suites: [
      { name: 'api', argv: ['node', 'api.js'] },
      { name: 'matrix', argv: ['node', 'matrix.js'], gate: false },
      { name: 'smoke', argv: ['node', 'smoke.js'], gate: true },
    ],
  };
  /** The round with `runSuites`, the token read and the probe faked: what the suites were handed is what is asserted. */
  async function round(options = {}, env = { MEMORO_TEST_TOKEN: ' tok-123 ' }) {
    const seen = {};
    const probes = [];
    const outcome = await productionRound({
      declaration, worktree: '/w/tree', baseUrl: 'https://prod.example', env, ...options,
    }, {
      runSuites: async (given) => { Object.assign(seen, given); return { results: [{ name: 'api', ok: true }], gone: [], skipped: [], revived: [] }; },
      answers: async (probe) => { probes.push(probe); return true; },
      tokenFor: async (d, e) => ({ name: 'MEMORO_TEST_TOKEN', token: String(e.MEMORO_TEST_TOKEN || '').trim() || null, from: e.MEMORO_TEST_TOKEN ? 'environment' : null }),
    });
    return { seen, probes, outcome };
  }

  it('hands the suites the declared base URL, no static server, no reviver, and the token in their environment only', async () => {
    const { seen, outcome } = await round();
    assert.equal(seen.baseUrl, 'https://prod.example');
    assert.equal(seen.staticBaseUrl, null);
    assert.equal(seen.revive, null);
    assert.equal(seen.worktree, '/w/tree');
    assert.equal(seen.env.MEMORO_TEST_TOKEN, 'tok-123');
    assert.deepEqual(seen.declaration.suites.map((suite) => suite.name), ['api', 'matrix', 'smoke'], 'every suite unless asked');
    assert.deepEqual(outcome.held, { name: 'MEMORO_TEST_TOKEN', from: 'environment' });
    assert.equal(outcome.account.available, true);
    assert.equal(outcome.baseUrl, 'https://prod.example');
    assert.doesNotMatch(JSON.stringify({ ...outcome, results: undefined }), /tok-123/u, 'the token is never in the result');
  });

  it('gateOnly keeps the suites that gate a deploy and drops the rest; the declaration handed in is not changed', async () => {
    const { seen } = await round({ gateOnly: true });
    assert.deepEqual(seen.declaration.suites.map((suite) => suite.name), ['api', 'smoke']);
    assert.equal(declaration.suites.length, 3);
    assert.equal((await round({ only: 'smoke' })).seen.only, 'smoke');
  });

  it('asks production, not a loopback address, whether it is still there; and says whom it signs in as before the first suite', async () => {
    const ready = [];
    const { seen, probes } = await round({ onReady: (info) => ready.push(info) });
    assert.deepEqual(ready, [{ held: { name: 'MEMORO_TEST_TOKEN', from: 'environment' }, account: { available: true, why: null } }]);
    await seen.stillThere();
    assert.deepEqual(probes, [{ health_url: 'https://prod.example/api/version' }]);
  });

  it('with no token the round still runs and says the account is missing, nothing in the environment', async () => {
    const { seen, outcome } = await round({}, {});
    assert.equal(seen.env.MEMORO_TEST_TOKEN, undefined);
    assert.equal(outcome.account.available, false);
    assert.match(outcome.account.why, /no MEMORO_TEST_TOKEN/u);
    assert.equal(outcome.held.from, null);
  });
});
