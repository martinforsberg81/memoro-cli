/**
 * What the repairs on `production` belong to, and the way back to main.
 *
 * `runner/production-repairs.json` holds one record per move or deploy that may
 * ask for repairs (`records`) and one row per `production` head that has to
 * come back to main (`backs`). It is written under the main-mend lock, so a
 * repair and the end of what it belongs to are never written past each other.
 */
import { join } from 'node:path';
import { writeJsonAtomic } from './atomic-write.js';
import { readTextOrNull } from './goals.js';
import { workRoot } from './paths.js';
import { realLock } from './runner-lock.js';

/** The branch of a way back: cut at a `production` head, merged into main with a merge commit. */
export const BACK_PREFIX = 'mend/back-';
export const isBackBranch = (branch) => String(branch || '').startsWith(BACK_PREFIX);
export const backBranch = (head) => `${BACK_PREFIX}${head.slice(0, 12)}`;

export const productionRepairsPath = (root) => join(root, 'runner', 'production-repairs.json');

export function readProductionRepairs({ root = workRoot(), read = readTextOrNull } = {}) {
  const text = read(productionRepairsPath(root));
  if (text == null) return { version: 1, records: [], backs: [] };
  const value = typeof text === 'string' ? JSON.parse(text) : text;
  if (value?.version !== 1 || !Array.isArray(value.records) || !Array.isArray(value.backs)) throw new Error('invalid production-repair state');
  return value;
}

/** For a caller that already holds the main-mend lock, which is not nestable. */
export function writeProductionRepairs({ root = workRoot(), write = writeJsonAtomic }, value) {
  write(productionRepairsPath(root), value);
}

export function updateProductionRepairs({ root = workRoot(), read = readTextOrNull, write = writeJsonAtomic, lock = realLock }, change) {
  return lock(root, () => {
    const value = readProductionRepairs({ root, read });
    const result = change(value);
    writeProductionRepairs({ root, write }, value);
    return result;
  }, { name: 'main-mend', strict: true });
}

/** A move or a deploy that starts asking for repairs. Opening one twice keeps the first. */
export function openRepairRecord({ id, kind = 'move', at = new Date().toISOString(), ...state }) {
  if (!['move', 'deploy'].includes(kind)) throw new Error(`invalid repair record kind: ${kind}`);
  return updateProductionRepairs(state, (value) => {
    let record = value.records.find((one) => one.id === id);
    if (!record) {
      record = { id, kind, at, ended: null, head: null, repairs: [], returned: 0 };
      value.records.push(record);
    }
    return record;
  });
}

/** Repairs that came onto `production` without a session of the record's own: a deploy's, taken from main. Written once per commit. */
export function addRepairs({ id, head, repairs, now = () => new Date(), ...state }) {
  return updateProductionRepairs(state, (value) => {
    const record = value.records.find((one) => one.id === id);
    if (!record) return null;
    record.head = head;
    for (const repair of repairs) if (!record.repairs.some((one) => one.from === repair.from)) record.repairs.push({ ...repair, at: now().toISOString() });
    return record;
  });
}

/** The move or deploy is over: no further repair is taken for it, and the runner stops what is unfinished. */
export function endRepairRecord({ id, now = () => new Date(), ...state }) {
  return updateProductionRepairs(state, (value) => {
    const record = value.records.find((one) => one.id === id);
    if (record && !record.ended) record.ended = now().toISOString();
    return record || null;
  });
}

/** The repairs in the version `move` tested: its own, and those of the moves in a row before it that ended untested. */
export function repairsIn(move, { moves, records }) {
  const ended = moves.filter((one) => one.id === move.id || one.state === 'untested' || one.state === 'tested');
  let first = ended.findIndex((one) => one.id === move.id);
  while (first > 0 && ended[first - 1].state === 'untested') first -= 1;
  const ids = ended.slice(first, ended.findIndex((one) => one.id === move.id) + 1).map((one) => one.id);
  return ids.flatMap((id) => records.find((record) => record.id === id)?.repairs || []);
}

/** `the move of 14:00` for a terminal line, `the move of 2027-01-05 14:00` for a desk item. */
export function recordName(record, { date = false } = {}) {
  const at = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Europe/Stockholm', ...(date ? { dateStyle: 'short' } : {}), timeStyle: 'short',
  }).format(new Date(record.at));
  return `the ${record.kind} of ${at}`;
}
