/**
 * A file's lines without its text ever being one string: mc's records grow to hundreds of megabytes, and a verb that
 * reads one whole does not fit the heap Node gives a process under the door's memory limit (docs/technical/mc-cloud.md).
 */
import { closeSync, openSync, readSync } from 'node:fs';
import { StringDecoder } from 'node:string_decoder';

const CHUNK = 1 << 20;

/** Every line of `path` (of its first `bytes`), without its newline; nothing when the file cannot be opened. */
export function* fileLines(path, { chunk = CHUNK, bytes = Infinity } = {}) {
  let fd;
  try { fd = openSync(path, 'r'); } catch { return; }
  try {
    const buffer = Buffer.allocUnsafe(chunk);
    const decoder = new StringDecoder('utf8');
    let rest = '';
    let left = bytes;
    const next = () => (left > 0 ? readSync(fd, buffer, 0, Math.min(chunk, left), null) : 0);
    for (let n = next(); n > 0; n = next()) {
      left -= n;
      const lines = (rest + decoder.write(buffer.subarray(0, n))).split('\n');
      rest = lines.pop();
      yield* lines;
    }
    rest += decoder.end();
    if (rest) yield rest;
  } finally { closeSync(fd); }
}
