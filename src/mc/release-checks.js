/**
 * A release's own checks (memoro's `tests/release-checks/`): the files in the
 * released tree are run in its rehearsal, after the standing checks. One that
 * was green there and has shipped leaves main through a pull request. Until it
 * has left, `rehearsal.json` keeps it recorded, so it is not run again:
 *
 *   release_checks: { branch, files: [{ path, blob }] }
 *
 * The blob is what was green: a file changed since is another check, which runs
 * and is not removed. Nothing here changes a deploy's outcome or exit code.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { run } from '../lib/git-process.js';
import { openBranchPr } from './deploy-branch.js';
import { readRehearsal, updateRehearsal } from './rehearsal.js';

const short = (sha) => String(sha || '').slice(0, 7);

const blobAt = (git, cwd, rev, path) => git(cwd, ['rev-parse', '--verify', '--quiet', `${rev}:${path}`]);

/** The recorded files that `sha` still holds as they were green: its rehearsal does not run them. */
export function recordedGreen({ root, sha, path, git }) {
  return (readRehearsal(root).release_checks?.files || [])
    .filter((file) => blobAt(git, path, sha, file.path) === file.blob)
    .map((file) => file.path);
}

/** One commit on `base` that removes `files`, built in an index of its own: no checkout is touched. */
function removalCommit({ worktree, base, files, sha, env }) {
  const scratch = mkdtempSync(join(tmpdir(), 'mc-release-checks-'));
  const at = (args) => {
    const result = run(worktree, args, { env: { ...env, GIT_INDEX_FILE: join(scratch, 'index') } });
    if (result.status !== 0) throw new Error(`git ${args[0]} failed: ${String(result.stderr || result.error?.message || '').trim()}`);
    return String(result.stdout).trim();
  };
  try {
    at(['read-tree', base]);
    at(['rm', '--cached', '-f', '-q', '--', ...files.map((file) => file.path)]);
    const message = [
      `Remove the release checks that shipped with ${short(sha)}`,
      '',
      'Each was green in the rehearsal of a release that has shipped:',
      '',
      ...files.map((file) => `- ${file.path}`),
    ].join('\n');
    return at(['commit-tree', at(['write-tree']), '-p', base, '-m', message]);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/**
 * After a release has shipped: the files green in its rehearsal (`green`), and
 * those an earlier release left in main, are removed through one pull request.
 * An open one is reused; one never opened, or closed, is opened again.
 */
export async function removeShippedChecks({
  root, worktree, sha, green = [], repo, env, git, gh, merge, stdout, stderr, now = () => Date.now(), lock, readRecord = () => readRehearsal(root).release_checks,
  keepRecord = next => updateRehearsal(root, current => ({ ...current, release_checks: next }), { lock }),
}) {
  try {
    const record = await readRecord();
    const shipped = green.map((path) => ({ path, blob: blobAt(git, worktree, sha, path) })).filter((file) => file.blob);
    const files = [...new Map([...(record?.files || []), ...shipped].map((file) => [file.path, file])).values()];
    if (!files.length) return;
    // Recorded first: whatever fails below, they are not run again and the next release retries.
    await keepRecord({ branch: record?.branch || null, files });

    if (git(worktree, ['fetch', '--quiet', 'origin', 'main']) === null) throw new Error('origin/main could not be fetched');
    const base = git(worktree, ['rev-parse', '--verify', 'origin/main']);
    const standing = files.filter((file) => blobAt(git, worktree, base, file.path) === file.blob);
    // A file in neither main nor what shipped has left; one not yet merged back to main stays recorded.
    const recorded = files.filter((file) => standing.includes(file) || blobAt(git, worktree, sha, file.path) === file.blob);
    if (!standing.length) {
      await keepRecord(recorded.length ? { branch: record?.branch || null, files: recorded } : null);
      return;
    }

    let branch = record?.branch || null;
    if (branch) {
      const found = gh(['pr', 'list', '--state', 'all', '--base', 'main', '--head', branch, '--json', 'url,state']);
      if (!found.ok) throw new Error(`the removal on ${branch} could not be read: ${found.text}`);
      const prs = JSON.parse(found.stdout);
      // A closed or merged removal is spent; a branch that never got one is kept.
      if (prs.length && !prs.some((pr) => pr.state === 'OPEN')) branch = null;
    }
    let covered = false;
    if (branch && git(worktree, ['fetch', '--quiet', 'origin', branch]) !== null) {
      const removed = (git(worktree, ['diff', '--name-only', '--diff-filter=D', `${base}...FETCH_HEAD`]) || '').split('\n');
      covered = standing.every((file) => removed.includes(file.path));
    }
    branch ||= `release-checks/${short(sha)}-${Math.floor(now() / 1000).toString(36)}`;
    await keepRecord({ branch, files: recorded });
    if (!covered) {
      const commit = removalCommit({ worktree, base, files: standing, sha, env });
      // The branch is mc's own: it is written anew on today's main.
      if (git(worktree, ['push', '--quiet', '--force-with-lease', 'origin', `${commit}:refs/heads/${branch}`]) === null) {
        throw new Error(`${branch} could not be pushed`);
      }
    }
    const pr = await openBranchPr({
      worktree, branch, short: short(sha), repo, git, gh, merge, stdout, stderr, recover: true,
    });

    const one = standing.length === 1;
    const what = `${standing.length} release check${one ? '' : 's'}`;
    const thisRelease = standing.every((file) => green.includes(file.path));
    const said = thisRelease
      ? `${what} ${one ? 'was' : 'were'} green and shipped with ${short(sha)}`
      : `${what} shipped green and ${one ? 'is' : 'are'} still in main`;
    const its = one ? 'its' : 'their';
    if (!pr.number) stderr.write(`mc: ${said} — ${its} removal was not opened (${pr.error}); the next shipped release opens it\n`);
    else {
      stdout.write(`mc: ${said} — ${its} removal is opened as ${pr.ref || `${repo}#${pr.number}`}\n`);
      if (!pr.queued) stderr.write(`mc: the removal of ${its} file${one ? '' : 's'} is not queued (${pr.error})\n`);
    }
  } catch (error) {
    stderr.write(`mc: the removal of shipped release checks was not opened — ${error.message}; the next shipped release opens it\n`);
  }
}
