/**
 * What the radar's record says: when it runs, what `mc radar` prints and what the desk's opening shows. The
 * record is `radar` in `signals.json`; nothing here reads a page or memoro.
 */
import { readDeskText } from './desk-budget.js';
import { isoWeek } from './run-plan.js';
import { readSignalsState, signalDay } from './signals-state.js';

export const PARTS = Object.freeze(['providers', 'law']);
/** The desk's opening names an address that has not been read for this long. */
export const UNREAD_WEEKS = 4;
const DAY = 86_400_000;

export const monthOf = (date) => date.toISOString().slice(0, 7);
export const radarOf = (state) => state.radar ??= { runs: [], sources: {}, findings: [] };
const recordOf = (env, read = readDeskText) => radarOf(readSignalsState(env, read));

const lawDue = (radar, date) => radar.law?.month !== monthOf(date) || radar.law.left > 0;

/**
 * What the runner's run reads now: nothing before Monday 06:00 UTC, nothing when the week's own run has been
 * made, and never a part that any run has tried this week.
 */
export function radarDue({ state, now }) {
  const radar = radarOf(state);
  if (now.getUTCDay() === 1 && now.getUTCHours() < 6) return [];
  const ran = radar.runs.filter((run) => run.week === isoWeek(now));
  if (ran.some((run) => !run.manual)) return [];
  const tried = (part) => ran.some((run) => run.parts.includes(part));
  return PARTS.filter((part) => !tried(part) && (part !== 'law' || lawDue(radar, now)));
}

const nextMonday = (date) => new Date(Date.parse(signalDay(date)) + (8 - (date.getUTCDay() || 7)) * DAY);

export function nextRun(radar, part, now) {
  let date = now;
  if (part === 'law' && !lawDue(radar, now)) {
    // The week that holds the 1st has its run on its Monday, so a month that starts later waits for the next one.
    const first = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
    date = first.getUTCDay() === 1 ? first : nextMonday(first);
  }
  const ran = radar.runs.filter((run) => run.week === isoWeek(date));
  if (ran.some((run) => !run.manual || run.parts.includes(part))) date = nextMonday(date);
  return signalDay(date);
}

const ordinal = (n) => `${n}${[11, 12, 13].includes(n % 100) ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`;
const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const line = (label, text) => `${label.padEnd(14)}${text}`;

/** Several addresses of one provider and kind read as one name, with the longest miss. */
function byLabel(rows, value) {
  const found = new Map();
  for (const row of rows) found.set(row.label, Math.max(found.get(row.label) ?? 0, value(row)));
  return [...found];
}

function newLine(radar, run) {
  const found = radar.findings.filter((finding) => finding.run === run.started_at);
  const handed = found.filter((finding) => finding.handed).length;
  const ignored = found.filter((finding) => finding.concerns === 'no').length;
  const waiting = found.length - handed - ignored;
  const said = [
    handed && `${handed} handed to mc legal`,
    ignored && `${ignored} ${ignored === 1 ? 'does' : 'do'} not concern us`,
    waiting && `${waiting} ${waiting === 1 ? 'waits' : 'wait'} for the next run`,
    run.handed_before && `${run.handed_before} from before handed to mc legal`,
  ].filter(Boolean).join(', ');
  return `${found.length}${said ? ` — ${said}` : ''}`;
}

export function statusText(env, now) {
  const radar = recordOf(env);
  const done = (part) => radar.runs.filter((run) => run.ok && run.parts.includes(part)).at(-1)?.started_at.slice(0, 10) ?? 'never';
  const out = [line('last run', PARTS.map((part) => `${part} ${done(part)}`).join(' · '))];
  const run = radar.runs.at(-1);
  if (run && !run.ended_at) out.push(line('running', `since ${run.started_at.slice(0, 16).replace('T', ' ')} UTC`));
  const ended = radar.runs.filter((one) => one.ended_at).at(-1);
  if (ended) {
    if (!ended.ok) out.push(line('failed', `${ended.started_at.slice(0, 10)} — ${ended.reason}`));
    const unread = byLabel(ended.unread ?? [], (row) => row.times).map(([label, times]) => `${label} (${ordinal(times)} time)`);
    if (ended.ok) out.push(line('read', `${ended.read} of ${ended.total} address${ended.total === 1 ? '' : 'es'}${unread.length ? ` · not read: ${unread.join('; ')}` : ''}`));
    else if (unread.length) out.push(line('not read', unread.join('; ')));
    out.push(line('new', newLine(radar, ended)));
  }
  out.push(line('next run', PARTS.map((part) => `${part} ${nextRun(radar, part, now)}`).join(' · ')));
  return `${out.join('\n')}\n`;
}

const became = (finding) => {
  if (finding.concerns === 'no') return 'does not concern us';
  if (finding.handed) return `may concern us — ${finding.handed.case}: ${finding.handed.outcome}`;
  return `may concern us — waits for the next run${finding.problem ? ` (${finding.problem})` : ''}`;
};

/** Every finding from `since` on, with its source and reason. */
export function logText(env, since) {
  const found = recordOf(env).findings.filter((finding) => finding.date >= since);
  if (!found.length) return `no findings since ${since}\n`;
  return found.map((finding) => [
    `${finding.date}  ${finding.title} — ${became(finding)}`,
    `  source  ${[finding.label, finding.url].filter(Boolean).join(' — ')}`,
    `  reason  ${finding.why}`,
  ].join('\n')).join('\n') + '\n';
}

/** The lines of the desk's opening. */
export function deskLines({ env, now, read = readDeskText }) {
  const radar = recordOf(env, read);
  const long = Object.values(radar.sources).filter((source) => source.missed_since)
    .map((source) => ({ ...source, weeks: Math.floor((now - Date.parse(source.missed_since)) / (7 * DAY)) }))
    .filter((source) => source.weeks >= UNREAD_WEEKS);
  const lines = byLabel(long, (row) => row.weeks).map(([label, weeks]) => `Radar cannot read: ${label} — ${count(weeks, 'week')}`);
  const waiting = radar.findings.filter((finding) => finding.concerns === 'may' && !finding.handed).length;
  if (waiting) lines.push(`Radar: ${count(waiting, 'finding')} ${waiting === 1 ? 'waits' : 'wait'} for the next run`);
  return lines;
}
