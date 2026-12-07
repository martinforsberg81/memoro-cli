import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it } from 'node:test';
import { getAdapter } from '../../src/adapters/index.js';
import { runManagerTurn } from '../../src/mc/manager-turn.js';
import { applyObservation, normaliseCapacity, writeCapacity } from '../../src/mc/model-capacity.js';
import { changeProviderPriority } from '../../src/mc/model-config.js';
import { writeBillingApi } from '../../src/mc/billing.js';
import { runnerDir } from '../../src/mc/paths.js';

function fixture(t, tool = 'codex') {
  const root = mkdtempSync(join(tmpdir(), 'mc-manager-turn-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const calls = [];
  let released = 0;
  return {
    calls, released: () => released,
    options: {
      prompt: 'Resolve the blocked merge', tool,
      env: { ...process.env, MC_WORK_ROOT: root, MC_ROLE: 'build-session:goal', MC_GOAL: 'other/task', MC_PROGRAMME: 'other', MC_REPO: 'other', MC_MODEL: 'old-model', MC_TOOL: 'old-tool', OPENAI_API_KEY: 'secret', ANTHROPIC_API_KEY: 'secret' },
      deps: {
        launch: () => ({ ok: true, id: tool === 'codex' ? 'codex' : 'claude-code', shortName: tool, adapter: getAdapter(tool === 'codex' ? 'codex' : 'claude-code'), spec: { bin: '/fake/model' } }),
        billingRoute: () => ({ billing: 'plan' }),
        register: () => () => { released += 1; },
        session: async o => { calls.push(o); return { status: 0, stdout: tool === 'codex' ? '{"type":"thread.started","thread_id":"fresh"}\n{"type":"item.completed","item":{"type":"agent_message","text":"Done"}}\n{"type":"turn.completed","usage":{"input_tokens":10,"output_tokens":2}}\n' : '{"type":"result","subtype":"success","result":"Done","session_id":"fresh"}', stderr: '' }; },
      },
    },
  };
}

it('starts a new unattended session every time for either provider and isolates it from desk history', async t => {
  for (const tool of ['codex', 'claude']) {
    const f = fixture(t, tool);
    const first = await runManagerTurn(f.options);
    const second = await runManagerTurn(f.options);
    assert.equal(first.ok, true);
    assert.equal(first.answer, 'Done');
    assert.equal(second.ok, true);
    assert.notEqual(first.log, second.log);
    assert.equal(f.released(), 2);
    for (const call of f.calls) {
      assert.match(call.cwd, /\/runner\/manager\//u);
      assert.equal(call.timeoutMs, 30 * 60_000);
      assert.equal(call.env.MC_ROLE, 'manager');
      assert.equal(call.env.MC_HEADLESS, '1');
      assert.equal(call.env.MC_TOOL, tool);
      assert.equal(call.env.MC_MODEL, first.model);
      assert.equal(call.env.MC_SCRATCH, call.cwd);
      for (const key of ['MC_GOAL', 'MC_PROGRAMME', 'MC_REPO', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY']) assert.equal(call.env[key], undefined);
      assert.ok(!call.args.includes('resume') && !call.args.includes('--resume'));
      assert.ok(call.args.some(arg => arg.includes('Resolve the blocked merge')));
      assert.ok(call.args.some(arg => arg.includes('You are the headless manager for all mc programmes')));
      if (tool === 'codex') {
        assert.equal(call.args[0], 'exec');
        assert.ok(call.args.includes('--skip-git-repo-check'));
        assert.ok(call.args.includes('gpt-6.2-sol'));
      } else assert.ok(call.args.includes('-p'));
    }
    assert.equal(JSON.parse(readFileSync(first.log)).ok, true);
  }
});

it('unattended Manager honors saved Codex priority with a valid catalog model and effort', async t => {
  const f = fixture(t);
  let priority = 'codex';
  const now = new Date('2026-11-05T18:00:00Z');
  let seen;
  let capacity = applyObservation(normaliseCapacity(null), 'claude', {
    windows: { five_hour: { fraction_used: 0.9, resets_at: '2026-11-05T22:00:00Z' }, seven_day: { fraction_used: 0.9, resets_at: '2026-11-12T18:00:00Z' } },
  }, now);
  capacity = applyObservation(capacity, 'codex', {
    windows: { primary: { fraction_used: 0.1, resets_at: '2026-11-05T22:00:00Z' } },
    models: [{ id: 'gpt-6.2-sol', efforts: ['high'] }],
  }, now);
  const result = await runManagerTurn({
    ...f.options, now, tool: null, model: null,
    deps: { ...f.options.deps, catalog: () => ({ providerPriority: priority, manager: [{ tool: 'claude', model: 'opus', effort: 'medium' }, { tool: 'codex', model: 'gpt-6.2-sol', effort: 'high' }] }), capacity: () => capacity,
      launch: (tool) => ({ ok: true, id: tool === 'codex' ? 'codex' : 'claude-code', shortName: tool, adapter: getAdapter(tool === 'codex' ? 'codex' : 'claude-code'), spec: { bin: '/fake/model' } }),
      session: async (call) => { seen = call; return { status: 0, stdout: '{"type":"thread.started","thread_id":"fresh"}\n{"type":"item.completed","item":{"type":"agent_message","text":"Done"}}\n{"type":"turn.completed","usage":{}}\n', stderr: '' }; } },
  });
  assert.equal(result.tool, 'codex');
  assert.equal(result.model, 'gpt-6.2-sol');
  assert.ok(seen.args.includes('model_reasoning_effort=high'));
  assert.equal(result.providerPriority, 'codex');
  priority = 'claude';
  const fallback = await runManagerTurn({ ...f.options, now, tool: null, model: null, deps: { ...f.options.deps,
    catalog: () => ({ providerPriority: priority, manager: [{ tool: 'claude', model: 'opus', effort: 'medium' }, { tool: 'codex', model: 'gpt-6.2-sol', effort: 'high' }] }), capacity: () => capacity,
    launch: (tool) => ({ ok: true, id: tool === 'codex' ? 'codex' : 'claude-code', shortName: tool, adapter: getAdapter(tool === 'codex' ? 'codex' : 'claude-code'), spec: { bin: '/fake/model' } }),
  } });
  assert.deepEqual([fallback.tool, fallback.model, fallback.providerPriority], ['claude', 'opus', 'claude']);
});

it('unattended Manager runs on the catalog manager list, never on large; an explicit model still wins', async t => {
  const f = fixture(t);
  const now = new Date('2026-11-05T18:00:00Z');
  const capacity = applyObservation(normaliseCapacity(null), 'claude', {
    windows: { five_hour: { fraction_used: 0.2, resets_at: '2026-11-05T22:00:00Z' } },
  }, now);
  const seen = [];
  const deps = { ...f.options.deps, capacity: () => capacity,
    catalog: () => ({ providerPriority: 'claude', large: [{ tool: 'claude', model: 'haiku', effort: 'high' }], manager: [{ tool: 'claude', model: 'sonnet', effort: 'low' }] }),
    launch: (tool) => ({ ok: true, id: tool === 'codex' ? 'codex' : 'claude-code', shortName: tool, adapter: getAdapter(tool === 'codex' ? 'codex' : 'claude-code'), spec: { bin: '/fake/model' } }),
    session: async (call) => { seen.push(call); return { status: 0, stdout: '{"type":"result","subtype":"success","result":"Done","session_id":"fresh"}', stderr: '' }; } };
  const routed = await runManagerTurn({ ...f.options, now, tool: null, model: null, deps });
  assert.deepEqual([routed.tool, routed.model], ['claude', 'sonnet']);
  assert.ok(seen[0].args.includes('low'), 'the manager candidate\'s effort is passed');
  const explicit = await runManagerTurn({ ...f.options, now, tool: 'claude', model: 'opus', deps });
  assert.equal(explicit.model, 'opus');
  const noCodex = await runManagerTurn({ ...f.options, now, tool: 'codex', model: null, deps });
  assert.equal(noCodex.ok, false);
  assert.match(noCodex.reason, /manager list/u);
});

it('records failures and timeouts and releases the running-session record', async t => {
  for (const result of [{ status: 7, stdout: '', stderr: 'tool failed' }, { status: 142, timedOut: true, stdout: '', stderr: '' }]) {
    const f = fixture(t);
    f.options.deps.session = async () => result;
    const actual = await runManagerTurn({ ...f.options, minutes: 2 });
    assert.equal(actual.ok, false);
    assert.equal(actual.status, result.status);
    assert.equal(JSON.parse(readFileSync(actual.log)).status, result.status);
    assert.equal(f.released(), 1);
  }
  const f = fixture(t, 'claude');
  f.options.deps.session = async () => ({ status: 0, stdout: '{"type":"result","is_error":true,"result":"failed"}', stderr: '' });
  assert.equal((await runManagerTurn(f.options)).ok, false);
});

it('preserves the API reserve decision for an unusable subscription and refuses API off', async t => {
  const now = new Date('2026-11-05T18:00:00Z');
  const f = fixture(t);
  const e = f.options.env;
  changeProviderPriority(e, 'codex');
  const root = runnerDir(e);
  const fullClaude = applyObservation(normaliseCapacity(null), 'claude', {
    windows: { five_hour: { fraction_used: 1, resets_at: '2026-11-05T22:00:00Z' } },
  }, now);
  for (const observation of [
    { models: [] },
    { models: [{ id: 'gpt-6.2-sol', efforts: ['low'] }] },
    { models: [{ id: 'gpt-6.2-sol', efforts: ['high'] }], observed_at: '2026-11-01T18:00:00Z' },
  ]) {
    const capacity = applyObservation(fullClaude, 'codex', {
      windows: { primary: { fraction_used: 0.1, resets_at: '2026-11-05T22:00:00Z' } },
      models: observation.models,
    }, new Date(observation.observed_at || now));
    writeCapacity(capacity, { root });
    const calls = [];
    const options = {
      ...f.options, prompt: 'Check routing',
      env: e, now, tool: null,
      deps: {
        register: () => () => {},
        launch: tool => ({ ok: true, id: tool === 'codex' ? 'codex' : 'claude-code', shortName: tool,
          adapter: getAdapter(tool === 'codex' ? 'codex' : 'claude-code'), spec: { bin: '/fake/provider' } }),
        session: async call => { calls.push(call); return { status: 0, stdout: '{"type":"turn.completed","usage":{}}', stderr: '' }; },
      },
    };
    writeBillingApi('codex', true, { root });
    const result = await runManagerTurn(options);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].bin, process.execPath, 'API reserve must not launch the unusable subscription directly');
    assert.match(calls[0].args[0], /billing-gateway-session\.js$/u);
    assert.deepEqual(calls[0].args.slice(1, 4), ['codex', 'gpt-6.2-sol', '/fake/provider']);
    assert.equal(result.billing, 'credits');
    assert.match(result.routeWhy, /API reserve/u);
    writeBillingApi('codex', false, { root });
    writeBillingApi('claude', true, { root });
    const fallback = await runManagerTurn(options);
    assert.equal(fallback.ok, true, 'with codex API off and claude API on, falls through to claude API');
    assert.equal(fallback.billing, 'credits');
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[1].args.slice(1, 3), ['claude', 'opus']);
    writeBillingApi('claude', false, { root });
    const off = await runManagerTurn(options);
    assert.equal(off.ok, false);
    assert.match(off.reason, /codex API off/u);
    assert.match(off.reason, /claude API off/u);
    assert.equal(calls.length, 2, 'with every API off, launches neither API nor an unusable subscription');
  }
});

it('on agy a manager turn is finished by a SUCCESS result alone and its json output is priced for the model launched', async t => {
  const f = fixture(t, 'agy');
  const agy = () => ({ ok: true, id: 'antigravity-cli', shortName: 'agy', adapter: getAdapter('antigravity-cli'), spec: { bin: '/fake/agy' } });
  const result = (status, extra = {}) => JSON.stringify({ conversation_id: 'c1', status, response: 'Done', num_turns: 2, usage: { input_tokens: 10415, output_tokens: 657, cache_read_tokens: 8113 }, ...extra });
  const run = async stdout => runManagerTurn({ ...f.options, model: 'gemini-4-argon-high', deps: { ...f.options.deps, launch: agy, session: async () => ({ status: 0, stdout, stderr: '' }) } });
  const good = await run(result('SUCCESS'));
  assert.deepEqual([good.ok, good.note, good.answer, good.model], [true, 'success', 'Done', 'gemini-4-argon-high']);
  assert.ok(Math.abs(good.cost - 0.0282113) < 1e-9, 'priced as the model launched: 10415 uncached input, 657 output, 8113 cached' + ` (got ${good.cost})`);
  assert.equal((await run(result('ERROR', { error: 'the model stopped' }))).ok, false);
  assert.equal((await run('')).ok, false);
});
