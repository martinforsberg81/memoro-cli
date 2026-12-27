section: Fixed
- **`mc goal list` answers in seconds again.** It read the runner's whole log once per goal, and
  with a log of several hundred megabytes that held a processor core for many minutes. The logs
  are now read once per command.
