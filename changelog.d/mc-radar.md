section: Added

- **`mc radar` reads what changes outside.** Once a week the runner reads every
  provider's terms, sub-processor list and notices, and once a month the law in
  Sweden, Denmark and the EU, from the addresses in memoro's
  `docs/legal/sources.json`. Code compares each page with its last text; one
  Sonnet session, with web search and web fetch as its only tools, sorts the
  differences and searches for what no page announces. What may concern us is
  reported to `mc legal`, nearest date first and at most five a run. `mc radar`
  shows the last run, `mc radar run` reads now, `mc radar log --since <date>`
  prints every finding with its source and reason, and the desk's opening names
  an address unread for four weeks and findings that wait.
