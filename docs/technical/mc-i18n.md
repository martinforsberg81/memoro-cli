# mc i18n — where every language and country stands

The register of the app languages, the taught languages and the markets: what
each one is (planned, working, open or closed) and, for those being worked on
or open, which parts are done and which stop the opening. `mc i18n` is the one
place it is read and changed. The code is `src/mc/i18n-register.js`,
`src/mc/i18n-readings.js`, `src/mc/i18n-import.js` and
`src/mc/commands/i18n.js`. The goal that translates an order's texts reads it
([mc-run.md](mc-run.md#the-i18n-goal)).

## The file

`<work root>/i18n/register.json` (`~/mc/i18n/register.json`) holds the parts,
the entries, every change with its time and writer, and what was last read.
Only the verb writes it. A machine with no file has an empty register with the
starting parts. A file that does not parse, or has another form, is left as it
is and every command refuses it. A write holds a lock, reads the file again and
replaces it atomically; a refused write writes nothing. The writer recorded is
the session's role, or `person`. Nothing is deleted: a language or a market is
closed with a reason, and its answers and history stay. mc's backup copies the
directory ([mc-backup.md](mc-backup.md)).

## Entries

| kind | id | example |
|---|---|---|
| app language (`language`) | a language tag with a region or script | `de-DE` |
| taught language (`taught`) | a language code | `fr` |
| market (`market`) | a country code | `DE` |
| rule package (`rules`) | lower case | `eu` |
| part | lower case | `data-protection` |

No two entries or parts share an id, and `add`, `edit`, `next`, `part`, `set`
and `state` are not ids. The three kinds with a state are never mixed. A market
names the app languages it is sold in and the rule packages that answer for it.
A rule package has answers and no state.

**State.** The stored state is `planned`, `working` or `closed`, and closing
needs a reason. `open` is never set. An entry reads open when the part that
opens it is done: a market when its storefront is open, an app language when it
can be selected, a taught language when it can be studied. Only an entry that is
working or open has parts; a planned or closed one is one line. A change of
state keeps the answers.

## Parts

The register holds the list of parts, each of one kind and one phase:
`prepare`, `content`, `legal`, `marketing` or `open`. A part is missing for
every entry of its kind until it is answered or read. The starting parts:

| kind | phase | parts |
|---|---|---|
| app language | prepare | `assistant` (how the assistant writes and speaks), `direction` (surfaces for its reading direction) |
| | content | `app-texts` (read), `support` (support and help) |
| | legal | `legal-texts` |
| | marketing | `store-page` (store page and website) |
| | open | `selectable` (read; opens) |
| market | prepare | `suppliers` (suppliers may serve it), `age`, `withdrawal` (purchase and withdrawal), `data-protection`, `other-law` |
| | content | `features` (features off or different there) |
| | legal | `additions` (additions the country requires) |
| | marketing | `trader-details` (price, tax and trader details) |
| | open | `server` (the server lets it in), `storefront` (read; opens) |
| taught language | prepare | `database` |
| | content | `study` (games and study; opens) |
| | open | `chapters` (does not stop an opening) |

A missing part stops the opening, except one marked as not doing so.
`mc i18n add part <id> --name "…" --for language|taught|market --phase <phase>
[--does-not-stop]` adds a part; it is at once missing for every working or open
entry of that kind, and the verb names them.

## Answers

`mc i18n set <id> <part> done|missing|not-needed|inherit --because "…"`

- Every answer has its reason. `done` also needs `--source <url|path>`: where it
  can be read that the part is finished.
- `--from YYYY-MM-DD`, with `done` or `not-needed`, is the day the answer must be
  read again, and lies ahead. From that day the part reads missing until it is
  set again.
- A rule package is answered with market parts. A market takes its own answer;
  without one, its packages' (one that says missing wins); without any, missing.
  `inherit` takes a market's own answer back, and the change keeps what it was.
- Only a working or open entry is set; a rule package always.
- A read part is never set by hand.

## Read parts

`app-texts`, `selectable` and `storefront` are read from where they are true:

| part | read from | done when |
|---|---|---|
| `app-texts` | the `status` command memoro's `.mc/i18n.json` declares, run on its local `origin/main` | nothing is missing in the language; the count is shown |
| `selectable` | the same reading | it says the language is selectable |
| `storefront` | `mc asc status --json` | the territory is available |

A reading command shows what was last read and calls nothing. With `--fresh` it
first reads both sources and keeps what each answered. A source that fails is
named on stderr and its last reading stays. An entry that a reading does not
name, or whose source was never read, shows `not read`, and the part is missing.
The pages say when each source was read, in UTC, including the year when it
differs from the command's current UTC year.

## Reading

| command | shows |
|---|---|
| `mc i18n` | the working and open app languages, markets and taught languages with what stops them; the planned and closed ones counted |
| `mc i18n <id>` | one entry: its parts by phase with answer and source, and what stops it; for a rule package its answers and the markets that name it |
| `mc i18n part <part>` | one part across every working and open entry of its kind, and the packages' answers |
| `mc i18n next` | what is being worked on, the fewest stopping parts first |

Each takes `--json` and `--fresh`; `--json` of one entry also gives its changes.
A market that is not open, and has none of its app languages open, also waits
for one: the nearest to opening is named with what stops it.

## Changing

| command | does |
|---|---|
| `mc i18n add language\|taught <id> --name "…" [--because "…"]` | a planned language |
| `mc i18n add market <id> --name "…" [--because "…"] [--languages <ids>] [--rules <ids>]` | a planned market |
| `mc i18n add rules <id> --name "…"` | an empty rule package |
| `mc i18n add --file <path>` | many new entries in one write |
| `mc i18n state <id> planned\|working\|closed [--because "…"]` | the stored state |
| `mc i18n edit <id> [--name "…"] [--languages <ids>] [--rules <ids>] [--phase <phase>]` | the name of an entry or a part; a market's languages and packages (`--rules ""` clears); a part's phase |

`<ids>` is a comma-separated list of entries already in the register.

The file of `add --file` is `{"entries": [{kind, id, name, source?, state?,
because?, languages?, rules?, answers?: {<part>: {state, because, source?,
from?}}}]}`. A rule package takes no `state` or `because`, and only a market
takes `languages` and `rules`. Its answers follow the rules of `set`. It adds
new entries only, and markets after the rest, so a file may name its own
languages and packages. One refusal imports nothing.

Exit codes: **0**; **1** the register cannot be read or written; **2** a
refusal, with its reason.
