/**
 * Codex CLI adapter.
 *
 * Nothing here writes `AGENTS.md`. Codex reads workspace-local ones and that
 * is between Codex and the project; mc used to manage the file and deliver
 * per-session state through it, then through the conversation's first
 * message, which is why so many transcripts open with mc's words rather than
 * the user's. A role's instructions reach a new conversation through
 * `-c instructions=…` at launch, which needs no file. See `../mc/portrait.js`.
 */

import { findCodexSessionById, findLatestCodexSession } from '../lib/codex.js';
import {
  chmod, lstat, mkdir, open, readFile, rename, rm, unlink,
} from 'node:fs/promises';
import { constants, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { basename, dirname, join } from 'node:path';
import { homedir } from 'node:os';
import {
  isManagedCodexLauncher,
  isManagedCodexShim,
  resolveWorkspaceRoot,
  resolveRealCodexBinary,
} from '../lib/codex.js';
import { stripAnsi } from '../lib/prompt.js';
import { writeProtectedFile, shredFile } from './_materialise.js';

const DEFAULT_LAUNCHER = join(homedir(), '.local', 'bin', 'codex-memoro');
const DEFAULT_SHIM = join(homedir(), '.local', 'bin', 'codex');
const MEMORO_HOOK_ID = 'memoro-cli';

export const ID = 'codex';
export const LABEL = 'Codex CLI';
// Headless exec, not app-server or an interactive PTY. No live stdin channel.
export const SESSION_TRANSPORT = Object.freeze({ events: 'jsonl', prompt: 'argument', live_control: false, current_context: 'unavailable' });
export const CONFIG_PATH = null;
export const POLICY_SUPPORT = Object.freeze({
  permissions: Object.freeze({
    profile: 'unsupported',
    workspace: 'supported',
    network: 'unsupported',
    approval: 'supported',
    secrets: 'unsupported',
  }),
});

export async function uninstallHooks({
  launcherPath = DEFAULT_LAUNCHER,
  shimPath = DEFAULT_SHIM,
  codexHome = CODEX_HOME_DIR(),
  configPath = codexHooksPath(codexHome),
} = {}) {
  const removed = [];
  const config = await readHooksConfig(configPath, { missing: null });
  if (config) {
    const hooks = config.hooks;
    if (!plainObject(hooks)) throw new Error('Codex hooks.json hooks must be an object');
    if (Array.isArray(hooks.SessionStart)) {
      const next = hooks.SessionStart.filter((entry) => !isMemoroCodexHook(entry));
      if (next.length !== hooks.SessionStart.length) {
        if (next.length) hooks.SessionStart = next;
        else delete hooks.SessionStart;
        await writeHooksConfig(configPath, config);
        removed.push(configPath);
      }
    } else if (hooks.SessionStart != null) {
      throw new Error('Codex hooks.json hooks.SessionStart must be an array');
    }
  }
  if (await removeManagedCodexScript(launcherPath, isManagedCodexLauncher)) {
    removed.push(launcherPath);
  }
  if (await removeManagedCodexScript(shimPath, (body) => isManagedCodexShim(body, launcherPath))) {
    removed.push(shimPath);
  }
  return { path: shimPath, removed };
}

function codexHooksPath(codexHome = CODEX_HOME_DIR()) {
  return join(codexHome, 'hooks.json');
}

async function readHooksConfig(path, { missing = {} } = {}) {
  try {
    const parsed = JSON.parse(await readFile(path, 'utf8'));
    if (!plainObject(parsed)) throw new Error('Codex hooks.json must contain an object');
    return parsed;
  } catch (error) {
    if (error?.code === 'ENOENT') return missing;
    if (error instanceof SyntaxError) throw new Error(`Codex hooks.json is invalid JSON: ${error.message}`);
    throw error;
  }
}

async function writeHooksConfig(path, config) {
  const directory = dirname(path);
  let directoryStat;
  try {
    directoryStat = await lstat(directory);
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
    await mkdir(directory, { recursive: true, mode: 0o700 });
    directoryStat = await lstat(directory);
  }
  if (!directoryStat.isDirectory() || directoryStat.isSymbolicLink()) {
    throw new Error('Codex hook directory is unsafe');
  }
  await chmod(directory, 0o700);
  try {
    const targetStat = await lstat(path);
    if (!targetStat.isFile() || targetStat.isSymbolicLink()) {
      throw new Error('Codex hooks.json is unsafe');
    }
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }

  const temporary = join(
    directory,
    `.${basename(path)}.${randomBytes(12).toString('hex')}.tmp`,
  );
  let handle = null;
  try {
    handle = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
    await handle.writeFile(`${JSON.stringify(config, null, 2)}\n`, 'utf8');
    await handle.sync();
    await handle.chmod(0o600);
    await handle.close();
    handle = null;
    await rename(temporary, path);
    const directoryHandle = await open(directory, constants.O_RDONLY);
    try { await directoryHandle.sync(); } finally { await directoryHandle.close(); }
  } finally {
    if (handle) await handle.close().catch(() => {});
    await unlink(temporary).catch(() => {});
  }
}

function isMemoroCodexHook(entry) {
  if (!plainObject(entry)) return false;
  if (entry._memoro === MEMORO_HOOK_ID) return true;
  return Array.isArray(entry.hooks) && entry.hooks.some((hook) => (
    typeof hook?.command === 'string'
      && /\bprovider-artifact\s+capture\s+--tool\s+codex\b/.test(hook.command)
  ));
}

function plainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

/**
 * Codex doesn't currently expose a bang-style slash-command surface
 * equivalent to Claude Code's `~/.claude/commands/`. Return an empty list
 * so the hook-install orchestrator can treat command install as best-effort
 * per adapter without special-casing.
 */
export async function installCommands() { return []; }
export async function uninstallCommands() { return []; }

export function detect() {
  return existsSync(join(homedir(), '.codex'));
}

// ─────────────────────────────────────────────────────────────
// Interactive launch contract
//
// Parity with claude-code's `launchSpec()`. The wrap-mode launcher spawns
// `bin` in the PTY; for codex we resolve the REAL codex binary (skipping
// the `~/.local/bin/codex` shim + `codex-memoro` launcher, unless the path is
// npm's official CLI) so we don't recurse through mc's own wrapper. When the real binary can't be found,
// `bin` is null — the launcher fails high with the install hint rather
// than spawning nothing (soft-degrade is NOT silent here, per §5).
//
// Native resume is represented by the `codex resume <session-id>` subcommand
// and is built by `resumeArgs()` below.
// ─────────────────────────────────────────────────────────────
export function launchSpec({ resolveBinary = resolveRealCodexBinary } = {}) {
  let bin = null;
  try { bin = resolveBinary(); } catch { bin = null; }
  const buildArgs = (
    argv = [],
    { startupMessage = null, executionAccess = null, effectivePolicy = null, gitCommonDir = null, writableDirectories = [], approval = null } = {},
  ) => {
    const base = [...argv];
    // mc owns its execution boundary; approval policy stays the user's unless
    // mc asks for `approval: 'never'` (the desk, mc-interactive-access.md).
    const never = approval === 'never';
    const policy = executionAccess === 'host' ? {
      ...effectivePolicy,
      permissions: { ...effectivePolicy?.permissions, workspace: 'full', ...(never ? { approval: 'never' } : {}) },
      explicit_permissions: [...new Set([...(effectivePolicy?.explicit_permissions || []), 'workspace', ...(never ? ['approval'] : [])])],
    } : effectivePolicy;
    const policyArgs = renderPolicy(policy).launchArgs;
    void startupMessage;
    const directories = [...new Set([gitCommonDir, ...writableDirectories].filter(Boolean))];
    const accessArgs = directories.flatMap(directory => ['--add-dir', directory]);
    // Resume options precede the session id; new-session options precede the prompt.
    return base[0] === 'resume'
      ? ['resume', ...policyArgs, ...accessArgs, ...base.slice(1)]
      : [...policyArgs, ...accessArgs, ...base];
  };
  return {
    bin,
    executionAccess: 'host',
    args: buildArgs,
    spawn: (argv = [], options = {}) => {
      const args = buildArgs(argv, options);
      if (!options?.codexDeviceAuthBeforeLaunch) {
        return { bin, args };
      }
      return {
        bin: '/bin/sh',
        args: [
          '-c',
          CODEX_DEVICE_AUTH_BOOTSTRAP,
          'mc-codex-device-auth',
          bin,
          ...args,
        ],
      };
    },
    heartbeatSource: 'codex',
    label: LABEL,
    installHint: 'Install Codex CLI from openai/codex (could not locate the codex binary)',
    startupMessageDelivery: 'deferred-pty',
    isUserMessagePromptReady: isCodexUserMessagePromptReady,
    submitEnterCount: 2,
    submitEnterDelayMs: 150,
  };
}

/**
 * Codex can show native policy dialogs before its composer. Broker-delivered
 * grounding and handoff messages must wait for the real composer instead of
 * becoming accidental answers to those dialogs. Managed Codex is pinned, so
 * its main-screen banner is a stable readiness marker for this boundary.
 * Comparing the latest relevant markers also pauses an already scheduled
 * delivery if hook review is redrawn before the idle timer fires.
 */
export function isCodexUserMessagePromptReady({ recentOutput = '' } = {}) {
  const output = stripAnsi(recentOutput);
  const composerIndex = output.lastIndexOf('OpenAI Codex');
  const hookReviewIndex = output.lastIndexOf('Hooks need review');
  return composerIndex >= 0 && composerIndex > hookReviewIndex;
}

const CODEX_DEVICE_AUTH_BOOTSTRAP = [
  'set -eu',
  'codex_bin=$1',
  'shift',
  'printf "%s\\n" "mc cloud: Codex needs ChatGPT authorization. Starting Codex device login."',
  'printf "%s\\n" "Complete the device login shown below; Codex will start automatically after approval."',
  '"$codex_bin" login --device-auth',
  'exec "$codex_bin" "$@"',
].join('\n');

export function resumeArgs({ sessionId, model = null } = {}) {
  if (!sessionId || typeof sessionId !== 'string') return null;
  // Options before the positional: `codex resume [OPTIONS] [SESSION_ID]`.
  return ['resume', ...modelArgs(model), sessionId];
}

// How long the prompt cache keeps a session's prefix: OpenAI's prompt cache
// keeps one minutes, not an hour, and codex has no TTL to choose — so the
// role's `cache` is ignored and the figure is OpenAI's whatever it says. The
// conservative figure only makes a cold resume more likely, never a wrong warm
// one (`recoveryFor`, run-plan.js).
export function cacheTtlMs() {
  return 5 * 60_000;
}

/**
 * What every session mc launches is handed beside its role text: no
 * AGENTS.md (codex-cli 0.151.0 reads `project_doc_max_bytes`; 0 loads none).
 * Native delegation is on even when the machine's config turns it off.
 * Codex has no cache TTL to choose and ignores `cache`.
 */
export function sessionArgs() {
  return ['-c', 'project_doc_max_bytes=0', '-c', 'features.multi_agent=true'];
}

/**
 * The model to run on, passed through as given. mc does not validate model
 * names — the tool is the authority on what exists, and its own error names
 * the mistake better than a stale list here could.
 */
export function modelArgs(model) {
  if (!model || typeof model !== 'string') return [];
  return ['-m', model];
}

/**
 * The reasoning effort, as codex's own config override: `-c
 * model_reasoning_effort=<level>`. The level is the plan's word, passed as
 * given; codex refuses a level it does not have. Nothing named, nothing passed,
 * so codex keeps its own default. Claude's `--effort` and `--advisor` are not
 * codex's and never come through here.
 */
export function effortArgs(effort) {
  if (!effort || typeof effort !== 'string') return [];
  return ['-c', `model_reasoning_effort=${effort}`];
}

export function renderPolicy(policy = null) {
  const permissions = policy?.permissions && typeof policy.permissions === 'object'
    ? policy.permissions
    : {};
  const explicit = Array.isArray(policy?.explicit_permissions)
    ? new Set(policy.explicit_permissions)
    : new Set();
  const launchArgs = [];
  const warnings = [];

  if (explicit.has('workspace')) {
    const rendered = codexSandboxForWorkspace(permissions.workspace);
    const sandbox = rendered?.sandbox || null;
    if (rendered?.warning) warnings.push(rendered.warning);
    if (sandbox) launchArgs.push('--sandbox', sandbox);
  }
  if (explicit.has('approval')) {
    const approval = codexApprovalForPolicy(permissions.approval);
    if (approval) launchArgs.push('--ask-for-approval', approval);
  }

  return {
    launchArgs,
    env: {},
    artefacts: [],
    support: POLICY_SUPPORT,
    warnings,
  };
}

function codexSandboxForWorkspace(workspace) {
  if (workspace === 'read-only') return { sandbox: 'read-only' };
  if (workspace === 'worktree') return { sandbox: 'workspace-write' };
  if (workspace === 'full') return { sandbox: 'danger-full-access' };
  return null;
}

function codexApprovalForPolicy(approval) {
  if (approval === 'untrusted') return 'untrusted';
  if (approval === 'on-request') return 'on-request';
  if (approval === 'never') return 'never';
  return null;
}

// ─────────────────────────────────────────────────────────────
// `mc auth status` adapter contract (§11a)
//
// Codex ships a `--version` flag but no documented headless auth probe;
// `codex /status` is interactive. So this is the shallow form of the
// contract — installed + version only, with a user-friendly hint
// pointing at the right next action. Deep auth probe is tracked in
// §11f for v2.
// ─────────────────────────────────────────────────────────────

export const TOOL_NAME = 'codex';
export const STATUS_TIMEOUT_MS = 500;

const CODEX_BIN = 'codex';

function defaultWhich(bin) {
  const r = spawnSync('which', [bin], { encoding: 'utf8' });
  if (r.status !== 0) return null;
  return (r.stdout || '').trim() || null;
}

function defaultVersionProbe(binPath, timeoutMs) {
  const r = spawnSync(binPath, ['--version'], { encoding: 'utf8', timeout: timeoutMs });
  if (r.status !== 0) return null;
  const out = (r.stdout || '').trim();
  const m = out.match(/\b(\d+\.\d+\.\d+)/);
  return m ? m[1] : (out || null);
}

export async function getStatus({
  binPath,
  timeoutMs = STATUS_TIMEOUT_MS,
  which = defaultWhich,
  versionProbe = defaultVersionProbe,
} = {}) {
  const resolvedPath = binPath || which(CODEX_BIN);
  if (!resolvedPath) {
    return {
      installed: false,
      version: null,
      authenticated: null,
      hint: 'Install Codex CLI from openai/codex, then run `codex /status` to verify auth',
      detailLines: [],
    };
  }
  const version = await Promise.resolve(versionProbe(resolvedPath, timeoutMs));
  return {
    installed: true,
    version,
    authenticated: null,
    hint: 'Run `codex /status` to verify auth, or open codex',
    detailLines: [`bin: ${resolvedPath}`],
  };
}

async function removeManagedCodexScript(path, predicate) {
  if (!existsSync(path)) return false;
  let body = '';
  try {
    body = await readFile(path, 'utf8');
  } catch {
    return false;
  }
  if (!predicate(body)) return false;
  await rm(path, { force: true });
  return true;
}

// ─────────────────────────────────────────────────────────────
// Legacy materialisation surface.
//
// Native Codex auth remains owned by Codex. mc never converts a stored secret
// into ~/.codex/auth.json or an environment variable.
// ─────────────────────────────────────────────────────────────

const CODEX_HOME_DIR = () => process.env.CODEX_HOME || join(homedir(), '.codex');

export function tokenLocations() {
  return [];
}

export async function materializeToken({ token, location, sessionId, deps = {} } = {}) {
  return { ok: false, reason: 'plaintext-materialisation-disabled' };
}

export async function shredToken({ location, sessionId, deps = {} } = {}) {
  if (!location || typeof location !== 'object') {
    return { ok: false, reason: 'location required' };
  }
  if (location.type !== 'file') {
    return { ok: true, removed: false, reason: location.type };
  }
  return shredFile(location.path, { deps });
}

/**
 * Transcript dialect: Codex rollout JSONL. Metadata arrives in dedicated
 * session_meta / turn_context records; messages and tool calls are
 * response_item payloads. Redaction stays central in src/lib/distill.js.
 */
export const TRANSCRIPT_DIALECT = Object.freeze({
  provider: 'openai',
  meta(entry) {
    if (entry.type === 'session_meta' && entry.payload) {
      const payload = entry.payload;
      return {
        sessionId: payload.id || null,
        cwd: payload.cwd || null,
        toolVersion: payload.cli_version || null,
        modelProvider: payload.model_provider || null,
        originator: payload.originator || null,
        clientSource: payload.source || null,
      };
    }
    if (entry.type === 'turn_context' && entry.payload) {
      return { modelName: entry.payload.model || null };
    }
    return null;
  },
  message(entry) {
    if (entry.type === 'response_item' && entry.payload?.type === 'message') {
      return { role: entry.payload.role || null, content: entry.payload.content };
    }
    return null;
  },
  toolCalls(entry) {
    if (entry.type === 'response_item' && entry.payload?.type === 'function_call') {
      return [{
        name: entry.payload.name || 'unknown',
        input: parseArgumentsJson(entry.payload.arguments),
      }];
    }
    return [];
  },
});

function parseArgumentsJson(raw) {
  if (!raw || typeof raw !== 'string') return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

/** Transcript discovery: where Codex keeps native rollout transcripts. */
export const TRANSCRIPT_DISCOVERY = Object.freeze({
  findLatest: (options) => findLatestCodexSession(options),
  findById: (options) => findCodexSessionById(options),
});

/**
 * Declarative artifact-ownership profile: where THIS tool keeps
 * session-owned artifacts on disk and how its transcript paths encode
 * the session id. All inspection, scanning, and deletion machinery stays
 * central in src/mc/tool-artifact-ownership.js — the profile only names
 * exact locations and shapes.
 */
export const ARTIFACT_OWNERSHIP = Object.freeze({
  homeEnv: 'CODEX_HOME',
  homeDir: '.codex',
  layout(providerRoot, { join }) {
    return {
      transcript_roots: [
        join(providerRoot, 'sessions'),
        join(providerRoot, 'archived_sessions'),
      ],
      generated_images_root: join(providerRoot, 'generated_images'),
      shell_snapshots_root: join(providerRoot, 'shell_snapshots'),
      negative_roots: [
        providerRoot,
        join(providerRoot, 'history.jsonl'),
        join(providerRoot, 'session_index.jsonl'),
        join(providerRoot, 'state_5.sqlite'),
        join(providerRoot, 'logs_2.sqlite'),
        join(providerRoot, 'goals_1.sqlite'),
        join(providerRoot, 'memories_1.sqlite'),
        join(providerRoot, 'memories'),
        join(providerRoot, 'config.toml'),
        join(providerRoot, 'auth.json'),
      ],
    };
  },
  sessionDirectories({ sessionId, roots, join }) {
    return [{
      kind: 'codex-generated-images',
      path: join(roots.generated_images_root, sessionId),
      root: roots.generated_images_root,
      providerRoot: roots.provider_root,
      expected: 'directory',
    }];
  },
  sessionFilePatterns({ sessionId, roots, escapeRegExp }) {
    return [{
      kind: 'codex-shell-snapshot',
      root: roots.shell_snapshots_root,
      pattern: new RegExp(`^${escapeRegExp(sessionId)}\\.[0-9]+\\.sh$`),
    }];
  },
  transcriptLayoutMatches({ sessionId, parts, transcriptRootName }) {
    const file = parts.at(-1);
    if (!file?.startsWith('rollout-') || !file.endsWith(`-${sessionId}.jsonl`)) return false;
    if (transcriptRootName === 'archived_sessions') return parts.length === 1;
    return parts.length === 4
      && /^\d{4}$/.test(parts[0])
      && /^\d{2}$/.test(parts[1])
      && /^\d{2}$/.test(parts[2]);
  },
  transcriptHeadSessionId(entry) {
    return entry?.type === 'session_meta' ? entry?.payload?.id || null : null;
  },
});

/* ------------------------------------------------------------------
 * Seam declarations. `src/mc/` asks the registry (`index.js`) for these and
 * never compares this tool's name. A declaration is a named export; a tool
 * that lacks one is refused by a seam that launches, bills, routes or acts.
 * ------------------------------------------------------------------ */

/** The command name this tool's process runs under. */
export const PROCESS_NAME = 'codex';

/**
 * The headless argument list from the pieces the runner computed from this
 * adapter's own switches. Headless planning/helper work starts in mc-owned
 * directories outside Git, so the working directory is allowed in fresh and
 * resumed runs and the sandbox policy is unchanged. `codex exec resume` takes
 * no `--sandbox` (codex-cli 0.151.0): the same setting goes through `-c`, and
 * the session id is the first positional. `autocompact` is the context size at
 * which Codex compacts (`model_auto_compact_token_limit`); with none Codex
 * keeps its model's own limit. `exec` obeys it (codex-cli 0.180.0, 2027-01-01).
 */
export function headlessArgs({ modelArgs: model, effortArgs: effort, session, instr, prompt, resume = null, autocompact = null }) {
  const compact = autocompact ? ['-c', `model_auto_compact_token_limit=${autocompact}`] : [];
  if (resume) return ['exec', 'resume', '--json', ...model, ...effort, '-c', 'sandbox_mode="danger-full-access"', ...compact, ...session, ...instr, '--skip-git-repo-check', resume, prompt];
  return ['exec', '--json', '--sandbox', 'danger-full-access', ...model, ...effort, ...compact, ...session, ...instr, '--skip-git-repo-check', prompt];
}

/** The mechanism `src/mc/run-plan.js` reads this tool's headless output with. */
export const OUTPUT_READER = 'codex-events';

/** Codex gets neither a check-in nor a stall guard: its stdin is not a pipe. */
export const WATCH = null;

/** The name billing state, plan windows and the API gateway know this tool by. */
export const BILLING_PROVIDER = 'codex';

/** Where this tool ranks when a provider priority is not `auto`: a lower rank is listed first. */
export const PROVIDER_PRIORITY_RANK = 0;

/** Intake and other catalog-routed turns run on a candidate the catalog lists for this tool; the name is what a refusal calls it. */
export const INTAKE_FROM_CATALOG = 'Codex';

/** A reading does not pass the checkout as an allowed directory. */
export const ALLOWED_DIR = null;

/** The mechanism that reads this tool's plan usage; `src/mc/run.js` holds the code for it. */
export const CAPACITY_READER = 'codex-rpc';

/** The plan windows a usage snapshot carries for this tool, in order. */
export const PLAN_WINDOWS = Object.freeze(['primary', 'secondary']);

/**
 * A login interruption refuses the plan: a revoked login (2026-11-22, a 401
 * `token_revoked`) fails every launch within seconds until someone logs in.
 */
export const LOGIN_REFUSES_PLAN = true;

/** A quota refusal is the plan's: every model of the provider is refused with it. */
export const QUOTA_SCOPE = 'plan';

/** No plan refusal or stream window is recorded for this tool. */
export const PLAN_STATE = null;

/**
 * The standing rule for choosing a model of this tool (`model-choice.js`): an
 * unknown capacity reading never bootstraps a choice, and candidates are
 * judged per model.
 */
export const MODEL_CHOICE = Object.freeze({ bootstrapsOnUnknown: false, perModel: true });

/**
 * The API-credit route: where the gateway forwards, how it authenticates, and
 * the settings the tool is started with so it talks to the gateway. Codex with
 * websockets upgrades on its HTTP path and then sends only what is new since
 * the previous response on the open connection. No key or grant is held here.
 */
export const API_ROUTE = Object.freeze({
  upstream: 'https://api.openai.com',
  auth: Object.freeze({ header: 'authorization', scheme: 'Bearer' }),
  routes: Object.freeze([
    Object.freeze({ path: '/v1/responses', methods: Object.freeze(['POST']) }),
    Object.freeze({ path: '/v1/responses/compact', methods: Object.freeze(['POST']) }),
    Object.freeze({ path: '/v1/models', methods: Object.freeze(['GET']) }),
  ]),
  websocket: Object.freeze({ path: '/v1/responses', upstream: 'wss://api.openai.com/v1/responses', forwardHeaders: Object.freeze(['openai-beta']) }),
  modelAliases: null,
  creditsByMode: false,
  toolConfig({ base, grant, args, env }) {
    return {
      args: [
        '-c', 'model_provider="mc_api"',
        '-c', 'model_providers.mc_api.name="MC API gateway"',
        '-c', `model_providers.mc_api.base_url="${base}/codex/v1"`,
        '-c', 'model_providers.mc_api.env_key="MC_GATEWAY_GRANT"',
        '-c', 'model_providers.mc_api.wire_api="responses"',
        '-c', 'model_providers.mc_api.requires_openai_auth=false',
        '-c', 'model_providers.mc_api.supports_websockets=true',
        ...args,
      ],
      env: { ...env, MC_GATEWAY_GRANT: grant },
    };
  },
});

/**
 * How an interactive launch hands the role's instructions over: the
 * channel's name, its arguments, whether a resume supplies them again, the
 * channel a guarded launch uses instead (ordinary resume text cannot replace
 * historical developer authority), and whether a guarded fresh launch names
 * its own session id.
 */
export const INSTRUCTIONS = Object.freeze({
  channel: 'instructions',
  args: (markdown) => ['-c', `instructions=${JSON.stringify(markdown)}`],
  onResume: false,
  guarded: Object.freeze({
    channel: 'developer_instructions',
    args: (markdown) => ['-c', `developer_instructions=${JSON.stringify(markdown)}`],
    marker: true,
  }),
  freshSessionId: false,
});

/** A resume's session switches go before its session id (`codex resume [OPTIONS] [SESSION_ID]`). */
export const RESUME_ID_LAST = true;

/** A session has no client but the terminal: nothing could be left running in the background. */
export const BACKGROUND = false;

/** No Remote Control. */
export const REMOTE_CONTROL = false;

/** No folder is trusted before the tool opens in it. */
export const FOLDER_TRUST = null;

/** The mechanism that keeps a persistent session; `src/mc/work-open.js` and `commands/session.js` hold the code. */
export const PERSISTENT_DRIVER = 'codex-session';

/**
 * What a server session of this tool is on the wire: a socket the client
 * forwards and a local client (`bin`) it runs against it.
 */
export const SERVER_SESSION = Object.freeze({ mechanism: 'socket', name: 'Codex', bin: 'codex' });

/**
 * How a conversation's launching role is proven (reading seam; `src/mc/conversations.js` holds the code by
 * these names): from the developer instructions the rollout records.
 */
export const IDENTITY_READER = 'developer-instructions';

/** Context usage is not read from a rollout. */
export const CONTEXT_READER = null;

/** How a transcript's last model is read: the model of the last turn context. */
export const MODEL_READER = 'turn-context';

/** How a conversation is removed: the tool's own verb, because it holds an index a deleted file would leave lying. */
export const CONVERSATION_DELETE = Object.freeze({ mechanism: 'tool-verb', bin: 'codex', args: (id) => ['delete', '--force', id], failed: 'codex-delete-failed' });

/** How the end of a transcript is read for what was said and whose turn it is (`src/mc/work-status.js` holds the code by this name). */
export const TAIL_READER = 'codex-tail';

/**
 * Where the desk's cost is read from (`src/mc/desk-cost.js` holds the code by these names): the transcript
 * files, the reader of their lines, and the option that names their directory.
 */
export const COST_SOURCE = Object.freeze({ files: 'codex-rollouts', reader: 'codex-readings', option: 'codexDir' });

/** Where the tool reads skills from. */
export const SKILLS_DIR = (_env, home) => join(home, '.agents', 'skills');
