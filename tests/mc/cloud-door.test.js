/**
 * The public door to mc-server (docs/technical/mc-cloud.md): who is answered, what may be run, and where a session's
 * files may land. The faults these stand against: a stranger or an ended session is answered; a session changes another
 * goal, sends itself to merge or reaches a deploy; a file or path of its choosing is written to or read from this server.
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { createDoor, goalFiles, runForCloud, takeBranch } from '../../src/mc/cloud-door.js';
import { STAYS_HERE_FILE } from '../../src/mc/cloud-config.js';
import { changedFiles } from '../../src/mc/cloud-forward.js';
import { cloudRefusal } from '../../src/mc/cloud-policy.js';
import { writeWrapper } from '../../src/mc/commands/cloud.js';
import { WATCHED_MS, createCloudSession, endCloudSession, readCloudSession, sessionOfTicket, sha256 } from '../../src/mc/cloud-registry.js';
import { DONE_QUIET_MS, NOT_STARTED, SILENT_LIMIT_MS, settleCloudSessions, watchCloud, watchEnd } from '../../src/mc/cloud-watch.js';

const KEY = 'k'.repeat(40);

function world(t, role = 'build-session:goal') {
  const root = mkdtempSync(join(tmpdir(), 'mc-door-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = { MC_WORK_ROOT: root };
  const dir = join(root, 'programs', 'p', 'goals', 'mine');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(root, 'programs', 'p', 'README.md'), '# p\n');
  writeFileSync(join(dir, 'LOG.md'), 'log\n');
  const { record, ticket } = createCloudSession({ goal: 'p/mine', role, kind: 'build', repo: 'memoro', repos: ['memoro'], branch: 'goal/mine', worktree: join(dir, 'memoro'), dir, env: { MC_ROLE: role, MC_GOAL: 'p/mine' } }, { env });
  return { root, env, dir, record, ticket };
}

test('the door answers only the key and a live ticket together, and everything else alike', async (t) => {
  const w = world(t);
  const ran = [];
  const door = createDoor({ keyHash: sha256(`Bearer ${KEY}`), env: w.env, run: async (record, request) => { ran.push(request.argv); return { status: 0, stdout: 'done', stderr: '' }; } });
  await new Promise((resolve) => { door.listen(0, '127.0.0.1', resolve); });
  t.after(() => door.close());
  const ask = (headers, path = 'seen', options = { method: 'POST', body: '{}' }) => fetch(`http://127.0.0.1:${door.address().port}/mc-cloud/${path}`, { ...options, headers });
  const good = { authorization: `Bearer ${KEY}`, 'x-mc-ticket': w.ticket };
  for (const headers of [{}, { authorization: good.authorization }, { 'x-mc-ticket': w.ticket }, { ...good, authorization: 'Bearer other' }, { ...good, 'x-mc-ticket': `${w.ticket.slice(0, -1)}_` }]) {
    assert.equal((await ask(headers)).status, 404, JSON.stringify(Object.keys(headers)));
  }
  assert.equal((await ask(good)).status, 200);
  // The same job sent twice, as after a lost answer, runs once.
  const id = '11111111-1111-4111-8111-111111111111';
  const job = { method: 'POST', body: JSON.stringify({ argv: ['goal', 'log'] }) };
  await ask(good, `run/${id}`, job);
  await ask(good, `run/${id}`, job);
  assert.equal((await (await ask(good, `run/${id}`, { method: 'GET' })).json()).stdout, 'done');
  assert.deepEqual(ran, [['goal', 'log']]);
  assert.equal((await ask(good, 'run/22222222-2222-4222-8222-222222222222', { method: 'POST', body: 'null' })).status, 400, 'a body that is no command, and the door stands');
  endCloudSession(w.record.id, 'over', w.env);
  assert.equal((await ask(good)).status, 404, 'an ended session');
});

test('a session runs only the listed verbs, on its own goal, and only a judge of the work reaches the merger', () => {
  const as = (role) => (line) => cloudRefusal(line.split(' '), { goal: 'p/mine', role }, { root: '/w' });
  const build = as('build-session:goal');
  for (const line of ['goal log --done x', 'goal log p/mine --stage review', 'goal show p/other', 'publish --no-merge --title x', 'ask p/mine --reason x --document docs/a.md', 'martin propose --text x', 'goal log --done p/other']) assert.equal(build(line), null, line);
  for (const line of ['deploy', 'run stop', 'keys', 'repo merge 1', 'vault list', 'goal hold p/mine', 'goal new p/x', 'goal log p/other --done x', 'publish --title x', 'publish --no-merge --goal p/other',
    'goal stage merge', 'goal stage p/mine merge', 'goal log --stage merge', 'martin item x close', 'martin propose --goal p/other --text x', 'programs state p ready', 'ask answer q',
    'ask p/mine --document /home/m/.memoro/mc/cloud-key', 'ask p/mine --document ../../../x', 'goal document add p/mine --label x --path ~/.ssh/id', 'goal pr p/mine memoro#7', 'goal areas memoro --at --output=/x']) assert.ok(build(line), line);
  assert.ok(cloudRefusal(['goal', 'areas', 'memoro', '--at', ' --output=/x'], { goal: 'p/mine', role: 'build-session:goal' }), 'git would read it as an option');
  assert.equal(as('review-session:goal')('goal stage merge'), null);
  assert.ok(as('review-session:goal')('goal stage p/other merge'));
});

test('what a session sends lands only inside its goal\'s directory, and a file flag never opens a file of this server', async (t) => {
  const w = world(t);
  const outside = join(w.root, 'outside');
  mkdirSync(outside);
  symlinkSync(outside, join(w.dir, 'link'));
  let given = null;
  const run = async (_bin, args) => { given = args; return { status: 0, stdout: '', stderr: '' }; };
  const send = (request) => runForCloud(w.record, { argv: ['goal', 'log'], ...request }, { env: w.env, run });
  const text = Buffer.from('x').toString('base64');
  for (const path of ['../other/LOG.md', '/tmp/x', 'LOG.md', 'GOAL.json', 'memoro/.git/config', '.hold.json', 'link/x', 'a/../../x']) {
    assert.notEqual((await send({ files: { [path]: text } })).status, 0, path);
  }
  assert.equal(given, null, 'nothing ran after a refused file');
  assert.equal(readFileSync(join(w.dir, 'LOG.md'), 'utf8'), 'log\n');
  assert.equal((await send({ files: { 'evidence/a.txt': text } })).status, 0);
  assert.equal(readFileSync(join(w.dir, 'evidence', 'a.txt'), 'utf8'), 'x');
  // The file that keeps the goal on mc-server: the client counts it among what it sends, and the door takes it.
  const there = join(w.root, 'there');
  mkdirSync(there);
  writeFileSync(join(there, STAYS_HERE_FILE), 'needs mc image');
  assert.equal((await send({ files: changedFiles({ dir: there, repo: 'memoro' }) })).status, 0);
  assert.equal(readFileSync(join(w.dir, STAYS_HERE_FILE), 'utf8'), 'needs mc image');
  given = null;
  assert.equal((await send({ argv: ['goal', 'log', '--comment-file', '/etc/hostname'] })).status, 2);
  assert.equal(given, null);
  assert.equal((await send({ order: { from: sha256('# p\n'), text } })).status, 1, 'a build does not change the order');
  assert.equal(readFileSync(join(w.root, 'programs', 'p', 'README.md'), 'utf8'), '# p\n');
});

test('the wait for a session ends when it says so, never arrives or goes silent', () => {
  const at = (minutes) => new Date(minutes * 60_000).toISOString();
  const open = { state: 'open', created: at(0), seen: at(50) };
  assert.equal(watchEnd(open, 60 * 60_000), null);
  assert.equal(watchEnd({ ...open, state: 'ended', reason: 'the session ended itself' }, 0).status, 0);
  assert.equal(watchEnd({ state: 'waiting', created: at(0), seen: null }, 31 * 60_000).status, 1);
  assert.equal(watchEnd(open, 51 * 60_000 + SILENT_LIMIT_MS).status, 1);
  const quiet = 51 * 60_000 + DONE_QUIET_MS;
  assert.equal(watchEnd({ ...open, stage: 'build' }, quiet, { stage: 'build', status: 'ready' }), null, 'a long gate is no end');
  assert.equal(watchEnd({ ...open, stage: 'build' }, quiet, { stage: 'review', status: 'ready' }).status, 0, 'the goal was handed on');
});

test('a ticket whose session nobody waits for any more opens nothing', (t) => {
  const w = world(t);
  const made = Date.parse(w.record.watched);
  assert.ok(sessionOfTicket(w.ticket, w.env, made + WATCHED_MS - 1));
  assert.equal(sessionOfTicket(w.ticket, w.env, made + WATCHED_MS), null);
});

test('a session in the cloud that is still waited for is never ended to make room for another on its goal', async (t) => {
  const w = world(t);
  const made = Date.parse(w.record.watched);
  assert.equal(await settleCloudSessions('p/mine', { env: w.env, now: made + WATCHED_MS - 1, take: async () => null }), false);
  assert.equal(readCloudSession(w.record.id, w.env).state, 'waiting');
  assert.equal(await settleCloudSessions('p/mine', { env: w.env, now: made + WATCHED_MS, take: async () => null }), true);
  assert.equal(readCloudSession(w.record.id, w.env).state, 'ended');
});

test('a session is sent the files its order names, and nothing outside the designs and the evidence', (t) => {
  const w = world(t);
  const at = (path) => { const to = join(w.root, path); mkdirSync(join(to, '..'), { recursive: true }); writeFileSync(to, 'x'); };
  for (const path of ['programs/p/evidence/day/a.json', 'programs/p/evidence/other.json', 'programs/p/designs/part-4/b.png', 'martin/designs/p/c.png', 'martin/notes.md', 'runner/runner.json']) at(path);
  writeFileSync(join(w.root, 'programs', 'p', 'README.md'), 'See `evidence/day/a.json`, designs/part-4/b.png and `~/mc/martin/designs/p/c.png`; not ~/mc/martin/notes.md, evidence/../../../runner/runner.json or ~/mc/runner/runner.json.');
  const { files, left } = goalFiles({ ...w.record, part: 1 });
  assert.deepEqual(Object.keys(files).sort(), ['README.md', 'designs/part-4/b.png', 'evidence/day/a.json', 'goals/mine/LOG.md', '~/mc/martin/designs/p/c.png']);
  assert.deepEqual(left, []);
});

test('a session that never reached this server is told apart from one that worked and failed', async (t) => {
  const w = world(t);
  const lines = [];
  const status = await watchCloud({ id: w.record.id, promptPath: join(w.root, 'prompt') }, {
    env: w.env, start: async () => ({ session: 'session_1', url: 'u' }), take: async () => null, wait: async () => {}, onStop: () => {}, complain: () => {},
    now: () => Date.now() + 31 * 60_000, write: (line) => lines.push(line),
  });
  assert.equal(status, 1);
  assert.equal(lines.at(-1).subtype, NOT_STARTED);
});

test('a pushed branch with a symlink that leads out of the repository is not taken into the worktree', async (t) => {
  const w = world(t);
  const head = 'a'.repeat(40);
  const taking = async (path, target) => {
    const moved = [];
    const run = async (_bin, [, , verb, ...rest]) => {
      const said = { 'rev-parse': rest[0] === 'HEAD' ? 'b'.repeat(40) : head, 'ls-tree': `100644 blob 1\ta.md\x00120000 blob 2\t${path}\x00`, 'cat-file': target };
      if (verb === 'merge') moved.push(rest.at(-1));
      return { status: 0, stdout: said[verb] ?? '', stderr: '' };
    };
    return { why: await takeBranch(w.record, head, { run }), moved };
  };
  for (const [path, target] of [['x:.mc/areas.json', '/etc/passwd'], ['a/b', '../../out'], ['a/b', 'link/../../x'], ['a', '.git/config']]) {
    const got = await taking(path, target);
    assert.match(got.why ?? '', /leads out/u, `${path} -> ${target}`);
    assert.deepEqual(got.moved, []);
  }
  assert.deepEqual(await taking('docs/CLAUDE.md', '../AGENTS.md'), { why: null, moved: [head] });
});

test('an order brings what it names in other programmes and by short name, and nothing outside the programmes however it is named', (t) => {
  const w = world(t);
  const at = (path) => { const to = join(w.root, path); mkdirSync(join(to, '..'), { recursive: true }); writeFileSync(to, 'x'); };
  for (const path of ['programs/q/README.md', 'programs/q/evidence/2026-12-24-the-orders/a.md', 'programs/q/evidence/2026-12-24-unnamed/a.md', 'programs/q/goals/g/LOG.md', 'programs/q/goals/g/GOAL.json',
    'archive/programs/old/evidence/e.md', 'archive/programs/old/goals/.archive/g/LOG.md', 'programs/p/evidence/2026-12-24-near/a.md', 'programs/p/evidence/goals/.archive/x', 'martin/evidence/m.md', 'areas/secret.md', 'martin/notes.md', 'outside/key']) at(path);
  symlinkSync(join(w.root, 'outside'), join(w.root, 'programs', 'p', 'evidence', 'dir-link'));
  symlinkSync(join(w.root, 'outside', 'key'), join(w.root, 'programs', 'p', 'evidence', 'file-link'));
  writeFileSync(join(w.root, 'programs', 'p', 'README.md'), [
    'In [q](../q/README.md): *the-orders*, `-near/`. [old](../../archive/programs/old/evidence/e.md).',
    'Logs: ../q/goals/g/LOG.md, ../../archive/programs/old/goals/.archive/g/LOG.md. Also ~/mc/martin/evidence/m.md.',
    'Not ../../areas/secret.md, ../q/goals/g/GOAL.json, ../q/goals/g, ~/mc/martin/notes.md, evidence/goals/.archive/x, ../../../../etc/passwd, ~/mc/programs/../areas/secret.md,',
    'evidence/dir-link/key, evidence/dir-link or evidence/file-link.',
  ].join('\n'));
  assert.deepEqual(Object.keys(goalFiles(w.record).files).sort(), ['README.md', 'evidence/2026-12-24-near/a.md', 'goals/mine/LOG.md',
    '~/mc/archive/programs/old/evidence/e.md', '~/mc/archive/programs/old/goals/.archive/g/LOG.md', '~/mc/martin/evidence/m.md', '~/mc/programs/q/README.md',
    '~/mc/programs/q/evidence/2026-12-24-the-orders/a.md', '~/mc/programs/q/goals/g/LOG.md']);
});

test('only a Documentation goal gets the other goals\' logs and the goal log, archived ones among them', (t) => {
  const w = world(t);
  const at = (path, text = 'x') => { const to = join(w.root, 'programs', 'p', 'goals', path); mkdirSync(join(to, '..'), { recursive: true }); writeFileSync(to, text); };
  for (const path of ['goal_log.md', 'other/LOG.md', 'other/GOAL.json', '.archive/done/LOG.md', '.archive/done/GOAL.json']) at(path);
  const got = () => Object.keys(goalFiles(w.record).files).filter((name) => name.startsWith('goals/')).sort();
  assert.deepEqual(got(), ['goals/mine/LOG.md']);
  at('mine/GOAL.json', '{"documentation":true}');
  assert.deepEqual(got(), ['goals/.archive/done/LOG.md', 'goals/goal_log.md', 'goals/mine/GOAL.json', 'goals/mine/LOG.md', 'goals/other/LOG.md']);
});

test('on a memoro cloud machine mc legal reads the session\'s own clone, which has origin/main', (t) => {
  const w = world(t);
  const wrapper = (repo) => {
    writeWrapper({ bin: join(w.root, repo), home: w.root, at: 'cloud.json', identity: {}, link: '/clone', repo });
    return readFileSync(join(w.root, repo, 'mc'), 'utf8');
  };
  assert.match(wrapper('memoro'), /^export MC_LEGAL_MEMORO='\/clone'$/mu);
  assert.doesNotMatch(wrapper('memoro-cli'), /MC_LEGAL_MEMORO/u);
});
