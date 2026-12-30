---
name: writing-a-programme-document
description: Writing a programme document in mc — what the user gets and how one sees that it works. Use before drafting or changing a programme README.
---
# Writing a programme document
A programme document is an order, as a buyer of software hands it to the firm that builds it. Write it with Martin, the buyer. Once it is ready, code cuts one goal per part, and sessions that have not heard the conversation build each part as it is written.

What comes out is what the order says, also where the order says something he did not. So the work is to say what he decided, at its true width, in a form that can be built, and to leave the rest to the app as it is and to the builder.

## Three faults that have cost most
Look for them in every part before you show it to him, and again before it is ready. Each was made by a desk that thought it was careful.

1. **His purpose was carried further than his words.** He named a case, and the order covered every case the same purpose could reach. (He said that a password file dropped into the app must not be read by the assistant. The order added pasted text, mail and old files; some twenty readers were guarded, and he had it all taken out.) The case he named is the case. "Otherwise X can still happen", about something he did not name, is a proposal to him and not a sentence in the order. This holds for security and privacy too.
2. **A special situation got a rule of its own.** While a call is on, from another device, when something else is open: first ask what the app does if the order says nothing. That is nearly always enough, or the control is simply not offered there. (A desk rule that a press during a call should be answered in the call became a second delivery system of some 400 lines.)
3. **The app already had a way.** A new button, card or entrance is a way into the path that exists, and gets no storage, delivery, state or rule of its own. A case the existing solution seems not to cover is first a sign that it was misread. When it truly does not, that is a change of the central solution and goes to Martin. In the conversation this is settled: text and voice are entrances to the same conversation, an answer belongs to the conversation and not to the window, and context comes from its stored history (Martin, 2026-12-26).

An order changes an existing component only as far as the asked outcome requires. A wider rebuild the desk would like is told to Martin as a separate candidate (Martin, 2026-11-20: "Varför bygger vi om det som redan finns? Det var inte uppdraget.").

## With Martin
Suggestions are evidence of a need; a reporter's proposed fix is input. A collection of them is a planning draft and stays `draft`. For each part, find out what the person is trying to do, check it against the running app and the standards, and show him one concrete design at a time: what they will see and do. He decides the whole, what the user gets and how it looks and feels. The desk decides technical choices and details ([asking-martin](asking-martin.md)).

Everything he has to choose is chosen before the order is ready. From ready to done nothing waits for him: no picture to accept, nothing to try, no reading to approve (Martin, 2026-11-17). An act of his the work needs (money, a console, a legal commitment) is done before ready or after the end. Verification by him, on a Mac or on a device is never in an order; it stands under the horizon the order serves, in its `basis.md` (Martin, 2026-11-21). Something he wants to try before the rest is decided is a small order of its own.

## What is decided, and by whom
Decided stands first, in two lists (Martin, 2026-12-26).

**By Martin**: what he decided about what is built, dated, in his words, as wide as he said it. A "ja" settles what the message before it showed, so say what that was, and no more. Go-aheads and remarks about the work do not stand here.

**Added by the desk**: what a user will notice that neither his words, a picture he agreed to nor the running app gives, and that the part cannot do without. Find it by going through each part place by place and asking: what will look or behave differently here, and who said so? What has no source and is not needed is taken out; that is the ordinary outcome. What is left is seldom more than a few lines. Ordinary care does not stand there: failure and empty states, keyboard and screen reader, a cost or a loss told before the press. Bring him the list in one message with a recommendation for each line, unless he has left it to the desk. A line he strikes leaves the part, its design and its proof, and stays marked struck. `state ready` refuses the order while a line has no answer.

A technical choice stands under Read, with what settled it. A choice is technical only when no user could notice which way it went.

Leave alone names what is not built, what is under way elsewhere, and what keeps its look and behaviour in the places the parts touch.

## A part
Three to eight parts, cut by what the user gets and not by layer. Each can land alone and keeps its number. If Martin could want half the document, it is two programmes.

- **Closes.** What is wrong or missing today, as the user meets it.
- **Solution.** What the user does and what happens, in the order they meet it, with the exceptions that matter. Write it so that somebody who was not there understands what it is for, not only what it shall do: a builder who knows the point settles the small things right. Name the existing path it takes. Leave out construction the builder can choose, and numbers nobody needs. A part that sends, delivers or queues says what holds when that fails, and which failures it must survive.
  A new permission or agreement is shown to Martin in English while the order is designed, and the part holds its words. Every other short legal text is the builder's, reviewed as [legal-texts](legal-texts.md) says. A legal document that has to change is approved before the order is set ready.
- **Design.** A picture for each look a builder could not predict: a new composition, a new arrangement of controls, a new component. One width, light theme, drawn on a screenshot of the running app in its tokens and components, in `designs/part-<n>/`, agreed with Martin; at most ten in an order. Everything else is said in words by naming the app's component it follows. Text is shown as text. A sketch may move when the choice is about motion (Martin, 2026-12-21). The feature is never built, even partly, to design it (Martin, 2026-11-20). A redesign whose pictures are agreed is built headless like anything else (Martin, 2026-12-06).
- **Both reading directions.** Design every surface for both directions from the start. Give each one of three answers: it turns with reading direction, it stays, or its named parts turn and the rest stays. State the reason and the reading order, not a blanket mirror. Beside each agreed design picture keep its twin for the other direction, made and judged by the desk without bringing the twin to Martin. Apply the same rule to every new surface, including those composed of existing components. The language selects the direction; there is no user direction switch.
- **Proved by.** The few things that would show that the user did not get what was ordered, and where to see it: at most five, each one sentence. The builder chooses the rest of the checks, and the review judges the whole. Do not list every case, place, width and theme again: a long list makes the build slow and hides what matters (Martin, 2026-12-26, on builds that take for ever and on a review that was overworked). Name the data or fixture the check needs and make sure it exists. Commission a new test area only when the fault would be costly and nothing cheaper shows it ([writing-tests](writing-tests.md)). No line needs a call to a model provider's API, and a prompt is tried on a plan while the order is designed ([test strategy](references/test-strategy.md)). What only a device shows is recorded as not run.
- **Not in this part.** The nearest thing somebody would expect and does not get.

A part waits for the part before it unless it holds the line `In parallel with the previous part.` One that needs another programme's work holds the line ``Waits for `<programme>`.`` or ``Waits for `<programme>` part <n>.`` No part writes `docs/technical/` and none is named Documentation: the cut adds that goal, and Order names the pages it writes.

A part may name one release check for the rehearsal, when the change depends on something neither the tests nor the standing checks can show, such as how a model or Cloudflare takes it. None is the ordinary case. It is written under memoro's `tests/release-checks/` and leaves the tree once it has shipped.

## Length
Aim for 1,500 words and never cut a case the user needs to fit (Martin, 2026-11-18). A part that needs more than about 500 is usually two, or holds the builder's work. Findings behind a choice stand in the programme's evidence, not in the text. English, whole sentences, the plain word, each thing said once.

## Before it is ready
Read each part as the session that will build it: would you build what he wants, and could you build something else and still have followed the text? Then run `mc programs review <programme>` once, for feedback, and settle it; again only when what a part delivers has changed (Martin, 2026-11-21). A finding that would add something a user notices is weighed like any addition: most are left out.

An act of the desk that the End needs after the build (a production release, a purge, a migration) is declared before ready with `mc programs act <programme> add --text "…"`, with `--after` for what it waits for and `--good` when it has a result to judge; otherwise ready takes `--no-acts`. A step after the deploy is an exception for a special case, never a general check (Martin, 2026-12-21 and -22). The runner does not archive the programme while an act is open; close it with `done <n> --evidence` or `drop <n> --reason`. When Martin says the order is ready, the desk runs `mc programs state <programme> ready`.

A correction to an order changes every place it touches in the same turn: search the document for the words that no longer hold. A goal of the order that is being built or reviewed is held (`mc goal hold`) until the text is consistent.

An order is temporary and is archived when its work has landed. What must last is written where it lasts before then: what runs in `docs/technical/`, aims on the area page, findings in their area ([proposals](proposals.md)).
