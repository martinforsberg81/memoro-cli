/** A file of new entries uses the ordinary add, state and set planners, in one locked write. */
import { ANSWERS, KINDS, planAdd, planSet, planState } from './i18n-register.js';

const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = (value) => typeof value === 'string' && value.trim().length > 0;
const unknown = (value, fields) => Object.keys(value).find((key) => !fields.includes(key));

function entryError(entry) {
  if (!object(entry)) return 'expected an entry object';
  if (![...KINDS, 'rules'].includes(entry.kind)) return 'kind must be language, taught, market or rules';
  const fields = ['kind', 'id', 'name', 'source', 'answers'];
  if (entry.kind !== 'rules') fields.push('state', 'because');
  if (entry.kind === 'market') fields.push('languages', 'rules');
  const extra = unknown(entry, fields);
  if (extra !== undefined) return `unknown field ${extra}`;
  for (const field of ['id', 'name']) if (!text(entry[field])) return `${field} must be a non-empty string`;
  for (const field of ['source', 'state', 'because']) {
    if (Object.hasOwn(entry, field) && !text(entry[field])) return `${field} must be a non-empty string`;
  }
  for (const field of ['languages', 'rules']) {
    if (!Object.hasOwn(entry, field)) continue;
    if (!Array.isArray(entry[field]) || !entry[field].every((id) => text(id) && !/[\s,]/u.test(id))) {
      return `${field} must be an array of ids`;
    }
  }
  if (!Object.hasOwn(entry, 'answers')) return null;
  if (!object(entry.answers)) return 'answers must be an object keyed by part id';
  for (const [part, answer] of Object.entries(entry.answers)) {
    if (!object(answer)) return `${part}: expected an answer object`;
    const extra = unknown(answer, ['state', 'because', 'source', 'from']);
    if (extra !== undefined) return `${part}: unknown field ${extra}`;
    if (!ANSWERS.includes(answer.state)) return `${part}: state must be ${ANSWERS.join('|')}`;
    for (const field of ['because', 'source', 'from']) {
      if ((field === 'because' || Object.hasOwn(answer, field)) && !text(answer[field])) return `${part}: ${field} must be a non-empty string`;
    }
  }
  return null;
}

/** No file can set read parts, replace existing entries or partially change the register. */
export function planImport(register, file, { at, today, by }) {
  if (!object(file) || unknown(file, ['entries']) !== undefined || !Array.isArray(file.entries) || !file.entries.length) {
    return { error: 'expected a JSON object with a non-empty entries array' };
  }
  for (const [index, entry] of file.entries.entries()) {
    const error = entryError(entry);
    if (error) return { error: `entry ${index + 1}: ${error}` };
  }
  const next = structuredClone(register);
  const changes = [];
  // Markets can name a language or package added anywhere in the same file.
  const rows = [...file.entries.filter((entry) => entry.kind !== 'market'), ...file.entries.filter((entry) => entry.kind === 'market')];
  for (const entry of rows) {
    const { kind: what, id, name, because, source, languages, rules } = entry;
    const added = planAdd(next, { what, id, name, because, source, languages: languages?.join(','), rules: rules?.join(',') });
    if (added.error) return { error: `${id}: ${added.error}` };
    changes.push(added.change);
    if (entry.state !== undefined && entry.state !== 'planned') {
      const moved = planState(next, { id, state: entry.state, because });
      if (moved.error) return { error: `${id}: ${moved.error}` };
      changes.push(moved.change);
    }
    for (const [partId, answer] of Object.entries(entry.answers ?? {})) {
      const set = planSet(next, { id, partId, ...answer, today, at, by });
      if (set.error) return { error: `${id} ${partId}: ${set.error}` };
      changes.push(set.change);
    }
  }
  return { register: next, changes };
}
