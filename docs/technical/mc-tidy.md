# mc tidy — what mc may remove

Goal archive and machine tidying are different operations. Neither needs an
archive pull request for the goal's own records.

## Goal archive

`mc goal archive <programme>/<goal>` uses the shared archive safety checks in
`src/mc/goal-archive.js`. Only a `done` or `dropped` goal can leave. It refuses
uncommitted work, an open pull request, unknown repositories or GitHub state,
and a dropped branch with unpushed commits. It checks the goal's carried PRs as
well as its branch.

Dropping persists `dropped` first, then a retryable finalizer closes PRs owned
only by that goal and removes their queued/red merge rows under the merge lock.
An unfinished co-owner keeps the PR open and queued; its ownership is recorded.
Branch-discovered PRs are included. A live runner session, GitHub uncertainty,
close failure or unsafe worktrees retain the active dropped goal and the
explicit refusal; cleanup is
retried on drop or ordinary runner reconciliation, without a mend/build wake.
Archived goal references continue to count when deciding ownership.

The worktrees are removed through git, the local branch deleted, and the
goal directory moved to `goals/.archive/`. One row is appended to
`goals/goal_log.md`; phases are renumbered so there are no gaps. Nothing is
written into a repository. Dropped goals are finalized and archived as soon as
safe, including on the next ordinary runner reconciliation even when their log
has no stage timestamp. Done goals are archived the same way at the runner's next pass, with no hold,
whether or not the log says when they were done; a goal a live session owns is
left for the next pass without a log entry. The disk-pressure pass runs the
same archive (§ Disk pressure). A refusal is recorded once in LOG.md, not every
chore pass, and the page shows it under STUCK and on the programme's view.

Archive moves the records; it does not sweep the residue. Rule E does that
later, once the pushed mc-state snapshot confirms the archive records at
their new paths.

Projects went on 2026-11-03; their migration is described in
[mc-goals.md § From a project](mc-goals.md#from-a-project). Old execution
areas are no longer automatically closed. The tidy rules below inspect what
remains and leave its removal to a person.

## mc tidy

`mc tidy [--apply] [--json] [--days <n>]` (`src/mc/tidy.js`, the verb in
`src/mc/commands/tidy.js`) lists what it may remove, per root of
[Ruling 39](../project/mc/rulings.md) § 39. It exists because of 2026-09-26: the
data volume had 2.6 GB free, and a shell loop meant to remove orphaned
transcripts read a `find` that errored as "nothing here" and deleted nearly all
of `~/.claude/projects`, every `memory/` with it. So most of it is about what
stays.

| Root | What lives there | What tidy may remove |
|---|---|---|
| `~/mc/programs/<programme>/` | a planning area: `memoro/`, `memoro-cli/`, extra worktrees | an extra worktree whose content is on main (X); a programme's own checkouts once no planning session of it runs and they are untouched for 72 hours (I); clean inactive goal checkouts that cannot start a session now (P) |
| `~/mc/archive/`, `~/mc/programs/<programme>/goals/.archive/` | archived goals and programmes | named residue inside units whose records match mc-state (E) |
| `~/mc/martin/horizons/` | horizons and their evidence | named residue in a backed-up dropped horizon, or one reached more than 30 days ago (E) |
| `~/mc/runner/log/` | runner session transcripts and ledgers | eligible transcript and stderr pairs, not the ledgers or summaries (E) |
| `~/mc/repos/<repo>.git` | bare code repositories | eligible landed or ended local heads; Git GC after Y deletes heads |
| `~/mc/martin/work/`, `~/mc/runner/work/manager-curation/` | desk and curation worktrees | clean, idle, eligible registered worktrees and their branches (D) |
| `~/mc/martin/design-work/` | the desk's design work | named residue in idle entries untouched for 30 days (D) |
| `${CLAUDE_CONFIG_DIR:-~/.claude}/jobs/<id>/` | Claude jobs | safe `tmp/` trees and eligible registered worktrees in idle jobs done or failed and untouched for 7 days (D) |
| `~/mc/runner/step/<name>/` | an old execution area | the whole area, as W judges one, only in a person's `--apply` (U) |
| `~/mc/work/<name>/` | what is left of a retired workarea | the whole area, when every checkout in it is clean and landed, it holds nothing else and no process stands in it — and only in a person's `--apply` (W) |
| `~/.claude/projects/` | transcripts, `<uuid>/`, `memory/` | transcripts and leftovers (G, L) |
| `~/Library/Preferences/.wrangler/logs/` | Wrangler logs | regular `.log` files directly in the root, older than 72 hours (F) |
| `${MC_HOME}/shots/` | mc shot pictures and videos | regular `.png`, `.mp4`, `.webm`, `.chapters.txt` and `.srt` files, recursively; hidden entries and `sessions/` stay (F) |
| `${CODEX_HOME:-~/.codex}/generated_images/` | Codex generation groups | regular `.png`, `.jpg`, `.jpeg` and `.webp` files directly in UUID-named session directories, older than 72 hours and only if the group is wholly old (F) |
| `~/mc/runner/scratch/<stem>/` | a runner session's scratch: logs, patches, replay worktrees, DerivedData, registered source exports | a clean registered worktree with ended ownership evidence, or marker-less legacy worktrees with a matching finalized runner log pair; `DerivedData` only with a valid ended ownership record; a verified registered export of an ended session (S, [Registered source exports](#registered-source-exports)); under S alone never logs, patches, receipts or the directory; the whole directory goes only as S-whole below |
| `~/.gemini/antigravity-cli/brain/<UUID>/.system_generated/` | agy's generated files of one conversation | the directory whole, when every entry in it is a regular file or directory, the newest is older than seven days and no process holds one open (T); nothing else under `~/.gemini` |
| `${CODEX_HOME:-~/.codex}/sessions/YYYY/MM/DD/` | Codex session transcripts | a regular `*.jsonl` file older than seven days and not held open, and the date directory its transcripts leave empty (C); nothing else under the Codex home |
| Exact native-phone outputs, worker bundles in registered worktrees, and named per-user caches | rebuildable outputs and caches | the allowlisted paths under B, with finished-goal ownership or 72-hour retention and fresh inactivity/identity checks |
| `~/mc/gate-cache/`, `~/mc/gate/`, `~/.memoro/mc/selection/` | a directory per repository slug (`repoFileSlug` of its path) | a slug directory no repository mc knows hashes to, untouched for a day, with no process in it (K); under a slug a repository mc knows has, an entry no round has used for 14 days, or staging older than a day (A) |

In layout 2 the planning areas are `~/mc/programs/<programme>/`. Outside
their archived goal units (E), tidy removes only git worktrees (X), a
programme's own checkouts once they are idle (I), and eligible goal checkouts
(P) ([mc-layout.md](mc-layout.md)).

The old project rule P was removed with projects. Rules version 11 reuses P
for plan goal checkouts; it reads no execution register and retains S, F and
the rebuildable-cache rule B approved by Martin on 2026-11-06. Rules version 12
adds the `scratch-export` kind to S, the registered source exports below. Rules
version 13 adds S-whole, the whole-directory rule for an ended session's scratch,
and C, the Codex session transcripts, both below (Martin, 2026-11-09). Rules
version 14 adds T, agy's generated files below. Versions 15–17 add E, Y and D
respectively. Rules version 18 lets D take a finished desk worktree in
`~/mc/martin/work/` despite what a test run rebuilds or generates there, and a
detached one whose commit is in main (Martin, 2026-12-23). Scratch cleanup follows S and S-whole below and
[Registered source exports](#registered-source-exports); transcripts and logs
outside the rules' exact roots and shapes are not swept.

**F — generated files (72 hours, independent of `--days`).** The approved
Wrangler root is `~/Library/Preferences/.wrangler/logs/`; only direct regular
`.log` children qualify. The MC root is `${MC_HOME}/shots/`; it is walked
recursively without following symlinks or visiting hidden entries (including
browser profiles) and `sessions/`. Only regular files with the suffixes
listed above qualify, both directly under `shots/` and in
eligible subdirectories. An explicit [`mc shot --out`](mc-shot.md#where-the-file-goes)
outside this root is not swept by the shot rule. The Codex
root is `${CODEX_HOME:-~/.codex}/generated_images/`; only
direct regular `.png`, `.jpg`, `.jpeg` or `.webp` children of UUID-named
session directories qualify. A Codex session image group stays intact if its
directory or any child was touched within 72 hours; in an old group only the
image files are eligible. Metadata, other file types, and session directories
are never removed. The exact 72-hour cutoff is retained. Unreadable or
uncertain roots and process/open-file evidence fail closed. A cwd in the
relevant subtree or an open file keeps candidates; the answer comes from the
pass's one [open-file read](#recursive-open-file-evidence). These rules never read
image contents or Wrangler log payloads and do not inspect credentials.
MC screenshots are asked file by file, never by a recursive open-file walk of
the shots root, so an unrelated inaccessible hidden browser profile cannot
block closed screenshots. An opened file stays, and failed, malformed or
doubtful evidence keeps what it was asked about (which warnings are a doubt:
[below](#recursive-open-file-evidence)). A file whose path `lsof` would print
escaped is asked in a batch of exact paths instead. macOS `lsof` returns exit 1
for a mixed batch of open and closed requested files; valid NUL-delimited
matches with no diagnostics identify the open files. Other failures keep the
batch.

**T — agy's generated files (rules version 14).** agy keeps a conversation in
`~/.gemini/antigravity-cli/brain/<UUID>/`; under it `.system_generated/` holds
what agy made for itself (logs, the full transcript, tool results). T lists
`brain/<UUID>/.system_generated/` and removes it whole, through `rmTree`, when:
every entry in it is a regular file or a directory (a link of any kind keeps
it); the newest mtime anywhere in it is older than seven days; and no process
holds anything in it open (the pass's one open-file read).
Each condition is read again at `--apply`. It is the one thing T touches: a
conversation's transcript, its database under `conversations/`, its
annotations, agy's settings, hooks and skills, and every other file under
`~/.gemini` are never read or removed by tidy, and anything that cannot be read
keeps the directory with its reason. A person deletes a whole conversation with
`mc conversations`, which removes `brain/<id>/`, the database (with its `-wal`
and `-shm`) and `annotations/<id>.pbtxt`, and refuses one that is open or not
what agy makes.

**G — planning transcripts.** Per `~/.claude/projects/<dir>`, the transcripts
whose cwd is in `plan/<programme>`: the newest stays at any age, and so does
anything touched within `PROGRAMME_TRANSCRIPT_KEEP_MS` (72 hours). Martin,
2026-10-11: "alltid behålla den aktuella; gamla kan städas efter 72h". One
transcript in that directory that cannot be read keeps the whole group: it may
be the newest.

**X — a planning area's extra worktree.** Anything under `plan/<programme>/`
but `memoro/` and `memoro-cli/`, judged by `releaseVerdict` as the workarea
release judged it: no process stands in it, nothing uncommitted, and its
content on main (or its tip a merged pull request's head). Removed with
`git worktree remove` without `--force`, then `branch -D`. One `lsof` answers
for all of them; an lsof that fails keeps every one.

**I — a planning area's own checkouts** (`memoro/`, `memoro-cli/`, made by
`mc plan` until it went on 2026-11-21; until 2026-11-07 also by the runner before a headless plan session)
go when no planning session of their programme is running — a foreground
`mc plan` record whose process lives, or a process standing in the programme's
directory — and they have been untouched for 72 hours (younger only in a
pressure pass). Whether the programme has open goals does not matter. The
checkout is judged by the release verdict as X judges it, but no process may
stand anywhere in the programme's directory, since a planning session stands
there and not in the checkout. Removed the same way as X; nothing adds it back. An lsof that fails
keeps every one, with its error.

**P — unused draft goal worktrees.** In layout 2, a registered checkout at
`programs/<programme>/goals/<goal>/<declared-repo>` may be released automatically
while its valid `GOAL.json` says `stage: draft` (`plan` before 2026-11-07), or `status: Martin`, or its phase
is not open in its programme (the runner's own `phaseOpen` rule: above the
lowest unfinished phase in a sequential programme; waiting for a phase with an
unfinished goal in one whose record states its phases, reason `phase <n> waits
for phase <m>[, <m>…] of its programme`; never on an invalid record, which gives
no ground), once its goal and checkout have been untouched for 72 hours. A goal with
`status: blocked` keeps its checkout; a goal in a finished stage is not reached. It must be on `goal/<goal>`, have no tracked or untracked
entry, and no live cwd, open file, or uncertain process evidence in the goal or
checkout. Its ignored entries may be only the `node_modules/` link the runner
attaches (when `node_modules/.memoro-deps.json` exists) and the rebuildable
residue of a memoro dev server, exactly `.wrangler/`, `public/dist/`,
`scripts/dev/local-schema.sql`, `.venv-<name>/`, and `__pycache__/` at any depth.
Any other ignored entry (`.mc/local.json`, a local database,
`scripts/admin/_venv/`, `.env*`, `*.log`, `tmp/`, `coverage/`, `.pr-review/`,
`public/modules/`) keeps the checkout, and its why names it. Commits beyond
`origin/main` keep the checkout unless every one is already on
`origin/goal/<goal>`: when a checkout is ahead, P runs one `git fetch -q origin`
per owning repository per pass (in `repo.path`, never in the checkout, never
with `--prune`, a refspec or `--force`), asks the same repository once, with
`git ls-remote --heads origin`, whether origin
still has the branch, and then counts the commits on `origin/goal/<goal>`. A
fetch that fails, or a branch origin does not have, keeps the checkout; a stale
local tracking ref alone does not prove remote existence. A pass with nothing
ahead of `origin/main` fetches nothing. The preview records the count and the remote branch, and the apply
recheck compares them. Goal metadata,
checkout ownership, HEAD, and activity are recorded in the preview and fully
rechecked under the goal-worktree lock (`runner/goal-worktrees.lock`, the one
`placeGoalWorktrees` makes a checkout under) before each removal. A `git worktree`
add or remove takes seconds on a busy disk, so neither is held under the shared
runner lock, whose strict writers wait only 5 s. The lock-held
recheck reads only that goal and checkout, without repeating the full tidy
inventory or byte estimates; unrelated caches, transcripts and checkouts stay
outside the allocation/admission critical section. Git removes only
the checkout without `--force`; its branch and every goal document, including
`GOAL.json` and `LOG.md`, stay unchanged. When the goal starts, the runner's
existing `placeGoalWorktrees` recovery calls `addGoalWorktree` on that branch.
During a disk-pressure pass only the 72-hour age condition is relaxed; all
other checks remain identical. Invalid or unreadable metadata, ignored local
state, active work, unknown ownership, or changed preview evidence means keep.
Nested cache targets are omitted when the checkout itself is selected. The
`node_modules/` narrowing of the ignored-files guard was made by a plan session
on 2026-11-07 and stands; the desk may narrow a tidy guard when the rule's
never-removed boundary is kept (Martin, 2026-11-08).

**W — what is left under `~/mc/work/`.** The workareas were retired on
2026-11-03 (goal `mc/no-work`, [`mc-work.md`](mc-work.md)), and nothing makes
one any more. Every directory there is listed under W, never as routine, with
its verdict: kept because a process stands in it, because it holds more than
checkouts (its files are named), or because one of its checkouts is not
releasable — `releaseVerdict` says why: uncommitted changes, commits main
lacks, or a conflict nobody can settle — or a target, `a retired workarea:
<repos> landed with nothing uncommitted`. A target is removed only when the
list says `person: true`: `mc tidy` sets it unless `MC_HEADLESS=1`, and the
runner's daily apply never does, so there each one is kept with *only a
person's mc tidy --apply removes one*. The apply hands each checkout back with
`git worktree remove` without `--force` and `branch -D`, then removes the
directory; a checkout git refuses keeps the whole area. **U — an old execution area.** Nothing closes one any more, so tidy
judges every one under the step root as W judges a workarea, with the same
`person` rule and the kind `orphan-step-area`; one left directly under `~/mc`
is only listed.

**L — loose transcripts and leftovers.** What G leaves, by T1–T5, first
match wins: no cwd, kept; touched within `--days`, kept; its cwd gone,
removed; its cwd in an area, removed unless it is that area's latest; outside
the work root, kept. A `<uuid>/` with no transcript beside it and nothing
inside touched within `--days` is a leftover and goes.

**R — foreign worktrees.** Worktrees git knows of outside the work root
(`/private/tmp/claude-*`, `memoro/.claude/worktrees/agent-*`) are listed with
the rule `foreign-worktree` and never removed. After an apply,
`git worktree prune` runs on both repositories.

**K — slug directories no repository mc knows has.** The gate's directories
(`~/mc/gate/<slug>/` and `~/mc/gate/<slug>-freshen/`), its dependency cache
(`~/mc/gate-cache/<slug>/`) and its selection state
(`~/.memoro/mc/selection/<slug>/`) are named by `repoFileSlug` of a repository's
path, a hash of it, so a moved repository leaves its old directories where
nothing reads them again. A slug is known when it hashes to a repository's bare
path or its checkout (`defaultRepos`), and `<slug>-freshen` is known by its
`<slug>`. A known slug is never a target, whatever its age. An unknown one goes
when no file under it was touched within a day and no process stands in it
(`processesStandingIn`), through `rmTree`, which takes read-only files too. A
slug that is not a direct child of its root is refused at the apply. Measured
2026-10-25, after the move to `~/mc/repos/*.git`: `~/mc/gate-cache/memoro-a66fc130/`
(the hash of `/Users/martinforsberg/memoro`) held 2 GB until it was removed by
hand, and `~/.memoro/mc/selection/` held `memoro-1ee6756a`, `memoro-76f950b8`,
`memoro-ffede537` and `memoro-cli-1d5e7a04` beside the live `memoro.git-17111bc1`
and `memoro-cli.git-365b96c6`.

The known slug's `candidate/` is the standing measurement checkout, kept while the repository is known and never removed by tidy or pressure cleanup (its `node_modules` is a prepare-cache clone sharing blocks).

**A — gate-cache entries.** `~/mc/gate-cache/<slug>/<key>/` is the gate's dependency cache (`prepare-cache.js`): a `node_modules` a green `npm ci` left, with a `meta.json` whose `at` a store sets and every hit renews. Under a slug a repository mc knows has, an entry no round has used for fourteen days (`PREPARE_CACHE_MAX_AGE_MS`) goes, judged by `meta.at` or, without a meta, by the directory's own mtime; a `<key>.tmp-<pid>` staging directory goes once it is a day old, since a store that is running renews its mtime. Removal is through `rmTree`. A round that is cloning an entry as it goes falls back to `npm ci`, which is why no lock is taken. An entry under a slug no repository knows is K's, and goes whole with its slug.

**B — rebuildable caches.** `src/mc/tidy-caches.js` enumerates only the following
paths. This is used by ordinary unattended tidy and disk-pressure passes.

- Under `~/mc/runner/scratch/<stem>/`: `native-phone/derived`,
  `native-phone/packages/repositories`, `native-phone/packages/artifacts`,
  `native-phone/authorization-home/Library/Caches/org.swift.swiftpm`, and
  `native-phone/host/ios/App/App/public`. The regular `.mc-scratch.json` must
  identify the runner, match the stem, and record valid ordered start/end
  times. Its owning `goal:<programme>/<goal>` must also be `done` or `dropped`
  in a valid active or archived GOAL.json. An ended build may still supply
  compilation evidence to review, so unfinished, missing, invalid or reopened
  goals retain the outputs. A cwd or open file anywhere in the session retains its caches.
  Source checkouts, source web assets, logs, manifests, authentication files
  and the ownership record stay. These finished-goal outputs need no age delay.
- In Git-registered worktrees under `~/mc/`: only
  `.wrangler/dev-server/measure/bundle`. A live registered dev server or a
  process cwd anywhere in that worktree keeps it; so does an open bundle file.
  Local databases, settings and server state stay.
- `~/Library/Caches/org.swift.swiftpm`;
  `${MC_HOME}/build/ios-derived`;
  `~/Library/Containers/com.apple.CoreDevice.CoreDeviceService/Data/Library/Caches/AppInstallationBinaryDeltas`;
  `~/Library/Containers/com.apple.mediaanalysisd/Data/Library/Caches/com.apple.mediaanalysisd/com.apple.e5rt.e5bundlecache`.
  Only these generated caches are eligible. iOS archives and the simulator
  runtime stay; a cwd elsewhere in `${MC_HOME}/build` keeps its derived cache.

Shared caches and worker bundles retain **72 hours**, independent of `--days`,
judged by the newest mtime anywhere in the cache, directories included.
Ownership and use are asked before a cache is walked, and the walk ends at the
first file that is too new (the native-phone outputs, which have no age delay,
are walked whole). Every
cache needs complete cwd and open-file evidence. Symlinks in the path to a
cache are refused; links inside a cache are unlinked without following them.
Unexpected file types and unreadable metadata retain the cache. Discovery
reads directory/file metadata, the runner ownership record and the owning
goal metadata; cache payloads and authentication files are never read.

The preview records a hash of the complete tree metadata and its owner.
Immediately before each removal, apply gathers that one cache's facts again:
ownership, process/server state, open files and full tree hash, with use asked
once more after the walk. A replaced directory, nested edit, new writer, changed owner or
unregistered worktree is retained. Only exact cache shapes can be removed,
even if a list is edited to name a broader parent. A cache inside a worktree
or area already selected for removal is omitted as a separate target, avoiding
double removal and double counting.

The OS-managed simulator dyld cache is not automatically purged: tidy has no
writer-ownership/idle receipt for it. Arbitrary temporary test fixtures without
ownership records are not adopted. The existing 14-day gate-cache policy and
Docker BuildKit cache protection remain unchanged.

**S — completed runner scratch replay worktrees.** The runner makes
`~/mc/runner/scratch/<stem>/` for each session (`MC_SCRATCH`) and writes
`.mc-scratch.json` into it: `{ schema: "mc-scratch", owner: "runner",
runner_pid, session, kind, stem, started }`, and `ended` and `exit` when the
session is over. Under it only two kinds of immediate child are judged: a
directory with a `.git` (a replay or probe worktree) and one named
`DerivedData`. A worktree must be registered in its owning repository's Git
worktree list. Each goes only when every applicable condition is proved, and
stays with the first that is not:

- with a record: it is a readable regular file, names `owner: "runner"`, a
  session and a start, and either has `ended`, or has no `ended` while its
  `runner_pid` is gone: that pid is not alive, or now runs something other
  than `mc run` (memoro-cli#1362). Such a session is a gone runner's, and the
  candidate is judged by the guards below as an ended one is. A `runner_pid`
  that is not a whole positive number keeps the item, and so does a `ps`
  failure; a record with no `ended` whose runner still stands is unfinished
  and kept. Invalid, unreadable or foreign records are never treated as absent;
- only when the record is absent, a worktree (never marker-less `DerivedData`)
  may use legacy proof: the exact scratch stem has both a regular
  `runner/log/<stem>.json.err` and `<stem>.jsonl`, with canonical paths inside
  the configured log root. `writeSessionLogs` writes `.json.err` only after
  the session resolves. Missing, ambiguous or escaped receipts keep the tree;
- `lsof` answers, and no process stands anywhere in the scratch directory;
- for a marker-less worktree, no file is open anywhere in its scratch session
  (marker-owned worktrees retain the existing candidate-open check);
- for a worktree: `git status --porcelain --untracked-files=all` is empty, and
  the owning repository and exact HEAD are read from Git. A detached HEAD is
  eligible: at apply, before removal, tidy retains that commit at
  `refs/mc/retained-replay/<full-sha>` in the owning repository if no ref
  already contains it. An existing different value or failed retention keeps
  the tree; dry runs never create refs;
- the pass's open-file read answers, and no process holds a file open in the candidate.

A worktree is removed with `git worktree remove` in its own repository,
without `--force`, after the [last question](#the-last-question) rechecks
registration, clean state, identity, HEAD, any legacy receipts,
process/open-file state and retention. A changed
tree, session directory identity (device/inode/birth time), worktree identity
or receipt stays. `DerivedData` uses `rmTree`. Logs, patches,
receipts, memory, other scratch children (except B's exact generated-cache
paths) and the parent directory stay. Apply
also requires the canonical target path to remain inside the scratch root and
have its exact allowed shape. Age and pid absence alone are never proof. This
rule runs in routine unattended tidy, including disk-pressure passes;
marker-less `DerivedData` is never adopted. Before 2026-11-05 the chore pass
removed every scratch directory not touched for two days, including evidence;
that sweep is gone.

**S-whole — an ended session's whole scratch directory.** An ended session's scratch directory goes whole once untouched for 7 days (72 hours under pressure), unless its stem or path is named in an unfinished goal's GOAL.json or LOG.md or in a waiting proposal; then it stays until that goal is finished. Each step of the decision is in the list with its reason:

- *Ended* is S's own test on `.mc-scratch.json`: the record names the runner and the session, and either has `ended`, or has no `ended` while its `runner_pid` is positively gone. A directory with no record is legacy and qualifies under the same age only when no process stands in it and no file in it is open.
- *Untouched* is the newest mtime of the directory itself and of its direct entries.
- *Unfinished* is any goal whose GOAL.json does not validly say `done` or `dropped`. A goal whose GOAL.json is missing or does not parse is read as unfinished: what it names is kept, and nothing else is held. *Waiting proposal* is a file `areas/<repo>/<area>/proposals/*.md` under the work root; `archive/` names nothing, and neither the old root `proposals/` nor a programme's `proposals/` is read. A goal or proposal file that exists but cannot be read keeps every directory, with its why.
- A directory named by an unfinished goal or a waiting proposal is kept whatever its age, and its why names the reference (`S-named`).
- A directory is kept when a process stands in it or holds a file open in it; when it still holds a git worktree (a `.git` at depth 0 to 2) after S's worktree step, so a clean worktree S removes first goes through git and retains a detached HEAD as S always does; when S or B keeps something in it for its own reason (a dirty worktree, a registered export that does not verify, a marker-less `DerivedData`, a B cache whose goal is unfinished); when `exports/` holds an entry no receipt names; or when any fact cannot be read.
- Removal is `rmTree`, after the list. Right before it the directory is judged again on fresh facts, and it is kept when its identity changed, when it became named or touched since the list was written, or when a worktree is still in it.

**C — Codex session transcripts.** A Codex session transcript under `~/.codex/sessions/` goes once older than 7 days and not held open; Codex's databases are never touched. The rule takes a regular `sessions/YYYY/MM/DD/*.jsonl` file (never a symbolic link), judged by its mtime and by the pass's one [open-file read](#recursive-open-file-evidence), and a date directory whose entries are all such transcripts goes with them, through `rmdir` only when it is empty. An empty date directory untouched for 7 days goes too. `CODEX_HOME` is honoured. Nothing else under the Codex home is read or removed: the `thread_history_*.sqlite` and `logs_*.sqlite` databases, `generated_images/` (F), and every entry outside `sessions/`. A compressed `sessions/*.jsonl.gz` is not a `*.jsonl` file, so C keeps it, as "not a session transcript"; whether C should cover it is a question for planning.

### E — residue of ended work

The units are archived programme directories under `archive/programs/`
and `archive/projects/`, the legacy `archive/goals-plain-cleanup-20261102/`
directory, goals under `archive/**/goals/` and
`programs/<programme>/goals/.archive/`, and dropped horizons or horizons
reached more than 30 days ago. An open or reopened horizon and a refused
archive still in its live location are not units. The unit stays; only
eligible contents go.

At listing and again before the removal, its record must match byte for byte at
the same relative path in the backup clone's `refs/remotes/origin/main`; the
match is by git object id, read from one listing of that ref. For a
goal that means `LOG.md` (or `README.md` if absent); for a programme the
reverse; for a horizon `horizon.json`. A nested goal needs its own match
even inside a backed-up programme. Missing or differing records keep the
unit's contents with `not yet in mc-state`.

E names only these classes:

- Checkouts: directories with `.git`, [goal code copies](mc-backup.md#what-goes-to-the-repository),
  `design-worktree/`, `baseline/`, or a directory with `package.json` beside
  `src/`. A markerless copy or one with a stale Git pointer may go as a
  tree. For a recognized checkout, E requires empty
  `git status --porcelain --untracked-files=all` output and proof of
  publication against local tracking tips that origin still advertises, at
  listing and again at apply. For a standalone checkout, every commit
  reachable from refs, reflogs or HEAD must be covered, and the repository
  may not own another worktree. A linked checkout's HEAD must be covered;
  Git removes the checkout without force and leaves its common repository
  and branch alone.

  Unlike D, E does not check the index for assume-unchanged or skip-worktree
  entries. Its status check also omits ignored files. Empty status does not
  prove there are no local edits: a standalone checkout that passes the
  other checks is removed as a tree, including edits that status missed.
- `node_modules/`, `.wrangler/` and `shots/`.
- Binary files (a NUL in the first 8,000 bytes), and files over 50 MiB.

Unit records and ordinary text outside named trees stay. Every loose file
under any `evidence/` directory stays whatever it is (reason `evidence`):
evidence may be the only source of a release, and the backup copies no
binaries (Martin, 2026-12-21, after rule E removed French A1 and A2 chapter
media before their production release). The rule is for loose files: a named
tree under `evidence/` (a checkout, `node_modules/`, `.wrangler/`, `shots/`)
still goes whole. Design pictures under `designs/`, files excluded by name from
backup, symlinks and unreadable entries stay; a named tree with a protected
descendant is kept whole.
Occupied trees, nested Git checkouts inside a named tree, cross-filesystem
entries and hard links inside a named tree also prevent recursive removal.
Changed identities or missing safety evidence keep the target.

Runner transcript pairs are a separate class: `<stem>.jsonl` or
`<stem>.jsonl.gz` with `<stem>.json.err`. A finalized runner scratch marker
or a unique match between the session summary and runner ledger can establish
an archived goal or programme owner. The owner must have a backed-up unit and
must no longer be live. Runner-generated archive, manager, desk, decision and
learning stems without such an owner are eligible when both members are more
than 14 days old. Other unknown owners, incomplete or ambiguous pairs, open
files, live scratch references and receipts still needed by S are kept.
Immediately before unlinking, tidy rechecks both members for openness and
checks again that S does not need the pair. Missing evidence is a keep.
The list uses kind `ended` and names the class or owner and the keep reasons.

### Y — landed and ended local branches

Y considers only `refs/heads/` in bare repositories under `~/mc/repos/`.
It keeps heads held by worktrees (including rebase or bisect), live goals
(canonical, converted and carried-PR branches), or open pull requests. It also
keeps `main`, the
origin default branch, the bare repository's HEAD branch, and symbolic refs
and their targets. Failed or ambiguous reads keep the branches that need them.

A branch is **landed** when its tip is an ancestor of an `origin/main`
confirmed by origin, or exactly the head of a PR merged into `main`.
A commit after a merged PR head does not inherit that verdict. A branch
not landed or held is **ended** after at least 14 days without change. The
last reflog entry must name the current tip; only an absent or empty reflog
allows the use of the tip's commit date instead.

Before removing an ended branch, tidy runs the current
[backup scan](mc-backup.md#the-secret-scan), including its allow list, even
when mc-state already holds the tip. It creates a
[branch archive ref](mc-backup.md#archived-branches) if needed and verifies
the exact tip with `ls-remote`. A failed push keeps every branch that push
carried, even if a ref reads back correctly; a later run can verify an
already stored tip without pushing it again. A scan match or failed archive
read, push or verification does not block unrelated landed deletions.

Before deleting, apply checks the repository again, reads origin, the open
pull requests and the local holds again, and keeps a branch whose verdict can
no longer stand on them. It deletes only
the exact listed local tip, and a refusal is recorded for the next run to
retry. After Y removes one or more heads in a repository it runs `git gc`
with Git's default prune grace. The list uses kind `branch` and names the
landing or archive reason; GC bytes and failures are reported separately
from the branch count. Y does not delete GitHub branches or prune other ref
namespaces.

### D — finished desk and runner checkouts

- **Desk and curation.** A registered linked worktree below `martin/work/`
  or `runner/work/manager-curation/` is eligible only when its newest
  filesystem change is more than 3 days old, no process stands in it, and
  its branch passes Y disregarding only this checkout's own registration.
  A known exact PR landing must be more than 3 days old too. A locked,
  missing or ambiguous checkout stays, and so does a detached one outside
  `martin/work/`. Git must prove the index is
  ordinary (no assume-unchanged or skip-worktree entries) and the checkout
  clean, including untracked files and ignored files outside rebuildable
  directories. Apply rechecks the registration, tree, branch and cleanliness,
  and right before the removal asks again that no process stands in the
  checkout and that no file in it is open.
  An ended tip must be archived and verified before release. Git removes the
  checkout without force, then tidy rechecks branch holds and deletes only
  the inspected tip.
- **What a test run leaves in a desk worktree.** Below `martin/work/` alone:
  - *Age.* `node_modules/` and `.wrangler/` at any depth and `public/dist/`
    at the worktree's root do not count, and neither does the modification time
    of a directory that holds one of them (its other files do). Every other
    file counts, the generated ones below too.
  - *Ignored files.* Beside the rebuildable directories, these keep nothing: a
    `node_modules` link at the root, `wrangler.staging.json`,
    `tail-worker/wrangler.staging.json`, `infra/google/.build/`, and
    `infra/google/.terraform/` when it holds no state. A
    `.terraform/terraform.tfstate` holds none only when it names a backend
    type other than `local` and lists no resources. Any other ignored file
    keeps the checkout.
  - *A detached worktree* goes on the same conditions, 3 days after its last
    change, when its commit is in main; no branch is removed. A commit that is
    not in main keeps it.
  - A worktree with a rebase, merge, bisect, cherry-pick or revert under way
    stays.
- **Design work.** An idle entry in `martin/design-work/` untouched for
  30 days can lose `node_modules/`, `.wrangler/`, `shots/`, binary
  files and files over 50 MiB, with E's file and tree protections. Checkouts
  are not swept. Hard-linked design files stay; eligible standalone files
  are unlinked without changing their mode.
- **Claude jobs.** A readable `state.json` must say `done` or `failed`,
  the job must be idle and its tree untouched for 7 days. Only `tmp/`
  (if it contains no checkout or protected entry) and linked worktrees
  registered in the code repositories and passing the checkout test above
  may go. `state.json`, `timeline.jsonl` and other job material outside
  those targets stay.

The list uses kind `desk` with reasons for targets and keeps. Apply rechecks
the target and its containing design or job entry. Checkout and branch
removal are reported separately: `checkout removed, branch kept: <reason>`
means the directory went but the branch did not.

### Registered source exports

The approved shared standard (Martin, 2026-11-09). It applies to every programme:

> A disposable source export is created by mc from a retained commit in a
> configured repository, for explicit repository-relative paths and one
> positively identified runner session. Its reconstruction receipt remains
> outside the removable tree. Reuse requires the same source, selected paths
> and unchanged export contents. The owning session may explicitly release
> the export; otherwise it becomes eligible after that session has ended.
> Removal writes a target list first and immediately rechecks ownership,
> source availability, contents, filesystem identity and process/open-file
> evidence. Failure or uncertainty retains the export with its reason.
> Unregistered contents, changed or additional files, legacy directories,
> evidence, patches and session records are not eligible under this rule.
> Pressure recovery relaxes none of these conditions. A configured dependency
> link may be unlinked only as an explicitly recorded attachment; its target
> is never traversed or removed.

What it means in `src/mc/scratch.js` and `mc scratch` (the command help is `mc scratch --help`):

- **Layout.** `<scratch>/<stem>/exports/<id>/` is the removable tree and nothing
  else; `<scratch>/<stem>/.mc-exports/<id>.json` is the receipt, outside it. The
  source is kept as `refs/mc/retained-export/<commit>`. `<id>` is the first 12
  hex digits of the commit and the first 16 of a key: sha256 over the repository
  name, the full commit and the canonical path set. No other directory under
  `exports/` is a target.
- **Creation.** `mc scratch export --repo <repo> --ref <ref> --path <path>…`
  needs `MC_SCRATCH` to name the runner-owned scratch directory exactly (its
  record names the runner, the session and a start, and no end). The ref is
  resolved once to a full commit. Paths are literal relative names, normalized,
  deduplicated and sorted. Absolute, traversing, wildcard, empty and `.git`
  selections are refused; `.` is the whole repository. The inventory is one
  `git ls-tree -r -l -z`. Contents stream from `git cat-file --batch` in whatever
  pieces the pipe delivers, never buffered whole; each object's id and size are
  checked before its file is written with `wx`. Regular and executable files (modes 100644, 100755) are written as
  committed. A selected symbolic link, submodule or other entry is refused, not
  omitted. No checkout and no `.git` is made. A failed creation removes its own
  partial tree; an interrupted one leaves a directory that no receipt names, and
  that is kept.
- **Retention.** The source ref is created with a zero old value, so an existing
  different commit fails creation. Retention is complete before the ready
  receipt is written, and it is never replaced or pruned by mc.
- **Receipt.** Written atomically, only after the tree verifies: schema, version,
  id, generation, state, key, owner (session, start, stem and the scratch
  directory's device, inode and birth time), repository (name and real path),
  commit, paths, retained ref, export directory identity (device, inode),
  inventory (path, mode, blob id, size) with its digest, bytes and the attachment
  if any. A receipt's own digest is never proof of its tree. The requested/listed
  id, receipt filename and payload id, export path and removal receipt path must
  agree; a mismatch is retained, never redirected.
- **Verification.** Every reuse, release and tidy removal runs the same check:
  the receipt's shape and key; the owner record names the same session and
  start, and the same directory; the configured repository and its real path; the
  retained ref names the commit; `ls-tree` at the commit for the literal paths
  equals the inventory exactly; the tree holds no entry that is not in the
  inventory, no directory outside it, and no link except a recorded `node_modules`;
  each file has the recorded size, mode and blob id (read in 1 MiB pieces, so
  memory is bounded).
  A `removing` receipt (a removal that stopped part way) may lack files, never
  add or change any. A receipt that does not verify is kept with its reason.
- **Reuse.** A repeated request in the same session, with the same key, returns
  the existing path only after verification. A changed tree is reported and kept;
  it is not overwritten. Create, reuse and release for one session are serialized
  in process and by a lock file in `.mc-exports/`. No scan of all scratch takes
  a lock.
- **Dependency link.** `--attach-deps <dir>` records one `node_modules` symlink to
  a prepared tree that holds `.memoro-deps.json`: the target's real path, device,
  inode and the marker's digest. Removal unlinks the link (`lstat`, never followed)
  and leaves the target and its contents as they were. A real `node_modules`
  directory, a different link, a changed target or any other extra entry keeps
  the export. The command installs nothing and runs no install script.
- **Release.** `mc scratch release <id>` previews by writing
  `.mc-exports/<id>.plan.json` (the receipt's digest and the export's identity) and
  removes nothing. `--apply` needs that plan and recomputes the decision; if the
  receipt, the tree, the link or the owner changed since the preview, it removes
  nothing and says so. The owning session may release while it still runs; no
  other process may stand in or hold a file open in the tree, and unknown process
  or open-file evidence keeps it. Explicit release reads only the selected
  receipt/tree. Immediately before each deletion, under that session's lock,
  re-read this candidate's receipt, owner, source, tree and attachment, compare
  with the saved plan, and refresh wall time, cwd and open-file evidence. Earlier
  inventory or another candidate's inspection is not deletion-time proof.
  Reject symlinked ancestors. Removal order: the receipt becomes `removing`,
  the recorded link is unlinked, the tree is removed through `rmTree` (which never
  follows a link), and the receipt becomes `released` with its time and bytes. The
  receipt, the plan's absence and every log, patch and record beside it remain.
  A permission error or partial removal is kept visible and retried safely.
- **Tidy (rule S).** A ready or `removing` export is a target only when its
  session has a recorded end, or its runner is positively gone (the rule for
  records without an end above), the tree passes verification, no process stands
  in it, and no file in it is open. It is listed as kind `scratch-export` with its
  identity; apply reads the fresh facts and removes only what the list still
  describes. Routine and pressure passes apply the same rule; pressure relaxes
  none of it. Only `<scratch>/<stem>/exports/<id>` with a receipt is ever a target.
- **Session end.** After the end marker and the finalized session logs are
  written, the runner awaits `mc scratch sweep` for its own scratch directory, in
  a bounded child process (no synchronous tree read or child wait on the runner's
  event loop). The sweep requires the recorded end, and touches nothing else. A
  refused or failed sweep is recorded as cleanup and changes no session exit, goal
  verdict or provider classification.
- **Not eligible, under this rule.** Unregistered exports, receipts that do not
  verify (malformed, forged, or whose inventory does not reconcile with the
  retained commit), dirty or registered worktrees of any other kind, and
  native-phone, host and public source stay under this rule. Logs, patches,
  results, session records and receipts in an ended, unreferenced directory now
  go whole under S-whole, after 7 days (72 hours under pressure); a directory
  that S-whole keeps keeps them too. Goal documents are not in a scratch
  directory, and their existing rules still apply.
- **Costs.** Git is reached for a fixed handful of commands per export (resolve,
  retain, list, and one list per verification), never once per file; the object
  reads are one streamed `cat-file --batch` per creation. No age threshold is added
  and no retention rule changes. Existing thresholds, lanes and the admission
  policy are unchanged.

## Recursive open-file evidence

The shared recursive check runs `lsof -nP +w -Fp +D <directory>`, keeping
diagnostics visible. Only exit 1 with no records and no diagnostics clears a
directory. Well-formed PID records on exit 0 or 1 identify open files;
timeouts and malformed or otherwise ambiguous evidence keep the candidate.

One diagnostic is not a doubt: `can't stat()` on a mount that neither holds
the candidate nor lies in it. `lsof` prints it on every call while a Docker
container runs, for namespaces and overlays the user may not read, and it says
nothing about files elsewhere. Every other diagnostic keeps the candidate.

A tidy plan asks about hundreds of directories and files, and an `lsof` per
question costs a scan of every process each time. The plan therefore reads every
open file once, with `lsof -nP +w -F0pn`, and matches the names against each
directory's and each file's real path. A real path that `lsof` would print
escaped (a backslash, or anything outside printable ASCII) gets its own check:
recursive for a directory, a batch of exact paths for files.

### The last question

A pass makes one inventory: the list is written from it, and apply does not look
through the disk again. Right before each removal that target alone is asked
again: the file or directory is the one that was listed, no process stands in
it, no file in it is open, and its rule's own conditions still hold on what is
there now (the record, the owner, the git state, the age). A target that does
not answer yes is kept with the reason. One read of the open files, of the
processes' working directories, of what goals and proposals name and of the
mc-state listing may serve several removals, for at most ten seconds after it
was read. A cache, a goal checkout and a source export make their own recursive
and fresh checks.

## Disk pressure

`src/mc/disk-pressure.js` is the one policy the runner, the deployer and a
Docker start share (goal mc/disk-headroom, 2026-11-05). It reads the
filesystem's own available bytes (`statfs` `bavail` × `bsize`) on the volume
under `~/mc/runner/scratch/`: never a sum of file sizes and never Docker's
reclaimable estimate. Gigabytes are decimal (1 GB = 1e9 bytes).

| | bytes | what it means |
|---|---|---|
| reserve | 20e9 | the floor kept for mc's operations |
| automatic cleanup | 30e9 | below it a pressure pass starts |
| admission | 20e9 | new heavy work is allowed at or above this independent floor |
| recovery target | 40e9 | a pass stops here, or when its safe steps are exhausted |

Admission uses the 20 GB reserve directly; there is no additional admission
headroom. Automatic cleanup starts below 30 GB and still targets 40 GB. **This is a
controlled-workload policy.** It holds back mc's own new work: a headless
session, a deploy script, a stopped Docker runtime's start. It does not stop
other applications, it does not cap a build that is already running, and it
never kills running work or changes what production runs. A running external
operation may use more than the headroom; the monitor then reports pressure
and blocks new mc work.

**A process of its own.** A cleanup is the daily one, one for space or a
person's `mc tidy --apply`, and one goes at a time on the machine, whoever
starts it (`src/mc/cleanup.js`). The runner, a deploy and a Docker start launch
`src/mc/cleanup-run.js` detached, at nice 10, with its output appended to
`~/mc/runner/log/tidy.log`. It writes its own result, so it
goes on when the runner stops, is updated or dies, and a new runner starts no
second one. A restart of the server, or of the systemd unit the runner lives in,
ends it. `mc tidy --apply` cleans in its own process and holds the same claim.

The claim is `~/mc/runner/cleanup.json`: the process by pid, start time and boot,
the kind (`daily`, `for space`, `by hand`), when it began and how far it has
come. A claim whose process is gone is released by whoever finds it, and what
the dead cleanup owed is written then: a daily one that left no `tidy` row gets a
failed one and is not tried again until the next day; one for space starts the
five-minute pause. The runner ends a cleanup that has written no progress for 30
minutes (its process group; of a by-hand one only its own process), and it
counts as dead.

**When it reads.** The runner reads every minute on its own timer
(`diskTick`), independent of the chores, the nightly and the lanes, and each
tick also looks after that claim; the deployer reads every minute while its
script runs, with or without a runner. A healthy reading writes nothing.
Admission is asked at the top of a lane's pass and before worktree/dependency
allocation, after waiting for a slot, then rechecked just before spawning; by
the deployer at the spawn; by `ensure` before it starts a stopped runtime. An
up runtime is not asked. A reading that fails is written as `unknown`, shown,
and refuses admission; cleanup and `mc tidy` still work.

**Below the lines.** A monitor's reading below 30 GB, and an admission below
20 GB, starts a cleanup for space at once, unless a cleanup of any kind is going
or a cooldown holds. At 20 GB or more nobody waits for it. Below 20 GB the runner
starts no session: the refusal names the cleanup (`below 20.0 GB; pid N is
reclaiming space now`), the same refusal asked again is not a new event, and a
session starts as soon as a reading is at 20 GB, also while the cleanup still
goes. A deploy and a Docker start wait instead: while any cleanup goes they read
every 5 seconds, say once that they wait, and go on at 20 GB. With none going
they start one for space, also after a daily or by-hand one that did not help.
They are refused when a cleanup for space they waited for has ended below 20 GB,
while a cooldown holds and no cleanup goes, when free space cannot be read, or
after 45 minutes of waiting in all.

**The pass.** A cleanup for space takes these steps, each measured after it, and
stops at 40 GB. One started below 30 GB finishes its pass even if the disk has
risen since.

1. finished goals archived through `archiveGoal`, as at every chore pass, by the
   runner before it starts the cleanup, because this writes the goals' state;
   every refusal is kept and logged as before, and no goal is set done to free
   space. A cleanup that a deploy or a Docker start begins has no such step;
2. tidy's pressure-eligible rules (`runTidy --apply`): rule S among them,
   but never E, Y or D;
3. Docker's images unused for three days, on a runtime that is already up
   (`tidyDocker` without `start`). A failed prune fails the pass. A runtime
   that is down is left down. A cleanup that a Docker start begins has no Docker
   step, so a start does not prune through the runtime it is starting.

The build cache is never pruned (§ Docker): no `builder prune`, no `system
prune`, no cap. A pass that ends below 30 GB — exhausted, no progress, failed
— sets `cooldown_until` five minutes ahead, persisted, so a restart does not
repeat it; so does a cleanup for space that could not be started or left no
result. A healthy reading clears it and the pressure state. The pass and the
admissions use separate persisted leases (`lease` and `admission_lease`) taken
under a strict runner lock: lock failure refuses new work. A lease names its
process by pid, boot and start time. Only a dead holder is replaced, without an
age-based takeover, and each lease excludes other holders of its own kind,
including ones with the same pid. An admission keeps its lease through
allocation and the synchronous spawn boundary, not the lifetime of the work.
A release that meets a busy lock does not fail its caller: it is said in the
log and tried again every ten seconds until it is written.
Competing admissions defer and remeasure on retry.

A person's `mc tidy --docker --apply` is recovery and may start the runtime
under pressure; nothing else starts one to inspect or to clean.

**What it writes.** `~/mc/runner/disk-pressure.json`: `{ status, available_bytes,
volume, policy, cooldown_until, cooldown_why, lease, admission_lease, last_cleanup,
shortfall_bytes, last_refusal }`. `~/mc/runner/disk-pressure-events.json`: the
newest 100 events (`EVENTS_KEEP`), each `{ at, volume, trigger, before_bytes,
after_bytes, measured_delta_bytes, estimate_bytes, steps: [{ name, ok,
estimate_bytes, removed, kept, errors, available_after }], errors, failed,
outcome, shortfall_bytes, admission }`, with at most 20 kept reasons and
errors per step. The estimate is what the candidates were said to hold; the
measured delta is what the disk gave back, and the two are never merged. A
refused admission with no pass is an event too, and so is a cleanup for space
that left no result (`outcome: died`). `disk.json` still carries the
runner's refusal as historical diagnostic data; it does not define current
page state.

**Where it shows.** `diskSummary` reads the state file and takes one fresh
statfs measurement; that reading alone supplies the current disk text in the
page and `mc tidy`. At 30 GB or more the output is one healthy measured line.
Between 20 and 30 GB it shows cleanup pressure while explicitly allowing new
work. Below 20 GB, or with an unknown reading, new work waits. The structured
`admission_blocked` flag keeps the page from labelling cleanup-only pressure
as paused sessions. Admission between 20 and 30 GB does not clear the cleanup
cooldown; the monitor continues retrying toward 40 GB.
It does not repeat a past refusal, cleanup outcome, measured/estimated gain,
protected-data note, target shortfall or expired cooldown. Under pressure or
when measurement fails, it shows the current measured value or measurement
failure, and only a still-future retry time. The page's top-level pause notice
also follows this fresh summary, never the saved `disk.json` line. `--json`
keeps `last_refusal` and `last_cleanup` as named diagnostic history alongside
the current `available_bytes` and `status`; history is not erased to simplify
the human presentation.

While a cleanup is going, its line follows the disk line, in the page and in
`mc tidy`. The word in brackets is `daily`, `for space` or `by hand`; what is
back is the measured change in free space since it began:

```
disk: cleaning since 07:34 (for space) — looking through the disk
disk: cleaning since 07:34 (for space) — 129 of 340 removed, 3.2 GB back (measured)
disk: cleaning since 07:34 (for space) — Docker's images
```

The 18 GB lost in two hours that started this goal has not been attributed:
neither Docker nor any other writer is named as its cause here.

### The list file

Every run, the dry run too, writes `~/mc/runner/tidy/<yyyymmddThhmmssZ>.json`
with `writeJsonAtomic` before anything is removed:
`{ at, rules_version, days, person, pressure, targets: [{ path, kind, rule, why, bytes, identity? }], kept: [{ path, rule, why }] }`.
`person` says whose run it was (W); the apply reads it back from the file.
`pressure` is true only for a disk-pressure recovery pass; it excludes E,
Y and D, permits younger P worktrees and uses the shorter S-whole window.
A P target also records goal stage/status and exact metadata, branch,
HEAD, owner, Git common directory,
worktree identity, and activity time.
`--apply` reads that file back and acts on its `targets` only. Each one gets
[the last question](#the-last-question): its realpath must lie under the root
its kind allows, in the shape that kind has, and its rule must still say so on
what is there now. For F,
the target must also still be the same regular file (device, inode, size and
mtime) as the written list. A target that fails a check, or whose check
throws, is kept with the reason.
What happened is appended to the same file as `applied: [{ path, ok, why }]`,
with `checkout_removed` and `branch_removed` for D releases and a separate
`gc` list when Y ran GC. The outcome is logged as `tidy` with counts. The
newest 30 list files are kept.

### When it runs

`mc tidy` by hand prints the disk (§ Disk pressure), the counts and bytes per
rule, the first ten targets, every keep worth reading, and the list file;
`--json` prints the list with `disk`. The bytes are the list's estimate. The dry
run removes nothing and may always run. `mc tidy --apply` holds the machine's
one claim while it works: while another cleanup is going it starts nothing,
exits 1 and says `a cleanup is already going (daily, pid 1234, since 07:34) —
nothing was started; its output is in ~/mc/runner/log/tidy.log`.

The runner runs tidy once a day: its chore pass starts the daily cleanup in a
process of its own (`tidy (daily): started beside the work, pid N`) and goes on.
While another cleanup is going it starts none, and a later pass does. The
cleanup writes the day's `runs.tsv` row (kind `tidy`, note
`freed=<bytes>,items=<n>,kept=<k>`, with Y's GC result when present) and the
`tidy (daily): …` line in `runner.log`, also when it fails. E, Y and D appear in
an ordinary dry run, but only the daily cleanup can remove their targets.
Neither a manual `mc tidy --apply` nor a disk-pressure pass enables them;
`--days` does not change their windows.
S-whole and C run both daily and under pressure: a pressure pass takes an
ended scratch directory after 72 hours instead of 7 days, and C's seven
days hold in both. In the chore pass `runner.log` moves to `runner.log.1`
once it passes 32 MiB
(`RUNNER_LOG_MAX_BYTES`).

### Docker

Docker's images are not files under a root, so they are not in the list.
`tidyDocker` (`src/mc/docker.js`) prunes them after the list has been
applied: `docker image prune --all --filter until=72h`. Docker itself never removes an image that a
container uses, so a running gate or dev server keeps its own. The dry run
removes nothing and reports `docker system df`'s reclaimable sizes. Those
sizes are an upper bound, because they ignore the three days. A failed prune
is printed as a line and makes the run exit 1. The file half still stands.

The runtime is asked through `runtimeOf`, which on OrbStack means
`orbctl status`, because any `docker` call starts the VM. A runtime that is
down is never started, not by the daily cleanup and not by `mc tidy --apply`.
It is left down and the output says so. `mc tidy --docker` tidies Docker and
nothing else. With `--apply` it starts the runtime through `ensure`, under a
lease for its own pid, and releases the lease when it is done, so the
runner's idle stop stops it again ([`mc-docker.md`](mc-docker.md)). Martin
asked for both on 2026-10-19. On 2026-10-10 OrbStack held 21 images (17 GB)
on an 8 GB machine whose disk was 98 % full. `mc deploy` no longer prunes
after a container rollout; memoro's `scripts/container-image.mjs --build`
prunes on the machine that builds. This keeps three days.

The build cache is never pruned. It was, from 2026-10-19 to 2026-10-25, with
the same three days, and OrbStack's builder was capped at 4 GB besides. With
the cache gone every deploy rebuilt the avatar-motion image from nothing: its
torch, pip and LivePortrait layers (1.45 GB compressed) are not reproducible,
so they came out with new digests every build, and every push to
registry.cloudflare.com re-uploaded them for most of an hour before a layer
commit timed out. Martin removed both on 2026-10-25. BuildKit's own GC bounds
the cache.

The daily cleanup's `tidy (daily)` line ends with what Docker reclaimed
(`· docker: images 12.4GB`), and has no such ending when
the runtime was down.

### Never touched

A retired workarea outside a person's `--apply`, and one with anything in it
but landed checkouts; any `memory/` under `~/.claude/projects`; `runs.tsv`;
`~/.memoro/mc/gate-rounds.jsonl`; `project_log.md`; Codex's databases
(`thread_history_*.sqlite`, `logs_*.sqlite`) and everything under the Codex
home outside C's transcripts and F's named image groups; production data;
anything outside the roots above. E and D leave protected records and design
pictures as described in their rules; Y and D do not remove heads held by live
goals or open pull requests. No `git worktree move` and no forced worktree
removal. Worktree and ref removals go through Git; ordinary files go through
Node's filesystem API, with no shell, no `find` and no globbing.

Checkouts stay if they fail their rule's Git checks for local changes or
for landing, publication or verified archival. These checks do not all
prove the same thing: [D](#d--finished-desk-and-runner-checkouts) keeps a
checkout with an unreadable or nonordinary index, while
[E](#e--residue-of-ended-work) relies on porcelain status for local changes
in recognized archived checkouts. E does not guarantee that uncommitted
edits hidden from status will stay.

## How it is tested

`tests/mc/goal-archive.test.js` covers archive checks, worktree removal,
archive rows and phase renumbering. `tests/mc/tidy.test.js` covers the
per-root rules and rechecks on fixture facts, rule S on a temporary scratch
root with fake git and lsof, and the disk lines of the printout. S-whole is
tested on the same kind of temporary scratch root: the seven-day and 72-hour
windows, an ended, unnamed session taken whole, each keep with its own reason
(six days, a live or unreadable record, a worktree still held, a process,
an open or unknown file, a legacy directory's marker-less DerivedData), the
references of unfinished goals and waiting proposals against done, dropped and
archived ones, a goal file that cannot be read, the git order of a clean
worktree before its directory, and the apply's recheck. C is tested on a
temporary `CODEX_HOME`, with the open-file fake, a symbolic link, the date
directory it empties, a young transcript, and the databases beside it left
alone.
`tests/mc/run.test.js` drives the policy through the runner's fixture: the
exact line and one byte under it, recovery to 40 GB, exhausted candidates and
the persisted cooldown across a restart, an unreadable disk, two lanes at
once, a lease another process holds, a failed Docker prune, the monitor while
a session and a chore run, archiving under pressure and the bounded history.
`tests/mc/commands/deploy.test.js` and `tests/mc/docker.test.js` cover the
deploy script and a stopped runtime held back, and no build-cache prune. No
test fills a disk; real Git semantics beyond the fake's answers are not
claimed, and `git worktree remove` without `--force` is the runtime backstop. No historical execution record
is a substitute for a fresh release verdict.
