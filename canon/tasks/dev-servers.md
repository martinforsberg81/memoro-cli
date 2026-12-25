---
name: dev-servers
description: Starting, finding and using a dev server for an mc repository (memoro, memoro-cli) on Martin's 8 GB machine. Use before npm run dev, opening a local URL, or starting any server or browser.
---
# Dev servers

Dev servers start only through mc: `mc shot dev` and `mc test dev` start one,
and mc admits one MAIN plus at most three other live or starting servers on
the machine, including static servers (`mc dev admit`).
`npm run dev` is for a person at a terminal. Every server start goes through
`mc keys`: mc wraps the declared argv with `mc keys serve`, and project npm
entrypoints use `mc keys run`. Measuring is an activity against a dev server,
not a separate server service.

While `mc keys api` says off, servers and scripts start without the model
providers' keys: the app runs, but its AI functions do not answer and a probe
against a real model stops. Turning it on is Martin's. Do not read the keys
another way; prove what can be proved without a model, and say in the goal's
log what waits for the switch.

- A URL for this worktree: `mc test dev --here --url`.
- How the app is now, on main: `mc shot dev --main <target>`. That server is the
  shared checkout's: always up, not a slot, never stopped as a stale holder, and
  followed to main while it is idle.
- A wait for a slot is a queue, served in order (a gate round first after two
  minutes); the waiting line says your place. Who holds the servers and who
  waits: `mc dev status`.
- What runs where: `mc dev list`, `mc prs`, `mc goal show <programme>/<goal>`.
- One browser at a time.
- Stopping one: [processes.md](processes.md).
- Start one only when the work asks for something seen or measured.
