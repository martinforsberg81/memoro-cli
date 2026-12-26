# mc backup — mc's records in the private repository mc-state

mc's own state — programmes, goals and their logs, horizons, areas and
proposals, the desk's items and lessons, the archive and mc's ledgers — lives
on one machine, in the work root (`~/mc`) and the mc home (`~/.memoro/mc`)
([mc-layout.md](mc-layout.md)). `mc backup` commits its records every hour to
the private Git repository `martinforsberg81/mc-state`, and `mc backup restore`
writes them into mc on another machine, a Mac or a Linux machine, when the
first is unavailable. The repository is a backup, not a mirror: the state is
used on one machine at a time. Its main branch holds records. Separate refs
hold copies of unpublished or archived code branches; mc never builds or
merges in mc-state.

```
mc backup                                          one run: copy, commit, scan, push
mc backup install                                  run mc backup every hour
mc backup status                                   the last push, what it held, what no list names, the schedule
mc backup restore [--from <git url or path>] [--replace]
```

`src/mc/commands/backup.js` routes them; the run is `src/mc/backup.js`, the
schedule `src/mc/backup-install.js`, the status `src/mc/backup-status.js`, the
restore `src/mc/backup-restore.js`.

## What goes to the repository

One table decides: `src/mc/backup-scope.js` gives every top-level entry of
`~/mc`, `~/mc/martin`, `~/mc/runner` and `~/.memoro/mc` a disposition and its
reason — `copy`, `leave`, or (for `martin` and `runner` in the work root) a
table of its own. An entry the table does not name is not copied; the run
warns `mc backup: <path> is in no list of src/mc/backup-scope.js — not copied`
and `mc backup status` names it until the table does. A new kind of record is
therefore a line in that table, not a silent gain or loss.

**Copied:** `programs/`, `archive/`, `areas/`, `proposals/`, `brief/`, `pm/`,
`helper/`, `manager/`, `i18n/` and `queue.md` of the work root; `items/`, `lessons/`,
`horizons/`, `designs/`, `design-work/` and `handoff-*.md` of `martin/`;
`programme-turn/`, `archive-turn/`, `deploy-releases/`, `manager-turn/`,
`layout.json`, `models.json`, `billing.json` and `learning.json` of `runner/`;
`jev/`, `keys/`, `lanes.json`, `deps/` and `gate-rounds.jsonl` of the mc home.

Inside a copied entry only text files go, with these exceptions and limits:

- Pictures (`png`, `jpg`, `jpeg`, `gif`, `webp`, `svg`, `avif`) go only from
  programme designs (`programs/*/designs/`), `martin/designs/` and
  `martin/horizons/`. Every other binary file (a NUL byte in its first 8,000
  bytes) stays.
- No file over 50 MB goes anywhere (GitHub refuses files over 100 MB).
- A directory holding `.git` (a worktree or checkout) is never entered, nor
  `node_modules`, `.wrangler` or `shots/` wherever they are; symbolic links are
  not followed. A directory at `goals/<goal>/<repo>` (also under
  `goals/.archive/`) named after a code repository, with or without a suffix
  such as `memoro.incomplete-<date>`, is a copy of code even when its `.git`
  is gone, and is left out too (`isGoalCodeCopy` in `src/mc/backup-scope.js`).
- Locks, leases and pid files (`*.lock`, `*.lease`, `*.pid`, `WAKE`, `QUEUED`, `LOCK`)
  are skipped wherever they are.
- Three archived evidence files that hold live tokens are left out by name
  (`EXCLUDED_FILES`).

**Left out**, each with its reason in the table: worktrees and everything
rebuildable (`work/`, `repos/`, `self/`, `gate/`, `gate-cache/`, the work
root's dependency install, `martin/work/`, the runner's scratch, deps, step,
gate output and tidy areas, the mc home's shots, selection, gate evidence and
output, deploy, build, test times and nightly areas); runtime state (the
runner's and merger's JSON state, locks, queues, `WAKE`,
`martin/last-open.json`, dev servers, `runtime-secret-names`); the session
transcripts `runner/log/`, which hold credentials and are backed up nowhere;
`~/mc/restricted/`, `~/.memoro/secrets.json` (outside the mc home) and
`~/.memoro/mc/data-rights-cases/`, which never leave the machine; and the
backup's own clone, lock and status.

In the repository the work root's records are under `mc/` (with `mc/martin/`
and `mc/runner/`) and the mc home's under `memoro-mc/`. The file
`ORIGIN-HOME` at the top names the homes the records were written under, this
machine's `HOME` first, then the earlier homes of a restored state
(*Restore*, below).

## One run

`mc backup` keeps a local clone of mc-state in `~/.memoro/mc/backup/` (made on
the first run; its `origin` is the clone's configured remote, by default
`https://github.com/martinforsberg81/mc-state.git`). The push goes through
Git's own credentials on the machine; the repository holds none. A run:

1. takes `~/.memoro/mc/backup.lock`; while a live run holds it, the run prints
   `mc backup: another run is under way (started <hh:mm>)` and exits 0. A lock
   whose process is gone is taken over;
2. fetches mc-state's `main`, copies the records into the clone (a file whose
   size and modification time are unchanged is not copied again), deletes from
   the clone what is no record any more, writes `ORIGIN-HOME` and commits what
   changed;
3. scans every commit the push would send (below) and stops on a match;
4. finds each code repository's branches on no remote and the ones mc-state
   holds (below);
5. pushes the records to `main`, then the branches, then the deletions, and
   writes its status to `~/.memoro/mc/backup-status.json`.

Lines and exit codes:

- `mc backup: pushed <sha7> — <n> files changed, <size> in the repository`
  (exit 0). `<size>` is the total of the files the repository holds after the
  run. A run that only moves branches prints HEAD's sha with 0 files changed.
- `mc backup: nothing changed since <hh:mm>` (exit 0).
- `mc backup: stopped before pushing — <file> in <commit7> matches <pattern>;
  allow it in src/mc/backup-allow.js with a reason, or remove it` (exit 1),
  one line per file and pattern.
- `mc backup: <repo> branch <branch> matches <pattern> — left out of the
  backup` (warning).
- `mc backup: push failed (<reason>) — the commit is kept and goes with the
  next run` (exit 1). A fetch that fails, or any error in the run, gives the
  same line. The commit stays in the clone, and the next run pushes it with
  everything since.
- `mc backup: <path> is in no list of src/mc/backup-scope.js — not copied`
  (warning).

## The secret scan

Before any push the scan reads the patches of every commit the push would
send, for credentials and for query results from production: for the records
`<origin main>..HEAD` (from the clone's first commit before the first push),
for the branches each changed branch's commits beyond every
`refs/remotes/origin/*` of its repository. Each line a commit adds is tried
against the patterns in `SECRET_PATTERNS` of `src/mc/backup.js`:
`private-key`, `anthropic-key`, `openai-key`, `github-token`, `aws-key`,
`google-key`, `slack-token`, `jwt`, `credential-assignment` — a name ending
in `TOKEN`, `SECRET`, `PASSWORD`, `API_KEY`, `ACCESS_KEY`, `CREDENTIALS` and
the like, assigned a value of 16 characters or more as `NAME=value` or JSON
`"NAME": "value"` — and `d1-remote-result` (below). A Cloudflare token has no
shape of its own and is caught as an assignment. Binary files are not scanned.
A line names file, commit and pattern, never the value.

`d1-remote-result` is not a credential: it is a query result from production,
which holds users' rows. A remote D1 result — `wrangler d1 execute --remote
--json`, the D1 API, a Worker's `.all()` — carries a `meta` object beside its
`results` that says who served it, and the pattern is either of two of its
members with its value: `served_by` with a value of the form `v<n>-prod`, or
`served_by_region` with a region code in capitals. The member must stand where
JSON has one: after `{`, `,` or the start of the line (or an escaped line break
inside a JSON string), and before `,`, `}` or the end of the line, with its
quotes plain or escaped. So an indented result, a result on one line and a
result quoted inside a transcript's JSON all match, and a document that names
the key in prose, in backticks or in a table does not. A local result (`--local`,
served by `miniflare.db`) has neither member and passes. A result saved without
`--json`, as a table or as CSV, has no `meta` and is not caught: the scan is a
net for the common form, not a classifier of personal data. A vendor's
documentation that prints a whole example result does match, and is allowed by
path like any other example.

A match in the records stops the whole run's push, branches included, whichever
pattern it is. The commit holding it is not pushed by a later run: when the
records as they now stand are clean (the file was removed or its value taken
out), the run rebuilds its unpushed commits into one from the working copy, so
the match never leaves the machine; otherwise it stops again. The scan reads
only what a push would send: a file mc-state already holds is not read again
until its lines change.

A match that is neither a credential nor production data — an example in a
document, a test fixture — is allowed in `src/mc/backup-allow.js`
(`BACKUP_ALLOW`) by path as the repository has it (`mc/programs/…`; for a
code branch the path in its repository with `repo` set), pattern name and reason.
`*` in a path matches any run of
characters. The list lands through review like other code; the run does not
check that a reason is given.

## Unpublished branches

Each run also backs up the branches of the code repositories under
`~/mc/repos/` that are on no remote (a `refs/heads/<b>` with no
`refs/remotes/origin/<b>`), so unpublished goal work survives. Each goes to
mc-state as `refs/unpublished/<repo>/<branch>`; Git sends only the objects
mc-state lacks. A ref whose branch has reached origin or is gone is deleted
from mc-state. These pushes skip the code repository's hooks (`--no-verify`):
a pre-push hook guards pushes to that repository's own origin, not to mc-state. A branch whose new commits match a pattern is not pushed and
gives the left-out warning; `mc backup status` lists it.

## Archived branches

The [daily tidy](mc-tidy.md#y--landed-and-ended-local-branches) keeps an
eligible ended branch in mc-state before deleting it locally. It uses
`refs/archived/<repo>/<branch>`, or adds `@<sha7>` when that name already
holds a different tip. Archive refs are create-only: a matching tip is reused,
not overwritten; a name that cannot safely be created keeps the local branch.
Tidy uses the same scan for new commits beyond the code repository's origin
tracking refs and verifies the exact saved tip before deletion.

Of the branch refs in mc-state, `mc backup` prunes only its own
`refs/unpublished/` refs.
`mc backup restore` does not fetch `refs/archived/`. To recover one branch,
use the exact ref from the tidy list and fetch it in the code repository
(use an unused local branch name if the old name is taken):

```sh
git fetch <mc-state-url> refs/archived/<repo>/<branch>:refs/heads/<local-branch>
```

Include the `@<sha7>` suffix on the source ref if tidy recorded one.

## The schedule

`mc backup install` has the operating system's scheduler run `mc backup`
every hour, so the backup runs whether or not the runner does:

- **Linux:** the systemd user units `mc-backup.service` (oneshot,
  `<node> <mc entry> backup`) and `mc-backup.timer` (`OnCalendar=hourly`,
  `Persistent=true`, `RandomizedDelaySec=120`) in `~/.config/systemd/user/`,
  enabled and started. The service carries `HOME`, `PATH`, `MC_HOME`,
  `MC_WORK_ROOT` and, when set, `MC_REPOS_HOME`. When the user's lingering is
  off it warns, as the runner's service install does
  ([mc-run.md](mc-run.md#linux-user-systemd)): `mc backup install: lingering
  is off for <user> — the backup stops after a reboot until you log in;
  loginctl enable-linger <user>`.
- **macOS:** the launchd agent `se.memoro.mc-backup` in
  `~/Library/LaunchAgents/`, run at load and every 3,600 seconds, with the same
  environment and its output in `~/.memoro/mc/backup.log`.
- Elsewhere install refuses (exit 1) and names cron or a run by hand.

## Status and the desk

`mc backup status` reads the status file and the schedule:

- `mc backup status: last push <date hh:mm> (<sha7>), schedule <systemd
  timer|launchd agent> active` (or `not active`), then what the last push held
  — files, size, unpublished branches sent and removed;
- `mc backup status: no push for <h> hours — last error: <reason>` first, when
  no push has succeeded for six hours or more (counted from the first run when
  nothing was ever pushed);
- the last error, the unclassified entries and the left-out branches;
- `mc backup status: no run yet, …` before the first run.

When the backup is late the desk's opening says so at its top, in the launch
snapshot and in `mc martin brief`: `Backup: no push for <h> hours (<reason>) —
mc backup status`; `brief --json` carries `backup: { hours, reason }`
([mc-martin.md](mc-martin.md#opening)). The reason is the last error, else the time of the last run. Before the first run
there is nothing to say.

## Restore

`mc backup restore` on a Mac or Linux machine with mc installed fetches
mc-state's `main` and `refs/unpublished/*` (`--from` takes another Git URL or
path) into a temporary repository beside the mc home, then:

1. writes each file of `main` to its place — `mc/…` under the work root,
   `memoro-mc/…` under the mc home;
2. records the earlier homes from `ORIGIN-HOME` (all but this machine's) in
   `~/.memoro/mc/restored-from.json`, with the restored sha and time;
3. fetches each `refs/unpublished/<repo>/<branch>` into `refs/heads/<branch>`
   of that code repository when it is on this machine. A branch the repository
   already has at another commit is kept and named; a repository that is not
   here keeps its branches in mc-state and is named;
4. reads the state back: `mc programs list`, `mc goal list`, `mc martin get`
   and `mc martin horizons` must answer, and the restored text records that
   name a path under an earlier home are counted.

It writes no runtime file, so the runner starts clean, and it never writes the
`--from` source anywhere. Lines:

- `mc backup restore: <n> files from <sha7> (<date>) — programmes, goals,
  horizons and items read; <k> records name paths under <origin home>, read
  under <home>` (exit 0). A backup without `ORIGIN-HOME` says the records are
  read as recorded.
- `mc backup restore: this machine already holds mc state at <path> — nothing
  written; --replace moves it aside first` (exit 1). A machine holds mc state
  when the work root, its `martin/` or `runner/`, or the mc home has a
  top-level entry the scope table copies.
- `mc backup restore: the earlier state was moved to <path>` (with
  `--replace`).
- `mc backup restore: could not fetch the backup (<reason>) — nothing written`
  (exit 1); a fetch that fails moves nothing.
- `mc backup restore: <n> unpublished branches fetched into the code
  repositories`.

`--replace` deletes nothing. After the fetch has succeeded it moves the mc
home whole to `~/.memoro/mc.before-restore-<date>` and every entry of the work
root but mc's installation (`self`, `repos`, `bin`, `npm`, `node_modules`,
`package.json`, `package-lock.json`) to `~/mc.before-restore-<date>`, so the
running mc and the code repositories stay; a second restore the same day takes
`-2`, `-3`. Restore does not set up the machine: tools, logins, the network and
the runner's service are not its work.

### Recorded paths after a move

Records keep their recorded paths as history; a restore rewrites nothing.
Where mc reads a recorded absolute path as a live file, a path under one of the
homes in `restored-from.json` is read under this machine's `HOME`
(`src/mc/origin-home.js`): a goal's documents in `mc goal show` (printed as
`<live> (recorded <path>)`), the session brief the runner gives, the documents
jev reads for `mc goal` and `mc ask`, the documents `mc ask` sends, and the
association of a goal with its part of the programme document. Each later
backup writes this machine's home first in `ORIGIN-HOME` and the earlier ones
after it, so a second move still finds the first machine's paths.

## What it does not do

The backup does not mirror the state to a second machine or mirror whole
code repositories (GitHub holds them). It does not back up binary evidence,
production data, worktrees or dependencies, restore runtime state, or fail
over by itself.
Nothing protects mc-state against a force-push (GitHub Free cannot on a private
repository); the clone on the machine and each restored copy keep Git's own
history.
