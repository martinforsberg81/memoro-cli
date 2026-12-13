/**
 * `mc backup`: what reaches mc-state, and what never does.
 *
 * The guarantees under test: one run sends exactly the records the table in
 * src/mc/backup-scope.js names — text records and programme design pictures —
 * and nothing else (no evidence picture, no file over 50 MB, no worktree, no
 * rebuildable or runtime file, no transcript, no restricted data, no secret
 * file, no token file the table excludes); an entry no list names is named
 * and not copied; a run with nothing new makes no commit; a credential in any
 * commit stops the push, again on the next run, until it is allowed or gone,
 * and so does a remote D1 query result, while a document that only names such
 * a result's keys goes; a
 * branch on no remote reaches mc-state as refs/unpublished/ and leaves it once
 * its origin has it, unless it holds a credential; a refused push keeps its
 * commit for the next run; two runs at once make one commit; and `mc backup
 * status` and the desk's opening say when the backup has stopped.
 *
 * Git is the repository model (tests/_fake-git-default.mjs); the network is
 * the `transport` seam below, which moves objects and refs between the model's
 * repositories as fetch, push and ls-remote would. The real-git probe of the
 * same flow is recorded in the goal's LOG.md.
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { it } from 'node:test';

import { run as git } from '../../src/mc/git.js';
import { backupClonePath, formatSize, runBackup } from '../../src/mc/backup.js';
import { backupStatusPath, clockTime, dayTime, readBackupStatus } from '../../src/mc/backup-status.js';
import { run as backupCommand, statusLines } from '../../src/mc/commands/backup.js';
import { buildOpening } from '../../src/mc/desk-opening.js';
import { renderOpening } from '../../src/mc/commands/martin.js';
import { fakeGitModel } from '../_fake-git-default.mjs';

const model = fakeGitModel();
const HOUR = 60 * 60 * 1000;

const g = (cwd, ...args) => {
  const result = git(cwd, args);
  if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
  return String(result.stdout).trim();
};

// Credentials are built here, never written whole in the source.
const PRIVATE_KEY = `${'-----BEGIN '}RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA${'q'.repeat(40)}\n${'-----END '}RSA PRIVATE KEY-----\n`;
const ANTHROPIC_KEY = `${'sk-'}${'ant-'}api03-${'Ab1'.repeat(16)}`;
const JWT = `${'eyJ'}hbGciOiJIUzI1NiJ9.${'eyJ'}zdWIiOiIxMjM0NTY3ODkwIn0.${'s1gnature'.repeat(3)}`;
const GITHUB_TOKEN = `${'gh'}p_${'A1b2'.repeat(10)}`;
// A remote D1 result as `wrangler d1 execute --remote --json` prints it, and its two marks alone. Built here too:
// this file is scanned when its branch is on no remote.
const SERVED_BY = `"served_${'by'}": "v3-prod"`;
const SERVED_BY_REGION = `"served_by_${'region'}": "WEUR"`;
const D1_RESULT = `[\n  {\n    "results": [\n      {\n        "id": 7,\n        "email": "someone@example.com"\n      }\n    ],\n    "success": true,\n    "meta": {\n      ${SERVED_BY},\n      ${SERVED_BY_REGION},\n      "served_by_colo": "ARN",\n      "served_by_primary": true,\n      "duration": 0.2,\n      "rows_read": 1\n    }\n  }\n]\n`;
// What the evidence that ordered this scan says of the marks, in prose: it names them and is no result.
const D1_NAMED = [
  'Files whose content holds a remote D1 JSON result key (`"served_by_region":`): 5 in `~/.claude/projects`.',
  'Add personal-data markers (`served_by_region`, `"served_by":"v3-prod"`) as stops in the pre-push scan.',
  'The `meta` object has `"served_by_region": "<REGION>"` and `"served_by": "v3-prod"` beside `"results": [`.',
  '| key | value |\n| `served_by` | `v3-prod` |\n| `served_by_region` | `WEUR` |',
  '',
].join('\n');
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1]);

/** Repository path → source path (relative to HOME) of every record the fixture holds. */
const RECORDS = {
  'mc/programs/p1/README.md': 'mc/programs/p1/README.md',
  'mc/programs/p1/goals/g1/LOG.md': 'mc/programs/p1/goals/g1/LOG.md',
  'mc/programs/p1/designs/flow.png': 'mc/programs/p1/designs/flow.png',
  'mc/queue.md': 'mc/queue.md',
  'mc/martin/items/1/brief.md': 'mc/martin/items/1/brief.md',
  'mc/martin/lessons/one.md': 'mc/martin/lessons/one.md',
  'mc/runner/layout.json': 'mc/runner/layout.json',
  'memoro-mc/jev/ledger.jsonl': '.memoro/mc/jev/ledger.jsonl',
  'memoro-mc/lanes.json': '.memoro/mc/lanes.json',
};

/** What must reach mc-state nowhere: path relative to HOME → content. */
const NEVER = {
  'mc/programs/p1/goals/g1/evidence/shot.png': Buffer.concat([PNG, Buffer.from('EVIDENCE-PICTURE')]),
  'mc/programs/p1/goals/g1/memoro-cli/.git': 'gitdir: /elsewhere\n',
  'mc/programs/p1/goals/g1/memoro-cli/src/a.js': 'WORKTREE-FILE\n',
  'mc/archive/programs/p0/goals/.archive/g0/memoro/src/a.js': 'CODE-COPY-WITHOUT-GIT\n',
  'mc/archive/programs/p0/goals/g2/memoro.incomplete-20261106/src/b.js': 'CODE-COPY-SUFFIXED\n',
  'mc/node_modules/x/index.js': 'NODE-MODULES-ROOT\n',
  'mc/programs/p1/node_modules/y.js': 'NODE-MODULES-NESTED\n',
  'mc/programs/p1/shots/s.txt': 'SHOTS-NESTED\n',
  '.memoro/mc/shots/a.txt': 'SHOTS-HOME\n',
  'mc/programs/p1/goals/g1/run.lock': 'LOCK-FILE\n',
  'mc/runner/log/2026-12-11/session.jsonl': '{"transcript":"TRANSCRIPT-LINE"}\n',
  'mc/restricted/case.md': 'RESTRICTED-DATA\n',
  '.memoro/secrets.json': `{"anthropic":"${ANTHROPIC_KEY}"}\n`,
  'mc/archive/programs/language-teacher-at-level/evidence/2026-12-01-teacher-baseline/transcripts/grammar-run3.json': `{"token":"${GITHUB_TOKEN}"}\n`,
  'mc/mystery/notes.md': 'UNCLASSIFIED-NOTE\n',
};

const write = (path, body) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, body); };

/** An isolated HOME with `~/mc` and `~/.memoro/mc`, a bare mc-state origin, and the seam to it. */
function world(t) {
  const root = mkdtempSync(join(tmpdir(), 'mc-backup-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  const env = { HOME: home, MC_HOME: join(home, '.memoro', 'mc'), MC_WORK_ROOT: join(home, 'mc'), PATH: process.env.PATH };
  for (const [repoPath, source] of Object.entries(RECORDS)) write(join(home, source), repoPath.endsWith('.png') ? PNG : `record ${repoPath}\n`);
  for (const [path, body] of Object.entries(NEVER)) write(join(home, path), body);
  // A picture where pictures go, held back only by its size: 60 MB, made now.
  const huge = join(home, 'mc/martin/designs/huge.png');
  write(huge, PNG);
  truncateSync(huge, 60 * 1024 * 1024);
  const origin = join(root, 'mc-state.git');
  g(root, 'init', '-q', '--bare', origin);
  return { root, home, env, origin, clone: backupClonePath(env), transport: seam(origin) };
}

/** fetch, push and ls-remote against the model's bare origin. `refuse` makes the next push fail with that reason. */
function seam(origin) {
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
    push({ cwd, refspecs }) {
      if (transport.refuse) { const reason = transport.refuse; transport.refuse = null; return { ok: false, reason }; }
      const { repo, state } = at(cwd);
      for (const spec of refspecs) {
        const [source, target] = spec.replace(/^\+/u, '').split(':');
        transport.pushed.push(target);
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
  };
  return transport;
}

function backup(w, options = {}) {
  const lines = [];
  const warnings = [];
  const code = runBackup({ env: w.env, transport: w.transport, remote: w.origin, print: (line) => lines.push(line), warn: (line) => warnings.push(line), ...options });
  return { code, lines, warnings };
}

const originRepo = (w) => model.repoByPath(w.origin);
const originMain = (w) => originRepo(w).refs.get('refs/heads/main') ?? null;
const originFiles = (w) => [...originRepo(w).trees.get(originRepo(w).commits.get(originMain(w)).tree).keys()].sort();
const originHolds = (w, text) => [...originRepo(w).blobs.values()].some((bytes) => bytes.includes(text));
const UNCLASSIFIED = '~/mc/mystery is in no list of src/mc/backup-scope.js — not copied';

it('sends exactly the records and design pictures, names what no list holds, and commits nothing when nothing changed', (t) => {
  const w = world(t);
  const first = backup(w);
  assert.equal(first.code, 0, first.lines.join('\n'));
  const head = originMain(w);
  const bytes = Object.values(RECORDS).reduce((sum, source) => sum + statSync(join(w.home, source)).size, 0);
  // The records, and ORIGIN-HOME naming the home they were written under (`mc backup restore` reads it).
  assert.deepEqual(first.lines, [`mc backup: pushed ${head.slice(0, 7)} — ${Object.keys(RECORDS).length + 1} files changed, ${formatSize(bytes)} in the repository`]);
  assert.deepEqual(first.warnings, [`mc backup: ${UNCLASSIFIED}`]);
  assert.deepEqual(originFiles(w), [...Object.keys(RECORDS), 'ORIGIN-HOME'].sort());
  assert.equal(g(w.clone, 'show', 'HEAD:ORIGIN-HOME'), w.home);
  for (const [path, body] of Object.entries(NEVER)) {
    const marker = Buffer.isBuffer(body) ? 'EVIDENCE-PICTURE' : body.includes(ANTHROPIC_KEY) ? ANTHROPIC_KEY : body.includes(GITHUB_TOKEN) ? GITHUB_TOKEN : body.trim();
    assert.equal(originHolds(w, marker), false, `${path} reached mc-state`);
  }
  assert.equal(originFiles(w).some((path) => path.includes('huge')), false, 'the 60 MB picture reached mc-state');

  const commits = g(w.clone, 'rev-list', '--count', 'HEAD');
  const second = backup(w);
  assert.equal(second.code, 0);
  assert.deepEqual(second.lines, [`mc backup: nothing changed since ${clockTime(readBackupStatus({ env: w.env }).last_push.at)}`]);
  assert.equal(g(w.clone, 'rev-list', '--count', 'HEAD'), commits, 'a run with nothing new made a commit');
  assert.equal(originMain(w), head);
});

for (const [pattern, body] of [['private-key', PRIVATE_KEY], ['anthropic-key', `ANTHROPIC=${ANTHROPIC_KEY}\n`], ['jwt', `session: ${JWT}\n`], ['d1-remote-result', D1_RESULT]]) {
  it(`stops the push on a ${pattern}, again on the next run, and lets it through once allowed`, (t) => {
    const w = world(t);
    assert.equal(backup(w).code, 0);
    const pushed = originMain(w);
    write(join(w.home, 'mc/programs/p1/notes.md'), body);
    const stopLine = () => `mc backup: stopped before pushing — mc/programs/p1/notes.md in ${g(w.clone, 'rev-parse', 'HEAD').slice(0, 7)} matches ${pattern}; allow it in src/mc/backup-allow.js with a reason, or remove it`;

    const stopped = backup(w);
    assert.equal(stopped.code, 1);
    assert.deepEqual(stopped.lines, [stopLine()]);
    assert.equal(originMain(w), pushed, 'the commit reached mc-state');

    const again = backup(w);
    assert.equal(again.code, 1);
    assert.deepEqual(again.lines, [stopLine()]);
    assert.equal(originMain(w), pushed, 'the commit reached mc-state on the second run');

    const allowed = backup(w, { allow: [{ path: 'mc/programs/p1/notes.md', pattern, reason: 'fixture' }] });
    assert.equal(allowed.code, 0, allowed.lines.join('\n'));
    assert.equal(originMain(w), g(w.clone, 'rev-parse', 'HEAD'));
    assert.ok(originFiles(w).includes('mc/programs/p1/notes.md'));
  });
}

it('sends a document that only names a D1 result\'s keys, and stops on either key with its value, indented, on one line or escaped', (t) => {
  const w = world(t);
  write(join(w.home, 'mc/programs/p1/holes.md'), D1_NAMED);
  const sent = backup(w);
  assert.equal(sent.code, 0, sent.lines.join('\n'));
  assert.ok(originFiles(w).includes('mc/programs/p1/holes.md'));
  const pushed = originMain(w);

  const results = {
    'by.json': `{\n  "meta": {\n    ${SERVED_BY}\n  }\n}\n`,
    'escaped.jsonl': `${JSON.stringify({ tool_result: `{\n  "meta": {\n    ${SERVED_BY_REGION},\n    "rows_read": 1\n  }\n}` })}\n`,
    'one-line.json': `{"results":[{"id":7}],"success":true,"meta":{${SERVED_BY.replace(': ', ':')},"rows_read":1}}\n`,
    'region.json': `{\n  "meta": {\n    ${SERVED_BY_REGION},\n    "rows_read": 1\n  }\n}\n`,
  };
  for (const [name, body] of Object.entries(results)) write(join(w.home, 'mc/programs/p1', name), body);
  const stopped = backup(w);
  assert.equal(stopped.code, 1);
  const sha = g(w.clone, 'rev-parse', 'HEAD').slice(0, 7);
  assert.deepEqual(stopped.lines, Object.keys(results).map((name) => `mc backup: stopped before pushing — mc/programs/p1/${name} in ${sha} matches d1-remote-result; allow it in src/mc/backup-allow.js with a reason, or remove it`));
  assert.equal(originMain(w), pushed, 'a D1 result reached mc-state');
});

it('rebuilds the stopped commits from the working copy once the credential is gone', (t) => {
  const w = world(t);
  assert.equal(backup(w).code, 0);
  write(join(w.home, 'mc/programs/p1/notes.md'), PRIVATE_KEY);
  assert.equal(backup(w).code, 1);
  rmSync(join(w.home, 'mc/programs/p1/notes.md'));
  write(join(w.home, 'mc/queue.md'), 'the queue, grown\n');
  const clean = backup(w);
  assert.equal(clean.code, 0, clean.lines.join('\n'));
  assert.equal(originHolds(w, 'RSA PRIVATE KEY'), false, 'the stopped commit reached mc-state');
  assert.equal(originFiles(w).includes('mc/programs/p1/notes.md'), false);
});

/** A bare code repository under ~/mc/repos with `main` on its origin and the branches given. */
function codeRepository(w, branches) {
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
  return { bare, shas };
}

it('sends a branch on no remote to refs/unpublished/, drops it once its origin has it, and leaves out one holding a key', (t) => {
  const w = world(t);
  const code = codeRepository(w, [['feature', 'b.txt', 'two\n'], ['leaky', 'env.txt', `ANTHROPIC=${ANTHROPIC_KEY}\n`]]);
  const first = backup(w);
  assert.equal(first.code, 0, first.lines.join('\n'));
  assert.deepEqual(first.warnings, [`mc backup: ${UNCLASSIFIED}`, 'mc backup: memoro branch leaky matches anthropic-key — left out of the backup']);
  const refs = originRepo(w).refs;
  assert.equal(refs.get('refs/unpublished/memoro/feature'), code.shas.feature);
  assert.equal(refs.has('refs/unpublished/memoro/leaky'), false);
  assert.equal(refs.has('refs/unpublished/memoro/main'), false);
  assert.equal(originHolds(w, ANTHROPIC_KEY), false);

  g(code.bare, 'update-ref', 'refs/remotes/origin/feature', code.shas.feature);
  const second = backup(w);
  assert.equal(second.code, 0, second.lines.join('\n'));
  assert.equal(originRepo(w).refs.has('refs/unpublished/memoro/feature'), false, 'a branch its origin holds stayed in mc-state');
});

it('keeps a refused push\'s commit and sends it with the next run', (t) => {
  const w = world(t);
  w.transport.refuse = 'the remote end hung up';
  const refused = backup(w);
  assert.equal(refused.code, 1);
  assert.deepEqual(refused.lines, ['mc backup: push failed (the remote end hung up) — the commit is kept and goes with the next run']);
  assert.equal(originMain(w), null);
  const kept = g(w.clone, 'rev-parse', 'HEAD');

  write(join(w.home, 'mc/queue.md'), 'the queue, grown after the refusal\n');
  const next = backup(w);
  assert.equal(next.code, 0, next.lines.join('\n'));
  const head = originMain(w);
  assert.notEqual(head, kept);
  assert.ok(model.ancestors(originRepo(w), head).has(kept), 'the refused commit did not go with the next run');
});

it('lets one of two runs at once commit and push, and the other exit quietly', (t) => {
  const w = world(t);
  let second = null;
  w.transport.onFetch = () => {
    w.transport.onFetch = null;
    second = backup(w);
  };
  const first = backup(w);
  assert.equal(first.code, 0, first.lines.join('\n'));
  const started = readBackupStatus({ env: w.env }).last_run_at;
  assert.deepEqual(second, { code: 0, lines: [`mc backup: another run is under way (started ${clockTime(started)})`], warnings: [] });
  // The empty commit that begins mc-state, and the one run's records.
  assert.equal(g(w.clone, 'rev-list', '--count', 'HEAD'), '2');
  assert.equal(originMain(w), g(w.clone, 'rev-parse', 'HEAD'));
});

const systemd = (active) => ({ platform: 'linux', manager: () => ({ status: active ? 0 : 3, stdout: active ? 'active\n' : 'inactive\n', stderr: '' }) });
const collect = () => { let text = ''; return { write: (chunk) => { text += chunk; }, get text() { return text; } }; };

it('mc backup status names the last push and the schedule, and a backup that stopped', async (t) => {
  const w = world(t);
  assert.equal(backup(w).code, 0);
  const status = readBackupStatus({ env: w.env });
  const stdout = collect();
  const code = await backupCommand(['status'], { env: w.env, install: systemd(true), stdout, stderr: collect(), now: () => new Date(Date.parse(status.last_push.at) + HOUR) });
  assert.equal(code, 0);
  const lines = stdout.text.trimEnd().split('\n');
  assert.equal(lines[0], `mc backup status: last push ${dayTime(status.last_push.at)} (${status.last_push.sha.slice(0, 7)}), schedule systemd timer active`);
  assert.ok(lines.includes(`mc backup: ${UNCLASSIFIED}`));

  const late = { ...status, last_error: { at: status.last_run_at, reason: 'the remote end hung up' } };
  const now = new Date(Date.parse(status.last_push.at) + 7 * HOUR);
  assert.equal(statusLines({ status: late, schedule: { kind: 'launchd agent', active: false }, now })[0], 'mc backup status: no push for 7 hours — last error: the remote end hung up');
});

it('the desk opening says when no push has happened for six hours, and is silent before', (t) => {
  // A desk with nothing else on it: the opening reads its own records, which the backup fixture's are not.
  const root = mkdtempSync(join(tmpdir(), 'mc-backup-desk-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const w = { env: { HOME: root, MC_HOME: join(root, '.memoro', 'mc'), MC_WORK_ROOT: join(root, 'mc'), PATH: process.env.PATH } };
  const at = Date.parse('2026-12-11T08:00:00Z');
  const status = { first_run_at: new Date(at).toISOString(), last_run_at: new Date(at + 6 * HOUR).toISOString(), last_push: { at: new Date(at).toISOString(), sha: 'a'.repeat(40) }, last_error: { reason: 'the remote end hung up' } };
  write(backupStatusPath(w.env), JSON.stringify(status));
  const line = 'Backup: no push for 6 hours (the remote end hung up) — mc backup status';
  assert.ok(renderOpening(buildOpening({ env: w.env, now: new Date(at + 6 * HOUR) })).split('\n').includes(line));
  assert.equal(renderOpening(buildOpening({ env: w.env, now: new Date(at + 5 * HOUR) })).includes('Backup:'), false);
});
