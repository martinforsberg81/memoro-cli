/**
 * Dormant programmes (Martin, 2026-11-02): a programme with no goal, of any
 * status, is dormant. Every programme, dormant too, has its own view, opened by
 * its name. `mc --json` keeps every programme, flagged. `mc programs list` reads the same sources
 * through the same collector and gives the same verdict.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import {
  intakeSection, mergesSection, programmesSection, readProgrammes, runnerSection, sessionsSection,
} from '../../src/mc/page-collect.js';
import { listingText, programmesListing, run as programs } from '../../src/mc/commands/programs.js';
import { goalJson } from './_helpers/goal-file.js';
import { programmeViews } from './_helpers/programme-views.js';

const NOW = new Date('2026-11-02T12:00:00Z');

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

const plain = (line) => line.replace(/\u001b\[[0-9;]*m/gu, '');

/** The lines of every programme's view. */
const viewsOf = (data, options) => programmeViews(data, { columns: 120, now: NOW, ...options }).map(plain);

/**
 * Four programmes: `mc` with an open goal, `done-only` whose one goal is done,
 * `goal-only` with a blocked goal, and `empty` with nothing at all — a directory on main.
 * A fifth, `planned`, with nothing but an open plan session, went with `mc plan` (2026-11-21):
 * it protected that an open plan session alone left a programme dormant, and that the session was drawn and listed.
 */
const goalRow = (name, programme, repo, status) => ({
  name, programme, repos: [repo], stage: status === 'done' ? 'done' : 'build',
  status: status === 'blocked' ? 'blocked' : 'ready', sessions: 1,
  last: { next: null, comment: null }, running: false, problems: [],
});
const GOALS = [
  goalRow('mc-ui', 'mc', 'memoro-cli', 'open'),
  goalRow('finished', 'done-only', 'memoro', 'done'),
  goalRow('rollout', 'goal-only', 'memoro', 'blocked'),
];
const section = () => programmesSection({
  goalRows: GOALS,
  programmes: ['empty', 'mc'],
});

describe('dormant programmes in the collector', () => {
  it('flags each programme and counts its goals', () => {
    const programmes = section();
    const verdict = Object.fromEntries(programmes.programmes.map((group) => [group.programme, group.dormant]));
    assert.deepEqual(verdict, {
      'done-only': false, // only a done goal: still a programme with work on it
      empty: true,
      'goal-only': false, // a blocked goal
      mc: false,
    });
    assert.equal(programmes.active, 3);
    assert.equal(programmes.dormant, 1);
    assert.equal(programmes.active + programmes.dormant, programmes.programmes.length);
  });
});

/** Whether a programme headed `name` is drawn among `lines`. */
const hasHeading = (lines, name) => lines.some((line) => new RegExp(`^${name}(?: |$)`, 'u').test(line));

describe('programmes with nothing under way on the page', () => {
  it('gives every programme its view, a dormant one too, with and without details, and keeps the goal numbers', () => {
    const data = pageData({ programmes: section() });
    for (const expand of [false, true]) {
      const lines = viewsOf(data, { expand });
      for (const name of ['done-only', 'empty', 'goal-only', 'mc']) assert.ok(hasHeading(lines, name), name);
      assert.ok(lines.some((line) => /^empty {2,}draft · no parts yet$/u.test(line)), 'one with nothing at all is a draft with no parts');
    }
    const numbers = data.programmes.programmes.flatMap((group) => group.goals).map((row) => row.number);
    assert.deepEqual(numbers.sort(), [1, 2, 3]);
  });

  it('shows no proposal count on a heading: proposals wait in the areas, not in a programme', () => {
    const programmes = programmesSection({
      goalRows: GOALS.slice(0, 1),
      programmes: ['empty', 'mc'],
    });
    const lines = viewsOf(pageData({ programmes }), { expand: true });
    for (const name of ['mc', 'empty']) assert.doesNotMatch(lines.find((line) => new RegExp(`^${name}(?: |$)`, 'u').test(line)), /proposal/u, name);
  });
});

it('shows programme priority on the page and in the listing', () => {
  const programmes = programmesSection({ goalRows: GOALS, priority: (name) => name === 'mc' ? 7 : 0 });
  const lines = viewsOf(pageData({ programmes }));
  assert.match(lines.find((line) => line.startsWith('mc ')), /priority 7/u);
  const listing = programmesListing({ section: programmes });
  assert.equal(listing.programmes.find((item) => item.name === 'mc').priority, 7);
  assert.match(listingText(listing), /mc\s+active\s+priority 7/u);
});

describe('mc programs', () => {
  const read = () => ({ section: section(), homes: { empty: ['memoro'], mc: ['memoro-cli'] } });

  it('lists every programme, sorted by name, with the collector’s verdict', () => {
    const listing = programmesListing(read());
    assert.equal(listing.active, 3);
    assert.equal(listing.dormant, 1);
    assert.deepEqual(listing.programmes.map((item) => [item.name, item.state]), [
      ['done-only', 'active'], ['empty', 'dormant'], ['goal-only', 'active'], ['mc', 'active'],
    ]);
    const byName = Object.fromEntries(listing.programmes.map((item) => [item.name, item]));
    assert.deepEqual(byName.empty.repos, ['memoro'], 'a dormant programme says where it lives');
    assert.deepEqual(byName['goal-only'].repos, ['memoro']);
    assert.deepEqual(byName['done-only'].statuses, { ready: 1 });
    assert.ok(!('projects' in byName.mc), 'no project count');
    assert.equal(byName['goal-only'].goals, 1);
    assert.ok(!('plan_sessions' in byName.mc), 'no plan session count: the entrance is gone');
    assert.ok(!('proposals' in byName.mc), 'no proposal count: proposals are the areas\'');
  });

  it('says it in the page’s words, one line each', () => {
    const lines = listingText(programmesListing(read())).trimEnd().split('\n');
    assert.equal(lines[0], 'programmes — 3 active · 1 dormant');
    assert.equal(lines.length, 5);
    assert.match(lines[1], /^ {2}done-only +active +priority 0 +memoro +1 goal · ready 1$/u);
    assert.match(lines[2], /^ {2}empty +dormant +priority 0 +memoro +no goal$/u);
    assert.match(lines[3], /^ {2}goal-only +active +priority 0 +memoro +1 goal · blocked 1$/u);
  });

  it('prints the list, or the same as data with --json', async () => {
    let out = '';
    const stdout = { write: (text) => { out += text; } };
    assert.equal(await programs(['list'], { stdout, read }), 0);
    assert.equal(out, listingText(programmesListing(read())));
    out = '';
    assert.equal(await programs(['list', '--json'], { stdout, read }), 0);
    assert.deepEqual(JSON.parse(out), programmesListing(read()));
  });

  it('prints its usage alone with exit 0, and refuses what it does not know with exit 2', async () => {
    let out = '';
    let err = '';
    const deps = { stdout: { write: (text) => { out += text; } }, stderr: { write: (text) => { err += text; } }, read };
    assert.equal(await programs([], deps), 0);
    assert.match(out, /^usage — mc programs list \[--json\]/u);
    assert.equal(await programs(['shelve'], deps), 2);
    assert.match(err, /mc programs has no shelve/u);
    assert.equal(await programs(['list', 'extra'], deps), 2);
    assert.equal(await programs(['list', '--all'], deps), 2);
  });

  it('reads the page’s sources: the goals and local programme directories, ignoring repository docs/project/', () => {
    const root = mkdtempSync(join(tmpdir(), 'mc-programs-'));
    try {
      const goal = join(root, 'programs', 'goal-only', 'goals', 'rollout');
      mkdirSync(goal, { recursive: true });
      writeFileSync(join(goal, 'GOAL.json'), goalJson({ status: 'open', repos: ['memoro'], created: '2026-11-02T00:00:00Z', title: 'Rollout' }));
      writeFileSync(join(goal, 'LOG.md'), '');
      mkdirSync(join(root, 'programs', 'planned'), { recursive: true });
      const { section: read, homes } = readProgrammes({
        env: { MC_WORK_ROOT: root, MC_HOME: join(root, 'home') },
        now: NOW,
        alive: () => true,
      });
      assert.deepEqual(homes, {});
      const verdict = Object.fromEntries(read.programmes.map((group) => [group.programme, group.dormant]));
      assert.deepEqual(verdict, { 'goal-only': false, planned: true });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
