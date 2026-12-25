section: Fixed

- **A start's disk lease is released even when the runner lock is busy.** The release was tried once and
  threw when another process held the lock. The lease then stayed with the live runner, and every lane
  waited on `disk-busy`: on 2026-12-25 no session started from 03:37Z until the desk cleared it after 07:07Z.
  The release no longer throws and is tried again every ten seconds until it is written.
