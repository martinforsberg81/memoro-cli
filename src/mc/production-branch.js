/**
 * memoro's `production`: the branch a move takes main's newest commit to, and
 * that its repairs land on (docs/technical/mc-deploy.md). It only moves
 * forward: the push is never forced, so git refuses a commit that is not ahead
 * of it.
 */
import { run as runGit } from './git.js';
import { PRODUCTION_BRANCH } from './production-name.js';

/** Push `sha` to origin's `production`, forward only. */
export function pushProduction({ path, sha, git = runGit }) {
  const pushed = git(path, ['push', 'origin', `${sha}:refs/heads/${PRODUCTION_BRANCH}`]);
  if (pushed.status === 0) return { ok: true };
  const why = String(pushed.stderr || '').split('\n').map((line) => line.trim()).filter(Boolean);
  return { ok: false, why: why.find((line) => /rejected|fatal|error/iu.test(line)) || why.at(-1) || `git push exited ${pushed.status}` };
}
