/**
 * The follow-ups of a horizon: desk acts in `~/mc/martin/horizons/<slug>/acts.json`, beside `horizon.json`, with the
 * keys and states of a programme's (programme-record.js). A horizon has no build, so each says what it waits for, and
 * `deploy:<programme>[,<programme>]` names the programmes that must be out, live or archived. Every write is made
 * under the horizon store's lock, so an act is not declared while its horizon is marked reached or dropped.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { deployedProgrammes, isHorizonAfter } from './act-conditions.js';
import { horizonsDir, updateDeskHorizons } from './desk-horizons.js';
import { listDirsOf, readTextOrNull } from './goals.js';
import { archivedProgramsHome, programsHome } from './paths.js';
import { actsProblems, changedActs, openActs } from './programme-record.js';

export const HORIZON_ACTS_FILE = 'acts.json';
export const HORIZON_ACTS_SCHEMA = 'mc-horizon-acts';
export const HORIZON_AFTER_FORMS = '<YYYY-MM-DD>, act:<n> or deploy:<programme>[,<programme>]';

/**
 * The acts of the horizon in `dir`: `{ status: 'valid', acts }`, `acts` empty when none was ever declared, or
 * `{ status: 'invalid' }` for a file that cannot be read, which says nothing about them.
 */
export function readHorizonActs(dir, { read = readTextOrNull, exists = existsSync } = {}) {
  const path = join(dir, HORIZON_ACTS_FILE);
  if (!exists(path)) return { status: 'valid', acts: [] };
  let value;
  try { value = JSON.parse(read(path)); } catch { return { status: 'invalid' }; }
  if (value?.schema !== HORIZON_ACTS_SCHEMA || actsProblems(value.acts, { takes: isHorizonAfter, forms: HORIZON_AFTER_FORMS }).length) return { status: 'invalid' };
  return { status: 'valid', acts: value.acts };
}

/** Where the programme `name` is read: its live directory, else its newest archived one (`<name>`, `<name>-<n>`), else null. */
export function programmeHome(name, { env = process.env, home = programsHome(env), list = listDirsOf, exists = existsSync } = {}) {
  if (exists(join(home, name))) return { dir: join(home, name), archived: false };
  const archive = archivedProgramsHome(env);
  const places = list(archive)
    .map((entry) => ({ entry, at: entry === name ? 1 : entry.startsWith(`${name}-`) && /^\d+$/u.test(entry.slice(name.length + 1)) ? Number(entry.slice(name.length + 1)) : 0 }))
    .filter((place) => place.at)
    .sort((a, b) => b.at - a.at);
  return places.length ? { dir: join(archive, places[0].entry), archived: true } : null;
}

const unreadableActs = (slug) => `horizon ${slug} has desk acts that cannot be read; they are left as they are`;

/**
 * One desk act of the horizon `slug` declared, changed or closed: `changedActs` on a fresh read inside the store's
 * lock. A horizon that is not open takes no change, and a programme `--after` names must be known. Returns
 * `{ act, acts }`, or `{ error }` with `usage` when the call lacked something; nothing is written then.
 */
export function changeHorizonActs(slug, change, { env = process.env, lock, now = new Date(), dueSince } = {}) {
  const at = now.toISOString().replace(/\.\d{3}Z$/u, 'Z');
  return updateDeskHorizons(({ horizons, unreadable }) => {
    if (unreadable.includes(slug)) return { error: `horizon ${slug} has a record that cannot be read; it is left as it is` };
    const record = horizons.find((one) => one.slug === slug);
    if (!record) return { error: `unknown horizon ${slug}` };
    if (record.state !== 'open') return { error: `horizon ${slug} is ${record.state} — its desk acts are no longer changed` };
    const held = readHorizonActs(join(horizonsDir(env), slug));
    if (held.status !== 'valid') return { error: unreadableActs(slug) };
    const named = (change.when?.after ?? []).flatMap((value) => deployedProgrammes(value) ?? []);
    const unknown = named.find((name) => !programmeHome(name, { env }));
    if (unknown) return { error: `no programme ${unknown}, live or archived — mc programs list` };
    const changed = changedActs(held.acts, change, { name: `horizon ${slug}`, command: `mc martin horizon act ${slug}`, at, dueSince });
    if (changed.problem) return { error: changed.problem, usage: Boolean(changed.usage) };
    const text = `${JSON.stringify({ schema: HORIZON_ACTS_SCHEMA, version: 1, acts: changed.acts }, null, 2)}\n`;
    return { files: [{ slug, name: HORIZON_ACTS_FILE, text }], records: [], act: changed.act, acts: changed.acts };
  }, { env, ...(lock ? { lock } : {}) });
}

/** Why the horizon `slug` is not marked reached or dropped: the first of its open follow-ups, or acts nothing can read; else null. */
export function openHorizonActProblem(slug, { env = process.env } = {}) {
  const held = readHorizonActs(join(horizonsDir(env), slug));
  if (held.status !== 'valid') return unreadableActs(slug);
  const [first] = openActs({ acts: held.acts });
  return first ? `horizon ${slug} has an open follow-up ${first.n} — close or drop it first` : null;
}
