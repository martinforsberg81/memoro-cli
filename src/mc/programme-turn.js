/**
 * The cut of a ready order into goals, model-free (mc-run.md, "The cut of a ready order").
 *
 * A ready programme whose README.md has a part no goal names is cut by the runner itself, with no session and no
 * model: one goal per part (`cutParts`), marked with the part's number and holding no text of its own, and one more,
 * last, that writes `docs/technical/` (`documentationBrief`). Where one of the order's repositories declares the i18n
 * step (i18n-step.js), a goal beside that last one translates what the order wrote. Every session
 * on a part's goal is given its part as README.md has it at that moment (`partOfOrder`, `partBrief`). A part waits for
 * the part before it unless it says it runs in parallel with it (`partsOrder`), which `mc programs state <programme>
 * ready` writes into the record. A released repair order is cut the same way from its released snapshot, and the
 * same cut records its release as reconciled and writes that order (`reconcileRepair`, repair-reconcile.js).
 * Everything here is what the runner decides without a model: whether a programme is due (`programmeDue`), the state
 * file that counts the cuts that failed, and the desk item the second failure opens. The runner (`run.js`) supplies
 * its own file reads and lock, so a fixture drives all of it in memory.
 */
import { join, resolve } from 'node:path';
import { deskItemId } from './desk-items.js';
import { cutFromOrder, lastGoal } from './goal-parts.js';
import { appendLog, ARCHIVE_DIR, FINISHED, GOAL_FILE, GOALS_DIR, LOG_FILE, logStamp, parseGoal, parseLog, renderGoal, usedGoalNames } from './goals.js';
import { I18N_TITLE, i18nBrief } from './i18n-step.js';
import { NAME_RE } from './plan-schema.js';
import { currentHome, livePath, originHomes } from './origin-home.js';
import { readRecord } from './programme-record.js';
import { repairReleaseState } from './repair-release.js';

export const TURN_SCHEMA = 'mc-programme-turn';
export const TURN_VERSION = 1;
export const TURN_ITEM_KIND = 'programme';
/** The failures that open a desk item: the first lets the next pass cut again, the second is the item. */
export const FAILURES_TO_ITEM = 2;

/** `programme:<programme>`: what the cut is called in the runner's lines, and an item's reference. */
export const turnName = (programme) => `programme:${programme}`;
export const turnReference = turnName;

/** `runner/programme-turn/<programme>.json` under the work root. */
export const turnStatePath = (root, programme) => join(root, 'runner', 'programme-turn', `${programme}.json`);

/**
 * The state file: `{ status: 'none' }` when it is not there (no failures),
 * `{ status: 'valid', state }`, or `{ status: 'unreadable', problem }`. A file
 * that is there and is not the schema is unreadable, never "no failures".
 */
export function readTurnState({ root, programme, read }) {
  let text;
  try { text = read(turnStatePath(root, programme)); } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return { status: 'none' };
    return { status: 'unreadable', problem: `cannot be read: ${error.message}` };
  }
  if (text === null || text === undefined) return { status: 'none' };
  let state;
  try { state = JSON.parse(text); } catch (error) { return { status: 'unreadable', problem: `not JSON: ${error.message}` }; }
  const problems = [];
  if (!state || typeof state !== 'object' || Array.isArray(state)) problems.push('not an object');
  else {
    if (state.schema !== TURN_SCHEMA) problems.push(`schema is not ${TURN_SCHEMA}`);
    if (state.version !== TURN_VERSION) problems.push(`version is not ${TURN_VERSION}`);
    if (state.programme !== programme) problems.push(`programme is not ${programme}`);
    if (!Array.isArray(state.failures) || !state.failures.every((f) => f && typeof f.at === 'string' && typeof f.reason === 'string')) problems.push('failures is not a list of { at, reason, log }');
    if (!Array.isArray(state.items) || !state.items.every((item) => item && typeof item.id === 'string' && typeof item.opened_at === 'string')) problems.push('items is not a list of { id, opened_at }');
  }
  return problems.length ? { status: 'unreadable', problem: problems.join('; ') } : { status: 'valid', state };
}

/** The failures since the last item opened: the count the second-failure rule reads. */
export function failuresSinceItem(state) {
  const since = state.items.map((item) => item.opened_at).sort().at(-1) ?? null;
  return state.failures.filter((failure) => since === null || failure.at > since);
}

/** The names of the programme directories under `home`. */
export const programmeDirs = ({ home, list }) => list(home).filter((name) => NAME_RE.test(name)).sort();

/** The `### Part n —` headings of the programme document's `## Parts` entry (fenced examples do not count), as numbers. */
export function documentParts(text) {
  return partSections(text).map(([number]) => number);
}

export function partSections(text) {
  return splitProgrammeParts(text).parts;
}

export function splitProgrammeParts(text) {
  const lines = String(text ?? '').split(/\r?\n/u);
  const headings = String(text ?? '').replace(/^(`{3,}|~{3,})[^\n]*\n[\s\S]*?^\1[^\n]*(?:\n|$)/gmu, fence => fence.replace(/[^\n]/gu, ' ')).split(/\r?\n/u);
  const start = headings.indexOf('## Parts');
  if (start < 0) return { parts: [], shared: lines.join('\n'), sharedContract: '' };
  let end = headings.findIndex((line, at) => at > start && /^## /u.test(line));
  if (end < 0) end = lines.length;
  const parts = headings.slice(start + 1, end).flatMap((line, i) => {
    const found = /^### Part ([1-9]\d*)\s+—\s+\S/u.exec(line);
    return found ? [{ number: Number(found[1]), start: start + 1 + i }] : [];
  });
  const cutoff = parts[0]?.start ?? end;
  const shared = [...lines.slice(0, cutoff), '', ...lines.slice(end)].join('\n');
  // Read and Where things are can accumulate review reasoning and provenance
  // without changing a goal contract. Named binding inputs still count.
  let audit = false;
  const sharedContract = lines.filter((_, i) => {
    if (i >= cutoff && i < end) return false;
    if (/^## /u.test(headings[i])) audit = /^## (?:Read|Where things are)\s*$/u.test(headings[i]);
    return !audit;
  }).join('\n').trimEnd();
  return {
    parts: parts.map((part, i) => [part.number, lines.slice(part.start, parts[i + 1]?.start ?? end).join('\n').trimEnd()]),
    shared,
    sharedContract,
  };
}

const FENCES = /^(`{3,}|~{3,})[^\n]*\n[\s\S]*?^\1[^\n]*(?:\n|$)/gmu;

/**
 * The `### ` headings under `## Parts` (outside fences) that are not `### Part n — name`. The cut reads only that
 * form, so such a heading is a part no goal is ever cut for (2026-12-15: `notices-redesigned` was ready a day with
 * `### 1. The new notice` … and no goal).
 */
export function unreadablePartHeadings(text) {
  const headings = String(text ?? '').replace(FENCES, (fence) => fence.replace(/[^\n]/gu, ' ')).split(/\r?\n/u);
  const start = headings.indexOf('## Parts');
  if (start < 0) return [];
  let end = headings.findIndex((line, at) => at > start && /^## /u.test(line));
  if (end < 0) end = headings.length;
  return headings.slice(start + 1, end).filter((line) => /^### /u.test(line) && !/^### Part [1-9]\d*\s+—\s+\S/u.test(line));
}

/**
 * What stands under an order's `### Added by the desk` (`## Decided`; fenced examples do not count), each list line or
 * paragraph as `{ text, answered }`: with its continuation lines, and whether it ends in Martin's dated answer. `None.`
 * is no line. Null when the order has no such list.
 */
export function deskAdditions(text) {
  const lines = String(text ?? '').replace(FENCES, (fence) => fence.replace(/[^\n]/gu, ' ')).split(/\r?\n/u);
  const decided = lines.findIndex((line) => /^## Decided\s*$/u.test(line));
  if (decided < 0) return null;
  const after = lines.findIndex((line, at) => at > decided && /^#{1,2} /u.test(line));
  const start = lines.findIndex((line, at) => at > decided && (after < 0 || at < after) && /^### Added by the desk\s*$/u.test(line));
  if (start < 0) return null;
  let end = lines.findIndex((line, at) => at > start && /^#{1,3} /u.test(line));
  if (end < 0) end = lines.length;
  const items = [];
  // A list line indented under an open one belongs to it; any other begins a line of its own.
  let open = null;
  for (const line of lines.slice(start + 1, end)) {
    const item = /^(\s*)(?:[-*+]|\d+[.)])\s+(.*)$/u.exec(line);
    if (item && (open === null || item[1].length <= open)) { items.push(item[2].trim()); open = item[1].length; }
    else if (line.trim() && open !== null) items[items.length - 1] += ` ${line.trim()}`;
    else if (line.trim()) { items.push(line.trim()); open = 0; }
    else open = null;
  }
  return items.filter((item) => !/^None\.?$/iu.test(item))
    .map((item) => ({ text: item, answered: /\bMartin,? \d{4}-\d{2}-\d{2}: (?:agreed|struck|left to the desk)\.?$/u.test(item) }));
}

/** The name of a part: the text after `### Part n — ` in the heading its section begins with. */
export function partName(section) {
  return /^### Part [1-9]\d*\s+—\s+(\S.*)$/u.exec(String(section ?? '').split(/\r?\n/u)[0])?.[1].trim() ?? '';
}

/**
 * Whether a part's name makes it the order's documentation: `Documentation` alone, or followed by a colon or a dash
 * (` — `, ` – `, ` - `) and more words. `Documentation` followed by a plain word (`Documentation search`) names a
 * product feature and is not such a part. Letter case and a final full stop are read leniently.
 */
export function isDocumentationPart(name) {
  return /^documentation\s*(?:\.|:.*|\s[—–-](?:\s.*)?)?$/iu.test(String(name ?? '').trim());
}

/** The one line that lets a part start beside the part before it; whitespace around it, letter case and the final full stop are read leniently. */
const PARALLEL_LINE = /^\s*in parallel with the previous part\.?\s*$/iu;

/**
 * The order the parts of a document give: `{ after }`, the record's `phases.after` (`{ <part>: [parts it waits for] }`,
 * a part that waits for nothing left out), or null for a document with no part. A part waits for the part before it,
 * unless its section holds the line `In parallel with the previous part.` (a fenced example is no line): such a part
 * joins the group of the part before it and waits for what that group waits for, and any other part waits for every
 * part of the group before it. The first part waits for nothing. The programme's last goal, Documentation, and the
 * i18n goal beside it are in the phase after the highest part and wait for the last group.
 */
export function partsOrder(text) {
  const parts = [...partSections(text)].sort(([a], [b]) => a - b);
  if (!parts.length) return null;
  const after = {};
  const outside = {};
  let group = [];
  let waits = [];
  for (const [number, section] of parts) {
    if (group.includes(number)) continue;
    const lines = String(section).replace(FENCES, '').split(/\r?\n/u);
    const parallel = group.length > 0 && lines.some((line) => PARALLEL_LINE.test(line));
    if (!parallel) { waits = group; group = []; }
    group.push(number);
    if (waits.length) after[number] = [...waits];
    const named = outsideWaits(lines);
    if (named.length) outside[number] = named;
  }
  after[parts.at(-1)[0] + 1] = group;
  return { after, ...(Object.keys(outside).length ? { outside } : {}) };
}

/**
 * The line that makes a part wait for another programme: `Waits for \`<programme>\`.` (every goal of that
 * programme), or `Waits for \`<programme>\` part <n>.` / `parts <n>, <m> and <k>.` (the goals cut from those parts
 * of its order). Read leniently on surrounding whitespace, letter case of the words and the final full stop.
 */
const WAITS_LINE = /^\s*waits for `([a-z0-9][a-z0-9-]{0,63})`(?:\s+parts?\s+(\d+(?:\s*(?:,|and)\s*\d+)*))?\s*\.?\s*$/iu;

/**
 * What a part's lines say it waits for outside its programme, as the record's `phases.outside` lists it: `<programme>`
 * for a whole programme and `<programme>#<part>` for one part of its order, sorted, none twice.
 */
export function outsideWaits(lines) {
  const named = new Set();
  for (const line of lines) {
    const found = WAITS_LINE.exec(line);
    if (!found) continue;
    const programme = found[1];
    if (!found[2]) { named.add(programme); continue; }
    for (const part of found[2].split(/\s*(?:,|and)\s*/iu)) named.add(`${programme}#${Number(part)}`);
  }
  return [...named].sort();
}

/**
 * Part `number` of an order as its document `text` has it: `{ number, name, heading, section, shared }`, where
 * `section` is the part verbatim, heading to the next heading, `shared` the order's sections outside its parts, and
 * `heading` the line `mc goal show` and a session's prompt put above them. Null when the document has no such part.
 */
export function partOfOrder(text, number) {
  if (text === null || text === undefined) return null;
  const { parts, shared } = splitProgrammeParts(text);
  const section = parts.find(([one]) => one === number)?.[1];
  if (section === undefined) return null;
  const name = partName(section);
  return { number, name, heading: `PART ${number} — ${name}, as README.md has it now`, section, shared: shared.trim() };
}

/** What a session on a goal that is a part is given, and what `mc goal show` prints: the heading line, the part, the shared sections. */
export function partBrief(part) {
  return `${part.heading}\n\n${part.section}\n\n${part.shared}\n`;
}

/** The title of the programme's last goal, the one that writes `docs/technical/`. */
export const DOCUMENTATION_TITLE = 'Documentation';

/**
 * What a session on the programme's last goal is given, and what `mc goal show` prints: a fixed text, then the order
 * (`text`, its README.md) whole. `dir` is the programme's directory.
 */
export function documentationBrief({ programme, dir, text }) {
  return `DOCUMENTATION — the last goal of programme ${programme}\n\n`
    + `Every part of the order has landed. Read the order below, the LOG.md of every goal of the programme (in ${dir}/goals/.archive/ and goals/), with its "Read as:" lines, and what landed: the pull requests named in ${dir}/goals/goal_log.md and their commits on origin/main.\n\n`
    + 'Write docs/technical/ in each repository of the programme so that it describes what now runs: correct each page the programme made untrue and add what it made true where a reader would look for it. Write what runs, not how it was built, and change no page the programme did not touch. Then publish and hand over to review as for any goal. If no page needs a change, say why in the log and end.\n\n'
    + `${String(text).trimEnd()}\n`;
}

/**
 * What a session on a goal cut from an order is given in place of a goal's text: its part (`partBrief`), or for the
 * last goal the documentation text (`documentationBrief`), for the one beside it the translation text (`i18nBrief`),
 * from the order's document `text`. Null when the document is missing or no longer has the part. `env` says where the
 * register of languages is, which the translation text names them from.
 */
export function orderBrief({ goal, programme, home, text, env, targets }) {
  if (text === null || text === undefined) return null;
  if (goal.documentation === true) return documentationBrief({ programme, dir: join(home, programme), text });
  if (goal.i18n === true) return i18nBrief({ programme, dir: join(home, programme), text, env, targets });
  const part = partOfOrder(text, goal.part);
  return part ? partBrief(part) : null;
}

/**
 * The document a programme's parts are read from now: the released snapshot of a repair programme with a current
 * release, else README.md as it stands. Null when there is none.
 */
export function orderText({ home, programme, read }) {
  const dir = join(home, programme);
  const record = readRecord(dir, { read });
  const release = record.status === 'valid' ? repairReleaseState(dir, record.record) : null;
  if (release?.snapshot) return release.snapshot.text;
  try { return read(join(dir, 'README.md')) ?? null; } catch { return null; }
}

/** The line `mc goal list` and the runner say for a goal whose part is no longer a heading of its order. */
export const partLeftWords = (number) => `its part has left the order — restore Part ${number} in README.md or drop the goal`;

/** The part numbers one document label names: `Part 1; Part 2`, `Parts 1, 2 and 4`. No range is read. */
export function partsNamed(label) {
  const named = new Set();
  for (const found of String(label ?? '').matchAll(/\bParts?\s+(\d+(?:\s*(?:,|;|&|and)\s*\d+)*)/giu)) {
    for (const number of found[1].match(/\d+/gu)) named.add(Number(number));
  }
  return named;
}

/**
 * Each goal of the programme, live and archived, that reads as a goal: its name and the parts of the programme's
 * `README.md` it names (mc-goals.md, "Part association"): a document whose path is that README.md, labelled with
 * explicit `Part n` references. A goal file that is missing, does not parse or does not validate is left out.
 */
export function goalParts({ home, programme, list, read }) {
  const readme = resolve(join(home, programme, 'README.md'));
  // A README.md recorded under the home a restored backup came from is this one (origin-home.js).
  const origins = originHomes(process.env, read);
  const here = currentHome(process.env);
  const goals = join(home, programme, GOALS_DIR);
  const dirs = [...list(goals).filter((name) => !name.startsWith('.')).map((name) => [name, join(goals, name), false]),
    ...list(join(goals, ARCHIVE_DIR)).map((name) => [name, join(goals, ARCHIVE_DIR, name), true])];
  const found = [];
  for (const [name, dir, archived] of dirs) {
    let text;
    try { text = read(join(dir, GOAL_FILE)); } catch { continue; }
    if (text == null) continue;
    const parsed = parseGoal(text);
    if (parsed.problems) continue;
    const named = new Set();
    for (const document of parsed.documents ?? []) {
      const docPath = typeof document?.path === 'string' ? resolve(join(home, programme), livePath(document.path, { home: here, origins })) : null;
      if (docPath !== readme) continue;
      for (const part of partsNamed(document.label)) named.add(part);
    }
    found.push({ name, named, dir, archived, goal: parsed });
  }
  return found;
}

/**
 * When a goal's LOG.md says it was dropped: the `at` of the entry that moved it into `dropped` (the first of the
 * entries at the end of the log whose stage is `dropped`), to the minute, or null when there is none.
 */
export function droppedAt({ dir, read }) {
  let text;
  try { text = read(join(dir, LOG_FILE)); } catch { return null; }
  let at = null;
  for (const entry of parseLog(text ?? '')) at = entry.stage === 'dropped' ? at ?? entry.at : null;
  return at;
}

const MINUTE = 60_000;

/**
 * Whether a goal no longer counts toward the cut: its stage is `dropped`, and its drop (`droppedAt`) falls in or
 * before the minute of `readyAt`, the instant the order was last set ready. A goal dropped after that minute, one whose
 * drop its log does not say, any other stage, and every goal of a record without `ready_at` still count.
 */
export function superseded({ goal, dir }, readyAt, read) {
  if (goal.stage !== 'dropped' || !readyAt) return false;
  const at = droppedAt({ dir, read });
  const dropped = at === null ? NaN : Date.parse(at);
  const ready = Date.parse(readyAt);
  if (!Number.isFinite(dropped) || !Number.isFinite(ready)) return false;
  return Math.floor(dropped / MINUTE) <= Math.floor(ready / MINUTE);
}

/** The instant the programme's record says its order was last set ready, or null. */
export function readyAtOf({ home, programme, read }) {
  const found = readRecord(join(home, programme), { read });
  return found.status === 'valid' ? found.record.ready_at ?? null : null;
}

/**
 * The goals that count toward the cut (mc-run.md, "The cut of a ready order"): every goal of `goalParts` but a dropped
 * one the order was set ready after (`superseded`). `readyAt` is the record's `ready_at` unless given. The one filter
 * `partsCut`, `programmeDue` and `cutParts` read, the documentation goal included.
 */
export function countedGoals({ home, programme, list, read, readyAt = readyAtOf({ home, programme, read }) }) {
  return goalParts({ home, programme, list, read }).filter((one) => !superseded(one, readyAt, read));
}

/** The parts of the programme's `README.md` its goals name, live and archived, that count (`countedGoals`). */
export function partsCut({ home, programme, list, read }) {
  return new Set(countedGoals({ home, programme, list, read }).flatMap(({ named }) => [...named]));
}

/**
 * The parts of the programme's order that have no goal, live or archived, and so are still to be cut (`cutParts`), in
 * order: `[{ number, name }]`. A part has a goal when one that counts (`countedGoals`) names it, or, for a goal written
 * by hand that names no part, stands in its phase. The last goal, Documentation, is one of them (`documentation: true`,
 * the number after the highest part) where the cut would make it: never beside a goal written by hand, nor in a
 * programme of the old form. A live, unfinished goal after the last part (`lastGoal`) that stands in a part added since
 * is given with the number the cut moves it to, and its name as `goal`. An i18n goal still to be cut is not among them:
 * whether there is one is the repository's to say, and the cut reads it.
 */
export function partsUncut({ home, programme, list, read, text = orderText({ home, programme, read }) }) {
  const parts = partSections(text);
  if (!parts.length) return [];
  const goals = countedGoals({ home, programme, list, read });
  const byHand = goals.filter((one) => !one.named.size && !lastGoal(one.goal));
  const has = new Set([...goals.flatMap(({ named }) => [...named]), ...byHand.map(({ goal }) => goal.phase ?? 1)]);
  const uncut = parts.filter(([number]) => !has.has(number)).map(([number, section]) => ({ number, name: partName(section) }));
  const numbers = parts.map(([number]) => number);
  const number = Math.max(...numbers) + 1;
  const last = { number, name: DOCUMENTATION_TITLE, documentation: true };
  const documentation = goals.filter(({ goal }) => goal.documentation === true);
  if (!documentation.length && !byHand.length && (uncut.length || goals.some(({ goal }) => cutFromOrder(goal)))) uncut.push(last);
  for (const { name, archived, goal } of goals) {
    if (!lastGoal(goal) || archived || FINISHED.includes(goal.stage) || !numbers.includes(goal.phase)) continue;
    uncut.push({ ...(goal.i18n ? { number, name: I18N_TITLE, i18n: true } : last), goal: name });
  }
  return uncut.sort((a, b) => a.number - b.number);
}

/**
 * The goals, live and archived, that count (`countedGoals`) and name no part of the programme's `README.md`: goals written by hand or cut
 * from another document. A programme holding one is written by hand and is not cut. The goals the cut adds after the
 * last part (`lastGoal`) are not among them.
 */
export function goalsNamingNoPart({ home, programme, list, read }) {
  return countedGoals({ home, programme, list, read }).filter(({ named, goal }) => !named.size && !lastGoal(goal)).map(({ name }) => name).sort();
}

/**
 * The repositories whose texts the order's i18n goal is still to translate, none when the cut adds no such goal.
 * `translated(text)` names the order's repositories that declare the step (i18n-step.js). The goal is added beside the
 * order's part goals, never where the goals were written by hand; an order already cut gets it while a part of it is
 * unfinished, so one that has only its documentation left, or nothing, ends as it is.
 * One dropped before the order was last set ready is cut again.
 */
export function i18nUncut({ home, programme, list, read, text, translated }) {
  const every = goalParts({ home, programme, list, read });
  const readyAt = readyAtOf({ home, programme, read });
  const goals = every.filter((one) => !superseded(one, readyAt, read));
  if (goals.some(({ goal }) => goal.i18n === true)) return [];
  const named = new Set(goals.flatMap((one) => [...one.named]));
  const uncut = documentParts(text).some((number) => !named.has(number));
  const building = goals.some(({ goal }) => goal.part !== undefined && !FINISHED.includes(goal.stage));
  return uncut || building || every.some(({ goal }) => goal.i18n === true) ? translated(text) : [];
}

/**
 * The problems that keep a programme document uncut: none when every one of its parts is named by a goal.
 */
export function cutProblems({ home, programme, list, read }) {
  let text;
  try { text = read(join(home, programme, 'README.md')); } catch { text = null; }
  if (text == null) return ['README.md is missing'];
  const parts = documentParts(text);
  if (!parts.length) return ['README.md names no part'];
  const named = partsCut({ home, programme, list, read });
  const missing = parts.filter((part) => !named.has(part));
  return missing.length ? [`no goal names part${missing.length === 1 ? '' : 's'} ${missing.join(', ')}`] : [];
}

/** A record the cut reads: valid and ready. */
export const cuttable = (record, dir) => record?.state === 'ready' && (!record.repair || Boolean(dir && repairReleaseState(dir, record)?.release));

/**
 * Whether `programme` is due the cut now: `{ due: true, record }`, or `{ due: false, reason, notice }`. It is due
 * while its record reads ready, a part of README.md is named by no goal, the programme has no documentation goal or it
 * is to have an i18n goal (`i18nUncut`),
 * and the record states the order the parts give (`partsOrder`). A programme whose every part is named and none of
 * whose goals was cut from the order is of the old form: its goals write `docs/technical/` themselves, and it gets no
 * documentation goal. A `notice` is what the runner says once while it lasts. A programme
 * holding a goal that names no part is written by hand and is not cut. A released repair order is due while its
 * release is not reconciled, whatever goals it holds and whatever order its record states: the answer then carries
 * `release`, the release and the snapshot it was read with (`repairReleaseState`), which the cut is made from.
 */
export function programmeDue({ programme, home, list, read, items = [], horizon = () => null, translated = () => [], state }) {
  const dir = join(home, programme);
  const record = readRecord(dir, { read });
  if (record.status === 'none') return { due: false, reason: 'no record', notice: null };
  if (record.status === 'invalid') return { due: false, reason: 'its record is invalid', notice: null };
  const repair = repairReleaseState(dir, record.record);
  const refusal = repair?.problems?.[0];
  if (refusal) return { due: false, reason: refusal, notice: null };
  if (record.record.state !== 'ready') return { due: false, reason: `its record reads ${record.record.state}`, notice: null };
  let readme;
  try { readme = repair ? repair.snapshot.text : read(join(dir, 'README.md')); } catch { readme = null; }
  if (readme == null) return { due: false, reason: 'it has no README.md', notice: null };
  const parts = documentParts(readme);
  if (!parts.length) return { due: false, reason: 'README.md names no part', notice: null };
  if (repair) {
    if (record.record.repair.reconciled?.revision === repair.release.revision) return { due: false, reason: 'its release is reconciled', notice: null };
  } else {
    const goals = countedGoals({ home, programme, list, read }).map(({ goal }) => goal);
    const lastCut = goals.some((goal) => goal.documentation === true) || !goals.some(cutFromOrder);
    if (lastCut && cutProblems({ home, programme, list, read }).length === 0
      && !i18nUncut({ home, programme, list, read, text: readme, translated }).length) return { due: false, reason: 'its goals are already cut', notice: null };
    const unnamed = goalsNamingNoPart({ home, programme, list, read });
    if (unnamed.length) {
      const named = unnamed.length > 3 ? `${unnamed.slice(0, 3).join(', ')} and ${unnamed.length - 3} more` : unnamed.join(', ');
      return { due: false, reason: `its goal${unnamed.length === 1 ? '' : 's'} ${named} name${unnamed.length === 1 ? 's' : ''} no part of README.md`, notice: null };
    }
    const recorded = record.record.phases?.order === 'stated' ? record.record.phases.after ?? {} : null;
    const given = partsOrder(readme);
    if (recorded === null || !sameAfter(given.after, recorded)
      || JSON.stringify(given.outside ?? {}) !== JSON.stringify(sortedOutside(record.record.phases.outside ?? {}))) {
      return { due: false, reason: 'its record does not state the order its parts give', notice: `${programme}: its record does not state the order its parts give — the desk sets it ready again` };
    }
  }
  if (items.some((item) => item.kind === TURN_ITEM_KIND && item.reference === turnReference(programme) && item.state !== 'closed')) {
    return { due: false, reason: 'a programme desk item is open', notice: null };
  }
  if (state.status === 'unreadable') {
    return { due: false, reason: 'its turn state is unreadable', notice: `${programme}: ${turnStatePath('<work root>', programme).replace('<work root>/', '')} is unreadable (${state.problem}) — the programme is not cut until it is repaired or removed` };
  }
  const slug = record.record.horizon;
  if (slug) {
    const found = horizon(slug);
    if (!found || found.state !== 'open') {
      return { due: false, reason: 'its horizon is not open', notice: `${programme}: its horizon ${slug} ${found ? `reads ${found.state}` : 'is missing or unreadable'} — the programme is not cut while that lasts` };
    }
  }
  return { due: true, record: record.record, ...(repair ? { release: repair } : {}) };
}

/** An `outside` map with its keys in ascending phase order and each list sorted, as `partsOrder` gives it. */
function sortedOutside(outside) {
  return Object.fromEntries(Object.keys(outside).map(Number).sort((x, y) => x - y).map((key) => [key, [...outside[key]].sort()]));
}

/** Whether two `after` maps state the same dependencies, whatever the order of their keys. */
function sameAfter(a, b) {
  const canon = (after) => JSON.stringify(Object.keys(after).map(Number).sort((x, y) => x - y).map((key) => [key, [...after[key]].sort((x, y) => x - y)]));
  return canon(a) === canon(b);
}

/**
 * A goal's directory name from its part's heading name: lower-case letters, digits and hyphens (`NAME_RE`), `part-<n>`
 * when the name leaves nothing, and a number added while the name is in `taken`.
 */
export function goalSlug(title, number, taken = new Set()) {
  const base = String(title).normalize('NFKD').replace(/[̀-ͯ]/gu, '').toLowerCase().replace(/[^a-z0-9]+/gu, '-').replace(/^-+|-+$/gu, '').slice(0, 56).replace(/-+$/u, '') || `part-${number}`;
  let name = base;
  for (let n = 2; taken.has(name); n += 1) name = `${base}-${n}`;
  return name;
}

/**
 * The cut: for each part of `programme`'s README.md that no goal that counts names (`countedGoals`: a goal dropped
 * before the order was last set ready does not), live or archived, one goal — its directory
 * named from the part's heading, GOAL.json (version 2) in `build · ready` with `part` and `phase` the part's number,
 * the title the heading's name, the repositories of the README's `Repositories:` line (`repositories(text)` is the
 * caller's reading of it: `{ repos: [{ repo }] }` or `{ error }`), a document that points at README.md labelled
 * `Part <n>`, no criterion and no other text — and LOG.md with the runner's first entry. Then, where the programme has
 * none that counts, live or archived, one more goal, last: `<programme>-documentation`, titled Documentation, marked
 * `documentation` in place of `part`, in the phase after the highest part; one that is live is moved to that phase
 * when a part has been added since. Beside it, in the same phase and moved the same way, `<programme>-i18n`, titled
 * i18n and marked `i18n`, in the repositories that declare the step alone (`translated`, `i18nUncut`). A name is one no goal has used (`usedGoalNames`: the live and archived goals of
 * every programme and the goals of every archived programme), since a goal's branch `goal/<goal>` is one per
 * repository; a used name gets a number (`goalSlug`). Returns the goals made as `[{ name, part }]`, the last ones as
 * `{ name, documentation: true }` and `{ name, i18n: true }`; throws when the cut cannot be made. `text` is the document the parts are read
 * from when it is not README.md as it stands: the released snapshot of a repair order, whose goals still point at
 * README.md. A programme whose every part is named and none of whose goals was cut from the order is of the old form
 * and gets nothing (`programmeDue`).
 */
export function cutParts({ programme, home, list, read, write, repositories, translated = () => [], now, text = read(join(home, programme, 'README.md')) }) {
  const dir = join(home, programme);
  const readme = join(dir, 'README.md');
  if (text === null || text === undefined) throw new Error('README.md is missing');
  const found = repositories(text);
  if (found.error) throw new Error(found.error);
  const goals = countedGoals({ home, programme, list, read });
  const toTranslate = i18nUncut({ home, programme, list, read, text, translated });
  const named = new Set(goals.flatMap((one) => [...one.named]));
  const taken = new Set(usedGoalNames({ home, list }).keys());
  const made = [];
  const make = (name, fields, done) => {
    taken.add(name);
    const goalDir = join(dir, GOALS_DIR, name);
    const goal = { version: 2, stage: 'build', status: 'ready', repos: found.repos.map((one) => one.repo),
      created: now.toISOString().replace(/\.\d{3}Z$/u, 'Z'), prs: [], success_criteria: [], ...fields };
    write(join(goalDir, GOAL_FILE), renderGoal(goal));
    write(join(goalDir, LOG_FILE), appendLog('', { at: logStamp(now), tool: 'runner', model: null, stage: 'build', status: 'ready', done, comment: null, next: null }));
  };
  const parts = partSections(text);
  if (parts.every(([number]) => named.has(number)) && !goals.some(({ goal }) => cutFromOrder(goal))) return made;
  for (const [number, section] of parts) {
    if (named.has(number)) continue;
    named.add(number);
    const title = partName(section);
    const name = goalSlug(title, number, taken);
    make(name, { phase: number, part: number, title, documents: [{ label: `Part ${number}`, path: readme }] }, `cut from Part ${number} of README.md`);
    made.push({ name, part: number });
  }
  if (!parts.length) return made;
  const phase = Math.max(...parts.map(([number]) => number)) + 1;
  if (!goals.some(({ goal }) => goal.documentation === true)) {
    const name = goalSlug(`${programme}-documentation`, phase, taken);
    make(name, { phase, documentation: true, title: DOCUMENTATION_TITLE, documents: [{ label: 'The order', path: readme }] }, 'cut as the last goal of README.md');
    made.push({ name, documentation: true });
  }
  if (toTranslate.length) {
    const name = goalSlug(`${programme}-i18n`, phase, taken);
    make(name, { phase, i18n: true, title: I18N_TITLE, repos: toTranslate, documents: [{ label: 'The order', path: readme }] }, 'cut as the translation of README.md');
    made.push({ name, i18n: true });
  }
  for (const { goal, dir: goalDir, archived } of goals) {
    // A part added since: a goal after the last part moves to the phase after it, so it still waits for every part.
    if (lastGoal(goal) && !archived && goal.phase !== phase) write(join(goalDir, GOAL_FILE), renderGoal({ ...goal, phase }));
  }
  return made;
}

/**
 * A cut that could not be made, counted: the second since the last item opens a desk item.
 */
export function recordTurnFailure({ root, programme, reason, log = null, at, read, write, writeJson, lock, env, itemDirectory }) {
  return lock(root, () => {
    const found = readTurnState({ root, programme, read });
    if (found.status === 'unreadable') throw new Error(`${turnStatePath(root, programme)} is unreadable (${found.problem})`);
    const state = found.status === 'valid' ? found.state : { schema: TURN_SCHEMA, version: TURN_VERSION, programme, failures: [], items: [] };
    state.failures.push({ at, reason, log });
    const recent = failuresSinceItem(state);
    let item = null;
    if (recent.length >= FAILURES_TO_ITEM) {
      const reference = turnReference(programme);
      const first = state.items.length === 0;
      const id = deskItemId(TURN_ITEM_KIND, reference, at);
      item = { schema: 'mc-desk-item', version: 1, id, kind: TURN_ITEM_KIND, reference, source_at: at, opened_at: at,
        state: first ? 'prepared' : 'for-martin', sort: 'mechanical', reversible: first ? null : false, due_at: null, outcome: null };
      const dir = itemDirectory(item, env);
      if (first) write(join(dir, 'prepared.md'), preparedText({ programme, failures: recent, item }));
      else write(join(dir, 'brief.md'), briefText({ programme, failures: recent }));
      writeJson(join(dir, 'item.json'), item);
      state.items.push({ id, opened_at: at });
    }
    writeJson(turnStatePath(root, programme), state);
    return { count: recent.length, item };
  }, { strict: true, name: 'programme-turn' });
}

const failureLines = (failures) => failures.map((failure) => `- ${failure.at}: ${failure.reason}${failure.log ? ` (session log: ${failure.log})` : ''}`).join('\n');

/** What the decision session reads for the first item: the cuts that failed, and where to look. */
function preparedText({ programme, failures, item }) {
  return `# Programme ${programme}: its cut failed twice\n\n`
    + `The runner's cut of programme ${programme} ended twice without a goal for every part of README.md. `
    + `Nothing was asked of Martin; this is a mechanical failure to repair within reach.\n\n`
    + `## The failures\n${failureLines(failures)}\n\n`
    + `## Where to look\n- Programme directory: ${programme} under the programmes home, with README.md, PROGRAMME.json and goals/.\n`
    + `- The cut's state: runner/programme-turn/${programme}.json under the work root.\n`
    + `- Item: ${item.id}.\n\n`
    + `## What closes it\nRepair what failed, then close the item (--by decision) so the runner cuts the programme again. `
    + `A text of Martin's that would have to change goes to a brief instead.\n`;
}

/** The brief a later item carries: the cut failed again after a decision pass closed the first. Swedish, as the desk reads it. */
function briefText({ programme, failures }) {
  return `## Vad det gäller\nUppdelningen av programmet ${programme} i mål slutade igen utan att varje del av programmets README.md blev ett mål; arbetet kan inte fortsätta automatiskt.\n\n`
    + `## Alternativ och konsekvenser\n- Undersök underlaget: uppdelningen görs igen när felet är löst.\n- Låt programmet vänta: inga fler mål skapas förrän felet är löst.\n\n`
    + `## Rekommendation och skäl\nUndersök underlaget; uppdelningen har misslyckats igen sedan ett tidigare ärende stängts.\n\n`
    + `## Vad som står still\nProgrammet ${programme} väntar på Martin. Felunderlag:\n${failureLines(failures)}\n\n`
    + `## Kan valet ändras efteråt?\nIngen automatisk tillämpning; detta är ett mekaniskt fel som kräver undersökning.\n`;
}
