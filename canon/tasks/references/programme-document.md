# The programme document — `~/mc/programs/<programme>/README.md`

The complete document of a programme with a record, except an area repair
([repair page](repair-page.md)). `mc programs create` fills in the name, End,
horizon and purpose in the first fenced block below. A programme is written with
Martin in a session, he sets it ready there, and code cuts one goal per part of
its README. [Designing a programme](../designing-a-programme.md) owns the design
procedure. A programme without a record has [the older page](programme-readme.md).

```markdown
# <programme> — <one line on what this programme delivers>

<One paragraph on what the programme changes and does not change.>

Repositories: <repositories this programme changes>.

## Decided

### By Martin

<What he decided about what is built, one line each: the date, his words, and what they
settle, as wide as he said it and no wider. After a “ja”, what the message before it showed.
A line without words of his does not stand here. Only a line that says something else
requires it (a law, a contract, a standard) names that source.>

### Added by the desk

<What a user will notice that neither his words, a picture he agreed to nor the running app
gives, and that the part cannot do without. One list line each, in this form; “None.” when
there is none:
“- Part <n>: <what the user meets>. Today: <what happens there now>. Why: <the reason>.
Martin <date>: agreed” (or “struck”, or “left to the desk”).>

## What it is for

<Horizon slug and the numbered gaps of its basis this programme closes.>

## End

<When the programme is done, as its record says it.>

## Why

<The need, and what shows it. His decisions stand under Decided and are not repeated.>

## What runs today

<What runs today as the user meets it. Cite the app, standards and source at
the revision read. Attribute any finding drawn from a reader's report.>

## Parts

### Part 1 — <name>

Closes: <The gap or gaps.>

Solution: <What the user does and what happens, in the order they meet it, what it is for,
and the exceptions that matter. The existing path it takes. No construction the builder
can choose.>

Design: <For everything a user sees, pictures and the components, tokens and
assets used; for text in a terminal, each line written out as it will appear;
otherwise “nothing a user sees”.>

Proved by: <At most five sentences: what would show that the user did not get what was
ordered, where one sees it, and the data or fixture it needs. A test names the fault and the
existing test file. The builder chooses the rest.>

Not in this part: <The nearest thing a builder might add.>

## Order

<Steps, prerequisites and shared files. The `docs/technical/` pages and
sections the documentation goal writes: the cut adds that goal, so no part is
named Documentation and no part writes a page. No step of Martin's: the order
is built to its end without him.>

## Leave alone

<What is not built; what is under way elsewhere, with its programme; and, in each place the
parts touch, what keeps its look and behaviour.>

## Read

<What the writer read and did not read, what an advisory reading found, and the technical
choices with what settled them. A choice is technical only when no user could notice
which way it went.>

## Where things are

<Pointers to technical standards, repositories, documents and evidence.>

## Decisions

<Once the programme is ready, what is decided or corrected in this order is recorded here:
the date, who, what it said, what it says now and what that rests on. Cross-programme
rules belong in docs/technical/ and lasting direction on the area page; point there
instead of repeating them. Nothing here outlives the programme.>
```

Repeat `### Part n — <name>` for each piece of work: code cuts one goal per
part, and its sessions are given the part as it stands. A part waits for the
part before it unless it holds the line `In parallel with the previous part.`
A part that needs another programme's work holds the line
``Waits for `<programme>`.`` or ``Waits for `<programme>` part <n>.``
(`parts <n> and <m>.`); `state ready` refuses a name that is not there.
The cut adds the documentation goal, which writes `docs/technical/`, so an
order has no Documentation part (`mc programs state ready` refuses one): name
the pages it writes under Order. Code checks nothing else a part says; Martin
judges it. The document binds what
the user gets, how it looks and how one sees that it works; the construction is
the builder's ([writing a programme document](../writing-a-programme-document.md)).

What is decided stands first because it is read first: by Martin, by the build before the
first line of code, and by the review as its first question. `mc programs state ready`
refuses while a line under `Added by the desk` has no answer. How the list is made is in
[writing a programme document](../writing-a-programme-document.md).

A look a builder could not predict has a picture; an order has at most ten, in the light
theme. A state (a refusal, an error, a wait, an empty result) is not pictured: say what the
user is told, and name the app's component it follows when that is not evident. The builder
writes the ordinary interface text in the app's voice; words Martin has chosen, and a line a
script or an older client depends on, stand in the order as they shall read.

The desk resolves the findings of the advisory reading before offering the
whole order for readiness. A finding that adds or widens something a user notices is a
new line under `Added by the desk`, never settled in the text; one that changes an
agreed outcome or design is worked through with Martin. The build runs from ready to done on the order
and its checks ([writing a programme document](../writing-a-programme-document.md)).

`## Decisions` is optional and belongs to the working README.
The last goal writes what landed to `docs/technical/`; landed sections leave
README.
