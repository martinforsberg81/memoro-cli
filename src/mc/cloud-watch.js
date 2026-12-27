/**
 * The runner's child for a session in the cloud: it starts the session, waits for its record to end, and answers the way
 * a `claude -p` child does, so every rule the runner has for a session's end holds for one that ran elsewhere.
 *
 * `claude --cloud` asks for a terminal, so it is started under `script`. Nothing here can stop the session itself: what
 * ends is its ticket, after which mc-server answers it nothing.
 */
import { spawn } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { takeBranch } from './cloud-door.js';
import { WATCHED_MS, endCloudSession, listCloudSessions, readCloudSession, updateCloudSession } from './cloud-registry.js';

/** A session that never opened its goal; one that has not been heard from; one that has gone on too long. */
export const OPEN_LIMIT_MS = 30 * 60_000;
export const SILENT_LIMIT_MS = 100 * 60_000;
export const TOTAL_LIMIT_MS = 6 * 3_600_000;
/** A session that has handed its goal on and then said nothing is finished, whether or not it ran `mc cloud end`. */
export const DONE_QUIET_MS = 5 * 60_000;
const POLL_MS = 5000;
const BEAT_MS = 60_000;
export const ENDED_ITSELF = 'the session ended itself';
/** No session came to work: it was not started, or it never reached this server. Says nothing about the goal. */
export const NOT_STARTED = 'cloud_not_started';

/** Why the wait is over at `now` (`{ status, reason }`), or null. `goal` is the goal as it stands (`{ stage, status }`), null when it cannot be read. */
export function watchEnd(record, now, goal = null) {
  if (!record) return { status: 1, reason: 'its record is gone' };
  if (record.state === 'ended') return { status: record.reason === ENDED_ITSELF ? 0 : 1, reason: record.reason };
  const created = Date.parse(record.created);
  if (record.state === 'waiting' && now - created > OPEN_LIMIT_MS) return { status: 1, reason: 'it never reached mc-server' };
  if (record.seen && goal && record.stage && (goal.stage !== record.stage || goal.status === 'Martin') && now - Date.parse(record.seen) > DONE_QUIET_MS) return { status: 0, reason: 'it handed the goal on and is quiet' };
  if (record.seen && now - Date.parse(record.seen) > SILENT_LIMIT_MS) return { status: 1, reason: `nothing was heard from it for ${SILENT_LIMIT_MS / 60_000} minutes` };
  if (now - created > TOTAL_LIMIT_MS) return { status: 1, reason: `it went on for more than ${TOTAL_LIMIT_MS / 3_600_000} hours` };
  return null;
}

const goalNow = (record) => { try { return JSON.parse(readFileSync(join(record.dir, 'GOAL.json'), 'utf8')); } catch { return null; } };

/**
 * Clears the way for a session on the goal: false while one in the cloud is still waited for, whatever the lane files say.
 * One whose child was killed is ended, and what it pushed is taken in.
 */
export async function settleCloudSessions(goal, { env = process.env, take = takeBranch, now = Date.now() } = {}) {
  const live = listCloudSessions(env).filter((one) => one.goal === goal && one.state !== 'ended');
  if (live.some((record) => now - Date.parse(record.watched) < WATCHED_MS)) return false;
  for (const record of live) {
    endCloudSession(record.id, 'nobody waited for it any more', env);
    await take(record, null);
  }
  return true;
}

/** Starts the session: `{ session, url }` or `{ error }`. The prompt is read by the shell from its file. */
export function startCloud({ bin = 'claude', cwd, promptPath, name, model, effort, environment, env = process.env, limitMs = 180_000, spawnFn = spawn }) {
  return new Promise((resolve) => {
    const { CLAUDECODE: _nested, ...clean } = env;
    const command = 'exec "$MC_CLAUDE" --cloud "$(cat "$MC_PROMPT_PATH")" --name "$MC_CLOUD_NAME" --model "$MC_CLOUD_MODEL" --effort "$MC_CLOUD_EFFORT" --permission-mode auto --settings "$MC_CLOUD_SETTINGS"';
    const child = spawnFn('script', ['-qefc', command, '/dev/null'], {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...clean, MC_CLAUDE: bin, MC_PROMPT_PATH: promptPath, MC_CLOUD_NAME: name, MC_CLOUD_MODEL: model, MC_CLOUD_EFFORT: effort || 'high',
        MC_CLOUD_SETTINGS: JSON.stringify({ remote: { defaultEnvironmentId: environment } }),
      },
    });
    let out = '';
    const take = (chunk) => { out += chunk; };
    child.stdout.on('data', take);
    child.stderr.on('data', take);
    const timer = setTimeout(() => child.kill('SIGKILL'), limitMs);
    child.on('error', (error) => { clearTimeout(timer); resolve({ error: error.message }); });
    child.on('close', () => {
      clearTimeout(timer);
      const session = /session_[A-Za-z0-9]+/u.exec(out)?.[0];
      const plain = out.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/gu, '').split(/\r?\n/u).map((line) => line.trim()).filter(Boolean);
      resolve(session ? { session, url: `https://claude.ai/code/${session}` } : { error: plain.slice(-3).join(' · ') || 'claude --cloud printed no session' });
    });
  });
}

export async function watchCloud({ id, promptPath, bin, name, model, effort, environment }, {
  env = process.env, start = startCloud, take = takeBranch, wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }), now = Date.now,
  write = (line) => process.stdout.write(`${JSON.stringify(line)}\n`), complain = (text) => process.stderr.write(`mc: ${text}\n`),
  onStop = (fn) => { process.once('SIGTERM', fn); process.once('SIGINT', fn); },
} = {}) {
  const record = readCloudSession(id, env);
  if (!record) { complain(`no cloud session ${id}`); return 1; }
  let stopped = false;
  onStop(() => { stopped = true; endCloudSession(id, 'the runner stopped waiting for it', env); });
  const started = await start({ bin, cwd: record.worktree, promptPath, name, model, effort, environment, env });
  rmSync(promptPath, { force: true });
  if (started.error) {
    endCloudSession(id, `not started: ${started.error}`, env);
    write({ type: 'system', subtype: NOT_STARTED, error: started.error });
    complain(`the cloud session was not started: ${started.error}`);
    return 1;
  }
  updateCloudSession(id, { cloud_session: started.session, url: started.url }, env);
  write({ type: 'system', subtype: 'cloud_started', session_id: started.session, url: started.url });
  let beat = 0;
  for (;;) {
    const live = readCloudSession(id, env);
    const end = stopped ? { status: 1, reason: 'the runner stopped waiting for it' } : watchEnd(live, now(), goalNow(record));
    if (!end && now() - beat >= BEAT_MS) { beat = now(); updateCloudSession(id, { watched: new Date(beat).toISOString() }, env); }
    if (!end) { await wait(POLL_MS); continue; }
    endCloudSession(id, end.reason, env);
    if (!live?.seen && !stopped) {
      write({ type: 'system', subtype: NOT_STARTED, error: end.reason });
      complain(`the cloud session was started and ${end.reason}`);
      return 1;
    }
    // What was pushed after its last command is the goal's too.
    const why = await take(live ?? record, null);
    if (why) complain(why);
    if (end.status) complain(`the cloud session ended: ${end.reason}`);
    write({
      type: 'result', subtype: end.status ? 'error_during_execution' : 'success', is_error: Boolean(end.status),
      num_turns: Math.max(1, live?.runs ?? 1), result: end.reason, session_id: started.session,
    });
    return end.status;
  }
}
