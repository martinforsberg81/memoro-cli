/** Claude's processes, its job state and time are stand-ins; the transcript is a real file and every decision is the real one. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { buildRecord, parseTranscript, readSwaps, restingState, setSwapEnabled, swapWhenIdle } from '../../src/mc/context-swap.js';
import { holdClaudeBackground } from '../../src/mc/claude-background.js';

const START = Date.parse('2027-01-02T10:00:00Z');
const at = seconds => new Date(START + seconds * 1000).toISOString();
let n = 0;
const user = (content, seconds, extra = {}) => ({ type: 'user', uuid: `u${n += 1}`, sessionId: 's-1', timestamp: at(seconds), message: { role: 'user', content }, ...extra });
const assistant = (content, seconds, stop = 'end_turn', tokens = 200_000) => ({ type: 'assistant', uuid: `a${n += 1}`, sessionId: 's-1', timestamp: at(seconds),
  message: { id: `m${n}`, role: 'assistant', stop_reason: stop, content, usage: { input_tokens: 2, cache_read_input_tokens: tokens } } });
const text = value => [{ type: 'text', text: value }];
const queued = (prompt, seconds) => ({ type: 'attachment', uuid: `q${n += 1}`, timestamp: at(seconds), attachment: { type: 'queued_command', prompt } });
const DIALOGUE = [
  user("Martin's desk, opened 2027-01-02. Waiting: 9.", 0), assistant(text('Skrivbordet är redo.'), 1),
  user('Ändra rubriken till "Hej då".', 10),
  assistant([{ type: 'tool_use', name: 'Edit', input: { file_path: '/w/title.js' } }], 11, 'tool_use'),
  user([{ type: 'tool_result', content: 'FILE DUMP' }], 12),
  queued('Och gör den blå.', 13),
  assistant(text('Rubriken är ändrad och blå.'), 20),
];

function world(t, { entries = DIALOGUE, job = {}, processes = '', onStop = () => {}, respawns = [702] } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'context-swap-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = { HOME: root, MC_WORK_ROOT: join(root, 'mc'), MC_HOME: join(root, 'home') };
  const transcript = join(root, 's-1.jsonl');
  const write = rows => appendFileSync(transcript, rows.map(row => `${JSON.stringify(row)}\n`).join(''));
  write(entries);
  utimesSync(transcript, START / 1000 + 20, START / 1000 + 20);
  const jobDir = join(root, '.claude', 'jobs', 'bg-1');
  mkdirSync(join(jobDir, 'tmp'), { recursive: true });
  writeFileSync(join(jobDir, 'state.json'), JSON.stringify({ tempo: 'blocked', sessionId: 's-1', inFlight: { tasks: 0, queued: 0 }, linkScanPath: transcript, ...job }));
  const calls = [];
  const registered = [];
  let pid = 701;
  const before = readFileSync(transcript, 'utf8');
  const run = (bin, args) => {
    if (bin === 'ps') return { status: 0, stdout: processes };
    calls.push(args[0]);
    if (args[0] === 'stop') onStop(write);
    else pid = respawns.shift();
    return { status: 0 };
  };
  const swap = (seconds, extra = {}) => swapWhenIdle({ id: 'bg-1', sessionId: 's-1', name: 'mc martin', pid: 701 }, {
    env, run, now: () => START + seconds * 1000, sleep: async () => {}, register: row => registered.push(row.pid),
    relist: () => (pid ? [{ id: 'bg-1', pid }] : []), ...extra });
  return { env, before, calls, registered, swap, read: () => readFileSync(transcript, 'utf8') };
}

test('the record holds every word of the dialogue, a log of the work and the notes, and no tool output', () => {
  const record = buildRecord(DIALOGUE, { transcript: '/t.jsonl', notesPath: '/n.md', notes: 'Branch desk/x.' });
  const places = ['Branch desk/x.', 'Skrivbordet är redo.', 'Ändra rubriken till "Hej då".', '- Edit: /w/title.js', 'Och gör den blå.', 'Rubriken är ändrad och blå.'].map(part => record.indexOf(part));
  assert.ok(places.every((place, index) => place > (places[index - 1] ?? -1)), places.join(' '));
  assert.doesNotMatch(record, /FILE DUMP|Waiting: 9/u);
});

test('an idle session goes on from the record in a new process, and its transcript is only added to', async t => {
  const w = world(t);
  const answer = await w.swap(400);
  assert.deepEqual([answer.swapped, answer.session.pid, w.calls, w.registered], [true, 702, ['stop', 'respawn'], [702]]);
  assert.ok(w.read().startsWith(w.before));
  const [boundary, summary] = parseTranscript(w.read().slice(w.before.length));
  assert.deepEqual([boundary.subtype, boundary.logicalParentUuid, summary.parentUuid, summary.isCompactSummary], ['compact_boundary', DIALOGUE.at(-1).uuid, boundary.uuid, true]);
  assert.match(summary.message.content, /Rubriken är ändrad och blå\./u);
  assert.equal(readSwaps(w.env)[0].bytes_before, Buffer.byteLength(w.before));
  // The next record is built from the whole dialogue again, not from the last record.
  const again = buildRecord([...parseTranscript(w.read()), user('Tack!', 900), assistant(text('Varsågod.'), 901)], { transcript: '/t', notesPath: '/n' });
  assert.equal(again.split('Och gör den blå.').length, 2);
  assert.match(again, /Tack!/u);
});

for (const [name, setup, seconds = 400] of [
  ['before five minutes have passed', {}, 200],
  ['while it works', { job: { tempo: 'active' } }],
  ['while it has work in the background', { job: { inFlight: { tasks: 1, queued: 0 } } }],
  ['while it has a child process', { processes: '900 701 /bin/bash -c x\n' }],
  ['while a terminal is attached', { processes: '900 1 claude attach s-1\n' }],
  ['while a tool call waits for an answer', { entries: [...DIALOGUE, user('Kör testet.', 21), assistant([{ type: 'tool_use', name: 'Bash', input: {} }], 22, 'tool_use')] }],
  ['while its context is small', { entries: [user('Hej', 0), assistant(text('Hej.'), 1, 'end_turn', 30_000)] }],
  ['when the job state is not as expected', { job: { inFlight: undefined } }],
]) test(`a session is left alone ${name}`, async t => {
  const w = world(t, setup);
  assert.equal((await w.swap(seconds)).swapped, false);
  assert.deepEqual([w.calls, w.read()], [[], w.before]);
});

test('switched off, or with the desk being opened, no session is stopped', async t => {
  const w = world(t);
  assert.equal((await w.swap(400, { exclusive: async () => null })).swapped, false);
  setSwapEnabled(false, w.env);
  assert.equal((await w.swap(400)).swapped, false);
  assert.deepEqual(w.calls, []);
});

test('a message that arrives with the stop keeps the session as it was', async t => {
  const late = user('Vänta!', 399);
  const w = world(t, { onStop: write => write([late]) });
  const answer = await w.swap(400);
  assert.deepEqual([answer.swapped, answer.session.pid], [false, 702]);
  assert.equal(w.read(), `${w.before}${JSON.stringify(late)}\n`);
});

test('a session that does not start from the record gets its old transcript back', async t => {
  const w = world(t, { respawns: [null, 703] });
  const answer = await w.swap(400);
  assert.deepEqual([answer.swapped, answer.session.pid, w.read()], [false, 703, w.before]);
  assert.equal(restingState(parseTranscript(w.read())).context, 200_002);
});

test('the holder follows a desk session into its new process and looks at no other role', async () => {
  for (const verb of ['martin', 'manager']) {
    const io = { writeFileSync() {}, unlinkSync() {}, rmSync() {} };
    const row = { id: 'bg-1', name: 'x', pid: 701, cwd: '/w', sessionId: 's-1' };
    let listed = 0, seconds = 0;
    const dead = new Set();
    const registered = [];
    const result = await holdClaudeBackground({ directory: '/d', name: 'x', cwd: '/w', args: [], settings: { env: {} }, billing: { billing: 'plan' }, record: { verb } }, {
      env: { HOME: '/h', MC_WORK_ROOT: '/h/mc' }, io, resolveTool: () => ({ ok: true, spec: { bin: 'claude' } }), run: () => ({ status: 0 }),
      agents: () => (listed++ ? [row] : []), register: entry => { registered.push(entry.pid); }, alive: pid => !dead.has(pid),
      sleep: async () => { seconds += 1; if (seconds === 40) { dead.add(701); dead.add(702); } },
      swap: async (session, { register }) => {
        if (session.pid !== 701) return { swapped: false };
        dead.add(701);
        register({ ...row, pid: 702 });
        return { swapped: true, session: { ...row, pid: 702 } };
      },
    });
    assert.deepEqual([registered, result.session.pid, seconds], verb === 'martin' ? [[701, 702], 702, 40] : [[701], 701, 40]);
  }
});
