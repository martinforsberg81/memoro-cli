section: Fixed

- **A refused Claude background launch says why.** `mc martin --new --bg`
  answered only `Claude background launch did not exit successfully (status
  1)`; Claude's own line (`--bg with bypassPermissions requires accepting the
  disclaimer first…`) was dropped. The refusal now carries Claude's last
  stderr line.
