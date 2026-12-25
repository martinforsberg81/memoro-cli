/**
 * The record of the rounds of whole tests (`<mc home>/full-rounds.json`).
 * Nothing starts a round: a move of main to
 * production does that work (`move.js`), which ends a round left open
 * (`endOpenRound`). The desk reads what the record holds.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { mcHome } from './paths.js';

export const ROUNDS_SCHEMA = 'mc-full-rounds';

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

export const openRound = (rounds, repo) => rounds.find((round) => round.repo === repo && round.state === 'open') || null;

export const shortSha = (sha) => String(sha || '').slice(0, 7);
