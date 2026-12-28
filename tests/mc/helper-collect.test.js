import { readAdminAccessKey } from '../../src/mc/admin-token.js';
/**
 * `mc helper --collect` — the digest on stubbed script output and stubbed
 * routes, the delta against a previous digest, and the failure domains that
 * must stay separate: a failed AI count request costs the AI-provider
 * section and nothing else.
 *
 * The surface these fixtures imitate was measured against production on
 * 2026-08-29: `/admin/analysis` answers a bearer token, `/ping-d1` and
 * `/api/version` answer anyone, and `/api/admin/*` answers 401 to everything
 * but a browser session. `/admin/health` and `/admin/operations/status`
 * joined the token surface with memoro #12461 and were measured answering it
 * on 2026-10-03; the two fixtures below are cut down from those answers.
 * `/admin/deploy/logs` was read here too until memoro removed it with the
 * GitHub deploy webhook behind it (2026-10-03).
 *
 * No network, no model, no memoro checkout: every source is injected.
 */
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { sameCommit } from '../../src/mc/helper-collect.js';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import { DEPLOYS_HEADER } from '../../src/mc/deploys.js';
import {
  analysisRows, collectHelper, computeDelta, deployState, digestName, errorRows, failingConditions,
  healthState, intakeArchiveDir, intakeDir, parseState, previousDigest, renderState,
  networkDown, NO_TOKEN, operationsState, scriptFailure, serviceHealthState,
} from '../../src/mc/helper-collect.js';
import { digestSignals } from '../../src/mc/helper-signals.js';
import { readLiveVersion } from '../../src/mc/live-version.js';

const NOW = new Date('2026-08-29T06:00:00.000Z');

const SURVEY = {
  env: 'production',
  totalFingerprints: 3,
  returnedFingerprints: 3,
  byStatus: { new: { fingerprints: 2, occurrences: 41 }, resolved: { fingerprints: 1, occurrences: 2 } },
  topFingerprints: [
    { fingerprint: 'aaa111', normalizedMessage: 'D1_ERROR: no such column', count: 34, status: 'new', firstSeen: '2026-08-29T01:00:00Z', lastSeen: '2026-08-29T05:40:00Z' },
    { fingerprint: 'bbb222', normalizedMessage: 'fetch failed for usr_[redacted]', count: 7, status: 'new', firstSeen: '2026-08-28T22:00:00Z', lastSeen: '2026-08-29T04:00:00Z' },
    { fingerprint: 'ccc333', normalizedMessage: 'old and known', count: 2, status: 'resolved', firstSeen: '2026-08-20T00:00:00Z', lastSeen: '2026-08-28T09:00:00Z' },
  ],
};

const PROVIDER = {
  env: 'production',
  days: 1,
  reasons: [
    { provider: 'anthropic', model: 'claude-sonnet-5', task: 'distil', status: 'error', errorCode: '400', providerErrorType: 'invalid_request_error', calls: 12, firstSeen: '2026-08-29T02:00:00Z', lastSeen: '2026-08-29T05:00:00Z' },
  ],
};

const ANALYSIS = {
  ok: true,
  analyzedAt: '2026-08-28T02:03:01.959Z',
  errorsAnalyzed: 100,
  items: [
    { priority: 'critical', title: 'Distillation drops the last turn', category: 'bug', source_type: 'worker_error', occurrence_count: 34, affected_files: ['src/ai/distil.js'], source_refs: ['aaa111'], suggested_fix: 'Await the flush' },
  ],
};

const PING = { ok: true, d1: 'healthy', timings: { select1: 11, total: 43 }, slow: [] };

/** `/admin/health` as production answered it on 2026-10-03. */
const HEALTH = {
  ok: true,
  status: 'healthy',
  services: {
    secrets: { status: 'healthy', total: 6, present: 6 },
    d1: { status: 'healthy', latency: 11 },
    r2: { status: 'healthy', latency: 65 },
    kv: { status: 'healthy', latency: 36 },
    universeVectors: { status: 'healthy', latency: 172, vectorCount: 0 },
    queues: { status: 'healthy' },
  },
  checkedAt: '2026-08-29T05:59:00.000Z',
};

/** The nightly scheduler as `/admin/operations/status` carries it. */
function nightlyOp({ tasks = [{ name: 'anonymiseOldAudit', status: 'completed', errorCode: null }, { name: 'computeOrgPulse', status: 'completed', errorCode: null }], status = 'success', reasonCodes = [] } = {}) {
  const failed = tasks.filter((t) => t.status === 'error').length;
  return {
    key: 'scheduler.nightly',
    label: 'Nightly scheduler',
    state: failed ? 'error' : 'success',
    latestRun: { source: 'operational_events', status, startedAt: '2026-08-29T02:00:40.388Z', finishedAt: '2026-08-29T02:09:08.721Z', durationMs: 508333 },
    counts: { tasksTotal: tasks.length, tasksCompleted: tasks.length - failed, tasksFailed: failed, tasksRunning: 0 },
    tasks,
    warnings: [],
    conclusion: { level: failed ? 'action' : 'ok', reasonCodes, evidence: {} },
  };
}

/** `/admin/operations/status`, shaped like the 2026-10-03 answer and cut down. */
function opsBody(nightly = nightlyOp()) {
  return {
    ok: true,
    generatedAt: '2026-08-29T05:59:30.000Z',
    version: 2,
    taxonomy: {},
    operations: [
      nightly,
      {
        key: 'claims.resolver',
        label: 'Claims resolver',
        state: 'warning',
        latestRun: { status: 'success', startedAt: '2026-08-29T02:00:48.029Z', finishedAt: '2026-08-29T02:00:53.495Z', durationMs: 5466 },
        counts: { unresolved: 1789, pending: 1663, deferred: 126, resolvedLast7d: 0, oldestPendingAgeHours: 3234 },
        warnings: ['no_run_data', 'old_backlog'],
        conclusion: { level: 'action', reasonCodes: ['backlog_present', 'guardrails_present', 'no_run_data', 'old_backlog'], evidence: {} },
      },
      {
        key: 'ai.batch.mosaic_compose',
        label: 'AI batch: mosaic_compose',
        state: 'success',
        latestRun: { status: 'processed', submittedAt: '2026-08-19T02:02:58.520Z', processedAt: '2026-08-19T02:15:20.529Z' },
        counts: { jobs: 1, requests: 1, completedRequests: 1, failedRequests: 0, statuses: { processed: 1 }, providers: ['openai'] },
        warnings: [],
        conclusion: { level: 'watch', reasonCodes: ['latest_run_stale'], evidence: {} },
      },
    ],
    incidents: {
      source: 'worker_errors',
      summary: {
        new: { count: 35836, occurrences: 279791, latestSeenAt: '2026-08-29T05:08:42.000Z' },
        regressed: { count: 13, occurrences: 87617, latestSeenAt: '2026-08-29T02:09:09.000Z' },
      },
      totalGroups: 35849,
      totalOccurrences: 367408,
    },
    warnings: [],
  };
}
const OPS = opsBody();
const EMPTY_CODES = { ok: true, hours: 24, truncated: false, codes: [] };
const EMPTY_ANALYTICS = { ok: true, days: 1, http5xx: [], clientErrors: [], assistantNotDone: {
  outcomes: { partial: 0, recoverable_error: 0, uncertain: 0, terminal_error: 0 }, unfoundedClaims: 0,
} };
const EMPTY_SIGNIN = { ok: true, days: 1, totals: { failuresByStageAndReason: {}, clientReportsByReason: {} } };

/** `/api/version` — public, three fields, and what the page reads afterwards. */
const LIVE_SHA = 'b3e65b6c5d4e3f2a1b0c9d8e7f6a5b4c3d2e1f00';
const VERSION = { commit: LIVE_SHA, build: 23533, build_time: '2026-08-29T04:05:00.000Z' };
/** The same answer from a build four days old: past the stale threshold. */
const OLD_VERSION = { ok: true, json: { ...VERSION, build_time: '2026-08-25T00:00:00.000Z' } };

/** A row of `deploys.tsv` as `mc deploy` writes one. */
const DEPLOYED_SHA = '1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9012';
function deploysTsv(root, { sha = DEPLOYED_SHA, ended = '2026-08-29T05:00:00.000Z', live = sha, ...cells } = {}) {
  mkdirSync(join(root, 'runner', 'log'), { recursive: true });
  const row = { started: '2026-08-29T04:50:00.000Z', ended, sha, build: '813', holder: 'martin@laptop', outcome: 'deployed', live_commit: live, live_build: '813', ...cells };
  writeFileSync(join(root, 'runner', 'log', 'deploys.tsv'), [DEPLOYS_HEADER.join('\t'), DEPLOYS_HEADER.map((name) => row[name] ?? '').join('\t'), ''].join('\n'));
}

/** A work root plus a memoro checkout with the error survey script present. */
function ground() {
  const root = mkdtempSync(join(tmpdir(), 'mc-helper-'));
  const memoro = join(root, 'memoro');
  mkdirSync(join(memoro, 'scripts', 'admin'), { recursive: true });
  writeFileSync(join(memoro, 'scripts', 'admin', 'survey-errors.mjs'), '// stub\n');
  return { root, memoro, env: { MC_WORK_ROOT: root, ADMIN_TOKEN: 'legacy-token', ADMIN_TOTALS_KEY: 'test-token', ADMIN_SUGGESTIONS_KEY: 'suggestions-key' } };
}

/** Every source answering, and a record of what was asked of each. */
function stubs(overrides = {}) {
  const calls = { scripts: [], urls: [], auth: new Map() };
  const script = async (cwd, args) => {
    calls.scripts.push(args);
    assert.equal(args[0], 'scripts/admin/survey-errors.mjs');
    return overrides.survey ?? { ok: true, json: SURVEY };
  };
  const getJson = async (url, token) => {
    const path = new URL(url).pathname;
    calls.urls.push(url);
    calls.auth.set(path, token);
    if (path === '/admin/ai-usage/provider-errors') return overrides.provider ?? { ok: true, json: PROVIDER };
    if (path === '/admin/errors/codes') return overrides.codes ?? { ok: true, json: EMPTY_CODES };
    if (path === '/admin/analytics/counts') return overrides.analytics ?? { ok: true, json: EMPTY_ANALYTICS };
    if (path === '/admin/security/signin-funnel') return overrides.signin ?? { ok: true, json: EMPTY_SIGNIN };
    if (path === '/admin/analysis') return overrides.analysis ?? { ok: true, json: ANALYSIS };
    if (path === '/admin/health') return overrides.services ?? { ok: true, json: HEALTH };
    if (path === '/admin/operations/status') return overrides.operations ?? { ok: true, json: OPS };
    if (path === '/api/version') return overrides.version ?? { ok: true, json: VERSION };
    return overrides.ping ?? { ok: true, json: PING };
  };
  const git = async () => (overrides.git === undefined ? 'abc1234 2026-08-28T20:00:00+02:00' : overrides.git);
  return { script, getJson, git, calls };
}

function collect(ground_, overrides = {}, options = {}) {
  const s = stubs(overrides);
  return collectHelper({
    env: ground_.env, now: NOW, memoro: ground_.memoro,
    script: s.script, getJson: s.getJson, git: s.git,
    signalDeps: { areas: async () => ({ problem: 'fixture has no area declaration' }) }, ...options,
  }).then((result) => ({ ...result, calls: s.calls }));
}

describe('mc helper --collect — the sources', () => {
  it('reads production explicitly, never the local default', async () => {
    const g = ground();
    const { calls } = await collect(g);
    const survey = calls.scripts.find((args) => args[0].includes('survey-errors'));
    assert.equal(survey[survey.indexOf('--env') + 1], 'production');
    assert.deepEqual(calls.scripts, [survey], 'AI counts use HTTP only');
    assert.ok(calls.urls.includes('https://meetmemoro.app/admin/ai-usage/provider-errors?days=1'));
  });

  it('uses the admin-token surface, not the session-admin one', async () => {
    const g = ground();
    const { calls } = await collect(g);
    const paths = calls.urls.map((u) => new URL(u).pathname).sort();
    assert.deepEqual(paths, ['/admin/ai-usage/provider-errors', '/admin/analysis', '/admin/analytics/counts', '/admin/errors/codes', '/admin/health', '/admin/operations/status', '/admin/security/signin-funnel', '/api/admin/suggestions', '/api/version', '/ping-d1']);
    assert.deepEqual(paths.filter((p) => p.startsWith('/api/admin/')), ['/api/admin/suggestions'], 'only the token-admitted suggestion route uses /api/admin');
  });

  it('sends the token to the admin routes and nothing to the public probe', async () => {
    const g = ground();
    const { calls } = await collect(g);
    assert.equal(calls.auth.get('/admin/ai-usage/provider-errors'), 'test-token');
    assert.equal(calls.auth.get('/admin/analysis'), 'test-token');
    assert.equal(calls.auth.get('/admin/errors/codes'), 'test-token');
    assert.equal(calls.auth.get('/admin/analytics/counts'), 'test-token');
    assert.equal(calls.auth.get('/admin/security/signin-funnel'), 'test-token');
    assert.equal(calls.auth.get('/admin/health'), 'test-token');
    assert.equal(calls.auth.get('/admin/operations/status'), 'test-token');
    assert.equal(calls.auth.get('/api/admin/suggestions'), 'suggestions-key');
    assert.equal(calls.auth.get('/ping-d1'), '', 'the D1 probe needs no credential');
    assert.equal(calls.auth.get('/api/version'), '', 'what production says it is, is public');
  });

  it('uses the staging keys only for staging and no credential for another origin', async () => {
    const g = ground();
    g.env.MEMORO_BASE_URL = 'https://staging.meetmemoro.app';
    g.env.STAGING_ADMIN_TOTALS_KEY = 'staging-totals';
    g.env.STAGING_ADMIN_SUGGESTIONS_KEY = 'staging-suggestions';
    const { calls } = await collect(g);
    assert.equal(calls.auth.get('/admin/health'), 'staging-totals');
    assert.equal(calls.auth.get('/api/admin/suggestions'), 'staging-suggestions');
    delete g.env.STAGING_ADMIN_TOTALS_KEY;
    const root = Buffer.alloc(32, 9);
    g.env.STAGING_SITE_LOGIN_ENCRYPTION_KEY = root.toString('base64');
    const derived = await collect(g);
    assert.equal(derived.calls.auth.get('/admin/health'), createHmac('sha256', root).update('memoro/staging/admin-access/v1/totals').digest('hex'));
    assert.equal(derived.calls.auth.get('/api/admin/suggestions'), 'staging-suggestions');
    g.env.MEMORO_BASE_URL = 'https://elsewhere.example';
    const other = await collect(g);
    assert.equal(other.calls.auth.get('/admin/health'), null);
    assert.equal(other.calls.auth.has('/api/admin/suggestions'), false);
  });

  it('never asks for a route that writes', async () => {
    const g = ground();
    const { calls } = await collect(g);
    assert.ok(!calls.urls.some((u) => u.includes('/ping-kv')), '/ping-kv writes a probe key');
    assert.match((await collect(g)).text, /`\/ping-kv` is not called: it writes a probe key/u);
  });

  it('passes --since through to the error survey', async () => {
    const g = ground();
    const { calls } = await collect(g, {}, { since: '2026-08-27T00:00:00.000Z' });
    const survey = calls.scripts.find((args) => args[0].includes('survey-errors'));
    assert.equal(survey[survey.indexOf('--since') + 1], '2026-08-27T00:00:00.000Z');
  });

  it('writes the digest straight into the day\'s intake archive, and no proposals directory', async () => {
    const g = ground();
    const result = await collect(g);
    assert.equal(result.path, join(g.env.MC_WORK_ROOT, 'runner', 'log', 'intake', '2026-08-29', 'errors-memoro-2026-08-29.md'), 'no turn reads it, so it does not wait in the inbox');
    const written = readFileSync(result.path, 'utf8');
    assert.ok(written.startsWith('# Errors and maintenance'));
    assert.match(written, /\| critical \| 1 \|/);
    assert.doesNotMatch(written, /Distillation drops the last turn|Await the flush|src\/ai\/distil\.js/);
    // Proposals wait in the areas (~/mc/areas/<repo>/<area>/proposals/); the collect makes no ownerless room for them.
    assert.equal(existsSync(join(g.env.MC_WORK_ROOT, 'proposals')), false, 'no ownerless proposals root is made');
  });

  it('no longer carries the standing "Not readable" section', async () => {
    const g = ground();
    const result = await collect(g);
    assert.doesNotMatch(result.text, /## Not readable|session-admin|401/u);
  });
});

describe('mc helper --collect — health and operations', () => {
  it('renders every service /admin/health reports, and keeps /ping-d1 beside it', async () => {
    const g = ground();
    const section = (await collect(g)).text.split('## Health')[1].split('## Deploy')[0];
    assert.match(section, /`\/admin\/health`: \*\*healthy\*\* \(checked 2026-08-29 05:59\)/u);
    assert.match(section, /\| secrets \| healthy \| 6\/6 present \|/u);
    assert.match(section, /\| d1 \| healthy \| 11 ms \|/u);
    assert.match(section, /\| kv \| healthy \| 36 ms \|/u);
    assert.match(section, /\| queues \| healthy \| Binding available \|/u);
    const order = [...section.matchAll(/^\| (\w+) \| healthy/gmu)].map((m) => m[1]);
    assert.deepEqual(order, ['secrets', 'd1', 'r2', 'kv', 'universeVectors', 'queues']);
    assert.match(section, /`\/ping-d1`, which needs no credential — D1: \*\*healthy\*\* \(43 ms\)/u);
    assert.doesNotMatch(section, /cannot reach|only service/u);
  });

  it('says it could not read /admin/health and still reports /ping-d1', async () => {
    const g = ground();
    const result = await collect(g, { services: { ok: false, error: '/admin/health returned 401' } });
    assert.match(result.text, /## Health\n\n`\/admin\/health`: _could not read: \/admin\/health returned 401_/u);
    assert.match(result.text, /D1: \*\*healthy\*\* \(43 ms\)/u);
    assert.doesNotMatch(result.text, /failing health-/u, 'an unread route is not an unhealthy service');
  });

  it('says it could not read /ping-d1 under the service table', async () => {
    const g = ground();
    const result = await collect(g, { ping: { ok: false, error: '/ping-d1 returned 503' } });
    assert.match(result.text, /`\/ping-d1`: _could not read: \/ping-d1 returned 503_/u);
    assert.match(result.text, /\| d1 \| healthy \| 11 ms \|/u);
  });

  it('renders one row per operation, the nightly tasks and the incident summary', async () => {
    const g = ground();
    const section = (await collect(g)).text.split('## Operations')[1].split('<!-- mc-helper:state')[0];
    assert.match(section, /`\/admin\/operations\/status`, generated 2026-08-29 05:59\./u);
    assert.match(section, /\| Nightly scheduler \| ok \| — \| success 2026-08-29 02:09 \| tasksTotal 2, tasksCompleted 2, tasksFailed 0 \|/u);
    assert.match(section, /\| Claims resolver \| action \| backlog_present, guardrails_present, no_run_data, old_backlog \| success 2026-08-29 02:00 \| unresolved 1789,/u);
    assert.match(section, /\| AI batch: mosaic_compose \| watch \| latest_run_stale \| processed 2026-08-19 02:15 \| jobs 1, requests 1, completedRequests 1, failedRequests 0 \|/u);
    assert.match(section, /Nightly: all 2 tasks completed\./u);
    assert.match(section, /Incidents \(worker_errors\): new 35836 groups \/ 279791 occurrences, latest 2026-08-29 05:08 · regressed 13 groups \/ 87617 occurrences, latest 2026-08-29 02:09 · 35849 groups \/ 367408 occurrences in all/u);
  });

  it('lists the nightly tasks that did not complete', async () => {
    const g = ground();
    const nightly = nightlyOp({
      status: 'partial',
      tasks: [
        { name: 'anonymiseOldAudit', status: 'completed', errorCode: null },
        { name: 'communicationRetention', status: 'error', errorCode: 'task_failed' },
        { name: 'dailyServiceRollup', status: 'running', errorCode: null },
      ],
    });
    const result = await collect(g, { operations: { ok: true, json: opsBody(nightly) } });
    assert.match(result.text, /Nightly: 2 of 3 tasks did not complete:\n- `communicationRetention` — error \(task_failed\)\n- `dailyServiceRollup` — running/u);
    assert.match(result.text, /failing nightly-tasks-failed/u);
  });

  it('says it could not read /admin/operations/status, like every other section', async () => {
    const g = ground();
    const result = await collect(g, { operations: { ok: false, error: '/admin/operations/status returned 500' } });
    assert.match(result.text, /## Operations\n\n_could not read: \/admin\/operations\/status returned 500_/u);
    assert.doesNotMatch(result.text, /failing (nightly|operations)-/u);
    assert.match(result.text, /\| `aaa111` \| 34 \|/u, 'the other sections still render');
  });

  it('raises the claims backlog as one stable name, and nothing for a quiet day', async () => {
    const g = ground();
    const result = await collect(g);
    assert.deepEqual([...parseState(result.text).failing], ['operations-action-claims.resolver']);
  });
});

describe('mc helper --collect — the failure domains', () => {
  it('keeps an unavailable AI count route failing to itself', async () => {
    const g = ground();
    const result = await collect(g, { provider: { ok: false, error: '/admin/ai-usage/provider-errors returned 404' } });
    assert.match(result.text, /## AI-provider errors\n\n_could not read: \/admin\/ai-usage\/provider-errors returned 404_/u);
    assert.match(result.text, /\| `aaa111` \| 34 \|/u);
    assert.match(result.text, /D1: \*\*healthy\*\*/u);
    assert.equal(result.data.errors.error, undefined);
  });

  it('says so per section when a route refuses, and still writes the file', async () => {
    const g = ground();
    const result = await collect(g, { analysis: { ok: false, error: '/admin/analysis returned 401' } });
    assert.match(result.text, /## Analysis attention\n\n_could not read: \/admin\/analysis returned 401_/u);
    assert.match(result.text, /\| `aaa111` \| 34 \|/u);
  });

  it('names a failed script by its exit code and first meaningful line, not its last', async () => {
    const g = ground();
    // A real child process: the last line of the exception is Node's version banner.
    writeFileSync(join(g.memoro, 'scripts', 'admin', 'survey-errors.mjs'),
      "\nthrow new Error('D1_ERROR: no such table: error_groups');\n");
    const s = stubs();
    const result = await collectHelper({ env: g.env, now: NOW, memoro: g.memoro, getJson: s.getJson, git: s.git });
    assert.match(result.text, /\| anthropic \| claude-sonnet-5 \| invalid_request_error \| 12 \|/u);
    assert.match(result.text, /## Error fingerprints\n\n_could not read: exit 1: Error: D1_ERROR: no such table: error_groups_/u);
    assert.doesNotMatch(result.text, /could not read: \}_|could not read: Node\.js/u);
  });

  it('reports a missing checkout rather than digesting an empty database', async () => {
    const g = ground();
    const result = await collect({ ...g, memoro: join(g.root, 'nowhere') });
    assert.match(result.text, /> no memoro checkout at .*nowhere/u);
    assert.match(result.text, /\| anthropic \| claude-sonnet-5 \| invalid_request_error \| 12 \|/u);
    assert.match(result.text, /## Error fingerprints\n\n_could not read: no memoro checkout/u);
    assert.match(result.text, /origin\/main: not read from a local checkout/u);
  });
});

describe('mc helper --collect — the delta', () => {
  it('identifies first-seen fingerprints even on the first digest', async () => {
    const g = ground();
    const result = await collect(g);
    assert.equal(result.data.delta.first, true);
    assert.match(result.text, /## New since the last digest\n\n_first digest — no baseline_/u);
    assert.deepEqual(result.data.delta.fingerprints.map((f) => f.key), ['aaa111', 'bbb222', 'ccc333']);
    assert.match(result.text, /- ! `aaa111` — 34× new .* — memoro\/delivery — critical: new, \+34 a day/u);
  });

  it('names only what the previous digest did not carry', async () => {
    const g = ground();
    mkdirSync(intakeDir(g.env), { recursive: true });
    writeFileSync(join(intakeDir(g.env), 'errors-2026-08-28.md'), [
      '# Errors and maintenance — 2026-08-28T06:00:00Z', '',
      renderState({ fingerprints: [{ fingerprint: 'ccc333', count: 2 }], failing: ['deploy-stale', 'operations-action-claims.resolver'] }),
    ].join('\n'));

    const result = await collect(g, { version: OLD_VERSION });
    assert.deepEqual(result.data.delta.fingerprints.map((f) => f.fingerprint), ['aaa111', 'bbb222']);
    assert.deepEqual(result.data.delta.failing, [], 'deploy-stale was already there yesterday');
    assert.match(result.text, /Baseline: `errors-2026-08-28\.md`/u);
    assert.match(result.text, /- ! `aaa111` — 34× new/u);
    assert.match(result.text, /- · `bbb222` — 7× new/u);
    assert.doesNotMatch(result.text.split('## Error fingerprints')[0], /ccc333/u);
  });

  it('marks a newly failing condition even when no fingerprint is new', async () => {
    const g = ground();
    mkdirSync(intakeDir(g.env), { recursive: true });
    writeFileSync(join(intakeDir(g.env), 'errors-2026-08-28.md'), renderState({
      fingerprints: SURVEY.topFingerprints.map((f) => ({ fingerprint: f.fingerprint, count: f.count })),
      // The claims backlog is a standing `action`: yesterday had it too.
      failing: ['operations-action-claims.resolver'],
    }));
    const result = await collect(g, { version: OLD_VERSION });
    assert.deepEqual(result.data.delta.fingerprints, []);
    assert.deepEqual(result.data.delta.failing, ['deploy-stale']);
    assert.match(result.text, /- ! `deploy-stale` — failing now, and not in the last digest/u);
  });

  it('says the machine reached nothing, not that D1 is down, when every request went unanswered', async () => {
    // 2026-09-15, 09-29 and 10-02: every fetch said `fetch failed` and the
    // digest still opened on `! d1-unreachable`; production was healthy.
    const g = ground();
    mkdirSync(intakeDir(g.env), { recursive: true });
    writeFileSync(join(intakeDir(g.env), 'errors-2026-08-28.md'), renderState({
      fingerprints: SURVEY.topFingerprints.map((f) => ({ fingerprint: f.fingerprint, count: f.count })),
      failing: [],
    }));
    const down = { ok: false, error: 'fetch failed', unreached: true };
    const result = await collect(g, { provider: down, analysis: down, services: down, operations: down, ping: down, version: down, codes: down, analytics: down, signin: down });
    assert.deepEqual(result.data.delta.failing, [], 'no request answered, so nothing was measured about D1');
    assert.doesNotMatch(result.text, /! `d1-unreachable`|failing d1-unreachable/u, 'neither in the alarm list nor the state');
    assert.doesNotMatch(result.text, /failing /u, 'no service or operation condition either');
    assert.match(result.text, /> This machine could not reach the network in this run: all 9 requests to production went unanswered \(fetch failed\)/u);
    assert.match(result.text, /`\/admin\/health`: _could not read: fetch failed_/u);
    assert.match(result.text, /## Operations\n\n_could not read: fetch failed_/u);
  });

  it('still raises d1-unreachable when anything else on the network answered', async () => {
    const g = ground();
    const down = { ok: false, error: 'fetch failed', unreached: true };
    const result = await collect(g, { ping: down, version: down });
    assert.deepEqual(failingConditions({ deploy: result.data.deploy, health: result.data.health }).includes('d1-unreachable'), true);
    assert.match(result.text, /failing d1-unreachable/u);
    assert.doesNotMatch(result.text, /could not reach the network/u);
  });

  it('does not call a refused request an unreached one', async () => {
    const g = ground();
    const result = await collect(g, {
      analysis: { ok: false, error: '/admin/analysis returned 503' },
      services: { ok: false, error: '/admin/health returned 503' },
      operations: { ok: false, error: '/admin/operations/status returned 503' },
      ping: { ok: false, error: '/ping-d1 returned 503' },
      version: { ok: false, error: '/api/version returned 503' },
    });
    assert.match(result.text, /failing d1-unreachable/u, 'production answered, so the network was reached');
    assert.doesNotMatch(result.text, /could not reach the network/u);
  });

  it('measures a second run on the same day against yesterday, not against itself', async () => {
    const g = ground();
    await collect(g);
    const again = await collect(g);
    assert.equal(again.data.previous, null, 'today\'s own file is not its own baseline');
    assert.equal(again.data.delta.first, true);
  });

  it('writes a state block the next digest can read back', async () => {
    const g = ground();
    const result = await collect(g, { version: OLD_VERSION });
    const state = parseState(result.text);
    assert.deepEqual([...state.fingerprints.keys()], ['aaa111', 'bbb222', 'ccc333']);
    assert.equal(state.fingerprints.get('aaa111'), 34);
    assert.deepEqual([...state.failing], ['deploy-stale', 'operations-action-claims.resolver']);
  });
});

describe('mc helper --collect — the deploy section', () => {
  it('reads no deploy log from production, only mc\'s record and /api/version', async () => {
    const g = ground();
    const { calls, text } = await collect(g);
    assert.ok(!calls.urls.some((u) => u.includes('/admin/deploy')), 'memoro removed /admin/deploy/logs');
    assert.doesNotMatch(text, /deploy log is empty|webhook|deploy:index/u);
    assert.doesNotMatch(text, /deploy-webhook-silent|deploy-failures/u);
  });

  it('takes the age from /api/version when mc has deployed nothing', async () => {
    const g = ground();
    const result = await collect(g);
    assert.equal(result.data.deploy.mc, null);
    assert.equal(result.data.deploy.age, 2, 'built 04:05, read 06:00');
    assert.equal(result.data.deploy.stale, false);
    const section = result.text.split('## Deploy')[1];
    assert.match(section, /- Age: 2 h\n/u);
    assert.match(section, /origin\/main in the local checkout: abc1234/u);
  });

  it('calls a deploy stale past the threshold, by the fresher of the two readings', () => {
    const live = { commit: LIVE_SHA, build: 1, buildTime: '2026-08-25T00:00:00.000Z' };
    const state = deployState(null, { now: NOW, live });
    assert.equal(state.age, 102);
    assert.equal(state.stale, true);
    assert.equal(state.staleAfterHours, 36);
    const row = { sha: DEPLOYED_SHA, ended: '2026-08-29T05:00:00.000Z', outcome: 'deployed' };
    const fresh = deployState(row, { now: NOW, live });
    assert.equal(fresh.age, 1, 'mc deployed an hour ago, whatever the build time says');
    assert.equal(fresh.stale, false);
  });

  it('says the age is unknown rather than stale when neither reading has a time', async () => {
    const g = ground();
    const result = await collect(g, { version: { ok: false, error: '/api/version returned 503' } });
    assert.equal(result.data.deploy.age, null);
    assert.equal(result.data.deploy.stale, false);
    assert.match(result.text, /- Age: unknown — neither mc's record nor `\/api\/version` gave a time/u);
    assert.doesNotMatch(result.text, /failing deploy-stale/u);
  });

  it('reads mc\'s own row', async () => {
    const g = ground();
    deploysTsv(g.root);
    const result = await collect(g);
    const state = result.data.deploy;
    assert.equal(state.mc.sha, DEPLOYED_SHA);
    assert.equal(state.mc.build, '813');
    assert.equal(state.mcAgeHours, 1);
    assert.equal(state.age, 1, 'the freshest of the two is what production is');
    const section = result.text.split('## Deploy')[1];
    assert.match(section, /mc's own last deploy: `1a2b3c4` build 813 — 2026-08-29 05:00 by martin@laptop, verified live `1a2b3c4` \(1 h ago\)/u);
  });

  it('says in the digest what the check after the deploy found, and carries it in the data', async () => {
    const rows = [
      [{ check: 'green' }, /verified live `1a2b3c4`.* · checked green$/mu],
      [{ check: 'red', check_why: 'suites: api red' }, / · check red: suites: api red$/mu],
      [{ check: 'could-not-run', check_why: 'version: production is at fedcba9' }, / · check could not run: version: production is at fedcba9$/mu],
      [{}, / · not checked$/mu],
    ];
    for (const [cells, line] of rows) {
      const g = ground();
      deploysTsv(g.root, cells);
      const result = await collect(g);
      assert.equal(result.data.deploy.mc.check, cells.check || '');
      assert.equal(result.data.deploy.mc.check_why, cells.check_why || '');
      assert.match(result.text.split('## Deploy')[1], line);
    }
  });

  it('says "checking" for a row whose check is running now, and only for that row', () => {
    const row = { sha: DEPLOYED_SHA, started: '2026-08-29T04:50:00.000Z', ended: '2026-08-29T05:00:00.000Z', outcome: 'deployed' };
    assert.equal(deployState(row, { now: NOW, checking: { started: row.started } }).mc.checking, true);
    assert.equal(deployState(row, { now: NOW, checking: { started: 'another' } }).mc.checking, false);
    assert.equal(deployState({ ...row, check: 'green' }, { now: NOW, checking: { started: row.started } }).mc.checking, false, 'a verdict ends "checking"');
  });

  it('says mc has deployed nothing rather than nothing at all', async () => {
    const g = ground();
    const section = (await collect(g)).text.split('## Deploy')[1];
    assert.match(section, /mc has deployed nothing itself/u);
  });

  it('names what production answers, and whether it is the sha mc shipped', async () => {
    const g = ground();
    deploysTsv(g.root);
    const section = (await collect(g)).text.split('## Deploy')[1];
    assert.match(section, /`\/api\/version`: build 23533 · `b3e65b6`, built 2026-08-29 04:05/u);
    assert.match(section, /\*\*Production is answering `b3e65b6`, not mc's last deploy `1a2b3c4`\.\*\*/u);
  });

  it('compares production with what mc\'s deploy verified live before the sha in its row', async () => {
    // 2026-09-19: the row said 017b4e7 and the script verified 8e431c6, and
    // production answering 8e431c6 is that deploy, not somebody else's.
    const g = ground();
    deploysTsv(g.root, { live: LIVE_SHA });
    const section = (await collect(g)).text.split('## Deploy')[1];
    assert.doesNotMatch(section, /Production is answering/u);
    assert.match(section, /mc's own last deploy: `1a2b3c4`.*verified live `b3e65b6`/u);
  });

  it('reads one commit at two lengths as one commit', () => {
    assert.equal(sameCommit('b3e65b6', 'b3e65b6f00aa11bb22cc33dd44ee55ff66778899'), true);
    assert.equal(sameCommit('b3e65b6', '1a2b3c4'), false);
    assert.equal(sameCommit('', 'b3e65b6'), false);
  });

  // The page is offline and instant, so this is the only place the answer is
  // fetched: what the helper heard, and when it heard it.
  it('caches /api/version where the page reads it', async () => {
    const g = ground();
    await collect(g);
    assert.deepEqual(readLiveVersion(g.env, NOW), {
      commit: LIVE_SHA,
      short: 'b3e65b6',
      build: 23533,
      build_time: '2026-08-29T04:05:00.000Z',
      fetched: NOW.toISOString(),
      age_seconds: 0,
    });
  });

  it('leaves the cache alone when the route does not answer', async () => {
    const g = ground();
    await collect(g, { version: { ok: false, error: '/api/version returned 503' } });
    assert.equal(readLiveVersion(g.env, NOW), null);
    assert.match((await collect(g, { version: { ok: false, error: '/api/version returned 503' } })).text,
      /`\/api\/version`: _could not read: \/api\/version returned 503_/u);
  });
});

describe('mc helper — the pure builders', () => {
  it('drops fingerprint-less rows and keeps the scrubbed message', () => {
    const rows = errorRows({ topFingerprints: [...SURVEY.topFingerprints, { fingerprint: '', count: 9 }] });
    assert.equal(rows.length, 3);
    assert.equal(rows[1].message, 'fetch failed for usr_[redacted]');
  });

  it('reads the analysis items the server already produced', () => {
    const rows = analysisRows(ANALYSIS);
    assert.deepEqual(rows, [{ priority: 'critical', count: 1 }]);
    assert.deepEqual(analysisRows({ ok: true, items: [], message: 'No analysis available.' }), []);
  });

  it('reads D1 health from the public probe', () => {
    assert.deepEqual(healthState(PING), { d1: 'healthy', totalMs: 43, slow: [] });
    assert.equal(healthState({ ok: true, d1: 'error', timings: {} }).d1, 'error');
  });

  it('says how a script ended even when its stderr says nothing', () => {
    assert.equal(scriptFailure({ killed: true, signal: 'SIGTERM', code: null }, '', 180_000), 'timed out after 180 s, nothing on stderr');
    assert.equal(scriptFailure({ code: 2 }, '{\n}\n'), 'exit 2, nothing on stderr');
    assert.equal(scriptFailure({ code: 'ENOENT' }, ''), 'ENOENT, nothing on stderr');
  });

  it('counts only the requests that were asked, and only an unanswered one as down', () => {
    const down = { ok: false, error: 'fetch failed', unreached: true };
    const skipped = { ok: false, error: NO_TOKEN };
    assert.equal(networkDown([skipped, skipped, down, down]), true, 'no token: the two public probes decide');
    assert.equal(networkDown([skipped, skipped, down, { ok: true, json: {} }]), false);
    assert.equal(networkDown([skipped, skipped]), false, 'nothing asked is nothing measured');
    assert.deepEqual(failingConditions({ deploy: { error: 'x' }, health: { error: 'fetch failed' }, offline: true }), []);
  });

  it('reads /admin/health into one row per service, known ones first', () => {
    const state = serviceHealthState({
      status: 'degraded',
      services: { extra: { status: 'healthy' }, kv: { status: 'error', error: 'KV timeout' }, secrets: { status: 'degraded', total: 6, present: 5, missing: ['RESEND_API_KEY'] } },
    });
    assert.equal(state.status, 'degraded');
    assert.deepEqual(state.services.map((s) => s.name), ['secrets', 'kv', 'extra']);
    assert.deepEqual(state.services[0].missing, ['RESEND_API_KEY']);
    assert.equal(state.services[1].error, 'KV timeout');
  });

  it('reads the operations projection the server concluded', () => {
    const state = operationsState(OPS);
    assert.deepEqual(state.rows.map((r) => [r.key, r.level]), [
      ['scheduler.nightly', 'ok'], ['claims.resolver', 'action'], ['ai.batch.mosaic_compose', 'watch'],
    ]);
    assert.equal(state.nightly.total, 2);
    assert.deepEqual(state.nightly.unfinished, []);
    assert.equal(state.incidents.totalGroups, 35849);
  });

  it('raises service, nightly and action conditions, and none of them offline', () => {
    const services = serviceHealthState({ ...HEALTH, services: { ...HEALTH.services, r2: { status: 'error', error: 'x' }, queues: { status: 'not_configured' } } });
    const broken = nightlyOp({ status: 'partial', tasks: [{ name: 'a', status: 'error', errorCode: 'task_failed' }] });
    const stale = nightlyOp({ reasonCodes: ['latest_run_stale'] });
    const ok = { deploy: { stale: false }, health: { d1: 'healthy' } };
    assert.deepEqual(failingConditions({ ...ok, services }), ['health-r2', 'health-queues']);
    assert.deepEqual(failingConditions({ ...ok, operations: operationsState(opsBody(broken)) }),
      ['nightly-tasks-failed', 'operations-action-scheduler.nightly', 'operations-action-claims.resolver']);
    assert.deepEqual(failingConditions({ ...ok, operations: operationsState(opsBody(stale)) }),
      ['nightly-stale', 'operations-action-claims.resolver']);
    assert.deepEqual(failingConditions({ ...ok, services, operations: operationsState(opsBody(broken)), offline: true }), [],
      'an offline run measured nothing about production');
    assert.deepEqual(failingConditions({ ...ok, services: { error: 'x' }, operations: { error: 'y' } }), [],
      'an unread route is not a failing service');
  });

  it('names the conditions the delta watches', () => {
    assert.deepEqual(failingConditions({ deploy: { stale: true }, health: { d1: 'healthy' } }), ['deploy-stale']);
    assert.deepEqual(failingConditions({ deploy: { stale: false }, health: { error: 'timed out' } }), ['d1-unreachable']);
    assert.deepEqual(failingConditions({ deploy: { stale: false }, health: { d1: 'error' } }), ['d1-unhealthy']);
  });

  it('takes the threshold as the bar for `!`', () => {
    const previous = { name: 'errors-2026-08-28.md', text: renderState({ fingerprints: [] }) };
    const signals = digestSignals({ repo: 'memoro', now: NOW, fingerprints: errorRows(SURVEY), failing: [], history: [], threshold: 5 });
    const delta = computeDelta({ signals, previous, threshold: 5 });
    assert.deepEqual(delta.fingerprints.map((f) => f.loud), [true, true, false]);
  });

  it('reads the token from the environment before any file', () => {
    const g = ground();
    assert.equal(readAdminAccessKey(g.memoro, { ADMIN_TOTALS_KEY: 'from-env' }, 'totals'), 'from-env');
    assert.equal(readAdminAccessKey(g.memoro, { ADMIN_TOKEN: 'retired' }, 'totals'), null, 'no fallback to retired credential');
  });

  it('names the digest by repository and date, and finds the newest earlier one', () => {
    const g = ground();
    assert.equal(digestName(NOW), 'errors-memoro-2026-08-29.md');
    assert.equal(digestName(NOW, 'memoro-cli'), 'errors-memoro-cli-2026-08-29.md');
    mkdirSync(intakeDir(g.env), { recursive: true });
    for (const name of ['errors-memoro-2026-08-26.md', 'errors-memoro-2026-08-28.md', 'notes.md']) {
      writeFileSync(join(intakeDir(g.env), name), name);
    }
    assert.equal(previousDigest(g.env, 'errors-memoro-2026-08-29.md').name, 'errors-memoro-2026-08-28.md');
    assert.equal(previousDigest({ MC_WORK_ROOT: join(g.root, 'nowhere') }, 'errors-memoro-2026-08-29.md'), null);
  });

  it('the two repositories never read each other\'s baseline', () => {
    const g = ground();
    mkdirSync(intakeDir(g.env), { recursive: true });
    for (const name of ['errors-memoro-2026-08-28.md', 'errors-memoro-cli-2026-08-27.md']) {
      writeFileSync(join(intakeDir(g.env), name), name);
    }
    // The whole reason the name carries the repository: a delta measured
    // against the other system's digest would call every fingerprint new.
    assert.equal(previousDigest(g.env, digestName(NOW), 'memoro').name, 'errors-memoro-2026-08-28.md');
    assert.equal(previousDigest(g.env, digestName(NOW, 'memoro-cli'), 'memoro-cli').name, 'errors-memoro-cli-2026-08-27.md');
  });

  it('memoro still finds the unprefixed digests it wrote before the rename', () => {
    const g = ground();
    mkdirSync(intakeDir(g.env), { recursive: true });
    // A day of delta would be lost if the rename orphaned yesterday's file:
    // the first run afterwards would find no baseline and report an ordinary
    // Tuesday's fingerprints as all new.
    writeFileSync(join(intakeDir(g.env), 'errors-2026-08-28.md'), 'legacy');
    assert.equal(previousDigest(g.env, digestName(NOW), 'memoro').name, 'errors-2026-08-28.md');
    // memoro-cli has no such history and must not adopt memoro's.
    assert.equal(previousDigest(g.env, digestName(NOW, 'memoro-cli'), 'memoro-cli'), null);
  });

  it('finds the baseline after the drain has archived it', () => {
    const g = ground();
    // The inbox drains: `runIntakeDrain` archives every file it takes, the
    // moment its turn ends. Yesterday's digest is therefore not in the inbox
    // on any day the backlog is clear, and a lookup that reads only the inbox
    // reports `first: true` for both repositories every day.
    mkdirSync(intakeDir(g.env), { recursive: true });
    const archive = intakeArchiveDir(g.env, new Date('2026-08-28T09:00:00Z'));
    mkdirSync(archive, { recursive: true });
    writeFileSync(join(archive, 'errors-memoro-2026-08-28.md'), 'archived');
    writeFileSync(join(archive, 'errors-memoro-cli-2026-08-27.md'), 'archived too');

    assert.equal(previousDigest(g.env, digestName(NOW), 'memoro').name, 'errors-memoro-2026-08-28.md');
    assert.equal(previousDigest(g.env, digestName(NOW, 'memoro-cli'), 'memoro-cli').name, 'errors-memoro-cli-2026-08-27.md');
  });

  it('prefers the inbox over the archive for the same date', () => {
    const g = ground();
    mkdirSync(intakeDir(g.env), { recursive: true });
    const archive = intakeArchiveDir(g.env, new Date('2026-08-28T09:00:00Z'));
    mkdirSync(archive, { recursive: true });
    writeFileSync(join(archive, 'errors-memoro-2026-08-28.md'), 'the filed copy');
    writeFileSync(join(intakeDir(g.env), 'errors-memoro-2026-08-28.md'), 'the live one');
    assert.equal(previousDigest(g.env, digestName(NOW), 'memoro').text, 'the live one');
  });

  it('picks the newest by DATE, not by string order across the two name shapes', () => {
    const g = ground();
    mkdirSync(intakeDir(g.env), { recursive: true });
    writeFileSync(join(intakeDir(g.env), 'errors-2026-08-28.md'), 'legacy, newer');
    writeFileSync(join(intakeDir(g.env), 'errors-memoro-2026-08-26.md'), 'prefixed, older');
    // Sorted as strings, `errors-memoro-…` comes after `errors-…` whatever
    // the dates say, and the baseline would silently be the older file.
    assert.equal(previousDigest(g.env, digestName(NOW), 'memoro').name, 'errors-2026-08-28.md');
  });
});

// The historical readings below are small state-block extracts, not new
// network fixtures. Dates and counts are the inputs to the daily-rate rule.
const day = (date) => new Date(`${date}T05:00:00Z`);
function savedDigest(g, date, entries, { failing = [], unread = false } = {}) {
  const now = day(date);
  const dir = intakeArchiveDir(g.env, now);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, digestName(now)), [
    '## Error fingerprints', '', unread ? '_could not read: survey unavailable_' : '_read_', '',
    '## Operations', '', '_read_', '',
    renderState({ fingerprints: entries.map(([fingerprint, count]) => ({ fingerprint, count })), failing }),
  ].join('\n'));
}
function survey(entries) {
  return { ok: true, json: { topFingerprints: entries.map(([fingerprint, count]) => ({
    fingerprint, count, status: 'new', normalizedMessage: '[worker] Request outcome: exceededMemory',
  })) } };
}
const area = (slug) => ({ name: slug, covers: `Work in ${slug}`, page: `docs/technical/areas/${slug}.md` });
function signalJev({ ask, areas = [area('delivery'), area('conversation')] } = {}) {
  const calls = [];
  const deps = {
    areas: async () => ({ areas }),
    readKeys: () => ({ TYPESAFE_API_KEY: 'test-jev-key' }),
    ask: async (request) => {
      calls.push(request.body.state.signal);
      assert.equal(request.body.questions.area.type, 'choice');
      return ask ? ask(request) : { response: { answers: { area: { choice: 'conversation', probabilities: { conversation: 0.6 } } } } };
    },
  };
  return { calls, deps };
}
function readSignals(result) {
  const rows = readFileSync(result.data.signals.path, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);
  assert.deepEqual(rows, result.data.signals.rows);
  return rows;
}
const fingerprintsIn = (rows) => rows.filter((s) => s.kind === 'fingerprint').map((s) => [s.key, s.count, s.trend, s.increase, s.critical]);

describe('mc helper --collect — daily production signals', () => {
  it('marks first sightings in the November history and measures the December increases across gaps', async () => {
    const g = ground();
    const jev = signalJev();
    const at = async (date, entries) => collect(g, { survey: survey(entries), operations: { ok: true, json: { operations: [] } } },
      { now: day(date), signalDeps: jev.deps });
    savedDigest(g, '2026-11-21', []);
    const first = await at('2026-11-22', [['564e2d33', 479]]);
    assert.deepEqual(fingerprintsIn(readSignals(first)), [['564e2d33', 479, 'new', 479, true]]);
    assert.match(first.text, /- ! `564e2d33` — 479× new — \[worker\] Request outcome: exceededMemory — memoro\/conversation — critical: new, \+479 a day/u);
    savedDigest(g, '2026-11-24', [['564e2d33', 484]]);
    const second = await at('2026-11-25', [['564e2d33', 501], ['64012f30', 19661]]);
    assert.deepEqual(fingerprintsIn(readSignals(second)), [
      ['564e2d33', 501, 'standing', 17, false], ['64012f30', 19661, 'new', 19661, true],
    ]);
    assert.equal(jev.calls.filter((call) => call.key === '564e2d33').length, 1);
    assert.deepEqual(jev.calls.find((call) => call.key === '564e2d33'), {
      key: '564e2d33', kind: 'fingerprint', line: '479× new — [worker] Request outcome: exceededMemory',
    });
    for (const [date, count, memory] of [
      ['2026-12-01', 5, 532], ['2026-12-02', 15, 543], ['2026-12-03', 25, 554],
      ['2026-12-04', 32, 564], ['2026-12-05', 37, 570], ['2026-12-06', 41, 574],
    ]) savedDigest(g, date, [['10e3f94c', count], ['564e2d33', memory]]);
    savedDigest(g, '2026-12-07', [], { unread: true });
    const eighth = await at('2026-12-08', [['564e2d33', 592], ['10e3f94c', 57]]);
    assert.deepEqual(fingerprintsIn(readSignals(eighth)), [
      ['564e2d33', 592, 'standing', 9, false], ['10e3f94c', 57, 'standing', 8, false],
    ]);
    assert.doesNotMatch(eighth.text.split('## Error fingerprints')[0], /564e2d33|10e3f94c/u);
    for (const [date, count, memory] of [
      ['2026-12-09', 72, 608], ['2026-12-10', 82, 618], ['2026-12-11', 86, 623],
    ]) savedDigest(g, date, [['10e3f94c', count], ['564e2d33', memory]]);
    const fourteenth = await at('2026-12-14', [['10e3f94c', 147], ['564e2d33', 684]]);
    const rows = readSignals(fourteenth);
    assert.deepEqual(fingerprintsIn(rows), [
      ['10e3f94c', 147, 'rising', 61 / 3, true], ['564e2d33', 684, 'rising', 61 / 3, true],
    ]);
    assert.deepEqual(rows.filter((s) => s.critical).map((s) => s.key), ['10e3f94c', '564e2d33']);
    assert.match(fourteenth.text, /- ! `10e3f94c` .* — memoro\/conversation — critical: rising, \+20\.33 a day/u);
  });

  it('requires twice the preceding seven daily rates as well as the increase threshold', async () => {
    const g = ground();
    const jev = signalJev();
    // The old first sighting of slow was large; only the last seven rates
    // matter now. Fast has a larger increase but is not rising relative to
    // its usual daily rate. A rate just below the threshold is not critical.
    for (let i = 1; i <= 9; i++) {
      savedDigest(g, `2026-12-0${i}`, [['slow', 10000 + i], ['fast', i * 100], ['small', i]]);
    }
    const result = await collect(g, { survey: survey([['slow', 10029], ['fast', 950], ['small', 28]]) },
      { now: day('2026-12-10'), signalDeps: jev.deps });
    assert.deepEqual(fingerprintsIn(readSignals(result)), [
      ['slow', 10029, 'rising', 20, true], ['fast', 950, 'standing', 50, false], ['small', 28, 'standing', 19, false],
    ]);
  });

  it('does not use a key carried in an unread source, and does not treat an unchanged old key as new', async () => {
    const g = ground();
    const jev = signalJev();
    savedDigest(g, '2026-12-05', [['564e2d33', 570], ['gone', 999]]);
    savedDigest(g, '2026-12-06', [['564e2d33', 900]], { unread: true });
    const result = await collect(g, { survey: survey([['564e2d33', 570]]) }, { now: day('2026-12-07'), signalDeps: jev.deps });
    assert.deepEqual(fingerprintsIn(readSignals(result)), [['564e2d33', 570, 'standing', 0, false]]);
  });

  it('marks only the two newly failing December 15 operations, not a standing condition or stale deploy', async () => {
    const g = ground();
    const jev = signalJev();
    savedDigest(g, '2026-12-14', [], { failing: ['operations-action-claims.resolver'] });
    const broken = nightlyOp({ status: 'partial', tasks: [{ name: 'a', status: 'error', errorCode: 'task_failed' }] });
    const options = { survey: survey([]), operations: { ok: true, json: opsBody(broken) }, version: OLD_VERSION };
    const result = await collect(g, options, { now: day('2026-12-15'), signalDeps: jev.deps });
    assert.deepEqual(readSignals(result).map((s) => [s.key, s.kind, s.trend, s.critical]), [
      ['deploy-stale', 'condition', 'new', false],
      ['nightly-tasks-failed', 'condition', 'new', true],
      ['operations-action-scheduler.nightly', 'condition', 'new', true],
      ['operations-action-claims.resolver', 'condition', 'standing', false],
    ]);
    assert.match(result.text, /`nightly-tasks-failed` .* — critical: newly failing condition/u);
    assert.match(result.text, /`operations-action-scheduler\.nightly` .* — critical: newly failing condition/u);
    const next = await collect(g, options, { now: day('2026-12-16'), signalDeps: jev.deps });
    assert.equal(readSignals(next).some((s) => s.critical), false);
    const unread = { ...options, operations: { ok: false, error: 'operations unavailable' } };
    await collect(g, unread, { now: day('2026-12-17'), signalDeps: jev.deps });
    const afterUnread = await collect(g, options, { now: day('2026-12-18'), signalDeps: jev.deps });
    assert.equal(readSignals(afterUnread).some((s) => s.critical), false);
    await collect(g, { ...options, operations: { ok: true, json: OPS } }, { now: day('2026-12-19'), signalDeps: jev.deps });
    const recurrence = await collect(g, options, { now: day('2026-12-20'), signalDeps: jev.deps });
    assert.deepEqual(readSignals(recurrence).filter((s) => s.critical).map((s) => s.key),
      ['nightly-tasks-failed', 'operations-action-scheduler.nightly']);
  });

  it('writes a digest on jev failure, retries a fallback, and remembers a clear area across absent days', async () => {
    const g = ground();
    const broken = signalJev({ ask: () => { throw new Error('jev unavailable'); } });
    const good = signalJev();
    const options = { survey: survey([['564e2d33', 479]]), operations: { ok: true, json: { operations: [] } } };
    const first = await collect(g, options, { now: day('2026-11-22'), signalDeps: broken.deps });
    const signal = readSignals(first).find((s) => s.key === '564e2d33');
    assert.deepEqual([signal.area, signal.areaSource, signal.areaReason], ['memoro/delivery', 'fallback', 'jev call failed']);
    assert.match(readFileSync(first.path, 'utf8'), /`564e2d33` .* — memoro\/delivery — critical:/u);
    const second = await collect(g, options, { now: day('2026-11-23'), signalDeps: good.deps });
    assert.deepEqual(good.calls.filter((s) => s.kind === 'fingerprint').map((s) => s.key), ['564e2d33']);
    assert.equal(readSignals(second).find((s) => s.key === '564e2d33').areaSource, 'jev');
    await collect(g, { ...options, survey: survey([]) }, { now: day('2026-11-24'), signalDeps: good.deps });
    const fourth = await collect(g, options, { now: day('2026-11-25'), signalDeps: good.deps });
    assert.equal(readSignals(fourth).find((s) => s.key === '564e2d33').area, 'memoro/conversation');
    assert.equal(good.calls.filter((s) => s.key === '564e2d33').length, 1);
  });

  it('records why a choice below 0.6, an unread key or an unread declaration could not categorise a key', async () => {
    const g = ground();
    const unsure = signalJev({ ask: () => ({ response: { answers: { area: { choice: 'conversation', probabilities: { conversation: 0.59 } } } } }) });
    const opts = { survey: survey([['564e2d33', 479]]), operations: { ok: true, json: { operations: [] } } };
    for (const [date, deps, reason] of [
      ['2026-11-22', unsure.deps, /under 0\.60/u],
      ['2026-11-23', { ...unsure.deps, readKeys: () => { throw new Error('unreadable'); } }, /keys source cannot be read/u],
      ['2026-11-24', { ...unsure.deps, areas: () => ({ problem: 'origin/main unavailable' }) }, /origin\/main unavailable/u],
    ]) {
      const result = await collect(g, opts, { now: day(date), signalDeps: deps });
      const signal = readSignals(result).find((s) => s.key === '564e2d33');
      assert.deepEqual([signal.area, signal.areaSource], ['memoro/delivery', 'fallback']);
      assert.match(signal.areaReason, reason);
    }
    assert.equal(unsure.calls.filter((s) => s.key === '564e2d33').length, 1);
  });

  it('uses the single declared mc area for every local signal, with no critical mark or jev call', async () => {
    const g = ground();
    const jev = signalJev({ areas: [area('system')] });
    const result = await collectHelper({ repo: 'memoro-cli', env: g.env, now: NOW, signalDeps: jev.deps,
      cli: () => ({ rows: [{ fingerprint: 'local', count: 100, status: 'mc', message: 'mc threw' }],
        byStatus: {}, notes: [], open: [], lastRun: null }),
    });
    assert.deepEqual(readSignals(result).map((s) => [s.key, s.kind, s.area, s.areaSource, s.critical]), [
      ['local', 'fingerprint', 'memoro-cli/system', 'single-page', false],
      ['runner-log-unreadable', 'condition', 'memoro-cli/system', 'single-page', false],
    ]);
    assert.deepEqual(jev.calls, []);
    assert.doesNotMatch(result.text, /critical:/u);
  });

  it('takes catalogue rows after the previous collection into the next daily file', async () => {
    const g = ground();
    const jev = signalJev();
    const dir = join(g.root, 'areas', 'memoro', 'conversation', 'suggestions');
    mkdirSync(dir, { recursive: true });
    const file = join(dir, 'catalog.jsonl');
    const rows = ['2026-12-14T04:00:00Z', '2026-12-14T05:30:00Z'].map((at, i) => ({
      at, file: `suggestion-${i}.md`, area: 'memoro/conversation', why: 'catalogued', ids: [i],
    }));
    const opts = { survey: survey([]), operations: { ok: true, json: { operations: [] } } };
    writeFileSync(file, `${JSON.stringify(rows[0])}\n`);
    const first = await collect(g, opts, { now: day('2026-12-14'), signalDeps: jev.deps });
    assert.deepEqual(readSignals(first).filter((s) => s.kind === 'suggestion').map((s) => s.key), ['suggestion-0.md']);
    appendFileSync(file, `${JSON.stringify(rows[1])}\n`);
    const next = await collect(g, opts, { now: day('2026-12-15'), signalDeps: jev.deps });
    const suggestions = readSignals(next).filter((s) => s.kind === 'suggestion');
    assert.deepEqual(suggestions.map((s) => [s.key, s.count, s.trend, s.area, s.critical]), [
      ['suggestion-1.md', 1, 'new', 'memoro/conversation', false],
    ]);
    const retry = await collect(g, opts, { now: day('2026-12-15'), signalDeps: jev.deps });
    assert.deepEqual(readSignals(retry).filter((s) => s.kind === 'suggestion'), suggestions);
    const later = await collect(g, opts, { now: day('2026-12-16'), signalDeps: jev.deps });
    assert.deepEqual(readSignals(later).filter((s) => s.kind === 'suggestion'), []);
    assert.equal(jev.calls.some((s) => s.kind === 'suggestion'), false);
  });
});

describe('the eye reads failure counts', () => {
  const codes = { ok: true, json: { ...EMPTY_CODES, codes: [
    { code: 'email', occurrences: 23, accounts: 4, sinceRelease: 'abcdef00-0000-4000-8000-000000000001' },
  ] } };
  const analytics = { ok: true, json: { ...EMPTY_ANALYTICS, http5xx: [
    { routeClass: 'mail.list', status: 503, code: 'UPSTREAM', count: 13 },
    { routeClass: 'mail.list', status: 500, code: 'none', count: 17 },
    { routeClass: 'assistant', status: 502, code: 'none', count: 5 },
  ], assistantNotDone: { ...EMPTY_ANALYTICS.assistantNotDone, outcomes: {
    ...EMPTY_ANALYTICS.assistantNotDone.outcomes, terminal_error: 24,
  }, unfoundedClaims: 3 } } };
  const signin = { ok: true, json: { ...EMPTY_SIGNIN, totals: {
    failuresByStageAndReason: { 'callback:invalid_state': 11, 'callback:missing_code': 6, 'activation:activation_failed': 2 },
    clientReportsByReason: { watchdog_timeout: 4 }, started: 98765, succeeded: 65432,
  } } };
  const options = { codes, analytics, signin };
  const readFailureSignals = (result) => readSignals(result).filter((row) => ['error-code', 'analytics'].includes(row.kind));
  const members = (result) => readFailureSignals(result).map(({ kind, key, count }) => [kind, key, count]);
  const expected = [
    ['error-code', 'email', 23],
    ['analytics', 'http_5xx:mail.list', 30], ['analytics', 'http_5xx:assistant', 5],
    ['analytics', 'assistant_not_done:terminal_error', 24], ['analytics', 'assistant_not_done:unfounded_claims', 3],
    ['analytics', 'signin:callback', 17], ['analytics', 'signin:activation', 2], ['analytics', 'signin:client', 4],
  ];

  it('renders the two sections, retains only failure counts and categorises their keys', async () => {
    const result = await collect(ground(), options, { signalDeps: signalJev().deps });
    assert.ok(result.calls.urls.includes('https://meetmemoro.app/admin/errors/codes?hours=24'));
    assert.ok(result.calls.urls.includes('https://meetmemoro.app/admin/analytics/counts?days=1'));
    assert.ok(result.calls.urls.includes('https://meetmemoro.app/admin/security/signin-funnel?days=1'));
    assert.match(result.text, /## AI-provider errors[\s\S]*## Error codes[\s\S]*## Failure analytics[\s\S]*## Health/u);
    assert.match(result.text, /\| `email` \| 23 \| 4 \| abcdef00-0000-4000-8000-000000000001 \|/u);
    assert.match(result.text, /\| mail.list \| 503 \| UPSTREAM \| 13 \|/u);
    assert.match(result.text, /\| mail.list \| 500 \| none \| 17 \|/u);
    assert.match(result.text, /\| terminal_error \| 24 \|/u);
    assert.match(result.text, /\| unfounded_claims \| 3 \|/u);
    assert.match(result.text, /\| callback \| 17 \|/u);
    assert.match(result.text, /\| client \| 4 \|/u);
    assert.deepEqual(members(result), expected);
    assert.ok(readFailureSignals(result).every((row) => row.trend === 'new' && !row.critical && row.area === 'memoro/conversation'));
    assert.doesNotMatch(JSON.stringify({ text: result.text, data: result.data, signals: result.data.signals.rows }), /98765|65432/u);
  });

  it('an unread route costs only its own reading, not the other tables or signals', async () => {
    const bad = { ok: false, error: 'fixture unavailable' };
    for (const failed of ['codes', 'analytics', 'signin']) {
      const result = await collect(ground(), { ...options, [failed]: bad });
      assert.match(result.text, /could not read: fixture unavailable/u);
      const state = parseState(result.text);
      assert.deepEqual([...state.windowCounts.keys()], ['codes', 'analytics', 'clientErrors', 'signin']
        .filter((key) => key !== failed && !(key === 'clientErrors' && failed === 'analytics')));
      const from = (row) => row[0] === 'error-code' ? 'codes' : row[1].startsWith('signin:') ? 'signin' : 'analytics';
      assert.deepEqual(members(result), expected.filter((row) => from(row) !== failed));
      assert.equal(result.data.errors.rows.length, 3);
      if (failed !== 'codes') assert.match(result.text, /\| `email` \| 23 \|/u);
      if (failed !== 'analytics') assert.match(result.text, /\| mail.list \| 503 \|/u);
      if (failed !== 'signin') assert.match(result.text, /\| callback \| 17 \|/u);
    }
  });

  it('compares daily totals against read windows in the preceding seven days, not cumulative deltas', async () => {
    const g = ground();
    const daily = (date, overrides) => collect(g, overrides, { now: day(date) });
    const withHttp = (n) => ({ ok: true, json: { ...EMPTY_ANALYTICS, http5xx: [
      { routeClass: 'mail.list', status: 503, code: 'UPSTREAM', count: n },
    ] } });
    // This older high count must not suppress the rise.
    await daily('2026-12-10', { analytics: withHttp(1000) });
    await daily('2026-12-12', { analytics: withHttp(12) });
    await daily('2026-12-13', {}); // read zero
    await daily('2026-12-14', { analytics: { ok: false, error: 'unread' } });
    await daily('2026-12-18', { analytics: withHttp(12) });
    const result = await daily('2026-12-19', options);
    const rows = readFailureSignals(result);
    const mail = rows.find((row) => row.key === 'http_5xx:mail.list');
    assert.deepEqual([mail.count, mail.increase, mail.trend, mail.critical], [30, 22, 'rising', true]);
    assert.deepEqual(rows.filter((row) => row.critical).map((row) => row.key), ['http_5xx:mail.list']);
    assert.equal(rows.find((row) => row.key === 'http_5xx:assistant').trend, 'standing');
    assert.equal(rows.find((row) => row.key === 'assistant_not_done:terminal_error').trend, 'rising');
  });

  it('renders and categorises client error rows without treating a pre-deploy answer as zero', async () => {
    const g = ground();
    const { clientErrors: _, ...oldAnswer } = EMPTY_ANALYTICS;
    const jev = signalJev();
    const daily = (date, json) => collect(g, { analytics: { ok: true, json } }, { now: day(date), signalDeps: jev.deps });
    const old = await daily('2026-12-17', oldAnswer);
    assert.match(old.text, /Client errors: _could not read: invalid counts response_/u);
    assert.ok(parseState(old.text).windowCounts.has('analytics'));
    assert.ok(!parseState(old.text).windowCounts.has('clientErrors'));
    const clientErrors = [
      { area: 'camera', step: 'deliver', errorName: 'Error', platform: 'ios', count: 25, message: 'private message' },
      { area: 'camera', step: 'deliver', errorName: 'Error', platform: 'android', count: 4 },
      { area: 'camera', step: 'deliver', errorName: 'TypeError', platform: 'ios', count: 2 },
    ];
    const read = await daily('2026-12-18', { ...EMPTY_ANALYTICS, clientErrors });
    const members = [
      ['client_error:camera:deliver:Error:ios', 25],
      ['client_error:camera:deliver:Error:android', 4],
      ['client_error:camera:deliver:TypeError:ios', 2],
    ];
    for (const { area, step, errorName, platform, count } of clientErrors) {
      assert.ok(read.text.includes(`| ${area} | ${step} | ${errorName} | ${platform} | ${count} |`));
    }
    const signals = readSignals(read).filter(row => row.kind === 'client-error');
    assert.deepEqual(signals.map(row => [row.key, row.count]), members);
    assert.ok(signals.every(row => row.trend === 'new' && !row.critical && row.area === 'memoro/conversation'));
    assert.deepEqual([...parseState(read.text).windowCounts.get('clientErrors')], members);
    assert.doesNotMatch(JSON.stringify({ text: read.text, data: read.data }), /private message/u);

    const zero = await daily('2026-12-19', EMPTY_ANALYTICS);
    assert.match(zero.text, /_no client errors in the window_/u);
    assert.deepEqual([...parseState(zero.text).windowCounts.get('clientErrors')], []);
    assert.deepEqual(readSignals(zero).filter(row => row.kind === 'client-error'), []);
    const rising = await daily('2026-12-20', { ...EMPTY_ANALYTICS, clientErrors });
    const signal = readSignals(rising).find(row => row.key === members[0][0]);
    assert.deepEqual([signal.kind, signal.trend, signal.increase, signal.critical], ['client-error', 'rising', 12.5, false]);
  });
});

it('collects advisory world evaluation faults alongside the existing memoro conditions', async () => {
  const g = ground();
  const header = ['deploy', 'sha', 'suite', 'case', 'held', 'runs', 'status', 'reason', 'at', 'pid'];
  const ids = ['newsletter-mention', 'document-mention', 'project-not-organisation', 'organisation-address', 'current-family-plan'];
  const resultRows = ids.map((id, i) => [
    '2026-08-29T04:50:00.000Z', DEPLOYED_SHA, 'world', id, i ? 3 : 1, 3,
    'finished', '', '2026-08-29T05:30:00.000Z', '',
  ]);
  mkdirSync(join(g.root, 'runner', 'log'), { recursive: true });
  writeFileSync(join(g.root, 'runner', 'log', 'evaluations.tsv'),
    [header, ...resultRows].map(row => row.join('\t')).join('\n') + '\n');
  const result = await collect(g);
  assert.deepEqual(result.data.signals.rows.filter(row => row.key.startsWith('evaluation')).map(row => [row.repo, row.kind, row.key]),
    [['memoro', 'condition', 'evaluation:world:newsletter-mention']]);
  assert.match(result.text, /evaluation:world:newsletter-mention/u);
});
