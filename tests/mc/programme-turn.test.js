import assert from 'node:assert/strict';
import { test } from 'node:test';
import { itemDirectory } from '../../src/mc/desk-items.js';
import { goalSession, parseGoal, parseLog, phaseOpen, programmeOrder, programsGoals } from '../../src/mc/goals.js';
import { cutParts, cutProblems, cuttable, documentationBrief, goalSlug, goalsNamingNoPart, partBrief, partOfOrder, partsCut, partsNamed, programmeDue, readTurnState, recordTurnFailure, documentParts, partsOrder, turnName, turnStatePath } from '../../src/mc/programme-turn.js';
import { setRecordState } from '../../src/mc/programme-record.js';
import { goalJson, withGoal } from './_helpers/goal-file.js';

/**
 * The cut of a ready order, model-free (docs/technical/mc-run.md, "The cut of a ready order"): what is due, what a
 * part waits for, the goals the cut makes, what a session on one is given, what the state file means, and what the
 * second failure opens. The runner's own seam tests live in run.test.js.
 */

const HOME = '/p';
const ROOT = '/w';
const README_MD = '# prog\n\nRepositories: memoro.\n\n## Parts\n\n### Part 1 — One\n\n### Part 2 — Two\n';
const README_AT = `${HOME}/prog/README.md`;
const BASE = { schema: 'mc-programme', version: 2, horizon: null, end: 'Done when it holds.', state: 'ready', created: '2026-11-14T10:20:30Z', created_by: 'person', phases: { order: 'stated', after: { 2: [1], 3: [2] } } };
const RECORD = JSON.stringify(BASE);
const RECORD_AT = `${HOME}/prog/PROGRAMME.json`;
const recordOf = (changes) => JSON.stringify({ ...BASE, ...changes });
const goalNaming = (...labels) => goalJson({ documents: labels.map((label) => ({ label, path: README_AT })) });
const goalFile = (name, archived = false) => `${HOME}/prog/goals/${archived ? '.archive/' : ''}${name}/GOAL.json`;
const goalAt = (name, text, archived = false) => ({ [goalFile(name, archived)]: text });

/** An in-memory store: `files` by path; `list` of a directory is its entry names. */
function store(files = {}) {
  const read = (path) => files[path] ?? null;
  const list = (dir) => [...new Set(Object.keys(files).filter((path) => path.startsWith(`${dir}/`)).map((path) => path.slice(dir.length + 1).split('/')[0]))];
  return { files, read, list, write: (path, text) => { files[path] = text; }, writeJson: (path, value) => { files[path] = JSON.stringify(value); }, lock: (root, fn) => fn() };
}
const programmeStore = (extra = {}) => store({ [RECORD_AT]: RECORD, [README_AT]: README_MD, ...extra });
const due = (s, options = {}) => programmeDue({ programme: 'prog', home: HOME, list: s.list, read: s.read, state: { status: 'none' }, ...options });
const fail = (s, at, reason = 'the cut could not be made: README.md needs a nonempty Repositories: line') => recordTurnFailure({ root: ROOT, programme: 'prog', reason, log: null, at, read: s.read, write: s.write, writeJson: s.writeJson, lock: s.lock, env: { MC_WORK_ROOT: ROOT }, itemDirectory });
const stateOf = (s) => JSON.parse(s.files[turnStatePath(ROOT, 'prog')]);

test('the cut: a ready programme is due while its parts are not all cut, whatever goals it holds', () => {
  assert.equal(due(programmeStore()).due, true);
  assert.equal(due(programmeStore({ [`${HOME}/prog/goals/.hold.json`]: '{}' })).due, true);
  for (const [kind, extra] of [['a goal', goalAt('g', '{}')], ['a goal directory with no goal file', { [`${HOME}/prog/goals/g/LOG.md`]: '' }], ['an archived goal', { [`${HOME}/prog/goals/.archive/old/LOG.md`]: '' }]]) {
    assert.equal(due(programmeStore(extra)).due, true, `${kind} does not stop the cut of uncut parts`);
  }
  assert.equal(turnName('prog'), 'programme:prog');
});

test('the cut: an order whose record does not state the order its parts give is not cut and says what the desk does', () => {
  const said = 'prog: its record does not state the order its parts give — the desk sets it ready again';
  for (const [kind, record] of [['a record that states no phases', recordOf({ phases: undefined })], ['a record that states no dependency', recordOf({ phases: { order: 'stated' } })], ['a record stated for the parts and not for the last goal', recordOf({ phases: { order: 'stated', after: { 2: [1] } } })]]) {
    assert.deepEqual(due(programmeStore({ [RECORD_AT]: record })), { due: false, reason: 'its record does not state the order its parts give', notice: said }, kind);
  }
  // A line added to a part since the order was set ready changes what the parts give.
  const parallel = programmeStore({ [README_AT]: README_MD.replace('### Part 2 — Two\n', '### Part 2 — Two\n\nIn parallel with the previous part.\n') });
  assert.deepEqual([due(parallel).due, due(parallel).notice], [false, said]);
  assert.equal(due(programmeStore({ [README_AT]: parallel.files[README_AT], [RECORD_AT]: recordOf({ phases: { order: 'stated', after: { 3: [1, 2] } } }) })).due, true);
  // Every part of such an order that has a goal already goes on: only the cut waits.
  const covered = programmeStore({ [RECORD_AT]: recordOf({ phases: undefined }), ...goalAt('both', goalNaming('Part 1; Part 2')) });
  assert.deepEqual([due(covered).due, due(covered).reason, due(covered).notice], [false, 'its goals are already cut', null]);
});

test('the cut: a draft, a done or dropped record, and one whose goals name all parts are not due', () => {
  const table = [
    ['draft', recordOf({ state: 'draft' }), 'its record reads draft'],
    ['done', recordOf({ state: 'done' }), 'its record reads done'],
    ['dropped', recordOf({ state: 'dropped' }), 'its record reads done'],
  ];
  for (const [kind, record, reason] of table) {
    const answer = due(programmeStore({ [RECORD_AT]: record }));
    assert.deepEqual([answer.due, answer.reason], [false, reason], kind);
  }
  assert.equal(cuttable(BASE), true);
  assert.equal(cuttable({ ...BASE, state: 'draft' }), false);
  assert.equal(cuttable({ ...BASE, state: 'done' }), false);

  const bothCut = programmeStore(goalAt('both', goalNaming('Part 1; Part 2')));
  assert.deepEqual([due(bothCut).due, due(bothCut).reason], [false, 'its goals are already cut']);
});

test('the cut: a ready programme holding a goal that names no part of README.md is written by hand and is not due', () => {
  const byHand = programmeStore({ ...goalAt('one', goalNaming('Part 1')), ...goalAt('plain', goalNaming('The design')) });
  assert.deepEqual([due(byHand).due, due(byHand).reason], [false, 'its goal plain names no part of README.md']);
  assert.deepEqual(goalsNamingNoPart({ home: HOME, programme: 'prog', list: byHand.list, read: byHand.read }), ['plain']);
  const elsewhere = goalJson({ documents: [{ label: 'Part 1', path: `${HOME}/prog/OTHER.md` }] });
  const older = programmeStore({ ...goalAt('a', elsewhere), ...goalAt('b', elsewhere, true) });
  assert.deepEqual([due(older).due, due(older).reason], [false, 'its goals a, b name no part of README.md'], 'goals cut from another document of the programme, live or archived, hold the cut');
  const partial = programmeStore(goalAt('one', goalNaming('Part 1')));
  assert.equal(due(partial).due, true, 'goals that all name README.md parts leave the uncut parts due');
});

test('the cut: no record or README is not due, a horizon that is not open says so, and an open desk item holds the cut', () => {
  const noReadme = programmeStore(); delete noReadme.files[README_AT];
  assert.equal(due(noReadme).reason, 'it has no README.md');
  assert.equal(due(store({ [README_AT]: '#' })).reason, 'no record');
  assert.equal(due(store({ [RECORD_AT]: '{ x', [README_AT]: '#' })).reason, 'its record is invalid');
  const withHorizon = () => programmeStore({ [RECORD_AT]: recordOf({ horizon: 'h' }) });
  assert.equal(due(withHorizon(), { horizon: () => ({ state: 'open' }) }).due, true);
  const reached = due(withHorizon(), { horizon: () => ({ state: 'reached' }) });
  assert.deepEqual([reached.due, reached.notice], [false, 'prog: its horizon h reads reached — the programme is not cut while that lasts']);
  assert.match(due(withHorizon()).notice, /is missing or unreadable/u);
  const open = due(programmeStore(), { items: [{ kind: 'programme', reference: 'programme:prog', state: 'for-martin' }] });
  assert.deepEqual([open.due, open.reason], [false, 'a programme desk item is open']);
  assert.equal(due(programmeStore(), { items: [{ kind: 'programme', reference: 'programme:prog', state: 'closed' }, { kind: 'programme', reference: 'programme:other', state: 'prepared' }] }).due, true);
});

test('programme document coverage: part headings come from the Parts entry, and a goal names a part only by an explicit label on a document that points at README.md', () => {
  assert.deepEqual(documentParts(README_MD), [1, 2]);
  assert.deepEqual(documentParts('## Parts\n\n```\n### Part 9 — Fenced\n```\n\n### Part 3 — Real\n\n## Else\n\n### Part 4 — Outside\n'), [3], 'a fenced example and a heading outside the entry do not count');
  assert.deepEqual(documentParts('### Part 1 — x\n'), [], 'no Parts entry names no part');
  assert.deepEqual([...partsNamed('Part 1; Part 2')], [1, 2]);
  assert.deepEqual([...partsNamed('Parts 1, 2 and 4')], [1, 2, 4]);
  assert.deepEqual([...partsNamed('Parts 1-3')], [1], 'no range is read');
  assert.deepEqual([...partsNamed('The design, section 2 and part-two')], [], 'only an explicit Part n counts');
  assert.deepEqual([...partsNamed(undefined)], []);

  const cover = (goals) => { const s = programmeStore(goals); return [...partsCut({ home: HOME, programme: 'prog', list: s.list, read: s.read })].sort(); };
  assert.deepEqual(cover({}), [], 'no goal names nothing');
  assert.deepEqual(cover(goalAt('one', goalNaming('Part 1'))), [1], 'one goal does not consume a two-part document');
  assert.deepEqual(cover({ ...goalAt('one', goalNaming('Part 1')), ...goalAt('two', goalNaming('Part 2')) }), [1, 2]);
  assert.deepEqual(cover({ ...goalAt('one', goalNaming('Part 1')), ...goalAt('old', goalNaming('Part 2'), true) }), [1, 2], 'an archived goal counts');
  assert.deepEqual(cover({ ...goalAt('one', goalNaming('Part 1')), [`${HOME}/prog/goals/.hold.json`]: '{}' }), [1], 'a dot-entry is no goal');
  const elsewhere = goalJson({ documents: [{ label: 'Part 1', path: `${HOME}/other/README.md` }] });
  assert.deepEqual(cover(goalAt('else', elsewhere)), [], 'a document of another path names nothing');
  assert.deepEqual(cover(goalAt('plain', goalNaming('The design'))), [], 'a label with no Part n names nothing');
  assert.deepEqual(cover(goalAt('bad', '{ x')), [], 'a goal that does not parse names nothing');
  assert.deepEqual(cover(goalAt('shape', JSON.stringify({ ...JSON.parse(goalJson()), documents: 'Part 1' }))), [], 'a goal that does not validate names nothing');
});

test('programme document coverage: cutProblems names what keeps the document uncut', () => {
  const both = goalAt('a', goalNaming('Part 1; Part 2'));
  const problems = (s) => cutProblems({ home: HOME, programme: 'prog', list: s.list, read: s.read });
  assert.deepEqual(problems(programmeStore(both)), []);
  assert.equal(due(programmeStore(both)).due, false, 'a cut programme is not due again');
  assert.deepEqual(problems(programmeStore(goalAt('a', goalNaming('Part 1')))), ['no goal names part 2']);
  assert.deepEqual(problems(programmeStore()), ['no goal names parts 1, 2']);
  const missing = programmeStore(both); delete missing.files[README_AT];
  assert.deepEqual(problems(missing), ['README.md is missing']);
  assert.deepEqual(problems(programmeStore({ ...both, [README_AT]: '# nothing' })), ['README.md names no part']);
});

const THREE = [
  '# prog — three parts',
  '',
  'Repositories: memoro, memoro-cli.',
  '',
  '## Why',
  '',
  'Because.',
  '',
  '## Parts',
  '',
  '### Part 1 — A part is a goal',
  '',
  'Closes: the rewriting.',
  '',
  '```',
  '### Part 9 — Fenced',
  'In parallel with the previous part.',
  '```',
  '',
  '### Part 2 — The build session reads, decides & hands over',
  '',
  'Closes: the stops.',
  '',
  '### Part 3 — Åter i mål',
  '',
  '  in parallel with the previous part  ',
  '',
  '## Order',
  '',
  'In sequence.',
  '',
].join('\n');
const KNOWN = [{ repo: 'memoro', path: '/r/memoro' }, { repo: 'memoro-cli', path: '/r/memoro-cli' }];
const repositories = (text) => {
  const words = /^Repositories: (.+?)\.?$/mu.exec(text)?.[1].split(/[\s,]+/u) ?? [];
  return words.length ? { repos: words.map((repo) => KNOWN.find((one) => one.repo === repo)) } : { error: 'README.md needs a nonempty Repositories: line' };
};
const cut = (s) => cutParts({ programme: 'prog', home: HOME, list: s.list, read: s.read, write: s.write, repositories, now: new Date('2026-11-21T16:00:30.000Z') });
const goalOf = (s, name) => parseGoal(s.files[goalFile(name)]);

test('what a part waits for: the part before it, or with the line "In parallel with the previous part." what that part waits for; the last goal waits for the last group', () => {
  const order = (...lines) => `## Parts\n\n${lines.map((line, at) => `### Part ${at + 1} — P${at + 1}\n\n${line}\n`).join('\n')}`;
  const LINE = 'In parallel with the previous part.';
  assert.deepEqual(partsOrder(order('Closes: a.', 'Closes: b.', LINE, 'Closes: d.')), { after: { 2: [1], 3: [1], 4: [2, 3], 5: [4] } }, 'a parallel part joins the group of the part before it, the next part waits for the whole group, and phase 5 is the documentation goal\'s');
  assert.deepEqual(partsOrder(README_MD), { after: { 2: [1], 3: [2] } }, 'no line: each part waits for the part before it');
  assert.deepEqual(partsOrder(order(LINE, LINE, LINE)), { after: { 4: [1, 2, 3] } }, 'the first part waits for nothing even with the line, and parts beside it wait for nothing');
  assert.deepEqual(partsOrder(THREE), { after: { 2: [1], 3: [1], 4: [2, 3] } }, 'surrounding spaces, letter case and a missing full stop are read; a fenced example is no line');
  assert.deepEqual(partsOrder(order('Closes: a.', `Runs ${LINE}`, 'Closes: in parallel with the previous part, mostly.')), { after: { 2: [1], 3: [2], 4: [3] } }, 'the line is a line of its own: the words inside another sentence are not it');
  assert.deepEqual(partsOrder('## Parts\n\n### Part 1 — One\n'), { after: { 2: [1] } });
  assert.equal(partsOrder('# no parts\n'), null, 'a document with no part gives no order');
});

// Fault it guards: a part's wait on another programme is not written by ready, so the runner admits it at once.
test('a part that waits for another programme: the line "Waits for `<programme>`[ part(s) <n>…]." gives the record\'s outside, a fenced one does not', () => {
  const order = (...lines) => `## Parts\n\n${lines.map((line, at) => `### Part ${at + 1} — P${at + 1}\n\n${line}\n`).join('\n')}`;
  assert.deepEqual(partsOrder(order('Closes: a.', 'Waits for `photos-surface`.\n  waits for `curated-photos` parts 5, 4 and 6  ')),
    { after: { 2: [1], 3: [2] }, outside: { 2: ['curated-photos#4', 'curated-photos#5', 'curated-photos#6', 'photos-surface'] } });
  assert.deepEqual(partsOrder(order('Waits for `other` part 2.', 'Closes: b.')), { after: { 2: [1], 3: [2] }, outside: { 1: ['other#2'] } }, 'a first part may wait outside');
  assert.deepEqual(partsOrder(order('Closes: a.', '```\nWaits for `other`.\n```\nIt waits for `other` later.')), { after: { 2: [1], 3: [2] } }, 'a fenced example and words inside a sentence are no line');
});

// Order mc-parts-are-goals, Part 3. Fault replayed: `cutParts` made to cut without the last goal (its block removed):
// the four goals asserted here are then three, and the first assertion on `cut(s)` fails.
test('the cut: one goal per part with none and one more, last, for the documentation; each in build · ready, named, holding its mark and no text of its own', () => {
  const s = store({ [README_AT]: THREE, [`${HOME}/other/goals/a-part-is-a-goal/LOG.md`]: '' });
  assert.deepEqual(cut(s), [{ name: 'a-part-is-a-goal-2', part: 1 }, { name: 'the-build-session-reads-decides-hands-over', part: 2 }, { name: 'ater-i-mal', part: 3 }, { name: 'prog-documentation', documentation: true }]);
  const two = goalOf(s, 'the-build-session-reads-decides-hands-over');
  assert.deepEqual([two.version, two.stage, two.status, two.phase, two.part, two.title, two.repos, two.created],
    [2, 'build', 'ready', 2, 2, 'The build session reads, decides & hands over', ['memoro', 'memoro-cli'], '2026-11-21T16:00:30Z']);
  assert.deepEqual(two.documents, [{ label: 'Part 2', path: README_AT }], 'it names its part by the document, as every goal cut from an order does');
  assert.deepEqual([two.success_criteria, two.outcome, two.change, two.obligations, two.prs], [[], [], [], [], []], 'no authored text');
  assert.equal('documentation' in two, false);
  const [entry, ...more] = parseLog(s.files[`${HOME}/prog/goals/ater-i-mal/LOG.md`]);
  assert.deepEqual([more.length, entry.tool, entry.stage, entry.status, entry.done, entry.at], [0, 'runner', 'build', 'ready', 'cut from Part 3 of README.md', '2026-11-21T16:00Z']);
  // The last goal: in the phase after the highest part, marked `documentation` and no part.
  const last = goalOf(s, 'prog-documentation');
  assert.deepEqual([last.version, last.stage, last.status, last.phase, last.part, last.documentation, last.title, last.repos, last.success_criteria],
    [2, 'build', 'ready', 4, undefined, true, 'Documentation', ['memoro', 'memoro-cli'], []]);
  assert.deepEqual(Object.keys(JSON.parse(s.files[goalFile('prog-documentation')])).slice(4, 7), ['phase', 'documentation', 'repos'], 'the mark is written after the phase');
  assert.deepEqual(parseLog(s.files[`${HOME}/prog/goals/prog-documentation/LOG.md`]).map((one) => [one.tool, one.stage, one.status, one.done]), [['runner', 'build', 'ready', 'cut as the last goal of README.md']]);
  assert.deepEqual([...partsCut({ home: HOME, programme: 'prog', list: s.list, read: s.read })].sort(), [1, 2, 3]);
  assert.deepEqual(goalsNamingNoPart({ home: HOME, programme: 'prog', list: s.list, read: s.read }), [], 'the last goal is cut from the order: the programme is not one written by hand');
  assert.deepEqual(cut(s), [], 'a second cut makes nothing');

  // A part whose goal exists, landed and archived too, gets no second goal, however the part reads now; nor does the last goal.
  const partial = store({ [README_AT]: THREE.replace('Closes: the rewriting.', 'Closes: something else entirely.'),
    ...goalAt('landed', goalJson({ stage: 'done', documents: [{ label: 'Part 1', path: README_AT }] }), true),
    ...goalAt('prog-documentation', s.files[goalFile('prog-documentation')], true) });
  assert.deepEqual(cut(partial), [{ name: 'the-build-session-reads-decides-hands-over', part: 2 }, { name: 'ater-i-mal', part: 3 }]);
  // Its name is made unique as the others are.
  const takenName = store({ [README_AT]: README_MD, [`${HOME}/other/goals/prog-documentation/LOG.md`]: '' });
  assert.deepEqual(cut(takenName).map((goal) => goal.name), ['one', 'two', 'prog-documentation-2']);

  assert.equal(goalSlug('—', 4), 'part-4', 'a heading with no letter or digit');
  assert.equal(goalSlug('One', 1, new Set(['one', 'one-2'])), 'one-3');
  assert.match(goalSlug('x'.repeat(90), 1), /^x{56}$/u);
  assert.throws(() => cut(store({ [README_AT]: THREE.replace('Repositories: memoro, memoro-cli.', '') })), /README\.md needs a nonempty Repositories: line/u, 'no repository to read: the cut cannot be made');
  assert.throws(() => cut(store({})), /README\.md is missing/u);
});

// Order cut-and-goal-names, Part 2. Fault replayed: on the code before it the cut read only the live goals of every
// programme and its own archived ones, and named these parts `documentation` and `fix`.
test('the cut names a part free of every goal that has used the name: another programme\'s archived goal and an archived programme\'s goals, with the archive time suffix off', () => {
  const home = '/w/programs';
  const readme = `${home}/prog/README.md`;
  const s = store({
    [readme]: '# prog\n\nRepositories: memoro.\n\n## Parts\n\n### Part 1 — Documentation\n\n### Part 2 — Fix\n',
    [`${home}/other/goals/.archive/documentation/LOG.md`]: '',
    '/w/archive/programs/old/goals/.archive/fix-20261124T2104/LOG.md': '',
  });
  const made = cutParts({ programme: 'prog', home, list: s.list, read: s.read, write: s.write, repositories, now: new Date('2026-11-25T06:00:00.000Z') });
  assert.deepEqual(made, [{ name: 'documentation-2', part: 1 }, { name: 'fix-2', part: 2 }, { name: 'prog-documentation', documentation: true }]);
  assert.deepEqual(parseLog(s.files[`${home}/prog/goals/fix-2/LOG.md`]).map((one) => one.done), ['cut from Part 2 of README.md'], 'the cut writes its entry as before');
});

test('the cut of a three-part order makes four goals, and the fourth starts only when the three are done', () => {
  // The record as `mc programs state prog ready` writes it: Part 3 runs in parallel with Part 2, and the last goal waits for both.
  const s = store({ [README_AT]: THREE, [RECORD_AT]: recordOf({ phases: { order: 'stated', after: partsOrder(THREE).after } }) });
  assert.deepEqual(cut(s).map((goal) => goal.name), ['a-part-is-a-goal', 'the-build-session-reads-decides-hands-over', 'ater-i-mal', 'prog-documentation']);
  /** The goals the runner may start a build on now: unfinished, with a session to start, in an open phase. */
  const startable = () => {
    const goals = programsGoals({ home: HOME, list: s.list, read: s.read });
    const order = programmeOrder('prog', { home: HOME, read: s.read });
    return goals.filter((goal) => goalSession(goal) === 'build' && phaseOpen(goal, goals, order)).map((goal) => goal.goal).sort();
  };
  const done = (name) => { s.files[goalFile(name)] = withGoal(s.files[goalFile(name)], { stage: 'done' }); };
  assert.deepEqual(startable(), ['a-part-is-a-goal']);
  done('a-part-is-a-goal');
  assert.deepEqual(startable(), ['ater-i-mal', 'the-build-session-reads-decides-hands-over'], 'Parts 2 and 3 side by side, and not the last goal');
  done('the-build-session-reads-decides-hands-over');
  assert.deepEqual(startable(), ['ater-i-mal'], 'one part of the last group is still to finish');
  done('ater-i-mal');
  assert.deepEqual(startable(), ['prog-documentation'], 'every part done: the last goal starts, with no criterion');
});

test('the cut: a programme is already cut only when every part has a goal and it has its last goal; a programme whose goals are all of the old form gets none', () => {
  const s = programmeStore();
  cut(s);
  assert.deepEqual([due(s).due, due(s).reason], [false, 'its goals are already cut']);
  // The last goal gone (cut without it, or its directory removed): the programme is due again, and the cut adds it alone.
  const without = programmeStore(Object.fromEntries(Object.entries(s.files).filter(([path]) => !path.includes('/prog-documentation/'))));
  assert.equal(due(without).due, true);
  assert.deepEqual(cut(without), [{ name: 'prog-documentation', documentation: true }]);
  assert.deepEqual([due(without).due, due(without).reason], [false, 'its goals are already cut']);
  // Archived, it still counts.
  const archived = programmeStore({ ...goalAt('both', goalNaming('Part 1; Part 2')), ...goalAt('one', s.files[goalFile('one')], true), ...goalAt('prog-documentation', s.files[goalFile('prog-documentation')], true) });
  assert.deepEqual([due(archived).due, due(archived).reason], [false, 'its goals are already cut']);
  // A goal of the old form beside a part's goal: the programme is cut by code, so it owes its last goal.
  const mixed = programmeStore({ ...goalAt('first', goalNaming('Part 1')), ...goalAt('two', s.files[goalFile('two')]) });
  assert.equal(due(mixed).due, true);
  assert.deepEqual(cut(mixed), [{ name: 'prog-documentation', documentation: true }]);
  // Every part named by goals of the old form and none cut by code: built by today's rules to its end.
  const old = programmeStore(goalAt('both', goalNaming('Part 1; Part 2')));
  assert.deepEqual([due(old).due, due(old).reason], [false, 'its goals are already cut']);
});

// Order goal-routes, Part 2. Fault replayed: on the code before it, a dropped goal counts as cut whenever it was
// dropped, so the revised order is "already cut" and the first assertion (`due(...).due`) is false.
test('a revised order: a goal dropped in or before the minute the order was set ready no longer counts, and the cut makes it a new goal under a free name', () => {
  const logOf = (name, archived = false) => `${HOME}/prog/goals/${archived ? '.archive/' : ''}${name}/LOG.md`;
  const dropEntry = (at) => `\n\n## ${at} · claude · dropped · ready · by martin\n\nDone: dropped: the order changed\n`;
  /** The goals the first cut makes, with `drop` (name → minute) dropped and archived, under a record set ready at `readyAt`. */
  const revised = ({ readyAt, drop = {}, done = {} }) => {
    const first = programmeStore();
    cut(first);
    const files = { [README_AT]: README_MD, [RECORD_AT]: readyAt === undefined ? RECORD : recordOf({ ready_at: readyAt }) };
    for (const name of ['one', 'two', 'prog-documentation']) {
      const archived = name in drop || name in done;
      const stage = name in drop ? 'dropped' : name in done ? 'done' : null;
      const goal = first.files[goalFile(name)];
      files[goalFile(name, archived)] = stage ? withGoal(goal, { stage }) : goal;
      files[logOf(name, archived)] = first.files[logOf(name)] + (name in drop ? dropEntry(drop[name]) : name in done ? `\n\n## ${done[name]} · merger · done · ready\n\nDone: landed\n` : '');
    }
    return programmeStore(files);
  };
  // Part 1's goal dropped at 10:10 on the 18th and archived; the order set ready on the 24th.
  const s = revised({ readyAt: '2026-11-24T19:05:33Z', drop: { one: '2026-11-18T10:10Z' } });
  const archived = Object.fromEntries(Object.entries(s.files).filter(([path]) => path.includes('/.archive/')));
  assert.deepEqual([due(s).due, [...partsCut({ home: HOME, programme: 'prog', list: s.list, read: s.read })]], [true, [2]]);
  assert.deepEqual(cut(s), [{ name: 'one-2', part: 1 }], 'a new goal for Part 1, named free of the archived one');
  assert.deepEqual([goalOf(s, 'one-2').part, goalOf(s, 'one-2').stage], [1, 'build']);
  assert.deepEqual(Object.fromEntries(Object.entries(s.files).filter(([path]) => path.includes('/.archive/'))), archived, 'the archived goal is left as it was');
  assert.deepEqual([due(s).due, due(s).reason], [false, 'its goals are already cut']);

  // The documentation goal is one of them: dropped before the order was set ready, it gets a new one.
  const docs = revised({ readyAt: '2026-11-24T19:05:33Z', drop: { 'prog-documentation': '2026-11-20T08:00Z' } });
  assert.equal(due(docs).due, true);
  assert.deepEqual(cut(docs), [{ name: 'prog-documentation-2', documentation: true }]);

  // A drop after the minute the order was set ready still counts: dropping a goal of an unchanged order starts nothing.
  const after = revised({ readyAt: '2026-11-24T19:05:59Z', drop: { one: '2026-11-24T19:06Z', 'prog-documentation': '2026-11-25T08:00Z' } });
  assert.deepEqual([due(after).due, due(after).reason, cut(after)], [false, 'its goals are already cut', []]);
  // A drop in the same minute counts as before it.
  const same = revised({ readyAt: '2026-11-24T19:05:00Z', drop: { one: '2026-11-24T19:05Z' } });
  assert.deepEqual([due(same).due, cut(same)], [true, [{ name: 'one-2', part: 1 }]]);
  // A done goal always counts, whenever it landed.
  const landed = revised({ readyAt: '2026-11-24T19:05:33Z', done: { one: '2026-11-18T10:10Z', 'prog-documentation': '2026-11-19T10:10Z' } });
  assert.deepEqual([due(landed).due, cut(landed)], [false, []]);
  // A record without ready_at (every record before it) counts every dropped goal, as before.
  const unset = revised({ drop: { one: '2026-11-18T10:10Z' } });
  assert.deepEqual([due(unset).due, due(unset).reason, cut(unset)], [false, 'its goals are already cut', []]);
  // A dropped goal whose log does not say when it was dropped still counts.
  const silent = revised({ readyAt: '2026-11-24T19:05:33Z', drop: { one: '2026-11-18T10:10Z' } });
  silent.files[logOf('one', true)] = '';
  assert.deepEqual([due(silent).due, cut(silent)], [false, []]);
});

// Order cut-and-goal-names, Part 1. Fault replayed: on the code before it, ready again moves ready_at past the drop, so
// the first assertion on ready_at fails and the cut makes `one-2` for the part whose goal the desk dropped on purpose.
test('an order set ready again keeps ready_at, gets its dependencies rewritten and is cut nothing new; set draft then ready, its dropped part is cut again', () => {
  const s = programmeStore({ [RECORD_AT]: recordOf({ state: 'draft', phases: { order: 'stated' } }) });
  const record = () => JSON.parse(s.files[RECORD_AT]);
  /** `mc programs state prog <state>` as the verb writes the record: ready states the order the parts give. */
  const setState = (state, at) => setRecordState(`${HOME}/prog`, state, { root: ROOT, lock: s.lock, read: s.read, write: s.write, now: new Date(at),
    ...(state === 'ready' ? { after: partsOrder(s.files[README_AT]).after } : {}) });
  assert.equal(setState('ready', '2026-11-24T19:05:33.250Z').ok, true);
  assert.deepEqual(cut(s), [{ name: 'one', part: 1 }, { name: 'two', part: 2 }, { name: 'prog-documentation', documentation: true }]);
  // The desk drops Part 1's goal on purpose, and the record no longer states the order the parts give.
  s.files[goalFile('one')] = withGoal(s.files[goalFile('one')], { stage: 'dropped' });
  s.files[`${HOME}/prog/goals/one/LOG.md`] += '\n\n## 2026-11-25T08:00Z · claude · dropped · ready · by martin\n\nDone: dropped: not wanted\n';
  s.files[RECORD_AT] = JSON.stringify({ ...record(), phases: { order: 'stated', after: { 2: [1] } } });

  const again = setState('ready', '2026-11-25T09:00:00Z');
  assert.deepEqual([again.ok, again.changed], [true, true]);
  assert.equal(record().ready_at, '2026-11-24T19:05:33Z', 'ready again keeps when it was set ready');
  assert.deepEqual(record().phases.after, partsOrder(README_MD).after, 'its dependencies are rewritten');
  assert.deepEqual([due(s).due, due(s).reason, cut(s)], [false, 'its goals are already cut', []], 'the dropped goal stays dropped');

  // Draft, then ready: a later ready_at, and the part whose goal was dropped before it is cut again.
  assert.equal(setState('draft', '2026-11-25T09:10:00Z').record.ready_at, '2026-11-24T19:05:33Z');
  setState('ready', '2026-11-25T09:20:00Z');
  assert.equal(record().ready_at, '2026-11-25T09:20:00Z');
  assert.equal(due(s).due, true);
  assert.deepEqual(cut(s), [{ name: 'one-2', part: 1 }]);
});

test('what a session on the last goal is given: the fixed text with the programme and its directory, then the order whole', () => {
  assert.equal(documentationBrief({ programme: 'prog', dir: `${HOME}/prog`, text: README_MD }), [
    'DOCUMENTATION — the last goal of programme prog',
    '',
    'Every part of the order has landed. Read the order below, the LOG.md of every goal of the programme (in /p/prog/goals/.archive/ and goals/), with its "Read as:" lines, and what landed: the pull requests named in /p/prog/goals/goal_log.md and their commits on origin/main.',
    '',
    'Write docs/technical/ in each repository of the programme so that it describes what now runs: correct each page the programme made untrue and add what it made true where a reader would look for it. Write what runs, not how it was built, and change no page the programme did not touch. Then publish and hand over to review as for any goal. If no page needs a change, say why in the log and end.',
    '',
    README_MD,
  ].join('\n'));
});

test('what a session on a goal that is a part is given: the part byte for byte under its heading line, then the shared sections; a part that has left gives nothing', () => {
  const part = partOfOrder(THREE, 2);
  assert.deepEqual([part.number, part.name, part.heading], [2, 'The build session reads, decides & hands over', 'PART 2 — The build session reads, decides & hands over, as README.md has it now']);
  assert.equal(part.section, '### Part 2 — The build session reads, decides & hands over\n\nCloses: the stops.');
  assert.equal(partBrief(part), `${part.heading}\n\n${part.section}\n\n${part.shared}\n`);
  for (const text of ['Repositories: memoro, memoro-cli.', '## Why\n\nBecause.', '## Order\n\nIn sequence.']) assert.ok(part.shared.includes(text), text);
  assert.equal(part.shared.includes('### Part 1'), false, 'no other part is in the shared sections');
  assert.equal(partOfOrder(THREE.replace('Closes: the stops.', 'Closes: the stops.\n\nSolution: read the part.'), 2).section.endsWith('Solution: read the part.'), true, 'an edited part reads as edited');
  assert.equal(partOfOrder(THREE, 4), null);
  assert.equal(partOfOrder(null, 1), null, 'no document, no part');
});

test('the cut: a missing state file reads as no failures, an unreadable one cuts nothing', () => {
  const s = programmeStore();
  assert.deepEqual(readTurnState({ root: ROOT, programme: 'prog', read: s.read }), { status: 'none' });
  for (const text of ['{ x', '[]', JSON.stringify({ schema: 'mc-programme-turn', version: 1, programme: 'other', failures: [], items: [] }), JSON.stringify({ schema: 'mc-programme-turn', version: 1, programme: 'prog', failures: [{ at: 1 }], items: [] })]) {
    const bad = programmeStore({ [turnStatePath(ROOT, 'prog')]: text });
    const found = readTurnState({ root: ROOT, programme: 'prog', read: bad.read });
    assert.equal(found.status, 'unreadable', text);
    const answer = due(bad, { state: found });
    assert.deepEqual([answer.due, answer.reason], [false, 'its turn state is unreadable'], text);
    assert.match(answer.notice, /runner\/programme-turn\/prog\.json is unreadable \(/u);
    assert.throws(() => fail(bad, '2026-11-15T10:00:00Z'), /is unreadable/u, 'counting a failure on it is refused');
    assert.equal(bad.files[turnStatePath(ROOT, 'prog')], text, 'and nothing is rewritten');
  }
});

test('the cut: the first failure is kept, the second opens a prepared item, the next two a for-martin brief', () => {
  const s = programmeStore();
  const first = fail(s, '2026-11-15T10:00:00Z', 'reason one');
  assert.deepEqual([first.count, first.item], [1, null]);
  assert.equal(stateOf(s).failures.length, 1);
  assert.deepEqual(Object.keys(s.files).filter((path) => path.startsWith(`${ROOT}/martin/`)), [], 'the first opens nothing');

  const second = fail(s, '2026-11-15T10:05:00Z', 'reason two');
  assert.equal(second.count, 2);
  const item = second.item;
  assert.deepEqual([item.kind, item.reference, item.state, item.sort, item.reversible, item.due_at, item.outcome], ['programme', 'programme:prog', 'prepared', 'mechanical', null, null, null]);
  const dir = itemDirectory(item, { MC_WORK_ROOT: ROOT });
  const prepared = s.files[`${dir}/prepared.md`];
  for (const text of ['reason one', 'reason two', 'its cut failed twice', 'so the runner cuts the programme again']) assert.ok(prepared.includes(text), text);
  assert.doesNotMatch(prepared, /planning|session log/u, 'no session is named: none ran');
  assert.ok(`${dir}/item.json` in s.files);
  assert.equal(`${dir}/brief.md` in s.files, false);
  assert.deepEqual(stateOf(s).items, [{ id: item.id, opened_at: '2026-11-15T10:05:00Z' }]);

  // The item closed by decision, the failures that count again start after it.
  assert.equal(fail(s, '2026-11-15T11:00:00Z').item, null, 'one failure since the item opens nothing');
  const third = fail(s, '2026-11-15T11:05:00Z');
  assert.equal(third.count, 2);
  const later = third.item;
  assert.deepEqual([later.state, later.sort, later.reversible, later.due_at], ['for-martin', 'mechanical', false, null]);
  assert.notEqual(later.id, item.id);
  const brief = s.files[`${itemDirectory(later, { MC_WORK_ROOT: ROOT })}/brief.md`];
  assert.match(brief, /^## Vad det gäller\n/u);
  assert.match(brief, /## Rekommendation och skäl\n/u);
  assert.equal(`${itemDirectory(later, { MC_WORK_ROOT: ROOT })}/prepared.md` in s.files, false);
  assert.equal(stateOf(s).items.length, 2);
});
