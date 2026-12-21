section: Fixed

- **A programme waits for its desk acts before it is archived.** A
  programme's record now carries the desk acts its End needs after the build
  (a production release, a purge, a migration): `mc programs act <programme>
  add --text "…"` declares one, `done <n> --evidence "…"` and `drop <n>
  --reason "…"` close it. The runner's archive turn, `mc programs archive`
  and every write of `done` refuse while an act is open, and `state ready`
  asks for the acts first (`--no-acts` for an order with none). `list` shows
  `acts open <k>`, `show` prints the acts and the desk opening names
  programmes waiting for one. Tidy rule E now keeps every loose file under an
  `evidence/` directory, not only pictures and sound; a named tree there
  still goes whole. french-levels was archived before its production
  release and its 166 narrations were tidied away (Martin, 2026-12-21).
