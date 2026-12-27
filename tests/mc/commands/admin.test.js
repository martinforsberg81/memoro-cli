import assert from 'node:assert/strict';
import test from 'node:test';
import { run } from '../../../src/mc/commands/admin.js';

function fixture(responses, env = {}) {
  const calls = [];
  let out = '', err = '', lookups = 0;
  const deps = {
    env, cwd: '/tmp', isTTY: false,
    stdout: { write: v => { out += v; } }, stderr: { write: v => { err += v; } },
    getSecret: async () => { lookups++; return 'mem_fixture'; },
    fetch: async (url, init) => {
      calls.push({ url, init, body: JSON.parse(init.body) });
      const [status, payload] = responses.shift();
      return Response.json(payload, { status });
    },
  };
  return { run: args => run(args, deps), calls, output: () => ({ out, err, lookups }) };
}
const account = 'usr_customer001';
const approval = '0e126ecd-0921-484a-92e9-5ffd2f284f61';

test('the client refuses an unattended session and a case-only selector before credential access', async () => {
  const h = fixture([], { MC_HEADLESS: '1' });
  assert.equal(await h.run(['login', '--code', '123456']), 2);
  assert.equal(h.output().lookups, 0);
  assert.equal(h.calls.length, 0);
  const c = fixture([]);
  assert.equal(await c.run(['user', '--case', '214', '--code', '123456']), 2);
  assert.equal(c.output().lookups, 0);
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
