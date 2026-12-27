# mc — the page

`mc`, typed alone, opens the page. Its first screen says what waits for Martin,
what is stuck and how far each horizon has come. A horizon, a programme and a
part are one step in; runner, merge, deploy, dev server and cost detail is in
the operations view. At a terminal the page refreshes changed rows in place
every 30 seconds without disturbing the prompt. Without a TTY it prints once,
exits 0 and writes no escape byte. `mc --json` prints the same data the renderer
takes, not a second reading.

## The surfaces

| command | what it does |
|---|---|
| `mc` | the page; at a terminal, then the menu and live refresh |
| `mc --json [--fresh\|--offline]` | the same data as one JSON object |
| `mc --fresh` | fetch and ask GitHub before drawing |
| `mc --offline` | no fetch; read local records and cached PRs |
| `mc goal show <programme>/<goal>` | one goal, its criteria, recent log and worktree state |

`commands/home.js` asks GitHub at most once per five minutes on the live
page, including after a failure; `f` asks immediately. A pipe reaches the
network only with `--fresh`. Goals are read from `~/mc/programs/` on every
draw, never from a repository checkout. Projects went on 2026-11-03; see
[mc-goals.md § From a project](mc-goals.md#from-a-project) for migration.

## The sections

The page shows one view at a time, drawn by `renderPageLines`
(`page-render.js`) from `data` alone:

| view | opened by | what it draws |
|---|---|---|
| first page | `mc`, `h` | the header, FOR YOU, STUCK and HORIZONS |
| horizon | a horizon's number | one row per programme of the horizon |
| programme | a programme's number or name | one row per part, and what stands on no part |
| operations | `o`, `a` | figures, pipeline, desk sessions, DESK, MERGE & DEPLOY, DEV, SYSTEM |
| maintenance | `m` | every source of maintenance with its detail |

**Warnings.** A stopped language run inside an open gap draws its warning in
red, and `New sessions paused — low disk space | low memory | runner stopping`
or `Runner not running — mc run starts it` follows it. They stand above the
first page, the horizon view and the programme view; the operations view draws
them after the desk sessions and the maintenance view after its header rows.

**Numbers.** Each view numbers its own rows from 1. A number opens what its row
is: a horizon, a programme, or a part (which shows the part's goal). A number
means what the frame on the screen drew.

**No row budget.** Every view draws every row it has at every width the page
draws (60–160), and the reading scrolls when it is taller than the terminal.
FOR YOU and STUCK are the exception: at most five rows each, the last of them
`+n more — d opens the desk` when there are more.

**Frames.** The DESK, maintenance and operational panels use one frame: a top rule
`┌─ TITLE  facts ───── key ┐` with the title in bold, the facts after two spaces
(joined with ` · `) and the key that opens the section at the right, then the rows
at indent 4, then the bottom rule `└────┘`. A frame with nothing beyond its title
and facts — DEV with none running — is its top rule alone. The frame rules are
orange (256-colour SGR 38;5;208); red stays for what is broken. The rounded
session frames (`╭╮`) and the pipeline's stage boxes use their own drawing. The
frame primitives are `frameTop`, `panelHeading` and `panelEnd`
(`page-operations.js`). The first page, the horizon view and the programme view
draw no frame.

### The first page

`frontPage` (`page-front.js`).

**The header** is one line: `MC`, then `runner on|off`, `<n> running` sessions,
`deployed HH:MM` (with `MM-DD` when not today, or `no deploy recorded`) and each
provider's cached percentage used (`?` when unknown), joined with ` · `. When
the line is too wide the providers give way first, then the deploy.

**FOR YOU** is what waits for Martin. Its heading carries the count and
`d opens the desk`, or `nothing`. The rows, in order: `legal  <n> text(s) to
approve · mc legal` (every legal case the desk's opening counts), then the
desk's waiting texts, waiting acts and due follow-ups. An unreadable desk says
`desk unreadable — …` in red.

**STUCK** is what has stopped and waits for someone, the longest stopped first,
with how long at the right. A row is one of:

- an item the desk's read gives up as stuck (not an archive item);
- a goal that is malformed; or blocked, outside a draft, with nothing that will
  take it up: not runnable, not running, no PR merging, not already in FOR YOU;
- a finished goal the runner refused to archive, or a programme whose archive
  needs attention, unless it only waits for a declared desk act;
- a programme whose record cannot be read;
- a red merge whose recovery waits on Martin or has nobody, and is not retried;
- a repair of main or of a deploy that waits on Martin or cannot be read, a
  failed deploy preparation or attempt, and a move of memoro's main to
  `production` that ended untested.

A held goal is not stuck, nor is a waiting part, the goal the runner takes next
or a desk act that is not due. A finished goal counts only when its archive was
refused.

### HORIZONS

The first page's last section. Each open horizon is one row, numbered in desk
order (`position`, then set time, then slug): `!` in red when one of its
programmes is stuck, its title, `<done> of <total>` under `parts done`, and what
holds it now under `now`. The parts are those of its programmes that are not
drafts. A part is done when its phase of the record has no unfinished goal; a
part that has no goal yet is not done. `now` is the first of:

| `now` | when |
|---|---|
| `● <programme> +n` | sessions work: the highest priority programme, and how many more |
| `○ <programme>` | the runner takes a goal of it next |
| `○ waits for …` | something it has waits |
| `✓ built · n desk act(s) left` | every live programme is built |
| `–`, or `– n draft(s)` | none of those |

`No horizon` is a row of its own when some programme that is not a draft serves
no open horizon. Horizons whose programmes are all drafts keep their numbers and
are listed under `No programme ready`, in two columns. An unreadable store says
`horizons unreadable — …` in red, and unreadable records are named in red. A
programme serves the horizon its `PROGRAMME.json` names
([mc-plan.md](mc-plan.md#a-programme-with-a-record)).

### The horizon view

`horizonView` (`page-front.js`). The horizon's number and title in bold, with
`<done> of <total>` at the right. One row per programme, numbered, the number
opening it, in this order, and within a rank by priority then name:

| row | the programme |
|---|---|
| `! <why>` (red) | stuck: the first thing STUCK would say of it |
| `● part N · <kind>, <m> min` (green) | a session works |
| `○ part N · next` | the runner takes it next |
| `○ waits for …`, `held`, `nothing to take` | it waits |
| `✓ built · …` | every part is done |

Drafts with nothing stuck share one row, `– drafts: a · b`; a draft with
something stuck has its own `!` row. A horizon with nothing says `No programme
yet.`, and one that closed while open on the screen says `This horizon is not
open any more.`

### The programme view

`programmeView` (`page-programmes.js`).

**Heading.** The programme's name in bold, and at the right `<done> of <total>`,
`priority n` when nonzero, and `archive pending` when a read or archive turn is
due, or `archive waits for a desk act` when every part is built and that is what
holds it. A draft reads `draft · n part(s) written`, or `draft · no parts yet`.
The README title's aim follows in at most two rows. Red `!` lines say an invalid
record and an archive that needs attention.

**Parts.** The finished parts are one row, `✓ parts 1–6 done`. Every unfinished
goal of a part is a row, `<n>  ● | ○ | !  <title>`, and the number shows the
goal. At the right stands what holds it — `held by <by>`, `after 3, 4`, `after
<programme> parts …` — and its pull requests, `<repo>#<n>` with `open`, `draft`,
`in queue`, `merging` or `red`. A live session's words, `<kind> · <progress or
time> <tool> <model> · <credits>`, stand on the title row when they fit and
nothing else is there, else on the next row; the clock turns yellow past the
first check-in. A stuck part has its reason in red under it, at most two rows:
the malformation, what STUCK says of it, or the first line of its last comment
or question. Every unfinished goal at status `Martin` is stuck, also while the
desk prepares the question.

A part with several goals is a row for each; a part with no goal yet is a row of
its heading with what it waits for. It keeps its number in a ready programme,
where typing it says `mc: part N has no goal yet`, and has none in a draft. The
Documentation and i18n goals of a programme that gained parts are drawn at the
number the next cut moves them to.

**On no part.** Below the parts stand goals with no part number (their pull
requests under them), live sessions on no part, and pull requests of the
programme or of a finished goal, `<repo>#<n> <state> · part N, <title>`.

**LATER, the desk's** lists the programme's open desk acts, `act N  <when>
<text>`, `<when>` being `due`, `on <date>`, `after the build`, `n days after …`,
`after parts N are deployed`, `after act N` or `after the deploy`.

A programme that is gone while open says `<name> is not among the programmes any
more.`

**What the view does not carry.** A goal's stage, status, criteria, log,
worktrees and repository are `mc goal show`'s. Type `priority mc inbox --set 10`
at the page prompt to set one programme's priority or several (zero resets
them); it calls the same verb as `mc programs priority`, then redraws.
Scheduling prefers blocked recovery, finish/merge, review, build, then next-step
planning; programme priorities decide within a rank after repository shares.
See [mc-run.md](mc-run.md#the-pick-in-order).

### Programmes and their archive

`programmesSection` and `goalsOf` (`page-collect.js`) build programme → phase →
goal → PR, and the views above read it. Live programme membership comes solely
from `~/mc/programs/` (local programme directories and live goals); legacy
`docs/project/<programme>/` directories in repositories never revive an archived
programme on the page or in `mc programs list` (Martin, 2026-12-10). A done
record with no live goal leaves the page. A programme with a record
(`PROGRAMME.json`) is there before it has a goal.

The collector reads the runner's archive state, physical live goals and open
archive desk items. With no live goal, an applicable open item takes precedence
over the current runner notice. Otherwise, if no notice applies and the turn is
still due with no live goal, the latest recorded failure since the last item
stays visible through retries. Attention clears when its source no longer
applies, and a due read or archive then shows as pending. An item uses its first
brief line (or prepared text), falling back to `see the desk` for a missing
line, heading or reading verdict. An earlier archive destination holding a
successor's turn shows as a previous archive repair. A finished goal's refused
archive is read from the runner's last such log entry after the entry that set
the stage. Open archive items remain on the desk after the move.

`archive.reason` in `mc --json` is the whole notice, failure or line. The page
draws it as `not archived — <reason>`, less the `<programme>: ` and the `not
archived — ` it may begin with (`archiveWhy`, `page-front.js`): STUCK clips it to
its row, the programme view wraps it to at most two. A finished goal's reason is
drawn the same way under its part, and STUCK says only `not archived` of it. A
reason that is an open desk act is not drawn; the programme view's heading says
`archive waits for a desk act` when every part is built.

Each live runner session is matched to its goal by explicit programme/goal
identity (`goal`, or the legacy `goal:` name). Explicit plan branches keep their
pull requests in scratch worktrees too, and an attached PR is not listed among
the loose ones. A goal handed to the merger keeps `stage merge` without a
session, and its PR reads `in queue` or `merging`, also when the queue record
arrived before the GitHub cache refreshed. What belongs to no programme is a
stray, in the maintenance view.

### DESK

What waits for Martin, read and not synced. `readPageDesk` (`page-desk.js`) is
`desk` in `mc --json`. The first page's FOR YOU and STUCK read it, and the
operations view draws its DESK panel (`deskLines`) from it, with `d  mc martin`
at the right and three rows, wrapped rather than clipped:

- what was decided without Martin since the last opening: asks settled in the
  jev ledger and how many went against the asking session's recommendation,
  desk items closed for him, and ledger lines that could not be read;
- what is not ready: in preparation, failed, the oldest's age, and the runner's
  stuck items, which are not Martin's;
- what the desk costs today of the ceiling.

An unreadable part says so in red in its own row and the rest still draws: an
invalid `last-open.json` and an unreadable ledger on the decided row, `desk.json`
or `runs.tsv` on the cost row, a failure of the whole read as `desk unreadable —`
with nothing else. The read never throws, so the page always comes.

`desk` in `--json`: `since`, `last_opened`, `waiting`, `texts` and `acts` (each
`id`, `kind`, `reference`, `sort`, `source_at`, `waited_minutes`, `blocks`,
`brief_line`, and for a text also `text` and `goal`), `follow_ups` (each `id`,
`programme` for a programme's, `act`, `due_since`, `latest`, `late`, `line`),
`untested` (each `id` and `title`), `stuck_items`, `legal_waiting`, `decided`
(`since`, `asks`, `against`, `closed_for_you`, `unreadable_lines`, `error`),
`not_ready` (`count`, `oldest_age_hours`, `failed`, `stuck`), `cost` (`day`,
`today`, `ceiling`, `error`) and `error`. `waiting` counts the texts, acts, due
follow-ups and untested item. What a follow-up and an untested move are is in
[mc-martin.md](mc-martin.md#follow-ups) and
[mc-martin.md](mc-martin.md#durable-desk-items).

The read writes nothing and takes no lock: the item store, `.store.json`, every
`brief.md` and `last-open.json` are as the last sync left them, whatever the
runner holds. Its figures come from the functions the desk's own opening is
built from (`desk-opening.js`, [mc-martin.md](mc-martin.md#opening)), so the
page and the desk agree on what waits, in what order and what was decided.

### The operations view

`o` draws, in order:

- `MODEL PRIORITY` (the preference set by `mc model priority`) and `PROVIDERS`
  (each provider's cached percentage used and plan/API route, with API-off and
  stale or read-failed markers); displaying them starts no provider request;
- FIGURES 24 h and the pipeline (below);
- a rounded activity frame for each open desk session, with its trigger when
  recorded and its pid;
- the warnings and DESK;
- a main-red repair's read error, the latest move of main to `production` and
  the deploy repair's line, when there are any;
- MERGE & DEPLOY, DEV and SYSTEM.

`a` adds their details: the first press opens the view with them from anywhere,
the next hides them. Blockers, open PRs, merge failures and resource warnings
are there without it.

### The maintenance view

`m` (or `manager`) draws the maintenance header (`headerRows`), the warnings and
the MAINTENANCE frame (`maintenanceView`, `page-overview.js`). The header is
`MC <version> · runner on|off · <n>/<m> lanes · runner ≈$<x> today · deploy
<when>` with `d  mc martin` at the right, then MODEL PRIORITY and PROVIDERS.

The frame is headed `MAINTENANCE  <n> sources` and has one row per source, in
this order. The sources are a list (`SOURCES`, `page-maintenance.js`) the frame
walks, so a new source is one more entry and one more row. A row is its label,
what waits, and the verb that handles it at the right. Each source is read by its
own reader, which `collectPage` wires and `maintenanceSection` calls:

| source | what waits | oldest | verb |
|---|---|---|---|
| User feedback | anonymous `suggest_improvement`: last collection, saved copies and pending receipts; unavailable reads are errors | collection time in the reading | `mc helper --collect` |
| Proposals | the `.md` files directly in each area's `~/mc/areas/<repo>/<area>/proposals/` (every area folder on disk; no archive), counted and aged by area | the file name's date, else its mtime | `mc proposals` |
| Lessons | `mc martin lessons`' own list: open evidence, in a goal, late (open and older than 14 days) and landed this week (including merged area corrections) | the oldest open or carried lesson | `mc martin` |
| Errors | the helper's newest digest of each repository: new errors, critical and high | when the digest was collected | `mc helper --intake` |
| Tests | the last full test of each repository, from the nightly record | the oldest run | `mc gate` |
| Dependencies | the last audit of each repository: critical and high | the oldest read | `mc deps` |
| Intake | the files directly in `~/mc/intake` that are not an errors digest | the oldest file | `~/mc/intake` |
| Areas | each area page of each repository that declares areas, read at `origin/main`, one page once however many areas name it | the page changed longest ago | — |
| Strays | what belongs to no programme (`maintenanceItems`, below) | — | — |

A source whose read fails is not dropped: its row is red and says `unreadable —
<why>`, whatever the reason. A reading with problems of its own — a repository
whose nightly history cannot be read, an area page git cannot show — is red too
and keeps what could be read. Every row carries `id`, `state` (`ok`, `error` or
`none`), `count`, `oldest_seconds`, `summary`, `tone` and `error`, and the
reading's detail (`groups`, `areas`, `items`) in `mc --json` under
`maintenance.sources`.

Below each row stands its detail: proposals by area, each with its count and
oldest; lessons by state (open and in a goal by name); errors, tests and
dependencies by repository, each with its age; intake by file; areas as a table
of name, repository, when its page last changed on `origin/main` (`today`,
`1 day ago`) and its aims (`3 aims`, `1 aim`, `no aim`; the aims are the
top-level bullets under the page's `## Aim`, and `No aim stated yet.` is none);
and the strays. The view draws nothing the sources do not hold and acts on
nothing: the verb at the right of a row is where the source is handled.

A stray row is one of:

- a failed merge that no goal's pull request carries (`merge failed — repo#N · <why>`);
- a main-red repair that waits on Martin, or a main-red record mc cannot read;
- a deploy repair that waits on Martin, or a deploy repair record mc cannot read;
- a failed deploy preparation, and a failed deploy attempt with the step it
  stopped at;
- a stray directory, with its checkout and uncommitted count, or a tmux or
  register session of no area mc knows, with how long it has been open and its
  pid;
- a runner session with no goal of a programme (its pull requests are child
  rows, `↳ repo#N`);
- a pull request outside the goals, with whose it is.

### `--json`

`horizons` is `{ open: [{ slug, title, position, programmes }], none: [<programme
names serving no open horizon>], unreadable: [<directory names>], error }`,
`error` being the reason the store could not be listed, else null. Each programme
in `programmes.programmes` carries `number`, `horizon` (the slug its valid record
names, else null), `horizon_state` (`open`, `reached`, `dropped`, `not held` for
a slug without a readable horizon record, or null), `record_state`, `aim`,
`part_numbers`, `part_count`, `open_acts` (`n`, `text`, `after`, `days`,
`again`), `draft_parts` (`number`, `name`), `uncut_parts` (`number`, `name`,
`documentation`, `i18n`, `goal`, `after`, `outside`) and `archive`: `null` for ordinary
work, `{ status: "pending" }` for a due read or archive turn, or `{ status:
"attention", reason }`. Each phase carries `state` and `after`, a goal's `held`
is true when it is unfinished and its phase is not open, and `current_phase` is
the lowest phase with an unfinished goal; the rule is `phaseStanding`
([mc-goals.md](mc-goals.md#phases)). The sources only the operations view or the
maintenance view draws are read when that view is open; `mc --json` reads both.

### DEV

`page-operations.js` draws one row per environment: MAIN or SLOT, its
port/address, projected state, holder stage and programme/goal in separate
columns, without repository headings. Long holder names are clipped to the
terminal width. `holder gone` stays visible in yellow on the same row for a
recorded session holder whose pid is not alive, independent of idle state.
`a` adds full URL, service, last-use age,
branch and worktree. Ports no longer occupy a PR column. Queue rows show the
recorded holder and elapsed wait in queue order, the first three normally and
all with `a`.

`readPool` / `devSection` (`dev-pool.js`) project registry and queue records;
they do not probe HTTP health. `readPool` leaves registry records unswept,
filters servers and queue tickets by pid liveness, and reads the main checkout
record. `starting` is only a recent-registration heuristic: no recorded use or
holder and registration within `STARTING_SECONDS`. It is not evidence that a
server has not answered. `running` counts projected server rows that are not
`starting` (including idle rows), not servers confirmed to answer. `leased`
uses the recorded holder and last-use age against the configured stale window;
a bare-verb holder is not treated as a gone session and remains leased until
that window expires. `cold` is not produced by this DEV projection. The
collector does not sweep or rewrite the registry or queue; dead records await
a writer. These semantics describe the current projection, not server health.

### MERGE & DEPLOY

One panel groups both repository merge lanes and memoro deployment evidence.
Above them stands the latest move of memoro's main to `production`
([mc-deploy.md](mc-deploy.md#production)): every line of it while it runs, its
last line after, red when it ended untested.
Repository headings use the phase indentation and orange text, such as
`memoro-cli · 1 in queue`. A separate `Queue: #1 #2` row shows every waiting
reference in landing order, wrapping within the available width. Active merges
are excluded from the queue. Expanded details add branches, queue ages and
24-hour history.

Each active merge has a green rounded session frame with PR, phase bar,
elapsed time, phase message and PID. Failed merges have red frames beneath
active work and remain until their PR is handled or queued again. Recovery
status and concise failure reasons remain visible. The phase bar marks prepare
`[●··]`, gate `[━●·]` or land `[━━●]`, with `[···]` for missing evidence.
Pauses, stopped mergers and batch membership retain their own rows. Direct
goal merges use the live merger's queue record; dead owners remain waiting.

A queued entry with a valid future `not_before` is a scheduled retry, not a
ready job or evidence that the merger is stopped. The normal panel names its
PR, recorded retry category and explanation, local eligibility time with
timezone, remaining delay, retry counts, automatic next step and `mc merge
<repo> <pr>` retry-now command. Eligibility is not a guaranteed start time.
Only a future valid deadline activates this display; at or after the deadline,
or for a malformed/absent deadline, the job is due and no timed pause is shown.
Legacy entries with a future deadline remain visibly delayed, with the cause
honestly labelled unknown when no diagnostic was persisted. An all-deferred
queue does not imply a stopped merger merely because no process is alive; due
unowned work still does. Mixed queues attribute each delay to its own PR and
repository. Current deploy, gate and lease pauses remain visible alongside
retry details. A completed failed deploy is historical evidence, not a current
merge blocker.

DEPLOY uses an orange subsection heading, LIVE and RECORDED version evidence,
and a rounded attempt frame: green while running, red after failure, yellow
for a refusal or missing end record. Expanded details include builds and
timestamps. The RECORDED line ends with the verdict of the check after the deploy —
`checked green`, `check red: <why>` (red), `check could not run: <why>` (yellow),
`checking` or `not checked` (`mc-deploy.md` § *The check after a deploy*); a red is
that line's colour and nothing else on the page. The evaluation's words follow
the verdict once it has ended, and give the line no colour. A deploy that stands on a move
([mc-deploy.md](mc-deploy.md#a-deploy-that-stands-on-a-move)) has its own frame
with its latest line, and one that ended without shipping keeps it until a later
attempt. Language readings and last runs are omitted from this panel.
DEV follows as a separate panel.

### Related work and system details

MERGE & DEPLOY includes a conditional **PRs outside goals** group for open PRs not
represented by a programme, running session or merger. Its counts describe
that group only; `mc prs` still lists every PR. Empty groups disappear.
The warnings stand above DESK, before these panels.

The SYSTEM frame places installed-code/update/draining information,
runner liveness and occupied/configured lanes, resource holds, Docker,
provider usage and daily statistics below the work. STOP, stale records,
GitHub failures and quota warnings remain visible; reasons and billing wrap.
Disk and memory values still come from the runner's hold records, not a new
resource sampler. A dead runner's old resource holds do not describe now.
While a live runner stops new sessions for disk, memory or STOP, a short
consequence also appears in the warnings above the first page, the horizon view and the programme view; full readings remain in SYSTEM.
A stopped runner has the same nearby warning with its restart command.
`a` shows the full daily outcome/cost breakdown.

## Where the facts come from

| fact | file or reader | writer |
|---|---|---|
| goal brief, stage, status, phase and criteria | `programs/<p>/goals/<g>/GOAL.json` | `mc goal` |
| question and last entry, the reason of a stuck part | the goal's LOG.md | sessions and runner |
| a programme's aim, parts and desk acts | its `README.md` and `PROGRAMME.json` | the desk, `mc programs` |
| runner liveness and code | `runner/runner.json` | runner |
| live session | `runner/current-<repo>[-<lane>].json` | runner, for its lifetime |
| session outcomes and usage | `runner/log/runs.tsv` | runner and merger |
| queued merges and reds | `runner/merges.json` | queue verbs and merger |
| round in flight | gate lock joined by `runningMerges` (`merges-collect.js`) | gate round |
| merge counts and last landing | mc home's `gate-rounds.jsonl` | completed rounds |
| desks and programme sessions | foreground records and tmux processes | launchers |
| open PRs | `runner/prs.json` | runner and fresh page reads |
| digest and proposal counts | intake digests and proposal filenames | helper and sessions |
| production | `runner/log/deploys.tsv`, `runner/version.json` | deploy, helper |
| deploy that stands on a move | `runner/deploy-standing.json` | `mc deploy`, the runner |
| moves of memoro's main to `production` | `moves.json` in mc home | the runner, `mc deploy` |
| container runtime | mc home's `docker/state.json` | Docker verbs and runner |
| DESK: waiting texts, acts, not ready and stuck | the desk item store (`martin/items`, `.store.json`) and each item's `brief.md` | the desk's sync, under the runner lock; the page only reads |
| DESK: due follow-ups | the desk item store (kind `follow-up`) | the runner's follow-up round and the desk's sync |
| DESK: cost today and ceiling | the desk's rows in `runner/log/runs.tsv`, `runner/desk.json` | runner and desk; `mc martin ceiling` |
| DESK: since | `~/mc/martin/last-open.json` | `mc martin`, after a launch |
| DESK: asks decided without Martin | the jev ledger, `decisions.jsonl` in mc home | jev |
| HORIZONS: the open horizons and their order | `martin/horizons/<slug>/horizon.json` (`readHorizons`) | `mc martin horizon`; the page only reads |
| HORIZONS: the horizon a programme serves | `horizon` in the programme's `PROGRAMME.json` | `mc programs create`, `mc programs record` |

Paths without `~/mc/` in this table are relative to the work root.
`pidAlive` is the liveness test: a current file naming a dead pid is stale,
not a session. Current files are atomic and removed in a finally. The row
count follows the configured total lanes, including idle lanes; a current
file above a reduced setting still gets a row until its session ends.
Foreground records (`foreground.js`) make inherited-stdio conversations
visible without pretending they are tmux sessions.

## Layout and width

Each view uses a layout suited to its information: one line per horizon,
programme or part, then environment addresses, repository queues and version
evidence in the operations view. `page-grid.js` holds the shared palette,
duration and numeric-safe clipping helpers.

Widths stay clamped to 60–160 columns, and the page reserves two columns at the
right edge to match its two-column left inset. A row's title or words that do
not fit are clipped with an ellipsis, without splitting numeric tokens; a
programme's aim and a stuck part's reason wrap to at most two rows, and
operational reasons wrap whole. Colour is applied after measurement, so painted
and plain frames have identical text and width. Below 60 columns the page is not
live.

## The palette

A kind and a state each have one colour wherever that word is printed.
The tables below are read against `KIND_TONE` and `STATE_TONE` by
`tests/mc/page.test.js`. They include shared palette words, not a promise
that every word has a row on today's page.

| kind | colour |
|---|---|
| `build` | green |
| `review` | magenta |
| `repair` | blue |
| `triage` | blue |
| `manager` | cyan |
| `brief` | cyan |
| `plan` | blue |
| `finish` | blue |
| `mend` | yellow |
| `gate` | green |
| `wait` | grey |
| `red` | red |
| `goal` | grey |
| `idle` | grey |
| any other kind | grey |

| state | colour |
|---|---|
| `ready` | green |
| `running` | green |
| `landing` | green |
| `review` | green |
| `merge` | green |
| `queued` | green |
| `gate` | green |
| `rebase` | green |
| `leased` | green |
| `waiting` | yellow |
| `unmet` | yellow bold |
| `blocked` | red |
| `red` | red |
| `paused` | red |
| `stopped` | red |
| `failed` | red bold |
| `invalid` | red bold |
| `open` | grey |
| `done` | grey |
| `dropped` | grey |
| `idle` | grey |
| `cold` | grey |
| any other state, or none | grey |

Green means in hand, yellow waiting, red a fault or a person needed, grey
bookkeeping. A PR
is green while landing, red bold after a red, yellow bold when quiet for a
day, grey once landed, and cyan bold otherwise. Primary text uses the
terminal's own foreground. The page maps the shared palette's `grey`
bookkeeping tone to standard ANSI white (SGR 37), not dark grey (SGR 90),
so secondary text stays legible on dark backgrounds. There is no dim text.
Frame rules use orange (256-colour SGR 38;5;208). Other colours
depend on the terminal palette; NO_COLOR and non-TTY output carry no escapes. Painting
happens after clipping plain text so no escape sequence is cut. Plain and
painted rows occupy the same columns.

## The menu

| answer | action |
|---|---|
| a number | open its row: a horizon, a programme, or a part's goal (`mc goal show`, then the page again) |
| `<programme>` | open that programme, from any view; a number the frame holds wins over a programme called by it |
| `b` / `back` | one step back |
| `h` / `home` | the first page |
| `o` / `operations` | the operations view |
| `a` / `all` | in the operations view, show or hide its details; from elsewhere, open it with them |
| `m` / `manager` | the maintenance view |
| `d` / `desk` | open the desk (`mc martin`), through the injected `deskOrder`, and return its exit code |
| `?` | the keys and verbs, under the page |
| `f` / `fresh` | ask GitHub now and redraw |
| `r` / `refresh` | collect the page again and redraw |
| `c` / `clear` | archive every safe finished goal (`mc goal archive --all`), print its lines, then redraw |
| `deploy [<args>]` / `mc deploy [<args>]` | run the deploy preflight and start the deploy, with no confirmation, then return to the live page as soon as the deploy starts; explicit `--follow` watches the log |
| `priority <auto\|codex\|claude\|agy>` | set the model priority (`mc model priority`) |
| `priority <programme>... --set <n>` | set programme priorities (`mc programs priority`) |
| `start`, `stop [--force]`, `update [--force]`, `lanes [<n>]` | the runner order, then redraw |
| `brief` | print the refusal: the interactive manager is gone |
| `q`, empty | quit |
| anything else | say what was unknown or retired, then redraw |

Merge and deploy frames put identity, status and pid on the first row. Progress
starts on the second row and wraps across the frame's full width. Deploy age
gives way on a narrow terminal so pid and status stay together. Deployment stays
visible in MERGE & DEPLOY while the page continues to accept commands.

A successful deploy removes its attempt frame. Failed attempts remain red with
their stop reason; only a running attempt whose process is alive shows a pid.
Completed pids remain in the diagnostic record, not as active page state.
LIVE uses a deploy's recorded live verification when the cached version read
predates that deploy's start, labelled `verified by deploy`. Cache readings
during or after the deploy remain independent evidence: end time cannot prove
which verification came later, so a differing version still warns. A deployment
with no recorded live verification cannot replace the cached reading.

Deploy progress comes from the script's actual `▸ <step>` output, published by
the deployer in `runner/log/deploy-progress.json`, matched to the attempt's
start time and pid. Its bar marks preparation `[●···]`, building `[━●··]`,
publishing `[━━●·]`, and verification `[━━━●]`. Success removes the frame.
Waiting, unknown steps and missing/old snapshots have an
empty bar. This shows phases, not elapsed-time percentages. Noise and retries
retain the last observed step; an unfamiliar step is shown without guessing
its phase. Like the rest of the page, progress refreshes every 30 seconds or
immediately with `r`.

The key row reads `<n> open   b back   h home   d desk   o operations   m
maintenance   ? keys   q quit`, on two rows where the terminal is narrower.

The open view and the way back are held by `run()`, not `page-live.js`, so they
survive live refresh. Opening a horizon or a programme draws what is already
read; the operations and maintenance views collect their own sources when they
open.

The prompt answers against the page on the screen: `run()` numbers each draw as it starts, keeps its data for the menu only if no later-started draw was kept, and the menu reads it through `current`, so a slow older collect never puts older numbers under a newer page, and a number typed after a frame that added a row means the number that frame drew.

The reader uses `/dev/tty`, not the stdin the next tool inherits. A number
opens a view or shows a goal; it starts no coding session.
`pageKey` tracks each goal's identity, title, phase, stage, status, phase hold,
criteria and running mark, hold reason, last log entry, question and attached PR
state. It tracks session identity, advisor and check-ins, and the desk's waiting
ids, not-ready, failed and stuck counts and decided figures, not ages or cost.
It also tracks programme priority, record and archive state, aim, open desk
acts, draft and uncut parts, horizons and their read warnings, which sessions
are in flight, MAINTENANCE facts without their ages (session items by identity),
and MERGE and DEPLOY row facts. If the key changes while the top of the page is
off-screen, the live reader prints the whole page so scrolling up finds the new
state. Clocks alone do not trigger that reset.

## The live page

The page under that prompt keeps telling the truth. **Every 30 seconds the
rows that changed are rewritten where they stand, and nothing else on the
screen is written to at all** — not the scrollback above, not the key
rows, not the prompt, not the cursor in whatever the person is half-way
through typing. An ordinary frame does not reprint the page or clear the
screen: that was `--watch`, and it is why `--watch` went. The few frames that
cannot be written in place are printed whole from an empty terminal — see
[*Growth*](#what-is-written-and-what-is-not) below.

Two modules, and the split is the same one `page-render.js` already keeps:

- **`page-frame.js`** knows about terminals and nothing about time. Given
  the lines on the screen, the lines that should be, and where the page sits
  relative to the cursor, `frameWrites` returns the bytes that turn the first
  into the second — and the empty string when they are the same. It is pure,
  so every case below is asserted as bytes in `tests/mc/page-frame.test.js`
  with no terminal involved.
- **`page-live.js`** is what runs while somebody is sitting in front of it:
  the timer, the reading of the line, and the arithmetic that says where the
  page is relative to the cursor. `liveReader` is what `home.js` hands the
  menu instead of a plain `ask`.

### What is written, and what is not

Every move is relative — `CSI n A`, `CSI n B`, `CSI 2K` — unless the terminal
has said where the cursor is, in which case it is `CSI row;1H`. An absolute
row the page *guessed* would be wrong the moment anything else wrote to the
terminal: the page has no claim on the screen, it lives in the scrollback
with whatever was printed before it, and what is below it belongs to somebody
else. An absolute row the terminal *reported* is the safer of the two, and
[*How the page finds itself*](#how-the-page-finds-itself) is why. Four cases,
each decided rather than fallen into:

| the frame | what happens |
|---|---|
| unchanged | **no bytes at all** — not a redraw of identical text. A terminal that receives nothing is the only way to be sure nothing flickered |
| a row changed | one move up to that row, `CSI 2K`, the row, one move back. Rows that did not change are not touched |
| fewer rows than before | the surplus rows are **cleared where they stand** and the page keeps its footprint |
| more rows than before | the page is **printed again whole**: `CLEAR_ALL` (`CSI H`, `CSI 2J`, `CSI 3J`), then the frame as ordinary lines |

The whole write of an ordinary frame is `\x1b7`, the writes, `\x1b8`, in one
`stdout.write` so nothing can interleave with it. The prompt row is not
among the rows it touches, which is what puts the cursor back in the column
it was in without anybody having to know what that column was.

**Shrinking keeps the footprint** because `CSI M` (delete line) would close
the gap by pulling the menu and the prompt up a row and dropping whatever is
at the bottom of the screen — rows the page does not own. A blank row the
page printed is the page's to blank. The visible price: a page that loses
rows leaves blank rows above the key lines until some later frame grows and
reprints.

**Growth is the case that can damage the scrollback**, so it is the one
written down at length. A frame with more rows than the last has grown past
the footprint it was printed in, and everything below its last row belongs
to the caller, so no in-place write can be right. It is printed whole, and so
are the two other frames that cannot be diffed — one drawn for a terminal
that has since been resized, and one whose key moved while the top of the
page is off the screen. Every whole print starts from an empty terminal:
`CLEAR_ALL` — cursor home, erase the screen, erase the scrollback — then the
page's lines each ended by a newline, exactly as the first print wrote them,
then the key lines, the prompt and the half-typed answer, which
`page-live.js` prints again itself because the clear took them. `a`, `f` and
the page drawn again after a verb (`show`) clear the same way. The terminal
scrolls at the bottom as the first print scrolled it, so the tab only ever
holds the current page plus whatever scrolled off since the last whole print.
Before 2026-11 a whole print erased from the page's first reachable row
(`CSI 0J`) and printed under the old copy, and since the page was taller than
most screens then, every one of them left another page in the scrollback — after
a few hours an endless scroll of old pages. The price of the clear is stated:
the first whole print also clears whatever was in the terminal before `mc`
started. `CSI L` (insert line) was rejected for the opposite reason: it
shifts the region down without scrolling anything into the scrollback, and
silently drops the bottom row of the screen.

### How the page finds itself

**The page asks the terminal where it is.** After the page, the key lines and
the prompt are printed, `page-live.js` writes `CSI 6n` — Device Status Report,
cursor position — to the terminal and reads the reply, `ESC [ row ; col R`,
off the `/dev/tty` stream it already holds in raw mode. `readLine` is what is
listening, so the reply is recognised there and handed on as a row; nothing of
it reaches the line being typed and nothing of it is echoed. That row is the
`anchor` every frame is then written against: page row `i` is
`anchor - above + i`, addressed with `CSI row;1H`.

**Why asking, when `above` was already derived.** Because a derived number can
be wrong and a relative walk turns one wrong number into a wrong page.
`frameWrites` used to move from row to row with `vertical(target - row)`, so
an `above` that is one short puts *every* write one row low: the row that
should have been rewritten keeps the old text, the row under it gets the new,
and the page shows one session twice with two ages. Martin saw exactly that
twice on 2026-09-04 — `● items-sweep … 28 min` over `● items-sweep … 25 min`,
same pid, one entry in the data. The number was one short for a plain reason:
`tailRows` counted the newlines in the menu's block, and the menu's first key
line is 85 characters, which is two screen rows on a terminal narrower than
that. Both halves are fixed — `screenRows` counts wrapped rows rather than
newlines, and the anchor makes the moves absolute so no error can accumulate
from one row to the next.

**When the terminal will not answer**, which some do not, the page waits
`ANCHOR_MS` — 200 ms — and then goes on exactly as it did before: derived
`above`, relative moves, and one line in the note row saying
`mc: drawing by count — the terminal did not say where the page is`. Said once
per reader, not once per prompt, and taken off the screen by the next frame.
The prompt is never blocked on the answer: the reading of the line starts
before the question goes out.

**A reprint and a resize both invalidate the anchor**, so both ask again — a
growth frame scrolls the screen, and a resize moves the prompt. A reply that
arrives after the 200 ms is still taken; a row the terminal gave is worth more
than a row the page counted.

### The two numbers, and the two terminals that break them

`above` is how many rows above the cursor the page's first row sits: the
page's footprint plus the rows the block the menu prints under it occupies on
screen. `rows` is the terminal's height, and it bounds how far up the writes reach —
the cursor is on the last row of the screen, so `rows - 1` rows above it are
addressable and **a changed row further up than that is not written at
all**. That is what makes a view taller than the terminal safe: what has
scrolled off the top is history, and history is not rewritten and not scrolled
back to. The operations and maintenance views are taller than most terminals.
The first page is not: with sixteen open horizons it is at most 36 rows at 100
columns and 37 at 60, keys included.

**The footprint is what the print left, and every print leaves the same.** The
first print and every whole print end each line with a newline, so the cursor
comes to rest one row below the last row and the footprint is the number of
lines. It was not always one number: a growth frame used to *join* its lines,
leaving the cursor **on** the last row — one row higher — and counting
`next.length + tailRows` after it was one row out. One row out is a page that
lies: `CSI 2K` clears the neighbour of every row it meant to rewrite and the
row that changed keeps its old text. Measured at 45 rows × 120 columns on a
97-line page, 2026-09-06 — eleven programme rows reached the screen as
four. `tests/mc/page-live.test.js` holds that shape in `@xterm/headless`.

**Narrower than 60 columns, the page is not live.** `columnsFor` clamps to a
floor of 60, so below that every row is wider than the screen and wraps, and
every row of the arithmetic above is then off by the number of wrapped rows
between the cursor and the page. `readerFor` in `home.js` hands such a
terminal `plainReader` instead — the page printed once and the line read the
way it always was. That is also the reader the front-door tests drive, so
the not-live path is not one that nothing exercises.

**A resize does not redraw at once.** `process.stdout`'s `resize` marks the
frame invalid rather than the page — the widths were computed for the old
columns — and the next refresh prints the page whole, from an empty terminal, instead of diffing
against lines that no longer describe the screen. For up to 30 seconds a
resized terminal therefore shows the page that was drawn for the old width.

### Why the reading had to change

`prompt.js` reads a line with a blocking `readSync`, and blocking is the
whole problem: no timer fires while the process is parked in a syscall. The
live reader borrows `/dev/tty` the same way — its own descriptor, never
`process.stdin`, so the tool mc launches next inherits an untouched terminal
— but reads it asynchronously, and **in raw mode**.

Asynchronous alone would have been enough for the interval, and would have
kept the terminal's echo, backspace and kill-line for free. It would not
have been enough for a growth frame: that frame is a reprint, and in
canonical mode the typed characters sit in the kernel's line buffer where
this process cannot see them, so a growth frame would blank a person's
answer off the screen while still, invisibly, holding it. Raw mode is what
makes *half-typed input survives* true in every frame rather than in most of
them. Its price is that the echo, the backspace, ctrl-u and ctrl-c are ours:
`readLine` in `page-live.js`, and about forty lines. Arrow keys and anything
else arriving as an escape sequence are swallowed rather than echoed as
rubbish — the menu has no history to walk through.

**A collect that throws leaves the last good frame on screen** and says so
in one line, written into the blank row the menu prints between the page and
the keys — a row the loop can write without the page growing and without
anything scrolling. A live surface that blanks on a transient failure is
worse than one that says it is holding an old frame.

**Quitting gives the terminal back bit-for-bit.** Raw mode is restored
before the descriptor is closed, and then one read that looks pointless and
is not: macOS sets `PENDIN` — *retype the pending input* — in the terminal's
flags on every switch back to canonical mode, whether or not anything is
pending. Measured 2026-09-03 in a pty: `stty -g` before and after `mc`
differed by exactly that bit, with an empty input queue, and it does not
clear on its own. The driver clears it the first time it services a read, so
`closeInput` opens `/dev/tty` non-blocking and reads once — `EAGAIN`, the
ordinary case — and the terminal is then identical to the one mc was handed.
`q` and ctrl-c leave the same way, and the last frame stays in the
scrollback.

### What was checked in a real terminal

The bytes and the timing are unit tests — `page-frame.test.js` on the four
cases, `page-live.test.js` on a fake clock — and they cannot say what a
terminal does with those bytes. `scripts/mc-live-page-check.mjs` runs the
real `mc` in a real pty against a fixture work root and reads the screen back
with `@xterm/headless`. It is **not part of `npm test`**: it takes five and a
half minutes, because the interval is 30 s and there is deliberately no way
to configure it.

It passed whole on 2026-09-03 — ten refreshes 30 s apart, the marker line
above the page still there and still once, a programme's frame on the screen once
rather than printed again under itself, a `1` typed before the first refresh
still at the prompt with the cursor after it, backspace taking it back, `q`
leaving with exit 0, no alternate screen buffer (`\x1b[?1049` never written),
and `stty -g` identical before and after. What it does not do is press return
on that `1`, because that exercised the interactive menu rather than the refresh loop.
What a number, a name and each key do is pinned by `front-door.test.js` and
`page.test.js`.

## The modules and tests

- `src/mc/commands/home.js`: page, arguments, menu, freshness and restart on new code.
- `src/mc/page-collect.js`: pure section builders plus the machine-facing collector.
- `src/mc/page-desk.js`: the desk on the page — `readPageDesk`, `deskLines` (the DESK panel) and `deskKey`.
- `src/mc/desk-opening.js`: the desk opening's read-only figures (texts, acts, stuck, not ready, decided, cost and `last-open.json`), shared by `mc martin` and the page, and the page's own reader of the ask ledger (`ledgerAsks`), which the opening does not use; it has no sync, lock or writer.
- `src/mc/page-front.js`: the first page and the horizon view — `frontPage`, `horizonView` and `stuckEntries`.
- `src/mc/page-programmes.js`: the programme view — `programmeView`.
- `src/mc/page-overview.js`: the warnings and the maintenance view — `warningLines`, `headerRows`, `flightRows`, `maintenanceItems`, `maintenanceRows` and `maintenanceView`.
- `src/mc/page-maintenance.js`: MAINTENANCE's sources — `SOURCES`, `maintenanceSection` (one row per source, a failed read red) and each source's reading and machine read.
- `src/mc/page-render.js`, `page-activity.js`, `page-operations.js` and `page-grid.js`: page composition and the operations view, activity frames, operational panels, widths and palette.
- `src/mc/page-cache.js`: the PR cache.
- `src/mc/dev-pool.js`: DEV's data — `readPool`, the one reader of the dev-server pool, and `devSection`.
- `src/mc/dev-holder.js`: who holds a dev server — `leaseHolder`, written when a verb takes one, and `holderLabel`.
- `src/mc/merges-collect.js`: running rounds joined to repositories and holders.
- `src/mc/page-frame.js` and `src/mc/page-live.js`: frame differences and live reader.
- `src/mc/status-collect.js`, `status-render.js`, `foreground.js`: shared readers,
  primitives and foreground records.

`tests/mc/landed.test.js` pins the 24-hour outcome and which sessions each
stage frame counts; `tests/mc/desk-cost.test.js` pins which transcripts are
interactive, the incremental reading and the partial first reading.
`tests/mc/page.test.js` builds sections from fixtures, compares the palette
tables, checks painted/plain widths, and draws the first page, the horizon and
programme views and the operations view, also across live frames.
`tests/mc/front-door.test.js` pins menu routing and piped output,
`tests/mc/page-maintenance.test.js` the maintenance view, and
`tests/mc/page-live.test.js` and `tests/mc/page-frame.test.js` cover refresh
arithmetic without launching a tool.

## The operations view's figures and pipeline

FIGURES 24 h, the hero frame, is the first frame of the operations view, under
MODEL PRIORITY and PROVIDERS. It says what mc is and what came out of it; the
pipeline under it says where work stands now. The first page carries neither.

**Hero frame** (FIGURES 24 h). Active and dormant programmes, the runner's list-price cost
today (`runner ≈$…`, its own sessions only), busy lanes of the lanes set, and
the latest successful deploy in UTC (or `none recorded`). Then the last 24
hours' outcome, from runs.tsv alone (`landed.js`, `data.landed`):

- **Landed:** distinct goals merged (merge rows named `goal:…` whose note says
  `merged`), distinct pull requests merged without a goal (merge rows named
  after a repository), pull requests landed of all merge attempts, and first
  pass — the share of landed goals that never needed a finish or mend session.
- **Per goal:** the goal's own work only — its build, review, finish and mend
  sessions over its whole life, not only the day. Its planning is not the
  goal's (Martin, 2026-11-09): headless plan rows are left out here and
  counted on the planning line. Mean sessions, and the median and total
  list-price cost (`rowCost`, [mc-status.md](mc-status.md#the-cost-estimate)).
  A session whose model has no list price is named beside the cost.
- **Session time per goal:** the same sessions' time, as a histogram over
  `<15, <30, <60, <120, <240, ≥240` minutes, then median, p25–p75, p90 and max.
- **Planning & desks 24 h:** the list cost of every interactive session in the
  last 24 hours — plan, manager, Martin's desk, and the sessions of the helper desk that is gone, on claude,
  codex or agy — and how many, then the headless plan sessions' cost from runs.tsv.
  Historical `plan-*` rows retain their planning classification: their cost
  stays on this line, not in goal effort, and they do not increase the count
  of headless `plan` sessions.
  runs.tsv holds no interactive session, so these are read from the tools' own
  transcripts (`desk-cost.js`, `data.desk_cost`): a claude transcript whose
  `entrypoint` is `cli` (the runner's are `sdk-cli`), each message priced once
  at its last reading as one request; a codex session whose `originator` is
  `codex-tui`, its running total less its last reading before the window; an
  agy conversation (`agy-steps`) whose opening message leads with mc's launch
  marker, its steps in the window priced at the model of each
  (`agy` writes no entrypoint, so a conversation without the marker cannot be
  told from one the runner made, and is left out: the line says how many it left
  out, and a tool whose cost source mc has no reader for is named as failed, not
  read as zero). A
  cache (`~/mc/runner/desk-cost.json`) keeps each file's read offset, so a
  collect reads only appended bytes, at most once a minute. The first reading
  of a day (some 300 MB) is spread over collects at 24 MB each, and the line
  says `so far` until it is complete.

runs.tsv keeps the header it was created with; a shorter header that is a
prefix of `RUNS_HEADER` is read with `RUNS_HEADER`, so the appended columns
(`model` and the rest) are not lost.

**Pipeline.** One small box per stage — proposals, draft, build, desk, review,
merge — under the hero frame at its indent. (`desk` stands before review, where everything
at the desk goes next; a goal its build finished passes it by.) Each box is four rows: the stage
name set into the top border (`┌─ build ──┐`), the count with its flags, the
marks, and the bottom border. A box is as wide as its widest content — the name
with its `─ ` and ` ─`, the count, the marks — plus one space each side, and
never wider; the count and the marks are centred in it. Boxes are joined by
` ──▶ ` on the count row, with spaces on the other rows. All six sit on one row
when that fits the hero frame's width less its indent; otherwise they are joined
by ` ▶ `; otherwise three and three on two rows, each keeping its arrows with
` ──▶ ` when both rows fit and ` ▶ ` when not.
The count is the proposals waiting in the areas for proposals, and
the goals in the stage otherwise, followed by `⚑n` for goals waiting on Martin
and `⊘n` for blocked goals there. The marks are one per session working in the
stage, in the stage's colour: build sessions on build, review sessions on review, and the desk's rounds on desk (kind `repair`, in
blue, `KIND_TONE`'s `repair`); on draft,
a runner `plan` session, which only a lane file of an older runner names; proposals carries none; on merge `◎` per gate round in
flight and `↺` per mend session, in mend's yellow. A box shows at most eight
marks of one kind; more are drawn `●×n`. A box's border is its stage's colour,
from `STAGE_TONE` (`page-grid.js`): proposals yellow, draft blue, build green,
desk blue, review magenta, merge orange. A box with no count and no session
has a grey border, the terminal's real grey (`ESC[90m`), which the grey-to-white
mapping above does not touch, so empty boxes recede. A mend (`↺`) is yellow.
The name is bold in the terminal's own foreground; a count is bold above zero
and grey at zero; the arrows are grey; `⚑` keeps its yellow and `⊘` its red, and
a blocked goal changes nothing else. `done` and
`dropped` have no box; what landed is in the hero frame. Complete header fields
wrap within the hero frame on narrow terminals.
