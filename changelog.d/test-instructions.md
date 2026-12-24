---
section: Added
---

- **A session gets the test instructions before it changes a test.** The first change of a `*.test.js` or `*.test.mjs` file in a Claude or agy session is turned back by `mc hook pre-tool` with when and how tests should exist, in full; the same change made again goes through. The review role rejects a new or changed test whose pull request does not say what fault it protects against and how it was seen to fail, and the test strategy now has the whole estate gone through once.
