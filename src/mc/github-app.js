/**
 * The GitHub App mc-server works through instead of a person's login.
 *
 * Off (no `<dir>/on.json`) nothing here is between git or `gh` and the machine's own login.
 * `mc gh-app on` writes a `gh` into `<dir>/bin`, which fetches the app's installation token
 * and starts the real `gh` with it, and makes that same `gh` git's credential helper. So both
 * ask for the token at each call. The token lasts an hour and is held in `<dir>/token.json`,
 * beside the private key it is made from, until ten minutes before it ends.
 */
import { createSign } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const APP_ID = '6389288';
/** One repository the app is installed on; the token covers all three of its installation. */
export const APP_REPOSITORY = 'martinforsberg81/memoro';
/** The words of a refused key, on the page and in what `gh` prints. */
export const KEY_REFUSED = 'app key refused';
export const NEW_KEY = 'put a new key in ~/.memoro/github-app/';
/** A held token with less than this left is renewed. */
export const RENEW_MS = 10 * 60_000;
/** git's setting for who answers for github.com. */
export const GIT_HELPER_KEY = 'credential.https://github.com.helper';
export const TOKEN_SCRIPT = fileURLToPath(new URL('./github-app-token.js', import.meta.url));

export const appDir = (env = process.env) => join(env.HOME || homedir(), '.memoro', 'github-app');
export const appBin = (env = process.env) => join(appDir(env), 'bin');
const switchFile = (env) => join(appDir(env), 'on.json');
const tokenFile = (env) => join(appDir(env), 'token.json');
export const appOn = (env = process.env) => existsSync(switchFile(env));

/**
 * `<dir>/bin` ahead of the rest of PATH, so every process mc starts finds the app's `gh` there
 * from the moment the new way is turned on. Until then the directory holds nothing.
 */
export function appOnPath(env = process.env) {
  const bin = appBin(env);
  const rest = String(env.PATH || '').split(delimiter).filter(Boolean);
  if (rest.length && !rest.includes(bin)) env.PATH = [bin, ...rest].join(delimiter);
  return env;
}

export class AppKeyRefused extends Error {
  constructor(why) {
    super(`${KEY_REFUSED} (${why}) — ${NEW_KEY}`);
    this.name = 'AppKeyRefused';
  }
}

function readJson(path) {
  try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; }
}

function writeWhole(path, text, mode) {
  const next = `${path}.${process.pid}`;
  writeFileSync(next, text, { mode });
  chmodSync(next, mode);
  renameSync(next, path);
}

/** The newest `.pem` in the app's directory: a new key is taken up by being put there. */
export function newestKey(env = process.env) {
  const dir = appDir(env);
  let names = [];
  try { names = readdirSync(dir).filter((name) => name.endsWith('.pem')); } catch { /* no directory, no key */ }
  const [newest] = names
    .map((name) => ({ name, path: join(dir, name), mtime: statSync(join(dir, name)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime || b.name.localeCompare(a.name));
  if (!newest) throw new AppKeyRefused('there is no .pem key');
  return { name: newest.name, path: newest.path, id: `${newest.name}:${newest.mtime}` };
}

function appAssertion(pem, seconds) {
  const part = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const body = `${part({ alg: 'RS256', typ: 'JWT' })}.${part({ iat: seconds - 60, exp: seconds + 540, iss: APP_ID })}`;
  return `${body}.${createSign('RSA-SHA256').update(body).sign(pem, 'base64url')}`;
}

/**
 * The installation token, held or fetched. `fresh` asks GitHub whatever is held, which is how a
 * key that was withdrawn is found before the held token ends. Throws `AppKeyRefused` for the key
 * and a plain Error for GitHub being away.
 */
export async function appToken({ env = process.env, fetchImpl = fetch, now = Date.now, fresh = false, keep = true } = {}) {
  const key = newestKey(env);
  if (!fresh) {
    const held = readJson(tokenFile(env));
    if (held?.key === key.id && Date.parse(held.expires_at) - now() > RENEW_MS) return held;
  }
  let assertion;
  try { assertion = appAssertion(readFileSync(key.path, 'utf8'), Math.floor(now() / 1000)); }
  catch { throw new AppKeyRefused(`${key.name} cannot be read as a private key`); }
  // A test's fake GitHub; honoured in test mode only, so nothing else can redirect the assertion.
  const api = (env.MC_TEST_MODE === '1' && env.MC_GITHUB_API) || 'https://api.github.com';
  const ask = async (method, path) => {
    let response;
    try {
      response = await fetchImpl(`${api}${path}`, {
        method,
        headers: { authorization: `Bearer ${assertion}`, accept: 'application/vnd.github+json', 'user-agent': 'mc' },
        signal: AbortSignal.timeout(10_000),
      });
    } catch (error) {
      throw new Error(`error connecting to api.github.com for the app's token (${error?.cause?.code || error?.name || 'failed'})`);
    }
    if (response.status === 401) throw new AppKeyRefused('GitHub answered 401');
    if (!response.ok) throw new Error(`GitHub answered ${response.status} when asked for the app's token`);
    return response.json();
  };
  const installation = await ask('GET', `/repos/${APP_REPOSITORY}/installation`);
  const made = await ask('POST', `/app/installations/${installation.id}/access_tokens`);
  const held = { token: made.token, expires_at: made.expires_at, key: key.id };
  if (keep) writeWhole(tokenFile(env), `${JSON.stringify(held)}\n`, 0o600);
  return held;
}

const quoted = (text) => `'${String(text).replaceAll("'", "'\\''")}'`;

/**
 * The `gh` of the new way. The token is in the environment of the one `gh` process it starts and
 * nowhere else: not in an argument, and not in the caller's environment. A caller that names its
 * own token keeps it, as with `gh` itself.
 */
export function ghShim({ bin, real, node, script }) {
  return `#!/bin/sh
# Written by \`mc gh-app on\`: gh signed in as the GitHub App, with a token asked for at each call.
real=
old_ifs=$IFS
IFS=:
for d in $PATH; do
  [ "$d" = ${quoted(bin)} ] && continue
  if [ -f "$d/gh" ] && [ -x "$d/gh" ]; then real="$d/gh"; break; fi
done
IFS=$old_ifs
[ -n "$real" ] || real=${quoted(real)}
[ -n "$GH_TOKEN$GITHUB_TOKEN" ] && exec "$real" "$@"
node=${quoted(node)}
[ -x "$node" ] || node=node
GH_TOKEN=$("$node" ${quoted(script)}) || exit 1
export GH_TOKEN
exec "$real" "$@"
`;
}

const realGit = (args, env) => spawnSync('git', args, { env, encoding: 'utf8' });

/** git's global values of the helper setting, in order; none is an empty list. */
function heldHelpers(git, env) {
  const got = git(['config', '--global', '-z', '--get-all', GIT_HELPER_KEY], env);
  if (got.status === 1) return [];
  if (got.status !== 0) throw new Error(`git config could not be read: ${String(got.stderr).trim()}`);
  return String(got.stdout).split('\0').slice(0, -1);
}

function setHelpers(git, env, values) {
  const cleared = git(['config', '--global', '--unset-all', GIT_HELPER_KEY], env);
  // 5: there was nothing to unset.
  if (cleared.status !== 0 && cleared.status !== 5) throw new Error(`git config could not be written: ${String(cleared.stderr).trim()}`);
  for (const value of values) {
    const added = git(['config', '--global', '--add', GIT_HELPER_KEY, value], env);
    if (added.status !== 0) throw new Error(`git config could not be written: ${String(added.stderr).trim()}`);
  }
}

/** The `gh` further down PATH than the app's own. */
function ghBeyond(env) {
  const bin = appBin(env);
  for (const dir of String(env.PATH || '').split(delimiter)) {
    if (!dir || dir === bin) continue;
    const file = join(dir, 'gh');
    try { if (statSync(file).isFile() && (statSync(file).mode & 0o111)) return file; } catch { /* not there */ }
  }
  return null;
}

/**
 * Turn the new way on. A token is fetched first: with a key GitHub refuses, or GitHub away,
 * nothing is changed. What git's setting held is kept for `turnOff`.
 */
export async function turnOn({ env = process.env, fetchImpl = fetch, git = realGit, now = Date.now } = {}) {
  await appToken({ env, fetchImpl, now, fresh: true });
  const real = ghBeyond(env);
  if (!real) throw new Error('there is no gh on PATH');
  const bin = appBin(env);
  const shim = join(bin, 'gh');
  mkdirSync(bin, { recursive: true, mode: 0o700 });
  writeWhole(shim, ghShim({ bin, real, node: process.execPath, script: TOKEN_SCRIPT }), 0o755);
  // A second `on` keeps what the first one found, not its own setting.
  const before = readJson(switchFile(env));
  const held = before?.git ?? heldHelpers(git, env);
  const since = before?.since ?? new Date(now()).toISOString();
  writeWhole(switchFile(env), `${JSON.stringify({ since, git: held })}\n`, 0o600);
  setHelpers(git, env, ['', `!${quoted(shim)} auth git-credential`]);
  return { since, shim, real };
}

/** Back to the machine's own login: git's setting as it was, and no `gh` of ours. */
export function turnOff({ env = process.env, git = realGit } = {}) {
  const held = readJson(switchFile(env));
  if (!appOn(env)) return { wasOn: false };
  if (!Array.isArray(held?.git)) throw new Error(`${switchFile(env)} cannot be read — set git's ${GIT_HELPER_KEY} by hand, then remove the file and ${appBin(env)}`);
  setHelpers(git, env, held.git);
  rmSync(join(appBin(env), 'gh'), { force: true });
  rmSync(tokenFile(env), { force: true });
  rmSync(switchFile(env), { force: true });
  return { wasOn: true };
}

/** What `mc gh-app status` says: the switch, the key and whether GitHub takes it. Never a token. */
export async function appStatus({ env = process.env, fetchImpl = fetch, now = Date.now } = {}) {
  const held = readJson(switchFile(env));
  const status = { on: appOn(env), since: held?.since ?? null, key: null, problem: null };
  try {
    status.key = newestKey(env).name;
    await appToken({ env, fetchImpl, now, fresh: true, keep: status.on });
  } catch (error) { status.problem = error.message; }
  return status;
}
