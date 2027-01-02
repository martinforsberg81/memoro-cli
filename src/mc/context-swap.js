/**
 * Replaces the context of an idle desk session with a record mc builds itself.
 *
 * The prompt cache of a desk session lives five minutes. A message after a longer
 * pause writes the whole context to the cache again, though most of it is files and
 * command output. So when the session has been idle past that, its holder stops the
 * provider, appends a compaction boundary and the record to the transcript, and starts
 * the same conversation again. No model is called. The transcript is only appended to:
 * the file cut at its old length is the session as it was.
 *
 * The transcript format and the job state are Claude Code's own and undocumented.
 * Whatever does not read as expected here means no swap, never a guess.
 */
import * as fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { writeJsonAtomic } from './atomic-write.js';
import { runnerDir } from './paths.js';

export const IDLE_MS = 5 * 60_000;
/** Below this a rewrite is cheap and the work that would be read again is not. */
export const MIN_CONTEXT_TOKENS = 80_000;
const MAX_RECORD_SHARE = 0.4;
const MAX_ACTIONS = 150;
const MAX_NOTES_CHARS = 20_000;
/** Measured on the desk's Swedish and English text (2027-01-01). */
const CHARS_PER_TOKEN = 2.6;

const settingsPath = env => join(runnerDir(env), 'context-swap.json');
const ledgerFile = env => join(runnerDir(env), 'log', 'context-swaps.jsonl');

/** On unless it was switched off. A setting that cannot be read is off: the ordinary session is the safe way. */
export function swapEnabled(env = process.env, io = fs) {
  try { return JSON.parse(io.readFileSync(settingsPath(env), 'utf8')).enabled === true; }
  catch (error) { return error.code === 'ENOENT'; }
}
export function setSwapEnabled(enabled, env = process.env) { writeJsonAtomic(settingsPath(env), { enabled }); }

export function readSwaps(env = process.env, io = fs) {
  let text;
  try { text = io.readFileSync(ledgerFile(env), 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  return text.split('\n').filter(Boolean).flatMap(line => { try { return [JSON.parse(line)]; } catch { return []; } });
}
function recordSwap(row, env, io) {
  io.mkdirSync(join(runnerDir(env), 'log'), { recursive: true });
  io.appendFileSync(ledgerFile(env), `${JSON.stringify(row)}\n`);
}

/** Every line must parse: a half-written transcript is not one to append to. */
export const parseTranscript = text => text.split('\n').filter(Boolean).map(line => JSON.parse(line));

const contextOf = usage => (usage?.input_tokens || 0) + (usage?.cache_read_input_tokens || 0) + (usage?.cache_creation_input_tokens || 0);
const textOf = content => (typeof content === 'string' ? content
  : (content || []).map(part => (part.type === 'text' ? part.text : part.type === 'image' ? '[image; it is in the transcript]' : '')).filter(Boolean).join('\n'))
  .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gu, '').trim();
const oneLine = (value, max = 160) => { const line = String(value ?? '').replace(/\s+/gu, ' ').trim(); return line.length > max ? `${line.slice(0, max)}…` : line; };

/** The size of the live context, and when the session last finished a turn; null when it has not, or is mid-turn. */
export function restingState(entries) {
  let context = 0;
  let finished = null;
  for (const entry of entries) {
    if (entry.isSidechain) continue;
    if (entry.subtype === 'compact_boundary') { context = 0; finished = null; continue; }
    if (entry.type === 'assistant') {
      const used = contextOf(entry.message?.usage);
      if (!used) continue;
      context = used;
      finished = entry.message.stop_reason === 'end_turn' ? Date.parse(entry.timestamp) : null;
    } else if ((entry.type === 'user' && !entry.isMeta) || entry.attachment?.type === 'queued_command') finished = null;
  }
  return { context, finished };
}

/** Why the session is not idle as a whole, or null. Its background work would end with a restart. */
export function busyReason({ job, processes, pid }) {
  if (!job || typeof job.tempo !== 'string' || !job.inFlight) return 'the job state could not be read';
  if (job.tempo === 'active') return 'it is working';
  if (job.inFlight.tasks || job.inFlight.queued || job.inFlight.drainableMonitors) return 'it has work in the background';
  if (processes === null) return 'its processes could not be read';
  if (processes.some(row => row.ppid === pid)) return 'it has a running child process';
  if (processes.some(row => /\bclaude\b.*\battach\b/u.test(row.args) && row.args.includes(job.daemonShort || job.sessionId))) return 'a terminal is attached';
  return null;
}

function action(part) {
  const input = part.input || {};
  if (part.name === 'Bash') return `Bash: ${oneLine(input.description || input.command)}${input.description ? ` — \`${oneLine(input.command)}\`` : ''}`;
  if (part.name === 'Edit' || part.name === 'Write') return `${part.name}: ${input.file_path}`;
  if (part.name === 'Agent') return `Agent: ${oneLine(input.description)}`;
  return `${part.name}: ${oneLine(input.file_path || input.query || input.url || [input.pattern, input.path].filter(Boolean).join(' in '))}`;
}

/**
 * The dialogue in order: each message from Martin whole, what the session did after it, and the last
 * text it ended with, which is what he read. A message he sent mid-turn starts a part of its own.
 */
export function dialogue(entries) {
  const parts = [];
  const open = (kind, text, at) => parts.push({ kind, text, at, actions: [], answer: '' });
  for (const entry of entries) {
    if (entry.isSidechain || entry.isCompactSummary) continue;
    if (entry.type === 'assistant') {
      const part = parts.at(-1);
      if (!part || !contextOf(entry.message?.usage)) continue;
      for (const block of entry.message.content || []) {
        if (block.type === 'text' && block.text.trim()) part.answer = block.text.trim();
        if (block.type === 'tool_use') part.actions.push(action(block));
      }
      continue;
    }
    const queued = entry.attachment?.type === 'queued_command';
    if (!queued && (entry.type !== 'user' || entry.isMeta)) continue;
    const text = textOf(queued ? entry.attachment.prompt : entry.message?.content);
    if (!text) continue;
    if (text.startsWith('<task-notification')) open('event', oneLine(/<summary>([\s\S]*?)<\/summary>/u.exec(text)?.[1] || text, 300), entry.timestamp);
    else if (!/^(?:<command-|<local-command|\[SYSTEM|\[Request interrupted)/u.test(text)) open('martin', text, entry.timestamp);
  }
  // The first message of a desk session is the opening mc wrote, already stale.
  if (parts[0]?.text.startsWith("Martin's desk, opened")) Object.assign(parts[0], { kind: 'event', text: 'The desk was opened. `mc martin brief` has the current opening.' });
  return parts;
}

export function buildRecord(entries, { transcript, notesPath, notes = '' }) {
  const parts = dialogue(entries);
  const total = parts.reduce((sum, part) => sum + part.actions.length, 0);
  let skip = Math.max(0, total - MAX_ACTIONS);
  const skipped = skip;
  const body = parts.map(part => {
    const dropped = part.actions.slice(0, skip);
    skip -= dropped.length;
    // What was changed is kept from the older part of the log; what was only read is not.
    const kept = [...new Set(dropped.filter(line => /^(?:Edit|Write): /u.test(line))), ...part.actions.slice(dropped.length)];
    return [`### ${part.kind === 'martin' ? 'Martin' : 'Event'}, ${String(part.at || '').slice(0, 16)}Z`, part.text,
      ...(kept.length ? ['[what you did]', ...kept.map(line => `- ${line}`)] : []),
      ...(part.answer ? ['### You', part.answer] : [])].join('\n\n').replace(/\n\n- /gu, '\n- ');
  }).join('\n\n');
  const written = notes.trim();
  return `This is the same session with Martin. It was idle longer than its prompt cache lives, so mc replaced its context with this record. Nothing was decided or changed by that, and Martin need not be told.

The dialogue below is word for word: every message from Martin, and the last text of each of your turns. Of the work between them there is only a log of what was called, without what it answered. Read a file or a state again before you build on it, and only what the next step needs. Everything before this record is in ${transcript}; search it for one thing, never read it whole.${skipped ? ` The log leaves out ${skipped} older calls and keeps the files they changed.` : ''}

Wait for Martin's next message, and go on from where the dialogue ends.

## Your notes (${notesPath})

${written ? (written.length > MAX_NOTES_CHARS ? `${written.slice(-MAX_NOTES_CHARS)}\n\n(the beginning is left out; read the file)` : written) : 'None were written.'}

## The dialogue

${body}
`;
}

/** The two entries Claude Code itself writes at a compaction, with mc's record as the summary. */
export function boundaryEntries(entries, record, { context, now = new Date(), uuid = randomUUID } = {}) {
  const last = entries.findLast(entry => entry.uuid && !entry.isSidechain && ['user', 'assistant', 'system', 'attachment'].includes(entry.type));
  if (!last) throw new Error('the transcript has no entry to continue from');
  const shared = Object.fromEntries(['userType', 'entrypoint', 'cwd', 'sessionId', 'session_id', 'version', 'gitBranch', 'slug', 'sessionKind']
    .filter(key => key in last).map(key => [key, last[key]]));
  const boundary = uuid();
  const timestamp = now.toISOString();
  return [
    { parentUuid: null, logicalParentUuid: last.uuid, isSidechain: false, type: 'system', subtype: 'compact_boundary',
      content: 'Conversation compacted', level: 'info', isMeta: false, timestamp, uuid: boundary,
      compactMetadata: { trigger: 'manual', preTokens: context }, ...shared },
    { parentUuid: boundary, isSidechain: false, type: 'user', message: { role: 'user', content: record },
      isVisibleInTranscriptOnly: true, isCompactSummary: true, uuid: uuid(), timestamp, ...shared },
  ];
}

function listProcesses(run) {
  const result = run('ps', ['-eo', 'pid=,ppid=,args='], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  if (result.error || result.status !== 0) return null;
  return result.stdout.split('\n').flatMap(line => {
    const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/u.exec(line);
    return match ? [{ pid: Number(match[1]), ppid: Number(match[2]), args: match[3] }] : [];
  });
}

/**
 * One look at a session, and the swap when it is due. Answers `{ swapped: false }` and leaves the session
 * alone, or `{ swapped, session }` with the session's new process; `session` is null when it did not start again.
 * `relist` reads the provider's agents. `exclusive(work)` runs the work under the desk's selection lock, or answers null when it is taken.
 */
export async function swapWhenIdle(session, {
  env = process.env, io = fs, run = spawnSync, bin = 'claude', runEnv = env, relist, register = () => {}, exclusive = work => work(),
  now = Date.now, sleep = ms => new Promise(done => { setTimeout(done, ms); }),
  idleMs = IDLE_MS, minContext = MIN_CONTEXT_TOKENS, enabled = swapEnabled, seen = {},
} = {}) {
  const no = reason => ({ swapped: false, reason });
  if (!enabled(env, io)) return no('switched off');
  const jobDir = join(env.CLAUDE_CONFIG_DIR || join(env.HOME || homedir(), '.claude'), 'jobs', session.id);
  const readJob = () => { try { return JSON.parse(io.readFileSync(join(jobDir, 'state.json'), 'utf8')); } catch { return null; } };
  const busy = () => busyReason({ job: readJob(), processes: listProcesses(run), pid: session.pid });
  const transcript = readJob()?.linkScanPath;
  if (!transcript) return no('the transcript is not known');
  let size;
  try {
    const stat = io.statSync(transcript);
    // Looked at and refused for its size: only a new turn can change that.
    if (stat.size === seen.size) return no('unchanged');
    if (now() - stat.mtimeMs < idleMs) return no('recently used');
    size = stat.size;
  } catch { return no('the transcript could not be read'); }
  const why = busy();
  if (why) return no(why);
  let entries;
  try { entries = parseTranscript(io.readFileSync(transcript, 'utf8')); } catch { return no('the transcript could not be read'); }
  const { context, finished } = restingState(entries);
  if (finished === null) return no('its last turn did not end');
  if (now() - finished < idleMs) return no('recently used');
  const notesPath = join(jobDir, 'tmp', 'notes.md');
  let notes = '';
  try { notes = io.readFileSync(notesPath, 'utf8'); } catch { /* none written */ }
  const record = buildRecord(entries, { transcript, notesPath, notes });
  const recordTokens = Math.round(record.length / CHARS_PER_TOKEN);
  if (context < minContext || recordTokens > context * MAX_RECORD_SHARE) { seen.size = size; return no('too little to save'); }

  const result = await exclusive(async () => {
    // The last look before the stop: Martin may have written while the record was built.
    if (io.statSync(transcript).size !== size || busy()) return no('recently used');
    const call = verb => { const done = run(bin, [verb, session.id], { env: runEnv, encoding: 'utf8' }); return !done.error && done.status === 0; };
    if (!call('stop')) return no('it could not be stopped');
    let swapped = false;
    try {
      // The stop itself may append bookkeeping lines. A message that came in with it is left to the untouched session.
      const stopped = parseTranscript(io.readFileSync(transcript, 'utf8'));
      if (restingState(stopped).finished === finished) {
        io.appendFileSync(transcript, boundaryEntries(stopped, record, { context, now: new Date(now()) }).map(entry => `${JSON.stringify(entry)}\n`).join(''));
        swapped = true;
      }
    } catch { /* the session starts again as it was */ }
    const started = async () => {
      if (!call('respawn')) return null;
      for (let attempt = 0; attempt < 100; attempt += 1) {
        let row = null;
        try { row = relist().find(item => item.id === session.id && Number.isInteger(item.pid) && item.pid > 0 && item.pid !== session.pid); } catch { /* read again */ }
        if (row) return row;
        await sleep(100);
      }
      return null;
    };
    let next = await started();
    if (!next && swapped) { io.truncateSync(transcript, size); swapped = false; next = await started(); }
    if (next) register(next);
    recordSwap({ at: new Date(now()).toISOString(), session: session.sessionId, name: session.name, transcript, swapped, running: Boolean(next),
      context, record_tokens: recordTokens, idle_seconds: Math.round((now() - finished) / 1000), bytes_before: size }, env, io);
    return { swapped, session: next };
  });
  return result ?? no('the desk is being opened');
}

/** What the session read and wrote in the first turn after each swap, from its own transcript. */
export function measureSwap(entries, at) {
  const from = entries.findIndex(entry => entry.subtype === 'compact_boundary' && entry.timestamp === at);
  if (from < 0) return null;
  const calls = new Map();
  for (const entry of entries.slice(from + 1)) {
    if (entry.subtype === 'compact_boundary') break;
    if (entry.type !== 'assistant' || entry.isSidechain || !contextOf(entry.message?.usage)) continue;
    calls.set(entry.message.id, contextOf(entry.message.usage));
    if (entry.message.stop_reason === 'end_turn') break;
  }
  const sizes = [...calls.values()];
  return sizes.length ? { first: sizes[0], turn_end: sizes.at(-1), calls: sizes.length } : null;
}
