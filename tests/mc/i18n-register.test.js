/** Commissioned register protection: the real store and verb on a fixture home; no model, no network, no process. */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';

import { writeJsonAtomic } from '../../src/mc/atomic-write.js';
import { run } from '../../src/mc/commands/i18n.js';
import { i18nStatusAt } from '../../src/mc/i18n-step.js';
import { SEED_PARTS, planAdd, planReadings, planState, readRegister, registerPath } from '../../src/mc/i18n-register.js';
import { orderBrief } from '../../src/mc/programme-turn.js';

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

  it('has the i18n goal translate the app languages that are open or being worked on, and no planned one', () => {
    const env = home();
    for (const [id, name] of [['de-DE', 'German'], ['fr-FR', 'French'], ['en-US', 'English'], ['da-DK', 'Danish']]) {
      ok(env, ['add', 'language', id, '--name', name]);
    }
    for (const id of ['de-DE', 'en-US']) ok(env, ['state', id, 'working']);
    // Danish stays planned in the register and is open because the source says it can be selected.
    const { register } = readRegister({ env });
    planReadings(register, { app: { at: '2026-12-26T10:00:00.000Z', languages: { 'da-DK': { missing: 0, selectable: true } } } });
    writeJsonAtomic(registerPath(env), register);

    const given = orderBrief({ goal: { i18n: true }, programme: 'prog', home: '/p', text: '# The order', env });
    assert.match(given, /to no other: German \(de-DE\), Danish \(da-DK\)\./u);
    assert.doesNotMatch(given, /French|fr-FR|en-US/u);
  });

  it('shows a part added afterwards as missing for everything of its kind at once', () => {
    const env = withPackage();
    ok(env, ['add', 'market', 'AT', '--name', 'Austria']);
    ok(env, ['add', 'language', 'de-DE', '--name', 'German']);
    for (const id of ['DE', 'AT', 'de-DE']) ok(env, ['state', id, 'working']);
    for (const [part, name] of [['vat', 'value added tax'], ['constructor', 'constructor']]) {
      ok(env, ['add', 'part', part, '--name', name, '--for', 'market', '--phase', 'marketing']);
      for (const id of ['DE', 'AT']) assert.equal(answers(env, id)[part], 'missing', `${id}: ${part}`);
      assert.equal(Object.hasOwn(answers(env, 'de-DE'), part), false, 'a market part is not an app language\'s');
      assert.match(ok(env, ['part', part]), /^missing +DE AT$/mu);
      assert.equal(Object.hasOwn(view(env, 'eu').answers, part), false, 'the package has no answer yet');
    }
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
    set(env, 'eu', 'age', 'not-needed', '--because', 'no limit yet', '--from', '2027-06-01');
    const before = readFileSync(registerPath(env), 'utf8');
    assert.deepEqual([answers(env, 'DE', '2027-05-31')['other-law'], answers(env, 'DE', '2027-05-31')['data-protection']], ['done', 'done eu']);
    assert.equal(answers(env, 'DE', '2027-06-01')['other-law'], 'missing');
    for (const [part, state] of [['data-protection', 'done'], ['age', 'not-needed']]) {
      assert.equal(view(env, 'eu', '2027-05-31').answers[part].state, state);
      assert.equal(answers(env, 'DE', '2027-05-31')[part], `${state} eu`);
      const expired = view(env, 'eu', '2027-06-01');
      assert.equal(expired.answers[part].state, 'missing');
      assert.equal(expired.answers[part].lapsed, '2027-06-01');
      assert.equal(expired.changes.findLast((change) => change.part === part).state, state);
      assert.equal(answers(env, 'DE', '2027-06-01')[part], 'missing eu');
      const across = JSON.parse(ok(env, ['part', part, '--json'], '2027-06-01'));
      assert.equal(across.packages.find((answer) => answer.id === 'eu').state, 'missing');
      assert.match(ok(env, ['part', part], '2027-06-01'), /rules eu: missing, to be read again since 2027-06-01/u);
    }
    assert.match(ok(env, ['eu'], '2027-06-01').replace(/\s+/gu, ' '), /age missing to be read again since 2027-06-01/u);
    assert.equal(readFileSync(registerPath(env), 'utf8'), before, 'reading does not rewrite the dated answers');
  });

  it('takes back a national exception without copying or losing its dated history', () => {
    const env = withPackage();
    ok(env, ['state', 'DE', 'working']);
    set(env, 'DE', 'suppliers', 'missing', '--because', 'national exception');
    set(env, 'eu', 'suppliers', 'done', '--because', 'exception covered', '--source', 'docs/new-eu.md');
    assert.equal(answers(env, 'DE').suppliers, 'missing');
    const previous = view(env, 'DE').changes.at(-1);

    assert.match(set(env, 'DE', 'suppliers', 'inherit', '--because', 'shared answer now covers it'), /done.*eu/u);
    assert.equal(answers(env, 'DE').suppliers, 'done eu');
    const inherited = view(env, 'DE');
    assert.deepEqual(inherited.changes.at(-2), previous);
    assert.equal(inherited.changes.at(-1).state, 'inherit');
    assert.equal(inherited.changes.at(-1).at, '2026-12-26T10:00:00.000Z');
    assert.equal(inherited.changes.at(-1).because, 'shared answer now covers it');
    assert.equal(readRegister({ env }).register.entries.find((entry) => entry.id === 'DE').answers.suppliers, undefined);

    set(env, 'eu', 'suppliers', 'done', '--because', 'new contract', '--source', 'docs/contract.md', '--from', '2027-06-01');
    assert.equal(answers(env, 'DE', '2027-05-31').suppliers, 'done eu');
    assert.equal(answers(env, 'DE', '2027-06-01').suppliers, 'missing eu');
    set(env, 'DE', 'other-law', 'done', '--because', 'registered', '--source', 'docs/de.md');
    set(env, 'DE', 'other-law', 'inherit', '--because', 'no separate answer');
    assert.equal(answers(env, 'DE')['other-law'], 'missing');

    // Neither a package's answer nor an inherited one is a national exception to remove.
    const before = readFileSync(registerPath(env), 'utf8');
    for (const [id, part] of [['eu', 'suppliers'], ['DE', 'suppliers'], ['DE', 'storefront']]) {
      assert.equal(call(env, ['set', id, part, 'inherit', '--because', 'not a national exception']).code, 2);
    }
    assert.equal(readFileSync(registerPath(env), 'utf8'), before);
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

// Both sources are read through the real readers. The remote commands and git are the substituted boundaries.
it('reads missing text counts, selectable languages and ASC storefronts, retaining the last successful reading on failure', async () => {
  const env = withPackage();
  ok(env, ['state', 'DE', 'working']);
  ok(env, ['add', 'market', 'SE', '--name', 'Sweden']);
  ok(env, ['add', 'market', 'XK', '--name', 'Kosovo']);
  ok(env, ['state', 'XK', 'working']);
  ok(env, ['add', 'language', 'de-DE', '--name', 'German']);
  ok(env, ['state', 'de-DE', 'working']);
  ok(env, ['add', 'language', 'sv-SE', '--name', 'Swedish']);
  assert.match(ok(env, ['de-DE']), /app texts +missing +not read/u);
  let unreachable = false;
  let moment = Date.parse('2026-12-26T14:02:00Z');
  const command = ['node', 'scripts/status.mjs'];
  const calls = [];
  const git = (_path, args) => {
    if (args[0] === 'rev-parse') return { ok: true, stdout: 'source-sha' };
    if (args[0] === 'show') {
      assert.equal(args[1], 'source-sha:.mc/i18n.json');
      return { ok: true, stdout: JSON.stringify({ schema_version: 1, status: command, guide: 'docs/technical/i18n.md' }) };
    }
    assert.equal(args[0], 'worktree');
    return { ok: true };
  };
  const execute = async (bin, args) => {
    calls.push([bin, ...args]);
    if (unreachable) return { status: 1, stderr: 'unreachable' };
    return { status: 0, stdout: JSON.stringify(bin === 'mc' ? { territories: [{ territory: 'DEU', available: false }, { territory: 'SWE', available: true }, { territory: 'XKS', available: false }] }
      : { pending: 12, languages: { 'de-DE': { missing: 12, selectable: false }, 'sv-SE': { missing: 0, selectable: true } } }) };
  };
  async function fresh(id) {
    const out = { stdout: '', stderr: '' };
    const code = await run([id, '--fresh'], { env, git, run: execute, now: () => moment,
      status: (options) => i18nStatusAt({ ...options, run: execute, attach: async () => {} }),
      stdout: { write: (text) => { out.stdout += text; } }, stderr: { write: (text) => { out.stderr += text; } } });
    assert.equal(code, 0, out.stderr);
    return out;
  }
  const first = await fresh('de-DE');
  assert.match(first.stdout, /app texts +missing 12 +read 26 Dec 14:02/u);
  assert.deepEqual(calls.map((args) => args.join(' ')).sort(), ['mc asc status --json', command.join(' ')].sort());
  assert.equal(view(env, 'sv-SE').state, 'open');
  assert.equal(view(env, 'SE').state, 'open');
  assert.equal(view(env, 'DE').state, 'working');
  assert.equal(answers(env, 'DE').storefront, 'missing');
  assert.equal(answers(env, 'SE').storefront, 'done');
  assert.equal(answers(env, 'XK').storefront, 'missing');
  assert.equal(view(env, 'XK').parts.find((part) => part.part === 'storefront').readAt, '2026-12-26T14:02:00.000Z');
  assert.equal(answers(env, 'de-DE')['app-texts'], 'missing');
  assert.equal(answers(env, 'sv-SE')['app-texts'], 'done');
  const across = JSON.parse(ok(env, ['part', 'app-texts', '--json']));
  assert.deepEqual(across.entries.map(({ id, state, missing }) => [id, state, missing]), [['de-DE', 'missing', 12], ['sv-SE', 'done', 0]]);
  const before = readFileSync(registerPath(env), 'utf8');
  for (const [id, part] of [['de-DE', 'app-texts'], ['de-DE', 'selectable'], ['DE', 'storefront']]) {
    assert.match(call(env, ['set', id, part, 'done', '--because', 'finished', '--source', 'docs/source']).stderr, /never set by hand/u);
  }
  unreachable = true;
  moment += 86_400_000;
  const later = await fresh('de-DE');
  assert.match(later.stderr, /app: .*unreachable/u);
  assert.match(later.stderr, /storefront: .*unreachable/u);
  assert.equal(later.stdout, first.stdout);
  assert.equal(readFileSync(registerPath(env), 'utf8'), before);

  // The same stored reading is dated relative to the command's clock, even across New Year.
  assert.match(ok(env, ['de-DE'], '2027-01-01'), /app texts +missing 12 +read 26 Dec 2026\s+14:02/u);
});

/** A batch is new entries and their manual answers, not another register or source snapshot. */
function batchFile(env, entries) {
  const path = join(env.MC_WORK_ROOT, 'batch.json');
  writeJsonAtomic(path, { entries });
  return path;
}

it('imports a batch as dated additions and answers, with links and country record pointers intact', () => {
  const env = home();
  const source = '/evidence/countries.json#/countries/0';
  const path = batchFile(env, [
    { kind: 'market', id: 'DE', name: 'Germany', state: 'working', because: 'ready to open', source, languages: ['de-DE'], rules: ['eu'] },
    { kind: 'market', id: 'AT', name: 'Austria', state: 'planned', because: 'ready to open', source: '/evidence/countries.json#/countries/1', rules: ['eu'] },
    { kind: 'rules', id: 'eu', name: 'EU', answers: { suppliers: { state: 'done', because: 'covered', source: 'docs/eu.md' }, age: { state: 'missing', because: 'not established' } } },
    { kind: 'language', id: 'de-DE', name: 'German', state: 'working' },
    { kind: 'taught', id: 'de', name: 'German', state: 'working', answers: { study: { state: 'done', because: 'available', source: 'docs/study.md' } } },
  ]);
  assert.match(ok(env, ['add', '--file', path]), /5 entries/u);
  const result = view(env, 'DE');
  assert.equal(result.source, source);
  assert.equal(result.because, 'ready to open');
  assert.deepEqual(result.languages, ['de-DE']);
  assert.equal(answers(env, 'DE').suppliers, 'done eu');
  assert.equal(answers(env, 'DE').age, 'missing eu');
  assert.equal(view(env, 'AT').parts, undefined);
  assert.equal(view(env, 'AT').source, '/evidence/countries.json#/countries/1');
  assert.equal(view(env, 'de').state, 'open');
  assert.match(ok(env, ['DE']), /countries\.json#\/countries\/0/u);
  const stored = readRegister({ env }).register;
  assert.deepEqual(stored.entries.find((entry) => entry.id === 'DE').answers, {});
  assert.ok(stored.changes.every((change) => change.at === '2026-12-26T10:00:00.000Z' && change.by));
  assert.deepEqual(stored.changes.filter((change) => change.action === 'add').map((change) => change.id).sort(), ['AT', 'DE', 'de', 'de-DE', 'eu'].sort());
});

it('refuses the whole file, preserving a pre-existing store or leaving an empty store unwritten', () => {
  const env = withPackage();
  const before = readFileSync(registerPath(env), 'utf8');
  const first = { kind: 'language', id: 'de-DE', name: 'German', state: 'working' };
  const market = { kind: 'market', id: 'AT', name: 'Austria', state: 'working', rules: ['eu'] };
  const cases = [
    [first, /already/u],
    [{ ...market, rules: ['unknown'] }, /no rule package/u],
    [{ ...market, answers: { suppliers: { state: 'done', because: 'finished' } } }, /done needs a source/u],
    [{ ...market, answers: { storefront: { state: 'done', because: 'open', source: 'docs/source' } } }, /never set by hand/u],
    [{ ...market, state: 'planned', answers: { age: { state: 'missing', because: 'unknown' } } }, /only what is working or open/u],
    [{ ...market, state: 'open' }, /open is not set/u],
    [{ ...market, languages: 'de-DE' }, /languages.*array/u],
    [{ ...market, answer: {} }, /unknown field answer/u],
  ];
  for (const [invalid, reason] of cases) {
    const result = call(env, ['add', '--file', batchFile(env, [first, invalid])]);
    assert.equal(result.code, 2);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, reason);
    assert.equal(readFileSync(registerPath(env), 'utf8'), before);
  }
  const empty = home();
  const invalid = { ...market, rules: [], answers: { age: { state: 'done', because: 'unknown' } } };
  const result = call(empty, ['add', '--file', batchFile(empty, [first, invalid])]);
  assert.match(result.stderr, /done needs a source/u);
  assert.equal(existsSync(registerPath(empty)), false);
  const malformed = batchFile(env, [first]);
  writeFileSync(malformed, '{"entries": [');
  assert.equal(call(env, ['add', '--file', malformed]).code, 2);
  assert.equal(readFileSync(registerPath(env), 'utf8'), before);
});
