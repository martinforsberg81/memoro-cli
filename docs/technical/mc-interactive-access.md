# One execution boundary for interactive mc sessions

`mc martin` and other interactive roles use `src/mc/work-open.js`
for foreground, background, resumed and replaced conversations. All paths pass
through `interactiveAccessOptions` in `src/mc/interactive-access.js` and the
tool's `launchSpec().args()`.

## Tool-neutral contract

An mc coding session runs on the host, with access to the repository, mc state
and the processes its normal tools require, including `mc shot` and `mc dev`.
The adapter must declare `executionAccess: 'host'` and implement that contract.
An adapter that cannot honor it is refused before launch, not silently run with
a different access boundary. Planned, unimplemented tools remain unsupported.

Codex renders the common contract as `--sandbox danger-full-access`. Claude
already runs on the host and needs no additional execution flag. For every
role but the desk, approval policies remain independent: mc adds neither
approval bypass nor an automatic escalation after failure. Headless runner
access is unchanged.

## The desk runs unrestricted

A `mc martin` session, new or resumed, foreground or background, runs with no
approval prompt and no permission classifier: "Allting ska vara tillåtet från
en mc martin session." (Martin, 2026-12-03, after the auto-mode classifier of a
background desk session refused a deploy and the production acts he had
ordered). `work-open.js` passes `unrestricted` to `interactiveAccessOptions`
when the launching role is `martin` (`UNRESTRICTED_ROLE`), which adds
`approval: 'never'`. Each adapter renders it as its own bypass:

- Claude: `--permission-mode acceptEdits`, the same as every other interactive
  Claude launch and the runner. What stopped the desk was not a prompt but auto
  mode's classifier, which refuses commands past both `~/.claude/settings.json`'s
  allow list and Martin's explicit word ("Problemet var inte 'utan att fråga',
  problemet var att det spärrades efter mitt uttryckliga ok.", Martin,
  2026-12-03). No mc session runs in auto mode ("Vi vill inte ha auto-läget
  på."). With Bash allowed in the settings, acceptEdits stops nothing he has
  said yes to. `bypassPermissions` is not used: a background launch with it is
  refused until its disclaimer has been accepted interactively.
- Codex: `--ask-for-approval never`, beside `--sandbox danger-full-access`.
  A remote resume carries no access flags, so a loaded thread keeps its policy.
- agy: `--dangerously-skip-permissions`.

No other role gets it. A session already running keeps the mode it was
launched with, so the change reaches the desk at its next launch or resume.

Normal commands suffice: `mc martin`. The temporary
`MC_CODEX_WORKSPACE` switch introduced in #1152 is removed and has no effect.
This replaces that per-tool opt-in design, following
`mc-tool-neutral-execution-access`. It does not edit user configuration or widen
the current session. External managed-launcher restrictions remain authoritative.
New or resumed sessions launched by the updated mc receive the contract.

`src/mc/interactive-workspace.js` still resolves the operational directories:
area, workRoot, mcHome, known repositories' shared Git directories and current
worktree Git common directory. The Codex adapter renders these as `--add-dir`
options before the prompt or resumed session ID.

## Startup refusals

If the host denies creation of the planning area, Martin desk or private
Codex or Claude session directory, the entrance exits 1 and names the denied
operation and the directory whose permissions to check. When a private
directory's name has not been allocated, the diagnostic names its parent.
Provider approvals and provider-reported
sandbox setup errors keep their own messages.

The [configured Codex client](mc-server.md#codex-client) also checks the
forwarded socket before opening the terminal view.

## Evidence

`tests/mc/interactive-workspace.test.js` covers both repository layouts, a real
linked worktree, adapter contract admission, and new/resumed/replaced launches.
`tests/mc/work-open.test.js` retains Claude launch coverage. These tests intercept
launches; they do not claim browser execution.

Browser validation uses `mc shot dev` / `mc dev open`, including kept-session
next/close. The haptic proof measures requests and timing through mc shot. A Mac
browser does not prove physical iPhone vibration or sensation.
