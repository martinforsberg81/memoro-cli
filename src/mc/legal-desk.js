/**
 * What the desk does with a legal case, one stored stage at a time:
 *
 *   write → read → (answer) → translate → approve
 *
 * The desk writes the English original together with what it rests on: the passages of the Privacy Policy and the
 * Terms that cover it, and the facts about the app, each with the files that make it true. The code checks that
 * ground before anything is stored: every quoted passage stands in the document, every file exists, every unit of
 * text names what it rests on. One reading by a separate session then reads the document as it would stand with the
 * text in it, says in its own words what a user learns, and gives every sentence a verdict. What fails is met by
 * writing the whole text again, never by an edit inside it, or declined with a reason, which Martin sees. A
 * rewritten text is read again, at most three readings a round. So the text on Martin's page is the text the last
 * reading saw, and his approval is stored only for a page that was printed as it stands.
 *
 * Nothing here runs by itself, and a reading is asked about this text only: it opens no other case.
 */
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { writeJsonAtomic } from './atomic-write.js';
import { MAX_READINGS, caseDir, changeCase, needsOf, openObjections, readCase, standingObjections } from './legal-case.js';
import { fileHash, fileProblem } from './legal-check.js';
import { PLACE_SHAPE, placeProblem } from './legal-place.js';
import { LEGAL_LOCALES as LOCALES, askModel, memoroContext, translateUnits } from './legal-session.js';

const ID = /^[A-Za-z0-9_-]+$/u;
const KINDS = ['permission', 'agreement', 'information'];
const BESIDE_MAX = 3;
/** The name the reading gives the Swedish account at the top of Martin's page. */
const SUMMARY = 'summary';

export const realTools = (env, deps = {}) => ({
  ask: (call) => askModel({ ...call, env, deps }),
  translate: (call) => translateUnits({ ...call, env, deps }),
  context: () => memoroContext(env),
});

const text = (value) => (typeof value === 'string' ? value.trim() : '');
const list = (value) => (Array.isArray(value) ? value : []);

// ---------------------------------------------------------------------------- write

/** The form `mc legal write` reads, as its refusal and the documentation show it. */
export const TEXT_SHAPE = `{
  "title": "the text's name", "kind": "permission" | "agreement" | "information",
  "benefit": "what the user gets", "data": "what the app does with the data", "where": "where the text is shown",
  "benefit_sv": "…", "data_sv": "…", "where_sv": "a small picture in plain text of where it stands",
  "press_sv": "what a press means, or empty", "risks_sv": [ "…" ],
  "covered": [ { "id": "C1", "doc": "privacy" | "terms" | "position:<slug>", "quote": "words that stand there", "covers": "what of this need they cover" } ],
  "facts": [ { "id": "F1", "statement": "what the app does", "built": true | false, "files": [ "src/…" ] } ],
  "positions": [ { "slug": "…", "question": "…", "position": "…", "sources": [ { "url": "https://…", "quote": "…" } ] } ],
  "decided": [ { "question": "…", "decision": "…", "words": "Martin's words", "at": "YYYY-MM-DD", "replaces": [ "<slug of an approved position it replaces>" ] } ],
  "existing": [ { "ref": "…", "key": "a.language.key" } | { "ref": "…", "files": { "en-US": null | <place>, "sv-SE": null | <place>, "da-DK": null | <place>, "de-DE": null | <place> } } ],
  "units": [ { "id": "…", "en": "the English original", "context": "for the translator", "rests_on": [ "C1", "F1" ], "replaces": null | "<existing ref>", "english_only": true } ],
  "removes": [ { "key": "a registered language key the app no longer shows", "sv": "the words that go, in Swedish" } ]
}
an existing text named by its language key gets its place and current words in each language from memoro
"english_only" is set on a unit whose edit mends the English alone: the translations of its place stand as they are
a <place> is ${PLACE_SHAPE}`;

/** Every string of a document as one line of plain words: tags out, entities for quotes and dashes left as they are. */
function plain(value) {
  const parts = [];
  const walk = (one) => {
    if (typeof one === 'string') parts.push(one);
    else if (one && typeof one === 'object') for (const each of Object.values(one)) walk(each);
  };
  walk(value);
  return parts.join(' ').replace(/<[^>]*>/gu, ' ').replace(/\s+/gu, ' ').trim();
}

/** An existing text named by its language key, with its place and current words in each language as memoro has them. */
function withPlaces(input, context) {
  if (!input || typeof input !== 'object' || !Array.isArray(input.existing)) return input;
  const strings = (file) => {
    try { return JSON.parse(readFileSync(join(context.dir, file), 'utf8')); } catch { return null; }
  };
  return { ...input, existing: input.existing.map((one) => {
    if (!one || typeof one.key !== 'string' || one.files || !context.dir) return one;
    const key = one.key.split('.');
    return { ref: one.ref, key: one.key, files: Object.fromEntries(LOCALES.map((locale) => {
      const file = `public/lang/${locale}.json`;
      const words = key.reduce((node, part) => (node && typeof node === 'object' ? node[part] : undefined), strings(file));
      return [locale, typeof words === 'string' && words.trim() ? { file, key, text: words } : null];
    })) };
  }) };
}

/**
 * A text cut into its sentences and paragraphs. An edit to a long text is told, shown and translated by the
 * sentences it changed.
 */
export function sentences(value) {
  return String(value ?? '').split(/<br\s*\/?>\s*<br\s*\/?>|\n+/u)
    .flatMap((part) => part.split(/(?<=[.!?])\s+(?=[\p{Lu}"“<(])/u)).map((one) => one.trim()).filter(Boolean);
}

/** What an edit took out and put in, as whole sentences, and how many it left alone. */
export function edit(before, after) {
  const was = sentences(before);
  const is = sentences(after);
  return { out: was.filter((one) => !is.includes(one)), in: is.filter((one) => !was.includes(one)), kept: is.filter((one) => was.includes(one)).length };
}

/** Where an edit took out and put in: the sentences' numbers in the text before and in the text after. */
function places(before, after) {
  const was = sentences(before);
  const is = sentences(after);
  const at = (list, other) => list.flatMap((one, index) => (other.includes(one) ? [] : [index + 1]));
  return { was: was.length, is: is.length, out: at(was, is), in: at(is, was) };
}

/** The page's fingerprint: an approval is given on one page, and names it. */
export const pageHash = (text) => createHash('sha256').update(text).digest('hex');

/** The wording a unit replaces, per language, or null for a new text. */
export function previousOf(written, unit) {
  const files = unit.replaces ? written.existing.find((one) => one.ref === unit.replaces)?.files : null;
  if (!files?.['en-US']?.text) return null;
  return Object.fromEntries(LOCALES.filter((locale) => files[locale]?.text).map((locale) => [locale, files[locale].text]));
}

/** What stops the text from being stored: every fault, so the desk mends them in one pass. */
function textProblems(input, context) {
  const problems = [];
  const say = (problem) => { problems.push(problem); };
  if (!input || typeof input !== 'object' || Array.isArray(input)) return ['the file is not one JSON object'];
  for (const field of ['title', 'benefit', 'data', 'where', 'benefit_sv', 'data_sv', 'where_sv']) if (!text(input[field])) say(`${field} is missing`);
  if (!KINDS.includes(input.kind)) say(`kind is none of ${KINDS.join(', ')}`);

  const ground = new Set();
  const take = (id, what) => {
    if (!ID.test(text(id))) { say(`${what} has no id of letters, digits, - and _`); return false; }
    if (ground.has(id)) { say(`the id ${id} is used twice`); return false; }
    ground.add(id);
    return true;
  };
  const documents = { privacy: context.privacy ? plain(context.privacy) : null, terms: context.terms ? plain(context.terms) : null };
  for (const one of list(input.covered)) {
    if (!take(one?.id, 'a covering passage')) continue;
    if (!text(one.covers)) say(`${one.id} does not say what it covers`);
    const quote = plain(text(one.quote));
    const position = /^position:(.+)$/u.exec(text(one.doc))?.[1];
    const document = position ? context.positions.find((each) => each.slug === position)?.text : documents[one.doc];
    if (!quote) say(`${one.id} quotes nothing`);
    else if (document === undefined || document === null) say(`${one.id} names ${text(one.doc) || 'no document'}, which is not the Privacy Policy, the Terms or an approved position`);
    else if (!plain(document).includes(quote)) say(`${one.id}: the quoted words do not stand in ${one.doc}`);
  }
  for (const one of list(input.facts)) {
    if (!take(one?.id, 'a fact')) continue;
    if (!text(one.statement)) say(`${one.id} states nothing`);
    if (typeof one.built !== 'boolean') say(`${one.id} does not say whether it is built`);
    if (one.built && !list(one.files).length) say(`${one.id} is built and names no file`);
    for (const file of list(one.files)) {
      const problem = fileProblem(file) ?? (!context.dir || existsSync(join(context.dir, file)) ? null : `${file} is not in memoro`);
      if (problem) say(`${one.id}: ${problem}`);
    }
  }
  for (const one of list(input.positions)) {
    if (!ID.test(text(one?.slug))) { say('a position has no slug of letters, digits, - and _'); continue; }
    if (context.rules?.some((rule) => rule.slug === one.slug)) say(`the position ${one.slug} is a rule page, not a text-case position`);
    for (const field of ['question', 'position']) if (!text(one[field])) say(`the position ${one.slug} has no ${field}`);
    if (!list(one.sources).some((source) => /^https?:\/\//u.test(text(source?.url)) && text(source.quote))) say(`the position ${one.slug} cites no source with its words`);
  }
  for (const one of list(input.decided)) {
    for (const field of ['question', 'decision', 'words']) if (!text(one?.[field])) say(`a decision of Martin's has no ${field}`);
    for (const slug of list(one?.replaces)) if (context.rules?.some((rule) => rule.slug === slug)) say(`the position ${slug} is a rule page, not a text-case position`);
  }

  const refs = new Set();
  const places = new Set();
  for (const one of list(input.existing)) {
    const ref = text(one?.ref);
    if (!ref || refs.has(ref)) { say(ref ? `two existing texts are named ${ref}` : 'an existing text has no ref'); continue; }
    refs.add(ref);
    if (!LOCALES.some((locale) => one.files?.[locale])) say(typeof one.key === 'string' ? `the existing text ${ref}: the app has no text at ${one.key}` : `the existing text ${ref} has no place`);
    for (const locale of LOCALES) {
      const place = one.files?.[locale];
      if (place === null) continue;
      // Every language says its one place, or null: a wording left out would stay in the app after the new one.
      const problem = place === undefined ? `${locale} is not answered` : placeProblem(place, context.dir);
      if (problem) { say(`the existing text ${ref}: ${problem}`); continue; }
      const at = JSON.stringify([place.file, place.key ?? place.around]);
      if (places.has(at)) say(`the existing text ${ref} names a place already named`);
      places.add(at);
    }
  }

  if (!list(input.units).length) say('there is no text: units is empty');
  const ids = new Set();
  const free = new Set(refs);
  for (const one of list(input.units)) {
    const id = text(one?.id);
    if (!ID.test(id) || ids.has(id)) { say(`a unit's id ${id || '(none)'} is not one unique name of letters, digits, - and _`); continue; }
    ids.add(id);
    if (!text(one.en)) say(`the unit ${id} has no English text`);
    if (!list(one.rests_on).length) say(`the unit ${id} does not say what it rests on`);
    for (const each of list(one.rests_on)) if (!ground.has(each)) say(`the unit ${id} rests on ${each}, which is no covering passage or fact here`);
    // Taken for a new text, or beside another unit in the same place, its wording would never reach the app.
    if (one.replaces && !free.delete(one.replaces)) say(`the unit ${id} replaces ${one.replaces}, which is no existing text or already replaced`);
    // The reading names the Swedish account Martin reads by this word.
    if (id === SUMMARY) say(`a unit cannot be named ${SUMMARY}: the reading uses that name for the Swedish account Martin reads`);
    if (one.english_only === true) {
      const files = list(input.existing).find((each) => each?.ref === one.replaces)?.files;
      if (!LOCALES.every((locale) => text(files?.[locale]?.text))) say(`the unit ${id} mends the English alone, and its place has no wording in every language to stand`);
    }
  }
  for (const one of list(input.removes)) if (!text(one?.key) || !text(one.sv)) say('a removed text lacks its key or its Swedish words');
  return problems;
}

const fields = (input) => ({
  title: text(input.title), kind: input.kind,
  benefit: text(input.benefit), data: text(input.data), where: text(input.where),
  benefit_sv: text(input.benefit_sv), data_sv: text(input.data_sv), where_sv: text(input.where_sv), press_sv: text(input.press_sv), risks_sv: list(input.risks_sv).map(text).filter(Boolean),
  covered: list(input.covered).map((one) => ({ id: one.id, doc: one.doc, quote: text(one.quote), covers: text(one.covers) })),
  facts: list(input.facts).map((one) => ({ id: one.id, statement: text(one.statement), built: one.built, files: list(one.files) })),
  positions: list(input.positions).map((one) => ({ slug: one.slug, question: text(one.question), position: text(one.position), sources: list(one.sources) })),
  decided: list(input.decided).map((one) => ({ question: text(one.question), decision: text(one.decision), words: text(one.words), at: text(one.at), replaces: list(one.replaces) })),
  existing: list(input.existing).map((one) => ({ ref: one.ref, files: one.files })),
  units: list(input.units).map((one) => ({ id: one.id, en: text(one.en), context: text(one.context), rests_on: list(one.rests_on), replaces: one.replaces || null, ...(one.english_only === true ? { english_only: true } : {}) })),
  removes: list(input.removes).map((one) => ({ key: text(one.key), sv: text(one.sv) })),
});

/** What only the page Martin reads holds: the Swedish account of the text. */
const ACCOUNT = ['benefit_sv', 'data_sv', 'where_sv', 'press_sv', 'risks_sv'];

/** Whether `input` is the stored text and ground, with at most the Swedish account changed. */
function sameText(stored, input, context) {
  if (!stored || !input || typeof input !== 'object' || Array.isArray(input)) return false;
  const bare = (value) => JSON.stringify(Object.fromEntries(Object.keys(fields({})).filter((key) => !ACCOUNT.includes(key)).map((key) => [key, value[key]])));
  return bare(stored) === bare(fields(withPlaces(input, context)));
}

/**
 * Store the desk's text and its ground. A text that changes nothing but the Swedish account keeps its reading.
 * `round` says why a new round starts, and is needed once the round's
 * readings are used up or the case was ready. Returns `{ refused }`, `{ problems }` or `{ written }`.
 */
export function writeText(env, name, input, { by, round = null, now = new Date(), context = memoroContext(env) }) {
  const found = readCase(env, name);
  if (found?.rule) return { refused: 'this is a rule case, not a legal text' };
  if (!found) return { refused: `no legal case ${name} — report the need with mc legal need --file <path|->` };
  if (!['need', 'written', 'read', 'ready', ...(found.rule ? ['stopped'] : [])].includes(found.stage)) return { refused: `${name} is ${found.stage}; a new need opens it again (mc legal need)` };
  const spent = found.stage === 'ready' || found.readings >= MAX_READINGS;
  // The account Martin reads is mended by itself: the text it tells of is read as it stands.
  const accountAlone = found.stage === 'read' && !found.unread_need && sameText(found.text, input, context);
  if (spent && !accountAlone && !text(round)) {
    return { refused: found.stage === 'ready'
      ? `${name} is ready as it was read — a change starts a new round: --round "<what Martin asked for, or what was found>"`
      : `${name} has had its ${MAX_READINGS} readings this round — answer what is open (mc legal answer) and show Martin the page, or start a new round: --round "<why>"` };
  }
  input = withPlaces(input, context);
  const problems = textProblems(input, context);
  if (problems.length) return { problems };
  if (accountAlone) {
    const corrected = changeCase(env, name, (current) => {
      if (current.seq !== found.seq) return false;
      for (const one of current.objections) if (one.status === 'open' && one.unit === SUMMARY) one.status = 'corrected';
      for (const key of ACCOUNT) current.text[key] = fields(input)[key];
      delete current.shown;
      current.seq += 1;
      return true;
    }, { now });
    return corrected ? { written: corrected, account: true } : { refused: `${name} changed while the text was checked — run it again` };
  }
  const written = changeCase(env, name, (current) => {
    if (current.seq !== found.seq) return false;
    if (spent) {
      current.cycle += 1;
      current.readings = 0;
      current.rounds = [...(current.rounds ?? []), { cycle: current.cycle, why: text(round), at: now.toISOString() }];
    }
    // What the last reading objected to is met by this text; the next reading is told, and says when one is back.
    for (const one of current.objections) if (one.status === 'open') one.status = 'corrected';
    current.text = { ...fields(input), by, at: now.toISOString() };
    current.title = current.text.title;
    for (const key of ['reading', 'statements', 'translations', 'unread_need', 'shown']) delete current[key];
    Object.assign(current, { stage: 'written', seq: current.seq + 1 });
    return true;
  }, { now });
  return written ? { written } : { refused: `${name} changed while the text was checked — run it again` };
}

// ----------------------------------------------------------------------------- read

/** The fixed review of the whole: the check, and what the text is judged against. */
const REVIEW = [
  ['place', 'the text belongs where it stands: each thing it says is in the section about that thing, and says nothing a policy does not have to say'],
  ['whole', 'the document as it would read is one text: nothing is said twice in it, nothing in it contradicts the text, and the order follows the reader'],
  ['stands', 'Memoro can stand for every claim: none is stronger than what the code does in every case, or than the text itself says elsewhere about mistakes and limits'],
  ['reader', 'an ordinary user who reads it once can say what happens, who receives what, and what they decide'],
  ['style', 'one voice with the document around it: the same words for the same thing, the same way of addressing the user, the same kind of sentence, whoever acts named rightly (memoro me is the service, Memoro the company), and the Writing Standard in docs/legal/README.md'],
  ['commitments', 'nothing goes against docs/legal/public-commitments-register.md, except what Martin has decided'],
  ['providers', 'every fact about a provider or the data agrees with docs/legal/provider-register.md and docs/legal/data-ground-truth.md'],
  ['outside', 'GDPR Art. 13 and 14, the Google API Services User Data Policy and the app stores\' rules, where they apply, are met by the document as a whole; one the text breaks is named by its article'],
];

/** What a sentence can be, and how the fault is told. Only the first is right. */
const VERDICTS = {
  stands: null,
  untrue: 'is not true of what the app does',
  too_strong: 'promises more than Memoro can stand for',
  repeated: 'is already said',
  unneeded: 'is not needed by the reader',
  unclear: 'cannot be understood by an ordinary reader',
  misplaced: 'belongs somewhere else',
  style: 'breaks the style of the document',
};

const READING_SHAPE = `{ "understood": { "happens": "…", "receives": "…", "decides": "…" }, "sentences": [ { "unit": "<unit id>", "n": 1, "verdict": ${Object.keys(VERDICTS).map((one) => `"${one}"`).join(' | ')}, "why": "… (empty when it stands)", "why_sv": "the same in Swedish" } ], "missing": [ { "unit": "<unit id>", "what": "…", "needed_for": "the article of law that requires it, or the choice the user cannot make without it", "why_sv": "…" } ], "checks": { ${REVIEW.map(([key]) => `"${key}": { "ok": true | false, "why": "…", "why_sv": "…" }`).join(', ')} }, "facts": [ { "id": "F1", "holds": true | false, "why": "…" } ], "covered": [ { "id": "C1", "holds": true | false, "why": "…" } ], "positions": [ { "slug": "…", "holds": true | false, "why": "…" } ], "rewrite": [ { "unit": "<unit id>", "en": "the whole unit written again, or empty when it should go" } ], "account": { "ok": true | false, "why": "…" }, "beside": [ "at most ${BESIDE_MAX} lines" ] }`;

/** A legal document as it would read with the text in its place. */
function asItWouldRead(document, root, written) {
  if (!document) return document;
  const whole = structuredClone({ site: { [root]: document } });
  for (const unit of written.units) {
    const key = unit.replaces ? written.existing.find((one) => one.ref === unit.replaces)?.files?.['en-US']?.key : null;
    if (!Array.isArray(key)) continue;
    const at = key.slice(0, -1).reduce((node, part) => (node && typeof node === 'object' ? node[part] : undefined), whole);
    if (at && typeof at === 'object' && typeof at[key.at(-1)] === 'string') at[key.at(-1)] = unit.en;
  }
  return whole.site[root];
}

const block = (title, body) => `## ${title}\n\n${typeof body === 'string' ? body : JSON.stringify(body, null, 1)}\n`;

function readingPrompt(env, found, context) {
  const { text: written } = found;
  const earlier = found.objections.filter((one) => one.cycle === found.cycle && ['corrected', 'standing'].includes(one.status))
    .map(({ unit, sentence, about, requirement, reason }) => ({ unit, sentence, about, requirement, ...(reason ? { declined_because: reason } : {}) }));
  const changes = written.units.flatMap((unit) => {
    const previous = previousOf(written, unit);
    if (!previous) return [];
    const made = edit(previous['en-US'], unit.en);
    return [{ unit: unit.id, taken_out: made.out, put_in: made.in, sentences_unchanged: made.kept }];
  });
  return {
    dir: context.dir,
    text: [
      'STEP: reading',
      context.dir ? `memoro's main is copied, read-only, at ${context.dir}. Read in it what the app does before you answer.` : '',
      '',
      'The desk wrote this text. Judge it as your role says a text is judged, in this order:',
      '- "understood": before you open any code, read the document as it would read, once, as an ordinary user. Say in your own words, from the text alone, what happens, who receives what, and what the user decides. Where the text does not let you say it, write that.',
      '- "facts": open the files each fact names. Does the code do what the fact states, in every case? A fact marked not built is judged against the need: is it what will be built.',
      '- "covered": does each quoted passage cover what the desk says it covers?',
      '- "positions": open every source and try to refute each position. It holds unless you can show which requirement it breaks. One that goes against what Martin has decided does not hold.',
      `- "sentences": give every sentence of the text its verdict, those kept from before too ("stood": true); judge each by the whole, and let a new sentence that says what another already says be "repeated": ${Object.entries(VERDICTS).map(([key, says]) => (says ? `"${key}" (it ${says})` : `"${key}" (it is true, needed, clear and in its place)`)).join(', ')}.`,
      '- "missing": only what an article of law requires and the whole document does not say, or what the user needs for a choice they have. Name which in "needed_for". A detail of how the app works is not missing. Leaving something out is right when the reader does not need it.',
      '- A check fails only for what no sentence verdict and nothing in "missing" already says, and only for a fault in this text. What is wrong in a register, in the app or in a sentence that stood before goes to "beside".',
      `- "checks": ${REVIEW.map(([key, against]) => `"${key}" — ${against}.`).join(' ')}`,
      '- "rewrite": when a unit fails, the whole unit written again as one text, as a rule shorter, and passing every verdict above itself. Empty list when nothing fails. It is a suggestion to the desk, which writes the text.',
      '- "account": the Swedish account Martin reads before he approves, judged by itself: is anything in it untrue of the English text, or left out that would change his decision? It says nothing about whether the text is right.',
      `- "beside": a fault in the app you could not avoid seeing that does not bear on this text, one line each, at most ${BESIDE_MAX}. You are not asked to look for any, and an empty list is the usual answer.`,
      '',
      'Answer with one JSON object in a ```json block, in exactly this shape:', '', '```', READING_SHAPE, '```', '',
      block('The need', needsOf(env, found)),
      block('What the user gets', written.benefit), block('What the app does with the data', written.data), block('Where the text is shown', written.where),
      block('The text, sentence by sentence', written.units.map((unit) => ({ unit: unit.id, context: unit.context, rests_on: unit.rests_on, sentences: numbered({ units: [unit] }).map(({ n, sentence }) => ({ n, sentence, ...(stood(written, unit.id, sentence) ? { stood: true } : {}) })) }))),
      changes.length ? block('What the text changes in wording the app shows today', changes) : null,
      written.removes.length ? block('Texts that leave the app with this one: is it true that the app no longer needs them', written.removes.map((one) => one.key)) : null,
      block('Covered by', written.covered.length ? written.covered : 'Nothing is quoted.'),
      block('Facts about the app', written.facts.length ? written.facts : 'None stated.'),
      written.positions.length ? block('Positions', written.positions) : null,
      written.decided.length ? block('Martin has decided, and it is not reopened', written.decided) : null,
      block('The Swedish account Martin reads', { 'what the user gets': written.benefit_sv, 'what happens to the data': written.data_sv, 'where it stands': written.where_sv, 'what a press means': written.press_sv || '(nothing to press)', risks: written.risks_sv }),
      earlier.length ? block('What earlier readings of this round found (do not ask back what one of them had taken out)', earlier) : null,
      block('The Privacy Policy as it would read (en-US)', asItWouldRead(context.privacy, 'privacy', written)), block('The Terms as they would read (en-US)', asItWouldRead(context.terms, 'terms', written)),
      block('Approved positions', context.positions.length ? context.positions.map((one) => `### ${one.slug}\n\n${one.text}`).join('\n\n') : 'None yet.'),
      block('Outside rules (read their state; not approvals of text)', context.rules?.length ? context.rules.map((one) => `### ${one.slug}\n\n${one.text}`).join('\n\n') : 'None yet.'),
    ].filter((one) => one !== null).join('\n'),
  };
}

/** Every sentence of the text, by unit and number. */
const numbered = (written) => written.units.flatMap((unit) => sentences(unit.en).map((sentence, at) => ({ unit: unit.id, n: at + 1, sentence })));
/** Whether the sentence stands in the app today, in the place the unit replaces. */
const stood = (written, id, sentence) => sentences(previousOf(written, written.units.find((one) => one.id === id))?.['en-US']).includes(sentence);
const verdictOn = (answer, { unit, n }) => list(answer.sentences).find((one) => one?.unit === unit && one.n === n);

/** What a reading must answer to be a reading: the first thing missing, or null. */
function readingProblem(answer, written) {
  for (const key of ['happens', 'receives', 'decides']) if (!text(answer.understood?.[key])) return `the reading does not say what a user understands (${key})`;
  for (const one of numbered(written)) {
    const said = verdictOn(answer, one);
    if (!Object.hasOwn(VERDICTS, said?.verdict ?? '')) return `the reading gives no verdict on sentence ${one.n} of ${one.unit}`;
    if (VERDICTS[said.verdict] && !text(said.why)) return `the reading does not say why sentence ${one.n} of ${one.unit} fails`;
  }
  for (const [key] of REVIEW) if (typeof answer.checks?.[key]?.ok !== 'boolean') return `the reading does not answer the check ${key}`;
  if (typeof answer.account?.ok !== 'boolean') return 'the reading does not judge the Swedish account';
  const each = (kind, wanted, id) => {
    const answered = new Map(list(answer[kind]).map((one) => [one?.[id], one]));
    const missing = wanted.find((one) => typeof answered.get(one[id])?.holds !== 'boolean');
    return missing ? `the reading does not say whether ${missing[id]} holds` : null;
  };
  return each('facts', written.facts, 'id') ?? each('covered', written.covered, 'id') ?? each('positions', written.positions, 'slug')
    ?? (Array.isArray(answer.missing) ? null : 'the reading does not list what is missing');
}

/**
 * What the reading found, as the case keeps it: each new sentence that does not stand (one the app already shows is
 * told beside them and holds nothing up), each failed check of the whole,
 * each fact, passage or position that does not hold, and a fault in the Swedish account. Something missing counts
 * only when it names the law or the user's choice that needs it; the rest is struck, so a text does not grow by
 * details.
 */
function objectionsOf(found, answer, written) {
  const raised = [
    ...numbered(written).flatMap((one) => {
      const { verdict, why, why_sv: sv } = verdictOn(answer, one);
      return VERDICTS[verdict] && !stood(written, one.unit, one.sentence) ? [{ unit: one.unit, sentence: one.sentence, fault: verdict, about: why, requirement: `the sentence ${VERDICTS[verdict]}`, summary_sv: sv }] : [];
    }),
    ...list(answer.missing).map((one) => ({ unit: text(one?.unit), fault: 'missing', about: one?.what, requirement: one?.needed_for, summary_sv: one?.why_sv })),
    ...REVIEW.filter(([key]) => !answer.checks[key].ok).map(([key, against]) => ({ unit: `check:${key}`, fault: key, about: answer.checks[key].why, requirement: against, summary_sv: answer.checks[key].why_sv })),
    ...[['facts', 'id', 'fact', 'the code does what the fact states'], ['covered', 'id', 'covered', 'the quoted passage covers what it is said to cover'], ['positions', 'slug', 'position', 'the position holds against its sources']]
      .flatMap(([kind, id, label, requirement]) => list(answer[kind]).filter((one) => one?.holds === false).map((one) => ({ unit: `${label}:${one[id]}`, fault: 'ground', about: one.why, requirement }))),
    ...(answer.account.ok ? [] : [{ unit: SUMMARY, fault: 'account', about: answer.account.why, requirement: 'the Swedish account says what the English text says' }]),
  ];
  const before = found.objections.length;
  return raised.map((one, at) => ({
    id: `O${before + at + 1}`, cycle: found.cycle, reading: found.readings + 1, status: text(one.requirement) ? 'open' : 'struck',
    unit: one.unit, fault: one.fault, ...(one.sentence ? { sentence: one.sentence } : {}), about: text(one.about), misled: '', requirement: text(one.requirement), summary_sv: text(one.summary_sv),
  }));
}

/** Each fact as the approval keeps it: with the hash of every file the reading saw it in. */
const statementsOf = (facts, dir) => facts.map((one) => ({
  id: one.id, statement: one.statement, built: one.built, files: Object.fromEntries(one.files.map((file) => [file, dir ? fileHash(dir, file) : null])),
}));

/**
 * One reading of the text as it stands, by a separate session. Returns `{ refused }`, `{ failed }` when the
 * session did not answer (nothing changes, and it is run again), or `{ read }` with the case.
 */
export async function readText(env, name, { now = () => new Date(), tools = realTools(env), avoid = null } = {}) {
  const found = readCase(env, name);
  if (found?.rule) return { refused: 'this is a rule case, not a legal text' };
  if (!found) return { refused: `no legal case ${name}` };
  if (found.stage !== 'written') {
    return { refused: found.stage === 'need' ? `${name} has no text yet — mc legal write ${name} --file <path>`
      : found.stage === 'read' || found.stage === 'ready' ? `${name} is read as it stands — a rewritten text is read again` : `${name} is ${found.stage}` };
  }
  if (found.readings >= MAX_READINGS) return { refused: `${name} has had its ${MAX_READINGS} readings this round` };
  let asked;
  try {
    const context = tools.context();
    asked = await tools.ask({ name, step: 'reading', cls: 'review', avoid, prompt: readingPrompt(env, found, context) });
    const problem = readingProblem(asked.answer, found.text);
    if (problem) throw new Error(problem);
    asked.dir = context.dir;
  } catch (error) { return { failed: error.message || String(error) }; }
  const { answer, dir, ...by } = asked;
  const at = now();
  const read = changeCase(env, name, (current) => {
    if (current.seq !== found.seq) return false;
    current.steps += 1;
    writeJsonAtomic(join(caseDir(env, name), 'steps', `${String(current.steps).padStart(2, '0')}-reading.json`), { step: 'reading', at: at.toISOString(), cycle: current.cycle, ...by, answer });
    current.objections.push(...objectionsOf(current, answer, current.text));
    current.readings += 1;
    const ids = new Set(current.text.units.map((one) => one.id));
    current.reading = { by, at: at.toISOString(),
      understood: Object.fromEntries(['happens', 'receives', 'decides'].map((key) => [key, text(answer.understood[key])])),
      rewrite: list(answer.rewrite).filter((one) => ids.has(one?.unit) && typeof one.en === 'string').map((one) => ({ unit: one.unit, en: one.en.trim() })),
      stood: numbered(current.text).filter((one) => stood(current.text, one.unit, one.sentence) && VERDICTS[verdictOn(answer, one).verdict]).map((one) => ({ unit: one.unit, sentence: one.sentence, why: text(verdictOn(answer, one).why) })),
      beside: list(answer.beside).map(text).filter(Boolean).slice(0, BESIDE_MAX) };
    current.statements = statementsOf(current.text.facts, dir);
    Object.assign(current, { stage: 'read', seq: current.seq + 1 });
    return true;
  }, { now: at });
  return read ? { read } : { failed: 'the case changed while it was read' };
}

// --------------------------------------------------------------------------- answer

/**
 * The desk's reason for each open objection it declines: `{ objection, reason }`, to be shown to Martin. What is
 * taken in is met by writing the whole text again. An untrue sentence, the ground and the Swedish account are
 * corrected, never declined. Returns `{ refused }`, `{ problems }` or `{ answered }`.
 */
export function answerObjections(env, name, answers, { now = new Date() } = {}) {
  const found = readCase(env, name);
  if (found?.rule) return { refused: 'this is a rule case, not a legal text' };
  if (!found) return { refused: `no legal case ${name}` };
  if (found.stage !== 'read') return { refused: `${name} is ${found.stage}; objections are answered after a reading` };
  const open = new Map(openObjections(found).map((one) => [one.id, one]));
  const problems = [];
  const seen = new Set();
  for (const one of list(answers)) {
    const objection = open.get(one?.objection);
    if (!objection || seen.has(objection.id)) { problems.push(`${one?.objection ?? '(none)'} is no open objection, or is answered twice`); continue; }
    seen.add(objection.id);
    if (one.taken === true) problems.push(`${objection.id} is taken in by writing the whole text again (mc legal write), not by an edit inside it`);
    else if (!text(one.reason)) problems.push(`${objection.id} is declined without a reason`);
    else if (objection.unit === SUMMARY) problems.push(`${objection.id} is about the Swedish account — correct it with mc legal write, the text as it stands; it cannot be declined`);
    else if (/^(?:fact|covered|position):/u.test(objection.unit)) problems.push(`${objection.id} is about ${objection.unit} — correct the ground and write the text again; it cannot be declined`);
    // Martin is never asked to approve a sentence over a finding that it is not true.
    else if (objection.fault === 'untrue') problems.push(`${objection.id} says a sentence is not true — write the text again; it cannot be declined`);
  }
  if (problems.length) return { problems };
  const answered = changeCase(env, name, (current) => {
    if (current.seq !== found.seq) return false;
    for (const one of list(answers)) Object.assign(current.objections.find((each) => each.id === one.objection), { status: 'standing', reason: text(one.reason) });
    delete current.translations;
    delete current.shown;
    current.seq += 1;
    return true;
  }, { now });
  return answered ? { answered } : { refused: `${name} changed meanwhile — run it again` };
}

// ------------------------------------------------------------------------ translate

/**
 * The units as the translating session takes them. One that replaces a text the app already shows carries that
 * text's wording in each language, so the translation changes what the English changed and keeps the rest of an
 * approved translation as it stands. One whose edit mends the English alone is not handed over: its translations
 * stand.
 */
export function unitsToTranslate(written) {
  return written.units.filter((unit) => !unit.english_only).map((unit) => {
    const previous = previousOf(written, unit);
    return { id: unit.id, en: unit.en, context: unit.context, ...(previous ? { previous } : {}) };
  });
}

/**
 * Where a translation of an edit does not change what the English changed: more sentences taken out or put in
 * than the English edit's own, none where the English has some, or other sentences than the English edit's.
 * The rest of an approved translation is not this case's to rewrite, and an edit the translation misses would
 * leave the old meaning standing in that language.
 */
function drift(written, translations) {
  const said = (list) => (list.length ? list.map((one) => `“${one}”`).join(' ') : 'nothing');
  const numbered = (list) => (list.length ? list.join(', ') : 'none');
  return written.units.flatMap((unit) => {
    const previous = previousOf(written, unit);
    if (!previous || unit.english_only) return [];
    const english = edit(previous['en-US'], unit.en);
    const where = places(previous['en-US'], unit.en);
    return LOCALES.slice(1).filter((locale) => previous[locale]).flatMap((locale) => {
      const made = edit(previous[locale], translations[locale][unit.id]);
      const counts = `the English edit takes out ${english.out.length} and puts in ${english.in.length}; the translation takes out ${said(made.out)} and puts in ${said(made.in)}`;
      if (made.in.length > english.in.length || made.out.length > english.out.length) return [`${locale} ${unit.id}: ${counts}`];
      if ((english.out.length && !made.out.length) || (english.in.length && !made.in.length)) return [`${locale} ${unit.id}: ${counts} — the edit is missing from the translation`];
      // Sentence for sentence where both languages cut the text alike: the edit stands in the same sentences.
      const there = places(previous[locale], translations[locale][unit.id]);
      if (there.was === where.was && there.is === where.is && (String(there.out) !== String(where.out) || String(there.in) !== String(where.in))) {
        return [`${locale} ${unit.id}: the English edit takes out sentence ${numbered(where.out)} and puts in sentence ${numbered(where.in)}; the translation takes out sentence ${numbered(there.out)} and puts in sentence ${numbered(there.in)}`];
      }
      return [];
    });
  });
}

/** The translation to every language of `TRANSLATED`. Returns `{ refused }`, `{ failed }`, `{ unclean }` or `{ ready }`. */
export async function translateText(env, name, { now = () => new Date(), tools = realTools(env) } = {}) {
  const found = readCase(env, name);
  if (found?.rule) return { refused: 'this is a rule case, not a legal text' };
  if (!found) return { refused: `no legal case ${name}` };
  if (found.stage !== 'read') return { refused: found.stage === 'ready' ? `${name} is already translated` : `${name} is ${found.stage}; a text is translated when it has been read` };
  const open = openObjections(found);
  if (open.length) return { refused: `${name} has ${open.length} unanswered objection${open.length === 1 ? '' : 's'} (${open.map((one) => one.id).join(', ')}) — mc legal answer ${name} --file <path>` };
  const units = unitsToTranslate(found.text);
  let result = { translationModel: null, translations: {} };
  if (units.length) {
    try { result = await tools.translate({ name, units }); } catch (error) { return { failed: error.message || String(error) }; }
  }
  const translations = Object.fromEntries(LOCALES.slice(1).map((locale) => [locale, { ...result.translations?.[locale] }]));
  // An edit that mends the English alone keeps the wording its place has in the other languages.
  for (const unit of found.text.units.filter((one) => one.english_only)) {
    for (const locale of LOCALES.slice(1)) translations[locale][unit.id] = previousOf(found.text, unit)[locale];
  }
  const missing = LOCALES.slice(1).flatMap((locale) => found.text.units.filter((one) => !text(translations[locale][one.id])).map((one) => `${locale} ${one.id}`));
  if (missing.length) return { unclean: `no translation of ${missing.join(', ')}` };
  const drifted = drift(found.text, translations);
  if (drifted.length) return { unclean: `the translation did not change what the English edit changed; nothing changed, run it again\n  ${drifted.join('\n  ')}` };
  const at = now();
  const ready = changeCase(env, name, (current) => {
    if (current.seq !== found.seq) return false;
    current.steps += 1;
    writeJsonAtomic(join(caseDir(env, name), 'steps', `${String(current.steps).padStart(2, '0')}-translation.json`), { step: 'translation', at: at.toISOString(), cycle: current.cycle, model: result.translationModel ?? null, answer: result });
    current.translations = translations;
    delete current.shown;
    Object.assign(current, { stage: 'ready', seq: current.seq + 1 });
    return true;
  }, { now: at });
  return ready ? { ready } : { failed: 'the case changed while it was translated' };
}

// -------------------------------------------------------------------------- approve

const coveredWords = (written) => (written.covered.length
  ? written.covered.map((one) => `- ${one.doc}: “${one.quote}” — ${one.covers}`).join('\n')
  : 'Nothing in the Privacy Policy or the Terms is relied on.');

/**
 * Martin's approval, stored once and first: what he read, as he read it, with his words. It is given on one page,
 * so it is refused until the page of exactly this text has been printed (`mc legal page`), and that page is kept
 * with it. `render` makes the page. Everything after this is made from the stored record. Returns `{ refused }`
 * or `{ approved }`.
 */
export function approve(env, name, { words, render, now = new Date() }) {
  const found = readCase(env, name);
  if (found?.rule) return { refused: 'this is a rule case, not a legal text' };
  if (!found) return { refused: `no legal case ${name}` };
  if (found.stage !== 'ready') return { refused: `${name} is ${found.stage}, not ready: Martin approves a text that is read and translated (mc legal page ${name})` };
  if (found.unread_need) return { refused: `${name} has a new need the text has not taken in — read it (mc legal ${name}) and write the text again` };
  if (!text(words)) return { refused: 'an approval carries Martin\'s words: --words "<what he said>"' };
  const page = render(found);
  if (found.shown?.sha256 !== pageHash(page)) {
    return { refused: `the page of ${name} as it stands has not been shown — print it (mc legal page ${name}), show Martin all of it, and approve on what he says after it; words he said before it approve nothing` };
  }
  const approved = changeCase(env, name, (current) => {
    if (current.seq !== found.seq) return false;
    const written = current.text;
    const existing = new Map(written.existing.map((one) => [one.ref, one.files]));
    current.approval = {
      id: randomBytes(6).toString('hex'),
      at: now.toISOString(),
      words: text(words),
      title: written.title, kind: written.kind, benefit: written.benefit, data: written.data, where: written.where,
      covered: coveredWords(written),
      units: written.units.map((one) => ({
        id: one.id, 'en-US': one.en, ...Object.fromEntries(LOCALES.slice(1).map((locale) => [locale, current.translations[locale][one.id]])),
        replaces: one.replaces && existing.has(one.replaces) ? existing.get(one.replaces) : null,
      })),
      positions: written.positions,
      // What he decided for this text is part of its record; it is no position for other texts to rest on.
      decided: written.decided.map((one) => ({ ...one, at: one.at || now.toISOString().slice(0, 10) })),
      statements: current.statements ?? [],
      standing: standingObjections(current).map(({ id, unit, about, misled, requirement, reason }) => ({ id, unit, about, misled, requirement, declined_because: reason })),
      checked_by: current.reading?.by ?? null,
      removes: written.removes,
      written_by: written.by,
      need: current.needs.map((one) => readFileSync(join(caseDir(env, name), one.file), 'utf8')),
      page, shown: current.shown.at,
    };
    current.publication = { state: 'pending', attempts: 0 };
    Object.assign(current, { stage: 'approved', seq: current.seq + 1 });
    return true;
  }, { now });
  return approved ? { approved } : { refused: `${name} changed meanwhile — show Martin the page again` };
}

/** Note that the page as it stands was printed for Martin, so an approval can name it. Returns the case, or null. */
export function pageShown(env, name, page, { now = new Date() } = {}) {
  return changeCase(env, name, (current) => {
    if (current.stage !== 'ready') return false;
    current.shown = { sha256: pageHash(page), at: now.toISOString() };
    return true;
  }, { now });
}

/** A case nobody needs any more. An approved one is never dropped: its record is in memoro. */
export function dropCase(env, name, { reason, now = new Date() }) {
  const found = readCase(env, name);
  if (!found) return { refused: `no legal case ${name}` };
  if (!['need', 'written', 'read', 'ready', ...(found.rule ? ['stopped'] : [])].includes(found.stage)) return { refused: `${name} is ${found.stage} and cannot be dropped` };
  if (!text(reason)) return { refused: 'a drop says why: --reason "<text>"' };
  const dropped = changeCase(env, name, (current) => {
    if (current.seq !== found.seq || current.stage !== found.stage) return false;
    Object.assign(current, { stage: 'dropped', dropped: { reason: text(reason), at: now.toISOString() }, seq: current.seq + 1 });
    return true;
  }, { now });
  return dropped ? { dropped } : { refused: `${name} changed meanwhile — try again` };
}
