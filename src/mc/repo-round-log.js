/**
 * One line per gate round — every round, not only the ones that merged (A7).
 *
 * An independent review measured "92 machine-run rounds, 0 with a red delta"
 * and then tore its own number down: the merge log is written *after* a
 * successful merge, so a round that stopped on red writes nothing, and
 * "0 of 92" can never contain the cases that would disprove it. A meter
 * that only sees the case that passes is the same shape as a falsely green
 * proof. So every round appends one JSON line here — merged, stopped,
 * refused the lease, cut short — with where it stopped and what it had cost
 * by then, and the question "has the gate ever caught anything?" is
 * answered by counting rather than by reading prose.
 *
 * Append-only JSONL under mc's own home: never inside a repository, never
 * in the merge log (which is a human document with a different owner), and
 * a line that cannot be written never fails the round it describes.
 */
import { fileLines } from './file-lines.js';
import { appendFileSync, closeSync, mkdirSync, openSync, readFileSync, readSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';

import { log, runId } from './logger.js';
import { mcHome } from './paths.js';

export const ROUND_LOG_SCHEMA = 'mc-gate-round';
export const ROUND_LOG_VERSION = 1;

export function roundLogPath(root = mcHome()) {
  return join(root, 'gate-rounds.jsonl');
}

/**
 * A round, at its beginning.
 *
 * The line above says every round writes one line, "merged, stopped, refused
 * the lease, cut short" — and that was true of every round that *reached its
 * own end*. On 2026-08-30 two merge rounds were killed from outside, the
 * first after #11082 had already landed. Neither wrote anything. The file
 * built to answer "has the gate ever caught anything?" was silent about the
 * two rounds of that day that went wrong, and the meter that only sees the
 * case that finishes is the same shape as the meter that only sees the case
 * that passes.
 *
 * So a round announces itself before it does any work, and the pair is the
 * record: a start with no end is a round that died, and `pid` is how a later
 * reader proves it rather than guessing from a clock. SIGKILL runs nothing —
 * there is no line the dying process could have written — so this is the only
 * shape that can catch it.
 */
export function recordRoundStart({ repo, mode = 'merge', prs = [], holder = null }, { root = mcHome(), now = new Date() } = {}) {
  return append({
    schema: ROUND_LOG_SCHEMA,
    version: ROUND_LOG_VERSION,
    phase: 'start',
    at: now.toISOString(),
    repo: basename(String(repo || '')),
    mode,
    prs: (prs || []).map(Number).filter(Number.isFinite),
    holder,
    pid: process.pid,
    run: runId(),
  }, root);
}

/**
 * Record what one round was and where it ended. `report` is a merge round's
 * or a bare gate's report; `mode` says which was asked for, because a
 * `--check` that stopped at red and a merge that did are different facts.
 */
export function recordRound(report, { mode = 'merge', root = mcHome(), now = new Date() } = {}) {
  if (!report) return null;
  const gate = report.gate || report;
  const line = {
    schema: ROUND_LOG_SCHEMA,
    version: ROUND_LOG_VERSION,
    // Named on both halves so a reader never has to infer which it is holding.
    // Lines written before 2026-08-30 carry no `phase` and are ends: that is
    // what they were, and back-filling a field into a file nobody can rewrite
    // is how a log starts lying about its own history.
    phase: 'end',
    at: report.started_at || now.toISOString(),
    repo: basename(String(report.repo || '')),
    mode,
    pid: process.pid,
    run: runId(),
    prs: report.batch?.prs || [Number(report.pr?.number)].filter(Number.isFinite),
    holder: report.holder || null,
    ok: Boolean(report.ok),
    merged: report.batch
      ? (report.batch.merges || []).filter((item) => item.merged).map((item) => item.number)
      : report.merged ? [Number(report.pr?.number)] : [],
    // Where it stopped, or null for a round that reached its end. The words
    // are the round's own (`lease`, `busy`, `merge`, `red`,
    // `pr-tests`, `ratchet`, `extra-gate`, `drift`, …) so counting them is
    // counting the mechanism's own vocabulary, not a translation of it. Lines
    // from before 2026-08-30 say `suite-lease` where `busy` is written now;
    // they are what those rounds were, and nothing rewrites them.
    stopped_at: report.stopped_at || null,
    // Whether the landed tree was byte-identical to the measured candidate
    // (null when nothing landed): the difference between a green that
    // transfers by identity and one that describes a tree main never became.
    tree_identical: report.tree_identical ?? null,
    reason: report.reason ? String(report.reason).slice(0, 300) : null,
    duration_ms: report.duration_ms ?? null,
    timings: gate?.timings && Object.keys(gate.timings).length ? gate.timings : null,
    // The lanes the round's tests ran at, and the load they were answered at
    // (`testLanes`): a suite at two lanes and one at four are told apart by it.
    lanes: gate?.lanes ?? null,
    load: gate?.load ?? null,
    // What the one measured tree had red, by NAME and not only by count. A
    // count is not something anybody can act on: the two names that flapped
    // 55 → 57 → 55 could not be pointed at afterwards, because the report
    // carried the names and the line carried a number. Capped, and said when
    // capped — a cap that says nothing reads as "that was all of them".
    //
    // `standing_red`, `broke`, `broke_names`, `fixed_names` and
    // `baseline_unstable` were the differential form's fields and are gone
    // from new lines; the lines already written keep them, and nothing
    // rewrites them.
    red: gate?.candidate?.red?.length ?? null,
    red_names: capped(gate?.candidate?.red),
    // The test files the round's selection named, uncapped — this is what a
    // later red on main is checked against (`selector-miss.js`), and a capped
    // list would call a selected test unselected. Null for a whole-suite
    // round, which selected nothing because it ran everything.
    selected: Array.isArray(gate?.selection?.selected) ? gate.selection.selected : null,
    // What was red in the round and green once more alone, in the files and
    // command gates declared `retry_once` (ruling 44 § 5) — counted here, so a
    // file that flips often is found and proposed rather than retried forever.
    flipped: gate?.flipped || null,
    unmeasured: gate?.unmeasured || null,
    alone: gate?.alone || null,
    // The green `mc gate` the round took instead of measuring, and how
    // (`exact`, or `delta` with what it ran again — ruling 47), so the hit
    // rate is counted from the log rather than guessed. Null when it measured.
    reused: gate?.reused || null,
    reuse: gate?.reuse || null,
    // What a load stop measured: the files red only under load, how they ran
    // alone on the candidate, and the files killed or wholly cancelled — so a
    // file that is red under load again and again is found from the log.
    under_load_files: report.under_load_files || gate?.under_load_files || null,
    // Red in the round, green alone on both commits, and counted green (`GREEN_ALONE_MAX`).
    green_alone: report.green_alone || gate?.green_alone || null,
    head_alone: report.head_alone || gate?.head_alone || null,
    killed_files: (report.killed_files || gate?.killed_files)?.length ? (report.killed_files || gate.killed_files) : null,
    cancelled_files: (report.cancelled_files || gate?.cancelled_files)?.length ? (report.cancelled_files || gate.cancelled_files) : null,
    // A red round's files and where the merger kept its failures
    // (`runner/merge-red/`, ruling 44). A batch that fell back is one line for
    // all its pull requests: the files of every own round, and each one's
    // path.
    ...redOf(report, gate),
  };
  log('gate.round', {
    repo: line.repo, mode, ok: line.ok, stopped_at: line.stopped_at,
    prs: line.prs, merged: line.merged, duration_ms: line.duration_ms,
  });
  return append(line, root);
}

/** `red_files` and `red_detail` for a round's line: null each when it kept none. */
function redOf(report, gate) {
  const rounds = report.batch?.rounds || [];
  if (rounds.length) {
    const files = [...new Set(rounds.flatMap((round) => round?.red_files || []))];
    const details = rounds.map((round) => round?.red_detail).filter(Boolean);
    return { red_files: files.length ? files : null, red_detail: details.length ? details : null };
  }
  const files = report.red_files?.length ? report.red_files : gate?.candidate?.red_files;
  return { red_files: files?.length ? files : null, red_detail: report.red_detail || null };
}

/** One line, or null. A line that describes a round must never fail it. */
function append(line, root) {
  try {
    mkdirSync(root, { recursive: true, mode: 0o700 });
    appendFileSync(roundLogPath(root), `${JSON.stringify(line)}\n`, { mode: 0o600 });
    return line;
  } catch {
    return null;
  }
}

/**
 * Rounds that started and never ended, oldest first.
 *
 * The join the incident needed: a `start` line whose `run` no `end` line
 * carries. `pid` is what turns "no end yet" into "died" — a round still
 * running has a live pid, and one that was killed does not. Asking the
 * operating system is deliberate: a clock cannot tell a dead round from a
 * slow one, and a gate round is *supposed* to take half an hour.
 */
export function unfinishedRounds(rounds, { alive = (pid) => isAlive(pid) } = {}) {
  const ended = new Set(rounds.filter((r) => r.phase === 'end' || !r.phase).map((r) => r.run).filter(Boolean));
  return rounds
    .filter((r) => r.phase === 'start' && !ended.has(r.run))
    .map((r) => ({ ...r, verdict: r.pid && alive(r.pid) ? 'running' : 'died' }));
}

function isAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (error) { return error?.code === 'EPERM'; }
}

/** How long a round that was settled as interrupted stays on the page. */
export const INTERRUPTED_SHOWN_MS = 24 * 60 * 60 * 1000;

/**
 * Settle the rounds that died: a start whose process is gone and which no end
 * line closes gets one, `stopped_at: 'interrupted'`, written under the start's
 * own `run` so the pair joins as any other. Without it the round stays a start
 * with no end for ever — the shape a deploy over SSH left on 2026-11-14 when
 * the connection took the process with it — and every reader has to rediscover
 * the death. Returns the rounds settled now and the ones settled before, newest
 * first, for the page to show. A round whose process lives is left alone.
 */
export function settleInterruptedRounds({
  root = mcHome(), alive = isAlive, now = new Date(), shownMs = INTERRUPTED_SHOWN_MS,
} = {}) {
  const { rounds } = readRounds({ root, lists: false });
  for (const start of unfinishedRounds(rounds, { alive }).filter((round) => round.verdict === 'died')) {
    const ended = append({
      schema: ROUND_LOG_SCHEMA,
      version: ROUND_LOG_VERSION,
      phase: 'end',
      at: start.at,
      ended_at: now.toISOString(),
      repo: start.repo,
      mode: start.mode,
      pid: start.pid,
      run: start.run,
      prs: start.prs || [],
      holder: start.holder || null,
      ok: false,
      merged: [],
      stopped_at: 'interrupted',
      reason: `process ${start.pid ?? 'unknown'} ended without an end record`,
    }, root);
    if (ended) rounds.push({ lanes: null, load: null, ...ended });
  }
  const since = now.getTime() - shownMs;
  return rounds
    .filter((round) => round.phase === 'end' && round.stopped_at === 'interrupted' && Date.parse(round.ended_at || round.at) >= since)
    .map((round) => ({
      repo: round.repo, mode: round.mode, pid: round.pid, prs: round.prs || [],
      started: round.at, ended: round.ended_at || round.at, reason: round.reason || null,
    }))
    .reverse();
}

/** At most this many names in one field; past it, the count of the rest. */
const NAME_CAP = 40;

function capped(names) {
  if (!Array.isArray(names) || names.length === 0) return null;
  if (names.length <= NAME_CAP) return names;
  return [...names.slice(0, NAME_CAP), `… and ${names.length - NAME_CAP} more, not named here`];
}

const ROUND_CACHE_LIMIT = 64;
const VERIFY_TAIL_BYTES = 64;
const roundCache = new Map();

/** What makes up nearly all of the log: the files a round selected and reused. A reader that never looks leaves them on disk. */
const FILE_LISTS = ['selected', 'reused', 'reuse'];

function parseRoundLines(lines, rounds, skipped, lists) {
  for (const line of lines) {
    if (!line.trim()) continue;
    try {
      const value = JSON.parse(line);
      // A line from before 2026-10-24 names neither lanes nor load: it reads null.
      if (value?.schema === ROUND_LOG_SCHEMA) {
        if (!lists) for (const name of FILE_LISTS) delete value[name];
        rounds.push({ lanes: null, load: null, ...value });
      }
      else skipped += 1;
    } catch { skipped += 1; }
  }
  return skipped;
}

function readRange(file, start, length) {
  const fd = openSync(file, 'r');
  try {
    const buf = Buffer.allocUnsafe(length);
    let offset = 0;
    while (offset < length) {
      const n = readSync(fd, buf, offset, length - offset, start + offset);
      if (n <= 0) return buf.subarray(0, offset);
      offset += n;
    }
    return buf;
  } finally {
    closeSync(fd);
  }
}

/**
 * Every recorded round, oldest first; lines that will not parse are skipped, counted.
 * Cached incrementally per path so repeated draws read only bytes appended since the
 * last read (verified against the previous tail bytes to catch same-inode rewrites).
 */
export function readRounds({ root = mcHome(), lists = true } = {}) {
  const file = roundLogPath(root);
  const key = lists ? file : `${file}\0without-lists`;
  let st;
  try { st = statSync(file, { bigint: true }); } catch { roundCache.delete(key); return { rounds: [], skipped: 0 }; }

  const cached = roundCache.get(key);
  if (cached && cached.ino === st.ino) {
    if (st.size === cached.size && st.mtimeNs === cached.mtimeNs && st.ctimeNs === cached.ctimeNs) {
      return { rounds: [...cached.rounds], skipped: cached.skipped };
    }
    if (st.size > cached.size && cached.size > 0n && cached.endsWithNewline) {
      const prevSize = Number(cached.size);
      const nextSize = Number(st.size);
      const checkLen = cached.endBytes.length;
      try {
        const chunk = readRange(file, prevSize - checkLen, checkLen + (nextSize - prevSize));
        if (chunk.length >= checkLen && chunk.subarray(0, checkLen).equals(cached.endBytes)) {
          const added = chunk.subarray(checkLen);
          cached.skipped = parseRoundLines(added.toString('utf8').split('\n'), cached.rounds, cached.skipped, lists);
          cached.size = BigInt(prevSize + added.length);
          cached.mtimeNs = st.mtimeNs;
          cached.ctimeNs = st.ctimeNs;
          cached.endsWithNewline = added.length > 0 ? added[added.length - 1] === 0x0a : cached.endsWithNewline;
          cached.endBytes = Buffer.from(chunk.subarray(Math.max(0, chunk.length - VERIFY_TAIL_BYTES)));
          return { rounds: [...cached.rounds], skipped: cached.skipped };
        }
      } catch { /* fall through to a full read */ }
    }
  }

  // Only what was there at the `stat` above is counted as read; what is appended meanwhile is read next time.
  const size = Number(st.size);
  const rounds = [];
  let skipped = 0;
  let endBytes;
  try {
    endBytes = Buffer.from(readRange(file, Math.max(0, size - VERIFY_TAIL_BYTES), Math.min(size, VERIFY_TAIL_BYTES)));
    skipped = parseRoundLines(fileLines(file, { bytes: size }), rounds, 0, lists);
  } catch { roundCache.delete(key); return { rounds: [], skipped: 0 }; }
  if (roundCache.size >= ROUND_CACHE_LIMIT) roundCache.clear();
  roundCache.set(key, {
    ino: st.ino,
    size: st.size,
    mtimeNs: st.mtimeNs,
    ctimeNs: st.ctimeNs,
    endsWithNewline: endBytes.length > 0 && endBytes[endBytes.length - 1] === 0x0a,
    endBytes,
    rounds,
    skipped,
  });
  return { rounds: [...rounds], skipped };
}

/**
 * The count the review could not make: rounds by outcome, per repo and in
 * all. `stopped_at: null` is "reached its end"; everything else is the
 * gate's own word for where it stopped.
 */
export function countRounds(rounds) {
  const total = { rounds: rounds.length, merged_prs: 0, by_stop: {} };
  for (const round of rounds) {
    total.merged_prs += (round.merged || []).length;
    const key = round.stopped_at || (round.ok ? 'completed' : 'unknown');
    total.by_stop[key] = (total.by_stop[key] || 0) + 1;
  }
  return total;
}
