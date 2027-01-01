/**
 * `goals.js` — a goal: two files and a worktree under its programme.
 *
 *   ~/mc/programs/<programme>/goals/<goal>/GOAL.json   the brief, as data (`validateGoal`)
 *   ~/mc/programs/<programme>/goals/<goal>/LOG.md      one heading per session, newest last
 *   ~/mc/programs/<programme>/goals/<goal>/<repo>/     a worktree on goal/<goal>, from origin/main
 *
 * mc keeps nothing else for a goal. GOAL.json is written only by verbs (`mc
 * goal new`, `set`, `document add`, `criterion add|met|unmet`, `stage`, the
 * status verbs), each write validated: an invalid GOAL.json is never written. One
 * that does not parse is reported with its problems, never skipped.
 *
 * The readers take `list` and `read` as arguments, so the tests use a file
 * model.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';

import { writeFileAtomic } from './atomic-write.js';
import { samePr } from './merge-queue.js';
import { ARCHIVE_HOME, PROGRAMS_HOME, programsHome } from './paths.js';
import { CRITERION_KEYS_V2, criteriaCount, plain, prose, text, unknownKeys, unmetCriteria, validateCriteria, validateDocuments } from './criteria.js';
import { NAME_RE } from './plan-schema.js';
import { changePhases, readRecord } from './programme-record.js';
import { cutFromOrder, GOAL_KEYS_V2, partsOf, partsToWrite, renderGoalTextV2, validateParts } from './goal-parts.js';

export const GOAL_FILE = 'GOAL.json';
export const GOAL_SCHEMA = 'mc-goal';
/** The version a goal without one has, and the one the converters write; `mc goal new` writes 2 unless it is given `--structure 1`. */
export const GOAL_VERSION = 1;
/** The versions of GOAL.json mc reads: 1 has `goal` and `contract` as prose, 2 has numbered parts (`goal-parts.js`). */
export const GOAL_VERSIONS = Object.freeze([1, 2]);
export const LOG_FILE = 'LOG.md';
/** What a review writes in the goal's directory before it moves the goal: its verdict in the fixed form (`review-verdict.js`). */
export const REVIEW_FILE = 'REVIEW.md';
export const REVIEW_REPAIR_STOP = 'no progress: review repair limit reached';
/** The directory under a programme that holds its goals. */
export const GOALS_DIR = 'goals';
/**
 * Where a goal is in the process: its `stage`, in this order, which only
 * moves forward (`backward`). Each stage has one owner
 * (`docs/technical/mc-goals.md`): the runner's cut of a ready order, or the desk by hand, writes the goal
 * in `draft` and moves it to `build`; a build session moves it to `review`; a
 * review session to `merge` (all OK, all registered PRs sent to merge) or to
 * `desk` (a NOT OK line, with REVIEW.md in its fixed form), where one session with the
 * desk's authority over the goal and its order repairs it and moves it to `review` again; a build session
 * that finds its order wrong moves it to `desk` too. Nothing moves back to `build` (Martin, 2026-12-26). The
 * merger sets `done` when it lands. `dropped` is a goal let go without
 * landing, from any stage. Only a person, and a review's move to `desk`, go backward. `finish`
 * is read as a name for old records and nothing moves into it.
 */
export const STAGES = ['draft', 'build', 'desk', 'review', 'finish', 'merge', 'done', 'dropped'];
/**
 * The stage words files were written with before, and what each reads as:
 * `merging` was `merge` until 2026-11-03, and `plan` was `draft` until
 * 2026-11-07 (Martin: the stage names the goal's state, plan is the session
 * that writes drafts). A GOAL.json or a LOG.md heading with one reads as the
 * new word; `mc goal convert` (and the runner's `convertAfter`) rewrites a
 * GOAL.json once, and LOG.md history stays as written.
 */
const LEGACY_STAGE_WORDS = Object.freeze({ merging: 'merge', plan: 'draft' });
/** `stage` as mc names it today: a legacy word (`LEGACY_STAGE_WORDS`) read as its stage, any other word as it is. */
export function readStage(stage) {
  return Object.hasOwn(LEGACY_STAGE_WORDS, stage) ? LEGACY_STAGE_WORDS[stage] : stage;
}
/**
 * Whether a goal's stage can run now: `ready`, or a blocked merge — waiting
 * on merge recovery. Legacy blocked work outside merge is reconciled to Martin.
 * Setting a goal ready keeps its stage.
 */
export const STATUSES = ['ready', 'blocked', 'Martin'];
/** The stages a goal ends in; only a goal in one of them is archived. */
export const FINISHED = ['done', 'dropped'];
/** The statuses a goal had before stages, which `mc goal convert` (and the runner) turn into a stage (`goal-convert.js`). */
export const LEGACY_STATUSES = ['open', 'review', 'blocked', 'done', 'dropped', 'waiting'];

/** A stage's place in the order; `done` and `dropped` are both last. */
function rank(stage) {
  return stage === 'dropped' ? STAGES.indexOf('done') : STAGES.indexOf(stage);
}

/**
 * Whether going from stage `from` to `to` moves the goal backward: to an
 * earlier stage, or out of a final one. Staying is not backward.
 */
export function backward(from, to) {
  if (from === to) return false;
  if (FINISHED.includes(from)) return true;
  return rank(to) < rank(from);
}

/** `build · ready`: where a goal is, as every reader shows it. */
export function stageWords(goal) {
  return `${goal.stage} · ${goal.status}`;
}
/** Where an archived goal goes, under its programme's `goals/`: a dot-directory, so `listDirsOf` leaves it out. */
export const ARCHIVE_DIR = '.archive';
/** The file under a programme's `goals/` with one row per archived goal. */
export const GOAL_LOG_FILE = 'goal_log.md';
/** The role a goal's review session runs with: `canon/roles/review-session.md`, its `goal` part. */
export const REVIEW_ROLE = 'review-session:goal';
/** A goal has no class: builds run on the catalog's `build` list. A GOAL.json written with one still reads; it is ignored and not written back. */
export const LEGACY_GOAL_KEYS = Object.freeze(['class']);

/**
 * The labelled lines a log entry may carry, and the field each one names. An
 * entry is written `Done:`, `Comment:` and `Next:`; the Swedish labels logs
 * were written with before 2026-11-03 are still read, so no log is rewritten.
 */
const LABEL_FIELD = { Done: 'done', Comment: 'comment', Next: 'next', Gjort: 'done', Kommentar: 'comment', 'Nästa': 'next' };
const LABEL = /^(Done|Comment|Next|Gjort|Kommentar|Nästa): ?(.*)$/u;
// `## <at> · <tool> [<model>] · <stage> · <status>[ · by <role>]`; an entry written before
// stages has only a status there, and is read with `stage` null. The `by` segment names
// the session that wrote the entry, and is absent from older entries and from runner's.
const HEADING = /^## (\S+) · (\S+)(?: (\S+))? · (\S+)(?: · (\S+))?(?: · by (\S+))?$/u;
// What begins an entry: `## ` and a date. A `## ` line without one is a markdown heading in a
// session's text (a build's `## Criterion 1` section), read as part of the field it is in.
const ENTRY_START = /^## \d{4}-\d{2}-\d{2}T/u;

/** The lines of a LOG.md that begin an entry, read or not: more than `parseLog` returns is a malformed heading. */
export function entryHeadings(text) {
  return String(text ?? '').split('\n').filter((line) => ENTRY_START.test(line)).length;
}

/** The key a goal named the goals it started after by, before phases (`goal-convert.js` `phaseGoals`), named only to say so. */
export const LEGACY_AFTER = 'after';

/** GOAL.json's keys, in the order it is written. */
export const GOAL_KEYS = Object.freeze([
  'schema', 'version', 'stage', 'status', 'phase', 'repos', 'created', 'prs',
  'title', 'goal', 'contract', 'out_of_scope', 'success_criteria', 'documents',
]);
/** The prose fields `mc goal set` writes, by the word it takes for each. */
export const PROSE_FIELDS = Object.freeze({ goal: 'goal', contract: 'contract', 'out-of-scope': 'out_of_scope' });

/** The goals home of one programme: `<programsHome>/<programme>/goals`. */
export function goalsHome(programme, env = process.env) {
  return join(programsHome(env), programme, GOALS_DIR);
}

/** The directory of one goal, in a programmes home given by `home`. */
export function goalDirIn(home, programme, goal) {
  return join(home, programme, GOALS_DIR, goal);
}

/** The directory of one goal, under `programsHome(env)`. */
export function goalDir(programme, goal, env = process.env) {
  return goalDirIn(programsHome(env), programme, goal);
}

/** `<programme>/<goal>`: how a goal is named across programmes. */
export function isGoalRef(name) {
  const parts = String(name).split('/');
  return parts.length === 2 && NAME_RE.test(parts[0]) && NAME_RE.test(parts[1]);
}

/** `<repo>#<n>`: how a goal's front matter names one of its pull requests. */
export function prRef({ repo, pr }) {
  return `${repo}#${pr}`;
}

const PR_REF = /^([a-z0-9][a-z0-9-]*)#(\d+)$/u;

/** `{ repo, pr }` of `<repo>#<n>`, or null. */
export function parsePrRef(text) {
  const match = String(text ?? '').trim().replace(/^#/u, '').match(PR_REF);
  return match ? { repo: match[1], pr: Number(match[2]) } : null;
}

/**
 * What is wrong with a GOAL.json's value, field by field — everything, not the
 * first thing. `success_criteria` takes at least one criterion, each with a
 * `check` (`criteria.js`); `draft` lets a goal that has no
 * criterion yet through — `mc goal new`'s skeleton, filled by `mc goal
 * criterion add` — and nothing else. A build goal with none gets no build
 * session from the runner (`nextGoal`) and cannot go to review.
 */
export function validateGoal(value, { draft = false } = {}) {
  if (!plain(value)) return ['GOAL.json must be a JSON object'];
  const problems = [];
  // A goal written before phases has `after`: `mc goal convert` (or the runner) gives it its phase.
  const version = value.version === 2 ? 2 : 1;
  for (const key of unknownKeys(value, [...(version === 2 ? GOAL_KEYS_V2 : GOAL_KEYS), ...LEGACY_GOAL_KEYS])) problems.push(key === LEGACY_AFTER ? `${key}: goals run in phases now — mc goal convert gives it one` : `${key}: unknown key`);
  if (value.schema !== GOAL_SCHEMA) problems.push(`schema: must be "${GOAL_SCHEMA}"`);
  if (!GOAL_VERSIONS.includes(value.version)) problems.push(`version: must be ${GOAL_VERSIONS.join(' or ')}`);
  // A goal written before stages has only a status (`open`, `review`, …): `mc goal convert` (or the runner) gives it its stage.
  if (value.stage === undefined && LEGACY_STATUSES.includes(value.status)) problems.push(`stage: missing — goals have a stage now; mc goal convert gives this ${value.status} goal one`);
  else {
    if (!STAGES.includes(readStage(value.stage))) problems.push(`stage: one of ${STAGES.join(', ')}, not ${value.stage ?? 'missing'}`);
    if (!STATUSES.includes(value.status)) problems.push(`status: one of ${STATUSES.join(', ')}, not ${value.status ?? 'missing'}`);
  }
  if (!Array.isArray(value.repos) || value.repos.length === 0) problems.push('repos: at least one repository, the first being where a session starts');
  else for (const repo of value.repos) if (typeof repo !== 'string' || !NAME_RE.test(repo)) problems.push(`repos: ${repo} is not a repository name — lower-case letters, digits and hyphens`);
  if (value.created !== undefined && value.created !== null && !(typeof value.created === 'string' && Number.isFinite(Date.parse(value.created)))) problems.push('created: an ISO instant, or null');
  if (value.phase !== undefined && !isPhase(value.phase)) problems.push(`phase: a whole number from 1, not ${JSON.stringify(value.phase)}`);
  if (version === 2 && value.part !== undefined && !isPhase(value.part)) problems.push(`part: the number of the part of the order the goal is, a whole number from 1, not ${JSON.stringify(value.part)}`);
  if (version === 2 && value.documentation !== undefined && value.documentation !== true) problems.push(`documentation: true on the last goal of an order and absent on every other, not ${JSON.stringify(value.documentation)}`);
  if (version === 2 && value.i18n !== undefined && value.i18n !== true) problems.push(`i18n: true on the goal that translates an order's texts and absent on every other, not ${JSON.stringify(value.i18n)}`);
  if (value.prs !== undefined && !Array.isArray(value.prs)) problems.push('prs: an array of <repo>#<number>, possibly empty');
  else for (const ref of value.prs ?? []) if (!parsePrRef(ref)) problems.push(`prs: ${ref} is not <repo>#<number>`);
  if (!text(value.title)) problems.push('title: what the goal is, in one line');
  if (version === 2) validateParts(value, problems);
  else {
    for (const key of ['goal', 'contract', 'out_of_scope']) {
      if (value[key] !== undefined && !prose(value[key], { min: 0 })) problems.push(`${key}: an array of paragraphs, possibly empty`);
    }
  }
  validateCriteria(value.success_criteria, problems, { min: draft ? 0 : 1, what: 'a goal', keys: version === 2 ? CRITERION_KEYS_V2 : undefined });
  if (value.documents !== undefined) validateDocuments(value.documents, problems);
  return problems;
}

/** Whether `value` is a phase: a whole number from 1. */
export function isPhase(value) {
  return Number.isInteger(value) && value >= 1;
}

/**
 * A GOAL.json, as `{ stage, status, phase, repos, class, created, prs, title, goal,
 * contract, out_of_scope, success_criteria, documents }`, or `{ problems }`
 * when it does not parse or validate (`validateGoal`, as a draft: a goal with
 * no criterion yet parses). `phase` is 1 when GOAL.json has none; `part` is there
 * only on a version 2 goal that is a part of its programme's order, and
 * `documentation` and `i18n` only on the goals after its last part. `repos` is
 * in order, the first being where a session starts; `prs` is `[{ repo, pr }]`,
 * each once.
 */
export function parseGoal(text) {
  let value;
  try {
    value = JSON.parse(String(text ?? ''));
  } catch (error) {
    return { problems: [`GOAL.json is not JSON: ${error.message.replace(/\s+/gu, ' ')}`] };
  }
  const problems = validateGoal(value, { draft: true });
  if (problems.length) return { problems };
  const prs = [];
  for (const ref of (value.prs ?? []).map(parsePrRef)) if (!prs.some((other) => other.repo === ref.repo && other.pr === ref.pr)) prs.push(ref);
  const head = {
    version: value.version, stage: readStage(value.stage), status: value.status, phase: value.phase ?? 1,
    ...(value.version === 2 && value.part !== undefined ? { part: value.part } : {}),
    ...(value.version === 2 && value.documentation === true ? { documentation: true } : {}),
    ...(value.version === 2 && value.i18n === true ? { i18n: true } : {}),
    repos: [...value.repos], created: value.created ?? null,
    prs, title: value.title.trim(),
  };
  if (value.version === 2) return { ...head, ...partsOf(value) };
  return {
    ...head,
    goal: value.goal ?? [], contract: value.contract ?? [], out_of_scope: value.out_of_scope ?? [],
    success_criteria: value.success_criteria, documents: value.documents ?? [],
  };
}

/**
 * GOAL.json's text for a goal of the shape `parseGoal` gives: every key, in
 * `GOAL_KEYS`' order. Throws when the goal would not validate, so no caller
 * writes an invalid GOAL.json.
 */
export function renderGoal(goal) {
  const version = goal.version === 2 ? 2 : GOAL_VERSION;
  const head = {
    schema: GOAL_SCHEMA, version, stage: readStage(goal.stage), status: goal.status, phase: goal.phase ?? 1,
    ...(version === 2 && goal.part !== undefined ? { part: goal.part } : {}),
    ...(version === 2 && goal.documentation === true ? { documentation: true } : {}),
    ...(version === 2 && goal.i18n === true ? { i18n: true } : {}),
    repos: goal.repos,
    created: goal.created ?? null, prs: (goal.prs ?? []).map((item) => (typeof item === 'string' ? item : prRef(item))),
    title: goal.title,
  };
  const value = version === 2
    ? { ...head, ...partsToWrite(goal) }
    : { ...head, goal: goal.goal ?? [], contract: goal.contract ?? [], out_of_scope: goal.out_of_scope ?? [], success_criteria: goal.success_criteria ?? [], documents: goal.documents ?? [] };
  const problems = validateGoal(value, { draft: true });
  if (problems.length) throw new Error(`GOAL.json would not validate: ${problems.join('; ')}`);
  return `${JSON.stringify(value, null, 2)}\n`;
}

/**
 * A goal as text, the way `mc goal show` prints it and a session is briefed
 * with it: the title, the goal, contract and out of scope as paragraphs, the
 * documents, and each criterion numbered with ✓ or ✗ and its check.
 */
export function renderGoalText(goal) {
  if (goal.version === 2) return renderGoalTextV2(goal);
  const lines = [`# ${goal.title}`];
  const section = (heading, paragraphs) => {
    lines.push('', heading);
    if (!paragraphs.length) { lines.push('  none yet'); return; }
    paragraphs.forEach((paragraph, i) => { if (i) lines.push(''); lines.push(...paragraph.split('\n').map((line) => `  ${line}`)); });
  };
  section('GOAL', goal.goal ?? []);
  section('CONTRACT', goal.contract ?? []);
  section('OUT OF SCOPE', goal.out_of_scope ?? []);
  section('DOCUMENTS', (goal.documents ?? []).map((doc) => `${doc.label} — ${doc.path}`));
  const criteria = goal.success_criteria ?? [];
  const { met, all } = criteriaCount(goal);
  lines.push('', `CRITERIA ${met}/${all}`);
  if (!criteria.length) lines.push('  none yet — mc goal criterion add <programme>/<goal> --criterion "…" --check "…"');
  criteria.forEach((item, i) => {
    lines.push(`  ${i + 1} ${item.met ? '✓' : '✗'} ${item.criterion}`);
    lines.push(`      check: ${item.check}`);
  });
  return `${lines.join('\n')}\n`;
}

/** `criteria <met>/<all>`: how a goal's criteria stand, as `mc goal list` and the page say it. */
export function criteriaWords(goal) {
  const { met, all } = criteriaCount(goal);
  return `criteria ${met}/${all}`;
}

/**
 * Why a goal may not go to review, or null: it has no criterion, or one is not
 * met — named by number, with the verb that records it. A goal cut from an
 * order (`cutFromOrder`) needs none.
 */
export function unmetGoalWords(goal, name = '<programme>/<goal>') {
  // A goal cut from an order holds no criterion: its part is what is built, and review judges the build against it.
  if (!(goal.success_criteria ?? []).length && cutFromOrder(goal)) return null;
  if (!(goal.success_criteria ?? []).length) return `${name} has no criterion — mc goal criterion add ${name} --criterion "…" --check "…"`;
  const unmet = unmetCriteria(goal);
  if (!unmet.length) return null;
  return unmet.length === 1
    ? `criterion ${unmet[0]} is not met — run its check and record it with mc goal criterion met ${name} ${unmet[0]}`
    : `criteria ${unmet.join(', ')} are not met — run their checks and record each with mc goal criterion met ${name} <n>`;
}

/**
 * LOG.md's entries, in order: `[{ at, tool, model, stage, status, role, done, comment, next }]`.
 * A heading that is not one (`## <at> · <tool> [<model>] · <stage> · <status>[ · by <role>]`) is
 * skipped with its lines; one written before stages (`… · <status>`) has
 * `stage` null and the old status. `role` is the `by` segment's word, null when there is none.
 * A labelled line runs on until the next label or
 * heading, so a field may take several paragraphs. Absent fields are null.
 */
export function parseLog(text) {
  const blocks = [];
  for (const line of String(text ?? '').split('\n')) {
    if (ENTRY_START.test(line)) blocks.push({ head: line, lines: [] });
    else if (blocks.length) blocks.at(-1).lines.push(line);
  }
  return blocks.flatMap((block) => {
    const heading = block.head.match(HEADING);
    if (!heading) return [];
    const fields = { done: [], comment: [], next: [] };
    let field = null;
    for (const line of block.lines) {
      const label = line.match(LABEL);
      if (label) {
        field = LABEL_FIELD[label[1]];
        fields[field].push(label[2]);
      } else if (field) {
        fields[field].push(line);
      }
    }
    const value = (key) => {
      const joined = fields[key].join('\n').trim();
      return joined === '' ? null : joined;
    };
    return [{
      at: heading[1], tool: heading[2], model: heading[3] ?? null,
      stage: heading[5] === undefined ? null : readStage(heading[4]), status: heading[5] ?? heading[4],
      role: heading[6] ?? null,
      done: value('done'), comment: value('comment'), next: value('next'),
    }];
  });
}

/** One log entry as LOG.md writes it: its heading, then the labelled lines that are set. */
export function renderEntry(entry) {
  const who = [entry.tool, entry.model].filter(Boolean).join(' ');
  const where = entry.stage ? `${entry.stage} · ${entry.status}` : entry.status;
  const by = entry.role ? ` · by ${entry.role}` : '';
  const lines = [`## ${entry.at} · ${who} · ${where}${by}`, ''];
  if (entry.done) lines.push(`Done: ${entry.done}`);
  if (entry.comment) lines.push(`Comment: ${entry.comment}`);
  if (entry.next) lines.push(`Next: ${entry.next}`);
  return `${lines.join('\n')}\n`;
}

/** LOG.md's text with `entry` appended, newest last. `text` is the file as it is, or '' for none. */
export function appendLog(text, entry) {
  const head = String(text ?? '').replace(/\s+$/u, '');
  return `${head ? `${head}\n\n` : ''}${renderEntry(entry)}`;
}

/** The sessions a log holds: every entry but the runner's and a person's. */
export function sessions(log) {
  return log.filter((entry) => entry.tool !== 'runner' && entry.tool !== 'person').length;
}

/**
 * Every goal under every programme, in listing order, each as
 * `{ programme, goal, dir, status, phase, repos, class, created, prs, title,
 * goal_text, contract, out_of_scope, success_criteria, documents, log, problems }`
 * — `goal_text` is GOAL.json's `goal`, which `goal` (the name) would shadow.
 * A goal whose GOAL.json does not parse is listed with `problems`, and no status or phase.
 * A directory without a GOAL.json is not a goal and is skipped.
 */
export function programsGoals({ home = programsHome(), list = listDirsOf, read = readTextOrNull } = {}) {
  const goals = [];
  for (const programme of list(home)) {
    const goalsDir = join(home, programme, GOALS_DIR);
    for (const goal of list(goalsDir)) {
      const dir = join(goalsDir, goal);
      const text = read(join(dir, GOAL_FILE));
      if (text === null) continue;
      const log = parseLog(read(join(dir, LOG_FILE)) ?? '');
      const parsed = parseGoal(text);
      const base = { programme, goal, dir, log, verdict: read(join(dir, REVIEW_FILE)) };
      if (parsed.problems) {
        goals.push({ ...base, stage: null, status: null, phase: null, repos: [], created: null, prs: [], title: null, goal_text: [], contract: [], out_of_scope: [], success_criteria: [], documents: [], problems: parsed.problems });
      } else {
        const { goal: goalText, ...rest } = parsed;
        goals.push({ ...base, ...rest, goal_text: goalText ?? [], problems: [] });
      }
    }
  }
  return goals;
}

/** Active and archived goal references, used to enforce PR ownership after archival. */
export function goalReferences({ home = programsHome(), list = listDirsOf, read = readTextOrNull } = {}) {
  const refs = programsGoals({ home, list, read });
  for (const programme of list(home)) {
    const archive = join(home, programme, GOALS_DIR, ARCHIVE_DIR);
    for (const name of list(archive)) {
      const dir = join(archive, name);
      const text = read(join(dir, GOAL_FILE));
      if (text === null) continue;
      const log = parseLog(read(join(dir, LOG_FILE)) ?? '');
      const parsed = parseGoal(text);
      // `archiveGoal` adds this timestamp suffix only when an older archived
      // directory already occupies the original goal's name.
      const goal = name.replace(/-\d{8}T\d{4}$/u, '');
      refs.push(parsed.problems
        ? { programme, goal, dir, log, stage: null, status: null, prs: [], problems: parsed.problems }
        : { ...parsed, programme, goal, dir, log, problems: [] });
    }
  }
  return refs;
}

/** A goal record of `programsGoals` as the shape `parseGoal` gives, for `renderGoalText`. */
export function goalOfRecord(record) {
  return { ...record, goal: record.goal_text ?? [] };
}

/** A review's verdict line from before stages (`green <sha>` / `red <sha>`): such an entry is no build entry. */
const LEGACY_VERDICT = /^(green|red)\b.*?\b[0-9a-f]{7,40}\b/u;

/** The role words of the sessions that write a goal's change: its build, and the desk's round after a review. */
const WRITING_ROLES = Object.freeze(['build', 'desk']);
/** The stages a goal's change is written in, each with sessions the runner counts (`noProgressStreak`, `buildSessionCount`). */
export const WRITING_STAGES = Object.freeze(['build', 'desk']);

/** The sessions that write the goal's change: neither the runner, a person, nor a review. */
function buildWrote(entry) {
  if (entry.tool === 'runner' || entry.tool === 'person') return false;
  // An entry that names another role (`· by plan`, `· by review`) is no build's: a plan's stage entry moved the goal to build.
  if (entry.role && !WRITING_ROLES.includes(entry.role)) return false;
  if (entry.stage === null) return !LEGACY_VERDICT.test(String(entry.done ?? '').split('\n')[0]);
  return WRITING_STAGES.includes(entry.stage) || entry.stage === 'review';
}

/**
 * The last entry a build session or the desk's round wrote: neither the runner's nor a person's,
 * and in `build`, `desk` or the `review` it moved the goal to — a review's own entry
 * names `merge` or `desk`. An entry with a `· by <role>` other than those two is
 * no build's either. Its heading's `<tool> <model>` is the model a review of
 * the goal may not run on. Null when no build session has written one.
 */
export function lastBuildEntry(log) {
  return log.findLast(buildWrote) ?? null;
}

/**
 * The runner's entry for the merger's answer on a goal in `merge` that did
 * not land (`merger.js`): `red`, or `moved` — the head is no longer the one
 * its review judged. Either stays in `merge` for one mend session.
 */
export function redMergeText(pr, kind = 'red') {
  return `merger answered ${kind} on #${pr}`;
}

/** Whether `entry` is the runner's `redMergeText` entry. */
export function mergeAnswered(entry) {
  return entry?.tool === 'runner' && /^merger answered (red|moved) on #\d+/u.test(String(entry.done ?? ''));
}

/** Failed merge results in this merge stage since an interactive ready entry.
 * Mend sessions and their ready entries do not reset the result count. */
export function mergeFailures(log = []) {
  const entries = inStage(log, 'merge');
  const resumed = entries.findLastIndex((entry) => entry.status === 'ready'
    && (entry.tool === 'person' || entry.role === 'plan'));
  return entries.slice(resumed + 1).filter(mergeAnswered).length;
}

/** The entries at the end of `log` written in `stage`: since the goal last came to it. */
export function inStage(log, stage) {
  const out = [];
  for (let i = log.length - 1; i >= 0 && log[i].stage === stage; i -= 1) out.unshift(log[i]);
  return out;
}

/**
 * Compatibility for an older merger's `merge · ready` failure: start a mend
 * session while its last entry is the merger's answer and no PR is queued.
 * New merger failures set `merge · blocked` immediately.
 */
export function mergeRetryDue(goal, inLine = []) {
  if (goal.stage !== 'merge' || goal.status !== 'ready' || !mergeAnswered(goal.log.at(-1))) return false;
  return !(goal.prs ?? []).some((item) => inLine.some((entry) => samePr(entry, item)));
}

/** The runner's entry for a review session that ended with the goal still in `review`. */
export const REVIEW_DIED_TEXT = 'the review ended with the goal still in review';

/** Whether a review already died in the goal's current `review` (`REVIEW_DIED_TEXT`): the next one blocks it. */
export function reviewDiedBefore(log) {
  return inStage(log, 'review').some((entry) => entry.tool === 'runner' && String(entry.comment ?? '').startsWith(REVIEW_DIED_TEXT));
}

/**
 * The runner's no-progress stop for a build (`afterBuild` in run.js). Its entries are the runner's own, told by
 * the first words of their comment: a session with no progress, one not counted because a reading could not be had,
 * one that starts the count again after a run without progress, and the stop itself (status `Martin`).
 */
export const NO_PROGRESS_LIMIT = 3;
export const NO_PROGRESS_SESSION = 'no progress this session';
export const NOT_COUNTED = 'session not counted for progress';
/** The runner's entry for a session without progress while a main-red repair of one of the goal's repositories is unfinished (`afterBuild`); the pick holds the goal until that repair ends. */
export const WAITS_FOR_MAIN = `${NOT_COUNTED}: main-red repair unfinished`;
export const PROGRESS_AGAIN = 'progress again';
export const NO_PROGRESS_STOP = `no progress: three build sessions in a row met no criterion and committed nothing`;
/**
 * The runner's cap on build sessions (Martin, 2026-11-16): the fifth build session since the count began
 * (`buildSessionCount`) that ends with the goal still in `build · ready` stops it, progress or not. A session that
 * made progress with no no-progress count running gets the runner's `BUILD_SESSION` entry, so every build session the
 * runner judges leaves exactly one runner entry the count reads. The stop's comment begins `no progress:`, so the desk,
 * martin-collect and the decision pass take it up as the three-in-a-row stop.
 */
export const BUILD_SESSION_LIMIT = 5;
export const BUILD_SESSION = 'build session';
export const BUILD_SESSION_STOP = 'no progress: five build sessions without the goal leaving build';

/**
 * A build model that judges in-scope work beyond itself says so with a LOG.md entry whose Done or Comment begins
 * `declined:` (build-session.md). The runner answers it with one entry (`DECLINED_TEXT`): the session counts toward
 * neither `noProgressStreak` nor `buildSessionCount`, and the next build or repair of the goal passes by every
 * `<tool>:<model>` such an entry names while the goal's text is the one it was declined on (`declinedModels`). Its
 * second line, `Goal text: <digest>`, is that text's digest. With no candidate of the list left, the goal stops with
 * `DECLINED_STOP` and status `Martin`, which the decision pass reads as a mechanical stop (decision.md).
 */
export const DECLINED = 'declined:';
export const DECLINED_TEXT = 'declined the work — the next build goes to another model';
export const DECLINED_STOP = 'no progress: every build model declined';
const DECLINE_ENTRY = /^([^:\s]+):(\S+) declined the work — the next build goes to another model$/mu;
const DECLINE_TEXT_LINE = /^Goal text: (\S+)$/mu;

/** `<tool>:<model>`, how a decline names a candidate. */
export const modelKey = ({ tool, model }) => `${tool}:${model ?? 'default'}`;

/** Whether a session's own entry declines the work: its Done or Comment begins `declined:`. */
export function declinesWork(entry) {
  return entry.tool !== 'runner' && [entry.done, entry.comment].some((text) => String(text ?? '').startsWith(DECLINED));
}

/** The runner's entry for a declining session, `key` its `<tool>:<model>` and `digest` the goal text it declined. */
export function declinedComment(key, digest) {
  return `${key} ${DECLINED_TEXT}\nGoal text: ${digest ?? 'unread'}`;
}

/** Whether the entry is the runner's answer to a declining session. */
export function declineEntry(entry) {
  return entry.tool === 'runner' && DECLINE_ENTRY.test(String(entry.comment ?? ''));
}

/**
 * The `<tool>:<model>` keys a build of the goal passes by, in the order first declined: those its runner decline
 * entries name whose `Goal text` is `digest`, the goal's text now. An entry on another text — the text has changed
 * since — names nothing, nor does one when the text cannot be read (`digest` null).
 */
export function declinedModels(log, digest) {
  if (!digest) return [];
  const keys = [];
  for (const entry of log) {
    if (!declineEntry(entry)) continue;
    const comment = String(entry.comment);
    const [, tool, model] = comment.match(DECLINE_ENTRY);
    if (comment.match(DECLINE_TEXT_LINE)?.[1] !== digest) continue;
    const key = `${tool}:${model}`;
    if (!keys.includes(key)) keys.push(key);
  }
  return keys;
}

/** Whether the entry is a runner entry of a session judged (`NO_PROGRESS_SESSION`, `PROGRESS_AGAIN`, `BUILD_SESSION`) or left unjudged (`NOT_COUNTED`): not a session that ended without a word. */
export function noProgressEntry(entry) {
  const comment = String(entry.comment ?? '');
  return entry.tool === 'runner' && [NO_PROGRESS_SESSION, NOT_COUNTED, PROGRESS_AGAIN, BUILD_SESSION].some((word) => comment.startsWith(word));
}

/**
 * How many build sessions the runner has judged since the count began, from LOG.md: its `noProgressEntry` entries in
 * stage `build`, back to the goal's start in build (an entry in `draft`) or to the last entry by someone other than the
 * runner or a build session (a desk, decision, plan, review or person entry) that set status `ready` from another
 * status — the goal set ready after a stop. A change of stage alone (back from review) does not start it again.
 * Silent sessions are the three-silent rule's (`goalWithoutWord`) and are not counted here. In `desk` the count is of
 * the desk's sessions since the goal last came there.
 */
export function buildSessionCount(log, stage = 'build') {
  let count = 0;
  for (let i = log.length - 1; i >= 0; i -= 1) {
    const entry = log[i];
    if (entry.stage === 'draft' || (stage !== 'build' && entry.stage !== stage)) break;
    const resumed = entry.status === 'ready' && entry.tool !== 'runner' && !WRITING_ROLES.includes(entry.role) && i > 0 && log[i - 1].status !== 'ready';
    if (resumed) break;
    if (entry.stage === stage && noProgressEntry(entry)) count += 1;
  }
  return count;
}

/**
 * How many build sessions in a row ended without progress, from LOG.md: the runner's `NO_PROGRESS_SESSION`
 * entries since the last entry that is not `<stage> · ready` or the last `PROGRESS_AGAIN` entry. Sessions' own
 * entries, silent sessions' entries and `NOT_COUNTED` ones are neither counted nor a new start.
 */
export function noProgressStreak(log, stage = 'build') {
  let count = 0;
  for (let i = log.length - 1; i >= 0; i -= 1) {
    const entry = log[i];
    if (entry.stage !== stage || entry.status !== 'ready') break;
    if (entry.tool !== 'runner') continue;
    const comment = String(entry.comment ?? '');
    if (comment.startsWith(PROGRESS_AGAIN)) break;
    if (comment.startsWith(NO_PROGRESS_SESSION)) count += 1;
  }
  return count;
}

/**
 * When a goal came to its current stage, as the `at` of the first of the
 * entries at the end of the log in that stage (an entry written before
 * stages counts by its old status, for `done` and `dropped`). Null when the
 * log holds no such entry, as a stage set by hand in GOAL.json has none.
 */
export function stageSince(goal) {
  const start = stageEntryIndex(goal);
  return start === null ? null : goal.log[start].at;
}

/** The index in the log of the entry that set the goal's current stage (see `stageSince`), or null. */
export function stageEntryIndex(goal) {
  let start = null;
  const stageOf = (entry) => entry.stage ?? (FINISHED.includes(entry.status) ? entry.status : null);
  for (let i = goal.log.length - 1; i >= 0 && stageOf(goal.log[i]) === goal.stage; i -= 1) start = i;
  return start;
}

/** Whether a goal waits on a person: Martin, in any stage, and not finished. */
export function waitsOnPerson(goal) {
  return goal.status === 'Martin' && !FINISHED.includes(goal.stage);
}

/** The role a goal's mend session runs with: `canon/roles/mend-session.md`. It handles merge failures only. */
export const MEND_ROLE = 'mend-session';
/** The one session on the reds of memoro's `production`, and on its way back to main (`canon/roles/production-repair.md`). */
export const PRODUCTION_ROLE = 'production-repair';

/**
 * The role a goal's round at the desk runs with, `canon/roles/desk-round.md`: one session, unattended, with the desk's
 * authority over the goal and its part of the order. The interactive desk is `martin` and no runner starts it.
 */
export const DESK_ROLE = 'desk-round';
/** README.md as it was when the goal's latest round at the desk began, beside GOAL.json: the review reads what the round changed in the order. */
export const ORDER_BEFORE_FILE = 'ORDER-BEFORE.md';

/**
 * Whether `entry` is a review session's rejection (`prior` is the entry before it): it moved the goal from review to
 * the desk, or to build in a log from before 2026-12-26.
 */
function rejection(entry, prior) {
  return entry.role === 'review' && WRITING_STAGES.includes(entry.stage) && prior?.stage === 'review';
}

/** The first words of the runner's entry on a goal in review whose branch has no open pull request. */
export const NO_REVIEW_PR = 'in review without an open pull request';
/** The same after the goal's one round at the desk: the stop, which waits for Martin's desk. */
export const NO_REVIEW_PR_AGAIN = `${NO_REVIEW_PR} after its round at the desk`;
/** The first words of the runner's entry on a goal it returns to build because a later release changed its part. */
export const PART_CHANGED = 'its released part changed';

/**
 * Whether `entry` sent the goal from `prior` back to build as it was done before 2026-12-26, for what the desk's round
 * does now: a review's rejection (also one that named no role), or the runner's move from finish or for want of a pull
 * request. A person's move is not one, nor is a released part that changed: that is a new text, built anew.
 */
function sentBackToBuild(entry, prior) {
  if (entry.stage !== 'build') return false;
  if (entry.tool === 'runner') return prior?.stage === 'finish' || (prior?.stage === 'review' && String(entry.comment ?? '').startsWith(NO_REVIEW_PR));
  return prior?.stage === 'review' && (entry.role === 'review' || (!entry.role && entry.tool !== 'person'));
}

/** The index of the latest entry that moved the goal into draft or gave it a changed released part, or 0: the start of the goal's current count. */
function countStart(log) {
  let from = 0;
  log.forEach((entry, index) => {
    if (index > 0 && ((entry.stage === 'draft' && log[index - 1].stage !== 'draft') || (entry.tool === 'runner' && String(entry.comment ?? '').startsWith(PART_CHANGED)))) from = index;
  });
  return from;
}

/**
 * How many times review rejected the goal since its latest move into draft or its creation.
 * Used for numbering review verdicts. Moves to the retired `finish` stage are excluded.
 */
export function rejections(log) {
  const from = countStart(log);
  return log.reduce((count, entry, index) => (index >= from && rejection(entry, log[index - 1]) ? count + 1 : count), 0);
}

/**
 * How many rounds the goal has had on its present text (`countStart`): each handoff from the desk to
 * review, whatever sent it to the desk, and in a log from before 2026-12-26 each return to build. One is
 * what a goal gets (Martin, 2026-12-26).
 */
export function deskRounds(log) {
  const from = countStart(log);
  return log.reduce((count, entry, index) => {
    if (index <= from) return count;
    const before = log[index - 1];
    return (entry.stage === 'review' && before.stage === 'desk') || sentBackToBuild(entry, before) ? count + 1 : count;
  }, 0);
}

/**
 * Whether a goal in `build` belongs at the desk (a log from before 2026-12-26; the runner moves it): what last brought
 * it to `build` was a review, or the runner's move from finish or for want of a pull request. A goal a person moved to
 * build, or whose released part changed, is built there.
 */
export function isRepair(log) {
  const at = log.findLastIndex((entry, index) => entry.stage === 'build' && log[index - 1]?.stage !== 'build');
  if (at < 1) return false;
  return sentBackToBuild(log[at], log[at - 1]);
}

/**
 * The session the runner starts on `goal`, or null: a build session on
 * `build · ready` (with a criterion, or a goal that is a part), the desk's round (`repair`) on
 * `desk · ready`, a review session on `review · ready`, and a mend
 * session only on an unqueued blocked merge or `merge · ready` after a red
 * (`mergeRetryDue`). Never on `draft · ready`, on `Martin`, on `finish` (the
 * runner moves such a goal to the desk first) or on a goal that does not parse.
 * `inLine` is the merger's line.
 */
export function goalSession(goal, inLine = []) {
  if (goal.problems?.length || FINISHED.includes(goal.stage) || goal.status === 'Martin') return null;
  if (goal.status === 'blocked') {
    if (goal.stage !== 'merge') return null;
    const queued = (goal.prs ?? []).some((item) => inLine.some((entry) => samePr(entry, item)));
    return queued ? null : 'mend';
  }
  if (goal.status !== 'ready') return null;
  if (goal.stage === 'build') {
    if (noCriteria(goal)) return null;
    return isRepair(goal.log ?? []) ? 'repair' : 'build';
  }
  if (goal.stage === 'desk') return noCriteria(goal) ? null : 'repair';
  if (goal.stage === 'review') return 'review';
  if (mergeRetryDue(goal, inLine)) return 'mend';
  return null;
}

/** A programme whose goals wait for the phases below them: the order of every programme that has not opted in. */
export const SEQUENTIAL = Object.freeze({ kind: 'sequential' });

/**
 * How a programme's phases are ordered, from what `readRecord` found in its
 * directory (`undefined` is a programme read without its record): `sequential`
 * for no record and for a record whose `phases` is absent, `stated` with the
 * dependencies of its `phases.after` as `{ <phase>: [phases it waits for] }`,
 * and `invalid` for a record that is there and does not validate — which holds
 * every phase, as a `.hold.json` that does not parse still holds.
 */
export function phaseOrder(found, { finished = () => false } = {}) {
  if (found?.status === 'invalid') return { kind: 'invalid', problems: found.problems };
  const phases = found?.status === 'valid' ? found.record.phases : undefined;
  if (!phases || phases.order !== 'stated') return SEQUENTIAL;
  // What each phase waits for in other programmes and is not yet finished, resolved when the order is read; absent when nothing is.
  const outside = Object.fromEntries(Object.entries(phases.outside ?? {})
    .map(([phase, list]) => [Number(phase), list.filter((ref) => !finished(ref))])
    .filter(([, list]) => list.length));
  return {
    kind: 'stated',
    after: Object.fromEntries(Object.entries(phases.after ?? {}).map(([phase, list]) => [Number(phase), [...list]])),
    ...(Object.keys(outside).length ? { outside } : {}),
  };
}

/** `programme`'s order, read from its directory under `home` with `read` (text or null). */
export function programmeOrder(programme, { home = programsHome(), read = readTextOrNull, list = listDirsOf } = {}) {
  return phaseOrder(readRecord(join(home, programme), { read: (path) => read(path) }), { finished: (ref) => outsideFinished(ref, { home, read, list }) });
}

/**
 * Whether what a phase waits for in another programme (`phases.outside`) is finished, read under `home`:
 * `<programme>#<part>` when every goal cut from that part of its order is done or dropped, live or archived (an
 * archived goal is finished); `<programme>` when the record reads done, or it is not a draft, has a goal, live or
 * archived, and every live goal that parses is done or dropped. A programme whose directory is gone was archived
 * and is finished. A part with no goal yet, and a programme with none, are not: their work is still to be cut.
 */
export function outsideFinished(ref, { home = programsHome(), read = readTextOrNull, list = listDirsOf } = {}) {
  const [programme, partWord] = ref.split('#');
  const dir = join(home, programme);
  if (read(join(dir, 'README.md')) === null && readRecord(dir, { read: (path) => read(path) }).status === 'none' && !list(join(dir, GOALS_DIR)).length) return true;
  const goalsDir = join(dir, GOALS_DIR);
  const parsed = (base) => list(base).map((name) => read(join(base, name, GOAL_FILE))).filter((text) => text !== null && text !== undefined)
    .map((text) => parseGoal(text)).filter((goal) => !goal.problems);
  const live = parsed(goalsDir);
  const archived = parsed(join(goalsDir, ARCHIVE_DIR));
  const done = (goal) => FINISHED.includes(goal.stage);
  if (partWord !== undefined) {
    const part = Number(partWord);
    const mine = live.filter((goal) => goal.part === part);
    if (mine.length) return mine.every(done);
    return archived.some((goal) => goal.part === part);
  }
  const record = readRecord(dir, { read: (path) => read(path) });
  if (record.status === 'valid' && record.record.state === 'done') return true;
  if (record.status === 'valid' && record.record.state === 'draft') return false;
  if (!live.length && !archived.length) return false;
  return live.every(done);
}

const phaseOf = (goal) => goal.phase ?? 1;
const unfinishedOf = (goal) => !goal.problems?.length && !FINISHED.includes(goal.stage ?? goal.status);

/** Whether `phase` may start in a programme whose goals are `own` (the programme's goals only), by `order`. */
function openIn(own, order, phase) {
  if (order.kind === 'invalid') return false;
  if (order.kind === 'stated') {
    if ((order.outside?.[phase] ?? []).length) return false;
    return !(order.after[phase] ?? []).some((named) => own.some((goal) => unfinishedOf(goal) && phaseOf(goal) === named));
  }
  const unfinished = own.filter(unfinishedOf).map(phaseOf);
  return !unfinished.length || phase <= Math.min(...unfinished);
}

/**
 * Each phase of one programme's goals, and where it stands by the programme's
 * `order` — the one function every reader of the phase rule asks (`phaseOpen`,
 * the runner, `mc goal list`, the page, tidy, the desk). `phases` has one
 * entry per phase of the goals that parse, ascending: `{ phase, state, open,
 * after, outside }` where `state` is `finished` (every goal done or dropped), `current`
 * (open, with something to finish) or `waiting`, `after` the phases the
 * record states it waits for, and `outside` what it waits for in other
 * programmes and is not yet finished (`<programme>` or `<programme>#<part>`). `current` is the lowest phase with an unfinished
 * goal; `invalid` is true for a record that does not validate.
 */
export function phaseStanding(own, order = SEQUENTIAL) {
  const parsed = own.filter((goal) => !goal.problems?.length);
  const numbers = [...new Set(parsed.map(phaseOf))].sort((a, b) => a - b);
  const current = parsed.filter(unfinishedOf).map(phaseOf);
  return {
    current: current.length ? Math.min(...current) : null,
    invalid: order.kind === 'invalid',
    phases: numbers.map((phase) => {
      const finished = !parsed.some((goal) => unfinishedOf(goal) && phaseOf(goal) === phase);
      const open = openIn(parsed, order, phase);
      const outside = order.kind === 'stated' ? order.outside?.[phase] ?? [] : [];
      return { phase, state: finished ? 'finished' : open ? 'current' : 'waiting', open, after: order.kind === 'stated' ? order.after[phase] ?? [] : [],
        ...(outside.length ? { outside } : {}) };
    }),
  };
}

/**
 * The phase a programme is in, of `goals` (`programsGoals`' answer): the
 * lowest phase of its goals that parse and are not finished (`FINISHED`), or
 * null when none is left. A goal that does not parse has no phase and holds
 * nothing back. For a programme whose phases are stated it is still the lowest
 * phase with something to finish; whether a phase may start is `phaseOpen`.
 */
export function currentPhase(goals, programme) {
  const phases = goals.filter((goal) => goal.programme === programme && goal.problems.length === 0 && !FINISHED.includes(goal.stage)).map((goal) => goal.phase ?? 1);
  return phases.length ? Math.min(...phases) : null;
}

/**
 * Whether `goal` may be started, by its programme's `order` (`phaseOrder`;
 * none given is a programme whose phases are sequential): in a sequential
 * programme no goal of its programme in a lower phase is still to finish; in
 * one whose phases are stated, every goal of each phase its phase is stated to
 * wait for is done or dropped, and everything it waits for in other programmes
 * is finished (`outsideFinished`); with an invalid record never. Done and dropped
 * both finish a goal. The goals of one phase run side by side.
 */
export function phaseOpen(goal, goals, order = SEQUENTIAL) {
  if (order.kind === 'sequential') {
    const current = currentPhase(goals, goal.programme);
    return current === null || (goal.phase ?? 1) <= current;
  }
  return openIn(goals.filter((item) => item.programme === goal.programme), order, phaseOf(goal));
}

/**
 * The phases of each programme's goals, renumbered so the lowest is 1 and
 * there are no holes: `[{ goal, from, to }]` for every goal that parses and
 * whose phase changes. Goals keep their order; goals of one phase stay
 * together. What archiving the last goal of a phase asks for (`renumberPhases`).
 */
export function phaseMoves(goals) {
  const moves = [];
  const programmes = [...new Set(goals.map((goal) => goal.programme))];
  for (const programme of programmes) {
    const own = goals.filter((goal) => goal.programme === programme && goal.problems.length === 0);
    const order = [...new Set(own.map((goal) => goal.phase))].sort((a, b) => a - b);
    for (const goal of own) {
      const to = order.indexOf(goal.phase) + 1;
      if (to !== goal.phase) moves.push({ goal, from: goal.phase, to });
    }
  }
  return moves;
}

/**
 * A stated `after` with each phase renamed by `number` (old → new phase): a key
 * or a listed phase the goals no longer have (`number` has none for it) is
 * dropped, and so is a key left with an empty list. What `renumberPhases` makes
 * of the record's dependencies.
 */
export function renumberedAfter(after, number) {
  const out = {};
  for (const [key, list] of Object.entries(after ?? {})) {
    const to = number.get(Number(key));
    const named = list.map((phase) => number.get(phase)).filter((phase) => phase !== undefined);
    if (to !== undefined && named.length) out[to] = [...new Set(named)].sort((a, b) => a - b);
  }
  return out;
}

/**
 * Whether `programme`'s goals are parts of its order: one of them, live or archived, was cut from it (`cutFromOrder`).
 * The phase of such a goal is its part's number, which the record's dependencies name, so its programme's phases are
 * never renumbered and may have holes.
 */
export function partProgramme({ home, programme, list = listDirsOf, read = readTextOrNull }) {
  const goals = join(home, programme, GOALS_DIR);
  const dirs = [...list(goals).filter((name) => !name.startsWith('.')).map((name) => join(goals, name)), ...list(join(goals, ARCHIVE_DIR)).map((name) => join(goals, ARCHIVE_DIR, name))];
  return dirs.some((dir) => {
    const text = read(join(dir, GOAL_FILE));
    return text !== null && text !== undefined && cutFromOrder(parseGoal(text));
  });
}

/**
 * Renumbers the phases of `programme`'s goals under `home` (`phaseMoves`),
 * each change written by `updateGoal`. Returns the moves made. `mc goal
 * archive`, the runner's archive and `mc goal phase` call it, so the lowest
 * phase left is always 1.
 *
 * A programme whose record states its phases keeps its dependencies with the
 * phases they were stated for: every key and listed phase of `phases.after`
 * moves with its phase, a phase with no goal left that parses is taken out, and
 * the record is written once, only when it changes, after the goals — on every
 * call, also when no goal moves. No record, a record that does not state its
 * phases and an invalid record are left as they are. A programme whose goals are
 * parts of its order (`partProgramme`) is left as it is too: nothing moves.
 */
export function renumberPhases({ home, programme, list = listDirsOf, read = readTextOrNull, write = writeFileAtomic }) {
  if (partProgramme({ home, programme, list, read })) return [];
  const goals = programsGoals({ home, list: (path) => (path === home ? [programme] : list(path)), read });
  const own = goals.filter((goal) => goal.programme === programme && goal.problems.length === 0);
  const numbers = [...new Set(own.map((goal) => goal.phase))].sort((a, b) => a - b);
  const made = [];
  for (const move of phaseMoves(goals)) {
    const outcome = updateGoal({ dir: move.goal.dir, change: (goal) => ({ ...goal, phase: move.to }), read, write });
    if (!outcome.problems) made.push(move);
  }
  const order = programmeOrder(programme, { home, read });
  if (order.kind === 'stated') {
    const number = new Map(numbers.map((phase, at) => [phase, at + 1]));
    changePhases(join(home, programme), (phases) => {
      return phases.after === undefined ? phases : { ...phases, after: renumberedAfter(phases.after, number) };
    }, { read: (path) => read(path), write });
  }
  return made;
}

/** A goal's name where a runner names sessions: `goal:<programme>/<goal>`, in its current file and its runs.tsv row. */
export function goalName({ programme, goal }) {
  return `goal:${programme}/${goal}`;
}

/**
 * The goal a lane of `repos` takes next, or null: of the goals the runner
 * starts a session on (`goalSession`) and whose phase is open (`phaseOpen`), whose first repository is one of
 * `repos`, whose name is not in `held` and that `may` allows, the one whose
 * last log entry is oldest, so goals share sessions fairly. A goal with no
 * entry is oldest of all, and a tie goes to the first listed. A log stamp is a
 * fixed-width UTC minute, so stamps compare as strings. `may` is how the runner
 * leaves out a review that cannot run now, so it does not stand in front of
 * every other goal.
 */
export function nextGoal(goals, { repos = [], held = new Set(), may = () => true, inLine = [], order = () => SEQUENTIAL } = {}) {
  const lastAt = (goal) => goal.log.at(-1)?.at ?? '';
  const eligible = goals.filter((goal) => goalSession(goal, inLine) !== null
    && repos.includes(goal.repos[0]) && !held.has(goalName(goal)) && phaseOpen(goal, goals, order(goal.programme)) && may(goal));
  return eligible.reduce((oldest, goal) => (oldest === null || lastAt(goal) < lastAt(oldest) ? goal : oldest), null);
}

/**
 * Whether a goal has no criterion yet: `mc goal new`'s skeleton, which no session is started on. A goal cut from an
 * order (`cutFromOrder`) is never one: it holds no criterion and is built from its part.
 */
export function noCriteria(goal) {
  return !cutFromOrder(goal) && Array.isArray(goal.success_criteria) && goal.success_criteria.length === 0;
}

/**
 * A worktree of the repository at `bare` at `path`, on `branch`: from
 * the given start (origin/main by default), or on that branch as it is when it already exists. Gives git's
 * answer with `branch` and `existed` beside it. A directory deleted by hand
 * stays registered with git, which then refuses to add its branch anywhere, so
 * an existing branch is added after a prune.
 */
export function addBranchWorktree({ git, bare, path, branch, start = 'origin/main' }) {
  const existed = git(bare, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`]).ok;
  if (existed) git(bare, ['worktree', 'prune']);
  const added = git(bare, existed
    ? ['worktree', 'add', '-q', path, branch]
    : ['worktree', 'add', '-q', '-b', branch, path, start]);
  return { ...added, branch, existed };
}

/**
 * A goal's worktree of the repository at `bare` at `path`, on `goal/<goal>` (`addBranchWorktree`).
 * The runner makes it at a goal's first session that needs it, and again when a
 * release has taken it away; `mc goal new` makes none.
 */
export function addGoalWorktree({ git, bare, path, goal }) {
  return addBranchWorktree({ git, bare, path, branch: `goal/${goal}` });
}

/**
 * The branch a goal's worktree of `repo` is on: `goal/<goal>`, as `mc goal
 * new` makes it, or the branch it took over from a project (`mc goal
 * from-project`), whose pull request is already open on it. Read from the
 * worktree; `goal/<goal>` when it cannot say.
 */
export function goalBranch({ git, dir, goal, repo }) {
  const head = git(join(dir, repo), ['rev-parse', '--abbrev-ref', 'HEAD']);
  const name = head.ok ? head.stdout.trim() : '';
  return /^[\w./-]+$/u.test(name) && name !== 'HEAD' ? name : `goal/${goal}`;
}

/**
 * A goal's branch is made when the goal can start. A goal in a later phase got
 * its branch at `mc goal new`, before the phases ahead of it landed; when its
 * first build session starts, or it goes to `build` by a verb, each worktree whose
 * branch has no commits of its own — nothing past
 * `origin/main` — is moved to `origin/main` as it is now, which is that branch
 * made again. A branch with commits is never moved, nor one under uncommitted
 * changes `git reset --keep` will not carry. `say(repo, text)` is told what
 * happened per repository; nothing here fails. The verb supplies `exists` for
 * a goal without a checkout; the runner has already placed its worktrees.
 */
export function remakeUnbuiltBranches({ git, dir, goal, repos, say, exists }) {
  for (const repo of repos) {
    const path = join(dir, repo);
    const tell = (text) => say(repo, `goal/${goal} ${text}`);
    if (exists && !exists(path)) { tell('no worktree yet — the runner remakes the branch from origin/main at the first session'); continue; }
    const fetched = git(path, ['fetch', '-q', 'origin']);
    if (!fetched.ok) { tell(`left as it is — could not fetch (${fetched.stderr.trim() || 'git failed'})`); continue; }
    const own = git(path, ['rev-list', '--count', 'origin/main..HEAD']);
    if (!own.ok) { tell(`left as it is — no worktree at ${path}`); continue; }
    const count = Number(own.stdout.trim());
    if (count > 0) { tell(`left as it is — ${count} commit${count === 1 ? '' : 's'} of its own`); continue; }
    const behind = Number(git(path, ['rev-list', '--count', 'HEAD..origin/main']).stdout.trim());
    if (!behind) { tell('is origin/main already'); continue; }
    const moved = git(path, ['reset', '-q', '--keep', 'origin/main']);
    tell(moved.ok
      ? `remade from origin/main — it had no commits of its own, and main has ${behind} more`
      : `left as it is — ${moved.stderr.trim() || 'git reset --keep refused'}`);
  }
}

/**
 * The goal that carries `repo`'s pull request `pr` in its `prs`, of `goals`
 * (`programsGoals`' answer), or null. A pull request carries one goal; were
 * two to name it, the first listed is the one.
 */
export function goalOfPr(goals, repo, pr) {
  return goals.find((goal) => (goal.prs ?? []).some((item) => item.repo === repo && item.pr === Number(pr))) ?? null;
}

/**
 * The goals that carry `repo`'s pull request `pr` and have not reached stage
 * `merge`: draft, build or review, or a stage that cannot be read —
 * each as `{ programme, goal, name, stage }` (`stage` null when GOAL.json does
 * not parse). A goal carries it when it registers it in `prs`, or — the pull
 * request not being registered — when `head` is its branch `goal/<g>` and the
 * goal lists `repo` (a goal whose GOAL.json cannot be read lists nothing, so
 * the branch alone names it). A done or dropped goal is not asked: its
 * pull request is another door's (`isDroppedOnly`, repo.js). This is the rule
 * that a goal's pull request reaches the merger only in stage `merge`
 * (mc-goals.md, What a goal does not have).
 */
export function goalsBeforeMerge(goals, repo, pr, head = null) {
  return goals
    .filter((goal) => (goal.prs ?? []).some((item) => item.repo === repo && item.pr === Number(pr))
      || (head && head === `goal/${goal.goal}` && (goal.problems?.length || goal.repos?.includes(repo))))
    .filter((goal) => goal.problems?.length || (goal.stage !== 'merge' && !FINISHED.includes(goal.stage)))
    .map((goal) => ({ programme: goal.programme, goal: goal.goal, name: `${goal.programme}/${goal.goal}`, stage: goal.problems?.length ? null : goal.stage }));
}

/** The words that say a goal before `merge` is not handed to the merger, and what hands it over. */
export function beforeMergeLine(item) {
  return `goal ${item.name} is ${item.stage ? `in stage ${item.stage}` : 'in a stage mc cannot read (GOAL.json does not parse)'} — a goal's pull request reaches the merger only in stage merge; mc goal stage merge ${item.name} hands it over`;
}

/**
 * Where a goal's pull requests stand, from `stateOf({ repo, pr })` — GitHub's
 * `OPEN`, `MERGED` or `CLOSED`, or null when it cannot say: `{ landed, open,
 * closed, unknown }`, each a list of `<repo>#<n>`, and `done` — at least one
 * has landed, and none is open or unknown. A closed one is settled, not
 * waited for: it is listed, and a goal whose every one is closed is not done.
 * A goal with no `prs` is never done here: only the merger's answer on its
 * own branch, or a person, says so.
 */
export function prsLanded(prs, stateOf) {
  const out = { landed: [], open: [], closed: [], unknown: [] };
  for (const item of prs ?? []) {
    const state = stateOf(item);
    const key = state === 'MERGED' ? 'landed' : state === 'OPEN' ? 'open' : state === 'CLOSED' ? 'closed' : 'unknown';
    out[key].push(prRef(item));
  }
  return { ...out, done: out.landed.length > 0 && out.open.length === 0 && out.unknown.length === 0 };
}

/** GitHub's pull-request state, or null when it cannot say. */
export function prState(gh, repoPath, pr) {
  const answer = gh(repoPath, ['pr', 'view', String(pr), '--json', 'state']);
  if (!answer.ok) return null;
  try {
    const state = JSON.parse(answer.stdout || 'null')?.state;
    return ['OPEN', 'MERGED', 'CLOSED'].includes(state) ? state : null;
  } catch { return null; }
}

/**
 * A no-PR completion must account for both carried PRs and PRs on the
 * goal branch that were not registered. No answer from GitHub is not an
 * empty list. Shared by the desk's evidence-only done and runner i18n done.
 */
export function openGoalPrs({ goal, branch, repoPath, gh }) {
  const open = new Set();
  const said = answer => String(answer.stderr ?? '').trim().split('\n').at(-1) || 'gh failed';
  for (const item of goal.prs ?? []) {
    const path = repoPath(item.repo);
    if (!path) return { error: `${item.repo} is not a repository mc knows` };
    const answer = gh(path, ['pr', 'view', String(item.pr), '--json', 'state']);
    if (!answer.ok) return { error: `${prRef(item)}: ${said(answer)}` };
    let state;
    try { state = JSON.parse(answer.stdout || 'null')?.state; } catch { state = null; }
    if (!['OPEN', 'MERGED', 'CLOSED'].includes(state)) return { error: `${prRef(item)}: GitHub gave no state` };
    if (state === 'OPEN') open.add(prRef(item));
  }
  for (const repo of goal.repos ?? []) {
    const path = repoPath(repo);
    if (!path) return { error: `${repo} is not a repository mc knows` };
    const answer = gh(path, ['pr', 'list', '--state', 'open', '--head', branch, '--json', 'number']);
    if (!answer.ok) return { error: `${repo}: ${said(answer)}` };
    let listed;
    try { listed = JSON.parse(answer.stdout); } catch { listed = null; }
    if (!Array.isArray(listed) || !listed.every(pr => Number.isInteger(pr?.number))) return { error: `${repo}: GitHub gave no list of pull requests` };
    for (const pr of listed) open.add(prRef({ repo, pr: pr.number }));
  }
  return { open: [...open] };
}

/**
 * The goal whose worktree `cwd` stands in, as `{ programme, goal }`: a path
 * `<home>/<programme>/goals/<goal>/<repo>/…`. Null anywhere else. How `mc
 * publish` knows the goal of a session a person opened in a goal's worktree.
 */
export function goalOfPath(cwd, home) {
  const rel = relative(home, cwd);
  if (!rel || rel.startsWith('..')) return null;
  const [programme, dir, goal, repo] = rel.split(sep);
  if (dir !== GOALS_DIR || !repo || !NAME_RE.test(programme ?? '') || !NAME_RE.test(goal ?? '')) return null;
  return { programme, goal };
}

/**
 * The goal's GOAL.json with `repo`'s pull request `pr` added to `prs`, and
 * `entry` appended to its log; nothing written when it is already there.
 * Returns `{ added, goal }`, or `{ problems }` when GOAL.json does not parse.
 */
export function addPr({ dir, repo, pr, entry, read = readTextOrNull, write = writeFileAtomic }) {
  const path = join(dir, GOAL_FILE);
  const parsed = parseGoal(read(path) ?? '');
  if (parsed.problems) return { problems: parsed.problems };
  if (parsed.prs.some((item) => item.repo === repo && item.pr === Number(pr))) return { added: false, goal: parsed };
  const goal = { ...parsed, prs: [...parsed.prs, { repo, pr: Number(pr) }] };
  write(path, renderGoal(goal));
  if (entry) appendEntry({ dir, entry, read, write });
  return { added: true, goal };
}

/** The archive directory of one programme's goals: `<home>/<programme>/goals/.archive`. */
export function archiveDirIn(home, programme) {
  return join(home, programme, GOALS_DIR, ARCHIVE_DIR);
}

/** The time suffix `mc goal archive` gives an archived goal's directory when its name is taken there: `-YYYYMMDDTHHMM`. */
const ARCHIVE_STAMP_RE = /-\d{8}T\d{4}$/u;

/**
 * The names no new goal may take, since a goal's branch `goal/<goal>` is one per repository and a name used once has
 * had that branch: the live goals of every programme under `home` (`~/mc/programs/`), the archived goals of every
 * programme (`<programme>/goals/.archive/`), and the goals, live and archived, of every archived programme
 * (`~/mc/archive/programs/`, beside `home`). An archived name counts both as it stands and with its archive time
 * suffix taken off. Returns a Map from each name to the first goal found with it, `{ programme, where }`, `where`
 * being `live`, `archived` or `in an archived programme`. The cut and `mc goal new` read the same set.
 */
export function usedGoalNames({ home, list }) {
  const used = new Map();
  const add = (programme, where, names, stamped) => {
    for (const name of names) {
      if (name.startsWith('.')) continue;
      for (const one of stamped ? [name, name.replace(ARCHIVE_STAMP_RE, '')] : [name]) if (!used.has(one)) used.set(one, { programme, where });
    }
  };
  const programmes = list(home);
  for (const programme of programmes) add(programme, 'live', list(join(home, programme, GOALS_DIR)), false);
  for (const programme of programmes) add(programme, 'archived', list(archiveDirIn(home, programme)), true);
  const shelf = join(dirname(home), ARCHIVE_HOME, PROGRAMS_HOME);
  for (const programme of list(shelf)) {
    add(programme, 'in an archived programme', list(join(shelf, programme, GOALS_DIR)), true);
    add(programme, 'in an archived programme', list(archiveDirIn(shelf, programme)), true);
  }
  return used;
}

/**
 * The row `mc goal archive` appends to `goals/goal_log.md`: date, goal,
 * status, pull requests, and the last `Done:` the log has. A `|` in the text
 * is escaped so the row stays one table row.
 */
export function goalLogRow({ date, goal, status, prs, log }) {
  const cell = (text) => String(text ?? '—').replace(/\s*\n\s*/gu, ' ').replace(/\|/gu, '\\|');
  const done = [...(log ?? [])].reverse().find((entry) => entry.done)?.done ?? null;
  return `| ${date} | ${cell(goal)} | ${status} | ${cell((prs ?? []).map(prRef).join(' ') || '—')} | ${cell(done)} |`;
}

/** `goal_log.md`'s heading and table head, written when the file is new. */
export const GOAL_LOG_HEAD = '# Archived goals\n\nOne row per goal `mc goal archive` moved to `.archive/`.\n\n| Archived | Goal | Status | Pull requests | Last done |\n|---|---|---|---|---|\n';

/** `2026-11-01T21:30Z`: the minute a log entry is stamped with. */
export function logStamp(date) {
  return date.toISOString().replace(/:\d{2}\.\d{3}Z$/u, 'Z');
}

/** Appends `entry` to the goal's LOG.md in `dir`. */
export function appendEntry({ dir, entry, read = readTextOrNull, write = writeFileAtomic }) {
  const path = join(dir, LOG_FILE);
  write(path, appendLog(read(path) ?? '', entry));
}

/**
 * Sets the goal's `stage` and `status` in its GOAL.json and appends `entry`
 * to its LOG.md, with the stage and status the goal now has: the two writes
 * that make a change. Either left out keeps the goal's; a stage moved to
 * keeps the status given, else `ready`. Who may move a stage backward is the
 * caller's to judge (`backward`); this writes what it is given. Nothing is
 * written when GOAL.json does not parse or a value is not one of `STAGES` or
 * `STATUSES`, naming the field; it returns `{ problems }` then, and `{ goal,
 * from }` — the goal as it now is, and the stage it had — otherwise.
 */
export function setGoalState({ dir, stage, status, entry, read = readTextOrNull, write = writeFileAtomic }) {
  const problems = [];
  if (stage !== undefined && !STAGES.includes(stage)) problems.push(`stage: one of ${STAGES.join(', ')}, not ${stage}`);
  if (status !== undefined && !STATUSES.includes(status)) problems.push(`status: one of ${STATUSES.join(', ')}, not ${status}`);
  if (problems.length) return { problems };
  const path = join(dir, GOAL_FILE);
  const parsed = parseGoal(read(path) ?? '');
  if (parsed.problems) return { problems: parsed.problems };
  const nextStage = stage ?? parsed.stage;
  const nextStatus = status ?? (nextStage !== parsed.stage ? 'ready' : parsed.status);
  const goal = { ...parsed, stage: nextStage, status: nextStatus };
  write(path, renderGoal(goal));
  appendEntry({ dir, entry: { ...entry, stage: nextStage, status: nextStatus }, read, write });
  return { goal, from: parsed.stage };
}

/**
 * Changes a goal's GOAL.json by `change(goal)`, which returns the goal as it
 * is to be, or `{ problems, code, prefix }` to refuse. The result is validated before it is
 * written, so an invalid GOAL.json is never written. Returns `{ goal }` or
 * `{ problems }`.
 */
export function updateGoal({ dir, change, read = readTextOrNull, write = writeFileAtomic }) {
  const path = join(dir, GOAL_FILE);
  const text = read(path);
  if (text === null) return { problems: [`${dir} has no ${GOAL_FILE}`] };
  const parsed = parseGoal(text);
  if (parsed.problems) return { problems: parsed.problems };
  const next = change(parsed);
  if (next?.problems) return { problems: next.problems, code: next.code, prefix: next.prefix };
  let rendered;
  try { rendered = renderGoal(next); } catch (error) { return { problems: [error.message] }; }
  write(path, rendered);
  return { goal: parseGoal(rendered) };
}

/** A file's text, or null when it cannot be read. */
export function readTextOrNull(path) {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
}

/** The hold file `mc goal hold` writes in a goal's directory and `mc goal release` removes (`docs/technical/mc-goals.md`). */
export const HOLD_FILE = '.hold.json';

/**
 * The claim the runner's decision pass writes in a goal's directory while it works on it:
 * `{ pid, item, since, session_pid }` — the runner's pid, the desk item, when it was claimed, and,
 * once the decision session is spawned, that session's pid.
 */
export const DECISION_CLAIM = '.decision.json';

/**
 * The live decision claim on the goal in `dir`, as `{ pid, item, since, session_pid }`, or null: a claim
 * whose runner `pid` is not alive (`alive(pid)`), a missing file and one that does not parse are none.
 * `since` and `session_pid` are null when the claim does not carry them.
 */
export function readDecisionClaim(dir, { read = readTextOrNull, alive }) {
  let claim;
  try { claim = JSON.parse(read(join(dir, DECISION_CLAIM)) ?? ''); } catch { return null; }
  const pid = Number(claim?.pid);
  if (!Number.isInteger(pid) || pid <= 0 || !alive(pid)) return null;
  const session = Number(claim.session_pid);
  return { pid, item: claim.item ?? null, since: typeof claim.since === 'string' ? claim.since : null,
    session_pid: Number.isInteger(session) && session > 0 ? session : null };
}

/**
 * The hold on the goal in `dir`, or null when it has none. A hold file that
 * parses reads as `{ by, tool, at, reason, created }`; `created` is true only
 * for the creation hold `mc goal new` writes for a draft made without
 * `MC_HEADLESS=1` (`created: true` in the file). One that is there but does not
 * parse still holds the goal, as `{ by: null, tool: null, at: null, reason:
 * 'unreadable .hold.json', created: false }`. A missing file is no hold: `read` returns null or
 * throws for it.
 */
export function readHold(dir, read = readTextOrNull) {
  let text;
  try { text = read(join(dir, HOLD_FILE)); } catch { return null; }
  if (text === null || text === undefined) return null;
  try {
    const hold = JSON.parse(text);
    if (!hold || typeof hold !== 'object') throw new Error('not an object');
    return { by: hold.by ?? null, tool: hold.tool ?? null, at: hold.at ?? null, reason: hold.reason ?? null, created: hold.created === true };
  } catch {
    return { by: null, tool: null, at: null, reason: 'unreadable .hold.json', created: false };
  }
}

/** The names of the directories in `path`, sorted, dot-directories left out; none when it cannot be read. */
export function listDirsOf(path) {
  try {
    return readdirSync(path, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
      .map((entry) => entry.name)
      .sort();
  } catch {
    return [];
  }
}
