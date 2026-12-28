/** The CLI is only a client of the server's admission and fixed projections. */
import { createHash, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { runScriptWithKeys } from '../keys-run.js';
import { collectTotals, TOTAL_AREAS } from '../admin-totals.js';
import { signInTool } from '../tool-sign-in.js';
import { getSecret, setSecret } from '../../lib/keychain.js';
import { promptSecret } from '../../lib/prompt.js';
import { commandUsage } from '../command-help.js';
import { readKeysDotenv } from '../keys-dotenv.js';
import { ADMIN_KEY_VARIABLES } from '../admin-token.js';
import { scanArgs } from './flags.js';
import { personCommandRefusal } from '../session-role.js';

const URL_ROOT = 'https://meetmemoro.app';
const TOKEN = 'MEMORO_ADMIN_DEVICE_TOKEN';
const ACCOUNT = /^usr_[a-zA-Z0-9]{6,64}$/;
const noWords = ({ positional }) => positional.length ? 'no positional arguments' : null;
const CASE = /^[1-9]\d{0,14}$/;
const namedAccount = ({ flags }) => {
  if (flags.case !== null && !CASE.test(flags.case)) return 'give the number of one case with --case';
  if (flags.account === null) return flags.case === null ? 'name the account with --case <n> or --account <account>' : null;
  return ACCOUNT.test(flags.account) ? null : 'give one account number with --account';
};
// A case is a reason in itself; an account number needs one said.
const openingReason = ({ flags }) => flags.code && !flags.reason && !flags.case ? 'opening an account by its number needs --reason or --case' : null;
export function usage() { return commandUsage('admin'); }

const keyActSpec = {
  strictValues: ['--reason'],
  check: ({ positional, flags }) => positional.length !== 1 || !Object.hasOwn(ADMIN_KEY_VARIABLES, positional[0])
    ? 'give one narrow key name: totals, suggestions or tests'
    : !flags.reason?.trim() ? 'give --reason <why>' : null,
};
const ordinarySpec = {
  strictValues: ['--reason', '--parameters', '--parameters-file'], booleans: ['--apply'],
  check: ({ positional, flags }) => positional.length !== 1 ? 'give one named act' :
    flags.apply && !flags.reason?.trim() ? 'give --reason <why> with --apply' : flags.parameters && flags['parameters-file'] ? 'use one parameter source' : null,
};
const requiredReason = ({ flags }) => !flags.reason?.trim() ? 'give --reason <why>' : null;
const jobSpec = { strictValues: ['--reason', '--parameters'], check: input => input.positional.length !== 1 ? 'give one registered job name' : requiredReason(input) };
const totalSpec = { booleans: ['--totals-key', '--json'], check: noWords };
export const ROUTES = {
  '': totalSpec,
  ...Object.fromEntries(TOTAL_AREAS.map(area => [area, totalSpec])),
  login: { strictValues: ['--code'], check: noWords },
  logout: { check: noWords },
  keys: { check: noWords },
  workbench: { strictValues: ['--reason'], check: input => noWords(input) || requiredReason(input) },
  act: ordinarySpec,
  sensitive: { strictValues: ['--reason', '--parameters', '--account'], check: input => input.positional.length !== 1 ? 'give one named sensitive act' : requiredReason(input) || (input.flags.account !== null && !ACCOUNT.test(input.flags.account) ? 'give one account number with --account' : null) },
  'nightly rerun': { strictValues: ['--reason'], booleans: ['--apply'], check: ordinarySpec.check },
  'errors status': { strictValues: ['--reason'], booleans: ['--apply'], check: input => input.positional.length !== 2 ? 'give a fingerprint and status' : input.flags.apply ? requiredReason(input) : null },
  'errors analyse': { strictValues: ['--reason'], booleans: ['--apply'], check: input => noWords(input) || (input.flags.apply ? requiredReason(input) : null) },
  'errors purge': { strictValues: ['--reason', '--older-than'], check: input => noWords(input) || requiredReason(input) || (!/^[1-9]\d{0,3}d$/.test(input.flags['older-than'] || '') ? 'give --older-than <days>d' : null) },
  'jobs run': jobSpec,
  'keys stop': keyActSpec,
  'keys replace': keyActSpec,
  'setup-value': { check: noWords },
  'setup-phone': { check: noWords },
  user: {
    strictValues: ['--account', '--case', '--reason', '--code'],
    check: input => noWords(input) || namedAccount(input) || openingReason(input),
  },
  'credits deposit': {
    strictValues: ['--account', '--case', '--reason', '--code'],
    check: input => namedAccount(input) ||
      (input.positional.length !== 1 || !/^[1-9]\d*$/.test(input.positional[0]) || !Number.isSafeInteger(Number(input.positional[0])) ? 'give a positive whole number of credits' : null) ||
      openingReason(input),
  },
  'account delete': {
    strictValues: ['--account', '--reason'], booleans: ['--owner-request-verified'],
    check: input => noWords(input) || (!ACCOUNT.test(input.flags.account || '') || !input.flags.reason?.trim() || !input.flags['owner-request-verified']
      ? 'give --account, --reason and --owner-request-verified after independently establishing the owner’s request' : null),
  },
  'breach-notice': {
    strictValues: ['--to', '--text', '--reason', '--continue'],
    check: input => noWords(input) || (!input.flags.reason?.trim() ||
      (input.flags.continue ? input.flags.to || input.flags.text : !input.flags.to || !input.flags.text)
      ? 'give --to <account-numbers.txt> --text <notice.json> --reason <why> or --continue <approval> --reason <why>' : null),
  },
  log: { strictValues: ['--code'], check: ({ positional }) => positional.length !== 1 ? 'give one approval number' : null },
  approve: {
    strictValues: ['--code'],
    check: ({ positional }) => positional.length !== 1 ? 'give one approval number' : null,
  },
};

function base32Secret() {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const bytes = randomBytes(20);
  let buffer = 0, bits = 0, result = '';
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) { bits -= 5; result += alphabet[(buffer >> bits) & 31]; }
  }
  return result;
}

const errors = {
  personal_sign_in_required: 'your device sign-in is not accepted — mc admin login',
  sign_in_expired: 'the four-hour sign-in is not open — mc admin login',
  phone_not_set_up: 'the phone is not set up — mc admin setup-value, then mc admin setup-phone',
  phone_unavailable: 'the phone cannot be checked — repair the server configuration',
  setup_value_required: 'the Cloudflare setup value is not accepted',
  setup_value_used: 'the Cloudflare setup value has already been used',
  new_phone_secret_required: 'use a new authenticator entry',
  code_required: 'a code is needed — add --code <code>',
  wrong_or_used_code: 'wrong or used code, nothing changed — wait for the next code and try again',
  locked: 'the door is locked for fifteen minutes after five wrong codes',
  account_not_open: 'the account is not open — add --code <code>, and --reason "<why>" with --account',
  account_and_reason_required: 'name one account by --case, or by --account with a reason',
  case_not_found: 'no case with that number is in an inbox you can open',
  case_has_no_account: 'no account signs in with the address the case came from',
  case_has_several_senders: 'more than one address has written in the case — name the account with --account',
  case_has_several_accounts: 'more than one account has the address the case came from — name the account with --account',
  case_in_several_inboxes: 'more than one of your inboxes has a case with that number — name the account with --account',
  parameters_refused: 'only the documented parameters are accepted',
  account_not_found: 'that account does not exist',
  account_not_active: 'that account has no active credit wallet',
  approval_expired: 'make a new preview in the current sign-in',
  approval_not_found: 'that approval does not belong to this sign-in',
  preview_changed: 'the account changed after the preview',
  audit_record_required: 'the audit could not be written — repair audit storage before retrying',
  phone_changed: 'the phone changed — mc admin login',
  try_again: 'a concurrent request changed the authorization — try again',
  key_not_new: 'the shared key store must have a new value for that key',
  key_not_active: 'that key is not active',
  key_preview_changed: 'the key changed after the preview',
  invalid_key_change: 'give one key, a valid reason, and a new value in the shared key store for replacement',
  verified_owner_request_required: 'independently establish the owner’s request, then give the explicit account number, reason and --owner-request-verified',
  open_by_account_number: 'open the account by its number with a code; a case alone is not proof of the owner’s request',
  account_not_available: 'the account is not available for a new deletion',
  account_deletion_requires_accounting_retention: 'the accounting retention gate refused deletion',
  account_deletion_requires_accounting_archive: 'the account needs a fresh accounting archive before deletion',
  'account-writers-active': 'account writers have not drained',
  invalid_notice: 'give unique account numbers and the existing notice fields: description, dataInvolved, actionsTaken and optional userActions',
  no_failed_recipients: 'there are no known failed recipients to retry, or unattempted recipients remain',
  reason_required: 'give --reason <why>',
  invalid_act: 'give a known act and its parameters',
  invalid_job_parameters: 'give a registered writing job, its parameters and a reason',
  job_preview_refused: 'the registered job preview was refused or unavailable',
  act_refused: 'the existing action was refused',
};

function until(value) {
  return typeof value === 'string' ? value.slice(11, 16) + ' UTC' : 'unknown';
}

const number = new Intl.NumberFormat('en-US', { maximumFractionDigits: 6 });
const day = value => typeof value === 'string' ? value.slice(0, 10) : 'unknown';
const quantity = value => typeof value === 'number' && Number.isFinite(value) ? number.format(value) : 'unknown';

function printChoice(body, stdout) {
  if (Number.isSafeInteger(body.chosenByCase)) stdout.write(`  Chosen by case ${body.chosenByCase}. The sender's address is not proof of who wrote.\n`);
}

function printPreview(body, stdout) {
  stdout.write(`  ${body.account}   credits ${quantity(body.before)} → ${quantity(body.after)}   (the account is open until ${until(body.openUntil)})\n`);
  stdout.write(`  Nothing changed. To do it: mc admin approve ${body.approval} --code <code>   (until ${until(body.expiresAt)})\n`);
  printChoice(body, stdout);
}

function printActReceipt(body, stdout) {
  if (['maintenance.job', 'errors.purge', 'sensitive.act'].includes(body.operation)) {
    stdout.write(`  ${body.name || body.action || 'resolved errors'}: ${body.outcome}${body.status ? ` (${body.status})` : ''}.\n`);
    const { approval, operation, outcome, name, ok, ...receipt } = body;
    stdout.write(JSON.stringify(receipt, null, 2) + '\n');
    if (outcome === 'not known') stdout.write(`  Read this approval: mc admin approve ${approval}\n`);
    return true;
  }
  if (body.operation === 'account.delete') {
    stdout.write(`  ${body.account}   deletion: ${body.deletionStatus.replaceAll('-', ' ')}\n`);
    if (body.error === 'audit_record_required') stdout.write('  The audit could not be written. Repair audit storage first.\n');
    if (body.outcome !== 'done') stdout.write(`  ${body.outcome}. Read or resume: mc admin approve ${body.approval}\n`);
    else stdout.write('Done. The account deletion completed.\n');
    return true;
  }
  if (body.operation === 'breach.notice') {
    stdout.write(`  ${body.outcome}: ${body.sent} sent, ${body.failed.length} failed, ${body.unknown.length} not known, ${body.pending} pending, ${body.unavailable} unavailable.\n`);
    if (body.failed.length) stdout.write(`  Failed: ${body.failed.join(' ')}\n  To retry: mc admin breach-notice --continue ${body.approval} --reason "<why>"\n`);
    if (body.unknown.length) stdout.write(`  Not known (not resent): ${body.unknown.join(' ')}\n`);
    if (body.pending) stdout.write(`  To continue: mc admin approve ${body.approval}\n`);
    if (body.error === 'audit_record_required') stdout.write('  The audit could not be written. Repair audit storage first.\n');
    return true;
  }
  return false;
}

function say(kind, result, stdout, stderr) {
  const body = result.body;
  if (kind === 'act' && body?.operation === 'ordinary.act') {
    if (body.preview) {
      stdout.write(`  Would perform ${body.action}: ${JSON.stringify(body.preview)}. Nothing was run.\n  To do it: add --apply --reason "<why>"\n`);
      return 0;
    }
    stdout.write(`  ${body.action}: ${body.outcome}.\n`);
    if (body.result) stdout.write(JSON.stringify(body.result, null, 2) + '\n');
    if (body.error) stderr.write(`mc: ${errors[body.error] || body.error}\n`);
    return body.outcome === 'done' ? 0 : 1;
  }
  if (['approve', 'breach-log'].includes(kind) && body?.operation && printActReceipt(body, stdout)) return body.outcome === 'done' || kind === 'breach-log' ? 0 : 1;
  if (!result.ok || !body?.ok) {
    if (body?.outcome === 'not known' || body?.outcome === 'partly done' || !body) {
      stderr.write(`mc: ${body?.outcome === 'partly done' ? 'partly done' : 'not known'} — ${body?.check || 'the reply did not arrive; read the operation status before trying again'}\n`);
      return 1;
    }
    const message = errors[body.error] || 'the request was refused';
    stderr.write(`mc: ${message}${message.includes('nothing changed') ? '' : ', nothing changed'}\n`);
    if (body.preview) printPreview(body.preview, stdout);
    return 2;
  }
  if (kind === 'login') stdout.write(`Signed in until ${until(body.expiresAt)}.\n`);
  if (kind === 'logout') stdout.write('Signed out. The device sign-in remains under your account’s devices.\n');
  if (kind === 'setup') stdout.write(body.noticeOnly ? 'Done. The setup notice was recovered; keep the authenticator already enrolled.\n' : 'Done. Earlier administration sign-ins are closed. Sign in with the new authenticator.\n');
  if (kind === 'user') {
    stdout.write(`  ${body.account}   ${body.status}   created ${day(body.created)}   last active ${day(body.lastActive)}\n`);
    stdout.write(`  credits ${quantity(body.credits)}   buys ${quantity(body.monthlyPurchase)} a month\n`);
    stdout.write(`  deposits   ${body.deposits.map(d => `${day(d.date)} +${quantity(d.amount)} ${d.kind}`).join('   ') || 'none'}\n`);
    stdout.write(`  items      ${quantity(body.items.done)} done   ${quantity(body.items.waiting)} waiting   ${quantity(body.items.failed)} failed\n`);
    printChoice(body, stdout);
  }
  if (kind === 'deposit') printPreview(body, stdout);
  if (kind === 'keys') {
    for (const key of body.keys) {
      stdout.write(`  ${key.name}   ${key.status}   last recorded use: ${key.lastUsedAt || 'none'}${key.name === 'totals' ? ' (excludes checks while the app is closed)' : ''}\n`);
    }
  }
  if (kind === 'key-change') {
    stdout.write(`  ${body.name}   ${body.action === 'stop' ? 'stop this key' : 'replace with the value in the shared key store'}\n`);
    if (body.action === 'replace') stdout.write(`  New key SHA-256: ${body.replacementHash}\n`);
    stdout.write(`  Nothing changed on the server. To do it: mc admin approve ${body.approval} --code <code>   (until ${until(body.expiresAt)})\n`);
  }
  if (['job-run', 'errors-purge', 'sensitive-act'].includes(kind)) {
    if (kind === 'errors-purge') stdout.write(`  ${quantity(body.preview.resolvedErrors)} resolved errors older than ${body.preview.olderThanDays} days would be erased.\n`);
    else stdout.write(`  ${body.name || body.action} dry run:\n${JSON.stringify(body.preview, null, 2)}\n`);
    stdout.write(`  Nothing changed. To do it: mc admin approve ${body.approval} --code <code>   (until ${until(body.expiresAt)})\n`);
  }
  if (kind === 'account-delete') {
    stdout.write(`  ${body.account}   ${quantity(body.items)} items   ${body.activePurchase ? 'active monthly purchase (cancelled by deletion)' : 'no active purchase'}\n`);
    stdout.write('  The account is erased and cannot be brought back. Statutory records and bounded processor copies follow the existing deletion policy.\n');
    stdout.write(`  Nothing changed. To do it: mc admin approve ${body.approval} --code <code>   (until ${until(body.expiresAt)})\n`);
  }
  if (kind === 'breach-notice') {
    stdout.write(`  ${quantity(body.recipients)} recipients. This is the mail (template shown in English; sent in each recipient’s language):\n  ${body.subject}\n${body.text}\n`);
    stdout.write(`  Nothing was sent. To send it: mc admin approve ${body.approval} --code <code>   (until ${until(body.expiresAt)})\n`);
  }
  if (kind === 'approve') {
    if (Object.hasOwn(ADMIN_KEY_VARIABLES, body.name)) stdout.write(`Done. ${body.name} key ${body.action === 'stop' ? 'stopped' : 'replaced'}.\n`);
    else stdout.write(`Done. ${body.account} has ${quantity(body.credits)} credits.\n`);
  }
  return 0;
}

async function request(kind, body, token, deps) {
  try {
    const response = await (deps.fetch || fetch)(`${URL_ROOT}/api/admin/operator/${kind}`, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30_000),
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });
    const data = await response.json().catch(() => null);
    return { ok: response.ok, status: response.status, body: data };
  } catch { return { ok: false, status: 0, body: null }; }
}

async function deviceToken(deps, stdout, stderr) {
  let token = await (deps.getSecret || getSecret)(TOKEN);
  if (token) {
    // No code, no grant, no account lookup: check that this device is still
    // approved before prompting for an authenticator code.
    const probe = await request('login', {}, token, deps);
    if (probe.body?.error !== 'personal_sign_in_required') return token;
  }
  const exit = await signInTool({
    tool: 'mc-admin', account: TOKEN, baseUrl: URL_ROOT,
    who: 'an allowed administration account',
    success: 'Device approved.',
  }, { stdout, stderr, deps: {
    ...deps,
    interactive: deps.isTTY ?? process.stdin.isTTY,
    promptLine: deps.promptLine || deps.promptSecret || promptSecret,
    setSecret: deps.setSecret || setSecret,
  } });
  return exit === 0 ? (deps.getSecret || getSecret)(TOKEN) : null;
}

export async function run(argv, deps = {}) {
  const stdout = deps.stdout || process.stdout;
  const stderr = deps.stderr || process.stderr;
  const env = deps.env || process.env;
  const fail = line => { stderr.write(`mc: ${line}\n`); return 2; };
  if (argv.length === 1 && ['--help', '-h'].includes(argv[0])) {
    stdout.write(commandUsage('admin')); return 0;
  }
  const overview = !argv.length || argv[0].startsWith('--');
  const route = overview ? 'overview' : (['credits', 'account', 'nightly', 'errors', 'jobs'].includes(argv[0]) || argv[0] === 'keys' && ['stop', 'replace'].includes(argv[1])) ? argv.slice(0, 2).join(' ') : argv[0];
  const spec = ROUTES[route];
  if (!spec || !Object.hasOwn(ROUTES, route)) return fail('unknown admin command — mc admin --help');
  const scanned = scanArgs(argv.slice(overview ? 0 : route.includes(' ') ? 2 : 1), spec);
  const error = scanned.error || spec.check(scanned);
  if (error) return fail(error);
  if (['approve', 'log'].includes(route) && !/^[0-9a-f-]{36}$/.test(scanned.positional[0])) return fail('give one approval number');
  if (TOTAL_AREAS.includes(route)) {
    const json = scanned.flags.json;
    if (scanned.flags['totals-key']) {
      const script = fileURLToPath(new URL('../../../scripts/admin-totals.js', import.meta.url));
      try {
        return await (deps.runScriptWithKeys || runScriptWithKeys)(script, [route, ...(json ? ['--json'] : [])], { env, stdout, stderr, cwd: deps.cwd || process.cwd(), home: deps.home });
      } catch { return fail('totals key runner unavailable'); }
    }
    if (env.MC_HEADLESS === '1') return fail('unattended sessions may read only with --totals-key');
    try {
      const token = await (deps.getSecret || getSecret)(TOKEN);
      if (!token) return fail('your device is not signed in — mc admin login');
      return await collectTotals(route, token, { json, stdout, stderr, fetch: deps.fetch });
    } catch { return fail('totals read unavailable'); }
  }
  if (env.MC_HEADLESS === '1') return fail('administration is refused to an unattended session');
  const personOnly = ['setup-value', 'setup-phone'].includes(route);
  const tty = deps.isTTY ?? process.stdin.isTTY;
  if (personOnly) {
    const refused = personCommandRefusal('mc admin ' + route, { env, cwd: deps.cwd || process.cwd() });
    if (refused || !tty) return fail(refused || 'phone setup requires a person at the terminal');
    if (route === 'setup-value') {
      stdout.write(`Set MC_ADMIN_SETUP_VALUE in Cloudflare to this new value, then run mc admin setup-phone:\n${randomBytes(32).toString('hex')}\n`);
      return 0;
    }
  }
  const { flags, positional } = scanned;
  const prompt = deps.promptSecret || promptSecret;
  try {
    const token = ['login', 'setup-phone'].includes(route)
      ? await deviceToken(deps, stdout, stderr) : await (deps.getSecret || getSecret)(TOKEN);
    if (!token) return fail('your device is not signed in — mc admin login');
    if (route === 'setup-phone') {
      const setupValue = await prompt('Cloudflare setup value: ');
      const check = await request('setup', { setupValue }, token, deps);
      if (check.body?.error !== 'code_required') return say('setup', check, stdout, stderr);
      const secret = base32Secret();
      stdout.write(`Add an authenticator entry named Memoro administration, time-based, six digits, using this key:\n${secret}\n`);
      const code = await prompt('Code from your authenticator app: ');
      return say('setup', await request('setup', { setupValue, secret, code }, token, deps), stdout, stderr);
    }
    if (route === 'login') {
      if (!flags.code && !tty) return fail('add --code <code> or sign in at a terminal');
      const code = flags.code || await prompt('Code from your authenticator app: ');
      return say('login', await request('login', { code }, token, deps), stdout, stderr);
    }
    let kind = route;
    let body = {};
    if (route === 'workbench') body = { reason: flags.reason };
    if (route === 'act' || ['nightly rerun', 'errors status', 'errors analyse'].includes(route)) {
      kind = 'act';
      const action = route === 'act' ? positional[0] : route === 'nightly rerun' ? 'nightly.rerun' : route === 'errors status' ? 'error.status' : 'errors.analyse';
      const parameters = route === 'nightly rerun' ? { task: positional[0] } : route === 'errors status' ? { fingerprint: positional[0], status: positional[1] } : flags.parameters ? JSON.parse(flags.parameters) : flags['parameters-file'] ? JSON.parse(await (deps.readFile || readFile)(flags['parameters-file'], 'utf8')) : {};
      body = { action, parameters, apply: flags.apply, ...(flags.reason && { reason: flags.reason }) };
    }
    if (route === 'sensitive') {
      kind = 'sensitive-act';
      body = { action: positional[0], parameters: flags.parameters ? JSON.parse(flags.parameters) : {}, reason: flags.reason, ...(flags.account && { account: flags.account }) };
    }
    if (route === 'jobs run') {
      kind = 'job-run';
      body = { name: positional[0], parameters: flags.parameters ? JSON.parse(flags.parameters) : {}, reason: flags.reason };
    }
    if (route === 'errors purge') {
      kind = 'errors-purge';
      body = { olderThanDays: Number(flags['older-than'].slice(0, -1)), reason: flags.reason };
    }
    if (route === 'user' || route === 'credits deposit') {
      body = { ...(flags.account ? { account: flags.account } : {}), ...(flags.case ? { case: Number(flags.case) } : {}), ...(flags.reason ? { reason: flags.reason } : {}), ...(flags.code ? { code: flags.code } : {}) };
      if (route === 'credits deposit') {
        kind = 'deposit';
        body.amount = Number(positional[0]);
      }
    }
    if (route === 'keys stop' || route === 'keys replace') {
      kind = 'key-change';
      body = { name: positional[0], action: route.slice('keys '.length), reason: flags.reason };
      if (body.action === 'replace') {
        // The shared source is the one mc keys runs already use. The operator
        // puts a new random value there; only its hash ever reaches this door.
        const { values } = (deps.readKeysDotenv || readKeysDotenv)({ env, home: deps.home || env.HOME, cwd: deps.cwd || process.cwd() });
        const newKey = values[ADMIN_KEY_VARIABLES[body.name]];
        if (!/^[a-f0-9]{64}$/.test(newKey || '')) return fail('put a new 32-byte hex key in the shared mc keys source first');
        body.replacementHash = createHash('sha256').update(newKey).digest('hex');
      }
    }
    if (route === 'account delete') {
      kind = 'account-delete';
      body = { account: flags.account, reason: flags.reason, ownerRequestVerified: true };
    }
    if (route === 'breach-notice') {
      if (flags.continue) body = { continue: flags.continue, reason: flags.reason };
      else {
        const read = deps.readFile || readFile;
        const accounts = (await read(flags.to, 'utf8')).split(/\s+/).filter(Boolean);
        if (!accounts.length || !accounts.every(account => ACCOUNT.test(account)) || new Set(accounts).size !== accounts.length) return fail('the recipient file must contain unique account numbers');
        const notice = JSON.parse(await read(flags.text, 'utf8'));
        body = { accounts, notice, reason: flags.reason };
      }
    }
    if (route === 'log') kind = 'breach-log';
    if (route === 'approve' || route === 'log') body = { approval: positional[0], ...(flags.code ? { code: flags.code } : {}) };
    const result = await request(kind, body, token, deps);
    if (kind === 'workbench' && result.ok) {
      if (result.body?.snapshot?.version !== 1) return fail('invalid global workbench snapshot');
      stdout.write(JSON.stringify(result.body.snapshot) + '\n');
      return 0;
    }
    if (kind === 'approve' && (!result.body || result.body.outcome === 'not known' && !result.body.operation)) {
      stderr.write(`mc: not known — read the same approval with mc admin approve ${body.approval} (no code).\n`);
      return 1;
    }
    return say(kind, result, stdout, stderr);
  } catch {
    return fail('the command could not finish — no secret is printed');
  }
}
