/**
 * `mc test <repo> <pr>` — measure a pull request against the branch it is
 * aimed at, and stop there.
 *
 * This is the gate round without the landing. It was reachable before as
 * `mc merge <repo> <pr> --check`, which is a flag on the verb for merging: a
 * name nobody looks under when the question is "is this change red?". Ruled
 * 2026-08-29 that the measurement gets its own verb and that `mc merge` runs
 * the same one — not a second implementation that could drift from it.
 *
 * One measurement, two doors. `mc test` runs `runGate` and reports; `mc merge`
 * runs `runGate` and, if it came back clean, lands the change. There is no
 * path here that merges anything, which `repo-gate.js` asserts against its own
 * source and this file inherits by having no merge code to assert about.
 *
 * What it measures depends on what the repository declares. With a `select`
 * command it is the test files the change reaches and the command gates the
 * same selection named beside them; without one it is the whole suite. One
 * tree either way, and the verdict is that tree's own red: whether main was
 * already red is not this round's question (ruled 2026-08-31).
 *
 * `mc test <repo> --full` is the other reading, and the only one here that is
 * about the code rather than about a change: the repository's whole suite on
 * the default branch as fetched. Asked for here, and — since 2026-09-03 — also
 * taken by the runner's full run, which runs this same round
 * rather than a copy of it, so the scheduled reading and the asked-for one cannot disagree
 * about what a repository's whole suite is.
 *
 * And since 2026-09-04 the nightly is asked after here too: `mc test nightly
 * status` reads the scheduled form of the round above, under the verb whose
 * round it runs (`mc repo nightly` was the old spelling and answers with this
 * one). Nothing starts or stops it from here: the full run is a chore of the
 * runner, started by a chore pass for a repository whose origin/main moved since
 * its last measured full run, or whose last run the runner cut short (it
 * follows main; Martin, 2026-11-15; `runNightly`, `run.js`) — memoro's is made
 * by a move of main to production instead (`move.js`) — and `mc run stop` is
 * what stops it.
 *
 * It is a meter and nothing else. Whatever it finds refuses no merge, delays no
 * round and changes no verdict (ruled by Martin, 2026-09-02).
 */
import { run as gitRun } from '../git.js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { nightlyReading } from '../nightly-history.js';
import { nightlyLogPath } from '../nightly.js';
import { runnerDir } from '../paths.js';
import { lastFullRunStart } from '../run-plan.js';
import { pidAlive } from '../status-collect.js';
import { listServers } from '../dev-servers.js';
import { log } from '../logger.js';
import {
  accountAvailable, answers, callerWorktree, ensureAppServer, ensureDevServer, forgetToken, isLoopback, notInDev, readDeclaration,
  NO_SHARED_WORKTREE, productionRound, runSuites, serversFor, serviceFor, sharedWorktree, stopServer, storeToken, tierOf, tokenFor,
} from '../test-environment.js';
import { knownRepos, sweepDeclared, sweepRun, sweepStatus } from '../nightly-loop.js';
import { renderNightlyLines } from '../repo-render.js';
import { scanArgs } from './flags.js';
import { gate, parseMergeArgs, resolveRepoPath } from './repo.js';
import { repoNameOf } from '../repos.js';
import { commandUsage } from '../command-help.js';

/** The one word left: the tick is the runner's, so there is nothing to start or stop. */
const METER_VERBS = ['status'];
/** What `mc test token` reads (help-routes.test.js walks the help with it). */
export const TOKEN_FLAGS = { booleans: ['--set', '--rm', '--json'] };

export async function run(argv, deps = {}) {
  const stdout = deps.stdout || process.stdout;
  const stderr = deps.stderr || process.stderr;
  // Before the line is read as a repository and a pull request: no repository
  // is called `nightly`, and none will be.
  if (argv[0] === 'nightly') return nightly(argv.slice(1), { stdout, stderr });
  // Nor is any repository called `dev` or `prod`. These are the two places a
  // running memoro can be, and the round they take is the one no tree can
  // answer: not "does this code parse" but "does this app work".
  if (argv[0] === 'dev' || argv[0] === 'prod') {
    return environment(argv[0], argv.slice(1), { stdout, stderr, deps });
  }
  // Where the production test-account token lives, so it does not have to
  // live in a shell.
  if (argv[0] === 'token') return token(argv.slice(1), { stdout, stderr, deps });
  if (argv.includes('--sweep')) return manualSweep(argv, { stdout, stderr, deps });
  const opts = parseMergeArgs(argv, { full: true });
  if (opts.error) {
    stderr.write(`mc: ${opts.error.replace(/mc merge <repo> <pr>[^\n]*/u, 'mc test <repo> <pr> | --full')}\n`);
    stderr.write(usage());
    return 2;
  }
  // The round never lands anything from here, whatever else was typed.
  return gate({ ...opts, check: true, verb: 'test' }, { stdout, stderr });
}

export function parseSweepArgs(argv) {
  const [name, flag, sha] = argv;
  if (!name || name.startsWith('-') || flag !== '--sweep' || argv.length > 3 || (sha && !/^[0-9a-f]{7,40}$/u.test(sha))) {
    return { error: 'usage: mc test <repo> --sweep [<sha>]' };
  }
  return { name, sha: sha || null };
}

async function manualSweep(argv, { stdout, stderr, deps }) {
  const { name, sha: requested, error } = parseSweepArgs(argv);
  if (error) { stderr.write(`mc: ${error}\n`); return 2; }
  const path = await (deps.resolveRepo || resolveRepoPath)(name);
  if (!path) { stderr.write(`mc: unknown repository ${name}\n`); return 1; }
  const repo = { name: repoNameOf(path), path };
  let sha = requested || null;
  if (sha && sha.length < 40) {
    const found = gitRun(path, ['rev-parse', '--verify', `${sha}^{commit}`]);
    if (found.status !== 0) { stderr.write(`mc: ${sha} could not be resolved\n`); return 1; }
    sha = found.stdout.trim();
  }
  if (!sweepDeclared(repo, { ...(sha ? { sha } : {}) })) {
    stderr.write(`mc: ${repo.name} declares no sweep — mc test ${repo.name} --full measures the whole suite\n`);
    return 1;
  }
  const controller = new AbortController();
  const stop = () => controller.abort(new Error('sweep stopped'));
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    const run = await sweepRun(repo, { sha, say: line => stdout.write(`${line}\n`),
      narrate: line => stderr.write(`${line}\n`), signal: controller.signal });
    return run?.outcome === 'green' && run.delivered ? 0 : 1;
  } finally { process.off('SIGINT', stop); process.off('SIGTERM', stop); }
}

/**
 * `mc test dev` and `mc test prod` — the round a tree cannot answer.
 *
 * Everything else under this verb reads source. Whether a module graph links,
 * whether a surface reaches a terminal state, whether a route still renders at
 * 390 pixels: those need the app running, and reaching it used to mean knowing
 * twenty scripts and eight environment variables. Now it is two words.
 *
 * `dev` shares one server, started from the installation on `main`, because
 * ten lanes with ten wranglers is a machine nobody can work on. A session that
 * needs to see its *own* unmerged change says `--here` and gets a server for
 * its own worktree — the shared one serves main and cannot show it. `--here`
 * works for `prod` too, where it changes only which copy of the suites runs:
 * production has one address, but the instrument pointed at it can be the one
 * you are in the middle of changing.
 *
 * `prod` is the same suites against `meetmemoro.app`, and it exists because
 * some of these answers are only true there: a Worker's real bindings, real
 * assets, real latency. The repository declares that URL; mc does not carry it.
 *
 * `mc test dev` and `mc test prod` run only when a person or a session types
 * them (Martin, 2026-09-05) — they cost minutes and a browser, and they are
 * for planning, debugging and verifying. One thing runs the production round
 * without being typed: the runner's check after a deploy (`deploy-check.js`)
 * runs the gating suites against production through the same
 * `productionRound` this verb uses.
 */
async function environment(where, argv, { stdout, stderr, deps = {} }) {
  const opts = parseEnvironmentArgs(where, argv);
  if (opts.error) {
    stderr.write(`mc: ${opts.error}\n`);
    stderr.write(usage());
    return 2;
  }

  // What is running, before anything is started. `mc dev list` is the same
  // reading; it is here too because this is the verb a person is already in.
  if (opts.list) return listing(opts, { stdout });

  // `--here` says which worktree's suites to run, and for `dev` it also says
  // which server to measure. Those are two different things and only the
  // second is about production: the suite is the instrument, and running an
  // instrument you have just changed against the live app is exactly what a
  // person verifying a change to a suite needs.
  const env = deps.env || process.env;
  const worktree = opts.here
    ? callerWorktree(deps.cwd || process.cwd())
    : sharedWorktree(env);
  if (!worktree) {
    stderr.write(opts.here
      ? 'mc: --here needs a git worktree, and this is not one\n'
      : `mc: ${NO_SHARED_WORKTREE}\n`);
    return 1;
  }

  const read = readDeclaration(worktree);
  if (!read.ok) {
    stderr.write(`mc: ${read.error}\n`);
    return 1;
  }
  const { declaration } = read;

  if (opts.suite && !declaration.suites.some((suite) => suite.name === opts.suite)) {
    stderr.write(`mc: ${worktree} declares no suite called ${opts.suite}\n`);
    stderr.write(`mc: it has ${declaration.suites.map((suite) => suite.name).join(', ')}\n`);
    return 2;
  }

  if (opts.stop) return stop(worktree, { stdout, stderr });

  // Which tiers this round touches. A suite that says `server: "static"`
  // never talks to the app, and the repository may give it a file server of
  // its own; everything else is the app. Six of memoro's ten are static, so
  // `--suite msr-modality` starts no Worker at all — which is the point.
  const chosen = opts.suite
    ? declaration.suites.filter((suite) => suite.name === opts.suite)
    : declaration.suites;
  const staticService = where === 'dev' ? serviceFor(declaration, 'static') : null;
  const wantsApp = opts.url || chosen.some((suite) => tierOf(suite) === 'app' || !staticService);
  // `--url` is the app URL alone: it starts and holds no static tier for it.
  const wantsStatic = Boolean(staticService) && !opts.url && chosen.some((suite) => tierOf(suite) === 'static');

  // Where to point them.
  let baseUrl = null;
  let server = null;
  let staticBaseUrl = null;
  let staticServer = null;
  // With `--url` stdout is the answer, read as `URL=$(mc test dev --here --url)`:
  // the lines a person waits through go to stderr, or a wait for a slot ends
  // up in the URL (measured 2026-10-27: the theme matrix navigated to it).
  const progress = opts.url ? stderr : stdout;
  if (where === 'prod') {
    baseUrl = declaration.environments?.prod?.base_url || null;
    if (!baseUrl) {
      stderr.write(`mc: ${worktree} declares no production base_url\n`);
      return 1;
    }
  } else {
    // The file server first: it is up in a second, and a round that is only
    // static suites is done with servers right here.
    if (wantsStatic) {
      const ensured = await (deps.ensureDevServer || ensureDevServer)(worktree, declaration, { holderVerb: 'test', ...deps, service: staticService });
      if (!ensured.ok) {
        stderr.write(`mc: ${ensured.error}\n`);
        return 1;
      }
      staticServer = ensured.server;
      staticBaseUrl = String(staticServer.url).replace(/\/+$/u, '');
      if (!opts.json) {
        progress.write(ensured.replacedHung
          ? `mc: static tier — ${ensured.replacedHung} was alive but not answering — started a fresh one, ${staticBaseUrl} (${staticServer.instance_id})\n`
          : ensured.restartedFrom
          ? `mc: static tier — the checkout moved (${ensured.restartedFrom.was} → ${ensured.restartedFrom.now}), started a fresh one: ${staticBaseUrl} (${staticServer.instance_id})\n`
          : ensured.started
            ? `mc: static tier — ${staticBaseUrl} (${staticServer.instance_id})\n`
            : `mc: static tier — ${staticBaseUrl} was already up (${staticServer.instance_id})\n`);
      }
    }
    if (wantsApp) {
      const app = await ensureAppServer(worktree, declaration, {
        json: opts.json, stdout: progress, answer: stdout, deps: { holderVerb: 'test', ...deps },
      });
      if (!app.ok) {
        stderr.write(`mc: ${app.error}\n`);
        return 1;
      }
      server = app.server;
      baseUrl = app.baseUrl;
    }
  }

  // `--url` is the whole answer for a caller that wants to run something mc
  // does not know about. It is why this is not only a test runner.
  if (opts.url) {
    stdout.write(`${baseUrl}\n`);
    return 0;
  }

  // The token may be in this shell, or in mc's keychain, or nowhere. Only the
  // suites that declared they need one ever see it, and it is never printed.
  // For production the round itself reads it (`productionRound`, the one the
  // runner's check after a deploy runs too) and says whom it signs in as
  // through `sayAccount`; a dev round reads it here.
  let held = null;
  let account = null;
  let suiteEnvironment = env;
  const anyoneSignsIn = chosen.some((suite) => suite.needs_account);
  // Said only when a suite in this round signs in. A static-only round has
  // nobody to sign in as, and "signing in with the test account" above six
  // suites that never will is a line that misleads.
  const sayAccount = () => {
    if (opts.json || !anyoneSignsIn) return;
    if (isLoopback(baseUrl)) {
      // The token is a production login and is not handed to a local server;
      // memoro's suites sign in through /dev/login there, on their own.
      stdout.write('mc: a local server — the suites sign in through its own door, not the test account\n');
    } else if (account.available) {
      stdout.write(`mc: signing in with the test account (${held.name} from the ${held.from})\n`);
    } else {
      stdout.write(`mc: ${account.why}\n`);
    }
  };
  if (where === 'dev') {
    held = await tokenFor(declaration, env);
    suiteEnvironment = held.token ? { ...env, [held.name]: held.token } : env;
    account = accountAvailable(declaration, suiteEnvironment);
    // Said once per dev round, before the verdicts, so a red that lands on one
    // of these is read as the laptop's and not the app's.
    if (!opts.json) {
      const gaps = notInDev(declaration);
      if (gaps.length) {
        stdout.write(`mc: in dev, ${gaps.length === 1 ? 'one thing is' : `${gaps.length} things are`} known not to work:\n`);
        for (const line of gaps) stdout.write(`mc:   ${line}\n`);
      }
    }
    sayAccount();
  }

  const probeFor = (suite) => (tierOf(suite) === 'static' && staticServer
    ? staticServer
    : server || { health_url: `${baseUrl}/api/version` });
  // A dev server that leaves mid-round is started again, once, through the
  // same door that started it; production has nothing mc can start.
  const revive = where === 'dev' ? async (tier) => {
    if (tier === 'static' && staticServer) {
      const ensured = await ensureDevServer(worktree, declaration, { holderVerb: 'test', ...deps, service: staticService });
      if (!ensured.ok) return ensured;
      staticServer = ensured.server;
      staticBaseUrl = String(staticServer.url).replace(/\/+$/u, '');
      log('dev-server-revived', { tier, instance_id: staticServer.instance_id, worktree_path: worktree });
      return { ok: true, baseUrl: staticBaseUrl };
    }
    const app = await ensureAppServer(worktree, declaration, { json: opts.json, stdout, answer: stdout, deps });
    if (!app.ok) return app;
    server = app.server;
    baseUrl = app.baseUrl;
    log('dev-server-revived', { tier, instance_id: server.instance_id, worktree_path: worktree });
    return { ok: true, baseUrl };
  } : null;
  // A terminal says which suite is running and then overwrites that line with
  // its verdict. A pipe gets the verdict only: a carriage return in a log file
  // is a line nobody can read.
  const onStart = opts.json || !stdout.isTTY ? null : (suite) => stdout.write(`  …  ${suite.name}`);
  const onEnd = opts.json ? null : (result) => stdout.write(
    `${stdout.isTTY ? '\r\u001b[2K' : ''}  ${verdict(result)}  ${result.name}${tierMark(result)} ${result.seconds}s\n`,
  );
  const round = where === 'prod'
    ? await productionRound({
      declaration,
      worktree,
      baseUrl,
      only: opts.suite,
      env,
      onReady: (ready) => { held = ready.held; account = ready.account; sayAccount(); },
      onStart,
      onEnd,
    })
    : await runSuites({
      declaration,
      worktree,
      baseUrl,
      staticBaseUrl,
      only: opts.suite,
      env: suiteEnvironment,
      // A dev server can leave in the middle of a six-minute round, and the
      // suites after it then all report red on a refused connection. Each suite
      // asks after its own tier's server, because the other one leaving is not
      // its news.
      stillThere: (suite) => answers(probeFor(suite)),
      revive,
      onRevive: opts.json ? null : (tier, result) => stdout.write(
        `mc: the ${tier} server left mid-round — started a fresh one, ${result.baseUrl}; carrying on\n`,
      ),
      onStart,
      onEnd,
    });
  const { results, gone, skipped: neverRan, revived } = round;

  const red = results.filter((result) => !result.ok && !result.unmeasured && !result.skipped);
  const unmeasured = results.filter((result) => result.unmeasured);
  const skipped = results.filter((result) => result.skipped);
  if (opts.json) {
    stdout.write(`${JSON.stringify({
      where,
      base_url: baseUrl,
      static_base_url: staticBaseUrl,
      worktree,
      instance_id: server?.instance_id || null,
      static_instance_id: staticServer?.instance_id || null,
      server_gone: gone.length > 0,
      gone_tiers: gone,
      revived_tiers: revived,
      not_in_dev: where === 'dev' ? (declaration.environments?.dev?.not_in_dev || []) : [],
      results,
      never_ran: neverRan,
    }, null, 2)}\n`);
    return gone.length || red.length ? 1 : 0;
  }

  for (const result of red) {
    stdout.write(`\n${result.name} — exit ${result.status}\n${result.tail}\n`);
  }

  // A round that lost a server reports that, and never a count of red. Six
  // suites failing on a refused connection is not a verdict about the app.
  // A tier's server going takes that tier's suites; the other tier's verdicts
  // stand, and are said.
  if (gone.length) {
    for (const tier of gone) {
      const url = tier === 'static' ? staticBaseUrl : baseUrl;
      stdout.write(`\nmc: ${url} (${tier}) stopped answering — its suites measured nothing after that\n`);
    }
    if (unmeasured.length) stdout.write(`mc: ${unmeasured.map((r) => r.name).join(', ')} running when it went — unmeasured\n`);
    if (neverRan.length) stdout.write(`mc: never ran — ${neverRan.join(', ')}\n`);
    if (where === 'dev') {
      stdout.write(`mc: the server's own log says why, under ${join(worktree, '.wrangler', 'dev-server', 'logs')}\n`);
    }
    stdout.write(`mc: of what did run, ${red.length} red and ${results.length - red.length - unmeasured.length} green\n`);
    return 1;
  }

  const green = results.length - red.length - skipped.length - unmeasured.length;
  const against = [baseUrl, staticBaseUrl && `static ${staticBaseUrl}`].filter(Boolean).join(', ');
  stdout.write(red.length
    ? `\nmc: ${red.length} of ${results.length - unmeasured.length} red against ${against}\n`
    : `\nmc: ${green} green against ${against}\n`);
  // Revived is not the same as never left: the suite that was running when it
  // went measured nothing, and the round says which tier it had to bring back.
  if (revived.length) stdout.write(`mc: revived mid-round — ${revived.join(', ')}\n`);
  if (unmeasured.length) stdout.write(`mc: ${unmeasured.map((r) => r.name).join(', ')} running when it went — unmeasured\n`);
  // A suite that said it did not run is not a pass, and counting it as one is
  // the quiet failure this whole verb exists to stop.
  if (skipped.length) {
    stdout.write(`mc: did not run — ${skipped.map((result) => result.name).join(', ')}`
      + `${account.available || isLoopback(baseUrl) ? '' : ` (${account.why})`}\n`);
  }
  return red.length ? 1 : 0;
}

/** How one suite's result reads in a line. */
function verdict(result) {
  if (result.unmeasured) return 'GONE';
  if (result.skipped) return '·· ';
  return result.ok ? 'ok ' : 'RED';
}

/** The tier beside the name, so a line says which server a verdict is about. */
function tierMark(result) {
  return result.server === 'static' ? ' (static)' : '';
}

/** Every dev server on this machine, from the same index `mc dev list` reads. */
function listing(opts, { stdout }) {
  const { servers, reaped } = listServers();
  if (opts.json) {
    stdout.write(`${JSON.stringify({ servers, reaped }, null, 2)}\n`);
    return 0;
  }
  if (!servers.length) stdout.write('mc: no dev server is running\n');
  for (const server of servers) {
    stdout.write(`${server.url}  ${server.session_name}  ${server.worktree_path}\n`);
  }
  return 0;
}

/**
 * Stop the one serving this worktree.
 *
 * mc asks the project's own stop command and signals nothing itself — the
 * wrapper owns the process, and it is the wrapper that unregisters on the way
 * out. Nothing running is not an error: the end state is the one asked for.
 */
function stop(worktree, { stdout, stderr }) {
  const servers = serversFor(worktree);
  if (!servers.length) {
    stdout.write(`mc: nothing is serving ${worktree}\n`);
    return 0;
  }
  // Both tiers, when both are up: a person saying stop means the worktree,
  // not whichever of its servers registered first.
  let failed = 0;
  for (const server of servers) {
    const stopped = stopServer(server);
    if (!stopped.ok) {
      stderr.write(`mc: ${stopped.error}\n`);
      failed += 1;
      continue;
    }
    stdout.write(`mc: stopped ${stopped.instance_id} (${server.url})\n`);
  }
  return failed ? 1 : 0;
}

export function parseEnvironmentArgs(where, argv) {
  const scanned = scanArgs(argv, {
    booleans: ['--json', '--here', '--url', '--list', '--stop'], strictValues: ['--suite'],
  });
  const opts = {
    where,
    json: scanned.flags.json,
    here: scanned.flags.here,
    url: scanned.flags.url,
    list: scanned.flags.list,
    stop: scanned.flags.stop,
    suite: scanned.flags.suite,
  };
  if (scanned.error) return { ...opts, error: scanned.error };
  // There is one production and mc did not start it.
  if ((opts.stop || opts.list) && where !== 'dev') {
    return { ...opts, error: `--${opts.stop ? 'stop' : 'list'} is about local dev servers; mc did not start production` };
  }
  if (scanned.positional.length) {
    return { ...opts, error: `mc test ${where} takes no repository (${scanned.positional[0]})` };
  }
  return opts;
}

/**
 * `mc test token` — the production test account's key, kept by mc.
 *
 *   mc test token             is one held, and where it came from
 *   mc test token --set       read one from stdin and keep it
 *   mc test token --rm        forget it
 *
 * It reads from stdin rather than taking an argument, because an argument is
 * a line in a shell history file and this is a production login. Nothing here
 * ever prints the value — not on `--set`, not on `--json`, not in an error.
 *
 * Why mc holds it at all: Cloudflare will not give it back. Workers secrets
 * are write-only by design, so "read it from Cloudflare when the verb runs"
 * does not exist however sensible it sounds, and `mc vault` refuses plaintext
 * export on purpose. The platform keychain is what is left, and it is what
 * `src/lib/keychain.js` has spoken since long before this verb.
 */
async function token(argv, { stdout, stderr, deps = {} }) {
  const scanned = scanArgs(argv, TOKEN_FLAGS);
  if (scanned.error || scanned.positional.length) {
    stderr.write(`mc: ${scanned.error || `mc test token takes no argument (${scanned.positional[0]})`}\n`);
    stderr.write('usage — mc test token [--set | --rm] [--json]\n');
    return 2;
  }

  const env = deps.env || process.env;
  const worktree = sharedWorktree(env);
  const read = worktree ? readDeclaration(worktree) : { ok: false, error: NO_SHARED_WORKTREE };
  if (!read.ok) {
    stderr.write(`mc: ${read.error}\n`);
    return 1;
  }
  const name = read.declaration.account?.token_env;
  if (!name) {
    stderr.write('mc: this repository declares no test account\n');
    return 1;
  }

  if (scanned.flags.rm) {
    await forgetToken(name);
    stdout.write(`mc: forgot ${name}\n`);
    return 0;
  }

  if (scanned.flags.set) {
    const value = await readStdin(deps.stdin || process.stdin);
    const stored = await storeToken(name, value);
    if (!stored.ok) {
      stderr.write(`mc: ${stored.error} — pipe it in: printf %s "<token>" | mc test token --set\n`);
      return 2;
    }
    stdout.write(`mc: kept ${name} in this machine's keychain\n`);
    return 0;
  }

  const held = await tokenFor(read.declaration, env);
  if (scanned.flags.json) {
    stdout.write(`${JSON.stringify({ name, held: Boolean(held.token), from: held.from }, null, 2)}\n`);
    return 0;
  }
  stdout.write(held.token
    ? `mc: ${name} is held, from the ${held.from}\n`
    : `mc: no ${name} — printf %s "<token>" | mc test token --set\n`);
  return 0;
}

/** One line, and never an argument: an argument is a shell history entry. */
function readStdin(stream) {
  return new Promise((done) => {
    let text = '';
    stream.setEncoding?.('utf8');
    stream.on('data', (chunk) => { text += chunk; });
    stream.on('end', () => done(text.trim()));
    stream.on('error', () => done(''));
  });
}

/**
 * The full run nobody asks for: ask after it.
 *
 * Nothing here starts a process — no page does, and this one would run whole
 * suites, which pin the machine for minutes at a time. The full run is a chore
 * of the runner and follows main: it starts when main moved and the runner is running.
 *
 * It is a meter and nothing else. Whatever it finds refuses no merge, delays
 * no round and changes no verdict (ruled by Martin, 2026-09-02).
 */
async function nightly(argv, { stdout, stderr }) {
  const opts = parseNightlyArgs(argv);
  if (opts.error) {
    stderr.write(`mc: ${opts.error}\n`);
    stderr.write(usage());
    return 2;
  }
  return status(opts, { stdout });
}

/**
 * Where the tick comes from — and what it found.
 *
 * The reading is here because it is the question the nightly exists for: red,
 * and since when. It was printed only under `mc repo status`'s *full run*
 * section, which is a page somebody has to know to go to. The rows are
 * `repo-render.js`'s own, so the two pages cannot drift.
 *
 * Every repository the tick would measure gets a block, whether or not it has
 * ever been measured: a meter that is silent about a repository it runs on is
 * one nobody can tell from a meter that has not run.
 */
async function status(opts, { stdout }) {
  const state = tickState();
  const repos = (await knownRepos()).map((repo) => ({ ...repo, nightly: nightlyReading(repo.path) }));
  const sweeps = repos.map(repo => [repo.name, sweepStatus(repo)]).filter(([, value]) => value);
  if (opts.json) {
    stdout.write(`${JSON.stringify({
      ...state,
      ...(sweeps.length ? { sweeps: Object.fromEntries(sweeps) } : {}),
      repos: Object.fromEntries(repos.map((repo) => [repo.name, repo.nightly])),
    }, null, 2)}\n`);
    return 0;
  }
  stdout.write(`${renderNightlyLines(state, {
    columns: stdout.columns || 100,
    colour: Boolean(stdout.isTTY) && process.env.NO_COLOR === undefined,
    repos,
  }).concat(sweeps.map(([, value]) => value)).join('\n')}\n`);
  return 0;
}

/**
 * The runner's state, and what it makes of the tick.
 *
 * Read from the files the runner leaves — `runner.json` for a pid that is
 * tested for life, `STOP` for a stop nobody has cleared, `runs.tsv` for the
 * last tick — because there is no process of the nightly's own to ask.
 */
export function tickState({ env = process.env, now = new Date(), alive = pidAlive } = {}) {
  const dir = runnerDir(env);
  const read = (path) => { try { return readFileSync(path, 'utf8'); } catch { return null; } };
  let record = null;
  try { record = JSON.parse(read(join(dir, 'runner.json')) ?? ''); } catch { /* no runner has been here */ }
  const pid = Number(record?.pid);
  const live = Number.isInteger(pid) && pid > 0 && alive(pid);
  const stopFile = read(join(dir, 'STOP')) !== null;
  const last = lastFullRunStart({ tsv: read(join(dir, 'log', 'runs.tsv')) || '', now });
  return {
    runner: {
      running: live,
      pid: live ? pid : null,
      started_at: live ? record?.started || null : null,
      // `mc run stop` leaves the file until the next start; a runner that is
      // alive with STOP present is on its way out and will start no tick.
      stop_requested: stopFile,
    },
    // The full run follows main (Martin, 2026-11-15): a repository's full run
    // starts when its origin/main moved since its last measured full run, one at
    // a time per repository (`fullRunDue`). `last_started` is the runner's last
    // pass that started one. The `cadence` value keeps its old spelling: no
    // reader depends on it, and a file format does not change with the cadence.
    cadence: 'daily',
    tick: { last_started: last?.at ?? null, detail: last?.why ?? null },
    log: nightlyLogPath(),
  };
}

export function parseNightlyArgs(argv) {
  const scanned = scanArgs(argv, { booleans: ['--json'] });
  const opts = { verb: 'status', json: scanned.flags.json };
  if (scanned.error) return { ...opts, error: scanned.error };
  const positional = [...scanned.positional];
  // Bare `mc test nightly` is the question about the nightly, the way bare
  // `mc repo watch` is the question about the watcher.
  const word = positional.shift() || 'status';
  if (!METER_VERBS.includes(word)) return { ...opts, error: `mc test nightly ${word}? — status is the only word; the tick is the runner's chore` };
  opts.verb = word;
  // It measures every repository mc knows; naming one would be a different
  // command, and that command is `mc test <repo> --full`.
  if (positional.length) return { ...opts, error: `mc test nightly takes no repository (${positional[0]}) — mc test ${positional[0]} --full is the one-off` };
  return opts;
}

export function usage() {
  return commandUsage('test');
}
