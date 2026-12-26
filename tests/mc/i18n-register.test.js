/** Commissioned register protection: the real store and verb on a fixture home; no model, no network, no process. */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';

import { writeJsonAtomic } from '../../src/mc/atomic-write.js';
import { run } from '../../src/mc/commands/i18n.js';
import { SEED_PARTS, planAdd, planState, readRegister, registerPath } from '../../src/mc/i18n-register.js';

const roots = [];
after(() => roots.forEach((root) => rmSync(root, { recursive: true, force: true })));

function home() {
  const root = mkdtempSync(join(tmpdir(), 'mc-i18n-'));
  roots.push(root);
  mkdirSync(join(root, 'runner', 'projects'), { recursive: true }); // the runner lock's directory
  return { MC_WORK_ROOT: root, MC_ROLE: 'person' };
}

function call(env, argv, today = '2026-12-26') {
  const out = { stdout: '', stderr: '' };
  const code = run(argv, {
    env,
    now: () => Date.parse(`${today}T10:00:00.000Z`),
    stdout: { write: (text) => { out.stdout += text; } },
    stderr: { write: (text) => { out.stderr += text; } },
  });
  return { code, ...out };
}
const ok = (env, argv, today) => {
  const result = call(env, argv, today);
  assert.equal(result.code, 0, `mc i18n ${argv.join(' ')}: ${result.stderr}`);
  return result.stdout;
};
const marketParts = SEED_PARTS.filter((part) => part.for === 'market');
const view = (env, id, today) => JSON.parse(ok(env, [id, '--json'], today));
const answers = (env, id, today) => Object.fromEntries(view(env, id, today).parts
  .map((part) => [part.part, part.package ? `${part.state} ${part.package}` : part.state]));
const set = (env, id, part, state, ...rest) => ok(env, ['set', id, part, state, ...rest]);

/** A small package with one answer of each kind, and a planned country that names it. */
function withPackage() {
  const env = home();
  ok(env, ['add', 'rules', 'eu', '--name', 'EU']);
  set(env, 'eu', 'suppliers', 'done', '--because', 'covered by the contracts', '--source', 'docs/eu.md');
  set(env, 'eu', 'age', 'not-needed', '--because', 'no limit of its own');
  set(env, 'eu', 'withdrawal', 'missing', '--because', 'the receipt is not built');
  ok(env, ['add', 'market', 'DE', '--name', 'Germany', '--rules', 'eu']);
  return env;
}

describe('mc i18n — the register and its commands', () => {
  it('gives a planned country one line, and every market part with its package answers once it is working', () => {
    const env = withPackage();
    assert.equal(ok(env, ['DE']), 'Germany   planned\n');
    assert.equal(view(env, 'DE').parts, undefined);

    const shown = ok(env, ['state', 'DE', 'working']);
    for (const part of marketParts) assert.ok(shown.includes(part.name), `${part.name} is not shown`);
    const expected = Object.fromEntries(marketParts.map((part) => [part.id, 'missing']));
    Object.assign(expected, { suppliers: 'done eu', age: 'not-needed eu', withdrawal: 'missing eu' });
    assert.deepEqual(answers(env, 'DE'), expected);
    assert.match(shown.replace(/\s+/gu, ' '), /eu: the receipt is not built/u);
    assert.match(shown, /storefront open +missing +not read/u);
  });

  it('shows a part added afterwards as missing for everything of its kind at once', () => {
    const env = withPackage();
    ok(env, ['add', 'market', 'AT', '--name', 'Austria']);
    ok(env, ['add', 'language', 'de-DE', '--name', 'German']);
    for (const id of ['DE', 'AT', 'de-DE']) ok(env, ['state', id, 'working']);
    ok(env, ['add', 'part', 'vat', '--name', 'value added tax', '--for', 'market', '--phase', 'marketing']);
    for (const id of ['DE', 'AT']) assert.equal(answers(env, id).vat, 'missing', id);
    assert.equal(answers(env, 'de-DE').vat, undefined, 'a market part is not an app language\'s');
    assert.match(ok(env, ['part', 'vat']), /^missing +DE AT$/mu);
  });

  it('refuses done without a source, says why, and changes nothing', () => {
    const env = withPackage();
    ok(env, ['state', 'DE', 'working']);
    const before = readFileSync(registerPath(env), 'utf8');
    for (const id of ['DE', 'eu']) {
      const refused = call(env, ['set', id, 'data-protection', 'done', '--because', 'finished']);
      assert.equal(refused.code, 2, id);
      assert.match(refused.stderr, /^mc: done needs a source/u, id);
      assert.equal(refused.stdout, '', id);
    }
    assert.equal(readFileSync(registerPath(env), 'utf8'), before);

    const untouched = home();
    assert.equal(call(untouched, ['set', 'eu', 'age', 'done', '--because', 'finished']).code, 2);
    assert.equal(existsSync(registerPath(untouched)), false);
  });

  it('shows a part with a date in its law as missing again from that day', () => {
    const env = withPackage();
    ok(env, ['state', 'DE', 'working']);
    set(env, 'DE', 'other-law', 'done', '--because', 'registered', '--source', 'docs/de.md', '--from', '2027-06-01');
    set(env, 'eu', 'data-protection', 'done', '--because', 'assessed', '--source', 'docs/eu.md', '--from', '2027-06-01');
    const read = (today) => [answers(env, 'DE', today)['other-law'], answers(env, 'DE', today)['data-protection']];
    assert.deepEqual(read('2027-05-31'), ['done', 'done eu']);
    assert.deepEqual(read('2027-06-01'), ['missing', 'missing eu']);
  });

  it('keeps the page on one screen with thirty languages and 175 markets, the planned and closed counted', () => {
    const env = home();
    const { register } = readRegister({ env });
    const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
    const code = (at) => `${letters[Math.floor(at / 26)]}${letters[at % 26]}`;
    const applied = (result) => assert.equal(result.error, undefined);
    const add = (what, id, extra) => applied(planAdd(register, { what, id, name: id, ...extra }));
    const move = (id, state, because) => applied(planState(register, { id, state, because }));

    // Built with the store's own planners and written once: 205 locked writes would prove nothing more.
    const languages = Array.from({ length: 30 }, (_, at) => `${code(at).toLowerCase()}-${code(at)}`);
    for (const id of languages) add('language', id);
    for (const id of languages.slice(0, 5)) move(id, 'working');
    const markets = Array.from({ length: 175 }, (_, at) => code(at));
    for (const id of markets) add('market', id, { languages: languages[0] });
    for (const id of markets.slice(0, 30)) move(id, 'working');
    for (const id of markets.slice(30, 47)) move(id, 'closed', 'not offered');
    writeJsonAtomic(registerPath(env), register);

    const page = ok(env, []);
    const lines = page.trimEnd().split('\n');
    assert.ok(lines.length <= 40, `the page takes ${lines.length} lines`);
    for (const line of lines) assert.ok([...line].length <= 80, `wider than 80 columns: ${line}`);
    assert.equal(lines.at(-1), 'planned 128 countries, 25 languages · closed 17 countries');
    const words = new Set(page.split(/\s+/u));
    for (const id of markets.slice(0, 30)) assert.ok(words.has(id), `${id} is being worked on and is not listed`);
    for (const id of markets.slice(30)) assert.ok(!words.has(id), `${id} is planned or closed and is listed`);
  });
});
