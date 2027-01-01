/**
 * The desk's opening as data, and the pieces of it the page shares.
 *
 * Everything here reads: the item store, each waiting item's brief.md, the programmes' goals, the desk's runs.tsv
 * and ceiling, the horizons, the lessons and the jev ledger. Nothing here syncs the store, takes a lock or writes a
 * file, so `mc martin` (which syncs first and writes last-open.json after it launches) and the page (which does
 * neither) draw what waits, what was decided and what it costs from the same functions. `buildOpening` is the whole
 * opening; the page calls the parts it shows (texts, acts, stuck, decided, not ready, cost) and never the changes,
 * the horizons or the archive, which cost half a second (docs/technical/mc-martin.md, Opening).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { martinDir, mcHome, programsHome } from './paths.js';
import { PRODUCTION_REPAIRED_KIND, RELEASE_TAG_KIND, FOLLOW_UP_KIND, FULL_ROUND_KIND, itemDirectory, itemStore, listDeskItems, readGoalDeskItem, REPAIR_STOP_KIND, UNTESTED_MOVE_KIND } from './desk-items.js';
import { dueFollowUps, stoppedFollowUps } from './follow-ups.js';
import { costSum, deskCeiling, deskRunsPath, readDeskText, deskRun } from './desk-budget.js';
import { ledgerPath, rowAnswer } from './jev.js';
import { FINISHED, goalReferences, programmeOrder, programsGoals } from './goals.js';
import { readRunRows } from './landed.js';
import { horizonsOpening } from './desk-horizons.js';
import { currentQuestion, waitsForMartinHimself } from './martin-collect.js';
import { isTextSort } from './desk-texts.js';
import { buildChanges, listLessons } from './desk-lessons.js';
import { areaKeysOnDisk, areaKeysToName, areasHome, FALLBACK_AREAS } from './area-proposals.js';
import { programmeRoutes } from './helper-turn.js';
import { signalsSince } from './signals-state.js';
import { backupLate, readBackupStatus } from './backup-status.js';
import { readRules, ruleOpening } from './legal-rules.js';
import { memoroRepo } from './legal-session.js';
import { listCases, waitsForDesk } from './legal-case.js';
import { deskLines as radarLines } from './radar-state.js';

export const DAY_MS = 24 * 60 * 60 * 1000;
const PASSES = ['desk-prepare', 'decision', 'learning', 'ask-reader', 'signals', 'legal'];
const BEGINNING = '1970-01-01T00:00:00.000Z';
const LAST_OPEN = 'last-open.json';

export function lastOpenPath(env = process.env) { return join(martinDir(env), LAST_OPEN); }

/** The time of the last successful opening, or null before the first. An unreadable file is an error, never a reason to show the history again. */
export function readLastOpenRecord({ env = process.env, read = readDeskText } = {}) {
  const text = read(lastOpenPath(env));
  if (text == null) return null;
  let value = null;
  try { value = JSON.parse(text); } catch { /* refused below */ }
  if (typeof value?.at !== 'string' || !Number.isFinite(Date.parse(value.at))) throw new Error(`${lastOpenPath(env)} does not hold a valid "at" time`);
  return value;
}

export function readLastOpen(options = {}) { return readLastOpenRecord(options)?.at ?? null; }

export const timeOf = (text) => Date.parse(text) || 0;
export const oneLine = (text) => String(text ?? '').replace(/\s+/gu, ' ').trim();

function storeStart(env) {
  try { return JSON.parse(readDeskText(join(itemStore(env), '.store.json')))?.first_sync_at ?? null; } catch { return null; }
}

/** The start of what the opening calls decided without Martin: the last opening's time, else the store's first sync, else the beginning. */
export function openingSince({ env = process.env, last = null } = {}) { return last ?? storeStart(env) ?? BEGINNING; }

/**
 * Goals of the item's programme that are not finished and wait on this goal's
 * phase, as `{ count, stated }`. In a programme whose phases run in sequence
 * these are the goals in a later phase; in one whose record states its phases,
 * the goals in the phases that wait for this goal's phase, directly or through
 * other phases (`stated` is then true, and the words say so). An invalid record
 * counts none: no phase is open, so nothing is known to wait on this goal.
 */
function laterPhaseGoals(item, goals, { home, read }) {
  if (item.kind !== 'goal') return { count: 0, stated: false };
  const [programme, goal] = item.reference.split('/');
  const own = goals.find((g) => g.programme === programme && g.goal === goal && !g.problems.length);
  if (!own) return { count: 0, stated: false };
  const unfinished = goals.filter((g) => g.programme === programme && !g.problems.length && !FINISHED.includes(g.stage));
  const order = programmeOrder(programme, { home, read });
  if (order.kind === 'invalid') return { count: 0, stated: false };
  if (order.kind === 'sequential') return { count: unfinished.filter((g) => g.phase > own.phase).length, stated: false };
  const waiting = new Set();
  for (let grew = true; grew;) {
    grew = false;
    for (const [phase, list] of Object.entries(order.after)) {
      if (!waiting.has(Number(phase)) && list.some((named) => named === own.phase || waiting.has(named))) { waiting.add(Number(phase)); grew = true; }
    }
  }
  return { count: unfinished.filter((g) => waiting.has(g.phase)).length, stated: true };
}

function programmeOf(item) {
  if (item.kind === 'goal') return item.reference.split('/')[0];
  if (item.kind === 'main-red') return `main-red ${item.reference.slice('main-red:'.length).split('/')[0]}`;
  if (item.kind === 'lesson') return 'lessons';
  if (item.kind === 'programme') return item.reference.slice('programme:'.length);
  if (item.kind === 'archive') return item.reference.slice('archive:'.length);
  if (item.kind === 'manager') return `manager ${item.reference.slice('manager:'.length)}`;
  if (item.kind === FULL_ROUND_KIND) return item.reference.slice(`${FULL_ROUND_KIND}:`.length).split('/')[0];
  if (item.kind === UNTESTED_MOVE_KIND) return item.reference.slice(`${UNTESTED_MOVE_KIND}:`.length);
  if (item.kind === PRODUCTION_REPAIRED_KIND) return 'production';
  if (item.kind === 'text') return item.goal ? item.goal.split('/')[0] : 'texts';
  return 'jev ledger';
}

/** The desk's spending by pass, today (UTC) and over seven days, and its ceiling. A file that cannot be read is `error`, never a throw. */
export function costReading({ env, now, read = readDeskText }) {
  const day = now.toISOString().slice(0, 10), nowMs = now.getTime();
  const out = { day, today: null, last_seven_days: null, unknown_cost_runs: 0, ceiling: null, error: null };
  let runsError = null;
  try {
    // runs.tsv holds every session the runner ever ran (11 000 rows, 1.5 MB in November): a row is built only
    // for a line that names one of the desk's passes, which is what takes the reading from 100 ms to a few.
    // The header is the first non-blank line, as readRunRows takes it.
    const lines = String(read(deskRunsPath(env)) ?? '').split('\n').filter((line) => line.trim());
    const [header = '', ...body] = lines;
    const rows = readRunRows([header, ...body.filter((line) => PASSES.some((pass) => line.includes(pass)))].join('\n')).filter(deskRun);
    const today = rows.filter((row) => String(row.ts).slice(0, 10) === day);
    const week = rows.filter((row) => timeOf(row.ts) <= nowMs && nowMs - timeOf(row.ts) < 7 * DAY_MS);
    out.today = costSum(today); out.last_seven_days = costSum(week);
    out.unknown_cost_runs = week.filter((row) => !(Number.isFinite(Number(row.cost)) && Number(row.cost) >= 0)).length;
  } catch (error) { runsError = error; out.error = `runs.tsv unreadable: ${error.message}`; }
  // The ceiling is read as deskBudget reads it, which reads runs.tsv too: a runs.tsv that cannot be read leaves
  // the ceiling unread and is named twice, as the opening has always said it (V1). runs.tsv is read once.
  try { const ceiling = deskCeiling({ env, read }); if (runsError) throw runsError; out.ceiling = ceiling; } catch (error) { out.error = `${out.error ? `${out.error}; ` : ''}ceiling setting unreadable: ${error.message}`; }
  return out;
}

/** `blocks`, and for a programme that states its phases `blocks_stated` (the words of its line). `goals` is read here, when an item needs it. */
function blocksOf(item, goals, home) {
  const goalItem = item.kind === 'text' ? { kind: 'goal', reference: item.goal ?? '' } : item;
  const { count, stated } = laterPhaseGoals(goalItem, goals(), { home, read: (path) => { try { return readFileSync(path, 'utf8'); } catch { return null; } } });
  return { blocks: count, ...(stated ? { blocks_stated: true } : {}) };
}

/** What waits for Martin is a for-martin item of sort text (or its old names product and judgement) or reserved. */
const forMartinItems = (items) => items.filter((item) => item.state === 'for-martin');
const byWaiting = (a, b) => b.blocks - a.blocks || timeOf(a.source_at) - timeOf(b.source_at) || a.id.localeCompare(b.id);

/**
 * The proposed changes to Martin's texts, blocking work first, then the oldest, then by id. `goals` is a function
 * that gives every programme's goals: it is called only when a waiting item needs them, so a desk with nothing
 * waiting reads no goal.
 */
export function openingTexts({ items, env = process.env, home = programsHome(env), goals }) {
  const entry = (item) => ({
    id: item.id, kind: item.kind, reference: item.reference, source_at: item.source_at, sort: item.sort, reversible: item.reversible,
    ...blocksOf(item, goals, home), brief: readDeskText(join(itemDirectory(item, env), 'brief.md')),
  });
  return forMartinItems(items).filter((item) => isTextSort(item.sort)).map((item) => ({
    ...entry(item), text: item.text ?? item.reference, goal: item.goal ?? (item.kind === 'goal' ? item.reference : null),
  })).sort(byWaiting);
}

/** Martin's reserved acts, in the order of the texts. */
export function openingActs({ items, env = process.env, home = programsHome(env), goals }) {
  return forMartinItems(items).filter((item) => item.sort === 'reserved').map((item) => ({
    id: item.id, kind: item.kind, reference: item.reference, source_at: item.source_at, sort: item.sort, reversible: item.reversible,
    ...blocksOf(item, goals, home), ...(item.release_url ? { release_url: item.release_url } : {}), brief: [RELEASE_TAG_KIND, PRODUCTION_REPAIRED_KIND].includes(item.kind) ? item.title : readDeskText(join(itemDirectory(item, env), 'brief.md')),
  })).sort(byWaiting);
}

/** The moves that have left a repository without a version to deploy, oldest first. */
export function openingUntested(items) {
  return forMartinItems(items).filter((item) => item.kind === UNTESTED_MOVE_KIND)
    .sort((a, b) => timeOf(a.source_at) - timeOf(b.source_at) || a.id.localeCompare(b.id));
}

/** A for-martin item of any other sort is the runner's own stop, which is not Martin's: it is stuck. A follow-up is not one: it is due. */
export function openingStuck(items) {
  return forMartinItems(items).filter((item) => !isTextSort(item.sort) && item.sort !== 'reserved' && ![REPAIR_STOP_KIND, FOLLOW_UP_KIND, FULL_ROUND_KIND, UNTESTED_MOVE_KIND].includes(item.kind)).map((item) => ({
    id: item.id, reference: item.reference, sort: item.sort ?? null, prepare_failures: item.prepare_failures?.length ?? 0, decision_failures: item.decision_failures?.length ?? 0,
  })).sort((a, b) => a.reference.localeCompare(b.reference) || a.id.localeCompare(b.id));
}

/**
 * The items closed by the decision pass or by default in (since, now], by programme, and how many the source closed.
 * A decision item names who answered the ask it came from (`ledger`: the ledger's rows by their `decision:<at>`
 * reference), and an unread one or one that is not the asker's recommendation is listed first.
 */
export function openingDecided({ items, since, now, ledger = {} }) {
  const sinceMs = timeOf(since), nowMs = now.getTime();
  const closed = items.filter((item) => item.state === 'closed' && item.outcome && timeOf(item.outcome.at) > sinceMs && timeOf(item.outcome.at) <= nowMs);
  const decided = closed.filter((item) => ['decision', 'default'].includes(item.outcome.by)).map((item) => {
    const row = item.kind === 'decision' ? ledger[item.reference] : null;
    const answer = row ? rowAnswer(row) : null;
    const flagged = Boolean(answer && (answer.unread || (answer.chosen !== null && answer.chosen !== row.recommend)));
    return { id: item.id, reference: item.reference, programme: programmeOf(item), by: item.outcome.by, at: item.outcome.at, summary: oneLine(item.outcome.summary),
      ...(answer?.by ? { answered_by: answer.by } : {}), ...(answer?.unread ? { unread: true } : {}), ...(flagged ? { flagged: true } : {}) };
  }).sort((a, b) => Number(Boolean(b.flagged)) - Number(Boolean(a.flagged)) || timeOf(a.at) - timeOf(b.at) || a.id.localeCompare(b.id));
  const programmes = [...new Set(decided.map((item) => item.programme))].sort().map((programme) => ({ programme, items: decided.filter((item) => item.programme === programme) }));
  return { since, programmes, closed_by_source: closed.filter((item) => item.outcome.by === 'source').length };
}

/** Items still new or prepared, the oldest of them, those that failed, and the runner's stops that are not Martin's. */
export function openingNotReady({ items, stuck, now }) {
  const nowMs = now.getTime();
  const waiting = items.filter((item) => ['new', 'prepared'].includes(item.state));
  const oldest = waiting.reduce((a, b) => (a === null || timeOf(b.source_at) < timeOf(a.source_at) ? b : a), null);
  const failed = waiting.filter((item) => item.prepare_failures?.length || item.decision_failures?.length).map((item) => ({
    id: item.id, reference: item.reference, state: item.state, prepare_failures: item.prepare_failures?.length ?? 0, decision_failures: item.decision_failures?.length ?? 0,
  }));
  return {
    count: waiting.length,
    oldest: oldest ? { id: oldest.id, reference: oldest.reference, state: oldest.state, source_at: oldest.source_at, age_hours: Math.floor((nowMs - timeOf(oldest.source_at)) / 3600000) } : null,
    failed,
    stuck,
  };
}

/**
 * The jev ledger's asks in (since, now]: `asks` the rows a jev, a reader or the session answered, `against` the answered rows whose
 * choice differs from the recommendation (a decided row takes the recommendation, as `mc decisions` has it), and
 * the lines that did not parse. A missing ledger is no asks; any other read error throws.
 */
export function ledgerAsks({ env = process.env, since, now, read = readDeskText }) {
  const text = read(ledgerPath(mcHome(env))) ?? '';
  const sinceMs = timeOf(since), nowMs = now.getTime();
  const out = { asks: 0, against: 0, unreadable_lines: 0 };
  for (const line of text.split(/\n/u)) {
    if (!line.trim()) continue;
    let row;
    try { row = JSON.parse(line); } catch { out.unreadable_lines += 1; continue; }
    if (!['answered', 'read', 'text', 'defect', 'decided'].includes(row?.outcome)) continue;
    const at = Date.parse(row.at);
    if (!(at > sinceMs && at <= nowMs)) continue;
    out.asks += 1;
    const { chosen } = rowAnswer(row);
    if (row.outcome !== 'decided' && row.outcome !== 'defect' && chosen !== null && chosen !== row.recommend) out.against += 1;
  }
  return out;
}

/** The ledger's rows by their `decision:<at>` reference; an unreadable or missing ledger is no rows. */
function ledgerRows({ env, read }) {
  const out = {};
  let text = '';
  try { text = read(ledgerPath(mcHome(env))) ?? ''; } catch { return out; }
  for (const line of String(text).split(/\n/u)) { try { const row = JSON.parse(line); if (row?.at) out[`decision:${row.at}`] = row; } catch { /* a line that does not parse */ } }
  return out;
}

/**
 * What the desk needs to place a thing that answers no item: today's date (UTC, from `now`), the proposal file name's
 * shape, where proposals wait (`~/mc/areas/<repo>/<area>/proposals/`, absolute) with the area keys present on disk and
 * the two fallbacks, and the programmes with their one line each. Read from the same
 * `programmeRoutes` the intake turn routes by, so no second reader of the programmes' READMEs exists.
 */
export function buildPlacing({ env = process.env, home = programsHome(env), now = new Date() } = {}) {
  const date = now.toISOString().slice(0, 10);
  return {
    date, file_name: `${date}-<mc|memoro>-<slug>.md`, programs_path: home, areas_path: areasHome(env), areas: areaKeysToName(areaKeysOnDisk(env)), fallbacks: { ...FALLBACK_AREAS },
    programmes: programmeRoutes(env).map(({ name, line }) => ({ name, line })),
  };
}

/** The opening as data. Reads only; `last` is the previous opening's time, or null. */
export function buildOpening({ env = process.env, home = programsHome(env), now = new Date(), last = null, since = openingSince({ env, last }), read = readDeskText } = {}) {
  const items = listDeskItems({ env });
  const all = programsGoals({ home });
  const goals = () => all;
  const stuck = openingStuck(items);
  const horizonData = horizonsOpening({ env, since, now });
  const repairStops = items.filter(item => item.kind === REPAIR_STOP_KIND && item.state === 'for-martin');
  const reviewStops = all.flatMap(goal => {
    const question = currentQuestion(goal.log, goal.status);
    if (!waitsForMartinHimself(goal.stage, question)) return [];
    const item = readGoalDeskItem(goal, { env });
    return item?.state === 'for-martin' ? [{ id: item.id, reference: item.reference, reason: oneLine(question.reason) }] : [];
  });
  const backup = backupLate({ status: readBackupStatus({ env }), now });
  const followUps = dueFollowUps(items, now);
  const untested = openingUntested(items);
  const stopped = stoppedFollowUps(home, { env });
  // Only how many legal cases the desk has work on: mc legal list names them.
  const legalCases = listCases(env);
  const legal = legalCases.filter(waitsForDesk).length;
  const previous = readLastOpenRecord({ env, read })?.rule_reminders ?? {};
  let rules = ruleOpening(null, legalCases, now, previous);
  if (memoroRepo(env)) {
    try { rules = ruleOpening(readRules(env), legalCases, now, previous); }
    catch (error) { rules.lines.push(`Rules could not be read: ${error.message}`); }
  }
  const radar = radarLines({ env, now, read });
  return {
    generated_at: now.toISOString(), last_opened: last, since,
    ...(legal ? { legal_waiting: legal } : {}),
    ...(rules.lines.length ? { legal_rules: rules.lines } : {}),
    ...(Object.keys(rules.reminders).length ? { legal_rule_reminders: rules.reminders } : {}),
    ...(radar.length ? { radar } : {}),
    texts: openingTexts({ items, env, home, goals }), acts: openingActs({ items, env, home, goals }),
    ...(repairStops.length ? { repair_stops: repairStops } : {}),
    ...(reviewStops.length ? { review_stops: reviewStops } : {}),
    ...(untested.length ? { untested } : {}),
    ...(followUps.length ? { follow_ups: followUps } : {}),
    ...(stopped.length ? { stopped_follow_ups: stopped } : {}),
    ...(backup ? { backup } : {}),
    decided: openingDecided({ items, since, now, ledger: ledgerRows({ env, read }) }),
    not_ready: openingNotReady({ items, stuck, now }),
    cost: costReading({ env, now, read }),
    ...(horizonData ? { horizons: horizonData } : {}),
    // An untested move is the runner's finding and a follow-up is work that came due; neither is something that reached Martin from a session: the weekly counts leave it out.
    changes: buildChanges({ lessons: listLessons({ env }), items: items.filter((item) => ![FOLLOW_UP_KIND, FULL_ROUND_KIND, UNTESTED_MOVE_KIND, PRODUCTION_REPAIRED_KIND].includes(item.kind)), goals: goalReferences({ home }), since, now }),
    placing: buildPlacing({ env, home, now }),
    signals: signalsSince({ env, since, now, read }),
  };
}
