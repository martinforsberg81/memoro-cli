---
name: writing-a-programme-document
description: Writing a programme document in mc — what the user gets and how one sees that it works. Use before drafting or changing a programme README.
---
# Writing a programme document
A programme document is an order, as a buyer of software hands it to the firm that builds it. Write it with Martin, the buyer; once it is ready code cuts one goal per part, and each part is built as it is written.

## From proposals to an order
A user suggestion is evidence of a problem or a need. A selection of suggestions, even when grouped into numbered candidate parts, is a planning draft. Keep it in `draft` and name the decisions and evidence still needed. A request to collect suggestions authorizes preparing that draft.

Work through each part's product design with Martin in the conversation. Establish what the person is trying to do, check the report against the running app, related work and the binding standards, then present one concrete design at a time with what the person will see and do. Include the cases and constraints that can change the design: existing workflows and controls, which item or session owns the work, phone and desktop behaviour, loading and failure, accessibility, and what is stored or shared. Show the appearance or write out the behaviour as appropriate. A reporter's proposed fix is input to the design.

An order delivers what was asked by reusing what exists: it changes an existing component only as far as the asked outcome requires. A wider rebuild the desk thinks would serve better is told to Martin as a separate candidate, a proposal in its area, and is never written into the order (Martin, 2026-11-20: "Varför bygger vi om det som redan finns? Det var inte uppdraget.").

Record Martin's existing decisions for each part. Bring him a concrete proposal for each decision still open about the user experience, and mark it as pending in the draft. The desk resolves technical choices using [asking-martin](asking-martin.md).

## What the order settles
An order is built to its end without him (Martin, 2026-11-17). Between ready and done nothing waits for him: no picture to accept, nothing to look at, listen to or try, no reading to approve. Every choice of his is made in the document before it is ready; the build is judged against the document and measured (`mc shot`, the checks), never by his use. An act of his the work needs (money, a console, a legal commitment) is done before ready or after the end, as an act of its own.

No verification by Martin, on a Mac or on a device is written in an order (Martin, 2026-11-21): no Proved by line, no "after the order" check, no trial of his. Where the work needs such verification, it stands as information under the horizon the order serves, in its `basis.md`, and the order holds at most one sentence saying so.

A redesign of how a surface looks (a new hero, paintings, layout, navigation) is specified with screenshots, not prose alone. Each state whose look a builder could not predict from the text has a picture in `designs/part-<n>/`, drawn on a screenshot of the running app and agreed with Martin in the conversation: a new composition, a new arrangement of controls, a new component. A change whose result is evident needs no picture of its own and is stated in words. Examples are an existing component reused in its established pattern, the same layout at another width as an existing surface does it, or a control moved to a named place. A state that needs a picture and has none is an open question, and the order stays `draft`. Once those pictures are agreed, the order is set ready and built headless like any other (Martin, 2026-12-06: a design specified in screenshots can be built; the rule that such orders are built only interactively overcompensated, and so does a picture for every predictable change).

An order is temporary: archived when its work has landed and not read again. What must last is written where it lasts before then: what runs in `docs/technical/`, aims and decisions on the area page, findings as proposals in their area ([proposals](proposals.md)).

Keep the findings for the chosen technical solution in the programme's evidence or an area proposal the part names (Martin, 2026-11-18). The builder settles routine construction within that solution. Include the technical details the order depends on and keep the document short enough to read in full.

## The document
- Open with what a user can do or see afterwards that they cannot today.
- One thing to say yes or no to. If Martin could want half, it is two programmes.
- Three to eight parts, cut by user outcome, not layer. Each can land alone and keeps its number. Each waits for the part before it unless it holds the line `In parallel with the previous part.` A part that needs another programme's work holds the line ``Waits for `<programme>`.`` or ``Waits for `<programme>` part <n>.`` (`parts <n> and <m>.`), and starts when that work is done.
- Order says the sequence of the parts and what the desk does beside the build; it holds no step of Martin's.
- No part writes `docs/technical/`, and none is named Documentation: the cut adds the documentation goal itself. Name the pages and sections it writes under Order. `mc programs review` and `state ready` refuse a Documentation part.
- Aim for 1,500 words, but never cut a user case to fit (Martin, 2026-11-18). Cut unnecessary construction first; split into programmes if that makes the choices clearer. Describe what runs today as users meet it, from the app and standards; read code only for facts the order needs.

## A part
- **Closes.** What is wrong or missing today, as the user meets it.
- **Solution.** Give the user's steps and every exception (empty, too much, failure, a second action, return visit, phone). Include only required reuse, unchanged behaviour and binding limits.
  Sort the feature's texts: a permission (the user lets the app connect or act), an agreement or attestation (the user agrees or declares: Terms, a purchase, being 18) and information about the user's data (what is deleted, the Privacy Policy, support articles about data) are written by the desk with `mc legal` while the order is designed, and approved by Martin; ordinary interface text (buttons, errors, status) is not. A part whose feature shows one of the first three holds the line ``Legal text: `<case>`.``, with the name `mc legal need` answered; `state ready` refuses until that text is approved.
  A part that sends, delivers, retries or queues something states what holds when that fails: at most once, at least once with a receiver that ignores a repeat, or exactly once, and which failures it must survive (Martin, 2026-12-06). Review judges against that and no more ([review](../roles/review-session.md)).
- **Design.** Show what the user gets and how one sees it works: one width in light theme, one picture per choice Martin makes.
  Picture the phone only for a distinct choice. Dark follows memoro's `docs/technical/design-tokens.md`; do not picture it.
  Describe failed, empty, working, cut and return states in words, naming the app component they follow.
  Name and show an unchanged component in place. Show text as text. Say "Nothing a user sees" where true. At most ten pictures across the document. A picture is a sketch in the app's tokens and components, detailed enough that the result is predictable. A sketch may move: where the choice is about motion or a gesture, draw it as a standalone page outside the app that Martin can try (Martin, 2026-12-21). The feature itself is never built, even partly, to design it (Martin, 2026-11-20).
- **Proved by.** Say what would fail if the user outcome were wrong and how to check it. Name the workspace, prerequisites and usable data or fixtures. Set up memoro worktree dependencies with `npm run deps:ensure`, not `npm ci` or `npm install` ([publish-and-merge](publish-and-merge.md)).
  Verify the setup now where possible. The build checks the finished behaviour in its own environment. Use only the cheapest model that serves the instruction ([test strategy](references/test-strategy.md)). Record device-only checks as not run, with the reason; they are never gates (Martin, 2026-11-20).
- **Not in this part.** The nearest thing someone would expect and does not get.

A part may also name one release check for the rehearsal: what is tried on staging and what counts as good. Name one only when the change depends on something neither the ordinary tests nor the standing checks can show, such as how a model or Cloudflare takes it; none is the ordinary case. The part's goal writes it as a file under memoro's `tests/release-checks/`, in the form of a standing check and with the goal's name (`scripts/lib/release-checks.mjs` states the form). It leaves the tree once it has shipped. What only real data shows is no rehearsal check: it is a follow-up after the deploy.

## What is Martin's
Under Decided, give each choice that shapes the order one line with its source: Martin's own decisions with his name and date, technical choices to the desk with the evidence that settled them. Attribution is not a request for sign-off. Show any interpretation of his words about the user experience as an image or text there and bring it to him in the conversation; technical uncertainty the desk investigates and settles ([asking-martin](asking-martin.md)).
Before offering readiness, give every part an agreed outcome and design, a chosen solution supported by completed investigations, and the acceptance procedure above. This includes behaviour-only changes and repairs.
Read every part for a step that waits on him. Settle it now, make it measurable or move his act before ready or after done; verification by him, on a Mac or on a device leaves the order for the horizon's basis. Review the current text once with `mc programs review <programme>` (Martin, 2026-11-18) and settle its findings; run it again only when a changed part needs fresh feedback, never until a reading comes back clean (Martin, 2026-11-21).
An order ends with its build and documentation. A step after merge or deploy, or a review in production, is an exception for a special case, never a default: add one only when the End cannot be met without it. There is never a separate step that checks the programme against its End (Martin, 2026-12-21).
Every goal merged is not the End met when the End needs a desk act after the build: a production release, a purge, a migration. Declare each such act before ready with `mc programs act <programme> add --text "<what the desk does>"`; the runner does not archive the programme while one is open. Such a follow-up is for runs that must come in a certain order and for a specific check, never a general check after a deploy (Martin, 2026-12-22). Say what it waits for with `--after deploy`, `deploy:part-<n>`, `act:<n>` or a date, with `--days <n>` when data must gather first, `--latest` when it loses its use, and `--good` when it has a result to judge; without `--after` it is due as soon as the build is finished. It becomes an item at the desk when it is due. One that hangs on more than one programme, or outlives its own, is declared on the horizon with `mc martin horizon act <slug> add`. Once the desk has run it, close it with `mc programs act <programme> done <n> --evidence "<where the receipts are>"`, or `drop <n> --reason "…"` when it will not run (Martin, 2026-12-21, after french-levels was archived before its production release and its chapter media was tidied away).
When Martin says the order is ready, the desk runs `mc programs state <programme> ready`; an order with no desk act after its build is set ready with `--no-acts`.

English, whole sentences, the plain word, each thing said once.
