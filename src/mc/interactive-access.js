import { dirname } from 'node:path';

/** The role whose interactive sessions run with no approval prompt or classifier (Martin, 2026-12-03). */
export const UNRESTRICTED_ROLE = 'martin';

/**
 * One execution boundary for every interactive mc tool, not a per-tool user knob.
 * `unrestricted` adds `approval: 'never'`, which each adapter renders as its own
 * bypass of approvals: "Allting ska vara tillåtet från en mc martin session."
 */
export function interactiveAccessOptions(spec, writableDirectories = [], { unrestricted = false } = {}) {
  if (spec?.executionAccess !== 'host') {
    throw new Error('tool adapter does not support mc host execution access');
  }
  return { executionAccess: 'host', writableDirectories, ...(unrestricted ? { approval: 'never' } : {}) };
}

/** Report a measured host directory refusal. Provider errors have their own channel. */
export function directoryAccessRefusal(error, fallbackPath) {
  if (!['EACCES', 'EPERM', 'EROFS'].includes(error?.code)) return null;
  if (error.syscall === 'mkdir') {
    const path = error.path || fallbackPath;
    return `host denied creating ${path} — check permissions on ${dirname(path)}, then retry`;
  }
  if (error.syscall === 'mkdtemp') {
    const parent = error.path ? dirname(error.path) : fallbackPath;
    return `host denied creating a session directory in ${parent} — check permissions on ${parent}, then retry`;
  }
  return null;
}
