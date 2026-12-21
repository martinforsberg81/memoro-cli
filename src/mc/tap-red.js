/**
 * What failed in a suite run, named — every level of it.
 *
 * The gate runs one suite and reports what went red in it. The verdict is only
 * as good as the names it is made of, and two ways of getting the names wrong
 * have already been seen in practice:
 *
 * Counting instead of naming. "3 red" is not something anybody can act on, and
 * a count is what a round reported for a week while the names it had were
 * thrown away. So the red set is a set of names, and the verdict names them.
 *
 * Reading only the top level. A file's suites and their tests each get a TAP
 * line, and a failing test makes its suite and its file fail too — so a run
 * with 31 failing top-level entries can carry 55 failing entries in total. A
 * change that swaps which test inside a suite fails leaves the top level
 * identical. So every level is read, and a name is the path to it: the suites
 * it sits under, then its own name.
 *
 * TAP nesting is indentation — four spaces per level — and each entry is
 * announced by a `# Subtest:` line before its result line, at the same indent.
 * That is the whole grammar this needs, which is why it is parsed here rather
 * than by pulling in a TAP library: the format that matters is the one node's
 * own reporter emits, and it is this small.
 */

import { createHash } from 'node:crypto';

const SUBTEST = /^(\s*)# Subtest: (.*)$/u;
const RESULT = /^(\s*)not ok \d+ - (.*)$/u;

/**
 * A directive on a result line — `# SKIP`, `# TODO` — and what it means here.
 *
 * A todo test that fails is a test that announced it was going to. It is not a
 * regression and it must not be able to stop a merge, so it is not red. A
 * skipped one never ran at all. Both are recognised on the result line rather
 * than inferred from a count, because a run's totals report them separately
 * and the gate never sees the totals.
 */
const DIRECTIVE = /\s+#\s+(SKIP|TODO)\b/iu;

/** How deep a TAP line sits: four spaces to the level. */
const INDENT = 4;

/**
 * The failing entries of one suite run, as full names.
 *
 * Order is the order they failed in, which is the order a person reads them.
 * Duplicates are kept out — a name is a name — but nothing else is filtered:
 * deciding which failures are worth caring about is the caller's business, and
 * a list that quietly dropped some would be the place real breakage hid.
 */
export function redNames(tap) {
  const names = [];
  const seen = new Set();
  // The suite path, indexed by level: `path[0]` is the outermost entry the
  // failing one sits under, and the failing entry's own name goes on the end.
  const path = [];

  for (const line of String(tap ?? '').split('\n')) {
    const announced = SUBTEST.exec(line);
    if (announced) {
      const level = Math.floor(announced[1].length / INDENT);
      path.length = level;
      path[level] = announced[2].trim();
      continue;
    }

    const failed = RESULT.exec(line);
    if (!failed) continue;
    if (DIRECTIVE.test(failed[2])) continue;

    const level = Math.floor(failed[1].length / INDENT);
    // The result line repeats the name its `# Subtest:` announced, and that
    // announcement is what put the parents in place. Trust the line's own name
    // over the path entry: a run that was cut off mid-file can leave a stale
    // one behind, and a wrong parent is better than a wrong name.
    const name = [...path.slice(0, level), failed[2].trim()].join(' › ');
    if (seen.has(name)) continue;
    seen.add(name);
    names.push(name);
  }
  return names;
}

/**
 * The run's own totals, when it printed them — every process of it.
 *
 * A suite is not always one process. memoro's runner spawns one `node --test`
 * per resource class (standard, sqlite, heavy), so a single `npm test` emits
 * three summaries, and this function used to keep the last one it saw: on
 * 2026-08-30 a round printed `# tests 2477`, `# tests 9` and `# tests 39`, and
 * reported "39 tests, 0 red names" as the whole suite. Both sides of the gate
 * were wrong the same way, so the red comparison still held — but every number
 * a person read off that round, and every total written into the baseline cache
 * for the next one, was the last batch's alone.
 *
 * So the summaries are summed, and `runs` says how many there were. A
 * single-process suite prints one summary and is unaffected: the sum of one
 * number is that number.
 *
 * This cannot see a summary that was never printed. A runner that stops after a
 * red batch emits two summaries instead of three, and nothing here can tell
 * that from a suite that only ever had two. Reporting honestly what was printed
 * is this function's half of the problem; not truncating is the runner's.
 */
export function tapTotals(tap) {
  const totals = {};
  let runs = 0;
  for (const line of String(tap ?? '').split('\n')) {
    const counted = /^#\s+(tests|pass|fail|cancelled|skipped|todo)\s+(\d+)\s*$/u.exec(line);
    if (!counted) continue;
    const [, key, value] = counted;
    if (key === 'tests') runs += 1;
    totals[key] = (totals[key] ?? 0) + Number(value);
  }
  return {
    tests: totals.tests ?? null,
    pass: totals.pass ?? null,
    fail: totals.fail ?? null,
    cancelled: totals.cancelled ?? null,
    /** How many summaries the output carried — one per process the suite ran in. */
    runs,
    /** A run that never printed its totals did not finish, whatever its exit code said. */
    finished: runs > 0,
  };
}

/** A failing entry's YAML block names where it is: `location: '/abs/x.test.js:12:3'`. */
const LOCATION = /^\s*location:\s*'?(.*?)(?::\d+:\d+)?'?\s*$/u;
const BLOCK_END = /^\s*\.\.\.\s*$/u;

/**
 * Which of `files` had anything red in this run.
 *
 * Names are what a person reads; files are what a selection is made of, and
 * the question "did the selector reach this test?" can only be asked in files.
 * node's TAP reporter writes the answer under every failing entry, as the
 * `location` of the test that failed — an absolute path, in whatever worktree
 * the run happened in. So a location is matched to a file by its tail rather
 * than by its whole path: the candidate's directory is not a fact about the
 * test. A file that failed before any test in it ran (a syntax error, an
 * import that did not resolve) is announced under its own path as the name,
 * and that counts too.
 *
 * Only files the caller named come back. A location outside them — a helper
 * the failing test called into — is not a test file and is not reported as one.
 */
export function redFiles(tap, files) {
  const wanted = [...new Set((files || []).map(String).filter(Boolean))];
  const owner = (path) => wanted.find((file) => path === file || path.endsWith(`/${file}`)) || null;
  const red = new Set();
  let failing = false;
  for (const line of String(tap ?? '').split('\n')) {
    const failed = RESULT.exec(line);
    if (failed) {
      failing = !DIRECTIVE.test(failed[2]);
      const named = failing ? owner(failed[2].trim()) : null;
      if (named) red.add(named);
      continue;
    }
    if (SUBTEST.test(line) || /^\s*ok \d+ - /u.test(line)) { failing = false; continue; }
    if (!failing) continue;
    if (BLOCK_END.test(line)) { failing = false; continue; }
    const located = LOCATION.exec(line);
    if (!located) continue;
    const file = owner(located[1]);
    if (file) red.add(file);
  }
  return wanted.filter((file) => red.has(file));
}

/** A failing entry's YAML block says when its process was ended by a signal: `signal: 'SIGTERM'`; `~` when it was not. */
const SIGNAL = /^\s*signal:\s*'?([A-Z][A-Z0-9]*)'?\s*$/u;
/** And what kind of entry failed, and how: `type: 'suite'`, `failureType: 'cancelledByParent'`. */
const TYPE = /^\s*type:\s*'?(\w+)'?\s*$/u;
const FAILURE_TYPE = /^\s*failureType:\s*'?(\w+)'?\s*$/u;

/** A top-level diagnostic comment (`# file:///…:3`, `# SyntaxError: …`), and the totals node prints as comments too. */
const COMMENT = /^# (?!Subtest:)/u;
const TOTAL = /^# (tests|suites|pass|fail|cancelled|skipped|todo|duration_ms)\s/u;
/** A hook that failed, as node names it when it timed out: `failed running before hook`. */
const HOOK_TIMEOUT = /^failed running (\w+) hook$/u;

/** The location as written, line and column kept: `/abs/x.test.js:12:3`. */
const LOCATION_AT = /^\s*location:\s*'?(.*?)'?\s*$/u;
/** A multi-line scalar in the block — `error: |-`, `stack: |-` — whose lines sit deeper than its key. */
const SCALAR = /^(\s*)(error|stack):\s*[|>][-+]?\s*$/u;
/** The same key on one line: `error: 'test failed'`. */
const INLINE_ERROR = /^\s*error:\s*(.+?)\s*$/u;

/**
 * Every failing entry of a run with what its YAML block says about it: the full
 * name (as `redNames` gives it), its own name, the locations under it (and the
 * first as written, `at`), the signal that ended it, if one did, its `type` and
 * `failureType`, and the lines of its `error` and `stack`. The walk `redFiles`
 * makes, kept whole.
 */
function failingBlocks(tap, retainRaw = false) {
  const blocks = [];
  const path = [];
  let open = null;
  // The multi-line scalar being read: its key's indent and where its lines go.
  let scalar = null;
  // The top-level `#` comment lines since the last result, and the ones each level's
  // entry was announced after. node writes a file that failed to load (a SyntaxError
  // on import) as these comments, then its `# Subtest:` entry, so they belong to it.
  let notes = [];
  const held = [];
  for (const line of String(tap ?? '').split('\n')) {
    if (retainRaw && open && !SUBTEST.test(line) && !RESULT.test(line) && !/^\s*ok \d+ - /u.test(line)) open.raw.push(line);
    if (scalar) {
      const indent = /^\s*/u.exec(line)[0].length;
      if (!line.trim() || indent > scalar.indent) { scalar.lines.push(line.slice(scalar.indent + 2)); continue; }
      scalar = null;
    }
    if (COMMENT.test(line) && !TOTAL.test(line)) { notes.push(line.slice(2)); continue; }
    const announced = SUBTEST.exec(line);
    if (announced) {
      open = null;
      const level = Math.floor(announced[1].length / INDENT);
      path.length = level;
      path[level] = announced[2].trim();
      held[level] = notes;
      notes = [];
      continue;
    }
    const failed = RESULT.exec(line);
    if (failed) {
      open = null;
      const level = Math.floor(failed[1].length / INDENT);
      const notesOf = held[level] || [];
      notes = [];
      if (DIRECTIVE.test(failed[2])) continue;
      const own = failed[2].trim();
      open = {
        name: [...path.slice(0, level), own].join(' › '), own, top: level ? path[0] : own,
        locations: [], at: null, signal: null, type: null, failureType: null, error: [], stack: [], notes: notesOf, raw: [],
      };
      blocks.push(open);
      continue;
    }
    if (/^\s*ok \d+ - /u.test(line)) { open = null; notes = []; continue; }
    if (!open) continue;
    if (BLOCK_END.test(line)) { open = null; continue; }
    const multi = SCALAR.exec(line);
    if (multi) { scalar = { indent: multi[1].length, lines: open[multi[2]] }; continue; }
    const located = LOCATION.exec(line);
    if (located) {
      open.locations.push(located[1]);
      open.at ??= LOCATION_AT.exec(line)[1];
      continue;
    }
    const inline = INLINE_ERROR.exec(line);
    if (inline) { open.error.push(inline[1].replace(/^(['"])(.*)\1$/u, '$2')); continue; }
    const signalled = SIGNAL.exec(line);
    if (signalled) { open.signal = signalled[1]; continue; }
    const typed = TYPE.exec(line);
    if (typed) { open.type = typed[1]; continue; }
    const failure = FAILURE_TYPE.exec(line);
    if (failure) open.failureType = failure[1];
  }
  return blocks;
}

/** Which of `files` a path is in, matched by its tail as `redFiles` does; `files` null takes the path as it is. */
// This is called only at a file-summary boundary of the native TAP stream.
// A timeout, cancellation, signal or load failure is not an early assertion
// red. Read the failure with the very parser the final verdict uses.
export function completedAssertionRed(tap, file) {
  const owner = ownerIn([file]);
  const blocks = failingBlocks(tap).filter(block => [...block.locations, block.own].some(owner));
  if (blocks.some(block => block.signal || block.failureType === 'cancelledByParent' || block.failureType === 'testTimeoutFailure' || (block.failureType === 'hookFailed' && block.error.some(line => HOOK_TIMEOUT.test(line))))) return null;
  if (!blocks.some(block => block.failureType === 'testCodeFailure' && block.type === 'test' && !owner(block.own))) return null;
  const tests = redTests(tap, [file]).filter(test => test.file === file);
  return tests.length && redFiles(tap, [file]).length ? { file, tests } : null;
}

function ownerIn(files) {
  if (files == null) return (path) => path || null;
  const wanted = [...new Set(files.map(String).filter(Boolean))];
  return (path) => wanted.find((file) => path === file || path.endsWith(`/${file}`)) || null;
}

/**
 * Which of `files` were ended by a signal in this run: `[{ file, signal }]`.
 *
 * node's test runner gives a file whose process was killed one failing entry
 * with `exitCode: ~` and `signal: 'SIGTERM'` in its block (node 24.10). That is
 * not something the change did — on 2026-10-10 a session's `kill 75754` ended
 * memoro's `build-bundle.test.js` mid-round, and the round said the change had
 * broken it. So such a file is named here and measured again rather than read
 * as red. With `files` null every killed location is named as it was written.
 */
export function killedFiles(tap, files) {
  const owner = ownerIn(files);
  const killed = new Map();
  for (const block of failingBlocks(tap)) {
    if (!block.signal) continue;
    const file = [...block.locations, block.own].map(owner).find(Boolean);
    if (file && !killed.has(file)) killed.set(file, block.signal);
  }
  return [...killed].map(([file, signal]) => ({ file, signal }));
}

/**
 * Which of `files` failed before any test in them ran: an import that did not
 * resolve, a syntax error, a throw at the top of the module. node writes such a
 * file as one top-level failing entry under its own path, `failureType:
 * 'testCodeFailure'` with an exit code and no signal, and the error as the
 * comments before it. Its process ended without a summary, so the times reporter
 * cannot tell it from a file cut short; the TAP can, and the file is red with
 * that error (memoro, 2026-11-18: a removed export left
 * `my-inbox-badge-terms.test.js` failing to load, and seven full runs read it as
 * output cut). With `files` null every such location is named as it was written.
 */
export function loadFailedFiles(tap, files) {
  const owner = ownerIn(files);
  const failed = new Set();
  for (const block of failingBlocks(tap)) {
    if (block.signal || block.failureType !== 'testCodeFailure' || block.name !== block.own) continue;
    if (!TEST_FILE.test(block.own)) continue;
    const file = [...block.locations, block.own].map(owner).find(Boolean);
    if (file) failed.add(file);
  }
  return [...failed];
}

/**
 * Which of `files` had tests cancelled and none failed in this run.
 *
 * A `before` hook that runs past its timeout fails its suite with
 * `failureType: 'hookFailed'` and cancels every test under it
 * (`cancelledByParent`); node's totals then say `# cancelled 19`, `# fail 0`.
 * That is what memoro's `build-bundle.test.js` did on #13470 at load ~38: the
 * machine's, not the change's. So a file is named here when it has at least one
 * timeout-cancelled entry and no other failure. Only node's timeout message
 * exempts a hookFailed suite; a thrown hook is a failure with its own message.
 * A suite failing because of its children is unchanged. A file with any other
 * failure stays red whatever else it has.
 */
export function cancelledFiles(tap, files) {
  const owner = ownerIn(files);
  const cancelled = new Set();
  const failed = new Set();
  const blocks = failingBlocks(tap);
  const timedOut = blocks.filter((block) => block.type === 'suite' && block.failureType === 'hookFailed'
    && block.error.length === 1 && HOOK_TIMEOUT.test(block.error[0]));
  for (const block of blocks) {
    const file = [...block.locations, block.own].map(owner).find(Boolean);
    if (!file) continue;
    if (timedOut.includes(block) || (block.failureType === 'cancelledByParent'
      && timedOut.some((parent) => block.name.startsWith(`${parent.name} › `)))) cancelled.add(file);
    else if (!(block.type === 'suite' && block.failureType === 'subtestsFailed')) failed.add(file);
  }
  return [...cancelled].filter((file) => !failed.has(file));
}

/** How many lines of a test's error are kept: the assertion's first lines, not its whole diff. */
const ERROR_LINES = 6;
/**
 * At most this many lines of an error are kept whole (`detail`), for the
 * record a red round leaves (`merge-red.js`): the assertion, its whole diff and
 * its stack, so nobody runs a test again to see what failed. Until 2026-11-10
 * only `error`'s first six were kept, and memoro's subject-context red showed
 * the first two lines of a deep-equality diff and nothing after.
 */
export const DETAIL_LINES = 400;
const TEST_FILE = /\.[cm]?[jt]sx?$/u;
const escapeRegExp = (text) => String(text).replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');

/**
 * Every red test of a run, cut out of its TAP: `[{ file, name, own, at, error }]`
 * — the file it is in (one of `files`, matched as `redFiles` does; with
 * `files` null, the location as written, relative to `cwd` when under it), its
 * full name, where it failed (`file:line:col`, the assertion's own frame in
 * the file when the stack has one, else the test's location) and the first
 * lines of its error (ruling 44).
 *
 * A test cancelled by its parent did not fail on its own, and a suite or file
 * failing because its subtests did is its subtests' failure, already listed:
 * neither is a red test here. What a person needs to re-run is the leaves.
 */
export function redTests(tap, files, { cwd = null } = {}) {
  const owner = ownerIn(files);
  const relative = (path) => (path && cwd && path.startsWith(`${cwd}/`) ? path.slice(cwd.length + 1) : path);
  const tests = [];
  const seen = new Set();
  for (const block of failingBlocks(tap, true)) {
    if (block.failureType === 'cancelledByParent' || block.failureType === 'subtestsFailed') continue;
    if (seen.has(block.name)) continue;
    seen.add(block.name);
    const named = files == null ? [block.own, block.top].filter((path) => TEST_FILE.test(path)) : [block.own, block.top];
    const file = relative([...block.locations, ...named].map(owner).find(Boolean) || null);
    tests.push({
      file, name: block.name, own: block.own, at: placeOf(block, file, relative),
      error: errorLines(shownError(block)), detail: detailLines(shownError(block), block.stack),
      ...(block.stack.length ? { stack: block.stack.map((line) => line.trim()).filter(Boolean).slice(0, 20) } : {}),
      diagnostic: diagnosticOf(block.error),
      tap_diagnostic: block.raw,
    });
  }
  return tests;
}

/**
 * The lines an entry's error is shown by. A file that failed to load has only
 * `error: 'test failed'` in its block: its own diagnostic is the comment node
 * wrote before it (`block.notes`), which says what failed to load and where. A
 * hook that failed names its hook, which node says in the message only when it
 * timed out; a thrown hook's message is the thrown error.
 */
function shownError(block) {
  if (block.failureType === 'testCodeFailure') return [...block.notes, ...block.error];
  if (block.failureType !== 'hookFailed') return block.error;
  const timedOut = block.error.find((line) => HOOK_TIMEOUT.test(line));
  const kind = timedOut ? HOOK_TIMEOUT.exec(timedOut)[1] : null;
  const message = block.error.filter((line) => line !== timedOut);
  return [`${kind ? `${kind} hook` : 'hook'} of ${block.own} failed${message.length ? ':' : ''}`, ...message];
}

/** Where a red test failed: its frame in its own file from the stack, else its location; `file:line:col`. */
function placeOf(block, file, relative) {
  if (file) {
    const frame = new RegExp(`(?:^|[/(\\s])${escapeRegExp(file)}:(\\d+):(\\d+)`, 'u');
    for (const line of block.stack) {
      const hit = frame.exec(line);
      if (hit) return `${file}:${hit[1]}:${hit[2]}`;
    }
  }
  if (!block.at) return file;
  const at = /^(.*?)(:\d+:\d+)?$/u.exec(block.at);
  return file && (at[1] === file || at[1].endsWith(`/${file}`)) ? `${file}${at[2] || ''}` : relative(block.at);
}

/**
 * The whole error, blank lines dropped, as one digest: what identifies a
 * failure. `error` above is cut to its first lines for a person to read, and a
 * deep-equality diff that differs only below that cut would look the same in
 * it. Standing-main matching compares this, never the cut lines.
 */
function diagnosticOf(lines) {
  const whole = lines.map((line) => line.trimEnd()).filter((line) => line.trim());
  return createHash('sha256').update(JSON.stringify(whole)).digest('hex');
}

/**
 * Whether two red tests are the same failure: one file, one name and one
 * whole diagnostic. A record without the diagnostic — evidence written before
 * it was kept — is never the same: an exemption is not granted on less.
 */
export function sameFailure(known, test) {
  return Boolean(known && test) && known.file === test.file && known.name === test.name
    && typeof known.diagnostic === 'string' && known.diagnostic.length > 0
    && known.diagnostic === test.diagnostic;
}

/**
 * The whole error and then its stack, blank lines dropped, at most
 * `DETAIL_LINES`: what the record of a red keeps.
 */
function detailLines(lines, stack = []) {
  const whole = [...lines, ...stack.map((line) => `  ${line.trim()}`)].map((line) => line.trimEnd()).filter((line) => line.trim());
  if (whole.length <= DETAIL_LINES) return whole;
  return [...whole.slice(0, DETAIL_LINES - 1), `… ${whole.length - DETAIL_LINES + 1} more lines in the run's own output`];
}

/** The first lines of an error, blank ones dropped. */
function errorLines(lines) {
  return lines.map((line) => line.trimEnd()).filter((line) => line.trim()).slice(0, ERROR_LINES);
}

/**
 * The red names of a run that sit in `files` — by a location in one of them,
 * or under a top-level entry named for one. What a killed file contributed to
 * the red set, so it can be taken out of it.
 */
export function redNamesIn(tap, files) {
  if (!files?.length) return [];
  const owner = ownerIn(files);
  const names = new Set();
  for (const block of failingBlocks(tap)) {
    if ([...block.locations, block.own, block.top].some((path) => owner(path))) names.add(block.name);
  }
  return [...names];
}
