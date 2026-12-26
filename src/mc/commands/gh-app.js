/**
 * `mc gh-app` — the switch to the GitHub App (src/mc/github-app.js).
 *
 *   mc gh-app on       git and gh sign in as the app, from the next call
 *   mc gh-app off      back to this machine's own login
 *   mc gh-app status   on or off, the key, and whether GitHub takes it
 */
import { scanArgs } from './flags.js';
import { commandUsage } from '../command-help.js';
import { appOn, appStatus, turnOff, turnOn } from '../github-app.js';

export function usage() {
  return commandUsage('gh-app');
}

const none = (word) => ({ positional }) => (positional.length ? `mc gh-app ${word} takes no ${positional[0]}` : null);

/** Each subcommand and the scan it is read with. help-routes.test.js walks the help with it. */
export const ROUTES = {
  '': { booleans: [], check: () => null },
  on: { booleans: [], check: none('on') },
  off: { booleans: [], check: none('off') },
  status: { booleans: [], check: none('status') },
};

export async function run(argv, deps = {}) {
  const stdout = deps.stdout || process.stdout;
  const stderr = deps.stderr || process.stderr;
  const env = deps.env || process.env;
  const [sub = '', ...rest] = argv;
  if (!Object.hasOwn(ROUTES, sub)) { stderr.write(`mc: mc gh-app has no subcommand ${sub}\n${usage()}`); return 2; }
  const scanned = scanArgs(rest, ROUTES[sub]);
  const refused = scanned.error || ROUTES[sub].check(scanned);
  if (refused) { stderr.write(`mc: ${refused}\n${usage()}`); return 2; }

  try {
    if (sub === 'on') {
      await turnOn({ env });
      stdout.write('mc gh-app: on — git and gh sign in as the GitHub App from their next call\n');
      stdout.write('mc gh-app: the runner, the server and sessions started by an earlier mc keep this machine\'s login until restarted\n');
      return 0;
    }
    if (sub === 'off') {
      const { wasOn } = turnOff({ env });
      stdout.write(`mc gh-app: ${wasOn ? 'off' : 'already off'} — git and gh use this machine's own login\n`);
      return 0;
    }
    const status = await appStatus({ env });
    stdout.write(appOn(env)
      ? `mc gh-app: on since ${status.since} — git and gh sign in as the GitHub App\n`
      : 'mc gh-app: off — git and gh use this machine\'s own login\n');
    stdout.write(status.problem
      ? `mc gh-app: ${status.problem}\n`
      : `mc gh-app: GitHub takes the key ${status.key}\n`);
    return status.problem ? 1 : 0;
  } catch (error) {
    stderr.write(`mc: ${error.message}\n`);
    return 1;
  }
}
