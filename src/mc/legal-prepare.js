/**
 * How a legal case goes from a need to a text ready for Martin, one stored step at a time:
 *
 *   coverage → (research → refute) → draft → counter → whole → translate → ready
 *
 * `counter` is the fixed review of the English original, the same for every text; `whole` also lists what the
 * text states about the app, which `mc legal check` holds the build to.
 *
 * Each step is one reading or one translation run. What it answered is stored in `steps/` and the case moves on;
 * a run that breaks changes nothing but when the step is tried again. A case goes to Martin unfinished only
 * after three rounds without a clean result, when an objection returns after it was corrected, or for a real
 * choice. An objection counts only when it names what an ordinary user would be misled about or which
 * requirement is broken.
 */
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { writeJsonAtomic } from './atomic-write.js';
import { MAX_ROUNDS, PREPARING, caseDir, changeCase, needsOf, openCase, readCase, reliedOn, slug } from './legal-case.js';
import { fileHash, fileProblem } from './legal-check.js';
import { PLACE_RULE, PLACE_SHAPE, placeProblem } from './legal-place.js';
import { askModel, memoroContext, translateUnits } from './legal-session.js';

const RETRY_MS = 5 * 60_000;
const RETRY_MAX_MS = 6 * 60 * 60_000;
const UNIT_ID = /^[A-Za-z0-9_-]+$/u;
const STANDING = ['open', 'standing'];
const LOCALES = ['en-US', 'sv-SE', 'da-DK'];

export const realTools = (env, deps = {}) => ({
  ask: (call) => askModel({ ...call, env, deps }),
  translate: (call) => translateUnits({ ...call, env, deps }),
  context: () => memoroContext(env),
});

// ------------------------------------------------------------------------- answers

const text = (value) => (typeof value === 'string' ? value.trim() : '');
const list = (value) => (Array.isArray(value) ? value : []);

function required(value, fields, where) {
  for (const field of fields) if (!text(value?.[field])) throw new Error(`${where} does not say ${field}`);
}

const choiceItem = (choice) => ({
  about: 'choice', summary: text(choice.question), summary_sv: text(choice.question_sv), means_sv: text(choice.means_sv),
  recommendation: text(choice.recommendation), recommendation_sv: text(choice.recommendation_sv),
});

const objectionItem = (one) => ({
  about: one.unit, summary: one.about || one.requirement || one.misled, summary_sv: one.summary_sv || one.about, means_sv: one.means_sv,
  recommendation: one.change, recommendation_sv: one.recommendation_sv,
});

function realChoice(choice, where) {
  if (!choice) return null;
  required(choice, ['question', 'question_sv', 'means_sv', 'recommendation', 'recommendation_sv'], `${where}'s choice`);
  return choiceItem(choice);
}

/**
 * The texts the app already shows. Every language says its one place, or null where the text does not stand in it:
 * a wording left out here would stay in the app after the new one is approved.
 */
function existingTexts(value, dir) {
  const taken = new Set();
  for (const one of list(value)) {
    required(one, ['ref'], 'an existing text');
    if (taken.has(one.ref)) throw new Error(`two existing texts are named ${one.ref}`);
    taken.add(one.ref);
    if (!LOCALES.some((locale) => one.files?.[locale])) throw new Error(`the existing text ${one.ref} has no place`);
    for (const locale of LOCALES) {
      const place = one.files[locale];
      if (place === null) continue;
      const problem = place === undefined ? `${locale} is not answered` : placeProblem(place, dir);
      if (problem) throw new Error(`the existing text ${one.ref}: ${problem}`);
      const at = JSON.stringify([place.file, place.key ?? place.around]);
      if (taken.has(at)) throw new Error(`the existing text ${one.ref} names a place already named`);
      taken.add(at);
    }
  }
  return list(value);
}

/** What the text states about the app, with the hash of each file the reading saw it in. */
function statementsOf(value, dir) {
  if (!list(value).length) throw new Error('the whole-check lists no statement');
  return value.map((one, at) => {
    required(one, ['statement'], 'a statement');
    if (typeof one.built !== 'boolean') throw new Error('the whole-check does not say whether a statement is built');
    const files = list(one.files);
    if (one.built && !files.length) throw new Error(`the statement "${one.statement}" is built and names no file`);
    for (const file of files) {
      const problem = fileProblem(file) ?? (!dir || existsSync(join(dir, file)) ? null : `${file} is not in memoro`);
      if (problem) throw new Error(`a statement: ${problem}`);
    }
    return { id: `S${at + 1}`, statement: text(one.statement), built: one.built, files: Object.fromEntries(files.map((file) => [file, dir ? fileHash(dir, file) : null])) };
  });
}

// --------------------------------------------------------------------------- judge

/** A failed check the reading also objected to is that objection; on its own it becomes one. */
function failedChecks(answer, checks, reading) {
  return checks.flatMap(([key, requirement]) => {
    const check = answer.checks?.[key];
    if (typeof check?.ok !== 'boolean') throw new Error(`the ${reading} does not answer ${key}`);
    if (check.ok || list(answer.objections).some((one) => text(one?.misled) || text(one?.requirement))) return [];
    return [{ unit: `check:${key}`, about: text(check.why), requirement, summary_sv: text(check.why_sv) || text(check.why) }];
  });
}

/**
 * File what a reading objected to. An objection that names neither what misleads nor what is broken is struck,
 * as is one that only repeats what Martin has decided. One that returns after it was corrected is Martin's.
 */
export function judge(found, raised, by) {
  const counting = [];
  let returned = false;
  for (const one of list(raised)) {
    const earlier = found.objections.find((each) => each.id === one?.returns);
    const entry = {
      id: `O${found.objections.length + 1}`, by, cycle: found.cycle, round: found.round, returns: earlier?.id ?? null,
      unit: text(one?.unit), about: text(one?.about), misled: text(one?.misled), requirement: text(one?.requirement), change: text(one?.change),
      summary_sv: text(one?.summary_sv), means_sv: text(one?.means_sv), recommendation_sv: text(one?.recommendation_sv),
    };
    const counts = Boolean(entry.misled || entry.requirement) && earlier?.status !== 'settled';
    entry.status = counts ? 'open' : 'struck';
    found.objections.push(entry);
    if (!counts) continue;
    counting.push(entry);
    if (earlier?.status === 'corrected') returned = true;
  }
  return { counting, returned };
}

/** The case stops at Martin: what he is asked, in the items his page shows. */
function toMartin(found, why, items, now) {
  for (const one of found.objections) if (one.status === 'open') one.status = 'standing';
  found.decision = { why, items, from: found.stage, at: now.toISOString() };
  found.stage = 'decision';
}

/** After a reading of the text: on, round again, or to Martin. There is no fourth round. */
function afterReading(found, { counting, returned }, clean, now) {
  if (returned) toMartin(found, 'returned', counting.map(objectionItem), now);
  else if (!counting.length) found.stage = clean;
  else if (found.round >= MAX_ROUNDS) toMartin(found, 'rounds', counting.map(objectionItem), now);
  else { found.round += 1; found.stage = 'draft'; }
}

// ------------------------------------------------------------------------- prompts

const block = (title, body) => `## ${title}\n\n${typeof body === 'string' ? body : JSON.stringify(body, null, 1)}\n`;

function prompt(context, step, task, shape, blocks) {
  return {
    dir: context.dir,
    text: [
      `STEP: ${step}`,
      context.dir ? `memoro's main is copied, read-only, at ${context.dir}. Read in it what the app does before you state it.` : '',
      '', task, '', 'Answer with one JSON object in a ```json block, in exactly this shape:', '', '```', shape, '```', '',
      ...blocks.filter(Boolean),
    ].join('\n'),
  };
}

const publicTexts = (context) => [block('The Privacy Policy (en-US)', context.privacy), block('The Terms (en-US)', context.terms)];
const approved = (context) => block('Approved positions', context.positions.length ? context.positions.map((one) => `### ${one.slug}\n\n${one.text}`).join('\n\n') : 'None yet.');
const decided = (found) => {
  const own = found.positions.filter((one) => one.by === 'Martin');
  return own.length ? block('Martin has decided, and it is not reopened', own) : null;
};
const earlierObjections = (found, filter) => {
  const earlier = found.objections.filter((one) => ['corrected', 'settled'].includes(one.status) && filter(one))
    .map(({ id, status, unit, about, misled, requirement }) => ({ id, status, unit, about, misled, requirement }));
  return earlier.length ? block('Objections already dealt with', earlier) : null;
};

const CHOICE_SHAPE = '"choice": null | { "question": "…", "question_sv": "…", "means_sv": "…", "recommendation": "…", "recommendation_sv": "…" }';
const FINDINGS_SHAPE = '"service_findings": [ { "title": "…", "finding": "…", "data": "what is done with the data", "where": "where it shows" } ]';
const OBJECTION_SHAPE = '{ "unit": "<unit id>", "about": "…", "misled": "what an ordinary user would be misled about, or empty", "requirement": "the requirement that is broken, or empty", "change": "the smallest change", "returns": null | "O3", "summary_sv": "…", "means_sv": "…", "recommendation_sv": "…" }';

/** The fixed review of the English original: the check, what it is judged against, and the requirement it is. */
const REVIEW = [
  ['terminology', 'memoro me is the service and Memoro the company, whoever acts is named rightly, and one thing has one name, as in docs/legal/legal-system-contract.md § Writing Standard and the Privacy Policy', 'the names and terms of the legal texts are used'],
  ['writing', 'the Writing Standard in docs/legal/legal-system-contract.md', 'the text follows the writing standard'],
  ['commitments', 'nothing goes against or promises more than docs/legal/public-commitments-register.md', 'the public commitments hold'],
  ['providers', 'every fact about a provider or the data agrees with docs/legal/provider-register.md and docs/legal/data-ground-truth.md', 'the provider and data facts are right'],
  ['outside', 'GDPR Art. 13 and 14, the Google API Services User Data Policy and the app stores\' rules, where they apply', 'the outside requirements are met'],
  ['reader', 'what an ordinary user understands it to say, not word for word; what the user does or sets themself is covered', 'an ordinary user is not misled'],
];

// --------------------------------------------------------------------------- steps

// Each step returns `{ model, answer, apply(found, now) }`; `apply` moves the case and returns the findings about
// the whole service that become cases of their own.
const STEPS = {
  async coverage({ env, found, tools, context }) {
    const { answer, ...model } = await tools.ask({ name: found.name, step: 'coverage', cls: 'decision', prompt: prompt(context, 'coverage',
      'What already covers this need? Start from the Privacy Policy, the Terms and the approved positions; usually they cover it and only a short text is written. Name under "new" only a kind of data, a purpose or a type of recipient that none of them covers. Name under "existing" each text the app already shows for this need, with the place and the exact current wording in each language, or null for a language it does not stand in. ' + PLACE_RULE,
      `{ "title": "the text's name", "kind": "permission" | "information", "new": [ { "slug": "…", "kind": "data" | "purpose" | "recipient", "what": "…", "changed": "for an approved position only: which law or fact has changed" } ], "covered": "what covers the rest, and where", "existing": [ { "ref": "…", "files": { "en-US": null | <place>, "sv-SE": null | <place>, "da-DK": null | <place> } } ] (a <place> is ${PLACE_SHAPE}), ${CHOICE_SHAPE}, ${FINDINGS_SHAPE} }`,
      [block('The need', needsOf(env, found)), ...publicTexts(context), approved(context), decided(found)]) });
    if (!['permission', 'information'].includes(answer.kind)) throw new Error('the coverage reading does not say permission or information');
    required(answer, ['covered'], 'the coverage reading');
    const known = new Set(context.positions.map((one) => one.slug));
    // An approved position is reused: it is investigated again only when the reading shows what changed.
    const fresh = list(answer.new).filter((one) => { required(one, ['slug', 'what'], 'a new item'); return !known.has(one.slug) || text(one.changed); });
    const existing = existingTexts(answer.existing, context.dir);
    const choice = realChoice(answer.choice, 'the coverage reading');
    return { model, answer, apply(current, now) {
      current.coverage = { title: text(answer.title) || current.title, kind: answer.kind, new: fresh, covered: text(answer.covered), existing };
      if (choice) toMartin(current, 'choice', [choice], now);
      else current.stage = fresh.length ? 'research' : 'draft';
      return answer.service_findings;
    } };
  },

  async research({ env, found, tools, context }) {
    const open = found.objections.filter((one) => one.status === 'open');
    const { answer, ...model } = await tools.ask({ name: found.name, step: 'research', cls: 'decision', prompt: prompt(context, 'research',
      'Investigate each new item, and nothing else. Each position rests on primary sources you have opened, each cited with its URL and the words relied on. Where law is unsettled, take the more cautious option unless it noticeably harms the function. No position ends with "ask a lawyer". Where objections are listed, correct the position for each.',
      `{ "positions": [ { "slug": "…", "question": "…", "position": "…", "facts": "the facts about the app it rests on", "sources": [ { "url": "https://…", "quote": "…" } ] } ], ${CHOICE_SHAPE} }`,
      [block('The need', needsOf(env, found)), block('New items', found.coverage.new), open.length ? block('Objections to correct', open) : null,
        open.length ? block('The positions objected to', found.positions) : null, ...publicTexts(context), approved(context), decided(found)]) });
    if (!list(answer.positions).length) throw new Error('the research reading gives no position');
    for (const one of answer.positions) {
      required(one, ['slug', 'question', 'position'], 'a position');
      if (!UNIT_ID.test(one.slug)) throw new Error(`a position's slug ${one.slug} is not letters, digits, - and _`);
      if (!list(one.sources).some((source) => /^https?:\/\//u.test(text(source?.url)))) throw new Error(`the position ${one.slug} cites no source`);
    }
    const choice = realChoice(answer.choice, 'the research reading');
    return { model, answer, apply(current, now) {
      current.positions = [...current.positions.filter((one) => one.by === 'Martin'), ...answer.positions];
      current.researched_by = model;
      for (const one of current.objections) if (one.status === 'open') one.status = 'corrected';
      if (choice) toMartin(current, 'choice', [choice], now);
      else current.stage = 'refute';
    } };
  },

  async refute({ found, tools, context }) {
    const { answer, ...model } = await tools.ask({ name: found.name, step: 'refute', cls: 'review', independent: true, author: found.researched_by ?? null, prompt: prompt(context, 'refute',
      'Another model wrote these positions. Open every source and try to refute each position. A position holds unless you can show which requirement it breaks or what an ordinary user would be misled about. One that goes against what Martin has decided does not hold: the requirement it breaks is his decision.',
      `{ "results": [ { "slug": "…", "holds": true | false, ${OBJECTION_SHAPE.slice(2, -2)} } ] }`,
      [block('The positions', found.positions.filter((one) => one.by !== 'Martin')), earlierObjections(found, (one) => one.by === 'refute'), decided(found)]) });
    if (!list(answer.results).length) throw new Error('the refuting reading gives no result');
    const results = new Map(answer.results.map((one) => [one?.slug, one]));
    for (const one of found.positions) if (one.by !== 'Martin' && typeof results.get(one.slug)?.holds !== 'boolean') throw new Error(`the refuting reading does not say whether ${one.slug} holds`);
    return { model, answer, apply(current, now) {
      const raised = answer.results.filter((one) => one.holds === false).map((one) => ({ ...one, unit: `position:${one.slug}` }));
      const { counting, returned } = judge(current, raised, 'refute');
      // One objected to, or whose objection Martin has already settled, is not a position the text may rest on.
      const settled = new Set(current.objections.filter((one) => one.status === 'settled').map((one) => one.id));
      const fell = new Set([...counting.map((one) => one.unit), ...raised.filter((one) => settled.has(one.returns)).map((one) => one.unit)]);
      for (const one of current.positions) if (one.by !== 'Martin') one.held = !fell.has(`position:${one.slug}`);
      if (returned) toMartin(current, 'returned', counting.map(objectionItem), now);
      else if (!counting.length) { current.stage = 'draft'; current.positions = reliedOn(current.positions); }
      else if (current.research_round >= MAX_ROUNDS) toMartin(current, 'rounds', counting.map(objectionItem), now);
      else { current.research_round += 1; current.stage = 'research'; }
    } };
  },

  async draft({ env, found, tools, context }) {
    const open = found.objections.filter((one) => one.status === 'open');
    const { answer, ...model } = await tools.ask({ name: found.name, step: 'draft', cls: 'decision', prompt: prompt(context, 'draft',
      'Write the English original (en-US): only what the policy and the Terms do not already say, in the words of an ordinary user. Benefit, technical solution and text are one whole, and any of them may change. Where the text already stands in the app, give the exact current wording each unit replaces. Where objections or a change are listed, meet each. Under "removes", name each text registered in docs/legal/register.json that the app no longer shows once this is built. The fields ending in _sv are Swedish, for Martin, without technical detail; "where_sv" is a small picture in plain text of where the text stands.',
      `{ "units": [ { "id": "letters-digits", "en": "…", "context": "where and what it is, for the translator", "replaces": "the existing ref this unit alone replaces, or null" } ], "benefit": "…", "data": "…", "where": "…", "benefit_sv": "…", "data_sv": "…", "where_sv": "…", "press_sv": "what a press means, or empty for a text nobody presses", "risks_sv": [ "…" ], "removes": [ { "key": "the registered language key", "sv": "the words that go, in Swedish" } ], ${CHOICE_SHAPE} }`,
      [block('The need', needsOf(env, found)), block('What covers it', found.coverage.covered), found.coverage.existing.length ? block('Where the app already shows it', found.coverage.existing) : null,
        found.positions.length ? block('Positions for this case', found.positions) : null, found.draft ? block('The text as it stands', found.draft.units) : null,
        open.length ? block('Objections to meet', open) : null, found.change ? block('The change Martin asks for', found.change) : null,
        ...publicTexts(context), approved(context), decided(found)]) });
    required(answer, ['benefit', 'data', 'where', 'benefit_sv', 'data_sv', 'where_sv'], 'the draft');
    if (!list(answer.units).length) throw new Error('the draft has no text');
    const ids = new Set();
    const free = new Set(found.coverage.existing.map((one) => one.ref));
    for (const one of answer.units) {
      required(one, ['id', 'en'], 'a unit of the draft');
      if (!UNIT_ID.test(one.id) || ids.has(one.id)) throw new Error(`the draft's unit id ${one.id} is not one unique name of letters, digits, - and _`);
      ids.add(one.id);
      // Taken for a new text, or beside another unit in the same place, its wording would never reach the app.
      if (one.replaces && !free.delete(one.replaces)) throw new Error(`the draft's unit ${one.id} replaces ${one.replaces}, which is no existing text or already replaced`);
    }
    for (const one of list(answer.removes)) required(one, ['key', 'sv'], 'a removed text of the draft');
    const choice = realChoice(answer.choice, 'the draft');
    return { model, answer, apply(current, now) {
      const { units, benefit, data, where, benefit_sv, data_sv, where_sv, press_sv = '', risks_sv = [], removes = [] } = answer;
      current.draft = { units, benefit, data, where, benefit_sv, data_sv, where_sv, press_sv, risks_sv: list(risks_sv), removes: list(removes), by: model };
      delete current.translations;
      for (const one of current.objections) if (one.status === 'open') one.status = 'corrected';
      if (choice) toMartin(current, 'choice', [choice], now);
      else current.stage = 'counter';
    } };
  },

  async counter({ found, tools, context }) {
    const { answer, ...model } = await tools.ask({ name: found.name, step: 'counter', cls: 'review', independent: true, author: found.draft.by, prompt: prompt(context, 'counter',
      `Another model wrote this text. This is the fixed review of the English original: answer each check by what it is judged against. ${REVIEW.map(([key, against]) => `"${key}" — ${against}.`).join(' ')} Object only where you can name what an ordinary user would be misled about or which requirement is broken. A finding about the whole service goes under "service_findings", not here. Set "returns" when an objection is one already dealt with that is back.`,
      `{ "checks": { ${REVIEW.map(([key]) => `"${key}": { "ok": true | false, "why": "…", "why_sv": "…" }`).join(', ')} }, "objections": [ ${OBJECTION_SHAPE} ], ${FINDINGS_SHAPE} }`,
      [block('Where the text is shown', found.draft.where), block('The text', found.draft.units), block('What covers the rest', found.coverage.covered),
        ...publicTexts(context), earlierObjections(found, (one) => one.by !== 'refute'), decided(found)]) });
    if (!Array.isArray(answer.objections)) throw new Error('the counter-reading does not list its objections');
    const failed = failedChecks(answer, REVIEW.map(([key, , requirement]) => [key, requirement]), 'fixed review');
    return { model, answer, apply(current, now) {
      afterReading(current, judge(current, [...answer.objections, ...failed], 'counter'), 'whole', now);
      return answer.service_findings;
    } };
  },

  async whole({ env, found, tools, context }) {
    const { answer, ...model } = await tools.ask({ name: found.name, step: 'whole', cls: 'review', independent: true, author: found.draft.by, prompt: prompt(context, 'whole',
      'Check benefit, technical solution and text as one whole, four ways: "true" — every sentence is true of what the app does; "covered" — everything done with the data is covered by the text or the Privacy Policy; "needed" — all data fetched is needed for the benefit; "benefit" — the benefit survives. Object as an ordinary user would be misled or a requirement is broken. Under "statements", list every fact the text states about what the app does: "built" says whether the code does it today, and "files" name the source files whose behaviour makes it true, the smallest set and never a language file or a document; for one not built yet, only files that exist.',
      `{ "checks": { "true": { "ok": true | false, "why": "…", "why_sv": "…" }, "covered": { … }, "needed": { … }, "benefit": { … } }, "statements": [ { "statement": "…", "built": true | false, "files": [ "src/…" ] } ], "objections": [ ${OBJECTION_SHAPE} ], ${FINDINGS_SHAPE} }`,
      [block('The need', needsOf(env, found)), block('Benefit', found.draft.benefit), block('What the app does with the data', found.draft.data),
        block('Where the text is shown', found.draft.where), block('The text', found.draft.units), ...publicTexts(context), earlierObjections(found, (one) => one.by !== 'refute'), decided(found)]) });
    const failed = failedChecks(answer, [['true', 'every sentence is true of what the app does'], ['covered', 'everything done with the data is covered by the text or the policy'],
      ['needed', 'all data fetched is needed for the benefit'], ['benefit', 'the benefit survives']], 'whole-check');
    const statements = statementsOf(answer.statements, context.dir);
    return { model, answer, apply(current, now) {
      Object.assign(current, { statements, statements_by: model });
      afterReading(current, judge(current, [...list(answer.objections), ...failed], 'whole'), 'translate', now);
      return answer.service_findings;
    } };
  },

  async translate({ found, tools }) {
    const result = await tools.translate({ name: found.name, units: found.draft.units });
    const clean = result.status === 'model-clean';
    for (const locale of ['sv-SE', 'da-DK']) {
      for (const one of found.draft.units) {
        if (clean && !text(result.translations?.[locale]?.[one.id])) throw new Error(`the translation has no ${locale} text for ${one.id}`);
      }
    }
    return { model: { tool: 'translation-runtime', model: result.translationModel ?? null }, answer: result, apply(current, now) {
      current.translations = result.translations;
      current.stage = 'ready';
      if (!clean) {
        toMartin(current, 'translation', [{
          about: 'translation', summary: 'the translation is not clean after the runtime\'s three attempts', summary_sv: 'Översättningen blev inte ren efter tre försök.',
          means_sv: 'Den svenska eller danska texten kan säga något annat än det engelska originalet.',
          recommendation: 'rewrite the English original more simply and translate again', recommendation_sv: 'Skriv om originalet enklare och översätt på nytt.',
        }], now);
      } else if (current.objections.some((one) => STANDING.includes(one.status))) {
        // A case with a standing objection is never ready.
        toMartin(current, 'rounds', current.objections.filter((one) => STANDING.includes(one.status)).map(objectionItem), now);
      }
    } };
  },
};

/** A finding about the whole service is a case of its own; one already open under that name is left as it is. */
function openFindings(env, found, findings, now) {
  for (const one of list(findings)) {
    const name = slug(text(one?.title));
    if (!name || name === found.name || !text(one.finding) || readCase(env, name)) continue;
    openCase(env, { name, title: text(one.title), benefit: text(one.finding), data: text(one.data) || found.draft?.data || text(one.finding),
      where: text(one.where) || found.draft?.where || 'The whole service.' }, { now, source: `finding:${found.name}` });
  }
}

/**
 * Run a case's next step. Returns `{ ran: false }` when it has none, `{ ran: true, step, ok: true, stage }` when
 * the answer is stored, and `{ ran: true, step, ok: false, problem }` when the run broke and will be tried again.
 */
export async function prepareStep(name, { env, now = () => new Date(), tools = realTools(env) }) {
  const found = readCase(env, name);
  if (!found || !PREPARING.includes(found.stage)) return { ran: false };
  const step = found.stage;
  let done;
  try {
    const context = step === 'translate' ? null : tools.context();
    done = await STEPS[step]({ env, found, tools, context });
  } catch (error) {
    const problem = error.message || String(error);
    const at = now();
    changeCase(env, name, (current) => {
      if (current.seq !== found.seq) return false;
      current.failures += 1;
      current.retry_after = new Date(at.getTime() + Math.min(RETRY_MS * 2 ** (current.failures - 1), RETRY_MAX_MS)).toISOString();
      current.last_error = `${step}: ${problem}`;
      return true;
    }, { now: at });
    return { ran: true, step, ok: false, problem };
  }
  const at = now();
  let findings = [];
  const written = changeCase(env, name, (current) => {
    // A need reported while the step ran has started the case over: this answer is of the old one.
    if (current.seq !== found.seq) return false;
    current.steps += 1;
    writeJsonAtomic(join(caseDir(env, name), 'steps', `${String(current.steps).padStart(2, '0')}-${step}.json`),
      { step, at: at.toISOString(), cycle: current.cycle, round: current.round, ...done.model, answer: done.answer });
    findings = done.apply(current, at);
    Object.assign(current, { seq: current.seq + 1, failures: 0, retry_after: null });
    delete current.last_error;
    return true;
  }, { now: at });
  if (!written) return { ran: true, step, ok: false, problem: 'the case changed while the step ran' };
  openFindings(env, written, findings, at);
  return { ran: true, step, ok: true, stage: written.stage };
}

// ------------------------------------------------------------------------- Martin

/** The acts on a case Martin has read, refused when it is no longer the case he read (`seq`). */
function act(env, name, seq, stage, change, now) {
  return changeCase(env, name, (current) => {
    if (current.seq !== seq || current.stage !== stage) return false;
    change(current);
    current.seq += 1;
    return true;
  }, { now });
}

/** His decision on a case that did not finish: stored as a position, and the text is written from it. */
export function decide(env, name, { seq, own = null, now = new Date() }) {
  return act(env, name, seq, 'decision', (current) => {
    const { items, from } = current.decision;
    const question = items.map((one) => one.summary || one.summary_sv).join('; ');
    const position = own ?? items.map((one) => one.recommendation || one.recommendation_sv).filter(Boolean).join('; ');
    const number = current.positions.filter((one) => one.by === 'Martin').length + 1;
    for (const one of current.objections) if (STANDING.includes(one.status)) one.status = 'settled';
    delete current.decision;
    delete current.translations;
    // A choice met on the way resumes there: research still to do after coverage, refuting still to do after research.
    // Research that recommended something else than he decided is done again from his decision.
    const next = from === 'research' ? (own ? 'research' : 'refute') : from === 'coverage' && current.coverage.new.length ? 'research' : 'draft';
    // His decision takes the place of the positions that did not hold; those that held stay.
    const kept = next === 'draft' ? reliedOn(current.positions) : current.positions;
    const replaces = current.positions.filter((one) => !kept.includes(one)).map((one) => one.slug);
    current.positions = [...kept, { slug: `${name}-decision-${number}`, question, position, by: 'Martin', at: now.toISOString(), ...(replaces.length ? { replaces } : {}) }];
    Object.assign(current, { stage: next, cycle: current.cycle + 1, round: 1, research_round: 1, failures: 0, retry_after: null });
  }, now);
}

/** A change he asks for goes into the original and through the readings and the translation again. */
export function requestChange(env, name, { seq, change, now = new Date() }) {
  return act(env, name, seq, 'ready', (current) => {
    delete current.translations;
    Object.assign(current, { change, stage: 'draft', cycle: current.cycle + 1, round: 1, failures: 0, retry_after: null });
  }, now);
}

/**
 * His approval, stored once and first: what he read, as he read it. Everything after this is made from the
 * stored record. Returns the case, or null when it is not the ready case he read.
 */
export function approve(env, name, { seq, now = new Date() }) {
  const found = readCase(env, name);
  if (!found || found.objections.some((one) => STANDING.includes(one.status))) return null;
  return act(env, name, seq, 'ready', (current) => {
    const existing = new Map(current.coverage.existing.map((one) => [one.ref, one.files]));
    current.approval = {
      id: randomBytes(6).toString('hex'),
      at: now.toISOString(),
      title: current.coverage.title,
      kind: current.coverage.kind,
      benefit: current.draft.benefit,
      data: current.draft.data,
      where: current.draft.where,
      covered: current.coverage.covered,
      units: current.draft.units.map((one) => ({
        id: one.id, 'en-US': one.en, 'sv-SE': current.translations['sv-SE'][one.id], 'da-DK': current.translations['da-DK'][one.id],
        replaces: one.replaces && existing.has(one.replaces) ? existing.get(one.replaces) : null,
      })),
      positions: current.positions,
      statements: current.statements,
      checked_by: current.statements_by,
      removes: current.draft.removes,
      written_by: current.draft.by,
      need: current.needs.map((one) => readFileSync(join(caseDir(env, name), one.file), 'utf8')),
    };
    current.publication = { state: 'pending', attempts: 0 };
    current.stage = 'approved';
  }, now);
}
