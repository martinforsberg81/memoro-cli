---
section: Added
---

- **A red can be repaired on `production`.** The main-red repair takes a request that names a move or a deploy: it works from `production`'s head, publishes against `production`, and the merger lands it there on the merge check, squashed. Two failures drop it, and one still unfinished when its move or deploy ends is stopped and its pull request closed. The landed repairs go back to main through one pull request merged with a merge commit; after three failed tries it is an item at the desk. Every other pull request against `production` is still refused, now with exit 2.
