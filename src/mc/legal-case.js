/**
 * The cases of `mc legal`: one directory per legal text or outside rule under `<mc home>/legal/<case>/`.
 *
 * `CASE.json` says where the case stands, `need-<n>.md` is what a session reported, `steps/` holds each reading
 * and translation as it was answered. A text case moves only when the desk moves it:
 *
 *   need → written → read → ready → approved → published
 *
 * Nothing here starts a session by itself. A change to a case is made under the lock on the file as it reads
 * then, so a need reported while the desk works is never written over.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { parseRuleNeed, sameRefs, overlaps, fingerprint } from './legal-rule-format.js';
import { readRuleStore, settledRule } from './legal-rules.js';
import { gitIn, memoroRef, memoroRepo } from './legal-session.js';
import { writeFileAtomic, writeJsonAtomic } from './atomic-write.js';
import { workRoot } from './paths.js';
import { realLock } from './runner-lock.js';

/** The stages in which the desk still has work on the case. */
export const OPEN = Object.freeze(['need', 'written', 'read', 'ready']);
/** The readings of one round. A round that needs more is said to Martin, and a new one starts on a stated reason. */
export const MAX_READINGS = 3;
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
  if (sections.has('rule') || sections.has('why it is raised') || sections.has('changed facts')) {
    const rule = parseRuleNeed((sections.get('rule') ?? []).join('\n'), (sections.get('why it is raised') ?? []).join('\n'), (sections.get('changed facts') ?? []).join('\n'));
    if (rule.error) return rule;
    const name = title === null ? '' : slug(title);
    if (!NAME.test(name)) return { error: 'the need does not name the rule — add # <name> as its first heading' };
    return { name, title, rule };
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

export function needText({ title, benefit, data, where, rule }) {
  if (rule) return `# ${title}\n\n## Rule\n\n${rule.reference}\n> ${rule.quote}\n\n## Why it is raised\n\n${rule.why}\n${rule.facts ? `\n## Changed facts\n\n${rule.facts}\n` : ''}`;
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

/** What the desk wrote, read and translated, in the order it is made; a new round or a reopened case drops it. */
const WORK = ['text', 'reading', 'statements', 'translations'];

/** Start the case's work over from its needs: what was approved before stays in memoro, not here. */
export function reopen(found) {
  for (const key of WORK) delete found[key];
  delete found.unread_need;
  delete found.shown;
  for (const one of found.objections) if (one.status === 'open') one.status = 'closed';
  Object.assign(found, { stage: 'need', cycle: found.cycle + 1, readings: 0, seq: found.seq + 1 });
}

/**
 * Report a need. It waits for the desk and starts nothing. A need for a text with an open case joins it: the same
 * words change nothing, new words are marked for the desk to take in before the text can be approved. Returns
 * `{ name, outcome: 'opened'|'joined'|'reopened'|'already approved'|'joined, reopens' }`.
 */
export function openCase(env, need, { now = new Date(), lock = realLock, source = 'session', refresh = true } = {}) {
  if (need.rule) return openRuleCase(env, need, { now, lock, source, refresh });
  const name = need.name;
  const text = needText(need);
  return lock(workRoot(env), () => {
    const dir = caseDir(env, name);
    const found = readCase(env, name);
    if (!found) {
      mkdirSync(join(dir, 'steps'), { recursive: true });
      writeFileAtomic(join(dir, 'need-1.md'), text);
      save(env, { schema: 2, name, title: need.title, source, created: now.toISOString(), stage: 'need', cycle: 1, readings: 0,
        seq: 1, steps: 0, needs: [{ file: 'need-1.md', at: now.toISOString() }], objections: [], rounds: [] }, now);
      return { name, outcome: 'opened' };
    }
    if (found.rule) return { error: `${name} is a rule case, not a text case` };
    const done = found.stage === 'approved' || found.stage === 'published';
    const same = found.needs.some((one) => existsSync(join(dir, one.file)) && readFileSync(join(dir, one.file), 'utf8') === text);
    if (same && found.stage !== 'dropped') return { name, outcome: done ? 'already approved' : 'joined' };
    if (!same) {
      const file = `need-${found.needs.length + 1}.md`;
      writeFileAtomic(join(dir, file), text);
      found.needs.push({ file, at: now.toISOString() });
    }
    // An approval on its way to memoro is finished before the case is opened again.
    if (found.stage === 'approved') { found.reopen = true; save(env, found, now); return { name, outcome: 'joined, reopens' }; }
    if (found.stage === 'published' || found.stage === 'dropped') { reopen(found); save(env, found, now); return { name, outcome: 'reopened' }; }
    if (found.stage !== 'need') found.unread_need = true;
    found.seq += 1;
    save(env, found, now);
    return { name, outcome: 'joined' };
  }, { strict: true, name: 'legal-case' });
}

/** One case for a linked clause, irrespective of how the report was titled. A seed has no fabricated baseline. */
function openRuleCase(env, need, { now, lock, source, refresh }) {
  const checkout = memoroRepo(env)?.checkout;
  if (refresh && checkout && memoroRef(env) === 'origin/main') gitIn(checkout, ['fetch', '-q', 'origin', 'main']);
  return lock(workRoot(env), () => {
    const { pages, textPositions } = readRuleStore(env);
    const related = pages.filter((page) => overlaps(page.refs, need.rule.refs));
    const cases = listCases(env).filter((one) => one.rule && overlaps(one.rule.refs, need.rule.refs));
    if (related.length > 1 || cases.length > 1 || [...related, ...cases.map((one) => one.rule)].some((one) => !sameRefs(one.refs, need.rule.refs))) {
      return { error: 'report the same complete set of linked clauses as the existing rule page or case' };
    }
    const page = related[0];
    const found = cases[0];
    const desired = page?.slug ?? need.name;
    const occupied = readCase(env, desired) || (!page && (pages.some((one) => one.slug === desired) || textPositions.includes(desired)));
    const name = found?.name ?? (occupied ? `${desired.slice(0, 35)}-${fingerprint(need.rule.refs.join('\n')).slice(0, 12)}` : desired);
    const rule = { ...need.rule, page: page?.slug ?? found?.rule.page ?? name, prior: page?.text ?? null };
    // The rule's own words and date are compared here. Whether two accounts of changed facts mean the same is for the readers.
    const sameRule = (one) => one && one.fingerprint === rule.fingerprint && one.from === rule.from;
    const same = (one) => sameRule(one) && one.facts.includes(rule.facts);
    if (found?.stage === 'dropped') return { name, outcome: 'dropped' };
    if (found && found.stage !== 'published' && (same(found.pending) || same(found.rule))) return { name, outcome: found.stage === 'stopped' ? 'stopped — mc legal again' : 'joined rule' };
    if (page && settledRule(page) && page.fingerprint === rule.fingerprint && page.from === rule.from && (!found || found.stage === 'published') && (!rule.facts || found?.facts_read?.includes(rule.facts))) {
      return { name: page.slug, outcome: `already answered: ${page.state}` };
    }
    if (readCase(env, name) && !found) return { error: `${name} is already a different case` };
    const dir = caseDir(env, name);
    const current = found ?? { schema: 2, name, title: need.title, source, created: now.toISOString(), stage: 'need', cycle: 0, readings: 0, seq: 0, steps: 0, needs: [], objections: [], rounds: [] };
    mkdirSync(join(dir, 'steps'), { recursive: true });
    const file = `need-${current.needs.length + 1}.md`;
    writeFileAtomic(join(dir, file), needText(need));
    current.needs.push({ file, at: now.toISOString() });
    if (['approved', 'stopped'].includes(current.stage) || (current.stage === 'ready' && sameRule(current.rule))) {
      current.pending = sameRule(current.pending) ? withFacts(current.pending, rule.facts)
        : current.stage === 'stopped' && sameRule(current.rule) ? withFacts(current.rule, rule.facts) : rule;
      save(env, current, now);
      return { name, outcome: current.stage === 'stopped' ? 'stopped — mc legal again' : 'joined, reopens' };
    }
    // More facts about a rule being read join the round and its readings; they never start it over.
    if (['need', 'written'].includes(current.stage) && sameRule(current.rule)) {
      current.rule = withFacts(current.rule, rule.facts);
      save(env, current, now);
      return { name, outcome: 'joined rule' };
    }
    resetRule(current, rule);
    save(env, current, now);
    return { name, outcome: found ? 'reopened rule' : 'opened rule' };
  }, { strict: true, name: 'legal-case' });
}

const withFacts = (rule, facts) => ({ ...rule, facts: [rule.facts, facts].filter(Boolean).join('\n\n') });

export function resetRule(found, rule) {
  for (const key of ['proposal', 'counter', 'approval', 'publication', 'shown', 'failure', 'pending', 'dropped', 'stop_reason']) delete found[key];
  Object.assign(found, { rule, stage: 'need', cycle: found.cycle + 1, readings: 0, seq: found.seq + 1, failures: 0 });
}

export function needsOf(env, found) {
  return found.needs.map((one) => readFileSync(join(caseDir(env, found.name), one.file), 'utf8').trim()).join('\n\n---\n\n');
}

/** Whether the desk has work on the case: a text to write, have read, translate or show Martin. */
export const waitsForDesk = (found) => !found.rule && OPEN.includes(found.stage);

export const openObjections = (found) => (found.objections ?? []).filter((one) => one.status === 'open');
export const standingObjections = (found) => (found.objections ?? []).filter((one) => one.status === 'standing' && one.cycle === found.cycle);

/** The case's words in `mc legal list`. */
export function statusOf(found) {
  if (found.rule) {
    if (found.stage === 'need') return 'rule to prepare';
    if (found.stage === 'written') return 'rule to counter-read';
    if (found.stage === 'ready') return 'rule ready for Martin';
    if (found.stage === 'stopped') return `stopped: ${found.stop_reason ?? 'after five unusable answers'}`;
    if (found.stage === 'approved') return 'rule decision on its way to memoro';
    if (found.stage === 'published') return 'rule published';
  }
  const more = found.unread_need ? ' — a new need to take in' : '';
  if (found.stage === 'need') return 'needs a text';
  if (found.stage === 'written') return `written, not read yet${more}`;
  if (found.stage === 'read') {
    const open = openObjections(found).length;
    return `${open ? `read, ${open} objection${open === 1 ? '' : 's'} to answer` : 'read, to translate'}${more}`;
  }
  if (found.stage === 'ready') return `ready to show Martin${more}`;
  if (found.stage === 'approved') return 'approved, on its way to memoro';
  if (found.stage === 'published') return 'approved';
  if (found.stage === 'dropped') return `dropped: ${found.dropped?.reason ?? ''}`.trim();
  return `cannot be read: ${found.problem ?? `stage ${found.stage} is none of mc legal's`}`;
}
