# mc cloud — goal sessions in Claude Code's cloud

A goal session can run on a Claude Code cloud machine instead of on mc-server. The code is built, gated and looked at
there; the goal's record, the merger, deploys and every key stay on mc-server. The point is places: a session in the cloud
uses none of this machine's memory, so more goals are worked on at once (Martin, 2026-12-27).

## Settings

`~/.memoro/mc/cloud.json`, written by `mc cloud lanes|kinds|set`, a person's or the interactive desk's:

- `lanes`, 0 to 16, how many run there at once, beside `mc run lanes` and not of it. 0, the default, starts none.
- `kinds`, which goal sessions may be started there: `build` (the default), `repair` (the desk's round), `review`, `mend`.
- `address` and `environment`: the public address of the door and the id of the cloud environment that holds its key.
  Without both nothing starts.

They are read live. The page counts the sessions there beside the lanes here (`5/6 lanes · cloud 2/4`). The key itself is in `~/.memoro/mc/cloud-key` (mode 600) and is never printed.

## How a session is started

The runner has cloud lanes beside its own (numbers from 1000 in the current files, `cloud: true`). A cloud lane takes the
same work in the same order, narrowed to goals whose kind is allowed, that have one repository, no translation, no released
repair, and a candidate in the kind's model list whose adapter declares `CLOUD_SESSION`. It waits for no memory; disk
admission holds as for every session. A slot there and a slot here never count against each other.

A goal with `STAYS-ON-MC-SERVER.md` in its directory is not started there; a lane on this server takes it. A cloud
session that finds that its goal can only be finished on mc-server (it needs `mc image`, say) writes why to that file,
which is sent with its next command to mc-server. A person or the desk may write it by hand. It holds until one of them
removes it. A session lost before it could write it leaves the goal as it was.

The runner installs no dependencies in the goal's worktree for it. Before the start it pushes the goal's branch, makes a record in `~/mc/runner/cloud/<id>.json`, and writes the
prompt: what differs in the cloud (`cloud-prompt.js`), then the role and the task word for word as a session here gets
them. Its child is `mc cloud watch`, which runs `claude --cloud` in the environment and waits for the record to end.
It ends when the session says so (`mc cloud end`), when the goal has moved on and nothing was heard for 5 minutes, when
nothing was heard for 100, or after 6 hours. Then every rule for a session's end holds as for one here. A session that
could not be started, or has not reached mc-server in 30 minutes, writes nothing on the goal, which another lane takes;
the cloud lanes then start nothing for 30 minutes. A worktree with uncommitted changes is left to the lanes here.

Sessions in the cloud run in the permission mode `auto`, because nobody is there to approve. Sessions on this server and
the desk do not (Martin, 2026-12-03 and 2026-12-27). They are billed to the plan.

## What the session does where

Its first act clones mc and runs `cloud-setup.sh`: node, mc and its skills, the goal's files from mc-server, the
branch, dependencies, a browser, and a throwaway encryption key for local test accounts.

The goal's files, 60 MB at most (what did not fit is named in the setup's output):

- the programme's `README.md` and `PROGRAMME.json`, its `designs/` (for a part, `designs/part-<n>/`) and the goal's
  directory, without its worktrees;
- for a Documentation goal, `goals/goal_log.md` and every goal's `LOG.md`, archived goals among them;
- what the order names, the part's own first and a whole `designs/` or `evidence/` last: in its own programme paths
  under `designs/` and `evidence/` and its goal logs; by `../` or `~/mc/` another programme's `README.md`, `designs/`,
  `evidence/` and goal logs, an archived programme's too; and the desk's `~/mc/martin/designs/` and
  `~/mc/martin/evidence/`;
- dated evidence that the order names by what follows the date (*the-orders*, `the-orders/`), in its own programme and
  the programmes it names.

A file from outside the programme lands under `~/mc/` there. The door is public, so nothing else an order names is sent,
nothing hidden, and nothing with a symlink anywhere on its path.

- **Answered by mc-server:** `mc goal`, `mc ask`, `mc publish`, `mc prs`, `mc programs`, `mc proposals`,
  `mc martin propose`. The client pushes the branch first and sends the arguments, the text of every file flag and the
  files changed in the goal's directory. The server fast-forwards the goal's worktree to the pushed head and runs the verb
  there with the session's identity.
- **Run on the cloud machine:** `mc gate`, `mc shot`, `mc dev`, `mc legal help` and `mc legal review`. On a memoro goal
  `mc legal help` reads the session's own clone, at the `origin/main` fetched there: the machine has no shared checkout
  of memoro.
- **To the desk:** `mc cloud message` there; `mc cloud messages` and `mc cloud reply <id>` here. A reply is sent into the
  running session; when it has ended, the reply is noted and the message is closed.

## The door

`mc cloud door on` installs the user service `mc-cloud-door`, listening on 127.0.0.1:8977. Tailscale Funnel carries the
public address to it; turning Funnel on or off needs `sudo` and is Martin's. It starts again by itself when its code changes.

A request is answered only with both the environment's key, which the cloud adds outside the session's machine so the
session never sees it, and the session's ticket. The ticket is made for one session, kept here as a hash, and worth
nothing once the session has ended, or when the runner's child has not said for 5 minutes that it waits for it. No
other session starts on a goal while one in the cloud is waited for; one that is not is ended, and its pushed work taken in. Everything else gets the same 404, counted once a minute in the log.

What a session may run is a closed list (`cloud-policy.js`):

- writes name its own goal only; holding, creating, dropping and moving other goals are refused;
- it publishes with `--no-merge`; only a review's or a mend's own verdict (`mc goal stage merge`) reaches the merger, and
  only where those kinds are allowed. The merger runs its own checks as for any goal;
- deploy, production, keys, the runner and free commands are not on the list;
- a pushed branch with a symlink that leads out of the repository is not taken in;
- its files land only inside the goal's directory, never over `GOAL.json` or `LOG.md`; the order is changed only by the
  desk's round; a file flag is given as text and never opens a file of this server.

Each call is logged with the session, the goal, the verb and the exit code, never the arguments:
`journalctl --user -u mc-cloud-door`.

The verbs the door starts run within its service's memory limit (`MemoryHigh=1G`), and mc's records grow to hundreds of
megabytes. `mc prs`, `mc goal list` and `mc goal show` therefore do not hold them whole: they read the runner's log a
line at a time, the round log without its file lists, and of `runner/main-mend/` the unfinished entries, an entry at a
time. Nothing is cut from the records.

## Limits

mc cannot stop a session in the cloud, only stop answering it. A session of another kind than a goal's (a decision, a red
on main, the manager) runs on this server.
