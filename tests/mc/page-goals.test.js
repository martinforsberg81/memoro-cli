/** A programme opened is one row per part: what each row says, which goal its number shows, and that nothing under way is missing. */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';

import {
  attachPrs, goalsOf, horizonsSection, intakeSection, mergesSection, programmesSection, prsSection, runnerSection, sessionsSection,
} from '../../src/mc/page-collect.js';
import { renderPageLines } from '../../src/mc/page-render.js';
import { width } from '../../src/mc/status-render.js';
import { SEQUENTIAL, listDirsOf, phaseOpen, programmeOrder, programsGoals, readTextOrNull } from '../../src/mc/goals.js';
import { programsHome } from '../../src/mc/paths.js';
import { readRecord } from '../../src/mc/programme-record.js';
import { cutParts, partsOrder } from '../../src/mc/programme-turn.js';
import { programmeViews } from './_helpers/programme-views.js';

const NOW = new Date('2026-11-01T12:00:00Z');

/** The page's sections around PROGRAMMES, empty — as page.test.js builds them. */
function pageData(over = {}) {
  return {
    runner: runnerSection({ rows: [], now: NOW, alive: () => false }),
    sessions: sessionsSection({ now: NOW, alive: () => false }),
    merges: mergesSection({}),
    intake: intakeSection({ digests: [], proposals: [], now: NOW }),
    programmes: programmesSection({}),
    language: { languages: [], last_run: null, open_gap: null },
    caches: { fresh: false, prs: { fetched: null, age_seconds: null, count: 0 } },
    notes: [],
    ...over,
  };
}

/** A programme with no goal: a directory on main. */
const PROGRAMMES = ['docx-editing-surface'];

/**
 * A goal row as `goalsOf` gives it: the grid's fields — `kind`, `repo`,
 * `state`, `progress`, `prs` — beside the goal's own.
 */
function goalRow(goal) {
  return {
    kind: 'goal',
    repo: goal.repos?.[0] ?? null,
    state: goal.stage,
    progress: `${goal.sessions} sess`,
    prs: [],
    ...goal,
  };
}

/** A goal of `mc` a session is on. */
const GOALS = [
  {
    name: 'rollout', programme: 'mc', repos: ['memoro-cli', 'memoro'], stage: 'build', status: 'ready', sessions: 3,
    last: { next: 'the second repository', comment: null }, running: true, problems: [],
  },
].map(goalRow);

/** A line without its colour codes, for finding it by its words. */
const plain = (line) => line.replace(/\u001b\[[0-9;]*m/gu, '');

describe('a programme opened', () => {
  it('keeps merge goals in the programme with PR states and excludes the active PR from the full queue', () => {
    const goal = { goal: 'ship', programme: 'mc', dir: '/goals/ship', repos: ['memoro-cli'],
      stage: 'merge', status: 'ready', log: [], prs: [31, 32, 33].map((pr) => ({ repo: 'memoro-cli', pr })) };
    const queued = [
      { repo: 'memoro-cli', pr: 31, state: 'landing', merger: 4242, started: '2026-11-01T11:59:00Z',
        goal: { programme: 'mc', goal: 'ship', dir: '/goals/ship' } },
      { repo: 'memoro-cli', pr: 32, state: 'queued' },
    ];
    const merges = mergesSection({ goals: [goal], queued, now: NOW, alive: (pid) => pid === 4242 });
    const programmes = programmesSection({ goalRows: [goalRow({ ...goal, name: 'ship', carries: goal.prs, problems: [] })] });
    const pulls = prsSection({ prs: [], merges, now: NOW });
    const runner = runnerSection({ rows: [], now: NOW });
    attachPrs({ programmes, runner, pulls });
    assert.deepEqual(merges.landings.map((item) => item.pr), [31]);
    assert.deepEqual(merges.queued.items.map((item) => item.pr), [32, 33]);
    for (const columns of [60, 80, 120]) {
      const data = pageData({ merges, programmes, runner });
      const programme = programmeViews(data, { columns, now: NOW, expand: true }).join('\n');
      const text = renderPageLines(data, { columns, now: NOW, expand: true, operations: true }).join('\n');
      assert.match(programme, /memoro-cli#31 merging/u);
      assert.match(programme, /memoro-cli#32 in queue/u);
      assert.match(programme, /memoro-cli#33 in queue/u);
      assert.match(text, /Queue: #32 #33/u);
      assert.match(text, /merging #31/u);
    }
    const dead = mergesSection({ goals: [goal], queued, now: NOW, alive: () => false });
    assert.deepEqual(dead.landings, []);
    assert.deepEqual(dead.queued.items.map((item) => item.pr), [31, 32, 33]);
  });

  /** A goal of one part, as the page's sections hold it. */
  const part = (phase, name, title, over = {}) => goalRow({
    name, title, phase, programme: 'mail', repos: ['memoro'], stage: 'build', status: 'ready', sessions: 0,
    last: null, running: false, problems: [], ...over,
  });
  const AFTER = { kind: 'stated', after: { 4: [1, 3], 5: [3, 4] } };
  /** Seven parts: two finished, one running, one stuck, one waiting and held, one waiting on two, one waiting outside. */
  const PARTS = [
    part(1, 'kept', 'A mail is kept as it came', { stage: 'done' }),
    part(2, 'read', 'Everything reads the mail', { stage: 'done' }),
    part(3, 'sends', 'Sending says what happened', { running: true }),
    part(4, 'reds', 'The tests that go red without a fault', {
      status: 'Martin', person: false, last: { comment: 'review failed twice: the replay is flaky and the gate reads the wrong file, so nothing can be judged\nsee REVIEW.md', done: null, next: null },
      prs: [{ repo: 'memoro', number: 17269 }],
    }),
    part(5, 'sorts', 'Jev sorts every mail', { hold: { by: 'martin', at: '2026-10-30T10:00Z', reason: 'later' } }),
    part(6, 'moves', 'Mail that is already here moves over', { stage: 'draft' }),
  ];
  function mailData() {
    const programmes = programmesSection({ goalRows: PARTS, order: () => AFTER, priority: () => 70 });
    const [group] = programmes.programmes;
    Object.assign(group, {
      record_state: 'ready', aim: 'mail is kept, found and sent as it should be', part_numbers: [1, 2, 3, 4, 5, 6], part_count: 6,
      prs: [{ repo: 'memoro', number: 40, title: 'A plan nobody carries' }],
      sessions: [{ verb: 'project', tool: 'claude', model: 'opus', age_seconds: 600 }],
      open_acts: [{ n: 1, after: ['deploy:part-5'], text: 'Fill in the mark on the mail that is there' }],
      // Every programme with an open act has this, built or not.
      archive: { status: 'attention', reason: 'mail: not archived — open desk act 1: Fill in the mark on the mail that is there' },
    });
    group.phases.find((phase) => phase.number === 6).outside = ['own-mail-address#6', 'own-mail-address#7'];
    Object.assign(group.phases.find((phase) => phase.number === 6), { state: 'waiting', after: [5] });
    const runner = runnerSection({ rows: [], now: NOW, alive: () => false });
    runner.sessions = [
      { goal: 'mail/sends', kind: 'build', tool: 'claude', model: 'sonnet', elapsed_seconds: 93 * 60 },
      // The programme's by its owner alone: it is on no goal.
      { goal: null, name: '4563932187594e38', kind: 'decision', tool: 'claude', model: 'opus', elapsed_seconds: 18 * 60, owner: { kind: 'programme', name: 'mail' } },
    ];
    return pageData({ programmes, runner });
  }
  const view = (data, over = {}, name = 'mail') => renderPageLines(data, { columns: 100, now: NOW, ...over, view: { kind: 'programme', name } });
  /** The view without the warnings every page repeats above it. */
  const drawn = (lines, name = 'mail') => lines.map(plain).slice(lines.findIndex((line) => new RegExp(`^${name}(?: |$)`, 'u').test(plain(line))));

  it('draws one row per part in order, finished ones together, then what is on no part and the desk acts', () => {
    const data = mailData();
    const lines = view(data);
    assert.deepEqual(drawn(lines), [
      'mail                                                                          2 of 6 · priority 70',
      'mail is kept, found and sent as it should be',
      '',
      '   ✓ parts 1–2 done',
      '   3  ● Sending says what happened              build · 93 min · claude sonnet',
      '   4  ! The tests that go red without a fault   after 3 · memoro#17269 open',
      '        review failed twice: the replay is flaky and the gate reads the wrong file, so nothing can',
      '        be judged',
      '   5  ○ Jev sorts every mail                    held by martin · after 3, 4',
      '   6  ○ Mail that is already here moves over    after 5 · after own-mail-address parts 6, 7',
      '',
      '      ● project · 10 min · claude opus',
      '      ● decision · 18 min · claude opus',
      '        memoro#40 open · A plan nobody carries',
      '',
      'LATER, the desk\'s',
      '   act 1  after part 5 is deployed   Fill in the mark on the mail that is there',
    ]);
    // Each number shows the goal of its own row; a finished part has none.
    assert.deepEqual([...lines.targets].map(([number, target]) => [number, target.name]), [[3, 'sends'], [4, 'reds'], [5, 'sorts'], [6, 'moves']]);
    const painted = view(data, { colour: true });
    assert.ok(painted.some((line) => line.includes('\u001b[31m!\u001b[0m The tests')), 'a stuck part is marked in red');
    assert.equal(painted.filter((line) => /^ {8}\u001b\[31m/u.test(line)).length, 2, 'and its reason is red');
    // Once every part is built, the act is what the programme waits for.
    Object.assign(data.programmes.programmes[0], { goals: [], phases: [] });
    assert.match(drawn(view(data))[0], / 6 of 6 · priority 70 · archive waits for a desk act$/u);
  });

  it('keeps every part, session, pull request and act at a narrow and at a wide terminal, the reason in two rows at most', () => {
    const data = mailData();
    data.programmes.programmes[0].goals.find((goal) => goal.name === 'reds').last.comment = 'word '.repeat(80);
    for (const columns of [60, 80, 160]) {
      const lines = view(data, { columns });
      assert.ok(lines.every((line) => width(line) <= columns), `${columns}: ${lines.filter((line) => width(line) > columns).join('\n')}`);
      const text = drawn(lines).join('\n');
      for (const fact of [/parts 1–2 done/u, /93 min/u, /memoro#17269 open/u, /held by martin/u, /own-mail-address parts 6, 7/u, /project · 10 min/u, /decision · 18 min/u, /memoro#40 open/u, /act 1 +after part 5 is deployed/u]) {
        assert.match(text, fact, `${columns}`);
      }
      assert.deepEqual([...lines.targets.keys()], [3, 4, 5, 6], `${columns}`);
      const reason = drawn(lines).filter((line) => /^ {8}word/u.test(line));
      assert.equal(reason.length, 2, `${columns}: ${text}`);
      assert.match(reason[1], /…$/u, `${columns}: it says there is more`);
    }
  });

  it('says what each open act waits for, and that a due one is due', () => {
    const data = mailData();
    const acts = [
      [['deploy:part-5'], 'after part 5 is deployed'],
      [['deploy'], 'after the deploy'],
      [['act:2'], 'after act 2'],
      [['act:7', 'act:4'], 'after acts 4 and 7'],
      [['act:2'], '14 days after act 2', { days: 14 }],
      [['deploy:part-6'], '14 days after part 6', { days: 14 }],
      [['2026-12-30'], 'on 2026-12-30'],
      [[], 'after the build'],
      [['deploy'], 'due', {}, true],
    ];
    data.programmes.programmes[0].open_acts = acts.map(([after, , over], index) => ({ n: index + 1, after, text: `Do ${index + 1}`, ...over }));
    data.desk = { follow_ups: acts.flatMap(([, , , due], index) => (due ? [{ programme: 'mail', act: index + 1 }] : [])) };
    const rows = drawn(view(data, { columns: 160 }));
    assert.deepEqual(rows.slice(rows.indexOf('LATER, the desk\'s') + 1).map((row) => row.trim().split(/ {2,}/u)),
      acts.map(([, words], index) => [`act ${index + 1}`, words, `Do ${index + 1}`]));
  });

  it('draws a draft the same way under `draft`, and one without goals from its README headings, without numbers', () => {
    const data = mailData();
    const [group] = data.programmes.programmes;
    Object.assign(group, {
      record_state: 'draft', goals: [], phases: [], part_numbers: [], part_count: 0, prs: [], sessions: [], open_acts: [],
      draft_parts: [{ number: 1, name: 'Keep the mail' }, { number: 2, name: 'Find it' }],
    });
    data.runner.sessions = [];
    const without = view(data);
    assert.deepEqual(drawn(without), [
      'mail                                                                       draft · 2 parts written',
      'mail is kept, found and sent as it should be',
      '',
      '      ○ Keep the mail',
      '      ○ Find it',
    ]);
    assert.equal(without.targets.size, 0, 'no number where there is no goal');
    group.draft_parts = [];
    assert.match(drawn(view(data))[0], / draft · no parts yet$/u);
    Object.assign(group, { goals: [part(1, 'kept', 'Keep the mail', { stage: 'draft' })], part_numbers: [1], draft_parts: [{ number: 1, name: 'Keep the mail' }] });
    const written = view(data);
    assert.match(drawn(written)[0], / draft · 1 part written$/u);
    assert.equal(drawn(written).at(-1), '   1  ○ Keep the mail');
    assert.equal(written.targets.get(1).name, 'kept');
  });

  /**
   * An order on disk, collected as the page collects it. `order(names)` writes README.md, `ready(names)` states its
   * order in the record too, `cut()` is the runner's cut, `archive(name)` finishes a goal and moves it to the archive.
   */
  function orderOnDisk(t) {
    const root = mkdtempSync(join(tmpdir(), 'mc-page-uncut-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const env = { MC_WORK_ROOT: root, MC_HOME: root };
    const home = programsHome(env);
    const dir = join(home, 'mail');
    const write = (path, text) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); };
    const page = (names) => `# mail — mail is kept\n\n## Parts\n\n${names.map((name, i) => `### Part ${i + 1} — ${name}\n\nText.\n`).join('\n')}`;
    const order = (names) => write(join(dir, 'README.md'), page(names));
    return {
      order,
      ready: (names, state = 'ready') => {
        order(names);
        write(join(dir, 'PROGRAMME.json'), JSON.stringify({ schema: 'mc-programme', version: 2, horizon: null, end: 'Mail is kept.', state,
          created: '2026-11-01T10:00:00Z', created_by: 'martin', phases: { order: 'stated', ...partsOrder(page(names)) } }));
      },
      cut: () => cutParts({ programme: 'mail', home, list: listDirsOf, read: readTextOrNull, write, now: NOW, repositories: () => ({ repos: [{ repo: 'memoro' }] }) }),
      archive: (name) => {
        const from = join(dir, 'goals', name);
        write(join(from, 'GOAL.json'), JSON.stringify({ ...JSON.parse(readTextOrNull(join(from, 'GOAL.json'))), stage: 'done' }));
        mkdirSync(join(dir, 'goals', '.archive'), { recursive: true });
        renameSync(from, join(dir, 'goals', '.archive', name));
      },
      collect: () => {
        const found = (name) => readRecord(join(home, name), { read: readTextOrNull });
        const stated = (name) => programmeOrder(name, { home });
        const programmes = programmesSection({ programmes: ['mail'], order: stated, goalRows: goalsOf({ goals: programsGoals({ home }), order: stated }).map(goalRow) });
        return pageData({ programmes, horizons: horizonsSection({ programmes, found, env }) });
      },
    };
  }
  const opens = (lines) => [...lines.targets].map(([number, target]) => [number, target.name ?? target.kind]);

  it('draws the parts of a ready order that have no goal yet as unfinished, and an archived part as finished', (t) => {
    const disk = orderOnDisk(t);
    disk.ready(['Keep the mail', 'Find it']);
    const fresh = disk.collect();
    const before = view(fresh);
    assert.deepEqual(drawn(before), [
      `mail${' '.repeat(88)}0 of 3`,
      'mail is kept',
      '',
      '   1  ○ Keep the mail',
      '   2  ○ Find it         after 1',
      '   3  ○ Documentation   after 2',
    ]);
    assert.deepEqual(opens(before), [[1, 'uncut'], [2, 'uncut'], [3, 'uncut']], 'a number with no goal behind it opens none');
    const horizon = renderPageLines(fresh, { columns: 100, now: NOW, view: { kind: 'horizon', slug: null } }).map(plain).join('\n');
    assert.match(horizon, /mail +0 of 3 /u);
    assert.doesNotMatch(horizon, /built/u);

    disk.cut();
    disk.archive('keep-the-mail');
    const running = view(disk.collect());
    assert.deepEqual(drawn(running).slice(3), ['   ✓ part 1 done', '   2  ○ Find it', '   3  ○ Documentation   after 2']);
    assert.match(drawn(running)[0], / 1 of 3$/u);
    disk.archive('find-it');
    disk.archive('mail-documentation');
    const built = drawn(view(disk.collect()));
    assert.deepEqual([built[0].slice(-6), ...built.slice(3)], ['3 of 3', '   ✓ parts 1–3 done']);
  });

  it('draws a part added to an order that is running, beside the last goal that still stands in its number', (t) => {
    const disk = orderOnDisk(t);
    disk.ready(['Keep the mail']);
    disk.cut();
    disk.archive('keep-the-mail');
    // In README.md only, then in the record, then cut: the part is there from the first, and no number changes.
    const stages = [
      [() => disk.order(['Keep the mail', 'Find it']), ['   2  ○ Find it', '   3  ○ Documentation'], 'uncut'],
      [() => disk.ready(['Keep the mail', 'Find it']), ['   2  ○ Find it', '   3  ○ Documentation   after 2'], 'uncut'],
      [() => disk.cut(), ['   2  ○ Find it', '   3  ○ Documentation   after 2'], 'find-it'],
    ];
    for (const [change, rows, second] of stages) {
      change();
      const lines = view(disk.collect());
      assert.match(drawn(lines)[0], / 1 of 3$/u);
      assert.deepEqual(drawn(lines).slice(3), ['   ✓ part 1 done', ...rows]);
      assert.deepEqual(opens(lines), [[2, second], [3, 'mail-documentation']]);
    }
    // A draft with goals misses no part either; its part with no goal has no number.
    disk.ready(['Keep the mail', 'Find it', 'Send it'], 'draft');
    const draft = view(disk.collect());
    assert.deepEqual(drawn(draft).slice(-3), ['   2  ○ Find it', '      ○ Send it', '   4  ○ Documentation   after 3']);
    assert.deepEqual(opens(draft), [[2, 'find-it'], [4, 'mail-documentation']]);
  });
});

describe('goalsOf — what the page reads of a goal', () => {
  const log = [
    { at: '2026-11-01T10:00Z', tool: 'person', model: null, stage: 'build', status: 'ready', done: 'skapat', comment: null, next: null },
    { at: '2026-11-01T11:00Z', tool: 'claude-code', model: 'opus', stage: 'build', status: 'ready', done: 'x', comment: null, next: 'the next thing' },
    { at: '2026-11-01T11:30Z', tool: 'runner', model: null, stage: 'build', status: 'ready', done: null, comment: 'a runner note', next: null },
  ];

  it('counts the sessions, takes the last entry, and is running only while a live current file names it', () => {
    const rows = goalsOf({
      goals: [
        { programme: 'mc', goal: 'rollout', repos: ['memoro-cli'], stage: 'build', status: 'ready', log, problems: [], success_criteria: [{ met: true }, { met: false }] },
        { programme: 'mc', goal: 'cleanup', repos: ['memoro-cli'], stage: 'build', status: 'ready', log, problems: [] },
      ],
      currents: [
        { name: 'goal:mc/rollout', pid: 7 },
        { name: 'goal:mc/cleanup', pid: 8 },
      ],
      alive: (pid) => pid === 7,
    });
    const [rollout, cleanup] = rows;
    assert.equal(rollout.name, 'rollout');
    assert.equal(rollout.sessions, 1, 'the person and the runner are not sessions');
    assert.equal(rollout.last.next, null, 'the last entry is the runner\'s');
    assert.equal(rollout.running, true);
    assert.deepEqual(rollout.criteria, { met: 1, all: 2 }, 'how many of its criteria are met, of how many');
    assert.equal(cleanup.running, false, 'a current file whose process is gone is not a session');
  });
});

describe('a goal\'s stage and status on the page, and one waiting on a person', () => {
  it('goalsOf distinguishes a pending decision, a handoff to Martin and blocked recovery', () => {
    const asked = { at: '2026-11-01T11:00Z', tool: 'claude', model: 'opus', stage: 'build', status: 'Martin', done: null, comment: 'which table?', next: null };
    const died = { at: '2026-11-01T11:00Z', tool: 'runner', model: null, stage: 'review', status: 'Martin', done: null, comment: 'the review ended with the goal still in review, a second time — waits on a person', next: null };
    const [byQuestion, byRunner, judged, blocked] = goalsOf({
      deskItem: goal => ({ state: goal.goal === 'asked' ? 'for-martin' : 'prepared' }),
      goals: [
        { programme: 'mc', goal: 'asked', repos: ['memoro-cli'], stage: 'build', status: 'Martin', log: [asked], problems: [] },
        { programme: 'mc', goal: 'died', repos: ['memoro-cli'], stage: 'review', status: 'Martin', log: [died], problems: [] },
        { programme: 'mc', goal: 'judged', repos: ['memoro-cli'], stage: 'merge', status: 'ready', log: [], problems: [] },
        { programme: 'mc', goal: 'blocked', repos: ['memoro-cli'], stage: 'build', status: 'blocked', log: [], problems: [] },
      ],
    });
    assert.deepEqual([byQuestion.stage, byQuestion.status, byQuestion.person, byQuestion.question], ['build', 'Martin', true, 'which table?']);
    assert.deepEqual([byRunner.person, byRunner.question], [false, died.comment]);
    assert.deepEqual([judged.stage, judged.status, judged.person, judged.question], ['merge', 'ready', false, null]);
    assert.deepEqual([blocked.person, blocked.question, blocked.runnable], [false, null, false]);
  });

});

describe('a goal in a phase its programme has not reached', () => {
  const goals = [
    { programme: 'mc', goal: 'landed', repos: ['memoro-cli'], stage: 'done', status: 'ready', phase: 1, log: [], problems: [] },
    { programme: 'mc', goal: 'runner-sessions', repos: ['memoro-cli'], stage: 'build', status: 'ready', phase: 2, log: [], problems: [] },
    { programme: 'mc', goal: 'headless-plan', repos: ['memoro-cli'], stage: 'draft', status: 'ready', phase: 3, log: [], problems: [] },
  ];

  it('goalsOf gives its phase and whether it is held, and the page JSON carries both', () => {
    const rows = goalsOf({ goals });
    const row = rows.find((each) => each.name === 'headless-plan');
    assert.deepEqual([row.stage, row.status], ['draft', 'ready'], 'it keeps its stage');
    assert.equal(row.phase, 3);
    assert.equal(row.held, true);
    assert.equal(rows.find((each) => each.name === 'runner-sessions').held, false, 'the phase in progress is not held');

    const section = programmesSection({ goalRows: rows, programmes: PROGRAMMES });
    const json = JSON.parse(JSON.stringify(section));
    const listed = json.programmes.flatMap((group) => group.goals ?? []).find((goal) => goal.name === 'headless-plan');
    assert.equal(listed.phase, 3);
    assert.equal(listed.held, true);
    assert.deepEqual([listed.stage, listed.status], ['draft', 'ready'], 'mc --json carries stage and status');
  });

});

describe('programme pull requests', () => {
  it('shows each owned PR only under its programme and keeps unassigned PRs visible', () => {
    const root = '/work';
    const programmes = programmesSection({ goalRows: [GOALS[0]], programmes: ['study'] });
    const pulls = prsSection({
      root, fetched: NOW.toISOString(), now: NOW,
      prs: [
        { repo: 'memoro-cli', number: 31, headRefName: 'goal/rollout', title: 'Goal change' },
        { repo: 'memoro-cli', number: 32, headRefName: 'study/chat', title: 'Study change' },
        { repo: 'memoro-cli', number: 33, headRefName: 'plan/mc', title: 'Scratch plan change' },
        { repo: 'memoro-cli', number: 34, headRefName: 'fix/unassigned', title: 'Unassigned change' },
      ],
      worktrees: { 'memoro-cli': [
        { branch: 'study/chat', path: `${root}/programs/study/chat/memoro-cli` },
        { branch: 'plan/mc', path: '/tmp/plan-copy/memoro-cli' },
      ] },
    });
    attachPrs({ programmes, pulls });
    const group = (name) => programmes.programmes.find((item) => item.programme === name);
    assert.deepEqual(group('mc').goals[0].prs.map((pr) => pr.number), [31]);
    assert.deepEqual(group('mc').prs.map((pr) => pr.number), [33]);
    assert.deepEqual(group('study').prs.map((pr) => pr.number), [32]);
    assert.equal(group('study').dormant, false);
    assert.deepEqual(pulls.items.map((pr) => [pr.number, pr.programme]), [
      [34, null], [33, 'mc'], [32, 'study'], [31, 'mc'],
    ]);
    for (const columns of [60, 80, 120, 160]) {
      const data = pageData({ programmes, prs: pulls });
      const views = programmeViews(data, { columns, now: NOW });
      // An owned PR is drawn once, in its programme's view. #34 is nobody's: no programme has it, `m` shows it as a
      // source that waits and the operations view lists it among the PRs outside goals.
      for (const number of [31, 32, 33]) assert.equal(views.filter((line) => line.includes(`#${number}`)).length, 1, `#${number} at ${columns} columns`);
      assert.ok(views.every((line) => !line.includes('#34')), '#34 is in no programme');
      const maintenance = renderPageLines(data, { columns, now: NOW, maintenance: true });
      assert.equal(maintenance.filter((line) => line.includes('#34')).length, 1, `#34 in maintenance at ${columns} columns`);
      const operations = renderPageLines(data, { columns, now: NOW, operations: true, expand: true });
      const divider = operations.findIndex((line) => line.includes('PRs outside goals'));
      assert.match(operations[divider + 1], /1 open · 1 nobody's/u);
      assert.ok(operations.slice(divider).some((line) => line.includes('#34')), `#34 outside the goals at ${columns} columns`);
    }
  });

  it('draws unclaimed plan PRs under their programme, including a programme with no goals', () => {
    const programmes = programmesSection({ goalRows: [{ ...GOALS[0], carries: [{ repo: 'memoro-cli', pr: 3 }] }], programmes: ['empty'] });
    const pr = (number, name, branch = `plan/${name}`) => ({ repo: 'memoro-cli', number, title: `Change ${number}`, branch, owner: { kind: 'plan', name } });
    const carried = pr(3, 'mc');
    const standalone = pr(4, 'mc');
    const only = pr(5, 'empty');
    const newProgramme = pr(6, 'new-programme');
    attachPrs({ programmes, pulls: { items: [carried, standalone, only, newProgramme] } });
    const group = (name) => programmes.programmes.find((item) => item.programme === name);
    assert.deepEqual(group('mc').goals[0].prs, [carried]);
    assert.deepEqual(group('mc').prs, [standalone]);
    assert.deepEqual(group('empty').prs, [only]);
    assert.deepEqual(group('new-programme').prs, [newProgramme]);
    assert.equal(group('empty').dormant, false, 'a PR keeps its programme visible');
    for (const columns of [60, 80, 120]) {
      const lines = programmeViews(pageData({ programmes }), { columns, now: NOW });
      for (const number of [3, 4, 5, 6]) assert.equal(lines.filter((line) => line.includes(`#${number}`)).length, 1);
      assert.ok(lines.some((line) => /memoro-cli#5 open · Change 5/u.test(line)), 'standalone PR has its own row');
      assert.ok(lines.every((line) => width(line) <= columns));
    }
  });
});

describe('a programme whose record states its phases', () => {
  const ROW = (goal, stage, phase) => ({ programme: 'prog', goal, repos: ['memoro-cli'], stage, status: 'ready', phase, log: [], problems: [] });
  /** Phases 1 and 2 in build, 3 in build after 1 and 2, 4 done, 5 in build after 4. */
  const goals = [ROW('one', 'build', 1), ROW('two', 'build', 2), ROW('three', 'build', 3), ROW('four', 'done', 4), ROW('five', 'build', 5)];
  const STATED = { kind: 'stated', after: { 3: [1, 2], 5: [4] } };
  const INVALID = { kind: 'invalid', problems: ['not JSON'] };
  const sectionOf = (order) => programmesSection({ goalRows: goalsOf({ goals, order: () => order }), order: () => order, programmes: [] });
  const groupOf = (order) => sectionOf(order).programmes.find((group) => group.programme === 'prog');

  it('holds only the goal whose phase waits, and gives each phase its state and what it waits for', () => {
    const rows = goalsOf({ goals, order: () => STATED });
    assert.deepEqual(rows.map((row) => [row.name, row.held]), [['one', false], ['two', false], ['three', true], ['four', false], ['five', false]]);
    const group = groupOf(STATED);
    assert.equal(group.current_phase, 1);
    assert.deepEqual(group.phases.map((phase) => [phase.number, phase.state, phase.after]), [
      [1, 'current', []], [2, 'current', []], [3, 'waiting', [1, 2]], [4, 'finished', []], [5, 'current', [4]],
    ]);
    const json = JSON.parse(JSON.stringify(sectionOf(STATED)));
    assert.deepEqual(json.programmes[0].phases.map((phase) => phase.after), [[], [], [1, 2], [], [4]]);
  });

  it('says on a waiting part\'s row what it waits for, and on no other row', () => {
    const lines = programmeViews(pageData({ programmes: sectionOf(STATED) }), { columns: 160, now: NOW }).map(plain);
    const waits = lines.filter((line) => /\bafter\b/u.test(line));
    assert.equal(waits.length, 1, waits.join('\n'));
    assert.match(waits[0], /^ {3}3 {2}○ three +after 1, 2$/u);
  });

  it('marks every goal held exactly when phaseOpen says its phase is not open', () => {
    for (const order of [STATED, SEQUENTIAL, { kind: 'stated', after: {} }, INVALID]) {
      const rows = goalsOf({ goals, order: () => order });
      for (const goal of goals) {
        const row = rows.find((each) => each.name === goal.goal);
        assert.equal(row.held, goal.stage !== 'done' && !phaseOpen(goal, goals, order), `${order.kind}: ${goal.goal}`);
      }
    }
  });

  it('holds every unfinished goal of a programme whose record is invalid, and says so', () => {
    const rows = goalsOf({ goals, order: () => INVALID });
    assert.deepEqual(rows.map((row) => [row.name, row.held]), [['one', true], ['two', true], ['three', true], ['four', false], ['five', true]]);
    const group = groupOf(INVALID);
    assert.equal(group.record_invalid, true);
    assert.equal(group.current_phase, 1, 'the lowest unfinished phase is named, though none is open');
    assert.deepEqual(group.phases.map((phase) => phase.state), ['waiting', 'waiting', 'waiting', 'finished', 'waiting']);
  });
});
