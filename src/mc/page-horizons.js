/** A programme's heading and the figures under it, for its own view. */
import { attentionGoals, waitsForAct } from './page-programmes.js';
import { sessionGoal } from './page-activity.js';

const FINISHED = ['done', 'dropped'];

const finished = (goal) => FINISHED.includes(goal.stage);

/** The runner's sessions at work on a programme's goals: `<programme>/<goal>` is their identity. */
const onGoals = (group, sessions) => sessions.filter((session) => sessionGoal(session).startsWith(`${group.programme}/`));

/**
 * What a programme row says, from the group alone. `sessions` are the runner's. Exported for the tests that hold
 * the row to the data.
 */
export function programmeFacts(group, sessions = []) {
  const goals = group.goals || [];
  const unfinished = goals.filter((goal) => !finished(goal) && !goal.problems?.length);
  const stages = new Map();
  for (const goal of unfinished) stages.set(goal.stage || '—', (stages.get(goal.stage || '—') || 0) + 1);
  const phases = goals.map((goal) => goal.phase).filter((phase) => Number.isInteger(phase));
  const attention = attentionGoals(group, sessions).length;
  const prs = (group.prs?.length || 0) + goals.reduce((sum, goal) => sum + (goal.prs?.length || 0), 0);
  const kinds = new Map();
  const mark = (kind, n = 1) => { if (n) kinds.set(kind, (kinds.get(kind) || 0) + n); };
  for (const session of group.sessions || []) mark(session.kind || 'programme');
  for (const session of onGoals(group, sessions)) mark(session.kind || 'build');
  const sessionCount = [...kinds.values()].reduce((sum, n) => sum + n, 0);
  return {
    stages: [...stages].sort(([a], [b]) => a.localeCompare(b)),
    unfinished: unfinished.length,
    done: group.finished ?? goals.filter(finished).length,
    current: group.current_phase ?? null,
    last: phases.length ? Math.max(...phases) : null,
    prs,
    marks: [...kinds].sort(([a], [b]) => a.localeCompare(b)).map(([kind, count]) => ({ kind, count })),
    sessions: sessionCount,
    martin: unfinished.filter((goal) => goal.status === 'Martin').length,
    blocked: unfinished.filter((goal) => goal.status === 'blocked').length,
    attention,
    // Something under way: an unfinished goal, a session, an open pull request or an item that needs a person's eye.
    underway: group.record_state === 'draft' || unfinished.length > 0 || sessionCount > 0 || prs > 0 || attention > 0,
  };
}

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * The fallback horizon reference for a programme in Other: `no horizon`, an
 * invalid record, or the slug and its state. A page without horizon data says nothing.
 */
function horizonWords(data, group) {
  if (!data.horizons) return '';
  if (group.record_invalid) return 'horizon unknown';
  if (!group.horizon) return 'no horizon';
  const state = group.horizon_state === 'not held' && (data.horizons.error || data.horizons.unreadable?.includes(group.horizon))
    ? 'unreadable' : group.horizon_state;
  return `horizon ${group.horizon}${state ? ` (${state})` : ''}`;
}

const separator = (part, index) => part.sep ?? (index ? ' · ' : '');

/** Wrap the unpainted heading, keeping the style of each portion of a continuation row. */
function headingLines(c, wide, parts) {
  const lines = [];
  let text = '';
  const spans = parts.map((part, index) => {
    text += separator(part, index);
    const from = text.length;
    text += part.text;
    return { from, to: text.length, styles: part.styles };
  });
  for (let start = 0; start < text.length;) {
    while (text[start] === ' ') start += 1;
    const indent = lines.length ? 2 : 0;
    const room = wide - indent;
    const cut = text.length - start <= room ? text.length : text.lastIndexOf(' ', start + room);
    const end = cut > start ? cut : start + room;
    let row = ' '.repeat(indent);
    let at = start;
    for (const span of spans) {
      const from = Math.max(at, span.from);
      const to = Math.min(end, span.to);
      if (to <= from) continue;
      if (from > at) row += c(text.slice(at, from), 'grey');
      row += c(text.slice(from, to), ...span.styles);
      at = to;
    }
    lines.push(row + text.slice(at, end).trimEnd());
    start = end;
  }
  return lines;
}

/**
 * A programme's heading: name, fallback horizon in Other, phase or
 * record state when applicable, goal count and nonzero figures.
 */
export function programmeHeading(c, wide, data, group, facts) {
  const phase = group.record_state === 'draft' ? 'draft' : facts.unfinished && facts.current != null ? `phase ${facts.current}${facts.last != null ? ` of ${facts.last}` : ''}` : group.record_state === 'ready' ? 'ready' : '';
  const goals = group.goals?.length || 0;
  const rest = [
    phase && { text: phase, styles: ['grey'] },
    { text: plural(goals, 'goal'), styles: ['grey'] },
    group.archive?.status && (group.archive.status === 'pending' ? { text: 'archive pending', styles: ['grey'] }
      : waitsForAct(group.programme, group.archive.reason) ? { text: 'archive waits for a desk act', styles: ['grey'] }
        : { text: 'archive needs attention', styles: ['red'] }),
    group.priority && { text: `priority ${group.priority}`, styles: ['grey'] },
    facts.done && { text: `${facts.done} finished in tree`, styles: ['grey'] },
  ].filter(Boolean);
  const open = data.horizons?.open?.find((horizon) => horizon.programmes?.includes(group.programme));
  const horizon = open ? '' : horizonWords(data, group);
  const parts = [];
  const warning = { text: 'record invalid', styles: ['red'] };
  const warningAfterHorizon = group.record_invalid && data.horizons && !open;
  if (horizon) {
    parts.push({ text: horizon, styles: ['grey'] });
    if (warningAfterHorizon) parts.push(warning);
  }
  parts.push(...rest);
  if (group.record_invalid && !warningAfterHorizon) parts.push(warning);
  return headingLines(c, wide, [{ text: group.programme, styles: ['bold'] }, { ...parts[0], sep: '  ' }, ...parts.slice(1)]);
}
