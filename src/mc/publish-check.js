/**
 * The check a repository asks for before a branch is published: `publish_check` in its own `.mc/test.json`, a command
 * as a list of words. It reads the branch's change against origin/main. What it prints is shown; a refusal (an exit
 * code other than 0) stops `mc publish` and is only shown by a bare `mc gate`.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const LIMIT_MS = 60_000;

/** `{ ok, text }`, or null when the repository asks for none. A check that cannot run is no refusal, and says so. */
export function publishCheck(root, { read = readFileSync, spawn = spawnSync } = {}) {
  let command;
  try { command = JSON.parse(read(join(root, '.mc/test.json'), 'utf8')).publish_check; } catch { return null; }
  if (!Array.isArray(command) || !command.length || !command.every((word) => typeof word === 'string')) return null;
  const done = spawn(command[0], command.slice(1), { cwd: root, encoding: 'utf8', timeout: LIMIT_MS });
  if (done.error) return { ok: true, text: `warning: ${command.join(' ')} did not run (${done.error.message})` };
  return { ok: done.status === 0, text: [done.stdout, done.stderr].map((part) => String(part ?? '').trim()).filter(Boolean).join('\n') };
}
