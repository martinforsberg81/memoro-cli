# `mc martin` — the decision desk and its opening

Linux SSH interactive launches keep their provider alive past the terminal ([Claude background session or Codex app-server](mc-interactive-sessions.md)); macOS retains the existing foreground terminal.

`mc martin` is Martin's foreground interactive decision desk in
`~/mc/martin/`. It has a distinct owner and conversation identity. `--new`,
`--resume [id]`, `--codex`/`--claude` and `--model` follow `openInWorkArea`;
the interactive desk has no unattended launch. An open desk session may start
another on Martin's word, only as `mc martin --bg --new` and without a terminal
(`MC_ROLE=martin`, not headless, not the signals pass; Martin, 2026-12-24). The bounded
[signals pass](#signals-pass) is the sole system-started `mc martin` session
(Martin, 2026-12-19), not an interactive conversation. A resumed
conversation receives a refresh of the same opening as a reply, not what it
remembers of earlier openings. Launch does not make per-goal checkouts.

## What the desk is for

`mc martin` may do everything: there are no limits in Martin's interactive
sessions (Martin, 2026-11-16). What he says in the conversation is carried
out, whatever it touches; the defaults below describe how the desk works
when he has said nothing.

The desk interprets his instructions in light of the conversation and the
outcome he is trying to reach. If a literal reading conflicts with that outcome,
the desk points out the mismatch and proceeds on a reasonable, reversible
interpretation. When an attempt fails, the desk diagnoses it and tries another
available route before handing the work back.

The desk is Martin's way into the whole project, all work on memoro me and on
mc (`canon/roles/martin.md`). Six kinds of work are done there: horizons are
set and ordered; programmes are designed and ordered; what was not settled
lower (a proposed change to a text he holds, an act of his, a wrong goal, a
goal waiting in status `Martin`) is settled; maintenance keeps the work and mc
moving (stopped work started again, stuck items, reds on main, lessons,
programme pages brought to the day); instructions are changed directly; and
code is repaired, seldom.

A question that is none of overall design or architecture, a horizon, a
programme order, a text he holds or an act of his is the desk session's own to
decide, whatever a programme page calls it: a gate listed under a page's
"Martin's" is decided against its written contract and the page is corrected.

**Direct changes.** An instruction (`canon/`, a repository's `AGENTS.md` or
`CLAUDE.md`, a programme page) is changed at the desk without a programme,
when Martin asks or when work there shows it wrong and the next session would
repeat the fault. A repository text is changed at its source in a worktree
`~/mc/martin/work/<slug>` on branch `desk/<slug>` from `origin/main`, with the
`docs/technical/` page beside it, and lands through `mc gate`, `mc publish`
and the merger like every change; no code grants the desk a way past them. A
code repair takes the same route and is kept to what is small and certain;
anything else is a programme order or a repair programme. A text Martin holds
changes only on his word.

Interactive planning at the desk is done in programme orders; the bounded
signals pass plans only area proposals. A goal is the build's
construction for dividing an order into buildable pieces: code cuts one goal
per part of a ready programme's page, and the desk meets a goal only when it
has stopped (waiting in status `Martin`, wrong, or stuck).

The desk also changes memoro me's legal documents with Martin's approval of the
English, decides outside rules (`mc legal rules`, `mc legal page`, `mc legal
approve --state … --order …`, `again`, `drop`) and takes up what sessions or
`mc radar` report with `mc legal need` ([mc-legal.md](mc-legal.md),
[mc-radar.md](mc-radar.md)).

## Opening

Launch first syncs the durable desk items (below). New and resumed sessions
receive a compact snapshot with the queue counts, the first waiting item's
title and ID, that memoro has no tested version when its move has ended untested, and
counts of decisions, reached horizons and landed lessons since the previous opening, followed by one line per ended signals pass or
updated repair delivery in that interval. When [follow-ups](#follow-ups) are due
or stopped, the queue counts name them and the snapshot lists them line by line.
The prompt directs the session to acknowledge
readiness in Swedish and wait for Martin to choose the work.

`mc martin item <id>` reads one current brief. `mc martin brief` prints the
full opening on demand and starts no session. `brief --json` gives the same
data as the text. `brief --since <timestamp>` uses the supplied start time
through the current reading time, so interval details remain available after
launch advances the marker. `brief` writes nothing except the sync's own
store writes. A refused or failed launch leaves `last-open.json` intact.

The opening's data is built in `src/mc/desk-opening.js`, with no sync, lock or
writer: texts, acts, the untested item, follow-ups, stuck, not ready, decided, signals and cost,
and the reading of `last-open.json`. `martin.js` re-exports them. The page's desk read ([mc-ui.md](mc-ui.md#desk))
calls the same functions, so it reads the same texts, acts, untested item, due follow-ups,
decided, not ready and cost from the store as the last sync left it. The page runs no sync, takes
no lock and writes nothing. The module also holds the page's ledger reader,
`ledgerAsks`, which the opening does not use. The decided row's asks come from
the jev ledger, `decisions.jsonl`. Whether an ask went against the asking
session's recommendation follows `mc decisions`: an `answered` row takes jev's
choice and a `decided` row takes the recommendation.

The full opening printed by `mc martin brief` has these parts, in this order
(Horizons only when the desk holds one). Ahead of them, only when present,
stand `Backup:`, `Legal texts to write: <n> — mc legal list`, outside-rule
reminders (`Rules with a date:`, `Rules past their date:`, `Rules that apply now
without an order:`, `Legal cases stopped:`, `Legal rule to decide:`), radar
status (`Radar cannot read:` after 4+ unread weeks, `Radar: <n> finding(s)
wait(s) for the next run`) and **No tested version**: the title and id of the
open `untested-move` item ([Durable desk items](#durable-desk-items)). Dated
rule reminders appear weekly from 60 days before due and on every opening from
14 days before (and past due); the count of rules applying now without an order
appears weekly. The 7-day interval is measured from the opening that actually
showed each reminder.

1. **Horizons** — present only when the horizon store holds a horizon or a
   record that cannot be read (*Horizons*, below); a desk that holds none opens
   without the part. It shows the horizons reached in the interval, oldest first,
   each with its title, slug, time, who marked it and the first three non-empty
   lines of what is now true, then the open ones in order, numbered, each with
   title and slug (the line `No horizon is open.` when none is), and in its last
   line the records that cannot be read. It comes first, after the intro line:
   what he works toward frames what he is asked.
2. **Proposed changes to your texts (n)** — every for-martin item of sort `text`
   (the old sorts `product` and `judgement` read as `text`), blocking work first:
   one that blocks goals of its programme that wait for it sorts before one that
   blocks none, more blocking first; then oldest source time; then id. Each shows
   the text it changes, its id, the time it has waited, its goal or `no goal`
   and, when it blocks, how many goals of its programme wait on it (`blocks <n>
   later-phase goals of <programme>`; for a programme whose record states its
   phases `blocks <n> goals of <programme> whose phases wait for it`). The brief
   is printed as written, in the form below; a missing `brief.md` is named as
   missing. No time is shown that a clock will act on: none does.
3. **Your acts (n)** — every for-martin item of sort `reserved`, in the same order
   and with the same lines: the act only he may do, and its effects.
4. **Follow-ups that are due (n)** and **Follow-ups that are stopped (n)** —
   each present only when it has a line, after the repair and review stops
   ([Follow-ups](#follow-ups)).
5. **Decided without you** — decisions closed in the interval (and, in a store
   written before this change, defaults), grouped by programme and ordered by
   time, each with its summary and reference, then the count of items the source
   closed in the same interval.
6. **Not ready** — items still new or prepared: their count, the oldest with
   its age in hours from its source time, and those with a preparation or
   decision failure; then the items the decision pass gave up on (a for-martin
   item that is neither a text change, an act, a follow-up nor an untested
   move), as a stuck list
   by reference. They are the runner's, not his, and are not listed above.
7. **Signals** — ended weekly and critical passes and later repair outcomes
   within the interval, with the same account links and counts as the launch
   snapshot (see [Signals pass](#signals-pass)), or no passes in the interval.
8. **Cost** — the desk's spend on the UTC day and over the last seven days
   (the same run kinds as the [daily ceiling](#daily-unattended-desk-ceiling);
   runs of unknown cost within those seven days are counted, not summed),
   and the daily ceiling or `off`.
9. **What the system changed** — from the lessons and the item store only (see
   *Lessons and the learning pass*); follow-up items are not counted. It never
   lists lessons or prints their text.
10. **Where a new thing goes** — what the session needs to place a thing Martin
   says that answers no waiting item (*Placing*, below): the UTC date of the
   opening, the proposal file name shape `<date>-<mc|memoro>-<slug>.md`, where it
   goes — `<areas home>/<repo>/<area>/proposals/` of the area it concerns, absolute,
   and with no clear area `memoro-cli/system` when mc would change, `memoro/delivery`
   when memoro would change — then the area keys (the directories under
   `~/mc/areas/` with the two fallbacks), and every programme with one line, in
   alphabetical order, as orders rather than places for a proposal, from the same
   reader the intake turn reads (`programmeRoutes`, [mc-helper.md](mc-helper.md));
   `_none_` when there are none.
   It is read from the disk at the opening and stores nothing.

When no backup push has succeeded for six hours, the line `Backup: no push for
<h> hours (<reason>) — mc backup status` stands after the first line of the
full opening and after the waiting counts of the launch snapshot, and
`brief --json` carries `backup: { hours, reason }` ([mc-backup.md](mc-backup.md#status-and-the-desk)).

`brief --json` carries `texts`, `acts` and `not_ready.stuck` for these parts, and no
`yours`; `signals` holds the interval passes, their counts, proposals and
repair outcomes. `placing` is `{ date, file_name, programs_path,
areas_path, areas: [<repo>/<area>], fallbacks: { mc, memoro }, programmes: [{ name, line }] }`.
Two keys are present only when they hold something: `follow_ups` (`id`,
`programme` or `horizon`, `act`, `text`, `good`, `due_since`, `latest`, `page`,
`late`, `line`) and `stopped_follow_ups` (`programme` or `horizon`, `act`,
`failed`, `since`, `line`).

The interval is `(since, now]`, where `since` is the time of the last
successful opening, or the store's `first_sync_at` before the first opening.
Each launch that succeeds writes `~/mc/martin/last-open.json` as
`{ "at": <launch time>, "rule_reminders": … }`, after the session has started
(`rule_reminders` is kept when rule reminders were shown, recording their 7-day
dates). A file that does not
hold a valid time refuses the launch with exit 1 and is not replaced by a
fresh history. Any other launch without a terminal is refused with exit 2:
`mc: martin is an interactive-only desk; unattended launch refused`. The
signals subcommand does not advance this interactive opening marker.

In a sequential programme every unfinished goal waits for the phase below it,
so a phase-1 goal blocks each later-phase goal that is not finished and whose
GOAL.json parses. In a programme whose record states its phases a goal blocks
the unfinished goals (whose GOAL.json parses) of the phases that wait for its
phase, directly or through other phases; a phase that waits for none is blocked
by nothing, and a programme whose record is invalid counts none (`laterPhaseGoals`,
by the rule of `phaseStanding`, [mc-goals.md](mc-goals.md#phases)). Goals of one
phase block the same set and are ordered by age.

## Placing

The desk takes the place of the old helper desk. When Martin says something
that answers no waiting item, the desk session reads it against the texts
(`docs/technical/`, the programme README and goals, and the texts he holds),
says back in Swedish where it lands and places it on his word
(`canon/roles/martin.md`, *Placing*): a deviation that a goal waiting in status
`Martin` can settle within its scope is settled there; any other deviation is a
proposal file as [proposals](../../canon/tasks/proposals.md) says; a change to a
text he holds goes through `mc martin propose`; a new aim is a horizon, played
back and set as under *Horizons*. A candidate horizon is said to him and never
stored. `mc helper` without `--intake` or `--collect` is refused with a pointer
to `mc martin` ([mc-helper.md](mc-helper.md)).

## Read-only queue

`mc martin get [--all | --programme <programme> | --goal <programme>/<goal>]
[--json]` accepts at most one selector; no selector means all. It reads live
programme GOAL.json and LOG.md records, with no model, Git/provider process,
writes or worktree creation. Only parseable active goals with status `Martin`
are members; finished (`done`/`dropped`), archived, ready and blocked goals
are excluded. Invalid selectors fail; an existing selection with no queue
members succeeds with an explicit empty result. Malformed or unreadable
records are named with their source paths, not treated as resolved.

Ordering is by oldest current unresolved question, then `programme/goal` for
ties. The full pending question is read independently of the bounded last
three LOG entries. A later ready/resolved handoff prevents an older question
from returning. If a goal is set Martin without structured options, get shows the reason
recorded by the entry that set it, or by a later goal-defect or runner-stop
entry, and the missing-question limitation. It never
manufactures options or rewrites historical evidence.

Answered consultations (`jev was asked:`) leave the goal's status unchanged;
they are not unresolved questions and never supersede a pending `Martin is
asked:` record. Preserve the source writer's jev reading or failure verbatim,
including `mc ask`'s `mc: jev did not settle it:` format. Text includes the
full source question record and every populated Done/Comment/Next field of
each tail entry, just as JSON does; tail membership remains bounded to three.

Each item carries goal/contract/exclusions/criteria/documents, stage/status/
phase, current question/options/recommendation/jev reading or failure, last
three log entries and log/worktree/evidence paths. Each selected programme's
README is included once per programme; no `docs/project/` file is read. Text and JSON share stable ordering. Existing sessions
call `get` rather than starting another desk.

**The `take-back` source.** With no selector, `get` also lists the red releases
the runner did not take back, read from the red ledger
(`~/mc/runner/check-red.json`, [mc-deploy.md](mc-deploy.md) *The take-back*):
one `take-back` item per entry whose `desk` is `Martin`, reference
`take-back:<started>`, status `Martin`, with the release's sha, what was red, the
repair (a move to `production` makes it) and the entry's `steps` — the one path
that can act in its case.
The ledger's top-level `from` is when it began: a red recorded before it is no
entry. The item is read, never synced: `desk-items.js` stores no `take-back`
item, a later `deployed` row ends it, and so does `mc deploy take-back --end
<started> --reason "…"`. A ledger or `deploys.tsv` that cannot be read is named
with its path as an issue, never read as an empty queue.

## Authority and decision synthesis

The role investigates each source question against relevant shared technical
contracts and the programme README and design. Details answered there are
resolved without escalation. What remains for Martin, either a proposed change to a text he holds or an act only he may do, as
[canon/tasks/asking-martin.md](../../canon/tasks/asking-martin.md) names it and
[mc-jev.md](mc-jev.md) routes it by kind, is presented only after synthesis. For a `reserved` act, and for the decision
failure's mechanical brief, the brief's parts are what he would notice; the
options as their consequences; one recommendation and its reason; what waits;
whether it can be changed afterwards; the exact act. A change to a text he holds is not
presented in those parts: it is brought in the form of *Durable desk items*
(three parts, no options). When a standard
changes, the brief names its exact `docs/technical/` destination. The
original queue question/options/jev reading remain source evidence, distinct
from the synthesis. After Martin decides, record the canonical standard and
reconcile programme/goal text before returning or handing off work.

See [mc-roles.md](mc-roles.md) for launch ownership and [mc-goals.md](mc-goals.md)
for enforced mutation authority. Goal evidence, gate, review, publish and merge
lifecycle remain unchanged.

## Durable desk items

`~/mc/martin/items/<id>/item.json` is the model-free record shared by chores,
preparation, decisions and the interactive desk. Its schema is
`mc-desk-item` version 1; `id` is a stable digest of kind, reference and
`source_at`. Kinds are `goal` (`<programme>/<goal>`), `main-red`
(`main-red:<repo>/<id>`), `decision` (`decision:<at>`), `lesson`
(`lesson:<name>`, written only by `mc martin lesson brief`, never by sync), `text`
(`text:<the text>`, written only by `mc martin propose`, never by sync), `follow-up` (`follow-up:<programme>#<n>` or `follow-up:horizon:<slug>#<n>`, written only by the runner when a follow-up is due, its `source_at` the act's `added`; see [Follow-ups](#follow-ups)), `production-repaired` (`production-repaired:memoro/<head>`, written by sync when a move ends tested with repairs; see below), `untested-move` (`untested-move:memoro`, written by sync when a move of memoro's main to `production` ends untested; see below), `full-round` (in old records only, none is made now; see below) and `programme` (`programme:<programme>`, written only by the runner when the cut of a ready programme into goals has failed twice; see below) and `manager` (`manager:<slug>`, written by the manager's removed horizon turn and never now; an old one closes by source, see below) and `archive` (`archive:<programme>`, written only by the runner when a finished programme's write-back reading found a gap, failed twice or found restricted data; see below). A goal's source time
is the time of its current question: its newest structured ask (`Martin is asked:`), else its newest goal-defect or runner-stop entry (`goal defect:`, `no progress:`), else the entry that set it `Martin`. A later question is a distinct item; a later entry that only carries status `Martin` — an account, a takeover note, a criterion rewrite — is not a question, supersedes nothing and opens nothing. A `decision:<at>` item opens for a new ledger row of `mc ask` whose chosen key differs from the recommendation and for every unread row (`answered_by: "session"`), with the answer's who and why ([mc-jev.md](mc-jev.md), *The ledger*).
Fields are `schema`, `version`, `id`, `kind`, `reference`, `source_at`,
`opened_at`, `state`, `sort`, `reversible`, `due_at` and `outcome`; a text item
also has `text` (the text it changes) and `goal` (the goal it blocks, or null),
and a follow-up item the fields named under [Follow-ups](#follow-ups).
`due_at` is always null in a record written now: no time acts on an item. A record
written before this change that holds a due time or `default` as the closer still
reads, lists and opens.

States are `new` → `prepared` → `for-martin` → `closed`; `new` and `prepared`
can also brief or close directly, since nothing prepares an item unattended. A follow-up item is written `for-martin` at once, and a closed one opens again when its act is due again. Sort is null or mechanical, technical, text, reserved or, on a follow-up item, `follow-up` and, on an untested-move item, `untested-move` (`full-round` in an old record)
(`product` and `judgement` are the old names of `text` and are read as such, never
written); reversible and due time are nullable. Closing records
`{by, at, summary}` where by is decision, martin or source (`default` only in a
record written before this change), and, when a
close replaced a source closure, `replaced`. Sync opens
waiting goals and main-reds and flagged decided jev ledger rows once. A decided
row is flagged when jev's chosen key differs from the session recommendation
or its product reading is at least 0.70. Sync skips ledger rows older than the
store's first sync, closes open goal/main-red items
whose source no longer waits and, apart from the runner lock it holds, writes only
beneath the item store. It never
changes a source record, and it never opens, changes or closes a text item: that
item has no source, and only a close ends it. Missing, malformed or unreadable goal/main-red files
are reported and preserve the item: absence from the live queue alone is not
resolution. One absence is resolution: a goal whose directory has left `goals/` and stands in the programme's `goals/.archive/` with a readable `done` or `dropped` state closes its item by source, with that state and the drop's reason as the outcome. A goal otherwise closes only on a readable finished/non-Martin state or an
established later question; a main-red closes only on readable state showing
that its entry no longer waits. Chores syncs once each round.

A `programme` item is the second failure of a ready order's cut into goals
([mc-run.md](mc-run.md#the-cut-of-a-ready-order)): the first is `prepared` with a
model-free `prepared.md`, a later one `for-martin` (sort mechanical, not
reversible, no due time) with a Swedish `brief.md`. Its source is the
programme's record, directory and goals, and the cut's state file
`runner/programme-turn/<programme>.json`. Sync closes it by source when the
goals name every part of its README.md (a repair order's item instead when its
release is reconciled), its record no longer reads valid and
`ready` (an old `open` reads ready), or its directory is gone; an unreadable state file is reported and keeps it open (an
unreadable record reads invalid and closes it). A decision session answers it at its source: it repairs what failed within
reach and closes it `--by decision`, so the runner cuts again, and a text of
Martin's that would have to change goes to a brief. The opening lists one decided
under the programme's name, and a `for-martin` one, being mechanical, among the
stuck items of **Not ready**: it is the runner's, not his.

An `archive` item is the programme archive turn's
([mc-run.md](mc-run.md#programme-archive-turn)); its reference is
`archive:<programme>` and one is open at a time per programme. The second failure
of the archive since the last item opens it `for-martin` (sort mechanical, not
reversible, no due time) with a Swedish `brief.md`; restricted data under
`~/mc/restricted/<programme>/` opens one `for-martin` with sort `reserved`
naming `mc programs archive <programme>`. Its source is the programme's directory
and goals and the state file `runner/archive-turn/<programme>.json`. Sync closes
it by source only when the programme directory is gone from the programmes home or
`goals/` holds a live goal; a directory gone while the state names a destination
whose record does not read `done` (the record write failed after the move) keeps
it open until it is decided; an unreadable state file is reported and keeps it
open. A `for-martin` mechanical one is among the stuck
items of **Not ready**, like a `programme` item; a reserved one is his.

A `manager` item was the manager's horizon turn's second failure, with
reference `manager:<slug>`. That turn is removed
([mc-run.md](mc-run.md#the-managers-turns)) and nothing opens such an item now:
an open one left on disk closes by source at the next sync ("The manager's
horizon turn is removed."), and its state file under
`runner/manager-turn/horizon/` stays as it was, read only for labels. A
curation turn that fails opens no item.

A `production-repaired` item says that a version on memoro's `production` was
repaired, is green and waits for a deploy (Martin, 2026-12-26: "Varje sådan rättning
blir ett meddelande till desken. Desken avgör om deploy kan göras"). There is one per
move that ended tested with repairs, `production-repaired:memoro/<head>`, written by
sync `for-martin` with sort `reserved`, so it stands among his acts. `mc martin item
<id>` gives each repair with what its session wrote: the cause, what it changed and
whether the app or the test was wrong. A deploy typed
before the repairs is [paused](mc-deploy.md#a-deploy-that-stands-on-a-move) for it. Nothing deploys by it. A deploy started after the
move closes it by source, and the desk closes it by hand when the version is not to be
shipped. The repairs' [way back to main](mc-merge.md#repairs-on-production) does not
wait for it: it starts when the move ends. While the item is open `production` stands still: [main is
not moved to it](mc-deploy.md#the-move).

An `untested-move` item says that memoro has no tested version since a move of
main to `production` ended untested ([mc-deploy.md](mc-deploy.md#production)).
Its reference is `untested-move:memoro` and its source time that of the first of
the untested moves in a row: there is one item however many end untested. It is
written `for-martin` at once, with sort `untested-move`, and it has a title and
no `brief.md` — `memoro has no tested version since <date> <time> — the move of
<time> ended untested: <reason>`, rewritten as later moves end untested. The
title is the brief `mc martin item <id>` gives. The opening lists it first, under
**No tested version**, and counts it in the launch snapshot; it is neither stuck
nor counted under *What the system changed*. There is nothing to answer: `mc
martin item <id>` refuses every verb on it, and a sync closes it by source when a
later move ends tested (`mc deploy` makes one).

A `full-round` item is a record of a whole test that ended without green, from
before the move. It stays readable (`mc martin items --state closed`, `mc martin
item <id>`); a sync closes one still open.

A main-red item is answered at its source: `mc repo mend <repo> <id>
requeue|drop --reason "<text>"` ([`mc-merge.md`](mc-merge.md)). `mc martin item
<id> close`, with any `--by`, on a main-red item exits 2 with item.json unchanged
while the entry reads Martin or the state file is unreadable, and the message
names `mc repo mend`; after a requeue or drop the close succeeds, and a sync alone
closes by source. A main-red item's source time is the entry's `answered.at`, else
its `created`, so an answered entry that reaches Martin again opens a new item
with a different id and an unanswered one keeps its own.

The way back from `production` that did not land after three tries is a held
main-red item too: its question is `the repairs of <move> are not back on main
after <n> tries — memoro#<pr>`. It is not dropped (`mc repo mend memoro <id> drop`
is refused): merge the pull request with a merge commit, or requeue it.

**A proposed change to a text he holds.** A text is a file and its section
(`canon/roles/martin.md#Authority`), a horizon (`horizon:<slug>`), or a place where
a dated decision of his is recorded. Its brief is exactly three non-empty `##`
parts, in this order, in Swedish, because what is written to him is:

```
## Vad den säger
## Vad som föreslås
## Vad som hittades
```

what the text says now, the wording proposed, and what was found that makes the
change worth his reading. No part holds options, and none holds a recommendation:
he answers a proposal by reading the wording and saying so, not by choosing a key.
An extra part, a missing or repeated part, a part out of order and an empty part
each refuse the brief, naming it. One function (`textForm`, `desk-texts.js`) judges
the form for all three ways of bringing one.

`mc martin propose --text '<the text>' --file <path|-> [--goal <programme>/<goal>]`
writes an item of kind `text`, sort `text`, state `for-martin`, `reversible` and
`due_at` null, with the brief as `brief.md`, in one hold of the strict runner lock,
and prints its id. `--text` is one line. `--goal` names a readable goal whose later
phases wait for the change; with none, the item blocks nothing. The same open text
with the same "Vad som föreslås" part (whitespace aside) is not written again: the
verb prints the existing id and exits 0; an open duplicate that names no goal
takes the caller's goal, so a second goal's `mc ask` that finds the same text is
recorded against the item (`other_goal` in the ledger row, [mc-jev.md](mc-jev.md)). A brief not in the form, a missing or
multi-line `--text`, an unreadable file, an unreadable `--goal` and a role that
may not propose (`desk-prepare` only prepares) are refused with exit 2 and nothing
written; a lock that cannot be had is exit 1 with its message. Every other role,
a person included, may propose. The decision pass brings one with `brief --sort
text --text '<the text>' --reversible yes|no`, and `mc martin lesson brief` (below)
the third way.

`mc martin items [--state <state>] [--json]` syncs then lists open items before
closed ones, by oldest source time. For the learning role it lists without syncing, takes no lock and writes nothing. Each label is recovered using the item's
source time and source history, including closed questions and runner reasons;
it is never borrowed from a later question on the same goal. Unavailable
history is shown explicitly. `mc martin item <id>` shows the complete
record, available live source and prepared/brief text. Writers are the person
and roles `martin`, `desk-prepare` and `decision`; desk-prepare may only prepare.
`propose` is open to every role but `desk-prepare`.
`prepared --sort <sort>` requires `prepared.md` and moves new to prepared;
`product` and `judgement` are accepted and recorded as `text`.
`brief --sort text|reserved --reversible yes|no` requires
`brief.md`, moves prepared to for-martin and records no due time. `brief --sort
text` also requires `--text '<the text>'` and the form above and refuses
`--recommend`; a `reserved` brief may name `--recommend <key>`, recorded as
`recommend`, which must be an option of `brief.md` (a line `- <key>: its
consequence`). A `brief --sort product|judgement` is read as `text`. Closing `--by martin` an item that has a `recommend` requires
`--chose <key>`, an option of the brief, recorded as `chose`; `--chose` is
refused with any other `--by`. When he chose none of the brief's options (no
decision is needed, or the question is wrong), `close --by martin --no-option`
closes without `--chose`: it records no `chose` and writes no differing-answer
lesson. `--no-option` is a flag, not a reserved value of `--chose`, because
`none` is a valid option key; it is refused with `--chose` and with any `--by`
but `martin` (exit 2, nothing written), is judged on the record read under the
lock like `--chose`, applies to a close over a source closure too, and is
accepted on an item with no `recommend` as a plain close. The close of an item
that has a `recommend` with neither flag is refused naming both. `close --by decision|martin --summary <paragraph>`
(or `--summary-file`) closes prepared/for-martin; `close --by default` is refused
(exit 2, nothing written): no clock carries out a brief. An item the source closed
after it was prepared or briefed (it has a sort) also takes
`close --by decision|martin`, which replaces the source outcome and
keeps it as `outcome.replaced`. Invalid transitions, roles, ids and missing
required files are refused with exit 2 and no write. Every write of an item and
of the store marker is a read-modify-write under the strict runner lock: a
transition is judged on the state read under the lock and refused when that
state no longer allows it. When the lock cannot be had nothing is written, and
an item verb, `mc martin items` for a desk writer and the opening (`mc martin brief`, `mc martin`)
end with exit 1 and the lock's message. Sync runs in one hold. `mc martin` launches the desk on the opening above;
`mc martin brief [--json]` prints it; the read-only `mc martin get` remains
unchanged.

## Follow-ups

A follow-up is an open [desk act](mc-plan.md#desk-acts) of a `ready` programme or
of an open [horizon](#horizons). An act that is not yet due is in its record and
nowhere at the desk. When it is [due](mc-plan.md#when-a-follow-up-is-due) the
runner's chores round writes one desk item of kind `follow-up`, state
`for-martin`, with `programme` or `horizon`, `act`, `text`, `good` (or null),
`due_since`, `latest` (a day, or null) and `page` (the programme's `README.md`,
or the horizon's `playback.md`); the fields follow the act when it changes.

The item is the act shown, and the record holds what happens to it. `prepared`,
`brief` and `close` on it are refused (exit 2) with the verb that closes the act:
the desk does the follow-up and then runs `mc programs act <programme> done <n>`,
or `mc martin horizon act <slug> done <n>`, with its evidence and outcome. The
item closes by source when the act is closed or stopped or is to be looked at on
a later day, when the act is no longer due (a release taken back, a changed
condition), when the programme is no longer `ready` or its directory is gone, or
when the horizon is no longer open. A record that cannot be read keeps it. An
item that closed opens again, under the same id, when its act is due again. A
sync closes these items and never opens one.

The opening lists the due ones under **Follow-ups that are due**, the soonest
last day first (none sorts last), then the longest due, one line each:
`<programme> act <n>, due since <day>, last day <day>: <text>` — `horizon <slug>`
in place of the programme for a horizon's, `K days left` after a last day three
days away or nearer, `last day <day> has passed` after it, and no last day where
the act has none. Under **Follow-ups that are stopped** it lists each open act
that waits for a failed one, read from the records of every programme and open
horizon, the longest stopped first: `<programme> act <n>, stopped since <day>:
act <m> failed`. The page lists the due ones under FOR YOU
([mc-ui.md](mc-ui.md#the-first-page)) and says of no act that it is stopped.

## Notifications

`mc notify "<text>" [--url <address>]` sends one line to Martin's phone
through the Claude app (`src/mc/notify.js`). A person and the interactive desk
may run it; every other session and the signals pass are refused. mc itself
sends one kind: a version waits for his press
([mc-deploy](mc-deploy.md#release-by-tag)). Desk items send none
(Martin, 2026-12-27).

Only a Claude session with Remote Control can send a push, so each message is
a short background session, *mc notis*, on the smallest model. It opens with
the text and the link, waits 75 seconds because Claude refuses a push from a
session that just had input, and calls `PushNotification`. The setting that
allows it is given to that session alone. The next notification stops the
session before it. `runner/log/notifications.jsonl` keeps each message and
whether Claude asked for the push; whether the phone showed it cannot be read.

## Repair scope stops

The terminal desk opening and `mc martin brief` show
**Reparationsbeställningar som väntar på dig** after **Your acts** and before
**Not ready**, only when a repair scope stop is open. Each row names the
programme, the scope excursion, the item id and the Swedish brief, including
work already landed. A linked text change or reserved act is named by item id;
its brief remains in its own section. Repair records a proposed held-text
change through the existing text brief and a reserved act through the act
brief. The act is performed only on the person's word. The page adds no section:
an open stop is a row under STUCK.

`mc martin item <id>` reads the scope brief and its eventual disposition.
Ordinary sync projects a missing item from the programme and keeps it open
until disposition; generic item close refuses. Interactive Martin uses
`mc programs disposition <programme> decline|return|takeover --reason <text>`
to close it. This records why alongside the programme, not only in the item;
it does not dispose of a separately linked text change or act. The
[programme contract](mc-plan.md#repair-scope-stops-and-dispositions) defines
the resulting ownership and delivery state.

## Horizons

A horizon is a standing umbrella over one part of what is worked on, never finished, with a page for each part in `parts/`; `~/mc/martin/horizons/map.md` shows them all (Martin, 2026-12-27). `~/mc/martin/strategy.md`, the vision and strategic plan, stands over them and says what is chosen now; it is read again with him once a month, as a desk act. An order is a version of a part and has an end. Before drafting, the desk reads [writing a horizon](../../canon/tasks/writing-a-horizon.md); it writes the playback in English and, when its content follows from what Martin has said, stores it and tells him in one Swedish line, without asking him to approve it (Martin, 2026-11-20). The desk keeps a standing
list of them, each with its playback; the order of the open ones is the
priority. Everything stored in a horizon is English text.

**Store.** `~/mc/martin/horizons/<slug>/` holds `horizon.json` (the
record), `playback.md` (written by `set`), `reached.md` (what is now true for
the user, written by `reached`) and `acts.json` (its follow-ups, below), plus
desk-authored `basis.md` and supporting investigations, references and
other material used across programmes serving that horizon. The programme
archive reading checks that such material can be used from the horizon before
the active programme directory moves ([mc-run.md](mc-run.md#programme-archive-turn)).
A slug is `[a-z0-9][a-z0-9-]{0,63}` and is not
reused: a directory whose `horizon.json` can be read, in any state, holds the
slug. The record is `{ schema: "mc-desk-horizon", version: 1, slug, title, state,
position, set_at, set_by, reached_at, reached_by, reopened_at, reopened_by,
reopen_reason, dropped_at, dropped_by, drop_reason }`; a field that does not apply
is `null`. Times are ISO times; the `_by` fields hold the writer's role.

**Playback.** `playback.md` has exactly five `## ` headings, in this order, each
with text: `How it is read`, `How one sees it is reached`, `What is built first`,
`What is not built`, `The strangest thing the wording permits`. `show --json` gives
them as `playback` with the keys `read`, `reached`, `first`, `not_built` and
`strangest`, and the text of `reached.md` as `now_true`, which is `null` unless
the state is `reached`.

**Basis.** Before storing the playback, the desk writes `basis.md`: what runs
today, binding decisions, numbered gaps with reading locations, and what is
not decided. Playback prerequisites cite gap numbers. Anything not yet
designed (including “polished”) belongs under not decided and is settled in
a programme document, never by a session that builds it. The basis also keeps
the design ideas for the parts of the app the horizon concerns, until an order
takes them in or Martin refuses them. Horizon show prints the basis
path after playback; code does not parse, migrate or automatically read it.

**Changing the wording.** The playback of an open horizon is changed by editing
`playback.md` directly, on Martin's word at the desk, with the five headings
kept; `show` reads the file as it is. There is no verb for it, by decision: it
is a file, and a file is edited (Martin, 2026-11-15). `set` refuses an existing
slug, and a horizon is not dropped and set again to change its wording.

**States.** `set` makes an `open` horizon. `reached` takes an open one to
`reached`, writes `reached.md` and sets `reached_at` and `reached_by`. `reopen`
takes a reached one back to `open`: it sets `reopened_at`, `reopened_by` and
`reopen_reason` and clears `reached_at` and `reached_by`; `reached.md` stays on
disk, is not shown while the horizon is open, and is replaced by the next
`reached`. `drop` takes an open one to `dropped` and sets `dropped_at`,
`dropped_by` and `drop_reason`. Every other transition is refused, and nothing is
ever deleted: a dropped or reached horizon keeps its directory and files.

**Order.** Open horizons hold the whole numbers `1..n` in `position`; a reached or
dropped one holds `null`. `--position` defaults to last; on `set` and `reopen` it
must be `1..n+1` (n being the open horizons before the write) and on `move`
`1..n`. A write that changes the open set or its order renumbers the open ones
`1..n` in the same hold. Readers order by `position`, then `set_at`, then slug, so
an interrupted write still has one order.

**Verbs.** A title is one non-empty line; a reason is non-empty and stored as one
line, with its whitespace collapsed. `--file -` reads standard input.

| Verb | stdout |
| --- | --- |
| `mc martin horizon set <slug> --title <t> --file <path\|-> [--position <n>]` | `<slug> · open · <position>` |
| `mc martin horizon show <slug> [--json]` | the horizon as text, or its record with `playback` and `now_true` |
| `mc martin horizon move <slug> --position <n>` | `<slug> · open · <position>` |
| `mc martin horizon reached <slug> --file <path\|->` | `<slug> · reached` |
| `mc martin horizon reopen <slug> --reason <t> [--position <n>]` | `<slug> · open · <position>` |
| `mc martin horizon drop <slug> --reason <t>` | `<slug> · dropped` |
| `mc martin horizon act <slug> [add --text <t>\|set <n>\|done <n> --evidence <t>\|drop <n> --reason <t>]` | the acts; `add` the new number, the others `mc: horizon <slug> · desk act <n> …` |
| `mc martin horizons [--state open\|reached\|dropped] [--json]` | one line per horizon, or the records as a JSON list |

A list line is `<slug> · <state> · <position or -> · <title>`: the open ones
first, in order, then the reached ones newest first, then the dropped ones
newest first. `--state` selects one state; any other value exits 2. `set` writes
`playback.md` before the record and `reached` writes `reached.md` before the
record, so a record never points at a missing file.

**Who may write.** The role is `MC_ROLE`, else `session` when `MC_TOOL` names a
tool other than `person`, else the session's identity, else `person`. `set`,
`move`, `reopen` and `drop` are open to the interactive `martin` and to a
`person`, without `MC_HEADLESS=1`. `reached` is open to the same callers and
also to the `manager` with `MC_HEADLESS=1`; there is no interactive manager. Every other caller, every unknown role and every
caller with `MC_HEADLESS=1` (the manager on `reached` aside) is refused. The role
is judged before the arguments. `horizons` and `horizon show` are open to every
caller. Nothing else in mc sets a horizon: no runner pass, no hook, no other verb.

**Follow-ups.** A horizon holds desk acts of its own, for what is looked at after
more than one programme or with no programme. `acts.json` is `{ schema:
"mc-horizon-acts", version: 1, acts }`, each act as a programme's is, and an
absent file is no acts. `horizon act` takes the flags, refusals and outcomes of
`mc programs act` ([mc-plan.md](mc-plan.md#desk-acts)), with these differences.
A horizon has no build, so `add` needs `--after`, and a deploy condition names
the programmes that must be out, `deploy:<programme>[,<programme>]`, each known
live or archived; a bare `deploy` is refused. Anyone may list; a person or the
interactive `martin` writes, as for a programme's record. Only an open horizon
takes a change, and `reached` and `drop` are refused while one of its acts is
open or `acts.json` cannot be read.

**Exit codes and the lock.** 0 on success; 2 on a refusal (unknown verb, flag,
slug or state, a role, a playback with missing or empty parts, a transition not
allowed, a position out of range), with one `mc:` line on standard error and
nothing written. The refusal of `reached` or `drop` for an open follow-up exits 1,
as does a change to an act that `horizon act` cannot make; its malformed calls
exit 2. Also 1 when the lock cannot be had (`the runner lock is held by pid
<n> — try again`), with nothing written. Each write verb is one read-modify-write
under the strict runner lock: the records are read inside the hold and the
transition is judged on what was read there. Reads take no lock.

**Records that cannot be read.** A `horizon.json` that exists but does not parse or
does not hold the schema, the slug of its directory and a known state is never
overwritten, renumbered or removed: `set` on that slug is refused, `horizons`
prints one `mc:` line on standard error naming it and still exits 0, and the
opening names it in the last line of its part. A directory with no `horizon.json`
holds no horizon (an interrupted `set`): `set` goes on and replaces the leftover
`playback.md`.

**The opening.** See *Opening*. The data under `brief --json` is
`horizons: { reached: [{ slug, title, reached_at, reached_by, first_lines }],
open: [{ slug, title, position }], unreadable: [<directory names>] }`, present
only when the store holds a horizon or an unreadable record. Reached horizons are
those with `reached_at` in `(since, now]`, oldest first.

**What does not read horizons.** The page reads them for HORIZONS and the horizon
view ([mc-ui.md](mc-ui.md#horizons)), and the runner's follow-up round and
the opening read the open ones' acts ([Follow-ups](#follow-ups)). The runner's
pick, `PRIORITY.json` and `mc programs` do not: the order of the horizons does not change
which programme the runner works on. No other reader takes them: the manager has no horizon turn and creates no
programme ([mc-run.md](mc-run.md#the-managers-turns)); a horizon's next
programme is created by Martin in `mc martin` or by a person.

## Preparation

Nothing prepares a desk item unattended (Martin, 2026-11-21: "Desk-prepare är
ett skämt. Saknar värde. Ta bort trigger. Kan lika gärna göras när jag har
interaktiv session."). The decision lane takes `new` items as they are and
reads their source itself; the desk reads an item with `mc martin item <id>`
when Martin takes it up. `mc martin prepare [<id>]` remains a person's manual
entry: one fresh headless turn per named item (or up to three waiting items) in
the item's directory, `MC_ROLE=desk-prepare`, `MC_HEADLESS=1`, no goal or
programme identity, a fifteen-minute limit, on the `build` list. A per-item PID
claim prevents simultaneous preparations. Candidate selection uses the
[reader walk](mc-run.md#the-build-list-and-capacity-ruling-59); if it finds
no usable reader it reports why without starting a preparation attempt. The role
(`canon/roles/desk-prepare.md`) only writes `prepared.md` and runs
`prepared --sort mechanical|technical|text|reserved`; goal verbs and `mc ask`
refuse it. Two failed attempts write a `prepared.md` saying so and set
`prepared` with sort `mechanical`. Every started turn adds a `runs.tsv` row of
kind `desk-prepare`.

## An idle session's context

The prompt cache of a desk session lives five minutes (`cache: 5m` in the role),
and a message after a longer pause would write the whole context again. So the
holder of a Claude background session with verb `martin`
([mc-interactive-sessions.md](mc-interactive-sessions.md#claude-launch-environment-and-registration))
looks at it every 15 seconds, and when it is due `context-swap.js` stops the
provider (`claude stop`), appends a compaction boundary and mc's record to the
transcript, and starts the same conversation again (`claude respawn`). No model is
called. The session id and the app's conversation stay; the provider pid is new, and the
holder registers and follows it. The swap holds the desk's selection lock, so no
entrance can pick the conversation meanwhile; a taken lock means the next look.

**When.** All must hold: the last turn ended (`end_turn`, nothing after it) at least
five minutes ago; Claude's job state says it is not active and has no task, queued message
or monitor; the provider has no child process; no terminal is attached; the context
is at least 80,000 tokens and the record at most 40 % of it. Anything that cannot be
read as expected means no swap. Sessions of other roles, foreground
sessions, Codex and agy are never swapped, and neither is a wait for a tool inside a turn.

**The record** is built from the whole transcript every time: each message from
Martin and the last text of each of the session's turns, word for word; between them the
latest 150 calls by name and description, without their output, and of older calls only the
files they changed; and the session's own notes, `$CLAUDE_JOB_DIR/tmp/notes.md`, which
the role asks for when work goes on over a turn.

**The way back.** The transcript is only appended to, so the file cut at the ledger's
`bytes_before` is the session before the swap. A session that does not start from the
record is cut back and started as it was. A message that arrives with the stop leaves the
transcript untouched.

`mc martin context` prints the setting and the last 20 swaps: tokens before, the record's
size, and the context at the first call and at the end of the next turn, which shows
what was read again. `mc martin context on|off` (a person or the interactive desk) writes
`~/mc/runner/context-swap.json`; absent is on, unreadable is off, and a running holder
follows it at its next look. The ledger is `~/mc/runner/log/context-swaps.jsonl`.

The transcript format, the job state and the two commands are Claude Code's own and
undocumented. The swap was tried against 2.1.358; try it on a throwaway session when
a new version changes any of them. `tests/mc/context-swap.test.js` protects the decisions, the
record and the way back with Claude's processes replaced; it says nothing of the real program.

## Daily unattended desk ceiling

`~/mc/runner/desk.json` holds `ceiling_usd_per_day`: `null` by default. An absent
file is also off. `mc martin ceiling` prints the setting and today's desk sum;
`mc martin ceiling <usd>` sets a non-negative finite USD amount, and
`mc martin ceiling off` writes null. Only a person may change the setting.
There is no implicit ceiling or held work while it is off.

`desk-budget.js` is the shared admission reading for the desk's metered turns.
It sums today's UTC `runs.tsv` `cost` values for `desk-prepare`, `decision`,
`learning`, `ask-reader`, `signals` and `repair` rows whose name starts with
`signals-repair:`. Other days/kinds, ordinary goal repair rows and unknown
costs (`-`) do not contribute. The signals pass and each subsequent repair
delivery use this same admission reading. Before each turn it rereads the setting and sum.
When the setting is non-null and the sum is at least it, no desk turn starts;
the chores pass explains the hold once in that round. Already running turns
are not interrupted and a turn can take the day's cost over the ceiling.
An unreadable/invalid setting holds preparation with an explicit error, rather
than silently disabling a ceiling. Decision admission uses the same reading and refuses invalid settings too; signals admission and repair delivery also
fail closed on an invalid reading.


## Unattended decision pass

`mc decision [<id>]` is a person's one-session entrance, refused inside a
session. No id takes the oldest new or prepared item; none prints that
fact and exits 0. An explicit id names a new or prepared item. It uses
exactly the runner's decision launch and prints the outcome and new state.

The runner supplies every `new` and `prepared` item, oldest source first, as lane work; no
`for-martin` item is ever lane work, however long it has waited, behind merge-failure and
main-red mend and ahead of finish, review, build and planning. The `decision`
list defaults to `claude:opus:high`, then `codex:gpt-6.2-sol:high`; old catalogs
without it read these defaults without rewriting the file. Its first usable
subscription candidate wins in catalog order (including unknown-Claude
bootstrap); if none can run, existing API-reserve admission applies. It never
borrows another list. No cost ceiling exists unless Martin sets one.

A session has `MC_ROLE=decision`, `MC_HEADLESS=1` and the canon decision role's
instructions, the usual watch/check-in, scratch and session logs. A goal item
stands in its first repository worktree, made by ordinary goal allocation if
absent, with `MC_GOAL` and programme identity. Other items stand in their item
directory without goal identity. Every session writes a `runs.tsv` row of kind
`decision`, named by item id, including usage and cost. Goal claims and current
files exclude other sessions on that goal; a short lock and live-PID
`.decision.json` claim in the goal directory (or non-goal item directory) also
exclude concurrent manual decision launches. The claim is `{ pid, item, since,
session_pid }`: the runner's pid, the item, when it was taken, and, once the
session is spawned, the session's own pid. It is removed on exit.

The desk and the decision pass never change one goal at once. While a goal's
claim is live (its runner `pid` alive), the interactive desk's `mc goal`
verbs that write to it are refused until the session ends or the desk takes
the goal over with `mc goal hold`, which sends SIGTERM to the claim's
`session_pid`, never to the runner (`hold` in [mc-goals.md](mc-goals.md)). The
runner reads the hold again before it spawns the session and after it ends: a
goal held meanwhile starts none, and a session that ends unfinished on a held
goal records no decision failure and sets no status
([mc-run.md](mc-run.md#decision-lane)).

The role reads prepared evidence when an item has it, the live source, the whole goal log,
worktree and stage instructions, records takeover and tests the question's
frame before answering it. It may finish, rewrite or drop the goal with the
desk's authority; acceptance checks, independent review, gate, publication
and merge remain mandatory. It never marks a goal done: the merger does, and
the interactive desk for a goal with nothing to land (`done` in
[mc-goals.md](mc-goals.md)). Martin's interactive
role remains refused unattended except for the bounded signals pass below.
Headless deploy, admin override, production
data and credential hooks still apply to decision sessions.

What reaches Martin is the rule in
[canon/tasks/asking-martin.md](../../canon/tasks/asking-martin.md). Everything
else is decided by the goal, standards, app patterns and established practice,
even a privacy, security or cost question labelled policy. Required admin audit records are
one such established practice: inability to write the audit record does not
justify proceeding without it (Martin, 2026-11-14). One root cause across items
is one decision applied to each, not repeated questions. No budget, allocation,
exception or new rule is added without measured need.

No clock changes anything on the desk. A brief waits for Martin without limit; nothing
carries out its recommendation, closes it or moves it after a time, and the
decision pass takes `new` and `prepared` items only. A horizon is recorded and shown in the opening
(*Horizons*); a change to a text he holds is brought in the form above; and a
change with no goal reaches the desk by `mc martin propose`, which the
reader of an `mc ask` call that finds a text of Martin's would change
runs for the asker ([mc-jev.md](mc-jev.md)); the asker continues inside the
wording that stands.

Settled work is carried out or handed to the appropriate goal stage, then
closed `--by decision` with a two- or three-sentence Swedish summary; a sync that
closed the item by source in between does not prevent that close. What is
Martin's is written to `brief.md` in Swedish: a change to a text he holds in the
form above, marked `brief --sort text --text '<the text>' --reversible yes|no`
(it carries no options and no recommendation), and a reserved act with what he
would notice, the options as consequences, one recommendation and reason, what waits, whether it can be
changed afterwards, and the exact act and its effects. `brief --sort … --reversible yes|no` leaves
the goal in `Martin`.

A goal defect (`goal defect: <part> — <found>`) is `technical`. A build's does not come here: it sends the
goal to [the desk's round](mc-goals.md#the-desks-round). The one that round leaves in `desk · Martin` is for
Martin himself, and the decision pass is not given it (`waitsForMartinHimself`); a stop for no progress (`no progress: …`, the
runner after three build sessions that committed nothing and met no criterion)
is `mechanical`. The second failed review uses
`no progress: review repair limit reached`. Its stop opens directly as a
`for-martin` mechanical item with the original verdict and goal log as evidence.
The desk opening and brief list these review stops with their item commands.
Existing open review-limit items in `new` or `prepared` move to `for-martin`
on sync. Only the interactive desk can resume delivery from this stop
(Martin, 2026-12-11). For stops handled by automatic decision, the goal's
internal status `Martin` holds delivery, and the programme page and
`mc goal list` show it as `decision` until its item is `for-martin`.

A decision that cannot settle a mechanical stop writes `brief.md` with the
cause, attempted recovery, remaining obstacle and what would unblock it, then
runs `mc martin item <id> brief --sort mechanical`. The brief transitions the
item to `for-martin` and ends automated decision attempts. The original
verdict and goal remain available for Martin to act on.

Preparation names the sort; the decision verifies the claim,
amends the goal with the verbs, records it and sets it ready with
`mc goal ready`. An amendment that would change a text Martin holds is a brief
for Martin. A second defect or stop on a goal whose text has not been amended
since the one before is briefed for Martin and the goal is not set ready again
(the bound on a report that does not hold coming back); so is a second one on
text the desk already amended. An item's label is the first
line of the `Martin` entry of its minute, so a defect is never shown under
another entry that shares the minute.

A build model's decline is not a defect or an unamended stop.
`no progress: every build model declined` enters the decision pass as a
mechanical stop, not a brief. The pass can build the goal itself or hand it to
a model that has not declined the current text. It briefs the mechanical
stop only when every available model has declined.

A session ending without closing or briefing appends `{at, reason, state}` to
`decision_failures`, `state` being the state the item was in when the session
failed; an entry without `state` was written while prepared and counts as
`prepared`. The entry is appended under the runner lock, and the list is never
shortened. The limit is
two failures in the item's current state: after one, the item is eligible once
more, and a failure in another state starts that state's own count (an entry of a
state the pass no longer works in, such as a for-martin brief that was once overdue,
counts for that state only). After the second in the current state,
the runner writes a Swedish failure brief with every reason and session log
path, sets `for-martin`, sort `mechanical`, `reversible: false`, `due_at: null`,
and keeps the goal waiting on Martin. Such an item is the runner's stop, not a
proposal: the opening lists it only as stuck, under *Not ready*. A session
[cut short by its provider](mc-run.md#the-session) — it settled no item and
changed neither the goal's LOG.md nor its GOAL.json, and ended on quota, on an
interruption (`offline`, `login`, `server`, `credits`, `key`) or
[refused by the host](mc-run.md#launch-settings) — writes no failure or goal
entry and spends no attempt: the item is eligible for another pick.
Admission refusals also spend no attempt. The runner's existing mechanical `Martin` settings are unchanged; the
pass handles what they leave rather than moving their ownership into the runner.

## Signals pass

`mc martin signals --weekly` and `mc martin signals --critical <date>` are
the bounded reading and planning entrance over the eye's categorised
[signals files](mc-helper.md#daily-signals). The third signals pass kind,
[`mc radar`](mc-radar.md), monitors external providers, platforms and law in the
same `signals.json` / `signals.claim` / desk-ceiling structure with `WebSearch`
and `WebFetch` only. The runner calls the same pass
as the terminal commands. The terminal runs it locally, not through the
interactive server entrance. No `mc me`, user content, usage analytics or
one-model-turn-per-file reading is involved (Martin, 2026-12-19).

**Admission.** The weekly start is due on Monday after 06:00 UTC, or the
first later chore pass in the same ISO week, after the day's collect.
A critical pass is due the same day today's memoro signals file carries an
eligible `critical` mark, with priority over a due weekly start. It does not
spend the week's start. No more than one admitted critical start per UTC
day. A key admitted to a critical pass in the previous seven days (fewer
than seven elapsed UTC dates) is quiet: a condition cannot start another
pass, whether still failing or failing again; a count (fingerprint or 5xx
analytics) can only start another if its `increase` is at least twice the
last admitted increase. Quiet recurrences belong to the weekly reading.
After seven elapsed dates the old start is no longer a restriction.
A manual weekly run does not wait for Monday's hour; a manual critical run
uses the requested UTC date's file and the same quiet and once-a-day rule.
Both share the desk ceiling, model admission and durable start records.

The `martin` role runs with `MC_HEADLESS=1` and `MC_MARTIN_PASS=signals`,
on the `decision` list via the reader walk, in `~/mc/martin/signals/`, with
a sixty-minute limit. It is not given the interactive desk's authority.
`~/mc/runner/signals.claim` serialises runner and terminal passes and repair
delivery. The assignment is a file under `~/mc/runner/log/signals/` so the
waiting proposal list is not limited by the size of one process argument.
It names both repositories' files for the seven-day window ending at the
pass date, catalogue metadata in that window, previous accounts, unfinished
goals, open programmes and waiting proposals. Critical passes read today's
admitted keys first and plan/account only those; the rest is ground.

**The evaluation after a deploy** reaches the pass as two kinds of condition
key, `memoro/condition/evaluation:world:<case>` and
`memoro/condition/evaluation-not-run`
([mc-helper.md](mc-helper.md#the-delta-and-why-the-digest-is-its-own-state)).
Neither is ever critical, so the weekly pass is the one that reads them.

**What the pass may do.** Plan uncovered signals in area proposals, not in
an order (Martin, 2026-12-19):

- An established fault in existing functionality gets a proposal naming
  the keys, with `Repair: taken by the signals pass of <date>` on its own
  line and disposition `repair` in the account. The runner, not this
  session, delivers it through the [repair entrance](mc-plan.md#repair-drafts).
- New functionality, a changed design or an analytics trend gets an
  ordinary area proposal waiting for Martin. A held text is proposed with
  `mc martin propose` in the usual brief form.
- A key covered by existing work or an earlier account gets no proposal;
  the account says why. Weekly accounts read critical accounts first and
  record already-accounted keys in the window without planning them again.

Each new proposal carries one `Signal keys: <JSON array of strings>` line,
using the exact `repo/kind/key` identifiers from the assignment. A key may
be filed at most once in an ISO week; the assignment excludes keys from
that week's previously measured proposals, even from failed or interrupted
passes. The session does not edit existing proposals. Its only writes are
new area proposals, its own account and `mc martin propose` for held texts.
The command allow-list (`signals-authority.js`, before dispatch) admits
`goal list|show|areas`, `programs list|show`, `proposals [--json]`, `decisions`,
the read-only Martin routes `get`, `brief`, `items`, `item <id>`, `horizons`,
`lessons`, `ceiling`, `propose`, and the session hooks. It skips desk sync
when reading the brief. Other commands, including goal or programme writes,
`publish`, `repair`, `ask`, and Martin item/horizon/lesson/ceiling mutations,
exit 2: `mc: <verb> is the interactive desk's — the signals pass leaves it for Martin`.
It changes no code, opens no worktree, writes no draft order and starts no
other session. Other unattended interactive Martin launches remain refused.

**Accounts and recovery.** `~/mc/martin/signals/<date>-weekly.md` or
`<date>-critical.md` accounts for each distinct offered key: a line
`- <repo/kind/key> — <disposition and reason>`, naming any filed proposal
and its repair/proposal disposition. With no keys it records that fact.
The runner records the start before spawning in `~/mc/runner/signals.json`,
under `weekly.<ISO week>` or `critical.<date>`. On ending, it records the
number of accounted keys, success only for a complete account, and the
proposals filed (measured before/after, independent of the account). Every
ended run has a `runs.tsv` row of kind `signals`. A crash spends the start;
runner recovery measures an unfinished start too. A quota ending or billing
refusal moves the record to `interrupted`, preserving filed keys but giving
back the start for retry. A failed weekly start, or a spent critical start
without a complete account not yet caught up by a successful weekly pass,
widen the next weekly reading to fourteen days. A successful weekly
account consumes its snapshot of pending critical failures; another
critical success or a failed/quota weekly attempt does not. A critical
start held by the ceiling does not spend the date; its date, keys and
reason are recorded and included in the next successful weekly account.

**Repair delivery.** The durable repair intent is the proposal's matching
`Repair:` line and nonempty `Signal keys:` list, even if the session never
finished its account. The runner records every mark and delivers it after a non-quota ending
or at a subsequent chore pass, using the existing draft/review/release entrance with `--proposal <path>`, or
`--resume <programme>` when it has a draft to resume. Each attempt is
recorded before the call. A mark with no final outcome is retried in later
chore passes, at most three attempts, then recorded `failed`. Terminal
outcomes are `released`, `insufficient evidence` (proposal retained),
`possible duplicate`, `at Martin`, `already ordered`, `already fixed`,
`previously declined`. The repair entrance's source ownership makes
repeated delivery safe. The daily desk ceiling admits each delivery as
well as each pass; a pending mark waits if held. Repair model rows are
kind `repair`, named `signals-repair:<proposal file>`. Ordinary curation
must leave `Repair:` proposals untouched.

**Opening.** Ended passes are shown without a follow-up arranged by Martin.
Examples:

- `Signals: weekly pass 2026-12-21 — 14 signals read, 2 repairs released, 3 proposals filed (~/mc/martin/signals/2026-12-21-weekly.md)`
- `Signals: critical pass 2026-12-20 — 2 critical signals, 1 repair released (~/mc/martin/signals/2026-12-20-critical.md)`
- `Signals: weekly pass 2026-12-21 failed — ended without an account`

Weekly proposal counts include repair proposals; critical proposal counts
name ordinary proposals when any were filed. Failed repair marks add their
count. A running start does not appear as a failed pass. The interval uses
`updated_at` for subsequent repair outcomes, otherwise `ended_at`. The
snapshot, `brief --since` Signals section and `brief --json` read the same
pass records. No push alert or dashboard is added.

## Lessons and the learning pass

A lesson is evidence of a missing or wrong rule, not a build order. Learning
updates verified facts in permanent areas; repair of functionality is
separate (Martin, 2026-11-18, [system decisions](areas/system.md#decisions)).
mc never deletes a lesson.

**Store.** A lesson is `~/mc/martin/lessons/<date>-<slug>.md` (`desk-lessons.js`):
a header, then exactly three parts, `## What happened`, `## The rule` and
`## Where the change belongs`. Header fields: `kind` (`not-martins`,
`wrong-question`, `answer-differs`, `overturned`, `review-finding`, `unsettled`,
`repeat`), `item` (a desk item id or `<programme>/<goal>`), `programme`, `state`
(`open`, `in-goal`, `landed`, `dismissed`), `goal` (the goal that carries it, or
null), `pr` (the pull request that landed it, as `repo#n`, or null), `place`
(the file the change belongs in; its place is `code` under `src/`, `prompt`
under `canon/`, `standard` under `docs/technical/`), `at`, `by`, `carried_at`,
`landed_at`, `dismissed_at`, `reason` and `repeat_of` (the pull request of an
earlier landed lesson of the same kind and place, computed on `add`, and on
`carry` when it sets the place of a lesson that has no `repeat_of`; the lesson's
first part then says that change did not work, once).

**Verbs.** `mc martin lesson add --kind <kind> [--item] [--programme] [--place]
--file <path|->` writes an open lesson; `lessons [--state] [--json]` lists them
(`<name> · <kind> · <state> · <goal or "no goal"> [· <pr>] · <n> days`); `lesson carry <name>
--goal <programme>/<goal>` moves an open lesson to `in-goal` and needs a live
goal; `lesson dismiss <name> --reason "…"` moves an open lesson to `dismissed`
and needs a reason from every role; `lesson brief <name> --text '<the text>' --file <path|->` is for
a lesson that contradicts a dated decision of Martin's: it writes an item of
kind `lesson`, sort `text`, with the brief in the form above (exactly the three
Swedish parts; a brief not in it is refused with exit 2 and the lesson left open),
and uses the original dismissal field to link it. Writers: a person and the
roles `martin` and `decision` for these verbs; `review-session:goal` for
`add` only. Other roles are refused with exit 2 and nothing is written.

**Legacy goal links.** Each chores round the runner reads every
goal (the archive included); an `in-goal` lesson whose goal is `done` becomes
`landed` with the goal's last registered pull request and the time, and one
whose goal was `dropped` becomes `open` again with no goal. A goal that cannot
be found leaves its lessons where they are.

**Where they arise.** (1) `not-martins` and `wrong-question`: the interactive
desk records them when Martin says so; the decision pass records the same for an
item it finds should never have reached him. (2) `answer-differs`: written by
`close --by martin --chose <key>` when `recommend` and `chose` differ, before
the item closes, naming the item and both options' text from `brief.md`; a close
that matches leaves none, as does `--no-option`, and a lesson that cannot be
written leaves the item open. (3) `overturned`: the interactive desk, when Martin overturns something
decided without him or a rule the learning pass landed. (4) `review-finding`:
the review session, for a session's technical decision it finds wrong.
(5) `unsettled`: the runner, when the decision pass has failed on an item twice
and gives it to Martin (`decision_failures`); one per item. (6) `repeat` is read
from existing records.

**Area learning.** A person runs `mc learning` or the runner starts a scheduled
turn. Both use the [reader walk](mc-run.md#the-build-list-and-capacity-ruling-59)
on the `decision` list. When no lesson is eligible, the terminal command prints
`mc: no area information to update` and exits successfully without launching
the role. Both launch paths use `canon/roles/learning.md` with
`MC_ROLE=learning` and `MC_HEADLESS=1`. This role makes no programme or goal and does not repeat the
manager's curation. It reads evidence and decisions and records dispositions:
`mc learning record <name> --accurate <source>`, `--missing <reason>`,
`--proposal <path>`, or `--held <id>`. The last two require an existing area
proposal or desk text item; use the existing text brief to propose changing
held wording. Reuse the previously linked proposal or item when applicable.

For a correction, `mc learning area <repo>/<area>` opens a worktree on a fresh
branch from origin/main with the manager's worktree setup. From that checkout,
`mc learning publish <repo>/<area> --lesson <name> --source <reference>`
accepts a committed, factual edit to that one declared area page. Pass another
`--lesson` to link another lesson addressed by the same correction. The
manager's publication guard is narrowed for this role: it refuses changes to
other files, Aim, Decisions and dated decisions. To keep the held sections
visible, it also preserves the blocks containing headings, possible fences,
raw HTML or reference definitions, in their original order. A top-level
indented code block is pinned too: four columns, including tab stops, start
code at a block boundary, not in the middle of prose or at a list item's
content indentation. A marker-only item can take its first content on the
next properly indented line. A blank before that content ends the empty item,
so a later top-level indented code block is not a list continuation. For this
block decision, only an empty line or one containing just ASCII spaces and
tabs is blank; a nonbreaking space is content. A blank closes the paragraph
but can leave a nonempty item open. A paragraph can start on the marker line,
on a properly indented following line, or after a blank in a nonempty item.
This applies at every list depth: a child marker opens an item, not a paragraph.
Under-indented text stays in the list only as a continuation of an open
paragraph in the active item, not of a heading, code or another non-paragraph
block. Otherwise the line is classified outside any item whose content
indentation it does not meet. For paragraph continuation the guard uses actual
[HTML block boundaries](https://spec.commonmark.org/0.31.2/#html-blocks),
not the broader raw-block pinning check. An HTML block consumes its body and
any closing delimiter without opening a paragraph. It ends at its delimiter,
before a terminating blank, when its containing item closes, or at end of
input. In addition to the ordered conservative blocks, the guard preserves
each recognized HTML block's full source span in order, including interior
blank lines and whitespace and any consumed delimiter line.
A complete tag that only starts a type 7 block cannot interrupt a paragraph;
an inline autolink does not by itself end or prevent a paragraph. Both the
guard and the comparison with current main read area page blobs without trimming.
If the page changed on main, even only at its edges, the command requires a
new check against current main.
It gates the commit, publishes without force and hands the immutable PR
branch to the ordinary merger. It says published for the handoff and on main only after a merge into
main is observed. Bare `mc publish` and mutations through the old lesson and
goal verbs are refused to this role. No reserved act is granted.

Both entrances retire their own area worktrees when the turn ends, before
releasing its reservation. A checkout under
`runner/work/learning/<run-id>-<area>/<repo>` must still be registered on its
assigned branch, clean (including untracked and ignored files), and have
complete cwd evidence that no process stands in it. Its head must be reachable
from `origin/main` or its published tracking branch. Immediately before
removal, the [recursive open-file check](mc-tidy.md#recursive-open-file-evidence)
must return a clear scan, ruling out open files even by processes
standing elsewhere.
Removal is through Git without force, then the local branch is retired;
the remote branch is not changed. Uncertain, occupied, dirty or unpushed
checkouts are kept and reported with their paths. Older or interrupted runs'
checkouts are not adopted by a later turn.

**Disposition records.** Each processed lesson has a versioned JSON sidecar
at `lessons/.learning/<name>.json`; its Markdown, legacy state and goal links
stay intact. The sidecar holds a digest of the lesson's evidence fields and
the referenced desk item's evidence (including its brief and preparation).
Whitespace alone and repository movement are not evidence changes. The
snapshot offered to the session must match at the write. The record keeps
the disposition, supporting reference, time and any linked proposal or held
item. A publication records its area, source, branch, head and attempt, then
its PR and observed state. Ordinary chores reconcile outstanding PRs; a
closed unmerged PR is failed and not landed. A further attempt on the same
evidence has one scheduled retry; after that failure it says
`retry pending; run mc learning`. A manual turn bypasses the cadence and may
try again, but uses the same desk budget and claim. Material evidence changes
make the lesson actionable again under the normal trigger. Unchanged missing
evidence remains open but does not wake a session
([runner cadence](mc-run.md#what-runs-beside-it)). Old dismissal-based text links read
as held and acquire an evidence baseline at reconciliation; an older mc ignores
the sidecars and still reads the original Markdown.

**Figures.** The terminal `What the system changed` shows the legacy goal
landings since the last opening and an area-learning account: landed corrections,
pending and failed publications, already accurate facts, linked repairs, and
held decisions. `mc martin lessons` exposes the same projected state and the
disposition; MAINTENANCE uses that projection for open, in-goal, late and
landed this week. Only undisposed and insufficient evidence is open; only
open evidence older than fourteen days is late. Legacy live goal links remain
in-goal, and an area correction counts as landed only once its merge is
observed. Dismissal-based text links count as held, not as dismissals.
The desk retains the oldest ages and the dismissal reasons, then shows four
weeks, oldest first, each week `(now − 7(w+1) days, now − 7w days]` and each
with five numbers: items opened (`opened_at` in the week); the share of them
that reached Martin (state `for-martin`, or closed by `martin`, or in an older store `default`); of
those, the share with a `not-martins` or `wrong-question` lesson naming the item;
the `overturned` lessons recorded in the week; and the lessons recorded in the
week that repeat a lesson of the same kind and place that had already landed
(the change did not work). A share with no denominator is `-`.
