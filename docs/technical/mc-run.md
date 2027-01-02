# mc run — the runner

`mc run` starts fresh headless goal sessions, main-red mends and deploy mends
until stopped.
It reads goal files and main-mend requests, chooses work, launches a coding tool through the shared
adapter, and records the outcome. The runner itself makes no model turn.
It also moves memoro's main to `production` and carries that move to its end
(*memoro's production*, below).
`src/mc/run.js` owns processes and file boundaries; `src/mc/run-plan.js`
holds prompts, argument lists, output parsing and chore cadence rules.

Projects went on 2026-11-03; migration is documented in
[mc-goals.md § From a project](mc-goals.md#from-a-project). The runner now
starts goal sessions and goal-less mends. A goal's worktree stays on
its one branch until it lands.

```
mc run [--once] [--no-merge] [--idle-sleep <seconds>] [--no-caffeinate]
mc run start [same flags]
mc run stop [--force]
mc run --update [--force]
mc run lanes [<n>]
mc run --billing [<claude|codex> <on|off|first>]
```

With no flags it keeps picking. `--once` runs one runnable lane session and
no chores. `--no-merge` leaves the pull requests open; goal builds already
publish without merge, and their review owns the hand-off. `--idle-sleep`
is the idle delay, 600 s by default, checked in short slices for orders.
`--rounds <n>` was retired with the round: there is no pass to count.

## The switch

The person controls the runner with start, stop and update, also accepted at
the page's prompt. Orders are files under `~/mc/runner/`, read between picks,
not a message typed into the session being built.

- `start` spawns the detached runner and writes runner.json as soon as the pid
  is known; it removes a previous STOP. A runner already running is refused.
  On a stopping runner, start takes over: a new runner takes new work while
  its predecessor finishes only the sessions it already holds and any full
  run it is measuring.
- `stop` writes `~/mc/runner/STOP`. It is sticky once seen: every lane finishes
  its session and takes nothing more, and every full run in flight, measuring
  or waiting, is ended at once (a measured one is written `stopped at gone`
  and is due again for the next runner). `--force` also terminates the runner's
  process group and removes its current files. It is not ordinary shutdown.
- `--update` (`update` is equivalent) writes UPDATE. The first reader
  fast-forwards the installed checkout and starts its successor with the same
  arguments and stdio; the old runner finishes its sessions and any full run
  it is measuring, starts no new one, and drops at once a run that only waits
  for another or follows it. The successor starts no second run of a
  repository whose run the old runner still measures: it follows or waits
  through the claim, and measures the newer main once that run has ended.
  The handover and drain lines name such a run (repository, short commit,
  since when). A requested restart still happens when the checkout cannot fast-forward, with a warning.
- The runner writes `runner/UPDATE` itself when origin/main has moved and
  that checkout is clean and fast-forwards, once per origin/main sha.
  Local work or divergence is said once, not silently discarded. The merger
  and repository watcher follow changes to their installed checkout too.

`src/mc/run-control.js` implements these orders and the login agent.
`mc run start` installs a RunAtLoad agent using `start --if-was-running`.
After login it starts only if runner.json names a dead pid and no STOP is
present. A runner deliberately stopped stays stopped. Node loads its module
graph once, so a landed code change needs a new process to use it.

### Linux user systemd

On Linux, each canonical `MC_WORK_ROOT` has its own
`mc-runner-boot-<sha256-prefix>.service` user unit and uniquely named transient
start scopes. A successful explicit background start runs in a
`systemd-run --user --scope`; the scope command returns after systemd accepts
it, while the detached runner remains in the scope's cgroup. Starts already
inside an mc boot unit or start scope do not nest. An unavailable user manager
fails a background start visibly; `mc run` in the foreground does not require
the manager.

The persistent unit is a `Type=oneshot`, `RemainAfterExit=yes`, `Restart=no`,
`KillMode=control-group` adapter wanted by `default.target`. It runs the
absolute Node and mc entry with `run start --if-was-running`; it has no
`ExecStop`, PID file, supervisor or watchdog. Explicit successful starts
rewrite the unit only when its content changes, daemon-reload only after a
change, and enable it without `--now`; they never stop or restart an existing
cgroup. Unit environment is restricted to resolved `HOME`, `PATH`, `MC_HOME`,
`MC_WORK_ROOT` and `MC_REPOS_HOME` values; `MC_REPOS_HOME` is written only when
the starting environment sets it, never invented, because it moves `self/` with
the bare repositories ([mc-layout](mc-layout.md)) and `<root>/repos` would leave
every session of a boot-started runner without a shared checkout. Unit paths and arguments use
systemd quoting with specifier and environment expansion escaped. Credentials,
shell directive flags and runtime successor/session identity are not persisted.

Enabling the unit is not proof that it can start before login. mc reports
manager and installation errors and reads `loginctl`'s Linger state; with
`Linger=no` it reports boot recovery not ready and gives the interactive remedy
`loginctl enable-linger`. mc never invokes sudo or changes lingering. The
unit's `active (exited)` state says only that the oneshot adapter ran, not that
the runner remains healthy. An automatic start requires runner state proving
that a runner previously existed and no STOP; it never removes STOP. Explicit
start and an explicit update takeover can consume the STOP they claim under
the local lifecycle gate.

Linux runner ownership transitions use one stable `runner/lifecycle.lock`
inode separate from the register lock. The short gate is util-linux `flock`
with a five-second bound and a pipe-held `/bin/cat` helper; only local
synchronous state transitions run while held. Reservations and owner records
carry generations and Linux boot ID/process start time. Before the gate, a
source-installed runner inspects its own checkout's short `HEAD` through the
runner's Git dependency and records it on admission when available. No checkout
or a failed inspection leaves the commit absent; it does not change admission
authority. Corrupt state and a live owner with an unverifiable identity refuse
admission or signalling.
Repeated handovers retain a deduplicated list of every verified live drainer
alongside the immediate predecessor; session lanes held by all live drainers
remain excluded and count against the configured total. STOP is written and
the full owner snapshot taken under the gate; forced signals are identity
checked outside it and cleanup is conditional on the same owner generation.
Loss of an admitted owner's generation permanently revokes its authority,
even if its successor is dead or the state is missing/corrupt. An exiting or
STOP-rejected owner retains all live draining identities, including those
without lane files; a new claim over a dead newest owner inherits them and
never clears unrelated live current files. No OS shutdown hook writes STOP.

The opt-in `scripts/check-linux-runner-service.mjs` exercises the delivered
unit, scope, gate and lifecycle against an isolated real user manager and
reports cleanup and a SHA/manifest. Its real systemd/cgroup evidence is not a
reboot test. Before real workloads, TC still requires interactive lingering
setup and separate no-login reboot checks after a running start and after a
deliberate STOP. Neither the deterministic runner gate nor the opt-in check
establishes those operational acceptance results.

Run the isolated software check from the judged source root on TC:

```sh
/home/martin/.local/bin/node scripts/check-linux-runner-service.mjs \
  --scratch /tmp/mc-linux-check-<unique-id> \
  --output /tmp/mc-linux-check-<unique-id>.json
```

Use unused absolute paths. Export committed source first with
`mc scratch export --repo memoro-cli --ref <judged-sha> --path src --path scripts --path package.json --path package-lock.json --json`
and transfer its receipt and manifest; verify every file after transfer. This
is not a goal checkout or a replacement for TC's installed checkout. The check
runs actual generated boot units, runLoop reservation claims, competing starts,
updates, chained drains, stop and independent-root isolation; only external
coding/Git/network/chores inputs are inert. It reports exact received boot
environment, command arrays, identities/cgroups, timings and cleanup.

**Separate interactive operational acceptance (not authorized by the script).**
Before real workloads, Martin provisions lingering interactively and installs
the accepted release on TC. Use an empty, authorized root and record its paths,
release SHA, original lane total and flags. On TC, explicitly:

1. Run `loginctl enable-linger`, then `loginctl show-user "$USER" -p Linger`.
   Run `mc run start --no-merge --no-caffeinate` (or the agreed flags).
   Record `cat /proc/sys/kernel/random/boot_id`, `cat "$MC_WORK_ROOT/runner/runner.json"`,
   `mc run lanes`, `systemctl --user list-unit-files 'mc-runner-boot-*'` and
   `cat /proc/<owner-pid>/cgroup`. Record enabled state for this root's unit.
2. Martin runs `sudo reboot` interactively. Do not log in locally or by SSH
   until the host has had time to boot unattended. Then reconnect with
   `ssh tc` and record the changed boot ID, `loginctl show-user "$USER" -p Linger`,
   `systemctl --user status <root-unit>`, owner JSON, process identity/cgroup
   and saved arguments. Verify exactly one entitled runner and no STOP.
   Distinguish its pre-SSH start time from the later checking login; an
   active(exited) adapter alone is not runner proof.
3. Run `mc run stop`, allow all held work to complete, and verify STOP remains
   and the owner processes have ended. Martin runs `sudo reboot` again.
   Wait without login, reconnect, record changed boot ID and confirm STOP is
   unchanged and no runner was admitted. Run `mc run start` explicitly and
   verify exactly one owner and the unchanged lane total.
4. In separately authorized bounded work, verify update keeps predecessor
   sessions completing without duplicate admission, including STOP during
   update. Retain identities, session completion and unchanged lane settings.

These interactive results must be recorded separately before workload
activation. Neither a successful isolated script nor prior VPN/SSH reboot
evidence certifies them. Root retirement on transfer is the transfer plan's
responsibility; enabling a new canonical root does not retire the old unit.

## Staying awake

A continuous run holds `caffeinate -i -m -s -w <runner pid>` for its lifetime
(`stay-awake.js`); `--once` does not. Idle sleep is suppressed on battery,
while `-s` is effective only on AC. Display sleep is not suppressed. A closed
lid still sleeps the machine. `--no-caffeinate` allows normal sleep.

## The pick, in order

`goalWork`, `goalSession`, `phaseOpen` and `pickWork` (`lane-pick.js`) decide eligibility and
order without a model call:

1. Read the goals under `~/mc/programs/<programme>/goals/`, through the
   runner's own environment. Convert older goal status/dependency records
   before judging them. An unreadable goal is not runnable.
2. Consider `build · ready` with criteria or a goal that is a part of an order, `review · ready`,
   `merge · blocked`, or `merge · ready` after its first red or moved head
   and once it is no longer in the merger's line. A merge failure or a queued main-red request wakes a mend session; legacy blocked work outside merge is reconciled to Martin without a launch; `finish · ready` (a name kept for old records) is moved to `desk · ready` with a log entry before any session starts, and so is a goal in `build · ready` whose last move there was a review's rejection; `desk · ready` gets [the desk's round](mc-goals.md#the-desks-round). `Martin`
   waits for the desk decision pass, not a delivery session: this includes a
   goal the desk's round left with `mc goal defect` and one stopped after three build sessions
   without progress, after five build sessions or after every build candidate declined (`no progress:`; *What a build session does* in
   [mc-goals.md](mc-goals.md)), which start no session until `mc goal ready`. A `build · ready` goal whose last entry is the runner's main-red wait (*What a build session does* in [mc-goals.md](mc-goals.md)) is held while a main-red repair of one of its repositories is queued, running or published; nothing of memoro's holds it, since memoro's main is not repaired. `draft · ready`, `done` and `dropped` start no
   session: nothing is ever started on a draft (Martin, 2026-11-21). A recorded ready programme whose README.md has a part no goal names is cut by the runner itself before the goals are read, with no session: one goal in `build · ready` per such part, and one more for the documentation (*The cut of a ready order*). A goal that is a part whose part is no longer a heading of README.md is held, and the runner says so once: `<goal>: its part has left the order — restore Part <n> in README.md or drop the goal — no session is started`.
3. Hold any goal whose phase is not open in its programme. The runner reads
   each programme's record at every pick (`programmeOrder`), as it reads
   `PRIORITY.json`, so a dependency stated, removed or renumbered counts at the
   next pick without a restart. A sequential programme (no record, or one
   without `phases`) holds a goal that has an unfinished goal in a lower phase;
   a programme whose record states its phases holds a goal whose phase waits for
   a phase with an unfinished goal, and a goal in a phase that waits for none
   runs beside every other. A programme whose record is invalid holds every
   goal, and the runner says so once per programme while
   it lasts, in `runner.log`. All goals of an open phase can run side by side;
   there is no separate queue file. The rule is `phaseStanding`
   ([mc-goals.md](mc-goals.md), *Phases*).
4. Exclude goals already claimed or named by a live current file, held goals
   (`.hold.json`; `hold` in [mc-goals.md](mc-goals.md)), goals whose valid
   programme record is `draft`, and goals whose first
   repository is not served by the lane. A review without an
   available route does not stand in front of other work.
   The draft hold says `<programme> is draft`, once while it
   lasts. It is re-read during admission, before spawning build, review
   or mend, not just at the pick. A running session finishes normally; neither
   the merger's queued work nor the runner's landed-PR reconciliation is held.
5. Take merge-failure mend and goal-less main-red and deploy mends
   first, then decision, the desk's round, review, then an ordinary build, with
   which the work on memoro's public source library ranks
   ([mc-open-sources.md](mc-open-sources.md#the-runners-work)); the
   programme archive turn follows build ([below](#programme-archive-turn)),
   and the manager's turns ([below](#the-managers-turns)) come last. Pre-merge
   blocked work wakes no session and is reconciled to Martin. Within the
   earliest runnable rank, repository fairness
   reserves a share before higher programme priority, then carry/resumed work
   and longest waiting. Waiting begins at the last log entry. A carried build never
   jumps ahead of recovery or review.

Set one or several programmes with `mc programs priority mc inbox --set 10`.
Priorities are non-negative safe whole numbers; higher wins, and `--set 0`
restores the default. The value lives in each programme's `PRIORITY.json` and
is read on every choice, so changes need no runner restart once this code is
installed. Running sessions continue. Priority does not bypass eligibility,
phases or claims. Repository shares apply within the earliest rank; a recovery
can take the next lane even when its repository already holds its share.
Equal priorities keep the usual wait order. Continuous higher-priority work may keep lower priorities waiting.
The page shows nonzero priorities on programme headings; `mc programs list`
and its JSON include every priority, including zero.

The in-process claim is taken in the same tick as the choice, before any
await, so two lanes cannot choose the same goal before its current file exists.
The phase rule and the stage transitions are in [mc-goals.md](mc-goals.md).

Repair-owned drafts, stops and stale releases are held at selection and
rechecked during goal admission, including goals that already read
`build · ready`. Ordinary state values do not clear the hold. Build needs
the current release and its reconciliation, which the runner's cut records
(*The cut of a ready order*).
A person starts `mc repair` at the terminal; the sole unattended repair
entrance is the runner's delivery of marks after a signals pass. It calls
the same draft/review/release functions directly, not the terminal command
from a session. The runner cuts the order after release.

## Lanes

`mc run lanes <n>` sets one total across repositories and session kinds,
from 1 to 16. It is read live. Raising it starts additional lanes; lowering
it lets sessions above the new count finish. `memoro` and `memoro-cli` are
the two repository names the runner serves.

Cloud lanes stand beside this total, with their own number and their own slots
([mc-cloud.md](mc-cloud.md)).

A slot is taken at the last moment before launch, with no await between
checking and taking. Sessions held by a predecessor count too. A held lane
polls every 15 s; admission is FIFO, with waiters visible in
`runner/waiting.json`. STOP and UPDATE retire their waiting tickets.

No new session starts unless the disk policy admits it
([mc-tidy.md § Disk pressure](mc-tidy.md#disk-pressure)): 20 GB available on
the scratch volume, asked at the top of a pass and again at the start itself.
Below it a cleanup for space is started beside the work when none is going, and
sessions start again as soon as a reading is at 20 GB, also while it still
cleans. A reading that fails refuses. No session
waits ten minutes just because another start holds the admission lease:
contended lanes, and one that met a runner lock somebody else kept, retry within one second, remeasure, and still honor STOP,
UPDATE and the configured lane total. The lease remains exclusive through
allocation and spawn and is released before waiting for the session to end.
Dead-owner leases are reclaimed; live owners retain exclusion. No session
starts either below 20 percent host available memory. On Linux this is
`100 * MemAvailable / MemTotal` from `/proc/meminfo`: `MemAvailable` includes
memory the kernel estimates can be made available without swapping, including
reclaimable memory, and is not `MemFree`. Darwin keeps its existing sysctl
measurement. This is host telemetry, not cgroup/container headroom; an mc
process constrained by cgroups is not protected by this measurement. Missing,
unreadable or invalid telemetry is unknown and keeps the existing fail-open
policy: a session is admitted on unknown memory. The runner writes `disk.json`
or `memory.json` and removes the hold when the reading recovers. A timer reads
the disk every minute, beside the lanes and chores, starts a cleanup for space
below 30 GB, releases the claim of a cleanup that died and ends one that has made
no progress for 30 minutes. Sessions already running and the merger go on. Synthetic fixture evidence does not establish Linux
deployment readiness or reboot/service behavior.

Each session's scratch directory gets an ownership record,
`.mc-scratch.json`, with its session and start, and its end and exit once
the session is over. Scratch is no longer removed by age; tidy's rule S
reclaims only on that record: an ended session, or one whose runner has gone
with no end recorded (`mc-tidy.md`, rule S).

The end follows a fixed order. The runner writes the end marker, then the
session's finalized logs (`writeSessionLogs`), and only then awaits
`mc scratch sweep` for this session's scratch directory, in a child process
bounded at 120 s, so the event loop is not held. The sweep removes this
session's own registered source exports, rechecking each candidate immediately
before removal with fresh activity, ownership, source and content evidence
(`mc-tidy.md`, Registered source exports); it never scans other scratch,
evidence, worktrees or caches. The same rule runs for a successful, failed or
interrupted-but-resolved session. A refused or failed sweep is recorded as
cleanup in the runner log, and its exports stay for the next tidy pass; it
changes no session exit, goal verdict or provider classification. Routine and
pressure tidy remain the retry path, so nothing here adds a time-based rule.

## The session

`runGoal` keeps the existing goal worktree and branch. Build, repair and mend
use the first repository; review uses the
[selected review repository](mc-goals.md#review-repository). An unbuilt branch
is remade from origin/main before its first build
when it has no commits of its own. Main advancing alone does not justify
synchronization; necessary dependency, acceptance or conflict integration is
owned by the working session under mc-goals.md, *Integrating main into a goal*.
A missing worktree is recreated on its goal branch when possible. A missing
role or tool skips launch; a worktree failure is recorded in LOG.md. The
prompt includes the rendered goal (its numbered parts, its documents and criteria), and the
role tells the session to read LOG.md first.

- A build uses `build-session:goal` on the catalog's `build` list; a goal has no class.
  It gates, commits and publishes with `--no-merge`. It ends with `mc goal log`,
  moving to review only once every criterion has been checked and met.
- A review uses `review-session:goal`, the open PR and its head. It judges,
  never builds: it writes REVIEW.md in its fixed form, then `mc goal stage merge`
  sends all registered PRs to merge, or `mc goal stage desk` sends the goal to
  the desk for its one round. The second failed review goes directly to
  Martin for a decision. A review after repair is narrow:
  its prompt names the previous review's heads and failed items, and lists the
  untouched areas the diff tripped. A cut-short review runs again without
  counting. For endings that count, the first leaves the goal `review · ready`
  for a retry; the second in the same review stage sets `review · Martin`.
  See [Review recovery](mc-goals.md#what-a-review-session-does).
- The desk's round uses `desk-round` on the `finish` catalog list, not
  the `build` list, on a goal in `desk · ready`: one a review rejected, or whose build reported its
  order wrong. Its prompt says which. The run row's kind is `repair`; it ranks as finish did. Before the launch
  README.md is copied to `ORDER-BEFORE.md` beside the goal. See
  [the desk's round](mc-goals.md#the-desks-round).
- A goal mend uses `mend-session` for merge failures (conflict, failed candidate check or moved judged head), repairs and requeues merge. Pre-merge blockers are resolved in-role or sent directly to Martin. The first two failed merges run mend; its ready result retries delivery. The third failed merge waits on Martin. Both run in the goal's worktree, the desk's round on the finish list and mend on the mend list (never the goal's class), and write the merge handoff when they queue. See
  [repair and mend](mc-goals.md#repair-and-mend). A draft gets no delivery session, and there is no plan session on a goal: a ready order is cut by code (*The cut of a ready order*).

These are fresh sessions, not a resumed execution chain. If a session ends
after handing its goal to merge, its lane is available for the next assignment
without waiting for the merge. The merger lands goal PRs through the ordinary
round on the current base, reusing the session’s whole-selection receipt (exact
or delta) and measuring the rest; it does not re-check criteria or the reviewed
head. `mc goal stage merge` writes a handoff receipt in the
session's scratch directory after queueing every PR. The runner checks it
every 250 ms, ends its own launched child, and releases the current file,
slot and goal/programme claims after the child closes. Partial queue failures
write no receipt and leave the session able to retry. A review must
write its records before the final stage command.

When the runner counts a build ending without a log entry, it writes one;
three such ends in succession set the goal Martin; the stage stays build.
A build or a round at the desk cut short by its provider (*Cut-short sessions* below)
and a host-refused ending write no runner entry and do not count.
A normal build end with more work leaves it build · ready for the next
session. See [goal recovery](mc-goals.md#what-a-build-session-does) for
build stops and declines.

**Offline.** An unreachable API is an `offline` interruption, not a goal
failure. Claude reports `connection_failed` or text such as `Can't reach the API
server`, ENOTFOUND, ECONNREFUSED or ETIMEDOUT. agy recognizes the same text
messages, plus `network issue connecting to the server`, `dial tcp`,
`no such host` and `server misbehaving`, in failed output or stderr.
A retryable marker alone does not make an agy failure offline, and its
login and quota matches take precedence. The ending writes no goal entry.
Its `runs.tsv` note is `offline` (with `,no-log` on a goal run without
a session entry). It holds every new model session of any kind — build, review, repair,
mend, the helper and the intake — for `offlineBackoffMs(n)`: a
minute, doubling, at most fifteen, with `n` the offline endings in a row. The
hold is in memory, so a restart starts without one. A session that ends any
other way clears it and resets `n` only when it started after the hold was set.
A session that started before the hold ends without clearing it, and the runner
says so in one line. Sessions already running are otherwise untouched.

**Cut-short sessions.** A session cut short is no answer about its work and
spends nothing on it. A review is cut short by its own rule
([`cutShortSession`](mc-goals.md#what-a-review-session-does)). Every other
kind is cut short by one rule (`providerCutShort`): the session produced
nothing of its own, and it ended on quota, on an interruption its reader names
(`offline`, `login`, `server`, `credits`, `key`), or as a
[host-refused ending](#launch-settings). What it produces is, for a build or
a round at the desk, a LOG.md entry; for a decision session, a settled item, an entry
or a change to the goal's GOAL.json; for a main-red mend, a row it moved out
of `running`; for a deploy mend, a recorded pull request or its row moved out
of `running`; a curation turn
never counts as producing. A non-zero exit alone is not enough: a silent crash
may be about the work, and the three-silent-builds stop stays its guard.

- A build or a round at the desk cut short writes no runner entry and is no step
  toward the silent-build stop.
- A decision session cut short counts no decision failure; the goal and the
  item stay as they were (*Decision lane*).
- A curation turn cut short gives the cadence back (*The manager's turns*).
- A main-red mend or a deploy mend cut short goes back to
  its queue with no attempt spent, as a reserve refusal does.

`runner.log` says, with the reader's note (`host-refused` for a host
refusal):

```
goal:<programme>/<goal>: <review|build|repair|decision> cut short by <tool>:<model> (<note>, <seconds> s) — no answer about the goal, it runs again
<name>: <main-red mend|deploy mend> cut short by <tool>:<model> (<note>, <seconds> s) — back in the queue, no attempt spent
<turn>: curation cut short by <tool>:<model> (<note>) — the cadence is given back
```

A decision on an item without a goal is named by its item id and says
`no answer about the item`.

Two sessions cut short in a row for the same `tool:model`, of any kind and
across any goals, set aside just that model for the 30-minute quota sleep
(`QUOTA_SLEEP_MS`), preserving a longer model refusal, so a broken model
cannot loop. The runner logs
`<tool>:<model> set aside until <time> — two sessions cut short in a row`.
The streak is stored as `model_cut_short` beside the model refusals in
`model-capacity.json`. Setting the model aside or a session on it that is not
cut short resets the streak; a host-refused ending and a cut-short goal mend
(a merge failure's) leave it alone: the host check owns that refusal. Plan
quota and login refusals still apply separately.

### Launch settings

**Claude host permissions.** Before choosing a runner route, mc reads the
user's `~/.claude/settings.json` and repository trust in `~/.claude.json`
(or the corresponding files under `CLAUDE_CONFIG_DIR`). The settings must
allow unscoped Bash and either unscoped `Read` or `Read(.../**)` rules covering
both the mc work root (normally `~/mc`) and the Claude skills directory.
An unscoped deny of either tool fails the check. Every `*.git` under
`~/mc/repos` (or the configured repository directory) must be trusted at its real path
in `projects` with `hasTrustDialogAccepted: true`.

A failed check writes a Claude provider refusal with the cause `host` in the
capacity snapshot (*Provider refusals and what lifts them*), not a
machine-wide offline hold: other providers can still take the work.
It uses the offline backoff duration (one minute, doubling up to fifteen
minutes). `runner.log` says `claude set aside — the host refuses its tools: <cause>`
when the hold starts. A passing check clears the refusal it set, not a
separate refusal, and says `claude usable again — the host allows its tools`;
a quota or login refusal the host refusal was written over comes back if it
is still live. A capacity read never lifts a `host` refusal.
The check does not edit the files or set an API-reserve hold.

Independently, a Claude goal session that wrote no LOG.md entry and, for
review, did not change REVIEW.md, is `host-refused` if the stream has at
least one tool result and all results are permission denials. Claude's denial
events and recorded calls count, as do tool errors such as `requires approval`,
`you haven't granted it yet` or `has not been trusted`. Mixed results and
streams with no tool result do not qualify. The runner writes the same
provider refusal and a `host-refused` note in `runs.tsv`, not a goal entry
or a failure count. A refusal inferred only from the stream lapses on its
own backoff. An unfinished decision session with all tools refused likewise
spends no failure attempt.

`mc model priority [auto|codex|claude|agy]` saves one global provider preference in
`runner/models.json`; an absent value is `auto`. The runner rereads it for each
fresh build, review and plan launch, including headless programme
planning, while an already-running conversation is unchanged. A preferred
provider wins among usable subscriptions regardless of relative headroom or
review build-model avoidance; within that provider the existing capacity and
model ranking remains. Preferred Claude with unknown, stale, failed or reset
usage is an attempted subscription launch even when Codex has measured room;
this does not assert unknown usage is zero. A live refusal or unexpired full
window of a provider excludes that provider until its reset; a quota refusal
of agy excludes only the model it refused (*Quota scope*). An unavailable preferred Codex
model/effort falls back to another subscription before API reserve. Existing
API-off guards still apply.
`auto` keeps capacity balancing. Manager and intake use role-appropriate
provider models; manual explicit tool/model choices and interactive
sessions retain their selections. The page displays this setting and
its menu's `priority auto|codex|claude|agy` command writes through `mc model`.

Catalog routing supplies the tool, model and effort. The shared internal
`SESSION_DEFAULTS` fallback still has these rows (`step` is an internal key,
not a unit of runnable work):

| kind | `model` | `effort` | `advisor` |
|---|---|---|---|
| step | `opus` | `medium` | none |
| review | `opus` | `high` | none |

- **`tool:`** — `claude` by default in shared settings; catalog routing selects
  the candidate's tool. A missing tool is a visible refusal.
- **`model:`** — `opus` by default in shared settings; a goal's model comes
  from its catalog candidate, not from a field in its brief.
- **`effort:`** is passed through the adapter: Claude `--effort`, Codex
  `-c model_reasoning_effort=<level>`; agy takes its effort in the model slug
  (`gemini-4-argon-high`) and gets no effort flag, so the catalog refuses an agy
  candidate whose effort differs from its slug's level (`mc model add` and `set`
  say so, exit 2). Codex's model goes to
  `codex exec -m <name>`. The legacy schema names `haiku` and `opus` on claude,
  `gpt-6.2-sol` and `gpt-6.1-terra` and `gpt-6-luna` and `gpt-6.1-sol` on codex; catalog candidates are tool-specific.
- **`check_in_minutes:`** — 60 minutes by default: Claude receives a prompt
  asking whether the session is still moving the goal, not an elapsed-time kill.
- **`stall_minutes:`** — 20 minutes by default: silence is watched separately.
  A session with background tool tasks is asked before it is treated as hung.
  Sleep detected on the machine rearms this guard. Codex receives neither
  stdin check-ins nor this watcher.

The headless argument shapes include:

```
claude -p [--effort …] [--advisor …] --autocompact 150000
codex exec [-m …] [-c model_reasoning_effort=…] -c model_auto_compact_token_limit=150000
agy -p '<role instructions> --- TASK --- <task>' --output-format stream-json|json \
    --dangerously-skip-permissions --disable-slash-commands [--model <slug>] [--conversation <id>]
```

agy has no instructions flag: the role's markdown leads the one `-p` argument,
behind a `--- TASK ---` separator, and a resumed conversation (`--conversation`)
gets the task alone. A session whose output mc reads whole (the helper and manager turns) takes
`--output-format json`. That one argument stays within Linux's 128 KiB
single-argument limit (`MAX_ARG_STRLEN`); the largest role text is about 18 KB
with the shared text. agy's output is read by the `agy-stream` reader: the
`result` event's (or the json object's) `status`, `response`, `num_turns`,
`usage` and `error`, tokens as reported (`input_tokens` is the uncached input,
`output_tokens` holds the thinking, cache reads are read beside the input and
never subtracted). A non-`SUCCESS` status, an `error`, a non-zero exit or an
empty stdout at exit 0 is a failed session; a quota text is `quota`; a missing
sign-in or a locked keyring is a `login` refusal, which agy's plan counts as a
plan refusal (`LOGIN_REFUSES_PLAN`).

`AUTOCOMPACT_TOKENS` (150 000) bounds Claude's and Codex's context: the session
compacts there and goes on. agy has no such limit here. Both use the shared instruction assembler and their native tool
adapters. Native delegation is the tool's; mc starts and counts no subagents.
Claude's allowlist stays narrow and strict MCP configuration excludes
user-level servers.

**Installing agy** is Martin's act, once: put `agy` on the runner's `PATH`, sign
in (`agy` once, interactively), and leave the `login` keyring collection
unlocked, since agy keeps its sign-in in the Secret Service and a locked
collection reads as a login refusal. The runner's child already has the user's
D-Bus session bus, so mc adds nothing; an empty-password login keyring, or
unlocking it at login, lets an unattended session reach it. Then add agy to
the catalog with `mc model` (`mc model add review agy:gemini-4-argon-high:high`,
`mc model priority agy`); the defaults already list it first in review. agy
also runs the interactive entrance `mc martin` and the server's
`mc session`, in the terminal that starts it
([mc-interactive-sessions.md](mc-interactive-sessions.md#a-tool-that-lives-in-the-terminal-agy)).
The retired `mc helper` desk is not one of them.

**Finding Codex.** The Codex launch takes the first usable candidate of
`which -a codex`, in that order (`resolveRealCodexBinary`, `src/lib/codex.js`).
Two paths are mc's old wrapper paths, `~/.local/bin/codex` and
`~/.local/bin/codex-memoro`. A candidate at one of them is chosen only when it
is npm's official CLI: its real path ends in
`node_modules/@openai/codex/bin/codex.js` (what `npm install -g @openai/codex`
links there with a user prefix) and its content is neither an mc shim nor an
mc launcher (`isManagedCodexShim`, `isManagedCodexLauncher`). Anything else at
those paths is skipped, so mc never recurses through its own wrapper. A
candidate anywhere else on `PATH` (Homebrew, a native binary,
`/usr/local/bin/codex`) is chosen as it is. With no usable candidate the Codex
launch is missing and says `could not locate the codex binary`.

## What the runner writes

- **`runner.json`** stays one, naming the runner, its code and arguments.
- **`current-<repo>.json`**, with `-<lane>` for additional lanes, exists while
  a session is in flight. It carries kind, goal, tool/model/effort, worktree,
  pid, start time and check-ins. Removal is paired in a finally.
- **`follow-ups.json`** keeps what the follow-up round has learnt: the merge
  commit and time of each merged pull request it waited for, and the problems it
  has already said.
- **GOAL.json and LOG.md** hold the goal state and runner entries. The runner
  never writes its goal text, contract, boundaries or criteria.
- **Session logs** share a stem under runner/log: `.jsonl` is the stream,
  `.json` the parsed result or summed usage, `.json.err` stderr.
- **runs.tsv** appends one row after each session or chore, in this order:

```
ts name kind exit seconds pr turns input output cache_read cache_write session note land_seconds model class tool effort billing cost
```

`cost` is the session's list-price cost in dollars, priced when it ends
([mc-status.md § The cost estimate](mc-status.md#the-cost-estimate)); `-` for
chores, merge rows and rows written before 2026-11-09. The file keeps the
header it was created with; readers take a shorter header that is a prefix of
`RUNS_HEADER` as `RUNS_HEADER` (`readRunRows`, landed.js).

The page reads these files, not a transcript to infer the goal's state.
Dropped goals are finalized and archived immediately through the shared drop
operation on ordinary reconciliation, even without a stage timestamp. It
closes exclusively owned PRs, cancels their queue rows, preserves PRs with an
unfinished co-owner, and retains failed/unsafe cleanup for retry without
starting a recovery session. Done goals are archived the same way at the next pass, with no hold, each with
one row in `goals/goal_log.md`; a goal a live session owns is left for the pass
after the session ends, with no log entry, and any other archive refusal is
recorded once. One process archives at a time (`runner/goal-archive.lock`,
`archiveAlone`), since two runners overlap at a handover: a goal another process
is archiving, or has archived since the pass listed it, is passed over and
nothing is written. Every five
minutes at most, `settleLanded` checks carried PRs and sets done once all are
merged or closed and at least one merged. See [mc-tidy.md](mc-tidy.md).

## Sleeping and stopping

STOP and UPDATE are read between picks and inside idle waits. So is
`runner/WAKE`: a desk act that changes what may run — setting a programme state, a
`mc goal` stage move, `mc goal release`, a closed desk item — rewrites it, and
an idle lane whose wait began before that ends its wait at the next 30-second
poll instead of sleeping out `--idle-sleep`. The helper's
shared quota pause reports `every lane sleeping 30m` when no reset is named;
a named reset sleeps until one minute after it. Orders break the pause in
short slices. That pause is for a plan-scoped quota only: a quota that refused
one model (agy) pauses no lane (*Quota scope*). A goal's provider refusal instead
records that provider's unavailability and lets the next goal route past it. API
and plan refusals are recorded separately for the next launch.

### Billing

Every MC session starts on its selected provider's subscription. agy runs on
its plan only: it declares no API route, so the reserve below never launches it
and an agy candidate that is spent or refusing is passed by, never routed to a
key. A current plan
window below 100% remains eligible. At 100%, or after that provider refuses a
plan request, the next launch uses its API key through the local billing gateway.
This applies to every current MC session path: build, review, repair, mend,
helper, and interactive sessions, with one exception: a programme's i18n goal
runs on subscriptions only ([The i18n goal](#the-i18n-goal)). An interactive `mc martin` still lets
Martin choose the tool and model; billing follows that choice. A repair build or
mend session runs on its own catalog list (finish, mend; `finish` is the list's name, kept), never the
`build` list, and is billed as any other session. `mc run --billing` shows both providers' next routes, names an agy model
that refused and its reset (*Quota scope*), and gives each refused provider
its refusal in brackets: until when, its cause and when it was first seen
(*Provider refusals and what lifts them*), as in
`claude 101% (refused until 2026-11-24T21:20:00.000Z — quota, first seen 2026-11-24T18:59:02.000Z) API · codex 41% plan`.
A refusal known only from Claude's `plan.refused_until` has no `first seen`.
Only the refusal in force is printed, not one held under a host refusal. The
MC page shows one billing line.

`mc run --billing --refresh` runs every provider's capacity reader once,
together, as the runner's poll does: each reads the network outside the
runner lock and writes under it, and an answer whose provider changed in the
file meanwhile is dropped by the baseline taken before the read. It works
with or without a runner. It prints one line per provider,
`mc: <provider> read — ok` or `mc: <provider> read failed — <why>` (a reader
that throws is a failed read), then the usual billing line, which shows any
refusal the reads lifted. It exits 0, or 1 when every read failed. It writes
nothing to `runner.log`. `--refresh` goes only with `--billing` alone:
`mc run --billing --refresh codex on` is refused with
`mc: --refresh takes no provider — mc run --billing --refresh`, exit 2.

The API reserve is the sessions' own switch; `mc keys api` is the one for every
other call ([mc-keys.md](mc-keys.md), *The API switch*). It is switched per provider:
`mc run --billing <claude|codex> <on|off>`. Off, a spent plan stays the plan —
the session meets the plan's own refusal and the runner waits it out — and a
catalog-routed goal passes over that provider's reserve for the next enabled
reserve in its configured list, waiting when no candidate has an eligible
subscription or enabled reserve. The wrapper reads
the switch again before it opens the key, so a launch decided before the switch
was turned off never reaches the API. A running session keeps its billing.
Absent, both are on.

`mc run --billing <claude|codex> first` turns the reserve on and puts every
runner-launched session of that provider (goals, decisions, mend, scheduled
turns) on its API key while the plan still has room, so a credit can be spent
before the plan is (Martin, 2026-11-25). The class chooser still picks by plan
headroom; only the billing of the chosen launch changes. Interactive sessions
keep plan first. While `billing-state.json` marks the credit unusable (balance
spent, key rejected, workspace limit) or the reserve is held unavailable, the
runner session goes back to the plan instead of waiting. `on` or `off` ends
it. `mc run --billing` names the setting as `(API first for runner sessions)`
and its `next <provider> session` lines read as a runner launch.

### API admission before the model starts

Runner-owned API launches distinguish a disabled reserve from a key that
cannot be opened. Both are admission refusals while the wrapper still owns
the launch. A tool that has started answers through the ordinary exit and
stream rules. A refusal spends no work retry or scheduled turn. The runner
releases the claim, restores any queue request or cadence marker still
owned by this launch, and records the reason without model usage.

An unavailable enabled reserve is held for that provider for 60 seconds, a
credit marked unusable in `billing-state.json` (`credits.unusable_until`, such
as an exhausted balance, rejected key, or spent workspace limit) holds that
provider's reserve until its recorded retry time, and an
explicitly disabled reserve (`mc run --billing <provider> off`) is passed over
for the next enabled reserve in the configured list. The chooser considers
eligible subscriptions first, including a held, unusable-credit or API-off
provider's plan, then
the enabled, unheld reserves in its configured list. When no candidate in the
list has an eligible subscription or enabled reserve, work waits and names each
candidate's reason. Both the final billing
choice and dispatch check the hold, including a plan pick now billed on the
reserve. The wrapper still checks the switch before opening the grant.

The runner log names the provider and either says when its reserve is
eligible again or that its API is off. If there is no eligible route, the
normal pick reconsiders the work. This applies to goals, decisions, programme
planning, scheduled manager, both goal-less mends, and
scheduled learning and signals.

### Quota scope (`QUOTA_SCOPE`)

A quota refusal names who was refused. Each adapter declares it as
`QUOTA_SCOPE`, read through the registry like every other capability, and a tool
that declares none is refused by name where the refusal is written:

- `'model'` (agy) — the quota is a model's. The refusal is written for that
  `tool:model` until the reset the message names, else for the quota sleep
  (`QUOTA_SLEEP_MS`). The provider stays eligible and review passes the model by;
  another agy model is still chosen. agy's text names the reset relative
  (`Resets in 149h56m21s`); `quotaResetAt` reads that form, capped at eight days
  (`QUOTA_RESET_MAX_MS`), as it reads a clock time.
- `'plan'` (claude, codex) — the quota is the plan's. The provider is refused
  until the reset, as before, and Claude's `plan.refused_until` is written as it
  always was.

Plan refusals are provider-wide for a plan-scoped quota or a login refusal on
a tool whose plan counts it (`LOGIN_REFUSES_PLAN`: agy, claude, codex). A quota
read whose model is not known is also written provider-wide. A full agy
window read by `/usage` without a reset, a Codex capacity read refused at
login and a [Claude host refusal](#launch-settings) can also set a
provider-wide refusal in the snapshot.

For Codex, a non-zero exit is a login interruption if an `error` or
`turn.failed` event or stderr reports a 401 (such as `401 Unauthorized`),
`token_revoked` or `refresh token was revoked`, unless quota matched first.
A 401 on stderr does not turn an exit 0 into a login refusal.

Session plan refusals go through `refusePlanOnRead` (`plan-refusal.js`) to
`model-capacity.json`: a provider-wide refusal is `refusal_until`, and a
model refusal goes in `model_refusals`, an optional map per provider from
model slug to ISO instant. A
file without the map reads as empty, and an instant that has passed holds
nothing. `chooseCandidate` judges the provider's refusal first and then the
candidate's own model refusal; a model refusal is never a reason to route to an
API key. The lane-wide `quotaPause` (learning and signals passes) runs for a plan-scoped quota only. `mc run --billing` names
the refused model and its reset (`agy 57% (gemini-4-argon-high refused until
2026-11-22T17:27:21.000Z) plan …`), and `billingRoute` for another model of the
provider still reads *plan available*.

**Provider refusals and what lifts them.** A provider-wide refusal in
`model-capacity.json` carries its cause and the instant it was first seen
beside its end (`refusal_until`, `refusal_cause`, `refusal_since`, additive):

- `quota` — a session's quota, or a capacity read that found the plan full
  (agy's full window without a reset).
- `login` — a login the plan cannot get past (`LOGIN_REFUSES_PLAN`), read from
  a session or from a Codex capacity read refused at login.
- `host` — the [Claude host check](#launch-settings).

A refusal in a file without a cause reads as `quota`, and so does a live
Claude `plan.refused_until` in `billing-state.json` with no capacity refusal
beside it. A renewal of the same cause keeps the first instant seen and takes
the later end. Between `quota` and `login` the later end wins, with its cause,
first seen at that write. A `host` refusal is never replaced by a `quota` or
`login` one: that one is held under it (`refusal_under`, kept only under a
`host` refusal), by the same later-end rule. A `host` refusal written over a
`quota` or `login` one takes over with its own end and holds that one under
it. When the host check clears its refusal, or the refusal passes, a live
refusal under it is the one in force again.

A capacity read of the provider that succeeds and leaves no known window at
or above 100 % (and, for agy, reads no full limit) is clean. A clean read lifts
a `quota` or `login` refusal and, for Claude, also clears
`plan.refused_until`. The runner's poll then says in `runner.log`
`<provider> usable again — its usage read shows no spent window (the <cause> refusal until <instant> is lifted)`.
A read that still shows a full window keeps the refusal, and so does a failed
read or one dropped by its baseline. A `host` refusal is left to its check: a
clean read lifts only the refusal held under it, and the provider stays
refused, with no "usable again" line. A clean read also lifts the quota
refusals of single models (agy's), since no window of the plan is spent, and
`runner.log` says `<provider>:<model> usable again — …` in the same words. A
model set aside for cutting sessions short (listed in `model_set_aside` beside
`model_refusals`) stays until its instant: usage says nothing about it. A refusal is lifted at the next poll (`CAPACITY_POLL_MS`) or
by `mc run --billing --refresh` (*Billing*); there is no check before each
launch.

The gateway wrapper opens only the fixed `mc-anthropic-api-key` (Anthropic) or
`mc-openai-api-key` (OpenAI) record from MC Vault. The provider key stays in the
wrapper process. The coding tool receives an expiring, request-limited loopback
grant, and requests only the chosen model through the provider-specific route.
An interactive session (`mc martin`) is the exception: its grant names
no model, because `/model` inside the session changes it, and a grant on the
launch model refused every request after the switch.
Linux SSH Claude background sessions use a detached gateway holder rather than
letting the attaching client own the wrapper. It shares the wrapper's key-opening,
API-switch recheck and grant construction. The holder outlives both `--bg` and
`attach`, serving the same 500-request, 12-hour grant until the provider pid dies
or the grant expires. The grant reaches Claude only through settings env
`ANTHROPIC_BASE_URL` and `ANTHROPIC_AUTH_TOKEN` in a 0600 file in a 0700 directory
under `runner/claude-background/`; cleanup removes it on death or expiry. The
provider key is opened only in the holder, never in the attaching client.
A Linux SSH Codex entrance session on credits runs its own `codex app-server`
behind the same gateway wrapper: the wrapper is the long-lived parent of the
server (and so of the session's tools) with the grant in the server's
environment, and lives until the server dies or the grant expires. Its optional
`--session-directory` mode stops the server at `expiresAt` and removes its
directory and register entry, leaving a one-shot expiry status for the next
entrance. Both providers' persistent credit sessions end at their bounded grant
expiry, without renewal; the conversation can be resumed in a new session.
Sessions on plan billing have no grant clock. The terminal's `codex --remote`
client holds no grant and no key. See
[mc-interactive-sessions.md](mc-interactive-sessions.md#codex-its-own-app-server).
The runner never reads or places the key in a session's environment or argv.
The key must be in this computer's key store before an API reserve can run. A
missing or unreadable key fails the API launch visibly, and the line names the
provider and how the key is added. Each key is put there once:

```sh
mc keys billing set claude
mc keys billing set codex
```

The command asks for the key without showing it (or reads it from stdin) and
keeps it under a fixed name, `mc-anthropic-api-key` or `mc-openai-api-key`
(`src/mc/billing-keys.js`). `mc keys billing` says which are held, never a
value. On a machine without a key store `src/lib/keychain.js` keeps it in
`~/.memoro/secrets.json`, mode 0600.

This first version keeps the same macOS user for the wrapper and coding tool.
It prevents accidental key exposure through session environment, arguments,
files, and logs; it does not isolate a malicious process with the user's OS
permissions from the key store. The grant can be used by the session
until it exits, expires after 12 hours, or reaches 500 requests. The gateway
binds only to `127.0.0.1` and exposes no management or key-reading endpoint.

Codex reaches the gateway over a websocket (`supports_websockets=true`), so a
request on an open connection carries only what is new since the previous
response. Over HTTP every request carried the whole thread: a 205k-token thread
measured 8.3 MB on 2026-10-29, and the first API request of a thread started on
the plan took 114 s to its first byte. The upgrade arrives on
`/codex/v1/responses` with the grant, which is checked before the handshake (401
or 404 on the raw socket otherwise). Each session socket gets its own upstream
socket to `wss://api.openai.com/v1/responses`, opened with the key inside the
wrapper and the session's `OpenAI-Beta` value. Every `response.create` frame is
checked for the session's model and counts one request against the same 500;
a refused frame closes the socket with 1008 and is not forwarded. Provider
frames pass through unread, and a refused upstream handshake closes the session
with 1011 without relaying its body. Codex first sends a `prewarm`
`response.create` with `generate: false` on a socket of its own (recorded
2026-10-29, codex-cli 0.165.0); it counts like any other. HTTP stays for
`responses/compact`, `models`, and Codex's fallback. The body limit is 64 MiB,
also per websocket frame; a larger
body is read to its end and answered 413. Codex's remote compaction has its own
route, `/codex/v1/responses/compact`. Off a terminal the wrapper gives the tool
pipes of its own rather than its own stdout: codex sharing it panicked with
EAGAIN (`os error 35`) on 2026-10-29.

`billing.json` holds the API switch (`api: { claude, codex }`); its old manual
plan/credits/auto mode is no longer read for routing. `billing-state.json` retains Claude's observed plan windows and
refusals. The provider snapshot in `model-capacity.json` supplies both
providers' plan usage. A plan refusal is written for the next launch; crossing
billing boundaries starts a cold cache context.

## The build list and capacity (ruling 59)

A goal names no model and no class (Martin, 2026-11-21: the classes `fast`, `medium`
and `large` are removed): its build sessions run on the catalog's one `build` list.
Every other unattended role runs on its
own catalog list: `review`, `finish` (the desk's round), `mend`, `manager` (an unattended manager turn
without an explicit tool or model) and `decision` (desk items, learning and signals passes). A role list never borrows `build`'s
candidates: with none of its own usable and its API off, the session waits
(Martin, 2026-11-09). Interactive `mc martin` keeps its own
selection. The route
is decided locally, before a tool is launched, from the catalog
(`~/mc/runner/models.json`) and the capacity snapshot
(`~/mc/runner/model-capacity.json`). Choosing spends no model turn and reads no
account. The snapshot is refreshed by sessions that run anyway, and by
independent read-only collectors due at startup and every 15 minutes for both
providers. Every list is judged by the same capacity, provider-priority,
bootstrap and API-reserve rules over its own candidates; review adds one. Decision instead takes the first usable subscription candidate in catalog order, including unknown-Claude bootstrap; only when none is usable does the usual API reserve apply.
Review ranks usable subscriptions by provider priority, then
headroom; ties avoid the build model, then follow catalog order. Codex needs a
fresh successful capacity observation listing the model and effort. Auto mode
retains unknown-Claude bootstrap only when no candidate has measured usable
capacity. Explicit Claude priority may also attempt its subscription with
unknown, stale, failed or reset usage ahead of known Codex capacity; unknown
does not mean zero. With no usable subscription, priority orders API reserve
candidates. The review waits when the selected API is off.

**Review's first candidate is its first choice.** Whenever the catalog's first
review candidate can run (not refused, not exhausted, its tool launchable, and
either known under the plan limit or unknown on a tool that bootstraps) review
takes it, whatever the others' headroom, and a provider priority does not
outrank it. Only build-model avoidance does: when the first candidate's model
built the goal, the ranking above
chooses, as it does among the rest when the first cannot run. The API reserve
takes only a candidate whose tool declares an API route; a list whose
candidates have none waits, naming each and "no API route". A candidate whose
tool cannot be launched here (agy not on `PATH`) is *unavailable*, never
chosen, and review falls through to the next.

**Reader walks.** Programme review walks the `review` list;
[the ask reader](mc-jev.md#the-reader) and learning use `decision`, and
manual desk preparation uses `build`. Each keeps its own author rule. In
selecting a launch, the walk sets aside a candidate whose tool cannot launch
or whose billing is `unavailable`, then asks the router again without that
`tool:model`. It reports each set-aside once:
`mc: <kind> <target>: <tool>:<model> cannot read — <reason>; trying the next reader`.
That line goes to stderr, or to `runner.log` for scheduled learning. If no
route remains, the stop lists the candidates set aside and why, along with
the final routing reason. This is selection before the turn, not a retry
of a reader that launched but gave no verdict.

**The catalog** is Martin's. `mc model` is its only writer, and the file is
written whole or not at all:

- `mc model [list] [--json]` — the candidates of build, review, finish,
  mend, manager and decision, each a numbered list in catalog order, and whether
  they come from the file or the defaults.
- `mc model priority [auto|codex|claude]` — show or change the provider
  preference for unattended launches; an absent setting means `auto`.
- `mc model add build|review <tool>:<model>:<effort>` — appends a candidate;
  `add` takes finish, mend, manager and decision as well.
- `mc model remove build|review <tool>:<model>` — removes the candidate
  with exactly that tool and model; a list keeps at least one. `remove` takes
  every list as `add` does.
- `mc model set review <tool>:<model>:<effort>` — replaces the whole review
  list with that one candidate; `set` takes finish, mend, manager and decision as
  well, never `build`.

With no file, the defaults are: `build`, `codex:gpt-6.2-sol:high` then
`claude:opus:high`; review, `agy:gemini-4-hydrogen-high:high`, then
`claude:opus:medium`, then `codex:gpt-6.2-sol:medium`; finish, `claude:opus:high` then
`codex:gpt-6.2-sol:high`; mend, `codex:gpt-6.2-sol:high` then
`claude:opus:medium`; manager, `claude:opus:medium` then
`codex:gpt-6.2-sol:medium`; decision, `claude:opus:high` then
`codex:gpt-6.2-sol:high`. A file without finish, mend, manager or decision reads
that list from the defaults; a file that still holds the `plan` list of the removed headless plan session reads, and the list is ignored and not written back; a file without `build` also reads its default. A file written with the retired classes `fast`, `medium` and `large` reads `build` as its `large` list (else `medium`, else `fast`) and is written back with `build` and none of them the first time `mc model` changes it.
Missing defaulted lists are written back with every list the first time
`mc model` changes it. A file whose
`review` is one candidate object, as files were before review was a list, reads
as a list of that candidate and is written back as a list the first time `mc
model` changes it. A file that is there and cannot be read is refused, never quietly replaced by the defaults. A catalog
edit never rewrites a goal.

**The snapshot** is the runner's, kept apart from the catalog, so an observation
never edits the catalog and an edit never rewrites what was observed. Per
provider it holds the last valid observation (when it was taken, each window's
fraction used and reset instant, the models listed where known, any refusal
instant) and, beside it, the last failure. A failure never erases the last valid
observation. A window whose reset has passed is expired: its usage is unknown,
never zero.

- **Claude is observed passively.** After each claude session the runner reads
  the `rate_limit_event` windows in that session's stream and writes them
  (`observeClaudeStream`). A refusal a session got is written as the provider's
  refusal until its reset, or for the quota sleep when none is named
  (`refuseProvider`). No account read and no extra turn.
- **agy is read by `agy -p /usage --output-format text`** (`agy-capacity.js`,
  the `agy-usage` reader), at startup and every 15 minutes, in the runner's
  environment less the provider API keys and agy's dropped variables, bounded to
  60 s and 1 MiB; agy has no usage API. Per model group it takes "Five Hour
  Limit Remaining" and "Weekly Limit Remaining" percentages (fraction used is
  one minus remaining) and the tightest group is the provider's. Only what was
  read is stored: a window with a printed reset is a window; one with none is not
  stored, reads *unknown*, and agy bootstraps on it (no reset is invented); a
  window at its limit with no reset is a refusal until the read's time plus the
  quota sleep, renewed by each read while it stays full. Output holding no limit
  line is a failed read: the last valid snapshot is kept and marked failed, the
  choice is judged on it, and the reader stops for the life of the runner after
  the first one (the runner log says so once), so a `/usage` that agy took as a
  prompt costs one turn, not one per poll. The format is documented, not
  recorded (`tests/fixtures/agy/README`).
- **A plan refusal is written by every unattended caller.** A session whose
  read is `quota`, or a `login` on a tool whose plan counts it as a refusal
  (agy, claude, codex), on the plan route, is written as a refusal until the reset it
  names, else for the quota sleep — the model's for a model-scoped quota, the
  provider's otherwise (*Quota scope*) — by one function
  (`plan-refusal.js`) the runner's `refuseProvider`, the helper
  and manager turns, learning and signals passes all call; a write
  that fails is said and the session's result stands.
- **Both providers are polled independently** at startup when no recent attempt
  exists, then every 15 minutes, outside chores and lanes. Reads do not overlap
  per provider; failures suppress retries for 15 minutes. A pending UPDATE
  pauses reads; the timer ends on STOP, a successful handover, a drain or exit,
  so a failed handover keeps polling. Completion patches the latest snapshot
  under the short runner lock (on the work root, never over a network wait),
  preserving other-provider, newer-observation and refusal
  updates. Codex `app-server --stdio` is sent `initialize`, then `account/rateLimits/read` and
  `model/list`, every page of the list up to five. It is never sent a thread or a
  turn, so no model is asked anything and no rate-limit reset is spent, and
  `send` refuses any other method. It is bounded to 20 s and 1 MiB. Credits are
  not read: they are not subscription headroom. If the failed Codex read's
  JSON-RPC error or app-server stderr matches the same login refusal as a
  session, the failure also sets Codex's provider refusal (cause `login`) for
  the quota sleep; a later clean read lifts it (*Provider refusals and what
  lifts them*).
  Claude makes only a GET to the fixed `https://api.anthropic.com/api/oauth/usage` origin using the installed
  Claude Code login (Keychain service on macOS, otherwise its standard
  credentials file); redirects are denied. It parses subscription
  `five_hour`/`seven_day` usage only, never overage credits. Each Claude window
  is validated on its own, by the same rules (finite `utilization` from 0 to
  100, a strict `resets_at` instant). A read counts when one window validates;
  a window that does not is named in the runner log by window and one of four
  words, `absent`, `not an object`, `utilization` or `resets_at`, never by a
  value. A window the response does not carry (`absent`) is no longer held: it
  replaces the last observation, so it cannot keep a refusal standing. A window
  the response carries but that does not validate keeps the last valid
  observation, under its own reset. A response with no valid
  window is a failure, and its log line names both windows and their words.
  Neither provider's credentials or raw response is logged/persisted. Each collector is bounded
  to 20 s and 1 MiB. Failures retain the last valid snapshot and record attempt
  and failure. Claude's passive stream observations remain supplementary.
- **Not verified live.** Controlled fixtures test the collectors; the fixed
  Claude request/auth contract was matched to inspected installed-tool code.
  No live provider request, login or model run was made. The polled Claude
  response itself has still not been seen: every `rate_limit_event` in this
  runner's Claude session streams from 2026-11-01 to 2026-11-14 carries
  `seven_day` and none carries `five_hour`, so an absent or null `five_hour` is
  the likely refusal (an inference). The runner log names the refused window
  when a read fails. Codex account type is inferred from the successful capacity
  response.
- The retired cadence was: Codex was read once an hour from the chore pass.

**The choice at launch.** `chooseCandidate` judges each candidate of the list
at that instant:

- *refused* — its provider, or its own model, refused, and the refusal has not
  passed. Never chosen.
- *exhausted* — a window in force is at 100 % or more. Never chosen until that
  window resets.
- *known* — every window in force has a read, each under 100 %. Its headroom is
  what remains of its tightest window. The most headroom wins, and the first in
  catalog order wins a tie.
- *unknown* — no usable read, or a claude read more than 3 h old. Usage only
  grows inside a window, so an old reading proves nothing about now.
- *unavailable* (codex) — no fresh read, or the model is not listed at that effort.

Auto mode bootstraps unknown Claude only when no candidate is known. Explicit
Claude priority can bootstrap ahead of known Codex capacity. This is an
attempted subscription launch, not proven free quota. Billing status marks
failed, stale and unknown usage rather than showing zero or claiming the plan
is available.

**API reserve.** When no candidate has eligible plan capacity, the first
catalog candidate uses its provider's API key through the gateway. A pinned
review uses its provider's API without changing model. The API model must be
available to that provider's API account; MC does not maintain a separate API
model catalog in this version.

**Refusals and the wait.** A catalog-routed session is never switched to another
provider while it runs. If its provider refuses it, the refusal is recorded for the next launch,
and the next pick routes the goal again in a fresh session on the same branch. If the catalog has no candidate for the list, the
goal is skipped as `no-capacity`: it stays `ready`, and the next pick routes it again. The reason names each candidate and
why. The chooser also returns `retry_at`, the earliest instant an answer can
change; the runner does not act on it yet.

**Audit.** A catalog-routed goal's `runs.tsv` row carries `class` (the column keeps its name; a build writes `build`, other kinds `-`; older rows hold `fast`, `medium` or `large`), `tool`, `effort`, and
`billing` (`plan` or `credits`), and `model` is the model of the candidate it was
routed to. The session's `.json` `modelUsage` is the exact record of which models
ran and what they used.

## What runs beside it

The helper collect runs once per UTC day, on the first chore pass after 05:00Z;
the collect writes digests and categorised signals; the inbox drain catalogues
up to three app suggestions per pass with jev, no desk model turn ([mc-helper.md](mc-helper.md)). Daily
dependency readings and tidy use their own recorded rows too. A chore pass only
starts the daily tidy, which runs in a process of its own beside the work and
writes that row itself ([mc-tidy.md § When it runs](mc-tidy.md#when-it-runs)).
A cleanup, daily or for space, holds no lane and no chore, and goes on when the
runner stops or is updated.

Nothing prepares desk items unattended (Martin, 2026-11-21: "Desk-prepare är
ett skämt. Saknar värde. Ta bort trigger."): after the model-free desk item
sync, a new item waits for the decision lane or the desk as it is.
`mc martin prepare [<id>]` remains a person's manual entry ([mc-martin.md](mc-martin.md)).

After collect, suggestion drain and desk item sync, `runSignals` calls
`runSignalsPass` (`desk-signals.js`). It delivers pending repair marks first,
then admits today's eligible critical pass ahead of a due weekly pass; the
weekly start is due after Monday 06:00 UTC and once per ISO week. The two
cadences are independent. With STOP, UPDATE or an offline hold it starts
none; no chores run under `--once`. A shared claim excludes terminal and
runner passes. Starts, failed-account catch-up, per-key critical quiet,
quota retry and repair attempts are durable in `runner/signals.json`.
Admission uses the `decision` list and the desk ceiling; every ended pass
writes a `signals` run row. Repair delivery calls the existing repair
entrance directly after the pass and on subsequent chores, capped at three
attempts per mark, under the same ceiling. See [Signals pass](mc-martin.md#signals-pass)
for the schedule, account, authority and outcomes.

Immediately after `runSignals`, `runRadar` calls `runRadarPass` (`radar.js`),
the third kind of signals pass. It shares `signals.claim`, `signals.json`
(`radar`), the desk ceiling and `kind: 'signals'` run logging (`mc-radar.md`).
It runs once per ISO week (from Monday 06:00 UTC, sharing the week's admission
with manual `mc radar run`), fetches providers weekly and law monthly (with
weekly collection of law/notice lists), runs one `claude:sonnet:medium` session
with a sixty-minute ceiling, and hands up to five reports to `mc legal`. A
non-model-scoped quota ending triggers `quotaPause`.

**Legal cases in lanes** (`legalWork` and `legalStep` in `legal-runner.js`,
`legalPass` in `run.js`). On `memoro`, lanes also run `legal:<case>` steps:
publishing stored approvals (`publicationDue`, no model and ignoring the desk
ceiling) and preparing or counter-reading outside-rule cases in `need` or
`written` (`ruleWorkDue`, checked against `deskBudget`, with a 5-minute retry
backoff on failure; see [mc-legal.md](mc-legal.md#outside-rules--pages-cases-and-the-runner)).

A chores round also reads memoro's public source health report, at most every
five minutes, when the runner serves memoro and Codex has room on the plan
([mc-open-sources.md](mc-open-sources.md#the-health-report)).

After signals, each chores round reconciles legacy goal-linked lessons
and outstanding area corrections. Pending PRs are observed independently of
learning admission: a PR merged into main records the correction, and a
closed unmerged PR records a failed publication. An unknown observation leaves
it pending. Then `runLearning` starts the shared learning role when five
lessons are actionable or an actionable lesson is seven days old. A first
failed publication on unchanged evidence can wake one scheduled retry even
alone. Insufficient evidence does not wake another turn until it changes.
A scheduled start writes `~/mc/runner/learning.json` and counts for that UTC
day even if the session crashes; no start while the desk ceiling is reached
or no `decision` candidate is usable. The terminal and runner exclude each
other through a process-owned claim and pass the same canon role and evidence
snapshot to a headless session in `~/mc/martin/lessons/`, with a sixty-minute
limit. Each start writes `kind: learning` in `runs.tsv`; scheduled quota
endings pause the runner. Dispositions, publication authority and desk figures
are in [mc-martin.md](mc-martin.md#lessons-and-the-learning-pass).

**Follow-ups** (`followUpRound`, `follow-ups.js`, no model). Each chores round,
right after it has asked GitHub, works out which open desk acts of ready
programmes and open horizons are due
([mc-plan.md](mc-plan.md#when-a-follow-up-is-due)) and opens, updates or closes
their desk items ([mc-martin.md](mc-martin.md#follow-ups)). For a deploy
condition it reads the deploy record
([mc-deploy.md](mc-deploy.md#who-reads-the-record)), asks GitHub for the merge
commit of each memoro pull request waited for (a merged answer is kept) and asks
git which live commit holds it. The items are written under one hold of the
runner lock, on records read again there: an act that changed meanwhile waits for
the next round. The log says `follow-ups: <owner> act <n> is due — at the desk`
or `… left the desk — <why>`. What could not be read is said once for as long as
it lasts and read again next round; a failure of the whole step is one
`follow-ups: not worked out — …` line and never fails the pass. The round runs no
follow-up.

**memoro's production** (`runMove`, `runStanding`). The runner carries the move
of memoro's main to `production` ([mc-deploy.md](mc-deploy.md#production)).
Both stand in the chore pass before the standing full runs, in that order, and
are also asked every 15 seconds between passes (`MOVE_POLL_MS`); neither runs
under `--once`, and neither starts anything under STOP or UPDATE. `runMove`
starts the scheduled move in the first ten minutes of 02 Swedish time,
once a day, and takes the open move's next step. A scheduled time is skipped, not made
up, when the runner is not running, a move is open, a deploy is preparing or
shipping, or the repairs made before have not reached main; a time when
`production` already holds main's content, tested, starts no move. No move takes
main to `production` while a deploy ships. The move's test is held with the
other full runs, so STOP ends it and an UPDATE finishes it. The move's lines are
in `nightly.log` and the runner's log. `runStanding` steps the deploy that stands
on a move ([the standing deploy](mc-deploy.md#a-deploy-that-stands-on-a-move)),
its lines prefixed `deploy: `. Every `SETTLE_EVERY_MS` the runner also settles
the repairs on `production` (`production-return.js`): it stops what an ended move
or deploy left unfinished and takes the landed repairs back to main
(*Goal-less main-red mend*, below).

**The standing full runs** (Martin, 2026-11-13; they follow main since
2026-11-15, with no once-a-day gate): every pass, `runNightly` asks `fullRunDue`
of each eligible repository except memoro, whose whole test is a move's, and
starts `mc test <repo> --full`, without
waiting for it, for each repository whose origin/main moved since its last
measured full run and that has no full run in
flight, as a meter beside the sessions and the merge rounds. One run per
repository at a time across chore passes (the runner keeps the map). It takes no round lock and no lease and measures in its
own checkout, so no merge round waits for it, at 2 test lanes
(`MC_FULL_RUN_LANES`; a move's runs at 8). A `kind: nightly` row goes in `runs.tsv` only for a pass
that started a run. A chore pass with STOP or UPDATE present starts none. STOP
ends the runs in flight before the runner leaves; an UPDATE does not end a run
the runner is measuring — the runner that handed over finishes it like a
session and exits after it, while a run that only waits for another or follows
it is dropped at once; the successor follows or waits for that run through
its claim, and starts its own only once the run has ended — and `--once` runs no chores and so no full run. The detached scheduler that once did this
(`mc test nightly start`, a pid file) is deleted; `mc test nightly status` says
where the full runs now come from. See [`mc-merge.md`](mc-merge.md) § *The full
run nobody asks for*.

**The sweep** is a second meter of the same chore pass (`runSweep`,
`sweepTick` in `nightly-loop.js`), started beside `runNightly` and not instead
of it. For each repository that declares a sweep, memoro excepted (its main is
not repaired; its declaration is the rule check of a move that goes on from an earlier whole test), it reads origin/main's tip and,
when that differs from the last delivered sweep's tip, starts the declared part
of the suite on it without waiting, so a red a landing introduces is handed to
the main-red mend within minutes instead of after the whole run. It takes no
round lock and no lease, measures in its own checkout
(`<work root>/gate/<slug>/sweep`) and claims it in `sweep-claims.json`, which is
runtime state and is not backed up. One sweep runs per repository: a pass that
finds one running, or a live claim on its checkout, starts none, and the
landings that come meanwhile coalesce to the newest tip. It starts none under
STOP or UPDATE and none under `--once`. STOP ends a sweep in flight and it
delivers nothing; an update does not end it — the runner that handed over
finishes it as it finishes a full run, and its successor follows or waits on the
claim and never resets the checkout. A pass that cannot read origin/main says
so in `sweep.log` and tries again at the next; a pass that throws is said
(`sweep: pass failed — …; trying again at the next pass`). What a sweep is, measures,
delivers and attributes is in [`mc-merge.md`](mc-merge.md#the-sweep-after-every-landing).

**The evaluation after a deploy** (`evaluationTick` in `deploy-evaluation.js`)
comes just before the check below: it starts, detached, the evaluation of a
deploy whose check is green, and settles one that is in flight. It is advisory: a
tick that throws is said (`evaluation: the pass failed — …`), and nothing it
finds stops or takes back a deploy. See [`mc-deploy.md`](mc-deploy.md) § *The
check after a deploy*.

**The check after a deploy** is the last step of every chore pass
(`runDeployCheck`, `deployCheckTick` in `deploy-check.js`): it starts, detached,
the check of the oldest deployed row that has no verdict, settles an attempt that
died or passed its deadline, and copies a verdict file into its row. One start per
pass; none under STOP or UPDATE, none while a deploy runs, none while a check is
alive; a tick that throws is said (`deploy check: the pass failed — …`) and asked
again on the next pass. It writes `~/mc/runner/deploy-check.json` and
`~/mc/runner/log/deploy-check/`, and a verdict into `deploys.tsv`. A red is
reacted to by `take-back-run.js`, which the check starts itself when it records the
red. See [`mc-deploy.md`](mc-deploy.md) § *The check after a deploy*.

**The take-back fallback** is the first step of every chore pass
(`runTakeBackFallback`, `takeBackTick` in `take-back-run.js`), before the log
rotates, the helper day and the desk turns: it starts a take-back reaction,
detached, for every red row the red ledger does not show done when none is alive,
and writes `desk: ended` for entries a later deployed row ended. The first pass
only begins the ledger (what was red before it is not a reaction's to make);
none starts under STOP or UPDATE; a tick that throws is said (`take back: …`) and
asked again on the next pass. See [`mc-deploy.md`](mc-deploy.md) § *The take-back*.

Nothing else runs beside it. There was a shell supervisor — it fetched,
fast-forwarded `~/memoro-cli`, ran the runner for one pass and slept — written
on 2026-08-29 because `mc run` had no way of its own to pick up a merge of its
own code. It has one now: **`mc run --update`**, read between two picks, which
fast-forwards that same checkout and hands over to a fresh process. See
*The switch* for what it does and why node's module graph makes it necessary.
The script was deleted on 2026-09-03 with nothing running it — no process, no
tmux server, no reference in `src/`. A supervisor outside the product is a
second thing to start, stop and remember, and mc's own state files know
nothing about it.

## Sessions run behind the whole test

A move's whole test of memoro runs while sessions work, and gets the machine
first (`src/mc/session-priority.js`).

- **Processes.** A runner session, with every process and thread it starts, runs
  at nice 10. The runner itself and what it starts for itself — the merger, the
  moves, deploys — keep their priority. A session that queues a pull request
  starts no merger, which would run at the session's priority: it tells the
  runner, which starts one ([mc-merge.md](mc-merge.md), *A job announces itself*).
- **Containers.** A session's `PATH` holds `<mc home>/shims/docker`, which adds
  `--cpu-shares=56` to `docker run` and `docker create`; a share the caller
  gives later wins. A command that names the shared `memoro-postgres-test`
  container is passed through as it is, and so is `docker compose`.
- **Browsers.** Chromium puts itself in a systemd scope of its own, outside the
  session's priority. Every 10 seconds the runner sets `CPUWeight=11`
  (`systemctl --user set-property --runtime`) on each
  `app-org.chromium.Chromium-<pid>.scope` whose processes all run at nice 10 or
  more, and says `sessions: <name> at a lower CPU weight`. A scope with no CPU
  weight to read is left as it is: its nice already puts it behind the test.

None of this limits a session on a machine with nothing else to do; it decides
who waits when both want the CPU.

## How it is tested

`tests/mc/run.test.js` drives the runner through injected file, git, GitHub,
clock and process boundaries. `tests/mc/goals.test.js` covers phase and stage
eligibility. `tests/mc/run-doc.test.js` compares selected documented defaults,
timing bounds, session-row fields and model flags with the code; the runner's
behaviour tests hold the routing decisions. These tests start no real coding
session.

## The cut of a ready order

Martin, 2026-11-21: a part of an order is a goal, with no rewriting. A
programme whose record is `ready` is cut into goals by the runner itself, with
no session and no model: one goal for each part of `README.md` that no goal
names, one more, last, Documentation, and beside it, where a repository of the
order has the step, one for the translation ([The i18n goal](#the-i18n-goal)).
No plan session is launched, no
model list is routed, no checkout is made and no `runs.tsv` row is written;
the runner says one line in `runner.log`: `programme:<p>: cut — Part 1 is
<p>/<goal>, …, Documentation is <p>/<p>-documentation, in build · ready`,
with `, i18n is <p>/<p>-i18n` after Documentation when it makes that goal.

**When.** `cutOrders` (`run.js`) runs at every pick, before the goals are read,
so a goal the cut makes is a candidate of that same pick. `programmeDue`
(`programme-turn.js`) is model-free. A programme is due when all hold:

- the record is valid and `ready`, and `README.md` exists and has parts;
- a part of `README.md` is named by no goal that counts, live or archived
  (`partsCut`; *A dropped goal*, below), or the programme has no documentation
  goal that counts, live or archived, or it is to have an i18n goal. A programme
  whose every part is named and none of whose goals was cut by code is of the
  old form: its goals write `docs/technical/` themselves, it gets no
  documentation goal and it is not due;
- every parseable goal of the programme, live or archived, names a part of
  `README.md` or is one of the goals the cut adds after the last part
  (documentation, i18n). A goal that names none, one made by hand or one cut from
  another document, means the programme is written by hand: nothing is cut,
  and the programme is silent (*Legacy goals*, below);
- the record states the order the parts give (below);
- no open desk item of kind `programme` has the reference `programme:<p>`;
- when the record names a horizon, that horizon reads `open`.

Otherwise nothing is cut. What the desk must do, a horizon that is missing or
not open and a state file that is unreadable are each said once in
`runner.log` while they last; a programme that simply is not due is silent.

**A dropped goal.** `mc programs state <programme> ready` on a record that is
not `ready` writes the instant it was set ready into the record, `ready_at`
(second precision); a record that already reads `ready` keeps its `ready_at`
(none stays none), and `draft` and `done` keep it too
([mc-plan.md](mc-plan.md#programme-state-and-advisory-reading)). Every goal of the
programme, live or archived and of every stage, counts toward the cut, but
one: a `dropped` goal whose drop (the first entry of the run of `dropped`
entries that ends its LOG.md, minute precision) falls in or before the minute
of `ready_at` no longer counts. One filter (`countedGoals`,
`programme-turn.js`) gives the goals that count to `partsCut`,
`goalsNamingNoPart`, `programmeDue`, `cutParts` and the dependency reading of
`state ready`, the documentation goal included. So a revised order set ready
after its old goals were dropped gets a new goal for each such part, and a
new documentation goal when its old one was dropped, and likewise a new i18n
goal. A goal dropped after the
minute the order was set ready still counts, so dropping a goal of an
unchanged order never starts replacement work by itself: the desk sets the
order `draft` and then `ready` to commission its part. Setting an order that
is already `ready` ready again cuts nothing new: its `ready_at` stays, its
dependencies are written again from its parts and the desk's holds are
released as from draft, and a goal dropped since stays dropped. The verb says
so on a second line (exit 0; `since —` for a record with no `ready_at`):

```
mc: <programme> · state ready
  already ready since <ready_at> — its dependencies are rewritten; a dropped goal stays dropped (set it draft, then ready, to cut its part again)
```

A `done` goal always
counts, a drop whose log does not say when counts, and a record without
`ready_at` (every record set ready before 2026-11-24) counts every goal.

**What a part waits for.** A part waits for the part before it, unless it holds
the line `In parallel with the previous part.` (read leniently on surrounding
whitespace, letter case and the final full stop; a fenced example is no line).
`partsOrder` walks the parts in ascending number and keeps a group: a part
with the line joins the group of the part before it and waits for what that
group waits for, any other part starts a new group and waits for every part of
the group before it, and the first part waits for nothing. The documentation
goal, and the i18n goal beside it, are in the phase after the highest part and
wait for the last group.
Parts 1, 2, 3 (parallel) and 4 give `{"2": [1], "3": [1], "4": [2, 3], "5":
[4]}`. A part also waits for another programme when it holds the line
``Waits for `<programme>`.`` (every goal of that programme) or ``Waits for
`<programme>` part <n>.`` / ``parts <n>, <m> and <k>.`` (the goals cut from
those parts of its order), read as leniently; `partsOrder` gives these as
`outside`, `{"2": ["curated-photos#4", "photos-surface"]}`, each list sorted.
`mc programs state <programme> ready` writes this as the record's
`phases.after` and `phases.outside`, keyed by part number, in the write that
sets the state, and refuses (exit 1, nothing written) a line naming its own
programme, a programme with no directory, or a part its order's README.md does
not have. Nothing else is refused. Where the record does not state what the document now
gives (an order set ready before, or a part or line changed since), the runner
cuts nothing and says `<programme>: its record does not state the order its
parts give — the desk sets it ready again`; setting a ready order ready again
rewrites the dependencies and cuts nothing a drop left behind (*A dropped
goal*), so the notice is safe to follow. An order that was ready before the
cut became code finishes the goals it has in their old form; a part of it that
has no goal is cut once the desk has set it ready again.

**The goal.** `cutParts` makes, for each part with no goal, the goal's
directory with its goal file and its log, through the functions every goal is
written with (`renderGoal`, `appendLog`). The directory is named from the
part's heading: lower-case letters, digits and hyphens, `part-<n>` when the
heading leaves nothing, and a number added (`documentation-2`, `fix-2`;
`goalSlug`) while the name is one a goal has used. A goal's branch
`goal/<goal>` is one per repository, so a name used once has had that branch:
the used names (`usedGoalNames`, `goals.js`) are the live goals of every
programme, the archived goals of every programme (`<programme>/goals/.archive/`)
and the goals, live and archived, of every archived programme
(`~/mc/archive/programs/<programme>/goals/`, found beside the programmes
home), an archived name counting both as it stands and with its archive time
suffix (`-YYYYMMDDTHHMM`) taken off. `mc goal new` refuses the same names
([mc-goals.md](mc-goals.md#the-verbs)). They are read from the programme
directories alone: GitHub is not asked, and the push guard still refuses a
branch made outside mc. Names of goals that exist, and their branches, are
never changed. The goal file is version
2, in `build · ready`, with `part` and `phase` the part's number, the title
the heading's name, the repositories of the README's `Repositories:` line, a
`documents` entry labelled `Part <n>` whose path is the programme's
`README.md`, no criterion and no other text. The log gets the runner's first
entry, `Done: cut from Part <n> of README.md`. The cut is made under the
runner lock, on a second reading of what is due; a lock that cannot be had is
said and tried again at the next pick.

**The last goal.** Where the programme has no documentation goal that counts,
live or archived, the same cut adds one after the parts: directory
`<programme>-documentation` (a number added while the name is taken), title
`Documentation`, the same repositories, `"documentation": true` in place of
`part`, a `documents` entry labelled `The order`, and the phase after the
highest part, so it waits for every part. Its log's first entry is `Done: cut
as the last goal of README.md`. An i18n goal is made after it, in the same
phase ([The i18n goal](#the-i18n-goal)). It is in `build · ready` at once and held by
its phase. A part added to the order later moves a live documentation or i18n goal to
the phase after it. Everything that holds for a goal that is a part holds for
it (`cutFromOrder`, `goal-parts.js`): it starts and goes to review with no
criterion, and its review writes
the one `part` line. A build on a part writes no `docs/technical/` page; this
goal does.

**No Documentation part.** Since the cut adds the documentation goal itself,
an order has no part of its own for it: the pages it writes are named under
Order, as input to that goal. `mc programs state <programme> ready` refuses an
order with a part whose name is `Documentation` alone, or followed by a colon
or a dash (` — `, ` – `, ` - `) and more words (`Part 4 — Documentation`,
`Part 4 — Documentation: the deploy pages`; letter case and a final full stop
read leniently; `isDocumentationPart`, `programme-turn.js`), one line per such
part, and writes nothing (exit 1, record unchanged):
`mc: <programme>: Part <n> is named Documentation — the cut adds the
documentation goal itself; name its pages under Order and remove the part`.
`Documentation` followed by a plain word (`Documentation search`) names a
product feature and is not refused. The refusal applies where `state ready`
reads the parts: not to a repair-owned order, which its own verbs release, nor
to an old-form programme. An order already ready is not changed, and the cut
reads no part names. A part that, rather than the documentation goal, takes on
a `docs/technical/` page is a question of the advisory reading
(`canon/roles/programme-review.md`, question 8), not a refusal. A part named for
the translation is refused in the same way where the order has the i18n step
([The i18n goal](#the-i18n-goal)).

**What a session is given.** A goal that is a part holds no copy of it. Every
session on it (build, repair, review and mend) is given the part as
`README.md` has it when the session starts, heading to the next heading, byte
for byte, followed by the order's sections outside its parts, under the line
`PART <n> — <name>, as README.md has it now` (`partOfOrder`, `partBrief`). A
part changed while its goal is unbuilt is read as changed. A part whose goal
has landed is not built again: the cut makes no second goal for a part a goal
names, whatever the part says now. `mc goal show` prints the same text
([mc-goals.md](mc-goals.md#a-goal-that-is-a-part)). The i18n goal's sessions are
given its own task ([The i18n goal](#the-i18n-goal)). The documentation goal's
sessions are given a fixed text and then `README.md` whole
(`documentationBrief`):

```
DOCUMENTATION — the last goal of programme <programme>

Every part of the order has landed. Read the order below, the LOG.md of every goal of the programme (in <programme directory>/goals/.archive/ and goals/), with its "Read as:" lines, and what landed: the pull requests named in <programme directory>/goals/goal_log.md and their commits on origin/main.

Write docs/technical/ in each repository of the programme so that it describes what now runs: correct each page the programme made untrue and add what it made true where a reader would look for it. Write what runs, not how it was built, and change no page the programme did not touch. Then publish and hand over to review as for any goal. If no page needs a change, say why in the log and end.
```

**Phases.** A goal's phase is its part's number, so the record's
dependencies, written by `mc programs state ready`, hold a goal back until every
goal of each part it waits for is done, dropped or archived (`phaseOpen`). The
phases of a programme that holds a goal cut from its order are never renumbered
(`partProgramme`): archiving the goal of Part 1 leaves Part 2 in phase 2.

**Repair releases.** A released repair order is cut by the same code, from
its released snapshot (the README and binding files the release bound) and
not from `README.md` as it stands. It is due while its record is `ready`, its
release is current and not reconciled, no `programme` desk item is open and
its state file reads; it needs no stated order, and the goals it holds do not
decide it. Under the one runner lock the cut makes a goal for each released
part that has none and the goals after the last part, their `documents` pointing at
the programme's `README.md`, and then changes the record once
(`reconcileRepair`, `repair-reconcile.js`): the release is recorded as
reconciled (`repair.reconciled`: the revision, the reason `cut by code: one
goal per released part`, the digest of each part and each goal with the parts
it names), and `phases.after` is written from the snapshot's parts
(`partsOrder`). No session, no identity and no verb is asked, and `mc goal
new` is refused in a released repair order. A reconciliation that refuses is
a cut that failed, counted as below.

A goal cut from the order holds no text, and its sessions read the snapshot of
the current release, so reconciliation asks less of it than of an authored
goal. The documentation and i18n goals name no part and are accepted. A released part
that changed needs no change to its goal; where that goal is in review or
merge the runner first returns it to build with the entry `its released part
changed — back to build`. A part a later release removed does not refuse: its
unfinished goal is left out of the reconciled goals, so no session and no
delivery is admitted for it, and the desk drops it. An authored goal keeps
every rule: each part's README section, shared delivery clauses and the
released digests of its binding files are compared; a changed contract must
be back in draft or build without carried criterion marks; removed parts
retire their unfinished work; landed goals are kept as evidence. For every
goal an unfinished merge handoff of an earlier release must be back in build
before the release reconciles. A programme whose goals are all authored gets
no goal from the cut and keeps the dependencies its record states. The runner
checks both the programme manifest and the reconciled goal contract before
delivery, and passes the revision to the session. A result from a superseded
session does not advance the goal. Merge recovery and completion require the
current repair handoff as well as the current manifest and goal contract.

**Legacy goals.** A goal whose `documents` names no part of `README.md` is
never rewritten and never cut again: its programme is not due while it is
there, live or archived (`goalsNamingNoPart`). A goal that names a part of
another file counts as naming none. A goal of the old form that names a part
keeps that part: the cut makes goals only for the parts no goal names. A draft
a plan session left before `mc plan` went is the desk's to finish or drop; no session
finishes it. Nothing on disk is deleted or rewritten by reading it.

**Failure.** A cut that throws or cannot be made, such as a README with no
`Repositories:` line or one that names a repository mc does not know, is a
failure with its reason (`the cut could not be made: <why>`), kept in
`runner/programme-turn/<p>.json`. The first failure is tried again at the next
pick. The second opens a desk item of kind `programme`, reference
`programme:<p>`: the first such item is `prepared`, with a model-free
`prepared.md` of the failures, so a decision session repairs it; a later one
is `for-martin`, sort `mechanical`, `reversible: false`, `due_at: null`, with a
`brief.md` in Swedish. Nothing is cut while an item is open. A failure is
counted again only after the item closed. The item closes by source when
goals name every part of `README.md` (for a repair order: when its release is
reconciled), the record no longer reads valid and ready, or the directory is
gone, and by decision otherwise
([mc-martin.md](mc-martin.md#durable-desk-items)). A state file that cannot be
read cuts nothing and counts nothing; the runner says it once in `runner.log`,
the desk sync reports it and the item stays open.

## The i18n goal

Development writes English. The other app languages are written from it by one
goal for each order, which the cut adds beside the documentation goal
(`src/mc/i18n-step.js`).

**The step.** A repository has it when its `origin/main` holds
`.mc/i18n.json`, with these keys and no other:

```json
{ "schema_version": 1, "status": ["node", "scripts/…", "status"], "guide": "docs/technical/i18n.md" }
```

`status` is run in a checkout of the revision asked about, prints
`{ "pending": <n>, "languages": { "<tag>": { "missing": <n>, "selectable": <bool> } } }`
and exits 0. Additional per-language fields are accepted. Memoro includes
`excludedLegalDocumentKeys`, a sorted array of pending reserved legal-document
app keys (memoro, `docs/technical/i18n.md`); it does not subtract these keys
from either count. `guide` is the technical document a translating session follows.
Without the file there is no step. A file that is not valid is no step either,
and the runner says once `<repo>: .mc/i18n.json on origin/main <why> — it has
no i18n step until that is corrected`.

**When it is made.** Where a repository on the order's `Repositories:` line has
the step, the cut makes `<programme>-i18n` (a number added while the name is
taken): title `i18n`, `"i18n": true` in place of `part`, those repositories
only, a `documents` entry labelled `The order`, the documentation goal's phase,
and the first log entry `Done: cut as the translation of README.md`. An order
that was already cut gets it while a part is uncut or a part's goal unfinished;
one with only its documentation left, or nothing, ends as it is. A programme
whose goals are written by hand gets none. A programme has one: an i18n goal
that counts, live or archived, is the one, and one dropped before the order was
last set ready is made again. A released repair order gets it as any order.

**No i18n part.** The parts of such an order write English only. `mc programs
state <programme> ready`, and `mc programs review`, refuse a part whose name is
`i18n` or `Translation` alone, or followed by a colon or a dash and more words,
where a repository of the order has the step (exit 1, record unchanged):
`mc: <programme>: Part <n> is named <name> — the cut adds the i18n goal itself,
since <repo> has that step; the parts write English only: remove the part`.
Without the step the name is not refused.

**What it is given.** `mc goal show` and every session on the goal have a fixed
task and then `README.md` whole (`i18nBrief`). The session reads the guide and
all the English the order added or changed as one text, and corrects what is
unclear. It then translates to the app languages the register has open or being
worked on ([mc-i18n.md](mc-i18n.md)), English (`en-US`) excepted, as the
register stands when the task is given: in each, everything `status` counts,
also what other changes than the order's left. There is no other list of
languages. A language a successfully read `status` does not name is unavailable
in that repository, left and named in the log. With no commissioned language it
translates to none, but still reads the English. An unread register is not an
empty target list (see verification below).

**The check is of the texts.** Nothing is missing, the placeholders are the
English ones, every plural form the language needs is there and no text is too
long for its place. No screen is opened in any language: in the build and in the
review this check stands in place of trying the app. The four legal
documents are never translated here; they are left out and named. A short legal
text is translated like any other. The session translates itself, with
no paid key and no translation service. Actual changes are published and
independently reviewed by the one `part` line, as for any goal cut from an
order. A checked result with nothing to change takes the following handoff
instead; no dummy commit or move to review is needed.

### Verified completion without changes

Only a runner-cut version 2 i18n goal in `build · ready` can use this route:
its title `i18n`, `i18n: true`, no part, no documentation flag, no criteria,
nonempty repositories and original runner cut log entry identify it (`isTranslationCut`,
`src/mc/i18n-completion.js`). The ordinary review and published-head gates
are unchanged. Neither a zero count by itself nor a session saying it has
nothing to publish finishes the goal.

**Issue and submit.** For a clean goal with nothing to land, the runner
reads the order (released snapshot for a repair order), the landed parts
(including archived goals), and the language register. It requires the
order's parts to be accounted for and finished (done or dropped). It fetches main in each goal
repository and pins the revisions, fast-forwarding the existing clean goal
branches to them (`merge --ff-only`); there is no branch replacement or second
delivery checkout. The brief binds the commissioned targets, order digest,
landed part PR identities and commits, and repository revisions to a ticket.
The runner retains the issued context and evidence in `.i18n-completion.json`
beside `GOAL.json`.

After the English read and passing target text checks, the build's last act
when there is nothing to change is:

```
mc goal log --done "i18n completion submitted" --comment-file <report.json>
```

The JSON report in `$MC_SCRATCH` uses the ticket and template in the issued
brief. `english` gives `evidence` of the whole-order English read, including
what was corrected (or none), and `inputs`, a map from repository to relative
wording and call-site paths. `checks` maps repository to language to a result
with `result` (`checked` or `unavailable`), `evidence` (commands and results),
`inputs` (additional relative check input paths) and `excludedLegalDocumentKeys`
(every excluded pending key, or `[]` for zero pending or unavailable texts).
Name any additional source, catalogue, chapter, glossary and check inputs.
Already retained answers at identical inputs may be omitted. This is a log
submission in build, not a stage command. Only an explicit build submission
answering the current issue with its ticket is accepted.

**Verify.** Before ordinary build-progress accounting, the runner checks that
every goal worktree is clean on its own goal branch, GitHub reports no open
goal PR (both carried PRs and PRs on the branch), and there are no commits
outside successfully fetched main in any goal repository. Existing changes
belong to ordinary publication and review. It reads the register again and
fast-forwards clean branches as above. It reads `.mc/i18n.json` and runs the
declared status through the existing `i18nStatusAt` boundary at each fetched
revision, not at a stale worktree or from an earlier register reading. For each
commissioned target in each repository:

- `missing: 0` with no excluded keys establishes zero pending, even for an
  older producer that does not emit the new field.
- A positive count establishes only excluded-document debt when the array
  accounts for the entire count with distinct nonempty keys. A positive legacy
  count, duplicate keys or incomplete accounting cannot establish this.
- A target absent from a successful status is recorded as unavailable: no
  texts there to check. A failed status read cannot establish unavailability.

The status result and applicable submitted or retained passing evidence must
agree for each language. Status independently rereads translation provenance;
it is not a substitute for the session's text checks. Only the commissioned
targets matter for this completion, not the aggregate count or ongoing work in
other languages.

**Refresh only what changed.** The English read is reusable when the order
digest, landed part identities and commits, and the tracked inputs (landed-part
changed paths in the goal repositories plus the named wording and call-site
paths) are identical. Each language check is reusable independently when its
inputs at the checked revision and fetched main are identical. For memoro,
these include the English and target app and chapter catalogues, English and
target locale files, chapter release markers, i18n declaration, guide,
validator and synchronization inputs, and the additional paths reported by
the session. For an unknown repository the check conservatively depends on
all its tracked files. The retained answers keep their original checked
revisions. Changed inputs, newly commissioned targets or differing status
results reopen only the affected read or checks. The next brief states which
answers need not be repeated.

**Finish or wait.** Before recording success, the runner rechecks the goal,
worktree heads and cleanliness, open PRs, fetched main refs, commissioned
targets and order; a conflicting or unread reading cannot finish it. A
successful verification sets the ordinary goal stage `done` and logs
`Done: Verified i18n completion without changes` with the fetched revisions,
targets, per-repository and per-language result, missing counts (null for
unavailable), excluded keys, English read and text-check evidence. There is
no review session or PR to merge.

An unread mechanical dependency (including the register, GitHub, fetch,
status or retained receipt) leaves the goal in `build · ready` with
`i18n completion waits: <source and reason>`. An unread input to issuing the
brief similarly waits. A submitted report survives a wait and a runner
restart; recovery retries verification before selecting another model, with
the normal lane and worktree ownership, without a model or billing requirement.
The wait does not count as a session. An invalid handoff or unfinished text
work logs `i18n completion reopens: …` and uses ordinary build-progress
accounting once for the submitted session when that ending counts,
measured on the session's heads,
not a subsequent machine fast-forward. Other goals' progress rules do not
change ([mc-goals.md](mc-goals.md#what-a-build-session-does)).

**Subscriptions only.** Every session the runner starts on the goal runs on a
plan. Where the plan cannot take it, the goal waits and `runner.log` says why,
ending `a translation runs on subscriptions only`. The API reserve and its
`first` setting do not apply ([Billing](#billing)).

## Programme archive turn

The runner and manual archive use the same writer. It checks the fence after
the repository step, before releasing the worktrees and immediately before
shelving the programme directory. See
[archiving a programme](mc-plan.md#archiving-a-programme).

For a repair order the current reconciled release also gates archival. The
archive rechecks the release at its fence and checks the revision again when
recording completion after moving the order. An interactive decline with landed
work substitutes its own archive-only revision for delivery authority. Ordinary
dropped-goal cleanup still runs; the archive waits until live directories have
gone. Neither this revision nor the archive authorizes planning, build or merge.

Martin, 2026-11-15: a programme with a record is bounded. Martin, 2026-11-21:
"Program ska arkiveras automatiskt. När alla mål är mergade. Det betyder att
allt är byggt." Once every goal is done or dropped, the runner archives the
programme and sets its record to `done`, with nobody present and **no model
session**: the programme's last goal, Documentation, wrote what the programme
made true into `docs/technical/` (*The cut of a ready order*), and a goal of
the old form wrote it as it landed (the review's `write-back:` line,
[mc-goals.md](mc-goals.md#the-verdict)), so nothing is read again at the end. A horizon it served then waits for
Martin's next programme. Only a programme **with a valid record** is touched: one
without a record, or with an invalid one, is never archived by the
runner, and `mc programs archive <p>` stays that programme's person's act, or interactive
Martin's at the desk ([mc-plan.md](mc-plan.md#archiving-a-programme)).

`archiveDue` (`archive-turn.js`) is model-free and reads at every pick. A programme
is due when all hold:

- the record is valid and `ready`, and names no open desk act
  ([mc-plan.md](mc-plan.md#desk-acts)), whether it is due, stopped or to be looked
  at again later: one that does is left in place, its
  reason (`open desk act <n>: <text>`) said once as the turn's notice and
  counted as no failure. The archive checks it again before it starts and at
  its fence before the directory moves;
- `goals/` holds no live goal (dot-entries and `goal_log.md` are archive metadata), and `goals/.archive/` holds at
  least one done goal: a programme whose goals were all dropped made nothing true
  and is never archived here;
- every archived goal's file reads done or dropped;
- no desk item of kind `archive` with the reference `archive:<p>` is open;
- no archive of it runs (the claim `archive:<p>`).

The archive-reader session, its `WRITE-BACK.md` and its read checkouts were
retired on 2026-11-21 (Martin: "Archive-reader är slöseri").

**The archive.** When the programme is due, the runner, with no session and no lane slot:

1. refuses when `~/mc/restricted/<p>/` holds entries: deleting data is a person's
   act. It opens one `for-martin` item at once, sort `reserved`, with a Swedish
   brief naming `mc programs archive <p>`; the programme stays as it was;
2. moves a legacy programme's top-level `proposals/*.md` (none is made any more)
   to an area's `proposals/` — the page-area the record's `area` names (its
   declared `page`, read at origin/main), else `~/mc/areas/memoro-cli/system/proposals/` —
   each with a first line naming the programme, never over a file already there;
3. calls `archiveProgramme` with the runner's own git, gh, docs merge and release
   and a `fence`, the same function `mc programs archive <p>` calls. Receipt
   fetches finish before the pre-release fence. The fence
   re-reads `goals/` and `~/mc/restricted/<p>/` after each docs PR merge, before
   release and before shelving. A live goal or a restricted entry that has
   appeared stops the next local step and leaves the programme directory in
   place. A landed docs PR stays. With a fence, `clearRestricted` is never called;
4. records the destination it returns in the state file at once, then sets the
   record there to `done` (`setRecordState`) and clears the state.

A state that names a destination whose record still reads `ready` (the move
happened and the write did not) is due that write alone on the next pick: no
session, no second archive. A write that throws (a filesystem
error) is a refusal like any other: the destination stays, the failure is
counted, and the second opens the `for-martin` item. While that item is open the
write is not tried, and sync keeps it open although the directory has left the
programmes home, so a write that keeps failing opens no further item; a record
that already reads `done` is only cleared from the state. An archive that fails is a counted
failure: the first retries on the next pick, the second since the last item opens a
`for-martin` item (sort `mechanical`, with a Swedish `brief.md`); a goal that has appeared stops the retry.

**State and mixed versions.** `runner/archive-turn/<p>.json` holds
`{schema: 'mc-archive-turn', version, programme, failures, items, reading,
destination}`; `reading`, written by the retired reading, is read and ignored. A
missing file, and an older version of this schema, read as no failures; a file
that cannot be read starts no archive, counts nothing and is said once in
`runner.log`, the desk sync reports it and the item stays open. A programme an
older runner or `mc programs archive` has already moved is no longer in the
programmes home and is no candidate. The cases are in `tests/mc/run.test.js`
and `tests/mc/archive-turn.test.js`.

## The manager's turns

The runner starts the headless manager ([mc-manager.md](mc-manager.md)) for one
turn, curation, with nobody present. It is one session of the `manager` role,
routed on the `build` list as `large` was, named `manager:curation` in the claim, the current record and
`runs.tsv`; routing, admission, provider refusals, offline holds, STOP and
UPDATE are those of every session. It holds the claim `manager`, so only one
runs at a time, and it comes last in the pick, after the programme planning
turn (`rank 7` in `lane-pick.js`). The session has `MC_HEADLESS=1` and
`MC_ROLE=manager`, and `MC_HORIZON` is unset. Its note in `runs.tsv` ends
`,curated` for a turn that succeeded. `manager-pulse.js` holds the model-free
parts.

There is no horizon turn and no repair turn: the manager creates no programme
(`mc programs create` refuses every headless role), and a horizon with no
programme waits for Martin. A desk item of kind `manager` that the removed
horizon turn opened closes by source at the next sync
([mc-martin.md](mc-martin.md#durable-desk-items)); the state files under
`runner/manager-turn/horizon/` stay on disk as they were and are read only for
that item's label.

**The curation turn is due** at most once in 24 hours from the start of the last
one, and then only when the origin/main of a repository that declares areas has
moved past the commit the last successful curation read; the first turn is due
at once. Inside the 24 hours a tick reads no git. `runner/manager-turn/curation.json`
holds `{ started, bases }`: `started` is written when a turn starts (so a failed
turn waits the 24 hours too) and restored when its provider cut it short
(*Cut-short sessions*), and
`bases` is each repository's origin/main commit at the setup of the last turn
that succeeded. A state file that cannot be read starts no turn; it is said once
and the desk sync reports it.

**Worktrees.** The runner fetches, then makes for each repository that declares
areas a branch `manager/curation-<stamp>` from origin/main in
`runner/work/manager-curation/<stamp>/<repo>`. The prompt names them and lists the
proposals waiting in every area's `~/mc/areas/<repo>/<area>/proposals/`, each with its area, oldest first. The session publishes what it changed with plain `mc publish`, which
opens the pull request and queues it for the merger, where the docs form lands a
pull request whose every file is under `docs/` (never `--no-merge`: nothing
would queue a `manager/curation-*` branch);
its refusals are the manager's guard ([mc-manager.md](mc-manager.md#what-the-manager-may-write)).
After the session a worktree that holds nothing, or whose branch is published
and clean, is removed with its branch; any other is kept and named in
`runner.log`. A turn that ends with nothing to change succeeds. A failed
curation turn is said in `runner.log` and opens no desk item.

## Goal-less main-red mend

Queued `runner/main-mend/<repo>.json` requests share merge-failure mend's
earliest rank, ahead of the desk's round, review and build, within the unchanged
machine-wide lane total. A newly queued request wakes idle lanes at the existing
30-second control poll instead of waiting the ten-minute idle delay. `mainMendWork` groups files by repository and finder
(a repair on `production` by its move or deploy),
preserving a used batch on retries.

memoro's main is not repaired: no test queues a repair of it, and a runner drops
one still queued, saying `memoro: main-red <id> (<file>) dropped — memoro's main
is no longer repaired — the next move finds what is still red`; one already
running or published finishes. What is queued for memoro is one of two things
([merge contract](mc-merge.md#repairs-on-production)):

- **A repair on `production`**, of a red a move or a deploy found there. One
  session at a time has them all, with the role `production-repair`: it starts at the
  first, takes the later ones while it runs and lands them itself. Its worktree is
  `runner/work/mend-production-memoro-<digest>/memoro` on
  `mend/production-memoro-<digest>`, from `origin/production`. A red has two
  attempts; the second failure drops it, naming the last session's log, and the move
  ends untested. A session that ends well with nothing changed, on a head of
  `production` that holds a repair the red was measured without, is not a failure
  (`repairedBefore`): the entry reads landed at that head, and the move runs the red
  again there, which decides. A `check:` member is excepted, since no run measures it
  again. One still unfinished when its move or deploy ends is stopped.
- **The mend of the way back.** The landed repairs go back to main through a
  branch cut at `production`'s head (`mend/back-<head>`) and one pull request,
  merged with a merge commit. When that does not land, the mend session works on
  that branch from its `origin` head, merges main into it and never rewrites
  `production`'s commits. After three failed attempts it waits on Martin, and
  `mc repo mend … drop` refuses it. It has landed only once `production`'s head is
  in main's history.

For another repository, a repair of main is as follows. Before launch fetch origin and use the
same branch-worktree helper as goals to make
`runner/work/mend-main-<repo>-<digest>/<repo>` on
`mend/main-<repo>-<digest>` from origin/main. Keep that branch and tree on retry.
`runMainMend` runs `mend-session` on the mend list, with no class,
normal capacity/billing, disk and memory admission, current-lane ownership,
scratch and session logs. Goal/programme identity is unset. The main-red prompt
carries the files, errors, base and finder, each red test's place and stack, the
retained record of the measuring run, and earlier finished repairs of the same
file; no goal files or proposal are written. The entry also holds the red's
explanation, and the sweep's `first_red` once it has been found
([the cause of a red](mc-merge.md#the-cause-of-a-red)); the session's input is
the same either way.
If an assembled mend argument exceeds 120 KiB, the runner writes the full
task and evidence to the session's scratch directory and starts the session
with instructions to read that file. A provider launch error is logged as a
failed session start and the runner continues serving its lanes.

The [merge contract](mc-merge.md) defines request deduplication, acceptance,
publication and the two attempts (a third waits on Martin), without a goal.
The runner records sessions ending without publication and recovers a dead
runner's running request; a session cut short by its provider before it
produced anything goes back to the queue with no attempt spent (*Cut-short
sessions*). Its settlement pass restores missing published queue
handoffs, recognizes merged/closed PRs and retries safe finished (landed or dropped) worktree cleanup.
Martin requests show on the page, in `mc repo status` and `mc martin get`.
A person, `martin` or `decision` answers one with `mc repo mend <repo> <id>
requeue|drop --reason "<text>"` ([merge contract](mc-merge.md)): a requeued entry
(failures 0, same branch and worktree) is offered again and its mend prompt
carries the reason; a dropped one is finished and a new red for its file queues
afresh. The settlement pass and `runMainMend`'s finally remove a finished
entry's worktree through the one function in `src/mc/main-repair.js`, `removeFinishedWorktrees`,
keeping a tree an unfinished entry, a `current-*.json` or a live claim still
names.
## Deploy mend

A technical deploy stop ([`mc-deploy.md`](mc-deploy.md), *A stop that is repaired*) queues one request in
`runner/deploy-mend.json`, offered at the main-red mend's rank by `deployMendWork` (an idle lane notices it on the control
poll through `deployMendTicket`). `runDeployMend` is `runMainMend`'s machinery for both repositories: worktrees of memoro-cli
and memoro on `mend/deploy-<digest>` from each `origin/main`, the session in memoro-cli's, `MC_ROLE=mend-session`,
`MC_DEPLOY_MEND=<id>`, on the mend list. Two attempts; a dead runner's `running` request is a failed attempt, and a session
cut short by its provider with no PR and its row still `running` is none (*Cut-short sessions*). `settleDeployMends`
(every `SETTLE_EVERY_MS`, with `settleMainMends`) restores a published handoff, reads each landed pull request's merge commit,
marks the request repaired, and runs the **one retry** in the runner's own process through `run` of `commands/deploy.js`
(holder `runner for …`, `retry: true`, no `MC_HEADLESS`), only when the runner's code (`runner.json` `commit`) holds the
landed memoro-cli merge commits and memoro's origin/main the landed memoro ones. A repair in memoro also waits while a typed
deploy stands, and while the move in progress does not hold it. The retry's stop is reported by `onStop`, never queued. A
retry that [stands on a move](mc-deploy.md#a-deploy-that-stands-on-a-move) is settled by how the standing deploy ends.
The retry is marked `retried` when it starts and is never made twice: its technical stop is `retryFailed`, the request on
Martin. A request whose retry owner is
gone is settled from `deploys.tsv` first: deployed ends it, still running waits, anything else is `retryFailed`, never started
again. Finished requests' worktrees are removed
unless git refuses (files that are not mc's stay, and the line says so).

## Decision lane

Prepared desk items share the
machine-wide lane total, behind mend and ahead of other delivery sessions.
`decisionWork`, `decisionPass` and `runDecision` use the same slot, disk,
capacity, billing, worktree, watch/check-in and log machinery as main-red mend.
Two items of the same goal cannot run together; goal delivery also honours the
decision claim. The claim (`.decision.json` in the goal's directory) is `{ pid,
item, since }` when it is taken and gains `session_pid`, the decision session's
own pid, at spawn; the interactive desk's goal writes wait for it, and its
`mc goal hold` stops that session ([mc-goals.md](mc-goals.md), `hold`).
`runDecision` reads the goal's hold again before it spawns, and a goal held
meanwhile starts no session (`<item>: <p>/<g> was held meanwhile — no decision
session is started`); and after the session ends, when an unfinished ending
on a goal held while it ran counts no decision failure and sets no status
(`… was held while the decision session ran — no failure is counted`). A decision current file carries the item id as `name` and the
goal reference separately, so handovers exclude the goal, not just that item.
The role runs headless with goal identity only for a goal item. Each launch
adds a `decision` row named by item id. The same launch is exposed to the person
as `mc decision [<id>]`; nesting it inside a session is refused.

The shared daily desk ceiling is rechecked before launch; unset means no
ceiling. One unfinished ending retries once; a second in the item's current
state makes a non-reversible mechanical brief that waits on Martin instead
of looping. A decision session cut short by its provider (*Cut-short
sessions*: quota, offline, login, server, credits, key, or the host
refusing it) that settled no item and changed nothing of the goal does not
count. A
for-martin brief is never lane work, and no clock carries one out. See [mc-martin.md](mc-martin.md#unattended-decision-pass)
for item state, failure evidence, authority and the fixed Swedish brief shape.
