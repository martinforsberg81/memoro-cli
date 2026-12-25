section: Fixed

- **A move after one that ended untested tests only what changed.** The whole test
  already made is kept: the next move runs its reds, what changed on main since and
  the rule check, instead of the whole suite again (Martin, 2026-12-25: "Men tester
  efter ändring ska enbart ta ändrade").
- **The run after repairs runs the red files.** It was given test names, which match
  no file of the plan, so a red the repairs' own selection did not reach was left
  out and the version could be called tested without it.
