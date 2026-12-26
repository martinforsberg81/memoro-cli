/** Read the standing deploy and its remote release metadata without loading
 * the runner, commands or provider operations. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { workRoot } from './paths.js';

const short = sha => String(sha || '').slice(0, 7);

export const STANDING_SCHEMA = 'mc-deploy-standing';
export const standingPath = (root) => join(root, 'runner', 'deploy-standing.json');

export function readStanding({ root = workRoot() } = {}) {
  let text;
  try { text = readFileSync(standingPath(root), 'utf8'); } catch (error) {
    if (error?.code === 'ENOENT') return { deploy: null };
    throw error;
  }
  const value = JSON.parse(text);
  if (value?.schema !== STANDING_SCHEMA || value.version !== 1) throw new Error(`invalid standing deploy: ${standingPath(root)}`);
  return { deploy: value.deploy || null, ...(value.release ? { release: value.release } : {}),
    ...(value.lastRelease ? { lastRelease: value.lastRelease } : {}), ...(value.act ? { act: value.act } : {}) };
}

export function releaseDesk(root) {
  const { release, act, lastRelease } = readStanding({ root });
  const items = [];
  if (release?.state === 'waiting' || release?.state === 'stopped') items.push({ tag: release.tag, at: release.prepared,
    title: release.state === 'waiting' ? `${short(release.sha)} is tested and waits for your press — ${release.url}` : release.lines.at(-1),
    ...(release.state === 'waiting' ? { release_url: release.url } : {}) });
  if (act?.state === 'stopped' && act.by !== 'runner' && act.tag === lastRelease?.tag) items.push({ tag: `take-back:${act.tag}`, at: act.started, title: act.why });
  return items;
}

