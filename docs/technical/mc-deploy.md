# mc deploy — one door to production, and a record of every time it opened

`mc deploy` prepares a **tested** version of memoro: a commit of the branch
[`production`](#production) that [a move](#the-move) tested whole and, where
red, repaired there. With no tested version newer than live, it
[stands on a move](#a-deploy-that-stands-on-a-move). The runner starts no
deploy of its own; it carries the one a typed command left standing and its
one retry.

With [the switch](#release-by-tag) on, preparation gives Martin a release link.
Only his press in GitHub publishes the tag and starts a release. GitHub then
rehearses it when in use and its keys are available, and ships it. It is the
only way to production: the cutover was 2026-12-27, when the Cloudflare,
container registry and personal GitHub logins were removed from mc-server
(Martin, 2026-12-27). The direct deployer described below remains as code
without the authority to run. Preparing a deploy needs
no press; releasing by tag is Martin's act (2026-12-25).

The verb is not the deploy tool. Memoro's `scripts/deploy.mjs`, ending in
*Verify live version*, owns the deploy; mc reimplements none of its steps.
What mc adds:

- **The reading**, of what ships, what is live, the gap, the whole test and
  the worktree.
- **The worktree and gate**, always mc's own deploy worktree for exact-commit
  testing, and the app's suites against a local server of that commit.
- **Admission and following**, through the [release by tag](#release-by-tag)
  or, before cutover, the detached host deployer. A closed terminal stops
  only the watching. `--dry-run` ships nothing. An unattended session
  (`MC_HEADLESS=1`) cannot initiate, withdraw or stop a deploy, or take it
  back.
- **The record** of the standing preparation, result, versions and check,
  including uncertain halfway stops. In tag mode the GitHub receipt
  supplies the outcome; in direct mode the process's row and log do.

Before it, mc knew about a deploy only after the fact, and only through that
webhook log — which had been writing nothing for weeks, and which memoro has
since removed ([`mc-helper.md`](mc-helper.md) § *the deploy section*).

## The sequence

```
mc deploy [--dry-run] [--json] [--from-main]
mc deploy --move
mc deploy --rehearse
mc deploy --without-rehearsal "<reason>"
mc deploy --known-schedule-error "<schedule>: <task>" --reason "<why>"
mc deploy --rehearsal off --reason "<why>"
mc deploy --rehearsal on
mc deploy --follow
mc deploy --stop-preparation "<reason>"
```

It takes no repository argument and never will: memoro-cli is installed, not
deployed. `REPO` is `memoro` in
[`src/mc/commands/deploy.js`](../../src/mc/commands/deploy.js), resolved to a
path through `defaultRepos(env)`, the same reading the page uses.

1. **Fetch and read.** `git fetch` of `origin/main` and `origin/production`. The
   sha that would ship is the **tested version** (`deployPlan`): the head of
   `production` when it is tested, else the head of the newest move that ended
   tested ([The move](#the-move)). Main's tip is never picked for being newer. The
   pick descends from the live commit, differs from it in content and was not
   taken back. The reading says what `production` holds, when it was tested and
   how many changes on `main` are not in it. Refs are shared by every worktree of
   a repository, so these reads stay here whatever branch this checkout is on.
2. **Where preparation runs.** Always mc's own deploy worktree,
   **`~/.memoro/mc/deploy/memoro`**, made detached when it is absent
   (`git worktree add --detach … origin/main`). Then, in that worktree,
   uncommitted files and commits that neither `origin/main` nor
   `origin/production` has are refusals (below). `--dry-run` names the worktree it
   would make in its reading and then makes it: the suites of step 6 are served
   in that tree.
3. **What is live.** The last `deployed` row of `~/mc/runner/log/deploys.tsv`
   when there is one; otherwise `GET https://meetmemoro.app/api/version`, which
   is public, tiny (`{ commit, build, build_time }`) and asked with `no-store`.
   The row is preferred because it is mc's own record of what mc shipped. Of the
   row, `live_commit` (what the script verified live) is read first, then `sha`;
   `/api/version` is the last resort. A live commit verified as `<sha>-dirty`
   (a tree with stamped pins) is read as `<sha>`, the commit it was built from. With nothing known to be live, any tested
   version can ship; a live commit the checkout does not have ships nothing.
   **Production never moves backwards:** a pick that is the live commit, holds
   the same content, or has it not as an ancestor, is refused, and again under
   the register's lock at final admission.
4. **The gap.** `git rev-list --count <live>..<sha>`. A sha the checkout does not
   have is *"the gap is unknown"*, never a number.
   **The reading.** With the live commit, the pick and the gap known, and the
   pick not older than what is live, memoro's `scripts/release/reading.mjs` says
   whether the release can be taken back and which change makes it not (*The
   reading* below); it is printed after the pick's lines, on `--dry-run` too, and
   changes nothing about what follows.
5. **The nightly.** `readNightlyHistory`
   ([`src/mc/nightly-history.js`](../../src/mc/nightly-history.js)) has the last
   full-suite measurement per repository with the commit it measured. When that
   commit is not the one about to ship, the line says so plainly — it is a
   reading a person weighs, and the gate (step 6) is what decides.

   When that version is not tested, with a move in progress, or when `--from-main`
   has to move main first,
   the sequence ends here: the deploy
   [stands on a move](#a-deploy-that-stands-on-a-move), and the runner runs the
   sequence again for the version the move tests.
6. **The gate**, on the pick, ([`src/mc/deploy-gate.js`](../../src/mc/deploy-gate.js)), after
   every refusal that costs nothing — a deploy running, a dirty or diverged
   deploy worktree — so none of them is found out after the gate's work. The
   verb first moves `production` to the pick, unless `production` is already past
   it. See *The gate* below. It prints its two readings
   beside the nightly line, and refuses when either is red.
7. **The release boundary.** In tag mode the passed gate makes a release link
   and follows GitHub, as described in [Release by tag](#release-by-tag);
   steps 8–12 below are the legacy direct-deployer path, not host operations
   after cutover. In direct mode a passed gate goes straight to the deployer; the one
   line that says so is printed under the register's lock once the deployer has
   started (step 8): `mc: deploying <short sha> to production in its own process
   (pid …) — after the gate round in flight, if any; the merge queue waits for
   it`. No such line is printed before a refusal. A follow cut with ^C before the
   admission ships nothing: the preparation goes on in its own process and the
   next `mc deploy` joins it.
8. **The deployer.** Under the register's lock — milliseconds, and held by no
   merge round — the record is read once more for a deploy in progress, an
   abandoned `running` row is closed, the deployer is started detached,
   ahead of the machine's other work (`deployPriority`: a systemd scope in
   `mcdeploy.slice` with a processor and disk weight of 10000 against 100, as
   the preparation is; nothing where systemd does not answer)
   (`deploy-run.js`, `ship` in `commands/deploy.js`, its output in
   `~/mc/runner/log/deploy.log`), and its row is written naming its pid. The
   terminal that typed it then follows that log (`followDeploy`) until the
   deployer is gone and answers with the row's outcome. ^C there stops the
   watching, not the deploy; `mc deploy --follow` watches the deploy going on
   again. No repository lease is taken: until ruling 30 the deploy waited up to
   eight minutes for a merge round to give it back, and gave up with exit 3.
9. **Placing the worktree at the pick**, in the deployer, after the admission — at the
   sha the gate measured, never at `origin/main` as it is by then. The deployer
   first takes the worktree's **holder** (§ *No lease*) — before the tree is
   placed or read, and it keeps it until the script has exited — and then places
   the tree with `placeWorktree`: what stands there and the pick are each on
   `origin/main` or `origin/production`, as is the local `production` when there
   is one; tracked files
   are unmodified, except the stamps a stopped deploy left, which are restored;
   then `git switch -C production <sha>`, and untracked strays are removed
   (`git clean -fd`, said in a line). A tree that does not meet this, or that git
   cannot read, is not placed: the row is completed `failed`, stopped at
   `moved`, naming what stood. A tree the exercise placed and something moved
   after the measuring is put back by this same placing, so what the suites
   measured and what is built are the same tree. A holder that is not given
   within 90 minutes completes the row `failed`, stopped at `held`, naming the
   holder; nothing was placed and nothing was deployed. mc then reads
   `rev-parse HEAD` in that worktree: when it is the sha the gate measured, that
   is what the success line names, the script is handed and the row records.
   When it is not, nothing runs: the row is completed `failed`, stopped at
   `moved`, naming the sha that stood.
10. **The script.** `npm run deploy` in that worktree, the process's environment
   passed through with two additions, always:
   `MEMORO_DEPLOY_BRANCH=production`, the branch the script expects, and
   `MEMORO_DEPLOY_SKIP_REMOTE_PREFLIGHT=1`. The script's own remote step
   (`ensureUpToDateWithOrigin`) would otherwise fast-forward the worktree to the
   remote branch and ship a commit that was neither the pick nor measured; with
   the variable it checks the tree and branch and leaves the commit alone. A
   rehearsed commit adds `MEMORO_DEPLOY_PINS_IN`, the file of container images
   the rehearsal built ([The rehearsal](#the-rehearsal)). Its output is in the deployer's log as it happens.
   Its stdin is closed: a wrangler that wants a login stops with its own words
   in the log. Do not sign mc-server in again: put the switch file back and
   release by tag.
11. **The branch, when the script made one.** Whenever `deploy.mjs` changed a
    tracked file of its own while it ran (today: it built and pinned a stale
    container image, which rewrites lines of `wrangler.toml`), it ends with that
    checkout clean on `production` at the deployed sha, the change committed on a
    new branch from that sha and pushed to origin, and one last
    line, `Deploy branch: <branch>`. When the output has that line the deployer
    opens a pull request from the branch to `main` (`gh pr create --base main
    --head <branch>`, titled and described by the branch's own commit) and queues
    it for the merger exactly as `mc publish` does (`mc merge memoro <n>`), and
    says `mc: <branch> → memoro#<n> <url> — queued for the merger`. The pull
    request is opened whether the deploy went through or failed, because the
    script pushes the branch in both. Opening or queueing can fail (no `gh`, no
    network, a refusal): that is one line on stderr and a phrase in the row's
    note, and the exit code and the outcome stay the script's. Once a pull
    request has opened, its number and URL remain in the terminal output and
    its number remains in the row even if queueing throws; the terminal says
    `— opened, not queued` and the row says `opened as memoro#<n>, not queued`.
    Until that pull request lands, a deploy of a later commit makes the same
    change again — it costs time, never a failure — and its branch gets a pull
    request of its own. A line that is not exactly `Deploy branch: <branch>` —
    the script's `Deploy branch not pushed: …` and `Deploy branch not recorded:
    …` say that the change could not be sent — opens nothing.
12. **The row completed** — outcome, build, the live version the script verified,
    the step it stopped at when it failed, and, when there was a branch, the
    pull request in the note (`<branch> landed through memoro#<n>, queued`;
    `opened as memoro#<n>, not queued (<why>)`; `has no pull request (<why>)`).
    The deployer then detaches the worktree from `production`
    (`git switch --detach`), so that no checkout holds the branch.

A reading (the shas are from a test's fixture, not a day's run):

```
mc: would deploy memoro 5b2d0000a1b2c3d4e5f60718293a4b5c6d7e8f90 — the change that would ship
mc: from /home/…/.memoro/mc/deploy/memoro — mc's own deploy worktree, on branch production
mc: live now 9f8e7d6 (build 812) — api/version, 2026-09-01 10:00
mc: 2 commits would ship
mc: production holds 5b2d000, tested 04:12 — 1 change on main is not in it
mc: the nightly has measured nothing here — this tree was not measured whole
```

The time is Swedish time, with the date before it when it was not today.

`--json` carries the reading, with `on: "production"`, `worktree`, `behind`,
`ahead` and `dirty`.

## Release by tag

The host switch is the file `~/.memoro/mc/release-by-tag`
([`release-switch.js`](../../src/mc/release-switch.js)): there, every command, session
and the runner release by tag, also after a restart; removed, mc takes the direct way,
which has had no login to ship with since 2026-12-27 and stops with production unchanged.
It is not a variable on the runner, because the gates the runner starts would inherit
it and mc's own tests of the direct way would go red. `MEMORO_RELEASE_BY_TAG=1` turns
it on for one process, and is what mc gives memoro's scripts. The pick, move (`--from-main`, `--move`), whole test, local suites,
release reading and red-suite repair still govern admission. Only the
execution boundary changes. See memoro's
[production-deploy.md](https://github.com/martinforsberg81/memoro/blob/main/docs/technical/production-deploy.md#release-by-tag)
for the workflow's admission, authority, writer queue and cutover prerequisites.

1. `src/mc/release-tag.js` reserves a dated sequence tag
   `release-app-<YYYY-MM-DD>-<n>-<short sha>` and creates a branch
   `mc-<tag>` at the exact tested full SHA. It verifies the branch and
   writes commit status context `mc/release` with state `success` and the
   exact tag as description. It makes **no tag**. The prefilled link is to
   GitHub's new release form (tag, target branch, title `memoro <short sha>`,
   body with live build, gap, tested version and rollback reading).
   A planned waiver or switched-off/not-in-use rehearsal is named first as
   `NOT REHEARSED: <reason>`.
2. The terminal, page and one desk item give the same link. Martin opens it
   from his phone or Mac and presses **Publish release**. Nothing ships
   until he does. A waiting link is not a running deploy and holds no move,
   test, merge, or dictionary writer slot; it does not expire or keep asking.
   The same pick/target gives the same link. A later newer descendant replaces
   an unpressed link by withdrawing its exact mark (state `failure`) and
   marking the new commit. Pressing the old link cannot admit production.
   A pressed/running release cannot be replaced by another preparation.
3. The runner follows the observed tag and its workflow run for the tested
   SHA. Ctrl-C or a lost terminal stops only watching;
   `mc deploy --follow` resumes it. A pressed tag without a matching run
   stops after five minutes and asks for inspection, not a second release.
   The terminal reports the run, its verdict and the new live version.
4. The follower matches `result-<run-id>-<attempt>.json` against schema, tag,
   run, attempt and SHA. A successful app result also identifies the shipped
   commit; it records the ordinary deployed row with the before/after
   Worker IDs, observed build, rehearsal state and compatibility reading,
   and requests the ordinary post-deploy check. An unavailable build
   readback is reported, not invented. It handles the returned image pin
   branch and green release checks through the existing PR/merge path.
   A staging-only success records no production deployment. Exit 0 means
   shipped (or successfully rehearsed for `--rehearse`); 1 otherwise.

The standing record `<work root>/runner/deploy-standing.json` holds
`release` (tag, target, SHA, branch, URL, status, run/attempt identity,
receipt context and lines), `lastRelease` and the take-back `act` intent
beside the standing deploy. Its state `release` follows the remote work;
the existing runner, page and desk read that record, not another deploy
queue. Waiting and stopped releases project to one desk item. The
preparation holder is distinct from other deployments by the same person;
the terminal also follows the repaired record's successor through
`follow_ids`.

**The notification.** When the runner first sees a link that waits for a
press, it sends one notification to Martin's phone with the link
([mc notify](mc-martin.md#notifications)). `notifiedAt` on the release is
written first, so a link is announced once. Nothing else about a release is
sent to the phone (Martin, 2026-12-27).

**Stops and retries.**

- A red rehearsal with production untouched withdraws the mark and asks for
  repair/test on `production`. If production has moved, it tests/repairs
  what now stands there. The repaired and tested version gets a **new link
  and press**, even when the fault was outside the code and the SHA is the
  same. The old tag remains refused. The existing follower keeps watching.
- A technical stop before production requests the existing repair and one
  retry: same tested version reruns the same GitHub run/tag, a new tested
  version needs a new tag and press. A missing result or a stop after
  production was touched counts as halfway; mc reruns the observed run once,
  then leaves a desk item with observed live commit and applied/not-applied
  migrations (or uncertainty). A retry intent is recorded before the
  request; a lost response is not a reason to send another. No repair or
  retry can make a tag on Martin's behalf.
- A `dictionary-run-active` result is a clean deferral. mc reads
  `dictionary rows` through the D1-only metadata bridge, clears only an
  owner whose host PID is known dead, and reruns the same tag once the
  dictionary slot clears. That deferral does not spend the halfway retry.
- Take-back dispatches the bounded act on the live app tag, automatically
  after a red check when compatible or via `mc deploy take-back`; see
  [The take-back](#the-take-back).

For example, the terminal and desk say:

```
mc: 5d6e7f8 is tested and ready — press to release: <link>
mc: 5d6e7f8 was replaced by 9a8b7c6 before it was released — press to release: <link>
mc: the release of 9a8b7c6 stopped: rehearsal red (startup limit) — production unchanged, repaired on production
mc: the release of 9a8b7c6 stopped at Container image pins after the databases changed — running it again
mc: deployed 9a8b7c6 as build 29340
```

## `production`

memoro's branch `production` holds the version being tested or shipped. It only
moves forward: mc's push is `git push origin <sha>:refs/heads/production`, never
forced. Three things move it:

- **a move** puts `origin/main`'s tip on it, on schedule or because a deploy or
  the check after one asked ([The move](#the-move));
- **a repair** of a red lands on it
  ([mc-merge](mc-merge.md#repairs-on-production)). No pull request is taken against it
  ([mc-merge](mc-merge.md#production-takes-no-pull-request));
- **`mc deploy`** moves it to the pick before preparing it, when `production` is
  not already past the pick. A push that fails is one line — `mc: production
  could not be moved to <sha> (<why>) — the deploy goes on with that commit` —
  and stops nothing.

What the repairs add goes back to `main` through one pull request, merged with a
merge commit, and the next move waits for it.

**Only a tested version ships.** `mc deploy` trusts the move's record and the
run history, not the branch: a commit pushed there by hand ships nothing.
`--rehearse` takes the version `production` holds, and only when it is tested.

## The move

memoro's `main` is not tested whole and its reds are not repaired there. It is
moved to `production`, tested whole once, and repaired there
([`move.js`](../../src/mc/move.js); the record is
[`move-record.js`](../../src/mc/move-record.js), `~/.memoro/mc/moves.json`). The
runner carries every move.

**When.** Once a day, at 02 Swedish time, when `main` holds something
`production` lacks by content, or `production` is not tested; and when a person
asks, with `mc deploy --move` or `mc deploy --from-main` (Martin, 2026-12-25).
The scheduled time is taken once, within its first ten minutes, and is passed
over while the runner is down, a move is in progress, a deploy ships or the
repairs of the move before are not back on `main`. A move deploys nothing by
itself. When `main`'s content equals a tested `production`, the scheduled move
takes `main`'s commit without a test and keeps the verdict.

**While a version is not green or waits, main is not moved** (Martin, 2026-12-26:
"Main får INTE flyttas till prod när vi har en pågående deploy process som är pausad
i väntan på besked från desken"). [`production-hold.js`](../../src/mc/production-hold.js)
says whether the version `production` holds stands in the way:

- its move ended untested. What `production` holds is then tested and repaired
  until it is green, with nothing taken from `main` (Martin, 2027-01-02: "Vi får
  absolut inte fortsätta kopiera in main till prod"); or
- it holds repairs and has had no answer: no deploy has started since, and its
  [item at the desk](mc-martin.md#durable-desk-items) is not closed; or
- its deploy stopped on a technical fault and [the repair](#a-stop-that-is-repaired)
  is not finished.

The scheduled move is then passed over, except that an untested version is tested
again at that time, as a move with the source `production`. A move of main asked for
before stays due and starts when the version is green and has its answer, and `mc deploy --from-main` and `--move` are
refused (exit 1) with what is waited for. Repairs still go back to `main`, and
`mc deploy` ships the version, or tests and repairs it first when it is not green.
When what it waits for cannot be read, nothing moves.

**What `production` holds already** can be tested and repaired on its own: a move
with the source `production` pushes nothing and does not wait for the repairs
before to reach `main`. `mc deploy` makes one when that version is not tested,
and the check after a deploy when it is red.

**What it does.**

1. Waits until the repairs of the move before are on `main`, then pushes
   `origin/main`'s tip to `production` (`mc: main moved to production at <sha7>
   (N changes) — one whole test of it; main stays open`).
2. Runs one whole test of it, in eight lanes (`MC_FULL_RUN_LANES`).
   A move after one that ended untested does not: the whole test that move
   made, or went on from, stands (`whole` on the record), and this one goes
   straight to step 4 with that test's reds, the tests that gave no verdict and
   what changed on `main` since the commit it measured. It says `— only what
   changed since the whole test of <sha7> is tested, with its reds, the core
   and the rule check`. Without a measured whole test to go on from, one is made.
3. Starts one session at the first red, while the test runs. It takes what is found
   meanwhile and lands each repair straight onto `production`
   ([Repairs on production](mc-merge.md#repairs-on-production)). The run says what is red
   by test file and command (`RED in 7 test files and 2 commands: …`).
4. Runs again, at the new head: the core, the reds by file and command, the tests
   that gave no verdict, and the tests the repairs reach (Martin, 2026-12-26:
   "Begränsad mängd tester körs om. Kärnan plus berörda tester"). Reached are the
   test files a repair changed and those that import a source it changed
   (`select_reached`). A move that went on from an earlier whole test also runs
   the rule check (the tests declared as members of the sweep), since changes of
   main came in after that test. At most three runs; a run that is red has its
   reds repaired in the same way.
5. Green: the version is tested and waits for a deploy, and the repairs start back to `main`
   at once. A repaired version is [an item at the desk](mc-martin.md#durable-desk-items).

A move is `waiting`, `testing`, `repairing`, `running`, and ends `tested` or
`untested`. It ends untested when something is still red after the third run,
when a repair fails twice or is dropped, or when a run cannot be measured twice
in a row. The repairs it made still go back to `main`, and one desk item says
since when there is no tested version; the next tested move closes it. A move
waits while another full run of the repository is claimed. A whole test that
cannot start by mc's own fault also queues a deploy mend
([A stop that is repaired](#a-stop-that-is-repaired)).

`mc test memoro --full` and `--sweep`, typed by a person, measure and report
only ([mc-merge](mc-merge.md#memoros-whole-test)).

## Which version a deploy ships

- **`mc deploy`** ships what `production` holds and takes nothing from `main`.
  Tested and not live, it ships at once. Not tested, it is tested and repaired
  there first. When it is live already, it says how many changes `main` has.
- **`mc deploy --from-main`** moves `main`'s newest to `production` first and
  ships that. When `production` already holds it tested, it ships at once.
- **`mc deploy --move`** makes that move and ships nothing; a later `mc deploy`
  ships the version. It takes no other flag.

## A deploy that stands on a move

When the version to ship is not tested, when a move is in progress, or when
`--from-main` needs one, `mc deploy` **stands**: it joins the move in
progress — or the one made after it, when the one in progress lacks what is
needed — or asks for one, records the standing deploy, wakes the runner and
follows it ([`deploy-standing.js`](../../src/mc/deploy-standing.js)):

```
mc: production holds 5b2d000, which is not tested — it is tested and repaired there now, with nothing taken from main; the deploy ships it when it is tested
mc: nothing tested is newer than live 9f8e7d6 — moving main to production now; the deploy ships it when it is tested
```

**The runner carries it**, so a closed terminal does not end it and ^C stops
only the watching. When the move is tested, the runner runs the `mc deploy` verb
for its version — the gate, the rehearsal and the deployer as above — under the
holder `runner for <holder>, <time it was typed>`, with a typed
`--without-rehearsal` carried along. **One typed command ships at most one
version**: a deploys row with that holder that is no refusal means the deployer
was started, and no second one is. A refusal saying another run holds
production (a deploy, a language run) is tried again. A red suite or rehearsal of
the version is repaired on `production`
([A red is repaired on production](#a-red-is-repaired-on-production)), and the
deploy waits again.

**A repaired version pauses it** (Martin, 2026-12-26: "meningen är att deploy pausas i
väntan på besked från desken"). When the tested version holds repairs, the move's own
or those of the untested moves before it, the deploy typed before them does not ship.
It ends `paused`, with nothing prepared, and the desk has the repairs as [an
item](mc-martin.md#durable-desk-items). The answer is `mc deploy`, typed again (with
`--without-rehearsal` again when it was given): it ships the tested version
`production` then holds. A version that turned green without a repair ships by itself.
A release by tag is not paused: it only prepares a link and waits for a press.
Since the deploy has ended, the repairs go back to `main` at once. `production` stands
still until the answer ([The move](#the-move)).

In direct mode a second `mc deploy` while one stands reports it, exits 0 and says `mc: it ships
by itself when it is tested, or pauses for the desk when it was repaired; mc deploy
--follow watches it, --stop-preparation "<reason>" withdraws it`. `--follow` prints the move's lines and the deploy's as
they come, and exits 0 when the version shipped and 1 otherwise; while the
standing deploy's own preparation or deployer runs, it follows that instead.
`--dry-run` starts nothing: it says `mc: mc deploy would <what> and ship what it
makes when it is tested`, or, with a deploy standing, `mc: a deploy stands:
<line>`. `--json` prints `{ standing: … }`.

It ends with one of:

| line (after `mc: `) | why |
|---|---|
| `deployed <sha> as build <n> — main as of HH:MM and N repairs` | the tested version shipped |
| `the deploy is paused: <sha> is green after N repairs, and the desk says whether it ships — mc deploy ships it` | the version was repaired |
| `nothing shipped: the move of HH:MM ended untested — <reason>` | the move ended without a tested version |
| `nothing shipped: the deploy of <sha> failed — <note>` | the deployer ran and failed |
| `nothing shipped: the deploy of <sha> was interrupted — a repair and one retry are queued` | the deployer died ([A stop that is repaired](#a-stop-that-is-repaired)) |
| `nothing shipped: the move this deploy stood on is no longer recorded` | the record was lost |
| `nothing shipped: <note>` | another refusal of the version |
| `the deploy is withdrawn — <reason>; the move goes on`, or `… its repairs go back to main` | `--stop-preparation` |

The record, `<work root>/runner/deploy-standing.json` (schema
`mc-deploy-standing`), holds the one standing deploy: its holder, move, version,
state (`waiting`, `preparing`, `release`, `shipped`, `paused`, `nothing` or `withdrawn`) and the
lines said.

## The reading: whether the release can be taken back

Once the plan is known — the live commit, the pick and the gap between them —
and the pick is not older than what is live, `mc deploy` says whether the release
for those commits can be taken back and, when it cannot, which change makes it
so. It is a reading and nothing else: it never refuses, holds, asks or changes
whether, when or by whom a deploy starts. The rules are memoro's, in
[`docs/technical/release-take-back.md`](../../../memoro/docs/technical/release-take-back.md)
(a migration added, changed, removed or renamed; a Durable Object, binding,
container or configuration change the provider cannot roll back; a production
act declared in `scripts/release/production-acts.json`), and they are written once, in memoro's
`scripts/_lib/release-reading.mjs`. mc runs the script and reads what it prints;
it holds no rule of its own.

[`src/mc/take-back.js`](../../src/mc/take-back.js) (`takeBackReading`) uses no
checkout. `mc deploy` runs in the bare repository `~/mc/repos/memoro.git`, which
has no working tree and so no script, and a checkout can be behind or on another
branch, so the pick's own `scripts/` is written out as the pick has it
(`git archive` into `tar -x`) into a directory of its own under the system's
temporary directory, and `node <dir>/scripts/release/reading.mjs --repo <path>
--from <live> --to <pick>` runs there, bounded at 60 s. The directory is removed
whatever happened. The script prints one JSON object — `schema_version` 1,
`can_take_back`, and `reasons[]` of `{ kind, what, file, commits[{ sha, subject }] }`
— and exits 0; mc accepts exactly that object, and nothing else is a reading.

A reading that could not be made is `no`, never "unknown, so yes": the script is
not on the pick (a pick from before it existed), it exited non-zero, it printed
something that is not the object, it did not finish in 60 s, or no live commit is
known so there is no range. The line then says `this release is read as one that
cannot be taken back — reading not made: <why>`, and the deploy goes on.

The reading is made before `--dry-run` branches, so a dry run says it too, and it
is printed after the pick's lines:

```
mc: this release cannot be taken back — 1 change makes it so:
mc:   migration-before: migrations/0411_x.sql: `auto before`; the previous build is not known to run on the new schema (bc3de65e3c Add x (#1))
```

`mc: this release can be taken back — nothing in it is one the provider cannot roll back`
is the line when it can. At most five reasons are spelled out, each with the
commits that brought it; the rest are counted (`… and 2 more`). `--json` carries
the reading as `take_back` — `{ made, can, reasons, why }` — beside the rest of
the plan, on a dry run and on a deploy, and `take_back` is `null` when the pick
is not newer than what is live, because no reading is made then. The record keeps it in
`take_back` and `take_back_why` (*The record*).

## mc's own deploy worktree

The script runs in `~/.memoro/mc/deploy/memoro` and nowhere else. mc adds it
detached when it is absent and **never removes it**. It is on branch
`production` while a deploy places and builds in it and detached after, so no
other checkout is asked for the branch and nothing on this machine has to stand
on `main`. `mc language` reads and writes from a checkout of `main`, and leaves
this worktree on it when no other checkout has `main`
([`mc-language.md`](mc-language.md)).

It lives under `mcHome()` and never under `~/mc/`: a checkout there is a
workarea to `listWorkAreas` and to the runner's `closeWorkareas`, and a deploy
checkout is not a goal worktree and is not listed as one.

`deploy.mjs` needs nothing from outside the tree it runs in — it resolves its
own `ROOT` from its file, and `npm run deps:ensure`
(`scripts/ensure-worktree-deps.mjs`) installs a fresh worktree's dependencies
itself, so mc runs no `npm ci`. One thing is worth knowing: the container
deploy-state cache is read through `git rev-parse --git-path
memoro-deploy-state.json`, which in a linked worktree resolves to that
worktree's *private* git directory (`.git/worktrees/<name>/…`), not the shared
one. A first deploy from a worktree that has not made one before therefore
plans a full container rollout — *"no local record of a successful full
container deploy"* (`determineContainerPlan`, `deploy.mjs:719`) — which is
slower, never less than the deploy asked for.

The worktree may stand on a commit of `origin/production` that `main` does not
have yet. `mc language` refuses while it does.

## What it refuses, and with what code

Typing `mc deploy` is the decision (Martin, 2026-11-15), so the verb asks nothing: every refusal below is made before the
deployer starts and ships nothing. An unattended session has nobody who typed
the deploy, so it is refused.

| situation | code | what happens |
|---|---|---|
| a positional argument, or a bad flag | 2 | usage; nothing read |
| `--without-rehearsal` with a blank reason or with `--rehearse`; either of the two with `--dry-run`, `--follow` or `--stop-preparation`; `--known-schedule-error` without `--reason` or with any other flag; `--rehearsal` with anything but `on`, or `off` and a `--reason`, or with any other flag | 2 | usage; nothing read |
| **the rehearsal is red** | 1 | names the step and the reason; refused row with the rehearsal's cells; the red is repaired on `production` and the deploy stands on it ([The rehearsal](#the-rehearsal)) |
| **the rehearsal could not run** | 1 | names why and the two ways on; code `rehearsal`, not technical; refused row |
| `--without-rehearsal` where no rehearsal has been could-not-run, the last was red, or that one was of a commit this one does not come after | 1 | says which; code `rehearsal`; nothing is deployed |
| `--rehearse` while a move or the repair of a deploy's red is in progress, or `production` holds no tested version | 1 | says which, then `— nothing was rehearsed` |
| `--dry-run` | 0 | the reading, and it stops there — no row, no deployer |
| no checkout of `memoro` on this machine | 1 | says so; this verb deploys that repository and no other |
| the checkout has no `origin/main` | 1 | says so |
| **mc's deploy worktree has uncommitted files** | 1 | `the deploy worktree <path> has N uncommitted file(s), and the deploy would ship that tree … — nothing was deployed`; refused row; code `own-dirty`, technical. Nothing is stashed, reset or discarded |
| **mc's deploy worktree has commits neither `origin/main` nor `origin/production` has** | 1 | refused row naming the path and the count; code `own-ahead`, technical |
| `git worktree add` for the deploy worktree failed | 1 | says so; refused row |
| **the pick is the live commit, or live is not its ancestor** | 1 | production never moves backwards; refused row naming both, and again at final admission |
| **the pick, or main's tip, is a taken-back commit or before one** | 1 | refused row, code `taken-back`, naming the take-back; again at final admission (*The gate*, the floor) |
| the worktree cannot be placed at the pick, or stands on another commit after the placing | 1 | the deployer's row completed `failed`, stopped at `moved`, naming what stood; nothing spawned. Run it again |
| mc's own worktree is held by another process for 90 minutes (a deployer, `mc language`) | 1 | the deployer's row completed `failed`, stopped at `held`, naming the holder; nothing placed or spawned. `mc deploy` again waits for it once more. The exercise of the suites has no such bound: it waits while the holder lives, saying so each minute, and refuses only a holder whose pid is gone and never released it (stale state, technical) |
| **an unattended session** (`MC_HEADLESS=1`) | 1 | *"an unattended session does not deploy — a deploy is made by whoever types it, and no one typed this (headless, MC_HEADLESS=1); nothing was deployed. mc deploy --dry-run is the reading."* — before any fetch, history read, full run or suite, and no row: nothing was read. `--dry-run` and `--follow` are allowed |
| `--accept-red` or `--drop-release` | 2 | usage, saying what replaced it: only a tested version ships and `mc deploy` makes a move when there is none; there is no release branch to drop, and `--stop-preparation` withdraws a standing deploy |
| `--stop-preparation` with a missing or blank reason, or with any other flag | 2 | usage; nothing stopped |
| `--stop-preparation` under `MC_HEADLESS=1`, with nothing to withdraw or stop, or if the stop could not be recorded or confirmed | 1 | says why; see [Stopping a preparation](#stopping-a-preparation) |
| `take-back` under `MC_HEADLESS=1` without `--dry-run` | 2 | says so ([The take-back](#the-take-back)) |
| **what `production` holds is not tested, a move is in progress, or `--from-main`** | 0 / 1 | no refusal: the deploy [stands on a move](#a-deploy-that-stands-on-a-move); 0 when its version shipped |
| `main`'s content is live, or was taken back | 1 | `nothing to deploy: …` |
| the repairs of the move before are not back on `main` and wait at the desk | 1 | `nothing moved: the repairs before are not back on main (memoro#<n>, at the desk)` |
| `--from-main` with `--rehearse`, `--follow` or `--stop-preparation`; `--move` with any other flag | 2 | usage; nothing read |
| a deploy already stands | 0 | reports it; `--follow` watches it |
| the standing deploy's version is no longer one it can ship | 1 | `<sha> is not a version this deploy can ship`; code `standing`, not technical |
| **the pick is no longer green when the preparation reads it** (a newer run of the same commit was recorded since the pick) | 1 | names what the history says now; refused row, the gate's cells filled |
| **a gate suite is red** | 1 | names the suite and what it states: its closing `verdict: ` lines, at most ten, verbatim and without the prefix, then `whole output: <path>`; a red suite that closes with none is *"suite `<name>` failed (exit N) and states no verdict; whole output: `<path>`"*. The red is repaired on `production` (`suite:<name>`) and the deploy stands on it; code `red`; refused row |
| **a suite could not run** (the server never came up, a suite never started, a holder's pid gone and never released) | 1 | names the suite and why, with `whole output: <path>` where there is one; code `suites`, technical: queues the deploy mend; refused row |
| another deploy is running | 1 | names its sha, start and pid; refused row. There is no queue |
| **a language run is running** | 1 | names its manifest, start and pid; refused row *"a language run of `<manifest>` is running"*. A language run writes to the same production ([`mc-language.md`](mc-language.md)) |
| the deployer could not be started | 1 | row completed `failed`, stopped at `start` |
| the script ran | 0 / 1 | `deployed` or not, read from the row when the deployer is gone |
| ^C while following | 130 | the deploy goes on; `mc deploy --follow` watches again |

A deploy worktree that is absent is not on this list and is not a refusal: mc
makes it. One that stands behind or past the pick is not one either: step 9
places it.

The decisions among them — a deploy or a language run already running, and the
worktree refusals — are each written to the record as `outcome: refused` with
the reason. They are deploys somebody meant to make, and the page and the brief can only see
them if they exist.

Which of these stops is **technical** is one function (`classifyStop`, `src/mc/deploy-repair.js`), and it is read from the
stop, not from a list of notes: a row `failed` at any `stopped_at`, and a refusal because mc's machinery could not do its part
(the deploy worktree could not be made or placed, `git status` failed in it, mc's own deploy worktree is dirty or
ahead of both `origin/main` and `origin/production` — state mc owns, which a repair may mend — the preparation could not run, a gate suite *cannot run*, or the suites
could not start). These are not: a usage error, `--dry-run`, the headless refusal, another deploy or a language run
in progress, a pick that would move production backwards, an unmeasured pick, a red gate suite or a red or stalled full run (a run that names `cut_files`, files it never finished, is read as stalled) (code `red`: a measured red is
memoro's and is repaired on `production`, below; `red` stays outside the classification so a refusal on it starts no deploy retry), a
replaced or deliberately stopped preparation, and a standing deploy's version that can no longer ship. A
stop nobody has classified is technical. The code `rehearsal` (a rehearsal that could not run, a red one, a refused
`--without-rehearsal`) is not technical either: the fault is at the provider or goes to a repair on `production`.
Only a technical stop queues a deploy repair ([A stop that is repaired](#a-stop-that-is-repaired)); a `red` stop is
repaired on `production` ([A red is repaired on production](#a-red-is-repaired-on-production)), and a standing deploy
ships the repaired version
([A deploy that stands on a move](#a-deploy-that-stands-on-a-move)).

A refusal is exit **1** rather than 0 on purpose, so `mc deploy && …`
does not carry on as though it had shipped. There is no exit for a missing
terminal: the verb does not look for one.

`--dry-run` writes no row at all. Nothing was attempted, and a row per person
checking what would ship would drown the ones that matter.

### Stopping a preparation

`mc deploy --stop-preparation "<reason>"` takes a non-blank reason and no other
flag. It is a typed action, refused under `MC_HEADLESS=1`, and never stops the
deployer. It first withdraws the standing deploy, when there is one
(`the deploy of <sha> is withdrawn — <reason>; the move goes on`, or
`…; its repairs go back to main`); once the
standing deploy's deployer has started it cannot be withdrawn
(`<sha> is being deployed to production — it cannot be withdrawn`). Then it
stops a running preparation. Under the preparation register's lock, mc checks that the live pid
is the preparer for the recorded sha and start. It writes `ended`,
`result: 'stopped'` and the reason before sending SIGTERM. The preparer's own
completion cannot overwrite that stop; an existing watcher can still read it
if a newer preparation replaces the active record.

SIGTERM and SIGHUP abort the preparer's local exercise and rehearsal. The stop
waits up to 60 seconds for the preparer and its recorded local suite or server
groups to end. It then kills remaining processes only where
their identities still match, and checks that they ended. An unverified live
group is not signalled by number. If shutdown cannot be confirmed, the command
reports that the stop was recorded and exits 1, not success.

A confirmed stop exits 0 and says `stopped the preparation of <sha> started
<time> (pid <pid>) — <reason>; no mend is queued`. With none running it says
`no preparation is running — nothing was stopped` and exits 1, unless a standing
deploy was withdrawn, which exits 0. A watcher of
the stopped attempt exits 1 with the reason. The deploy panel shows
`PREPARATION STOPPED` in yellow with the reason, not a failure. The next typed
deploy can start a new preparation. Only the recorded intent makes the stop
nontechnical: a starter that disappears with no end record is still
`interrupted`, a technical stop when `mc deploy` was waiting for the result.

## The gate

Martin, 2026-11-14: tests and gates move from the merge to the deploy and the
daily run. A merge no longer carries a whole-suite measure
([`mc-merge.md`](mc-merge.md)); what ships does, here. The gate is
[`src/mc/deploy-gate.js`](../../src/mc/deploy-gate.js), called from
`gateStage` in `commands/deploy.js`, and it measures the commit that would ship
and no other.

**Which commit.** The pick is the tested version of step 1 (`deployPlan`). The
history is read as it stands: a deploy starts no full run of its own, and only a
tested pick is prepared. With none the deploy
[stands on a move](#a-deploy-that-stands-on-a-move); `--dry-run` then says what
the deploy would do, and starts and prepares nothing (`--dry-run — nothing was
started`).

**The floor: a taken-back commit is no pick.** A commit that is the
`takes_back_sha` of a take-back row, in any outcome, every commit before it, and
the same content under another commit, is no candidate (`takenBackFloor`), and
the final admission asks again (refusal code `taken-back`). A green test does not
bring back a commit that production's check found red; a later commit that is
tested does ship, and a later deployed row also ends the desk entry of *The
take-back*. When `main`'s tip is under the floor and nothing else can ship, the
deploy says `nothing to deploy: <tip> was taken back and main has nothing
newer`, and the plan line names a take-back of the live row and an open desk
entry. A commit the checkout does not have is no floor it can apply.

**The whole suite.** `fullRunVerdict` reads the history the full run writes
(`readNightlyHistory`), with the moves' verdicts in it (`withMoveVerdicts`: a
head a move made tested counts as green), for *exactly* that sha. A green run of
an older commit is no run of this one. A run that stopped because of the machine
or the runner (`fetch`, `lease`, `busy`, …) measured nothing and is passed over.
What is left says:

| state | what it means for the commit |
|---|---|
| `green` | it can be the pick; the gate says so, with the run's time, duration and counts, and goes on |
| none | not measured: the gate refuses |
| `red` | the gate refuses, naming the red files and commands |
| `stalled` | a run that began and never finished its suite: refused like a red |
| `unmeasured` | the run stopped for a reason that is not the machine's and measured nothing: refused, never green. A move, or `mc test memoro --full`, measures again |

The preparation reads the pick's run once more. If a newer run of the same
commit was recorded since the pick and is not green, the gate refuses before the
suites, naming the commit, what the run says and, for a red, `whole output:
<path>` and the repair that holds it, when one does.

**The preparation, in a process of its own (2026-11-14).** The suites and the
rehearsal take many minutes, and must survive the terminal or the page's SSH
connection that asked for them. Everything the verb does before its deployer —
reading the pick's recorded full run, the suites below and the rehearsal — is
therefore a *preparation*, run by a detached process ([`src/mc/deploy-prepare-run.js`](../../src/mc/deploy-prepare-run.js),
[`src/mc/deploy-prepare.js`](../../src/mc/deploy-prepare.js), started with
`startDetached` like the deployer) and recorded in
`~/mc/runner/deploy-prepare.json` (`{ sha, pid, started, stage, log,
ended, result, reason, error, output_dir }`, with `holds` (the `production
holds …` line) when the pick is tested, `rehearse` and
`live` when the preparation rehearses and `rehearse_only` for `--rehearse`;
`output_dir` names the directory for whole suite and command output when
present). `stage` is `starting`, `full-run` (the recorded run is being read;
none is started), `suites`, `rehearsal` or `done`. The terminal and the page's deploy
panel only watch it: ^C, a closed SSH session or a restarted page stops
the watching, not the work. The record is found again from disk.

Each preparation writes its own `~/mc/runner/log/deploy-prepare-<started>.log`
(the start timestamp made filename-safe). The preparer, `--follow`, the page
and a deploy mend's copy use the path in that preparation's record. Old
records without a path still read the legacy `deploy-prepare.log`. At startup
the preparer removes per-attempt logs not written for more than 30 days,
except the current record's log and any named by an unfinished deploy mend.

A preparation is **joined by exact sha**, and reused only while the history's
current verdict for that sha equals the one recorded (a run that went red since
is not trusted), decided under the register's lock so
two terminals cannot both start one (`prepareStage`):

| the record says | `mc deploy` |
|---|---|
| running, same sha | follows it — *"already being prepared … following it, not starting a second"* — and goes on to the deployer when it is green |
| done, same sha, green | goes straight to the deployer; nothing is measured again |
| done, same sha, red | the refusal as if it had run here. The main-red mends that hold the red are read as they stand now (`withMendsNow`): one landed or dropped since is not named |
| another sha, still running (main moved) | refuses without replacing it — *"a preparation of `<x>` is still running … let it finish, or stop it with `mc deploy --stop-preparation`"* — so the running preparation finishes uninterrupted |
| another sha, already ended (main moved) | a new preparation, said in one line: *"the last preparation was of `<x>`, main is `<y>` now — starting a new one"* |
| its process gone before it ended | *"interrupted at `<stage>`"*, and a new one |
| stopped by a person | *"the preparation of `<sha>` was stopped: `<reason>`"*, and a new one when asked and its preparer and local groups have let go |
| done, and the deploy rehearses | the finished rehearsal is reused only when it was green, of this commit, with production where it then was; otherwise the commit is prepared and rehearsed again |

**A preparation is never silent (2026-11-14).** The suites and the rehearsal take
minutes; a watcher that sees nothing for that long cannot tell a long stage from
a stuck one. Whatever stage the preparation is in, its log has a line at least
once a minute, and the terminal (`mc deploy`, `--follow`) shows that log as it
grows, as the page's deploy panel shows its last line and when it was said. A
minute with no line from the stage itself gets the preparation's own beat
(`prepare`, `PREPARE_BEAT_MS`): `mc: still preparing — <stage>, <n> min so far`.

`--dry-run` starts no preparation: with a tested pick it reads the full run and
runs the suites in its own process. `--follow` follows a preparation as it
follows a deploy.

**What a full run says while it runs.** The test run writes a progress line each
minute — `progress — <done> of <files> test files done, <n> running, <n> red so
far, <m> min <s> s elapsed` (`suiteProgressLine` in `repo-gate.js`; a batch of
files counts its own files exactly, a whole suite against the tracked test files,
`~`). Files done and running are counted from a test file's process starting and
exiting (`test-progress-preload.mjs`), which node's reporter shows only after the
files before it have reported; a red is a failed test counted once, not the
suites that failed because it did. A run that cannot count files says
`test files not counted` and still gives the reds and the elapsed time. A starter
that follows another full run (`awaitClaim`) says once a minute `still following
the full run of <sha> (<holder>), <n> min so far`; the holder is named as below.

**One full run of a sha at a time, whoever starts it.** Two doors start a full
run: `mc test <repo> --full` and the runner. For memoro the runner's is a
[move's](#the-move), and the typed one
[measures and reports only](mc-merge.md#memoros-whole-test). A deploy starts
none.
Each claims the run first in `<mc home>/full-runs.json`
([`src/mc/full-run-claim.js`](../../src/mc/full-run-claim.js)): `{ repo, sha,
pid, started, verb, groups }`, decided under a lock of the history's own root.
Each full run adds its test batch and command gate process groups to the
claim as they start. A claim stays live until its starter has exited or
released it **and** no group it still owns is alive. A claim
overlaps another of the same repository when the shas are equal or either is
unknown (`mc test --full` does not know what the fetch will find). A starter
that finds a live overlapping claim does not start a round: it follows the run
(`awaitClaim`) and reads its answer from the nightly history; a run that died
without writing one is no answer, and the follower starts its own once the
claim ends. A known, different sha is another tree and
waits for the run in flight (`waitFor`), then claims: a repository has one
checkout for its full run (`<slug>/full`), and a second run must never prepare
it under the first. A full run takes its own checkout and no
repository lease (2026-11-14: it stopped twice at `lease` because the merger
held memoro.git) and is written to the history. Wait lines name `pid <pid>` while the starter
holds the claim, or `the suite of a stopped starter (group <pgid>)` when only
a group does. If a starter is killed, the next run waits for the orphaned
groups instead of killing them or checking out code under them.

**An interrupted round.** A gate round whose process is gone without an end
record is settled by whoever reads it next (`settleInterruptedRounds`,
[`src/mc/repo-round-log.js`](../../src/mc/repo-round-log.js)): an end line,
`stopped_at: 'interrupted'`, *"process N ended without an end record"*, is
appended under the round's own run id, and the page shows it for a day beside
the deploy panel — never a round that is "running" forever.

**The app, used — against exactly the pick.** `exerciseApp` reads the suites
declared in memoro's `.mc/test.json` from the pick's tree (below) and runs them against local servers of
*exactly* the pick, started the way `mc test dev` starts one (`ensureAppServer`).
The servers are the **deploy worktree's own** (`~/.memoro/mc/deploy/memoro`),
placed at the pick, so the suites measure the tree the script then builds in;
the shared checkout `~/mc/self/memoro` is not used, however dirty, on whatever
branch or held it is. The order is fixed: the **holder** is taken (§ *No lease*;
the exercise waits while the holder lives); the tree is **placed** at the pick
by `placeWorktree`, the function `ship` places with (step 9), and a tree it
cannot place makes every suite cannot-run naming what stood; the declaration is
read from the tree at the pick; each server is **ensured in that worktree** —
the static server, the app server and each revive after a server left mid-run —
**unpinned**, since the tree was placed and nothing follows main; and the commit
each server serves is checked against the pick after every ensure and revive: a
server of another commit, or one started on uncommitted changes, makes the
remaining suites cannot-run. The servers take **dev-pool slots** and wait in
turn. After the exercise, passed or refused, the servers it started are stopped
and the holder is released; a server that was already there is left running.

An initial server or a revive goes **first** in the dev pool's queue, ahead of
everyone who asked earlier, gate rounds included (Martin, 2026-12-26: "en deploy
körning ska alltid vara först i kön"), and names its place and the holders each
minute. It stops no server in use to get one. A deploy preparation does
not inherit the interactive 15-minute admission deadline: it stays in the queue
until the pool admits it or the preparation is stopped. The configured cap, memory
floor and rules for reclaiming stale servers are unchanged. If the required tiers
cannot fit under the configured cap even with an empty pool, the exercise refuses
before starting a server. A pool fault still refuses, and the registration and
health bounds still apply once the slot has been reserved.

The gate refuses, as suites that cannot run, when the checkout has
uncommitted changes (`git status --porcelain`), when the server was started on
uncommitted changes (`built_from.dirty`), or when the server serves another
commit. The tests assert the commit the server was started on.

**Which suites gate: the shipped commit says it.** The suites, how each runs and
which of them gate are read from the `.mc/test.json` of the commit being shipped
(`gateSet` in `deploy-gate.js`). A missing or invalid declaration makes the
suites *cannot run*, which refuses. The check after a deploy reads the deployed
commit's the same way.

**A suite that does not gate a deploy.** A suite declared `"gate": false` with a
required, non-empty `"gate_why"` is not run by `mc deploy`, is never a refusal,
and is named once with its reason in the reading (`not run: they do not gate a
deploy (gate: false in this commit)`). `mc test dev` and `mc test prod` run it as
before. A declaration with `gate: false` and no `gate_why` is invalid.

**A suite that only measures time is never a gate** (Martin, 2026-11-15). A
suite whose verdict is wall-clock time — a latency budget, a timeout under
load — measures the machine as much as the tree: the server's load decides it.
It is declared `"gate": false` with a `gate_why` that says so. mc cannot tell
such a suite from its argv, so this is a rule for whoever writes the
declaration, not something mc checks. It is the first case of a general rule
(Martin, 2026-11-15): a run made to go on — the merge round, the full run a
deploy reads, the gate suites of a deploy — never makes time a verdict. A long
round, a slow test or a measurement over its bound does not refuse, stop or
delay a deploy; it is recorded with what was slow and by how much
(`~/mc/runner/too-slow/<repo>.tsv`). What stays is the bound on what never
ends — the round's no-progress stall, the never-ends bound of a test, a server
or an account that never came up, a tool that never answers, a preparation
whose process is gone — and it is a fault, repaired, not a slow test. A wait
the preparation makes for a server slot or for a holder is said each minute and
is no refusal while the thing waited for is alive.

**What a suite says of itself, and where its whole output is (2026-11-16).**
The whole output of every gate suite and command of a preparation is written, as
it runs and uncut, stdout and stderr in order, to
`~/mc/runner/deploy-prepare/<started>/<suite>.log` (`<started>` is the
preparation record's own, `src/mc/gate-output.js`); the full run's whole output
stays where the nightly run keeps it. What a suite states is the closing lines
of its output that begin `verdict: ` (nothing but blank lines after the last
one): the profile, test or assertion that failed, with the measured value
against its bound, in words. mc shows those lines, at most ten, verbatim and
without the prefix, followed by `whole output: <path>`, in the refusal, the
row's note, the page and `mc deploy --follow`; it reads no other line for a
reason and never guesses one out of a dump. A red suite that ends without such
lines is refused as *"suite `<name>` failed (exit N) and states no verdict;
whole output: `<path>`"*, and is itself the defect its mend repairs. The
contract for the suites is in memoro's `docs/technical/testing.md`; memoro's
write-smoke closes with its verdict lines. A directory of a refused preparation
is removed only when its stop is settled — a later preparation whose gate is
green, or the shipped deploy — and never while an unfinished repair names a
file in it.

A suite that gates and fails refuses with the above and with code `red`. One
that cannot run (the server never came up, a suite never started) refuses with
code `suites` and says why. A suite that exits with the declared skip
code (78) is named as skipped with its reason and does not refuse.

### A red is repaired on production

A red is memoro's. A red gate suite or a red rehearsal of the version is repaired
on `production`, once per stop, with the path of the whole output, which the
repair's record holds while it is unfinished
([mc-merge](mc-merge.md#repairs-on-production)). The member is `suite:<name>`
(`{ name, exit, verdict, output_path, sha }`); the mend's prompt gives its
verdict lines and the path, and no `mc gate` of a file by that name. The
preparation says `… — production unchanged; repaired on production, run n of 3`
and a standing deploy waits for the repaired version. After three runs that are
still red it says `nothing shipped: <why> is still red after 3 runs`. When
`production` is already past the version, a move is made instead and the deploy
ships what it tests. The repairs go back to `main` when the deploy ends. A red
rehearsal under `--rehearse` alone is reported and repaired by nobody. A whole
test's reds are the move's ([The move](#the-move)).

A stop that is mc's own — a suite that could not run, a server that never came
up — is the deploy mend's, never a repair of memoro (*A stop that is repaired*).

**The reading** shows both results beside the nightly line, and each suite on
a line of its own; then, with no refusal, the admission and the deployer.

**Nothing goes past a red.** No flag ships a commit whose full run or gate suite
is red: it is repaired and the repaired commit is measured, and the refusal
says so (`nothing goes past a red — it is repaired and the repaired commit is
measured`). A commit that is not tested is never the pick. With a tested pick
`--dry-run` runs the suites too, so that the whole reading is in front of
whoever reads it.

**Headless.** `MC_HEADLESS=1` refuses a deploy before any fetch, full run or
suite. An unattended session is told it does not deploy, because nobody typed that deploy, and that `--dry-run` is the reading. `--dry-run` and
`--follow` stay allowed — they change nothing. The Claude hook rule
`headless-deploy` ([`src/mc/hooks.js`](../../src/mc/hooks.js)) is kept as the
first line; the verb's own refusal is the second, and the only one under Codex,
whose hook has no such rule.

**What it never does.** It never refuses or delays a merge — it runs in this
verb and in a move only — and it reimplements nothing of `deploy.mjs`;
what it hands the script is environment variables, never a new flag:
`MEMORO_DEPLOY_SKIP_REMOTE_PREFLIGHT=1` and `MEMORO_DEPLOY_BRANCH=production`
(step 10) and the ones named under
[The rehearsal](#the-rehearsal). The record keeps the verdicts (below).

## The rehearsal

A commit the gate admits is deployed whole to staging and checked there before
production is touched. Staging is memoro's own environment, with its own Workers,
data and made-up accounts, and memoro says what it is
([staging-setup.md](https://github.com/martinforsberg81/memoro/blob/main/docs/technical/staging-setup.md));
in direct mode mc only calls memoro's scripts
([`src/mc/rehearsal.js`](../../src/mc/rehearsal.js) decides,
[`src/mc/rehearsal-staging.js`](../../src/mc/rehearsal-staging.js) runs them in
mc's deploy worktree).

In tag mode `--rehearse` makes a `release-staging-…` link after the
same gate, and requires Martin's press. The GitHub workflow runs the
rehearsal after the press and stops without production writes. An app tag
rehearses there too, rather than in host preparation. The same verdict and
starting-point rules below apply; host-specific commands, file storage and
key lookup describe the direct path only.

**When it binds.** `mc deploy --rehearse` measures the commit like a deploy,
rehearses it and ships nothing. The first green one puts the rehearsal in use, and
from then on every deploy rehearses first. Until then a deploy says
`mc: staging is not in use yet — mc deploy --rehearse makes the first one` and
ships as before. `--rehearse` takes the tested version `production` holds.

**When it stands down.** Two things keep a rehearsal that is in use from being run,
and neither stops a deploy: production ships on the full run and the suites, and the
deploy says in one line why it was not rehearsed.

- **The switch.** `mc deploy --rehearsal off --reason "<why>"` turns it off for every
  deploy that starts after it, until `mc deploy --rehearsal on`. It is a person's: an
  unattended session is refused it. On does not put a rehearsal in use that never was.
- **Missing model keys.** In direct mode, while mc-server's secret store lacks one of staging's own
  keys (`STAGING_OPENAI_API_KEY`, `STAGING_ANTHROPIC_API_KEY`,
  `STAGING_GOOGLE_AI_API_KEY`), nothing is rehearsed; once all three are there it
  binds again. In tag mode GitHub reads `STAGING_KEYS` in the
  `production` environment; missing, empty or unreadable staging keys skip
  the entire app rehearsal and are named in the receipt. Staging-only
  releases cannot succeed without them.

In both, `--rehearse` is refused with the reason. A preparation already running keeps the
rehearsal it started with.

```
mc: the rehearsal is switched off since 2026-12-23 (<why>) — mc deploy --rehearsal on turns it on
mc: not rehearsed: staging has no STAGING_GOOGLE_AI_API_KEY
```

**Where it sits.** In direct mode it is the preparation's stage `rehearsal`, after the suites, so
a closed terminal does not stop it; only a commit the gate admits is rehearsed.
A take-back is not rehearsed. One rehearsal runs at a time.

**What it does**, in order:

1. **Staging is put where production stands:** the live commit with the live
   migrations applied. It is left as it is when it already stands there.
   Otherwise, when bookmarks younger than 29 days exist, its queues are paused and
   purged, its databases restored to them, the live commit deployed and the
   migrations brought to production's list; when that is not enough, staging is
   removed, made again and given the live commit. Production is only read, for
   the names of its applied migrations. An unknown live commit, or one without
   `scripts/staging/rehearsal.mjs`, is *could not run*.
2. **The commit is deployed** with `npm run deploy` under
   `MEMORO_DEPLOY_TARGET=staging`. The deploy writes the container images it
   built to the file named by `MEMORO_DEPLOY_PINS_OUT`.
3. **Staging is read:** it must answer the commit, and every migration production
   has must be applied.
4. **The queues are resumed** and memoro's rehearsal checks run against staging
   (`rehearsal.mjs check`), told the desk's known schedule errors and the release
   checks already recorded green.

**The verdict** is `green`, `red` or `could-not-run`. A fault at a provider —
including a container registry that takes no push and an address nobody answers —
is *could not run* and is tried once more before the deploy says so. A network
fault inside the dependency install or a `docker build` reads as red.

```
mc: rehearsal of 1a2b3c4 green in 14 min — deploying to production
mc: rehearsal of 1a2b3c4 could not run: <reason> — production unchanged; mc deploy tries again, mc deploy --without-rehearsal "<reason>" goes past it
mc: rehearsal of 1a2b3c4 red: <check or step> — production unchanged; repaired on production
mc: rehearsal of 1a2b3c4 red: migration <m> (<reason>) — production unchanged; repaired on production
```

**Red** ships nothing and no flag of a deploy goes past it; the switch turns the
rehearsal off as a whole. It is repaired on `production`
([A red is repaired on production](#a-red-is-repaired-on-production)), as the
member `suite:rehearsal`, or `rehearsal:<migration>` for a migration that failed,
and the repaired commit is rehearsed (in tag mode only after its new press).

**Could not run** ships nothing. A typed `mc deploy` tries again. `mc deploy --without-rehearsal "<reason>"` goes past it, only after a
rehearsal of that commit (or one it comes after) was recorded could-not-run; the
reason goes on the record and first in the tag link's text; missing keys are
not a could-not-run waiver.

**Known schedule errors.** `mc deploy --known-schedule-error "<schedule>: <task>"
--reason "<why>"` puts one scheduled task on the desk's list; the rehearsal no
longer goes red on it. An unattended session is refused this, `--rehearse` and
`--without-rehearsal` as it is refused a deploy.

**The images.** When a rehearsed commit ships, the deployer hands the pins file to
production's deploy as `MEMORO_DEPLOY_PINS_IN`, which takes the images built from
the same inputs instead of building them again.

**Afterwards.** When the commit of the last green rehearsal has shipped, mc keeps
bookmarks of staging's databases, which is what step 1 restores to. Keeping them
is never more than a warning.

**Release checks** are files under memoro's `tests/release-checks/`, run only in a
rehearsal, each for the one release it arrives with
([`src/mc/release-checks.js`](../../src/mc/release-checks.js)). Those green in the
rehearsal of a release that then shipped are recorded and not run again, and mc
opens one pull request from a branch `release-checks/<sha>-<time>` that removes
them, queued for the merger. A file that has changed since is a new check. The
removal changes neither the deploy's outcome nor its exit code; one that could not
be opened is opened by the next release that ships.

**The record.** In tag mode it lives in the separate D1
`memoro-staging-control`. mc uses the kept dictionary key in
`scripts/release/host-control.mjs rehearsal read/patch` for status, the
on/off switch, known schedule errors and green shipped checks. GitHub
writes last verdicts, bookmarks and green check blobs there. The desk imports
the existing record before enabling the path, even without staging keys.
Unavailable metadata refuses rather than being reset. In direct mode
`<mc work root>/runner/rehearsal.json` holds whether the rehearsal
is in use, whether it is switched off, the known schedule errors, staging's bookmarks, the last rehearsal, the
one running, and the release checks already green. A file
that cannot be read is not overwritten. The row in `deploys.tsv` carries the
verdict ([The record](#the-record)), and the deploy panel shows the same words as
the terminal.

### Scoped administration credentials in releases

Memoro's production release seeds the three initial automation key hashes
after schema preparation, inserting only missing rows. It never reinstates
stopped or replaced keys, including on a release retry. Staging provision and
release seed their own missing rows, using explicit staging scope keys
when present and otherwise deriving the initial values independently by
scope from the staging site-login encryption secret. No production key can
seed staging or local development. No new GitHub secret is needed for this
initialization.

The pre/post-deploy error-count reading uses the totals key
(`ADMIN_TOTALS_KEY`), as does the still-running drain report; on staging
they use its own totals key. The closed app's still-running read checks the
live non-revoked hash without updating last use or writing audit, so the
drain check does not itself become a database writer. The managed test
evaluation uses the tests key (`ADMIN_TEST_KEY`, or its staging
counterpart), restricted to the managed test account. Neither key performs
personal acts; these require `mc admin` with its authenticator sign-in and
code approvals as specified in [mc-admin.md](mc-admin.md).
The retired shared admin token is no release or evaluation credential.

## No lease, and one deploy at a time

Until ruling 26 the verb held memoro's repository lease for the whole deploy;
from it, only for the fast-forward and the read of the sha; since ruling 30
(2026-10-09) not at all. A merge round holds that lease for its whole gate, so
any hold made a deploy wait for the merges. A merge landing on
`origin/main` after the placing changes nothing the build sees.

In tag mode mc refuses while a pressed release is running, but a waiting
link holds nothing. The remote queue in `memoro-forms-en` serializes release
and fixed production acts (take-backs first among waiting jobs), also
excluding a dictionary writer. The host does not take a deploy worktree
holder for the remote run.

In direct mode what keeps two deploys apart is the record: a `running` row whose pid is alive
is a deploy in progress (`runningDeploy`,
[`src/mc/deploys.js`](../../src/mc/deploys.js)). It is read before the preparation
— nobody prepares for a deploy that cannot start — and again under the register's lock,
where the new row is written. There is no queue (Martin, 2026-10-09: *"Vi skulle
kunna låta deploy vara utan kö."*): a second deploy is refused and run again
when the first is done. While a deploy stands on a move, a second typed
`mc deploy` reports it and starts nothing.

### Memoro's lane is the deploy's while it builds (2026-10-18)

No repository lease, but the machine's heavy gate lock: once the rounds in
flight are done (`waitForGate`), the deployer takes `gate-running.json` with
`mode: 'deploy'` and gives it back when the script ends, whatever the outcome
(`holdHeavyLane` in [`src/mc/commands/deploy.js`](../../src/mc/commands/deploy.js)).
`mc test`, the nightly loop and the page see a heavy round, and a `mc gate`
started meanwhile runs [`src/mc/await-deploy.js`](../../src/mc/await-deploy.js)
in its detached child before its tests, so the wait is in the gate's own log and
the verb's budget and `--wait` are unchanged. Martin, 2026-10-18: *"Deploy ska ta
tung lease."* That day the merger waited behind a deploy as it should while
session gates went on beside the bundle, and the deploy took 40 minutes instead
of two, the bundle alone 15. A deployer that dies leaves a lock whose pid is
gone, which is nobody's.

A language run is kept apart the same way. Its record
(`liveRun`, [`src/mc/language-runs.js`](../../src/mc/language-runs.js)) is read
in the same places. `mc language` reads the deploy record under the same lock
before it writes its own, so the two never write to production at the same
time ([`mc-language.md`](mc-language.md)).

### One holder of the deploy worktree at a time (2026-11-15)

mc's own worktree (`~/.memoro/mc/deploy/memoro`) is *placed* — moved to a
commit and cleaned — by whoever uses it, so two users at once would move the tree
under each other. It is therefore used by **one holder at a time**. The holder is a
record file beside the worktree, `~/.memoro/mc/deploy/memoro.holder.json` (`{ pid,
verb, started, token }`), written and read under a lock, by `takeHolder` in
[`src/mc/deploy-worktree.js`](../../src/mc/deploy-worktree.js):

- **Who holds it, and for how long.** The exercise of the suites (`deploy suites`),
  for its whole length: from before the placing until its servers are stopped. The
  deployer (`deploy`), from before its placing until the script has exited. `mc
  language` (`language`, [`mc-language.md`](mc-language.md)), for the whole of its
  use: a status read from its fast-forward to its last read, a run or resume from
  its fast-forward until its last act has exited. It is taken before the tree is
  placed or read, and the existing refusals made under the register's lock — a
  deploy or a language run already running — come first.
- **A holder whose pid is gone** is stale: its record is taken over, with a line
  saying so. A record carrying the caller's own pid is the caller's. A holder is
  released only by the one who took it (the record's `token`).
- **A waiter waits while the holder's pid lives**, saying each minute what it waits
  for and since when (`mc: waiting for the deploy worktree — held by <verb> (pid
  <n>), since <time>, <n> min ago`). The exercise of the suites waits as long as the
  holder's pid lives (a wait is no refusal); a deployer waits up to **90 minutes**,
  after which its row is completed `failed` with `stopped_at: 'held'` (and `mc
  deploy` again waits for it once more), and `mc language` reads nothing.

The deploy worktree has several users, and the holder is what keeps them apart. It is not a lease on the
repository — none of this touches the merge lane.

## A stop that is repaired

*Martin, 2026-11-15: "Ja. Omstart ok."* A typed `mc deploy` that stops on a technical fault is repaired by a mend session
and shipped by the runner once more, without Martin. Each use of that session counts as a fault of mc deploy's design to
remove: the session writes a proposal naming it.

**The request.** One file, `runner/deploy-mend.json`, written under the runner's lock like `runner/main-mend/`. A request
has an `id`, `rows[]` (each: `started`, `sha`, `stopped_at`, `note`, `holder`, `copies`), a state (`queued`,
`running`, `published`, `repaired`, `retrying`, `Martin`; finished: `deployed`, `stopped`, `not-retried`, `dropped`),
`failures`, `created`. Each technical stop copies `deploy.log` and the preparation
log named by the register to `runner/deploy-mend/<id>/<row started>/`. The deploy
log is reused by the next deploy; preparation logs are per attempt. Settlement
removes the copy directory. At most one request is unfinished:
a later technical stop joins it with its own copies. A joined request takes the first
row's holder and counts its age from the newest row's `started`. Queueing is done by the typed deploy (or its deployer) after
the row is written and outside the deploy lock; a failed write or copy changes neither the exit code, the row nor the output.
A deployer that died left no one to queue: whoever finds its `running` row first closes it and queues its one repair.

**The repair.** The runner offers a queued request at the main-red mend's rank, with its machinery: `mend-session`, class
fast, a worktree each of memoro-cli and memoro on `mend/deploy-<digest>`, no goal identity, two
attempts (a failed one returns the request to the queue; the second waits on Martin with the last session log). Each
worktree starts from its `origin/main`. The session's role page has a *Deploy mend* section:
find the cause from the rows and logs; fix it at its cause (memoro-cli or
memoro through `mc publish` and the merger, or state mc owns through mc's verbs); never discard a file it cannot show is mc's;
never run `mc deploy`; never touch production data or credentials; write a proposal. `mc publish` on a `mend/deploy-` branch
records the pull request per repository before it queues the merge. It ends with a published pull request, or `mc repo mend
deploy <id> repaired --reason "…"`, accepted only from a mend session for the request its prompt named (`MC_DEPLOY_MEND`),
while it is running with no pull request recorded. A session that ends with neither is a failed attempt, and so is a
closed or red pull request; a session [cut short by its provider](mc-run.md#the-session) with no pull request and its
row still `running` is none, and the request goes back to the queue. The request is **repaired** when every recorded pull request landed, or the session said so.

**A full run that cannot start (2026-11-16).** A full run has no deploy row, and one that
stops at `worktree` (held by a process), `threw`, `lease`, `reservation` or `base` is mc's own fault, not a red. The nightly loop and a move each queue a request for every
run of theirs that stopped at one of those steps (`FULL_RUN_FAULTS`: `worktree`, `threw`, `lease`, `reservation`, `base`;
`requestDeployRepair`, origin `full-run`): the note names the repository, the stop and what held it — the pids, their
command lines and working directory; the request joins the open one when a full-run row of that repository is already in
it, is repaired by the same mend session, and a request of only such rows is **never retried as a deploy** (such a
run is no deploy): it ends when its repair has landed. The page says it in one line for as long as the
request is unfinished: *full run of `<repo>` cannot start: `<what held it>`; repair queued*. The full run itself ends, in
a `finally` of its own round and before it reports a hold, the processes its round started in its own worktree: the
process group of every spawn of the round — the suite, the test batches, a declared command gate, the preparation and the
derived commands — is recorded as it starts, and a process standing in the worktree in one of those groups is ended
(SIGKILL); a process there that the round did not start, a live session's, is never ended and the run stops at
`worktree` naming it.
Every suite of a round runs with `MC_TEST_MODE=1`, so a test of mc never reaches the platform keychain.

**The retry.** Once. In tag mode follow the stop/retry contract above;
a retry of a new version cannot ship without a press. It follows the normal pick, gate and admission, with the holder
`runner for <holder>, <newest row's started>`, keeps the backwards guard, and the headless refusal does not apply to it:
it is not a session, the runner is. It starts only when the runner's own code has every landed memoro-cli merge commit as
an ancestor, and, for a repair in memoro, `origin/main` holds every landed memoro merge commit. It then ships a tested
version that holds them, or stands on a move under the retry's holder, which the runner does not wait on. When
`production` holds a tested version that is not live, that move takes only the repair: its commits are made anew on
that version (`pickOnto`), pushed, and tested with the core and the tests they reach; the rest of main waits. They
count as repairs of the version, so the retry pauses for the desk. A repair that does not apply without the rest of
main ends the move untested, and `production` is left as it was. It waits
while a typed deploy stands, or while the move in progress lacks the repair. A repair outside memoro retries the same
version, while `production` holds it. Until then the request stays `repaired` and the reading says what it waits for. It is not made ("repaired, not
retried", with its reason) when the request is older than 24 hours — also after waiting — or when a deploy has shipped
since its newest row. A retry that ships ends the request `deployed`; a stop that is not technical ends it `stopped` with
the reason, and so does a standing retry that ends without shipping unless its fault is technical. The one retry is then
spent: a technical stop of it, or a retry the runner ended in the middle of that did not ship, puts the request on Martin
with the reason and **queues no new request**, and the request is never retried again — a desk `requeue` gives it two mend
attempts, and a repair after that ends "repaired, not retried". At most, then, a stop costs two mend sessions and one
retry. Nothing loops.

**What is shown.** An open request is one line in `mc deploy`'s reading: *a repair of the deploy of `<time>` is
queued|running|repaired, waiting for `<the handover|a green commit with the fix>`|waiting on Martin*, or the reason of a
request repaired and not retried, until a deploy ships after that request ended. It is on the page and, when it waits on Martin, in `mc martin
get`. A person ends or requeues one with `mc repo mend deploy <id> requeue|drop --reason "<text>"`. No form of `mc deploy` is
added: the decision stays typed.

## Grammar is not promoted here

The deploy no longer promotes curated grammar: that is
`mc language promote`, after its own question. memoro's check prints a line
when grammar rows are waiting. `--dry-run` ends with one language line, read
from the cache `mc language status` leaves and the language run records, and
nothing is read anew. The line is one of:

- `mc: language — sv 724 rows waiting (read 2h ago) · mc language promote`;
- `… nothing waiting (read …)`;
- `… no reading; mc language status <lang>`.

When a run stopped inside an `opens_gap` window, a second line names the
stopped run and `mc language resume`. `--json` has the same information as
`language`.

## The record

`~/mc/runner/log/deploys.tsv`, written by
[`src/mc/deploys.js`](../../src/mc/deploys.js), follows the shape of `runs.tsv`:
rows are appended whole and read back by the column names in the file's header.

| column | what it holds |
|---|---|
| `started` | when the row was written, before the spawn |
| `ended` | when the script exited — empty on a deploy that never came back |
| `sha` | the commit placed in the deploy worktree; on a refused row, the commit read for admission, if known |
| `build` | the build number from the script's success banner |
| `holder` | who typed it (`currentHolder()`); a standing deploy's deployer uses `runner for <holder>, <time it was typed>`, a retry `runner for <holder>, <started>` |
| `outcome` | `running`, `deployed`, `failed` or `refused`; old rows may read `release-cut` |
| `live_commit`, `live_build` | what production answered when the script verified it |
| `stopped_at` | the last `▸ <step>` header before a non-zero exit; in tag mode the receipt's `stopped_step` and `stopped_migration`, or its reason when it names no step |
| `note` | the reason: the failure message, the refusal, an unverified deploy. For a refused gate it is the verdict lines the failure closed with (or *states no verdict*) and `whole output: <path>` |
| `pid` | the deployer's process |
| `full_commit`, `full_verdict` | the commit the full run measured and its verdict — `green`, `red`, `stalled`, `unmeasured` or `moved`; empty when none was read |
| `suites` | each suite's result, `name:state` joined by commas — `ok`, `red`, `skipped` or `cannot-run`; `cannot-run:<why>` when none could start; empty when the suites were not run |
| `accepted_red` | only in old rows; written empty |
| `take_back` | `yes` when the release could be taken back, `no` when it could not — or when the reading could not be made; empty when no reading was made (a refusal before the plan was known or for a backwards pick) and in rows written before the column |
| `take_back_why` | for `no`, the reasons on one line — `<kind>: <what> (<sha>, …)`, joined by `; `, at most five and `and N more` — or `reading not made: <why>`; empty for `yes` |
| `versions_before` | the Cloudflare Worker version each Worker served before the deploy, `<worker>:<id>` joined by commas, `<worker>:missing` for one that is not known — `memoro:<id>,memoro-tail:<id>`; empty on a row written before the script ran and before the column |
| `versions_made` | the version the deploy made, in the same form; a Worker the deploy did not change has no entry, and `<worker>:missing` is a change whose id is not known; empty as above |
| `versions_why` | why a version is missing, `<worker> before\|made: <why>` joined by `; `; `not reported by the deploy script` when the script printed no version line; empty when none is missing and on a row written before the script ran |
| `check` | the verdict of the check after the deploy (*The check after a deploy*): `green`, `red` or `could-not-run`; empty while it is not made, on a row that is not `deployed` and on a row written before the column |
| `check_at` | when the verdict was reached (UTC, ISO) |
| `check_why` | for `red` and `could-not-run`, what was found, `<part>: <why>` joined by `; ` — the parts are `version`, `database`, `suites` and `errors`, and a part that was not reached reads `<part>: not run`; empty for `green` |
| `takes_back` | on a take-back row, the `started` of the release row it took back; empty on every other row (*The take-back*) |
| `takes_back_sha` | on a take-back row, the commit of that release |
| `takes_back_why` | on a take-back row, what asked for it: the runner's — the release's `check_why` — or the verb's, `typed: <reason>`, with `(despite the reading)` when `--despite` was given |
| `output_path` | where the whole output of what failed is — the full run's file and each failed suite's, joined by commas; empty when no path was recorded and on every row written before the column (2026-11-16) |
| `release_branch` | only in old rows; written empty |
| `rehearsal` | `green`, `red`, `could-not-run`, or `skipped` in direct mode; tag receipts also report `not-in-use`, `off`, `waived`, `missing-keys`; empty when unavailable |
| `rehearsal_min` | the minutes the rehearsal took |
| `rehearsal_why` | direct mode: what was red, what could not run, or the waiver reason; tag mode: missing key names from the receipt, when present |

Two properties are the point of it:

- **The row exists before the deploy does.** `recordStart` appends it with
  `outcome: running`; `recordEnd` completes that same row. A deploy that dies
  half-way — the terminal closed, the laptop slept, a `^C` in the middle of
  wrangler — stays `running` with no `ended`, which is the true thing to say
  about it. Nothing sweeps the file, so that row stands until a person looks at
  it; the page draws a `running` row older than an hour in yellow, which is where
  a person looks.
- **A rewrite is atomic and matches cells by name.** The current header ends
  in `release_branch` and the three rehearsal columns. On the next write, a recognized
  older header is upgraded by leaving the new cells empty in existing rows.
  An unrecognized header is kept as it is: fields it has no room for are
  dropped rather than shifting any cells. A reader of a rewrite sees the
  complete file before or after, never half-way.
- **Every writer takes one lock, once.** `withDeploysLock` (`deploys.js`) is the
  `deploys` lock of the runner (`runner-lock.js`), held through an admission and
  re-entered by the writers inside it without taking it again; `recordStart`,
  `recordEnd`, `recordRefusal` and `recordCheck` take it when they are called
  outside one. `recordCheck` takes it strictly (a held lock throws, it is never
  written around) and writes only the three cells of the one row, reading the
  file again if its size or mtime changed between its read and its write.

The version columns are what taking a release back needs: rolling a Worker back
is returning it to the version it served before the deploy, so the row names
that version and the one the deploy made. They are written when the script
ends, from the script's own lines (below), and a script that printed none leaves
`versions_why` saying so rather than three empty cells that read as a deploy that
changed nothing. A take-back reads `versions_before` and rolls each Worker to
that version only when every Worker it must return is present there; a `missing`
or an empty cell is a take-back that is not made, with the cell's `versions_why`
as the reason, and never a guess from the latest deployment (*The take-back*, D5).

`build` and `live_commit` are deliberately different claims: the banner is what
mc stamped, the verified line is what production answered. A deploy run with
`MEMORO_DEPLOY_SKIP_LIVE_VERSION_VERIFY` therefore gets a row with a `build`, no
`live_commit`, and the note *the script verified no live version*.

`sha` and `live_commit` can still differ on a deploy that took (a script that
was not handed `MEMORO_DEPLOY_SKIP_REMOTE_PREFLIGHT=1`, or a row from before it was
always handed, fast-forwarded to `origin/main` again before it built); the live
commit is therefore read as `live_commit` first and `sha` after it (step 3). The digest (`helper-collect.js`) therefore compares
`/api/version` with the row's `live_commit` when it has one, and with `sha` only
when it does not, so such a deploy is not reported as *somebody deployed another
way*.

### What is read out of the script's output

The spawn pipes stdout and stderr and echoes every chunk straight on, rather than
inheriting them, so the row can say what happened while the person still watches
the steps as they happen. Four lines are matched, after the colours are
stripped, from `~/memoro/scripts/deploy.mjs` as it stood on 2026-09-04 (a fifth,
`Deploy branch: <branch>`, since 2026-11-09, and the Worker version lines, since
2026-11-15, below the table):

| line | where | what it fills |
|---|---|---|
| `▸ <label>` | `step()`, line 63 | `stopped_at` — the last one before a non-zero exit |
| `Live /api/version verified: build <n> · <sha>` | `verifyLiveVersion()`, line 495 | `live_commit`, `live_build` |
| `✓ Deploy complete build <n> · <sha>` | the success banner, line 801 | `build` |
| `✗ Deploy failed` + the line under it | the catch, line 814 | `note` |

On failure the closing line also relays the script's `Production` row, not
the temporary `Production meanwhile:` lines or extra detail from the
failure body. The row can name migrations confirmed applied, whether or not
a new Worker is live. When the script gives no production row, mc says
`production may be part-way`.

The fifth line is the script's last: `Deploy branch: <branch>`, matched exactly,
anywhere in the kept output, the last one winning. It is the only thing mc reads
of a change the script made on its own; it fills no cell, and step 11 acts on it.

The Worker version lines are `Worker version before: <worker> <id>` and `Worker
version made: <worker> <id>`, or `<worker> missing — <why>` for either, one for
each of `memoro` and `memoro-tail`. The script prints a before line right before
its first upload and a made line after each Worker's upload, and repeats all of
them in its closing block, after the summary and before `Deploy branch:`, so
they survive the 256 KB tail. The last line for a kind and a Worker wins. They
fill `versions_before`, `versions_made` and `versions_why`, and `--json` carries
them as `versions: { before: { <worker>: <id>|null }, made: { … }, why: […] }`.
A Worker with no made line is a Worker the deploy did not change. They are
written for a deploy that failed or was interrupted too, since a take-back after
a half-made deploy needs the same two versions.

The parsing is tolerant on purpose, and only the last 256 KB of output is kept —
a container build prints megabytes before any of these. **A deploy that worked
must never be recorded as a failure because mc could not parse the banner it
printed**, so a line that is not there is an empty cell and the exit code alone
decides the outcome.

The deployer also publishes complete `▸ <label>` lines as they arrive in
`runner/log/deploy-progress.json`. Split UTF-8 and colour sequences are buffered
until the line is complete; noisy output never displaces the last observed
step. Each atomic snapshot names the attempt's start time and deployer pid.
The page accepts it only when both match its latest deployment record.

The progress bar groups the current script's steps by phase:

| Phase | Script steps |
|---|---|
| Prepare `[●···]` | Source, dependency, Wrangler auth/API and pending-migration preflights; container image pins |
| Build `[━●··]` | Ajv validators, CSS, assistant 3D avatar runtime, public-page pre-rendering, app bundle/shell and retaining the previous generation |
| Publish `[━━●·]` | Post-build git preflight, version and service-worker stamps, reviewed language grammar, reading the live Worker versions, main Worker deployment, optional after-build migrations and tail-worker deployment |
| Verify `[━━━●]` | Verify live version |

Before the script starts, the same snapshot shows waiting for the deployment
lane, preparing the worktree, checking disk capacity or starting the script.

Disk capacity is the shared admission in `disk-pressure.js`, asked at the spawn
itself. When another mc process holds the admission lease (the runner holds it
through a session's allocation and spawn), or the short lock on the policy's
state, the deploy says once that it is
waiting, asks again every second, and refuses with `stopped_at: disk` only if
it is still held after ten minutes. Below 20 GB the deploy waits for the
cleanup: it starts one for space in a process of its own when none is going,
prints `mc: 18.2 GB free, below 20.0 GB — waiting for the cleanup (pid N) to
make room`, and goes on as soon as a reading is at 20 GB, also while the cleanup
still goes. It refuses with `stopped_at: disk` when a cleanup for space has ended
below 20 GB, when the pause after one that did not help still holds, or after 45
minutes of waiting in all. An unreadable reading refuses at once. While the
script runs the disk is read every minute, with or without a runner, and a
cleanup for space starts below 30 GB; the deploy is never stopped for it
([mc-tidy.md § Disk pressure](mc-tidy.md#disk-pressure)).

The empty bar `[····]` means waiting or an unknown phase. An unfamiliar script
step is still shown by its actual label, with no guessed position. A successful
deployment removes its attempt frame; a failed attempt stays red with its stop
reason. The page shows a pid only while that attempt is alive. The completed
record retains its historical pid without holding any process or deployment lane.
The bar marks phases rather than time or a percentage; optional migrations
and retries therefore do not distort an estimated total.

The cost of piping is that the child sees a pipe and not a terminal, so a tool
inside the deploy that draws a progress bar only for a TTY prints plain lines
instead. stdin stays inherited: `deploy.mjs` asks nothing, but wrangler's own
login flow might. If that ever matters, the fix is a pty, not a smaller record.

## The check after a deploy

Every deploy that ends `deployed` is checked afterwards, with nobody present
([`src/mc/deploy-check.js`](../../src/mc/deploy-check.js)). The runner's chore
pass starts it detached (`deploy-check-run.js`, its own process group, output in
`~/mc/runner/log/deploy-check/<started>.log`); the verdict is the row's `check`,
`check_at` and `check_why`. **A red is acted on** (*The take-back*): a release
whose reading said it can be taken back is taken back by the runner at once;
any other red comes to the desk with the steps that can act in its case; and
every red asks for a move of what `production` holds, with nothing taken from `main`, whose repairs are one member per red part. A red does not stop
the runner, hold a merge or refuse the next deploy, except that the commit
taken back is no pick until a later one is green; it is also a word on the
page, in `mc deploy` and in the digest.

**The four parts.** The check is `green` only when all four are present and
green; a `red` part beats a `could-not-run` one; `check_why` names each part
that is not green, and `<part>: not run` for each one never reached.

| part | what it asks | green when |
|---|---|---|
| `version` | production's `/api/version`, read through `sameCommit` (`commit_full` when it answers one, else `commit`) | it answers the row's `sha`; read again after the wait, and a commit that differs then is `could-not-run`, since somebody has deployed since |
| `database` | `/ping-d1` | `d1` is `healthy` |
| `suites` | the gating suites of `mc test prod` (`isGate`), through `productionRound` (`test-environment.js`) with `gateOnly`, as the seeded test account, in the deploy worktree put at the row's `sha`, under the holder verb `deploy check`; no dev or static server is started | every suite passes |
| `errors` | `scripts/admin/survey-errors.mjs --env production --since <time> --limit 200`, read twice: once before the deploy (`takeBeforeReading`, inside the deploy's holder, before the script is spawned) and once after the wait, from the row's `sha` | no fingerprint in the second reading is new since the deploy: first seen at or after the row's `started` (compared to the second), or absent from a complete first reading (*returned*). Any one is red. When nothing is red, a reading that is truncated, missing or unreadable is `could-not-run`, never green |

The before-reading is kept in `<started>.before.json` as `{ ok, survey }` or
`{ ok: false, why }`. A reading that cannot be made never changes the deploy: it
says so on stdout (*the error reading before the deploy was not made*) and the
deploy ships as it would have. The check then has nothing to compare with and
its `errors` part is `could-not-run` with that reason.

Every request is bounded at 30 s. The check waits until the deploy's `ended` plus
30 minutes before it reads the errors, so that a fault that needs traffic has had
it. Its attempt has a deadline of `max(start, ended + 30 min) + 30 min`; one past
it has its process group killed and is written `could-not-run`.

**The chore** (`deployCheckTick`, a step of the runner's chore pass — `mc-run.md`,
*What runs beside it*). It copies a verdict file into a row whose check is empty
(the check wrote its verdict to a file first, so a lock held by another writer
loses nothing); settles an attempt in flight — a dead process is written
`could-not-run` (*the check ended without a verdict*), a live one past its
deadline is killed and written so — and then returns, leaving the next row to a
later pass; and otherwise starts the oldest *due* row: `deployed`, `ended` at or
after `from` (written into `~/mc/runner/deploy-check.json` on the first pass and
never moved, so a row from before this existed is not checked, once), with an
empty `check`. A due row with a later deployed row is written `could-not-run`
(*superseded by <short> before it was checked*) and never started. One start per
pass; nothing starts under STOP or UPDATE or while a deploy is running; a start
that fails is written `could-not-run` (*the check could not be started*).

**Refused to a session.** `deploy-check-run.js` exits 2 under `MC_HEADLESS=1`
before it does anything, and the hook `headless-deploy-check` (`hooks.js`) refuses
a session command that runs it. The check reads production and signs in as the
test account; it is the runner's, and nobody types it. `mc test prod` is the
same round, still typed by a person and never run by itself.

**Where it is said.** The page's RECORDED line, `mc deploy`'s plan line and
`--json` (`last.check`, `last.check_at`, `last.check_why`, `last.checking`) and
the helper's digest say it in the same words (`checkWords`): `checked green`,
`check red: <why>`, `check could not run: <why>`, `checking` (an attempt of this
row is alive) and `not checked`.

**The evaluation beside it.** A deploy whose check is `green` is then evaluated:
memoro's `world` suite puts five cases to the live assistant
([`testing.md`](../../../memoro/docs/technical/testing.md) § *Evaluations after
a deploy*). It is advisory and no part of the check: whatever it finds, it stops
or takes back no deploy, holds no merge and refuses no later deploy
([`src/mc/deploy-evaluation.js`](../../src/mc/deploy-evaluation.js)).

- **Due.** Once for each `deployed` row whose check is `green`, with `check_at`
  at or after `from` (written into `~/mc/runner/evaluations.json` on the first
  pass). The runner's chore pass starts it detached (`deploy-evaluation-run.js`),
  one at a time, and none under STOP or UPDATE or while a deploy runs.
- **The run.** The child exports `scripts`, `src`, `config` and `package.json`
  at the row's `sha` into scratch, taking no lease on the deploy checkout, and
  runs `scripts/admin/ai-tests.mjs --env production --base-url <the declared
  production base_url> --suite world` there. Production's `/api/version` has to
  answer that commit before and after.
- **The ledger** is `~/mc/runner/log/evaluations.tsv`, one row per case
  (`deploy`, `sha`, `suite`, `case`, `held`, `runs`, `status`, `reason`, `at`,
  `pid`), written by the runner alone; the child's output and report are in
  `~/mc/runner/log/evaluations/`. The five rows are written `running` before the
  child starts and end `finished`, with how often each case held of three, or
  `could-not-run` with a reason. A start is spent: it is not tried again, not
  after a restart either.
- **Could not run.** The next deploy interrupts one in flight (*interrupted by
  the next deploy*); a child gone without a report is *interrupted*; one past
  90 minutes is ended (*evaluation passed its deadline*); a row that already has
  a later deployed row is *superseded before evaluation*; a suite that did not
  finish all fifteen runs gives its own reason.
- **Where it is said.** `evaluation after <sha>: 5 of 5 cases held`,
  `evaluation after <sha>: 4 of 5 cases held — world:newsletter-mention 1 of 3`
  or `evaluation after <sha> could not run: <reason>`: in the runner's output,
  on `mc deploy`'s plan line (`last.evaluation` in `--json`) and after the
  check's words on the page's RECORDED line. Nothing is said while it runs. The
  helper reads the ledger ([`mc-helper.md`](mc-helper.md#what-the-eye-reads)): a
  case that did not hold three of three, and two attempts in a row that could
  not run, are failing conditions.
- **Refused to a session**, as the check is: `deploy-evaluation-run.js` exits 2
  under `MC_HEADLESS=1`, and the hook `headless-deploy-check` refuses it.

## The take-back

A release whose check is red is put back at once, whole, by the runner, when its
reading says it can be; the same take-back is a verb for a person. It is
[`src/mc/release-take-back.js`](../../src/mc/release-take-back.js) (the function,
`takeBack`), [`src/mc/take-back-run.js`](../../src/mc/take-back-run.js) (the
runner's reaction and the desk entries),
[`src/mc/check-red-ledger.js`](../../src/mc/check-red-ledger.js) (the red
ledger) and [`src/mc/commands/deploy-take-back.js`](../../src/mc/commands/deploy-take-back.js)
(the verb). What a rollback does not undo, and how to take a release back by
hand, are memoro's:
[`docs/technical/release-take-back.md`](../../../memoro/docs/technical/release-take-back.md)
and its `docs/runbooks/deploy.md`.

**In release-by-tag mode** the last serving release receipt and ordinary
deploy row govern the local reading. `src/mc/release-tag.js` dispatches
`production-act.yml` at that tag with `act: take-back` and arguments `{}`,
without another press. The workflow's R2 ledger is authoritative and
enforces compatibility; neither a version argument nor `--despite` can
bypass it. Dry run is a local receipt reading, not an interlock admission.
The durable act intent is followed by the runner, distinguishing take-back
from chapter dispatches (`Production act <request>`; an empty request
names the take-back). Success records an ordinary take-back deploy row
with the restored commit and version IDs and leaves the post-deploy check
due. A failed act leaves the desk the exact versions and Cloudflare's
deployments pages; do not restore host Wrangler authority. The repair
continues on `production` as before. A subsequent release requires a press.

**The direct path before cutover.** The provider call is memoro's; mc calls
no Wrangler and no Cloudflare API itself. It runs memoro's `scripts/release/take-back.mjs`, exported from the
release's own sha (`scripts/` as that commit had it) into a scratch directory,
with the deploy worktree as its working directory, under the holder verb `take
back`. Its arguments are `--worker <name>=<from>:<to>` once per Worker, `--message`
and `--dry-run`; it prints `{ schema_version: 1, ok, workers: [{ worker, from, to,
state, serving, why }] }` and exits 0 when every Worker was taken back, 1 when not
and 2 on a usage error. A Worker already serving `to` is counted as taken back,
so a second attempt finishes what a first left. mc reads only that JSON, strictly:
anything else is a take-back that did not take every Worker back.

**The direct gate (what is refused, and the reason is said in words).** The release
`R` is the last `deployed` row of the record, and:

- it is not itself a take-back row (*a take-back is not taken back; ship a
  later commit*);
- no `deployed` take-back row names it (`takes_back` is its `started`);
- `versions_made` has at least one Worker, each with an id there and in
  `versions_before`, and `versions_why` is empty;
- a `deployed` row exists before it, and what that row made equals `R`'s
  `versions_before` (production was not changed between them);
- `R`'s sha has `scripts/release/take-back.mjs` and the deploy worktree has
  `node_modules/.bin/wrangler`.

Each Worker goes from the id `R` made back to the one before it; a Worker `R`
did not change is left alone, memoro before memoro-tail. The commit that is live
again is the earlier row's `live_commit`, else its `sha`. `--despite` overrides
the reading's `take_back` and nothing above. A `failed` take-back row blocks the
runner, which takes a release back once, and not the verb, which finishes it.

**Direct admission is atomic.** The function takes the deploy worktree's holder
first (a busy one is waited for, up to 10 minutes, and the take-back is then not
made and untried), then one `deploys` lock under which it reads the record again,
asks the gate again, finds no deploy running and writes the take-back's `running`
row, and only then runs the script. A deploy, another take-back, or a later
release that came first makes it not made, with no row. The take-back row is an
ordinary deploy row whose `sha` is the commit returned to, `take_back` is `no`
(the reading of a take-back is not made) and `takes_back*` name `R`; it ends
`deployed` only when every Worker was taken back, and `failed` with
`stopped_at: take-back` otherwise, with `versions_before` the versions served
before the take-back, `versions_made` those serving now (`<worker>:missing` for
a Worker not taken back) and `versions_why` the reason for each. The check
after a deploy runs on that row like any other.

**The reaction.** When `executeCheck` records a `red` it starts
`take-back-run.js <started>`, detached in its own process group, so the check's
deadline kill does not reach it; the first step of every chore pass
(`takeBackTick`, before the helper day and the desk turns) starts it for every
red row whose entry is not done in the red ledger when no reaction for it is
alive. The reaction holds the row's ledger entry by pid; a second for the same row
exits at once. It takes `R` back when the gate holds, the row is `red`, the
reading is `yes`, and `R` is still the last release; otherwise it records why not
and acts on the desk path. It always asks for the repair. Under `MC_HEADLESS=1` it
exits 2.

**The repair.** The reaction asks once for a move ([The move](#the-move)), made at
once or after the one in progress, with one member per red part,
`check:<part>@<started>`, to be repaired on `production`: the part's reason, the
verdict file's path and whether the release was taken back. The ledger records
the members and the reaction asks only while that record is empty. The repair
does not deploy: `mc deploy`, once the move is tested, ships it.

**The red ledger,** `~/mc/runner/check-red.json` (`check-red-ledger.js`): `{
version: 1, from, entries: { "<started>": { sha, parts, pid, repair, take_back,
desk, reason, steps, created, done } } }`, written whole under a lock of its own
and read strictly (a file that does not parse is an error said, not an empty
ledger). `from` is when the ledger began: a red recorded before it is not a
reaction's to make, and the first chore pass only begins the ledger.

**What reaches the desk in direct mode.** A red that was not taken back (the reading is `no` or
empty, `R` fails the gate, the take-back failed or was partial, the red row is
itself a take-back, or the holder stayed busy) has `desk: Martin` and `steps`:
what was red, what serves now, the move that repairs it, and the one path that acts —
`mc deploy take-back --despite "<reason>"` with what the reading says would not
be undone; or `mc deploy take-back`, which finishes a partial one, with the
`npx wrangler rollback <id> --name <worker> --message "…"` lines still needed, run
in the deploy worktree; or, for a take-back that is itself red, to ship the
repair once the move that repairs it is tested. `mc martin get` lists it as a `take-back` item (`take-back:<started>`,
read from the ledger, not synced as a desk item). It ends when a later
`deployed` row ships after it, or when a person ends it with `mc deploy
take-back --end <started> --reason "…"`.

**The verb in direct mode.** `mc deploy take-back [--dry-run] [--despite "<reason>"] [--json]`
calls the same function as the reaction with `by: 'verb'` and takes the last
`deployed` row back, red or not. A reading that is `no` or empty is refused unless
`--despite`, whose reason is the row's `takes_back_why`. `--dry-run` runs only the
script's own `--dry-run` and writes nothing. Exit 0: every Worker was taken back;
1: a take-back that ran and did not take every Worker back (its row is `failed`;
the verb again finishes it); 2: a refusal, with the condition in words, and no
row. Under `MC_HEADLESS=1` only `--dry-run` is allowed; the verb refuses the rest
and the hook `headless-deploy` refuses it to a session. `mc deploy` itself gains
no flag.

**Refused to a session.** `take-back-run.js` exits 2 under `MC_HEADLESS=1`, and
the hook `headless-take-back` (`hooks.js`, reserved act `deploy`) refuses a
session command that runs it, or memoro's `scripts/release/take-back.mjs`
without `--dry-run`. Taking production back is a person's act or the runner's.

## Who reads the record

Four readers. The first three agree because they read the same row; the fourth
reads the whole history.

- **The page** — the DEPLOY frame in MERGE & DEPLOY, drawn by `deployLines` in
  [`src/mc/page-operations.js`](../../src/mc/page-operations.js) from `productionSection`
  in [`src/mc/page-collect.js`](../../src/mc/page-collect.js). It also draws a
  deploy running now, a deploy that failed after the last good one with the step
  it stopped at, and — when the two sources disagree — the difference, in yellow.
  See [`mc-ui.md`](mc-ui.md).
- **The brief** — the session reads DEPLOY on the page: the last deploy and
  what has not shipped. `canon/roles/manager.md` says what to do with it: a
  `main` well ahead of production with a green nightly is a deploy to
  **propose**, one line, for Martin to type. (Until 2026-09-19 the gathered
  brief carried a *Production* section of its own.) See [`mc-manager.md`](mc-manager.md).
- **The helper** — `deployState` in
  [`src/mc/helper-collect.js`](../../src/mc/helper-collect.js) takes the row
  beside `/api/version`'s build time, and the age is the fresher of the two.
  (It read `/admin/deploy/logs` beside the row until memoro removed that route
  and the GitHub webhook behind it, 2026-10-03.) See [`mc-helper.md`](mc-helper.md).
- **The follow-up round** — `followUpRound` in
  [`src/mc/follow-ups.js`](../../src/mc/follow-ups.js) asks when some merged
  memoro pull requests went live: the `ended` of the first `deployed` row, ended
  at or after the last of those merges, whose live commit (`live_commit`, else
  `sha`) holds all their merge commits. A release that was taken back, and every
  release after it that was live until then, does not count; the next release
  that carries the commits does. A record without the `started`, `ended`,
  `outcome` and `live_commit` columns cannot be read and makes nothing due; an
  absent file is no release. See
  [`mc-plan.md`](mc-plan.md#when-a-follow-up-is-due).

### Why `/api/version` is cached, and by whom

The page is offline and instant, so it must not fetch. `mc helper --collect`
therefore asks `/api/version` as a sixth source — public, no token, beside
`/ping-d1` — and writes the answer with the moment it was asked to
`~/mc/runner/version.json`
([`src/mc/live-version.js`](../../src/mc/live-version.js)). The page reads that
file and carries its age.

`mc deploy` does **not** use that cache. It asks production *now*, because a
person is about to ship and "what was live when the helper last ran" is a
different question from "what is live". The two are ten lines each rather than
one seam neither would fit.

The row and the version are separate readings on purpose, and the page draws the
difference between them: the row says what mc shipped, the version says what is
answering requests, and a deploy somebody made another way is exactly the case
where they differ.

## Where `deploy.mjs` ends and mc begins

The boundary is a rule, not a judgement call. In tag mode mc never calls
the deploy script on the host: the workflow checks out the approved SHA,
owns rehearsal and provider writes, and supplies the receipt. mc supplies
the mark and link, follows the run, handles the pin branch, records the
result and starts the same check. The following describes the direct
deployer's boundary before cutover:

- **mc does not deploy.** No step of `scripts/deploy.mjs` is reimplemented here,
  no flag is invented for it, and it is not edited from this repository. mc
  passes settings the script already reads. If a preflight mc wants is missing
  there, that is a memoro pull request made on its own terms. Staging is the
  same: what it is, how it is deployed, emptied and checked is memoro's, and mc
  calls `scripts/staging/rehearsal.mjs` and `npm run deploy`.
- **mc places the measured commit before it runs the script.** `deploy.mjs`
  keeps its own clean-tree and branch preflight. It expects `main` unless
  `MEMORO_DEPLOY_BRANCH` names another branch, and mc always names
  `production`. Its remote step, `ensureUpToDateWithOrigin`, is skipped under
  `mc deploy` by `MEMORO_DEPLOY_SKIP_REMOTE_PREFLIGHT=1`: the commit was chosen
  here. The deployer places the branch `production` at the measured sha in mc's
  own worktree (`git switch -C`) and detaches the worktree afterwards. It
  neither stashes nor discards work to place the tree.
  Before ruling 16 (2026-09-06) the spawn's `cwd` was `~/memoro` whatever branch
  it stood on, and two deploys died at *Deploy source preflight* for exactly
  that.
- **mc knows nothing about containers, Docker or Wrangler auth.**
  `MEMORO_DEPLOY_CONTAINERS`, the OrbStack preflight and every credential the
  deploy needs are the environment's, passed through untouched. A stale
  container image is the script's to build, push and pin; what reaches mc is
  only a branch.
- **mc reads the Worker versions the script prints, and reads none from
  Cloudflare.** `deploy.mjs` runs `wrangler deployments status` and reads
  wrangler's output file; mc matches the lines the script prints from them and
  writes them into the row. A read that failed is a `missing` in the script's
  line, and never a deploy that failed.
- **mc handles a branch the deploy produced, not what is on it.** The script
  must leave the checkout clean on `production` (mc refuses anything else there),
  so a change it made — the pin lines of an image it built —
  is committed on a new branch from the deployed sha with git plumbing (HEAD and
  the index never move), pushed, and named in one line, `Deploy branch:
  <branch>`, whether the deploy succeeded, failed or was interrupted. mc opens a
  pull request from that branch and queues it for the merger (step 11); it never
  pushes to `main`, never opens a branch of its own, and does not look at the
  diff. The only way a change reaches `main` is the merger, as for every other
  change. A failure to open or queue the pull request changes nothing about the
  deploy.
- **The exit code is the script's.** mc adds no verdict of its own to a deploy
  that ran.

What is deliberately not here: memoro's **release race**
(`scripts/release-race.mjs`), whose deploy stage could one day call this verb;
whether it should is a question for after this change. Rollback is no longer
among them: *The take-back*.

## How it is tested, and what has not been measured

[`tests/mc/commands/deploy.test.js`](../../tests/mc/commands/deploy.test.js)
drives the whole verb with every process boundary faked — git, the spawn, the
version fetch, the nightly, the deployer (`startDeployer` runs
`ship` in the test's own process) — because they are all on `deps`. The record
is the exception, and deliberately so: it is what this verb exists to leave
behind, `env` already points it at a throwaway directory, and a faked writer
would only prove that the fake was called. One test
starts a real `npm run deploy` against a `package.json` whose script only prints,
and asserts both the echo and the capture.
The rehearsal and the release checks' removal are tested there too, with
staging's operations faked (`stagingOps`), so no test reaches a deployed staging.
The gate has one test per case in the same file, its boundaries — the history,
the full run, the mends, the servers and the suites — on `deps` too: a green run
reaches the deployer, asked nothing; with nothing tested the deploy makes a move
and stands on it, and no suite or deployer is started; `--dry-run` then says so
and moves nothing; every refused case asserts that `deploy.mjs` was not started. The suites have a modelled runner (all pass, one
fails, one cannot start, one exits with the skip code) and assert the commit the
server was started on. The pick has a case per decision (the tested version
`production` holds, the newest tested one under an untested head, nothing tested,
equal content, never backwards), the reading has the exact lines for four situations,
and the exact-commit suites have cases for the hold order, a server that leaves
mid-run and a revive at another commit. A non-gate suite and a stale preparation
have one case each. The whole output has cases of its own: a suite that prints
5000 lines keeps all of them in its file and gives the closing `verdict: ` lines
(and one that states none is refused as stating none, with the path); the
settled stop removes the earlier preparations' directories and keeps one a queued
repair names; a red suite is repaired on `production` as a member, once per stop; a nightly full run stopped at any of
`FULL_RUN_FAULTS` is queued as the deploy mend's and never retried as a deploy
(`tests/mc/nightly.test.js`); a refusal on the code `red` is not technical and starts no
retry; and a live holder is waited for without a refusal while a dead one is
stale state. `tests/mc/repo-gate.test.js` holds the full run's own end with real
processes (a `node -e` left in the worktree by the round's own suite, or by a
declared command gate, is found by lsof and `ps -o pgid` and ended; a live
session's never is). The headless cases assert that no git, history, full-run or
suite call was made. A fault check holds the first set: accepting a green run of
an older commit makes the "older commit" case fail, and the test file is green
again without it.
The reader and the two writes had a test until 2026-11-01, removed with the
tests that never caught anything; the page, brief and helper readings are
covered in their own suites from fixtures.

The exercise in mc's own worktree has its own cases in the same file, asserted
through the verb's and the gate's seams with an injected clock: the worktree is
placed at the pick before any ensure and every ensure and revive is given it and
never the shared checkout (also when that is dirty, on another branch or held,
and no git call is made on it); a server serving another commit makes the rest
cannot-run; each way `placeWorktree` refuses (modified tracked files, commits
neither line has, off the line, a failed reading) is cannot-run naming what
stood, and untracked strays are removed; a saturated pool that frees a slot
after the interactive deadline still runs the suites at the pick; the servers
the exercise started are stopped after a pass and a refusal, and one already
there is left; a finished preparation reused after the worktree was moved
elsewhere on `origin/main`'s line ships because `ship` places it at the pick
again; and the holder — a live one waited for, with no bound, and the exercise
then runs, a deployer's 90 minutes of a live one ends `failed`, a holder whose
pid is gone is taken over, a deployer waits the same way and ends `failed`
stopped at `held`, and a dry run without mc's own worktree makes it. `mc
language`'s holder is tested in `tests/mc/commands/language.test.js`.

That the script runs on `production` in mc's own worktree, that a standing
deploy ships at most once and that a deploy with nothing tested makes a move
have their own cases in the same file. The moves — the schedule, the
forward-only push, the repairs on `production`, at most three runs — are tested
in [`tests/mc/nightly.test.js`](../../tests/mc/nightly.test.js), the standing
deploy's end and the retry in `tests/mc/run.test.js`, and the repairs and their
way back also in `main-repair.test.js`, `merger.test.js`, `publish.test.js` and
`repo-merge.test.js`. The lookup of
where `main` is checked out (`worktreeOnBranch` in
[`src/mc/git.js`](../../src/mc/git.js), a pure function over the porcelain text)
serves `mc language` and keeps its tests.

The tag path has fake GitHub tests in `tests/mc/commands/deploy.test.js`
and `tests/mc/run.test.js`: waiting, replacement and mark withdrawal,
receipt-driven ship/check, red rehearsal and same-SHA repair with a new link,
halfway retry, take-back and chapter-run discrimination; the legacy mode
remains covered. These are not a live release or a credential cutover.

**The reading half has been run for real** (2026-09-04 and 2026-09-07, and with
the suites served in mc's own worktree at the pick and the shared checkout's
commit the same before and after).
