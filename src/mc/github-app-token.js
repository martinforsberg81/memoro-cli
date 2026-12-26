#!/usr/bin/env node
/**
 * The GitHub App's installation token on stdout, for the `gh` that `mc gh-app on` writes
 * (github-app.js). It reads it from the pipe; nothing else prints or passes it.
 */
import { appToken } from './github-app.js';

try {
  process.stdout.write((await appToken()).token);
} catch (error) {
  process.stderr.write(`mc: ${error.message}\n`);
  process.exitCode = 1;
}
