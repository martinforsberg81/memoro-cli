/**
 * `mc legal`: a need waits for the desk; the desk writes the text with its ground, one separate reading holds the
 * text against it, and only Martin's word, recorded at the desk, approves it. The approval reaches memoro as one
 * pull request. The reading, the translation runtime, `gh` and the merge queue are fixed answers; every case runs
 * under a temporary mc home.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import { getAdapter } from '../../../src/adapters/index.js';
import { run } from '../../../src/mc/commands/legal.js';
import { listCases, openCase, parseNeed, readCase } from '../../../src/mc/legal-case.js';
import { approvalRecord, publishApproval, replaceWording } from '../../../src/mc/legal-publish.js';
import { legalWork } from '../../../src/mc/legal-runner.js';
import { answerTranslationCall, askModel } from '../../../src/mc/legal-session.js';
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
const CHECKS = Object.fromEntries(['terminology', 'writing', 'commitments', 'providers', 'outside', 'reader', 'true', 'covered', 'needed', 'benefit', 'summary'].map((key) => [key, { ok: true }]));
const objection = (extra = {}) => ({ unit: 'body', about: 'the second sentence', misled: 'that nothing is stored', find: 'Nothing is stored.', replace: 'The titles are stored.', returns: null,
  summary_sv: 'Meningen om lagring vilseleder.', means_sv: 'Användaren tror att inget sparas.', recommendation_sv: 'Säg att det sparas.', ...extra });

/** The fixed answers: `say(before, text)` answers a reading, given how often it was asked before. */
function fixed(say = () => ({})) {
  const tools = {
    readings: 0,
    context: () => ({ dir: null, privacy: { use: 'Memoro processes <b>calendar data</b> you connect.' }, terms: {}, positions: [] }),
    ask: async () => {
      const before = tools.readings;
      tools.readings += 1;
      return { answer: { checks: CHECKS, facts: [{ id: 'F1', holds: true }], covered: [{ id: 'C1', holds: true }], positions: [], objections: [], beside: [], ...say(before) }, tool: 'fixed', model: 'fixed', other: true };
    },
    translate: async ({ units }) => ({ status: 'model-clean', translationModel: 'fixed',
      translations: { 'sv-SE': Object.fromEntries(units.map((one) => [one.id, `sv: ${one.en}`])), 'da-DK': Object.fromEntries(units.map((one) => [one.id, `da: ${one.en}`])) } }),
  };
  return tools;
}

/** One `mc legal` call; `file` is what `--file -` reads. */
async function mc(argv, env, { file = NEED, ...deps } = {}) {
  let out = '';
  let err = '';
  const code = await run(argv, { stopped: false, env, cwd: env.MC_WORK_ROOT, now: () => NOW, readStdin: () => (typeof file === 'string' ? file : JSON.stringify(file)),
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
        assert.deepEqual(legalWork({ stopped: false, repos: ['memoro'], env: a.env, now: later(48)() }), [], argv?.[0] ?? 'need');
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

  it('applies a taken edit as the reading wrote it, shows Martin a declined one, and passes over nothing found untrue', async () => {
    const a = home();
    try {
      await mc(['need', '--file', '-'], a.env);
      const asked = [];
      const tools = fixed(() => ({
        // The Swedish account Martin reads is read too, and a fault in it is kept beside the other objections.
        checks: { ...CHECKS, summary: { ok: false, why: 'the account says nothing is stored' } },
        facts: [{ id: 'F1', holds: false, why: 'attendees are read too' }],
        objections: [objection(), objection({ misled: '', about: 'the tone', find: '', replace: '' }), objection({ misled: '', requirement: 'the writing standard', about: 'the first sentence', find: 'Memoro', replace: 'memoro me' })],
        beside: ['one', 'two', 'three', 'four'],
      }));
      const ask = tools.ask;
      tools.ask = async (call) => { asked.push(call.prompt.text); return ask(call); };
      await mc(['write', CASE, '--file', '-'], a.env, { file: TEXT, tools });
      const read = await mc(['read', CASE], a.env, { tools });
      assert.match(asked[0], /## The Swedish account Martin reads\n\n\{\s*"what the user gets": "Möten syns\.",\s*"what happens to the data": "Rubriker läses\."/u);
      assert.match(read.out, /O1 {2}body: misleads — that nothing is stored\n {4}about: the second sentence\n {4}edit: “Nothing is stored\.” → “The titles are stored\.”/u);
      const found = readCase(a.env, CASE);
      assert.deepEqual(found.objections.map((one) => [one.id, one.unit, one.status]), [['O1', 'body', 'open'], ['O2', 'body', 'struck'], ['O3', 'body', 'open'], ['O4', 'summary', 'open'], ['O5', 'fact:F1', 'open']]);
      // What a reading saw beside the text is kept as three lines at most and opens nothing.
      assert.deepEqual([found.reading.beside, listCases(a.env).map((one) => one.name)], [['one', 'two', 'three'], [CASE]]);

      assert.match((await mc(['translate', CASE], a.env, { tools })).err, /4 unanswered objections \(O1, O3, O4, O5\)/u);
      const declined = await mc(['answer', CASE, '--file', '-'], a.env, { file: [{ objection: 'O1', taken: true }, { objection: 'O3', taken: false, reason: 'Memoro is the company and acts here.' }, { objection: 'O4', taken: false, reason: 'no' }, { objection: 'O5', taken: false, reason: 'no' }] });
      assert.match(declined.err, /O4 is about summary — correct the Swedish account and write the text again; it cannot be declined/u);
      assert.match(declined.err, /O5 is about fact:F1 — correct the ground and write the text again; it cannot be declined/u);
      assert.equal(readCase(a.env, CASE).text.units[0].en, TEXT.units[0].en, 'a refused answer changes nothing');

      // The fact is corrected by writing again; the reading is then asked once more, and its edit is taken.
      const mended = { ...TEXT, facts: [{ ...TEXT.facts[0], statement: 'Event titles and attendees are read.' }] };
      assert.equal((await mc(['write', CASE, '--file', '-'], a.env, { file: mended, tools })).code, 0);
      tools.ask = async () => ({ answer: { checks: CHECKS, facts: [{ id: 'F1', holds: true }], covered: [{ id: 'C1', holds: true }], positions: [], objections: [objection({ returns: 'O1' }), objection({ misled: '', requirement: 'the writing standard', find: 'Memoro', replace: 'memoro me' })] }, tool: 'fixed', model: 'fixed', other: false });
      await mc(['read', CASE], a.env, { tools });
      assert.equal((await mc(['page', CASE], a.env)).code, 2, 'no page before the text is translated');
      assert.equal((await mc(['answer', CASE, '--file', '-'], a.env, { file: [{ objection: 'O6', taken: true }, { objection: 'O7', taken: false, reason: 'Memoro is the company and acts here.' }] })).code, 0);
      assert.equal(readCase(a.env, CASE).text.units[0].en, 'Memoro reads your event titles. The titles are stored.');
      assert.equal((await mc(['translate', CASE], a.env, { tools })).code, 0);
      const page = (await mc(['page', CASE], a.env)).out;
      assert.match(page, /\*\*Engelska \(original\)\*\*\n\n> Memoro reads your event titles\. The titles are stored\.\n\n\*\*Svenska\*\*\n\n> sv: Memoro reads your event titles\. The titles are stored\./u);
      assert.match(page, /## Invändningar som står kvar\n\n- Meningen om lagring vilseleder\. Användaren tror att inget sparas\.\n {2}Skrivbordet tog inte in den: Memoro is the company and acts here\./u);
      assert.match(page, /Läst av fixed fixed \(samma verktyg som skrev den, i en egen session\)/u);
      await approveIt(a.env);
      assert.deepEqual(readCase(a.env, CASE).approval.standing.map((one) => [one.id, one.declined_because]), [['O7', 'Memoro is the company and acts here.']]);
    } finally { a.done(); }
  });

  it('gives a round three readings and no fourth, and a new round only on a stated reason', async () => {
    const a = home();
    try {
      await mc(['need', '--file', '-'], a.env);
      const tools = fixed(() => ({ objections: [objection({ find: '', replace: '' })] }));
      for (let reading = 1; reading <= 3; reading += 1) {
        assert.equal((await mc(['write', CASE, '--file', '-'], a.env, { file: TEXT, tools })).code, 0, `write ${reading}`);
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
      assert.deepEqual(legalWork({ stopped: false, repos: ['memoro'], env, now: NOW }), []);
      assert.deepEqual(legalWork({ stopped: false, repos: ['memoro'], env, now: later(1)() }).map((one) => one.legalCase), [CASE]);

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

  it('stores no receipt for a build that contradicts an approved statement, and one for a build that holds, read by another tool while one can run', async () => {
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
    const answer = (dir) => {
      const holds = !readFileSync(join(dir, 'src/calendar.js'), 'utf8').includes('attendees');
      const said = JSON.stringify({ statements: [{ id: 'F1', holds, files: ['src/calendar.js'], why: holds ? 'reads titles' : 'it reads attendees too' }, { id: 'F2', holds: true, files: ['src/calendar.js'] }] });
      return [{ type: 'result', subtype: 'success', result: said, session_id: 's' }, { type: 'item.completed', item: { type: 'agent_message', text: said } }, { type: 'turn.completed', usage: {} }];
    };
    // Which tools can be launched; the choice between them is the real one's first live candidate.
    let live = ['claude', 'codex'];
    const ids = { claude: 'claude-code', codex: 'codex' };
    const reading = (call) => askModel({ ...call, env: a.env, deps: {
      catalog: { review: [{ tool: 'claude', model: 'opus', effort: 'medium' }, { tool: 'codex', model: 'sol', effort: 'medium' }] }, capacity: {},
      choose: ({ cls, catalog }) => ({ ok: true, candidate: catalog[cls][0], billing: 'plan' }),
      launch: (tool) => (live.includes(tool) ? { ok: true, id: ids[tool], shortName: tool, adapter: getAdapter(ids[tool]), spec: { bin: '/fixed' } } : { ok: false, hint: `${tool} is spent` }),
      billingRoute: () => ({ billing: 'plan' }), logRun: () => {},
      session: async ({ env }) => ({ status: 0, stderr: '', stdout: answer(call.prompt.dir).filter((one) => (env.MC_TOOL === 'claude') === (one.type === 'result')).map((one) => JSON.stringify(one)).join('\n') }),
    } });
    const check = () => mc(['check', CASE], { ...a.env, MC_HEADLESS: '1', MC_TOOL: 'claude', MC_MODEL: 'opus' }, { cwd: memoro.dir, reading });
    try {
      const unbuilt = [{ id: 'F1', statement: 'Only event titles are read.', built: false, files: [] }, { id: 'F2', statement: 'Nothing is written back.', built: false, files: [] }];
      await ready(a.env, { text: { ...TEXT, facts: unbuilt }, tools: fixed(() => ({ facts: [{ id: 'F1', holds: true }, { id: 'F2', holds: true }] })) });
      await approveIt(a.env);
      mkdirSync(join(memoro.dir, 'docs/legal/approvals'), { recursive: true });
      mkdirSync(join(memoro.dir, 'scripts'));
      mkdirSync(join(memoro.dir, 'src'));
      // memoro's gate is memoro's; here it only marks the register it was asked to move.
      writeFileSync(join(memoro.dir, 'scripts/legal-publication-gate.mjs'), "import { appendFileSync } from 'node:fs';\nappendFileSync('docs/legal/register.json', `${process.argv.slice(2).join(' ')}\\n`);\n");
      writeFileSync(register, '');
      writeFileSync(join(memoro.dir, 'docs/legal/approvals/calendar-connect.md'), approvalRecord(CASE, readCase(a.env, CASE).approval));
      build('export const read = (event) => [event.title, event.attendees];\n');

      const refused = await check();
      assert.equal(refused.code, 1);
      assert.match(refused.err, /F1 does not hold: Only event titles are read\. \(it reads attendees too\)/u);
      assert.deepEqual([existsSync(receipt), readFileSync(register, 'utf8')], [false, '']);

      build('export const read = (event) => event.title;\n');
      const passed = await check();
      assert.equal(passed.code, 0, passed.err);
      const stored = JSON.parse(readFileSync(receipt, 'utf8'));
      const hash = createHash('sha256').update(readFileSync(join(memoro.dir, 'src/calendar.js'))).digest('hex');
      assert.deepEqual([stored.approval, stored.statements.map((one) => [one.id, one.files['src/calendar.js']])],
        [readCase(a.env, CASE).approval.id, [['F1', hash], ['F2', hash]]]);
      assert.equal(readFileSync(register, 'utf8'), '--adopt calendar-connect\n');
      assert.deepEqual(stored.by, { tool: 'codex', model: 'sol', other: true });

      git(memoro.dir, 'add -A');
      git(memoro.dir, 'commit -q -m receipt');
      live = ['claude'];
      const alone = await check();
      assert.equal(alone.code, 0, alone.err);
      assert.match(alone.out, /read by claude opus, the same tool as this session: no other could run/u);
      assert.deepEqual(JSON.parse(readFileSync(receipt, 'utf8')).by, { tool: 'claude', model: 'opus', other: false });
    } finally { memoro.cleanup(); a.done(); }
  });

  it('runs no verb and takes no case while mc legal is stopped', async () => {
    const said = [];
    const stop = () => { throw new Error('nothing is started'); };
    for (const argv of [[], ['need'], ['check', CASE], ['write', CASE], ['read', CASE], ['translate', CASE], ['approve', CASE]]) {
      assert.equal(await run(argv, { env: {}, stdout: { write: stop }, stderr: { write: (text) => said.push(text) }, readStdin: stop, publish: stop }), 2);
    }
    assert.equal(said.length, 7);
    assert.ok(said.every((text) => text.includes('mc legal is stopped')));
    assert.deepEqual(legalWork({ repos: ['memoro'], env: {}, now: NOW }), []);
  });

  it('answers each translation call with a session on the plan of the tool the call names', async () => {
    const asked = [];
    const ask = async (call) => { asked.push(call); return { answer: { translations: [] }, tool: call.only, model: 'fixed' }; };
    const call = { system: 'Translate into sv-SE.', user: 'Connect', schema: { schema: { type: 'object' } } };
    for (const provider of ['openai', 'anthropic']) {
      assert.deepEqual(await answerTranslationCall({ ...call, provider }, { name: CASE, env: {}, deps: { ask } }), { data: { translations: [] }, meta: { id: null, model: 'fixed', usage: null } });
    }
    assert.deepEqual(asked.map((one) => one.only), ['codex', 'claude']);
    assert.match(asked[0].prompt.text, /^Translate into sv-SE\.\n\nConnect\n/u);
    await assert.rejects(answerTranslationCall({ ...call, provider: 'other' }, { name: CASE, env: {}, deps: { ask } }), /no plan answers/u);
  });

  it('writes, reads, translates and shows an edit of a shown text as that edit', async () => {
    const a = home();
    const memoro = makeTempRepo({ name: 'memoro' });
    try {
      const policy = { 'en-US': 'We keep titles. Calls are live. We delete on request.', 'sv-SE': 'Vi sparar rubriker. Samtal är direkta. Vi raderar på begäran.', 'da-DK': 'Vi gemmer titler. Opkald er direkte. Vi sletter efter anmodning.' };
      for (const [locale, words] of Object.entries(policy)) {
        mkdirSync(join(memoro.dir, 'public/lang'), { recursive: true });
        writeFileSync(join(memoro.dir, `public/lang/${locale}.json`), JSON.stringify({ policy: { keep: words } }));
      }
      const tools = fixed();
      tools.context = () => ({ dir: memoro.dir, privacy: { use: 'Memoro processes calendar data you connect.' }, terms: {}, positions: [] });
      const asked = [];
      const ask = tools.ask;
      tools.ask = async (call) => { asked.push(call.prompt.text); return ask(call); };
      const text = { ...TEXT, facts: [], removes: [{ key: 'calls.consent', sv: 'Samtycket i samtal' }],
        decided: [{ question: 'May the sentence go?', decision: 'Yes.', words: 'Ja, stryk den.', at: '2026-11-14' }],
        existing: [{ ref: 'keep', key: 'policy.keep' }],
        units: [{ id: 'keep', en: 'We keep titles. We delete on request.', rests_on: ['C1'], replaces: 'keep' }] };
      await mc(['need', '--file', '-'], a.env);
      // A key the app does not have is no existing text.
      const absent = await mc(['write', CASE, '--file', '-'], a.env, { tools, file: { ...text, existing: [{ ref: 'keep', key: 'policy.gone' }] } });
      assert.match(absent.err, /the existing text keep: the app has no text at policy\.gone/u);
      assert.equal((await mc(['write', CASE, '--file', '-'], a.env, { tools, file: text })).code, 0);
      assert.deepEqual(readCase(a.env, CASE).text.existing[0].files['da-DK'], { file: 'public/lang/da-DK.json', key: ['policy', 'keep'], text: policy['da-DK'] });

      // The reader is told what the edit takes out, and what leaves the app.
      const read = await mc(['read', CASE], a.env, { tools });
      assert.match(asked[0], /"taken_out": \[\s*"Calls are live\."\s*\],\s*"put_in": \[\],\s*"sentences_unchanged": 2/u);
      assert.match(asked[0], /calls\.consent/u);
      assert.match(read.out, /keep \(rests on C1\), an edit of keep; 2 sentences unchanged:\n- Calls are live\.\n/u);

      // A translation that rewrites a sentence the English left alone is not taken.
      const translated = (danish) => async () => ({ status: 'model-clean', translationModel: 'fixed', translations: { 'sv-SE': { keep: 'Vi sparar rubriker. Vi raderar på begäran.' }, 'da-DK': { keep: danish } } });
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

      // Martin's page shows the sentence that goes, in both languages, and not the ones that stay.
      const { out } = await mc(['page', CASE], a.env);
      assert.match(out, /Ändring i en text som redan står i appen\. Resten av den, 2 meningar, står kvar som den är\.\n\n\*\*Engelska \(original\)\*\*\n\nFörut:\n\n> Calls are live\.\n\nNu: \(borttaget\)\n\n\*\*Svenska\*\*\n\nFörut:\n\n> Samtal är direkta\.\n\nNu: \(borttaget\)/u);
      assert.doesNotMatch(out, /Vi sparar rubriker/u);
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
        await ready(env, { text: { ...TEXT,
          facts: [{ id: 'F1', statement: 'Only event titles are read.', built, files: built ? ['scripts/legal-publication-gate.mjs'] : [] }],
          units: [{ id: 'body', en: 'Memoro reads your event titles.', rests_on: ['C1', 'F1'], replaces: 'connect' }],
          existing: [{ ref: 'connect', files: { 'en-US': { file: 'public/lang/en-US.json', key: ['connect'], text: 'Old words.' }, 'sv-SE': null, 'da-DK': null } }] } });
        // The case's reading saw no copy of memoro, so the publication asks for the code's answer itself.
        const deps = { queue: () => {}, snapshot: () => ({ dir: memoro.dir }),
          ask: async () => ({ answer: { statements: [{ id: 'F1', holds: true, files: ['scripts/legal-publication-gate.mjs'] }] }, tool: 'fixed', model: 'fixed' }),
          gh: (args) => ({ ok: true, stdout: args[1] === 'list' ? '[]' : 'https://example.invalid/memoro/pull/7\n', stderr: '' }) };
        await approveIt(env, { publish: (name, options) => publishApproval(name, { ...options, deps }) });
        const { approval } = readCase(env, CASE);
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
