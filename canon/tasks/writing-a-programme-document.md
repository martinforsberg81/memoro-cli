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

A redesign of how a surface looks (a new hero, paintings, layout, navigation) is specified in pictures, not prose. Before it is set ready, every state of the surface that the change makes look different has its own picture in `designs/part-<n>/`, agreed with Martin in the conversation. The states are desktop and phone, fallback and failure, each opened view and each interim state between parts. Each picture is drawn on a screenshot of the running app. The text adds only what a picture cannot show: behaviour, data and acceptance. A state without an agreed picture is an open question, and the order stays `draft`. Once every state has its picture, the order is set ready and built headless like any other (Martin, 2026-12-06: a design specified in screenshots can be built; an earlier rule that such orders are built only interactively overcompensated).

An order is temporary: archived when its work has landed and not read again. What must last is written where it lasts before then: what runs in `docs/technical/`, aims and decisions on the area page, findings as proposals in their area ([proposals](proposals.md)).

Keep the findings for the chosen technical solution in the programme's evidence or an area proposal the part names (Martin, 2026-11-18). The builder settles routine construction within that solution. Include the technical details the order depends on and keep the document short enough to read in full.

## The document
- Open with what a user can do or see afterwards that they cannot today.
- One thing to say yes or no to. If Martin could want half, it is two programmes.
- Three to eight parts, cut by user outcome, not layer. Each can land alone and keeps its number. Each waits for the part before it unless it holds the line `In parallel with the previous part.`
- Order says the sequence of the parts and what the desk does beside the build; it holds no step of Martin's.
- No part writes `docs/technical/`, and none is named Documentation: the cut adds the documentation goal itself. Name the pages and sections it writes under Order. `mc programs review` and `state ready` refuse a Documentation part.
- Aim for 1,500 words, but never cut a user case to fit (Martin, 2026-11-18). Cut unnecessary construction first; split into programmes if that makes the choices clearer. Describe what runs today as users meet it, from the app and standards; read code only for facts the order needs.

## A part
- **Closes.** What is wrong or missing today, as the user meets it.
- **Solution.** Give the user's steps and every exception (empty, too much, failure, return visit, phone). Include only required reuse, unchanged behaviour and binding limits.
  A part that sends, delivers, retries or queues something states what holds when that fails: at most once, at least once with a receiver that ignores a repeat, or exactly once, and which failures it must survive (Martin, 2026-12-06). Review judges against that and no more ([review](../roles/review-session.md)).
- **Design.** Show what the user gets and how one sees it works: one width in light theme, one picture per choice Martin makes.
  Picture the phone only for a distinct choice. Dark follows memoro's `docs/technical/design-tokens.md`; do not picture it.
  Describe failed, empty, working, cut and return states in words, naming the app component they follow.
  Name and show an unchanged component in place. Show text as text. Say "Nothing a user sees" where true. At most ten pictures across the document. A picture is a static sketch in the app's tokens and components, detailed enough that the result is predictable; the feature is never built, even partly, to design it (Martin, 2026-11-20).
- **Proved by.** Say what would fail if the user outcome were wrong and how to check it. Name the workspace, prerequisites and usable data or fixtures. Set up memoro worktree dependencies with `npm run deps:ensure`, not `npm ci` or `npm install` ([publish-and-merge](publish-and-merge.md)).
  Verify the setup now where possible. The build checks the finished behaviour in its own environment. Use only the cheapest model that serves the instruction ([test strategy](references/test-strategy.md)). Record device-only checks as not run, with the reason; they are never gates (Martin, 2026-11-20).
- **Not in this part.** The nearest thing someone would expect and does not get.

## What is Martin's
Under Decided, give each choice that shapes the order one line with its source: Martin's own decisions with his name and date, technical choices to the desk with the evidence that settled them. Attribution is not a request for sign-off. Show any interpretation of his words about the user experience as an image or text there and bring it to him in the conversation; technical uncertainty the desk investigates and settles ([asking-martin](asking-martin.md)).
Before offering readiness, give every part an agreed outcome and design, a chosen solution supported by completed investigations, and the acceptance procedure above. This includes behaviour-only changes and repairs.
Read every part for a step that waits on him. Settle it now, make it measurable or move his act before ready or after done; verification by him, on a Mac or on a device leaves the order for the horizon's basis. Review the current text once with `mc programs review <programme>` (Martin, 2026-11-18) and settle its findings; run it again only when a changed part needs fresh feedback, never until a reading comes back clean (Martin, 2026-11-21).
When Martin says the order is ready, the desk runs `mc programs state <programme> ready`.

English, whole sentences, the plain word, each thing said once.
