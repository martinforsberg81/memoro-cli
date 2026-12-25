section: Changed

- **Main is moved to `production` once a day, at 02, and when asked.** It was four
  times a day (Martin, 2026-12-25: "Jo, en flytt per dygn, kl. 02."). `mc deploy
  --move` makes a move and ships nothing.
- **`mc deploy` has two choices.** Plain, it ships what `production` holds and takes
  nothing from main; a version not tested is tested and repaired there first.
  `mc deploy --from-main` copies main there first and replaces `--newest`. A red
  check after a deploy is repaired on what `production` holds, without main.
