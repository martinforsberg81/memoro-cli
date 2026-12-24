/**
 * The container runtime and its leases, against a fake machine.
 *
 * No runtime is started and none has to exist: `orbctl` and `docker` answer
 * from a table, the clock moves only when `sleep` is called, and a lease is a
 * file in a temporary directory.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import {
  currentContext, ensure, inventory, leasesDir, liveLeases, needsDocker, PRUNE_TIMEOUT_MS, readState, release, releasePid, runtimeOf,
  sweepDocker, takeLease, tidyDocker, TIDY_KEEP_FILTER, writeState,
} from '../../src/mc/docker.js';
import { fakeIo, INFO } from './_helpers/docker-io.js';
import { dockerStep } from '../../src/mc/disk-admission.js';
import { createDiskPressure } from '../../src/mc/disk-pressure.js';

function withRoot(body) {
  const root = mkdtempSync(join(tmpdir(), 'mc-docker-'));
  return Promise.resolve()
    .then(() => body(root))
    .finally(() => rmSync(root, { recursive: true, force: true }));
}

function leaseFiles(root) {
  return existsSync(leasesDir(root)) ? readdirSync(leasesDir(root)) : [];
}

async function startsStopped(root) {
  const fake = fakeIo({
    live: [5000],
    answers: {
      'orbctl status': { status: 0, stdout: 'Stopped\n' },
      'orbctl start': { status: 0 },
      [INFO]: [
        { status: 1, stderr: 'Cannot connect to the Docker daemon\n' },
        { status: 1, stderr: 'Cannot connect to the Docker daemon\n' },
        { status: 0, stdout: '28.0.1\n' },
      ],
    },
  });
  const result = await ensure({ pid: 5000, run: 'merge #7', repo: 'memoro', root, env: {}, io: fake.io });
  return { ...fake, result };
}

const EMPTY = { status: 0, stdout: '' };

/** An OrbStack that is up and holds nothing, with `orbctl stop` answering. */
function idleUp({ live = [], ps = EMPTY } = {}) {
  return fakeIo({
    live,
    answers: {
      'orbctl status': { status: 0, stdout: 'Running\n' },
      'docker system df --format {{json .}}': EMPTY,
      'docker ps -a --format {{json .}}': ps,
      'docker volume ls --format {{json .}}': EMPTY,
      'docker rm --force --volumes c1': { status: 0 },
      'orbctl stop': { status: 0 },
    },
  });
}

function argvs(calls) {
  return calls.map((call) => call.argv.join(' '));
}

async function neverAnswers(root) {
  const fake = fakeIo({
    live: [5000],
    answers: {
      'orbctl status': { status: 0, stdout: 'Running\n' },
      [INFO]: { status: 1, stderr: 'Cannot connect\n' },
    },
  });
  const result = await ensure({ pid: 5000, timeoutMs: 3000, root, env: {}, io: fake.io });
  return { ...fake, result };
}

describe('docker.js', () => {
  it('runtimeOf asks orbctl for an OrbStack context and runs no docker command', async () => {
    const { io, calls } = fakeIo({ answers: { 'orbctl status': { status: 0, stdout: 'Stopped\n' } } });
    const rt = await runtimeOf({ env: {}, io });
    assert.equal(rt.kind, 'orbstack');
    assert.equal(rt.context, 'orbstack');
    assert.equal(rt.up, false);
    assert.ok(!rt.reason);
    assert.deepEqual(calls.map((call) => call.argv.join(' ')), ['orbctl status']);
    assert.ok(calls.every((call) => call.argv[0] !== 'docker'));
  });

  it('ensure starts a stopped OrbStack, waits for docker info, and takes a lease', () => withRoot(async (root) => {
    const { result, calls } = await startsStopped(root);
    assert.equal(result.ok, true);
    assert.equal(result.started, true);
    assert.equal(result.server, '28.0.1');
    const files = leaseFiles(root);
    assert.equal(files.length, 1);
    const lease = JSON.parse(readFileSync(join(leasesDir(root), files[0]), 'utf8'));
    assert.equal(lease.pid, 5000);
    assert.equal(lease.run, 'merge #7');
    assert.equal(lease.repo, 'memoro');
    assert.equal(result.lease, join(leasesDir(root), files[0]));
    assert.equal(readState({ root }).started_by_mc, true);
    assert.deepEqual(readState({ root }).leases.map((l) => l.pid), [5000]);
    assert.deepEqual(calls.map((call) => call.argv.join(' ')), ['orbctl status', 'orbctl start', INFO, INFO, INFO]);
  }));

  it('ensure on a running runtime starts nothing', () => withRoot(async (root) => {
    const { io, calls } = fakeIo({
      live: [5000],
      answers: { 'orbctl status': { status: 0, stdout: 'Running\n' }, [INFO]: { status: 0, stdout: '28.0.1\n' } },
    });
    const result = await ensure({ pid: 5000, root, env: {}, io });
    assert.equal(result.ok, true);
    assert.equal(result.started, false);
    assert.ok(calls.every((call) => call.argv.join(' ') !== 'orbctl start'));
    assert.equal('started_by_mc' in readState({ root }), false);
  }));

  it('ensure gives up after its timeout and takes no lease', () => withRoot(async (root) => {
    const { result, logged } = await neverAnswers(root);
    assert.equal(result.ok, false);
    assert.match(result.reason, /docker info did not answer within 3 s: Cannot connect/u);
    assert.equal(result.lease, null);
    assert.deepEqual(leaseFiles(root), []);
    assert.ok(logged.some((entry) => entry.event === 'docker-ensure-failed'));
  }));

  it('a context mc cannot start is unavailable with the reason', () => withRoot(async (root) => {
    const { io, calls } = fakeIo({ context: 'colima', answers: { [INFO]: { status: 1, stderr: 'no daemon\n' } } });
    const result = await ensure({ pid: 5000, root, env: {}, io });
    assert.equal(result.ok, false);
    assert.match(result.reason, /context colima is not one mc can start/u);
    assert.ok(calls.every((call) => call.argv[0] !== 'orbctl'));
    assert.deepEqual(leaseFiles(root), []);
  }));

  it('docker not installed', () => withRoot(async (root) => {
    const error = Object.assign(new Error('spawn docker ENOENT'), { code: 'ENOENT' });
    const { io } = fakeIo({ context: 'default', answers: { [INFO]: { status: null, error } } });
    const result = await ensure({ pid: 5000, root, env: {}, io });
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'docker is not installed');
  }));

  it('a lease whose pid is dead is removed by the next reader and counts as a release', () => withRoot(async (root) => {
    const { io, logged } = fakeIo({ live: [5000] });
    takeLease({ pid: 5000, root, io });
    const dead = takeLease({ pid: 41100, root, io });
    const { leases, swept } = liveLeases({ root, io });
    assert.deepEqual(leases.map((lease) => lease.pid), [5000]);
    assert.deepEqual(swept, [{ pid: 41100, run: null, repo: null }]);
    assert.equal(existsSync(dead.path), false);
    assert.equal(readState({ root }).last_release_at, '2026-10-18T12:00:00.000Z');
    assert.ok(logged.some((entry) => entry.event === 'docker-lease-gone' && entry.pid === 41100));
  }));

  it('release removes only its own file and stamps the release; releasePid releases every lease of a pid', () => withRoot(async (root) => {
    const { io } = fakeIo({ live: [5000, 6000] });
    const first = takeLease({ pid: 5000, root, io });
    takeLease({ pid: 5000, root, io });
    const other = takeLease({ pid: 6000, root, io });
    assert.equal(release(first.path, { root, io }), true);
    assert.equal(release(first.path, { root, io }), false);
    assert.equal(readState({ root }).last_release_at, '2026-10-18T12:00:00.000Z');
    assert.equal(releasePid(5000, { root, io }), 1);
    assert.equal(existsSync(other.path), true);
    assert.deepEqual(liveLeases({ root, io }).leases.map((lease) => lease.pid), [6000]);
  }));

  it('takeLease refuses a pid that is not a positive integer', () => withRoot(async (root) => {
    const { io } = fakeIo();
    for (const pid of [0, -1, 1.5, '5000', undefined]) assert.throws(() => takeLease({ pid, root, io }), TypeError);
  }));

  it('needsDocker reads the selector entry', () => {
    assert.equal(needsDocker({ needs: ['docker'] }), true);
    assert.equal(needsDocker({}), false);
    assert.equal(needsDocker({ needs: 'docker' }), false);
    assert.equal(needsDocker({ needs: ['postgres'] }), false);
    assert.equal(needsDocker(null), false);
  });

  it('every machine call carries a timeout', () => withRoot(async (root) => {
    const calls = [...(await startsStopped(root)).calls, ...(await neverAnswers(root)).calls];
    assert.ok(calls.length > 0);
    for (const call of calls) assert.ok(Number.isFinite(call.timeoutMs), `${call.argv.join(' ')} has no timeout`);
  }));

  it('currentContext reads the environment before the file', () => {
    const { io } = fakeIo({ context: 'orbstack' });
    assert.equal(currentContext({ env: { DOCKER_CONTEXT: 'x' }, io }), 'x');
    assert.equal(currentContext({ env: { DOCKER_HOST: 'unix:///s' }, io }), 'DOCKER_HOST');
    assert.equal(currentContext({ env: {}, io }), 'orbstack');
    const broken = { ...io, readFile: () => { throw new Error('EACCES'); } };
    assert.equal(currentContext({ env: {}, io: broken }), 'default');
    assert.equal(currentContext({ env: {}, io: { ...io, readFile: () => '{not json' } }), 'default');
  });

  it('inventory reads holders from labels and records what failed', async () => {
    const { io } = fakeIo({
      answers: {
        'docker system df --format {{json .}}': { status: 0, stdout: '{"Type":"Images","TotalCount":"1","Size":"1GB"}\n' },
        'docker ps -a --format {{json .}}': { status: 0, stdout: '{"ID":"a","Names":"a","State":"exited","Labels":"mc.holder=41100"}\n' },
        'docker volume ls --format {{json .}}': { status: null, error: Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' }) },
      },
    });
    const inv = await inventory({ io });
    assert.deepEqual(inv.containers, [{ id: 'a', name: 'a', state: 'exited', holder: 41100 }]);
    assert.deepEqual(inv.volumes, []);
    assert.equal(inv.df.images.count, 1);
    assert.equal(inv.errors.length, 1);
    assert.match(inv.errors[0], /docker volume ls: ETIMEDOUT/u);
  });

  it('with OrbStack down the sweep runs no docker command and sweeps dead leases', () => withRoot(async (root) => {
    const { io, calls } = fakeIo({ answers: { 'orbctl status': { status: 0, stdout: 'Stopped\n' } } });
    takeLease({ pid: 41100, root, io });
    const result = await sweepDocker({ root, env: {}, io, servers: () => [] });
    assert.equal(result.up, false);
    assert.equal(result.stopped, false);
    assert.equal(result.line, 'docker: swept 1 lease(s) whose pid is gone');
    assert.ok(calls.every((call) => call.argv[0] !== 'docker'));
    assert.equal(readState({ root }).started_by_mc, false);
  }));

  it('an OrbStack mc started, idle past the grace, is stopped', () => withRoot(async (root) => {
    writeState({ started_by_mc: true, last_release_at: '2026-10-18T11:49:00.000Z' }, { root });
    const { io, calls, logged } = idleUp();
    const result = await sweepDocker({ root, env: {}, io, servers: () => [] });
    assert.equal(result.stopped, true);
    assert.ok(argvs(calls).includes('orbctl stop'));
    assert.match(result.line, /docker: idle 11 min with no lease, no dev server and no unlabelled container running — orbctl stop/u);
    assert.equal(readState({ root }).started_by_mc, false);
    assert.ok(logged.some((entry) => entry.event === 'docker-idle-stop' && entry.idle_ms === 11 * 60_000));
    for (const call of calls) assert.ok(Number.isFinite(call.timeoutMs), `${call.argv.join(' ')} has no timeout`);
  }));

  it('inside the grace it is not stopped and the state says when', () => withRoot(async (root) => {
    writeState({ started_by_mc: true, last_release_at: '2026-10-18T11:55:00.000Z' }, { root });
    const { io, calls } = idleUp();
    const result = await sweepDocker({ root, env: {}, io, servers: () => [] });
    assert.equal(result.stopped, false);
    assert.equal(result.line, null);
    assert.ok(!argvs(calls).includes('orbctl stop'));
    assert.equal(readState({ root }).idle_stop, '2026-10-18T12:05:00.000Z');
  }));

  it('a live dev server holds it up', () => withRoot(async (root) => {
    writeState({ started_by_mc: true, last_release_at: '2026-10-18T11:49:00.000Z' }, { root });
    const { io, calls } = idleUp();
    const result = await sweepDocker({ root, env: {}, io, servers: () => [{ instance_id: 'memoro-app', live: true }] });
    assert.equal(result.stopped, false);
    assert.ok(!argvs(calls).includes('orbctl stop'));
    assert.equal(readState({ root }).idle_stop, null);
  }));

  it('a running unlabelled container holds it up', () => withRoot(async (root) => {
    writeState({ started_by_mc: true, last_release_at: '2026-10-18T11:49:00.000Z' }, { root });
    const ps = { status: 0, stdout: '{"ID":"c1","Names":"workerd-x","State":"running","Labels":""}\n' };
    const { io, calls } = idleUp({ ps });
    const result = await sweepDocker({ root, env: {}, io, servers: () => [] });
    assert.equal(result.stopped, false);
    assert.ok(!argvs(calls).includes('orbctl stop'));
    assert.ok(calls.every((call) => !call.argv.includes('rm')));
    assert.equal(readState({ root }).inventory.unlabelled.running, 1);
  }));

  it('a runtime mc did not start is never stopped', () => withRoot(async (root) => {
    writeState({ started_by_mc: false, last_release_at: '2026-10-18T11:49:00.000Z' }, { root });
    const { io, calls } = idleUp();
    const result = await sweepDocker({ root, env: {}, io, servers: () => [] });
    assert.equal(result.stopped, false);
    assert.ok(!argvs(calls).includes('orbctl stop'));
  }));

  it('a live lease holds it up', () => withRoot(async (root) => {
    writeState({ started_by_mc: true, last_release_at: '2026-10-18T11:49:00.000Z' }, { root });
    const { io, calls } = idleUp({ live: [5000] });
    takeLease({ pid: 5000, root, io });
    const result = await sweepDocker({ root, env: {}, io, servers: () => [] });
    assert.equal(result.stopped, false);
    assert.ok(!argvs(calls).includes('orbctl stop'));
    assert.deepEqual(readState({ root }).leases.map((lease) => lease.pid), [5000]);
  }));

  it('labelled leftovers of a dead holder are removed in the sweep', () => withRoot(async (root) => {
    const ps = { status: 0, stdout: '{"ID":"c1","Names":"pg-ref","State":"exited","Labels":"mc.holder=41100,mc.run=merge"}\n' };
    const { io, calls } = idleUp({ ps });
    const result = await sweepDocker({ root, env: {}, io, servers: () => [] });
    assert.ok(argvs(calls).includes('docker rm --force --volumes c1'));
    assert.match(result.line, /removed 1 container\(s\) and 0 volume\(s\)/u);
    assert.equal(result.stopped, false);
  }));

  it('an orbctl stop that fails is said', () => withRoot(async (root) => {
    writeState({ started_by_mc: true, last_release_at: '2026-10-18T11:49:00.000Z' }, { root });
    const { io } = idleUp();
    const failing = { ...io, run: async (tool, args, opts) => (tool === 'orbctl' && args[0] === 'stop' ? { status: 1, stderr: 'vm busy\n' } : io.run(tool, args, opts)) };
    const result = await sweepDocker({ root, env: {}, io: failing, servers: () => [] });
    assert.equal(result.stopped, false);
    assert.equal(result.line, 'docker: orbctl stop failed — vm busy');
    assert.equal(readState({ root }).started_by_mc, true);
  }));
});

describe('tidyDocker — mc tidy\'s images', () => {
  const IMAGES = `docker image prune --all --force --filter ${TIDY_KEEP_FILTER}`;
  const DF = 'docker system df --format {{json .}}';
  const running = { 'orbctl status': { status: 0, stdout: 'Running\n' } };

  it('a dry run prunes nothing and reports what df calls reclaimable', () => withRoot(async (root) => {
    const { io, calls } = fakeIo({
      answers: {
        ...running,
        [DF]: { status: 0, stdout: '{"Type":"Images","TotalCount":"21","Reclaimable":"15.2GB (89%)"}\n{"Type":"Build Cache","Reclaimable":"3.1GB"}\n' },
      },
    });
    const answer = await tidyDocker({ root, io });
    assert.deepEqual(answer.reclaimable, { images: '15.2GB (89%)' });
    assert.deepEqual(answer.pruned, []);
    assert.ok(calls.every((call) => !call.argv.includes('prune')));
  }));

  it('an apply prunes images unused for three days, says what it reclaimed, and never the build cache', () => withRoot(async (root) => {
    const { io, calls, logged } = fakeIo({
      answers: {
        ...running,
        [IMAGES]: { status: 0, stdout: 'Deleted Images:\nuntagged: x\n\nTotal reclaimed space: 12.4GB\n' },
      },
    });
    const answer = await tidyDocker({ apply: true, root, io });
    assert.equal(TIDY_KEEP_FILTER, 'until=72h');
    assert.deepEqual(answer.pruned, [
      { what: 'images', ok: true, reclaimed: '12.4GB', detail: null },
    ]);
    assert.deepEqual(calls.slice(1).map((call) => call.argv.join(' ')), [IMAGES]);
    assert.ok(calls.every((call) => call.argv[0] !== 'builder'), 'the build cache is never pruned');
    assert.ok(calls.slice(1).every((call) => call.timeoutMs === PRUNE_TIMEOUT_MS));
    assert.equal(logged.at(-1).event, 'docker-tidy');
  }));

  it('a prune that fails is a line', () => withRoot(async (root) => {
    const { io } = fakeIo({
      answers: { ...running, [IMAGES]: { status: 1, stderr: 'a prune operation is already running\n' } },
    });
    const answer = await tidyDocker({ apply: true, root, io });
    assert.deepEqual(answer.pruned.map((item) => [item.what, item.ok, item.detail]), [
      ['images', false, 'a prune operation is already running'],
    ]);
  }));

  it('a stopped OrbStack is asked only orbctl status — apply or not, unless start is given', () => withRoot(async (root) => {
    for (const apply of [false, true]) {
      const { io, calls } = fakeIo({ answers: { 'orbctl status': { status: 0, stdout: 'Stopped\n' } } });
      const answer = await tidyDocker({ apply, root, io });
      assert.equal(answer.up, false);
      assert.match(answer.reason, /orbstack is not running/u);
      assert.deepEqual(calls.map((call) => call.argv.join(' ')), ['orbctl status']);
    }
  }));

  it('with start it is started, pruned, and its lease released', () => withRoot(async (root) => {
    const { io, calls } = fakeIo({
      live: [5000],
      answers: {
        'orbctl status': { status: 0, stdout: 'Stopped\n' },
        'orbctl start': { status: 0 },
        [INFO]: { status: 0, stdout: '28.0.1\n' },
        [IMAGES]: { status: 0, stdout: 'Total reclaimed space: 1GB\n' },
      },
    });
    const answer = await tidyDocker({ apply: true, start: { pid: 5000, run: 'mc tidy --docker' }, root, io });
    assert.equal(answer.up, true);
    assert.equal(answer.pruned.length, 1);
    assert.ok(calls.some((call) => call.argv.join(' ') === 'orbctl start'));
    assert.deepEqual(leaseFiles(root), [], 'the lease is released');
    assert.equal(readState({ root }).started_by_mc, true, 'so the idle stop stops it again');
  }));
});

describe('the disk policy at a start (disk-pressure.js)', () => {
  const IMAGES = `docker image prune --all --force --filter ${TIDY_KEEP_FILTER}`;
  const running = { 'orbctl status': { status: 0, stdout: 'Running\n' } };
  /** The shared policy on a fake disk and in-memory state; `steps` are its pressure pass. */
  function fakeDisk(free, steps = []) {
    const files = {};
    const disk = { free, files };
    disk.policy = createDiskPressure({
      path: '/w/runner/scratch', stateDir: '/w/runner',
      freeBytes: () => disk.free, read: (path) => files[path] ?? null, writeJson: (path, value) => { files[path] = JSON.stringify(value); },
      now: () => Date.parse('2026-11-05T12:00:00Z'), steps: steps.map((step) => ({ ...step, run: () => step.run(disk) })),
    });
    disk.admit = (options) => disk.policy.admit(options);
    return disk;
  }
  const stopped = (extra = {}) => fakeIo({
    live: [5000],
    answers: { 'orbctl status': { status: 0, stdout: 'Stopped\n' }, 'orbctl start': { status: 0 }, [INFO]: { status: 0, stdout: '28.0.1\n' }, ...extra },
  });

  it('below 20 GB it waits for the cleanup going: it starts at 20 GB, starts one for space after a daily one that did not help, and is refused as that one ends or after 45 min', () => withRoot(async (root) => {
    const REFUSED = 'disk: 18.2 GB free — the orbstack start not started: below 20.0 GB after';
    // `turn(disk, waits, going)` is what has happened on the machine at the n:th wait.
    for (const [name, kind, turn, started, reason] of [
      ['a reading at 20 GB while it still goes', 'daily', (disk, n, going) => { if (n === 2) disk.free = 20e9; return going; }, 0, null],
      ['the daily one ends below 20 GB', 'daily', (disk, n, going) => (n === 2 ? null : going?.kind === 'for space' && n === 4 ? null : going), 1, `${REFUSED} tidying; safe candidates are exhausted`],
      ['it never ends', 'for space', (disk, n, going) => going, 0, `${REFUSED} waiting 45 min for the cleanup (pid 1234)`],
    ]) {
      const files = {};
      const disk = { free: 18.2e9 };
      let going = { kind, pid: 1234 };
      let starts = 0;
      let waits = 0;
      let now = Date.parse('2026-11-05T12:00:00Z');
      const said = [];
      const policy = createDiskPressure({
        path: '/w/runner/scratch', stateDir: '/w/runner', freeBytes: () => disk.free,
        read: (path) => files[path] ?? null, writeJson: (path, value) => { files[path] = JSON.stringify(value); },
        now: () => now, say: (line) => said.push(line),
        cleanup: { current: () => going, start: () => { starts += 1; going = { kind: 'for space', pid: 1235 }; return { started: true, holder: going }; } },
      });
      const sleep = async (ms) => { now += ms; waits += 1; going = turn(disk, waits, going); };
      const { io, calls } = stopped();
      const result = await ensure({ pid: 5000, root, env: {}, io: { ...io, admitDisk: (asked) => policy.admitWaiting({ ...asked, sleep, clock: () => now }) } });
      assert.deepEqual([result.ok, result.reason ?? null, starts], [!reason, reason, started], name);
      assert.equal(calls.some((call) => call.argv.join(' ') === 'orbctl start'), !reason, name);
      assert.ok(said.includes('18.2 GB free, below 20.0 GB — waiting for the cleanup (pid 1234) to make room'), name);
      if (!reason) assert.deepEqual([waits, going?.pid], [2, 1234], 'on at the first reading at 20 GB, the cleanup still going');
      if (reason?.includes('45 min')) assert.equal((now - Date.parse('2026-11-05T12:00:00Z')) / 60000, 45, 'refused after 45 min, not later');
    }
  }));

  it('too little or unknown space leaves a stopped runtime down with the reason; a pass that restores 20 GB starts it', () => withRoot(async (root) => {
    for (const [free, reason] of [
      [15e9, 'disk: 15.0 GB free — the orbstack start not started: below 20.0 GB after tidying; safe candidates are exhausted'],
      [null, 'disk: unknown free — the orbstack start not started: free space could not be measured'],
    ]) {
      const { io, calls } = stopped();
      const disk = fakeDisk(free);
      const result = await ensure({ pid: 5000, root, env: {}, io: { ...io, admitDisk: disk.admit } });
      assert.deepEqual([result.ok, result.started, result.reason], [false, false, reason]);
      assert.deepEqual(calls.map((call) => call.argv.join(' ')), ['orbctl status'], 'not started');
      assert.deepEqual(leaseFiles(root), []);
    }
    const { io, calls } = stopped();
    const disk = fakeDisk(15e9, [{ name: 'tidy', run: async (d) => { d.free += 6e9; return { ok: true }; } }]);
    const result = await ensure({ pid: 5000, root, env: {}, io: { ...io, admitDisk: disk.admit, run: (cmd, args, options) => {
      if (cmd === 'orbctl' && args[0] === 'start') assert.equal(disk.policy.readState()?.admission_lease?.trigger, 'docker-start');
      return io.run(cmd, args, options);
    } } });
    assert.equal(result.ok, true);
    assert.ok(calls.some((call) => call.argv.join(' ') === 'orbctl start'));
    assert.equal(disk.policy.readState().admission_lease, null, 'startup releases admission');
  }));

  it('a runtime that is up is not asked, and a person\'s mc tidy --docker --apply starts it to recover even under pressure', () => withRoot(async (root) => {
    const refuse = async () => { throw new Error('the disk was asked'); };
    const up = fakeIo({ live: [5000], answers: { 'orbctl status': { status: 0, stdout: 'Running\n' }, [INFO]: { status: 0, stdout: '28.0.1\n' } } });
    assert.equal((await ensure({ pid: 5000, root, env: {}, io: { ...up.io, admitDisk: refuse } })).ok, true);
    const { io, calls } = stopped({ [IMAGES]: { status: 0, stdout: 'Total reclaimed space: 1GB\n' } });
    const answer = await tidyDocker({ apply: true, start: { pid: 5000, run: 'mc tidy --docker' }, root, io: { ...io, admitDisk: refuse } });
    assert.equal(answer.up, true);
    assert.ok(calls.some((call) => call.argv.join(' ') === 'orbctl start'));
  }));

  it('in a pressure pass a failed image prune is a failed step, a stopped runtime is left down, and no build-cache prune is ever issued', () => withRoot(async (root) => {
    const failing = fakeIo({ answers: { ...running, [IMAGES]: { status: 1, stderr: 'a prune operation is already running\n' } } });
    const down = fakeIo({ answers: { 'orbctl status': { status: 0, stdout: 'Stopped\n' } } });
    for (const [machine, failed] of [[failing, true], [down, false]]) {
      const disk = fakeDisk(15e9, [{ name: 'docker-images', run: async () => dockerStep(await tidyDocker({ apply: true, root, io: machine.io })) }]);
      await disk.policy.poll({ trigger: 'monitor' });
      const [event] = JSON.parse(disk.files['/w/runner/disk-pressure-events.json']);
      assert.equal(event.failed, failed);
      if (failed) assert.deepEqual(event.errors, ['docker-images: images: a prune operation is already running']);
      else assert.match(event.steps[0].kept[0].why, /^runtime left as it is — orbstack is not running/u);
      const argv = machine.calls.map((call) => call.argv.join(' '));
      assert.ok(!argv.includes('orbctl start'), 'never started to clean');
      assert.ok(argv.every((line) => !/builder|buildx|system prune/u.test(line)), argv.join(' | '));
    }
  }));
});
