section: Added
- **A desk act is closed with what was found.** `mc programs act <programme> done <n>` takes
  `--outcome holds|fails|unclear`, required for an act declared with `--good`. A result that fails
  says where the finding went and stops the acts that wait for it; an unclear one stays open with a
  new day to look again, once.
