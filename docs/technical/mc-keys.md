# Script credentials: `mc keys`

`mc keys run <script> [args…]` runs a trusted Node `.js`, `.mjs` or `.cjs`
script. `mc keys list` prints the names in the shared dotenv source and never
prints values. The default source is `~/mc/self/memoro/.dev.vars`, resolved
from the host's `HOME`, not the working directory. Set `MC_KEYS_FILE` to use
an alternate source (for example, an isolated test fixture). There is no
implicit search or fallback to other dotenv files.

`mc keys serve <command> [args…]` supervises a trusted server command through
the same runner. It launches argv directly with `shell: false`, using the
same dotenv parsing, environment scrubbing, audit, output filtering, exit
status and signal forwarding as `run`. Every dev server mc starts, including
the static tier, goes through `serve`; measuring and taking screenshots are
activities against that dev server. Server commands and their dependencies
are trusted with all delivered entries, just as Node scripts are.

The runner also supplies `MC_KEYS_NAMES`, a JSON array of delivered names,
never values. A server adapter can use those names to map its inherited
values into Worker bindings without discovering, parsing or copying a dotenv
file. The source cannot set this runtime control. Existing servers retain
their startup environment; restart them to receive source changes.

The runner reads and parses the source as data; it never sources or evaluates
shell text. Blank lines, comments, `export NAME=value`, quoted values,
backslash escapes (including `\n` in double quotes), and unquoted inline
comments are supported. Duplicate names, malformed assignments, reserved
runtime names, and missing or unreadable files fail before the script starts.
Errors do not include values. All valid entries, less those the API switch withholds (below), are delivered in the child
environment on each invocation, including nonsecret identifiers and
configuration such as paths. Referenced private-key files are not opened. For ASC consumers, `ASC_PRIVATE_KEY_PATH` is delivered as an ordinary path value; the trusted ASC script reads and signs the file, or passes it through the existing altool interface and manages its altool symlink. Keys does not validate, resolve or take custody of that file.

## The API switch

mc has two API switches, apart from each other (Martin, 2026-12-25). `mc run
--billing <claude|codex> <on|off|first>` says whether mc's sessions may go over
to an API key when their plan is spent ([mc-run.md](mc-run.md), *Billing*).
`mc keys api <on|off>` says whether every other call mc makes gets the model
providers' keys, whoever starts it: a session the runner launched, the desk or
a person. `mc keys api` alone prints it, and so does `mc run --billing`.

No build, review or acceptance needs it on: development runs on the plans
(Martin, 2026-12-26), and a part is accepted with the model's answers given.

It is off until Martin turns it on, and off when its file does not read. It is
stored as `calls` in `~/mc/runner/billing.json`. A headless session may read
it, never set it. While it is off:

- `mc keys run` and `mc keys serve` start as usual, with every entry except
  the model providers' keys (`MODEL_API_KEY_NAMES` in
  `src/mc/runtime-secrets.js`: OpenAI, Anthropic, Google AI), and name on
  stderr the ones they held back. A script that needs no model runs
  unchanged; one that does stops on its missing key. A dev server serves the
  app, and its AI functions do not answer.

The switch is read at each start, so a server already running keeps the keys
it was given until it is restarted. Not covered: staging's own keys
(`STAGING_*`), the reader behind `mc ask` (`TYPESAFE_API_KEY`), Google's map,
speech and voice services, and a script run without `mc keys` that opens the
dotenv source itself.

## What a script is trusted with

This is deliberately a trusted-script interface, not a per-script permission
system. Any script and any dependency it loads can read every delivered entry
through `process.env`. There are no manifests, allowlists, source-closure
checks, origin/main requirements, or preload restrictions. Modified,
untracked and ordinary local or npm imports work. Missing names have normal
Node behavior (`process.env.NAME` is `undefined`); scripts must diagnose their
own required names. `run` supports Node scripts; `serve` accepts the trusted
server's executable and arguments, without evaluating shell text.

Credential delivery grants no approval or business authority. In particular, it does not approve an App Store submission, release or upload. The caller's existing consent, state and production/admin boundaries remain independent.

The child's inherited environment is copied after mc's runtime-secret
scrubbing; source values are added to that fresh copy. Runtime and executor
control names (including `PATH`, `HOME`, `NODE_*`, `MC_*`, and the other
reserved names) cannot be supplied by the dotenv file. Values are never put
in the parent/session environment, argv, or audit records. Names, never
values, are registered for future session environment scrubbing. The source
is reread on every invocation, so additions and changes take effect without
registration or restart. Arguments after the script pass through unchanged,
including `--help`; stdin remains closed. Child exit codes are preserved and
SIGINT/SIGTERM are forwarded to the child.

Both output streams pass through the existing byte-oriented filter. It
redacts nonempty delivered values and supported base64 representations,
including matches split across chunks. This is accidental-output protection,
not a sandbox: transformations, files, network traffic and other exfiltration
are not covered. Scripts and their dependencies are trusted with all source
entries. Same-user processes are not isolated and may inspect child process
environments. Stronger isolation requires a separate principal or sandbox.

`<mc home>/keys/runs.jsonl` records value-free start and exit events: script,
names given and names withheld, timestamps and exit status. `content_hash` is always `null`
because source verification does not occur. Script arguments and output are
not recorded. Failure to write the start event prevents launch; an interrupted
mc process may leave a start without an exit. The ordinary mc invocation log
also omits script arguments and flags.

`mc keys run`, `serve` and `list` read the dotenv source and no key store.
`mc keys billing` is apart from them: it keeps the two provider keys paid
sessions run on in this computer's key store and gives them to no script
([mc-run.md](mc-run.md)). Production/admin restrictions for headless sessions are
unchanged.
