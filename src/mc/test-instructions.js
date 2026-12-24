/**
 * The instructions for when and how tests exist, put in front of every session
 * that is about to change a test (Martin, 2026-12-24: "Jag har en känsla av de
 * anvisningarna inte läses"). The first change of a test file in a session is
 * turned back with both documents in full; the same change made again goes
 * through. Once per session, the desk's too. Whatever this cannot answer — no
 * session id, a document it cannot read, a mark it cannot write — goes through.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';

import { canonRoot } from './canon.js';
import { shellCommands } from './hooks.js';
import { mcHome } from './paths.js';

/** The two documents, as paths under canon/. */
export const TEST_INSTRUCTIONS = Object.freeze(['tasks/writing-tests.md', 'tasks/references/test-strategy.md']);

const LEAD = 'before you change a test: the instructions for when and how tests exist follow. Read them, then make the change again.';

const TEST_FILE = /\.test\.m?js$/u;
const isTestFile = (path) => TEST_FILE.test(String(path || ''));

/** `-i`, `-i.bak`, `-pi`, `--in-place`: the edit is written back to the file. */
const IN_PLACE = /^(-[a-zA-Z0-9]*i|--in-place)/u;

/**
 * Whether a command changes a test file: it redirects into one, or one is what
 * `tee`, `sed -i`, `perl -i`, `mv`, `rm` or `truncate` acts on (also through
 * `git`), or `cp` writes over. A file written from inside a script is not seen.
 */
function changesTest(command) {
  if (command.writes?.some(isTestFile)) return true;
  let [name = '', ...args] = command.words;
  name = basename(name);
  if (name === 'git') [name = '', ...args] = args;
  if (['tee', 'mv', 'rm', 'truncate'].includes(name)) return args.some(isTestFile);
  if (name === 'sed' || name === 'perl') return args.some((word) => IN_PLACE.test(word)) && args.some(isTestFile);
  if (name === 'cp') return isTestFile(args.filter((word) => !word.startsWith('-')).at(-1));
  return false;
}

/** Whether a tool call, in Claude's shape, is about to change a test file. */
export function changesTestFile(input) {
  const tool = input?.tool_name;
  const args = input?.tool_input || {};
  if (tool === 'Write' || tool === 'Edit' || tool === 'MultiEdit') return isTestFile(args.file_path);
  if (tool === 'Bash') return Boolean(shellCommands(String(args.command || ''))?.some(changesTest));
  return false;
}

/**
 * Whose context a hook's raw input speaks for: Claude's `session_id`, with the
 * `agent_id` of a subagent (it has read nothing its parent read), or agy's
 * `conversationId`. Null when the input names none.
 */
export function hookSession(input) {
  const session = input?.session_id || input?.conversationId;
  if (typeof session !== 'string' || !session) return null;
  return [session, input?.agent_id].filter(Boolean).join('.').replace(/[^A-Za-z0-9._-]/gu, '_').slice(0, 200);
}

/**
 * `{ id, reason }` the first time `session` is about to change a test file,
 * else `null`. The mark is made only when both documents were read, so what is
 * turned back always carries them.
 */
export function testInstructionsDecision(input, { session = null, env = process.env, root = canonRoot() } = {}) {
  if (!session || !changesTestFile(input)) return null;
  try {
    const documents = TEST_INSTRUCTIONS.map((path) => readFileSync(join(root, path), 'utf8').trim());
    const marks = join(mcHome(env), 'test-instructions');
    mkdirSync(marks, { recursive: true });
    // `wx` fails on a mark that is there, so the second change goes through.
    writeFileSync(join(marks, session), '', { flag: 'wx' });
    return { id: 'test-instructions', reason: [LEAD, ...documents].join('\n\n') };
  } catch {
    return null;
  }
}
