/**
 * The settings for sessions run in Claude Code's cloud (docs/technical/mc-cloud.md).
 *
 * `~/.memoro/mc/cloud.json`: `lanes` (how many at once, beside and not inside `mc run lanes`; 0 is off), `kinds` (which
 * goal sessions may be started there), `address` (the https origin the cloud reaches this server's door on) and
 * `environment` (the cloud environment that holds the door's key). Read live, like the lane count.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { writeJsonAtomic } from './atomic-write.js';
import { mcHome } from './paths.js';

/** The goal sessions the runner can start in the cloud, by the kind `goalWork` gives them. */
export const CLOUD_KINDS = Object.freeze(['build', 'repair', 'review', 'mend']);
export const CLOUD_LANES_MAX = 16;
/** A goal with this file in its directory is worked on mc-server only: written by a cloud session that cannot finish it there, or by hand. */
export const STAYS_HERE_FILE = 'STAYS-ON-MC-SERVER.md';
/** Cloud lanes are numbered from here, so a lane file never names a local lane. */
export const CLOUD_LANE_BASE = 1000;
export const DOOR_PORT = 8977;

export const cloudConfigPath = (root = mcHome()) => join(root, 'cloud.json');
export const cloudKeyPath = (root = mcHome()) => join(root, 'cloud-key');

const isOrigin = (value) => {
  try { const url = new URL(value); return url.protocol === 'https:' && url.origin === value; } catch { return false; }
};

/** What is wrong with a setting, or null. */
export function cloudSettingProblem(name, value) {
  if (name === 'lanes') return Number.isInteger(value) && value >= 0 && value <= CLOUD_LANES_MAX ? null : `lanes is a number from 0 to ${CLOUD_LANES_MAX}`;
  if (name === 'kinds') return Array.isArray(value) && value.length && value.every((kind) => CLOUD_KINDS.includes(kind)) ? null : `kinds are one or more of ${CLOUD_KINDS.join(', ')}`;
  if (name === 'address') return isOrigin(value) ? null : 'the address is an https origin, https://<host>, with no path';
  if (name === 'environment') return /^env_[A-Za-z0-9]+$/u.test(value ?? '') ? null : 'the environment is its id, env_…';
  return `no cloud setting ${name}`;
}

/** The settings as they are now; a missing or invalid one has its default, and without an address or environment nothing starts (`ready`). */
export function readCloudConfig({ root = mcHome(), read = (path) => readFileSync(path, 'utf8') } = {}) {
  let raw = {};
  try { raw = JSON.parse(read(cloudConfigPath(root))) ?? {}; } catch { raw = {}; }
  const take = (name, fallback) => (cloudSettingProblem(name, raw[name]) ? fallback : raw[name]);
  const config = { lanes: take('lanes', 0), kinds: take('kinds', ['build']), address: take('address', null), environment: take('environment', null) };
  return { ...config, ready: Boolean(config.address && config.environment) };
}

export function writeCloudConfig(change, { root = mcHome() } = {}) {
  for (const [name, value] of Object.entries(change)) {
    const problem = cloudSettingProblem(name, value);
    if (problem) throw new RangeError(problem);
  }
  const { ready: _ready, ...now } = readCloudConfig({ root });
  writeJsonAtomic(cloudConfigPath(root), { ...now, ...change });
  return readCloudConfig({ root });
}
