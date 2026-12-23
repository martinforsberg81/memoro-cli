section: Added
- **A horizon can hold a follow-up.** `mc martin horizon act <slug>` takes `add`, `set`, `done` and
  `drop` as `mc programs act` does, for what hangs on more than one programme or outlives its own:
  `--after deploy:<programme>[,<programme>]` waits until every named programme is out, archived ones
  included. A horizon with a follow-up open is neither marked reached nor dropped.
