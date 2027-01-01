import { signalsRefusal } from './mc/signals-authority.js';

/**
 * The verbs `mc` routes to a module, and the one door they are run through.
 *
 * Here rather than in `mc-cli.js` because that file runs the command line the
 * moment it is imported; a test that wants to walk the table cannot import it.
 * The paths are relative to this file, which sits beside `mc-cli.js`.
 */

/** Every verb the dispatcher routes, and the module that answers it. */
export const VERB_MODULES = {
  server: './mc/commands/server.js',
  session: './mc/commands/session.js',
  tidy: './mc/commands/tidy.js',
  scratch: './mc/commands/scratch.js',
  layout: './mc/commands/layout.js',
  backup: './mc/commands/backup.js',
  'gh-app': './mc/commands/gh-app.js',
  notify: './mc/commands/notify.js',
  repos: './mc/commands/repos.js',
  repo: './mc/commands/repo.js',
  merge: './mc/commands/merge.js',
  test: './mc/commands/test.js',
  gate: './mc/commands/gate.js',
  keys: './mc/commands/keys.js',
  shot: './mc/commands/shot.js',
  me: './mc/commands/me.js',
  admin: './mc/commands/admin.js',
  image: './mc/commands/image.js',
  'open-sources': './mc/commands/open-sources.js',
  hook: './mc/commands/hook.js',
  publish: './mc/commands/publish.js',
  dev: './mc/commands/dev.js',
  docker: './mc/commands/docker.js',
  deploy: './mc/commands/deploy.js',
  asc: './mc/commands/asc.js',
  language: './mc/commands/language.js',
  i18n: './mc/commands/i18n.js',
  deps: './mc/commands/deps.js',
  prs: './mc/commands/prs.js',
  manager: './mc/commands/manager.js',
  learning: './mc/commands/learning.js',
  repair: './mc/commands/repair.js',
  martin: './mc/commands/martin.js',
  decision: './mc/commands/decision.js',
  brief: './mc/commands/brief.js',
  helper: './mc/commands/helper.js',
  run: './mc/commands/run.js',
  roles: './mc/commands/roles.js',
  skills: './mc/commands/skills.js',
  model: './mc/commands/model.js',
  cloud: './mc/commands/cloud.js',
  log: './mc/commands/log.js',
  goal: './mc/commands/goal.js',
  ask: './mc/commands/ask.js',
  decisions: './mc/commands/decisions.js',
  legal: './mc/commands/legal.js',
  radar: './mc/commands/radar.js',
  programs: './mc/commands/programs.js',
  proposals: './mc/commands/proposals.js',
};

/**
 * The verbs that went on 2026-11-03 (goal mc/no-work): every session belongs
 * to a programme (build, review) or the desk (`mc martin`), and there is
 * no third kind. The dispatcher answers either with `retiredLines` and exit 2.
 */
export const RETIRED_VERBS = Object.freeze(['work', 'worker', 'project', 'step']);

/**
 * The verbs of projects, which went on 2026-11-03 (goal mc/projects-to-goals):
 * a project's steps are goals ordered with `after` now, and a live project is
 * turned into them once by `mc goal from-project`.
 */
const PROJECT_VERBS = new Set(['project', 'step']);

/** What a retired verb says, whatever follows it: where each kind of session starts now. */
export function retiredLines(verb) {
  if (PROJECT_VERBS.has(verb)) {
    return [
      `mc: mc ${verb} is gone — projects are goals now`,
      '    mc goal from-project <programme>/<project>   a live project\'s steps not done, turned into goals once',
      '    mc goal list [<programme>]                   every goal',
      '    mc goal --help                               the goal verbs',
    ];
  }
  return [
    `mc: mc ${verb} is gone — every session belongs to a programme or a desk`,
    '    mc                    the page; a project\'s number opens its runner area',
    '    mc martin             the desk',
    '    mc tidy               what is left under ~/mc/work/, and whether it can go',
  ];
}

/**
 * `--help` or `-h` as a whole word, anywhere after the verb, asks for the
 * usage. Answered here once: a verb's own scanner refuses a `--` word it did
 * not declare, and fifteen verbs each declaring one is fifteen chances to miss.
 */
export const wantsHelp = (argv) => argv.includes('--help') || argv.includes('-h');

/** The streams that already have their closed-reader listener. */
const guarded = new WeakSet();

/**
 * The codes a write gets once the reader has gone. EPIPE on a plain pipe;
 * ENOTCONN on macOS, where node's stdio pipe to a child is a socket.
 */
const READER_GONE = new Set(['EPIPE', 'ENOTCONN']);

/**
 * A reader that goes away early is the caller's choice, not a fault in the
 * verb: `mc tidy | grep -q 'would remove'` and `mc … | head -1`
 * both close the pipe while the verb is still writing. Node raises that as an
 * `error` event with nothing listening, and the stack trace lands on stderr.
 * So the first EPIPE is noted and dropped, and so are the writes that follow
 * it on the dead pipe. Anything else is thrown again, as it was before.
 *
 * The verb's return value still sets the exit code; nothing here exits.
 */
export function quietOnClosedReader(stream = process.stdout) {
  if (guarded.has(stream)) return;
  guarded.add(stream);
  let readerGone = false;
  stream.on('error', (error) => {
    if (READER_GONE.has(error?.code)) { readerGone = true; return; }
    if (readerGone && error?.code === 'ERR_STREAM_DESTROYED') return;
    throw error;
  });
}

/** Import the module and run it, or print its usage on stdout and exit 0. */
export async function runModule(path, argv, { stdout = process.stdout, stderr = process.stderr, load = path => import(path), routeEntrance } = {}) {
  // The guard is on process.stdout even when a caller passes its own stdout:
  // the verbs write to process.stdout themselves.
  quietOnClosedReader(process.stdout);
  const module = await load(path);
  if (wantsHelp(argv) && !module.handlesHelp?.(argv)) {
    const text = module.usage();
    stdout.write(text.endsWith('\n') ? text : `${text}\n`);
    return 0;
  }
  // The interactive manager is gone (D10): `mc brief` and every form of `mc manager` without --headless are refused here,
  // before server routing, so no configured or older server opens one.
  if (path.endsWith('/commands/brief.js') || (path.endsWith('/commands/manager.js') && !argv.includes('--headless'))) {
    const { MANAGER_GONE } = await import('./mc/commands/manager.js');
    stderr.write(`${MANAGER_GONE}\n`);
    return 2;
  }
  if (path.endsWith('/commands/martin.js')) {
    const route = routeEntrance || (await import('./mc/server-client.js')).routeServerEntrance;
    const remote = await route(path.split('/').at(-1).slice(0, -3), argv);
    if (remote !== null) return remote;
    argv = argv.filter(arg => arg !== '--local');
  }
  return (await module.run(argv)) ?? 0;
}

/**
 * The binary's own routing: the page, the verbs that moved, and the verbs in
 * `VERB_MODULES`; `null` for anything it declines, which `mc-cli.js` hands to
 * the capability dispatcher. Here rather than there for the reason the table
 * is: a test can call it without running a command line.
 */
export async function routeV1Command(args, { stderr = process.stderr, run = runModule, env = process.env } = {}) {
  const refusal = signalsRefusal(args, env);
  if (refusal) { stderr.write(refusal); return 2; }
  const command = args[0];
  // `mc sessions …` went with the session verbs (2026-08-30).
  if (command === 'sessions') return moved('mc sessions', stderr);
  // The workarea verbs went on 2026-11-03: every session belongs to a
  // programme or a desk, and there is no third kind (`RETIRED_VERBS`).
  if (RETIRED_VERBS.includes(command)) return retired(command, stderr);
  // Bare `mc` is the page: the runner, the queue, the decisions, the intake
  // and every workarea, and at a terminal the way in underneath it. It was
  // the V1 sessions table until 2026-08-29 (decision mc-3) — the front door
  // of the whole system, saying nothing true about it.
  if (args.length === 0) return run('./mc/commands/home.js', []);
  // The page's own flags, and only those: anything else that starts with a
  // dash keeps falling through to the capability dispatcher, which is where
  // it was answered before.
  const pageFlags = new Set(['--json', '--fresh', '--offline']);
  if (pageFlags.has(command)
    && args.every((arg) => pageFlags.has(arg) || /^\d+$/u.test(arg))) {
    return run('./mc/commands/home.js', args);
  }
  if (command === 'list') return moved('mc list', stderr);
  // `mc status <name>` answered about one project, and went with projects on
  // 2026-11-03 (goal mc/projects-to-goals): one goal is `mc goal show`.
  if (command === 'status') return moved('mc status', stderr);
  // The surface, and nothing beside it. `mc doctor` and `mc migrate` went on
  // 2026-09-03: both answer questions about the V1 session store — session
  // homes, generation journals, the pre-V1 move — and that store is what
  // `mc-cut` is removing. A verb that reports on machinery nobody runs is a
  // second product's front door left standing in this one's hallway.
  return Object.hasOwn(VERB_MODULES, command)
    ? run(VERB_MODULES[command], args.slice(1))
    : null;
}

/**
 * A verb that has become part of `mc` itself. It says where it went rather
 * than printing a second list beside the first one — a wrong answer given
 * confidently is worse than none, and silence is worse than both.
 */
function moved(verb, stderr) {
  stderr.write(`mc: ${verb} is now mc — one page, and it is what mc prints\n`);
  stderr.write('    mc                  the page, and at a terminal a way in\n');
  stderr.write('    mc --json           the same page, as one object\n');
  stderr.write('    mc goal show <programme>/<goal>   one goal\n');
  return 2;
}

/** A retired verb, whatever follows it: `retiredLines` says where things went. */
function retired(verb, stderr) {
  for (const line of retiredLines(verb)) stderr.write(`${line}\n`);
  return 2;
}
