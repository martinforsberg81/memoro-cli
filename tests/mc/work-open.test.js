/**
 * Opening a piece of work with (and without) a chosen model.
 *
 * The parallel-operation guarantee is tested here, not asserted: without
 * `--model`, both launch paths build exactly the argv they built before the
 * flag existed. With it, the raw value reaches the tool — and a resumed
 * conversation is put back on the model its own transcript records, so a
 * restart lands where the conversation was.
 *
 * Fixtures use isolated native stores for both tools and bounded launch
 * evidence. Provider spawn is replaced; discovery and argv composition run
 * for real, including role/programme selection and fresh fallbacks.
 */
import assert from 'node:assert/strict';
import { appendFileSync, chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import { sessionArgs, toolArgs } from '../../src/adapters/claude-code.js';
import { conversationIdentityReader, launchIdentityMarker } from '../../src/mc/conversations.js';
import { setLogPath } from '../../src/mc/logger.js';
import { SESSION_IDENTITY_ENV } from '../../src/mc/session-role.js';
import { expandRoleIncludes, readCanonRole, sharedRoleText, textDigest } from '../../src/mc/roles.js';
import { applyRefusal, writeCapacity } from '../../src/mc/model-capacity.js';
import { runnerDir } from '../../src/mc/paths.js';
import { scrubProviderApiKeysFromEnv } from '../../src/mc/runtime-secrets.js';
import { openInWorkArea, startInBackground } from '../../src/mc/work-open.js';
import { markStopped, readStopMark } from '../../src/mc/work-stop-marker.js';
import { BACKGROUND_REFUSALS, entersPersistentSession, heldConversations, terminalEnvironment } from '../../src/mc/session-entrance.js';
import { readLaunchMarker } from '../../src/mc/launch-marker.js';
import { agyStore } from './_helpers/agy-store.js';

const CONVERSATION_ID = '3f9d2c81-0000-4000-8000-000000000001';

// Every claude launch carries these: no CLAUDE.md, no auto-memory, and the
// role's prompt-cache TTL — an hour unless the caller says otherwise.
const SETTINGS = [...toolArgs(), ...sessionArgs()];
// A claude launch from the desk `manager` is Remote Control named after its session, leading the argv.
// Every interactive Claude launch names its permission mode, never auto (mc-interactive-access.md).
const REMOTE = ['--remote-control', 'mc manager', '--permission-mode', 'acceptEdits'];
const QUOTED_IDENTITY = ['env', ...SESSION_IDENTITY_ENV.flatMap((key) => ['-u', key]), 'MC_ROLE=work'].map((arg) => `'${arg}'`).join(' ');
const QUOTED_SETTINGS = SETTINGS.map((arg) => `'${arg}'`).join(' ');

/** A work area plus a tool store, both throwaway. */
function fixture({ entries = null, role = null, programme = null } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'mc-work-open-'));
  const areaRoot = join(root, 'area');
  mkdirSync(areaRoot, { recursive: true });
  const claudeHome = join(root, 'claude-home');
  const codexHome = join(root, 'codex-home');
  mkdirSync(codexHome, { recursive: true });
  const logFile = join(root, 'mc.log');
  setLogPath(logFile);
  if (entries && role) appendFileSync(logFile, `${JSON.stringify({ event: 'work.open', launched_id: CONVERSATION_ID, tool: 'claude-code', cwd: areaRoot, role, programme, instructions: true, instruction_channel: 'append-system-prompt' })}\n`);
  if (entries) {
    const projectDir = join(claudeHome, 'projects', areaRoot.replace(/[/.]/gu, '-'));
    mkdirSync(projectDir, { recursive: true });
    writeFileSync(
      join(projectDir, `${CONVERSATION_ID}.jsonl`),
      `${entries.map((entry) => JSON.stringify({ cwd: areaRoot, ...entry })).join('\n')}\n`,
    );
  }
  return {
    areaRoot,
    worktree: { repo: null, path: areaRoot, is_git: false },
    // The ambient provider keys are the session's, not the fixture's: a gate
    // run under a gateway grant must build the same argv as one without.
    env: { ...scrubProviderApiKeysFromEnv(process.env), CLAUDE_CONFIG_DIR: claudeHome, CODEX_HOME: codexHome },
  };
}

function opening(overrides = {}) {
  const calls = [];
  const options = {
    // Every launch has an owner (session-owner.js); a desk is the plainest.
    verb: 'manager',
    tool: 'claude',
    spawn: (bin, args, spawnOptions) => { calls.push({ bin, args, spawnOptions }); return { status: 0 }; },
    ...overrides,
  };
  return { calls, options };
}

describe('openInWorkArea and --model', () => {
  // Retired with `mc plan` (2026-11-21): 'planning uses medium effort and its provider model, also on resume'
  // protected that an interactive plan session ran on its provider's plan model at medium effort.
  it('does not pass ambient provider API keys to an interactive session', async () => {
    const { areaRoot, worktree, env } = fixture();
    env.ANTHROPIC_API_KEY = 'ambient-anthropic-key';
    env.OPENAI_API_KEY = 'ambient-openai-key';
    const { calls, options } = opening();
    await openInWorkArea({ areaRoot, worktree, env, ...options });
    assert.equal(calls[0].spawnOptions.env.ANTHROPIC_API_KEY, undefined);
    assert.equal(calls[0].spawnOptions.env.OPENAI_API_KEY, undefined);
  });
  it('an API launch grants every model of its provider, so /model inside the session is not refused', async () => {
    const { areaRoot, worktree, env } = fixture();
    env.MC_WORK_ROOT = mkdtempSync(join(tmpdir(), 'mc-work-root-'));
    writeCapacity(applyRefusal({}, 'claude', new Date(Date.now() + 3_600_000).toISOString()), { root: runnerDir(env) });
    const { calls, options } = opening();
    await openInWorkArea({ areaRoot, worktree, env, model: 'fable', ...options });
    assert.equal(calls[0].bin, process.execPath);
    assert.match(calls[0].args[0], /billing-gateway-session\.js$/u);
    assert.deepEqual(calls[0].args.slice(1, 3), ['claude', '*']);
    assert.ok(calls[0].args.includes('fable'), 'the tool still starts on the chosen model');
  });
  // An ordinary area has no role, and a new conversation there is handed no
  // instructions at all — there is no Coding Profile in front any more.
  it('a new conversation gets the model and no instructions', async () => {
    const { areaRoot, worktree, env } = fixture();
    const { calls, options } = opening();
    const result = await openInWorkArea({ areaRoot, worktree, env, model: 'opus', ...options });
    assert.equal(result.ok, true);
    assert.deepEqual(calls[0].args, [...REMOTE, '--model', 'opus', ...SETTINGS]);
  });

  it('without the flag a new conversation launches with nothing', async () => {
    const { areaRoot, worktree, env } = fixture();
    const { calls, options } = opening();
    const result = await openInWorkArea({ areaRoot, worktree, env, ...options });
    assert.equal(result.ok, true);
    assert.deepEqual(calls[0].args, [...REMOTE, ...SETTINGS]);
  });

  it('resuming puts the conversation back on the model its transcript records', async () => {
    const { areaRoot, worktree, env } = fixture({
      entries: [
        { type: 'user', message: { content: 'first' } },
        { type: 'assistant', message: { model: 'claude-fable-5', content: [] } },
      ],
    });
    const { calls, options } = opening();
    const result = await openInWorkArea({ areaRoot, worktree, env, ...options });
    assert.equal(result.ok, true);
    assert.equal(result.resumed, true);
    assert.deepEqual(calls[0].args, [...REMOTE, '--resume', CONVERSATION_ID, '--model', 'claude-fable-5', ...SETTINGS]);
  });

  it('an explicit --model on resume outranks the transcript', async () => {
    const { areaRoot, worktree, env } = fixture({
      entries: [
        { type: 'assistant', message: { model: 'claude-fable-5', content: [] } },
      ],
    });
    const { calls, options } = opening();
    await openInWorkArea({
      areaRoot, worktree, env, pick: CONVERSATION_ID.slice(0, 8), model: 'opus', ...options,
    });
    assert.deepEqual(calls[0].args, [...REMOTE, '--resume', CONVERSATION_ID, '--model', 'opus', ...SETTINGS]);
  });

  it('a transcript that names no model resumes exactly as before', async () => {
    const { areaRoot, worktree, env } = fixture({
      entries: [
        { type: 'user', message: { content: 'first' } },
      ],
    });
    const { calls, options } = opening();
    const result = await openInWorkArea({ areaRoot, worktree, env, ...options });
    assert.equal(result.resumed, true);
    assert.deepEqual(calls[0].args, [...REMOTE, '--resume', CONVERSATION_ID, ...SETTINGS]);
  });

  // `prompt` is opening words and a resume is not an opening; `resumePrompt`
  // is the one thing a caller can say into a resumed conversation, as a reply.
  it('a resume ignores prompt and appends resumePrompt last', async () => {
    const { areaRoot, worktree, env } = fixture({
      entries: [{ type: 'user', message: { content: 'first' } }],
    });
    const { calls, options } = opening();
    await openInWorkArea({ areaRoot, worktree, env, ...options, prompt: 'INTRO', resumePrompt: 'TODAY' });
    assert.deepEqual(calls[0].args, [...REMOTE, '--resume', CONVERSATION_ID, ...SETTINGS, 'TODAY']);
  });
});

describe('openInWorkArea and the launch switches', () => {
  /** The `--settings` argument's `env`, parsed back out of an argv. */
  function settingsEnv(args) {
    const at = args.indexOf('--settings');
    assert.ok(at >= 0, 'expected --settings');
    return JSON.parse(args[at + 1]).env;
  }

  it('a new claude launch carries the switches and the role TTL before the prompt', async () => {
    const { areaRoot, worktree, env } = fixture();
    const { calls, options } = opening();
    await openInWorkArea({ areaRoot, worktree, env, overlay: 'OVERLAY', prompt: 'GO', cache: '5m', ...options });
    const { args } = calls[0];
    assert.deepEqual(settingsEnv(args), {
      CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1',
      CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
      CLAUDE_CODE_PROMPT_CACHE_TTL: '5m',
      CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL: '5m',
    });
    assert.equal(args[args.length - 1], 'GO');
  });

  it('a resumed claude launch carries them too, with the TTL defaulting to an hour', async () => {
    const { areaRoot, worktree, env } = fixture({ entries: [{ type: 'user', message: { content: 'first' } }] });
    const { calls, options } = opening();
    await openInWorkArea({ areaRoot, worktree, env, resumePrompt: 'TODAY', ...options });
    const { args } = calls[0];
    assert.deepEqual(args.slice(0, REMOTE.length), REMOTE);
    assert.equal(args[REMOTE.length], '--resume');
    const parsed = settingsEnv(args);
    assert.equal(parsed.CLAUDE_CODE_DISABLE_CLAUDE_MDS, '1');
    assert.equal(parsed.CLAUDE_CODE_DISABLE_AUTO_MEMORY, '1');
    assert.equal(parsed.CLAUDE_CODE_PROMPT_CACHE_TTL, '1h');
    assert.equal(args[args.length - 1], 'TODAY');
  });
});

describe('openInWorkArea in a role area', () => {
  it('every role gets native Agent, fresh and resumed, without mc-defined agents', async () => {
    for (const name of ['build-session:goal', 'review-session:goal', 'manager', 'martin', 'intake']) {
      const role = readCanonRole(name);
      assert.ok(role, name);
      for (const resumed of [false, true]) {
        const { areaRoot, worktree, env } = fixture({ role: name, entries: resumed ? [{ type: 'user', message: { content: 'first' } }] : null });
        const { calls, options } = opening();
        await openInWorkArea({ areaRoot, worktree, env, overlay: role.overlay, roleName: name, cache: role.cache, ...options });
        const { args } = calls[0];
        assert.deepEqual(args.slice(args.indexOf('--tools'), args.indexOf('--tools') + 3), [
          '--tools', 'Bash,Read,Edit,Write,Grep,Glob,Agent,WebSearch,WebFetch', '--strict-mcp-config',
        ], name);
        assert.equal(args.includes('--agents'), false, name);
        assert.equal(args.includes('--resume'), resumed, name);
      }
    }
  });

  // The shared text every role session is told, then the overlay that is
  // this role's. An area with no role gets neither (see above).
  it('the overlay rides behind the shared text and the role model is the default', async () => {
    const { areaRoot, worktree, env } = fixture();
    const { calls, options } = opening();
    const result = await openInWorkArea({
      areaRoot, worktree, env, overlay: 'OVERLAY', defaultModel: 'fable', ...options,
    });
    assert.equal(result.ok, true);
    assert.deepEqual(calls[0].args, [
      ...REMOTE, '--model', 'fable', '--append-system-prompt', `${expandRoleIncludes(sharedRoleText())}\n\n---\n\nOVERLAY`, ...SETTINGS,
    ]);
  });

  it('an explicit --model outranks the role default', async () => {
    const { areaRoot, worktree, env } = fixture();
    const { calls, options } = opening();
    await openInWorkArea({
      areaRoot, worktree, env, model: 'opus', overlay: 'OVERLAY', defaultModel: 'fable', ...options,
    });
    assert.equal(calls[0].args[calls[0].args.indexOf('--model') + 1], 'opus');
  });

  it('on resume the transcript model outranks the role default', async () => {
    const { areaRoot, worktree, env } = fixture({
      entries: [
        { type: 'assistant', message: { model: 'claude-fable-5', content: [] } },
      ],
    });
    const { calls, options } = opening();
    const result = await openInWorkArea({
      areaRoot, worktree, env, overlay: 'OVERLAY', defaultModel: 'opus', ...options,
    });
    assert.equal(result.resumed, true);
    assert.deepEqual(calls[0].args, [...REMOTE, '--resume', CONVERSATION_ID, '--model', 'claude-fable-5', ...SETTINGS]);
  });

  it('the role default never rides into a resume', async () => {
    // A resume lands where the conversation was: with no recorded model and
    // no flag, it stays unpinned rather than being quietly switched to the
    // role default.
    const { areaRoot, worktree, env } = fixture({
      entries: [
        { type: 'user', message: { content: 'first' } },
      ],
    });
    const { calls, options } = opening();
    await openInWorkArea({ areaRoot, worktree, env, defaultModel: 'fable', ...options });
    assert.deepEqual(calls[0].args, [...REMOTE, '--resume', CONVERSATION_ID, ...SETTINGS]);
  });

  it('the role default follows the role tool, not every tool in the area', async () => {
    // The role's model is written for its own tool; a claude launch in an
    // area whose role defaults belong to codex gets no model at all.
    const { areaRoot, worktree, env } = fixture();
    const { calls, options } = opening();
    await openInWorkArea({
      areaRoot, worktree, env, defaultModel: 'gpt-5.3-codex', defaultModelTool: 'codex', ...options,
    });
    assert.deepEqual(calls[0].args, [...REMOTE, ...SETTINGS]);
  });
});

// Every interactive Claude launch is Remote Control, whatever its billing; Codex has no such flag.
describe('openInWorkArea and Remote Control', () => {
  it('a claude launch on the API reserve carries the flag too, through the gateway', async () => {
    const { areaRoot, worktree, env } = fixture();
    env.MC_WORK_ROOT = mkdtempSync(join(tmpdir(), 'mc-work-root-'));
    writeCapacity(applyRefusal({}, 'claude', new Date(Date.now() + 3_600_000).toISOString()), { root: runnerDir(env) });
    const { calls, options } = opening();
    const result = await openInWorkArea({ areaRoot, worktree, env, ...options });
    assert.equal(result.ok, true);
    assert.match(calls[0].args[0], /billing-gateway-session\.js$/u);
    const at = calls[0].args.indexOf('--remote-control');
    assert.ok(at > 0);
    assert.equal(calls[0].args[at + 1], 'mc manager');
  });

  it('a new claude launch with an opening prompt keeps the prompt as the last argv member', async () => {
    const { areaRoot, worktree, env } = fixture();
    const { calls, options } = opening();
    await openInWorkArea({ areaRoot, worktree, env, ...options, prompt: 'GO' });
    assert.deepEqual(calls[0].args.slice(0, 2), ['--remote-control', 'mc manager']);
    assert.equal(calls[0].args.at(-1), 'GO');
  });

  it('a codex launch carries no Remote Control flag', async () => {
    const { areaRoot, worktree, env } = fixture();
    const { calls, options } = opening({ tool: 'codex' });
    const result = await openInWorkArea({ areaRoot, worktree, env, ...options });
    assert.equal(result.ok, true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].args.includes('--remote-control'), false);
  });

  // `--bg` is the invocation's choice and needs the persistent path: refused before any provider or holder starts.
  it('--bg on a Codex launch on the persistent path is refused before any provider starts', async () => {
    const { areaRoot, worktree, env } = fixture();
    const { calls, options } = opening({ tool: 'codex' });
    const result = await openInWorkArea({ areaRoot, worktree, env: { ...env, SSH_CONNECTION: 'x', MC_HEADLESS: '' },
      platform: 'linux', isInteractive: () => true, ...options, bg: true });
    assert.equal(result.ok, false);
    assert.equal(result.reason, BACKGROUND_REFUSALS.tool('codex'));
    assert.equal(calls.length, 0);
  });

  it('--bg off the persistent path is refused before anything starts, and names the terminal', async () => {
    const { areaRoot, worktree, env } = fixture();
    const { calls, options } = opening();
    const result = await openInWorkArea({ areaRoot, worktree, env: { ...env, SSH_CONNECTION: '', SSH_TTY: '' },
      platform: 'linux', isInteractive: () => true, ...options, bg: true });
    assert.equal(result.ok, false);
    assert.equal(result.reason, BACKGROUND_REFUSALS.terminal);
    assert.equal(calls.length, 0);
  });
});

/**
 * The register is the opener's only side effect, and it must be paired with
 * the call that blocks rather than with the call that returns: a tool that
 * throws on its way out would otherwise leave NOW claiming a session forever.
 */
describe('openInWorkArea and the foreground register', () => {
  function registering() {
    const events = [];
    const register = (item) => {
      events.push({ ...item, event: 'register' });
      return () => events.push({ event: 'release' });
    };
    return { events, register };
  }

  it('registers the verb, the area, the tool and the model, and releases when the tool is done', async () => {
    const { areaRoot, worktree, env } = fixture();
    const { events, register } = registering();
    const { options } = opening({ verb: 'martin' });
    await openInWorkArea({
      areaRoot, worktree, env, areaName: 'martin', model: 'opus', register, ...options,
    });
    assert.deepEqual(events, [
      { event: 'register', verb: 'martin', area: 'martin', programme: null, tool: 'claude', model: 'opus', env, role: null },
      { event: 'release' },
    ]);
  });

  /**
   * The whole of what a session can be asked afterwards: which role it was
   * given, out of which catalogue, and a digest of the text it was handed.
   * The launcher exits with its argv; without this nobody could tell a
   * session running today's `brief.md` from one running last week's — which
   * is exactly what happened to this project's own brief on 2026-09-06.
   */
  it('records the role, its catalogue, and a digest of the very text handed to the tool', async () => {
    const { areaRoot, worktree, env } = fixture();
    const { events, register } = registering();
    const { calls, options } = opening();
    await openInWorkArea({
      areaRoot, worktree, env, verb: 'manager', overlay: 'OVERLAY',
      roleName: 'manager', roleSource: 'canon', register, ...options,
    });
    const handed = calls[0].args[calls[0].args.indexOf('--append-system-prompt') + 1];
    assert.equal(handed, `${expandRoleIncludes(sharedRoleText())}\n\n---\n\nOVERLAY`);
    assert.deepEqual(events[0].role, {
      name: 'manager',
      source: 'canon',
      // The shared text and the overlay, joined as a launch
      // joins them — asserted against the string the tool actually got.
      digest: textDigest(handed),
      text_digest: textDigest('OVERLAY'),
    });
  });

  it('a compatible Claude resume records the instructions reapplied at launch', async () => {
    const { areaRoot, worktree, env } = fixture({
      role: 'worker', entries: [{ type: 'user', message: { content: 'first' } }],
    });
    const { events, register } = registering();
    const { options } = opening();
    const result = await openInWorkArea({
      areaRoot, worktree, env, overlay: 'OVERLAY',
      roleName: 'worker', roleSource: 'catalogue', register, ...options,
    });
    assert.equal(result.resumed, true);
    assert.deepEqual(events[0].role, {
      name: 'worker', source: 'catalogue', digest: textDigest(`${expandRoleIncludes(sharedRoleText())}\n\n---\n\nOVERLAY`), text_digest: textDigest('OVERLAY'),
    });
  });

  it('releases even when the tool throws on the way out', async () => {
    const { areaRoot, worktree, env } = fixture();
    const { events, register } = registering();
    const { options } = opening({ spawn: () => { throw new Error('no such binary'); } });
    await assert.rejects(openInWorkArea({
      areaRoot, worktree, env, verb: 'manager', register, ...options,
    }));
    assert.deepEqual(events.map((item) => item.event), ['register', 'release']);
  });

  // Every session belongs to a programme or a desk: a launch that names
  // neither is refused before anything is registered or spawned (goal mc/no-work).
  it('refuses a launch with no owner, and registers and spawns nothing', async () => {
    const { areaRoot, worktree, env } = fixture();
    const { events, register } = registering();
    for (const owner of [{ verb: null }, { verb: 'work', areaName: 'work/x' }, { verb: 'plan', areaName: 'mc-test' }, { verb: 'plan', areaName: 'programs/mc', programme: 'mc' }, { verb: 'project' }]) {
      const { calls, options } = opening(owner);
      const result = await openInWorkArea({ areaRoot, worktree, env, register, ...options });
      assert.equal(result.ok, false, JSON.stringify(owner));
      assert.equal(result.reason, 'no owner');
      assert.match(result.hint, /belongs to a programme .* or to the desk \(mc martin\)/u);
      assert.deepEqual(calls, []);
    }
    assert.deepEqual(events, []);
  });

  it('opens a project of a programme, and registers it with its programme', async () => {
    const { areaRoot, worktree, env } = fixture();
    const { events, register } = registering();
    const { options } = opening({ verb: 'project', programme: 'mc' });
    const result = await openInWorkArea({ areaRoot, worktree, env, areaName: 'step/ui', register, ...options });
    assert.equal(result.ok, true);
    assert.deepEqual([events[0].verb, events[0].area, events[0].programme], ['project', 'step/ui', 'mc']);
  });
});

describe('startInBackground and --model', () => {
  /** tmux, faked: no session exists, creation succeeds, everything recorded. */
  function tmux() {
    const calls = [];
    const run = (args) => {
      calls.push(args);
      if (args[0] === 'has-session') return { status: 1 };
      return { status: 0 };
    };
    return { calls, run };
  }

  function creation(calls) {
    const found = calls.find((args) => args[0] === 'new-session');
    assert.ok(found, 'expected a tmux new-session call');
    return found[found.length - 1];
  }

  it('removes ambient provider API keys from the tmux child command', () => {
    const { areaRoot, worktree, env } = fixture();
    env.ANTHROPIC_API_KEY = 'ambient-anthropic-key';
    env.OPENAI_API_KEY = 'ambient-openai-key';
    const { calls, run } = tmux();
    startInBackground({ name: 'x', areaRoot, worktree, env, run });
    const command = creation(calls);
    assert.match(command, /^'env' '-u' 'ANTHROPIC_API_KEY' '-u' 'OPENAI_API_KEY'.*'MC_ROLE=work' 'claude'/u);
    assert.doesNotMatch(command, /ambient-(?:anthropic|openai)-key/u);
  });

  it('passes a worker role without inheriting the caller goal, on a new launch and a resume', () => {
    const { areaRoot, worktree, env } = fixture();
    Object.assign(env, { MC_ROLE: 'goal', MC_GOAL: 'mc/g', MC_PROGRAMME: 'mc' });
    for (const conversation of [null, { id: CONVERSATION_ID }]) {
      const { calls, run } = tmux();
      startInBackground({ name: 'x', areaRoot, worktree, env, roleName: 'worker', conversation, run });
      assert.match(creation(calls), /'MC_ROLE=worker'/u);
      assert.doesNotMatch(creation(calls), /'MC_GOAL=|'MC_PROGRAMME=/u);
    }
  });

  it('the model survives the shell, quoting and all', () => {
    const { areaRoot, worktree, env } = fixture();
    const { calls, run } = tmux();
    const started = startInBackground({
      name: 'x', areaRoot, worktree, tool: 'claude', model: "o'pus model", task: 'fix it', env, run,
    });
    assert.equal(started.ok, true);
    // Single-quoted for the shell tmux runs the command through: an embedded
    // quote becomes '\'' and spaces stay inside one argument.
    assert.equal(creation(calls), `${QUOTED_IDENTITY} 'claude' '--permission-mode' 'acceptEdits' '--model' 'o'\\''pus model' ${QUOTED_SETTINGS} 'fix it'`);
  });

  it('the model rides in front of the instructions, both quoted', () => {
    const { areaRoot, worktree, env } = fixture();
    const { calls, run } = tmux();
    const started = startInBackground({
      name: 'x', areaRoot, worktree, tool: 'claude', model: 'opus', overlay: 'THE\nOVERLAY', env, run,
    });
    assert.equal(started.ok, true);
    const quoted = `${expandRoleIncludes(sharedRoleText())}\n\n---\n\nTHE\nOVERLAY`.replace(/'/gu, "'\\''");
    assert.equal(creation(calls), `${QUOTED_IDENTITY} 'claude' '--permission-mode' 'acceptEdits' '--model' 'opus' '--append-system-prompt' '${quoted}' ${QUOTED_SETTINGS}`);
  });

  it('without the flag only the session identity precedes the tool', () => {
    const { areaRoot, worktree, env } = fixture();
    const { calls, run } = tmux();
    const started = startInBackground({
      name: 'x', areaRoot, worktree, tool: 'claude', env, run,
    });
    assert.equal(started.ok, true);
    assert.equal(creation(calls), `${QUOTED_IDENTITY} 'claude' '--permission-mode' 'acceptEdits' ${QUOTED_SETTINGS}`);
  });

  it('opening the area again removes the mark mc work stop left (KP-09)', async () => {
    const { areaRoot, worktree, env } = fixture();
    markStopped(areaRoot, { by: 'pm' });
    const { run } = tmux();
    const started = startInBackground({
      name: 'x', areaRoot, worktree, tool: 'claude', env, run,
    });
    assert.equal(started.ok, true);
    assert.equal(readStopMark(areaRoot), null, 'the background start left the mark');

    markStopped(areaRoot, { by: 'pm' });
    const { options } = opening();
    await openInWorkArea({ areaRoot, worktree, env, ...options });
    assert.equal(readStopMark(areaRoot), null, 'the terminal open left the mark');
  });

  it('a new and a resumed tmux launch carry the role TTL', () => {
    const { areaRoot, worktree, env } = fixture();
    const fresh = tmux();
    startInBackground({ name: 'x', areaRoot, worktree, tool: 'claude', task: 'go', cache: '5m', env, run: fresh.run });
    assert.equal(creation(fresh.calls), `${QUOTED_IDENTITY} 'claude' '--permission-mode' 'acceptEdits' ${[...toolArgs(), ...sessionArgs({ cache: '5m' })].map((arg) => `'${arg}'`).join(' ')} 'go'`);
    assert.match(creation(fresh.calls), /"CLAUDE_CODE_PROMPT_CACHE_TTL":"5m"/u);
    assert.ok(creation(fresh.calls).includes("'--tools' 'Bash,Read,Edit,Write,Grep,Glob,Agent,WebSearch,WebFetch' '--strict-mcp-config'"));

    const resumed = tmux();
    startInBackground({
      name: 'x', areaRoot, worktree, tool: 'claude', task: 'go', env, run: resumed.run,
      conversation: { id: CONVERSATION_ID, model: null },
    });
    assert.equal(creation(resumed.calls), `${QUOTED_IDENTITY} 'claude' '--permission-mode' 'acceptEdits' '--resume' '${CONVERSATION_ID}' ${QUOTED_SETTINGS} 'go'`);
    assert.match(creation(resumed.calls), /"CLAUDE_CODE_PROMPT_CACHE_TTL":"1h"/u);
    assert.ok(creation(resumed.calls).includes("'--tools' 'Bash,Read,Edit,Write,Grep,Glob,Agent,WebSearch,WebFetch' '--strict-mcp-config'"));
  });

  it('the role default follows the role tool here too', () => {
    const { areaRoot, worktree, env } = fixture();
    const { calls, run } = tmux();
    const started = startInBackground({
      name: 'x', areaRoot, worktree, tool: 'claude', env, run,
      defaultModel: 'gpt-5.3-codex', defaultModelTool: 'codex',
    });
    assert.equal(started.ok, true);
    assert.equal(creation(calls), `${QUOTED_IDENTITY} 'claude' '--permission-mode' 'acceptEdits' ${QUOTED_SETTINGS}`);
  });
});


describe('foreground launch identity', () => {
  it('sets the role for manager and Martin, on a new conversation and a resume', async () => {
    for (const roleName of ['manager', 'martin']) {
      for (const resumed of [false, true]) {
        const { areaRoot, worktree, env } = fixture(resumed ? { role: roleName, programme: null, entries: [{ type: 'user', message: { role: 'user', content: 'Hi' } }] } : {});
        const { calls, options } = opening();
        Object.assign(env, { MC_ROLE: 'goal', MC_GOAL: 'wrong/g', MC_PROGRAMME: 'wrong', MC_STEP: 'wrong:0', MC_PROJECT: 'wrong' });
        await openInWorkArea({ areaRoot, worktree, env, ...options, roleName, verb: roleName, areaName: roleName === 'martin' ? 'martin' : undefined, programme: null });
        assert.equal(calls[0].args.includes('--resume'), resumed);
        const child = calls[0].spawnOptions.env;
        assert.equal(child.MC_ROLE, roleName);
        assert.equal(child.MC_PROGRAMME, undefined);
        assert.equal(child.MC_GOAL, undefined);
        assert.equal(child.MC_STEP, undefined);
        assert.equal(child.MC_PROJECT, undefined);
      }
    }
  });
});

/** Real discovery + launch composition; only the provider process is replaced. */
function authorityFixture(t, tool) {
  const root = mkdtempSync(join(tmpdir(), 'mc-resume-authority-'));
  const areaRoot = join(root, 'programs', 'mc');
  mkdirSync(areaRoot, { recursive: true });
  const logFile = join(root, 'mc.log');
  setLogPath(logFile);
  const env = {
    ...scrubProviderApiKeysFromEnv(process.env),
    MC_HOME: join(root, 'home'), MC_WORK_ROOT: root,
    CODEX_HOME: join(root, 'codex'), CLAUDE_CONFIG_DIR: join(root, 'claude'),
  };
  // Resolve the real adapter against an inert executable. It is never run:
  // openInWorkArea's spawn is the external boundary under test.
  const oldPath = process.env.PATH;
  const bin = join(root, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'codex'), '#!/bin/sh\nexit 99\n');
  chmodSync(join(bin, 'codex'), 0o700);
  process.env.PATH = `${bin}:${oldPath}`;
  t.after(() => { process.env.PATH = oldPath; setLogPath(null); rmSync(root, { recursive: true, force: true }); });
  let serial = 0;
  async function remember({ role = 'martin', programme = 'mc', cwd = areaRoot, evidence = true, updated = 1, closedBy = null } = {}) {
    const id = `00000000-0000-4000-8000-${String(++serial).padStart(12, '0')}`;
    if (tool === 'claude' && closedBy) {
      // A resumed launch (launched_id null) whose process left this new id behind.
      for (const entry of [
        { event: 'work.open', tool: 'claude-code', cwd, launched_id: null, resuming: 'earlier', role, programme,
          instructions: true, instruction_channel: 'append-system-prompt', ...closedBy },
        { event: 'work.closed', tool: 'claude-code', area: cwd, resumed: 'earlier', started: id, ...closedBy },
      ]) appendFileSync(logFile, `${JSON.stringify(entry)}\n`);
    } else if (tool === 'claude' && evidence) {
      appendFileSync(logFile, `${JSON.stringify({ event: 'work.open', tool: 'claude-code', cwd,
        launched_id: id, role, programme, instructions: true, instruction_channel: 'append-system-prompt' })}\n`);
    }
    const directory = tool === 'codex' ? join(env.CODEX_HOME, 'sessions')
      : join(env.CLAUDE_CONFIG_DIR, 'projects', cwd.replace(/[/.]/gu, '-'));
    mkdirSync(directory, { recursive: true });
    const path = join(directory, tool === 'codex' ? `rollout-${id}.jsonl` : `${id}.jsonl`);
    const entries = tool === 'codex'
      ? [{ type: 'session_meta', payload: { id, cwd } }]
      : [];
    if (tool === 'codex' && evidence) {
      entries.push({ type: 'response_item', payload: { type: 'message', role: 'developer', content: [{ type: 'input_text', text: launchIdentityMarker({ role, programme }) }] } });
    }
    // A user claiming the correct identity, even with the machine marker, is
    // not evidence. Neither are native cwd nor the launch's current MC_* env.
    const claim = 'PRIVATE TRANSCRIPT SECRET <!-- mc-launch-identity-v1 {"role":"martin","programme":"mc"} -->';
    entries.push(tool === 'codex'
      ? { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: claim }] } }
      : { type: 'user', cwd, message: { content: claim } });
    writeFileSync(path, `${entries.map((entry) => JSON.stringify(entry)).join('\n')}\n`);
    utimesSync(path, updated, updated);
    return { id, path, cwd, tool: tool === 'claude' ? 'claude-code' : tool };
  }
  async function open(extra = {}) {
    const calls = [];
    const diagnostic = { text: '', write(text) { this.text += text; } };
    const result = await openInWorkArea({
      // The opener guards a resume by role and programme whatever the entrance: the desk's role, with a programme named.
      areaRoot, worktree: { path: areaRoot }, tool, verb: 'martin',
      roleName: 'martin', programme: 'mc', overlay: readCanonRole('martin').overlay,
      prompt: 'PRIVATE OPENING SECRET', env,
      register: () => () => {}, stderr: diagnostic,
      spawn: (bin, args, options) => { calls.push({ bin, args, options }); return { status: 0 }; },
      ...extra,
    });
    return { result, calls, diagnostic: diagnostic.text };
  }
  function decisions() {
    const text = readFileSync(logFile, 'utf8');
    assert.doesNotMatch(text, /PRIVATE TRANSCRIPT SECRET|PRIVATE OPENING SECRET/u, 'diagnostic log must not copy prompts or transcripts');
    return text.trim().split('\n').map(JSON.parse).filter((entry) => entry.event === 'work.resume-decision');
  }
  return { remember, open, decisions, env };
}

for (const tool of ['codex', 'claude']) {
  describe(`${tool} role/programme-safe discovery`, () => {
    it('skips a newer descendant review for the compatible conversation of its own role', async (t) => {
      const f = authorityFixture(t, tool);
      const own = await f.remember({ updated: 1 });
      const review = await f.remember({ role: 'review-session:goal', cwd: join(f.env.MC_WORK_ROOT, 'programs/mc/goals/g/memoro-cli'), updated: 2 });
      const { result, calls, diagnostic } = await f.open({ model: 'requested-model' });
      assert.equal(result.conversation, own.id, 'must resume its own role\'s conversation, not the newer descendant review');
      assert.equal(result.resumed, true);
      assert.ok(calls[0].args.includes(own.id));
      assert.ok(!calls[0].args.includes(review.id));
      assert.ok(calls[0].args.includes('requested-model'));
      assert.match(diagnostic, /requested role=martin programme=mc; identified role=review-session:goal programme=mc/u);
      assert.deepEqual(f.decisions().slice(-2).map(({ decision, identified_role }) => [decision, identified_role]), [['exclude', 'review-session:goal'], ['resume', 'martin']]);
    });

    for (const reason of ['wrong programme', 'unknown provenance']) {
      it(`${reason} starts fresh with requested instructions and clean identity`, async (t) => {
        const f = authorityFixture(t, tool);
        const candidate = await f.remember(reason === 'wrong programme' ? { programme: 'other' } : { evidence: false });
        const { result, calls, diagnostic } = await f.open({ env: { ...f.env, MC_ROLE: 'martin', MC_PROGRAMME: 'mc', MC_GOAL: 'other/g', MC_STEP: 'other:0', MC_HEADLESS: '1' } });
        assert.equal(result.resumed, false);
        const { args, options } = calls[0];
        assert.ok(!args.includes(candidate.id));
        assert.ok(!args.includes('--resume') && !args.includes('resume'));
        assert.equal(options.env.MC_ROLE, 'martin');
        assert.equal(options.env.MC_PROGRAMME, 'mc');
        for (const key of ['MC_GOAL', 'MC_STEP', 'MC_HEADLESS']) assert.equal(options.env[key], undefined);
        const told = tool === 'claude' ? args[args.indexOf('--append-system-prompt') + 1]
          : JSON.parse(args.find((arg) => arg.startsWith('developer_instructions=')).slice('developer_instructions='.length));
        assert.match(told, /You are the desk: Martin's way into the whole project/u);
        assert.equal(args.at(-1), 'PRIVATE OPENING SECRET');
        assert.match(diagnostic, reason === 'wrong programme' ? /identified role=martin programme=other/u : /identified role=unknown programme=unknown/u);
        assert.match(diagnostic, /starting fresh/u);
        assert.deepEqual(f.decisions().slice(-2).map((entry) => entry.decision), ['exclude', 'fresh']);
      });
    }

    it('refuses explicit incompatible or unknown selection with a fresh-session route', async (t) => {
      const f = authorityFixture(t, tool);
      for (const authority of [{ role: 'build-session:goal' }, { programme: 'other' }, { evidence: false }]) {
        const candidate = await f.remember(authority);
        const { result, calls } = await f.open({ pick: candidate.id });
        assert.equal(result.ok, false);
        assert.match(result.reason, /cannot resume .*requested role=martin programme=mc; identified role=/u);
        assert.equal(result.hint, 'select new to start a fresh session');
        assert.deepEqual(calls, []);
        assert.equal(f.decisions().at(-1).decision, 'refuse');
      }
    });

    it('continues the same role/programme with aliases and reapplies native instructions', async (t) => {
      const f = authorityFixture(t, tool);
      // `brief` is the alias left: the manager's old name.
      const own = await f.remember({ role: 'brief' });
      const { result, calls, diagnostic } = await f.open({ verb: 'manager', roleName: 'manager', overlay: readCanonRole('manager').overlay, pick: own.id, tool: tool === 'claude' ? 'codex' : 'claude' });
      assert.equal(result.conversation, own.id);
      assert.equal(result.resumed, true);
      assert.equal(diagnostic, '');
      assert.ok(calls[0].args.includes(own.id));
      const told = tool === 'claude' ? calls[0].args[calls[0].args.indexOf('--append-system-prompt') + 1]
        : JSON.parse(calls[0].args.find((arg) => arg.startsWith('developer_instructions=')).slice('developer_instructions='.length));
      assert.match(told, /You are the headless manager for all mc programmes/u);
      assert.ok(!calls[0].args.includes('PRIVATE OPENING SECRET'), 'a compatible continuation gets no introductory user message');
      assert.equal(f.decisions().at(-1).identified_role, 'manager');
      assert.equal(conversationIdentityReader()(own).source, tool === 'claude' ? 'launch-log' : 'developer-instructions');
    });

    if (tool === 'claude') {
      it('a conversation a resumed launch left behind carries that launch identity, and only that run\'s', async (t) => {
        const f = authorityFixture(t, tool);
        const cleared = await f.remember({ closedBy: { run: 'run_a', pid: 11 } });
        const { result, calls } = await f.open({ pick: cleared.id });
        assert.equal(result.ok, true);
        assert.equal(result.conversation, cleared.id);
        assert.ok(calls[0].args.includes(cleared.id));
        assert.equal(f.decisions().at(-1).identified_role, 'martin');
        // Same run name from another process is not this launch.
        const stray = await f.remember({ closedBy: { run: 'run_b', pid: 12 }, programme: 'other' });
        appendFileSync(join(f.env.MC_WORK_ROOT, 'mc.log'), `${JSON.stringify({ event: 'work.closed', tool: 'claude-code', run: 'run_c', pid: 13, started: stray.id })}\n`);
        const { result: refused } = await f.open({ pick: stray.id });
        assert.equal(refused.ok, false);
        assert.match(refused.reason, /identified role=martin programme=other/u);
      });
    }

    it('--new ignores a compatible conversation and preserves requested tool/model', async (t) => {
      const f = authorityFixture(t, tool);
      const own = await f.remember();
      const { result, calls } = await f.open({ pick: 'new', model: 'chosen-model' });
      assert.equal(result.resumed, false);
      assert.equal(result.tool, tool === 'claude' ? 'claude-code' : 'codex');
      assert.ok(!calls[0].args.includes(own.id));
      assert.ok(calls[0].args.includes('chosen-model'));
      assert.equal(calls[0].args.at(-1), 'PRIVATE OPENING SECRET');
      assert.equal(f.decisions().at(-1).decision, 'fresh-requested');
    });
  });
}

it('resumes legacy Manager history while launching in the canonical manager directory', async () => {
  const { areaRoot: legacy, env } = fixture({ entries: [{ type: 'assistant', message: { model: 'claude-fable-5', content: [] } }] });
  const canonical = join(legacy, '..', 'manager');
  mkdirSync(canonical);
  const { calls, options } = opening();
  const result = await openInWorkArea({ areaRoot: canonical, conversationRoots: [canonical, legacy], worktree: { path: canonical, is_git: false }, env, ...options });
  assert.equal(result.ok, true);
  assert.ok(calls[0].args.includes('--resume'));
  assert.ok(calls[0].args.includes(CONVERSATION_ID));
  assert.equal(calls[0].spawnOptions.cwd, canonical);
});

// A persistent entrance replaces the opener's launch, not its provider composition.
describe('Linux SSH interactive continuity', () => {
  it('uses persistence only for Linux SSH interactive entrances', () => {
    const base = { platform: 'linux', env: { SSH_CONNECTION: 'x' }, isInteractive: () => true, verb: 'martin' };
    assert.equal(entersPersistentSession(base), true);
    for (const change of [{ platform: 'darwin' }, { env: {} }, { env: { SSH_CONNECTION: 'x', MC_HEADLESS: '1' } },
      { isInteractive: () => false }, { verb: 'project' }, { verb: 'plan' }]) {
      assert.equal(entersPersistentSession({ ...base, ...change }), false);
    }
    for (const verb of ['manager', 'brief', 'martin']) assert.equal(entersPersistentSession({ ...base, verb }), true);
    const fromDesk = { ...base, env: {}, isInteractive: () => false, fromDesk: true };
    assert.equal(entersPersistentSession(fromDesk), true, 'asked for by an open desk session');
    for (const change of [{ platform: 'darwin' }, { env: { MC_HEADLESS: '1' } }]) assert.equal(entersPersistentSession({ ...fromDesk, ...change }), false);
  });

  it('passes current nonsecret environment to what mc starts for a desk', () => {
    const env = { HOME: '/home/x', PATH: '/current/tools:/usr/bin:/bin', MC_HOME: '/home/x/mc', MC_WORK_ROOT: '/work', TERM: 'xterm-256color',
      MC_ROLE: 'build', MC_GOAL: 'other/work', TMUX: 'old', OPENAI_API_KEY: 'provider-secret', GH_TOKEN: 'github-secret',
      UNRELATED_SECRET: 'private', LC_ALL: 'C.UTF-8' };
    assert.deepEqual(terminalEnvironment(env), { HOME: '/home/x', PATH: '/current/tools:/usr/bin:/bin', MC_HOME: '/home/x/mc',
      MC_WORK_ROOT: '/work', TERM: 'xterm-256color', LC_ALL: 'C.UTF-8' });
  });

  it('the shared opener delegates eligible entrances of either provider before spawning one', async () => {
    const local = fixture();
    // A gate runs headless; the entrance under test is a person's.
    const sshEnv = { ...local.env, SSH_CONNECTION: 'test' };
    delete sshEnv.MC_HEADLESS;
    const entered = [];
    for (const tool of ['codex', 'claude']) {
      for (const verb of ['manager', 'martin']) {
        const result = await openInWorkArea({ ...local, verb, roleName: verb, areaName: verb, tool, env: sshEnv,
          platform: 'linux', isInteractive: () => true,
          background: settings => { entered.push([settings.launch.id, verb]); return { result: { ok: true, entered: settings.launch.id } }; },
          spawn: () => { throw new Error('the provider must stay inside its persistent session'); } });
        assert.equal(result.entered, tool === 'codex' ? 'codex' : 'claude-code');
      }
    }
    assert.deepEqual(entered, [['codex', 'manager'], ['codex', 'martin'], ['claude-code', 'manager'], ['claude-code', 'martin']]);
    const { options, calls: spawned } = opening();
    await openInWorkArea({ ...local, ...options, platform: 'darwin', env: sshEnv, isInteractive: () => true,
      background: () => { throw new Error('a Mac keeps its terminal launch'); } });
    assert.equal(spawned.length, 1);
  });
});

/**
 * agy runs in the terminal that starts it. Real discovery, real listing of an agy home built
 * here, real attribution at close; only the binary is replaced (never run: `spawn` is the
 * boundary) and the desk lock and register are injected so the order of their use is visible.
 */
describe('openInWorkArea with a terminal tool (agy)', () => {
  const MODEL = 'gemini-4-argon-high';
  const OLDER = '11111111-1111-4111-8111-111111111111';
  const OTHER = '33333333-3333-4333-8333-333333333333';
  let serial = 0;
  const uuid = () => `44444444-4444-4444-8444-${String(++serial).padStart(12, '0')}`;

  function agyFixture(t) {
    const root = mkdtempSync(join(tmpdir(), 'mc-agy-open-'));
    const areaRoot = join(root, 'programs', 'mc');
    mkdirSync(areaRoot, { recursive: true });
    const store = agyStore(join(root, 'home'));
    setLogPath(join(root, 'mc.log'));
    const bin = join(root, 'bin');
    mkdirSync(bin);
    writeFileSync(join(bin, 'agy'), '#!/bin/sh\nexit 99\n');
    chmodSync(join(bin, 'agy'), 0o700);
    const oldPath = process.env.PATH;
    process.env.PATH = `${bin}:${oldPath}`;
    t.after(() => { process.env.PATH = oldPath; setLogPath(null); rmSync(root, { recursive: true, force: true }); });
    const env = { ...scrubProviderApiKeysFromEnv(process.env), ...store.env, MC_HOME: join(root, 'mc'), MC_WORK_ROOT: root };
    const events = [];
    const calls = [];
    const open = (extra = {}) => openInWorkArea({
      areaRoot, worktree: { path: areaRoot }, tool: 'agy', verb: 'manager', areaName: 'desk', env,
      trust: () => ({ ok: true, changed: false }),
      // Like the real one, giving the lock back twice is the same as once.
      lock: async () => { events.push('lock'); let held = true; return async () => { if (held) events.push('unlock'); held = false; }; },
      register: (row) => { events.push(`register ${JSON.stringify({ conversation: row.conversation ?? null, launch: row.launch ?? null })}`); return () => events.push('release-row'); },
      records: () => [], alive: () => true,
      spawn: (binary, args, options) => { events.push('spawn'); calls.push({ binary, args, options }); return extra.during?.(args) ?? { status: 0 }; },
      ...extra,
    });
    const logged = () => readFileSync(join(root, 'mc.log'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
    return { root, areaRoot, store, env, events, calls, open, logged };
  }
  const markerIn = (args) => readLaunchMarker(args[args.indexOf('-i') + 1]);

  it('a fresh role launch is one -i argument: the marker, the role, the separator, the prompt; the model is the one asked for', async (t) => {
    const f = agyFixture(t);
    const result = await f.open({ verb: 'martin', roleName: 'martin', programme: 'mc', overlay: readCanonRole('martin').overlay, prompt: 'THE OPENING ASK', areaName: 'martin', model: MODEL });
    assert.equal(result.ok, true);
    const [{ binary, args }] = f.calls;
    assert.match(binary, /\/agy$/u);
    assert.deepEqual(args.slice(0, 3), ['--model', MODEL, '-i']);
    const body = args[3];
    const marker = markerIn(args);
    assert.deepEqual({ role: marker.role, programme: marker.programme }, { role: 'martin', programme: 'mc' });
    assert.ok(body.startsWith('<!-- mc-launch-v1 '), 'the marker leads');
    assert.ok(body.indexOf('--- TASK ---') > body.indexOf('-->'), 'the instructions sit between the marker and the separator');
    assert.ok(body.endsWith('THE OPENING ASK'), 'the prompt follows the separator');
    assert.equal(args.includes('--conversation'), false);
    const open = f.logged().find((entry) => entry.event === 'work.open');
    assert.equal(open.launched_id, marker.launch, 'the log names the same nonce the marker carries');
    assert.equal(open.instructions, true);
  });

  it('a resume names the conversation and the model its transcript recorded, and hands over no instructions', async (t) => {
    const f = agyFixture(t);
    f.store.addConversation({ id: OLDER, workspace: f.areaRoot, model: 'gemini-4-argon-low' });
    const result = await f.open({ pick: OLDER, overlay: 'ROLE TEXT', prompt: 'IGNORED ON RESUME' });
    assert.equal(result.ok, true);
    assert.equal(result.resumed, true);
    const { args } = f.calls[0];
    assert.deepEqual(args.slice(0, 4), ['--conversation', OLDER, '--model', 'gemini-4-argon-low']);
    assert.equal(args.includes('-i'), false);
    assert.equal(JSON.stringify(args).includes('ROLE TEXT'), false);
    assert.ok(f.events.some((event) => event === `register ${JSON.stringify({ conversation: OLDER, launch: null })}`), 'the row names the conversation it holds');
  });

  it('the launch is attributed by its marker through the real close path: the marked conversation, never another process\'s', async (t) => {
    const f = agyFixture(t);
    const make = (args, extra) => {
      const nonce = markerIn(args).launch;
      f.store.addConversation({ id: uuid(), workspace: f.areaRoot, content: f.store.opening({ launch: nonce, words: 'mine' }) });
      for (const other of extra) f.store.addConversation(other);
      return { status: 0 };
    };
    // Overlapping launches: another process's marked and unmarked conversations appear in the same window.
    const mine = await f.open({ prompt: 'ask', during: (args) => make(args, [
      { id: OTHER, workspace: f.areaRoot, content: f.store.opening({ launch: uuid(), words: 'theirs' }) },
      { id: uuid(), workspace: f.areaRoot, content: 'typed by hand, no marker' },
    ]) });
    assert.equal(mine.ok, true);
    const created = readdirSync(f.store.brain).sort();
    const marked = created.find((id) => readLaunchMarker(JSON.parse(readFileSync(f.store.transcriptPath(id), 'utf8').split('\n')[0]).content)?.launch === markerIn(f.calls[0].args).launch);
    assert.equal(mine.started, marked);
    assert.notEqual(mine.started, OTHER);
    assert.equal(mine.kept_nothing, false);
    const closed = f.logged().find((entry) => entry.event === 'work.closed');
    assert.equal(closed.started, marked);
  });

  it('a conversation without the launch\'s marker is never `started`, and a launch that left none is attributed to none', async (t) => {
    const f = agyFixture(t);
    const unmarked = await f.open({ prompt: 'ask', during: () => { f.store.addConversation({ id: uuid(), workspace: f.areaRoot, content: 'no marker here' }); return { status: 0 }; } });
    assert.equal(unmarked.started, null);
    assert.equal(unmarked.kept_nothing, true);
    assert.equal(unmarked.conversation, null);
    const none = await f.open({ prompt: 'ask' });
    assert.equal(none.started, null);
    assert.equal(f.logged().filter((entry) => entry.event === 'work.closed').every((entry) => entry.started === null), true);
  });

  it('a launch that quotes a marker in its text, not at the head, does not take the conversation either', async (t) => {
    const f = agyFixture(t);
    const result = await f.open({ prompt: 'ask', during: (args) => {
      const nonce = markerIn(args).launch;
      f.store.addConversation({ id: uuid(), workspace: f.areaRoot, content: `<USER_REQUEST>\nlook at this: ${f.store.opening({ launch: nonce })}` });
      return { status: 0 };
    } });
    assert.equal(result.started, null);
  });

  it('the desk lock is taken before anything is chosen, kept across the register row, and given back before the tool runs', async (t) => {
    const f = agyFixture(t);
    await f.open({ prompt: 'ask' });
    assert.deepEqual(f.events.map((event) => event.split(' ')[0]), ['lock', 'register', 'unlock', 'spawn', 'release-row']);
  });

  it('a desk lock that is refused stops the launch before a row or a process', async (t) => {
    const f = agyFixture(t);
    const result = await f.open({ prompt: 'ask', lock: async () => { throw new Error('another mc is choosing; try again in a moment'); } });
    assert.equal(result.ok, false);
    assert.match(result.reason, /another mc is choosing/u);
    assert.deepEqual(f.events, []);
    assert.equal(f.calls.length, 0);
  });

  it('a conversation a running session holds is refused with exit 2, by the conversation it resumed, by its nonce, and after a marker-less start', async (t) => {
    const f = agyFixture(t);
    const nonce = uuid();
    const NOW = Date.now();
    f.store.addConversation({ id: OLDER, workspace: f.areaRoot, content: f.store.opening({ launch: nonce }) });
    const rows = {
      resumed: [{ pid: 7, tool: 'agy', area: 'desk', conversation: OLDER }],
      marked: [{ pid: 7, tool: 'agy', area: 'desk', launch: nonce }],
      unmarked: [{ pid: 7, tool: 'agy', area: 'desk', started: new Date(NOW - 60_000).toISOString() }],
    };
    f.store.addConversation({ id: OTHER, workspace: f.areaRoot, content: 'typed by hand, no marker' });
    for (const [how, held] of Object.entries(rows)) {
      const target = how === 'unmarked' ? OTHER : OLDER;
      const refused = await f.open({ pick: target, records: () => held });
      assert.equal(refused.ok, false, how);
      assert.equal(refused.code, 2, how);
      assert.match(refused.reason, /held by a running Antigravity CLI session \(pid 7\); no second one was started/u, how);
    }
    assert.equal(f.calls.length, 0, 'nothing was started');
    assert.equal(f.events.filter((event) => event === 'unlock').length, 3, 'the lock was given back each time');
  });

  it('a row whose process is gone holds nothing, and the default pick passes over a held conversation', async (t) => {
    const f = agyFixture(t);
    f.store.addConversation({ id: OLDER, workspace: f.areaRoot, mtime: 1_000_000 });
    f.store.addConversation({ id: OTHER, workspace: f.areaRoot, mtime: 2_000_000 });
    const row = [{ pid: 7, tool: 'agy', area: 'desk', conversation: OTHER }];
    const dead = await f.open({ records: () => row, alive: () => false });
    assert.equal(dead.conversation, OTHER, 'the newest, its row is dead');
    const skipped = await f.open({ records: () => row, alive: () => true });
    assert.equal(skipped.conversation, OLDER, 'the newest is held, so the next one is taken');
  });

  it('the held set, by what a row says, for a row of another desk or tool or a conversation of another tool', () => {
    const items = [
      { tool: 'agy', id: 'a', nonce: 'n1', created_ms: 100 },
      { tool: 'agy', id: 'b', nonce: null, created_ms: 5_000 },
      { tool: 'agy', id: 'c', nonce: null, created_ms: 1_000 },
      { tool: 'codex', id: 'd', nonce: null, created_ms: 9_000 },
    ];
    const held = (rows) => Object.fromEntries(heldConversations({ env: {}, areaName: 'desk', items, records: () => rows, alive: () => true }));
    assert.deepEqual(held([{ pid: 1, tool: 'agy', area: 'desk', launch: 'n1', started: new Date(2_000).toISOString() }]), { a: 1 });
    assert.deepEqual(held([{ pid: 2, tool: 'agy', area: 'desk', started: new Date(2_000).toISOString() }]), { b: 2 }, 'unmarked and created after the start; the marked and the older one are not');
    assert.deepEqual(held([{ pid: 5, tool: 'agy', area: 'desk', launch: 'nX', started: new Date(2_000).toISOString() }]), { b: 5 }, 'until its launch nonce appears, the row holds unmarked conversations created after its start');
    assert.deepEqual(held([{ pid: 3, tool: 'agy', area: 'other', conversation: 'a' }]), {}, 'another desk');
    assert.deepEqual(held([{ pid: 4, tool: 'claude', area: 'desk', conversation: 'a' }]), {}, 'a tool that has no terminal driver');
  });

  it('--bg is refused before a launch is planned, with the tool-neutral text', async (t) => {
    const f = agyFixture(t);
    const result = await f.open({ env: { ...f.env, SSH_CONNECTION: 'x', MC_HEADLESS: '' }, platform: 'linux', isInteractive: () => true, bg: true });
    assert.equal(result.ok, false);
    assert.equal(result.reason, BACKGROUND_REFUSALS.tool('agy'));
    assert.match(result.reason, /has no client but the terminal/u);
    assert.equal(f.calls.length, 0);
  });

  it('a role launch resumes its own earlier conversation by the identity its launch log proves, and not an unmarked one', async (t) => {
    const f = agyFixture(t);
    const own = { verb: 'martin', roleName: 'martin', programme: 'mc', overlay: readCanonRole('martin').overlay, areaName: 'martin' };
    const first = await f.open({ ...own, prompt: 'ask', during: (args) => {
      f.store.addConversation({ id: OLDER, workspace: f.areaRoot, content: f.store.opening({ launch: markerIn(args).launch, role: 'martin', programme: 'mc' }) });
      return { status: 0 };
    } });
    assert.equal(first.started, OLDER);
    f.store.addConversation({ id: OTHER, workspace: f.areaRoot, content: 'typed by hand', mtime: Date.now() + 10_000 });
    const again = await f.open({ ...own, prompt: 'ask' });
    assert.equal(again.resumed, true);
    assert.equal(again.conversation, OLDER, 'identity comes from the launch log by the nonce, never from the conversation\'s own words');
    assert.deepEqual(f.calls.at(-1).args.slice(0, 2), ['--conversation', OLDER]);
  });
});
