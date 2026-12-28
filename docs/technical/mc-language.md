# mc language — one door for language data, and a record of every run

`mc language` is the verb a person types to put language data in production,
the way `mc deploy` prepares code for release (ruling 31). No GitHub
release press is needed for language reference writes. It is not a
language tool. What is read and what is written is memoro's: its cutover
manifests in `scripts/language-library/cutovers/<name>.json`, validated in full
by memoro's own `cutover-manifest.js`, and the `--json` scripts those manifests
and the reads below name. mc runs those argument arrays exactly as written, in
the memoro worktree `mc deploy` uses (`deploySource`), and changes no part of
them.

What the verb adds is everything around the scripts:

- **the reading**, so the person deciding sees where a language stands —
  unresolved selectors, forms, grammar waiting, anchors — before anything is
  written, and a cache of it that the page and `mc deploy --dry-run` read
  offline;
- **one question before every production write** at a terminal, or
  **Martin's word** given once for the whole run (`--word`), which the record
  keeps;
- **the key**, held in this machine's keychain, given to one child at a time
  and never to anything else;
- **the record**, written before the first child starts and completed act by
  act, so a run that dies half-way says which write it was in, and
  `resume` starts from there;
- **one writer at a time**: a language run and a deploy never write to
  production at once.

It runs on Martin's word: at his terminal, or from the desk with
`--word "<what he said>"` when he has said the language goes to production
(Martin, 2026-11-22: "OM vi har bestämt att vi ska skicka nya språk till prod
så ska det räcka att jag säger det till dig. Rensa alla konstiga spärrar.").
The runner never calls it, and no role tells a build session to. Only the verb, its help,
its record, the page and `mc deploy --dry-run` name its subcommands, and the
last two name them only as the next thing to type.

## The subcommands

| command | does |
|---|---|
| `mc language [--json]` | each language's last reading and last run, from the cache — offline, instant |
| `mc language status <lang>` | the language's four reads, run now in memoro's `main`, and cached |
| `mc language key [--json]` | whether the Cloudflare key is held, and its account |
| `printf %s "<token>" \| mc language key set --account <id>` | keep the key in this machine's keychain |
| `mc language run <manifest> [--dry-run]` | a cutover's acts in order, asking before every write |
| `mc language resume [--manifest <name>] [--from-head]` | the stopped run again, from the act it stopped at |
| `mc language promote [--langs <list>]` | the curated grammar waiting, to production after one question |

Exit codes:

- **0** — a reading with every read answered, the cache shown, a key kept,
  or a run whose every act held.
- **1** — a reading with a failed read, a refusal (a deploy or a run going
  on, a dirty or diverged `main`, no wrangler), a deviation, a `no`,
  a missing kept D1 key in tag mode, an incompatible live lock reader,
  or a keychain that would not write.
- **2** — a bad argument, a token not piped in, an empty `--word`, or no
  terminal to ask at and no `--word`.
- **130** — a run stopped by ^C.

## The reading

`mc language status <lang>` runs four reads in memoro's `main`, each
`node <script> … --json` (`READS`, [`src/mc/commands/language.js`](../../src/mc/commands/language.js)):

| read | script | kept |
|---|---|---|
| selectors | `grammar-selector-readiness-report.mjs --env production` | unresolved selectors, rows without a usable one, the count per use |
| forms | `readiness-report.mjs --env production` | forms in D1 |
| grammar | `language-grammar-promote.mjs --check` | status, and rows waiting (`upsert + delete_stale`) |
| anchors | `apply-curated-lemma-anchors.mjs --env production` | would update, missing |

A read that exits non-zero but printed its report is a reading and not a
failure: the anchors script exits 1 whenever anchors are missing. With
[release by tag](mc-deploy.md#release-by-tag) on, the production reference reads use the
kept D1-only key, including status and checks not explicitly credentialed
in the manifest. In direct mode the reads use Wrangler's login, with every
`CLOUDFLARE_*` taken out of their environment.

The worktree is a checkout of memoro's `main`: the one that has it checked
out, or else mc's deploy worktree
([`mc-deploy.md`](mc-deploy.md#mcs-own-deploy-worktree)), made or switched to
`main`. It is fetched and fast-forwarded. Any of the following refuses, touching
nothing:

- a deploy running;
- a `main` that is dirty, or that has commits `origin/main` does not.

When the worktree is mc's own (`~/.memoro/mc/deploy/memoro`), or is yet to be made,
the verb takes the worktree's **holder** before it fast-forwards the tree
([`mc-deploy.md`](mc-deploy.md), § *No lease*), as the exercise of the suites and
the deployer do, so that only one of them moves the tree at a time. A `status`
holds it from its fast-forward to its last read; a `run` or `resume`, from its
fast-forward until its last act has exited. A holder that is not given within 90
minutes refuses the verb, naming the holder, and nothing is read or run; one
whose process is gone is taken over. Where `main` is held in the person's own
checkout nothing is taken.

The reading is written to `~/mc/runner/log/language/status-<lang>.json`. That
cache is what bare `mc language`, the page and `mc deploy --dry-run` read. None
of them runs anything.

## The manifest, as far as mc reads it

`src/mc/language-manifest.js` checks only the fields mc uses, so that mc never
runs an act whose shape it would misread. It is not a second validator.

- **The contract:** `schema` must be `memoro-language-cutover` and `version`
  must be `1`. A manifest with another schema or version is listed as
  unreadable, by name, and never run.
- **The manifest's own fields:** `name`, `lang` and `closes` — the selector
  uses the cutover closes, which `status` prints beside each unresolved use.
  `ran: { on, note }` is optional and is printed when the manifest is run
  again.
- **Each act's fields:**
  - `id`, `title` and `target` (`production` or `local`);
  - `check`, an argument array;
  - `execute`, an argument array, or `null` for an act that only reads;
  - `credentials`, `requires_runnable`, `expect.check` and `expect.execute`;
  - `if_not`, and an optional `opens_gap: { until, says }`.
- **Expectations:** every expectation has a `path` and is either `exact` or
  `advisory`, never both and never neither.

## A run

`run`, `resume` and `promote` share one sequence (`conduct`):

1. **The worktree**, prepared as for `status`, with the holder taken (kept until the
   last act has exited). There must be wrangler in it: `node_modules/.bin/wrangler`.
2. **The manifest**, read from that worktree by name. A `resume` refuses when
   memoro's `main` has moved since the stopped run, because the manifest may
   have changed; `--from-head` resumes there regardless.
3. **The record**, under the register's lock, the same lock `mc deploy`
   decides under:
   - a running deploy refuses;
   - so does another live language run;
   - a run whose process is gone is closed as `failed`;
   - then this run's record is written.
4. **Preflight**, before anything is written:
   - an act that names a credential mc does not hold refuses;
   - in tag mode no kept D1 key refuses the command, and the shared
     dictionary writer slot must be acquired before production work;
     in direct mode only, no kept key falls back to Wrangler's login (§ The key);
   - the first credentialed act's check is run with the key, to show that
     the key reads;
   - every `local` act is checked;
   - the first write's `requires_runnable` acts are checked.
5. **The acts, in order.** Each act's `check` runs and is compared with
   `expect.check`:
   - an `exact` expectation that differs stops the run before the next
     write, printing the act's `if_not`;
   - an `advisory` one is printed and never enforced.

   A `local` act writes nothing outside this machine: a check that does not
   hold yet is what its execute builds, so it is built, unasked, and its
   `expect.execute` is what stops the run.

   For an act that writes to production:
   - the question comes first, the act's own or `<id>: write to <target>?
     [y/N]`; on Martin's word it is answered yes, printed with his word;
   - then `execute` runs;
   - then its report is compared with `expect.execute`.

   When what an act writes already holds, the question is whether to run it
   anyway; on Martin's word the answer is no.

`--dry-run` runs every check up to the first production write, says what it
would run, and stops. The acts after it cannot be checked until that write has
happened.

Without a terminal and without `--word`, `run`, `resume` and `promote` exit 2
before reading anything; an empty `--word` exits 2. A dry run needs neither.
With `--word` the run record has a `word` field holding it.

## The record and `resume`

`~/mc/runner/log/language/runs/` holds one JSON file per run
([`src/mc/language-runs.js`](../../src/mc/language-runs.js)), rewritten whole
on every change. It follows the deploy record:

- the run exists, saying `running`, before the first child starts;
- an execute row is written `running` before its child starts, and completed
  after.

The run's `outcome` is `running`, `done`, `stopped`, `failed` or `refused`. An
execute act row carries the manifest's `opens_gap`, so the records alone say
when production is inside a gap: `openGap` finds the newest done act with an
`opens_gap` whose `until` act has not been done since. Dry runs are ignored.
Each run's output goes to a `.log` beside the record, with the key scrubbed
out.

`mc language resume` takes the newest stopped or failed run that was not a dry
run (`--manifest` picks which). It skips every act whose execute is done
across that run and the runs it resumes, and checks the act it stopped inside
relaxed, because that act may have written part of what it was writing.

## The key

With [release by tag](mc-deploy.md#release-by-tag) on, the host requires the account **D1-only**
token for all production reference operations: status, manifest preflights,
checks, writes and grammar promotion checks. It is not a release token,
does not provide KV/R2 or Cloud SQL authority and cannot be substituted
by a Wrangler login. The missing-key refusal (exit 1) is:

```
mc: no database key is kept — printf %s "<token>" | mc language key set --account <id>
```

All production reference children use the kept token and account as
`CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`; local children get neither.
The grammar readiness count is separately authorized by the existing
Worker totals-key route; the manifest learner-reference migration uses
a personal code-approved `mc admin jobs run language-chunk-references` job, not
the dictionary token. The reference-only child strips remote admin credentials
and passes only the totals key for readiness and approved receipt reads. Resume
with `MEMORO_LANGUAGE_APPROVED_JOB` set to the completed job operation id;
the same live practice lock must still hold. See memoro's
[language-curated-content.md](https://github.com/martinforsberg81/memoro/blob/main/docs/technical/language-curated-content.md#grammar-practice-lock-and-readiness).
The local run record remains the receipt for reference grammar promotion;
no separate core operational credential is needed.

On mc-server the kept key is the only way since 2026-12-27, when Wrangler's
login was removed there. In direct mode, on a machine with a login, a run's writes can use **Wrangler's login
on this machine**, the authority
`mc deploy` already uses (Martin, 2026-11-22: the scripts run where the
authority already is). With no key kept, the child of an act whose
`credentials` names `cloudflare-d1-edit` gets `MEMORO_D1_WRITE_AUTH=wrangler-login`
and no `CLOUDFLARE_*`; memoro's `lib/cloudflare-credentials.js` then reads the
token from `wrangler auth token --json` and the one account from
`wrangler whoami --json`, and reads the token again once when a call is
refused, since an OAuth token lives about an hour. Nothing is set up for it
beyond `wrangler login`.

A key may still be kept instead, and is then used in place of the login. The
Cloudflare token and its account are kept under `cloudflare-d1-edit-token`
and `cloudflare-account-id`, in the keychain or, on a machine with none, in
`~/.memoro/secrets.json` (mode 0600). The key is **never an argument**:

- `mc.log` keeps a command's positionals when they look like identifiers, and
  a shell keeps its history;
- so `key set` reads the token from stdin and only from there.

Nothing prints the key or writes it to a log. Every child starts with mc's
environment minus the runtime secrets and minus every `CLOUDFLARE_*`. In
direct mode only the
child of an act whose `credentials` names `cloudflare-d1-edit` gets
`CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` when a key is kept, and the
login marker otherwise.

## The grammar promotion

`mc deploy` no longer promotes grammar. `mc language promote` does it, as a
one-act manifest built in mc (`promoteManifest`) around memoro's
`language-grammar-promote.mjs`:

- **the check:** it runs on the kept D1 key in tag mode (including
  `check_without_key`), or Wrangler's login in direct mode. The act judges
  what it says itself;
- **nothing waiting:** it prints `nothing waiting` and exits 0, asking
  nothing;
- **rows waiting:** it prints each ready language's counts and asks once;
- **after the write:** it rewrites the cached reading of every language it
  promoted, so the page stops saying rows are waiting.

Before a change in tag mode the live Worker must announce the new D1
practice-lock protocol, also after a take-back. It refuses incompatible or
unreadable live versions with exit 1:

```
mc: a grammar change needs a live version that reads the new lock — mc deploy
```

The same active atomic per-language lock protects the readiness count and
the reference replacement; invalid or nonzero blocking counts refuse.

The record calls the run `grammar-promote`, and `resume` rebuilds the manifest
the same way.

## Never at the same time as a deploy

A language run and a deploy write to the same production. In tag mode the
local run register and worktree holder are not the cross-machine authority.
The run additionally claims the shared D1 writer slot in `memoro-forms-en`
through `scripts/release/host-control.mjs dictionary acquire/release/rows`,
using the kept key. It holds the slot for the full production operation.
The same slot covers `status` and dry-run production checks, too. A held
release/act slot or another dictionary owner refuses before any read/write.
A release that meets a dictionary owner reports production untouched and mc
reruns its same tag once the slot clears. Only an owner with a known dead
host PID is reconciled; uncertain liveness does not clear a mark. A waiting
release link holds no slot and does not prevent a dictionary run. The same
night window, Martin's word and per-run confirmations remain.

Before cutover, each direct writer reads the
other's record under the register's lock before writing its own:

- `mc deploy` refuses while a language run is alive (`liveRun`) and writes a
  `refused` row saying so;
- a language run refuses while a deploy is running (`runningDeploy`);
- `status` refuses too, because its reads would wait for the deploy anyway.

## On the page and in `mc deploy --dry-run`

The `mc` page omits language readings and last runs; `mc language` owns that
status ([`mc-ui.md`](mc-ui.md)). While a gap is open, one red line comes above every section: `language:
<manifest> stopped after <act> — <says> · mc language resume`.

`mc deploy --dry-run` adds one language line from the same cache, before its
closing line. It is one of:

- `sv 724 rows waiting (read 2h ago) · mc language promote`;
- `nothing waiting (read …)`;
- `no reading; mc language status <lang>`.

It adds the open-gap line when a gap is open. `--json` has both as `language`.

## How it is tested

Every child is faked:

- `tests/mc/commands/language.test.js` fakes git, the spawns, the keychain,
  stdin and the prompt. It asserts that the token never appears in a fake
  spawn's argv or in `mc.log`, and appears only in a credentialed act's child
  env in direct mode. The tag-mode cases verify that the kept key reaches
  every production reference read/check/write, not local children or the
  parent, a missing key refuses before spawning, and a held release slot
  excludes a dictionary run.
- The record, `openGap` across a resume and the check that nothing outside the
  verb names a run had a test until 2026-11-01, removed with the tests that
  never caught anything.
- The page and the dry-run lines are covered in `tests/mc/page.test.js` and
  `tests/mc/commands/deploy.test.js`.

**Tag mode assurance:** these tests fake providers; they do not establish
the live token provisioning or cutover. No GitHub release or extra press
is part of a dictionary operation.
