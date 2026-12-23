/**
 * What a desk act waits for, by when it is of use and what result counts as good: the optional keys `after`, `days`,
 * `latest` and `good` of an act in a programme's record (`mc programs act`). `after` lists conditions that must all be
 * met: `deploy` (every goal of the programme done or dropped and its merged memoro pull requests in the live build),
 * `deploy:part-<n>` (the same of that part alone), a day, or `act:<n>` (that act closed). Without it the act waits for
 * the build to finish. `days` are whole days after the last of them; `latest` is the last day the act is of use, a day
 * or `<n>d` counted from the same moment as `days`. Nothing here acts when a condition is met: this module reads the
 * forms, refuses what cannot hold and words them.
 *
 * A horizon's act (`mc martin horizon act`, horizon-acts.js) has no build of its own, so it always says what it waits
 * for, and its deploy condition names the programmes that must be out: `deploy:<programme>[,<programme>]`.
 *
 * An act is closed with what was found (`closeAct`): `outcome` `holds` or `fails`, with `to` naming where a failed
 * result went. `unclear` keeps it open and writes `unclear`: when, what was found and the day `again`, its new due day;
 * it is accepted once per act. An open act that waits for a failed one is stopped (`stoppedBy`): it does not become
 * due until what it waits for is changed, or it is dropped.
 */

export const CONDITION_KEYS = Object.freeze(['after', 'days', 'latest', 'good']);
/** The optional keys closing an act writes. */
export const OUTCOME_KEYS = Object.freeze(['outcome', 'to', 'unclear']);
/** What `done --outcome` takes; `unclear` is no closed state. */
export const OUTCOMES = Object.freeze(['holds', 'fails', 'unclear']);

const AFTER_RE = /^(?:deploy(?::part-[1-9]\d{0,5})?|act:[1-9]\d{0,5}|\d{4}-\d\d-\d\d)$/u;
const HORIZON_DEPLOY_RE = /^deploy:([a-z0-9][a-z0-9-]{0,63}(?:,[a-z0-9][a-z0-9-]{0,63})*)$/u;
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
/** The programmes `deploy:<programme>[,<programme>]` of a horizon's act names, none twice, or null for another value. */
export function deployedProgrammes(value) {
  const names = HORIZON_DEPLOY_RE.exec(value)?.[1].split(',');
  return names && new Set(names).size === names.length ? names : null;
}
/** A condition of a horizon's act: a day, `act:<n>` or `deploy:<programme>[,<programme>]`. */
export const isHorizonAfter = (value) => (typeof value === 'string' && value.startsWith('deploy') ? deployedProgrammes(value) !== null : isAfter(value));
export const isDays = (value) => Number.isSafeInteger(value) && value >= 1 && value <= 9999;
export const isLatest = (value) => typeof value === 'string' && (RELATIVE_RE.test(value) || isDay(value));

/** The act number of `act:<n>`, or null. */
const actRef = (value) => (value.startsWith('act:') ? Number(value.slice(4)) : null);
const actRefs = (act) => (Array.isArray(act?.after) ? act.after.filter(isAfter).map(actRef).filter((n) => n !== null) : []);
export const addDays = (day, days) => new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
const closedDay = (act) => String(act.closed).slice(0, 10);

/** The acts an open `act` waits for that were closed as failed. */
export function stoppedBy(act, acts) {
  if (act?.state !== 'open') return [];
  return actRefs(act).filter((n) => acts.some((other) => other?.n === n && other.outcome === 'fails'));
}

/** `act 2`, `act 2 and act 3`. */
export const actNames = (numbers) => list(numbers.map((n) => `act ${n}`));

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
  const again = act.unclear?.again;
  const last = again ? lastDayOf(act.latest, act, acts) : null;
  if (last) return last >= again ? null : `the last day ${last} is before the due day ${again} — give a later --latest`;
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

/**
 * The day the last day `latest` of `act` falls on, or null when nothing here knows it. `<n>d` counts from the moment
 * `days` does: `dueSince` is the due day the act has at the desk, `days` after that moment; without it the moment is
 * known only when every condition is a day or a closed act.
 */
export function lastDayOf(latest, act, acts, dueSince = null) {
  if (isDay(latest)) return latest;
  const relative = Number(RELATIVE_RE.exec(latest)[1]);
  if (dueSince) return addDays(dueSince, relative - (act.days ?? 0));
  const moments = (act.after ?? []).map((value) => {
    if (isDay(value)) return value;
    const found = acts.find((other) => other?.n === actRef(value));
    return found?.closed ? closedDay(found) : null;
  });
  if (!moments.length || !moments.every(Boolean)) return null;
  return addDays(moments.sort().at(-1), relative);
}

/**
 * The open `act` closed, or looked at again, at the instant `at`: `{ act }`, or `{ problem }` with `usage` when the
 * call itself lacks something. `command` is how its acts are changed, `dueSince` as in `lastDayOf`. Where a failed
 * result went (`to`) is checked by the caller.
 */
export function closeAct(act, { acts, at, evidence, outcome, to, again, latest, dueSince = null, command }) {
  const { n } = act;
  const failed = stoppedBy(act, acts);
  if (failed.length) return { problem: `act ${n} is stopped, it waits for ${actNames(failed)} — ${command} set ${n} or drop ${n}` };
  if (outcome === undefined && act.good !== undefined) return { problem: `say what was found — add --outcome ${OUTCOMES.join('|')}`, usage: true };
  if (outcome !== 'unclear') {
    return { act: { ...act, state: 'done', closed: at, evidence, ...(outcome === undefined ? {} : { outcome }), ...(outcome === 'fails' ? { to } : {}) } };
  }
  if (act.unclear) return { problem: `act ${n} was unclear once already — close it as holds or fails, or drop it with a reason` };
  if (again <= at.slice(0, 10)) return { problem: `${again} is not after today — give a later --again` };
  const wanted = latest ?? act.latest;
  if (wanted !== undefined) {
    const last = lastDayOf(wanted, act, acts, dueSince);
    if (!last) return { problem: `the last day of act ${n} (day ${RELATIVE_RE.exec(wanted)[1]}) is not known yet — give --latest <YYYY-MM-DD>` };
    if (again > last) return { problem: `${again} is after the last day ${last} — give an earlier day or a new --latest` };
  }
  return { act: { ...act, ...(latest === undefined ? {} : { latest }), unclear: { at, evidence, again } } };
}

/** The problems of the condition keys of one act of the record; `name` is where it stands, `takes` what `after` lists. */
export function conditionProblems(name, act, acts, { takes = isAfter, forms = 'deploy, deploy:part-<n>, <YYYY-MM-DD> or act:<n>' } = {}) {
  const problems = [];
  const { after, days, latest } = act;
  if (after !== undefined) {
    if (!Array.isArray(after) || !after.length || !after.every(takes) || new Set(after).size !== after.length) {
      problems.push(`${name}.after: what it waits for, ${forms}, none twice, at least one`);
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
function conditionWords(value, counting, horizon) {
  const names = horizon ? deployedProgrammes(value) : null;
  if (names) return counting ? `the deploy of ${list(names)}` : `${list(names)} to be deployed`;
  if (value === 'deploy') return 'the deploy';
  if (value.startsWith('deploy:part-')) {
    const part = value.slice('deploy:part-'.length);
    return counting ? `the deploy of part ${part}` : `part ${part} to be deployed`;
  }
  return value.startsWith('act:') ? `act ${value.slice(4)}` : value;
}

/** When an act is due and until when, in words; null for an act that carries none of the condition keys. */
export function whenWords(act, { horizon = false } = {}) {
  const again = act.state === 'open' ? act.unclear?.again : undefined;
  if (!again && !CONDITION_KEYS.some((key) => act[key] !== undefined)) return null;
  const after = act.after ?? [];
  const counting = act.days !== undefined;
  const waits = after.length ? list(after.map((value) => conditionWords(value, counting, horizon))) : 'the build';
  const due = again ? `again ${again}`
    : counting ? `due ${act.days} ${act.days === 1 ? 'day' : 'days'} after ${waits}` : `waits for ${waits}`;
  if (act.latest === undefined) return due;
  const relative = RELATIVE_RE.exec(act.latest);
  return `${due}, at the latest ${relative ? `day ${relative[1]}` : act.latest}`;
}
