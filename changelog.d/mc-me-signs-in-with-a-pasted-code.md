section: Changed

- **`mc me login` prints an address and takes the code its page shows.** You sign
  in to the app as usual and paste the code in the terminal. It works once,
  within ten minutes, only in the terminal that printed the address. A sign-in
  made before keeps working.
- **`mc vault` is gone.** The two provider keys paid sessions run on are kept in
  the computer's key store: `mc keys billing set <claude|codex>` asks for one
  without showing it, and `mc keys billing` says which are held.
- **`mc shot` no longer signs in as you.** `--me`, `login prod` and `logout prod`
  are gone; production is pictured as the test account.
