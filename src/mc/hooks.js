/**
 * The coding-agent hooks mc answers: what a session is told when it starts,
 * and which shell commands are turned towards the mc verb that does the same
 * work in fewer calls.
 *
 * Mechanics belong in logic, not in a model's memory (Martin, 2026-10-15:
 * "mc programmen ska vara första valet … flytta mekaniska delar från modell
 * till logik"). A session that started in a workarea never loaded the
 * repository's CLAUDE.md or its `.claude/settings.json`, and a session on a
 * merged branch 1025 commits behind main read and measured the wrong code for
 * an hour — the same day, in the session this was written from. Both are facts
 * git already knows, so mc says them before the first turn, every time.
 *
 * Everything here is pure over its inputs (a git runner, the dev-server
 * inventory, the clock), so the rules are testable without a session; the
 * command (`commands/hook.js`) reads stdin and writes the one JSON answer.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, resolve, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import { adapterFor, declared, toolsDeclaring } from '../adapters/index.js';

import { REVIEW_ROLE } from './goals.js';
import { TOTAL_AREAS } from './admin-totals.js';
import { run as runGit } from './git.js';
import { sessionIdentity, sessionRoleLine } from './session-role.js';
import { defaultRepos, gitDirOf } from './repos.js';
import { programsHome, workRoot } from './paths.js';

/** A branch this far behind origin/main is old enough to be the wrong code. */
export const BEHIND_WARNING = 50;

/** The escape a command carries when the turn really means the raw tool. */
export const ALLOW_MARK = 'MC_HOOK_ALLOW=1';

const gitIn = (cwd) => (args) => runGit(cwd, args, { timeoutMs: 5_000 });

/**
 * The repository a directory belongs to, when it is one mc knows: the name
 * from `defaultRepos`, decided by the shared git directory, so every worktree
 * of a repository is that repository wherever it stands.
 */
export function knownRepo(dir, { env = process.env, git = gitIn(dir) } = {}) {
  const top = git(['rev-parse', '--show-toplevel']);
  if (top.status !== 0) return null;
  const common = git(['rev-parse', '--path-format=absolute', '--git-common-dir']);
  if (common.status !== 0) return null;
  const commonDir = resolve(String(common.stdout).trim());
  const repo = defaultRepos(env).find((candidate) => resolve(gitDirOf(candidate)) === commonDir);
  return repo ? { name: repo.name, worktree: resolve(String(top.stdout).trim()) } : null;
}

/**
 * The worktrees a session at `cwd` works in: the one it stands in, or — when
 * it stands in a workarea, a directory holding worktrees — each of those.
 */
export function worktreesAt(cwd, deps = {}) {
  const env = deps.env || process.env;
  const known = deps.knownRepo || knownRepo;
  const here = known(cwd, { env, ...(deps.git ? { git: deps.git(cwd) } : {}) });
  if (here) return { inside: true, worktrees: [here] };
  let names = [];
  try {
    names = (deps.readdirSync || readdirSync)(cwd, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
      .map((entry) => entry.name);
  } catch {
    return { inside: false, worktrees: [] };
  }
  const worktrees = [];
  for (const name of names) {
    const dir = join(cwd, name);
    // A worktree's top holds `.git`. A session in /tmp stands among tens of
    // thousands of directories, and git is asked about none of them.
    if (!(deps.existsSync || existsSync)(join(dir, '.git'))) continue;
    const found = known(dir, { env, ...(deps.git ? { git: deps.git(dir) } : {}) });
    if (found && found.worktree === resolve(dir)) worktrees.push(found);
  }
  return { inside: false, worktrees };
}

/** One worktree's state, as git has it locally — no fetch, so it is instant. */
export function worktreeState(worktree, { git = gitIn(worktree), servers = [], now = Date.now(), stat = statSync } = {}) {
  const text = (args) => {
    const ran = git(args);
    return ran.status === 0 ? String(ran.stdout || '').trim() : null;
  };
  const branch = text(['branch', '--show-current']) || null;
  const upstream = text(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']);
  // A branch that tracked something which no longer resolves: GitHub removed it
  // on merge (deleteBranchOnMerge), so the work on it has landed.
  const configured = branch ? text(['config', '--get', `branch.${branch}.merge`]) : null;
  const upstreamGone = Boolean(configured && !upstream);
  const behindText = text(['rev-list', '--count', 'HEAD..origin/main']);
  const aheadText = text(['rev-list', '--count', 'origin/main..HEAD']);
  const dirtyText = text(['status', '--porcelain=v1', '--untracked-files=normal']);
  const commonDir = text(['rev-parse', '--path-format=absolute', '--git-common-dir']);
  let fetchedAgeH = null;
  if (commonDir) {
    try {
      fetchedAgeH = Math.round((now - stat(join(commonDir, 'FETCH_HEAD')).mtimeMs) / 3_600_000);
    } catch {
      fetchedAgeH = null;
    }
  }
  const server = servers.find((entry) => entry.live && resolve(entry.worktree_path || '') === resolve(worktree)) || null;
  return {
    worktree,
    branch,
    upstream: upstream || null,
    upstreamGone,
    behind: behindText === null ? null : Number(behindText),
    ahead: aheadText === null ? null : Number(aheadText),
    dirty: dirtyText ? dirtyText.split('\n').filter(Boolean).length : 0,
    fetchedAgeH,
    server: server ? { url: server.url, service: server.service || null } : null,
  };
}

/** The warnings a state earns, each with the one command that answers it. */
export function warningsFor(state) {
  const out = [];
  const fresh = 'git fetch origin && git switch -c <new-branch> origin/main';
  if (state.branch === 'main' || state.branch === 'master') {
    out.push(`on ${state.branch} — never commit here; branch first: git switch -c <new-branch> origin/main`);
  }
  if (state.upstreamGone) {
    out.push(`${state.branch} tracked a remote branch that is gone — its PR has merged. Do not build on it: ${fresh}`);
  } else if (state.behind !== null && state.behind >= BEHIND_WARNING) {
    out.push(`${state.branch || 'HEAD'} is ${state.behind} commits behind origin/main — you would read and measure old code. Unless this branch is the work in hand: ${fresh}`);
  }
  if (state.fetchedAgeH !== null && state.fetchedAgeH >= 24) {
    out.push(`origin was last fetched ${state.fetchedAgeH} h ago, so the counts above may be low: git fetch origin`);
  }
  return out;
}

/**
 * The toolbox, in the order a session reaches for it. One line each, the
 * command first: a session reads this once, at the start, and the line has to
 * be the answer.
 */
export const TOOLBOX = [
  'mc is the first choice for every mechanical step; the raw tool only when mc cannot (say why).',
  '  see the app       mc shot dev <target|/app/path> [--viewport iphone] [--measure <css>] [--keep → mc shot next …]',
  '                    serves the worktree you stand in (--main: shared), restarts after edits, says which tree it served',
  '  step a flow       mc shot next [<id>] --click/--fill/--press/--upload/--eval <js> … — errors back in the same call',
  '  a server URL      mc test dev --here --url',
  '  run tests         mc gate <files…> [--test-name-pattern …]   (in the gate lane, at most 30 files, 2 KB verdict)',
  '                    mc gate alone: the test files this branch changed; no whole suite — that is the merger\'s',
  '  publish + land    mc publish [--title … --body-file … --base …]   (push, open/update the PR, queue it for the merger)',
  '  what runs where   mc dev list · mc prs · mc goal show <programme>/<goal>',
  'Every verb: mc <verb> --help.',
];

/** The SessionStart context: the worktrees' state, the warnings, the toolbox. */
export function sessionStartContext({ cwd, inside, states, env = process.env, synced = [] }) {
  const identity = sessionIdentity({ cwd, env });
  const lines = [sessionRoleLine(identity, { cwd, env })];
  // Said only when something moved: a skill rewritten after the tool listed its
  // skills is read from disk when it is loaded, but the list itself may be old.
  const moved = [...new Set(synced.map((row) => `${row.name} ${row.did}`))];
  if (moved.length) lines.push(`mc skills synced: ${moved.join(', ')}.`);
  if (!inside && states.length) {
    lines.push(`This session started in ${cwd}, outside the repositories: their CLAUDE.md was NOT loaded; their PreToolUse hooks are run by mc hook pre-tool.`);
    lines.push(`Read ${states.map((state) => join(state.worktree, 'CLAUDE.md')).join(' and ')} before changing anything, and run commands from inside the worktree.`);
  }
  for (const state of states) {
    const parts = [`${state.worktree}: ${state.branch || '(detached)'}`];
    if (state.behind !== null) parts.push(`${state.behind} behind / ${state.ahead} ahead of origin/main`);
    parts.push(state.dirty ? `${state.dirty} changed file${state.dirty === 1 ? '' : 's'}` : 'clean');
    if (state.server) parts.push(`dev server ${state.server.url}`);
    lines.push(parts.join(' · '));
    for (const warning of warningsFor(state)) lines.push(`  WARNING: ${warning}`);
  }
  lines.push('', ...TOOLBOX);
  return lines.join('\n');
}

/**
 * A goal's GOAL.json is written by the verbs only (ruling 51): `mc goal`, the
 * runner and the merger. The hook catches a session's hand-edit of one — a
 * mistake, not an intent: a codex session has no mc hook, and a Bash rule is a
 * regular expression.
 */
const PROTECTED = /^GOAL\.json$/u;

/** The reason a goal-file refusal gives, whichever tool made it. */
const GOAL_FILE_REASON = 'This file is mc\'s: a goal changes through `mc goal` (set, item, obligation, criterion add, criterion met, document add, after). Run `mc goal show <programme>/<goal>` to read it.';

/** Whether `path` is one anywhere under `programs`. */
export function protectedGoalFile(path, { programs = programsHome() } = {}) {
  const file = resolve(String(path));
  return file.startsWith(`${resolve(programs)}${sep}`) && PROTECTED.test(basename(file));
}

/**
 * Programme-owned state is kept the same way: written through `mc programs`
 * only, and a catch for a mistake, not an intent.
 */
const PROTECTED_PROGRAMME = /^PROGRAMME\.json$/u;

const PROGRAMME_FILE_REASON = 'This file is mc\'s: use `mc programs create`, `mc programs record` or `mc programs state` for programme state. Run `mc programs show <programme>` to read it.';

/** Whether `path` is a programme record anywhere under `programs`. */
export function protectedProgrammeFile(path, { programs = programsHome() } = {}) {
  const file = resolve(String(path));
  return file.startsWith(`${resolve(programs)}${sep}`) && PROTECTED_PROGRAMME.test(basename(file));
}

/**
 * The shell commands that have an mc verb, and the verb. Matched on the
 * command's words, not its whole text, so `echo "gh pr create"` is left alone
 * only as far as a regular expression can tell — the escape covers the rest.
 */
/**
 * What a session is told when it reaches for the suite: there is none to run
 * in a worktree. The merger measures the pull request once, in its lane.
 */
const SUITE_REASON = 'The whole suite is the nightly\'s, not this session\'s: `mc publish` queues the pull request and the merge round measures the change\'s affected selection once, in its lane. Run the tests your change reaches with `mc gate <files…>` (or bare `mc gate`: the test files this branch changed).';

/**
 * What a session is told when it installs the tree itself: a memoro checkout
 * is attached to the per-lockfile cache, and memoro-cli resolves the one tree.
 */
const DEPS_REASON = 'Dependencies are mc\'s: in a memoro checkout run `npm run deps:ensure` — it links node_modules to the shared cache for this lockfile in about a second, instead of a 500 MB install of your own. A memoro-cli checkout resolves ~/mc/node_modules and needs nothing. `npm install <package>` to add a dependency passes.';

export const BASH_RULES = [
  {
    id: 'pr-create',
    test: /(^|[;&|(]\s*|\s)gh\s+pr\s+create\b/u,
    reason: 'Use `mc publish` — it pushes this branch without force and opens its PR (title and body from the last commit, or --title/--body-file), and ends with the mc merge line.',
  },
  {
    id: 'pr-edit',
    test: /(^|[;&|(]\s*|\s)gh\s+pr\s+edit\b/u,
    reason: 'Use `mc publish` — on an open pull request `--title`, `--body-file` and `--base` each edit only their own field, and without a body it lists the commits after the description.',
  },
  {
    id: 'push',
    test: /(^|[;&|(]\s*|\s)git\s+push\b/u,
    reason: 'Use `mc publish` — it pushes without force, refuses on main, a dirty tree or a moved remote, and opens or updates the PR. A deliberate force-with-lease (a rebased stack) carries MC_HOOK_ALLOW=1.',
  },
  {
    id: 'pr-merge',
    test: /(^|[;&|(]\s*|\s)gh\s+pr\s+merge\b(?![^\n]*--admin)/u,
    reason: 'Use `mc merge <repo> <pr>` — it measures the candidate and merges the head it measured. `gh pr merge --admin` stays the documented fallback when the gate livelocks (AGENTS.md).',
  },
  {
    // One goal took in main 18 times in eleven hours and began its proofs again
    // each time, because main had moved (2027-01-02).
    id: 'merge-main',
    test: /(^|[;&|(]\s*|\s)git\s+(?:-C\s+\S+\s+)?(?:merge|pull|rebase)\s(?:[^\n;&|]*\s)?(?:origin[/\s])?main(?=\s|$|[;&|)])/u,
    reason: 'Main having moved is no reason to take it in: prove and publish the head you have, and the merger tests it against main once. Main is taken in only for a conflict `mc publish` or the merger named, a landed change this work cannot do without, or a red on this branch that only main\'s repair ends. Then write the reason and main\'s commit in LOG.md, take it in once, and carry MC_HOOK_ALLOW=1.',
  },
  {
    id: 'ci',
    // `--list` asks why each file was chosen, which mc gate does not answer.
    test: /(^|[;&|(]\s*|\s)npm\s+run\s+ci\b(?![^\n]*--list)/u,
    reason: SUITE_REASON,
  },
  {
    // The suite, or a run of test files beside `mc gate`: every test run a
    // session starts goes through it, at low priority and bounded by measured
    // time. `npm run test:<x>` is a script of its own and passes.
    id: 'npm-test',
    test: /(^|[;&|(]\s*|\s)npm\s+(run\s+)?test(?![\w:-])/u,
    reason: SUITE_REASON,
  },
  {
    // A whole-tree install in a checkout: memoro's are attached to its
    // per-lockfile cache (`npm run deps:ensure`) and memoro-cli's resolve
    // the one tree above the workareas (shared-deps.js). Adding a package
    // (`npm install <pkg>`) and a lockfile-only install pass.
    id: 'npm-install',
    test: /(^|[;&|(]\s*|\s)npm\s+(ci|clean-install|install|i)(?![\w:-])(?![^\n;&|]*--package-lock-only)(\s+--?[\w-]+(=\S+)?)*\s*(\d?>|[;&|)]|$)/u,
    reason: DEPS_REASON,
  },
  {
    id: 'node-test',
    test: /(^|[;&|(]\s*|\s)node\s+(?:[^\n;&|]*\s)?--test(?![\w-])/u,
    reason: 'Use `mc gate <files…> [--test-name-pattern …]` — the same node --test with the repository\'s flags, run in the gate lane (one run at a time beside merge rounds and other sessions), the whole output in a file and the failures printed.',
  },
  {
    id: 'dev-server',
    test: /(^|[;&|(]\s*|\s)npm\s+run\s+dev(:agent)?\b/u,
    reason: 'Use `mc test dev --here --url` for a server for this worktree (started if down, restarted when its tree moved or was edited), or `mc shot dev …` to look at the app. `npm run dev` is for a person at a terminal.',
  },
  {
    // A raw simulator build hand-rolled the project, the packages and the
    // wait, and sat at "Resolve Package Graph" for half an hour (2026-10-25).
    // Only a build or an archive: -version, -list and -showBuildSettings
    // read and pass.
    id: 'xcodebuild-sim',
    test: /(^|[;&|(]\s*|\s)(xcrun\s+)?xcodebuild\b(?=[^\n;&|]*\s-(?:sdk\s+['"]?iphonesimulator|destination\s+['"]?[^\n;&|]*[Ss]imulator))(?=[^\n;&|]*\s(?:build|archive)(?=\s|$|[;&|)]))(?![^\n;&|]*\s-(?:version|list|showBuildSettings)\b)/u,
    reason: 'Use `mc asc build --sim [--release-check]` from the worktree — it runs the declared setup and sync, seeds the packages, prefetches and verifies the binary artifacts, builds in the build lane one at a time, and stops a build that is silent for 5 minutes, naming the stage.',
  },
  {
    // One simulator, reused (2026-10-24): every session that made its own
    // left a device behind, one of them 2.3 GB. Only the device named `mc`
    // is ever created; a fresh phone is that device erased, not a new one.
    id: 'simulator',
    test: /(^|[;&|(]\s*|\s)(xcrun\s+)?simctl\s+(clone\b|create\b(?!\s+(['"]?)mc\4\s))/u,
    reason: 'Use the one simulator, the device named `mc`: `xcrun simctl boot mc`, then `xcrun simctl install mc <app>` and `xcrun simctl launch mc <bundle id>`. A clean phone is `xcrun simctl shutdown mc && xcrun simctl erase mc`, not a new device. When it does not exist yet, create exactly that one: `xcrun simctl create mc "iPhone 17"`.',
  },
  {
    id: 'goal-file',
    // A write verb naming a goal file: a redirect, tee, sed -i, or a move, copy, removal or install of it.
    test: /(>>?|\btee\b|\bsed\s+-i|\b(mv|cp|rm|truncate|install)\b)[^;&|\n]*\bGOAL\.json\b/u,
    reason: GOAL_FILE_REASON,
  },
  {
    id: 'programme-file',
    test: /(>>?|\btee\b|\bsed\s+-i|\b(mv|cp|rm|truncate|install)\b)[^;&|\n]*\bPROGRAMME\.json\b/u,
    reason: PROGRAMME_FILE_REASON,
  },
];

/** Playwright written into a scratch file is a shot mc already takes. */
const PLAYWRIGHT = /\bfrom\s+['"][^'"]*playwright[^'"]*['"]|require\(\s*['"][^'"]*playwright/u;

/*
 * Claude in Chrome against a local dev server is a flow `mc shot --keep` and
 * `mc shot next` step through, one call each with the errors in the answer
 * (2026-10-24: three sessions in ten days, 76 Chrome calls). Only a navigation
 * to a local host is turned; a real site, a published artifact and a tab that
 * is already open pass.
 */
const CHROME = 'mcp__claude-in-chrome__';
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);
const CHROME_REASON = 'Use `mc shot dev <path> --keep` and then `mc shot next [--click|--fill|--press|--upload|--eval <js>|--goto <path>|--wait-for <css>|--measure <css>] [--timeout <s>]`: one call per step, the same browser, every page, request, server and dialog error back in the same call, and the server restarted after your edits. If mc shot cannot do what you need, say what is missing so mc can learn it; a call that still needs Chrome carries #MC_HOOK_ALLOW=1 on its URL and says why.';

/** Whether `url` names a server on this machine; a bare `localhost:8920/app` counts. */
function localUrl(url) {
  if (typeof url !== 'string' || !url.trim()) return false;
  const text = url.trim();
  try {
    return LOCAL_HOSTS.has(new URL(/^[a-z][a-z0-9+.-]*:\/\//iu.test(text) ? text : `http://${text}`).hostname);
  } catch {
    return false;
  }
}

/** Whether one `browser_batch` action is a navigate to a local server, whatever shape it is written in. */
function localNavigateAction(action) {
  if (!isPlainObject(action)) return false;
  const named = ['tool', 'name', 'action', 'type', 'tool_name'].some((key) => typeof action[key] === 'string' && /(^|__)navigate$/u.test(action[key]));
  if (!named) return false;
  return [action, action.input, action.args, action.arguments, action.params, action.parameters]
    .some((place) => isPlainObject(place) && localUrl(place.url));
}

/** Whether a Claude in Chrome call sends the browser to a local server. */
function chromeToLocal(tool, args) {
  const verb = tool.slice(CHROME.length);
  if (verb === 'navigate' || verb === 'tabs_create_mcp') return localUrl(args.url);
  if (verb === 'browser_batch') return Array.isArray(args.actions) && args.actions.some(localNavigateAction);
  return false;
}

/*
 * The shell's simple commands on a line, read the way a POSIX shell reads
 * them, so a headless rule matches a command the line would run and never the
 * text inside another command's quotes, a comment or a here-document
 * (2026-11-14: `echo "… mc deploy …"` in an `mc ask` option refused the whole
 * call, and the question was lost). A reader of the forms an agent writes, not
 * a shell: a line it cannot read is `null`, and the caller matches the line as
 * one string, as before.
 */

/** Unquoted characters that end a word; `{` and `}` end one only where a word starts. */
const WORD_END = new Set([' ', '\t', '\n', ';', '&', '|', '(', ')', '<', '>']);
/** Words a command may be prefixed with: the command is the first word after them. */
const COMMAND_PREFIX = new Set(['env', 'sudo', 'command', 'exec', 'nohup', 'time', 'nice', 'timeout', 'xargs', 'if', 'then', 'else', 'elif', 'while', 'until', 'do', '!']);
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/u;
const DURATION = /^\d+[smhd]?$/u;
const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash']);
const SHELL_C = /^-[a-zA-Z]*c[a-zA-Z]*$/u;

const isWordStart = (ch) => ch !== undefined && !WORD_END.has(ch) && ch !== '{' && ch !== '}';
const skipBlanks = (s, j) => { let k = j; while (s[k] === ' ' || s[k] === '\t') k += 1; return k; };

/** The command a list of words runs: its leading NAME=value words, then the prefix words skipped. */
function commandOf(words) {
  const assignments = [];
  let k = 0;
  while (k < words.length) {
    const word = words[k];
    if (ASSIGNMENT.test(word)) assignments.push(word);
    else if (!(COMMAND_PREFIX.has(basename(word)) || word.startsWith('-') || DURATION.test(word))) break;
    k += 1;
  }
  return { words: words.slice(k), assignments };
}

/** Records one simple command, then the commands an `eval` or a shell's `-c` runs. False when one does not parse. */
function addCommand(words, out, writes = []) {
  if (!words.length && !writes.length) return true;
  const command = commandOf(words);
  if (writes.length) command.writes = writes;
  out.push(command);
  const name = basename(command.words[0] ?? '');
  if (name === 'eval') return parseInto(command.words.slice(1).join(' '), out);
  if (SHELLS.has(name)) {
    for (let k = 1; k < command.words.length - 1; k += 1) {
      if (SHELL_C.test(command.words[k]) && !parseInto(command.words[k + 1], out)) return false;
    }
  }
  return true;
}

function parseInto(text, out) {
  return scanLine(text, 0, false, out) !== -1;
}

/**
 * The index after the `}` that closes a `${` whose body starts at `start`, or
 * -1. The body is a word too: its `$(…)` and backquoted substitutions run
 * (`${X:-$(…)}`), so their commands are added. A single quote is read as a
 * plain character: inside double quotes it does not quote, so its text is read
 * as commands either way, and a `}` within it leaves the line unparsed.
 */
function braceEnd(s, start, out) {
  let depth = 1;
  let k = start;
  while (k < s.length) {
    const c = s[k];
    let end = 0;
    if (c === '\\') {
      k += 2;
      continue;
    }
    if (c === '$' && s[k + 1] === '(') end = scanLine(s, k + 2, true, out);
    else if (c === '$' && s[k + 1] === '{') end = braceEnd(s, k + 2, out);
    else if (c === '`') end = backquoted(s, k + 1, out);
    else if (c === '"') end = doubleQuoted(s, k + 1, out)?.next ?? -1;
    if (end === -1) return -1;
    if (end > 0) {
      k = end;
      continue;
    }
    if (c === '{') depth += 1;
    else if (c === '}' && (depth -= 1) === 0) return k + 1;
    k += 1;
  }
  return -1;
}

/** The index after a backquoted substitution whose body starts at `start`, its commands added; -1 when it does not parse. */
function backquoted(s, start, out) {
  let j = start;
  while (j < s.length && s[j] !== '`') j += s[j] === '\\' ? 2 : 1;
  if (j >= s.length) return -1;
  const inner = s.slice(start, j).replace(/\\([`\\$])/gu, '$1');
  return parseInto(inner, out) ? j + 1 : -1;
}

/** The text of a double-quoted string from `start`, after its `"`, and the index after it; null when unterminated. */
function doubleQuoted(s, start, out) {
  let text = '';
  let j = start;
  while (j < s.length) {
    const c = s[j];
    if (c === '"') return { text, next: j + 1 };
    if (c === '\\' && j + 1 < s.length) {
      const next = s[j + 1];
      if ('"\\$`'.includes(next)) text += next;
      else if (next !== '\n') text += c + next;
      j += 2;
      continue;
    }
    let end = 0;
    if (c === '$' && s[j + 1] === '(') end = scanLine(s, j + 2, true, out);
    else if (c === '$' && s[j + 1] === '{') end = braceEnd(s, j + 2, out);
    else if (c === '`') end = backquoted(s, j + 1, out);
    if (end === -1) return null;
    if (end > 0) {
      text += s.slice(j, end);
      j = end;
      continue;
    }
    text += c;
    j += 1;
  }
  return null;
}

/** One word from `start`: its text with quotes removed, whether any part was quoted, and the index after it; null when it does not parse. */
function readWord(s, start, out) {
  let text = '';
  let quoted = false;
  let j = start;
  while (j < s.length) {
    const c = s[j];
    if (WORD_END.has(c)) break;
    if (c === '\\') {
      if (j + 1 >= s.length) { text += c; j += 1; continue; }
      if (s[j + 1] !== '\n') text += s[j + 1];
      quoted = true;
      j += 2;
      continue;
    }
    if (c === "'") {
      const close = s.indexOf("'", j + 1);
      if (close === -1) return null;
      text += s.slice(j + 1, close);
      quoted = true;
      j = close + 1;
      continue;
    }
    if (c === '"') {
      const got = doubleQuoted(s, j + 1, out);
      if (!got) return null;
      text += got.text;
      quoted = true;
      j = got.next;
      continue;
    }
    if (c === '$' && s[j + 1] === "'") {
      let k = j + 2;
      while (k < s.length && s[k] !== "'") k += s[k] === '\\' ? 2 : 1;
      if (k >= s.length) return null;
      text += s.slice(j + 2, k);
      quoted = true;
      j = k + 1;
      continue;
    }
    let end = -1;
    if (c === '$' && s[j + 1] === '(') {
      end = scanLine(s, j + 2, true, out);
      if (end === -1) return null;
    } else if (c === '$' && s[j + 1] === '{') {
      end = braceEnd(s, j + 2, out);
      if (end === -1) return null;
    } else if (c === '`') {
      end = backquoted(s, j + 1, out);
      if (end === -1) return null;
    }
    if (end !== -1) {
      text += s.slice(j, end);
      j = end;
      continue;
    }
    text += c;
    j += 1;
  }
  return { text, quoted, next: j };
}

/** The here-document body that starts at `start`, through its delimiter line; the index after that line, or -1. Unquoted, its substitutions are commands. */
function heredocBody(s, start, doc, out) {
  let j = start;
  for (;;) {
    const eol = s.indexOf('\n', j);
    const line = s.slice(j, eol === -1 ? s.length : eol);
    if ((doc.dash ? line.replace(/^\t+/u, '') : line) === doc.delim) {
      const body = s.slice(start, j);
      if (!doc.quoted && !bodySubstitutions(body, out)) return -1;
      return eol === -1 ? s.length : eol + 1;
    }
    if (eol === -1) return -1;
    j = eol + 1;
  }
}

/** Adds the commands of the `$(…)` and backquoted substitutions in a here-document body; false when one does not parse. */
function bodySubstitutions(body, out) {
  for (let k = 0; k < body.length; k += 1) {
    if (body[k] === '\\') {
      k += 1;
    } else if (body[k] === '$' && body[k + 1] === '(') {
      const end = scanLine(body, k + 2, true, out);
      if (end === -1) return false;
      k = end - 1;
    } else if (body[k] === '`') {
      const end = backquoted(body, k + 1, out);
      if (end === -1) return false;
      k = end - 1;
    }
  }
  return true;
}

/**
 * Scans commands from `start`, adds each to `out`, and returns the index it
 * stopped at: the end of the text, or inside a `$(…)` (`inSubst`), the index
 * after its `)`. -1 when the text does not parse.
 */
function scanLine(s, start, inSubst, out) {
  let i = start;
  let depth = 0;
  let words = [];
  let writes = [];
  const heredocs = [];
  const endCommand = () => {
    const ok = addCommand(words, out, writes);
    words = [];
    writes = [];
    return ok;
  };
  while (i < s.length) {
    const c = s[i];
    if (c === ' ' || c === '\t') {
      i += 1;
    } else if (c === '\\' && s[i + 1] === '\n') {
      i += 2;
    } else if (c === '\n') {
      if (!endCommand()) return -1;
      i += 1;
      for (const doc of heredocs.splice(0)) {
        i = heredocBody(s, i, doc, out);
        if (i === -1) return -1;
      }
    } else if (c === '#') {
      while (i < s.length && s[i] !== '\n') i += 1;
    } else if (c === ')' && inSubst && depth === 0) {
      return endCommand() ? i + 1 : -1;
    } else if (c === ';' || c === '&' || c === '|' || c === '(' || c === ')' || c === '{' || c === '}') {
      if (c === '&' && s[i + 1] === '>') {
        i += 1;
        continue;
      }
      if (c === '(') depth += 1;
      else if (c === ')' && depth > 0) depth -= 1;
      if (!endCommand()) return -1;
      const pair = ((c === '&' || c === '|') && s[i + 1] === c) || (c === '|' && s[i + 1] === '&');
      i += pair ? 2 : 1;
    } else if (c === '<' || c === '>') {
      let j = i + 1;
      if (c === '<' && s[j] === '<' && s[j + 1] !== '<') {
        const dash = s[j + 1] === '-';
        j = skipBlanks(s, j + (dash ? 2 : 1));
        const doc = isWordStart(s[j]) ? readWord(s, j, out) : null;
        if (!doc || doc.text === '') return -1;
        heredocs.push({ delim: doc.text, quoted: doc.quoted, dash });
        i = doc.next;
      } else {
        if (c === '<' && s[j] === '<') j += 2;
        else if (s[j] === '>' || s[j] === '&' || s[j] === '|' || s[j] === '<') j += 1;
        j = skipBlanks(s, j);
        if (isWordStart(s[j])) {
          const target = readWord(s, j, out);
          if (!target) return -1;
          if (c === '>') writes.push(target.text);
          i = target.next;
        } else {
          i = j;
        }
      }
    } else {
      const word = readWord(s, i, out);
      if (!word) return -1;
      i = word.next;
      // A file descriptor before a redirection (2>&1) is not a word.
      if (!word.quoted && /^\d+$/u.test(word.text) && (s[i] === '<' || s[i] === '>')) continue;
      words.push(word.text);
    }
  }
  if (heredocs.length || !endCommand()) return -1;
  return inSubst ? -1 : s.length;
}

/**
 * The simple commands a shell line runs, each `{ words, assignments }` with
 * quotes removed and the prefix words (`env`, `sudo`, `timeout 600`, …) skipped
 * so `words[0]` is the command, and `writes` — the files it redirects into —
 * when it has any; `null` when the line does not parse.
 */
export function shellCommands(line) {
  const out = [];
  return parseInto(String(line), out) ? out : null;
}

/** Whether the words of a command begin with these, the first compared by basename. */
const begins = (command, ...want) => want.every((word, k) => (k === 0 ? basename(command.words[0] ?? '') : command.words[k]) === word);

/**
 * What a headless session may not do: the reserved acts, which happen only in
 * an interactive session. This is the one place mc forbids an act by who runs
 * it; canon's skills say how and what breaks, never who may (canon-text test).
 * `MC_HEADLESS=1` is set by the runner and the intake turn on every session
 * they start; an interactive session never carries it. No escape: the rules
 * above turn a raw command to an mc verb, these are a boundary.
 *
 * Each `test` takes one command the line runs (see `shellCommands`), so a
 * rule matches the command's position, never text in another command's
 * arguments; `act` is the name `mc ask --reserved` takes (`RESERVED_ACTS`).
 */
// A repair session may use only the fixed aggregate read with its own narrow
// key. No personal sign-in, unknown flag, selector, or action is exempted.
function isTotalsRead(command) {
  const args = command.words.slice(2);
  if (TOTAL_AREAS.includes(args[0])) args.shift();
  return args.includes('--totals-key') && args.every(arg => ['--totals-key', '--json'].includes(arg));
}

export const HEADLESS_RULES = [
  {
    id: 'headless-deploy',
    act: 'deploy',
    reason: 'mc deploy',
    test: (command) => begins(command, 'mc', 'deploy') && !command.words.includes('--dry-run'),
  },
  {
    id: 'headless-admin',
    act: 'admin',
    reason: 'administration (mc admin or a landing past the gate with --admin)',
    test: (command) => (begins(command, 'mc', 'admin') && !command.words.includes('--help') && !command.words.includes('-h') && !isTotalsRead(command))
      || (begins(command, 'mc', 'merge') || begins(command, 'gh', 'pr', 'merge')) && command.words.includes('--admin'),
  },
  {
    id: 'headless-production-data',
    act: 'production-data',
    reason: 'production data (CLAUDE_ALLOW_PROD_WRANGLER)',
    test: (command) => command.assignments.some((word) => word.split('=')[0] === 'CLAUDE_ALLOW_PROD_WRANGLER')
      || (['export', 'declare', 'typeset'].includes(basename(command.words[0] ?? ''))
        && command.words.slice(1).some((word) => word.startsWith('CLAUDE_ALLOW_PROD_WRANGLER='))),
  },
  {
    id: 'headless-credentials',
    act: 'credentials',
    reason: 'credentials (mc test token)',
    test: (command) => begins(command, 'mc', 'test', 'token') && command.words.some((word) => word === '--set' || word === '--rm'),
  },
  {
    // The check after a deploy holds the seeded account's token and the admin
    // token the error survey finds (docs/technical/mc-deploy.md, *The check
    // after a deploy*). Only the runner starts it; no session runs it.
    id: 'headless-deploy-check',
    act: 'production-data',
    reason: 'the check and evaluation after a deploy (they hold production tokens, and only the runner starts them)',
    // The script run directly, or by node as its first non-option word: never a
    // word of another command's arguments (grep, git commit -m, mc ask).
    test: (command) => {
      const [first = '', ...rest] = command.words;
      if (['deploy-check-run.js', 'deploy-evaluation-run.js'].includes(basename(first))) return true;
      return ['node', 'nodejs', 'bun'].includes(basename(first)) && ['deploy-check-run.js', 'deploy-evaluation-run.js'].includes(basename(rest.find((word) => !word.startsWith('-')) ?? ''));
    },
  },
  {
    // The red reaction (take-back-run.js) takes production back; only the runner starts it. The
    // provider script of the take-back, run by hand without --dry-run, is the same act by another
    // door. `mc deploy take-back` is `headless-deploy`'s.
    id: 'headless-take-back',
    act: 'deploy',
    reason: 'a take-back of production (take-back-run.js, or memoro\'s scripts/release/take-back.mjs without --dry-run)',
    test: (command) => {
      const [first = '', ...rest] = command.words;
      const runs = (name) => basename(first) === name
        || (['node', 'nodejs', 'bun'].includes(basename(first)) && basename(rest.find((word) => !word.startsWith('-')) ?? '') === name);
      if (runs('take-back-run.js')) return true;
      return runs('take-back.mjs') && !command.words.includes('--dry-run');
    },
  },
];

/**
 * Today's whole-line patterns, for a line `shellCommands` cannot read: such a
 * line is refused exactly as it was before the rules read commands.
 */
const UNPARSED_LINE_PATTERNS = [
  ['headless-deploy', /(^|[;&|(]\s*|\s)mc\s+deploy\b(?![^\n;&|]*--dry-run)/u],
  ['headless-admin', /(^|[;&|(]\s*|\s)(?:(mc\s+merge|gh\s+pr\s+merge)\b[^\n;&|]*--admin\b|mc\s+admin\b(?![^\n;&|]*--help))/u],
  ['headless-production-data', /\bCLAUDE_ALLOW_PROD_WRANGLER\s*=/u],
  ['headless-credentials', /(^|[;&|(]\s*|\s)mc\s+test\s+token\s+--(set|rm)\b/u],
  ['headless-deploy-check', /deploy-(?:check|evaluation)-run\.js/u],
  ['headless-take-back', /take-back-run\.js|take-back\.mjs(?![^\n;&|]*--dry-run)/u],
];

/** The first headless rule the line runs, or `null`. */
export function headlessRule(command) {
  const commands = shellCommands(command);
  if (commands) return HEADLESS_RULES.find((rule) => commands.some((entry) => rule.test(entry))) || null;
  const hit = UNPARSED_LINE_PATTERNS.find(([, pattern]) => pattern.test(command));
  return hit ? HEADLESS_RULES.find((rule) => rule.id === hit[0]) : null;
}

/** What a headless session is told about a refused act: the way forward is `mc ask` with its reserved name. */
function headlessReason(rule) {
  return `${rule.reason} is refused to an unattended session and happens only in an interactive session; this one is headless (MC_HEADLESS=1). Ask for it: mc ask <programme>/<goal> --reserved ${rule.act} --reason "…" --option "<key>: <text>" --option "<key>: <text>" --recommend <key> records the question and sets the goal Martin. A session without a goal says in its step note what waits on it.`;
}

/** Whether the session was started by the runner or the intake turn, with nobody at the terminal. */
export function headlessSession(env = process.env) {
  return env?.MC_HEADLESS === '1';
}

/** The rules that keep goal and programme records to their verbs. */
const RECORD_RULES = new Set(['goal-file', 'programme-file']);

/** Whether Martin is at the terminal in his own desk session (MC_ROLE martin, not headless). */
export function deskAtTerminal(env = {}) {
  return env?.MC_ROLE === 'martin' && !headlessSession(env);
}

/**
 * The PreToolUse answer for one tool call: `null` to let it run, or the reason
 * it is turned to an mc verb. `inRepo` says whether a written file lands inside
 * a known repository, where a Playwright script is the repository's own code.
 * `env` is the session's (the hook passes its own); without one, not headless.
 */
export function preToolDecision(input, { inRepo = () => false, programs = programsHome(), env = {} } = {}) {
  const tool = input?.tool_name;
  const args = input?.tool_input || {};
  // Martin at the desk may do everything (Martin, 2026-12-11): a goal or programme
  // record he has the desk change by hand is not turned to a verb there.
  const atDesk = deskAtTerminal(env);
  if (tool === 'Bash' && headlessSession(env)) {
    const rule = headlessRule(String(args.command || ''));
    if (rule) return { id: rule.id, reason: headlessReason(rule) };
  }
  if (typeof tool === 'string' && tool.startsWith(CHROME)) {
    if (JSON.stringify(args).includes(ALLOW_MARK) || !chromeToLocal(tool, args)) return null;
    return { id: 'chrome-dev', reason: CHROME_REASON };
  }
  if (tool === 'Bash') {
    const command = String(args.command || '');
    if (command.includes(ALLOW_MARK)) return null;
    for (const rule of BASH_RULES) {
      if (atDesk && RECORD_RULES.has(rule.id)) continue;
      if (rule.test.test(command)) return { id: rule.id, reason: `${rule.reason} (Escape, when the raw command is really meant: put ${ALLOW_MARK} in it and say why.)` };
    }
    return null;
  }
  if (!atDesk && (tool === 'Write' || tool === 'Edit' || tool === 'MultiEdit')) {
    // A relative path lands where the session's own cwd says, so it is resolved there.
    if (protectedGoalFile(resolve(String(input?.cwd || ''), String(args.file_path || '')), { programs })) {
      return { id: 'goal-file', reason: GOAL_FILE_REASON };
    }
    if (protectedProgrammeFile(resolve(String(input?.cwd || ''), String(args.file_path || '')), { programs })) {
      return { id: 'programme-file', reason: PROGRAMME_FILE_REASON };
    }
  }
  if (tool === 'Write') {
    const content = String(args.content || '');
    const path = String(args.file_path || '');
    if (PLAYWRIGHT.test(content) && !inRepo(path) && !content.includes(ALLOW_MARK)) {
      return {
        id: 'playwright',
        reason: 'Use `mc shot dev <target> [--viewport iphone] [--safe-area t,r,b,l] [--wait-for <css>] [--scroll <css>[@end]] [--measure <css>] [--account seeded|new] [--onboarding]` — it serves this worktree, signs in, and prints the PNG path and the measured boxes. If it cannot answer the question, say what is missing so mc can learn it; a scratch script that still has to be written carries a comment with MC_HOOK_ALLOW=1.',
      };
    }
  }
  return null;
}

/*
 * A session that started outside a repository (a plan directory, a workarea)
 * never loaded that repository's hooks, and memoro's are its data-access
 * policy, so mc runs them. `CLAUDE_PROJECT_DIR` is the worktree, so their
 * `$CLAUDE_PROJECT_DIR/.claude/hooks/...` paths resolve.
 */

/** The PreToolUse hook commands a worktree's `.claude/settings.json` names for a tool, in file order. */
export function repoPreToolHooks(worktree, tool, { readFileSync: read = readFileSync } = {}) {
  let settings;
  try {
    settings = JSON.parse(read(join(worktree, '.claude', 'settings.json'), 'utf8'));
  } catch {
    return [];
  }
  const entries = settings?.hooks?.PreToolUse;
  if (!Array.isArray(entries)) return [];
  const matches = (matcher) => {
    if (matcher === undefined || matcher === null || matcher === '' || matcher === '*') return true;
    try {
      return new RegExp(`^(?:${matcher})$`, 'u').test(tool);
    } catch {
      return false;
    }
  };
  const commands = [];
  for (const entry of entries) {
    if (!entry || !matches(entry.matcher) || !Array.isArray(entry.hooks)) continue;
    for (const hook of entry.hooks) {
      if (hook?.type === 'command' && typeof hook.command === 'string' && hook.command) commands.push(hook.command);
    }
  }
  return commands;
}

/**
 * The first denial the PreToolUse hooks of the worktrees at `cwd` give a tool
 * call — `{ id: 'repo-hook', reason }` — or `null`. The worktree `projectDir`
 * names is skipped: Claude Code already ran its hooks.
 */
export function repoHookDecision(input, {
  cwd, projectDir = null, worktreesAt: find = worktreesAt, readFileSync: read = readFileSync,
  spawnSync: spawn = spawnSync, env = process.env, findDeps = {},
} = {}) {
  const tool = input?.tool_name;
  if (!tool) return null;
  const { worktrees } = find(cwd, findDeps);
  for (const entry of worktrees || []) {
    if (projectDir && resolve(entry.worktree) === resolve(projectDir)) continue;
    for (const command of repoPreToolHooks(entry.worktree, tool, { readFileSync: read })) {
      const r = spawn('/bin/sh', ['-c', command], {
        cwd: entry.worktree,
        input: JSON.stringify(input),
        encoding: 'utf8',
        timeout: 10_000,
        env: { ...env, CLAUDE_PROJECT_DIR: entry.worktree },
      });
      if (r.status === 2) {
        return { id: 'repo-hook', reason: `${entry.name} hook: ${String(r.stderr || '').trim() || command}` };
      }
      let parsed = null;
      try {
        parsed = JSON.parse(String(r.stdout || '').trim());
      } catch {
        parsed = null;
      }
      if (parsed?.hookSpecificOutput?.permissionDecision === 'deny') {
        return { id: 'repo-hook', reason: `${entry.name} hook: ${parsed.hookSpecificOutput.permissionDecisionReason || command}` };
      }
    }
  }
  return null;
}

/** Whether a path lies inside a worktree of a repository mc knows. */
export function pathInKnownRepo(path, deps = {}) {
  let dir = resolve(String(path || ''));
  // The file may not exist yet: ask about the nearest directory that does.
  while (dir && !(deps.existsSync || existsSync)(dir)) {
    const parent = resolve(dir, '..');
    if (parent === dir) return false;
    dir = parent;
  }
  return Boolean((deps.knownRepo || knownRepo)(dir, deps.env ? { env: deps.env } : {}));
}

/** mc's ground: a known repository's worktree, or anything under ~/mc. */
export function inMcTerritory(cwd, deps = {}) {
  const env = deps.env || process.env;
  const mcRoot = resolve(workRoot(env));
  const here = resolve(String(cwd || ''));
  if (here === mcRoot || here.startsWith(`${mcRoot}${sep}`)) return true;
  return Boolean((deps.knownRepo || knownRepo)(here, { env }));
}

/*
 * The three entries `mc hook install` writes into `~/.claude/settings.json`, and
 * the ones `--check` and the page compare the file against. `|| true`: a hook
 * must never stand between a session and its work. `Read` is in the matcher so
 * the repositories' Read hooks (memoro's block-sqlite-state.sh) answer through
 * `mc hook pre-tool`. `Edit` and `MultiEdit` are in it so the goal-file refusal
 * sees them, and the Claude in Chrome tools so a dev-server flow is turned to
 * `mc shot next`. `Stop` is how a goal's review cannot end before it has
 * decided (`reviewStopDecision`); in any other session it says nothing.
 */
export const MC_HOOKS = Object.freeze([
  Object.freeze({ event: 'SessionStart', which: 'session-start', matcher: null, command: 'mc hook session-start 2>/dev/null || true' }),
  Object.freeze({ event: 'PreToolUse', which: 'pre-tool', matcher: 'Bash|Write|Read|Edit|MultiEdit|mcp__claude-in-chrome__.*', command: 'mc hook pre-tool 2>/dev/null || true' }),
  Object.freeze({ event: 'Stop', which: 'stop', matcher: null, command: 'mc hook stop 2>/dev/null || true' }),
]);

/**
 * Why a goal's review session may not end yet, or null (`mc hook stop`). Only
 * a session with MC_ROLE `review-session:goal` and MC_GOAL is held: it ends
 * once the goal has left `review` — `mc goal stage merge` or `desk`. A goal
 * blocked or waiting on Martin is not held: its review has asked, and the
 * question is Martin's. A goal that does not read is not held: a hook that
 * cannot tell lets go.
 */
export function reviewStopDecision({ env = process.env, home, read = (path) => readFileSync(path, 'utf8') } = {}) {
  if (env.MC_ROLE !== REVIEW_ROLE || !env.MC_GOAL) return null;
  const [programme, goal] = String(env.MC_GOAL).split('/');
  if (!programme || !goal) return null;
  let stage;
  try {
    const record = JSON.parse(read(join(home, programme, 'goals', goal, 'GOAL.json')));
    if (record.status === 'blocked' || record.status === 'Martin') return null;
    stage = record.stage;
  } catch { return null; }
  if (stage !== 'review') return null;
  return { reason: 'the goal is still in review — mc goal stage merge (OK to land: it merges all registered pull requests) or write REVIEW.md in the goal\'s directory and mc goal stage desk (not OK)' };
}

/** Claude Code's user settings file. */
export function claudeSettingsPath(home = homedir()) {
  return join(home, '.claude', 'settings.json');
}

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * The settings file as an object, or `null` when it is missing, unreadable, not
 * JSON or not a plain object. It never throws, and it never says what it read:
 * a parse error quotes the file, and the file can hold secrets.
 */
export function readClaudeSettings(path, { readFileSync: read = readFileSync } = {}) {
  let parsed;
  try {
    parsed = JSON.parse(read(path, 'utf8'));
  } catch {
    return null;
  }
  return isPlainObject(parsed) ? parsed : null;
}

/** Whether a hook is the mc command for `which`: `mc hook <which>` and nothing longer. */
const isMcHook = (hook, which) => hook?.type === 'command'
  && typeof hook.command === 'string'
  && new RegExp(`^mc hook ${which}\\b`, 'u').test(hook.command);

/**
 * The state of mc's entries in a settings object: `{ ok, problems }`, where a
 * problem is `{ which, have, want }` — `have` is `null` when there is no entry,
 * `'twice'` when there are two, else the matcher and command there are.
 */
export function hookRegistration(settings) {
  const problems = [];
  for (const want of MC_HOOKS) {
    const entries = Array.isArray(settings?.hooks?.[want.event]) ? settings.hooks[want.event] : [];
    const mine = entries.filter((entry) => Array.isArray(entry?.hooks) && entry.hooks.some((hook) => isMcHook(hook, want.which)));
    if (mine.length === 0) {
      problems.push({ which: want.which, have: null, want });
    } else if (mine.length > 1) {
      problems.push({ which: want.which, have: 'twice', want });
    } else {
      const matcher = mine[0].matcher || null;
      const command = mine[0].hooks.find((hook) => isMcHook(hook, want.which)).command;
      if (matcher !== want.matcher || command !== want.command) {
        problems.push({ which: want.which, have: { matcher, command }, want });
      }
    }
  }
  return { ok: problems.length === 0, problems };
}

/** One short phrase per problem, or `null` when the registration is right. */
export function hookDrift({ problems }) {
  if (!problems.length) return null;
  return problems.map(({ which, have, want }) => {
    if (have === null) return `${which} not registered`;
    if (have === 'twice') return `${which} registered twice`;
    if (have === 'other') return `${which} runs another command`;
    if (have.matcher !== want.matcher) return `${which} on ${have.matcher || 'every tool'}, want ${want.matcher || 'every tool'}`;
    return `${which} runs another command`;
  }).join(', ');
}

/**
 * The settings object with mc's entries written: the first mc entry for each
 * event takes the want's matcher and command, the other mc entries for it are
 * removed, and everything else keeps its value and its order. Returns a copy;
 * the argument is not changed.
 */
export function installHooks(settings) {
  const next = structuredClone(settings);
  if (!isPlainObject(next.hooks)) next.hooks = {};
  for (const want of MC_HOOKS) {
    if (!Array.isArray(next.hooks[want.event])) next.hooks[want.event] = [];
    const entries = next.hooks[want.event];
    const first = entries.find((entry) => Array.isArray(entry?.hooks) && entry.hooks.some((hook) => isMcHook(hook, want.which)));
    if (!first) {
      entries.push({ ...(want.matcher ? { matcher: want.matcher } : {}), hooks: [{ type: 'command', command: want.command }] });
      continue;
    }
    if (want.matcher) first.matcher = want.matcher;
    else delete first.matcher;
    first.hooks[first.hooks.findIndex((hook) => isMcHook(hook, want.which))] = { type: 'command', command: want.command };
    next.hooks[want.event] = entries.flatMap((entry) => {
      if (entry === first || !Array.isArray(entry?.hooks) || !entry.hooks.some((hook) => isMcHook(hook, want.which))) return [entry];
      const hooks = entry.hooks.filter((hook) => !isMcHook(hook, want.which));
      return hooks.length ? [{ ...entry, hooks }] : [];
    });
  }
  return next;
}

/* ------------------------------------------------------------------
 * Other tools' hook files. A tool declares `HOOKS` ({ dialect, file, … });
 * the Claude dialect above is the one settings file with an array per event,
 * the `agy-hooks` dialect is one top-level entry of mc's own in a shared file.
 * Nothing here names a tool: it asks the declaration.
 * ------------------------------------------------------------------ */

/** The events of the `agy-hooks` dialect, and the `mc hook` word each runs. */
const AGY_EVENTS = Object.freeze([
  Object.freeze({ event: 'SessionStart', which: 'session-start' }),
  Object.freeze({ event: 'PreToolUse', which: 'pre-tool' }),
  Object.freeze({ event: 'Stop', which: 'stop' }),
]);

/** The one entry mc keeps in an `agy-hooks` file, as the declaration says it. */
export function agyHooksEntry(spec) {
  const command = (which) => `mc hook ${which} --tool ${spec.tool} 2>/dev/null || true`;
  return {
    SessionStart: [{ type: 'command', command: command('session-start') }],
    PreToolUse: [{ matcher: spec.matcher, hooks: [{ type: 'command', command: command('pre-tool') }] }],
    Stop: [{ type: 'command', command: command('stop') }],
  };
}

/** Registration problems of an `agy-hooks` file, the shape `hookRegistration` gives. */
function agyRegistration(settings, spec) {
  const want = agyHooksEntry(spec);
  const have = isPlainObject(settings?.[spec.entry]) ? settings[spec.entry] : {};
  const problems = [];
  for (const { event, which } of AGY_EVENTS) {
    const wanted = { matcher: event === 'PreToolUse' ? spec.matcher : null, command: want[event] };
    if (!Array.isArray(have[event]) || !have[event].length) problems.push({ which, have: null, want: wanted });
    else if (!isDeepStrictEqual(have[event], want[event])) problems.push({ which, have: 'other', want: wanted });
  }
  return { ok: problems.length === 0, problems };
}

function agyInstall(settings, spec) {
  return { ...settings, [spec.entry]: agyHooksEntry(spec) };
}

/**
 * Every hook file mc keeps: `{ tool, dialect, path, spec }` for each tool that
 * declares `HOOKS` and either always has one (`always`) or is installed — its
 * launch spec resolves a binary. `installed` is injectable for a test.
 */
export function hookTargets({ env = process.env, home = homedir(), installed = (tool) => Boolean(adapterFor(tool).launchSpec?.().bin) } = {}) {
  const targets = [];
  for (const tool of toolsDeclaring('HOOKS')) {
    const spec = declared(tool, 'HOOKS');
    if (!spec) continue;
    let present = Boolean(spec.always);
    if (!present) { try { present = Boolean(installed(tool)); } catch { present = false; } }
    if (present) targets.push({ tool, dialect: spec.dialect, path: spec.file(env, home), spec });
  }
  return targets;
}

/** The registration state of one target's parsed file: `{ ok, problems }`. */
export function targetRegistration(target, settings) {
  return target.dialect === 'agy-hooks' ? agyRegistration(settings, target.spec) : hookRegistration(settings);
}

/** The target's file with mc's entry written, everything else as read. */
export function targetInstall(target, settings) {
  return target.dialect === 'agy-hooks' ? agyInstall(settings, target.spec) : installHooks(settings);
}

/** The file names for a target's drift, joined, or null when every installed tool's file is right. */
export function hookTargetsDrift(targets, readSettings) {
  const lines = [];
  for (const target of targets) {
    const settings = readSettings(target.path);
    if (!settings && !target.spec.always) { lines.push(`${target.tool}: hooks not registered`); continue; }
    if (!settings) continue;
    const drift = hookDrift(targetRegistration(target, settings));
    if (drift) lines.push(target.spec.always ? drift : `${target.tool}: ${drift}`);
  }
  return lines.length ? lines.join('; ') : null;
}

/** Candidate argument names an agy file tool carries its path under. */
const AGY_PATH_KEYS = Object.freeze(['AbsolutePath', 'TargetFile', 'FilePath', 'file_path', 'Path', 'path']);

/**
 * An agy hook's stdin as the Claude-shaped input the decisions read:
 * `{ tool_name, tool_input, cwd }`. `run_command` is `Bash`, the writers
 * `Write`/`Edit`, the readers `Read`; any other tool keeps its name, so no rule
 * of Claude's tools applies to it.
 */
export function agyHookInput(input) {
  const call = isPlainObject(input?.toolCall) ? input.toolCall : {};
  const args = isPlainObject(call.args) ? call.args : {};
  const path = AGY_PATH_KEYS.map((key) => args[key]).find((value) => typeof value === 'string' && value) || '';
  const cwd = typeof input?.cwd === 'string' && input.cwd ? input.cwd : null;
  const named = { run_command: 'Bash', write_file: 'Write', write_to_file: 'Write', edit_file: 'Edit', read_file: 'Read', view_file: 'Read' };
  const tool_name = named[call.name] || String(call.name || '');
  const tool_input = tool_name === 'Bash' ? { command: typeof args.CommandLine === 'string' ? args.CommandLine : '' }
    : ['Write', 'Edit', 'Read'].includes(tool_name) ? { file_path: path } : args;
  return { tool_name, tool_input, ...(cwd ? { cwd } : {}) };
}
