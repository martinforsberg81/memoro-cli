section: Added

- **`mc deploy` rehearses on staging before it touches production.** After the
  full run and the suites, the exact commit is deployed to staging — which is
  first made to stand where production stands — and checked. Only a green
  rehearsal goes on to production, with the container images it built. A red
  one goes to the same repair as a red suite, and `--accept-red` does not cover
  it; a red migration drops an open release and queues `rehearsal:<migration>`
  on main, and no deploy ships or cuts a release until that has landed. New:
  `mc deploy --rehearse` (ships nothing and cuts no release; the first green one
  makes the rehearsal bind), `--without-rehearsal "<reason>"` (a person's, past
  a rehearsal that could not run) and
  `--known-schedule-error "<schedule>: <task>" --reason`.
