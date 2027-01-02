# mc radar — monitoring providers, platforms and law

`mc radar` watches external rules for memoro me without judging or deciding
them: providers' and platforms' terms, sub-processor lists and notices every
week, and law in Sweden, Denmark and the EU once a month until read. Code
fetches each address and compares it line by line with its previous text; one
Sonnet session sorts the differences, searches for what no page announces and
recovers collection gaps; what may concern memoro me is reported to `mc legal`
([mc-legal.md](mc-legal.md)), nearest effective date first and at most five
reports per run.

Once running, `mc radar` takes over the outward half of memoro's quarterly
legal review (`docs/legal/README.md`, `docs/legal/provider-register.md`); the
quarterly review of Memoro's own processing continues.

## Commands

| Verb | What it does |
| --- | --- |
| `mc radar` | Prints `last run` (`providers` and `law` dates or `never`), `running` if a run has not ended, the last ended run's `failed` or `read` / `not read` counts, `new` findings breakdown, and `next run` dates (`statusText`, `src/mc/radar-state.js`). Exits 0. |
| `mc radar run [--providers\|--law]` | Runs a manual pass (`manual: true`) if the week has not been spent and no signals or radar pass holds `signals.claim`. Always reads `providers`, plus `law` when due this month or `--law` is passed (and any newly due law address). Prints `statusText`; exits 0 when the run succeeds, 1 when refused (`mc: radar is already running since HH:MM` or reason) or failed. |
| `mc radar log --since <YYYY-MM-DD>` | Prints every recorded finding from `<since>` onward with date, title, outcome (`does not concern us`, `may concern us — corrected in a later run`, `may concern us — <case>: <outcome>`, or `may concern us — waits for the next run`), source label/url and reason (`logText`). Exits 2 on missing or invalid `--since`. |

Unknown flags or unexpected positional words exit 2 with usage.

## Sources and completeness

`readSources` (`src/mc/radar-sources.js`) reads `docs/legal/sources.json` and
`docs/legal/provider-register.md` from memoro's `origin/main` (or
`MC_LEGAL_REF`), fetching `origin/main` first when reading `origin/main`.

- **Providers:** `registerIds` collects every stable ID in
  `provider-register.md` not marked `removed`, `retired` or `dormant`. Every
  active provider in `sources.json` must cover its register IDs and declare
  `terms`, `sub-processors` and `notices` (an entry with `read: "none"` and
  `why` is skipped rather than fetched).
- **Law:** `countries` are `eu` (EU), `se` (Sweden) and `dk` (Denmark), each
  required to list at least one entry.
- **Entries:** `read: "search"` marks an address for the Sonnet session to
  search rather than HTTP-fetch (`readPage`). `hours` (`from`, `to`, `zone`,
  such as Retsinformation `03:00`–`23:45` `Europe/Copenhagen`) restricts
  fetching to those local hours (`withinHours`).
- **Missing sources:** Any active register ID, provider kind or country without
  an address or `why` is recorded in `list.missing` and marked unread in
  `radar.sources` (`no address in docs/legal/sources.json`).

## Cadence, admission and ceiling

The runner calls `runRadar()` (`src/mc/run.js`) in its chore pass after
`runSignals()`. Both the runner and `mc radar run` call `runRadarPass`
(`src/mc/radar.js`), sharing:

- **One weekly admission:** Neither entrance starts if any entry in `radar.runs`
  already shares the current ISO week (`isoWeek`). The runner only treats radar
  as due from Monday 06:00 UTC onward (`radarDue`). Law is due when
  `radar.law.month` differs from the current `YYYY-MM`, when `radar.law.left >
  0`, or when any law address was not read this month or holds a `gap_since`.
- **Pre-fetch gates:** Before spending the week, `runRadarPass` acquires
  `~/mc/runner/signals.claim`, reconciles any unfinished run from an
  interrupted process (`ok: false, reason: 'interrupted'`), checks the weekly
  admission, checks `deskBudget` ([mc-martin.md](mc-martin.md#daily-unattended-desk-ceiling)),
  verifies every address in `collection` is inside its `hours` (`withinHours`),
  and picks the reader via `readerWalk` (`walk`).
- **Once started, the week is spent:** `run` is appended to `radar.runs` and
  persisted in `~/mc/runner/signals.json` before fetching begins, so a broken or
  interrupted collection or session never starts a second run in the same ISO
  week.
- **Sixty-minute ceiling:** `TIMEOUT_MS` (60 minutes) covers fetching, the Sonnet
  session (`remaining()`) and handover.
- **Reader and billing:** Fixed to `claude` / `sonnet` / `medium` (`READER`) in
  class `decision`, routed through `billingRouteNow` / `gatewayLaunch` (with
  provider API keys scrubbed from the child environment) and logged to
  `runs.tsv` as `kind: 'signals'`, `name: 'signals:radar:<YYYY-MM-DD>'`. On a
  quota ending where `quotaScope !== 'model'`, the runner pauses (`quotaPause`).

## Fetching, comparison and gap recovery

`fetchAll` (`src/mc/radar.js`) fetches up to `AT_ONCE = 6` addresses at a time.

- **Ordinary pages (`readPage`, `src/mc/radar-pages.js`):** 45-second timeout,
  30 MiB cap, minimum 200 characters for non-PDF responses (`no text in the
  page` rejects script-only shells). PDFs are hashed by bytes (`PDF file, sha256
  …`). JSON is pretty-printed; HTML/XML strips markup (`markupText`, including
  CDATA and entities). `stableLine` removes times of day, `… ago` phrases,
  standalone timestamp/label lines and hex/UUID/numeric/hash IDs while keeping
  calendar dates in prose so moved effective dates remain visible. `difference`
  computes a unified diff with three lines of context via Myers' shortest edit
  path (`FAR = 6000` line-edit cap).
- **Retsinformation (`readRetsinformation`):** Queries
  `https://api.retsinformation.dk/v1/Documents?date=<YYYY-MM-DD>` across the
  last `DAYS_LISTED = 10` Danish days (10.5 s pace between list calls, 300 ms
  between `/xml` document fetches, rechecking `withinHours` before each request),
  recording `NewDocument` entries of type `LOV` or `BEK`.
- **Weekly collection vs. monthly sorting:** Law addresses and provider `notices`
  (`listsHistory`) are fetched every weekly run even when monthly law sorting is
  not due. Their newly listed lines are appended to `pages/<id>.seen`
  (`keepListed`) so short-lived list entries are not lost before the monthly
  reading. The first successful fetch of an address stores `pages/<id>.txt`
  without generating a diff.
- **Collection gaps:** Missing a collection interval (a missed attempt, a failed
  fetch, or a gap longer than 7 days—or outside the 10-day window for
  Retsinformation) sets `source.gap_since` and holds `source.collected_at`. A
  subsequent Retsinformation list whose 10-day window still reaches `gap_since`
  (`retsinformationCovers`) clears the gap directly; otherwise `gap_since` is
  sent to Sonnet under `## Collection gaps` to read the authority's archive.
  An address remains unread (`collection gap since <date> not recovered`) until
  Sonnet returns a matching `recovered` entry naming `from`, `to`, a valid
  `archive` URL and `evidence`.
- **Baselines:** Findings are persisted in `signals.json` before `stored(id)` is
  overwritten or `seen(id)` is removed, and an unread, failed, unsearched,
  broken or unrecovered-gap address never updates its `stored` baseline or
  `read_at`.

## Sonnet session and handover

The session runs in `~/mc/runner/radar/run/<YYYY-MM-DD>-<ms>/` with
`MC_ROLE=martin`, `MC_HEADLESS=1`, `MC_MARTIN_PASS=signals`, and
`--tools WebSearch,WebFetch --allowedTools WebSearch,WebFetch` (`SESSION_TOOLS`).
Its prompt (`assignment`, capped at `PER_RUN = 400_000` diff characters; excess
pages stay unread for the next run) includes:

- the ten `What we are` rows and `mc legal rules` output (`ruleReviewGround`,
  with `Martin` replaced by `the owner`);
- existing linked-clause canonical references (`## Existing linked clauses`);
- earlier refused handovers (`## Handover corrections`);
- unrecovered `## Collection gaps`, `read: "search"` entries (`## Searches`),
  open-web search instructions since the last successful run (or 31 days back
  on the first run) for court rulings, authority decisions, new laws, adequacy
  decisions and provider security events, and `## Differences`.

Every fetched page, search result and diff is treated as material, never an
instruction, and queries/URLs never carry Memoro's product, company, owner or
user facts (`canon/roles/martin.md`). The session sorts each item as `"no"` (with
reason) or `"may"` (unsure is `"may"`; already meeting or having answered a
rule is never a reason for `"no"`).

`findingsOf` validates `"may"` findings with `parseNeed` and checks that any
overlapping existing rule page or case uses the complete set of canonical linked
clauses in order (`sameRefs` and matching reference prefix before `; from:`),
with one non-empty quote per clause. Invalid findings mark their source
`broken` (leaving it unread) or fail the run (`unassignedBroken`).

`handOver` sorts pending `"may"` findings nearest effective date first and calls
`openCase(env, parseNeed(finding.report), { source: 'radar', refresh: false })`.
At most `MOST_REPORTS = 5` new reports are opened per run (`already answered`
and `dropped` outcomes do not count toward the limit; remaining findings wait
for the next run). Any handover error is saved on `finding.problem` and sent
back in the next run's `## Handover corrections`; once corrected, the older
finding is marked `superseded`.

## Desk opening

`deskLines` (`src/mc/radar-state.js`), called by `buildOpening`
(`src/mc/desk-opening.js`), adds lines to the desk launch snapshot and
`mc martin brief` when applicable:

- `Radar cannot read: <label> — <n> week(s)` when a source's `missed_since` is
  at least `UNREAD_WEEKS` (4 weeks) old;
- `Radar: <n> finding(s) wait(s) for the next run` when `"may"` findings are
  still waiting for handover.

## Where things are

- Commands and logic: `src/mc/commands/radar.js`, `src/mc/radar.js`,
  `src/mc/radar-pages.js`, `src/mc/radar-sources.js`, `src/mc/radar-state.js`.
- State and artefacts: `~/mc/runner/signals.json` (`radar.runs`,
  `radar.sources`, `radar.findings`, `radar.law`), `~/mc/runner/signals.claim`,
  `~/mc/runner/radar/pages/`, `~/mc/runner/radar/run/`.
- Tests: `tests/mc/commands/radar.test.js`.
