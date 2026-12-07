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
  if (env[ADMIN_TOKEN_ENV]) return env[ADMIN_TOKEN_ENV];
  try {
    const line = new RegExp(`^${ADMIN_TOKEN_ENV}\\s*=\\s*(.+)$`, 'mu');
    const match = readFileSync(join(root, TOKEN_FILE), 'utf8').match(line);
    if (match) return match[1].trim().replace(/^"|"$/gu, '');
  } catch { /* no checkout, no file, no token */ }
  return null;
}

/** What to say when there is no token, without naming a value. */
export const NO_TOKEN = `no ${ADMIN_TOKEN_ENV} in the environment or in the memoro checkout`;
