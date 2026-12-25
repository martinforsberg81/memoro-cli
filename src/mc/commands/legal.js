/**
 * `mc legal` — from a need to an approved text. A session reports a need and writes no text; the runner prepares
 * the case; Martin reads it in Swedish at a terminal and approves it, asks for a change or decides what is left
 * open. A case is approved here and nowhere else. `check` holds a finished build to what was approved.
 */
import { readFileSync } from 'node:fs';

import { commandUsage } from '../command-help.js';
import { deskBudget } from '../desk-budget.js';
import { PREPARING, listCases, openCase, parseNeed, readCase, statusOf, waitsForMartin } from '../legal-case.js';
import { checkBuild } from '../legal-check.js';
import { approve, decide, requestChange } from '../legal-prepare.js';
import { publishApproval } from '../legal-publish.js';
import { ask, interactive, select } from '../prompt.js';
import { personCommandRefusal } from '../session-role.js';
import { scanArgs } from './flags.js';

const ONE_CASE = { check: ({ positional }) => (positional.length > 1 ? 'mc legal takes one case at most' : null) };
const NEED = { strictValues: ['--file'] };
const CHECK = { check: ({ positional }) => (positional.length === 1 ? null : 'mc legal check takes one case') };
export const ROUTES = { '': {}, list: {}, need: NEED, check: CHECK, '*': ONE_CASE };

export function usage() { return commandUsage('legal'); }

const OUTCOMES = {
  opened: 'case opened',
  joined: 'joined the open case',
  reopened: 'the approved case is opened again',
  'already approved': 'already approved, nothing to do',
  'joined, reopens': 'joined; it is read again when the approval has reached memoro',
};

function need(argv, { env, stdout, stderr, readStdin, now }) {
  const { flags, positional, error } = scanArgs(argv, NEED);
  if (error || positional.length || !flags.file) { stderr.write(`mc: ${error ?? 'mc legal need takes --file <path|->'}\n`); return 2; }
  let text;
  try { text = flags.file === '-' ? readStdin() : readFileSync(flags.file, 'utf8'); }
  catch (failed) { stderr.write(`mc: the need could not be read: ${failed.message}\n`); return 2; }
  const parsed = parseNeed(text);
  if (parsed.error) { stderr.write(`mc: ${parsed.error}\n`); return 2; }
  const done = openCase(env, parsed, { now: now() });
  stdout.write(`mc: ${done.name} — ${OUTCOMES[done.outcome]}\n`);
  return 0;
}

async function check(argv, { env, cwd, stdout, stderr, now, reading }) {
  const { positional, error } = scanArgs(argv, {});
  const refusal = error ?? CHECK.check({ positional });
  if (refusal) { stderr.write(`mc: ${refusal}\n`); return 2; }
  const [name] = positional;
  let done;
  try { done = await checkBuild(name, { env, cwd, now, ...(reading ? { ask: reading } : {}) }); }
  catch (failed) { stderr.write(`mc: ${name} — the check did not end (${failed.message}); nothing is stored, run it again\n`); return 1; }
  if (done.refused) { stderr.write(`mc: ${name} — ${done.refused}\n`); return 2; }
  if (done.failed) {
    for (const one of done.failed) stderr.write(`mc: ${name} — ${one.id} does not hold: ${one.statement}${one.why ? ` (${one.why})` : ''}\n`);
    stderr.write('mc: nothing is stored — correct the build and check again; if the approved solution itself has to change, report the need again with mc legal need\n');
    return 1;
  }
  stdout.write(`mc: ${name} — every approved statement holds; commit ${done.written.join(' and ')}\n`);
  return 0;
}

function list({ env, stdout, now }) {
  const cases = listCases(env);
  if (!cases.length) { stdout.write('mc: no legal cases\n'); return 0; }
  const { held } = deskBudget({ env, now: now() });
  const width = Math.max(...cases.map((one) => one.name.length)) + 3;
  for (const one of cases) stdout.write(`${one.name.padEnd(width)}${statusOf(one, { held: held && PREPARING.includes(one.stage) })}\n`);
  return 0;
}

// ------------------------------------------------------------------- the case page

function wrap(text, width) {
  return String(text).split('\n').flatMap((paragraph) => {
    const lines = [''];
    for (const word of paragraph.split(' ')) {
      const last = lines.at(-1);
      if (last && last.length + word.length + 1 > width) lines.push(word);
      else lines[lines.length - 1] = last ? `${last} ${word}` : word;
    }
    return lines;
  });
}

/** The English original and the Swedish translation side by side; one under the other in a narrow terminal. */
function sideBySide(units, translations, columns) {
  const width = Math.floor((Math.min(columns, 120) - 3) / 2);
  const swedish = (unit) => translations?.['sv-SE']?.[unit.id] ?? '(inte översatt ännu)';
  if (width < 36) return units.map((unit) => `Engelska:\n${unit.en}\n\nSvenska:\n${swedish(unit)}`).join('\n\n');
  const row = (left, right) => {
    const [a, b] = [wrap(left, width), wrap(right, width)];
    return Array.from({ length: Math.max(a.length, b.length) }, (_, at) => `${(a[at] ?? '').padEnd(width)} │ ${b[at] ?? ''}`.trimEnd()).join('\n');
  };
  return [row('Engelska (original)', 'Svenska'), row('─'.repeat(width), '─'.repeat(width)), units.map((unit) => row(unit.en, swedish(unit))).join(`\n${row('', '')}\n`)].join('\n');
}

const section = (title, body) => `## ${title}\n\n${body}\n`;

function readyPage(found, columns) {
  const { draft } = found;
  return [
    `# ${found.coverage.title}`, '',
    section('Det här får användaren', draft.benefit_sv),
    section('Det här händer med uppgifterna', draft.data_sv),
    section('Texten', sideBySide(draft.units, found.translations, columns)),
    section('Var den står', draft.where_sv),
    section('Vad ett tryck betyder', draft.press_sv || 'Inget att trycka på: texten bara visas.'),
    ...(draft.removes?.length ? [section('Tas bort ur appen', draft.removes.map((one) => `- ${one.sv}`).join('\n'))] : []),
    ...(draft.risks_sv.length ? [section('Risker', draft.risks_sv.map((one) => `- ${one}`).join('\n'))] : []),
  ].join('\n');
}

const WHY = {
  returned: 'En invändning kom tillbaka efter att den rättats.',
  rounds: 'Tre varv utan rent resultat.',
  translation: 'Översättningen blev inte ren.',
  choice: 'Ett verkligt val som är ditt.',
};

function decisionPage(found, columns) {
  const { items, why } = found.decision;
  const block = (pick) => items.map((one) => `- ${pick(one) || '—'}`).join('\n');
  return [
    `# ${found.coverage?.title ?? found.title}`, '',
    WHY[why] ?? WHY.choice, '',
    ...(found.draft ? [section('Texten som den står', sideBySide(found.draft.units, found.translations, columns))] : []),
    section('Oenigheten', block((one) => one.summary_sv || one.summary)),
    section('Vad det betyder', block((one) => one.means_sv)),
    section('Rekommendation', block((one) => one.recommendation_sv || one.recommendation)),
  ].join('\n');
}

const item = (key, label, value) => ({ key, label, value });

/** One waiting case: show it, take one answer. False when he leaves it for later. */
async function present(found, io) {
  const { env, stdout, now } = io;
  const changed = () => { stdout.write('Ärendet har ändrats sedan du läste det. Öppna det igen.\n'); return false; };
  stdout.write(`\n${(found.stage === 'ready' ? readyPage : decisionPage)(found, stdout.columns || 100)}\n`);
  if (found.stage === 'decision') {
    const answer = io.select('', [item(1, 'Följ rekommendationen', 'follow'), item(2, 'Skriv ett eget beslut', 'own'), item(3, 'Senare', 'later')], { stdout });
    if (answer !== 'follow' && answer !== 'own') return false;
    const own = answer === 'own' ? io.ask('Ditt beslut:', { stdout }) : null;
    if (answer === 'own' && !own) return false;
    if (!decide(env, found.name, { seq: found.seq, own, now: now() })) return changed();
    stdout.write('Beslutet är sparat. Texten tas om från det.\n');
    return true;
  }
  const answer = io.select('', [item(1, 'Godkänn', 'approve'), item(2, 'Be om en ändring', 'change'), item(3, 'Senare', 'later')], { stdout });
  if (answer === 'change') {
    const change = io.ask('Vad ska ändras?', { stdout });
    if (!change) return false;
    if (!requestChange(env, found.name, { seq: found.seq, change, now: now() })) return changed();
    stdout.write('Ändringen går in i originalet och igenom granskning och översättning igen.\n');
    return true;
  }
  if (answer !== 'approve') return false;
  if (!approve(env, found.name, { seq: found.seq, now: now() })) return changed();
  stdout.write('Godkänt och sparat.\n');
  const published = await io.publish(found.name, { env, now });
  if (published?.state === 'queued') stdout.write(`Pull request ${published.pr} i memoro är lagd i kön.\n`);
  else if (published?.state === 'failed') stdout.write(`Pull requesten kunde inte göras ännu (${published.problem}). mc försöker igen; du behöver inte göra något.\n`);
  return true;
}

async function open(name, io) {
  const { env, stdout, stderr } = io;
  const named = name ? readCase(env, name) : null;
  if (name && !named) { stderr.write(`mc: no legal case ${name} — report the need with mc legal need --file <path|->\n`); return 1; }
  if (named && !waitsForMartin(named)) { stdout.write(`${name} — ${statusOf(named)}\n`); return 0; }
  if (personCommandRefusal('mc legal', { env, cwd: io.cwd }) || env.MC_HEADLESS === '1' || !io.interactive(env)) {
    stderr.write('mc: a legal text is read and approved by Martin at a terminal, not by a session — mc legal list shows the cases\n');
    return 2;
  }
  // Ready cases first; one that did not finish needs more of him.
  const waiting = named ? [named] : listCases(env).filter(waitsForMartin).sort((a, b) => (a.stage === b.stage ? 0 : a.stage === 'ready' ? -1 : 1));
  if (!waiting.length) { stdout.write('Inget väntar på dig.\n'); return 0; }
  for (const one of waiting) {
    const found = readCase(env, one.name);
    if (found && waitsForMartin(found) && !(await present(found, io))) break;
  }
  return 0;
}

export async function run(argv, deps = {}) {
  const io = {
    env: deps.env ?? process.env,
    cwd: deps.cwd ?? process.cwd(),
    stdout: deps.stdout ?? process.stdout,
    stderr: deps.stderr ?? process.stderr,
    now: deps.now ?? (() => new Date()),
    readStdin: deps.readStdin ?? (() => readFileSync(0, 'utf8')),
    interactive: deps.interactive ?? interactive,
    select: deps.select ?? select,
    ask: deps.ask ?? ask,
    publish: deps.publish ?? publishApproval,
    reading: deps.reading,
  };
  const [first, ...rest] = argv;
  if (first === 'need') return need(rest, io);
  if (first === 'check') return check(rest, io);
  if (first?.startsWith('-') || rest.length) { io.stderr.write(`mc: ${first?.startsWith('-') ? `unknown flag: ${first}` : 'mc legal takes one case at most'}\n`); return 2; }
  if (first === 'list') return list(io);
  return open(first ?? null, io);
}
