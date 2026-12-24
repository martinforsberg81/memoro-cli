/**
 * The record of the rounds of whole tests (`<mc home>/full-rounds.json`), and
 * the words a round is told in. Everything here only reads: the runner's steps
 * that write the record are `full-round.js`, and the page and the desk read it
 * from here.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { mcHome } from './paths.js';

export const ROUND_REPO = 'memoro';
export const ROUND_TESTS = 3;
export const ROUNDS_SCHEMA = 'mc-full-rounds';
const MEMBERS_SHOWN = 10;

export const roundsPath = (root) => join(root, 'full-rounds.json');

const readTextOrNull = (path) => {
  try { return readFileSync(path, 'utf8'); } catch (error) { if (error?.code === 'ENOENT') return null; throw error; }
};

/** The record: the rounds, and the Swedish date of the last night that was decided. */
export function readRoundsRecord({ root = mcHome() } = {}) {
  const text = readTextOrNull(roundsPath(root));
  if (text == null) return { rounds: [], night: null };
  const value = JSON.parse(text);
  if (value?.schema !== ROUNDS_SCHEMA || value.version !== 1 || !Array.isArray(value.rounds)) throw new Error(`invalid round record: ${roundsPath(root)}`);
  return { rounds: value.rounds, night: value.night || null };
}

export const readRounds = (options) => readRoundsRecord(options).rounds;

export const openRound = (rounds, repo = ROUND_REPO) => rounds.find((round) => round.repo === repo && round.state === 'open') || null;

export const shortSha = (sha) => String(sha || '').slice(0, 7);

export const testCount = (n) => `${n} test${n === 1 ? '' : 's'}`;

export function memberList(members) {
  const shown = members.slice(0, MEMBERS_SHOWN).join(', ');
  return members.length > MEMBERS_SHOWN ? `${shown} and ${members.length - MEMBERS_SHOWN} more` : shown;
}

/** One test's line, or null where the round's end says it. `before` is the test before it. */
export function testLine(test, before) {
  const head = `test ${test.n} of ${ROUND_TESTS}:`;
  const sha = shortSha(test.commit);
  if (test.result === 'red') {
    const repairs = test.n < ROUND_TESTS && test.mends?.length && !test.unrepaired?.length ? ' — repairs are on their way' : '';
    return `${head} ${sha} RED (${test.red.length}): ${memberList(test.red)}${repairs}`;
  }
  if (test.result === 'refused') {
    const again = test.n < ROUND_TESTS && test.mends?.length ? ' — repaired on main and tested again' : '';
    return `${head} ${sha} green, refused by the ${test.by} (${test.why})${again}`;
  }
  if (test.result === 'unmeasured') return `${head} ${sha} could not be measured (${test.reason})`;
  if (test.result === 'green') return null; // The round's end says it.
  if (!before) return `${head} ${sha} — measuring`;
  return before.result === 'red'
    ? `${head} ${sha}, main as it stood when the last repair landed — measuring`
    : `${head} ${sha}, the same commit again — measuring`;
}

/** The round as text: one line per thing that has happened, the same in a terminal and on the page. */
export function roundLines(round) {
  const lines = [`round started for ${round.repo} at ${shortSha(round.commit)} — at most ${ROUND_TESTS} whole tests; main stays open`];
  if (round.after && !round.tests.length && !round.end) lines.push(`test 1 of ${ROUND_TESTS}: waiting for the repair of ${shortSha(round.after.sha)} to land`);
  else if (round.waiting && !round.tests.length) lines.push(`test 1 of ${ROUND_TESTS}: ${shortSha(round.commit)} — waiting for the test of main already running`);
  round.tests.forEach((test, index) => {
    const line = testLine(test, round.tests[index - 1]);
    if (line) lines.push(line);
  });
  if (round.end) lines.push(round.end.line);
  return lines;
}
