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

/**
 * Commits of main made anew on the `production` head `onto`, each by itself; nothing
 * is pushed. Made from trees alone, so no checkout is touched. `{ ok, head, picked }`;
 * `wait` where git failed and the next step tries again; else `why` they do not apply.
 */
export function pickOnto({ path, onto, picks, git = runGit }) {
  const out = (...args) => { const r = git(path, args); return { ok: r.status === 0, status: r.status, text: String(r.stdout || '').trim(), error: String(r.stderr || '').trim().split('\n').at(-1) }; };
  let head = onto;
  const picked = [];
  for (const from of picks) {
    if (out('merge-base', '--is-ancestor', from, head).ok) continue;
    const message = out('log', '-1', '--format=%B', from);
    if (!message.ok) return { ok: false, wait: true, why: `${from.slice(0, 7)} cannot be read` };
    const tree = out('merge-tree', '--write-tree', `--merge-base=${from}^`, head, from);
    if (!tree.ok && tree.status !== 1) return { ok: false, wait: true, why: `git merge-tree failed: ${tree.error}` };
    if (!tree.ok) return { ok: false, why: `the repair ${from.slice(0, 7)} of the deploy does not apply to ${head.slice(0, 7)} without the rest of main` };
    const made = out('commit-tree', tree.text.split('\n')[0], '-p', head, '-m', `${message.text}\n\n(cherry picked from commit ${from})`);
    if (!made.ok) return { ok: false, wait: true, why: `git commit-tree failed: ${made.error}` };
    head = made.text;
    picked.push({ commit: head, from, files: ['the deploy'], message: message.text });
  }
  return { ok: true, head, picked };
}
