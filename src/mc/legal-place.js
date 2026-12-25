/**
 * One place in memoro where the app shows a text: `{ file, key, text }` in a JSON file, `{ file, around, text }` in
 * any other. Short interface words stand many times in the same file, so a place names one occurrence: `key` is the
 * path to it as a list, since memoro's keys have dots of their own, and `around` is source that stands once in the
 * file and holds the text once. What stands there is judged at that place, never by the words elsewhere.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve, sep } from 'node:path';

/** How a reading is asked for a place, and the form it answers in. */
export const PLACE_RULE = 'The same words often stand several times in one file, so a place names one of them: in a .json file by "key", the path to the string as a list of the object\'s own keys; in any other file by "around", exact source that stands once in the file and holds the text once.';
export const PLACE_SHAPE = '{ "file": "public/…", "key": [ "…", "…" ], "text": "the exact current words" } | { "file": "src/…", "around": "…", "text": "the exact current words" }';

const words = (value) => typeof value === 'string' && value.trim() !== '';
const count = (text, part) => text.split(part).length - 1;
const isJson = (place) => place.file.endsWith('.json');

/** What makes a place name no single occurrence, or null. */
function shapeProblem(place) {
  if (!words(place?.file) || !words(place.text)) return 'a place names no file or no text';
  if (isJson(place)) return Array.isArray(place.key) && place.key.length && place.key.every((one) => typeof one === 'string' || Number.isInteger(one)) ? null : `${place.file}: the place has no key as a list`;
  if (!words(place.around) || place.around === place.text || count(place.around, place.text) !== 1) return `${place.file}: the place has no surrounding source that holds the text once`;
  return null;
}

function valueAt(content, key) {
  let value;
  try { value = JSON.parse(content); } catch { return undefined; }
  for (const part of key) {
    if (value === null || typeof value !== 'object' || !Object.hasOwn(value, part)) return undefined;
    value = value[part];
  }
  return value;
}

/** The JSON source with the string at `key` changed and every other byte as it was, or null. */
function withValue(content, { key, text }, to) {
  for (const found of content.matchAll(/"(?:[^"\\]|\\.)*"/gu)) {
    if (JSON.parse(found[0]) !== text) continue;
    const next = content.slice(0, found.index) + JSON.stringify(to) + content.slice(found.index + found[0].length);
    if (valueAt(next, key) === to) return next;
  }
  return null;
}

/** The content with `to` at the place; the same content when it already stands there; null when neither text does. */
function changed(content, place, to) {
  if (isJson(place)) {
    const value = valueAt(content, place.key);
    if (value === to) return content;
    return value === place.text ? withValue(content, place, to) : null;
  }
  const after = place.around.replace(place.text, () => to);
  const already = count(content, after);
  // New words that contain the old ones hold the old place inside the new one.
  const left = count(content, place.around) - (after.includes(place.around) ? already : 0);
  if (left === 1 && !(already && after.includes(place.around))) return content.replace(place.around, () => after);
  return left === 0 && already === 1 ? content : null;
}

function read(root, file) {
  const base = resolve(root);
  const at = resolve(base, file);
  return at.startsWith(`${base}${sep}`) && existsSync(at) ? { at, content: readFileSync(at, 'utf8') } : null;
}

/** Why the place's text does not stand at one place under `root`, or null. Without a root only its form is read. */
export function placeProblem(place, root = null) {
  const problem = shapeProblem(place);
  if (problem || !root) return problem;
  const source = read(root, place.file);
  if (!source) return `${place.file} is not in memoro`;
  return changed(source.content, place, place.text) === null ? `${place.file}: the text does not stand once at the place named` : null;
}

/** Put the words at the place under `root`. False when the place no longer holds the old words or the new. */
export function putWording(root, place, to) {
  const source = shapeProblem(place) ? null : read(root, place.file);
  const next = source && changed(source.content, place, to);
  if (typeof next !== 'string') return false;
  if (next !== source.content) writeFileSync(source.at, next);
  return true;
}
