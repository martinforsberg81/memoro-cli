/**
 * `mc radar` — what changes outside: providers' terms, sub-processor lists and notices every week, law in Sweden,
 * Denmark and the EU once a month. The runner starts it; these verbs show what it did and start it by hand. What
 * may concern us is reported to `mc legal`, which is where it is judged and answered.
 */
import { commandUsage } from '../command-help.js';
import { runRadarPass } from '../radar.js';
import { logText, statusText } from '../radar-state.js';
import { scanArgs } from './flags.js';

const bare = ({ positional }) => (positional.length ? 'mc radar takes no such word' : null);
export const ROUTES = {
  '': { check: bare },
  run: { booleans: ['--providers', '--law'], check: bare },
  log: { strictValues: ['--since'], check: bare },
};

export function usage() { return commandUsage('radar'); }

const day = (text) => /^\d{4}-\d{2}-\d{2}$/u.test(text) && !Number.isNaN(Date.parse(text))
  && new Date(text).toISOString().startsWith(text);

const clock = (iso) => {
  const time = new Date(iso);
  return [time.getHours(), time.getMinutes()].map((part) => String(part).padStart(2, '0')).join(':');
};

export async function run(argv, deps = {}) {
  const env = deps.env ?? process.env;
  const stdout = deps.stdout ?? process.stdout;
  const stderr = deps.stderr ?? process.stderr;
  const now = deps.now ?? (() => new Date());
  const [word, ...rest] = argv;
  const verb = word === 'run' || word === 'log' ? word : '';
  const parsed = scanArgs(verb ? rest : argv, ROUTES[verb]);
  const refusal = parsed.error ?? ROUTES[verb].check(parsed);
  if (refusal) { stderr.write(`mc: ${refusal}\n${usage()}`); return 2; }
  try {
    if (verb === 'log') {
      if (!day(parsed.flags.since ?? '')) { stderr.write('mc: mc radar log takes --since <YYYY-MM-DD>\n'); return 2; }
      stdout.write(logText(env, parsed.flags.since));
      return 0;
    }
    if (verb === '') { stdout.write(statusText(env, now())); return 0; }
    const parts = ['providers', 'law'].filter((part) => parsed.flags[part]);
    const out = await (deps.pass ?? runRadarPass)({ env, now, manual: true, parts: parts.length ? parts : null,
      deps: { stderr, say: (line) => stdout.write(`${line}\n`), ...deps.radar } });
    if (!out.started) {
      const why = out.busy ? `radar is already running since ${clock(out.busy)}` : out.reason;
      stderr.write(`mc: ${why ?? 'nothing was read'}\n`);
      return 1;
    }
    stdout.write(statusText(env, now()));
    return out.ok ? 0 : 1;
  } catch (error) {
    stderr.write(`mc: radar — ${error.message}\n`);
    return 1;
  }
}
