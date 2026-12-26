/**
 * `mc programs after`: states, replaces and removes what a phase of an opted-in
 * programme waits for, writing the record and nothing beside it, and refuses —
 * with every file left as it was — a cycle, a phase with no goal, a programme
 * that is not opted in, an invalid record and a caller that is not allowed.
 * Every case runs under a temporary programmes home with a placeholder
 * programme `prog`.
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';

import { run as programs } from '../../src/mc/commands/programs.js';
import { RECORD_FILE } from '../../src/mc/programme-record.js';
import { goalJson } from './_helpers/goal-file.js';

const NOW = new Date('2026-11-14T10:20:30.456Z');
const RECORD = { schema: 'mc-programme', version: 1, horizon: 'mc-autonomy', end: 'Done when it holds.', state: 'open', created: '2026-11-14T10:20:30Z', created_by: 'person' };
const STATED = { ...RECORD, phases: { order: 'stated' } };

const putRecord = (home, name, record) => {
  mkdirSync(join(home, name), { recursive: true });
  writeFileSync(join(home, name, RECORD_FILE), typeof record === 'string' ? record : `${JSON.stringify(record, null, 2)}\n`);
};

/** A temporary root with `prog` holding one goal in each of phases 1, 2 and 3, a LOG.md each and a desk file. */
function area(record = STATED) {
  const root = mkdtempSync(join(tmpdir(), 'mc-after-'));
  const home = join(root, 'programs');
  for (const phase of [1, 2, 3]) {
    const dir = join(home, 'prog', 'goals', `g${phase}`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'GOAL.json'), goalJson({ phase }));
    writeFileSync(join(dir, 'LOG.md'), `# g${phase}\n`);
  }
  if (record !== null) putRecord(home, 'prog', record);
  writeFileSync(join(root, 'desk.txt'), 'a desk item\n');
  return { root, home, env: { MC_WORK_ROOT: root, MC_HOME: join(root, 'mc-home') }, done: () => rmSync(root, { recursive: true, force: true }) };
}

/** Every file under `dir` and its text, so a refused call can be shown to have changed none. */
function snapshot(dir, at = dir, seen = {}) {
  for (const entry of readdirSync(at)) {
    const path = join(at, entry);
    if (statSync(path).isDirectory()) snapshot(dir, path, seen);
    else seen[path.slice(dir.length)] = readFileSync(path, 'utf8');
  }
  return seen;
}

async function call(argv, env) {
  let out = '';
  let err = '';
  const code = await programs(argv, { env, now: NOW, stdout: { write: (text) => { out += text; } }, stderr: { write: (text) => { err += text; } } });
  return { code, out, err };
}

const recordOf = (home, name = 'prog') => JSON.parse(readFileSync(join(home, name, RECORD_FILE), 'utf8'));
const WITHOUT_RECORD = (seen) => Object.fromEntries(Object.entries(seen).filter(([path]) => !path.endsWith(RECORD_FILE)));

describe('mc programs after: states, replaces and removes', () => {
  it('states, replaces and removes what a phase waits for, writing the record alone', async () => {
    const a = area();
    try {
      const before = snapshot(a.root);
      let { code, out } = await call(['after', 'prog', '3', '2', '1', '2'], a.env);
      assert.equal(code, 0, out);
      assert.equal(out, 'mc: prog · phase 3 · after phase 1, 2\n');
      assert.deepEqual(recordOf(a.home).phases, { order: 'stated', after: { 3: [1, 2] } });
      assert.deepEqual(Object.keys(recordOf(a.home)), Object.keys(STATED));
      for (const key of Object.keys(RECORD).filter((key) => key !== 'version' && key !== 'state')) assert.deepEqual(recordOf(a.home)[key], RECORD[key], key);
      assert.equal(recordOf(a.home).state, 'ready', 'open normalizes to ready');
      assert.equal(recordOf(a.home).version, 2, 'an actual write upgrades the old record');
      assert.deepEqual(WITHOUT_RECORD(snapshot(a.root)), WITHOUT_RECORD(before));

      const shown = await call(['show', 'prog'], a.env);
      assert.match(shown.out, /phases: stated/u);
      assert.match(shown.out, /phase 3 after phase 1, 2/u);

      ({ code, out } = await call(['after', 'prog', '3', '2'], a.env));
      assert.equal(code, 0);
      assert.deepEqual(recordOf(a.home).phases.after, { 3: [2] });
      assert.deepEqual(WITHOUT_RECORD(snapshot(a.root)), WITHOUT_RECORD(before));

      ({ code, out } = await call(['after', 'prog', '3', '--none'], a.env));
      assert.equal(code, 0);
      assert.equal(out, 'mc: prog · phase 3 · waits for no phase\n');
      assert.equal(Object.hasOwn(recordOf(a.home).phases.after ?? {}, '3'), false);
      assert.deepEqual(WITHOUT_RECORD(snapshot(a.root)), WITHOUT_RECORD(before));
    } finally { a.done(); }
  });
});

describe('mc programs after: refuses with the state on disk', () => {
  const refused = async (a, argv, pattern, code = 1, env = a.env) => {
    const before = snapshot(a.root);
    const result = await call(argv, env);
    assert.equal(result.code, code, `${argv.join(' ')}: ${result.err}`);
    assert.match(result.err, pattern);
    assert.equal(result.out, '');
    assert.deepEqual(snapshot(a.root), before, `${argv.join(' ')} changed a file`);
  };

  it('exits 1 for a programme or record that cannot take it', async () => {
    const a = area();
    try {
      await refused(a, ['after', 'nowhere', '2', '1'], /no programme nowhere/u);
      mkdirSync(join(a.home, 'bare'));
      await refused(a, ['after', 'bare', '2', '1'], /no record/u);
      putRecord(a.home, 'plain', RECORD);
      await refused(a, ['after', 'plain', '2', '1'], /run in sequence.*mc goal phase/su);
      putRecord(a.home, 'broken', '{');
      await refused(a, ['after', 'broken', '2', '1'], /mc programs show broken/u);
    } finally { a.done(); }
  });

  it('exits 1 for the manager naming a phase with no goal', async () => {
    const a = area();
    const manager = { ...a.env, MC_ROLE: 'manager' };
    try {
      await refused(a, ['after', 'prog', '4', '1'], /no goal in phase 4/u, 1, manager);
      await refused(a, ['after', 'prog', '1', '4'], /no goal in phase 4/u, 1, manager);
    } finally { a.done(); }
  });

  it('exits 1 for a cycle, and names the phases of a long one', async () => {
    const a = area({ ...STATED, phases: { order: 'stated', after: { 1: [3] } } });
    try {
      await refused(a, ['after', 'prog', '3', '1'], /phases? 1, 3.*cycle/su);
      putRecord(a.home, 'prog', { ...STATED, phases: { order: 'stated', after: { 1: [2], 2: [3] } } });
      await refused(a, ['after', 'prog', '3', '1'], /phases 1, 2, 3 would wait for one another in a cycle/u);
    } finally { a.done(); }
  });

  it('exits 2 for a malformed call', async () => {
    const a = area();
    try {
      await refused(a, ['after', 'prog', '2', '2'], /cannot wait for itself/u, 2);
      await refused(a, ['after', 'prog', '0', '1'], /not a phase/u, 2);
      await refused(a, ['after', 'prog', 'x', '1'], /not a phase/u, 2);
      await refused(a, ['after', 'prog', '2'], /needs the phases/u, 2);
      await refused(a, ['after', 'prog', '2', '1', '--none'], /not both/u, 2);
      await refused(a, ['after', 'prog', '2', '1', '--force'], /--force/u, 2);
    } finally { a.done(); }
  });

  it('exits 2 for a role that may not state the order, and names it', async () => {
    const a = area();
    try {
      // `plan` stated the order until the plan role went with `mc plan` (2026-11-21).
      for (const role of ['build-session:goal', 'review-session:goal', 'mend-session', 'decision', 'learning', 'work', 'plan']) {
        await refused(a, ['after', 'prog', '3', '1'], new RegExp(`${role}`, 'u'), 2, { ...a.env, MC_ROLE: role });
      }
      await refused(a, ['after', 'prog', '3', '1'], /Martin role is interactive-only/u, 2, { ...a.env, MC_ROLE: 'martin', MC_HEADLESS: '1' });
      await refused(a, ['after', 'prog', '3', '1'], /build-session:goal/u, 2, { ...a.env, MC_GOAL: 'prog/g3' });
    } finally { a.done(); }
  });
});

describe('mc programs after: who may call', () => {
  it('lets a person, the manager and interactive Martin state an order', async () => {
    for (const extra of [{}, { MC_ROLE: 'manager' }, { MC_ROLE: 'manager', MC_HEADLESS: '1' }, { MC_ROLE: 'martin' }]) {
      const a = area();
      try {
        const { code, err } = await call(['after', 'prog', '3', '2', '1'], { ...a.env, ...extra });
        assert.equal(code, 0, `${JSON.stringify(extra)}: ${err}`);
        assert.deepEqual(recordOf(a.home).phases.after, { 3: [1, 2] });
      } finally { a.done(); }
    }
  });
});

describe('mc programs after: a phase with no goal', () => {
  it('lets a person and interactive Martin state and remove it, and anyone remove it', async () => {
    for (const extra of [{}, { MC_ROLE: 'martin' }]) {
      const a = area();
      try {
        assert.equal((await call(['after', 'prog', '4', '1'], { ...a.env, ...extra })).code, 0);
        assert.deepEqual(recordOf(a.home).phases.after, { 4: [1] });
        assert.equal((await call(['after', 'prog', '2', '5'], { ...a.env, ...extra })).code, 0);
        assert.deepEqual(recordOf(a.home).phases.after, { 2: [5], 4: [1] });
        assert.equal((await call(['after', 'prog', '4', '--none'], { ...a.env, MC_ROLE: 'manager' })).code, 0);
        assert.deepEqual(recordOf(a.home).phases.after, { 2: [5] });
      } finally { a.done(); }
    }
  });
});

describe('mc programs after: the usage and which programmes take it', () => {
  it('holds both forms of the verb and who may call it', async () => {
    const { out } = await call([], {});
    assert.match(out, /programs after <programme> <phase> <phase>…/u);
    assert.match(out, /programs after <programme> <phase> --none/u);
    assert.match(out, /a person, interactive Martin or the manager/u);
  });

  it('is opted in by create and not by record', async () => {
    const a = area(null);
    try {
      let result = await call(['create', 'fresh', '--end', 'Fresh is done when it holds.'], a.env);
      assert.equal(result.code, 0, result.err);
      const keys = Object.keys(recordOf(a.home, 'fresh'));
      assert.equal(keys.at(-1), 'phases');
      assert.deepEqual(recordOf(a.home, 'fresh').phases, { order: 'stated' });
      assert.deepEqual(JSON.parse((await call(['show', 'fresh', '--json'], a.env)).out).record.phases, { order: 'stated' });
      for (const phase of [1, 2]) {
        const dir = join(a.home, 'fresh', 'goals', `g${phase}`);
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, 'GOAL.json'), goalJson({ phase }));
      }
      result = await call(['after', 'fresh', '2', '1'], a.env);
      assert.equal(result.code, 0, result.err);

      mkdirSync(join(a.home, 'old', 'goals', 'g1'), { recursive: true });
      writeFileSync(join(a.home, 'old', 'goals', 'g1', 'GOAL.json'), goalJson({ phase: 1 }));
      writeFileSync(join(a.home, 'old', 'goals', 'g1', 'LOG.md'), '');
      result = await call(['record', 'old', '--end', 'Old is done when it holds.'], a.env);
      assert.equal(result.code, 0, result.err);
      assert.equal(Object.hasOwn(recordOf(a.home, 'old'), 'phases'), false);
      result = await call(['after', 'old', '1', '--none'], a.env);
      assert.equal(result.code, 1);
    } finally { a.done(); }
  });
});

// Order mc-parts-are-goals, Part 1: a part waits for the part before it unless it says it runs in parallel with it,
// and the record is written from that.
describe('an order gives what its parts wait for', () => {
  const order = (...lines) => `# prog\n\nRepositories: memoro-cli.\n\n## Decided\n\n### Added by the desk\n\nNone.\n\n## Parts\n\n${lines.map((line, at) => `### Part ${at + 1} — P${at + 1}\n\n${line}\n`).join('\n')}`;
  const desk = (a) => ({ ...a.env, MC_ROLE: 'martin' });
  const DRAFT = { ...STATED, version: 2, state: 'draft' };
  const page = (a) => join(a.home, 'prog', 'README.md');
  const LINE = 'In parallel with the previous part.';

  it('mc programs state ready writes the dependencies from the parts, keyed by part, in the write that sets the state, the phase of the last goal among them, and mc programs after works as before', async () => {
    const a = area(DRAFT);
    try {
      writeFileSync(page(a), order('Closes: a.', 'Closes: b.', LINE, 'Closes: d.'));
      const result = await call(['state', 'prog', 'ready', '--no-acts'], desk(a));
      assert.equal(result.code, 0, result.err);
      assert.deepEqual([recordOf(a.home).state, recordOf(a.home).phases], ['ready', { order: 'stated', after: { 2: [1], 3: [1], 4: [2, 3], 5: [4] } }]);
      assert.deepEqual(Object.keys(recordOf(a.home)), ['schema', 'version', 'horizon', 'end', 'state', 'ready_at', 'created', 'created_by', 'phases', 'acts'], 'every key in its place, with when it was set ready after the state');
      // A changed line is written by setting the order ready again.
      writeFileSync(page(a), order('Closes: a.', LINE, 'Closes: c.'));
      assert.equal((await call(['state', 'prog', 'ready', '--no-acts'], desk(a))).code, 0);
      assert.deepEqual(recordOf(a.home).phases, { order: 'stated', after: { 3: [1, 2], 4: [3] } });
      // The fixture's goals are in phases 1, 2 and 3: the verb states a dependency of theirs as it does on any stated programme.
      const stated = await call(['after', 'prog', '3', '1'], a.env);
      assert.deepEqual([stated.code, stated.err], [0, '']);
      assert.deepEqual(recordOf(a.home).phases, { order: 'stated', after: { 3: [1], 4: [3] } });
      // Setting it draft reads no part.
      writeFileSync(page(a), order('Closes: a gap.'));
      assert.equal((await call(['state', 'prog', 'draft'], desk(a))).code, 0);
      assert.deepEqual(recordOf(a.home).phases, { order: 'stated', after: { 3: [1], 4: [3] } });
    } finally { a.done(); }
  });

  // Fault it guards: ready writes no outside wait (the runner admits the part at once), or keeps a misspelt one that no
  // goal ever meets.
  it('mc programs state ready writes what a part waits for in another programme, refuses one that is not there, and clears it when the line goes', async () => {
    const a = area(DRAFT);
    try {
      putRecord(a.home, 'other', STATED);
      writeFileSync(join(a.home, 'other', 'README.md'), order('Closes: x.', 'Closes: y.'));
      writeFileSync(page(a), order('Closes: a.', 'Waits for `other` part 3.'));
      const refused = await call(['state', 'prog', 'ready', '--no-acts'], desk(a));
      assert.equal(refused.code, 1);
      assert.match(refused.err, /Part 2 waits for other part 3: other's README\.md has no Part 3/u);
      assert.equal(recordOf(a.home).state, 'draft', 'nothing is written');
      writeFileSync(page(a), order('Closes: a.', 'Waits for `nowhere`.'));
      assert.match((await call(['state', 'prog', 'ready', '--no-acts'], desk(a))).err, /there is no programme nowhere/u);
      writeFileSync(page(a), order('Closes: a.', 'Waits for `other` parts 1 and 2.\nWaits for `other`.'));
      assert.equal((await call(['state', 'prog', 'ready', '--no-acts'], desk(a))).code, 0);
      assert.deepEqual(recordOf(a.home).phases, { order: 'stated', after: { 2: [1], 3: [2] }, outside: { 2: ['other', 'other#1', 'other#2'] } });
      const shown = await call(['show', 'prog'], a.env);
      assert.match(shown.out, /phase 2 after other, other part 1, other part 2/u);
      writeFileSync(page(a), order('Closes: a.', 'Closes: b.'));
      assert.equal((await call(['state', 'prog', 'ready', '--no-acts'], desk(a))).code, 0);
      assert.deepEqual(recordOf(a.home).phases, { order: 'stated', after: { 2: [1], 3: [2] } }, 'ready again with the line gone clears it');
    } finally { a.done(); }
  });

  it('a programme whose goals were written in the old form keeps the dependencies stated for it when it is set ready again', async () => {
    // Fault protected: the phases of such goals are not part numbers, so writing the parts' order would start them in the wrong order.
    const a = area({ ...DRAFT, phases: { order: 'stated', after: { 3: [1] } } });
    try {
      writeFileSync(page(a), order('Closes: a.', 'Closes: b.'));
      const goal = join(a.home, 'prog', 'goals', 'g1', 'GOAL.json');
      writeFileSync(goal, goalJson({ phase: 1, documents: [{ label: 'Part 2', path: page(a) }] }));
      assert.equal((await call(['state', 'prog', 'ready', '--no-acts'], desk(a))).code, 0);
      assert.deepEqual([recordOf(a.home).state, recordOf(a.home).phases], ['ready', { order: 'stated', after: { 3: [1] } }]);
      // Order goal-routes, Part 2: once that goal is dropped, setting the revised order ready leaves it out, so the
      // record states what the parts give and the cut can make their goals.
      writeFileSync(goal, goalJson({ phase: 1, stage: 'dropped', documents: [{ label: 'Part 2', path: page(a) }] }));
      writeFileSync(join(dirname(goal), 'LOG.md'), '## 2026-11-10T09:00Z · claude · dropped · ready · by martin\n\nDone: dropped\n');
      assert.equal((await call(['state', 'prog', 'ready', '--no-acts'], desk(a))).code, 0);
      assert.deepEqual(recordOf(a.home).phases, { order: 'stated', after: { 2: [1], 3: [2] } });
    } finally { a.done(); }
  });

  it('a record that stated no phases gets them from the parts, and a document with no part is set ready as before', async () => {
    const plain = area({ ...RECORD, version: 2, state: 'draft' });
    try {
      writeFileSync(page(plain), order('Closes: a.', 'Closes: b.'));
      assert.equal((await call(['state', 'prog', 'ready', '--no-acts'], desk(plain))).code, 0);
      assert.deepEqual(recordOf(plain.home).phases, { order: 'stated', after: { 2: [1], 3: [2] } });
    } finally { plain.done(); }
    const a = area(DRAFT);
    try {
      writeFileSync(page(a), '# prog\n\nNo parts yet.\n');
      assert.equal((await call(['state', 'prog', 'ready', '--no-acts'], desk(a))).code, 0);
      assert.deepEqual([recordOf(a.home).state, recordOf(a.home).phases], ['ready', { order: 'stated' }]);
    } finally { a.done(); }
  });
});

// Order cut-and-goal-names, Part 3: the cut adds the documentation goal itself, so ready refuses an order with a part
// named Documentation and writes nothing.
describe('mc programs state ready refuses an order with a Documentation part', () => {
  const DRAFT = { ...STATED, version: 2, state: 'draft' };
  const desk = (a) => ({ ...a.env, MC_ROLE: 'martin' });
  const order = (...names) => `# prog\n\nRepositories: memoro-cli.\n\n## Decided\n\n### Added by the desk\n\nNone.\n\n## Parts\n\n${names.map((name, at) => `### Part ${at + 1} — ${name}\n\nCloses: ${at}.\n`).join('\n')}\n## Order\n\nIn turn.\n`;

  for (const last of ['Documentation', 'Documentation: the deploy pages']) {
    it(`refuses "### Part 4 — ${last}" with the line, exit 1, and the record still reads draft`, async () => {
      // Fault protected: the cut makes this part a goal and adds a documentation goal beside it, one of which has nothing to do.
      const a = area(DRAFT);
      try {
        writeFileSync(join(a.home, 'prog', 'README.md'), order('A', 'B', 'C', last));
        const before = snapshot(a.root);
        const result = await call(['state', 'prog', 'ready', '--no-acts'], desk(a));
        assert.deepEqual([result.code, result.out, result.err], [1, '', 'mc: prog: Part 4 is named Documentation — the cut adds the documentation goal itself; name its pages under Order and remove the part\n']);
        assert.equal(recordOf(a.home).state, 'draft');
        assert.deepEqual(snapshot(a.root), before, 'the refusal writes nothing');
      } finally { a.done(); }
    });
  }

  it('refuses a heading under ## Parts the cut cannot read, names it, and writes nothing', async () => {
    // Fault protected: "### 1. The new notice" set ready cuts no goal, and the order waits with nothing to say why.
    const a = area(DRAFT);
    try {
      writeFileSync(join(a.home, 'prog', 'README.md'), '# prog\n\n## Parts\n\n### 1. The new notice\n\nCloses: a.\n\n```\n### not a heading\n```\n\n## Order\n\nIn turn.\n');
      const before = snapshot(a.root);
      const result = await call(['state', 'prog', 'ready', '--no-acts'], desk(a));
      assert.deepEqual([result.code, result.out, result.err], [1, '', 'mc: prog: "### 1. The new notice" under ## Parts is not "### Part <n> — <name>" — the cut makes no goal for it; write the heading in that form\n']);
      assert.deepEqual(snapshot(a.root), before, 'the refusal writes nothing');
    } finally { a.done(); }
  });

  it('sets ready a part named Documentation search (a product feature) and an order with no such part', async () => {
    for (const names of [['A', 'B', 'C', 'Documentation search'], ['A', 'B']]) {
      const a = area(DRAFT);
      try {
        writeFileSync(join(a.home, 'prog', 'README.md'), order(...names));
        const result = await call(['state', 'prog', 'ready', '--no-acts'], desk(a));
        assert.deepEqual([result.code, result.err], [0, ''], names.join(', '));
        assert.equal(recordOf(a.home).state, 'ready');
      } finally { a.done(); }
    }
  });
});

// Martin, 2026-12-26: what the desk adds to an order is his to answer before it is built.
describe('mc programs state ready refuses an addition of the desk that Martin has not answered', () => {
  const DRAFT = { ...STATED, version: 2, state: 'draft' };
  const desk = (a) => ({ ...a.env, MC_ROLE: 'martin' });
  const order = (list) => `# prog\n\nRepositories: memoro-cli.\n\n${list}## Parts\n\n### Part 1 — A\n\nCloses: 1.\n\n## Order\n\nIn turn.\n`;
  const listed = (...lines) => order(`## Decided\n\n### By Martin\n\n- 2026-12-26: “A.”\n\n### Added by the desk\n\n${lines.join('\n')}\n\n`);

  it('names each line without an answer and leaves the record draft; every form of answer, None and a wrapped line pass', async () => {
    // Fault protected: a behaviour the desk made up is built and reviewed as decided, because nobody asked him.
    const a = area(DRAFT);
    try {
      const readme = join(a.home, 'prog', 'README.md');
      writeFileSync(readme, listed('- Part 1: a sheet opens. Today: nothing. Why: x. Martin 2026-12-26: agreed', '- Part 1: Write is hidden in a call. Today: it is shown.', '  Why: one place to write.'));
      const refused = await call(['state', 'prog', 'ready', '--no-acts'], desk(a));
      assert.equal(refused.code, 1);
      assert.match(refused.err, /^mc: prog is not ready — Added by the desk: "Part 1: Write is hidden in a call\. Today: it is shown\. Why: one place to write\." has no answer; [^\n]+\n$/u, 'the one line, and only it');
      assert.equal(recordOf(a.home).state, 'draft');
      for (const lines of [['None.'], ['1. Part 1: a. Martin 2026-12-26: agreed.', '', '2. Part 1: b. Martin, 2026-12-26: struck'], ['- Part 1: a. Martin 2026-12-26: agreed', '- Part 1: b.', '  Martin 2026-12-26: struck', '- Part 1: c. Martin 2026-12-26: left to the desk']]) {
        writeFileSync(readme, listed(...lines));
        const ready = await call(['state', 'prog', 'ready', '--no-acts'], desk(a));
        assert.deepEqual([ready.code, ready.err], [0, ''], lines[0]);
        assert.equal((await call(['state', 'prog', 'draft'], desk(a))).code, 0);
      }
    } finally { a.done(); }
  });

  it('refuses a numbered line, a paragraph and an answer that is no answer', async () => {
    // Fault protected: an addition written another way than a dash, or answered with something else, passes unread.
    const a = area(DRAFT);
    try {
      for (const line of ['1. Part 1: hide Write. Answer pending.', 'Part 1 hides Write during a call.', '- Part 1: hide Write. Martin 2026-12-26: agreed to discuss it tomorrow.', '  - Part 1: hide Write.\n  - Part 1: move it. Martin 2026-12-26: agreed']) {
        writeFileSync(join(a.home, 'prog', 'README.md'), listed(line));
        assert.equal((await call(['state', 'prog', 'ready', '--no-acts'], desk(a))).code, 1, line);
      }
    } finally { a.done(); }
  });

  it('refuses a draft without the list; an order that is ready already is only told', async () => {
    const a = area(DRAFT);
    try {
      writeFileSync(join(a.home, 'prog', 'README.md'), order(''));
      const ready = await call(['state', 'prog', 'ready', '--no-acts'], desk(a));
      assert.equal(ready.code, 1);
      assert.match(ready.err, /^mc: prog is not ready — it has no list "### Added by the desk"/u);
      const record = join(a.home, 'prog', 'PROGRAMME.json');
      writeFileSync(join(a.home, 'prog', 'README.md'), listed('None.'));
      assert.equal((await call(['state', 'prog', 'ready', '--no-acts'], desk(a))).code, 0);
      assert.equal(JSON.parse(readFileSync(record, 'utf8')).state, 'ready');
      writeFileSync(join(a.home, 'prog', 'README.md'), order(''));
      const again = await call(['state', 'prog', 'ready', '--no-acts'], desk(a));
      assert.equal(again.code, 0);
      assert.match(again.err, /^mc: warning: prog has no list "### Added by the desk"/u);
    } finally { a.done(); }
  });
});
