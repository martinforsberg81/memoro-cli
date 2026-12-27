# mc command and support matrix

**Status:** current · 2026-11-04 · derived from `src/mc-cli.js` and `src/bin-mc.js`

mc manages coding work on a machine. It does not require a Git repository: a
repository is one thing a workspace may happen to be, alongside a worktree, a
checkout, or an ordinary directory.

The dispatch table is `src/mc-verbs.js`, called by `src/mc-cli.js`;
`src/bin-mc.js` supplies the vault capability. This matrix describes the
current page and commands, not the removed session manager.

---


## Who uses a verb

Each current command row names its caller. **Person** means Martin at the
terminal, not an instruction for the session reading this table. In particular,
`mc martin` opens the desk, an interactive session;
`mc run start/stop` controls the headless runner. A session never runs one to
start itself. The runner cuts a ready order into goals by code, and the desk writes a goal by hand through `mc goal`; no session plans.
The runner starts a repair build session for a goal a review rejected and a mend session only for a merge failure, a red merge (Martin, 2026-11-07; merge-only, 2026-11-08). **Session / person** serves both; the session's role still bounds its work.
**Runner / person** is orchestration, not a build session's next action. These
labels explain the existing roles; they do not grant new authority.

## Work — the current model

The page and the two surfaces that print it are described in full in
[`docs/technical/mc-ui.md`](technical/mc-ui.md) — what each section says,
which file every fact comes from, and why there is no third surface.

A goal is GOAL.json, LOG.md and, from its first use, one worktree per repository
under `~/mc/programs/<programme>/goals/<goal>/`, on `goal/<goal>`. Its stages move
forward and its status is ready or blocked. Phases order work across a programme.
Projects went on 2026-11-03; see [mc-goals.md § From a project](technical/mc-goals.md#from-a-project).

| Command | Does |
|---|---|
| `mc` | **Session / person**: The [page](technical/mc-ui.md#the-sections) opens on FOR YOU, STUCK and HORIZONS; a number opens a horizon, a programme or a goal, `o` or `a` the operations view and `m` the maintenance view. See [the menu](technical/mc-ui.md#the-menu) for the other keys. Piped output prints once without escapes. `--json` carries the drawing's data; `--fresh` asks GitHub, `--offline` skips network reads. |
| `mc tidy [--apply] [--json] [--days <n>]` | **Person**: What mc may remove, per root of ruling 39, written to `~/mc/runner/tidy/<stamp>.json` first — every target and keep with its rule; `--apply` removes only that file's targets, each re-checked. `--days` (default 14, at least 1) is how old a loose transcript must be. Rule C removes `mc shot --compare` trees under `~/.memoro/mc/compare/` unused for a day with no dev server, by `git worktree remove` in their repository. Rule K removes gate, gate-cache and selection directories whose repository slug no repository mc knows has, and rule A gate-cache entries unused for 14 days. With the runtime up, it also prunes Docker images unused for three days (never the build cache), and never starts the runtime to do so. |
| `mc tidy --docker [--apply] [--json]` | **Person**: Docker only: the dry run shows what `docker system df` calls reclaimable, and `--apply` prunes images unused for three days. `--apply` starts OrbStack or Docker Desktop if it is down, through `mc docker ensure`'s lease, and releases the lease afterwards. |
| `mc layout [--json]` | **Session / person**: Layout 1 or 2 and three roots: programme directories, old execution areas and dependency-update areas. No register root. The one-time migration is retired. See [mc-layout.md](technical/mc-layout.md). |
| `mc repos [--json]` | **Session / person**: Each of mc's two repositories (`repos.js`): `bare` or `primary`, its git directory, the checkout mc serves (`self/<name>` or the primary), and its linked worktrees. Layout 1 is `primary checkouts`; a machine with some of each is `half moved`. |
| `mc roles list \| show <role>` | **Session / person**: The defined roles, read from their files. |
| `mc roles check [<role>]` | **Session / person**: What a launch would hand a session for that role **today** — profile, `_common.md` and the overlay with its includes expanded, exactly as `instructionsFor` joins them — and, against it, the digests every live session recorded when it started. A session running a role file that has been edited since is named by pid. Without a role it checks every live session against the role each one names. `--json`. |
| `mc deploy [--from-main] [--dry-run] [--follow]`, `mc deploy --move` | **Person**: Ships the version the branch `production` holds, asking nothing; when that is not tested, or a move is in progress, it stands on a move until the runner ships what the move tested. `--from-main` moves main to `production` first; `--move` does only that and ships nothing. The suites and the rehearsal before the deployer are a detached preparation that a second `mc deploy` joins. Read-only preview/follow may be used by a session; no session initiates a deploy without Martin's instruction. |
| `mc deploy take-back [--dry-run] [--despite "<reason>"] [--json]`; `mc deploy take-back --end <started> --reason "…"` | **Person**: Takes the last deployed release back to the version live before it (memoro's `scripts/release/take-back.mjs`, mc calls no Wrangler), red or not; a release read as one that cannot be taken back is refused without `--despite`. Exit 0 every Worker taken back, 1 ran and did not finish, 2 refused. `--end` ends the desk entry of a red release the runner did not take back. A session may read it with `--dry-run`; it never takes a release back (`headless-deploy`, `headless-take-back`). |
| `mc goal new <p>/<g> --repo <r>[,<r>] --class fast\|large --title "…" [--phase <n>] [--stage draft] [--structure 1\|2]` | **Session / person**: Makes a goal, version 2 (numbered parts) unless `--structure 1` asks for version 1 (goal and contract prose): `GOAL.json` (a skeleton: the title, no criterion yet) and `LOG.md` under `~/mc/programs/<p>/goals/<g>/`. No worktree: the runner makes each repository's worktree on `goal/<g>`, from `origin/main`, at the goal's first session. Fetches first; refuses a goal that exists or a repository mc does not know. It always starts in stage draft (`--stage build` exits 2; the stage was named plan until 2026-11-07) and phase `<n>`, 1 by default; a phase more than one past the programme's highest is refused. See [`docs/technical/mc-goals.md`](technical/mc-goals.md). |
| `mc goal plan-review <p>/<g> [--avoid <tool>:<model>]` | **Plan / person**: A fresh session reads a draft goal against its questions and writes `PLAN-REVIEW.md`; exit 0 OK, 1 not OK, 2 refused. Up to 20 minutes. `mc goal plan-review <p>/<g> verdict ok\|not-ok` is the reader's last act, with its token. See [`docs/technical/mc-goals.md`](technical/mc-goals.md#plan-review). |
| `mc goal set <p>/<g> title\|goal\|contract\|out-of-scope --text "…"` | **Plan / person**: Replaces that field of `GOAL.json`; a blank line parts paragraphs. Every write is validated, and an invalid one is refused unwritten. |
| `mc goal set <p>/<g> title\|aim\|outcome\|latitude\|protection --text "…"` | **Plan / person**: Replaces that part of a version 2 goal (what `mc goal new` makes). |
| `mc goal item add\|set\|remove <p>/<g> …` | **Plan / person**: Adds, changes or removes an item (problem, premise, decision, change, preserve, risk, out-of-scope) of a version 2 goal; `add` prints its id, which is never given twice. A build, review or mend session is refused, as is the learning role on every goal. |
| `mc goal obligation set\|remove <p>/<g> <area> …` | **Plan / person**: Writes or removes the goal's obligation for one rule area (version 2). |
| `mc goal document add <p>/<g> --label "…" --path "…"` | **Plan / person**: Appends a document the goal sends its reader to. |
| `mc goal criterion add <p>/<g> --criterion "…" --check "…" [--evidence "…"]` | **Plan / person**: Appends a success criterion, not met; one without a check is refused. |
| `mc goal criterion met [<p>/<g>] <n> [--evidence "…" \| --evidence-file <path\|->]` | **Session / person**: Records that criterion `<n>` holds, after its check was run at the current head, with the heads of the goal's worktrees, the evidence, tool, model and time in `.evidence.json` (no LOG.md entry). A build session is refused on a dirty or absent worktree and, on a version 2 goal, without evidence; a person or plan is not. |
| `mc goal criterion unmet [<p>/<g>] <n>` | **Session / person**: Takes the mark back and drops its record. A session cannot set `review` while one is unmet, and the merger does not land the goal. |
| `mc goal evidence [<p>/<g>] <id> --text "…" \| --file <path\|->` | **Build / person / plan / decision / interactive Martin**: Records the evidence for a preserve item (`V1`) or a touched obligation (its area) in `.evidence.json`, with the heads of the worktrees; an unknown id is refused and the ids listed; no LOG.md entry. A review, mend, plan-review, desk-prepare and learning session is refused. A build session's move to review needs a record for every criterion at the current, published head of every worktree and for every preserve item and touched obligation. |
| `mc goal convert [<p>]` | **Plan / person**: Turns every goal still written in markdown, outside `goals/.archive/`, into `GOAL.json` and removes the markdown; a goal in `review` or `done` gets its criteria met. |
| `mc goal phase [<p>/<g>] <n>` | **Session / person**: Moves the goal to phase `<n>` (at most one past the programme's highest) and renumbers the programme's phases so they run 1, 2, … with no holes. In a programme whose record states its phases the goal takes the dependencies of the phase it arrives in, and a move that would leave a phase another waits for with no goal is refused (exit 2). The runner starts no goal in a phase while a goal in a lower phase is not done or dropped, or, in a stated programme, while a goal in a phase it is stated to wait for is. |
| `mc goal log [<p>/<g>] [--done "…"] [--comment "…"] [--next "…"] [--stage <stage>] [--status ready\|blocked\|Martin]` | **Session / person**: Append a LOG.md entry tagged with MC_TOOL and MC_MODEL, optionally setting stage or status subject to the role's forward-move rules. Defaults to MC_GOAL. |
| `mc goal blocked\|ready [<p>/<g>] [--reason "…"]` | **Session / person**: Set status and log the reason; stage is unchanged. In merge, blocked wakes a mend session to requeue the merge; before merge, blocked wakes nothing and the runner reconciles it to Martin. A goal waits for Martin (status `Martin`, which wakes nothing) only for a reserved act (`mc ask --reserved`) or a goal defect (`mc goal defect`). Ready does not override a lower unfinished phase. |
| `mc goal stage [<p>/<g>] draft\|build\|review\|merge\|done\|dropped [--reason "…"]` | **Role-bounded session / person**: Move stage forward and log it. Out of draft needs a complete goal and an OK plan review of its current text (not for dropped). Build may move to review only with all criteria met; review writes REVIEW.md in its fixed form, then chooses merge for every registered PR (all lines OK) or build for up to two repairs (a NOT OK line), then automatic decision on another failed verdict; `finish` is refused; a mend session moves no stage and requeues merge with `stage merge`. Merge executes that decision without further checks and sets done after all land. See [mc-goals.md](technical/mc-goals.md). |
| `mc goal done [<p>/<g>] [--reason "…"]` | **Person / plan**: Set stage done by hand; normally the merger or settlement pass does this once the carried work lands. |
| `mc goal drop [<p>/<g>] --reason "…"` | **Person / plan**: Let the goal go without landing, stage dropped. It holds no later phase back and can be archived. |
| `mc goal pr <p>/<g> <repo>#<n>…` | **Session / person**: The pull requests named carry the goal (its `prs`); the merger or the runner sets it `done` when every one has landed. For work `mc publish` did not write there. See [`docs/technical/mc-goals.md`](technical/mc-goals.md#done-when-its-work-has-landed). |
| `mc goal archive <p>/<g>… \| <p> \| --all` | **Person / runner**: Archive done or dropped goals (`--all`: every programme's) to `goals/.archive/`, removing worktrees and local branches and appending `goals/goal_log.md`. Refuse a goal a live session owns, uncommitted work, open PRs, unreadable forge state and unpushed commits on a dropped branch, naming each refusal; renumber phases. The runner archives done goals at its next pass by the same checks. |
| `mc goal show <p>/<g>` | **Session / person**: The brief with criteria and checks, phase, stage · status, recent log and each worktree's changed files and commits. |
| `mc goal list [<p>]` | **Session / person**: Goals grouped by phase, with the phase in progress (a stated programme: `done`, `in progress` or `waiting`, each with the phases it waits for; an invalid record says `record invalid — no phase is open`), stage · status, criteria, repositories, sessions and last Next. |
| `mc goal areas <repo>\|<p>/<g> [--at <rev>]` | **Session / person**: The areas a repository declares in `.mc/areas.json` (at `origin/main`, or `--at`), each with its page (`(missing)` when not in the revision); a source area is shown as a source that asks no stand. For a goal, its repositories' areas with the goal's stand for each rule area. A repository without the file prints one line saying so. See [`docs/technical/mc-goals.md`](technical/mc-goals.md#rule-areas). |
| `mc programs list [--json]` | **Session / person**: Every programme, one line each, sorted by name: active (at least one goal, of any status) or dormant, its repositories, goal status rollup and goal count. The list shares its sources and collector with the [page's programme views](technical/mc-ui.md#programmes-and-their-archive). `--json` prints the same as data. A programme whose directory holds a `PROGRAMME.json` is listed (dormant) before its first goal; its line ends with `record open · horizon <slug>`, `record open · no horizon` or `record invalid`, and `--json` gives every programme a `record` key (`null` without a record). `mc programs` alone prints the usage. |
| `mc programs create <programme> --end "…" [--horizon <slug> \| --area <repo>/<id>] [--from-proposal <path>]` | **Person / interactive Martin**. Creates an ordinary draft with its programme page. An area proposal is checked and claimed under the shared programme lock. An already ordered source returns its programme. |
| `mc programs review <programme>` | **Interactive Martin / assigned repair author**. Reads the programme independently. For repair, a valid current reading records a receipt for the exact order and its binding inputs. Ordinary reading remains advisory. |
| `mc programs release <programme>` · `mc programs repair-stop <programme> --title <text> --summary <text> [--item <id>]` | **Assigned repair author**. Releases only a current draft with a valid review and no findings, or records a scope stop at the desk. |
| `mc programs disposition <programme> decline\|return\|takeover --reason <text>` | **Interactive Martin** records the scope decision. |
| `mc programs record <programme> --end "…" [--horizon <slug>]` | **Person / interactive Martin / manager**: Gives an existing programme directory without a record its `PROGRAMME.json`; touches nothing else. Refuses a missing directory or an existing record (exit 1, never replaced), the same bad requests and roles as `create` (exit 2). |
| `mc programs after <programme> <phase> <phase>… \| --none` | **Person / interactive Martin / manager**: States that the first phase of a stated programme (`"phases": {"order": "stated"}`, which `create` writes and `record` does not) waits for the phases after it, replacing what it waited for; `--none` removes it. Answers `mc: <programme> · phase <n> · after phase <m>[, <m>…]` or `… · waits for no phase`. Refuses a call that is malformed, a phase that is not a whole number from 1, the phase itself, and any other role or a build session (exit 2); and a missing directory, a programme with no record or not stated, an invalid record, a phase with no goal that parses and a cycle (exit 1). Nothing is written when it refuses. See [`docs/technical/mc-goals.md`](technical/mc-goals.md#stated-order). |
| `mc programs archive <programme>` | **Person / interactive Martin**: Ends a programme only after unfinished goals and held work are resolved: `docs/project/<programme>/` leaves main and the programme's directory moves to `~/mc/archive/programs/`. Every other session, and the headless Martin role, is refused (exit 1). See [Archiving a programme](technical/mc-plan.md#archiving-a-programme). |
| `mc programs show <programme> [--json]` | **Any session / person**: Prints the programme's record (horizon, end, state, created and by whom), or says it has none; `--json` prints `{ name, record }`. A record that does not validate is printed as its problems, exit 1. |
| `mc run [--once] [--no-merge] [--idle-sleep <s>] [--no-caffeinate]` | **Runner / person**: Fresh headless goal sessions — build (a repair build after a rejection), review and mend, never plan: the mend of a red merge first, then a repair build, then review, then an ordinary build; longest waiting first within rank and subject to repository fairness and programme phases. One total lane count covers every kind and repository. `--once` runs one session without chores. See [mc-run.md](technical/mc-run.md). |
| `mc run lanes [<n>]` | **Person / runner configuration**: Read or set the total headless session count (1 to 16), across every repository and kind. Read live; sessions above a reduced count finish before their lanes leave. |
| `mc run --billing` | **Session / person**: Read-only billing status for Claude and Codex: plan usage and whether each provider’s next session uses its plan or API reserve. Plans run through 100%; provider refusal also selects the API reserve. `mc run billing` is the same command. |
| `mc run start [same flags]` | **Runner / person**: The same runner, in the background, stdout and stderr appended to `~/mc/runner/log/runner.log`. Removes the `STOP` the last stop wrote; a stopping runner hands over immediately, while its in-flight sessions finish. An already running runner is not started twice. |
| `mc run stop [--force]` | **Runner / person**: Without `--force`, writes `~/mc/runner/STOP`: each session in flight finishes and the runner exits, abandoning none. With it, the runner ends now — `SIGTERM` to its process group, `SIGKILL` two seconds later — taking the headless session under it, and then removing the `runner.json` and `current-<repo>.json` a killed runner never gets to remove itself. |
| `mc run --update` | **Runner / person**: Writes `~/mc/runner/UPDATE`. The runner fast-forwards the checkout mc runs from and starts its successor immediately; its old process finishes the sessions it holds and exits. The merger and watcher hand over at their next safe points. It exists because Node reads its module graph once at process start: a runner that has merged improvements to itself is still running the code it started with. |
| `mc repo status [repo]` | **Session / person**: One repository seen whole: main, open pull requests with how far behind main each is, the work areas standing on it, and the source-linked installation's drift. `--json`, `--offline`. |
| `mc repo watch start \| stop \| status` | **Runner / person**: The background process that keeps that answer fresh. `--interval <seconds>` on start; `--json` on status. |
| `mc repo claim <repo> "<what for>"` | **Session / person**: Hold the gate round on a repository. Refused if someone else holds it. |
| `mc repo release <repo> [--force]` | **Session / person**: Give it back; `--force` takes it from another holder and is logged. |
| `mc repo who <repo>` | **Session / person**: Who holds it, for what, since when — and whether the holder is still working. `--json`. |
| `mc repo mend <repo> <id> requeue\|drop --reason "<text>"` | **Person / martin / decision**: Answers a goal-less main-red repair that waits on Martin ([`docs/technical/mc-merge.md`](technical/mc-merge.md)). `requeue` makes it `queued` with failures 0, keeping its branch, worktree and PR, and the mend prompt carries the reason; `drop` finishes it, closing an open PR only that repair carries (comment, confirm, queue row out) first. The way back from `production` is not dropped (exit 2): merge its PR with a merge commit, or requeue it. Every other role is refused (exit 2); gh that cannot confirm the close exits 1 and the entry stays Martin. |
| `mc repo rounds [--json]` | **Session / person**: Every gate round ever run from this machine, counted by where it ended — merged, red, refused lease, drift, cut short. Written one JSON line per round (`~/.memoro/mc/gate-rounds.jsonl`), for every `mc merge` and `--check` (and `mode: docs` for the documentation form), so the question "has the gate ever caught anything?" is a count, not a reading of the merge log's survivors (A7). |
| `mc repo guard [repo] [--json]` | **Session / person**: Install the pre-push guard (`push-guard.js`) in a repository, or with `--json` say whether it is in place. mc installs it in every repository it adds a worktree to. |
| `mc repo push-check <remote> <url>` | **Session / person**: Called by the pre-push hook `mc repo guard` installs, never typed, with git's ref lines on stdin (`push-guard.js`). Exit 1 refuses a push to a branch whose pull request is already merged; `MC_PUSH_ANYWAY=1` lets it through. |
| `mc test <repo> <pr> [<pr>...]` | **Session / person**: Measure a pull request and stop there. Lease, **one** throwaway worktree — the candidate, at the pull request's head with the current base merged in — and what the change reaches run there once. A test the change reaches is either green or the round is red; whether `main` was already red is not the round's question (ruled 2026-08-31). What runs is what the repository declares: with a `select` command it is the test files the change reaches **and the command gates that same selection names**, without one the whole suite. Here that command is `scripts/affected-tests.js`, which follows three edges — imports, a path a test names as text, and **data**: a file under `docs/`, `canon/`, `changelog.d/`, `.claude/` or `.mc/` reaches the modules that name it, or that name the directory it sits directly in — and, separately, whoever spells the tree it is somewhere under, which is where it stops rather than travelling the import graph. Anything else it cannot trace — a manifest, a lockfile, a workflow — is still the whole suite. Merges nothing, and has no flag that would. `--json`. |
| `mc test <repo> --full` | **Runner / person**: The repository's own whole suite on the branch `origin` calls its default, as fetched — one tree, no pull request, no selection. The only reading here that is about the code rather than about a change. `--json`. For memoro it [measures main and reports](technical/mc-merge.md#memoros-whole-test): nothing is repaired or moved (`mc deploy` makes the move that tests a version); an unattended session is refused. |
| `mc test nightly status` | **Session / person**: Where the nightly's full run comes from, and what it found. The tick is a chore of the runner — each repository mc knows when its `origin/main` has moved, memoro in [moves of main to `production`](technical/mc-merge.md#memoros-whole-test), never while STOP is there — so the page says whether the runner is running (and when the next tick is due), stopping, or stopped; `start` and `stop` are gone and exit 2. A meter — what it finds refuses no merge and delays no round — and a tick that meets a running gate round skips it rather than queueing. Per repository: when the last measured run was, the commit, `N red of M`, and the oldest red test with the date its streak began; `--json` carries `runner`, `tick`, `interval_ms`, `log` and a `repos` object of one reading each. See [`docs/technical/mc-merge.md`](technical/mc-merge.md). |
| `mc merge <repo> <pr> [<pr>...]` | **Session / person, role-bounded**: Queue a PR for its repository's merger lane and return. The round measures one candidate; any reached red stops it. Goal builds publish without queueing; review queues its judged head. Several numbers use the batch path, with single-round fallback that may land a prefix. `--check` measures only (prefer `mc test`). See [mc-merge.md](technical/mc-merge.md). |
| `mc gate [--base <ref>] [--json] [--budget <s>] [--wait]` | **Session / person**: The repository selector maps the complete branch diff plus staged, unstaged and untracked changes to tests and command gates. Tests and the serial selected command sequence start together; command order is preserved and a normal verdict waits for both. The bounded round ceiling reports active phases, unfinished files, and pending/running commands; partial evidence is never a reusable green. No changes answers `NOTHING CHANGED`; an empty or failed selection never reports green. `--budget` bounds the response wait (default 540 s); exit 3 means still running and `--wait` reads the same result. The merge gate still verifies the candidate with the current base. Starts at once at low priority beside merge rounds, after any deploy or iOS build of memoro. Unnamed gates leave costly tests to the merge round by measured time; the tests the change touches always run. |
| `mc gate <test files…> [--test-name-pattern <p>]` | **Session / person**: Runs the named test files with repository flags, resource classes, bounded concurrency and timeouts. No file-count cap. Full output is retained on disk; the compact verdict includes failures, locations and a rerun command. A missing or non-test path refuses before starting. |
| `mc asc build [--json]` · `mc asc build --device [--sha <ref>] [--device-id <id>]` · `mc asc build --testflight [--yes \| --no-upload] [--sha <ref>]` · `mc asc build --shipped <build> <sha>` · `mc asc build --follow` | **Person**: Read-only status serves sessions too; binary builds and uploads are the person’s acts. memoro's iOS binary, read through its `.mc/ios.json` on `origin/main` alone. Bare: whether a new binary is needed — the native paths and packages that differ between the last shipped build and the commit production runs, or `mc deploy is enough`; builds nothing. `--device` and `--testflight` build the commit production runs (or an older `--sha` it contains) in their own process, holding the heavy lane, in `~/.memoro/mc/build/memoro`, and read the app back against the declaration before it goes anywhere: `--device` installs it with `devicectl`; `--testflight` takes the number from App Store Connect (highest + 1), asks at the terminal before it builds, archives, exports, reads the IPA itself back (number, commit, Apple Distribution), uploads with memoro's script and prints the `asc:attach-build` command without running it. `--no-upload` stops at the verified IPA and asks nothing. Every build is a row in `~/mc/runner/log/ios-builds.tsv`; `--shipped` records one made by hand. Never opens Xcode or Simulator. See [`docs/technical/mc-asc.md`](technical/mc-asc.md). |
| `mc asc status [<version>] [--json]` · `mc asc metadata \| screenshots \| review-notes \| iap [--dry-run]` · `mc asc submit <version> <build> [--dry-run]` · `mc asc release <version> [--phased] [--dry-run]` | **Person**: `status` and every `--dry-run` serve sessions too; the syncs, `submit` and `release` are the person's acts, and `submit`/`release` ask one question at the terminal and refuse without one (exit 2). Each runs the script memoro's `.mc/ios.json` declares for it, as `origin/main` has it with its `script_paths`; the script reads the App Store Connect key from the file `MEMORO_DEV_VARS` names, mc never does. [`mc-asc.md`](technical/mc-asc.md) |
| `mc language [--json]` | **Session / person**: Each language’s last reading and last run, read from the cache under `~/mc/runner/log/language/`. Offline and instant, and nothing runs. See [`docs/technical/mc-language.md`](technical/mc-language.md). |
| `mc language status <lang>` | **Session / person**: The language’s four reads (selectors, forms, grammar, anchors), run now as memoro’s `--json` scripts in the `main` that `mc deploy` uses, then printed and cached for the page and `mc deploy --dry-run`. No key is needed. Refused while a deploy is running, or when `main` is dirty or diverged. |
| `mc language key [--json]` · `printf %s "<token>" \| mc language key set --account <id>` | **Person**: Whether the Cloudflare key is held, and its account. `set` keeps the key in this machine’s keychain, reading the token from stdin only; it is never an argument and is never printed or logged. |
| `mc language run <manifest> [--dry-run]` | **Person**: One of memoro’s cutover manifests, its acts in order. Each check is compared with its expectations: an `exact` one that differs stops the run before the next write and prints the act’s `if_not`. Every write is asked about first, with no flag that skips the question, and the key goes only into the child of a credentialed act. Every run is recorded. It never writes while a deploy is running, and `mc deploy` refuses while a run is alive. `--dry-run` checks up to the first production write and stops. Without a terminal it exits 2. Martin’s verb: the runner never calls it. |
| `mc language resume [--manifest <name>] [--from-head]` | **Person**: The newest stopped run again, from the act it stopped at, skipping every write already done. It refuses when memoro’s `main` has moved since the stop, unless `--from-head` is given. |
| `mc language promote [--langs <list>]` | **Person**: The curated grammar waiting, to production, as a one-act run. With nothing waiting it says so and exits 0 without asking; with rows waiting it shows the counts and asks once. `mc deploy` no longer promotes grammar. |
| `mc shot <dev\|prod> <target> [--el <css> \| --shell base\|immersive\|window] [--full] [--viewport <name\|WxH[@dpr]>] [--theme light\|dark] [--locale <code>] [--click <selector>]… [--me] [--here] [--compare <ref>] [--keep] [--out <file.png>] [--open] [--json]` · `mc shot next [<id>] [step flags]` · `mc shot close [<id>\|--all]` · `mc shot sessions` · `mc shot <dev\|prod> --list` · `mc shot login prod [--paste]` · `mc shot logout prod` | **Session / person**: Capture and flow verbs serve sessions; production login/logout are the person’s acts. A PNG of the running app — a dev server started as `mc test dev` starts one, or production — and its path, alone, as the first line. memoro's `.mc/shot.json` names the capture script and the targets; mc hands it one request file (mode 0600, removed afterwards, the only place a token or cookie is written) and reads one result line. dev signs in through `/dev/login` as an account from `.mc/shot.json`'s `accounts` table (seeded by default), accounts and onboarding states come from that table; prod as the test account, or with `--me` as Martin from the session `mc shot login prod` stored in the keychain as `MEMORO_SHOT_SESSION`. Files go to `~/.memoro/mc/shots/` unless `--out`. `mc shot dev … --compare <ref>` captures this worktree and a detached worktree of `<ref>` (under `~/.memoro/mc/compare/`, its own server) with one request and prints both paths and the measured numbers that moved. An idle compare server of an older commit is stopped to free its slot; the ref side waits at most 60 s, and `--compare <sha>` pins the tree and its database. `--click` (repeatable) is pressed in order before the picture; a result that does not answer `clicked` exits 1, which is every result until memoro's capture script supports it. `--keep` keeps the browser (at most four, each `s<n>`, its session file and socket under `~/.memoro/mc/shots/sessions/`, no secret in either): `mc shot next` takes one step on that page per call and answers as a shot does, a dev session's page is opened again on a restarted server after an edit, a dead session is one line; `close` ends one, `sessions` lists them. See [`docs/technical/mc-shot.md`](technical/mc-shot.md). |
| `mc dev open <surface> [--account <name>] [--onboarding] [--here] [--json]` · `mc dev open <surface> --open [--viewport <v>] [--theme light\|dark] [--locale <code>] [--safe-area <t,r,b,l>\|0]` · `mc dev surfaces [--here] [--json]` | **Session / person**: `open` starts or restarts this worktree's dev server and prints one line: the `/dev/login` URL that signs in as an account from `.mc/shot.json`'s `accounts` table, in its onboarding state, and lands on the surface (`next=`), then `account/state` and `branch @ commit`; a surface that opens a window adds a `then click:` line. `--open` leaves a headed browser from memoro's capture script (mode `open`) on the surface and returns when it is open. `surfaces` lists the declared targets with path and summary, and the accounts with their states; no server. Both read `.mc/shot.json`, not the dev-server protocol. See [`docs/technical/mc-shot.md`](technical/mc-shot.md#mc-dev-open-and-mc-dev-surfaces). |
| `mc docker [ensure\|release\|prune]` | **Session / person**: The container runtime the gates need (`docker.js`, [`docs/technical/mc-docker.md`](technical/mc-docker.md)): bare, the runtime (OrbStack, Docker Desktop, or why neither), the live leases under `~/.memoro/mc/docker/leases/`, disk by `docker system df`, and labelled and unlabelled objects — no docker command while the runtime is down. `ensure [--pid <n>] [--run <label>] [--repo <name>] [--timeout <s>]` starts it, waits for `docker info` (60 s) and takes a lease for the pid (the caller's shell by default), exit 69 when it cannot. `release [--pid <n>]` drops that pid's leases. `prune [--dry-run]` removes containers and volumes labelled `mc.holder` whose pid is gone; unlabelled ones are reported, never removed. |
| `mc cloud [lanes\|kinds\|set\|door\|messages\|reply\|message\|end]` | **Person / desk / cloud session**: Goal sessions in Claude Code's cloud (`cloud.js`, [`docs/technical/mc-cloud.md`](technical/mc-cloud.md)): bare, the settings, the live sessions and the count of unanswered messages. `lanes [<n>]`, `kinds [<kind>…]`, `set --address --environment`, `door on\|off` and `reply <id> --text` change something and are refused to every headless session. `message --text` and `end` are run on the cloud machine. The runner's own `watch`, the service's `door serve` and the setup's `open` are internal. |
| `mc publish [--title …] [--body …] [--body-file <p>] [--base <b>] [--goal <p>/<g>] [--json]` | **Session / person**: memoro's `AGENTS.md` publication sequence as one call (`publish.js`): refuses on `main`, against `production` (exit 2; only a repair mc asked for there is published against it, which `publish` does itself), on a dirty tree, and when `origin/<branch>` holds a head not in this branch's history (never force); non-force `git push -u`, pushed once more with `--no-thin` when GitHub rejects it with `Internal Server Error` (a refused thin pack, 2026-10-07), saying so on stderr; one `gh pr create` — or, when the branch already has an open pull request, `gh pr edit` of exactly the fields given (`--title`, `--body`/`--body-file`, `--base`), never a second one — then one `gh pr view`. Title and body from the last commit unless given. A detached HEAD is refused. Prints the number and URL, the head as GitHub holds it against the head pushed, and `mc merge <repo> <pr>` as the next line. The description ends with `<!-- mc:described <sha> -->`; without a body, the commits after that head are listed under a regenerated `## After the description` (ruling 43). Then it queues the pull request for the merger as `mc merge <repo> <pr>` does, in the same call — not with `--no-merge` or `--json` (ruling 52). The pull request carries a goal when one is known — `--goal`, `MC_GOAL`, the goal worktree it stands in, a `goal/<g>` branch — and is written into that goal's `prs`, so its landing counts toward the goal's `done` ([`mc-goals.md`](technical/mc-goals.md#done-when-its-work-has-landed)). |
| `mc merge <repo> <pr> --docs` | **Session / person, role-bounded**: Land a documentation-only PR after its document-reading tests are green on a candidate. Every file must be under docs/, with no script, and the PR open and not draft. Checks the head before squash and reads the result back. This is also selected automatically for a docs-only file list; goal builds still publish with `--no-merge` for review. |
| `mc learning` | **Person**: Start the runner's headless learning role to update verified permanent area information; no programme or goal. In-session `area`, `record` and `publish` bind to that turn. See [Lessons and the learning pass](technical/mc-martin.md#lessons-and-the-learning-pass). |
| `mc repair` · `mc repair --proposal <path>` · `mc repair --feedback <file>` · `mc repair --error <digest-file> [--fingerprint <id>]` · `mc repair --resume <programme>` | **Person / interactive Martin**. Orders one evidenced repair, reviews and releases a bounded order to the runner, or records why it waits. Resuming a current release only retries source archival. See [Repair](technical/mc-help.md#repair). |
| `mc manager <no args>` | **Person**: Prioritise across programmes, resolve blockers and review proposals. Open or resume the foreground Manager desk in `~/mc/brief/` with its role and no opening words. `--new` starts fresh. Ground is the page, `mc goal list`, `mc goal show` and proposals, read by the session itself. `--collect` and `--offline` are gone. `mc brief` remains a compatibility alias. |
| `mc helper --intake` · `mc helper --collect` | **Runner / person**: The eye on production; a call with neither flag is refused (exit 2) with a pointer to `mc martin`, the desk that places what Martin says. `--intake` is the production eye — the digest per repository, then oldest-first inbox turns, one per file, archived after its turn. The runner collects daily after 05:00Z and drains the inbox on its separate chore cadence. `--collect` writes only the digest. `--since`, `--limit`, `--threshold`, `--model`. |
| `mc log [--failures] [--limit <n>]` | **Session / person**: What mc did and how it ended. Every invocation writes an `mc.start` and an `mc.end`; a start with no end is a command that died. `mc log <run>` joins the three files on one run id; `mc log --open` lists gate rounds that started and never ended, with the lease each left behind, and only reads. |
| `mc hook install [--check]` | **Session / person**: mc's own hook registration in `~/.claude/settings.json`: the SessionStart entry and the PreToolUse entry on `Bash\|Write\|Read`, written in place of older mc entries and beside everything else, idempotent, never over a file that is not JSON. `--check` writes nothing and exits 1 on drift. The page's MC line names drift. |
| `mc goal martin …` | **Removed**: **Gone** since 2026-11-15. Prints the `mc ask` call to make and exits 2, in every role, before any other check. Not aliased: a question is `mc ask`, which asks jev and then a reader in one call. |
| `mc repo merge …` | **Removed**: **Gone** since 2026-08-26. Prints "mc repo merge is now mc merge" and exits 2. Not aliased. |
| `mc repo nightly …` | **Removed**: **Gone** since 2026-09-04. Prints "mc repo nightly is now mc test nightly" and exits 2. Not aliased: the scheduled full run belongs under the verb whose round it runs. |

`mc work release` keeps a worktree that is in use, has uncommitted changes, or
holds commits main lacks — counted by CONTENT, not by SHA: a squash-merged
branch whose merge against `origin/main` reproduces main's own tree has
landed and is released (and the board does not call it unmerged). A merge
that conflicts is asked of GitHub: released when the branch's tip is the head
of the newest pull request merged from it (the line names it, `— #<n> merged
at this tip`), kept with "cannot tell" otherwise — a doubt, not work. A branch
that is ahead is never asked.
`mc work discard` reports what it will destroy and requires `--apply`; it
does not stop for uncommitted or unmerged work.

`mc tidy [--apply] [--json] [--days <n>]` (and `mc work tidy`, the same
command) writes one list to `~/mc/runner/tidy/<stamp>.json` — every target
and every keep, each with its rule — before anything is removed, on a dry run
too (`tidy.js`: `gatherTidyFacts` reads, the pure `tidyPlan` decides,
`applyTidy` removes only that file's targets). Each target is asked again at
removal: its realpath under its kind's root, its rule on fresh facts; a check
that fails or throws keeps it. The rules — G (planning transcripts past 72 hours), X (a planning area's landed
extra worktree), L (T1–T5 transcripts and leftovers), C (a `mc shot --compare`
tree unused for a day with no dev server), S (a clean, referenced worktree or
DerivedData in an ended runner session's scratch directory); W and R are listed
and never removed by the runner — are in
[`docs/technical/mc-tidy.md`](technical/mc-tidy.md) § *mc tidy*. A work area,
every `memory/` under
`~/.claude/projects` are never removed. The runner runs it once a day and
in its disk pressure pass below 30 GB. The apply logs `tidy` with counts only.
Its Docker half (`tidyDocker`, `docker.js`) runs `docker image prune --all`
with `--filter until=72h`, and leaves the build cache alone. It runs only
when the runtime is already up, except under `mc tidy --docker --apply`.

`mc repo status` reads. It writes nothing but the remote-tracking refs a
`git fetch` updates, and `--offline` skips even that and says so on the page.
Its worktree section is `workStatus()`'s inspection regrouped by
repository, not a second reading of the same directories. The status board
that used to print the same reading went with decision mc-3; `workStatus()`
stayed, because `mc repo status` and the lease-liveness check read it.

With `mc repo watch` running, `mc repo status` reads that watcher's snapshot
instead of counting — one file read, whoever asks and however often — and the
page says how old the picture is. Past three intervals it reads `STALE` and
says to start the watcher; with no snapshot at all it counts for itself and
says so. The watcher writes only `<mc home>/repo-status/`: never inside a
repository, never the registry. It is explicit — no command starts it for you.

There is no `mc watch`. The PM round and the session guard were removed with
the resident PM (decision mc-1, 2026-08-26), together with the notices ledger
and `<mc home>/watch/`; `mc repo watch` above is a different mechanism and is
the only watcher mc has. See
[`docs/technical/mc-dormant.md`](technical/mc-dormant.md).

The lease is advisory. `mc repo claim` refuses a repository someone else is
holding, and that refusal stops exactly one thing: this command. No git or gh
operation is blocked anywhere, by design — the gate round is
`claim` → measure the change on one tree → merge → deploy pull → `release`,
and following it is the roles' instruction, not a lock. There is no expiry: a
forgotten lease shows its age in `mc repo status`, and a human or the PM ends
it with `--force`, which the lease log keeps. The lease is one file under
`<mc home>/repo-leases/` and nothing in mc reads it except `mc repo`.

The lease section carries a second line, because age alone answers the wrong
question: a gate round *should* take half an hour, and a forgotten lease can be
two minutes old, so no number separates the two. That line says whether the
holder is still working:

    lease     mc-repo  “grindvarv #344”  held for 27m
              holder working  last seen just now

It is derived, not reported in. A holder is a work area, and the board already
reads every area's processes and transcripts at the moment of asking — so this
adds no heartbeat, no file, no clock and no expiry. A heartbeat would have been
worse than useless here: it needs the holder to run mc at intervals, and the
lease that looks deadest is the one whose holder is ten minutes into a suite
run, which is exactly when no mc command runs at all.

A holder mc cannot see — `user@host` from somebody's own shell, or an area that
is no longer there — reads `liveness unknown` with the reason, never a blank and
never a guess. A blank is what somebody weighing a `--force` would read as
"dead". The same line appears when a claim is refused, which is the moment that
decision is actually made.

Nothing here blocks anything. `--force` behaves exactly as it did: warn, log,
never bar the way. Contacting the holder before forcing is a role instruction,
not a code gate.

`mc test <repo> <pr>` runs the verify half of that round as a machine, so
following it does not depend on somebody remembering to. It takes the lease,
builds **one** throwaway worktree under `<mc home>/gate/` — the candidate, at
the pull request's head with the current base merged in — and runs what the
repository's selection reached there, once. What it finds red is the verdict,
named **at every level**, subtests included: a failing test makes its suite and
its file fail with it, and a reader needs the name of the test rather than the
name of the file. `TODO` and `SKIP` are not red. A run that never reached its
own summary stops the round rather than counting as an empty red set — with one
side, a suite that died on a missing dependency would otherwise read as a
confident green.

Until 2026-08-31 there was a second worktree at the base branch, the same list
ran in it, and the verdict was the difference. That answered "was `main`
already red?", which Martin ruled is not interesting at a merge — and it cost
half of every round's wall clock, a second `npm ci`, and four modules. So the
round is stricter now, deliberately: a change whose reached tests include one
that is already red on `main` is red, and cannot land until that test is green.
The repair for that is a selector that reaches fewer unrelated tests, in the
repository's own gate, not a second measurement here.

The lease is released in a `finally`, so an interrupted round never leaves the
repository held. The worktree is detached, so no branch is moved and the merge
into the candidate is never a commit on anybody's work.

Without `--check` the same round also lands the change: squash-merge, then a
`git pull` in the source-linked installation, because on this machine that is
what deploying means, and then one line in the merge log. With `--check` it
gates and stops, which is what a surface without merge authority needs.

There is no third mode. Nothing merges a gate the round called red — not a
flag, not an option, not an environment variable. Overruling a red gate is the
human's call and should cost a human action, visible as one.

Two things are re-checked between the verdict and the merge, because a green
verdict is a statement about the tree it measured:

- **the base has not moved.** The lease serialises gate rounds against each
  other and does nothing about a person merging by hand, which happened during
  this feature's own development. If `origin/<base>` is no longer the commit the
  round merged into the candidate, the round stops and says so rather than
  merging on a verdict about a tree that has changed.
- **the lease is still ours.** A `--force` release mid-round hands the
  repository to somebody else, and a merge landed after that is one nobody was
  holding the round for.

A deploy pull that fails does not fail the round and does not undo anything:
the change has landed, and what is left is a machine one commit behind, which
the report says plainly so it can be pulled by hand.

What a repository needs beyond `npm test` is **declared, never guessed**. A gate
worktree is a fresh checkout with no `node_modules`, and mc keeps a table of
what each repository requires: a preparation step, any gates beyond the suite,
and where its merges are written down. `<mc home>/repo-gates.json` adds or
overrides fields of an entry without a release: it changes the fields it
states and keeps the rest, and `null` removes one.

After the suite, the round runs **the pull request's own tests**: every
`*.test.js` the PR adds or changes, wherever it lies, taken from the same diff
that counts red and run on the candidate with the flags the repository's own
`test` script gives node (D-0157). One red among them stops the round
(`pr-tests`) with the whole suite green, because the suite never ran them; a
PR that touches no test file is recorded as such and said in the progress.
This is in addition to the suite, not instead of it.
After preparation and before either suite run, the round checks that a
manifest declaring dependencies has a `node_modules` to be found in, and
**stops** with `dependencies` if not (D-0152: a suite run without its tree
does not fail, it shrinks, and prints a number with the right shape). A
declaration that vouches the suite runs without one — `prepare: null`, with
its evidence — is honoured, and the round says so in its progress.

`workStatus()` computes the same fact per worktree — `dependencies:
'missing'` when the manifest declares dependencies and there is no tree — but
no page prints it since the status board went (decision mc-3); the suite
round is where it is said out loud.

A repository mc has not been told about **stops the round**, with a reason that
says what to write and where. The one exception is a repository that can be
*proved* not to need preparation — a manifest asking for nothing has nothing
that could be missing. The obvious heuristic is deliberately not used, because a
repository can need a build step that has nothing to do with `npm install` and
a manifest can name a package no test file reaches. What it may not do is claim
the second without evidence: this repository's own entry said `prepare: null`
beside three dependencies until 2026-09-02, and five test files went unrun and
uncounted in every round while it did. A guess that works nine times and quietly produces a green from an
incomplete suite on the tenth is worse than a stop, because the stop is visible.

Gates beyond the suite are held to the suite's own rule: one that did not reach
its own end is not an approval. A command that could not be run at all stops the
round exactly as a suite that never summarised does.

And the verdict is `the test gate passes`, never `approved`: reading the diff
against its contract is judgement, and a passing suite says nothing about an
unescalated design decision. The merge log records the class as `D (delegerad)`
— a verb has no authority of its own, it carries out its holder's — with the
machine's part in the note.

### The verdict is one word: `GREEN` or `RED`

For a while the word on top of the differential rule was not the rule. On a
repository carrying 55 standing red names on `main`, a round where nothing new
went red printed `GREEN` — and "green" is the word every merge decision is
reported onward with. The correction was a second word, `NO NEW RED — 55
standing red names on main`, with the count in the line.

Both are gone with the differential rule itself (2026-08-31). A round measures
one tree, so a pass is a pass: `GREEN — the test gate passes`, and the line
under it says how far that reached as a count — `ran 17 test files (1876 tests)
and 2 command gates`. Three lines in all, and a red round is the failing names
and nothing else; the headline takes a clause only when the selector could not
narrow the change, or when `--full` asked for the whole suite. `--json` carries
a `verdict` of `green`, `red` or `stopped` and everything the lines dropped, and
the round log line carries `red` and `red_names` off the one measured tree.

### `.mc/red-ratchet.json` — the standing red set, read by no round

The floor is a written-down statement about `main`: which red names somebody
has agreed to, in the repository, in the diff, where a rise has to be reviewed
rather than inherited. It existed because the differential rule could not see
its own floor moving — every round measured `main` afresh and remembered
nothing, so a red name that reached `main` by a path no gate stood in simply
became part of the next baseline. That is how 55 got there.

**No round reads it any more.** The 2026-08-31 ruling took `main`'s own red out
of the verdict, and the consultation went with the baseline it was compared
against: `mc test` and `mc merge` neither read the file nor report it, and the
`ratchet-lowered` verdict is gone. `mc enforcement` still asks whether a
repository carrying standing red has recorded a floor, off the round log's
`standing_red` — which new rounds no longer write, so that check answers only
from lines older than the ruling and goes quiet as they age out. Whether a
floor for `main` is worth keeping anywhere is an open question; the file and
its reader are kept rather than deleted on the way past.

It binds **names, not a count**, and that is the load-bearing choice. Two rounds
hours apart on this repository gave 55 red names and then 56, and the extra one
was green again on the next run: a wall-clock assertion on a machine with three
other builders on it. A count ratchet writes down 55 and then fails the next
perfectly good pull request because the machine was busy — and a gate that
fails at random is worse than the word the section above exists to correct,
because people stop reading it. A name set holds the flaky name and neither its
appearing nor its going quiet moves the floor. It also needs no maintained list
of known-flaky names, which the alternative does.

Nothing writes the file automatically, for the same reason: a lucky round where
that test passes would evict it from the set, and the next round where it does
not would read as a rise on a base that had not moved. Automatic tightening
turns every flaky green into a trap for the next person. Lowering it is a
commit somebody makes — **with the caveat that a name can fall because the
machine changed rather than because the code did.** Thirteen fell the moment a
broken `codex` install was repaired; taking those out would have made one
laptop's package manager a precondition for merging. The property worth keeping
is that **every movement of the floor, in either direction, is in somebody's
diff.**

## Script keys

| Command | Does |
|---|---|
| `mc keys run <script> [args…]` | **Session / person**: Runs a trusted Node script with all eligible shared-dotenv entries in its child environment; filters output. |
| `mc keys list` | **Session / person**: Shows names from the shared dotenv source; never exports a value. |

The shared source, trusted-script contract, audit and same-OS-user boundary are
documented in [mc-keys.md](technical/mc-keys.md).

## The one capability

| Command | Does |
|---|---|
| `mc vault <verb>` | **Person**: The Memoro token vault: `setup`, `unlock`, `lock`, `status`, `set`, `get`, `list`, `rm`, `rotate`, `bind`, `bindings`, `import`, `scan`, `audit`, `adopt`, `hydrate`, `devices`, `revoke-device`, `change-password`, `recovery`, `recover`, `destroy-forgotten`, `migrate`. Bare `mc vault` prints them with what each one takes. |

`mc vault` is the whole of `src/bin-mc.js`'s table. It is kept by the `mc-cut`
contract rather than by reachability, which is a distinction worth writing
down: `src/vault/credential-domain/` is not reached even by `mc vault`, only by
the broker world being removed, so it is kept deliberately alongside it.

---


## The session model, removed

`mc new` / `mc open` with a session home, a generation journal and a runtime
host was **old mc**. As of 2026-08-13 the local session store was empty: zero
sessions, and the 42 session homes, 429 pre-V1 records and their worktrees were
removed. The verbs went on 2026-08-30 — `mc new`, `mc open`, `mc resume`,
`mc restart`, `mc rename`, `mc cd`, `mc attach`, `mc end`, `mc delete`,
`mc cleanup`, `mc worktree`, `mc gc`, `mc storage` — and `mc doctor` and
`mc migrate`, the last two verbs that answered questions about that store,
went on 2026-09-03 with the rest of the verb list. Nothing forwards to any of
them; the router says the word is not a command.

There is no verb that lists sessions any more either — `mc list`,
`mc sessions list` and the old `mc status` board went with decision mc-3, and
`mc` is the page. `mc list` and `mc sessions` still answer, with where the page
went rather than with a list.

## Removed

These existed before the V1 cutover and are gone. Nothing forwards to them.

| Was | Why it is gone |
|---|---|
| bare `mc` wrapping a coding tool | Wrap mode was gated on being inside a repository; nothing in mc is any more. |
| `mc wrap <label>` | Same. |
| `mc spawn` | Created a branch and worktree per session. Workspaces are associations now. |
| `mc broker …` | There is no global broker. Each session owns its runtime host under `run/`. |
| `mc reconcile` | Reconciled the global registry, which no longer exists. |
| `mc fanout`, `mc gather` | Plan-driven multi-session orchestration built on the registry. |
| `mc sessions watch \| stop \| remove` | Broker-owned session control. There is no broker and no session to control; `mc work stop <name>` stops what is running in a work area. |
| `mc setup`, `mc install-shell`, `mc auth`, `mc tool-auth`, `mc connections`, `mc github`, `mc coding-profile`, `mc dev`, `mc deps`, `mc cloud-session`, `mc cloud-runtime`, `mc security`, `mc migrate` | The capability table, removed 2026-09-03. Every one of them was a door into the session manager, the managed providers or the cloud runtimes — none is reached by the page or by any verb that survives it. `mc vault` is what is left of that table. Today's `mc dev` and `mc deps` are later verbs that share only the name. |

`registry.json`, `hosts/`, `managed-sessions/`, `managed-session-identities/`,
and the broker sockets were read only by the migrator. They were removed from
this machine on 2026-08-12; the quarantine interlock that replaced them is a
read-only *directory* at each old path, which stops an older binary from
writing a file there.

## Not covered here

Cloud-side storage and the V1 control-plane API are `memoro`'s side of the plan
and are not required for local work to run.

## One gate round at a time

A full suite pins the cores for a minute and a half, and a round runs two of
them. Two rounds at once make both slower and both flakier, and the flakiness
lands on whichever pull request happened to be measured — which is the
55 → 57 → 55 the red floor exists to absorb.

So one round runs and the second is told to wait. The big suites have exactly
one door — the gate round, reached by `mc test` and `mc merge` — so the guard
sits on that door: `~/.memoro/mc/gate-running.json`, a pid, and two functions
([`src/mc/gate-lock.js`](../src/mc/gate-lock.js)).

```
mc: another gate round is running on this machine (pid 4242, memoro #11082,
    since 2026-08-30T09:00:00.000Z) — one at a time
```

Taken, and the pid is alive → refused, and told which round. Taken, and the pid
is gone → that round was killed, so take it. There is **no expiry**: a round is
supposed to take minutes, so no clock can tell a slow round from a dead one,
and asking the operating system whether the pid exists is the only honest
question. There is no override — no flag takes it from a round that is running.

A lock that cannot be written lets the round run anyway and says so. The worst
case is the contention it was avoiding; refusing to measure anything is worse.

It blocks nothing else. A person running `npm test` in their own worktree is
not asking mc's permission and is not refused it.

### What this replaced

`mc suite run|claim|release|who` and "the suite right" (D-0141): a machine-wide
lease with a holder, an errand, a liveness verdict derived from the work board,
a `--force` release, an inbox message to whoever held it, and a row on the
status page. Four hundred lines of vocabulary for one sentence, under a name
nobody could say out loud without explaining it. Removed 2026-08-30 on Martin's
word: *"Vi använder enbart mc test för de stora testerna. En instans kan köra
åt gången. Det löser hela problemet."*

## Help and discovery

`mc --help` starts with a daily page of at most 40 lines at 80 columns,
grouped by task. IN FULL retains the less-used forms; moving one off the
first screen is not removing its command. `mc <verb> [<subcommand>] --help`
and `-h` print usage and exit 0, including vault subcommands, before an
operation or authentication. After `mc keys run <script>`, flags belong to
the trusted script instead, including its `--help`.

The shared help text and route checks are described in
[mc-help.md](technical/mc-help.md).
