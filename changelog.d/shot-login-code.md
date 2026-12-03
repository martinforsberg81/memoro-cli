section: Changed

- **Sign in for production shots with a code.** Approve the code on a device
  already signed in to Memoro. Each `--me` shot exchanges the stored shot token
  for a short browser session, and logout revokes the token. Until the matching
  server change is deployed, `--browser` and `--paste` still work.
