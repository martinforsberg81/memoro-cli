/**
 * What any session asks `mc legal` about a short legal text of memoro me: whether one is needed and what it has to
 * say (`help`), and whether the words that stand in the committed build are right (`review`). Each is one reading by a
 * separate session in the role `legal`, and stores nothing: the one who asks acts on the answer.
 */
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

import { caseDir } from './legal-case.js';
import { askModel, gitIn, memoroSnapshot, readOnlyCopy, removeTree } from './legal-session.js';

/** The groups in memoro's language files whose texts change only by their own process (memoro: src/i18n/legal-texts.js). */
const DOCUMENTS = ['site.terms', 'site.privacy', 'site.subprocessors', 'onboarding.steps.consent'];
const ENGLISH = 'public/lang/en-US.json';

export const isDocument = (name) => DOCUMENTS.some((group) => name === group || name.startsWith(`${group}.`));

/** Every text at or under `name`, by its whole name. The file's keys may hold dots of their own. */
export function textsAt(messages, name) {
  const all = [];
  const walk = (value, at) => {
    if (typeof value === 'string') { if (at === name || at.startsWith(`${name}.`)) all.push([at, value]); }
    else if (value && typeof value === 'object') for (const [key, child] of Object.entries(value)) walk(child, at ? `${at}.${key}` : key);
  };
  walk(messages, '');
  return Object.fromEntries(all);
}

const words = (value) => typeof value === 'string' && value.trim() !== '';

/** `{ answer, by }` or `{ failed }`. */
export async function help(question, { env, avoid = null, ask = (call) => askModel({ ...call, env }), snapshot = memoroSnapshot }) {
  try {
    const { dir } = snapshot(env);
    const { answer, tool, model } = await ask({ name: 'help', step: 'help', cls: 'review', avoid, prompt: { dir, text: [
      'STEP: help',
      `A session that builds in memoro me asks about a legal text: a permission, an agreement, or information about what happens to the user's data. memoro's main is copied, read-only, at ${dir}. Say whether the user has to be told or asked something here that the app does not already say, and if so what the text must contain. Read first what the Privacy Policy, the Terms and the short legal texts (the group \`legal\` in ${ENGLISH}) already cover: what they cover needs no new text. Ask for the least that is true and enough. When the four documents themselves would become untrue, say so in "documents".`,
      '', 'Answer with one JSON object in a ```json block: { "needed": true | false, "why": "one or two sentences", "must_say": [ "each thing the text has to say" ], "suggestion": "the English text, or empty", "documents": "what in the Terms, the Privacy Policy, the Sub-Processor List or the disclosure would be untrue, or empty" }', '',
      '## The question', '', question.trim(), '',
    ].join('\n') } });
    if (typeof answer.needed !== 'boolean' || !words(answer.why)) throw new Error('the answer does not say whether a text is needed');
    return { answer, by: { tool, model } };
  } catch (error) { return { failed: error.message || String(error) }; }
}

/**
 * One reading of the texts at `names`, as they are committed in the checkout `cwd`, against the build beside them.
 * `{ refused }`, `{ failed }`, or `{ results, by }`: for each text `ok`, or what is wrong with the exact new words where
 * they mend it. A result that is not ok and has no new words is the desk's.
 */
export async function review(names, { env, cwd, avoid = null, ask = (call) => askModel({ ...call, env }) }) {
  const top = gitIn(cwd, ['rev-parse', '--show-toplevel']);
  const root = top.stdout.trim();
  if (!top.ok || !existsSync(join(root, ENGLISH))) return { refused: 'run it in the memoro checkout that holds the text' };
  const document = names.find(isDocument);
  if (document) return { refused: `${document} belongs to a legal document, which changes only by its own process at the desk — report it with mc legal need --file <path|->` };
  if (gitIn(root, ['status', '--porcelain']).stdout.trim()) return { refused: 'commit first: the text is read as it is committed, with the build beside it' };
  const english = JSON.parse(gitIn(root, ['show', `HEAD:${ENGLISH}`]).stdout);
  const texts = {};
  for (const name of names) {
    const found = textsAt(english, name);
    if (!Object.keys(found).length) return { refused: `${ENGLISH} has no text at ${name}` };
    Object.assign(texts, found);
  }
  const dir = join(caseDir(env, 'review'), 'work', `build-${process.pid}`);
  mkdirSync(join(dir, '..'), { recursive: true });
  try {
    readOnlyCopy(root, gitIn(root, ['rev-parse', 'HEAD']).stdout.trim(), dir);
    const { answer, tool, model } = await ask({ name: 'review', step: 'review', cls: 'review', avoid, prompt: { dir, text: [
      'STEP: review',
      `These are short legal texts of memoro me in English, by their names in ${ENGLISH}. The build that shows them is copied, read-only, at ${dir}. For each, find in the code where it is shown, with what stands beside it, and what the app then does. Read the whole of what the user sees there, and judge the text as your role says a text is judged: Memoro can stand for every claim, an ordinary user understands what they allow, agree to or are told, nothing is said twice or that the Privacy Policy and the Terms already say, nothing is there that the user does not need, and it has one voice with the other legal texts of the app. Whether the feature should exist is not yours.`,
      'A text that fails is written again as a whole in "words", no longer than it was unless the law or the user\'s choice needs something it lacks; say which in "wrong". Where no words can mend it (the app does something nobody has agreed to, or the Terms or the Privacy Policy would be untrue), leave "words" empty. A text that says what is true and needed, clearly and in the same voice, is ok: do not exchange one good wording for another.',
      '', 'Answer with one JSON object in a ```json block: { "texts": [ { "name": "the text's name, exactly as it stands under The texts", "ok": true | false, "wrong": "what fails and why, empty when ok", "words": "the new text, or empty" } ] }', '',
      '## The texts', '', JSON.stringify(texts, null, 1), '',
    ].join('\n') } });
    const said = new Map((Array.isArray(answer.texts) ? answer.texts : []).map((one) => [one?.name, one]));
    const results = Object.keys(texts).map((name) => {
      const one = said.get(name);
      if (typeof one?.ok !== 'boolean' || (!one.ok && !words(one.wrong))) throw new Error(`the review does not say whether ${name} is right`);
      return { name, ok: one.ok, wrong: one.ok ? null : one.wrong.trim(), words: !one.ok && words(one.words) ? one.words : null };
    });
    return { results, by: { tool, model } };
  } catch (error) { return { failed: error.message || String(error) }; } finally { removeTree(dir); }
}
