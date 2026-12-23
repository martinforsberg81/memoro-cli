/**
 * The rehearsal's real reach to staging (`rehearsal.js` names the operations):
 * memoro's own scripts, run in mc's deploy worktree. memoro knows what staging
 * is made of; mc knows which commit stands there. `deploy` is memoro's own
 * `npm run deploy` with staging as its target; everything else is a verb of
 * `scripts/staging/rehearsal.mjs`, which prints `result: <json>`.
 *
 * The worktree is taken (the deploy worktree's holder) at the first operation,
 * stands on the rehearsed commit except while the live commit is deployed, and
 * is put back on the branch it had by `close()`.
 */

import { spawn } from 'node:child_process';
import { dirname } from 'node:path';

import { deployWorktreePath, STAMP_FILES, takeHolder } from './deploy-worktree.js';
import { tryGit } from './git.js';

export const SCRIPT = 'scripts/staging/rehearsal.mjs';
const KEEP = 256 * 1024;

/** `command args` in `cwd`, its output passed on and its tail kept. The child is its own group, ended with `signal`. */
export function runDefault(command, args, { cwd, env, onOutput = () => {}, signal = null, onSpawn = null }) {
  return new Promise((resolve) => {
    let out = '';
    const keep = (chunk) => { out = (out + chunk).slice(-KEEP); onOutput(chunk); };
    let child;
    try { child = spawn(command, args, { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] }); }
    catch (error) { resolve({ status: null, out: error.message }); return; }
    const end = () => { try { process.kill(-child.pid, 'SIGTERM'); } catch { /* gone */ } };
    signal?.addEventListener('abort', end, { once: true });
    if (child.pid) onSpawn?.(child.pid);
    child.stdout.on('data', (data) => keep(data.toString()));
    child.stderr.on('data', (data) => keep(data.toString()));
    child.on('error', (error) => resolve({ status: null, out: `${out}${error.message}` }));
    child.on('close', (status) => { signal?.removeEventListener('abort', end); resolve({ status, out }); });
  });
}

const plain = (text) => String(text || '').replace(/\u001b\[[0-9;]*m/gu, '');

/** What the deploy script printed about its own failure, as the rehearsal reads it. */
export function readStagingDeploy({ status, out }) {
  if (status === 0) return { ok: true };
  const lines = plain(out).split('\n').map((line) => line.trim());
  const step = lines.map((line) => /^▸\s+(.+)$/u.exec(line)?.[1]).filter(Boolean).at(-1) || 'deploy script';
  const failed = lines.lastIndexOf('✗ Deploy failed');
  const failure = failed < 0 ? '' : lines.slice(failed + 1).find(Boolean) || '';
  const cause = lines.map((line) => /^Cause\s+(.+)$/u.exec(line)?.[1]).filter(Boolean).at(-1) || '';
  const migration = lines.map((line) => /^Migration failed: (\S+)$/u.exec(line)?.[1]).filter(Boolean).at(-1) || null;
  // The script says which failures are the network's or were stopped from outside; no verdict at all is one too.
  const provider = status === null || /a network fault, not the build|stopped from outside/u.test(cause);
  const reason = (cause.split(' — ')[0] || failure || lines.filter(Boolean).at(-1) || `exit ${status}`).slice(0, 300);
  return { ok: false, provider, step, reason, migration };
}

/**
 * The verdict lines of `rehearsal-checks`, as one reason; green, with the
 * release check files it names as green. Only a file under
 * `tests/release-checks/` is taken: what is named here is removed once shipped.
 */
export function readChecks({ status, out }) {
  if (status === 0) {
    const green = plain(out).split('\n').map((line) => /^green release check: (tests\/release-checks\/[\w.-]+\.mjs)$/u.exec(line.trim())?.[1]).filter(Boolean);
    return { state: 'green', ...(green.length ? { green } : {}) };
  }
  const verdicts = plain(out).split('\n').map((line) => /^verdict: (.+?) (failed|could not run) — (.+)$/u.exec(line.trim())).filter(Boolean);
  const words = (kind) => verdicts.filter((found) => found[2] === kind).map((found) => `${found[1]} (${found[3]})`).join(', ');
  if (status === 1 && words('failed')) return { state: 'red', reason: words('failed') };
  return { state: 'could-not-run', reason: words('could not run') || `the checks ended with exit ${status ?? 'unknown'} and no verdict` };
}

export function stagingOps({
  sha, branch = null, source, env = process.env, say = () => {}, signal = null, onSpawn = null,
  git = tryGit, run = runDefault, take = takeHolder, output = (chunk) => process.stdout.write(chunk),
}) {
  const worktree = deployWorktreePath(env);
  let release = null;
  let origin = null;

  async function open() {
    if (release) return;
    const taken = await take({ env, verb: 'rehearsal', say, signal });
    if (!taken.ok) throw new Error(taken.reason);
    release = taken.release;
    if (git(worktree, ['rev-parse', '--show-toplevel']) !== worktree) {
      if (git(source || dirname(worktree), ['worktree', 'add', '--detach', worktree, sha]) === null) throw new Error(`the deploy worktree ${worktree} could not be made`);
    }
    origin = git(worktree, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
  }

  /** The stamps a deploy script leaves are its own output; anything else modified is not ours to discard. */
  function unstamp() {
    for (const file of STAMP_FILES) git(worktree, ['checkout', '--', file]);
    const dirty = git(worktree, ['status', '--porcelain', '--untracked-files=no']);
    if (dirty === null || dirty.trim()) throw new Error(`${worktree} has modified tracked files`);
  }

  async function place(commit) {
    await open();
    if (git(worktree, ['rev-parse', 'HEAD']) === git(worktree, ['rev-parse', `${commit}^{commit}`])) return;
    unstamp();
    if (git(worktree, ['switch', '--detach', commit]) === null) throw new Error(`the deploy worktree could not be placed at ${String(commit).slice(0, 7)}`);
  }

  const exec = (command, args, extra = {}) => run(command, args, {
    cwd: worktree, env: { ...env, ...extra }, onOutput: output, signal, onSpawn,
  });

  async function verb(name, { at = sha, args = [] } = {}) {
    await place(at);
    const { status, out } = await exec('node', [SCRIPT, name, ...args]);
    const line = plain(out).split('\n').findLast((row) => row.startsWith('result: '));
    if (status !== 0) throw new Error(`${SCRIPT} ${name} failed (exit ${status ?? 'unknown'}): ${plain(out).trim().split('\n').at(-1) || 'no output'}`);
    return line ? JSON.parse(line.slice('result: '.length)) : null;
  }

  return {
    supports: async (commit) => { await open(); return git(worktree, ['cat-file', '-e', `${commit}:${SCRIPT}`]) !== null; },
    state: () => verb('state'),
    pause: () => verb('pause'),
    purge: () => verb('purge'),
    resume: () => verb('resume'),
    restore: (databases) => verb('restore', { args: [JSON.stringify(databases)] }),
    bookmarks: () => verb('bookmarks'),
    migrate: (migrations) => verb('migrate', { args: [JSON.stringify(migrations)] }),
    rebuild: (live) => verb('rebuild', { at: live }),
    async deploy(commit, { pinsOut } = {}) {
      await place(commit);
      const result = await exec('npm', ['run', 'deploy'], {
        MEMORO_DEPLOY_TARGET: 'staging', ...(pinsOut ? { MEMORO_DEPLOY_PINS_OUT: pinsOut } : {}),
      });
      return readStagingDeploy(result);
    },
    async check({ known = [], skip = [] } = {}) {
      await place(sha);
      return readChecks(await exec('node', [SCRIPT, 'check'], {
        REHEARSAL_KNOWN_SCHEDULE_ERRORS: JSON.stringify(known), REHEARSAL_GREEN_CHECKS: JSON.stringify(skip),
      }));
    },
    async close() {
      if (!release) return;
      try {
        unstamp();
        if (branch || origin) git(worktree, ['switch', branch || origin]);
      } finally {
        release();
        release = null;
      }
    },
  };
}
