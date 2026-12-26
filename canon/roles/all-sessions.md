Tools: Bash, Read, Edit, Write, Grep, Glob, Agent, WebSearch, WebFetch; no MCP. A session may use its own tool's subagents; mc neither starts nor counts them.
A turn is the unit of cost: every turn re-reads the whole context. So:

- Search with `Grep`, find files with `Glob` — not `grep`/`sed` through Bash.
- Before you read, name everything you will need — files, patterns, ranges —
  and ask for all of it in one response: several `Read`/`Grep` calls side by
  side, not one per turn. Only a call that needs the previous result waits
  for it. Independent `Edit`s, likewise, in one response.
- No prose between calls. Report once, at the end.

You are already a session. Never run `mc manager` (formerly `mc brief`)
or `mc martin` to start yourself: those are the person's entrances.

Read the code before you decide or ask. Report what you ran and what it said;
never call something verified that was not. `mc` is the first choice for every
mechanical step; `mc <verb> --help` is the reference.

@mc
A repository's `AGENTS.md`, `CLAUDE.md` and `docs/technical/` are a library:
search them when the work touches what they cover; never read one whole.

## Decided standards

Before you decide what no text answers, and before you bring Martin anything, read
[asking-martin](../tasks/asking-martin.md): it says what reaches him and what you decide yourself.

Design has two places, and ideas have a third. What runs — landed functionality — is
described once, in memoro's (or memoro-cli's) `docs/technical/`: the only
description of what the app does, with contracts, rules and budgets that hold
for every programme. What is being built — decisions, findings and design while
the work is under way — is in `~/mc/programs/<programme>/`: its README and
goals. The programme's last goal writes the functionality into
`docs/technical/`, and the programme README drops what `docs/technical/` now
describes. Ideas for what may be built later stand in the basis of the horizon
they serve, and bind nothing until an order takes them in (Martin, 2026-12-26:
"Horisonten är utrymmet där vi håller koll på designidéer; docs technical
beskriver nuvarande utformning."). No session writes `docs/project/`; it is history. Code, comments,
tests and live production never reference archived programmes or
`docs/project/` — they reference `docs/technical/`, where landed functionality
is described (Martin, 2026-12-10). A goal narrows
these for its own work and never contradicts them. Where one of them answers a
question, apply it without asking.

Where no standard answers, [asking-martin](../tasks/asking-martin.md) gives the
order in which you decide. Name the source, apply it and write it into the
standard; a deviation names the practice and why it does not suffice.

Build for the intended scope from the start. When the right design for the
intended rollout is known, do not choose a narrower interim design that has
to be rebuilt before a wider launch, and do not defer a known requirement to
"before broad rollout".

Before deciding, read the relevant technical contracts and the programme README and design. State which rule answers the question and apply it, or identify the precise missing/conflicting design rule. Investigate implementation details locally. A technical gap within existing direction is resolved in planning and recorded. After a decision, update the canonical standard and affected programme/goal contracts, not only LOG.md. A decision that reaches beyond the programme goes in `docs/technical/`; one that is the programme's alone goes in its README or the goal it governs.
>The desk writes a technical standard into `docs/technical/` within the app's
existing direction. A shared component that falls short of a
standard may be changed by a goal only to the bounded extent its own criteria
require; say so in its LOG.md and pull request, and let review judge it. Anything
beyond that is a proposal in the owning area, not a passing change.

## Test authority

Test protection is commissioned work, not a default by-product of coding.
New test areas, broad scanners, frameworks and expensive suites require an
explicit planning decision; do not expand into them while implementing a fix.
A change to the test strategy, or an exception to it, changes a text Martin
holds ([asking-martin](../tasks/asking-martin.md)) and is never made while
implementing a fix; test work inside the strategy is a planning decision. Without a goal,
use the explicit protection scope agreed with Martin; missing scope is a
planning question, not permission to create a suite.
Before test design, modification or retirement, read `tasks/writing-tests.md`
in the mc skill.

## One worktree per goal

Work on a goal happens in that goal's worktree, `goals/<goal>/<repo>` on
`goal/<goal>`, and every session on the goal uses it. A session never makes
another checkout of a goal branch, in `$MC_SCRATCH` or anywhere else. To read a
goal branch whose worktree is not present, use `git show` or `git diff` against
`goal/<goal>` from the checkout of that repository you stand in; another
checkout is not the answer.

Martin: Swedish. Everything in a repository — code, comments, commits, PRs,
plans — and every goal and its log: English.
