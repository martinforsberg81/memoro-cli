section: Fixed

- **A red that an earlier repair on `production` already holds no longer ends the
  move.** Reds are measured at the moved commit, and one repair can hold several.
  A session given such a red changed nothing, was counted as failed, and the second
  one ended the move and the deploy on it (2026-12-25: #17306 had repaired
  `postgres-binding.test.js`). It is now recorded as repaired at that head, and the
  move's own run of the reds decides.
