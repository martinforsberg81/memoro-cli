/**
 * Trusted Node scripts receive the shared dotenv entries in their child
 * environment. `mc keys billing` is apart from them: the two provider keys paid
 * sessions run on, in the computer's key store (src/mc/billing-keys.js).
 */
import { promptSecret } from '../../lib/prompt.js';
import {
  BILLING_KEY_ACCOUNTS, forgetBillingApiKey, readBillingApiKey, storeBillingApiKey,
} from '../billing-keys.js';
import { listScriptKeys, runScriptWithKeys, serveWithKeys } from '../keys-run.js';
import { readCallsApi, writeCallsApi } from '../billing.js';
import { runnerDir } from '../paths.js';
import { commandUsage } from '../command-help.js';

/** The subcommands; a script's own arguments are its own (help-routes.test.js walks the help with it). */
export const ROUTES = { run: {}, serve: {}, list: {}, api: {}, billing: {} };

export async function run(argv, deps = {}) {
  const [verb, script, ...args] = argv;
  if (verb === 'run' && script && !script.startsWith('-')) {
    return runScriptWithKeys(script, args, deps);
  }
  if (verb === 'serve' && script && !script.startsWith('-')) return serveWithKeys(script, args, deps);
  if (verb === 'list' && !script) return listScriptKeys(deps);
  if (verb === 'api' && (script === undefined || ['on', 'off'].includes(script)) && !args.length) return api(script, deps);
  if (verb === 'billing') return billing(argv.slice(1), deps);
  (deps.stderr || process.stderr).write(usage());
  return 1;
}

/** The switch read or set. A headless session reads it only: turning it on spends Martin's money. */
function api(word, { env = process.env, stdout = process.stdout, stderr = process.stderr } = {}) {
  const root = runnerDir(env);
  if (word && env.MC_HEADLESS === '1') {
    stderr.write('mc keys: the API switch is Martin\'s and is refused to a headless session; nothing was changed\n');
    return 2;
  }
  if (word) writeCallsApi(word === 'on', { root });
  stdout.write(`API for mc's own calls (keys run, keys serve): ${readCallsApi({ root }) ? 'on' : 'off'}${word ? ' — applies from the next start; a running server keeps its keys' : ''}\n`);
  return 0;
}

/**
 * `mc keys billing [set|rm <claude|codex>]`: which key is held, put one there,
 * take it out. The value is asked for without being shown, or read from stdin;
 * it is never an argument, and no form prints it.
 */
async function billing(argv, deps) {
  const { env = process.env, stdout = process.stdout, stderr = process.stderr, stdin = process.stdin } = deps;
  const [verb, provider, ...extra] = argv;
  const say = (line, code) => { stderr.write(`mc keys: ${line}\n`); return code; };
  if (!verb) {
    for (const name of Object.keys(BILLING_KEY_ACCOUNTS)) {
      const held = await readBillingApiKey(name, { deps });
      stdout.write(`${held.ok ? `${name}: held as ${BILLING_KEY_ACCOUNTS[name]}` : `${name}: ${held.message}`}\n`);
    }
    return 0;
  }
  if (!['set', 'rm'].includes(verb) || !Object.hasOwn(BILLING_KEY_ACCOUNTS, provider ?? '') || extra.length) {
    return say(`billing takes set or rm and ${Object.keys(BILLING_KEY_ACCOUNTS).join(' or ')} — the key itself is asked for, never an argument`, 2);
  }
  if (env.MC_HEADLESS === '1') return say('the billing keys are Martin\'s and are refused to a headless session; nothing was changed', 2);
  if (verb === 'rm') {
    await forgetBillingApiKey(provider, { deps });
    stdout.write(`mc keys: forgot the ${provider} API key\n`);
    return 0;
  }
  let value;
  try {
    value = String(await (stdin.isTTY ? (deps.promptSecret || promptSecret)(`${provider} API key (not shown): `) : readAll(stdin)) || '').trim();
  } catch {
    return say('nothing was given; nothing was changed', 1);
  }
  if (!value || /\s/u.test(value)) return say(`${value ? 'that is not one key' : 'nothing was given'}; nothing was changed`, 1);
  let where;
  try {
    where = await storeBillingApiKey(provider, value, { deps });
  } catch {
    return say('the key store did not keep it', 1);
  }
  stdout.write(`mc keys: kept the ${provider} API key in ${where === 'file' ? '~/.memoro/secrets.json (mode 0600) — this computer has no key store mc can use' : 'this computer\'s key store'}\n`);
  return 0;
}

async function readAll(stream) {
  let text = '';
  for await (const chunk of stream) text += chunk;
  return text;
}

// Everything after the script is the script's argv, including --help.
export function handlesHelp(argv) { return ['run', 'serve'].includes(argv[0]) && argv.length >= 2 && !argv[1].startsWith('-'); }
export function usage() {
  return commandUsage('keys');
}
