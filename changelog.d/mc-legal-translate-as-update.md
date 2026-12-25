section: Changed

- **`mc legal translate` changes only what the English changed.** A unit that replaces a text the app already shows
  is handed to memoro's translation runtime with that text's wording in each language, so an edit to one sentence
  of a long text keeps the rest of its approved Swedish and Danish. Before, the whole unit was translated from
  nothing.
