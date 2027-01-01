# mc legal — the legal texts of memoro me

A legal text asks the user for a permission, has them agree or declare, or tells
what happens to their data. memoro's names tell the two kinds apart
(`src/i18n/legal-texts.js` there): the four legal documents (`site.terms`,
`site.privacy`, `site.subprocessors`, `onboarding.steps.consent`), and the short
legal texts under `legal` (and `ios.infoPlist`). How each is handled is the task
[legal-texts](../../canon/tasks/legal-texts.md), which every session reads.

## What any session asks

| Verb | What it does |
|---|---|
| `mc legal help "<question>"` | Whether a legal text is needed, what it has to say, and whether a legal document would be untrue. Reads memoro's main; in a cloud session on a memoro goal, that of the session's own clone ([mc-cloud](mc-cloud.md)). |
| `mc legal review <name>…` | Whether the short text at each name, or at every name under it, is right in this build: true, understood by an ordinary user, and nothing missing. Reads the committed checkout. Exit 0 when all are ok, 1 with the exact new words or with what is the desk's. |
| `mc legal need --file <path\|->` | Reports to the desk what only it can settle: `# <name of the text>`, then `## Benefit`, `## What the app does with the data`, `## Where it is shown`. The case is opened and waits. The same words for an open case change nothing; new words join it. A need for an approved case opens it again. |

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
| `mc legal answer <case> --file <path\|->` | Takes or declines each open objection. |
| `mc legal translate <case>` | Swedish and Danish: one session translates, one checks it. |
| `mc legal page <case>` | Prints the page Martin reads and notes that it was printed. An approved case prints the page it was approved on. |
| `mc legal approve <case> --words <text>` | Stores the approval with Martin's words and the page he read, and makes memoro's pull request. Refused until the page of the text as it stands has been printed. |
| `mc legal drop <case> --reason <text>` | Ends a case nobody needs. |

From `write` on the verbs are the desk's: an interactive `mc martin` session or a
person at a terminal. An unattended session, the signals pass and every other
role are refused them and told to report a need. The desk's opening has one line,
`Legal texts to write: <n> — mc legal list`, counting the cases in `need`,
`written`, `read` and `ready`.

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
  says `"english_only": true`; its place must have wording in all three languages. No unit is named `summary`.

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
- the reading is given the same list, and the texts that leave the app, and
  judges the change, not the sentences left alone;
- the translation is handed the existing wording in each language, and is not
  taken when it does not change what the English edit changed: more sentences
  taken out or put in than the English edit's own, none where the English has
  some, or, where both languages cut the text into as many sentences, other
  sentences than the English edit's. `mc legal translate` then names them and
  changes nothing. A unit marked `english_only` is not handed to the
  translator: the Swedish and the Danish of its place stand;
- Martin's page shows, in English, the sentences that go and the ones that come,
  and says how many stand as they are.

## The reading

`mc legal read` starts one headless session in the role `legal`
(`canon/roles/legal.md`) on a read-only copy of memoro's main. It is taken from
the `review` model list: a reader on another tool than the desk's first, one on
the same tool only when no other can run; the page says which. The reading
holds the text against its ground and answers:

- for each fact, whether the code does what it states; for each covered
  passage, whether it covers what is claimed; for each position, whether it
  holds against its sources;
- eleven checks: terminology, the writing standard, the public commitments, the
  provider and data facts, outside requirements, the ordinary reader; that
  every sentence is true, everything done with the data is covered, all data
  fetched is needed, and the benefit survives; and that the Swedish account
  at the top of Martin's page (what the user gets, what happens to the data,
  where it stands, what a press means, the risks) says what the English text
  and its ground say;
- objections, each naming what an ordinary user would be misled about or which
  requirement is broken, with the smallest exact edit (`find`, `replace`)
  where one mends it;
- `beside`: at most three lines about a fault in the app that does not bear on
  the text. It is shown to the desk and starts nothing.

An objection that names neither what misleads nor what is broken is struck.
A fact, passage or position the reading failed without objecting to it
becomes an objection of its own, as does a failed check when the reading
raised no objection at all. A failed check of the Swedish account always
becomes one, on the unit `summary`.

A reading that does not end, or does not answer in the form, changes nothing
and is run again.

A reading is written to the run ledger as kind `legal` and counts toward the
day's desk spend ([mc-martin.md](mc-martin.md#daily-unattended-desk-ceiling)).
The ceiling does not hold it: the desk runs it with Martin present.

## Answering

`mc legal answer` takes a list: `{ "objection": "O1", "taken": true }` applies
the reading's own edit as an exact replacement, and `{ "objection": "O2",
"taken": false, "reason": "…" }` declines it. A declined objection stands on
Martin's page with the desk's reason and in the approval record. An objection
about a fact, a passage, a position or the Swedish account cannot be declined:
the ground or the account is corrected and the text written again. So is an
objection without an exact edit.

A text the desk writes again is read again. A round has three readings; after
them, or once the case is ready, `mc legal write` needs `--round <why>`, which
starts a new round and is shown at the top of Martin's page. The text on his
page is therefore the text the last reading saw, changed only by that
reading's own edits.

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

## An order that shows such a text

A part of a programme order whose feature shows a legal text holds the line
``Legal text: `<case>`.`` when that text is a case's. `mc programs state <programme> ready` refuses until
that case's approval record is on memoro's main. The desk writes the text
while the order is designed.

## Where things are

- Cases: `~/mc/legal/<case>/` — `CASE.json`, `need-<n>.md`, `steps/` with each
  reading and translation as answered.
- Code: `src/mc/commands/legal.js` (the verbs and the page),
  `legal-case.js` (the case and its stages), `legal-desk.js` (write, read,
  answer, translate, approve), `legal-session.js` (the reading session, the
  copy of memoro, the translation), `legal-publish.js` (the pull
  request), `legal-check.js` (whether the approved statements hold in the code
  when the words are placed), `legal-runner.js` (the runner's retry of a pull
  request), `legal-short.js` (`help` and `review`).
- The desk's procedure: `canon/roles/martin.md` § Legal texts.
