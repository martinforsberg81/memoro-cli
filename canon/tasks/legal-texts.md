---
name: legal-texts
description: How a legal text in memoro me is written, changed and reviewed. Use before you write or change what the app says when it asks for a permission, has the user agree or declare something, or tells what happens to their data, and whenever `mc gate` or `mc publish` names a legal text.
---
# Legal texts in memoro me

A legal text asks for a permission, has the user agree or declare, or tells what happens to their data.
Its name in memoro's language files (`public/lang/*.json`) says so. There are two kinds.

| | Legal documents | Short legal texts |
|---|---|---|
| Which | The Terms, Privacy Policy, Sub-Processor List, disclosure of the first steps | What a card, question, switch or dialog says |
| Name | `site.terms`, `site.privacy`, `site.subprocessors`, `onboarding.steps.consent` | `legal.…`, and `ios.infoPlist` for what the iPhone asks |
| Who writes | The desk with Martin, and nobody else | The session that builds |
| What it needs | The desk's process and Martin's approval of the English | `mc legal review` says ok |

Buttons, errors, status and help articles are ordinary text. Correct technical records in memoro's
`docs/legal/` with the code that makes them untrue.

## How a legal text is written
Both kinds follow the same rules as every reading (`canon/roles/legal.md`; Martin, 2027-01-01):
- **One text.** Read all of what it stands in; rewrite the whole section, never patch it with a clause.
- **What happens, who receives what, what the user decides.** Cases of feature behaviour belong in help
  articles. No examples or words that only hint ("certain changes").
- **What Memoro can stand for.** No promise stronger than the code in every case. For a safeguard that has
  to recognise something, say what the service is designed to do. Distinguish always stopped, asks first and allowed in advance.
- **Said once,** in the section about that thing. Do not repeat the Privacy Policy or Terms.
- **Nothing the reader does not need.** Take out before putting in; keep details only if law or a user choice needs them.
- **One voice.** Use the same words for the same things, and the same way of addressing the user and kind of sentence as nearby texts.
- **Two names.** `memoro me` is the app and the service. `Memoro` is the company that runs it and is responsible
  for the data. Never use one for the other. In a short text in the app, where a user knows only the app, name
  the company only when the user needs to know that it is the company.

## A short legal text
1. **Is one needed?** Mostly not: the Privacy Policy and Terms cover ordinary app behaviour. One is needed
   if the user lets the app do something new, agrees to something, or would be surprised by what happens to
   their data. If uncertain: `mc legal help "<what is built, and what happens to the data>"`.
2. **Write it in English, under `legal.`**, grouped by feature. Use words Martin approved in the order or
   `docs/legal/approvals/` unchanged. Apply *How a legal text is written* above; say what the user allows,
   loses and how it is undone, not what they see. Change only if otherwise untrue or unclear; rewrite it whole.
3. **Commit, then `mc legal review <name>`** (a group reviews all under it) against your build. Ok: go on
   and say so in the PR. New words: take them or write better ones, then review again. After two non-ok
   reviews, or if no words mend it, the text is the desk's: `mc legal need`.
4. **Other languages** are translated as other app texts are, saying neither more nor less.

A new permission is in the order, where Martin saw it. If the feature needs one the order lacks,
report it with `mc legal need`; build the rest meanwhile.

## A legal document
Never change one, even a word or translation, in a build, repair or merge conflict (take main's).
`mc publish` refuses it. If your build makes one untrue, report it with `mc legal need --file <path|->`,
with `# <name>`, `## Benefit`, `## What the app does with the data` and `## Where it is shown`. Name it in
the PR. The feature is not released before the document changes; everything else goes on.

At the desk: `mc legal write`, `read`, `answer`, `translate`, `page`, `approve` (`mc legal --help`).
Martin approves the English original, and the approval becomes memoro's PR. Whether users are told or
asked again: memoro's `docs/legal/README.md`.

## Reviewing a change
- A legal document changed: only with its approval record in the same change or on main.
- A text under `legal.` new or changed: the PR says `mc legal review` answered ok or Martin approved the words.
- A legal text outside `legal.`: move it there and review it.
