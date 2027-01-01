/** Read-only evidence about a goal's build dispatches from existing runner logs. */
import { join } from 'node:path';
import { fileLines } from './file-lines.js';
import { readTextOrNull } from './goals.js';
import { agyInit } from './run-plan.js';
import { runsKind } from './session-kind.js';

const BUILD_KINDS = new Map([
  ['build', runsKind({ kind: 'build', variant: 'goal' })],
  ['repair', runsKind({ kind: 'repair' })],
]);

/** Only a tool's own start event supplies its session identity. */
export function toolStartIds(text) {
  const ids = new Set();
  for (const line of String(text ?? '').split('\n')) {
    try {
      const event = JSON.parse(line);
      if (event?.type === 'thread.started' && typeof event.thread_id === 'string' && event.thread_id) ids.add(event.thread_id);
      if (event?.type === 'system' && event.subtype === 'init' && typeof event.session_id === 'string' && event.session_id) ids.add(event.session_id);
      const conversation = agyInit(event)?.conversation_id;
      if (typeof conversation === 'string' && conversation) ids.add(conversation);
    } catch { /* Incomplete or non-JSON output is not a start event. */ }
  }
  return [...ids];
}

export function hasToolStart(text) { return toolStartIds(text).length > 0; }

/**
 * The runner's records, read and parsed once: every dispatch announcement, the
 * completed runs by goal, and the names of the log files. The logs hold every
 * goal's history, so a command that asks about many goals reads them once and
 * passes the same records to each `buildDispatches`.
 */
export function dispatchRecords({ root, read, list }) {
  const dir = join(root, 'runner', 'log');
  const announcements = [];
  for (const name of ['runner.log.1', 'runner.log']) {
    // Line by line from disk: these are the runner's whole history. A caller's own reader is asked for the text.
    const path = join(dir, name);
    for (const line of read === readTextOrNull ? fileLines(path) : (read(path) ?? '').split('\n')) {
      if (!line.includes(' starting (')) continue;
      // A copy: a slice of a chunk would keep the whole chunk in memory.
      const kept = Buffer.from(line).toString();
      const match = kept.match(/^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ)\s+goal:([a-z0-9-]+)\/([a-z0-9-]+): (build|repair|review|plan|draft|mend) starting \(/u);
      if (match) announcements.push({ at: match[1], programme: match[2], goal: match[3], kind: match[4], line: kept });
    }
  }
  const rows = String(read(join(dir, 'runs.tsv')) ?? '').trim().split('\n').map((line) => line.split('\t'));
  const header = rows.shift() ?? [];
  const runs = Map.groupBy(rows.map((cells) => Object.fromEntries(header.map((key, i) => [key, cells[i]])))
    .filter((row) => row.seconds !== '' && row.seconds !== '-' && Number.isFinite(Number(row.seconds)) && Number.isFinite(Date.parse(row.ts))), (row) => row.name);
  return { dir, announcements, runs, names: list?.(dir) ?? [] };
}

/**
 * An announcement alone is not a tool boundary. Completed runs identify their
 * goal and tool session; a trace identifies the same session in its start event.
 * Match all three, and refuse ambiguous or missing records. The timestamp in a
 * trace stem is sampled before the announcement, not necessarily within one
 * second of it. The flattened stem alone never identifies a goal.
 */
export function buildDispatches({ root, programme, goal, read, list, records = dispatchRecords({ root, read, list }) }) {
  const { dir, announcements } = records;
  const runs = records.runs.get(`goal:${programme}/${goal}`) ?? [];
  const files = records.names.filter((name) => name.startsWith(`goal-${programme}-${goal}-`) && name.endsWith('.jsonl'));
  return announcements.filter((item) => item.programme === programme && item.goal === goal && BUILD_KINDS.has(item.kind)).map((item) => {
    // Runner durations are rounded and timestamps have second precision.
    const matchesRun = (row, pick) => row.kind === BUILD_KINDS.get(pick.kind)
      && Math.abs(Date.parse(row.ts) - Number(row.seconds) * 1000 - Date.parse(pick.at)) <= 2000;
    const matching = runs.filter((row) => matchesRun(row, item));
    const matches = matching.filter((row) => row.session && row.session !== '-').flatMap((row) => files.filter((name) => toolStartIds(read(join(dir, name))).includes(row.session)).map((name) => ({ row, name })));
    const trace = matching.length === 1 && matches.length === 1 && announcements.filter((other) => other.programme === programme && other.goal === goal && matchesRun(matches[0].row, other)).length === 1 ? join(dir, matches[0].name) : null;
    // A credits wrapper's own diagnostic is pre-spawn. Without a session ID,
    // require the exact timestamped stem and reject every recorded collision;
    // a missing or delayed stem is deliberately not proof of refusal.
    const stamp = item.at.replace(/[-:]/gu, '');
    const stem = `goal-${programme}-${goal}-${stamp}`;
    const collisions = announcements.filter((other) => `goal-${other.programme}-${other.goal}-${other.at.replace(/[-:]/gu, '')}` === stem);
    const stderr = String(read(join(dir, `${stem}.json.err`)) ?? '');
    const refused = !trace && matching.length === 1 && matching[0].exit === '1' && (!matching[0].session || matching[0].session === '-') && collisions.length === 1 && item.line.includes(' · on credits (') && !hasToolStart(read(join(dir, `${stem}.jsonl`))) && /^mc: (?:codex|claude) API (?:is off \(mc run --billing (?:codex|claude) on\)|reserve unavailable \([^\n]*\))$/mu.test(stderr);
    return { at: item.at, kind: item.kind, trace, start: trace ? 'started' : refused ? 'refused' : 'unknown' };
  });
}
