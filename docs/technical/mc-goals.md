# mc goals

**Status:** current · 2026-11-07 · derived from `src/mc/goals.js`,
`src/mc/criteria.js`, `src/mc/goal-convert.js`, `src/mc/project-convert.js`, `src/mc/commands/goal.js` (`refusedMove`,
`queueGoal`), `src/mc/run.js` (`goalPass`, `runGoal`, `goalWork`,
`reviewRoute`, `afterReview`, `afterMend`, `goalWithoutWord`, `convertAfter`),
`src/mc/goal-archive.js`, `src/mc/merger.js` (`landJob`, `tellGoal`),
`src/mc/review-verdict.js` (`checkVerdict`, `trippedAreas`),
`src/mc/hooks.js` (`reviewStopDecision`), `canon/roles/build-session.md`
(its `goal` part), `canon/roles/review-session.md` (its `goal` part),
`canon/roles/desk-round.md`, `canon/roles/mend-session.md`
and `canon/verbs/goal.md`

A goal is mc's one unit of work, two files and a worktree: `GOAL.json`, the brief as
data, and `LOG.md`. It has no steps, no register and no owner. A build session
does the work, records each criterion it has checked as met, and publishes its
pull request; a review session on another model runs the checks and decides;
OK queues it for the merger, not OK sends it to the desk, where one session with the
desk's authority over the goal and its order repairs it and sends it to review again; the goal is `done` when it lands, and it
lands only with every criterion met. A runner-cut i18n goal with verified text
checks and nothing to publish can instead finish directly from build
([Verified completion without changes](mc-run.md#verified-completion-without-changes));
there is no change for a review to judge. Only a merge failure (conflict, failed candidate check or moved judged head) starts mend. Legacy blocked work outside merge is reconciled to Martin without a diagnostic session (Martin, 2026-11-08). `mc plan` is gone (Martin, 2026-11-21); the runner starts no session on a draft, and it cuts a ready order by code, one goal in build per part, built as the part is written (*A goal that is a part*).

A goal has two fields where it had one status (Martin, 2026-11-03: *"Status
måste innehålla även processen så att den inte går tillbaka."* *"Det kan
aldrig gå bakåt i ordningen."*): its **stage**, where in the process it is,
which only moves forward, and its **status**, whether that stage can run now.
A goal passes each stage once but for one move: a review that finds it not OK
moves it from review to `desk`. The desk's round (*The desk's round*) repairs it, corrects its
order where that is what is wrong, and returns it to review. A failed review after that round
holds delivery for Martin's decision. Nothing goes back to build (Martin, 2026-12-26: *"Förslagsvis så går det direkt till
desken/martin efter review. En runda där. Därefter en review. Därefter stopp. Ingenting går tillbaka till build."*).
A build that finds the goal or its order wrong reports it with `mc goal defect`, which sends the goal to the desk too.
Mend is reserved for merge failures; pre-merge acceptance obstacles stay with build/review, while legacy blocked records are reconciled to Martin without launching.

```
stage:  draft → build → review → merge → done     (and dropped, from any)
                          ↕
                         desk                     one round after a review's rejection
        `finish` is a name kept for records written before 2026-11-15; no goal moves into it
status: ready | blocked | Martin

draft    ── its writer completes its brief ──────────────────▶ build
build    ── build session: done with the task ────────────────▶ review
build    ── runner: verified i18n with nothing to publish ───▶ done
build    ── legacy blocked state ──────────────────────────────▶ build · Martin
build    ── three sessions without a word (runner) ───────────▶ build · Martin
build    ── three sessions without progress (runner) ──────────▶ build · Martin
build    ── every candidate for this build declined (runner) ──▶ build · Martin (automatic decision)
build    ── mc goal defect (build session) ───────────────────▶ desk
desk     ── the desk's round: repaired, order corrected ──────▶ review
desk     ── mc goal defect (the round): only Martin settles it ▶ desk · Martin (person)
desk     ── silent, no progress, declined (runner), as build ─▶ desk · Martin
review   ── review: OK, mc goal stage merge (queues its head) ▶ merge
review   ── first NOT OK, mc goal stage desk ─────────────────▶ desk (one round)
review   ── NOT OK after a round, mc goal stage desk ─────────▶ review · Martin (person)
review   ── no open pull request (runner, first time) ─────────▶ desk
review   ── no open pull request after a round (runner) ───────▶ review · Martin
review, merge ── the released part changed (runner) ───────────▶ build (a new text, built anew; a repair order only)
build, review ── interactive Martin's done, nothing to land ──▶ done
finish   ── an old record, in finish · ready (runner) ─────────▶ desk
build    ── rejected before 2026-12-26 (runner) ───────────────▶ desk
review   ── review cut short (runner) ────────────────────────▶ review · ready, not counted
review   ── counted review ended without a stage move ─────────▶ review · ready, reviewed again
review   ── second counted review without a stage move ────────▶ review · Martin
merge    ── merger landed ────────────────────────────────────▶ done
merge    ── first/second failed merge ────────────────────────▶ merge · blocked
merge    ── mend repairs, gates and returns ready ────────────▶ merge · ready
merge    ── every pull request closed, ready (runner) ────────▶ merge · Martin
merge    ── third failed merge ──────────────────────────────▶ merge · Martin
any pre-merge blocked ── legacy migration, no session ─────────▶ the same stage · Martin
any      ── Martin waits for the desk; ready keeps the stage
any      ── person, interactive Martin or decision may move backward ───▶ an earlier stage
```

## Layout

### Integrating main into a goal

A goal keeps one branch, one worktree per repository and its existing pull
request through delivery. Main advancing is not, by itself, a reason to
synchronize it. Integration is ordinary delivery work when it resolves a
concrete publication or merger conflict, brings in a named already-landed
prerequisite, or resolves a demonstrated acceptance obstacle caused by an
upstream change. A textual merge conflict is not required for a dependency
or acceptance integration. For a runner-cut i18n goal's no-change handoff,
verification at fetched main is itself required: the runner fast-forwards
the existing clean goal branches only when they have no commits to land and
no open goal PR, and refreshes the affected checks before completion
([mc-run.md](mc-run.md#verified-completion-without-changes)). This is not a
general synchronization rule for goals with changes to publish.

The owning build or mend session, or the interactive session taking
over the goal, establishes the need from code, gate evidence and landed
commits. Before merging, record the obstacle, prerequisite commits and fixed
main revision in LOG.md. Merge that revision into the existing worktree,
preserving history and both intents; do not rebase, force-push or create
another checkout. Reconcile generated artefacts against the intended contract,
not by accepting every newly measured value. A review session does not edit
or integrate; main having moved is no fault of the goal.

Integration does not expand the goal's authored scope or protection commission.
Consume shared repairs from their owning delivery; do not repair shared
components in passing. Measure authored scope against the recorded merge base
of the judged HEAD and frozen acceptance base, so integrated upstream work
is not attributed to the goal. An incorrect shared base-relative check still
belongs to its owner; integration does not certify that check as repaired.

After integration, run the affected criterion checks and complete final-tree
whole-selection acceptance under the publication procedure before publication
and the normal review handoff. Record the judged head, frozen base, logs and ran/reused provenance.
The merger measures the combined candidate and reuses the session’s evidence;
the session’s acceptance remains required because it is what the merger reuses.
This procedure authorizes no test waiver, budget change, product-scope change,
admin override or deployment. What reaches Martin is what
[canon/tasks/asking-martin.md](../../canon/tasks/asking-martin.md) names; the need
for ordinary integration alone does not.

```
~/mc/programs/<programme>/goals/<goal>/GOAL.json  the brief, its criteria, its stage and status
~/mc/programs/<programme>/goals/<goal>/REVIEW.md  the latest review's verdict, in the fixed form; REVIEW-<round>.md is each round's copy
~/mc/programs/<programme>/goals/<goal>/LOG.md     one entry per session, newest last
~/mc/programs/<programme>/goals/<goal>/.i18n-completion.json  the runner-cut i18n goal's retained no-change handoff evidence, not a second goal state
~/mc/programs/<programme>/goals/<goal>/<repo>/    a worktree on goal/<goal>, from origin/main
~/mc/programs/<programme>/goals/.archive/<goal>/  an archived goal (mc goal archive, or the runner at its next pass once the goal is done or dropped and safe), its worktrees gone; `mc goal show` does not read it
~/mc/programs/<programme>/goals/goal_log.md       one row per archived goal
```

One worktree per repository the goal names, made at the goal's first use: the
runner makes it before the first session on the goal (build, review
or mend), and `mc goal new` makes none. `mc tidy` releases a checkout no
session can use; its branch stays, and the next use re-adds it on that branch.
Anyone may work in one: a person, the desk, or the
runner's sessions on the goal. `<programme>` must be a directory under
`~/mc/programs/`; `<programme>` and `<goal>` are lower-case letters, digits and
hyphens. mc keeps nothing else for a goal.

## GOAL.json

One JSON object, written only by the `mc goal` verbs (*The verbs*) and checked
by `validateGoal` (`goals.js`) at every write: an invalid GOAL.json is never
written, and a write that would make one is refused with the field named.

```json
{
  "schema": "mc-goal",
  "version": 1,
  "stage": "build",
  "status": "ready",
  "phase": 2,
  "repos": ["memoro-cli", "memoro"],
  "created": "2026-11-01T20:00:00Z",
  "prs": ["memoro#14761", "memoro-cli#1238"],
  "title": "Title",
  "goal": ["A paragraph.", "Another."],
  "contract": ["What may not change without Martin."],
  "out_of_scope": ["What this goal does not do."],
  "success_criteria": [{ "criterion": "What must be true", "check": "How it is checked", "met": false }],
  "documents": [{ "label": "What the reader is sent to", "path": "docs/technical/mc-goals.md" }]
}
```

- `stage` — `draft`, `build`, `review`, `merge`, `done` or
  `dropped` (`finish` is still read, as the name of a stage old records were in, and no move goes into it) (*Stages*). A goal always starts in `draft`: `mc goal new
  --stage build` is refused (*Completeness gate*). `draft` was written `plan` until 2026-11-07 (Martin: the
  stage names the goal's state; plan is the session that writes drafts): a
  GOAL.json or a LOG.md heading saying `plan` reads as `draft` (`readStage`),
  `mc goal convert` and the runner's `convertAfter` rewrite the GOAL.json once
  with an entry `stage draft, from plan (the stage was renamed 2026-11-07)`,
  and LOG.md history stays as written. `merging` reads as `merge` the same way.
- `status` — `ready`, `blocked` (legacy pre-merge values are reconciled directly to Martin; merge failures alone wake mend), or `Martin` (waiting for Martin). An unknown stage or status is refused with
  its field named. A GOAL.json from before stages has one `status` (`open`,
  `review`, `blocked`, …) and no `stage`; it does not parse, and says `mc
  goal convert` gives it one (*Converting a status into a stage*).
- `phase` — a whole number from 1 (*Phases*). A GOAL.json without one is in
  phase 1; `renderGoal` always writes it.
- `repos` — repository names in order. The first is where a session starts,
  and the lane that serves it takes the goal.
- A goal has no `class` (Martin, 2026-11-21): its build sessions run on the model catalog's `build` list; review, repair and mend run on their own catalog lists (`docs/technical/mc-run.md`, *The build list and capacity*). A GOAL.json written with a `class` still reads; the key is ignored and not written back.
- `created` — an ISO instant written by `mc goal new`, or null.
- `prs` — the pull requests that carry the goal's work, as `<repo>#<n>`.
  `mc publish` writes the one it opens or updates (*Done when its work has
  landed*), and `mc goal pr` names others.
- `goal`, `contract`, `out_of_scope` — arrays of paragraphs.
- `success_criteria` — `[{ criterion, check, met }]` (`validateCriteria` in
  `src/mc/criteria.js`): every criterion a `check`, `met` true or false, no other key, and at
  least one criterion. `mc goal new`'s skeleton has none yet, and parses as a
  draft: the runner starts no session on a goal in `build` with no criterion,
  and it cannot go to review.
- `documents` — `[{ label, path }]` (`validateDocuments`). A document whose path
  is its programme's `README.md` and whose label carries explicit `Part <n>`
  references (`Part 1`, `Parts 1 and 2`, `Part 1; Part 2`; no range) names those
  parts of the programme document: the cut of a ready order reads them from
  parsed live and archived goals of every stage, but a `dropped` goal whose
  drop falls in or before the minute the order was last set ready (the
  record's `ready_at`) no longer counts (`countedGoals`; *The cut of a ready
  order* in [mc-run.md](mc-run.md#the-cut-of-a-ready-order)). A path that
  resolves to another file counts for nothing. On a machine whose state was
  restored from a backup, an absolute path under the home the records came from
  is read under this machine's home, and the file keeps the recorded path
  ([mc-backup.md](mc-backup.md#recorded-paths-after-a-move)). The goal file has no other form
  for it.
- `part` — version 2 only, and only on a goal that is a part of its
  programme's order: the part's number, a whole number from 1, written after
  `phase` (*A goal that is a part*). A goal without the key behaves as it
  always did.
- `documentation` — version 2 only, `true`, and only on the last goal the cut
  of an order makes, the one that writes `docs/technical/`; it carries no
  `part` and is written where `part` would be. Any other value is a problem.
- `i18n` — version 2 only, `true`, and only on the goal the cut adds to
  translate an order's texts ([mc-run.md](mc-run.md#the-i18n-goal)); it carries
  no `part` and is written where `part` would be. Any other value is a problem.

**Version 2.** A GOAL.json of `"version": 2` is what `mc goal new` writes;
version 1 is what `mc goal new --structure 1` and the converters write, and what
a file without a `version` is. Nothing that exists changes version, and version 1
is read, written and shown exactly as above. Version 2 has the same header
(`stage` to `prs`, `title`) and `success_criteria` and `documents`, and replaces
`goal` and `contract` with numbered parts, in the order `renderGoal` writes them:

```json
{
  "schema": "mc-goal", "version": 2, "stage": "build", "status": "ready", "phase": 1,
  "repos": ["memoro-cli"], "created": "2026-11-14T10:00:00Z", "prs": [], "title": "Title",
  "aim": ["Why the goal exists."],
  "outcome": ["What is true when it lands."],
  "problem": [{ "id": "B1", "text": "What is wrong.", "basis": "measured" }],
  "premises": [{ "id": "P1", "claim": "…", "source": "…", "basis": "read", "at": "4daf75f3" }],
  "decisions": [{ "id": "D1", "text": "…", "by": "Martin", "on": "2026-11-14" }],
  "change": [{ "id": "C1", "where": "src/mc/goals.js", "what": "…" }],
  "latitude": ["What the build chooses."],
  "preserve": [{ "id": "V1", "text": "…", "upheld_by": "criterion 1" }],
  "obligations": [{ "area": "memoro-cli/documentation", "stand": "touched", "text": "…", "standard": "memoro-cli/docs/technical/mc-goals.md#GOAL.json" }],
  "risks": [{ "id": "R1", "text": "…", "settled_by": "criterion 1" }],
  "success_criteria": [{ "criterion": "…", "check": "…", "evidence": "…", "met": false }],
  "protection": ["The test protection the goal commissions."],
  "out_of_scope": [{ "id": "X1", "text": "…", "owner": "…" }],
  "documents": [{ "label": "…", "path": "…" }],
  "ids": { "B": 1, "P": 1, "D": 1, "C": 1, "V": 1, "R": 1, "X": 1 }
}
```

- `aim`, `outcome`, `latitude`, `protection` — arrays of paragraphs, possibly
  empty. `mc goal new` writes them empty.
- `problem` (B), `premises` (P), `decisions` (D), `change` (C), `preserve` (V),
  `risks` (R), `out_of_scope` (X) — items. Each has an `id` (its part's letter
  and a number, shown `B1`, `C2`), a text (`claim` for a premise, `what` for a
  change) and the fields its part names (`goal-parts.js`, `ITEM_PARTS`); no
  other key. Every item part may be empty; validation requires no part to have
  content. `mc goal show` prints OUTCOME, CHANGE, OBLIGATIONS and CRITERIA as
  `none yet` when they are empty and leaves any other empty part out.
- `obligations` — one entry per rule area (`area`, `stand` `touched` or
  `untouched`, `text`, and an optional `standard`
  `<repo>/<path>#<section>`, on either stand). A second write for an area replaces the first.
  An area is written `<repo>/<id>` where the repository declares rule areas
  (*Rule areas*); validation of the file takes any non-blank word, and only
  `mc goal obligation set` checks it against the declarations.
- `success_criteria` — as in version 1, with an optional `evidence` (what the
  build logs for the criterion).
- `ids` — for each part letter, the highest number ever given. A new item takes
  `ids[letter] + 1` and removing an item never lowers it, so an id that was
  given is never given again, and a reader citing `D2` cites the same thing
  after any later edit.

`renderGoal` writes every part of either version; a write by any verb
(`addPr`, `setGoalState`, `updateGoal`, `phaseGoals`) keeps the parts it was
not asked to change. `mc goal convert` writes a version 2 goal in the legacy
stage `plan` as `draft` with every part. An old `mc` reads a version 2 file as
a problem (`version`) and starts nothing on it — it fails closed — so the
installed mc is updated before a version 2 goal is made.

An unknown key, a wrong schema or version, or a bad field is a problem named
by its field; an `after` (from before phases) is named with `mc goal convert`,
which gives the goal its phase (*Phases*). A GOAL.json that does not parse is listed by `mc goal list` with
its problems, and the runner never starts it.

**Seen, not only stored.** `mc goal show` renders a goal as text
(`renderGoalText`): the title, then GOAL, CONTRACT, OUT OF SCOPE and DOCUMENTS,
then `CRITERIA <met>/<all>` with each criterion numbered, ✓ or ✗, and its
check. A version 2 goal is shown in its part order — AIM, OUTCOME, PROBLEM,
PREMISES, DECISIONS, CHANGE, LATITUDE, PRESERVE, OBLIGATIONS, RISKS,
CRITERIA, PROTECTION, OUT OF SCOPE, DOCUMENTS — each item with its id; OUTCOME,
CHANGE, OBLIGATIONS and CRITERIA say `none yet` when empty and any other empty
part is left out. An item's fields are shown with the spelling of the flags that
write them (`upheld-by`, `settled-by`), as the log entries of `item set` and
`item remove` give them, not as the JSON keys (`upheld_by`, `settled_by`). That text is the brief the runner gives a goal's build and review
session, after the lines that say where the goal is (`goalPrompt`,
`goalReviewPrompt` in `run-plan.js`). `mc goal list` says
`criteria <met>/<all>`; the page draws no criteria, and `mc --json` carries them
as `criteria` (`{ met, all }`) on each goal row.

The list's Next cell and goal detail show the latest recorded build dispatch
outcome when available, including a repair build after rejection. A tool
start needs an announcement, a completed run of the matching kind with a
session identity, and the tool's own start event (including Antigravity's
native `init`); an announcement or exit alone is not a start. A credits
gateway's pre-spawn refusal is named only when its diagnostic can be
attributed to that dispatch; an unmatched announcement is shown as an unknown
start, not a refusal. These are historical evidence, not a change to eligibility.
A ready build with neither a dispatch announcement nor an active main-red wait
has no outcome summary: list falls back to the last log entry's Next (or `—`),
and show keeps its ordinary log and worktree detail without a BUILD OUTCOME
section. When a ready build does have a summary, it keeps the most recent
recorded Next in its current build stage even
after a runner bookkeeping entry, or says that no bounded continuation was
recorded. An unopened phase or missing criterion does not give a build an
assignment. While the runner's [main-red wait](#what-a-build-session-does)
is active, the summary names the repairs it waits for instead of reporting
eligibility, without dropping the attempt outcome or recorded Next. A recorded
build-to-review transition names independent review only for a ready review
in an open phase; a stopped review can still show the historical handoff.
A technical stop names its reason and the technical desk.
It reports branch or worktree facts only when read from the worktree, and
lists registered PRs separately; the goal detail keeps the existing log and
worktree entries. A goal hold takes precedence over this summary.

## LOG.md

Each session adds one entry, newest last:

```
## 2026-11-01T21:30Z · claude claude-haiku-5-5 · build · ready

Done: what the session did
Comment: what a reader should know
Next: what the next session should do
```

- The heading is `## <at> · <tool> [<model>] · <stage> · <status>[ · by <role>]`: `<at>` is UTC to the
  minute; `<tool>` is `MC_TOOL`, `person` or `runner`; `<model>` is `MC_MODEL`
  when set; `<stage> · <status>` is where the goal is after the entry. An entry
  written before stages has `· <status>` alone, and is read with no stage.
  `· by <role>` names the writer from `MC_ROLE` alone: `build`, `review`,
  `manager`, else the role's name before its `:`. `MC_TOOL=person` or an
  unset `MC_TOOL` does not suppress it; no role, or a word containing whitespace,
  writes none. This attribution does not change stage/person authorization.
  It is not the stage: a build
  session that moves a goal to `review` writes `· review · ready · by build`.
- The labels are `Done:`, `Comment:` and `Next:`, in English like the rest of
  the goal. A log written before 2026-11-03 has `Gjort:`, `Kommentar:` and
  `Nästa:`; the parser reads those as the same fields, so no log is rewritten.
  A label's text runs on until the next label or heading, so a field may take
  several paragraphs.
- An entry begins at a line of `## ` and a date (`## 2026-…T`). A `## ` line
  without one is a markdown heading in a session's text, such as a build's
  `## Criterion 1` section, and is read as part of the field it is in. A dated
  heading that does not match the form is skipped with its lines and counted
  as a malformed entry: the desk opens no item for a goal whose LOG.md has one,
  and names the file as a source issue.
- `mc goal new` writes the first entry: `draft · ready` (or `build · ready`), `Done: created`.
- A session count is every entry whose tool is neither `runner` nor `person`.
- The **last build entry** is the last entry a session wrote in `build`, or
  the one that moved the goal to `review` (`lastBuildEntry`); a review's own
  entry names `merge` or `build`. Its `<tool> <model>` is the model a
  review may not run on.
- A review's entry is one line, naming the stage and the files it wrote.
  The merger writes `Done: landed #<pr> as <sha>`, or `Done: merger answered
  red on #<pr>` (`moved` for a head past the judged one, `redMergeText`).

## Rule areas

A repository declares its areas in `.mc/areas.json` on `main`, so that an
obligation names an area both sides know. The declaration is read from the
repository's `origin/main` (or the revision `--at` names), as `.mc/ios.json` is,
because a goal is written before its worktree exists and the areas that bind a
goal are main's. There are two kinds. A **rule area** has questions and asks a
stand of each goal. A **source area** has no question: it names its page, asks no
stand of a goal and is never a tripped area. An area may name a `page`: the
repository-relative markdown page that states its aim, how one sees one is
closer, the decisions that hold and where its assets are.

```json
{
  "schema_version": 1,
  "areas": [
    {
      "id": "documentation",
      "name": "Documentation",
      "covers": "What a change must say in the repository's own words.",
      "standards": ["docs/technical/mc-goals.md"],
      "paths": ["docs/", "canon/"],
      "questions": [{ "when": "a behaviour changes", "ask": "Does docs/technical say what runs?" }],
      "page": "docs/technical/mc-goals.md"
    },
    {
      "id": "games",
      "name": "The games",
      "covers": "What the games are for and the decisions that hold for them.",
      "standards": [],
      "paths": ["src/games/"],
      "questions": [],
      "page": "docs/areas/games.md"
    },
    {
      "id": "users-meet",
      "name": "What users meet",
      "covers": "The interface, as a user sees it.",
      "standards": ["docs/technical/ui.md"],
      "paths": ["public/"],
      "questions": [{ "when": "a user can see the change", "ask": "Is it the intended result in each viewport?" }],
      "seen": true
    }
  ]
}
```

- The file is `schema_version` 1 and a non-empty `areas`; no other key.
- An area has `id` (lower-case letters, digits and hyphens, starting
  with a letter, unique in the file), `name`, `covers`, `standards` (an
  array of repository paths), `paths` (an array, possibly empty) and
  `questions` (an array of `{ "when", "ask" }`), and optionally `page`. A blank
  text, a missing field or an unknown key makes the file invalid.
- `page` is optional: a non-blank text, the repository-relative path of a
  markdown page; a present key that is blank or not a text makes the file
  invalid. Several areas may name one page. Whether the page exists is never
  asked when the declaration is read (a declaration is always readable): the move
  out of draft asks it (*Completeness gate*) and `mc goal areas` marks `(missing)`.
- An area with no question is a source area (`isSourceArea`, `areas.js`); one
  with at least one is a rule area. `questions` stays required and an array. An
  empty `questions` is valid only with a `page`, so a rule area does not become a
  source by an emptied list alone. A rule area's `standards` is non-empty; a
  source area's may be empty, its page listing its standards.
- `seen` is optional and has one value: `true`. It says that work on the area is
  judged as the user sees it. The key is absent or `true`; `false`, a text, a
  number or `null` makes the file invalid with `areas[<n>].seen` named, so there
  is one way to say it. It says nothing of viewports or targets (the goal's
  criteria and the repository's `.mc/shot.json` hold them), mc does not check that
  the repository has a `.mc/shot.json`, and on a source area, on which no goal
  takes a stand, it does nothing. What it brings is in *What a review session
  does* (the `seen <area>` line).
- An obligation's `area` is `<repo>/<id>`, `<repo>` being the repository that
  declares it (`memoro-cli/documentation`).
- A repository without the file declares no areas and behaves as it did.
  The file is absent when git says the path is not in the revision; any other
  git failure — a revision that does not exist, an unreadable repository — is
  an error, never "declares none".
- A goal that leaves draft needs a stand on every declared rule area (the parts
  check, *Completeness gate*) and none on a source area; no brief or goal text carries
  the declarations: `mc goal show` does not render them.
- An mc from before a declaration uses `page`, `seen` or a source area refuses the file,
  naming the key (`areas[0].seen is an unknown key`) or the field (`questions`),
  so `mc goal areas`, `obligation set` and the moves out of draft and review fail
  for that repository. `schema_version` stays 1; a declaration in the new forms is
  written to a main only after the mc that reads it runs.
- A stand a goal holds on an area that later became a source stays in the goal's
  text and is never rewritten: `obligation remove` takes it out; a `touched` one
  keeps its `obligation <area>` line in the verdict; an `untouched` one is no
  longer tripped; `mc goal areas <p>/<g>` shows it in the area's block and does
  not count it.
- `mc goal areas` may be run by plan, a person, the learning role and the
  `desk-prepare` role (which only reads: its other goal verbs are refused), and
  by a build, review or mend session.

**`mc goal areas`** prints each declared area as a block — `<repo>/<id>`, its
name, what it covers, its page when it has one (`(missing)` after a page that is
not in the revision), standards (`none` when empty; `(missing)` after one that is
not in the revision), paths and questions; an area that declares `seen` has a line `  seen: …` saying it is judged as the user sees it
and no other block has one. A source area's block says it is a
source area that asks no stand, and has no `questions:` heading. For a repository that declares none it prints
one line saying so (exit 0); an unknown repository name exits 2. For a goal it
prints the blocks of every goal repository that declares areas, each with the
goal's stand for it (`stand: touched — <text> [<standard>]`, or `no stand`),
then the obligations whose area no repository declares, and ends
`<n> of <m> areas have a stand`, counting rule areas alone: a source area shows
neither `no stand` nor a proposed stand, and a stand the goal holds on one is
shown and not counted. A version 1 goal exits 2; a goal that cannot be
read, a repository that is not known and a declaration that cannot be read or
is invalid exit 1.

**`mc goal obligation set`** takes, for a goal whose repositories declare any
rule area, only a declared rule area `<repo>/<id>`: any other word is refused
(exit 2, nothing written) with the declared rule areas listed. A source area's id
is refused (exit 2, nothing written), saying it is a source area that asks no
stand and naming its page. A goal none of whose repositories declares a rule area
takes any other word, and `<repo>/…` is accepted for a goal repository that
declares none; a repository that declares source areas alone counts as declaring
none. A declaration that cannot be read or is invalid makes the
write fail (exit 1); the declaration is read once per write. When the goal's
repositories declare any area, a refusal lists each repository's areas, and
names one that declares none as `<repo>: declares none, any <repo>/… is taken`.
After a `set` the verb ends with `no stand yet: <areas>` for the declared rule
areas that have no obligation, or `every declared area has a stand` when none
lacks one; for a goal whose repositories declare no rule area it prints neither.

## The verbs

Twenty-one verbs: `stage` moves the stage; `blocked`, `ready`, `done` and
`drop` set one field each.

- **`defect [<p>/<g>] --part "…" --found "…" [--evidence "…"|--evidence-file <f>] [--next "…"|--next-file <f>]`** —
  the goal's own text is wrong (a criterion that cannot hold, a check that
  does not test it, a check a headless session cannot run because it passes
  through a reserved act or needs someone at a terminal, a premise the code
  contradicts, a part that goes against what Martin decided). From a build session it moves the goal to `desk · ready`
  (*The desk's round*); from that round, a person and the desk's roles it sets the status `Martin` and keeps the stage.
  Appends one entry with the comment `goal defect: <part> — <found>`, plus an
  `Evidence:` line when given (redacted like any log text). It asks nobody (no jev, no ledger) and offers no options: there is no
  choice, the text is wrong. A build session or the desk's round may report it
  only for its own goal and only in its own stage; a review writes it as its NOT OK line and is refused; a person and the desk roles
  may name any unfinished goal. A finished goal (`done`, `dropped`) is refused
  (exit 1); a mend or review session, and a build session or round on a goal in
  another stage, are refused (exit 2); a call without `--part` or `--found`,
  or with a blank one, exits 2, says how to call it again and writes nothing.
  The session ends with it: `goalSession` returns null for a `Martin` goal, so
  the runner starts nothing on it, and the desk opens one item whose label is
  the entry's first line (`deskItemQuestion` takes the `Martin` entry of
  its minute, so another entry in the same minute does not hide it).

- **`areas <repo> | <p>/<g> [--at <rev>]`** — shows areas, with each page, and a source area as a source that asks no stand (*Rule areas*).
  Given a repository mc knows it prints that repository's declaration at `<rev>`
  (`origin/main` by default); given a goal, the declarations of the goal's
  repositories and, for each area, the goal's obligation for it. `MC_GOAL`
  stands in for the argument. Plan, a person and the learning role may run it;
  so may a build, review or mend session, which only reads.

- **`new <p>/<g> --repo <r>[,<r>] --title "…" [--phase <n>] [--stage draft] [--structure 1|2]`** — makes a
  goal, refused unless its flags are valid and its names are new.
  A goal of its own programme that is live is `mc: <p>/<g> exists — <dir>`
  (exit 1). Any other name a goal has used is refused too, since its branch
  `goal/<g>` has been that goal's: the same set the cut reads (`usedGoalNames`;
  the live and archived goals of every programme and every goal of an archived
  programme, an archived name also without its `-YYYYMMDDTHHMM` suffix;
  [mc-run.md](mc-run.md#the-cut-of-a-ready-order)), with
  `mc: <g> is already a goal of <programme> (<where>) — its branch goal/<g> is
  taken; choose another name` (exit 1), where `<where>` is `live`, `archived`
  or `in an archived programme`.
  The learning role is refused every mutation (exit 2); it uses `mc learning` for dispositions.
  Before fetching or writing, a draft programme record refuses (exit 1):
  `mc: <programme> is draft — mc programs show <programme>`.
  Without a record, `MC_HEADLESS=1` refuses (exit 1): `mc: <programme> has no
  record — a goal here is made at the desk`; interactive recordless creation
  remains available. Ready programmes (an old `open` record reads ready), area repairs included, are admitted
  subject to the existing guards. It writes
  version 2 (numbered parts) unless given `--structure 1`, which writes version 1
  (goal and contract prose); it prints one hint for the version it wrote. It is in
  stage `draft` (its writer's to finish; see *Drafts*; `--stage build`
  exits 2 and creates nothing: write the goal in draft and move it with
  `mc goal stage` after its reading), and in phase `<n>`, 1 by default; a phase more than one past the programme's
  highest is refused (`phase 4 would leave a hole — mc's phases run to 2, so 3
  is the highest a goal may take`). Each
  repository is fetched first; then GOAL.json — a skeleton with the title and
  no criterion — LOG.md, and a worktree of each on
  `goal/<g>` from `origin/main` (or that branch as it stands, when it exists).
  **One branch, built to the end**: the goal stays on this branch. Main
  advancing alone requires no synchronization; necessary dependency,
  acceptance or conflict integration follows *Integrating main into a goal*.
- **`set <p>/<g> title|goal|contract|out-of-scope --text "…"`** — replaces that
  field. A prose field takes a paragraph per block between blank lines, and an
  empty text clears it; an empty title is refused. Build, review and
  mend sessions cannot rewrite the brief; plan, interactive Martin, decision and a person
  may.
- **`set <p>/<g> title|aim|outcome|latitude|protection --text "…"`** — the
  same for a version 2 goal. `goal`, `contract` and `out-of-scope` belong to
  version 1; each verb of a version only takes its own goals and refuses the
  other's (exit 2, nothing written).
- **`item add <p>/<g> problem|premise|decision|change|preserve|risk|out-of-scope --text "…" <flags>`** —
  appends an item to that part of a version 2 goal and prints its id. The part
  takes its own flags: problem `--basis measured|reported|inferred`; premise
  `--source`, `--basis read|measured|inferred`, `--at`; decision `--by`, `--on`;
  change `--where`; preserve `--upheld-by`; risk `--settled-by`; out-of-scope
  `--owner`. `--text` is a premise's claim and a change's what.
- **`item set <p>/<g> <id> [--text "…"] [<flags>]`** — changes what is given and
  keeps the rest, logging the item as it was and as it is. **`item remove
  <p>/<g> <id> --reason "…"`** takes it out, logging it and the reason; its id
  is not given again (`ids`).
- **`obligation set <p>/<g> <area> --stand touched|untouched --text "…" [--standard "<repo>/<path>#<section>"]`**
  and **`obligation remove <p>/<g> <area> --reason "…"`** — write or take out
  the goal's obligation for one rule area, logged. `set` checks the area
  against the goal's repositories' declarations (*Rule areas*); `remove` takes
  any area the goal holds. `set` refuses a source area (exit 2). After a `set` it
  names the declared rule areas that still have no obligation.
  The item and obligation verbs write the brief like `set`: a build, review
  or mend session is refused (exit 2, nothing written), and so is the
  learning role on any goal: it reads only. Plan,
  interactive Martin, decision and a person may. A version 1 goal is refused
  them.
- **`document add <p>/<g> --label "…" --path "…"`** — appends a document;
  build, review and mend sessions cannot change the brief.
- **`document remove <p>/<g> <n> --reason "…"`** — takes document entry `<n>`
  (1-based) out and moves the later ones up one number, printing
  `mc: <p>/<g> · document <n> removed (<label>)` and logging
  `document <n> removed — <label>: <path> (<reason>)`; stage and status stay.
  It is allowed as `criterion remove` is: a build, review or mend session is
  refused with `mc: a <role> session does not remove a document — the brief is
  written by Martin or a person`; interactive Martin, decision and a person
  may. Every refusal exits 2 and writes nothing: a missing or blank reason
  (`mc: document remove needs --reason "…" with text in it — why the entry is
  wrong`) and an `<n>` that is not an entry (`mc: <p>/<g> has no document <n>
  — mc goal show <p>/<g> lists them`). No verb changes an entry in place.
- **`criterion add <p>/<g> --criterion "…" --check "…" [--evidence "…"]`** — appends a criterion,
  not met. `--criterion` and `--check` are required: a criterion without a check is refused. `--evidence` is a version 2 goal's.
  Build, review and mend sessions cannot add acceptance criteria;
  plan, interactive Martin, decision and a person may.
- **`criterion met [<p>/<g>] <n> [--evidence "…" | --evidence-file <path|->]`** — records criterion `<n>` (1-based)
  as holding, after its check was run at the current head, with the evidence of that run
  (*Evidence and heads*). A number the goal has no criterion for is refused.
- **`criterion unmet [<p>/<g>] <n>`** — takes the mark back and drops the criterion's evidence record.
- **`evidence [<p>/<g>] <id> --text "…" | --file <path|->`** — records evidence for a preserve id or
  the area of a touched obligation (*Evidence and heads*). An unknown id is refused, listing the ids.
  Build, person, decision and interactive Martin may; review, mend, desk-prepare and
  learning are refused. It writes no LOG.md entry.
- **`criterion set [<p>/<g>] <n> [--criterion "…"] [--check "…"] [--evidence "…"]`** — rewrites
  the criterion's text, check or evidence (kept when not given) and leaves it unmet, logging the old and new
  text. A build, review or mend role is refused, from `MC_ROLE` alone.
- **`criterion remove [<p>/<g>] <n> --reason "…"`** — removes the criterion and
  renumbers those after it, logging its text, check, met state and reason. Its evidence record is dropped and
  the later records follow their criteria down one number.
  The same goal-session roles are refused; the only criterion cannot be removed.
  A criterion verb's refusal of its arguments exits 2 and writes nothing;
  a missing or unparsable GOAL.json remains exit 1.
- **`convert [<p>]`** — turns every goal of the programme (of every programme
  when none is named) still written as GOAL.md into GOAL.json (*Converting a
  GOAL.md*), then gives every goal still written with `after` its phase
  (*Converting after into phases*) and every goal written with one status its
  stage (*Converting a status into a stage*).
- **`from-project <p>/<project>`** — turns a live project into goals, once
  (*From a project*).
- **`phase [<p>/<g>] <n>`** — moves the goal to phase `<n>`, at most one past
  the highest of its programme's other goals, with an entry `Done: phase <n>`;
  then the programme's phases are renumbered (`renumberPhases`), so a phase
  the move left empty closes up and the line names each goal that moved. In a
  stated programme the goal takes the dependencies of the phase it arrives in,
  and a move that would leave with no goal a phase another phase waits for is
  refused (*Phases*, *Stated order*).
- **`log [<p>/<g>] [--done "…"] [--comment "…"] [--next "…"] [--stage <s>] [--status ready|blocked]`** —
  appends one entry; at least one field is needed. `--stage` and `--status`
  also set them. The goal is `MC_GOAL`'s when none is named. `--status Martin`
  is refused (exit 2, nothing written) with a return instruction pointing at
  `mc ask`: a question carries its options, and a goal waits on Martin only for a reserved act or a goal defect.
- **`stage [<p>/<g>] <stage> [--reason "…"]`** — moves the stage
  (`log --stage <stage> --comment <reason>`); a stage moved to is `ready`.
  `merge` records the review's decision (or a mend
  session's requeue) and queues every registered PR, without head or criteria checks. A queue failure preserves
  the decision for retry and runner recovery. Existing `merging` records and
  log entries are read as `merge`; new writes use `merge`.
- **`blocked|ready [<p>/<g>] [--reason "…"]`** — sets the status; the stage stays.
- **`hold [<p>/<g>] --reason "…"` · `release [<p>/<g>] [--reason "…"]`** — an interactive session's hold. `hold` writes `.hold.json` (`by`, `tool`, `at`, `reason`) in the goal's directory and a log entry; stage and status stay, so nothing is asked of Martin and no desk item opens. The runner starts no session on a held goal — delivery or decision — and when a session that was already running ends on a goal that is held, it sets no stage or status on the goal and writes no entry: the hold's owner decides the goal's state. A running session, the merger and landing are not stopped, but for one: interactive Martin's hold (`MC_ROLE=martin`) is the desk's takeover from the decision pass, and when the goal's live decision claim (`.decision.json`, *Unattended decision pass* in [mc-martin.md](mc-martin.md#unattended-decision-pass)) names a `session_pid` that is not the runner's own `pid`, it sends that session SIGTERM — never the runner — and its line and entry add `; the decision session (pid 4242) was stopped`. While that claim's runner `pid` is alive and the goal is not held, every `mc goal` verb under `MC_ROLE=martin` that writes to the goal (all but `show`, `list`, `areas` and `hold`; `new`, `archive` and `convert` are not refused) is refused with nothing written: `mc: <p>/<g>: a decision session (since 14:50) is working on this goal — wait for it, or take it over with mc goal hold <p>/<g> --reason "…"`. A dead claim refuses nothing. `release` removes the file and logs each worktree's state: changed files, commits past `origin/main`, last commit. Both are refused with `MC_HEADLESS=1`. A draft made by `mc goal new` without `MC_HEADLESS=1` is held from creation (`created: true` in the file); a stage move out of `draft` by a caller without `MC_HEADLESS=1`, or `release`, frees it. `blocked` is not a hold: outside merge the runner reconciles it to Martin.
- **`martin …`** — gone: `mc goal martin` exits 2 in every role and prints the
  `mc ask` call to make. A question goes through `mc ask` ([mc-jev.md](mc-jev.md)),
  which asks jev and then a reader inside the one call. A goal waits on Martin only
  for a reserved act (`mc ask --reserved <act>`) and for a goal defect (`mc goal
  defect`); who may set `Martin` (`refusedMove`) is unchanged, and so are the
  runner's own recovery settings of `Martin`.
- **`done [<p>/<g>] [--reason "…"] [--evidence "…"]`** — stage `done`, a person's act;
  the merger sets it when the pull request lands. Interactive Martin
  (`MC_ROLE=martin`, never under `MC_HEADLESS=1`) finishes with it, from any
  stage, a goal with nothing to land — work that was evidence or a release —
  under the truth rule (`deskDoneRefusal`); the entry says `by martin`. A goal
  with criteria needs every one met (`criterion met`, its check run and
  recorded): `mc: <p>/<g>: criterion 2 is not met — done needs every criterion
  met`. A goal cut from an order has no criteria of its own and needs
  `--evidence "<what was checked and where it is recorded>"`, written to
  LOG.md as `Done: evidence: <text>`: `mc: <p>/<g>: it was cut from an order
  and has no criteria — done needs --evidence "…"`. Only `done` takes
  `--evidence`, so interactive Martin's `stage <p>/<g> done` and `log <p>/<g>
  --stage done` on such a goal are refused with the verb that does:
  `mc: <p>/<g>: it was cut from an order and has no criteria — use mc goal
  done <p>/<g> --evidence "…"` (exit 2). A goal with neither is
  refused (`it has no criterion — done needs every criterion met`). A goal with
  an open pull request lands through the merger: each registered `prs` entry
  is read with `gh pr view` (open counts, merged and closed do not) and each
  repository with `gh pr list --state open --head goal/<g>`; one found is
  `mc: <p>/<g>: it has an open pull request (memoro#123) — the merger sets
  done when it lands`, and GitHub that cannot be read is `mc: <p>/<g>: its pull
  requests could not be read (<reason>) — nothing was changed` (exit 1). The
  decision pass and every session are refused `done`. The runner's verified
  no-change i18n completion is a separate internal stage transition, not
  authority to call this verb. It uses the same open-PR check (`openGoalPrs`,
  including unregistered branch PRs); an unread or malformed GitHub answer
  cannot establish that there are no open PRs.
- **`drop [<p>/<g>] --reason "…"`** — abandons delivery: stage `dropped`, never
  `done`; it holds no later phase back. The reason is required. Only a person, interactive Martin or decision
  drops a goal. After persisting the stage, the command closes
  open PRs owned only by this goal, removes their queued/red merge work, and
  archives immediately when the shared archive safety checks pass. PRs carried
  by another unfinished goal remain open and queued, with that ownership noted.
  GitHub uncertainty, close failure, a live runner session, dirty worktrees, live owners or unpushed
  commits retain the dropped goal and evidence for the next retry; no mend or
  build session starts.
- **`pr <p>/<g> <repo>#<n>…`** — the pull requests named carry the goal: each
  is added to `prs` once, with an entry `Done: carries <repo>#<n>`. For work
  published before `mc publish` wrote `prs`, or from where it could not tell
  the goal.
- **`archive <p>/<g>…`**, **`archive <p>`** (every done or dropped goal of the
  programme) or **`archive --all`** (every done or dropped goal of every
  programme; it takes no name, and a name beside it is exit 2 with nothing
  written) — a finished goal leaves `mc goal list` and the page. Every form
  names each refusal and exits 1 when there is one, and 0 with
  `mc: no done or dropped goal` when nothing is finished. The page's `c` key
  runs `archive --all`. Refused, by
  name and reason and with nothing touched, for a goal that is not `done` or
  `dropped`; for a goal a live session owns (a runner `current-*.json` that
  names it, with a live pid — the session's end resolves it); whose worktree has
  uncommitted changes; with an open pull request on `goal/<g>` or in `prs`;
  and, for a dropped one, whose branch has commits no remote holds. Otherwise
  each worktree is removed with `git worktree remove` and the local branch
  `goal/<g>` deleted, the directory moves to `goals/.archive/<g>/` (a
  dot-directory, so no reader lists it; `mc goal show` does not read a goal
  under `goals/.archive/<g>`, its files are read from that directory), and `goals/goal_log.md` gets a row:
  date, goal, status, pull requests, the last `Done:`. Then the programme's
  phases are renumbered (*Phases*): when the goal was the last of the lowest
  phase, every goal left moves one phase down, and the line names each; in a
  stated programme the record's dependencies move with their phases (*Stated
  order*). The runner does the same
  by itself at its next pass for every done or dropped goal, by the same
  checks and with no hold: a goal is due the moment it is finished, with or
  without a stage timestamp in its log. A goal a live session owns is left
  for the next pass, with no log entry; the session's end resolves it. Any
  other refusal the runner gets is
  written once into the goal's LOG.md, as a runner entry, and not again at
  every pass; the page shows it under STUCK and on the
  programme's view (`archive_refused`).
  The runner's separate [programme archive turn](mc-run.md#programme-archive-turn)
  handles eligible programmes after their goals have finished.
- **A goal's branch is made when the goal can start.** A goal in a later phase
  got its branch at `new`, before the phases ahead of it landed. Before the
  runner starts its first build session (no build entry in its log yet), and
  when it goes to `build` by `stage build` or `log --stage build`, each
  worktree is fetched, and one whose branch has no commits past
  `origin/main` is moved to `origin/main` as it is now (`git reset --keep`) —
  that branch made again. A branch with commits of its own is never moved,
  nor one with uncommitted changes `--keep` will not carry; each repository
  says which (`remade from origin/main — it had no commits of its own, and
  main has 12 more`, `left as it is — 3 commits of its own`), and nothing
  here fails the move (`remakeUnbuiltBranches`, `goals.js`). A repository
  without a worktree says `no worktree yet — the runner remakes the branch
  from origin/main at the first session`; it makes no git call.
- **Forward only, each stage its owner, except the desk roles** (`refusedMove`). A session is a
  caller with `MC_GOAL` set and `MC_TOOL` not `person`. Ordinary sessions cannot move a
  stage backward. A person, interactive `MC_ROLE=martin` or unattended `MC_ROLE=decision` may; the entry names
  the actor (`moved back from merge to review by martin`). A mend session (`mend-session`) exists only for merge failures and requeues a goal already in `merge` with `mc goal stage merge`; every stage move is refused. Build moves `build` to `review`, may set `blocked` for compatibility, set `Martin` directly for a reserved act, or send the goal to `desk` with `mc goal defect`. The desk's round moves `desk` to `review`, or sets `Martin` with `mc goal defect`. Review moves `review` to `merge` or `desk`, may set `Martin` directly, and requires REVIEW.md in its fixed form, with every line OK for `merge` and a NOT OK line for `desk`; `mc goal stage build` from a review, the verb of the role before 2026-12-26, is read as `desk`. Nobody moves a goal into `finish`: `mc goal stage finish` is refused, naming `mc goal stage desk`. A session is refused `review` while a
  criterion is not met, or while the goal has none: `mc: mc/g is not moved to
  review — criterion 2 is not met — run its check and record it with mc goal
  criterion met mc/g 2` (`unmetGoalWords`). A build session's move to review is also refused without
  evidence at the head it publishes (*Evidence and heads*). The session decides when to merge.
  Interactive Martin and unattended decision also have validated goal-field and criterion set/remove,
  drop and any-stage authority. Neither can make a criterion met administratively
  or bypass review, acceptance, publication or merge evidence. Interactive
  Martin may set `done` only on a goal with nothing to land, under the truth
  rule of `done` above; decision never sets it. `MC_HEADLESS=1`
  Martin authority is refused; decision authority is allowed, but headless deploy, admin, production-data and credential hooks remain enforced. Decision may use `mc ask` at any active stage, not just the stage of a delivery role. Its mutations log `by decision`; criterion rewrites remain unmet until checked. Build, review and mend retain their ordinary limits.
- **`show <p>/<g>`** — a status line (`<p>/<g> · stage · status · phase <n> · repos ·
  criteria <met>/<all> · created …`, with `· prs …` when set), the goal as text (*Seen, not only stored*), the
  [BUILD OUTCOME summary](#goaljson) when available, the last three log entries,
  and each worktree's changed files, commits past `origin/main` and last commit date.
- **`list [<p>]`** — each programme's goals under a line per phase,
  `<p> · phase <n> · in progress` for the phase the programme is in, `· done`
  for one before it and `· after phase <n-1>` for one after it (a stated
  programme: `· done`, `· in progress` or `· waiting`, each ending `· after
  phase <m>[, <m>…]` for what the record says the phase waits for, and above
  them `<p> · record invalid — no phase is open` for an invalid record); under it,
  indented, one line per goal: `programme/goal · repos · stage · status ·
  criteria <met>/<all> · n sessions · Next`. Next shows the
  [build outcome](#goaljson) when available, otherwise the last log entry's
  Next (or `—`). It is always `—` for a `done` or `dropped` goal, whose last
  next action is over. A goal waiting for Martin reads `<stage> · Martin,
  waits on a person` (`waitsOnPerson`); a goal in `build` with no criterion
  `build · ready, no criteria — not started`. A goal that
  does not parse has no phase and is listed last, with its problems.

## Converting a GOAL.md

Goals written before 2026-11-03 are a `GOAL.md`: front matter between `---`
lines, then Markdown. `mc goal convert [<programme>]` (`src/mc/goal-convert.js`,
the one reader of GOAL.md left) turns each one not under `goals/.archive/` into
GOAL.json and removes the GOAL.md:

- the front matter's `repos`, `created` and `prs` become
  fields, and its `status` a stage (*Converting a status into a stage*); the `# ` line is the title;
- `## Goal` is `goal`, `## Contract` is `contract` and `## Out of scope` is
  `out_of_scope`, a paragraph per block between blank lines;
- each top-level bullet or numbered item of `## Criteria` is a criterion, whose check is the
  text after its `*Check:*`, or the whole bullet when it has none;
- any other section is kept as paragraphs of `goal`, after its heading;
- a goal in `review` or `done` has every criterion `met: true` — a session has
  judged them — and any other `met: false`.

A GOAL.md whose front matter does not read, or one beside a GOAL.json, is
left as it is and named on stderr (exit 1). The conversion was run for every programme once, and the checks and
the Swedish prose rewritten by hand.

## From a project

Until 2026-11-03 mc had a second unit of work, the project: a `PLAN.json` of
steps under `~/mc/programs/<programme>/<project>/`, with its state in a
`STATE.json` beside it. A goal carries everything a plan did; a plan's steps
are goals in consecutive phases. `mc goal from-project <programme>/<project>`
(`src/mc/project-convert.js`, the one reader of PLAN.json and STATE.json left)
turns a live project into goals:

- one goal per step not `done` (STATE.json's status laid over the plan's),
  named `<project>-<n>` after the step's number. The first is in the phase its
  programme is in now (`currentPhase`; 1 when no goal of it is left to
  finish), and each after it one phase later, so the steps still run one after
  the other — and a later step waits on every goal of its programme in the
  phase before it, not only on its own project's (*Phases*); `mc goal phase`
  moves one;
- a step blocked on another project of the same programme goes one phase past
  that project's last goal, which must be converted first (until then the
  conversion is refused); on a project that is finished, or whose last goal
  is done or dropped, it waits on nothing. One blocked on a project converted
  in another programme is `build · blocked`, its first entry naming that goal:
  a phase waits only on its own programme's goals;
- the step's `title` is the goal's title, its `instruction` the goal, its
  `done_when` a criterion — the title, checked by `done_when`. The project's
  contract, out of scope and documents go to every goal, its success criteria
  to the last, `met` as STATE.json held them. No class is set;
- a `built` or `landing` step with a pull request is a goal in `review ·
  ready` carrying it, its criterion met; a `blocked` step is `build · blocked`,
  its first LOG.md entry the blocker; any other is `build · ready`. The first
  entry says the step and the phase, `Done: converted from project <p>/<project>,
  step <n>, phase <m>`;
- a step with a branch of its own in STATE.json has its goal's worktree on
  that branch — the local one, or a local branch of that name from origin's —
  so its pull request stays the goal's; any other goal's worktree is
  `goal/<name>` from `origin/main`. The runner's review, `mc goal stage
  merge` and `mc goal archive` read a goal's branch from its worktree
  (`goalBranch`), and the page finds its pull request by the ones GOAL.json
  says carry it as well as by `goal/<name>`;
- a branch-flow project — its last step `kind: review` — is one goal, named
  after the project, on the project's branch: the project's goal and every
  remaining step's instruction as its text, every remaining step's criterion,
  in `review · ready` with the pull request when every step before the review
  is built, else `build`.

A project with every step done, or archived (a `CLOSEOUT.json` beside its
plan), is refused and left as it is on disk; nothing else in mc reads it. So
is a project whose goals already exist, and one whose branch is checked out in
another worktree — with nothing written. The answer names each goal made with
its stage, status, phase, branch and pull request:
`mc: mc/mixed-2 · review · ready · phase 1 · mixed-2 · carries memoro-cli#41`.

## Phases

Martin, 2026-11-03: *"GOAL ska också kunna delas in i faser: En fas innebär en
grupp mål som ska vara samtliga 'done' innan goals i fas 2 kan påbörjas."* and
*"Vi använder phases alltså behövs inte waiting."* A goal's `phase` says when
it may start; its stage does not change for it.

There are two kinds of programme, told by its record
([mc-plan.md](mc-plan.md), *A programme with a record*):

- **Sequential** — no `PROGRAMME.json`, or one without `phases`. Every
  programme made before 2026-11-15 is of this kind, and `mc programs record`
  makes no other.
- **Stated** — a record with `"phases": {"order": "stated"}`, which `mc
  programs create` writes and nothing else does (*Stated order*).

One function holds the rule, `phaseStanding(own, order)` in `goals.js`, for the
goals of one programme and its order (`SEQUENTIAL`, `{kind: 'stated', after}` or
`{kind: 'invalid', problems}`, from `programmeOrder`, which reads the record
each time it is asked). It gives `current` and each phase's `state`
(`finished`, `current` or `waiting`), `open` and `after`. The runner
(`phaseOpen`, `nextGoal`), `mc goal list`, the page, tidy and the
desk's opening all ask it; none keeps a rule of its own.

- **Sequential: gated by phase** (`currentPhase`, `phaseOpen`). The phase a
  programme is in is the lowest phase of its goals that parse and are neither
  `done` nor `dropped`. The runner picks no goal in a higher phase — not for a
  build, a review or plan — until every goal of the programme in a lower phase
  is done or dropped. The goals of one phase run side by side. A goal that does
  not parse has no phase and holds nothing back.
- **No holes, lowest is 1** (`phaseMoves`, `renumberPhases`). `mc goal new
  --phase` and `mc goal phase` take at most one past the programme's highest.
  When a goal is archived — by `mc goal archive` or by the runner — and when
  `mc goal phase` moves one, the programme's phases are renumbered so they run
  1, 2, … in the order they had: when the last goal of phase 1 leaves, phase 2
  is phase 1 and phase 3 phase 2 (Martin: *"när goals/faser arkiveras så får
  n+1 n istället"*). A renumbering writes GOAL.json only, no log entry — and,
  for a stated programme, the record's dependencies (*Stated order*). A
  programme that holds a goal that is a part of its order is the exception:
  a phase there is a part's number, nothing is renumbered and holes stay
  (*A goal that is a part*).
- **Seen.** `mc goal list` groups by phase and names the phase in progress;
  `mc goal show` gives the goal's phase. In the page's programme view
  ([mc-ui.md](mc-ui.md#the-programme-view)) a goal in a phase not open stands as
  `○` with what its part waits for, `after <n>[, <n>…]` — the phase the
  programme is in, for a sequential one — and its row in `mc --json` (`programmes[].goals[]`) carries
  `phase` and `held`; a stated programme says it with its own words
  (*Stated order*).

### Stated order

Martin, 2026-11-15: a programme is a bounded piece of work, its phases run in
parallel, and a dependency is stated where there is one. For a stated
programme:

- **The rule** (`phaseStanding`). A phase is open unless the record names the
  phases it comes after. A phase with none is open at once. A phase that waits
  is open when every goal of each phase it names is `done` or `dropped`; only
  the phases named count, not what those wait for in turn, and a phase may wait
  for one with a higher number. A goal in `draft` is not finished and holds the
  phases that wait for its phase; a goal whose GOAL.json does not parse has no
  phase and holds nothing back. A phase every goal of which is finished is
  `finished`; an open one with an unfinished goal is `current`; one that waits
  is `waiting`. `current` (the page's `current_phase`) is still the lowest phase
  with an unfinished goal.
- **Waiting for another programme** (`outsideFinished`, desk, 2026-12-16, on
  Martin's word to end hand-released holds). A phase the record's
  `phases.outside` names is open only when each entry is finished as well:
  `<programme>#<part>` when every live goal cut from that part (its `part`) is
  done or dropped, or, with none live, one is archived; `<programme>` when its
  record reads `done`, or it is not a draft, has a goal live or archived, and
  every live goal that parses is done or dropped. A programme whose directory
  is gone was archived and is finished; a part or programme with no goal yet is
  not, since its work is still to be cut. Entries are resolved when the order
  is read, so the runner opens the phase at its first pick after the producer
  finishes, with no hold and no desk step. The key is written only by `mc
  programs state <p> ready` from the order's parts (`mc-run.md`, *What a part
  waits for*); `mc programs after` leaves it as it is. `phaseStanding` gives a
  waiting phase `outside`, the entries not yet finished.
- **The record's key** (`programme-record.js`). `phases` is optional and last,
  after `created_by`; `version` stays 1: `"phases": {"order": "stated", "after":
  {"3": [1, 2]}}`. `order` takes one value, `stated`. `after` is absent or an
  object whose keys are phase numbers as strings and whose values are the
  phases that phase waits for: whole numbers from 1, ascending, none twice, never
  the phase itself, and no cycle through the other keys. `outside` is absent or
  an object keyed the same way whose values are what the phase waits for in
  other programmes, `<programme>` or `<programme>#<part>`, sorted, none twice,
  at least one. Any other shape and a
  cycle are problems of the record, so the file is an invalid record. `mc
  programs create` writes `{"order": "stated"}`; `mc programs record` writes no
  `phases`, so a programme under way that is given a record stays sequential,
  and no verb opts a programme in or out later. `changePhases` is the one way to
  change the key: it reads a valid record, validates the whole result, writes
  it whole and keeps every other key and its order; it never touches an invalid
  record.
- **The verb.** `mc programs after <programme> <phase> <phase>…` states that
  the first phase waits for those after it, replacing what it waited for (a
  phase named twice is kept once, the list is stored ascending); with `--none`
  in place of the phases it removes all the phase waited for. It answers
  `mc: <programme> · phase <n> · after phase <m>[, <m>…]` or `mc: <programme> · phase <n> · waits for no
  phase`. Exit 2, nothing written: a phase that is not a whole number from 1,
  the phase among those it waits for, neither phases nor `--none` or both, an
  unknown flag, a missing programme, and a caller not allowed. Exit 1, nothing
  written: a programme with no directory, one with no record or one not stated
  (its phases run in sequence and `mc goal phase` orders its goals), an invalid
  record (`mc programs show` says why), for the manager a phase in which the
  programme has no goal that parses (a person and interactive Martin may name
  any phase, and removing with `--none` is never refused for it; renumbering
  below drops a goalless phase's key again), and a statement that would make a cycle (the message names
  its phases). A person, interactive Martin and the manager role may
  call it, the last also with `MC_HEADLESS=1`; every other role and a caller
  with `MC_GOAL` and no `MC_ROLE` is refused, the message naming the role. A
  stated dependency stops no running session: it takes effect at the runner's
  next pick.
- **Renumbering** (`renumberPhases`). A dependency belongs to the phase, not
  its number: when numbers move, every key and every listed number of `after`
  moves with its phase. A phase with no goal left that parses loses its key and
  is taken out of every list — its goals were all archived, so what waited for
  it no longer waits — and a key whose list is then empty is removed. This
  runs on every call for a stated programme, also when no goal moves, and the
  record is written once, after the goals, when it differs. `mc goal phase`
  refuses, exit 2 and nothing written, a move that would leave with no goal a
  phase another phase waits for, naming that phase and `mc programs after`; and
  after an accepted move it says each dependency the record lost. A sequential
  programme's record is not written; an invalid record is left as it is and the
  goals are renumbered as before. Where the goals are parts of an order,
  `mc programs state <p> ready` writes the dependencies from the order's parts
  and nothing renumbers them.
- **Dropped** goals meet a dependency, as they hold no later phase back in a
  sequential programme: a phase whose goals are all dropped lets the phase that
  waited for it open. Dropping is a person's, interactive Martin's or the
  decision role's act, and whoever drops it decides knowingly.
- **An invalid record** is read neither as stated nor as sequential: it holds
  every phase of its programme. The runner starts no goal in
  it and says so once per programme while it lasts (`<prog>: its record
  (PROGRAMME.json) is invalid — no goal is started in it until
  it is repaired (…; mc programs show <prog>)`). `mc goal list` prints `<prog> ·
  record invalid — no phase is open` above the phases, each unfinished phase
  `waiting`; the page holds every unfinished goal and says `its record cannot be
  read` on the programme's view and under STUCK (`record_invalid` in `--json`); tidy rule P releases nothing on
  the ground of the phase; the desk's opening counts nothing as blocked. A
  missing record is no record and is the sequential rule.
- **Seen, stated.** `mc goal list` ends a phase line `· after phase <m>[,
  <m>…]` in every state, then `· after <programme>[ part <n>][, …]` for what it
  still waits for outside (`--json` carries `outside` on such a phase), and its state reads `done`, `in progress` (open) or
  `waiting`. Beside a waiting part's goal the page's programme view says
  `after <m>[, <m>…]` for the parts still unfinished, and `after <programme>
  part <n>` (`parts <n>, <n>` for several) for those outside; each phase in `--json` carries `after` (`[]` when none) and `state`;
  `held` is true when the goal is unfinished and its phase is not open. Tidy's
  reason reads `phase <n> waits for phase <m>[, <m>…] of its programme`; the
  desk says `blocks <n> goals of <programme> whose phases wait for it` for the
  goals of the phases that wait for the item's phase, directly or through
  others. `mc programs show` prints `phases: stated` and a line `phase <n> after
  phase <m>[, <m>…]` per waiting phase, and `phase <n> after <programme>[ part
  <n>][, …]` per phase with an outside wait; `--json` carries `phases` inside
  `record`.
- **Sessions that touch the same files** are not kept apart: two phases that
  both open at once and edit the same files meet in the merger's one round per
  repository and a conflict goes to mend. Where phases share files the plan
  states the dependency (`canon/tasks/designing-a-programme.md`).

### Converting after into phases

Until 2026-11-03 a goal named the goals it started after in `after`, and was
`waiting` until they landed. `phaseGoals` (`goal-convert.js`, the one reader of
`after` left) turns each goal still written so into a phase by the depth of its
chain: a goal whose `after` has all landed — `done`, `dropped`, or no goal any
more — keeps its phase (1 when it had none), and a goal after one that has not
is one phase past the latest of them; so a chain a ← b ← c of goals not yet
landed is phases 1, 2, 3. `after` is removed, a `waiting` goal is `build ·
ready`, and a goal whose phase or stage changed gets an entry `Done: build ·
ready, from waiting; phase <n>, from after <names>`. The programmes touched are then renumbered. `mc goal convert` runs it
(as `person`), and the runner runs it before it picks goals and before it
archives (`convertAfter` in `run.js`, as `runner`), so a GOAL.json with `after`
never stays one; with nothing to convert nothing is written.

### Converting a status into a stage

A goal written before stages has one `status`. The same pass (`phaseGoals`,
`stageOfLegacy` in `goal-convert.js`) gives it `stage` and `status` from that
status and its log, with an entry `Done: <stage> · <status>, from <old>`:

- `open` and `waiting` → `build · ready`;
- `review` → `review · ready`, or `merge · ready` when the runner's last word
  was `queued #<pr> at <sha> for the merger`;
- `blocked` → the stage its log says it was blocked in, `· blocked`: a red
  review's verdict is `build`; the merger's red or a queued green is
  `merge`; the runner's word on a review (no verdict, no pull request, a
  moved head) or an entry in `review` is `review`; anything else — a build
  session's question, three sessions without a word, an entry in `open` — is
  `build`. The runner's `plan session ended …` entry and a person's block are
  read past;
- `done` and `dropped` stay as they are, `· ready`.

## How the runner takes a goal

A free lane takes a goal's session: `pickWork` (`lane-pick.js`) orders the
candidates ([mc-run.md](mc-run.md), *What a free lane takes*), and
`goalPass` in `src/mc/run.js` takes the pick:

1. **Pick.** After goals written with `after` or one status are converted
   (*Converting …*), of the goals the runner starts a session on
   (`goalSession`, `goals.js`) — `build · ready` with a criterion (a build),
   `review · ready` (a review), `build · ready` after a rejection (a repair build), unqueued
   `merge · blocked`, and legacy `merge · ready` whose last entry is the merger's red and none of whose pull requests
   is in the merger's line (a mend session) — no session on `draft · ready` or
   `Martin`. Eligible work is in a phase that is open in its programme (*Phases*: the phase
   it is in or an earlier one, or, for a stated programme, one whose stated
   dependencies are met; none in a programme whose record is invalid), and not held, on any repository (a lane serves them all), the
   one whose last entry is oldest. A review that cannot run now (step 3) is
   left out of the pick, so it does not stand in front of every other goal;
   why is said once in `runner.log`. No entry means oldest of all; a tie goes
   to the first listed. Held means a current file named
   `goal:<programme>/<goal>` exists, or the lane claimed it this tick. A goal
   keeps no slot between its sessions.
2. **Worktrees.** A repository's worktree that has gone is made again on
   `goal/<goal>`, as `mc goal new` makes it. Before a goal's first build
   session, a branch with no commits of its own is remade from `origin/main`
   (`remakeUnbuiltBranches`).
3. **Launch.** A goal in `build` gets a build session with the `build-session:goal`
   role (`canon/roles/build-session.md`, its `goal` and shared build parts), in
   the first repository's worktree, with the `build` list's routing, model and
   billing as any headless session has them. A goal in `review` gets a review session with
   the `review-session:goal` role instead, on a review candidate (`mc
   model`). Review ranks usable subscriptions by provider priority, then headroom; ties avoid the build model, then follow catalog order. The catalog's first review candidate is the first choice whenever it can run (not refused, not exhausted, launchable); the ranking applies when it cannot, or when its model built the goal. Within the ranking, build-model diversity is a tie rule, not a reason to abandon a preferred provider or roomier subscription. With no
   candidate on its plan it uses the API
   reserve as a build does (`docs/technical/mc-run.md`, *The build list and
   capacity*). The models are compared as the catalog spells them, which is
   how `MC_MODEL` writes them into the heading. The review is told its pull
   request and head: the open pull request on `goal/<goal>` in the
   [selected review repository](#review-repository), asked of GitHub before
   the launch, and `MC_REVIEW_HEAD`, `MC_REVIEW_PR` and
   `MC_SESSION_STARTED` are set for it, with `MC_REVIEW_SEEN` when the review is
   held to `seen` lines (*The verdict, the rounds and the tripped areas*). With none, the goal goes to
   `desk · ready` with a runner entry that names the missing pull request
   the first time, and to `review · Martin` when it has had its round at the desk. A goal in `desk` gets the desk's round, the `desk-round` role, on the
   `finish` catalog list (a list name kept; it is not the `build` list); merge failures alone get a mend session (`mend-session`) on the mend list. None of them uses the `build` list, and none borrows its candidates when its own list has none usable. Legacy blocked goals outside merge are reconciled to Martin, retaining prior evidence without a diagnostic launch. `MC_ROLE`,
   `MC_GOAL`, `MC_REPO`, `MC_WORKAREA` and `MC_TOOL` are set for every kind.
   If the role's file is missing on the machine, the goal is skipped.
4. **Silent build.** A build or a round at the desk
   [cut short by its provider](mc-run.md#the-session) — no LOG.md entry, and
   ended on quota, on an interruption (`offline`, `login`, `server`, `credits`,
   `key`) or [refused by the host](mc-run.md#launch-settings) — writes no
   runner entry and does not count as a silent build; the goal stays as it was
   and runs again. Otherwise a build session that leaves no
   entry gets one from the runner: tool `runner`, stage and status unchanged,
   `Comment: session ended without a log entry (exit <n>, <s> s)`.
   A worktree that could not be made gets one too. When the last three entries
   in the stage (`build` or `desk`) are all the runner's (skipping progress,
   decline and i18n verification wait/reopen entries),
   the goal is set `Martin`, and the stage stays.
   That is the guard against a session that fails the same way every time;
   there is no attempt counter.
5. **After a review** (`afterReview`). The review decides with `mc goal stage
   merge` or `desk`; mc checks REVIEW.md's lines when the move is made, and the
   runner does not interpret the verdict. A cut-short review runs again without
   counting. For endings that count, the first leaves `review · ready` for a
   retry and the second in the same review stage sets `review · Martin` (see
   *Review recovery* under [What a review session does](#what-a-review-session-does)).
   A dirty review refusal also sets Martin and preserves the worktree paths;
   it is not sent to mend.
6. **After the desk's round.** It is judged as a build is (`afterBuild`): it moves the goal to
   `review`, leaves it to Martin, or the three-silent-sessions, no-progress and five-session counts
   apply, counted in `desk` alone. Its prompt says why the goal is there: REVIEW.md and the NOT OK
   lines, the build's `goal defect:`, or the missing pull request (`goalDeskPrompt`).
7. **After a mend session** (`afterMend`) in merge only: a completed repair
   returns `merge · ready`. An already queued PR remains with the merger; a
   missing queue entry is restored by the runner, including a previous red job.
   The first and second failed merge results set `merge · blocked` and start
   mend. The third failed merge result sets `merge · Martin` without another
   mend. Count actual merger failure entries in this merge stage, not mend
   launches or ready handoffs; an interactive ready entry starts a new cycle.
   Pre-merge blocked records migrate to Martin without a diagnostic launch.

Each session is a row in `runs.tsv` named `goal:<p>/<g>`, of kind
`build-goal`, `review-goal`, `repair` or `mend` (`finish` in rows from before 2026-11-15); rows from before say
`goal` (read as the build they were). A `plan` row named `goal:<p>/<g>` is a
historical planning session on that goal, and a `plan` row named
`programme:<p>` a programme planning turn from before the cut of a ready order
became code; the runner writes neither any more. In the page's
programme view a running one stands on its goal's row as `build`, `review`,
`repair` or `mend`.
A build waits behind every review for a free lane; a round at the desk (kind `repair`)
and merge-failure mend rank as finish ranked, before review; no pre-merge mend exists ([mc-run.md](mc-run.md) § *The pick*).

## Repair and mend

The broad headless plan role was retired on 2026-11-07 and the interactive
one, `mc plan`, on 2026-11-21. The runner plans with no session: it cuts a ready order
by code (*A goal that is a part*). Goal delivery recovery stays with two roles:

- **The desk's round** (*The desk's round* below) takes a goal a review rejected, or whose build
  reported that its order is wrong.
- **A mend session** (`MC_ROLE=mend-session`, `canon/roles/mend-session.md`)
  owns the reported merge failure through its repair and final handoff. It
  diagnoses from the current goal, merger evidence and judged revision, and
  may change code, commissioned tests, fixtures and documentation within the
  contract. Necessary integration follows *Integrating main into a goal*;
  a delivery retry may require no source change or commit. It does not change
  goal text, acceptance, product/privacy policy or test protection scope.
  After a content-changing repair it establishes affected criterion evidence
  and completed whole-selection acceptance under the publication procedure
  on the final judged worktree before authorizing landing through the round. An unchanged retry may retain still-valid
  evidence under the existing reuse rules. Explicitly approved verification
  exceptions keep their exact scope; the merger’s reuse does not replace this acceptance.
  It publishes repairs with `mc publish --no-merge`, records cause, repair and
  evidence, then requeues every registered PR with `mc goal stage merge` and ends in the same turn.
  A `ready` completion lets the runner restore missing delivery. Before
  publishing or requeueing, it rereads the goal and preserves any intervening person decision: it cannot
  clear Martin's hold or reactivate a completed/dropped goal. These are session
  obligations, not a claim that the requeue command enforces every boundary.
  Main's red is never a mend's: the merge round runs untouched red files at
  its base and goes on past those red there by name. In memoro nothing repairs
  main; in another repository the red is queued as a goal-less main-red repair
  ([`mc-merge.md`](mc-merge.md), [`mc-run.md`](mc-run.md) § *Goal-less main-red
  mend*).
  A queued PR remains the merger's. The failure limit counts merger results:
  failures one and two run mend and retry, failure three waits on Martin.
  Mend's ready handoff does not reset that count. An obstacle outside its
  authority uses goal-bound `mc ask` with evidence under the question contract
  in [mc-jev.md](mc-jev.md). Pre-merge blocked goals
  never start mend: legacy records are reconciled to Martin without a diagnostic
  launch. Build/review own their acceptance repairs.

Both run in the goal's first repository's worktree, a repair build on the finish list
and mend on the mend list (never the `build` list), with billing like a build, with `MC_GOAL`, `MC_REPO` and
`MC_WORKAREA` set; their `mc goal stage merge` writes the merge handoff file
that ends the session and releases its lane. Neither performs what is refused to an unattended session:
deploy, production data, credentials or admin override. The programme turns
headless plan also ran (`no_goals_remaining`, `daily_proposals`) are
disabled: their instructions were too poor to use (Martin, 2026-11-07), and
`programme-plan.js` and `MC_PLAN_REASON` remain removed. The proposal and daily
turns stay disabled. A ready programme whose README.md has a part no goal names is cut by
the runner itself, with no session ([mc-run.md](mc-run.md#the-cut-of-a-ready-order)).

## What a build session does

The role is `canon/roles/build-session.md`, started as `build-session:goal`:
what every headless build does is written once, in the shared part, and the
`goal` part keeps only what is a goal's — its
brief, LOG.md and the criterion verbs. It keeps the existing goal branch;
main advancing alone does not justify a catch-up merge. A concrete conflict,
landed prerequisite or demonstrated upstream acceptance obstacle follows
*Integrating main into a goal*, including final-tree acceptance. It works item
after item until the criteria hold, and ends at a boundary between two only when the work is
done, when it is blocked, or when its turns cost more than a fresh session
reading the log would — a finished part that reads well is not a reason to
stop. It runs `mc gate` and commits, then runs each criterion's check at that
committed head and records the ones that hold with
`mc goal criterion met <n> --evidence "…"`, and a preserve item or touched obligation with
`mc goal evidence <id> --text "…"`; a commit or an integration of main after a
mark makes every mark stale, and every check is run and recorded again. Then it
publishes with `mc publish --no-merge` (without the flag mc still queues nothing for a goal
before stage `merge`). It ends with `mc goal log` and does one of two things:
`--stage review` when every criterion is met and the pull request carries
them, or, when the goal's own text is wrong, reports it with `mc goal defect`
and ends (*The verbs*). An acceptance obstacle it cannot repair within its
scope is asked with `mc ask` and its evidence (`mc goal martin` is gone); it is
not a goal defect, since the goal's text is not what is wrong. Questions use
`mc ask` under the question contract in [mc-jev.md](mc-jev.md): jev first, then a
reader, and only a reserved act or a defect waits on Martin. No build exit goes through pre-merge mend.

**A model can decline in-scope work.** If the goal text holds but the work
is beyond the model, a build or repair build ends with a LOG.md entry whose
Done or Comment starts `declined:` and gives the reason. It does not count
toward the three-in-a-row or five-session build stops below. A goal left in
`build · ready` gets the runner
entry `<tool>:<model> declined the work — the next build goes to another model`
with `Goal text: <digest>`. Future builds of this goal pass by models whose
declines match its current text. An amendment makes them eligible; marking
a criterion met does not. For a goal cut from an order the digest is of the
brief its session reads (`partBrief`: the part's section and the order's
shared sections outside its parts), so an edit under `## Decided` or any other
shared section is a new text; it is of the whole order for Documentation and for
the i18n goal, and
of the goal's own text otherwise.
Other goals are unaffected.

If every candidate on the applicable list (`build` or `finish` for a repair
build) has declined, the runner records
`no progress: every build model declined — <tool>:<model>, …` and sets the
internal status `Martin` for [automatic decision](mc-martin.md#unattended-decision-pass).
A remaining candidate temporarily unable to run is a capacity wait, not
an all-declined stop.

**A build that makes no progress stops.** Before ordinary progress accounting,
the runner verifies a runner-cut i18n goal's explicit no-change handoff. A
verified goal leaves build for `done · ready`; an unread mechanical dependency
waits with the submitted evidence retained. These machine waits and retries
are not build sessions and do not count as silent ends or lack of progress.
If the handoff is refused or needs refreshed checks, the unfinished build is
counted by the ordinary rule, on the session's heads before any verification
fast-forward ([mc-run.md](mc-run.md#verified-completion-without-changes)).

After each ordinary build session that spoke
(and did not decline or end by quota, login or interruption), the runner reads the goal's
heads (`git rev-parse HEAD` of each repository worktree) and its met count. A
session is *without progress* when it wrote a log entry, left the goal
`build · ready`, did not raise the met count and left every head unchanged.
The third such session in a row ends the goal's builds: the runner writes one
entry with status `Martin` whose comment begins `no progress:` and carries the
heads, the criteria count and the last `Next`; `goalSession` then returns null,
so no fourth session starts, and the desk item's label is that line (sort
`mechanical`). A commit, a higher met count, or any change of stage or status
starts the count again. The runner's own lines about it (`no progress this
session (n of 3)`, `progress again: …`, `session not counted for progress: …`)
are skipped by both counts: they are not a session's word, so a no-progress
session followed by two silent ones does not set Martin, while three silent
sessions with nothing between still do. An unreadable head, and a quota, login
or offline ending, are not counted. A session without progress while a main-red repair of one of the goal's repositories is queued, running or published is not counted either: the runner writes one entry whose comment begins `session not counted for progress: main-red repair unfinished in <repo> (<entry ids>)`, leaves the goal `build · ready`, and starts no build session on it until no such repair remains (the pick, step 2, in [mc-run.md](mc-run.md)). A repair in state `Martin` does not hold a build, and a repair state that cannot be read does not either. No goal waits for a repair of memoro's: its main is not repaired, and a repair on `production` or the way back from it holds no build. The stopped goal loses nothing: its branch,
worktree, pull request and log stay, and `mc goal ready` after the desk has
amended the text continues it. The count of sessions without progress looks
only at sessions that did nothing.

**Five build sessions stop a goal, progress or not** (Martin, 2026-11-16: a goal
ran 28 build sessions, each committing something, and the three-in-a-row stop
never tripped). Every build session the runner judges above leaves exactly one
runner entry in stage `build` — `no progress this session (n of 3)`,
`progress again: …`, `session not counted for progress: …`, or, for a session
that made progress with no count running, `build session (n of 5): met … of …
criteria, heads …` — and `buildSessionCount` (`goals.js`) counts those
entries. The fifth (`BUILD_SESSION_LIMIT`) that ends with the goal still in
`build · ready` is instead one runner entry with status `Martin` whose comment
begins `no progress: five build sessions without the goal leaving build` and
carries the heads, the criteria count and the last `Next`, so the desk, its
sort `mechanical` and the decision pass treat it as the three-in-a-row stop;
when both apply, the three-in-a-row stop is written. The count begins when
the goal came to build from `draft`, and starts again only when someone other
than the runner or a build session (the desk, the decision pass, a plan, a
review or a person) sets status `ready` from another status — the goal set
ready after a stop. A change of stage alone, such as a review sending the goal
to the desk and to review again, does not start it again: five build sessions are five, whatever
lies between them; the desk's sessions are counted by themselves, from the move to `desk`. Sessions that end without a word, and sessions
[cut short by their provider](mc-run.md#the-session), are not counted here; the
three-silent rule covers the first.
A [host-refused ending](mc-run.md#launch-settings) writes no goal entry and
does not count toward any of these stops. The three-silent rule skips the
runner's count, no-progress, decline and i18n verification wait/reopen entries. `blocked` is for
compatibility only: a `blocked` goal before merge, left by an older session, is
reconciled to Martin by the runner without a session and wakes no mend. A build session
publishes; it never authorizes PR landing, sets `done` or moves the goal
anywhere else. Necessary main integration is distinct from PR landing.

## The desk's round

Martin, 2026-12-26: *"Skillnaden mellan 'desken' och 'build' är bara behörigheten."* The role is
`canon/roles/desk-round.md` (`MC_ROLE=desk-round`), one headless session the runner starts on
`desk · ready`, on the `finish` catalog list, as kind `repair`. It is not the interactive desk: `martin`
is never started by the runner. It does a build's work with the desk's authority over one goal and its
order: it repairs the code, corrects the order where that is what is wrong or unclear, and takes away what nobody
asked for.

- **What the verbs hold.** A change to another goal, to this one after it has left the desk, to a decision whose `by`
  names Martin, or to the text of a goal under a released repair order is refused (`deskRoundChange`). What it writes
  in README.md no code judges.
- **What it may write.** The goal's branch; the goal's text, documents and criteria through the verbs
  (`GOAL_TEXT_ROLES`); and `README.md` with its `designs/` in the goal's programme. The text of a released
  repair order is read from its snapshot and is not changed.
- **Its two limits.** It changes nothing Martin has decided and adds nothing a user would notice without
  him, and it does none of his own acts. What cannot be made right inside them it leaves with
  `mc goal defect`, which sets `desk · Martin`. That stop, like a second rejection, goes to Martin
  himself: the unattended decision pass is never given it (`waitsForMartinHimself`, `martin-collect.js`).
- **What it changed is seen.** At the round's first launch the runner writes `README.md` as it is to
  `ORDER-BEFORE.md` beside `GOAL.json` (`ORDER_BEFORE_FILE`; for a goal with a text of its own, that text), under a line naming when the goal came there; a later session
  of the same round keeps it. And the round logs each change under the order's
  `## Decisions` and in LOG.md. The review after it compares the two. Code does not judge the change.
- **One round, whatever sent the goal there** (`deskRounds`, `goals.js`): a rejection, a build's defect or a missing pull
  request. After it a NOT OK waits for Martin (`MAX_DESK_ROUNDS`), and a pull request missing again stops the goal
  `review · Martin`. That stop too is Martin's own (`waitsForMartinHimself`), and no unattended
  session sets such a goal going. The count starts again when the goal goes to draft, or when a later release changes
  its part (`countStart`): that is a new text. A round may take more than one session;
  each hands on in LOG.md.
- **The moves.** `desk → review` under the same conditions as a build's, and no other.
- **The next review** passes by the model of the round, which wrote the change last (`lastBuildEntry`).

## What a review session does

The role (`canon/roles/review-session.md`, its `goal` part) judges and never builds: it does not
edit, commit, push or comment-fix. It reads the goal (its prompt carries it,
rendered), LOG.md and the pull request's diff against `origin/main`, and
checks, in order:

- **Goal** — each criterion: it runs the criterion's check itself (`mc gate`,
  `mc`, `mc shot`, the code) and answers red when one does not hold, whatever
  its `met` says. A builder's claim — `met` included — is not evidence.
- **Structure** — the change fits where it sits, no duplication, the right
  altitude, readable names, the documents the goal names updated. The reviewer runs
  `mc goal areas <p>/<g>` and reads, as files in the goal's worktree, the page of
  each area the change touches (a `touched` stand, a tripped area, a source area
  whose `covers` or `paths` the diff falls under); a change against an aim or a
  decision a page states is a finding under `obligation <area>` when the goal
  stands `touched` on the area and under `change` otherwise. Where the programme's
  README has a section `End`, the change stays inside it; going beyond it is a
  finding under `change`. A change users see uses the tokens, components, icons
  and assets the documents of the area hold and enters what it adds there.
- **Bugs** — edge cases, error paths and regressions in what the diff touches.

Martin, 2026-11-03: *"Vi ska utnyttja reviewen till input utan att betala för
output som ingen läser."* Its output is exactly two things:

- **The stage, always one of two.** OK: `mc goal stage merge`, which queues
  all registered pull requests for the ordinary measured round. Before authorizing
  it, the review session must complete `mc gate --whole-selection`
  on the judged worktrees: GREEN, or only adjudicated untouched-baseline
  `SETTLED` failures (Martin, 2026-11-11). The latter does not hold delivery
  for an owning repair and does not turn the incomplete receipt green. Record
  failed members, named baseline failures and frozen base. The round reuses
  valid passing evidence and independently measures the rest on its current
  base, without re-checking criteria or the reviewed head. See the canonical
  [publication and landing procedure](../../canon/tasks/publish-and-merge.md).
  Not OK: `mc goal stage desk`.
  Either way `REVIEW.md` is written first, in its fixed form (below).
- **One line in LOG.md**, the stage verb's `--reason`, naming the files it wrote.

Nothing else: no comment on the pull request, no long entry, no proposal and no lesson. A
build that is OK leaves the head and `part: OK` lines alone; only one that is not OK has a
report (Martin, 2026-12-26: *"Vi kan inte skapa en massa text i överlämningar till desken för
byggen som är klara."*, his typing corrected). **A review never
ends in `review`.** Claude Code's Stop hook runs `mc hook stop`
(`reviewStopDecision`, `hooks.js`): for a session with `MC_ROLE=review-session:goal`
it refuses the end — `{ "decision": "block", "reason": … }` — while the goal is in
`review`. The hook lets the review end after
a move to `merge` or `desk`, or when the goal is `blocked` or in `Martin`.
Any other session ends as it will. If the session ends while the goal is still
`review · ready`, *Review recovery* below governs whether the ending counts.

### Review repository

A goal review runs in the first repository in `goal.repos` order that has a
pull request registered in `goal.prs`. When none is registered, it uses the
first repository. That repository determines the claim, lane, existing goal
worktree, `MC_REPO` and the lookup for the open pull request on `goal/<goal>`.
`MC_REVIEW_PR` and `MC_REVIEW_HEAD` describe that pull request. If the selected
repository has no open pull request on the branch, the runner does not look
in another repository: it sends the goal to the desk the first time and sets
it to `review · Martin` when it has had its round there, as described under *How the runner
takes a goal*. The review verdict still covers every repository of the goal.

### The verdict, the rounds and the tripped areas

REVIEW.md is written before either move and holds one `head: <repo> <sha>` line
for each repository of the goal, then one line per item: `<id>: OK` or
`<id>: NOT OK — <what and where>`. The ids are `criterion <n>`, each preserve id
(`V1`…), `obligation <area>` for each touched obligation, `untouched <area>` for
each tripped area (below), `seen <area>` for each area the review was told is judged as the user sees it (below), `write-back` when the review was told to write it (below), and `change`, `out-of-scope`, `protection` and `bugs`.
A version 1 goal has the criterion lines and the head lines only. A goal that
is a part of an order has the head lines and one id, `part`
(*A goal that is a part*).

**The write-back line.** A review of a version 2 goal whose programme has a
valid record (`PROGRAMME.json`) is launched with `MC_REVIEW_WRITE_BACK=1` and a
line in its prompt asking for one `write-back` line: what the goal made true
(a behaviour, contract, rule or budget) and the `docs/technical/` pages that now
say it. The forms are `write-back: OK — <repo>/docs/technical/<page>.md §
<section>[, …]`, `write-back: OK — none — <reason>` (a reason, never a bare
`none`) and `write-back: NOT OK — <what the goal made true that no page says>`.
`checkVerdict` requires exactly one in that form and refuses a `carried from
round` one; a NOT OK line sends the goal to the desk (`mc goal stage merge` is
refused, `mc goal stage desk` allowed), like any NOT OK item. A review launched
without `MC_REVIEW_WRITE_BACK` is held to no such line and a `write-back` id in
it is refused, so a goal whose programme has no record is judged as before. This line is the
programme's write-back: its archive reads no pages again when every goal is done
([mc-run.md](mc-run.md#programme-archive-turn)). Free text may
follow. `mc goal stage merge|desk` from a review session checks the file
(`checkVerdict`, `review-verdict.js`) and refuses, naming each id or line at
fault, when: the file is missing; a repository's head line is missing or does
not match the judged head; an id is missing, repeated or not
the goal's; a line is not in form; a `seen` line is not in its form or names a file
that is not in the goal's directory. `merge` is also refused while a line is NOT
OK, and `desk` while all are OK. Neither the judgement nor the reasons are read.
After either move REVIEW.md stays and `REVIEW-<round>.md` is its copy, the round
being the count of reviews since the goal's latest move into draft.
`mc goal stage finish` is refused for every caller, naming `mc goal stage desk`.

The judged head for the repository named by `MC_REPO` is `MC_REVIEW_HEAD`.
For every other repository it is that goal worktree's `HEAD`. The same
assignment is used to calculate tripped areas for the review and its verdict.

**Tripped areas.** An obligation that stands `untouched` is a tripwire: when the
branch's diff against `origin/main` (`git diff --name-only origin/main...<head>`,
in each repository of the goal) holds a file under one of the area's paths, the
area is tripped, and the verdict needs an `untouched <area>` line. One function,
`trippedAreas` (`review-verdict.js`), decides which areas are tripped; the review
prompt lists them with their files and the move to merge or build requires their
lines, so what the reviewer is told and what mc requires are the same list. A
file under a touched area's paths is not listed. A source area is never tripped,
also when the goal holds an older `untouched` stand on it.

**Judged as the user sees it.** An area that declares `"seen": true` (*Rule areas*)
asks a `seen <area>` line of a version 2 goal's review when the goal stands
`touched` on it or trips it (stands `untouched` on it while the branch changes a
file under its paths); a tripped area that declares `seen` is asked both lines. A
version 1 goal, an area the goal has no stand on and a source area are asked none.
`seenAreas` (`review-verdict.js`) answers the list, as `<repo>/<id>`, in the order of
the goal's repositories and of each declaration. The runner asks it **once**, at
the review's launch, beside `trippedAreas`: the prompt names the areas and tells the
form, and the session's environment gets `MC_REVIEW_SEEN`, the ids separated by one
space, set when the list is not empty and absent otherwise. The move out of review
asks for a `seen` line for exactly the areas `MC_REVIEW_SEEN` names and never
reads the declarations for it: with the variable absent it asks for none. So a review
started by a runner from before this, or before an area declared `seen`, moves as it
was told, and the goal's next review is told and held. When the declarations cannot
be read at the launch the variable is absent and the prompt says so. `MC_REVIEW_SEEN`
is removed from the environment of any child session wherever `MC_REVIEW_HEAD` is.

The line is `seen <area>: OK — shots/<name>.png[, shots/<name>.png…][ — <words>]`,
`seen <area>: NOT OK — shots/<name>.png[, …] — <what and where>`, or `none` in
place of the screenshots, with its reason after ` — `: `seen memoro/users-meet: OK —
none — the diff changes a comment and nothing that is drawn`. A path starts
`shots/`, ends `.png` and holds no space, comma or `..`, and is read from the goal's
directory. A bare `OK`, `none` without a reason and `carried from round <n>` are not
in form. mc checks the line's presence once, its form and that each named file is a
file; both moves are refused otherwise, naming the line, the fault and, for a
missing file, its path. It reads no screenshot and does not judge `none`: that is the
reviewer's. A `seen` line is not carried: in a later round it is copied as it stands
when the diff since the previous heads leaves the area's paths alone, and judged
again with new screenshots otherwise. A `seen` line for an area the review was not
told of is refused as an id that is not the goal's.

The screenshots are written with `mc shot … --out <goal directory>/shots/<name>.png`,
under a name not already there. The default directory is swept by `mc tidy` after 72
hours (`mc-shot.md`, *Where the file goes*); a goal's directory keeps what is put in
it and is archived whole, so REVIEW.md, each `REVIEW-<round>.md` and a repair build
find the files. A path outside `shots/` is refused.

**Review recovery.** A review is cut short when it leaves no new session
entry in LOG.md, leaves REVIEW.md unchanged and ends on quota, on any
interruption or with a non-zero exit. The goal stays `review · ready` for
another pick. There is no goal entry, not even the runner's no-log entry,
and no step toward the second-ending stop. See
[the runner's session endings](mc-run.md#the-session) for model set-asides.
An offline ending after the reviewer wrote something still skips review
recovery, as does a [host-refused ending](mc-run.md#launch-settings).

Other endings that leave the goal `review · ready` count, including an
exit 0 that wrote nothing and a failed exit after writing a verdict but
not moving the stage. The first writes
`the review ended with the goal still in review (failed, 412 s) — a review runs again`
(with the actual note and duration). The second counted ending in the same
review stage adds `, a second time — review recovery cannot continue` after
the ending in parentheses and sets the internal status `Martin`. Neither
case stages a verdict for the reviewer.

**Main moving is no rejection** (Martin, 2026-12-26). A review judges the head as it stands. Its
`mc goal stage merge` is not checked against `origin/main`: the merger meets a conflict, and a mend
resolves it. A build session's and the desk's round's move to `review` is still refused on a conflict.

**Rounds.** A rejection moves the goal `review → desk` with the reviewer's
`--reason`; the desk's round (*The desk's round*) repairs it
and moves it to `review`. The next review is narrow: its prompt names the earlier
review's heads and failed items, and it judges those and what changed since,
copying every other line as `<id>: OK — carried from round <n>`, which counts as
OK. An old REVIEW.md with no head line gives a whole review. A NOT OK
verdict on a goal that has had its round at the desk since it was created or last moved to draft stays in `review`
with a `no progress: review repair limit reached` entry and status `Martin`.
The command archives the verdict, removes the rejected evidence and sends the
stop directly to Martin for a decision (Martin, 2026-12-11). An explicit desk
handoff to independent review counts as a round. See
[mc-martin.md](mc-martin.md#unattended-decision-pass).

The archive number starts at one plus the count of rejections
since the latest draft (`rejections`, `goals.js`) and advances past existing
files at that number. A goal in `build` whose last move there was a review's, or the runner's
move of an old `finish` record or of a review without a pull request, is from before 2026-12-26: the runner moves it to the desk before any
session starts (`isRepair`). One a person or the runner moved to build for another reason is built there.

## Evidence and heads

A goal goes to review only with evidence for every item, run at the head it
publishes (`src/mc/goal-evidence.js`). The records are in `.evidence.json` in
the goal's directory, beside GOAL.json and LOG.md, not in the goal's text: the
brief (`renderGoalText`) never holds
them, and no LOG.md entry is written for one (the runner reads LOG.md to tell
whether a session spoke). A record is kept under the id the review's verdict
uses — `criterion <n>`, a preserve id (`V1`) or `obligation <area>` — and holds
`{ at, tool, model, role, heads, text }`: the head of every worktree of the
goal, the time, the writer's tool and model, and the evidence text. A
criterion's record also holds the criterion's text; a record whose text is not
the criterion's now counts as none.

- **Marks.** `mc goal criterion met <n> --evidence "…" | --evidence-file <path|->`
  (`-` is stdin, read verbatim) records the mark and the evidence. A build
  session's mark is refused when a worktree is dirty (`<repo> has uncommitted
  changes — commit them, run the check at that head, then record it`) or
  absent, and, for a version 2 goal, when no evidence is given; a version 1
  goal needs none. A person, decision or interactive Martin is accepted
  without worktrees and records the heads that exist.
- **Other items.** `mc goal evidence <p>/<g> <id> --text "…" | --file <path|->`
  records a preserve id or the area of a touched obligation. An unknown id is
  refused, listing the ids. Build, person, decision and interactive
  Martin may; review, mend, desk-prepare and learning are refused.
- **Dropping.** `criterion unmet` and `criterion set` drop the criterion's
  record; `criterion remove` drops it and renumbers the later ones.
- **The move to review.** A build session's `mc goal stage review` and
  `mc goal log --stage review` are refused, each item named, unless every
  criterion has a record at the current head of every worktree; every worktree's
  HEAD is `refs/remotes/origin/<its branch>` (the refusal names `mc publish
  --no-merge`); every repository has a worktree; and, for a version 2 goal,
  every preserve item and every `touched` obligation has a record (an
  `untouched` one is not asked). Martin, decision, a person and plan keep the
  check on criteria and parts only. mc judges presence and head, never whether
  the evidence is good: that is the review's.
- **Rejection.** A review's failed verdict on a move back to build or a repair-limit hold removes the records of the items
  its REVIEW.md marks NOT OK (`criterion <n>`, a preserve id,
  `obligation <area>`), so the repair gives them new evidence. The repair's
  commit makes every other criterion's mark stale, so the repair build runs
  every criterion's check again and records it at its new head; preserve items
  and obligations judged OK keep their records. A person's move back keeps
  all records.
- **Reading.** `mc goal show` prints an EVIDENCE part, one entry per record with
  its heads, time, tool, model and text, and marks `stale` beside a met
  criterion whose record is at another head. A review reads the evidence there.

## Done when its work has landed

Martin, 2026-11-03: *"När ett goal steg landas så måste status uppdateras
automatiskt till 'done'"*. Until then only a landing of the goal's own
`goal/<g>` pull request, queued by its green review, set `done`; work landed
from other branches — `ios-release/mc-asc` landed in six pull requests across
memoro and memoro-cli — left the goal for a person to close by hand.

- **A pull request carries its goal.** `mc publish` writes the pull request
  into the goal's `prs`, with an entry `Done: published <repo>#<n>` carrying
  `· by <role>` like every session entry, when it
  knows the goal: `--goal <p>/<g>`, else `MC_GOAL`, else the goal whose
  worktree it stands in (`goalOfPath`), else the one goal named as a
  `goal/<g>` branch is. A `--goal` that is no goal is refused before the push;
  found any other way, a goal that is not there is none. `mc goal pr` adds one
  by hand.
- **The merger tells the goal whoever queued it.** A job's goal is its own
  (`job.goal`, the review's `mc goal stage merge`), else the goal whose `prs` name it
  (`goalOfJob`, merger.js, over `programsGoals`). So a pull request a person
  queues with `mc merge`, or one `mc publish` queued, is the goal's too — but
  only in stage `merge`: before it, `mc publish` queues nothing and `mc merge`
  refuses (*No merge before stage merge*, below), so a person queues a goal's
  pull request with `mc merge` only after `mc goal stage merge`, never to skip it.
- **Done when all have landed.** Landed, and the goal carries no other pull
  request: stage `done`. Landed while it carries others: an entry with no
  change (`… the goal carries memoro-cli#1238 too — done when every one has
  landed or closed`). The runner's `settleLanded` pass (run.js), at most every
  five minutes, asks GitHub for the state of each pull request of every goal
  that is not finished and carries any, and sets `done` when at least one is
  merged and none is open or unknown (`prsLanded`) — however each
  landed: the merger, `mc merge --docs`, `--admin`, or on GitHub. A pull
  request GitHub cannot say about leaves the goal as it is. A pull request
  closed without merging is settled, not waited for: its entry's comment
  names it (`closed without landing: …`), and the runner and `mc goal stage
  merge` never queue it (`… closed without merging — not queued`). A goal
  whose every pull request is closed is not done. In `merge · ready`, the runner
  sets it `merge · Martin` once, with a comment naming the closed pull requests,
  and says nothing further for it. A goal with any open or unknown pull request,
  in another stage, or already blocked is unchanged. A pull request already
  merged is not queued either (`… already merged — not queued`); it counts as
  landed through `prsLanded`.

## The merger

A session sends a goal to `merge`. Every registered PR lands through the ordinary
measured round on the current base, reusing the session’s whole-selection receipt
(exact when tree and selection match, delta for selected main movement) and
measuring the rest. The squash is pinned to the head the round measured. The
merger does not re-check criteria or the reviewed head. Each landing is
recorded in LOG.md under the shared lock; when the last PR lands the goal is
`done`. A first or second failed merge sets `merge · blocked` and starts merge-only
recovery when the PR is not already queued. Mend returns it to `merge · ready`
for delivery again. The third failed merge sets `merge · Martin`. Failure
counting uses merger results in LOG.md, not mend-session starts; an interactive
ready entry starts a new cycle. An in-scope repair that cannot be completed
still uses the existing escalation path.
A pushed head leaves the queue with the goal still in merge for mend to re-judge
it. Ordinary requeue, offline backoff and dropped-goal ownership checks apply.
The merger does not resolve content conflicts.
The runner recovers missing queue entries after interruption; it executes the
existing decision and does not move a goal to `merge` on its own.

## Completeness gate

No goal needs a reading to leave draft (Martin, 2026-11-16: the draft reading is
removed). The move out of draft asks only that the goal is complete.

A goal leaves `draft` (to `build`, or to a later stage a plan or person names)
only when it is complete. Moving it to
`dropped` is not checked. The gate is in `logEntry`, after `refusedMove`, so
`mc goal stage`, `mc goal log --stage` and the status verbs share it; a refused
move exits 1 and writes nothing.

- **Parts** (version 2 goals only). The refusal names every lack at once: an
  empty outcome, no change item, no criterion, a declared rule area without a
  stand (a source area is asked none), a stand whose `--standard` path is not on
  origin/main of the repository it names, and a `page` a declaration names that
  is not on origin/main of its repository (the lack names the area, the page and
  that the repair is on that repository's main; an answer git does not give is a
  line with the reason). Only the move out of draft asks; a page that is gone
  never stops a review or `obligation set`. A question mc cannot answer (a git failure, an unknown repository, a
  failing declarations read) refuses with the reason. Items saying `every`,
  `only` or `no other` (whole words) without a premise id are not refused.
- **Show and areas.** `mc goal show` renders the goal's text, items, obligations
  and criteria. `mc goal areas <p>/<g>` proposes a stand for each rule area without one: touched, naming the change
  items whose `where` holds a path under the area's paths (or a directory above),
  otherwise untouched. The proposal is advisory.

## Stages

Each stage has one owner, and a goal passes each once:

- `draft` — the desk, or a person, writes the goal by hand. Its writer moves it
  to `build` when it is complete (*Completeness gate*); the runner starts no
  session on a draft (*Drafts*). A goal the runner cuts from a ready order is
  never a draft: it is written in `build · ready` (*A goal that is a part*).
  (Named `plan` until 2026-11-07.)
- `build` — the runner's build sessions, while it is `ready`; legacy `blocked` outside merge reconciles to Martin without a launch. Three sessions in a row without a commit or a criterion met, or five build sessions since it began building or was last set ready after a stop, stop it with `no progress:` and `Martin`; a build session that finds the goal wrong reports it with `mc goal defect`, which sends it to `desk`.
- `desk` — the desk's round, one for each goal, on one a review rejected, a build reported wrong or a review found without a pull request (*The desk's round*). The same stops as in build.
- `review` — one review session decides. A cut-short review is retried without counting; an ending subject to *Review recovery* above is retried once. A review that finds the order wrong says so in its NOT OK line.
- `finish` — no longer entered. A goal found in it (`finish · ready`) is moved to `desk` by the runner with a log entry.
- `merge` — the merger's; the runner starts no session, except one mend session for an unqueued merge failure.
- `done` — set by the merger or the runner when every pull request the goal
  carries has landed, by the runner for a verified no-change i18n handoff,
  by a person, or by interactive Martin for a goal with nothing to land
  (`done` under *The verbs*). Final.
- `dropped` — delivery abandoned (`mc goal drop`), by a person, decision or interactive Martin, from any
  stage. Final; it holds no later phase back, and is immediately finalized and
  archived when cleanup is safe. A dropped goal never wakes a mend session or
  accepts an old merger answer.

`Martin`, in any stage, starts no delivery session; its desk item goes through preparation and the decision pass ([mc-martin.md](mc-martin.md)). The existing display still says it waits on Martin: `mc goal list` says `<stage> · Martin, waits on
a person`, and the page's programme view marks its row `!` with the first line
of its last comment or question under it in red. `mc goal ready`
sets it ready in the same stage. A person, interactive Martin or decision may move a stage backward. `mc goal show`, `mc goal list` and `mc --json`
(`programmes[].goals[]`, with `stage` and `status`) all say `stage · status`.

## What a goal does not have

- **Criteria, not tasks inside the goal.** Criteria are data in GOAL.json,
  met when a session has run the check. Split ordered work into goals in phases.
- **No register.** mc writes GOAL.json, LOG.md, the current file while a
  session runs, and the `runs.tsv` row. Nothing else.
- **No owner, lease, revision or capability report.** Anyone may work in the
  worktree; the last entry says what was done.
- **Another model reviews, when one can.** The review is a session of its own
  role on a review candidate; the last build entry's model only when no other
  candidate can run on its plan.
- **No merge by a build session.** A build session publishes with
  `--no-merge`; a review session publishes nothing. A review's `mc goal stage
  merge` executes its decision for all registered PRs; a mend session requeues a red merge with it.
- **No merge before stage merge — mc refuses it.** A goal's pull request
  reaches the merger only when the goal is in stage `merge`, and the code
  holds it, not only the role text. `mc publish` for a publication that
  carries a goal in draft, build or review (or whose stage cannot be
  read) queues nothing, with or without `--no-merge`, exits 0 and prints one
  line naming the goal, its stage and `mc goal stage merge`; under `--json`
  its `next` is `mc goal stage merge <programme>/<goal>`. `mc merge` refuses
  with exit 1, before any round, landing or queue write, a request that names
  a pull request carried by such a goal — registered in its `prs`, or found by
  its head branch `goal/<g>` — whatever the caller, for several pull requests
  (none is queued), `--docs` and a documents-only pull request alike.
  `--admin`, `--check` and `mc merge watch` are not touched. `mc goal stage
  merge` queues through `queueMerge`, not through `mc merge`, so the hand-off
  works. A job already queued when its goal is moved back from `merge` still
  lands (a known gap of the merger).
- **No close-out document.** `mc goal archive` moves a finished goal aside
  and writes one row; nothing is written into a repository.

## A goal that is a part

Martin, 2026-11-21: a part of an order is a goal, with no rewriting. When a
programme's record is `ready`, the runner itself makes one goal for each part
of `README.md` that has none, with no session and no model
([mc-run.md](mc-run.md#the-cut-of-a-ready-order)). Such a goal is a version 2
goal file with one more key, `part`, the part's number. It is written in
`build · ready`, in the phase of that number, titled with the part's heading,
with the order's repositories and a `documents` entry labelled `Part <n>` that
points at the programme's `README.md`. It holds no outcome, change item,
criterion or stand, and needs none to start, to be handed to review or to
land. A goal without `part` keeps every rule on this page.

- **What it is read from.** The goal holds no copy of its part. `mc goal
  show` prints the goal's header, then the line `PART <n> — <name>, as
  README.md has it now`, the part and the order's sections outside its parts,
  as the document stands at that call; every session's prompt carries the same
  text. A repair programme with a release is read from its released copy.
- **Start.** `goalSession` starts a build on it without a criterion
  (`noCriteria` is false for it), and `mc goal list` does not say `no criteria
  — not started`.
- **The build.** The build and review roles are written for such a goal, and the prompt says so
  (`formLine`, `run-plan.js`); a goal with a text of its own is told that the section *A goal with
  criteria of its own* applies. The build session reads what Martin decided and the whole part, writes each
  reading of something unclear in the log as a line beginning `Read as:`, tries every case it
  names, runs what Proved by names at the head it publishes and hands over. A part that
  is wrong it reports with `mc goal defect`, which moves the goal to `desk · ready`.
- **The move to review** asks a build session for no criterion and no
  evidence record: every repository of the goal has a worktree with nothing
  uncommitted, and its HEAD is the published branch. A refusal reads `<p>/<g>
  is not moved to review — its worktrees are not clean at a published head —`
  and one line per problem: `<repo> has uncommitted changes — commit them, then
  publish that head with mc publish --no-merge`, or the published-head lines
  of *Evidence and heads*.
- **Progress** for the runner's stops is a moved HEAD, as for any goal with no
  criterion met; the stops themselves are unchanged.
- **A part that has left the order.** A goal whose part number is no longer a
  heading of `README.md` starts no session, and `mc goal list` shows in its
  Next cell `its part has left the order — restore Part <n> in README.md or
  drop the goal`. Nothing is dropped by code. A landed goal's part that is
  edited afterwards causes nothing.
- **Phases.** Its phase is its part's number. The phases of a programme that
  holds such a goal are never renumbered, on archive, drop or `mc goal phase`,
  and `mc goal new --phase` and `mc goal phase` leave holes there
  (`partProgramme`).
- **Review** is a judgement and a report (Martin, 2026-12-26: *"Det finns inga absoluta regler. Granskningen ska
  göra en bedömning ok till merge eller inte. Sedan ska den skriva en överlämning/rapport till desken som vill få
  input till hur den kan förbättra bygget."*). The reviewer uses the build and weighs whether it is what Martin decided,
  whether it works, what nobody asked for and what it harms; something small does not stop a build that is right in the
  whole. The prompt asks
  for no `untouched`, `seen` or `write-back` line (`goalReviewPrompt`); on a
  later round it still names the previous heads and the NOT OK line.
  `REVIEW.md` is the head line of each repository and one line, `part: OK` or
  `part: NOT OK — <why>` (`requiredIds`, `checkVerdict`). No other id is asked, and below a
  NOT OK stands the report to the desk, in free text; an OK has nothing more. No area is read for it and `MC_REVIEW_WRITE_BACK` is not set.
  The round at the desk and its limit are as for any goal.
- **The last goal.** The cut adds one more goal after the parts,
  `<programme>-documentation`, titled `Documentation`, with
  `"documentation": true` in place of `part`, in the phase after the highest
  part ([mc-run.md](mc-run.md#the-cut-of-a-ready-order)). `cutFromOrder`
  (`goal-parts.js`) is true for it, for the i18n goal and for a goal with
  `part`, and every rule of this section reads that one predicate: it starts and moves to review
  with no criterion, and is
  reviewed by the one `part` line, where the question is whether the pages
  describe what the programme built. `mc goal show` prints its fixed text,
  `DOCUMENTATION — the last goal of programme <programme>`, and then the
  order whole. A build session on a part writes no `docs/technical/` page;
  this goal writes them, so that they describe what now runs. An order has
  no part named Documentation: `mc programs state ready` refuses one
  (*No Documentation part* in [mc-run.md](mc-run.md#the-cut-of-a-ready-order)).
- **The i18n goal.** Where a repository of the order has the step, the cut also
  adds `<programme>-i18n`, titled `i18n`, with `"i18n": true` in place of
  `part`, in the same phase as Documentation. It holds no text: `mc goal show`
  prints its task and then the order whole. Changes go to review, judged by
  the one `part` line; its sessions run on subscriptions only. For a result
  with nothing to publish, the build submits the runner-issued evidence
  handoff in its log without moving stage. The runner alone can complete this
  handoff from `build · ready` to `done · ready`, with
  `Done: Verified i18n completion without changes` and the verified revisions,
  targets, results and evidence in LOG.md. Its ordinary `done` display and
  lifecycle apply, including safe archival. No other kind of goal gains a
  no-change completion handoff
  ([mc-run.md](mc-run.md#the-i18n-goal)).

## Drafts

The runner starts no session on a draft (Martin, 2026-11-21): `goalSession`
gives none for `draft`, and `runGoal` refuses one (`skipped:draft`). No
session plans either: a ready order is cut by code into goals in `build`
(*A goal that is a part*).

A draft is its writer's to finish and move to `build`:

- A draft made without `MC_HEADLESS=1` is held from creation (Martin,
  2026-11-15; `hold` in The verbs) while its author writes it. Moving it to
  `build` frees it. `mc goal release` removes the hold without moving it, and
  the draft stays its writer's.
- A draft a planning session left before the cut became code is not finished
  by any session: its writer or the desk finishes or drops it.

A consumer that waits for a producer is in `build` in a dependent phase: the
phase holds it (*Phases*), not the stage. The acceptance setup is established
by the build session in its worktree
([mc-plan.md](mc-plan.md#acceptance-setup-at-build)). Broader programme design
and proposal intake remain interactive; the no-draft and daily-proposal turns
stay removed.
