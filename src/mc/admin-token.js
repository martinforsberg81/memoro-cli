import { readFileSync } from 'node:fs';
import { join } from 'node:path';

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

export function readAdminAccessKey(root, env = process.env, scope) {
  const names = { totals: 'ADMIN_TOTALS_KEY', suggestions: 'ADMIN_SUGGESTIONS_KEY', tests: 'ADMIN_TEST_KEY' };
  if (!Object.hasOwn(names, scope)) throw new Error('Unknown admin key scope');
  return readNamedKey(root, env, names[scope]);
}

/** What to say when there is no token, without naming a value. */
export const NO_TOKEN = `no ${ADMIN_TOKEN_ENV} in the environment or in the memoro checkout`;
