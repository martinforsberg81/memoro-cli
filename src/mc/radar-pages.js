/**
 * A radar address as lines of text, and what changed in them since the last reading. Markup, times of day and
 * ids are left out, so a page fetched twice reads the same; dates stay, because a moved date of effect is a
 * difference.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';

const FETCH_MS = 45_000;
const MOST_BYTES = 30 * 1024 * 1024;
const LEAST_TEXT = 200;
const fetchSignal = (signal) => signal ? AbortSignal.any([signal, AbortSignal.timeout(FETCH_MS)]) : AbortSignal.timeout(FETCH_MS);
const AGENT = 'Mozilla/5.0 (compatible; radar)';

const MONTH = '(?:jan|feb|mar|apr|may|maj|jun|jul|aug|sep|oct|okt|nov|dec)[a-z]*\\.?';
const DAY_NAME = '(?:(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*,?\\s*)?';
const DATE = `(?:\\d{4}-\\d{2}-\\d{2}|\\d{1,2}[ .]\\s?${MONTH},?\\s+\\d{4}|${MONTH}\\s+\\d{1,2},?\\s+\\d{4}|\\d{1,2}[/.]\\d{1,2}[/.]\\d{4})`;
const ZONE = '(?:\\s?(?:z|gmt|utc|cet|cest|est|edt|pst|pdt)\\b|\\s?[+-]\\d{2}:?\\d{2}\\b)?(?:\\s?[+-]\\d{2}:?\\d{2}\\b)?';
const CLOCK = `\\d{1,2}:\\d{2}(?::\\d{2}(?:\\.\\d+)?)?(?:\\s?[ap]\\.?m\\.?(?![a-z]))?${ZONE}`;
const STAMP = new RegExp(`(?<![\\w])(${DAY_NAME}${DATE})(?:t|,?\\s+(?:at\\s+|kl\\.?\\s+)?)${CLOCK}`, 'giu');
const TIME = new RegExp(`(?<![\\w:])${CLOCK}(?![\\w:])`, 'giu');
const AGO = /\b\d+\s+(?:seconds?|minutes?|hours?)\s+ago\b/giu;
/** Words that name a time without saying anything else. */
const LABEL = /^(?:(?:last|page|feed|build|builddate|lastbuilddate|generated|updated|modified|published|pubdate|retrieved|fetched|created|as|of|at|on|time|date|timestamp|systemdatum|genererad|datum)\b|[^\p{L}\p{N}])*$/iu;
const ID = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{16,}|1\d{9}(?:\d{3})?|(?=(?:[a-z_+=]*\d){4})(?=(?:\d*[a-z]){4})[a-z0-9_+=]{20,})$/iu;

/** The line without its times and ids, or '' when it holds nothing else. */
export function stableLine(raw) {
  const line = raw.replace(/\s+/gu, ' ').trim();
  if (!line) return '';
  const stamped = new RegExp(STAMP.source, 'iu').test(line);
  const without = line.replace(STAMP, ' ').replace(TIME, ' ').replace(AGO, ' ');
  // A line that was only a time stamp goes whole, date and all: it says when the page was made.
  if (without !== line && (stamped || !new RegExp(DATE, 'iu').test(line)) && LABEL.test(without)) return '';
  const bare = line.replace(/^"?[\w@.-]+"?\s*[:=]\s*/u, '').replace(/^["'(]+|["'),;]+$/gu, '');
  if (ID.test(bare)) return '';
  // Inside a sentence only the time of day goes; the date may be the news.
  return line.replace(STAMP, '$1').replace(TIME, '').replace(AGO, '').replace(/\s+/gu, ' ').trim();
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', aring: 'å', auml: 'ä', ouml: 'ö', Aring: 'Å', Auml: 'Ä', Ouml: 'Ö', oslash: 'ø', aelig: 'æ', sect: '§', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“' };
const decode = (text) => text.replace(/&(#x?[0-9a-f]+|[a-z]+);/giu, (whole, name) => {
  if (name[0] !== '#') return ENTITIES[name] ?? whole;
  const code = name[1].toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : Number(name.slice(1));
  return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
});

const INLINE = /<\/?(?:a|abbr|b|code|em|i|mark|small|span|strong|sub|sup|u|time|font|bdi|wbr)(?:\s[^<>]*)?\/?>/giu;
const unmarked = (text) => text
  .replace(/<!--[\s\S]*?-->/gu, ' ')
  .replace(/<(script|style|noscript|svg|template)\b[\s\S]*?<\/\1\s*>/giu, '\n')
  .replace(INLINE, '')
  .replace(/<[a-z!?/][^<>]*>/giu, '\n');

function markupText(body) {
  // A feed carries its markup escaped inside its own: take the outer, decode, take what that uncovered.
  const outer = unmarked(body.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/gu, (_, inner) => inner.replaceAll('<', '&lt;').replaceAll('>', '&gt;')));
  return decode(unmarked(decode(outer)));
}

/** The lines compared. A PDF is compared by its bytes. */
export function pageText(bytes, type = '') {
  if (bytes.subarray(0, 5).toString('latin1') === '%PDF-' || /application\/pdf/iu.test(type)) {
    return `PDF file, sha256 ${createHash('sha256').update(bytes).digest('hex')}\n`;
  }
  const charset = /charset=["']?([\w-]+)/iu.exec(type)?.[1] ?? /encoding=["']([\w-]+)["']/iu.exec(bytes.subarray(0, 200).toString('latin1'))?.[1];
  let body;
  try { body = new TextDecoder(charset || 'utf-8').decode(bytes); } catch { body = bytes.toString('utf8'); }
  let text = null;
  if (/^\s*[[{]/u.test(body)) { try { text = JSON.stringify(JSON.parse(body), null, 1); } catch { /* not JSON after all */ } }
  if (text === null) {
    const markup = /(?:html|xml)/iu.test(type) || /^\s*<(?:!doctype|\?xml|html|rss|feed|rdf)/iu.test(body);
    text = markup ? markupText(body) : body;
  }
  return text.split('\n').map(stableLine).filter(Boolean).map((line) => `${line}\n`).join('');
}

/** `{ text }`, or `{ unread }` saying why the address was not read. Never throws. */
export async function readPage(url, { fetch = globalThis.fetch, signal } = {}) {
  try {
    const answer = await fetch(url, { redirect: 'follow', signal: fetchSignal(signal), headers: { 'user-agent': AGENT, accept: 'text/html,application/xhtml+xml,application/xml,application/json,text/markdown,application/pdf;q=0.9,*/*;q=0.8', 'accept-language': 'en,sv;q=0.8,da;q=0.7' } });
    if (answer.status !== 200) return { unread: `answered ${answer.status}` };
    const bytes = Buffer.from(await answer.arrayBuffer());
    if (bytes.length > MOST_BYTES) return { unread: 'too large' };
    const text = pageText(bytes, answer.headers.get('content-type') ?? '');
    // A page drawn by a script, or a refusal dressed as a page, is not the text of the page.
    if (!text.startsWith('PDF file') && text.length < LEAST_TEXT) return { unread: 'no text in the page' };
    return { text };
  } catch (error) {
    return { unread: error.cause?.code ?? error.name ?? String(error) };
  }
}

/** Changed lines beyond which two texts are read as wholly different; it bounds what the comparison holds in memory. */
const FAR = 6000;

/**
 * The lines the two lists have in common, in order, as pairs of indexes: Myers'
 * shortest edit path, which costs what the change is long and not what the page is.
 */
function common(a, b) {
  const most = a.length + b.length;
  const reach = new Int32Array(2 * most + 3);
  const trail = [];
  let steps = 0;
  search: for (; steps <= most; steps += 1) {
    if (steps > FAR) return [];
    trail.push(reach.slice(most - steps, most + steps + 3));
    for (let k = -steps; k <= steps; k += 2) {
      const down = k === -steps || (k !== steps && reach[most + k] < reach[most + k + 2]);
      let x = down ? reach[most + k + 2] : reach[most + k] + 1;
      while (x < a.length && x - k < b.length && a[x] === b[x - k]) x += 1;
      reach[most + k + 1] = x;
      if (x >= a.length && x - k >= b.length) break search;
    }
  }
  const pairs = [];
  let x = a.length;
  let y = b.length;
  for (let d = steps; d > 0; d -= 1) {
    const before = trail[d];
    const at = (k) => before[k + d + 1];
    const k = x - y;
    const down = k === -d || (k !== d && at(k - 1) < at(k + 1));
    const from = down ? k + 1 : k - 1;
    const start = down ? at(from) : at(from) + 1;
    while (x > start) pairs.push([x -= 1, y -= 1]);
    x = at(from);
    y = x - from;
  }
  while (x > 0 && y > 0) pairs.push([x -= 1, y -= 1]);
  return pairs.reverse();
}

const AROUND = 3;

/** The changed lines of two stored texts, with three around them, as a unified diff; '' when they are the same. */
export function difference(before, after) {
  const [a, b] = [before, after].map((file) => readFileSync(file, 'utf8').replace(/\n$/, '').split('\n'));
  const lines = [];
  let x = 0;
  let y = 0;
  for (const [i, j] of [...common(a, b), [a.length, b.length]]) {
    while (x < i) lines.push({ mark: '-', text: a[x++] });
    while (y < j) lines.push({ mark: '+', text: b[y++] });
    if (x < a.length) lines.push({ mark: ' ', text: a[x] });
    x += 1;
    y += 1;
  }
  const out = [];
  let shown = 0;
  lines.forEach((line, index) => {
    if (line.mark === ' ') return;
    const from = Math.max(shown, index - AROUND);
    if (from > shown || !out.length) out.push('@@');
    for (let n = from; n < index; n += 1) out.push(` ${lines[n].text}`);
    out.push(`${line.mark}${line.text}`);
    shown = index + 1;
    for (let n = index + 1; n <= index + AROUND && lines[n]?.mark === ' '; n += 1) {
      out.push(` ${lines[n].text}`);
      shown = n + 1;
    }
  });
  return out.join('\n');
}

/** The lines of the second stored text that the first does not have. */
export function addedLines(before, after) {
  const old = new Set(readFileSync(before, 'utf8').split('\n'));
  return [...new Set(readFileSync(after, 'utf8').split('\n'))].filter((line) => line && !old.has(line));
}

const DAYS_LISTED = 10;
/** Between two calls of the list, and between two documents. */
const LIST_PACE_MS = 10_500;
const DOCUMENT_PACE_MS = 300;
const danishDay = (date) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Copenhagen' }).format(date);
/** The first date this full list can recover, inclusive, in the API's own calendar. */
export const retsinformationCovers = (from, now) => danishDay(new Date(from)) >= danishDay(new Date(now - (DAYS_LISTED - 1) * 86_400_000));
const wait = (ms, signal) => delay(ms, undefined, { signal });

/**
 * Retsinformation lists what changed on one day, by number, at most ten days back. Read as the laws and
 * executive orders that are new in those days, each with its title.
 */
export async function readRetsinformation(url, { fetch = globalThis.fetch, now = new Date(), sleep = wait, signal, clock = () => now, hoursOpen = () => true } = {}) {
  const get = async (address) => {
    signal?.throwIfAborted();
    if (!hoursOpen(clock())) throw new Error('outside its hours');
    const answer = await fetch(address, { redirect: 'follow', signal: fetchSignal(signal), headers: { 'user-agent': AGENT } });
    if (answer.status !== 200) throw new Error(`answered ${answer.status}`);
    return answer;
  };
  try {
    const acts = new Map();
    for (let back = DAYS_LISTED - 1; back >= 0; back--) {
      if (back < DAYS_LISTED - 1) await sleep(LIST_PACE_MS, signal);
      for (const one of await (await get(`${url}?date=${danishDay(new Date(now - back * 86_400_000))}`)).json()) {
        const type = String(one.documentType?.shortName ?? '');
        if (one.reasonForChange === 'NewDocument' && /^(?:LOV|BEK)\b/u.test(type) && /^[A-Z0-9]+$/u.test(one.accessionsnummer)) acts.set(one.accessionsnummer, type);
      }
    }
    const lines = [];
    for (const [number, type] of acts) {
      const page = `https://www.retsinformation.dk/eli/accn/${number}`;
      await sleep(DOCUMENT_PACE_MS, signal);
      let xml = '';
      try { xml = await (await get(`${page}/xml`)).text(); } catch (error) {
        if (signal?.aborted || !hoursOpen(clock())) throw error;
        /* listed without its title, for the session to fetch */
      }
      const field = (name) => decode(new RegExp(`<${name}>([^<]*)</${name}>`, 'u').exec(xml)?.[1] ?? '').replace(/\s+/gu, ' ').trim();
      lines.push(`${type} ${field('Number')}/${field('Year')} — ${field('DocumentTitle') || 'title not read'} — ${page}`);
    }
    return { text: ['New laws and executive orders listed at Retsinformation', ...lines.sort()].join('\n') };
  } catch (error) {
    return { unread: error.cause?.code ?? error.message ?? String(error) };
  }
}
