# `mc-admin` — read-only operations, usage and costs

`mc-admin` prints one production admin snapshot and exits; rerun it to
refresh. `--json` emits the same safe projection in schema version 2. `--help`
is offline. The command refuses live collection in `MC_HEADLESS=1`.

The only reads are GETs under `https://meetmemoro.app/admin/`:
`health`, `operations/status`, `usage-summary` and `costs/summary`, concurrently, with a
10-second timeout, no-store cache headers, redirect rejection and a 1 MiB
response limit per source. There are no retries, configurable destinations,
request bodies, writes, polls or local cache. Exit 0 means all four sources
were accepted and no lagging daily rollup was reported, not that the system
is healthy. Exit 1 means invalid arguments, missing credentials, headless
refusal, runner failure, an unavailable source, partial usage or a daily
usage rollup behind yesterday UTC.

The parent delegates only `scripts/admin-dashboard.js` and an optional
validated `--json` argument to the existing `runScriptWithKeys` boundary.
Only that trusted child reads `ADMIN_TOKEN` from its inherited environment;
the parent never reads dotenv or receives a token value. The child admits
explicit aggregate fields and fixed failure codes; raw responses, errors,
headers, identities and arbitrary nested metadata are excluded. Rerunning is
the refresh mechanism. Operation counts admit only tasksTotal, tasksCompleted,
tasksFailed, tasksRunning, jobs, requests, completedRequests and failedRequests;
new aggregate fields require explicit admission. Service vectorCount is shown
in both output modes, including zero.

The page shows server-owned operation conclusions, source availability and
age, incident group/occurrence aggregates and service statuses. Fetch time and
source ages use the clock after both responses have been collected, so time
spent waiting for responses does not mark fresh source timestamps as future.
Queue health means binding availability only, not delivery health or backlog.
Content, identity, security and account-specific support remain outside this page. The web
links are fallback detail pages. Current production schema/token admission
and terminal appearance remain unverified; fixtures do not establish
production readiness.

## Selected usage and cost data

Usage has five disjoint groups: regular, managed test, managed review, admin
and other managed accounts (sandbox/service).
Admin takes precedence when it is also a managed account; inactive controls do
not exclude an ordinary account. Text shows the exact sum of the validated group
totals, which exclude deleted accounts.

The usage section leads with distinct accounts with signed-in app requests,
distinct accounts that asked the assistant (a separate population), and the
number of assistant questions. It shows the latest nightly UTC date and
distinct populations for the seven inclusive UTC dates ending there, then
the current account total and five group rows. Rollup groups can be revised
for seven days. A complete zero is numeric; an incomplete week says
collecting (since the day after the coverage marker, if known). A missing
rollup date waits for the first nightly rollup and displays only account
totals, not activity counts. Waiting and collecting by themselves are not
errors. A dated rollup older than yesterday UTC keeps its actual dates and
`usage available`, but gets a freshness notice under ATTENTION and exit 1.

The optional daily projection must match the server's allowlist at every
object level. It validates dates, seven-day span, coverage and null states,
safe nonnegative integer counts, group membership and headline sums. For
each population a complete weekly group count must be at least the daily
count and at most the current group total. After deletion or a group change
a historical count can fail this check; the CLI falls back rather than
clipping it. No account ids, names, addresses, arbitrary extension fields
or raw error details reach either output mode.

An older server that omits the extension keeps `usage available` and shows
“Daily usage is unavailable on this server.” followed by the account total
and legacy session-recency report. An explicit daily error or invalid
extension keeps that same legacy report, shows `usage partial` and a fixed
ATTENTION line, and exits 1. Session recency counts distinct active accounts
with an active auth session last seen in yesterday's UTC calendar day or
the trailing 168 hours, not product events or daily active user history.
A return visit or sign-out can change earlier counts. The fallback displays
the server's exact inclusive starts and exclusive ends.

Costs select recorded external-vendor USD this month, AI metered month-to-date
and today's estimated AI USD, retaining server actual/partial/estimate labels.
No vendor import rows means unknown cost, never a zero bill. Through-date and
represented-day count show import coverage; even imported amounts may be
incomplete. AI metering overlaps vendor imports and is never added to them.
No income, margin, projections, plan management, per-user consumer detail or
currency conversions are imported. Missing or malformed sources remain
independently unavailable, with accepted sources still shown and exit 1.

JSON remains schema 2. `sources.usage.data` retains the legacy groups and exact
UTC windows whenever the legacy read is accepted, and adds `dailyUsage`,
null for an omitted or rejected extension. Older clients can ignore the
additive server fields. Fetch-time/age semantics, costs and existing
operation/service fields are retained. A server without the GET-only report
routes still reports those sources unavailable rather than omitting them.

## `mc me` — the owner's diagnostics

`mc me` reads and repairs the account it is signed in as, on production, and
no other. It is the client of memoro's owner diagnostics door
([memoro `docs/technical/owner-diagnostics.md`](https://github.com/martinforsberg81/memoro/blob/main/docs/technical/owner-diagnostics.md));
`mc-admin` reads metadata and counts across accounts and never content. The
verb is `src/mc/commands/me.js`.

```
mc me login | logout | whoami | list
mc me help <kind>
mc me <kind> [--<param> <value>]… [--json]            GET  /api/me/diagnostics/reads/<kind>
mc me logs [--since <iso>] [--until <iso>] [--needle <text>] [--limit <n>] [--json]
mc me debug on [--ttl <s>] | off | status [--json]     PUT/GET /api/me/debug
mc me act <action> [--<param> <value>]… [--apply --reason "<why>"] [--json]
                                                       POST /api/me/diagnostics/actions/<action>
```

**Sign-in.** `mc me login` first asks the catalogue without a token: a 401
means production has the door, and a 404 means it does not yet, so no token
is asked for. It then prints the address of a page on `https://meetmemoro.app`.
The owner opens it in any browser, signs in to the app as usual, and pastes the
code the page shows. The code works once, within ten minutes, and only in the
terminal that printed the address; mc holds the other half of it
(`src/mc/tool-sign-in.js`) and never prints it. Three wrong pastes end the
sign-in. It needs a terminal. Any account but the admin account is shown no such
page. The token is stored in the keychain as `MEMORO_DIAGNOSTICS_TOKEN`, sent
only to `https://meetmemoro.app`, never printed and never in argv.
`mc me logout` forgets it here; unused, it ends on production within 30 days.

The sign-in is the server's for every mc command that needs one: another
command calls `signInTool` with its own tool name and keychain account, and
memoro lists the tool (memoro `docs/technical/security.md`).

**Production only.** Every request goes to `https://meetmemoro.app` with
redirects refused and a 20-second timeout, or 120 seconds for
`mc me act … --apply`, whose work runs while mc waits; no environment or
worktree setting changes the destination.

**No account.** Before any request, mc refuses a flag that names an account
(`--userId`, `--user_id`, `--uid`, `--user`, `--targetUserId`, `--email`,
`--account`, `--accountId`, `--founderAccountId`, `--ownerUserId`), the same
names the door refuses. The account is always the one the token was issued
to; `mc me whoami` says which.

**Reads and actions.** `mc me list` prints the catalogue production serves:
each read, each action (with its scope when it is not `account`), and whether
the log reader is configured. `mc me help <kind>` names a kind's parameters,
bounds and defaults, and whether it needs debug on. Any `--<name> <value>`
that is not one of the verb's own flags is passed as the kind's parameter. An
action is a dry run unless it has `--apply --reason "<why>"`: the dry run
prints its plan and counts, says on stderr that nothing changed, and exits 0.
`--reason` without `--apply`, and `--apply` without a reason, are refused
before the request.

**Logs and debug.** `mc me logs` prints the account's own log lines, at most
seven days back. `mc me debug on` switches the account's debug capture on
(default 3600 s, `--ttl` in whole seconds); `off` and `status` do what they
say.

**Refusals.** Each refusal is one line on stderr, `mc: …`, exit 2:

| Production answers | mc says |
|---|---|
| 404 without a known error | production does not have diagnostics yet |
| 404 `unknown_read` / `unknown_action` | no read named `<kind>` — `mc me list` |
| 401 `diagnostics_token_required`, or no token stored | not signed in — `mc me login` |
| 401 otherwise | the token is no longer accepted — `mc me login` |
| 403 `not_a_diagnostics_token` | not a diagnostics token — `mc me login` |
| 403 `admin_role_required` | diagnostics are for the admin account |
| 400 `account_selector_refused` | `mc me` takes no account — `mc me whoami` |
| `param_not_admitted` / `param_invalid` | the kind does not take that parameter or value — `mc me help <kind>` |
| `debug_required` | debug capture is off — `mc me debug on --ttl 3600` |
| `reason_required` | the action needs `--apply --reason` |
| `window_too_wide` | the log window is at most seven days |
| `log_reader_unconfigured` | production has no log reader configured |
| `owner_required` | the action is for the owner account only |

Production not reachable is exit 1 (`could not reach production`), and any
other answer is exit 1 with its HTTP status and error code. Usage errors are
exit 2.
