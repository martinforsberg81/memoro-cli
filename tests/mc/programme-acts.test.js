/**
 * Desk acts in a programme's record: what the desk does after the build for the End to be met (a production release, a
 * purge, a migration). `mc programs act` declares and closes them, `state ready` asks for them, and neither the
 * runner's archive turn nor `mc programs archive` archives a programme while one is open (Martin, 2026-12-21, after
 * french-levels was archived and its chapter media tidied away before their production release).
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import { listingText, run as programs } from '../../src/mc/commands/programs.js';
import { archiveDue, archiveOnOk } from '../../src/mc/archive-turn.js';
import { renderGoal } from '../../src/mc/goals.js';
import { RECORD_FILE, newRecord, openActs, readRecord, setRecordState, validateRecord, writeRecord } from '../../src/mc/programme-record.js';

const NOW = new Date('2026-12-21T10:20:30.456Z');
const DRAFT = { schema: 'mc-programme', version: 2, horizon: null, end: 'Served in production.', state: 'draft', created: '2026-12-01T10:00:00Z', created_by: 'person' };
const act = (n, extra = {}) => ({ n, text: `Release level ${n} to production`, state: 'open', added: '2026-12-02T10:00:00Z', closed: null, evidence: null, reason: null, ...extra });

function area() {
  const root = mkdtempSync(join(tmpdir(), 'mc-acts-'));
  const home = join(root, 'programs');
  mkdirSync(join(home, 'levels', 'goals'), { recursive: true });
  writeRecord(join(home, 'levels'), newRecord({ end: 'Served in production.', createdBy: 'person', now: NOW, stated: true }));
  writeFileSync(join(home, 'levels', 'README.md'), '# levels\n');
  return { root, home, dir: join(home, 'levels'), env: { MC_WORK_ROOT: root, MC_HOME: join(root, 'mc-home') }, done: () => rmSync(root, { recursive: true, force: true }) };
}

async function call(argv, env, deps = {}) {
  let out = '';
  let err = '';
  const code = await programs(argv, { env, now: NOW, stdout: { write: (text) => { out += text; } }, stderr: { write: (text) => { err += text; } }, ...deps });
  return { code, out, err };
}

const recordOf = (dir) => JSON.parse(readFileSync(join(dir, RECORD_FILE), 'utf8'));

describe('the record validator and desk acts', () => {
  it('takes a record without acts, with none, and with open, done and dropped acts', () => {
    assert.deepEqual(validateRecord(DRAFT), []);
    assert.deepEqual(validateRecord({ ...DRAFT, acts: [] }), []);
    assert.deepEqual(validateRecord({ ...DRAFT, acts: [act(1), act(2, { state: 'done', closed: '2026-12-03T10:00:00Z', evidence: 'releases/fr-a2.md' }), act(3, { state: 'dropped', closed: '2026-12-03T10:00:00Z', reason: 'not needed' })] }), []);
  });

  it('refuses a misnumbered act, a done act without evidence, a dropped act without reason, and done with an open act', () => {
    assert.match(validateRecord({ ...DRAFT, acts: [act(2)] }).join(), /acts\[0\]\.n/u);
    assert.match(validateRecord({ ...DRAFT, acts: [act(1, { state: 'done', closed: '2026-12-03T10:00:00Z' })] }).join(), /acts\[0\]\.evidence/u);
    assert.match(validateRecord({ ...DRAFT, acts: [act(1, { state: 'dropped', closed: '2026-12-03T10:00:00Z' })] }).join(), /acts\[0\]\.reason/u);
    assert.match(validateRecord({ ...DRAFT, acts: 'none' }).join(), /acts: a list/u);
    assert.match(validateRecord({ ...DRAFT, version: 1, state: 'open', acts: [] }).join(), /acts: unknown key/u, 'version 1 records stay as they were');
    assert.match(validateRecord({ ...DRAFT, state: 'done', acts: [act(1)] }).join(), /state: done while desk act 1 is open/u);
  });
});

describe('mc programs act', () => {
  it('adds, lists, closes with evidence and drops with a reason; the list and show name them', async () => {
    const a = area();
    try {
      const martin = { ...a.env, MC_ROLE: 'martin' };
      assert.deepEqual(await call(['act', 'levels'], a.env), { code: 0, out: 'levels: no desk act declared — mc programs act levels add --text "…" declares one\n', err: '' });
      const first = await call(['act', 'levels', 'add', '--text', 'Release French A1 to production'], martin);
      assert.deepEqual([first.code, first.out], [0, '1\n']);
      assert.equal((await call(['act', 'levels', 'add', '--text', 'Release French A2 to production'], a.env)).out, '2\n', 'a person may');
      assert.deepEqual(recordOf(a.dir).acts.map(({ n, state, added }) => [n, state, added]), [[1, 'open', '2026-12-21T10:20:30Z'], [2, 'open', '2026-12-21T10:20:30Z']]);
      assert.match((await call(['act', 'levels'], a.env)).out, /1\. open {4}Release French A1 to production\n {2}2\. open {4}Release French A2/u);
      const done = await call(['act', 'levels', 'done', '1', '--evidence', 'evidence/release-a1.md'], martin);
      assert.deepEqual([done.code, done.out], [0, 'mc: levels · desk act 1 done\n']);
      assert.equal((await call(['act', 'levels', 'done', '1', '--evidence', 'again'], martin)).err, 'mc: levels desk act 1 is done already\n');
      assert.equal((await call(['act', 'levels', 'drop', '7', '--reason', 'x'], martin)).err, 'mc: levels has no desk act 7 — mc programs act levels lists them\n');
      const show = await call(['show', 'levels'], a.env);
      assert.match(show.out, /desk acts:\n {2}1\. done {4}Release French A1 to production — evidence: evidence\/release-a1\.md\n {2}2\. open/u);
      const line = listingText({ active: 0, dormant: 1, programmes: [{ name: 'levels', state: 'dormant', priority: 0, repos: [], goals: 0, statuses: {}, record: { state: 'ready', horizon: null, acts: recordOf(a.dir).acts } }] });
      assert.match(line, /record ready · no horizon · acts open 1\n/u);
      assert.equal((await call(['act', 'levels', 'drop', '2', '--reason', 'A2 waits for the next term'], martin)).code, 0);
      const closed = recordOf(a.dir).acts[1];
      assert.deepEqual([closed.state, closed.reason, closed.closed, closed.evidence], ['dropped', 'A2 waits for the next term', '2026-12-21T10:20:30Z', null]);
      assert.equal(openActs(recordOf(a.dir)).length, 0);
    } finally { a.done(); }
  });

  it('needs its option, refuses the wrong one, and refuses every caller but a person and interactive Martin', async () => {
    const a = area();
    try {
      for (const argv of [['act', 'levels', 'add'], ['act', 'levels', 'done', '1'], ['act', 'levels', 'drop', '1'], ['act', 'levels', 'done', '--evidence', 'x'],
        ['act', 'levels', 'add', '--text', '  '], ['act', 'levels', 'done', '1', '--reason', 'x'], ['act', 'levels', 'redo', '1'], ['act', 'levels', '--text', 'x']]) {
        const res = await call(argv, a.env);
        assert.equal(res.code, 2, argv.join(' '));
      }
      assert.match((await call(['act', 'levels', 'done', '1'], a.env)).err, /needs --evidence/u);
      assert.match((await call(['act', 'levels', 'drop', '1'], a.env)).err, /needs --reason/u);
      for (const env of [{ MC_ROLE: 'martin', MC_HEADLESS: '1' }, { MC_ROLE: 'manager' }, { MC_GOAL: 'levels/a' }]) {
        const res = await call(['act', 'levels', 'add', '--text', 'Release'], { ...a.env, ...env });
        assert.equal(res.code, 2, JSON.stringify(env));
        assert.match(res.err, /declare or close a desk act/u);
      }
      assert.equal(recordOf(a.dir).acts, undefined, 'nothing was written');
      assert.equal((await call(['act', 'levels'], { ...a.env, MC_ROLE: 'manager' })).code, 0, 'anyone may list them');
    } finally { a.done(); }
  });
});

describe('what a desk act waits for', () => {
  const textOf = (dir) => readFileSync(join(dir, RECORD_FILE), 'utf8');
  const conditions = ({ after, days, latest, good }) => JSON.parse(JSON.stringify({ after, days, latest, good }));

  it('stores and prints each condition, two together, the last day and what counts as good', async () => {
    const a = area();
    try {
      const martin = { ...a.env, MC_ROLE: 'martin' };
      const add = (text, ...flags) => call(['act', 'levels', 'add', '--text', text, ...flags], martin);
      for (const [text, ...flags] of [
        ['Release French A1'],
        ['Read chat.personality', '--after', 'deploy', '--days', '2', '--latest', '13d', '--good', 'ten answers each'],
        ['Release French B2', '--after', 'deploy:part-2', '--after', 'act:2'],
        ['Read the marks', '--after', '2026-12-28', '--latest', '2027-01-05'],
        ['Purge', '--days', '1'],
        ['Measure', '--good', 'below 2 %'],
        ['Run again', '--after', 'act:1', '--after', 'act:1', '--after', 'deploy:part-1', '--days', '3'],
      ]) assert.equal((await add(text, ...flags)).code, 0, text);
      assert.deepEqual(recordOf(a.dir).acts.map(conditions), [
        {},
        { after: ['deploy'], days: 2, latest: '13d', good: 'ten answers each' },
        { after: ['deploy:part-2', 'act:2'] },
        { after: ['2026-12-28'], latest: '2027-01-05' },
        { days: 1 },
        { good: 'below 2 %' },
        { after: ['act:1', 'deploy:part-1'], days: 3 },
      ]);
      assert.equal((await call(['act', 'levels'], a.env)).out, [
        'levels: desk acts',
        '  1. open    Release French A1',
        '  2 · open · due 2 days after the deploy, at the latest day 13 — Read chat.personality — good: ten answers each',
        '  3 · open · waits for part 2 to be deployed and act 2 — Release French B2',
        '  4 · open · waits for 2026-12-28, at the latest 2027-01-05 — Read the marks',
        '  5 · open · due 1 day after the build — Purge',
        '  6 · open · waits for the build — Measure — good: below 2 %',
        '  7 · open · due 3 days after act 1 and the deploy of part 1 — Run again',
        '',
      ].join('\n'));
    } finally { a.done(); }
  });

  it('set changes what is given on an open act, keeps the rest, and is refused on a closed one', async () => {
    const a = area();
    try {
      const martin = { ...a.env, MC_ROLE: 'martin' };
      await call(['act', 'levels', 'add', '--text', 'Release French A1'], martin);
      const set = (...flags) => call(['act', 'levels', 'set', '1', ...flags], martin);
      assert.deepEqual(await set('--after', 'deploy', '--days', '2', '--good', 'ten answers'), { code: 0, out: 'mc: levels · desk act 1 set\n', err: '' });
      assert.equal((await set('--latest', '13d')).code, 0);
      assert.deepEqual(conditions(recordOf(a.dir).acts[0]), { after: ['deploy'], days: 2, latest: '13d', good: 'ten answers' });
      assert.equal((await set('--after', 'deploy:part-1', '--days', '0')).code, 0);
      assert.deepEqual(conditions(recordOf(a.dir).acts[0]), { after: ['deploy:part-1'], latest: '13d', good: 'ten answers' });
      assert.equal(recordOf(a.dir).acts[0].text, 'Release French A1');

      await call(['act', 'levels', 'done', '1', '--evidence', 'x', '--outcome', 'holds'], martin);
      const before = textOf(a.dir);
      const closed = await set('--good', 'other');
      assert.deepEqual([closed.code, closed.err], [1, 'mc: levels desk act 1 is done already\n']);
      assert.equal(textOf(a.dir), before);
    } finally { a.done(); }
  });

  it('refuses a cycle, an unknown act, a last day before the due day and a malformed flag, writing nothing', async () => {
    const a = area();
    try {
      const martin = { ...a.env, MC_ROLE: 'martin' };
      await call(['act', 'levels', 'add', '--text', 'One'], martin);
      await call(['act', 'levels', 'add', '--text', 'Two', '--after', 'act:1'], martin);
      await call(['act', 'levels', 'add', '--text', 'Three', '--after', 'act:2', '--days', '2'], martin);
      const before = textOf(a.dir);
      const refusedWith = async (argv, code, err) => {
        const res = await call(['act', 'levels', ...argv], martin);
        assert.equal(res.code, code, `${argv.join(' ')}: ${res.err}`);
        if (typeof err === 'string') assert.equal(res.err, `mc: ${err}\n`);
        else assert.match(res.err, err);
        assert.equal(textOf(a.dir), before, argv.join(' '));
      };
      await refusedWith(['add', '--text', 'Four', '--after', 'act:5'], 1, 'act 4 cannot wait for act 5 — levels has no desk act 5');
      await refusedWith(['set', '3', '--after', 'act:5'], 1, 'act 3 cannot wait for act 5 — levels has no desk act 5');
      await refusedWith(['add', '--text', 'Four', '--after', 'act:4'], 1, 'act 4 cannot wait for itself — name an act that does not wait for it');
      await refusedWith(['set', '2', '--after', 'act:3'], 1, 'act 2 cannot wait for itself through act 3 — name an act that does not wait for it');
      await refusedWith(['set', '1', '--after', 'deploy', '--after', 'act:3'], 1, 'act 1 cannot wait for itself through act 3 — name an act that does not wait for it');
      await refusedWith(['add', '--text', 'Four', '--after', '2026-12-24', '--days', '2', '--latest', '2026-12-24'], 1, 'the last day 2026-12-24 is before the due day 2026-12-26 — give a later --latest');
      // A condition not known to be met is met today (2026-12-21) at the earliest.
      await refusedWith(['add', '--text', 'Four', '--after', 'deploy', '--days', '5', '--latest', '2026-12-25'], 1, 'the last day 2026-12-25 is before the due day 2026-12-26 — give a later --latest');
      await refusedWith(['add', '--text', 'Four', '--latest', '2026-12-20'], 1, 'the last day 2026-12-20 is before the due day 2026-12-21 — give a later --latest');
      await refusedWith(['add', '--text', 'Four', '--days', '3', '--latest', '2d'], 1, 'the last day (day 2) is before the due day (day 3) — give a later --latest');
      await refusedWith(['set', '3', '--latest', '1d'], 1, 'the last day (day 1) is before the due day (day 2) — give a later --latest');
      for (const [flags, err] of [
        [['--after', 'deploy:part-0'], /--after takes deploy/u],
        [['--after', 'the-deploy'], /--after takes deploy/u],
        [['--after', '2026-02-30'], /--after takes deploy/u],
        [['--days', 'two'], /--days takes a whole number of days/u],
        [['--latest', '13'], /--latest takes <n>d or <YYYY-MM-DD>/u],
        [['--good', '  '], /--good needs/u],
        [['--text', 'new text'], /set takes --after, --days, --latest, --good/u],
        [[], /set needs at least one of/u],
      ]) await refusedWith(['set', '3', ...flags], 2, err);
      await refusedWith(['done', '1', '--evidence', 'x', '--after', 'deploy'], 2, /done takes --evidence, --outcome/u);
      await refusedWith(['--days', '2'], 2, /use mc programs act/u);
      for (const env of [{ MC_ROLE: 'martin', MC_HEADLESS: '1' }, { MC_GOAL: 'levels/a' }]) {
        assert.equal((await call(['act', 'levels', 'set', '1', '--days', '2'], { ...a.env, ...env })).code, 2, JSON.stringify(env));
      }
      assert.equal(textOf(a.dir), before);
    } finally { a.done(); }
  });

  it('counts the due day from the day a done act was closed', async () => {
    const a = area();
    try {
      writeFileSync(join(a.dir, RECORD_FILE), JSON.stringify({ ...recordOf(a.dir), acts: [act(1, { state: 'done', closed: '2026-12-03T10:00:00Z', evidence: 'x' })] }));
      const martin = { ...a.env, MC_ROLE: 'martin' };
      const add = (latest) => call(['act', 'levels', 'add', '--text', 'Two', '--after', 'act:1', '--days', '3', '--latest', latest], martin);
      assert.equal((await add('2026-12-05')).err, 'mc: the last day 2026-12-05 is before the due day 2026-12-06 — give a later --latest\n');
      assert.equal((await add('2026-12-06')).code, 0);
    } finally { a.done(); }
  });

  it('reads an act recorded without any of them as before', async () => {
    const a = area();
    try {
      const acts = [act(1), act(2, { state: 'done', closed: '2026-12-03T10:00:00Z', evidence: 'x' }), act(3, { state: 'dropped', closed: '2026-12-03T10:00:00Z', reason: 'y' })];
      writeFileSync(join(a.dir, RECORD_FILE), JSON.stringify({ ...recordOf(a.dir), acts }));
      const before = textOf(a.dir);
      assert.equal((await call(['act', 'levels'], a.env)).out, 'levels: desk acts\n  1. open    Release level 1 to production\n  2. done    Release level 2 to production — evidence: x\n  3. dropped Release level 3 to production — dropped: y\n');
      assert.deepEqual(readRecord(a.dir).record.acts, acts);
      assert.equal(textOf(a.dir), before);
    } finally { a.done(); }
  });
});

describe('a desk act is closed with what was found', () => {
  const textOf = (dir) => readFileSync(join(dir, RECORD_FILE), 'utf8');
  const withActs = (a, acts) => writeFileSync(join(a.dir, RECORD_FILE), JSON.stringify({ ...recordOf(a.dir), acts }));
  const done = (a, n, ...flags) => call(['act', 'levels', 'done', String(n), '--evidence', 'evidence/read.md', ...flags], { ...a.env, MC_ROLE: 'martin' });

  it('asks for the outcome and for what each one needs, and a failed result goes somewhere that exists', async () => {
    const a = area();
    try {
      withActs(a, [act(1, { good: 'No errors.' }), act(2, { good: 'No errors.' }), act(3)]);
      const before = textOf(a.dir);
      const refusedWith = async (flags, code, err) => {
        const res = await done(a, 1, ...flags);
        assert.equal(res.code, code, `${flags.join(' ')}: ${res.err}`);
        assert.match(res.err, err);
        assert.equal(textOf(a.dir), before, flags.join(' '));
      };
      await refusedWith([], 2, /^mc: say what was found — add --outcome holds\|fails\|unclear\n/u);
      await refusedWith(['--outcome', 'fails'], 2, /^mc: a result that fails needs somewhere to go — add --to <proposal or programme>\n/u);
      await refusedWith(['--outcome', 'unclear'], 2, /add --again <YYYY-MM-DD>/u);
      await refusedWith(['--outcome', 'good'], 2, /--outcome takes holds, fails, unclear/u);
      await refusedWith(['--outcome', 'holds', '--to', 'levels'], 2, /--to goes with --outcome fails/u);
      await refusedWith(['--latest', '2027-01-01'], 2, /--again and --latest go with --outcome unclear/u);
      await refusedWith(['--outcome', 'unclear', '--again', 'soon'], 2, /--again takes <YYYY-MM-DD>/u);
      await refusedWith(['--outcome', 'fails', '--to', join(a.root, 'no', 'such.md')], 1, /--to .*such\.md is not a file, and no programme has that name/u);
      await refusedWith(['--outcome', 'fails', '--to', 'nothing'], 1, /no programme has that name/u);
      await refusedWith(['--outcome', 'fails', '--to', join(a.dir, 'README.md')], 1, /is not a proposal/u);

      const proposals = join(a.root, 'areas', 'memoro', 'french', 'proposals');
      mkdirSync(proposals, { recursive: true });
      writeFileSync(join(proposals, 'finding.md'), '# A finding\n');
      assert.equal((await done(a, 1, '--outcome', 'fails', '--to', join(proposals, 'finding.md'))).out, 'mc: levels · desk act 1 done · fails\n');
      assert.equal((await done(a, 2, '--outcome', 'holds')).out, 'mc: levels · desk act 2 done · holds\n');
      assert.equal((await done(a, 3)).out, 'mc: levels · desk act 3 done\n', 'an act without --good needs no outcome');
      const [first, second, third] = readRecord(a.dir).record.acts;
      assert.deepEqual([first.state, first.outcome, first.to.endsWith('/proposals/finding.md')], ['done', 'fails', true]);
      assert.deepEqual([second.outcome, second.to, third.outcome], ['holds', undefined, undefined]);
    } finally { a.done(); }
  });

  it('keeps an unclear act open until a day no later than its last, once', async () => {
    const a = area();
    try {
      withActs(a, [act(1, { after: ['2026-12-20'], latest: '2027-01-04', good: 'No errors.' }), act(2, { after: ['deploy'], latest: '13d' })]);
      const before = textOf(a.dir);
      const unclear = (n, ...flags) => done(a, n, '--outcome', 'unclear', ...flags);
      assert.deepEqual(await unclear(1, '--again', '2027-01-12'), { code: 1, out: '', err: 'mc: 2027-01-12 is after the last day 2027-01-04 — give an earlier day or a new --latest\n' });
      assert.match((await unclear(1, '--again', '2026-12-21')).err, /2026-12-21 is not after today/u);
      assert.match((await unclear(2, '--again', '2027-01-02')).err, /the last day of act 2 \(day 13\) is not known yet — give --latest <YYYY-MM-DD>/u);
      assert.equal(textOf(a.dir), before);

      assert.equal((await unclear(1, '--again', '2027-01-12', '--latest', '2027-01-20')).out, 'mc: levels · desk act 1 open · again 2027-01-12\n');
      const first = readRecord(a.dir).record.acts[0];
      assert.deepEqual([first.state, first.closed, first.evidence, first.latest, first.unclear],
        ['open', null, null, '2027-01-20', { at: '2026-12-21T10:20:30Z', evidence: 'evidence/read.md', again: '2027-01-12' }]);
      assert.match((await call(['act', 'levels'], a.env)).out, /1 · open · again 2027-01-12, at the latest 2027-01-20 — .* — unclear 2026-12-21: evidence\/read\.md/u);
      assert.match((await call(['act', 'levels', 'set', '1', '--latest', '2027-01-11'], { ...a.env, MC_ROLE: 'martin' })).err, /is before the due day 2027-01-12/u);
      assert.deepEqual(await unclear(1, '--again', '2027-01-13'), { code: 1, out: '', err: 'mc: act 1 was unclear once already — close it as holds or fails, or drop it with a reason\n' });

      assert.equal((await call(['act', 'levels', 'set', '1', '--days', '1'], { ...a.env, MC_ROLE: 'martin' })).code, 0);
      assert.deepEqual(readRecord(a.dir).record.acts[0].unclear, { at: '2026-12-21T10:20:30Z', evidence: 'evidence/read.md' }, 'set says anew when it is due');
      assert.match((await unclear(1, '--again', '2027-01-13')).err, /was unclear once already/u);
    } finally { a.done(); }
  });

  it('refuses to drop an act another waits for, and does not archive a programme with a stopped act', async () => {
    const a = area();
    try {
      const martin = { ...a.env, MC_ROLE: 'martin' };
      withActs(a, [act(1), act(2), act(3, { after: ['act:2'] })]);
      const before = textOf(a.dir);
      assert.deepEqual(await call(['act', 'levels', 'drop', '2', '--reason', 'x'], martin), { code: 1, out: '', err: 'mc: act 3 waits for act 2 — change or drop act 3 first\n' });
      assert.equal(textOf(a.dir), before);
      assert.equal((await done(a, 1)).code, 0);
      assert.equal((await done(a, 2, '--outcome', 'fails', '--to', 'levels')).code, 0);
      const res = await call(['archive', 'levels'], martin, { repos: [], release: () => { throw new Error('must not release'); } });
      assert.equal(res.code, 1);
      assert.match(res.err, /levels is not archived — nothing was touched: open desk act 3/u);
      assert.equal((await call(['act', 'levels', 'drop', '3', '--reason', 'x'], martin)).code, 0);
    } finally { a.done(); }
  });

  it('keeps an outcome only where it belongs in the record', () => {
    const closed = { state: 'done', closed: '2026-12-03T10:00:00Z', evidence: 'x' };
    const problems = (extra) => validateRecord({ ...DRAFT, acts: [act(1, extra)] }).join();
    assert.equal(problems({ ...closed, outcome: 'fails', to: 'repair', unclear: { at: '2026-12-02T10:00:00Z', evidence: 'x' } }), '');
    assert.match(problems({ outcome: 'holds' }), /acts\[0\]\.outcome/u);
    assert.match(problems({ ...closed, outcome: 'unclear' }), /acts\[0\]\.outcome/u);
    assert.match(problems({ ...closed, outcome: 'fails' }), /acts\[0\]\.to/u);
    assert.match(problems({ ...closed, outcome: 'holds', to: 'repair' }), /acts\[0\]\.to/u);
    assert.match(problems({ unclear: { at: '2026-12-02T10:00:00Z', again: '2027-01-02' } }), /acts\[0\]\.unclear/u);
  });
});

describe('mc programs state ready asks for the desk acts', () => {
  it('refuses a record that has declared none, and takes one act or --no-acts, which is written as an empty list', async () => {
    const a = area();
    try {
      const martin = { ...a.env, MC_ROLE: 'martin' };
      const refused = await call(['state', 'levels', 'ready'], martin);
      assert.equal(refused.code, 1);
      assert.match(refused.err, /levels has declared no desk act — an order whose End needs a desk act after the build \(a production release, a purge, a migration\) declares it with mc programs act levels add/u);
      assert.equal(recordOf(a.dir).state, 'draft');
      assert.equal((await call(['state', 'levels', 'draft', '--no-acts'], martin)).code, 2, '--no-acts goes with ready');
      assert.equal((await call(['state', 'levels', 'ready', '--no-acts'], martin)).code, 0);
      assert.deepEqual([recordOf(a.dir).state, recordOf(a.dir).acts], ['ready', []]);
      assert.equal((await call(['state', 'levels', 'draft'], martin)).code, 0);
      assert.equal((await call(['state', 'levels', 'ready'], martin)).code, 0, 'an answered question is not asked again');

      const b = area();
      try {
        const desk = { ...b.env, MC_ROLE: 'martin' };
        assert.equal((await call(['act', 'levels', 'add', '--text', 'Release French A1 to production'], desk)).code, 0);
        assert.equal((await call(['state', 'levels', 'ready'], desk)).code, 0, 'a declared act answers it');
        const contradicted = await call(['state', 'levels', 'ready', '--no-acts'], desk);
        assert.equal(contradicted.code, 1);
        assert.match(contradicted.err, /has an open desk act/u);
      } finally { b.done(); }
    } finally { a.done(); }
  });
});

describe('a programme with an open desk act is not archived', () => {
  it('mc programs archive refuses it, naming the acts and the verbs that close them', async () => {
    const a = area();
    try {
      const martin = { ...a.env, MC_ROLE: 'martin' };
      await call(['act', 'levels', 'add', '--text', 'Release French A1 to production'], martin);
      const res = await call(['archive', 'levels'], martin, { repos: [], release: () => { throw new Error('must not release'); } });
      assert.equal(res.code, 1);
      assert.match(res.err, /levels is not archived — nothing was touched: open desk act 1: Release French A1 to production/u);
      assert.match(res.err, /mc programs act levels done <n> --evidence .*mc programs act levels drop <n> --reason/u);
    } finally { a.done(); }
  });

  it('the record is not set done while an act is open', () => {
    const a = area();
    try {
      writeFileSync(join(a.dir, RECORD_FILE), JSON.stringify({ ...recordOf(a.dir), state: 'ready', acts: [act(1)] }));
      const outcome = setRecordState(a.dir, 'done', { root: a.root, lock: (root, fn) => fn() });
      assert.equal(outcome.ok, false);
      assert.match(outcome.problems[0], /levels is not set done — open desk act 1/u);
      assert.equal(readRecord(a.dir).record.state, 'ready');
    } finally { a.done(); }
  });
});

describe('the archive turn waits for open desk acts', () => {
  const HOME = '/p';
  const ROOT = '/w';
  const goalFile = (stage) => renderGoal({ stage, status: 'ready', repos: ['memoro-cli'], title: 'G', goal: ['g'], success_criteria: [{ met: true, criterion: 'x', check: 'y' }] });
  function store(acts) {
    const files = {
      [`${HOME}/prog/PROGRAMME.json`]: JSON.stringify({ ...DRAFT, state: 'ready', ...(acts ? { acts } : {}) }),
      [`${HOME}/prog/goals/.archive/a-goal/GOAL.json`]: goalFile('done'),
    };
    const list = (dir) => [...new Set(Object.keys(files).filter((path) => path.startsWith(`${dir}/`)).map((path) => path.slice(dir.length + 1).split('/')[0]))];
    return { files, read: (path) => files[path] ?? null, list, exists: (path) => path in files || Object.keys(files).some((other) => other.startsWith(`${path}/`)),
      write: (path, text) => { files[path] = text; }, remove: (path) => { delete files[path]; }, writeJson: (path, value) => { files[path] = JSON.stringify(value); }, lock: (root, fn) => fn() };
  }
  const due = (s) => archiveDue({ programme: 'prog', home: HOME, root: ROOT, list: s.list, read: s.read, state: { status: 'none' } });
  const onOk = (s, archive) => archiveOnOk({ programme: 'prog', home: HOME, restrictedDir: '/r/prog', proposalsTarget: () => '/pr', list: s.list, read: s.read,
    write: s.write, remove: s.remove, exists: s.exists, archive, root: ROOT, writeJson: s.writeJson, lock: s.lock });

  it('leaves a programme with an open act in place, the reason said once as its notice', async () => {
    const s = store([act(1, { state: 'done', closed: '2026-12-03T10:00:00Z', evidence: 'x' }), act(2)]);
    const answer = due(s);
    assert.deepEqual([answer.due, answer.reason], [false, 'open desk act 2: Release level 2 to production']);
    assert.match(answer.notice, /prog: not archived — open desk act 2: Release level 2 to production; mc programs act prog done <n>/u);
    let ran = false;
    const result = await onOk(s, async () => { ran = true; return 0; });
    assert.deepEqual(result, { ok: false, stale: true, reason: 'open desk act 2: Release level 2 to production' });
    assert.equal(ran, false, 'the archive never ran');
    assert.equal(JSON.parse(s.files[`${HOME}/prog/PROGRAMME.json`]).state, 'ready');
  });

  it('archives a programme whose acts are done or dropped, or that has none', async () => {
    for (const acts of [undefined, [], [act(1, { state: 'done', closed: '2026-12-03T10:00:00Z', evidence: 'x' }), act(2, { state: 'dropped', closed: '2026-12-03T10:00:00Z', reason: 'y' })]]) {
      const s = store(acts);
      assert.equal(due(s).due, true, JSON.stringify(acts));
      const result = await onOk(s, async () => 0);
      assert.deepEqual(result, { ok: true, destination: `${HOME}/prog` }, JSON.stringify(acts));
      assert.equal(JSON.parse(s.files[`${HOME}/prog/PROGRAMME.json`]).state, 'done');
    }
  });

  it('the fence stops the move when an act is declared while the archive runs', async () => {
    const s = store([]);
    let reason;
    await onOk(s, async ({ fence }) => {
      s.files[`${HOME}/prog/PROGRAMME.json`] = JSON.stringify({ ...JSON.parse(s.files[`${HOME}/prog/PROGRAMME.json`]), acts: [act(1)] });
      reason = fence();
      return 1;
    });
    assert.equal(reason, 'open desk act 1: Release level 1 to production');
  });
});
