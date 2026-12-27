/**
 * The session's side of the door (`cloud-door.js`): on a cloud machine, `mc goal`, `mc ask`, `mc publish` and the other
 * verbs that answer from mc-server's records are sent there and their answer printed here, exit code and all. `mc gate`,
 * `mc shot` and `mc dev` run on the cloud machine itself.
 *
 * `~/mc/cloud.json` there names the address, the ticket, the branch, the clone and the goal's directory. The request goes
 * through curl, which follows the machine's proxy; the environment's key is added after the request has left the machine.
 */
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { FORWARDED, cloudMayWrite } from './cloud-policy.js';

const LIMIT_MS = 40 * 60_000;
const FILES_MAX = 15 << 20;
const sha256 = (value) => createHash('sha256').update(value).digest('hex');

export function readCloudClient(env = process.env, read = (path) => readFileSync(path, 'utf8')) {
  if (!env.MC_CLOUD_CLIENT) return null;
  try { return JSON.parse(read(env.MC_CLOUD_CLIENT)); } catch { return null; }
}

export const isForwarded = (argv) => FORWARDED.has(argv[0]) && !argv.includes('--help') && !argv.includes('-h');

/** One request by curl: `{ ok, status, body, error }`. The ticket is in curl's config file, never in its arguments. */
export function curl(client, method, path, body = undefined, { seconds = 60 } = {}) {
  return new Promise((resolve) => {
    const dir = mkdtempSync(join(tmpdir(), 'mc-cloud-'));
    const config = join(dir, 'config');
    writeFileSync(config, `header = "X-MC-Ticket: ${client.ticket}"\nheader = "Content-Type: application/json"\n`, { mode: 0o600 });
    const args = ['-sS', '-m', String(seconds), '-K', config, '-X', method, '-w', '\n%{http_code}', `${client.address}/mc-cloud/${path}`];
    if (body !== undefined) {
      writeFileSync(join(dir, 'body'), JSON.stringify(body), { mode: 0o600 });
      args.push('--data-binary', `@${join(dir, 'body')}`);
    }
    const child = spawn('curl', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const out = [];
    let said = '';
    child.stdout.on('data', (chunk) => out.push(chunk));
    child.stderr.on('data', (chunk) => { said += chunk; });
    const end = (value) => { rmSync(dir, { recursive: true, force: true }); resolve(value); };
    child.on('error', (error) => end({ ok: false, status: 0, body: null, error: error.message }));
    child.on('close', () => {
      const text = Buffer.concat(out).toString('utf8');
      const cut = text.lastIndexOf('\n');
      const status = Number(text.slice(cut + 1)) || 0;
      let parsed = null;
      try { parsed = JSON.parse(text.slice(0, cut)); } catch { parsed = null; }
      end({ ok: status >= 200 && status < 300 && parsed !== null, status, body: parsed, error: said.trim() });
    });
  });
}

const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** Why the door did not answer, in words the session can act on. */
export function doorTrouble(got) {
  if (got.status === 404) return 'mc-server does not know this session: it has ended there, or the cloud environment lacks the door\'s key';
  return `mc-server did not answer (${got.status || 'no connection'}${got.error ? `: ${got.error}` : ''})`;
}

/** Sends a job and waits for it. A lost answer is asked for again under the same id, which never runs it twice. */
export async function runJob(client, request, { send = curl, wait = pause, now = Date.now, id = randomUUID() } = {}) {
  const until = now() + LIMIT_MS;
  let posted = false;
  let last = null;
  for (let failures = 0; now() < until && failures < 8;) {
    const got = posted ? await send(client, 'GET', `run/${id}`) : await send(client, 'POST', `run/${id}`, request, { seconds: 180 });
    last = got;
    if (!got.ok) {
      if (got.status === 404) break;
      failures += 1;
      await wait(Math.min(30_000, 1000 * 2 ** failures));
      continue;
    }
    failures = 0;
    if (!posted) { posted = true; continue; }
    // The door was restarted between the post and now: whether the command ran is not known, so it is not sent again.
    if (got.body.unknown) return { status: 1, stdout: '', stderr: 'mc: mc-server restarted while this ran, and whether it was carried out is not known — read mc goal show before you repeat it\n' };
    if (got.body.done) return got.body;
  }
  return { status: 1, stdout: '', stderr: `mc: ${last && !last.ok ? doorTrouble(last) : 'mc-server had no answer in time'}\n` };
}

/** The files in the goal's directory that differ from what mc-server has, as `{ path: base64 }`. */
export function changedFiles(client) {
  const files = {};
  let size = 0;
  const walk = (dir, prefix) => {
    for (const name of readdirSync(dir)) {
      const path = prefix ? `${prefix}/${name}` : name;
      if (!cloudMayWrite(path, { repos: [client.repo] })) continue;
      const stat = lstatSync(join(dir, name));
      if (stat.isDirectory()) { walk(join(dir, name), path); continue; }
      if (!stat.isFile()) continue;
      const bytes = readFileSync(join(dir, name));
      if (client.seen?.[path] === sha256(bytes)) continue;
      size += bytes.length;
      if (size > FILES_MAX) throw new Error(`more than ${FILES_MAX >> 20} MB changed in ${client.dir} — keep the evidence small`);
      files[path] = bytes.toString('base64');
    }
  };
  if (existsSync(client.dir)) walk(client.dir, '');
  return files;
}

const readBytes = (path) => { try { return readFileSync(path); } catch { return null; } };

/** The argument list with every file a flag names replaced by `@<n>`, and the contents. */
export function takeContents(argv, { read = readFileSync } = {}) {
  const contents = [];
  const sent = argv.map((arg, index) => {
    const flag = argv[index - 1] ?? '';
    if (flag !== '--file' && !/^--[a-z-]+-file$/u.test(flag)) return arg;
    contents.push(read(arg === '-' ? 0 : arg).toString('base64'));
    return `@${contents.length - 1}`;
  });
  return { sent, contents };
}

/** Pushes the clone's commits to the goal's branch and answers its head, or throws what stands in the way. */
export function pushHead(client, { git = (...args) => execFileSync('git', ['-C', client.clone, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim() } = {}) {
  const on = git('rev-parse', '--abbrev-ref', 'HEAD');
  if (on !== client.branch) throw new Error(`the clone is on ${on}; this goal's branch is ${client.branch}`);
  const head = git('rev-parse', 'HEAD');
  const remote = git('ls-remote', 'origin', `refs/heads/${client.branch}`).split(/\s/u)[0];
  if (remote !== head) {
    try { git('push', '-q', 'origin', `HEAD:refs/heads/${client.branch}`); }
    catch (error) { throw new Error(`${client.branch} could not be pushed: ${String(error.stderr || error.message).trim().split('\n').at(-1)}`); }
  }
  return head;
}

export async function forward(argv, { env = process.env, client = readCloudClient(env), stdout = process.stdout, stderr = process.stderr, job = runJob, push = pushHead } = {}) {
  if (!client) { stderr.write('mc: this cloud machine is not set up for mc (~/mc/cloud.json cannot be read)\n'); return 1; }
  const local = `${client.home}/mc`;
  try {
    const { sent, contents } = takeContents(argv);
    const order = readBytes(join(client.programme_dir, 'README.md'));
    const changed = order && client.readme && sha256(order) !== client.readme;
    const request = {
      // A path to the goal's directory here is the same place there.
      argv: sent.map((arg) => arg.replaceAll(local, client.root)), contents, head: push(client), files: changedFiles(client),
      ...(changed ? { order: { from: client.readme, text: order.toString('base64') } } : {}),
    };
    const got = await job(client, request);
    if (got.files) {
      const seen = { ...client.seen };
      for (const [path, content] of Object.entries(request.files)) seen[path] = sha256(Buffer.from(content, 'base64'));
      mkdirSync(client.dir, { recursive: true });
      for (const [path, content] of Object.entries(got.files)) {
        const bytes = Buffer.from(content, 'base64');
        writeFileSync(join(client.dir, path), bytes);
        seen[path] = sha256(bytes);
      }
      writeFileSync(env.MC_CLOUD_CLIENT, JSON.stringify({ ...client, seen, ...(changed ? { readme: sha256(order) } : {}) }, null, 2), { mode: 0o600 });
    }
    const back = (value) => String(value ?? '').replaceAll(client.root, local);
    stdout.write(back(got.stdout));
    stderr.write(back(got.stderr));
    return got.status;
  } catch (error) { stderr.write(`mc: not sent to mc-server — ${error.message}\n`); return 1; }
}

/** `mc cloud open`: fetches the goal's files and writes what every later call reads. The setup script runs it, and a session may again, to read the order anew. */
export async function openClient({ address, ticket, home, clone, at, send = curl }) {
  const got = await send({ address, ticket }, 'GET', 'open', undefined, { seconds: 180 });
  if (!got.ok) throw new Error(doorTrouble(got));
  const { files, left = [], ...facts } = got.body;
  const programmeDir = join(home, 'mc', 'programs', facts.programme);
  const dir = join(programmeDir, 'goals', facts.goal.split('/')[1]);
  const seen = {};
  mkdirSync(dir, { recursive: true });
  for (const [path, content] of Object.entries(files)) {
    if (path.split('/').some((part) => !part || part === '..')) continue;
    const to = path.startsWith('~/mc/') ? join(home, 'mc', path.slice(5)) : join(programmeDir, path);
    const bytes = Buffer.from(content, 'base64');
    mkdirSync(dirname(to), { recursive: true });
    writeFileSync(to, bytes);
    if (to.startsWith(`${dir}/`)) seen[to.slice(dir.length + 1)] = sha256(bytes);
  }
  const order = readBytes(join(programmeDir, 'README.md'));
  const client = {
    address, ticket, home, clone, dir, programme_dir: programmeDir, branch: facts.branch, repo: facts.repo, root: facts.root, goal: facts.goal,
    readme: order ? sha256(order) : null, seen,
  };
  writeFileSync(at, JSON.stringify(client, null, 2), { mode: 0o600 });
  return { client, env: facts.env, left };
}

/** Tells mc-server the session is alive before a verb that runs here, which may take long; no answer changes nothing. */
export async function stillHere(env = process.env) {
  const client = readCloudClient(env);
  if (client) await curl(client, 'POST', 'seen', {}, { seconds: 10 });
}
