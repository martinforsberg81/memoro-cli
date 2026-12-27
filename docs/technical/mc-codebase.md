# The memoro-cli codebase

Facts about this repository's own code that hold whoever works on it. How to
work — test, publish, merge, resolve a conflict, write a proposal — is not
here: it is the mc skill, `canon/SKILL.md` ([mc-skills.md](mc-skills.md)),
and what a role session is told is `canon/roles/` ([mc-roles.md](mc-roles.md)).
This file replaced `docs/coding-agent-protocol.md` on 2026-11-02 (goal
`agent-skills-text`), keeping its facts about the code and moving its working
rules into skills.

## What the repository is

`memoro-cli` ships one binary, `mc`, and is private: `npm publish` refuses it.
Node 22+, ESM, `node --test`. `mc` runs Martin's coding work: one page (bare
`mc`), plans and goals under `~/mc/programs/`, a runner that takes their work
in fresh headless sessions, and one door that work lands through. It is built
for that one user (D-0205); a feature that does not serve it does not belong
here.

`src/` used to be mostly a session manager — a registry, a broker, a PTY host,
managed providers, cloud runtimes — 71 % of it unreachable from the page and
its verbs when measured on 2026-08-29. `mc-cut` removed it on 2026-09-03; what
survives that no verb reaches, and why, is [mc-cut.md](mc-cut.md). Do not
assume a module is live because it exists: `npm run reach` answers that, and
its last row should read `0%`.

- Two commands (`package.json` `bin`): `mc` → `src/mc-cli.js`, the page and its
  verbs, falling through to `src/bin-mc.js`, whose whole table is `mc vault`;
  and read-only `mc-admin` → `src/mc-admin-cli.js`, which delegates its fixed
  dashboard child through `mc keys run` (see [mc-admin](mc-admin.md)). The
  `memoro` and `memoro-cli` binaries went with ruling 24.
- `docs/plans/` holds only the custody design `mc vault` still implements
  ([mc-custody.md](../plans/mc-custody.md), [vault-import.md](../plans/vault-import.md)).
  Nothing there is an instruction.

## Code conventions

- A new subcommand is `src/mc/commands/<name>.js`, added to `VERB_MODULES` in
  `src/mc-verbs.js` (the dispatcher called by `src/mc-cli.js`) — not `src/bin-mc.js`.
- `src/mc/` holds mc's subsystems; `src/vault/` is the vault engine, the one
  subsystem kept without a verb reaching all of it.
- Cold start matters: `mc` is typed constantly, so a verb's module is imported
  when it is routed to, never at load.
- Test strategy and construction: read the mc task reference (source:
  [`canon/tasks/writing-tests.md`](../../canon/tasks/writing-tests.md)).
  Test authority is assigned by the canonical session roles.
- Tests mirror `src/` under `tests/`. Routine suites model Git through
  `tests/_isolate-home.mjs` and `tests/mc/_helpers/fake-git.js` instead of
  making repeated real Git calls. Martin clarified on 2026-11-09 that this
  policy removes unnecessary process cost, not meaningful proof of Git's own
  behaviour. A model proves mc's decisions against modeled answers; it
  cannot prove Git's merge, conflict, hook or worktree semantics.
  When a goal explicitly commissions such proof, use a bounded isolated
  local-Git fixture and record its calls, wall time and results separately.
  The current gate harness still models Git and refuses real Git; run the
  commissioned independent probe outside that harness, with scratch-only
  repositories, `MC_HOME` and `MC_WORK_ROOT`, and no network or live state.
  This does not authorize repeated real-Git fixtures across routine suites,
  a new integration lane or an incidental change to the shared harness.
- `src/adapters/index.js` is the launch adapter every verb that starts a tool
  goes through (`resolveLaunch`), so no verb spells out `claude` or `codex`.
- No `src/mc/` module compares a tool's name, holds a list of tools or keys a
  map by tool: what differs between tools is a named capability the adapter
  declares, and `src/mc/` asks the registry (`src/adapters/index.js`) through
  `declared`, `requireCapability`, `toolsDeclaring`/`toolsWith`, `idsWith`,
  `implementedTools`, `processNames`, `billingProviders`/`apiProviders`,
  `providerPriorities`, `adapterOfProvider`, `canonicalToolId`,
  `toolShortName` and `resolveLaunch` (a module every verb loads, such as the
  flag scanner, reads `implementedShortNames` from `src/adapters/names.js`,
  the registry's name tables, which load no adapter). A launching, billing, routing or acting
  seam refuses a tool that does not declare the capability, with an error that
  names the tool and the capability (`requireCapability`); a reading seam gives
  *unknown* (null, `-` or no match) and never guesses another tool's answer.
  Where an implementation lives in `src/mc/`, it is keyed by a mechanism name
  the adapter declares (`claude-stream`, `codex-session`, `tty`, `socket` …),
  never by tool name or id; an adapter imports only from `src/lib` and
  `./_materialise.js`. A tool is added by one adapter, its entry in
  `src/adapters/names.js` and its import in `src/adapters/index.js` (the registry
  refuses to load when the tables and the adapters disagree). The only exemptions are the provider implementation
  modules (`claude-background.js`, `claude-capacity.js`, `claude-trust.js`,
  `codex-capacity.js`, `codex-rpc.js`, `codex-sessions.js`, `agy-capacity.js`,
  `hooks.js`),
  `tidyRoots` in `tidy.js`, and the `BACKGROUND_REFUSALS.tool` text, which names the tools from the registry.
- Don't add a verb nothing reaches, or leave a module nothing reaches. Don't
  import a wrapper without checking that it loads (PR #28). Don't print to
  stdout in a way that breaks `--json` consumers. Don't add `--non-interactive`
  to a command that already is.

**A reason says what was measured, not what was inferred.** Every refusal,
verdict and status line mc prints is read as a fact by somebody who cannot see
what it read, so the sentence claims exactly what the reading supports. The
case that set the rule (2026-08-22): the wake guard read text after the prompt
mark and said *there is already something in its prompt*, but a pane redraws
old orders there; it now says *something is drawn in its prompt — a draft, or
a ghost only a wake can tell apart*. When a reading is uncertain, say
*unknown* or *drawn*, never the confident neighbour of what you know.

## Shared documents and the changelog

Every pull request here used to write one entry in `CHANGELOG.md` and one row
in `docs/mc-command-matrix.md`, so any two conflicted on every gate round
(#366–#368, 2026-08-22). A pull request adds a fragment,
`changelog.d/<topic>.md` (see `changelog.d/README.md`), and never touches the
Unreleased section; `node scripts/changelog-fold.js` folds them at release.
Another shared document (`docs/mc-command-matrix.md`) changes in a final
commit that touches nothing else.

The exception: a pull request whose every file is under `docs/` adds no
fragment. `changelog.d` records changes to mc, and a fact written into a page
under `docs/` (the manager's curation of the area pages, for one) is not one;
the merger's docs form takes only such a pull request
(`src/mc/commands/merge.js`, [mc-merge.md](mc-merge.md)). A pull request that
changes anything outside `docs/` still adds its fragment.

## The door to main

Ordinary `mc merge <repo> <pr>` jobs run `runMergeRound` in
`src/mc/repo-gate.js`; that route does not land a red round
(`src/mc/repo-merge.js`). Red is a set of failing test names against a ratchet
floor (`src/mc/tap-red.js`, `src/mc/red-ratchet.js`), never a count, so a
standing red name does not block an unrelated change and a new one does.

Goal jobs take the same measured round: `mc goal stage merge` queues the
session’s decision in `src/mc/merger.js`. The round reuses its whole-selection
receipt (exact or delta), measures the rest and pins the squash to the measured head.
Before that decision, review, finish or mend must complete the affected-selection
measurement required by the canonical
[publish-and-merge task](../../canon/tasks/publish-and-merge.md).
See [mc-merge.md](mc-merge.md) for the landing contract and bookkeeping.

## Credential boundary (normative)

Treat the coding agent and every model-directed surface as adversarial: the
model context and tool results; commands and child processes it directs; their
files, mounts, environment, argv, streams and history; process, socket and
`/proc` inspection; PTY output; logs, errors, status, transcripts and browser
payloads; and any helper an agent can repurpose as a credential proxy. The
explicitly approved `mc keys run` interface is a trust exception for scripts
and dependencies invoked through it, not a sandbox or a trust grant to other
session-directed executors.

- No raw secret, login artifact, provider token, CRK, DEK, recovery material or
  reusable credential authority may enter the adversarial domain. `mc keys run`
  is the approved exception that delivers the shared dotenv entries to trusted
  Node scripts and their dependencies, as documented below. No other command,
  debug surface, fixture, adapter, environment variable or repo file may make
  one available to the adversarial domain.
- `mc vault`, custody administration, device and keychain access and provider
  transports are trusted subsystems outside it. The model gets only opaque
  handles, bounded typed operations and redacted results, and cannot choose an
  arbitrary secret, destination, command or request body through them.
  `mc vault get` and `mc vault bind` refuse for this reason.
- `0600`, hooks, redaction, environment scrubbing, TTLs and shredding are
  defence in depth, never the boundary. The boundary is enforced separation of
  principals, namespaces, mounts, process inspection, sockets, IPC and egress.
- Script and dev-server credentials reach project code through `mc keys run`
  or `mc keys serve`, using the shared dotenv source and trusted project code.
  The script or server and its imports
  receive all entries in their child environment; there are no per-script
  declarations or source-closure checks. Output filtering is accidental-output
  protection, not a sandbox, and same-user processes are not isolated. Values
  do not enter the parent/session environment or audit records
  ([mc-keys.md](mc-keys.md)). This is separate from Memoro vault custody and
  does not weaken C1 or production/admin boundaries.
- A tool that cannot keep its credential out of the model-directed executor is
  unsupported for managed bootstrap and fails closed: no fallback to
  interactive login, a tool-home auth file, a generic token or dotenv.
- GitHub credentials are not vault material. A session uses the machine's
  `git` and `gh`, never reads or prints `gh auth token` or any token the
  helper holds, and never puts one in argv, the session environment, output,
  logs or a PR body.

## GitHub identity on mc-server

The server uses the owner's installed GitHub App `memoro-mc-server`
(App ID 6389288) rather than a second person account. The installed
permissions are Contents, Pull requests, Workflows, Actions, Commit
statuses and Issues (write), Metadata (read), on `memoro`, `memoro-cli`
and `mc-state` (the hourly state backup). The app cannot administer the
repositories, environments, rules or secrets and is not on the bypass list
for the protected `release-*` tags. It can write code and mark it tested,
not publish a protected tag on Martin's behalf.

`mc gh-app on|off|status` controls the host sign-in independently of the
release switch. Use the installed mc for activation, not a goal worktree:
the shim records the token script's path. Before activation the machine's
old login is unchanged. `on` first obtains a valid installation token,
then installs the `gh` shim under `~/.memoro/github-app/bin`, resets
GitHub's global HTTPS credential helper to that shim's
`gh auth git-credential`, and points `~/.local/bin/gh` to it. This link is
used by interactive and login shells too; a PATH entry private to mc is not
sufficient. Even long-running sessions obtain the current token on each
new git or gh call. Existing explicitly supplied GH_TOKEN/GITHUB_TOKEN is
respected by the shim for a caller with its own authority; do not supply a
personal token to bypass the boundary.

`src/mc/github-app.js` and `github-app-token.js` select the newest PEM in
`~/.memoro/github-app/`, sign the short app assertion and request the
installation token from GitHub. It lasts about one hour; a cached token
(`token.json`, mode 0600) is reused only for the same key with more than ten
minutes remaining. The token goes into the one real gh child's environment,
not the session's environment or arguments. Git receives it through the
credential protocol. The credential cache is not vault custody, and this
is a separation of release permissions, not an isolation guarantee against
all same-user inspection.

`mc gh-app status` checks the current key against GitHub and checks that
the link and helper still point to the app; it prints no token. `on` can
reinstall displaced wiring. The runner's existing GitHub backoff still
applies during outage; the page's GitHub line for a refused installation
key reads `app key refused` — `put a new key in ~/.memoro/github-app/`.
Do not use `gh auth login -h github.com` on mc-server: Martin's login was
removed there on 2026-12-27, since it could make a release tag.
`off` restores the prior link/helper and removes the cached app token;
it does not recreate the removed personal login, so on mc-server `off`
leaves git and `gh` signed in as nobody.

Pull requests and comments made by the server are the app's. Goal-branch
commits keep Martin's Git author identity. The normal GitHub squash merge
names the app (the PR opener) as author with Martin as co-author; no second
merge path or impersonation is used. Fake GitHub tests in
`tests/mc/github-app.test.js` and `tests/mc/run.test.js` cover renewal for git
and gh, switch-off, refusal and runner diagnosis without exposing tokens.

## Critical paths

- `src/mc/repo-gate.js`, `src/mc/repo-merge.js` — the only door code lands
  through. A bug lands a red tree, or lands it on the wrong base.
- `src/mc/run.js`, `src/mc/run-plan.js` — the runner, spending unattended
  sessions on what these decide, in two repositories at once.
- `src/mc/goals.js`, `src/mc/commands/goal.js` — validated goal records,
  criteria, phases and forward-only stage moves.
- `src/mc/work-area.js`, `src/mc/goal-archive.js`, `src/mc/tidy.js` —
  destructive worktree, branch and directory work under exact checks.
- `src/mc/push-guard.js`, `src/mc/branch-landed.js` — what stops a push over
  work that has landed.
- `src/vault/engine/` — the secret store: client-side crypto, custody, the C1
  lease. `src/lib/device-flow.js`, `src/lib/keychain.js`,
  `src/lib/auth-accounts.js` — token issuance and the keychain account names
  (`memoro-api-token`), kept so no stored token is orphaned.

## What each tool reads

mc writes no instruction file. A role reaches a session it launches as a launch
argument — `--append-system-prompt` for Claude, `-c instructions=` for Codex
(`src/mc/portrait.js`) — with no `CLAUDE.md`, `AGENTS.md` or memory loaded
beside it. A session opened by hand reads the repository's `CLAUDE.md` (Claude
Code) or `AGENTS.md` (Codex), and both tools read mc's installed skills. A
conversation's tool is chosen when it starts and cannot switch in place.
