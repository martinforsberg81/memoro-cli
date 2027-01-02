# The system (mc)

The `mc` command, the runner, the merger, the gate, the roles, verbs and task references in `canon/`, and how mc sessions plan, build, review and land work. The source area of the system itself: what is striven for here, the decisions that hold and where the assets are. Nobody owns an area and no programme belongs to one. The index is memoro `docs/technical/README.md`, which names the pages of the other areas; the code and these standards are in memoro-cli.

## Aim

- "One developer drives many tracks at once: the work is delivered at high quality, the system maintains and improves itself, and only the right kind of question reaches him. This is a direction, not a finish line: the programme is not done because a piece of work is." (Martin, 2026-11-14; programme `mc`)

The enduring direction in this historical quotation is the area direction. Its
programme-survival implication is superseded by the 2026-11-15 bounded-programme
decision below; it is not an active programme lifetime instruction.

- "Every mc session can be opened from any computer, survives a lost connection and feels local." (Martin, 2026-11-14; programme `mc-server`)

## Closer

Measured, with the baselines of 2026-11-14 (programme `mc`):

- No technical question waits on Martin. Baseline: of 22 non-reserved questions asked since 2026-11-12, 15 went to him, about half of them technical.
- No goal waits on Martin for a mechanical reason (a third failed merge, a session that ended early). Baseline: eight places in `src/mc/run.js` set `Martin` without a question.
- The same mistake is not made twice: a question Martin rejects, or a decision he overturns, changes the instructions. Baseline: nothing did this.
- No finding waits unread. Baseline: 282 proposals waited, and nothing woke for them until Martin opened a plan session.
- Every programme page says where it stands. Baseline: nearly every README described landed work as under way.
- Work lands the first time and is verified where users meet it. Baseline: 50 % of merge attempts passed first time, 4.4 sessions per goal, and done meant merged, not deployed and checked.

On main now:

- Opening or resuming the desk supplies a fresh snapshot and tells the session to wait for Martin's instruction. The page's first page draws the open horizons, and a horizon's view the programmes that serve it; programmes that serve none share the row `No horizon`.
- Ordinary programme review is advisory. The desk reads the current order for
  feedback and returns to review only when a changed part needs it; the
  ordinary `state ready` command does not enforce review.
- Before an order is set ready, programme review assesses the acceptance
  procedure and its prerequisites. The [runner cuts the ready order](../mc-run.md#the-cut-of-a-ready-order)
  directly into build; no planning session runs. The build session establishes
  the setup in its worktree before it builds
  ([acceptance setup](../mc-plan.md#acceptance-setup-at-build)).
  During delivery, goal list and show report the evidenced outcome and who
  acts next when available. A build that has more in-scope work records a
  bounded continuation instead of presenting the goal as ready for review
  ([goal verbs](../mc-goals.md#the-verbs)).
- Setting a revised order ready from draft after dropping old goals allows those parts, including a dropped Documentation goal, to be cut again. A drop after the recorded ready minute does not by itself start replacement work, and setting an order that is already ready ready again keeps its ready time and cuts nothing new ([the cut of a ready order](../mc-run.md#the-cut-of-a-ready-order)).
- A cut goal never takes a name a goal has used in any programme, live or archived. Setting an order ready is refused if the order already names a Documentation part, and [programme review](../mc-plan.md#programme-state-and-advisory-reading) refuses such a desk order before spending a reading on it; the [cut adds that goal itself](../mc-run.md#the-cut-of-a-ready-order).
- [`mc run --billing <provider> first`](../mc-run.md#billing) uses the provider's API reserve for runner launches even before the plan is spent. It does not change provider selection or the plan-first route for interactive sessions. When the reserve is unusable or held, the runner falls back to a plan that still has room. A credit marked unusable in `billing-state.json` holds that provider's reserve until its recorded retry time, and a reserve switched off passes work to the next enabled reserve in the configured list; with no candidate left, work waits and names each reason.
- [`mc run --billing --refresh`](../mc-run.md#billing) runs the capacity readers once and reports the routes and refusals that remain. A current provider read can lift a quota or login refusal; it does not lift a host refusal.
- After a landing on the default branch, the merger [fast-forwards a clean source-linked installation](../mc-merge.md#the-installation-pull) of that repository on the machine; a failed pull never undoes the landing and is reported for a pull by hand.
- [`mc ask`](../mc-jev.md#the-context-sent) can still send a goal's documents after its worktree is released. It reads the goal branch, then `origin/main`, and says which supplied each document without creating another checkout.
- The [learning pass](../mc-martin.md#lessons-and-the-learning-pass) can
  publish an evidenced factual correction to one area page. It does not
  change held wording or create a repair order.
- [`mc repair`](../mc-plan.md#repair-drafts) takes an evidenced defect through
  independent review to a released order, or records a scope stop at
  the desk. The release binds the reviewed order and its evidence. The runner
  cuts a release into one goal per part and records it as reconciled
  ([the cut of a ready order](../mc-run.md#the-cut-of-a-ready-order)).
- A goal review judges whether the build is OK to merge; an OK leaves no report, remark or proposal, and a NOT OK
  leaves the desk a short report to make the build better from (Martin, 2026-12-26).
- The first failed goal review sends the goal to one automatic round at the desk, which may correct the order as well as
  the code. The second holds the goal for Martin's decision, and nothing goes back to build (Martin, 2026-12-26;
  [the desk's round](../mc-goals.md#the-desks-round)).
- No proof of a build needs a call to a model provider's API: development runs on the plans, and what only a real model
  could show is named as not measured (Martin, 2026-12-26).
- [`mc cloud`](../mc-cloud.md) runs goal sessions on Claude Code cloud machines beside the lanes here, once cloud lanes
  are set: the code is built, gated and looked at there, while the goal's record, the merger, deploys and every key stay
  on mc-server (Martin, 2026-12-27).
- [`mc i18n`](../mc-i18n.md) is the one register of app languages, taught languages and markets, and
  [the i18n goal](../mc-run.md#the-i18n-goal) translates an order's texts from it.
- The [runner](../mc-run.md#the-session) distinguishes a provider refusal from a review verdict. A review cut short without a new verdict can run again without counting as a death, and any other session cut short by its provider before it produced anything spends no attempt, failure or stop count.
- A merge, check or full run that still makes progress
  [runs to its end](../mc-merge.md#the-round-runs-to-its-verdict): no clock
  stops a round, only its no-progress watchdog (default fifteen minutes). A slow test is
  reported for development, not a reason to stop.
- [Gate receipts](../mc-gate-evidence.md#resuming-on-unchanged-content) can carry eligible passes forward after an interruption on unchanged inputs. A run with a caller-supplied code loader is [diagnostic](../mc-gate-evidence.md#diagnostic-runs-with-caller-supplied-loaders): it neither reuses passes nor supplies landing evidence.
- The runner's archive turn and `mc programs archive <programme>` share one
  writer. For a ready programme with at least one done goal, no live goals and
  no open desk act, the runner can archive without a second write-back reading or an
  archive-reader session. The page and `mc programs list` show a
  programme's archive status and attention reason, and read live programme
  membership only from `~/mc/programs/` and live goals: a repository's
  `docs/project/<programme>/` never keeps or revives a programme there, and no
  shelving receipt is written or checked
  ([programme archive turn](../mc-run.md#programme-archive-turn),
  [archiving a programme](../mc-plan.md#archiving-a-programme)).
- Every session is told that code, comments, tests and live production never
  reference archived programmes or `docs/project/`; they reference
  `docs/technical/` ([archiving a programme](../mc-plan.md#archiving-a-programme)).
- [Deploy](../mc-deploy.md#the-gate) ships only a tested version of memoro. memoro's main fills up and is neither tested whole nor repaired: at 02 Swedish time, and when a person asks with `mc deploy --move` or `--from-main`, main is [moved to `production`](../mc-deploy.md#production), tested whole there once and repaired there; only those repairs are accepted as pull requests on `production`, and they go back to main with a merge commit. A plain `mc deploy` picks what `production` holds; when that is not tested it [stands on a move](../mc-deploy.md#a-deploy-that-stands-on-a-move) and the runner carries it also when the terminal has closed. [Release by tag](../mc-deploy.md#release-by-tag) is the only way to production since 2026-12-27 (Martin, 2026-12-27): the tested version gives Martin one link, mc [notifies his phone](../mc-martin.md#notifications) that it waits, and only his press starts the GitHub release. The direct deployer remains as code without the authority to run. A version repaired on `production` is [an item at the desk](../mc-martin.md#durable-desk-items), and `production` stands still while it is open (Martin, 2026-12-26).
- A deploy preparation's servers wait in the dev pool's queue until a slot is free or the preparation is stopped; they do not take the interactive 15-minute admission deadline. A preparation of an older sha that is still running is not replaced when main moves ([mc-deploy.md](../mc-deploy.md#the-gate)).
- Once the rehearsal is in use, a deploy puts the commit the gate admits on staging and checks it there before production is touched; a red rehearsal ships nothing, and only a person, with a reason, goes past one that could not run; a person can switch the rehearsal off, and it is not run while staging lacks its model keys ([mc-deploy.md](../mc-deploy.md#the-rehearsal)).
- A goal-less mend whose launch argument would exceed 120 KiB has its prompt written to the session's scratch directory and the session is told to read it, rather than passed as a process argument ([goal-less main-red mend](../mc-run.md#goal-less-main-red-mend)).
- [memoro's whole test](../mc-merge.md#memoros-whole-test) is a move's — at 02 or when a person asks — and runner sessions [run behind it](../mc-run.md#sessions-run-behind-the-whole-test).
- Deploy reads a live commit reported with a `-dirty` suffix from stamped pins as the source commit it was built from; the no-backwards check still applies.
- [Language cutover](../mc-language.md) can run from the desk on Martin's recorded word without a terminal. An unmet local build step runs without asking; production expectations still stop the run, and a write that already holds is not repeated. Production reference reads, checks and writes require the kept D1-only key and use the shared release/dictionary writer slot.
- The helper preserves anonymous app suggestions in intake before it acknowledges
  them. The drain catalogues them through jev and keeps the original files in
  area suggestion stores; it creates no proposal, programme or goal.
- [`mc admin`](../mc-admin.md) is the personal operator terminal, with an authenticator sign-in and separate account grants and approvals. The legacy [`mc-admin`](../mc-admin.md) shows the latest completed nightly app and
  assistant usage ahead of the other usage windows and distinguishes a missing
  rollup from a measured zero.
- [`mc me`](../mc-admin.md#mc-me--the-owners-diagnostics) reads and repairs
  only the account it is signed in as, on production, through memoro's owner
  diagnostics door; it refuses any flag that names an account.
- The helper reads production's [error and failure
  counts](../mc-helper.md#failure-counts) through totals-key routes, not
  Wrangler, and reads no product or usage analytics. Each collect also writes
  [categorised signals](../mc-helper.md#daily-signals) per repository, with
  computed trends and a fixed rule for what is critical.
- A bounded [signals pass](../mc-martin.md#signals-pass), weekly and on a
  critical signal, files area proposals from those signals. It orders no work
  and changes no code; the runner delivers the faults it marks in existing
  functionality through the repair entrance.
- A repository that declares a [sweep](../mc-merge.md#the-sweep-after-every-landing)
  and whose main mc repairs has a small, fast part of the suite run on each main
  tip that lands, its reds handed to a main-red mend, as is a test file [as soon
  as it ends red](../mc-merge.md#a-red-file-is-handed-over-when-it-ends) in a
  whole-suite run of main. memoro's main is neither swept nor repaired; its
  sweep declaration is the rule check of a move. A red carries
  [its cause](../mc-merge.md#the-cause-of-a-red).
- An order whose end needs an act after the build declares a [desk
  act](../mc-plan.md#desk-acts); while one is open the programme is neither
  archived nor marked done, and `state ready` asks for the acts first.
- The skill's `SKILL.md` has every image a session makes generated with
  [`mc image`](../mc-image.md), never by calling Codex, an image API or
  another tool directly.
- Goal checkouts are made and [removed under their own
  lock](../mc-tidy.md), `runner/goal-worktrees.lock`; a `git worktree` add or
  remove is not held under the shared runner lock.
- [`mc backup`](../mc-backup.md) commits mc's records every hour, once
  `mc backup install` has scheduled it, to the private repository mc-state,
  together with code branches that are on no remote; `mc backup restore`
  writes them into mc on another machine. When no push has succeeded for six
  hours the desk's opening says so at its top
  ([status and the desk](../mc-backup.md#status-and-the-desk)).
  Its [scan](../mc-backup.md#the-secret-scan) stops a push on a production
  D1 query result (`d1-remote-result`) as on a credential. `mc shot` keeps no
  browser profile between logins; only the session is kept, in the keychain.
- The runner's daily tidy also removes what ended work leaves
  ([E, Y and D](../mc-tidy.md#e--residue-of-ended-work)): residue in archived
  goals, programmes and horizons once mc-state holds their records; landed
  local branches, and ended ones unchanged for 14 days after they are
  [archived in mc-state](../mc-backup.md#archived-branches); and finished
  desk, curation and Claude-job checkouts. Loose files under an `evidence/`
  directory are kept. A manual `mc tidy --apply` or a
  disk-pressure pass does not run these three. GitHub deletes a merged pull
  request's head branch ([merged head branches](../mc-merge.md#merged-head-branches)).
- A part of an order can wait for another programme, or for parts of its
  order, with the line ``Waits for `<programme>`.``; `ready` writes it as
  `phases.outside` and the runner opens the phase once that work is finished
  ([what a part waits for](../mc-run.md#the-cut-of-a-ready-order)). `ready`
  refuses an order with a part heading the cut cannot read.
  [`mc programs record`](../mc-plan.md#a-programme-with-a-record) can change an
  existing record's end and horizon.
- Every merge round reads the repository's test declaration from the
  candidate after the base merge, so pull request rounds regenerate declared
  derived files ([the measurement checkout](../mc-merge.md#the-measurement-checkout)).
- Outside rules (laws, platforms and provider terms) have one seven-line page
  per demand in memoro's `docs/legal/positions/`, listed by `mc legal rules`
  and tried and published through [`mc legal`](../mc-legal.md). Scope-changing
  parts of programme orders name ``Rule: `<case>`.`` and wait for their tried
  page on main before `state ready`. [`mc radar`](../mc-radar.md) runs as the
  third kind of signals pass, fetching providers weekly and law monthly from
  memoro's `docs/legal/sources.json` and handing up to five findings per run to
  `mc legal`.

## Decisions

- Three kinds of thing reach Martin: a product choice, a judgement (look, listen, try; superseded for orders by the 2026-11-17 decision below) and a reserved act (deploy, money, credentials, production data). Every technical question is decided by the system, by the goal, the standards, the app's pattern and established practice, and reported afterwards in a record he can read and overturn; a question that established practice answers is never his, also when it concerns privacy, security or cost (Martin, 2026-11-14; programme `mc`).
- `mc martin` is his one way in: he reads no ledger, queue or programme page himself (Martin, 2026-11-14; programme `mc`).
- `mc martin` may do everything: there are no limits in Martin's interactive sessions; what he says there is carried out, whatever it touches (Martin, 2026-11-16; programme `mc`).
- A goal stops on its own after five build sessions and waits for the desk (Martin, 2026-11-16; programme `mc`).
- Learning updates the information kept in the permanent areas. Repairs change existing functionality in memoro me or mc, using proposals, user feedback and error logs as inputs. These are separate activities. This replaces the 2026-11-14 decision that treated fixes to code, prompts and standards as the measure of learning (Martin, 2026-11-18; the desk).
- Every programme is an implementation plan, archived when its work is finished and written back. This replaces the 2026-11-14 idle-programme rule and the historical Aim quotation's programme-survival implication. For legacy programmes preserve the held Aim in the area without changing its meaning, finish active work in place, write back and archive by a supported route (Martin, 2026-11-15; programme `horizon`).
- Nobody owns an area and no programme belongs to one; areas are sources and references (Martin, 2026-11-15; programme `mc`).
- A horizon is always created in `mc martin`; the system never sets one. The manager's task is to keep the area texts curated (Martin, 2026-11-15; programme `horizon`).
- The order of the open horizons is the one priority, and candidates for new horizons are brought to the desk by the manager and become horizons only by Martin (Martin, 2026-11-15; programme `horizon`).
- The interactive `mc manager` entrance goes; a person's manual headless run stays (Martin, 2026-11-15; programme `horizon`).
- A change is ordered as a programme document — a repair programme when it is a set of small adjustments — and its goals are cut from it; only a change small enough to run through directly skips the document, and no change needs a horizon: Martin decides what is taken up and in which form (Martin, 2026-11-16; programme `mc`). This replaces the 2026-11-15 rule that small work runs as a goal without a horizon, one in flight per area, and that a user-promise change needs a horizon.
- For a bounded repair to existing functionality, a dedicated repair session may write the programme order, run programme review, revise the order in response to the findings, and release it to build. If the order goes beyond that remit, the session sets it to Martin. The same end and archival rules apply to repair programmes. This is an exception for the repair session to the ordinary desk authority over programme orders (Martin, 2026-11-18; the desk).
- A repair session may release only the current reviewed version of its order, after it has settled the findings. This release condition applies to orders under repair session authority. Ordinary programme review remains advisory (Martin, 2026-11-18; programme `learning-and-repair`).
- A horizon is a standing umbrella over one part of what is worked on, never finished, with a page for each part and an ambition as high as the best there is. Everything worked on has its place under one. An order is a version of a part and has an end (Martin, 2026-12-27; the desk). This replaces the period of one to two months of 2026-11-15.
- Sessions have one way to ask for advice, `mc ask`, not several (Martin, 2026-11-15; programme `reach`).
- The only questions directed to Martin are those about a reformulation of an aim, and about strategy and design at that level (Martin, 2026-11-15; programme `mc`).
- A programme with a record is bounded (Martin, 2026-11-15; programme `horizon`). The Documentation goal writes back what the parts made true. The runner then archives an eligible programme without a second reading: no live goals remain, at least one goal is done, and all archived goals are done or dropped. Martin retired the write-back reading and archive-reader on 2026-11-21: "Archive-reader är slöseri"; see [mc-run.md](../mc-run.md#programme-archive-turn).
- The ordinary programme path uses `draft`, `ready` and `done`. A person or Martin's interactive session (`mc martin`) creates a draft record, and Martin sets the state with `mc programs state <programme> draft|ready` (Martin, 2026-11-16; programme `plain-programmes`).
- A programme in draft starts no new plan, build, review or mend session; planning and build take nothing from a draft programme (Martin, 2026-11-16; programme `plain-programmes`).
- `mc programs review` is advisory: Martin's interactive session calls it when he wants, it writes PROGRAMME-REVIEW.md beside the programme, and nothing reads the report (Martin, 2026-11-16; programme `plain-programmes`).
- A part of an order is a goal, with no rewriting: code cuts a ready programme into one goal per part of README.md, with no plan session, every session on such a goal is given the part as README.md has it then, and a part waits for the part before it unless it holds the line `In parallel with the previous part.` The build session reads the part, writes what was unclear and how it read it in the log, and hands over when it considers the part done; it reports no goal defect. Review asks one question of such a goal: does the build do what the part says. The programme's last goal, Documentation, waits for every part and writes `docs/technical/`; a build on a part writes no page (Martin, 2026-11-21; programme `mc-parts-are-goals`). This replaces the 2026-11-16 rule that the planner cuts goals from README.md (programme `plain-programmes`).
- A programme reaches production as a whole. Martin deploys only once a programme has reached its end, so a part that lands on main is not yet something users meet, and the Documentation goal writing `docs/technical/` last is in time for every standard that asks for a page before a change ships. mc has no logic for this: no gate, hold or check in the build, merge or deploy. An exception is Martin's decision (Martin, 2026-11-23; the desk, desk item a161e706).
- A horizon has a basis file, and what is not designed is settled in a programme document (Martin, 2026-11-15; programme `programme-sign-off`).
- A programme is an order of what is to be built: temporary, archived when its work has landed, and of no interest afterwards. What must last is written in its permanent place before then: `docs/technical/`, the area page, or a proposal in its area (Martin, 2026-11-17; the desk).
- An order is buildable to its end without Martin: no visual or functional check of his (look, listen, try, accept, a step "on Martin's word") between ready and done. Everything he decides is decided in the document before it is set ready, and an act it needs is done before ready or after its end (Martin, 2026-11-17; the desk).
- Proposals live in the permanent areas, `~/mc/areas/<repo>/<area>/proposals/`, one folder per area page; no programme holds proposals and there is no ownerless folder (Martin, 2026-11-17; the desk).
- A deploy exists to get main into production (Martin, 2026-11-15; programme `mc`).
- memoro's `main` is not repaired at all: it fills up, is moved to `production`, repaired there and merged back, so the process is always the same and nothing is repaired twice (Martin, 2026-12-24; programme `deploy-on-production`). memoro-cli's red is repaired on `main`.
- No tmux in the interactive path, not even as a fallback: "Tmux är inte en fallback. Alldeles för dåligt." (Martin, 2026-11-13; programme `mc-server`).
- Claude sessions are used in the Claude app through Remote Control: every interactive Claude session mc opens carries Remote Control; Codex keeps its local terminal client (Martin, 2026-11-14; programme `mc-server`).
- The page mc draws stays English, and a waiting desk item is shown as its brief is written (Martin, 2026-11-15; programme `mc-page`).
- Plan review is removed: a complete goal moves from draft to build when its author says so: "Plan-review ska tas bort! Det är redan bestämt." (Martin, 2026-11-16; programme `no-plan-review`).
- The third agent tool is Antigravity CLI (`agy`), on Martin's Antigravity plan as a subscription like claude and codex, never an API key; the plan question is settled and not raised again (Martin, 2026-11-15; programme `antigravity`).

## Store

- `canon/` in memoro-cli: the roles, verbs and task pages that every session is started from.
- `.mc/areas.json` in each repository: the areas it declares, their standards, paths and questions. This page is the page of the source area `system`.
- The `~/mc` layout: programmes, archive, the areas' proposals, horizons, runner state and the desk's items, as [mc-layout.md](../mc-layout.md) describes it.
- `~/mc/martin/lessons/` — [lesson evidence](../mc-martin.md#lessons-and-the-learning-pass)
  used by the separate area-learning pass.
- `~/mc/runner/log/intake/<date>/` — the helper's
  [categorised signals](../mc-helper.md#daily-signals) and archived digests.
- `~/mc/martin/signals/` and `~/mc/runner/signals.json` — the
  [signals pass](../mc-martin.md#signals-pass)'s accounts and durable start and
  repair-delivery records.
- `~/.memoro/mc/nightly/<repo>-sweep.json` — the
  [sweep's history](../mc-merge.md#the-sweep-after-every-landing), separate from
  full-run history.
- `~/mc/runner/deploy-standing.json` — the [standing
  deploy](../mc-deploy.md#a-deploy-that-stands-on-a-move),
  `~/.memoro/mc/moves.json` — the [moves of main to
  `production`](../mc-deploy.md#production), and
  `~/mc/runner/production-repairs.json` — the [repairs made on `production` and
  their way back](../mc-merge.md#repairs-on-production); all separate from the
  deploy-attempt ledger.
- The [rehearsal's record](../mc-deploy.md#the-rehearsal) — D1 `memoro-staging-control`: whether it is in use or switched off, known schedule errors, staging's bookmarks and the release checks already green.
- `~/mc/i18n/register.json` — the [language and market register](../mc-i18n.md#the-file).
- `~/mc/runner/cloud/` — the [records of cloud sessions](../mc-cloud.md#how-a-session-is-started).
- The [tailnet file server](../mc-server.md#files-on-the-tailnet) exposes the desk's designs,
  design work, horizons, items and lessons beside programme files, not the
  desk worktrees.
- The private repository mc-state, with its local clone in
  `~/.memoro/mc/backup/` and its status in `~/.memoro/mc/backup-status.json`:
  the [backup of mc's records](../mc-backup.md#what-goes-to-the-repository) and
  of unpublished branches.

## Standards

- [mc-admin.md](../mc-admin.md)
- [mc-asc.md](../mc-asc.md)
- [mc-backup.md](../mc-backup.md)
- [mc-brief.md](../mc-brief.md)
- [mc-cloud.md](../mc-cloud.md)
- [mc-codebase.md](../mc-codebase.md)
- [mc-cut.md](../mc-cut.md)
- [mc-deploy.md](../mc-deploy.md)
- [mc-docker.md](../mc-docker.md)
- [mc-dormant.md](../mc-dormant.md)
- [mc-gate-evidence.md](../mc-gate-evidence.md)
- [mc-goals.md](../mc-goals.md)
- [mc-helper.md](../mc-helper.md)
- [mc-help.md](../mc-help.md)
- [mc-hooks.md](../mc-hooks.md)
- [mc-i18n.md](../mc-i18n.md)
- [mc-image.md](../mc-image.md)
- [mc-interactive-access.md](../mc-interactive-access.md)
- [mc-interactive-sessions.md](../mc-interactive-sessions.md)
- [mc-jev.md](../mc-jev.md)
- [mc-keys.md](../mc-keys.md)
- [mc-language.md](../mc-language.md)
- [mc-layout.md](../mc-layout.md)
- [mc-legal.md](../mc-legal.md)
- [mc-log.md](../mc-log.md)
- [mc-manager.md](../mc-manager.md)
- [mc-martin.md](../mc-martin.md)
- [mc-merge.md](../mc-merge.md)
- [mc-open-sources.md](../mc-open-sources.md)
- [mc-plan.md](../mc-plan.md)
- [mc-radar.md](../mc-radar.md)
- [mc-roles.md](../mc-roles.md)
- [mc-run.md](../mc-run.md)
- [mc-server.md](../mc-server.md)
- [mc-session-message-transport.md](../mc-session-message-transport.md)
- [mc-shared-deps.md](../mc-shared-deps.md)
- [mc-shot.md](../mc-shot.md)
- [mc-skills.md](../mc-skills.md)
- [mc-status.md](../mc-status.md)
- [mc-tidy.md](../mc-tidy.md)
- [mc-ui.md](../mc-ui.md)
- [mc-work.md](../mc-work.md)
