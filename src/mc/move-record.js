/**
 * The moves of memoro's `production`, as the runner and the deploy write them and
 * the page and the desk read them (`moves.json`; docs/technical/mc-deploy.md).
 *
 * A move takes main's newest commit to `production`, tests it whole once, and
 * runs what was not green again after its repairs. The record is what the move
 * continues from after a restart, and what says which head is tested.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { fullRunVerdict } from './deploy-gate.js';
import { PRODUCTION_REPO } from './production-name.js';
import { mcHome } from './paths.js';
import { recordName } from './production-repair.js';

export const MOVE_REPO = PRODUCTION_REPO;
/** How many runs follow the whole test, at most. */
export const MOVE_RUNS = 3;
/** The hours, Swedish time, at which a move starts on the schedule: once a day (Martin, 2026-12-25). */
export const MOVE_HOURS = [2];
/** How long after its hour a move still starts; a later look has missed it. */
export const MOVE_WINDOW_MINUTES = 10;
const MEMBERS_SHOWN = 10;

export const movesPath = (root) => join(root, 'moves.json');

export function readMovesRecord({ root = mcHome() } = {}) {
  let text;
  try {
    text = readFileSync(movesPath(root), 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return { slot: null, due: null, moves: [] };
    throw error;
  }
  const record = JSON.parse(text);
  if (!Array.isArray(record?.moves)) throw new Error(`${movesPath(root)} holds no list of moves`);
  return { slot: record.slot ?? null, due: record.due ?? null, moves: record.moves };
}
export const readMoves = (options) => readMovesRecord(options).moves;

export const moveEnded = (move) => move.state === 'tested' || move.state === 'untested';
export const openMove = (moves) => moves.find((move) => !moveEnded(move)) || null;

export const shortSha = (sha) => String(sha || '').slice(0, 7);
export const testCount = (n) => `${n} test${n === 1 ? '' : 's'}`;

/** What is red, counted as what is repaired and run again: test files and commands, never test names. */
export function redCount(members) {
  const commands = members.filter((member) => member.startsWith('command:')).length;
  const files = members.length - commands;
  return [files ? `${files} test file${files === 1 ? '' : 's'}` : null, commands ? `${commands} command${commands === 1 ? '' : 's'}` : null]
    .filter(Boolean).join(' and ');
}
export const redWords = (members) => `${redCount(members)}: ${memberList(members.map((member) => member.replace(/^command:/u, '')))}`;

export function memberList(members) {
  const named = members.slice(0, MEMBERS_SHOWN);
  const more = members.length - named.length;
  return more ? `${named.join(', ')} and ${more} more` : named.join(', ');
}

/**
 * Whether `sha` is a tested version. The last move that ended on that head
 * decides; a head no move has named is tested when its whole test is green
 * (`runs`, the history), which is what `production` held before the first move.
 */
export function isTested(sha, { moves, runs = [] }) {
  if (!sha) return false;
  const last = moves.findLast((move) => move.head === sha && moveEnded(move));
  if (last) return last.state === 'tested';
  return fullRunVerdict(runs, sha).state === 'green';
}

/** The history with a verdict of green for each head a move made tested: what it ran after the repairs was no whole run. */
export function withMoveVerdicts(runs, { root } = {}) {
  const moves = readMoves({ root });
  const tested = [...new Set(moves.map((move) => move.head).filter(Boolean))]
    .map((head) => moves.findLast((move) => move.head === head && moveEnded(move)))
    .filter((move) => move?.state === 'tested' && fullRunVerdict(runs, move.head).state !== 'green');
  return [...runs, ...tested.map((move) => ({ commit: move.head, red: [], measured: true, at: move.ended_at }))];
}

/** `14:00`, the next hour a move starts at after `now`. */
export function nextSlot(now) {
  const { hour } = swedishClock(now);
  return `${String(MOVE_HOURS.find((one) => one > hour) ?? MOVE_HOURS[0]).padStart(2, '0')}:00`;
}

const SWEDISH = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Europe/Stockholm', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

/** The Swedish date, hour and minute at `at`. */
export function swedishClock(at) {
  const parts = Object.fromEntries(SWEDISH.formatToParts(at).map((part) => [part.type, part.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour), minute: Number(parts.minute) };
}

/** The scheduled time `now` is at, as `2027-01-05 14`, or null between times. */
export function slotAt(now) {
  const { date, hour, minute } = swedishClock(now);
  return MOVE_HOURS.includes(hour) && minute < MOVE_WINDOW_MINUTES ? `${date} ${String(hour).padStart(2, '0')}` : null;
}

/**
 * The one desk item while the last move that ended is untested:
 * `{ move, since, line }`, or null. `since` is the first of the untested moves
 * in a row; the next tested move closes the item.
 */
export function untestedItem(moves) {
  const ended = moves.filter(moveEnded);
  const last = ended.at(-1);
  if (!last || last.state !== 'untested') return null;
  let first = ended.length - 1;
  while (first > 0 && ended[first - 1].state === 'untested') first -= 1;
  const since = ended[first].at;
  const { date, hour, minute } = swedishClock(new Date(since));
  const clock = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
  return {
    move: last, since,
    line: `${MOVE_REPO} has no tested version since ${date} ${clock} — ${recordName(last)} ended untested: ${last.reason}`,
  };
}
