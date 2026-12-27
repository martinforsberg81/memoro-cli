/** `mc notify` — one line to Martin's phone (src/mc/notify.js). A person's, and the interactive desk's. */
import { commandUsage } from '../command-help.js';
import { readNotifications, sendNotification, TEXT_LIMIT } from '../notify.js';
import { personCommandRefusal, sessionIdentity } from '../session-role.js';
import { scanArgs } from './flags.js';

export const usage = () => commandUsage('notify');

const ROUTE = {
  strictValues: ['--url'], booleans: ['--log'],
  check: ({ flags, positional }) => {
    if (flags.log) return positional.length || flags.url ? 'mc notify --log takes nothing else' : null;
    if (positional.length !== 1 || !positional[0].trim()) return 'mc notify takes one text';
    if (positional[0].length > TEXT_LIMIT || positional[0].includes('\n')) return `the text is one line of at most ${TEXT_LIMIT} characters`;
    return null;
  },
};
export const ROUTES = { '': ROUTE, '*': ROUTE };

export async function run(argv, deps = {}) {
  const { stdout = process.stdout, stderr = process.stderr, env = process.env, cwd = process.cwd() } = deps;
  const scanned = scanArgs(argv, ROUTE);
  const wrong = scanned.error || ROUTE.check(scanned);
  if (wrong) { stderr.write(`mc: ${wrong}\n${usage()}`); return 2; }
  // Checked here and not in the route, which the help's own placeholder is read with.
  if (scanned.flags.url && !/^https:\/\/\S+$/u.test(scanned.flags.url)) { stderr.write('mc: --url takes an https address\n'); return 2; }
  if (scanned.flags.log) {
    for (const row of readNotifications(env).slice(-20)) stdout.write(`${row.at}  ${row.sent ? 'requested' : `not sent (${row.why})`}  ${row.text}\n`);
    return 0;
  }
  const desk = sessionIdentity({ cwd, env }).role === 'martin' && env.MC_HEADLESS !== '1';
  const refused = desk ? null : personCommandRefusal('mc notify', { cwd, env });
  if (refused) { stderr.write(`mc: ${refused}\n`); return 2; }
  const row = await (deps.send || sendNotification)({ text: scanned.positional[0], url: scanned.flags.url || null }, { env });
  if (!row.sent) { stderr.write(`mc: the notification was not sent — ${row.why}\n`); return 1; }
  stdout.write('mc: Claude has asked for the push — whether the phone showed it is not known here\n');
  return 0;
}
