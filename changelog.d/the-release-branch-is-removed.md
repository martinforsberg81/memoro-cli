section: Changed

- **The release branch is gone.**
  It was a second place where main's faults were repaired, merged back and explained. mc no
  longer repairs one, sweeps its head, merges it back or treats it apart in the merger, publish,
  the runner or tidy, and `mc deploy --drop-release` exits 2 and says so. Old rows of the deploy
  history still name their release branch, and closed release records stay on disk. A repair
  request still queued for a release is closed by the runner and never started.
