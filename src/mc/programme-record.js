/**
 * A programme's record: `PROGRAMME.json` directly in its directory under the
 * programmes home. It says which horizon the programme serves, when it is
 * done and its state (draft, ready, done). A programme without the file is a
 * programme as it always was.
 *
 * Written by the programme verbs (the pre-tool
 * hook keeps a session's hand off it, as it does GOAL.json); read by `mc
 * programs show`, the list and the page. Each write is validated before it is
 * made. Creation never replaces a file; all read/change/replace writers take the
 * runner's strict lock around their fresh read and atomic write.
 */
import { linkSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { CONDITION_KEYS, OUTCOME_KEYS, actNames, closeAct, conditionProblems, isDay, lastDayProblem, waitProblem } from './act-conditions.js';
import { writeFileAtomic } from './atomic-write.js';
import { canonRoot } from './canon.js';
import { RESERVED_ACTS } from './jev.js';
import { NAME_RE } from './plan-schema.js';
import { workRoot } from './paths.js';
import { realLock } from './runner-lock.js';
import { validRepairManifest } from './repair-manifest.js';

export const RECORD_FILE = 'PROGRAMME.json';
export const RECORD_SCHEMA = 'mc-programme';
export const RECORD_VERSION = 2;
export const RECORD_STATES = Object.freeze(['draft', 'ready', 'Martin', 'done']);
export const RECORD_AUTHORS = Object.freeze(['person', 'martin', 'manager', 'repair']);
const V1_KEYS = Object.freeze(['schema', 'version', 'horizon', 'area', 'end', 'state', 'ready_at', 'created', 'created_by', 'phases']);
/** The states of a desk act: what the desk does after the build, declared in the record (`mc programs act`). */
export const ACT_STATES = Object.freeze(['open', 'done', 'dropped']);
/** The keys every act has; `CONDITION_KEYS` and `OUTCOME_KEYS` (act-conditions.js) are the optional ones. */
const ACT_KEYS = Object.freeze(['n', 'text', 'state', 'added', 'closed', 'evidence', 'reason']);
/** A line of an act: trimmed, one line, not too long. */
export const actLine = (value, max = 800) => typeof value === 'string' && Boolean(value.trim()) && value.trim() === value
  && value.length <= max && !/\p{Cc}/u.test(value);
const DIGEST = /^[a-f0-9]{64}$/u;
const REVISION = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;
const partNumber = value => Number.isSafeInteger(value) && value >= 1;
const itemId = value => typeof value === 'string' && /^[a-f0-9]{24}$/u.test(value);
const present = value => typeof value === 'string' && Boolean(value.trim());
const names = value => Array.isArray(value) && value.every(name => typeof name === 'string' && NAME_RE.test(name));

function validStop(stop) {
  return stop && itemId(stop.id) && present(stop.at) && present(stop.title) && present(stop.summary)
    && names(stop.landed) && (stop.link === undefined || (itemId(stop.link.id) && ['text', 'reserved'].includes(stop.link.kind)));
}

export function validRepairScope(scope) {
  const line = (value, max) => present(value) && value.trim() === value && value.length <= max && !/\p{Cc}/u.test(value);
  const keys = (value, allowed) => value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).every(key => allowed.includes(key));
  if (!keys(scope, ['title', 'summary', 'item', 'heldText', 'reserved']) || !line(scope.title, 160) || !line(scope.summary, 1400)) return false;
  const { item, heldText, reserved } = scope;
  return [item, heldText, reserved].filter(value => value !== undefined).length <= 1
    && (item === undefined || itemId(item))
    && (heldText === undefined || (keys(heldText, ['text', 'brief']) && line(heldText.text, 800) && present(heldText.brief)))
    && (reserved === undefined || (keys(reserved, ['kind', 'effect', 'steps', 'wait', 'reversible'])
      && RESERVED_ACTS.includes(reserved.kind) && [reserved.effect, reserved.steps, reserved.wait].every(value => line(value, 800))
      && typeof reserved.reversible === 'boolean'));
}

function validDisposition(disposition, stop) {
  return disposition && disposition.item === stop?.id && itemId(disposition.item)
    && ['decline', 'return', 'takeover'].includes(disposition.action) && present(disposition.at) && present(disposition.reason)
    && (disposition.action === 'decline'
      ? typeof disposition.revision === 'string' && REVISION.test(disposition.revision) && names(disposition.landed)
      : disposition.revision === undefined && disposition.landed === undefined);
}

function validReconciliation(found) {
  return found && typeof found.revision === 'string' && REVISION.test(found.revision)
    && typeof found.reason === 'string' && found.reason.trim()
    && Array.isArray(found.parts) && found.parts.every(row => Array.isArray(row) && partNumber(row[0]) && DIGEST.test(row[1]))
    && Array.isArray(found.goals) && found.goals.every(row => Array.isArray(row) && NAME_RE.test(row[0])
      && DIGEST.test(row[1]) && Array.isArray(row[2]) && row[2].every(partNumber));
}

/** A source reference is data, not a path to be opened without revalidating it. */
export function validRepairSource(source) {
  return source && typeof source === 'object' && !Array.isArray(source)
    && Object.keys(source).every(key => ['kind', 'path', 'key', 'digest', 'links', 'possible', 'incident'].includes(key))
    && ['proposal', 'feedback', 'error'].includes(source.kind)
    && typeof source.path === 'string' && source.path.startsWith('/') && !/[\r\n`]/u.test(source.path)
    && typeof source.key === 'string' && DIGEST.test(source.key)
    && typeof source.digest === 'string' && DIGEST.test(source.digest)
    && (source.incident === undefined || (typeof source.incident === 'string' && DIGEST.test(source.incident)))
    && ['links', 'possible'].every(field => source[field] === undefined
      || (Array.isArray(source[field]) && source[field].every(key => typeof key === 'string' && DIGEST.test(key))));
}

function validInterruptedCut(rows) {
  return Array.isArray(rows) && rows.every(row => Array.isArray(row) && row.length === 2
    && typeof row[0] === 'string' && NAME_RE.test(row[0]) && typeof row[1] === 'string' && DIGEST.test(row[1]))
    && new Set(rows.map(([name]) => name)).size === rows.length;
}

function validRepair(repair) {
  return repair && typeof repair === 'object' && !Array.isArray(repair)
    && Object.keys(repair).every(key => ['sources', 'pending_scope', 'stop_item', 'release', 'reconciled', 'stop', 'disposition', 'desk', 'takeover_cut'].includes(key))
    && Array.isArray(repair.sources) && repair.sources.length > 0 && repair.sources.every(validRepairSource)
    && (repair.pending_scope === undefined || validRepairScope(repair.pending_scope))
    && (repair.stop_item === undefined || (typeof repair.stop_item === 'string' && /^[a-z0-9-]+$/u.test(repair.stop_item)))
    && (repair.stop === undefined || validStop(repair.stop))
    && (repair.disposition === undefined || validDisposition(repair.disposition, repair.stop))
    && (repair.desk === undefined || repair.desk === true)
    && (repair.takeover_cut === undefined || (repair.desk === true && validInterruptedCut(repair.takeover_cut)))
    && (repair.release === undefined || (repair.release && Object.keys(repair.release).every(key => ['revision', 'manifest', 'unreconciled'].includes(key))
      && typeof repair.release.revision === 'string' && REVISION.test(repair.release.revision) && validRepairManifest(repair.release.manifest)
      && (repair.release.unreconciled === undefined || validInterruptedCut(repair.release.unreconciled))))
    && (repair.reconciled === undefined || validReconciliation(repair.reconciled));
}

/** The caller must already hold the strict programme lock. Do not release or change state here. */
export function linkRepairSource(dir, record, source) {
  if (record.repair.sources.some(item => item.key === source.key && item.path === source.path && item.digest === source.digest)) return;
  const updated = { ...record, repair: { ...record.repair, sources: [...record.repair.sources, source] } };
  const problems = validateRecord(updated);
  if (problems.length) throw new Error(`not a programme record: ${problems.join('; ')}`);
  writeFileAtomic(join(dir, RECORD_FILE), `${JSON.stringify(updated, null, 2)}\n`);
}

// State alone must never open or reopen a repair-owned order.
export function repairDraftRefusal(record, programme) {
  return record?.repair ? `repair programme ${programme} is ${record.state} — mc repair --resume ${programme}` : null;
}
/**
 * The fields the removed signing wrote into version 2 records on disk: every one of them starts with `signed_` or
 * `cut_` (the signing instant, its author and the hashes of the signed and cut text), and `legacy`. A record that
 * carries them still reads, and they are ignored; no code writes or reads their values. They are matched by this
 * rule rather than listed by name, so that no source names a field that is gone.
 */
const REMOVED_KEY = /^(?:signed_|cut_)[a-z_]+$|^legacy$/u;
const DISK_STATES = Object.freeze([...RECORD_STATES, 'open', 'dropped']);

/** The one value of `area`: `<repo>/<id>`, an area a repository declares; the programme repairs that area's text and serves no horizon. */
export const AREA_RE = /^[a-z0-9][a-z0-9-]{0,63}\/[a-z][a-z0-9-]*$/u;
/** The one value of `phases.order`: the programme's phases wait for what the record says and for nothing else. */
export const PHASES_ORDER = 'stated';
const PHASE_NUMBER = /^[1-9]\d*$/u;
const INSTANT = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/u;
const isInstant = (value) => typeof value === 'string' && INSTANT.test(value) && Number.isFinite(Date.parse(value));
const instant = (date) => date.toISOString().replace(/\.\d+Z$/u, 'Z');

/** Reading old records is not a migration. Only an actual write persists this representation. */
export function normalized(record) {
  const state = record.state === 'open' ? 'ready'
    : record.state === 'dropped' ? 'done'
    : record.state;
  const out = {
    schema: record.schema,
    version: RECORD_VERSION,
    horizon: record.horizon ?? null,
    ...(record.area ? { area: record.area } : {}),
    end: record.end,
    state,
    ...(record.ready_at ? { ready_at: record.ready_at } : {}),
    created: record.created,
    created_by: record.created_by,
    ...(record.phases ? { phases: record.phases } : {}),
    ...(record.repair ? { repair: record.repair } : {}),
    ...(record.acts ? { acts: record.acts } : {}),
  };
  return out;
}

/**
 * A cycle in `after` (`{ "<phase>": [phases it waits for] }`), as the phases of
 * one cycle in the order they wait for each other, or null.
 */
export function cycleOf(after) {
  const waits = (phase) => (Array.isArray(after?.[phase]) ? after[phase] : []);
  const done = new Set();
  const walk = (phase, path) => {
    if (path.includes(phase)) return path.slice(path.indexOf(phase));
    if (done.has(phase)) return null;
    for (const next of waits(phase)) {
      const found = walk(String(next), [...path, phase]);
      if (found) return found;
    }
    done.add(phase);
    return null;
  };
  for (const phase of Object.keys(after ?? {})) {
    const found = walk(phase, []);
    if (found) return found.map(Number).sort((a, b) => a - b);
  }
  return null;
}

/** One thing a phase waits for outside its programme: `<programme>` or `<programme>#<part>`. */
export const OUTSIDE_REF = /^([a-z0-9][a-z0-9-]{0,63})(?:#([1-9]\d*))?$/u;

/** The problems of `phases.outside`: absent, or `{ "<phase>": [<programme> | <programme>#<part>, …] }`, each list non-empty, sorted, none twice. */
function outsideProblems(outside) {
  if (outside === undefined) return [];
  if (outside === null || typeof outside !== 'object' || Array.isArray(outside)) return ['phases.outside: an object with a key for each phase that waits outside its programme'];
  const problems = [];
  for (const [key, list] of Object.entries(outside)) {
    if (!PHASE_NUMBER.test(key)) { problems.push(`phases.outside.${key}: the key must be a phase number, a whole number from 1`); continue; }
    const ok = Array.isArray(list) && list.length > 0 && list.every((ref) => typeof ref === 'string' && OUTSIDE_REF.test(ref))
      && list.every((ref, at) => at === 0 || ref > list[at - 1]);
    if (!ok) problems.push(`phases.outside.${key}: what it waits for outside its programme, <programme> or <programme>#<part>, sorted, none twice, at least one`);
  }
  return problems;
}

/** The problems of a parsed `phases` value; none when it is of the form of the record. */
function phasesProblems(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return ['phases: an object { "order": "stated", "after": { "<phase>": [<phases it waits for>] } }'];
  const problems = [];
  for (const key of Object.keys(value)) if (!['order', 'after', 'outside'].includes(key)) problems.push(`phases.${key}: unknown key`);
  if (value.order !== PHASES_ORDER) problems.push(`phases.order: must be "${PHASES_ORDER}"`);
  problems.push(...outsideProblems(value.outside));
  if (value.after === undefined) return problems;
  const { after } = value;
  if (after === null || typeof after !== 'object' || Array.isArray(after)) { problems.push('phases.after: an object with a key for each phase that waits'); return problems; }
  for (const [key, list] of Object.entries(after)) {
    if (!PHASE_NUMBER.test(key)) { problems.push(`phases.after.${key}: the key must be a phase number, a whole number from 1`); continue; }
    const ok = Array.isArray(list) && list.length > 0 && list.every((n) => Number.isSafeInteger(n) && n >= 1)
      && list.every((n, at) => at === 0 || n > list[at - 1]);
    if (!ok) { problems.push(`phases.after.${key}: the phases it waits for, whole numbers from 1, ascending, none twice, at least one`); continue; }
    if (list.includes(Number(key))) problems.push(`phases.after.${key}: phase ${key} cannot wait for itself`);
  }
  if (!problems.length) {
    const cycle = cycleOf(after);
    if (cycle) problems.push(`phases.after: phases ${cycle.join(', ')} wait for one another in a cycle`);
  }
  return problems;
}

/** The problems of a parsed value; none when it is a record. */
export function validateRecord(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return ['the record must be a JSON object'];
  const problems = [];
  for (const key of Object.keys(value)) {
    if (!V1_KEYS.includes(key) && (value.version === 1 || !(key === 'repair' || key === 'acts' || REMOVED_KEY.test(key)))) problems.push(`${key}: unknown key`);
  }
  if (value.schema !== RECORD_SCHEMA) problems.push(`schema: must be "${RECORD_SCHEMA}"`);
  if (value.version !== 1 && value.version !== RECORD_VERSION) problems.push(`version: must be 1 or ${RECORD_VERSION}`);
  if (value.horizon !== null && !(typeof value.horizon === 'string' && NAME_RE.test(value.horizon))) problems.push('horizon: a slug (lower-case letters, digits and hyphens), or null');
  if (value.area !== undefined) {
    if (typeof value.area !== 'string' || !AREA_RE.test(value.area)) problems.push('area: <repo>/<id>, an area a repository declares');
    if (value.horizon !== null) problems.push('area: allowed only with horizon null — a programme serves a horizon or repairs an area, not both');
  }
  if (typeof value.end !== 'string' || !value.end.trim()) problems.push('end: a non-empty sentence saying when the programme is done');
  const offered = value.repair ? RECORD_STATES : RECORD_STATES.filter(state => state !== 'Martin');
  const states = value.version === 1 ? ['open', 'done'] : DISK_STATES;
  if (!states.includes(value.state)) problems.push(`state: one of ${offered.join(', ')}`);
  if (value.ready_at !== undefined && !isInstant(value.ready_at)) problems.push('ready_at: an ISO instant in UTC to the second, when the order was last set ready');
  if (!isInstant(value.created)) problems.push('created: an ISO instant in UTC to the second');
  if (!RECORD_AUTHORS.includes(value.created_by)) problems.push(`created_by: one of ${RECORD_AUTHORS.join(', ')}`);
  if (value.repair !== undefined || value.created_by === 'repair') {
    if (!validRepair(value.repair) || value.created_by !== 'repair' || value.horizon !== null || value.area !== undefined) {
      problems.push('repair: a repair-owned record without a horizon or area-text order, with at least one valid source reference');
    }
  }
  if (value.state === 'Martin' && !value.repair?.stop_item) problems.push('state: Martin requires a repair stop');
  if (value.repair?.pending_scope && (value.state !== 'draft' || value.repair.desk || value.repair.stop_item
    || value.repair.disposition?.action === 'decline')) problems.push('repair scope can be pending only on a repair-owned draft');
  if (value.repair?.stop && (value.state === 'Martin' ? value.repair.stop_item !== value.repair.stop.id
    : value.repair.stop_item !== undefined || !value.repair.disposition)) problems.push('repair stop and programme state disagree');
  if (value.phases !== undefined) problems.push(...phasesProblems(value.phases));
  if (value.acts !== undefined) problems.push(...actsProblems(value.acts));
  const open = openActs(value);
  if (value.state === 'done' && open.length) problems.push(`state: done while desk act ${open.map((act) => act.n).join(', ')} is open — it is done or dropped first`);
  return problems;
}

/** The problems of `acts`: a list of desk acts numbered from 1 in order, each open, done with evidence or dropped with a reason. */
export function actsProblems(acts, conditions) {
  if (!Array.isArray(acts)) return ['acts: a list of desk acts, [] when the order has none'];
  const problems = [];
  acts.forEach((act, at) => {
    const name = `acts[${at}]`;
    if (act === null || typeof act !== 'object' || Array.isArray(act)) { problems.push(`${name}: an object`); return; }
    const keys = Object.keys(act);
    if (!ACT_KEYS.every((key) => keys.includes(key)) || keys.some((key) => ![...ACT_KEYS, ...CONDITION_KEYS, ...OUTCOME_KEYS].includes(key))) {
      problems.push(`${name}: the keys ${ACT_KEYS.join(', ')}, and of ${[...CONDITION_KEYS, ...OUTCOME_KEYS].join(', ')} those it carries`);
    }
    problems.push(...conditionProblems(name, act, acts, conditions));
    problems.push(...outcomeProblems(name, act));
    if (act.good !== undefined && !actLine(act.good)) problems.push(`${name}.good: one line saying what result counts as good`);
    if (act.n !== at + 1) problems.push(`${name}.n: ${at + 1}, the acts numbered from 1 in order`);
    if (!actLine(act.text)) problems.push(`${name}.text: one line saying what the desk does`);
    if (!ACT_STATES.includes(act.state)) problems.push(`${name}.state: one of ${ACT_STATES.join(', ')}`);
    if (!isInstant(act.added)) problems.push(`${name}.added: an ISO instant in UTC to the second`);
    if (act.state === 'open' ? act.closed !== null : !isInstant(act.closed)) problems.push(`${name}.closed: null while open, else the instant it was closed`);
    if (act.state === 'done' ? !actLine(act.evidence) : act.evidence !== null) problems.push(`${name}.evidence: where the receipts are when done, else null`);
    if (act.state === 'dropped' ? !actLine(act.reason) : act.reason !== null) problems.push(`${name}.reason: why when dropped, else null`);
  });
  return problems;
}

/** The problems of the keys closing an act writes. */
function outcomeProblems(name, act) {
  const problems = [];
  const { outcome, to, unclear } = act;
  if (outcome !== undefined && !(act.state === 'done' && ['holds', 'fails'].includes(outcome))) problems.push(`${name}.outcome: holds or fails, of a done act`);
  if (outcome === 'fails' ? !actLine(to) : to !== undefined) problems.push(`${name}.to: where a failed result went, with outcome fails only`);
  if (unclear !== undefined && !(unclear && typeof unclear === 'object' && !Array.isArray(unclear)
    && Object.keys(unclear).every((key) => ['at', 'evidence', 'again'].includes(key))
    && isInstant(unclear.at) && actLine(unclear.evidence) && (unclear.again === undefined || isDay(unclear.again)))) {
    problems.push(`${name}.unclear: at, the instant, evidence, one line, and again, the day it is due while open`);
  }
  return problems;
}

/** The record's open desk acts; none when it has no `acts`. */
export function openActs(record) {
  return Array.isArray(record?.acts) ? record.acts.filter((act) => act && act.state === 'open') : [];
}

/** The reason a record with an open desk act is not archived: `open desk act 2: <text>`, or null. */
export function openActsReason(record) {
  const open = openActs(record);
  return open.length ? open.map((act) => `open desk act ${act.n}: ${act.text}`).join('; ') : null;
}

/** Why `mc programs state <programme> ready` is refused on a record that has never answered whether a desk act follows the build. */
export function actsQuestion(programme) {
  return `${programme} has declared no desk act — an order whose End needs a desk act after the build (a production release, a purge, a migration) declares it with mc programs act ${programme} add --text "…" before ready, so the programme cannot be archived before it runs; an order with none is set ready with --no-acts`;
}

/** A new record, the keys in their order; `stated` opts the programme's phases in (`mc programs create`). */
export function newRecord({ horizon = null, area = null, end, createdBy, now = new Date(), stated = false, repair = null }) {
  return {
    schema: RECORD_SCHEMA,
    version: RECORD_VERSION,
    horizon,
    ...(area ? { area } : {}),
    end,
    state: 'draft',
    created: instant(now),
    created_by: createdBy,
    ...(stated ? { phases: { order: PHASES_ORDER } } : {}),
    ...(repair ? { repair } : {}),
  };
}

/**
 * What one programme directory holds: `{ status: 'none' }`, `{ status: 'valid',
 * record }` or `{ status: 'invalid', problems }`. A file that is not JSON is a
 * problem, never an error thrown.
 */
export function readRecord(dir, { read = (path) => readFileSync(path, 'utf8') } = {}) {
  let text;
  try { text = read(join(dir, RECORD_FILE)); } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return { status: 'none' };
    return { status: 'invalid', problems: [`${RECORD_FILE} cannot be read: ${error.message}`] };
  }
  if (text === null || text === undefined) return { status: 'none' };
  let parsed;
  try { parsed = JSON.parse(text); } catch (error) { return { status: 'invalid', problems: [`not JSON: ${error.message}`] }; }
  const problems = validateRecord(parsed);
  return problems.length ? { status: 'invalid', problems } : { status: 'valid', record: normalized(parsed) };
}

/** The record as `mc programs list --json` and `show --json` give it: null, its facts, or its problems. */
export function recordView(read) {
  if (read.status === 'valid') {
    const { horizon, end, state, created, created_by: createdBy } = read.record;
    return {
      horizon,
      ...(read.record.area ? { area: read.record.area } : {}),
      end,
      state,
      ...(read.record.ready_at ? { ready_at: read.record.ready_at } : {}),
      created,
      created_by: createdBy,
      ...(read.record.phases ? { phases: read.record.phases } : {}),
      ...(read.record.repair ? { repair: read.record.repair } : {}),
      ...(read.record.acts ? { acts: read.record.acts } : {}),
    };
  }
  return read.status === 'invalid' ? { problems: read.problems } : null;
}

/** The directories under `home` that hold a PROGRAMME.json, valid or not. */
export function recordedProgrammes(home) {
  let entries;
  try { entries = readdirSync(home, { withFileTypes: true }); } catch { return []; }
  return entries
    .filter((entry) => entry.isDirectory() && NAME_RE.test(entry.name) && readRecord(join(home, entry.name)).status !== 'none')
    .map((entry) => entry.name)
    .sort();
}

/**
 * Create only: the record is validated, written whole to a temporary file
 * beside its place and linked there, which fails when the file exists — so a
 * record is never replaced, not even by a caller that raced this one.
 */
export function writeRecord(dir, record) {
  const problems = validateRecord(record);
  if (problems.length) throw new Error(`not a programme record: ${problems.join('; ')}`);
  const path = join(dir, RECORD_FILE);
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(normalized(record), null, 2)}\n`, { mode: 0o600 });
  try { linkSync(temporary, path); } finally { unlinkSync(temporary); }
  return path;
}

/** Shared create-only writer for a programme page and its validated record. */
export function createProgramme(dir, page, record) {
  const problems = validateRecord(record);
  if (problems.length) throw new Error(`not a programme record: ${problems.join('; ')}`);
  mkdirSync(dir);
  // Publish the admission record before any of the programme's working files.
  writeRecord(dir, record);
  for (const sub of ['goals', 'evidence']) mkdirSync(join(dir, sub));
  writeFileSync(join(dir, 'README.md'), page, { flag: 'wx' });
}

/**
 * The one change to a record that is there: its `phases`. `change` is given the
 * current `phases` (undefined when the record has none) and returns the new
 * one; the whole result is validated and written whole (`write`, atomic), every other key as it
 * was, in its place. An invalid record or none is never touched. Returns
 * `{ ok: true, record, changed }` or `{ ok: false, status, problems }`.
 */
export function changePhases(dir, change, options = {}) {
  return changeProgrammeRecord(dir, (record) => {
    const phases = change(record.phases);
    return phases === undefined ? record : { ...record, phases };
  }, options, 'programme-phases');
}

/**
 * The change to a record's `state`: draft, ready or done.
 * Validated and written whole and atomically (`write`), every other key as it was, in its place;
 * a record already in that state is not written again. An invalid record or none is never touched.
 * Setting it ready from another state writes `ready_at`, the instant (`options.now`, to the second) the order was set
 * ready; a record that already reads ready keeps its `ready_at` (none stays none), and draft and done keep it too. The
 * cut reads it: a goal dropped in or before its minute no longer counts as cut (`countedGoals`, programme-turn.js), so
 * ready again re-cuts nothing a drop since left behind, and draft then ready is what commissions a re-cut.
 * `options.after` is the order the parts of the document give (`partsOrder`, programme-turn.js): given, the same
 * write states the record's phases with it, so the state and the dependencies are one write; `options.outside`, what
 * its parts wait for in other programmes, is written beside it, and its absence clears what was there.
 * Returns `{ ok: true, record, changed }` or `{ ok: false, status, problems }`.
 */
export function setRecordState(dir, state, options = {}) {
  return changeProgrammeRecord(dir, (record) => {
    const refusal = repairDraftRefusal(record, basename(dir));
    if (refusal) return { problems: [refusal] };
    if (state === 'done' && openActs(record).length) return { problems: [`${basename(dir)} is not set done — ${openActsReason(record)}`] };
    // `options.acts`: ready asks whether a desk act follows the build (`mc programs state`); `noActs` answers none.
    if (state === 'ready' && options.acts && record.acts === undefined && !options.noActs) return { problems: [actsQuestion(basename(dir))] };
    if (state === 'ready' && options.noActs && openActs(record).length) return { problems: [`${basename(dir)} has an open desk act — --no-acts says it has none; mc programs act ${basename(dir)} drop <n> --reason "…" drops one`] };
    const setReady = state === 'ready' && record.state !== 'ready';
    return normalized({ ...record, state, ...(setReady ? { ready_at: instant(options.now ?? new Date()) } : {}),
      ...(state === 'ready' && options.noActs && record.acts === undefined ? { acts: [] } : {}),
      ...(options.after ? { phases: { order: PHASES_ORDER, after: options.after, ...(options.outside ? { outside: options.outside } : {}) } } : {}) });
  }, options, 'programme-state');
}

/** Fresh read, validation and atomic replacement share the runner's strict lock. Create stays create-only. */
export function changeProgrammeRecord(dir, change, { root = workRoot(), lock = realLock, read, write = writeFileAtomic }, name, { state, beforeWrite } = {}) {
  return lock(root, () => {
    const found = readRecord(dir, read ? { read } : {});
    if (found.status !== 'valid') return { ok: false, status: found.status, problems: found.problems ?? [] };
    if (state && found.record.state !== state) return { ok: false, status: 'refused', problems: [`state: must be ${state}, reads ${found.record.state}`] };
    const record = change(found.record);
    if (record.problems) return { ok: false, status: record.status ?? 'refused', problems: record.problems };
    const problems = validateRecord(record);
    if (problems.length) return { ok: false, status: 'refused', problems };
    const changed = JSON.stringify(record) !== JSON.stringify(found.record);
    if (changed) {
      beforeWrite?.(write);
      write(join(dir, RECORD_FILE), `${JSON.stringify(record, null, 2)}\n`);
    }
    return { ok: true, record, changed };
  }, { strict: true, name });
}

/** The record page's fenced markdown block in the packaged canon, or null when it cannot be read. */
export function recordPageTemplate({ canon = canonRoot(), area = null } = {}) {
  let source;
  try { source = readFileSync(join(canon, 'tasks', 'references', area ? 'repair-page.md' : 'programme-document.md'), 'utf8'); } catch { return null; }
  return source.match(/^```markdown\r?\n([\s\S]*?)\r?\n```/mu)?.[1] ?? null;
}

/** `text` with the body of its `## heading` section replaced; unchanged when there is no such section. */
function withSection(text, heading, body) {
  const lines = text.split('\n');
  const start = lines.indexOf(`## ${heading}`);
  if (start < 0) return text;
  let end = lines.findIndex((line, at) => at > start && line.startsWith('## '));
  if (end < 0) end = lines.length;
  return [...lines.slice(0, start + 1), '', ...body.split('\n'), '', ...lines.slice(end)].join('\n');
}

/** `line` as the first paragraph of the section under `## <heading>`, the rest of it kept. */
function leadSection(text, heading, line) {
  const lines = text.split('\n');
  const start = lines.indexOf(`## ${heading}`);
  if (start < 0) return text;
  return [...lines.slice(0, start + 1), '', line, ...lines.slice(start + 1)].join('\n');
}

/**
 * The page of a new programme with a record: the template with the name in its
 * first line, the end sentence under End and, when there is one, the horizon
 * under What it is for (or the area it repairs), followed by `purpose` when one is given, and, for a programme ordered
 * from a proposal, the proposal's archived path first under Where things are. What the desk writes is left as
 * placeholders.
 */
export function recordPage(template, { name, end, horizon, area = null, purpose = null, proposal = null }) {
  let page = template.replace(/^# <programme>/mu, `# ${name}`);
  page = withSection(page, 'End', end.trim().replace(/^#/gmu, '\\#'));
  const said = purpose?.trim() ? purpose.trim().replace(/^#/gmu, '\\#') : null;
  if (horizon) page = withSection(page, 'What it is for', `Serves the horizon \`${horizon}\`. ${said ?? '<The part of that horizon this programme delivers.>'}`);
  else if (area) page = withSection(page, 'What it is for', `Repairs the text of the area \`${area}\`, a programme without a horizon. ${said ?? '<What in that area text is wrong or missing.>'}`);
  else if (said) page = withSection(page, 'What it is for', said);
  if (proposal) page = leadSection(page, 'Where things are', `Ordered from the proposal \`${proposal}\`.`);
  return page.endsWith('\n') ? page : `${page}\n`;
}

/**
 * `act` with the conditions `given` in place of its own, the keys in their order. A given key replaces what the act had
 * (`after` the whole list), `days: 0` takes the days away, and a key not given stays.
 */
function withConditions(act, given = {}) {
  const out = Object.fromEntries(ACT_KEYS.map((key) => [key, act[key]]));
  for (const key of CONDITION_KEYS) {
    const value = given[key] ?? act[key];
    if (value === undefined || (key === 'days' && value === 0) || (key === 'after' && !value.length)) continue;
    out[key] = key === 'after' ? [...new Set(value)] : value;
  }
  for (const key of OUTCOME_KEYS) if (act[key] !== undefined) out[key] = act[key];
  // What it waits for or its days said anew says when it is due: the day an unclear result gave no longer does.
  if (out.unclear && (given.after || given.days !== undefined)) {
    const { again, ...looked } = out.unclear;
    out.unclear = looked;
  }
  return out;
}

/**
 * The one change of desk acts, on `acts` as read inside the writer's lock: `change` is `{ add: text, when }`,
 * `{ set: n, when }`, `{ done: n, evidence, outcome, to, again, latest }` (`closeAct`, act-conditions.js) or
 * `{ drop: n, reason }`, `when` the condition keys given. A wait that cannot hold, and a last day before the due day,
 * are refused when the conditions they rest on are given, and dropping an act an open one waits for is refused.
 * `name` is whose acts they are, `command` how they are changed, `at` the instant, `dueSince(act)` the due day the act
 * has at the desk, or null. Returns `{ acts, act }`, or `{ problem }` with `usage` when the call lacked something.
 */
export function changedActs(acts, change, { name, command, at, dueSince }) {
  let act;
  const refused = () => {
    const { after, days, latest } = change.when;
    const problem = waitProblem(name, act, acts)
      ?? (after || days !== undefined || latest ? lastDayProblem(act, acts, at.slice(0, 10)) : null);
    return problem ? { problem } : null;
  };
  if (change.add !== undefined) {
    act = withConditions({ n: acts.length + 1, text: change.add, state: 'open', added: at, closed: null, evidence: null, reason: null }, change.when);
    return refused() ?? { acts: [...acts, act], act };
  }
  const n = change.set ?? change.done ?? change.drop;
  const found = acts.find((one) => one.n === n);
  if (!found) return { problem: `${name} has no desk act ${n} — ${command} lists them` };
  if (found.state !== 'open') return { problem: `${name} desk act ${n} is ${found.state} already` };
  if (change.set !== undefined) act = withConditions(found, change.when);
  else if (change.done !== undefined) {
    const { done, ...given } = change;
    const closed = closeAct(found, { ...given, acts, at, dueSince: dueSince?.(found) ?? null, command });
    if (closed.problem) return { problem: closed.problem, usage: Boolean(closed.usage) };
    act = closed.act;
  } else {
    const waiting = openActs({ acts }).filter((one) => one.after?.includes(`act:${n}`)).map((one) => one.n);
    if (waiting.length) {
      const them = waiting.length === 1 ? actNames(waiting) : 'them';
      return { problem: `${actNames(waiting)} ${waiting.length === 1 ? 'waits' : 'wait'} for act ${n} — change or drop ${them} first` };
    }
    act = { ...found, state: 'dropped', closed: at, reason: change.reason };
  }
  return (change.set !== undefined && refused()) || { acts: acts.map((one) => (one.n === n ? act : one)), act };
}

/**
 * A desk act of a programme declared, changed or closed (`mc programs act`): `changedActs` under the strict lock on a
 * fresh read, validated and written whole like every other change. A record that is done takes no act. Returns
 * `changeProgrammeRecord`'s answer, with `act`, the act added, changed or closed, and `usage` when the call lacked
 * something. `options.dueSince` as in `changedActs`.
 */
export function changeActs(dir, change, options = {}) {
  let act = null;
  let usage = false;
  const outcome = changeProgrammeRecord(dir, (record) => {
    const name = basename(dir);
    if (record.state === 'done') return { problems: [`${name} is done — its desk acts are no longer changed`] };
    const changed = changedActs(record.acts ?? [], change, {
      name, command: `mc programs act ${name}`, at: instant(options.now ?? new Date()), dueSince: options.dueSince,
    });
    if (changed.problem) { usage = Boolean(changed.usage); return { problems: [changed.problem] }; }
    act = changed.act;
    return { ...record, acts: changed.acts };
  }, options, 'programme-acts');
  return outcome.ok ? { ...outcome, act } : { ...outcome, usage };
}
