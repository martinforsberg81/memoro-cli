---
name: improving-a-feature
description: From "this is not good enough" to a feature as good as the best there is — walk it whole, find the causes, measure the best, draw every state, go in rounds, build and compare. Use when Martin asks for something that exists to be gone through, polished, redesigned or made top notch.
---
# Improving a feature

A feature is improved whole, against the best one there is, and measured rather than remembered. It ends when the running app matches sheets Martin has said yes to. The worked example is the iOS camera of 2026-12-25: `~/mc/martin/designs/ios-camera/`, its README, its rounds and, in `source/`, the scripts that drew them.

1. **Take his words apart.** Keep them unchanged, and list every separate thing in them: a fault, a look, a wish, a question. Each keeps its own line to the end, and each later message is read against the list, since a remark on one thing often carries another. Then walk the feature as its user does, from what leads into it to what comes after, in every mode and state. What he named is where it hurts, seldom all that is wrong.

2. **Find the cause before the look.** For each fault, follow the code and what happened on the account where it was seen, read only, until one cause explains all of it. A symptom can show that the rule is wrong: a photo queue that never emptied held only pictures memoro had painted, so the answer was that those are not the user's photos, not a faster queue. Say the cause in plain words with the change it leads to.

3. **Mend at once what needs no choice.** A fault with one right answer is repaired and published by itself while the design goes on. He sees progress, and the design is not held up by it.

4. **Measure the best one.** What people already know is easiest for them, so begin from the leading product and depart from it only for a reason that can be said in one line. Work from its own pictures: his screenshot, or the maker's guide. Read off in points where each thing stands, how large it is, and what is not there. A layout drawn from memory misses, and each miss costs a round.

5. **Read what the platform offers.** Go through its documentation for this feature from end to end and list what is used, what is not, and what each would give the user. Mark what his device lacks. What the platform does not offer is said early, with what can be had instead.

6. **Photograph today's app first.** Every surface the design touches, with `mc shot` at the size of his phone. It shows faults nobody named, and controls that must still have a place afterwards. List those controls and tick each off on the sheets.

7. **Draw the sheets.** One sheet for each question, three to five phones side by side, with today's or the best one's beside the proposal.
   - Draw a sheet as a page with the measured numbers, the app's type and icons, and photograph it. A remark then changes a number, and the next round takes minutes.
   - Real photos, names and Swedish text of the kind the user has. No grey boxes, no filler.
   - Every state that looks different: each mode, busy, in the dark, a failure, something chosen, controls hidden. Success that needs no word gets none.
   - One idea holds across the sheets: the same thing stands in the same place everywhere. Each phone has a short name and one or two lines on why.

8. **Be the first to find fault.** Open each sheet and look at it as he will: does anything collide, get cut, repeat, contradict the next phone, promise what the app cannot do, or lose a control from step 6? Correct and look again until a round finds nothing. He never sees a fault you could have seen.

9. **Show a round.** One short message: the recommendation, a link to each sheet with one line, and at most three questions about the whole, each with what you recommend. Details are settled and not asked. Count on three rounds. A round answers every remark in the last one and says what changed; when he says that something differs from the best one, go back to step 4 and measure again instead of adjusting by eye. Write each yes in the design's README with his words and the date, and what is still open beside it.

10. **Build what was drawn.** Work that touches different files is built side by side, each with the sheets, the measurements, what it must not touch, and a demand to report every departure and what was not verified. The next part is drawn while the last one is built. What outgrows the conversation becomes a programme document with the same sheets ([writing a programme document](writing-a-programme-document.md)).

11. **Compare, then publish.** Read the whole change yourself. Photograph the built surface in the states of the sheets, lay it beside them and correct until they agree. A departure is either undone or has a reason written in the README and told to him. Write what now runs in `docs/technical/`, and publish as [publish-and-merge](publish-and-merge.md) says. What could not be tried here, such as code only his Mac can build, is said in those words.

12. **Say when he has it.** Merged is not in his hand. Say what is left before he can see it, and gather the parts so that he needs one deploy and one build. What was found beside the work becomes proposals ([proposals](proposals.md)). When he has used it, take his remarks as step 1 again.

**How much.** A single look needs steps 1, 6, 7, 8 and 9 with one sheet. A single fault needs 1, 2, 3 and 11. A feature that does not exist yet has no best version of its own to walk: find its concept first.

**What spoils it.** Asking him about details. Showing a first draft as a round. Describing in words what could be drawn. Copying the best one where memoro knows more. Calling something done because its tests are green.
