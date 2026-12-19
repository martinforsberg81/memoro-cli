/** Daily signals from the digest's state and the already-catalogued suggestions. */
import { readdirSync, readFileSync, statSync, utimesSync } from 'node:fs';
import { join } from 'node:path';

import { areasHome, FALLBACK_AREAS } from './area-proposals.js';
import { writeFileAtomic } from './atomic-write.js';
import { CATALOG_THRESHOLD, pageCriteria, readChoice, repositoryAreas } from './intake-areas.js';
import { askJev, JEV_KEY, JEV_MODEL, redactText, redactValue, secretsOf } from './jev.js';
import { readKeysDotenv } from './keys-dotenv.js';

const DAY_MS = 86_400_000;
const dayOf = (now) => now.toISOString().slice(0, 10);
const daysBetween = (later, earlier) => (Date.parse(later) - Date.parse(earlier)) / DAY_MS;
const identity = (signal) => `${signal.kind}:${signal.key}`;
const clip = (value, max = 110) => {
  const line = String(value || '').replace(/\s+/gu, ' ').trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};

function section(text, heading) {
  const lines = text.split('\n');
  const at = lines.indexOf(`## ${heading}`);
  if (at < 0) return null;
  const end = lines.findIndex((line, i) => i > at && line.startsWith('## '));
  return lines.slice(at + 1, end < 0 ? undefined : end).join('\n');
}

/** Old digests carry read failures in their sections, not in the state block. */
function sourceRead(digest, repo, kind, key) {
  let heading;
  if (repo === 'memoro-cli') heading = 'mc itself — this machine';
  else if (kind === 'fingerprint') heading = 'Error fingerprints';
  else if (key === 'deploy-stale') heading = 'Deploy';
  else if (key.startsWith('health-') || key.startsWith('d1-')) heading = 'Health';
  else heading = 'Operations';
  const body = section(digest.text, heading);
  // The standalone v1 state block also serves as a historical snapshot.
  if (body === null) return !/^## /mu.test(digest.text);
  if (repo === 'memoro' && key.startsWith('d1-') && kind === 'condition') {
    // A failed D1 request IS a condition, except when the collector was offline.
    return !digest.text.includes('This machine could not reach the network in this run:') && body.includes('`/ping-d1`');
  }
  if (repo === 'memoro' && kind === 'condition' && key.startsWith('health-')) {
    return body.includes('`/admin/health`') && !/^`\/admin\/health`: _could not read:/mu.test(body);
  }
  if (kind === 'condition' && key === 'deploy-stale') return !/^- Age: unknown/mu.test(body);
  return !/^_could not read:/mu.test(body);
}

/** The latest reading holding a key, plus up to seven previous daily rates. */
export function fingerprintTrend({ key, count, day, history, repo, threshold }) {
  const readings = history.filter((digest) => digest.state.fingerprints.has(key) && sourceRead(digest, repo, 'fingerprint', key));
  const rate = (laterDay, laterCount, earlier) => earlier
    ? (laterCount - earlier.state.fingerprints.get(key)) / daysBetween(laterDay, earlier.day)
    : laterCount;
  const increase = rate(day, count, readings[0]);
  if (!readings.length) return { increase, trend: 'new' };
  const past = readings.slice(0, 7).map((digest, i) => rate(digest.day, digest.state.fingerprints.get(key), readings[i + 1]));
  const mean = past.reduce((sum, value) => sum + value, 0) / past.length;
  return { increase, trend: increase >= threshold && increase >= 2 * mean ? 'rising' : 'standing' };
}

const criticalCondition = /^(?:d1-unreachable|d1-unhealthy|health-.+|nightly-tasks-failed|nightly-stale|operations-action-.+)$/u;

/** Every current key, including those that will not appear in the delta bullets. */
export function digestSignals({ repo, now, fingerprints, failing, history, threshold }) {
  const signals = [];
  for (const row of fingerprints) {
    const { fingerprint: key, count, message } = row;
    const { increase, trend } = fingerprintTrend({ key, count, day: dayOf(now), history, repo, threshold });
    const critical = repo === 'memoro' && trend !== 'standing' && increase >= threshold;
    signals.push({ repo, kind: 'fingerprint', key, count, trend, increase,
      line: `${count}× ${row.status} — ${clip(message)}`, critical,
      criticalReason: critical ? `${trend}, +${Number(increase.toFixed(2))} a day` : null });
  }
  for (const key of failing) {
    const baseline = history.find((digest) => sourceRead(digest, repo, 'condition', key));
    const trend = baseline?.state.failing.has(key) ? 'standing' : 'new';
    const critical = repo === 'memoro' && trend === 'new' && criticalCondition.test(key);
    signals.push({ repo, kind: 'condition', key, count: 1, trend, increase: trend === 'new' ? 1 : 0,
      line: `failing ${key}`, critical, criticalReason: critical ? 'newly failing condition' : null });
  }
  return signals;
}

export const signalsName = (now, repo) => `signals-${repo}-${dayOf(now)}.jsonl`;

function list(path) {
  try { return readdirSync(path).sort(); } catch { return []; }
}

function jsonLines(path) {
  try {
    return readFileSync(path, 'utf8').split('\n').flatMap((line) => {
      try { return [JSON.parse(line)]; } catch { return []; }
    });
  } catch { return []; }
}

function earlierFiles(root, repo, now) {
  const day = dayOf(now);
  return list(root).filter((name) => /^\d{4}-\d{2}-\d{2}$/u.test(name) && name <= day).reverse()
    .flatMap((date) => {
      const path = join(root, date, `signals-${repo}-${date}.jsonl`);
      try { return [{ date, path, time: statSync(path).mtimeMs }]; } catch { return []; }
    });
}

/** A catalogue row already has its area: no text, id or second jev call is needed. */
function suggestionSignals({ env, repo, after, now }) {
  const root = join(areasHome(env), repo);
  return list(root).flatMap((slug) => jsonLines(join(root, slug, 'suggestions', 'catalog.jsonl')))
    .filter((row) => row && Date.parse(row.at) > after && Date.parse(row.at) <= now.getTime()
      && typeof row.file === 'string' && typeof row.area === 'string')
    .map((row) => ({ repo, kind: 'suggestion', key: row.file, count: row.ids?.length ?? 1,
      trend: 'new', increase: row.ids?.length ?? 1, at: row.at, area: row.area,
      areaSource: 'catalogue', areaReason: row.why || 'area from catalogue', critical: false, criticalReason: null }));
}

async function areaChooser(repo, env, deps) {
  const fallback = repo === 'memoro' ? FALLBACK_AREAS.memoro : FALLBACK_AREAS.mc;
  const fail = (areaReason) => ({ area: fallback, areaSource: 'fallback', areaReason });
  let criteria, slugOf;
  try {
    const listed = await (deps.areas || repositoryAreas)(repo, env);
    if (listed.problem) return () => fail(listed.problem);
    ({ criteria, slugOf } = pageCriteria(listed.areas));
  } catch { return () => fail('area declaration cannot be read'); }
  const keys = Object.keys(criteria);
  if (!keys.length) return () => fail('no declared area page');
  if (keys.length === 1) return () => ({ area: `${repo}/${slugOf[keys[0]]}`, areaSource: 'single-page', areaReason: 'only declared area page' });
  let values;
  try { values = (deps.readKeys || (() => readKeysDotenv({ env, home: env.HOME || process.env.HOME }).values))(); }
  catch { return () => fail('jev keys source cannot be read'); }
  const key = values?.[JEV_KEY];
  if (!key) return () => fail(`no ${JEV_KEY} in the mc keys source`);
  const secrets = secretsOf(values);
  return async (signal) => {
    try {
      const body = redactValue({ model: JEV_MODEL,
        state: { signal: { key: signal.key, kind: signal.kind, line: signal.line }, areas: criteria },
        questions: { area: { type: 'choice', instructions: `Which area of ${repo} does this production signal concern, given what each area covers`, criteria } },
      }, secrets);
      const asked = await (deps.ask || askJev)({ body, key });
      const choice = readChoice(asked?.response, criteria);
      if (!choice) return fail(redactText(`jev gave no answer (${asked?.unavailable || asked?.limit || 'malformed response'})`, secrets));
      const areaReason = redactText(`${slugOf[choice.choice]} at p ${choice.p.toFixed(2)} (${choice.model})`, secrets);
      if (choice.p < CATALOG_THRESHOLD) return fail(`no clear area: ${areaReason}, under ${CATALOG_THRESHOLD.toFixed(2)}`);
      return { area: `${repo}/${slugOf[choice.choice]}`, areaSource: 'jev', areaReason };
    } catch { return fail('jev call failed'); }
  };
}

/** Read the most recent categorisation per key, retrying fallbacks on reappearance. */
export async function collectSignals({ env, now, repo, root, signals, deps = {} }) {
  const earlier = earlierFiles(root, repo, now);
  const known = new Map();
  for (const file of earlier) {
    for (const row of jsonLines(file.path)) {
      if (row?.repo === repo && row.areaSource === 'jev' && typeof row.area === 'string' && !known.has(identity(row))) {
        known.set(identity(row), { area: row.area, areaSource: row.areaSource, areaReason: row.areaReason });
      }
    }
  }
  let choose;
  const rows = [];
  for (const signal of signals) {
    let area = known.get(identity(signal));
    if (!area) {
      choose ??= await areaChooser(repo, env, deps);
      area = await choose(signal);
    }
    rows.push({ ...signal, ...area });
  }
  // A retry replaces the day's file, so keep its day's catalogue window.
  // Use collection time as the watermark, not the later completion time of jev.
  const previous = earlier.find((file) => file.date < dayOf(now));
  rows.push(...suggestionSignals({ env, repo, after: previous?.time ?? -Infinity, now }));
  const path = join(root, dayOf(now), signalsName(now, repo));
  return { path, rows };
}

/** Publish the signal file only after its corresponding digest exists. */
export function writeSignals({ path, rows }, now) {
  writeFileAtomic(path, rows.map((row) => `${JSON.stringify(row)}\n`).join(''));
  utimesSync(path, now, now);
}
