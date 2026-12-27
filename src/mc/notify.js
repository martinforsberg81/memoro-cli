#!/usr/bin/env node
/**
 * A notification to Martin's phone, through the Claude app. Only a running Claude session with Remote Control
 * can send one, so each message is a short session of its own: it waits until Claude no longer counts it as
 * attended, calls PushNotification once and ends its turn. The text and its link open the session, so a tap on
 * the notification leads to the link itself, never to a model's copy of it.
 * `pushSent` is that Claude asked for the push. Whether the phone showed it cannot be read from here.
 */
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

import { resolveLaunch } from '../adapters/index.js';
import { readAgents } from './claude-background.js';
import { workRoot } from './paths.js';
import { terminalEnvironment } from './session-entrance.js';

const WORKER = fileURLToPath(import.meta.url);
const NAME = 'mc notis';
/** Claude refuses a push while the session had input in the last minute (measured 2026-12-27: refused at 30 s, sent at 75 s). */
const QUIET_S = 75;
export const TEXT_LIMIT = 180;
const WAIT_MS = 4 * 60_000;

export const notificationsPath = (env = process.env) => join(workRoot(env), 'runner', 'log', 'notifications.jsonl');

export function readNotifications(env = process.env) {
  if (!existsSync(notificationsPath(env))) return [];
  return readFileSync(notificationsPath(env), 'utf8').split('\n').filter(Boolean).map((row) => JSON.parse(row));
}

export function notificationPrompt(text, url) {
  return [text, ...(url ? ['', url] : []), '', '---',
    `This session only delivers the line above to the phone. Run \`sleep ${QUIET_S}\` once with Bash in the foreground.`,
    `Then load PushNotification with ToolSearch and call it once with exactly this message: ${JSON.stringify(text)}`,
    'If it says the notification was not sent because the terminal is active, sleep and call it once more.',
    'Then answer with the one word Klart. Read nothing and do nothing else.'].join('\n');
}

/** What the tool answered, from the session's own transcript; null while it has not. */
export function pushResult(sessionId, env = process.env) {
  const root = join(env.CLAUDE_CONFIG_DIR || join(env.HOME || homedir(), '.claude'), 'projects');
  const file = existsSync(root) && readdirSync(root).map((dir) => join(root, dir, `${sessionId}.jsonl`)).find((path) => existsSync(path));
  if (!file) return null;
  const rows = readFileSync(file, 'utf8').split('\n').flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } });
  return rows.map((row) => row.toolUseResult).filter((result) => typeof result?.pushSent === 'boolean').at(-1) || null;
}

/** Sends one message and waits for Claude's answer. The earlier notification sessions are stopped first. */
export async function sendNotification({ text, url = null }, { env = process.env, run = spawnSync, resolveTool = resolveLaunch,
  agents = readAgents, result = pushResult, sleep = delay, now = Date.now } = {}) {
  const record = (outcome) => {
    const row = { at: new Date(now()).toISOString(), text, ...(url ? { url } : {}), ...outcome };
    mkdirSync(dirname(notificationsPath(env)), { recursive: true });
    appendFileSync(notificationsPath(env), `${JSON.stringify(row)}\n`);
    return row;
  };
  try {
    const launch = resolveTool('claude-code');
    if (!launch.ok) return record({ sent: false, why: launch.reason });
    const cwd = join(workRoot(env), 'martin');
    const options = { cwd, env: terminalEnvironment(env), encoding: 'utf8' };
    const mine = () => agents(launch, { env, run }).filter((row) => row.name === NAME && row.cwd === cwd);
    const earlier = mine();
    for (const row of earlier) run(launch.spec.bin, ['stop', row.id], options);
    const started = run(launch.spec.bin, ['--bg', '--name', NAME, '--remote-control', NAME, '--model', 'haiku',
      '--tools', 'Bash,ToolSearch,PushNotification', '--allowedTools', `Bash(sleep ${QUIET_S}),ToolSearch,PushNotification`,
      '--settings', JSON.stringify({ agentPushNotifEnabled: true, env: { MC_ROLE: 'notify', MC_HEADLESS: '1' } }),
      '--', notificationPrompt(text, url)], options);
    if (started.error || started.status !== 0) {
      return record({ sent: false, why: `Claude did not start: ${String(started.stderr || started.error?.message || '').trim().split('\n').at(-1)}` });
    }
    const until = now() + WAIT_MS;
    let session = null, answer = null;
    while (now() < until) {
      await sleep(3000);
      session ??= mine().find((row) => !earlier.some((old) => old.id === row.id)) || null;
      if (session) answer = result(session.sessionId, env) || answer;
      if (answer?.pushSent) return record({ sent: true, session: session.id });
    }
    return record({ sent: false, why: answer ? 'Claude did not send the push' : 'the session never answered', ...(session ? { session: session.id } : {}) });
  } catch (error) { return record({ sent: false, why: error.message }); }
}

/** The caller goes on at once: a release or a runner tick never waits for the phone. */
export function notifyDetached({ text, url = null }, { env = process.env, start = spawn } = {}) {
  const child = start(process.execPath, [WORKER, JSON.stringify({ text, url })], { cwd: workRoot(env), env, detached: true, stdio: 'ignore' });
  child.on?.('error', () => {});
  child.unref?.();
}

if (process.argv[1] && realpathSync(process.argv[1]) === WORKER) await sendNotification(JSON.parse(process.argv[2]));
