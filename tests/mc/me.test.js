/**
 * `mc me` against a fake production.
 *
 * No network and no keychain: fetch, getSecret, setSecret and deleteSecret are
 * the deps. What is asserted is the half mc owns: which request it sends with
 * which token, that it names no account, and the one line it says for each of
 * production's answers, with its exit code.
 */
import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';

import { readable, run, usage } from '../../src/mc/commands/me.js';
import { commandUsage } from '../../src/mc/command-help.js';

const TOKEN = 'mem_diagnostics-fixture-secret';
const PROD = 'https://meetmemoro.app';

function sink() {
  let text = '';
  return { write: (chunk) => { text += chunk; return true; }, get text() { return text; } };
}

const CATALOGUE = {
  ok: true,
  account: { userId: 'u-owner', email: 'owner@example.test', owner: true },
  reads: [
    { kind: 'account.sessions', area: 'account', summary: 'your sessions', requiresDebug: false, params: {} },
    { kind: 'play.games', area: 'play', summary: 'your games', requiresDebug: false, params: { limit: { type: 'integer', min: 1, max: 50, default: 10, summary: 'at most' } } },
  ],
  actions: [
    { kind: 'chat.reset', area: 'chat', summary: 'reset your chat', scope: 'account', params: {} },
  ],
  logs: { configured: true, windowMaxSeconds: 604800, params: { since: { type: 'time', summary: 'from' } } },
  debug: { params: { enabled: { type: 'boolean', required: true, summary: 'on or off' } } },
};

/**
 * `mc me <argv…>` with a fake production that answers `answer(request)`
 * (a Response, or a value thrown) and a keychain holding `token`.
 */
async function me(argv, { answer = () => Response.json(CATALOGUE), token = TOKEN } = {}) {
  const stdout = sink();
  const stderr = sink();
  const requests = [];
  const stored = {};
  const deleted = [];
  const deps = {
    stdout,
    stderr,
    getSecret: async (name) => (name === 'MEMORO_DIAGNOSTICS_TOKEN' ? token : null),
    setSecret: async (name, value) => { stored[name] = value; },
    deleteSecret: async (name) => { deleted.push(name); },
    sleep: async () => {},
    openBrowserFn: async () => { throw new Error('mc me opens no browser'); },
    fetch: async (url, options = {}) => {
      const request = {
        url,
        path: new URL(url).pathname,
        query: Object.fromEntries(new URL(url).searchParams),
        method: options.method,
        redirect: options.redirect,
        body: JSON.parse(options.body ?? 'null'),
        headers: new Headers(options.headers),
      };
      requests.push(request);
      return answer(request);
    },
  };
  const code = await run(argv, deps);
  return { code, stdout: stdout.text, stderr: stderr.text, requests, stored, deleted };
}

const refused = (status, body) => () => Response.json({ ok: false, ...body }, { status });

/** One refusal: exit 2, the line alone on stderr, nothing on stdout. */
function assertLine(result, line) {
  assert.equal(result.stderr, `mc: ${line}\n`);
  assert.equal(result.code, 2, result.stderr);
  assert.equal(result.stdout, '');
}

describe('mc me: what production says, one line each', () => {
  const cases = [
    ['a route production does not have', ['account.sessions'], () => new Response('Not found', { status: 404 }),
      'production does not have diagnostics yet — mc me again after the next deploy'],
    ['a 404 with another error', ['list'], refused(404, { error: 'not_found' }),
      'production does not have diagnostics yet — mc me again after the next deploy'],
    ['no diagnostics token on the request', ['whoami'], refused(401, { error: 'diagnostics_token_required' }),
      'you are not signed in for your account\'s diagnostics — mc me login'],
    ['a token no longer accepted', ['whoami'], refused(401, { error: 'invalid_token' }),
      'your diagnostics token is no longer accepted — mc me login'],
    ['a token of another client', ['whoami'], refused(403, { error: 'not_a_diagnostics_token' }),
      'this token is not a diagnostics token — mc me login'],
    ['a token of an account that is not admin', ['whoami'], refused(403, { error: 'admin_role_required' }),
      'diagnostics are for the admin account — mc me login, signed in as it'],
    ['a request production read as naming an account', ['account.sessions'], refused(400, { error: 'account_selector_refused', param: 'uid' }),
      'mc me reads the account you signed in as and takes no account — mc me whoami'],
    ['a read production does not have', ['account.nothing'], refused(404, { error: 'unknown_read', kind: 'account.nothing' }),
      'no read named account.nothing — mc me list'],
    ['an action production does not have', ['act', 'chat.nothing'], refused(404, { error: 'unknown_action', kind: 'chat.nothing' }),
      'no read named chat.nothing — mc me list'],
    ['a parameter the read does not take', ['account.sessions', '--colour', 'red'], refused(400, { error: 'param_not_admitted', kind: 'account.sessions', param: 'colour' }),
      'account.sessions takes no --colour — mc me help account.sessions'],
    ['a read that needs debug capture', ['chat.turns'], refused(403, { error: 'debug_required', kind: 'chat.turns' }),
      'debug capture is off for your account — mc me debug on --ttl 3600'],
    ['an apply production found without a reason', ['act', 'chat.reset', '--apply', '--reason', 'x'], refused(400, { error: 'reason_required', kind: 'chat.reset' }),
      'chat.reset changes your account and needs a reason — mc me act chat.reset --apply --reason "<why>"'],
    ['a log window wider than seven days', ['logs', '--since', '2026-01-01T00:00:00Z'], refused(400, { error: 'window_too_wide', kind: 'logs', windowMaxSeconds: 604800 }),
      'the window is at most seven days — mc me logs --since <iso within the last 7 days>'],
    ['no log reader on production', ['logs'], refused(503, { error: 'log_reader_unconfigured' }),
      'production has no log reader configured — mc me logs again after the next deploy'],
  ];
  for (const [what, argv, answer, line] of cases) {
    it(`${what}: ${line}`, async () => {
      const result = await me(argv, { answer });
      assertLine(result, line);
      assert.equal(result.requests.length, 1);
      assert.equal(result.requests[0].headers.get('Authorization'), `Bearer ${TOKEN}`);
      assert.equal(result.requests[0].redirect, 'error');
      assert.ok(result.requests[0].url.startsWith(`${PROD}/api/me/`), result.requests[0].url);
    });
  }

  it('a 401 keeps the stored token, as mc shot does', async () => {
    const result = await me(['whoami'], { answer: refused(401, { error: 'invalid_token' }) });
    assert.deepEqual(result.deleted, []);
  });

  it('a value the read refuses names the parameter', async () => {
    const result = await me(['play.games', '--limit', '900'], { answer: refused(400, { error: 'param_invalid', kind: 'play.games', param: 'limit' }) });
    assertLine(result, 'play.games cannot take that --limit — mc me help play.games');
  });

  it('an answer it has no line for is said with its status, exit 1', async () => {
    const result = await me(['account.sessions'], { answer: refused(500, { error: 'read_failed', kind: 'account.sessions' }) });
    assert.equal(result.stderr, 'mc: production answered HTTP 500 (read_failed)\n');
    assert.equal(result.code, 1);
  });

  it('production out of reach is exit 1', async () => {
    const result = await me(['whoami'], { answer: () => { throw new TypeError('fetch failed'); } });
    assert.equal(result.stderr, 'mc: could not reach production\n');
    assert.equal(result.code, 1);
  });
});

describe('mc me: refused before any request', () => {
  it('without a stored token: not signed in', async () => {
    for (const argv of [['whoami'], ['list'], ['account.sessions'], ['logs'], ['debug', 'status'], ['act', 'chat.reset']]) {
      const result = await me(argv, { token: null });
      assertLine(result, 'you are not signed in for your account\'s diagnostics — mc me login');
      assert.deepEqual(result.requests, [], argv.join(' '));
    }
  });

  it('every flag that would name an account, in either spelling, on every form', async () => {
    const selectors = ['userId', 'user_id', 'uid', 'user', 'targetUserId', 'email', 'account', 'accountId', 'founderAccountId', 'ownerUserId'];
    for (const selector of selectors) {
      for (const argv of [
        ['account.sessions', `--${selector}`, 'u-other'],
        ['account.sessions', `--${selector}=u-other`],
        ['act', 'chat.reset', `--${selector}`, 'u-other', '--apply', '--reason', 'why'],
        ['logs', `--${selector}`, 'u-other'],
        ['debug', 'on', `--${selector}`, 'u-other'],
        ['whoami', `--${selector}`],
        ['login', `--${selector}`, 'u-other'],
      ]) {
        const result = await me(argv);
        assertLine(result, 'mc me reads the account you signed in as and takes no account — mc me whoami');
        assert.deepEqual(result.requests, [], argv.join(' '));
      }
    }
  });

  it('--apply without --reason', async () => {
    for (const argv of [['act', 'chat.reset', '--apply'], ['act', 'chat.reset', '--apply', '--reason', '  ']]) {
      const result = await me(argv);
      assertLine(result, 'chat.reset changes your account and needs a reason — mc me act chat.reset --apply --reason "<why>"');
      assert.deepEqual(result.requests, []);
    }
  });

  it('a parameter logs or debug does not take', async () => {
    let result = await me(['logs', '--colour', 'red']);
    assertLine(result, 'logs takes no --colour — mc me help logs');
    assert.deepEqual(result.requests, []);
    result = await me(['debug', 'on', '--colour', 'red']);
    assertLine(result, 'debug takes no --colour — mc me help debug');
    assert.deepEqual(result.requests, []);
  });

  it('debug: a state it has, --ttl only for on and in whole seconds', async () => {
    for (const [argv, line] of [
      [['debug'], 'mc me debug takes on, off or status'],
      [['debug', 'maybe'], 'mc me debug takes on, off or status'],
      [['debug', 'off', '--ttl', '60'], '--ttl is for mc me debug on'],
      [['debug', 'on', '--ttl', '1.5'], '--ttl takes whole seconds'],
    ]) {
      const result = await me(argv);
      assertLine(result, line);
      assert.deepEqual(result.requests, []);
    }
  });

  it('the bare verb prints its usage, exit 2', async () => {
    const result = await me([]);
    assert.equal(result.code, 2);
    assert.equal(result.stderr, usage());
    assert.deepEqual(result.requests, []);
  });
});

describe('mc me: reads, logs, debug and actions', () => {
  it('a read sends its parameters as the query and prints the data readably', async () => {
    const result = await me(['play.games', '--limit', '5', '--state=open'], {
      answer: () => Response.json({ ok: true, kind: 'play.games', data: { games: [{ id: 'g1', moves: 3 }], total: 1, last: null } }),
    });
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.requests[0].method, 'GET');
    assert.equal(result.requests[0].path, '/api/me/diagnostics/reads/play.games');
    assert.deepEqual(result.requests[0].query, { limit: '5', state: 'open' });
    assert.equal(result.stdout, 'games:\n  - id: g1\n    moves: 3\ntotal: 1\nlast: null\n');
    assert.equal(result.stderr, '');
  });

  it('--json prints production\'s answer as it came', async () => {
    const answer = { ok: true, kind: 'account.sessions', data: { sessions: [] } };
    const result = await me(['account.sessions', '--json'], { answer: () => Response.json(answer) });
    assert.equal(result.code, 0);
    assert.deepEqual(JSON.parse(result.stdout), answer);
    assert.deepEqual(result.requests[0].query, {});
  });

  it('whoami and list read the catalogue; the token is never printed', async () => {
    const who = await me(['whoami']);
    assert.equal(who.code, 0);
    assert.equal(who.stdout, 'owner@example.test  u-owner  the owner\n');
    assert.equal(who.requests[0].path, '/api/me/diagnostics');
    assert.deepEqual(JSON.parse((await me(['whoami', '--json'])).stdout), CATALOGUE.account);

    const listed = await me(['list']);
    assert.equal(listed.code, 0);
    assert.match(listed.stdout, /^reads — mc me <kind>\n {2}account\.sessions +your sessions\n/u);
    assert.match(listed.stdout, /\n {2}chat\.reset +reset your chat\n/u);
    for (const result of [who, listed]) assert.ok(!`${result.stdout}${result.stderr}`.includes(TOKEN));
  });

  it('help <kind> names what a read takes; an unknown kind has no read', async () => {
    const result = await me(['help', 'play.games']);
    assert.equal(result.code, 0);
    assert.equal(result.stdout, 'mc me play.games  your games\n  --limit <integer>  at most (≥ 1, ≤ 50, default 10)\n');
    assertLine(await me(['help', 'play.nothing']), 'no read named play.nothing — mc me list');
    assert.match((await me(['help', 'logs'])).stdout, /--since <time>/u);
  });

  it('logs sends the window as the query and prints one line per log line', async () => {
    const result = await me(['logs', '--since', '2026-12-05T00:00:00Z', '--needle', 'boom', '--limit', '3'], {
      answer: () => Response.json({
        ok: true,
        kind: 'logs',
        data: {
          from: '2026-12-05T00:00:00.000Z',
          to: '2026-12-05T01:00:00.000Z',
          lines: [{ at: '2026-12-05T00:10:00.000Z', side: 'edge', level: 'error', message: 'boom', traceId: null }],
        },
      }),
    });
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.requests[0].path, '/api/me/diagnostics/logs');
    assert.deepEqual(result.requests[0].query, { since: '2026-12-05T00:00:00Z', needle: 'boom', limit: '3' });
    assert.equal(result.stdout, '1 line from 2026-12-05T00:00:00.000Z to 2026-12-05T01:00:00.000Z\n2026-12-05T00:10:00.000Z edge error boom\n');
  });

  it('debug on, off and status switch and read the account\'s own capture', async () => {
    const on = await me(['debug', 'on', '--ttl', '7200'], {
      answer: () => Response.json({ ok: true, debug: { enabled: true, expiresAt: '2026-12-06T10:00:00.000Z', ttlSeconds: 7200 } }),
    });
    assert.equal(on.code, 0);
    assert.deepEqual([on.requests[0].method, on.requests[0].path, on.requests[0].body], ['PUT', '/api/me/debug', { enabled: true, ttl: 7200 }]);
    assert.equal(on.stdout, 'debug capture is on for your account until 2026-12-06T10:00:00.000Z\n');

    const off = await me(['debug', 'off'], { answer: () => Response.json({ ok: true, debug: { enabled: false, expiresAt: null } }) });
    assert.deepEqual([off.requests[0].method, off.requests[0].body], ['PUT', { enabled: false }]);
    assert.equal(off.stdout, 'debug capture is off for your account\n');

    const status = await me(['debug', 'status', '--json'], { answer: () => Response.json({ ok: true, debug: { enabled: false, expiresAt: null } }) });
    assert.equal(status.requests[0].method, 'GET');
    assert.equal(status.requests[0].body, null);
    assert.deepEqual(JSON.parse(status.stdout), { ok: true, debug: { enabled: false, expiresAt: null } });
  });

  it('an action is a dry run by default: its plan and counts, then the dry-run line, exit 0', async () => {
    const result = await me(['act', 'chat.reset', '--thread', 't1'], {
      answer: () => Response.json({ ok: true, kind: 'chat.reset', dryRun: true, plan: ['delete thread t1'], counts: { threads: 1 } }),
    });
    assert.equal(result.code, 0);
    assert.deepEqual([result.requests[0].method, result.requests[0].path, result.requests[0].body],
      ['POST', '/api/me/diagnostics/actions/chat.reset', { thread: 't1' }]);
    assert.equal(result.stdout, 'plan:\n  - delete thread t1\ncounts:\n  threads: 1\n');
    assert.equal(result.stderr, 'mc: chat.reset was a dry run, nothing changed — mc me act chat.reset --apply --reason "<why>"\n');
  });

  it('an apply waits 120 seconds for its answer, a dry run 20', async (t) => {
    const timeout = mock.method(AbortSignal, 'timeout');
    t.after(() => timeout.mock.restore());
    const answer = () => Response.json({ ok: true, dryRun: false, result: {}, counts: {} });
    await me(['act', 'chat.reset'], { answer });
    await me(['act', 'chat.reset', '--apply', '--reason', 'why'], { answer });
    assert.deepEqual(timeout.mock.calls.map((call) => call.arguments[0]), [20_000, 120_000]);
  });

  it('--apply --reason sends both and prints what was done', async () => {
    const result = await me(['act', 'chat.reset', '--thread', 't1', '--apply', '--reason', 'stuck thread', '--json'], {
      answer: () => Response.json({ ok: true, kind: 'chat.reset', dryRun: false, result: { deleted: 1 }, counts: { threads: 1 } }),
    });
    assert.equal(result.code, 0);
    assert.deepEqual(result.requests[0].body, { thread: 't1', apply: true, reason: 'stuck thread' });
    assert.equal(JSON.parse(result.stdout).dryRun, false);
    assert.equal(result.stderr, '');
  });
});

describe('mc me: signing in and out', () => {
  function production({ probe = 401, status = 'authorized' } = {}) {
    return ({ path }) => {
      switch (path) {
        case '/api/me/diagnostics': return Response.json({ ok: false, error: 'diagnostics_token_required' }, { status: probe });
        case '/api/auth/device/init': return Response.json({
          user_code: 'KQ7M-3RTX', device_code: 'secret-device-code',
          verification_url: 'https://meetmemoro.app/auth/device', expires_in: 600, interval: 5,
        });
        case '/api/auth/device/poll': return Response.json({ status, token: TOKEN, token_prefix: 'mem_diag…' });
        default: return new Response(null, { status: 500 });
      }
    };
  }

  it('login asks for the diagnostics client and stores only its token', async () => {
    const result = await me(['login'], { answer: production(), token: null });
    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual(result.requests.map(({ url, method, headers }) => [url, method, headers.get('Authorization')]), [
      [`${PROD}/api/me/diagnostics`, 'GET', null],
      [`${PROD}/api/auth/device/init`, 'POST', null],
      [`${PROD}/api/auth/device/poll`, 'POST', null],
    ]);
    assert.equal(result.requests[1].body.client, 'diagnostics');
    assert.deepEqual(result.stored, { MEMORO_DIAGNOSTICS_TOKEN: TOKEN });
    assert.equal(result.stdout, 'mc: your diagnostics token is stored — mc me whoami\n');
    assert.ok(!result.stderr.includes(TOKEN));
  });

  it('login against a production without the door stores nothing', async () => {
    const result = await me(['login'], { answer: production({ probe: 404 }), token: null });
    assertLine(result, 'production does not have diagnostics yet — mc me again after the next deploy');
    assert.equal(result.requests.length, 1);
    assert.deepEqual(result.stored, {});
  });

  it('a denied sign-in stores nothing', async () => {
    const result = await me(['login'], { answer: production({ status: 'denied' }), token: null });
    assert.equal(result.code, 1);
    assert.ok(result.stderr.endsWith('mc: the sign-in was denied — nothing was stored\n'));
    assert.deepEqual(result.stored, {});
  });

  it('logout forgets the token here and sends nothing', async () => {
    const result = await me(['logout']);
    assert.equal(result.code, 0);
    assert.deepEqual(result.deleted, ['MEMORO_DIAGNOSTICS_TOKEN']);
    assert.deepEqual(result.requests, []);
  });
});

describe('mc me: usage and printing', () => {
  it('usage is the shared help', () => {
    assert.equal(usage(), commandUsage('me'));
    assert.ok(usage().startsWith('usage — mc me'));
  });

  it('readable prints nested JSON as indented lines', () => {
    assert.deepEqual(readable({ a: 1, b: { c: 'x' }, d: [], e: [1, { f: true }] }), ['a: 1', 'b:', '  c: x', 'd: (none)', 'e:', '  - 1', '  - f: true']);
  });
});
