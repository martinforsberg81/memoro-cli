section: Added

- **A finished build is held to what was approved.** `mc legal check <case>`, run in the build's memoro checkout,
  reads whether each statement of an approved text holds in the committed code and stores the receipt that
  memoro's `legal:gate` reads; a statement that does not hold stores nothing. The case's reading of the English
  original is now one fixed review with six checks, its approval record holds the statements and a hash of every
  text, and its pull request places the words only while the statements hold.
