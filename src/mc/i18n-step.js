/**
 * The i18n step (docs/technical/mc-run.md, *The i18n goal*): development writes English, and the other languages the
 * register has open or being worked on are written from it by the i18n goal the cut adds to an order. The translations
 * are checked as texts: no screen is opened per language. A repository has the step when `.mc/i18n.json` on its
 * origin/main declares it:
 *
 *     { "schema_version": 1, "status": ["node", "scripts/…", "status"], "guide": "docs/technical/i18n.md" }
 *
 * `status` is run in a checkout of the revision asked about, prints `{ "pending": <n>, "languages": { "<tag>": { "missing": <n>, "selectable": <bool> } } }`
 * and exits 0. `guide` is the technical document a translating session follows. Without the file there is no step.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { runTool } from './child-async.js';
import { reasonLine } from './export-at-rev.js';
import { readRegister, viewAll } from './i18n-register.js';
import { attachRepoDepsAsync } from './shared-deps.js';

export const I18N_PATH = '.mc/i18n.json';
/** The title of the goal the cut adds. */
export const I18N_TITLE = 'i18n';
const STATUS_MS = 5 * 60 * 1000;

const plain = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const words = (value) => typeof value === 'string' && value.trim() !== '';
const count = (value) => Number.isInteger(value) && value >= 0;

/** A declaration's text: `{ status, guide }`, or `{ error }`. */
export function parseI18n(text) {
  let value;
  try { value = JSON.parse(text); } catch (error) { return { error: `is not JSON (${error.message.replace(/\s+/gu, ' ')})` }; }
  if (!plain(value)) return { error: 'is not an object' };
  const unknown = Object.keys(value).find((key) => !['schema_version', 'status', 'guide'].includes(key));
  if (unknown) return { error: `${unknown} is an unknown key` };
  if (value.schema_version !== 1) return { error: 'schema_version is not 1' };
  if (!Array.isArray(value.status) || !value.status.length || !value.status.every(words)) return { error: 'status is not an argument array' };
  if (!words(value.guide)) return { error: 'guide is not a path' };
  return { status: value.status, guide: value.guide };
}

/** Git's words for a path that is not in the revision. */
const NOT_IN_REVISION = /does not exist in|exists on disk, but not in/u;

/**
 * The declaration of the repository at `repoPath`, at `at`: `null` when it has none, `{ status, guide }`, or
 * `{ error }`, which is a file that is not valid or a git that could not say. `git` answers `{ ok, stdout, stderr }`.
 */
export function readI18n(repoPath, { git, at = 'origin/main' }) {
  const shown = git(repoPath, ['show', `${at}:${I18N_PATH}`]);
  if (!shown.ok) return NOT_IN_REVISION.test(shown.stderr || '') ? null : { error: `cannot be read (${reasonLine(shown.stderr) || 'git failed'})` };
  return parseI18n(shown.stdout);
}

/** What `status` printed: `{ pending, languages }`, or `{ error }`. */
export function parseStatus(text) {
  let value;
  try { value = JSON.parse(text); } catch { return { error: 'printed no JSON' }; }
  if (!plain(value) || !count(value.pending) || !plain(value.languages) || !Object.entries(value.languages).every(([tag, reading]) => words(tag) && plain(reading) && count(reading.missing) && typeof reading.selectable === 'boolean')) {
    return { error: 'printed something else than { "pending": <n>, "languages": { "<tag>": { "missing": <n>, "selectable": <bool> } } }' };
  }
  return { pending: value.pending, languages: value.languages };
}

/**
 * The pending texts at `sha`, from the declared `status` run in a checkout of it that is made for this and removed:
 * `{ pending, languages }`, or `{ error }`. `git` answers `{ ok, stdout, stderr }`.
 */
export async function i18nStatusAt({ repoPath, sha, status, git, run = runTool, attach = attachRepoDepsAsync, env = process.env }) {
  const home = mkdtempSync(join(tmpdir(), 'mc-i18n-'));
  const tree = join(home, 'tree');
  try {
    const added = git(repoPath, ['worktree', 'add', '--detach', '--quiet', tree, sha]);
    if (!added.ok) return { error: `no checkout of ${String(sha).slice(0, 7)} could be made (${reasonLine(added.stderr) || 'git failed'})` };
    await attach(tree);
    const done = await run(status[0], status.slice(1), { cwd: tree, env, timeoutMs: STATUS_MS, group: true });
    if (done.error || done.status !== 0) {
      return { error: `${status.join(' ')} failed (${reasonLine(done.error?.message || done.stderr) || `exit ${done.status}`})` };
    }
    const read = parseStatus(done.stdout);
    return read.error ? { error: `${status.join(' ')} ${read.error}` } : read;
  } catch (error) {
    return { error: reasonLine(error.message) || 'status could not be read' };
  } finally {
    git(repoPath, ['worktree', 'remove', '--force', tree]);
    rmSync(home, { recursive: true, force: true });
  }
}

/**
 * Whether a part's name makes it the order's translation, read as `isDocumentationPart` reads its own: `i18n` or
 * `Translation` alone, or followed by a colon or a dash and more words.
 */
export function isI18nPart(name) {
  return /^(?:i18n|translations?)\s*(?:\.|:.*|\s[—–-](?:\s.*)?)?$/iu.test(String(name ?? '').trim());
}

/** The app's texts are written in it: it is translated from, never to. */
const SOURCE_LANGUAGE = 'en-US';

/** The single target selection used by the brief and the completion verifier. */
export function translationTargets({ env, read = readRegister, today = new Date().toISOString().slice(0, 10) }) {
  const reading = read({ env });
  if (reading.error) return { error: reading.error };
  return { targets: viewAll(reading.register, today)
    .filter(({ kind, id, state }) => kind === 'language' && id !== SOURCE_LANGUAGE && (state === 'open' || state === 'working'))
    .map(({ id, name }) => ({ id, name })) };
}

/** Step b of the i18n goal: the app languages the register has open or being worked on, and no other list of them. */
function translateStep(env, reading = translationTargets({ env })) {
  if (reading.error) return `b. The register that names the languages does not read: ${reading.error}. Translate to none: write that in the log with \`mc goal log --next\`, and end.\n`;
  const named = reading.targets.map(({ id, name }) => `${name} (${id})`);
  if (!named.length) return 'b. The register names no language besides English as open or being worked on: translate to none, and say so in LOG.md.\n';
  return `b. Translate, from the finished English and with that language's glossary, to the languages the register says are open or being worked on, and to no other: ${named.join(', ')}. In each, translate everything \`status\` counts, also what other changes than the order's left: nothing else translates it. One that \`status\` does not name has no texts in this repository yet: leave it and name it in LOG.md.\n`;
}

/**
 * What a session on an order's i18n goal is given, and what `mc goal show` prints: the task, with the languages as the
 * register has them now, then the order whole.
 */
export function i18nBrief({ programme, dir, text, env, targets }) {
  return `I18N — the translation of programme ${programme}\n\n`
    + `Every part of the order has landed, with its texts in English only. Find them: the pull requests named in ${dir}/goals/goal_log.md and their commits on origin/main, and the order below.\n\n`
    + `\`${I18N_PATH}\` in your worktree names \`guide\`, the technical document this work follows (read it first), and \`status\`, the command that counts the texts still pending in each language.\n\n`
    + 'a. Read all the English the order added or changed as one text, as the user meets it (unless the runner retained that read at identical inputs). Correct what is unclear, one thing with two names, a key shown instead of a text, and any name of an internal thing.\n'
    + translateStep(env, targets)
    + 'c. Check the texts of each of those languages, all at once (unless the runner retained its check at identical inputs): nothing is missing, the placeholders are the English ones, every plural form the language needs is there, and none is too long for its place. Use the commands the guide names, and a short script in $MC_SCRATCH for what they do not cover. Correct what the check finds. It takes seconds, and no screen is opened in any language: in the build and in the review this check stands in place of trying the app.\n'
    + 'd. If there are changes, publish everything as one pull request, and hand over to review as for any goal.\n\n'
    + 'The Terms, the Privacy Policy, the Sub-Processor List and the disclosure (`site.terms`, `site.privacy`, `site.subprocessors`, `onboarding.steps.consent`) are never translated here: leave them out and name them. A short legal text (under `legal`) is translated like any other, saying neither more nor less than its English. You translate yourself: no paid key and no translation service.\n\n'
    + 'It is done when\n'
    + '- `status` counts nothing in any of those languages: `missing` is 0 for each, or LOG.md names each text still counted and why it could not be translated here\n'
    + '- LOG.md says that the order\'s English was read as a whole, and what was corrected in it\n'
    + '- LOG.md says what the text check answered for each of those languages, and none is left red\n'
    + '- LOG.md names each legal document that was left out, or says there was none\n\n'
    + 'If after the English read and all target checks there is nothing to change, whether `missing` is zero or entirely accounted for by distinct `excludedLegalDocumentKeys`, submit the verified no-change handoff using the runner-issued instructions. Do not make a dummy commit or move the goal to review. The runner verifies the handoff against fetched main and completes it, or tells you which checks need refreshing.\n\n'
    + `${String(text).trimEnd()}\n`;
}
