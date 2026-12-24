/**
 * Where a deploy preparation keeps its record and its log, and the reading of
 * the record. Apart from the preparation (deploy-prepare.js) because
 * deploy-repair.js reads it too, and importing the preparation from there
 * closes an import cycle through the gate.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const PREPARATION_SCHEMA = 'mc-deploy-prepare';

export function preparationPath(root) {
  return join(root, 'runner', 'deploy-prepare.json');
}

/**
 * What the preparation started at `started` says while it runs, one file per
 * preparation beside `deploy.log`. Without `started`, the one shared file the
 * preparations wrote before each had its own: a record from then names it.
 */
export function preparationLogPath(root, started = null) {
  const dir = join(root, 'runner', 'log');
  if (!started) return join(dir, 'deploy-prepare.log');
  return join(dir, `deploy-prepare-${String(started).replace(/[^0-9A-Za-z._-]/gu, '-')}.log`);
}

/** The log a preparation record names, or the shared one a record from before per-preparation logs used. */
export function recordLogPath(root, record) {
  return record?.log || preparationLogPath(root);
}

/** The record, or null: absent, unreadable or another schema all read as none. */
export function readPreparation(root) {
  try {
    const record = JSON.parse(readFileSync(preparationPath(root), 'utf8'));
    return record?.schema === PREPARATION_SCHEMA && record.sha ? record : null;
  } catch {
    return null;
  }
}
