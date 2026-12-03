section: Changed

- **`mc martin` sessions run with no approval prompt or permission classifier.**
  A background desk session launched in Claude's auto mode had its classifier
  refuse a deploy and production acts Martin had ordered. A desk launch, new or
  resumed, now asks the adapter for `approval: 'never'`: Claude gets
  `--permission-mode bypassPermissions`, Codex `--ask-for-approval never`, agy
  `--dangerously-skip-permissions`. Every other interactive Claude launch gets
  `--permission-mode acceptEdits`, so no mc session runs in auto mode
  (`docs/technical/mc-interactive-access.md`).
