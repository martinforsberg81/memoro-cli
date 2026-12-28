/**
 * memoro-cli's production is this machine, and until now nothing read it.
 *
 * The memoro half of the helper reads five remote sources. memoro-cli has no
 * server, and for a week that was taken to mean it had nothing to collect —
 * so every failure in mc itself was found by a person noticing it. On
 * 2026-08-30 sixteen gate rounds stopped on a held lease in one day and that
 * was a feeling rather than a number.
 *
 * What is asserted here is the thing that makes the count trustworthy: a
 * fingerprint is a *signature*, not a line. Two rounds that both stopped on
 * `lease` must be one fingerprint seen twice, or the digest can never say
 * "sixteen" and the delta against yesterday means nothing.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import { cliFailing, cliRows, fingerprintOf, renderCliSections, signature, RUNNER_SILENT_HOURS } from '../../src/mc/helper-cli-collect.js';
import { setLogPath } from '../../src/mc/logger.js';

const NOW = new Date('2026-08-30T12:00:00Z');
const SINCE = new Date('2026-08-29T12:00:00Z');

function ground() {
  const root = mkdtempSync(join(tmpdir(), 'mc-cli-collect-'));
  mkdirSync(join(root, 'repo-leases'), { recursive: true });
  mkdirSync(join(root, 'logs'), { recursive: true });
  const work = mkdtempSync(join(tmpdir(), 'mc-cli-work-'));
  mkdirSync(join(work, 'runner', 'log'), { recursive: true });
  setLogPath(join(root, 'logs', 'mc.log'));
  return { root, work, cleanup: () => { setLogPath(null); rmSync(root, { recursive: true, force: true }); rmSync(work, { recursive: true, force: true }); } };
}

const events = (g, lines) => writeFileSync(join(g.root, 'logs', 'mc.log'), `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`);
const rounds = (g, lines) => writeFileSync(join(g.root, 'gate-rounds.jsonl'), `${lines.map((l) => JSON.stringify({ schema: 'mc-gate-round', version: 1, ...l })).join('\n')}\n`);
const leases = (g, lines) => writeFileSync(join(g.root, 'repo-leases', 'leases.log'), `${lines.join('\n')}\n`);
const runs = (g, rows) => writeFileSync(join(g.work, 'runner', 'log', 'runs.tsv'),
  `ts\tname\tkind\texit\tseconds\tpr\tturns\tinput\toutput\tcache_read\tcache_write\tsession\tnote\n${rows.join('\n')}\n`);

const collect = (g) => cliRows({ root: g.root, work: g.work, since: SINCE, now: NOW });

describe('a fingerprint is a signature, not a line', () => {
  it('two rounds that stopped the same way are one fingerprint seen twice', () => {
    const g = ground();
    try {
      rounds(g, [
        { phase: 'end', at: '2026-08-30T09:00:00Z', repo: 'memoro', prs: [11082], stopped_at: 'lease', reason: 'held by icon-assets' },
        { phase: 'end', at: '2026-08-30T10:00:00Z', repo: 'memoro', prs: [11137], stopped_at: 'lease', reason: 'held by week-focus' },
      ]);
      const out = collect(g);
      assert.equal(out.rows.length, 1, 'the pull request numbers and the holder are not part of the signature');
      assert.equal(out.rows[0].count, 2);
      assert.equal(out.rows[0].lastSeen, '2026-08-30T10:00:00Z');
    } finally { g.cleanup(); }
  });

  it('numbers and hashes are stripped, so a defect does not look like N defects', () => {
    assert.equal(signature('x', 'merged #11082 as 7dcbf96'), signature('x', 'merged #11137 as a1b2c3d'));
    assert.notEqual(signature('x', 'stopped at lease'), signature('x', 'stopped at drift'));
    // A name keeps its digits: two projects are two stories.
    assert.notEqual(signature('x', 'step', { name: 'sql-w1-universe-closure' }), signature('x', 'step', { name: 'sql-w10-product-domains-closure' }));
    // Stable across days: the delta against yesterday depends on it.
    assert.equal(fingerprintOf(signature('round stopped', 'memoro at lease')),
      fingerprintOf(signature('round stopped', 'memoro at lease')));
  });

  it('a different stop is a different fingerprint', () => {
    const g = ground();
    try {
      rounds(g, [
        { phase: 'end', at: '2026-08-30T09:00:00Z', repo: 'memoro', stopped_at: 'lease' },
        { phase: 'end', at: '2026-08-30T09:30:00Z', repo: 'memoro', stopped_at: 'drift' },
      ]);
      assert.equal(collect(g).rows.length, 2);
    } finally { g.cleanup(); }
  });
});

describe('the four sources', () => {
  it('counts invocations that threw, invocations that exited nonzero, and rounds killed by a signal', () => {
    const g = ground();
    try {
      events(g, [
        { at: '2026-08-30T09:00:00Z', run: 'a', event: 'mc.end', verb: 'merge', exit_code: 1, threw: false },
        { at: '2026-08-30T09:05:00Z', run: 'b', event: 'mc.end', verb: 'merge', exit_code: 1, threw: false },
        { at: '2026-08-30T09:10:00Z', run: 'c', event: 'mc.end', verb: 'plan', exit_code: 1, threw: true, error: 'boom' },
        { at: '2026-08-30T09:20:00Z', run: 'd', event: 'gate.killed', repo: 'memoro', signal: 'SIGTERM' },
        { at: '2026-08-30T09:30:00Z', run: 'e', event: 'mc.end', verb: 'brief', exit_code: 0, threw: false },
      ]);
      const out = collect(g);
      const by = Object.fromEntries(out.rows.map((r) => [r.message, r.count]));
      assert.equal(by['mc failed: merge exited N'], 2);
      assert.ok('mc threw: plan — boom' in by);
      assert.ok('round killed: memoro by SIGTERM' in by);
      assert.equal(out.rows.some((r) => /brief/u.test(r.message)), false, 'a clean exit is not a finding');
    } finally { g.cleanup(); }
  });

  it('counts reaped leases — a holder that went away without giving it back', () => {
    const g = ground();
    try {
      leases(g, [
        '2026-08-30T09:00:00Z  claim    /Users/m/memoro  holder=icon-assets  errand="merge round"  pid=175',
        '2026-08-30T10:01:45.193Z  reap     /Users/m/memoro  by=icon-assets  was=icon-assets  pid=175 gone  after=803s  errand="merge round"',
      ]);
      const out = collect(g);
      assert.equal(out.reaps.length, 1);
      assert.ok(out.rows.some((r) => /lease reaped/u.test(r.message)));
      assert.equal(out.rows.some((r) => /claim/u.test(r.message)), false, 'an ordinary claim is not a finding');
    } finally { g.cleanup(); }
  });

  it('counts runner steps that did not succeed, and always names the exit code', () => {
    const g = ground();
    try {
      runs(g, [
        '2026-08-30T09:00:00Z\talpha\tstep\t0\t100\t7\t3\t-\t-\t-\t-\t-\tsuccess,merged',
        '2026-08-30T09:30:00Z\tbeta\tstep\t1\t100\t-\t3\t-\t-\t-\t-\t-\tno-json',
        // The row that made this rule: the session said success and the
        // process exited 1. Rendering only the note hides it completely.
        '2026-08-30T10:00:00Z\tgamma\tstep\t1\t100\t-\t3\t-\t-\t-\t-\t-\tsuccess',
      ]);
      const out = collect(g);
      const messages = out.rows.map((r) => r.message);
      assert.equal(messages.some((m) => /alpha/u.test(m)), false, 'a merged step is not a finding');
      assert.ok(messages.some((m) => /beta.*no-json.*exit N/u.test(m)));
      assert.ok(messages.some((m) => /gamma.*success.*exit N/u.test(m)), 'success with a nonzero exit must be visible');
    } finally { g.cleanup(); }
  });

  it('a successful step the runner grace-killed is not a finding', () => {
    const g = ground();
    try {
      runs(g, [
        // `streamSession` SIGTERMs a session that lingers `resultGraceMs`
        // after answering, so a step that landed itself is written with 143:
        // 12 of 16 step rows on 2026-10-03.
        '2026-08-30T09:00:00Z\tdelta\tstep\t143\t100\t7\t3\t-\t-\t-\t-\t-\tsuccess,merged',
        '2026-08-30T09:30:00Z\tepsilon\tstep\t143\t100\t-\t3\t-\t-\t-\t-\t-\tstalled,failed',
      ]);
      const messages = collect(g).rows.map((r) => r.message);
      assert.equal(messages.some((m) => /delta/u.test(m)), false, 'a lingered success is still a success');
      assert.ok(messages.some((m) => /epsilon.*stalled,failed.*exit N/u.test(m)), '143 on a failed step is still a finding');
    } finally { g.cleanup(); }
  });

  it('a merge that landed and a mend that pushed are not findings', () => {
    const g = ground();
    try {
      runs(g, [
        // `merger.js` writes `merged`, and the mend wrote `pushed` until 2026-11-02, for a landing:
        // 563 and 52 such rows in one day, every one exit 0, all bumped before this.
        '2026-08-30T09:00:00Z\tzeta\tmerge\t0\t100\t7\t-\t-\t-\t-\t-\t-\tmerged',
        '2026-08-30T09:10:00Z\teta\tmend\t0\t100\t7\t-\t-\t-\t-\t-\t-\tpushed',
        // The same notes with a nonzero exit are still findings.
        '2026-08-30T09:20:00Z\ttheta\tmerge\t1\t100\t7\t-\t-\t-\t-\t-\t-\tred,red',
        '2026-08-30T09:30:00Z\tiota\tmerge\t1\t100\t7\t-\t-\t-\t-\t-\t-\tmerged',
        '2026-08-30T09:40:00Z\tkappa\tmend\t1\t100\t7\t-\t-\t-\t-\t-\t-\tnothing',
      ]);
      const messages = collect(g).rows.map((r) => r.message);
      assert.equal(messages.some((m) => /zeta/u.test(m)), false, 'a landed merge is not a finding');
      assert.equal(messages.some((m) => /\beta\b/u.test(m)), false, 'a pushed mend is not a finding');
      assert.ok(messages.some((m) => /theta.*red,red.*exit N/u.test(m)));
      assert.ok(messages.some((m) => /iota.*merged.*exit N/u.test(m)), 'merged with a nonzero exit is still a finding');
      assert.ok(messages.some((m) => /kappa.*nothing.*exit N/u.test(m)));
    } finally { g.cleanup(); }
  });

  it('only failed source authoring runs count toward the fingerprint', () => {
    const g = ground();
    try {
      const succeeded = '2026-08-30T10:00:00Z\topen-sources\topen-sources\t0\t100\t-\t3\t-\t-\t-\t-\t-\tsource authoring';
      const failed = '2026-08-30T09:00:00Z\topen-sources\topen-sources\t1\t100\t-\t3\t-\t-\t-\t-\t-\tsource authoring';
      runs(g, [succeeded]);
      assert.deepEqual(collect(g).rows, []);
      runs(g, [failed, succeeded]);
      assert.deepEqual(collect(g).rows.map(({ message, count, lastSeen }) => ({ message, count, lastSeen })), [
        { message: 'runner step: open-sources open-sources — source authoring (exit N)', count: 1, lastSeen: '2026-08-30T09:00:00Z' },
      ]);
    } finally { g.cleanup(); }
  });

  it('source authoring needs the exact kind, whole note and exit 0 to be normal', () => {
    const g = ground();
    try {
      runs(g, [
        '2026-08-30T09:00:00Z\topen-sources\tstep\t0\t100\t-\t3\t-\t-\t-\t-\t-\tsource authoring',
        '2026-08-30T09:10:00Z\topen-sources\topen-sources\t0\t100\t-\t3\t-\t-\t-\t-\t-\tsource authoring failed',
        '2026-08-30T09:20:00Z\topen-sources\topen-sources\t143\t100\t-\t3\t-\t-\t-\t-\t-\tsource authoring',
      ]);
      assert.deepEqual(collect(g).rows.map(({ message, count }) => ({ message, count })), [
        { message: 'runner step: step open-sources — source authoring (exit N)', count: 1 },
        { message: 'runner step: open-sources open-sources — source authoring failed (exit N)', count: 1 },
        { message: 'runner step: open-sources open-sources — source authoring (exit N)', count: 1 },
      ]);
    } finally { g.cleanup(); }
  });

  it('the six completed legal steps are normal irrespective of the case name', () => {
    const g = ground();
    try {
      const steps = ['reading', 'check', 'help', 'review', 'translation', 'relocate'];
      for (const name of ['legal:privacy', 'legal:terms']) {
        runs(g, steps.map((step) => ['2026-08-30T09:00:00Z', name, 'legal', 0, 100, '-', 3, '-', '-', '-', '-', '-', step].join('\t')));
        assert.deepEqual(collect(g).rows, [], name);
      }
    } finally { g.cleanup(); }
  });

  it('legal failures stay findings even when their note would be normal for another kind', () => {
    const g = ground();
    try {
      const cases = [
        [3, 'check'],
        [143, 'review'],
        [0, 'the review reading: the answer is not one JSON object'],
        [143, 'the review reading did not finish (success, exit 143)'],
        [0, 'the review reading: unexpected success'],
        [0, 'merged'],
        [0, 'pushed'],
        [0, 'draft'],
        [0, 'coverage'],
        [0, 'reading failed'],
        [0, 'source authoring'],
      ];
      for (const [exit, note] of cases) {
        runs(g, [['2026-08-30T09:00:00Z', 'legal:privacy', 'legal', exit, 100, '-', 3, '-', '-', '-', '-', '-', note].join('\t')]);
        assert.deepEqual(collect(g).rows.map(({ message, count }) => ({ message, count })), [
          { message: `runner step: legal legal:privacy — ${note.replace(/\d+/gu, 'N')} (exit N)`, count: 1 },
        ], `${exit}: ${note}`);
      }
      runs(g, ['2026-08-30T09:00:00Z\tlegal:privacy\tstep\t0\t100\t-\t3\t-\t-\t-\t-\t-\treading']);
      assert.deepEqual(collect(g).rows.map(({ message, count }) => ({ message, count })), [
        { message: 'runner step: step legal:privacy — reading (exit N)', count: 1 },
      ]);
    } finally { g.cleanup(); }
  });

  it('an ask reading that gave an answer is normal only with exit 0', () => {
    const g = ground();
    try {
      const row = (exit, note) => ['2026-08-30T09:00:00Z', 'ask:p/g', 'ask-reader', exit, 100, '-', 3, '-', '-', '-', '-', '-', note].join('\t');
      const found = () => collect(g).rows.map(({ message, count }) => ({ message, count }));
      const finding = (note) => ({ message: `runner step: ask-reader ask:p/g — ${note.replace(/\d+/gu, 'N')} (exit N)`, count: 1 });
      const cases = [
        ...['continue', 'defect', 'text'].flatMap((note) => [[0, note, []], [1, note, [finding(note)]]]),
        [0, 'the reader ended without a verdict (exit 0)', [finding('the reader ended without a verdict (exit 0)')]],
      ];
      for (const [exit, note, expected] of cases) {
        runs(g, [row(exit, note)]);
        assert.deepEqual(found(), expected, `${exit}: ${note}`);
      }
    } finally { g.cleanup(); }
  });

  it('a source that will not read is a note, never an empty digest', () => {
    const g = ground();
    try {
      // No runs.tsv at all; the other three still answer.
      rounds(g, [{ phase: 'end', at: '2026-08-30T09:00:00Z', repo: 'memoro', stopped_at: 'lease' }]);
      const out = collect(g);
      assert.equal(out.rows.length, 1, 'the readable sources still counted');
      assert.equal(out.notes.length, 1);
      assert.match(out.notes[0], /^runs\.tsv:/u);
    } finally { g.cleanup(); }
  });

  it('nothing outside the window is counted', () => {
    const g = ground();
    try {
      rounds(g, [
        { phase: 'end', at: '2026-08-27T09:00:00Z', repo: 'memoro', stopped_at: 'lease' },
        { phase: 'end', at: '2026-08-30T09:00:00Z', repo: 'memoro', stopped_at: 'drift' },
      ]);
      const out = collect(g);
      assert.deepEqual(out.rows.map((r) => r.message), ['round stopped: memoro at drift']);
    } finally { g.cleanup(); }
  });
});

describe('conditions failing now, not counts of things that went wrong', () => {
  // `reaped` is read from the lease log, never handed in. The version of these
  // tests that injected it — `out.open.map((r) => ({ ...r, reaped: false }))`
  // — asserted the renderer's arithmetic over a field production never
  // computed, and passed for a week while `gate-round-lease-held` was a
  // synonym for `gate-round-died`. So the fixture below is the lease log, and
  // the only thing under test is what mc reads out of it.
  const DIED = { phase: 'start', at: '2026-08-30T09:48:22Z', repo: 'memoro', prs: [11082, 11085], pid: 999_999, run: 'r' };
  const CLAIM = '2026-08-30T09:48:22.097Z  claim    /Users/m/memoro  holder=icon-assets  errand="merge round"  pid=999999';
  const REAP = '2026-08-30T09:50:26.412Z  reap     /Users/m/memoro  by=week-focus  was=icon-assets  pid=999999 gone  after=124s  errand="merge round"';

  it('a round that died with its lease never reaped is the one that blocks the next round', () => {
    const g = ground();
    try {
      rounds(g, [DIED]);
      leases(g, [CLAIM]);
      const out = collect(g);
      assert.equal(out.open.length, 1);
      assert.equal(out.open[0].verdict, 'died');
      assert.equal(out.open[0].reaped, false, 'no reap line for that pid — the lease really is still held');
      const failing = cliFailing({ open: out.open, lastRun: '2026-08-30T11:00:00Z', now: NOW });
      assert.ok(failing.includes('gate-round-lease-held (1)'));
      assert.ok(failing.includes('gate-round-died (1)'));
    } finally { g.cleanup(); }
  });

  it('a died round whose lease was taken back is reported, but not as still held', () => {
    const g = ground();
    try {
      // The 2026-09-01 digest's two rounds, in miniature: they died, and the
      // machine's own reaper had the lease back inside two minutes. Died was
      // true of both; still held was true of neither.
      rounds(g, [DIED]);
      leases(g, [CLAIM, REAP]);
      const out = collect(g);
      assert.equal(out.open.length, 1);
      assert.equal(out.open[0].reaped, true, 'the reap line names that pid');
      const failing = cliFailing({ open: out.open, lastRun: '2026-08-30T11:00:00Z', now: NOW });
      assert.ok(failing.includes('gate-round-died (1)'));
      assert.equal(failing.some((f) => f.startsWith('gate-round-lease-held')), false,
        'a lease the reaper already took back is not a condition failing now');
    } finally { g.cleanup(); }
  });

  it('a reap for some other pid is not this round\'s reap', () => {
    const g = ground();
    try {
      rounds(g, [DIED]);
      leases(g, [CLAIM, REAP.replace(/pid=999999/u, 'pid=424242')]);
      const out = collect(g);
      assert.equal(out.open[0].reaped, false);
      assert.ok(cliFailing({ open: out.open, lastRun: '2026-08-30T11:00:00Z', now: NOW })
        .includes('gate-round-lease-held (1)'));
    } finally { g.cleanup(); }
  });

  it('the round that was reaped renders as reaped', () => {
    const g = ground();
    try {
      rounds(g, [DIED]);
      leases(g, [CLAIM, REAP]);
      const text = renderCliSections({ cli: collect(g), threshold: 3 }).join('\n');
      assert.match(text, /lease since reaped/u);
      assert.equal(/its lease was never reaped/u.test(text), false);
    } finally { g.cleanup(); }
  });

  it('a runner that has been silent too long is itself a failing condition', () => {
    const quiet = new Date(NOW.getTime() - (RUNNER_SILENT_HOURS + 1) * 3_600_000).toISOString();
    assert.ok(cliFailing({ lastRun: quiet, now: NOW }).some((f) => /^runner-silent-/u.test(f)));
    assert.equal(cliFailing({ lastRun: '2026-08-30T11:30:00Z', now: NOW }).length, 0);
  });

  it('an unreadable runner log is said, not treated as a quiet day', () => {
    assert.deepEqual(cliFailing({ lastRun: null, now: NOW }), ['runner-log-unreadable']);
  });
});
