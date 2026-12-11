/**
 * The homes mc's records were written under, when the state was restored here
 * from another machine (`mc backup restore`).
 *
 * Records keep their recorded paths as history. Where mc reads a recorded path
 * as a live file — a goal's documents, and what `mc ask` sends — a path under
 * one of these homes is read under this machine's home instead. The homes come
 * from the backup's `ORIGIN-HOME` and are kept in `<mc home>/restored-from.json`;
 * each backup writes them again into `ORIGIN-HOME` after this machine's own home,
 * so a second move still finds the first machine's paths.
 */
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { mcHome } from './paths.js';

/** The restore's record in the mc home. */
export const RESTORED_FROM = 'restored-from.json';

/** The file at the top of mc-state naming the homes its records were written under, the backing-up machine's first. */
export const ORIGIN_HOME_FILE = 'ORIGIN-HOME';

export const currentHome = (env = process.env) => env.HOME || homedir();

export function restoredFromPath(env = process.env) { return join(mcHome(env), RESTORED_FROM); }

const readText = (path) => { try { return readFileSync(path, 'utf8'); } catch { return null; } };

/** The earlier homes this machine's records name, not this machine's own: [] when the state was never restored here. */
export function originHomes(env = process.env, read = readText) {
  let record = null;
  try { record = JSON.parse(read(restoredFromPath(env)) ?? 'null'); } catch { return []; }
  const home = currentHome(env);
  return Array.isArray(record?.origin_homes)
    ? record.origin_homes.filter((path) => typeof path === 'string' && path.startsWith('/') && path !== home)
    : [];
}

/** `ORIGIN-HOME` as the backup writes it: this home, then the earlier ones. */
export function originHomeText(env = process.env, read = readText) {
  return `${[currentHome(env), ...originHomes(env, read)].join('\n')}\n`;
}

/** The homes an `ORIGIN-HOME` names, in its order. */
export function parseOriginHome(text) {
  return [...new Set(String(text ?? '').split('\n').map((line) => line.trim()).filter((line) => line.startsWith('/')).map((line) => line.replace(/\/+$/u, '')))];
}

/** A recorded absolute path as it is read here: under this home when it lies under one of `origins`. */
export function livePath(path, { home, origins }) {
  if (typeof path !== 'string') return path;
  for (const origin of origins) {
    if (origin !== home && path.startsWith(`${origin}/`)) return join(home, path.slice(origin.length + 1));
  }
  return path;
}

/** A goal's documents as they are read here: each path under an origin home shown under this one, with what was recorded. */
export function liveDocuments(goal, env = process.env, read = readText) {
  const origins = originHomes(env, read);
  if (!origins.length || !Array.isArray(goal.documents)) return goal;
  const home = currentHome(env);
  return {
    ...goal,
    documents: goal.documents.map((doc) => {
      const live = livePath(doc.path, { home, origins });
      return live === doc.path ? doc : { ...doc, path: `${live} (recorded ${doc.path})` };
    }),
  };
}
