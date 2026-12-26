/**
 * The register of where every language and country stands: `~/mc/i18n/`, one file, written only through `mc i18n`.
 *
 * Three kinds of entry are never mixed — an app language (`de-DE`), a taught language (`fr`) and a market (`DE`) —
 * and a rule package (`eu`) is the set of answers countries share. The list of parts is in the register too. A part's
 * answer is done, missing or not needed; only what is being worked on or open has parts. `open` is never stored: it
 * is read from the part that opens an entry. Planners are pure and return `{error}` or what to write; the one writer
 * holds a lock. Every change keeps its date, including taking back a national exception.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { writeJsonAtomic } from './atomic-write.js';
import { workRoot } from './paths.js';
import { realLock } from './runner-lock.js';

export const REGISTER_SCHEMA = 1;
/** The kinds with a state and parts, as `add` and `add part --for` name them. */
export const KINDS = Object.freeze(['language', 'taught', 'market']);
export const PHASES = Object.freeze(['prepare', 'content', 'legal', 'marketing', 'open']);
export const STATES = Object.freeze(['planned', 'working', 'closed']);
export const ANSWERS = Object.freeze(['done', 'missing', 'not-needed']);
export const SET_ACTIONS = Object.freeze([...ANSWERS, 'inherit']);
/** Words the command reads as subcommands, so no entry or part is called one. */
const RESERVED = Object.freeze(['add', 'edit', 'next', 'part', 'set', 'state']);

/**
 * The parts a register starts with. `opens` marks the part that makes an entry open; `read` marks a part whose state
 * is read from where it is true and never written by hand; `stops: false` marks one that does not stop an opening.
 */
const part = (id, forKind, phase, name, extra = {}) => Object.freeze({ id, for: forKind, phase, name, stops: true, ...extra });
export const SEED_PARTS = Object.freeze([
  part('assistant', 'language', 'prepare', 'how the assistant writes and speaks'),
  part('direction', 'language', 'prepare', 'surfaces for its reading direction'),
  part('app-texts', 'language', 'content', 'app texts', { read: true }),
  part('support', 'language', 'content', 'support and help'),
  part('legal-texts', 'language', 'legal', 'legal texts'),
  part('store-page', 'language', 'marketing', 'store page and website'),
  part('screens', 'language', 'open', 'screens checked'),
  part('selectable', 'language', 'open', 'selectable', { read: true, opens: true }),
  part('suppliers', 'market', 'prepare', 'suppliers may serve it'),
  part('age', 'market', 'prepare', 'age'),
  part('withdrawal', 'market', 'prepare', 'purchase and withdrawal'),
  part('data-protection', 'market', 'prepare', 'data protection'),
  part('other-law', 'market', 'prepare', 'other law'),
  part('features', 'market', 'content', 'features off or different there'),
  part('additions', 'market', 'legal', 'additions the country requires'),
  part('trader-details', 'market', 'marketing', 'price, tax and trader details'),
  part('server', 'market', 'open', 'the server lets it in'),
  part('storefront', 'market', 'open', 'storefront open', { read: true, opens: true }),
  part('database', 'taught', 'prepare', 'database'),
  part('study', 'taught', 'content', 'games and study', { opens: true }),
  part('chapters', 'taught', 'open', 'chapters', { stops: false }),
]);

const ID_FORMS = Object.freeze({
  language: { pattern: /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})+$/u, say: 'an app language is named by its tag, such as de-DE' },
  taught: { pattern: /^[a-z]{2,3}$/u, say: 'a taught language is named by its language code, such as fr' },
  market: { pattern: /^[A-Z]{2}$/u, say: 'a market is named by its country code, such as DE' },
  rules: { pattern: /^[a-z][a-z0-9-]*$/u, say: 'a rule package is named in lower case, such as eu' },
  part: { pattern: /^[a-z][a-z0-9-]*$/u, say: 'a part is named in lower case, such as data-protection' },
});
const KIND_NOUN = Object.freeze({ language: 'app language', taught: 'taught language', market: 'market', rules: 'rule package' });
export const kindNoun = (kind) => KIND_NOUN[kind];
const aKind = (kind) => `${kind === 'language' ? 'an' : 'a'} ${KIND_NOUN[kind]}`;

export const registerDir = (env = process.env) => join(workRoot(env), 'i18n');
export const registerPath = (env = process.env) => join(registerDir(env), 'register.json');

const emptyRegister = () => ({ schema_version: REGISTER_SCHEMA, parts: SEED_PARTS.map((seed) => ({ ...seed })), entries: [], changes: [] });

/** `{register}`, or `{error}` for a file that does not read as one. No file is the register nothing has been written in. */
export function readRegister({ env = process.env } = {}) {
  const path = registerPath(env);
  if (!existsSync(path)) return { register: emptyRegister() };
  let register;
  try {
    register = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    return { error: `${path} does not parse (${error.message}) — left as it is` };
  }
  const listed = (list) => Array.isArray(list) && list.every((item) => item && typeof item.id === 'string');
  if (register?.schema_version !== REGISTER_SCHEMA || !listed(register.parts) || !listed(register.entries) || !Array.isArray(register.changes)) {
    return { error: `${path} is not a register this mc reads — left as it is` };
  }
  return { register };
}

/**
 * The one write path: `plan(register)` returns `{error}`, or `{register, change}` (or `changes` for a batch)
 * to be written with its date and writer. A refused plan and an unreadable register write nothing.
 */
export function updateRegister(plan, { env = process.env, lock = realLock, at, by } = {}) {
  return lock(workRoot(env), () => {
    const read = readRegister({ env });
    if (read.error) return { error: read.error, unreadable: true };
    const planned = plan(read.register);
    if (planned.error) return planned;
    for (const change of planned.changes ?? (planned.change ? [planned.change] : [])) {
      planned.register.changes.push({ at, by, ...change });
    }
    writeJsonAtomic(registerPath(env), planned.register);
    return planned;
  }, { strict: true, name: 'i18n' });
}

/** Source snapshots, updated independently and never recorded as manual answers. A late older read cannot win. */
export function planReadings(register, readings) {
  register.readings ??= {};
  for (const [source, reading] of Object.entries(readings)) {
    if (reading.error) continue;
    if (!register.readings[source] || register.readings[source].at <= reading.at) register.readings[source] = reading;
  }
  return { register };
}

export const findEntry = (register, id) => register.entries.find((entry) => entry.id === id) ?? null;
export const findPart = (register, id) => register.parts.find((item) => item.id === id) ?? null;

/** The parts of one kind, by phase, in the order they were added within a phase. */
export function partsFor(register, kind) {
  return register.parts.filter((item) => item.for === kind)
    .sort((a, b) => PHASES.indexOf(a.phase) - PHASES.indexOf(b.phase));
}

/** Why no id answers: what is near it, else where to look. */
export function unknownId(register, id) {
  const near = [...register.entries, ...register.parts]
    .filter((item) => item.id.toLowerCase() === id.toLowerCase() || item.id.toLowerCase().startsWith(`${id.toLowerCase()}-`))
    .map((item) => item.id);
  return `no ${id} in the register${near.length ? ` — did you mean ${near.join(' or ')}?` : ' — mc i18n shows what is working or open'}`;
}

/* ------------------------------------------------------------ the answers */

/** An absent answer (even for a part named like an Object property) is not an override. */
export const ownAnswer = (entry, partId) => Object.hasOwn(entry?.answers ?? {}, partId) ? entry.answers[partId] : undefined;

/** An answer as it stands on `today`: one whose date has arrived is missing again. */
function standing(answer, today) {
  if (answer.from && today >= answer.from && answer.state !== 'missing') return { ...answer, state: 'missing', lapsed: answer.from };
  return { ...answer };
}

/**
 * One part's answer for one entry. A country's own answer wins; else its packages', where one that says missing wins
 * over one that does not. A read part uses the last source reading, and `not read` is never done.
 */
export function answerOf(register, entry, item, today) {
  if (item.read) {
    const source = register.readings?.[item.id === 'storefront' ? 'storefront' : 'app'];
    const values = item.id === 'storefront' ? source?.markets : source?.languages;
    const value = Object.hasOwn(values ?? {}, entry.id) ? values[entry.id] : undefined;
    if (value === undefined) return { state: 'missing', unread: true };
    const done = item.id === 'storefront' ? value : item.id === 'selectable' ? value.selectable : value.missing === 0;
    return { state: done ? 'done' : 'missing', readAt: source.at, ...(item.id === 'app-texts' ? { missing: value.missing } : {}) };
  }
  const own = ownAnswer(entry, item.id);
  if (own) return standing(own, today);
  const shared = (entry.rules ?? [])
    .map((id) => ({ id, answer: ownAnswer(findEntry(register, id), item.id) }))
    .filter(({ answer }) => answer)
    .map(({ id, answer }) => ({ ...standing(answer, today), package: id }));
  return shared.find((answer) => answer.state === 'missing') ?? shared[0] ?? { state: 'missing' };
}

/**
 * One entry as it stands: its state (`open` is read, never stored), and, when it is working or open, every part of its
 * kind with its answer. `stops` are the missing parts that stop an opening; `waits` is the app language a market
 * waits for when none of those it is sold in is open.
 */
export function viewEntry(register, entry, today) {
  const view = { id: entry.id, kind: entry.kind, name: entry.name };
  if (entry.source) view.source = entry.source;
  if (entry.kind === 'rules') {
    view.answers = Object.fromEntries(partsFor(register, 'market')
      .filter((item) => ownAnswer(entry, item.id))
      .map((item) => [item.id, answerOf(register, entry, item, today)]));
    return view;
  }
  const items = partsFor(register, entry.kind).map((item) => ({ part: item, ...answerOf(register, entry, item, today) }));
  const open = items.some((item) => item.part.opens && item.state === 'done');
  view.state = open ? 'open' : entry.state;
  if (entry.because) view.because = entry.because;
  if (entry.kind === 'market') Object.assign(view, { languages: entry.languages ?? [], rules: entry.rules ?? [] });
  if (view.state !== 'working' && view.state !== 'open') return view;
  view.parts = items.map(({ part: item, ...answer }) => ({ part: item.id, name: item.name, phase: item.phase, stops: item.stops, ...answer }));
  view.stops = view.parts.filter((item) => item.stops && item.state === 'missing').map((item) => item.part);
  if (entry.kind === 'market' && !open) view.waits = waitsFor(register, view.languages, today);
  return view;
}

/** null when one of the languages is open; else the nearest of them to opening, or `{}` when the market names none. */
function waitsFor(register, ids, today) {
  const languages = ids.map((id) => findEntry(register, id)).filter(Boolean).map((entry) => viewEntry(register, entry, today));
  if (languages.some((language) => language.state === 'open')) return null;
  const left = (language) => language.stops?.length ?? Infinity;
  const [nearest] = [...languages].sort((a, b) => left(a) - left(b));
  if (!nearest) return {};
  const names = (nearest.parts ?? []).filter((item) => nearest.stops.includes(item.part)).map((item) => item.name);
  return { id: nearest.id, name: nearest.name, state: nearest.state, stops: nearest.stops ?? [], names };
}

/** Every entry that has a state, as it stands, in the order they were added. */
export function viewAll(register, today) {
  return register.entries.filter((entry) => entry.kind !== 'rules').map((entry) => viewEntry(register, entry, today));
}

/* ------------------------------------------------------------ the planners */

const line = (text) => String(text ?? '').replace(/\s+/gu, ' ').trim();
const listOf = (text) => [...new Set(String(text).split(',').map((word) => word.trim()).filter(Boolean))];

function newId(register, form, id) {
  if (RESERVED.includes(id)) return `\`${id}\` is a subcommand of mc i18n, not a name`;
  if (!ID_FORMS[form].pattern.test(id)) return `\`${id}\`: ${ID_FORMS[form].say}`;
  const entry = findEntry(register, id);
  if (entry) return `${id} is already the ${KIND_NOUN[entry.kind]} ${entry.name} — nothing is deleted; mc i18n edit or state changes it`;
  if (findPart(register, id)) return `${id} is already a part: ${findPart(register, id).name}`;
  return null;
}

/** `{languages}` or `{rules}` for a market, refusing one that is not in the register as that. */
function links(register, { languages, rules }) {
  const out = {};
  for (const [field, kind, given] of [['languages', 'language', languages], ['rules', 'rules', rules]]) {
    if (given === null || given === undefined) continue;
    const ids = listOf(given);
    const unknown = ids.find((id) => findEntry(register, id)?.kind !== kind);
    if (unknown) return { error: `no ${KIND_NOUN[kind]} ${unknown} in the register — add it first: mc i18n add ${kind} ${unknown} --name "…"` };
    out[field] = ids;
  }
  return out;
}

/** `add language|taught|market|rules|part`: a planned entry, an empty package, or a part missing everywhere at once. */
export function planAdd(register, { what, id, name, because, languages, rules, forKind, phase, doesNotStop, source }) {
  if (![...KINDS, 'rules', 'part'].includes(what)) return { error: `add ${KINDS.join('|')}|rules|part, not \`${what}\`` };
  const refused = newId(register, what, id);
  if (refused) return { error: refused };
  if (!line(name)) return { error: `add ${what} ${id} needs --name "…"` };
  if (what === 'part') {
    if (!KINDS.includes(forKind)) return { error: `add part needs --for ${KINDS.join('|')}` };
    if (!PHASES.includes(phase)) return { error: `add part needs --phase ${PHASES.join('|')}` };
    register.parts.push({ id, for: forKind, phase, name: line(name), stops: !doesNotStop });
  } else if (what === 'rules') {
    register.entries.push({ id, kind: what, name: line(name), ...(source ? { source: line(source) } : {}), answers: {} });
  } else {
    const linked = what === 'market' ? links(register, { languages: languages ?? '', rules: rules ?? '' }) : {};
    if (linked.error) return linked;
    register.entries.push({ id, kind: what, name: line(name), state: 'planned', because: line(because) || null, ...(source ? { source: line(source) } : {}), ...linked, answers: {} });
  }
  return { register, change: { action: 'add', what, id, name: line(name), ...(source ? { source: line(source) } : {}), ...(because ? { because: line(because) } : {}) } };
}

/** `set <id> <part> done|missing|not-needed|inherit`: always with a reason, done always with a source. */
export function planSet(register, { id, partId, state, because, source, from, today, at, by }) {
  const entry = findEntry(register, id);
  if (!entry) return { error: unknownId(register, id) };
  const item = findPart(register, partId);
  if (!item) return { error: `no part ${partId} — mc i18n ${id} lists the parts; mc i18n add part adds one` };
  const kind = entry.kind === 'rules' ? 'market' : entry.kind;
  if (item.for !== kind) return { error: `${partId} is a part of ${aKind(item.for)}, and ${id} is ${aKind(entry.kind)}` };
  if (item.read) return { error: `${item.name} is read from where it is true, never set by hand` };
  if (!SET_ACTIONS.includes(state)) return { error: `set ${SET_ACTIONS.join('|')}, not \`${state}\`` };
  if (!line(because)) return { error: `set ${id} ${partId} ${state} needs --because "…"` };
  if (state === 'inherit') {
    if (entry.kind !== 'market') return { error: 'inherit takes back a market’s own answer, not a rule package or language answer' };
    if (source !== null && source !== undefined) return { error: 'inherit takes its source from the shared answer, not --source' };
  }
  if (state === 'done' && !line(source)) return { error: `done needs a source: --source <url|path> says where it can be read that ${item.name} is finished` };
  if (from !== null && from !== undefined) {
    if (!['done', 'not-needed'].includes(state)) return { error: '--from is the date a done or not-needed answer must be read again' };
    if (!/^\d{4}-\d{2}-\d{2}$/u.test(from) || Number.isNaN(Date.parse(`${from}T00:00:00Z`)) || new Date(`${from}T00:00:00Z`).toISOString().slice(0, 10) !== from) {
      return { error: `--from takes a date as YYYY-MM-DD, not \`${from}\`` };
    }
    if (from <= today) return { error: `--from ${from} is not ahead of today (${today}): the answer would be missing at once` };
  }
  if (entry.kind !== 'rules') {
    const view = viewEntry(register, entry, today);
    if (view.state !== 'working' && view.state !== 'open') {
      return { error: `${id} is ${view.state}: only what is working or open has parts — mc i18n state ${id} working` };
    }
  }
  if (state === 'inherit') {
    const was = ownAnswer(entry, partId);
    if (!was) return { error: `${id} has no own answer for ${partId} to take back` };
    delete entry.answers[partId];
    return { register, change: { action: 'set', id, part: partId, state, because: line(because), was } };
  }
  const answer = { state, because: line(because), source: line(source) || null, from: from ?? null, at, by };
  entry.answers = { ...entry.answers, [partId]: answer };
  return { register, change: { action: 'set', id, part: partId, state, because: answer.because, source: answer.source, from: answer.from } };
}

/** `state <id> planned|working|closed`: closing needs its reason. Nothing is deleted, and the answers stay. */
export function planState(register, { id, state, because }) {
  const entry = findEntry(register, id);
  if (!entry) return { error: unknownId(register, id) };
  if (entry.kind === 'rules') return { error: `${id} is a rule package: it has answers, not a state` };
  if (state === 'open') return { error: 'open is not set: a market is open when its storefront is, an app language when it can be selected, a taught language when it can be studied' };
  if (!STATES.includes(state)) return { error: `state ${STATES.join('|')}, not \`${state}\`` };
  if (state === 'closed' && !line(because)) return { error: `closing ${id} needs --because "…": a language or market is never deleted, only closed with a reason` };
  Object.assign(entry, { state, because: line(because) || null });
  return { register, change: { action: 'state', id, state, because: entry.because } };
}

/** `edit <id>`: an entry's or a part's name, a market's languages and packages, a part's phase. */
export function planEdit(register, { id, name, languages, rules, phase }) {
  const entry = findEntry(register, id);
  const item = entry ? null : findPart(register, id);
  if (!entry && !item) return { error: unknownId(register, id) };
  if ([name, languages, rules, phase].every((value) => value === null)) return { error: `edit ${id} needs --name, --languages, --rules or --phase` };
  if (name !== null && !line(name)) return { error: 'a name is not empty' };
  if ((languages !== null || rules !== null) && entry?.kind !== 'market') return { error: `--languages and --rules belong to a market, and ${id} is none` };
  if (phase !== null && !item) return { error: `--phase belongs to a part, and ${id} is none` };
  if (phase !== null && !PHASES.includes(phase)) return { error: `--phase ${PHASES.join('|')}, not \`${phase}\`` };
  const linked = links(register, { languages, rules });
  if (linked.error) return linked;
  const changed = { ...linked, ...(name === null ? {} : { name: line(name) }), ...(phase === null ? {} : { phase }) };
  const target = entry ?? item;
  const was = Object.fromEntries(Object.keys(changed).map((key) => [key, target[key]]));
  Object.assign(target, changed);
  return { register, change: { action: 'edit', id, was, now: changed } };
}
