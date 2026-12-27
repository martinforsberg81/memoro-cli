/** Help after a subcommand is still help, never an error or an operation. */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { VERB_MODULES, runModule } from '../../src/mc-verbs.js';
import { HELP_TEXT } from '../../src/mc/help-text.js';
import { runMc } from './_helpers/cli.js';

/** Literal command prefixes, expanding alternatives but not inventing names. */
function prefixes(text, verb) {
  const result = new Set(['']);
  for (const line of text.split('\n')) {
    const match = /^\s*(?:usage\s*[—:]\s*)?mc ([a-z][a-z0-9-]*)\b(.*)$/u.exec(line);
    if (match?.[1] !== verb) continue;
    let paths = [''];
    const synopsis = match[2].trim().split(/ {2,}/u)[0];
    for (let word of synopsis.split(/\s+/u)) {
      // [list] and <dev|prod> are finite alternatives, <name> is not.
      if (/^\[[a-z][a-z-]*\]$/u.test(word) || /^<[a-z][a-z-]*(?:\|[a-z][a-z-]*)+>$/u.test(word)) word = word.slice(1, -1);
      if (!/^[a-z][a-z-]*(?:\|[a-z][a-z-]*)*$/u.test(word)) break;
      paths = paths.flatMap((path) => word.split('|').map((part) => `${path} ${part}`.trim()));
      for (const path of paths) result.add(path);
    }
  }
  return [...result].map((path) => path ? path.split(' ') : []);
}

describe('help after documented subcommands', () => {
  it('walks the synopsis, not the aligned description', () => {
    assert.deepEqual(prefixes('usage — mc asc build        does memoro need a binary?', 'asc'), [[], ['build']]);
    assert.deepEqual(prefixes('        mc repo watch status [--json]   whether it is running', 'repo'), [[], ['watch'], ['watch', 'status']]);
  });

  it('walks both the long help and each handler usage, with --help and -h', async () => {
    const seen = new Set();
    for (const [verb, path] of Object.entries(VERB_MODULES)) {
      const { usage } = await import(new URL(`../../src/${path}`, import.meta.url));
      for (const args of prefixes(`${HELP_TEXT}\n${usage()}`, verb)) {
        seen.add([verb, ...args].join(' '));
        for (const flag of ['--help', '-h']) {
          let out = '';
          const code = await runModule(path, [...args, flag], { stdout: { write: (text) => { out += text; } } });
          assert.equal(code, 0, `mc ${verb} ${args.join(' ')} ${flag}`);
          assert.equal(out, usage().endsWith('\n') ? usage() : `${usage()}\n`);
        }
      }
    }
    for (const command of ['run lanes', 'goal criterion add', 'goal blocked', 'repo watch start', 'repo mend', 'keys billing set', 'asc build', 'asc status', 'asc release']) {
      assert.ok(seen.has(command), `the walker missed ${command}`);
    }
  });

  it('the binary prints usage on stdout with exit 0 and no stderr', () => {
    for (const args of [['run', 'lanes'], ['goal', 'criterion', 'met'], ['goal', 'log'], ['keys', 'billing']]) {
      const result = runMc([...args, '--help']);
      assert.equal(result.status, 0, `${args.join(' ')}: ${result.stderr}`);
      assert.match(result.stdout, /usage|USAGE/u);
      assert.equal(result.stderr, '');
    }
  });
});
