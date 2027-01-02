# mc legal — legal texts and outside rules of memoro me

`mc legal` handles two kinds of legal work in one case store (`~/mc/legal/`):

1. **Legal texts** — what asks the user for a permission, has them agree or
   declare, or tells what happens to their data (`src/i18n/legal-texts.js` in
   memoro): the four legal documents (`site.terms`, `site.privacy`,
   `site.subprocessors`, `onboarding.steps.consent`), and the short legal texts
   under `legal` (and `ios.infoPlist`). How each is handled is the task
   [legal-texts](../../canon/tasks/legal-texts.md), which every session reads.
2. **Outside rules** — laws, platform rules and provider terms tried against
   memoro me. Each tried rule has one seven-line page in
   `docs/legal/positions/<slug>.md` (separate from text-case positions;
   validated by `tests/legal/positions.test.js` in memoro). Questions that
   cannot be answered by a settled page are reported with `mc legal need`,
   prepared and counter-read by the runner, decided by Martin when action or
   judgement is needed, and published to `docs/legal/positions/`.

## What any session asks

| Verb | What it does |
|---|---|
| `mc legal help "<question>"` | Whether a legal text is needed, what it has to say, and whether a legal document would be untrue. Reads memoro's main; in a cloud session on a memoro goal, that of the session's own clone ([mc-cloud](mc-cloud.md)). |
| `mc legal review <name>…` | Whether the short text at each name, or at every name under it, is right in this build: judged as [the role](../../canon/roles/legal.md) says, with what stands beside it. Reads the committed checkout. Exit 0 when all are ok, 1 with the whole text written again or with what is the desk's. |
| `mc legal need --file <path\|->` | Reports to the desk what only it can settle: for a legal text, `# <name of the text>`, then `## Benefit`, `## What the app does with the data`, `## Where it is shown`; for an outside rule, `# <name>`, `## Rule` (`[Source](URL) — clause; from: <date or uncertainty>` and `> verbatim words`), `## Why it is raised`, and optional `## Changed facts`. |
| `mc legal rules [<word>]` | Lists tried outside rules from `docs/legal/positions/` on memoro's `origin/main` (grouped under `Asks for something`, `Decided not to`, `Met`, `Does not apply`), or searches rule names and pages case-insensitively for `<word>` (exits 1 when none matches). |

`help` and `review` are one reading each by a separate session in the role
`legal` (`canon/roles/legal.md`), taken from the `review` model list on another
tool than the asker's when one can run. A tool whose plan turns out to
be spent is passed over for the next. They store nothing but a run-ledger row:
the pull request says what the review answered. A review refuses a legal
document, and a checkout with uncommitted changes.

## What stops a legal document

memoro's `.mc/test.json` names `scripts/legal-publication-gate.mjs` as its
`publish_check` (`src/mc/publish-check.js`): `mc publish` runs it before it
pushes, and a bare `mc gate` prints what it says. It refuses a changed or removed
text in a legal document unless an approval record holds exactly those words, and
names each short legal text that is new or changed with the review to run. It
finds a change by its name, so there is no list to keep. A repository without
`publish_check` has no such check, and one that cannot run stops nothing and says
so.

## A legal document's case

Nothing here runs by itself. A case moves only when the desk runs a verb, and no
case opens another.

```
need → written → read → ready → approved → published
```

| Verb | What it does |
|---|---|
| `mc legal` / `mc legal list`, `mc legal <case>` | Any session: every case and where it stands; one case with its need, text, objections and next step. |
| `mc legal write <case> --file <path\|-> [--round <why>]` | Stores the English original and its ground. |
| `mc legal read <case>` | One reading by a separate session. |
| `mc legal answer <case> --file <path\|->` | Declines open objections, each with a reason. |
| `mc legal translate <case>` | Swedish, Danish and German (`TRANSLATED` in `src/mc/legal-session.js`): one session translates, one checks it. A language joins the list when its legal documents are translated, before it opens. |
| `mc legal page <case>` | Prints the page Martin reads and notes that it was printed. An approved case prints the page it was approved on. |
| `mc legal approve <case> --words <text> [--state <state>] [--order <programme>]` | Stores the approval with Martin's words and the page he read, and makes memoro's pull request (for a rule case, `--state` and `--order` record the decision and the runner publishes the pull request). Refused until the page of the text or rule as it stands has been printed. |
| `mc legal again <case>` | Desk-only: returns a `stopped` or `dropped` rule case to `need` for another round (`againRule`). |
| `mc legal drop <case> --reason <text>` | Ends a case nobody needs. |

- **Legal-text cases** (`need` → `written` → `read` → `ready` → `approved` → `published`): `write`, `read`, `answer`, `translate`, `page` and `approve` are the desk's (`mc martin` or a person). An unattended session, the signals pass and every other role are refused them and told to report a need.
- **Outside-rule cases**: `write`, `read`, `answer` and `translate` refuse rule cases (`mc: rule cases are prepared and counter-read by the runner`). Only `page`, `approve`, `again` and `drop` belong to the desk for rule cases; `need` and `mc legal rules` are open to any session.

The desk's opening lists `Legal texts to write: <n> — mc legal list` (counting
text cases in `need`, `written`, `read` and `ready`), along with outside-rule
reminders (`Rules with a date:`, `Rules past their date:`, `Rules that apply now
without an order:`, `Legal cases stopped:`, and `Legal rule to decide:`,
`ruleOpening` in `src/mc/legal-rules.js`).

## The text and its ground

`mc legal write` reads one JSON object (`mc legal write <case>` without a file
prints the form). Beside the text it holds what the text rests on:

- `covered`: passages of the Privacy Policy (`privacy`), the Terms (`terms`)
  or an approved position (`position:<slug>`), each quoted, with what of the
  need it covers;
- `facts`: what the app does, each with `built` and the source files that make
  it true;
- `positions`: for a new kind of data, purpose or recipient only, each with at
  least one source given by URL and the words relied on;
- `decided`: what Martin has decided for this text, in his words. It is kept in this text's approval record and
  is no position: other texts do not rest on it;
- `existing`: where the app already shows the text. A text in the language
  files is named by its key (`{ "ref": "…", "key": "site.privacy.…" }`) and
  the tool reads its place and current wording in each language from memoro's
  main; any other place is given per language;
- `units`: the English original, each unit naming the passages and facts it
  rests on (`rests_on`) and the existing text it replaces, if any. A unit whose edit mends the English alone
  says `"english_only": true`; its place must have wording in every language. No unit is named `summary`.

The code checks the ground before anything is stored, and names every fault
in one answer: a quoted passage must stand in its document (read as plain
words, without markup), every file must exist in memoro's main, every unit
must rest on something named, an existing wording must stand at its place, and
ids are unique. A text that fails is not stored.

### An edit of wording the app already shows

A unit that `replaces` an existing text holds the whole new wording of that
place. Everything after that treats it as the sentences it changes (a text is
cut at paragraph breaks and sentence ends):

- `mc legal <case>` lists the sentences taken out (`-`) and put in (`+`);
- the reading is given the same list, the texts that leave the app, and the
  document as it would read with the unit in its place. It judges every
  sentence of the unit, those left alone too;
- the translation is handed the existing wording in each language, and is not
  taken when it does not change what the English edit changed: more sentences
  taken out or put in than the English edit's own, none where the English has
  some, or, where both languages cut the text into as many sentences, other
  sentences than the English edit's. `mc legal translate` then names them and
  changes nothing. A unit marked `english_only` is not handed to the
  translator: the translations of its place stand;
- Martin's page shows, in English, the whole place as it will read, and then
  the sentences that go.

## The reading

`mc legal read` starts one headless session in the role `legal`
(`canon/roles/legal.md`) on a read-only copy of memoro's main. It is taken from
the `review` model list: a reader on another tool than the desk's first, one on
the same tool only when no other can run; the page says which. How a text is
judged stands in the role; the tool asks for it in a form that cannot be
answered without reading the whole:

- `understood`: what happens, who receives what and what the user decides, in
  the reader's own words, from the text alone;
- `sentences`: a verdict on every sentence of the text: it stands, or it is
  untrue, too strong, repeated, unneeded, unclear, misplaced or out of style.
  A sentence the app already shows that fails is told to the desk and holds
  nothing up;
- `missing`: what an article of law requires or a choice of the user needs,
  named in `needed_for`;
- `checks` of the whole: its place, the document as one text, whether Memoro can
  stand for it, the ordinary reader, the style, the public commitments, the
  provider and data facts, outside requirements;
- for each fact, whether the code does what it states; for each covered
  passage, whether it covers what is claimed; for each position, whether it
  holds against its sources;
- `rewrite`: a unit that fails, written again as a whole. It is a suggestion
  the desk sees; nothing applies it;
- `account`: whether the Swedish account on Martin's page says what the
  English says. It is an objection of its own, on the unit `summary`, and no
  reason to change the text;
- `beside`: at most three lines about a fault in the app that does not bear on
  the text. It is shown to the desk and starts nothing.

Every new sentence that does not stand, every failed check and every fact, passage or
position that does not hold becomes an objection. Something missing that names
neither the law nor the user's choice is struck. The reading gives no exact
edits: until 2027-01-01 it did, and in the cases then held all 55 of them made
the text longer, while repetition and unclear words were no ground for an
objection.

A reading that does not end, or does not answer in the form, changes nothing
and is run again.

A reading is written to the run ledger as kind `legal` and counts toward the
day's desk spend ([mc-martin.md](mc-martin.md#daily-unattended-desk-ceiling)).
The ceiling does not hold it: the desk runs it with Martin present.

## Answering

What the desk takes in, it meets by writing the whole text again. `mc legal
answer` takes a list of what it declines: `{ "objection": "O2", "reason": "…" }`.
A declined objection stands on Martin's page with the desk's reason and in the
approval record. An untrue sentence, and an objection about a fact, a passage, a
position or the Swedish account, cannot be declined: it is corrected.

A text the desk writes again is read again. Written again with nothing changed
but the Swedish account, it keeps its reading. A round has three readings; after
them, or once the case is ready, `mc legal write` needs `--round <why>`, which
starts a new round and is shown at the top of Martin's page. The text on his
page is therefore the text the last reading saw.

## Martin's page and the approval

`mc legal translate` runs when every objection is answered. One session
translates, and one more reads the translation against the English and corrects
it, on another tool when one can run (`translateUnits` in `legal-session.js`).
Both are started as every reading here is: from the model list, on a plan,
never through a provider's API (Martin, 2026-12-28: "mc legal ska använda precis
samma upplägg som allting annat i mc runner(!). Inget specialkodat!"). They
follow memoro's `docs/technical/translating.md`. A translation that rewrites
more of an existing text than the English edit did leaves the case as it was.

`mc legal page` prints, in Swedish: what the user gets; what happens to their
data; each unit as its English original, which is what he approves (Martin,
2026-12-26); where it stands; what a press means;
texts that leave the app; what he has already decided, in his own words; objections that stand,
with the desk's reason; risks; and who read it. The desk shows it in the
conversation.

`mc legal approve` is refused unless the case is ready, has taken in every
need, carries his words, and the page of the text as it stands has been
printed with `mc legal page`: an approval is given on one page, and words he
said before that page approve nothing. A text that is written, answered or
translated again has a new page. The approval is stored first and once: the
page he read, his words, what he decided for the text, the statements with
the hash of each file the reading saw, and the objections he approved over.
From it mc makes one pull request in memoro: the record in
`docs/legal/approvals/<case>.md`, with the page and his decisions in it, the
positions the text states in `docs/legal/positions/`, and the new wording
where the app already shows the text and the code does what it states. What
Martin decided for one text makes no position; a position he decided against
gets a page that points to the text's record. A pull request that fails is made again
by the runner from the stored approval; it is the only thing the runner does
with a legal case.

## Outside rules — pages, cases and the runner

Outside-rule pages live in memoro's `docs/legal/positions/<slug>.md`, distinct
from text-case positions (`isTextPosition` in `src/mc/legal-session.js`; the
text publisher refuses to overwrite a rule page). Each page has a heading and
exactly seven lines within 120 words (`rulePage` in `src/mc/legal-rules.js`):

- **Rule:** `[Source](URL) — clause; from: <date or uncertainty>` (multiple
  linked clauses separated by `; `, each unique across the store; effective
  dates do not distinguish clauses).
- **Applies:** `yes | no | not settled — <why and what changes it>`.
- **Asks:** what must be done, or nothing.
- **State:** `met`, `not met`, `not settled`, `not needed` or `decided not to`,
  with ` — <ground>` (`met` cites existing file paths in backticks; `not met`
  names `Order: <programme>`, `Action: …`, `Matrix: \`path\`` or `no order`).
- **Due:** `YYYY-MM-DD`, `applies now` or `none`.
- **Decided:** Martin's words and date, the desk with its source, or `none`.
- **Tried:** when and how, plus `; quote-sha256: <hex>` when a quoted baseline
  is recorded.

### Reporting a rule (`mc legal need`)

`parseRuleNeed` (`src/mc/legal-rule-format.js`) parses `## Rule`, `## Why it is
raised` and optional `## Changed facts`. The `## Rule` line must match the
canonical linked reference and include one or more `> <verbatim words>`
blockquote lines, compacted and SHA-256 fingerprinted.

`openRuleCase` (`src/mc/legal-case.js`) resolves the rule by its complete set of
linked clauses (`sameRefs` / `overlaps`), rejecting partial overlaps so one
clause always keeps one page and one case:

- **Already answered:** if a settled page on main (`met`, `not needed`,
  `decided not to`, or `not met` with `Order:` / `Action:`) has matching
  quotation fingerprint and `from` date, no live non-published case, and any
  reported `Changed facts` were already read (`facts_read`), no case is opened
  (`already answered: <state>`). An unresolved (`not settled`) page is read when
  reported again.
- **Open or settled cases:** a `dropped` case stays `dropped`; an active `need`
  or `written` case with the same rule fingerprint and `from` absorbs newly
  reported `Changed facts` into the active round (`joined rule`); a `ready`,
  `approved` or `stopped` case stores newer facts/changes in `pending`, to be
  opened once the current decision lands (or on `again`).

### Runner preparation and counter-reading

Unlike legal texts, rule cases in `need` or `written` are picked up by the
runner (`legalWork` and `legalStep` in `src/mc/legal-runner.js`,
`readRuleStep` in `src/mc/legal-rule-case.js`), subject to the daily desk
ceiling (`deskBudget`) and a 5-minute retry delay (`RETRY_MS`) on failures:

- **Preparation (`need` → `written`):** runs `role: legal` (`cls: 'decision'`,
  avoiding the counter-reader's tool) on a read-only copy of memoro's `main`
  (`memoroSnapshot`), reading the primary source against the ten `What we are`
  rows in `docs/legal/data-ground-truth.md` and existing rule pages. It produces
  both the seven-line page fields and the Swedish decision account (`title_sv`,
  `applies_sv`, `asks_sv`, `due_sv`, `otherwise_sv`, `recommendation_sv`). A
  prior settled answer (or a question Martin left open when nothing new settles
  it) stands unless a changed rule or changed fact is named (`prior_answer`).
- **Counter-reading (`written` → `ready` / `approved` / `need` / `stopped`):**
  runs `role: legal` (`cls: 'review'`, avoiding the preparer's tool).
  - If it agrees and either `prior_answer` is true or state is `met` or
    `not needed`, the decision is stored directly (`stage: 'approved'`) for
    publication without asking Martin.
  - Otherwise, agreement moves to `ready` (`mc legal page <case>` shows the
    Swedish account; `mc legal approve` requires `page` printed, Martin's
    `--words`, and `--order <programme>` when `--state` is `not met`).
  - Disagreement returns to `need` for up to `MAX_READINGS` (3) readings. After
    3 readings, if `prior_answer` held on a settled/left-open seed with no new
    established change (`mayStand`), the case moves to `stopped` without asking
    Martin again; otherwise it moves to `ready` with the disagreement shown.
- **Failures:** unusable answers (`LEGAL_UNUSABLE`: invalid JSON/page, refusal
  to cite real files, or timeout) increment `failures`; five unusable answers
  (`MAX_FAILURES`) set `stage: 'stopped'` (`mc legal again` or `drop`). Quota or
  service interruptions wait 5 minutes without counting toward the five.
- **Publication:** `publishApproval` (`src/mc/legal-publish.js`) writes
  `docs/legal/positions/<slug>.md` (verifying `prior` has not changed and no
  other page owns the clause) and opens `Legal: rule <name>` in memoro. Once
  `origin/main` matches `rule_page`, `stage` becomes `published` and any
  `pending` report starts its own round against the newly landed page.

## Orders that show a text or change scope

A part of a programme order whose feature shows a legal text holds the line
``Legal text: `<case>`.`` when that text is a case's. A part that changes one
of the ten `What we are` rows in `docs/legal/data-ground-truth.md` or adds a
provider holds ``Rule: `<case>`.``. `mc programs state <programme> ready`
refuses until every named text's approval record is on memoro's main and every
named rule has a tried, settled page with a quoted baseline on memoro's main
(`ruleOnMain` in `src/mc/legal-rules.js`; an open/pending rule case cannot be
satisfied by an older page). `mc programs review <programme>` receives the ten
rows and `mc legal rules` (`ruleReviewGround`) to flag any scope-changing part
missing a `Rule:` line.

## Where things are

- Cases: `~/mc/legal/<case>/` — `CASE.json`, `need-<n>.md`, `steps/` with each
  reading and translation as answered.
- Code: `src/mc/commands/legal.js` (the verbs and the page),
  `legal-case.js` (the case and its stages), `legal-desk.js` (write, read,
  answer, translate, approve), `legal-rules.js` (rule store, list, main-check,
  desk reminders, review ground), `legal-rule-case.js` (runner preparation,
  counter-reading, rule approval and retry), `legal-rule-format.js` (reference
  parsing and SHA-256 quote fingerprinting), `legal-session.js` (the reading
  session, the copy of memoro, the translation), `legal-publish.js` (the pull
  request), `legal-check.js` (whether the approved statements hold in the code
  when the words are placed), `legal-runner.js` (the runner's rule readings and
  publication retries), `legal-short.js` (`help` and `review`).
- The desk's procedure: `canon/roles/martin.md` § Legal texts; the reader's
  role: `canon/roles/legal.md`; when to report a rule:
  `canon/tasks/asking-martin.md` and `canon/tasks/proposals.md`.
