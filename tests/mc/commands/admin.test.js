import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { run } from '../../../src/mc/commands/admin.js';

function fixture(responses, env = {}) {
  const calls = [];
  let out = '', err = '', lookups = 0;
  const deps = {
    env, cwd: '/tmp', isTTY: false,
    stdout: { write: v => { out += v; } }, stderr: { write: v => { err += v; } },
    getSecret: async () => { lookups++; return 'mem_fixture'; },
    readKeysDotenv: () => ({ values: { ADMIN_TOTALS_KEY: 'f'.repeat(64) } }),
    fetch: async (url, init) => {
      calls.push({ url, init, body: init.body ? JSON.parse(init.body) : null });
      const [status, payload] = responses.shift();
      return Response.json(payload, { status });
    },
  };
  return { run: args => run(args, deps), calls, output: () => ({ out, err, lookups }) };
}
const account = 'usr_customer001';
const approval = '0e126ecd-0921-484a-92e9-5ffd2f284f61';

test('the client refuses an unattended session, and a request that names no account, before credential access', async () => {
  const h = fixture([], { MC_HEADLESS: '1' });
  assert.equal(await h.run(['login', '--code', '123456']), 2);
  assert.equal(h.output().lookups, 0);
  assert.equal(h.calls.length, 0);
  const c = fixture([]);
  for (const args of [['--code', '123456'], ['--case', '0'], ['--case', 'usr_customer001'], ['--account', account, '--code', '123456']]) {
    assert.equal(await c.run(['user', ...args]), 2, args.join(' '));
  }
  assert.equal(c.output().lookups, 0);
});

test('keys lists the last recorded use with the closed-check exception, never in an unattended session', async () => {
  const unattended = fixture([], { MC_HEADLESS: '1' });
  assert.equal(await unattended.run(['keys']), 2);
  assert.equal(unattended.output().lookups, 0);
  const h = fixture([[200, { ok: true, keys: [
    { name: 'totals', status: 'active', lastUsedAt: '2026-12-28T00:00:00.000Z' },
    { name: 'suggestions', status: 'stopped', lastUsedAt: null },
    { name: 'tests', status: 'not configured', lastUsedAt: null },
  ], totalsLastUseExcludesClosedChecks: true }]]);
  assert.equal(await h.run(['keys']), 0);
  assert.deepEqual(h.calls.map(x => [x.url, x.body]), [['https://meetmemoro.app/api/admin/operator/keys', {}]]);
  assert.match(h.output().out, /totals   active   last recorded use: 2026-12-28T00:00:00.000Z \(excludes checks while the app is closed\)/);
  assert.match(h.output().out, /suggestions   stopped   last recorded use: none/);
  assert.match(h.output().out, /tests   not configured/);
});

test('key replacement sends only the hash and prints a separate code-approved preview and receipt', async () => {
  const unattended = fixture([], { MC_HEADLESS: '1' });
  assert.equal(await unattended.run(['keys', 'replace', 'totals', '--reason', 'Compromised']), 2);
  assert.equal(unattended.output().lookups, 0);
  const replacementHash = createHash('sha256').update('f'.repeat(64)).digest('hex');
  const h = fixture([
    [200, { ok: true, outcome: 'not done', name: 'totals', action: 'replace', replacementHash, approval, expiresAt: '2026-12-27T20:24:00Z' }],
    [200, { ok: true, outcome: 'done', name: 'totals', action: 'replace', approval }],
  ]);
  assert.equal(await h.run(['keys', 'replace', 'totals', '--reason', 'Compromised']), 0);
  assert.deepEqual(h.calls[0].body, { name: 'totals', action: 'replace', reason: 'Compromised', replacementHash });
  assert.match(h.output().out, new RegExp('New key SHA-256: ' + replacementHash));
  assert.match(h.output().out, /Nothing changed on the server.*mc admin approve/);
  assert.equal(await h.run(['approve', approval, '--code', '771520']), 0);
  assert.match(h.output().out, /Done. totals key replaced/);
  assert.doesNotMatch(h.output().out + h.output().err, /f{64}|771520|replacementHash/);
});

test('user, preview and replay use fixed routes; print no code, address or credential', async () => {
  const h = fixture([
    [200, { ok: true, account, status: 'active', created: '2026-10-02T00:00:00Z', lastActive: '2026-12-22T00:00:00Z', credits: 412, monthlyPurchase: 2000, deposits: [{ date: '2026-12-02T00:00:00Z', kind: 'purchase', amount: 2000 }], items: { done: 1204, waiting: 3, failed: 1 } }],
    [200, { ok: true, outcome: 'not done', account, before: 412, after: 912, approval, expiresAt: '2026-12-27T20:24:00Z', openUntil: '2026-12-27T20:24:00Z' }],
    [200, { ok: true, outcome: 'done', account, credits: 912, approval }],
    [200, { ok: true, outcome: 'done', account, credits: 912, approval }],
  ]);
  assert.equal(await h.run(['user', '--account', account, '--reason', 'case 214', '--code', '193047']), 0);
  assert.equal(await h.run(['credits', 'deposit', '--account', account, '500']), 0);
  assert.equal(await h.run(['approve', approval, '--code', '771520']), 0);
  assert.equal(await h.run(['approve', approval]), 0);
  assert.deepEqual(h.calls.map(x => [x.url, x.body]), [
    ['https://meetmemoro.app/api/admin/operator/user', { account, reason: 'case 214', code: '193047' }],
    ['https://meetmemoro.app/api/admin/operator/deposit', { account, amount: 500 }],
    ['https://meetmemoro.app/api/admin/operator/approve', { approval, code: '771520' }],
    ['https://meetmemoro.app/api/admin/operator/approve', { approval }],
  ]);
  assert.ok(h.calls.every(x => x.init.redirect === 'error'));
  const { out } = h.output();
  assert.match(out, /credits 412 → 912/);
  assert.match(out, /created 2026-10-02   last active 2026-12-22/);
  assert.match(out, /buys 2,000 a month/);
  assert.match(out, /2026-12-02 \+2,000 purchase/);
  assert.match(out, /1,204 done   3 waiting   1 failed/);
  assert.match(out, /Nothing changed. To do it/);
  assert.match(out, /Done. usr_customer001 has 912 credits/);
  assert.doesNotMatch(out, /193047|771520|mem_fixture/);
});

test('an uncertain result never says nothing changed; a definite refusal does', async () => {
  const h = fixture([
    [503, { ok: false, outcome: 'not known', check: 'Read this approval again' }],
    [403, { ok: false, outcome: 'not done', error: 'wrong_or_used_code' }],
  ]);
  assert.equal(await h.run(['approve', approval]), 1);
  assert.match(h.output().err, /not known — read the same approval with mc admin approve/);
  assert.doesNotMatch(h.output().err, /nothing changed/);
  assert.equal(await h.run(['approve', approval, '--code', '771520']), 2);
  assert.match(h.output().err, /wrong or used code, nothing changed/);
});

test('a case names the account, says it is no proof of who wrote, and beside an account number is the reason', async () => {
  const items = { done: 1, waiting: 0, failed: 0 };
  const h = fixture([
    [200, { ok: true, account, status: 'active', credits: 412, monthlyPurchase: 0, deposits: [], items, chosenByCase: 214 }],
    [200, { ok: true, account, before: 412, after: 912, approval, chosenByCase: 214 }],
    [200, { ok: true, account, status: 'active', credits: 412, monthlyPurchase: 0, deposits: [], items }],
    [404, { ok: false, outcome: 'not done', error: 'case_has_several_senders' }],
  ]);
  assert.equal(await h.run(['user', '--case', '214', '--code', '193047']), 0);
  assert.equal(await h.run(['credits', 'deposit', '--case', '214', '500']), 0);
  assert.equal(h.output().out.match(/Chosen by case 214\. The sender's address is not proof of who wrote\./g).length, 2);
  assert.equal(await h.run(['user', '--account', account, '--case', '214', '--code', '193047']), 0);
  assert.equal(h.output().out.match(/Chosen by case/g).length, 2);
  assert.equal(await h.run(['user', '--case', '215', '--code', '193047']), 2);
  assert.match(h.output().err, /more than one address has written in the case .*nothing changed/);
  assert.deepEqual(h.calls.map(x => x.body), [
    { case: 214, code: '193047' }, { case: 214, amount: 500 },
    { account, case: 214, code: '193047' }, { case: 215, code: '193047' },
  ]);
});

test('the first admin login exchanges a pasted browser code for its own stored token, then asks for the authenticator', async () => {
  let stored = null, out = '', err = '';
  const calls = [];
  const deps = {
    env: {}, isTTY: true,
    stdout: { write: v => { out += v; } }, stderr: { write: v => { err += v; } },
    getSecret: async key => { assert.equal(key, 'MEMORO_ADMIN_DEVICE_TOKEN'); return stored; },
    setSecret: async (key, value) => { assert.equal(key, 'MEMORO_ADMIN_DEVICE_TOKEN'); stored = value; },
    promptSecret: async question => {
      if (question === 'Your code: ') return '2345-6789-BCDF';
      assert.equal(question, 'Code from your authenticator app: ');
      assert.equal(stored, 'mem_fixture');
      return '123456';
    },
    fetch: async (url, init) => {
      calls.push({ url, init, body: init.body ? JSON.parse(init.body) : null });
      if (url.endsWith('/api/auth/tool-code')) return Response.json({ token: 'mem_fixture' }, { status: 201 });
      return Response.json({ ok: true, expiresAt: '2026-12-27T23:10:00Z' });
    },
  };
  assert.equal(await run(['login'], deps), 0);
  assert.equal(err, '');
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, 'https://meetmemoro.app/api/auth/tool-code');
  const { verifier, tool, code } = calls[0].body;
  assert.equal(tool, 'mc-admin');
  assert.equal(code, '23456789BCDF');
  assert.match(out, new RegExp('https://meetmemoro.app/auth/code\\?tool=mc-admin&challenge=' + createHash('sha256').update(verifier).digest('hex')));
  assert.equal(calls[1].url, 'https://meetmemoro.app/api/admin/operator/login');
  assert.deepEqual(calls[1].body, { code: '123456' });
  assert.equal(calls[1].init.headers.Authorization, 'Bearer mem_fixture');
  assert.ok(calls.every(call => call.init.redirect === 'error'));
  assert.match(out, /Signed in until 23:10 UTC/);
  assert.ok(!out.includes(verifier) && !out.includes('mem_fixture') && !out.includes('123456') && !out.includes('23456789BCDF'));
});

const source = (title, data, status = 'available') => ({ title, status, data });
const report = (area, sources, attention = []) => ({ ok: true, area, asOf: '2026-12-23T20:10:00Z', sources, attention, partial: Object.values(sources).some(s => !['available', 'quiet'].includes(s.status)) });

test('overview reads the fixed GET and prints attention before the actual UTC session window and recorded income', async () => {
  const h = fixture([[200, report('overview', {
    users: source('Accounts', { currentTotal: 214, activeYesterday: 31, activeLastSevenDays: 96 }),
    income: source('Revenue', { summary: { windows: { yesterday: { gross: [{ minor: 124000, currency: 'SEK' }], transactions: 1, unknown: 0 }, last7d: { gross: [{ minor: 1840000, currency: 'SEK' }], transactions: 8, unknown: 0 } } } }),
    security: source('Security', { scannerProbes: { total: 0 } }),
    ...Object.fromEntries(['operations', 'infrastructure', 'processing', 'emailActions', 'costSummary', 'reconciliation', 'estimateQuality'].map(name => [name, source(name, {})])),
    ...Object.fromEntries(['claims', 'identity', 'improve'].map(name => [name, source(name, null, 'quiet')])),
  }, [{ level: 'action', title: 'Nightly task costs failed', area: 'operations', task: 'costs', evidence: [] }, { level: 'action', title: 'Cost source quality needs review', area: 'finance', evidence: [] }])]]);
  assert.equal(await h.run([]), 0);
  const { out } = h.output();
  assert.match(out, /MEMORO ADMIN.*20:10 UTC\n\nNEEDS YOU/);
  assert.ok(out.indexOf('Nightly task costs failed') < out.indexOf('Users'));
  assert.match(out, /mc admin nightly rerun costs/);
  assert.match(out, /214 \(31 active yesterday, UTC; 96 in trailing 7 days\)/);
  assert.match(out, /SEK\s+1,240\.00/);
  assert.doesNotMatch(out, /active today|mem_fixture/);
  assert.deepEqual(h.calls.map(c => [c.url, c.init.method, c.body]), [['https://meetmemoro.app/api/admin/operator/overview', 'GET', null]]);
});

test('each area keeps measured zero distinct from a missing result and returns a partial exit, in text or JSON', async () => {
  for (const [area, name] of [['users', 'users'], ['finance', 'income'], ['operations', 'operations'], ['security', 'security']]) {
    const values = { [name]: source('Measured', { total: 0, amount: 17, missing: null }, 'partial') };
    const body = report(area, values);
    const h = fixture([[200, body], [200, body]]);
    assert.equal(await h.run([area]), 1);
    assert.match(h.output().out, /total: 0/);
    assert.match(h.output().out, /amount: 17/);
    assert.match(h.output().out, /Measured: partial answer, not known/);
    assert.match(h.output().out, /missing: not known/);
    if (area !== 'security') assert.match(h.output().out, /no answer, not known/);
    assert.equal(await h.run([area, '--json']), 1);
    assert.match(h.output().out, /"missing": null/);
    assert.ok(h.calls.every(c => c.url.endsWith('/' + area) && c.init.method === 'GET'));
  }
  const failure = fixture([[503, { error: 'PRIVATE_RESPONSE' }], [401, { error: 'sign_in_expired' }], [403, { error: 'phone_not_set_up' }], [503, { error: 'audit_record_required' }]]);
  assert.equal(await failure.run(['operations']), 1);
  assert.equal(await failure.run(['users']), 2);
  assert.match(failure.output().err, /operations unavailable/);
  assert.match(failure.output().err, /mc admin login/);
  assert.equal(await failure.run(['users']), 2);
  assert.equal(await failure.run(['security']), 1);
  assert.match(failure.output().err, /mc admin setup-value/);
  assert.match(failure.output().err, /audit could not be written/);
  assert.doesNotMatch(failure.output().err, /PRIVATE_RESPONSE/);
});

test('figures that were never recorded are named in the overview, which then does not call the rest quiet', async () => {
  const names = ['users', 'income', 'operations', 'security', 'infrastructure', 'processing', 'emailActions', 'reconciliation', 'estimateQuality'];
  const costs = { ...source('Cost at a glance', { cards: { yesterday: { usd: null } } }, 'partial'), missing: ['AI cost this month', 'AI cost yesterday'] };
  const h = fixture([[200, report('overview', { ...Object.fromEntries(names.map(name => [name, source(name, {})])), costSummary: costs,
    ...Object.fromEntries(['claims', 'identity', 'improve'].map(name => [name, source(name, null, 'quiet')])) })]]);
  assert.equal(await h.run([]), 1);
  assert.match(h.output().out, /NEEDS YOU\n  Cost at a glance: not known: AI cost this month, AI cost yesterday\n/);
  assert.doesNotMatch(h.output().out, /OTHERWISE QUIET|Nothing needs attention/);
});

test('an unattended totals read delegates only the validated area to the fixed trusted keys child', async () => {
  const calls = [];
  const deps = { env: { MC_HEADLESS: '1' }, stdout: { write() {} }, stderr: { write() {} },
    getSecret: async () => assert.fail('must not read the personal token'), fetch: async () => assert.fail('must not fetch here'),
    runScriptWithKeys: async (script, args) => { calls.push([script.split('/').at(-1), args]); return 0; } };
  assert.equal(await run(['finance', '--totals-key', '--json'], deps), 0);
  assert.equal(await run(['--totals-key'], deps), 0);
  assert.equal(await run(['finance'], deps), 2);
  assert.equal(await run(['finance', '--totals-key', '--account', account], deps), 2);
  assert.equal(await run(['user', '--totals-key', '--account', account], deps), 2);
  assert.deepEqual(calls, [['admin-totals.js', ['finance', '--json']], ['admin-totals.js', ['overview']]]);
});

test('deletion preview requires attestation and prints count-only data and actual workflow outcome', async () => {
  const absent = fixture([]);
  assert.equal(await absent.run(['account', 'delete', '--account', account, '--reason', 'case 214']), 2);
  assert.equal(absent.output().lookups, 0);
  const h = fixture([
    [200, { ok: true, operation: 'account.delete', account, items: 1208, activePurchase: false, approval, expiresAt: '2026-12-27T20:24:00Z' }],
    [202, { ok: false, outcome: 'partly done', operation: 'account.delete', account, approval, deletionStatus: 'running' }],
    [200, { ok: true, outcome: 'done', operation: 'account.delete', account, approval, deletionStatus: 'completed' }],
  ]);
  assert.equal(await h.run(['account', 'delete', '--account', account, '--reason', 'case 214', '--owner-request-verified']), 0);
  assert.deepEqual(h.calls[0].body, { account, reason: 'case 214', ownerRequestVerified: true });
  assert.match(h.output().out, /1,208 items   no active purchase/);
  assert.match(h.output().out, /cannot be brought back/);
  assert.equal(await h.run(['approve', approval, '--code', '771520']), 1);
  assert.match(h.output().out, /deletion: running/);
  assert.equal(await h.run(['approve', approval]), 0);
  assert.match(h.output().out, /Done. The account deletion completed/);
  assert.doesNotMatch(h.output().out + h.output().err, /771520|has unknown credits/);
});

test('breach preview uses account numbers and the existing notice fields; the result names failed and unknown recipients', async () => {
  const failed = 'usr_customer002', unknown = 'usr_customer003';
  const notice = { description: 'Incident details', dataInvolved: 'Account metadata', actionsTaken: 'Access removed' };
  const responses = [
    [200, { ok: true, operation: 'breach.notice', recipients: 3, subject: 'Notice', text: 'Incident details', approval, expiresAt: '2026-12-27T20:24:00Z' }],
    [202, { ok: false, operation: 'breach.notice', outcome: 'partly done', approval, sent: 1, failed: [failed], unknown: [unknown], pending: 0, unavailable: 0 }],
  ];
  let output = '';
  const calls = [];
  const deps = {
    env: {}, isTTY: false, getSecret: async () => 'mem_fixture',
    stdout: { write: v => { output += v; } }, stderr: { write: v => { output += v; } },
    readFile: async path => path === 'recipients.txt' ? [account, failed, unknown].join('\n') : JSON.stringify(notice),
    fetch: async (_url, init) => { calls.push(JSON.parse(init.body)); const [status, payload] = responses.shift(); return Response.json(payload, { status }); },
  };
  assert.equal(await run(['breach-notice', '--to', 'recipients.txt', '--text', 'notice.json', '--reason', 'Incident 4'], deps), 0);
  assert.deepEqual(calls[0], { accounts: [account, failed, unknown], notice, reason: 'Incident 4' });
  assert.match(output, /3 recipients.*This is the mail/);
  assert.match(output, /Incident details/);
  assert.equal(await run(['approve', approval, '--code', '771520'], deps), 1);
  assert.match(output, /1 sent, 1 failed, 1 not known/);
  assert.match(output, /Failed: usr_customer002/);
  assert.match(output, /Not known \(not resent\): usr_customer003/);
  assert.doesNotMatch(output, /771520|nothing changed, nothing changed/);
});

test('ordinary actions preview before apply and registered jobs require an approval', async () => {
  const h = fixture([
    [200, { ok: true, operation: 'ordinary.act', action: 'nightly.rerun', outcome: 'not done', preview: { task: 'costs' } }],
    [200, { ok: true, operation: 'ordinary.act', action: 'nightly.rerun', outcome: 'done', result: { task: 'costs' } }],
    [200, { ok: true, operation: 'maintenance.job', name: 'debug-captures', preview: { keys: 4 }, approval, expiresAt: '2026-12-27T20:24:00Z' }],
    [200, { ok: true, operation: 'maintenance.job', name: 'debug-captures', outcome: 'done', approval, deleted: 4 }],
  ]);
  assert.equal(await h.run(['nightly', 'rerun', 'costs', '--apply']), 2);
  assert.equal(await h.run(['nightly', 'rerun', 'costs']), 0);
  assert.deepEqual(h.calls[0].body, { action: 'nightly.rerun', parameters: { task: 'costs' }, apply: false });
  assert.match(h.output().out, /Nothing was run/);
  assert.equal(await h.run(['nightly', 'rerun', 'costs', '--apply', '--reason', 'failed last night']), 0);
  assert.equal(h.calls[1].body.apply, true);
  assert.equal(await h.run(['jobs', 'run', 'debug-captures', '--parameters', '{"limit":4}', '--reason', 'remove old flags']), 0);
  assert.deepEqual(h.calls[2].body, { name: 'debug-captures', parameters: { limit: 4 }, reason: 'remove old flags' });
  assert.match(h.output().out, /Nothing changed.*mc admin approve/);
  assert.equal(await h.run(['approve', approval, '--code', '771520']), 0);
  assert.match(h.output().out, /"deleted": 4/);
});

test('sensitive account actions show the scope without applying and a separate approval is sent', async () => {
  const h = fixture([
    [200, { ok: true, operation: 'sensitive.act', action: 'surface.flag', account, preview: { before: null, after: 'on' }, approval, expiresAt: '2026-12-27T20:24:00Z' }],
    [200, { ok: true, operation: 'sensitive.act', action: 'surface.flag', account, approval, outcome: 'done', result: { value: 'on' } }],
  ]);
  assert.equal(await h.run(['sensitive', 'surface.flag', '--account', account, '--parameters', '{"surfaceKey":"fixture","value":"on"}', '--reason', 'support']), 0);
  assert.deepEqual(h.calls[0].body, { action: 'surface.flag', account, parameters: { surfaceKey: 'fixture', value: 'on' }, reason: 'support' });
  assert.match(h.output().out, /Nothing changed.*mc admin approve/);
  assert.equal(await h.run(['approve', approval, '--code', '771520']), 0);
  assert.match(h.output().out, /surface.flag: done/);
});

test('the workbench fetch is a fixed personal read; no local or totals key is sent to production', async () => {
  const unattended = fixture([], { MC_HEADLESS: '1' });
  assert.equal(await unattended.run(['workbench', '--reason', 'QA']), 2);
  assert.equal(unattended.output().lookups, 0);
  const snapshot = { version: 1, reviews: { scene: { signature: 'v1-abcdef' } } };
  const h = fixture([[200, { ok: true, snapshot }]]);
  assert.equal(await h.run(['workbench', '--reason', 'QA']), 0);
  assert.deepEqual(h.calls.map(x => [x.url, x.body]), [['https://meetmemoro.app/api/admin/operator/workbench', { reason: 'QA' }]]);
  assert.equal(h.calls[0].init.headers.Authorization, 'Bearer mem_fixture');
  assert.equal(h.calls[0].init.redirect, 'error');
  assert.deepEqual(JSON.parse(h.output().out), snapshot);
});
