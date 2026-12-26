/**
 * mc-server signed in as the GitHub App (src/mc/github-app.js), against a fake GitHub and a `gh`
 * that writes down which token it was started with. git is asked the way git asks its helper:
 * the configured line, in a shell.
 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { run as ghApp } from '../../src/mc/commands/gh-app.js';
import { GIT_HELPER_KEY, turnOff, turnOn } from '../../src/mc/github-app.js';

const KEY = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs1', format: 'pem' });
const github = { refuses: false, made: 0 };
let server;

before(async () => {
  server = createServer((request, response) => {
    const say = (status, body) => { response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify(body)); };
    if (github.refuses) return say(401, { message: 'A JSON web token could not be decoded' });
    if (request.url === '/repos/martinforsberg81/memoro/installation') return say(200, { id: 7 });
    if (request.url === '/app/installations/7/access_tokens') {
      github.made += 1;
      return say(201, { token: `ghs_fixture_${github.made}`, expires_at: new Date(Date.now() + 3_600_000).toISOString() });
    }
    return say(404, {});
  });
  await new Promise((done) => { server.listen(0, '127.0.0.1', done); });
});
after(() => server.close());

/** A home where `~/.local/bin/gh` is a link to the real `gh`, as on mc-server, and git asks that `gh`. */
function machine(t) {
  Object.assign(github, { refuses: false, made: 0 });
  const home = mkdtempSync(join(tmpdir(), 'mc-github-app-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const real = join(home, 'lib', 'gh');
  const link = join(home, '.local', 'bin', 'gh');
  const log = join(home, 'gh.log');
  for (const dir of ['lib', '.local/bin', '.memoro/github-app']) mkdirSync(join(home, dir), { recursive: true });
  writeFileSync(real, `#!/bin/sh
printf '%s|%s\\n' "\${GH_TOKEN-own login}" "$*" >> '${log}'
[ "$1 $2" = 'auth git-credential' ] && printf 'password=%s\\n' "\${GH_TOKEN-own login}"
exit 0
`, { mode: 0o755 });
  symlinkSync(real, link);
  writeFileSync(join(home, '.profile'), 'PATH="$HOME/.local/bin:$PATH"\n');
  writeFileSync(join(home, '.memoro/github-app/app.pem'), KEY, { mode: 0o600 });
  const env = {
    HOME: home, PATH: `${join(home, '.local/bin')}:/usr/bin:/bin`,
    MC_TEST_MODE: '1', MC_GITHUB_API: `http://127.0.0.1:${server.address().port}`,
  };
  const config = { helpers: ['', '!/usr/bin/gh auth git-credential'] };
  const git = (args) => {
    assert.ok(args.includes(GIT_HELPER_KEY));
    if (args.includes('--unset-all')) config.helpers = [];
    if (args.includes('--add')) config.helpers.push(args.at(-1));
    return { status: 0, stdout: config.helpers.map((value) => `${value}\0`).join(''), stderr: '' };
  };
  const sh = (line, flags = '-c') => new Promise((done) => {
    execFile('/bin/sh', [flags, line], { env, encoding: 'utf8' }, (error, stdout, stderr) => done({ status: error?.code ?? 0, stdout, stderr }));
  });
  const calls = () => { try { return readFileSync(log, 'utf8').trim().split('\n'); } catch { return []; } };
  return {
    env, git, sh, config, link, real, calls,
    askGit: () => sh(`${config.helpers.at(-1).slice(1)} get`),
    /** The hour is over: the held token's end is moved into the past. */
    anHourLater: () => {
      const file = join(home, '.memoro/github-app/token.json');
      writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), expires_at: new Date(Date.now() - 1000).toISOString() }));
    },
  };
}

test('a token that ends between two calls is renewed for git and for gh, and held until then', async (t) => {
  const m = machine(t);
  await turnOn(m);
  m.anHourLater();
  assert.equal((await m.askGit()).stdout, 'password=ghs_fixture_2\n');
  await m.sh('gh pr list');
  m.anHourLater();
  await m.sh('gh pr list');
  assert.deepEqual(m.calls(), ['ghs_fixture_2|auth git-credential get', 'ghs_fixture_2|pr list', 'ghs_fixture_3|pr list']);
});

test('no token stands in output, in an argument or in a session\'s environment, and a login shell gets the app too', async (t) => {
  const m = machine(t);
  let said = '';
  const write = (text) => { said += text; };
  const deps = { env: m.env, git: m.git, stdout: { write }, stderr: { write } };
  assert.equal(await ghApp(['on'], deps), 0);
  assert.equal(await ghApp(['status'], deps), 0, said);
  // `sh -lc` reads .profile, which puts ~/.local/bin first whatever PATH it was given.
  const session = await m.sh('gh pr create --title x; env', '-lc');
  const [token, args] = m.calls()[0].split('|');
  assert.match(token, /^ghs_fixture_\d+$/u, 'the gh of a login shell is the app\'s');
  assert.equal(args, 'pr create --title x');
  assert.match(session.stdout, /^HOME=/mu);
  for (const text of [said, session.stdout, session.stderr, readFileSync(m.link, 'utf8'), m.config.helpers.join('\n')]) {
    assert.doesNotMatch(text, /ghs_fixture/u);
  }
});

test('a refused key changes nothing at on, and stops gh and git with what to do', async (t) => {
  const m = machine(t);
  github.refuses = true;
  await assert.rejects(turnOn(m), /app key refused/u);
  assert.equal(readlinkSync(m.link), m.real);
  github.refuses = false;
  await turnOn(m);
  m.anHourLater();
  github.refuses = true;
  for (const asked of [await m.sh('gh pr list'), await m.askGit()]) {
    assert.equal(asked.status, 1);
    assert.equal(asked.stderr, 'mc: app key refused (GitHub answered 401) — put a new key in ~/.memoro/github-app/\n');
  }
  assert.deepEqual(m.calls(), [], 'the real gh is not started, so it cannot fall back to the machine\'s login');
});

test('while the new way is off, git and gh use the login of today, and off puts both back', async (t) => {
  const m = machine(t);
  const own = [...m.config.helpers];
  await m.sh('gh pr list');
  await turnOn(m);
  await turnOn(m);
  assert.notDeepEqual(m.config.helpers, own);
  assert.deepEqual(turnOff(m), { wasOn: true });
  assert.deepEqual(m.config.helpers, own);
  assert.equal(readlinkSync(m.link), m.real);
  await m.sh('gh pr list');
  assert.deepEqual(m.calls(), ['own login|pr list', 'own login|pr list']);
});
