import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { run } from '../../src/mc/commands/notify.js';
import { readNotifications, sendNotification } from '../../src/mc/notify.js';

function fixture(t, answer) {
  const root = mkdtempSync(join(tmpdir(), 'mc-notify-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = { MC_HOME: root, MC_WORK_ROOT: root, HOME: root };
  const calls = [], cwd = join(root, 'martin');
  const rows = [{ id: 'old', name: 'mc notis', cwd, sessionId: 's0' }, { id: 'desk', name: 'mc martin', cwd, sessionId: 's1' }];
  let at = Date.parse('2026-12-27T18:00:00Z');
  const deps = { env, now: () => at, sleep: async (ms) => { at += ms; }, resolveTool: () => ({ ok: true, spec: { bin: 'claude' } }),
    agents: () => [...rows], result: () => answer,
    run: (bin, args) => {
      calls.push(args);
      if (args[0] === 'stop') rows.splice(rows.findIndex((row) => row.id === args[1]), 1);
      else rows.push({ id: 'new', name: 'mc notis', cwd, sessionId: 's2' });
      return { status: 0 };
    } };
  return { env, calls, deps };
}

test('a notification stops only the earlier notification session and records what Claude answered', async (t) => {
  const f = fixture(t, { pushSent: true });
  const url = 'https://example.test/release?tag=a';
  assert.equal((await sendNotification({ text: 'Klar', url }, f.deps)).sent, true);
  assert.deepEqual(f.calls[0], ['stop', 'old']);
  assert.equal(f.calls.length, 2);
  assert.ok(f.calls[1].at(-1).startsWith(`Klar\n\n${url}\n`), 'the link opens the session as it was given');
  assert.deepEqual(readNotifications(f.env).map((row) => [row.sent, row.session, row.url]), [[true, 'new', url]]);
});

test('a push Claude did not send is never recorded as sent', async (t) => {
  for (const answer of [{ pushSent: false }, null]) {
    const f = fixture(t, answer);
    assert.equal((await sendNotification({ text: 'Klar' }, f.deps)).sent, false);
    assert.equal(readNotifications(f.env)[0].sent, false);
  }
});

test('the interactive desk and a person may notify; an unattended desk and other sessions may not', async (t) => {
  const { env } = fixture(t, null);
  const sent = [];
  const call = (extra) => run(['Klar'], { env: { ...env, ...extra }, cwd: '/', stdout: { write() {} }, stderr: { write() {} },
    send: async (message) => { sent.push(message.text); return { sent: true }; } });
  assert.deepEqual([await call({ MC_ROLE: 'martin' }), await call({})], [0, 0]);
  assert.deepEqual([await call({ MC_ROLE: 'martin', MC_HEADLESS: '1' }), await call({ MC_ROLE: 'mend-session' }), await call({ CLAUDECODE: '1' })], [2, 2, 2]);
  assert.equal(sent.length, 2);
});
