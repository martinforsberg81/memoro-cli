section: Removed

- **The round of whole tests and the list of refused versions are gone.** An
  item still open for a round without a green version is closed with the reason;
  closed items and earlier deploy rows are still shown. A red suite or rehearsal
  no longer marks a version as refused: it is repaired on `production`, and a
  later deploy measures the version again. `--known-schedule-error` lists the
  error and no longer reports a version as "no longer refused". The desk's
  opening counts untested moves instead of rounds without green.
