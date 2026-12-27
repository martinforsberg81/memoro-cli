section: Changed

- `mc legal` runs again. Any session can ask `mc legal help "<question>"` whether a legal text is needed and `mc legal review <name>…` whether a short one is right in its build; the page `tasks/legal-texts.md` says how each kind is handled. `mc legal check` and its receipts are gone.
- `mc publish` runs the `publish_check` a repository names in its `.mc/test.json` before it pushes, and stops when it refuses; a bare `mc gate` prints what it says.
