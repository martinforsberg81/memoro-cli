/** The backup tests' two bare repositories and their modelled transport. */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { run as git } from '../../../src/mc/git.js';
import { fakeGitModel } from '../../_fake-git-default.mjs';

export const gitOk = (cwd, ...args) => {
  const result = git(cwd, args);
  if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
  return String(result.stdout).trim();
};

const g = gitOk;
const write = (path, body) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, body); };

/** fetch, push and ls-remote against the model's bare origin. `refuse` makes the next push fail with that reason. */
export function stateTransport(origin, model = fakeGitModel()) {
  const remote = () => model.repoByPath(origin);
  const at = (cwd) => { const { repo, worktree } = model.repoAt(cwd); return { repo, state: worktree ? repo.worktrees.get(worktree) : null }; };
  const transport = {
    refuse: null,
    onFetch: null,
    pushed: [],
    fetch({ cwd }) {
      transport.onFetch?.();
      const { repo } = at(cwd);
      const sha = remote().refs.get('refs/heads/main');
      if (!sha) { repo.refs.delete('refs/remotes/origin/main'); return { ok: true }; }
      model.copyObjects(remote(), repo, [sha]);
      repo.refs.set('refs/remotes/origin/main', sha);
      return { ok: true };
    },
    push({ cwd, refspecs, createOnly = false }) {
      if (transport.refuse) { const reason = transport.refuse; transport.refuse = null; return { ok: false, reason }; }
      const { repo, state } = at(cwd);
      for (const spec of refspecs) {
        const [source, target] = spec.replace(/^\+/u, '').split(':');
        if (createOnly && remote().refs.has(target)) return { ok: false, reason: 'archive ref already exists' };
        transport.pushed.push(target);
        if (!source) { remote().refs.delete(target); continue; }
        const sha = model.resolveRev(repo, state, source);
        model.copyObjects(repo, remote(), [sha]);
        remote().refs.set(target, sha);
      }
      return { ok: true };
    },
    lsRemote({ pattern }) {
      const star = pattern.endsWith('*');
      const tail = star ? pattern.slice(0, -1) : pattern;
      const matches = (ref) => star ? ref.startsWith(tail) || ref.includes(`/${tail}`) : ref === tail || ref.endsWith(`/${tail}`);
      return { ok: true, refs: new Map([...remote().refs].filter(([ref]) => matches(ref))) };
    },
  };
  return transport;
}

export function codeRepository(w, branches, { withOrigin = false } = {}) {
  const bare = join(w.env.MC_WORK_ROOT, 'repos', 'memoro.git');
  g(w.root, 'init', '-q', '--bare', bare);
  const work = join(w.root, 'memoro-work');
  g(w.root, 'init', '-q', '-b', 'main', work);
  g(work, 'remote', 'add', 'origin', bare);
  write(join(work, 'a.txt'), 'one\n');
  g(work, 'add', '-A');
  g(work, 'commit', '-q', '-m', 'first');
  g(work, 'push', '-q', 'origin', 'main');
  g(bare, 'update-ref', 'refs/remotes/origin/main', g(work, 'rev-parse', 'HEAD'));
  const shas = {};
  for (const [branch, file, body] of branches) {
    g(work, 'checkout', '-q', '-b', branch);
    write(join(work, file), body);
    g(work, 'add', '-A');
    g(work, 'commit', '-q', '-m', `work on ${branch}`);
    g(work, 'push', '-q', 'origin', branch);
    shas[branch] = g(work, 'rev-parse', 'HEAD');
    g(work, 'checkout', '-q', 'main');
  }
  if (withOrigin) {
    const upstream = join(w.root, 'upstream.git');
    g(w.root, 'init', '-q', '--bare', upstream);
    g(work, 'remote', 'add', 'upstream', upstream);
    g(work, 'push', '-q', 'upstream', 'main');
    g(bare, 'remote', 'add', 'origin', upstream);
  }
  return { bare, shas, work };
}

