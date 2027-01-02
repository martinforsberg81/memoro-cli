# Local gate evidence

## Scope

Main is where work meets; production is what users have. A merge checks four
things: a clean merge onto current main; the change's own tests; no command
gates; and the review's verdict on the judged head. Review judges whether the
change is well written, free of bugs and works as intended.

The change's own tests are every test file it adds or modifies. Memoro also runs
the mandatory core in `config/testing-registry.mjs`, and for a change that can break
a rule for SQL that rule's tests, `changeScopeRules` there (Martin, 2027-01-02): static
checks that take seconds and were red at move after move. Nothing else widens
this set: a test that only imports a changed, renamed or deleted source is not
run before the merge, and neither is any import closure, pin, scan, area blanket
or registry target. The full run has them all (Martin, 2026-12-26: "Vi ska aldrig
göra fulla testsviten innan merge. Görs vid flytt till prod."). Bare `mc gate` and the merge round use the same scope without cost
deferral or command gates.

The full run, which follows main, retains every test, including deferred tests and main-only
ratchets, every CI binding command and all three contract suites, including
`test:browser-contracts`. The wide selection remains available through
`mc gate --whole-selection`; named gates and `mc test <repo> --full` remain
optional tools, never landing requirements. Wide regression protection belongs
to the full run and before a deploy, not to a merge. Main may carry a
red this merge did not look for. In memoro-cli the runner's full run finds it
when `main` has moved and sends it to a main-red mend. memoro's main is not
tested whole or repaired: a move of main to `production` tests it whole there,
its reds are repaired on `production`, and `mc deploy` ships only a tested
version ([mc-deploy.md](mc-deploy.md#production)). `mc test memoro --full`,
typed by a person, measures main and reports
([mc-merge.md](mc-merge.md#memoros-whole-test)).


`mc gate` freezes the base commit and fingerprints the launch worktree before
starting its detached session worker. The worker checks that content before
selection and after all checks. A temporary Git index computes the prospective
commit tree without changing the real index. It starts from a copy of the real
index (its stat cache, with the original's mtime for Git's racy-entry check) when every
entry is ordinary, and from `HEAD` when any is assume-unchanged, skip-worktree
or unmerged; on memoro that is about 5 s rather than 27 s. A second fingerprint includes raw tracked and
non-ignored untracked bytes, executable bits and symlink targets. Ignored
untracked dependencies/output are excluded. Submodule content cannot currently
be fingerprinted: those runs produce no reusable evidence.

Completed attempts are stored as exclusive, immutable JSON files under
`<mc home>/gate-evidence/<gate run id>.json`. They identify the repository name
and common Git directory, gate run, optional session run and goal revision,
frozen base SHA, measured tree/raw fingerprint, measurement version, timestamps,
actual selected files/commands/flags/pattern, configuration (the effective gate
declaration and test-flag hash), execution (the executed timeout, Node version and
each batch's argv), members (files and commands reused from earlier passing
content), selector (the sidecar reference, or why it could not be written), phases
(`phaseLedger`), the caller-loader marker and execution outcome. The batch
proof required for a green receipt is described under `executionComplete` in
[mc-merge.md](mc-merge.md). A repeated write must have identical bytes. The
detached worker, not the waiting command, writes the receipt before publishing
its result and exit marker. The waiting command then clears the matching
worktree exclusion lock.

Only completed checks with known successful exits and unchanged content produce
a green receipt, with one explicit zero-check case: a readable, classified change
scope with no own tests or commands (`why.reason: "change"`, explicit empty
`why.unexplained`). Its affected, unfiltered coverage stores that answer as
`emptyChange`; execution has no tests or commands. It proves complete empty
scope for that fingerprinted tree, never that a test ran. It is reusable only
under the same repository/content/configuration and selection rules; it covers
no later selected member. Named, filtered, wide/full, legacy and unclassified
empty plans remain incomplete. Unknown exits, interruption, failed checks and
content mutations are not green. An explicitly allowed
unavailable command gives the verdict `incomplete` (`ok` false, `complete` false,
printed `INCOMPLETE`, no receipt line; `gate-local.js`, `commands/gate.js`). Its
exit is 0, because the process held, and its stored receipt's outcome is
`incomplete`, never green (`session-gate-evidence.js`). An interrupted worker may leave no receipt; absence is not green.
A command reporting `RUNNING` does not create a receipt on the worker's behalf.

In an optional wide gate, after selection the worker starts its test run and selected
command sequence together. Commands remain serial, in selector order, and each
receives the frozen base when requested. A normal verdict waits for both
sequences to settle; a test or command failure/throw cannot hide the other
half's result, and a thrown half is caught while the collaborating work settles.
An abort starts no later command and propagates the same signal to the active
test and command children. This removes additive command waiting; command
execution evidence is available while tests are still running.

At the repository ceiling the worker returns a red snapshot rather than
waiting beyond its bound. It reports every active phase, retains finished test
and command evidence, lists unfinished files, and identifies running and
pending commands separately. A command phase change does not discard the test
file selection. The partial receipt can supply individual passes to a
[retry](#resuming-on-unchanged-content), but is not green. A green still needs
complete passing coverage, with known successful exits and unchanged content.
The ceiling does not make a selected test set smaller or claim to solve the
study selector's test-selection ceiling.

## Raw and normalized selection

The session route keeps the selector's answer twice. The selector sidecar,
`<mc home>/gate-evidence/<gate run id>.selector.json` (`session-gate-run.js`,
`selectorSidecar`), holds the raw selector stdout and its sha256 beside the
normalized plan: `selected`, `added_tests`, `main_only_excluded`, `reused_files`,
`run_files`, `deferred`, `covered`, `commands` and `classes`. The receipt's
`selector` names the sidecar and the raw hash. A sidecar that cannot be written
records `selector.status` `unavailable` with its reason; it changes neither the
verdict nor the membership. The phase ledger (`phaseLedger`) takes its total from
the enclosing execution interval, never the sum of its overlapping children
(selection, tests, commands, the fingerprints and the sidecar). It names the pairs
that overlapped, and the clocks it did not observe: `caller` and `fixture`.

## Retention

Selector sidecars are attribution and are kept 7 days. Receipts are kept 30 days, and longer while a retained gate-greens.jsonl entry names them. A pruned receipt only costs reuse: resume and candidate reuse treat a missing receipt as no evidence, never as green. Pruning runs at most hourly after a session gate and never affects its verdict.

Ages are file mtimes. The prune (`pruneGateEvidence`, `src/mc/session-gate-evidence.js`) also removes temporary files over a day, content-index markers whose receipt is gone, and content directories left empty. It touches only names the writers produce; `gate-evidence/.pruned` records the last run. A selector sidecar is written by the session route only (`session-gate-run.js`); the candidate route (`repo-gate.js`) keeps `raw_sha256` and `report.intervals` and writes no sidecar.

## Settling a red

A command gate that exits nonzero in the round is not called red at once. Its
round line says `red in the round` and no `command <id>: fail` line is written,
so a green verdict never names it failed. Once both halves have finished, it
runs once more alone, with the same invocation, environment and timeout, and
nothing else of the gate beside it. A pass there is `command gates green alone`
in the SETTLED line and a passed member of the receipt; the receipt is not
green, because its round had a failure. A command still red alone is red after
its second run, and the verdict names it `command <id>: fail`. A command cut by
its timeout, killed by a signal, unavailable at its declared exit, whose shell
threw, or whose gate was aborted is not run again, and stays red as it was. No
command runs at the base. `mc gate --command <id>` runs one command from the
repository's declared command inventory alone, reusing nothing, and a red
there is counted at once. In the two shipped repositories, `--command` asks
`select_full` for that inventory, including full-only counterparts, then runs
only the requested command and no test files. It can repair a full-run command
red even on otherwise unchanged main; it does not execute a full suite.

A session's gate shares the machine with the runner's sessions and the merger,
and a test red on main is red in every branch's gate. A red whose only cause is
failed files, every one of them finished, is therefore settled before it is
called the change's (`src/mc/gate-settle.js`, called from
`session-gate-run.js`): the red files run once more alone, one file at a time
(`lanes: 1`), with the same flags and per-test limit, through the same tracker.
A file that passes there is `green alone`. A file still red that the change
does not touch (`git diff --name-only <base>` and untracked files) runs alone at
the frozen base in a temporary detached worktree under
`<work root>/runner/gate-base/`, with its dependencies attached, removed
afterwards. When every test it failed on the candidate fails there by name, it
is main's. What remains is the change's red. A crash, unknown exit, cut or
unfinished file, an unattributed failure, more than `SETTLE_FILES_MAX` red
files or a test over its limit alone is never settled. The verdict says
`SETTLED` and names both groups; the result and `--json` carry `settled`. A
settled attempt exits 0 but its receipt is not `green` (its round had a
failure), so it grants no reuse beyond its members: files that passed alone
are `passed` members and resume, main's red files stay `failed` and run again.

Session authorization and receipt reuse are distinct. Martin, 2026-11-11:
a completed final change scope with only adjudicated untouched-baseline
failures authorizes review/finish/mend handoff under
[publish-and-merge](../../canon/tasks/publish-and-merge.md); delivery does not
wait for the owning repair. Retain the frozen base and named failed members.
The receipt remains incomplete and its failed members cannot be reused as
passed. The ordinary merger measures and adjudicates against its current base.
This rule does not admit partial execution or a change-caused criterion failure.

## The same tests on another engine

A repository can declare `engines` in `.mc/test.json`: a name and the node flags
that make its test files run on that engine. `mc gate --engine <name>` runs named
files, or bare the change's own tests, with those flags before the repository's
`pr_tests_flags`. The flags are part of the gate configuration, so a pass on one
engine is never reused for another, and a rerun on the same engine resumes
without `--fresh`. It is refused with `--command`, `--whole-selection` and
`--wait`, and for an engine the repository has not declared. A merge round runs
no engine but the default. memoro declares `postgres`.

## Resuming on unchanged content

A retry can reuse passes from a persisted receipt even if a ceiling or
interrupt stopped the earlier run before it launched every file. The source
must match the repository, tree and raw fingerprint, measurement version,
gate configuration and test flags. Filtered requests do not resume; neither
invalid receipts nor receipts stopped at `content-changed` or `evidence` can
supply passes. `--fresh` and `--command <id>` start without reuse.

The receipt's planned execution identity must agree with its requested
timeout flags, and every recorded batch must match that identity: Node version,
timeout and its provenance, forced exit, and the requested flags before the
file paths. Each batch may name only files in the receipt's coverage. A file
is reusable only if the receipt recorded it as run and passed and one of those
batches launched it. A command must have run successfully with exit 0 and
been available; if its invocation receives the base ref, the frozen base must
also match.

The retry runs the selected checks without an eligible pass: failed, unfinished,
never started or newly selected. It names the original run for each reused
member, not an intermediate run that reused it, and reports
`reused N files and M commands from <runs>; running K` and `RESUMED`. The
retry can be green only once the whole selected scope passes, with every
non-reused file accounted for by its own execution. Reuse does not turn a
partial source receipt green.

## Diagnostic runs with caller-supplied loaders

`mc gate` detects code-loading options in inherited `NODE_OPTIONS`:
`--import`, `--require`, `-r`, `--loader` and `--experimental-loader`, with
either a separate value or `=`. The gate's own progress preload (including one
inherited from an outer gate), reporter flags, and options such as
`--max-old-space-size` do not make a run diagnostic. Repository-declared test
flags travel in the test process's arguments, not in `NODE_OPTIONS`.

The notice before the run names the loader options, never their values, and
goes to stderr under `--json`. The run selects checks as usual but reuses
nothing. Its log and result are kept, and its receipt records `loader: true`.
No member of that receipt can be reused, and it never adds a
`gate-greens.jsonl` entry or supplies landing evidence.

A result that would be green instead prints `DIAGNOSTIC` and exits 0. Its
JSON has `ok: false`, `process_ok: true`, `loader: true` and
`verdict: "diagnostic"`; a receipt that would be `green` has outcome
`diagnostic`. Red and incomplete results and receipts retain their verdicts
and outcomes.

## Waiting and recovery

Three mechanisms are distinct:

- **Worktree exclusion:** `src/mc/commands/gate.js` uses a short atomic
  `mc-gate.json.launch` claim to serialize launch, then stores the worker PID
  and log in `<worktree git dir>/mc-gate.json`. A second launch there refuses
  while that worker lives without an exit marker. Other worktrees are not
  excluded by this lock.
- **Detached child lifecycle:** `src/mc/session-gate-run.js` owns selection,
  test/command children, receipt, result and exit marker. It starts at low
  priority without a merger lane; for memoro it waits for a deploy/iOS build
  before execution. Budget expiry returns `RUNNING` (exit 3), leaving this
  worker and the worktree lock intact. The command's budget includes that
  build wait, not a merger-lane queue. `mc gate --wait` observes the same
  request/log; its own budget expiry neither starts nor stops work. SIGINT,
  SIGTERM and the repository ceiling propagate abort to active test/command
  children; an interrupt or ceiling is not a completed green measurement.
- **Merger-lane reservation:** `src/mc/gate-lock.js` uses an atomic
  `gate-running-<repo>.json.claim` plus a status file under mc home, owned by
  a live PID, for repository rounds/builds. `takeGateLock`/`releaseGateLock`
  guard ownership; `repo-gate.js` takes/releases this reservation. The local
  session worker does not. Evidence reserves no lane or extra resources.

After an exit marker or observed worker death, the waiting command removes
only its matching worktree lock. Standard/sqlite test-process concurrency and
heavy-batch exclusivity are resource batching, not merger-lane reservations.

A worker that disappears without its exit marker is a red command, even if its
log printed passing counts or its result file exists. A failure before receipt
persistence leaves no discoverable green evidence. A failure after persistence
but before the result/exit marker or reuse-cache update leaves the completed
receipt intact: a later session can read that run's receipt idempotently through
`readGreenReceipt` or the stricter `findPublicationReceipt`. Neither lookup
reconstructs success from log output. Missing/truncated receipts are not green;
start a fresh measurement with a new run ID rather than overwrite an attempt.
An absent cache entry simply causes the merger to measure again.

## Coverage and bound consumers

Every completed worker result carries the selected coverage shape (`kind`,
`files`, `commands` and `pattern`) and the exact `deferred` file members in its
result JSON, whether or not the attempt can produce a reusable receipt. Bare gates measure the complete change scope without deferral or command
gates. `mc gate --whole-selection` is an optional wide diff measurement,
including command gates. Both retain exact coverage; a timeout, interruption
or incomplete execution is not green. Historical partial receipts remain
partial and never broaden into complete acceptance.

Named runs and name-filtered runs retain exactly that limited scope, even when
the resource selector names additional tests or commands. Only an entire,
unfiltered change or wide selection can populate the existing `gate-greens.jsonl`
cache, after its receipt is durable. The shared measurement contract's current
version (`GATE_MEASUREMENT_VERSION`, 5, `src/mc/gate-greens.js`; see
[mc-merge.md](mc-merge.md)) invalidates older cache entries. Added-test discovery, repository
imports, resource batching and lane reservations remain the existing gate's.

A valid full receipt may serve a smaller selection of the same tree when its
files and command invocations cover that selection and the version, configuration,
flags and execution identity still match.

Receipts alone grant no execution, publication or merge authority.
`findPublicationReceipt` has no caller in `mc publish` or the merger. The caller supplies the frozen local commit and
an independently observed remote SHA; both must be the current local HEAD. Its
tree and current raw worktree content must match the receipt. An equal-tree
commit after an uncommitted measurement is valid, including additions/deletions;
post-gate edits, another repo/gate run/session/goal revision, missing evidence,
and obsolete measurement versions are not. The required final relevant selection
must match the full, unfiltered receipt, including test flags and command
invocation semantics. Focused checks are never broadened into that selection.

Receipts also retain a hash of the effective repository gate declaration and
test flags, covering operator-table changes outside Git. Bound callers of
`runGate` explicitly supply an `evidence` binding (`repository`, gate `run`,
optional `sessionRun` and `goalRevision`). Exact reuse reads the durable receipt
and checks the current declaration, content tree and coverage of the selection. Delta
reuse reads a compatible full receipt for the PR head, then asks the existing
dependency-aware selector about main's movement and derived paths. Newly selected
or newly configured commands/checks are measured; missing receipts, changed
configuration, untraceable ancestry or uncertain selector output cause normal
relevant measurement, never assumed green. The change's own tests still run; merge rounds run no command gates. Legacy cache entries remain readable to v1 callers, not to
opt-in receipt-bound callers.
