section: Fixed

- **`mc me act … --apply` waits 120 seconds for its answer.** It hung up after
  20 seconds, which could cut an action short and lose its result.
