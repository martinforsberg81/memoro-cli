---
name: legal-texts
description: How a legal text in memoro me is written, changed and reviewed. Use before you write or change what the app says when it asks for a permission, has the user agree or declare something, or tells what happens to their data, and whenever `mc gate` or `mc publish` names a legal text.
---
# Legal texts in memoro me

A legal text asks for a permission, has the user agree to or declare something, or tells what happens
to their data. Its name in memoro's language files (`public/lang/*.json`) says so. There are two kinds.

| | Legal documents | Short legal texts |
|---|---|---|
| Which | The Terms, the Privacy Policy, the Sub-Processor List, the disclosure of the first steps | What a card, a question, a switch or a dialog says |
| Name | `site.terms`, `site.privacy`, `site.subprocessors`, `onboarding.steps.consent` | `legal.…`, and `ios.infoPlist` for what the iPhone asks |
| Who writes | The desk with Martin, and nobody else | The session that builds |
| What it needs | The desk's process, and Martin's approval of the English | `mc legal review` says ok |

Buttons, errors, status and help articles are ordinary text. The records in memoro's `docs/legal/`
are technical documentation: correct them with the code that makes them untrue.

## How a legal text is written

Both kinds, and every reading judges by the same (`canon/roles/legal.md`; Martin, 2027-01-01):

- **One text.** Read all of what it stands in first, and write the section as a whole. A change is never
  a clause added to a sentence that stood there: that is how a text comes to repeat and contradict itself.
- **What happens, who receives what, what the user decides.** How a feature behaves in this case and that is
  for the help article. No examples, and no words that only hint ("certain changes").
- **What Memoro can stand for.** No promise stronger than what the code does in every case. Where a safeguard
  has to recognise something, say what the service is designed to do. Tell apart what is always stopped, what
  asks first and what can be allowed in advance.
- **Said once,** in the section about that thing. What the Privacy Policy and the Terms say is not said again.
- **Nothing the reader does not need.** Take out before you put in. Only the law or a choice the user has makes
  a detail needed.
- **One voice.** The same word for the same thing, the same way of addressing the user and the same kind of
  sentence as the texts around it.

## A short legal text

1. **Is one needed?** Mostly not: the Privacy Policy and the Terms cover what the app ordinarily
   does. A text is needed when the user lets the app do something new, agrees to something, or would
   be surprised by what happens to their data. When you are not sure: `mc legal help "<what is
   built, and what happens to the data>"`.
2. **Write it in English, under `legal.`**, in a group named for the feature. Words Martin has
   approved, in the order or in `docs/legal/approvals/`, are placed unchanged.
   - Write it as *How a legal text is written* below says.
   - Say what the user allows, what they lose and how it is undone, not what they can see.
   - Changing one: only when it would be untrue or unclear otherwise. Then write it again as a whole.
3. **Commit, and run `mc legal review <name>`** (a group reviews all under it). It reads the text
   against your build. Ok: go on, and say so in the pull request. New words: take them, or write
   better ones, and review again. After two reviews that are not ok, or when it says that no words
   mend it, the text is the desk's: `mc legal need`.
4. **The other languages** are translated as other app texts are, and say neither more nor less.

A new permission is in the order, where Martin saw it. One the feature cannot do without and the order
lacks is reported with `mc legal need`; build the rest meanwhile.

## A legal document

Never change one, not even a word or a translation, in a build, a repair or a merge conflict (take
main's). `mc publish` refuses it. When what you build makes one untrue, report it: `mc legal need
--file <path|->`, with `# <name>`, `## Benefit`, `## What the app does with the data` and `## Where
it is shown`. Name it in the pull request. The feature that makes it untrue is not released before
the document is changed; everything else goes on.

At the desk: `mc legal write`, `read`, `answer`, `translate`, `page`, `approve` (`mc legal --help`).
Martin approves the English original, and the approval becomes memoro's pull request. Whether users
are told or asked again: memoro's `docs/legal/README.md`.

## Reviewing a change

- A legal document changed: only with its approval record in the same change or on main.
- A text under `legal.` new or changed: the pull request says that `mc legal review` answered ok, or
  that Martin approved the words.
- A text that asks for a permission, has the user agree, or tells what happens to their data, and
  stands outside `legal.`: it is moved there and reviewed.
