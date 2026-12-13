/**
 * `mc shot` against a fake capture script.
 *
 * No browser and no dev server: the script is a few lines of node that writes
 * a PNG, copies what it was handed — the request, its argv, its environment,
 * the request file's mode — to a side file, and prints the result line. What
 * is asserted is the half mc owns: the request it builds, where a secret may
 * appear, and what it prints back.
 */
import assert from 'node:assert/strict';
import { spawnSync as realSpawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import { run, servedTree, usage } from '../../src/mc/commands/shot.js';
import {
  accessLine, actionGap, buildRequest, CAPTURE_TIMEOUT_MS, captureTimeoutMs, errorLines, LOGIN_TIMEOUT_MS, outPath, parseActions, parseResult,
  parseSafeArea, parseScroll,
  parseTimeout, parseViewport, resolveAccount, resolveTarget, runCapture, slug, targetRequires,
} from '../../src/mc/shot.js';

const TOKEN = 'tok-5ecret-7e57';
const COOKIE = 'cookie-5ecret-me';
const SHOT_TOKEN = 'mem_shot-fixture-secret';
const SHOT_ROUTE_MISSING = 'mc: production does not have shot sessions yet — use mc shot login prod --browser until memoro is deployed\n';

const FAKE_SCRIPT = `
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const file = process.env.MEMORO_SHOT_REQUEST;
const request = JSON.parse(readFileSync(file, 'utf8'));
const mode = statSync(file).mode & 0o777;
// A login's browser fills the profile it is handed, as Chrome does, before it answers anything.
let profile_mode = null;
if (request.profile_dir) {
  profile_mode = statSync(request.profile_dir).mode & 0o777;
  mkdirSync(join(request.profile_dir, 'Default'), { recursive: true });
  writeFileSync(join(request.profile_dir, 'Default', 'Cookies'), 'a signed-in browser');
}
writeFileSync(process.env.SHOT_SIDE, JSON.stringify({ request, file, mode, profile_mode, argv: process.argv, env: process.env }));
const how = process.env.SHOT_BEHAVIOUR || 'ok';
process.stderr.write('fake: capturing\\n');
if (how === 'old-script' && (request.actions ?? []).some((action) => action.kind === 'wait-for')) {
  console.log(JSON.stringify({ ok: false, code: 'bad-request', error: 'actions must be a list of { kind: click|context-click|long-press|fill|eval|upload|press, selector?, text?, ms?, script?, file?, key? } or null' }));
  process.exit(1);
}
if (how === 'app-not-ready') {
  console.log(JSON.stringify({ ok: false, code: 'app-not-ready', error: 'the app at ' + request.base_url + ' did not show itself after 20.0 s; /api/boot answered 200' }));
  process.exit(1);
}
if (how === 'garbage') { console.log('this is not json'); process.exit(3); }
if (how === 'silent') process.exit(4);
if (how === 'not-signed-in') {
  console.log(JSON.stringify({ ok: false, code: 'not-signed-in', error: 'the session is not signed in at ' + request.base_url }));
  process.exit(1);
}
if (request.mode === 'login') { console.log(JSON.stringify({ ok: true, session: '${COOKIE}' })); process.exit(0); }
writeFileSync(request.out, Buffer.from('89504e470d0a1a0a', 'hex'));
console.log('some progress on stdout');
console.log(JSON.stringify({ ok: true, file: request.out, url: request.base_url + '/app/', subject: request.element ? 'element' : request.shell ? 'shell' : 'page', selector: request.element, width: 10, height: 10, safe_area: request.safe_area, ...(request.measure ? { measure: [{ element: 'main.window-view__content', rect: { top: 0, bottom: 844 } }] } : {}), warnings: how === 'warn' ? ['2 elements match; the first was captured'] : [], ...(request.click && how !== 'no-clicked' ? { clicked: request.click } : {}), ...(request.actions && how !== 'no-acted' ? { acted: request.actions } : {}) }));
`;

const SHOT_JSON = {
  schema_version: 1,
  argv: [process.execPath, 'fake-shot.mjs'],
  default_viewport: 'desktop',
  viewports: {
    desktop: { width: 1440, height: 900, dpr: 2 },
    iphone: { width: 390, height: 844, dpr: 3, mobile: true },
  },
  shells: { base: '.base-view', immersive: '.immersive-view', window: '.window-view' },
  targets: [
    { name: 'home', path: '/app/' },
    { name: 'notifications', path: '/app/', window: '.dropdown-window.notifications-dropdown' },
  ],
};

/** The same declaration with one public page, as memoro declares its landings. */
const PUBLIC_SHOT_JSON = {
  ...SHOT_JSON,
  targets: [...SHOT_JSON.targets, { name: 'landing-sv', path: '/sv', public: true, locale: 'sv-SE' }],
};

const TEST_JSON = {
  schema_version: 1,
  environments: { dev: { service: 'memoro-worker' }, prod: { base_url: 'https://meetmemoro.app/' } },
  account: { token_env: 'TEST_SEEDED_TOKEN', url_env: 'MEMORO_TEST_ACCOUNT_URL', route: '/demo/' },
  suites: [{ name: 'smoke', argv: ['true'] }],
};

/** A repos home with a memoro checkout declaring both files, and the fake script in it. */
function fixture({ shot = SHOT_JSON } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'mc-shot-test-'));
  const worktree = join(home, 'memoro');
  mkdirSync(join(worktree, '.mc'), { recursive: true });
  if (shot) writeFileSync(join(worktree, '.mc', 'shot.json'), JSON.stringify(shot));
  writeFileSync(join(worktree, '.mc', 'test.json'), JSON.stringify(TEST_JSON));
  writeFileSync(join(worktree, 'fake-shot.mjs'), FAKE_SCRIPT);
  return { home, worktree, side: join(home, 'side.json') };
}

function sink() {
  let text = '';
  return { write: (chunk) => { text += chunk; return true; }, get text() { return text; } };
}

async function shot(argv, fx, { behaviour, env = {}, ...deps } = {}) {
  const stdout = sink();
  const stderr = sink();
  const code = await run(argv, {
    stdout,
    stderr,
    env: {
      ...process.env, MC_REPOS_HOME: fx.home, SHOT_SIDE: fx.side, SHOT_BEHAVIOUR: behaviour || 'ok', ...env,
    },
    cwd: fx.home,
    now: () => new Date(2026, 8, 26, 14, 3, 9),
    ensureDevServer: async () => ({ ok: true, server: { url: 'http://127.0.0.1:8787/', instance_id: 'srv-1' }, started: false }),
    tokenFor: async () => ({ name: 'TEST_SEEDED_TOKEN', token: TOKEN, from: 'keychain' }),
    getSecret: async (name) => name === 'MEMORO_SHOT_SESSION' ? COOKIE : null,
    fetch: async () => { throw new Error('unexpected network in shot fixture'); },
    ...deps,
  });
  return { code, stdout: stdout.text, stderr: stderr.text };
}

describe('recording a scene file', () => {
  const scene = { caption: 'Start here', steps: [] };
  const doc = { scenes: [scene] };
  const shouldNotRun = () => { throw new Error('an invalid command started a server, read a secret or ran a browser'); };
  const unused = { ensureAppServer: shouldNotRun, tokenFor: shouldNotRun, getSecret: shouldNotRun, runCapture: shouldNotRun };

  function videoFixture(t) {
    const fx = fixture({ shot: PUBLIC_SHOT_JSON });
    t.after(() => rmSync(fx.home, { recursive: true, force: true }));
    return fx;
  }

  it('refuses the first invalid scene or step before starting the app', async (t) => {
    const fx = videoFixture(t);
    const cases = [
      [{}, 'scene 1: caption must be a non-empty string'],
      [{ ...scene, steps: ['--hover', '.row', '--hoover', '.row'] }, 'scene 1, step 2: --hoover is not an acting flag'],
      [{ ...scene, steps: ['--press', 'Enter', 'leftover'] }, 'scene 1, step 2: leftover is not an acting flag'],
      [{ ...scene, steps: ['--click', '--hover', '.row'] }, 'scene 1, step 1: --click needs a value'],
      [{ ...scene, hold: 31 }, 'scene 1: hold must be 0 to 30 seconds'],
      [{ ...scene, goto: '/app/../sv' }, 'scene 1: goto must be a path under /app'],
      [null, 'scenes must be a non-empty list'],
    ];
    for (const [invalid, error] of cases) {
      writeFileSync(join(fx.home, 'scenes.json'), JSON.stringify({ scenes: invalid ? [invalid, {}] : [] }));
      assert.deepEqual(await shot(['dev', 'home', '--video', 'scenes.json'], fx, unused), {
        code: 2, stdout: '', stderr: `mc: scenes.json: ${error}\n`,
      });
    }
  });

  it('refuses incompatible flags and public targets before any side effects', async (t) => {
    const fx = videoFixture(t);
    const cases = [
      ['--keep'], ['--compare'], ['--set', 'dir', '--state', 'open'], ['--list'],
      ['--el', '.row'], ['--shell', 'base'], ['--full'], ['--scroll', '@end'], ['--measure', '.row'], ['--json'],
      ['--viewport', 'desktop'], ['--theme', 'light'], ['--locale', 'en-US'],
      ['--click', '.row'], ['--context-click', '.row'], ['--hover', '.row'], ['--long-press', '.row'],
      ['--fill', 'input=text'], ['--eval', 'true'], ['--eval-file', 'script.js'], ['--upload', 'input=file'],
      ['--press', 'Enter'], ['--wait-for', '.row'],
    ];
    const args = ['dev', 'home', '--video', 'scenes.json'];
    for (const extra of cases) {
      assert.deepEqual(await shot([...args, ...extra], fx, unused), {
        code: 2, stdout: '', stderr: `mc: --video cannot be used with ${extra[0]}\n`,
      });
    }
    assert.deepEqual(await shot([...args, '--out', 'film.png'], fx, unused), {
      code: 2, stdout: '', stderr: 'mc: --out ends in .mp4, and film.png does not\n',
    });
    assert.deepEqual(await shot(['dev', 'landing-sv', '--video', 'scenes.json'], fx, unused), {
      code: 2, stdout: '', stderr: 'mc: --video is not for a public target\n',
    });
    assert.deepEqual(await shot([...args, '--me'], fx, unused), {
      code: 2, stdout: '', stderr: 'mc: --me is for prod — a dev server has only the accounts /dev/login offers\n',
    });
  });

  it('refuses captions without video, without a value, or with any value other than burn', async (t) => {
    const fx = videoFixture(t);
    const video = ['dev', 'home', '--video', 'scenes.json'];
    const bad = 'mc: --captions takes burn and needs --video\n';
    for (const [args, stderr] of [
      [['dev', 'home', '--captions', 'burn'], bad],
      [[...video, '--captions', 'soft'], bad],
      [[...video, '--captions', 'soft', '--captions', 'burn'], bad],
      [[...video, '--captions'], 'mc: --captions needs a value\n'],
    ]) {
      assert.deepEqual(await shot(args, fx, unused), { code: 2, stdout: '', stderr });
    }
  });

  it('converts an ordered scene recording, writing exact chapters and SRT and burning on request', async (t) => {
    const fx = videoFixture(t);
    const stem = join(fx.home, "demo's [video]", 'film');
    const file = `${stem}.webm`;
    const out = `${stem}.mp4`;
    const srt = '1\n00:00:00,000 --> 00:00:07,840\nStart here\n\n2\n00:00:07,950 --> 00:01:05,125\nFind mail\n';
    let sent;
    const reply = (result) => ({ ok: true, result });
    const runCapture = ({ request }) => {
      sent = request;
      writeFileSync(file, 'raw video');
      return reply({ ok: true, mode: 'video', file, scenes: [
        { caption: scene.caption, start: 0, end: 7.84 },
        { caption: 'Find\nmail', start: 7.95, end: 65.125 },
      ] });
    };
    const args = ['prod', 'home', '--video', 'scenes.json', '--out', out, '--me', '--captions', 'burn'];
    writeFileSync(join(fx.home, 'scenes.json'), JSON.stringify({ ...doc, scenes: [
      scene,
      { caption: 'Find\nmail', goto: '/app/inbox', steps: ['--hover', '.mail', '--fill', 'input[type=search]=demo', '--press', 'Enter'],
        visible: '.row', hold: 1.5 },
    ] }));
    assert.deepEqual(await shot(args, fx, {
      runCapture,
      spawnSync: (command, args, { cwd }) => {
        assert.equal(command, 'ffmpeg');
        const filter = args[args.indexOf('-vf') + 1];
        assert.match(filter, /^drawbox=x=0:y=ih-ih\/10:w=iw:h=ih\/10:color=black@0\.6:t=fill,subtitles=captions\.srt:/u);
        assert.match(filter, /FontSize=9\.6,PrimaryColour=&H00FFFFFF/u);
        assert.deepEqual(args.slice(args.indexOf('-nostdin'), -1), [
          '-nostdin', '-sseof', '-65.125', '-i', file, '-an',
          '-vf', filter, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', 'faststart',
        ]);
        assert.equal(readFileSync(join(cwd, 'captions.srt'), 'utf8'), srt);
        writeFileSync(join(cwd, args.at(-1)), 'encoded video');
        return { status: 0 };
      },
    }), {
      code: 0, stdout: `${out}\n`, stderr: 'mc: video — 1920×1080, 1:05, 2 scenes\n',
    });
    assert.equal(readFileSync(out, 'utf8'), 'encoded video');
    assert.equal(readFileSync(`${stem}.chapters.txt`, 'utf8'), '0:00 Start here\n0:07 Find mail\n');
    assert.equal(readFileSync(`${stem}.srt`, 'utf8'), srt);
    assert.equal(existsSync(file), false);
    assert.deepEqual(
      { mode: sent.mode, out: sent.out, viewport: sent.viewport, theme: sent.theme, locale: sent.locale, scenes: sent.scenes, sign_in: sent.sign_in },
      { mode: 'video', out: file, viewport: { width: 1920, height: 1080, dpr: 2, mobile: false }, theme: 'light', locale: null,
        scenes: [
          { caption: 'Start here', actions: [], hold: 2 },
          { caption: 'Find\nmail', goto: '/app/inbox', visible: '.row', hold: 1.5, actions: [
            { kind: 'hover', selector: '.mail' }, { kind: 'fill', selector: 'input[type=search]', text: 'demo' },
            { kind: 'press', key: 'Enter' },
          ] },
        ], sign_in: { kind: 'session', cookie: COOKIE } },
    );
    assert.deepEqual(await shot(args, fx, {
      runCapture: () => reply({ ok: false, code: 'scene', error: 'scene 2 (Find mail), step 3: bad key' }),
      spawnSync: shouldNotRun,
    }), {
      code: 1, stdout: '', stderr: 'mc: scene 2 (Find mail), step 3: bad key\n',
    });
  });

  it('keeps the default shot naming for a plain MP4 and opens only the MP4', async (t) => {
    const fx = videoFixture(t);
    writeFileSync(join(fx.home, 'scenes.json'), JSON.stringify(doc));
    const mcHome = join(fx.home, 'mc-home');
    let file;
    let opened;
    const result = await shot(['prod', '/app', '--video', 'scenes.json', '--me', '--open'], fx, {
      env: { MC_HOME: mcHome },
      runCapture: ({ request }) => {
        file = request.out;
        writeFileSync(file, 'raw video');
        return { ok: true, result: { ok: true, mode: 'video', file, scenes: [{ caption: scene.caption, start: 0, end: 2 }] } };
      },
      spawnSync: (command, args, { cwd }) => {
        assert.equal(command, 'ffmpeg');
        assert.ok(!args.includes('-vf'), 'no subtitles filter for a plain video');
        writeFileSync(join(cwd, args.at(-1)), 'encoded video');
        return { status: 0 };
      },
      platform: () => 'linux',
      spawn: (_command, args) => { opened = args.at(-1); return {}; },
    });
    const out = `${file.slice(0, -5)}.mp4`;
    assert.match(file, /\/shots\/20260926-140309-000-[a-f0-9]{4}-prod-me-app-1920x1080-light\.webm$/u);
    assert.ok(out.startsWith(join(mcHome, 'shots') + '/'));
    assert.deepEqual(result, { code: 0, stdout: `${out}\n`, stderr: 'mc: video — 1920×1080, 0:02, 1 scenes\n' });
    assert.equal(opened, out);
    assert.equal(readFileSync(out, 'utf8'), 'encoded video');
    assert.equal(existsSync(file), false);
  });

  it('keeps the WebM and sidecars when ffmpeg is missing or fails the encode', async (t) => {
    const fx = videoFixture(t);
    writeFileSync(join(fx.home, 'scenes.json'), JSON.stringify(doc));
    for (const [stem, ffmpeg, reason] of [
      ['missing', { error: Object.assign(new Error('spawn ffmpeg'), { code: 'ENOENT' }), status: null }, 'ffmpeg is needed to make the MP4'],
      ['failure', { status: 1, stderr: 'encoding failed\n' }, 'ffmpeg could not make the MP4: encoding failed'],
    ]) {
      const base = join(fx.home, stem);
      const file = `${base}.webm`;
      assert.deepEqual(await shot(['prod', 'home', '--video', 'scenes.json', '--out', `${base}.mp4`], fx, {
        runCapture: ({ request }) => {
          assert.equal(request.out, file);
          writeFileSync(file, 'raw video');
          return { ok: true, result: { ok: true, mode: 'video', file, scenes: [{ caption: scene.caption, start: 0, end: 2 }] } };
        },
        spawnSync: (command, args, { cwd }) => {
          assert.equal(command, 'ffmpeg');
          if (ffmpeg.status === 1) writeFileSync(join(cwd, args.at(-1)), 'partial encode');
          return ffmpeg;
        },
      }), { code: 1, stdout: '', stderr: `mc: ${reason} — the WebM is kept at ${file}\n` });
      assert.equal(readFileSync(file, 'utf8'), 'raw video');
      assert.equal(readFileSync(`${base}.chapters.txt`, 'utf8'), '0:00 Start here\n');
      assert.equal(readFileSync(`${base}.srt`, 'utf8'), '1\n00:00:00,000 --> 00:00:02,000\nStart here\n');
      assert.equal(existsSync(`${base}.mp4`), false);
    }
  });
});

it('receipt: acted answers every action kind and clicked remains valid for all-click requests', async () => {
  const fx = fixture();
  const runWith = (actions, receipt) => shot(
    ['dev', 'home', ...actions.flatMap(({ flag, value }) => [flag, value])],
    fx,
    { runCapture: ({ request }) => ({ ok: true, result: { ok: true, file: '/tmp/receipt.png', url: 'http://x/app/', ...receipt(request) } }) },
  );
  const acted = await runWith([{ flag: '--click', value: '.save' }], (request) => ({ acted: request.actions }));
  assert.equal(acted.code, 0, acted.stderr);
  assert.equal(acted.stdout.split('\n')[0], '/tmp/receipt.png');

  const clicked = await runWith([{ flag: '--click', value: '.save' }], () => ({ clicked: ['.save'] }));
  assert.equal(clicked.code, 0, clicked.stderr);

  const mixed = await runWith([
    { flag: '--click', value: '.save' }, { flag: '--fill', value: 'input[name=title]=Bank' },
  ], (request) => ({ acted: request.actions }));
  assert.equal(mixed.code, 0, mixed.stderr);
});

it('not-loaded removes only the requested output and never opens or reports a failed picture', async () => {
  const fx = fixture();
  const requested = join(fx.home, 'requested.png');
  const unrelated = join(fx.home, 'other.png');
  writeFileSync(unrelated, 'keep');
  let opened = false;
  const result = await shot(['dev', 'home', '--out', requested, '--open', '--allow-unsettled'], fx, {
    runCapture: ({ request }) => {
      assert.equal(request.allow_unsettled, true);
      writeFileSync(request.out, 'incomplete');
      return { ok: true, result: { ok: false, code: 'not-loaded', error: '.app-loading still visible', file: unrelated } };
    },
    spawn: () => { opened = true; },
  });
  assert.equal(result.code, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /mc: the page did not load — \.app-loading still visible\n/u);
  assert.equal(existsSync(requested), false);
  assert.equal(readFileSync(unrelated, 'utf8'), 'keep');
  assert.equal(opened, false);
});

it('receipt: incomplete answers are refused, but failed steps are not unsupported', async () => {
  const fx = fixture();
  const runResult = (result) => shot(['dev', 'home', '--click', '.a', '--click', '.b'], fx, {
    runCapture: () => ({ ok: true, result: { ok: true, file: '/tmp/receipt.png', url: 'http://x/app/', ...result } }),
  });
  const partial = await runResult({ acted: [{}] });
  assert.equal(partial.code, 1);
  assert.match(partial.stderr, /does not acknowledge every requested action/u);
  assert.doesNotMatch(partial.stderr, /not supported|does not understand/u);

  const failed = await runResult({ failed: { step: 1, kind: 'click', selector: '.a', error: 'no target' } });
  assert.equal(failed.code, 1);
  assert.match(failed.stdout, /^failed {2}step 1 \(click \.a\): no target$/mu);
  assert.doesNotMatch(failed.stderr, /not supported|does not understand/u);
});

it('receipt: no receipt names the installed mc and capture script as unsupported', async () => {
  const fx = fixture();
  const result = await shot(['dev', 'home', '--click', '.a'], fx, {
    runCapture: () => ({ ok: true, result: { ok: true, file: '/tmp/receipt.png', url: 'http://x/app/' } }),
  });
  assert.equal(result.code, 1);
  assert.match(result.stderr, /this installed mc does not understand the result from .*node fake-shot\.mjs in .*\/memoro/u);
  assert.equal(result.stdout, '');
});

it('receipt: a thrown eval keeps its line and exits 1', async () => {
  const fx = fixture();
  const result = await shot(['dev', 'home', '--eval', 'throw new Error("bad")'], fx, {
    runCapture: ({ request }) => ({ ok: true, result: {
      ok: true, file: '/tmp/receipt.png', url: 'http://x/app/', acted: request.actions,
      evaluated: [{ error: 'Error: bad' }],
    } }),
  });
  assert.equal(result.code, 1);
  assert.match(result.stdout, /^eval 1  threw: Error: bad$/mu);
});

const sideOf = (fx) => JSON.parse(readFileSync(fx.side, 'utf8'));

const NO_SERVER = { ensureDevServer: async () => { throw new Error('a server was started'); } };

it('a declared public target is pictured without sign-in and without a locale, by path and by name, on dev and on prod', async () => {
  const fx = fixture({ shot: PUBLIC_SHOT_JSON });
  const signedOut = (request, baseUrl, label) => {
    assert.deepEqual(request.sign_in, { kind: 'none' }, label);
    assert.equal(Object.hasOwn(request, 'account'), false, `${label}: no account`);
    assert.equal(request.account, undefined, label);
    assert.equal(request.locale, null, label);
    assert.deepEqual(request.target, { name: 'landing-sv' }, label);
    assert.equal(request.base_url, baseUrl, label);
    assert.ok(!JSON.stringify(request).includes('/dev/login'), `${label}: no /dev/login`);
  };
  for (const word of ['/sv', 'landing-sv']) {
    const result = await shot(['dev', word], fx);
    assert.equal(result.code, 0, `${word}: ${result.stderr}`);
    const { request } = sideOf(fx);
    signedOut(request, 'http://127.0.0.1:8787', `dev ${word}`);
    assert.equal(result.stdout.split('\n')[0], request.out);
  }
  const doorShut = async () => { throw new Error('a public target read a token or a session'); };
  const prod = await shot(['prod', '/sv'], fx, { ...NO_SERVER, tokenFor: doorShut, getSecret: doorShut });
  assert.equal(prod.code, 0, prod.stderr);
  const { request } = sideOf(fx);
  signedOut(request, 'https://meetmemoro.app', 'prod /sv');
  assert.equal(prod.stdout.split('\n')[0], request.out);
});

it('an undeclared public path is refused naming .mc/shot.json, before a server starts', async () => {
  const fx = fixture({ shot: PUBLIC_SHOT_JSON });
  const result = await shot(['dev', '/da'], fx, NO_SERVER);
  assert.equal(result.code, 2, result.stderr);
  assert.match(result.stderr, /no public target at \/da — .*\.mc\/shot\.json.*"public": true/u);
  assert.equal(existsSync(fx.side), false, 'the script never ran');
});

it('--locale, --account, --onboarding, --shell, --me, --keep and --compare are refused with a public target', async () => {
  const fx = fixture({ shot: PUBLIC_SHOT_JSON });
  const forms = [
    ['dev', '/sv', '--locale', 'en-US'],
    ['dev', '/sv', '--account', 'new'],
    ['dev', 'landing-sv', '--onboarding'],
    ['dev', '/sv', '--shell', 'base'],
    ['prod', '/sv', '--me'],
    ['dev', '/sv', '--keep'],
    ['dev', '/sv', '--compare', 'main'],
  ];
  for (const argv of forms) {
    const flag = argv.find((word) => word.startsWith('--'));
    const result = await shot(argv, fx, { ...NO_SERVER, getSecret: async () => { throw new Error('a session was read'); } });
    assert.equal(result.code, 2, `${argv.join(' ')}: ${result.stderr}`);
    const lines = result.stderr.split('\n').filter(Boolean);
    assert.equal(lines.length, 1, argv.join(' '));
    assert.ok(lines[0].includes(flag) && lines[0].includes('public target'), `${argv.join(' ')}: ${lines[0]}`);
  }
  assert.match((await shot(['dev', '/sv', '--locale', 'en-US'], fx, NO_SERVER)).stderr, /the URL carries the locale \(\/sv\)/u);
  assert.equal(existsSync(fx.side), false, 'no refusal ran the script');
});

describe('mc shot — the surface', () => {
  it('usage starts with usage and names every form', () => {
    assert.match(usage(), /^usage/u);
    for (const form of ['--list', 'login prod', '--browser', '--paste', 'logout prod', '--me', '--here']) assert.ok(usage().includes(form), form);
  });

  it('refuses what does not belong, each in one line', async () => {
    const fx = fixture();
    const cases = [
      [['dev', 'home', '--me'], /--me is for prod/u],
      [['prod', 'home', '--here'], /--here is for dev/u],
      [['login', 'dev'], /is for prod only/u],
      [['logout', 'dev'], /is for prod only/u],
      [['dev', 'home', '--shell', 'side'], /--shell is base, immersive, window/u],
      [['dev', 'home', '--theme', 'blue'], /--theme is light or dark/u],
      [['dev', 'home', '--out', 'x.jpg'], /ends in \.png/u],
      [['dev', 'home', '--el'], /--el needs a value/u],
      [['dev', 'home', '--bogus'], /unknown flag/u],
      [['staging', 'home'], /dev or prod first, not staging/u],
      [['dev'], /needs a target/u],
      [['dev', 'home', '--el', '.a', '--shell', 'base'], /give one/u],
    ];
    for (const [argv, pattern] of cases) {
      const result = await shot(argv, fx);
      assert.equal(result.code, 2, argv.join(' '));
      assert.match(result.stderr.split('\n')[0], pattern, argv.join(' '));
    }
    assert.equal(existsSync(fx.side), false, 'no refusal ran the script');
  });

  it('an unknown target lists the known names', async () => {
    const fx = fixture();
    const result = await shot(['dev', 'planing'], fx);
    assert.equal(result.code, 2);
    assert.match(result.stderr, /no target called planing — a path under \/app or \/admin, or one of: home, notifications/u);
  });

  it('a memoro without .mc/shot.json says where it comes from', async () => {
    const fx = fixture({ shot: null });
    const result = await shot(['dev', 'home'], fx);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /memoro has no \.mc\/shot\.json at .* — it comes with memoro's shot-capture project/u);
  });

  it('--list prints the declared targets and viewports', async () => {
    const fx = fixture();
    const result = await shot(['prod', '--list'], fx);
    assert.equal(result.code, 0);
    assert.match(result.stdout, /home {2}\/app\//u);
    assert.match(result.stdout, /notifications/u);
    assert.match(result.stdout, /iphone {2}390x844@3 mobile/u);
    assert.match(result.stdout, /default desktop/u);
  });
});

describe('mc shot — the pieces', () => {
  it('resolves a path or a name', () => {
    assert.deepEqual(resolveTarget('/app/people', SHOT_JSON), { ok: true, target: { path: '/app/people' }, label: 'app-people' });
    assert.deepEqual(resolveTarget('home', SHOT_JSON), { ok: true, target: { name: 'home' }, label: 'home' });
    assert.equal(resolveTarget('people', SHOT_JSON).ok, false);
    assert.deepEqual(resolveTarget('/admin/security', SHOT_JSON), { ok: true, target: { path: '/admin/security' }, label: 'admin-security' });
    assert.equal(resolveTarget('/admin', SHOT_JSON).ok, true);
    assert.match(resolveTarget('/administrator', SHOT_JSON).error, /a path under \/app or \/admin/u);
    assert.equal(slug('/app/'), 'app');
    assert.deepEqual(resolveTarget('/sv', PUBLIC_SHOT_JSON), { ok: true, target: { name: 'landing-sv' }, label: 'sv', public: true });
    assert.equal(resolveTarget('/da', PUBLIC_SHOT_JSON).ok, false);
  });

  it('parses a viewport', () => {
    assert.deepEqual(parseViewport(null, SHOT_JSON), { ok: true, viewport: 'desktop', label: 'desktop' });
    assert.deepEqual(parseViewport('iphone', SHOT_JSON), { ok: true, viewport: 'iphone', label: 'iphone' });
    assert.deepEqual(parseViewport('390x844', SHOT_JSON).viewport, { width: 390, height: 844, dpr: 2, mobile: true });
    assert.deepEqual(parseViewport('1280x800@1', SHOT_JSON).viewport, { width: 1280, height: 800, dpr: 1, mobile: false });
    assert.equal(parseViewport('1280x800@1', SHOT_JSON).label, '1280x800');
    assert.match(parseViewport('watch', SHOT_JSON).error, /no viewport called watch — WxH\[@dpr\], or one of: desktop, iphone/u);
  });

  it('names the file', () => {
    const now = new Date(2026, 8, 26, 14, 3, 9);
    const random = () => 'beef';
    assert.equal(outPath({ dir: '/s', now, where: 'dev', target: 'home', viewport: 'desktop', random }), '/s/20260926-140309-000-beef-dev-home-desktop.png');
    assert.equal(
      outPath({ dir: '/s', now, where: 'prod', me: true, target: 'app-people', shell: 'base', viewport: '390x844', theme: 'dark', random }),
      '/s/20260926-140309-000-beef-prod-me-app-people-base-390x844-dark.png',
    );
    assert.equal(
      outPath({ dir: '/s', now, where: 'dev', target: 'home', element: '.x', viewport: 'iphone', random }),
      '/s/20260926-140309-000-beef-dev-home-el-iphone.png',
    );
  });

  it('gives two default names taken in the same second different paths', () => {
    const now = new Date(2026, 8, 26, 14, 3, 9, 427);
    const args = { dir: '/s', now, where: 'dev', target: 'home', viewport: 'iphone' };
    const first = outPath({ ...args, random: () => '0a1b' });
    const second = outPath({ ...args, random: () => '0c2d' });
    assert.equal(first, '/s/20260926-140309-427-0a1b-dev-home-iphone.png');
    assert.equal(second, '/s/20260926-140309-427-0c2d-dev-home-iphone.png');
    assert.notEqual(first, second);
  });

  it('reads the last non-empty line, and nothing else', () => {
    assert.deepEqual(parseResult('noise\n{"ok":true,"file":"/f.png"}\n\n'), { ok: true, result: { ok: true, file: '/f.png' } });
    assert.match(parseResult('nope', { status: 3 }).error, /exited 3 and its last line is not a result/u);
    assert.match(parseResult('', { status: 4 }).error, /exited 4 with no result line/u);
  });

  it('builds the request the contract fixes', () => {
    const request = buildRequest({
      baseUrl: 'http://127.0.0.1:8787', account: 'seeded', signIn: { kind: 'url', url: 'u' }, target: { name: 'home' }, viewport: 'desktop', out: '/o.png',
    });
    assert.deepEqual(Object.keys(request), [
      'mode', 'base_url', 'account', 'sign_in', 'target', 'element', 'shell', 'full_page', 'viewport', 'theme', 'locale', 'out',
      'safe_area', 'scroll', 'measure', 'onboarding', 'click', 'actions', 'timeout_ms',
    ]);
    assert.equal(request.timeout_ms, null);
    assert.equal(request.onboarding, false);
    assert.equal(request.full_page, false);
    assert.equal(request.click, null);
    assert.equal(request.actions, null);
  });

  it('click reaches the request in order, and nothing asked is a null click', () => {
    const base = { baseUrl: 'http://127.0.0.1:8787', account: 'seeded', signIn: { kind: 'url', url: 'u' }, target: { name: 'home' }, viewport: 'desktop', out: '/o.png' };
    assert.deepEqual(buildRequest({ ...base, click: ['.tab', 'text=Save'] }).click, ['.tab', 'text=Save']);
    assert.equal(buildRequest({ ...base, click: [] }).click, null);
  });

  it('actions reach the request in order: click for clicks only, null once a fill or a press is among them', () => {
    const base = { baseUrl: 'http://127.0.0.1:8787', account: 'seeded', signIn: { kind: 'url', url: 'u' }, target: { name: 'home' }, viewport: 'desktop', out: '/o.png' };
    const clicks = [{ kind: 'click', selector: '.tab' }, { kind: 'click', selector: 'text=Save' }];
    const onlyClicks = buildRequest({ ...base, actions: clicks });
    assert.deepEqual(onlyClicks.actions, clicks);
    assert.deepEqual(onlyClicks.click, ['.tab', 'text=Save']);
    const mixed = [{ kind: 'click', selector: '.tab' }, { kind: 'fill', selector: 'input', text: 'hi' }];
    const withFill = buildRequest({ ...base, actions: mixed });
    assert.deepEqual(withFill.actions, mixed);
    assert.equal(withFill.click, null);
    assert.equal(buildRequest({ ...base, actions: [] }).actions, null);
    assert.equal(buildRequest(base).actions, null);
  });

  it('parseActions keeps argv order across the four flags', () => {
    assert.deepEqual(parseActions(['dev', 'home', '--click', 'a', '--fill', 'b=hi', '--context-click', 'c', '--long-press', 'd@800']), {
      ok: true,
      actions: [
        { kind: 'click', selector: 'a' },
        { kind: 'fill', selector: 'b', text: 'hi' },
        { kind: 'context-click', selector: 'c' },
        { kind: 'long-press', selector: 'd', ms: 800 },
      ],
    });
    assert.deepEqual(parseActions(['--long-press', 'd']), { ok: true, actions: [{ kind: 'long-press', selector: 'd', ms: 600 }] });
    assert.deepEqual(parseActions(['--fill', 'a=b=c', '--fill', 'd=']), {
      ok: true, actions: [{ kind: 'fill', selector: 'a', text: 'b=c' }, { kind: 'fill', selector: 'd', text: '' }],
    });
    assert.deepEqual(parseActions(['--fill', 'input[name=setupPassword]=a=b']), {
      ok: true, actions: [{ kind: 'fill', selector: 'input[name=setupPassword]', text: 'a=b' }],
    }, 'an attribute selector\'s = is the selector\'s');
    assert.deepEqual(parseActions(['dev', 'home']), { ok: true, actions: [] });
  });

  it('parseActions refuses a fill with no = or no selector, and a long press with no selector', () => {
    assert.deepEqual(parseActions(['--fill', 'b']), { ok: false, error: '--fill takes <css>=<text>' });
    assert.deepEqual(parseActions(['--fill', '=hi']), { ok: false, error: '--fill takes <css>=<text>' });
    assert.deepEqual(parseActions(['--long-press', '@800']), { ok: false, error: '--long-press takes <css>[@<ms>]' });
  });

  it('actionGap is silent when acted has the same length, names the picture when it is missing, and keeps the clicked rule for clicks', () => {
    const mixed = { actions: [{ kind: 'click', selector: '.tab' }, { kind: 'fill', selector: 'input', text: 'hi' }] };
    assert.equal(actionGap(mixed, { file: '/o.png', acted: mixed.actions }), null);
    assert.match(actionGap(mixed, { file: '/o.png', clicked: ['.tab'] }), /does not acknowledge every requested action/u);
    assert.match(actionGap(mixed, { file: '/o.png', acted: [{}] }), /does not acknowledge every requested action/u, 'one answer short');
    const clicks = { actions: [{ kind: 'click', selector: '.tab' }, { kind: 'click', selector: 'text=Save' }] };
    assert.equal(actionGap(clicks, { file: '/o.png', clicked: ['.tab', 'text=Save'] }), null);
    assert.equal(actionGap({ actions: null }, { file: '/o.png' }), null, 'nothing asked, nothing to say');
    assert.match(actionGap(clicks, { file: '/o.png' }), /has no action receipt/u);
    assert.match(actionGap(clicks, { file: '/o.png', clicked: ['.tab'] }), /does not acknowledge every requested action/u, 'one answer short');
  });
});

describe('mc shot — design sets', () => {
  it('replays every ordered action and request option in all four renderings', async () => {
    const fx = fixture();
    const requests = [];
    let ensures = 0;
    const dir = join(fx.home, 'designs');
    writeFileSync(join(fx.home, 'probe.js'), 'document.title');
    writeFileSync(join(fx.home, 'rows.csv'), 'a,b');
    const deps = {
      ensureAppServer: async () => { ensures += 1; return { ok: true, baseUrl: 'http://127.0.0.1:8787', server: {}, timing: { slot_wait_ms: 0, server_ms: 0 } }; },
      runCapture: ({ request }) => {
        requests.push(request);
        writeFileSync(request.out, 'picture');
        return { ok: true, result: { ok: true, file: request.out, url: 'http://127.0.0.1:8787/app/', acted: request.actions, warnings: ['notice'] } };
      },
    };
    const result = await shot(['dev', 'home', '--set', dir, '--state', 'filled', '--account', 'seeded',
      '--el', '.panel', '--full', '--locale', 'sv-SE', '--safe-area', '1,2,3,4', '--scroll', '@end',
      '--measure', '.panel', '--timeout', '45', '--click', '.x', '--context-click', '.y',
      '--long-press', '.z@800', '--fill', 'input=hello', '--wait-for', '.ready', '--eval', '1+1',
      '--eval-file', 'probe.js', '--upload', 'input.file=rows.csv', '--press', 'Enter'], fx, deps);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(ensures, 1);
    assert.deepEqual(requests.map((r) => [r.viewport, r.theme, r.out.split('/').at(-1)]), [
      ['desktop', 'light', 'filled-desktop-light.png'], ['desktop', 'dark', 'filled-desktop-dark.png'],
      ['iphone', 'light', 'filled-phone-light.png'], ['iphone', 'dark', 'filled-phone-dark.png'],
    ]);
    assert.deepEqual(requests.map((r) => r.actions), Array(4).fill([
      { kind: 'click', selector: '.x' }, { kind: 'context-click', selector: '.y' },
      { kind: 'long-press', selector: '.z', ms: 800 }, { kind: 'fill', selector: 'input', text: 'hello' },
      { kind: 'wait-for', selector: '.ready' }, { kind: 'eval', script: '1+1' },
      { kind: 'eval', script: 'document.title' }, { kind: 'upload', selector: 'input.file', file: join(fx.home, 'rows.csv') },
      { kind: 'press', key: 'Enter' },
    ]));
    for (const request of requests) {
      assert.deepEqual({ account: request.account, target: request.target, element: request.element, full: request.full_page,
        locale: request.locale, safe: request.safe_area, scroll: request.scroll, measure: request.measure, timeout: request.timeout_ms },
      { account: 'seeded', target: { name: 'home' }, element: '.panel', full: true,
        locale: 'sv-SE', safe: { top: 1, right: 2, bottom: 3, left: 4 }, scroll: { selector: null, to: 'end' }, measure: '.panel', timeout: 45000 });
    }
    assert.deepEqual(result.stdout.trim().split('\n'), requests.map((r) => r.out));
    assert.ok(requests.every((r) => existsSync(r.out)));
    assert.match(result.stderr, /desktop-light: mc: warning — notice/u);
    assert.match(result.stderr, /mc: timing — /u);
  });

  it('returns the complete ordered matrix in JSON and opens only successful files', async () => {
    const fx = fixture();
    const dir = join(fx.home, 'designs');
    const requests = [];
    const opened = [];
    const result = await shot(['dev', 'home', '--set', dir, '--state', 'filled', '--json', '--open', '--click', '.a'], fx, {
      runCapture: ({ request }) => {
        requests.push(request);
        return { ok: true, result: { ok: true, file: request.out, acted: request.actions } };
      },
      platform: () => 'linux',
      spawn: (_command, args) => { opened.push(args[0]); return { on() {}, unref() {} }; },
    });
    assert.equal(result.code, 0, result.stderr);
    const aggregate = JSON.parse(result.stdout);
    assert.deepEqual(requests.map((r) => [r.viewport, r.theme]), [
      ['desktop', 'light'], ['desktop', 'dark'], ['iphone', 'light'], ['iphone', 'dark'],
    ]);
    assert.deepEqual(aggregate.files, requests.map((r) => r.out));
    assert.deepEqual(opened, aggregate.files);
    assert.deepEqual(aggregate.results.map((r) => r.rendering), ['desktop-light', 'desktop-dark', 'phone-light', 'phone-dark']);
    assert.equal(aggregate.ok, true);
    assert.ok(aggregate.timing);
    assert.doesNotMatch(result.stderr, /mc: timing/u);
  });

  it('prints all four successful renderings with labelled diagnostics and one timing line', async () => {
    const fx = fixture();
    const requests = [];
    let ensures = 0;
    const result = await shot(['dev', 'home', '--set', 'designs', '--state', 'filled', '--shell', 'window', '--click', '.a'], fx, {
      ensureAppServer: async () => { ensures += 1; return { ok: true, baseUrl: 'http://127.0.0.1:8787', server: {}, timing: { slot_wait_ms: 0, server_ms: 0 } }; },
      runCapture: ({ request }) => {
        requests.push(request);
        writeFileSync(request.out, 'picture');
        return { ok: true, result: { ok: true, file: request.out, url: 'http://127.0.0.1:8787/app/', acted: request.actions, warnings: ['notice'] } };
      },
    });
    assert.equal(result.code, 0, result.stderr);
    assert.equal(ensures, 1);
    assert.deepEqual(requests.map((r) => [r.viewport, r.theme, r.out]), [
      ['desktop', 'light', join(fx.home, 'designs/filled-desktop-light.png')],
      ['desktop', 'dark', join(fx.home, 'designs/filled-desktop-dark.png')],
      ['iphone', 'light', join(fx.home, 'designs/filled-phone-light.png')],
      ['iphone', 'dark', join(fx.home, 'designs/filled-phone-dark.png')],
    ]);
    for (const request of requests) {
      assert.equal(request.shell, 'window');
      assert.deepEqual(request.actions, [{ kind: 'click', selector: '.a' }]);
      assert.ok(existsSync(request.out));
    }
    assert.deepEqual(result.stdout.trim().split('\n'), requests.map((r) => r.out));
    for (const rendering of ['desktop-light', 'desktop-dark', 'phone-light', 'phone-dark']) {
      assert.match(result.stderr, new RegExp(`${rendering}: mc: warning — notice`, 'u'));
    }
    assert.equal((result.stderr.match(/mc: timing —/gu) || []).length, 1);
    assert.match(result.stderr, /mc: timing — [^\n]+\n$/u);
  });

  it('stops on each diagnostic failure without opening or claiming the failed rendering', async () => {
    const cases = [
      { name: 'not-loaded', result: { ok: false, code: 'not-loaded', error: 'loading' }, diagnostic: /page did not load/u },
      { name: 'action', result: { failed: { step: 1, kind: 'click', selector: '.a', error: 'missing' } }, diagnostic: /failed.*missing/u },
      { name: 'eval', result: { evaluated: [{ error: 'bad evaluation' }] }, diagnostic: /threw: bad evaluation/u },
      { name: 'access', result: { access: { requires: 'admin', account: 'new', role: 'user', expected: 'denied', page: 'granted', status: 200, holds: false } }, diagnostic: /gate did not hold/u },
      { name: 'malformed', result: null },
    ];
    for (const test of cases) {
      const fx = fixture();
      const dir = join(fx.home, 'designs');
      const requests = [];
      const opened = [];
      const result = await shot(['dev', 'home', '--set', dir, '--state', 'filled', '--open', '--click', '.a'], fx, {
        runCapture: ({ request }) => {
          requests.push(request);
          writeFileSync(request.out, 'picture');
          if (requests.length === 3 && test.result === null) return { ok: true, result: null };
          return { ok: true, result: { ok: true, file: request.out, acted: request.actions, ...(requests.length === 3 ? test.result : {}) } };
        },
        platform: () => 'linux',
        spawn: (_command, args) => { opened.push(args[0]); return { on() {}, unref() {} }; },
      });
      assert.equal(result.code, 1, test.name);
      assert.deepEqual(requests.map((r) => r.out.split('/').at(-1)), ['filled-desktop-light.png', 'filled-desktop-dark.png', 'filled-phone-light.png'], test.name);
      assert.deepEqual(result.stdout.trim().split('\n'), requests.slice(0, 2).map((r) => r.out), test.name);
      assert.deepEqual(opened, requests.slice(0, 2).map((r) => r.out), test.name);
      assert.ok(requests.slice(0, 2).every((r) => existsSync(r.out)), test.name);
      if (test.name === 'not-loaded') assert.equal(existsSync(requests[2].out), false);
      assert.match(result.stderr, /mc: phone-light failed/u, test.name);
      if (test.diagnostic) assert.match(result.stderr, test.diagnostic, test.name);
    }
  });

  it('reports the ordered completed members and failure in partial JSON', async () => {
    const fx = fixture();
    const requests = [];
    const result = await shot(['dev', 'home', '--set', join(fx.home, 'designs'), '--state', 'filled', '--json'], fx, {
      runCapture: ({ request }) => {
        requests.push(request);
        return requests.length === 3
          ? { ok: true, result: { ok: false, code: 'not-loaded', error: 'loading' } }
          : { ok: true, result: { ok: true, file: request.out } };
      },
    });
    assert.equal(result.code, 1);
    const aggregate = JSON.parse(result.stdout);
    assert.equal(aggregate.ok, false);
    assert.equal(aggregate.failed, 'phone-light');
    assert.deepEqual(aggregate.files, requests.slice(0, 2).map((r) => r.out));
    assert.deepEqual(aggregate.results.map((r) => r.rendering), ['desktop-light', 'desktop-dark', 'phone-light']);
    assert.equal(aggregate.results[2].result.code, 'not-loaded');
    assert.ok(aggregate.timing);
    assert.doesNotMatch(result.stderr, /mc: timing/u);
  });

  it('refuses incompatible or incomplete sets before starting a server or making a directory', async () => {
    const fx = fixture();
    const dir = join(fx.home, 'never');
    const calls = [
      ['dev', 'home', '--set', dir, '--state', 'x', '--viewport', 'desktop'],
      ['dev', 'home', '--set', dir, '--state', 'x', '--theme', 'dark'],
      ['dev', 'home', '--set', dir, '--state', 'x', '--out', 'x.png'],
      ['dev', 'home', '--set', dir, '--state', 'x', '--keep'],
      ['dev', 'home', '--set', dir, '--state', 'x', '--compare'],
      ['dev', 'home', '--set', dir, '--state', 'x', '--list'],
      ['prod', 'home', '--set', dir, '--state', 'x'],
      ['dev', 'home', '--state', 'x'], ['dev', 'home', '--set', dir],
      ['dev', '--set', dir, '--state', 'x'],
      ...['', '../x', 'Upper'].map((state) => ['dev', 'home', '--set', dir, '--state', state]),
    ];
    for (const argv of calls) {
      const result = await shot(argv, fx, { ensureAppServer: async () => { throw new Error('unexpected server'); } });
      assert.equal(result.code, 2, argv.join(' '));
      assert.match(result.stderr, /mc shot dev <target> --set <dir> --state <name>/u);
      assert.equal(existsSync(dir), false);
    }
  });
});

describe('mc shot — the run', () => {
  it('dev signs in through /dev/login as the seeded account, and prints the path first', async () => {
    const fx = fixture();
    const result = await shot(['dev', 'home'], fx);
    assert.equal(result.code, 0, result.stderr);
    const [first, second] = result.stdout.split('\n');
    const side = sideOf(fx);
    assert.equal(first, side.request.out);
    assert.equal(second, 'http://127.0.0.1:8787/app/');
    assert.ok(existsSync(first));
    assert.match(first, /shots\/20260926-140309-\d{3}-[0-9a-f]{4}-dev-home-desktop\.png$/u);
    assert.deepEqual(side.request.sign_in, { kind: 'url', url: 'http://127.0.0.1:8787/dev/login?account=seeded&ready=1' });
    assert.equal(side.request.account, 'seeded');
    assert.equal(side.request.base_url, 'http://127.0.0.1:8787');
    assert.deepEqual(side.request.target, { name: 'home' });
    assert.match(result.stderr, /was already serving it/u, 'progress goes to stderr');
  });

  it('the timing line tells the slot wait and server start from the shot\'s own time, and --json carries it', async () => {
    // The clock moves only where a stub moves it: the start takes 419 s, 405 s of it a slot wait, and the capture 14 s.
    // Only differences of the clock are read, so no other read of it changes the numbers.
    const fx = fixture();
    let t = 0;
    let out = null;
    const capturing = (ms) => ({ request }) => {
      out = request.out;
      t += ms;
      return { ok: true, result: { ok: true, file: request.out, url: `${request.base_url}/app/` }, status: 0 };
    };
    const dev = {
      clock: () => t,
      ensureDevServer: async () => {
        t += 419_000;
        return { ok: true, server: { url: 'http://127.0.0.1:8787/', instance_id: 'srv-1' }, started: true, waited_ms: 405_000 };
      },
      runCapture: capturing(14_000),
    };

    const plain = await shot(['dev', 'home'], fx, dev);
    assert.equal(plain.code, 0, plain.stderr);
    assert.equal(plain.stdout.split('\n')[0], out, 'the path is still the first stdout line');
    assert.equal(plain.stdout.split('\n')[1], 'http://127.0.0.1:8787/app/');
    assert.deepEqual(
      plain.stderr.split('\n').filter((line) => line.startsWith('mc: timing')),
      ['mc: timing — slot wait 405 s, server start 14 s, shot 14 s'],
    );

    const json = await shot(['dev', 'home', '--json'], fx, dev);
    assert.equal(json.code, 0, json.stderr);
    assert.deepEqual(JSON.parse(json.stdout).timing, { slot_wait_s: 405, server_start_s: 14, shot_s: 14 });
    assert.ok(!json.stderr.includes('mc: timing'), json.stderr);

    const prod = await shot(['prod', 'home'], fx, { clock: () => t, runCapture: capturing(9_000) });
    assert.equal(prod.code, 0, prod.stderr);
    assert.deepEqual(prod.stderr.split('\n').filter((line) => line.startsWith('mc: timing')), ['mc: timing — shot 9 s']);
    assert.ok(!prod.stderr.includes('slot wait'), prod.stderr);
  });

  it('reports failed server timing for signed-in and public shots, including JSON', async () => {
    const fx = fixture({ shot: PUBLIC_SHOT_JSON });
    let t = 0;
    const deps = {
      clock: () => t,
      ensureDevServer: async () => {
        t += 12_000;
        return { ok: false, error: 'start failed: database\nprocess exited\nlog tail', waited_ms: 3_000 };
      },
    };
    for (const target of ['home', 'landing-sv']) {
      const plain = await shot(['dev', target], fx, deps);
      assert.equal(plain.code, 1);
      assert.equal(plain.stdout, '');
      assert.match(plain.stderr, /mc: start failed: database\nprocess exited\nlog tail\nmc: timing — slot wait 3 s, server start 9 s, shot 0 s \(server start failed\)\n$/u);
      const json = await shot(['dev', target, '--json'], fx, deps);
      assert.equal(json.code, 1);
      assert.deepEqual(JSON.parse(json.stdout), { ok: false, error: 'start failed: database\nprocess exited\nlog tail', timing: { slot_wait_s: 3, server_start_s: 9, shot_s: 0 } });
      assert.doesNotMatch(json.stderr, /mc: timing/u);
    }
  });

  it('reports a real retried start failure through both dev shot branches', async () => {
    const fx = fixture({ shot: PUBLIC_SHOT_JSON });
    writeFileSync(join(fx.worktree, '.mc', 'dev.json'), JSON.stringify({
      schema_version: 1, default_service: 'memoro-worker', services: {
        'memoro-worker': { default_profile: 'full', profiles: { full: { start: { argv: ['npm', 'run', 'dev'] } } } },
      },
    }));
    const logs = join(fx.worktree, '.wrangler', 'dev-server', 'logs');
    mkdirSync(logs, { recursive: true });
    for (const target of ['home', 'landing-sv']) {
      for (const json of [false, true]) {
        let t = 0;
        let spawned = 0;
        const result = await shot(['dev', target, ...(json ? ['--json'] : [])], fx, {
          ensureDevServer: undefined,
          root: join(fx.home, `registry-${target}-${json}`), tmpDir: fx.home,
          processCwd: () => null, freeMemory: () => null,
          clock: () => t, now: () => t, sleep: async (ms) => { t += ms; },
          admit: async () => { t += 3000; return { ok: true, waited_ms: 3000 }; },
          spawn: () => {
            spawned += 1;
            writeFileSync(join(logs, `dev-${target}-${json}-${spawned}.log`), `start failed: attempt ${spawned}\nstep ${spawned}\n`);
            return { pid: 4242, unref() {} };
          },
          pidAlive: () => false,
        });
        assert.equal(result.code, 1);
        assert.equal(spawned, 2);
        if (json) {
          const answer = JSON.parse(result.stdout);
          assert.match(answer.error, /^start failed: attempt 2\n.*exited before it registered[\s\S]*step 2$/u);
          assert.deepEqual(answer.timing, { slot_wait_s: 6, server_start_s: 7, shot_s: 0 });
          assert.doesNotMatch(result.stderr, /mc: timing/u);
        } else {
          assert.equal(result.stdout, '');
          assert.match(result.stderr, /mc: start failed: attempt 2\n.*exited before it registered[\s\S]*step 2\nmc: timing — slot wait 6 s, server start 7 s, shot 0 s \(server start failed\)\n$/u);
        }
        assert.equal((result.stderr.match(/starting once more/gu) || []).length, 1);
      }
    }
  });

  it('the four first-criterion forms each build their request', async () => {
    const fx = fixture();
    const forms = [
      [['dev', 'home'], { target: { name: 'home' }, shell: null, element: null }],
      [['dev', 'home', '--shell', 'base'], { target: { name: 'home' }, shell: 'base', element: null }],
      [['dev', 'notifications', '--shell', 'window'], { target: { name: 'notifications' }, shell: 'window', element: null }],
      [['dev', '/app/people', '--el', '.base-view__header'], { target: { path: '/app/people' }, shell: null, element: '.base-view__header' }],
    ];
    for (const [argv, want] of forms) {
      const result = await shot(argv, fx);
      assert.equal(result.code, 0, `${argv.join(' ')}: ${result.stderr}`);
      const { request } = sideOf(fx);
      for (const [k, v] of Object.entries(want)) assert.deepEqual(request[k], v, `${argv.join(' ')}: ${k}`);
      assert.equal(result.stdout.split('\n')[0], request.out);
    }
  });

  it('prod signs in with the test token, and it leaks nowhere', async () => {
    const fx = fixture();
    const result = await shot(['prod', 'home', '--viewport', 'iphone', '--json'], fx);
    assert.equal(result.code, 0, result.stderr);
    const side = sideOf(fx);
    assert.deepEqual(side.request.sign_in, { kind: 'url', url: `https://meetmemoro.app/demo/${TOKEN}` });
    assert.equal(side.request.viewport, 'iphone');
    assert.equal(side.mode, 0o600, 'the request file is mode 0600');
    assert.equal(existsSync(side.file), false, 'and gone afterwards');
    assert.ok(!JSON.stringify(side.argv).includes(TOKEN), 'not in argv');
    assert.ok(!JSON.stringify(side.env).includes(TOKEN), 'not in the environment');
    assert.ok(!side.file.includes(TOKEN), 'not in the file name');
    assert.ok(!result.stdout.includes(TOKEN) && !result.stderr.includes(TOKEN), 'not in mc\'s output');
    assert.ok(!result.stdout.includes('/demo/'), 'nor the demo URL');
    assert.equal(JSON.parse(result.stdout).file, side.request.out);
  });

  it('a token exported in the shell is not handed on in the script\'s environment', async () => {
    const fx = fixture();
    const { tokenFor } = await import('../../src/mc/test-environment.js');
    const result = await shot(['prod', 'home'], fx, { tokenFor, env: { TEST_SEEDED_TOKEN: TOKEN } });
    assert.equal(result.code, 0, result.stderr);
    const side = sideOf(fx);
    assert.equal(side.request.sign_in.url, `https://meetmemoro.app/demo/${TOKEN}`);
    assert.ok(!JSON.stringify(side.env).includes(TOKEN));
  });

  it('prod without a token says how to store one', async () => {
    const fx = fixture();
    const result = await shot(['prod', 'home'], fx, { tokenFor: async () => ({ name: 'TEST_SEEDED_TOKEN', token: null }) });
    assert.equal(result.code, 1);
    assert.equal(result.stderr, 'mc: no test-account token — printf %s <token> | mc test token --set\n');
  });

  it('--me signs in with the stored session, and it leaks nowhere', async () => {
    const fx = fixture();
    const result = await shot(['prod', 'home', '--me'], fx);
    assert.equal(result.code, 0, result.stderr);
    const side = sideOf(fx);
    assert.deepEqual(side.request.sign_in, { kind: 'session', cookie: COOKIE });
    assert.equal(side.request.account, 'me');
    assert.match(side.request.out, /-prod-me-home-desktop\.png$/u);
    assert.ok(!JSON.stringify(side.argv).includes(COOKIE));
    assert.ok(!JSON.stringify(side.env).includes(COOKIE));
    assert.ok(!result.stdout.includes(COOKIE) && !result.stderr.includes(COOKIE));
  });

  it('--me exchanges the shot token for a fresh script session on each shot', async () => {
    const fx = fixture();
    const exchanges = [];
    const reads = [];
    const deps = {
      env: { MEMORO_SHOT_TOKEN: SHOT_TOKEN },
      getSecret: async (name) => {
        reads.push(name);
        return name === 'MEMORO_SHOT_TOKEN' ? SHOT_TOKEN : COOKIE;
      },
      fetch: async (url, options) => {
        exchanges.push({ url, options });
        return Response.json({ ok: true }, {
          headers: { 'Set-Cookie': `memoro_session=s_shot-${exchanges.length}; Path=/; HttpOnly; Secure; Max-Age=3600` },
        });
      },
    };
    for (const n of [1, 2]) {
      const result = await shot(['prod', 'home', '--me', '--json'], fx, deps);
      assert.equal(result.code, 0, result.stderr);
      assert.equal(exchanges.length, n, 'each shot must exchange the token');
      const { url, options } = exchanges.at(-1);
      assert.equal(url, 'https://meetmemoro.app/api/auth/shot-session');
      assert.equal(options.method, 'POST');
      assert.equal(new Headers(options.headers).get('Authorization'), `Bearer ${SHOT_TOKEN}`);
      assert.equal(options.redirect, 'error');
      const side = sideOf(fx);
      assert.deepEqual(side.request.sign_in, { kind: 'session', cookie: `s_shot-${n}` });
      assert.ok(!JSON.stringify(side).includes(SHOT_TOKEN));
      for (const secret of [SHOT_TOKEN, `s_shot-${n}`]) {
        assert.ok(!result.stdout.includes(secret) && !result.stderr.includes(secret));
      }
    }
    assert.deepEqual(reads, ['MEMORO_SHOT_TOKEN', 'MEMORO_SHOT_TOKEN']);
  });

  it('--me with nothing stored says mc shot login prod', async () => {
    const fx = fixture();
    const result = await shot(['prod', 'home', '--me'], fx, { getSecret: async () => '' });
    assert.equal(result.code, 1);
    assert.equal(result.stderr, 'mc: you are not signed in for shots — mc shot login prod\n');
    assert.equal(existsSync(fx.side), false);
  });

  it('--me reports an unauthorized token or missing route without starting the script', async () => {
    for (const [status, message] of [
      [401, 'mc: your shot token is no longer accepted — mc shot login prod\n'],
      [404, SHOT_ROUTE_MISSING],
    ]) {
      const fx = fixture();
      const result = await shot(['prod', 'home', '--me'], fx, {
        getSecret: async (name) => name === 'MEMORO_SHOT_TOKEN' ? SHOT_TOKEN : status === 401 ? COOKIE : null,
        fetch: async () => new Response(SHOT_TOKEN, { status }),
      });
      assert.equal(result.code, 1);
      assert.equal(result.stdout, '');
      assert.equal(result.stderr, message);
      assert.equal(existsSync(fx.side), false);
    }
  });

  it('--me can still use the stored browser session if production lacks the exchange route', async () => {
    const fx = fixture();
    const result = await shot(['prod', 'home', '--me'], fx, {
      getSecret: async (name) => name === 'MEMORO_SHOT_TOKEN' ? SHOT_TOKEN : COOKIE,
      fetch: async () => new Response(null, { status: 404 }),
    });
    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual(sideOf(fx).request.sign_in, { kind: 'session', cookie: COOKIE });
  });

  it('not-signed-in for me points at the login', async () => {
    const fx = fixture();
    const result = await shot(['prod', 'home', '--me'], fx, { behaviour: 'not-signed-in' });
    assert.equal(result.code, 1);
    assert.match(result.stderr, /^mc: the session is not signed in at https:\/\/meetmemoro\.app\nmc shot login prod\nmc: timing — shot \d+ s\n$/u);
    assert.equal(result.stdout, '');
  });

  it('a script printing garbage, or nothing, is an error that quotes its exit code', async () => {
    const fx = fixture();
    const garbage = await shot(['dev', 'home'], fx, { behaviour: 'garbage' });
    assert.equal(garbage.code, 1);
    assert.match(garbage.stderr, /exited 3 and its last line is not a result/u);
    const silent = await shot(['dev', 'home'], fx, { behaviour: 'silent' });
    assert.equal(silent.code, 1);
    assert.match(silent.stderr, /exited 4 with no result line/u);
    assert.equal(existsSync(sideOf(fx).file), false);
  });

  it('warnings are said, --out is honoured, --open opens the file', async () => {
    const fx = fixture();
    const opened = [];
    const result = await shot(['dev', '/app/people', '--out', 'pics/a.png', '--open'], fx, {
      behaviour: 'warn',
      platform: () => 'darwin',
      spawn: (cmd, args, options) => { opened.push({ cmd, args, options }); return { unref() {} }; },
    });
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.stdout.split('\n')[0], join(fx.home, 'pics', 'a.png'));
    assert.match(result.stdout, /mc: warning — 2 elements match; the first was captured/u);
    assert.deepEqual(opened.map((o) => [o.cmd, o.args]), [['open', [join(fx.home, 'pics', 'a.png')]]]);
    assert.equal(opened[0].options.detached, true);
  });

  it('--click repeats in order into the request, and the path is printed once the script says it clicked', async () => {
    const fx = fixture();
    const result = await shot(['dev', 'home', '--click', '.tab', '--click', 'text=Save'], fx);
    assert.equal(result.code, 0, result.stderr);
    const { request } = sideOf(fx);
    assert.deepEqual(request.click, ['.tab', 'text=Save']);
    assert.equal(result.stdout.split('\n')[0], request.out);
  });

  it('an acted response answers click actions even without clicked', async () => {
    const fx = fixture();
    const result = await shot(['dev', 'home', '--click', '.tab'], fx, { behaviour: 'no-clicked' });
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.stdout.split('\n')[0], sideOf(fx).request.out);
  });

  it('without --click nothing is asked of the script, so a script that answers no clicks still captures', async () => {
    const fx = fixture();
    const result = await shot(['dev', 'home'], fx, { behaviour: 'no-clicked' });
    assert.equal(result.code, 0, result.stderr);
    assert.equal(sideOf(fx).request.click, null);
  });

  it('the acting flags reach the request in the order given, and a script that does not answer acted is refused', async () => {
    const fx = fixture();
    const result = await shot(['dev', 'home', '--click', '.tab', '--fill', 'input.name=Ada', '--context-click', '.chip', '--long-press', '.chip@800'], fx);
    assert.equal(result.code, 0, result.stderr);
    const { request } = sideOf(fx);
    assert.deepEqual(request.actions, [
      { kind: 'click', selector: '.tab' },
      { kind: 'fill', selector: 'input.name', text: 'Ada' },
      { kind: 'context-click', selector: '.chip' },
      { kind: 'long-press', selector: '.chip', ms: 800 },
    ]);
    assert.equal(request.click, null);
    assert.equal(result.stdout.split('\n')[0], request.out);
    const old = await shot(['dev', 'home', '--context-click', '.chip'], fx, { behaviour: 'no-acted' });
    assert.equal(old.code, 1);
    assert.match(old.stderr, /mc: the picture at .* has no action receipt/u);
    assert.equal(old.stdout, '');
    const bad = await shot(['dev', 'home', '--fill', 'input'], fx);
    assert.equal(bad.code, 2);
    assert.equal(bad.stderr, 'mc: --fill takes <css>=<text>\n');
  });
});

describe('mc shot — eval, upload, press, timeout, and what comes back', () => {
  const base = { baseUrl: 'http://127.0.0.1:8787', account: 'seeded', signIn: { kind: 'url', url: 'u' }, target: { name: 'home' }, viewport: 'desktop', out: '/o.png' };
  const captured = (result) => {
    const asked = [];
    return {
      asked,
      runCapture: ({ request }) => { asked.push(request); return { ok: true, result: { ok: true, file: '/tmp/x.png', url: 'http://127.0.0.1:8787/app/', warnings: [], ...result } }; },
    };
  };

  it('parseActions keeps argv order across the eight flags and --eval-file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mc-shot-acts-'));
    writeFileSync(join(dir, 'probe.js'), 'getComputedStyle(document.body).zIndex\n');
    writeFileSync(join(dir, 'rows.csv'), 'a,b\n');
    assert.deepEqual(parseActions([
      'dev', 'home', '--click', 'a', '--eval', '1 + 1', '--fill', 'b=hi', '--upload', 'input.csv=rows.csv',
      '--hover', '.row .actions', '--context-click', 'c', '--eval-file', 'probe.js', '--press', 'Meta+K',
      '--long-press', 'd@800',
    ], { cwd: dir }), {
      ok: true,
      actions: [
        { kind: 'click', selector: 'a' },
        { kind: 'eval', script: '1 + 1' },
        { kind: 'fill', selector: 'b', text: 'hi' },
        { kind: 'upload', selector: 'input.csv', file: join(dir, 'rows.csv') },
        { kind: 'hover', selector: '.row .actions' },
        { kind: 'context-click', selector: 'c' },
        { kind: 'eval', script: 'getComputedStyle(document.body).zIndex\n' },
        { kind: 'press', key: 'Meta+K' },
        { kind: 'long-press', selector: 'd', ms: 800 },
      ],
    });
    assert.deepEqual(parseActions(['--hover', '  ']), { ok: false, error: '--hover takes a selector' });
  });

  it('the command hands the new kinds to the script in argv order', async () => {
    const fx = fixture();
    writeFileSync(join(fx.home, 'rows.csv'), 'a,b\n');
    const result = await shot(['dev', 'home', '--upload', 'input.import=rows.csv', '--press', 'Enter', '--eval', 'location.href'], fx);
    assert.equal(result.code, 0, result.stderr);
    const { request } = sideOf(fx);
    assert.deepEqual(request.actions, [
      { kind: 'upload', selector: 'input.import', file: join(fx.home, 'rows.csv') },
      { kind: 'press', key: 'Enter' },
      { kind: 'eval', script: 'location.href' },
    ]);
    assert.equal(request.click, null);
  });

  it('parseActions refuses a missing upload file, a bad --upload and an unreadable --eval-file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mc-shot-acts-'));
    assert.deepEqual(parseActions(['--upload', 'input=nope.csv'], { cwd: dir }), { ok: false, error: `--upload: no file at ${join(dir, 'nope.csv')}` });
    assert.deepEqual(parseActions(['--upload', 'input'], { cwd: dir }), { ok: false, error: '--upload takes <css>=<file>' });
    assert.deepEqual(parseActions(['--upload', '=a.csv'], { cwd: dir }), { ok: false, error: '--upload takes <css>=<file>' });
    assert.match(parseActions(['--eval-file', 'gone.js'], { cwd: dir }).error, /^--eval-file: cannot read .*gone\.js/u);
  });

  it('--timeout is whole seconds 1 to 120, and the spawn timeout grows with it', async () => {
    assert.deepEqual(parseTimeout(null), { ok: true, timeoutMs: null });
    assert.deepEqual(parseTimeout('30'), { ok: true, timeoutMs: 30_000 });
    for (const bad of ['0', '121', '2.5', 'ten']) assert.deepEqual(parseTimeout(bad), { ok: false, error: '--timeout is whole seconds, 1 to 120' }, bad);
    const fx = fixture();
    for (const bad of ['0', '121', '2.5']) {
      const result = await shot(['dev', 'home', '--timeout', bad], fx);
      assert.equal(result.code, 2, bad);
      assert.equal(result.stderr, 'mc: --timeout is whole seconds, 1 to 120\n', bad);
    }
    assert.equal(existsSync(fx.side), false, 'no refusal ran the script');

    assert.equal(captureTimeoutMs({ timeout_ms: null, actions: null }), CAPTURE_TIMEOUT_MS);
    assert.equal(captureTimeoutMs({ timeout_ms: 30_000, actions: [{}, {}] }), 60_000 + 4 * 30_000 * 3);
    const spawned = [];
    const fake = (request) => runCapture({
      worktree: fx.worktree,
      declaration: { argv: ['node', 'x'] },
      request,
      deps: { spawnSync: (cmd, args, options) => { spawned.push(options.timeout); return { status: 0, stdout: '{"ok":true}\n' }; } },
    });
    fake(buildRequest(base));
    fake(buildRequest({ ...base, timeoutMs: 60_000, actions: [{ kind: 'press', key: 'Enter' }] }));
    assert.deepEqual(spawned, [CAPTURE_TIMEOUT_MS, 60_000 + 4 * 60_000 * 2]);

    const ran = await shot(['dev', 'home', '--timeout', '45'], fx);
    assert.equal(ran.code, 0, ran.stderr);
    assert.equal(sideOf(fx).request.timeout_ms, 45_000);
  });

  it('buildRequest writes timeout_ms after actions, and an eval action nulls click', () => {
    const request = buildRequest({ ...base, timeoutMs: 20_000, actions: [{ kind: 'click', selector: '.a' }, { kind: 'eval', script: '1' }] });
    assert.deepEqual(Object.keys(request).slice(-3), ['click', 'actions', 'timeout_ms']);
    assert.equal(request.timeout_ms, 20_000);
    assert.equal(request.click, null);
    for (const action of [{ kind: 'upload', selector: 'input', file: '/f' }, { kind: 'press', key: 'Enter' }]) {
      assert.equal(buildRequest({ ...base, actions: [action] }).click, null, action.kind);
    }
  });

  it('actionGap: a failed step is no gap, and an older script that answers no acted still is one', () => {
    const asked = { actions: [{ kind: 'eval', script: '1' }, { kind: 'press', key: 'Enter' }] };
    assert.match(actionGap(asked, { file: '/o.png' }), /has no action receipt/u);
    assert.equal(actionGap(asked, { file: '/o.png', acted: [{}], failed: { step: 2, kind: 'press', key: 'Enter', error: 'x' } }), null);
    assert.equal(actionGap({ actions: [{ kind: 'click', selector: '.a' }] }, { file: '/o.png', failed: { step: 1, kind: 'click', selector: '.a', error: 'x' } }), null);
  });

  it('prints error lines after the path with a count suffix, at most 20, and exits 0', async () => {
    const fx = fixture();
    const errors = [
      { kind: 'page', text: 'TypeError: a is undefined\n    at main.js:1' },
      { kind: 'console', text: 'x'.repeat(400), count: 3 },
      { kind: 'request', text: 'GET /api/x 500', count: 1 },
      ...Array.from({ length: 22 }, (_, i) => ({ kind: 'server', text: `log ${i}` })),
    ];
    const fake = captured({ errors });
    const result = await shot(['dev', 'home'], fx, fake);
    assert.equal(result.code, 0, result.stderr);
    const lines = result.stdout.trimEnd().split('\n');
    assert.equal(lines[0], '/tmp/x.png');
    assert.equal(lines[1], 'http://127.0.0.1:8787/app/');
    assert.equal(lines[2], 'error  page  TypeError: a is undefined at main.js:1');
    assert.equal(lines[3], `error  console  ${'x'.repeat(300)}… ×3`);
    assert.equal(lines[4], 'error  request  GET /api/x 500');
    assert.equal(lines.filter((line) => line.startsWith('error  ')).length, 21);
    assert.equal(lines.at(-1), 'error  … 5 more — --json has them all');
    const json = await shot(['dev', 'home', '--json'], fx, captured({ errors }));
    assert.equal(json.code, 0);
    assert.equal(JSON.parse(json.stdout).errors.length, 25);
  });

  it('prints eval lines, exits 1 when one threw, and cuts a long value at 4000', async () => {
    const fx = fixture();
    const long = 'y'.repeat(5000);
    const result = await shot(['dev', 'home', '--eval', '1', '--eval', '2', '--eval', '3'], fx, captured({
      acted: [{}, {}, {}],
      errors: [{ kind: 'dialog', text: 'alert: hi' }],
      evaluated: [{ value: { z: 10, chain: ['a', 'b'] } }, { error: 'ReferenceError: q is not defined' }, { value: long }],
      warnings: ['w'],
    }));
    assert.equal(result.code, 1, result.stderr);
    const lines = result.stdout.trimEnd().split('\n');
    assert.deepEqual(lines.slice(2, 5), ['error  dialog  alert: hi', 'eval 1  {"z":10,"chain":["a","b"]}', 'eval 2  threw: ReferenceError: q is not defined']);
    assert.equal(lines[5], `eval 3  ${JSON.stringify(long).slice(0, 4000)}… (5002 bytes; --json has it whole)`);
    assert.equal(lines[6], 'mc: warning — w');
  });

  it('warns about a returned function without mistaking ordinary eval values for it', async () => {
    const fx = fixture();
    const result = await shot([
      'dev', 'home', '--eval', '() => 1', '--eval', '"[function]"', '--eval', '({ $type: "function", label: "data" })',
    ], fx, captured({
      acted: [{}, {}, {}],
      evaluated: [{ value: { $type: 'function' } }, { value: '[function]' }, { value: { $type: 'function', label: 'data' } }],
    }));
    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual(result.stdout.trimEnd().split('\n').slice(2), [
      'eval 1  a function — it was returned, not called; write (async () => { … })() to run it',
      'eval 2  "[function]"',
      'eval 3  {"$type":"function","label":"data"}',
    ]);
  });

  it('a failed step prints the path first, then the failed line and what is here, and exits 1', async () => {
    const fx = fixture();
    const result = await shot(['dev', 'home', '--click', '.hero-card__actions', '--press', 'Escape'], fx, captured({
      acted: [{}],
      failed: { step: 1, kind: 'click', selector: '.hero-card__actions', error: 'not visible within 10 s', here: '.vault-setup__progress' },
    }));
    assert.equal(result.code, 1);
    assert.deepEqual(result.stdout.trimEnd().split('\n'), [
      '/tmp/x.png',
      'http://127.0.0.1:8787/app/',
      'failed  step 1 (click .hero-card__actions): not visible within 10 s',
      '  here: .vault-setup__progress',
    ]);
    const key = await shot(['dev', 'home', '--press', 'Escape'], fx, captured({ acted: [], failed: { step: 1, kind: 'press', key: 'Escape', error: 'no page' } }));
    assert.equal(key.code, 1);
    assert.match(key.stdout, /^failed {2}step 1 \(press Escape\): no page$/mu);
  });

  it('an ok: false result with errors prints them after mc: <error>', async () => {
    const fx = fixture();
    const result = await shot(['dev', 'home'], fx, {
      runCapture: () => ({ ok: true, result: { ok: false, code: 'crashed', error: 'the page crashed', errors: [{ kind: 'page', text: 'Out of memory', count: 2 }] } }),
    });
    assert.equal(result.code, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /mc: the page crashed\nerror  page  Out of memory ×2\nmc: timing — slot wait \d+ s, server start \d+ s, shot \d+ s\n$/u);
  });

  it('usage lists the new flags and the error paragraph', () => {
    for (const flag of ['--eval <js>', '--eval-file <path>', '--upload <css>=<file>', '--press <key>', '--hover <css>', '--timeout <s>', 'the eight act in the order', 'text= takes the first match']) {
      assert.ok(usage().includes(flag), flag);
    }
    assert.match(usage().replace(/\n/gu, ' '), /Every error the page, its requests, the dev server or a dialog raised during the shot prints as error lines after the path/u);
  });

  it('usage explains viewport and locale limits and shows how to call an eval function', () => {
    const help = usage().replace(/\s+/gu, ' ');
    assert.ok(help.includes('A kept browser keeps its starting viewport; next takes no --viewport, so start another with --keep.'));
    assert.ok(help.includes("A phone viewport is the page's size only; it has no on-screen keyboard."));
    assert.ok(help.includes(
      "Signed-in --locale sets the page's language; server-rendered text follows the account's language, which you set on the fixture account itself.",
    ));
    assert.ok(help.includes(
      "For example, '() => document.title' returns a function; '(() => document.title)()' calls it.",
    ));
  });
});

describe('mc shot login | logout prod', () => {
  function deviceLogin({ status = 'authorized', preflight = 401 } = {}) {
    const requests = [];
    const stored = {};
    const opened = [];
    const deps = {
      fetch: async (url, options) => {
        requests.push({ url, method: options.method, body: JSON.parse(options.body ?? 'null'), headers: new Headers(options.headers) });
        switch (new URL(url).pathname) {
          case '/api/auth/shot-session': return new Response(null, { status: preflight });
          case '/api/auth/device/init': return Response.json({
            user_code: 'KQ7M-3RTX', device_code: 'secret-device-code',
            verification_url: 'https://meetmemoro.app/auth/device',
            expires_in: 600, interval: 5,
          });
          case '/api/auth/device/poll': return Response.json({ status, token: SHOT_TOKEN, token_prefix: 'mem_shot…' });
          default: return new Response(null, { status: 500 });
        }
      },
      sleep: async () => {},
      openBrowserFn: async (url) => { opened.push(url); return true; },
      setSecret: async (key, value) => { stored[key] = value; },
    };
    return { deps, requests, stored, opened };
  }

  it('login prints a code and stores only the shot token without opening a browser', async () => {
    const fx = fixture();
    const { deps, opened, requests, stored } = deviceLogin();
    const result = await shot(['login', 'prod'], fx, deps);
    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual(requests.map(({ url, method, headers }) => [url, method, headers.get('Authorization')]), [
      ['https://meetmemoro.app/api/auth/shot-session', 'POST', null],
      ['https://meetmemoro.app/api/auth/device/init', 'POST', null],
      ['https://meetmemoro.app/api/auth/device/poll', 'POST', null],
    ]);
    assert.equal(requests[1].body.client, 'mc-shot');
    assert.deepEqual(requests[2].body, { device_code: 'secret-device-code' });
    assert.deepEqual(stored, { MEMORO_SHOT_TOKEN: SHOT_TOKEN });
    assert.deepEqual(opened, []);
    assert.equal(existsSync(fx.side), false);
    assert.equal(result.stderr,
      'Open https://meetmemoro.app/auth/device?code=KQ7M-3RTX on any device where you are signed in,\n'
      + 'check that it says mc shot and the code KQ7M-3RTX, and press Allow. Waiting (10 min)…\n');
    assert.equal(result.stdout, 'mc: your shot token is stored — mc shot prod <target> --me\n');
  });

  it('denial reports that nothing was stored', async () => {
    const { deps, stored } = deviceLogin({ status: 'denied' });
    const result = await shot(['login', 'prod'], fixture(), deps);
    assert.equal(result.code, 1);
    assert.ok(result.stderr.endsWith('mc: the sign-in was denied — nothing was stored\n'));
    assert.equal(result.stdout, '');
    assert.deepEqual(stored, {});
  });

  it('does not request a general device token from production before the shot route is deployed', async () => {
    const { deps, requests, stored } = deviceLogin({ preflight: 404 });
    const result = await shot(['login', 'prod'], fixture(), deps);
    assert.equal(result.code, 1);
    assert.equal(result.stderr, SHOT_ROUTE_MISSING);
    assert.deepEqual(requests.map(({ url }) => url), ['https://meetmemoro.app/api/auth/shot-session']);
    assert.deepEqual(stored, {});
  });

  it('--browser runs the script in login mode on a profile of its own, removes it, and stores the session without printing it', async () => {
    const fx = fixture();
    const stored = {};
    const result = await shot(['login', 'prod', '--browser'], fx, { setSecret: async (k, v) => { stored[k] = v; } });
    assert.equal(result.code, 0, result.stderr);
    const { request, profile_mode: profileMode } = sideOf(fx);
    assert.equal(request.mode, 'login');
    assert.equal(request.base_url, 'https://meetmemoro.app');
    // The script left a browser's files in the directory it was handed; it was private to this user.
    assert.equal(existsSync(request.profile_dir), false, 'the browser profile outlived the login');
    assert.equal(profileMode, 0o700);
    assert.equal(request.sign_in, undefined);
    assert.deepEqual(stored, { MEMORO_SHOT_SESSION: COOKIE });
    assert.equal(result.stdout, 'mc: your session is stored — mc shot prod <target> --me\n');
    assert.ok(!result.stderr.includes(COOKIE));
  });

  it('--browser removes the browser profile when the login fails too, and stores nothing', async () => {
    // How a capture ends without a session; each time a browser had filled the profile first.
    const endings = {
      refused: { status: 1, stdout: `${JSON.stringify({ ok: false, code: 'not-signed-in', error: 'the session is not signed in' })}\n` },
      'no result': { status: 4, stdout: '' },
      'timed out': { status: null, stdout: '', error: Object.assign(new Error('spawnSync node ETIMEDOUT'), { code: 'ETIMEDOUT' }) },
      'could not run': { status: null, stdout: '', error: Object.assign(new Error('spawnSync node ENOENT'), { code: 'ENOENT' }) },
      'ok without a session': { status: 0, stdout: `${JSON.stringify({ ok: true })}\n` },
    };
    const fx = fixture();
    for (const [ending, ran] of Object.entries(endings)) {
      const stored = {};
      let profile = null;
      const result = await shot(['login', 'prod', '--browser'], fx, {
        setSecret: async (k, v) => { stored[k] = v; },
        spawnSync: (command, args, options) => {
          profile = JSON.parse(readFileSync(options.env.MEMORO_SHOT_REQUEST, 'utf8')).profile_dir;
          mkdirSync(join(profile, 'Default'), { recursive: true });
          writeFileSync(join(profile, 'Default', 'Cookies'), 'a signed-in browser');
          return ran;
        },
      });
      assert.equal(result.code, 1, ending);
      assert.deepEqual(stored, {}, ending);
      assert.equal(existsSync(profile), false, `${ending}: the browser profile outlived the failed login`);
    }
  });

  it('--paste reads stdin, strips the cookie name, and refuses nothing', async () => {
    const fx = fixture();
    const stored = {};
    const ok = await shot(['login', 'prod', '--paste'], fx, {
      readStdin: async () => ` memoro_session=${COOKIE}\n`, setSecret: async (k, v) => { stored[k] = v; },
    });
    assert.equal(ok.code, 0);
    assert.deepEqual(stored, { MEMORO_SHOT_SESSION: COOKIE });
    assert.ok(!ok.stdout.includes(COOKIE));
    assert.equal(existsSync(fx.side), false, 'no browser for a paste');
    const empty = await shot(['login', 'prod', '--paste'], fx, { readStdin: async () => '  \n' });
    assert.equal(empty.code, 1);
    assert.match(empty.stderr, /nothing was pasted/u);
  });

  it('logout revokes the shot token before forgetting both local credentials', async () => {
    const fx = fixture();
    const actions = [];
    const result = await shot(['logout', 'prod'], fx, {
      getSecret: async (name) => name === 'MEMORO_SHOT_TOKEN' ? SHOT_TOKEN : COOKIE,
      fetch: async (url, options) => {
        actions.push([url, options.method, new Headers(options.headers).get('Authorization')]);
        return Response.json({ ok: true });
      },
      deleteSecret: async (name) => { actions.push(name); },
    });
    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual(actions, [
      ['https://meetmemoro.app/api/auth/shot-session/revoke', 'POST', `Bearer ${SHOT_TOKEN}`],
      'MEMORO_SHOT_TOKEN', 'MEMORO_SHOT_SESSION',
    ]);
    assert.ok(!result.stdout.includes(SHOT_TOKEN) && !result.stderr.includes(SHOT_TOKEN));
  });

  it('logout keeps the token for a retry if revocation fails', async () => {
    const deleted = [];
    const result = await shot(['logout', 'prod'], fixture(), {
      getSecret: async () => SHOT_TOKEN,
      fetch: async () => new Response(SHOT_TOKEN, { status: 503 }),
      deleteSecret: async (name) => { deleted.push(name); },
    });
    assert.equal(result.code, 1);
    assert.match(result.stderr, /could not revoke your shot token/u);
    assert.ok(!result.stderr.includes(SHOT_TOKEN));
    assert.deepEqual(deleted, []);
  });

  it('logout still forgets a legacy session without a shot token', async () => {
    const fx = fixture();
    const deleted = [];
    const result = await shot(['logout', 'prod'], fx, { deleteSecret: async (k) => { deleted.push(k); } });
    assert.equal(result.code, 0);
    assert.deepEqual(deleted, ['MEMORO_SHOT_TOKEN', 'MEMORO_SHOT_SESSION']);
  });
});

describe('mc shot — measuring a layout', () => {
  it('reads --safe-area and --scroll into what the script takes', () => {
    assert.deepEqual(parseSafeArea('47,0,34,0'), { ok: true, safeArea: { top: 47, right: 0, bottom: 34, left: 0 } });
    assert.deepEqual(parseSafeArea('0'), { ok: true, safeArea: { top: 0, right: 0, bottom: 0, left: 0 } });
    assert.deepEqual(parseSafeArea(null), { ok: true, safeArea: null });
    assert.equal(parseSafeArea('47,34').ok, false);
    assert.equal(parseSafeArea('-1').ok, false);
    assert.deepEqual(parseScroll('.window-view__content'), { ok: true, scroll: { selector: '.window-view__content', to: 'end' } });
    assert.deepEqual(parseScroll('[data-x="a"]@top'), { ok: true, scroll: { selector: '[data-x="a"]', to: 'top' } });
    assert.deepEqual(parseScroll('.x@350'), { ok: true, scroll: { selector: '.x', to: 350 } });
    assert.equal(parseScroll('.x@middle').ok, false);
    assert.deepEqual(parseScroll('@end'), { ok: true, scroll: { selector: null, to: 'end' } });
    assert.deepEqual(parseScroll('@top'), { ok: true, scroll: { selector: null, to: 'top' } });
    assert.deepEqual(parseScroll('@350'), { ok: true, scroll: { selector: null, to: 350 } });
    assert.equal(parseScroll('@middle').ok, false);
    assert.equal(parseScroll('').ok, false);
  });

  it('hands the measuring flags over, and prints the numbers on the line after the path', async () => {
    const fx = fixture();
    const result = await shot([
      'dev', '/app/assistant', '--viewport', 'iphone', '--safe-area', '47,0,34,0', '--wait-for', '.window-view--main-chat',
      '--scroll', '.window-view__content', '--measure', '.window-view__content, .assistant-summon',
    ], fx);
    assert.equal(result.code, 0, result.stderr);
    const { request } = sideOf(fx);
    assert.deepEqual(request.safe_area, { top: 47, right: 0, bottom: 34, left: 0 });
    assert.deepEqual(request.actions, [{ kind: 'wait-for', selector: '.window-view--main-chat' }]);
    assert.equal(request.wait_for, undefined, 'the wait is an action now, not the top-level field');
    assert.deepEqual(request.scroll, { selector: '.window-view__content', to: 'end' });
    assert.equal(request.measure, '.window-view__content, .assistant-summon');
    const lines = result.stdout.split('\n');
    assert.equal(lines[0], request.out, 'the path stays first, alone');
    const numbers = JSON.parse(lines[2]);
    assert.equal(numbers.measure[0].rect.bottom, 844);
    assert.deepEqual(numbers.safe_area, { top: 47, right: 0, bottom: 34, left: 0 });
  });

  it('signs in as the account asked for, reseeded for its onboarding', async () => {
    const fx = fixture();
    let result = await shot(['dev', 'home', '--account', 'new'], fx);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(sideOf(fx).request.sign_in.url, 'http://127.0.0.1:8787/dev/login?account=new&ready=1');
    assert.equal(sideOf(fx).request.account, 'new');
    result = await shot(['dev', 'home', '--onboarding'], fx);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(sideOf(fx).request.sign_in.url, 'http://127.0.0.1:8787/dev/login?account=seeded&reseed=1');
    assert.equal(sideOf(fx).request.onboarding, true);
  });

  it('refuses a measuring flag it cannot read, and the dev-only ones on prod', async () => {
    const fx = fixture();
    for (const [argv, said] of [
      [['dev', 'home', '--safe-area', '1,2'], /--safe-area is top,right,bottom,left/u],
      [['dev', 'home', '--scroll', '.x@middle'], /after @ comes end, top/u],
      [['dev', 'home', '--account', 'review'], /--account is one of seeded, new, not review/u],
      [['prod', 'home', '--account', 'new'], /are for dev/u],
      [['prod', 'home', '--onboarding'], /are for dev/u],
    ]) {
      const result = await shot(argv, fx);
      assert.equal(result.code, 2, argv.join(' '));
      assert.match(result.stderr, said, argv.join(' '));
    }
  });

  it('inside a memoro worktree, dev serves that worktree and says which tree it served', async () => {
    const fx = fixture();
    const result = await shot(['dev', 'home'], fx, {
      callerWorktree: () => fx.worktree,
      servedTree: (worktree) => ({ worktree, branch: 'fix-x', commit: 'abcdef1234', line: `${worktree} — fix-x @ abcdef1234` }),
    });
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stderr, /serving .*memoro — fix-x @ abcdef1234/u);
    const json = await shot(['dev', 'home', '--json'], fx, {
      callerWorktree: () => fx.worktree,
      servedTree: (worktree) => ({ worktree, branch: 'fix-x', commit: 'abcdef1234', line: 'x' }),
    });
    assert.equal(JSON.parse(json.stdout).served.branch, 'fix-x');
  });

  it('a server built with uncommitted changes says how many, so it is not read as its commit', () => {
    const git = (args) => ({ stdout: args[0] === 'branch' ? 'fix-x\n' : 'abcdef1234ffff\n' });
    const at = (dirty) => servedTree('/w', { url: 'http://127.0.0.1:8920', built_from: { commit: 'abcdef1234ffff', dirty } }, { git });
    assert.equal(at(['a.css', 'b.js']).line, '/w — fix-x @ abcdef1234 + 2 uncommitted files on http://127.0.0.1:8920');
    assert.equal(at(['a.css']).line, '/w — fix-x @ abcdef1234 + 1 uncommitted file on http://127.0.0.1:8920');
    assert.equal(at([]).line, '/w — fix-x @ abcdef1234 on http://127.0.0.1:8920');
    assert.equal(at([]).uncommitted, 0);
    // A manifest that does not list them says nothing either way.
    assert.equal(at(undefined).line, '/w — fix-x @ abcdef1234 on http://127.0.0.1:8920');
    assert.equal(at(undefined).uncommitted, null);
  });
});

describe('mc shot — the accounts table and a bare @end', () => {
  const ACCOUNTS = {
    default_account: 'seeded',
    accounts: {
      seeded: {
        summary: 'the managed seeded account',
        onboarding: { done: '/dev/login?account=seeded&ready=1&next=%2Fapp%2F', fresh: '/dev/login?account=seeded&reseed=1' },
      },
      new: {
        summary: 'an account that has never signed in',
        onboarding: { done: '/dev/login?account=new&ready=1', fresh: '/dev/login?account=new&reseed=1' },
      },
    },
  };
  const WITH_TABLE = {
    ...SHOT_JSON,
    ...ACCOUNTS,
    targets: [...SHOT_JSON.targets, { name: 'onboarding', path: '/app/', onboarding: 'fresh' }],
  };

  it('resolves the account and its onboarding state from the table', () => {
    assert.deepEqual(resolveAccount(ACCOUNTS), {
      ok: true, account: 'seeded', state: 'done', path: '/dev/login?account=seeded&ready=1&next=%2Fapp%2F',
    });
    assert.deepEqual(resolveAccount(ACCOUNTS, { account: 'new' }), { ok: true, account: 'new', state: 'done', path: '/dev/login?account=new&ready=1' });
    assert.deepEqual(resolveAccount({ ...ACCOUNTS, default_account: 'new' }), { ok: true, account: 'new', state: 'done', path: '/dev/login?account=new&ready=1' });
    assert.deepEqual(resolveAccount(ACCOUNTS, { onboarding: true }), { ok: true, account: 'seeded', state: 'fresh', path: '/dev/login?account=seeded&reseed=1' });
    assert.equal(resolveAccount(ACCOUNTS, { entry: { name: 'onboarding', onboarding: 'fresh' } }).path, '/dev/login?account=seeded&reseed=1');
    assert.equal(resolveAccount(ACCOUNTS, { entry: { onboarding: 'done' } }).state, 'done');
    assert.deepEqual(resolveAccount(ACCOUNTS, { account: 'review' }), { ok: false, error: '--account is one of seeded, new, not review' });
    const partial = { accounts: { seeded: { onboarding: { done: '/dev/login?account=seeded&ready=1' } } } };
    assert.deepEqual(resolveAccount(partial, { onboarding: true }), {
      ok: false, error: '.mc/shot.json: account seeded declares no onboarding state fresh',
    });
  });

  it('without a table, today\'s two sign-in paths', () => {
    assert.deepEqual(resolveAccount(SHOT_JSON), { ok: true, account: 'seeded', state: 'done', path: '/dev/login?account=seeded&ready=1' });
    assert.deepEqual(resolveAccount(SHOT_JSON, { account: 'new', onboarding: true }), {
      ok: true, account: 'new', state: 'fresh', path: '/dev/login?account=new&reseed=1',
    });
    assert.deepEqual(resolveAccount(SHOT_JSON, { account: 'review' }), { ok: false, error: '--account is one of seeded, new, not review' });
  });

  it('signs in through the table\'s paths, and a target that declares fresh', async () => {
    const fx = fixture({ shot: WITH_TABLE });
    let result = await shot(['dev', 'home'], fx);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(sideOf(fx).request.sign_in.url, 'http://127.0.0.1:8787/dev/login?account=seeded&ready=1&next=%2Fapp%2F');
    result = await shot(['dev', 'home', '--account', 'new'], fx);
    assert.equal(sideOf(fx).request.sign_in.url, 'http://127.0.0.1:8787/dev/login?account=new&ready=1');
    assert.equal(sideOf(fx).request.onboarding, false);
    result = await shot(['dev', 'onboarding', '--account', 'new', '--viewport', 'iphone'], fx);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(sideOf(fx).request.sign_in.url, 'http://127.0.0.1:8787/dev/login?account=new&reseed=1');
    assert.equal(sideOf(fx).request.onboarding, true);
    assert.equal(sideOf(fx).request.account, 'new');
    result = await shot(['dev', 'home', '--onboarding'], fx);
    assert.equal(sideOf(fx).request.sign_in.url, 'http://127.0.0.1:8787/dev/login?account=seeded&reseed=1');
  });

  it('refuses an account the table does not declare, before a server starts', async () => {
    const fx = fixture({ shot: WITH_TABLE });
    let started = false;
    const result = await shot(['dev', 'home', '--account', 'review'], fx, {
      ensureDevServer: async () => {
        started = true;
        return { ok: true, server: { url: 'http://127.0.0.1:8787/', instance_id: 'srv-1' }, started: false };
      },
    });
    assert.equal(result.code, 2);
    assert.equal(result.stderr, 'mc: --account is one of seeded, new, not review\n');
    assert.equal(started, false);
    assert.equal(existsSync(fx.side), false, 'no script ran');
  });

  it('--scroll @end passes a null selector: the declared scroller', async () => {
    const fx = fixture();
    const result = await shot(['dev', '/app/assistant', '--scroll', '@end', '--measure', '@layout'], fx);
    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual(sideOf(fx).request.scroll, { selector: null, to: 'end' });
    assert.equal(sideOf(fx).request.measure, '@layout');
  });
});

describe('mc shot — a gated target', () => {
  const access = (over = {}) => ({
    requires: 'admin', account: 'new', role: 'user', expected: 'denied', page: 'denied', status: 200,
    probe: { path: '/api/admin/stats', status: 403, expected: '401/403' }, holds: true, ...over,
  });

  it('says what a role requires: declared, or admin under /admin', () => {
    assert.equal(targetRequires({ path: '/app/', access: { requires: 'owner' } }), 'owner');
    assert.equal(targetRequires({ path: '/admin/security' }), 'admin');
    assert.equal(targetRequires(null, '/admin'), 'admin');
    assert.equal(targetRequires({ path: '/app/admin' }), null);
  });

  it('says the verdict in one line, and only a gate that did not hold fails', () => {
    assert.deepEqual(accessLine(access()), {
      failed: false,
      line: 'access: requires admin — new (user) denied, as its role expects; the server answered /api/admin/stats with 403',
    });
    assert.deepEqual(accessLine(access({ page: 'granted', holds: false })), {
      failed: true,
      line: 'the admin gate did not hold: new (user) should be denied, the page was granted 200; the server answered /api/admin/stats with 403',
    });
    const unheld = accessLine(access({ role: null, expected: null, holds: null, probe: null }));
    assert.equal(unheld.failed, false);
    assert.match(unheld.line, /new declares no role, so nothing was held to it/u);
    assert.equal(accessLine(null), null);
  });

  it('prints the verdict after the path, and exits 1 when the gate did not hold — the picture is still taken', async () => {
    const fx = fixture();
    const capture = (verdict) => ({
      runCapture: () => ({ ok: true, result: { ok: true, file: '/tmp/x.png', warnings: [], access: verdict } }),
    });
    const held = await shot(['dev', '/admin/security', '--account', 'new'], fx, capture(access()));
    assert.equal(held.code, 0, held.stderr);
    assert.deepEqual(held.stdout.split('\n').slice(0, 2), ['/tmp/x.png', accessLine(access()).line]);
    const broken = await shot(['dev', '/admin/security', '--account', 'new'], fx, capture(access({ page: 'granted', holds: false })));
    assert.equal(broken.code, 1);
    assert.equal(broken.stdout, '/tmp/x.png\n');
    assert.match(broken.stderr, /mc: the admin gate did not hold: new \(user\) should be denied, the page was granted/u);
    const json = await shot(['dev', '/admin/security', '--json'], fx, capture(access({ page: 'granted', holds: false })));
    assert.equal(json.code, 1);
    assert.equal(JSON.parse(json.stdout).access.holds, false);
  });
});

describe('mc shot — wait-for in order, the login timeout, and an app that is not ready', () => {
  it('--wait-for is an action in argv order with its selector, and an empty one is refused', () => {
    assert.deepEqual(parseActions(['--click', 'a', '--wait-for', 'b', '--eval', '1 + 2']), {
      ok: true,
      actions: [{ kind: 'click', selector: 'a' }, { kind: 'wait-for', selector: 'b' }, { kind: 'eval', script: '1 + 2' }],
    });
    assert.deepEqual(parseActions(['--wait-for', '  ']), { ok: false, error: '--wait-for takes a CSS selector' });
  });

  it('the command sends --wait-for as an action in order, not as the top-level wait_for', async () => {
    const fx = fixture();
    const result = await shot(['dev', 'home', '--click', '.tab', '--wait-for', '.panel', '--press', 'Escape'], fx);
    assert.equal(result.code, 0, result.stderr);
    const { request } = sideOf(fx);
    assert.deepEqual(request.actions, [
      { kind: 'click', selector: '.tab' },
      { kind: 'wait-for', selector: '.panel' },
      { kind: 'press', key: 'Escape' },
    ]);
    assert.equal(request.wait_for, undefined);
    assert.equal(request.click, null, 'a wait is not a click');
    assert.equal(result.stdout.split('\n')[0], request.out);
  });

  it('a script that predates the wait-for action is refused, naming it and saying to rebase onto main', async () => {
    const fx = fixture();
    const result = await shot(['dev', 'home', '--wait-for', '.panel'], fx, { behaviour: 'old-script' });
    assert.equal(result.code, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /mc: the capture script .*fake-shot\.mjs in .* predates wait-for; rebase onto main and try again\nmc: timing — slot wait \d+ s, server start \d+ s, shot \d+ s\n$/u);
  });

  it('a login gets LOGIN_TIMEOUT_MS above the script\'s five-minute window; an ordinary shot keeps 180 s', async () => {
    assert.ok(LOGIN_TIMEOUT_MS > 300_000);
    assert.equal(captureTimeoutMs({ mode: 'login' }), LOGIN_TIMEOUT_MS);
    assert.equal(captureTimeoutMs({ mode: 'capture', timeout_ms: null, actions: null }), 180_000);
    const fx = fixture();
    const spawned = [];
    const recording = (command, args, options) => {
      if (options.timeout) spawned.push(options.timeout);
      return realSpawnSync(command, args, options);
    };
    const stored = {};
    const login = await shot(['login', 'prod', '--browser'], fx, { spawnSync: recording, setSecret: async (k, v) => { stored[k] = v; } });
    assert.equal(login.code, 0, login.stderr);
    const ordinary = await shot(['dev', 'home'], fx, { spawnSync: recording });
    assert.equal(ordinary.code, 0, ordinary.stderr);
    assert.deepEqual(spawned, [LOGIN_TIMEOUT_MS, 180_000]);
  });

  it('an app that is not ready has its own line, and no login hint', async () => {
    const fx = fixture();
    const result = await shot(['prod', 'home', '--me'], fx, { behaviour: 'app-not-ready' });
    assert.equal(result.code, 1);
    const lines = result.stderr.trimEnd().split('\n');
    assert.equal(lines[0], 'mc: the app at https://meetmemoro.app did not show itself after 20.0 s; /api/boot answered 200');
    assert.equal(lines[1], 'error  boot  the session was not refused, so sign-in is not the problem; the app did not show — try again');
    assert.match(lines[2], /^mc: timing — shot \d+ s$/u, 'the timing line follows the answer, and a prod shot has no server part');
    assert.equal(lines.length, 3);
    assert.ok(!result.stderr.includes('mc shot login prod'));
  });

  it('errorLines names an app that is not ready, and a sign-in refusal gets no line of its own', () => {
    assert.deepEqual(errorLines({ ok: false, code: 'app-not-ready', error: 'x' }), [
      'error  boot  the session was not refused, so sign-in is not the problem; the app did not show — try again',
    ]);
    assert.deepEqual(errorLines({ ok: false, code: 'not-signed-in', error: 'x' }), []);
  });
});
