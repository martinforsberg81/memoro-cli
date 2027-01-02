# mc hooks — the session's state at start, and the mc verb before the raw tool

`mc hook session-start` and `mc hook pre-tool` answer Claude Code's
`SessionStart` and `PreToolUse` hooks. Martin asked for them on 2026-10-15:
"mc programmen ska vara första valet … minska antalet anrop som modellen
behöver göra … flytta mekaniska delar från modell till logik." The same day a
session had shown why, three ways:

- It started in a workarea (then `<work root>/plan/assistant`, before layout 2), so neither memoro's
  `CLAUDE.md` nor its `.claude/settings.json` was loaded.
- Its memoro worktree stood on a branch whose PR had merged and which was 1025
  commits behind `origin/main`; it read and measured that code for an hour.
- It used `git push`, `gh pr create`, `npm run ci`, `npm run dev:agent` and
  hand-written Playwright, because nothing it read named `mc publish`,
  `mc gate` or `mc shot`.

All three are facts git and mc already hold, so mc says them; the model does
not have to remember to ask.

## Where they are registered

In `~/.claude/settings.json`, not in a repository: a session that starts in a
workarea loads no repository settings, and that is the session that needs the
warning most.

```json
"hooks": {
  "SessionStart": [{ "hooks": [{ "type": "command", "command": "mc hook session-start 2>/dev/null || true" }] }],
  "PreToolUse": [{ "matcher": "Bash|Write|Read|Edit|MultiEdit|mcp__claude-in-chrome__.*", "hooks": [{ "type": "command", "command": "mc hook pre-tool 2>/dev/null || true" }] }],
  "Stop": [{ "hooks": [{ "type": "command", "command": "mc hook stop 2>/dev/null || true" }] }]
}
```

`mc hook install` writes the block above into that file, changing only the
entries whose command starts with one of those three mc hook forms;
every other entry is left as it is, and a file that is not JSON is refused and
left alone. `mc hook install --check` writes nothing and exits 1 when the
registration has drifted from the block, and the page's MC line names the drift
as `hooks: … · mc hook install`.

`Read` lets memoro's `block-sqlite-state.sh` answer the Read tool too. `Edit`
and `MultiEdit` are there so the goal-file refusal below sees them, and
`mcp__claude-in-chrome__.*` so the Chrome rule does. When the matcher changes,
`mc hook install` rewrites mc's entry in place (no second entry), and
`--check` reports the old matcher as drift until it has run.

### agy's hooks

agy (Antigravity CLI) has its own file and dialect: `~/.gemini/config/hooks.json`
(the tool's `HOOKS` declaration), shared with whatever else lives there, of
which mc keeps exactly one top-level entry, `mc`:

```json
"mc": {
  "SessionStart": [{ "type": "command", "command": "mc hook session-start --tool agy 2>/dev/null || true" }],
  "PreToolUse": [{ "matcher": "run_command|read_file|view_file|edit_file|write_file|write_to_file", "hooks": [{ "type": "command", "command": "mc hook pre-tool --tool agy 2>/dev/null || true" }] }],
  "Stop": [{ "type": "command", "command": "mc hook stop --tool agy 2>/dev/null || true" }]
}
```

`mc hook install` writes that entry, and no other key of the file, and the
Claude file above in the same run; a foreign entry or a file that is not JSON is
left as it is. `--tool agy` selects the dialect: agy's stdin carries
`{ toolCall: { name, args }, cwd }`, which mc reads as the Claude-shaped input
(`run_command` is Bash, `write_file` and `write_to_file` are Write,
`edit_file` is Edit, and `read_file` and `view_file` are Read). File tools
pass their path (such as `args.Path`) as `file_path`. The
same decisions below apply with the same answers, and a tool outside that
mapping keeps its name and meets no rule of Claude's. The hooks act only in mc
territory, as Claude's do. `--check` covers both files and exits 1 on drift in
either, and the page's MC line names the file's tool (`agy: …`); agy's file is
looked for only where agy is installed. The skills install with it
([mc-skills.md](mc-skills.md)).

`|| true` because a hook must never stand between a session and its work: an
mc that does not know the verb yet, or any failure, is silence. The verbs
themselves always exit 0 and print at most one JSON object.

## `mc hook session-start`

First it syncs mc's task skills into `~/.claude/skills/` and `~/.agents/skills/`
([mc-skills.md](mc-skills.md)); when that changed something, one line says
which. A sync that fails is silence, like everything else here. `mc hook
install` syncs them once too.

Reads the hook JSON (`cwd`) on stdin. Its first line names the session's role
and programme: `MC_ROLE` first, then `MC_GOAL`, then cwd
under the work root for a session opened by hand. A programme's directory,
`~/mc/programs/mc/`, names no role; a goal subtree names that goal's build session. See
[session identity](mc-roles.md#session-identity-is-not-only-an-instruction-argument).
When the role is unknown, the first line names the variables and cwd it checked.
This identity is printed even without a known repository.

The worktrees are the one `cwd` stands
in, or — in a workarea — each child directory that is a worktree of a
repository `defaultRepos` names, decided by the shared git directory. A child
without `.git` is passed over before git is asked: a session in `/tmp` stands
among tens of thousands of directories. For each,
from local refs only (no fetch, so it is instant): branch, behind and ahead of
`origin/main`, changed files, a live dev server from the `mc dev` inventory,
and how old `FETCH_HEAD` is. Warnings, each with the one command that answers
it:

| Condition | Warning |
| --- | --- |
| the branch tracked a remote branch that no longer resolves | its PR has merged — cut a new branch from `origin/main` |
| otherwise 50 or more commits behind `origin/main` | old code — cut a new branch unless this is the work in hand |
| on `main` or `master` | never commit here |
| origin fetched 24 h or more ago | the counts may be low — `git fetch origin` |
| `cwd` is outside the repositories | their `CLAUDE.md` was not loaded — read it first; their `PreToolUse` hooks are run by `mc hook pre-tool` |

Then the toolbox: one line per job, the verb first. The answer is
`{ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext } }`.
Repository state is omitted when no known worktree is found; role identity is
still printed.

## `mc hook pre-tool`

Acts only on mc's ground (under `workRoot()`, or in a worktree of a known
repository).

Before its own rules, pre-tool runs the `PreToolUse` hooks in
`.claude/settings.json` of every worktree `worktreesAt` finds at `cwd`, except
the one `$CLAUDE_PROJECT_DIR` names (Claude Code already ran that one's), with
`CLAUDE_PROJECT_DIR` set to that worktree and the hook JSON on stdin. A `deny`
on stdout or exit 2 is the answer, named by repository (`mc: memoro hook:
Blocked by …`). A session started in a plan directory or a workarea never
loaded those hooks itself, and memoro's are its data-access policy.

A `Bash` command is matched on its words:

| Command | Turned to |
| --- | --- |
| `gh pr create` | `mc publish` |
| `gh pr edit` | `mc publish` (on an open pull request each of `--title`, `--body-file`, `--base` edits only its own field) |
| `git push` | `mc publish` |
| `gh pr merge` without `--admin` | `mc merge <repo> <pr>` (the admin merge stays memoro's documented livelock fallback) |
| `git merge`, `git pull` or `git rebase` of `main` or `origin/main` | nothing: the head the branch has is proved and published, and the merger tests it against main once (`merge-main`). A named conflict, a landed change the work needs or a red only main's repair ends is written in LOG.md, and the command carries `MC_HOOK_ALLOW=1` ([mc-goals.md](mc-goals.md#integrating-main-into-a-goal)) |
| `npm run ci`, `npm test`, `npm run test` | `mc gate <files…>` — the whole suite is the nightly's (ruling 52) |
| `node --test …` | `mc gate <files…>`, which runs it in the gate lane |
| `npm ci`, `npm install` / `npm i` with no package | `npm run deps:ensure` in memoro (links to the per-lockfile cache); nothing in memoro-cli. `npm install <pkg>` and `--package-lock-only` pass |
| `npm run dev`, `npm run dev:agent` | `mc test dev --here --url`, or `mc shot dev` |

A `Write` whose content imports Playwright, to a path outside every known
repository, is turned to `mc shot dev … --measure`: a scratch measurement
script is the thing `mc shot` exists to replace, and when it cannot, the reason
is what mc should learn next. A repository's own Playwright code is left alone.

A Claude in Chrome call (`mcp__claude-in-chrome__*`) that sends the browser to a
server on this machine is turned to `mc shot dev <path> --keep` and
`mc shot next` (`chrome-dev`): a `navigate` or `tabs_create_mcp` whose `url`
host is `127.0.0.1`, `localhost` or `[::1]` (a URL without a scheme is read as
`http://`), or a `browser_batch` whose `actions` hold such a `navigate`.
Everything else in Chrome passes — a real site, a published artifact on
claude.ai, a screenshot or click in a tab already open. Measured 2026-10-24:
three sessions in ten days drove the dev server through Chrome, 76 calls, one
model turn each, because `mc shot` could not yet run JavaScript, wait longer
than 10 s, upload a file or keep a browser between calls. It can now (`--eval`,
`--timeout`, `--upload`, `--keep`, `mc shot next`), and each step answers with
the page, request, server and dialog errors in the same call. The escape is
`MC_HOOK_ALLOW=1` anywhere in the tool input — a `#MC_HOOK_ALLOW=1` fragment on
the URL — with the reason said, so what `mc shot` lacks is what mc learns next.

A `Write`, `Edit` or `MultiEdit` of GOAL.json under `~/mc/programs/` is
refused (`goal-file`): a goal changes through `mc goal set`, `criterion add`,
`criterion met`, `document add` and the other goal verbs. A relative
`file_path` is resolved against the session's cwd. There is no escape for
these tools. Bash commands writing GOAL.json by redirection, tee, sed -i,
move, copy, removal, truncate or install are caught by the corresponding
Bash rule; the usual `MC_HOOK_ALLOW=1` escape applies there. Codex has no
registered hook, so this catches mistakes, not intent.

A programme's record lives directly in a programme's directory. Files named
`PROGRAMME.json` anywhere under `~/mc/programs/` are guarded the same way with id `programme-file`: the file tools are refused with no
escape, the Bash rule has the `MC_HOOK_ALLOW=1` escape, and the reason names
the `mc programs create`, `record` or `state` verbs and `mc programs show`. GOAL.json
keeps `goal-file`.

Neither guard applies in Martin's interactive desk session (`MC_ROLE=martin`
without `MC_HEADLESS=1`): there everything may be done, including changing a
goal or programme record by hand where no verb does it (Martin, 2026-12-11:
"I interaktiva sessioner med mig ska allt kunna göras."). A headless session
in the martin role is guarded as any other.

The answer is a `deny` with the reason, which names the verb and the escape: a
command (or a written file) that contains `MC_HOOK_ALLOW=1` passes — a
`--force-with-lease` after rebasing a stack, a drag `mc shot` cannot do — and
the session says why.

### Test instructions

After repository hooks and the other pre-tool rules have allowed a call, the
first detected change to a `*.test.js` or `*.test.mjs` file is refused
(`test-instructions`), with this lead and both instructions in full:

> mc: before you change a test: the instructions for when and how tests exist follow. Read them, then make the change again.

The texts come from mc's canon: `tasks/writing-tests.md` and
`tasks/references/test-strategy.md`. A retry passes this rule; it remains
subject to the other hooks. The rule applies to Claude and agy, interactive
and headless, including the desk. Codex has no registered hook.

- File writes and edits are detected by their path. Shell detection covers
  redirection into a test, `tee`, in-place `sed` or `perl`, `mv`,
  `rm`, `truncate` (also through git where applicable), and `cp` to a
  test path. Writes made inside a script are not observed.
- Once per context: Claude's `session_id` (with `agent_id` for a subagent),
  or agy's `conversationId`. The two documents are read before an exclusive
  mark is created in `mcHome/test-instructions/`
  (normally `~/.memoro/mc/test-instructions/`). Marks are runtime state, not
  restored by backup. An earlier refusal does not consume the mark; further
  detected edits after the first refusal pass this rule, including calls
  in the same turn. `MC_HOOK_ALLOW=1` does not bypass this reminder.
- If the context has no session id, a document cannot be read, or the mark
  cannot be written, the hook lets the call through. This is a reminder, not
  a test-writing permission system or a guarantee of document comprehension.
  The review checks that each new or changed test's PR gives the fault it
  protects against and how it was seen to fail; no publish check judges it.

`src/mc/test-instructions.js` implements this rule; the hook tests are in
`tests/mc/hooks.test.js`.

**Headless.** In a session with `MC_HEADLESS=1` four acts are refused, and `MC_HOOK_ALLOW=1` does not pass them: `mc deploy` without `--dry-run` (`headless-deploy`), `mc merge` or `gh pr merge` with `--admin` (`headless-admin`), setting `CLAUDE_ALLOW_PROD_WRANGLER` (`headless-production-data`) and `mc test token --set|--rm` (`headless-credentials`). A rule matches a command the line would run — after `;`, `&&`, `||`, `|` or a newline, inside `$(…)`, backticks, `eval` or `sh -c`, behind `env`, `sudo` and the like — and never text inside another command's quoted argument or a here-document: a question, a log entry or a commit message may name the act. The refusal names the way forward, `mc ask <programme>/<goal> --reserved <act> --reason "…" --option … --recommend …` (no `--kind`: the flag is ignored). An `ask-reader` session, which `mc ask` launches headless in a read-only copy, meets the same four refusals and may run only `mc goal show|list|areas` and `mc ask answer` ([mc-jev.md](mc-jev.md), *The reader*). A line that cannot be parsed is matched as one string.

The runner's own retry of a repaired deploy ([`mc-deploy.md`](mc-deploy.md)) is not a session and these rules do not apply to it; the rules are unchanged, and `mc repo mend deploy <id> repaired --reason "…"`, the mend session's form, is no deploy and is never refused by `headless-deploy`.

The rules are `src/mc/hooks.js`, pure over a git runner and the inputs; the
door is `src/mc/commands/hook.js`; `tests/mc/hooks.test.js` holds both.

## `mc hook stop`

A goal review (`MC_ROLE=review-session:goal`, with MC_GOAL) cannot end while
the goal remains in review (its moves are `mc goal stage merge` and `mc goal stage desk`). A
goal that cannot be read does not hold the session. Other sessions are not held.
