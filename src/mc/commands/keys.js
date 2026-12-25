/** Trusted Node scripts receive the shared dotenv entries in their child environment. */
import { listScriptKeys, runScriptWithKeys, serveWithKeys } from '../keys-run.js';
import { readCallsApi, writeCallsApi } from '../billing.js';
import { runnerDir } from '../paths.js';
import { commandUsage } from '../command-help.js';

/** The subcommands; a script's own arguments are its own (help-routes.test.js walks the help with it). */
export const ROUTES = { run: {}, serve: {}, list: {}, api: {} };

export async function run(argv, deps = {}) {
  const [verb, script, ...args] = argv;
  if (verb === 'run' && script && !script.startsWith('-')) {
    return runScriptWithKeys(script, args, deps);
  }
  if (verb === 'serve' && script && !script.startsWith('-')) return serveWithKeys(script, args, deps);
  if (verb === 'list' && !script) return listScriptKeys(deps);
  if (verb === 'api' && (script === undefined || ['on', 'off'].includes(script)) && !args.length) return api(script, deps);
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
  stdout.write(`API for mc's own calls (keys run, keys serve, legal translate): ${readCallsApi({ root }) ? 'on' : 'off'}${word ? ' — applies from the next start; a running server keeps its keys' : ''}\n`);
  return 0;
}

// Everything after the script is the script's argv, including --help.
export function handlesHelp(argv) { return ['run', 'serve'].includes(argv[0]) && argv.length >= 2 && !argv[1].startsWith('-'); }
export function usage() {
  return commandUsage('keys');
}
