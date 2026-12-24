section: Fixed

- **Tidy cleans while Docker runs, and no longer holds the runner for hours.**
  A plan reads every open file once instead of starting `lsof` per directory,
  and `lsof`'s warnings about Docker's own mounts no longer keep every
  candidate.
