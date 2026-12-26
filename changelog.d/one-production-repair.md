section: Changed

- **One session repairs production, from the first red, and lands directly.** It starts
  while the test still runs, takes the later reds with `mc repo mend production reds` and
  puts each repair on `production` with `mc repo mend production land`: no pull request
  and no review. It has a role of its own, `production-repair`, with the desk's authority
  within the headless hooks. The run after it is the core, the reds and the tests the
  repairs reach; the rule check runs only when the move goes on from an earlier whole
  test. The log counts reds as test files and commands.
