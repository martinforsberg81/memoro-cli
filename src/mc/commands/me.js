/**
 * `mc me` — the diagnostics of the account you signed in as, on production.
 *
 *   mc me login | logout | whoami | list
 *   mc me help <kind>
 *   mc me <kind> [--<param> <value>]… [--json]          GET  /api/me/diagnostics/reads/<kind>
 *   mc me logs [--since <iso>] [--until <iso>] [--needle <text>] [--limit <n>] [--json]
 *   mc me debug on [--ttl <s>] | off | status [--json]   PUT/GET /api/me/debug
 *   mc me act <action> [--<param> <value>]… [--apply --reason "<why>"] [--json]
 *                                                       POST /api/me/diagnostics/actions/<action>
 *
 * The account is the one the token was issued to: the door on production
 * admits a diagnostics token (device client `diagnostics`) of the admin
 * account and reads nothing but that account. So mc takes no account either —
 * a flag that would name one is refused here, before any request. The token is
 * stored in the keychain under MEMORO_DIAGNOSTICS_TOKEN, sent only to
 * production, never printed, never in argv. Production's own refusals are said
 * in one line each, exit 2 (`refusal`).
 */
import { memoroFetchAnon } from '../../lib/api.js';
import { runDeviceFlow } from '../../lib/device-flow.js';
import { deleteSecret, getSecret, setSecret } from '../../lib/keychain.js';
import { commandUsage } from '../command-help.js';
import { scanArgs } from './flags.js';

const ME_TOKEN = 'MEMORO_DIAGNOSTICS_TOKEN';
const ME_PROD_URL = 'https://meetmemoro.app';
const CATALOGUE = '/api/me/diagnostics';

/** The names by which a request could choose an account (memoro's SELECTOR_KEYS). None is taken. */
const SELECTORS = Object.freeze([
  'userId', 'user_id', 'uid', 'user', 'targetUserId', 'email', 'account', 'accountId', 'founderAccountId', 'ownerUserId',
]);

const LINES = {
  notDeployed: 'production does not have diagnostics yet — mc me again after the next deploy',
  notSignedIn: 'you are not signed in for your account\'s diagnostics — mc me login',
  notAccepted: 'your diagnostics token is no longer accepted — mc me login',
  notDiagnostics: 'this token is not a diagnostics token — mc me login',
  notAdmin: 'diagnostics are for the admin account — mc me login, signed in as it',
  selector: 'mc me reads the account you signed in as and takes no account — mc me whoami',
  unknown: (kind) => `no read named ${kind} — mc me list`,
  notAdmitted: (kind, param) => `${kind} takes no --${param} — mc me help ${kind}`,
  invalid: (kind, param) => `${kind} cannot take that --${param} — mc me help ${kind}`,
  debugOff: 'debug capture is off for your account — mc me debug on --ttl 3600',
  reason: (action) => `${action} changes your account and needs a reason — mc me act ${action} --apply --reason "<why>"`,
  dryRun: (action) => `${action} was a dry run, nothing changed — mc me act ${action} --apply --reason "<why>"`,
  window: 'the window is at most seven days — mc me logs --since <iso within the last 7 days>',
  noLogReader: 'production has no log reader configured — mc me logs again after the next deploy',
  ownerOnly: (action) => `${action} is for the owner account only — mc me whoami`,
};

const LOG_PARAMS = ['--since', '--until', '--needle', '--limit'];
const DEBUG_STATES = new Set(['on', 'off', 'status']);

const onlyWord = (what, usageLine) => ({ positional }) => (
  positional.length === 1 ? null : `${what} — ${usageLine}`
);
const noWords = (sub) => ({ positional }) => (positional.length ? `mc me ${sub} takes no ${positional[0]}` : null);

/**
 * Each subcommand and the scan it is read with; '*' is a first word that names
 * a read. A route's `check` is what its scanned arguments may not be, before any
 * request: null, or what is wrong. The verb runs it and help-routes.test.js
 * walks the help with it. A read's and an action's own parameters are not in
 * these lists: any other `--<name> <value>` is one (`withParams`).
 */
export const ROUTES = {
  '*': { booleans: ['--json'], check: onlyWord('one read at a time', 'mc me <kind>') },
  login: { check: noWords('login') },
  logout: { check: noWords('logout') },
  whoami: { booleans: ['--json'], check: noWords('whoami') },
  list: { booleans: ['--json'], check: noWords('list') },
  help: { booleans: ['--json'], check: onlyWord('give one read or action', 'mc me help <kind>') },
  logs: { booleans: ['--json'], strictValues: LOG_PARAMS, check: noWords('logs') },
  debug: {
    booleans: ['--json'],
    strictValues: ['--ttl'],
    check: ({ flags, positional }) => {
      if (positional.length !== 1 || !DEBUG_STATES.has(positional[0])) return 'mc me debug takes on, off or status';
      if (flags.ttl !== null && positional[0] !== 'on') return '--ttl is for mc me debug on';
      if (flags.ttl !== null && !/^[1-9]\d*$/u.test(flags.ttl)) return '--ttl takes whole seconds';
      return null;
    },
  },
  act: {
    booleans: ['--json', '--apply'],
    strictValues: ['--reason'],
    check: ({ flags, positional }) => {
      if (positional.length !== 1) return 'give one action — mc me act <action>';
      if (flags.reason !== null && !flags.apply) return '--reason goes with --apply — without it nothing changes';
      if (flags.apply && !flags.reason?.trim()) return LINES.reason(positional[0]);
      return null;
    },
  },
};

/** Routes whose unknown `--<name> <value>` pairs are the read's or action's own parameters. */
const TAKES_PARAMS = new Set(['*', 'act']);

export async function run(argv, deps = {}) {
  const stdout = deps.stdout || process.stdout;
  const stderr = deps.stderr || process.stderr;
  const refuse = (line) => { stderr.write(`mc: ${line}\n`); return 2; };

  // Before anything: mc me names no account, in any spelling of a flag.
  if (argv.some((arg) => SELECTORS.includes(/^--([^=]+)/u.exec(arg)?.[1]))) return refuse(LINES.selector);

  const sub = argv[0] && !argv[0].startsWith('-') && Object.hasOwn(ROUTES, argv[0]) && argv[0] !== '*' ? argv[0] : null;
  if (!sub && (!argv[0] || argv[0].startsWith('-'))) { stderr.write(usage()); return 2; }
  const route = sub ?? '*';
  const spec = ROUTES[route];
  const rest = sub ? argv.slice(1) : argv;

  const split = withParams(rest, spec);
  if (split.error) return refuse(split.error);
  const scanned = scanArgs(split.argv, spec);
  if (scanned.error) { stderr.write(`mc: ${scanned.error}\n${usage()}`); return 2; }
  const refused = spec.check(scanned);
  if (refused) return refuse(refused);
  const extra = Object.keys(split.params);
  if (extra.length && !TAKES_PARAMS.has(route)) {
    const name = route === 'debug' || route === 'logs' ? route : `mc me ${route}`;
    return refuse(route === 'debug' || route === 'logs' ? LINES.notAdmitted(name, extra[0]) : `unknown flag: --${extra[0]}`);
  }

  const io = { stdout, stderr, deps, refuse, json: scanned.flags.json === true };
  if (route === 'login') return login(io);
  if (route === 'logout') return logout(io);

  const token = await storedToken(deps);
  if (!token) return refuse(LINES.notSignedIn);
  const call = (path, options = {}) => request(path, { ...options, token }, deps);

  if (route === 'whoami' || route === 'list' || route === 'help') {
    const answer = await call(CATALOGUE);
    if (!answer.ok) return said(answer, {}, io);
    if (route === 'whoami') return whoami(answer.body, io);
    if (route === 'list') return list(answer.body, io);
    return help(scanned.positional[0], answer.body, io);
  }
  if (route === 'logs') {
    const query = Object.fromEntries(LOG_PARAMS.map((flag) => [flag.slice(2), scanned.flags[flag.slice(2)]]).filter(([, value]) => value !== null));
    const answer = await call(`${CATALOGUE}/logs`, { query });
    if (!answer.ok) return said(answer, { kind: 'logs' }, io);
    return logs(answer.body, io);
  }
  if (route === 'debug') {
    const [state] = scanned.positional;
    const answer = state === 'status'
      ? await call('/api/me/debug')
      : await call('/api/me/debug', {
        method: 'PUT',
        body: { enabled: state === 'on', ...(scanned.flags.ttl !== null ? { ttl: Number(scanned.flags.ttl) } : {}) },
      });
    if (!answer.ok) return said(answer, { kind: 'debug' }, io);
    return debug(answer.body, io);
  }
  if (route === 'act') {
    const [action] = scanned.positional;
    const body = { ...split.params, ...(scanned.flags.apply ? { apply: true, reason: scanned.flags.reason.trim() } : {}) };
    // Production works while mc waits; hanging up early can cut the work short.
    const timeoutMs = scanned.flags.apply ? 120_000 : 20_000;
    const answer = await call(`${CATALOGUE}/actions/${encodeURIComponent(action)}`, { method: 'POST', body, timeoutMs });
    if (!answer.ok) return said(answer, { kind: action }, io);
    return acted(action, answer.body, io);
  }
  const [kind] = scanned.positional;
  const answer = await call(`${CATALOGUE}/reads/${encodeURIComponent(kind)}`, { query: split.params });
  if (!answer.ok) return said(answer, { kind }, io);
  return show(answer.body, io);
}

/**
 * The argv without the pairs that are not this route's own flags, and those
 * pairs as parameters: `--name value`, `--name=value`, or a bare `--name`
 * (true) when no value follows.
 */
function withParams(argv, spec) {
  const known = new Set([...(spec.booleans || []), ...(spec.values || []), ...(spec.strictValues || []), ...(spec.repeatable || [])]);
  const takesValue = new Set([...(spec.values || []), ...(spec.strictValues || []), ...(spec.repeatable || [])]);
  const kept = [];
  const params = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (!arg.startsWith('--') || arg === '--help') { kept.push(arg); continue; }
    const [flag, inline] = arg.includes('=') ? [arg.slice(0, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)] : [arg, null];
    if (known.has(flag)) {
      kept.push(flag);
      if (inline !== null) kept.push(inline);
      else if (takesValue.has(flag) && index + 1 < argv.length) { kept.push(argv[index + 1]); index += 1; }
      continue;
    }
    const name = flag.slice(2);
    if (!/^[A-Za-z][\w.-]*$/u.test(name)) return { error: `unknown flag: ${flag}` };
    if (inline !== null) params[name] = inline;
    else if (index + 1 < argv.length && !argv[index + 1].startsWith('--')) { params[name] = argv[index + 1]; index += 1; } else params[name] = 'true';
  }
  return { argv: kept, params };
}

/* ------------------------------------------------------------- the wire */

async function storedToken(deps) {
  try {
    return String(await (deps.getSecret || getSecret)(ME_TOKEN) || '').trim();
  } catch {
    return '';
  }
}

/**
 * One request to production — never a worktree-configurable URL, never a
 * redirect followed. `{ ok, status, body }`; status 0 when it did not arrive.
 */
async function request(path, { method = 'GET', token = null, body = null, query = {}, timeoutMs = 20_000 } = {}, deps = {}) {
  const url = new URL(path, ME_PROD_URL);
  for (const [name, value] of Object.entries(query)) url.searchParams.set(name, String(value));
  const headers = { Accept: 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body) headers['Content-Type'] = 'application/json';
  let response;
  try {
    response = await (deps.fetch || globalThis.fetch)(url.toString(), {
      method,
      headers,
      ...(body ? { body: JSON.stringify(body) } : {}),
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    return { ok: false, status: 0, body: {} };
  }
  let parsed = {};
  try {
    const value = await response.json();
    if (value && typeof value === 'object') parsed = value;
  } catch { /* an empty or non-JSON answer: the status says it */ }
  return { ok: response.ok && parsed.ok !== false, status: response.status, body: parsed };
}

/** What production's answer says, as the line mc says it in and its exit code. */
export function refusal({ status, body = {} }, { kind = null } = {}) {
  const error = typeof body.error === 'string' ? body.error : null;
  const named = body.kind || kind;
  const line = (text) => ({ line: text, code: 2 });
  if (status === 0) return { line: 'could not reach production', code: 1 };
  if (status === 404) {
    if (error === 'unknown_read' || error === 'unknown_action') return line(LINES.unknown(named));
    return line(LINES.notDeployed);
  }
  if (status === 401) return line(error === 'diagnostics_token_required' ? LINES.notSignedIn : LINES.notAccepted);
  if (error === 'not_a_diagnostics_token') return line(LINES.notDiagnostics);
  if (error === 'admin_role_required') return line(LINES.notAdmin);
  if (error === 'account_selector_refused') return line(LINES.selector);
  if (error === 'param_not_admitted') return line(LINES.notAdmitted(named, body.param));
  if (error === 'param_invalid' && body.param) return line(LINES.invalid(named, body.param));
  if (error === 'param_invalid') return line(`--since must come before --until — mc me help ${named}`);
  if (error === 'debug_required') return line(LINES.debugOff);
  if (error === 'reason_required') return line(LINES.reason(named));
  if (error === 'window_too_wide') return line(LINES.window);
  if (error === 'log_reader_unconfigured') return line(LINES.noLogReader);
  if (error === 'owner_required') return line(LINES.ownerOnly(named));
  return { line: `production answered HTTP ${status}${error ? ` (${error})` : ''}`, code: 1 };
}

function said(answer, context, { stderr }) {
  const { line, code } = refusal(answer, context);
  stderr.write(`mc: ${line}\n`);
  return code;
}

/* ----------------------------------------------------- signing in and out */

async function login({ stdout, stderr, deps, refuse }) {
  // The door refuses a request without a token before doing any work; an
  // older production has no route at all and would issue a token the door
  // does not exist for.
  const probe = await request(CATALOGUE, {}, deps);
  if (probe.status === 404) return refuse(LINES.notDeployed);
  if (probe.status !== 401) {
    stderr.write('mc: could not check whether production has diagnostics\n');
    return 1;
  }
  const fetchImpl = deps.fetch || globalThis.fetch;
  return runDeviceFlow({
    apiUrl: ME_PROD_URL,
    client: 'diagnostics',
    account: ME_TOKEN,
    launchBrowser: false,
    openBrowserFn: deps.openBrowserFn,
    sleep: deps.sleep,
    memoroFetchAnon: (url, path, options) => memoroFetchAnon(url, path, {
      ...options,
      fetchImpl: (requestUrl, init) => fetchImpl(requestUrl, { ...init, redirect: 'error' }),
      curlFallback: false,
    }),
    setSecret: deps.setSecret || setSecret,
    startMessage: ({ url, code, minutes }) => (
      `Open ${url} on any device where you are signed in as the admin account,\n`
      + `check that it says diagnostics and the code ${code}, and press Allow. Waiting (${minutes} min)…`
    ),
    successMessage: 'mc: your diagnostics token is stored — mc me whoami',
    deniedMessage: 'mc: the sign-in was denied — nothing was stored',
    stdout,
    stderr,
  });
}

/**
 * Production has no route by which a diagnostics token revokes itself (a
 * device revokes another, never the one it is called with), so logout forgets
 * it here and says where it is revoked.
 */
async function logout({ stdout, stderr, deps }) {
  try {
    await (deps.deleteSecret || deleteSecret)(ME_TOKEN);
  } catch {
    stderr.write('mc: could not remove your diagnostics token from the keychain\n');
    return 1;
  }
  stdout.write('mc: your diagnostics token is forgotten here — revoke it under your account\'s devices to end it on production too\n');
  return 0;
}

/* ------------------------------------------------------------- printing */

function json(value, { stdout }) {
  stdout.write(`${JSON.stringify(value, null, 2)}\n`);
  return 0;
}

function whoami(catalogue, io) {
  const account = catalogue.account || {};
  if (io.json) return json(account, io);
  io.stdout.write(`${account.email || '(no email)'}  ${account.userId}${account.owner ? '  the owner' : ''}\n`);
  return 0;
}

function list(catalogue, io) {
  if (io.json) return json({ reads: catalogue.reads || [], actions: catalogue.actions || [], logs: catalogue.logs || null, debug: catalogue.debug || null }, io);
  const reads = catalogue.reads || [];
  const actions = catalogue.actions || [];
  const width = Math.max(0, ...[...reads, ...actions].map((entry) => entry.kind.length)) + 2;
  const out = ['reads — mc me <kind>'];
  for (const read of reads) out.push(`  ${read.kind.padEnd(width)}${read.summary || ''}${read.requiresDebug ? '  (needs debug on)' : ''}`);
  out.push('', 'actions — mc me act <action>, a dry run until --apply --reason');
  for (const action of actions) out.push(`  ${action.kind.padEnd(width)}${action.summary || ''}${action.scope && action.scope !== 'account' ? `  (${action.scope})` : ''}`);
  if (catalogue.logs) out.push('', `logs — mc me logs: ${catalogue.logs.configured ? 'your own log lines, at most seven days back' : 'no log reader configured on production'}`);
  io.stdout.write(`${out.join('\n')}\n`);
  return 0;
}

function help(kind, catalogue, io) {
  const entry = (catalogue.reads || []).find((read) => read.kind === kind)
    || (catalogue.actions || []).find((action) => action.kind === kind)
    || (kind === 'logs' && catalogue.logs ? { kind: 'logs', summary: 'your own log lines', ...catalogue.logs } : null)
    || (kind === 'debug' && catalogue.debug ? { kind: 'debug', summary: 'your own debug capture', ...catalogue.debug } : null);
  if (!entry) return io.refuse(LINES.unknown(kind));
  if (io.json) return json(entry, io);
  const isAction = (catalogue.actions || []).includes(entry);
  const out = [`${isAction ? 'mc me act' : 'mc me'} ${kind}  ${entry.summary || ''}`.trimEnd()];
  if (entry.requiresDebug) out.push('needs debug on — mc me debug on --ttl 3600');
  if (isAction) out.push('a dry run until --apply --reason "<why>"');
  const params = Object.entries(entry.params || {});
  if (!params.length) out.push('takes nothing');
  for (const [name, param] of params) {
    const kindOf = param.values ? param.values.join('|') : param.type;
    const bounds = [param.min !== undefined ? `≥ ${param.min}` : '', param.max !== undefined ? `≤ ${param.max}` : '',
      param.default !== undefined ? `default ${param.default}` : '', param.required ? 'required' : ''].filter(Boolean).join(', ');
    out.push(`  --${name} <${kindOf}>  ${param.summary || ''}${bounds ? ` (${bounds})` : ''}`.trimEnd());
  }
  io.stdout.write(`${out.join('\n')}\n`);
  return 0;
}

function show(answer, io) {
  if (io.json) return json(answer, io);
  io.stdout.write(`${readable(answer.data).join('\n')}\n`);
  return 0;
}

function logs(answer, io) {
  if (io.json) return json(answer, io);
  const data = answer.data || {};
  const lines = data.lines || [];
  const out = [`${lines.length} line${lines.length === 1 ? '' : 's'} from ${data.from} to ${data.to}`];
  for (const line of lines) {
    const timing = line.wallMs !== undefined ? `  ${line.outcome ?? ''} ${line.wallMs ?? '?'} ms` : '';
    out.push(`${line.at} ${line.side ?? ''} ${line.level ?? ''} ${line.message ?? ''}${timing}`.replace(/ {2,}(?=\S)/gu, ' '));
  }
  io.stdout.write(`${out.join('\n')}\n`);
  return 0;
}

function debug(answer, io) {
  if (io.json) return json(answer, io);
  const state = answer.debug || {};
  io.stdout.write(state.enabled
    ? `debug capture is on for your account${state.expiresAt ? ` until ${state.expiresAt}` : ''}\n`
    : 'debug capture is off for your account\n');
  return 0;
}

function acted(action, answer, io) {
  if (io.json) json(answer, io);
  else if (answer.dryRun) io.stdout.write(`${[...readable({ plan: answer.plan ?? null, counts: answer.counts || {} })].join('\n')}\n`);
  else io.stdout.write(`${[`${action} applied`, ...readable({ result: answer.result ?? null, counts: answer.counts || {} })].join('\n')}\n`);
  // A dry run is an answer, not a refusal: it says so and exits 0.
  if (answer.dryRun) io.stderr.write(`mc: ${LINES.dryRun(action)}\n`);
  return 0;
}

/** A JSON value as indented `key: value` lines. */
export function readable(value, indent = '') {
  if (value === null || typeof value !== 'object') return [`${indent}${scalar(value)}`];
  if (Array.isArray(value)) {
    if (!value.length) return [`${indent}(none)`];
    return value.flatMap((item) => {
      if (item === null || typeof item !== 'object') return [`${indent}- ${scalar(item)}`];
      const [first, ...rest] = readable(item, `${indent}  `);
      return [`${indent}- ${first.trimStart()}`, ...rest];
    });
  }
  const entries = Object.entries(value);
  if (!entries.length) return [`${indent}(none)`];
  return entries.flatMap(([key, item]) => (item !== null && typeof item === 'object' && (Array.isArray(item) ? item.length : Object.keys(item).length)
    ? [`${indent}${key}:`, ...readable(item, `${indent}  `)]
    : [`${indent}${key}: ${item !== null && typeof item === 'object' ? '(none)' : scalar(item)}`]));
}

function scalar(value) {
  return typeof value === 'string' ? value : JSON.stringify(value);
}

export function usage() {
  return commandUsage('me');
}
