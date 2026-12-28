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
export function readAdminAccessKey(root, env = process.env, scope, environment = 'production') {
  if (!Object.hasOwn(ADMIN_KEY_VARIABLES, scope) || !['production', 'staging'].includes(environment)) throw new Error('Unknown admin key scope or environment');
  const name = (environment === 'staging' ? 'STAGING_' : '') + ADMIN_KEY_VARIABLES[scope];
  if (env.MC_KEYS_FILE) {
    try { return readKeysDotenv({ env }).values[name] || null; }
    catch { return null; }
  }
  return readNamedKey(root, env, name);
}

// Production tooling may be pointed at staging for a rehearsal, never at an
// arbitrary host with an automation key.
export function readAdminAccessKeyForOrigin(root, env, scope, base) {
  try {
    const url = new URL(base);
    if (url.username || url.password) return null;
    const environment = url.origin === 'https://meetmemoro.app' ? 'production'
      : url.origin === 'https://staging.meetmemoro.app' ? 'staging' : null;
    return environment ? readAdminAccessKey(root, env, scope, environment) : null;
  } catch { return null; }
}

/** What to say when there is no token, without naming a value. */
export const NO_TOKEN = 'no ADMIN_TOTALS_KEY in the environment or in the memoro checkout';
