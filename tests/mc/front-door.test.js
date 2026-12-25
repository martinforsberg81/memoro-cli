/**
 * The front door: bare `mc` is the page, and the verbs that used to print a
 * list of their own say where they went.
 *
 * The menu reads `/dev/tty` by design, so a subprocess without a terminal
 * never reaches it — which is one of the properties asserted here: no TTY, no
 * prompt, exit 0. The menu itself is driven in process with the reading and
 * the opening handed in, so a number can be shown to open the project PROGRAMMES
 * gave that number to without a session ever starting.
 *
 * The binary itself runs for what only a process shows — no terminal, no
 * prompt, an exit, nothing but bytes in a pipe — and for the words it answers
 * before routing (`--help`, a word nothing routes). Those four runs start
 * together when the file loads, each on a fixture of its own, and the tests
 * read what they printed (`RAN`). Everything else is the routing and the
 * verbs, in this process (`runVerb`): one run of the binary was 0.7–4 s under
 * load, and a test of four spellings paid it four times (2026-11-03).
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';

import { runMcCliAsync } from './_helpers/mc-cli.js';
import { runVerb } from './_helpers/mc-verb.js';
import { freshFor, menu, parsePageArgs, run as openPage, runnerOrder } from '../../src/mc/commands/home.js';
import { plainReader } from '../../src/mc/page-live.js';
import { programmesSection } from '../../src/mc/page-collect.js';

/** A work root with two areas and a queue, and nothing that needs a network. */
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'mc-front-door-'));
  const workRoot = join(root, 'work');
  mkdirSync(join(workRoot, 'runner', 'log'), { recursive: true });
  writeFileSync(join(workRoot, 'queue.md'), '# the queue\nalpha\n');
  // Two checkouts directly under the work root that no project in the
  // register explains: strays. mc's own folders are never one.
  for (const name of ['alpha', 'beta']) mkdirSync(join(workRoot, name, 'memoro-cli', '.git'), { recursive: true });
  mkdirSync(join(workRoot, 'brief'), { recursive: true });
  return {
    root,
    workRoot,
    env: {
      MC_HOME: join(root, 'home'),
      MC_WORK_ROOT: workRoot,
      // The repositories the page reads plans from. Pointed at an empty
      // directory, so the fixture is the whole world: without it the page
      // reads whatever `~/memoro` happens to hold on the machine running the
      // test, which was invisible while the section was a list of workareas.
      MC_REPOS_HOME: join(root, 'repos'),
      MC_ROLES_DIR: join(root, 'roles'),
      CLAUDE_CONFIG_DIR: join(root, 'claude'),
      CODEX_HOME: join(root, 'codex'),
      MC_REPOS: '',
      PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
    },
    cleanup() { try { rmSync(root, { recursive: true, force: true }); } catch { /* gone */ } },
  };
}

/** The binary's runs this file reads, started together, each on its own fixture. */
const BINARY_FIXTURES = [];
const binary = (args, { world = true } = {}) => {
  const fx = world ? fixture() : null;
  if (fx) BINARY_FIXTURES.push(fx);
  return runMcCliAsync(args, fx?.env ?? {});
};
const [page, pageJson, nonsense, help] = await Promise.all([
  binary([]), binary(['--json']), binary(['--nonsense']), binary(['--help'], { world: false }),
]);
const RAN = { page, pageJson, nonsense, help };
after(() => { for (const fx of BINARY_FIXTURES) fx.cleanup(); });

describe('bare mc', () => {
  it('prints the page, and without a terminal never prompts', () => {
    {
      const result = RAN.page;
      assert.equal(result.status, 0, result.stderr);
      // The first page: its three sections, and what is one step in.
      for (const section of ['FOR YOU', 'STUCK', 'HORIZONS']) {
        assert.match(result.stdout, new RegExp(`^${section}\\b`, 'mu'), `${section} is missing`);
      }
      for (const section of ['MAINTENANCE', 'MERGE', 'DEPLOY', 'MODEL PRIORITY', 'PROVIDERS', 'PROGRAMMES', 'NEEDS ATTENTION', 'DEV', 'SYSTEM']) {
        assert.doesNotMatch(result.stdout, new RegExp(`^\\s*(?:┌─ |── )?${section}\\b`, 'mu'), `${section} is one step in`);
      }
    }
  });

  it('--json exits 0 with the object the renderer takes and no prompt', async () => {
    const fx = fixture();
    try {
      const result = await runVerb(['--json'], fx.env);
      assert.equal(result.status, 0, result.stderr);
      const page = JSON.parse(result.stdout);
      assert.deepEqual(Object.keys(page), ['runner', 'billing', 'provider_use', 'providerPriority', 'desk', 'sessions', 'dev', 'merges', 'prs', 'checks', 'docker', 'landed', 'desk_cost', 'intake', 'maintenance', 'programmes', 'horizons', 'language', 'mc', 'caches', 'notes']);
      assert.equal(page.providerPriority, 'auto');
      assert.deepEqual(page.merges.repos.map((repo) => [repo.repo, repo.state, repo.waiting, repo.day_count]),
        [['memoro', 'idle', [], 0], ['memoro-cli', 'idle', [], 0]]);
      assert.match(page.billing, /claude \? plan · codex \? plan/u);
      // No dev server on this machine: DEV counts none, and the page says `none running`.
      assert.deepEqual([page.dev.running, page.dev.servers, page.dev.queue], [0, [], []]);
      // No goal here, so there are no programme rows, and both folders are
      // strays — mc's own brief/ is not one. There is no WORK data anywhere.
      assert.deepEqual(page.programmes.programmes, []);
      assert.equal(page.programmes.count, 0);
      assert.deepEqual(page.programmes.strays.map((item) => [item.kind, item.name]), [['directory', 'alpha'], ['directory', 'beta']]);
      assert.equal('work' in page, false);
      assert.equal('unplanned' in page.programmes, false);
      assert.equal('others' in page.sessions, false);
    } finally { fx.cleanup(); }
  });

  /**
   * The live page must not leak into a pipe.
   *
   * `mc` at a terminal refreshes every 30 s and moves the cursor to do it
   * (`page-live.js`). Without a TTY none of that may happen: `colourFor`
   * refuses colour and `run()` returns before `readerFor` is ever reached, so
   * the fork is one fork. This is the assertion that would catch a third
   * opinion about it — a script, a subprocess or a session reading the page
   * would otherwise get cursor moves in the middle of its input.
   */
  it('piped, both surfaces print once, exit 0 and write no escape byte', () => {
    {
      const printed = {};
      for (const [args, result] of [[[], RAN.page], [['--json'], RAN.pageJson]]) {
        printed[args.join(' ')] = result.stdout;
        const { elapsed } = result;
        const what = `mc ${args.join(' ')}`.trim();

        assert.equal(result.signal, null, `${what} had to be killed: it never exited`);
        assert.equal(result.status, 0, `${what}: ${result.stderr}`);
        // Not one escape byte — no colour, no cursor move, no erase.
        assert.ok(!result.stdout.includes('\u001b'), `${what} wrote an escape sequence to a pipe`);
        // It exits rather than waiting: a leaked refresh would sit here for
        // the 30 s interval at the very least, and forever at worst.
        assert.ok(elapsed < 30_000, `${what} took ${elapsed} ms — it waited for something`);
      }

      // Once, not once per refresh. Every section heading appears exactly one
      // time in the whole of stdout.
      for (const section of ['FOR YOU', 'HORIZONS']) {
        const seen = printed[''].match(new RegExp(`^${section}\\b`, 'gmu')) || [];
        assert.equal(seen.length, 1, `${section} was printed ${seen.length} times`);
      }
      // And --json is one document, not a stream of them.
      const json = printed['--json'];
      assert.equal(json.trimEnd(), JSON.stringify(JSON.parse(json), null, 2));
    }
  });

  // Every session in `mc --json` has an owner, a programme or a desk: a lane
  // file's is its programme, a desk's is the desk (goal mc/no-work).
  it('gives every session in --json an owner: a lane file\'s programme, a desk', async () => {
    const fx = fixture();
    try {
      const runner = join(fx.workRoot, 'runner');
      const started = new Date().toISOString().replace(/\.\d{3}Z$/u, 'Z');
      writeFileSync(join(runner, 'current-memoro-cli.json'), JSON.stringify({
        name: 'alpha', step: 1, kind: 'build', variant: 'project', programme: 'mc', repo: 'memoro-cli', lane: 0,
        tool: 'claude', model: 'opus', pid: process.pid, started,
      }));
      writeFileSync(join(runner, 'current-memoro.json'), JSON.stringify({
        name: 'goal:msr/fast-path', step: null, kind: 'build', variant: 'goal', repo: 'memoro', lane: 0,
        tool: 'codex', model: 'gpt', pid: process.pid, started,
      }));
      mkdirSync(join(runner, 'foreground'), { recursive: true });
      writeFileSync(join(runner, 'foreground', `${process.pid}.json`), JSON.stringify({ verb: 'brief', area: null, tool: 'claude', pid: process.pid, started }));
      const result = await runVerb(['--json'], fx.env);
      assert.equal(result.status, 0, result.stderr);
      const page = JSON.parse(result.stdout);
      assert.deepEqual(page.runner.sessions.map((session) => [session.name, session.owner]), [
        ['alpha', { kind: 'programme', name: 'mc' }],
        // A goal's session is named `<programme>/<goal>`, as its goal row is.
        ['msr/fast-path', { kind: 'programme', name: 'msr' }],
      ]);
      assert.deepEqual(page.sessions.desks.manager.owner, { kind: 'desk', name: 'manager' });
      const all = [...page.runner.sessions, ...Object.values(page.sessions.desks).filter(Boolean),
        ...Object.values(page.sessions.programme_sessions).flat()];
      assert.equal('planning_sessions' in page.sessions, false, 'no plan session is collected: the entrance is gone');
      assert.equal(all.length, 3);
      for (const session of all) assert.ok(['programme', 'desk'].includes(session.owner?.kind) && session.owner.name, JSON.stringify(session));
    } finally { fx.cleanup(); }
  });

  it('refuses an argument it does not know, and says the two surfaces', () => {
    const result = RAN.nonsense;
    assert.equal(result.status, 2);
    assert.match(result.stderr, /unknown command "--nonsense"/u);
  });

  it('the help leads with the one surface and names no other', () => {
    const help = RAN.help.stdout;
    assert.match(help, /^ {2}mc {2,}The one page/mu);
    assert.doesNotMatch(help, /mc --watch/u);
    assert.doesNotMatch(help, /mc status --sessions/u);
    assert.doesNotMatch(help, /^ {2}mc list /mu);
  });
});

describe('the workarea verbs are gone', () => {
  it('mc work and mc worker, with or without a name, exit 2 and say where things went', async () => {
    const fx = fixture();
    try {
      for (const args of [['work'], ['work', 'alpha'], ['work', 'list', '--json'], ['work', 'add', 'x', 'memoro-cli'], ['worker', 'x']]) {
        const result = await runVerb(args, fx.env);
        const what = `mc ${args.join(' ')}`;
        assert.equal(result.status, 2, what);
        assert.equal(result.stdout, '', what);
        assert.match(result.stderr, new RegExp(`^mc: mc ${args[0]} is gone — every session belongs to a programme or a desk$`, 'mu'), what);
        assert.doesNotMatch(result.stderr, /mc plan/u, what);
        assert.match(result.stderr, /mc martin {13}the desk/u, what);
        assert.doesNotMatch(result.stderr, /mc helper/u, what);
      }
      assert.equal(existsSync(join(fx.workRoot, 'work')), false, 'nothing made ~/mc/work/');
    } finally { fx.cleanup(); }
  });

  it('mc project and mc step, with or without a name, exit 2 and name mc goal from-project', async () => {
    const fx = fixture();
    try {
      for (const args of [['project'], ['project', 'dev-queue'], ['project', 'send', 'x'], ['step', 'ready', 'x', '2']]) {
        const result = await runVerb(args, fx.env);
        const what = `mc ${args.join(' ')}`;
        assert.equal(result.status, 2, what);
        assert.equal(result.stdout, '', what);
        assert.match(result.stderr, new RegExp(`^mc: mc ${args[0]} is gone — projects are goals now$`, 'mu'), what);
        assert.match(result.stderr, /mc goal from-project <programme>\/<project>/u, what);
      }
    } finally { fx.cleanup(); }
  });

  it('the help has no workarea verb', () => {
    const help = RAN.help.stdout;
    assert.doesNotMatch(help, /mc work\b/u);
    assert.doesNotMatch(help, /mc worker\b/u);
  });
});

describe('the verbs that became mc', () => {
  it('mc list says where it went', async () => {
    const fx = fixture();
    try {
      const result = await runVerb(['list'], fx.env);
      assert.equal(result.status, 2);
      assert.match(result.stderr, /mc list is now mc/u);
      assert.doesNotMatch(result.stderr, /--watch/u);
      assert.equal(result.stdout, '');
    } finally { fx.cleanup(); }
  });

  it('mc sessions — all of it — says where it went', async () => {
    const fx = fixture();
    try {
      // `mc sessions list` was the only spelling answered before; the session
      // verbs were cut on 2026-08-30 and the whole family answers now,
      // because somebody typing `mc sessions read` deserves the same sentence
      // as somebody typing `mc sessions list`.
      for (const args of [['sessions'], ['sessions', 'list'], ['sessions', 'read', 'x'], ['sessions', 'send', 'x', 'hi']]) {
        const result = await runVerb(args, fx.env);
        assert.equal(result.status, 2, args.join(' '));
        assert.match(result.stderr, /mc sessions is now mc/u, args.join(' '));
      }
    } finally { fx.cleanup(); }
  });

  it('mc status, bare or with a name, says where it went and names mc goal show', async () => {
    const fx = fixture();
    try {
      for (const args of [['status'], ['status', 'alpha'], ['status', 'alpha', '--json']]) {
        const result = await runVerb(args, fx.env);
        const what = `mc ${args.join(' ')}`;
        assert.equal(result.status, 2, what);
        assert.equal(result.stdout, '', what);
        assert.match(result.stderr, /mc status is now mc/u, what);
        assert.match(result.stderr, /mc goal show <programme>\/<goal>/u, what);
        assert.doesNotMatch(result.stderr, /mc status <name>/u, what);
      }
    } finally { fx.cleanup(); }
  });

  it('the board flags are gone too', async () => {
    const fx = fixture();
    try {
      for (const flag of ['--sessions', '--watch', '--wait']) {
        const result = await runVerb(['status', flag], fx.env);
        assert.equal(result.status, 2, `${flag} still answers`);
        assert.match(result.stderr, /mc status is now mc/u);
      }
    } finally { fx.cleanup(); }
  });
});

describe('the page flags', () => {
  it('reads --json, --fresh and --offline, and rejects the rest — --watch included', () => {
    assert.deepEqual(parsePageArgs([]), { json: false, fresh: false, offline: false });
    assert.deepEqual(parsePageArgs(['--json', '--fresh']), { json: true, fresh: true, offline: false });
    // Ruling 20: the ordinary page fetches; --offline is what skips it.
    assert.deepEqual(parsePageArgs(['--offline']), { json: false, fresh: false, offline: true });
    assert.match(parsePageArgs(['--sessions']).error, /unknown argument: --sessions/u);
    // Removed 2026-08-29: a page redrawn on a timer is not a live page.
    assert.match(parsePageArgs(['--watch']).error, /unknown argument: --watch/u);
  });
});

describe('the menu under the page', () => {
  /**
   * PROGRAMMES as the page actually hands it over — built by the section
   * itself, not written out by hand.
   *
   * It *was* written out by hand, and that is how `mc` shipped broken on
   * 2026-09-02: the page renamed `projects` to `programmes` and regrouped it,
   * the menu kept reading `data.projects.repos`, and this fixture kept
   * agreeing with the menu because it had been written to match. Bare `mc` at
   * a terminal threw a TypeError at the prompt, and every test was green —
   * the only one that touched the menu was measuring a shape nothing produced
   * any more.
   *
   * A fixture that is the real builder cannot do that. Rename a key and this
   * fails on the next run.
   */
  const DATA = {
    programmes: programmesSection({
      goalRows: [
        { name: 'mc-ui', programme: 'mc', repos: ['memoro-cli'], status: 'open', sessions: 0, last: null, running: false, problems: [] },
        { name: 'docx-editor', programme: 'docx-editing-surface', repos: ['memoro'], status: 'open', sessions: 0, last: null, running: false, problems: [] },
      ],
    }),
  };

  // The numbers the page drew are the numbers the menu shows by: goals, in
  // programme order, and no project.
  it('numbers the goals, and nothing else', () => {
    assert.deepEqual(DATA.programmes.programmes.flatMap((g) => g.goals || []).map((goal) => [goal.number, goal.name]),
      [[1, 'docx-editor'], [2, 'mc-ui']]);
    assert.equal(DATA.programmes.programmes.some((g) => 'projects' in g), false);
  });

  function drive(answers, { data = DATA, ...extra } = {}) {
    const written = [];
    const opened = [];
    const queue = [...answers];
    // The reader a terminal too narrow for the live page gets, with the line
    // handed in instead of read: the menu has one way of asking, and this is
    // it with the terminal taken out.
    const stdout = { columns: 100, write: (text) => written.push(text) };
    return {
      opened,
      written,
      run: () => menu(data, {
        stdout,
        stderr: { write: (text) => written.push(text) },
        page: async () => ({ data, lines: ['  PROGRAMMES'] }),
        reader: plainReader({ stdout, ask: () => queue.shift() ?? null }),
        showGoal: async (argv) => { opened.push(argv[1]); return 0; },
        ...extra,
      }),
    };
  }

  /**
   * The page as `mc` opens it: `run`'s own closure draws every frame with the real renderer, so a number is
   * read off the frame that was drawn and what a draw collects is what the command would collect.
   */
  async function page(answers, data = WORLD) {
    const frames = [];
    const collected = [];
    const opened = [];
    const queue = [...answers];
    const code = await openPage([], {
      stdout: { columns: 100, write: () => {} },
      stderr: { write: (text) => assert.fail(text) },
      env: {},
      checkAndPrintFreshInstall: async () => {},
      interactive: () => true,
      commit: () => null,
      collect: async ({ views }) => { collected.push(views); return data; },
      reader: ({ first }) => {
        frames.push(first.lines.join('\n'));
        return { ask: async () => queue.shift() ?? null, show: (lines) => frames.push(lines.join('\n')) };
      },
      showGoal: async (argv) => { opened.push(argv[1]); return 0; },
    });
    assert.equal(code, 0);
    /** Which screen a frame is, by the line only that screen draws; a warning may stand above any. */
    const screens = frames.map((frame) => (/^MC {3}runner /mu.test(frame) ? 'home'
      : /^ {2}MODEL PRIORITY/u.test(frame) ? 'operations'
        : /MAINTENANCE/u.test(frame) ? 'maintenance'
          : /^\d+ {2}(.+?) {3,}/mu.exec(frame)?.[1] ?? /^([\w-]+)(?: {2,}\d+ of \d+)?$/mu.exec(frame)?.[1] ?? frame));
    return { frames, screens, collected, opened };
  }

  const open = (name, programme, phase) => ({ name, programme, phase, repos: ['memoro-cli'], status: 'open', sessions: 0, last: null, running: false, problems: [] });
  const WORLD = {
    programmes: programmesSection({ goalRows: [open('outbox', 'mail', 1), open('mc-ui', 'mc', 2)] }),
    horizons: {
      open: [
        { slug: 'post', title: 'All mail in one place', position: 1, programmes: ['mail'] },
        { slug: 'tools', title: 'The tools run themselves', position: 2, programmes: ['mc'] },
      ],
      none: [], unreadable: [], error: null,
    },
  };

  it('opens what a number of the drawn frame names — horizon, programme, part — with b one step back and h home', async () => {
    const session = await page(['2', '1', '2', 'b', 'b', '1', 'h', 'mail', 'b', 'q']);
    assert.deepEqual(session.screens, [
      'home', 'The tools run themselves', 'mc',
      'mc', // the part's goal is shown and the frame drawn again under it
      'The tools run themselves', 'home', 'All mail in one place', 'home', 'mail', 'home',
    ]);
    assert.deepEqual(session.opened, ['mc/mc-ui'], 'the part\'s number shows its goal');
  });

  it('opens a view from what is read, keeps it over a refresh, and reads the sources of o and m only for them', async () => {
    const session = await page(['2', 'r', 'o', 'b', 'm', 'h', 'q']);
    assert.deepEqual(session.screens, [
      'home', 'The tools run themselves', 'The tools run themselves',
      'operations', 'The tools run themselves', 'maintenance', 'home',
    ]);
    // The first draw, the refresh, `o` and `m`: opening a horizon and going back or home collect nothing.
    assert.deepEqual(session.collected, [
      { operations: false, maintenance: false },
      { operations: false, maintenance: false },
      { operations: true, maintenance: false },
      { operations: false, maintenance: true },
    ]);
  });

  it('opens the operations view with its details on `a` from elsewhere, and there shows and hides them', async () => {
    const flags = [];
    const screens = [];
    const session = drive(['a', 'a', 'a', 'h', 'a', 'q'], { expand: (on) => flags.push(on), go: (next) => screens.push(next.operations) });
    assert.equal(await session.run(), 0);
    assert.deepEqual(flags, [true, false, true, true]);
    assert.deepEqual(screens, [true, false, true], 'opened, left by h, opened again');
  });

  it('takes its own words before a programme of the same name, and a number before a programme called by it', async () => {
    const data = { programmes: programmesSection({ goalRows: [open('first-goal', '1'), open('second-goal', 'manager')] }) };
    const screens = [];
    const session = drive(['manager', 'o', 'h', '1', 'q'], {
      data,
      go: (next) => screens.push(next.maintenance ? 'maintenance' : next.operations ? 'operations' : next.view?.name ?? 'home'),
      targets: () => new Map([[1, { kind: 'goal', programme: 'manager', name: 'second-goal' }]]),
    });
    assert.equal(await session.run(), 0);
    assert.deepEqual(screens, ['maintenance', 'operations', 'home']);
    assert.deepEqual(session.opened, ['manager/second-goal']);
  });

  // `d` and `desk` are the desk: `mc martin`, which the page's DESK panel summarises. The order is injected, so no session opens.
  it('opens the desk on d or desk, once, and returns its code', async () => {
    for (const [answer, code] of [['d', 0], ['desk', 3]]) {
      const calls = [];
      const session = drive([answer, 'q'], { deskOrder: async (argv, io) => { calls.push([argv, Object.keys(io).sort()]); return code; } });
      assert.equal(await session.run(), code);
      assert.deepEqual(calls, [[[], ['env', 'stderr', 'stdout']]], answer);
      assert.deepEqual(session.opened, []);
    }
    // Neither the manager's letter nor a goal's number is the desk's.
    const calls = [];
    const other = drive(['1', 'q'], { deskOrder: async () => { calls.push(1); return 9; } });
    assert.equal(await other.run(), 0);
    assert.deepEqual(calls, []);
  });

  it('answers brief with where the manager went, and draws the page again', async () => {
    const session = drive(['brief', 'q']);
    assert.equal(await session.run(), 0);
    assert.match(session.written.join(''), /mc: the interactive manager is gone — talk to the desk with `mc martin`, or give the manager one task with `mc manager --headless --prompt/u);
  });

  it('keeps the keys under the page in one row when they fit and two when not, and lists them all on ?', async () => {
    const written = [];
    for (const columns of [100, 60]) {
      const answers = columns === 100 ? ['?', 'q'] : ['q'];
      const tails = [];
      await menu(DATA, {
        stdout: { columns, write: () => {} },
        page: async () => ({ data: DATA, lines: [] }),
        reader: { ask: async (prompt) => { tails.push(prompt.split('\n').filter((line) => line.trim() && line !== '>')); return answers.shift(); }, show: () => {} },
      });
      assert.ok(tails[0].every((line) => line.length <= columns), tails[0].join('\n'));
      assert.equal(tails[0].length, columns === 100 ? 1 : 2, tails[0].join('\n'));
      written.push(tails);
    }
    const [keys, help] = written[0].map((lines) => lines.join('\n'));
    for (const key of ['<n> open', 'b back', 'h home', 'd desk', 'o operations', 'm maintenance', '? keys', 'q quit']) assert.ok(keys.includes(key), `${key}: ${keys}`);
    for (const word of ['<programme>', 'a  its details', 'r  refresh', 'f  fresh from GitHub', 'c  clear finished goals', 'priority <', 'start', 'stop [--force]', 'update [--force]', 'deploy']) {
      assert.ok(help.includes(word), `${word}: ${help}`);
    }
  });

  it('quits on q or on nothing', async () => {
    const quit = drive(['q']);
    assert.equal(await quit.run(), 0);
    assert.deepEqual(quit.opened, []);

    const eof = drive([]);
    assert.equal(await eof.run(), 0);
    assert.deepEqual(eof.opened, []);
  });

  it('says a name that is nothing out loud, and asks again', async () => {
    const typo = drive(['mc-uii', 'q']);
    assert.equal(await typo.run(), 0);
    assert.deepEqual(typo.opened, []);
    assert.match(typo.written.join(''), /nothing here called "mc-uii" — a number opens its row, a programme's name opens it/u);
  });

  it('answers a workarea verb typed at the prompt with the line the shell gives, and opens nothing', async () => {
    const typed = drive(['mc work docx-editor', 'work mc-ui', 'n', 'q']);
    assert.equal(await typed.run(), 0);
    assert.deepEqual(typed.opened, []);
    const text = typed.written.join('');
    assert.equal(text.match(/mc work is gone — every session belongs to a programme or a desk/gu)?.length, 2);
    assert.match(text, /nothing here called "n"/u, 'n starts nothing any more');
  });

  // The runner's switch without a second terminal (2026-10-10): the verb's
  // own answer under the page, then the page again, and the menu stays.
  it('runs start, stop and update on the runner, and draws the page again', async () => {
    const orders = [];
    const written = [];
    const answers = ['start', 'stop --force', 'update', 'mc run stop', 'run update --force', 'q'];
    const stdout = { columns: 100, write: (text) => written.push(text) };
    let drawn = 0;
    const code = await menu(DATA, {
      stdout,
      stderr: { write: (text) => written.push(text) },
      page: async () => { drawn += 1; return { data: DATA, lines: ['  PROGRAMMES'] }; },
      reader: plainReader({ stdout, ask: () => answers.shift() ?? null }),
      open: async () => 0,
      runOrder: async (argv) => { orders.push(argv.join(' ')); return 0; },
    });
    assert.equal(code, 0);
    assert.deepEqual(orders, ['start', 'stop --force', 'update', 'stop', 'update --force']);
    assert.equal(drawn, 5, 'the page is drawn again after each order');
  });

  it('reads only a bare stop as the runner\'s', () => {
    assert.deepEqual(runnerOrder('stop'), ['stop']);
    assert.deepEqual(runnerOrder('mc run start --no-merge'), ['start', '--no-merge']);
    assert.equal(runnerOrder('stop mc-ui'), null);
    assert.equal(runnerOrder('run'), null, 'a foreground runner would hold the menu all day');
    assert.equal(runnerOrder('mc-ui'), null);
  });

  it('refreshes on r and refresh, then keeps accepting commands', async () => {
    const answers = ['r', 'refresh', 'q'];
    const errors = [];
    const frames = [];
    const stdout = { write: () => {} };
    let drawn = 0;
    const code = await menu(DATA, {
      stdout,
      stderr: { write: (text) => errors.push(text) },
      page: async () => ({ data: DATA, lines: [`frame ${++drawn}`], key: `key ${drawn}` }),
      reader: {
        ask: async () => answers.shift(),
        show: (lines, key) => frames.push({ lines, key }),
      },
    });
    assert.equal(code, 0);
    assert.deepEqual(errors, []);
    assert.deepEqual(frames, [
      { lines: ['frame 1'], key: 'key 1' },
      { lines: ['frame 2'], key: 'key 2' },
    ]);
  });

  it('delegates deploy to the deploy command and returns to the page after success or refusal', async () => {
    const answers = ['deploy', 'mc deploy --dry-run', 'deploy --follow', 'q'];
    const orders = [];
    const errors = [];
    const stdout = { write: () => {} };
    const env = { MC_WORK_ROOT: '/fixture' };
    let drawn = 0;
    const code = await menu(DATA, {
      stdout, env,
      stderr: { write: (text) => errors.push(text) },
      page: async () => { drawn += 1; return { data: DATA, lines: ['  PROGRAMMES'] }; },
      reader: plainReader({ stdout, ask: () => answers.shift() }),
      deployOrder: async (argv, io) => {
        assert.equal(io.stdout, stdout);
        assert.equal(io.env, env);
        assert.equal(io.follow, false, 'the live page remains responsible for status');
        orders.push(argv);
        return orders.length === 1 ? 0 : 1;
      },
    });
    assert.equal(code, 0);
    assert.deepEqual(errors, []);
    assert.deepEqual(orders, [[], ['--dry-run'], ['--follow']]);
    assert.equal(drawn, 3);
  });

  it('asks GitHub on f, and draws the page again', async () => {
    let asked = 0;
    let drawn = 0;
    const answers = ['f', 'fresh', 'q'];
    const stdout = { columns: 100, write: () => {} };
    await menu(DATA, {
      stdout,
      stderr: stdout,
      page: async () => { drawn += 1; return { data: DATA, lines: ['  PROGRAMMES'] }; },
      reader: plainReader({ stdout, ask: () => answers.shift() ?? null }),
      fresh: () => { asked += 1; },
    });
    assert.equal(asked, 2);
    assert.equal(drawn, 2);
  });

  // The page at a terminal refills a stale PR cache itself, but asks at most
  // once in five minutes whatever the answer was: a failing `gh` is not
  // asked again on every thirty-second redraw.
  it('freshFor: --fresh and f ask now, a terminal every five minutes, a pipe never', () => {
    const plain = { fresh: false, offline: false };
    assert.equal(freshFor({ opts: { ...plain, fresh: true }, live: false, now: 0 }), true);
    assert.equal(freshFor({ opts: plain, live: true, once: true, now: 0, askedAt: 0 }), true);
    assert.equal(freshFor({ opts: plain, live: false, now: 0 }), false, 'a pipe reads the cache');
    assert.equal(freshFor({ opts: { ...plain, offline: true }, live: true, now: 0 }), false);
    assert.equal(freshFor({ opts: plain, live: true, now: 1_000 }), 'stale', 'the first draw may ask');
    assert.equal(freshFor({ opts: plain, live: true, now: 299_000, askedAt: 0 }), false);
    assert.equal(freshFor({ opts: plain, live: true, now: 300_000, askedAt: 0 }), 'stale');
  });
});

it('the page forwards programme priority settings and redraws after the command', async () => {
  const data = { programmes: { programmes: [] } };
  const answers = ['priority mc inbox --set 10', 'q'];
  const orders = [];
  let redraws = 0;
  const code = await menu(data, {
    stdout: { write() {} }, stderr: { write(text) { assert.fail(text); } },
    reader: { ask: async () => answers.shift(), show: () => { redraws += 1; } },
    page: async () => ({ data, lines: [], key: 'changed' }),
    programOrder: async (args) => { orders.push(args); return 0; },
  });
  assert.equal(code, 0);
  assert.deepEqual(orders, [['priority', 'mc', 'inbox', '--set', '10']]);
  assert.equal(redraws, 1);
});

it('c and clear archive every finished goal through the verb and redraw', async () => {
  const data = { programmes: { programmes: [] } };
  const answers = ['c', 'clear', 'q'];
  const orders = [];
  let redraws = 0;
  const stdout = { write() {} };
  const code = await menu(data, {
    stdout, stderr: { write(text) { assert.fail(text); } },
    reader: { ask: async () => answers.shift(), show: () => { redraws += 1; } },
    page: async () => ({ data, lines: [], key: 'changed' }),
    archiveOrder: async (io) => { orders.push(io); return 0; },
  });
  assert.equal(code, 0);
  assert.equal(orders.length, 2, 'both spellings archive');
  assert.ok(orders.every((io) => io.stdout === stdout), 'the verb writes to the page\'s output');
  assert.equal(redraws, 2, 'the page is drawn again after each');
});
