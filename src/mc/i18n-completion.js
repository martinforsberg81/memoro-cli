/**
 * A no-change i18n handoff is evidence, not a stage command. The runner issues
 * the reviewed inputs, reads the session's explicit log submission, and
 * checks them against fetched main before deciding whether work remains.
 * The receipt stays beside the goal so a mechanical wait survives a restart.
 */
import { join } from 'node:path';
import { textDigest } from './roles.js';
import { i18nStatusAt, readI18n, translationTargets } from './i18n-step.js';

export const I18N_COMPLETION_FILE = '.i18n-completion.json';
export const I18N_SUBMITTED = 'i18n completion submitted';
export const I18N_WAIT = 'i18n completion waits:';

const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const words = value => typeof value === 'string' && value.trim() !== '';
const sorted = items => [...new Set(items)].sort();
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const pathList = value => Array.isArray(value) && value.every(path => words(path) && !path.startsWith('/') && !path.split('/').includes('..') && !path.includes('\0'));
const pathIn = (path, inputs) => inputs.some(input => path === input || path.startsWith(input.replace(/\/$/u, '') + '/'));

export function isTranslationCut(goal, log) {
  return goal.version === 2 && goal.i18n === true && !goal.documentation && goal.part === undefined
    && goal.title === 'i18n' && goal.success_criteria.length === 0 && goal.repos.length > 0
    && log[0]?.tool === 'runner' && log[0]?.done === 'cut as the translation of README.md';
}

export function readCompletion(text) {
  if (text == null) return {};
  try {
    const value = JSON.parse(text);
    if (value?.version === 1 && plain(value.evidence) && plain(value.evidence.checks)
      && (!value.issued || (plain(value.issued.context) && words(value.issued.ticket)
        && Number.isInteger(value.issued.logLength) && plain(value.issued.progress)))) return value;
  } catch { /* unread, not an empty receipt */ }
  return { error: 'the retained i18n completion receipt cannot be read' };
}

/** Only an explicit submission after this issue of the brief can answer it. */
export function submission(receipt, log) {
  if (!receipt.issued) return null;
  const entry = log.slice(receipt.issued.logLength).findLast(item => item.tool !== 'runner');
  if (entry?.stage !== 'build' || entry.status !== 'ready' || entry.role !== 'build' || entry.done !== I18N_SUBMITTED) return null;
  try { return JSON.parse(entry.comment); } catch { return {}; }
}

const unread = message => ({ error: message });
const refused = reason => ({ refused: reason });
const reason = answer => String(answer.stderr ?? '').trim().split('\n').at(-1) || 'no answer';
function gitText(git, path, args) {
  const result = git(path, args);
  if (!result.ok) throw new Error(`git ${args.join(' ')} in ${path}: ${reason(result)}`);
  return String(result.stdout ?? '');
}
function ghJson(gh, path, args) {
  if (!path) throw new Error('GitHub: a goal repository is not known to the runner');
  const result = gh(path, args);
  if (!result.ok) throw new Error(`GitHub ${path}: ${reason(result)}`);
  try { return JSON.parse(result.stdout); } catch { throw new Error(`GitHub ${path}: unreadable ${args.join(' ')}`); }
}

/** The ordinary PR route owns any open PR, named on the branch or carried by the goal. */
export function noWorkToPublish({ goal, repoPath, git, gh }) {
  try {
    for (const repo of goal.repos) {
      const tree = join(goal.dir, repo);
      if (gitText(git, tree, ['status', '--porcelain']).trim()) return refused(`${repo} has uncommitted changes`);
      if (gitText(git, tree, ['rev-parse', '--abbrev-ref', 'HEAD']).trim() !== `goal/${goal.goal}`) return refused(`${repo} is not on its goal branch`);
      const prs = ghJson(gh, repoPath(repo), ['pr', 'list', '--state', 'open', '--head', `goal/${goal.goal}`, '--json', 'number']);
      if (!Array.isArray(prs) || !prs.every(pr => Number.isInteger(pr?.number))) return unread(`GitHub ${repo}: no readable open pull request list`);
      if (prs.length) return refused(`${repo} has an open goal pull request`);
    }
    for (const { repo, pr } of goal.prs ?? []) {
      const value = ghJson(gh, repoPath(repo), ['pr', 'view', String(pr), '--json', 'state']);
      if (!['OPEN', 'MERGED', 'CLOSED'].includes(value?.state)) return unread(`GitHub ${repo}#${pr}: no readable pull request state`);
      if (value.state === 'OPEN') return refused(`${repo}#${pr} is open`);
    }
    return {};
  } catch (error) { return unread(error.message); }
}

/**
 * The clean existing goal branches, with no commits to land and no PR to
 * judge. Fetch each main explicitly and pin the resulting SHA. No resets,
 * branch replacement or second way of delivering changes.
 */
export function freshMain(options) {
  const clean = noWorkToPublish(options);
  if (clean.error || clean.refused) return clean;
  const { goal, git } = options;
  try {
    const revisions = {};
    for (const repo of goal.repos) {
      const tree = join(goal.dir, repo);
      gitText(git, tree, ['fetch', '--quiet', 'origin', '+refs/heads/main:refs/remotes/origin/main']);
      const main = gitText(git, tree, ['rev-parse', 'origin/main']).trim();
      const head = gitText(git, tree, ['rev-parse', 'HEAD']).trim();
      if (!words(main) || !words(head)) return unread(`${repo}: fetch or HEAD returned no revision`);
      if (gitText(git, tree, ['rev-list', `${main}..${head}`]).trim()) return refused(`${repo} has commits not on fetched main`);
      revisions[repo] = main;
    }
    // Prove all branches have no work to land before advancing any one of them.
    for (const [repo, main] of Object.entries(revisions)) {
      const tree = join(goal.dir, repo);
      if (gitText(git, tree, ['rev-parse', 'HEAD']).trim() !== main) gitText(git, tree, ['merge', '--ff-only', main]);
      if (gitText(git, tree, ['rev-parse', 'HEAD']).trim() !== main) return unread(`${repo}: fast-forward did not reach fetched main`);
    }
    return { revisions };
  } catch (error) { return unread(error.message); }
}

/** PR identities and landed commits, independent of whether the part has been archived. */
function orderInputs({ parts, order, repoPath, revisions, git, gh }) {
  const landed = [];
  const englishPaths = Object.fromEntries(Object.keys(revisions).map(repo => [repo, []]));
  for (const part of parts.sort((a, b) => a.name.localeCompare(b.name))) {
    const prs = [];
    for (const { repo, pr } of part.goal.prs ?? []) {
      const value = ghJson(gh, repoPath(repo), ['pr', 'view', String(pr), '--json', 'state,mergeCommit']);
      if (!['MERGED', 'CLOSED'].includes(value?.state) || (value.state === 'MERGED' && !words(value.mergeCommit?.oid))) {
        throw new Error(`GitHub ${repo}#${pr}: landed part revision cannot be read`);
      }
      const sha = value.mergeCommit?.oid ?? null;
      prs.push({ repo, pr, state: value.state, sha });
      if (sha && Object.hasOwn(revisions, repo)) {
        const path = repoPath(repo);
        if (gitText(git, path, ['rev-list', `${revisions[repo]}..${sha}`]).trim()) throw new Error(`${repo}#${pr}: landed part is not on fetched main`);
        englishPaths[repo].push(...gitText(git, path, ['diff-tree', '--root', '--no-commit-id', '--name-only', '--no-renames', '-r', '-z', sha]).split('\0').filter(Boolean));
      }
    }
    landed.push({ name: part.name, parts: [...part.named].sort(), stage: part.goal.stage, prs });
  }
  for (const repo of Object.keys(englishPaths)) englishPaths[repo] = sorted(englishPaths[repo]);
  return { order: textDigest(order), landed, englishPaths };
}

export function completionContext({ goal, parts, order, repoPath, git, gh, env, register, today }) {
  if (!words(order)) return unread('the order is unreadable');
  if (parts.some(part => !['done', 'dropped'].includes(part.goal.stage))) return unread('the order parts have not all landed');
  let reading;
  try { reading = translationTargets({ env, read: register, today }); }
  catch (error) { return unread(`register: ${error.message}`); }
  if (reading.error) return unread(`register: ${reading.error}`);
  const main = freshMain({ goal, repoPath, git, gh });
  if (!main.revisions) return main;
  try {
    return { ...main, ...orderInputs({ parts, order, repoPath, ...main, git, gh }), targets: reading.targets };
  } catch (error) { return unread(error.message); }
}

/** A positive legacy count, duplicates or an incomplete accounting cannot establish legal-only debt. */
function statusResult(reading) {
  if (reading === undefined) return { result: 'unavailable', excludedLegalDocumentKeys: [] };
  const keys = reading.excludedLegalDocumentKeys ?? [];
  if (!Array.isArray(keys) || !keys.every(words) || new Set(keys).size !== keys.length || reading.missing !== keys.length) return null;
  return { result: 'checked', excludedLegalDocumentKeys: sorted(keys) };
}

const sourceText = path => path === 'public/lang/en-US.json' || /^docs\/language\/chapters\/[^/]+\/[^/]+\/texts\/en-US\.json$/u.test(path);

/**
 * The guide's check inputs for memoro. The session additionally names any
 * inputs to its own checks (and English call sites) in the handoff. The
 * declaration and guide themselves are inputs, as are the source and target
 * catalogues and chapter release markers. Translation provenance is read
 * afresh by status, not by the text validator.
 */
function textCheckInput(repo, tag, path) {
  if (repo !== 'memoro') return true; // An unknown declaration has no narrower known input set.
  return sourceText(path) || path === `public/lang/${tag}.json`
    || path === `config/locales/${tag}.json` || path === 'config/locales/en-US.json'
    || (path.startsWith('docs/language/chapters/') && (path.endsWith(`/texts/${tag}.json`) || /\/stored-media\.json$/u.test(path)))
    || pathIn(path, ['.mc/i18n.json', 'package.json', 'package-lock.json', 'scripts/i18n', 'scripts/i18n-sync.mjs',
      'scripts/i18n-validate.mjs', 'scripts/lib/tracked-source-files.mjs', 'scripts/lib/audit-artefacts.mjs', 'scripts/testing/scan-roots.mjs', 'scripts/_lib/json-validation.mjs',
      'public/js/lib/app-languages.js', 'public/js/lib/legal-texts.js', 'src/i18n/catalog-parts.js', 'src/i18n/legal-texts.js',
      'src/i18n/prompts/en-US.json', 'config/i18n-flat-key-baseline.txt',
      'docs/technical/i18n.md', 'docs/technical/translating.md']);
}

/** Retain each independently checked answer only while its inputs are still identical. */
export function reusableEvidence({ evidence = {}, context, goal, git }) {
  const diffs = new Map();
  const changed = (repo, from) => {
    const to = context.revisions[repo];
    if (!from || !to) return null;
    if (from === to) return [];
    const key = `${repo}:${from}:${to}`;
    if (!diffs.has(key)) {
      diffs.set(key, gitText(git, join(goal.dir, repo), ['diff', '--name-only', '--no-renames', '-z', from, to]).split('\0').filter(Boolean));
    }
    return diffs.get(key);
  };
  const kept = { checks: {} };
  const english = evidence.english;
  if (english && english.order === context.order && same(english.landed, context.landed)
    && Object.keys(context.revisions).every(repo => {
      const paths = changed(repo, english.revisions[repo]);
      return paths && !paths.some(path => pathIn(path, [...(context.englishPaths[repo] ?? []), ...(english.inputs[repo] ?? [])]));
    })) kept.english = english;
  for (const repo of Object.keys(context.revisions)) {
    kept.checks[repo] = {};
    for (const { id } of context.targets) {
      const check = evidence.checks?.[repo]?.[id];
      if (!check) continue;
      const paths = changed(repo, check.revision);
      if (paths && !paths.some(path => textCheckInput(repo, id, path) || pathIn(path, check.inputs))) kept.checks[repo][id] = check;
    }
  }
  return kept;
}

export function issueCompletion({ context, evidence, logLength, progress }) {
  const issued = { context, logLength, progress };
  issued.ticket = textDigest(JSON.stringify(issued));
  return { version: 1, issued, evidence };
}

/** Add the session's read/check results to the independently retained evidence. */
function submittedEvidence(receipt, report) {
  const { context, ticket } = receipt.issued;
  if (!plain(report) || report.ticket !== ticket) return null;
  const evidence = structuredClone(receipt.evidence);
  if (Object.hasOwn(report, 'english')) {
    const english = report.english;
    if (!words(english?.evidence) || !plain(english.inputs) || !Object.keys(context.revisions).every(repo => pathList(english.inputs[repo]))) return null;
    evidence.english = { ...english, revisions: context.revisions, order: context.order, landed: context.landed };
  }
  if (!plain(report.checks)) return null;
  for (const [repo, checks] of Object.entries(report.checks)) {
    if (!Object.hasOwn(context.revisions, repo) || !plain(checks)) return null;
    for (const [tag, check] of Object.entries(checks)) {
      if (!context.targets.some(target => target.id === tag) || !words(check?.evidence) || !pathList(check.inputs)
        || !['checked', 'unavailable'].includes(check.result) || !Array.isArray(check.excludedLegalDocumentKeys)
        || !check.excludedLegalDocumentKeys.every(words) || new Set(check.excludedLegalDocumentKeys).size !== check.excludedLegalDocumentKeys.length) return null;
      evidence.checks[repo] ??= {};
      evidence.checks[repo][tag] = { ...check, excludedLegalDocumentKeys: sorted(check.excludedLegalDocumentKeys), revision: context.revisions[repo] };
    }
  }
  return evidence;
}

/**
 * Verify at the freshly fetched main revisions using the existing status
 * boundary. A status that cannot be read is not a failed text check. A
 * changed input or still-eligible debt invalidates only the affected answer.
 */
export async function verifyCompletion({ receipt, report, context, goal, git, repoPath, env, status = i18nStatusAt }) {
  const submitted = submittedEvidence(receipt, report);
  if (!submitted) return refused('invalid i18n completion submission');
  let evidence;
  try {
    evidence = reusableEvidence({ evidence: submitted, context, goal, git });
    const results = {};
    const remaining = [];
    if (!evidence.english) remaining.push('English read');
    for (const [repo, sha] of Object.entries(context.revisions)) {
      const path = repoPath(repo);
      const declaration = readI18n(path, { git, at: sha });
      if (!declaration || declaration.error) return unread(`status ${repo}@${sha}: ${declaration?.error ?? 'no i18n declaration'}`);
      let reading;
      try { reading = await status({ repoPath: path, sha, status: declaration.status, git, env }); }
      catch (error) { return unread(`status ${repo}@${sha}: ${error.message}`); }
      if (reading.error) return unread(`status ${repo}@${sha}: ${reading.error}`);
      results[repo] = {};
      for (const { id } of context.targets) {
        const result = statusResult(reading.languages[id]);
        let check = evidence.checks[repo][id];
        // An unavailable language has no texts here to check. Only a
        // successful status read establishes that result, not a read error.
        if (result?.result === 'unavailable' && (check?.result !== 'unavailable' || check.excludedLegalDocumentKeys.length)) {
          check = { ...result, revision: sha, inputs: [], evidence: 'Not named in the successfully read status result.' };
          evidence.checks[repo][id] = check;
        }
        if (!result || !check || check.result !== result.result || !same(check.excludedLegalDocumentKeys, result.excludedLegalDocumentKeys)) {
          delete evidence.checks[repo][id];
          remaining.push(`${repo}/${id}: ${result ? 'text check needs refreshing' : 'eligible pending texts or incomplete excluded-key accounting'}`);
        } else results[repo][id] = { ...result, missing: reading.languages[id]?.missing ?? null, evidence: check.evidence, checkedAt: check.revision };
      }
    }
    return { evidence, results, remaining };
  } catch (error) { return unread(error.message); }
}

/** The handoff template states the exact issued inputs and what may be reused. */
export function completionBrief(receipt) {
  const { context, ticket } = receipt.issued;
  const english = receipt.evidence.english;
  const checks = receipt.evidence.checks;
  const reuse = [
    ...(english ? ['English read'] : []),
    ...Object.entries(checks).flatMap(([repo, values]) => Object.keys(values).map(tag => `${repo}/${tag}`)),
  ];
  return '\nNo-change completion handoff (build only):\n'
    + `The runner issued revisions ${JSON.stringify(context.revisions)}, order digest ${context.order}, landed parts ${JSON.stringify(context.landed)}, and targets ${JSON.stringify(context.targets.map(({ id }) => id))}.\n`
    + (reuse.length ? `Already verified at identical inputs; do not repeat: ${reuse.join(', ')}. The retained evidence is in ${I18N_COMPLETION_FILE} beside GOAL.json. Refresh only the other work.\n` : '')
    + 'If there are no changes at the issued revisions, use `mc goal log --done "i18n completion submitted" --comment-file <report.json>` as your last act, with a JSON report in $MC_SCRATCH of this form:\n'
    + JSON.stringify({
      ticket,
      english: { evidence: 'What English was read, including the landed parts and what was corrected (or none).', inputs: Object.fromEntries(Object.keys(context.revisions).map(repo => [repo, ['relative/path/to/wording-or-call-site']])) },
      checks: Object.fromEntries(Object.keys(context.revisions).map(repo => [repo, Object.fromEntries(context.targets.map(({ id }) => [id, { result: 'checked', evidence: 'Commands and results for missing texts, placeholders, plurals and length.', inputs: ['relative/path/to/additional/check-input'], excludedLegalDocumentKeys: [] }]))])),
    }, null, 2)
    + '\nUse actual paths relative to each repository, including any additional source, catalogue, chapter, glossary, call-site and check inputs; omit an already verified English read or check. For a language absent from status use result "unavailable", say so in evidence, and give no excluded keys. For legal-only pending give every excluded key exactly as counted; for zero pending give []. Report only passing checks. Do not submit if you made changes: use the ordinary PR and review route.\n';
}
