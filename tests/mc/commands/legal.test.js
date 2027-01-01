/**
 * `mc legal`: a need waits for the desk; the desk writes the text with its ground, one separate reading holds the
 * text against it, and only Martin's word, recorded at the desk, approves it. The approval reaches memoro as one
 * pull request. The reading, the translation, `gh` and the merge queue are fixed answers; every case runs
 * under a temporary mc home.
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import { run } from '../../../src/mc/commands/legal.js';
import { listCases, openCase, parseNeed, readCase } from '../../../src/mc/legal-case.js';
import { approvalRecord, publishApproval, replaceWording } from '../../../src/mc/legal-publish.js';
import { legalWork } from '../../../src/mc/legal-runner.js';
import { getAdapter } from '../../../src/adapters/index.js';
import { askModel, memoroContext, removeTree, translateUnits } from '../../../src/mc/legal-session.js';
import { git, makeTempRepo } from '../_helpers/git-fixture.js';

const NOW = new Date('2026-11-14T10:00:00Z');
const later = (hours) => () => new Date(NOW.getTime() + hours * 3_600_000);
const NEED = '# Calendar connect\n\n## Benefit\n\nMeetings show up.\n\n## What the app does with the data\n\nReads event titles.\n\n## Where it is shown\n\nThe connect screen.\n';
const CASE = 'calendar-connect';

function home() {
  const root = mkdtempSync(join(tmpdir(), 'mc-legal-'));
  return { root, env: { MC_WORK_ROOT: root, MC_HOME: join(root, 'mc-home') }, done: () => rmSync(root, { recursive: true, force: true }) };
}

const TEXT = {
  title: 'Calendar connect', kind: 'permission', benefit: 'b', data: 'd', where: 'w', benefit_sv: 'Möten syns.', data_sv: 'Rubriker läses.', where_sv: '[Anslut]',
  covered: [{ id: 'C1', doc: 'privacy', quote: 'calendar data you connect', covers: 'reading event titles' }],
  facts: [{ id: 'F1', statement: 'Only event titles are read.', built: true, files: ['src/calendar.js'] }],
  units: [{ id: 'body', en: 'Memoro reads your event titles. Nothing is stored.', rests_on: ['C1', 'F1'] }],
};
const CHECKS = Object.fromEntries(['place', 'whole', 'stands', 'reader', 'style', 'commitments', 'providers', 'outside'].map((key) => [key, { ok: true }]));
/** A whole answer in which everything stands, for the sentences the prompt lists. */
const clean = (prompt) => {
  const units = JSON.parse(/## The text, sentence by sentence\n\n(\[[\s\S]*?\n\])\n/u.exec(prompt)[1]);
  return { understood: { happens: 'Titles are read.', receives: 'Nobody else.', decides: 'Whether to connect.' }, sentences: units.flatMap((one) => one.sentences.map(({ n }) => ({ unit: one.unit, n, verdict: 'stands' }))),
    missing: [], checks: CHECKS, account: { ok: true }, facts: [{ id: 'F1', holds: true }], covered: [{ id: 'C1', holds: true }], positions: [], rewrite: [], beside: [] };
};
const STRONG = { sentences: [{ unit: 'body', n: 1, verdict: 'stands' }, { unit: 'body', n: 2, verdict: 'too_strong', why: 'titles are kept for a day', why_sv: 'Rubrikerna sparas i ett dygn.' }] };

/** The fixed answers: `say(before, text)` answers a reading, given how often it was asked before. */
function fixed(say = () => ({})) {
  const tools = {
    readings: 0,
    context: () => ({ dir: null, privacy: { use: 'Memoro processes <b>calendar data</b> you connect.' }, terms: {}, positions: [] }),
    ask: async ({ prompt }) => {
      const before = tools.readings;
      tools.readings += 1;
      return { answer: { ...clean(prompt.text), ...say(before) }, tool: 'fixed', model: 'fixed', other: true };
    },
    translate: async ({ units }) => ({ translationModel: 'fixed',
      translations: { 'sv-SE': Object.fromEntries(units.map((one) => [one.id, `sv: ${one.en}`])), 'da-DK': Object.fromEntries(units.map((one) => [one.id, `da: ${one.en}`])) } }),
  };
  return tools;
}

/** One `mc legal` call; `file` is what `--file -` reads. */
async function mc(argv, env, { file = NEED, ...deps } = {}) {
  let out = '';
  let err = '';
  const code = await run(argv, { env, cwd: env.MC_WORK_ROOT, now: () => NOW, readStdin: () => (typeof file === 'string' ? file : JSON.stringify(file)),
    stdout: { write: (text) => { out += text; } }, stderr: { write: (text) => { err += text; } }, publish: async () => null, ...deps });
  return { code, out, err };
}

/** A case taken to ready: need, text, one clean reading, translation. */
async function ready(env, { text = TEXT, tools = fixed() } = {}) {
  await mc(['need', '--file', '-'], env);
  for (const argv of [['write', CASE, '--file', '-'], ['read', CASE], ['translate', CASE]]) {
    const done = await mc(argv, env, { file: text, tools });
    assert.equal(done.code, 0, `${argv[0]}: ${done.err}`);
  }
  return tools;
}

/** Martin is shown the page, and his word after it is recorded. */
const approveIt = async (env, deps = {}) => {
  await mc(['page', CASE], env);
  return mc(['approve', CASE, '--words', 'Godkänns.'], env, deps);
};

describe('a legal case moves only when the desk moves it', () => {
  it('lets a need wait: no session is started for it, and only the desk may work it', async () => {
    const a = home();
    try {
      assert.equal((await mc(['need', '--file', '-'], a.env)).out, 'mc: calendar-connect — case opened; it waits for the desk\n');
      assert.equal((await mc(['need', '--file', '-'], a.env)).out, 'mc: calendar-connect — joined the open case\n');
      assert.equal((await mc(['list'], a.env)).out, 'calendar-connect   needs a text\n');
      // The runner has nothing to do with a case nobody approved, at any stage and any hour.
      const tools = fixed();
      for (const argv of [null, ['write', CASE, '--file', '-'], ['read', CASE], ['translate', CASE]]) {
        if (argv) assert.equal((await mc(argv, a.env, { file: TEXT, tools })).code, 0, argv[0]);
        assert.deepEqual(legalWork({ repos: ['memoro'], env: a.env, now: later(48)() }), [], argv?.[0] ?? 'need');
      }
      for (const env of [{ MC_ROLE: 'manager' }, { MC_ROLE: 'goal' }, { MC_ROLE: 'martin', MC_HEADLESS: '1' }, { MC_ROLE: 'martin', MC_MARTIN_PASS: 'signals' }]) {
        for (const verb of ['write', 'read', 'answer', 'translate', 'page', 'approve', 'drop']) {
          const refused = await mc([verb, CASE, ...(verb === 'approve' ? ['--words', 'Ja.'] : [])], { ...a.env, ...env }, { file: TEXT, tools });
          assert.deepEqual([refused.code, /is the desk's/u.test(refused.err)], [2, true], `${verb} ${JSON.stringify(env)}`);
        }
      }
      assert.equal(readCase(a.env, CASE).stage, 'ready', 'nothing a refused session ran changed the case');
      assert.equal((await mc(['need', '--file', '-'], { ...a.env, MC_ROLE: 'goal', MC_HEADLESS: '1' }, { file: NEED.replace('Calendar', 'Mail') })).code, 0, 'any session reports a need');
    } finally { a.done(); }
  });

  it('stores no text whose ground does not stand, and names every fault at once', async () => {
    const a = home();
    try {
      await mc(['need', '--file', '-'], a.env);
      const loose = { ...TEXT,
        covered: [{ id: 'C1', doc: 'privacy', quote: 'calendar data we sell', covers: 'reading event titles' }],
        facts: [{ id: 'F1', statement: 'Only event titles are read.', built: true, files: [] }],
        units: [{ id: 'body', en: 'Memoro reads your event titles.', rests_on: ['C1', 'F9'] }, { id: 'more', en: 'More.', rests_on: [] }] };
      const refused = await mc(['write', CASE, '--file', '-'], a.env, { file: loose, tools: fixed() });
      assert.equal(refused.code, 1);
      assert.deepEqual(refused.err.split('\n').filter(Boolean), [
        'mc: calendar-connect — C1: the quoted words do not stand in privacy',
        'mc: calendar-connect — F1 is built and names no file',
        'mc: calendar-connect — the unit body rests on F9, which is no covering passage or fact here',
        'mc: calendar-connect — the unit more does not say what it rests on',
        'mc: nothing is stored — mend these and run it again',
      ]);
      assert.deepEqual([readCase(a.env, CASE).stage, readCase(a.env, CASE).text], ['need', undefined]);
      // The quote is found through the document's markup, as a reader sees the words.
      assert.equal((await mc(['write', CASE, '--file', '-'], a.env, { file: TEXT, tools: fixed() })).code, 0);
    } finally { a.done(); }
  });

  it('has every sentence judged, strikes a missing detail nobody needs, and meets a fault by a whole new text or a reason', async () => {
    const a = home();
    try {
      await mc(['need', '--file', '-'], a.env);
      const asked = [];
      const tools = fixed(() => ({ ...STRONG,
        missing: [{ unit: 'body', what: 'the cache', needed_for: '' }, { unit: 'body', what: 'the period', needed_for: 'GDPR Art. 13(2)(a)', why_sv: 'Tiden saknas.' }],
        checks: { ...CHECKS, whole: { ok: false, why: 'the policy says it already' } },
        account: { ok: false, why: 'the account says nothing is stored' },
        facts: [{ id: 'F1', holds: false, why: 'attendees are read too' }],
        rewrite: [{ unit: 'body', en: 'Memoro reads your event titles and keeps them for a day.' }],
        beside: ['one', 'two', 'three', 'four'],
      }));
      const ask = tools.ask;
      tools.ask = async (call) => { asked.push(call.prompt.text); return ask(call); };
      await mc(['write', CASE, '--file', '-'], a.env, { file: TEXT, tools });
      const read = await mc(['read', CASE], a.env, { tools });
      assert.match(asked[0], /"n": 2,\s*"sentence": "Nothing is stored\."/u);
      assert.match(read.out, /- what they decide: Whether to connect\./u);
      assert.match(read.out, /O1 {2}body: titles are kept for a day\n {4}“Nothing is stored\.”\n {4}fails: the sentence promises more than Memoro can stand for/u);
      assert.match(read.out, /The reading's own suggestion, whole:\nbody:\nMemoro reads your event titles and keeps them for a day\./u);
      const found = readCase(a.env, CASE);
      assert.deepEqual(found.objections.map((one) => [one.id, one.unit, one.fault, one.status]), [
        ['O1', 'body', 'too_strong', 'open'], ['O2', 'body', 'missing', 'struck'], ['O3', 'body', 'missing', 'open'], ['O4', 'check:whole', 'whole', 'open'], ['O5', 'fact:F1', 'ground', 'open'], ['O6', 'summary', 'account', 'open']]);
      // What a reading saw beside the text is kept as three lines at most and opens nothing.
      assert.deepEqual([found.reading.beside, listCases(a.env).map((one) => one.name)], [['one', 'two', 'three'], [CASE]]);

      assert.match((await mc(['translate', CASE], a.env, { tools })).err, /5 unanswered objections \(O1, O3, O4, O5, O6\)/u);
      const declined = await mc(['answer', CASE, '--file', '-'], a.env, { file: [{ objection: 'O1', taken: true }, { objection: 'O4', reason: 'It is said once.' }, { objection: 'O5', reason: 'no' }, { objection: 'O6', reason: 'no' }] });
      assert.match(declined.err, /O1 is taken in by writing the whole text again/u);
      assert.match(declined.err, /O5 is about fact:F1 — correct the ground/u);
      assert.match(declined.err, /O6 is about the Swedish account/u);
      assert.deepEqual(readCase(a.env, CASE).objections, found.objections, 'a refused answer changes nothing');

      // Written again, it is read again. A sentence that is not true cannot be declined; one that is too strong can.
      const mended = { ...TEXT, facts: [{ ...TEXT.facts[0], statement: 'Event titles and attendees are read.' }] };
      for (const [verdict, code] of [['untrue', 1], ['too_strong', 0]]) {
        tools.ask = fixed(() => ({ sentences: [STRONG.sentences[0], { ...STRONG.sentences[1], verdict }], account: { ok: false, why: 'the day is not told' } })).ask;
        assert.equal((await mc(['write', CASE, '--file', '-'], a.env, { file: mended, tools })).code, 0);
        assert.equal((await mc(['read', CASE], a.env, { tools })).code, 0);
        const first = readCase(a.env, CASE).objections.find((one) => one.status === 'open');
        assert.equal((await mc(['answer', CASE, '--file', '-'], a.env, { file: [{ objection: first.id, reason: 'The cache is no store.' }] })).code, code, verdict);
        if (verdict === 'untrue') mended.benefit = 'The day is in view.';
      }
      assert.equal((await mc(['page', CASE], a.env)).code, 2, 'no page before the text is translated');
      // The account is mended by itself: the readings are spent, and the text keeps the one it had.
      tools.ask = async () => { throw new Error('the text is not read again'); };
      const account = await mc(['write', CASE, '--file', '-'], a.env, { file: { ...mended, data_sv: 'Rubriker läses och sparas ett dygn.' }, tools });
      assert.deepEqual([account.code, readCase(a.env, CASE).stage, readCase(a.env, CASE).readings], [0, 'read', 3], account.err);
      assert.equal((await mc(['translate', CASE], a.env, { tools })).code, 0);
      const page = (await mc(['page', CASE], a.env)).out;
      assert.match(page, /Rubriker läses och sparas ett dygn\./u);
      assert.match(page, /## Texten\n\n> Memoro reads your event titles\. Nothing is stored\.\n/u);
      assert.doesNotMatch(page, /sv: /u, 'he approves the English original');
      assert.match(page, /## Invändningar som står kvar\n\n- Rubrikerna sparas i ett dygn\.\n {2}Skrivbordet tog inte in den: The cache is no store\./u);
      await approveIt(a.env);
      assert.deepEqual(readCase(a.env, CASE).approval.standing.map((one) => [one.about, one.declined_because]), [['titles are kept for a day', 'The cache is no store.']]);
    } finally { a.done(); }
  });

  it('is no reading when a sentence is passed over or the reader does not say what a user understands', async () => {
    const a = home();
    try {
      await mc(['need', '--file', '-'], a.env);
      await mc(['write', CASE, '--file', '-'], a.env, { file: TEXT, tools: fixed() });
      for (const [answer, said] of [[{ sentences: [STRONG.sentences[0]] }, /no verdict on sentence 2 of body/u], [{ understood: { happens: 'x', receives: 'y', decides: '' } }, /does not say what a user understands \(decides\)/u]]) {
        const read = await mc(['read', CASE], a.env, { tools: fixed(() => answer) });
        assert.deepEqual([read.code, said.test(read.err), readCase(a.env, CASE).stage], [1, true, 'written'], read.err);
      }
    } finally { a.done(); }
  });

  it('gives a round three readings and no fourth, and a new round only on a stated reason', async () => {
    const a = home();
    try {
      await mc(['need', '--file', '-'], a.env);
      const tools = fixed(() => STRONG);
      for (let reading = 1; reading <= 3; reading += 1) {
        assert.equal((await mc(['write', CASE, '--file', '-'], a.env, { file: { ...TEXT, benefit: `b${reading}` }, tools })).code, 0, `write ${reading}`);
        assert.equal((await mc(['read', CASE], a.env, { tools })).code, 0, `read ${reading}`);
      }
      const fourth = await mc(['write', CASE, '--file', '-'], a.env, { file: TEXT, tools });
      assert.deepEqual([fourth.code, /has had its 3 readings this round/u.test(fourth.err), tools.readings], [2, true, 3]);
      assert.equal((await mc(['write', CASE, '--file', '-', '--round', 'Martin: säg att rubrikerna sparas.'], a.env, { file: TEXT, tools })).code, 0);
      const found = readCase(a.env, CASE);
      assert.deepEqual([found.cycle, found.readings, found.stage], [2, 0, 'written']);

      tools.ask = fixed().ask;
      await mc(['read', CASE], a.env, { tools });
      await mc(['translate', CASE], a.env, { tools });
      assert.match((await mc(['page', CASE], a.env)).out, /^# Calendar connect\n\nVarv 2: Martin: säg att rubrikerna sparas\.\n/u);
      // What is ready is what was read: changing it afterwards is a new round too.
      assert.match((await mc(['write', CASE, '--file', '-'], a.env, { file: TEXT, tools })).err, /ready as it was read — a change starts a new round/u);
    } finally { a.done(); }
  });
});

describe('approval', () => {
  it('is recorded with Martin\'s words, for a text that is ready and has taken in every need', async () => {
    const a = home();
    try {
      await mc(['need', '--file', '-'], a.env);
      const tools = fixed();
      await mc(['write', CASE, '--file', '-'], a.env, { file: TEXT, tools });
      assert.match((await approveIt(a.env)).err, /is written, not ready/u);
      await mc(['read', CASE], a.env, { tools });
      await mc(['translate', CASE], a.env, { tools });
      assert.match((await mc(['approve', CASE], a.env)).err, /an approval carries Martin's words/u);
      openCase(a.env, parseNeed(NEED.replace('Meetings show up.', 'Meetings show up in the day.')), { now: NOW });
      assert.equal((await mc(['list'], a.env)).out, 'calendar-connect   ready to show Martin — a new need to take in\n');
      assert.match((await approveIt(a.env)).err, /has a new need the text has not taken in/u);
      assert.equal(readCase(a.env, CASE).approval, undefined);

      await mc(['write', CASE, '--file', '-', '--round', 'A second need was reported.'], a.env, { file: TEXT, tools });
      await mc(['read', CASE], a.env, { tools });
      await mc(['translate', CASE], a.env, { tools });
      assert.equal((await approveIt(a.env)).out, 'mc: calendar-connect — the approval is stored\n');
      const { approval, stage } = readCase(a.env, CASE);
      assert.deepEqual([stage, approval.words, approval.units[0]['sv-SE'], approval.need.length], ['approved', 'Godkänns.', `sv: ${TEXT.units[0].en}`, 2]);
      assert.match(approvalRecord(CASE, approval), /Approved: 2026-11-14 by Martin, in his words: “Godkänns\.”/u);
    } finally { a.done(); }
  });

  it('is given on the page as it was printed, keeps that page, and keeps what he decided for the text out of the positions', async () => {
    const a = home();
    try {
      const tools = fixed();
      const decided = { ...TEXT, decided: [{ question: 'May the titles be read?', decision: 'Yes.', words: 'Ja, läs dem.', at: '2026-11-13' }] };
      await ready(a.env, { text: decided, tools });
      const words = ['approve', CASE, '--words', 'Godkänns.'];
      // Words he said before the page of this text existed approve nothing.
      const unseen = await mc(words, a.env);
      assert.deepEqual([unseen.code, /the page of calendar-connect as it stands has not been shown/u.test(unseen.err), readCase(a.env, CASE).stage], [2, true, 'ready']);
      const first = (await mc(['page', CASE], a.env)).out;
      // A page shown for an earlier text does not carry over to the text that replaced it.
      const changed = { ...decided, risks_sv: ['Rubrikerna sparas.'] };
      for (const argv of [['write', CASE, '--file', '-', '--round', 'A risk was added.'], ['read', CASE], ['translate', CASE]]) assert.equal((await mc(argv, a.env, { file: changed, tools })).code, 0, argv[0]);
      assert.match((await mc(words, a.env)).err, /has not been shown/u);
      const shown = (await mc(['page', CASE], a.env)).out;
      assert.notEqual(shown, first);
      assert.equal((await mc(words, a.env)).code, 0);

      const { approval } = readCase(a.env, CASE);
      assert.equal(`${approval.page}\n`, shown);
      assert.equal((await mc(['page', CASE], a.env)).out, shown, 'the approved page can be read again');
      assert.deepEqual([approval.positions, approval.decided.map((one) => one.words)], [[], ['Ja, läs dem.']]);
      const record = approvalRecord(CASE, approval);
      assert.match(record, /## Decided by Martin for this text\n\n- May the titles be read\? Yes\. In his words: “Ja, läs dem\.” \(2026-11-13\)\n/u);
      assert.match(record, /## Positions\n\nNo new position/u);
      assert.match(record, /## The page Martin read\n\n> # Calendar connect\n[\s\S]*> - Rubrikerna sparas\.\n[\s\S]*\n## As data\n/u);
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
      const tools = fixed();
      const translate = tools.translate;
      const handed = [];
      tools.translate = async (call) => { handed.push(...call.units); return translate(call); };
      await ready(env, { tools, text: { ...TEXT, facts: [], units: [{ id: 'body', en: 'Memoro reads your event titles.', rests_on: ['C1'], replaces: 'connect' }, { id: 'more', en: 'New words.', rests_on: ['C1'] }],
        existing: [{ ref: 'connect', files: { 'en-US': { file: 'public/lang/en-US.json', key: ['connect'], text: 'Old words.' }, 'sv-SE': null, 'da-DK': null } }] } });
      // A unit that replaces a shown text is translated as a change to it; a new one from nothing.
      assert.deepEqual(handed.map((one) => [one.id, one.previous]), [['body', { 'en-US': 'Old words.' }], ['more', undefined]]);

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
      const approved = await approveIt(env, { publish });
      assert.match(approved.out, /could not be made yet.*the runner tries again from the stored approval/u);
      const { approval } = readCase(env, CASE);
      assert.equal((await mc(['list'], env)).out, 'calendar-connect   approved, on its way to memoro\n');
      assert.match((await approveIt(env, { publish })).err, /is approved, not ready/u);
      // The approved case, and only it, is the runner's: it retries the pull request when that is due.
      assert.deepEqual(legalWork({ repos: ['memoro'], env, now: NOW }), []);
      assert.deepEqual(legalWork({ repos: ['memoro'], env, now: later(1)() }).map((one) => one.legalCase), [CASE]);

      down = false;
      assert.equal((await publishApproval(CASE, { env, now: later(1), deps })).state, 'queued');
      const branch = `legal/calendar-connect-${approval.id}`;
      assert.match(git(memoro.dir, `show ${branch}:docs/legal/approvals/calendar-connect.md`), new RegExp(`Approval: ${approval.id}`, 'u'));
      assert.match(git(memoro.dir, `show ${branch}:public/lang/en-US.json`), /Memoro reads your event titles\./u);
      await publishApproval(CASE, { env, now: later(2), deps });
      assert.equal(created, 1, 'the open pull request is found, not made again');

      git(memoro.dir, `push -q origin ${branch}:main`);
      assert.equal((await publishApproval(CASE, { env, now: later(3), deps })).state, 'landed');
      assert.equal(readCase(env, CASE).stage, 'published');
      assert.deepEqual(readCase(env, CASE).approval, approval);
      assert.equal(created, 1);
    } finally { memoro.cleanup(); a.done(); }
  });

  it('translates with one session and takes the corrections of another, on another tool', async () => {
    const asked = [];
    const corrections = [{ locale: 'da-DK', unit: 'button', text: 'Forbind', why: 'The app says it so.' }];
    const answers = [{ translations: { 'sv-SE': { button: 'Anslut' }, 'da-DK': { button: 'Tilslut' } } }, { corrections }];
    const ask = async (call) => { asked.push(call); return { answer: answers[asked.length - 1], tool: ['claude', 'codex'][asked.length - 1], model: 'fixed' }; };
    const translate = () => translateUnits({ name: CASE, units: [{ id: 'button', en: 'Connect', context: 'Button' }], env: {}, deps: { ask, snapshot: () => ({ dir: '/memoro' }) } });

    assert.deepEqual(await translate(), { translations: { 'sv-SE': { button: 'Anslut' }, 'da-DK': { button: 'Forbind' } }, translationModel: 'claude fixed', reviewModel: 'codex fixed', changes: corrections });
    assert.equal(asked[1].avoid, 'claude');
    assert.match(asked[1].prompt.text, /Tilslut/u);

    asked.length = 0;
    answers[1] = { corrections: [{ ...corrections[0], unit: 'other' }] };
    await assert.rejects(translate(), /no unit of the text/u);
  });

  it('writes, reads, translates and shows an edit of a shown text as that edit', async () => {
    const a = home();
    const memoro = makeTempRepo({ name: 'memoro' });
    try {
      const policy = { 'en-US': 'We keep titles. Calls are live. We delete on request.', 'sv-SE': 'Vi sparar rubriker. Samtal är direkta. Vi raderar på begäran.', 'da-DK': 'Vi gemmer titler. Opkald er direkte. Vi sletter efter anmodning.' };
      for (const [locale, words] of Object.entries(policy)) {
        mkdirSync(join(memoro.dir, 'public/lang'), { recursive: true });
        writeFileSync(join(memoro.dir, `public/lang/${locale}.json`), JSON.stringify({ site: { privacy: { keep: words } } }));
      }
      const tools = fixed();
      tools.context = () => ({ dir: memoro.dir, privacy: { use: 'Memoro processes calendar data you connect.', keep: policy['en-US'] }, terms: {}, positions: [] });
      const asked = [];
      const ask = tools.ask;
      tools.ask = async (call) => {
        asked.push(call.prompt.text);
        const done = await ask(call);
        Object.assign(done.answer.sentences[0], { verdict: 'too_strong', why: 'for a day only' });
        return done;
      };
      const text = { ...TEXT, facts: [], removes: [{ key: 'calls.consent', sv: 'Samtycket i samtal' }],
        decided: [{ question: 'May the sentence go?', decision: 'Yes.', words: 'Ja, stryk den.', at: '2026-11-14' }],
        existing: [{ ref: 'keep', key: 'site.privacy.keep' }],
        units: [{ id: 'keep', en: 'We keep titles. We delete on request.', rests_on: ['C1'], replaces: 'keep' }] };
      await mc(['need', '--file', '-'], a.env);
      // A key the app does not have is no existing text.
      const absent = await mc(['write', CASE, '--file', '-'], a.env, { tools, file: { ...text, existing: [{ ref: 'keep', key: 'site.privacy.gone' }] } });
      assert.match(absent.err, /the existing text keep: the app has no text at site\.privacy\.gone/u);
      assert.equal((await mc(['write', CASE, '--file', '-'], a.env, { tools, file: text })).code, 0);
      assert.deepEqual(readCase(a.env, CASE).text.existing[0].files['da-DK'], { file: 'public/lang/da-DK.json', key: ['site', 'privacy', 'keep'], text: policy['da-DK'] });

      // The reader is told what the edit takes out, and what leaves the app.
      const read = await mc(['read', CASE], a.env, { tools });
      assert.match(asked[0], /"taken_out": \[\s*"Calls are live\."\s*\],\s*"put_in": \[\],\s*"sentences_unchanged": 2/u);
      assert.match(asked[0], /calls\.consent/u);
      // A fault in a sentence that stood there before is told, and holds nothing up.
      assert.match(read.out, /No open objection\.[\s\S]*hold nothing up\):\n- keep: “We keep titles\.” — for a day only\n/u);
      // And the document as it would read, with the text in its place.
      assert.match(asked[0], /## The Privacy Policy as it would read \(en-US\)\n\n\{[^}]*"keep": "We keep titles\. We delete on request\."/u);
      assert.match(read.out, /keep \(rests on C1\), an edit of keep; 2 sentences unchanged:\n- Calls are live\.\n/u);

      // A translation that rewrites a sentence the English left alone is not taken.
      const translated = (danish) => async () => ({ translationModel: 'fixed', translations: { 'sv-SE': { keep: 'Vi sparar rubriker. Vi raderar på begäran.' }, 'da-DK': { keep: danish } } });
      tools.translate = translated('Vi opbevarer titler. Vi sletter efter anmodning.');
      const drifted = await mc(['translate', CASE], a.env, { tools });
      assert.equal(drifted.code, 1);
      assert.match(drifted.err, /da-DK keep: the English edit takes out 1 and puts in 0; the translation takes out “Vi gemmer titler\.” “Opkald er direkte\.” and puts in “Vi opbevarer titler\.”/u);
      assert.equal(readCase(a.env, CASE).stage, 'read');
      // Nor is one that misses the edit, or makes it in another sentence than the English did.
      tools.translate = translated(policy['da-DK']);
      assert.match((await mc(['translate', CASE], a.env, { tools })).err, /da-DK keep: the English edit takes out 1 and puts in 0; the translation takes out nothing and puts in nothing — the edit is missing from the translation/u);
      tools.translate = translated('Opkald er direkte. Vi sletter efter anmodning.');
      assert.match((await mc(['translate', CASE], a.env, { tools })).err, /da-DK keep: the English edit takes out sentence 2 and puts in sentence none; the translation takes out sentence 1 and puts in sentence none/u);
      assert.equal(readCase(a.env, CASE).stage, 'read');
      tools.translate = translated('Vi gemmer titler. Vi sletter efter anmodning.');
      assert.equal((await mc(['translate', CASE], a.env, { tools })).code, 0);

      // Martin's page shows the whole place as it will read, in English, and then the sentence that goes.
      const { out } = await mc(['page', CASE], a.env);
      assert.match(out, /Så här står det efter ändringen:\n\n> We keep titles\. We delete on request\.\n\nDet här går bort:\n\n> Calls are live\.\n/u);
      assert.doesNotMatch(out, /Samtal är direkta/u);
      // What he has decided stands in his own words; the desk's English account of it is not his page's.
      assert.match(out, /## Det här har du redan bestämt\n\n- ”Ja, stryk den\.” \(2026-11-14\)\n/u);
      assert.doesNotMatch(out, /May the sentence go/u);

      // An edit that mends the English alone is not handed to the translator: the other languages stand.
      const mend = { ...text, units: [{ id: 'keep', en: 'We keep titles. Calls are live. We delete on request, always.', rests_on: ['C1'], replaces: 'keep', english_only: true }] };
      tools.translate = async () => { throw new Error('nothing is to be translated'); };
      for (const argv of [['write', CASE, '--file', '-', '--round', 'The English alone is mended.'], ['read', CASE], ['translate', CASE]]) assert.equal((await mc(argv, a.env, { tools, file: mend })).code, 0, argv[0]);
      assert.deepEqual(readCase(a.env, CASE).translations, { 'sv-SE': { keep: policy['sv-SE'] }, 'da-DK': { keep: policy['da-DK'] } });
    } finally { memoro.cleanup(); a.done(); }
  });

  it('places approved words in the app only while the code does what they state', async () => {
    for (const [built, words] of [[true, 'Memoro reads your event titles.'], [false, 'Old words.']]) {
      const a = home();
      const memoro = makeTempRepo({ name: 'memoro' });
      try {
        for (const [file, content] of Object.entries({
          'public/lang/en-US.json': '{ "connect": "Old words." }\n',
          'src/calendar.js': 'export const read = (event) => event.title;\n',
        })) {
          mkdirSync(join(memoro.dir, file, '..'), { recursive: true });
          writeFileSync(join(memoro.dir, file), content);
        }
        git(memoro.dir, 'add -A');
        git(memoro.dir, 'commit -q -m seed');
        git(memoro.dir, 'push -q origin main');
        const env = { ...a.env, MC_LEGAL_MEMORO: memoro.dir };
        await ready(env, { text: { ...TEXT,
          facts: [{ id: 'F1', statement: 'Only event titles are read.', built, files: built ? ['src/calendar.js'] : [] }],
          units: [{ id: 'body', en: 'Memoro reads your event titles.', rests_on: ['C1', 'F1'], replaces: 'connect' }],
          existing: [{ ref: 'connect', files: { 'en-US': { file: 'public/lang/en-US.json', key: ['connect'], text: 'Old words.' }, 'sv-SE': null, 'da-DK': null } }] } });
        // The case's reading saw no copy of memoro, so the publication asks for the code's answer itself.
        const deps = { queue: () => {}, snapshot: () => ({ dir: memoro.dir }),
          ask: async () => ({ answer: { statements: [{ id: 'F1', holds: true, files: ['src/calendar.js'] }] }, tool: 'fixed', model: 'fixed' }),
          gh: (args) => ({ ok: true, stdout: args[1] === 'list' ? '[]' : 'https://example.invalid/memoro/pull/7\n', stderr: '' }) };
        await approveIt(env, { publish: (name, options) => publishApproval(name, { ...options, deps }) });
        const { approval } = readCase(env, CASE);
        const at = (file) => git(memoro.dir, `show legal/calendar-connect-${approval.id}:${file}`);
        assert.equal(JSON.parse(at('public/lang/en-US.json')).connect, words);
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
      const place = (key) => ({ file: 'public/lang/en-US.json', key: [key], text: 'I understand' });
      await ready(env, { text: { ...TEXT, facts: [],
        decided: [{ question: 'May titles be read without consent?', decision: 'No, on consent.', words: 'Nej, vi frågar.', at: '2026-11-14', replaces: ['events'] }],
        units: [{ id: 'body', en: 'Memoro reads your event titles.', rests_on: ['C1'], replaces: 'confirm' }],
        existing: [{ ref: 'confirm', files: { 'en-US': place('live.confirm'), 'sv-SE': null, 'da-DK': null } }] } });
      await approveIt(env);

      land({ 'public/lang/en-US.json': lang('meeting.confirm') });
      const answers = [{ ...place('meeting.confirm'), key: undefined }, place('meeting.confirm')];
      const deps = {
        queue: () => {},
        snapshot: () => ({ dir: memoro.dir }),
        ask: async () => ({ answer: { places: [{ id: 'body', locale: 'en-US', place: answers.shift() }] } }),
        gh: (args) => ({ ok: true, stdout: args[1] === 'list' ? '[]' : 'https://example.invalid/memoro/pull/7\n', stderr: '' }),
      };
      const states = [];
      for (let hour = 1; hour < 5; hour += 1) states.push((await publishApproval(CASE, { env, now: later(hour), deps })).state);
      assert.deepEqual(states, ['failed', 'failed', 'relocated', 'queued'], 'moved, answered without its key, found, made');

      const branch = `legal/calendar-connect-${readCase(env, CASE).approval.id}`;
      assert.equal(git(memoro.dir, `show ${branch}:public/lang/en-US.json`), lang('meeting.confirm').replace('"I understand"', '"Memoro reads your event titles."').trim());
      // The approved position he decided against no longer stands for later cases to reuse; his decision is in
      // the text's own record and makes no position of its own.
      assert.match(git(memoro.dir, `show ${branch}:docs/legal/positions/events.md`), /No longer applies\. Martin decided otherwise with the case `calendar-connect`, 2026-11-14: see \[its approval record\]\(\.\.\/approvals\/calendar-connect\.md\)/u);
      assert.equal(git(memoro.dir, `ls-tree --name-only ${branch} docs/legal/positions/`), 'docs/legal/positions/events.md');
      assert.match(git(memoro.dir, `show ${branch}:docs/legal/approvals/calendar-connect.md`), /## Decided by Martin for this text\n\n- May titles be read without consent\? No, on consent\. In his words: “Nej, vi frågar\.” \(2026-11-14\)/u);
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

describe('what any session asks about a short legal text', () => {
  const build = (memoro) => {
    mkdirSync(join(memoro.dir, 'public/lang'), { recursive: true });
    writeFileSync(join(memoro.dir, 'public/lang/en-US.json'), JSON.stringify({ site: { terms: { a: 'Terms.' } }, legal: { mail: { fetch: 'We fetch your mail.', keep: 'We keep it.' } } }));
    git(memoro.dir, 'add -A');
    git(memoro.dir, 'commit -q -m build');
  };
  const session = { MC_ROLE: 'goal', MC_HEADLESS: '1' };

  it('reviews the texts as committed, answers ok or the new words, and sends the rest to the desk', async () => {
    const a = home();
    const memoro = makeTempRepo({ name: 'memoro' });
    try {
      build(memoro);
      const asked = [];
      let texts = [{ name: 'legal.mail.fetch', ok: true }, { name: 'legal.mail.keep', ok: true }];
      const short = { ask: async (call) => { asked.push(call); return { answer: { texts }, tool: 'codex', model: 'fixed' }; } };
      const review = (...names) => mc(['review', ...names], { ...a.env, ...session }, { cwd: memoro.dir, short });
      const good = await review('legal.mail');
      assert.deepEqual([good.code, good.out], [0, 'mc: legal.mail.fetch — ok\nmc: legal.mail.keep — ok\n(read by codex fixed)\n']);
      assert.match(asked[0].prompt.text, /"legal\.mail\.keep": "We keep it\."/u);

      texts = [{ name: 'legal.mail.fetch', ok: false, wrong: 'attachments are fetched too', words: 'We fetch your mail and attachments.' }, { name: 'legal.mail.keep', ok: false, wrong: 'nobody agreed to it', words: '' }];
      const bad = await review('legal.mail');
      assert.equal(bad.code, 1);
      assert.match(bad.out, /fetch — not ok: attachments are fetched too\nPut this instead, and review it again:\n> We fetch your mail and attachments\./u);
      assert.match(bad.out, /keep — not ok: nobody agreed to it\nNo words mend it: it is the desk's — mc legal need/u);

      // An answer that leaves a text out is no ok.
      texts = [{ name: 'legal.mail.fetch', ok: true }];
      assert.match((await review('legal.mail')).err, /does not say whether legal\.mail\.keep is right/u);

      const before = asked.length;
      assert.match((await review('site.terms.a')).err, /belongs to a legal document/u);
      assert.match((await review('legal.none')).err, /has no text at legal\.none/u);
      writeFileSync(join(memoro.dir, 'new.js'), '');
      assert.match((await review('legal.mail')).err, /commit first/u);
      assert.equal(asked.length, before, 'a refused review starts no reading');
    } finally { memoro.cleanup(); a.done(); }
  });

  it('answers whether a text is needed, with what it has to say', async () => {
    const a = home();
    try {
      let answer = { needed: true, why: 'Mail is new.', must_say: ['that mail is fetched'], suggestion: 'We fetch your mail.', documents: 'The Privacy Policy names no mail.' };
      const short = { snapshot: () => ({ dir: a.root }), ask: async () => ({ answer, tool: 'codex', model: 'fixed' }) };
      const ask = () => mc(['help', 'We fetch mail.'], { ...a.env, ...session }, { short });
      assert.equal((await ask()).out, 'mc: a legal text is needed — Mail is new. (codex fixed)\nIt has to say:\n- that mail is fetched\nSuggested English:\n> We fetch your mail.\nA legal document would be untrue: The Privacy Policy names no mail.\nReport it to the desk: mc legal need --file <path|->\n');
      answer = { needed: false, why: 'The policy covers it.', must_say: [], suggestion: '', documents: '' };
      assert.equal((await ask()).out, 'mc: no legal text is needed — The policy covers it. (codex fixed)\n');
    } finally { a.done(); }
  });

  it('goes on with the next tool when a plan turns out to be spent, and says so when none is left', async () => {
    const a = home();
    const asked = [];
    const ask = (live) => askModel({ name: 'review', step: 'review', cls: 'review', prompt: { text: 'Read.' }, env: a.env, deps: {
      catalog: { review: [{ tool: 'codex', model: 'sol', effort: 'medium' }, { tool: 'claude', model: 'opus', effort: 'medium' }] }, capacity: {},
      choose: ({ cls, catalog }) => ({ ok: true, candidate: catalog[cls][0], billing: 'plan' }),
      launch: (tool) => { const id = { codex: 'codex', claude: 'claude-code' }[tool]; return { ok: true, id, shortName: tool, adapter: getAdapter(id), spec: { bin: '/fixed' } }; },
      billingRoute: () => ({ billing: 'plan' }), logRun: () => {},
      session: async ({ env }) => {
        asked.push(env.MC_TOOL);
        if (env.MC_TOOL !== live) return { status: 1, stderr: "You've hit your usage limit. Try again later.", stdout: '' };
        return { status: 0, stderr: '', stdout: JSON.stringify({ type: 'result', subtype: 'success', result: '{"texts":[]}', session_id: 's' }) };
      },
    } });
    try {
      assert.equal((await ask('claude')).tool, 'claude');
      assert.deepEqual(asked.splice(0), ['codex', 'claude']);
      await assert.rejects(ask('none'), /did not finish/u);
      assert.deepEqual(asked, ['codex', 'claude'], 'each tool is asked once');
    } finally { a.done(); }
  });
});

describe('rules in the existing legal system of record', () => {
  it('lists every rule under its state, reads matching pages from the selected ref and distinguishes text positions', async () => {
    const a = home();
    const memoro = makeTempRepo({ name: 'rules' });
    try {
      const dir = join(memoro.dir, 'docs/legal/positions');
      mkdirSync(dir, { recursive: true });
      const entries = [
        ['open-rule', 'not met', 'no order'], ['uncertain-rule', 'not settled', 'needs reading'],
        ['declined-rule', 'decided not to', 'not pursued'], ['met-rule', 'met', '`src/control.js`'], ['exempt-rule', 'not needed', 'outside scope'],
      ];
      for (const [slug, state, detail] of entries) {
        writeFileSync(join(dir, `${slug}.md`), `# ${slug}\n\n- Rule: [Example](https://example.invalid/rule) — ${slug}; from: 2026-01-01\n- Applies: ${slug === 'exempt-rule' ? 'no' : 'yes'} — scope.\n- Asks: control.\n- State: ${state} — ${detail}\n- Due: ${slug === 'open-rule' ? '2027-02-01' : 'none'}\n- Decided: ${slug === 'declined-rule' ? 'Martin 2026-12-25' : 'none'}\n- Tried: 2026-01-01, ${slug === 'uncertain-rule' ? 'Needle in body' : 'by hand'}.\n`);
      }
      writeFileSync(join(dir, 'text-position.md'), '# A text position\n\nPosition: Covers text.\n');
      mkdirSync(join(memoro.dir, 'public/lang'), { recursive: true });
      writeFileSync(join(memoro.dir, 'public/lang/en-US.json'), JSON.stringify({ site: { privacy: { use: 'calendar data you connect' }, terms: {} } }));
      git(memoro.dir, 'add docs public'); git(memoro.dir, 'commit -qm "Rule pages"');
      const env = { ...a.env, MC_LEGAL_MEMORO: memoro.dir, MC_LEGAL_REF: 'HEAD' };
      const list = await mc(['rules'], env);
      assert.equal(list.code, 0, list.err);
      assert.deepEqual(list.out.trimEnd().split('\n').map((line) => line.startsWith('  ') ? line.trim().split(/\s+/u)[0] : line), [
        'Asks for something', 'open-rule', 'uncertain-rule', 'Decided not to', 'declined-rule', 'Met', 'met-rule', 'Does not apply', 'exempt-rule',
      ]);
      assert.match(list.out, /open-rule\s+not met\s+2027-02-01\s+no order/u);
      assert.match(list.out, /declined-rule\s+Martin 2026-12-25/u);
      assert.match(list.out, /met-rule\s+`src\/control.js`/u);
      const found = await mc(['rules', 'NEEDLE'], env);
      assert.equal(found.code, 0);
      assert.equal(found.out, `uncertain-rule\n${readFileSync(join(dir, 'uncertain-rule.md'), 'utf8')}`);
      assert.deepEqual(await mc(['rules', 'missing'], env), { code: 1, out: '', err: 'mc: no rule about "missing" has been tried\n' });
      assert.equal((await mc(['rules', 'too', 'many'], env)).code, 2);
      assert.equal((await mc(['rules'], { ...env, MC_LEGAL_REF: 'origin/main' })).out, 'mc: no rules have been tried\n');
      // The text-case reader gets each rule as a rule, never as an approved covering passage.
      const context = memoroContext(env);
      try {
        assert.deepEqual(context.positions.map(({ slug }) => slug), ['text-position']);
        assert.deepEqual(context.rules.map(({ slug }) => slug).sort(), entries.map(([slug]) => slug).sort());
        await mc(['need', '--file', '-'], env);
        const tools = { ...fixed(), context: () => context };
        const file = { ...TEXT, covered: [{ id: 'C1', doc: 'position:uncertain-rule', quote: 'needs reading', covers: 'calendar' }], facts: [], units: [{ ...TEXT.units[0], rests_on: ['C1'] }] };
        const unapproved = await mc(['write', CASE, '--file', '-'], env, { tools, file });
        assert.equal(unapproved.code, 1);
        assert.match(unapproved.err, /not the Privacy Policy, the Terms or an approved position/u);
        const collision = await mc(['write', CASE, '--file', '-'], env, { tools, file: { ...file, covered: TEXT.covered,
          positions: [{ slug: 'uncertain-rule', question: 'Calendar?', position: 'Covered.', sources: [{ url: 'https://example.invalid/rule', quote: 'a rule' }] }] } });
        assert.equal(collision.code, 1);
        assert.match(collision.err, /uncertain-rule is a rule page, not a text-case position/u);
      } finally { removeTree(context.dir); }

      writeFileSync(join(dir, 'open-rule.md'), 'uncommitted corruption');
      assert.deepEqual(await mc(['rules'], env), list);
      git(memoro.dir, 'add docs'); git(memoro.dir, 'commit -qm "Damaged page"');
      const damaged = await mc(['rules'], env);
      assert.equal(damaged.code, 1);
      assert.match(damaged.err, /open-rule: expected a heading and seven rule lines/u);
    } finally { memoro.cleanup(); a.done(); }
  });

  it('does not replace a rule that was recorded after the text approval was prepared', async () => {
    const a = home();
    const memoro = makeTempRepo({ name: 'rules-approval' });
    try {
      const env = { ...a.env, MC_LEGAL_MEMORO: memoro.dir };
      await ready(env, { text: { ...TEXT,
        decided: [{ question: 'A position?', decision: 'Replaced.', words: 'Godkänns.', at: '2026-11-14', replaces: ['new-rule'] }],
      } });
      await approveIt(env);
      const dir = join(memoro.dir, 'docs/legal/positions');
      mkdirSync(dir, { recursive: true });
      const page = '# A rule\n\n- Rule: [Example](https://example.invalid/rule) — art. 1; from: 2026-01-01\n- Applies: yes — scope.\n- Asks: control.\n- State: not settled — no order.\n- Due: none\n- Decided: none\n- Tried: 2026-01-01 by hand.\n';
      writeFileSync(join(dir, 'new-rule.md'), page);
      git(memoro.dir, 'add docs'); git(memoro.dir, 'commit -qm "Rule page"'); git(memoro.dir, 'push -q origin main');
      const done = await publishApproval(CASE, { env, now: later(1), deps: {
        gh: (args) => { assert.equal(args[1], 'list'); return { ok: true, stdout: '[]' }; },
        queue: () => { assert.fail('must not queue a rule replacement'); },
      } });
      assert.deepEqual(done, { state: 'failed', problem: 'new-rule is a rule page, not a text-case position' });
      assert.equal(git(memoro.dir, 'show origin/main:docs/legal/positions/new-rule.md'), page.trim());
    } finally { memoro.cleanup(); a.done(); }
  });
});
