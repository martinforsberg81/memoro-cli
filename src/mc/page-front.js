/**
 * The page's first screen and a horizon opened (docs/technical/mc-ui.md, The overview): the header, FOR YOU, STUCK and
 * HORIZONS, and one horizon's programmes. Everything is drawn from `data` alone — what `mc --json` prints — so opening
 * a horizon collects nothing.
 *
 * Every frame returns `{ lines, targets }`: `targets` maps each number the frame drew to what it opens.
 *
 * This module imports nothing from page-render.js, which imports it.
 */
import { sessionGoal } from './page-activity.js';
import { clip, pad, width } from './status-render.js';

const FINISHED = ['done', 'dropped'];
const SECTION_ROWS = 5;
/** How wide a section's head is, up to the words after it. */
const HEAD = 11;
const LABEL = 28;
const TITLE = 40;
/** What *now* keeps before the horizon's title gives way to it. */
const NOW_LEAST = 18;
const PARTS = 'parts done';

const one = (text) => String(text ?? '').replace(/\s+/gu, ' ').trim();
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const finished = (goal) => FINISHED.includes(goal.stage);
const groupsOf = (data) => data.programmes?.programmes || [];

/** `2h`, `21m`, `3d`; null for a time nothing recorded. */
function ageOf(minutes) {
  if (minutes == null) return null;
  if (minutes < 60) return `${minutes}m`;
  return minutes < 48 * 60 ? `${Math.floor(minutes / 60)}h` : `${Math.floor(minutes / 1440)}d`;
}

const instant = (value) => { const at = Date.parse(value || ''); return Number.isFinite(at) ? at : null; };

/** `parts a, b and c`, `act a` */
export const numberedWords = (word, numbers) => `${word}${numbers.length === 1 ? '' : 's'} ${numbers.length < 2 ? numbers.join('') : `${numbers.slice(0, -1).join(', ')} and ${numbers.at(-1)}`}`;
const partWords = (numbers) => numberedWords('part', numbers);

/** Why a programme is not archived, without the name and the words the runner's notice puts first. */
export const archiveWhy = (programme, reason) => String(reason ?? '')
  .replace(`${programme}: `, '').replace(/^not archived — /u, '');

// An archive that only waits for a desk act the order declared is not a fault: the act is under FOR YOU when it is due.
export const waitsForAct = (programme, reason) => /^open desk act \d+:/u.test(archiveWhy(programme, reason));

/** A goal as a row names it: `part 2, <title>`. */
const goalWords = (goal) => (goal.phase == null ? goal.name : `part ${goal.phase}, ${goal.title || goal.name}`);

/* -------------------------------------------------------------------- stuck */

/**
 * What does not move without someone, one entry per thing, the longest stopped first and those with no known time
 * last: `{ programme, label, text, at }`, with `goal` when it is one goal's and `why` when the reason is more than the
 * goal's own words. A part that waits its turn, a goal the runner takes next, a held goal and a desk act that is not
 * due are never one.
 */
export function stuckEntries(data, now = new Date()) {
  const groups = groupsOf(data);
  const byName = new Map(groups.map((group) => [group.programme, group]));
  const entries = [];
  const seen = new Set();
  const add = (key, { programme = null, label = programme, text, at = null, goal, why }) => {
    if (seen.has(key)) return;
    seen.add(key);
    entries.push({ programme, label, text: one(text), at, ...(goal ? { goal } : {}), ...(why ? { why: one(why) } : {}) });
  };
  const goalKey = (programme, name) => `goal:${programme}/${name}`;
  const goalAt = (goal) => instant(goal?.last?.at);

  for (const item of data.desk?.stuck_items || []) {
    // A refused archive is the programme's own row below, which knows the refusal's reason.
    if (item.kind === 'archive') continue;
    const reference = String(item.reference).replace(/^[a-z-]+:/u, '');
    const [programme, name] = reference.split('/');
    const group = byName.get(programme);
    const goal = group?.goals?.find((entry) => entry.name === name);
    if (goal?.hold) continue;
    add(goal ? goalKey(programme, name) : `item:${item.id}`, {
      programme: group ? programme : null,
      label: group ? programme : reference,
      text: goal ? goalWords(goal) : item.brief_line || `${item.kind} waits for the desk`,
      at: instant(item.source_at),
      goal: goal?.name,
    });
  }

  // What FOR YOU shows is the desk's to hand him, not a thing that has stopped.
  const asked = new Set([...(data.desk?.texts || []).flatMap((item) => [item.goal, item.reference]), ...(data.desk?.acts || []).map((item) => item.reference)]);
  for (const group of groups) {
    const { programme } = group;
    for (const goal of group.goals || []) {
      if (finished(goal) && !goal.archive_refused) continue;
      if (goal.hold) continue;
      const key = goalKey(programme, goal.name);
      const row = (words, why) => add(key, { programme, text: `${goalWords(goal)} — ${words}`, at: goalAt(goal), goal: goal.name, why });
      if (goal.problems?.length) add(key, { programme, text: `${goal.name} is malformed — ${goal.problems[0]}`, at: goalAt(goal), goal: goal.name, why: `is malformed — ${goal.problems[0]}` });
      else if (goal.archive_refused && !waitsForAct(programme, goal.archive_refused)) row('not archived', `not archived — ${archiveWhy(programme, goal.archive_refused)}`);
      else if (goal.status === 'blocked' && group.record_state !== 'draft' && !goal.runnable && !goal.running
        && !(goal.prs || []).some((pr) => pr.merging) && !asked.has(`${programme}/${goal.name}`)) row('blocked');
    }
    if (group.record_invalid) add(`record:${programme}`, { programme, text: 'its record cannot be read' });
    if (group.archive?.status === 'attention' && !waitsForAct(programme, group.archive.reason)) {
      add(`archive:${programme}`, { programme, text: `not archived — ${archiveWhy(programme, group.archive.reason) || 'see the desk'}` });
    }
  }

  const stoppedFor = (seconds) => (seconds == null ? null : now.getTime() - seconds * 1000);
  for (const queue of data.merges?.repos || []) {
    const retried = new Set((queue.waiting || []).map((item) => Number(item.pr)));
    for (const red of queue.reds || []) {
      if (!['Martin', 'unassigned'].includes(red.recovery?.state) || retried.has(Number(red.pr))) continue;
      const repo = red.repo || queue.repo;
      let owner = null;
      for (const group of groups) {
        const goal = (group.goals || []).find((entry) => (entry.prs || []).some((pr) => pr.repo === repo && Number(pr.number) === Number(red.pr)));
        if (goal) { owner = { group, goal }; break; }
      }
      if (owner?.goal.hold) continue;
      add(owner ? goalKey(owner.group.programme, owner.goal.name) : `merge:${repo}#${red.pr}`, {
        programme: owner?.group.programme ?? null,
        label: owner?.group.programme ?? repo,
        text: owner ? `${goalWords(owner.goal)} — merge of #${red.pr} failed` : `merge of #${red.pr} failed`,
        at: stoppedFor(red.age_seconds),
        goal: owner?.goal.name,
        why: `merge of #${red.pr} failed`,
      });
    }
  }

  for (const repo of data.checks?.main_mend || []) {
    if (repo.error) add(`main:${repo.repo}`, { label: repo.repo, text: `main repair unreadable — ${repo.error}` });
    for (const entry of (repo.entries || []).filter((item) => item.state === 'Martin')) {
      add(`main:${repo.repo}:${entry.file}`, { label: repo.repo, text: `repair of main waits on Martin — ${entry.reason || entry.file}`, at: instant(entry.ended_at || entry.created) });
    }
  }
  const repair = data.checks?.deploy_mend;
  if (repair?.error) add('deploy:repair', { label: 'deploy', text: `repair unreadable — ${repair.error}` });
  if (repair?.state === 'Martin') add('deploy:repair', { label: 'deploy', text: `repair waits on Martin — ${repair.reason || repair.line || 'mc martin get'}`, at: instant(repair.since) });
  const production = data.runner?.production || {};
  if (production.preparation?.state === 'failed') {
    add('deploy:preparation', { label: 'deploy', text: `preparation failed ${production.preparation.short || ''}`, at: stoppedFor(production.preparation.age_seconds) });
  }
  if (production.failed) add('deploy:attempt', { label: 'deploy', text: `attempt failed ${production.failed.short || ''}`, at: instant(production.failed.at) ?? stoppedFor(production.failed.age_seconds) });

  for (const item of data.desk?.untested || []) {
    const repo = String(item.reference ?? '').split(':').at(-1) || 'main';
    add(`untested:${item.id}`, { label: repo, text: item.title, at: instant(item.source_at) });
  }

  return entries.sort((a, b) => (a.at ?? Infinity) - (b.at ?? Infinity));
}

/* -------------------------------------------------------------- programmes */

/** The numbers of a programme's unfinished parts: a phase with a goal to finish, and a part that has no goal yet. */
export const unfinishedParts = (group) => new Set([
  ...(group.phases || []).filter((phase) => phase.number != null && phase.state !== 'finished').map((phase) => phase.number),
  ...(group.uncut_parts || []).map((part) => part.number),
]);

/** Which of a programme's waiting words hold: `connected-tools part 1`, `own-mail-address parts 6 and 7`, `part 2`. */
function waitsFor(group) {
  const phases = group.phases || [];
  const unfinished = unfinishedParts(group);
  const first = phases.find((phase) => phase.state === 'waiting');
  if (!first) return null;
  const outside = new Map();
  for (const ref of first.outside || []) {
    const [programme, part] = ref.split('#');
    if (!outside.has(programme)) outside.set(programme, []);
    if (part !== undefined) outside.get(programme).push(Number(part));
  }
  const words = [...outside].map(([programme, parts]) => (parts.length ? `${programme} ${partWords(parts)}` : programme));
  const own = (first.after || []).filter((number) => unfinished.has(number));
  if (own.length) words.push(partWords(own));
  return words.join(' and ') || null;
}

/** Where one programme stands, from its group, the runner's sessions and what is stuck. */
export function programmeStanding(data, group, stuck) {
  const goals = group.goals || [];
  const open = unfinishedParts(group).size;
  const numbers = group.part_numbers ?? (group.phases || []).map((phase) => phase.number).filter((number) => number != null);
  // An order whose record does not state a part added to it has that part all the same.
  const total = new Set([...numbers, ...(group.uncut_parts || []).map((part) => part.number)]).size;
  const atWork = (data.runner?.sessions || []).filter((session) => sessionGoal(session).startsWith(`${group.programme}/`));
  const draft = group.record_state === 'draft' || (group.record_state == null && !goals.length);
  return {
    group,
    name: group.programme,
    priority: group.priority || 0,
    draft,
    total,
    done: Math.max(0, total - open),
    built: !draft && total > 0 && open === 0,
    acts: group.open_acts?.length || 0,
    stuck: stuck.filter((entry) => entry.programme === group.programme),
    atWork,
    working: atWork.length > 0 || (group.sessions || []).length > 0,
    // The goal the runner takes next: its own test of one, on a part that is open.
    next: draft ? null : goals.find((goal) => !finished(goal) && goal.runnable && !goal.held && !goal.hold && !goal.running) || null,
    waiting: draft ? null : waitsFor(group),
    held: goals.some((goal) => !finished(goal) && goal.hold),
  };
}

const byPriority = (a, b) => b.priority - a.priority || a.name.localeCompare(b.name);
const builtWords = (acts) => `built${acts ? ` · ${plural(acts, 'desk act')} left` : ''}`;

/** The one thing a horizon says now: `{ mark, tone, text, more }`. */
function nowOf(programmes) {
  const live = programmes.filter((item) => !item.draft).sort(byPriority);
  const working = programmes.filter((item) => item.working).sort(byPriority);
  if (working.length) return { mark: '●', tone: 'green', text: working[0].name, more: working.length > 1 ? ` +${working.length - 1}` : '' };
  const next = live.find((item) => item.next);
  if (next) return { mark: '○', text: next.name };
  const waiting = live.find((item) => item.waiting);
  if (waiting) return { mark: '○', text: `waits for ${waiting.waiting}` };
  if (live.length && live.every((item) => item.built)) return { mark: '✓', text: builtWords(live.reduce((n, item) => n + item.acts, 0)) };
  const drafts = programmes.length - live.length;
  return { mark: '–', text: drafts ? plural(drafts, 'draft') : '' };
}

/** The horizons as the page numbers them, in the desk's order, and the programmes outside every open one. */
export function horizonList(data, stuck = stuckEntries(data)) {
  const byName = new Map(groupsOf(data).map((group) => [group.programme, programmeStanding(data, group, stuck)]));
  const open = (data.horizons?.open || []).map((horizon, index) => {
    const programmes = (horizon.programmes || []).map((name) => byName.get(name)).filter(Boolean);
    return { number: index + 1, slug: horizon.slug, title: horizon.title || horizon.slug, programmes };
  });
  const inOpen = new Set(open.flatMap((horizon) => horizon.programmes.map((item) => item.name)));
  const outside = [...byName.values()].filter((item) => !inOpen.has(item.name));
  if (outside.some((item) => !item.draft)) open.push({ number: open.length + 1, slug: null, title: 'No horizon', programmes: outside });
  return open;
}

const partsOf = (programmes) => programmes.filter((item) => !item.draft)
  .reduce((sum, item) => ({ done: sum.done + item.done, total: sum.total + item.total }), { done: 0, total: 0 });
const partsCell = ({ done, total }) => `${String(done).padStart(2)} of ${String(total).padEnd(2)}`;

/* --------------------------------------------------------------- first page */

/** `MC   runner on · 7 running · deployed 02:54 · codex 100% · claude 92%`; the providers, then the deploy, give way. */
function header(c, wide, data, now) {
  const runner = data.runner || {};
  const alive = Boolean(runner.process?.alive);
  const at = runner.production?.at;
  const today = at && at.slice(0, 10) === now.toISOString().slice(0, 10);
  const far = (runner.sessions || []).filter((session) => session.cloud).length;
  const facts = [
    { text: `runner ${alive ? 'on' : 'off'}`, tone: alive ? null : 'yellow' },
    { text: `${(runner.sessions || []).length} running${far ? `, ${far} in the cloud` : ''}` },
  ];
  const deploy = at ? { text: `deployed ${at.slice(today ? 11 : 5, 16).replace('T', ' ')}` } : { text: 'no deploy recorded' };
  const providers = (data.provider_use || []).map(({ provider, used }) => ({ text: `${provider} ${used == null ? '?' : `${used}%`}` }));
  const length = (parts) => 5 + parts.reduce((sum, part, i) => sum + width(part.text) + (i ? 3 : 0), 0);
  let parts = [...facts, deploy, ...providers];
  if (length(parts) > wide) parts = [...facts, deploy];
  if (length(parts) > wide) parts = facts;
  return `${c('MC', 'bold')}   ${parts.map((part) => (part.tone ? c(part.text, part.tone) : part.text)).join(' · ')}`;
}

/** A section's head and its rows: at most five, a `+n more` row included. */
function section(lines, c, wide, title, rows, { errors = [] } = {}) {
  const all = [...errors.map((text) => ({ error: text })), ...rows];
  if (!all.length) return lines.push(`${c(title.padEnd(HEAD), 'bold')}nothing`);
  lines.push(`${c(title.padEnd(HEAD), 'bold')}${rows.length ? `${rows.length} · d opens the desk` : ''}`.trimEnd());
  const shown = all.length > SECTION_ROWS ? all.slice(0, SECTION_ROWS - 1) : all;
  const labelWidth = Math.min(LABEL, Math.max(10, ...shown.map((row) => width(row.label || '') + 2)), Math.floor(wide / 2));
  for (const row of shown) {
    if (row.error) { lines.push(`  ${c(clip(one(row.error), wide - 2), 'red')}`); continue; }
    const tail = row.tail ? ` · ${row.tail}` : '';
    const label = pad(clip(row.label, labelWidth - 2), labelWidth);
    const text = clip(row.link ? row.text.replace(row.link, 'press to release') : row.text, Math.max(1, wide - 2 - labelWidth - width(tail)));
    // A terminal link stays whole even when the visible row is clipped.
    const shownText = row.link && c('x', 'blue') !== 'x' ? `\u001b]8;;${row.link}\u001b\\${text}\u001b]8;;\u001b\\` : text;
    lines.push(`  ${label}${shownText}${tail}`);
  }
  if (all.length > shown.length) lines.push(`  +${all.length - shown.length} more — d opens the desk`);
  return lines;
}

/** FOR YOU's rows: the legal texts as one, then the desk's waiting texts and acts and the desk acts that are due. */
function forYou(desk) {
  if (!desk || desk.error) return [];
  const legal = desk.legal_waiting || 0;
  const of = (reference) => String(reference ?? '').replace(/^[a-z-]+:/u, '').split('/')[0];
  return [
    ...(legal ? [{ label: 'legal', text: `${plural(legal, 'text')} to approve · mc legal` }] : []),
    ...(desk.texts || []).map((item) => ({ label: of(item.goal || item.reference), text: one(item.brief_line || item.text || 'a text waits') })),
    ...(desk.acts || []).map((item) => ({ label: of(item.reference), text: one(item.brief_line || 'an act waits'), link: item.release_url })),
    // The opening's line starts with the programme's name, which the label says already.
    ...(desk.follow_ups || []).map((item) => ({ label: item.programme, text: one(item.line).replace(`${item.programme} `, '') })),
  ];
}

/** The widths of the name and of what happens, in a numbered row of HORIZONS or of a horizon. */
function columns(wide, rows, { nameLeast = 8 } = {}) {
  // The number, the mark, the parts and the spaces between them.
  const room = wide - 23;
  const names = Math.min(TITLE, Math.max(nameLeast, ...rows.map((row) => width(row.name))));
  const nows = Math.max(0, ...rows.map((row) => width(row.now)));
  if (names + nows <= room) return { name: names, now: room - names };
  const now = Math.min(nows, Math.max(NOW_LEAST, room - names));
  return { name: Math.min(names, room - now), now };
}

/** `now` clipped to `room`: a programme's name loses its tail, the mark and the `+n` stay. */
function nowWords(c, { mark, tone, text, more = '' }, room) {
  const words = text ? clip(text, Math.max(1, room - 2 - width(more))) : '';
  return `${tone ? c(mark, tone) : mark}${words ? ` ${words}` : ''}${more}`;
}

const nowPlain = ({ mark, text, more = '' }) => `${mark}${text ? ` ${text}` : ''}${more}`;

const numbered = (number, mark, name, size, parts, rest) => `${String(number).padStart(4)}  ${mark} ${pad(clip(name, size), size)}   ${parts}    ${rest}`.trimEnd();

/** The first page: the header, FOR YOU, STUCK and HORIZONS. */
export function frontPage(c, wide, data, { now = new Date() } = {}) {
  const targets = new Map();
  const lines = [header(c, wide, data, now), ''];
  const desk = data.desk;
  section(lines, c, wide, 'FOR YOU', forYou(desk), { errors: desk?.error ? [`desk unreadable — ${desk.error}`] : [] });
  lines.push('');
  const stuck = stuckEntries(data, now);
  section(lines, c, wide, 'STUCK', stuck.map((entry) => ({
    label: entry.label, text: entry.text, tail: ageOf(entry.at == null ? null : Math.max(0, Math.floor((now.getTime() - entry.at) / 60000))),
  })));

  const horizons = data.horizons || {};
  lines.push('');
  const list = horizonList(data, stuck);
  if (!list.length && !horizons.error && !horizons.unreadable?.length) {
    lines.push(`${c('HORIZONS'.padEnd(HEAD), 'bold')}nothing`);
    return { lines, targets };
  }
  const ready = list.filter((item) => item.programmes.some((programme) => !programme.draft));
  const unready = list.filter((item) => !ready.includes(item));
  const rows = ready.map((item) => {
    const said = nowOf(item.programmes);
    return { item, said, name: item.title, now: nowPlain(said) };
  });
  const size = columns(wide, rows);
  // `parts done` stands over the figures, which begin where the name's column ends.
  lines.push(`${c('HORIZONS', 'bold')}${' '.repeat(Math.max(1, size.name + 10 - 'HORIZONS'.length))}${PARTS}   now`);
  if (horizons.error) lines.push(`  ${c(clip(one(`horizons unreadable — ${horizons.error}`), wide - 2), 'red')}`);
  if (horizons.unreadable?.length) {
    lines.push(`  ${c(clip(`${plural(horizons.unreadable.length, 'horizon record')} cannot be read: ${horizons.unreadable.join(', ')}`, wide - 2), 'red')}`);
  }
  for (const { item, said, name } of rows) {
    targets.set(item.number, { kind: 'horizon', slug: item.slug });
    const mark = item.programmes.some((programme) => programme.stuck.length) ? c('!', 'red') : ' ';
    lines.push(numbered(item.number, mark, name, size.name, partsCell(partsOf(item.programmes)), nowWords(c, said, size.now)));
  }
  if (unready.length) {
    lines.push('  No programme ready');
    const cell = Math.floor(wide / 2);
    for (let at = 0; at < unready.length; at += 2) {
      lines.push(unready.slice(at, at + 2).map((item) => {
        targets.set(item.number, { kind: 'horizon', slug: item.slug });
        const mark = item.programmes.some((programme) => programme.stuck.length) ? c('!', 'red') : ' ';
        return pad(`${String(item.number).padStart(4)}  ${mark} ${clip(item.title, cell - 10)}`, cell);
      }).join('').trimEnd());
    }
  }
  return { lines, targets };
}

/* ------------------------------------------------------------- one horizon */

/** What a programme's row in its horizon does or waits for, and where the row sorts. */
function rowOf(item) {
  if (item.stuck.length) return { rank: 0, mark: '!', tone: 'red', text: item.stuck[0].text };
  if (item.working) {
    const session = item.atWork[0] || item.group.sessions[0];
    const goal = item.group.goals?.find((entry) => sessionGoal(session) === `${item.name}/${entry.name}`);
    const age = session.elapsed_seconds ?? session.age_seconds;
    const what = `${session.kind || session.verb || 'session'}${age == null ? '' : `, ${Math.floor(age / 60)} min`}`;
    return { rank: 1, mark: '●', tone: 'green', text: goal?.phase == null ? what : `part ${goal.phase} · ${what}` };
  }
  if (item.next) return { rank: 2, mark: '○', text: item.next.phase == null ? 'next' : `part ${item.next.phase} · next` };
  if (item.built) return { rank: 4, mark: '✓', text: builtWords(item.acts) };
  return { rank: 3, mark: '○', text: item.waiting ? `waits for ${item.waiting}` : item.held ? 'held' : 'nothing to take' };
}

/** One horizon opened: a row per programme — stuck, running, next, waiting, built — and its drafts. */
export function horizonView(c, wide, data, slug, { now = new Date() } = {}) {
  const targets = new Map();
  const horizon = horizonList(data, stuckEntries(data, now)).find((item) => item.slug === slug);
  if (!horizon) return { lines: ['  This horizon is not open any more.'], targets };
  const parts = partsOf(horizon.programmes);
  const figure = `${parts.done} of ${parts.total}`;
  const lead = slug === null ? '' : `${horizon.number}  `;
  const title = clip(horizon.title, Math.max(1, wide - width(lead) - width(figure) - 3));
  const lines = [`${c(`${lead}${title}`, 'bold')}${' '.repeat(Math.max(3, wide - width(lead) - width(title) - width(figure)))}${figure}`, ''];
  if (!horizon.programmes.length) lines.push('  No programme yet.');
  // A draft with something stuck gets a row of its own: the `!` on the first page has to be somewhere to see.
  const drafted = (item) => item.draft && !item.stuck.length;
  const rows = horizon.programmes.filter((item) => !drafted(item))
    .map((item) => ({ item, ...rowOf(item) }))
    .sort((a, b) => a.rank - b.rank || byPriority(a.item, b.item));
  const size = columns(wide, rows.map((row) => ({ name: row.item.name, now: row.text })), { nameLeast: 28 });
  rows.forEach(({ item, mark, tone, text }, index) => {
    targets.set(index + 1, { kind: 'programme', name: item.name });
    lines.push(numbered(index + 1, tone ? c(mark, tone) : mark, item.name, size.name, partsCell(item), clip(text, size.now)));
  });
  const drafts = horizon.programmes.filter(drafted).map((item) => item.name).sort();
  if (drafts.length) {
    let row = '      – drafts:';
    for (const [index, name] of drafts.entries()) {
      const word = `${index ? '· ' : ''}${name}`;
      if (width(row) + 1 + width(word) > wide && !row.endsWith(':')) { lines.push(row); row = `        ${word}`; }
      else row += ` ${word}`;
    }
    lines.push(row);
  }
  return { lines, targets };
}
