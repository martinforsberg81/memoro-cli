/**
 * Disk headroom for mc's own heavy work: one policy, shared by the runner,
 * `mc deploy` and Docker's start (goal mc/disk-headroom, 2026-11-05).
 *
 * The reading is the filesystem's own: `statfs` available bytes (`bavail` ×
 * `bsize`) on the volume under `~/mc/runner/scratch/`. Never a sum of file
 * sizes and never Docker's reclaimable estimate: those are what a cleanup
 * hopes for, and they are recorded beside the measured delta, not instead of it.
 * Decimal gigabytes throughout (1 GB = 1e9 bytes).
 *
 *   - `RESERVE_BYTES` (20 GB) is the floor kept for mc's operations.
 *   - Below `PRESSURE_BYTES` (30 GB) automatic cleanup starts.
 *   - `ADMISSION_BYTES` (20 GB) is independent: new work can start at or above
 *     it while cleanup pressure remains. Admission cannot clear that cooldown.
 *   - A pass stops at `RECOVERY_BYTES` (40 GB) or when its safe steps are
 *     exhausted, and reports the shortfall.
 *
 * What it guarantees is narrow, and the page says so: a controlled workload.
 * An unrelated application, or a build already running, can still use the
 * disk; nothing here kills running work.
 *
 *   - **Unknown is not room.** A reading that fails is written down, shown,
 *     and refuses admission; cleanup and `mc tidy` still work.
 *   - **One pass at a time.** In a process, callers share one flight; across
 *     processes cleanup holds `lease` and admissions hold `admission_lease` in
 *     `disk-pressure.json`, taken under the runner lock. Cleanup never excludes
 *     admission at or above 20 GB. Each lease excludes other holders of the
 *     same kind, including another instance in the same process, and names its
 *     process by number, start time and boot, so a dead holder's reused number
 *     holds nothing.
 *     Admission holds exclusion through allocation and spawn, then releases it;
 *     competing starts defer and remeasure on retry, never sharing a stale reading.
 *   - **A pass that cannot help waits.** One that ends below the pressure line
 *     sets a five-minute cooldown, persisted, so a restart does not loop. A
 *     healthy reading clears the pressure state and the cooldown.
 *   - **Quiet when healthy.** A healthy poll measures and writes nothing,
 *     unless it is the reading that ends a pressure state.
 *   - **Bounded history.** Each pass, and each refused admission, is one event
 *     in `disk-pressure-events.json`, of which the newest `EVENTS_KEEP` stay.
 *
 * Every door is injected (`createDiskPressure`), so the rules are tested on a
 * fake clock and a fake filesystem, with no disk filled.
 */
import { LOCK_HELD } from './runner-lock.js';
import { randomUUID } from 'node:crypto';
import { statfsSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { linuxIdentityStatus } from './linux-runner-service.js';

export const GB = 1e9;
export const RESERVE_BYTES = 20 * GB;
export const ADMISSION_BYTES = 20 * GB;
export const PRESSURE_BYTES = 30 * GB;
export const RECOVERY_BYTES = 40 * GB;
/** A pass that ends below the pressure line is not tried again for this long. */
export const COOLDOWN_MS = 5 * 60 * 1000;
/** A lease whose release met a busy lock is released again after this long. */
const DROP_RETRY_MS = 10_000;
/** A deploy or a Docker start waits this long in all for the cleanup to make room, then is refused. */
export const WAIT_LIMIT_MS = 45 * 60 * 1000;
/** How often a waiting deploy or Docker start reads the disk again. */
export const WAIT_POLL_MS = 5000;
/** How often the runner and an active `mc deploy` read the disk. */
export const POLL_MS = 60 * 1000;
/** Events kept in `disk-pressure-events.json`. */
export const EVENTS_KEEP = 100;
/** Kept reasons and errors kept per step of an event. */
export const DETAIL_KEEP = 20;

export const DAILY = 'daily';
export const FOR_SPACE = 'for space';
export const BY_HAND = 'by hand';
export const STATE_FILE = 'disk-pressure.json';
export const EVENTS_FILE = 'disk-pressure-events.json';
export const SCHEMA = 'mc-disk-pressure';

export const POLICY = Object.freeze({ reserve_bytes: RESERVE_BYTES, pressure_bytes: PRESSURE_BYTES, admission_bytes: ADMISSION_BYTES, recovery_bytes: RECOVERY_BYTES });

/** The limit, in a line a person reads: what this policy does not promise. */
export const LIMITATION = 'this holds back mc\'s new work only; other apps and running work can still fill the disk';

/** `2026-11-05T12:00Z`: an ISO stamp to the minute. */
function minute(at) {
  return typeof at === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d/u.test(at) ? `${at.slice(0, 16)}Z` : String(at);
}

/** `27.9 GB`, rounded down, so a disk just under a line never reads as at it. */
export function gb(bytes) {
  if (!Number.isFinite(bytes)) return 'unknown';
  return `${(Math.floor((bytes / GB) * 10) / 10).toFixed(1)} GB`;
}

/**
 * Available bytes for an unprivileged writer on the volume holding `path`, or
 * its nearest existing parent. Null when nothing can be read.
 */
export function statfsAvailable(path) {
  for (let at = path; ; at = dirname(at)) {
    try { const fs = statfsSync(at); return Number(fs.bavail) * Number(fs.bsize); } catch { /* try the parent */ }
    if (dirname(at) === at) return null;
  }
}

/**
 * Whether the process a claim or a lease names still runs. With its boot and
 * start time recorded, a reused number is another process; a zombie runs
 * nothing. Where either side has no identity, the number alone decides.
 */
export function ownerAlive(owner, { alive, identity }) {
  if (!owner || !alive(owner.pid)) return false;
  const observed = identity(owner.pid);
  // No identity: `/proc` cannot say, or the process was reaped since it was asked for.
  if (!observed) return alive(owner.pid);
  if (observed.state === 'Z' || observed.state === 'X') return false;
  return linuxIdentityStatus(owner, observed, true) !== 'stale';
}

function message(error) {
  return String(error?.message || error).split('\n')[0].slice(0, 200);
}

/**
 * The policy over injected doors:
 *
 *   - `path` — where to measure; `stateDir` — where state and events live.
 *   - `freeBytes(path)` — available bytes, null or a throw is unknown.
 *   - `read(path)` text or null, `writeJson(path, value)` whole.
 *   - `now()` a Date or epoch ms; `pid`; `alive(pid)`; `identity(pid)` — its
 *     `{ bootId, starttime, state }`, or null when that cannot be read.
 *   - `lock(fn)` — a short cross-process critical section (runner-lock.js).
 *   - `steps` — the pressure pass, in order: `{ name, run }`, `run()` resolving
 *     `{ ok, estimate_bytes, removed, kept: [{ path, why }], errors: [] }`.
 *     A step is asked only while the disk is below the recovery target.
 *   - `say(line)` — the caller's narration.
 *   - `cleanup` — `{ current(), start({ trigger, available }) }`: the cleanup
 *     in a process of its own (`cleanup.js`). With it a pass runs there, never
 *     in this process: a reading below the line starts one and goes on. Without
 *     it `relieve` runs the steps here, which is what that process does.
 *   - `later(fn, ms)` — runs `fn` once after `ms`, without keeping the process.
 */
export function createDiskPressure({
  path, stateDir, freeBytes = statfsAvailable, read, writeJson, now = () => Date.now(), pid = process.pid,
  alive = () => false, identity = () => null, lock = (fn) => fn(), steps = [], say = () => {}, cleanup = null,
  later = (fn, ms) => setTimeout(fn, ms).unref(),
} = {}) {
  const taken = {};
  // All state/event read-modify-writes share the strict short filesystem lock.
  // Nested synchronous helpers reuse that critical section, not the lease.
  let inLock = false;
  function critical(fn) {
    if (inLock) return fn();
    return lock(() => { inLock = true; try { return fn(); } finally { inLock = false; } });
  }
  const statePath = join(stateDir, STATE_FILE);
  const eventsPath = join(stateDir, EVENTS_FILE);
  const nowMs = () => { const value = now(); return value instanceof Date ? value.getTime() : Number(value); };
  const iso = (ms = nowMs()) => new Date(ms).toISOString();

  function readJson(file, fallback) {
    try {
      const value = JSON.parse(read(file) ?? 'null');
      return value && typeof value === 'object' ? value : fallback;
    } catch { return fallback; }
  }
  const readState = () => {
    const value = readJson(statePath, null);
    return value && !Array.isArray(value) ? value : null;
  };
  const writeState = (patch) => critical(() => {
    const next = { ...(readState() || {}), ...patch, schema: SCHEMA, version: 1, policy: POLICY, volume: path, at: iso() };
    writeJson(statePath, next);
    return next;
  });

  /** `{ available, known }`, read now. */
  function measure() {
    let available = null;
    try { available = freeBytes(path); } catch { available = null; }
    const known = Number.isFinite(available) && available >= 0;
    return { available: known ? available : null, known };
  }

  /** The persisted cooldown, when it still applies. */
  function cooldown(state = readState()) {
    const until = Date.parse(state?.cooldown_until || '');
    return Number.isFinite(until) && until > nowMs() ? { until: state.cooldown_until, why: state.cooldown_why || null } : null;
  }

  function appendEvent(event) {
    critical(() => {
      const kept = readJson(eventsPath, []);
      const list = Array.isArray(kept) ? kept : [];
      list.push(event);
      writeJson(eventsPath, list.slice(-EVENTS_KEEP));
    });
  }

  /** A healthy reading: the pressure state and its cooldown end, said once. */
  function healthy(reading, state) {
    if (!state || (state.status === 'healthy' && !state.cooldown_until)) return;
    writeState({ status: 'healthy', available_bytes: reading.available, cooldown_until: null, cooldown_why: null });
    if (state.status && state.status !== 'healthy') say(`disk: ${gb(reading.available)} free — pressure over`);
  }

  function unknown(state) {
    if (state?.status === 'unknown') return;
    writeState({ status: 'unknown', available_bytes: null });
    say('disk: free space could not be measured — no new heavy work is admitted until it can');
  }

  /** Whether a lease's own process still runs: this one counts, also through another instance. */
  const leaseLive = (held) => ownerAlive(held, { alive: (target) => target === pid || alive(target), identity });

  /** The lease: true when this process holds it now, else the holder. */
  function takeLease(trigger, field = 'lease') {
    return critical(() => {
      const state = readState();
      const held = state?.[field];
      if (leaseLive(held)) return { ok: false, holder: held };
      const own = identity(pid);
      const token = randomUUID();
      writeState({ [field]: { pid, bootId: own?.bootId || null, starttime: own?.starttime || null, token, since: iso(), trigger } });
      taken[field] = token;
      return { ok: true };
    });
  }
  /**
   * Ends the lease this process took. It never throws: the caller has work
   * under way, and a lease left behind by a live process stops every start. When
   * the lock is busy the drop is tried again until it is written. Each take has
   * its own token, so a late retry cannot end a newer lease.
   */
  function dropLease(field = 'lease', token = taken[field], tries = 0) {
    try {
      critical(() => { if (readState()?.[field]?.token === token) writeState({ [field]: null }); });
      if (tries) say(`disk: ${field} released after ${tries} more ${tries === 1 ? 'try' : 'tries'}`);
    } catch (error) {
      if (!tries) say(`disk: ${field} not released — ${message(error)}; trying again until it is`);
      later(() => dropLease(field, token, tries + 1), DROP_RETRY_MS);
    }
  }

  let flight = null;

  /**
   * One pressure pass, shared: a caller that finds one in flight in this
   * process gets the same answer. Resolves `{ ran, skipped?, event?, after }`.
   * With the `cleanup` door the pass is started in its own process instead, and
   * the answer is `skipped: 'started'` or `'busy'`, with its `holder`.
   * `before` is the free space the cleanup began at and `prior` the step
   * records its starter already has (the runner's archive of finished goals).
   */
  function relieve({ trigger = 'pressure', before = null, prior = [] } = {}) {
    if (flight) return flight;
    flight = (async () => {
      try { return await (cleanup ? beside({ trigger }) : pass({ trigger, before, prior })); } finally { flight = null; }
    })();
    return flight;
  }

  /** Start the cleanup for space beside this process, when the reading and the cooldown say so. */
  async function beside({ trigger }) {
    const reading = measure();
    const going = cleanup.current();
    if (going) return { ran: false, skipped: 'busy', holder: going, after: reading };
    if (!reading.known) { critical(() => unknown(readState())); return { ran: false, skipped: 'unknown', after: reading }; }
    if (reading.available >= PRESSURE_BYTES) { healthy(reading, readState()); return { ran: false, skipped: 'healthy', after: reading }; }
    const waiting = cooldown();
    if (waiting) return { ran: false, skipped: 'cooldown', cooldown: waiting, after: reading };
    writeState({ status: 'pressure', available_bytes: reading.available });
    const answer = await cleanup.start({ trigger, available: reading.available });
    if (answer?.started) {
      say(`disk: ${gb(reading.available)} free, below ${gb(PRESSURE_BYTES)} (${trigger}) — cleanup started beside the work, pid ${answer.holder.pid}`);
      return { ran: false, skipped: 'started', holder: answer.holder, after: reading };
    }
    if (answer?.holder) return { ran: false, skipped: 'busy', holder: answer.holder, after: reading };
    died(`the cleanup could not be started: ${answer?.error || 'no reason given'}`, { trigger });
    return { ran: false, skipped: 'failed', error: answer?.error || null, after: measure() };
  }

  /**
   * A cleanup for space that left no result: the ordinary pause starts, and it
   * is tried again after it. Returns `next pass after <when>`.
   */
  function died(why, { trigger = 'pressure' } = {}) {
    const reading = measure();
    const until = iso(nowMs() + COOLDOWN_MS);
    critical(() => {
      writeState({ cooldown_until: until, cooldown_why: why });
      appendEvent({
        at: iso(), volume: path, trigger, before_bytes: reading.available, after_bytes: reading.available, measured_delta_bytes: 0,
        estimate_bytes: 0, steps: [], errors: [why], failed: true, outcome: 'died', shortfall_bytes: null, admission: null,
      });
    });
    return `next pass after ${minute(until)}`;
  }

  async function pass({ trigger, before: began = null, prior = [] }) {
    const reading = measure();
    const before = reading.known && Number.isFinite(began) ? { available: began, known: true } : reading;
    const lease = takeLease(trigger);
    if (!lease.ok) return { ran: false, skipped: 'busy', holder: lease.holder, after: before };
    try {
      if (!before.known) { unknown(readState()); return { ran: false, skipped: 'unknown', after: before }; }
      // A cleanup started below the line finishes its pass even when the disk has risen since.
      if (began === null && before.available >= PRESSURE_BYTES) { healthy(before, readState()); return { ran: false, skipped: 'healthy', after: before }; }
      const waiting = cooldown();
      if (waiting) return { ran: false, skipped: 'cooldown', cooldown: waiting, after: before };
      say(`disk: ${gb(before.available)} free, below ${gb(PRESSURE_BYTES)} (${trigger}) — tidying toward ${gb(RECOVERY_BYTES)}`);
      writeState({ status: 'pressure', available_bytes: reading.available });
      const done = [...prior];
      const errors = prior.flatMap((record) => (record.errors || []).map((error) => `${record.name}: ${error}`));
      let current = reading;
      for (const step of steps) {
        if (current.known && current.available >= RECOVERY_BYTES) break;
        const record = await runStep(step.name, () => step.run({ trigger, available: current.available }));
        current = measure();
        record.available_after = current.available;
        for (const error of record.errors) errors.push(`${step.name}: ${error}`);
        if (!record.ok && !record.errors.length) errors.push(`${step.name}: failed`);
        done.push(record);
      }
      const after = current;
      const failed = done.some((record) => !record.ok);
      const restored = after.known && after.available >= PRESSURE_BYTES;
      const recovered = after.known && after.available >= RECOVERY_BYTES;
      const delta = after.known ? after.available - before.available : null;
      const outcome = recovered ? 'recovered' : restored ? 'above-pressure' : !after.known ? 'unknown' : delta > 0 ? 'shortfall' : 'no-progress';
      const shortfall = after.known ? Math.max(0, RECOVERY_BYTES - after.available) : null;
      const event = {
        at: iso(), volume: path, trigger, before_bytes: before.available, after_bytes: after.available, measured_delta_bytes: delta,
        estimate_bytes: done.reduce((sum, record) => sum + record.estimate_bytes, 0),
        steps: done, errors, failed, outcome, shortfall_bytes: shortfall, admission: null,
      };
      const cool = !restored;
      writeState({
        status: restored ? 'healthy' : after.known ? 'pressure' : 'unknown',
        available_bytes: after.available,
        last_cleanup: {
          at: event.at, trigger, before_bytes: before.available, after_bytes: after.available, measured_delta_bytes: delta,
          estimate_bytes: event.estimate_bytes, outcome, failed, errors: errors.slice(0, DETAIL_KEEP),
        },
        shortfall_bytes: shortfall,
        cooldown_until: cool ? iso(nowMs() + COOLDOWN_MS) : null,
        cooldown_why: cool ? `${outcome}${failed ? ', a step failed' : ''}` : null,
      });
      appendEvent(event);
      const freed = delta === null ? 'unknown' : gb(Math.max(0, delta));
      say(`disk: pressure pass (${trigger}) ${outcome} — ${gb(before.available)} → ${gb(after.available)} free, measured ${freed} back`
        + `${shortfall ? `, ${gb(shortfall)} short of ${gb(RECOVERY_BYTES)}` : ''}${failed ? ` · failed: ${errors.slice(0, 3).join('; ') || 'a step failed'}` : ''}`
        + `${cool ? ` · next pass after ${COOLDOWN_MS / 60000} min` : ''}`);
      return { ran: true, event, after };
    } finally { dropLease(); }
  }

  /**
   * The cheap reading: no walk, no Docker. Below the pressure line a pass
   * starts at once unless the cooldown holds; healthy writes nothing.
   */
  async function poll({ trigger = 'poll' } = {}) {
    const reading = measure();
    if (!reading.known || reading.available >= PRESSURE_BYTES) {
      critical(() => {
        const state = readState();
        if (leaseLive(state?.lease)) return;
        if (!reading.known) unknown(state);
        else healthy(reading, state);
      });
      return { status: reading.known ? 'healthy' : 'unknown', reading };
    }
    const relief = await relieve({ trigger });
    return { status: relief.after?.known && relief.after.available >= PRESSURE_BYTES ? 'healthy' : 'pressure', reading, relief };
  }

  let queue = Promise.resolve();

  /**
   * Whether new heavy work (`what`) may start now. Serialized in this
   * process and excluded across instances/processes by the admission lease.
   * Cleanup has a separate lease and cannot prevent a start above the floor.
   * With `hold`, the caller MUST release in finally after allocation/spawn,
   * not after running work completes. Competing starts defer. Resolves `{ admitted, available, reason, line }`.
   */
  async function admit({ trigger = 'admission', what = 'new work', hold = false } = {}) {
    // Cleanup runs outside the admission queue and lease. Other lanes can start
    // as soon as a fresh reading reaches 20 GB, even before this pass finishes.
    const reading = measure();
    let relief = null;
    if (reading.known && reading.available < ADMISSION_BYTES) {
      const held = cleanup ? null : readState()?.lease;
      try {
        relief = leaseLive(held)
          ? { skipped: 'busy', holder: held }
          : await relieve({ trigger });
      } catch (error) { return lockRefusal(error, what); }
    }
    return admitHeld({ trigger, what, hold, relief });
  }

  /** The decision under the admission lease, kept when `hold` and admitted. */
  function admitHeld({ trigger, what, hold, relief = null, because }) {
    const answer = queue.then(async () => {
      const lease = takeAdmission(trigger, what);
      if (!lease.ok) return lease.answer;
      let retained = false;
      try {
        const result = await decide({ trigger, what, relief, because });
        retained = result.admitted && hold;
        let released = false;
        return retained ? { ...result, recheck: () => decide({ trigger, what }), release: () => { if (!released) { released = true; dropLease('admission_lease'); } } } : result;
      } finally { if (!retained) dropLease('admission_lease'); }
    });
    queue = answer.catch(() => {});
    return answer;
  }

  function lockRefusal(error, what) {
    const reason = `disk policy lock unavailable: ${message(error)}`;
    // A lock somebody keeps says nothing about the disk: the lane asks again at once, as for a contended lease.
    return { admitted: false, locked: true, busy: error?.code === LOCK_HELD, available: null, reason, line: `disk: unknown free — ${what} not started: ${reason}` };
  }

  function takeAdmission(trigger, what) {
    let lease;
    try { lease = takeLease(trigger, 'admission_lease'); } catch (error) {
      return { ok: false, answer: lockRefusal(error, what) };
    }
    if (lease.ok) return lease;
    const reading = measure();
    const reason = `pid ${lease.holder.pid} is admitting work`;
    appendEvent({ at: iso(), volume: path, trigger, before_bytes: reading.available, after_bytes: reading.available, measured_delta_bytes: 0, estimate_bytes: 0, steps: [], errors: [], outcome: 'busy', admission: { admitted: false, trigger, what, available: reading.available, reason } });
    return { ok: false, answer: { admitted: false, busy: true, available: reading.available, reason, line: `disk: ${gb(reading.available)} free — ${what} not started: ${reason}` } };
  }

  /**
   * `admit` for a caller with nothing else to do but wait — a deploy, a Docker
   * start. Below 20 GB it starts a cleanup for space when none is going, waits
   * while one is, and goes on as soon as a reading is at 20 GB. Refused when one
   * for space has ended below 20 GB, or after 45 minutes of waiting in all.
   * `say(line)` hears once of each cleanup waited for.
   */
  async function admitWaiting({
    trigger = 'admission', what = 'new work', hold = false,
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), clock = nowMs, say: tell = say,
  } = {}) {
    if (!cleanup) return admit({ trigger, what, hold });
    const began = clock();
    const left = () => clock() - began < WAIT_LIMIT_MS;
    let watched = false;
    let told = null;
    let last = null;
    const refuse = (because) => admitHeld({ trigger, what, hold, because });
    for (;;) {
      const reading = measure();
      if (!reading.known || reading.available >= ADMISSION_BYTES) {
        const answer = await admitHeld({ trigger, what, hold });
        // A lease held right after the wait is another waiter going on: a
        // moment, not a refusal. Without a wait it is the caller's to decide.
        if (!answer.busy || last === null || !left()) return answer;
        await sleep(WAIT_POLL_MS);
        continue;
      }
      let going = null;
      try { going = cleanup.current(); } catch (error) { return lockRefusal(error, what); }
      if (going) {
        watched ||= going.kind === FOR_SPACE;
        last = going.pid;
        if (!left()) return refuse(`below ${gb(ADMISSION_BYTES)} after waiting ${WAIT_LIMIT_MS / 60000} min for the cleanup (pid ${last})`);
        if (told !== going.pid) tell(`${gb(reading.available)} free, below ${gb(ADMISSION_BYTES)} — waiting for the cleanup (pid ${going.pid}) to make room`);
        told = going.pid;
        await sleep(WAIT_POLL_MS);
        continue;
      }
      const pause = cooldown();
      // One for space that ran to its end is what `exhausted` means; one that died left its own reason on the pause.
      if (watched) return refuse(pause?.why?.startsWith('the cleanup') ? refusedPause(pause) : undefined);
      if (pause) return refuse(refusedPause(pause));
      if (!left()) return refuse(`below ${gb(ADMISSION_BYTES)} after waiting ${WAIT_LIMIT_MS / 60000} min for the cleanup (pid ${last})`);
      let relief;
      try { relief = await relieve({ trigger }); } catch (error) { return lockRefusal(error, what); }
      if (relief.skipped === 'started') watched = true;
      else if (relief.skipped === 'failed') return refuse(`below ${gb(ADMISSION_BYTES)}; the cleanup could not be started: ${relief.error || 'no reason given'}`);
      else if (relief.skipped === 'busy') await sleep(WAIT_POLL_MS);
    }
  }

  const refusedPause = (pause) => `below ${gb(ADMISSION_BYTES)}; the last pressure pass could not restore it (${pause.why}), next pass after ${pause.until}`;

  async function decide({ trigger, what, relief = null, because }) {
    const reading = measure();
    if (reading.known && reading.available >= ADMISSION_BYTES) {
      if (reading.available >= PRESSURE_BYTES) healthy(reading, readState());
      if (relief?.event) recordAdmission(relief.event, { admitted: true, trigger, what, available: reading.available });
      return { admitted: true, available: reading.available, reason: null };
    }
    const reclaiming = relief?.skipped === 'busy' || relief?.skipped === 'started';
    const reason = !reading.known
      ? 'free space could not be measured'
      : because ?? (relief?.skipped === 'cooldown' ? refusedPause(relief.cooldown)
        : reclaiming ? `below ${gb(ADMISSION_BYTES)}; pid ${relief.holder.pid} is reclaiming space now`
          : relief?.skipped === 'failed' ? `below ${gb(ADMISSION_BYTES)}; the cleanup could not be started: ${relief.error || 'no reason given'}`
            : `below ${gb(ADMISSION_BYTES)} after tidying; safe candidates are exhausted`);
    const line = `disk: ${gb(reading.available)} free — ${what} not started: ${reason}`;
    const admission = { admitted: false, trigger, what, available: reading.available, reason };
    // A cleanup is going for an hour and lanes ask every pass: the same refusal is one event.
    const before = readState()?.last_refusal;
    const repeated = reclaiming && before?.trigger === trigger && before?.reason === reason;
    if (relief?.event) recordAdmission(relief.event, admission);
    else if (!repeated) {
      appendEvent({
        at: iso(), volume: path, trigger, before_bytes: reading.available, after_bytes: reading.available, measured_delta_bytes: 0,
        estimate_bytes: 0, steps: [], errors: [], failed: false, outcome: relief?.skipped || (reading.known ? 'refused' : 'unknown'),
        shortfall_bytes: reading.known ? Math.max(0, RECOVERY_BYTES - reading.available) : null, admission,
      });
    }
    const state = readState();
    if (!reading.known && state?.status !== 'unknown') writeState({ status: 'unknown', available_bytes: null });
    writeState({ last_refusal: { at: iso(), trigger, what, available_bytes: reading.available, reason } });
    return { admitted: false, available: reading.available, reason, line };
  }

  /** An admission decided on a pass's result, written into that pass's event. */
  function recordAdmission(event, admission) {
    critical(() => {
      const list = readJson(eventsPath, []);
      if (!Array.isArray(list)) return;
      const index = list.findLastIndex((item) => item.at === event.at && item.trigger === event.trigger);
      if (index < 0) return;
      list[index] = { ...list[index], admission };
      writeJson(eventsPath, list.slice(-EVENTS_KEEP));
    });
  }

  /** What the page and `mc tidy --json` show: the state file and a fresh reading, no walk. */
  function status() {
    const reading = measure();
    const state = readState();
    return describe(state, reading, readJson(eventsPath, []), nowMs(), cleanup?.current() || null);
  }

  return { measure, poll, relieve, admit, admitWaiting, died, status, readState, statePath, eventsPath };
}

/** One step of a pass, run: `run()`'s answer as the event keeps it; a throw is a failed step. */
export async function runStep(name, run) {
  const record = { name, ok: false, estimate_bytes: 0, removed: 0, kept: [], errors: [], available_after: null };
  try {
    const answer = await run() || {};
    record.ok = answer.ok !== false;
    record.estimate_bytes = Number(answer.estimate_bytes) || 0;
    record.removed = Number(answer.removed) || 0;
    record.kept = (answer.kept || []).slice(0, DETAIL_KEEP).map((item) => ({ path: item.path ?? null, why: String(item.why ?? '') }));
    record.kept_total = (answer.kept || []).length;
    record.errors = (answer.errors || []).slice(0, DETAIL_KEEP).map(String);
  } catch (error) {
    record.errors = [message(error)];
  }
  return record;
}

/** `HH:MM`, local: the clock a person reads. */
export function clockTime(value) {
  const at = new Date(value);
  return `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
}

/**
 * What the page and `mc tidy` say of the cleanup going now (`cleanup.js`'s
 * claim), or null. What is back is the measured change in free space since it
 * began.
 */
export function cleanupLine(claim, { available = null } = {}) {
  if (!claim) return null;
  const head = `disk: cleaning since ${clockTime(claim.since)} (${claim.kind})`;
  const progress = claim.progress || {};
  if (progress.phase === 'docker') return `${head} — Docker's images`;
  if (progress.phase !== 'removing') return `${head} — looking through the disk`;
  const back = Number.isFinite(available) && Number.isFinite(claim.before_bytes) ? Math.max(0, available - claim.before_bytes) : null;
  return `${head} — ${progress.removed || 0} of ${progress.total || 0} removed, ${back === null ? 'unknown' : gb(back)} back (measured)`;
}

/** What `mc tidy --apply` says when another cleanup is going. */
export function alreadyGoingLine(claim) {
  return `a cleanup is already going (${claim.kind}, pid ${claim.pid}, since ${clockTime(claim.since)}) — nothing was started; its output is in ~/mc/runner/log/tidy.log`;
}

/**
 * What the page and `mc tidy` show, read cheaply from this machine: the state
 * file and one statfs, no walk and no Docker. `read` and `freeBytes` are doors.
 */
export function diskSummary({ path, stateDir, read, freeBytes = statfsAvailable, nowMs = Date.now(), cleanup = null }) {
  let state = null;
  try { state = JSON.parse(read(join(stateDir, STATE_FILE)) ?? 'null'); } catch { state = null; }
  let available = null;
  try { available = freeBytes(path); } catch { available = null; }
  const known = Number.isFinite(available) && available >= 0;
  return describe(state && typeof state === 'object' ? state : null, { known, available: known ? available : null }, [], nowMs, cleanup);
}

/**
 * The state as a person reads it: `{ available_bytes, status, pressure,
 * cooldown_until, last_cleanup, shortfall_bytes, last_refusal, events,
 * policy, limitation, lines, cleanup }`. `status` is from the reading now when there is
 * one; `lines` are the human ones.
 */
export function describe(state, reading, events = [], nowMs = Date.now(), cleanup = null) {
  const known = reading?.known === true;
  const available = known ? reading.available : null;
  const status = !known ? 'unknown' : available >= PRESSURE_BYTES ? 'healthy' : 'pressure';
  const admissionBlocked = !known || available < ADMISSION_BYTES;
  const last = state?.last_cleanup || null;
  const cooldownUntil = state?.cooldown_until && Date.parse(state.cooldown_until) > nowMs ? state.cooldown_until : null;
  const lines = [];
  lines.push(!known
    ? 'disk: free space could not be measured — new sessions, deploys and Docker starts are refused'
    : status === 'healthy'
      ? `disk: ${gb(available)} free (measured) — healthy; cleanup below ${gb(PRESSURE_BYTES)}, reserve ${gb(RESERVE_BYTES)}`
      : !admissionBlocked
        ? `disk: ${gb(available)} free (measured) — cleanup below ${gb(PRESSURE_BYTES)}; new work allowed at ${gb(ADMISSION_BYTES)}`
        : `disk: ${gb(available)} free (measured) — below ${gb(ADMISSION_BYTES)}: new sessions, deploys and Docker starts wait`);
  if (cleanup) lines.push(cleanupLine(cleanup, { available }));
  if (status !== 'healthy' && cooldownUntil) lines.push(`disk: next pass after ${minute(cooldownUntil)}`);
  return {
    available_bytes: available, status, pressure: status === 'pressure', admission_blocked: admissionBlocked, cooldown_until: cooldownUntil,
    last_cleanup: last, shortfall_bytes: last && known ? Math.max(0, RECOVERY_BYTES - available) : null, last_refusal: state?.last_refusal || null,
    lease: state?.lease || null, admission_lease: state?.admission_lease || null, events: Array.isArray(events) ? events.length : 0, policy: POLICY, limitation: LIMITATION, lines, cleanup,
  };
}
