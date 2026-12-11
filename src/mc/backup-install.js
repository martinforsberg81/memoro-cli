/**
 * `mc backup install`: the operating system's scheduler runs `mc backup`
 * every hour — a systemd user timer on Linux, a launchd agent on macOS — so
 * the backup runs whether or not the runner does.
 *
 * On Linux a user timer stops with the user's last session unless lingering
 * is on; install says so, as `mc run install-boot` does for the runner
 * (src/mc/linux-runner-service.js).
 */
import { spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { realLinuxServiceDeps, systemdQuote } from './linux-runner-service.js';

export const BACKUP_UNIT = 'mc-backup';
export const BACKUP_AGENT_LABEL = 'se.memoro.mc-backup';

function environment(env, home) {
  return {
    HOME: home,
    PATH: env.PATH || '/usr/local/bin:/usr/bin:/bin',
    MC_HOME: env.MC_HOME || join(home, '.memoro', 'mc'),
    MC_WORK_ROOT: env.MC_WORK_ROOT || join(home, 'mc'),
    ...(env.MC_REPOS_HOME ? { MC_REPOS_HOME: env.MC_REPOS_HOME } : {}),
  };
}

/** The service and timer units, as text. */
export function systemdUnits({ execPath, entry, env = {}, home = env.HOME || homedir() }) {
  const values = environment(env, home);
  const lines = Object.entries(values).map(([key, value]) => `Environment=${key}=${systemdQuote(key === 'PATH' ? value : resolve(value), { exec: false })}`);
  return {
    service: [
      '[Unit]', 'Description=mc backup of the records to mc-state', '',
      '[Service]', 'Type=oneshot',
      `ExecStart=${[resolve(execPath), resolve(entry), 'backup'].map((arg) => systemdQuote(arg)).join(' ')}`,
      ...lines, '',
    ].join('\n'),
    timer: [
      '[Unit]', 'Description=mc backup every hour', '',
      '[Timer]', 'OnCalendar=hourly', 'Persistent=true', 'RandomizedDelaySec=120', '',
      '[Install]', 'WantedBy=timers.target', '',
    ].join('\n'),
  };
}

const xml = (text) => String(text).replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;');

/** The launchd agent, as text: `mc backup` at load and every hour after. */
export function launchdPlist({ execPath, entry, env = {}, home = env.HOME || homedir(), log }) {
  const string = (value) => `<string>${xml(value)}</string>`;
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    '  <key>Label</key>',
    `  ${string(BACKUP_AGENT_LABEL)}`,
    '  <key>ProgramArguments</key>',
    '  <array>',
    ...[execPath, entry, 'backup'].map((arg) => `    ${string(arg)}`),
    '  </array>',
    '  <key>StartInterval</key>',
    '  <integer>3600</integer>',
    '  <key>RunAtLoad</key>',
    '  <true/>',
    '  <key>EnvironmentVariables</key>',
    '  <dict>',
    ...Object.entries(environment(env, home)).flatMap(([name, value]) => [`    <key>${name}</key>`, `    ${string(value)}`]),
    '  </dict>',
    '  <key>StandardOutPath</key>',
    `  ${string(log)}`,
    '  <key>StandardErrorPath</key>',
    `  ${string(log)}`,
    '</dict>',
    '</plist>',
    '',
  ].join('\n');
}

export function realBackupInstallDeps(env = process.env) {
  const linux = realLinuxServiceDeps(env);
  return {
    ...linux,
    execPath: process.execPath,
    entry: process.argv[1],
    uid: typeof process.getuid === 'function' ? process.getuid() : 0,
    launchctl: (args) => spawnSync('launchctl', args, { encoding: 'utf8', timeout: 10_000 }),
  };
}

const unitDir = (home) => join(home, '.config', 'systemd', 'user');
export const agentFile = (home) => join(home, 'Library', 'LaunchAgents', `${BACKUP_AGENT_LABEL}.plist`);

const failed = (result) => !result || result.status !== 0;
const why = (result) => String(result?.stderr ?? '').trim().split('\n').pop() || 'no reason given';

/** Install and start the schedule. Returns `{ ok, lines, warnings }`. */
export function installBackupSchedule({ deps = realBackupInstallDeps() } = {}) {
  const { platform, env, home } = deps;
  if (platform === 'linux') {
    const units = systemdUnits({ execPath: deps.execPath, entry: deps.entry, env, home });
    deps.write(join(unitDir(home), `${BACKUP_UNIT}.service`), units.service);
    deps.write(join(unitDir(home), `${BACKUP_UNIT}.timer`), units.timer);
    for (const args of [['daemon-reload'], ['enable', '--now', `${BACKUP_UNIT}.timer`]]) {
      const result = deps.manager(args);
      if (failed(result)) return { ok: false, lines: [`mc backup install: systemctl --user ${args.join(' ')} failed (${why(result)})`], warnings: [] };
    }
    const warnings = [];
    const linger = deps.manager(['show-user', deps.username, '--property=Linger', '--value']);
    if (failed(linger) || String(linger.stdout).trim() !== 'yes') {
      warnings.push(`mc backup install: lingering is off for ${deps.username} — the backup stops after a reboot until you log in; loginctl enable-linger ${deps.username}`);
    }
    return { ok: true, lines: [`mc backup install: systemd timer ${BACKUP_UNIT}.timer runs mc backup every hour`], warnings };
  }
  if (platform === 'darwin') {
    const path = agentFile(home);
    const log = join(env.MC_HOME || join(home, '.memoro', 'mc'), 'backup.log');
    deps.write(path, launchdPlist({ execPath: deps.execPath, entry: deps.entry, env, home, log }));
    deps.launchctl(['bootout', `gui/${deps.uid}/${BACKUP_AGENT_LABEL}`]);
    const loaded = deps.launchctl(['bootstrap', `gui/${deps.uid}`, path]);
    if (failed(loaded)) return { ok: false, lines: [`mc backup install: launchctl bootstrap failed (${why(loaded)})`], warnings: [] };
    return { ok: true, lines: [`mc backup install: launchd agent ${BACKUP_AGENT_LABEL} runs mc backup every hour`], warnings: [] };
  }
  return { ok: false, lines: [`mc backup install: no scheduler for ${platform} — run mc backup from cron or by hand`], warnings: [] };
}

/** The schedule as `mc backup status` names it: `{ kind, active }`, kind null where none exists. */
export function backupSchedule({ deps = realBackupInstallDeps() } = {}) {
  if (deps.platform === 'linux') {
    const result = deps.manager(['is-active', `${BACKUP_UNIT}.timer`]);
    return { kind: 'systemd timer', active: !failed(result) && String(result.stdout).trim() === 'active' };
  }
  if (deps.platform === 'darwin') {
    if (deps.read(agentFile(deps.home)) == null) return { kind: 'launchd agent', active: false };
    return { kind: 'launchd agent', active: !failed(deps.launchctl(['print', `gui/${deps.uid}/${BACKUP_AGENT_LABEL}`])) };
  }
  return { kind: null, active: false };
}
