/**
 * What a desk act waits for, by when it is of use and what result counts as good: the optional keys `after`, `days`,
 * `latest` and `good` of an act in a programme's record (`mc programs act`). `after` lists conditions that must all be
 * met: `deploy` (every goal of the programme done or dropped and its merged memoro pull requests in the live build),
 * `deploy:part-<n>` (the same of that part alone), a day, or `act:<n>` (that act closed). Without it the act waits for
 * the build to finish. `days` are whole days after the last of them; `latest` is the last day the act is of use, a day
 * or `<n>d` counted from the same moment as `days`. Nothing here acts when a condition is met: this module reads the
 * forms, refuses what cannot hold and words them.
 */

export const CONDITION_KEYS = Object.freeze(['after', 'days', 'latest', 'good']);

const AFTER_RE = /^(?:deploy(?::part-[1-9]\d{0,5})?|act:[1-9]\d{0,5}|\d{4}-\d\d-\d\d)$/u;
const RELATIVE_RE = /^(0|[1-9]\d{0,3})d$/u;
const DAY_RE = /^\d{4}-\d\d-\d\d$/u;
const DAY_MS = 86_400_000;

/** A day of the calendar written `YYYY-MM-DD`. */
export function isDay(value) {
  if (typeof value !== 'string' || !DAY_RE.test(value)) return false;
  const at = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(at) && new Date(at).toISOString().startsWith(value);
}

export const isAfter = (value) => typeof value === 'string' && AFTER_RE.test(value) && (!DAY_RE.test(value) || isDay(value));
export const isDays = (value) => Number.isSafeInteger(value) && value >= 1 && value <= 9999;
export const isLatest = (value) => typeof value === 'string' && (RELATIVE_RE.test(value) || isDay(value));

/** The act number of `act:<n>`, or null. */
const actRef = (value) => (value.startsWith('act:') ? Number(value.slice(4)) : null);
const actRefs = (act) => (Array.isArray(act?.after) ? act.after.filter(isAfter).map(actRef).filter((n) => n !== null) : []);
export const addDays = (day, days) => new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

/** Whether act `from` is, or waits through other acts for, act `to`. */
function reaches(acts, from, to, seen = new Set()) {
  if (from === to) return true;
  if (seen.has(from)) return false;
  seen.add(from);
  return actRefs(acts.find((act) => act?.n === from)).some((next) => reaches(acts, next, to, seen));
}

/** Why what `act` waits for cannot hold among `acts` (an unknown act, a cycle), or null. */
export function waitProblem(programme, act, acts) {
  for (const n of actRefs(act)) {
    if (n === act.n) return `act ${act.n} cannot wait for itself — name an act that does not wait for it`;
    if (!acts.some((other) => other?.n === n)) return `act ${act.n} cannot wait for act ${n} — ${programme} has no desk act ${n}`;
    if (reaches(acts, n, act.n)) return `act ${act.n} cannot wait for itself through act ${n} — name an act that does not wait for it`;
  }
  return null;
}

/**
 * Why the last day of `act` is before its due day, or null. A day written in `after` and the day a done act was closed
 * are known; every other condition is met today at the earliest, so the due day is the soonest it can be.
 */
export function lastDayProblem(act, acts, today) {
  if (act.latest === undefined) return null;
  const days = act.days ?? 0;
  const relative = RELATIVE_RE.exec(act.latest);
  if (relative) {
    return Number(relative[1]) >= days ? null
      : `the last day (day ${relative[1]}) is before the due day (day ${days}) — give a later --latest`;
  }
  const after = act.after ?? [];
  const known = after.map((value) => {
    if (isDay(value)) return value;
    const found = acts.find((other) => other.n === actRef(value));
    return found?.state === 'done' ? found.closed.slice(0, 10) : null;
  });
  const moments = known.filter(Boolean);
  if (!after.length || moments.length < after.length) moments.push(today);
  const due = addDays(moments.sort().at(-1), days);
  return act.latest >= due ? null : `the last day ${act.latest} is before the due day ${due} — give a later --latest`;
}

/** The problems of the condition keys of one act of the record; `name` is where it stands. */
export function conditionProblems(name, act, acts) {
  const problems = [];
  const { after, days, latest } = act;
  if (after !== undefined) {
    if (!Array.isArray(after) || !after.length || !after.every(isAfter) || new Set(after).size !== after.length) {
      problems.push(`${name}.after: what it waits for, deploy, deploy:part-<n>, <YYYY-MM-DD> or act:<n>, none twice, at least one`);
    } else {
      const waits = waitProblem('the record', act, acts);
      if (waits) problems.push(`${name}.after: ${waits}`);
    }
  }
  if (days !== undefined && !isDays(days)) problems.push(`${name}.days: whole days after what it waits for, from 1`);
  if (latest !== undefined && !isLatest(latest)) problems.push(`${name}.latest: <n>d or <YYYY-MM-DD>`);
  else if (RELATIVE_RE.test(latest ?? '') && Number.parseInt(latest, 10) < (days ?? 0)) problems.push(`${name}.latest: not before the due day, day ${days}`);
  return problems;
}

const list = (words) => (words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`);

/** One condition as it follows `waits for`, or `<n> days after`. */
function conditionWords(value, counting) {
  if (value === 'deploy') return 'the deploy';
  if (value.startsWith('deploy:part-')) {
    const part = value.slice('deploy:part-'.length);
    return counting ? `the deploy of part ${part}` : `part ${part} to be deployed`;
  }
  return value.startsWith('act:') ? `act ${value.slice(4)}` : value;
}

/** When an act is due and until when, in words; null for an act that carries none of the condition keys. */
export function whenWords(act) {
  if (!CONDITION_KEYS.some((key) => act[key] !== undefined)) return null;
  const after = act.after ?? [];
  const counting = act.days !== undefined;
  const waits = after.length ? list(after.map((value) => conditionWords(value, counting))) : 'the build';
  const due = counting ? `due ${act.days} ${act.days === 1 ? 'day' : 'days'} after ${waits}` : `waits for ${waits}`;
  if (act.latest === undefined) return due;
  const relative = RELATIVE_RE.exec(act.latest);
  return `${due}, at the latest ${relative ? `day ${relative[1]}` : act.latest}`;
}
