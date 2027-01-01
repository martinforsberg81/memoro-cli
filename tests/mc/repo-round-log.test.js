/**
 * One line per gate round — every round, not only the survivors (A7).
 *
 * The review that ordered this measured "92 machine-run rounds, 0 with a
 * red delta" and then tore its own number down: the merge log is written
 * after a successful merge, so "0 of 92" can never contain a round that
 * stopped on red. What is asserted here is that a stopped round, a refused
 * round and a merged round all leave a line, that the line carries where
 * it stopped and what it had cost, and that counting them answers the
 * question the merge log cannot.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import {
  countRounds, readRounds, recordRound, recordRoundStart, roundLogPath, settleInterruptedRounds, unfinishedRounds,
} from '../../src/mc/repo-round-log.js';
import { resetRunId } from '../../src/mc/logger.js';

function home() {
  return mkdtempSync(join(tmpdir(), 'mc-round-log-'));
}

const NOW = new Date('2026-08-23T21:00:00.000Z');

describe('every round leaves a line', () => {
  it('a merged round, a red round and a refused lease are all lines, with stopped_at and cost', () => {
    const root = home();
    const unmeasured = { files: ['slow.test.js'], gates: ['browser'] };
    const alone = { files: [{ file: 'slow.test.js', outcome: 'passed', seconds: 31, argv: ['--test-timeout=600000'] }], gates: [{ name: 'browser', outcome: 'passed', seconds: 2 }] };
    try {
      recordRound({
        repo: '/x/memoro', pr: { number: 401 }, holder: 'pm', ok: true, merged: true,
        stopped_at: null, reason: null, duration_ms: 300_000, started_at: '2026-08-23T20:00:00.000Z',
        gate: { timings: { suite: 146_000 }, candidate: { red: [] }, unmeasured, alone },
      }, { root, now: NOW });
      recordRound({
        repo: '/x/memoro', pr: { number: 402 }, holder: 'pm', ok: false, merged: false,
        stopped_at: 'red', reason: '2 tests red: a, b', duration_ms: 280_000,
        gate: { timings: {}, candidate: { red: ['a', 'b'] } },
      }, { root, now: NOW });
      recordRound({
        repo: '/x/memoro', pr: { number: 403 }, holder: 'msr-track-1', ok: false, merged: false,
        stopped_at: 'suite-lease', reason: 'the suite right is held by pm', duration_ms: 900,
      }, { root, now: NOW });

      const { rounds, skipped } = readRounds({ root });
      assert.equal(skipped, 0);
      assert.deepEqual(rounds.map((line) => [line.prs, line.stopped_at, line.merged]), [
        [[401], null, [401]],
        [[402], 'red', []],
        [[403], 'suite-lease', []],
      ]);
      assert.deepEqual(rounds[0].unmeasured, unmeasured);
      assert.deepEqual(rounds[0].alone, alone);
      assert.equal(rounds[1].unmeasured, null);
      assert.equal(rounds[1].red, 2);
      // By NAME, not only by count: the two names that flapped 55 → 57 → 55
      // could not be pointed at afterwards, because every log carried only
      // numbers. The next one names itself.
      assert.deepEqual(rounds[1].red_names, ['a', 'b']);
      assert.equal(rounds[2].duration_ms, 900, 'the cost of a refusal is a fact too');
      const counted = countRounds(rounds);
      assert.equal(counted.rounds, 3);
      assert.equal(counted.merged_prs, 1);
      assert.deepEqual(counted.by_stop, { completed: 1, red: 1, 'suite-lease': 1 });
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('a batch round is one line carrying which landed and which did not', () => {
    const root = home();
    try {
      recordRound({
        repo: '/x/memoro', pr: { number: 401 }, holder: 'pm', ok: false, merged: false,
        batch: { prs: [401, 402, 403], merges: [{ number: 401, merged: true }, { number: 402, merged: false }] },
        stopped_at: 'merge', reason: '#402: not mergeable', duration_ms: 400_000,
        gate: { timings: { 'suite baseline': 140_000 } },
      }, { root, now: NOW });
      const { rounds } = readRounds({ root });
      assert.deepEqual(rounds[0].prs, [401, 402, 403]);
      assert.deepEqual(rounds[0].merged, [401]);
      assert.equal(rounds[0].stopped_at, 'merge');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('a round names the lanes it ran at and the load it was answered at; a line from before names neither', () => {
    const root = home();
    try {
      recordRound({
        repo: '/x/memoro', pr: { number: 404 }, ok: true, merged: true,
        gate: { timings: {}, candidate: { red: [] }, lanes: 4, load: 10.5 },
      }, { root, now: NOW });
      // A bare gate's report, as `mc test` and the nightly round record it.
      recordRound({ repo: '/x/memoro', pr: { number: 405 }, ok: true, lanes: 2, load: 3 }, { root, now: NOW });
      appendFileSync(roundLogPath(root), `${JSON.stringify({
        schema: 'mc-gate-round', version: 1, at: '2026-08-24T10:00:00.000Z',
        repo: 'memoro', mode: 'merge', prs: [400], ok: true, merged: [400], stopped_at: null,
      })}\n`);
      const { rounds } = readRounds({ root });
      assert.deepEqual(rounds.map((line) => [line.lanes, line.load]), [[4, 10.5], [2, 3], [null, null]]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('lines that will not parse are skipped and counted, never guessed at', () => {
    const root = home();
    try {
      recordRound({ repo: '/x/r', pr: { number: 1 }, ok: true, merged: true }, { root, now: NOW });
      appendFileSync(roundLogPath(root), 'not json at all\n{"schema":"something-else"}\n');
      const { rounds, skipped } = readRounds({ root });
      assert.equal(rounds.length, 1);
      assert.equal(skipped, 2);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('a log that cannot be written never fails the round it describes', () => {
    const root = home();
    try {
      writeFileSync(roundLogPath(root), '');
      // A directory where the file should be: the append will throw inside.
      rmSync(roundLogPath(root)); 
      const outcome = recordRound({ repo: '/x/r', pr: { number: 1 }, ok: true }, { root: join(root, 'no', 'such', '\0bad'), now: NOW });
      assert.equal(outcome, null);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

/**
 * The round that never reached its own end.
 *
 * The file above promises a line for every round, "merged, stopped, refused
 * the lease, cut short" — and it kept that promise for every round that
 * finished. On 2026-08-30 two merge rounds were killed from outside, the
 * first after #11082 had already landed and before #11085 was reached, and
 * neither wrote anything at all. What was left was a lease claimed at 09:48,
 * a reap at 10:01 saying pid 175 was gone, and a round log with nothing in
 * it — the meter built to answer "did the gate ever catch anything?" silent
 * about the two rounds of that day that went wrong.
 *
 * SIGKILL runs no handler, so there is no line the dying process could have
 * written. The only shape that catches it is a line written BEFORE the work
 * and a reader that notices the missing partner.
 */
describe('a round that was killed is still a fact', () => {
  it('announces itself before doing any work, carrying its pid and run', () => {
    const root = home();
    try {
      const line = recordRoundStart(
        { repo: '/x/memoro', mode: 'merge', prs: [11082, 11085], holder: 'icon-assets' },
        { root, now: NOW },
      );
      assert.equal(line.phase, 'start');
      assert.equal(line.repo, 'memoro');
      assert.deepEqual(line.prs, [11082, 11085]);
      assert.equal(line.holder, 'icon-assets');
      assert.equal(line.pid, process.pid);
      assert.match(line.run, /^run_/u);
      const { rounds } = readRounds({ root });
      assert.equal(rounds.length, 1, 'the start is on disk before anything else happens');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('a start with no end and a dead pid is a round that died', () => {
    const root = home();
    try {
      resetRunId();
      recordRoundStart({ repo: '/x/memoro', mode: 'merge', prs: [11082, 11085] }, { root, now: NOW });
      const { rounds } = readRounds({ root });
      // Nothing else was written: this is the killed round, exactly as it
      // appears on disk afterwards.
      const open = unfinishedRounds(rounds, { alive: () => false });
      assert.equal(open.length, 1);
      assert.equal(open[0].verdict, 'died');
      assert.deepEqual(open[0].prs, [11082, 11085]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('a start with no end and a live pid is a round still running — never called dead', () => {
    const root = home();
    try {
      resetRunId();
      recordRoundStart({ repo: '/x/memoro', mode: 'merge', prs: [11090] }, { root, now: NOW });
      const { rounds } = readRounds({ root });
      const open = unfinishedRounds(rounds, { alive: () => true });
      assert.equal(open[0].verdict, 'running');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('a round that ended is not open, however long it took', () => {
    const root = home();
    try {
      resetRunId();
      recordRoundStart({ repo: '/x/memoro', mode: 'merge', prs: [11090] }, { root, now: NOW });
      recordRound({ repo: '/x/memoro', pr: { number: 11090 }, ok: true, merged: true }, { root, now: NOW });
      const { rounds } = readRounds({ root });
      assert.equal(rounds.length, 2);
      assert.equal(rounds[1].phase, 'end');
      assert.deepEqual(unfinishedRounds(rounds, { alive: () => false }), []);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('lines written before the start/end pair existed are ends, not deaths', () => {
    const root = home();
    try {
      // A line from the old schema: no `phase`, no `run`, no `pid`. Reading it
      // as an unfinished round would report every historical round as dead.
      appendFileSync(roundLogPath(root), `${JSON.stringify({
        schema: 'mc-gate-round', version: 1, at: '2026-08-24T10:00:00.000Z',
        repo: 'memoro', mode: 'merge', prs: [400], ok: true, merged: [400], stopped_at: null,
      })}\n`);
      const { rounds } = readRounds({ root });
      assert.deepEqual(unfinishedRounds(rounds, { alive: () => false }), []);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('a round whose process died is settled as interrupted: an end line under its own run, once', () => {
    const root = home();
    try {
      resetRunId();
      const start = recordRoundStart({ repo: '/x/memoro', mode: 'check', prs: [] }, { root, now: NOW });
      const later = new Date(NOW.getTime() + 60_000);
      const settled = settleInterruptedRounds({ root, alive: () => false, now: later });
      assert.equal(settled.length, 1);
      assert.equal(settled[0].pid, process.pid);
      assert.match(settled[0].reason, /ended without an end record/u);
      const { rounds } = readRounds({ root });
      assert.equal(rounds.length, 2);
      assert.deepEqual([rounds[1].phase, rounds[1].stopped_at, rounds[1].ok, rounds[1].run], ['end', 'interrupted', false, start.run]);
      assert.deepEqual(unfinishedRounds(rounds, { alive: () => false }), [], 'the pair now joins');
      settleInterruptedRounds({ root, alive: () => false, now: later });
      assert.equal(readRounds({ root }).rounds.length, 2, 'settled once, not on every look');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('a round whose process lives is left running, and an old interruption leaves the page', () => {
    const root = home();
    try {
      resetRunId();
      recordRoundStart({ repo: '/x/memoro', mode: 'check', prs: [] }, { root, now: NOW });
      assert.deepEqual(settleInterruptedRounds({ root, alive: () => true, now: NOW }), []);
      assert.equal(readRounds({ root }).rounds.length, 1, 'nothing is written for a live round');
      assert.equal(settleInterruptedRounds({ root, alive: () => false, now: NOW }).length, 1);
      const tomorrow = new Date(NOW.getTime() + 25 * 60 * 60 * 1000);
      assert.deepEqual(settleInterruptedRounds({ root, alive: () => false, now: tomorrow }), []);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('readRounds serves appends incrementally and invalidates on overwrite or removal', () => {
    const root = home();
    try {
      recordRound({ repo: '/x/memoro', pr: { number: 1 }, ok: true, merged: true }, { root, now: NOW });
      assert.deepEqual(readRounds({ root }).rounds.map((r) => r.prs), [[1]]);
      // Unchanged cache hit returns a fresh array copy so callers cannot corrupt the cache.
      const hit = readRounds({ root }).rounds;
      hit.push({ prs: [999] });
      assert.deepEqual(readRounds({ root }).rounds.map((r) => r.prs), [[1]]);
      // Append-only growth reads only the new line cleanly.
      recordRound({ repo: '/x/memoro', pr: { number: 2 }, ok: true, merged: true }, { root, now: NOW });
      assert.deepEqual(readRounds({ root }).rounds.map((r) => r.prs), [[1], [2]]);
      // In-place overwrite with larger content on the same inode invalidates the cache.
      const replaced = [3, 4, 5].map((n) => JSON.stringify({
        schema: 'mc-gate-round', version: 1, phase: 'end', at: NOW.toISOString(),
        repo: 'memoro', mode: 'merge', prs: [n], ok: true, merged: [n], stopped_at: null,
      })).join('\n') + '\n';
      writeFileSync(roundLogPath(root), replaced);
      assert.deepEqual(readRounds({ root }).rounds.map((r) => r.prs), [[3], [4], [5]]);
      // Removal clears the cache.
      rmSync(roundLogPath(root));
      assert.deepEqual(readRounds({ root }), { rounds: [], skipped: 0 });
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

describe('the readers that never look at a round\'s file lists leave them out', () => {
  it('without lists a round keeps its outcome, also one appended after the first read; with lists nothing is lost', () => {
    const root = home();
    const round = (pr) => recordRound({ repo: '/x/memoro', pr: { number: pr }, ok: true, merged: true, gate: { selection: { selected: ['a.test.js'] } } }, { root, now: NOW });
    const read = (lists) => readRounds({ root, lists }).rounds.map((one) => [one.merged, one.selected]);
    try {
      round(1);
      assert.deepEqual(read(false), [[[1], undefined]]);
      round(2);
      assert.deepEqual(read(false), [[[1], undefined], [[2], undefined]]);
      assert.deepEqual(read(true), [[[1], ['a.test.js']], [[2], ['a.test.js']]]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});
