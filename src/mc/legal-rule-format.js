/** The identity and quoted baseline of a seven-line outside-rule page. */
import { createHash } from 'node:crypto';

const compact = (value) => value.trim().replace(/\s+/gu, ' ');
export const fingerprint = (words) => createHash('sha256').update(compact(words)).digest('hex');
export const textHash = (text) => createHash('sha256').update(text.trimEnd()).digest('hex');

export function ruleReference(line) {
  const match = /^(\[[^\]]+\]\((https?:\/\/[^\s)]+)\) — (\S.*)); from: (\S.*)$/u.exec(line);
  if (!match) return null;
  const refs = match[1].split('; ').map((part) => {
    const link = /^\[[^\]]+\]\((https?:\/\/[^\s)]+)\) — (\S.*)$/u.exec(part);
    if (!link) return null;
    return `${link[1].replace(/\/$/u, '')} ${compact(link[2]).toLowerCase()}`;
  });
  if (refs.some((ref) => !ref) || new Set(refs).size !== refs.length) return null;
  return { refs: refs.sort(), from: compact(match[4]), reference: line };
}

export function parseRuleNeed(section, why, facts) {
  const [reference, ...lines] = section.trim().split('\n');
  const parsed = ruleReference(reference);
  const quote = lines.filter((line) => /^>\s+\S/u.test(line)).map((line) => line.replace(/^>\s+/u, '')).join(' ');
  if (!parsed || !quote || lines.some((line) => line.trim() && !/^>\s+\S/u.test(line))) {
    return { error: 'the need does not quote the rule — add ## Rule with its link and its words ([Source](URL) — clause; from: date, then > verbatim words)' };
  }
  if (!why.trim()) return { error: 'the need does not say why it is raised — add ## Why it is raised' };
  return { ...parsed, quote, fingerprint: fingerprint(quote), why: why.trim(), facts: facts.trim() };
}

export const sameRefs = (a, b) => a.length === b.length && a.every((ref, i) => ref === b[i]);
export const overlaps = (a, b) => a.some((ref) => b.includes(ref));
export const quoteBaseline = (tried) => /; quote-sha256: ([a-f0-9]{64})$/u.exec(tried)?.[1] ?? null;
