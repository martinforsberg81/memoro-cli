/**
 * `mc backup restore`: the backup taken into mc on another machine.
 *
 * The guarantees under test: what `mc backup` sent comes back byte for byte
 * under another home, and nothing else is written (no runtime file: the runner
 * starts clean); a goal's documents recorded under the first home are read
 * under the second while the records keep their recorded paths; the reading
 * answers and counts the records that name the first home; an unpublished
 * branch reaches its code repository; a machine that already holds mc state is
 * refused with nothing written, and `--replace` moves that state aside whole
 * before the restore.
 *
 * Git is the repository model (tests/_fake-git-default.mjs); the network is
 * the seam below, which moves objects and refs between the model's
 * repositories as fetch and push would. The real restore from a bare
 * repository is in Part 1's probe (the goal's LOG.md).
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { it } from 'node:test';

import { run as git } from '../../src/mc/git.js';
import { runBackup } from '../../src/mc/backup.js';
import { dayTime } from '../../src/mc/backup-status.js';
import { run as backupCommand } from '../../src/mc/commands/backup.js';
import { run as goalCommand } from '../../src/mc/commands/goal.js';
import { fakeGitModel } from '../_fake-git-default.mjs';
import { goalJsonV2 } from './_helpers/goal-file.js';

const model = fakeGitModel();
const NOW = () => new Date('2026-12-11T12:00:00Z');
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1, 0xff, 0xfe]);

const g = (cwd, ...args) => {
  const result = git(cwd, args);
  if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
  return String(result.stdout).trim();
};
const write = (path, body) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, body); };

/** Every file under `dir`, relative path → bytes; `skip` leaves out paths under the prefixes it names. */
function files(dir, skip = []) {
  const found = new Map();
  const walk = (at) => {
    let names = [];
    try { names = readdirSync(at, { withFileTypes: true }); } catch { return; }
    for (const entry of names) {
      const path = join(at, entry.name);
      const rel = relative(dir, path);
      if (skip.some((prefix) => rel === prefix || rel.startsWith(`${prefix}/`))) continue;
      if (entry.isDirectory()) walk(path); else found.set(rel, readFileSync(path));
    }
  };
  walk(dir);
  return found;
}

const envOf = (home) => ({ HOME: home, MC_HOME: join(home, '.memoro', 'mc'), MC_WORK_ROOT: join(home, 'mc'), PATH: process.env.PATH });

/** The records of the first home, relative to it; three of them name a path under it. */
function records(home) {
  return {
    'mc/programs/p1/README.md': '# P1\n',
    'mc/programs/p1/designs/flow.png': PNG,
    'mc/programs/p1/goals/g1/GOAL.json': goalJsonV2({
      documents: [
        { label: 'The programme', path: `${home}/mc/programs/p1/README.md` },
        { label: 'The design', path: 'memoro-cli/docs/technical/mc-goals.md' },
      ],
    }),
    'mc/programs/p1/goals/g1/LOG.md': `## 2026-12-10\nRead ${home}/mc/programs/p1/README.md.\n`,
    'mc/martin/items/0a1b2c3d4e5f60718293a4b5/item.json': `${JSON.stringify({
      schema: 'mc-desk-item', version: 1, id: '0a1b2c3d4e5f60718293a4b5', kind: 'main-red', reference: 'main-red:memoro/x',
      source_at: '2026-12-07T05:44:31.841Z', opened_at: '2026-12-07T07:31:26.463Z', state: 'closed', sort: null, reversible: null, due_at: null,
      outcome: { by: 'source', at: '2026-12-07T07:37:05.697Z', summary: `See ${home}/mc/martin/lessons/one.md` },
    }, null, 2)}\n`,
    'mc/martin/lessons/one.md': 'A lesson.\n',
    'mc/queue.md': 'the queue\n',
    '.memoro/mc/jev/ledger.jsonl': '',
  };
}

/** The repository path a record of a home is sent to. */
const repoPathOf = (rel) => (rel.startsWith('.memoro/mc/') ? `memoro-mc/${rel.slice('.memoro/mc/'.length)}` : rel);

/**
 * Two homes under one root: the first holds the records, a runtime file and
 * a code repository with a branch on no remote, and has been backed up to a
 * bare mc-state origin; the second holds only its own code repository.
 */
function world(t) {
  const root = mkdtempSync(join(tmpdir(), 'mc-restore-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const first = join(root, 'first', 'home');
  const second = join(root, 'second', 'home');
  const sent = records(first);
  for (const [rel, body] of Object.entries(sent)) write(join(first, rel), body);
  write(join(first, 'mc/runner/runner.json'), '{"pid":1}\n');

  // The first home's code repository: `main` on its origin, `feature` on no remote.
  const bare = join(first, 'mc/repos/memoro.git');
  g(root, 'init', '-q', '--bare', bare);
  const work = join(root, 'memoro-work');
  g(root, 'init', '-q', '-b', 'main', work);
  g(work, 'remote', 'add', 'origin', bare);
  write(join(work, 'a.txt'), 'one\n');
  g(work, 'add', '-A');
  g(work, 'commit', '-q', '-m', 'first');
  g(work, 'push', '-q', 'origin', 'main');
  g(bare, 'update-ref', 'refs/remotes/origin/main', g(work, 'rev-parse', 'HEAD'));
  g(work, 'checkout', '-q', '-b', 'feature');
  write(join(work, 'b.txt'), 'two\n');
  g(work, 'add', '-A');
  g(work, 'commit', '-q', '-m', 'work on feature');
  g(work, 'push', '-q', 'origin', 'feature');
  const feature = g(work, 'rev-parse', 'HEAD');

  const origin = join(root, 'mc-state.git');
  g(root, 'init', '-q', '--bare', origin);
  const backedUp = runBackup({ env: envOf(first), transport: seam(origin), remote: origin, now: NOW, print: () => {}, warn: () => {} });
  assert.equal(backedUp, 0, 'the backup of the first home did not push');
  const main = model.repoByPath(origin).refs.get('refs/heads/main');
  assert.equal(model.repoByPath(origin).refs.get('refs/unpublished/memoro/feature'), feature);

  // The second home's code repository, without the branch.
  g(root, 'init', '-q', '--bare', join(second, 'mc/repos/memoro.git'));
  return { root, first, second, sent, origin, main, feature, transport: seam(origin) };
}

/** fetch and push against the model's bare origin, as the network would move them. */
function seam(origin) {
  const remote = () => model.repoByPath(origin);
  const at = (cwd) => { const { repo, worktree } = model.repoAt(cwd); return { repo, state: worktree ? repo.worktrees.get(worktree) : null }; };
  return {
    fetch({ cwd }) {
      const { repo } = at(cwd);
      const sha = remote().refs.get('refs/heads/main');
      if (!sha) { repo.refs.delete('refs/remotes/origin/main'); return { ok: true }; }
      model.copyObjects(remote(), repo, [sha]);
      repo.refs.set('refs/remotes/origin/main', sha);
      return { ok: true };
    },
    push({ cwd, refspecs }) {
      const { repo, state } = at(cwd);
      for (const spec of refspecs) {
        const [source, target] = spec.replace(/^\+/u, '').split(':');
        if (!source) { remote().refs.delete(target); continue; }
        const sha = model.resolveRev(repo, state, source);
        model.copyObjects(repo, remote(), [sha]);
        remote().refs.set(target, sha);
      }
      return { ok: true };
    },
    lsRemote({ pattern }) {
      const prefix = pattern.replace(/\*$/u, '');
      return { ok: true, refs: new Map([...remote().refs].filter(([ref]) => ref.startsWith(prefix))) };
    },
    // `mc backup restore`'s fetch: main to refs/state/main, the unpublished branches as they are.
    fetchState({ cwd, source }) {
      const from = model.repoByPath(source);
      const main = from?.refs.get('refs/heads/main');
      if (!main) return { ok: false, reason: "couldn't find remote ref refs/heads/main" };
      const { repo } = at(cwd);
      const refs = [...from.refs].filter(([ref]) => ref.startsWith('refs/unpublished/'));
      model.copyObjects(from, repo, [main, ...refs.map(([, sha]) => sha)]);
      repo.refs.set('refs/state/main', main);
      for (const [ref, sha] of refs) repo.refs.set(ref, sha);
      return { ok: true };
    },
  };
}

async function restore(w, home, argv = []) {
  let out = '';
  let err = '';
  const code = await backupCommand(['restore', '--from', w.origin, ...argv], {
    env: envOf(home), restoreTransport: w.transport, now: NOW,
    stdout: { write: (text) => { out += text; return true; } }, stderr: { write: (text) => { err += text; return true; } },
  });
  return { code, lines: out.split('\n').filter(Boolean), warnings: err.split('\n').filter(Boolean) };
}

const restoredLine = (w) => `mc backup restore: ${Object.keys(w.sent).length} files from ${w.main.slice(0, 7)} (${dayTime(g(w.origin, 'log', '-1', '--format=%cI', w.main))})`
  + ` — programmes, goals, horizons and items read; 3 records name paths under ${w.first}, read under ${w.second}`;

/** Each record sent, under the second home, is the first home's byte for byte. */
function assertRestored(w) {
  for (const rel of Object.keys(w.sent)) {
    const path = join(w.second, rel);
    assert.ok(existsSync(path), `${rel} (from ${repoPathOf(rel)}) was not restored`);
    assert.ok(readFileSync(path).equals(readFileSync(join(w.first, rel))), `${rel} differs from the first home's`);
  }
}

it('puts every record back byte for byte under another home, reads the goal\'s documents there, and writes nothing else', async (t) => {
  const w = world(t);
  const restored = await restore(w, w.second);
  assert.equal(restored.code, 0, [...restored.lines, ...restored.warnings].join('\n'));
  assert.deepEqual(restored.lines, ['mc backup restore: 1 unpublished branches fetched into the code repositories', restoredLine(w)]);
  assert.deepEqual(restored.warnings, []);
  assertRestored(w);

  // Nothing but the records and the restore's own record: no runtime file, no temporary repository.
  assert.deepEqual([...files(w.second, ['mc/repos']).keys()].sort(), [...Object.keys(w.sent), '.memoro/mc/restored-from.json'].sort());
  assert.deepEqual(readdirSync(join(w.second, '.memoro')), ['mc']);
  assert.deepEqual(JSON.parse(readFileSync(join(w.second, '.memoro/mc/restored-from.json'), 'utf8')).origin_homes, [w.first]);

  // The unpublished branch is in the second home's code repository.
  assert.equal(g(join(w.second, 'mc/repos/memoro.git'), 'rev-parse', 'refs/heads/feature'), w.feature);

  // The goal keeps its recorded path, and `mc goal show` reads the document under the second home.
  let shown = '';
  const showCode = await goalCommand(['show', 'p1/g1'], { env: envOf(w.second), stdout: { write: (text) => { shown += text; return true; } }, stderr: { write: () => true } });
  assert.equal(showCode, 0);
  assert.match(readFileSync(join(w.second, 'mc/programs/p1/goals/g1/GOAL.json'), 'utf8'), new RegExp(`"${w.first}/mc/programs/p1/README.md"`, 'u'));
  assert.ok(shown.includes(`${w.second}/mc/programs/p1/README.md (recorded ${w.first}/mc/programs/p1/README.md)`), shown);
  assert.ok(shown.includes('memoro-cli/docs/technical/mc-goals.md'), shown);
  assert.equal(shown.includes(`${w.first}/mc/programs/p1/README.md\n`), false, 'goal show read the document under the first home');
});

it('refuses a machine that holds mc state with nothing written, and with --replace moves that state aside whole first', async (t) => {
  const w = world(t);
  const earlier = {
    'mc/programs/old/README.md': '# The machine\'s own programme\n',
    'mc/queue.md': 'the machine\'s own queue\n',
    '.memoro/mc/lanes.json': '{"lanes":[]}\n',
  };
  for (const [rel, body] of Object.entries(earlier)) write(join(w.second, rel), body);
  const before = files(w.second);

  const refused = await restore(w, w.second);
  assert.equal(refused.code, 1);
  assert.deepEqual(refused.lines, ['mc backup restore: this machine already holds mc state at ~/mc and ~/.memoro/mc — nothing written; --replace moves it aside first']);
  assert.deepEqual(files(w.second), before, 'the refused restore wrote or moved a file');
  assert.deepEqual(readdirSync(join(w.second, '.memoro')), ['mc'], 'the refused restore left a temporary repository');

  const replaced = await restore(w, w.second, ['--replace']);
  assert.equal(replaced.code, 0, [...replaced.lines, ...replaced.warnings].join('\n'));
  assert.deepEqual(replaced.lines, [
    'mc backup restore: the earlier state was moved to ~/.memoro/mc.before-restore-2026-12-11',
    'mc backup restore: the earlier state was moved to ~/mc.before-restore-2026-12-11',
    'mc backup restore: 1 unpublished branches fetched into the code repositories',
    restoredLine(w),
  ]);
  // The earlier state, whole under its moved-aside names; the code repositories stay where mc reads them.
  const aside = new Map([
    ...[...files(join(w.second, 'mc.before-restore-2026-12-11'))].map(([rel, bytes]) => [`mc/${rel}`, bytes]),
    ...[...files(join(w.second, '.memoro/mc.before-restore-2026-12-11'))].map(([rel, bytes]) => [`.memoro/mc/${rel}`, bytes]),
  ]);
  assert.deepEqual(aside, new Map([...before].filter(([rel]) => !rel.startsWith('mc/repos/'))));
  assert.ok(existsSync(join(w.second, 'mc/repos/memoro.git/HEAD')));
  // The restored state in place, and nothing else.
  assertRestored(w);
  assert.deepEqual([...files(w.second, ['mc/repos', 'mc.before-restore-2026-12-11', '.memoro/mc.before-restore-2026-12-11']).keys()].sort(),
    [...Object.keys(w.sent), '.memoro/mc/restored-from.json'].sort());
  assert.equal(statSync(join(w.second, '.memoro/mc/lanes.json'), { throwIfNoEntry: false }), undefined);
});
