section: Added

- A release can bring one check of its own: `mc deploy` runs the files under memoro's `tests/release-checks/` in the rehearsal and, once the release has shipped, opens one pull request removing those that were green. A file recorded green is not run again while that removal waits.
