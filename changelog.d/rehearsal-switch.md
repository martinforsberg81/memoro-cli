section: Added

- **The rehearsal before production can be switched off.** `mc deploy
  --rehearsal off --reason "<why>"` turns it off for every deploy until
  `mc deploy --rehearsal on`; a person's only. It is also not run while
  staging lacks one of its own model keys. In both cases the deploy ships on
  the full run and the suites and says in one line why it was not rehearsed.
