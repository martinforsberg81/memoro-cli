section: Added

- **An idle desk session goes on from a short record.** When a Claude `mc martin`
  session in the background has rested five minutes with nothing running, mc
  replaces its context with the dialogue word for word, a log of what was called
  and the session's notes, so the next message does not write hundreds of
  thousands of tokens to the cache again. The conversation in the app is the
  same. `mc martin context` shows what each replacement did, and
  `mc martin context off` stops them.
