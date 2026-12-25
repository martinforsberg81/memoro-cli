section: Changed

- **`mc legal` is the desk's tool, and nothing in it runs by itself.** The runner no longer prepares legal cases in
  headless steps, and a reading no longer opens new cases from what it sees in the rest of the service: on
  2026-12-25 three reported needs became 187 cases that way, none finished. A need now waits for the desk. The
  desk writes the English original with its ground (`mc legal write`, refused while a quoted passage, a file or a
  unit's ground does not stand), has it read once by a separate session (`mc legal read`), takes or declines each
  objection (`mc legal answer`), translates (`mc legal translate`) and shows Martin the page (`mc legal page`) in
  the conversation; `mc legal approve --words` records his approval. A round has three readings. The runner only
  retries an approved case's pull request.
