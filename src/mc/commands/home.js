/**
 * `mc` — the front door.
 *
 * One surface that lists, and no more (decision mc-3, sharpened 2026-08-29:
 * `--watch` went — a page redrawn on a timer is not a live page, and the
 * real one comes later; that later is `page-live.js`). Bare `mc` used to
 * print the V1 sessions table; `mc status`, `mc list` and the workarea verb
 * each printed a list of their own. They are one page now, and it is the one
 * a person lands on.
 *
 * What it prints is `page-collect.js`'s sections drawn by
 * `page-render.js`. What it does after printing depends only on where it is
 * printing to:
 *
 *   - a terminal      the page, then a menu — a number in the frame above the
 *                     prompt opens its row: a horizon, a programme, a part's
 *                     goal (`mc goal show`). The page stays true while
 *                     the menu waits: every 30 seconds the rows that changed
 *                     are rewritten where they stand
 *   - a pipe, --json  the page, and exit 0. Nothing prompts, ever, and
 *                     nothing loops — the fork is `interactive()` below and
 *                     there is no second opinion about it
 *
 * Every print fetches `origin/main` first (ruling 20); the goals are read
 * from `~/mc/programs/`. `prs.json` comes from cache with its age; at a terminal the page
 * refills it itself when it is five minutes old (`freshFor`), `f` at the menu
 * and `--fresh` ask GitHub now, and a pipe reads the cache as it is.
 * `--offline` skips the fetch.
 *
 * `--json` prints the same object the renderer takes, so the two surfaces
 * cannot drift.
 */
import { spawnSync } from 'node:child_process';

import { providerPriorities } from '../../adapters/index.js';
import { getPackageVersion } from '../../lib/version.js';
import { run as runGit } from '../git.js';
import { checkAndPrintFreshInstall } from '../first-run.js';
import { PRS_STALE_SECONDS } from '../page-cache.js';
import { collectPage } from '../page-collect.js';
import { CLEAR_ALL } from '../page-frame.js';
import { LIVE_MIN_COLUMNS, RESTART, liveReader, plainReader } from '../page-live.js';
import { deskKey } from '../page-desk.js';
import { flightRows, maintenanceItems } from '../page-overview.js';
import { colourFor, columnsFor, renderPageLines } from '../page-render.js';
import { interactive } from '../prompt.js';
import { childEnv, mcCheckout } from '../run-control.js';
import { RETIRED_VERBS, retiredLines } from '../../mc-verbs.js';

const USAGE = [
  'usage — mc                       the page, and at a terminal a way in',
  '        mc --json [--fresh|--offline]   the same page, as one object',
].join('\n');

export function usage() {
  return USAGE;
}

export async function run(argv, deps = {}) {
  const stdout = deps.stdout || process.stdout;
  const stderr = deps.stderr || process.stderr;
  const env = deps.env || process.env;
  const opts = parsePageArgs(argv);
  if (opts.error) {
    stderr.write(`mc: ${opts.error}\n`);
    stderr.write(`${USAGE}\n`);
    return 2;
  }

  // A fresh install lands here first, so the hint belongs here — on stderr,
  // so `--json` stays parseable. It costs one `existsSync` on every machine
  // that has ever run `mc new`; only a genuinely fresh one asks the keychain.
  await (deps.checkAndPrintFreshInstall || checkAndPrintFreshInstall)();

  const collect = deps.collect || collectPage;
  const version = await getPackageVersion().catch(() => '');
  // The live loop draws through this closure, preserving the open screen
  // and whether the operations view's details are shown.
  let expand = false;
  let screen = HOME;
  // At a terminal the page keeps its own pull requests current: every draw,
  // the live loop's included, asks GitHub when the cache is older than five
  // minutes (page-collect.js, `fresh: 'stale'`). A pipe reads the cache as it
  // always has, so a script reaches the network only when it asks to. `f` at
  // the menu asks now, once (`freshOnce`).
  //
  // One ask per five minutes per open page whatever the answer was: a `gh`
  // that fails — a locked keychain, no network — must not be asked again on
  // every thirty-second redraw (2026-09-20: a modal per ask).
  const live = (deps.interactive || interactive)();
  let freshOnce = false;
  let askedAt = -Infinity;
  const clock = deps.clock || (() => Date.now());
  // The commit mc is running from, read when the page starts and again at
  // every draw. Node read its module graph once, at start, so a page left open
  // while `~/mc/self` fast-forwards goes on drawing with the old code: on
  // 2026-10-26 a page started the morning before showed codex-models as
  // `invalid — steps[2].kind: unknown key` a day after the review kind had
  // landed. A page whose commit has moved starts again instead (`restartPage`),
  // the way `mc run --update` hands the runner over.
  const commitOf = deps.commit || codeCommit;
  const startedOn = live ? commitOf() : null;
  let movedTo = null;
  // One way to make a page, used by both surfaces: the width and the
  // colour are read per draw.
  //
  // Draws may overlap: the live loop's frame can still be collecting when `r` asks for a redraw. Each call is
  // numbered as it starts and its data is kept for the menu only when no call that started later has been kept
  // already, so a slow older collect never puts older numbers under a newer page (`current`).
  let started = 0;
  let kept = 0;
  let latest = null;
  // What the numbers of the last drawn frame open.
  let drawn = new Map();
  const draw = (data) => {
    const lines = renderPageLines(data, {
      columns: columnsFor(stdout), colour: colourFor(stdout, env), version, expand, ...screen,
    });
    drawn = lines.targets;
    return { data, restart: movedTo !== null, key: pageKey(data), lines };
  };
  // `again` draws the open screen from what is already read: a horizon or a programme opened collects nothing.
  const page = async ({ again = false } = {}) => {
    if (again && latest) return draw(latest);
    const call = ++started;
    const fresh = freshFor({ opts, live, once: freshOnce, now: clock(), askedAt });
    freshOnce = false;
    // The sources only `o` or `m` draws are read when their view is open.
    const views = { operations: screen.operations, maintenance: screen.maintenance };
    const data = await collect({ fresh, offline: opts.offline, views });
    if (data?.caches?.prs?.asked) askedAt = clock();
    const now = startedOn ? commitOf() : null;
    if (now && now !== startedOn) movedTo = now;
    if (call > kept) {
      kept = call;
      latest = data;
    }
    // A collect a later one overtook draws the later one's data: what the numbers mean never goes back.
    return draw(latest);
  };
  if (opts.json) {
    stdout.write(`${JSON.stringify(await collect({ fresh: opts.fresh, offline: opts.offline }), null, 2)}\n`);
    return 0;
  }
  const first = await page();
  stdout.write(`${first.lines.join('\n')}\n`);

  // A pipe, a script and `--json` see exactly the page and nothing else. A
  // person at a terminal is asked instead of being handed a grammar — and
  // only there does anything refresh, because this is the only place that
  // knows there is a terminal to refresh.
  if (!live) return 0;
  // A test's reader may be a function of the page closure, to draw frames as the live loop does.
  const reader = typeof deps.reader === 'function' ? deps.reader({ page, first }) : deps.reader || readerFor({ stdout, lines: first.lines, page, key: first.key });
  return menu(first.data, {
    stdout, stderr, env, page, reader, expand: (on) => { expand = on; }, fresh: () => { freshOnce = true; },
    showGoal: deps.showGoal, current: () => latest, targets: () => drawn,
    go: (next) => { screen = next; },
    restart: () => (deps.restartPage || restartPage)({ stdout, env, from: startedOn, to: movedTo }),
  });
}

/** The commit of the checkout mc runs from, or null: not a checkout, or git did not answer. */
export function codeCommit({ checkout = mcCheckout(), spawn = (_git, args) => runGit(undefined, args) } = {}) {
  if (!checkout) return null;
  const out = spawn('git', ['-C', checkout, 'rev-parse', 'HEAD'], { encoding: 'utf8' });
  return out.status === 0 ? String(out.stdout).trim() || null : null;
}

/**
 * `mc` again, on the code that is on disk now, in this terminal, with the
 * same arguments.
 *
 * The process is replaced (`process.execve`), not waited on: a child under a
 * waiting parent left one parked `mc` per restart, and after a day of
 * fast-forwards in `~/mc/self` a tab held a chain of them. Replaced, only the
 * newest page's process is left. The shell wrapper's fd 3 does not survive
 * the exec: Node marks every inherited descriptor close-on-exec at startup
 * (`uv_disable_stdio_inheritance`) and its `execve` clears that only for 0-2.
 * Nothing in mc writes fd 3 since `emitCd` went (#561), so nothing a person
 * sees is lost; the new image is started without `--emit-shell-directives`
 * and without `MC_EMIT_SHELL_DIRECTIVES` (`childEnv`), so it makes no claim
 * on a descriptor it does not hold. Anything that writes fd 3 again owns
 * carrying it across this exec.
 * A replaced process runs no `finally` and no `exit` handler, which is why
 * the live reader's `ask` has given the terminal back (timer, resize
 * listener, raw mode, `/dev/tty`) before `menu` calls this.
 *
 * At a terminal the screen and the scrollback are cleared first, so the tab
 * holds one page rather than one more per restart. A stdout that is not a TTY
 * gets the line it always got. Where `execve` is missing (Node 22 before
 * 22.15) or throws, mc waits on a child as it did before and leaves with its
 * code.
 */
export function restartPage({
  stdout, env = process.env, from, to, spawn = spawnSync, argv = process.argv, execve = process.execve,
}) {
  const short = (sha) => String(sha || '').slice(0, 8);
  const tty = stdout.isTTY === true;
  stdout.write(`${tty ? CLEAR_ALL : '\n'}mc: mc moved from ${short(from)} to ${short(to)} under this page — starting it again on the new code\n`);
  if (typeof execve === 'function') {
    try {
      const args = argv.slice(1).filter((arg) => arg !== '--emit-shell-directives');
      execve(process.execPath, [process.execPath, ...args], childEnv(env));
      // Never reached on a real exec; a test's `execve` returns here.
      return 0;
    } catch { /* the child below, as before */ }
  }
  const run = (fds) => spawn(process.execPath, argv.slice(1), { stdio: ['inherit', 'inherit', 'inherit', ...fds], env });
  let child = null;
  try {
    child = run(env.MC_EMIT_SHELL_DIRECTIVES === '1' ? [3] : []);
  } catch {
    child = run([]);
  }
  if (child?.error) child = run([]);
  return child?.status ?? 1;
}

/**
 * What one draw asks of GitHub: everything under `--fresh` or after `f`;
 * at a terminal, a stale cache's refill (`'stale'`) at most once per
 * `PRS_STALE_SECONDS` since this page last asked, however that ask went;
 * otherwise nothing.
 */
export function freshFor({ opts, live, once = false, now, askedAt = -Infinity }) {
  if (opts.fresh || once) return true;
  if (!live || opts.offline) return false;
  return now - askedAt >= PRS_STALE_SECONDS * 1000 ? 'stale' : false;
}

/**
 * Live, or the page as it always was.
 *
 * Narrower than `columnsFor`'s floor and every row of the page wraps, which
 * makes every row of the live loop's arithmetic wrong; there the page is
 * printed once and read the old way rather than written to the wrong rows.
 */
export function readerFor({ stdout, lines, page, key = null }) {
  if (Number(stdout.columns) >= LIVE_MIN_COLUMNS) return liveReader({ stdout, lines, page, key });
  return plainReader({ stdout });
}

/** Which landings are queued or running and which deploy is under way, without their clocks. */
function mergeFacts(data) {
  const merges = (data?.merges?.repos || []).map((repo) => {
    const landings = repo.landings?.length ? repo.landings : repo.landing ? [repo.landing] : [];
    const refs = landings.flatMap((item) => (item.prs || []).map((pr) => `#${pr.number}`));
    return landings.length || repo.waiting?.length ? `${repo.repo}:${refs.join(' ')}:${repo.waiting?.length || 0}` : null;
  });
  const production = data?.runner?.production || {};
  const running = production.running ? `deploy:${production.running.short || production.short || ''}:${production.running.late ? 'late' : ''}` : null;
  const preparing = production.preparation?.state === 'running' ? `preparing:${production.preparation.short || ''}` : null;
  return [...merges, running, preparing].filter(Boolean).join(',');
}

/**
 * Where every goal stands, as one string: the facts PROGRAMMES draws that a
 * person acts on, and none of the clocks beside them.
 *
 * The live loop compares it between frames. PROGRAMMES is the top of a page
 * that is taller than most terminals, so its rows are the ones that scroll out
 * of reach, and a stage or status that changed up there is the one change worth printing
 * the page again for (page-live.js, `draw`). A session's age
 * changes every minute and is deliberately not in it.
 */
export function pageKey(data) {
  const goals = (data?.programmes?.programmes || []).flatMap((group) => group.goals || []);
  const goalKey = goals
    .map((g) => [g.programme, g.name, g.stage, g.status, g.phase, g.title, g.held ? 1 : 0, g.criteria?.met ?? '', g.criteria?.all ?? '', g.running ? 1 : 0, JSON.stringify([g.hold, g.question, g.last, g.prs, g.repos, g.sessions, g.archive_refused, g.problems])].join(':'))
    .join('|');
  const foreground = (data?.programmes?.programmes || []).flatMap((group) => group.sessions || []);
  // Activity is now above the prompt too. Identity/check-ins force a whole
  // redraw when off-screen; a clock tick alone still does not.
  const activityKey = [...(data?.runner?.sessions || []), ...foreground]
    .filter((s) => s.pid || s.goal || s.name || s.area)
    .map((s) => [s.goal || s.name || s.area, s.kind || s.verb, s.repo, s.pid, s.started, s.tool, s.model, s.advisor, s.check_ins || 0].join(':')).sort().join('|');
  const priorityKey = (data?.programmes?.programmes || []).filter((group) => group.priority)
    .map((group) => `${group.programme}:priority:${group.priority}`).join('|');
  // What waits for Martin changes what the top of the page says; its ages and its cost do not.
  // Track programme membership, heading facts and the horizon groups.
  const horizonKey = [
    (data?.programmes?.programmes || []).map((group) => [group.number, group.programme, group.horizon, group.horizon_state, group.record_state, group.record_invalid, group.archive, group.prs?.length, group.open_acts, group.draft_parts, group.uncut_parts, group.aim, (group.goals || []).map((goal) => [goal.hold, goal.prs?.length])]),
    data?.horizons ?? null,
  ];
  // The overview's sessions, MAINTENANCE, MERGE and DEPLOY rows: which sessions, items and runs there are, not how old or dear.
  const flight = flightRows(data || {});
  const overviewKey = [
    [...flight.desk, ...flight.interactive, ...flight.runner].map((row) => row.key).sort().join(','),
    // A session's row says how long it has been open: its identity is its key, not its age. A stray session's row
    // carries its age too; its `fact` is the row without it.
    maintenanceItems(data || {}).map((item) => (item.key.startsWith('session:') ? item.key : `${item.key}:${item.fact ?? item.text}`)).join(','),
    mergeFacts(data),
    // The sources MAINTENANCE draws: which are read and how many wait, not how long ago they were collected.
    (data?.maintenance?.sources || []).map((source) => `${source.id}:${source.state}:${source.count ?? ''}`).join(','),
  ].join('/');
  return [goalKey, activityKey, priorityKey, data?.providerPriority || '', data?.billing || '', deskKey(data?.desk), data?.horizons || horizonKey[0].length ? JSON.stringify(horizonKey) : '', overviewKey === '///' ? '' : overviewKey].filter(Boolean).join('|');
}

export function parsePageArgs(argv) {
  const opts = { json: false, fresh: false, offline: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--json') { opts.json = true; continue; }
    if (arg === '--fresh') { opts.fresh = true; continue; }
    if (arg === '--offline') { opts.offline = true; continue; }
    return { ...opts, error: `unknown argument: ${arg}` };
  }
  return opts;
}

/* --------------------------------------------------------------------- menu */

/** The page, or what is open on it: `view` is the horizon or the programme, `null` the first screen. */
const HOME = { operations: false, maintenance: false, view: null };

/** The keys under the page: one row, or two where the terminal is narrower than the row. */
export function keyRows(columns) {
  const open = '  <n> open   b back   h home   d desk';
  const rest = 'o operations   m maintenance   ? keys   q quit';
  const row = `${open}   ${rest}`;
  return row.length < columns ? row : `${open}\n  ${rest}`;
}

/** What `?` prints. */
const keyHelp = () => [
  '  <n>  open a horizon, a programme or a part   ·   <programme>  open it by name',
  '  b  back   ·   h  home   ·   d  desk   ·   o  operations   ·   a  its details   ·   m  maintenance',
  '  r  refresh   ·   f  fresh from GitHub   ·   c  clear finished goals   ·   q  quit',
  `  priority <${providerPriorities().join('|')}>   ·   priority <programme>... --set <n>`,
  '  start  ·  stop [--force]  ·  update [--force]   the runner   ·   deploy   to production',
].join('\n');

/**
 * The runner's switch, typed at the menu: `start`, `stop`, `update` — with
 * `--force` where the verb takes it — and the same with `run` or `mc run` in
 * front. The answer is printed under the page and the page is drawn again, so
 * the STEPS section shows what the order did without a second terminal
 * (asked for 2026-10-10).
 *
 * Only a bare `stop` is the runner's. A bare `run` is not offered — a foreground runner inside the
 * page would hold the menu for the rest of the day.
 */
export function runnerOrder(answer) {
  const words = answer.split(/\s+/u).filter(Boolean);
  if (words[0] === 'mc') words.shift();
  if (words[0] === 'run') words.shift();
  const [verb, ...rest] = words;
  if (!['start', 'stop', 'update', '--update', 'lanes'].includes(verb)) return null;
  if (verb === 'stop' && rest.some((word) => !word.startsWith('-'))) return null;
  return [verb, ...rest];
}

/** `mc goal archive --all` — `c`: every finished goal archived that is safe to, each refusal named. */
async function archiveAllVerb(io) {
  const goal = await import('./goal.js');
  return goal.archiveAllFinished(io);
}

/** `mc martin` — the desk, loaded when `d` is typed. */
async function deskVerb(argv, io) {
  const martin = await import('./martin.js');
  return martin.run(argv, io);
}

/** `mc goal <argv>` — the goal verbs, loaded when a goal's number is typed. */
async function showGoalVerb(argv, io) {
  const goal = await import('./goal.js');
  return goal.run(argv, io);
}

/**
 * The way on from the page.
 *
 * The numbers are the frame's — what is above the prompt is the listing, so the
 * menu has none of its own: a horizon's opens it, a programme's opens it, a
 * part's shows its goal (`mc goal show`). A programme's name opens it from
 * anywhere. `b` goes one step back and `h` home; `a` shows and hides the
 * operations view's details. Unrecognised input is said before redrawing.
 *
 * The reading is a `reader` rather than a call, because at a terminal it is
 * two things at once: the line being typed, and the page above it refreshing
 * while it is (`page-live.js`). The menu owns what is printed under the page
 * — it hands the reader that block so a frame that has to reprint can put it
 * back — and the reader owns everything from the prompt onwards.
 */
export async function menu(first, {
  stdout, stderr, env = process.env, page, reader, expand = () => {},
  // The data the prompt resolves names in comes from the last frame, which the
  // live loop may have drawn since this menu's own redraw. Without it the menu goes by the data it drew itself.
  current = () => null,
  // What the numbers of the last drawn frame open; without it, those of the frame this menu drew itself.
  targets = null,
  // Sets the open screen on the caller's closure.
  go = () => {},
  // Asks the next draw to go to GitHub for the pull requests (`f`).
  fresh = () => {},
  // `mc run <verb>` — a dependency so a test drives the menu without a runner.
  runOrder = null,
  // Reuse deploy's preflight, which starts the deploy with no confirmation; the live page shows its status.
  deployOrder = null,
  // `mc goal <verb>` for a part's number — a dependency, as runOrder is, so a
  // test drives the menu without a goal on disk.
  showGoal = null,
  // Reuse the programme verb; no separate priority parser for the menu.
  programOrder = null,
  // `mc goal archive --all` for `c` — a dependency, as runOrder is, so a test drives the menu without a goal on disk.
  archiveOrder = null,
  // `mc martin` for `d` — a dependency, as runOrder is, so a test drives the menu without opening a session.
  deskOrder = null,
  // The page on newer code, when a frame said mc moved under it (`RESTART`).
  restart = () => 0,
}) {
  let data = first;
  // Off, and a redraw away from on. `a` is a way of looking rather than a verb:
  // it changes what the next page draws and nothing else, which is why the flag
  // is set on the caller's closure and the page is simply asked for again.
  let all = false;
  let screen = HOME;
  const trail = [];
  let drawn = new Map();
  // What stands under the page in place of the keys, once: `?`, or what was said about the last line.
  let below = null;
  for (;;) {
    const keys = keyRows(columnsFor(stdout));
    const tail = below ?? keys;
    below = null;
    const answer = await reader.ask(`\n${tail}\n\n`, '>');
    if (answer === RESTART) return restart();
    if (!answer || answer === 'q') return 0;
    const shown = current() ?? data;
    const groups = shown.programmes?.programmes || [];

    if (answer === '?') {
      below = keyHelp();
      data = await redraw({ again: true });
      continue;
    }
    // The operations view's details: shown and hidden there, and shown when `a` opens it from elsewhere.
    if (answer === 'a' || answer === 'all') {
      all = screen.operations ? !all : true;
      expand(all);
      if (screen.operations) data = await redraw();
      else await open({ ...HOME, operations: true });
      continue;
    }
    if (answer === 'o' || answer === 'operations') {
      await open({ ...HOME, operations: true });
      continue;
    }
    // The maintenance view: every source of maintenance with its detail below its row.
    if (answer === 'm' || answer === 'manager') {
      await open({ ...HOME, maintenance: true });
      continue;
    }
    if (answer === 'b' || answer === 'back') {
      await show(trail.pop() ?? HOME);
      continue;
    }
    if (answer === 'h' || answer === 'home') {
      trail.length = 0;
      await show(HOME);
      continue;
    }
    // The page again with every pull request asked of GitHub now, rather than
    // when the cache is next five minutes old.
    if (answer === 'f' || answer === 'fresh') {
      fresh();
      data = await redraw();
      continue;
    }
    if (answer === 'r' || answer === 'refresh') {
      data = await redraw();
      continue;
    }
    // Every finished goal that is safe to archive, archived now; each refusal is
    // named under the page. Nothing is deleted, so there is nothing to confirm.
    if (answer === 'c' || answer === 'clear') {
      stdout.write('\n');
      await (archiveOrder || archiveAllVerb)({ stdout, stderr });
      data = await redraw();
      continue;
    }
    // The desk: `mc martin`, whose own opening is what FOR YOU summarises.
    if (answer === 'd' || answer === 'desk') return (deskOrder || deskVerb)([], { stdout, stderr, env });
    // The old word of the interactive manager says what remains, and the page stays.
    if (answer === 'brief') {
      const { MANAGER_GONE } = await import('./manager.js');
      below = `${MANAGER_GONE}\n\n${keys}`;
      data = await redraw();
      continue;
    }

    const words = answer.split(/\s+/u).filter(Boolean);
    const command = words[0] === 'mc' ? words.slice(1) : words;
    if (command[0] === 'deploy') {
      const deploy = await import('./deploy.js');
      stdout.write('\n');
      await (deployOrder || deploy.run)(command.slice(1), { stdout, stderr, env, follow: false });
      data = await redraw();
      continue;
    }
    if (words[0] === 'priority' && words.length <= 2) {
      const model = await import('./model.js');
      stdout.write('\n');
      await model.run(['priority', ...words.slice(1)], { stdout, stderr, env });
      data = await redraw();
      continue;
    }

    const order = runnerOrder(answer);
    if (order) {
      const verb = await import('./run.js');
      stdout.write('\n');
      await (runOrder || verb.run)(order, { stdout, stderr });
      data = await redraw();
      continue;
    }

    if (words[0] === 'priority') {
      const programs = await import('./programs.js');
      stdout.write('\n');
      await (programOrder || programs.run)(words, { stdout, stderr, env });
      data = await redraw();
      continue;
    }

    const target = /^\d+$/u.test(answer) ? (targets?.() ?? drawn).get(Number(answer)) : null;
    if (target?.kind === 'horizon') {
      await open({ ...HOME, view: { kind: 'horizon', slug: target.slug } });
      continue;
    }
    // A number the frame holds means its row, also when a programme is called by it.
    const named = target ? null : groups.find((group) => group.programme === answer)?.programme;
    const programme = target?.kind === 'programme' ? target.name : named;
    if (programme) {
      await open({ ...HOME, view: { kind: 'programme', name: programme } });
      continue;
    }
    // A part's number shows the goal, and the page is drawn again under the
    // prompt: a goal is looked at, not opened.
    if (target?.kind === 'goal') {
      stdout.write('\n');
      await (showGoal || showGoalVerb)(['show', `${target.programme}/${target.name}`], { stdout, stderr });
      data = await redraw();
      continue;
    }

    const said = target?.kind === 'uncut' ? `mc: part ${answer} has no goal yet` : typed(answer);
    if (said) below = `${said}\n\n${keys}`;
    data = await redraw();
  }

  /** `next` on the page: the views with sources of their own are collected, the rest is drawn from what is read. */
  async function show(next) {
    screen = next;
    go(next);
    data = await redraw({ again: !next.operations && !next.maintenance });
  }

  /** One step in: `b` comes back here. The screen already open is not a step. */
  async function open(next) {
    if (JSON.stringify(next) !== JSON.stringify(screen)) trail.push(screen);
    await show(next);
  }

  /**
   * The page again, printed, with the rows the numbers now mean.
   *
   * Through the reader rather than to the stream: something has printed under
   * the last frame — a goal, a verb's output — so the page is somewhere
   * else on the screen now, and the reader is what has to be told.
   */
  async function redraw({ again = false } = {}) {
    const next = await page({ again });
    drawn = next.lines.targets ?? new Map();
    reader.show(next.lines, next.key);
    return next.data;
  }
}

/**
 * What the menu says of a line that is none of the above, `null` of an empty
 * one. A retired verb (`RETIRED_VERBS`) gets the lines the shell gives it
 * (`retiredLines`).
 */
export function typed(answer) {
  const words = answer.split(/\s+/u).filter(Boolean);
  if (words[0] === 'mc') words.shift();
  if (words.length === 0) return null;
  if (RETIRED_VERBS.includes(words[0])) return retiredLines(words[0]).join('\n');
  return `mc: nothing here called "${words.join(' ')}" — a number opens its row, a programme's name opens it`;
}
