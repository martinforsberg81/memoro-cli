section: Changed

- **`mc legal check` runs when only one tool has capacity.** It refused every reader on the model that asked, so
  a finished build waited days for its receipt when the other plans were spent. It now chooses as `mc legal read`
  does: another tool first, a separate session on the same one when no other can run. The answer and the receipt
  say which it was.
