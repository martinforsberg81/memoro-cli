/**
 * memoro's `production`: the newest commit of main whose whole test is green
 * (docs/technical/mc-deploy.md). It only moves forward: the push is never
 * forced, so git refuses a commit that is not ahead of it. What `mc deploy`
 * trusts is the recorded green, not the branch, so a commit pushed there by
 * hand ships nothing.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { writeJsonAtomic } from './atomic-write.js';
import { fullRunVerdict } from './deploy-gate.js';
import { run as runGit } from './git.js';

export const PRODUCTION_BRANCH = 'production';
export const PRODUCTION_REPO = 'memoro';
export const NO_PULLS = 'mc: production takes no pull requests; it moves by itself to the newest green version — base this on main';

export const takesNoPulls = (repo, base) => repo === PRODUCTION_REPO && base === PRODUCTION_BRANCH;

const SCHEMA = 'mc-production-branch';

export const productionRecordPath = (root) => join(root, 'runner', 'production-branch.json');

/** `{ sha, seen }`: what origin's branch was last known to hold, and the green it was read against. */
export function readProductionRecord(root) {
  try {
    const record = JSON.parse(readFileSync(productionRecordPath(root), 'utf8'));
    return record?.schema === SCHEMA ? record : null;
  } catch {
    return null;
  }
}

/** Push `sha` to origin's `production`, forward only. */
export function pushProduction({ path, sha, git = runGit }) {
  const pushed = git(path, ['push', 'origin', `${sha}:refs/heads/${PRODUCTION_BRANCH}`]);
  if (pushed.status === 0) return { ok: true };
  const why = String(pushed.stderr || '').split('\n').map((line) => line.trim()).filter(Boolean);
  return { ok: false, why: why.find((line) => /rejected|fatal|error/iu.test(line)) || why.at(-1) || `git push exited ${pushed.status}` };
}

const said = (answer) => (answer.status === 0 ? String(answer.stdout || '').trim() : null);

/**
 * Move `production` to the newest commit on main with a recorded green.
 * `runs` is the history the whole tests wrote; `held` is true while a version
 * is being prepared or deployed, when the branch the deploy script runs on
 * stays where it is. Nothing is measured here: a push that fails leaves the
 * record as it was, and the next pass pushes the same green again.
 * `{ step: 'none' | 'held' | 'failed' | 'moved', sha, why }`.
 */
export function moveProduction({ path, root, runs = [], held = () => false, git = runGit }) {
  // A run of a release branch carries its `ref`; only main's count here.
  const green = runs.filter((run) => !run.ref && run.commit && fullRunVerdict(runs, run.commit).state === 'green').at(-1);
  if (!green) return { step: 'none' };
  const seen = `${green.commit} ${green.at}`;
  const record = readProductionRecord(root);
  if (record?.seen === seen) return { step: 'none', sha: record.sha };
  if (held()) return { step: 'held' };
  const fetched = git(path, ['fetch', '--quiet', '--prune', 'origin']);
  if (fetched.status !== 0) return { step: 'failed', why: 'git fetch origin failed' };
  const chain = (said(git(path, ['rev-list', '--first-parent', '--max-count=1000', 'origin/main'])) || '').split('\n').filter(Boolean);
  const sha = chain.find((commit) => fullRunVerdict(runs, commit).state === 'green') || null;
  const current = said(git(path, ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${PRODUCTION_BRANCH}`]));
  const behind = Boolean(sha && current) && git(path, ['merge-base', '--is-ancestor', sha, current]).status === 0;
  const settle = (holds) => writeJsonAtomic(productionRecordPath(root), { schema: SCHEMA, sha: holds, seen }, { mode: 0o600 });
  if (!sha || behind) {
    settle(current);
    return { step: 'none', sha: current };
  }
  const pushed = pushProduction({ path, sha, git });
  if (!pushed.ok) return { step: 'failed', sha, why: pushed.why };
  settle(sha);
  return { step: 'moved', sha };
}
