/** Area-page choices shared by the suggestion catalogue and daily signals. */
import { existsSync } from 'node:fs';
import { JEV_MODEL } from './jev.js';
import { defaultRepos } from './repos.js';
import { runAsync as runGitAsync } from './git.js';
import { AREAS_PATH, checkAreas } from './areas.js';
import { pageSlug } from './area-proposals.js';

/** The probability at which jev's area is taken. */
export const CATALOG_THRESHOLD = 0.6;

/**
 * jev's options: one per area page the repository declares, keyed by the page's slug
 * with `_` for `-`, described by the names and coverage of the areas on it.
 * `{ criteria: { key: description }, slugOf: { key: slug } }`.
 */
export function pageCriteria(areas = []) {
  const pages = new Map();
  for (const area of areas) {
    if (typeof area.page !== 'string' || !area.page.trim()) continue;
    const slug = pageSlug(area.page);
    if (!pages.has(slug)) pages.set(slug, []);
    pages.get(slug).push(`${area.name}: ${area.covers}`);
  }
  const criteria = {};
  const slugOf = {};
  for (const [slug, parts] of [...pages].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const key = slug.replace(/-/gu, '_');
    criteria[key] = parts.join(' ');
    slugOf[key] = slug;
  }
  return { criteria, slugOf };
}

/** jev's choice from a response, or null when the response does not hold one of the keys with a probability. */
export function readChoice(response, criteria) {
  const area = response?.answers?.area;
  const choice = area?.choice;
  const p = area?.probabilities?.[choice];
  if (typeof choice !== 'string' || !Object.hasOwn(criteria, choice)) return null;
  if (typeof p !== 'number' || !Number.isFinite(p) || p < 0 || p > 1) return null;
  return { choice, p, probabilities: area.probabilities, model: typeof response.model === 'string' ? response.model : JEV_MODEL };
}

export async function repositoryAreas(repoName, env, git = realGit) {
  const repo = defaultRepos(env).find((one) => one.name === repoName);
  if (!repo || !existsSync(repo.git)) return { problem: `no ${repoName} repository on this machine` };
  const shown = await git(repo.path, ['show', `origin/main:${AREAS_PATH}`]);
  if (!shown) return { problem: `${repoName}'s ${AREAS_PATH} cannot be read on origin/main` };
  const read = checkAreas(shown, `${repoName}'s ${AREAS_PATH}`);
  return read.ok ? { areas: read.areas } : { problem: read.reason };
}

const realGit = (cwd, args) => runGitAsync(undefined, ['-C', cwd, ...args], { timeoutMs: 20_000 })
  .then((r) => (r.error || r.status !== 0 ? null : String(r.stdout || '')));
