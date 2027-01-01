/**
 * The door a session in the cloud reaches this server's mc through (docs/technical/mc-cloud.md).
 *
 * It listens on 127.0.0.1 only; Tailscale Funnel carries the public address to it. A request is read no further than its
 * headers until it has both the environment's key (added outside the session's machine) and a live session's ticket;
 * everything else is the same 404. A request with both may ask for four things: its goal's files, one mc command from the
 * closed list (`cloud-policy.js`), a message to the desk, and its own end. No request names a program, a path outside its
 * goal's directory, or another session.
 *
 * A command may take minutes (`mc ask`), and a request held open that long is at the mercy of every proxy between, so it
 * is a job: posted once under an id the caller made, then asked for until it is done. Posting the same id again is the
 * same job. One session's jobs run one at a time.
 */
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, posix, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { writeFileAtomic } from './atomic-write.js';
import { cloudMayWrite, cloudRefusal } from './cloud-policy.js';
import { endCloudSession, readCloudSession, sameHash, sessionOfTicket, sha256, updateCloudSession } from './cloud-registry.js';
import { addDeskMessage } from './cloud-messages.js';
import { workRoot } from './paths.js';
import { scrubProviderApiKeysFromEnv } from './runtime-secrets.js';
import { withoutSessionIdentity } from './session-role.js';

const BODY_MAX = 24 << 20;
const OUTPUT_MAX = 4 << 20;
const FILES_MAX = 60 << 20;
const JOB_LIMIT_MS = 30 * 60_000;
const WAIT_MS = 20_000;
const JOB_ID = /^[a-f0-9-]{36}$/u;
const SHA = /^[a-f0-9]{40}$/u;
/** A session's commands run one at a time; this many may wait. */
const WAITING_MAX = 8;
const MC_CLI = fileURLToPath(new URL('../mc-cli.js', import.meta.url));

/** `run(bin, args, { cwd, env, limitMs })` → `{ status, stdout, stderr }`; never rejects. */
export function runChild(bin, args, { cwd, env, limitMs = 120_000 } = {}) {
  return new Promise((resolve) => {
    let child;
    try { child = spawn(bin, args, { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] }); } catch (error) { resolve({ status: 1, stdout: '', stderr: error.message }); return; }
    const out = { stdout: [], stderr: [] };
    const size = { stdout: 0, stderr: 0 };
    for (const name of ['stdout', 'stderr']) child[name].on('data', (chunk) => { if (size[name] < OUTPUT_MAX) { out[name].push(chunk); size[name] += chunk.length; } });
    const timer = setTimeout(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); } }, limitMs); // with what it started, which else holds the pipes open
    const text = (name) => Buffer.concat(out[name]).toString('utf8');
    child.on('error', (error) => { clearTimeout(timer); resolve({ status: 1, stdout: text('stdout'), stderr: error.message }); });
    child.on('close', (status, signal) => { clearTimeout(timer); resolve({ status: status ?? 1, stdout: text('stdout'), stderr: signal ? `${text('stderr')}\nmc: ended after ${Math.round(limitMs / 60_000)} minutes\n` : text('stderr') }); });
  });
}

/**
 * Why a commit is not taken for a symlink that leads out of the worktree, or null: the verbs here read and write by path.
 * `..` is allowed only first in a target, where it climbs real directories; after a name it could climb another link.
 */
async function linkOut(git, commit) {
  const tree = await git('ls-tree', '-r', '-z', commit);
  if (tree.status !== 0 || !tree.stdout.endsWith('\0') || Buffer.byteLength(tree.stdout) >= OUTPUT_MAX) return 'the branch\'s files could not be read';
  for (const row of tree.stdout.split('\0')) {
    if (!row.startsWith('120000 ')) continue;
    const [meta, path] = row.split('\t');
    const target = (await git('cat-file', 'blob', meta.split(' ')[2])).stdout;
    const climbs = /^(?:\.\.(?:\/|$))*/u.exec(target)[0].split('..').length - 1;
    if (!target || target.startsWith('/') || climbs > path.split('/').length - 1 || target.slice(climbs * 3).split('/').includes('..') || target.split('/').includes('.git')) return `${path} is a symlink that leads out of the repository — nothing was moved`;
  }
  return null;
}

/**
 * Brings what the session has pushed into the goal's worktree here, so every mc verb reads the branch the session has.
 * Only forward: a branch that was rewritten, and a worktree with changes of its own, are refused and nothing is moved.
 */
export async function takeBranch(record, head, { run = runChild } = {}) {
  const git = (...args) => run('git', ['-C', record.worktree, ...args]);
  const fetched = await git('fetch', '-q', 'origin', `+refs/heads/${record.branch}:refs/remotes/origin/${record.branch}`);
  if (fetched.status !== 0) return `the branch could not be fetched: ${fetched.stderr.trim().split('\n').at(-1)}`;
  const remote = (await git('rev-parse', `refs/remotes/origin/${record.branch}`)).stdout.trim();
  if (head && remote !== head) return `GitHub has ${record.branch} at ${remote.slice(0, 10)} and the session is at ${head.slice(0, 10)} — push it and ask again`;
  if ((await git('rev-parse', 'HEAD')).stdout.trim() === remote) return null;
  const link = await linkOut(git, remote);
  if (link) return link;
  if ((await git('status', '--porcelain')).stdout.trim()) return 'the goal\'s worktree on mc-server has changes of its own — nothing was moved';
  const merged = await git('merge', '-q', '--ff-only', remote);
  return merged.status === 0 ? null : `${record.branch} was rewritten: it does not follow from what mc-server has — nothing was moved`;
}

/**
 * What of the work root may leave this machine because an order names it: a programme's order, designs, evidence and
 * logs (one archived too), and the desk's own designs and evidence. Nothing hidden but the archive of a programme's goals.
 */
const SENDABLE = /^(?:(?:archive\/)?programs\/[\w-][\w.-]*\/(?:README\.md|(?:designs|evidence)(?:\/.*)?|goals\/(?:goal_log\.md|(?:\.archive\/)?[\w-][\w.-]*\/LOG\.md))|martin\/(?:designs|evidence)(?:\/.*)?)$/u;
const isSendable = (path) => SENDABLE.test(path)
  && !path.replace(/^((?:archive\/)?programs\/[^/]+\/goals\/)\.archive\//u, '$1archived/').split('/').some((part) => part.startsWith('.'));
const DATED = /^\d{4}-\d\d-\d\d-(.+?)(?:\.md)?$/u;

const filesIn = (path) => { try { return readdirSync(path); } catch { return []; } };

/** Whether `text` names the dated evidence `entry`, in full or the short way orders do: *the-orders*, `the-orders/`, `-the-orders/`. */
function namesEvidence(text, entry) {
  const short = DATED.exec(entry)?.[1];
  if (!short) return false;
  return text.includes(entry) || [`*${short}*`, `\`${short}\``, `\`${short}/`, `\`-${short}/`].some((form) => text.includes(form));
}

/**
 * What an order names that may be sent, as paths under the work root, the part's own first and a whole `designs/` or
 * `evidence/` last: under its own programme, by `../` or `~/mc/` under another, and dated evidence by its short name in
 * the programmes it points to. `programme` is the order's own directory under `programs/`.
 */
export function namedInOrder(text, part, { programme, list = () => [] }) {
  const own = part ? text.split(/^(?=###? )/mu).filter((section) => new RegExp(`^### Part ${part}\\b`, 'u').test(section)).join('\n') : '';
  const home = `programs/${programme}`;
  const named = [];
  const programmes = new Set([home]);
  for (const section of [own, text]) {
    for (const [token] of section.matchAll(/(?:~\/mc\/|(?<![\w/.~-])(?:(?:\.\.\/)+|(?=(?:designs|evidence|goals)\/)))[\w./-]+/gu)) {
      const clean = token.replace(/[./]+$/u, '');
      // `..` only first, where it climbs from the order's own directory; never after a name.
      if (clean.replace(/^(?:\.\.\/)+/u, '').split('/').includes('..')) continue;
      const path = clean.startsWith('~/mc/') ? clean.slice(5) : posix.join(home, clean);
      if (!isSendable(path)) continue;
      named.push(path);
      const other = /^(?:archive\/)?programs\/[^/]+/u.exec(path)?.[0];
      if (other) programmes.add(other);
    }
    for (const from of programmes) {
      for (const entry of list(`${from}/evidence`)) if (namesEvidence(section, entry)) named.push(`${from}/evidence/${entry}`);
    }
  }
  const whole = (path) => /\/(?:designs|evidence)$/u.test(path);
  return [...new Set(named)].sort((a, b) => Number(whole(a)) - Number(whole(b)));
}

/** Whether `path` is where it says under `work`: no symlink anywhere below it, so nothing leads out. */
function standsUnder(work, path) {
  try { return realpathSync(path) === join(realpathSync(work), relative(work, path)); } catch { return false; }
}

/** The goal logs of the programme: what its Documentation goal is told to read, archived goals among them. */
function goalLogs(home) {
  const goals = join(home, 'goals');
  const of = (dir) => filesIn(dir).filter((name) => !name.startsWith('.') && lstatSync(join(dir, name), { throwIfNoEntry: false })?.isDirectory()).map((name) => join(dir, name, 'LOG.md'));
  return [join(goals, 'goal_log.md'), ...of(goals), ...of(join(goals, '.archive'))];
}

const isDocumentation = (dir) => { try { return JSON.parse(readFileSync(join(dir, 'GOAL.json'), 'utf8')).documentation === true; } catch { return false; } };

/**
 * The goal's directory and its order, as `{ path: base64 }` under `programs/<programme>/`, with what the order names and,
 * for a Documentation goal, the other goals' logs; a file outside the programme is under `~/mc/`. What did not fit is in `left`.
 */
export function goalFiles(record) {
  const home = dirname(dirname(record.dir));
  const work = dirname(dirname(home));
  const left = [];
  const files = {};
  let size = 0;
  const add = (path) => {
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat || stat.isSymbolicLink() || !standsUnder(work, path)) return;
    if (stat.isDirectory()) {
      for (const name of readdirSync(path)) {
        if (name.startsWith('.') || (path === record.dir && existsSync(join(path, name, '.git')))) continue;
        add(join(path, name));
      }
      return;
    }
    const name = path.startsWith(`${home}/`) ? path.slice(home.length + 1) : `~/mc/${path.slice(work.length + 1)}`;
    if (!stat.isFile() || files[name]) return;
    if (size + stat.size > FILES_MAX) { left.push(name); return; }
    size += stat.size;
    files[name] = readFileSync(path).toString('base64');
  };
  for (const name of ['README.md', 'PROGRAMME.json', ...(record.part ? [`designs/part-${record.part}`] : ['designs'])]) add(join(home, name));
  add(record.dir);
  if (isDocumentation(record.dir)) goalLogs(home).forEach(add);
  let order = '';
  try { order = readFileSync(join(home, 'README.md'), 'utf8'); } catch { order = ''; }
  for (const path of namedInOrder(order, record.part, { programme: basename(home), list: (dir) => filesIn(join(work, dir)) })) add(join(work, path));
  return { files, left };
}

/** Writes what the session changed in its goal's directory; the names that were not taken come back. */
function takeFiles(record, files) {
  const refused = [];
  for (const [path, content] of Object.entries(files ?? {})) {
    const to = join(record.dir, path);
    let inside = cloudMayWrite(path, { repos: record.repos }) && typeof content === 'string';
    if (inside) {
      mkdirSync(dirname(to), { recursive: true });
      inside = `${realpathSync(dirname(to))}${sep}`.startsWith(`${realpathSync(record.dir)}${sep}`) && !lstatSync(to, { throwIfNoEntry: false })?.isSymbolicLink();
    }
    if (inside) writeFileAtomic(to, Buffer.from(content, 'base64'), { mode: 0o644, dirMode: 0o755 }); else refused.push(path);
  }
  return refused;
}

/** The order the desk's round corrects: taken only from it, and only over the text it was given. */
function takeOrder(record, order) {
  if (!order) return null;
  if (record.role !== 'desk-round') return 'only the desk\'s round changes the order (README.md)';
  const path = join(dirname(dirname(record.dir)), 'README.md');
  if (sha256(readFileSync(path)) !== order.from) return 'README.md changed on mc-server meanwhile — read it again (mc cloud open) and make the correction there';
  writeFileAtomic(path, Buffer.from(order.text, 'base64'), { mode: 0o644, dirMode: 0o755 });
  return null;
}

const fileFlag = (arg) => arg === '--file' || /^--[a-z-]+-file$/u.test(arg);

/** `argv` with each `@<n>` after a file flag put as a file here; a path the session wrote itself is never opened. */
export function placeFiles(argv, contents, dir) {
  return argv.map((arg, index) => {
    if (index === 0 || !fileFlag(argv[index - 1])) return arg;
    const at = /^@(\d+)$/u.exec(arg);
    const text = at ? contents?.[Number(at[1])] : undefined;
    if (typeof text !== 'string') throw new Error(`${argv[index - 1]} came without its text`);
    const path = join(dir, `file-${at[1]}`);
    writeFileSync(path, Buffer.from(text, 'base64'), { mode: 0o600 });
    return path;
  });
}

/** One command, start to end: `{ status, stdout, stderr, files }`. */
export async function runForCloud(record, request, { env = process.env, run = runChild, node = process.execPath, cli = MC_CLI } = {}) {
  const say = (status, stderr) => ({ status, stdout: '', stderr: `mc: ${stderr}\n` });
  const argv = request.argv;
  if (!Array.isArray(argv) || !argv.length || argv.length > 200 || argv.some((arg) => typeof arg !== 'string' || arg.includes('\0'))) return say(2, 'the command could not be read');
  const refused = cloudRefusal(argv, record, { root: workRoot(env) });
  if (refused) return say(2, refused);
  if (request.head != null) {
    if (!SHA.test(request.head)) return say(2, 'the head is no commit');
    const why = await takeBranch(record, request.head, { run });
    if (why) return say(1, why);
  }
  const left = takeFiles(record, request.files);
  if (left.length) return say(1, `not taken into the goal's directory: ${left.join(', ')}`);
  const scratch = record.env?.MC_SCRATCH && existsSync(record.env.MC_SCRATCH) ? record.env.MC_SCRATCH : join(workRoot(env), 'scratch');
  mkdirSync(scratch, { recursive: true });
  const dir = mkdtempSync(join(scratch, 'cloud-'));
  try {
    let placed;
    try { placed = placeFiles(argv, request.contents, dir); } catch (error) { return say(2, error.message); }
    // Last, so a request refused for anything else leaves the order, and the client's reading of it, as they were.
    const order = takeOrder(record, request.order);
    if (order) return say(1, order);
    const childEnv = scrubProviderApiKeysFromEnv({ ...withoutSessionIdentity(env), ...record.env, MC_HEADLESS: '1', MC_CLOUD_SESSION: record.id });
    const ran = await run(node, [cli, ...placed], { cwd: record.worktree, env: childEnv, limitMs: JOB_LIMIT_MS });
    const files = {};
    for (const name of ['GOAL.json', 'LOG.md', 'REVIEW.md']) { try { files[name] = readFileSync(join(record.dir, name)).toString('base64'); } catch { /* not there */ } }
    return { ...ran, files };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

export function createDoor({ keyHash, env = process.env, now = () => new Date(), log = () => {}, run = runForCloud } = {}) {
  const jobs = new Map();
  const queues = new Map();
  const waiting = new Map();
  // What was refused, counted and written once a minute: the public address is knocked on all day.
  let knocks = 0;
  const flush = setInterval(() => { if (knocks) log(`${knocks} request(s) refused`); knocks = 0; for (const [id, job] of jobs) if (job.done && now().getTime() - job.done > 3_600_000) jobs.delete(id); }, 60_000);
  flush.unref?.();

  const answer = (res, status, body) => { res.writeHead(status, { 'content-type': 'application/json', connection: 'close' }); res.end(JSON.stringify(body)); };
  const body = (req) => new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => { size += chunk.length; if (size > BODY_MAX) { reject(new Error('too large')); req.destroy(); } else chunks.push(chunk); });
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch (error) { reject(error); } });
    req.on('error', reject);
  });

  function start(record, id, request) {
    const key = `${record.id}:${id}`;
    if (jobs.has(key)) return true;
    // Taken before the door was last started: whether it ran is not known, and it is not run twice.
    if (readCloudSession(record.id, env)?.jobs?.includes(id)) return true;
    if ((waiting.get(record.id) ?? 0) >= WAITING_MAX) return false;
    waiting.set(record.id, (waiting.get(record.id) ?? 0) + 1);
    updateCloudSession(record.id, (live) => ({ jobs: [...(live.jobs ?? []), id].slice(-100) }), env);
    const job = { result: null, done: null, waiters: [] };
    jobs.set(key, job);
    const turn = (queues.get(record.id) ?? Promise.resolve()).then(async () => {
      // The session may have ended while this waited its turn.
      const live = readCloudSession(record.id, env);
      const t0 = now().getTime();
      try { job.result = live && live.state !== 'ended' ? await run(live, request, { env }) : { status: 1, stdout: '', stderr: 'mc: this session has ended\n' }; }
      catch (error) { job.result = { status: 1, stdout: '', stderr: `mc: the command failed on mc-server: ${error.message}\n` }; }
      job.done = now().getTime();
      waiting.set(record.id, waiting.get(record.id) - 1);
      // The verb and its first word, never an argument: a flag's value is the session's text.
      log(`${record.id} ${record.goal} mc ${(request.argv ?? []).slice(0, 2).filter((word) => /^[a-z-]+$/u.test(word)).join(' ')} exit ${job.result.status} ${Math.round((job.done - t0) / 1000)} s`);
      for (const wake of job.waiters.splice(0)) wake();
    });
    queues.set(record.id, turn);
    return true;
  }

  const server = createServer({ maxHeaderSize: 16_384, headersTimeout: 10_000, requestTimeout: 120_000 }, async (req, res) => {
    const known = sameHash(sha256(req.headers.authorization ?? ''), keyHash);
    const record = known ? sessionOfTicket(req.headers['x-mc-ticket'], env) : null;
    const [, root, verb, id, more] = String(req.url).split('/');
    if (!record || root !== 'mc-cloud' || more !== undefined) { knocks += 1; res.writeHead(404, { connection: 'close' }); res.end('not found\n'); return; }
    try {
      updateCloudSession(record.id, (live) => (live.state === 'ended' ? {} : { seen: now().toISOString(), state: 'open', runs: live.runs + (req.method === 'POST' && verb === 'run' ? 1 : 0) }), env);
      if (req.method === 'POST' && verb === 'run' && JOB_ID.test(id ?? '')) {
        const request = await body(req);
        const readable = request && typeof request === 'object' && Array.isArray(request.argv) && request.argv.every((arg) => typeof arg === 'string');
        const taken = readable && start(record, id, request);
        answer(res, taken ? 202 : readable ? 429 : 400, { ok: Boolean(taken) });
        return;
      }
      if (req.method === 'GET' && verb === 'run' && JOB_ID.test(id ?? '')) {
        const job = jobs.get(`${record.id}:${id}`);
        if (!job) { answer(res, 200, { unknown: true }); return; }
        if (!job.done) await new Promise((resolve) => { const timer = setTimeout(resolve, WAIT_MS); job.waiters.push(() => { clearTimeout(timer); resolve(); }); });
        answer(res, 200, job.done ? { done: true, ...job.result } : { done: false });
        return;
      }
      if (req.method === 'GET' && verb === 'open') {
        const { MC_ROLE, MC_PROGRAMME, MC_GOAL, MC_REPO, MC_TOOL, MC_MODEL, MC_REVIEW_HEAD, MC_REVIEW_PR, MC_REVIEW_SEEN } = record.env ?? {};
        answer(res, 200, { goal: record.goal, programme: MC_PROGRAMME, branch: record.branch, repo: record.repo, root: workRoot(env), env: { MC_ROLE, MC_PROGRAMME, MC_GOAL, MC_REPO, MC_TOOL, MC_MODEL, MC_REVIEW_HEAD, MC_REVIEW_PR, MC_REVIEW_SEEN }, ...goalFiles(record) });
        return;
      }
      if (req.method === 'POST' && verb === 'message') { const said = await body(req); const message = addDeskMessage({ session: record, text: said?.text, now: now(), env }); answer(res, message ? 200 : 400, message ? { ok: true, id: message.id } : { ok: false }); return; }
      if (req.method === 'POST' && verb === 'seen') { answer(res, 200, { ok: true }); return; }
      if (req.method === 'POST' && verb === 'end') { await queues.get(record.id); endCloudSession(record.id, 'the session ended itself', env, now()); answer(res, 200, { ok: true }); return; }
      answer(res, 404, { ok: false });
    } catch (error) { log(`${record.id} request failed: ${error.message}`); if (!res.headersSent) answer(res, 400, { ok: false }); else res.end(); }
  });
  server.maxConnections = 64;
  server.busy = () => [...jobs.values()].some((job) => !job.done);
  server.on('close', () => clearInterval(flush));
  return server;
}
