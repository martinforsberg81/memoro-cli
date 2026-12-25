section: Added

- **Build and upload the Mac app with the iPhone app.** `mc asc build --testflight`
  also builds, verifies and uploads the Mac app, under the same number, when
  memoro's `.mc/ios.json` declares a `mac`.
