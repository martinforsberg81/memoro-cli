/**
 * `mc cloud` — sessions in Claude Code's cloud: the settings, the door they reach this server through, and what they and
 * the desk say to each other (docs/technical/mc-cloud.md).
 *
 * Settings, the door and a reply are a person's or the interactive desk's; `watch` is the runner's child; `open`,
 * `message` and `end` are run on the cloud machine.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { scanArgs } from './flags.js';
import { commandUsage } from '../command-help.js';
import { CLOUD_KINDS, DOOR_PORT, cloudKeyPath, readCloudConfig, writeCloudConfig } from '../cloud-config.js';
import { answerDeskMessage, listDeskMessages, readDeskMessage } from '../cloud-messages.js';
import { listCloudSessions, readCloudSession, sha256 } from '../cloud-registry.js';

const CLI = fileURLToPath(new URL('../../mc-cli.js', import.meta.url));
export const DOOR_UNIT = 'mc-cloud-door.service';

const none = ({ positional }) => (positional.length ? `unexpected ${positional.join(' ')}` : null);
const atMostOne = ({ positional }) => (positional.length > 1 ? 'one value, not several' : null);
/** Each subcommand and the scan it is read with; help-routes.test.js walks the help with it. */
export const ROUTES = {
  '': { booleans: ['--json'], check: none },
  lanes: { check: (scanned) => atMostOne(scanned) ?? (scanned.positional.length && !/^\d+$/u.test(scanned.positional[0]) ? 'lanes takes a number' : null) },
  kinds: { check: ({ positional }) => { const odd = positional.find((kind) => !CLOUD_KINDS.includes(kind)); return odd ? `${odd} is no kind — ${CLOUD_KINDS.join(', ')}` : null; } },
  set: { strictValues: ['--address', '--environment'], check: none },
  door: { check: ({ positional }) => (positional.length === 1 && ['on', 'off', 'serve'].includes(positional[0]) ? null : 'door takes on, off or serve') },
  watch: { strictValues: ['--prompt', '--bin', '--name', '--model', '--effort', '--environment'], check: ({ positional, flags }) => (positional.length === 1 && flags.prompt ? null : 'watch takes a session and --prompt') },
  open: { strictValues: ['--clone', '--bin'], check: none },
  message: { strictValues: ['--text', '--file'], check: ({ flags, positional }) => none({ positional }) ?? (Boolean(flags.text) !== Boolean(flags.file) ? null : 'give --text or --file') },
  messages: { booleans: ['--all', '--json'], check: none },
  reply: { strictValues: ['--text', '--file'], check: ({ flags, positional }) => (positional.length === 1 && Boolean(flags.text) !== Boolean(flags.file) ? null : 'reply takes a message or session, and --text or --file') },
  end: { check: none },
};

const operator = (env) => env.MC_HEADLESS !== '1' && (!env.MC_ROLE || env.MC_ROLE === 'martin') && !env.MC_CLOUD_CLIENT;

export async function run(argv, deps = {}) {
  const stdout = deps.stdout || process.stdout;
  const stderr = deps.stderr || process.stderr;
  const env = deps.env || process.env;
  const say = (line) => stdout.write(`${line}\n`);
  const fail = (text, code = 1) => { stderr.write(`mc: ${text}\n`); return code; };
  const verb = Object.hasOwn(ROUTES, argv[0] ?? '') ? argv[0] ?? '' : argv[0]?.startsWith('--') ? '' : null;
  if (verb === null) { stderr.write(`mc: no mc cloud ${argv[0]}\n${usage()}`); return 2; }
  const scanned = scanArgs(verb ? argv.slice(1) : argv, ROUTES[verb]);
  const refused = scanned.error || ROUTES[verb].check(scanned);
  if (refused) { stderr.write(`mc: ${refused}\n${usage()}`); return 2; }
  const { flags, positional } = scanned;
  const text = () => (flags.file ? readFileSync(flags.file === '-' ? 0 : flags.file, 'utf8') : flags.text);
  const changes = (['lanes', 'kinds'].includes(verb) && positional.length) || verb === 'reply' || (verb === 'set' && (flags.address || flags.environment)) || (verb === 'door' && positional[0] !== 'serve');
  if (changes && !operator(env)) return fail(`mc cloud ${verb} is a person's or the desk's`, 2);

  if (verb === '') return show({ flags, env, say });
  if (verb === 'lanes' || verb === 'kinds' || verb === 'set') {
    const change = verb === 'lanes' ? { lanes: Number(positional[0]) } : verb === 'kinds' ? { kinds: [...new Set(positional)] } : Object.fromEntries(['address', 'environment'].filter((name) => flags[name]).map((name) => [name, flags[name]]));
    let config;
    try { config = positional.length || flags.address || flags.environment ? writeCloudConfig(change) : readCloudConfig(); } catch (error) { return fail(error.message, 2); }
    say(verb === 'set' ? `address ${config.address ?? 'not set'} · environment ${config.environment ?? 'not set'}` : verb === 'lanes' ? `cloud lanes ${config.lanes}, beside the lanes on this machine (mc run lanes)` : `in the cloud: ${config.kinds.join(', ')}`);
    return 0;
  }
  if (verb === 'door') return positional[0] === 'serve' ? serve({ env, deps }) : door(positional[0], { env, say, fail, deps });
  if (verb === 'watch') {
    const { watchCloud } = await import('../cloud-watch.js');
    return watchCloud({ id: positional[0], promptPath: flags.prompt, bin: flags.bin ?? 'claude', name: flags.name ?? 'mc', model: flags.model ?? 'sonnet', effort: flags.effort, environment: flags.environment });
  }
  if (verb === 'messages') {
    const messages = listDeskMessages({ all: flags.all, env });
    if (flags.json) { say(JSON.stringify(messages, null, 2)); return 0; }
    if (!messages.length) say(flags.all ? 'no messages' : 'no unanswered messages');
    for (const message of messages) say(`${message.id} · ${message.goal} · ${message.role}${message.url ? ` · ${message.url}` : ''}\n${message.text}${message.answered ? `\n→ ${message.answer}` : ''}\n`);
    return 0;
  }
  if (verb === 'reply') {
    const message = readDeskMessage(positional[0], env);
    const session = readCloudSession(message?.session ?? positional[0], env);
    if (message && (!session || session.state === 'ended')) {
      answerDeskMessage(message.id, text().trim(), { env });
      say(`noted — ${message.goal}'s cloud session has ended, so nothing was sent`);
      return 0;
    }
    if (!session?.cloud_session) return fail(`no message or cloud session ${positional[0]}`);
    if (session.state === 'ended') return fail(`${session.goal}'s cloud session has ended (${session.reason}) — nothing was sent`);
    const said = text().trim();
    const words = `The desk on mc-server ${message ? `answers your message (“${message.text.slice(0, 120)}”)` : 'says'}: ${said}`;
    const sent = (deps.send || sendToCloud)(session, words);
    if (!sent.ok) return fail(`not sent: ${sent.error}`);
    if (message) answerDeskMessage(message.id, said, { env });
    say(`sent to ${session.goal} · ${session.url}`);
    return 0;
  }

  // On the cloud machine.
  const forwarding = await import('../cloud-forward.js');
  if (verb === 'open') {
    const known = forwarding.readCloudClient(env);
    const clone = flags.clone ?? known?.clone;
    const ticket = env.MC_CLOUD_TICKET || known?.ticket;
    const address = env.MC_CLOUD_ADDRESS || known?.address;
    if (!clone || !ticket || !address) return fail('mc cloud open runs on a cloud machine, from its setup');
    const home = known?.home ?? homedir();
    const at = env.MC_CLOUD_CLIENT || join(home, 'mc', 'cloud.json');
    try {
      const { client, env: identity, left } = await forwarding.openClient({ address, ticket, home, clone, at });
      const link = join(client.dir, client.repo);
      if (!existsSync(link)) symlinkSync(clone, link);
      if (flags.bin) writeWrapper({ bin: flags.bin, home, at, identity, link, repo: client.repo });
      say(`${client.goal} · ${client.dir}`);
      if (left.length) say(`not fetched, more than one start carries: ${left.join(', ')}`);
      return 0;
    } catch (error) { return fail(error.message); }
  }
  const client = forwarding.readCloudClient(env);
  if (!client) return fail(`mc cloud ${verb} is for a session in the cloud`, 2);
  if (verb === 'message') {
    const got = await forwarding.curl(client, 'POST', 'message', { text: text() });
    if (!got.ok) return fail(got.status === 400 ? 'the message is empty or longer than 8000 characters' : forwarding.doorTrouble(got));
    say('sent to the desk — go on; an answer, if one comes, arrives in this session');
    return 0;
  }
  let head;
  try { head = forwarding.pushHead(client); } catch (error) { return fail(error.message); }
  const got = await forwarding.curl(client, 'POST', 'end', {}, { seconds: 180 });
  // The runner ends a review or a mend itself once its verdict is given.
  if (got.status === 404) { say('ended already'); return 0; }
  if (!got.ok) return fail(forwarding.doorTrouble(got));
  say(`ended — mc-server has ${head.slice(0, 10)}`);
  return 0;
}

const shellWord = (value) => `'${String(value).replaceAll("'", "'\\''")}'`;

/** The `mc` of a cloud machine: this checkout, with the session's identity and the way to mc-server. */
export function writeWrapper({ bin, home, at, identity, link, repo }) {
  const root = join(home, 'mc');
  const env = { MC_WORK_ROOT: root, MC_CLOUD_CLIENT: at, MC_HEADLESS: '1', MC_WORKAREA: link, MC_SCRATCH: join(root, 'scratch'), ...(repo === 'memoro' ? { MC_LEGAL_MEMORO: link } : {}), ...Object.fromEntries(Object.entries(identity).filter(([, value]) => value)) };
  const lines = Object.entries(env).map(([name, value]) => `export ${name}=${shellWord(value)}`);
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'mc'), `#!/usr/bin/env bash\nexport PATH=${shellWord(bin)}:"$PATH"\n${lines.join('\n')}\nexec node ${shellWord(CLI)} "$@"\n`);
  chmodSync(join(bin, 'mc'), 0o755);
}

function show({ flags, env, say }) {
  const config = readCloudConfig();
  const sessions = listCloudSessions(env).filter((session) => session.state !== 'ended');
  const waiting = listDeskMessages({ env }).length;
  if (flags.json) { say(JSON.stringify({ ...config, sessions: sessions.map(({ ticket_sha256: _hash, env: _env, ...rest }) => rest), messages: waiting }, null, 2)); return 0; }
  say(`cloud lanes ${config.lanes} · ${config.kinds.join(', ')}${config.ready ? '' : ' · nothing starts: set --address and --environment'}`);
  for (const session of sessions) say(`  ${session.goal} · ${session.kind} · ${session.state}${session.seen ? ` · last heard ${session.seen}` : ''}${session.url ? ` · ${session.url}` : ''}`);
  if (waiting) say(`${waiting} unanswered message${waiting === 1 ? '' : 's'} — mc cloud messages`);
  return 0;
}

function sendToCloud(session, words) {
  const sent = spawnSync('claude', ['-p', words, '--cloud', session.cloud_session, '--output-format', 'json'], { encoding: 'utf8', timeout: 60_000, cwd: session.worktree });
  try { const answer = JSON.parse(sent.stdout); return answer.ok ? { ok: true } : { error: answer.error }; } catch { return { error: (sent.stderr || sent.error?.message || 'claude gave no answer').trim() }; }
}

/** The code the door runs on, as one hash: when it changes on disk and nothing is running, the door ends and systemd starts the new one. */
function doorCode() {
  const dir = dirname(fileURLToPath(new URL('../cloud-door.js', import.meta.url)));
  const hash = createHash('sha256');
  for (const name of readdirSync(dir).filter((file) => /^cloud-.*\.js$/u.test(file)).sort()) hash.update(readFileSync(join(dir, name)));
  return hash.digest('hex');
}

async function serve({ env, deps }) {
  const { createDoor } = await import('../cloud-door.js');
  let key = '';
  try { key = readFileSync(cloudKeyPath(), 'utf8').trim(); } catch { key = ''; }
  if (key.length < 32) { process.stderr.write(`mc: no key in ${cloudKeyPath()} — the door does not open without one\n`); return 1; }
  const log = (line) => process.stdout.write(`${new Date().toISOString()} ${line}\n`);
  const server = createDoor({ keyHash: sha256(`Bearer ${key}`), env, log });
  const code = doorCode();
  return new Promise((resolve) => {
    const timer = setInterval(() => { if (doorCode() !== code && !server.busy()) { log('new code — starting again'); server.close(() => resolve(0)); server.closeAllConnections(); } }, 30_000);
    server.on('close', () => clearInterval(timer));
    server.on('error', (error) => { clearInterval(timer); process.stderr.write(`mc: the door did not open: ${error.message}\n`); resolve(1); });
    server.listen(deps.port ?? DOOR_PORT, '127.0.0.1', () => log(`open on 127.0.0.1:${deps.port ?? DOOR_PORT}`));
  });
}

function door(state, { env, say, fail, deps }) {
  const systemctl = deps.systemctl || ((...args) => spawnSync('systemctl', ['--user', ...args], { encoding: 'utf8' }));
  const path = join(env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'systemd', 'user', DOOR_UNIT);
  if (state === 'on') {
    if (!existsSync(cloudKeyPath())) return fail(`put the environment's key in ${cloudKeyPath()} first (mode 600)`);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, [
      '[Unit]', 'Description=mc: the door sessions in the cloud reach this server through', '',
      '[Service]', `ExecStart="${process.execPath}" "${CLI}" cloud door serve`, `Environment="PATH=${env.PATH}"`, 'Restart=always', 'RestartSec=5', 'MemoryHigh=1G', '',
      '[Install]', 'WantedBy=default.target', '',
    ].join('\n'));
    systemctl('daemon-reload');
    const started = systemctl('enable', '--now', DOOR_UNIT);
    if (started.status !== 0) return fail(`the door did not start: ${(started.stderr || '').trim()}`);
    say(`the door is open on 127.0.0.1:${DOOR_PORT}; Tailscale Funnel carries the public address to it (mc cloud set --address)`);
    return 0;
  }
  const stopped = systemctl('disable', '--now', DOOR_UNIT);
  if (stopped.status !== 0) return fail(`the door did not stop: ${(stopped.stderr || '').trim()}`);
  say('the door is closed — sessions in the cloud get no answer');
  return 0;
}

export function usage() {
  return commandUsage('cloud');
}
