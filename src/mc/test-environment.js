/**
 * A running memoro to measure, and the suites that measure it.
 *
 * `mc test <repo> <pr>` reads a tree. Everything under it — the gate, the
 * nightly, the whole selection apparatus — answers questions about source
 * code, and there are questions source code cannot answer. Whether a module
 * graph links, whether a surface settles, whether a route still renders at 390
 * pixels: those need a server, and until now reaching one meant knowing
 * twenty scripts and eight environment variables, so in practice nobody asked
 * them outside their own laptop and nobody asked them of production at all.
 *
 * This module is the two halves of making that one command. **Which server** —
 * ensured for `dev`, declared for `prod` — and **which suites**, read from the
 * repository rather than remembered here. mc holds no list of memoro's script
 * names: `.mc/test.json` is memoro's to write and this is only its reader. The
 * same division `docs/dev-server-protocol.md` already draws for dev servers,
 * for the same reason — a list in the wrong repository is a list that goes
 * stale in silence.
 *
 * Nothing here runs by itself. Not at session launch, not in a round, not on a
 * timer: no runner step calls it and no page starts it. It costs minutes and a
 * browser, and it exists for the moments a person or a session is planning,
 * debugging or verifying and needs to see the running thing (Martin,
 * 2026-09-05). That is also why `dev` shares one server by default rather than
 * standing one up per worktree — ten lanes with ten wranglers is a machine
 * nobody can work on.
 */
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { closeSync, existsSync, readdirSync, readFileSync, rmSync, statSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

import { getSecret, setSecret, deleteSecret } from '../lib/keychain.js';
import { defaultRepos } from './brief-collect.js';
import { runTool } from './child-async.js';
import { run as runGit } from './git.js';
import {
  admit, isMainServer, KEPT_HOLD_SECONDS, keptHolds, lastUsedAt, listServers, mainIdleSecondsOf, processCwd, refusalText,
  stopServer, strayCwd, touchServer, waitingLine,
} from './dev-servers.js';
import { leaseHolder } from './dev-holder.js';
import { lastLinesOfFile, openOutput, verdictOfFile } from './gate-output.js';
import { addReservationPid, devPoolPath, disownReservation } from './dev-reservations.js';
import { KEYS_CHILD_FILE, readKeysChild } from './keys-run.js';
import { log } from './logger.js';
import { devServersRoot } from './paths.js';
import { pidAlive } from './status-collect.js';

/** Where a repository says what it may be measured with. */
export const DECLARATION_FILE = join('.mc', 'test.json');

/** Where it says how its dev server starts. */
export const DEV_DEFINITION_FILE = join('.mc', 'dev.json');

/**
 * Two windows, because a start has two stages and only one of them is a guess.
 *
 * Until the wrapper registers, mc knows nothing: the process may be building,
 * or it may have died on a bad `.dev.vars`. That window is short.
 *
 * Once it has registered, mc has been told the wrapper is alive and where it
 * intends to serve, and the only thing left is waiting. That window is long,
 * and it has to be: measured on 2026-09-05, a cold start in a worktree with
 * two other dev servers already running took **181 seconds** from spawn to
 * `Ready on http://127.0.0.1:8900` — CSS build, 283 migrations, then wrangler.
 * A 120-second ceiling reported that as a failure while the wrapper was
 * working perfectly, and the server answered a minute later.
 *
 * The long wait is not blind. Each turn checks the registered pid is still
 * alive, so a wrapper that dies fails in a second rather than in ten minutes.
 *
 * The first window is doubled once for a child that is alive. A wrapper mc
 * spawned that is still alive when the window lapses without having registered
 * is building, not gone: measured on 2026-10-18 at load 48–61, a memoro measure
 * server's css build alone took 483 seconds, and it became READY three minutes
 * after mc had given up. One extension, and only while the pid answers; a dead
 * child, or one whose pid mc does not know, gets the window it always had. Nothing
 * is stopped — a child still alive after both windows is named in the error.
 */
export const REGISTER_TIMEOUT_MS = 120_000;
export const READY_TIMEOUT_MS = 600_000;

/**
 * Read what the repository offers.
 *
 * Refused rather than repaired, and refused with the field: a declaration mc
 * half-understands is worse than none, because the half it dropped is the
 * suite nobody notices is missing. The shape is small on purpose — every
 * command is argv, so no line of this file is ever handed to a shell.
 */
export function readDeclaration(worktree) {
  const path = join(worktree, DECLARATION_FILE);
  if (!existsSync(path)) {
    return { ok: false, error: `${worktree} does not declare ${DECLARATION_FILE} — nothing here says what may be measured` };
  }
  let text = '';
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    return { ok: false, error: `${path}: ${error.message}` };
  }
  return parseDeclaration(text, path);
}

/**
 * Does this suite guard a deploy? Every suite does unless it says `gate: false`
 * (with a `gate_why`, which `parseDeclaration` requires). `mc deploy` runs and
 * counts the suites that gate; `mc test dev` and `mc test prod` run them all.
 */
export function isGate(suite) {
  return suite?.gate !== false;
}

/**
 * The declaration as text — the file in a worktree (`readDeclaration`) or what
 * `git show <commit>:.mc/test.json` printed — validated the same way. `label`
 * is what an error names: the path, or the commit and file.
 */
export function parseDeclaration(text, label = DECLARATION_FILE) {
  const path = label;
  let declaration = null;
  try {
    declaration = JSON.parse(text);
  } catch (error) {
    return { ok: false, error: `${path}: ${error.message}` };
  }
  if (declaration?.schema_version !== 1) {
    return { ok: false, error: `${path}: schema_version 1, not ${JSON.stringify(declaration?.schema_version)}` };
  }
  const suites = Array.isArray(declaration.suites) ? declaration.suites : [];
  if (!suites.length) return { ok: false, error: `${path}: no suites` };
  for (const suite of suites) {
    if (!suite?.name || !Array.isArray(suite.argv) || !suite.argv.length) {
      return { ok: false, error: `${path}: every suite needs a name and an argv` };
    }
    if (suite.argv.some((part) => typeof part !== 'string' || !part.trim())) {
      return { ok: false, error: `${path}: ${suite.name}'s argv is a list of arguments, never a shell string` };
    }
    // `gate: false` takes a suite out of what a deploy waits for, so it is said
    // with its reason or not at all: the reason is what a person reads later to
    // know whether the suite should come back.
    if (suite.gate !== undefined && typeof suite.gate !== 'boolean') {
      return { ok: false, error: `${path}: ${suite.name}'s gate is true or false, not ${JSON.stringify(suite.gate)}` };
    }
    if (suite.gate === false && (typeof suite.gate_why !== 'string' || !suite.gate_why.trim())) {
      return { ok: false, error: `${path}: ${suite.name} declares gate: false and no gate_why — say why it does not guard a deploy` };
    }
  }
  // What the repository says does not work against a local server — a
  // weather key nobody has on a laptop, media served from production and
  // blocked by the local origin's policy. Not a list of reds to explain
  // away: `mc test dev` is not production and is not asked to be (Martin,
  // 2026-09-06). It is told, once, at the top of a dev round.
  const gaps = declaration.environments?.dev?.not_in_dev;
  if (gaps !== undefined) {
    if (!Array.isArray(gaps) || gaps.some((gap) => !gap?.name || !gap?.why
      || typeof gap.name !== 'string' || typeof gap.why !== 'string')) {
      return { ok: false, error: `${path}: environments.dev.not_in_dev is a list of { name, why }` };
    }
  }
  return { ok: true, declaration };
}

/** The dev gaps a declaration names, as lines a person reads once. */
export function notInDev(declaration) {
  return (declaration?.environments?.dev?.not_in_dev || []).map((gap) => `${gap.name} — ${gap.why}`);
}

/** What a caller says when `sharedWorktree` has none to give. */
export const NO_SHARED_WORKTREE = 'no memoro checkout to serve — ~/mc/self/memoro is missing';

/**
 * The worktree `mc test dev` shares by default: memoro's `checkout` on main
 * (repos.js) — `~/mc/self/memoro`, or `~/memoro` before the move. Null in a
 * bare layout without `self/memoro`; the caller says `NO_SHARED_WORKTREE`.
 */
export function sharedWorktree(env = process.env) {
  return defaultRepos(env).find((repo) => repo.name === 'memoro')?.checkout || null;
}

/**
 * The shared checkout as mc's main server: `{ worktree, service }`, where the
 * service is the app service its own declaration names (null when it names none,
 * and the path alone then says what is main). Null when there is no checkout.
 */
export function mainCheckout(env = process.env) {
  const worktree = sharedWorktree(env);
  if (!worktree) return null;
  const read = readDeclaration(worktree);
  return { worktree, service: read.ok ? serviceFor(read.declaration, 'app') : null };
}

/**
 * Fast-forward the shared checkout to origin/main when it is clean and on main
 * or on no branch, and say why not otherwise: `{ moved: true, from, to }` or
 * `{ moved: false, why }`, with `refused` when the checkout itself holds it back
 * (on another branch, dirty, diverged).
 *
 * On no branch is how the checkout follows main where it cannot be on it: a
 * repository kept bare with linked worktrees gives `main` to one worktree, the
 * deploy's, and git refuses the branch to a second (the server, 2026-11-15: the
 * shared checkout stood a week behind and the deploy's suites could not run). A
 * detached HEAD that origin/main descends from is fast-forwarded the same way.
 *
 * Nothing else in mc fast-forwards `~/mc/self/memoro`. Deploy and language
 * fast-forward their own checkouts under mc's home, and `repo-merge` pulls mc's
 * installation, so a main server would serve the tree it was first started on for
 * ever. Only ever a fast-forward, never over local work. A fetch that fails
 * (offline) leaves origin/main where it last was.
 */
export function followMain(worktree, deps = {}) {
  const git = deps.git || ((args) => runGit(worktree, args));
  const branch = String(git(['branch', '--show-current']).stdout || '').trim();
  if (branch && branch !== 'main') return { moved: false, refused: true, why: `on ${branch}, not main or a detached commit of it` };
  const dirty = git(['status', '--porcelain']);
  if (dirty.status !== 0) return { moved: false, why: 'git status failed' };
  if (String(dirty.stdout || '').trim()) return { moved: false, refused: true, why: 'uncommitted changes' };
  git(['fetch', '--quiet', 'origin', 'main']);
  const before = String(git(['rev-parse', 'HEAD']).stdout || '').trim();
  const target = String(git(['rev-parse', 'origin/main']).stdout || '').trim();
  if (!before || !target) return { moved: false, why: 'no origin/main to follow' };
  if (before === target) return { moved: false, why: 'already at origin/main' };
  if (git(['merge', '--ff-only', 'origin/main']).status !== 0) return { moved: false, refused: true, why: 'not a fast-forward' };
  return { moved: true, from: before.slice(0, 10), to: target.slice(0, 10) };
}

/**
 * Why the main server may not be restarted now, or null when it may be: a kept
 * browser stepped on it within KEPT_HOLD_SECONDS, or mc used it within
 * `idleMs`. A held server is served as it is, and the answer says so.
 */
export function mainHold(server, { now, idleMs, dir } = {}) {
  if (keptHolds(server, { now, dir })) return 'kept';
  const used = lastUsedAt(server);
  if (used !== null && now - used < idleMs) return 'busy';
  return null;
}

/**
 * The worktree the caller is standing in, or null.
 *
 * `--here` is for the session that wants to see its own unmerged change in the
 * app, which the shared server cannot show it — the shared server serves main.
 * A worktree is what git says it is, not what the path looks like.
 */
export function callerWorktree(cwd = process.cwd(), deps = {}) {
  const git = deps.git || ((args) => runGit(cwd, args));
  const asked = git(['rev-parse', '--show-toplevel']);
  if (asked.status !== 0) return null;
  const path = String(asked.stdout || '').trim();
  return path ? resolve(path) : null;
}

/**
 * A live server already serving this worktree, or null.
 *
 * Since the static tier, a worktree can have two: the Worker and the file
 * server the harness suites measure against. They register through the same
 * protocol and differ in `service`, so a caller that means one of them says
 * which. A caller that says nothing gets whichever is live — the reading
 * `mc test dev --stop` and the page had before, kept for them.
 */
export function servingWorktree(worktree, { root, service = null } = {}) {
  const { servers } = listServers(root ? { root } : {});
  return servers.find((server) => server.live
    && resolve(server.worktree_path) === resolve(worktree)
    && (!service || server.service === service)) || null;
}

/** Every live server for this worktree, whatever it serves. */
export function serversFor(worktree, { root } = {}) {
  const { servers } = listServers(root ? { root } : {});
  return servers.filter((server) => server.live && resolve(server.worktree_path) === resolve(worktree));
}

/**
 * Which tier a suite is measured against.
 *
 * `server: "static"` is the repository saying this suite never talks to the
 * app — it stubs its own document and imports the module graph — and may be
 * served files by something that is not the Worker. Anything else is the app.
 * Read here and nowhere else, so that "what does static mean" has one answer.
 */
export function tierOf(suite) {
  return suite?.server === 'static' ? 'static' : 'app';
}

/** The service the declaration names for a tier, or null when it names none. */
export function serviceFor(declaration, tier) {
  const dev = declaration?.environments?.dev || {};
  if (tier === 'static') return dev.static_service || null;
  return dev.service || null;
}

/**
 * The argv a worktree's dev definition says starts its server.
 *
 * Read from `.mc/dev.json`, which is argv-only by design so that mc never
 * evaluates a shell command while planning one. The profile is the
 * declaration's, and `agent` in practice — the light one, without containers,
 * because this is a measurement and not the whole product.
 */
export function startArgvFor(worktree, declaration, { service: wanted = null } = {}) {
  const path = join(worktree, DEV_DEFINITION_FILE);
  if (!existsSync(path)) return { ok: false, error: `${worktree} does not declare ${DEV_DEFINITION_FILE}` };
  let definition = null;
  try {
    definition = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    return { ok: false, error: `${path}: ${error.message}` };
  }
  const serviceName = wanted || declaration?.environments?.dev?.service || definition.default_service;
  const service = definition.services?.[serviceName];
  if (!service) return { ok: false, error: `${path}: no service ${serviceName}` };
  // The declaration's profile is about the app service; another service —
  // the static tier — runs its own default.
  const declared = !wanted || wanted === declaration?.environments?.dev?.service;
  const profileName = (declared && declaration?.environments?.dev?.profile) || service.default_profile;
  const profile = service.profiles?.[profileName];
  if (!profile) return { ok: false, error: `${path}: ${serviceName} has no profile ${profileName}` };
  const argv = profile.start?.argv;
  if (!Array.isArray(argv) || !argv.length || argv.some((part) => typeof part !== 'string')) {
    return { ok: false, error: `${path}: ${serviceName}/${profileName} has no start argv` };
  }
  // The protocol has always let a profile say how long registering may take.
  // The Worker never declared one and gets the long window below; the static
  // tier says fifteen seconds, and fifteen seconds is what it gets.
  const declaredMs = Number(profile.readiness?.timeout_ms);
  return {
    ok: true,
    argv,
    service: serviceName,
    profile: profileName,
    resourceClass: profile.resource_class || null,
    registerTimeoutMs: Number.isFinite(declaredMs) && declaredMs > 0 ? declaredMs : null,
  };
}

/**
 * Has the worktree moved on from the tree a running service was built from?
 *
 * The measurement fixture serves a startup snapshot: workerd reads `public/`
 * once, and a module that arrives on disk afterwards answers 404 until the
 * fixture is started again. On 2026-09-06 a shared checkout was fast-forwarded
 * under a fixture that had been up since 07:43; two modules landed with it,
 * and `msr-core` reported the app's module graph as broken for an hour. A
 * service that says what it was built from (`built_from.commit` in its
 * manifest) is compared with the worktree's HEAD, and a mismatch is a reason
 * to start over. A service that says nothing is trusted as before.
 */
export function builtFromMoved(server, worktree, deps = {}) {
  const was = String(server?.built_from?.commit || '').trim();
  if (!was) return null;
  const git = deps.git || ((args) => runGit(worktree, args));
  const asked = git(['rev-parse', 'HEAD']);
  if (asked.status !== 0) return null;
  const now = String(asked.stdout || '').trim();
  if (!now || now === was) return null;
  return { was: was.slice(0, 10), now: now.slice(0, 10) };
}

/**
 * The same question for a change nobody committed: workerd reads the tree
 * once, at start, so a file edited afterwards is not what it serves — and a
 * session measuring its own fix measured the code before it (2026-10-15, a
 * CSS rule that "did nothing" until the server was restarted by hand). Any
 * file git reports as changed or new whose mtime is after the server's
 * `started_at` is a reason to start over. Only a service that says what it was
 * built from (`built_from`) is asked; one that says nothing is trusted.
 *
 * An edit undone after start leaves a clean file and no newer mtime behind
 * (2026-10-16: a CSS rule reverted with `git checkout` went on being served).
 * A service that also lists what was dirty when it started
 * (`built_from.dirty`) is therefore stale when a path that was dirty then is
 * clean now, or when a path is deleted now that was not dirty then — a
 * deletion has no mtime to read either. Without the list those cannot be told
 * apart from a tree that never changed, and are trusted as before.
 */
export function editedSince(server, worktree, deps = {}) {
  if (!server?.built_from) return null;
  const startedMs = Date.parse(server.started_at || '');
  if (!Number.isFinite(startedMs)) return null;
  const git = deps.git || ((args) => runGit(worktree, args));
  const asked = git(['status', '--porcelain=v1', '-z', '--untracked-files=normal']);
  if (asked.status !== 0) return null;
  const stat = deps.statSync || statSync;
  const was = String(server.built_from.commit || '').slice(0, 10);
  const dirtyAtStart = Array.isArray(server.built_from.dirty) ? new Set(server.built_from.dirty) : null;
  const dirtyNow = new Set();
  const entries = String(asked.stdout || '').split('\0').filter(Boolean);
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index];
    const code = entry.slice(0, 2);
    const path = entry.slice(3);
    dirtyNow.add(path);
    // A rename carries its old path as the next entry; only the new one is on disk.
    if (code.includes('R') || code.includes('C')) {
      if (entries[index + 1]) dirtyNow.add(entries[index + 1]);
      index += 1;
    }
    if (code.includes('D')) {
      if (dirtyAtStart && !dirtyAtStart.has(path)) return { was, now: `${path} deleted`, edited: path };
      continue;
    }
    try {
      if (stat(join(worktree, path)).mtimeMs > startedMs) return { was, now: `${path} edited`, edited: path };
    } catch {
      // Gone between status and stat: not served either way.
    }
  }
  for (const path of dirtyAtStart ?? []) {
    if (!dirtyNow.has(path)) return { was, now: `${path} reverted`, edited: path };
  }
  return null;
}

/**
 * A dev server for this worktree — the one already there, or a new one.
 *
 * Or a new one in place of the one there, when the checkout has moved on from
 * what that one was built from — see `builtFromMoved`.
 *
 * Reuse is decided by the inventory, not by a port answering: a URL that
 * responds says something is serving, never that it is serving *this*
 * worktree, and on a machine running four lanes those are different servers
 * with the same shape. `mc dev`'s registry is the only thing that knows which
 * is which, and this is the reader it was brought back for.
 *
 * Starting one is the project's own command, run with `shell: false`, detached
 * so it outlives this process the way a dev server should. mc then waits for
 * the wrapper to register itself and for its health endpoint to answer — both,
 * because a registration is a claim and a 200 is the evidence, and each gets
 * its own window: see REGISTER_TIMEOUT_MS and READY_TIMEOUT_MS.
 *
 * A registration whose process runs in another directory (`strayCwd`) is
 * refused, never reused and never stopped: it is somebody's server, and only a
 * person knows whose.
 */
export async function ensureDevServer(worktree, declaration, deps = {}) {
  const cancellation = {};
  try { return await ensureDevServerInner(worktree, declaration, deps, cancellation); }
  catch (error) {
    if (deps.signal?.aborted) cancellation.cleanup?.();
    throw error;
  }
}

async function ensureDevServerInner(worktree, declaration, deps, cancellation) {
  const { signal } = deps;
  signal?.throwIfAborted();
  const now = deps.now || (() => Date.now());
  const sleep = async (ms) => {
    signal?.throwIfAborted();
    if (deps.sleep) await deps.sleep(ms);
    else await delay(ms, undefined, signal ? { signal } : {});
    signal?.throwIfAborted();
  };
  const fetchImpl = deps.fetch || fetch;
  const readyMs = deps.readyTimeoutMs ?? READY_TIMEOUT_MS;
  const root = deps.root;
  // Which of the worktree's services. Unnamed means the app, as it always did.
  const service = deps.service || serviceFor(declaration, 'app');

  const running = servingWorktree(worktree, { root, service });
  const stray = running ? strayCwd(running, { cwdOf: deps.processCwd || processCwd }) : null;
  if (stray) {
    log('dev-server-stray', {
      instance_id: running.instance_id, service: running.service ?? null, worktree_path: running.worktree_path ?? null, server_pid: running.pid ?? null, cwd: stray.cwd,
    });
    return { ok: false, error: `${running.instance_id} is registered for ${worktree} but its process runs in ${stray.cwd} — not reused; mc dev stop ${running.instance_id}, then run this again` };
  }
  // The shared checkout's main server is mc's standing one. It is not restarted while a kept browser
  // stepped on it recently or mc used it within MC_DEV_MAIN_IDLE_SECONDS: it is served as it is, said so.
  // Otherwise, when idle, it is fast-forwarded to origin/main (clean and on main only), and the stale
  // check below restarts it if its HEAD has moved.
  const env = deps.env || process.env;
  // Who takes it: written on every use below, and on the queue ticket while it waits (dev-holder.js).
  const holder = deps.holder !== undefined ? deps.holder : leaseHolder({ env, verb: deps.holderVerb || 'mc', ...(deps.ps ? { ps: deps.ps } : {}) });
  const main = deps.main !== undefined ? deps.main : mainCheckout(env);
  const isMain = isMainServer({ worktree_path: worktree, service }, main);
  const idleMs = mainIdleSecondsOf(env) * 1000;
  if (isMain && running) {
    const hold = mainHold(running, { now: now(), idleMs, dir: deps.sessionsDir });
    if (hold) {
      (deps.touchServer || touchServer)(running.instance_id, { ...(root ? { root } : {}), holder });
      return {
        ok: true, server: running, started: false, held: { reason: hold, stale: builtFromMoved(running, worktree, deps), idle_seconds: idleMs / 1000 },
        waited_ms: 0,
      };
    }
  }
  // `deps.pin`: the caller has placed the checkout where it wants it (`mc deploy`'s gate, at the commit it
  // will ship) and this ensure serves that tree — it never follows main, which would move it.
  const follow = isMain && !deps.pin ? followMain(worktree, deps) : null;
  const followed = follow?.moved ? { from: follow.from, to: follow.to } : null;
  // Held back by the checkout itself: said, so a stale "how is it now" is not taken for main.
  const unfollowed = follow?.refused ? follow.why : null;
  let restartedFrom = null;
  let replacedHung = null;
  // The server this start replaces, when there is one. Its slot is the caller's: admission counts it as
  // theirs, and it is stopped only once admission has said yes, so a refused start leaves it running.
  let replacing = null;
  if (running && !(await answers(running, { fetch: fetchImpl, sleep, attempts: 2, delayMs: 2000, timeoutMs: 5000, signal }))) {
    // A live pid is not an answer. A server that is alive and does not answer
    // its health URL twice in a row is hung, and reusing it hands every suite
    // a connection that never comes back. Stopped through its own stop
    // command once its replacement is admitted, and started again below.
    log('dev-server-hung', {
      instance_id: running.instance_id, service: running.service ?? null, worktree_path: running.worktree_path ?? null, server_pid: running.pid ?? null,
    });
    replacing = running;
    replacedHung = running.instance_id;
  } else if (running) {
    const stale = builtFromMoved(running, worktree, deps) || editedSince(running, worktree, deps);
    if (!stale) {
      (deps.touchServer || touchServer)(running.instance_id, { ...(root ? { root } : {}), holder });
      return { ok: true, server: running, started: false, followed, unfollowed, waited_ms: 0 };
    }
    // The server is alive and it is this worktree's, and it is serving a tree
    // that is no longer here. Stopped through its own stop command, like
    // `--stop` would, once its replacement is admitted, and started again below.
    replacing = running;
    restartedFrom = stale;
  }
  // The one being replaced may still be registered for a moment while its
  // wrapper leaves; it is not the fresh one being waited for.
  const replaced = replacing ? replacing.instance_id : null;
  const fresh = () => serversFor(worktree, { root })
    .find((server) => server.service === service && server.instance_id !== replaced) || null;

  const start = startArgvFor(worktree, declaration, { service });
  if (!start.ok) return start;
  const registerMs = deps.registerTimeoutMs ?? start.registerTimeoutMs ?? REGISTER_TIMEOUT_MS;

  // Admission before the start, never after: at most three servers besides
  // MAIN, running or starting, light ones included, and none while memory is
  // short (`mc dev admit`). A yes is a reservation this process holds until
  // the server registers; the child is told it in MC_DEV_ADMITTED, so the
  // wrapper adopts that slot rather than asking for a second.
  const pool = devPoolPath(root || devServersRoot());
  const admitted = await (deps.admit || admit)({
    service: start.service,
    worktree,
    waitSeconds: deps.admitWaitSeconds ?? 900,
    env,
    // mc's own shot or suite may stop a holder mc has not used for five
    // minutes (`admit`); a server started by hand asks through `mc dev admit`, which never does.
    evict: true,
    root,
    sleep,
    now,
    onWaiting: deps.onWaiting,
    ...(deps.freeMemory ? { freeMemory: deps.freeMemory } : {}),
    main,
    sessionsDir: deps.sessionsDir,
    session: holder,
    deploy: deps.holderVerb === 'deploy',
    replacing: replaced,
  });
  if (!admitted.ok) return { ok: false, error: refusalText(admitted), refused: admitted, waited_ms: admitted.waited_ms ?? 0 };
  const reservation = admitted.reservation || null;
  const letGo = (pids) => {
    if (!reservation) return;
    try {
      disownReservation({ file: pool, id: reservation, pids });
    } catch (error) {
      // Held by a dead pid, it is swept on the next read; nothing more to do here.
      log('dev-reservation-disown-failed', { reservation, error: error.message });
    }
  };
  if (signal?.aborted) {
    letGo([process.pid]);
    signal.throwIfAborted();
  }

  // Admitted, so the server being replaced may go now: through its own stop command. A registration still
  // there after that is not a stop, and nothing is started over it.
  if (replacing) {
    const stopped = (deps.stopServer || stopServer)(replacing);
    if (!stopped.ok) {
      letGo([process.pid]);
      return { ok: false, waited_ms: admitted.waited_ms ?? 0, error: replacedHung
        ? `${replaced} is alive but does not answer ${replacing.health_url || replacing.url}, and it could not be stopped: ${stopped.error}`
        : `${replaced} serves ${restartedFrom.was}, the worktree is at ${restartedFrom.now}, and it could not be stopped: ${stopped.error}` };
    }
    if (serversFor(worktree, { root }).some((server) => server.instance_id === replaced)) {
      letGo([process.pid]);
      return { ok: false, waited_ms: admitted.waited_ms ?? 0, error: `${replaced} is still running after its stop command — nothing was started; mc dev stop ${replaced}, then run this again` };
    }
    if (restartedFrom) deps.onRestart?.(replacing, restartedFrom);
  }
  let server = null;
  let started = true;
  if (admitted.reuse) {
    // Another start for this worktree and service registered while this one
    // waited, or one was already up: taken, not started again.
    server = serversFor(worktree, { root }).find((item) => item.instance_id === admitted.reuse) || null;
    if (!server) return { ok: false, waited_ms: admitted.waited_ms ?? 0, error: `${admitted.reuse} was registered for ${worktree} and left before it could be reused` };
    started = false;
  } else {
    let child;
    // A failure must be attributed to a log changed by this attempt, never an older start.
    const beforeLog = newestLogTail(worktree);
    // Where keys-run writes the server's pid as it starts, and its exit as it leaves while the file is still
    // there. The wrapper's pid is not the server's, and a server can die while its wrapper lives (see keys-run.js).
    // Once this start has decided, the file is removed: nothing of it stays in the temp directory.
    const serverFile = join(deps.tmpDir || tmpdir(), `mc-keys-child-${randomUUID()}.json`);
    const forgetChild = () => {
      try { rmSync(serverFile, { force: true }); } catch (error) { log('dev-keys-child-remove-failed', { file: serverFile, error: error.message }); }
    };
    try {
      child = (deps.spawn || spawn)(process.execPath, [
        fileURLToPath(new URL('../mc-cli.js', import.meta.url)), 'keys', 'serve', ...start.argv,
      ], {
        cwd: worktree, detached: true, shell: false, stdio: 'ignore',
        env: { ...env, MC_DEV_ADMITTED: reservation || '', [KEYS_CHILD_FILE]: serverFile },
      });
      child.unref?.();
    } catch (error) {
      letGo([process.pid]);
      return { ok: false, waited_ms: admitted.waited_ms ?? 0, error: `${start.service} could not be started: ${error.message}` };
    }
    const stopStarting = () => {
      if (Number.isInteger(child?.pid) && child.exitCode == null && child.signalCode == null) {
        try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already gone; the stopper checks the group */ }
      }
      letGo([process.pid, child.pid]);
      forgetChild();
    };
    cancellation.cleanup = () => {
      // Registered servers have a stop protocol. Before registration the
      // wrapper and its children are ours and have no such protocol yet.
      try { if (server) (deps.stopServer || stopServer)(server); }
      finally { stopStarting(); }
    };
    try { if (child.pid) deps.onSpawn?.(child.pid); }
    catch (error) { stopStarting(); throw error; }

    // Stage one: has it said where it will serve? One window, and one more if the
    // wrapper spawned here is still alive when the first lapses — see REGISTER_TIMEOUT_MS.
    // Two processes are watched. The wrapper is the pid spawned here; its server is the
    // child that builds and serves, which keys-run records in `serverFile`. A wrapper can
    // outlive a dead server while a grandchild holds its stdio, so a server that is gone
    // will not register, whatever its wrapper is still doing.
    const alive = deps.pidAlive || pidAlive;
    const wrapperPid = Number.isInteger(child?.pid) ? child.pid : null;
    const wrapperGone = () => wrapperPid !== null && !alive(wrapperPid);
    const serverGone = () => {
      const record = readKeysChild(serverFile);
      return record && (record.exited || !alive(record.pid)) ? record : null;
    };
    // The child may create the server after this process has gone: it holds the slot too.
    if (reservation && wrapperPid !== null) {
      try {
        addReservationPid({ file: pool, id: reservation, pid: wrapperPid });
      } catch (error) {
        log('dev-reservation-hand-failed', { reservation, child_pid: wrapperPid, error: error.message });
      }
    }
    let registerBy = now() + registerMs;
    let extended = false;
    for (;;) {
      while (!server && now() < registerBy) {
        await sleep(1000);
        server = fresh();
        // A process that is gone will not register: the poll that sees it says so, not the end of the window.
        if (!server && (wrapperGone() || serverGone())) break;
      }
      if (server || extended || wrapperPid === null || wrapperGone() || serverGone()) break;
      extended = true;
      registerBy = now() + registerMs;
      const line = `mc: ${start.service} (pid ${wrapperPid}) is still starting after ${seconds(registerMs)}`
        + ` — waiting another ${seconds(registerMs)}; its log is under .wrangler/dev-server/logs/`;
      // Its own callback: `onWaiting` is handed admission verdicts, and a line
      // given to it reached `waitingLine` as a verdict and threw (2026-11-02).
      if (deps.onSlowStart) deps.onSlowStart(line);
      else process.stderr.write(`${line}\n`);
    }
    if (!server) {
      const gone = serverGone();
      const latest = newestLogTail(worktree);
      const tail = latest && (!beforeLog || latest.file !== beforeLog.file || latest.mtimeMs !== beforeLog.mtimeMs || latest.text !== beforeLog.text) ? latest : null;
      const logEnd = tail ? `; the end of ${tail.file}:\n${tail.text}` : ' — there is no log for this attempt under .wrangler/dev-server/logs/';
      const retry = async () => {
        if (deps._retryingStart) return null;
        deps.onRetry?.(`mc: ${start.service} exited before registration — starting once more after 5s`);
        await sleep(5000);
        const result = await ensureDevServer(worktree, declaration, { ...deps, _retryingStart: true });
        return { ...result, waited_ms: (admitted.waited_ms ?? 0) + (result.waited_ms ?? 0) };
      };
      const reason = tail?.reason;
      const lead = reason ? `${reason}\n` : (tail ? 'no start failed reason in this attempt’s log\n' : '');
      if (wrapperGone()) {
        // Gone, and it will not register: the slot is freed now, and the end of its log says why.
        letGo([process.pid, wrapperPid, ...(gone ? [gone.pid] : [])]);
        forgetChild();
        const retried = await retry();
        if (retried) return retried;
        return {
          ok: false, waited_ms: admitted.waited_ms ?? 0,
          error: lead + `${start.service} (pid ${wrapperPid}) exited before it registered for ${worktree}`
            + (gone ? ` — its server (pid ${gone.pid}) ${exitWord(gone)}` : '') + logEnd,
        };
      }
      if (gone) {
        // Its server is gone and will not register, but its wrapper is alive: the slot is freed, and the
        // wrapper is named, not stopped — mc does not stop a process it did not see leave.
        letGo([process.pid, ...(wrapperPid !== null ? [wrapperPid] : []), gone.pid]);
        forgetChild();
        const retried = await retry();
        if (retried) return retried;
        return {
          ok: false, waited_ms: admitted.waited_ms ?? 0,
          error: lead + `${start.service}'s server (pid ${gone.pid}) ${exitWord(gone)} before it registered for ${worktree}`
            + (wrapperPid !== null ? `; its wrapper (pid ${wrapperPid}) is still alive` : '') + logEnd,
        };
      }
      // Neither is known to have died: the window lapsed with what was spawned still there, or nothing recorded yet.
      // The slot stays held by a wrapper still alive, and goes when it does.
      letGo([process.pid]);
      const record = readKeysChild(serverFile);
      forgetChild();
      const silent = latest ? ` — the log has been silent for ${seconds(Math.max(0, now() - latest.mtimeMs))}` : '';
      return {
        ok: false, waited_ms: admitted.waited_ms ?? 0,
        error: `no ${start.service} registered for ${worktree} within ${seconds(registerMs)}`
          + ` — wrapper ${wrapperPid === null ? 'has no pid' : `pid ${wrapperPid} is alive`}`
          + `, ${record ? `server pid ${record.pid} is alive` : 'no server pid is recorded yet'}${silent}`
          + (wrapperPid !== null && extended ? ` (pid ${wrapperPid} is still alive and keeps its slot — mc dev stop it, or wait for it and run this again)` : '')
          + (latest ? `; its last lines, from ${latest.file}:\n${latest.text}` : ' — there is no log under .wrangler/dev-server/logs/'),
      };
    }
    // Registered: the record counts now, and the registration fulfilled the reservation.
    letGo([process.pid, ...(wrapperPid !== null ? [wrapperPid] : [])]);
    forgetChild();
  }
  deps.onRegistered?.(server);

  // Stage two: has it started answering? One attempt a turn — the loop is the
  // retry, and a server that is not up yet should not cost six seconds each
  // time round.
  const readyBy = now() + readyMs;
  while (now() < readyBy) {
    if (await answers(server, { fetch: fetchImpl, attempts: 1, signal })) {
      (deps.touchServer || touchServer)(server.instance_id, { ...(root ? { root } : {}), holder });
      return {
        ok: true, server, started, service: start.service, profile: start.profile, restartedFrom, replacedHung, followed, unfollowed,
        waited_ms: admitted.waited_ms ?? 0,
      };
    }
    // A wrapper that has died is not going to answer, and waiting ten minutes
    // to find that out is the wrong kind of patience.
    const still = fresh();
    if (!still) {
      return {
        ok: false, waited_ms: admitted.waited_ms ?? 0,
        error: `${worktree}'s ${start.service} (${server.instance_id}) stopped before it answered`
          + ' — its log is under .wrangler/dev-server/logs/',
      };
    }
    server = still;
    await sleep(2000);
  }
  return {
    ok: false, waited_ms: admitted.waited_ms ?? 0,
    error: `${worktree}'s ${start.service} registered as ${server.instance_id} but had not answered`
      + ` ${server.health_url || server.url} after ${seconds(readyMs)}`,
  };
}

/**
 * The app tier for a worktree, started if it is not up, with the lines a
 * person waits through — `mc test dev` and `mc shot dev` reach the same server
 * the same way. `json` keeps the progress off stdout, where a caller reads an
 * answer. Returns `{ ok, server, baseUrl }` or `{ ok: false, error }`.
 */
export async function ensureAppServer(worktree, declaration, {
  json = false, stdout = process.stdout, answer = process.stdout, deps = {},
} = {}) {
  // With `json` the answer is a JSON document on `answer`, and the progress lines go to `stdout`. They are
  // dropped only when `stdout` is that answer stream: a caller that sends progress to stderr
  // (`mc shot next`) gets the lines it waits through, as it does without `json`.
  const quiet = json && stdout === answer;
  // Its whole run on the injected clock: the slot wait from admission, the rest is the server's start (or finding it up).
  const clock = deps.clock || (() => performance.now());
  const started = clock();
  if (!quiet) stdout.write(`mc: a dev server for ${worktree}…\n`);
  const ensured = await (deps.ensureDevServer || ensureDevServer)(worktree, declaration, {
    ...deps,
    // A cold start is minutes — build, migrations, then wrangler — and
    // silence for three of them reads as a hang. Say the moment the wrapper
    // registers, which is when mc knows it is alive.
    onRegistered: quiet ? null : (registered) => stdout.write(
      `mc: ${registered.instance_id} is starting on ${registered.url} — waiting for it to answer\n`,
    ),
    // A full machine is a wait, not a failure — said once a minute with the
    // place in the queue and who holds the slots, so the wait has a name on it.
    onWaiting: quiet ? null : (verdict) => stdout.write(`${waitingLine(verdict, { now: (deps.now || Date.now)() })}\n`),
    // A wrapper still building when its register window lapses gets one more;
    // the line says so, on stdout with the others.
    onSlowStart: quiet ? null : (line) => stdout.write(`${line}\n`),
    onRetry: quiet ? null : (line) => stdout.write(`${line}\n`),
  });
  if (!ensured.ok) {
    const slotWaitMs = ensured.waited_ms ?? 0;
    return { ok: false, error: ensured.error, ...(ensured.refused ? { refused: ensured.refused } : {}),
      timing: { slot_wait_ms: slotWaitMs, server_ms: Math.max(0, clock() - started - slotWaitMs) } };
  }
  const { server } = ensured;
  const baseUrl = String(server.url).replace(/\/+$/u, '');
  if (!quiet) {
    if (ensured.followed) stdout.write(`mc: fast-forwarded the shared checkout ${ensured.followed.from} → ${ensured.followed.to} (origin/main)\n`);
    if (ensured.unfollowed) stdout.write(`mc: the shared checkout was not fast-forwarded — ${ensured.unfollowed}; serving what it holds\n`);
    if (ensured.held) stdout.write(`${heldLine(ensured)}\n`);
    if (ensured.replacedHung) {
      stdout.write(`mc: ${ensured.replacedHung} was alive but not answering — started a fresh one, ${baseUrl} (${server.instance_id})\n`);
    } else if (ensured.restartedFrom) {
      stdout.write(ensured.restartedFrom.edited
        ? `mc: ${ensured.restartedFrom.now} after the server started — started a fresh one, ${baseUrl} (${server.instance_id})\n`
        : `mc: the checkout moved (${ensured.restartedFrom.was} → ${ensured.restartedFrom.now}) — started a fresh one, ${baseUrl} (${server.instance_id})\n`);
    } else {
      stdout.write(ensured.started
        ? `mc: started one — ${baseUrl} (${server.instance_id})\n`
        : `mc: ${baseUrl} was already serving it (${server.instance_id})\n`);
    }
  }
  const slotWaitMs = ensured.waited_ms ?? 0;
  const serverMs = Math.max(0, clock() - started - slotWaitMs);
  return { ok: true, server, baseUrl, ...(deps.signal ? { started: ensured.started } : {}), timing: { slot_wait_ms: slotWaitMs, server_ms: serverMs } };
}

/** The line a held main server says: why it was not restarted, and what it serves against the checkout. */
function heldLine({ server, held }) {
  const why = held.reason === 'kept'
    ? `a kept browser stepped on it in the last ${KEPT_HOLD_SECONDS} s`
    : `it was used in the last ${Math.round(held.idle_seconds)} s`;
  const behind = held.stale ? ` — it serves ${held.stale.was}, the checkout is at ${held.stale.now}, and it follows main once idle` : '';
  return `mc: ${server.instance_id} is served as it is, not restarted: ${why}${behind}`;
}

function seconds(ms) {
  const value = Math.round(ms / 1000);
  return value >= 120 ? `${Math.round(value / 60)} minutes` : `${value}s`;
}

/** How a server's exit reads in an error: its code, the signal that ended it, or that nothing recorded it. */
function exitWord(record) {
  if (!record.exited) return 'is gone with no exit recorded';
  if (record.exit !== null) return `exited with code ${record.exit}`;
  return `was killed by ${record.signal ?? 'a signal'}`;
}

/**
 * The end of the newest log a worktree's dev server wrote, or null when it wrote none. The last
 * twenty lines: what a wrapper printed on its way out is the reason its start failed.
 */
export function newestLogTail(worktree, { lines = 20 } = {}) {
  const dir = join(worktree, '.wrangler', 'dev-server', 'logs');
  let names = [];
  try {
    names = readdirSync(dir);
  } catch {
    return null;
  }
  const files = [];
  for (const name of names) {
    const path = join(dir, name);
    try {
      const stat = statSync(path);
      if (stat.isFile()) files.push({ path, mtimeMs: stat.mtimeMs });
    } catch {
      // Gone between listing and stat: not a log any more.
    }
  }
  files.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const newest = files[0];
  if (!newest) return null;
  try {
    const all = readFileSync(newest.path, 'utf8').trimEnd().split('\n');
    const text = all.slice(-lines).join('\n');
    return { file: newest.path, text, mtimeMs: newest.mtimeMs, reason: all.findLast((line) => line.includes('start failed:')) };
  } catch {
    return null;
  }
}

/**
 * Is it still there?
 *
 * Asked before a measurement and again after one, because a dev server can
 * leave in the middle of a long run — memoro's own guidance says so, and it
 * happened on the first full round this verb ever ran: the worker exited at
 * 17:24:41 with `worker exited unexpectedly`, and the six suites after it all
 * reported red on `ERR_CONNECTION_REFUSED`. Six red suites and a broken
 * measurement look identical in a log, and the broken one is worse, because
 * somebody acts on it.
 *
 * Three attempts, not one, and the second reason is the mirror of the first.
 * A single probe wrote the opposite lie on the very next round: the server was
 * up the whole time — 200 on the port, its log still filling — and one request
 * that did not come back while a browser matrix hammered it condemned nine
 * suites as never-run. A check that decides a server is dead has to be at
 * least as reliable as the server it is judging, and it gets a timeout,
 * because a probe that hangs reports nothing rather than something wrong.
 */
export async function answers(server, deps = {}) {
  const fetchImpl = deps.fetch || fetch;
  const { signal } = deps;
  const sleep = deps.sleep || ((ms) => delay(ms, undefined, signal ? { signal } : {}));
  const attempts = deps.attempts ?? 3;
  const delayMs = deps.delayMs ?? 2000;
  const timeoutMs = deps.timeoutMs ?? 10_000;
  const url = server.health_url || `${String(server.url).replace(/\/+$/u, '')}/api/version`;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    signal?.throwIfAborted();
    try {
      const timeout = AbortSignal.timeout(timeoutMs);
      const response = await fetchImpl(url, { cache: 'no-store', signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
      signal?.throwIfAborted();
      if (response.ok) return true;
    } catch {
      signal?.throwIfAborted();
      // Fall through to the next attempt.
    }
    if (attempt < attempts) await sleep(delayMs);
  }
  return false;
}

/**
 * The environment the suites are handed.
 *
 * One variable points every suite at the server, because memoro's suites now
 * read one — `MEMORO_BASE_URL`, the name thirty-five of its scripts already
 * used. The per-suite variables still win where they are set, and mc does not
 * unset them: a person who has pointed one matrix somewhere on purpose has
 * said something, and a tool that silently overrides it is a tool they cannot
 * use.
 *
 * The account link is built only when the repository says a suite needs one
 * and the token is in the environment. mc never stores it, never reads it out
 * of a file and never prints it: it is a production login, it belongs to the
 * shell that has it, and the whole of mc's part is passing it through.
 *
 * And it is built only for a server that can honour it. The token is a login
 * to production; a loopback server has a different door — memoro's is
 * `/dev/login?account=seeded`, which its write smoke takes when no link is
 * set. The first full round on the two tiers (2026-09-06) handed the
 * production link to the local fixture, and the smoke reported 404 with a
 * question about `TEST_ACCOUNT_ENABLED` — a red about a token that had no
 * business being there. Against loopback mc sets no link and the suite finds
 * its own way in. A link a person exported themselves is still theirs.
 */
export function suiteEnv({
  declaration, baseUrl, env = process.env, needsAccount = false,
}) {
  const next = { ...env, [declaration.base_url_env || 'MEMORO_BASE_URL']: baseUrl };
  const account = declaration.account;
  if (isLoopback(baseUrl)) {
    // Do not hand a local script a production credential even as an unused
    // variable. An explicitly supplied link still belongs to the caller.
    if (account?.token_env) delete next[account.token_env];
    return next;
  }
  if (!needsAccount || !account?.token_env || !account?.url_env) return next;
  if (next[account.url_env]) return next;
  const token = String(env[account.token_env] || '').trim();
  if (token) next[account.url_env] = managedAccountLink(baseUrl, account, token);
  return next;
}

/** The declaration names an in-process fragment handoff, never a request path. */
export function managedAccountLink(baseUrl, account, token) {
  const route = account?.route || '/demo#';
  if (!route.startsWith('/') || !route.endsWith('#') || route.slice(0, -1).includes('#') || route.startsWith('//')) {
    throw new Error('The test-account declaration must name a fragment link');
  }
  return `${baseUrl.replace(/\/+$/, '')}${route}${token}`;
}

/** A server on this machine: the production token means nothing to it. */
export function isLoopback(baseUrl) {
  try {
    return ['127.0.0.1', 'localhost', '[::1]', '::1'].includes(new URL(baseUrl).hostname);
  } catch {
    return false;
  }
}

/**
 * The exit code a suite uses to say "this did not run".
 *
 * Declared by the repository, because inventing one here would make mc's idea
 * of a skip and memoro's two separate facts. Both wrong readings of a skip
 * happened within an hour of this verb existing, in both directions: the write
 * smoke exited 0 against production having skipped every step and was reported
 * **green**; the fix — mc deciding from `needs_account` whether a suite could
 * have signed in — then reported a local run that *did* sign in and *did*
 * write as **never signed in**. A caller cannot know, and should not guess.
 * The suite is the only thing that knows, so the suite says, in the one
 * channel that needs no parsing.
 */
export function skipExitCode(declaration) {
  const declared = Number(declaration?.skip_exit_code);
  return Number.isInteger(declared) && declared > 0 ? declared : null;
}

/** Whether an account link can be built at all, and what to say when it cannot. */
export function accountAvailable(declaration, env = process.env) {
  const name = declaration.account?.token_env;
  if (!name) return { available: false, why: 'this repository declares no test account' };
  if (!String(env[name] || '').trim()) {
    // Says what is missing, not what will happen: a suite may have a door of
    // its own — the write smoke signs in through `/dev/login` against a
    // loopback server and needs no token at all there.
    return { available: false, why: `no ${name}: mc test token --set, or export it` };
  }
  return { available: true, why: null };
}

/**
 * Run the declared suites against one base URL, and say what each one did.
 *
 * Every suite runs even after one goes red. A run that stops at the first
 * failure answers "is anything wrong" when the question a person actually has
 * at this point is "what is wrong" — and these are minutes each, so a second
 * pass to find out is a second coffee. The exit code is the round's, not any
 * one suite's.
 *
 * The one thing that does stop it is a server leaving. `stillThere(suite)` is
 * asked before each suite and again after any suite that went red, and a tier
 * that loses its server reports what it measured, which suite was unmeasured,
 * and which never ran — never six red suites, which is what the first full
 * round of this verb actually produced when memoro's worker exited under it.
 * The other tier goes on: since 2026-09-06 the harness suites have a file
 * server of their own, and the Worker leaving is not their news.
 *
 * Unless it can be brought back. `revive(tier)` — given only where mc can start
 * the server itself — is asked the first time a tier is found gone in a round,
 * and on `{ ok: true, baseUrl }` the round carries on against the new url: a
 * suite found gone before it ran runs now, and one that was running when it
 * went stays unmeasured. Once a round, per tier: a server that leaves twice in
 * one round has something wrong with it, and the round says so the way it
 * always did. Measured 12–26 Sep 2026, 141 of 571 memoro dev servers died on
 * their own, and a fresh one is up in under a minute.
 */
export async function runSuites({
  declaration, worktree, baseUrl: appBaseUrl, staticBaseUrl: staticUrl = null, only = null, env = process.env,
  stillThere = null, revive = null, onStart = null, onEnd = null, onRevive = null, outputDir = null, signal = null, onSpawn = null,
}, deps = {}) {
  let baseUrl = appBaseUrl;
  let staticBaseUrl = staticUrl;
  const runOne = deps.spawnSync || spawnSync;
  const now = deps.now || (() => Date.now());
  const chosen = only
    ? declaration.suites.filter((suite) => suite.name === only)
    : declaration.suites;
  const results = [];
  // Two tiers, two servers, and a server that leaves takes only its own
  // suites with it: the file server going has nothing to say about the app,
  // and the Worker going — which is the one that does go — has nothing to say
  // about six suites that never asked it for anything.
  const gone = new Set();
  const neverRan = [];
  // A tier the declaration gives no server of its own runs against the app,
  // which is where every suite ran before there were tiers.
  const urlFor = (suite) => (tierOf(suite) === 'static' && staticBaseUrl ? staticBaseUrl : baseUrl);
  const there = async (suite) => (stillThere ? stillThere(suite) : true);
  const tried = new Set();
  const revived = [];
  // True when the tier has a new server to carry on against; otherwise the
  // tier is gone for the rest of the round, as it always was.
  const brought = async (tier) => {
    if (revive && !tried.has(tier)) {
      tried.add(tier);
      const result = await revive(tier);
      if (result?.ok) {
        revived.push(tier);
        if (tier === 'static' && staticBaseUrl) staticBaseUrl = result.baseUrl;
        else baseUrl = result.baseUrl;
        onRevive?.(tier, result);
        return true;
      }
    }
    gone.add(tier);
    return false;
  };

  for (const suite of chosen) {
    signal?.throwIfAborted();
    const tier = tierOf(suite);
    if (gone.has(tier)) { neverRan.push(suite.name); continue; }
    // Before, so a round that cannot measure anything says that instead of
    // spending six minutes proving it one suite at a time.
    if (!await there(suite) && !await brought(tier)) { neverRan.push(suite.name); continue; }
    signal?.throwIfAborted();

    onStart?.(suite);
    const startedAt = now();
    const [command, ...args] = suite.argv;
    const suiteEnvironment = suiteEnv({
      declaration, baseUrl: urlFor(suite), env, needsAccount: Boolean(suite.needs_account),
    });
    // With an output directory the whole of what the suite says goes into one
    // file as it runs, stdout and stderr in the order they came and nothing cut
    // (`gate-output.js`); without one the output is held in memory, as it was.
    const output = outputDir ? openOutput(outputDir, suite.name) : null;
    let finished;
    let recordError = null;
    try {
      finished = signal ? await runTool(command, args, {
        cwd: worktree, env: suiteEnvironment, signal, group: true, killOnAbort: true, outputFd: output?.fd,
        maxBuffer: 32 * 1024 * 1024, onSpawn: (pid) => {
          try { onSpawn?.(pid); } catch (error) { recordError = error; throw error; }
        },
      }) : runOne(command, args, output
        ? { cwd: worktree, env: suiteEnvironment, stdio: ['ignore', output.fd, output.fd], shell: false }
        : { cwd: worktree, env: suiteEnvironment, encoding: 'utf8', shell: false, maxBuffer: 32 * 1024 * 1024 });
      // A suite that could not start wrote nothing: the file says why.
      if (output && finished.error) writeSync(output.fd, `${finished.error.message || String(finished.error)}\n`);
      signal?.throwIfAborted();
      if (recordError) throw recordError;
    } finally {
      if (output) closeSync(output.fd);
    }
    const written = output ? { output_path: output.path, verdict: verdictOfFile(output.path) } : {};
    const tailText = () => (output ? lastLinesOfFile(output.path) : tailOf(finished));
    const skip = skipExitCode(declaration);
    const skipped = skip !== null && finished.status === skip;
    const ok = finished.status === 0;

    // And after, because the suite that was running when the server left is
    // the one whose red is a lie. It is reported as unmeasured, not as a
    // failure of the thing it was pointed at. A suite that skipped itself is
    // not evidence about the server either way.
    if (!ok && !skipped && !await there(suite)) {
      results.push({
        name: suite.name,
        server: tier,
        ok: false,
        unmeasured: true,
        skipped: false,
        status: finished.status,
        seconds: Math.round((now() - startedAt) / 100) / 10,
        tail: tailText(),
        ...written,
      });
      onEnd?.(results.at(-1));
      await brought(tier);
      continue;
    }

    const result = {
      name: suite.name,
      server: tier,
      ok,
      unmeasured: false,
      // Not red — the app did not fail — and not a pass either. The round
      // counts it on its own line so nobody reads it as green.
      skipped,
      status: finished.status,
      seconds: Math.round((now() - startedAt) / 100) / 10,
      // The tail is what a person reads first, and the whole of a browser
      // matrix's output is megabytes nobody scrolls.
      tail: tailText(),
      ...written,
    };
    results.push(result);
    onEnd?.(result);
  }

  // A tier revived and then lost again is in both: it was brought back once,
  // and it still went.
  return { results, gone: [...gone], skipped: neverRan, revived };
}

/**
 * One round of the declared suites against production: the base URL is the
 * declaration's own (`environments.prod.base_url`), no server is started and
 * none is revived, and the token mc holds for the test account is put into the
 * environment of the whole round (`tokenFor`) — `suiteEnv` builds the account
 * link only for a suite that needs one against a base that is not loopback.
 * It is what `mc test prod` runs and what the runner's check after a deploy
 * runs (`deploy-check.js`): one function, so the two cannot disagree about
 * what a round against production is.
 *
 * `gateOnly` keeps only the suites that gate a deploy (`isGate`); `only` names
 * one. `onReady({ held, account })` is called once the token is read and
 * before the first suite starts, for a caller that says whom the round signs
 * in as. Returns `runSuites`' own result with `held` (`{ name, from }`, never
 * the token), `account` (`accountAvailable`) and `baseUrl`.
 */
export async function productionRound({
  declaration, worktree, baseUrl, only = null, gateOnly = false, env = process.env,
  onReady = null, onStart = null, onEnd = null,
}, deps = {}) {
  const read = deps.tokenFor || tokenFor;
  const probe = deps.answers || answers;
  const run = deps.runSuites || runSuites;
  const held = await read(declaration, env);
  const suiteEnvironment = held.token ? { ...env, [held.name]: held.token } : env;
  const account = accountAvailable(declaration, suiteEnvironment);
  onReady?.({ held: { name: held.name, from: held.from }, account });
  const chosen = gateOnly ? { ...declaration, suites: declaration.suites.filter(isGate) } : declaration;
  const outcome = await run({
    declaration: chosen,
    worktree,
    baseUrl,
    staticBaseUrl: null,
    only,
    env: suiteEnvironment,
    // Production is asked too: a deploy mid-round is the same shape of lie.
    stillThere: () => probe({ health_url: `${baseUrl}/api/version` }),
    revive: null,
    onStart,
    onEnd,
  }, deps.suiteDeps || {});
  return { ...outcome, held: { name: held.name, from: held.from }, account, baseUrl };
}

function tailOf(finished, lines = 12) {
  const text = `${finished.stdout || ''}${finished.stderr || ''}`.trimEnd();
  if (!text) return finished.error ? String(finished.error.message || finished.error) : '';
  return text.split('\n').slice(-lines).join('\n');
}

/**
 * The production test-account token, held by mc rather than by a shell.
 *
 * Cloudflare cannot give it back. Workers secrets are write-only by design —
 * `wrangler secret list` returns names and types, never values, and neither
 * does the API — so "read it from Cloudflare when needed" is not a thing that
 * exists, however reasonable it sounds.
 *
 * What is left, and what Martin asked for — the token stored in mc, never in
 * a session's environment — is the platform keychain `src/lib/keychain.js`
 * already speaks: macOS `security`, libsecret on Linux, Credential Manager on
 * Windows. mc reads it at the moment `mc test prod` runs, hands it to the
 * suite's environment and to nothing else. It is never printed, never in
 * `--json`, and never passed to a suite that did not declare it needs one.
 *
 * The environment still wins where it is set. A person with the token already
 * exported has said something, and a tool that overrides that is a tool they
 * cannot use.
 */
export async function tokenFor(declaration, env = process.env) {
  const name = declaration?.account?.token_env;
  if (!name) return { name: null, token: null, from: null };
  const fromEnv = String(env[name] || '').trim();
  if (fromEnv) return { name, token: fromEnv, from: 'environment' };
  const stored = String(await getSecret(name).catch(() => '') || '').trim();
  return stored
    ? { name, token: stored, from: 'keychain' }
    : { name, token: null, from: null };
}

/** Put one there. The value never comes from argv, so it never reaches a history file. */
export async function storeToken(name, value) {
  const token = String(value || '').trim();
  if (!token) return { ok: false, error: 'nothing was given to store' };
  await setSecret(name, token);
  return { ok: true, name };
}

/** Take it out again. */
export async function forgetToken(name) {
  await deleteSecret(name);
  return { ok: true, name };
}

// `stopServer` lives in `dev-servers.js` since `dev-server-lifecycle`: closing
// a workarea and removing a worktree stop servers too, and `dev-servers.js`
// importing it from here would be a cycle. Re-exported so callers keep it.
export { stopServer };
