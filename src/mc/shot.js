/**
 * `mc shot` — the pieces: what memoro declares, the request mc hands its
 * capture script, and the one result line it hands back.
 *
 * mc owns the environment — the worktree, the server, the base URL, the token
 * and the session, and where the file goes. memoro owns the app: `.mc/shot.json`
 * names the script, the targets, the shells and the viewports, and the script
 * drives the browser. The two meet only through a request file and a result
 * line (docs/technical/mc-shot.md), so nothing here knows a selector.
 *
 * The request file is the only place a token or a cookie is ever written: mode
 * 0600, in a directory of its own, removed in a `finally` whatever the script
 * did. Its path reaches the script through `MEMORO_SHOT_REQUEST`, never argv.
 */
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

import { mcHome } from './paths.js';
import { callerWorktree, NO_SHARED_WORKTREE, sharedWorktree } from './test-environment.js';

export const SHOT_FILE = join('.mc', 'shot.json');
export const SESSION_SECRET = 'MEMORO_SHOT_SESSION';
export const SHELLS = ['base', 'immersive', 'window'];
export const THEMES = ['light', 'dark'];
export const DEV_ACCOUNTS = ['seeded', 'new'];
export const CAPTURE_TIMEOUT_MS = 180_000;
export const OPEN_TIMEOUT_MS = 150_000;
// A login waits a person for up to five minutes (memoro's LOGIN_WAIT_MS) and
// then needs the browser's own start-up and navigation on top.
export const LOGIN_TIMEOUT_MS = 390_000;

/** `.mc/shot.json`, or the one line that says why there is none to read. */
export function readShotDeclaration(worktree) {
  const path = join(worktree, SHOT_FILE);
  if (!existsSync(path)) {
    return { ok: false, error: `memoro has no .mc/shot.json at ${worktree} — it comes with memoro's shot-capture project` };
  }
  let declaration = null;
  try {
    declaration = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    return { ok: false, error: `${path}: ${error.message}` };
  }
  if (!Array.isArray(declaration?.argv) || !declaration.argv.length
    || declaration.argv.some((part) => typeof part !== 'string' || !part.trim())) {
    return { ok: false, error: `${path}: argv is a list of arguments, never a shell string` };
  }
  if (declaration.targets !== undefined && !Array.isArray(declaration.targets)) {
    return { ok: false, error: `${path}: targets is a list of { name, path }` };
  }
  const publicError = (declaration.targets || [])
    .map((target, index) => publicTargetError(target, index, declaration.viewports || {}))
    .find(Boolean);
  if (publicError) return { ok: false, error: `${path}: ${publicError}` };
  return { ok: true, declaration: { targets: [], viewports: {}, ...declaration } };
}

const nonEmptyString = (value) => typeof value === 'string' && value.trim() !== '';

/**
 * What is wrong with a target declared `"public": true`, or null: a public
 * page is loaded by its own URL, signed out, so its `path` is outside /app and
 * /admin; `locale`, `viewport` and `settled` are optional.
 */
function publicTargetError(target, index, viewports) {
  if (target?.public !== true) return null;
  const at = `targets[${index}] public target`;
  const { path } = target;
  if (typeof path !== 'string' || !path.startsWith('/') || path.startsWith('/app') || isAdminPath(path)) {
    return `${at} needs a path outside /app and /admin`;
  }
  if (!nonEmptyString(target.name)) return `${at} needs a name`;
  if (target.locale !== undefined && !nonEmptyString(target.locale)) return `${at} locale is a non-empty string`;
  if (target.viewport !== undefined && !Object.hasOwn(viewports, target.viewport)) {
    return `${at} viewport is one of the declared viewports: ${Object.keys(viewports).join(', ') || '(none declared)'}`;
  }
  if (target.settled !== undefined && !nonEmptyString(target.settled)) return `${at} settled is a non-empty CSS selector`;
  return null;
}

/**
 * Which memoro worktree `mc shot` and `mc dev open` read: the one you stand in
 * when it has `.mc/shot.json`, else the shared checkout; `here` forces the
 * first, and `main` is the shared checkout's server from any worktree (how the
 * app is now). `{ worktree, standing?: true }`, or `{ error }` saying why
 * there is none. Only a caller's declared app checkout is marked standing.
 */
export function shotWorktree({
  cwd = process.cwd(), env = process.env, here = false, main = false, deps = {},
} = {}) {
  if (main) {
    const shared = sharedWorktree(env);
    return shared ? { worktree: shared } : { error: NO_SHARED_WORKTREE };
  }
  const caller = (deps.callerWorktree || callerWorktree)(cwd);
  if (caller && (deps.existsSync || existsSync)(join(caller, SHOT_FILE))) {
    return { worktree: caller, standing: true };
  }
  const worktree = here ? caller : sharedWorktree(env);
  if (worktree) return { worktree };
  return {
    error: here ? '--here needs a git worktree, and this is not one' : NO_SHARED_WORKTREE,
  };
}

/** `/admin` and below: memoro's admin pages, served outside the app's router. */
export function isAdminPath(value) {
  return value === '/admin' || String(value).startsWith('/admin/');
}

/**
 * A path under /app or /admin as given, or a declared target name; an unknown
 * name lists the known ones. Any other path is a public page, and only one
 * `.mc/shot.json` declares with `"public": true` and exactly that path is
 * pictured — by its name, and with `public: true` said, as a public target's
 * name is.
 */
export function resolveTarget(word, declaration) {
  const value = String(word || '');
  if (value.startsWith('/app') || isAdminPath(value)) return { ok: true, target: { path: value }, label: slug(value) };
  const targets = declaration.targets || [];
  const names = targets.map((target) => target.name);
  if (value.startsWith('/')) {
    const declared = targets.find((target) => target?.public === true && target.path === value);
    if (declared) return { ok: true, target: { name: declared.name }, label: slug(value), public: true };
    return {
      ok: false,
      error: `no public target at ${value} — a public page is pictured only when .mc/shot.json declares it `
        + `(targets[] with "public": true); a path under /app or /admin, or one of: ${names.join(', ') || '(none declared)'}`,
    };
  }
  if (names.includes(value)) {
    const isPublic = targets.find((target) => target.name === value)?.public === true;
    return { ok: true, target: { name: value }, label: slug(value), ...(isPublic ? { public: true } : {}) };
  }
  return {
    ok: false,
    error: `no target called ${value} — a path under /app or /admin, or one of: ${names.join(', ') || '(none declared)'}`,
  };
}

/**
 * `--viewport`: a name `viewports` declares, or `WxH[@dpr]` (dpr 2 unless
 * said, mobile below 600 px). Nothing given is the declared default.
 */
export function parseViewport(value, declaration = {}) {
  const viewports = declaration.viewports || {};
  const wanted = value ?? declaration.default_viewport ?? 'desktop';
  const sized = /^(\d+)x(\d+)(?:@(\d+(?:\.\d+)?))?$/u.exec(wanted);
  if (sized) {
    const width = Number(sized[1]);
    const height = Number(sized[2]);
    const dpr = sized[3] ? Number(sized[3]) : 2;
    if (!width || !height || !dpr) return { ok: false, error: `--viewport ${wanted}: width, height and dpr are positive` };
    return { ok: true, viewport: { width, height, dpr, mobile: width < 600 }, label: `${width}x${height}` };
  }
  if (Object.hasOwn(viewports, wanted)) return { ok: true, viewport: wanted, label: wanted };
  const names = Object.keys(viewports);
  return {
    ok: false,
    error: `no viewport called ${wanted} — WxH[@dpr], or one of: ${names.join(', ') || '(none declared)'}`,
  };
}

/**
 * `--safe-area`: `top,right,bottom,left` in whole pixels, one number for all
 * four, or `0` for none. Nothing given is the viewport's own (a declared phone
 * carries its notch and home indicator), so this only overrides.
 */
export function parseSafeArea(value) {
  if (value === null || value === undefined) return { ok: true, safeArea: null };
  const parts = String(value).split(',').map((part) => part.trim());
  const numbers = parts.map((part) => (/^\d+$/u.test(part) ? Number(part) : NaN));
  if ((parts.length !== 1 && parts.length !== 4) || numbers.some(Number.isNaN)) {
    return { ok: false, error: `--safe-area is top,right,bottom,left in whole pixels (or one number), not ${value}` };
  }
  const [top, right = top, bottom = top, left = top] = numbers;
  return { ok: true, safeArea: { top, right, bottom, left } };
}

/**
 * `--scroll <css>[@end|@top|@<px>]`: which element to scroll before the
 * picture, and where to. `@end` when nothing is said — the question is
 * usually what the bottom of a scroller looks like. An empty selector before
 * the `@` (`@end`, `@top`, `@350`) means the surface's declared scroller, so
 * `selector` is null and memoro resolves it.
 */
export function parseScroll(value) {
  if (value === null || value === undefined) return { ok: true, scroll: null };
  const text = String(value);
  const at = text.lastIndexOf('@');
  const selector = (at >= 0 ? text.slice(0, at) : text).trim() || null;
  const where = at >= 0 ? text.slice(at + 1).trim() : 'end';
  if (!selector && at < 0) return { ok: false, error: `--scroll needs a selector, as <css>[@end|@top|@<px>]` };
  if (where === 'end' || where === 'top') return { ok: true, scroll: { selector, to: where } };
  if (/^\d+$/u.test(where)) return { ok: true, scroll: { selector, to: Number(where) } };
  return { ok: false, error: `--scroll ${text}: after @ comes end, top or a number of pixels` };
}

export const ACTING_FLAGS = [
  '--click', '--context-click', '--hover', '--long-press', '--fill', '--eval', '--eval-file', '--upload', '--press', '--wait-for',
];
const LONG_PRESS_MS = 600;

/**
 * The acting flags, in the order they were written: `--click <css>`,
 * `--context-click <css>`, `--hover <css>`, `--long-press <css>[@<ms>]` (600 ms unless said),
 * `--fill <css>=<text>`, `--eval <js>` (or `--eval-file <path>`, its text read
 * here), `--upload <css>=<file>` (the file resolved against `cwd`) and
 * `--press <key>` and `--wait-for <css>` (until visible). scanArgs keeps each
 * flag's values apart, so the order
 * across flags is read here from argv: each acting flag takes the word after it.
 */
export function parseActions(argv, { cwd = process.cwd(), deps = {} } = {}) {
  const actions = [];
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (!ACTING_FLAGS.includes(flag)) continue;
    const value = argv[i + 1];
    if (value === undefined) return { ok: false, error: `${flag} needs a value` };
    i += 1;
    if (flag === '--long-press') {
      const press = parseLongPress(value);
      if (!press.ok) return press;
      actions.push({ kind: 'long-press', selector: press.selector, ms: press.ms });
    } else if (flag === '--fill') {
      const fill = parseFill(value);
      if (!fill.ok) return fill;
      actions.push({ kind: 'fill', selector: fill.selector, text: fill.text });
    } else if (flag === '--eval') {
      actions.push({ kind: 'eval', script: value });
    } else if (flag === '--eval-file') {
      const path = resolve(cwd, value);
      let script = null;
      try {
        script = (deps.readFileSync || readFileSync)(path, 'utf8');
      } catch (error) {
        return { ok: false, error: `--eval-file: cannot read ${path}: ${error.code || error.message}` };
      }
      actions.push({ kind: 'eval', script });
    } else if (flag === '--upload') {
      const eq = splitAt(value);
      const selector = eq < 0 ? '' : value.slice(0, eq).trim();
      const named = eq < 0 ? '' : value.slice(eq + 1).trim();
      if (!selector || !named) return { ok: false, error: '--upload takes <css>=<file>' };
      const file = resolve(cwd, named);
      if (!(deps.existsSync || existsSync)(file)) return { ok: false, error: `--upload: no file at ${file}` };
      actions.push({ kind: 'upload', selector, file });
    } else if (flag === '--press') {
      if (!value.trim()) return { ok: false, error: '--press takes a key (Enter, Escape, Meta+K)' };
      actions.push({ kind: 'press', key: value.trim() });
    } else if (flag === '--wait-for') {
      if (!value.trim()) return { ok: false, error: '--wait-for takes a CSS selector' };
      actions.push({ kind: 'wait-for', selector: value.trim() });
    } else if (flag === '--hover') {
      if (!value.trim()) return { ok: false, error: '--hover takes a selector' };
      actions.push({ kind: 'hover', selector: value.trim() });
    } else {
      actions.push({ kind: flag === '--click' ? 'click' : 'context-click', selector: value });
    }
  }
  return { ok: true, actions };
}

/**
 * `--timeout <s>`: how long each wait and each action may take, whole seconds
 * 1–120, as `timeout_ms`; null when not given, and the script's own 10 s stands.
 */
export function parseTimeout(value) {
  if (value === null || value === undefined) return { ok: true, timeoutMs: null };
  const seconds = /^\d+$/u.test(String(value)) ? Number(value) : NaN;
  if (!(seconds >= 1 && seconds <= 120)) return { ok: false, error: '--timeout is whole seconds, 1 to 120' };
  return { ok: true, timeoutMs: seconds * 1000 };
}

/**
 * How long mc lets the script run: the fixed 180 s, or longer when `--timeout`
 * lets each of the waits and actions take that long, so a slow page is not
 * killed by mc before the script's own timeout names it. A login gets
 * LOGIN_TIMEOUT_MS, which is longer than the script's own login window.
 */
export function captureTimeoutMs(request) {
  if (request?.mode === 'login') return LOGIN_TIMEOUT_MS;
  if (request?.mode === 'video') {
    // Let the joined run finish even when its holds alone exceed a still shot's budget.
    const each = request.timeout_ms ?? 10_000;
    const sceneMs = request.scenes.reduce((ms, { actions, goto, visible, hold }) => ms
      + hold * 1000 + (actions.length + Number(Boolean(visible))) * (each + 400)
      + actions.reduce((presses, action) => presses + (action.ms ?? 0), 0)
      + (goto ? 80_000 + 2 * each : 0), 0);
    return Math.max(CAPTURE_TIMEOUT_MS, Math.ceil(180_000 + 4 * each + sceneMs));
  }
  const each = Number(request?.timeout_ms) || 0;
  const steps = 1 + (Array.isArray(request?.actions) ? request.actions.length : 0);
  return Math.max(CAPTURE_TIMEOUT_MS, 60_000 + 4 * each * steps);
}

/** `<css>[@<ms>]`: the selector, and how long to hold it. */
function parseLongPress(value) {
  const match = /@(\d+)$/u.exec(value);
  const selector = (match ? value.slice(0, match.index) : value).trim();
  if (!selector) return { ok: false, error: '--long-press takes <css>[@<ms>]' };
  return { ok: true, selector, ms: match ? Number(match[1]) : LONG_PRESS_MS };
}

/**
 * Where `<css>=<value>` splits: the first `=` outside an attribute selector's
 * brackets, so `input[name=title]=Bank` is that input and `Bank`. The value
 * may hold more of them.
 */
function splitAt(value) {
  let depth = 0;
  for (let i = 0; i < value.length; i += 1) {
    if (value[i] === '[') depth += 1;
    else if (value[i] === ']') depth = Math.max(0, depth - 1);
    else if (value[i] === '=' && depth === 0) return i;
  }
  return -1;
}

/** `<css>=<text>`, split by `splitAt`. */
function parseFill(value) {
  const eq = splitAt(value);
  const selector = eq < 0 ? '' : value.slice(0, eq).trim();
  if (!selector) return { ok: false, error: '--fill takes <css>=<text>' };
  return { ok: true, selector, text: value.slice(eq + 1) };
}

/**
 * The `accounts` table `.mc/shot.json` declares, or null for an older memoro
 * that declares none — then `DEV_ACCOUNTS` and the two sign-in paths stand.
 */
export function accountTable(declared) {
  const table = declared?.accounts;
  return table && typeof table === 'object' && !Array.isArray(table) ? table : null;
}

/**
 * `--account` and the onboarding state: which account a dev server signs in as,
 * and the `/dev/login` path that signs it in. `done` is onboarding finished,
 * which every picture wants; `fresh` is the account reseeded to its onboarding.
 * `--onboarding` asks for `fresh`, else a target's own `onboarding` says it.
 */
export function resolveAccount(declared, { account = null, onboarding = false, entry = null } = {}) {
  const table = accountTable(declared);
  const names = table ? Object.keys(table) : DEV_ACCOUNTS;
  const name = account ?? (table ? declared.default_account : null) ?? 'seeded';
  if (!names.includes(name)) return { ok: false, error: `--account is one of ${names.join(', ')}, not ${name}` };
  const state = onboarding ? 'fresh' : (entry?.onboarding ?? 'done');
  if (!table) {
    const flag = state === 'fresh' ? 'reseed=1' : 'ready=1';
    return { ok: true, account: name, state, path: `/dev/login?account=${name}&${flag}` };
  }
  const path = table[name]?.onboarding?.[state];
  if (!path) return { ok: false, error: `.mc/shot.json: account ${name} declares no onboarding state ${state}` };
  return { ok: true, account: name, state, path };
}

/**
 * The role a target requires of the account looking at it: its declared
 * `access.requires`, else admin for a path under /admin (memoro's capture
 * script holds the same rule), else null.
 */
export function targetRequires(entry, path = null) {
  if (typeof entry?.access?.requires === 'string') return entry.access.requires;
  return isAdminPath(entry?.path ?? path ?? '') ? 'admin' : null;
}

/** The role `.mc/shot.json` declares for an account, or null when it says none. */
export function accountRole(declared, account) {
  const role = accountTable(declared)?.[account]?.role;
  return typeof role === 'string' && role !== '' ? role : null;
}

/**
 * The access verdict memoro's capture script returns for a gated target, said
 * in one line, and whether it failed. `holds: false` — the account was let in
 * where its role should be refused, refused where it should be let in, or the
 * server's own answer disagreed — fails, and the verb exits 1. A refusal the
 * role expects is the picture asked for, not a failure.
 */
export function accessLine(access) {
  if (!access || typeof access !== 'object') return null;
  const who = `${access.account}${access.role ? ` (${access.role})` : ''}`;
  const status = access.status === null || access.status === undefined ? '' : ` ${access.status}`;
  const probe = access.probe ? `; the server answered ${access.probe.path} with ${access.probe.status ?? 'nothing'}` : '';
  if (access.holds === false) {
    return {
      failed: true,
      line: `the ${access.requires} gate did not hold: ${who} should be ${access.expected}, the page was ${access.page}${status}${probe}`,
    };
  }
  if (access.holds !== true) {
    return { failed: false, line: `access: requires ${access.requires}; ${who} declares no role, so nothing was held to it — the page was ${access.page}${status}${probe}` };
  }
  return { failed: false, line: `access: requires ${access.requires} — ${who} ${access.page}, as its role expects${probe}` };
}

/** `/app/people` → `app-people`, `/app/` → `app`. */
export function slug(value) {
  return String(value).toLowerCase().replace(/[^a-z0-9]+/gu, '-').replace(/^-+|-+$/gu, '') || 'app';
}

/** Local time, as `ls` shows it: YYYYMMDD-HHMMSS. */
function stamp(date) {
  const two = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}${two(date.getMonth() + 1)}${two(date.getDate())}`
    + `-${two(date.getHours())}${two(date.getMinutes())}${two(date.getSeconds())}`;
}

/** Two hex digits' worth of chance: what tells two default names taken in the same millisecond apart. */
export function uniqueSuffix() {
  return randomBytes(2).toString('hex');
}

/**
 * `<YYYYMMDD-HHMMSS>-<mmm>-<xxxx>-<dev|prod>[-me]-<target>[-<shell>|-el]-<viewport>[-<theme>].png`
 * under `dir`. The milliseconds and the random part keep two default names
 * from one second apart; `--out` names its file itself and is not this.
 */
export function outPath({
  dir, now = new Date(), where, me = false, target, shell = null, element = null, viewport, theme = null,
  random = uniqueSuffix, suffix = '.png',
}) {
  const parts = [stamp(now), String(now.getMilliseconds()).padStart(3, '0'), random(), where];
  if (me) parts.push('me');
  parts.push(target);
  if (element) parts.push('el');
  else if (shell) parts.push(shell);
  parts.push(viewport);
  if (theme) parts.push(theme);
  return join(dir, `${parts.join('-')}${suffix}`);
}

/**
 * The capture request, in the shape the contract fixes. `actions` is every
 * acting flag in order, or null. `click` is the plain presses for a script that
 * knows only those: the same selectors when every action is a click, else null.
 * A public target is pictured signed out and in its URL's own locale:
 * `sign_in: { kind: "none" }`, no `account` at all, and `locale: null`.
 */
export function buildRequest({
  baseUrl, account, signIn, target, element = null, shell = null, full = false, viewport,
  theme = null, locale = null, out, safeArea = null, scroll = null, measure = null,
  onboarding = false, click = null, actions = null, timeoutMs = null, allowUnsettled = false, public: isPublic = false,
}) {
  const acts = Array.isArray(actions) && actions.length ? actions.map((a) => ({ ...a })) : null;
  const plain = acts
    ? (acts.every((a) => a.kind === 'click') ? acts.map((a) => a.selector) : null)
    : (Array.isArray(click) && click.length ? [...click] : null);
  if (isPublic) {
    const signedOut = buildRequest({
      baseUrl, account: null, signIn: { kind: 'none' }, target, element, shell: null, full, viewport, theme,
      locale: null, out, safeArea, scroll, measure, onboarding: false, click, actions, timeoutMs, allowUnsettled,
    });
    delete signedOut.account;
    return signedOut;
  }
  return {
    mode: 'capture',
    base_url: baseUrl,
    account,
    sign_in: signIn,
    target,
    element,
    shell,
    full_page: Boolean(full),
    viewport,
    theme,
    locale,
    out,
    safe_area: safeArea,
    scroll,
    measure,
    onboarding: Boolean(onboarding),
    click: plain,
    actions: acts,
    timeout_ms: timeoutMs ?? null,
    ...(allowUnsettled ? { allow_unsettled: true } : {}),
  };
}

/** The login request: no sign-in, no target, a browser profile directory mc makes for it and removes after. */
export function buildLoginRequest({ baseUrl, profileDir }) {
  return { mode: 'login', base_url: baseUrl, account: 'me', profile_dir: profileDir };
}

/** The script's last non-empty stdout line, as the one JSON object it must be. */
export function parseResult(stdout, { status = 0 } = {}) {
  const lines = String(stdout || '').split('\n').map((line) => line.trim()).filter(Boolean);
  const last = lines.at(-1);
  if (!last) return { ok: false, error: `the capture script exited ${status} with no result line` };
  let result = null;
  try {
    result = JSON.parse(last);
  } catch {
    return { ok: false, error: `the capture script exited ${status} and its last line is not a result: ${last.slice(0, 200)}` };
  }
  if (!result || typeof result !== 'object' || typeof result.ok !== 'boolean') {
    return { ok: false, error: `the capture script exited ${status} and its result has no ok` };
  }
  return { ok: true, result };
}

/**
 * A capture asked to act and answered by a script that does not acknowledge
 * every action. `acted` answers every kind, one entry per action; `clicked` is
 * accepted only for an all-click request from an older script. A script that
 * names the step that `failed` answered: `reportLines` says it. The sentence,
 * or null when nothing was asked or everything was answered.
 */
export function actionGap(request, result, { worktree = '<unknown worktree>', script = '<unknown script>' } = {}) {
  const asked = Array.isArray(request?.actions) ? request.actions : [];
  if (!asked.length) return null;
  if (result?.failed && typeof result.failed === 'object') return null;
  if (Array.isArray(result?.acted) && result.acted.length === asked.length) return null;
  if (asked.every((action) => action.kind === 'click')
    && Array.isArray(result?.clicked) && result.clicked.length === asked.length) return null;

  if (result?.acted === undefined && result?.clicked === undefined) {
    return `the picture at ${result?.file} has no action receipt — this installed mc does not understand the result from ${script} in ${worktree}; check compatibility before retrying`;
  }
  return `the picture at ${result?.file} does not acknowledge every requested action`;
}

/**
 * A capture that asked to wait for a selector as an action, answered by a
 * script that predates the kind: it rejects the request's actions. There is no
 * fallback to the older top-level `wait_for`, so the capture is refused. True
 * when the answer is that refusal.
 */
export function predatesWaitFor(request, result) {
  const asked = Array.isArray(request?.actions) && request.actions.some((action) => action.kind === 'wait-for');
  if (!asked || result?.ok !== false || result.code !== 'bad-request') return false;
  return /^actions must be a list of/u.test(String(result.error ?? ''));
}

export const ERROR_LINES = 20;
// The session was not refused and the app did not show: sign-in is not what failed. Memoro gives this for a 500 or no answer too, so "accepted" would claim more than was seen.
const APP_NOT_READY_LINE = 'error  boot  the session was not refused, so sign-in is not the problem; the app did not show — try again';
const ERROR_TEXT = 300;
const EVAL_TEXT = 4000;

/** One line, at most `max` characters: a stack trace does not break the line format. */
function oneLine(text, max) {
  const flat = String(text ?? '').replace(/\s*\n\s*/gu, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

/** The `error  <kind>  <text>[ ×<count>]` lines of a result, at most 20 and a line saying how many more. */
export function errorLines(result) {
  const errors = Array.isArray(result?.errors) ? result.errors.filter((e) => e && typeof e === 'object') : [];
  const lines = errors.slice(0, ERROR_LINES).map((entry) => {
    const count = Number(entry.count) > 1 ? ` ×${entry.count}` : '';
    return `error  ${entry.kind ?? 'page'}  ${oneLine(entry.text, ERROR_TEXT)}${count}`;
  });
  if (errors.length > ERROR_LINES) lines.push(`error  … ${errors.length - ERROR_LINES} more — --json has them all`);
  if (result?.code === 'app-not-ready') lines.unshift(APP_NOT_READY_LINE);
  return lines;
}

/**
 * What came back besides the picture, in the order it prints after the path,
 * the URL and the measure line: the errors the page, its requests, the server
 * or a dialog raised; each `--eval`'s value (`eval <n>`, counted from 1),
 * warning for a returned function, or what it threw; and the step that failed,
 * with what was visible instead. A thrown eval or failed step makes `failed`
 * true — the shot then exits 1.
 */
export function reportLines(result) {
  const lines = errorLines(result);
  const evaluated = Array.isArray(result?.evaluated) ? result.evaluated : [];
  evaluated.forEach((entry, index) => {
    const n = index + 1;
    if (entry && Object.hasOwn(entry, 'error')) {
      lines.push(`eval ${n}  threw: ${oneLine(entry.error, EVAL_TEXT)}`);
      return;
    }
    const value = entry?.value;
    if (value?.$type === 'function' && Object.keys(value).length === 1) {
      lines.push(`eval ${n}  a function — it was returned, not called; write (async () => { … })() to run it`);
      return;
    }
    const json = JSON.stringify(value) ?? 'undefined';
    lines.push(json.length > EVAL_TEXT
      ? `eval ${n}  ${json.slice(0, EVAL_TEXT)}… (${Buffer.byteLength(json)} bytes; --json has it whole)`
      : `eval ${n}  ${json}`);
  });
  const failed = result?.failed && typeof result.failed === 'object' ? result.failed : null;
  if (failed) {
    const what = failed.selector ?? failed.key ?? null;
    lines.push(`failed  step ${failed.step} (${failed.kind}${what ? ` ${what}` : ''}): ${oneLine(failed.error, ERROR_TEXT)}`);
    if (failed.here) lines.push(`  here: ${oneLine(failed.here, ERROR_TEXT)}`);
  }
  const evalFailed = evaluated.some((entry) => entry && Object.hasOwn(entry, 'error'));
  return { lines, failed: Boolean(failed) || evalFailed };
}

/**
 * Write the request, run the declared argv on it, read the result, and remove
 * the request whatever happened. The script's stderr is the terminal's, so a
 * person watches its progress; its stdout is read, never shown.
 */
export function runCapture({ worktree, declaration, request, env = process.env, deps = {} }) {
  const dir = (deps.mkdtemp || mkdtempSync)(join(deps.tmpdir || tmpdir(), 'mc-shot-'));
  const file = join(dir, 'request.json');
  const timeoutMs = deps.timeoutMs ?? captureTimeoutMs(request);
  try {
    writeFileSync(file, `${JSON.stringify(request)}\n`, { mode: 0o600 });
    const [command, ...args] = declaration.argv;
    const ran = (deps.spawnSync || spawnSync)(command, args, {
      cwd: worktree,
      env: { ...env, MEMORO_SHOT_REQUEST: file },
      stdio: ['ignore', 'pipe', 'inherit'],
      encoding: 'utf8',
      timeout: timeoutMs,
      maxBuffer: 16 << 20,
    });
    if (ran.error?.code === 'ETIMEDOUT') {
      return { ok: false, error: `the capture script did not finish within ${Math.round(timeoutMs / 1000)}s` };
    }
    if (ran.error) return { ok: false, error: `the capture script could not run: ${ran.error.message}` };
    const status = ran.status ?? 1;
    const parsed = parseResult(ran.stdout, { status });
    if (!parsed.ok) return parsed;
    return { ok: true, result: parsed.result, status };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * `runCapture`'s sibling for a script that outlives mc: a headed browser left
 * with a person. The request is written the same way; the script is spawned
 * detached, its stderr to a log under `~/.memoro/mc/shots/`, and mc reads its
 * stdout only until the first result line. Then mc lets go — the stream is
 * closed, the child unref'd — and the browser lives until its window is
 * closed. The request directory is removed in every case: the script has read
 * it by the time it answers, and one that never answers is killed.
 */
export function runOpen({ worktree, declaration, request, env = process.env, deps = {} }) {
  const logDir = deps.logDir || join(mcHome(env), 'shots');
  const log = join(logDir, `open-${stamp(deps.now ? deps.now() : new Date())}.log`);
  return spawnDetached({
    worktree, declaration, request, env, log, timeoutMs: deps.timeoutMs ?? OPEN_TIMEOUT_MS, deps,
  });
}

/**
 * What `runOpen` and a kept browser (`mc shot … --keep`, src/mc/shot-session.js)
 * share: the request written 0600 in a directory of its own, the script spawned
 * detached with its stderr appended to `log`, its stdout read until the first
 * result line, the request directory removed whatever happened. The outcome
 * carries the child's pid and a `kill` for a caller that must end it after all.
 */
export function spawnDetached({
  worktree, declaration, request, env = process.env, log, timeoutMs, deps = {}, onSpawn,
}) {
  const dir = (deps.mkdtemp || mkdtempSync)(join(deps.tmpdir || tmpdir(), 'mc-shot-'));
  const file = join(dir, 'request.json');
  const cleanup = () => rmSync(dir, { recursive: true, force: true });

  let child = null;
  try {
    writeFileSync(file, `${JSON.stringify(request)}\n`, { mode: 0o600 });
    mkdirSync(dirname(log), { recursive: true });
    const logFd = openSync(log, 'a', 0o600);
    try {
      const [command, ...args] = declaration.argv;
      child = (deps.spawn || spawn)(command, args, {
        cwd: worktree,
        env: { ...env, MEMORO_SHOT_REQUEST: file },
        detached: true,
        stdio: ['ignore', 'pipe', logFd],
      });
    } finally {
      closeSync(logFd);
    }
  } catch (error) {
    cleanup();
    return Promise.resolve({ ok: false, error: `the browser script could not run: ${error.message} — ${log}` });
  }
  // A caller that must know the pid while the first capture runs (a kept browser's placeholder) is told now.
  if (child.pid) onSpawn?.(child.pid);

  return new Promise((settle) => {
    let done = false;
    let buffered = '';
    const finish = (outcome) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      child.stdout?.destroy();
      cleanup();
      settle(outcome);
    };
    const timer = setTimeout(() => {
      child.kill?.();
      finish({ ok: false, error: `the browser did not open within ${Math.round(timeoutMs / 1000)}s — ${log}` });
    }, timeoutMs);
    child.stdout?.setEncoding?.('utf8');
    child.stdout?.on('data', (chunk) => {
      buffered += chunk;
      const lines = buffered.split('\n');
      buffered = lines.pop();
      for (const line of lines) {
        const result = resultLine(line);
        if (!result) continue;
        child.unref?.();
        finish({
          ok: true, result, log, pid: child.pid, kill: () => { try { child.kill?.(); } catch { /* gone */ } },
        });
        return;
      }
    });
    child.on('error', (error) => finish({ ok: false, error: `the browser script could not run: ${error.message} — ${log}` }));
    // `close`, not `exit`: a line written just before exiting is read first.
    child.on('close', (code, signal) => finish({
      ok: false,
      error: `the browser script ${signal ? `was stopped by ${signal}` : `exited ${code}`} before the surface was open — ${log}`,
    }));
  });
}

/** One JSON object with a boolean `ok`, or null. */
export function resultLine(line) {
  try {
    const value = JSON.parse(line.trim());
    return value && typeof value === 'object' && typeof value.ok === 'boolean' ? value : null;
  } catch {
    return null;
  }
}
