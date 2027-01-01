# `mc admin` — personal administration and scoped automation

Memoro is administered from the terminal, not the web. `mc admin`
(`src/mc/commands/admin.js`) presents the server's fixed projections and
invokes its named acts, with no administration rights of its own. The
server's [operator contract](https://github.com/martinforsberg81/memoro/blob/main/docs/technical/admin-operator-access.md)
is the authority for scope, admission and receipts. The app's `admin` role
grants restricted product features only. `mc me` remains the separate
own-account door.

## Sign in and set up the authenticator

```sh
mc admin setup-value
mc admin setup-phone
mc admin login [--code <code>]
mc admin logout
```

Setup commands are person-only and require a terminal. The first prints a
fresh value for the owner to set as `MC_ADMIN_SETUP_VALUE` at Cloudflare
using their own login, not from an agent or mc-server's hosting login.
`setup-phone` obtains the approved device bearer if needed, asks for the
Cloudflare value, shows the key for a six-digit time-based authenticator,
then checks a code. The setup value is single-use; replacement requires a
new value, ends all prior administration sign-ins and sends an operator
email. If that mail fails, the new authenticator may already be enrolled:
check the mailbox and recover the notice with the same setup value,
not a new enrollment.

First sign-in (or a revoked device) uses the existing terminal-bound
pasted-code browser tool sign-in under the tool name `mc-admin`.
Only configured active operator accounts are admitted. The bearer is kept
as `MEMORO_ADMIN_DEVICE_TOKEN` in the keychain, never printed or passed in
argv. The CLI then asks for the authenticator code (or uses `--code`);
the server opens four hours. Logout ends that session but leaves device
approval revocable in product account settings. Codes are single-use across
devices and operations; five wrong or used ones lock access for fifteen
minutes. Times printed are UTC. The CLI refuses personal reads and acts in
`MC_HEADLESS=1`; only explicitly scoped totals reads may run unattended.
Help is offline.

All personal requests go to `https://meetmemoro.app/api/admin/operator/`,
with redirect rejection and a 30-second timeout for POSTs. The server,
not the terminal, enforces expiry, account selection and action parameters.

## Figures and faults

```sh
mc admin [overview|users|finance|operations|security] [--json] [--totals-key]
```

Default is overview: needs attention first, followed by user counts
(active yesterday UTC and in the trailing seven days), gross income
yesterday and trailing seven days in source currencies, and security
conclusion. A nightly fault points at its rerun preview. Other findings
point at the corresponding area. Detail areas show:

- **users:** sign-ups over 24 hours, seven and thirty days, account status
  and role totals, fixed managed profiles and disjoint usage groups
  (regular, test, review, admin, other managed). The daily signed-in usage
  and AI question rollups retain actual dates and coverage, not session
  recency as daily activity. Incomplete weekly counts are unknown.
- **finance:** gross income per currency and channel; vendor and AI costs
  with actual/partial/estimated labels, periods and coverage; daily/monthly
  and provider/service/operation costs, aggregate consumer buckets,
  reconciliation, verification, estimated service credit margins and
  metering summary of the latest 50 assistant debits for
  `ai.assistant.small` in seven days. Overlapping vendor and AI amounts are not added;
  estimated credit margin is not cash profit. No payment or debit references
  or individual consumer identifiers.
- **operations:** coded nightly/incident and watched operation status,
  error counts, health/infrastructure, processing/sandbox/mail signals,
  graph faults, runtime aggregates and engineering attention. Healthy
  graph signals are quiet. Queue health means binding availability.
  Analysis text and stored operation summary text are excluded.
- **security:** aggregate security audit-event counts, rate limits, probes,
  authentication events and privacy posture.

Each GET returns a fixed server envelope of area, as-of time, sources
(with status, data and missing fields), attention and partial flag.
`src/mc/admin-totals.js` validates the envelope, admits the area's known
source names and formats the result; JSON is that same envelope, not the
old four-source dashboard schema. Each source can be unavailable or
partial independently, never substituted with zero. A completed quiet
source is not a failure. The client uses a 20-second timeout, 1 MiB
response limit, no-store and redirect refusal. Exit 0 means accepted
non-partial sources, not necessarily healthy; exit 1 means partial,
unavailable or failed request, exit 2 usage or authorization refusal.

By default the personal device bearer and active sign-in are used.
`--totals-key` delegates only the named area and optional JSON flag to
`scripts/admin-totals.js` through the existing keys-child boundary. It reads
`ADMIN_TOTALS_KEY` and returns the same projection, never account data.
The three automation keys are not interchangeable. The legacy count and
deploy helper clients use the appropriate scope and environment, not this
personal sign-in.

## Help a customer

```sh
mc admin user --case 214 --code <code>
mc admin user --account usr_7f3a0123 --reason "case 214" --code <code>
mc admin credits deposit 500 --case 214
mc admin approve <approval> --code <new-code>
mc admin approve <approval>
```

The account opening lasts at most ten minutes, within the four-hour
session. It accepts a support case accessible to the operator, with one
sender and one confirmed matching account, or an explicit account and
reason. A case beside a number supplies the reason only. The address never
reaches this CLI; a case-selected answer always warns that the sender
address is not proof of who wrote. The grant remains bound to the selected
number even if the case changes. Read it again without a code while the
grant is live. There is no account list or content read.

The display is the account number, status, created and last-active dates,
credits, monthly purchase credits, deposit history summaries and item
counts by done/waiting/failed. A deposit preview prints before/after,
grant cutoff and approval cutoff (at most ten minutes, no later than grant
or session). Nothing is deposited before the fresh approval code.
A changed balance snapshot refuses the write and supplies a fresh preview;
repeating the same claimed approval reads its receipt, not another deposit.

## Acts

```sh
mc admin nightly rerun <task> [--apply --reason "<why>"]
mc admin errors status <fingerprint> <new|acknowledged|resolved> [--apply --reason "<why>"]
mc admin errors analyse [--apply --reason "<why>"]
mc admin act <name> [--parameters <json> | --parameters-file <file>] [--apply --reason "<why>"]
mc admin sensitive <name> [--account <account>] [--parameters <json>] --reason "<why>"
mc admin jobs run <registered-job> [--parameters <json>] --reason "<why>"
mc admin errors purge --older-than <days>d --reason "<why>"
mc admin approve <approval> [--code <code>]
```

Ordinary acts default to dry run and apply requires a reason. The named
operations are error status/analysis, nightly rerun, cost reconciliation,
backfill and verification, managed test reset, asset/voice review/reset,
avatar voice and motion review and Telnyx voice listing/configuration.
`mc admin --help` names their operation keys. Sensitive acts preview exact
parameters, then require a fresh code on the approval id: invoice recovery,
number assignment/release, Memoro address provisioning, surface flag,
pseudonymous top-consumer reveal, Stripe diagnosis, registered writing jobs
and resolved-error purge. The account-specific ones require the account
already opened. Address-targeted maintenance preview shows only the
supplied scope before approval; the server seals the input until claim.
A timed-out apply is not a refusal. Review its same approval/status; known
outcomes are reported as done, not done, partly done or not known.

`account.open` opens an account that was closed, after a person has reviewed
it. It needs the account opened by its number, since the sender of a case is not
proved to be its owner. It starts no subscription. What a closed account is
stands in memoro's `docs/technical/age-signal.md`.

```sh
mc admin user --account usr_7f3a0123 --reason "case 214" --code <code>
mc admin sensitive account.open --account usr_7f3a0123 --reason "case 214, reviewed"
mc admin approve <approval> --code <new-code>
```

Deletion and breach notice follow the same preview/approval pattern:

```sh
mc admin account delete --account usr_91c40123 --reason "case 231" --owner-request-verified
mc admin breach-notice --to <account-numbers.txt> --text <notice.json> --reason "<why>"
mc admin log <approval> [--code <code>]
mc admin breach-notice --continue <approval> --reason "<why>"
```

Before deletion, establish the owner's request independently of the case,
open the account explicitly by number, and attest verification. The preview
explains irreversibility and existing retention. A resume of the same
approval follows the existing deletion record; running is not done. Reading
or resuming after new sign-in needs a fresh code on the same operator/device.
Breach recipients are unique account numbers, not addresses. The JSON
contains `description`, `dataInvolved`, `actionsTaken` and optional
`userActions`; preview is the English template, deliveries use recipient
locale. The receipt reports per-recipient failures and unknowns; known
failed deliveries may retry with a new preview and code. Unknown deliveries
are never resent automatically. Other recipients continue.

## Scoped keys and development

```sh
mc admin keys
mc admin keys stop <totals|suggestions|tests> --reason "<why>"
mc admin keys replace <totals|suggestions|tests> --reason "<why>"
mc admin workbench --reason "<why>"
```

Keys list scope, status and last recorded use; totals excludes closed-app
still-running checks which must not write. The shared keys source holds
`ADMIN_TOTALS_KEY`, `ADMIN_SUGGESTIONS_KEY`, `ADMIN_TEST_KEY`.
Replacement requires a fresh 32-byte hex value already placed there;
the CLI previews and sends only its SHA-256. Stop/replace require code
approval; only then does the live hash or revoked state change with an
atomic receipt. There is no shared production admin token. Staging key
names have the `STAGING_` prefix; missing initial values derive from the
staging site-login encryption secret, never production. Local development
has its own keys.

Workbench exports only global catalogue and review data, without reviewer
identity, as versioned JSON. Memoro's `scripts/admin/fetch-workbench.mjs`
imports into a specified local dev server using its local key. Production
candidate jobs/files are founder-owned and remain on
`mc me avatar.catalogue-quality` and own file access; renders and synthetic
previews are local. Global review changes are ordinary named operator acts.

Company bookkeeping connector and posting policy acts instead use
`mc me act accounting.connector`, `accounting.policy`,
`accounting.automatic-booking` and `accounting.policy-apply`. The server
requires configured operator account and book membership/role as well as
owner diagnostics sign-in. These operate on the existing product book,
not an administration-owned copy.

## Legacy `mc-admin` snapshot

The hyphenated executable remains a separate read-only compatibility client.

`mc-admin` prints one production admin snapshot and exits; rerun it to
refresh. `--json` emits the same safe projection in schema version 2. `--help`
is offline. The command refuses live collection in `MC_HEADLESS=1`.

The only reads are GETs under `https://meetmemoro.app/admin/`:
`health`, `operations/status`, `usage-summary` and `costs/summary`, concurrently, with a
10-second timeout, no-store cache headers, redirect rejection and a 1 MiB
response limit per source. There are no retries, configurable destinations,
request bodies, domain writes, polls or local cache. The server records key use. Exit 0 means all four sources
were accepted and no lagging daily rollup was reported, not that the system
is healthy. Exit 1 means invalid arguments, missing credentials, headless
refusal, runner failure, an unavailable source, partial usage or a daily
usage rollup behind yesterday UTC.

The parent delegates only `scripts/admin-dashboard.js` and an optional
validated `--json` argument to the existing `runScriptWithKeys` boundary.
Only that trusted child reads `ADMIN_TOTALS_KEY` from its inherited environment;
the parent never reads dotenv or receives a token value. The child admits
explicit aggregate fields and fixed failure codes; raw responses, errors,
headers, identities and arbitrary nested metadata are excluded. Rerunning is
the refresh mechanism. Operation counts admit only tasksTotal, tasksCompleted,
tasksFailed, tasksRunning, jobs, requests, completedRequests and failedRequests;
new aggregate fields require explicit admission. Service vectorCount is shown
in both output modes, including zero.

The page shows server-owned operation conclusions, source availability and
age, incident group/occurrence aggregates and service statuses. Fetch time and
source ages use the clock after all responses have been collected, so time
spent waiting for responses does not mark fresh source timestamps as future.
Queue health means binding availability only, not delivery health or backlog.
Content, identity, security and account-specific support remain outside the legacy snapshot; it has no web detail links. For those operator reports and acts use `mc admin`.

### Selected usage and cost data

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
`mc admin` reads bounded metadata and counts across accounts and never account content. The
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
