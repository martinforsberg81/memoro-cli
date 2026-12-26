/**
 * The GitHub App mc-server works through instead of a person's login.
 *
 * Off (no `<dir>/on.json`) nothing here is between git or `gh` and the machine's own login.
 * `mc gh-app on` writes a `gh` into `<dir>/bin`, which fetches the app's installation token
 * and starts the real `gh` with it, makes that same `gh` git's credential helper, and points
 * `~/.local/bin/gh` at it. So both ask for the token at each call. It is that link and not a
 * PATH entry of mc's own, because a login or interactive shell puts `~/.local/bin` ahead of
 * whatever PATH it was given, and a `gh` there would sign in as the person again. The token
 * lasts an hour and is held in `<dir>/token.json`, beside the private key it is made from,
 * until ten minutes before it ends.
 */
import { createSign } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, realpathSync, renameSync, rmSync, statSync,
  symlinkSync, writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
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
const appGh = (env) => join(appDir(env), 'bin', 'gh');
/** Where every shell, session and unit of the machine finds `gh` first, beside `mc` itself. */
export const ghLink = (env = process.env) => join(env.HOME || homedir(), '.local', 'bin', 'gh');
const switchFile = (env) => join(appDir(env), 'on.json');
const tokenFile = (env) => join(appDir(env), 'token.json');
export const appOn = (env = process.env) => existsSync(switchFile(env));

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
  // A token that could not be held is as good as one that was: the next call asks again.
  if (keep) try { writeWhole(tokenFile(env), `${JSON.stringify(held)}\n`, 0o600); } catch { /* asked for again */ }
  return held;
}

const quoted = (text) => `'${String(text).replaceAll("'", "'\\''")}'`;

/**
 * The `gh` of the new way. The token is in the environment of the one `gh` process it starts and
 * nowhere else: not in an argument, and not in the caller's environment. A caller that names its
 * own token keeps it, as with `gh` itself.
 */
export function ghShim({ shim, real, node, script }) {
  return `#!/bin/sh
# Written by \`mc gh-app on\`: gh signed in as the GitHub App, with a token asked for at each call.
real=${quoted(real)}
if [ ! -x "$real" ]; then
  real=
  old_ifs=$IFS
  IFS=:
  for d in $PATH; do
    [ "$d/gh" -ef ${quoted(shim)} ] && continue
    if [ -f "$d/gh" ] && [ -x "$d/gh" ]; then real="$d/gh"; break; fi
  done
  IFS=$old_ifs
  [ -n "$real" ] || { echo 'mc: there is no gh but the one mc gh-app on wrote' >&2; exit 127; }
fi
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

const executable = (file) => { try { const at = statSync(file); return at.isFile() && (at.mode & 0o111) !== 0; } catch { return false; } };
const same = (a, b) => { try { return realpathSync(a) === realpathSync(b); } catch { return false; } };
/** Whether `~/.local/bin/gh` is the link `mc gh-app on` made. */
const linked = (env) => { try { return readlinkSync(ghLink(env)) === appGh(env); } catch { return false; } };

function setLink(link, target) {
  const next = `${link}.${process.pid}`;
  symlinkSync(target, next);
  renameSync(next, link);
}

/**
 * What `~/.local/bin/gh` points at (null: there is none) and the real `gh`. Throws where a link
 * there would not be the `gh` a process finds, or would take the place of a file.
 */
function foundGh(env) {
  const link = ghLink(env);
  const dirs = String(env.PATH || '').split(delimiter).filter(Boolean).map((dir) => resolve(dir));
  const at = dirs.indexOf(dirname(link));
  if (at === -1) throw new Error(`${dirname(link)} is not on PATH, so gh would not be found there`);
  const ahead = dirs.slice(0, at).map((dir) => join(dir, 'gh')).find((file) => executable(file) && !same(file, link));
  if (ahead) throw new Error(`${ahead} is found before ${link}`);
  let target = null;
  const held = lstatSync(link, { throwIfNoEntry: false });
  if (held && !held.isSymbolicLink()) throw new Error(`${link} is a file, not a link — move it to another directory on PATH`);
  if (held) target = readlinkSync(link);
  const real = held && executable(link)
    ? realpathSync(link)
    : dirs.map((dir) => join(dir, 'gh')).find((file) => executable(file));
  if (!real) throw new Error('there is no gh on PATH');
  return { target, real };
}

const ownHelpers = (env) => ['', `!${quoted(appGh(env))} auth git-credential`];

/**
 * Turn the new way on. A token is fetched first: with a key GitHub refuses, or GitHub away,
 * nothing is changed. What git's setting and `~/.local/bin/gh` held is kept for `turnOff`; a
 * second `on` keeps what the first one found, and puts back what something else took over.
 */
export async function turnOn({ env = process.env, fetchImpl = fetch, git = realGit, now = Date.now } = {}) {
  await appToken({ env, fetchImpl, now, fresh: true });
  const before = readJson(switchFile(env));
  const { target, real } = linked(env) && before?.real ? before : foundGh(env);
  const shim = appGh(env);
  const held = before?.git ?? heldHelpers(git, env);
  const since = before?.since ?? new Date(now()).toISOString();
  mkdirSync(dirname(shim), { recursive: true, mode: 0o700 });
  writeWhole(shim, ghShim({ shim, real, node: process.execPath, script: TOKEN_SCRIPT }), 0o755);
  writeWhole(switchFile(env), `${JSON.stringify({ since, git: held, target, real })}\n`, 0o600);
  mkdirSync(dirname(ghLink(env)), { recursive: true });
  setLink(ghLink(env), shim);
  setHelpers(git, env, ownHelpers(env));
  return { since, shim, real };
}

/** Back to the machine's own login: git's setting and `~/.local/bin/gh` as they were. */
export function turnOff({ env = process.env, git = realGit } = {}) {
  if (!appOn(env)) return { wasOn: false };
  const held = readJson(switchFile(env));
  if (!Array.isArray(held?.git) || !held.real) throw new Error(`${switchFile(env)} cannot be read — set git's ${GIT_HELPER_KEY} and ${ghLink(env)} by hand, then remove the file`);
  setHelpers(git, env, held.git);
  // A link somebody has pointed elsewhere since is theirs.
  if (linked(env)) {
    if (held.target) setLink(ghLink(env), held.target);
    else rmSync(ghLink(env));
  }
  rmSync(appGh(env), { force: true });
  rmSync(tokenFile(env), { force: true });
  rmSync(switchFile(env), { force: true });
  return { wasOn: true };
}

/**
 * What `mc gh-app status` says: the switch, the key and whether GitHub takes it, and whether git
 * and `gh` still are the app's (a `gh` put in again takes the link over). Never a token.
 */
export async function appStatus({ env = process.env, fetchImpl = fetch, git = realGit, now = Date.now } = {}) {
  const held = readJson(switchFile(env));
  const status = { on: appOn(env), since: held?.since ?? null, key: null, problem: null };
  try {
    status.key = newestKey(env).name;
    await appToken({ env, fetchImpl, now, fresh: true, keep: status.on });
    if (status.on && !linked(env)) throw new Error(`${ghLink(env)} is not the app's gh any longer — run: mc gh-app on`);
    if (status.on && heldHelpers(git, env).join('\0') !== ownHelpers(env).join('\0')) throw new Error("git's helper for github.com is not the app's any longer — run: mc gh-app on");
  } catch (error) { status.problem = error.message; }
  return status;
}
