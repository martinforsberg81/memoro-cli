/**
 * `mc legal`: a need becomes a case that models prepare, that only Martin approves at a terminal, and whose
 * approval reaches memoro as one pull request. Models, the translation runtime, `gh` and the merge queue are
 * fixed answers; every case runs under a temporary mc home.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import { run } from '../../../src/mc/commands/legal.js';
import { setDeskCeiling } from '../../../src/mc/desk-budget.js';
import { openCase, parseNeed, readCase } from '../../../src/mc/legal-case.js';
import { prepareStep } from '../../../src/mc/legal-prepare.js';
import { approvalRecord, publishApproval, replaceWording } from '../../../src/mc/legal-publish.js';
import { legalStep, legalWork } from '../../../src/mc/legal-runner.js';
import { git, makeTempRepo } from '../_helpers/git-fixture.js';

const NOW = new Date('2026-11-14T10:00:00Z');
const later = (hours) => () => new Date(NOW.getTime() + hours * 3_600_000);
const NEED = '# Calendar connect\n\n## Benefit\n\nMeetings show up.\n\n## What the app does with the data\n\nReads event titles.\n\n## Where it is shown\n\nThe connect screen.\n';

function home() {
  const root = mkdtempSync(join(tmpdir(), 'mc-legal-'));
  return { root, env: { MC_WORK_ROOT: root, MC_HOME: join(root, 'mc-home') }, done: () => rmSync(root, { recursive: true, force: true }) };
}

async function mc(argv, env, deps = {}) {
  let out = '';
  let err = '';
  const code = await run(argv, { env, cwd: env.MC_WORK_ROOT, now: () => NOW, readStdin: () => NEED, interactive: () => true,
    stdout: { write: (text) => { out += text; } }, stderr: { write: (text) => { err += text; } }, ...deps });
  return { code, out, err };
}

const CLEAN = { true: { ok: true }, covered: { ok: true }, needed: { ok: true }, benefit: { ok: true } };
const REVIEWED = Object.fromEntries(['terminology', 'writing', 'commitments', 'providers', 'outside', 'reader'].map((key) => [key, { ok: true }]));
const STATEMENT = { statement: 'Only event titles are read.', built: true, files: ['src/calendar.js'] };
// What every answer of a reading carries, under what a test says for it.
const ALWAYS = { counter: { checks: REVIEWED }, whole: { checks: CLEAN, statements: [STATEMENT] } };
const objection = (extra = {}) => ({ unit: 'body', about: 'the second sentence', misled: 'that nothing is stored', change: 'say it is stored', returns: null,
  summary_sv: 'Meningen om lagring vilseleder.', means_sv: 'Användaren tror att inget sparas.', recommendation_sv: 'Säg att det sparas.', ...extra });

/** The fixed answers: `say[step]` answers one reading (a function gets how often it was asked before). */
function models(say = {}) {
  const asked = {};
  const usual = {
    coverage: () => ({ title: 'Calendar connect', kind: 'permission', new: [], covered: 'the Privacy Policy', existing: [] }),
    research: () => ({ positions: [{ slug: 'events', question: 'May titles be read?', position: 'Yes, on consent.', sources: [{ url: 'https://example.invalid/law', quote: 'consent' }] }] }),
    refute: () => ({ results: [{ slug: 'events', holds: true }] }),
    draft: () => ({ units: [{ id: 'body', en: 'Memoro reads your event titles.' }], benefit: 'b', data: 'd', where: 'w', benefit_sv: 'Möten syns.', data_sv: 'Rubriker läses.', where_sv: '[Anslut]' }),
    counter: () => ({ objections: [] }),
    whole: () => ({ objections: [] }),
  };
  return {
    asked,
    context: () => ({ dir: null, privacy: {}, terms: {}, positions: [] }),
    ask: async ({ step }) => {
      const before = asked[step] ?? 0;
      asked[step] = before + 1;
      return { answer: { ...ALWAYS[step], ...(say[step] ?? usual[step])(before) }, tool: 'fixed', model: 'fixed' };
    },
    translate: async ({ units }) => ({ status: 'model-clean', translationModel: 'fixed',
      translations: { 'sv-SE': Object.fromEntries(units.map((one) => [one.id, 'Memoro läser dina rubriker.'])), 'da-DK': Object.fromEntries(units.map((one) => [one.id, 'Memoro læser dine titler.'])) } }),
  };
}

/** Run a case's steps until it has none; a case that never stops is a failure of its own. */
async function prepare(env, tools, name = 'calendar-connect') {
  for (let steps = 0; steps < 30; steps += 1) {
    if (!(await prepareStep(name, { env, now: () => NOW, tools })).ran) return readCase(env, name);
  }
  throw new Error('the case never stopped');
}

describe('a case goes to Martin finished, or not at all', () => {
  it('counts only an objection that names what misleads or is broken, and never shows a standing one as ready', async () => {
    const a = home();
    try {
      assert.equal((await mc(['need', '--file', '-'], a.env)).out, 'mc: calendar-connect — case opened\n');
      assert.equal((await mc(['need', '--file', '-'], a.env)).out, 'mc: calendar-connect — joined the open case\n');
      const tools = models({
        counter: (before) => ({ objections: before ? [] : [objection({ misled: '', about: 'the tone' })] }),
        whole: (before) => ({ checks: before ? CLEAN : { ...CLEAN, true: { ok: false, why: 'titles are stored', why_sv: 'Rubrikerna sparas.' } }, objections: [] }),
      });
      const found = await prepare(a.env, tools);
      assert.equal(found.stage, 'ready');
      // The vague objection sent nothing back; the failed check did, once.
      assert.deepEqual([tools.asked.draft, tools.asked.whole], [2, 2]);
      assert.deepEqual(found.objections.map((one) => one.status), ['struck', 'corrected']);
      assert.equal((await mc(['list'], a.env)).out, 'calendar-connect   ready for Martin\n');
    } finally { a.done(); }
  });

  it('starts no fourth round of the text or of the research, and stores his decision as a position', async () => {
    for (const [say, loop] of [
      [{ counter: () => ({ objections: [objection()] }) }, 'counter'],
      [{ coverage: () => ({ title: 'Calendar connect', kind: 'permission', new: [{ slug: 'events', kind: 'data', what: 'event titles' }], covered: 'little', existing: [] }),
        research: () => ({ positions: ['events', 'places'].map((slug) => ({ slug, question: `May ${slug} be read?`, position: 'Yes, without consent.', sources: [{ url: 'https://example.invalid/law', quote: 'q' }] })) }),
        refute: () => ({ results: [{ slug: 'events', holds: false, ...objection() }, { slug: 'places', holds: true }] }) }, 'refute'],
    ]) {
      const a = home();
      try {
        await mc(['need', '--file', '-'], a.env);
        const tools = models(say);
        const found = await prepare(a.env, tools);
        assert.deepEqual([found.stage, found.decision.why, tools.asked[loop]], ['decision', 'rounds', 3], loop);
        assert.equal((await mc(['list'], a.env)).out, 'calendar-connect   does not finish: three rounds without a clean result\n');
        const shown = await mc([], a.env, { select: () => 'follow' });
        assert.match(shown.out, /## Oenigheten\n\n- Meningen om lagring vilseleder\./u);
        assert.doesNotMatch(shown.out, /Godkänn/u);
        const after = readCase(a.env, 'calendar-connect');
        assert.equal(after.stage, 'draft', loop);
        assert.deepEqual(after.positions.filter((one) => one.by === 'Martin').map((one) => one.position), ['say it is stored']);
        assert.equal(after.objections.some((one) => one.status === 'standing' || one.status === 'open'), false);
        if (loop !== 'refute') continue;
        // What is approved holds his decision and the position that held, never the one he decided against.
        assert.equal((await prepare(a.env, tools)).stage, 'ready');
        await mc([], a.env, { select: () => 'approve', publish: async () => null });
        assert.deepEqual(readCase(a.env, 'calendar-connect').approval.positions.map((one) => one.slug), ['places', 'calendar-connect-decision-1']);
      } finally { a.done(); }
    }
  });

  it('rests no text on a position that never held when a new need starts the case over', async () => {
    const a = home();
    try {
      await mc(['need', '--file', '-'], a.env);
      const tools = models({
        coverage: (before) => ({ title: 'Calendar connect', kind: 'permission', new: before ? [] : [{ slug: 'events', kind: 'data', what: 'event titles' }], covered: 'little', existing: [] }),
        refute: () => ({ results: [{ slug: 'events', holds: false, ...objection() }] }),
      });
      assert.equal((await prepare(a.env, tools)).stage, 'decision');
      openCase(a.env, parseNeed(NEED.replace('Meetings show up.', 'Meetings show up in the day.')), { now: NOW });
      const found = await prepare(a.env, tools);
      assert.deepEqual([found.stage, found.positions], ['ready', []]);
    } finally { a.done(); }
  });

  it('sends the English back when the fixed review fails a check nobody wrote an objection for', async () => {
    const a = home();
    try {
      await mc(['need', '--file', '-'], a.env);
      const tools = models({ counter: (before) => ({ checks: before ? REVIEWED : { ...REVIEWED, commitments: { ok: false, why: 'promises more than we hold' } }, objections: [] }) });
      const found = await prepare(a.env, tools);
      assert.deepEqual([found.stage, tools.asked.draft, found.objections.map((one) => one.unit)], ['ready', 2, ['check:commitments']]);
    } finally { a.done(); }
  });

  it('brings him an objection that returns after it was corrected, without another round', async () => {
    const a = home();
    try {
      await mc(['need', '--file', '-'], a.env);
      const tools = models({ counter: (before) => ({ objections: [objection(before ? { returns: 'O1' } : {})] }) });
      const found = await prepare(a.env, tools);
      assert.deepEqual([found.stage, found.decision.why, tools.asked.draft], ['decision', 'returned', 2]);
    } finally { a.done(); }
  });

  it('tries a broken model again, waits for the daily ceiling, and never asks him about either', async () => {
    const a = home();
    try {
      await mc(['need', '--file', '-'], a.env);
      const down = models({ coverage: () => { throw new Error('no model can run'); } });
      for (let attempt = 0; attempt < 5; attempt += 1) await prepareStep('calendar-connect', { env: a.env, now: () => NOW, tools: down });
      const found = readCase(a.env, 'calendar-connect');
      assert.deepEqual([found.stage, found.failures, found.decision], ['coverage', 5, undefined]);
      assert.equal((await mc([], a.env)).out, 'Inget väntar på dig.\n');

      const due = (now) => legalWork({ repos: ['memoro'], env: a.env, now }).map((one) => one.legalCase);
      assert.deepEqual(due(NOW), [], 'it waits before it is tried again');
      assert.deepEqual(due(later(12)()), ['calendar-connect']);
      setDeskCeiling(0, { env: a.env });
      assert.deepEqual(due(later(12)()), []);
      assert.equal((await mc(['list'], a.env)).out, 'calendar-connect   waits for the daily ceiling\n');
      setDeskCeiling(null, { env: a.env });
      const step = await legalStep('calendar-connect', { env: a.env, now: later(12), tools: models() });
      assert.deepEqual(step, { ran: true, line: 'coverage done, next is draft' });
    } finally { a.done(); }
  });
});

describe('approval', () => {
  it('is given by no one but Martin at a terminal', async () => {
    const a = home();
    try {
      await mc(['need', '--file', '-'], a.env);
      await prepare(a.env, models());
      const pressed = { select: () => 'approve', publish: async () => null };
      for (const [env, deps] of [[{ MC_ROLE: 'manager' }, {}], [{ MC_ROLE: 'goal' }, {}], [{ MC_HEADLESS: '1' }, {}], [{}, { interactive: () => false }]]) {
        const refused = await mc(['calendar-connect'], { ...a.env, ...env }, { ...pressed, ...deps });
        assert.equal(refused.code, 2, JSON.stringify(env));
        assert.match(refused.err, /approved by Martin at a terminal/u);
        assert.equal(readCase(a.env, 'calendar-connect').stage, 'ready');
      }
      const approved = await mc([], a.env, pressed);
      assert.match(approved.out, /## Texten\n\nEngelska \(original\) .*│ Svenska/u);
      assert.match(approved.out, /Godkänt och sparat\./u);
      assert.equal(readCase(a.env, 'calendar-connect').approval.units[0]['sv-SE'], 'Memoro läser dina rubriker.');
    } finally { a.done(); }
  });

  it('survives a failed pull request without asking again, and makes one pull request however often it runs', async () => {
    const a = home();
    const memoro = makeTempRepo({ name: 'memoro' });
    try {
      mkdirSync(join(memoro.dir, 'public/lang'), { recursive: true });
      writeFileSync(join(memoro.dir, 'public/lang/en-US.json'), '{ "connect": "Old words." }\n');
      git(memoro.dir, 'add -A');
      git(memoro.dir, 'commit -q -m seed');
      git(memoro.dir, 'push -q origin main');
      const env = { ...a.env, MC_LEGAL_MEMORO: memoro.dir };
      await mc(['need', '--file', '-'], env);
      await prepare(env, models({
        coverage: () => ({ title: 'Calendar connect', kind: 'permission', new: [], covered: 'the Privacy Policy',
          existing: [{ ref: 'connect', files: { 'en-US': { file: 'public/lang/en-US.json', key: ['connect'], text: 'Old words.' }, 'sv-SE': null, 'da-DK': null } }] }),
        draft: () => ({ units: [{ id: 'body', en: 'Memoro reads your event titles.', replaces: 'connect' }], benefit: 'b', data: 'd', where: 'w', benefit_sv: 'b', data_sv: 'd', where_sv: 'w' }),
      }));

      let down = true;
      const prs = [];
      let created = 0;
      const deps = {
        queue: () => {},
        gh: (args) => {
          if (args[1] === 'list') return { ok: true, stdout: JSON.stringify(prs), stderr: '' };
          if (down) return { ok: false, stdout: '', stderr: 'HTTP 502' };
          created += 1;
          prs.push({ number: 7, url: 'https://example.invalid/memoro/pull/7', state: 'OPEN', mergeable: 'MERGEABLE' });
          return { ok: true, stdout: 'https://example.invalid/memoro/pull/7\n', stderr: '' };
        },
      };
      const publish = (name, options) => publishApproval(name, { ...options, deps });
      const approved = await mc([], env, { select: () => 'approve', publish });
      assert.match(approved.out, /kunde inte göras ännu.*du behöver inte göra något/u);
      const { approval } = readCase(env, 'calendar-connect');
      assert.equal((await mc(['list'], env)).out, 'calendar-connect   approved, on its way to memoro\n');
      const asked = await mc([], env, { select: () => assert.fail('he is not asked again'), publish });
      assert.equal(asked.out, 'Inget väntar på dig.\n');

      down = false;
      assert.equal((await publishApproval('calendar-connect', { env, now: later(1), deps })).state, 'queued');
      const branch = `legal/calendar-connect-${approval.id}`;
      assert.match(git(memoro.dir, `show ${branch}:docs/legal/approvals/calendar-connect.md`), new RegExp(`Approval: ${approval.id}`, 'u'));
      assert.match(git(memoro.dir, `show ${branch}:public/lang/en-US.json`), /Memoro reads your event titles\./u);
      await publishApproval('calendar-connect', { env, now: later(2), deps });
      assert.equal(created, 1, 'the open pull request is found, not made again');

      git(memoro.dir, `push -q origin ${branch}:main`);
      assert.equal((await publishApproval('calendar-connect', { env, now: later(3), deps })).state, 'landed');
      assert.equal(readCase(env, 'calendar-connect').stage, 'published');
      assert.deepEqual(readCase(env, 'calendar-connect').approval, approval);
      assert.equal(created, 1);
    } finally { memoro.cleanup(); a.done(); }
  });

  it('stores no receipt for a build that contradicts an approved statement, and one for a build that holds', async () => {
    const a = home();
    const memoro = makeTempRepo({ name: 'memoro' });
    const receipt = join(memoro.dir, 'docs/legal/receipts/calendar-connect.json');
    const register = join(memoro.dir, 'docs/legal/register.json');
    const build = (source) => {
      writeFileSync(join(memoro.dir, 'src/calendar.js'), source);
      git(memoro.dir, 'add -A');
      git(memoro.dir, 'commit -q -m build');
    };
    // The reading answers from the copy of the build it was given, not from the checkout.
    const reading = async ({ prompt }) => {
      const holds = !readFileSync(join(prompt.dir, 'src/calendar.js'), 'utf8').includes('attendees');
      return { answer: { statements: [{ id: 'S1', holds, files: ['src/calendar.js'], why: holds ? 'reads titles' : 'it reads attendees too' }, { id: 'S2', holds: true, files: ['src/calendar.js'] }] }, tool: 'fixed', model: 'fixed' };
    };
    const check = () => mc(['check', 'calendar-connect'], { ...a.env, MC_HEADLESS: '1' }, { cwd: memoro.dir, reading });
    try {
      await mc(['need', '--file', '-'], a.env);
      await prepare(a.env, models({ whole: () => ({ objections: [], statements: [{ ...STATEMENT, built: false, files: [] }, { statement: 'Nothing is written back.', built: false }] }) }));
      await mc([], a.env, { select: () => 'approve', publish: async () => null });
      mkdirSync(join(memoro.dir, 'docs/legal/approvals'), { recursive: true });
      mkdirSync(join(memoro.dir, 'scripts'));
      mkdirSync(join(memoro.dir, 'src'));
      // memoro's gate is memoro's; here it only marks the register it was asked to move.
      writeFileSync(join(memoro.dir, 'scripts/legal-publication-gate.mjs'), "import { appendFileSync } from 'node:fs';\nappendFileSync('docs/legal/register.json', `${process.argv.slice(2).join(' ')}\\n`);\n");
      writeFileSync(register, '');
      writeFileSync(join(memoro.dir, 'docs/legal/approvals/calendar-connect.md'), approvalRecord('calendar-connect', readCase(a.env, 'calendar-connect').approval));
      build('export const read = (event) => [event.title, event.attendees];\n');

      const refused = await check();
      assert.equal(refused.code, 1);
      assert.match(refused.err, /S1 does not hold: Only event titles are read\. \(it reads attendees too\)/u);
      assert.deepEqual([existsSync(receipt), readFileSync(register, 'utf8')], [false, '']);

      build('export const read = (event) => event.title;\n');
      const passed = await check();
      assert.equal(passed.code, 0, passed.err);
      const stored = JSON.parse(readFileSync(receipt, 'utf8'));
      const hash = createHash('sha256').update(readFileSync(join(memoro.dir, 'src/calendar.js'))).digest('hex');
      assert.deepEqual([stored.approval, stored.statements.map((one) => [one.id, one.files['src/calendar.js']])],
        [readCase(a.env, 'calendar-connect').approval.id, [['S1', hash], ['S2', hash]]]);
      assert.equal(readFileSync(register, 'utf8'), '--adopt calendar-connect\n');
    } finally { memoro.cleanup(); a.done(); }
  });

  it('places approved words in the app only while the code does what they state', async () => {
    for (const [built, adopted, words] of [[true, '--adopt', 'Memoro reads your event titles.'], [false, '--hold', 'Old words.']]) {
      const a = home();
      const memoro = makeTempRepo({ name: 'memoro' });
      try {
        for (const [file, content] of Object.entries({
          'public/lang/en-US.json': '{ "connect": "Old words." }\n',
          'docs/legal/register.json': '',
          'scripts/legal-publication-gate.mjs': "import { appendFileSync } from 'node:fs';\nappendFileSync('docs/legal/register.json', `${process.argv.slice(2).join(' ')}\\n`);\n",
        })) {
          mkdirSync(join(memoro.dir, file, '..'), { recursive: true });
          writeFileSync(join(memoro.dir, file), content);
        }
        git(memoro.dir, 'add -A');
        git(memoro.dir, 'commit -q -m seed');
        git(memoro.dir, 'push -q origin main');
        const env = { ...a.env, MC_LEGAL_MEMORO: memoro.dir };
        await mc(['need', '--file', '-'], env);
        await prepare(env, models({
          coverage: () => ({ title: 'Calendar connect', kind: 'permission', new: [], covered: 'the Privacy Policy',
            existing: [{ ref: 'connect', files: { 'en-US': { file: 'public/lang/en-US.json', key: ['connect'], text: 'Old words.' }, 'sv-SE': null, 'da-DK': null } }] }),
          draft: () => ({ units: [{ id: 'body', en: 'Memoro reads your event titles.', replaces: 'connect' }], benefit: 'b', data: 'd', where: 'w', benefit_sv: 'b', data_sv: 'd', where_sv: 'w' }),
          whole: () => ({ objections: [], statements: [{ statement: 'Only event titles are read.', built, files: built ? ['scripts/legal-publication-gate.mjs'] : [] }] }),
        }));
        // The case's reading saw no copy of memoro, so the publication asks for the code's answer itself.
        const deps = { queue: () => {}, snapshot: () => ({ dir: memoro.dir }),
          ask: async () => ({ answer: { statements: [{ id: 'S1', holds: true, files: ['scripts/legal-publication-gate.mjs'] }] }, tool: 'fixed', model: 'fixed' }),
          gh: (args) => ({ ok: true, stdout: args[1] === 'list' ? '[]' : 'https://example.invalid/memoro/pull/7\n', stderr: '' }) };
        await mc([], env, { select: () => 'approve', publish: (name, options) => publishApproval(name, { ...options, deps }) });
        const { approval } = readCase(env, 'calendar-connect');
        const at = (file) => git(memoro.dir, `show legal/calendar-connect-${approval.id}:${file}`);
        assert.equal(JSON.parse(at('public/lang/en-US.json')).connect, words, adopted);
        assert.equal(at('docs/legal/register.json'), `${adopted} calendar-connect`);
        assert.equal(git(memoro.dir, `ls-tree --name-only legal/calendar-connect-${approval.id} docs/legal/receipts/`) !== '', built, adopted);
      } finally { memoro.cleanup(); a.done(); }
    }
  });

  it('changes the words at the place named and nowhere else, and finds a place that has moved', async () => {
    const a = home();
    const memoro = makeTempRepo({ name: 'memoro' });
    const land = (files) => {
      for (const [file, content] of Object.entries(files)) {
        mkdirSync(join(memoro.dir, file, '..'), { recursive: true });
        writeFileSync(join(memoro.dir, file), content);
      }
      git(memoro.dir, 'add -A');
      git(memoro.dir, 'commit -q -m change');
      git(memoro.dir, 'push -q origin main');
    };
    const lang = (key) => `${JSON.stringify({ [key]: 'I understand', other: { again: 'I understand', new: 'Memoro reads your event titles.' } }, null, 2)}\n`;
    try {
      land({ 'public/lang/en-US.json': lang('live.confirm'), 'docs/legal/positions/events.md': '# May titles be read?\n\nPosition: Yes, without consent.\n' });
      const env = { ...a.env, MC_LEGAL_MEMORO: memoro.dir };
      await mc(['need', '--file', '-'], env);
      const place = (key) => ({ file: 'public/lang/en-US.json', key: [key], text: 'I understand' });
      const tools = models({
        coverage: () => ({ title: 'Calendar connect', kind: 'permission', new: [{ slug: 'events', kind: 'data', what: 'event titles', changed: 'the law' }], covered: 'little',
          existing: [{ ref: 'confirm', files: { 'en-US': place('live.confirm'), 'sv-SE': null, 'da-DK': null } }] }),
        refute: () => ({ results: [{ slug: 'events', holds: false, ...objection() }] }),
        draft: () => ({ units: [{ id: 'body', en: 'Memoro reads your event titles.', replaces: 'confirm' }], benefit: 'b', data: 'd', where: 'w', benefit_sv: 'b', data_sv: 'd', where_sv: 'w' }),
      });
      await prepare(env, tools);
      await mc([], env, { select: () => 'follow' });
      await prepare(env, tools);
      await mc([], env, { select: () => 'approve', publish: async () => null });

      land({ 'public/lang/en-US.json': lang('meeting.confirm') });
      const answers = [{ ...place('meeting.confirm'), key: undefined }, place('meeting.confirm')];
      const deps = {
        queue: () => {},
        snapshot: () => ({ dir: memoro.dir }),
        ask: async () => ({ answer: { places: [{ id: 'body', locale: 'en-US', place: answers.shift() }] } }),
        gh: (args) => ({ ok: true, stdout: args[1] === 'list' ? '[]' : 'https://example.invalid/memoro/pull/7\n', stderr: '' }),
      };
      const states = [];
      for (let hour = 1; hour < 5; hour += 1) states.push((await publishApproval('calendar-connect', { env, now: later(hour), deps })).state);
      assert.deepEqual(states, ['failed', 'failed', 'relocated', 'queued'], 'moved, answered without its key, found, made');

      const branch = `legal/calendar-connect-${readCase(env, 'calendar-connect').approval.id}`;
      assert.equal(git(memoro.dir, `show ${branch}:public/lang/en-US.json`), lang('meeting.confirm').replace('"I understand"', '"Memoro reads your event titles."').trim());
      // The approved position he decided against no longer stands for later cases to reuse.
      assert.match(git(memoro.dir, `show ${branch}:docs/legal/positions/events.md`), /No longer applies\. Replaced by \[calendar-connect-decision-1\]/u);
    } finally { memoro.cleanup(); a.done(); }
  });

  it('judges a place outside the language files by the source around it', () => {
    const a = home();
    const at = join(a.root, 'page.js');
    const place = { file: 'page.js', around: '<label>I agree</label>', text: 'I agree' };
    const put = (content, words) => {
      writeFileSync(at, content);
      const lost = replaceWording(a.root, [{ id: 'body', 'en-US': words, replaces: { 'en-US': place, 'sv-SE': null } }]);
      return lost.length ? 'lost' : readFileSync(at, 'utf8');
    };
    try {
      const other = '<b>I agree</b><b>I agree to all</b>';
      assert.equal(put(`${other}<label>I agree</label>`, 'I agree to all'), `${other}<label>I agree to all</label>`);
      assert.equal(put(`${other}<label>I agree to all</label>`, 'I agree to all'), `${other}<label>I agree to all</label>`, 'already there');
      assert.equal(put(other, 'I agree to all'), 'lost', 'the words elsewhere are not the place');
      assert.equal(put('<label>I agree</label><label>I agree</label>', 'I agree to all'), 'lost', 'two places are not one');
    } finally { a.done(); }
  });
});
