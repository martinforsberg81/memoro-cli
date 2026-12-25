section: Changed

- **Main is moved to `production` on a schedule and for a deploy, tested once
  and repaired there.** A move starts at 02:00, 08:00, 14:00 and 20:00 Swedish
  time and for a typed deploy, runs one whole test, repairs each red on
  `production` and runs again, at most three runs; the repairs then go back to
  main. `mc deploy` ships a tested version, stands on a move in progress, and
  takes `--newest`. Before, rounds of whole tests repaired main while new
  landings arrived; no test starts a repair of memoro's main now, no sweep
  follows a landing, and `mc test memoro --full` and `--sweep` only measure.
