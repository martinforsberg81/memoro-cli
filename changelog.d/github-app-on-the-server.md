section: Added

- **`mc gh-app on`: git and `gh` can sign in as the GitHub App.** The token lasts
  an hour and is fetched at each call with the key in `~/.memoro/github-app/`.
  `~/.local/bin/gh` and git's helper for github.com are pointed at it, and
  `mc gh-app off` puts both back. Until the switch is turned on, this machine's
  own login is used. While it is on, a pull request, a comment and the squash
  commit on main are the app's, with the author of its commits as co-author.
