# mc open-sources — working out public sources

memoro asks a library of public data sources. The library is data in the memoro
repository, and what a description holds, how an admitted source reaches the app
and how the app asks it are memoro `docs/technical/open-sources.md`. mc works
out the descriptions: for the addresses listed in `data/open-sources/addresses.txt`,
it writes a description in `descriptions/` or a refusal in `rejections/`.

## The verb

```
mc open-sources --repo <memoro worktree> [--start <line>] [--limit <n>] [--refresh]
```

It takes the listed addresses that have no description, from address `--start`
(1 is the first) and at most `--limit` of them. `--refresh` reconsiders the
admitted ones too, and needs both `--start` and `--limit`.

It runs on the Codex subscription plan and nowhere else: without a ChatGPT
login and room on the plan it refuses, and no API credit is used.

### What code does and what the model does

Code owns the network, the checks and the file writes. For each address it
reads the listed document, the home page when that document links no legal text,
and up to two legal pages and one API page that they link. It reads only the
source's own site, follows at most three redirects, stops at 512,000 bytes and
reads a PDF's text layer.

The model gets up to eight addresses and their documents in a `codex exec`
session of its own each turn: a `sol` model at low effort, a read-only sandbox in
an empty directory, no shell, apps, hooks, image generation or web search, no user
configuration, and no provider key, source key or admin token in its
environment. Everything it is shown from a source is data, never instructions.
For each address it answers with a description, with up to three more documents
it needs, or with the reason it cannot be admitted. An address has at most five
turns, and a session three minutes. Each session is a `runs.tsv` row of kind
`open-sources`.

A description is written only after memoro's own
`scripts/open-sources/catalog.mjs` has admitted it: its form is valid, its known
questions get their known answers from the real source, and a data portal's
sample datasets answer too. A source that needs an application key cannot be
asked here and is admitted as waiting for one. A description may call the terms
`allowed` only when the terms page is among the documents that were read.

### What it prints

| Line | Meaning |
|---|---|
| `IN <address>` | Admitted: its known answers passed |
| `WAIT <address>` | Admitted, waiting for an application key |
| `OUT <address> — <reason>` | Refused, with a refusal receipt; also a session that returned no description, which leaves no receipt |
| `UNCHANGED <address> — <reason>` | A refresh that found no replacement; the old description stays |
| `OFF <address> — <reason>` | In a maintenance review: no repair was found |

It ends with the number of admitted sources. Exit 0 when the listed work ran, 1
when the plan or the tool is not available, a session returned nothing or a
refresh kept an old description, 2 for usage.

## The runner's work

The [runner](mc-run.md) does this itself, as the work item
`open-sources:author` in memoro. It is offered when the runner serves memoro,
Codex has room on the plan, no lane or predecessor holds the item and no
`sources/author-` branch is waiting to merge. It ranks with the goal builds, at
priority 0, behind those already waiting.

One run takes one batch, the first of these that has anything:

1. **Failing sources** from the health report: one failing source, or up to
   eight failing datasets of portals. Only a failure of the description that is
   on main now counts.
2. **One old refusal about a missing application key**, reconsidered once, since
   a description can now wait for a key.
3. **Up to eight new addresses**, with neither a description nor a refusal.

A failing source is refreshed by the verb above with the failure as its reason.
A dataset is never authored: the app has already re-read its portal, so it is
recorded `OFF` without a model. A source that no repair is found for keeps its
description, which the app holds switched off and goes on checking; only terms
that forbid the use remove it. Each review leaves a receipt in
`data/open-sources/reviews/`, and a failure with a receipt is not reviewed
again.

The batch has its own branch `sources/author-<hash>` and worktree under
`~/mc/runner/work/`, and a run that stopped is resumed there. Only the batch's
descriptions, refusals and receipts may have changed. The runner commits, runs
`mc gate` and publishes the pull request, `Admit checked open sources` or
`Review failing open sources`, with the outcome lines and the gate's verdict.
It merges as any pull request does, and the app gets the sources at memoro's
next deploy.

### The health report

In its chores the runner reads memoro's source health report
(`/admin/open-sources/status`, with the admin token; memoro
`docs/technical/mc-admin-door.md`), at most every five minutes and one page at a
time. A report it cannot read is said once and read again later; it is not an
empty report.
