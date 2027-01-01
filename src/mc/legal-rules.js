/** Read the rules in the legal system of record, at the same ref as legal cases. */
import { readCase } from './legal-case.js';
import { quoteBaseline, ruleReference, textHash } from './legal-rule-format.js';
import { gitIn, isTextPosition, memoroRef, memoroRepo } from './legal-session.js';

const ROOT = 'docs/legal/positions/';
const FIELDS = ['Rule', 'Applies', 'Asks', 'State', 'Due', 'Decided', 'Tried'];
const GROUPS = [
  ['Asks for something', ['not met', 'not settled']],
  ['Decided not to', ['decided not to']],
  ['Met', ['met']],
  ['Does not apply', ['not needed']],
];

export function rulePage(slug, text) {
  const lines = text.trimEnd().split('\n');
  const invalid = (why) => { throw new Error(`${slug}: ${why}`); };
  if (!/^# \S/u.test(lines[0]) || lines[1] !== '' || lines.length !== FIELDS.length + 2) invalid('expected a heading and seven rule lines');
  const fields = Object.fromEntries(FIELDS.map((field, i) => {
    const prefix = `- ${field}: `;
    const line = lines[i + 2];
    if (!line.startsWith(prefix) || !line.slice(prefix.length).trim()) invalid(`missing ${field}`);
    return [field.toLowerCase(), line.slice(prefix.length)];
  }));
  const [state, ...detail] = fields.state.split(' — ');
  if (!GROUPS.some(([, states]) => states.includes(state))) invalid(`unknown state ${state}`);
  const ref = ruleReference(fields.rule);
  if (!ref) invalid('Rule must link its source, clause and effective date');
  const fingerprint = quoteBaseline(fields.tried);
  if (fields.tried.includes('; quote-sha256:') && !fingerprint) invalid('invalid quoted baseline');
  return { ...fields, ...ref, slug, text, state, detail: detail.join(' — '), fingerprint };
}

/** Resolve a ref once; do not read a moving checkout or copy the whole repository. */
export function readRuleStore(env) {
  const repo = memoroRepo(env)?.checkout;
  if (!repo) throw new Error('memoro has no checkout here');
  const git = (...args) => {
    const result = gitIn(repo, args);
    if (!result.ok) throw new Error(result.stderr.trim() || `git ${args[0]} failed`);
    return result.stdout;
  };
  const head = git('rev-parse', '--verify', `${memoroRef(env)}^{commit}`).trim();
  const files = git('ls-tree', '-r', '--name-only', '-z', head, '--', ROOT).split('\0').filter((file) => file.endsWith('.md'));
  const pages = [], textPositions = [], clauses = new Set();
  for (const file of files.sort()) {
    const text = git('show', `${head}:${file}`);
    const slug = file.slice(ROOT.length, -3);
    if (isTextPosition(text)) { textPositions.push(slug); continue; }
    const page = rulePage(slug, text);
    for (const ref of page.refs) {
      if (clauses.has(ref)) throw new Error(`${slug}: more than one page for ${ref}`);
      clauses.add(ref);
    }
    pages.push(page);
  }
  return { pages, textPositions };
}

export const readRules = (env) => readRuleStore(env).pages;

export const settledRule = (page) => ['met', 'not needed', 'decided not to'].includes(page.state)
  || (page.state === 'not met' && /\b(?:Order|Action):\s*\S/u.test(page.detail));

export function ruleList(pages) {
  if (!pages.length) return 'mc: no rules have been tried\n';
  const nameWidth = Math.max(...pages.map(({ slug }) => slug.length)) + 3;
  const row = (page) => {
    const name = `  ${page.slug.padEnd(nameWidth)}`;
    if (page.state === 'decided not to') return `${name}${page.decided} — ${page.detail}`;
    if (page.state === 'met' || page.state === 'not needed') return `${name}${page.detail}`;
    return `${name}${page.state.padEnd(15)}${page.due.padEnd(15)}${page.detail}`;
  };
  return GROUPS.flatMap(([heading, states]) => {
    const matching = pages.filter(({ state }) => states.includes(state));
    return matching.length ? [heading, ...matching.map(row)] : [];
  }).join('\n') + '\n';
}

/** A named Rule line is satisfied only by a tried rule page on memoro's main. */
export function ruleOnMain(env, name) {
  const repo = memoroRepo(env)?.checkout;
  if (!repo) return false;
  gitIn(repo, ['fetch', '-q', 'origin', 'main']);
  try {
    const current = readCase(env, name);
    const page = readRules({ ...env, MC_LEGAL_REF: 'origin/main' }).find((one) => one.slug === (current?.rule?.page ?? name));
    if (!page || !page.fingerprint || page.state === 'not settled') return false;
    if (!current) return settledRule(page);
    if (!current.rule || current.pending) return false;
    if (current.stage === 'published') return settledRule(page) && page.fingerprint === current.rule.fingerprint && page.from === current.rule.from;
    return Boolean(current.stage === 'approved' && current.approval?.rule_page && textHash(page.text) === textHash(current.approval.rule_page));
  } catch { return false; }
}

const DAY = 86_400_000;
const midnight = (when) => Date.parse(new Date(when).toISOString().slice(0, 10));
const weeklyDue = (seen, today) => !Number.isFinite(Date.parse(seen)) || today - Date.parse(seen) >= 7 * DAY;

/** A successful opening records only reminders actually shown, in its existing last-open record. */
export function ruleOpening(pages, cases, now, previous = {}) {
  const today = midnight(now);
  const stamp = new Date(today).toISOString().slice(0, 10);
  const pending = pages?.filter((page) => ['not met', 'not settled'].includes(page.state)) ?? [];
  const lines = [];
  const reminders = pages ? { dated: {}, count: previous.count ?? null } : previous;
  for (const page of pending) {
    if (!/^\d{4}-\d{2}-\d{2}$/u.test(page.due)) continue;
    const due = Date.parse(page.due);
    const days = (due - today) / DAY;
    const key = `${page.slug}:${page.due}`;
    const seen = previous.dated?.[key];
    if (days > 60) continue;
    if (days > 14 && !weeklyDue(seen, today)) { reminders.dated[key] = seen; continue; }
    if (days < 0) lines.push(`Rules past their date: ${page.slug} — ${page.due}, ${-days} days ago`);
    else lines.push(`Rules with a date: ${page.slug} — ${page.due}, ${days} days, ${page.detail}`);
    reminders.dated[key] = stamp;
  }
  if (pages && weeklyDue(previous.count, today)) {
    const noOrder = pending.filter((page) => page.applies.startsWith('yes — ') && (page.due === 'applies now' || /^\d{4}-\d{2}-\d{2}$/u.test(page.due) && Date.parse(page.due) <= today)
      && !/\b(?:Order|Action):\s*\S/u.test(page.detail));
    lines.push(`Rules that apply now without an order: ${noOrder.length} — mc legal rules`);
    reminders.count = stamp;
  }
  for (const found of cases.filter((one) => one.rule && one.stage === 'stopped')) lines.push(`Legal cases stopped: ${found.name}, ${found.stop_reason ?? 'after five unusable answers'} — mc legal again ${found.name}`);
  for (const found of cases.filter((one) => one.rule && one.stage === 'ready')) lines.push(`Legal rule to decide: ${found.name} — mc legal page ${found.name}`);
  return { lines, reminders };
}

/** The independent programme reading sees both the current rows and the same computed list. */
export function ruleReviewGround(env) {
  const repo = memoroRepo(env)?.checkout;
  if (!repo) return 'The outside-rule rows and list could not be read: no memoro checkout.';
  try {
    const pinned = gitIn(repo, ['rev-parse', '--verify', `${memoroRef(env)}^{commit}`]);
    if (!pinned.ok) throw new Error('memoro ref could not be read');
    const ref = pinned.stdout.trim();
    const ground = gitIn(repo, ['show', `${ref}:docs/legal/data-ground-truth.md`]);
    if (!ground.ok) throw new Error('data-ground-truth.md could not be read');
    // Read up to the next top-level section, not the rest of the ground truth.
    const start = ground.stdout.indexOf('## What we are');
    const end = ground.stdout.indexOf('\n## ', start + 1);
    if (start < 0) throw new Error('What we are rows are absent');
    return [ground.stdout.slice(start, end < 0 ? undefined : end), ruleList(readRules({ ...env, MC_LEGAL_REF: ref }))].join('\n\n');
  } catch (error) { return `The outside-rule rows and list could not be read: ${error.message}`; }
}
