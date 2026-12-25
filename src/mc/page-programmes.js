/**
 * One programme opened (docs/technical/mc-ui.md, The overview): its name and how far it has come, its aim, one row per
 * part in order, the sessions and pull requests on no part, and the desk acts under LATER. Finished parts share one row.
 * A part's number opens its goal, which is where its criteria, log, name, repositories and holds are read.
 *
 * Drawn from `data` alone — what `mc --json` prints. Returns `{ lines, targets }`, as page-front.js's frames do.
 */
import { sessionGoal } from './page-activity.js';
import { numberedWords, programmeStanding, stuckEntries, unfinishedParts, waitsForAct, archiveWhy } from './page-front.js';
import { duration, kindTone, prTone, stateTone } from './page-grid.js';
import { mergeFailureSummary } from './merge-red.js';
import { clip, pad, width } from './status-render.js';

const FINISHED = ['done', 'dropped'];
/** `   1  ● ` */
const PREFIX = 8;
const GAP = 3;
/** What a title keeps before the words beside it move to a row of their own. */
const TITLE_LEAST = 24;
/** The rows a reason and an aim take at most. */
const WRAP_ROWS = 2;

const finished = (goal) => FINISHED.includes(goal.stage);
const one = (text) => String(text ?? '').replace(/\s+/gu, ' ').trim();
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** `text` in rows of `room` columns, at most `most`; the last one says with `…` that there is more. */
function wrap(text, room, most = Infinity) {
  const rows = [];
  let rest = one(text);
  while (width(rest) > room && rows.length < most - 1) {
    const space = rest.lastIndexOf(' ', room);
    const end = space > 0 ? space : room;
    rows.push(rest.slice(0, end));
    rest = rest.slice(end).trimStart();
  }
  if (rest) rows.push(clip(rest, room));
  return rows;
}

/** A piece of the words beside a title: its plain text, to measure, and the same painted. */
const words = (c, text, ...styles) => ({ text, painted: styles.length ? c(text, ...styles) : text });

/** `memoro#17269 open` */
function prWords(c, pr) {
  const ref = `${pr.repo || 'unknown'}#${pr.number}`;
  const state = pr.merge_red ? 'red' : pr.merging === 'landing' ? 'landing' : pr.merging === 'queued' ? 'queued' : pr.draft ? 'draft' : 'open';
  const label = state === 'landing' ? 'merging' : state === 'queued' ? 'in queue' : state;
  return { text: `${ref} ${label}`, painted: `${c(ref, ...prTone([pr]))} ${c(label, ...stateTone(state))}` };
}

const joined = (c, pieces) => ({ text: pieces.map((item) => item.text).join(' · '), painted: pieces.map((item) => item.painted).join(c(' · ', 'grey')) });

/** The pieces on as few rows of `room` columns as hold them; a piece longer than a row wraps and is never cut. */
function packed(c, pieces, room) {
  const rows = [];
  let held = [];
  const close = () => { if (held.length) rows.push(joined(c, held).painted); held = []; };
  for (const item of pieces) {
    if (width(item.text) > room) {
      close();
      rows.push(...wrap(item.text, room).map((row) => c(row, 'grey')));
    } else {
      if (held.length && width(joined(c, [...held, item]).text) > room) close();
      held.push(item);
    }
  }
  close();
  return rows;
}

/** `build · 93 min · claude sonnet`, the clock yellow past its first check-in, and `credits` when the lane is on them. */
function sessionWords(c, session) {
  const kind = one(session.kind || session.verb || 'session');
  const late = session.check_ins > 0 || (session.check_in_seconds && session.elapsed_seconds >= session.check_in_seconds);
  const running = [session.tool, session.model].filter(Boolean).join(' ');
  return joined(c, [
    words(c, kind, ...kindTone(kind)),
    words(c, session.progress || duration(session.elapsed_seconds ?? session.age_seconds), ...(late ? ['yellow'] : [])),
    ...(running ? [words(c, running, 'grey')] : []),
    ...(session.billing === 'credits' ? [words(c, 'credits', 'grey')] : []),
  ]);
}

/** What a waiting part waits for, as the record states it: `after 3, 4`, `after own-mail-address parts 6, 7`. */
function waitsWords(c, group, phase) {
  const uncut = (group.uncut_parts || []).map((part) => part.number);
  // A phase's state is read from the goals there are: a part with no goal yet is waited for all the same.
  if (!phase || (phase.state !== 'waiting' && !phase.after?.some((number) => uncut.includes(number)))) return [];
  // A programme whose parts run in sequence states nothing: a part waits for the one that is open.
  if (phase.after === undefined) return group.current_phase == null ? [] : [words(c, `after ${group.current_phase}`, 'grey')];
  const open = unfinishedParts(group);
  const own = phase.after.filter((number) => open.has(number));
  const outside = new Map();
  for (const ref of phase.outside || []) {
    const [programme, part] = ref.split('#');
    if (!outside.has(programme)) outside.set(programme, []);
    if (part !== undefined) outside.get(programme).push(Number(part));
  }
  return [
    ...(own.length ? [words(c, `after ${own.join(', ')}`, 'grey')] : []),
    ...[...outside].map(([programme, parts]) => words(c, `after ${programme}${parts.length ? ` part${parts.length === 1 ? '' : 's'} ${parts.join(', ')}` : ''}`, 'grey')),
  ];
}

/** Why a goal does not move without someone, or null: what STUCK says of it, or that it waits on Martin. */
function stuckWhy(goal, entry) {
  if (goal.hold) return null;
  // Nothing takes a goal at `Martin`, whether his question is ready or the desk still prepares it.
  const waitsOnMartin = !finished(goal) && goal.status === 'Martin';
  if (!entry && !waitsOnMartin && !goal.problems?.length) return null;
  if (goal.problems?.length) return `is malformed — ${goal.problems[0]}`;
  if (entry?.why) return entry.why;
  // Its first line: what follows names the files a review left.
  const said = String(goal.question || goal.last?.comment || goal.last?.done || '').trim().split('\n', 1)[0];
  if (goal.stage === 'merge' && goal.status === 'blocked') return mergeFailureSummary(said);
  return said || (goal.status === 'Martin' ? 'waits on Martin' : goal.status === 'blocked' ? 'blocked' : 'waits for the desk');
}

/** `1–6`, `1–3, 5` */
function ranges(numbers) {
  const runs = [];
  for (const number of numbers) {
    const run = runs.at(-1);
    if (run && number === run[1] + 1) run[1] = number;
    else runs.push([number, number]);
  }
  return runs.map(([from, to]) => (from === to ? `${from}` : `${from}–${to}`)).join(', ');
}

/** What an act waits for: `due`, `after part 5 is deployed`, `14 days after act 2`, `on 2026-12-30`, `after the build`. */
function whenWords(act, due) {
  if (due) return 'due';
  if (act.again) return `on ${act.again}`;
  const days = act.days ? `${plural(act.days, 'day')} ` : '';
  const after = act.after || [];
  if (!after.length) return `${days}after the build`;
  const numbers = (prefix) => after.filter((value) => value.startsWith(prefix)).map((value) => Number(value.slice(prefix.length))).sort((a, b) => a - b);
  const parts = numbers('deploy:part-');
  const acts = numbers('act:');
  const dates = after.filter((value) => /^\d{4}-\d{2}-\d{2}$/u.test(value)).sort();
  if (dates.length === after.length && !days) return `on ${dates.at(-1)}`;
  const things = [
    after.includes('deploy') && 'the deploy',
    parts.length && `${numberedWords('part', parts)}${days ? '' : parts.length === 1 ? ' is deployed' : ' are deployed'}`,
    acts.length && numberedWords('act', acts),
    ...dates,
  ].filter(Boolean);
  return `${days}after ${things.join(' and ')}`;
}

/** The heading: the name, the figure at the right edge, the aim under them and what is wrong with the programme. */
function heading(c, wide, group, standing, numbers) {
  const written = group.draft_parts?.length || numbers.length;
  // An archive that is due says so here; one that needs someone is a row of its own, below. While parts are still
  // being built an open desk act holds nothing back, and it stands under LATER.
  const attention = group.archive?.status === 'attention';
  const archive = attention ? standing.built && waitsForAct(group.programme, group.archive.reason) && 'archive waits for a desk act'
    : group.archive?.status === 'pending' && 'archive pending';
  const figure = joined(c, [
    ...(standing.draft
      ? [words(c, 'draft'), words(c, written ? `${plural(written, 'part')} written` : 'no parts yet')]
      : [
        ...(standing.total ? [words(c, `${standing.done} of ${standing.total}`)] : []),
        ...(group.priority ? [words(c, `priority ${group.priority}`)] : []),
      ]),
    ...(archive ? [words(c, archive, 'grey')] : []),
  ]);
  const name = clip(group.programme, wide);
  const lines = width(name) + GAP + width(figure.text) <= wide
    ? [`${c(name, 'bold')}${figure.text ? `${' '.repeat(wide - width(name) - width(figure.text))}${figure.painted}` : ''}`]
    : [c(name, 'bold'), ...packed(c, [figure], wide - 2).map((row) => `  ${row}`)];
  if (group.aim) lines.push(...wrap(group.aim, wide, WRAP_ROWS));
  const wrong = [
    group.record_invalid && 'its record cannot be read',
    attention && !waitsForAct(group.programme, group.archive.reason) && `not archived — ${archiveWhy(group.programme, group.archive.reason) || 'see the desk'}`,
  ].filter(Boolean);
  for (const reason of wrong) wrap(reason, wide - 2, WRAP_ROWS).forEach((row, index) => lines.push(`${index ? ' ' : c('!', 'red')} ${c(row, 'red')}`));
  return lines;
}

/**
 * The rows of the parts, in order: `{ number, goal, mark, tone, title, beside, sessions, why }`. A part with no goal yet
 * is unfinished and is its README's heading: with its number in an order that is ready, since other parts say they
 * wait for it, and without one in a draft. Any other part no goal of the tree is unfinished or stuck in is finished,
 * and is named in the one row they share.
 */
function partRows(c, group, standing, { numbers, sessionsOf, stuckOf }) {
  const rows = [];
  const done = [];
  const shown = new Set();
  // The last goal stands in a part added since until the cut moves it: it is drawn where it goes.
  const moved = new Map((group.uncut_parts || []).filter((part) => part.goal).map((part) => [part.goal, part]));
  const goalsIn = (number) => (group.goals || []).filter((goal) => (moved.get(goal.name)?.number ?? goal.phase) === number);
  const uncut = new Map([
    ...(group.draft_parts || []).filter((part) => !goalsIn(part.number).length),
    ...(group.uncut_parts || []).filter((part) => !part.goal),
  ].map((part) => [part.number, part]));
  const all = [...new Set([...numbers, ...uncut.keys(), ...[...moved.values()].map((part) => part.number)])].sort((a, b) => a - b);
  const phases = new Map((group.phases || []).map((phase) => [phase.number, phase]));
  const waitsOf = (part) => waitsWords(c, group, { state: 'waiting', after: part.after, outside: part.outside });
  for (const number of all) {
    const part = uncut.get(number);
    const goals = goalsIn(number);
    const mine = goals.filter((goal) => !finished(goal) || stuckOf(goal));
    if (part) rows.push({ number: standing.draft || mine.length ? null : number, mark: '○', title: part.name, beside: standing.draft ? [] : waitsOf(part) });
    if (!mine.length) {
      if (!part && (goals.length || !standing.draft)) done.push(number);
      continue;
    }
    for (const [index, goal] of mine.entries()) {
      shown.add(goal);
      const sessions = sessionsOf(goal);
      const why = stuckOf(goal);
      const running = goal.running || sessions.length > 0;
      rows.push({
        number: index ? null : number,
        goal,
        mark: why ? '!' : running ? '●' : '○',
        tone: why ? 'red' : running ? 'green' : null,
        title: goal.title || goal.name,
        beside: [
          ...(goal.hold ? [words(c, `held by ${goal.hold.by ?? '—'}`, 'grey')] : []),
          ...(moved.get(goal.name)?.after ? waitsOf(moved.get(goal.name)) : waitsWords(c, group, phases.get(goal.phase))),
          ...(goal.prs || []).map((pr) => prWords(c, pr)),
        ],
        sessions,
        why,
      });
    }
  }
  return { rows, done, shown };
}

/** The part rows drawn: what stands beside a title begins in one column, and moves under it when it does not fit. */
function drawParts(c, wide, rows, targets) {
  const room = wide - PREFIX;
  const besideMost = room - GAP - TITLE_LEAST;
  const besides = rows.map((row) => (row.beside.length ? width(joined(c, row.beside).text) : 0));
  const longest = Math.max(0, ...rows.map((row) => width(row.title)));
  const titleRoom = Math.min(longest, room - GAP - Math.max(0, ...besides.filter((size) => size <= besideMost)));
  const lines = [];
  const under = (text) => `${' '.repeat(PREFIX)}${text}`;
  for (const row of rows) {
    if (row.number !== null) targets.set(row.number, row.goal ? { kind: 'goal', programme: row.goal.programme, name: row.goal.name } : { kind: 'uncut' });
    const head = `${String(row.number ?? '').padStart(4)}  ${row.tone ? c(row.mark, row.tone) : row.mark} `;
    let beside = row.beside;
    let sessions = (row.sessions || []).map((session) => sessionWords(c, session));
    // The session stands on the title's own row when that row has the room and nothing else beside it.
    if (!beside.length && sessions.length && width(row.title) <= titleRoom && titleRoom + GAP + width(sessions[0].text) <= room) {
      beside = [sessions[0]];
      sessions = sessions.slice(1);
    }
    const fits = beside.length && width(joined(c, beside).text) <= room - GAP - titleRoom;
    if (fits) lines.push(`${head}${pad(clip(row.title, titleRoom), titleRoom)}${' '.repeat(GAP)}${joined(c, beside).painted}`);
    else {
      lines.push(`${head}${clip(row.title, room)}`);
      lines.push(...packed(c, beside, room).map(under));
    }
    for (const session of sessions) lines.push(...packed(c, [session], room).map(under));
    if (row.why) lines.push(...wrap(row.why, room, WRAP_ROWS).map((text) => under(c(text, 'red'))));
  }
  return lines;
}

/** The sessions, pull requests and unreadable goals of the programme that no part row carries. */
function loose(c, wide, group, { shown, runnerSessions, stuckOf }) {
  const lines = [];
  const goals = group.goals || [];
  const carried = new Set([...shown].map((goal) => `${group.programme}/${goal.name}`));
  const room = wide - PREFIX;
  const push = (mark, text) => lines.push(`      ${mark} ${text}`);
  const under = (text) => lines.push(`${' '.repeat(PREFIX)}${text}`);
  // A goal with no part number has no row above: it is named, for `mc goal show` to be asked about.
  const unnumbered = goals.filter((goal) => goal.phase == null && !shown.has(goal));
  for (const goal of unnumbered) {
    const why = stuckOf(goal);
    push(why ? c('!', 'red') : '○', clip(goal.title || goal.name, room));
    packed(c, (goal.prs || []).map((pr) => prWords(c, pr)), room).forEach(under);
    if (why) wrap(why, room, WRAP_ROWS).forEach((row) => under(c(row, 'red')));
  }
  const others = [
    ...(group.sessions || []).map((session) => ({ session })),
    // A session is the programme's by its owner: a desk item's decision session has no goal to stand on.
    ...runnerSessions.filter((session) => (session.owner?.name ?? sessionGoal(session).split('/')[0]) === group.programme && !carried.has(sessionGoal(session)))
      .map((session) => ({ session, goal: goals.find((goal) => sessionGoal(session) === `${group.programme}/${goal.name}`) })),
  ];
  for (const { session, goal } of others) {
    const of = goal?.phase != null ? `part ${goal.phase}` : sessionGoal(session).split('/')[1];
    packed(c, [sessionWords(c, session), ...(of ? [words(c, of, 'grey')] : [])], room).forEach((row, index) => (index ? under(row) : push(c('●', 'green'), row)));
  }
  const prs = [
    ...(group.prs || []).map((pr) => ({ pr })),
    ...goals.filter((goal) => !shown.has(goal) && !unnumbered.includes(goal)).flatMap((goal) => (goal.prs || []).map((pr) => ({ pr, goal }))),
  ];
  for (const { pr, goal } of prs) {
    const ref = prWords(c, pr);
    const title = [goal?.phase != null && `part ${goal.phase}`, pr.title || pr.branch].filter(Boolean).join(', ');
    const left = room - width(ref.text) - 3;
    push(' ', `${ref.painted}${title && left > 1 ? ` · ${clip(title, left)}` : ''}`);
  }
  return lines;
}

/** `LATER, the desk's`: one row per open act, with what it waits for. */
function later(c, wide, group, followUps) {
  const acts = group.open_acts || [];
  if (!acts.length) return [];
  const due = new Set(followUps.filter((item) => item.programme === group.programme).map((item) => item.act));
  const rows = acts.map((act) => ({ label: `act ${act.n}`, when: whenWords(act, due.has(act.n)), text: one(act.text) }));
  const label = Math.max(...rows.map((row) => width(row.label)));
  const when = Math.min(Math.max(...rows.map((row) => width(row.when))), wide - 5 - label);
  const room = wide - 3 - label - 2 - when - GAP;
  return ['', c('LATER, the desk\'s', 'bold'), ...rows.flatMap((row) => {
    const head = `   ${pad(row.label, label)}  `;
    if (room >= TITLE_LEAST && width(row.when) <= when) return [`${head}${pad(row.when, when)}${' '.repeat(GAP)}${clip(row.text, room)}`.trimEnd()];
    const indent = ' '.repeat(width(head));
    return [...wrap(row.when, wide - width(head)).map((text, index) => `${index ? indent : head}${text}`), `${indent}${clip(row.text, wide - width(head))}`];
  })];
}

/** One programme alone: each part's number shows its goal. */
export function programmeView(c, wide, data, name, { now = new Date() } = {}) {
  const targets = new Map();
  const group = (data.programmes?.programmes || []).find((item) => item.programme === name);
  if (!group) return { lines: [`  ${name} is not among the programmes any more.`], targets };
  const entries = stuckEntries(data, now);
  const standing = programmeStanding(data, group, entries);
  const entryOf = new Map(standing.stuck.filter((entry) => entry.goal).map((entry) => [entry.goal, entry]));
  const stuckOf = (goal) => stuckWhy(goal, entryOf.get(goal.name));
  const runnerSessions = data.runner?.sessions || [];
  const sessionsOf = (goal) => runnerSessions.filter((session) => sessionGoal(session) === `${group.programme}/${goal.name}`);
  const numbers = group.part_numbers ?? (group.phases || []).map((phase) => phase.number).filter((number) => number != null);
  const { rows, done, shown } = partRows(c, group, standing, { numbers, sessionsOf, stuckOf });
  const parts = [
    ...(done.length ? wrap(`part${done.length === 1 ? '' : 's'} ${ranges(done)} done`, wide - 5)
      .map((text, index) => `   ${index ? ' ' : c('✓', 'green')} ${text}`) : []),
    ...drawParts(c, wide, rows, targets),
  ];
  const others = loose(c, wide, group, { shown, runnerSessions, stuckOf });
  return {
    lines: [
      ...heading(c, wide, group, standing, numbers),
      ...(parts.length ? ['', ...parts] : []),
      ...(others.length ? ['', ...others] : []),
      ...later(c, wide, group, data.desk?.follow_ups || []),
    ],
    targets,
  };
}
