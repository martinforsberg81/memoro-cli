section: Added

- **`mc gh-app on`: git and `gh` can sign in as the GitHub App.** The token lasts
  an hour and is fetched at each call with the key in `~/.memoro/github-app/`.
  Until the switch is turned on, this machine's own login is used.
