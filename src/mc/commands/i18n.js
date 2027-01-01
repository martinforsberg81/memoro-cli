/**
 * `mc i18n` — the one place to read and change where a language or a country stands (the register,
 * `../i18n-register.js`). The reading commands print a page or, with `--json`, data; the others write.
 */
import { readFileSync } from 'node:fs';
import { commandUsage } from '../command-help.js';
import {
  SET_ACTIONS, answerOf, findEntry, findPart, kindNoun, ownAnswer, partsFor, planAdd, planEdit, planReadings, planSet, planState,
  readRegister, unknownId, updateRegister, viewAll, viewEntry,
} from '../i18n-register.js';
import { freshReadings } from '../i18n-readings.js';
import { planImport } from '../i18n-import.js';
import { sessionIdentity } from '../session-role.js';
import { scanArgs } from './flags.js';

export function usage() {
  return commandUsage('i18n');
}

/* --------------------------------------------------------------- the routes */

const takes = (count, form) => ({ positional }) => (positional.length === count ? null : `${form}: ${positional.length < count ? 'a word is missing' : `unexpected ${positional.slice(count).join(' ')}`}`);
const reading = (count, form) => ({ booleans: ['--json', '--fresh'], check: takes(count, form) });
const writing = (count, form, strictValues, booleans = []) => ({ booleans, strictValues, check: takes(count, form) });

export const ROUTES = {
  '': reading(0, 'mc i18n'),
  '*': reading(1, 'mc i18n <id>'),
  part: reading(1, 'mc i18n part <part>'),
  next: reading(0, 'mc i18n next'),
  add: {
    strictValues: ['--file'],
    check: (scanned) => takes(0, 'mc i18n add --file <path>')(scanned)
      ?? (scanned.flags.file ? null : 'add --file needs a file path'),
  },
  'add language': writing(1, 'mc i18n add language <id>', ['--name', '--because']),
  'add taught': writing(1, 'mc i18n add taught <id>', ['--name', '--because']),
  'add market': writing(1, 'mc i18n add market <id>', ['--name', '--because', '--languages', '--rules']),
  'add rules': writing(1, 'mc i18n add rules <id>', ['--name']),
  'add part': writing(1, 'mc i18n add part <id>', ['--name', '--for', '--phase'], ['--does-not-stop']),
  set: {
    strictValues: ['--because', '--source', '--from'],
    check: (scanned) => takes(3, `mc i18n set <id> <part> ${SET_ACTIONS.join('|')}`)(scanned)
      ?? (SET_ACTIONS.includes(scanned.positional[2]) ? null : `set ${SET_ACTIONS.join('|')}, not \`${scanned.positional[2]}\``),
  },
  state: writing(2, 'mc i18n state <id> planned|working|closed', ['--because']),
  edit: writing(1, 'mc i18n edit <id>', ['--name', '--languages', '--rules', '--phase']),
};

/* ------------------------------------------------------------------ layout */

const WIDTH = 80;

function wrap(text, width) {
  const lines = [''];
  for (const word of String(text).split(' ')) {
    const last = lines[lines.length - 1];
    if (!last) lines[lines.length - 1] = word;
    else if (last.length + 1 + word.length <= width) lines[lines.length - 1] = `${last} ${word}`;
    else lines.push(word);
  }
  return lines;
}

/** Rows of cells in columns of the given widths (the gap included); the last column takes the rest of 80. */
function table(widths, rows) {
  const rest = Math.max(20, WIDTH - widths.reduce((sum, width) => sum + width, 0));
  return rows.flatMap((row) => {
    const cells = row.map((cell, at) => wrap(cell, at < widths.length ? widths[at] - 2 : rest));
    return Array.from({ length: Math.max(...cells.map((cell) => cell.length)) }, (_, index) => cells
      .map((cell, at) => (at < widths.length ? (cell[index] ?? '').padEnd(widths[at]) : cell[index] ?? ''))
      .join('').trimEnd());
  });
}

const widthOf = (texts, least = 0) => Math.max(least, ...texts.map((text) => text.length + 3));
const grouped = (items, keyOf) => {
  const groups = new Map();
  for (const item of items) {
    const key = keyOf(item);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  return [...groups];
};
const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const stateWord = (state) => (state === 'not-needed' ? 'not needed' : state);
const answerWord = (answer) => answer.missing > 0 ? `missing ${answer.missing}` : stateWord(answer.state);
const readTime = (at, today) => {
  const date = new Date(at);
  const day = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', ...(date.getUTCFullYear() === Number(today.slice(0, 4)) ? {} : { year: 'numeric' }), timeZone: 'UTC' }).format(date);
  return `read ${day} ${at.slice(11, 16)}`;
};
const sourceTimes = (register) => Object.fromEntries(['app', 'storefront'].map((source) => [source, register.readings?.[source]?.at ?? null]));
const timeLine = (register, today) => Object.entries(sourceTimes(register)).map(([source, at]) => `${source === 'app' ? 'App texts and selectable' : 'Storefronts'}: ${at ? readTime(at, today) : 'not read'}`);

/* ------------------------------------------------------------------- pages */

const stoppingNames = (view) => view.parts.filter((item) => view.stops.includes(item.part)).map((item) => item.name);
const waitName = (waits) => waits.name ?? 'an app language';
const stoppedBy = (view) => [...(view.waits ? [waitName(view.waits)] : []), ...stoppingNames(view)].join(', ');

/** An app language is shown by its first subtag (`de`), unless two languages share it. */
function shortIds(views) {
  const first = (id) => id.split('-')[0];
  const languages = views.filter((view) => view.kind === 'language');
  return (view) => (view.kind === 'language' && languages.filter((other) => first(other.id) === first(view.id)).length === 1 ? first(view.id) : view.id);
}

/** `planned 153 countries, 25 languages · closed 17 countries` — what is counted and not listed. */
function counted(views) {
  const nouns = { market: ['country', 'countries'], language: ['language'], taught: ['taught language'] };
  return ['planned', 'closed'].map((state) => {
    const kinds = Object.entries(nouns)
      .map(([kind, noun]) => ({ n: views.filter((view) => view.kind === kind && view.state === state).length, noun }))
      .filter(({ n }) => n);
    return kinds.length ? `${state} ${kinds.map(({ n, noun }) => count(n, ...noun)).join(', ')}` : null;
  }).filter(Boolean).join(' · ');
}

function stateSection(heading, views, idOf) {
  const listed = views.filter((view) => view.state === 'open' || view.state === 'working');
  if (!listed.length) return null;
  const rows = [[heading, 'state', 'stopped by']];
  const open = listed.filter((view) => view.state === 'open');
  if (open.length) {
    const lacking = open.filter((view) => view.stops.length).map((view) => `${idOf(view)}: ${stoppingNames(view).join(', ')}`);
    rows.push([open.map(idOf).join(' '), 'open', lacking.join('; ') || '–']);
  }
  for (const [stoppers, group] of grouped(listed.filter((view) => view.state === 'working'), stoppedBy)) {
    rows.push([group.map(idOf).join(' '), 'working', stoppers || '–']);
  }
  return table([16, 10], rows);
}

function taughtSection(register, views) {
  const listed = views.filter((view) => view.state === 'open' || view.state === 'working');
  if (!listed.length) return null;
  const columns = partsFor(register, 'taught');
  const cell = (view, column) => {
    const answer = view.parts.find((item) => item.part === column.id);
    if (answer.state === 'not-needed') return 'not needed';
    if (column.stops) return answer.state === 'done' ? 'yes' : 'no';
    return answer.state === 'done' ? answer.because : '–';
  };
  const rows = grouped(listed, (view) => JSON.stringify(columns.map((column) => cell(view, column))))
    .map(([cells, group]) => [group.map((view) => view.id).join(' '), ...JSON.parse(cells)]);
  const widths = columns.map((column, at) => Math.max(column.name.length, ...rows.map((row) => Math.min(row[at + 1].length, 20))) + 2);
  return table([16, ...widths].slice(0, -1), [['TAUGHT', ...columns.map((column) => column.name)], ...rows]);
}

function overviewPage(register, views) {
  if (!views.length) return ['No language or market in the register yet: mc i18n add market <id> --name "…"'];
  const of = (kind) => views.filter((view) => view.kind === kind);
  const sections = [
    stateSection('APP LANGUAGES', of('language'), shortIds(views)),
    stateSection('MARKETS', of('market'), (view) => view.id),
    taughtSection(register, of('taught')),
    counted(views) ? [counted(views)] : null,
  ].filter(Boolean);
  return sections.flatMap((section, at) => (at ? ['', ...section] : section));
}

/** What the third column says of one answer. */
function detail(answer, today, { stops = true } = {}) {
  if (answer.unread) return 'not read';
  if (answer.readAt) return readTime(answer.readAt, today);
  const from = answer.package ? [answer.package] : [];
  if (answer.lapsed) return [...from, `to be read again since ${answer.lapsed}`].join(', ');
  const until = answer.from ? [`read again ${answer.from}`] : [];
  if (answer.state === 'missing') return [...from, answer.because].filter(Boolean).join(': ');
  if (answer.package) return [...from, ...until].join(', ');
  const said = answer.state === 'not-needed' ? answer.because : (stops ? answer.source : `${answer.because} · ${answer.source}`);
  return [said, ...until].join(', ');
}

/** The sentence under an entry's parts. */
function verdict(view) {
  if (view.state === 'open') return view.stops.length ? `Open, lacking: ${stoppingNames(view).join(', ')}.` : 'Open. Nothing is lacking.';
  const by = [];
  if (view.stops.length) by.push(count(view.stops.length, 'part'));
  if (view.waits) {
    const { id, name, state, names } = view.waits;
    by.push(id ? `${name} (${state === 'working' ? names.join(', ') : state})` : 'having no app language');
  }
  return by.length ? `Stopped by ${by.join(' and by ')}.` : 'Nothing stops it.';
}

function partRows(rows) {
  let phase = null;
  const cells = rows.map((row) => {
    const label = row.phase === phase ? '' : row.phase.toUpperCase();
    phase = row.phase;
    return [label, row.name, row.word, row.detail];
  });
  return table([12, widthOf(rows.map((row) => row.name)), 12], cells);
}

function entryPage(register, entry, today) {
  if (entry.kind === 'rules') {
    const markets = register.entries.filter((other) => other.kind === 'market' && other.rules?.includes(entry.id)).map((other) => other.id);
    const rows = partsFor(register, 'market').filter((item) => !item.read).map((item) => {
      const answered = ownAnswer(entry, item.id);
      const answer = answered ? answerOf(register, entry, item, today) : null;
      return { phase: item.phase, name: item.name, word: answer ? stateWord(answer.state) : '–', detail: answer ? detail(answer, today, item) : '' };
    });
    return [`${entry.name}   rule package   ${markets.length ? `named by ${markets.join(' ')}` : 'no market names it'}`, ...(entry.source ? [entry.source] : []), ...partRows(rows)];
  }
  const view = viewEntry(register, entry, today);
  if (!view.parts) return [[view.name, view.state, view.because, view.source].filter(Boolean).join('   ')];
  const head = [view.name, view.state];
  if (view.languages?.length) head.push(`sold in ${view.languages.join(', ')}`);
  if (view.rules?.length) head.push(`rules: ${view.rules.join(', ')}`);
  const rows = view.parts.map((item) => ({ phase: item.phase, name: item.name, word: answerWord(item), detail: detail(item, today, item) }));
  const record = view.source ? [...(view.because ? wrap(view.because, WIDTH) : []), view.source] : [];
  return [head.join('   '), ...record, ...partRows(rows), ...wrap(verdict(view), WIDTH)];
}

/** One part across everything that has it: what is working or open, and the packages that answer it. */
function partReading(register, item, today) {
  const views = viewAll(register, today).filter((view) => view.kind === item.for);
  return {
    part: item,
    entries: views.filter((view) => view.parts).map((view) => {
      const { name, ...answer } = view.parts.find((found) => found.part === item.id);
      return { id: view.id, name: view.name, entryState: view.state, ...answer };
    }),
    packages: item.for === 'market'
      ? register.entries.filter((entry) => entry.kind === 'rules' && ownAnswer(entry, item.id)).map((entry) => ({ id: entry.id, ...answerOf(register, entry, item, today) }))
      : [],
    without: views.filter((view) => !view.parts),
  };
}

function partPage({ part: item, entries, packages, without }, today) {
  const head = [item.name, `${kindNoun(item.for)} · ${item.phase}`];
  if (item.read) head.push('read, never set');
  if (!item.stops) head.push('does not stop an opening');
  const order = ['missing', 'done', 'not-needed'];
  const groups = grouped([...entries].sort((a, b) => order.indexOf(a.state) - order.indexOf(b.state)), (answer) => JSON.stringify([answerWord(answer), detail(answer, today, item)]));
  const rows = groups.map(([key, group]) => {
    const [word, said] = JSON.parse(key);
    return [word, group.map((answer) => answer.id).join(' '), said];
  });
  return [
    head.join('   '),
    ...(rows.length ? table([12, 24], rows) : [`No ${kindNoun(item.for)} is working or open.`]),
    ...packages.flatMap((shared) => wrap(`rules ${shared.id}: ${[stateWord(shared.state), detail({ ...shared, package: undefined }, today, item)].filter(Boolean).join(', ')}`, WIDTH)),
    ...(without.length ? [`${counted(without)}: no parts`] : []),
  ];
}

/** What stops those being worked on, the fewest parts first. A waited-for language with no line of its own is named. */
function nextReading(views) {
  const working = views.filter((view) => view.state === 'working');
  const listed = new Set(working.map((view) => view.id));
  return working.map((view) => ({
    id: view.id,
    name: view.name,
    kind: view.kind,
    stops: view.stops,
    names: stoppingNames(view),
    ...(view.waits && !listed.has(view.waits.id) ? { waitsFor: waitName(view.waits) } : {}),
  })).sort((a, b) => a.stops.length - b.stops.length);
}

function nextPage(next) {
  if (!next.length) return ['Nothing is being worked on.'];
  const rows = grouped(next, (row) => JSON.stringify([row.stops.length, row.names, row.waitsFor ?? null])).map(([key, group]) => {
    const [left, names, waits] = JSON.parse(key);
    return [group.map((row) => row.id).join(' '), `${count(left, 'part')} left`, [...names, ...(waits ? [`waits for ${waits}`] : [])].join(' · ')];
  });
  return table([Math.min(16, widthOf(rows.map((row) => row[0]))), 15], rows);
}

/* ------------------------------------------------------------------ routes */

function route(argv) {
  const [first, second] = argv;
  if (first === 'add' && (second === undefined || second.startsWith('-'))) return { key: 'add', rest: argv.slice(1) };
  if (first === 'add') return { key: `add ${second}`, rest: argv.slice(2) };
  if (first !== undefined && Object.hasOwn(ROUTES, first) && first !== '*' && first !== '') return { key: first, rest: argv.slice(1) };
  return { key: first !== undefined && !first.startsWith('-') ? '*' : '', rest: argv };
}

export function run(argv, deps = {}) {
  const env = deps.env ?? process.env;
  const stdout = deps.stdout ?? process.stdout;
  const stderr = deps.stderr ?? process.stderr;
  const fail = (message, code = 2) => { stderr.write(`mc: ${message}\n`); return code; };
  const print = (lines) => { stdout.write(`${lines.join('\n')}\n`); return 0; };

  const { key, rest } = route(argv);
  if (!Object.hasOwn(ROUTES, key)) return fail(`add language|taught|market|rules|part <id> --name "…" or add --file <path>`);
  const spec = ROUTES[key];
  const { flags, positional, error } = scanArgs(rest, spec);
  const refused = error ?? spec.check({ flags, positional });
  if (refused) return fail(refused);

  const at = new Date(deps.now?.() ?? Date.now()).toISOString();
  const today = at.slice(0, 10);

  if (['', '*', 'part', 'next'].includes(key)) {
    if (flags.fresh) {
      const checked = readRegister({ env });
      if (checked.error) return fail(checked.error, 1);
      return freshReadings({ ...deps, env }).then((readings) => {
        const written = updateRegister((register) => planReadings(register, readings), { env, lock: deps.lock });
        if (written.error) return fail(written.error, 1);
        for (const [source, reading] of Object.entries(readings)) {
          if (reading.error) stderr.write(`mc: ${source}: ${reading.error} — showing last reading, if any\n`);
        }
        return run(argv.filter((arg) => arg !== '--fresh'), deps);
      });
    }
    const read = readRegister({ env });
    if (read.error) return fail(read.error, 1);
    const { register } = read;
    const json = (value) => print([JSON.stringify(value, null, 2)]);
    const [id] = positional;
    if (key === '') {
      const views = viewAll(register, today);
      const page = overviewPage(register, views);
      const times = timeLine(register, today);
      const last = page.at(-1);
      if (last?.startsWith('planned ') || last?.startsWith('closed ')) page.splice(page.length - 1, 0, ...times, '');
      else page.push('', ...times);
      return flags.json ? json({ entries: views, readings: sourceTimes(register) }) : print(page);
    }
    if (key === 'next') {
      const next = nextReading(viewAll(register, today));
      return flags.json ? json({ next, readings: sourceTimes(register) }) : print([...nextPage(next), ...timeLine(register, today)]);
    }
    if (key === 'part') {
      const item = findPart(register, id);
      if (!item) return fail(`no part ${id} — the parts: ${register.parts.map((other) => other.id).join(', ')}`);
      const reading = partReading(register, item, today);
      return flags.json ? json({ ...reading, without: reading.without.map((view) => view.id) }) : print(partPage(reading, today));
    }
    const entry = findEntry(register, id);
    if (!entry) return fail(findPart(register, id) ? `${id} is a part: mc i18n part ${id}` : unknownId(register, id));
    if (!flags.json) return print(entryPage(register, entry, today));
    const view = viewEntry(register, entry, today);
    return json({ ...view, changes: register.changes.filter((change) => change.id === id) });
  }

  const by = sessionIdentity({ env, cwd: deps.cwd ?? process.cwd() }).role ?? 'person';
  if (key === 'add') {
    let file;
    try { file = JSON.parse(readFileSync(flags.file, 'utf8')); }
    catch (error) { return fail(`${flags.file}: ${error.message}`); }
    const written = updateRegister((register) => planImport(register, file, { at, today, by }), { env, lock: deps.lock, at, by });
    if (written.error) return fail(`${flags.file}: ${written.error} — nothing imported`, written.unreadable ? 1 : 2);
    return print([`Added ${count(file.entries.length, 'entry', 'entries')} from ${flags.file}.`]);
  }
  const [id, second, third] = positional;
  const plan = (register) => {
    if (key === 'set') return planSet(register, { id, partId: second, state: third, because: flags.because, source: flags.source, from: flags.from, today, at, by });
    if (key === 'state') return planState(register, { id, state: second, because: flags.because });
    if (key === 'edit') return planEdit(register, { id, name: flags.name, languages: flags.languages, rules: flags.rules, phase: flags.phase });
    return planAdd(register, {
      what: key.split(' ')[1], id, name: flags.name, because: flags.because, languages: flags.languages, rules: flags.rules,
      forKind: flags.for, phase: flags.phase, doesNotStop: flags['does-not-stop'],
    });
  };
  const written = updateRegister(plan, { env, lock: deps.lock, at, by });
  if (written.error) return fail(written.error, written.unreadable ? 1 : 2);
  return print(said(written, today));
}

/** What a write answers with: the entry as it now stands, or the part and who now lacks it. */
function said({ register, change }, today) {
  const entry = findEntry(register, change.id);
  if (change.action === 'set') {
    const item = findPart(register, change.part);
    const answer = answerOf(register, entry, item, today);
    const from = change.state === 'inherit' ? (answer.package ? ` (${detail(answer, today, item)})` : ' (no shared answer)') : '';
    const head = `${change.id} · ${item.name}: ${stateWord(answer.state)}${from}`;
    if (entry.kind === 'rules') return [head];
    const view = viewEntry(register, entry, today);
    return [head, ...(view.parts ? wrap(verdict(view), WIDTH) : [])];
  }
  if (change.action === 'state') {
    const view = viewEntry(register, entry, today);
    const opening = view.parts?.find((item) => item.state === 'done' && register.parts.find((other) => other.id === item.part).opens);
    return [...entryPage(register, entry, today),
      ...(opening && change.state !== 'working' ? wrap(`Kept as ${change.state}; it reads open as long as ${opening.name} is done.`, WIDTH) : [])];
  }
  if (entry && change.action !== 'edit') return entryPage(register, entry, today);
  if (change.action === 'edit') return [`${change.id} changed: ${Object.keys(change.now).join(', ')}`, ...(entry ? entryPage(register, entry, today) : [])];
  const item = findPart(register, change.id);
  const lacking = viewAll(register, today).filter((view) => view.parts && view.kind === item.for).map((view) => view.id);
  return [`part ${item.id} added: ${item.name} (${kindNoun(item.for)} · ${item.phase})`,
    ...(lacking.length ? wrap(`missing for ${lacking.join(' ')}`, WIDTH) : [])];
}
