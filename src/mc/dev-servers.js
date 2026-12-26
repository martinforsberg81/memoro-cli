/**
 * `~/.memoro/mc/dev-servers/` — which dev server is running in which worktree.
 *
 * This is the cross-worktree inventory `mc-cut` removed on 2026-09-03 (#561),
 * back because it now has a reader. That distinction is the whole of the
 * argument, and the measurement that says so is `mc-dev-1`: in the month
 * `mc.log` covers, `mc dev` ran 565 times and **ten** of those were a person.
 * The other 555 were memoro's wrapper registering and unregistering into an
 * index nothing ever asked a question of. The decision file's own closing line
 * was *"if that need comes back it comes back with a person behind it"* — and
 * `mc test dev` is that person's verb. An index with one honest consumer is a
 * different object from an index with none, however identical the files look.
 *
 * Two things the old one did not do, and their absence is why it read as dead:
 *
 * - **Nothing reaped it.** It held 33 manifests when it was measured, the
 *   oldest from 2026-07-26, and not one had a live pid. `list` here sweeps
 *   what it reads, so the answer to "what is running" cannot be a list of
 *   things that are not. A registration whose pid is gone is not a server.
 * - **Nothing read it.** Fixed elsewhere, by `mc test dev`; named here because
 *   the next person to measure this directory should find the reason in the
 *   file rather than reconstruct it from a project log.
 *
 * The contract is not this module's to design. memoro's wrapper has spoken it
 * since 2026-08-29 and is not being changed to suit mc: `invokeMcDev`
 * (`scripts/lib/mc-dev-service.mjs`) probes with `mc dev list --json`, then
 * calls `mc dev <verb> <manifestPath> --json`. `docs/dev-server-protocol.md`
 * is the specification and it outlived the verb; the shape of a registered
 * file is `buildMcDevManifest`'s, read from the writer rather than from the
 * implementation that was deleted.
 *
 * Everything here is pure over the filesystem it is handed, so the rules can
 * be tested with a temporary directory and no dev server anywhere.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { isAbsolute, join, resolve, sep } from 'node:path';

import { writeJsonAtomic } from './atomic-write.js';
import {
  devQueuePath, joinQueue, leaveQueue, placeOf, queueOrder, readQueue, ticketView,
} from './dev-queue.js';
import {
  consumeReservation, devPoolPath, LockError, newReservation, PoolStateError, reservationFor, SLOT_LIMIT, slotCapOf, updateReservations,
} from './dev-reservations.js';
import { log } from './logger.js';
import { devServersRoot, shotSessionsDir } from './paths.js';
import { pidAlive } from './status-collect.js';

/** The only schema this mc understands. A manifest saying anything else is refused. */
export const DEV_SCHEMA_VERSION = 1;

/**
 * An instance id becomes a filename, so it may not be a path. `dev-<uuid>` is
 * what the wrapper writes; the pattern is wider than that and still cannot
 * contain a separator, a `..`, or anything a shell would read as a glob.
 */
const INSTANCE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;

/** Loopback only. A dev server reachable from the network is not a dev server. */
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

function text(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/** `b` is `a` itself or lives underneath it — with no string-prefix trap. */
function inside(parent, child) {
  const root = resolve(parent);
  const path = resolve(child);
  return path === root || path.startsWith(root.endsWith(sep) ? root : root + sep);
}

function loopback(value) {
  const raw = text(value);
  if (!raw) return false;
  try {
    return LOOPBACK_HOSTS.has(new URL(raw).hostname);
  } catch {
    return false;
  }
}

/** An argv is a list of non-empty strings, never a shell string. */
function argv(value) {
  return Array.isArray(value) && value.length > 0 && value.every((part) => text(part));
}

/**
 * What a manifest has to say before mc will keep a copy of it.
 *
 * The refusals are the protocol's, in its order: the schema it was written
 * against, an instance id that is a name rather than a path, a worktree that
 * is absolute, an endpoint on loopback, and a log and a source manifest that
 * stay inside the worktree they claim. A manifest that fails any of them is
 * refused with the reason — never normalised into something acceptable, which
 * would be mc deciding what a project meant.
 *
 * Plan identity (`profile`, `definition_fingerprint`, `start_argv`,
 * `resource_class`) is optional and carried through as it comes: the protocol
 * says an older manifest without it stays visible and simply never counts as
 * an exact match. Nothing here is that matcher.
 */
export function checkManifest(manifest, { sourcePath = null } = {}) {
  const problems = [];
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    return { ok: false, problems: ['not a JSON object'] };
  }
  if (manifest.schema_version !== DEV_SCHEMA_VERSION) {
    problems.push(`schema_version: ${DEV_SCHEMA_VERSION}, not ${JSON.stringify(manifest.schema_version)}`);
  }
  const instanceId = text(manifest.instance_id);
  if (!instanceId || !INSTANCE_ID.test(instanceId)) problems.push('instance_id: a name, not a path');
  if (!text(manifest.service)) problems.push('service: required');
  if (!text(manifest.session_name)) problems.push('session_name: required');

  const worktree = text(manifest.worktree_path);
  if (!worktree || !isAbsolute(worktree)) problems.push('worktree_path: an absolute path');

  const pid = Number(manifest.pid);
  if (!Number.isInteger(pid) || pid <= 0) problems.push('pid: a process id');

  if (!loopback(manifest.url)) problems.push('url: must be loopback');
  if (manifest.health_url !== undefined && manifest.health_url !== null && !loopback(manifest.health_url)) {
    problems.push('health_url: must be loopback');
  }

  const logPath = text(manifest.log_path);
  if (worktree && isAbsolute(worktree)) {
    if (logPath && !inside(worktree, logPath)) problems.push('log_path: must stay inside worktree_path');
    if (sourcePath && !inside(worktree, sourcePath)) {
      problems.push('the manifest itself must stay inside worktree_path');
    }
  }

  for (const name of ['stop', 'restart']) {
    const control = manifest.control?.[name];
    if (control !== undefined && control !== null && !argv(control.argv)) {
      problems.push(`control.${name}.argv: a list of arguments, never a shell string`);
    }
  }

  return problems.length ? { ok: false, problems } : { ok: true, problems: [] };
}

/** Where mc keeps its copy of one registration. */
export function registeredPath(instanceId, root = devServersRoot()) {
  return join(root, `${instanceId}.json`);
}

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * Take a copy of a manifest a wrapper has just written.
 *
 * The copy is mc's, not the project's: it carries `source_manifest_path` so an
 * unregister can find it by the same path the wrapper will hand back, and
 * `registered_at`/`updated_at` so a reader can tell a fresh registration from
 * one that has been re-registered under the same instance. Re-registering is
 * ordinary — a restart keeps the instance id — so it replaces rather than
 * refusing.
 */
export function registerManifest(sourcePath, { root = devServersRoot(), now = () => new Date(), lock = {} } = {}) {
  const path = resolve(sourcePath);
  if (!existsSync(path)) return { ok: false, reason: 'no-manifest', error: `no manifest at ${path}` };
  const manifest = readJson(path);
  if (!manifest) return { ok: false, reason: 'unreadable', error: `${path} is not JSON` };

  const checked = checkManifest(manifest, { sourcePath: path });
  if (!checked.ok) return { ok: false, reason: 'invalid', error: checked.problems.join('; '), problems: checked.problems };

  const target = registeredPath(manifest.instance_id, root);
  // The record and the reservation it fulfils change under one lock, so a
  // server is never counted twice (record and reservation) nor not at all.
  try {
    return updateReservations(devPoolPath(root), (held) => {
      const existing = readJson(target);
      const stamp = now().toISOString();
      const record = {
        ...manifest,
        source_manifest_path: path,
        registered_at: text(existing?.registered_at) || stamp,
        updated_at: stamp,
        // mc's own last use survives a re-registration: a restart is not a use.
        ...(text(existing?.last_used_at) ? { last_used_at: existing.last_used_at } : {}),
      };
      mkdirSync(root, { recursive: true, mode: 0o700 });
      writeJsonAtomic(target, record);
      // A re-registration fulfils only the reservation it names: matched by
      // service and worktree it could be another starter's.
      const { reservations, consumed } = existing && !manifest.reservation_id
        ? { reservations: held, consumed: null }
        : consumeReservation(held, manifest);
      return {
        reservations,
        result: {
          ok: true, instance_id: manifest.instance_id, path: target, replaced: Boolean(existing), ...(consumed ? { reservation: consumed } : {}),
        },
      };
    }, { lock });
  } catch (error) {
    if (error instanceof LockError || error instanceof PoolStateError) return { ok: false, reason: 'lock', error: error.message };
    throw error;
  }
}

/**
 * Record that mc used a server just now: `last_used_at` on mc's copy. What
 * makes a holder stale is mc's use, not the server's traffic — a browser tab
 * left open on a measure server touched it every minute for two hours on
 * 2026-10-19, its own idle clock never ran out, and two step sessions were
 * refused a slot behind it. Quiet when the record is gone: a server that left
 * has nothing to record.
 *
 * With `holder` (`leaseHolder`, dev-holder.js) the use is a lease: who took
 * the server — the session's kind, owner, name and pid — is written beside it,
 * with `held_since` kept while the same holder goes on using it. The page's
 * DEV section reads that, and nothing else, to say whose a server is.
 */
export function touchServer(instanceId, { root = devServersRoot(), now = () => new Date(), holder = null } = {}) {
  const target = registeredPath(instanceId, root);
  const record = readJson(target);
  if (!record) return false;
  const at = now().toISOString();
  const lease = holder ? {
    holder: { kind: holder.kind ?? null, owner: holder.owner ?? null, name: holder.name ?? null, pid: holder.pid ?? null },
    held_since: sameHolder(record.holder, holder) && text(record.held_since) ? record.held_since : at,
  } : {};
  writeJsonAtomic(target, { ...record, last_used_at: at, ...lease });
  return true;
}

function sameHolder(a, b) {
  return Boolean(a && b) && a.kind === b.kind && a.name === b.name && a.pid === b.pid;
}

/**
 * Forget a registration, named by the manifest the wrapper wrote.
 *
 * The source file is usually gone by now — an orderly shutdown unregisters
 * before it removes it — so the id is looked up in mc's own copies by
 * `source_manifest_path` when the source cannot be read. A shutdown that
 * cannot find its registration is not an error: the end state is the one
 * asked for either way, and reporting it as a failure would make every
 * double-stop look like a fault.
 */
export function unregisterManifest(sourcePath, { root = devServersRoot(), alive = pidAlive, lock = {} } = {}) {
  const path = resolve(sourcePath);
  try {
    return updateReservations(devPoolPath(root), () => {
      const fromSource = readJson(path);
      const instanceId = text(fromSource?.instance_id)
        || readRecords(root).find((record) => record.source_manifest_path === path)?.instance_id
        || null;
      if (!instanceId || !INSTANCE_ID.test(instanceId)) {
        return { result: { ok: true, instance_id: null, removed: false, reason: 'not-registered' } };
      }
      const target = registeredPath(instanceId, root);
      const record = readJson(target);
      if (!record) return { result: { ok: true, instance_id: instanceId, removed: false, reason: 'not-registered' } };
      // Shutdown asks before exit; SIGKILL also does not prove termination.
      // Keep the record (even if its source is removed) until the inventory
      // observes death. It must still occupy capacity and block replacement.
      if (alive(record.pid)) return { result: { ok: true, instance_id: instanceId, removed: false, reason: 'still-running' } };
      rmSync(target, { force: true });
      return { result: { ok: true, instance_id: instanceId, removed: true } };
    }, { lock });
  } catch (error) {
    if (error instanceof LockError || error instanceof PoolStateError) return { ok: false, reason: 'lock', error: error.message };
    throw error;
  }
}

/** Every file in the directory that parses, in a stable order. */
function readRecords(root) {
  let names = [];
  try {
    names = readdirSync(root).filter((name) => name.endsWith('.json')).sort();
  } catch {
    return [];
  }
  const records = [];
  for (const name of names) {
    const record = readJson(join(root, name));
    if (record && text(record.instance_id)) records.push({ ...record, registered_file: join(root, name) });
  }
  return records;
}

/**
 * What is running, and what only looks like it.
 *
 * `pidAlive` is the whole liveness test, and deliberately the only one: a tmux
 * session name and a `pgrep` pattern both lied on 2026-08-29, and mc has used
 * one test everywhere since. A record whose pid is gone is swept, because the
 * failure this inventory is best known for is answering a question about
 * running servers with a list of dead ones — 33 of them, none live, the oldest
 * six weeks old.
 *
 * Sweeping is what `reap: false` turns off, and the only caller that wants it
 * off is a test asking what the directory holds before the sweep.
 *
 * Each swept record is a death, and is logged as `dev-server-gone`: measured
 * 12–26 Sep 2026, 141 of 571 memoro dev-server starts died unexpectedly and
 * no log mc keeps recorded one of them, because this sweep removed the only
 * trace without a word.
 */
export function listServers({ root = devServersRoot(), reap = true, now = () => Date.now() } = {}) {
  const servers = [];
  const reaped = [];
  for (const record of readRecords(root)) {
    const live = pidAlive(record.pid);
    if (!live && reap) {
      rmSync(record.registered_file, { force: true });
      reaped.push(record.instance_id);
      const started = Date.parse(record.started_at ?? '');
      log('dev-server-gone', {
        instance_id: record.instance_id,
        service: record.service ?? null,
        worktree_path: record.worktree_path ?? null,
        server_pid: record.pid ?? null,
        started_at: record.started_at ?? null,
        age_s: Number.isFinite(started) ? Math.floor((now() - started) / 1000) : null,
      });
      continue;
    }
    const { registered_file: _file, ...rest } = record;
    servers.push({ ...rest, live });
  }
  return { servers, reaped };
}

/**
 * How many servers other than MAIN may run or be starting at once, and the
 * free-memory floor under which none starts.
 *
 * Two until 2026-11-03, then four, which counted neither `light` servers nor
 * starts that had not registered yet. Since 2026-11-05 it is a hard three
 * (`SLOT_LIMIT`, dev-reservations.js) of every resource class, starting ones
 * included; `MC_DEV_MAX_SERVERS` may lower it and never raise it.
 */
export const DEFAULT_MAX_SERVERS = SLOT_LIMIT;
export const DEFAULT_MIN_FREE_PERCENT = 15;

/**
 * How long a holder may go unused by mc before an admission that needs its
 * slot stops it (`MC_DEV_HOLDER_STALE_MINUTES`).
 */
export const DEFAULT_HOLDER_STALE_MINUTES = 5;

/**
 * The shared checkout's main server is mc's standing one (`mainCheckout`). It is
 * followed to main once mc has not used it for this long (`MC_DEV_MAIN_IDLE_SECONDS`):
 * an idle one is fast-forwarded and restarted, a busy one is served as it is.
 */
export const DEFAULT_MAIN_IDLE_SECONDS = 60;

/**
 * A kept browser (`mc shot dev --keep`) that stepped this recently holds its
 * server: nothing stops or restarts that server under it. A restart after that
 * is a rebase, which the browser gets as a dev session does after an edit.
 */
export const KEPT_HOLD_SECONDS = 60;

/** `MC_DEV_MAIN_IDLE_SECONDS`, or the default. */
export function mainIdleSecondsOf(env = process.env) {
  return Number(env.MC_DEV_MAIN_IDLE_SECONDS) || DEFAULT_MAIN_IDLE_SECONDS;
}

/**
 * Is `server` the shared checkout's main server? `main` is `{ worktree, service }`
 * (`mainCheckout`), or null for none. Matched by path and service both: only the
 * configured app service is MAIN, so the checkout's static server takes a slot,
 * and a checkout whose declaration names no service has no MAIN at all.
 */
export function isMainServer(server, main) {
  if (!main?.worktree || !main.service || !server?.worktree_path) return false;
  if (resolve(server.worktree_path) !== resolve(main.worktree)) return false;
  return server.service === main.service;
}

/**
 * When a kept browser last stepped on this server, in epoch ms, or null. The
 * browser writes `server_id` and `last_used` into its session file on every step
 * (`shot-session.js`); a file that does not parse is nobody's.
 */
export function keptStepAt(server, { dir = shotSessionsDir() } = {}) {
  let names = [];
  try {
    names = readdirSync(dir).filter((name) => /^s\d+\.json$/u.test(name));
  } catch {
    return null;
  }
  let latest = null;
  for (const name of names) {
    const session = readJson(join(dir, name));
    if (session?.server_id !== server.instance_id) continue;
    const at = Date.parse(session.last_used ?? '');
    if (Number.isFinite(at) && (latest === null || at > latest)) latest = at;
  }
  return latest;
}

/** Did a kept browser step on this server within KEPT_HOLD_SECONDS of `now`? */
export function keptHolds(server, { now = Date.now(), dir } = {}) {
  const at = keptStepAt(server, { dir });
  return at !== null && now - at < KEPT_HOLD_SECONDS * 1000;
}

/** When mc last used a server: `last_used_at`, else when it was registered or started. */
export function lastUsedAt(server) {
  for (const key of ['last_used_at', 'registered_at', 'started_at']) {
    const at = Date.parse(server?.[key] ?? '');
    if (Number.isFinite(at)) return at;
  }
  return null;
}

/** How often a waiting admission looks again, and how often it says so. */
const ADMIT_POLL_MS = 10_000;
const ADMIT_SAY_MS = 60_000;

/**
 * May one more server start? The whole rule, pure.
 *
 * Measured 12–26 Sep 2026 on this 8 GB machine: 141 of 571 memoro dev-server
 * starts died unexpectedly, and on 2026-09-26 seven registered servers sat
 * beside 6.8–8.2 GB of swap.
 *
 * In this order:
 *
 * - A live server for the asker's service and worktree is reused, not
 *   started again: `{ ok: true, reuse }`, which takes no slot.
 * - A reservation for them that has not registered yet is a start in
 *   progress: `reason: 'starting'`, so two callers for one worktree never
 *   start two servers.
 * - Memory: a machine already short is refused whatever the count, and an
 *   unknown `freePercent` skips the check rather than guessing.
 * - The cap: every live server that is not MAIN, of any resource class, and
 *   every reservation that is not MAIN and has no live server yet. MAIN takes
 *   no slot (`capped: false` for a request for it).
 *
 * A refusal on the cap names the holders mc may stop to make room, oldest use
 * first, in `evictable`: those mc last used before `staleBefore` (an epoch ms;
 * null names none) and that declare a stop command. A reservation is never
 * evictable: there is nothing to stop yet.
 */
export function admission({
  servers, reservations = [], service, worktree, cap, minFreePercent, freePercent, staleBefore = null, main = null, capped = true,
}) {
  const own = (servers || []).find((server) => server.live !== false && isOwn(server, { service, worktree }));
  if (own) return { ok: true, reuse: own.instance_id };
  const holders = holdersOf(servers, { main });
  const pending = pendingOf(servers, reservations, { main });
  const free = Number.isFinite(freePercent) ? freePercent : null;
  const starting = reservations.find((item) => reservationFor(item, { service, worktree }));
  if (starting) {
    return { ok: false, reason: 'starting', reservation: starting.id, holders, pending, free_percent: free, cap };
  }
  if (free !== null && free < minFreePercent) {
    return { ok: false, reason: 'memory', holders, pending, free_percent: free, cap };
  }
  if (capped && holders.length + pending.length >= cap) {
    const evictable = Number.isFinite(staleBefore)
      ? (servers || [])
        .filter((server) => holders.some((holder) => holder.instance_id === server.instance_id))
        .filter((server) => Array.isArray(server.control?.stop?.argv) && server.control.stop.argv.length)
        .filter((server) => { const at = lastUsedAt(server); return at !== null && at < staleBefore; })
        .sort((a, b) => lastUsedAt(a) - lastUsedAt(b))
        .map((server) => server.instance_id)
      : [];
    return {
      ok: false, reason: 'cap', holders, pending, free_percent: free, cap, ...(evictable.length ? { evictable } : {}),
    };
  }
  return { ok: true };
}

/** Whether `server` is the asker's own: the same worktree and service. */
function isOwn(server, { service, worktree }) {
  return Boolean(worktree && server.worktree_path && resolve(server.worktree_path) === resolve(worktree) && server.service === service);
}

/**
 * The live servers that take a slot, as a refusal names them: every one but
 * MAIN, whatever its `resource_class`. `last_used_at` is mc's last use of each
 * (`lastUsedAt`), so a waiter can see which holder is idle.
 */
export function holdersOf(servers, { main = null } = {}) {
  return (servers || [])
    .filter((server) => server.live !== false && !isMainServer(server, main))
    .map((server) => {
      const used = lastUsedAt(server);
      return {
        instance_id: server.instance_id,
        service: server.service,
        worktree_path: server.worktree_path,
        resource_class: server.resource_class ?? null,
        started_at: server.started_at ?? null,
        last_used_at: used === null ? null : new Date(used).toISOString(),
        url: server.url ?? null,
      };
    });
}

/**
 * The reservations that take a slot: not MAIN, and not yet a live server —
 * one that has registered is counted as the server, once.
 */
export function pendingOf(servers, reservations, { main = null } = {}) {
  const live = (servers || []).filter((server) => server.live !== false);
  return (reservations || [])
    .filter((item) => !item.main && !isMainServer({ worktree_path: item.worktree_path, service: item.service }, main))
    .filter((item) => !live.some((server) => reservationFor(item, { service: server.service, worktree: server.worktree_path })))
    .map((item) => ({
      reservation: item.id,
      service: item.service,
      worktree_path: item.worktree_path,
      created_at: item.created_at ?? null,
      pids: item.pids || [],
    }));
}

/**
 * Host memory available to start more work, or null when telemetry is unknown.
 * Linux uses MemAvailable (including reclaimable memory), not MemFree, from
 * /proc/meminfo; Darwin keeps its existing sysctl reading. Other platforms
 * are deliberately not probed.
 */
export function freeMemoryPercent(run = spawnSync, { platform = process.platform, readFile = readFileSync } = {}) {
  if (platform === 'linux') {
    try {
      const contents = String(readFile('/proc/meminfo', 'utf8'));
      const fields = new Map([['MemAvailable', []], ['MemTotal', []]]);
      for (const line of contents.split(/\r?\n/u)) {
        const name = /^(MemAvailable|MemTotal):/u.exec(line)?.[1];
        if (name) fields.get(name).push(line);
      }
      const parse = (name) => {
        const entries = fields.get(name);
        if (entries.length !== 1) return null;
        const match = /^\w+:\s+(\d+)\s+kB\s*$/u.exec(entries[0]);
        if (!match) return null;
        const value = Number(match[1]);
        return Number.isSafeInteger(value) ? value : null;
      };
      const available = parse('MemAvailable');
      const total = parse('MemTotal');
      if (available === null || total === null || total <= 0 || available < 0 || available > total) return null;
      const percent = 100 * available / total;
      return Number.isFinite(percent) ? percent : null;
    } catch {
      return null;
    }
  }
  if (platform !== 'darwin') return null;
  try {
    const asked = run('sysctl', ['-n', 'kern.memorystatus_level'], { encoding: 'utf8' });
    if (asked?.status !== 0) return null;
    const value = Number.parseInt(String(asked.stdout || '').trim(), 10);
    return Number.isInteger(value) ? value : null;
  } catch {
    return null;
  }
}

/**
 * Ask, and wait up to `waitSeconds` for a yes — in turn — and hold the slot.
 *
 * A yes is `{ ok: true, reservation }`: a reservation written in
 * `.pool/reservations.json` under the same lock that read the count, held by
 * `pid` until the server registers (which fulfils it) or until no process it
 * names is alive. Whoever spawns the server adds the child's pid
 * (`addReservationPid`) and passes the id on in `MC_DEV_ADMITTED`; whoever
 * gives up disowns it (`disownReservation`). A request whose service and
 * worktree already has a live server is `{ ok: true, reuse }` and reserves
 * nothing; one whose start is already in progress waits for it, unqueued, and
 * is then a reuse.
 *
 * A wait takes a ticket in `dev-queue.json` (`dev-queue.js`), and only the
 * ticket at the head is admitted when `admission` says yes; the others keep
 * waiting, told their place. A request that does not wait is not queued, and
 * is refused with reason `queue` while others wait, so it cannot overtake
 * them. A request for MAIN is not queued and takes no slot.
 *
 * The registry is read afresh on every turn, through `listServers`, so a
 * holder that died is swept rather than waited for. With `evict`, the head —
 * and only the head — stops a holder mc has not used for
 * `MC_DEV_HOLDER_STALE_MINUTES` (5) through its own stop command to make
 * room, one at a time, each tried once, never one a kept browser stepped on
 * within the last minute and never MAIN. A deploy's (`deploy`) and a gate
 * round's priority is a place in the queue, never a stopped server in use.
 *
 * A lock that cannot be taken, or a reservation file that does not parse, is
 * a refusal with reason `lock`: nothing is admitted on a guess.
 */
export async function admit({
  service, worktree, waitSeconds = 0, env = process.env, root, queueFile, sleep, now, onWaiting,
  freeMemory = freeMemoryPercent, logEvent = log, evict = false, stop = stopServer, pid = process.pid,
  main = null, sessionsDir = null, session = null, lock = {}, replacing = null, owner = null, alive = pidAlive, deploy = false,
} = {}) {
  const clock = now || (() => Date.now());
  const pause = sleep || ((ms) => new Promise((done) => { setTimeout(done, ms); }));
  const cap = slotCapOf(env);
  const minFreePercent = minFreePercentOf(env);
  const startedAt = clock();
  const deadline = startedAt + Math.max(0, Number(waitSeconds) || 0) * 1000;
  const waits = deadline > startedAt;
  const staleMs = (Number(env.MC_DEV_HOLDER_STALE_MINUTES) || DEFAULT_HOLDER_STALE_MINUTES) * 60_000;
  const registry = root || devServersRoot();
  const file = queueFile || devQueuePath(registry);
  const poolFile = devPoolPath(registry);
  // The session files a kept browser writes: the hold it puts on its server (`keptHolds`).
  const keptDir = sessionsDir || shotSessionsDir(env);
  // The main server takes no slot, and a request for it is not capped either.
  const mainRequest = isMainServer({ worktree_path: worktree, service }, main);
  const onSwept = (gone) => logEvent('dev-reservation-swept', {
    reservation: gone.id, service: gone.service ?? null, worktree_path: gone.worktree_path ?? null, pids: gone.pids ?? [],
  });
  const pool = (fn) => updateReservations(poolFile, (held) => fn(held, listServers({ root: registry }).servers), { onSwept, lock });
  // A server this admission replaces (`replacing`, an instance id) is the caller's own slot: it is neither
  // a server to reuse nor a holder to queue behind, so a restart is never made to wait for another worktree.
  const without = (list) => (replacing ? (list || []).filter((server) => server.instance_id !== replacing) : list);
  const tried = new Set();
  let said = null;
  let ticket = null;
  let placeAtJoin = null;
  // Turns taken. A yes on the first turn is no wait, and says 0 whatever the clock reads.
  let turn = 0;
  const waitedMs = () => (turn > 1 ? clock() - startedAt : 0);
  try {
    for (;;) {
      turn += 1;
      // The wrapper this admission is for (`owner`, its MC_DEV_OWNER_PID) has gone while it waited: nobody is
      // left to use the slot, so each poll says so and none is reserved.
      if (owner !== null && owner !== process.pid && !alive(owner)) {
        const verdict = {
          ok: false, reason: 'owner-gone', error: `owner pid ${owner} is gone`, holders: [], pending: [], free_percent: null, cap,
        };
        refused(logEvent, { service, worktree, verdict, standing: null });
        return verdict;
      }
      const snapshot = pool((held, servers) => ({ result: { held, servers } }));
      const own = without(snapshot.servers).find((server) => server.live !== false && isOwn(server, { service, worktree }));
      if (own) return { ok: true, reuse: own.instance_id, waited_ms: waitedMs() };
      const starting = snapshot.held.some((item) => reservationFor(item, { service, worktree }));
      // Where this request stands: null when it is not queued at all. The queue
      // orders the capped slots; MAIN takes none, and a start already in
      // progress for this worktree is waited on, not queued behind. A restart
      // (`replacing`) skips the queue even when memory is below the floor: the
      // slot it would wait for is the one it already holds, so there is nothing to queue for.
      let standing = null;
      if (!starting && !mainRequest && !replacing) {
        if (waits && !ticket) ticket = joinQueue({ file, pid, worktree, service, env, now: startedAt, session, deploy });
        let tickets = readQueue({ file });
        if (ticket && !tickets.some((item) => item.id === ticket.id)) {
          joinQueue({ file, pid, worktree, service, env, now: startedAt, id: ticket.id, session, deploy });
          tickets = readQueue({ file });
        }
        const at = clock();
        if (ticket) {
          const { place, of, order } = placeOf(ticket.id, tickets, at);
          standing = { place, of, order };
          if (placeAtJoin === null) placeAtJoin = place;
        } else if (tickets.length) {
          const order = queueOrder(tickets, at);
          standing = { place: order.length + 1, of: order.length + 1, order };
        }
      }
      const head = !standing || standing.place === 1;
      const free = freeMemory();
      // Count and reserve under one lock: nobody else can take the slot between.
      const { servers, asked } = pool((held, fresh) => {
        const verdict = admission({
          servers: without(fresh), reservations: held, service, worktree, cap, minFreePercent, freePercent: free,
          staleBefore: evict && head ? clock() - staleMs : null, main, capped: !mainRequest,
        });
        if (!verdict.ok || verdict.reuse) return { result: { servers: fresh, asked: verdict } };
        if (!head) {
          // A yes that is not this request's turn is a wait behind the queue.
          return {
            result: {
              servers: fresh,
              asked: {
                ok: false, reason: 'queue', holders: holdersOf(fresh, { main }), pending: pendingOf(fresh, held, { main }), free_percent: freeOrNull(free), cap,
              },
            },
          };
        }
        const reservation = newReservation({
          service, worktree, pid, main: mainRequest, session, now: clock(),
        });
        return { reservations: [...held, reservation], result: { servers: fresh, asked: { ok: true, reservation: reservation.id } } };
      });
      // A holder a kept browser stepped on within the last minute is not stopped under it.
      const victim = (asked.evictable || []).find((id) => !tried.has(id) && !keptHolds({ instance_id: id }, { now: clock(), dir: keptDir }));
      if (victim) {
        tried.add(victim);
        const server = servers.find((item) => item.instance_id === victim);
        const stopped = stop(server);
        logEvent(stopped.ok ? 'dev-server-stopped' : 'dev-server-evict-failed', {
          instance_id: victim,
          reason: 'stale-holder',
          service: server.service ?? null,
          worktree_path: server.worktree_path ?? null,
          unused_s: Math.round((clock() - lastUsedAt(server)) / 1000),
          for_worktree: worktree,
          ...(stopped.ok ? {} : { error: stopped.error }),
        });
        // Its wrapper unregisters on the way out; the next turn reads that.
        if (stopped.ok) await pause(ADMIT_POLL_MS);
        continue;
      }
      if (asked.ok) {
        if (said !== null) {
          logEvent('dev-server-admitted', {
            service,
            worktree_path: worktree,
            waited_s: Math.round((clock() - startedAt) / 1000),
            ...(placeAtJoin !== null ? { place_at_join: placeAtJoin } : {}),
            ...(asked.reuse ? { reuse: asked.reuse } : {}),
          });
        }
        return { ...asked, waited_ms: waitedMs() };
      }
      const verdict = {
        ...asked,
        ...(standing ? { place: standing.place, queue: standing.order.map((item) => ticketView(item, clock())) } : {}),
      };
      if (clock() >= deadline) {
        refused(logEvent, { service, worktree, verdict, standing });
        return verdict;
      }
      if (said === null || clock() - said >= ADMIT_SAY_MS) {
        said = clock();
        onWaiting?.(verdict);
      }
      await pause(ADMIT_POLL_MS);
    }
  } catch (error) {
    if (!(error instanceof LockError || error instanceof PoolStateError)) throw error;
    const verdict = { ok: false, reason: 'lock', error: error.message, holders: [], pending: [], free_percent: null, cap };
    refused(logEvent, { service, worktree, verdict, standing: null });
    return verdict;
  } finally {
    if (ticket) {
      try { leaveQueue(ticket.id, { file }); } catch { /* the ticket is swept when this pid is gone */ }
    }
  }
}

function refused(logEvent, { service, worktree, verdict, standing }) {
  logEvent('dev-server-refused', {
    service,
    worktree_path: worktree,
    reason: verdict.reason,
    holders: (verdict.holders || []).map((holder) => holder.instance_id),
    ...(verdict.pending?.length ? { pending: verdict.pending.map((item) => item.reservation) } : {}),
    free_percent: verdict.free_percent ?? null,
    ...(standing ? { place: standing.place } : {}),
    ...(verdict.error ? { error: verdict.error } : {}),
  });
}

function freeOrNull(value) {
  return Number.isFinite(value) ? value : null;
}

/** The free-memory floor `env` sets, as `admit` reads it. */
export function minFreePercentOf(env = process.env) {
  return Number(env.MC_DEV_MIN_FREE_PERCENT) || DEFAULT_MIN_FREE_PERCENT;
}

/**
 * A refusal as the sentence a person reads — the verb's and `mc test dev`'s.
 *
 * The way to free a slot is `mc test dev --stop` in the holder's worktree: mc
 * has no `mc dev stop`, and naming a verb that does not exist would send the
 * reader to an error.
 */
export function refusalText(verdict, { env = process.env } = {}) {
  const place = placeText(verdict);
  const at = place ? ` (${place})` : '';
  if (verdict.reason === 'memory') {
    return `only ${verdict.free_percent}% memory free (floor ${minFreePercentOf(env)}%)${at}`;
  }
  if (verdict.reason === 'queue') {
    return `${Math.max(0, (verdict.place ?? 1) - 1)} waiting ahead for a dev-server slot${at} — mc dev status shows the queue`;
  }
  if (verdict.reason === 'starting') {
    return `a server for this service and worktree is already starting (${verdict.reservation}) — wait for it and reuse it`;
  }
  if (verdict.reason === 'owner-gone') {
    return 'the process that asked for a dev-server slot is gone — nothing was reserved';
  }
  if (verdict.reason === 'lock') {
    return `could not take the dev-server pool lock, so nothing was admitted — ${verdict.error}`;
  }
  const pending = verdict.pending || [];
  const starting = pending.length ? ` and ${pending.length} starting (${pending.map((item) => `${item.reservation} for ${item.worktree_path}`).join(', ')})` : '';
  return `${verdict.holders.length} running${starting} of ${verdict.cap} dev-server slots${at} — ${holdersText(verdict)};`
    + ' stop one with mc test dev --stop in its worktree';
}

/** `place 2 of 3`, or null for a request that is not in the queue. */
export function placeText(verdict) {
  if (!Number.isInteger(verdict?.place)) return null;
  const of = Math.max(verdict.place, Array.isArray(verdict.queue) ? verdict.queue.length : 0);
  return `place ${verdict.place} of ${of}`;
}

/** `4 min ago`, `30 s ago`, `2 h ago`. */
export function agoText(at, now = Date.now()) {
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 60) return `${s} s ago`;
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  return `${Math.floor(s / 3600)} h ago`;
}

/** `<id> (<worktree>), …` — with `now`, and mc's last use of each: `<id> (<worktree>, used 4 min ago)`. */
export function holdersText(verdict, { now = null } = {}) {
  const holders = verdict?.holders || [];
  if (!holders.length) return 'no app server';
  return holders.map((holder) => {
    const used = Date.parse(holder.last_used_at ?? '');
    const when = now !== null && Number.isFinite(used) ? `, used ${agoText(used, now)}` : '';
    return `${holder.instance_id} (${holder.worktree_path}${when})`;
  }).join(', ');
}

/**
 * The waiting line `mc shot dev`, `mc test dev` and `mc dev admit` print at
 * once and then once a minute: the place, then who holds the servers and when
 * mc last used each one.
 */
export function waitingLine(verdict, { now = Date.now() } = {}) {
  const place = placeText(verdict);
  return `mc: waiting for a slot — ${place ? `${place}; ` : ''}held by ${holdersText(verdict, { now })}`;
}

/**
 * Stop a registered server — by asking the project, never by signalling
 * anything.
 *
 * The manifest carries `control.stop.argv`, which is the wrapper's own stop
 * command (`node scripts/dev.mjs --stop` in memoro's case). mc runs that and
 * nothing else: it holds an index and it does not own the process. A pid or an
 * occupied port has never been authority to signal anything here, and the
 * unregister is the wrapper's to do on the way out — which is how mc learns
 * the server is gone without being told.
 *
 * A refusal rather than a guess when the manifest has no stop command: a
 * server mc cannot stop politely is one a person stops themselves, and the
 * message says where.
 */
export function stopServer(server, deps = {}) {
  const runOne = deps.spawnSync || spawnSync;
  const argv = server?.control?.stop?.argv;
  if (!Array.isArray(argv) || !argv.length) {
    return {
      ok: false,
      error: `${server?.instance_id || 'that server'} declares no stop command — stop it where it was started`,
    };
  }
  const [command, ...args] = argv;
  const finished = runOne(command, args, {
    cwd: server.worktree_path,
    encoding: 'utf8',
    shell: false,
    timeout: Number(server.control.stop.timeout_ms) || 30_000,
  });
  return finished.status === 0
    ? { ok: true, instance_id: server.instance_id }
    : {
      ok: false,
      error: `${argv.join(' ')} exited ${finished.status}${finished.stderr ? `: ${String(finished.stderr).trim().split('\n').at(-1)}` : ''}`,
    };
}

/**
 * The live servers serving this directory or anything below it.
 *
 * By path segment, not by string prefix: `/a/memoro2` is not inside
 * `/a/memoro`, and closing one workarea must not stop its neighbour's server.
 */
export function serversUnder(path, { root = devServersRoot() } = {}) {
  const base = resolve(path);
  return listServers({ root }).servers.filter((server) => {
    if (!server.live || !server.worktree_path) return false;
    const where = resolve(server.worktree_path);
    return where === base || where.startsWith(base + sep);
  });
}

/** The working directory of a running process, as lsof reads it, or null when it cannot be read. */
export function processCwd(pid, { run = spawnSync } = {}) {
  try {
    const asked = run('lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-Fn'], { encoding: 'utf8', timeout: 5000 });
    if (asked?.status !== 0) return null;
    const line = String(asked.stdout || '').split('\n').find((item) => item.startsWith('n'));
    return line ? line.slice(1) : null;
  } catch {
    return null;
  }
}

/**
 * A registered server whose process runs somewhere other than its worktree:
 * `{ cwd }`, or null when it runs there or when that cannot be read — unknown
 * is trusted, as a manifest without built_from is.
 */
export function strayCwd(server, { cwdOf = processCwd } = {}) {
  if (!server?.pid || !server.worktree_path) return null;
  const cwd = cwdOf(server.pid);
  if (!cwd) return null;
  return real(cwd) === real(server.worktree_path) ? null : { cwd };
}

function real(path) {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

/**
 * Stop every server under a directory that is about to go away.
 *
 * A server outlives the work that wanted it otherwise: `git worktree remove`
 * never looked at the registry, and on 2026-09-26 this machine held seven
 * registered servers and a handful of orphans with swap at 8 GB. Each stop is
 * the manifest's own (`stopServer`) and each is logged, succeeded or not — the
 * caller decides what a failed stop means for the removal.
 */
export function stopServersUnder(path, { reason, root = devServersRoot(), stop = stopServer } = {}) {
  const stopped = [];
  const failed = [];
  for (const server of serversUnder(path, { root })) {
    let result;
    try { result = stop(server); } catch (error) { result = { ok: false, error: error?.message || String(error) }; }
    const ok = Boolean(result?.ok);
    log('dev-server-stopped', {
      instance_id: server.instance_id, service: server.service, worktree_path: server.worktree_path, reason, ok,
    });
    if (ok) stopped.push(server.instance_id);
    else failed.push({ instance_id: server.instance_id, error: result?.error || 'stop failed' });
  }
  return { stopped, failed };
}
