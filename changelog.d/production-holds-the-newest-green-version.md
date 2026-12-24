section: Changed

- **`mc deploy` ships the newest green version of memoro, and waits for one when there is none.**
  It chased main's newest commit and overlooked a version about to be green, and every move of
  main started a whole test. Now memoro's whole test runs in rounds started at 02:00 Swedish
  time (made up until 06:00), by hand or by a typed deploy. mc moves the branch `production`
  forward to each green commit, and no pull request goes against it. With a green version that
  is not live, `mc deploy` prepares and ships it. Without one it joins or starts a round and the
  runner ships what that round makes green; `--stop-preparation` withdraws it. A version whose
  suites or rehearsal are red is never picked again. A deploy whose process is killed gets one repair
  and one retry like any other technical stop. `mc deploy --accept-red` is removed and no
  new release branch is cut.
