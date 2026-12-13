# mc shot — pictures and videos of the running app

`mc shot dev|prod <target>` gives back a PNG of memoro as it runs, from a local
dev server or from https://meetmemoro.app, and prints the file's path. The
picture is the page, one element (`--el <css>`), or one shell
(`--shell base|immersive|window`). Martin asked for it on 2026-09-26: "smidiga
smarta sätt att generera screenshots från dev-server eller live prod … antingen
av enskilda element eller av sidor (base shell eller window shell)".

`mc shot dev|prod <target> --video <scenes.json>` records a scripted flow of the
signed-in app and writes an MP4, chapters and subtitles. It does not record
browser chrome, other windows or sound.

The work is split between the two repositories, and they meet in one place:

- **mc owns the environment**: which worktree, which server, the base URL, the
  test-account and personal shot credentials, and where the file goes.
  [`src/mc/commands/shot.js`](../../src/mc/commands/shot.js) is the verb, and
  [`src/mc/shot.js`](../../src/mc/shot.js) holds the parts.
- **memoro owns the app**: `.mc/shot.json` in memoro names the capture script,
  the targets, the shells and the viewports, and the script drives the browser.
  It was introduced by memoro's `shot-capture` change
  (recorded on 2026-09-26 in memoro's `docs/project/project_log.md`). mc knows
  no selector, and this document does not repeat the targets: read
  `.mc/shot.json`, or run `mc shot dev --list`.

## The forms

```
mc shot <dev|prod> <target> [--el <css> | --shell base|immersive|window] [--full]
        [--viewport <name|WxH[@dpr]>] [--theme light|dark] [--locale <code>]
        [--safe-area <t,r,b,l>|0] [--wait-for <css>] [--scroll <css>[@end|@top|@<px>]|@end]
        [--measure <css>|@<name>] [--click <css>]… [--context-click <css>]… [--hover <css>]…
        [--long-press <css>[@ms]]… [--fill <css>=<text>]… [--eval <js>|--eval-file <path>]…
        [--upload <css>=<file>]… [--press <key>]… [--timeout <s>]
        [--account <name>] [--onboarding]
        [--me] [--here] [--main] [--keep] [--out <file.png>] [--open] [--json]
        [--allow-unsettled]
mc shot <dev|prod> <target> --video <scenes.json> [--out <file.mp4>]
        [--captions burn] [--me] [--open]
mc shot dev <target> --set <dir> --state <name> [capture flags]
mc shot next [<id>] [--any-worktree] [step flags]
mc shot close [<id>|--all] [--any-worktree]
mc shot sessions
mc shot <dev|prod> --list
mc shot login prod [--browser | --paste]
mc shot logout prod
```

- **The target** is a path starting with `/app`, or a name from
  `.mc/shot.json` `targets[].name`. An unknown name is an error that lists the
  known ones. A **public page** (`/sv`, `/en`, `/da`, later `/sv/about`) is a
  target only when `.mc/shot.json` declares it: a `targets[]` entry with
  `"public": true`, its exact `path` (outside `/app` and `/admin`), and
  optionally `locale`, `viewport` (its default when `--viewport` is not given)
  and `settled`. It is named by that path or by its name, and pictured signed
  out in the locale its URL carries — never with the app's locale or theme
  injected. Any other path outside `/app` and `/admin` is refused with
  `no public target at <path> — a public page is pictured only when
  .mc/shot.json declares it (targets[] with "public": true); …`, before a
  server starts. `--account`, `--onboarding`, `--locale`, `--shell`, `--me`,
  `--keep`, `--compare` and `--video` are refused with a public target, each
  in one line naming the flag (`--locale is not for a public target — the URL
  carries the locale (/sv)`), exit 2.
- **`--viewport`** is a name from `viewports`, or `WxH[@dpr]`, which becomes
  `{ width, height, dpr, mobile }` with dpr 2 unless you give one and `mobile`
  true below 600 px wide. Without it the viewport is `default_viewport`. A
  phone viewport is the page's size only: there is no on-screen keyboard, so a
  picture never shows the space a keyboard would take.
- **`--locale`** on a signed-in target sets the page's language (memoro's
  script calls the page's `setLocale`). Server-rendered text follows the
  account's language, which is set on the fixture account itself; `mc shot`
  does not change it.
- **`--el` and `--shell`** both choose what is pictured, so they are refused
  together. `--full` takes the whole scrolled page. An `--el` element cut off
  by a scrolling ancestor is still saved, and the shot warns:
  `mc: warning — --el .day-list is cut by a scrolling ancestor (.month-pane):
  1240 px of 1900 px visible — take viewport shots at scroll stops instead`.
  The element is scrolled into view first, as the capture does. The named
  ancestor is the one that hides most of the element; when both directions are
  cut the sizes read `<w> × <h>`, and an element with nothing visible says
  `0 px`. A box whose containing block lies outside the scrollport (a fixed or
  absolutely positioned box, or one in the top layer) is not counted as cut,
  and the document's own scrolling is not a scrollport. Content inside a
  scrollport is pictured as viewport shots at named scroll stops (`--scroll
  <css>@top`, `@<px>`, `@end`), not as one `--el`.
- **`--me`** works only on `prod`. **`--here`** works only on `dev`, and gives a
  server for the worktree you stand in, as `mc test dev --here` does.
  **`--main`** works only on `dev`: the shared checkout's server, from any
  worktree — how the app is *now*, on main. `--here` and `--main` are refused together.
  `login` and `logout` work only with `prod`. Each refusal is one line and
  exits 2.
- **`--allow-unsettled`** deliberately pictures an unloaded or unsettled state:
  readiness refusals become warnings. It does not override sign-in, browser,
  action, eval or access failures. Without it a still-visible loading marker,
  missing settled surface, visible not-found surface or unexpected admin HTTP
  error is `not-loaded`, exit 1, with no requested PNG. A 401/403 denial that
  holds the declared access verdict remains a valid denial picture. Public HTTP
  errors remain `public-page` failures. Readiness is checked after navigation
  and opening, and again after actions and scroll before a requested picture.
- **`--set <dir> --state <name>`** is dev-only and requires one target and a
  state matching `^[a-z0-9][a-z0-9-]*$`. It refuses `--viewport`, `--theme`,
  `--out`, `--keep`, `--list` and `--compare`; `--state` alone is refused.
  Validation, including the declared desktop and iphone viewports, precedes
  directory creation and server startup. The directory is relative to the
  caller's cwd. One server ensure precedes four independent captures, in order:
  `<name>-desktop-light.png`, `<name>-desktop-dark.png`,
  `<name>-phone-light.png`, `<name>-phone-dark.png`. Phone uses the declared
  iphone viewport and safe area unless overridden. Every capture replays the
  request and ordered actions in a fresh browser context. Actions can mutate
  server state four times; there is no reset or transaction.

  Plain stdout contains only successful paths, in order. Diagnostics are on
  stderr labelled by rendering, then one aggregate timing line. A failure exits
  1, names the rendering, retains completed files and stops before later ones;
  diagnostic failure images are not completed renderings. `--open` opens each
  success. `--json` instead emits `{ ok, files, results, failed?, timing }` in
  capture order and no plain timing line. Invalid combinations exit 2 with a
  usable call and no side effects.
- **The still-shot output** is the file path, alone on the first stdout line, so
  `$(mc shot … | head -1)` is the path. The page URL comes next, then any
  warning as `mc: warning — …`; what the shot met in between is § *What comes
  back*. The dev-server progress lines go to stderr. One timing line follows the
  capture on stderr, `mc: timing — slot wait <w> s, server start <s> s, shot <c> s`
  (prod: `mc: timing — shot <c> s`): the wait for a dev-server slot (`admit`), the
  rest of getting a server (starting it and waiting for it to answer, or finding
  it already answering), and the capture script's own run, each in whole seconds,
  so a slow shot can be told from a slow app. It is not printed for `--keep`,
  `--compare` or `mc shot next`. `--json` carries it as `timing`
  (`{ slot_wait_s, server_start_s, shot_s }`, prod `{ shot_s }`) and prints no such line.
  A failed server start also prints timing with the failed step named and shot
  0 s; JSON carries failure timing rather than a plain line.
  `--json` prints the script's result object instead, and `--open` opens the
  file with the platform's opener (`open`, `xdg-open`, `start`), detached.

## Measuring a layout (2026-10-15)

A picture answers "how does it look"; a layout bug is answered by numbers. A
session fixing the main chat's bottom safe area on 2026-10-15 wrote its own
Playwright scripts for an hour because `mc shot` could do neither of the two
things the bug needed — a phone's safe area and the bottom of a scroller — and
gave no numbers. Each of these is now one flag, and the capture script does it:

- **`--safe-area top,right,bottom,left`** (or one number, or `0` for none):
  the insets Chrome reports to `env(safe-area-inset-*)`, through CDP
  `Emulation.setSafeAreaInsetsOverride`, set before the first navigation. A
  declared viewport may carry its own (`viewports.iphone.safe_area` in
  memoro's `.mc/shot.json`: 47, 0, 34, 0), so `--viewport iphone` is a phone
  with a notch and a home indicator without saying so; the flag overrides it.
- **`--wait-for <css>`**: an action like the others, in its place among the
  acting flags: it waits until the element is visible (10 s unless `--timeout`
  says). The request carries it as `{ kind: 'wait-for', selector }` in `actions`.
  A script that predates the kind refuses the request; mc then says to rebase
  onto main, since there is no fallback to the top-level `wait_for`.
- **`--scroll <css>[@end|@top|@<px>]`**: scroll that element first; `@end`
  when nothing follows the `@`. The last `@` separates, so an attribute
  selector keeps its own characters. A bare `@end` or `@top` (no selector)
  scrolls the surface's declared scroller, which memoro resolves: the request
  carries `selector: null`.
- **`--measure <css> | @<name>`**: every element the selector matches (at most
  20; a selector list measures each part), as `{ element, rect, position,
  padding, margin, overflow_y, z_index, background_color, color, scroll,
  visible }`, with `visible` walking the ancestors. The two colours are the
  computed values as CSS reports them (`rgb(…)`/`rgba(…)`), and `--compare`
  compares them only when both trees report them. A name is one of the surface's declared measurements
  (`mc dev surfaces`). Printed as one JSON line `{ measure, safe_area }` after
  the path and the URL; with `--json` it is part of the result.
- **`--account <name>`** (dev only) picks an account `.mc/shot.json` declares
  (seeded by default), and **`--onboarding`** (dev only) asks for its `fresh`
  onboarding state. The account and state come from the `accounts` table: each
  state is a `/dev/login` path, and `fresh` reseeds the account, so the picture
  is the onboarding, the same every time. A target may declare `"onboarding":
  "fresh"` itself. Without a table (an older memoro) the paths are
  `account=<name>&ready=1`, or `reseed=1` for `fresh`.
- **`--compare [main|<worktree>]`** (dev only) pictures and measures the same
  surface on another existing server. Omitted, `main` and `origin/main` mean
  the MAIN slot: the shared checkout's standing server, with no extra lease or
  tree. The stderr line names the served commit and says how many commits it is
  behind origin/main (`at origin/main` when current; unknown if git cannot
  answer). A path under `~/mc` or a registered goal worktree name selects that
  worktree's own server and takes one lease. Anything else — including a SHA,
  `HEAD`, tag, branch or path outside `~/mc` — is refused before a server is
  asked for, naming these two forms. No compare tree or directory is made and
  `--compare` never fetches. Line 1 is this tree's PNG, line 2 the other
  server's (`-<served-commit-sha7>` before `.png`), then one
  `diff  <element>  <field>  <ref> → <here>` line per measured value that
  moved, or the line that the measured numbers are the same. With `--json`,
  `{ here, ref: { ref, kind, worktree, commit, behind_origin_main, result }, diff }`.
  The captures use this worktree's script and declaration. Refused with
  `--out`; production and `--keep` are also incompatible.

  Each side is judged as a single shot is, by the same code (`assessCapture`
  in [`src/mc/commands/shot.js`](../../src/mc/commands/shot.js), which
  `answer()` uses too), and its lines are a single shot's prefixed by the
  side's label: `here:`, and `main:` or `<worktree>:` for the reference. A
  side that failed, did not load, or ran a script that predates `wait-for`
  prints `mc: <label>: <the single shot's message>` on stderr. A side that did
  not load prints `the page did not load — <reason>`, and its requested PNG is
  removed. A gate that did not hold prints its access verdict. Both sides are
  always reported: the side that worked keeps its path line and its access
  line, and a failed side prints no path. There is no diff and no "the same"
  line unless both sides were pictured; with `--json` a failed side's
  `result` is `{ ok: false, error, code?, errors? }` and `diff` is empty. The
  compare exits 1 when either side would have exited 1 alone.
- `--click <selector>`, repeatable: the capture script presses each selector in
  order, after the page and its window are open and in the order of the acting flags,
  `--scroll` and `--el`. The request carries them as `click`. A selector is
  CSS or a locator such as `text=<words>`, which takes the first match; a
  word that occurs twice on the page is narrowed with CSS
  (`button:has-text("Rename")`). A result that does
  not answer `acted` with one entry per action is refused (exit 1, no path); an
  older script's `clicked` array with one entry per click is also accepted for
  an all-click request. With `--compare`, both sides are pressed and either
  side's refusal refuses the pair.
- `--context-click <css>` (right-click), `--hover <css>` (move the pointer
  over it, to show what appears on hover), `--long-press <css>[@ms]` (press and
  hold, 600 ms unless said) and `--fill <css>=<text>` (type into it), all
  repeatable. They join `--click` in one list, and they act in the order
  they are given. A click, a context click, a hover, a long press and a key
  (`--press`) are each followed by a 400 ms pause, so the menu or control they
  open is open in the picture and for the next step. Nothing moves the pointer
  between the steps of a kept browser: what a hover showed stays shown until
  another step moves it. `--fill` splits at its first `=`, so a selector holds none.
  The text is read from the command line like any flag's value: type no secret
  into it. A result that does not answer `acted` with one entry per action is
  refused (exit 1, no path). `clicked` is not an answer for mixed action kinds.
- `--eval <js>` (run it in the page; its value comes back as an `eval` line),
  `--upload <css>=<file>` (choose the file in that file input) and `--press
  <key>` (a Playwright key name — `Enter`, `Escape`, `Meta+K` — pressed on the
  page, no selector), all repeatable, join the same list: the eight act in the
  order they are given. `--eval-file <path>` is `--eval` with the file's text,
  read by mc (refused when unreadable), so a long probe needs no shell
  quoting; it keeps its place in the order. `--upload` splits at its first
  `=`, as `--fill` does; the file is resolved against the current directory and
  refused when it does not exist (`mc: --upload: no file at <path>`).
- `--timeout <s>`, whole seconds 1 to 120 (else `mc: --timeout is whole
  seconds, 1 to 120`, exit 2): how long each wait and each action may take —
  every acting flag, `--wait-for` among them — not the whole shot. Without it the
  script's own 10 s stands. mc lets the script run `max(180 s, 60 s + 4 ×
  timeout × (1 + actions))`, so a long wait is not killed by mc first.

The request gains `safe_area`, `scroll`, `measure`, `onboarding`,
`click`, `actions` and `timeout_ms`, after `out`; a capture result gains
`safe_area` and, when asked, `measure`.

## What comes back (2026-10-24)

Measured on 2026-10-24 from the transcripts of three sessions in ten days: a
session left `mc shot` for Claude in Chrome every time `mc shot` could not
answer, and then spent one model turn per browser action. One needed to run
JavaScript in the page (a stacking chain, a hit test, a live CSS change);
another waited on a setup longer than the fixed 10 s, so two shots failed with
`.hero-card__actions was not visible within 10 s`, and its CSV import needed a
file chooser. Martin: "alla felmeddelanden ska komma tillbaka direkt". So
`--eval`, `--upload`, `--press` and `--timeout` above, and everything the shot
met comes back in the same call, on stdout after the path, the URL and the
measure line (and the access line of a gated target), in this order, each line
scrubbed:

```
error  <kind>  <text>[ ×<count>]
eval <n>  <json>
eval <n>  a function — it was returned, not called; write (async () => { … })() to run it
eval <n>  threw: <error>
failed  step <n> (<kind> <selector|key>): <error>
  here: <what is visible instead>
mc: warning — …
```

- **`error`**: one line per entry of the result's `errors`, `kind` one of
  `page`, `console`, `request`, `server`, `dialog`; ` ×<count>` when the same
  error came more than once. Each text is one line, cut at 300 characters. At
  most 20 lines, then `error  … <n> more — --json has them all`.
- **`eval`**: one line per entry of `evaluated`, `<n>` counting the `--eval`s
  from 1; the value as JSON on one line, cut at 4000 characters with `…
  (<bytes> bytes; --json has it whole)`. An eval whose value is itself a
  function was returned and never called: `--eval '() => document.title'`
  returns a function, `--eval '(() => document.title)()'` calls it. Its line
  is the `a function — …` one above, in place of the JSON, and the shot does
  not fail for it. A function inside a returned object is shown as the string
  `"[function]"`, as is an eval that returns that string.
- **`failed`**: the step that failed, counted from 1 over the acting flags,
  then `here:` when the script names what was visible instead. The picture is
  still taken and printed first — it is the page as it stood when the step
  failed.

`--json` prints the result whole, as before. **Exit codes**: 0 when nothing
failed, whatever `errors` holds — an app's console error is information, not a
failed shot; 1 when a step failed, an eval threw, or a gate did not hold; 2 for
a flag mc refuses. A `not-loaded` result prints `mc: the page did not load —
<reason>`; mc removes only the requested output, never a path supplied by the
result. For other `ok: false` results, mc prints `mc: <error>` on stderr
and then the result's `error` lines, so a page that crashed before the picture
still says why. With `--compare`, each side's access, `error`, `eval` and
`failed` lines come after the diff, each prefixed with its side (`here: ` or
`<ref>: `), so the first lines stay the files; a side exits as a single shot
would, and either side's 1 is the compare's (§ *Measuring a layout*,
`--compare`).

## Recording a scene file

`mc shot dev /app --video demo.json --out demo.mp4` starts a headless Chromium
run, not a kept session. It uses the same [worktree, server and
sign-in](#worktree-server-and-sign-in) rules as a still shot, including the
managed dev account by default and prod-only `--me`. It needs no Mac and
does not replace a browser-window recording of Google sign-in. Use a
stable starting state for repeatable flows: the file replays the same
steps in order, but it does not undo writes to the app, and measured scene
times can vary.

```json
{
  "viewport": "1920x1080",
  "theme": "light",
  "locale": "en-US",
  "scenes": [
    { "caption": "Start in Memoro", "steps": [], "hold": 3 },
    { "caption": "Open the inbox", "goto": "/app/inbox", "steps": [], "hold": 3 },
    { "caption": "Return to the app home", "goto": "/app", "steps": [], "hold": 3 }
  ]
}
```

- `viewport` takes the same name or size as `--viewport` and defaults to
  `1920x1080`. The output dimensions are the viewport's width and height,
  not multiplied by its device pixel ratio. `theme` is `light` (the default)
  or `dark`. Omit `locale` to leave the app's language unchanged.
- `scenes` is a non-empty list. Each scene needs a non-blank `caption` and a
  `steps` list, which can be empty. Write steps as alternating flag and
  value strings, for example `["--fill", "input[name=title]=Demo", "--press",
  "Enter"]`. The acting flags are `--click`, `--context-click`, `--hover`,
  `--long-press`, `--fill`, `--eval`, `--eval-file`, `--upload`, `--press`
  and `--wait-for`. Relative paths for the scene file, eval files and uploads
  are resolved from the caller's working directory.
- In each scene, an optional `goto` navigates to a path under `/app` before
  the steps. After them, an optional `visible` waits for a selector as
  `--wait-for` does, then `hold` keeps the scene on screen for 0 to 30 seconds
  (default 2; fractions are allowed).

mc validates the file before starting a server or signing in. It exits 2
on the first problem, with one line naming the file and, where applicable,
the one-based scene and step, for example `mc: demo.json: scene 2, step 3:
--hoover is not an acting flag`. Stray values and missing flag values are
also rejected. `--video` refuses public targets, `--keep`, `--compare`, `--set`,
`--list`, `--el`, `--shell`, `--full`, `--scroll`, `--measure`, `--json`,
`--viewport`, `--theme`, `--locale` and all command-line acting flags. The
refusal names the conflict and exits 2. `--out` must end in `.mp4`; the
only accepted caption switch is `--captions burn`, and only with `--video`.

The script reports each completed scene on stderr, for example
`scene 2/5  Archive one  4.1 s`. A playback failure stops the run, discards
the recording and exits 1. Errors identify the scene and what failed, such
as `mc: scene 3 (Archive one), step 2: <error>`.

### Video outputs

For `--out demo.mp4`, the three files share a directory and name stem:

| File | Contents |
|---|---|
| `demo.mp4` | Silent H.264 video at the viewport size, with `yuv420p` pixels and fast start. mc keeps the measured scene span from the end of the WebM so the readiness lead-in is not part of the export. |
| `demo.chapters.txt` | One YouTube-style `m:ss caption` line per scene. The first starts at `0:00`; later starts are rounded down to whole seconds. |
| `demo.srt` | One numbered subtitle cue per scene, covering its measured start to end with millisecond timestamps. |

`ffmpeg` on PATH must support `libx264`. With `--captions burn`, it also
needs the `subtitles` filter. Burning adds white captions (36 px at 1080
lines) on a bottom band of 60%-opaque black, without changing either
sidecar. Captions are not burned by default.

On success mc removes the intermediate WebM, prints only the MP4 path on
stdout, and reports the dimensions, duration and scene count on stderr
(`mc: video — 1920×1080, 0:42, 5 scenes`). `--open` opens the MP4. If
`ffmpeg` is missing, mc exits 1 with
`mc: ffmpeg is needed to make the MP4 — the WebM is kept at <path>`.
A conversion failure also exits 1 without leaving a partial MP4 at the
requested path. The WebM and the two sidecars remain alongside it.

## A kept browser

A shot opens one browser and closes it in the same call. A session that cannot
foresee every step then signs in again, navigates again and repeats every
earlier action on each call, and loses what the page held in memory (an
unlocked vault, typed text). Measured 2026-10-24: vault's planning session
drove Claude in Chrome for 58 calls through setup → unlock → add entry →
search → import, and ran `mc shot` in between only to get the dev server
restarted after its edits. Martin: "det är viktigt att mc shot också hela tiden
kan stegas vidare på ett enkelt sätt, om nu inte modellen kan förutse alla
stegen redan från början. Alla felmeddelanden ska komma tillbaka direkt." So a
browser can be kept, and stepped one call at a time:

```
mc shot <dev|prod> <target> --keep [shot flags]
mc shot next [<id>] [--any-worktree] [--click …]… [--context-click …]… [--hover …]…
        [--long-press …]… [--fill …]… [--eval …|--eval-file …]… [--upload …]…
        [--press …]… [--wait-for <css>] [--scroll …] [--measure …]
        [--el <css>|--shell …] [--full] [--timeout <s>]
        [--goto <path|target>|--reload] [--no-shot] [--out <file.png>] [--json] [--open]
mc shot close [<id>|--all] [--any-worktree]
mc shot sessions
```

For example:

```
mc shot dev /app/tools/vault --keep --fill 'input[name=setupPassword]=…' --click 'text=Create Vault' --timeout 30
mc shot next --click 'text=New entry' --eval 'document.activeElement.name'
```

- **`--keep`** is a shot whose request has `mode: "session"` and `socket`. The
  script answers the first capture as a shot does, and mc prints exactly what a
  shot prints, then `mc: kept as <id> — mc shot next <id> [--click …] [--eval …]
  …; mc shot close <id>` on stdout (with `--json`, the object carries `kept`
  instead). It is refused with `--compare`: `--keep` keeps one browser and
  `--compare` runs two. The script is spawned as `mc dev open --open` spawns
  one (`spawnDetached` in [`src/mc/shot.js`](../../src/mc/shot.js)), its stderr
  to the session's log, and the request directory goes once the first line is
  read. A first answer of `ok: false` ends the process and keeps nothing.
- **Which browser.** `next` and `close` without an id never act on another
  worktree's browser when you stand in a memoro worktree (a git worktree with
  `.mc/shot.json`; `shotWorktree` marks it `standing`). There they take the
  most recently used live session of that worktree, else its most recent dead
  one, which then says it has ended. When that worktree keeps none, they exit 2,
  send nothing, and list the sessions kept elsewhere, live or dead, by id and
  worktree:

  ```
  mc: no browser is kept for this worktree (…/exceptions-end/memoro) — s3 (study-hub/memoro) belongs to another; start one with mc shot dev … --keep, or name s3 with --any-worktree
  ```

  With several elsewhere the same line says `these belong to other worktrees:
  s3 (…), s4 (…)` and `name one with --any-worktree`; with none anywhere it
  ends at the `--keep` advice. A caller anywhere else (memoro-cli, `~/mc`)
  takes the shared checkout's latest session, else the only kept session,
  else the only live one; with several live and none of the shared checkout's,
  it exits 2 and names them, and with none it exits 1. An explicit id of
  a session whose worktree is not the one you stand in is refused by `next` and
  `close` alike with exit 2 (`<id> is a browser of <path>, and this is <path> —
  add --any-worktree to use it from here`), unless `--any-worktree` says to
  use it from here. `--any-worktree` without an id changes nothing: an id-less
  call stays in its worktree.
- **`next`** is one step on that page. Its answer prints
  exactly as a shot's — path, URL, measure, access, `error`, `eval`, `failed`
  and warning lines, the same exit codes — so a session reads every step the
  same way; every error since the previous step comes back with it. `--goto`
  goes to a path or a declared target inside the app, as a capture navigates;
  `--reload` loads the current URL again; `--no-shot` answers without a
  picture, so there is no path line and the URL comes first. Without `--out`
  the file is named as a shot's with `-<id>-<step>` after the target. Without
  `--out`, a default name carries milliseconds and four random hex digits, so
  two shots in one second do not overwrite each other. **A failed
  step leaves the page where it stood**: the next call continues from there.
  **A kept browser keeps the viewport it was started with**: `next` takes no
  `--viewport` (exit 2), so another size is another browser, started with
  `--keep`.
- **`close`** asks the session to close, waits up to 5 s for its process to
  leave, else ends its process group, and removes its files. `close --all`
  ends every kept browser, whichever worktree it belongs to. **`sessions`**
  prints one line per live session — `<id>  <where> <target>
  <parent>/<basename>  <viewport>  idle <n> min`, for example `s3  dev
  /app/hub  study-hub/memoro  desktop  idle 4 min`, the worktree named by its
  parent directory and its own, since every memoro goal's worktree is called
  `memoro` — and removes the files of dead ones.
- **At most four** are live. A fifth `--keep` closes the longest idle one first
  and says so on stderr. The id is `s<n>`, the lowest number no record holds. A
  `--keep` takes it before it deletes or launches anything: `<id>.json` is
  created exclusively (`wx`) as a placeholder owned by that mc process, so two
  keeps started together get two ids. A placeholder whose owner is gone is
  reclaimed, under `<id>.lock`. The sweep of dead records takes the same lock and
  removes a record only while its file still carries the `nonce` the sweep read,
  so a newcomer that took the id in between keeps its files. A lock nobody holds
  that does not parse and is a minute old is cleared. Once its browser has
  started, the placeholder carries its `pid`: if the mc that kept it is then gone
  while the browser lives, the id stays taken and `sessions` names the browser as
  orphaned, with its pid. mc does not close it. A step reads the session file's `nonce`,
  `owner_pid` and `pid` before it sends and again before it records; a file that
  changed refuses the step, so a newcomer's session is never overwritten.

### The session file and the socket

Both live in `~/.memoro/mc/shots/sessions/` (`mcHome()/shots/sessions`), mode
0700. `<id>.json` is mode 0600:

```
{ id, pid, owner_pid, nonce, socket, log, where, worktree, account, target,
  viewport, base_url, server_id, started, last_used, steps, sign_in_path? }
```

`owner_pid` is the mc process that launched the browser; `nonce` is a random
identity of this session, so a step can tell it has been taken over.

`steps` counts the steps sent; `sign_in_path` is a dev session's `/dev/login`
path, which holds no secret. Neither file carries a token, a cookie or a prod
sign-in URL: those reach the script once, in the request file, which is gone
before the session file is written. `<id>.sock` is the script's unix socket;
mc narrows it to 0600 once it exists. `<id>.log` is the script's stderr.

On the socket, one JSON line goes each way per connection. mc sends a step:

```
{ step, actions, scroll, measure, element, shell, full_page, out,
  goto, reload, shot, timeout_ms, rebase? }
```

`step` counts from 1; `actions` is the acting flags in argv order, as a
capture's; `goto` is `{ path }` or `{ name }`, as a capture's `target`; `out` is
null when `shot` is false. The script answers one capture result line, as a
shot's result. `{ close: true }` asks it to close; it answers a line and
exits. Every read has a timeout — a step's as `runCapture`'s, from
`timeout_ms`; a close's 5 s — so a dead session is never a hang.

### A dead session

`next` on a session whose process is gone, or whose socket refuses or closes
without an answer, prints one line and exits 1: `mc: <id> has ended (<the last
line of its log>) — start again with mc shot <where> <target> --keep`, and the
session's files go. A script ends itself when it has been idle long enough; how
long is memoro's capture script's to say (introduced by shot-session-capture), and mc
meets it as a dead session.

### Rebasing after an edit

Before each step of a dev session, `next` runs `ensureAppServer` for the
session's worktree, as a shot does: a server whose tree moved or was edited is
started over. When the server's id or URL is no longer the session's, the step
carries `rebase: { base_url, sign_in }` — the new base URL and the dev
`/dev/login` URL — and the script signs in again and opens the page it stood on
there, answering `rebased` (`true` or `{ path }`). mc writes the new
`base_url` and `server_id` to the session file and prints, after the result,
`mc: the tree was edited, so the server restarted — the page was opened again at
<path>; what it held in memory is gone`. A script that does not answer
`rebased` gets a warning instead, and the next step tries again. Prod never
rebases: production has one server.

## mc dev open and mc dev surfaces

They read the same `.mc/shot.json` as `mc shot`, choose the worktree the same
way (`shotWorktree`: the one you stand in when it has `.mc/shot.json`, else the
shared checkout; `--here` forces the first), and start or restart its server
through the same `ensureAppServer`.

```sh
mc dev surfaces [--here] [--json]
mc dev open <surface> [--account <name>] [--onboarding] [--here] [--json]
mc dev open <surface> --open [--viewport <v>] [--theme light|dark] [--locale <code>] [--safe-area <t,r,b,l>|0]
```

`mc dev surfaces` starts no server. It prints one line per declared target —
name, path, summary (`-` when there is none) — then a blank line and
`accounts: seeded (done, fresh) · new (done, fresh)`, the default first.
`--json` is `{ schema_version, worktree, surfaces: [{ name, path, summary,
window, scroller, chrome, measure, onboarding }], accounts, default_account }`,
with `measure` as the declared names `--measure @<name>` takes.

`mc dev open <surface>` takes a declared name or a path under `/app`. The
surface and the account are resolved before any server, so a wrong word costs
nothing. Then it prints one line on stdout:

```
http://127.0.0.1:8920/dev/login?account=new&ready=1&next=%2Fapp%2Fassistant  new/done  my-branch @ 1025664171
```

— the URL that signs in as the account in its onboarding state and lands on
the surface (`next`), the account and state, and the tree served. A target that
opens a window by clicking adds `then click: <selector> → <selector>`: the
clicks a person or a browser tool makes after landing. A `fresh` state says on
stderr that the URL reseeds the account each time it is opened. `--json` is
`{ url, account, onboarding, surface, served, then }`.

**`--open`** hands memoro's capture script a request in mode `open` — the URL
above as `sign_in`, the target, the viewport, theme, locale and safe area —
and the script leaves a headed browser on the surface. mc spawns it detached,
its stderr to `~/.memoro/mc/shots/open-<YYYYMMDD-HHMMSS>.log`, reads its stdout
until the first result line, and lets go: the request file is removed, the
same one line is printed, and the browser lives until its window is closed.
A script that exits first, or has not answered in 150 s, is an error naming the
log. `--viewport`, `--theme`, `--locale` and `--safe-area` are for `--open`
only (a URL has no viewport); `--open` is refused on a Linux machine with no
display.

A layout question is two calls: look, then measure.

```sh
mc dev open assistant --viewport iphone --open
mc shot dev assistant --viewport iphone --scroll @end --measure @layout
```

## Worktree, server and sign-in

The worktree is the one you stand in when it is a memoro worktree (it has
`.mc/shot.json`); elsewhere it is the shared memoro checkout
(`sharedWorktree`). `--here` still names the one you stand in explicitly.
Any git worktree path and local branch works, including a nested cwd; this
selection is not subject to `--compare` path restrictions.
Until 2026-10-15 the shared checkout was the default everywhere, so a session
on its own branch photographed `main` unless it remembered `--here`.

`--main` is the other question: how the app looks *now*, on main, from any
worktree. It serves the shared checkout's server — `mc shot dev --main <target>`
— which `mc test dev` already uses by default. Without it, a worktree's own
change is what you see. The shared checkout's server is mc's standing one: it is
never stopped as a stale holder, it does not count against `MC_DEV_MAX_SERVERS`,
and when mc finds it gone the next request starts it again (`mc dev status`
marks it `(main)`). When mc has not used it for `MC_DEV_MAIN_IDLE_SECONDS` (60)
and the checkout's HEAD has moved past what it was built from, the next request
fast-forwards the checkout to `origin/main` — only when it is clean and on
`main`; nothing else in mc fast-forwards `~/mc/self/memoro` — and restarts the
server before serving. A server that a kept browser stepped on in the last 60 s,
or that mc used within the idle window, is not restarted: it is served as it is,
and the answer says what it serves against the checkout. A kept browser restarted
after that is rebased, as a dev session is after an edit.

The dev server is `ensureAppServer`'s, and it is started over when its tree
moved (`builtFromMoved`) **or when a file git reports as changed or new was
written after the server started** (`editedSince`): workerd reads the tree
once, so an uncommitted fix was invisible until someone restarted the server
by hand. mc then prints, on stderr, `mc: serving <worktree> — <branch> @
<commit> on <url>`, and `--json` carries it as `served` — the evidence that
the picture is of the tree you mean, which a port never was. mc reads `.mc/shot.json` from it, plus `.mc/test.json`
through `readDeclaration`. A memoro without `.mc/shot.json` gets the error
`memoro has no .mc/shot.json at <worktree> — it comes with memoro's shot-capture project`.

| Case | Base URL | `account` | `sign_in` |
|---|---|---|---|
| `dev` | the app tier, started if it is down, through `ensureAppServer` — the same function `mc test dev` calls | the table's `default_account` (`seeded`), or `--account <name>` | `{ kind: "url", url: "<base><path>" }`, where the path is the `accounts` table's entry for the account and state |
| `prod` | `.mc/test.json` `environments.prod.base_url` | `seeded` | `{ kind: "url", url: "<base><account.route>/<token>" }`, with the token from `tokenFor` (environment, then keychain) |
| `prod --me` | the same; shot tokens require `https://meetmemoro.app` | `me` | `{ kind: "session", cookie }`, from a [shot-token exchange or the legacy keychain cookie](#what---me-can-and-cannot-do) |
| public target (dev or prod) | the same base URL | none | `{ kind: "none" }` — no `/dev/login`, no token, no session is read or built |

When the token is missing, mc says `no test-account token — printf %s <token> | mc test token --set`.
This exits 1. Personal shot sign-in errors are listed below.

## The interface to memoro

mc runs `.mc/shot.json` `argv` with `cwd` set to the memoro worktree and
`MEMORO_SHOT_REQUEST=<path>` in the environment. The request is a JSON file,
mode 0600, in a fresh `mkdtemp` directory, and it is removed in a `finally`. It
is where the capture script receives the test-account sign-in URL or the
personal shot cookie. The long-lived shot bearer is never passed to the
script. Before capture, mc removes the test-account variables
(`account.token_env` and `account.url_env`) and `MEMORO_SHOT_TOKEN` and
`MEMORO_SHOT_SESSION` from the script's environment. Capture mode sends
`mode`, `base_url`, `account`, `sign_in`, `target`, `element`, `shell`, `full_page`, `viewport`,
`theme`, `locale` and `out`. Login mode sends `mode`, `base_url`, `account` and
`profile_dir`. Capture requests may include boolean `allow_unsettled`; absent
means false. The policy persists in a kept capture and its steps and rebase.
The request shape is the capture protocol described here.
For a public target the request carries `sign_in: { kind: "none" }`, no
`account` field at all, `locale: null` and `target: { name }`; memoro accepts
`none` only for a target it declares `"public": true`, and refuses a public
target with any other sign-in or in `open`, `session` or `video` mode. For an
accepted public target the script skips sign-in and locale and theme injection (it imports nothing into
the page), loads the page's own URL and waits for `load`,
`document.readyState === "complete"`, the fonts and the target's `settled`
(else `body`). A public target is ready when it is hydrated, and the page
itself says so: memoro's landing pages set `data-hydrated` on `<html>` once
their first translation has applied and `lang` is written (`markHydrated` in
`public/js/i18n.js`, called once by `public/js/landing/index.js`), and
`.mc/shot.json` declares `settled: "html[data-hydrated]"` for `/sv`, `/en` and
`/da`. A `settled` the page met is the picture's moment; only a `settled` of
`body`, which says nothing about the page, or one not met within the wait
(a warning) is followed by a 300 ms pause. A page that answers 400 or more is the failure
`{ ok: false, code: "public-page", error: "<path> answered <status>" }`, never
a picture.

Capture mode also sends `click` and `actions`. `actions` is every acting flag in
the order given, one object each: `{ kind, selector }`, with `text` on a `fill`
and `ms` on a `long-press`; `kind` is `click`, `context-click`, `hover`,
`long-press` or `fill`. `click` is the same selectors when every action is a plain click, and
`null` when one is not. A result answers `acted`, one entry per action,
whatever their kinds. An older script may answer `clicked`, one entry per click,
for an all-click request. If it answers neither `acted`, `clicked` nor `failed`,
mc says that the installed mc does not understand the result from the worktree's
capture script; it does not claim that the action was unsupported. A receipt
with too few entries is refused as incomplete.

Three more kinds: `{ kind: "eval", script }`, `{ kind: "upload", selector, file }`
(`file` an absolute path) and `{ kind: "press", key }` (no selector). Each makes
`click` null. After `actions` comes `timeout_ms`: milliseconds each wait and
action may take, or `null` for the script's own 10 s. A capture result may
carry `errors` (`[{ kind, text, count? }]`, `kind` one of `page`, `console`,
`request`, `server`, `dialog`), `evaluated` (`[{ value }]` or `[{ error }]`,
one per eval action, in order; a `value` that is itself a function is the typed
value `{ "$type": "function" }`, a function nested in it the string
`"[function]"`) and `failed` (`{ step, kind, selector?, key?,
error, here? }`, `step` counted from 1). A result with `failed` is not asked for
a full `acted`: the steps after the failed one were not done, and the `failed`
line says so. An eval whose `evaluated` entry has `error` keeps its `eval <n>
threw:` line and makes the command exit 1. A failure result (`ok: false`) may
carry `errors` too. The
capture implementation lives in memoro, not in this repository.

Video mode sends `mode: "video"`, a resolved viewport, an absolute `out`
ending in `.webm`, and `scenes`: a non-empty ordered list of `{ caption,
actions, hold, goto?, visible? }`. The CLI translates the file's `steps`
to action objects (including `{ kind: "wait-for", selector }`) and supplies
the hold default. memoro [records the scenes in one signed-in
page](https://github.com/martinforsberg81/memoro/blob/main/docs/technical/testing.md#recording-browser-evidence)
and returns `{ ok: true, mode: "video", file, scenes: [{ caption, start,
end }] }` on success. mc checks that `file` matches `out`, the captions
match in order, and the times are finite and non-overlapping, starting at
zero. The capture timeout for video includes each scene's actions, waits,
navigation and hold, rather than using the still-shot budget alone.

The script's stderr goes straight to your terminal, so you see its progress.
mc reads stdout, and the last non-empty line there must be the one result
object: `{ ok: true, file, url, subject, selector, width, height, warnings }`
for a capture, `{ ok: true, session }` for a login, or
`{ ok: false, code, error }`; video success has the shape above. An ordinary
capture times out after 180 s, or longer with
`--timeout` (§ *Measuring a layout*). mc reports an error,
with the script's exit code in it, when the last line does not parse, when there
is no result line, or when the run times out. On `ok: false`, mc prints
`mc: <error>` and exits 1. If the code is `not-signed-in` and the account is
`me`, it adds a second line: `mc shot login prod`. `app-not-ready` means the
sign-in was not refused (`/api/boot` answered something other than 401 or 403)
and the app did not show in its wait; the message gives the status and the
seconds. mc says so in one line and gives no login hint. A browser login runs
up to 390 s (`LOGIN_TIMEOUT_MS`); an ordinary shot keeps 180 s. mc scrubs
known credentials from the capture results it prints.

## Where the file goes

`--out` is resolved against the current directory. It must end in `.png` for
a still shot or `.mp4` for a video, and mc creates its directory. Without
`--out` the file goes to
`~/.memoro/mc/shots/` (`mcHome()/shots`), named in local time:

```
<YYYYMMDD-HHMMSS>-<mmm>-<xxxx>-<dev|prod>[-me]-<target>[-<shell>|-el]-<viewport>[-<theme>].png
(`<mmm>` the milliseconds, `<xxxx>` four random hex digits; `--out` names its own file)
```

Video uses the same naming scheme with `.mp4` and the scene file's viewport
and theme. The `.chapters.txt`, `.srt` and any retained `.webm` use the same
stem. [`mc tidy`](mc-tidy.md) sweeps these files and PNGs in the default
directory after 72 hours. A screenshot a goal's review must keep is written
with `--out` under the goal's directory (`mc-goals.md`,
*The verdict, the rounds and the tripped areas*).

`<target>` is the target name, or the path as a slug (`/app/people` →
`app-people`, `/app/` → `app`), and `<viewport>` is the name or `WxH`. Nothing
in the name comes from a secret.

## What `--me` can and cannot do

`mc shot login prod` prints a code and an approval link; it does not open a
browser. Open the link on any device where you are signed in to Memoro.
Check the account, *Client* `mc shot`, and the matching code, then press
**Allow** within ten minutes. mc stores the 30-day token in the keychain as
`MEMORO_SHOT_TOKEN` without printing it. **Deny** ends the request with
`mc: the sign-in was denied — nothing was stored`. This uses the shared device
flow without changing how `mc vault` signs in.

Each new `mc shot prod <target> --me` run exchanges the token with
`POST /api/auth/shot-session` for a fresh, non-renewable one-hour
`memoro_session` cookie. Only the cookie goes to the capture script. The
code flow, exchange and revoke go to `https://meetmemoro.app` without
following redirects. Code login requires a `401` from an unauthenticated
POST to the exchange route before requesting a code, so an older deployment
cannot issue a general device token in its place.

The legacy sign-in still works if production does not have the exchange
route. `mc shot login prod --browser` runs the script in login mode, opening
Chrome for Google or Apple sign-in on a profile directory made for that one
login: a fresh `mkdtemp` directory (`mc-shot-profile-*` in the system's
temporary directory, mode 0700), removed when the script returns — with a
session, with a refusal, without a result, or at the 390 s timeout. mc holds
`SIGINT`, `SIGTERM` and `SIGHUP` while the script runs, so Ctrl-C ends the
script, the profile is removed, and the signal then ends mc as it would have,
with nothing stored. A signal sent to mc alone waits the same way for the
script to return, at most the timeout. No browser profile is kept between
logins; what is kept is the session, in the keychain. If Google refuses the
automated browser, the
standalone `--paste` option reads the cookie value on stdin (from
meetmemoro.app in Chrome DevTools → Application → Cookies), trims it and
strips a leading `memoro_session=`. Both options store the cookie as
`MEMORO_SHOT_SESSION`. mc uses this entry if there is no shot token or if
the exchange returns `404`. It does not fall back on `401`: sign in by code
again. A rejected legacy cookie reports `not-signed-in`.

Sign-in failures exit 1:

| Case | Message |
|---|---|
| Neither credential is stored | `mc: you are not signed in for shots — mc shot login prod` |
| Exchange returns `401` | `mc: your shot token is no longer accepted — mc shot login prod` |
| Route returns `404` at code login, or at exchange with no legacy cookie | `mc: production does not have shot sessions yet — use mc shot login prod --browser until memoro is deployed` |

`mc shot logout prod` posts to `/api/auth/shot-session/revoke` before deleting
both keychain entries. A successful response or `401` lets mc clear the
entries; other revoke failures keep them so you can retry logout. With only
a legacy cookie stored, logout forgets it locally without ending the
underlying browser session.

There is no `--me` on a dev server. A local server has only the managed accounts
that `/dev/login` offers, and `mc shot dev` uses the table's default account
unless `--account` names another one.

## Out of scope

The capture script, the targets and the selectors belong to memoro. Also out of
scope: visual diffing, capturing every target in one run, and sending the file
anywhere but the local disk.
