/**
 * What the last `mc backup` run left: its status file, and whether the backup
 * is late. Read by `mc backup status` and by the desk's opening, which must
 * not load the backup itself to say that it has stopped.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { mcHome } from './paths.js';

/** Hours without a push before the desk's opening says so. */
export const LATE_HOURS = 6;
const HOUR_MS = 60 * 60 * 1000;

export function backupStatusPath(env = process.env) { return join(mcHome(env), 'backup-status.json'); }

const readText = (path) => { try { return readFileSync(path, 'utf8'); } catch (error) { if (error.code === 'ENOENT') return null; throw error; } };

/** The status file, or null before the first run or when it cannot be read as JSON. */
export function readBackupStatus({ env = process.env, read = readText } = {}) {
  let text;
  try { text = read(backupStatusPath(env)); } catch { return null; }
  if (text == null) return null;
  try { const value = JSON.parse(text); return value && typeof value === 'object' ? value : null; } catch { return null; }
}

const time = (text) => { const ms = Date.parse(text ?? ''); return Number.isFinite(ms) ? ms : null; };

/** `hh:mm` in the machine's local time. */
export function clockTime(date) {
  const d = new Date(date);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** `yyyy-mm-dd hh:mm` in the machine's local time. */
export function dayTime(date) {
  const d = new Date(date);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${clockTime(d)}`;
}

/**
 * Whether the backup is late at `now`: `{ hours, reason }` when no push has
 * happened for LATE_HOURS or more (counted from the first run when nothing was
 * ever pushed), else null. Before the first run there is no status and nothing
 * to say. The reason is the last run's error, else the time of the last run.
 */
export function backupLate({ status, now = new Date() }) {
  if (!status) return null;
  const since = time(status.last_push?.at) ?? time(status.first_run_at);
  if (since === null) return null;
  const hours = Math.floor((now.getTime() - since) / HOUR_MS);
  if (hours < LATE_HOURS) return null;
  const lastRun = time(status.last_run_at);
  const reason = status.last_error?.reason
    ?? (lastRun !== null ? `no run since ${dayTime(lastRun)}` : 'no run recorded');
  return { hours, reason };
}

/** The desk opening's line for a late backup, or null. */
export function backupDeskLine(late) {
  return late ? `Backup: no push for ${late.hours} hours (${late.reason}) — mc backup status` : null;
}
