/**
 * From a stored approval to memoro: one pull request with the approval record (what Martin decided for the text
 * and the page he read are in it), the positions it rests on and,
 * where the text already stands in the app and its statements hold, the changed wording. Everything is made from
 * what the case stored when Martin approved it, so a run that fails is made again without him, and a second run
 * finds the pull request the first one opened.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { caseDir, changeCase, readCase, reopen, resetRule } from './legal-case.js';
import { readRules, rulePage } from './legal-rules.js';
import { overlaps, textHash } from './legal-rule-format.js';
import { approvalPath, fileHash, readStatements } from './legal-check.js';
import { PLACE_RULE, PLACE_SHAPE, placeProblem, putWording } from './legal-place.js';
import { LEGAL_LOCALES as LOCALES, askModel, gitIn, isTextPosition, memoroRepo, memoroSnapshot } from './legal-session.js';
import { mergesPath, parseQueue, queuedFor } from './merge-queue.js';
import { queueMerge } from './merger.js';
import { workRoot } from './paths.js';

const RETRY_MS = 5 * 60_000;
const RETRY_MAX_MS = 6 * 60 * 60_000;
const WATCH_MS = 15 * 60_000;

const positionPath = (slug) => `docs/legal/positions/${slug}.md`;

/** Whether memoro's main holds the case's approval record. Fetches first; offline reads what is there. */
export function approvalOnMain(env, name, { git = gitIn } = {}) {
  const repo = memoroRepo(env)?.checkout;
  if (!repo) return { read: false, reason: 'memoro has no checkout here' };
  git(repo, ['fetch', '-q', 'origin', 'main']);
  if (!git(repo, ['rev-parse', '--verify', 'origin/main^{commit}']).ok) return { read: false, reason: 'memoro has no origin/main' };
  const shown = git(repo, ['show', `origin/main:${approvalPath(name)}`]);
  return { read: true, record: shown.ok ? shown.stdout : null };
}

// ------------------------------------------------------------------------ the record

const quoted = (value) => String(value).split('\n').map((line) => `> ${line}`).join('\n');

export function approvalRecord(name, approval) {
  const units = approval.units.map((unit) => `### ${unit.id}\n\n${LOCALES.map((locale) => `**${locale}**\n\n${quoted(unit[locale])}`).join('\n\n')}`).join('\n\n');
  const statements = (approval.statements ?? []).map((one) => ({ id: one.id, statement: one.statement, built: one.built, files: Object.keys(one.files) }));
  const removes = approval.removes ?? [];
  // memoro's gate reads this block: a text whose hash no longer matches it is not the approved one.
  const data = {
    case: name, approval: approval.id, approved: approval.at.slice(0, 10), by: 'Martin', kind: approval.kind, where: approval.where,
    units: approval.units.map((unit) => ({
      id: unit.id,
      ...Object.fromEntries(LOCALES.map((locale) => [locale, unit[locale]])),
      sha256: Object.fromEntries(LOCALES.map((locale) => [locale, createHash('sha256').update(unit[locale]).digest('hex')])),
    })),
    statements: statements.map(({ id, statement, files }) => ({ id, statement, files })),
    ...(removes.length ? { removes: removes.map((one) => one.key) } : {}),
  };
  return [
    `# ${approval.title}`,
    '',
    `Approval: ${approval.id}`,
    `Approved: ${approval.at.slice(0, 10)} by Martin${approval.words ? `, in his words: “${approval.words}”` : ''}`,
    `Kind: ${approval.kind}`,
    `Written by: ${approval.written_by?.tool ?? '-'} ${approval.written_by?.model ?? '-'}`,
    '',
    '## What the user gets', '', approval.benefit, '',
    '## What happens to their data', '', approval.data, '',
    '## Where the text is shown', '', approval.where, '',
    '## What covers the rest', '', approval.covered, '',
    '## The text', '', units, '',
    ...(statements.length ? ['## What the text states about the app', '', statements.map((one) => `- ${one.id}: ${one.statement} — ${one.built ? one.files.map((file) => `\`${file}\``).join(', ') : 'not built when approved'}`).join('\n'), ''] : []),
    ...(removes.length ? ['## Texts the app no longer shows once built', '', removes.map((one) => `- \`${one.key}\``).join('\n'), ''] : []),
    ...(approval.standing?.length ? ['## Objections Martin approved over', '', approval.standing.map((one) => `- ${one.unit}: ${one.misled || one.about || one.requirement} — declined because: ${one.declined_because}`).join('\n'), ''] : []),
    ...(approval.decided?.length ? ['## Decided by Martin for this text', '', approval.decided.map((one) => `- ${one.question} ${one.decision} In his words: “${one.words}” (${one.at})`).join('\n'), ''] : []),
    '## Positions', '', approval.positions.length ? approval.positions.map((one) => `- [${one.slug}](../positions/${one.slug}.md)`).join('\n') : 'No new position: the case is covered by what was approved before.', '',
    '## The need', '', approval.need.map((one) => quoted(one.trim())).join('\n\n'), '',
    ...(approval.page ? ['## The page Martin read', '', quoted(approval.page.trim()), ''] : []),
    '## As data', '', '```json', JSON.stringify(data, null, 2), '```', '',
  ].join('\n');
}

export function positionPage(name, approval, position) {
  return [
    `# ${position.question}`,
    '',
    `Position: ${position.position}`,
    ...(position.facts ? ['', `Facts it rests on: ${position.facts}`] : []),
    ...(position.sources?.length ? ['', '## Sources', '', ...position.sources.map((source) => `- <${source.url}> — ${source.quote ?? ''}`)] : []),
    '',
    `Approved: ${approval.at.slice(0, 10)}, with the case \`${name}\`.`,
    '',
  ].join('\n');
}

/** The page of an earlier position that Martin decided against: later cases start from what is on these pages. */
const replacedPage = (slug, name, approval) => `# ${slug}\n\nNo longer applies. Martin decided otherwise with the case \`${name}\`, ${approval.at.slice(0, 10)}: see [its approval record](../approvals/${name}.md).\n`;

/**
 * The positions' pages. What Martin decided for one text stays in that text's record and makes no page; a page
 * that stood for a position he decided against says where his decision is.
 */
function writePositions(tree, name, approval) {
  const own = new Set(approval.positions.map((one) => one.slug));
  const replaced = (approval.decided ?? []).flatMap((one) => one.replaces ?? []).filter((slug) => !own.has(slug) && existsSync(join(tree, positionPath(slug))));
  // An approval prepared before a rule was recorded must not overwrite that rule.
  for (const slug of [...own, ...replaced]) {
    const path = join(tree, positionPath(slug));
    if (existsSync(path) && !isTextPosition(readFileSync(path, 'utf8'))) throw new Error(`${slug} is a rule page, not a text-case position`);
  }
  if (approval.positions.length || replaced.length) mkdirSync(join(tree, 'docs/legal/positions'), { recursive: true });
  for (const one of approval.positions) writeFileSync(join(tree, positionPath(one.slug)), positionPage(name, approval, one));
  for (const slug of replaced) writeFileSync(join(tree, positionPath(slug)), replacedPage(slug, name, approval));
}

/**
 * Put the approved wording at each place the app already shows the text. A place that already holds it is left as
 * it is. Returns the places that hold neither the old words nor the new.
 */
export function replaceWording(tree, units) {
  const lost = [];
  for (const unit of units) {
    for (const locale of LOCALES) {
      const place = unit.replaces?.[locale];
      if (place && !putWording(tree, place, unit[locale])) lost.push({ id: unit.id, locale, file: place.file });
    }
  }
  return lost;
}

// ------------------------------------------------------------------- the pull request

function realGh(args, cwd) {
  const done = spawnSync('gh', args, { cwd, encoding: 'utf8' });
  return { ok: done.status === 0, stdout: done.stdout || '', stderr: done.stderr || done.error?.message || '' };
}

function queued(env, repo, pr) {
  let text = null;
  try { text = readFileSync(mergesPath(workRoot(env)), 'utf8'); } catch { return false; }
  return Boolean(queuedFor(parseQueue(text), repo, pr));
}

const must = (done, what) => {
  if (!done.ok) throw new Error(`${what}: ${String(done.stderr || done.stdout).trim().slice(-300)}`);
  return done.stdout.trim();
};

/**
 * Whether the new wording goes into the app now. It does while its statements hold: as the case's own reading
 * saw the code, or by a check of them when that code has changed since. Otherwise the record stands alone and
 * the words wait for the build, which places them.
 */
async function releasable({ name, approval, tree, env, ask, snapshot }) {
  if (!approval.units.some((unit) => unit.replaces)) return { release: false };
  const statements = approval.statements ?? [];
  if (!statements.length) return { release: true };
  if (statements.some((one) => !one.built)) return { release: false };
  if (statements.every((one) => Object.entries(one.files).every(([file, hash]) => fileHash(tree, file) === hash))) {
    return { release: true };
  }
  const checked = await readStatements({ name, statements, units: approval.units, dir: snapshot(env).dir, ask, avoid: approval.written_by?.tool ?? null });
  return { release: checked.statements.every((one) => one.holds) };
}

/** A branch off main with the record, pushed; the pull request is opened unless one is already open. */
async function buildBranch({ name, approval, env, repo, branch, openPr, git, gh, ask, snapshot }) {
  const tree = join(caseDir(env, name), 'work', 'publication');
  git(repo, ['worktree', 'remove', '--force', tree]);
  git(repo, ['worktree', 'prune']);
  mkdirSync(dirname(tree), { recursive: true });
  must(git(repo, ['worktree', 'add', '--force', '-q', '-B', branch, tree, 'origin/main']), 'the worktree could not be made');
  try {
    let body;
    let title;
    if (approval.rule_page) {
      const slug = approval.rule_slug ?? name;
      const path = join(tree, positionPath(slug));
      const before = existsSync(path) ? readFileSync(path, 'utf8') : null;
      if ((before === null) !== (approval.prior === null) || (before !== null && textHash(before) !== textHash(approval.prior))) throw new Error(`${name}: the rule page changed since the reading`);
      const parsed = rulePage(slug, approval.rule_page);
      const others = readRules({ ...env, MC_LEGAL_MEMORO: tree, MC_LEGAL_REF: 'HEAD' });
      if (others.some((page) => page.slug !== slug && overlaps(page.refs, parsed.refs))) throw new Error(`${name}: another page holds this clause`);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, approval.rule_page);
      title = `Legal: rule ${name}`;
      body = `The rule decision recorded by mc legal (${approval.id}) on ${approval.at.slice(0, 10)}. The counter-read page is published as stored, without changing any legal text.`;
    } else {
      const { release } = await releasable({ name, approval, tree, env, ask, snapshot });
      const lost = release ? replaceWording(tree, approval.units) : [];
      if (lost.length) return { lost };
      mkdirSync(join(tree, 'docs/legal/approvals'), { recursive: true });
      writeFileSync(join(tree, approvalPath(name)), approvalRecord(name, approval));
      writePositions(tree, name, approval);
      const words = release || !approval.units.some((unit) => unit.replaces)
        ? 'and, where the app already shows the text, the new wording.'
        : `The new wording is not placed: the code does not yet do all the text states. The build places it.`;
      body = `Martin approved the text \`${name}\` on ${approval.at.slice(0, 10)} (approval ${approval.id}), recorded by the desk with \`mc legal approve\`.\n\nThis pull request is made from the stored approval: the record in \`${approvalPath(name)}\`, the positions it rests on ${words}\n`;
      title = `Legal: approved text ${name}`;
    }
    must(git(tree, ['add', '-A']), 'git add');
    must(git(tree, ['commit', '-q', '-m', approval.rule_page ? `Record the legal rule ${name}` : `Record the approval of the legal text ${name}`]), 'git commit');
    must(git(tree, ['push', '-q', '--force', 'origin', branch]), 'git push');
    if (openPr) return { pr: openPr };
    const url = must(gh(['pr', 'create', '--head', branch, '--base', 'main', '--title', title, '--body', body], tree), 'gh pr create').split('\n').at(-1);
    const number = Number(/\/pull\/(\d+)/u.exec(url)?.[1]);
    if (!number) throw new Error(`gh pr create named no pull request: ${url}`);
    return { pr: { number, url } };
  } finally {
    git(repo, ['worktree', 'remove', '--force', tree]);
  }
}

/**
 * Where the lost places' wording stands now; the approved words are never touched. An answer that does not name one
 * occurrence on memoro's main for each lost place is a broken reading: it is told to the next one.
 */
async function relocate({ name, found, env, ask, snapshot }) {
  const { dir } = snapshot(env);
  const lost = found.publication.relocate;
  const { answer } = await ask({ name, step: 'relocate', cls: 'decision', prompt: { dir, text: [
    'STEP: relocate',
    `Martin has approved new wording for a text the app shows. The old wording is not where it was. memoro's main is copied, read-only, at ${dir}: find there, for each lost place, the file and the exact words that stand there now, which may already be the approved ones. ${PLACE_RULE} Change no wording of your own.`,
    '', 'Answer with one JSON object in a ```json block: { "places": [ { "id": "<unit id>", "locale": ' + LOCALES.map((one) => `"${one}"`).join(' | ') + ', "place": ' + PLACE_SHAPE + ' } ] }', '',
    'The lost places:', JSON.stringify(lost, null, 1), '', `Why they are lost: ${found.publication.last_error}`, '', 'The approved units, with the places as they were:', JSON.stringify(found.approval.units, null, 1),
  ].join('\n') } });
  const units = structuredClone(found.approval.units);
  for (const { id, locale } of lost) {
    const place = (Array.isArray(answer.places) ? answer.places : []).find((one) => one?.id === id && one.locale === locale)?.place;
    const problem = placeProblem(place, dir);
    if (problem) throw new Error(`the reading did not find ${id} (${locale}): ${problem}`);
    units.find((one) => one.id === id).replaces[locale] = place;
  }
  return units;
}

/** Whether an approved case has something to do now. */
export function publicationDue(found, now) {
  if (found.stage !== 'approved') return false;
  const at = found.publication?.retry_after ?? found.publication?.next_check;
  return !at || Date.parse(at) <= now.getTime();
}

/**
 * Take an approved case one step towards memoro's main. Returns `{ state: 'landed'|'queued'|'failed'|'relocated' }`
 * or null when the case is not an approved one.
 */
export async function publishApproval(name, { env, now = () => new Date(), deps = {} }) {
  const found = readCase(env, name);
  if (found?.stage !== 'approved') return null;
  const git = deps.git ?? gitIn;
  const gh = deps.gh ?? realGh;
  const save = (publication, change = () => {}) => changeCase(env, name, (current) => {
    if (current.approval?.id !== found.approval.id) return false;
    current.publication = publication;
    change(current);
    return true;
  }, { now: now() });
  const later = (ms) => new Date(now().getTime() + ms).toISOString();
  const attempts = found.publication?.attempts ?? 0;
  try {
    const memoro = memoroRepo(env);
    let landed;
    if (found.rule) {
      if (!memoro) throw new Error('memoro has no checkout here');
      git(memoro.checkout, ['fetch', '-q', 'origin', 'main']);
      const shown = git(memoro.checkout, ['show', `origin/main:${positionPath(found.approval.rule_slug ?? name)}`]);
      landed = shown.ok && textHash(shown.stdout) === textHash(found.approval.rule_page);
    } else {
      const main = approvalOnMain(env, name, { git });
      if (!main.read) throw new Error(main.reason);
      landed = main.record?.includes(`Approval: ${found.approval.id}`);
    }
    if (landed) {
      save({ ...found.publication, state: 'landed', next_check: null, retry_after: null, last_error: null }, (current) => {
        current.stage = 'published';
        if (current.pending) resetRule(current, { ...current.pending, prior: current.approval.rule_page });
        if (current.reopen) { delete current.reopen; reopen(current); }
      });
      return { state: 'landed' };
    }
    const ask = deps.ask ?? ((call) => askModel({ ...call, env }));
    const snapshot = deps.snapshot ?? memoroSnapshot;
    if (found.publication?.relocate) {
      const units = await relocate({ name, found, env, ask, snapshot });
      save({ ...found.publication, relocate: null }, (current) => { current.approval.units = units; });
      return { state: 'relocated' };
    }
    const branch = `legal/${name}-${found.approval.id}`;
    const listed = JSON.parse(must(gh(['pr', 'list', '--head', branch, '--state', 'all', '--json', 'number,url,state,mergeable'], memoro.checkout), 'gh pr list') || '[]');
    // A merged pull request whose record is not read from main yet is waited for, never made again.
    const merged = listed.find((one) => one.state === 'MERGED');
    if (merged) { save({ state: 'queued', attempts, pr: merged.number, url: merged.url, branch, next_check: later(WATCH_MS) }); return { state: 'queued', pr: merged.number }; }
    const open = listed.find((one) => one.state === 'OPEN') ?? null;
    let pr = open;
    if (!open || open.mergeable === 'CONFLICTING') {
      const built = await buildBranch({ name, approval: found.approval, env, repo: memoro.checkout, branch, openPr: open, git, gh, ask, snapshot });
      if (built.lost) {
        const where = built.lost.map((one) => `${one.id} (${one.locale}, ${one.file})`).join(', ');
        save({ state: 'pending', attempts: attempts + 1, relocate: built.lost, retry_after: later(Math.min(RETRY_MS * 2 ** attempts, RETRY_MAX_MS)), last_error: `the old wording is not where it was: ${where}` });
        return { state: 'failed', problem: `the old wording is not where it was: ${where}` };
      }
      pr = built.pr;
    }
    if (!queued(env, 'memoro', pr.number)) (deps.queue ?? queueMerge)({ root: workRoot(env), repo: 'memoro', repoPath: memoro.path, pr: pr.number, branch, now: now(), env });
    save({ state: 'queued', attempts, pr: pr.number, url: pr.url, branch, next_check: later(WATCH_MS) });
    return { state: 'queued', pr: pr.number };
  } catch (error) {
    const problem = error.message || String(error);
    save({ ...found.publication, state: 'pending', attempts: attempts + 1, retry_after: later(Math.min(RETRY_MS * 2 ** attempts, RETRY_MAX_MS)), next_check: null, last_error: problem });
    return { state: 'failed', problem };
  }
}
