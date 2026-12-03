section: Changed

- **The desk's Claude sessions start in acceptEdits, not bypassPermissions.**
  `mc martin --new --bg` was refused: Claude starts a background session in
  bypassPermissions only after its disclaimer has been accepted interactively.
  The fault was auto mode's classifier, not prompts, so the desk now gets the
  same acceptEdits as every other interactive launch; with Bash allowed in
  `~/.claude/settings.json`, nothing is stopped.
