/**
 * The page's DESK section: what waits for Martin, what was decided without him, what is not ready and what the
 * desk costs today. `readPageDesk` is the section's data (`desk` in `mc --json`), `deskLines` draws it from that
 * data alone (docs/technical/mc-ui.md, The sections).
 *
 * It reads and nothing else: the item store as the last sync left it, each waiting item's brief.md, runs.tsv and the
 * ceiling, last-open.json and the jev ledger. It runs no sync, takes no lock and writes no file, so drawing the page
 * never changes what the desk holds and never waits on the runner. The figures come from the functions the desk's
 * own opening is built from (desk-opening.js); the changes, the horizons and the archive, which cost half a second,
 * are not read.
 */
import { join } from 'node:path';

import { programsHome } from './paths.js';
import { itemDirectory, listDeskItems, REPAIR_STOP_KIND } from './desk-items.js';
import { listCases, waitsForDesk } from './legal-case.js';
import { readDeskText } from './desk-budget.js';
import { dueFollowUps } from './follow-ups.js';
import {
  costReading, ledgerAsks, openingActs, openingDecided, openingNotReady, openingSince, openingStuck, openingTexts, openingUntested, readLastOpen,
} from './desk-opening.js';
import { programsGoals } from './goals.js';
import { detail, panelEnd, panelHeading } from './page-operations.js';


const LAST_OPEN_INVALID = 'last-open.json is not valid — mc martin opens again once it is corrected or removed';

/** The first non-empty line of a brief with its leading `#` marks removed; null when there is no brief, '' when it is empty. */
export function briefLineOf(brief) {
  if (brief == null) return null;
  const line = String(brief).split(/\r?\n/u).map((text) => text.trim()).find(Boolean);
  return line === undefined ? '' : line.replace(/^#+\s*/u, '');
}

const waitedMinutes = (sourceAt, now) => {
  const at = Date.parse(sourceAt);
  return Number.isFinite(at) ? Math.max(0, Math.floor((now.getTime() - at) / 60000)) : null;
};

const row = (item, now) => ({
  id: item.id, kind: item.kind, reference: item.reference, sort: item.sort, source_at: item.source_at,
  waited_minutes: waitedMinutes(item.source_at, now), blocks: item.blocks, ...(item.blocks_stated ? { blocks_stated: true } : {}),
});

/**
 * The page's desk. Never throws: a file that cannot be read is an `error` in the part it belongs to, and a failure
 * of the whole read is the top-level `error` with the rest empty. `now` is a Date.
 */
export function readPageDesk({ env = process.env, home = programsHome(env), now = new Date(), read = readDeskText } = {}) {
  const empty = (error) => ({
    since: null, last_opened: null, waiting: 0, texts: [], acts: [], follow_ups: [], untested: [], stuck_items: [], legal_waiting: 0,
    decided: { since: null, asks: null, against: null, closed_for_you: null, unreadable_lines: 0, error: null },
    not_ready: { count: 0, oldest_age_hours: null, failed: 0, stuck: 0 },
    cost: { day: now.toISOString().slice(0, 10), today: null, ceiling: null, error: null },
    error,
  });
  try {
    let last = null, lastError = null;
    try { last = readLastOpen({ env, read }); } catch (error) { lastError = error.code ? `last-open.json unreadable — ${error.message}` : LAST_OPEN_INVALID; }
    const since = lastError ? null : openingSince({ env, last });
    const items = listDeskItems({ env });
    // The programmes' goals are read when something waits, and once.
    let all = null;
    const goals = () => (all ??= programsGoals({ home }));
    const texts = openingTexts({ items, env, home, goals });
    const acts = openingActs({ items, env, home, goals });
    const followUps = dueFollowUps(items, now);
    const stuck = openingStuck(items);
    const untested = openingUntested(items);
    const notReady = openingNotReady({ items, stuck, now });
    // What the desk holds that no one is moving: the opening's stuck items and a programme's repair stop.
    const byId = new Map(items.map((item) => [item.id, item]));
    const repairStops = items.filter((item) => item.kind === REPAIR_STOP_KIND && item.state === 'for-martin');
    const stuckItems = [...stuck.map(({ id }) => byId.get(id)), ...repairStops].map((item) => ({
      id: item.id, kind: item.kind, reference: item.reference, source_at: item.source_at ?? null,
      brief_line: briefLineOf(read(join(itemDirectory(item, env), 'brief.md'))),
    }));
    const cost = costReading({ env, now, read });

    const decided = { since, asks: null, against: null, closed_for_you: null, unreadable_lines: 0, error: lastError };
    if (!lastError) {
      decided.closed_for_you = openingDecided({ items, since, now }).programmes.reduce((n, group) => n + group.items.length, 0);
      try { Object.assign(decided, (({ asks, against, unreadable_lines }) => ({ asks, against, unreadable_lines }))(ledgerAsks({ env, since, now, read }))); }
      catch (error) { decided.error = `jev ledger unreadable — ${error.message}`; }
    }
    return {
      since, last_opened: last, waiting: texts.length + acts.length + followUps.length + untested.length,
      texts: texts.map((item) => ({ ...row(item, now), text: item.text, goal: item.goal, brief_line: briefLineOf(item.brief) })),
      acts: acts.map((item) => ({ ...row(item, now), brief_line: briefLineOf(item.brief), ...(item.release_url ? { release_url: item.release_url } : {}) })),
      untested: untested.map(({ id, title, reference, source_at }) => ({ id, title, reference, source_at })),
      stuck_items: stuckItems,
      // As the desk's opening counts them.
      legal_waiting: listCases(env).filter(waitsForDesk).length,
      follow_ups: followUps.map(({ id, programme, act, due_since, latest, late, line }) => ({ id, programme, act, due_since, latest, late, line })),
      decided,
      not_ready: { count: notReady.count, oldest_age_hours: notReady.oldest?.age_hours ?? null, failed: notReady.failed.length, stuck: stuck.length },
      cost: { day: cost.day, today: cost.today, ceiling: cost.ceiling, error: cost.error },
      error: null,
    };
  } catch (error) { return empty(error.message); }
}

/** The ids and counts that make a change in the desk worth printing the page again for; no age and no cost. */
export function deskKey(desk) {
  if (!desk) return '';
  const d = desk.decided || {}, n = desk.not_ready || {};
  return [
    'desk', [...(desk.texts || []), ...(desk.acts || []), ...(desk.follow_ups || []), ...(desk.untested || [])].map((item) => item.id).join(','),
    n.count, n.failed, n.stuck, d.asks, d.against, d.closed_for_you, d.error || desk.error ? 'error' : '',
  ].join(':');
}

/** How long: minutes under an hour, hours under two days, then days. */
export function waitedWords(minutes) {
  if (minutes == null) return 'waiting since an unknown time';
  if (minutes < 60) return `waited ${minutes}m`;
  if (minutes < 48 * 60) return `waited ${Math.floor(minutes / 60)}h`;
  return `waited ${Math.floor(minutes / 1440)}d`;
}

const stamp = (iso) => String(iso).replace('T', ' ').slice(0, 16);
const money = (value) => `$${Number(value).toFixed(2)}`;

/**
 * The DESK panel of the operations view: what was decided without Martin, what the desk still prepares and what it
 * costs, from `desk` alone. A page whose data has no `desk` draws none. What waits for him is the first page's.
 */
export function deskLines(lines, c, wide, desk) {
  if (!desk) return;
  const indent = 4;
  panelHeading(lines, c, wide, 'DESK', '', 'd  mc martin');
  const wrap = (text, ...tone) => detail(lines, c, wide, indent, text, tone);
  if (desk.error) {
    wrap(`desk unreadable — ${desk.error}`, 'red');
    panelEnd(lines, c, wide);
    return;
  }
  const d = desk.decided || {};
  if (d.error && d.asks === null && d.closed_for_you === null) wrap(d.error, 'red');
  else {
    const asks = d.error ? d.error : `${d.asks} asks settled, ${d.against} against the asking session's recommendation`;
    wrap(`Decided without you since ${stamp(d.since)}: ${asks} · ${d.closed_for_you} desk items closed for you${d.unreadable_lines ? ` · ${d.unreadable_lines} ledger lines unreadable` : ''}`, ...(d.error ? ['red'] : []));
  }
  const n = desk.not_ready || {};
  wrap(`Not ready: ${n.count} in preparation · ${n.failed} failed${n.count > 0 && n.oldest_age_hours != null ? ` · oldest ${n.oldest_age_hours} h` : ''}${n.stuck > 0 ? ` · ${n.stuck} stuck, not yours` : ''}`);
  const cost = desk.cost || {};
  if (cost.error) wrap(`desk cost — ${cost.error}`, 'red');
  else wrap(`Cost: desk ${money(cost.today)} today of ${cost.ceiling === null ? 'ceiling off' : `${money(cost.ceiling).replace(/\.00$/u, '')} ceiling`}`);
  panelEnd(lines, c, wide);
}
