/**
 * What the radar reads: memoro's `docs/legal/sources.json`, checked against its provider register, so a
 * provider that counts and a country cannot lose their addresses without the radar saying so.
 */
import { createHash } from 'node:crypto';

import { gitIn, memoroRef, memoroRepo } from './legal-session.js';

export const KINDS = Object.freeze(['terms', 'sub-processors', 'notices']);
export const COUNTRIES = Object.freeze({ eu: 'EU', se: 'Sweden', dk: 'Denmark' });
const SOURCES = 'docs/legal/sources.json';
const REGISTER = 'docs/legal/provider-register.md';
const OUT = /^[*`\s]*(?:removed|retired|dormant)\b/u;

/** The ids of the register that are not dormant, removed or retired. */
export function registerIds(text) {
  const ids = new Set();
  let section = null;
  let table = false;
  for (const line of String(text).split('\n')) {
    const heading = /^#{1,6}\s+(.*?)\s*$/u.exec(line);
    if (heading) { section = /^`([a-z0-9-]+)`$/u.exec(heading[1])?.[1] ?? null; table = false; continue; }
    if (!line.startsWith('|')) { table = false; continue; }
    const cells = line.split('|').slice(1, -1).map((cell) => cell.trim());
    if (section && cells[0] === 'State / evidence') { if (!OUT.test(cells[1] ?? '')) ids.add(section); continue; }
    if (cells[0] === 'Stable ID') { table = true; continue; }
    const id = table ? /^`([a-z0-9-]+)`$/u.exec(cells[0])?.[1] : null;
    if (id && !cells.slice(1).some((cell) => OUT.test(cell))) ids.add(id);
  }
  return [...ids];
}

const short = (text) => createHash('sha256').update(text).digest('hex').slice(0, 10);

/**
 * `{ entries, missing }`. An entry is one address or search: `{ id, group, who, kind, url, search, what,
 * hours, reader, label }`. `missing` names what has no address at all.
 */
export function sourceList(list, registered) {
  const entries = [];
  const missing = [];
  const add = (group, who, kind, one, label) => {
    if (one.read === 'none') return;
    const search = one.read === 'search';
    entries.push({ id: short(`${group} ${who} ${kind} ${one.url ?? one.what ?? ''}`), group, who, kind, label,
      url: one.url ?? null, search, what: one.what ?? null, hours: one.hours ?? null, reader: one.reader ?? null });
  };
  for (const provider of list.providers ?? []) {
    for (const one of provider.sources ?? []) add('providers', provider.name, one.kind, one, `${provider.name}, ${one.kind}`);
    for (const kind of KINDS) {
      if (!(provider.sources ?? []).some((one) => one.kind === kind && (one.url || one.what || one.why))) missing.push({ group: 'providers', label: `${provider.name}, ${kind}` });
    }
  }
  const covered = new Set((list.providers ?? []).flatMap((provider) => provider.register ?? []));
  for (const id of registered) if (!covered.has(id)) missing.push({ group: 'providers', label: `${id}, no addresses` });
  for (const [country, name] of Object.entries(COUNTRIES)) {
    const found = list.law?.[country] ?? [];
    for (const one of found) add('law', country, one.name, one, `${name}, ${one.name}`);
    if (!found.some((one) => one.url || one.what)) missing.push({ group: 'law', label: `${name}, no addresses` });
  }
  return { entries, missing };
}

/** The list as main has it (`MC_LEGAL_REF` names another ref), fetched first when that is main. */
export function readSources(env) {
  const checkout = memoroRepo(env)?.checkout;
  if (!checkout) throw new Error('memoro has no checkout here');
  const ref = memoroRef(env);
  if (ref === 'origin/main') {
    const fetched = gitIn(checkout, ['fetch', '-q', 'origin', 'main'], { timeout: 60_000 });
    if (!fetched.ok) throw new Error('memoro main could not be refreshed for radar');
  }
  const show = (path) => {
    const done = gitIn(checkout, ['show', `${ref}:${path}`]);
    if (!done.ok) throw new Error(`memoro has no ${path} at ${ref}`);
    return done.stdout;
  };
  let list;
  try { list = JSON.parse(show(SOURCES)); } catch (error) { throw new Error(`${SOURCES} cannot be read: ${error.message}`); }
  return sourceList(list, registerIds(show(REGISTER)));
}

/** Whether `now` is inside the hours an address may be fetched in. */
export function withinHours(hours, now) {
  if (!hours) return true;
  const at = new Intl.DateTimeFormat('en-GB', { timeZone: hours.zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(now);
  return at >= hours.from && at < hours.to;
}
