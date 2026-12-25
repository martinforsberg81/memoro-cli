/**
 * The cases `mc legal` prepares: one directory per legal text under `<mc home>/legal/<case>/`.
 *
 * `CASE.json` says where the case stands, `need-<n>.md` is what a session reported, `steps/` holds what each
 * finished step answered. A change to a case is made under the lock on the file as it reads then, so a need
 * reported while a step runs is never written over.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { writeFileAtomic, writeJsonAtomic } from './atomic-write.js';
import { workRoot } from './paths.js';
import { realLock } from './runner-lock.js';

/** The stages a model or the translation runtime works through; every other stage waits for someone. */
export const PREPARING = Object.freeze(['coverage', 'research', 'refute', 'draft', 'counter', 'whole', 'translate']);
export const MAX_ROUNDS = 3;
const NAME = /^[a-z0-9][a-z0-9-]{0,47}$/u;

export const legalHome = (env) => join(workRoot(env), 'legal');
export const caseDir = (env, name) => join(legalHome(env), name);
const caseFile = (env, name) => join(caseDir(env, name), 'CASE.json');

/** The need's three sections: the key, the heading, and how the refusal names what is missing. */
export const NEED_SECTIONS = Object.freeze([
  ['benefit', 'Benefit', 'what the benefit is'],
  ['data', 'What the app does with the data', 'what the app does with the data'],
  ['where', 'Where it is shown', 'where the text is shown'],
]);

export function slug(title) {
  const full = String(title).toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/gu, '')
    .replace(/[^a-z0-9]+/gu, '-').replace(/^-+|-+$/gu, '');
  if (full.length <= 48) return full;
  // A long title is cut between two words: the name is read in `mc legal list` and typed after `mc legal`.
  const cut = full.slice(0, 49);
  return cut.slice(0, cut.lastIndexOf('-') > 0 ? cut.lastIndexOf('-') : 48);
}

/** `{ name, title, benefit, data, where }`, or `{ error }` naming the first thing the need lacks. */
export function parseNeed(text) {
  const sections = new Map();
  let title = null;
  let at = null;
  for (const line of String(text ?? '').split('\n')) {
    const heading = /^(#{1,2})\s+(.*?)\s*$/u.exec(line);
    if (heading?.[1] === '#' && title === null && at === null) { title = heading[2]; continue; }
    if (heading?.[1] === '##') { at = heading[2].toLowerCase(); sections.set(at, []); continue; }
    if (at !== null) sections.get(at).push(line);
  }
  const need = {};
  for (const [key, heading, said] of NEED_SECTIONS) {
    need[key] = (sections.get(heading.toLowerCase()) ?? []).join('\n').trim();
    if (!need[key]) return { error: `the need does not say ${said} — add ## ${heading}` };
  }
  const name = title === null ? '' : slug(title);
  if (!NAME.test(name)) return { error: 'the need does not name the text — add # <name> as its first heading' };
  return { name, title, ...need };
}

export function needText({ title, benefit, data, where }) {
  return `# ${title}\n\n${NEED_SECTIONS.map(([key, heading]) => `## ${heading}\n\n${{ benefit, data, where }[key]}`).join('\n\n')}\n`;
}

export function readCase(env, name) {
  if (!NAME.test(String(name))) return null;
  let text;
  try { text = readFileSync(caseFile(env, name), 'utf8'); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  return JSON.parse(text);
}

export function listCases(env) {
  let names;
  try { names = readdirSync(legalHome(env)); } catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  return names.sort().flatMap((name) => {
    try { const found = readCase(env, name); return found ? [found] : []; }
    catch (error) { return [{ name, stage: 'unreadable', problem: error.message }]; }
  });
}

function save(env, found, now) {
  writeJsonAtomic(caseFile(env, found.name), { ...found, updated: now.toISOString() });
}

/**
 * Change a case under the lock. `change(found)` mutates the case as it reads now and returns false to write
 * nothing. Returns the case as written, or null when it does not exist or nothing was written.
 */
export function changeCase(env, name, change, { now = new Date(), lock = realLock } = {}) {
  return lock(workRoot(env), () => {
    const found = readCase(env, name);
    if (!found || change(found) === false) return null;
    save(env, found, now);
    return found;
  }, { strict: true, name: 'legal-case' });
}

/** The positions a text may rest on: his own, and those that held when another model tried to refute them. */
export const reliedOn = (positions) => positions.filter((one) => one.by === 'Martin' || one.held);

/** A fresh reading of the case from its need: after a new need, the case starts over and keeps what was decided. */
export function restart(found) {
  Object.assign(found, { stage: 'coverage', cycle: found.cycle + 1, round: 1, research_round: 1, seq: found.seq + 1, failures: 0, retry_after: null });
  for (const key of ['coverage', 'draft', 'statements', 'statements_by', 'translations', 'decision', 'change']) delete found[key];
  found.positions = reliedOn(found.positions);
  for (const one of found.objections) if (one.status === 'open' || one.status === 'standing') one.status = 'corrected';
}

/**
 * Report a need. A need for a text with an open case joins it: the same words change nothing, new words start the
 * preparation over. Returns `{ name, outcome: 'opened'|'joined'|'reopened'|'already approved'|'joined, reopens' }`.
 */
export function openCase(env, need, { now = new Date(), lock = realLock, source = 'session' } = {}) {
  const name = need.name;
  const text = needText(need);
  return lock(workRoot(env), () => {
    const dir = caseDir(env, name);
    const found = readCase(env, name);
    if (!found) {
      mkdirSync(join(dir, 'steps'), { recursive: true });
      writeFileAtomic(join(dir, 'need-1.md'), text);
      save(env, { schema: 1, name, title: need.title, source, created: now.toISOString(), stage: 'coverage', cycle: 1, round: 1, research_round: 1,
        seq: 1, steps: 0, failures: 0, retry_after: null, needs: [{ file: 'need-1.md', at: now.toISOString() }], positions: [], objections: [] }, now);
      return { name, outcome: 'opened' };
    }
    const same = found.needs.some((one) => existsSync(join(dir, one.file)) && readFileSync(join(dir, one.file), 'utf8') === text);
    if (same) return { name, outcome: found.stage === 'approved' || found.stage === 'published' ? 'already approved' : 'joined' };
    const file = `need-${found.needs.length + 1}.md`;
    writeFileAtomic(join(dir, file), text);
    found.needs.push({ file, at: now.toISOString() });
    // An approval on its way to memoro is finished before the case is read again.
    if (found.stage === 'approved') { found.reopen = true; save(env, found, now); return { name, outcome: 'joined, reopens' }; }
    const reopened = found.stage === 'published';
    restart(found);
    save(env, found, now);
    return { name, outcome: reopened ? 'reopened' : 'joined' };
  }, { strict: true, name: 'legal-case' });
}

export function needsOf(env, found) {
  return found.needs.map((one) => readFileSync(join(caseDir(env, found.name), one.file), 'utf8').trim()).join('\n\n---\n\n');
}

/** Whether Martin is asked about the case now: ready to approve, or one that needs his decision. */
export const waitsForMartin = (found) => found.stage === 'ready' || found.stage === 'decision';

const DECISION_WORDS = {
  returned: 'does not finish: one objection returned',
  rounds: 'does not finish: three rounds without a clean result',
  translation: 'does not finish: the translation is not clean',
  choice: 'asks you to decide',
};

/** The case's words in `mc legal list`. `held`: the daily ceiling holds the next step. */
export function statusOf(found, { held = false } = {}) {
  if (found.stage === 'ready') return 'ready for Martin';
  if (found.stage === 'decision') return DECISION_WORDS[found.decision?.why] ?? 'asks you to decide';
  if (found.stage === 'approved') return 'approved, on its way to memoro';
  if (found.stage === 'published') return 'approved';
  if (!PREPARING.includes(found.stage)) return `cannot be read: ${found.problem ?? found.stage}`;
  if (held && found.stage !== 'translate') return 'waits for the daily ceiling';
  if (found.stage === 'translate') return 'being translated';
  if (found.stage === 'coverage') return 'being prepared';
  if (found.stage === 'research' || found.stage === 'refute') return 'being investigated';
  if (found.stage === 'draft' && found.round === 1) return 'being written';
  return `in review, round ${found.round} of ${MAX_ROUNDS}`;
}
