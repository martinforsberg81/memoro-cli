/**
 * `mc legal` — the legal texts of memoro me. Any session asks two things about a short text and acts on the answer:
 * `help` (is one needed, and what must it say) and `review` (are the words in this build right). A legal document has
 * the desk's process, from a need to an approved text: the desk writes the text with its ground, has it read once by a
 * separate session, answers the objections, has it translated and shows Martin the page in the conversation; his
 * approval is recorded here, on his word given on the page as it was printed, and nowhere else. Nothing runs by itself.
 */
import { readFileSync } from 'node:fs';

import { commandUsage } from '../command-help.js';
import { MAX_READINGS, listCases, needsOf, openCase, openObjections, parseNeed, readCase, standingObjections, statusOf } from '../legal-case.js';
import { TEXT_SHAPE, answerObjections, approve, dropCase, edit, pageShown, previousOf, readText, translateText, writeText } from '../legal-desk.js';
import { publishApproval } from '../legal-publish.js';
import { help, review } from '../legal-short.js';
import { approveRule, againRule, ruleDecisionPage } from '../legal-rule-case.js';
import { readRules, ruleList } from '../legal-rules.js';
import { sessionIdentity } from '../session-role.js';
import { scanArgs } from './flags.js';

const one = ({ positional }) => (positional.length === 1 ? null : 'this verb takes one case');
const FILE = { strictValues: ['--file'] };
export const ROUTES = {
  '': {}, list: {}, rules: { check: ({ positional }) => (positional.length > 1 ? 'mc legal rules takes at most one word' : null) }, need: FILE, help: FILE, review: { check: ({ positional }) => (positional.length ? null : 'mc legal review takes the name of each text') },
  write: { strictValues: ['--file', '--round'], check: one }, read: { check: one }, answer: { ...FILE, check: one },
  translate: { check: one }, page: { check: one }, approve: { strictValues: ['--words', '--state', '--order'], check: one }, again: { check: one }, drop: { strictValues: ['--reason'], check: one },
  '*': { check: ({ positional }) => (positional.length > 1 ? 'mc legal takes one case at most' : null) },
};

export function usage() { return commandUsage('legal'); }

const OUTCOMES = {
  opened: 'case opened; it waits for the desk',
  joined: 'joined the open case',
  reopened: 'the case is opened again',
  'already approved': 'already approved, nothing to do',
  'joined, reopens': 'joined; the case opens again when the approval has reached memoro',
};

/** One case and the flags of a verb: `{ name, flags }`, or the exit code after saying what is wrong. */
function caseAnd(argv, { stderr }, verb) {
  const { flags, positional, error } = scanArgs(argv, ROUTES[verb]);
  const refusal = error ?? one({ positional });
  if (refusal) { stderr.write(`mc: mc legal ${verb}: ${refusal}\n`); return 2; }
  return { name: positional[0], flags };
}

function fileOf(flags, { stderr, readStdin }, what) {
  if (!flags.file) { stderr.write(`mc: ${what} is given with --file <path|->\n`); return null; }
  try { return flags.file === '-' ? readStdin() : readFileSync(flags.file, 'utf8'); }
  catch (failed) { stderr.write(`mc: ${flags.file} could not be read: ${failed.message}\n`); return null; }
}

function jsonOf(flags, io, what) {
  const text = fileOf(flags, io, what);
  if (text === null) return undefined;
  try { return JSON.parse(text); } catch (failed) { io.stderr.write(`mc: ${what} is not JSON: ${failed.message}\n`); return undefined; }
}

/**
 * Why the desk's verbs are refused here, or null. A text is written, read and approved at the desk, with Martin
 * in the conversation; an unattended session and every other role only report a need.
 */
function deskRefusal(verb, { env, cwd }) {
  const role = sessionIdentity({ env, cwd }).role;
  if (env.MC_HEADLESS !== '1' && !env.MC_MARTIN_PASS && (role === 'martin' || !role)) return null;
  return `mc legal ${verb} is the desk's: a legal text is written and approved there with Martin (mc martin) — report a need with mc legal need --file <path|->`;
}

/** The tool this session runs in, so the reading is taken from another where one can run. */
const deskTool = (env) => (env.MC_TOOL && env.MC_TOOL !== 'person' ? env.MC_TOOL : env.CLAUDECODE ? 'claude' : env.CODEX_THREAD_ID || env.CODEX_SESSION_ID ? 'codex' : null);

function refused(done, name, { stderr }) {
  if (done.refused) { stderr.write(`mc: ${done.refused}\n`); return 2; }
  if (done.problems) {
    for (const one of done.problems) stderr.write(`mc: ${name} — ${one}\n`);
    stderr.write('mc: nothing is stored — mend these and run it again\n');
    return 1;
  }
  return null;
}

function need(argv, io) {
  const { flags, positional, error } = scanArgs(argv, FILE);
  if (error || positional.length) { io.stderr.write(`mc: ${error ?? 'mc legal need takes --file <path|->'}\n`); return 2; }
  const text = fileOf(flags, io, 'the need');
  if (text === null) return 2;
  const parsed = parseNeed(text);
  if (parsed.error) { io.stderr.write(`mc: ${parsed.error}\n`); return 2; }
  let done;
  try { done = openCase(io.env, parsed, { now: io.now() }); }
  catch (error) { io.stderr.write(`mc: could not report the need — ${error.message}\n`); return 1; }
  if (done.error) { io.stderr.write(`mc: ${done.error}\n`); return 2; }
  io.stdout.write(`mc: ${done.name} — ${OUTCOMES[done.outcome] ?? done.outcome}\n`);
  return 0;
}

/** `mc legal help "<question>"`, or `--file`: whether the user has to be told or asked something, and what it must say. */
async function askHelp(argv, io) {
  const { flags, positional, error } = scanArgs(argv, FILE);
  if (error || (flags.file ? positional.length : positional.length !== 1)) { io.stderr.write(`mc: ${error ?? 'mc legal help takes one question, or --file <path|->'}\n`); return 2; }
  const question = flags.file ? fileOf(flags, io, 'the question') : positional[0];
  if (question === null) return 2;
  if (!question.trim()) { io.stderr.write('mc: the question is empty\n'); return 2; }
  const done = await help(question, { env: io.env, avoid: deskTool(io.env), ...io.short });
  if (done.failed) { io.stderr.write(`mc: the question was not answered (${done.failed}); ask it again\n`); return 1; }
  const { answer, by } = done;
  const say = Array.isArray(answer.must_say) ? answer.must_say : [];
  io.stdout.write([
    `mc: ${answer.needed ? 'a legal text is needed' : 'no legal text is needed'} — ${answer.why} (${by.tool} ${by.model})`,
    ...(answer.needed && say.length ? ['It has to say:', ...say.map((each) => `- ${each}`)] : []),
    ...(answer.needed && answer.suggestion ? ['Suggested English:', `> ${answer.suggestion.replaceAll('\n', '\n> ')}`] : []),
    ...(answer.documents ? [`A legal document would be untrue: ${answer.documents}`, 'Report it to the desk: mc legal need --file <path|->'] : []), '',
  ].join('\n'));
  return 0;
}

/** `mc legal review <name>…`: 0 when every text is right, 1 with the exact new words, or what is the desk's, otherwise. */
async function askReview(argv, io) {
  const { positional, error } = scanArgs(argv, {});
  if (error || !positional.length) { io.stderr.write(`mc: ${error ?? 'mc legal review takes the name of each text, such as legal.icloud.permission'}\n`); return 2; }
  const done = await review(positional, { env: io.env, cwd: io.cwd, avoid: deskTool(io.env), ...io.short });
  if (done.refused) { io.stderr.write(`mc: ${done.refused}\n`); return 2; }
  if (done.failed) { io.stderr.write(`mc: the review did not end (${done.failed}); run it again\n`); return 1; }
  for (const one of done.results) {
    if (one.ok) { io.stdout.write(`mc: ${one.name} — ok\n`); continue; }
    io.stdout.write(`mc: ${one.name} — not ok: ${one.wrong}\n${one.words
      ? `Put this instead, and review it again:\n> ${one.words.replaceAll('\n', '\n> ')}`
      : 'No words mend it: it is the desk\'s — mc legal need --file <path|->'}\n`);
  }
  io.stdout.write(`(read by ${done.by.tool} ${done.by.model})\n`);
  return done.results.every((one) => one.ok) ? 0 : 1;
}

function rules(argv, { env, stdout, stderr }) {
  const { positional, error } = scanArgs(argv, ROUTES.rules);
  if (error || positional.length > 1) { stderr.write(`mc: ${error ?? 'mc legal rules takes at most one word'}\n`); return 2; }
  let pages;
  try { pages = readRules(env); }
  catch (error) { stderr.write(`mc: could not read rules — ${error.message}\n`); return 1; }
  const [word] = positional;
  if (word === undefined) { stdout.write(ruleList(pages)); return 0; }
  const query = word.toLowerCase();
  const matching = pages.filter(({ slug, text }) => `${slug}\n${text}`.toLowerCase().includes(query));
  if (!matching.length) { stderr.write(`mc: no rule about "${word}" has been tried\n`); return 1; }
  stdout.write(matching.map(({ slug, text }) => `${slug}\n${text.trimEnd()}\n`).join('\n'));
  return 0;
}

function list({ env, stdout }) {
  const cases = listCases(env).filter((one) => one.stage !== 'dropped');
  if (!cases.length) { stdout.write('mc: no legal cases\n'); return 0; }
  const width = Math.max(...cases.map((one) => one.name.length)) + 3;
  for (const one of cases) stdout.write(`${one.name.padEnd(width)}${statusOf(one)}\n`);
  return 0;
}

// ------------------------------------------------------------------- the desk's view

const objectionLine = (one) => [
  `${one.id}  ${one.unit}: ${one.about || one.misled}`,
  ...(one.sentence ? [`    “${one.sentence}”`] : []),
  ...(one.requirement ? [`    ${one.fault === 'missing' ? 'needed for' : 'fails'}: ${one.requirement}`] : []),
].join('\n');

/** Where the case stands and what the desk does next, in English: this is the desk's working view, not Martin's. */
function show(found, { env, stdout }) {
  if (found.rule) {
    stdout.write([`${found.name} — ${statusOf(found)}`, `round ${found.cycle}, reading ${found.readings} of ${MAX_READINGS}`, '', needsOf(env, found),
      ...(found.proposal ? ['', '## Preparation', JSON.stringify(found.proposal.answer, null, 2)] : []),
      ...(found.counter ? ['', '## Counter-reading', JSON.stringify(found.counter.answer, null, 2)] : []),
      ...(found.failure ? [`Last failure: ${found.failure.problem}`] : []),
      ...(found.approval ? ['', found.approval.rule_page] : []),
      ...(found.stage === 'ready' ? [`Next: mc legal page ${found.name}; record Martin's decision with mc legal approve ${found.name} --words "<his words>" [--state <state>] [--order <programme>]`] : []),
      ...(found.stage === 'stopped' ? [`Next: mc legal again ${found.name} or mc legal drop ${found.name} --reason "…"`] : []), '',
    ].join('\n'));
    return 0;
  }
  const out = [`${found.name} — ${statusOf(found)}`, `round ${found.cycle}, reading ${found.readings} of ${MAX_READINGS}`, '', needsOf(env, found), ''];
  if (found.text) {
    // A unit that changes a shown text is listed by the sentences it takes out and puts in.
    out.push('## The text', '', ...found.text.units.map((one) => {
      const previous = previousOf(found.text, one);
      if (!previous) return `${one.id} (rests on ${one.rests_on.join(', ')}):\n${one.en}`;
      const made = edit(previous['en-US'], one.en);
      return [`${one.id} (rests on ${one.rests_on.join(', ')}), an edit of ${one.replaces}; ${made.kept} sentence${made.kept === 1 ? '' : 's'} unchanged:`, ...made.out.map((each) => `- ${each}`), ...made.in.map((each) => `+ ${each}`)].join('\n');
    }), '');
    if (found.text.removes.length) out.push('Leaves the app:', ...found.text.removes.map((one) => `- ${one.key}`), '');
  }
  if (found.reading) {
    const { by } = found.reading;
    out.push(`## The reading (${by.tool} ${by.model}${by.other === false ? ', the same tool as the desk: no other could run' : ''})`, '');
    const { understood, rewrite = [] } = found.reading;
    if (understood) out.push('What a user understands from it:', `- what happens: ${understood.happens}`, `- who receives what: ${understood.receives}`, `- what they decide: ${understood.decides}`, '');
    const open = openObjections(found);
    out.push(open.length ? open.map(objectionLine).join('\n') : 'No open objection.', '');
    if (rewrite.length) out.push('The reading\'s own suggestion, whole:', ...rewrite.map((one) => `${one.unit}:\n${one.en || '(goes)'}`), '');
    const standing = standingObjections(found);
    if (standing.length) out.push('Declined, shown to Martin:', ...standing.map((one) => `${one.id}  ${one.unit}: ${one.reason}`), '');
    if (found.reading.stood?.length) out.push('Sentences that stood there before, with a fault of their own (they hold nothing up):', ...found.reading.stood.map((one) => `- ${one.unit}: “${one.sentence}” — ${one.why}`), '');
    if (found.reading.beside.length) out.push('Beside this text, seen in the app (file a proposal if it is real; nothing is started from it):', ...found.reading.beside.map((one) => `- ${one}`), '');
  }
  const next = {
    need: `Next: write the text and its ground — mc legal write ${found.name} --file <path>`,
    written: `Next: mc legal read ${found.name}`,
    read: openObjections(found).length ? `Next: write the whole text again (mc legal write ${found.name} --file <path>), or decline with a reason Martin sees: mc legal answer ${found.name} --file <path>   [ { "objection": "O1", "reason": "…" } ]` : `Next: mc legal translate ${found.name}`,
    ready: `Next: show Martin all of mc legal page ${found.name}; on what he says after it, mc legal approve ${found.name} --words "<what he said>"`,
  }[found.stage];
  if (next) out.push(next);
  stdout.write(`${out.join('\n')}\n`);
  return 0;
}

// --------------------------------------------------------------------- Martin's page

const section = (title, body) => `## ${title}\n\n${body}\n`;

/** The page the desk shows Martin, in Swedish and without technical detail. The text itself is its English original: he approves that, and the other languages are translations of it (Martin, 2026-12-26). */
export function page(found) {
  if (found.rule) return ruleDecisionPage(found);
  const written = found.text;
  const quote = (words) => `> ${words.split('\n').join('\n> ')}`;
  // A text already in the app is shown whole, as it will read, and then the sentences that go: he approves one text, not a list of edits.
  const texts = written.units.map((one) => {
    const previous = previousOf(written, one);
    if (!previous) return quote(one.en);
    const { out } = edit(previous['en-US'], one.en);
    return `Så här står det efter ändringen:\n\n${quote(one.en.replace(/<br\s*\/?>\s*<br\s*\/?>/gu, '\n\n'))}\n\n${out.length ? `Det här går bort:\n\n${out.map(quote).join('\n>\n')}` : 'Inget går bort.'}`;
  }).join('\n\n---\n\n');
  const standing = standingObjections(found);
  const round = (found.rounds ?? []).at(-1);
  const reader = found.reading?.by;
  return [
    `# ${written.title}`, '',
    ...(round ? [`Varv ${found.cycle}: ${round.why}`, ''] : []),
    section('Det här får användaren', written.benefit_sv),
    section('Det här händer med uppgifterna', written.data_sv),
    section('Texten', texts),
    section('Var den står', written.where_sv),
    section('Vad ett tryck betyder', written.press_sv || 'Inget att trycka på: texten bara visas.'),
    ...(written.removes.length ? [section('Tas bort ur appen', written.removes.map((one) => `- ${one.sv}`).join('\n'))] : []),
    ...(written.decided.length ? [section('Det här har du redan bestämt', written.decided.map((one) => `- ”${one.words}”${one.at ? ` (${one.at})` : ''}`).join('\n'))] : []),
    ...(standing.length ? [section('Invändningar som står kvar', standing.map((one) => `- ${one.summary_sv || one.misled || one.requirement}${one.means_sv ? ` ${one.means_sv}` : ''}\n  Skrivbordet tog inte in den: ${one.reason}`).join('\n'))] : []),
    ...(written.risks_sv.length ? [section('Risker', written.risks_sv.map((one) => `- ${one}`).join('\n'))] : []),
    reader ? `Läst av ${reader.tool} ${reader.model}${reader.other === false ? ' (samma verktyg som skrev den, i en egen session)' : ''}.` : '',
  ].join('\n');
}

// --------------------------------------------------------------------------- verbs

const DESK = {
  write(argv, io) {
    const got = caseAnd(argv, io, 'write');
    if (typeof got === 'number') return got;
    const input = jsonOf(got.flags, io, 'the text');
    if (input === undefined) { io.stderr.write(`mc: the text and its ground, as one JSON object:\n${TEXT_SHAPE}\n`); return 2; }
    const done = writeText(io.env, got.name, input, { by: { tool: deskTool(io.env) ?? 'desk', model: io.env.MC_MODEL ?? null }, round: got.flags.round, now: io.now(), ...(io.tools ? { context: io.tools.context() } : {}) });
    const code = refused(done, got.name, io);
    if (code !== null) return code;
    if (done.account) return show(done.written, io);
    io.stdout.write(`mc: ${got.name} — the text is stored; its ground stands. Next: mc legal read ${got.name}\n`);
    return 0;
  },
  async read(argv, io) {
    const got = caseAnd(argv, io, 'read');
    if (typeof got === 'number') return got;
    const done = await readText(io.env, got.name, { now: io.now, avoid: deskTool(io.env), ...(io.tools ? { tools: io.tools } : {}) });
    if (done.failed) { io.stderr.write(`mc: ${got.name} — the reading did not end (${done.failed}); nothing changed, run it again\n`); return 1; }
    const code = refused(done, got.name, io);
    if (code !== null) return code;
    return show(done.read, io);
  },
  answer(argv, io) {
    const got = caseAnd(argv, io, 'answer');
    if (typeof got === 'number') return got;
    const answers = jsonOf(got.flags, io, 'the answers');
    if (answers === undefined) return 2;
    const done = answerObjections(io.env, got.name, answers, { now: io.now() });
    const code = refused(done, got.name, io);
    if (code !== null) return code;
    return show(done.answered, io);
  },
  async translate(argv, io) {
    const got = caseAnd(argv, io, 'translate');
    if (typeof got === 'number') return got;
    const done = await translateText(io.env, got.name, { now: io.now, ...(io.tools ? { tools: io.tools } : {}) });
    if (done.failed) { io.stderr.write(`mc: ${got.name} — the translation did not end (${done.failed}); nothing changed, run it again\n`); return 1; }
    if (done.unclean) { io.stderr.write(`mc: ${got.name} — ${done.unclean}\n`); return 1; }
    const code = refused(done, got.name, io);
    if (code !== null) return code;
    io.stdout.write(`mc: ${got.name} — translated; ready to show Martin: mc legal page ${got.name}\n`);
    return 0;
  },
  page(argv, io) {
    const got = caseAnd(argv, io, 'page');
    if (typeof got === 'number') return got;
    const found = readCase(io.env, got.name);
    if (!found) { io.stderr.write(`mc: no legal case ${got.name}\n`); return 2; }
    // An approved text keeps the page it was approved on.
    if (found.approval?.page && ['approved', 'published'].includes(found.stage)) { io.stdout.write(`${found.approval.page}\n`); return 0; }
    if (found.stage !== 'ready') { io.stderr.write(`mc: ${got.name} is ${statusOf(found)} — ${found.rule ? 'Martin is shown a rule only when it needs a decision' : 'Martin is shown a text that is read and translated'}\n`); return 2; }
    const text = page(found);
    // The approval is given on this page: printing it is what lets `approve` name it.
    if (!pageShown(io.env, got.name, text, { now: io.now() })) { io.stderr.write(`mc: ${got.name} changed meanwhile — run it again\n`); return 1; }
    io.stdout.write(`${text}\n`);
    return 0;
  },
  async approve(argv, io) {
    const got = caseAnd(argv, io, 'approve');
    if (typeof got === 'number') return got;
    const found = readCase(io.env, got.name);
    if (!found?.rule && (got.flags.state || got.flags.order)) { io.stderr.write('mc: --state and --order are for rule cases\n'); return 2; }
    const done = found?.rule ? approveRule(io.env, got.name, { words: got.flags.words, state: got.flags.state, order: got.flags.order, now: io.now() })
      : approve(io.env, got.name, { words: got.flags.words, render: page, now: io.now() });
    const code = refused(done, got.name, io);
    if (code !== null) return code;
    io.stdout.write(`mc: ${got.name} — the approval is stored\n`);
    if (found?.rule) {
      io.stdout.write('mc: the runner publishes the stored rule decision\n');
      return 0;
    }
    const published = await io.publish(got.name, { env: io.env, now: io.now });
    if (published?.state === 'queued') io.stdout.write(`mc: pull request ${published.pr} in memoro is queued for the merger\n`);
    else if (published?.state === 'failed') io.stdout.write(`mc: the pull request could not be made yet (${published.problem}); the runner tries again from the stored approval\n`);
    return 0;
  },
  again(argv, io) {
    const got = caseAnd(argv, io, 'again');
    if (typeof got === 'number') return got;
    const done = againRule(io.env, got.name, { now: io.now() });
    const code = refused(done, got.name, io);
    if (code !== null) return code;
    io.stdout.write(`mc: ${got.name} — ready for another reading\n`);
    return 0;
  },
  drop(argv, io) {
    const got = caseAnd(argv, io, 'drop');
    if (typeof got === 'number') return got;
    const done = dropCase(io.env, got.name, { reason: got.flags.reason, now: io.now() });
    const code = refused(done, got.name, io);
    if (code !== null) return code;
    io.stdout.write(`mc: ${got.name} — dropped\n`);
    return 0;
  },
};

export async function run(argv, deps = {}) {
  const io = {
    env: deps.env ?? process.env,
    cwd: deps.cwd ?? process.cwd(),
    stdout: deps.stdout ?? process.stdout,
    stderr: deps.stderr ?? process.stderr,
    now: deps.now ?? (() => new Date()),
    readStdin: deps.readStdin ?? (() => readFileSync(0, 'utf8')),
    publish: deps.publish ?? publishApproval,
    short: deps.short,
    tools: deps.tools,
  };
  const [first, ...rest] = argv;
  if (first === 'need') return need(rest, io);
  if (first === 'help') return askHelp(rest, io);
  if (first === 'review') return askReview(rest, io);
  if (first === 'rules') return rules(rest, io);
  if (first === undefined || first === 'list') {
    if (rest.length) { io.stderr.write('mc: mc legal list takes nothing more\n'); return 2; }
    return list(io);
  }
  if (first.startsWith('-')) { io.stderr.write(`mc: unknown flag: ${first}\n`); return 2; }
  if (Object.hasOwn(DESK, first)) {
    const refusal = deskRefusal(first, io);
    if (refusal) { io.stderr.write(`mc: ${refusal}\n`); return 2; }
    if (['write', 'read', 'answer', 'translate'].includes(first) && readCase(io.env, rest[0])?.rule) {
      io.stderr.write('mc: rule cases are prepared and counter-read by the runner\n'); return 2;
    }
    return DESK[first](rest, io);
  }
  if (rest.length) { io.stderr.write(`mc: mc legal ${first} is no verb — mc legal --help\n`); return 2; }
  const found = readCase(io.env, first);
  if (!found) { io.stderr.write(`mc: no legal case ${first} — report the need with mc legal need --file <path|->\n`); return 1; }
  return show(found, io);
}
