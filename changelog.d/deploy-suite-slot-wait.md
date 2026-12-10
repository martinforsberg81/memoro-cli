section: Fixed

- **Keep deploy suites queued for a dev-server slot.** A full local pool no
  longer turns the interactive admission deadline into a deploy refusal.
  Preparation remains stoppable and keeps the existing host limits and
  exact-commit checks.
