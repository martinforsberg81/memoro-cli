/**
 * The cleanup as a process of its own: one at a time on the machine, whoever
 * starts it. Its claim is `~/mc/runner/cleanup.json`, naming the process by
 * number, start time and boot; `daily`, `for space` and `by hand` are its
 * kinds. The runner, a deploy and a Docker start start it (`start`), `mc tidy
 * --apply` claims it for itself (`take`), and it writes how far it has come
 * into the claim (`progress`), which the page and `mc tidy` show.
 *
 * A claim whose process is gone is released by whoever finds it (`reap`), and
 * what the dead cleanup owed is written then: a daily one that left no row gets
 * a failed one, one for space starts the ordinary pause. The runner also ends a
 * cleanup that has made no progress for thirty minutes (`check`).
 *
 * The work itself is `cleanup-run.js`.
 */
import { spawn as realSpawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { writeJsonAtomic } from './atomic-write.js';
import { linuxIdentityStatus, readLinuxIdentity } from './linux-runner-service.js';
import { BY_HAND, DAILY, FOR_SPACE } from './disk-pressure.js';
import { sourceLinkedInstallations } from './repo-status.js';
import { TIDY_KIND, tsvHeader, tsvRow } from './run-plan.js';
import { realLock } from './runner-lock.js';
import { pidAlive } from './status-collect.js';

export const CLEANUP_FILE = 'cleanup.json';
export const CLEANUP_LOCK = 'cleanup';
/** A lock file of the claim's own: releasing a dead claim takes the disk policy's lock inside it. */
export const CLEANUP_LOCK_FILE = 'cleanup.lock';
/** A cleanup that has written no progress for this long is ended and counts as dead. */
export const CLEANUP_STALL_MS = 30 * 60 * 1000;
export { BY_HAND, DAILY, FOR_SPACE };

const CLEANUP_RUN = fileURLToPath(new URL('./cleanup-run.js', import.meta.url));
/** What a session's environment must not hand a process that outlives it. */
const SESSION_ENV = ['MC_STEP', 'MC_PROJECT', 'MC_REPO', 'MC_WORKAREA', 'MC_SCRATCH'];
const HEARTBEAT_EVERY_MS = 5000;

export function cleanupPath(root) {
  return join(root, 'runner', CLEANUP_FILE);
}

export function cleanupLogPath(root) {
  return join(root, 'runner', 'log', 'tidy.log');
}

/** The runner's own `runs.tsv`, which the daily cleanup writes its row into. */
export function runsPath(root) {
  return join(root, 'runner', 'log', 'runs.tsv');
}

/** The claim as written, or null: no claim, or nothing a claim can be read from. */
export function readClaim(root, read) {
  try {
    const claim = JSON.parse(read(cleanupPath(root)) || 'null');
    return Number.isInteger(claim?.pid) && claim.pid > 0 && typeof claim.token === 'string' ? claim : null;
  } catch { return null; }
}

/** A process's boot, start time and state; null where `/proc` cannot say. */
export function processIdentity(pid) {
  if (process.platform !== 'linux') return null;
  const identity = readLinuxIdentity(pid);
  if (!identity) return null;
  try {
    const stat = String(readFileSync(`/proc/${Number(pid)}/stat`));
    return { ...identity, state: stat.slice(stat.lastIndexOf(')') + 2, stat.lastIndexOf(')') + 3) };
  } catch { return null; }
}

/** The cleanup going now, read only: a dead claim is no cleanup, and is left for `reap`. */
export function liveCleanup(root, { read = realRead, alive = pidAlive, identity = processIdentity } = {}) {
  const claim = readClaim(root, read);
  return claim && claimAlive(claim, { alive, identity }) ? claim : null;
}

/**
 * The installed `cleanup-run.js`, never the caller's own tree (`installedScript`,
 * merger.js, says why), or this checkout's when no installed mc has it.
 */
export function cleanupScript(env = process.env) {
  const install = sourceLinkedInstallations(env).find((item) => item.command === 'mc');
  const path = install ? join(install.root, 'src', 'mc', 'cleanup-run.js') : null;
  return path && existsSync(path) ? path : CLEANUP_RUN;
}

/** Whether the claim's own process still runs. A reused number is another process; a zombie runs nothing. */
export function claimAlive(claim, { alive = pidAlive, identity = processIdentity } = {}) {
  if (!claim || !alive(claim.pid)) return false;
  const observed = identity(claim.pid);
  // No identity: `/proc` cannot say, or the process was reaped since it was asked for.
  if (!observed) return alive(claim.pid);
  if (observed.state === 'Z' || observed.state === 'X') return false;
  return linuxIdentityStatus(claim, observed, true) !== 'stale';
}

/**
 * Append a row to `runs.tsv`, with its header first in a new file — the same
 * file the runner writes its own rows to.
 */
export function appendRunRow(root, row, { exists = existsSync, append = appendFileSync, write = appendFileSync } = {}) {
  const path = runsPath(root);
  mkdirSync(dirname(path), { recursive: true });
  if (!exists(path)) write(path, `${tsvHeader()}\n`);
  append(path, `${tsvRow(row)}\n`);
}

/** Whether `runs.tsv` has a tidy row written at or after `since`: that daily cleanup left its row. */
export function hasTidyRow(tsv, since) {
  const lines = String(tsv || '').split('\n').filter(Boolean);
  const header = (lines.shift() || '').split('\t');
  const [ts, kind] = [header.indexOf('ts'), header.indexOf('kind')];
  if (ts < 0 || kind < 0) return false;
  const floor = Date.parse(since) - 1000;
  return lines.some((line) => {
    const cells = line.split('\t');
    return cells[kind] === TIDY_KIND && Date.parse(cells[ts]) >= floor;
  });
}

/** A daily cleanup's row: what it freed, or that it failed. */
export function tidyRow({ ts, seconds, outcome = null, gc = '', failed = false }) {
  return {
    ts, name: TIDY_KIND, kind: TIDY_KIND, exit: failed ? 1 : 0, seconds, pr: '-',
    turns: '-', input: '-', output: '-', cacheRead: '-', cacheWrite: '-', session: '-',
    note: `freed=${outcome?.freed || 0},items=${outcome?.removed || 0},kept=${outcome?.kept || 0}${gc ? `,${gc}` : ''}`,
  };
}

const realRead = (path) => { try { return readFileSync(path, 'utf8'); } catch { return null; } };

/** A line into `runner.log`, stamped as the runner stamps its own. */
export function runnerLogLine(root, now, text, { append = appendFileSync } = {}) {
  const path = join(root, 'runner', 'log', 'runner.log');
  try {
    mkdirSync(dirname(path), { recursive: true });
    append(path, `${new Date(now).toISOString().replace(/\.\d{3}Z$/u, 'Z')}  ${text}\n`);
  } catch { /* the line is narration */ }
}

/**
 * Start `cleanup-run.js` detached from this process, its output appended to
 * tidy.log, and return its pid. It inherits nothing of a session's naming.
 */
export function launchCleanup(spec, { root, env = process.env, spawn = realSpawn, script = cleanupScript, now = Date.now() } = {}) {
  let fd = null;
  try {
    mkdirSync(dirname(cleanupLogPath(root)), { recursive: true });
    fd = openSync(cleanupLogPath(root), 'a', 0o644);
    const childEnv = { ...env, MC_WORK_ROOT: root };
    for (const key of SESSION_ENV) delete childEnv[key];
    writeSync(fd, `${new Date(now).toISOString()}  cleanup (${spec.kind}) starting\n`);
    const child = spawn(process.execPath, [script(env), '--root', root], { cwd: root, detached: true, stdio: ['ignore', fd, fd], env: childEnv });
    child.on?.('error', () => { /* the claim is released when the process is gone */ });
    child.unref();
    return child.pid ?? null;
  } finally {
    if (fd != null) try { closeSync(fd); } catch { /* closed */ }
  }
}

/**
 * The claim on one work root, on injected doors. `say` writes a runner.log
 * line; `died(claim)` is the disk policy's answer to a cleanup for space that
 * left no result (`disk-pressure.js`), its return appended to the line.
 */
export function createCleanup({
  root, env = process.env, read = realRead, write = (path, value) => writeJsonAtomic(path, value, { mode: 0o644 }),
  remove = (path) => rmSync(path, { force: true }), now = () => Date.now(), pid = process.pid, alive = pidAlive,
  identity = processIdentity, launch = (spec) => launchCleanup(spec, { root, env, now: now() }),
  kill = (target, signal) => process.kill(target, signal), mkdir = (path) => mkdirSync(path, { recursive: true }),
  lock = (fn) => realLock(root, fn, { strict: true, name: CLEANUP_LOCK, file: CLEANUP_LOCK_FILE }), say = (text) => runnerLogLine(root, now(), text),
  died = () => null,
  rows = { read: () => read(runsPath(root)), append: (row) => appendRunRow(root, row) },
} = {}) {
  const iso = (ms = now()) => new Date(ms).toISOString();
  const stored = () => readClaim(root, read);
  const living = (claim) => claimAlive(claim, { alive, identity });

  function critical(fn) {
    mkdir(join(root, 'runner'));
    return lock(fn);
  }

  /** Release a claim whose process is gone and write what it owed. Under the lock. */
  function reap(claim, why = null) {
    if (why) say(`disk: cleanup pid ${claim.pid} ended — ${why}`);
    if (claim.kind === DAILY) {
      if (!hasTidyRow(rows.read(), claim.since)) {
        rows.append(tidyRow({ ts: iso().replace(/\.\d{3}Z$/u, 'Z'), seconds: Math.max(0, Math.round((now() - Date.parse(claim.since)) / 1000)), failed: true }));
        say('tidy (daily): failed — the cleanup\'s process ended without a result; next try tomorrow');
      }
    } else if (claim.kind === FOR_SPACE) {
      const next = died(claim);
      if (!why) say(`disk: cleanup pid ${claim.pid} ended without a result${next ? ` — ${next}` : ''}`);
    }
    remove(cleanupPath(root));
  }

  /** The claim of the cleanup going now, or null. A dead one found here is released. */
  function current() {
    const claim = stored();
    if (!claim) return null;
    if (living(claim)) return claim;
    critical(() => {
      const again = stored();
      if (again && again.token === claim.token && !living(again)) reap(again);
    });
    return null;
  }

  const fresh = (claimant, spec) => {
    const at = iso();
    const observed = identity(claimant);
    return {
      pid: claimant, bootId: observed?.bootId || null, starttime: observed?.starttime || null, token: randomUUID(),
      since: at, before_bytes: null, docker: true, prior: [], trigger: null, ...spec,
      progress: { at, phase: 'looking', total: null, removed: 0 },
    };
  };

  /** Under the lock: the live holder, or null once a dead one is released. */
  function holder() {
    const claim = stored();
    if (!claim) return null;
    if (living(claim)) return claim;
    reap(claim);
    return null;
  }

  /** Claim the cleanup for this process (`mc tidy --apply`). `{ ok, claim }`, or `{ ok: false, holder }`. */
  function take(spec) {
    return critical(() => {
      const going = holder();
      if (going) return { ok: false, holder: going };
      const claim = fresh(pid, spec);
      write(cleanupPath(root), claim);
      return { ok: true, claim };
    });
  }

  /**
   * Start a cleanup in a process of its own: `{ started: true, holder }`, or
   * `{ started: false, holder }` when one is going, or `{ started: false,
   * error }`. Detached, at nice 10 by its own hand, output in tidy.log; it
   * needs nothing more of its starter. The claim is written before the lock is
   * given up, and the process waits for that lock to read it.
   */
  function start(spec) {
    return critical(() => {
      const going = holder();
      if (going) return { started: false, holder: going };
      try {
        const child = launch(spec);
        if (!child) return { started: false, holder: null, error: 'the cleanup process could not be started' };
        const claim = fresh(child, spec);
        write(cleanupPath(root), claim);
        return { started: true, holder: claim };
      } catch (error) {
        return { started: false, holder: null, error: error?.message || String(error) };
      }
    });
  }

  /** The claim written for process `who`, read under the lock so that its starter has finished writing it. */
  function mine(who = pid) {
    return critical(() => {
      const claim = stored();
      return claim?.pid === who ? claim : null;
    });
  }

  /** How far the cleanup holding `token` has come. */
  function progress(token, patch = {}) {
    return critical(() => {
      const claim = stored();
      if (claim?.token !== token) return false;
      write(cleanupPath(root), { ...claim, progress: { ...claim.progress, ...patch, at: iso() } });
      return true;
    });
  }

  /** Give the claim back — only if it is still `token`'s. */
  function release(token) {
    return critical(() => {
      if (stored()?.token !== token) return false;
      remove(cleanupPath(root));
      return true;
    });
  }

  /**
   * The runner's look: release a dead claim, and end a cleanup that has made no
   * progress for thirty minutes. Returns the claim still going, or null.
   */
  function check() {
    const claim = current();
    if (!claim) return null;
    const last = Date.parse(claim.progress?.at || claim.since);
    if (!(now() - last >= CLEANUP_STALL_MS) || claim.pid === pid) return claim;
    return critical(() => {
      const again = stored();
      if (again?.token !== claim.token) return again;
      // A started cleanup leads its own process group, so what it runs ends with it; one by hand is only its own process.
      let ended = false;
      if (again.kind !== BY_HAND) try { kill(-again.pid, 'SIGKILL'); ended = true; } catch { /* no group */ }
      if (!ended) try { kill(again.pid, 'SIGKILL'); } catch { /* gone */ }
      reap(again, `no progress for ${CLEANUP_STALL_MS / 60000} min`);
      return null;
    });
  }

  return { current, take, start, mine, progress, release, check };
}

/**
 * The heartbeat of the cleanup this process is running, or nothing: the walks
 * that take long (`tidy.js`) call `beat()`, so looking through the disk counts
 * as progress.
 */
let heart = null;

export function beat() {
  heart?.();
}

/** Report this process's progress through `write(patch)`, at most every five seconds unless the phase or the count moved. */
export function cleanupReporter(write, { now = () => Date.now() } = {}) {
  let last = -Infinity;
  let pending = {};
  const send = () => {
    last = now();
    try { write(pending); pending = {}; } catch { /* a lock held a moment: the next beat writes */ }
  };
  return {
    /** `patch` is written at once: a phase begun, or one more removal done. */
    report(patch) { pending = { ...pending, ...patch }; send(); },
    beat() { if (now() - last >= HEARTBEAT_EVERY_MS) send(); },
    /** Make `beat()` reach this reporter; the return takes it away again. */
    attach() { heart = () => this.beat(); return () => { heart = null; }; },
  };
}
