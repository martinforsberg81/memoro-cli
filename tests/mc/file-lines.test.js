/** mc's large records are read line by line; a line that is lost or cut in two would be a lost dispatch or round. */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { fileLines } from '../../src/mc/file-lines.js';
import { dispatchRecords } from '../../src/mc/goal-dispatch-evidence.js';
import { readTextOrNull } from '../../src/mc/goals.js';

test('lines come whole however the reads fall, and the runner\'s log is read so', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'mc-lines-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, 'runner.log');
  writeFileSync(path, 'första raden\n\nå'.concat('\nlast'));
  assert.deepEqual([...fileLines(path, { chunk: 3 })], ['första raden', '', 'å', 'last']);
  assert.deepEqual([...fileLines(path, { chunk: 3, bytes: 7 })], ['första']);
  assert.deepEqual([...fileLines(join(root, 'absent'))], []);

  const dir = join(root, 'runner', 'log');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'runner.log'), '2026-12-28T10:00:00Z  sleeping\n2026-12-28T10:00:01Z  goal:p/g: build starting (x)\n');
  assert.deepEqual(dispatchRecords({ root, read: readTextOrNull }).announcements.map((one) => [one.programme, one.goal, one.kind]), [['p', 'g', 'build']]);
});
