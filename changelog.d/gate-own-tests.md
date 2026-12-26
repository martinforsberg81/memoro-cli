section: Changed

- **Before a merge only the change's own test files run.** Bare gates and merge
  rounds select the test files a change adds or modifies, and memoro's mandatory
  core. Tests that only import a changed source are left to the full run: on
  `production` for memoro, on main for memoro-cli.
