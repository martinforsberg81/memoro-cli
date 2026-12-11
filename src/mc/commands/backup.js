/**
 * `mc backup` — mc's records to the private repository mc-state.
 *
 *   mc backup           one run: copy, commit, scan, push (src/mc/backup.js)
 *   mc backup install   the hourly schedule (src/mc/backup-install.js)
 *   mc backup status    the last push, what it held, what no list names, the schedule
 *   mc backup restore   the records into mc on this machine (src/mc/backup-restore.js)
 */
import { scanArgs } from './flags.js';
import { commandUsage } from '../command-help.js';
import { formatSize, leftOutLine, runBackup, unclassifiedLine } from '../backup.js';
import { runRestore } from '../backup-restore.js';
import { backupSchedule, installBackupSchedule } from '../backup-install.js';
import { backupLate, dayTime, readBackupStatus } from '../backup-status.js';

export function usage() {
  return commandUsage('backup');
}

const none = (words) => ({ positional }) => (positional.length ? `mc backup${words} takes no ${positional[0]}` : null);

/** Each subcommand and the scan it is read with; '' is the bare verb. help-routes.test.js walks the help with it. */
export const ROUTES = {
  '': { booleans: [], check: ({ positional }) => (positional.length ? `mc backup has no subcommand ${positional[0]}` : null) },
  install: { booleans: [], check: none(' install') },
  status: { booleans: [], check: none(' status') },
  restore: { booleans: ['--replace'], strictValues: ['--from'], check: none(' restore') },
};

/** The lines of `mc backup status`. */
export function statusLines({ status, schedule, now = new Date() }) {
  const scheduled = schedule.kind ? `schedule ${schedule.kind} ${schedule.active ? 'active' : 'not active'}` : 'no schedule on this system';
  if (!status) return [`mc backup status: no run yet, ${scheduled}`];
  const lines = [];
  const late = backupLate({ status, now });
  if (late) lines.push(`mc backup status: no push for ${late.hours} hours — last error: ${late.reason}`);
  const push = status.last_push;
  lines.push(push ? `mc backup status: last push ${dayTime(push.at)} (${String(push.sha).slice(0, 7)}), ${scheduled}` : `mc backup status: no push yet, ${scheduled}`);
  if (push) lines.push(`mc backup status: it held ${push.files} files, ${formatSize(push.bytes)}; ${push.branches_pushed} unpublished branches sent, ${push.branches_removed} removed`);
  if (status.last_error && !late) lines.push(`mc backup status: the last run failed — ${status.last_error.reason}`);
  for (const path of status.unclassified ?? []) lines.push(unclassifiedLine(path));
  for (const left of status.left_out_branches ?? []) lines.push(leftOutLine(left));
  return lines;
}

export async function run(argv, deps = {}) {
  const stdout = deps.stdout || process.stdout;
  const stderr = deps.stderr || process.stderr;
  const env = deps.env || process.env;
  const sub = Object.hasOwn(ROUTES, argv[0] ?? '') && argv[0] ? argv[0] : '';
  const scanned = scanArgs(sub ? argv.slice(1) : argv, ROUTES[sub]);
  const refused = scanned.error || ROUTES[sub].check(scanned);
  if (refused) { stderr.write(`mc: ${refused}\n${usage()}`); return 2; }

  if (sub === 'install') {
    const result = installBackupSchedule(deps.install ? { deps: deps.install } : {});
    for (const line of result.lines) (result.ok ? stdout : stderr).write(`${line}\n`);
    for (const line of result.warnings) stderr.write(`${line}\n`);
    return result.ok ? 0 : 1;
  }
  if (sub === 'status') {
    const schedule = backupSchedule(deps.install ? { deps: deps.install } : {});
    for (const line of statusLines({ status: readBackupStatus({ env }), schedule, now: deps.now ? deps.now() : new Date() })) stdout.write(`${line}\n`);
    return 0;
  }
  if (sub === 'restore') {
    return runRestore({
      env,
      from: scanned.flags.from ?? deps.remote ?? null,
      replace: Boolean(scanned.flags.replace),
      ...(deps.restoreTransport ? { transport: deps.restoreTransport } : {}),
      ...(deps.now ? { now: deps.now } : {}),
      print: (line) => stdout.write(`${line}\n`),
      warn: (line) => stderr.write(`${line}\n`),
    });
  }
  return runBackup({
    env,
    ...(deps.transport ? { transport: deps.transport } : {}),
    ...(deps.allow ? { allow: deps.allow } : {}),
    ...(deps.remote ? { remote: deps.remote } : {}),
    ...(deps.now ? { now: deps.now } : {}),
    print: (line) => stdout.write(`${line}\n`),
    warn: (line) => stderr.write(`${line}\n`),
  });
}
