import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { readKeysDotenv } from './keys-dotenv.js';

export const ADMIN_TOKEN_ENV = 'ADMIN_TOKEN';
const TOKEN_FILE = '.dev.vars';

/**
 * The admin token, from the same places `sync-todo.mjs` looks: the
 * environment first, then the local secrets file in the memoro checkout. Keep
 * its value inside consumers that actually use the admin door.
 */
export function readAdminToken(root, env = process.env) {
  return readNamedKey(root, env, ADMIN_TOKEN_ENV);
}

function readNamedKey(root, env, name) {
  if (env[name]) return env[name];
  try {
    const line = new RegExp(`^${name}\\s*=\\s*(.+)$`, 'mu');
    const match = readFileSync(join(root, TOKEN_FILE), 'utf8').match(line);
    if (match) return match[1].trim().replace(/^"|"$/gu, '');
  } catch { /* no checkout, no file, no token */ }
  return null;
}

export const ADMIN_KEY_VARIABLES = Object.freeze({ totals: 'ADMIN_TOTALS_KEY', suggestions: 'ADMIN_SUGGESTIONS_KEY', tests: 'ADMIN_TEST_KEY' });
export function readAdminAccessKey(root, env = process.env, scope) {
  if (!Object.hasOwn(ADMIN_KEY_VARIABLES, scope)) throw new Error('Unknown admin key scope');
  if (env.MC_KEYS_FILE) {
    try { return readKeysDotenv({ env }).values[ADMIN_KEY_VARIABLES[scope]] || null; }
    catch { return null; }
  }
  return readNamedKey(root, env, ADMIN_KEY_VARIABLES[scope]);
}

/** What to say when there is no token, without naming a value. */
export const NO_TOKEN = 'no ADMIN_TOTALS_KEY in the environment or in the memoro checkout';
