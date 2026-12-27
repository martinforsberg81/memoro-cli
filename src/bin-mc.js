#!/usr/bin/env node
/**
 * mc — what is left when no verb in `src/mc-cli.js` took the word: the version,
 * the help, and that a word is not a command.
 */

import { readFileSync } from 'node:fs';
import { realpathSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { HELP_TEXT } from './mc/help-text.js';

export async function main() {
  // The shell wrapper installed by `mc install-shell` appends
  // --emit-shell-directives to every invocation. Strip it once here so
  // individual commands don't need to know about it; expose the enabled state
  // via MC_EMIT_SHELL_DIRECTIVES so shell-directives.emitCd picks it up.
  const rawArgv = process.argv.slice(2);
  const stripped = [];
  let directivesEnabled = false;
  for (const a of rawArgv) {
    if (a === '--emit-shell-directives') { directivesEnabled = true; continue; }
    stripped.push(a);
  }
  if (directivesEnabled) process.env.MC_EMIT_SHELL_DIRECTIVES = '1';
  const argv = stripped;

  if (argv[0] === '--help' || argv[0] === '-h' || argv[0] === 'help') {
    console.log(HELP_TEXT);
    return 0;
  }
  if (argv[0] === '--version' || argv[0] === '-v') {
    console.log(await packageVersion());
    return 0;
  }

  const word = argv[0];
  console.error(
    `mc: unknown command "${word ?? ''}". Run \`mc --help\` for the command list.`,
  );
  return 2;
}

async function packageVersion() {
  try {
    const here = dirname(fileURLToPath(import.meta.url));
    const pkg = JSON.parse(readFileSync(join(here, '..', 'package.json'), 'utf8'));
    return pkg.version || 'dev';
  } catch {
    return 'dev';
  }
}

// Only run main() when invoked as a script — not when imported.
// Compare via realpath because npm installs the bin as a symlink.
if (isEntryScript()) {
  main()
    .then(code => { process.exitCode = code ?? 0; })
    .catch((err) => {
      const advice = missingDependencyAdvice(err);
      console.error(advice ? `mc: ${advice}` : (err?.stack || err?.message || String(err)));
      process.exitCode = 1;
    });
}

function isEntryScript() {
  try {
    const here = fileURLToPath(import.meta.url);
    const argv1 = realpathSync(process.argv[1]);
    return here === argv1;
  } catch {
    return false;
  }
}

/**
 * mc's own runtime dependencies are loaded lazily, deep inside a command, so
 * a missing one used to surface as a raw `ERR_MODULE_NOT_FOUND` stack after
 * the command had already reported success — `mc new` printed "created local
 * session", then a Node trace about `@xterm/addon-serialize`. The remedy was
 * `npm ci` in mc's own directory, which the stack never mentioned.
 *
 * This is a real state, not a corrupt install: mc runs from a checkout that
 * `git pull` can move ahead of its `node_modules`.
 */
export function missingDependencyAdvice(error) {
  if (error?.code !== 'ERR_MODULE_NOT_FOUND') return null;
  const match = /Cannot find package '([^']+)'/u.exec(error.message || '');
  if (!match) return null;
  const packageRoot = fileURLToPath(new URL('..', import.meta.url));
  return `mc's own dependencies are not installed — missing '${match[1]}'\n`
    + `    run: npm ci --prefix ${packageRoot.replace(/\/$/u, '')}`;
}
