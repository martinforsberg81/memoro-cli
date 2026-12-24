/**
 * The page — the five sections `mc` prints, each built from fixtures, the
 * whole page rendered at three widths, and `collectPage` against a work root
 * made of real files with no git, no gh and no tmux.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';

import { parseRuns } from '../../src/mc/brief-collect.js';
import { gateLockPath } from '../../src/mc/gate-lock.js';
import { mcHome } from '../../src/mc/paths.js';
import { horizonsDir } from '../../src/mc/desk-horizons.js';
import { newRecord, writeRecord } from '../../src/mc/programme-record.js';
import { modelsPath, readModels } from '../../src/mc/model-config.js';
import { diskSummary, clockTime } from '../../src/mc/disk-pressure.js';
import { deployProgress } from '../../src/mc/deploy-progress.js';
import { deployMendLine } from '../../src/mc/deploy-repair.js';
import { claimFullRun } from '../../src/mc/full-run-claim.js';
import { recordEnd, recordStart } from '../../src/mc/deploys.js';
import {
  attachPrs, checksSection, collectPage, countNewErrors, dayByKind, dockerSection, horizonsSection, intakeSection, mergePauses, mergePhase, mergesSection, newErrorLines,
  prsSection, programmesSection, readDigests, runnerSection, sessionsSection, mcSection,
} from '../../src/mc/page-collect.js';
import { intakeArchiveDir, intakeDir } from '../../src/mc/helper-collect.js';
import { actEnd, actStart, endRun, startRun } from '../../src/mc/language-runs.js';
import { colourFor, columnsFor, renderPageLines as drawPage } from '../../src/mc/page-render.js';
import { horizonFigures, programmeFacts, programmeHeading } from '../../src/mc/page-horizons.js';
import { flightRows, maintenanceItems, mergeDeployRows } from '../../src/mc/page-overview.js';
import { KIND_TONE, STATE_TONE } from '../../src/mc/page-grid.js';
import { controlPaths, drainLine, drainState } from '../../src/mc/run-control.js';
import { width } from '../../src/mc/status-render.js';
import { codeCommit, pageKey, restartPage, run as page } from '../../src/mc/commands/home.js';
import { RESTART } from '../../src/mc/page-live.js';
import { goalJson } from './_helpers/goal-file.js';
import { buildOpening, costReading } from '../../src/mc/desk-opening.js';
import { deskRunsPath, readDeskText } from '../../src/mc/desk-budget.js';
import { deskItemId, itemDirectory, writeDeskItem } from '../../src/mc/desk-items.js';
import { recordArchiveFailure } from '../../src/mc/archive-turn.js';
import { deskKey, deskLines, readPageDesk } from '../../src/mc/page-desk.js';
import { ledgerPath } from '../../src/mc/jev.js';
import { holderPath, lockPath } from '../../src/mc/runner-lock.js';
import { programsHome } from '../../src/mc/paths.js';
import { RUNS_HEADER } from '../../src/mc/run-plan.js';

const NOW = new Date('2026-08-29T12:00:00Z');

/**
 * The page as most of this file reads it: the operations view, which holds the hero frame and the panels the
 * overview leaves out. Tests of the overview draw the default page; `expand`
 * also draws the operations and Manager details below it.
 */
/** The programme entries and their indented details, keyed by name. */
const programmeRow = /^ {6}(\S+)(?: {2}|$)/u;
const programmeEntriesOf = (lines) => {
  const start = lines.findIndex((row) => /^ {2}(?:HORIZONS\b|OTHER PROGRAMMES$)/u.test(row));
  const stop = lines.findIndex((row, index) => index > start && /^ {2}┌─ /u.test(row));
  const rows = lines.slice(start + 1, stop < 0 ? lines.length : stop);
  const entries = new Map();
  rows.forEach((row, i) => {
    const head = programmeRow.exec(row);
    if (!head) return;
    let end = i + 1;
    while (rows[end]?.startsWith('        ') || (rows[end] === '' && rows[end + 1]?.startsWith('        '))) end += 1;
    entries.set(head[1], { heading: row, body: rows.slice(i + 1, end) });
  });
  return entries;
};
const renderPageLines = (data, { overview = false, ...options } = {}) => drawPage(data, {
  ...options, operations: !overview && options.operations !== false,
});

/** Whether a frame titled `title`, with `facts` after it, has its top rule among `lines`. */
const hasFrame = (lines, title, facts = '') => lines.some((row) => new RegExp(`^ {2}┌─ ${title}${facts ? ` {2}${facts.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}` : ''}(?: ─+)?(?: [^─]+ )?[─┐]*$`, 'u').test(row.replace(/\u001b\[[0-9;]*m/gu, '')));

const renderPage = (data, options = {}) => `${renderPageLines(data, options).join('\n')}\n`;

/** What `a` draws of a session: its activity under its goal in its programme, or a MAINTENANCE row when no goal has it. */
const activityPage = (data, options = {}) => drawPage(data, { ...options, expand: true });
/** The goals the sessions of a test work on, so the page draws them under their programme. */
const goalsFor = (...names) => programmesSection({ goalRows: names.map((full) => { const [programme, name] = full.split('/'); return goalRow(name, programme, { running: true }); }) });

/**
 * Goals as `goalsOf` gives them to PROGRAMMES: two programmes, one goal a
 * session is on, one open, one blocked on a person.
 */
const goalRow = (name, programme, { repos = ['memoro-cli'], stage = 'build', status = 'ready', running = false, last = { next: 'the next thing', comment: null } } = {}) => ({
  name, programme, repos, stage, status, phase: 1, held: false, sessions: 1, criteria: { met: 0, all: 1 },
  kind: 'goal', repo: repos[0], state: stage, progress: '1 sess', prs: [], carries: [],
  last, running, person: status === 'Martin', question: status === 'Martin' ? 'which one?' : null, problems: [],
});
const GOALS = [
  goalRow('docx-editor', 'docx-editing-surface', { repos: ['memoro'], running: true }),
  goalRow('mc-ui', 'mc'),
  goalRow('avatar-self-serve', 'assistant-avatar', { repos: ['memoro'], status: 'Martin' }),
];
const TSV = [
  'ts\tname\tkind\texit\tseconds\tpr\tturns\tinput\toutput\tcache_read\tcache_write\tsession\tnote',
  '2026-08-29T09:00:00Z\tdocx-editor\tstep\t0\t698\t10958\t49\t88\t36423\t3683298\t94528\ts2\tsuccess,open',
  '2026-08-29T10:00:00Z\tmc-ui\tstep\t0\t652\t440\t56\t96\t33172\t4724690\t118362\ts3\tsuccess,merged',
  '2026-08-29T11:00:00Z\tavatar-self-serve\ttriage\t142\t5400\t-\t-\t-\t-\t-\t-\t-\ttimeout',
].join('\n');
const ROWS = parseRuns(TSV).filter((row) => Date.parse(row.ts) >= Date.parse('2026-08-28T12:00:00Z'));
const live = () => true;

describe('SESSIONS', () => {
  const RUNNER = { pid: 4242, started: '2026-08-29T10:00:00Z' };
  const CURRENT = {
    name: 'mc-ui', kind: 'step', repo: 'memoro-cli', tool: 'claude', model: 'opus', check_in_minutes: 60, check_ins: 0,
    started: '2026-08-29T11:40:00Z', pid: 4242, worktree: '/w/mc-ui/memoro-cli',
  };

  it('carries the step, a pending STOP, the process and the day behind them', () => {
    const runner = runnerSection({
      runner: RUNNER, currents: [CURRENT], stop: true, rows: ROWS, now: NOW, alive: live,
    });
    assert.equal(runner.sessions[0].name, 'mc-ui');
    assert.equal(runner.sessions[0].elapsed_seconds, 1200);
    assert.deepEqual([runner.sessions[0].check_in_seconds, runner.sessions[0].check_ins], [3600, 0]);
    assert.equal(runner.stop, true);
    assert.equal(runner.process.alive, true);
    assert.equal(runner.stop_requested, null, 'a STOP with no time in it has no since');
    const timed = runnerSection({
      runner: RUNNER, currents: [CURRENT], stop: true, stopText: '2026-08-29T11:30:00.000Z\n', rows: ROWS, now: NOW, alive: live,
    });
    assert.deepEqual(timed.stop_requested, { at: '2026-08-29T11:30:00.000Z', age_seconds: 1800 });
    assert.equal(runner.day.steps, 3);
    assert.equal(runner.day.timeout, 1);
    assert.ok(runner.day.cost > 4.7 && runner.day.cost < 4.85, `≈ $4.78 list on Opus 5.5 (cache writes at 2×): ${runner.day.cost}`);
  });

  /**
   * The runner runs three kinds of session (Martin, 2026-11-02): `plan`,
   * `build` of a project's step or of a goal, and `review`. Each row has its
   * kind as the first word, then what it works on, the repository, the model
   * and the clock — at 80 columns and at 120, with no line wider than the
   * terminal. `PLAN` is drawn from a fixture: the runner does not start plan
   * sessions yet (goal `headless-plan`).
   */
  it('draws one row per session, its kind first: PLAN, BUILD of a goal and of a project, REVIEW', () => {
    const lane = (over) => ({
      tool: 'claude', model: 'opus', check_in_minutes: 60, check_ins: 0, pid: 4242, worktree: '/w/x', ...over,
    });
    const runner = runnerSection({
      runner: RUNNER,
      currents: [
        lane({ name: 'goal:mc/runner-sessions', session_pid: 98765, kind: 'build', variant: 'goal', repo: 'memoro-cli', lane: 0, started: '2026-08-29T11:00:00Z' }),
        lane({ name: 'docx-editor', kind: 'build', variant: 'project', repo: 'memoro', lane: 1, model: 'sonnet', started: '2026-08-29T11:40:00Z' }),
        lane({ name: 'goal:mc/review-and-land', kind: 'review', variant: 'goal', repo: 'memoro-cli', lane: 2, started: '2026-08-29T11:50:00Z' }),
        lane({ name: 'goal:mc/headless-plan', kind: 'plan', repo: 'memoro-cli', lane: 3, started: '2026-08-29T11:55:00Z' }),
        // A lane file from before the kinds: a project's `step`, read as its build.
        lane({ name: 'mc-ui', kind: 'step', repo: 'memoro-cli', lane: 4, started: '2026-08-29T11:58:00Z' }),
      ],
      rows: ROWS,
      lanes: { lanes: 6 },
      now: NOW,
      alive: live,
    });
    // `mc --json` has the shape the page draws from.
    // A goal's session is named as its goal row is, `mc/<goal>`.
    assert.deepEqual(runner.sessions.map((s) => [s.kind, s.variant, s.goal, s.name]), [
      ['build', 'project', null, 'docx-editor'],
      ['plan', null, 'mc/headless-plan', 'mc/headless-plan'],
      ['review', 'goal', 'mc/review-and-land', 'mc/review-and-land'],
      ['build', 'goal', 'mc/runner-sessions', 'mc/runner-sessions'],
      ['build', 'project', null, 'mc-ui'],
    ]);
    assert.ok(!('steps' in runner), 'the list is `sessions`');
    assert.deepEqual(runner.lanes.map((l) => l.session?.kind ?? null), ['build', 'build', 'review', 'plan', 'build', null]);
    for (const columns of [60, 80, 120]) {
      const programmes = goalsFor('mc/runner-sessions', 'mc/review-and-land', 'mc/headless-plan');
      const lines = renderPageLines(pageData({ runner, programmes }), { columns, now: NOW });
      assert.ok(lines.every((line) => width(line) <= columns));
      assert.match(lines.join('\n'), /5\/6 lanes/u);
      const activity = activityPage(pageData({ runner, programmes }), { columns, now: NOW });
      assert.match(activity.join('\n'), /pid 98765/u);
      // A goal's session is drawn once, under its goal, its kind first; a project's two sessions are MAINTENANCE rows, each once.
      for (const [name, kind] of [['runner-sessions', 'BUILD'], ['review-and-land', 'REVIEW'], ['headless-plan', 'PLAN']]) {
        const at = activity.findIndex((line) => new RegExp(`^ {10}\\d+ ${name}$`, 'u').test(line));
        assert.ok(at >= 0, `${columns}: goal ${name}`);
        const box = activity[at + 2].includes('criteria ') ? at + 3 : at + 2;
        assert.match(activity[box + 1], new RegExp(`● · ${kind} · `, 'u'), `${columns}: ${name} draws its ${kind} session`);
      }
      for (const name of ['docx-editor', 'mc-ui'])
        assert.equal(activity.filter((line) => line.startsWith(`      ${name}  build · open `)).length, 1, name);
    }
  });

  /**
   * A goal stacked over four pull requests draws one row for each under its running session, at every width, and no
   * row runs past the terminal (review of e942e30: the old PR column ran an 80-column row over its edge).
   */
  it('puts a goal\'s pull requests under its session, one row each, at 60, 80 and 120 columns', () => {
    const runner = runnerSection({
      runner: RUNNER,
      currents: [{ name: 'goal:p/docx-editor', kind: 'build', variant: 'goal', repo: 'memoro', lane: 0, tool: 'claude', model: 'sonnet',
        check_in_minutes: 60, check_ins: 1, pid: 4242, worktree: '/w/x', started: '2026-08-29T11:40:00Z' }],
      rows: ROWS,
      lanes: { lanes: 2 },
      now: NOW,
      alive: live,
    });
    const prs = [14709, 14710, 14711, 14712].map((number) => ({ repo: 'memoro', number }));
    const programmes = programmesSection({ goalRows: [{ ...goalRow('docx-editor', 'p', { repos: ['memoro'], running: true }), prs }] });
    for (const columns of [60, 80, 120]) {
      const lines = activityPage(pageData({ runner, programmes }), { columns, version: '0.7.11', now: NOW });
      for (const line of lines) assert.ok(width(line) <= columns, `${columns}: ${line}`);
      for (const number of [14709, 14710, 14711, 14712]) assert.equal(lines.filter((line) => line.includes(`memoro#${number}`)).length, 1, `${columns}: #${number}`);
    }
  });

  /**
   * The day counts outcomes per kind. A row under an old word is the build or
   * review it was; what is not a session of the runner's kinds — a merge
   * round, the helper — is `other`, and is not counted as a session.
   */
  it('counts the day per kind, reading old rows as the kinds they were', () => {
    const row = (kind, note, exit = '0') => ({ kind, note, exit });
    // The notes as run.js writes them: the exit word, then where the step stands.
    const day = dayByKind([
      row('step', 'success,built'), row('step', 'timeout,built'), row('build-project', 'success,merged'),
      row('step', 'success,blocked'), row('goal', 'stalled'), row('build-goal', 'no-json', '143'),
      row('review', 'success,queued'), row('review-goal', 'success'),
      row('plan', 'success,open'), row('merge', 'success,merged'), row('helper', 'success'),
    ]);
    const counted = (over) => ({
      sessions: 0, merged: 0, queued: 0, built: 0, open: 0, red: 0, blocked: 0, failed: 0, timeout: 0, other: 0, ...over,
    });
    // A session that timed out but left its step built counts where it left it.
    assert.deepEqual(day.build, counted({ sessions: 6, built: 2, merged: 1, blocked: 1, timeout: 1, failed: 1 }));
    assert.deepEqual(day.review, counted({ sessions: 2, queued: 1, other: 1 }));
    assert.deepEqual(day.plan, counted({ sessions: 1, open: 1 }));
    assert.equal(day.other, 2);
    const runner = runnerSection({ rows: ROWS, now: NOW, alive: () => false });
    runner.day.by_kind = day;
    const dayAt = (columns) => renderPageLines(pageData({ runner }), { columns, now: NOW, expand: true }).find((l) => /^ {4}24 h /u.test(l));
    const counts = '    24 h · build 6 (1 merged, 2 built, 1 blocked, 1 failed, 1 timed out) · review 2 (1 queued) · plan 1 (1 open) · other 2';
    // At the page's widest (160 columns) the row, at the indent every frame row has, has no room for the
    // cost's basis; the cost itself fits down to 138 columns.
    assert.equal(dayAt(160), `${counts} · ≈$4.78 list`);
    // Narrower, the cost gives way too, and the counts stay whole.
    assert.equal(dayAt(138), `${counts} · ≈$4.78 list`);
    assert.equal(dayAt(137), counts);
    assert.equal(dayAt(124), counts);
    // A repair session is counted after review, where finish was; the day
    // above has none, and prints none.
    runner.day.by_kind = dayByKind([row('review', 'success,queued'), row('repair', 'success,built')]);
    assert.match(dayAt(160), /· review 1 \(1 queued\) · repair 1 \(1 built\)/u);
  });

  // The section is the machine and nothing else now: a person's session is
  // not the runner's business and is not carried here at all.
  it('carries no session a person opened', () => {
    const runner = runnerSection({ runner: RUNNER, rows: ROWS, now: NOW, alive: live });
    assert.ok(!('foreground' in runner));
    assert.ok(!('live' in runner));
  });

  // `mc run` drives one lane per repository at the same time, so the section
  // is a list: one line for memoro's step and one for memoro-cli's.
  it('carries one step per lane when two lanes are running', () => {
    const runner = runnerSection({
      runner: RUNNER,
      currents: [CURRENT, {
        name: 'docx-editor', kind: 'step', repo: 'memoro', tool: 'claude', model: 'opus',
        check_in_minutes: 60, check_ins: 0, started: '2026-08-29T11:50:00Z', pid: 4243, worktree: '/w/docx-editor/memoro',
      }],
      rows: ROWS,
      now: NOW,
      alive: live,
    });
    assert.deepEqual(runner.sessions.map((step) => step.repo), ['memoro', 'memoro-cli']);
    assert.deepEqual(runner.sessions.map((step) => step.name), ['docx-editor', 'mc-ui']);
  });

  /**
   * A lane exists between steps as much as during one, and the section drew a
   * row only where there was a step — so a lane waiting for its next project
   * and a lane whose process had died were the same absence.
   */
  it('carries every lane, numbered through, whether or not it has a step', () => {
    const runner = runnerSection({
      runner: RUNNER, currents: [CURRENT], rows: ROWS, now: NOW, alive: live,
    });
    // The steps fill from the top: a running row is its step's repository, and
    // an idle one is only a number.
    assert.deepEqual(runner.lanes.map((lane) => [lane.number, lane.repo, lane.session?.name ?? null]),
      [[1, 'memoro-cli', 'mc-ui'], [2, null, null]]);
    // The step on the lane is the one in `steps`, not a copy of it: there is
    // one of it, so the two cannot come to disagree.
    assert.equal(runner.lanes[0].session, runner.sessions[0]);
    // The lanes are the total, whatever repositories there are: a lane file
    // names the repository of the session in it.
    assert.deepEqual(runnerSection({ runner: RUNNER, currents: [CURRENT], repos: [], now: NOW, alive: live })
      .lanes.map((lane) => lane.repo), ['memoro-cli', null]);
    assert.deepEqual(runnerSection({ repos: ['memoro'], lanes: { lanes: 1 }, now: NOW, alive: () => false })
      .lanes, [{ number: 1, repo: null, lane: null, state: 'idle', session: null }]);
  });

  /**
   * `mc run lanes 2` puts two loops on every repository, and each writes its
   * own current file — `current-memoro.json` for lane 0, `current-memoro-1.json`
   * for lane 1 (`paths.currentFor`, run.js). The section drew one row per
   * repository and found the first step for it, so the second lane's step was
   * never on the page: on 2026-09-11 memoro had two steps in flight and RUNNER
   * showed one of them, over an idle memoro-cli that read like the other half.
   */
  it('carries as many lanes as the runner can fill, and both steps of one repository', () => {
    const second = {
      name: 'docx-editor', kind: 'step', repo: 'memoro-cli', lane: 1, tool: 'claude', model: 'sonnet', advisor: 'opus',
      check_in_minutes: 60, check_ins: 0, started: '2026-08-29T11:50:00Z', pid: 4242, worktree: '/w/docx-editor/memoro-cli',
    };
    const runner = runnerSection({
      runner: RUNNER, currents: [CURRENT, second], repos: ['memoro', 'memoro-cli'],
      lanes: { lanes: 3 }, now: NOW, alive: live,
    });
    // Three lanes in total are three rows, whatever the repositories. Oldest
    // step first, so a row moves only when one above it ends.
    assert.deepEqual(runner.lanes.map((lane) => [lane.number, lane.repo, lane.lane, lane.session?.name ?? null]), [
      [1, 'memoro-cli', 0, 'mc-ui'], [2, 'memoro-cli', 1, 'docx-editor'], [3, null, null, null],
    ]);
    assert.deepEqual(runner.setting, { lanes: 3 });
    // What the step is running on rides along: the advisor is on the row.
    assert.equal(runner.sessions.find((step) => step.name === 'docx-editor').advisor, 'opus');
    // A file past the setting is still a lane: the runner was started under a
    // higher count than the file holds now, and the file is the fact.
    const wider = runnerSection({
      runner: RUNNER, currents: [second], repos: ['memoro-cli'], lanes: { lanes: 1 }, now: NOW, alive: live,
    });
    assert.deepEqual(wider.lanes.map((lane) => [lane.number, lane.session?.name ?? null]), [[1, 'docx-editor']]);
    const over = runnerSection({
      runner: RUNNER, currents: [CURRENT, second], repos: ['memoro-cli'], lanes: { lanes: 1 }, now: NOW, alive: live,
    });
    assert.equal(over.lanes.length, 2, 'a step past the setting still has its row');


    // The step is on a goal: its activity is drawn under it, with the advisor. One that is on no goal is a MAINTENANCE row.
    const bare = renderPageLines(pageData({ runner }), { columns: 120, now: NOW, expand: true, overview: true }).join('\n');
    assert.match(bare, /^ {6}docx-editor {2}build · open 10 min · claude · sonnet · on no goal of a programme$/mu);
    for (const session of runner.sessions) session.goal = `p/${session.name}`;
    const programmes = goalsFor('p/docx-editor', 'p/mc-ui');
    const lines = renderPageLines(pageData({ runner, programmes }), { columns: 120, now: NOW, expand: true });
    assert.match(activityPage(pageData({ runner, programmes }), { columns: 120, now: NOW }).join('\n'), /BUILD · 10 min · claude · sonnet/u);
    assert.match(activityPage(pageData({ runner, programmes }), { columns: 120, now: NOW }).join('\n'), /opus advisor/u);
    assert.match(lines.join('\n'), /2\/3 lanes/u);
    assert.doesNotMatch(lines.join('\n'), /^ +3 +idle$/mu);
  });

  // step-credits: a lane on the API credit says so beside tool and model; one
  // on the plan, or a lane file from before billing was recorded, says nothing.
  it('shows credits beside tool and model for a lane on credits, and nothing for plan', () => {
    const lane = (billing) => ({
      name: 'docx-editor', kind: 'step', repo: 'memoro-cli', lane: 0, tool: 'claude', model: 'sonnet',
      check_in_minutes: 60, check_ins: 0, started: '2026-08-29T11:50:00Z', pid: 4242, worktree: '/w/docx-editor/memoro-cli',
      ...(billing === undefined ? {} : { billing }),
    });
    const rowFor = (billing) => {
      const runner = runnerSection({ runner: RUNNER, currents: [lane(billing)], repos: ['memoro-cli'], now: NOW, alive: live });
      for (const session of runner.sessions) session.goal = 'p/docx-editor';
      return { runner, row: strip(rowWith(paintedPage(pageData({ runner, programmes: goalsFor('p/docx-editor') }), { overview: true, expand: true }), '● · BUILD · ')) };
    };
    const credits = rowFor('credits');
    assert.equal(credits.runner.sessions[0].billing, 'credits');
    assert.match(credits.row, /sonnet · credits/u);
    for (const billing of ['plan', undefined]) {
      const plain = rowFor(billing);
      assert.equal(plain.runner.sessions[0].billing, billing ?? null);
      assert.match(plain.row, /sonnet/u);
      assert.doesNotMatch(plain.row, /credits/u);
    }
  });

  // Legacy lane records identify their runner until a child PID is recorded.
  it('summarizes occupied lanes at MC and retains activity without a duplicate session section', () => {
    const runner = runnerSection({ runner: RUNNER, currents: [CURRENT], rows: ROWS, now: NOW, alive: live });
    const lines = paintedPage(pageData({ runner }));
    for (const session of runner.sessions) session.goal = 'p/mc-ui';
    const programmes = goalsFor('p/mc-ui');
    assert.match(paintedPage(pageData({ runner, programmes }), { overview: true, expand: true }).map(strip).join('\n'), /BUILD · 20 min/u);
    assert.match(lines.map(strip).join('\n'), /1\/2 lanes/u);
    assert.match(paintedPage(pageData({ runner, programmes }), { overview: true, expand: true }).map(strip).join('\n'), /runner pid 4242/u);
    assert.doesNotMatch(lines.map(strip).join('\n'), /SESSIONS/u);
    assert.match(paintedPage(pageData()).map(strip).join('\n'), /runner not running.*mc run starts it/u);
  });

  /**
   * On 2026-09-20 a locked keychain made every `gh pr list` hang and the page
   * showed nothing of it. The round's `github.json` names each repository it
   * cannot ask; the section draws one line per repository while it does, with
   * the command that fixes it, and none once the round has asked again.
   */
  it('says which repository GitHub cannot be asked about, since when, and what fixes it', () => {
    const failing = (cause) => ({
      memoro: { since: '2026-08-29T08:20:00Z', last: '2026-08-29T11:50:00Z', attempts: 6, error: 'gh: timed out', cause },
    });
    const keychain = runnerSection({ runner: RUNNER, now: NOW, alive: live, github: failing('keychain') });
    assert.deepEqual(keychain.github.map((g) => [g.repo, g.since, g.cause, g.fix, g.next_ask]),
      [['memoro', '2026-08-29T08:20:00Z', 'keychain', 'security unlock-keychain', '2026-08-29T12:05:00Z']]);
    assert.ok(paintedPage(pageData({ runner: keychain })).some((line) => strip(line)
      === '    GitHub unreachable for memoro since 08:20Z (keychain locked) — run: security unlock-keychain'));

    const token = runnerSection({ runner: RUNNER, now: NOW, alive: live, github: failing('token') });
    assert.ok(paintedPage(pageData({ runner: token })).some((line) => strip(line)
      === '    GitHub unreachable for memoro since 08:20Z (gh token invalid) — run: gh auth login -h github.com'));

    // No diagnosis: the error is the reason, and no command is guessed at.
    const unknown = runnerSection({ runner: RUNNER, now: NOW, alive: live, github: failing(null) });
    assert.ok(paintedPage(pageData({ runner: unknown })).some((line) => strip(line)
      === '    GitHub unreachable for memoro since 08:20Z (gh: timed out)'));

    // Asked again and answered: the file is gone, and so is the line.
    const answered = runnerSection({ runner: RUNNER, now: NOW, alive: live, github: null });
    assert.deepEqual(answered.github, []);
    assert.ok(!paintedPage(pageData({ runner: answered })).some((line) => /GitHub unreachable/u.test(strip(line))));
  });

  // The runner's disk.json is a historical refusal. diskSummary alone decides
  // current text and the page-wide pause, while the old record stays named.
  it('shows only fresh disk state after recovery, at admission pressure, and when measurement fails', () => {
    const oldLine = 'disk: 25.3 GB free — no session started';
    const saved = {
      at: '2026-08-29T11:50:00Z', free_bytes: 25.3e9, line: oldLine,
      reason: 'below 30 GB admission threshold',
    };
    const state = {
      status: 'pressure', cooldown_until: '2026-08-29T11:59:00Z',
      last_refusal: { at: saved.at, available_bytes: saved.free_bytes, reason: saved.reason },
      last_cleanup: { at: '2026-08-29T11:40:00Z', trigger: 'monitor', outcome: 'shortfall', measured_delta_bytes: 1e9, estimate_bytes: 9e9, failed: true },
    };
    const read = (value) => () => JSON.stringify(value);
    const summary = (free, value = state) => diskSummary({ path: '/w/runner/scratch', stateDir: '/w/runner', read: read(value), freeBytes: () => free, nowMs: NOW.getTime() });
    const model = (free, value = state) => runnerSection({ runner: RUNNER, now: NOW, alive: live, disk: saved, pressure: summary(free, value) });
    const rows = (runner) => paintedPage(pageData({ runner })).map(strip).filter((row) => /disk:|New sessions paused/u.test(row)).map((row) => row.trim());

    const recovered = model(39.5e9);
    assert.deepEqual(rows(recovered), ['disk: 39.5 GB free (measured) — healthy; cleanup below 30.0 GB, reserve 20.0 GB']);
    assert.deepEqual(recovered.disk, { last_refusal: saved }, 'runner refusal remains clearly historical structured data');
    assert.equal(recovered.pressure.last_refusal.available_bytes, 25.3e9);
    assert.equal(recovered.pressure.last_cleanup.failed, true);

    const boundary = model(20e9);
    assert.equal(boundary.pressure.status, 'pressure', '20 GB is cleanup pressure');
    assert.equal(boundary.pressure.admission_blocked, false, '20 GB is admitted');
    assert.deepEqual(rows(boundary), ['disk: 20.0 GB free (measured) — cleanup below 30.0 GB; new work allowed at 20.0 GB']);

    const cleanupOnly = model(25e9);
    assert.equal(cleanupOnly.pressure.admission_blocked, false);
    assert.deepEqual(rows(cleanupOnly), ['disk: 25.0 GB free (measured) — cleanup below 30.0 GB; new work allowed at 20.0 GB']);

    const pressed = model(16e9);
    assert.deepEqual(rows(pressed), [
      'New sessions paused — low disk space',
      'disk: 16.0 GB free (measured) — below 20.0 GB: new sessions, deploys and Docker starts wait',
    ]);
    assert.equal(pressed.pressure.last_refusal.available_bytes, 25.3e9, 'old refusal differs from current measured bytes');

    const unknown = model(null);
    assert.deepEqual(rows(unknown), [
      'New sessions paused — low disk space',
      'disk: free space could not be measured — new sessions, deploys and Docker starts are refused',
    ]);
  });

  // Current line only, with a future retry time only while it remains active.
  it('shows current disk text and only a future retry time, retaining pass history as structured data', () => {
    const state = {
      status: 'pressure', shortfall_bytes: 14e9, cooldown_until: '2026-08-29T12:05:00.000Z',
      last_cleanup: { at: '2026-08-29T12:00:00.000Z', trigger: 'monitor', outcome: 'shortfall', measured_delta_bytes: 1e9, estimate_bytes: 9e9, failed: false },
    };
    const read = (value) => () => JSON.stringify(value);
    const summary = (free, value) => diskSummary({ path: '/w/runner/scratch', stateDir: '/w/runner', read: read(value), freeBytes: () => free, nowMs: NOW.getTime() });
    const rows = (pressure) => paintedPage(pageData({ runner: runnerSection({ runner: RUNNER, now: NOW, alive: live, pressure }) })).map(strip).filter((row) => /disk:/u.test(row)).map((row) => row.trim());

    assert.deepEqual(rows(summary(45.29e9, null)), ['disk: 45.2 GB free (measured) — healthy; cleanup below 30.0 GB, reserve 20.0 GB']);
    assert.deepEqual(rows(summary(16e9, state)), [
      'disk: 16.0 GB free (measured) — below 20.0 GB: new sessions, deploys and Docker starts wait',
      'disk: next pass after 2026-08-29T12:05Z',
    ]);
    assert.deepEqual(rows(summary(33e9, state)), ['disk: 33.0 GB free (measured) — healthy; cleanup below 30.0 GB, reserve 20.0 GB']);
    assert.deepEqual(rows(summary(16e9, { ...state, cooldown_until: '2026-08-29T11:59:00.000Z' })), [
      'disk: 16.0 GB free (measured) — below 20.0 GB: new sessions, deploys and Docker starts wait',
    ], 'expired cooldown is absent');
    assert.equal(rows(summary(null, state))[0], 'disk: free space could not be measured — new sessions, deploys and Docker starts are refused');
  });

  // The runner's `memory.json`, the same way, beside the disk line.
  it('says the runner starts no step while memory is short, and only while the runner lives', () => {
    const line = 'memory: 12% free, below 20% — no step started';
    const memory = { at: '2026-08-29T11:50:00Z', free_percent: 12, line };
    const short = runnerSection({ runner: RUNNER, now: NOW, alive: live, memory });
    assert.equal(short.memory.line, line);
    assert.ok(paintedPage(pageData({ runner: short })).some((row) => strip(row).trim() === line));
    const room = runnerSection({ runner: RUNNER, now: NOW, alive: live, memory: null });
    assert.equal(room.memory, null);
    assert.ok(!paintedPage(pageData({ runner: room })).some((row) => /memory:/u.test(strip(row))));
    const gone = runnerSection({ runner: RUNNER, now: NOW, alive: () => false, memory });
    assert.ok(!paintedPage(pageData({ runner: gone })).some((row) => /memory:/u.test(strip(row))));
  });
});

/**
 * What is in production, drawn from the two readings that know it: the row
 * `mc deploy` wrote and the `/api/version` the helper cached. Fixtures only —
 * the page fetches nothing.
 */
describe('DEPLOY', () => {
  const SHA = '1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9012';
  const OTHER = 'b3e65b6c5d4e3f2a1b0c9d8e7f6a5b4c3d2e1f00';
  const DEPLOYED = {
    started: '2026-08-29T09:40:00Z', ended: '2026-08-29T10:00:00Z', sha: SHA, build: '813',
    holder: 'martin@laptop', outcome: 'deployed', live_commit: SHA, live_build: '813',
    stopped_at: '', note: '',
  };
  const version = (commit, ageSeconds = 3600) => ({
    commit, short: commit.slice(0, 7), build: 23533, build_time: '2026-08-29T10:00:00Z',
    fetched: new Date(NOW.getTime() - ageSeconds * 1000).toISOString(), age_seconds: ageSeconds,
  });
  const section = (over = {}) => runnerSection({
    rows: [], now: NOW, alive: () => false, deploy: DEPLOYED, attempt: DEPLOYED, live: version(SHA), ...over,
  }).production;
  const line = (over = {}, at = {}) => paintedPage(pageData({ runner: runnerSection({ rows: [], now: NOW,
    alive: () => false, deploy: DEPLOYED, attempt: DEPLOYED, live: version(SHA), ...over }) }), at).join('\n');

  it('is the last deployed row, with its age — and the holder is not on the row', () => {
    const p = section();
    assert.equal(p.short, '1a2b3c4');
    assert.equal(p.build, '813');
    assert.equal(p.holder, 'martin@laptop');
    assert.equal(p.age_seconds, 7200);
    assert.equal(p.differs, false);
    assert.equal(p.running, null);
    assert.match(strip(line()), /RECORDED + 1a2b3c4 · deployed 2 h ago/u);
    // The holder is on the object and in `mc status`, and not on the line: it
    // is a hostname, it is bookkeeping, and it was being spent before what is
    // wrong (2026-09-06).
    assert.doesNotMatch(strip(line()), /martin@laptop/u);
  });

  it('says on the RECORDED line what the check after the deploy found, in the words mc deploy and the digest use', () => {
    const at = '2026-08-29T10:40:00Z';
    const cases = [
      [{ check: 'green', check_at: at, check_why: '' }, {}, /RECORDED + 1a2b3c4 · deployed 2 h ago · checked green$/u],
      [{ check: 'red', check_at: at, check_why: 'suites: api (exit 1) red' }, {}, /RECORDED + 1a2b3c4 · deployed 2 h ago · check red: suites: api \(exit 1\) red$/u],
      [{ check: 'could-not-run', check_at: at, check_why: 'version: production is at b3e65b6' }, {}, /· check could not run: version: production is at b3e65b6$/u],
      [{}, { checking: { started: DEPLOYED.started } }, /· checking$/u],
      [{}, {}, /· not checked$/u],
    ];
    for (const [cells, over, expected] of cases) {
      const deploy = { ...DEPLOYED, ...cells };
      const p = section({ deploy, attempt: deploy, ...over });
      assert.equal(p.check, cells.check || '');
      assert.equal(p.check_why, cells.check_why || '');
      const recorded = strip(line({ deploy, attempt: deploy, ...over })).split('\n').map((row) => row.replace(/[│ ]+$/u, '').replace(/^[│ ]+/u, '')).find((row) => /^RECORDED/u.test(row));
      assert.match(recorded, expected);
    }
    // A red is yellow-red on that line and nothing else on the page changes: no mismatch, no failure frame.
    const red = line({ deploy: { ...DEPLOYED, check: 'red', check_why: 'database: down' }, attempt: { ...DEPLOYED, check: 'red', check_why: 'database: down' } });
    assert.match(rowWith(red.split('\n'), 'check red'), /\x1b\[31m/u);
    assert.doesNotMatch(strip(red), /ATTEMPT|version mismatch/u);
    // A check in flight belongs to the deploy it is checking, not to a later one.
    assert.equal(section({ checking: { started: '2026-08-28T00:00:00Z' } }).checking, false);
  });

  it('removes successful deploy frames and shows pids only for a live attempt', () => {
    const done = { ...DEPLOYED, pid: '84970' };
    const text = strip(line({ deploy: done, attempt: done }));
    assert.match(text, /RECORDED +1a2b3c4/u);
    assert.equal(text.includes('ATTEMPT'), false);
    assert.equal(text.includes('pid 84970'), false);
    assert.equal(text.includes('[━━━━]'), false);
    const failed = { ...done, sha: OTHER, outcome: 'failed', stopped_at: 'wrangler deploy' };
    const red = line({ attempt: failed });
    assert.match(strip(red), /ATTEMPT +b3e65b6 · failed/u);
    assert.match(strip(red), /wrangler deploy/u);
    assert.match(rowWith(red.split('\n'), '╭'), /\x1b\[31m/u);
    assert.doesNotMatch(strip(red), /pid 84970/u);
    const running = { ...failed, outcome: 'running', ended: '', stopped_at: '' };
    assert.match(strip(line({ attempt: running, alive: () => true })), /pid 84970/u);
    assert.doesNotMatch(strip(line({ attempt: running, alive: () => false })), /pid 84970/u);
    assert.doesNotMatch(strip(line({ deploy: done, attempt: done })), /ATTEMPT/u);
  });

  it('uses deploy verification when the cached version predates the deploy, preserving later mismatch evidence', () => {
    const stale = version(OTHER, 4 * 3600);
    const p = section({ live: stale });
    assert.equal(p.live.commit, SHA);
    assert.equal(p.live.build, '813');
    assert.equal(p.live.source, 'deploy');
    assert.equal(p.differs, false);
    assert.doesNotMatch(strip(line({ live: stale })), /version mismatch/u);
    assert.match(strip(line({ live: stale })), /LIVE +1a2b3c4 · verified by deploy/u);
    assert.equal(section({ live: null }).live.commit, SHA);
    // A cache read during or after the deploy may be newer than its actual
    // live verification. End time alone cannot establish their order.
    for (const ageSeconds of [3600, 2 * 3600 + 10 * 60]) {
      const newer = section({ live: version(OTHER, ageSeconds) });
      assert.equal(newer.live.commit, OTHER);
      assert.equal(newer.differs, true);
    }
    const unverified = { ...DEPLOYED, live_commit: '', live_build: '' };
    assert.equal(section({ deploy: unverified, attempt: unverified, live: stale }).live.commit, OTHER);
    assert.equal(section({ deploy: unverified, attempt: unverified, live: stale }).differs, true);
  });

  /**
   * The two readings are the same commit at different lengths — `deploys.tsv`
   * writes the whole 40 characters and `/api/version` answers 7 — and `!==`
   * called every deploy this machine ever made a mismatch, in bold yellow, with
   * the same `919de24` printed on both sides of it.
   */
  it('does not call two shas that are the same commit a mismatch', () => {
    assert.equal(section({ live: version(SHA.slice(0, 7)) }).differs, false);
    assert.equal(section({ live: version(SHA.slice(0, 12)) }).differs, false);
    assert.equal(section({ live: version(SHA) }).differs, false);
    assert.equal(section({ live: version(OTHER.slice(0, 7)) }).differs, true);
    // Below git's own abbreviation a prefix matches too much to mean anything,
    // so nothing is compared and the two readings stand as they are.
    assert.equal(section({ live: version('1a2b3c') }).differs, true);
    assert.ok(!strip(line({ live: version(SHA.slice(0, 7)) })).includes('production answers'));
  });

  it('says in yellow when /api/version names another sha than the row', () => {
    const p = section({ live: version(OTHER) });
    assert.equal(p.differs, true);
    const drawn = line({ live: version(OTHER) });
    assert.match(strip(drawn), /LIVE + b3e65b6 · observed 60 min ago/u);
    assert.match(strip(drawn), /RECORDED + 1a2b3c4/u);
    assert.match(strip(drawn), /version mismatch/u);
    assert.match(rowWith(drawn.split('\n'), 'version mismatch'), /\x1b\[33m/u);
  });

  it('carries a deploy that is running now, and calls one that never came back late', () => {
    const started = new Date(NOW.getTime() - 5 * 60 * 1000).toISOString();
    const fresh = section({ attempt: { ...DEPLOYED, started, ended: '', sha: OTHER, outcome: 'running' } });
    assert.equal(fresh.running.short, 'b3e65b6');
    assert.equal(fresh.running.late, false);
    assert.match(strip(line({ attempt: { ...DEPLOYED, started, ended: '', sha: OTHER, outcome: 'running' } })),
      /ATTEMPT + b3e65b6 · running · 5 min ago *│\n +│ \[····\] · progress unknown/u);

    const old = { ...DEPLOYED, started: '2026-08-29T08:00:00Z', ended: '', sha: OTHER, outcome: 'running' };
    assert.equal(section({ attempt: old }).running.late, true);
    assert.match(strip(line({ attempt: old })), /ATTEMPT + b3e65b6 · no end recorded · 4 h ago/u);
  });

  /**
   * The deploy's preparation runs in a process of its own (2026-11-14: it died
   * with an SSH connection when it ran in the page's). The panel shows it while
   * it runs, with its stage, and says plainly when it was interrupted.
   */
  it('shows a deploy preparation in flight with its stage, and an interrupted one as such', () => {
    const started = new Date(NOW.getTime() - 7 * 60 * 1000).toISOString();
    const record = { schema: 'mc-deploy-prepare', sha: OTHER, pid: 5151, started, stage: 'suites' };
    const running = section({ preparation: record, alive: (pid) => pid === 5151 });
    assert.equal(running.preparation.state, 'running');
    assert.equal(running.preparation.short, 'b3e65b6');
    assert.equal(running.preparation.stage_words, 'the suites against a local server');
    const text = strip(line({ preparation: record, alive: (pid) => pid === 5151 }));
    assert.match(text, /PREPARING b3e65b6 · the suites against a local server · started 7 min ago · pid 5151/u);
    assert.doesNotMatch(text, /no deploy running/u, 'a preparation in flight is not idle');

    const gone = strip(line({ preparation: record, alive: () => false }));
    assert.match(gone, /PREPARATION INTERRUPTED b3e65b6 · `mc deploy` starts a new one/u);

    const done = { ...record, stage: 'done', ended: NOW.toISOString(), result: { full: { state: 'green' } } };
    assert.match(strip(line({ preparation: done, alive: () => false })), /PREPARED + b3e65b6 · done, `mc deploy` ships it/u);
    assert.equal(section({ preparation: null }).preparation, null);

    const holds = 'production holds b3e65b6, green 04:12 — 9 newer commits on main are not in it';
    assert.match(strip(line({ preparation: { ...record, holds }, alive: (pid) => pid === 5151 })), /production holds b3e65b6, green 04:12 — 9 newer commits/u);
  });

  it('says the standing deploy in the terminal\'s words until it has shipped', () => {
    const waiting = 'nothing green is newer than live 9f8e7d6 — joining the round at 1a2b3c4, test 1 of 3; it ships by itself if it turns green';
    const standing = { state: 'waiting', typed_at: '2026-08-29T11:00:00Z', lines: [waiting] };
    const text = strip(line({ standing })).replace(/[│\s]+/gu, ' ');
    assert.ok(text.includes(waiting), text);
    assert.doesNotMatch(text, /no deploy running/u, 'a standing deploy is not idle');

    const nothing = 'nothing shipped: the round ended without green after 3 tests — tests/lib/money.test.js';
    const ended = { ...standing, state: 'nothing', lines: [waiting, nothing], ended_at: '2026-08-29T11:20:00Z' };
    assert.deepEqual(section({ standing: ended }).standing, { state: 'nothing', line: nothing });
    const later = { ...DEPLOYED, started: '2026-08-29T11:30:00Z' };
    assert.equal(section({ standing: ended, attempt: later }).standing, null);
    assert.equal(section({ standing: { ...standing, state: 'shipped' } }).standing, null);
  });

  /**
   * deploy-gate-red-is-mended: a refusal says what the suite stated and where its whole output is,
   * a preparation that did not finish says where the suites' output is, and an older row or record
   * (no note, no path) is drawn as it always was.
   */
  it('shows what a refusal said and where the whole output is; an old row and an old record show neither', () => {
    const path = '/home/martin/mc/runner/deploy-prepare/2026-11-16T04-00/msr-performance.log';
    const refused = { ...DEPLOYED, started: '2026-08-29T11:00:00Z', ended: '2026-08-29T11:01:00Z', sha: OTHER, outcome: 'refused',
      stopped_at: 'gate', note: 'suite msr-performance failed (exit 1): mobile-constrained: long task 60 ms, bound 50 ms', output_path: path };
    const p = section({ attempt: refused });
    assert.equal(p.attempt.note, refused.note);
    assert.equal(p.attempt.output_path, path);
    const text = strip(line({ attempt: refused }));
    assert.match(text, /suite msr-performance failed \(exit 1\): mobile-constrained: long task 60 ms, bound 50 ms/u);
    assert.match(text, /whole output: \/home\/martin\/mc\/runner\/deploy-prepare\/2026-11-16T04-00\/msr-performance\.log/u);

    // A note that already carries the path is not followed by it again.
    const said = strip(line({ attempt: { ...refused, note: `${refused.note}; whole output: ${path}` } }));
    assert.equal(said.split('whole output:').length - 1, 1, said);

    const old = { ...refused, note: '', output_path: '' };
    delete old.output_path;
    const older = strip(line({ attempt: old }));
    assert.match(older, /ATTEMPT + b3e65b6 · refused/u);
    assert.doesNotMatch(older, /whole output/u);
    assert.equal(section({ attempt: old }).attempt.output_path, null);

    const started = new Date(NOW.getTime() - 7 * 60 * 1000).toISOString();
    const gone = { schema: 'mc-deploy-prepare', sha: OTHER, pid: 5151, started, stage: 'suites', output_dir: '/home/martin/mc/runner/deploy-prepare/2026-11-16T04-00' };
    assert.match(strip(line({ preparation: gone, alive: () => false })), /whole output of each suite: \/home\/martin\/mc\/runner\/deploy-prepare\/2026-11-16T04-00/u);
    const record = { ...gone }; delete record.output_dir;
    const bare = strip(line({ preparation: record, alive: () => false }));
    assert.match(bare, /PREPARATION INTERRUPTED/u);
    assert.doesNotMatch(bare, /whole output/u);
  });

  it('says on the page that the full run cannot start, what held it and that a repair is queued', () => {
    const entry = { id: 'r1', state: 'queued', rows: [{ started: '2026-11-16T04:00:00.000Z', origin: 'full-run', repo: 'memoro',
      holders: [{ pid: 4711, command: 'secret-tool lookup', cwd: '/work/full/src' }] }] };
    const deploy_mend = { error: null, state: entry.state, line: deployMendLine(entry), reason: null, session_log: null };
    const text = strip(renderPageLines(pageData({ checks: { repos: [], main_mend: [], deploy_mend } }), { columns: 160, version: '0.7.11', now: NOW }).join('\n'));
    assert.match(text, /full run of memoro cannot start: pid 4711 \(secret-tool lookup\) standing in \/work\/full\/src; repair queued/u);
  });

  it('shows a gate round that died without an end as interrupted', () => {
    const interrupted = [{ repo: 'memoro', mode: 'check', pid: 2836246, prs: [], started: '2026-08-29T10:00:00Z', ended: '2026-08-29T11:50:00Z', reason: 'process 2836246 ended without an end record' }];
    const p = section({ interrupted });
    assert.equal(p.interrupted[0].pid, 2836246);
    assert.match(strip(line({ interrupted })), /interrupted gate round · memoro check · pid 2836246 ended without an end record · started 2 h ago/u);
    assert.deepEqual(section({ interrupted: [] }).interrupted, []);
  });

  it('reads a running deploy\'s pid from the record: alive is running however long, gone is late at once', () => {
    const started = new Date(NOW.getTime() - 5 * 60 * 1000).toISOString();
    const row = { ...DEPLOYED, started: '2026-08-29T08:00:00Z', ended: '', sha: OTHER, outcome: 'running', pid: '4242' };
    const alive = (pid) => pid === 4242;
    assert.equal(section({ attempt: row, alive }).running.late, false);
    assert.equal(section({ attempt: row, alive }).running.pid, 4242);
    assert.match(strip(line({ attempt: row, alive })), /pid 4242/u);
    assert.match(strip(line({ attempt: row, alive })), /ATTEMPT + b3e65b6 · running · 4 h ago · pid 4242/u);
    assert.equal(section({ attempt: { ...row, started }, alive: () => false }).running.late, true);

    // The first deploy there ever was, with nothing collected: still drawn.
    const first = section({ deploy: null, live: null, attempt: { ...row, started }, alive });
    assert.equal(first.running.short, 'b3e65b6');
    const drawn = paintedPage(pageData({
      runner: runnerSection({ rows: [], now: NOW, deploy: null, attempt: { ...row, started }, live: null, alive }),
    }));
    assert.match(strip(drawn.join('\n')), /ATTEMPT + b3e65b6 · running · 5 min ago · pid 4242/u);
  });

  /**
   * The width goes to what is wrong. `Deploy source preflight` — the one word
   * on the row that says where to look — was being clipped off the end at 100
   * columns while `by martin@laptop` sat in the middle of the line (2026-09-06).
   */
  it('says a deploy failed after the last good one, and where it stopped', () => {
    const failed = {
      ...DEPLOYED, started: '2026-08-29T11:00:00Z', ended: '2026-08-29T11:30:00Z', sha: OTHER,
      outcome: 'failed', live_commit: '', stopped_at: 'Deploy source preflight',
    };
    assert.equal(section({ attempt: failed }).failed.stopped_at, 'Deploy source preflight');
    for (const columns of [100, 120]) {
      assert.match(strip(line({ attempt: failed }, { columns })),
        /ATTEMPT + b3e65b6 · failed · 30 min ago *│\n +│ \[····\] · Deploy source preflight/u);
    }
  });

  it('retains a failed or refused first attempt even without a production reading', () => {
    for (const outcome of ['failed', 'refused']) {
      const attempt = { ...DEPLOYED, outcome, stopped_at: 'source preflight' };
      const p = section({ deploy: null, live: null, attempt });
      assert.equal(p.attempt.outcome, outcome);
      const text = strip(line({ deploy: null, live: null, attempt }));
      assert.match(text, /LIVE + unknown/u);
      assert.ok(text.includes(outcome));
      assert.match(text, /source preflight/u);
    }
  });

  it('says what production answers when mc has deployed nothing, and nothing at all when neither knows', () => {
    const p = section({ deploy: null, attempt: null });
    assert.equal(p.sha, null);
    assert.equal(p.differs, false, 'there is no row to differ from');
    assert.match(strip(line({ deploy: null, attempt: null })),
      /LIVE + 1a2b3c4 · observed 60 min ago/u);

    assert.equal(section({ deploy: null, attempt: null, live: null }), null);
    const quiet = paintedPage(pageData({ runner: runnerSection({ rows: [], now: NOW, alive: () => false }) }));
    assert.equal(quiet.filter((row) => strip(row).includes('production')).length, 0,
      'a machine that has never deployed and never collected says nothing about production');
    // The section is there all the same, as the desks are: one of it, always.
    assert.match(strip(rowWith(quiet, 'DEPLOY ·')), /^ {4}DEPLOY · memoro/u);
  });
});

describe('LANGUAGE — the cached readings, the last run, and an open gap', () => {
  const READ = (over = {}) => ({
    lang: 'sv', read_at: '2026-08-29T10:00:00Z', unresolved: 0, without_usable: 0, waiting_rows: 0, forms: 120000, ...over,
  });
  const LAST = {
    manifest: 'sv-forms-cutover', lang: 'sv', outcome: 'stopped', started: '2026-08-29T09:00:00Z',
    ended: '2026-08-29T11:00:00Z', dry_run: false,
  };
  const drawn = (language) => paintedPage(pageData({ language }));

  it('is not drawn when there is nothing to say — the empty page gains no line', () => {
    const empty = renderPageLines(pageData(), { columns: 120, now: NOW });
    const quiet = renderPageLines(pageData({
      language: { languages: [READ()], last_run: null, open_gap: null },
    }), { columns: 120, now: NOW });
    assert.ok(!empty.some((line) => line.includes('LANGUAGE')));
    assert.deepEqual(quiet, empty, 'a fresh reading with nothing waiting says nothing');
    // And a page without the key at all — an older `--json` — draws the same.
    const { language: _, ...without } = pageData();
    assert.deepEqual(renderPageLines(without, { columns: 120, now: NOW }), empty);
  });

  it('omits language readings and runs from the work panels, including stale readings', () => {
    const lines = drawn({ languages: [READ({ lang: 'fr', read_at: '2026-08-20T10:00:00Z' }), READ({ waiting_rows: 724 })], last_run: LAST });
    assert.doesNotMatch(lines.map(strip).join('\n'), /LANGUAGE|rows waiting|read 9 d ago|last run sv-forms/u);
  });

  it('puts one red line above every section while a run is stopped inside a gap', () => {
    const lines = drawn({
      languages: [],
      last_run: LAST,
      open_gap: { manifest: 'sv-forms-cutover', act: 'purge-wiktionary-forms', says: 'sv has no forms', started: LAST.started },
    });
    const gap = rowWith(lines, 'mc language resume');
    assert.equal(strip(gap), '  language: sv-forms-cutover stopped after purge-wiktionary-forms — sv has no forms · mc language resume');
    assert.equal(signature(gap), 'red+bold');
    // Above every section of the overview and of the operations view alike.
    const home = paintedPage(pageData({ programmes: goalsFor('p/g'), language: { languages: [], last_run: LAST, open_gap: { manifest: 'sv-forms-cutover', act: 'purge-wiktionary-forms', says: 'sv has no forms', started: LAST.started } } }), { overview: true });
    assert.ok(home.indexOf(rowWith(home, 'mc language resume')) < home.findIndex((line) => strip(line).startsWith('      p  ')), 'above the first programme');
    assert.ok(lines.indexOf(gap) < lines.findIndex((line) => strip(line).startsWith('  ┌─ MERGE & DEPLOY')), 'above the panels');
  });

  it('is gathered from the cache and the run records, offline', async () => {
    const root = mkdtempSync(join(tmpdir(), 'mc-page-language-'));
    const env = { MC_WORK_ROOT: root, MC_HOME: root };
    const dir = join(root, 'runner', 'log', 'language');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'status-sv.json'), JSON.stringify({
      lang: 'sv',
      at: '2026-08-29T10:00:00Z',
      reads: {
        selectors: { ok: true, unresolved: 3, without_usable: 40 },
        forms: { ok: true, forms: 120000 },
        grammar: { ok: true, status: 'ready', waiting: 724 },
        anchors: { ok: false, exit: 1 },
      },
    }));
    const run = startRun({ manifest: 'sv-forms-cutover', lang: 'sv', started: '2026-08-29T09:00:00Z' }, env);
    const row = actStart(run, {
      id: 'purge-wiktionary-forms', phase: 'execute', opens_gap: { until: 'ingest-saldo', says: 'sv has no forms' },
    }, env);
    actEnd(run, row, { outcome: 'done' }, env);
    endRun(run, { outcome: 'stopped' }, env);

    const data = await collectPage({
      claudeSettings: () => null,
      env,
      now: NOW,
      repos: [],
      offline: true,
      exec: async () => ({ ok: false, stdout: '' }),
      run: () => ({ status: 1, stdout: '' }),
      git: () => null,
      checkout: null,
      cache: {
        loadPrs: () => ({ prs: [], fetched: null, age_seconds: null }),
        savePrs: () => { throw new Error('savePrs on the offline page'); },
      },
    });
    assert.deepEqual(data.language.languages, [{
      lang: 'sv', read_at: '2026-08-29T10:00:00Z', unresolved: 3, without_usable: 40, waiting_rows: 724, forms: 120000,
    }]);
    assert.equal(data.language.last_run.manifest, 'sv-forms-cutover');
    assert.equal(data.language.last_run.outcome, 'stopped');
    assert.deepEqual(
      { ...data.language.open_gap, started: undefined },
      { manifest: 'sv-forms-cutover', act: 'purge-wiktionary-forms', says: 'sv has no forms', started: undefined },
    );
    assert.match(renderPage(data, { columns: 120, now: NOW }), /^ {2}language: sv-forms-cutover stopped after purge-wiktionary-forms — sv has no forms · mc language resume$/mu);
  });
});

describe('collectPage — a deploy preparation and a round that lost its process', () => {
  it('finds the preparation record again and settles a dead round as interrupted, from disk', async () => {
    const root = mkdtempSync(join(tmpdir(), 'mc-page-prepare-'));
    const env = { MC_WORK_ROOT: root, MC_HOME: root };
    try {
      mkdirSync(join(root, 'runner'), { recursive: true });
      const started = new Date(NOW.getTime() - 4 * 60 * 1000).toISOString();
      // Its log: the last thing it said is on the page, with when it said it.
      const log = join(root, 'runner', 'deploy-prepare-test.log');
      writeFileSync(log, 'mc: full run — measuring\nmc:   progress — 120 of ~250 test files done, 3 running, 1 red so far, 4 min 10 s elapsed\n');
      utimesSync(log, new Date(NOW.getTime() - 40_000), new Date(NOW.getTime() - 40_000));
      writeFileSync(join(root, 'runner', 'deploy-prepare.json'), JSON.stringify({
        schema: 'mc-deploy-prepare', sha: 'b3e65b6c5d4e3f2a1b0c9d8e7f6a5b4c3d2e1f00', pid: process.pid, started, stage: 'full-run', log,
      }));
      // The round the page's own process was running when its SSH connection closed.
      writeFileSync(join(root, 'gate-rounds.jsonl'), `${JSON.stringify({
        schema: 'mc-gate-round', version: 1, phase: 'start', at: '2026-08-29T10:00:00Z', repo: 'memoro',
        mode: 'check', prs: [], holder: null, pid: 2 ** 22 + 7, run: 'run_lost',
      })}\n`);
      const data = await collectPage({
        claudeSettings: () => null, env, now: NOW, repos: [], offline: true,
        exec: async () => ({ ok: false, stdout: '' }), run: () => ({ status: 1, stdout: '' }), git: () => null,
        checkout: null, alive: (pid) => pid === process.pid,
        cache: { loadPrs: () => ({ prs: [], fetched: null, age_seconds: null }), savePrs: () => {} },
      });
      const production = data.runner.production;
      assert.equal(production.preparation.state, 'running');
      assert.equal(production.preparation.stage, 'full-run');
      assert.equal(production.interrupted[0].repo, 'memoro');
      assert.match(readFileSync(join(root, 'gate-rounds.jsonl'), 'utf8'), /"phase":"end".*"stopped_at":"interrupted"/u, 'recorded, not only shown');
      const text = strip(renderPage(data, { columns: 120, now: NOW }));
      assert.match(text, /PREPARING b3e65b6 · the full run/u);
      assert.equal(production.preparation.progress, 'progress — 120 of ~250 test files done, 3 running, 1 red so far, 4 min 10 s elapsed');
      // The line wraps inside the frame: the pieces are what is asserted.
      assert.match(text, /progress — 120 of ~250 test files done, 3/u);
      assert.match(text, /1 red so far, 4 min 10 s elapsed/u);
      assert.match(text, /said 40s ago/u);
      assert.match(text, /interrupted gate round · memoro check/u);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

describe('collectPage — the check after a deploy', () => {
  const SHA = '1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9012';
  const started = '2026-08-29T09:40:00.000Z';
  async function collectWith({ cells = {}, pid = null, alive = () => false } = {}) {
    const root = mkdtempSync(join(tmpdir(), 'mc-page-check-'));
    const env = { MC_WORK_ROOT: root, MC_HOME: root };
    try {
      mkdirSync(join(root, 'runner', 'log'), { recursive: true });
      const key = recordStart({ sha: SHA, started, pid: 1 }, env);
      recordEnd(key, { outcome: 'deployed', ended: '2026-08-29T10:00:00.000Z', build: '813', live_commit: SHA, live_build: '813', ...cells }, env);
      if (pid) writeFileSync(join(root, 'runner', 'deploy-check.json'), JSON.stringify({ from: started, attempt: { key, pid, started_at: started, deadline: 1 } }));
      const data = await collectPage({
        claudeSettings: () => null, env, now: NOW, repos: [], offline: true,
        exec: async () => ({ ok: false, stdout: '' }), run: () => ({ status: 1, stdout: '' }), git: () => null,
        checkout: null, alive,
        cache: { loadPrs: () => ({ prs: [], fetched: null, age_seconds: null }), savePrs: () => {} },
      });
      return strip(renderPage(data, { columns: 140, now: NOW }));
    } finally { rmSync(root, { recursive: true, force: true }); }
  }

  it('reads the verdict from deploys.tsv and the attempt in flight from its state file', async () => {
    assert.match(await collectWith({ cells: { check: 'green', check_at: '2026-08-29T10:40:00.000Z' } }), /RECORDED +1a2b3c4 · deployed .* · checked green/u);
    assert.match(await collectWith({ cells: { check: 'red', check_at: '2026-08-29T10:40:00.000Z', check_why: 'errors: 1 new' } }), /check red: errors: 1 new/u);
    assert.match(await collectWith({ cells: { check: 'could-not-run', check_at: '2026-08-29T10:40:00.000Z', check_why: 'the check passed its deadline (pid 7)' } }), /check could not run: the check passed its deadline/u);
    assert.match(await collectWith({}), /RECORDED +1a2b3c4 · deployed .* · not checked/u);
    assert.match(await collectWith({ pid: 4242, alive: (pid) => pid === 4242 }), /RECORDED +1a2b3c4 · deployed .* · checking/u);
    assert.match(await collectWith({ pid: 4242, alive: () => false }), /· not checked/u, 'a dead attempt is not "checking"');
  });
});

describe('collectPage — the repositories it reads', () => {
  it('reads a bare repository, which has no .git under its path', async () => {
    const root = mkdtempSync(join(tmpdir(), 'mc-page-bare-'));
    const bare = join(root, 'repos', 'memoro.git');
    mkdirSync(bare, { recursive: true });
    const asked = [];
    try {
      await collectPage({
        claudeSettings: () => null,
        env: { MC_WORK_ROOT: root, MC_HOME: root },
        now: NOW,
        repos: [{ name: 'memoro', path: bare, git: bare, bare: true, checkout: null }],
        exec: async (cmd, args) => { if (cmd === 'git') asked.push(args[1]); return { ok: false, stdout: '' }; },
        run: () => ({ status: 1, stdout: '' }),
        git: () => null,
        checkout: null,
        cache: {
          loadPrs: () => ({ prs: [], fetched: null, age_seconds: null }),
          savePrs: () => { throw new Error('savePrs on the offline page'); },
        },
      });
      assert.deepEqual(asked, [bare], 'the bare repository is fetched (2026-10-25: none was, and the page had nothing)');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

describe('DOCKER — one line from the state file', () => {
  const STATE = {
    at: NOW.toISOString(),
    runtime: { kind: 'orbstack', up: true },
    leases: [{ pid: 95259, run: 'merge #13803', repo: 'memoro' }, { pid: 41100, run: 'gate x', repo: 'x' }],
    inventory: { df: { images: { count: 10 } } },
    idle_stop: null,
  };
  const dockerRows = (lines) => lines.filter((line) => /^\s+docker ·/u.test(line)).map((line) => line.trimEnd());

  it('is not drawn when there is no state file', () => {
    const lines = renderPageLines(pageData(), { columns: 120, now: NOW });
    assert.deepEqual(dockerRows(lines), []);
    assert.deepEqual(renderPageLines(pageData({ docker: null }), { columns: 120, now: NOW }), lines,
      'a page with no docker reading draws the same lines as one without the key');
  });

  it('draws the runtime, the live lease, the images and the idle stop', () => {
    const docker = dockerSection({ state: STATE, now: NOW, alive: (pid) => pid === 95259 });
    assert.equal(docker.leases.length, 1, 'the lease whose pid is gone is not held');
    const lines = renderPageLines(pageData({ docker }), { columns: 120, now: NOW });
    assert.deepEqual(dockerRows(lines), ['    docker · orbstack up · 1 lease (merge #13803) · 10 images']);
  });

  it('an idle runtime mc started says when it stops', () => {
    const idle = { ...STATE, leases: [], idle_stop: new Date(NOW.getTime() + 8 * 60_000).toISOString() };
    const docker = dockerSection({ state: idle, now: NOW, alive: () => false });
    assert.equal(docker.idle_stop_seconds, 480);
    const lines = renderPageLines(pageData({ docker }), { columns: 120, now: NOW });
    assert.deepEqual(dockerRows(lines), ['    docker · orbstack up · 0 leases · 10 images · idle stop in 8 min']);
  });

  it('a stopped runtime is one short line', () => {
    const stopped = { at: NOW.toISOString(), runtime: { kind: 'orbstack', up: false }, leases: [] };
    const docker = dockerSection({ state: stopped, now: NOW, alive: () => false });
    const lines = renderPageLines(pageData({ docker }), { columns: 120, now: NOW });
    assert.deepEqual(dockerRows(lines), ['    docker · orbstack stopped']);
  });

  it('is gathered from the state file, offline, and runs no docker call', async () => {
    const root = mkdtempSync(join(tmpdir(), 'mc-page-docker-'));
    const env = { MC_WORK_ROOT: root, MC_HOME: root };
    mkdirSync(join(root, 'docker'), { recursive: true });
    writeFileSync(join(root, 'docker', 'state.json'), JSON.stringify(STATE));
    const calls = [];

    const data = await collectPage({
      env,
      now: NOW,
      repos: [],
      offline: true,
      exec: async () => ({ ok: false, stdout: '' }),
      run: (cmd) => { calls.push(cmd); return { status: 1, stdout: '' }; },
      git: () => null,
      checkout: null,
      cache: {
        loadPrs: () => ({ prs: [], fetched: null, age_seconds: null }),
        savePrs: () => { throw new Error('savePrs on the offline page'); },
      },
    });
    assert.equal(data.docker.kind, 'orbstack');
    assert.deepEqual(calls.filter((cmd) => cmd === 'docker' || cmd === 'orbctl'), []);
  });
});

describe('SESSIONS', () => {
  const HELPER = {
    verb: 'helper', area: null, tool: 'claude', model: 'sonnet', pid: 99,
    started: '2026-08-27T12:00:00Z',
  };
  /** A plan session still open from before `mc plan` went (2026-11-21): its register entry is all that is left of the entrance. */
  const PLAN = {
    verb: 'plan', area: 'plan/msr-core', programme: 'msr-core', tool: 'claude', model: 'opus', pid: 100,
    started: '2026-08-29T11:30:00Z',
  };

  it('gives each desk its own slot, and says so when nobody is at one', () => {
    const s = sessionsSection({ foreground: [HELPER, { verb: 'martin', area: 'martin', pid: 103, started: NOW }], now: NOW, alive: live });
    assert.equal(s.desks.helper.pid, 99);
    // A desk nobody is at is `null` rather than missing: the page draws the
    // row either way, and "is the helper running?" is answered both ways.
    assert.equal(s.desks.manager, null);
    assert.equal(s.desks.martin.pid, 103);
    assert.equal(s.count, 2);
  });

  // Retired with `mc plan` (2026-11-21): 'keys a planning session by its programme, as its owner' protected that
  // PROGRAMMES drew an open plan session on its programme's row, and 'makes a plan session with no programme a
  // stray' that one from before programmes was a stray. No verb opens one now, so every one left is a stray.
  it('makes a plan session left open a stray, whatever programme it names', () => {
    const s = sessionsSection({ foreground: [HELPER, PLAN, { ...PLAN, pid: 104, area: 'mc-test', programme: undefined }], now: NOW, alive: live });
    assert.equal('planning' in s, false);
    assert.equal('planning_sessions' in s, false);
    assert.deepEqual(s.programme_sessions, {});
    assert.deepEqual(s.strays.map((item) => [item.kind, item.name, item.verb, item.pid]), [['register', 'mc-test', 'plan', 104], ['register', 'plan/msr-core', 'plan', 100]]);
    assert.equal(s.count, 1);
  });

  // Every session has an owner: a programme or a desk, and no third kind
  // (goal mc/no-work).
  it('gives every session an owner that is a programme or a desk', () => {
    const PROJECT = { verb: 'project', area: 'step/ui', programme: 'mc', tool: 'codex', pid: 101, started: '2026-08-29T11:00:00Z' };
    const s = sessionsSection({ foreground: [HELPER, PROJECT, { verb: 'brief', pid: 102 }, { verb: 'martin', area: 'martin', pid: 103 }], now: NOW, alive: live });
    assert.deepEqual(s.desks.helper.owner, { kind: 'desk', name: 'helper' });
    assert.deepEqual(s.desks.manager.owner, { kind: 'desk', name: 'manager' });
    assert.deepEqual(s.desks.martin.owner, { kind: 'desk', name: 'martin' });
    assert.deepEqual(s.programme_sessions.mc.map((item) => [item.pid, item.owner]), [[101, { kind: 'programme', name: 'mc' }]]);
    assert.equal(s.count, 4);
    assert.deepEqual(s.strays, []);
    assert.equal('others' in s, false);
  });

  // The whole point of the section. `started` has been in the register since
  // it existed and nothing read it, so a session opened on Sunday was drawn
  // exactly like one opened twenty minutes ago.
  it('carries how long each session has been open', () => {
    const s = sessionsSection({ foreground: [HELPER, PLAN], now: NOW, alive: live });
    assert.equal(s.desks.helper.age_seconds, 2 * 24 * 60 * 60);
    assert.equal(s.strays[0].age_seconds, 1800);
  });

  it('counts a tmux session mc did not start for anyone as a stray, with its age', () => {
    const s = sessionsSection({
      live: [{ name: 'docx-editor', opened_ms: Date.parse('2026-08-29T11:00:00Z') }],
      now: NOW,
      alive: live,
    });
    assert.deepEqual(s.strays.map((item) => [item.kind, item.name, item.age_seconds]),
      [['tmux', 'mc-docx-editor', 3600]]);
  });

  // Oldest first: the one open longest is the one most likely to have been
  // forgotten.
  it('puts the oldest stray first, and a retired verb\'s entry among them', () => {
    const s = sessionsSection({
      foreground: [PLAN, { ...HELPER, verb: 'work', area: 'red' }],
      live: [{ name: 'docx-editor', opened_ms: Date.parse('2026-08-29T11:00:00Z') }],
      now: NOW,
      alive: live,
    });
    assert.deepEqual(s.strays.map((item) => item.name), ['red', 'mc-docx-editor', 'plan/msr-core']);
  });

  it('drops a registered session whose process is gone', () => {
    const s = sessionsSection({
      foreground: [{ verb: 'brief', pid: 99 }, { verb: 'plan', area: 'x', pid: 100 }],
      now: NOW,
      alive: (pid) => pid === 100,
    });
    assert.equal(s.desks.manager, null);
    assert.deepEqual(s.strays.map((item) => item.verb), ['plan']);
  });
});

describe('MERGES', () => {
  const LANDING = {
    repo: 'memoro', pr: 11651, pid: 4242, phase: 'running 17 test files',
    mode: 'merge', since: '2026-08-29T11:56:00Z', age_seconds: 240,
  };
  const job = (pr, extra = {}) => ({ repo: 'memoro', pr, since: '2026-08-29T11:50:00Z', state: 'queued', ...extra });
  const section = (extra = {}) => mergesSection({ now: NOW, merger: { pid: 4242 }, ...extra });
  const drawing = (merges, columns = 120, colour = false, expand = false) => {
    const lines = renderPageLines(pageData({ merges }), { columns, colour, expand });
    const start = lines.findIndex((line) => /MERGE/u.test(line));
    const end = lines.findIndex((line, i) => i > start && line.startsWith('  └'));
    return lines.slice(start, end);
  };

  it('draws each repository\'s queue in the grid, including idle, landing, waiting, paused and red', () => {
    const fixtures = [section(), section({ landing: LANDING }), section({ queued: [job(1)] }),
      section({ pauses: { memoro: { kind: 'deploy', reason: 'deploy' } }, queued: [job(1)] }),
      section({ queued: [job(2, { state: 'red', reason: 'tests red' })] })];
    for (const merges of fixtures) for (const columns of [60, 80, 120, 160]) {
      const lines = drawing(merges, columns);
      assert.ok(lines.some((line) => /memoro +/u.test(line)));
      assert.ok(lines.some((line) => /memoro-cli +/u.test(line)));
      assert.ok(lines.every((line) => width(line) <= columns));
    }
    assert.match(drawing(section()).join('\n'), /memoro · 0 in queue[\s\S]*idle/u);
  });

  it('puts counts on the heading, PR numbers in landing order on their repository row', () => {
    const merges = section({ queued: [job(3, { repo: 'memoro-cli' }), job(2), job(1, { since: '2026-08-29T11:00:00Z' })] });
    assert.deepEqual(merges.repos.map((repo) => repo.waiting.map((item) => item.pr)), [[1, 2], [3]]);
    const lines = drawing(merges);
    assert.match(lines.join('\n'), /memoro · 2 in queue[\s\S]*Queue: #1 #2/u);
    assert.deepEqual(lines.filter((line) => /Queue:/u.test(line)).flatMap((line) => line.match(/#\d+/gu) || []), ['#1', '#2', '#3']);
    assert.deepEqual(merges.queued.items.map((item) => item.wait_seconds), [3600, 600, 600]);
  });

  it('joins landing identity and queue age, excludes it from waiting, and translates phases', () => {
    const merges = section({ landing: LANDING, queued: [job(11651, { state: 'landing', branch: 'feature' }), job(11652)],
      prs: [{ repo: 'memoro', number: 11651, title: 'A title '.repeat(50) }] });
    const repo = merges.repos[0];
    assert.equal(repo.landing.queue_age_seconds, 600);
    assert.equal(repo.landing.phase_words, 'gate');
    assert.equal(repo.landing.name, 'feature');
    assert.equal(repo.waiting.length, 1);
    for (const columns of [60, 80, 120]) {
      const lines = drawing(merges, columns);
      assert.match(lines.join('\n'), /merging #11651 · gate · 4 min · pid 4242 *│\n +│ \[━●·\] · running 17 test files/u);
      assert.match(renderPageLines(pageData({ merges }), { columns, expand: true }).join('\n'), /feature/u);
      assert.match(lines.join('\n'), /Queue: #11652/u);
      assert.match(lines.join('\n'), /pid 4242/u);
      assert.ok(lines.every((line) => width(line) <= columns));
    }
    assert.equal(mergePhase('rebase candidate'), 'rebase');
    assert.equal(mergePhase('merged origin/main into candidate'), 'rebase');
    assert.equal(mergePhase('squash merge'), 'landing');
    assert.equal(mergePhase('pr-tests'), 'gate');
    for (const [phase, bar] of [['rebase candidate', '[●··]'], ['running tests', '[━●·]'], ['squash merge', '[━━●]'], [null, '[···]']]) {
      const rows = drawing(section({ landing: { ...LANDING, phase } }));
      const header = rows.findIndex((line) => line.includes('merging #11651'));
      assert.ok(rows[header + 1].includes(bar), `observed phase ${phase}`);
    }
  });

  it('keeps two concurrent landing queues separate', () => {
    const merges = section({ landing: [LANDING, { ...LANDING, repo: 'memoro-cli', pr: 838 }] });
    const text = drawing(merges).join('\n');
    assert.match(text, /memoro · 0 in queue[\s\S]*merging #11651 · gate · 4 min · pid 4242 *│\n +│ \[━●·\] · running[\s\S]*memoro-cli · 0 in queue[\s\S]*merging #838 · gate · 4 min · pid 4242 *│\n +│ \[━●·\] · running/u);
  });

  it('keeps legacy batch members in their repository\'s round, never as waiting', () => {
    const started = '2026-08-29T11:56:00Z';
    const merges = section({ landing: LANDING, queued: [job(11651, { state: 'landing', started }),
      job(11652, { state: 'landing', started })] });
    assert.equal(merges.landings.length, 2);
    assert.equal(merges.repos[0].landings.length, 2);
    assert.equal(merges.repos[0].waiting.length, 0);
    const text = drawing(merges).join('\n');
    assert.match(text, /merging #11651 · gate · 4 min · pid 4242 *│\n +│ \[━●·\] · running/u);
    assert.match(text, /merging #11652 · landing[^\n]*\n +│ \[···\] · progress unknown/u);
    assert.match(text, /with #11651/u);
  });

  it('draws a queued pull request in words, never in symbols', () => {
    const merges = section({ queued: [job(10)] });
    const row = drawing(merges, 120, true).find((line) => strip(line).includes('#10'));
    assert.match(strip(row), /Queue: #10/u);
    assert.doesNotMatch(strip(row), /⏸|↻|→/u);
  });

  it('explains only future retry deadlines in the normal panel and keeps due work stopped', () => {
    const deadline = '2026-08-29T12:15:00.000Z';
    const queued = [
      job(71, { repo: 'memoro', not_before: deadline, requeues: 1,
        retry_diagnostic: { category: 'red-under-load', explanation: 'green alone on base and candidate; red in two rounds' } }),
      job(72, { repo: 'memoro-cli', not_before: deadline, offline: 2,
        retry_diagnostic: { category: 'offline', explanation: 'origin/main could not be re-checked' } }),
      job(73, { repo: 'memoro-cli' }),
    ];
    const merges = mergesSection({ now: NOW, merger: null, queued });
    for (const columns of [60, 80, 120, 160]) {
      const lines = drawing(merges, columns);
      const text = lines.join('\n').replace(/\s+/gu, ' ');
      assert.ok(lines.every((line) => width(line) <= columns));
      assert.match(text, /#71 retry delayed[\s\S]*red-under-load[\s\S]*green alone on base and candidate; red in two rounds/u);
      assert.match(text, /#72 retry delayed[\s\S]*offline[\s\S]*origin\/main could not be re-checked/u);
      assert.match(text, /Retry now: mc merge memoro 71/u);
      assert.match(text, /Retry now: mc merge memoro-cli 72/u);
      assert.match(text, /Eligible/u);
      assert.match(text, /scheduled retry +deferred until retry eligibility/u);
      assert.match(text, /merger stopped +queue waiting/u, 'the due unowned PR remains a blocker');
      const expanded = drawing(merges, columns, false, true);
      assert.ok(expanded.every((line) => width(line) <= columns));
      assert.match(expanded.join('\n'), /Retry now: mc merge memoro-cli 72/u);
      assert.doesNotMatch(expanded.join('\n'), /#(?:71|72) +stopped/u,
        'deferred PRs must not inherit another PR\'s stopped state');
      assert.match(expanded.join('\n'), /#73 +stopped/u, 'only due unowned work is stopped');
    }
    assert.equal(merges.repos[0].waiting[0].retry.remaining_seconds, 900);
    assert.equal(merges.repos[0].merger_stopped, false, 'deferred-only repo is not reported stopped');
    assert.equal(merges.repos[1].merger_stopped, true, 'mixed repo remains stopped for its due PR');
    assert.deepEqual(merges.repos[1].waiting.map((item) => ({ pr: item.pr, state: item.state, prs: item.prs })), [
      { pr: 72, state: 'queued', prs: [{ number: 72, repo: 'memoro-cli', merging: 'queued' }] },
      { pr: 73, state: 'stopped', prs: [{ number: 73, repo: 'memoro-cli' }] },
    ], 'JSON state and PR flags follow each item\'s eligibility, not the repository warning');
    assert.deepEqual(merges.repos[1].prs, merges.repos[1].waiting.flatMap((item) => item.prs));

    for (const now of [new Date(deadline), new Date(Date.parse(deadline) + 1)]) {
      const expired = mergesSection({ now, merger: null, queued: [queued[0]] });
      assert.equal(expired.repos[0].waiting[0].retry, null);
      assert.equal(expired.repos[0].merger_stopped, true);
      const text = drawing(expired, 80, false, true).join('\n');
      assert.doesNotMatch(text, /retry delayed|Eligible/u);
      assert.match(text, /merger stopped/u);
    }
  });

  it('shows a legacy future deadline as unknown and malformed deadlines never pause', () => {
    const legacy = job(74, { not_before: '2026-08-29T12:15:00.000Z' });
    const old = section({ merger: null, queued: [legacy] });
    assert.equal(old.repos[0].waiting[0].retry.category, 'unknown');
    assert.match(drawing(old).join('\n'), /#74 retry delayed · unknown: Reason not recorded \(legacy queue entry\)/u);
    for (const not_before of ['bad', '2026-08-29T11:00:00Z', null]) {
      const current = section({ merger: null, queued: [job(75, { not_before })] });
      assert.equal(current.repos[0].waiting[0].retry, null);
      assert.equal(current.repos[0].merger_stopped, true);
    }
  });

  it('keeps a red inline, in red with grey detail; an entry an older merger left mending is waiting', () => {
    const merges = section({ queued: [job(1, { state: 'red', reason: 'tests red', answered: '2026-08-29T11:55:00Z' }),
      job(2, { state: 'mending', mend: { pid: 4242, started: '2026-08-29T11:54:00Z', reason: 'conflicts' } })] });
    const repo = merges.repos[0];
    assert.equal(repo.reds.length, 1);
    assert.equal('mending' in repo, false);
    assert.deepEqual(repo.waiting.map((item) => item.pr), [2]);
    const lines = drawing(merges, 120, true);
    assert.doesNotMatch(lines.join('\n'), /mending/u);
    assert.match(strip(rowWith(lines, 'failed #1')), /failed #1 + no recovery session · failed 5 min/u);
    assert.match(rowWith(lines, 'tests red'), /\x1b\[31m/u);
    assert.match(lines.map(strip).join('\n'), /Queue: #2/u);
  });


  it('groups failed merges with live recovery, waiting, Martin and unassigned states and compact reasons', () => {
    const reason = 'merge: X Pull request org/repo#1 is not mergeable: the merge commit cannot be cleanly created.\nTo have the pull request merged, add --auto.\ngh pr checkout 1';
    const goals = [1, 2, 3].map((pr) => ({ programme: 'mc', goal: `g${pr}`, stage: 'merge',
      status: pr === 3 ? 'Martin' : 'blocked', prs: [{ repo: 'memoro', pr }] }));
    const recoverySessions = [
      { goal: 'mc/g1', kind: 'plan', pid: 10, session_pid: 11, elapsed_seconds: 120, tool: 'claude', model: 'opus' },
      { goal: 'mc/g2', kind: 'plan', pid: 20 }, // A dead runner is not activity.
      { goal: 'other/g2', kind: 'plan', pid: 30 },
      { goal: 'mc/g3', kind: 'build', pid: 30 },
    ];
    const queued = [1, 2, 3, 4].map((pr) => job(pr, { state: 'red', reason, answered: '2026-08-29T11:55:00Z' }));
    const merges = section({ queued, goals, recoverySessions, alive: (pid) => pid !== 20 });
    assert.deepEqual(merges.repos[0].reds.map((item) => [item.pr, item.recovery.state]).sort((a, b) => a[0] - b[0]),
      [[1, 'running'], [2, 'waiting'], [3, 'Martin'], [4, 'unassigned']]);
    assert.equal(merges.red.items[0].reason, reason, 'JSON retains the complete diagnostic');
    for (const columns of [60, 80, 120, 160]) {
      const lines = drawing(merges, columns);
      const text = lines.join('\n');
      assert.doesNotMatch(text, /FAILED MERGES/u);
      assert.match(text, /failed #1 +recovery running/u);
      assert.match(text, /pid 11/u);
      assert.match(text, /failed #2 +waiting for recovery/u);
      assert.match(text, /failed #3 +waits on Martin/u);
      assert.match(text, /failed #4 +no recovery session/u);
      assert.equal(lines.filter((line) => line.includes('Merge conflict')).length, 4);
      assert.doesNotMatch(text, /--auto|gh pr checkout|not mergeable/u);
      assert.ok(lines.every((line) => width(line) <= columns));
    }
    const requeued = section({ queued: [job(1)], goals: [goals[0]], recoverySessions });
    assert.deepEqual(requeued.repos[0].reds, []);
    assert.doesNotMatch(drawing(requeued).join('\n'), /FAILED MERGES|recovery running/u);
  });

  it('does not draw a closed red or count a red as waiting', () => {
    const merges = section({ queued: [job(1, { state: 'red' }), job(2, { state: 'red' })],
      prs: [{ repo: 'memoro', number: 1 }] });
    assert.deepEqual(merges.repos[0].reds.map((item) => item.pr), [1]);
    assert.equal(merges.repos[0].waiting.length, 0);
  });

  it('shows red pause labels only on the heading, including a deploy on memoro alone', () => {
    for (const [kind, reason] of [['deploy', 'deploy'], ['gate', 'gate round'], ['lease', 'lease held']]) {
      const merges = section({ queued: [job(1)], pauses: { memoro: { kind, reason } } });
      assert.equal(merges.repos[0].state, 'paused');
      assert.equal(merges.repos[0].pause.kind, kind);
      const rows = drawing(merges, 60, true);
      assert.match(rowWith(rows, 'paused'), /\x1b\[31m/u);
      assert.ok(strip(rowWith(rows, 'paused')).includes(reason));
      assert.equal(merges.repos[1].pause, null);
    }
  });

  it('shows merger stopped in red when work remains and the merger is absent', () => {
    const merges = section({ merger: null, queued: [job(1)] });
    assert.equal(merges.repos[0].state, 'stopped');
    assert.match(rowWith(drawing(merges, 80, true), 'merger stopped'), /\x1b\[31m/u);
    assert.equal(section({ merger: null }).repos[0].state, 'idle');
  });

  it('treats a live merger pid on a queued job as live without merger.json', () => {
    const merges = section({ merger: null, queued: [job(1, { state: 'landing', merger: process.pid })], alive: (pid) => pid === process.pid });
    assert.equal(merges.repos[0].state, 'landing');
    assert.deepEqual(merges.repos[0].waiting, []);
    assert.equal(merges.repos[0].merger_stopped, false);
    assert.doesNotMatch(drawing(merges, 80, true).map(strip).join('\n'), /merger stopped/u);
  });

  it('keeps both pause reasons and the stopped merger visible when the facts coincide', () => {
    const merges = section({ merger: null, queued: [job(1), job(2, { repo: 'memoro-cli' })],
      pauses: { memoro: { kind: 'deploy', reason: 'deploy' }, 'memoro-cli': { kind: 'gate', reason: 'gate round' } } });
    for (const columns of [60, 80, 120]) {
      const rows = drawing(merges, columns, true);
      const text = rows.map(strip).join('\n');
      assert.match(text, /paused + deploy/u);
      assert.match(text, /paused + gate round/u);
      assert.equal(rows.filter((line) => strip(line).includes('merger stopped')).length, 2);
      assert.ok(rows.every((line) => width(line) <= columns));
    }
  });

  it('reads the same deploy, gate-lane and non-orphaned lease barriers as the merger', () => {
    const repos = [{ name: 'memoro', path: '/repos/memoro' }, { name: 'memoro-cli', path: '/repos/memoro-cli' }];
    const free = { repos, deploy: () => null, round: () => null, lease: () => null };
    assert.deepEqual(mergePauses({ ...free, deploy: () => ({ sha: 'abc' }) }), {
      memoro: { kind: 'deploy', reason: 'deploy', sha: 'abc' }, 'memoro-cli': null,
    });
    const calls = [];
    const pauses = mergePauses({ ...free, round: (lane) => { calls.push(lane); return lane === 'memoro-cli' ? { pid: 42 } : null; } });
    assert.deepEqual(calls, ['memoro', 'memoro-cli']);
    assert.equal(pauses['memoro-cli'].kind, 'gate');
    assert.equal(mergePauses({ ...free, lease: () => ({ held: true, holder: 'other' }) }).memoro.kind, 'lease');
    assert.equal(mergePauses({ ...free, lease: () => ({ held: true, orphaned: true }) }).memoro, null);
    assert.equal(mergePauses({ ...free, rounds: [LANDING], round: () => LANDING,
      lease: () => ({ held: true, holder: 'own round' }) }).memoro, null);
  });

  it('treats check rounds as pauses, never as PRs landing', () => {
    for (const mode of ['check', 'full', 'nightly']) {
      assert.equal(section({ landing: { ...LANDING, mode } }).repos[0].landing, null);
    }
    assert.equal(section({ landing: { ...LANDING, mode: 'docs' } }).repos[0].landing.pr, LANDING.pr);
    const dir = mkdtempSync(join(tmpdir(), 'mc-merge-pause-'));
    try {
      writeFileSync(gateLockPath(dir, 'memoro'), JSON.stringify({ ...LANDING, mode: 'check' }));
      const pauses = mergePauses({ root: dir, repos: [{ name: 'memoro', path: '/repos/memoro' }],
        alive: (pid) => pid === 4242, deploy: () => null, lease: () => null });
      assert.equal(pauses.memoro.kind, 'gate');
      assert.equal(mergePauses({ root: dir, repos: [{ name: 'memoro', path: '/repos/memoro' }],
        alive: () => false, deploy: () => null, lease: () => null }).memoro, null);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('puts all landed PRs, including manual and batch merges, in per-repo day counts and last landing', () => {
    const history = [
      { repo: 'memoro.git', at: '2026-08-29T09:55:00Z', duration_ms: 300000, merged: [1, 2], phase: 'end' },
      { repo: 'memoro-cli', at: '2026-08-28T11:00:00Z', merged: [3] },
      { repo: 'memoro', at: '2026-08-29T09:55:00Z', merged: [2] },
      { repo: 'memoro', at: '2026-08-29T10:00:00Z', phase: 'start' },
    ];
    const merges = section({ history });
    assert.deepEqual(merges.repos.map((repo) => repo.day_count), [2, 0]);
    assert.equal(merges.repos[0].last.age_seconds, 7200);
    const lines = renderPageLines(pageData({ merges }), { columns: 80, expand: true, now: NOW });
    assert.match(lines.join('\n'), /2 merges in 24 h · last 2 h ago/u);
    assert.match(lines.join('\n'), /0 merges in 24 h/u);
  });

  it('fits long queues, simultaneous pauses and large counts at 80 and 120 columns', () => {
    const merges = section({ queued: [...Array.from({ length: 30 }, (_, i) => job(13200 + i)),
      ...Array.from({ length: 8 }, (_, i) => job(13500 + i, { state: 'red', reason: `failure ${i}` }))],
      pauses: { memoro: { kind: 'deploy', reason: 'deploy' }, 'memoro-cli': { kind: 'gate', reason: 'gate round' } } });
    for (const columns of [60, 80, 120]) {
      const folded = drawing(merges, columns, true);
      assert.ok(folded.every((line) => width(line) <= columns));
      assert.deepEqual(folded.map(strip).filter((line) => /failed #\d+/u.test(line)).map((line) => line.match(/#\d+/u)[0]),
        Array.from({ length: 8 }, (_, i) => `#${13507 - i}`), 'all failures stay visible beyond the normal queue limit');
      assert.deepEqual(folded.map(strip).filter((line) => /Queue:|^ +#/u.test(line)).flatMap((line) => line.match(/#\d+/gu) || []),
        Array.from({ length: 30 }, (_, i) => `#${13200 + i}`));
      const all = renderPageLines(pageData({ merges }), { columns, expand: true, now: NOW });
      assert.deepEqual(all.filter((line) => /#\d+ +queued/u.test(line)).map((line) => line.match(/#\d+/u)[0]),
        Array.from({ length: 30 }, (_, i) => `#${13200 + i}`));
      assert.ok(all.every((line) => width(line) <= columns));
    }
  });

  it('draws only repos[], and carries that exact shape in JSON', () => {
    const merges = section({ queued: [job(1)] });
    const parsed = JSON.parse(JSON.stringify(merges));
    parsed.queued.items = [job(99)];
    assert.equal(parsed.repos[0].waiting[0].pr, 1);
    assert.match(drawing(parsed).join('\n'), /Queue: #1/u);
    assert.doesNotMatch(drawing(parsed).join(''), /#99/u);
    assert.deepEqual(mergesSection({ queued: null }).repos.map((repo) => repo.waiting), [[], []]);
  });
});


describe('INTAKE', () => {
  const DIGEST = [
    '# Errors and maintenance — 2026-08-29', '',
    'Baseline: `errors-2026-08-28.md`.', '',
    '## New since the last digest', '',
    '- ! `abc123` — 41x 500 — a loud one',
    '- · `def456` — 3x 500 — a quiet one', '',
    '## Error fingerprints', '',
    '- not counted, this is another section',
  ].join('\n');

  it('shows the latest recorded helper run even after a missed day, separately from Manager', () => {
    const intake = intakeSection({ now: NOW, proposals: ['2026-08-29-mc-one.md', '2026-08-29-mc-two.md', '2026-08-29-memoro-three.md'], runs: [
      { kind: 'helper', ts: '2026-08-27T10:00:00Z', exit: '0' },
      { kind: 'intake', ts: '2026-08-29T11:00:00Z', exit: '0' },
      { kind: 'helper', ts: '2026-08-28T10:00:00Z', exit: '1' },
      { kind: 'helper', ts: '2026-08-26T10:00:00Z', exit: '0' },
    ] });
    assert.deepEqual(intake.last_run, { at: '2026-08-28T10:00:00Z', age_seconds: 93600, ok: false });
    const sessions = sessionsSection({ foreground: [
      { verb: 'manager', pid: 102, started: '2026-08-29T11:00:00Z', tool: 'claude', model: 'opus' },
    ], now: NOW, alive: () => true });
    const programmes = programmesSection({ programmes: ['mc'] });
    for (const columns of [60, 80, 120, 160]) {
      const lines = renderPageLines(pageData({ intake, sessions, programmes }), { columns });
      const header = lines.slice(0, lines.findIndex((line) => /^ {2}(?:┌─ )?(?:MERGE|DEV|MAINTENANCE)/u.test(line) || line.includes('── SYSTEM'))).join('\n');
      // The header rows are the overview's; `o` begins with its first frame.
      assert.doesNotMatch(header, /d {2}mc martin|^ {2}MC /mu);
      assert.match(lines.find((line) => line.trim()), /^ {2}┌─ FIGURES 24 h /u);
      // The manager has its frame under `a`; the proposals frame is the operations view's.
      const home = renderPageLines(pageData({ intake, sessions, programmes }), { columns, overview: true, expand: true });
      assert.ok(home.some((line) => /● · MANAGER · .*pid 102/u.test(line)), `${columns}: the manager under a`);
      assert.match(header, /┌─ proposals ─+┐/u);
      assert.match(header, /│ +3 +│/u);
      assert.ok(!lines.some(line => /HELPER|Last collection failed/u.test(line)), 'the helper and its collection are MAINTENANCE\'s, on the overview');
      assert.ok(lines.every((line) => width(line) <= columns), `${columns} columns`);
    }
  });

  it('aggregates queues and recorded priorities without treating volume or dependency severity as error priority', () => {
    const intake = intakeSection({
      now: NOW, proposals: ['2026-08-29-mc-one.md'],
      intakeFiles: ['report.md', 'screenshot.png', 'errors-memoro-2026-08-29.md', 'errors-2026-08-29.md'],
      digests: [{ repo: 'memoro', name: 'errors-memoro-2026-08-29.md', mtime_ms: NOW.getTime(),
        text: `${DIGEST}\n## Analysis items\n\n| priority | title | occurrences | files |\n|---|---|---|---|\n| critical | lost data | 1 | a.js |\n| high | failed job | 900 | b.js |\n| high | stuck job | 2 | c.js |\n## AI-provider errors\n` }],
    });
    assert.deepEqual([intake.proposals, intake.other_intake], [1, 2]);
    assert.equal('unhandled' in intake, false, 'no programme holds proposals to be unhandled in');
    assert.deepEqual([intake.repos[0].critical, intake.repos[0].high], [1, 2]);
    const quiet = intakeSection({ digests: [{ repo: 'memoro', text: '## Analysis items\n\n_no items_\n' }] });
    assert.deepEqual([quiet.repos[0].critical, quiet.repos[0].high], [0, 0]);
    const missing = intakeSection({ digests: [{ repo: 'memoro', text: '## Analysis items\n\n_could not read: offline_\n' }] });
    assert.deepEqual([missing.repos[0].critical, missing.repos[0].high], [null, null]);
    const first = intakeSection({ digests: [{ repo: 'memoro', text: '## New since the last digest\n\n_first digest — no baseline_\n' }] });
    const sessions = sessionsSection({ foreground: [
      { verb: 'helper', pid: 103, tool: 'claude', model: 'sonnet', started: '2026-08-29T11:57:00Z' },
      { verb: 'helper', pid: 104, tool: 'codex', model: 'sol', started: '2026-08-29T11:58:00Z' },
    ], now: NOW, alive: () => true });
    for (const columns of [60, 80, 120, 160]) {
      const checks = { repos: [{ repo: 'memoro', deps: { critical: 88, high: 99 } }] };
      const lines = renderPageLines(pageData({ intake, sessions, checks }), { columns });
      const text = lines.join('\n');
      // The queues and the errors are MAINTENANCE's rows on the overview (page-maintenance.test.js), not the operations view's.
      assert.doesNotMatch(text, /New \/ unassigned|Unhandled|Other intake|HELPER|MAINTENANCE/u);
      assert.ok(lines.every(line => width(line) <= columns));
    }
    assert.equal(first.repos[0].first, true);
  });

  it('counts the bullets under "New since the last digest", and the loud ones apart', () => {
    assert.deepEqual(countNewErrors(DIGEST), { count: 2, loud: 1, first: false });
    assert.deepEqual(countNewErrors('## New since the last digest\n\n_nothing new_\n'), { count: 0, loud: 0, first: false });
    assert.equal(countNewErrors('## New since the last digest\n\n_first digest — no baseline_\n').first, true);
    assert.deepEqual(countNewErrors('nothing at all'), { count: 0, loud: 0, first: false });
  });

  it('names the digest, its age and the proposals waiting', () => {
    const intake = intakeSection({
      digests: [{ repo: 'memoro', name: 'errors-memoro-2026-08-29.md', text: `${DIGEST}\n<!-- mc-helper:state v1\nfingerprint abc123 41\nfingerprint def456 3\nfingerprint older 8\n-->`, mtime_ms: Date.parse('2026-08-29T10:00:00Z') }],
      proposals: ['2026-08-29-mc-one.md', '2026-08-29-two.md'],
      now: NOW,
    });
    assert.equal(intake.repos[0].repo, 'memoro');
    assert.equal(intake.repos[0].date, '2026-08-29');
    assert.equal(intake.repos[0].age_seconds, 7200);
    assert.equal(intake.repos[0].errors_total, 3);
    assert.equal(intake.repos[0].new_errors, 2);
    assert.equal(intake.repos[0].loud, 1);
    assert.equal(intake.proposals, 2);
    assert.deepEqual(intake.by_system, { mc: 1, memoro: 0, untagged: 1 });
    // What lies in proposals, as BRIEF says it: how far back the pile reaches
    // and the newest by name — read off the file names, never out of the files.
    assert.deepEqual(intake.proposal_files, { oldest: '2026-08-29', newest: '2026-08-29', newest_names: ['two', 'mc-one'] });
    const checks = checksSection({ repos: [{name: 'memoro', deps: {read_at: NOW.toISOString(), audit: {counts: {critical: 2, high: 4, moderate: 6, low: 8}}}}], now: NOW });
    const lines = renderPageLines(pageData({ intake, checks }), { columns: 100 });
    assert.ok(!lines.some(line => /moderate|loud|untagged|collected 2 h ago|New \/ unassigned/u.test(line)), 'the operations view draws no maintenance rows');

  });

  /**
   * The message leads. The digest writes the fingerprint first, so the clip at
   * 100 columns was eating the half of the line that makes somebody look —
   * a hash and a count survived, and *what happened* did not.
   */
  it('keeps the `!` lines themselves in their three parts, and names the first few', () => {
    const many = ['## New since the last digest', '',
      '- ! `one` — 90x 500 — the first',
      '- ! `two` — 80x 500 — the second',
      '- · `quiet` — 2x 500 — not loud',
      '- ! `three` — 70x 500 — the third',
      '- ! failing now, and not in the last digest — `gate-round-died (2)`',
    ].join('\n');
    assert.deepEqual(newErrorLines('- ! `a` — x').lines, [], 'a bullet outside the section is not a new error');
    const intake = intakeSection({ digests: [{ repo: 'memoro', name: 'errors-memoro-2026-08-29.md', text: many, mtime_ms: null }], named: 3 });
    assert.equal(intake.repos[0].new_errors, 5);
    assert.equal(intake.repos[0].loud, 4);
    assert.deepEqual(intake.repos[0].loud_lines, [
      { message: 'the first', fingerprint: 'one', count: '90x 500' },
      { message: 'the second', fingerprint: 'two', count: '80x 500' },
      { message: 'the third', fingerprint: 'three', count: '70x 500' },
    ]);
    assert.equal(intake.repos[0].more_loud, 1);
    // A condition that has just started failing is not `fingerprint — count —
    // message` and is all message, which is the right answer for it too.
    const condition = newErrorLines(many).lines.at(-1);
    assert.deepEqual([condition.message, condition.fingerprint, condition.count],
      ['failing now, and not in the last digest — `gate-round-died (2)`', null, null]);

    const categorised = newErrorLines('## New since the last digest\n- ! `nightly-tasks-failed` — failing now, and not in the last digest — memoro/delivery — critical: newly failing condition').lines[0];
    assert.deepEqual([categorised.message, categorised.fingerprint, categorised.count],
      ['failing now, and not in the last digest — memoro/delivery — critical: newly failing condition', 'nightly-tasks-failed', null]);

    // The table counts the delta; full messages remain available in JSON.
    for (const columns of [60, 100, 160]) {
      const lines = renderPageLines(pageData({ intake }), { columns });
      assert.ok(lines.every((line) => width(line) <= columns));
    }
  });

  it('has no `!` lines to print on a quiet day', () => {
    const intake = intakeSection({
      digests: [{ repo: 'memoro', name: 'errors-memoro-2026-08-29.md', text: '## New since the last digest\n\n_nothing new_\n', mtime_ms: null }],
    });
    assert.deepEqual(intake.repos[0].loud_lines, []);
    assert.equal(intake.repos[0].new_errors, 0);
  });

  it('names today\'s digest with the digests present only in the archive', () => {
    // The section read `~/mc/intake/` alone and matched `errors-<date>.md`
    // alone, so it named a file from 2026-08-30 for six days and then said
    // *no digest yet* on a day the collect had run twice — the drain had
    // archived the two legacy files it was still matching.
    const root = mkdtempSync(join(tmpdir(), 'mc-page-intake-'));
    const env = { MC_WORK_ROOT: root };
    mkdirSync(intakeDir(env), { recursive: true });
    const archive = intakeArchiveDir(env, new Date('2026-08-29T09:00:00Z'));
    mkdirSync(archive, { recursive: true });
    writeFileSync(join(archive, 'errors-2026-08-25.md'), 'the legacy one');
    writeFileSync(join(archive, 'errors-memoro-cli-2026-08-29.md'), 'mc itself');
    writeFileSync(join(archive, 'errors-memoro-2026-08-29.md'), DIGEST);

    const found = readDigests(env);
    assert.deepEqual(found.map((d) => d.name), ['errors-memoro-2026-08-29.md', 'errors-memoro-cli-2026-08-29.md']);
    const intake = intakeSection({ digests: found, proposals: [], now: NOW });
    assert.equal(intake.repos[0].date, '2026-08-29');
    assert.equal(intake.repos[0].new_errors, 2);
    // One reading each, and neither repository is hidden behind the other.
    assert.deepEqual(intake.repos.map((repo) => repo.repo), ['memoro', 'memoro-cli']);
  });

  it('has no digest to name when nothing has been collected at all', () => {
    const root = mkdtempSync(join(tmpdir(), 'mc-page-intake-'));
    assert.deepEqual(readDigests({ MC_WORK_ROOT: root }), []);
  });

  it('says there is no digest rather than a zero that looks like health', () => {
    const intake = intakeSection({ digests: [], proposals: [], now: NOW });
    assert.deepEqual(intake.repos, []);
    assert.equal(intake.digests, 0);
  });
});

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

/** The whole page, with every section carrying something. */
const DATA = pageData({
  runner: runnerSection({
    runner: { pid: 4242, started: '2026-08-29T10:00:00Z' },
    currents: [{
      name: 'mc-ui', kind: 'step', repo: 'memoro-cli', tool: 'claude', model: 'opus', check_in_minutes: 60, check_ins: 0,
      started: '2026-08-29T11:40:00Z', pid: 4242, worktree: '/w/mc-ui/memoro-cli',
    }],
    stop: true,
    rows: ROWS,
    now: NOW,
    alive: live,
  }),
  sessions: sessionsSection({
    foreground: [{
      verb: 'helper', area: null, tool: 'claude', model: 'sonnet', pid: 99,
      started: '2026-08-29T11:00:00Z',
    }],
    live: [{ name: 'docx-editor', opened_ms: Date.parse('2026-08-29T11:00:00Z') }],
    now: NOW,
    alive: live,
  }),
  merges: mergesSection({
    queued: [{
      repo: 'memoro', pr: 10958, branch: 'docx-editor',
      since: '2026-08-29T09:10:00Z', holder: { name: 'martin@laptop' },
    }],
  }),
  intake: intakeSection({
    digests: [{
      repo: 'memoro',
      name: 'errors-memoro-2026-08-29.md',
      text: '## New since the last digest\n\n- ! `abc` — 41x 500 — loud\n',
      mtime_ms: Date.parse('2026-08-29T11:00:00Z'),
    }],
    proposals: ['a.md'],
    now: NOW,
  }),
  programmes: programmesSection({
    goalRows: GOALS,
    programmes: ['dormant-one'],
    sessionStrays: [{ kind: 'tmux', name: 'mc-docx-editor', verb: null, pid: null, age_seconds: 3600 }],
  }),
  language: {
    languages: [{
      lang: 'sv', read_at: '2026-08-29T10:00:00Z', unresolved: 0, without_usable: 0, waiting_rows: 724, forms: 120000,
    }],
    last_run: {
      manifest: 'sv-forms-cutover', lang: 'sv', outcome: 'done', started: '2026-08-28T09:00:00Z',
      ended: '2026-08-28T10:00:00Z', dry_run: false,
    },
    open_gap: null,
  },
  caches: { fresh: false, prs: { fetched: '2026-08-29T10:00:00Z', age_seconds: 7200, count: 1 } },
  notes: ['PRs from cache, 2 h old — --fresh asks GitHub', 'no runner/log/runs.tsv'],
});

describe('operational panels', () => {
  it('groups operational work in orange panels above system details without hiding blockers', () => {
    const disk = 'disk: 16.0 GB free (measured) — below 20.0 GB: new sessions, deploys and Docker starts wait';
    const data = pageData({
      runner: { ...DATA.runner, process: { alive: true }, disk: { last_refusal: { line: 'disk: 25.3 GB free — no session started' } }, pressure: { status: 'pressure', lines: [disk] } },
      dev: { servers: [], queue: [], running: 0, leased: 0, queued: 0 },
      billing: 'codex plan available · remaining plan capacity is measured for the next session · claude credits next',
      language: { languages: [{ lang: 'sv', waiting_rows: 724, read_at: NOW.toISOString() }] },
      prs: { fetched: NOW.toISOString(), count: 2, items: [
        { repo: 'memoro', number: 99901, title: 'Loose change', owner: { kind: 'none' } },
        { repo: 'memoro', number: 99902, title: 'Attached change', programme: 'mc', owner: { kind: 'plan' } },
      ] },
      checks: { repos: [{ repo: 'memoro', test: { age_seconds: 3600, short: 'abc1234', red: 2 },
        deps: { age_seconds: 7200, short: 'def5678', critical: 1, high: 4 } }] },
    });
    for (const columns of [60, 80, 100, 120, 160]) for (const expand of [false, true]) {
      const lines = renderPageLines(data, { columns, expand, now: NOW });
      const painted = renderPageLines(data, { columns, expand, colour: true, now: NOW });
      assert.deepEqual(painted.map(strip), lines);
      assert.ok(lines.every(line => width(line) <= columns), `${columns} columns`);
      const titles = ['MERGE & DEPLOY', 'DEV'];
      const panels = titles.map(title => lines.findIndex(line => line.startsWith(`  ┌─ ${title} `)));
      assert.ok(panels.every((at, i) => at >= 0 && (!i || at > panels[i - 1])), 'two panels in work order');
      for (const at of panels) assert.ok(painted[at].includes('\x1b[38;5;208m┌─ '), 'orange border');
      const footer = lines.findIndex(line => /^  ┌─ SYSTEM /u.test(line));
      assert.ok(footer > panels[1]);
      assert.ok(!lines.some((line) => /MAINTENANCE|MARTIN QUEUE/u.test(line)), 'both are the overview\'s');
      for (const [text, start, end] of [
        ['PRs outside goals', panels[0], panels[1]], ['#99901', panels[0], panels[1]],
        ['codex plan available', footer, lines.length], ['disk: 16.0 GB free', footer, lines.length],
      ]) assert.ok(lines.slice(start, end).some(line => line.includes(text)), text);
      assert.equal(lines.filter(line => line.includes('#99901')).length, 1);
      assert.ok(lines.slice(footer).map(line => line.trim()).join(' ').includes(data.billing), 'both provider routes survive billing wrapping');
      assert.ok(!lines.some(line => line.includes('#99902') || /^  (CHECKS|PULL REQUESTS) /u.test(line)));
      assert.ok(lines.slice(0, panels[0]).some(line => line.includes('New sessions paused — low disk space')));
    }
  });
});

describe('the page', () => {
  it('prints the sections in order — what does not move first, what moves nearest the prompt', () => {
    const text = renderPage({
      ...DATA,
      billing: 'plan · available',
      mc: mcSection({ process: DATA.runner.process, commit: 'abc1234', main: 'def5678', behind: 2, now: NOW }),
    }, { columns: 120, version: '0.7.11', now: NOW });
    const at = ['  ┌─ MERGE & DEPLOY', '  ┌─ DEV', '  ┌─ SYSTEM', '    MC  ', '    BILLING'].map(head => text.indexOf(`\n${head}`));
    assert.doesNotMatch(text, /^ {2}INTAKE/mu, 'the intake is what lies on the helper\'s desk');
    assert.ok(at.every((index, n) => index >= 0 && (n === 0 || index > at[n - 1])), text);
    assert.match(text, /MC {2}0\.7\.11/u);
    // Where work stands is the pipeline under the hero frame: a box per
    // stage, its name in the border, its count and flags, and a mark per session.
    assert.match(text, /┌─ build ─+┐/u);
    assert.match(text, /│ +3 ⚑1 +│ ─*▶ │/u);
    assert.match(text, /│ +1 +│ ─*▶ │ +0 +│/u);
    assert.doesNotMatch(text, /in flight ·|Goals: \d+ total/u, 'the old count lines are gone');
    assert.match(text, /■ stopping since an unknown time/u);
    assert.match(text, /runner running · 1\/2 lanes/u);
    // The overview: every programme in name order, then what belongs to no programme.
    const home = renderPage({ ...DATA, billing: 'plan · available' }, { columns: 120, version: '0.7.11', now: NOW, overview: true });
    const order = ['      assistant-avatar  ', '      docx-editing-surface  ', '      dormant-one  ', '      mc  ', '┌─ MAINTENANCE', '┌─ MERGE'].map((head) => home.indexOf(head));
    assert.ok(order.every((index, n) => index >= 0 && (n === 0 || index > order[n - 1])), home);
    assert.doesNotMatch(home, /IN FLIGHT|UNASSIGNED ACTIVITY|NEEDS ATTENTION/u);
    assert.match(home, /^ {6}mc-ui {2}build · open 20 min · claude · opus · on no goal of a programme$/mu);
    assert.match(text, /start takes over now/u);
    // The helper is a desk session: DESK counts it; its box was the operations MAINTENANCE's, which `a` no longer draws.
    assert.doesNotMatch(renderPage({ ...DATA }, { columns: 120, version: '0.7.11', now: NOW, overview: true, expand: true }), /● · HELPER/u);
    assert.doesNotMatch(text, /^  (HELPER|BRIEF)\b/mu);
    // No WORK: every session is a programme's or a desk's, and a tmux session
    // nobody's is a stray in MAINTENANCE (goal mc/no-work).
    assert.doesNotMatch(text, /^ {2}WORK/mu);
    assert.match(home, /^ {2}┌─ MAINTENANCE {2}1 source ─+┐$/mu);
    assert.match(home, /^ {6}mc-docx-editor\s+not an area mc knows · tmux session · open 60 min$/mu);
    // Per kind: the two old `step` rows are builds, and the triage row is not a
    // session of the runner's kinds, so it is `other`.
    assert.doesNotMatch(text, /^  NEXT /mu);
    assert.doesNotMatch(text, /skipped \d/u, 'NEXT is the order and nothing else');
    assert.doesNotMatch(text, /DECISIONS/u);
    assert.doesNotMatch(text, /New \/ unassigned|^ {6}memoro\s+1\s+\?\s+\?$/mu, 'the queues are MAINTENANCE\'s');
    // Goal titles retain their numbers; canonical metadata follows on a child row.
    assert.match(home, /^ +1 avatar-self-serve$/mu);
    assert.match(home, /^ +2 docx-editor$/mu);
    assert.match(home, /^ +3 mc-ui$/mu);
    assert.doesNotMatch(text, /on a decision/u, 'no project rollup under BRIEF');
    assert.doesNotMatch(text, /unplanned-workareas/u);
    // mc itself is the last line: how long the runner has been up, on what, and
    // that there is newer code than it runs. How old the PR cache is, which was
    // here, is `--json`'s.
    assert.match(text, /^ {4}MC {2}0\.7\.11 · update available — origin\/main def5678 is 2 commits ahead · mc run --update · runner up 120 min$/mu);
    // The commit the runner is on is the first thing the width takes, and the last it gives back.
    assert.match(renderPage({ ...DATA, mc: mcSection({ process: DATA.runner.process, commit: 'abc1234', behind: 0, now: NOW }) },
      { columns: 120, version: '0.7.11', now: NOW }), /^ {4}MC {2}0\.7\.11 · up to date · runner up 120 min · on abc1234$/mu);
    // For a step's length after an update two runners are alive, and the line names both.
    const overlap = mcSection({
      process: DATA.runner.process, commit: 'abc1234', behind: 0, now: NOW, pid: 9001,
      predecessor: { pid: 4242, steps: ['gmail-ready', 'claims-entity'] },
    });
    assert.match(renderPage({ ...DATA, mc: overlap }, { columns: 160, version: '0.7.11', now: NOW }),
      /^ {4}MC {2}0\.7\.11 · pid 9001 · up to date · runner up 120 min · on abc1234 · pid 4242 finishing 2 sessions \(gmail-ready, claims-entity\)$/mu);
    // mc-tests/full-run-survives-handover: a predecessor that holds only a full
    // run is not said to finish 0 sessions; with both, both are named.
    const run = { repo: 'memoro-cli', sha: '1a2b3c4d5e6f7a8b9c0d', since: '2026-11-16T10:00:00.000Z' };
    const drawn = (predecessor, commit = 'abc1234') => renderPage({ ...DATA, mc: mcSection({ process: DATA.runner.process, commit, behind: 0, now: NOW, pid: 9001, predecessor }) }, { columns: 300, version: '0.7.11', now: NOW });
    assert.match(drawn({ pid: 4242, steps: [], runs: [run] }), /^ {4}MC {2}0\.7\.11 · pid 9001 · up to date · runner up 120 min · on abc1234 · pid 4242 finishing a full run of memoro-cli at 1a2b3c4 since 2026-11-16 10:00$/mu);
    assert.doesNotMatch(drawn({ pid: 4242, steps: [], runs: [run] }), /finishing 0 sessions/u);
    assert.match(drawn({ pid: 4242, steps: ['a'], runs: [run] }, null), /pid 4242 finishing 1 session \(a\) and a full run of memoro-cli at 1a2b3c4 since 2026-11-16 10:00$/mu);
    assert.doesNotMatch(text, /--fresh asks GitHub/u);
    assert.match(text, /note: no runner\/log\/runs\.tsv/u);
    assert.ok(!/note: PRs from cache/u.test(text), 'the cache line already says it');
  });

  it('draws dormant programmes inline with stable goal numbers in both modes', () => {
    const folded = renderPageLines(DATA, { columns: 120, now: NOW, overview: true });
    const all = renderPageLines(DATA, { columns: 120, now: NOW, expand: true, overview: true });
    const names = (lines) => lines.filter((line) => /^ +[123] (avatar-self-serve|docx-editor|mc-ui)$/u.test(line));
    assert.deepEqual(names(folded), names(all));
    for (const lines of [folded, all]) {
      assert.ok(lines.some((line) => /^ {6}dormant-one /u.test(line)));
      assert.ok(!lines.some((line) => /with nothing under way/u.test(line)));
    }
  });

  /**
   * `a` at the menu, driven through `run` — the closure that renders is the one
   * the live loop refreshes through, so the mode has to survive the redraw
   * rather than live inside one call.
   */
  it('a expands operational details while programme cards remain inline', async () => {
    const shown = [];
    const asked = ['a', 'a', 'q'];
    const data = { ...DATA,
      merges: mergesSection({ merger: { pid: 7 }, now: NOW, queued: Array.from({ length: 9 }, (_, i) =>
        ({ repo: 'memoro', pr: 14000 + i, state: 'queued', since: '2026-08-29T11:50:00Z' })) }),
      dev: { running: 1, leased: 1, servers: [{ kind: 'slot', port: 8920, repo: 'memoro', state: 'leased',
        name: 'BUILD mc/preview', branch: 'goal/preview-only', url: 'http://localhost:8920' }], queue: [] },
    };
    const code = await page([], {
      collect: async () => data,
      stdout: { columns: 120, write: () => {} }, stderr: { write: () => {} }, env: {}, interactive: () => true,
      reader: { ask: async () => asked.shift() ?? null, show: (lines) => shown.push(lines.join('\n')) },
      checkAndPrintFreshInstall: async () => {},
    });
    assert.equal(code, 0);
    assert.equal(shown.length, 2);
    assert.match(shown[0], /^ {6}dormant-one {2}0 goals$/mu);
    assert.match(shown[0], /#14008 +queued/u);
    assert.match(shown[0], /goal\/preview-only/u);
    assert.match(shown[1], /dormant-one/u);
    assert.doesNotMatch(shown[1], /goal\/preview-only/u);
    assert.match(shown[1], /MERGE +memoro · 9 queued/u, 'the queue stays one row when details collapse');
    for (const text of shown) {
      assert.match(text, /^ {6}mc-ui {2}build · open 20 min/mu, 'live activity never collapses');
    }
    assert.match(shown[0], /stopping since an unknown time/u, 'runner stop is drawn in full on `a`');
    assert.match(shown[1], /New sessions paused — runner stopping/u, 'runner stop remains visible when details collapse');
  });

  describe('overview and operations across live frames', () => {
    const dataWith = (rows, root) => {
      const programmes = programmesSection({ goalRows: rows });
      return { ...pageData({ programmes }), horizons: horizonsSection({ programmes, env: { MC_WORK_ROOT: root, MC_HOME: root } }) };
    };
    it('uses the newest displayed goal numbers even when an older collect finishes late', async (t) => {
      const root = mkdtempSync(join(tmpdir(), 'mc-page-view-'));
      t.after(() => rmSync(root, { recursive: true, force: true }));
      const older = dataWith([goalRow('mc-ui', 'mc')], root);
      const newer = dataWith([goalRow('aaa', 'aaa'), goalRow('mc-ui', 'mc')], root);
      const number = newer.programmes.programmes.flatMap((g) => g.goals).find((g) => g.name === 'aaa').number;
      let release; const slow = new Promise((resolve) => { release = resolve; });
      const calls = [async () => older, () => slow, async () => newer, async () => newer];
      let slowFrame; const opened = []; const steps = [
        ({ frame }) => { slowFrame = frame(); return 'r'; },
        async () => { release(older); await slowFrame; return String(number); },
        () => 'q',
      ];
      const code = await page([], { collect: () => calls.shift()(), stdout: { columns: 120, write: () => {} },
        stderr: { write: () => {} }, env: {}, interactive: () => true, checkAndPrintFreshInstall: async () => {},
        showGoal: async (argv) => { opened.push(argv[1]); return 0; },
        reader: ({ page: frame }) => ({ show: () => {}, ask: async () => steps.shift()({ frame }) }) });
      assert.equal(code, 0);
      assert.deepEqual(opened, ['aaa/aaa']);
    });

    it('keeps operations through refresh and returns home from operations and maintenance', async (t) => {
      const root = mkdtempSync(join(tmpdir(), 'mc-page-view-'));
      t.after(() => rmSync(root, { recursive: true, force: true }));
      const data = dataWith([goalRow('mc-ui', 'mc')], root);
      const frames = []; const live = []; const steps = ['o', 'a', 'h', 'm', 'home', 'q'];
      const code = await page([], { collect: async () => data, stdout: { columns: 120, write: () => {} },
        stderr: { write: () => {} }, env: {}, interactive: () => true, checkAndPrintFreshInstall: async () => {},
        reader: ({ page: frame }) => ({ show: (lines) => frames.push(lines.join('\n')),
          ask: async () => { if (frames.length) live.push((await frame()).lines.join('\n')); return steps.shift(); } }) });
      assert.equal(code, 0);
      assert.match(frames[0], /MERGE & DEPLOY/u);
      assert.match(live[0], /MERGE & DEPLOY/u);
      assert.match(frames[1], /MERGE & DEPLOY/u);
      assert.match(frames[2], /HORIZONS/u);
      assert.match(frames[2], /^ {6}mc {2}/mu);
      assert.match(frames[3], /┌─ MAINTENANCE/u);
      assert.doesNotMatch(frames[3], /HORIZONS|^ {6}mc {2}/mu);
      assert.match(frames[4], /HORIZONS/u);
      assert.match(frames[4], /^ {6}mc {2}/mu);
    });
  });

  it('the menu writes priority through mc model and redraws the effective setting', async () => {
    const root = mkdtempSync(join(tmpdir(), 'mc-page-priority-'));
    try {
      const env = { MC_WORK_ROOT: root };
      const shown = [];
      const output = [];
      const asked = ['o', 'priority codex', 'q'];
      const render = (providerPriority) => pageData({ providerPriority });
      const code = await page([], {
        env, collect: async () => render(readModels(env).providerPriority),
        stdout: { columns: 120, write: (line) => output.push(line) }, stderr: { write: () => {} }, interactive: () => true,
        reader: { ask: async () => asked.shift() ?? null, show: (lines, key) => shown.push({ text: lines.join('\n'), key }) },
        checkAndPrintFreshInstall: async () => {},
      });
      assert.equal(code, 0);
      assert.equal(readModels(env).providerPriority, 'codex');
      assert.match(output.join(''), /provider priority: codex/u);
      assert.match(shown.at(-1).text, /PROVIDER PRIORITY  codex/u, 'the operations view shows the setting');
      assert.notEqual(shown.at(-1).key, '');
      for (const columns of [80, 120]) {
        const lines = renderPageLines(render('codex'), { columns, now: NOW }).join('\n');
        assert.match(lines, /PROVIDER PRIORITY  codex/u);
      }
      assert.ok(!readFileSync(modelsPath(env), 'utf8').includes('claude-code'), 'the real command wrote only the priority setting');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  /**
   * A page left open while `~/mc/self` fast-forwards goes on drawing with the
   * code it started on — on 2026-10-26 that showed codex-models as `invalid —
   * steps[2].kind: unknown key` a day after the review kind landed. A draw
   * that finds the commit moved makes the next RESTART start mc again.
   */
  it('starts again on the new code when the commit mc runs from moves under it', async () => {
    const commits = ['aaaaaaaa1', 'aaaaaaaa1', 'bbbbbbbb2'];
    const asked = ['a', RESTART];
    const restarted = [];
    const code = await page([], {
      collect: async () => DATA,
      stdout: { columns: 120, write: () => {} },
      stderr: { write: () => {} },
      env: {},
      interactive: () => true,
      reader: { ask: async () => asked.shift() ?? null, show: () => {} },
      commit: () => commits.shift() ?? 'bbbbbbbb2',
      restartPage: (how) => { restarted.push(how); return 7; },
      checkAndPrintFreshInstall: async () => {},
    });
    assert.equal(code, 7, 'the new page\'s exit code is this one\'s');
    assert.deepEqual(restarted.map(({ from, to }) => [from, to]), [['aaaaaaaa1', 'bbbbbbbb2']]);
  });

  it('runs mc again with the same arguments, and the wrapper\'s fd 3 when it holds one', () => {
    const calls = [];
    const written = [];
    const spawn = (bin, args, options) => { calls.push({ bin, args, stdio: options.stdio }); return { status: 3 }; };
    const code = restartPage({
      stdout: { write: (text) => written.push(text) },
      env: { MC_EMIT_SHELL_DIRECTIVES: '1' },
      from: 'aaaaaaaa1',
      to: 'bbbbbbbb2',
      spawn,
      execve: null,
      argv: ['node', '/opt/homebrew/bin/mc', '--emit-shell-directives'],
    });
    assert.equal(code, 3);
    assert.deepEqual(calls[0].args, ['/opt/homebrew/bin/mc', '--emit-shell-directives']);
    assert.deepEqual(calls[0].stdio, ['inherit', 'inherit', 'inherit', 3]);
    assert.match(written.join(''), /mc moved from aaaaaaaa to bbbbbbbb under this page/u);

    // A wrapper flag with no descriptor behind it: the restart still happens, without it.
    const fallback = [];
    restartPage({
      stdout: { write: () => {} },
      env: { MC_EMIT_SHELL_DIRECTIVES: '1' },
      spawn: (bin, args, options) => {
        fallback.push(options.stdio.length);
        return options.stdio.length > 3 ? { error: new Error('EBADF'), status: null } : { status: 0 };
      },
      execve: null,
      argv: ['node', 'mc'],
    });
    assert.deepEqual(fallback, [4, 3]);
  });

  // A restart replaces the process and starts on an empty screen: one `mc` per
  // tab, and one page in its scrollback.
  const MOVED = 'mc: mc moved from aaaaaaaa to bbbbbbbb under this page — starting it again on the new code\n';
  const restartWith = (overrides) => {
    const written = [];
    const spawned = [];
    const code = restartPage({
      stdout: { write: (text) => written.push(text) },
      env: { MC_EMIT_SHELL_DIRECTIVES: '1' },
      from: 'aaaaaaaa1',
      to: 'bbbbbbbb2',
      spawn: (bin, args, options) => { spawned.push({ bin, args, stdio: options.stdio, env: options.env }); return { status: 5 }; },
      execve: null,
      argv: ['node', '/opt/homebrew/bin/mc', '--emit-shell-directives'],
      ...overrides,
    });
    return { code, written: written.join(''), spawned };
  };

  it('restartPage: a TTY stdout gets the screen and scrollback cleared before the moved line', () => {
    const written = [];
    restartWith({ stdout: { isTTY: true, write: (text) => written.push(text) } });
    assert.equal(written.join(''), `\x1b[H\x1b[2J\x1b[3J${MOVED}`);
  });

  it('restartPage: a stdout that is not a TTY gets no escape and the line as before', () => {
    const { written } = restartWith({});
    assert.equal(written, `\n${MOVED}`);
    assert.doesNotMatch(written, /\x1b/u);
  });

  it('restartPage: with execve, the process is replaced and nothing is spawned', () => {
    const execs = [];
    const env = Object.freeze({ MC_EMIT_SHELL_DIRECTIVES: '1', MC_HOME: '/h' });
    const { spawned } = restartWith({ env, execve: (...args) => { execs.push(args); } });
    // fd 3 does not survive Node's execve, so the new image is told nothing
    // about it: no wrapper flag, no wrapper variable, the rest as it was.
    assert.deepEqual(execs, [[process.execPath, [process.execPath, '/opt/homebrew/bin/mc'], { MC_HOME: '/h' }]]);
    assert.deepEqual(spawned, []);
  });

  it('restartPage: a real exec keeps the PID and starts the new image without the wrapper flag', (t) => {
    if (typeof process.execve !== 'function') return t.skip('no process.execve before Node 22.15');
    const module = new URL('../../src/mc/commands/home.js', import.meta.url).href;
    const after = "console.log(JSON.stringify({ pid: process.pid, flag: process.env.MC_EMIT_SHELL_DIRECTIVES ?? null, args: process.argv.slice(1) }));";
    const before = [
      `import { restartPage } from ${JSON.stringify(module)};`,
      'console.log(process.pid);',
      `restartPage({ stdout: process.stdout, from: 'aaaaaaaa1', to: 'bbbbbbbb2', argv: [process.execPath, '--input-type=module', '-e', ${JSON.stringify(after)}, '--emit-shell-directives'] });`,
      "throw new Error('execve returned');",
    ].join('\n');
    const out = spawnSync(process.execPath, ['--input-type=module', '-e', before], {
      env: { ...process.env, MC_EMIT_SHELL_DIRECTIVES: '1' }, encoding: 'utf8', timeout: 30000,
    });
    assert.equal(out.status, 0, out.stderr);
    const lines = out.stdout.trim().split('\n');
    const replaced = JSON.parse(lines.at(-1));
    assert.equal(replaced.pid, Number(lines[0]), 'the same process, replaced');
    assert.equal(replaced.flag, null);
    assert.ok(!replaced.args.includes('--emit-shell-directives'), replaced.args.join(' '));
  });

  it('restartPage: with execve undefined, mc is spawned and waited on as before', () => {
    // Node 22 before 22.15 has no `process.execve`: the default is undefined
    // there, and an undefined dependency falls to that default.
    const real = process.execve;
    process.execve = undefined;
    let result;
    try {
      result = restartWith({ execve: undefined });
    } finally {
      process.execve = real;
    }
    const { code, spawned } = result;
    assert.equal(code, 5);
    assert.equal(spawned.length, 1);
    assert.equal(spawned[0].bin, process.execPath);
    assert.deepEqual(spawned[0].args, ['/opt/homebrew/bin/mc', '--emit-shell-directives']);
    assert.deepEqual(spawned[0].stdio, ['inherit', 'inherit', 'inherit', 3]);
    assert.deepEqual(spawned[0].env, { MC_EMIT_SHELL_DIRECTIVES: '1' });
  });

  it('restartPage: with an execve that throws, mc is spawned and waited on as before', () => {
    let tried = 0;
    const env = Object.freeze({ MC_EMIT_SHELL_DIRECTIVES: '1', MC_HOME: '/h' });
    const { code, spawned } = restartWith({ env, execve: () => { tried += 1; throw new Error('ENOEXEC'); } });
    assert.equal(tried, 1);
    assert.equal(code, 5);
    assert.equal(spawned.length, 1);
    assert.deepEqual(spawned[0].args, ['/opt/homebrew/bin/mc', '--emit-shell-directives']);
    assert.deepEqual(spawned[0].stdio, ['inherit', 'inherit', 'inherit', 3]);
    assert.equal(spawned[0].env, env, 'the failed exec must leave the wrapper environment intact for spawn');
  });

  it('reads no commit when mc is not running from a checkout, or git does not answer', () => {
    assert.equal(codeCommit({ checkout: null }), null);
    assert.equal(codeCommit({ checkout: '/x', spawn: () => ({ status: 128, stdout: '' }) }), null);
    assert.equal(codeCommit({ checkout: '/x', spawn: () => ({ status: 0, stdout: 'abc\n' }) }), 'abc');
  });

  it('fits the terminal it is printed in, from 60 columns to 160', () => {
    for (const columns of [40, 60, 100, 200]) {
      const wide = Math.max(60, Math.min(columns, 160));
      const lines = renderPageLines(DATA, { columns, version: '0.7.11', now: NOW });
      const over = lines.filter((line) => width(line) > wide);
      assert.deepEqual(over, [], `${columns} columns: ${over.join('\n')}`);
      assert.ok(lines.some((line) => /runner running/u.test(line)), `${columns} columns lost runner diagnostics`);
    }
  });

  it('colours only a terminal, and only when NO_COLOR is unset or empty', () => {
    assert.equal(colourFor({ isTTY: true }, {}), true);
    assert.equal(colourFor({ isTTY: true }, { NO_COLOR: '' }), true);
    assert.equal(colourFor({ isTTY: true }, { NO_COLOR: '1' }), false);
    // The convention is any non-empty value; `!== '1'` was the old bug.
    assert.equal(colourFor({ isTTY: true }, { NO_COLOR: 'true' }), false);
    assert.equal(colourFor({ isTTY: false }, {}), false);
    assert.equal(colourFor(undefined, {}), false);
    assert.equal(columnsFor({ columns: 12 }), 60);
    assert.equal(columnsFor({ columns: 400 }), 160);
    assert.equal(columnsFor({}), 100);
    const plain = renderPage(DATA, { columns: 100, colour: false, now: NOW });
    const painted = renderPage(DATA, { columns: 100, colour: true, now: NOW });
    assert.ok(!/\u001b\[/u.test(plain), 'a page that is not a terminal carries no escapes');
    assert.ok(/\u001b\[32m/u.test(painted), 'green is running');
  });

  it('--json is the object the renderer takes, one key per section', async () => {
    let out = '';
    const code = await page(['--json'], {
      collect: async () => DATA, stdout: { write: (s) => { out += s; } }, checkAndPrintFreshInstall: async () => {},
    });
    assert.equal(code, 0);
    const parsed = JSON.parse(out);
    assert.deepEqual(Object.keys(parsed), ['runner', 'sessions', 'merges', 'intake', 'programmes', 'language', 'caches', 'notes']);
    assert.equal(parsed.programmes.programmes[0].goals[0].name, 'avatar-self-serve');
    // Rendering the parsed JSON gives the same page: the two cannot drift.
    assert.equal(renderPage(parsed, { columns: 100, now: NOW }), renderPage(DATA, { columns: 100, now: NOW }));
  });
});

describe('collectPage', () => {
  it('shows only the current deploy progress with status and pid above the step bar', async (t) => {
    const root = workRootFixture();
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const env = { MC_WORK_ROOT: root, MC_HOME: join(root, 'home'), MC_REPOS_HOME: join(root, 'repos'), MC_REPOS: '' };
    const started = '2026-08-29T11:55:00Z';
    recordStart({ sha: 'b3e65b6', pid: 4242, started }, env);
    const progress = deployProgress({ key: { started }, root }, { env, pid: 4242 });
    progress.output('▸ Build the app bundle and shell\n');
    const collect = () => collectPage({ env, repos: [], offline: true, now: NOW, alive: (pid) => pid === 4242,
      run: () => ({ status: 1, stdout: '' }), checkout: null });
    const data = await collect();
    assert.equal(data.runner.production.progress.step, 'Build the app bundle and shell');
    for (const columns of [60, 80, 120]) {
      const lines = renderPageLines(data, { columns });
      const header = lines.findIndex((row) => row.includes('ATTEMPT'));
      assert.match(lines[header], /ATTEMPT +b3e65b6 · running[^\n]* · pid 4242/u);
      assert.match(lines[header + 1], /│ \[━●··\] · Build the app bundle and shell/u);
      assert.ok(lines.every((row) => width(row) <= columns));
    }
    // A new attempt cannot inherit a previous attempt's build phase.
    recordStart({ sha: 'c123456', pid: 4242, started: '2026-08-29T11:56:00Z' }, env);
    const next = await collect();
    assert.equal(next.runner.production.progress, null);
    assert.match(renderPage(next, { columns: 120 }), /\[····\] · progress unknown/u);
  });

  // The page is another process than the runner it reports on: a predecessor's
  // full run is read from the claim file it wrote, by its pid
  // (mc-tests/full-run-survives-handover).
  it('names the full run a handed-over predecessor measures, read from its claim by pid, and a predecessor with sessions only as before', async (t) => {
    const root = workRootFixture();
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const env = { MC_WORK_ROOT: root, MC_HOME: join(root, 'home'), MC_REPOS_HOME: join(root, 'repos'), MC_REPOS: '' };
    const sha = '1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9012';
    writeFileSync(join(root, 'runner', 'runner.json'), JSON.stringify({ pid: process.pid, started: '2026-08-29T10:00:00Z', predecessor: { pid: 4242 } }));
    const collect = () => collectPage({ env, repos: [], offline: true, now: NOW, alive: (pid) => pid === 4242 || pid === process.pid,
      run: () => ({ status: 1, stdout: '' }), checkout: null });
    const mcLineOf = (data) => renderPageLines(data, { columns: 220, now: NOW }).find((row) => /^ {4}MC /u.test(row));
    claimFullRun({ repo: 'memoro-cli', sha, verb: 'full run', root: env.MC_HOME, pid: 4242, alive: () => true, now: () => new Date('2026-11-16T10:00:00.000Z') });
    // A claim of another process is not the predecessor's.
    claimFullRun({ repo: 'memoro', sha, verb: 'mc deploy', root: env.MC_HOME, pid: 5555, alive: () => true, now: () => new Date('2026-11-16T09:00:00.000Z') });
    const data = await collect();
    assert.deepEqual(data.mc.predecessor, { pid: 4242, steps: [], runs: [{ repo: 'memoro-cli', sha, since: '2026-11-16T10:00:00.000Z' }] });
    const line = mcLineOf(data);
    assert.match(line, /pid 4242 finishing a full run of memoro-cli at 1a2b3c4 since 2026-11-16 10:00/u);
    assert.doesNotMatch(line, /finishing 0 sessions|memoro at/u);
    // The same predecessor with a session and no claim reads as it did before.
    rmSync(join(env.MC_HOME, 'full-runs.json'), { force: true });
    writeFileSync(join(root, 'runner', 'current-memoro-cli.json'), JSON.stringify({
      name: 'mc-ui', kind: 'step', repo: 'memoro-cli', tool: 'claude', model: 'opus', check_in_minutes: 60, check_ins: 0,
      started: '2026-08-29T11:40:00Z', pid: 4242, worktree: `${root}/mc-ui/memoro-cli`,
    }));
    const sessions = await collect();
    assert.deepEqual(sessions.mc.predecessor, { pid: 4242, steps: ['mc-ui'], runs: [] });
    assert.match(mcLineOf(sessions), /pid 4242 finishing 1 session \(mc-ui\)/u);
  });

  /** A work root of real files — and no git, no gh, no tmux. */
  function workRootFixture() {
    const root = mkdtempSync(join(tmpdir(), 'mc-page-'));
    mkdirSync(join(root, 'runner', 'log'), { recursive: true });
    writeFileSync(join(root, 'runner', 'runner.json'), JSON.stringify({ pid: process.pid, started: '2026-08-29T10:00:00Z' }));
    writeFileSync(join(root, 'runner', 'current-memoro-cli.json'), JSON.stringify({
      name: 'mc-ui', kind: 'step', repo: 'memoro-cli', tool: 'claude', model: 'opus', check_in_minutes: 60, check_ins: 0,
      started: '2026-08-29T11:40:00Z', pid: process.pid, worktree: `${root}/mc-ui/memoro-cli`,
    }));
    writeFileSync(join(root, 'runner', 'current-memoro.json'), JSON.stringify({
      name: 'docx-editor', kind: 'step', repo: 'memoro', tool: 'claude', model: 'opus', check_in_minutes: 60, check_ins: 0,
      started: '2026-08-29T11:50:00Z', pid: process.pid, worktree: `${root}/docx-editor/memoro`,
    }));
    mkdirSync(join(root, 'runner', 'foreground'), { recursive: true });
    writeFileSync(join(root, 'runner', 'foreground', `${process.pid}.json`), JSON.stringify({
      verb: 'brief', area: 'brief', tool: 'claude', model: 'opus', pid: process.pid, started: '2026-08-29T11:00:00Z',
    }));
    writeFileSync(join(root, 'runner', 'log', 'runs.tsv'), TSV);
    // What `mc deploy` wrote, and what the helper's last collect heard from
    // `/api/version` — the page's whole knowledge of production, both offline.
    writeFileSync(join(root, 'runner', 'log', 'deploys.tsv'), [
      'started\tended\tsha\tbuild\tholder\toutcome\tlive_commit\tlive_build\tstopped_at\tnote',
      '2026-08-29T09:40:00Z\t2026-08-29T10:00:00Z\t1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9012\t813\tmartin@laptop\tdeployed\t1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9012\t813\t\t',
      '',
    ].join('\n'));
    writeFileSync(join(root, 'runner', 'version.json'), JSON.stringify({
      fetched: '2026-08-29T11:00:00Z',
      version: { commit: 'b3e65b6c5d4e3f2a1b0c9d8e7f6a5b4c3d2e1f00', build: 23533, build_time: '2026-08-29T09:50:00Z' },
    }));
    writeFileSync(join(root, 'runner', 'merges.json'), JSON.stringify([{
      repo: 'memoro-cli', pr: 674, branch: 'mc-ui', since: '2026-08-29T11:30:00Z', state: 'queued',
      holder: { name: 'martin@laptop' },
    }]));
    writeFileSync(join(root, 'queue.md'), '# the queue\nmc-ui\ndocx-editor\n');
    mkdirSync(join(root, 'areas', 'memoro-cli', 'system', 'proposals'), { recursive: true });
    mkdirSync(join(root, 'intake'), { recursive: true });
    writeFileSync(join(root, 'intake', 'errors-2026-08-29.md'), '# Errors\n\n## New since the last digest\n\n- ! `abc` — 41x 500 — loud\n');
    writeFileSync(join(root, 'intake', 'screenshot.png'), 'pending');
    mkdirSync(join(root, 'intake', 'archive'), { recursive: true });
    writeFileSync(join(root, 'intake', 'archive', 'old.md'), 'archived');
    writeFileSync(join(root, 'areas', 'memoro-cli', 'system', 'proposals', '2026-08-29-mc-one.md'), 'A proposal, with no heading — mc counts it either way.\n');
    for (const area of ['mc-ui', 'docx-editor']) mkdirSync(join(root, area, 'memoro-cli', '.git'), { recursive: true });
    // One goal under the programmes home: PROGRAMMES reads it from there.
    const goal = join(root, 'programs', 'mc', 'goals', 'mc-ui');
    mkdirSync(goal, { recursive: true });
    writeFileSync(join(goal, 'GOAL.json'), goalJson({ title: 'The page' }));
    writeFileSync(join(goal, 'LOG.md'), '');
    const trust = join(root, 'areas', 'memoro', 'trust', 'proposals');
    mkdirSync(join(trust, 'archive'), { recursive: true });
    writeFileSync(join(trust, '2026-08-29-memoro-two.md'), 'two');
    writeFileSync(join(trust, '2026-08-29-memoro-three.md'), 'three');
    writeFileSync(join(trust, 'archive', 'old.md'), 'archived');
    // The old places, which nothing reads any more: the ownerless root and a programme's own proposals/.
    mkdirSync(join(root, 'proposals'), { recursive: true });
    writeFileSync(join(root, 'proposals', '2026-08-29-mc-root.md'), 'root');
    mkdirSync(join(root, 'programs', 'mc', 'proposals'), { recursive: true });
    writeFileSync(join(root, 'programs', 'mc', 'proposals', '2026-08-29-mc-programme.md'), 'programme');
    return root;
  }

  /**
   * The horizons the overview reads: real horizon records and real PROGRAMME.json records under a fixture home,
   * collected by `collectPage` with no network. `plan` is the plan-branch pull requests the cache holds.
   */
  function horizonsFixture({ plan = [] } = {}) {
    const root = workRootFixture();
    const env = { MC_WORK_ROOT: root, MC_HOME: root };
    const horizon = (slug, state, position, extra = {}) => {
      mkdirSync(join(horizonsDir(env), slug), { recursive: true });
      writeFileSync(join(horizonsDir(env), slug, 'horizon.json'), JSON.stringify({
        schema: 'mc-desk-horizon', version: 1, slug, title: `Title of ${slug}`, state, position,
        set_at: '2026-11-14T10:00:00.000Z', set_by: 'martin', ...extra,
      }));
    };
    const record = (name, horizonSlug, state = 'open') => {
      mkdirSync(join(programsHome(env), name), { recursive: true });
      const draft = newRecord({ horizon: horizonSlug, end: 'it is over', createdBy: 'person', now: NOW });
      writeRecord(join(programsHome(env), name), state === 'open' ? { ...draft, state, legacy: true } : draft);
    };
    const collect = (over = {}) => collectPage({
      claudeSettings: () => null, env, now: NOW, repos: [], offline: true, checkout: null,
      exec: async () => ({ ok: false, stdout: '' }), run: () => ({ status: 1, stdout: '' }), git: () => null,
      cache: { loadPrs: () => ({ prs: plan.map((name, i) => ({ repo: 'memoro', number: 9000 + i, headRefName: `plan/${name}`, title: `Plan: ${name}`, updatedAt: '2026-08-29T11:00:00Z' })), fetched: '2026-08-29T11:00:00Z', age_seconds: 60 }), savePrs: () => {} },
      ...over,
    });
    return { root, env, horizon, record, collect };
  }

  it('removes a done record in place but keeps it while a physical goal exists', async (t) => {
    const fx = horizonsFixture({ plan: ['finished'] });
    t.after(() => rmSync(fx.root, { recursive: true, force: true }));
    fx.horizon('first', 'open', 1);
    fx.record('finished', 'first');
    const file = join(programsHome(fx.env), 'finished', 'PROGRAMME.json');
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), state: 'done' }));
    let page = await fx.collect();
    assert.deepEqual(page.horizons.open[0].programmes, []);
    assert.ok(!page.programmes.programmes.some((group) => group.programme === 'finished'));
    assert.deepEqual(maintenanceItems(page).filter((item) => item.key === 'pr:memoro#9000').map((item) => item.key), ['pr:memoro#9000']);
    mkdirSync(join(programsHome(fx.env), 'finished', 'goals', 'still-live'), { recursive: true });
    page = await fx.collect();
    assert.deepEqual(page.horizons.open[0].programmes, ['finished']);
    assert.ok(page.programmes.programmes.some((group) => group.programme === 'finished'));
  });

  it('keeps a recordless local programme visible without repository membership', async (t) => {
    const fx = horizonsFixture();
    t.after(() => rmSync(fx.root, { recursive: true, force: true }));
    mkdirSync(join(programsHome(fx.env), 'recordless'), { recursive: true });
    const page = await fx.collect();
    assert.deepEqual(page.programmes.programmes.map((group) => group.programme), ['mc', 'recordless']);
    assert.deepEqual(page.horizons.none, ['mc', 'recordless']);
  });

  it('reports a session without programme membership as a stray rather than a card', async (t) => {
    const fx = horizonsFixture();
    t.after(() => rmSync(fx.root, { recursive: true, force: true }));
    writeFileSync(join(fx.root, 'runner', 'foreground', `${process.pid}.json`), JSON.stringify({
      verb: 'plan', area: 'programs/vanished', tool: 'codex', model: 'sol', pid: process.pid, started: '2026-08-29T11:00:00Z',
    }));
    const page = await fx.collect();
    assert.ok(!page.programmes.programmes.some((g) => g.programme === 'vanished'));
    assert.ok(!page.horizons.none.includes('vanished'));
    // A plan session left open is a stray since `mc plan` went (2026-11-21), drawn once.
    assert.deepEqual(maintenanceItems(page).filter((item) => item.text.includes('mc plan with no programme')).map((item) => item.key), ['stray:programs/vanished']);
  });

  it('shows an archive turn and its competing attention sources until completion', async (t) => {
    const fx = horizonsFixture();
    t.after(() => rmSync(fx.root, { recursive: true, force: true }));
    fx.horizon('first', 'open', 1);
    fx.record('finished', 'first');
    const dir = join(programsHome(fx.env), 'finished');
    const record = join(dir, 'PROGRAMME.json');
    writeFileSync(record, JSON.stringify({ ...JSON.parse(readFileSync(record, 'utf8')), state: 'ready' }));
    const archived = join(dir, 'goals', '.archive', 'work');
    mkdirSync(archived, { recursive: true });
    writeFileSync(join(archived, 'GOAL.json'), goalJson({ stage: 'done' }));
    const stateFile = join(fx.root, 'runner', 'archive-turn', 'finished.json');
    mkdirSync(dirname(stateFile), { recursive: true });
    const state = { schema: 'mc-archive-turn', version: 1, programme: 'finished', failures: [], items: [], reading: null, destination: null };
    const save = () => writeFileSync(stateFile, JSON.stringify(state));
    const check = async (expected, reason) => {
      const page = await fx.collect();
      assert.deepEqual(page.horizons.open[0].programmes, ['finished']);
      const group = page.programmes.programmes.find((g) => g.programme === 'finished');
      assert.deepEqual(group.archive, expected);
      const lines = renderPageLines(page, { columns: 160, now: NOW, overview: true });
      assert.equal(horizonFigures(page)[0].programmes, 1);
      assert.ok(lines.some((line) => line.includes('1 programme')), lines.join('\n'));
      const frame = programmeEntriesOf(lines).get('finished');
      assert.ok(frame.heading.includes(expected.status === 'pending' ? 'archive pending' : 'archive needs attention'));
      if (reason) assert.ok(frame.body.some((line) => line.includes(reason)), lines.join('\n'));
    };
    // Closed and foreign items do not mask the due turn.
    const foreignAt = '2026-10-01T00:00:00Z';
    for (const [reference, stateName] of [['archive:other', 'for-martin'], ['archive:finished', 'closed']]) {
      writeDeskItem({ schema: 'mc-desk-item', version: 1, id: deskItemId('archive', reference, foreignAt), kind: 'archive', reference, source_at: foreignAt, opened_at: foreignAt, state: stateName, sort: 'text', reversible: null, due_at: null, outcome: null }, { env: fx.env });
    }
    await check({ status: 'pending' });
    state.failures.push({ at: '2026-11-01T00:00:00Z', reason: 'first failure' }); save();
    await check({ status: 'attention', reason: 'first failure' }, 'first failure');
    // The runner is retrying while the earlier failure and a new desk item coexist.
    const current = join(fx.root, 'runner', 'current-memoro-cli.json');
    writeFileSync(current, JSON.stringify({ name: 'archive:finished', kind: 'plan', repo: 'memoro-cli', tool: 'codex', model: 'sol', started: '2026-08-29T11:40:00Z', pid: process.pid }));
    assert.ok((await fx.collect()).runner.sessions.some((session) => session.name === 'archive:finished'));
    const source = '2026-11-02T00:00:00Z';
    const write = (path, text) => {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, text);
    };
    const { item } = recordArchiveFailure({
      reason: 'second failure', at: source,
      programme: 'finished', root: fx.root, env: fx.env, itemDirectory, write,
      read: (path) => readFileSync(path, 'utf8'),
      writeJson: (path, value) => write(path, JSON.stringify(value)),
      lock: (_root, update) => update(),
    });
    assert.equal(item.state, 'for-martin', 'the second failure opens the item');
    await check({ status: 'attention', reason: 'see the desk' }, 'see the desk');
    // Reserved items and a retry keep their own reason ahead of recorded failures.
    item.state = 'for-martin';
    item.sort = 'reserved'; writeDeskItem(item, { env: fx.env });
    writeFileSync(join(itemDirectory(item, fx.env), 'brief.md'), '# Repair the record\n');
    await check({ status: 'attention', reason: 'see the desk' }, 'see the desk');
    writeFileSync(join(itemDirectory(item, fx.env), 'brief.md'), 'verdict: NOT OK\n');
    await check({ status: 'attention', reason: 'see the desk' }, 'see the desk');
    writeFileSync(join(itemDirectory(item, fx.env), 'brief.md'), 'Fix the archive record\n');
    await check({ status: 'attention', reason: 'Fix the archive record' }, 'Fix the archive record');
    const live = join(dir, 'goals', 'new-work');
    mkdirSync(live, { recursive: true });
    let page = await fx.collect();
    assert.equal(page.programmes.programmes.find((g) => g.programme === 'finished').archive, null);
    rmSync(live, { recursive: true });
    // A pending previous destination belongs to the old archive, not its successor.
    state.destination = join(fx.root, 'archive', 'programs', 'finished'); save();
    await check({ status: 'attention', reason: 'previous archive repair' }, 'previous archive repair');
    state.destination = null; save();
    item.state = 'closed'; writeDeskItem(item, { env: fx.env });
    state.items.push({ id: item.id, opened_at: source }); save();
    await check({ status: 'pending' });
    rmSync(current);
    writeFileSync(stateFile, '{ invalid');
    const unreadable = await fx.collect();
    assert.match(unreadable.programmes.programmes.find((g) => g.programme === 'finished').archive.reason, /is unreadable/u);
    save();
    rmSync(archived, { recursive: true });
    page = await fx.collect();
    assert.equal(page.programmes.programmes.find((g) => g.programme === 'finished').archive, null, 'ready without an archived done goal is ordinary work');
    writeFileSync(record, JSON.stringify({ ...JSON.parse(readFileSync(record, 'utf8')), state: 'done' }));
    const completed = await fx.collect();
    assert.deepEqual(completed.horizons.open[0].programmes, []);
    assert.ok(!completed.programmes.programmes.some((g) => g.programme === 'finished'));
    assert.equal(horizonFigures(completed)[0].programmes, 0);
    assert.ok(renderPageLines(completed, { columns: 160, now: NOW, overview: true }).some((line) => line.includes('No programmes')));
  });

  it('keeps the final-record repair on the desk after the programme moves', async (t) => {
    const fx = horizonsFixture({ plan: ['finished'] });
    t.after(() => rmSync(fx.root, { recursive: true, force: true }));
    fx.horizon('first', 'open', 1);
    fx.record('finished', 'first');
    const dir = join(programsHome(fx.env), 'finished');
    const destination = join(fx.root, 'archive', 'programs', 'finished');
    mkdirSync(dirname(destination), { recursive: true });
    renameSync(dir, destination);
    writeFileSync(join(fx.root, 'runner', 'foreground', `${process.pid}.json`), JSON.stringify({
      verb: 'plan', area: 'programs/finished', tool: 'codex', model: 'sol', pid: process.pid, started: '2026-08-29T11:00:00Z',
    }));
    const stateFile = join(fx.root, 'runner', 'archive-turn', 'finished.json');
    mkdirSync(dirname(stateFile), { recursive: true });
    writeFileSync(stateFile, JSON.stringify({ schema: 'mc-archive-turn', version: 1, programme: 'finished', failures: [], items: [], reading: null, destination }));
    const at = '2026-11-02T00:00:00Z';
    const item = { schema: 'mc-desk-item', version: 1, id: deskItemId('archive', 'archive:finished', at), kind: 'archive', reference: 'archive:finished', source_at: at, opened_at: at, state: 'for-martin', sort: 'reserved', reversible: null, due_at: null, outcome: null };
    writeDeskItem(item, { env: fx.env });
    const page = await fx.collect();
    assert.deepEqual(page.horizons.open[0].programmes, []);
    assert.ok(!page.programmes.programmes.some((g) => g.programme === 'finished'));
    assert.deepEqual(page.desk.acts.filter((entry) => entry.id === item.id).map((entry) => entry.reference), ['archive:finished']);
    assert.deepEqual(maintenanceItems(page).filter((entry) => entry.key === 'pr:memoro#9000').map((entry) => entry.key), ['pr:memoro#9000']);
    assert.deepEqual(maintenanceItems(page).filter((entry) => entry.text.includes('mc plan with no programme')).map((entry) => entry.key), ['stray:programs/finished']);
    assert.equal(horizonFigures(page)[0].programmes, 0);
    assert.ok(renderPageLines(page, { columns: 160, now: NOW, overview: true }).some((line) => line.includes('No programmes')));
  });

  it('collects a draft with no goals into JSON and draws draft at 160 and 80 columns', async (t) => {
    const fx = horizonsFixture();
    t.after(() => rmSync(fx.root, { recursive: true, force: true }));
    fx.horizon('first', 'open', 1);
    fx.record('draft-programme', 'first', 'draft');
    const data = await fx.collect();
    const json = JSON.parse(JSON.stringify(data));
    const group = json.programmes.programmes.find(group => group.programme === 'draft-programme');
    assert.equal(group.record_state, 'draft');
    assert.deepEqual(group.goals, []);
    assert.equal('sign_off_waiting' in group, false, 'no sign-off field');
    assert.deepEqual(json.horizons.open[0].programmes, ['draft-programme']);
    for (const columns of [160, 80]) {
      const lines = renderPageLines(data, { columns, now: NOW, overview: true });
      const frame = programmeEntriesOf(lines).get('draft-programme');
      assert.ok(frame, `${columns}: draft is under way, drawn in its own frame\n${lines.join('\n')}`);
      assert.match(frame.heading, /draft-programme {2}draft/u);
      assert.doesNotMatch(frame.heading, /dormant|phase/u);
      assert.ok(lines.every(line => width(line) <= columns), `${columns}: width`);
    }
  });

  it('carries the programme draft state to a goal line and restores it after ready', async (t) => {
    const fx = horizonsFixture();
    t.after(() => rmSync(fx.root, { recursive: true, force: true }));
    fx.record('mc', null, 'draft');
    const data = await fx.collect();
    const group = data.programmes.programmes.find(group => group.programme === 'mc');
    assert.equal(group.record_state, 'draft');
    for (const columns of [160, 80]) {
      const lines = drawPage(data, { columns, now: NOW });
      assert.ok(!lines.some(line => line.includes('mc is draft')), 'the heading says draft; no goal repeats it');
      assert.ok(lines.some(line => /status paused/u.test(line)), 'a ready goal of a draft programme reads paused');
      assert.ok(!lines.some(line => /status ready/u.test(line)));
      assert.ok(lines.every(line => width(line) <= columns));
    }
    const recordPath = join(programsHome(fx.env), 'mc', 'PROGRAMME.json');
    writeFileSync(recordPath, JSON.stringify({ ...JSON.parse(readFileSync(recordPath, 'utf8')), state: 'ready' }));
    const ready = await fx.collect();
    const free = ready.programmes.programmes.find(group => group.programme === 'mc');
    assert.equal(free.record_state, 'ready');
    const lines = drawPage(ready, { columns: 80, now: NOW });
    assert.ok(!lines.some(line => line.includes('mc is draft')));
    assert.ok(!lines.some(line => /status paused/u.test(line)), 'ready restores the goal\'s status');
    assert.equal(free.goals[0].phase, group.goals[0].phase);
    assert.notEqual(pageKey(data), pageKey(ready), 'ready redraws');
  });

  it('heads a programme with name and phase, or fallback horizon and record state in Other', () => {
    const data = { horizons: { open: [{ slug: 'first', title: 'First', position: 5, programmes: ['p'] }], none: ['d'], unreadable: [], error: null } };
    const group = { programme: 'p', number: 7, record_state: 'open', current_phase: 2, horizon: 'first', priority: 3, finished: 4, goals: [{ stage: 'build', phase: 2 }, { stage: 'plan', phase: 3 }] };
    const draft = { programme: 'd', number: 8, record_state: 'draft', current_phase: 1, goals: [{ stage: 'build', phase: 1 }] };
    const dormant = { programme: 'connectors-and-drift', number: 9, record_state: 'ready', goals: [] };
    const head = (item, columns = 96) => programmeHeading(text => text, columns - 8, data, item, programmeFacts(item));
    assert.deepEqual(head(group), ['p  phase 2 of 3 · 2 goals · priority 3 · 4 finished in tree']);
    assert.deepEqual(head(draft), ['d  no horizon · draft · 1 goal']);
    assert.deepEqual(head(dormant), ['connectors-and-drift  no horizon · ready · 0 goals']);
    const wrapped = head({ ...group, programme: 'x'.repeat(60) }, 80);
    assert.ok(wrapped.every((row) => width(row) <= 72));
    assert.ok(wrapped.slice(1).every((row) => row.startsWith('  ')));
    assert.match(programmeHeading(text => text, 158, { horizons: { open: [], none: [], unreadable: [] } }, { ...group, horizon: 'ghost', horizon_state: 'not held' }, programmeFacts(group))[0], /horizon ghost \(not held\)/u);
  });

  it('numbers the programmes after the goals and reads the horizon each record names, with its state', async (t) => {
    const fx = horizonsFixture({ plan: ['plan-only'] });
    t.after(() => rmSync(fx.root, { recursive: true, force: true }));
    fx.horizon('second', 'open', 2);
    fx.horizon('first', 'open', 1);
    fx.horizon('done-one', 'reached', null, { reached_at: '2026-11-14T11:00:00.000Z' });
    fx.horizon('gone', 'dropped', null, { dropped_at: '2026-11-14T11:00:00.000Z' });
    mkdirSync(join(horizonsDir(fx.env), 'broken'), { recursive: true });
    writeFileSync(join(horizonsDir(fx.env), 'broken', 'horizon.json'), '{ not json');
    fx.record('p-second', 'second');
    fx.record('p-first', 'first');
    fx.record('p-reached', 'done-one');
    fx.record('p-dropped', 'gone');
    fx.record('p-unheld', 'ghost');
    fx.record('p-broken', 'broken');
    fx.record('p-none', null);
    mkdirSync(join(programsHome(fx.env), 'p-invalid'), { recursive: true });
    writeFileSync(join(programsHome(fx.env), 'p-invalid', 'PROGRAMME.json'), '{ "schema": "nope" }');
    const data = await fx.collect();
    const groups = data.programmes.programmes;
    const by = Object.fromEntries(groups.map((group) => [group.programme, group]));

    // Goal numbers are the goals'; programmes follow in name order. A PR alone is not membership.
    assert.deepEqual(groups.map((group) => group.programme), [...groups.map((group) => group.programme)].sort());
    assert.deepEqual(groups.map((group) => group.number), groups.map((_, i) => data.programmes.count + 1 + i));
    assert.deepEqual(data.programmes.programmes.flatMap((group) => group.goals).map((goal) => goal.number), [1], 'the goals keep 1..N');
    assert.equal(by['plan-only'], undefined);
    assert.equal(maintenanceItems(data).filter((item) => item.key === 'pr:memoro#9000').length, 1);

    assert.deepEqual(Object.fromEntries(groups.map((group) => [group.programme, [group.horizon, group.horizon_state]])), {
      mc: [null, null],
      'p-broken': ['broken', 'not held'],
      'p-dropped': ['gone', 'dropped'],
      'p-first': ['first', 'open'],
      'p-invalid': [null, null],
      'p-none': [null, null],
      'p-reached': ['done-one', 'reached'],
      'p-second': ['second', 'open'],
      'p-unheld': ['ghost', 'not held'],
    });
    assert.equal(by['p-invalid'].record_invalid, true);

    // The open horizons in the desk's order (position 1 before 2), the programmes naming each; every other programme under none.
    assert.deepEqual(data.horizons.open.map((item) => [item.slug, item.position, item.programmes]), [
      ['first', 1, ['p-first']], ['second', 2, ['p-second']],
    ]);
    assert.deepEqual(data.horizons.none, ['mc', 'p-broken', 'p-dropped', 'p-invalid', 'p-none', 'p-reached', 'p-unheld']);
    assert.deepEqual(data.horizons.unreadable, ['broken']);
    assert.equal(data.horizons.error, null);
  });

  /** The overview's facts, collected from real horizon, programme and goal records and cached plan PRs. */
  async function overviewData(t) {
    const fx = horizonsFixture({ plan: ['plan-only', 'p-unheld', 'p-pr'] });
    t.after(() => rmSync(fx.root, { recursive: true, force: true }));
    for (const [slug, position] of [['pr', 4], ['second', 2], ['first', 1], ['empty', 5], ['unknown', null]]) {
      fx.horizon(slug, 'open', position);
    }
    fx.horizon('done-one', 'reached', null, { reached_at: '2026-11-14T11:00:00.000Z' });
    fx.horizon('gone', 'dropped', null, { dropped_at: '2026-11-14T11:00:00.000Z' });
    mkdirSync(join(horizonsDir(fx.env), 'broken'), { recursive: true });
    writeFileSync(join(horizonsDir(fx.env), 'broken', 'horizon.json'), '{ not json');
    for (const [name, slug] of [
      ['mc', 'first'], ['p-second', 'second'], ['p-dormant-second', 'second'], ['p-unknown', 'unknown'],
      ['p-pr', 'pr'], ['p-unheld', 'ghost'], ['p-none', null], ['p-reached', 'done-one'],
      ['p-dropped', 'gone'], ['p-broken', 'broken'],
    ]) fx.record(name, slug);
    fx.record('p-draft', 'pr', 'draft');
    mkdirSync(join(programsHome(fx.env), 'p-invalid'), { recursive: true });
    writeFileSync(join(programsHome(fx.env), 'p-invalid', 'PROGRAMME.json'), '{ "schema": "nope" }');
    const goal = (programme, name, fields) => {
      const dir = join(programsHome(fx.env), programme, 'goals', name);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'GOAL.json'), goalJson(fields));
      writeFileSync(join(dir, 'LOG.md'), '');
      return dir;
    };
    const held = goal('p-second', 'held-goal', { title: 'Held Goal' });
    writeFileSync(join(held, '.hold.json'), JSON.stringify({ by: 'martin', at: '2026-11-14T10:00:00Z', reason: 'waiting' }));
    goal('p-unknown', 'dropped-goal', { title: 'Dropped Goal', stage: 'dropped' });
    goal('plan-only', 'other-goal', { title: 'Other Goal' });

    const data = await fx.collect();
    data.runner.sessions = [{
      kind: 'build', goal: 'mc/mc-ui', repo: 'memoro-cli', tool: 'codex', model: 'gpt-6.2-sol', pid: 4000,
      started: '2026-08-29T11:55:00Z', elapsed_seconds: 300,
    }];
    data.programmes.programmes.find((p) => p.programme === 'p-unheld').sessions = [{
      kind: 'programme', name: 'p-unheld', tool: 'codex', model: 'gpt-6.2-sol', pid: 4001, started: '2026-08-29T11:50:00Z',
    }];
    return data;
  }

  const sectionText = (rows) => rows.map((row) => row.trim()).join(' ').replace(/ +/gu, ' ');

  function checkGroupedOverview(data, expand) {
    const expected = [
      { title: '01  Title of first', facts: '1 programme · 1 goal open · 1 running', active: ['mc'], folded: [] },
      { title: '02  Title of second', facts: '2 programmes · 1 goal open · 1 held', active: ['p-second'], folded: ['p-dormant-second'] },
      { title: '04  Title of pr', facts: '2 programmes · 1 draft · 0 goals open · 1 PR', active: ['p-draft', 'p-pr'], folded: [] },
      { title: '05  Title of empty', facts: 'No programmes · 0 goals open', active: [], folded: [] },
      { title: 'Title of unknown', facts: '1 programme · 0 goals open · 1 finished in tree', active: [], folded: ['p-unknown'] },
      { title: 'OTHER PROGRAMMES', facts: '', active: ['p-unheld', 'plan-only'], folded: ['p-broken', 'p-dropped', 'p-invalid', 'p-none', 'p-reached'] },
    ];
    for (const columns of [160, 100, 96, 60]) {
      const options = { columns, now: NOW, expand, overview: true };
      const lines = renderPageLines(data, options);
      assert.ok(lines.every((row) => width(row) <= columns), `${columns}: ${lines.filter((row) => width(row) > columns).join('\n')}`);
      const start = lines.findIndex((line) => line.startsWith('  HORIZONS'));
      const end = lines.findIndex((line) => line.startsWith('  ┌─ MAINTENANCE'));
      assert.ok(lines.findIndex((line) => line.startsWith('  ┌─ DESK')) < start && start < end);
      const area = lines.slice(start, end);
      assert.doesNotMatch(area.join('\n'), /Serving no horizon|UNASSIGNED ACTIVITY|IN FLIGHT|NEEDS ATTENTION/u);
      assert.doesNotMatch(area.join('\n'), /[┌┐└┘]/u);
      const sections = area.map((line, i) => /^ {2}(?:HORIZONS\b|OTHER PROGRAMMES$|\S.* ─{3,})/u.test(line) ? i : -1).filter((i) => i >= 0);
      assert.deepEqual(sections.map((i) => area[i].trim().split(' ─')[0].replace(/^HORIZONS  .*$/u, 'HORIZONS')),
        ['HORIZONS', ...expected.map(({ title }) => title)]);
      const rollup = area.slice(0, sections[1]).filter(Boolean);
      const summary = '5 open · 6 programmes under way · 2 goals open · 2 running';
      assert.equal(sectionText([rollup[0].replace(/^ {2}HORIZONS/u, ''), ...rollup.slice(1, -1)]).trim(), summary);
      assert.equal(rollup.at(-1).trim(), '1 horizon record cannot be read: broken');

      for (const [i, { title, facts, active, folded }] of expected.entries()) {
        const group = area.slice(sections[i + 1], sections[i + 2]).filter(Boolean);
        const label = `${columns} columns, ${title}, a=${expand}`;
        const firstChild = group.findIndex((line) => programmeRow.test(line));
        const continuation = group.slice(1, firstChild < 0 ? group.length : firstChild);
        assert.equal(sectionText([group[0].split(/─{3,}/u)[1] || '', ...continuation]).trim(), facts, label);
        if (facts) {
          assert.equal(width(group[0]), columns - 2, label);
          for (const row of continuation) assert.equal(width(row), columns - 2, label);
        }
        const frames = programmeEntriesOf(group);
        assert.deepEqual([...frames.keys()], [...active, ...folded].sort((a, b) => a.localeCompare(b)), label);
        const heading = (name) => sectionText([frames.get(name).heading, ...frames.get(name).body]);
        if (title.startsWith('01 ')) {
          const mc = frames.get('mc');
          assert.match(mc.body.join('\n'), /^ {8}Phase 1\n {10}1 The page\n {13}stage \S+ · status /mu, label);
          assert.doesNotMatch(heading('mc'), /horizon 1/u);
        }
        if (title.startsWith('02 ')) {
          assert.doesNotMatch(heading('p-second'), /horizon 2/u);
          assert.doesNotMatch(heading('p-dormant-second'), /horizon 2/u);
        }
        if (title === 'Title of unknown') {
          const reference = heading('p-unknown');
          assert.doesNotMatch(reference, /horizon unknown/u, label);
          assert.doesNotMatch(reference, /record invalid/u, label);
        }
        if (title === 'OTHER PROGRAMMES') {
          assert.match(heading('p-unheld'), /horizon ghost \(not held\)/u);
          assert.match(heading('plan-only'), /no horizon/u);
          assert.ok(frames.get('plan-only').body.some((row) => /PRs without a goal/u.test(row)));
          {
            assert.match(heading('p-broken'), /horizon broken \(unreadable\)/u);
            assert.match(heading('p-dropped'), /horizon gone \(dropped\)/u);
            assert.match(heading('p-invalid'), /horizon unknown · record invalid/u);
            assert.match(heading('p-none'), /no horizon/u);
            assert.match(heading('p-reached'), /horizon done-one \(reached\)/u);
            const painted = renderPageLines(data, { ...options, colour: true });
            assert.equal(painted.filter((row) => row.includes('\x1b[31mrecord invalid\x1b[0m')).length, 1, label);
          }
        }
      }
    }
  }

  it('draws HORIZONS below the desk with exact group facts and ordered inline cards', async (t) => {
    checkGroupedOverview(await overviewData(t), false);
  });

  it("a programme's frame carries its goals' held, blocked, waiting and malformed states and its sessions, and HORIZONS counts them", async (t) => {
    const data = await overviewData(t);
    const group = data.programmes.programmes.find((item) => item.programme === 'mc');
    const [base] = group.goals;
    const goal = (name, extra) => ({ ...base, name, title: name, prs: [], running: false, ...extra });
    const waiting = goal('waits', { status: 'Martin', person: true });
    const blocked = goal('stuck', { status: 'blocked' });
    const held = goal('parked', { hold: { by: 'martin', at: '2026-11-14T10:00:00Z', reason: 'wait for the deploy' } });
    const done = goal('over', { stage: 'done', status: 'done', phase: 3 });
    const broken = goal('malformed', { problems: ['GOAL.json does not parse'], phase: null });
    group.goals = [...group.goals, waiting, blocked, held, done, broken];
    group.phases = [
      { ...group.phases[0], goals: [...group.phases[0].goals, waiting, blocked, held] },
      { number: 3, goals: [done] },
      { number: null, goals: [broken] },
    ];
    group.finished = 1;
    group.priority = 5;
    group.record_invalid = true;
    // A session somebody has open in the programme; its plan session was drawn here until `mc plan` went (2026-11-21).
    group.sessions = [{ verb: 'project', programme: 'mc', tool: 'claude', pid: 4001, started: '2026-08-29T11:30:00Z', age_seconds: 1800 }];
    const runner = [{ kind: 'build', goal: 'mc/waits', repo: 'memoro-cli', tool: 'claude', model: 'opus', pid: 4000, started: '2026-08-29T11:55:00Z', elapsed_seconds: 300 }];
    const page = { ...data, runner: { ...data.runner, sessions: runner } };
    for (const columns of [160, 80]) {
      const lines = renderPageLines(page, { columns, now: NOW, overview: true });
      assert.ok(lines.every((row) => width(row) <= columns), `${columns}: ${lines.filter((row) => width(row) > columns).join('\n')}`);
      const frame = programmeEntriesOf(lines).get('mc');
      const body = frame.body.join('\n');
      assert.match(body, /^ {13}held by martin since 2026-11-14T10:00:00Z — wait for the(?: |\n {13})deploy$/mu, `${columns}: the held goal`);
      assert.match(body, /^ {13}stage build · status blocked/mu, `${columns}: the blocked goal`);
      assert.match(body, /^ {13}waits on Martin$/mu, `${columns}: the goal waiting on Martin`);
      assert.match(body, /NEEDS ATTENTION[\s\S]*GOAL\.json: GOAL\.json does not parse/u, `${columns}: the malformed goal`);
      assert.match(body, /runner pid 4000/u, `${columns}: the runner session sits under its goal`);
      assert.equal(body.match(/runner pid 4000/gu).length, 1);
      assert.match(body, /pid 4001/u, `${columns}: the programme's own session`);
      if (columns === 160) assert.match(frame.heading, / {2}phase 1 of 3 · 6 goals · priority 5 · 1 finished in tree · record invalid/u, frame.heading);
      // HORIZONS counts the same goals: open, landed, held, and a mark while a session works.
      const at = lines.findIndex((line) => /Title of first/u.test(line));
      const heading = sectionText(lines.slice(at, at + 2));
      assert.match(heading, /1 programme · 4 goals open · 1 finished in tree · 1 held · 2 running/u);
    }
  });

  it('shows inline goal and session metadata and full wrapped reasons on first render', async (t) => {
    const data = await overviewData(t);
    const group = data.programmes.programmes.find((item) => item.programme === 'mc');
    const goal = group.goals[0];
    const reason = 'Wait until the external service and every related dependency have been carefully checked';
    Object.assign(goal, { repos: ['memoro-cli'], sessions: 2, hold: { by: 'plan', at: 'today', reason },
      last: { next: 'Verify the complete offer' }, prs: [{ repo: 'memoro-cli', number: 7, title: 'Add the offer' }] });
    const advisor = 'claude-opus-4.7';
    data.runner = { ...data.runner, sessions: [{ goal: `mc/${goal.name}`, kind: 'build', repo: 'memoro-cli', advisor, check_ins: 0 }] };
    for (const columns of [60, 96, 160]) {
      const lines = drawPage(data, { columns, now: NOW });
      assert.ok(lines.every((line) => width(line) <= columns));
      const body = programmeEntriesOf(lines).get('mc').body;
      const joined = body.map((line) => line.trim()).join(' ');
      assert.ok(joined.includes(reason), joined);
      assert.ok(joined.includes('mc-ui · memoro-cli · 2 sessions'), joined);
      assert.ok(joined.includes('Verify the complete offer'), joined);
      const end = body.findIndex((row) => /^ {13}╰─+╯$/u.test(row));
      assert.ok(end >= 0, 'the rounded frame shares the stage row inset');
      const pr = body.findIndex((row, i) => i > end && /^ {13}↳ memoro-cli#7 · open/u.test(row));
      assert.ok(pr > end, 'the PR comes after the frame at the same inset');
      const detail = body.slice(end + 1, pr);
      assert.equal(detail.length, columns === 60 ? 2 : 1, `${columns}: ${detail.join('\n')}`);
      assert.ok(detail.every((row) => /^ {15}\S/u.test(row)), detail.join('\n'));
      assert.equal(detail.map((row) => row.trim()).join(' '), `memoro-cli · ${advisor} advisor · 0 check-ins`);
      if (columns === 96) assert.deepEqual(body.slice(pr, pr + 3), [
        '             ↳ memoro-cli#7 · open  Add the offer',
        '             mc-ui · memoro-cli · 2 sessions',
        '             Verify the complete offer',
      ]);
    }
  });

  it('keeps the overview and its inline details on the default page', async (t) => {
    const data = await overviewData(t);
    for (const columns of [160, 80]) {
      const lines = drawPage(data, { columns, now: NOW });
      assert.ok(lines.every((row) => width(row) <= columns));
      assert.ok(lines.some((row) => row.includes('HORIZONS')));
      assert.ok(lines.some((row) => row.startsWith('      mc  ')));
      assert.ok(lines.some((row) => /mc-ui · memoro-cli/u.test(row)));
    }
  });

  it('a keeps all programme cards in their groups without a fold', async (t) => {
    const data = await overviewData(t);
    checkGroupedOverview(data, true);
    // A page with no horizons section data draws the same programmes, with no HORIZONS and no horizon words.
    const bare = renderPageLines({ ...data, horizons: undefined }, { columns: 160, now: NOW, expand: true, overview: true });
    assert.ok(!bare.some((row) => /HORIZONS/u.test(row)));
    const named = programmeEntriesOf(bare);
    assert.deepEqual([...named.keys()], ['mc', 'p-broken', 'p-dormant-second', 'p-draft', 'p-dropped', 'p-invalid', 'p-none', 'p-pr', 'p-reached', 'p-second', 'p-unheld', 'p-unknown', 'plan-only']);
    assert.ok([...named.values()].every((frame) => !/horizon/u.test(frame.heading)));
  });

  it('says a horizon store that cannot be listed in red under HORIZONS', () => {
    const data = { ...DATA, horizons: { open: [], none: [], unreadable: [], error: 'ENOTDIR: not a directory' } };
    const lines = renderPageLines(data, { columns: 100, now: NOW, colour: true, overview: true });
    const row = lines.find((line) => line.includes('horizons unreadable'));
    assert.ok(row.includes('\u001b[31m'), row);
    const plainLines = renderPageLines(data, { columns: 100, now: NOW, overview: true });
    const at = plainLines.findIndex((line) => line.startsWith('  HORIZONS'));
    assert.equal(plainLines[at + 1], '    horizons unreadable — ENOTDIR: not a directory');
    assert.equal(plainLines[at + 2], '');
  });

  it('draws the empty HORIZONS summary on one line', () => {
    const data = { ...DATA, horizons: { open: [], none: [], unreadable: [] } };
    const lines = renderPageLines(data, { columns: 100, now: NOW, overview: true });
    const at = lines.findIndex((line) => line.startsWith('  HORIZONS'));
    assert.ok(at >= 0, lines.join('\n'));
    assert.match(lines[at], /^ {2}HORIZONS {2}0 open · /u);
    assert.equal(lines[at + 1], '');
  });

  it('says a horizon store that cannot be listed in horizons.error, and still numbers the programmes', async (t) => {
    const fx = horizonsFixture();
    t.after(() => rmSync(fx.root, { recursive: true, force: true }));
    fx.record('mc', 'first');
    // The store path is a file: it exists and cannot be listed.
    mkdirSync(dirname(horizonsDir(fx.env)), { recursive: true });
    writeFileSync(horizonsDir(fx.env), 'not a directory');
    const data = await fx.collect();
    assert.equal(typeof data.horizons.error, 'string');
    assert.ok(data.horizons.error.length > 0);
    assert.deepEqual(data.horizons.open, []);
    assert.deepEqual(data.horizons.none, data.programmes.programmes.map((group) => group.programme));
    assert.ok(data.programmes.programmes.every((group) => Number.isInteger(group.number)));
    assert.equal(data.programmes.programmes.find((group) => group.programme === 'mc').horizon_state, 'not held');
    const lines = renderPageLines(data, { columns: 100, now: NOW, overview: true });
    assert.ok(lines.some((line) => /horizons unreadable/u.test(line)), lines.join('\n'));
    const other = lines.findIndex((line) => line.startsWith('  OTHER PROGRAMMES'));
    assert.match(lines[other + 1], /^ {6}mc {2}horizon first \(unreadable\) · /u);
  });

  it('draws a missing and a readable empty horizon store alike, and the json keeps every key it had', async (t) => {
    const fx = horizonsFixture();
    t.after(() => rmSync(fx.root, { recursive: true, force: true }));
    fx.record('mc', 'ghost');
    fx.record('p-none', null);
    const missing = await fx.collect();
    mkdirSync(horizonsDir(fx.env), { recursive: true });
    const empty = await fx.collect();
    for (const data of [missing, empty]) {
      assert.deepEqual(data.horizons, { open: [], none: ['mc', 'p-none'], unreadable: [], error: null });
      assert.deepEqual(data.programmes.programmes.map(({ programme, horizon_state }) => [programme, horizon_state]),
        [['mc', 'not held'], ['p-none', null]]);
      for (const expand of [false, true]) {
        const lines = renderPageLines(data, { columns: 100, now: NOW, expand, overview: true });
        const rollup = lines.findIndex((line) => line.startsWith('  HORIZONS'));
        assert.equal(lines[rollup], '  HORIZONS  0 open · 1 programme under way · 0 goals open');
        assert.equal(lines[rollup + 1], '');
        assert.match(lines[rollup + 2], /^ {2}OTHER PROGRAMMES$/u);
        const other = lines.slice(rollup + 2, lines.findIndex((line) => line.startsWith('  ┌─ MAINTENANCE')));
        const frames = programmeEntriesOf(other);
        assert.deepEqual([...frames.keys()], ['mc', 'p-none']);
        assert.match(frames.get('mc').heading, /horizon ghost \(not held\)/u);
        assert.match(frames.get('p-none').heading, /no horizon/u);
        assert.ok(!other.some((line) => line.includes('with nothing under way')));
      }
    }
    const data = missing;
    // Every top-level key `mc --json` had on origin/main is still there, and `horizons` is the one that is new.
    const had = ['runner', 'billing', 'providerPriority', 'desk', 'sessions', 'dev', 'merges', 'prs', 'checks', 'docker', 'landed', 'desk_cost', 'intake', 'programmes', 'language', 'mc', 'caches', 'notes'];
    for (const key of had) assert.ok(key in data, key);
    assert.ok('horizons' in data);
    assert.deepEqual(Object.keys(data.horizons), ['open', 'none', 'unreadable', 'error']);
    const group = data.programmes.programmes.find((item) => item.programme === 'mc');
    for (const key of ['programme', 'priority', 'dormant', 'finished', 'goals', 'phases', 'current_phase', 'repos', 'sessions', 'statuses']) assert.ok(key in group, key);
    for (const key of ['planning', 'planning_sessions']) assert.equal(key in group, false, `${key} went with mc plan`);
    assert.equal('proposals' in group, false, 'a programme holds no proposals: they wait in the areas');
  });

  it('shows a cleanup going on one more line after the disk line, from its claim', async (t) => {
    const root = workRootFixture();
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const since = '2026-08-29T11:34:00Z';
    const head = `disk: cleaning since ${clockTime(since)}`;
    const claim = (kind, progress) => ({ pid: 4242, token: 't', kind, since, before_bytes: 23.9e9, progress: { ...progress, at: since } });
    const disk = 'disk: 27.1 GB free (measured) — cleanup below 30.0 GB; new work allowed at 20.0 GB';
    const shown = (lines) => lines.filter((line) => line.includes('disk:')).map((line) => strip(line).trim());

    writeFileSync(join(root, 'runner', 'cleanup.json'), JSON.stringify(claim('for space', { phase: 'removing', total: 340, removed: 129 })));
    const data = await collectPage({
      claudeSettings: () => null, env: { MC_WORK_ROOT: root, MC_HOME: root }, now: NOW, repos: [], alive: (pid) => pid === 4242,
      diskFreeBytes: () => 27.1e9, checkout: null, exec: async () => ({ ok: false, stdout: '' }),
      run: () => ({ status: 1, stdout: '' }), git: () => null,
      cache: { loadPrs: () => ({ prs: [], fetched: null }), savePrs: () => {} },
    });
    assert.deepEqual(shown(renderPageLines(data, { columns: 100, now: NOW })), [disk, `${head} (for space) — 129 of 340 removed, 3.2 GB back (measured)`]);

    for (const [kind, progress, said] of [
      ['daily', { phase: 'looking', total: null, removed: 0 }, `${head} (daily) — looking through the disk`],
      ['by hand', { phase: 'docker', total: 340, removed: 340 }, `${head} (by hand) — Docker's images`],
    ]) {
      const pressure = diskSummary({ path: '/w/runner/scratch', stateDir: '/w/runner', read: () => null, freeBytes: () => 27.1e9, nowMs: NOW.getTime(), cleanup: claim(kind, progress) });
      assert.deepEqual(shown(paintedPage(pageData({ runner: runnerSection({ runner: { pid: 4242, started: since }, now: NOW, alive: () => true, pressure }) }))), [disk, said]);
    }
  });

  it('collects current disk state and retry times at the page observation clock', async (t) => {
    const root = workRootFixture();
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const oldLine = 'disk: 25.3 GB free — no session started';
    const refusal = { at: '2026-08-29T11:50:00Z', free_bytes: 25.3e9, line: oldLine };
    const pass = { at: '2026-08-29T11:40:00Z', trigger: 'monitor', outcome: 'shortfall', measured_delta_bytes: 1e9, estimate_bytes: 9e9, failed: true };
    writeFileSync(join(root, 'runner', 'disk.json'), JSON.stringify(refusal));
    writeFileSync(join(root, 'runner', 'disk-pressure.json'), JSON.stringify({ status: 'pressure', last_refusal: refusal, last_cleanup: pass }));
    const collectDisk = (free) => collectPage({
      claudeSettings: () => null, env: { MC_WORK_ROOT: root, MC_HOME: root }, now: NOW, repos: [],
      diskFreeBytes: () => free, checkout: null, exec: async () => ({ ok: false, stdout: '' }),
      run: () => ({ status: 1, stdout: '' }), git: () => null,
      cache: { loadPrs: () => ({ prs: [], fetched: null }), savePrs: () => {} },
    });
    const data = await collectDisk(39.5e9);
    assert.equal(data.runner.pressure.available_bytes, 39.5e9);
    assert.equal(data.runner.pressure.status, 'healthy');
    assert.equal(data.runner.disk.last_refusal.line, oldLine);
    assert.deepEqual(data.runner.pressure.last_cleanup, pass);
    const lines = renderPageLines(data, { columns: 100, now: NOW });
    assert.equal(lines.filter((line) => line.includes('disk:')).map((line) => line.trim()).join('\n'),
      'disk: 39.5 GB free (measured) — healthy; cleanup below 30.0 GB, reserve 20.0 GB');
    assert.ok(!lines.some((line) => line.includes('New sessions paused — low disk space')));
    for (const [cooldown, expected] of [
      ['2026-08-29T12:05:00.000Z', ['disk: next pass after 2026-08-29T12:05Z']],
      ['2026-08-29T11:59:00.000Z', []],
    ]) {
      writeFileSync(join(root, 'runner', 'disk-pressure.json'), JSON.stringify({
        status: 'pressure', last_refusal: refusal, last_cleanup: pass, cooldown_until: cooldown,
      }));
      const pressed = await collectDisk(16e9);
      assert.equal(pressed.runner.pressure.cooldown_until, expected.length ? cooldown : null);
      const rows = renderPageLines(pressed, { columns: 100, now: NOW });
      assert.deepEqual(rows.filter((line) => line.includes('disk:')).map((line) => line.trim()), [
        'disk: 16.0 GB free (measured) — below 20.0 GB: new sessions, deploys and Docker starts wait',
        ...expected,
      ], 'retry visibility follows the observation clock, not the wall clock');
      assert.deepEqual(pressed.runner.pressure.last_cleanup, pass);
    }
  });

  /**
   * `fresh: 'stale'` — the page at a terminal keeping its own pull requests
   * current: GitHub is asked only when the cache is five minutes old, only
   * for the repositories the runner's backoff does not hold, and what it
   * answers replaces those repositories' entries alone.
   */
  describe("fresh: 'stale'", () => {
    function staleFixture({ age = 3600, held = {} } = {}) {
      const root = workRootFixture();
      const repos = ['memoro', 'memoro-cli'].map((name) => {
        const path = join(root, 'repos', name);
        mkdirSync(join(path, '.git'), { recursive: true });
        return { name, path };
      });
      const gh = [];
      const merged = [];
      const run = (over = {}) => collectPage({
        claudeSettings: () => null,
        env: { MC_WORK_ROOT: root, MC_HOME: root },
        now: NOW,
        repos,
        fresh: 'stale',
        githubState: held,
        exec: async (cmd, args, opts) => {
          if (cmd !== 'gh') return { ok: true, stdout: '' };
          const name = opts.cwd.split('/').at(-1);
          gh.push(name);
          if (over.fails?.includes(name)) return { ok: false, stdout: '' };
          return { ok: true, stdout: JSON.stringify([{ number: name === 'memoro' ? 12901 : 822, headRefName: 'x' }]) };
        },
        run: () => ({ status: 1, stdout: '' }),
        git: () => null,
        checkout: null,
        cache: {
          loadPrs: () => ({ prs: [{ repo: 'memoro', number: 12900 }], fetched: '2026-08-29T11:00:00Z', age_seconds: age }),
          savePrs: () => { throw new Error('savePrs replaces every repository'); },
          mergePrs: ({ repos: answered, prs }) => {
            merged.push({ answered, numbers: prs.map((pr) => pr.number) });
            return { prs, fetched: NOW.toISOString(), age_seconds: 0 };
          },
        },
      });
      return { run, gh, merged };
    }

    it('leaves a cache younger than five minutes alone', async () => {
      const fx = staleFixture({ age: 120 });
      const data = await fx.run();
      assert.deepEqual(fx.gh, []);
      assert.equal(data.caches.prs.asked, false);
      assert.equal(data.caches.prs.age_seconds, 120);
    });

    it('asks every repository for an old cache, and merges what they answer', async () => {
      const fx = staleFixture();
      const data = await fx.run();
      assert.deepEqual(fx.gh.sort(), ['memoro', 'memoro-cli']);
      assert.deepEqual(fx.merged[0].answered.sort(), ['memoro', 'memoro-cli']);
      assert.deepEqual(fx.merged[0].numbers.sort(), [12901, 822].sort());
      assert.equal(data.caches.prs.asked, true);
      assert.equal(data.caches.prs.age_seconds, 0);
    });

    it('does not ask a repository the runner is backing off from', async () => {
      const fx = staleFixture({ held: { memoro: { since: '2026-08-29T11:58:00Z', last: '2026-08-29T11:59:00Z', attempts: 4 } } });
      const data = await fx.run();
      assert.deepEqual(fx.gh, ['memoro-cli']);
      assert.deepEqual(fx.merged[0].answered, ['memoro-cli']);
      assert.ok(data.notes.some((note) => /PRs for memoro from cache/u.test(note)));
    });

    it('keeps the cache when GitHub does not answer, and says so', async () => {
      const fx = staleFixture();
      const data = await fx.run({ fails: ['memoro', 'memoro-cli'] });
      assert.deepEqual(fx.merged, []);
      assert.equal(data.caches.prs.asked, true, 'a failed ask is an ask: the page holds off after it too');
      assert.equal(data.caches.prs.age_seconds, 3600);
      assert.ok(data.notes.some((note) => /gh pr list failed/u.test(note)));
    });
  });

  it('builds every section from the files, offline, without git, gh or tmux', async (t) => {
    const root = workRootFixture();
    // A merge round running on the machine while the suite runs: a live lock
    // under the process's own mc home, which is the real one whenever the
    // merger's MC_HOME reaches the suite. The page reads the home its `env`
    // names and sees none of it (2026-10-10 #13390, 2026-10-11 #13467). A
    // lock already there is a real round — the same case — and stays theirs.
    const lock = gateLockPath(mcHome(), 'memoro');
    let wrote = false;
    try {
      mkdirSync(mcHome(), { recursive: true });
      writeFileSync(lock, JSON.stringify({
        repo: `page-test-${process.pid}-${Date.now()}`, pr: 13467, pid: process.pid, since: '2026-08-29T11:50:00Z',
      }), { flag: 'wx' });
      wrote = true;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
    t.after(() => { if (wrote) rmSync(lock, { force: true }); });
    const asked = [];
    const data = await collectPage({
      claudeSettings: () => null,
      env: { MC_WORK_ROOT: root, MC_HOME: root },
      now: NOW,
      repos: [],
      exec: async (cmd) => { asked.push(cmd); return { ok: false, stdout: '' }; },
      run: (cmd) => { asked.push(cmd); return { status: 1, stdout: '' }; },
      git: () => null,
      // No checkout of mc's own: the MC line's three reads are another test's.
      checkout: null,
      cache: {
        loadPrs: () => ({ prs: [{ repo: 'memoro-cli', number: 440, headRefName: 'mc-ui' }], fetched: '2026-08-29T10:00:00Z', age_seconds: 7200 }),
        savePrs: () => { throw new Error('savePrs on the offline page'); },
      },
    });
    assert.deepEqual(asked, ['tmux'], 'the default page runs no fetch and no gh');
    assert.deepEqual(data.runner.sessions.map((step) => step.name), ['docx-editor', 'mc-ui'],
      'one current-<repo>.json per lane, and the page reads every one of them');
    assert.equal(data.sessions.desks.manager.verb, 'brief');
    assert.equal(data.runner.day.steps, 3);
    // The row and the cached version, read from the files and nothing fetched.
    assert.equal(data.runner.production.short, '1a2b3c4');
    assert.equal(data.runner.production.live.short, 'b3e65b6');
    assert.equal(data.runner.production.differs, true);
    assert.equal('next' in data, false, 'no project queue');
    // And beside it, `merges.json`: the merger's queue (ruling 30).
    assert.deepEqual(data.merges.queued.items.map((item) => [item.repo, item.pr, item.state]),
      [['memoro-cli', 674, 'queued']]);
    // No gate lock in the home `env` names, so nothing is landing — whatever
    // the process's own home holds.
    assert.equal(data.merges.landing, null);
    assert.equal(data.merges.landings.length, 0);
    assert.equal(data.intake.repos[0].new_errors, 1);
    assert.deepEqual(data.intake.repos[0].loud_lines, [{ message: 'loud', fingerprint: 'abc', count: '41x 500' }]);
    assert.equal(data.intake.proposals, 3, 'every area\'s direct files, not an archive, the old root or a programme\'s proposals/');
    assert.deepEqual(data.intake.proposal_files.newest_names, ['memoro-two', 'memoro-three', 'mc-one']);
    assert.equal(data.intake.other_intake, 1);
    const proposalsRow = data.maintenance.sources.find((source) => source.id === 'proposals');
    assert.deepEqual(proposalsRow.groups.map((group) => [group.label, group.count]), [['memoro/trust', 2], ['memoro-cli/system', 1]]);
    let json = '';
    await page(['--json'], {
      collect: async () => data,
      stdout: { write: (text) => { json += text; } },
      checkAndPrintFreshInstall: async () => {},
    });
    assert.equal(JSON.parse(json).intake.proposals, 3, 'mc --json carries the same count');
    assert.deepEqual(data.programmes.programmes.flatMap((g) => g.goals).map((goal) => [goal.programme, goal.name, goal.status]), [['mc', 'mc-ui', 'ready']]);
    assert.equal(data.prs.items.find((pr) => pr.number === 440).branch, 'mc-ui');
    assert.equal('no_workarea' in data.programmes, false);
    assert.equal('unplanned' in data.programmes, false);
    assert.equal('work' in data, false);
    assert.equal(data.caches.fresh, false);
    assert.equal(data.caches.prs.age_seconds, 7200);
    // The whole page renders from it without throwing.
    assert.match(renderPage(data, { columns: 100, now: NOW, overview: true }), /HORIZONS/u);
  });

  it('collects repository pauses, merger liveness and landed PR history from the supplied homes', async (t) => {
    const root = workRootFixture();
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const repos = ['memoro', 'memoro-cli'].map((name) => {
      const path = join(root, 'repos', name);
      mkdirSync(join(path, '.git'), { recursive: true });
      return { name, path };
    });
    writeFileSync(join(root, 'runner', 'merger.json'), JSON.stringify({ pid: process.pid }));
    writeFileSync(gateLockPath(root, 'memoro'), JSON.stringify({ pid: process.pid, mode: 'check' }));
    writeFileSync(join(root, 'gate-rounds.jsonl'), JSON.stringify({
      schema: 'mc-gate-round', phase: 'end', repo: 'memoro-cli.git', at: '2026-08-29T09:59:00Z', duration_ms: 60000, merged: [673],
    }) + '\n');
    const input = {
      claudeSettings: () => null, env: { MC_WORK_ROOT: root, MC_HOME: root }, repos, now: NOW, offline: true, checkout: null,
      exec: async () => ({ ok: false, stdout: '' }), run: () => ({ status: 1, stdout: '' }), git: () => null,
      cache: { loadPrs: () => ({ prs: [] }) },
    };
    const data = await collectPage(input);
    assert.equal(data.merges.repos[0].pause.kind, 'gate');
    assert.equal(data.merges.repos[0].landing, null, 'a check round is not a landing');
    assert.equal(data.merges.landings[0].mode, 'check', 'legacy status readers still see the measurement');
    assert.equal(data.merges.repos[1].day_count, 1);
    assert.deepEqual(data.merges.repos[1].last, { pr: 673, at: '2026-08-29T10:00:00.000Z', age_seconds: 7200 });
    assert.equal(data.merges.repos[1].merger_stopped, false);
    rmSync(join(root, 'runner', 'merger.json'));
    const stopped = await collectPage(input);
    assert.equal(stopped.merges.repos[1].merger_stopped, true);
  });

  it('--fresh fetches, asks GitHub and refills the PR cache', async () => {
    const root = workRootFixture();
    const asked = [];
    let saved = null;
    let fields = null;
    const data = await collectPage({
      claudeSettings: () => null,
      env: { MC_WORK_ROOT: root, MC_HOME: root },
      now: NOW,
      repos: [{ name: 'memoro-cli', path: process.cwd() }],
      fresh: true,
      exec: async (cmd, args) => {
        asked.push(`${cmd} ${args[0] === '-C' ? args[2] : args[0]}`);
        if (cmd === 'gh') fields = args[args.indexOf('--json') + 1];
        return { ok: true, stdout: cmd === 'gh' ? '[{"number":440,"headRefName":"mc-ui","baseRefName":"main","isDraft":false,"title":"The page"}]' : '' };
      },
      run: () => ({ status: 1, stdout: '' }),
      cache: {
        loadPrs: () => { throw new Error('loadPrs under --fresh'); },
        savePrs: ({ prs }) => { saved = prs; return { prs, fetched: '2026-08-29T12:00:00Z', age_seconds: 0 }; },
      },
    });
    assert.deepEqual(asked.sort(), ['gh pr', 'git fetch']);
    // The base and the draft flag ride along with the number: the round asks
    // the same question, and a stack is ordered by what each PR is based on.
    assert.equal(fields, 'number,headRefName,baseRefName,isDraft,title,updatedAt');
    assert.deepEqual(saved, [{ repo: 'memoro-cli', number: 440, headRefName: 'mc-ui', baseRefName: 'main', isDraft: false, title: 'The page' }]);
    assert.equal(data.caches.fresh, true);
    assert.equal(data.prs.items[0].number, 440);
  });

  /** Ruling 20: every ordinary page fetches `origin/main` first. */
  it('fetches origin for every present repository, unless --offline', async () => {
    const root = workRootFixture();
    const calls = [];
    const repos = [
      { name: 'memoro-cli', path: join(root, 'mc-ui', 'memoro-cli') },
      { name: 'memoro', path: join(root, 'docx-editor', 'memoro-cli') },
    ];
    const data = await collectPage({
      claudeSettings: () => null,
      env: { MC_WORK_ROOT: root, MC_HOME: root },
      now: NOW,
      repos,
      exec: async (cmd, args) => { calls.push([cmd, ...args].join(' ')); return { ok: true, stdout: '' }; },
      run: () => ({ status: 1, stdout: '' }),
      git: () => null,
      cache: {
        loadPrs: () => ({ prs: [], fetched: null, age_seconds: null }),
      },
    });
    assert.deepEqual(calls.sort(), [
      `git -C ${join(root, 'docx-editor', 'memoro-cli')} fetch -q origin`,
      `git -C ${join(root, 'mc-ui', 'memoro-cli')} fetch -q origin`,
    ]);
    assert.equal(data.caches.fetched, true);
  });

  it('--offline skips the fetch entirely', async () => {
    const root = workRootFixture();
    const calls = [];
    const repos = [{ name: 'memoro-cli', path: join(root, 'mc-ui', 'memoro-cli') }];
    const data = await collectPage({
      claudeSettings: () => null,
      env: { MC_WORK_ROOT: root, MC_HOME: root },
      now: NOW,
      repos,
      offline: true,
      exec: async (cmd, args) => { calls.push([cmd, ...args].join(' ')); return { ok: true, stdout: '' }; },
      run: () => ({ status: 1, stdout: '' }),
      git: () => null,
      cache: {
        loadPrs: () => ({ prs: [], fetched: null, age_seconds: null }),
      },
    });
    assert.deepEqual(calls, [], 'offline asks git nothing');
    assert.equal(data.caches.offline, true);
    assert.equal(data.caches.fetched, false);
  });
});

/* ------------------------------------------------------------- the palette */

const NAMES = {
  0: 'reset', 1: 'bold', 2: 'dim', 31: 'red', 32: 'green', 33: 'yellow', 34: 'blue', 35: 'magenta', 36: 'cyan', 37: 'white', 90: 'grey',
};
const ESC = String.fromCharCode(27);
const SGR = new RegExp(`${ESC}\\[([0-9;]*)m`, 'gu');
const strip = (line) => line.replace(SGR, '');

/**
 * A row's colours in order — `bold grey` for a painted name followed by a
 * painted count. The palette is a table, and this is how a test reads one
 * row of it back without pinning the escape bytes themselves.
 *
 * Primary text carries no escape at all (it is the terminal's own foreground),
 * so it leaves no run here: a row's signature is what the page painted *on
 * top of* the text, and a cell that vanishes from a signature is a cell that
 * went back to being read rather than coloured.
 */
function signature(line) {
  const out = [];
  let run = [];
  for (const match of line.matchAll(SGR)) {
    const name = NAMES[Number(match[1])];
    if (name === 'reset') { if (run.length) out.push(run.join('+')); run = []; continue; }
    if (name) run.push(name);
  }
  return out.join(' ');
}

/** The one row whose text contains `text`, painted. */
function rowWith(lines, text) {
  const found = lines.filter((line) => strip(line).includes(text));
  assert.equal(found.length, 1, `one row saying "${text}", found ${found.length}`);
  return found[0];
}

const paintedPage = (data, over = {}) => renderPageLines(data, {
  columns: 120, colour: true, version: '0.7.11', now: NOW, ...over,
});

describe('MC', () => {
  const draw = (mc, columns = 120) => rowWith(renderPageLines(pageData({ mc }), { columns, version: '0.7.11', now: NOW }), '    MC  ');
  const UP = { alive: true, up_seconds: 7200 };

  it('names hook drift and the verb that mends it', () => {
    assert.match(draw(mcSection({ process: UP, commit: 'abc1234', behind: 0, hooks: 'pre-tool on Bash|Write, want Bash|Write|Read', now: NOW }), 200), /^ {4}MC {2}0\.7\.11 · up to date · hooks: pre-tool on Bash\|Write, want Bash\|Write\|Read · mc hook install · runner up 120 min · on abc1234$/u);
    assert.equal('hooks' in mcSection({ process: UP, now: NOW }), false);
  });

  it('counts what origin/main has that the runner does not, from the runner\'s own commit', async () => {
    const root = mkdtempSync(join(tmpdir(), 'mc-page-mc-'));
    mkdirSync(join(root, 'runner'), { recursive: true });
    writeFileSync(join(root, 'runner', 'runner.json'), JSON.stringify({ pid: 4242, started: '2026-08-29T10:00:00Z', commit: 'abc1234' }));
    writeFileSync(join(root, 'runner', 'UPDATE'), '2026-08-29T11:48:00.000Z\n');
    const asked = [];
    const data = await collectPage({
      claudeSettings: () => ({ hooks: {} }),
      env: { MC_WORK_ROOT: root, MC_HOME: root }, now: NOW, repos: [], offline: true, alive: live,
      run: () => ({ status: 1, stdout: '' }),
      checkout: '/code/memoro-cli',
      git: (cwd, args) => {
        if (cwd !== '/code/memoro-cli') return null;
        asked.push(args.join(' '));
        if (args[0] === 'rev-list') return '3';
        return args.at(-1) === 'HEAD' ? 'fff0000' : 'def5678';
      },
      cache: { loadPrs: () => ({ prs: [], fetched: null, age_seconds: null }), savePrs: () => ({}) },
    });
    // Measured from the commit the runner started on, not from the checkout's
    // HEAD: a checkout pulled by hand is new, and the runner beside it is not.
    assert.ok(asked.includes('rev-list --count abc1234..origin/main'), asked.join(' | '));
    assert.equal(data.mc.hooks, 'session-start not registered, pre-tool not registered, stop not registered');
    delete data.mc.hooks;
    assert.deepEqual(data.mc, {
      up_seconds: 7200, commit: 'abc1234', head: 'fff0000', main: 'def5678', behind: 3, pid: 4242,
      update_requested: { at: '2026-08-29T11:48:00.000Z', age_seconds: 720, in_flight: [], lanes: 2 },
    });
  });

  it('says an update is available, that one was asked for, or that there is nothing to do', () => {
    assert.match(draw(mcSection({ process: UP, commit: 'abc1234', main: 'def5678', behind: 1, now: NOW })),
      /^ {4}MC {2}0\.7\.11 · update available — origin\/main def5678 is 1 commit ahead · mc run --update · runner up 120 min/u);
    // Asked for wins over available: the second is true until the handover, and
    // the first is the news.
    assert.match(draw(mcSection({ process: UP, commit: 'abc1234', behind: 1, updateText: '2026-08-29T11:48:00Z\n', now: NOW }), 200),
      /^ {4}MC {2}0\.7\.11 · draining since \d\d:\d\d \(12 min\) — nothing in flight, the handover comes at the next pick · runner up 120 min · on abc1234$/u);
    assert.match(draw(mcSection({ process: UP, commit: 'abc1234', behind: 0, now: NOW })),
      /^ {4}MC {2}0\.7\.11 · up to date · runner up 120 min · on abc1234$/u);
    // Nothing known is nothing said: an install with no checkout has no
    // origin/main to be behind.
    assert.match(draw(mcSection({ process: null, now: NOW })), /^ {4}MC {2}0\.7\.11 · runner not running$/u);
    // A narrow terminal keeps the state and loses the sentence.
    assert.match(draw(mcSection({ process: UP, behind: 4, main: 'def5678', now: NOW }), 60), /^ {4}MC {2}0\.7\.11 · update available · runner up 120 min$/u);
  });

  // The same line `mc run --update` prints (run-control.js `drainLine`), from
  // the same files: the lane a drain waits on, and for how long.
  it('says what a drain waits on, by lane and elapsed time', () => {
    const root = mkdtempSync(join(tmpdir(), 'mc-page-drain-'));
    const dir = join(root, 'runner');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'UPDATE'), '2026-08-29T11:48:00.000Z\n');
    writeFileSync(join(dir, 'current-memoro-4.json'), JSON.stringify({ name: 'gmail-ready', step: 1, started: '2026-08-29T11:46:00Z' }));
    const drain = drainState({ paths: controlPaths(root), read: (path) => { try { return readFileSync(path, 'utf8'); } catch { return null; } }, list: readdirSync, now: NOW, lanes: 6 });
    const line = draw(mcSection({ process: UP, commit: 'abc1234', behind: 1, updateText: '2026-08-29T11:48:00Z\n', drain, now: NOW }), 200);
    assert.match(line, /^ {4}MC {2}0\.7\.11 · draining since \d\d:\d\d \(12 min\) — waiting on gmail-ready step 1 \(memoro#5, 14 min\); 5 lanes done · runner up 120 min · on abc1234$/u);
    assert.ok(line.includes(drainLine(drain)), 'the page draws the verb\'s own line');
  });

  it('a merger behind the checkout is named on the MC line', () => {
    const behind = draw({ commit: 'abc1234', head: 'def5678', behind: 0, behind_checkout: [{ name: 'merger', pid: 95259, commit: '3b51ff90' }] }, 200);
    assert.ok(behind.includes('merger pid 95259 on 3b51ff90 · checkout def5678'), behind);
    assert.ok(!draw({ commit: 'abc1234', head: 'def5678', behind: 0, behind_checkout: [] }, 200).includes('merger pid'));
    // A process on the checkout's own commit, in a longer spelling, is not behind.
    assert.deepEqual(mcSection({
      head: 'def5678', processes: [{ name: 'merger', pid: 1, commit: 'def5678aa' }, { name: 'repo watch', pid: 2, commit: '3b51ff90' }],
    }).behind_checkout, [{ name: 'repo watch', pid: 2, commit: '3b51ff90' }]);
  });

  it('gives the live loop a key that moves with a goal and not with a clock', () => {
    const key = (over) => pageKey(pageData({ programmes: programmesSection({ goalRows: GOALS, ...over }) }));
    assert.notEqual(key({}), key({ priority: () => 10 }), 'a priority change refreshes programme headings');
    assert.equal(key({ programmeSessions: { mc: [{ pid: 7, age_seconds: 600 }] } }), key({ programmeSessions: { mc: [{ pid: 7, age_seconds: 60 }] } }), 'a programme session getting older is not news');
    assert.notEqual(key({}), key({ programmeSessions: { mc: [{ pid: 7, age_seconds: 60 }] } }), 'a programme session starting is: the programme draws it');
    assert.notEqual(key({}), key({ goalRows: GOALS.map((goal) => ({ ...goal, running: true })) }), 'a goal the runner took is');
    assert.notEqual(key({}), key({ goalRows: GOALS.map((goal) => ({ ...goal, stage: 'review', state: 'review' })) }), 'a goal that moved is');
    assert.notEqual(key({}), key({ goalRows: GOALS.map((goal) => ({ ...goal, phase: 2 })) }), 'a phase move refreshes the tree');
    assert.notEqual(key({}), key({ goalRows: GOALS.map((goal) => ({ ...goal, title: 'New title' })) }), 'a title change refreshes the tree');
    const activity = (over = {}) => pageKey(pageData({ runner: { sessions: [{ goal: 'mc/one', kind: 'build', pid: 7,
      started: '2026-11-05T08:00:00Z', elapsed_seconds: 60, ...over }] } }));
    assert.equal(activity(), activity({ elapsed_seconds: 120 }), 'clock ticks do not reprint off-screen work');
    assert.notEqual(activity(), activity({ started: '2026-11-05T09:00:00Z' }), 'a replacement session is visible');
    assert.notEqual(activity(), activity({ check_ins: 1 }), 'a check-in is visible even off-screen');
    // A stray session's MAINTENANCE row says how long it has been open; that is not news, its arrival and its pid are.
    for (const kind of ['tmux', 'register']) {
      const stray = (over = {}) => pageKey(pageData({ programmes: programmesSection({ goalRows: GOALS,
        sessionStrays: [{ kind, name: 'mc-odd', verb: 'plan', pid: 41, age_seconds: 60, ...over }] }) }));
      const text = (age_seconds) => maintenanceItems(pageData({ programmes: programmesSection({ goalRows: GOALS,
        sessionStrays: [{ kind, name: 'mc-odd', verb: 'plan', pid: 41, age_seconds }] }) })).find((item) => item.key === 'stray:mc-odd').text;
      assert.notEqual(text(60), text(7200), `${kind}: the row says its age`);
      assert.match(text(7200), / · open /u);
      assert.equal(stray(), stray({ age_seconds: 7200 }), `${kind}: an ageing stray does not reprint the page`);
      assert.notEqual(key({}), stray(), `${kind}: a stray arriving does`);
    }
    assert.notEqual(pageKey(pageData({ programmes: programmesSection({ goalRows: GOALS, sessionStrays: [{ kind: 'register', name: 'mc-odd', pid: 41, age_seconds: 60 }] }) })),
      pageKey(pageData({ programmes: programmesSection({ goalRows: GOALS, sessionStrays: [{ kind: 'register', name: 'mc-odd', pid: 42, age_seconds: 60 }] }) })), 'another pid is another session');
    assert.equal(pageKey({}), '');
    assert.notEqual(pageKey({ providerPriority: 'codex' }), pageKey({ providerPriority: 'claude' }));
  });
});

describe('the palette', () => {
  // One line of the page per row, and the colours it carries. The text beside
  // each is what that row says at 120 columns; the plain page below is the
  // same page with the escapes taken out again.
  //
  // A name with no run against it is not an unpainted row: it is a name drawn
  // in the terminal's own foreground, which is what primary text is here. Every
  // Secondary information now uses ANSI white instead of dark grey; primary
  // text retains the terminal foreground and no row uses dim.


  it('paints nothing with the dim attribute, anywhere on the page', () => {
    // The palette's own floor: `ESC[2m` sat at or below the background on
    // Martin's terminal, so a row that carried it was a row nobody could read.
    for (const overview of [true, false]) {
      for (const [index, line] of paintedPage(DATA, { overview }).entries()) {
        assert.ok(!signature(line).split(' ').some((run) => run.split('+').includes('dim')),
          `row ${index} is drawn dim: ${strip(line)}`);
      }
    }
  });

  it('paints every row of the page, and the same colour for the same meaning', () => {
    const lines = [...paintedPage(DATA, { overview: true }), ...paintedPage(DATA)];
    assert.ok(lines.some((line) => /\x1b\[31mMartin/u.test(line)));
    assert.ok(lines.some((line) => /\x1b\[37mready/u.test(line)));
    assert.match(rowWith(lines, 'assistant-avatar'), /^ {6}\x1b\[1massistant-avatar/u);
    assert.ok(lines.some((line) => /^ {6}mc /u.test(strip(line))), 'programme boundary stays visible');
  });

  it('adds every escape outside the width: a coloured row is as wide as its plain twin', () => {
    for (const [columns, overview] of [60, 80, 100, 120, 160].flatMap((width) => [[width, true], [width, false]])) {
      const wide = Math.max(60, Math.min(columns, 160));
      const plain = renderPageLines(DATA, { columns, version: '0.7.11', now: NOW, overview });
      const painted = paintedPage(DATA, { columns, overview });
      assert.equal(painted.length, plain.length, `${columns} columns: a different number of rows`);
      for (const [index, line] of painted.entries()) {
        assert.equal(strip(line), plain[index], `${columns} columns, row ${index}: the text moved`);
        assert.equal(width(line), width(plain[index]), `${columns} columns, row ${index}: a different width`);
        assert.ok(width(line) <= wide, `${columns} columns, row ${index}: over the margin`);
        // No clip ever cut an escape in half: every ESC still starts a whole
        // SGR sequence.
        const halves = line.split(ESC).slice(1).filter((part) => !/^\[[0-9;]*m/u.test(part));
        assert.deepEqual(halves, [], `${columns} columns, row ${index}: a cut escape`);
      }
    }
  });

  it('leaves the plain page exactly as it was: NO_COLOR and a pipe carry no escapes', () => {
    const plain = renderPage(DATA, { columns: 120, version: '0.7.11', now: NOW });
    assert.ok(!plain.includes(ESC), 'a page that is not a terminal carries no escapes');
    // What `NO_COLOR=1 mc` prints is the plain render, decided before a single
    // escape is chosen.
    assert.equal(colourFor({ isTTY: true }, { NO_COLOR: '1' }), false);
    assert.equal(renderPage(DATA, {
      columns: 120, version: '0.7.11', now: NOW, colour: colourFor({ isTTY: true }, { NO_COLOR: '1' }),
    }), plain);
  });

  it('--json carries no colour, terminal or not', async () => {
    let out = '';
    const code = await page(['--json'], {
      collect: async () => DATA,
      stdout: { isTTY: true, columns: 120, write: (s) => { out += s; } },
      env: {},
      checkAndPrintFreshInstall: async () => {},
    });
    assert.equal(code, 0);
    assert.ok(!out.includes(ESC), '--json is bytes for a program, never for an eye');
    assert.deepEqual(Object.keys(JSON.parse(out)), ['runner', 'sessions', 'merges', 'intake', 'programmes', 'language', 'caches', 'notes']);
  });

  it('gives a session kind one colour wherever a kind is printed', () => {
    // The runner's kinds, `repair` among them, `step` as the build it was
    // before, `plan` as a lane file from before 2026-11-07 names it, and the
    // foreground verbs a lane file could name.
    for (const [kind, tone] of [['build', 'green'], ['step', 'green'], ['review', 'magenta'], ['repair', 'blue'], ['finish', 'blue'], ['mend', 'yellow'], ['plan', 'blue'], ['triage', 'blue'], ['brief', 'cyan']]) {
      const runner = runnerSection({
        runner: { pid: 4242, started: '2026-08-29T11:00:00Z' },
        currents: [{
          name: 'thing', kind, repo: 'memoro-cli', tool: 'claude', model: 'opus', check_in_minutes: 60, check_ins: 0,
          started: '2026-08-29T11:40:00Z', pid: 4242,
        }],
        now: NOW,
        alive: live,
      });
      // The session is on a goal, so its box is drawn under the goal in its programme.
      for (const session of runner.sessions) session.goal = 'p/thing';
      const data = pageData({ runner, programmes: goalsFor('p/thing') });
      const lines = paintedPage(data, { overview: true });
      const label = kind === 'step' ? 'BUILD' : kind.toUpperCase();
      const code = { green: 32, magenta: 35, blue: 34, cyan: 36, yellow: 33 }[tone];
      assert.ok(rowWith(lines, label).includes(`\x1b[${code}m${label}\x1b[0m`), `activity says ${kind} in ${tone}`);
    }
  });


  it('turns the clock yellow past its first check-in, and never red', () => {
    const stepAt = (spent, checkIns = 0) => {
      const runner = runnerSection({
        runner: { pid: 4242, started: '2026-08-29T10:00:00Z' },
        currents: [{
          name: 'thing', kind: 'step', repo: 'memoro-cli', tool: 'claude', model: 'opus', check_in_minutes: 60, check_ins: checkIns,
          started: new Date(NOW.getTime() - spent * 1000).toISOString(), pid: 4242,
        }],
        now: NOW,
        alive: live,
      });
      for (const session of runner.sessions) session.goal = 'p/thing';
      return pageData({ runner, programmes: goalsFor('p/thing') });
    };
    const row = (spent, checkIns) => rowWith(paintedPage(stepAt(spent, checkIns), { overview: true }), 'BUILD');
    assert.doesNotMatch(row(600), /\x1b\[33m/u);
    assert.match(strip(row(47 * 60)), /47 min/u);
    assert.match(row(3600), /\x1b\[33m60 min/u);
    assert.match(row(600, 1), /\x1b\[33m10 min/u);
    assert.match(paintedPage(stepAt(600, 1), { overview: true }).map(strip).join('\n'), /1 check-in/u);
    assert.doesNotMatch(row(10 * 3600, 10), /\x1b\[31m|over budget/u);
  });

  it('says a quota answer in yellow while it is recent, and in grey once it is history', () => {
    const quota = (last) => {
      const rows = [{
        ts: last, name: 'thing', kind: 'step', exit: '1', seconds: '10', pr: '-', note: 'quota,timeout',
      }];
      const lines = paintedPage(pageData({ runner: runnerSection({ rows, now: NOW, alive: () => false }) }));
      return signature(rowWith(lines, 'quota: 1 answer(s)'));
    };
    assert.equal(quota('2026-08-29T11:00:00Z'), 'yellow', 'an hour ago is why the runner is idle');
    assert.equal(quota('2026-08-29T02:00:00Z'), 'white', 'ten hours ago is history');
  });

  // The two tables in `docs/technical/mc-ui.md` are the palette written down;
  // a colour changed in one place and not the other is a doc that lies, which
  // is worse than no doc at all. They are read against the tables the page
  // paints with (page-grid.js), not against the source's text.
  it('says the same colours in docs/technical/mc-ui.md as page-grid.js does', () => {
    const doc = readFileSync(new URL('../../docs/technical/mc-ui.md', import.meta.url), 'utf8');
    const inCode = (table) => Object.fromEntries(Object.entries(table).map(([key, styles]) => [key, styles.join(' ')]));
    const inDoc = (heading) => Object.fromEntries(
      [...new RegExp(`\\| ${heading} \\| colour \\|\\n\\|---\\|---\\|\\n([\\s\\S]*?)\\n\\n`, 'u').exec(doc)[1]
        .matchAll(/^\| `([\w-]+)` \| (.+?) \|$/gmu)].map(([, key, tone]) => [key, tone]),
    );
    assert.deepEqual(inDoc('kind'), inCode(KIND_TONE), 'the doc names another colour for a kind');
    assert.deepEqual(inDoc('state'), inCode(STATE_TONE), 'the doc names another colour for a state');
    // The two fallbacks are rows of their own in the doc, and they are the
    // colours `kindTone` and `stateTone` reach for when the table has no key.
    assert.ok(/\| any other kind \| grey \|/u.test(doc));
    assert.ok(/\| any other state, or none \| grey \|/u.test(doc));
    // And no row of any table in the document names a colour the page has
    // stopped drawing. The prose above them may still explain what `dim grey`
    // and `white` were; a table row saying so would be a table that lies.
    for (const line of doc.split('\n').filter((l) => l.startsWith('|'))) {
      assert.ok(!/\b(dim|white)\b/u.test(line), `a palette row still says dim or white: ${line}`);
    }
    // The stray is drawn once, as a MAINTENANCE row: its name bold, its facts in the tone of what needs a look.
    const stray = paintedPage(pageData({
      programmes: programmesSection({ strays: [{ name: 'jobbet', checkout: false, uncommitted: 0 }] }),
    }), { overview: true }).filter((line) => strip(line).includes('jobbet'));
    assert.equal(stray.length, 1);
    assert.match(strip(stray[0]), /^ {6}jobbet {2}not an area mc knows/u);
    assert.match(signature(stray[0]), /^bold yellow$/u);
  });

  it('says nothing about a watch in the header — there is none', () => {
    assert.ok(!strip(paintedPage(DATA)[1]).includes('watch'));
  });
});

describe('CHECKS — the daily full test and deps, per repository', () => {
  const checks = checksSection({
    now: NOW,
    repos: [
      {
        name: 'memoro',
        nightly: { measured: { at: new Date(NOW.getTime() - 4 * 3600_000).toISOString(), commit: 'bc82e81aaaa', red: 2 } },
        deps: { read_at: new Date(NOW.getTime() - 40 * 3600_000).toISOString(), sha: '03d63ddbbbb', audit: { counts: { critical: 0, high: 12 } } },
      },
      { name: 'memoro-cli', nightly: { measured: null }, deps: null },
    ],
  });

  it('keeps when, of which commit, and what each reading found — null when it never ran', () => {
    assert.deepEqual(checks.repos[0].test, { at: checks.repos[0].test.at, age_seconds: 4 * 3600, short: 'bc82e81', red: 2 });
    assert.deepEqual({ ...checks.repos[0].deps, at: null }, { at: null, age_seconds: 40 * 3600, short: '03d63dd', critical: 0, high: 12, moderate: 0, low: 0 });
    assert.deepEqual(checks.repos[1], { repo: 'memoro-cli', test: null, deps: null });
  });

  it('leaves the operations view: the tests and dependencies are MAINTENANCE\'s rows on the overview', () => {
    for (const expand of [false, true]) {
      const text = renderPageLines(pageData({ checks }), { columns: 120, expand }).map(strip).join('\n');
      assert.doesNotMatch(text, /full test|deps 40 h|deps never read/u);
    }
  });
});

describe('PULL REQUESTS', () => {
  const PRS = [
    { repo: 'memoro', number: 12314, headRefName: 'docx-simple-toolbar-6', title: 'docx-simple-toolbar 4: G4 walk', updatedAt: '2026-09-29T12:00:00Z' },
    { repo: 'memoro', number: 13048, headRefName: 'goal/one-operation', title: 'one-operation: close-out', updatedAt: '2026-10-09T11:00:00Z' },
    { repo: 'memoro', number: 13167, headRefName: 'plan/trip-project-detail', title: 'Plan: trip-project-detail', updatedAt: '2026-10-09T04:00:00Z' },
    { repo: 'memoro', number: 12900, headRefName: 'remove-bookshop-recipes', title: 'Remove the Adlibris and Bokus site recipes', updatedAt: '2026-10-07T19:00:00Z' },
  ];
  const AT = new Date('2026-10-09T19:00:00Z');
  const worktrees = { memoro: [{ path: '/Users/m/mc/plan/entity-detail/memoro', branch: 'plan/trip-project-detail' }] };
  const build = () => {
    const pulls = prsSection({
      prs: PRS, worktrees, root: '/Users/m/mc', fetched: AT.toISOString(), ageSeconds: 60, now: AT,
    });
    const runner = runnerSection({ rows: [], now: AT, alive: () => false });
    runner.sessions = [{ name: 'goal:p/one-operation', repo: 'memoro', kind: 'build', variant: 'goal', goal: 'p/one-operation', elapsed_seconds: 300, tool: 'claude', model: 'opus' }];
    runner.lanes = [{ number: 1, repo: 'memoro', session: runner.sessions[0] }];
    attachPrs({ runner, pulls });
    return { pulls, runner };
  };

  it('says whose each pull request is, and how long it has been quiet', () => {
    const { pulls } = build();
    assert.equal(pulls.count, 4);
    assert.deepEqual(pulls.counts, { none: 3, plan: 1 });
    const by = Object.fromEntries(pulls.items.map((item) => [item.number, item]));
    assert.equal(by[12314].owner.kind, 'none');
    assert.equal('step' in by[12314], false, 'no pull request is a project step');
    assert.equal(by[12314].quiet_seconds, 10 * 86400 + 7 * 3600);
    assert.deepEqual(by[13167].owner, { kind: 'plan', name: 'entity-detail', path: '/Users/m/mc/plan/entity-detail/memoro' });
    assert.equal(by[12900].owner.kind, 'none');
  });

  it('a plan session in layout 2, under programs/, is its programme\'s too', () => {
    const path = '/Users/m/mc/programs/entity-detail/memoro';
    const pulls = prsSection({
      prs: PRS, worktrees: { memoro: [{ path, branch: 'plan/trip-project-detail' }] },
      root: '/Users/m/mc', fetched: AT.toISOString(), ageSeconds: 60, now: AT,
    });
    const item = pulls.items.find((pr) => pr.number === 13167);
    assert.deepEqual(item.owner, { kind: 'plan', name: 'entity-detail', path });
  });

  it('marks the one the merger is landing and the ones it has queued', () => {
    const pulls = prsSection({
      prs: PRS,
      merges: { landing: { repo: 'memoro', pr: 13048 }, queued: { items: [{ repo: 'memoro', pr: 12900 }] } },
      now: AT,
    });
    const by = Object.fromEntries(pulls.items.map((item) => [item.number, item.merging]));
    assert.deepEqual(by, { 13167: null, 13048: 'landing', 12900: 'queued', 12314: null });
  });

  it('puts a goal\'s pull request on its running lane, by the goal\'s branch', () => {
    const { pulls, runner } = build();
    assert.deepEqual(runner.sessions[0].prs.map((pr) => pr.number), [13048]);
    // The goal's frame carries its pull request, as the collector attaches it by branch; MAINTENANCE holds the loose ones.
    const programmes = programmesSection({ goalRows: [{ ...goalRow('one-operation', 'p', { running: true }), prs: runner.sessions[0].prs }] });
    const lines = activityPage(pageData({ runner, prs: pulls, programmes }), { columns: 120, now: AT });
    assert.ok(lines.some((line) => /● · BUILD · 5 min · claude · opus/u.test(line)), lines.join('\n'));
    assert.ok(lines.some((line) => line.includes('memoro#13048')));
    assert.equal(lines.filter(line => line.includes('#13048')).length, 1, 'session PR is not repeated among loose PRs');
    const operations = renderPageLines(pageData({ runner, prs: pulls }), { columns: 120, now: AT });
    assert.equal(operations.filter(line => line.includes('#13048')).length, 0, 'nor on the operations view, which holds the loose ones');
  });

  it('lists every one the merger does not draw, the one nobody holds in yellow with the waiting mark', () => {
    const { pulls, runner } = build();
    const lines = renderPageLines(pageData({ runner, prs: pulls }), { columns: 140, now: AT });
    assert.ok(lines.some((line) => /3 open · 1 plan · 2 nobody's · mc prs$/u.test(line)), lines.join('\n'));
    assert.ok(lines.some((line) => /^ {4}· memoro {6}#13167 {2}Plan: trip-project-detail +plan entity-detail · quiet 15 h$/u.test(line)), lines.join('\n'));
    assert.ok(lines.some((line) => /^ {4}◆ memoro {6}#12900 {2}Remove the Adlibris and Bokus site recipes +nobody's · quiet 2 d$/u.test(line)), lines.join('\n'));
    const painted = renderPageLines(pageData({ runner, prs: pulls }), { columns: 140, colour: true, now: AT });
    const nobody = painted.find((line) => line.includes('#12900'));
    assert.ok(nobody.includes('\u001b[33m◆'), nobody);
  });

  it('mc prs: every one of them, grouped by whose it is', async () => {
    const { pulls } = build();
    let out = '';
    const { run } = await import('../../src/mc/commands/prs.js');
    const code = await run(['--offline'], {
      stdout: { write: (text) => { out += text; }, columns: 120 },
      env: { NO_COLOR: '1' },
      collect: async () => ({ prs: pulls, notes: [] }),
    });
    assert.equal(code, 0);
    const order = ['PLAN BRANCHES  1', "NOBODY'S  3"].map((head) => out.indexOf(head));
    assert.ok(order.every((n, i) => n > 0 && (i === 0 || n > order[i - 1])), out);
    assert.doesNotMatch(out, /ON A STEP/u);
    const rows = out.split('\n').filter((line) => /#1\d{4}/u.test(line));
    assert.ok(rows.length && rows.every((line) => /^ {4}[·◆] /u.test(line)), `a group's rows sit at indent 4 inside its frame:\n${out}`);
  });
});

describe('DESK — what waits for Martin, read by the page', () => {
  const DESK_NOW = new Date('2026-11-14T12:00:00.000Z');
  const LAST = '2026-11-14T08:00:00.000Z';

  /**
   * A work root with a desk: four texts (alpha/one blocks two goals and is an old `product`, one has no goal),
   * three reserved acts (one without a brief.md), two stuck, a new and a failed prepared item, items closed
   * inside and outside the interval, a ledger with one line that does not parse, and a ceiling.
   */
  function deskFixture(t) {
    const root = mkdtempSync(join(tmpdir(), 'mc-page-desk-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const env = { MC_WORK_ROOT: root, MC_HOME: join(root, 'home'), MC_REPOS_HOME: join(root, 'repos'), MC_REPOS: '' };
    const store = join(root, 'martin', 'items');
    mkdirSync(store, { recursive: true });
    mkdirSync(join(root, 'runner', 'log'), { recursive: true });
    writeFileSync(join(store, '.store.json'), JSON.stringify({ schema: 'mc-desk-item-store', version: 1, first_sync_at: '2026-11-01T00:00:00.000Z' }));
    writeFileSync(join(root, 'martin', 'last-open.json'), JSON.stringify({ at: LAST }));
    const goal = (programme, name, { phase = 1, status = 'Martin' } = {}) => {
      const dir = join(programsHome(env), programme, 'goals', name);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'GOAL.json'), goalJson({ status, phase }));
      writeFileSync(join(dir, 'LOG.md'), '');
    };
    // alpha/one is the only phase-1 goal of alpha: it blocks alpha/two (phase 2) and alpha/three (phase 3).
    goal('alpha', 'one'); goal('alpha', 'two', { phase: 2 }); goal('alpha', 'three', { phase: 3, status: 'ready' });
    goal('beta', 'judge'); goal('beta', 'irr'); goal('gamma', 'res');
    const put = ({ kind = 'goal', reference, source_at, state, brief = null, ...rest }) => {
      const record = { schema: 'mc-desk-item', version: 1, id: deskItemId(kind, reference, source_at), kind, reference, source_at, opened_at: source_at, state, sort: null, reversible: null, due_at: null, outcome: null, ...rest };
      writeDeskItem(record, { env });
      if (brief !== null) writeFileSync(join(itemDirectory(record, env), 'brief.md'), brief);
      return record;
    };
    // Waiting texts.
    put({ reference: 'alpha/one', source_at: '2026-11-13T10:00:00.000Z', state: 'for-martin', sort: 'product', brief: '# Which rule of alpha should stand?\n\nMore.\n' });
    put({ reference: 'beta/judge', source_at: '2026-11-12T09:00:00.000Z', state: 'for-martin', sort: 'text', goal: 'beta/judge', text: 'canon/mc.md', brief: '\n\nThe judge brief.\n' });
    put({ kind: 'text', reference: 'text:canon/other.md', source_at: '2026-11-14T11:30:00.000Z', state: 'for-martin', sort: 'text', text: 'canon/other.md', brief: 'No goal here.' });
    put({ reference: 'alpha/two', source_at: '2026-11-10T09:00:00.000Z', state: 'for-martin', sort: 'text', brief: 'The timing.' });
    // Waiting reserved acts: one without a brief.md.
    put({ reference: 'beta/irr', source_at: '2026-11-11T09:00:00.000Z', state: 'for-martin', sort: 'reserved', brief: '## The reserved act' });
    put({ reference: 'gamma/res', source_at: '2026-11-09T09:00:00.000Z', state: 'for-martin', sort: 'reserved' });
    put({ reference: 'gamma/res2', source_at: '2026-11-08T09:00:00.000Z', state: 'for-martin', sort: 'reserved', brief: 'An act, three days old.' });
    // The runner's own stops: a sort that is not Martin's and none at all.
    put({ reference: 'delta/stuck1', source_at: '2026-11-07T09:00:00.000Z', state: 'for-martin', sort: 'mechanical', brief: 'not yours' });
    put({ reference: 'delta/stuck2', source_at: '2026-11-07T10:00:00.000Z', state: 'for-martin', brief: 'not yours either' });
    // Not ready: a new one, a prepared one that failed.
    put({ reference: 'eps/new', source_at: '2026-11-13T00:00:00.000Z', state: 'new' });
    put({ reference: 'eps/prep', source_at: '2026-11-13T06:00:00.000Z', state: 'prepared', sort: 'technical', decision_failures: [{ at: '2026-11-14T01:00:00.000Z', reason: 'session exited' }] });
    // Closed: two decided and a default inside (LAST, NOW], one decided before, one by source.
    put({ reference: 'zeta/d1', source_at: '2026-11-01T08:00:00.000Z', state: 'closed', outcome: { by: 'decision', at: '2026-11-14T07:00:00.000Z', summary: 'Before.' } });
    put({ reference: 'zeta/d2', source_at: '2026-11-02T08:00:00.000Z', state: 'closed', outcome: { by: 'decision', at: '2026-11-14T09:00:00.000Z', summary: 'In.' } });
    put({ reference: 'zeta/d3', source_at: '2026-11-03T08:00:00.000Z', state: 'closed', outcome: { by: 'decision', at: '2026-11-14T10:00:00.000Z', summary: 'In.' } });
    put({ reference: 'zeta/d4', source_at: '2026-11-04T08:00:00.000Z', state: 'closed', outcome: { by: 'default', at: '2026-11-14T11:00:00.000Z', summary: 'Default.' } });
    put({ reference: 'zeta/s1', source_at: '2026-11-05T08:00:00.000Z', state: 'closed', outcome: { by: 'source', at: '2026-11-14T09:30:00.000Z', summary: 'Source.' } });
    // The jev ledger: three asks in the interval (one against the recommendation), one before it, a martin row, a broken line.
    mkdirSync(join(env.MC_HOME, 'jev'), { recursive: true });
    const row = (at, outcome, recommend, choice) => JSON.stringify({ at, outcome, recommend, question: 'q', answers: choice ? { answer: { choice } } : {} });
    writeFileSync(ledgerPath(env.MC_HOME), `${[
      row('2026-11-14T09:00:00.000Z', 'answered', 'a', 'b'), row('2026-11-14T09:30:00.000Z', 'answered', 'a', 'a'),
      row('2026-11-14T10:00:00.000Z', 'decided', 'a', null), row('2026-11-13T10:00:00.000Z', 'answered', 'a', 'b'),
      row('2026-11-14T10:30:00.000Z', 'martin', 'a', null), '{not json',
    ].join('\n')}\n`);
    writeFileSync(join(root, 'runner', 'desk.json'), JSON.stringify({ ceiling_usd_per_day: 5 }));
    const run = (ts, name, kind, cost) => RUNS_HEADER.map((key) => ({ ts, name, kind, exit: '0', seconds: '60', cost, note: 'success' })[key] ?? '').join('\t');
    writeFileSync(join(root, 'runner', 'log', 'runs.tsv'), [
      RUNS_HEADER.join('\t'),
      run('2026-11-14T01:00:00.000Z', 'x', 'desk-prepare', '0.5'), run('2026-11-14T02:00:00.000Z', 'y', 'decision', '0.25'),
      run('2026-11-13T02:00:00.000Z', 'z', 'learning', '1'), run('2026-11-14T03:00:00.000Z', 'w', 'step', '9'), '',
    ].join('\n'));
    return { root, env, home: programsHome(env), put };
  }
  const collect = (env) => collectPage({ env, repos: [], offline: true, now: DESK_NOW, alive: () => false, run: () => ({ status: 1, stdout: '' }), checkout: null });
  const snapshot = (dir) => Object.fromEntries(readdirSync(dir, { recursive: true }).sort().map((name) => {
    const path = join(dir, name);
    return [name, statSync(path).isDirectory() ? 'dir' : readFileSync(path, 'utf8')];
  }));

  it('is the desk\'s own opening: the same items in the same order, the same figures, and the sums of the ask ledger', async (t) => {
    const { env, home } = deskFixture(t);
    const { desk } = await collect(env);
    const opening = buildOpening({ env, home, now: DESK_NOW, last: LAST });
    assert.deepEqual(desk.texts.map((item) => item.id), opening.texts.map((item) => item.id));
    assert.deepEqual(desk.acts.map((item) => item.id), opening.acts.map((item) => item.id));
    // The members beside the counts: texts block first (alpha/one blocks two), then the oldest; acts the same way.
    assert.deepEqual(desk.texts.map((item) => [item.reference, item.blocks, item.sort, item.goal, item.text]), [
      ['alpha/one', 2, 'product', 'alpha/one', 'alpha/one'],
      ['alpha/two', 1, 'text', 'alpha/two', 'alpha/two'],
      ['beta/judge', 0, 'text', 'beta/judge', 'canon/mc.md'],
      ['text:canon/other.md', 0, 'text', null, 'canon/other.md'],
    ]);
    assert.deepEqual(desk.acts.map((item) => [item.reference, item.blocks, item.brief_line]), [
      ['gamma/res2', 0, 'An act, three days old.'], ['gamma/res', 0, null], ['beta/irr', 0, 'The reserved act'],
    ]);
    assert.deepEqual(desk.texts.map((item) => item.brief_line), ['Which rule of alpha should stand?', 'The timing.', 'The judge brief.', 'No goal here.']);
    assert.equal(desk.waiting, 7);
    assert.equal(desk.waiting, opening.texts.length + opening.acts.length);
    assert.deepEqual(desk.texts.map((item) => item.waited_minutes), [Math.floor((DESK_NOW - Date.parse('2026-11-13T10:00:00.000Z')) / 60000), 4 * 1440 + 180, 2 * 1440 + 180, 30]);
    // Neither stuck item is among the waiting rows.
    const waitingIds = [...desk.texts, ...desk.acts].map((item) => item.reference);
    assert.equal(waitingIds.some((reference) => reference.startsWith('delta/')), false);
    assert.deepEqual([desk.not_ready.stuck, desk.not_ready.count, desk.not_ready.failed, desk.not_ready.oldest_age_hours],
      [opening.not_ready.stuck.length, opening.not_ready.count, opening.not_ready.failed.length, opening.not_ready.oldest.age_hours]);
    assert.deepEqual([desk.not_ready.stuck, desk.not_ready.count, desk.not_ready.failed, desk.not_ready.oldest_age_hours], [2, 2, 1, 36]);
    // a asks settled, k against the recommendation, m closed for him: the broken line is counted, not a row.
    assert.deepEqual(desk.decided, { since: LAST, asks: 3, against: 1, closed_for_you: 3, unreadable_lines: 1, error: null });
    assert.equal(desk.decided.closed_for_you, opening.decided.programmes.flatMap((group) => group.items).length);
    assert.deepEqual(desk.cost, { day: opening.cost.day, today: opening.cost.today, ceiling: opening.cost.ceiling, error: null });
    assert.deepEqual([desk.cost.today, desk.cost.ceiling], [0.75, 5]);
    assert.deepEqual([desk.since, desk.last_opened, desk.error], [LAST, LAST, null]);
  });

  it('writes nothing, and does not wait for a runner that holds the lock', async (t) => {
    const { root, env } = deskFixture(t);
    const before = snapshot(join(root, 'martin'));
    const { desk } = await collect(env);
    assert.deepEqual(snapshot(join(root, 'martin')), before, 'the desk directory is byte-identical after the page reads it');
    // The runner's lock held by a live process (this one), with its sidecar.
    const lock = lockPath(root);
    mkdirSync(dirname(lock), { recursive: true });
    writeFileSync(lock, String(process.pid));
    writeFileSync(holderPath(lock), JSON.stringify({ pid: process.pid, name: 'desk-sync' }));
    const held = { lock: readFileSync(lock, 'utf8'), holder: readFileSync(holderPath(lock), 'utf8') };
    const started = Date.now();
    const direct = readPageDesk({ env, now: DESK_NOW });
    assert.ok(Date.now() - started < 1000, `readPageDesk took ${Date.now() - started} ms with the lock held`);
    assert.equal(direct.error, null);
    assert.deepEqual((await collect(env)).desk, desk);
    assert.deepEqual({ lock: readFileSync(lock, 'utf8'), holder: readFileSync(holderPath(lock), 'utf8') }, held, 'the lock and its sidecar are untouched');
  });

  it('reads the goals once and only when something waits', (t) => {
    const empty = mkdtempSync(join(tmpdir(), 'mc-page-desk-empty-'));
    t.after(() => rmSync(empty, { recursive: true, force: true }));
    const env = { MC_WORK_ROOT: empty, MC_HOME: join(empty, 'home') };
    // Programmes whose goals cannot be read would fail the read if it asked for them: with nothing waiting it does not.
    mkdirSync(join(programsHome(env), 'broken', 'goals', 'x'), { recursive: true });
    writeFileSync(join(programsHome(env), 'broken', 'goals', 'x', 'GOAL.json'), '{ not json');
    const desk = readPageDesk({ env, now: DESK_NOW });
    assert.deepEqual([desk.waiting, desk.error, desk.texts, desk.acts], [0, null, [], []]);
    assert.deepEqual(desk.decided, { since: '1970-01-01T00:00:00.000Z', asks: 0, against: 0, closed_for_you: 0, unreadable_lines: 0, error: null });
  });

  it('says what it could not read, row by row, and the page still comes', async (t) => {
    const invalid = deskFixture(t);
    writeFileSync(join(invalid.root, 'martin', 'last-open.json'), '{ nope');
    const first = (await collect(invalid.env)).desk;
    assert.equal(first.decided.error, 'last-open.json is not valid — mc martin opens again once it is corrected or removed');
    assert.equal(first.error, null);
    assert.equal(first.waiting, 7, 'what waits is still shown');

    const ledger = deskFixture(t);
    rmSync(ledgerPath(ledger.env.MC_HOME));
    mkdirSync(ledgerPath(ledger.env.MC_HOME));
    const second = (await collect(ledger.env)).desk;
    assert.match(second.decided.error, /^jev ledger unreadable — /u);
    assert.deepEqual([second.decided.asks, second.decided.closed_for_you, second.error], [null, 3, null]);

    const brief = deskFixture(t);
    const record = JSON.parse(readFileSync(join(brief.root, 'martin', 'items', deskItemId('goal', 'alpha/one', '2026-11-13T10:00:00.000Z'), 'item.json'), 'utf8'));
    const file = join(itemDirectory(record, brief.env), 'brief.md');
    rmSync(file); mkdirSync(file);
    const third = (await collect(brief.env)).desk;
    assert.match(third.error, /EISDIR/u);
    assert.deepEqual([third.waiting, third.texts, third.acts], [0, [], []]);
  });

  it('names a runs.tsv it cannot read as the opening always has: runs.tsv and the ceiling, with no ceiling', (t) => {
    const { env } = deskFixture(t);
    const read = (path) => { if (path === deskRunsPath(env)) throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }); return readDeskText(path); };
    const cost = costReading({ env, now: DESK_NOW, read });
    assert.equal(cost.error, 'runs.tsv unreadable: EACCES: permission denied; ceiling setting unreadable: EACCES: permission denied');
    assert.deepEqual([cost.today, cost.ceiling], [null, null]);
    assert.deepEqual(buildOpening({ env, home: programsHome(env), now: DESK_NOW, read }).cost, cost);
  });

  it('keeps the page\'s other sections in the data, with the desk as one more key', async (t) => {
    const { env } = deskFixture(t);
    const keys = Object.keys(await collect(env));
    for (const key of ['runner', 'billing', 'providerPriority', 'sessions', 'dev', 'merges', 'prs', 'checks', 'docker', 'landed', 'desk_cost', 'intake', 'programmes', 'language', 'mc', 'caches', 'notes']) {
      assert.ok(keys.includes(key), key);
    }
    assert.ok(keys.includes('desk'));
  });

  describe('drawn', () => {
    const base = { ...DATA, horizons: { open: [], none: [], unreadable: [], error: null } };
    const waiting = (over = {}) => ({
      since: LAST, last_opened: LAST, waiting: 3, error: null,
      texts: [
        { id: 't1', kind: 'goal', reference: 'alpha/one', sort: 'product', source_at: '2026-11-10T09:00:00.000Z', waited_minutes: 4 * 1440 + 180, blocks: 2, text: 'alpha/one', goal: 'alpha/one', brief_line: 'Which rule of alpha should stand?' },
        { id: 't2', kind: 'text', reference: 'text:canon/x.md', sort: 'text', source_at: '2026-11-14T11:30:00.000Z', waited_minutes: 30, blocks: 0, text: 'canon/x.md', goal: null, brief_line: 'Ett långt svenskt stycke — med tankstreck och åäö som inte får plats på en rad av åttio kolumner, hur mycket vi än försöker pressa in det i panelen' },
      ],
      acts: [{ id: 'a1', kind: 'goal', reference: 'gamma/res', sort: 'reserved', source_at: '2026-11-14T06:00:00.000Z', waited_minutes: 360, blocks: 0, brief_line: null }],
      decided: { since: LAST, asks: 3, against: 1, closed_for_you: 3, unreadable_lines: 0, error: null },
      not_ready: { count: 2, oldest_age_hours: 36, failed: 1, stuck: 2 },
      cost: { day: '2026-11-14', today: 0.75, ceiling: 5, error: null },
      ...over,
    });
    const draw = (desk, columns = 80) => renderPageLines({ ...base, desk }, { columns, now: NOW, overview: true });
    const panel = (lines) => {
      const start = lines.findIndex((line) => line.includes('┌─ DESK'));
      return lines.slice(start, start + lines.slice(start).findIndex((line) => line.includes('└')) + 1);
    };

    it('is the first panel, under the header, with the order d opens', () => {
      const lines = draw(waiting(), 100);
      const text = lines.join('\n');
      assert.ok(text.indexOf('┌─ DESK') > text.indexOf('MC'), 'under the header');
      assert.ok(text.indexOf('┌─ DESK') < text.search(/HORIZONS|┌─ assistant-avatar|MAINTENANCE/u), 'above HORIZONS and the programmes');
      assert.match(text, /┌─ DESK {2}3 waiting for you · 1 desk session open ─+ d {2}mc martin ┐/u);
      assert.match(text, /d {2}mc martin/u);
      assert.doesNotMatch(text, /mc manager/u, 'the header offers no interactive manager (D10)');
    });

    it('draws texts before acts with their lead, brief line, age and what they block', () => {
      const rows = panel(draw(waiting(), 120)).filter((line) => /^ {4}(text|act) /u.test(line));
      assert.equal(rows.length, 3);
      assert.match(rows[0], /^ {4}text {2}alpha\/one · alpha\/one · Which rule of alpha should stand\? · waited 4d · blocks 2$/u);
      assert.match(rows[1], /^ {4}text {2}canon\/x\.md · no goal · /u);
      assert.match(rows[2], /^ {4}act {3}gamma\/res · brief\.md is missing · waited 6h$/u);
      assert.doesNotMatch(rows.join('\n'), /due/u);
      assert.match(rows[1], /waited 30m$/u);
    });

    it('shows five rows and a count for the rest, and one row when nothing waits', () => {
      const many = waiting({ texts: Array.from({ length: 6 }, (_, n) => ({ ...waiting().texts[0], id: `t${n}`, reference: `alpha/g${n}`, text: `alpha/g${n}`, goal: `alpha/g${n}` })) });
      const rows = panel(draw(many, 120));
      assert.equal(rows.filter((line) => /^ {4}(text|act) /u.test(line)).length, 5);
      assert.ok(rows.some((line) => /^ {4}\+2 more — d opens the desk$/u.test(line)), rows.join('\n'));
      assert.deepEqual(rows.filter((line) => /g\d/u.test(line)).map((line) => /alpha\/g(\d)/u.exec(line)[1]), ['0', '1', '2', '3', '4']);
      const none = panel(draw(waiting({ texts: [], acts: [], waiting: 0 }), 100)).join('\n');
      assert.match(none, /^ {2}┌─ DESK {2}Nothing waits for you\. · 1 desk session open ─+ d {2}mc martin ┐$/mu);
      assert.doesNotMatch(none, /^ {4}(text|act) /mu);
    });

    it('always ends with what was decided without him, what is not ready and what it costs', () => {
      const text = panel(draw(waiting(), 160)).join('\n');
      assert.match(text, /Decided without you since 2026-11-14 08:00: 3 asks settled, 1 against the asking session's recommendation · 3 desk items closed for you/u);
      assert.match(text, /^ {4}Not ready: 2 in preparation · 1 failed · oldest 36 h · 2 stuck, not yours$/mu);
      assert.match(text, /^ {4}Cost: desk \$0\.75 today of \$5 ceiling$/mu);
      const quiet = panel(draw(waiting({ not_ready: { count: 0, oldest_age_hours: null, failed: 0, stuck: 0 }, cost: { day: 'd', today: 0, ceiling: null, error: null } }), 120)).join('\n');
      assert.match(quiet, /^ {4}Not ready: 0 in preparation · 0 failed$/mu);
      assert.match(quiet, /^ {4}Cost: desk \$0\.00 today of ceiling off$/mu);
      assert.match(panel(draw(waiting({ decided: { ...waiting().decided, unreadable_lines: 2 } }), 160)).join(' ').replace(/\s+/gu, ' '), /· 2 ledger lines unreadable/u);
    });

    it('draws each error as a row of its own', () => {
      const lastOpen = panel(draw(waiting({ decided: { since: null, asks: null, against: null, closed_for_you: null, unreadable_lines: 0, error: 'last-open.json is not valid — mc martin opens again once it is corrected or removed' } }), 160)).join('\n');
      assert.match(lastOpen, /last-open\.json is not valid — mc martin opens again once it is corrected or removed/u);
      assert.match(lastOpen, /text {2}alpha\/one/u, 'what waits is still drawn');
      const ledger = panel(draw(waiting({ decided: { since: LAST, asks: null, against: null, closed_for_you: 3, unreadable_lines: 0, error: 'jev ledger unreadable — EISDIR' } }), 160)).join('\n');
      assert.match(ledger, /jev ledger unreadable — EISDIR · 3 desk items closed for you/u);
      assert.match(panel(draw(waiting({ cost: { day: 'd', today: null, ceiling: null, error: 'runs.tsv unreadable: EACCES' } }), 120)).join('\n'), /desk cost — runs\.tsv unreadable: EACCES/u);
      const whole = panel(draw({ ...waiting(), error: 'boom', waiting: 0, texts: [], acts: [] }, 100)).join('\n');
      assert.match(whole, /^ {4}desk unreadable — boom$/mu);
      assert.doesNotMatch(whole, /Not ready|Cost:/u);
    });

    it('clips a line longer than the page, with an ellipsis, so no panel line passes the width', () => {
      for (const columns of [60, 80, 120]) {
        const lines = draw(waiting(), columns);
        const rows = panel(lines);
        assert.ok(rows.every((line) => width(line) <= columns - 2 + 2 && width(line) <= columns), `${columns}: ${rows.map((line) => width(line))}`);
        assert.ok(rows.some((line) => /Ett långt/u.test(line) && line.includes('…')) || columns >= 160, `${columns}: ${rows.join('\n')}`);
      }
      assert.ok(draw(waiting(), 100).filter((line) => /^ {4}text {2}canon/u.test(line)).every((line) => width(line) <= 98));
    });

    it('draws no panel for a page whose data has no desk', () => {
      assert.equal(renderPageLines({ ...base }, { columns: 100, now: NOW }).some((line) => line.includes('┌─ DESK')), false);
      const lines = []; deskLines(lines, (text) => text, 98, undefined);
      assert.deepEqual(lines, []);
    });

    it('gives the live loop a key that moves with what waits and not with its age or its cost', () => {
      const key = (desk) => pageKey({ ...base, desk });
      assert.equal(key(waiting()), key(waiting({ cost: { day: 'd', today: 40, ceiling: 5, error: null } })), 'cost is not news');
      assert.equal(key(waiting()), key(waiting({ texts: waiting().texts.map((item) => ({ ...item, waited_minutes: item.waited_minutes + 600 })) })), 'age is not news');
      assert.notEqual(key(waiting()), key(waiting({ texts: [...waiting().texts, { ...waiting().texts[0], id: 't3' }] })), 'an item that came is');
      assert.notEqual(key(waiting()), key(waiting({ acts: [] })), 'an act that went is');
      assert.notEqual(key(waiting()), key(waiting({ not_ready: { count: 3, oldest_age_hours: 1, failed: 1, stuck: 2 } })));
      assert.notEqual(key(waiting()), key(waiting({ decided: { ...waiting().decided, asks: 4 } })));
      assert.notEqual(key(waiting()), key(waiting({ error: 'boom' })));
      assert.equal(pageKey({}), '');
    });
  });
});

/**
 * The overview (docs/technical/mc-ui.md, The overview): header, DESK, HORIZONS, the programmes with something under way,
 * the folded frame, MAINTENANCE, MERGE and DEPLOY. Two fixtures: a normal day and a heavy day. Every number below is the
 * fixture's, written out where it is built.
 */
describe('the overview: its order, its programmes and what belongs to none', () => {
  const at = (minutes) => new Date(NOW.getTime() - minutes * 60_000).toISOString();
  const nn = (n) => String(n).padStart(2, '0');
  const TEXT = (line) => line.replace(/\u001b\[[0-9;]*m/gu, '');

  const deskOf = (n) => ({
    since: at(600), last_opened: at(600), waiting: n, error: null,
    texts: Array.from({ length: n }, (_, i) => ({
      id: `t${i}`, kind: 'goal', reference: `desk-${i}/ask`, sort: 'text', source_at: at(120 + i), waited_minutes: 120 + i, blocks: 0,
      text: `desk-${i}/ask`, goal: `desk-${i}/ask`, brief_line: `Question number ${i}`,
    })),
    acts: [],
    decided: { since: at(600), asks: 0, against: 0, closed_for_you: 0, unreadable_lines: 0, error: null },
    not_ready: { count: 0, oldest_age_hours: null, failed: 0, stuck: 0 },
    cost: { day: '2026-08-29', today: 0.5, ceiling: 5, error: null },
  });

  /**
   * A day: `open` horizons with `per` programmes each under them and `none` programmes under no horizon, every one with a goal
   * at work; `runner` runner sessions, `managers` manager sessions and `rooms` sessions somebody has open in a programme; the attention items and the
   * merge and deploy facts asked for. Programmes are `prog-01…`, in horizon order and then the ones serving none.
   */
  function day({
    open = 3, per = 3, none = 5, runner = 7, managers = 2, rooms = 0, desk = 2, held = 0, blocked = 0, failedMerges = 0, strays = 0,
    queued = {}, deploy = null, preparation = null, failedAttempt = false, martin = true,
  } = {}) {
    const total = open * per + none;
    const names = Array.from({ length: total }, (_, i) => `prog-${nn(i + 1)}`);
    const goals = names.map((programme, i) => {
      const extra = {};
      if (i < held) extra.hold = { by: 'martin', at: '2026-08-28T10:00:00Z', reason: 'wait for the deploy' };
      else if (i < held + blocked) extra.status = 'blocked';
      else if (i < held + blocked + failedMerges) Object.assign(extra, { stage: 'merge', prs: [{ repo: 'memoro', number: 900 + i, merge_red: 'merge: X not mergeable' }] });
      return { ...goalRow(`goal-${nn(i + 1)}`, programme, { repos: ['memoro-cli'] }), ...extra };
    });
    const inRooms = names.slice(total - rooms).map((name, i) => ({
      verb: 'project', programme: name, area: `programs/${name}`, tool: 'claude', model: 'opus', pid: 7000 + i, started: at(30 + i),
    }));
    const foreground = [
      ...Array.from({ length: managers }, (_, i) => ({ verb: 'manager', area: null, tool: 'claude', model: 'opus', pid: 6000 + i, started: at(60 + i) })),
      ...(martin ? [{ verb: 'martin', area: null, tool: 'claude', model: 'opus', pid: 6500, started: at(15) }] : []),
      ...inRooms,
    ];
    const currents = Array.from({ length: runner }, (_, i) => ({
      name: `goal:${names[i % total]}/goal-${nn((i % total) + 1)}`, kind: i % 5 === 4 ? 'review' : 'build', repo: 'memoro-cli', tool: 'claude', model: 'opus',
      check_in_minutes: 60, check_ins: 0, started: at(5 + i), pid: 5000 + i,
    }));
    const sessions = sessionsSection({ foreground, now: NOW, alive: live });
    const base = pageData({
      runner: runnerSection({ runner: { pid: 4242, started: at(600) }, currents, rows: [], now: NOW, alive: live }),
      sessions,
      merges: mergesSection({
        now: NOW, merger: { pid: 4242 },
        queued: Object.entries(queued).flatMap(([repo, count]) => Array.from({ length: count }, (_, i) => ({ repo, pr: 100 + i, since: at(20), state: 'queued', branch: `b${i}` }))),
      }),
      programmes: programmesSection({
        goalRows: goals, programmeSessions: sessions.programme_sessions, strays: Array.from({ length: strays }, (_, i) => ({ name: `stray-${i}`, checkout: false, uncommitted: 0 })),
      }),
    });
    const production = { ...base.runner.production };
    if (deploy) production.running = deploy;
    if (preparation) production.preparation = preparation;
    if (failedAttempt) production.failed = { short: 'abc1234', stopped_at: 'the bundle build' };
    return {
      ...base,
      runner: { ...base.runner, production },
      desk: desk ? deskOf(desk) : undefined,
      horizons: {
        open: Array.from({ length: open }, (_, h) => ({
          slug: `horizon-${h + 1}`, title: `Horizon ${h + 1}`, position: h + 1, programmes: names.slice(h * per, (h + 1) * per),
        })),
        none: names.slice(open * per), unreadable: [], error: null,
      },
    };
  }
  /** 3 open horizons; 15 programmes, 10 under the horizons and 5 under none; 9 sessions and the desk's `martin`; 2 desk items; 2 attention items; 1 merge queued. */
  const normalDay = () => day({ open: 3, per: 3, none: 5, runner: 7, managers: 2, rooms: 0, desk: 2, held: 1, blocked: 1, queued: { memoro: 1 } });
  /** 5 open horizons; 30 programmes; 14 runner sessions, 2 managers and 3 sessions open in programmes; 8 attention items; 6 desk items; 2 repositories merging; a deploy. */
  const heavyDay = () => day({
    open: 5, per: 5, none: 5, runner: 14, managers: 2, rooms: 3, desk: 6, held: 2, blocked: 2, failedMerges: 1, strays: 1, queued: { memoro: 3, 'memoro-cli': 2 },
    deploy: { short: 'def5678', age_seconds: 240, late: false },
    preparation: { state: 'failed', short: '0a1b2c3', error: 'the full run was red' }, failedAttempt: true,
  });

  const WIDTHS = [60, 80, 100, 120, 160];
  const draw = (data, options = {}) => renderPageLines(data, { columns: 160, now: NOW, version: '0.7.11', overview: true, ...options }).map(TEXT);
  const framesOf = (lines) => new Map([...programmeEntriesOf(lines)].filter(([name]) => /^prog-\d+$/u.test(name)));

  it('draws the normal day in order — header, DESK, HORIZONS, every programme under way in name order, MERGE — at every width', () => {
    const data = normalDay();
    const names = data.programmes.programmes.map((group) => group.programme).sort();
    assert.equal(names.length, 14);
    for (const columns of WIDTHS) {
      const lines = draw(data, { columns });
      assert.ok(lines.every((row) => width(row) <= columns), `${columns}: a row over the width`);
      const at = (pattern) => lines.findIndex((row) => pattern.test(row));
      const order = [/^ {2}MC /u, /^ {2}┌─ DESK/u, /^ {2}HORIZONS/u, /^ {6}prog-01 /u, /^ {6}prog-14 /u, /^ {2}┌─ MERGE/u].map(at);
      assert.ok(order.every((i) => i >= 0), `${columns}: ${order}\n${lines.join('\n')}`);
      assert.deepEqual(order, [...order].sort((a, b) => a - b), `${columns}: in order ${order}`);
      assert.deepEqual([...framesOf(lines).keys()], names, `${columns}: every programme, in name order`);
      assert.doesNotMatch(lines.join('\n'), /IN FLIGHT|NEEDS ATTENTION|Serving no horizon|▸|nothing under way/u, `${columns}: none of the sections that are gone, no fold`);
      assert.equal(lines.filter((row) => /^ {2}\d{2} {2}Horizon \d/u.test(row)).length, 3, `${columns}: a row for each open horizon`);
    }
    const lines = draw(data);
    assert.ok(lines.some((row) => /^ {2}┌─ DESK {2}2 waiting for you · 3 desk sessions open ─/u.test(row)), lines.join('\n'));
    assert.ok(hasFrame(lines, 'MERGE', 'memoro · 1 queued'));
    // The programmes name their horizon; the five serving none say so.
    const frames = framesOf(lines);
    assert.match(frames.get('prog-01').heading, /prog-01 {2}phase 1 of 1/u);
    assert.match(frames.get('prog-10').heading, /no horizon/u);
    assert.match(lines.find((row) => /Horizon 1 /u.test(row)), /3 programmes · 3 goals open · 1 held · 3 running/u);
  });

  it('has no row budget and no fold: the heavy day draws every programme and every session whole, at every width', () => {
    for (const columns of [60, 100, 160]) {
      const lines = draw(heavyDay(), { columns });
      assert.ok(lines.every((row) => width(row) <= columns), `${columns}: a row over the width`);
      assert.equal(framesOf(lines).size, 30, `${columns}: 30 programmes under way`);
      assert.ok(lines.length > 150 && !lines.some((row) => /▸/u.test(row)), `${columns}: ${lines.length} rows, none a fold`);
      assert.equal(lines.filter((row) => /^ {2}┌─ MERGE /u.test(row)).length, 2, `${columns}: both merging repositories`);
      assert.ok(lines.some((row) => /^ {2}┌─ DEPLOY /u.test(row)), `${columns}: the deploy`);
    }
  });

  it('draws a runner session once, under its goal in its programme, and counts the desk\'s sessions in DESK\'s title', () => {
    const data = normalDay();
    const lines = draw(data, { columns: 120 });
    const frames = framesOf(lines);
    for (let i = 0; i < 7; i += 1) {
      assert.equal(frames.get(`prog-${nn(i + 1)}`).body.filter((row) => row.includes(`runner pid ${5000 + i}`)).length, 1, `session ${5000 + i} is in prog-${nn(i + 1)}`);
    }
    assert.equal(lines.filter((row) => /runner pid \d+/u.test(row)).length, 7, 'seven runner sessions, each drawn once');
    assert.equal(flightRows(data).runner.length, 7);
    const title = (options) => draw(day({ open: 1, per: 1, none: 0, runner: 0, managers: 0, rooms: 0, desk: 2, ...options })).find((row) => /┌─ DESK/u.test(row));
    assert.match(title({ martin: true }), /┌─ DESK {2}2 waiting for you · 1 desk session open ─/u);
    assert.match(title({ managers: 2 }), /┌─ DESK {2}2 waiting for you · 3 desk sessions open ─/u);
    assert.doesNotMatch(title({ martin: false }), /desk session/u, 'no session, nothing counted');
  });

  it('draws dormant programmes in name order in either mode', () => {
    const data = patch(quiet(), 'prog-01/goal-01', { stage: 'done', status: 'done' });
    const lines = draw(data);
    const all = draw(data, { expand: true });
    assert.deepEqual([...framesOf(lines).keys()], ['prog-01', 'prog-02']);
    assert.deepEqual([...framesOf(all).keys()], ['prog-01', 'prog-02']);
    assert.deepEqual([...framesOf(lines).values()], [...framesOf(all).values()]);
    assert.ok(!lines.some((row) => /with nothing under way/u.test(row)));
    assert.match(lines.find((row) => /^ {2}HORIZONS/u.test(row)), /1 programme under way/u);
    assert.match(lines.find((row) => /Horizon 1 /u.test(row)), /2 programmes · 1 goal open/u);
  });

  /** A goal of the day changed in place, wherever the page's data holds it. */
  function patch(data, name, change) {
    for (const group of data.programmes.programmes) {
      for (const goal of [...(group.goals || []), ...(group.phases || []).flatMap((phase) => phase.goals)]) {
        if (`${group.programme}/${goal.name}` === name) Object.assign(goal, change);
      }
    }
    return data;
  }
  const quiet = () => day({ open: 1, per: 2, none: 0, runner: 0, managers: 0, rooms: 0, desk: 0, martin: false });

  describe('the header', () => {
    it('keeps the compact header at 160 columns and shows priority and provider usage below it', () => {
      const lines = draw({ ...normalDay(), providerPriority: 'codex', billing: 'claude 45% plan · codex 9% plan (API off)' });
      assert.match(lines[0], /^ {2}MC 0\.7\.11 · runner on · \d+\/\d+ lanes · runner ≈\$[\d.]+ today · deploy none recorded {2,}d {2}mc martin$/u, lines[0]);
      assert.equal(width(lines[0]), 160 - 2 + 0, 'the action stands at the right edge');
      assert.equal(lines[1], '  MODEL PRIORITY  codex');
      assert.equal(lines[2], '  PROVIDERS  claude 45% plan · codex 9% plan (API off)');
      assert.equal(lines[3], '', 'one blank row follows provider status');
      assert.ok(!lines[0].includes('┌') && !lines[1].includes('─'), 'no frame');
    });

    it('wraps the header and provider status on narrow terminals without hiding either provider', () => {
      const billing = 'claude 99% (stale) plan · codex 100% API (read failed)';
      const lines = draw({ ...normalDay(), billing }, { columns: 60 });
      assert.match(lines[0], /d {2}mc martin$/u);
      assert.ok(/^ {2}\S/u.test(lines[1]) && !lines[1].includes('d  mc martin'), lines[1]);
      assert.equal(lines[2], '  MODEL PRIORITY  auto');
      const end = lines.indexOf('');
      assert.ok(end > 3);
      assert.ok(lines.slice(3, end).join(' ').replace(/\s+/gu, ' ').includes(billing));
      assert.ok(lines.slice(0, end).every((line) => width(line) <= 58));
    });

    it('leaves the hero frame, the 24-hour figures and the pipeline to the operations view', () => {
      const overview = draw(heavyDay(), { columns: 120 }).join('\n');
      assert.ok(!/┌─ (MC|proposals|pipeline)|Programs: \d+ active|last 24 h/iu.test(overview), overview);
      const operations = drawPage(heavyDay(), { columns: 120, now: NOW, version: '0.7.11', operations: true }).map(TEXT).join('\n');
      assert.ok(operations.includes('┌'), 'the operations view has the hero frame');
    });
  });

  describe('what needs a person, drawn in its programme', () => {
    const framed = (data, name = 'prog-01') => framesOf(draw(data, { columns: 120 })).get(name);
    const ago = { by: 'martin', at: '2026-08-28T10:00:00Z', reason: 'wait' };

    it('draws a held goal, a blocked goal and a goal stopped for no progress under their goal', () => {
      const held = framed(patch(quiet(), 'prog-01/goal-01', { hold: ago }));
      assert.ok(held.body.some((row) => /^ {13}held by martin since 2026-08-28T10:00:00Z — wait$/u.test(row)), held.body.join('\n'));
      assert.ok(held.body.some((row) => /^ {13}stage \S+ · status paused/u.test(row)), `a held ready goal reads paused\n${held.body.join('\n')}`);
      const blocked = framed(patch(quiet(), 'prog-01/goal-01', { status: 'blocked' }));
      assert.ok(blocked.body.some((row) => /^ {13}stage build · status blocked/u.test(row)) && blocked.body.some((row) => /^ {13}a mend session resolves the obstacle$/u.test(row)), blocked.body.join('\n'));
      const stopped = framed(patch(quiet(), 'prog-01/goal-01', { status: 'Martin', last: { next: 'x', comment: 'no progress: three sessions in a row' } }));
      assert.ok(stopped.body.some((row) => /^ {13}no progress: three sessions in a row$/u.test(row)), stopped.body.join('\n'));
      assert.deepEqual(maintenanceItems(patch(quiet(), 'prog-01/goal-01', { hold: ago, status: 'blocked' })), [], 'a goal is the programme\'s, never MAINTENANCE\'s');
    });

    it('draws a malformed goal and a finished goal refused archive or with an open pull request, and never folds their programme', () => {
      const data = patch(quiet(), 'prog-01/goal-01', { problems: ['criterion 2 has no check'] });
      // A malformed goal has no phase: it is drawn in a phase of its own.
      for (const group of data.programmes.programmes) for (const phase of [...(group.phases || [])]) {
        const at = phase.goals.findIndex((goal) => goal.problems?.length);
        if (at >= 0) group.phases.push({ number: null, goals: phase.goals.splice(at, 1) });
      }
      const malformed = framed(data);
      assert.ok(malformed.body.some((row) => /^ {8}NEEDS ATTENTION$/u.test(row)) && malformed.body.some((row) => /^ {13}GOAL\.json: criterion 2 has no check$/u.test(row)), malformed.body.join('\n'));
      const refused = patch(quiet(), 'prog-02/goal-02', { stage: 'done', status: 'done', archive_refused: 'a review is open' });
      assert.ok(framed(refused, 'prog-02').body.some((row) => /^ {13}not archived — a review is open$/u.test(row)));
      assert.ok(!draw(refused).some((row) => /with nothing under way/u.test(row)), 'a programme that holds a goal nobody has archived is not asleep');
      const open = patch(quiet(), 'prog-02/goal-02', { stage: 'done', status: 'done', prs: [{ repo: 'memoro-cli', number: 5 }] });
      assert.ok(framed(open, 'prog-02').body.some((row) => /^ {13}not archived — memoro-cli#5 is open/u.test(row)));
    });

    it('keeps a finished goal with a live session while hiding an ordinary finished goal', () => {
      const data = patch(quiet(), 'prog-01/goal-01', { stage: 'done', status: 'ready' });
      patch(data, 'prog-02/goal-02', { stage: 'done', status: 'ready' });
      data.runner = { ...data.runner, sessions: [{ goal: 'prog-01/goal-01', kind: 'build', pid: 7, repo: 'memoro', tool: 'codex', model: 'sol' }] };
      for (const expand of [false, true]) {
        const lines = draw(data, { columns: 120, expand });
        assert.ok(framesOf(lines).get('prog-01').body.some((line) => line.includes('goal-01')));
        assert.ok(framesOf(lines).get('prog-01').body.some((line) => line.includes('runner pid 7')));
        assert.ok(!framesOf(lines).get('prog-02').body.some((line) => line.includes('goal-02')));
      }
    });

    it('draws a failed merge in its goal\'s programme, and in MAINTENANCE only when no goal\'s pull request carries it', () => {
      const data = patch(quiet(), 'prog-01/goal-01', { stage: 'merge', prs: [{ repo: 'memoro', number: 904, merge_red: 'merge: Merge conflict' }] });
      data.merges = { ...data.merges, red: { items: [{ repo: 'memoro', pr: 904, prs: [{ number: 904 }], said: 'Merge conflict' }] } };
      const lines = draw(data, { columns: 120 });
      assert.equal(lines.filter((row) => /memoro#904/u.test(row)).length, 1, lines.join('\n'));
      assert.ok(framesOf(lines).get('prog-01').body.some((row) => /memoro#904 · red/u.test(row)));
      assert.deepEqual(maintenanceItems(data), []);
      const alone = quiet();
      alone.merges = { ...alone.merges, red: { items: [{ repo: 'memoro', pr: 77, prs: [{ number: 77 }], said: 'Merge conflict' }] } };
      assert.ok(draw(alone).some((row) => /^ {6}memoro +merge failed — memoro#77/u.test(row)));
    });

    it('does not repeat a goal waiting on Martin with a question outside its programme: DESK holds it', () => {
      const data = patch(quiet(), 'prog-01/goal-01', { status: 'Martin', question: 'Which of the two?', last: { next: 'x', comment: 'asked' } });
      assert.deepEqual(maintenanceItems(data), []);
      assert.ok(!draw(data).some((row) => /MAINTENANCE/u.test(row)));
    });
  });

  describe('MAINTENANCE', () => {
    it('is not drawn when nothing is outside the programmes', () => {
      assert.deepEqual(maintenanceItems(quiet()), []);
      assert.ok(!draw(quiet()).some((row) => /MAINTENANCE/u.test(row)));
    });

    it('has a row for a main-red file and a deploy repair that wait on Martin, and for a stray area', () => {
      const data = quiet();
      data.checks = {
        main_mend: [{ repo: 'memoro', entries: [{ file: 'red-1.md', state: 'Martin', pr: 12, reason: 'needs a decision' }, { file: 'red-2.md', state: 'running' }] }],
        deploy_mend: { state: 'Martin', line: 'deploy red', reason: 'the bundle', session_log: null },
      };
      data.programmes = { ...data.programmes, strays: [{ name: 'old-area', checkout: true, uncommitted: 2 }] };
      const lines = draw(data);
      assert.ok(hasFrame(lines, 'MAINTENANCE', '1 source'), lines.join('\n'));
      assert.ok(lines.some((row) => /^ {6}memoro · red-1\.md +main red waits on Martin · #12 — needs a decision/u.test(row)), lines.join('\n'));
      assert.ok(!lines.some((row) => /red-2\.md/u.test(row)), 'a repair that is running is not Martin\'s');
      assert.ok(lines.some((row) => /^ {6}deploy +repair waits on Martin — deploy red — the bundle/u.test(row)));
      assert.ok(lines.some((row) => /^ {6}old-area +not an area mc knows · checkout yes · 2 uncommitted$/u.test(row)));
    });

    it('tells a failed deploy preparation from a failed deploy attempt, each by its own field', () => {
      const prep = quiet();
      prep.runner = { ...prep.runner, production: { ...prep.runner.production, preparation: { state: 'failed', short: '0a1b2c3', error: 'the full run was red' } } };
      assert.deepEqual(maintenanceItems(prep).map((item) => item.key), ['deploy:preparation']);
      assert.match(maintenanceItems(prep)[0].text, /^preparation failed 0a1b2c3 — the full run was red$/u);
      const attempt = quiet();
      attempt.runner = { ...attempt.runner, production: { ...attempt.runner.production, failed: { short: 'abc1234', stopped_at: 'the bundle build' } } };
      assert.deepEqual(maintenanceItems(attempt).map((item) => item.key), ['deploy:attempt']);
      const running = quiet();
      running.runner = { ...running.runner, production: { ...running.runner.production, preparation: { state: 'running', short: '0a1b2c3' } } };
      assert.deepEqual(maintenanceItems(running), [], 'a preparation that runs is no maintenance');
    });

    it('has a row for a session no programme or goal explains, and none for a session open in a listed programme', () => {
      const data = day({ open: 1, per: 2, none: 0, runner: 0, managers: 0, rooms: 1, desk: 0, martin: false });
      assert.deepEqual(maintenanceItems(data), [], 'the session open in prog-02 is in prog-02\'s frame');
      data.runner = { ...data.runner, sessions: [{ kind: 'build', goal: 'ghost/none', repo: 'memoro-cli', tool: 'claude', model: 'opus', pid: 4000, started: at(5), elapsed_seconds: 300 }] };
      data.sessions = { ...data.sessions, programme_sessions: { ...data.sessions.programme_sessions, ghost: [{ verb: 'project', programme: 'ghost', area: 'programs/ghost', tool: 'claude', model: 'opus', pid: 4100, started: at(9), age_seconds: 540 }] } };
      const lines = draw(data);
      assert.ok(lines.some((row) => /^ {6}ghost\/none +build · .* · on no goal of a programme$/u.test(row)), lines.join('\n'));
      assert.ok(lines.some((row) => /^ {6}ghost +project session with no programme · open 9 min/u.test(row)), lines.join('\n'));
      assert.ok(!lines.some((row) => /prog-02 +project session with no programme/u.test(row)));
    });

    it('has a row for a pull request outside goals, and none for one a programme or the merger draws', () => {
      const data = quiet();
      data.prs = { ...data.prs, items: [
        { repo: 'memoro', number: 7, title: 'A stray fix', branch: 'fix', owner: { kind: 'none' } },
        { repo: 'memoro', number: 8, title: 'In a goal', branch: 'goal', programme: 'prog-01', owner: { kind: 'none' } },
        { repo: 'memoro', number: 9, title: 'Landing', branch: 'land', merging: 'landing', owner: { kind: 'none' } },
      ] };
      assert.deepEqual(maintenanceItems(data).map((item) => item.key), ['pr:memoro#7']);
      const lines = draw(data);
      assert.ok(lines.some((row) => /^ {6}memoro#7 +pull request outside goals · nobody's — A stray fix$/u.test(row)), lines.join('\n'));
    });
  });

  describe('MERGE and DEPLOY', () => {
    it('draw nothing when nothing lands, queues or deploys', () => {
      const lines = draw(quiet());
      assert.ok(!lines.some((row) => /^ {2}┌─ (MERGE|DEPLOY)/u.test(row)), lines.join('\n'));
      assert.deepEqual(mergeDeployRows(quiet()), []);
    });

    it('draw one MERGE row per repository with a landing or a queue, and DEPLOY while a deploy or its preparation runs', () => {
      const lines = draw(heavyDay());
      assert.ok(hasFrame(lines, 'MERGE', 'memoro · 3 queued') && hasFrame(lines, 'MERGE', 'memoro-cli · 2 queued'), lines.join('\n'));
      assert.ok(hasFrame(lines, 'DEPLOY', 'def5678 · running 4 min'), lines.join('\n'));
      const landing = quiet();
      landing.merges = { ...landing.merges, repos: [{ repo: 'memoro', landing: { prs: [{ number: 31 }] }, waiting: [{}, {}] }] };
      assert.ok(hasFrame(draw(landing), 'MERGE', 'memoro · landing #31 · 2 queued'));
      const preparing = quiet();
      preparing.runner = { ...preparing.runner, production: { ...preparing.runner.production, preparation: { state: 'running', short: '0a1b2c3', stage_words: 'running the suite' } } };
      assert.ok(hasFrame(draw(preparing), 'DEPLOY', 'preparing 0a1b2c3 · running the suite'), draw(preparing).join('\n'));
    });
  });

  describe('the operations view', () => {
    const operations = (data, options = {}) => drawPage(data, { columns: 120, now: NOW, version: '0.7.11', operations: true, ...options }).map(TEXT);

    it('draws FIGURES 24 h and the operational panels in order, with no header, MARTIN QUEUE or MAINTENANCE, and none of the overview\'s sections', () => {
      const data = heavyDay();
      data.checks = { main_mend: [{ repo: 'memoro', entries: [{ file: 'red-1.md', state: 'Martin', reason: 'x', session_log: null }] }] };
      const lines = operations(data);
      const at = (pattern) => lines.findIndex((row) => pattern.test(row));
      const order = [/FIGURES 24 h/u, /┌─ PIPELINE/u, /MERGE & DEPLOY/u, /DEV/u, /SYSTEM/u].map(at);
      assert.ok(order.every((i) => i >= 0), `${order}\n${lines.join('\n')}`);
      assert.deepEqual(order, [...order].sort((a, b) => a - b), `in order: ${order}`);
      assert.match(lines.find((row) => row.trim()), /^ {2}┌─ FIGURES 24 h /u, 'the first frame is the first thing drawn: the header rows are the overview\'s');
      for (const moved of [/MARTIN QUEUE/u, /MAINTENANCE/u, /^ {2}MC \d/u, /d {2}mc martin/u]) assert.ok(!lines.some((row) => moved.test(row)), `${moved}`);
      for (const gone of [/DESK/u, /HORIZONS/u, /IN FLIGHT/u, /NEEDS ATTENTION/u, /Serving no horizon/u, /┌─ prog-/u]) assert.ok(!lines.some((row) => gone.test(row)), `${gone}\n${lines.join('\n')}`);
    });

    it('has no budget: it draws every row of its panels, and `a` draws at least as many', () => {
      assert.ok(operations(heavyDay(), { expand: true }).length >= operations(heavyDay()).length);
      assert.ok(!operations(heavyDay()).some((row) => /▸/u.test(row)));
    });

    it('draws, under `a`, the overview whole and then the operations sections', () => {
      // The 24-hour figures, in landed.js's shape, so the hero frame `a` draws carries them.
      const data = { ...heavyDay(), landed: { goals: 2, without_goal: 1, prs: 3, attempts: 4, measured: 0, first_pass: 0 } };
      const all = draw(data, { overview: true, expand: true, columns: 120 });
      assert.ok(!all.some((row) => /▸/u.test(row)), 'a folds nothing');
      for (let n = 1; n <= 30; n += 1) assert.ok(all.some((row) => row.includes(`prog-${nn(n)}`)), `prog-${nn(n)} is drawn`);
      assert.ok(all.some((row) => /SYSTEM/u.test(row)), 'the operations sections follow');
      // The operations sections begin, as in `o`, with the hero frame: its 24-hour figures and the pipeline boxes.
      const at = (pattern) => all.findIndex((row) => pattern.test(row));
      const order = [/^ {2}HORIZONS/u, /^ {6}prog-30 /u, /Programs: \d+ active/u, /Landed 24 h/u, /┌─ proposals/u, /MERGE & DEPLOY/u, /SYSTEM/u].map(at);
      assert.ok(order.every((i) => i >= 0), `${order}\n${all.join('\n')}`);
      assert.deepEqual(order, [...order].sort((a, b) => a - b), `in order: ${order}`);
      // Each Manager keeps its frame and pid under `a`, below the hero frame (D6).
      for (const pid of [6000, 6001]) {
        const rows = all.map((row, i) => [row, i]).filter(([row]) => row.includes(`pid ${pid}`));
        assert.equal(rows.length, 1, `manager pid ${pid} once`);
        assert.ok(rows[0][1] > order[4] && rows[0][1] < order[5], `manager pid ${pid} between the hero frame and the panels`);
      }
      assert.ok(!draw(data, { columns: 120 }).some((row) => /Landed 24 h|┌─ proposals|pid 600[01]/u.test(row)), 'not in the collapsed overview');
    });
  });
});
