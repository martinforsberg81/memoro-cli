/**
 * The model catalog (ruling 59): the ordered candidates each list may run on,
 * the first preferred.
 *
 * `build` is the one list a goal's build sessions run on; goals have no class. The role
 * lists — `review`, `finish`, `mend`, `manager` and `decision` — each route their
 * own unattended role (ruling 59 § 2 for review; the 2026-11-09 ruling for the others).
 * None of them falls back to `build`. There was a `plan` list for the headless plan session
 * that cut a ready order; the cut is code now (Martin, 2026-11-21), so a file that still
 * holds the list reads, the list is ignored, and it is not written back.
 *
 * A file written when builds had the classes `fast`, `medium` and `large` reads its
 * `build` as its `large` list, else `medium`, else `fast` (the one Martin kept, 2026-11-21);
 * it is written back with `build` the first time `mc model` changes the file.
 *
 * A file whose `review` is one candidate object, as every catalog was before
 * review became a list, reads as a list of that one candidate; it is written
 * back as a list the first time `mc model` changes the file. A file that lacks
 * `finish`, `mend`, `manager` or `decision` reads that list from the defaults, and
 * is written back with every list the first time `mc model` changes it.
 *
 * It is a file the person owns — `~/mc/runner/models.json` — and mc writes it
 * only through `mc model`. An absent file reads as the defaults below. A file
 * that is there and is not a catalog mc can read is refused, never quietly
 * replaced by the defaults: a catalog that silently became the defaults would
 * send work to models nobody chose.
 *
 * Nothing here looks at capacity. Which candidate a step gets is the choice
 * module's; a catalog says only what may be chosen.
 *
 * A model is any name the plan schema's model syntax accepts, not an entry on
 * an allowlist, so a model released next month is one `mc model add` away. The
 * tool and the effort are checked, because mc has to launch them.
 *
 * A write takes a lock of its own (`models.json.lock`), named by the writer's
 * pid, so two `mc model` calls cannot interleave their read and their write.
 * The file itself is written whole or not at all (writeJsonAtomic).
 */
import { closeSync, mkdirSync, openSync, readFileSync, rmSync, writeSync } from 'node:fs';
import { join } from 'node:path';

import { declared, implementedTools, providerPriorities } from '../adapters/index.js';
import { writeJsonAtomic } from './atomic-write.js';
import { runnerDir } from './paths.js';
import { EFFORT_LEVELS, MODEL_RE } from './plan-schema.js';
import { pidAlive } from './status-collect.js';

export const MODELS_SCHEMA = 'mc-models';
export const MODELS_VERSION = 1;
export const MODELS_FILE = 'models.json';
/** The build list: what a goal's build sessions run on. A goal has no class. */
export const BUILD_LISTS = Object.freeze(['build']);
/** The retired work classes, read from an older file as `build` and never written. */
export const LEGACY_CLASSES = Object.freeze(['large', 'medium', 'fast']);
/** The role lists, each routing its own unattended role. `set` replaces one whole. */
export const ROLE_LISTS = Object.freeze(['review', 'finish', 'mend', 'manager', 'decision']);
/** The list of the removed headless plan session: read from an older file and ignored, never written. */
const RETIRED_LISTS = Object.freeze(['plan']);
/** Every list the catalog holds. `mc model add` and `remove` take any of them. */
export const LISTS = Object.freeze([...BUILD_LISTS, ...ROLE_LISTS]);
/** The lists a file may lack, which then read as their defaults. `review` is required, as it always was. */
const DEFAULTED_LISTS = Object.freeze(['build', 'finish', 'mend', 'manager', 'decision']);
export const TOOLS = Object.freeze(implementedTools());
const DOCUMENT_KEYS = Object.freeze(['schema', 'version', ...LISTS, ...RETIRED_LISTS, ...LEGACY_CLASSES, 'provider_priority']);
export const PROVIDER_PRIORITIES = Object.freeze(providerPriorities());
const CANDIDATE_KEYS = Object.freeze(['tool', 'model', 'effort']);
const LOCK_POLL_MS = 50;

/** A catalog that cannot be read, or a change the catalog refuses. The message is for a person. */
export class ModelConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ModelConfigError';
  }
}

const candidate = (tool, model, effort) => Object.freeze({ tool, model, effort });

/** What an absent catalog reads as, and what a file lacking one of the defaulted lists reads for it. */
export const DEFAULT_CATALOG = Object.freeze({
  build: Object.freeze([candidate('codex', 'gpt-6.2-sol', 'high'), candidate('claude', 'opus', 'high')]),
  review: Object.freeze([candidate('agy', 'gemini-4-hydrogen-high', 'high'), candidate('claude', 'opus', 'medium'), candidate('codex', 'gpt-6.2-sol', 'medium')]),
  finish: Object.freeze([candidate('claude', 'opus', 'high'), candidate('codex', 'gpt-6.2-sol', 'high')]),
  mend: Object.freeze([candidate('codex', 'gpt-6.2-sol', 'high'), candidate('claude', 'opus', 'medium')]),
  manager: Object.freeze([candidate('claude', 'opus', 'medium'), candidate('codex', 'gpt-6.2-sol', 'medium')]),
  decision: Object.freeze([candidate('claude', 'opus', 'high'), candidate('codex', 'gpt-6.2-sol', 'high')]),
});

export function modelsPath(env = process.env) {
  return join(runnerDir(env), MODELS_FILE);
}

/** `tool:model:effort`, as the catalog and the command line both spell a candidate. */
export function candidateSpec(value) {
  return `${value.tool}:${value.model}:${value.effort}`;
}

const identity = (value) => `${value.tool}:${value.model}`;
const plain = (value) => !!value && typeof value === 'object' && !Array.isArray(value);

function identityProblems(tool, model) {
  const problems = [];
  if (!TOOLS.includes(tool)) problems.push(`tool: one of ${TOOLS.join(', ')}`);
  if (typeof model !== 'string' || !MODEL_RE.test(model)) {
    problems.push('model: a model name, lower-case letters, digits, dots, hyphens and underscores');
  }
  return problems;
}

/** What is wrong with a candidate object, as `<field>: <problem>`. Empty when it is a candidate. */
function candidateProblems(value) {
  if (!plain(value)) return ['a candidate is tool, model and effort'];
  const problems = Object.keys(value).filter((key) => !CANDIDATE_KEYS.includes(key)).map((key) => `${key}: unknown key`);
  problems.push(...identityProblems(value.tool, value.model));
  if (!EFFORT_LEVELS.includes(value.effort)) problems.push(`effort: one of ${EFFORT_LEVELS.join(', ')}`);
  // A tool that carries the effort in the model's name says whether the two agree (agy: `-high` is the high level).
  else if (!problems.length) {
    const own = declared(value.tool, 'candidateProblem')?.(value);
    if (own) problems.push(own);
  }
  return problems;
}

/**
 * What the tool's adapter says is wrong between a typed candidate's model and effort (agy: the effort contradicts the
 * level its model's name ends in), or null. A usage error for the command line; the other spelling problems are
 * `parseCandidate`'s.
 */
export function effortContradiction(text) {
  const parts = String(text).split(':');
  if (parts.length !== 3) return null;
  const problem = declared(parts[0], 'candidateProblem')?.({ tool: parts[0], model: parts[1], effort: parts[2] });
  return problem ? `"${text}": ${problem}` : null;
}

/** A candidate typed on the command line, `tool:model:effort`, checked whole. */
export function parseCandidate(text) {
  const parts = String(text).split(':');
  if (parts.length !== 3) throw new ModelConfigError(`"${text}" is not tool:model:effort, e.g. claude:opus:high`);
  const value = { tool: parts[0], model: parts[1], effort: parts[2] };
  const problems = candidateProblems(value);
  if (problems.length) throw new ModelConfigError(`"${text}": ${problems.join('; ')}`);
  return candidate(value.tool, value.model, value.effort);
}

/** Which candidate a `remove` names, `tool:model`, checked whole. */
export function parseTarget(text) {
  const parts = String(text).split(':');
  if (parts.length !== 2) throw new ModelConfigError(`"${text}" is not tool:model, e.g. codex:gpt-6.2-sol`);
  const problems = identityProblems(parts[0], parts[1]);
  if (problems.length) throw new ModelConfigError(`"${text}": ${problems.join('; ')}`);
  return { tool: parts[0], model: parts[1] };
}

/** A list's first repeated tool:model, as a problem. A list names each model once. */
function duplicateProblems(cls, list) {
  const seen = new Set();
  const problems = [];
  for (const value of list) {
    if (!plain(value)) continue;
    if (seen.has(identity(value))) problems.push(`${cls}: ${identity(value)} is listed twice`);
    seen.add(identity(value));
  }
  return problems;
}

/** What is wrong with a whole catalog document as read from the file. */
function documentProblems(value) {
  if (!plain(value)) return ['the file is not a JSON object'];
  const problems = Object.keys(value).filter((key) => !DOCUMENT_KEYS.includes(key)).map((key) => `${key}: unknown key`);
  if (value.schema !== MODELS_SCHEMA) problems.push(`schema: must be "${MODELS_SCHEMA}"`);
  if (value.version !== MODELS_VERSION) problems.push(`version: ${MODELS_VERSION} is the only version this mc reads`);
  if (value.provider_priority !== undefined && !PROVIDER_PRIORITIES.includes(value.provider_priority)) problems.push(`provider_priority: one of ${PROVIDER_PRIORITIES.join(', ')}`);
  const legacyBuild = LEGACY_CLASSES.find((cls) => value[cls] !== undefined);
  for (const cls of [...LISTS, ...LEGACY_CLASSES]) {
    if (LEGACY_CLASSES.includes(cls) && (value.build !== undefined || value[cls] === undefined)) continue;
    if (DEFAULTED_LISTS.includes(cls) && value[cls] === undefined) continue;
    if (cls === 'build' && legacyBuild) continue;
    const list = cls === 'review' ? reviewList(value.review) : value[cls];
    if (!Array.isArray(list) || list.length === 0) {
      problems.push(`${cls}: a list of at least one candidate`);
      continue;
    }
    list.forEach((item, index) => {
      for (const problem of candidateProblems(item)) problems.push(`${cls}[${index}].${problem}`);
    });
    problems.push(...duplicateProblems(cls, list));
  }
  return problems;
}

const RECOVERY = 'fix it, or move it aside to read the defaults';

/** A file's `review`: a list as written, or the one candidate object an older file holds, as a list of it. */
function reviewList(value) {
  return plain(value) ? [value] : value;
}

/** A file's `build`; an older file's `large`, `medium` or `fast` list stands for it, in that order. */
function legacyBuildList(value) {
  if (value.build !== undefined) return value.build;
  const cls = LEGACY_CLASSES.find((name) => value[name] !== undefined);
  return cls ? value[cls] : undefined;
}

/** The catalog as an object of its own: a copy whose candidates a change may edit. */
function cloneCatalog(catalog) {
  return Object.fromEntries(LISTS.map((cls) => [cls, catalog[cls].map((value) => ({ ...value }))]));
}

/** Every list of a catalog, in LISTS order, as the file is written. */
function listsOf(catalog) {
  return Object.fromEntries(LISTS.map((cls) => [cls, catalog[cls]]));
}

/**
 * The catalog as it stands: `source` says whether it came from the file or from
 * the defaults. Throws a ModelConfigError when the file is there and is not a
 * catalog mc can read — it does not fall back to the defaults.
 */
export function readModels(env = process.env) {
  const path = modelsPath(env);
  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') return { source: 'defaults', path, providerPriority: 'auto', providerPriorityPersisted: false, ...cloneCatalog(DEFAULT_CATALOG) };
    throw new ModelConfigError(`${path} cannot be read (${error?.code || error?.message}) — ${RECOVERY}`);
  }
  let value;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new ModelConfigError(`${path} is not JSON (${error.message}) — ${RECOVERY}`);
  }
  const problems = documentProblems(value);
  if (problems.length) throw new ModelConfigError(`${path} is not a model catalog mc can read: ${problems.join('; ')} — ${RECOVERY}`);
  return {
    source: 'config',
    path,
    providerPriority: value.provider_priority ?? 'auto',
    providerPriorityPersisted: Object.hasOwn(value, 'provider_priority'),
    ...Object.fromEntries(LISTS.map((cls) => {
      const list = cls === 'review' ? reviewList(value.review) : (cls === 'build' ? legacyBuildList(value) : value[cls]) ?? DEFAULT_CATALOG[cls];
      return [cls, list.map((item) => candidate(item.tool, item.model, item.effort))];
    })),
  };
}

function classList(catalog, cls) {
  if (!LISTS.includes(cls)) throw new ModelConfigError(`"${cls}" is not a list: add and remove take ${LISTS.join(', ')}`);
  return catalog[cls];
}

/** Appended to the list's order. A model is listed once per list, whatever its effort. */
export function addCandidate(catalog, cls, value) {
  const list = classList(catalog, cls);
  const existing = list.find((item) => identity(item) === identity(value));
  if (existing) {
    throw new ModelConfigError(`${cls} already has ${identity(value)} at ${candidateSpec(existing)} — remove it first to change its effort`);
  }
  list.push(candidate(value.tool, value.model, value.effort));
  return catalog;
}

/** Exactly `tool:model`. The list keeps at least one candidate. */
export function removeCandidate(catalog, cls, { tool, model }) {
  const list = classList(catalog, cls);
  const index = list.findIndex((item) => item.tool === tool && item.model === model);
  if (index < 0) throw new ModelConfigError(`${cls} has no ${tool}:${model} to remove — mc model lists what it has`);
  if (list.length === 1) {
    throw new ModelConfigError(`${tool}:${model} is the only ${cls} candidate, and ${cls} needs one — add its replacement first`);
  }
  list.splice(index, 1);
  return catalog;
}

/** A role list replaced whole by the one candidate. `build` is changed by add and remove only. */
export function setRoleList(catalog, list, value) {
  if (!ROLE_LISTS.includes(list)) throw new ModelConfigError(`"${list}" is not a role list: set takes ${ROLE_LISTS.join(', ')}`);
  catalog[list] = [candidate(value.tool, value.model, value.effort)];
  return catalog;
}

/** The review list replaced whole by the one candidate. */
export function setReview(catalog, value) {
  return setRoleList(catalog, 'review', value);
}

/** Sleeps on the calling thread, as plan-write's lock does: a verb this short waits in place. */
function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** The pid a lock file names; null when there is no lock file. */
function lockHolder(path) {
  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
  return Number(text);
}

/**
 * One writer at a time on the catalog: `fn` runs holding `<dir>/models.json.lock`,
 * taken with `O_EXCL` and naming the writer's pid. A lock whose pid is dead is
 * litter from a killed writer and is taken over. A live one is waited on for
 * `waitMs`, then the call throws rather than write over it.
 */
export function withCatalogLock(dir, fn, { waitMs = 5000, pid = process.pid } = {}) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, `${MODELS_FILE}.lock`);
  const deadline = Date.now() + waitMs;
  for (;;) {
    try {
      const fd = openSync(path, 'wx', 0o600);
      writeSync(fd, String(pid));
      closeSync(fd);
      break;
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
      const holder = lockHolder(path);
      if (holder === null) continue;
      if (!pidAlive(holder)) {
        rmSync(path, { force: true });
        continue;
      }
      if (Date.now() > deadline) throw new ModelConfigError(`${MODELS_FILE} is being changed by pid ${holder} — try again`);
      sleepSync(LOCK_POLL_MS);
    }
  }
  try {
    return fn();
  } finally {
    if (lockHolder(path) === pid) rmSync(path, { force: true });
  }
}

/**
 * Read, change, write — under the lock. `change` edits a copy; when it throws,
 * nothing is written. Returns the catalog as written.
 */
export function changeModels(env = process.env, change) {
  return withCatalogLock(runnerDir(env), () => {
    const current = readModels(env);
    const catalog = cloneCatalog(current);
    change(catalog);
    const document = {
      schema: MODELS_SCHEMA,
      version: MODELS_VERSION,
      ...listsOf(catalog),
      ...(current.providerPriorityPersisted ? { provider_priority: current.providerPriority } : {}),
    };
    writeJsonAtomic(current.path, document);
    return { source: 'config', path: current.path, providerPriority: current.providerPriority, providerPriorityPersisted: current.providerPriorityPersisted, ...catalog };
  });
}

/** Change the global provider preference using the same lock and atomic write as candidate edits. */
export function changeProviderPriority(env = process.env, priority) {
  if (!PROVIDER_PRIORITIES.includes(priority)) throw new ModelConfigError(`priority must be one of ${PROVIDER_PRIORITIES.join(', ')}`);
  return withCatalogLock(runnerDir(env), () => {
    const current = readModels(env);
    const document = {
      schema: MODELS_SCHEMA, version: MODELS_VERSION,
      ...listsOf(current),
      provider_priority: priority,
    };
    writeJsonAtomic(current.path, document);
    return { ...current, providerPriority: priority, providerPriorityPersisted: true };
  });
}
