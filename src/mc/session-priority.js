/**
 * What the runner's sessions get of the machine while a whole test of memoro
 * may be running beside them: less of it, and never a stop or a refusal.
 *
 * Three places hold a session's work. Its own processes run at nice 10, which
 * everything they start inherits. A container it starts runs under the Docker
 * daemon, outside that, so the session's `docker` adds a smaller CPU share. A
 * browser it opens moves itself into a systemd scope of its own. Where the CPU
 * controller reaches that scope, it is a group of its own and nice says nothing
 * against the other groups, so it gets a lower CPU weight. Where it does not
 * (no `cpu.weight` in the scope), nice already counts across it and the scope is
 * left as it is: setting a weight would turn the controller on for every group
 * beside it, interactive ones included.
 */
import { chmodSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { getPriority, setPriority } from 'node:os';
import { join } from 'node:path';

import { runTool } from './child-async.js';

export const SESSION_NICE = 10;
/** `docker run --cpu-shares`: runc 1.3 makes a cgroup weight of about 11 of it, against the default 100. */
export const SESSION_CPU_SHARES = 56;
export const BROWSER_SCOPE_WEIGHT = 11;
export const SESSION_CARE_MS = 10_000;
/** One Postgres server that every checkout's tests share, the whole test's among them. */
export const SHARED_CONTAINER = 'memoro-postgres-test';

function threadsOf(pid) {
  try { return readdirSync(`/proc/${pid}/task`).map(Number).filter(Boolean); } catch { return []; }
}

/** A session that has just started: it and every thread it has go to nice 10. */
export function lowerPriority(pid, { set = setPriority, threads = threadsOf } = {}) {
  for (const id of new Set([pid, ...threads(pid)])) {
    try { set(id, SESSION_NICE); } catch { /* ended, or lower already */ }
  }
}

/**
 * The session's `docker`: the real one found further down PATH, with a CPU
 * share added to `run` and `create`. A share the caller names later wins, and
 * the shared test server is left as it is.
 */
export function dockerShim(dir) {
  const quoted = `'${String(dir).replaceAll("'", "'\\''")}'`;
  return `#!/bin/sh
# Written by mc run: a container started by a runner session gets a smaller CPU share.
real=
old_ifs=$IFS
IFS=:
for d in $PATH; do
  [ "$d" = ${quoted} ] && continue
  if [ -x "$d/docker" ]; then real="$d/docker"; break; fi
done
IFS=$old_ifs
[ -n "$real" ] || { echo 'docker: command not found' >&2; exit 127; }
at=0
n=0
skip=0
shared=0
for a in "$@"; do
  [ "$a" = '${SHARED_CONTAINER}' ] && shared=1
done
for a in "$@"; do
  n=$((n+1))
  if [ "$skip" = 1 ]; then skip=0; continue; fi
  case "$a" in
    -H|--host|-c|--context|--config|-l|--log-level|--tlscacert|--tlscert|--tlskey) skip=1 ;;
    -*|container) ;;
    run|create) at=$n; break ;;
    *) break ;;
  esac
done
if [ "$at" -gt 0 ] && [ "$shared" = 0 ]; then
  total=$#
  n=0
  while [ "$n" -lt "$total" ]; do
    n=$((n+1))
    a=$1
    shift
    set -- "$@" "$a"
    if [ "$n" -eq "$at" ]; then set -- "$@" '--cpu-shares=${SESSION_CPU_SHARES}'; fi
  done
fi
exec "$real" "$@"
`;
}

/** `<home>/shims` with the `docker` above in it; the PATH entry, or null where it could not be written. */
export function sessionShims(home) {
  const dir = join(home, 'shims');
  const file = join(dir, 'docker');
  const script = dockerShim(dir);
  try {
    let held = null;
    try { held = readFileSync(file, 'utf8'); } catch { /* not written yet */ }
    if (held !== script) {
      mkdirSync(dir, { recursive: true });
      const next = `${file}.${process.pid}`;
      writeFileSync(next, script);
      chmodSync(next, 0o755);
      renameSync(next, file);
    }
    return dir;
  } catch { return null; }
}

/**
 * The browsers a session opened: each Chromium scope of this user in which
 * every process runs at a session's priority gets the lower weight. A browser a
 * person opened has a process at 0 and is left alone.
 */
export async function lowerBrowserScopes({
  platform = process.platform, uid = process.getuid?.(), cgroups = '/sys/fs/cgroup',
  list = readdirSync, read = (path) => readFileSync(path, 'utf8'), priorityOf = getPriority, run = runTool,
} = {}) {
  if (platform !== 'linux' || uid === undefined) return [];
  const slice = join(cgroups, `user.slice/user-${uid}.slice/user@${uid}.service/app.slice`);
  let names = [];
  try { names = list(slice); } catch { return []; }
  const lowered = [];
  for (const name of names) {
    if (!/^app-org\.chromium\.Chromium-\d+\.scope$/u.test(name)) continue;
    try {
      if (Number(read(join(slice, name, 'cpu.weight'))) <= BROWSER_SCOPE_WEIGHT) continue;
      const pids = read(join(slice, name, 'cgroup.procs')).split('\n').map(Number).filter(Boolean);
      const behind = (pid) => { try { return priorityOf(pid) >= SESSION_NICE; } catch { return true; } };
      if (!pids.length || !pids.every(behind)) continue;
      const set = await run('systemctl', ['--user', 'set-property', '--runtime', name, `CPUWeight=${BROWSER_SCOPE_WEIGHT}`], { timeoutMs: 10_000 });
      if (set.status === 0) lowered.push(name);
    } catch { /* the scope ended while it was read */ }
  }
  return lowered;
}
