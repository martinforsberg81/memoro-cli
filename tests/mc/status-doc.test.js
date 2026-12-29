/**
 * `docs/technical/mc-status.md` says where `mc status` went — the page, and
 * `mc goal show` for one goal — and how the page's cost estimate is priced.
 *
 * Compare the documented cost rules to the price calculation itself.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';

import { estimateCost } from '../../src/mc/prices.js';
import { RUNNER_MODEL } from '../../src/mc/status-collect.js';

const root = new URL('../../', import.meta.url);
const DOC = readFileSync(fileURLToPath(new URL('docs/technical/mc-status.md', root)), 'utf8');

describe('docs/technical/mc-status.md says what mc status reads', () => {

  it('states the multipliers the estimate actually uses', () => {
    // A million cache-read tokens on the runner's model, priced two ways.
    const read = estimateCost({ cacheRead: 1e6 }, RUNNER_MODEL);
    const write = estimateCost({ cacheWrite: 1e6 }, RUNNER_MODEL);
    const input = estimateCost({ input: 1e6 }, RUNNER_MODEL);
    assert.equal(read / input, 0.05);
    assert.equal(write / input, 2);
    assert.match(DOC, /cache writes at 2× input and cache reads at 0\.1× input/u);
    assert.match(DOC, /0\.05× on Opus 5\.5/u);
  });

  it('names the model every runs.tsv row is priced as', () => {
    assert.match(DOC, new RegExp(`the runner's\\s+model, \`${RUNNER_MODEL}\``, 'u'));
  });



});
