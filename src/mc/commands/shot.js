/**
 * `mc shot` — a PNG of the running app, from a dev server or from production.
 *
 *   mc shot <dev|prod> <target> [--el <css>] [--shell base|immersive|window]
 *           [--full] [--viewport <name|WxH[@dpr]>] [--theme light|dark]
 *           [--locale <code>] [--safe-area <t,r,b,l>] [--wait-for <css>]
 *           [--scroll <css>[@end|@top|@<px>] | @end] [--measure <css> | @<name>]
 *           [--click <selector>]… [--context-click <css>]… [--hover <css>]…
 *           [--long-press <css>[@ms]]…
 *           [--fill <css>=<text>]… [--eval <js> | --eval-file <path>]…
 *           [--upload <css>=<file>]… [--press <key>]… [--timeout <s>]
 *           [--account <name>] [--onboarding] [--me] [--here] [--main]
 *           [--compare [main|<worktree>]] [--out <file.png>] [--open] [--json]
 *   mc shot <dev|prod> --list
 *   mc shot <dev|prod> <target> --keep [shot flags]
 *   mc shot next [<id>] [step flags] · mc shot close [<id>|--all] · mc shot sessions
 *   mc shot login prod [--browser | --paste]
 *   mc shot logout prod
 *
 * The worktree is the one you stand in when it is a memoro worktree (it has
 * `.mc/shot.json`), else the shared checkout — a session photographs its own
 * change without having to remember `--here`. The server is started through the
 * same `ensureAppServer`, production's base URL from `.mc/test.json`. What is
 * pictured, and how, is memoro's: `.mc/shot.json` names the script, and mc
 * hands it one request file and reads back one result line (src/mc/shot.js).
 *
 * The file's path is the first line on stdout, alone, so a caller can take
 * `$(mc shot … | head -1)`; every progress line goes to stderr. What the shot
 * met — the page's errors, each `--eval`'s value, a step that failed — comes
 * after it, in the same call (`reportLines`). A token or a
 * session is never printed, never in `--json`, never in argv.
 */
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { platform, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

import { memoroFetchAnon } from '../../lib/api.js';
import { deleteSecret, getSecret, setSecret } from '../../lib/keychain.js';
import { openCommandFor, runDeviceFlow } from '../../lib/device-flow.js';
import { run as runGit } from '../git.js';
import { mcHome } from '../paths.js';
import { compareSide, runCompare } from '../shot-compare.js';
import { answerVideo, readVideo } from '../shot-video.js';
import {
  ACTING_FLAGS, SESSION_SECRET, SHELLS, THEMES, accessLine, accountTable, actionGap, buildLoginRequest, buildRequest, outPath,
  errorLines, parseActions, parseSafeArea, parseScroll, parseTimeout, parseViewport, predatesWaitFor, readShotDeclaration, reportLines,
  resolveAccount,
  resolveTarget, runCapture, shotWorktree,
} from '../shot.js';
import {
  ensureAppServer, NO_SHARED_WORKTREE, readDeclaration, sharedWorktree, tokenFor,
} from '../test-environment.js';
import { scanArgs } from './flags.js';
import {
  CLOSE_FLAGS, SESSIONS_FLAGS, STEP_FLAGS, close, keep, next, sessions,
} from './shot-session.js';
import { commandUsage } from '../command-help.js';

const PLACES = ['dev', 'prod'];
const SHOT_TOKEN = 'MEMORO_SHOT_TOKEN';
const SHOT_PROD_URL = 'https://meetmemoro.app';
const SHOT_SESSION_PATH = '/api/auth/shot-session';
const SHOT_SESSIONS_NOT_DEPLOYED = 'production does not have shot sessions yet — use mc shot login prod --browser until memoro is deployed';

/**
 * Each subcommand and the scan it is read with; '' is the bare verb, '*' a
 * first word that names something. A route's `check` is what its scanned
 * arguments may not be, read before anything is started: null, or what is
 * wrong. The verb runs it, and help-routes.test.js walks the help with it.
 */
export const ROUTES = {
  '*': {
    check: (scanned) => refuseShot(scanned)?.error ?? null,
    booleans: ['--full', '--me', '--here', '--main', '--open', '--json', '--list', '--onboarding', '--keep', '--compare', '--allow-unsettled'],
    strictValues: [
      '--el', '--shell', '--viewport', '--theme', '--locale', '--out',
      '--safe-area', '--wait-for', '--scroll', '--measure', '--account', '--timeout', '--set', '--state', '--video',
    ],
    repeatable: ['--click', '--context-click', '--hover', '--long-press', '--fill', '--eval', '--eval-file', '--upload', '--press', '--captions'],
  },
  next: STEP_FLAGS,
  close: CLOSE_FLAGS,
  sessions: SESSIONS_FLAGS,
  login: { booleans: ['--browser', '--paste'], check: (scanned) => refuseAccount('login', scanned) },
  logout: { check: (scanned) => refuseAccount('logout', scanned) },
};

const VIDEO_CONFLICTS = [
  '--keep', '--compare', '--set', '--list', '--el', '--shell', '--full', '--scroll', '--measure', '--json',
  '--viewport', '--theme', '--locale', ...ACTING_FLAGS,
];

/** What a shot's arguments may not be, and whether the usage goes with saying so. */
function refuseShot({ flags, positional }) {
  const [where, target, ...extra] = positional;
  if (flags.video !== null) {
    const conflict = VIDEO_CONFLICTS.find((flag) => {
      const value = flags[flag.slice(2)];
      return Array.isArray(value) ? value.length > 0 : value !== null && value !== false;
    });
    if (conflict) return { error: `--video cannot be used with ${conflict}` };
  }
  if (flags.captions.length && (flags.video === null || flags.captions.some((value) => value !== 'burn'))) {
    return { error: '--captions takes burn and needs --video' };
  }
  const setUsage = 'try mc shot dev <target> --set <dir> --state <name>';
  if (flags.set !== null) {
    if (!flags.set || !target || flags.state === null || !/^[a-z0-9][a-z0-9-]*$/u.test(flags.state)) return { error: `--set needs a target, directory and lowercase state name — ${setUsage}` };
    const conflict = ['viewport', 'theme', 'out', 'keep', 'compare', 'list'].find((name) => flags[name]);
    if (where !== 'dev' || conflict) return { error: `--set is for dev without ${conflict ? `--${conflict}` : 'prod'} — ${setUsage}` };
  } else if (flags.state !== null) return { error: `--state needs --set — ${setUsage}` };
  if (!PLACES.includes(where)) return { error: `mc shot takes dev or prod first${where ? `, not ${where}` : ''}`, usage: true };
  if (extra.length) return { error: `one target at a time (${extra.join(' ')} is extra)` };
  if (flags.me && where === 'dev') return { error: '--me is for prod — a dev server has only the accounts /dev/login offers' };
  if (flags.here && where === 'prod') return { error: '--here is for dev — production has one app, not one per worktree' };
  if (flags.main && flags.here) return { error: '--main and --here name two trees — give one' };
  if (flags.main && where === 'prod') return { error: '--main is for dev — production has one app, not one per worktree' };
  if ((flags.account || flags.onboarding) && where === 'prod') {
    return { error: '--account and --onboarding are for dev — production signs in as the test account or as you' };
  }
  if (flags.compare && where === 'prod') return { error: '--compare is for dev — production has one tree' };
  if (flags.keep && flags.compare) return { error: '--keep keeps one browser and --compare runs two' };
  if (flags.compare && flags.out) return { error: '--compare writes two files and --out names one — two files need two names' };
  return null;
}

/**
 * The flag a public target does not take, said in one line, or null. A public
 * page is pictured signed out, in the locale its URL carries, and not kept.
 */
function refusePublic(flags, entry) {
  const signedOut = 'a public page is pictured signed out';
  const refusals = [
    ['account', signedOut],
    ['onboarding', signedOut],
    ['locale', `the URL carries the locale (${entry.path})`],
    ['shell', 'a public page has no app shell'],
    ['me', signedOut],
    ['keep', 'a public target is pictured, not kept'],
    ['compare', 'a public page is not compared across trees'],
  ];
  const hit = refusals.find(([name]) => flags[name]);
  return hit ? `--${hit[0]} is not for a public target — ${hit[1]}` : null;
}

function refuseAccount(verb, { flags, positional }) {
  const [where, ...extra] = positional;
  if (where !== 'prod' || extra.length) return `mc shot ${verb} is for prod only — a dev server signs in through /dev/login`;
  if (flags.browser && flags.paste) return 'give --browser or --paste, not both';
  return null;
}

export async function run(argv, deps = {}) {
  const stdout = deps.stdout || process.stdout;
  const stderr = deps.stderr || process.stderr;
  const io = { stdout, stderr, deps };

  if (argv[0] === 'login' || argv[0] === 'logout') return account(argv[0], argv.slice(1), io);
  if (argv[0] === 'next') return next(argv.slice(1), io);
  if (argv[0] === 'close') return close(argv.slice(1), io);
  if (argv[0] === 'sessions') return sessions(argv.slice(1), io);

  let compareRef = null;
  const compareArgv = [];
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg !== '--compare') { compareArgv.push(arg); continue; }
    const value = argv[index + 1];
    compareRef = !value || value.startsWith('--') ? 'main' : value;
    if (value && !value.startsWith('--')) index += 1;
    compareArgv.push(arg);
  }
  const scanned = scanArgs(compareArgv, ROUTES['*']);
  if (scanned.error) {
    stderr.write(`mc: ${scanned.error}\n${scanned.error === '--captions needs a value' ? '' : usage()}`);
    return 2;
  }
  const { flags, positional } = scanned;
  const [where, word] = positional;
  const refused = refuseShot(scanned);
  if (refused) { stderr.write(`mc: ${refused.error}\n${refused.usage ? usage() : ''}`); return 2; }
  const safeArea = parseSafeArea(flags['safe-area']);
  if (!safeArea.ok) { stderr.write(`mc: ${safeArea.error}\n`); return 2; }
  const scroll = parseScroll(flags.scroll);
  if (!scroll.ok) { stderr.write(`mc: ${scroll.error}\n`); return 2; }
  // The acting flags in the order given; --click's count must agree with scanArgs'.
  const isVideo = flags.video !== null;
  const acting = isVideo ? { ok: true, actions: [] } : parseActions(argv, { cwd: deps.cwd || process.cwd(), deps });
  if (!acting.ok) { stderr.write(`mc: ${acting.error}\n`); return 2; }
  const timeout = parseTimeout(flags.timeout);
  if (!timeout.ok) { stderr.write(`mc: ${timeout.error}\n`); return 2; }
  if (acting.actions.filter((action) => action.kind === 'click').length !== flags.click.length) {
    stderr.write('mc: --click was read two ways — report it\n');
    return 2;
  }
  if (flags.shell && !SHELLS.includes(flags.shell)) {
    stderr.write(`mc: --shell is ${SHELLS.join(', ')}, not ${flags.shell}\n`);
    return 2;
  }
  if (flags.theme && !THEMES.includes(flags.theme)) {
    stderr.write(`mc: --theme is light or dark, not ${flags.theme}\n`);
    return 2;
  }
  if (flags.el && flags.shell) {
    stderr.write('mc: --el and --shell both pick what is pictured — give one\n');
    return 2;
  }
  const suffix = isVideo ? '.mp4' : '.png';
  if (flags.out !== null && !flags.out.endsWith(suffix)) {
    stderr.write(`mc: --out ends in ${suffix}, and ${flags.out} does not\n`);
    return 2;
  }
  if (!flags.list && !word) {
    stderr.write(`mc: mc shot ${where} needs a target — a path under /app or /admin, or a name from mc shot ${where} --list\n`);
    return 2;
  }

  const env = deps.env || process.env;
  const cwd = deps.cwd || process.cwd();
  const chosen = shotWorktree({ cwd, env, here: flags.here, main: flags.main, deps });
  if (!chosen.worktree) { stderr.write(`mc: ${chosen.error}\n`); return 1; }
  const { worktree } = chosen;
  const shot = readShotDeclaration(worktree);
  if (!shot.ok) { stderr.write(`mc: ${shot.error}\n`); return 1; }
  const declared = shot.declaration;

  if (flags.list) return listing(declared, { stdout });

  const target = resolveTarget(word, declared);
  if (!target.ok) { stderr.write(`mc: ${target.error}\n`); return 2; }
  const entry = target.target.name ? (declared.targets.find((item) => item.name === target.target.name) ?? null) : null;
  const isPublic = target.public === true;
  if (isPublic) {
    // Refused before a server or a token: a public page is pictured signed out, in its URL's locale.
    if (isVideo) { stderr.write('mc: --video is not for a public target\n'); return 2; }
    const flag = refusePublic(flags, entry);
    if (flag) { stderr.write(`mc: ${flag}\n`); return 2; }
  }
  if (flags.set && !['desktop', 'iphone'].every((name) => Object.hasOwn(declared.viewports, name))) {
    stderr.write('mc: --set needs the declared desktop and iphone viewports — try mc shot dev <target> --set <dir> --state <name>\n');
    return 2;
  }
  const video = isVideo ? readVideo(flags.video, declared, { cwd, deps }) : null;
  if (video && !video.ok) { stderr.write(`mc: ${video.error}\n`); return 2; }
  const viewport = video?.viewport ?? parseViewport(flags.viewport ?? (isPublic ? entry.viewport : undefined), declared);
  if (!viewport.ok) { stderr.write(`mc: ${viewport.error}\n`); return 2; }

  const read = readDeclaration(worktree);
  if (!read.ok) { stderr.write(`mc: ${read.error}\n`); return 1; }
  const { declaration } = read;

  // Where the app is, and who signs in. Three cases and no fourth.
  let baseUrl = null;
  let signIn = null;
  let who = flags.account || 'seeded';
  let served = null;
  let serverId = null;
  // The slot wait and server start of a dev shot (ensureAppServer's timing), and the clock the capture is timed on.
  let serverTiming = null;
  const clock = deps.clock || (() => performance.now());
  let resolved = null;
  let compareSelection = null;
  const secrets = [];
  if (isPublic) {
    // A public page signs nobody in: no /dev/login, no token, no session.
    who = null;
    signIn = { kind: 'none' };
    if (where === 'dev') {
      const app = await (deps.ensureAppServer || ensureAppServer)(worktree, declaration, { json: flags.json, stdout: stderr, deps: { holderVerb: 'shot', ...deps } });
      if (!app.ok) return answerStartFailure(app, { flags, stdout, stderr });
      baseUrl = app.baseUrl;
      serverTiming = app.timing ?? { slot_wait_ms: 0, server_ms: 0 };
      served = (deps.servedTree || servedTree)(worktree, app.server);
      serverId = app.server?.instance_id ?? null;
      if (!flags.json) stderr.write(`mc: serving ${served.line}\n`);
    } else {
      baseUrl = prodBase(declaration);
      if (!baseUrl) { stderr.write(`mc: ${worktree} declares no production base_url\n`); return 1; }
    }
  } else if (where === 'dev') {
    // Refused before a server is started, so a wrong name costs no server.
    resolved = resolveAccount(declared, { account: flags.account, onboarding: flags.onboarding, entry });
    if (!resolved.ok) { stderr.write(`mc: ${resolved.error}\n`); return 2; }
    if (flags.compare) {
      compareSelection = (deps.compareSide || compareSide)(compareRef || 'main', { env, cwd, hereWorktree: worktree, git: deps.git });
      if (!compareSelection.ok) { stderr.write(`${compareSelection.error.startsWith('mc:') ? '' : 'mc: '}${compareSelection.error}\n`); return compareSelection.code; }
    }
    const app = await (deps.ensureAppServer || ensureAppServer)(worktree, declaration, { json: flags.json, stdout: stderr, deps: { holderVerb: 'shot', ...deps } });
    if (!app.ok) return answerStartFailure(app, { flags, stdout, stderr });
    baseUrl = app.baseUrl;
    serverTiming = app.timing ?? { slot_wait_ms: 0, server_ms: 0 };
    served = (deps.servedTree || servedTree)(worktree, app.server);
    serverId = app.server?.instance_id ?? null;
    if (!flags.json) stderr.write(`mc: ${flags.compare ? 'here: ' : ''}serving ${served.line}\n`);
    who = resolved.account;
    signIn = { kind: 'url', url: `${baseUrl}${resolved.path}` };
  } else {
    baseUrl = prodBase(declaration);
    if (!baseUrl) { stderr.write(`mc: ${worktree} declares no production base_url\n`); return 1; }
    if (flags.me) {
      const session = await sessionForShot(baseUrl, deps);
      if (session.error) { stderr.write(`mc: ${session.error}\n`); return 1; }
      secrets.push(session.cookie, session.token);
      signIn = { kind: 'session', cookie: session.cookie };
      who = 'me';
    } else {
      const held = await (deps.tokenFor || tokenFor)(declaration, env);
      if (!held.token) { stderr.write('mc: no test-account token — printf %s <token> | mc test token --set\n'); return 1; }
      secrets.push(held.token);
      signIn = { kind: 'url', url: `${baseUrl}${declaration.account?.route || '/demo/'}${held.token}` };
    }
  }

  const theme = video?.theme ?? flags.theme;
  const named = flags.set ? join(resolve(cwd, flags.set), `${flags.state}-desktop-light.png`) : flags.out
    ? resolve(cwd, flags.out)
    : outPath({
      dir: join(mcHome(env), 'shots'),
      now: deps.now ? deps.now() : new Date(),
      where,
      me: who === 'me',
      target: target.label,
      shell: flags.shell,
      element: flags.el,
      viewport: viewport.label,
      theme,
      suffix,
    });
  const out = isVideo ? `${named.slice(0, -4)}.webm` : named;
  mkdirSync(dirname(out), { recursive: true });

  const request = buildRequest({
    baseUrl,
    account: who,
    signIn,
    target: target.target,
    element: flags.el,
    shell: flags.shell,
    full: flags.full,
    viewport: viewport.viewport,
    theme,
    locale: video?.locale ?? flags.locale,
    out,
    safeArea: safeArea.safeArea,
    scroll: scroll.scroll,
    measure: flags.measure,
    onboarding: resolved?.state === 'fresh',
    actions: acting.actions,
    timeoutMs: timeout.timeoutMs,
    allowUnsettled: flags['allow-unsettled'],
    public: isPublic,
  });
  const scrub = scrubber(secrets);
  if (video) {
    const recording = { ...request, mode: 'video', scenes: video.scenes };
    const captureEnv = withoutToken(env, declaration);
    const ran = (deps.runCapture || runCapture)({
      worktree, declaration: declared, request: recording, env: captureEnv, deps,
    });
    const code = answerVideo(ran, {
      request: recording, out: named, video, burn: flags.captions.length > 0, stdout, stderr, scrub, env: captureEnv, deps,
    });
    if (code === 0 && flags.open) openFile(named, deps);
    return code;
  }
  if (flags.set) {
    return captureSet({ worktree, declared, request, env: withoutToken(env, declaration), flags, served, who, scrub, stdout, stderr, deps, clock, serverTiming });
  }
  if (flags.keep) {
    return keep({
      worktree,
      declared,
      request,
      session: {
        where, worktree, account: who, target: word, viewport: viewport.label, base_url: baseUrl, server_id: serverId,
        ...(where === 'dev' ? { sign_in_path: resolved.path } : {}),
      },
      served,
      env: withoutToken(env, declaration),
      flags,
      scrub,
      stdout,
      stderr,
      deps,
    });
  }
  if (flags.compare) {
    return runCompare({
      worktree,
      ref: compareRef || 'main',
      side: compareSelection,
      declared,
      request,
      signInPath: resolved.path,
      served,
      servedTree: deps.servedTree || servedTree,
      env: withoutToken(env, declaration),
      json: flags.json,
      open: flags.open,
      scrub,
      stdout,
      stderr,
      openFile: (file) => openFile(file, deps),
      assessCapture,
      deps: { ...deps, env, cwd },
    });
  }
  const shotStart = clock();
  const ran = (deps.runCapture || runCapture)({ worktree, declaration: declared, request, env: withoutToken(env, declaration), deps });
  // The timing line is stderr only, after the capture has been answered; `--json` carries it as `timing` instead.
  const timing = timingOf(serverTiming, clock() - shotStart);
  if (!ran.ok) {
    stderr.write(`mc: ${scrub(ran.error)}\n`);
    if (!flags.json) stderr.write(`mc: timing — ${timingText(timing)}\n`);
    return 1;
  }
  const code = answer(ran.result, {
    request, served, who, json: flags.json, open: flags.open, scrub, stdout, stderr, deps,
    worktree, script: declared.argv.join(' '), timing,
  });
  if (!flags.json) stderr.write(`mc: timing — ${timingText(timing)}\n`);
  return code;
}

/** Capture each rendering independently, retaining completed files on failure. */
function captureSet({ worktree, declared, request, env, flags, served, who, scrub, stdout, stderr, deps, clock, serverTiming }) {
  const renderings = [
    ['desktop', 'desktop', 'light'], ['desktop', 'desktop', 'dark'],
    ['phone', 'iphone', 'light'], ['phone', 'iphone', 'dark'],
  ];
  const files = [];
  const results = [];
  const start = clock();
  let failed = null;
  for (const [label, viewport, theme] of renderings) {
    const rendering = `${label}-${theme}`;
    const current = { ...request, viewport, theme, out: join(dirname(request.out), `${flags.state}-${rendering}.png`) };
    const ran = (deps.runCapture || runCapture)({ worktree, declaration: declared, request: current, env, deps });
    let diagnostic = '';
    const sink = { write: (part) => { diagnostic += part; } };
    let result = ran.ok ? ran.result : { ok: false, error: ran.error };
    if (result?.ok === true && result.file !== current.out) {
      result = { ok: false, error: 'the capture script did not name the requested output' };
    }
    const code = result && typeof result.ok === 'boolean' ? answer(result, {
      request: current, served, who, scrub, stdout: sink, stderr: sink, deps,
      worktree, script: declared.argv.join(' '),
    }) : 1;
    results.push({ rendering, result: result ?? null });
    if (diagnostic && !flags.json) {
      for (const line of diagnostic.trimEnd().split('\n')) {
        if (line !== current.out) stderr.write(`${rendering}: ${line}\n`);
      }
    }
    if (code !== 0) { failed = rendering; if (!flags.json) stderr.write(`mc: ${rendering} failed\n`); break; }
    files.push(current.out);
    if (!flags.json) stdout.write(`${current.out}\n`);
    if (flags.open) openFile(current.out, deps);
  }
  const timing = timingOf(serverTiming, clock() - start);
  if (flags.json) stdout.write(`${scrub(JSON.stringify({ ok: !failed, files, results, ...(failed ? { failed } : {}), timing }, null, 2))}\n`);
  else stderr.write(`mc: timing — ${timingText(timing)}\n`);
  return failed ? 1 : 0;
}

/**
 * The shot's own time in whole seconds: the slot wait and the server start where there was a server (ensureAppServer's
 * `timing`, in ms), then the capture's run. Prod has no server, so it is the capture alone.
 */
function answerStartFailure(app, { flags, stdout, stderr }) {
  const timing = timingOf(app.timing ?? { slot_wait_ms: 0, server_ms: 0 }, 0);
  if (flags.json) stdout.write(`${JSON.stringify({ ok: false, error: app.error, timing }, null, 2)}\n`);
  else {
    stderr.write(`mc: ${app.error}\n`);
    stderr.write(`mc: timing — ${timingText(timing)} (server start failed)\n`);
  }
  return 1;
}

function timingOf(server, shotMs) {
  const seconds = (ms) => Math.round(ms / 1000);
  return server
    ? { slot_wait_s: seconds(server.slot_wait_ms), server_start_s: seconds(server.server_ms), shot_s: seconds(shotMs) }
    : { shot_s: seconds(shotMs) };
}

/** The timing line's words, after `mc: timing — `. */
function timingText(timing) {
  return 'slot_wait_s' in timing
    ? `slot wait ${timing.slot_wait_s} s, server start ${timing.server_start_s} s, shot ${timing.shot_s} s`
    : `shot ${timing.shot_s} s`;
}

/** Decide whether to report a picture, and whether the capture exits 1. */
function assessCapture(result, {
  request, who = null, picture = true, worktree = '<unknown worktree>', script = '<unknown script>',
}) {
  const reject = (error, details = []) => ({ error, details, code: 1 });
  if (predatesWaitFor(request, result)) {
    return reject(`the capture script ${script} in ${worktree} predates wait-for; rebase onto main and try again`);
  }
  if (!result.ok) {
    if (result.code === 'not-loaded' && typeof request?.out === 'string') {
      rmSync(request.out, { force: true });
    }
    const message = result.code === 'not-loaded'
      ? `the page did not load — ${result.error || 'no readiness reason was given'}`
      : (result.error || result.code || 'the capture failed');
    // A page that crashed before the picture still says why.
    const details = errorLines(result);
    if (result.code === 'not-signed-in' && who === 'me') details.push('mc shot login prod');
    return reject(message, details);
  }
  if (picture && (typeof result.file !== 'string' || !result.file)) {
    return reject('the capture script said ok and named no file');
  }
  // A picture asked with actions is one only if the script says it did them.
  const gap = actionGap(request, result, { worktree, script });
  if (gap) return reject(gap);
  // A failed gate, step or eval still has a picture. A page error is information.
  const access = accessLine(result.access);
  const report = reportLines(result);
  return { access, report, code: access?.failed || report.failed ? 1 : 0 };
}

/**
 * A capture's result line, printed: the path alone first, the URL, the measure
 * line, the access line, then what the shot met (`reportLines`) and the
 * warnings — or `--json`'s object. The exit code: 1 for a failure, a step that
 * failed, an eval that threw or a gate that did not hold, else 0. A kept
 * browser's every step is printed here too (src/mc/commands/shot-session.js),
 * so a session reads a step as it reads a shot; `picture: false` is a step asked for no picture,
 * which answers without the path line.
 */
export function answer(result, {
  request, served = null, who = null, json = false, open = false, picture = true, timing = null,
  scrub = (text) => String(text), stdout, stderr, deps = {}, worktree, script,
}) {
  const { error, details, access, report, code } = assessCapture(result, { request, who, picture, worktree, script });
  if (error) {
    stderr.write(`mc: ${scrub(error)}\n`);
    for (const line of details) stderr.write(`${scrub(line)}\n`);
    return code;
  }
  if (json) {
    const shown = { ...result, ...(served ? { served } : {}), ...(timing ? { timing } : {}) };
    stdout.write(`${scrub(JSON.stringify(shown, null, 2))}\n`);
  } else {
    if (picture) stdout.write(`${result.file}\n`);
    if (result.url) stdout.write(`${scrub(result.url)}\n`);
    // The numbers, one line, after the path: what a layout question turns on.
    if (result.measure) stdout.write(`${scrub(JSON.stringify({ measure: result.measure, safe_area: result.safe_area ?? null }))}\n`);
    if (access && !access.failed) stdout.write(`${scrub(access.line)}\n`);
    for (const line of report.lines) stdout.write(`${scrub(line)}\n`);
    for (const warning of result.warnings || []) stdout.write(`mc: warning — ${scrub(warning)}\n`);
  }
  if (access?.failed) stderr.write(`mc: ${scrub(access.line)}\n`);
  if (open && picture && result.file) openFile(result.file, deps);
  return code;
}

async function storedSecret(name, deps) {
  return String(await (deps.getSecret || getSecret)(name) || '').trim();
}

/** Do not send a bearer to a worktree-configurable URL or follow redirects. */
async function postShotSession(path, deps, token) {
  try {
    return await (deps.fetch || globalThis.fetch)(`${SHOT_PROD_URL}${path}`, {
      method: 'POST',
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      redirect: 'error',
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    return null;
  }
}

async function sessionForShot(baseUrl, deps) {
  const token = await storedSecret(SHOT_TOKEN, deps).catch(() => '');
  if (!token) {
    const cookie = await storedSecret(SESSION_SECRET, deps).catch(() => '');
    return cookie ? { cookie } : { error: 'you are not signed in for shots — mc shot login prod' };
  }
  if (baseUrl !== SHOT_PROD_URL) return { error: `shot tokens are only for ${SHOT_PROD_URL}` };

  const response = await postShotSession(SHOT_SESSION_PATH, deps, token);
  if (response?.status === 401) return { error: 'your shot token is no longer accepted — mc shot login prod' };
  if (response?.status === 404) {
    // Keep an explicitly stored browser session usable if production is rolled back.
    const cookie = await storedSecret(SESSION_SECRET, deps).catch(() => '');
    return cookie ? { cookie, token } : { error: SHOT_SESSIONS_NOT_DEPLOYED };
  }
  if (!response?.ok) return { error: `could not exchange your shot token${response ? ` (HTTP ${response.status})` : ''}` };

  const cookie = response.headers.getSetCookie()
    .map((header) => /^memoro_session=([^;\s]+)/u.exec(header)?.[1])
    .find(Boolean);
  return cookie ? { cookie, token } : { error: 'production returned no shot session' };
}

async function loginByCode({ stdout, stderr, deps }) {
  // The new route rejects a request without a token before doing any work.
  // Older production accepts device init but would issue a general device token.
  const response = await postShotSession(SHOT_SESSION_PATH, deps);
  if (response?.status !== 401) {
    stderr.write(`mc: ${response?.status === 404 ? SHOT_SESSIONS_NOT_DEPLOYED : 'could not check whether production supports shot sessions'}\n`);
    return 1;
  }
  const fetchImpl = deps.fetch || globalThis.fetch;
  return runDeviceFlow({
    apiUrl: SHOT_PROD_URL,
    client: 'mc-shot',
    account: SHOT_TOKEN,
    launchBrowser: false,
    openBrowserFn: deps.openBrowserFn,
    sleep: deps.sleep,
    memoroFetchAnon: (url, path, options) => memoroFetchAnon(url, path, {
      ...options,
      fetchImpl: (requestUrl, request) => fetchImpl(requestUrl, { ...request, redirect: 'error' }),
      curlFallback: false,
    }),
    setSecret: deps.setSecret,
    startMessage: ({ url, code, minutes }) => (
      `Open ${url} on any device where you are signed in,\n`
      + `check that it says mc shot and the code ${code}, and press Allow. Waiting (${minutes} min)…`
    ),
    successMessage: 'mc: your shot token is stored — mc shot prod <target> --me',
    deniedMessage: 'mc: the sign-in was denied — nothing was stored',
    stdout,
    stderr,
  });
}

async function logout({ stdout, stderr, deps }) {
  let token;
  try {
    token = await storedSecret(SHOT_TOKEN, deps);
  } catch {
    stderr.write('mc: could not read your shot token from the keychain\n');
    return 1;
  }
  if (token) {
    const response = await postShotSession(`${SHOT_SESSION_PATH}/revoke`, deps, token);
    if (!response?.ok && response?.status !== 401) {
      stderr.write('mc: could not revoke your shot token — nothing was deleted; try mc shot logout prod again\n');
      return 1;
    }
  }
  const forget = deps.deleteSecret || deleteSecret;
  await forget(SHOT_TOKEN);
  await forget(SESSION_SECRET);
  stdout.write('mc: your session is forgotten\n');
  return 0;
}

/** The signals that end a login a person sits at: Ctrl-C, a kill, a closed terminal. */
const LOGIN_INTERRUPTS = ['SIGINT', 'SIGTERM', 'SIGHUP'];

/**
 * The browser login's profile: a directory of its own for this one sign-in,
 * 0700, removed whatever the capture did — a session, a refusal, a timeout, a
 * script that could not run. While the browser is open it holds a production
 * sign-in; what mc keeps of it is the session it reads back, in the keychain.
 *
 * The capture blocks mc (`spawnSync`), and a signal's default action would end
 * mc inside it with the profile left behind. So the signals are held while it
 * runs: the script, in the same terminal, gets Ctrl-C itself and returns; the
 * profile goes; one turn of the loop delivers what was held, and it then ends
 * mc as it would have, before anything is stored. A signal sent to mc alone
 * waits for the script the same way, at most the capture's timeout.
 */
async function withLoginProfile(deps, capture) {
  const profileDir = mkdtempSync(join(deps.tmpdir || tmpdir(), 'mc-shot-profile-'));
  let held = null;
  const hold = (signal) => { held = signal; };
  for (const signal of LOGIN_INTERRUPTS) process.on(signal, hold);
  try {
    return capture(profileDir);
  } finally {
    try {
      // A browser that is still going down may write once more: retry rather than leave the profile.
      rmSync(profileDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      await new Promise((resolve) => { setImmediate(resolve); });
    } finally {
      for (const signal of LOGIN_INTERRUPTS) process.off(signal, hold);
    }
    if (held) process.kill(process.pid, held);
  }
}

/** `mc shot login prod [--browser | --paste]` and `mc shot logout prod`. */
async function account(verb, argv, { stdout, stderr, deps }) {
  const scanned = scanArgs(argv, ROUTES[verb]);
  if (scanned.error) { stderr.write(`mc: ${scanned.error}\n${usage()}`); return 2; }
  const refused = ROUTES[verb].check(scanned);
  if (refused) { stderr.write(`mc: ${refused}\n`); return 2; }
  if (verb === 'logout') return logout({ stdout, stderr, deps });
  if (!scanned.flags.browser && !scanned.flags.paste) return loginByCode({ stdout, stderr, deps });

  let session = null;
  if (scanned.flags.paste) {
    const raw = await (deps.readStdin || readStdin)();
    session = String(raw || '').trim().replace(/^memoro_session=/u, '').trim();
    if (!session) {
      stderr.write('mc: nothing was pasted — pipe the memoro_session cookie value in on stdin\n');
      return 1;
    }
  } else {
    const env = deps.env || process.env;
    const worktree = sharedWorktree(env);
    if (!worktree) { stderr.write(`mc: ${NO_SHARED_WORKTREE}\n`); return 1; }
    const shot = readShotDeclaration(worktree);
    if (!shot.ok) { stderr.write(`mc: ${shot.error}\n`); return 1; }
    const read = readDeclaration(worktree);
    if (!read.ok) { stderr.write(`mc: ${read.error}\n`); return 1; }
    const baseUrl = prodBase(read.declaration);
    if (!baseUrl) { stderr.write(`mc: ${worktree} declares no production base_url\n`); return 1; }
    const ran = await withLoginProfile(deps, (profileDir) => runCapture({
      worktree, declaration: shot.declaration, request: buildLoginRequest({ baseUrl, profileDir }), env, deps,
    }));
    if (!ran.ok) { stderr.write(`mc: ${ran.error}\n`); return 1; }
    if (!ran.result.ok) { stderr.write(`mc: ${ran.result.error || ran.result.code || 'the login failed'}\n`); return 1; }
    session = String(ran.result.session || '').trim();
    if (!session) { stderr.write('mc: the capture script said ok and gave no session\n'); return 1; }
  }
  await (deps.setSecret || setSecret)(SESSION_SECRET, session);
  stdout.write('mc: your session is stored — mc shot prod <target> --me\n');
  return 0;
}

/**
 * Which tree the server is serving, said rather than assumed: the branch and
 * commit it was built from, and the files edited since it started — none
 * after `ensureAppServer`, which starts a fresh one when there are. A port is
 * the server's opinion of itself; this is the evidence. A server built with
 * uncommitted changes says how many (`built_from.dirty`), so two trees at the
 * same commit are not read as the same tree (2026-10-16: a `--compare` of an
 * edited worktree against its own HEAD printed `@ <commit>` on both sides).
 */
export function servedTree(worktree, server, deps = {}) {
  const git = deps.git || ((args) => runGit(worktree, args));
  const branch = String(git(['branch', '--show-current']).stdout || '').trim() || '(detached)';
  const commit = String(server?.built_from?.commit || git(['rev-parse', 'HEAD']).stdout || '').trim().slice(0, 10);
  const dirty = server?.built_from?.dirty;
  const uncommitted = Array.isArray(dirty) ? dirty.length : null;
  const url = server?.url || null;
  const edits = uncommitted ? ` + ${uncommitted} uncommitted ${uncommitted === 1 ? 'file' : 'files'}` : '';
  return {
    worktree, branch, commit, uncommitted, url,
    line: `${worktree} — ${branch} @ ${commit}${edits}${url ? ` on ${url}` : ''}`,
  };
}

/**
 * The script gets no sign-in credentials in its environment, even if they
 * were exported in the shell. Its sign-in is in the request file alone.
 */
function withoutToken(env, declaration) {
  const next = { ...env };
  for (const name of [declaration?.account?.token_env, declaration?.account?.url_env, SHOT_TOKEN, SESSION_SECRET]) {
    if (name) delete next[name];
  }
  return next;
}

function prodBase(declaration) {
  const url = declaration?.environments?.prod?.base_url;
  return url ? String(url).replace(/\/+$/u, '') : null;
}

/** What `.mc/shot.json` offers: its targets and its viewports. */
function listing(declared, { stdout }) {
  stdout.write('targets:\n');
  for (const target of declared.targets) stdout.write(`  ${target.name}  ${target.path || ''}\n`);
  stdout.write(`viewports (default ${declared.default_viewport || 'desktop'}):\n`);
  for (const [name, size] of Object.entries(declared.viewports || {})) {
    stdout.write(`  ${name}  ${size.width}x${size.height}@${size.dpr ?? 1}${size.mobile ? ' mobile' : ''}\n`);
  }
  stdout.write('  or WxH[@dpr]\n');
  const table = accountTable(declared);
  if (table) {
    stdout.write(`accounts (default ${declared.default_account || 'seeded'}):\n`);
    for (const [name, account] of Object.entries(table)) {
      stdout.write(`  ${name}  ${Object.keys(account?.onboarding || {}).join(', ')}  ${account?.summary || ''}\n`);
    }
  }
  return 0;
}

/** Belt and braces: a secret the script echoed anyway is not passed on. */
function scrubber(secrets) {
  const live = secrets.filter(Boolean);
  return (text) => live.reduce((out, secret) => out.split(secret).join('<redacted>'), String(text));
}

export function openFile(file, deps) {
  const how = openCommandFor((deps.platform || platform)());
  if (!how) return;
  const child = (deps.spawn || spawn)(how.cmd, [...how.args, file], { detached: true, stdio: 'ignore' });
  child.on?.('error', () => {});
  child.unref?.();
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

export function usage() {
  return commandUsage('shot');
}
