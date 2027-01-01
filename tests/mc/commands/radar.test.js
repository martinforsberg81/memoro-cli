/**
 * `mc radar`: the addresses are stored pages behind a fixed `fetch`, the Sonnet session is a fixed answer, and
 * every case runs under a temporary mc home with a temporary memoro. The clock is set by the case.
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import { run } from '../../../src/mc/commands/radar.js';
import { listCases, openCase } from '../../../src/mc/legal-case.js';
import { runnerDir } from '../../../src/mc/paths.js';
import { runRadarPass } from '../../../src/mc/radar.js';
import { deskLines, radarDue } from '../../../src/mc/radar-state.js';
import { takeClaim } from '../../../src/mc/resource-claim.js';
import { readSignalsState } from '../../../src/mc/signals-state.js';
import { git, makeTempRepo } from '../_helpers/git-fixture.js';

// Mondays, after the runner's hour.
const W1 = '2026-12-07T08:00:00Z';
const W2 = '2026-12-14T08:00:00Z';
const W3 = '2026-12-21T08:00:00Z';
const NEXT_MONTH = '2027-01-04T08:00:00Z';

const TERMS = 'https://acme.invalid/terms';
const SUBS = 'https://acme.invalid/subprocessors';
const EU = 'https://law.invalid/eu';
const SE = 'https://law.invalid/se';
const DK = 'https://api.law.invalid/v1/Documents';

const SOURCES = {
  providers: [{ name: 'Acme', register: ['acme'], sources: [
    { kind: 'terms', url: TERMS }, { kind: 'sub-processors', url: SUBS },
    { kind: 'notices', read: 'search', what: 'Acme notices to developers' },
  ] }],
  law: {
    eu: [{ name: 'Official Journal', url: EU }],
    se: [{ name: 'Statutes', url: SE }],
    dk: [{ name: 'Retsinformation', url: DK, reader: 'retsinformation', hours: { from: '03:00', to: '23:45', zone: 'Europe/Copenhagen' } }],
  },
};
const INCIDENT_REFS = '[SFS 2025:1506](https://data.riksdagen.se/dokument/sfs-2025-1506.html) — 2:9–10 and incident reporting; [Act 435/2025](https://www.retsinformation.dk/eli/lta/2025/435) — §§8(2), 9, 11';
const INCIDENT_PAGE = `# Cybersecurity incident reporting

- Rule: ${INCIDENT_REFS}; from: 2026-01-15 (SE), 2025-07-01 (DK)
- Applies: yes — public mail addresses; Danish incident duties if offered there, irrespective of registration. Reread when addresses end.
- Asks: Report significant incidents within 24h, 72h and one month; inform users as required.
- State: not met — \`docs/legal/incident-response.md\` covers personal data; no order.
- Due: applies now
- Decided: none
- Tried: 2026-12-25, hand reading and counter-reading; facts checked on main 2027-01-01.
`;

const REGISTER = '# Register\n\n| Stable ID | State |\n|---|---|\n| `acme` | active |\n| `gone` | removed |\n| `sleeping` | dormant |\n';

const page = (...lines) => `<html><body><h1>A document</h1><p>${'This paragraph stays as it is. '.repeat(10)}</p>${lines.map((line) => `<p>${line}</p>`).join('')}</body></html>`;

function fixture({ sources = SOURCES, register = REGISTER, positions = {} } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'mc-radar-'));
  const memoro = makeTempRepo({ name: 'radar' });
  mkdirSync(join(memoro.dir, 'docs/legal/positions'), { recursive: true });
  writeFileSync(join(memoro.dir, 'docs/legal/sources.json'), JSON.stringify(sources));
  writeFileSync(join(memoro.dir, 'docs/legal/provider-register.md'), register);
  writeFileSync(join(memoro.dir, 'docs/legal/data-ground-truth.md'), '# Ground\n\n## What we are\n\n| Fact | Scope |\n|---|---|\n| AI providers in use | Acme |\n| Decided | Martin 2026-12-25: no |\n');
  for (const [name, text] of Object.entries(positions)) writeFileSync(join(memoro.dir, 'docs/legal/positions', `${name}.md`), text);
  git(memoro.dir, 'add docs'); git(memoro.dir, 'commit -qm "Radar ground"');
  const env = { MC_WORK_ROOT: root, MC_HOME: join(root, 'mc-home'), MC_LEGAL_MEMORO: memoro.dir, MC_LEGAL_REF: 'HEAD' };

  const world = {
    env,
    at: W1,
    /** What each address answers: a body, or a status. */
    pages: { [TERMS]: page('Clause 4: notice is 30 days.', 'Effective 1 March 2027.'), [SUBS]: page('Acme Hosting, Ireland'), [EU]: page('Act one'), [SE]: page('SFS 2026:1') },
    /** The Danish list: what changed, by day; the titles by document number. */
    listed: {},
    titles: {},
    /** What the session says about what it was given. */
    say: () => ({}),
    sessions: [],
    calls: [],
    fetched: [],
  };
  const fetch = async (address) => {
    const url = String(address);
    world.fetched.push(url);
    if (url.startsWith(`${DK}?date=`)) {
      return world.pages[DK] ? new Response('', { status: world.pages[DK] }) : Response.json(world.listed[url.split('=')[1]] ?? []);
    }
    const document = /\/eli\/accn\/([A-Z0-9]+)\/xml$/u.exec(url)?.[1];
    if (document) return new Response(`<Dokument><DocumentTitle>${world.titles[document]}</DocumentTitle><Year>2026</Year><Number>${document.slice(1)}</Number></Dokument>`);
    const found = world.pages[url];
    return typeof found === 'string' ? new Response(found, { headers: { 'content-type': 'text/html' } }) : new Response('', { status: found ?? 404 });
  };
  /** Sorts every difference as not concerning us and reports every search done, unless the case says else. */
  const session = async (call) => {
    const text = [JSON.parse(call.input).message.content].flat().map((part) => part.text ?? part).join('');
    world.sessions.push(text);
    world.calls.push(call);
    const differences = [...text.matchAll(/^### ([0-9a-f]{10}): /gmu)].map(([, id]) => id);
    const searches = [...text.split('## Searches')[1].split('## Differences')[0].matchAll(/^- ([0-9a-f]{10}): /gmu)].map(([, id]) => id);
    const recovered = [...text.matchAll(/^- ([0-9a-f]{10}): .*; from (\d{4}-\d{2}-\d{2}) through (\d{4}-\d{2}-\d{2})\./gmu)].map(([, id, from, to]) => ({ id, from, to, archive: 'https://law.invalid/archive', evidence: 'Read the dated archive from start to end.' }));
    const said = world.say({ text, differences, searches, recovered });
    if (said.crash) return { status: 1, stdout: '', stderr: 'broke' };
    const answer = { findings: differences.map((id) => ({ source: id, concerns: 'no', title: 'Wording', why: 'Same meaning.' })), searched: searches, recovered, ...said };
    return { status: 0, stderr: '', stdout: JSON.stringify({ type: 'result', subtype: 'success', is_error: false, num_turns: 3, total_cost_usd: 0.4, result: `Done.\n\`\`\`json\n${JSON.stringify(answer)}\n\`\`\`` }) };
  };
  world.deps = { fetch, session, sleep: async () => {}, billingRoute: () => ({ billing: 'plan' }), stderr: { write: () => {} } };
  world.pass = (at, extra = {}) => {
    world.at = at;
    return runRadarPass({ env, now: () => new Date(at), deps: world.deps, ...extra });
  };
  world.addPosition = (name, text) => {
    writeFileSync(join(memoro.dir, 'docs/legal/positions', `${name}.md`), text);
    git(memoro.dir, 'add docs'); git(memoro.dir, 'commit -qm "Rule arrived during radar"');
  };
  world.state = () => readSignalsState(env).radar;
  world.cases = () => listCases(env);
  world.command = async (argv, at = world.at) => {
    let out = '';
    let err = '';
    const code = await run(argv, { env, now: () => new Date(at), radar: world.deps,
      stdout: { write: (text) => { out += text; } }, stderr: { write: (text) => { err += text; } } });
    return { code, out, err };
  };
  world.done = () => { memoro.cleanup(); rmSync(root, { recursive: true, force: true }); };
  return world;
}

const using = async (body, options) => {
  const world = fixture(options);
  try { await body(world); } finally { world.done(); }
};

/** A finding that may concern us, about the difference or search `source`. */
const may = (source, n = 1, extra = {}) => ({ source, concerns: 'may', title: `Change ${n}`, label: 'Acme terms', url: `https://acme.invalid/terms/${n}`,
  clause: `clause ${n}`, from: `2027-0${n}-01`, quote: `Notice is ${n} days.`, why: 'We rely on it.', ...extra });
const idOf = (text, label) => new RegExp(`([0-9a-f]{10}): ${label}`, 'u').exec(text)?.[1];

describe('what mc radar reads and reports', () => {
  it('only stores the first text, then hands the session a changed clause and a moved date', () => using(async (world) => {
    const first = await world.pass(W1);
    assert.equal(first.ok, true);
    assert.match(world.sessions[0], /## Differences[\s\S]*?\n\n\(none\)/u);
    assert.deepEqual([first.run.read, first.run.total, first.run.unread], [6, 6, []]);

    world.pages[TERMS] = page('Clause 4: notice is 14 days.', 'Effective 1 February 2027.');
    await world.pass(W2);
    const text = world.sessions[1];
    assert.match(text, /^### [0-9a-f]{10}: Acme, terms$/mu);
    assert.match(text, /^-Clause 4: notice is 30 days\.$/mu);
    assert.match(text, /^\+Clause 4: notice is 14 days\.$/mu);
    assert.match(text, /^-Effective 1 March 2027\.$/mu);
    assert.match(text, /^\+Effective 1 February 2027\.$/mu);
  }));

  it('reports no new time stamp or id', () => using(async (world) => {
    world.pages[TERMS] = page('Updated 2026-12-07T07:00:00Z', 'build: 3f2a9c1d4e5b6a7f8091', 'Fetched 12 minutes ago');
    await world.pass(W1);
    world.pages[TERMS] = page('Updated 2026-12-14T09:41:03Z', 'build: 0a1b2c3d4e5f60718293', 'Fetched 3 minutes ago');
    await world.pass(W2);
    assert.match(world.sessions[1], /## Differences[\s\S]*?\n\n\(none\)/u);
  }));

  it('gives the session the web and nothing else, and the ground of what we are', () => using(async (world) => {
    await world.pass(W1);
    const [call] = world.calls;
    const at = call.args.indexOf('--tools');
    assert.deepEqual(call.args.slice(at, at + 4), ['--tools', 'WebSearch,WebFetch', '--allowedTools', 'WebSearch,WebFetch']);
    assert.equal(call.args.filter((arg) => arg === '--tools').length, 1);
    assert.deepEqual([call.env.MC_ROLE, call.env.MC_MODEL], ['martin', 'sonnet']);
    assert.ok(call.timeoutMs <= 60 * 60_000 && call.timeoutMs > 0);
    assert.match(world.sessions[0], /AI providers in use \| Acme/u);
    assert.match(world.sessions[0], /the owner 2026-12-25: no/u);
    assert.doesNotMatch(world.sessions[0], /Martin \d/u);
    assert.match(world.sessions[0], /Acme, notices — Acme notices to developers\. Since 2026-11-06\./u);
  }));

  it('never counts an unread address as unchanged, and reads it from its last text', () => using(async (world) => {
    await world.pass(W1);
    world.pages[TERMS] = 503;
    const broken = await world.pass(W2);
    assert.deepEqual([broken.run.read, broken.run.total, broken.run.unread], [2, 3, [{ label: 'Acme, terms', times: 1, why: 'answered 503' }]]);
    assert.match((await world.command([])).out, /read +2 of 3 addresses · not read: Acme, terms \(1st time\)/u);

    world.pages[TERMS] = page('Clause 4: notice is 14 days.', 'Effective 1 March 2027.');
    await world.pass(W3);
    assert.match(world.sessions[2], /^-Clause 4: notice is 30 days\.\n\+Clause 4: notice is 14 days\.$/mu);
  }));

  it('keeps the last text for a difference the answer does not sort and a search it does not report', () => using(async (world) => {
    await world.pass(W1);
    world.pages[TERMS] = page('Clause 4: notice is 14 days.');
    world.say = () => ({ findings: [], searched: [] });
    const out = await world.pass(W2);
    assert.deepEqual(out.run.unread.map((one) => [one.label, one.why]), [['Acme, terms', 'not sorted'], ['Acme, notices', 'not searched']]);
    world.say = () => ({});
    await world.pass(W3);
    assert.match(world.sessions[2], /^\+Clause 4: notice is 14 days\.$/mu);
    assert.match(world.sessions[2], /Since 2026-12-07\./u);
  }));

  it('reports at most five in one run, nearest date first, and the rest in the next', () => using(async (world) => {
    world.say = ({ searches }) => ({ findings: [
      may(searches[0], 7), may(searches[0], 2), may(searches[0], 5), may(searches[0], 9, { from: 'not yet decided' }),
      may(searches[0], 1), may(searches[0], 6), may(searches[0], 3),
    ] });
    await world.pass(W1);
    assert.deepEqual(world.state().findings.filter((one) => one.handed).map((one) => one.title).sort(), ['Change 1', 'Change 2', 'Change 3', 'Change 5', 'Change 6']);
    assert.equal(world.cases().length, 5);
    assert.deepEqual(deskLines({ env: world.env, now: new Date(W1) }), ['Radar: 2 findings wait for the next run']);
    assert.match((await world.command([])).out, /new +7 — 5 handed to mc legal, 2 wait for the next run/u);
    const found = world.cases().find((one) => one.title === 'Change 1');
    assert.equal(found.source, 'radar');
    assert.deepEqual([found.rule.reference, found.rule.quote], ['[Acme terms](https://acme.invalid/terms/1) — clause 1; from: 2027-01-01', 'Notice is 1 days.']);

    world.say = () => ({});
    await world.pass(W2);
    assert.equal(world.cases().length, 7);
    assert.deepEqual(deskLines({ env: world.env, now: new Date(W2) }), []);
    assert.match((await world.command([])).out, /new +0 — 2 from before handed to mc legal/u);
  }));

  it('opens no case for a finding that does not quote the rule, and reads its address again', () => using(async (world) => {
    await world.pass(W1);
    world.pages[TERMS] = page('Clause 4: notice is 14 days.');
    world.say = ({ text }) => ({ findings: [may(idOf(text, 'Acme, terms'), 1, { quote: '' })] });
    const out = await world.pass(W2);
    assert.deepEqual(world.cases(), []);
    assert.deepEqual(out.run.unread.map((one) => one.why), ['not sorted']);
  }));

  it('reports the complete canonical incident rule to the existing legal page, not another case', () => using(async (world) => {
    await world.pass(W1);
    assert.match(world.sessions[0], /cybersecurity-incidents: \[SFS 2025:1506\].*; \[Act 435\/2025\]/u);
    world.pages[TERMS] = page('Incident time changed.');
    world.say = ({ text }) => ({ findings: [may(idOf(text, 'Acme, terms'), 1, { reference: `${INCIDENT_REFS.split('; ')[0]}; from: 2027-01-01` })] });
    const partial = await world.pass(W2);
    assert.deepEqual(world.cases(), []);
    assert.deepEqual(partial.run.unread.map((one) => one.why), ['not sorted']);
    const quotes = ['Swedish clause changed.', 'Danish clause unchanged.'];
    world.say = ({ text }) => ({ findings: [may(idOf(text, 'Acme, terms'), 1, { reference: `${INCIDENT_REFS}; from: 2027-01-01 (SE), 2025-07-01 (DK)`, quotes })] });
    await world.pass(W3);
    const [found] = world.cases();
    assert.deepEqual(world.cases().map((one) => one.name), ['cybersecurity-incidents']);
    assert.equal(found.rule.page, 'cybersecurity-incidents');
    assert.equal(found.rule.reference, `${INCIDENT_REFS}; from: 2027-01-01 (SE), 2025-07-01 (DK)`);
    assert.equal(found.rule.quote, quotes.join(' '));
  }, { positions: { 'cybersecurity-incidents': INCIDENT_PAGE } }));

  it('corrects a handover refused by the real case store on the next weekly reading', () => using(async (world) => {
    world.say = ({ searches }) => ({ findings: [may(searches[0], 1, { reference: `${INCIDENT_REFS.split('; ')[0]}; from: 2027-01-01` })] });
    world.deps.openCase = (...args) => {
      world.addPosition('cybersecurity-incidents', INCIDENT_PAGE);
      delete world.deps.openCase;
      return openCase(...args);
    };
    await world.pass(W1);
    assert.deepEqual(world.cases(), []);
    assert.match(world.state().findings[0].problem, /same complete set/u);
    world.say = ({ text }) => {
      const id = /^- ([0-9a-f]{10}): the earlier report below was refused/mu.exec(text)?.[1];
      assert.ok(id);
      return { findings: [may(id, 1, { reference: `${INCIDENT_REFS}; from: 2027-01-01 (SE), 2025-07-01 (DK)`, quotes: ['Swedish clause changed.', 'Danish clause unchanged.'] })] };
    };
    await world.pass(W2);
    assert.deepEqual(world.cases().map((one) => one.name), ['cybersecurity-incidents']);
    assert.ok(world.state().findings[0].superseded);
    assert.deepEqual(deskLines({ env: world.env, now: new Date(W2) }), []);
  }));

  it('logs every finding from a date with its source and reason', () => using(async (world) => {
    world.say = ({ searches }) => ({ findings: [may(searches[0]), { source: searches[0], concerns: 'no', title: 'A new product', why: 'We do not use it.', url: 'https://acme.invalid/news' }] });
    await world.pass(W1);
    assert.equal((await world.command(['log', '--since', '2026-12-01'])).out, [
      '2026-12-07  Change 1 — may concern us — change-1: opened rule',
      '  source  Acme terms — https://acme.invalid/terms/1',
      '  reason  We rely on it.',
      '2026-12-07  A new product — does not concern us',
      '  source  Acme, notices — https://acme.invalid/news',
      '  reason  We do not use it.',
      '',
    ].join('\n'));
    assert.equal((await world.command(['log', '--since', '2026-12-08'])).out, 'no findings since 2026-12-08\n');
  }));

  it('says which provider that counts and which country lack addresses', () => using(async (world) => {
    const out = await world.pass(W1);
    assert.deepEqual(out.run.unread.map((one) => one.label).sort(), ['Acme, sub-processors', 'Denmark, no addresses', 'newcomer, no addresses']);
    assert.equal(world.state().law.left, 1);
  }, {
    sources: { providers: [{ ...SOURCES.providers[0], sources: SOURCES.providers[0].sources.filter((one) => one.kind !== 'sub-processors') }], law: { eu: SOURCES.law.eu, se: SOURCES.law.se } },
    register: `${REGISTER}| \`newcomer\` | active |\n`,
  }));
});

describe('when mc radar runs', () => {
  it('reads providers every week and law each month until it has been read', () => using(async (world) => {
    world.pages[SE] = 500;
    assert.deepEqual((await world.pass(W1)).run.parts, ['providers', 'law']);
    assert.equal((await world.pass('2026-12-09T08:00:00Z')).started, false);

    world.pages[SE] = page('SFS 2026:1');
    const second = await world.pass(W2);
    assert.deepEqual([second.run.parts, second.run.total], [['providers', 'law'], 4], 'the one unread law address is still due');
    assert.deepEqual((await world.pass(W3)).run.parts, ['providers']);
    const january = await world.pass(NEXT_MONTH);
    assert.deepEqual([january.run.parts, january.run.total], [['providers', 'law'], 6]);
  }));

  it('does not start a broken run again within the week, and reads from the last that succeeded', () => using(async (world) => {
    await world.pass(W1);
    world.pages[TERMS] = page('Clause 4: notice is 14 days.');
    world.say = () => ({ crash: true });
    assert.equal((await world.pass(W2)).ok, false);
    assert.equal((await world.pass('2026-12-16T08:00:00Z')).started, false);
    assert.equal(world.sessions.length, 2);
    assert.match((await world.command([])).out, /last run +providers 2026-12-07 · law 2026-12-07\nfailed +2026-12-14 — the session did not finish/u);

    world.say = () => ({});
    await world.pass(W3);
    assert.match(world.sessions[2], /^-Clause 4: notice is 30 days\.$/mu);
    assert.match(world.sessions[2], /Since 2026-12-07\./u);
    assert.match(world.sessions[2], /what no page announces, since 2026-12-07: .*providers and platforms \(Acme\)/u);
  }));

  it('waits for Monday morning and for the hours of an address', () => using(async (world) => {
    assert.deepEqual(radarDue({ state: {}, now: new Date('2026-12-07T05:59:00Z') }), []);
    // 00:30 in Copenhagen, a Tuesday: the Danish API is closed.
    assert.equal((await world.pass('2026-12-07T23:30:00Z')).started, false);
    assert.equal(world.fetched.length, 0);
    assert.equal((await world.pass('2026-12-08T07:00:00Z')).started, true);
  }));

  it('keeps what a law page listed between two monthly reads and has since dropped', () => using(async (world) => {
    await world.pass(W1);
    world.pages[EU] = page('Act one', 'Act two, listed for a week');
    await world.pass(W2);
    assert.doesNotMatch(world.sessions[1], /Official Journal/u, 'law is not judged twice in a month');
    world.pages[EU] = page('Act three');
    await world.pass(NEXT_MONTH);
    assert.match(world.sessions[2], /^\+Act two, listed for a week$/mu);
    assert.match(world.sessions[2], /^\+Act three$/mu);
    await world.pass('2027-02-01T08:00:00Z');
    assert.doesNotMatch(world.sessions[3], /Act two/u, 'it is judged once');
  }));

  it('keeps what a broken run saw listed and has since dropped', () => using(async (world) => {
    await world.pass(W1);
    world.pages[EU] = page('Act one', 'Act two, listed for a week');
    world.say = () => ({ crash: true });
    await world.pass(NEXT_MONTH);
    world.pages[EU] = page('Act one');
    world.say = () => ({});
    await world.pass('2027-01-11T08:00:00Z');
    assert.match(world.sessions[2], /^\+Act two, listed for a week$/mu);
  }));

  it('reads the Danish list ten days back, as the new laws and orders with their titles', () => using(async (world) => {
    const entry = (accessionsnummer, shortName, reasonForChange = 'NewDocument') => ({ accessionsnummer, reasonForChange, documentType: { shortName } });
    await world.pass(W1);
    assert.deepEqual(world.fetched.filter((url) => url.startsWith(`${DK}?date=`)).map((url) => url.split('=')[1]),
      ['11-28', '11-29', '11-30', '12-01', '12-02', '12-03', '12-04', '12-05', '12-06', '12-07'].map((day) => `2026-${day}`));

    world.listed['2026-12-10'] = [entry('B1', 'BEK H'), entry('L2', 'LOV C'), entry('B3', 'VEJ'), entry('B4', 'LBK H'), entry('B5', 'BEK H', 'Corrected')];
    world.titles = { B1: 'Order on cyber security', L2: 'Act on data', B6: 'Order on logs' };
    await world.pass(W2);
    world.listed = { '2027-01-03': [entry('B6', 'BEK H')] };
    await world.pass(NEXT_MONTH);
    const text = world.sessions.at(-1);
    assert.match(text, /^\+BEK H 1\/2026 — Order on cyber security — https:\/\/www\.retsinformation\.dk\/eli\/accn\/B1$/mu);
    assert.match(text, /^\+LOV C 2\/2026 — Act on data — /mu);
    assert.match(text, /^\+BEK H 6\/2026 — Order on logs — /mu);
    assert.doesNotMatch(text, /accn\/B[345]/u);
  }));

  it('does not advance law coverage across a missed weekly collection without archive recovery', () => using(async (world) => {
    await world.pass(W1);
    const id = Object.entries(world.state().sources).find(([, one]) => one.label === 'Denmark, Retsinformation')[0];
    assert.equal(world.state().sources[id].collected_at, new Date(W1).toISOString());
    world.pages[DK] = 503;
    const missed = await world.pass(W2);
    assert.deepEqual(missed.run.unread.map((one) => one.label), ['Denmark, Retsinformation']);
    assert.equal(world.state().sources[id].collected_at, new Date(W1).toISOString());
    assert.equal(world.state().law.left, 1);
    delete world.pages[DK];
    world.say = () => ({ recovered: [] });
    const incomplete = await world.pass(W3);
    assert.match(world.sessions.at(-1), /Denmark, Retsinformation.*; from 2026-12-07 through 2026-12-21\./u);
    assert.match(incomplete.run.unread[0].why, /collection gap/u);
    assert.equal(world.state().sources[id].collected_at, new Date(W1).toISOString());
    assert.equal(world.state().sources[id].read_at, new Date(W1).toISOString());
    assert.deepEqual(deskLines({ env: world.env, now: new Date(NEXT_MONTH) }), ['Radar cannot read: Denmark, Retsinformation — 4 weeks']);
    world.say = () => ({ findings: [may(id, 1, { title: 'Archived Danish order' })] });
    const recovered = await world.pass('2026-12-28T08:00:00Z');
    assert.deepEqual(recovered.run.unread, []);
    assert.equal(world.state().sources[id].collected_at, '2026-12-28T08:00:00.000Z');
    assert.equal(world.state().law.left, 0);
    assert.equal(world.cases()[0].title, 'Archived Danish order');
  }));

  it('recovers a shorter Danish gap with the overlapping API list itself', () => using(async (world) => {
    await world.pass('2026-12-13T08:00:00Z');
    world.pages[DK] = 503;
    await world.pass(W2);
    delete world.pages[DK];
    world.listed['2026-12-13'] = [{ accessionsnummer: 'B1', reasonForChange: 'NewDocument', documentType: { shortName: 'BEK H' } }];
    world.titles.B1 = 'Order released after the previous collection';
    world.say = () => ({ recovered: [] });
    const result = await world.pass(W3);
    assert.deepEqual(result.run.unread, []);
    assert.match(world.sessions.at(-1), /\+BEK H 1\/2026 — Order released after the previous collection/u);
    assert.deepEqual(result.run.recoveries, []);
    const source = Object.values(world.state().sources).find((one) => one.label === 'Denmark, Retsinformation');
    assert.equal(source.collected_at, new Date(W3).toISOString());
  }));

  it('counts the Danish list as unread when the API refuses', () => using(async (world) => {
    world.pages[DK] = 500;
    const out = await world.pass(W1);
    assert.deepEqual(out.run.unread.map((one) => [one.label, one.why]), [['Denmark, Retsinformation', 'answered 500']]);
  }));

  it('refuses a second run while one holds the lock', () => using(async (world) => {
    mkdirSync(runnerDir(world.env), { recursive: true });
    assert.equal(takeClaim(join(runnerDir(world.env), 'signals.claim'), { pid: process.pid, radar: '2026-12-07T05:02:00Z' }).ok, true);
    const out = await world.command(['run', '--providers']);
    assert.equal(out.code, 1);
    assert.match(out.err, /^mc: radar is already running since \d{2}:02\n$/u);
    assert.equal(world.fetched.length, 0);
  }));

  it('shares the weekly admission between terminal and runner, including all due parts', () => using(async (world) => {
    const first = await world.command(['run', '--providers']);
    assert.equal(first.code, 0, first.err);
    assert.deepEqual(world.state().runs[0].parts, ['providers', 'law']);
    const calls = world.fetched.length;
    const out = await world.command(['run', '--law']);
    assert.equal(out.code, 1);
    assert.match(out.err, /already run this week/u);
    assert.equal((await world.pass(W1)).started, false);
    assert.equal(world.fetched.length, calls);
    await world.pass(W2);
    assert.equal((await world.command(['run', '--providers'])).code, 1);
  }));

  it('records admission before reading pages, including a failed collection', () => using(async (world) => {
    const fetch = world.deps.fetch;
    world.deps.readPage = async () => {
      assert.equal(world.state().runs[0].started_at, new Date(W1).toISOString());
      throw new Error('collection broke');
    };
    assert.equal((await world.pass(W1)).ok, false);
    assert.equal(world.state().runs[0].reason, 'collection broke');
    assert.equal((await world.command(['run', '--providers'])).code, 1);
    assert.equal((await world.pass(W1)).started, false);
    delete world.deps.readPage;
    world.deps.fetch = fetch;
    assert.equal((await world.pass(W2)).ok, true);
  }));

  it('spends collection time out of the one-hour budget and stops before Sonnet if exhausted', () => using(async (world) => {
    let at = new Date(W1);
    const fetch = world.deps.fetch;
    world.deps.fetch = async (...args) => { at = new Date(Date.parse(W1) + 10 * 60_000); return fetch(...args); };
    await world.pass(W1, { now: () => at });
    assert.ok(world.calls[0].timeoutMs <= 50 * 60_000 && world.calls[0].timeoutMs > 0);
    at = new Date(W2);
    world.deps.fetch = async (...args) => { at = new Date(Date.parse(W2) + 60 * 60_000); return fetch(...args); };
    const result = await world.pass(W2, { now: () => at });
    assert.equal(result.ok, false);
    assert.match(result.run.reason, /sixty minutes/u);
    assert.equal(world.calls.length, 1);
    assert.equal((await world.pass(W2)).started, false);
  }));

  it('names at the desk an address that has not been read for four weeks', () => using(async (world) => {
    world.pages[TERMS] = 404;
    await world.pass(W1);
    assert.deepEqual(deskLines({ env: world.env, now: new Date(W3) }), []);
    assert.deepEqual(deskLines({ env: world.env, now: new Date(NEXT_MONTH) }), ['Radar cannot read: Acme, terms — 4 weeks']);
  }));
});
