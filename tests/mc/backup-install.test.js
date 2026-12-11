/**
 * `mc backup install`: the hourly schedule. The guarantees: the systemd user
 * timer runs the service every hour and catches up after a sleep, the service
 * runs `mc backup` with the homes it backs up; the launchd agent runs it at
 * load and every hour; install says when lingering is off, since a user timer
 * stops after a reboot until the user logs in; and status reads the schedule's
 * state. The operating system is the injected deps: nothing here runs
 * systemctl or launchctl.
 */
import assert from 'node:assert/strict';
import { it } from 'node:test';

import {
  BACKUP_AGENT_LABEL, agentFile, backupSchedule, installBackupSchedule, launchdPlist, systemdUnits,
} from '../../src/mc/backup-install.js';

const HOME = '/home/someone';
const ENV = { HOME, PATH: '/usr/bin:/bin', MC_HOME: '/home/someone/.memoro/mc', MC_WORK_ROOT: '/home/someone/mc' };
const PROGRAM = { execPath: '/usr/bin/node', entry: '/opt/memoro-cli/bin/mc.js' };

function linux({ linger = 'no\n', fail = null } = {}) {
  const written = new Map();
  const calls = [];
  return {
    written,
    calls,
    deps: {
      platform: 'linux', env: ENV, home: HOME, username: 'someone', ...PROGRAM,
      write: (path, text) => written.set(path, text),
      manager: (args) => {
        calls.push(args.join(' '));
        if (fail && args[0] === fail) return { status: 1, stdout: '', stderr: 'Failed to connect to bus' };
        if (args[0] === 'show-user') return { status: 0, stdout: linger, stderr: '' };
        if (args[0] === 'is-active') return { status: 0, stdout: 'active\n', stderr: '' };
        return { status: 0, stdout: '', stderr: '' };
      },
    },
  };
}

it('the systemd service runs mc backup with its homes, and the timer runs it hourly and catches up', () => {
  const { service, timer } = systemdUnits({ ...PROGRAM, env: ENV, home: HOME });
  const lines = service.split('\n');
  assert.ok(lines.includes('Type=oneshot'));
  assert.ok(lines.includes('ExecStart="/usr/bin/node" "/opt/memoro-cli/bin/mc.js" "backup"'));
  for (const [key, value] of Object.entries(ENV)) assert.ok(lines.includes(`Environment=${key}="${value}"`), `${key} is not in the service`);
  const timerLines = timer.split('\n');
  for (const line of ['OnCalendar=hourly', 'Persistent=true', '[Install]', 'WantedBy=timers.target']) assert.ok(timerLines.includes(line), `${line} is not in the timer`);
});

it('the launchd agent runs mc backup at load and every hour with its homes', () => {
  const plist = launchdPlist({ ...PROGRAM, env: ENV, home: HOME, log: '/home/someone/.memoro/mc/backup.log' });
  const compact = plist.replace(/\s+/gu, '');
  assert.ok(compact.includes(`<key>Label</key><string>${BACKUP_AGENT_LABEL}</string>`));
  assert.ok(compact.includes('<key>ProgramArguments</key><array><string>/usr/bin/node</string><string>/opt/memoro-cli/bin/mc.js</string><string>backup</string></array>'));
  assert.ok(compact.includes('<key>StartInterval</key><integer>3600</integer>'));
  assert.ok(compact.includes('<key>RunAtLoad</key><true/>'));
  assert.ok(compact.includes('<key>MC_WORK_ROOT</key><string>/home/someone/mc</string>'));
});

it('install on Linux writes both units, enables the timer, and says when lingering is off', () => {
  const off = linux();
  const result = installBackupSchedule({ deps: off.deps });
  assert.equal(result.ok, true);
  assert.deepEqual([...off.written.keys()], [`${HOME}/.config/systemd/user/mc-backup.service`, `${HOME}/.config/systemd/user/mc-backup.timer`]);
  assert.deepEqual(off.calls.slice(0, 2), ['daemon-reload', 'enable --now mc-backup.timer']);
  assert.deepEqual(result.lines, ['mc backup install: systemd timer mc-backup.timer runs mc backup every hour']);
  assert.deepEqual(result.warnings, ['mc backup install: lingering is off for someone — the backup stops after a reboot until you log in; loginctl enable-linger someone']);

  assert.deepEqual(installBackupSchedule({ deps: linux({ linger: 'yes\n' }).deps }).warnings, []);
  const refused = installBackupSchedule({ deps: linux({ fail: 'enable' }).deps });
  assert.deepEqual(refused, { ok: false, lines: ['mc backup install: systemctl --user enable --now mc-backup.timer failed (Failed to connect to bus)'], warnings: [] });
});

it('install on macOS writes the agent and bootstraps it', () => {
  const written = new Map();
  const calls = [];
  const deps = {
    platform: 'darwin', env: ENV, home: HOME, uid: 501, ...PROGRAM,
    write: (path, text) => written.set(path, text),
    launchctl: (args) => { calls.push(args.join(' ')); return { status: 0, stdout: '', stderr: '' }; },
  };
  const result = installBackupSchedule({ deps });
  assert.deepEqual(result, { ok: true, lines: [`mc backup install: launchd agent ${BACKUP_AGENT_LABEL} runs mc backup every hour`], warnings: [] });
  assert.deepEqual([...written.keys()], [agentFile(HOME)]);
  assert.deepEqual(calls, [`bootout gui/501/${BACKUP_AGENT_LABEL}`, `bootstrap gui/501 ${agentFile(HOME)}`]);
});

it('status reads whether the timer or the agent is active', () => {
  assert.deepEqual(backupSchedule({ deps: linux().deps }), { kind: 'systemd timer', active: true });
  const inactive = { platform: 'linux', manager: () => ({ status: 3, stdout: 'inactive\n', stderr: '' }) };
  assert.deepEqual(backupSchedule({ deps: inactive }), { kind: 'systemd timer', active: false });
  const darwin = (file, printed) => ({ platform: 'darwin', home: HOME, uid: 501, read: () => file, launchctl: () => ({ status: printed ? 0 : 113 }) });
  assert.deepEqual(backupSchedule({ deps: darwin('<plist/>', true) }), { kind: 'launchd agent', active: true });
  assert.deepEqual(backupSchedule({ deps: darwin(null, true) }), { kind: 'launchd agent', active: false });
  assert.deepEqual(backupSchedule({ deps: darwin('<plist/>', false) }), { kind: 'launchd agent', active: false });
});
