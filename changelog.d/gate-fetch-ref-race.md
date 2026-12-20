section: Fixed

- **A release full run fetches only its own branch.** An unrelated goal's
  concurrent remote-tracking ref update can no longer refuse that fetch. Gate
  rounds retry a concurrent old-ref-value mismatch once, without accepting
  an unsuccessful fetch or relaxing the exact release-head check.
