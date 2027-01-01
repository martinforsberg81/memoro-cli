/** Main's red is runner lane work, never a goal (Martin, 2026-11-13). */
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { writeJsonAtomic } from './atomic-write.js';
import { fileLines } from './file-lines.js';
import { readTextOrNull, WAITS_FOR_MAIN } from './goals.js';
import { dequeue, mergesPath, parseQueue } from './merge-queue.js';
import { realLock } from './runner-lock.js';
import { mcHome, workRoot } from './paths.js';
import { mainRedPath } from './selector-miss.js';
import { explainRed, explanationOf } from './red-explanation.js';
import { PRODUCTION_BRANCH, PRODUCTION_REPO } from './production-name.js';
import { isBackBranch, readProductionRepairs, recordName, writeProductionRepairs } from './production-repair.js';

/** Final states: a later red of the file is a new entry, and the entry's worktree is the runner's to remove. */
export const FINISHED = ['landed', 'dropped'];
/** The states in which an entry still owns its branch, its pull request and its worktree. */
export const UNFINISHED = ['queued', 'running', 'published', 'Martin'];

export function mainMendPath(root, repo) {
  if (!/^[a-z0-9][a-z0-9-]*$/u.test(repo)) throw new Error(`invalid main-mend repository: ${repo}`);
  return join(root, 'runner', 'main-mend', `${repo}.json`);
}

/**
 * `unfinished` leaves the finished entries out. They are history and nearly all of the file (176 MB on 2027-01-01,
 * more than a verb the door starts can hold), so the file is then parsed an entry at a time, and stays as it is.
 */
export function readMainMends({ root = workRoot(), repo, read = readTextOrNull, unfinished = false }) {
  const path = mainMendPath(root, repo);
  const keep = (entry) => (unfinished && FINISHED.includes(entry.state) ? null : entry);
  let value;
  if (unfinished && read === readTextOrNull) {
    if (!existsSync(path)) return [];
    value = recordByEntry(path, keep);
  } else {
    const text = read(path);
    if (text == null) return [];
    value = typeof text === 'string' ? JSON.parse(text) : text;
  }
  if (value?.version !== 1 || !Array.isArray(value.entries)) throw new Error(`invalid main-mend state for ${repo}`);
  return unfinished ? value.entries.map((entry) => entry && keep(entry)).filter(Boolean) : value.entries;
}

/**
 * The record at `path`, each entry parsed by itself and replaced by what `keep` answers. Entries are found as
 * `writeJsonAtomic` lays them out, from a line `    {` to a line `    }`; a file laid out otherwise is parsed whole.
 */
function recordByEntry(path, keep) {
  const around = []; // the record with each entry found as `null`
  const found = [];
  let open = null;
  for (const line of fileLines(path)) {
    if (open) {
      const last = line === '    }' || line === '    },';
      open.push(last ? '    }' : line);
      if (!last) continue;
      found.push(keep(JSON.parse(open.join('\n'))));
      around.push(`null${line.slice('    }'.length)}`);
      open = null;
    } else if (line === '    {') open = [line];
    else around.push(line);
  }
  const value = JSON.parse(around.join('\n'));
  let next = 0;
  if (Array.isArray(value?.entries)) value.entries = value.entries.map((entry) => (entry === null ? found[next++] : entry));
  return value;
}

/** A repair of main's own red: not one of a release branch (history), of `production`, or of the way back. */
export const ofMain = (entry) => !entry.release_branch && !entry.production && !entry.back;

/** memoro's main is not repaired: a repair of it still queued is dropped. One running or published finishes. */
export function dropQueuedOfMain(state, { now = () => new Date() } = {}) {
  const dropped = (entry) => ofMain(entry) && entry.state === 'queued';
  if (!readMainMends(state).some(dropped)) return [];
  return updateMainMends(state, (entries) => entries.filter(dropped).map((entry) => {
    Object.assign(entry, { state: 'dropped', answered: { verb: 'drop', by: 'mc', at: now().toISOString(), reason: "memoro's main is no longer repaired — the next move finds what is still red" } });
    return entry;
  }));
}

/** A build waits for active repairs only; Martin, final and unreadable states do not hold it. memoro's main is not repaired, so no build waits for it. */
export function mainRepairWaits(goal, state) {
  return goal.repos.filter((repo) => repo !== PRODUCTION_REPO).flatMap((repo) => {
    try {
      const ids = readMainMends({ ...state, repo, unfinished: true }).filter((entry) => ofMain(entry) && ['queued', 'running', 'published'].includes(entry.state)).map((entry) => entry.id);
      return ids.length ? [{ repo, ids }] : [];
    } catch { return []; } // The runner reports unreadable repair state when it picks main-red work.
  });
}

/** Only a ready build whose last entry records the runner's wait is held by those repairs. */
export function buildWaitsForMain(goal, state) {
  const last = goal.log.at(-1);
  const waiting = ['build', 'desk'].includes(goal.stage) && goal.status === 'ready' && last?.tool === 'runner' && String(last.comment ?? '').startsWith(WAITS_FOR_MAIN);
  return waiting ? mainRepairWaits(goal, state) : [];
}

/** Every read-patch-write uses the runner's lock and whole-file atomic write. */
export function updateMainMends({ root = workRoot(), repo, read = readTextOrNull, write = writeJsonAtomic, lock = realLock }, change) {
  return lock(root, () => {
    const entries = readMainMends({ root, repo, read });
    const result = change(entries);
    write(mainMendPath(root, repo), { version: 1, entries });
    return result;
  }, { name: 'main-mend', strict: true });
}

/** Shared by merge rounds and the runner's full run; finder is stable across repeats. */
export function shapeMainRedTest(test) {
  return {
    file: test.file,
    name: test.name,
    ...(test.at ? { at: test.at } : {}),
    error: (test.error || []).slice(0, 12),
    ...(test.detail?.length ? { detail: test.detail.slice(0, 40) } : {}),
    ...(test.stack?.length ? { stack: test.stack.slice(0, 20) } : {}),
    ...(test.tap_diagnostic ? { tap_diagnostic: test.tap_diagnostic } : {}),
    ...(test.output_path !== undefined ? { output_path: test.output_path } : {}),
  };
}

/**
 * A gate suite's own member: `suite:<name>`, with what the suite said and where its whole output is
 * (`{ name, exit, verdict, output_path, sha }`). One per suite name while unfinished, like a command.
 */
export const suiteMemberKey = (name) => `suite:${name}`;

export function requestMainRepair({ repo, base, files, tests = [], commands = [], checks = [], suites = [], pr = null, finder = null, withMembers = false, contains = null, now = () => new Date(), origin = 'full', output = null, cuts = {}, firstReds = {}, production = null, say = () => {}, root = workRoot(), ...options }) {
  const state = { ...options, root };
  try {
    const red = [...new Set(files || [])].filter(Boolean).sort();
    let members = [...red.map(file => ({ file })), ...commands.map(command => ({
      file: `command:${command.packageScript}`, command,
    })), ...suites.filter((suite) => suite?.name).map(suite => ({ file: suiteMemberKey(suite.name), suite })),
    ...checks.map(check => ({ file: check.key, check }))];
    if (!repo || !base || !members.length) return { skipped: 'nothing to repair' };
    if (production && repo !== PRODUCTION_REPO) return { skipped: `${repo} has no production` };
    const lines = [];
    const delivered = updateMainMends({ ...state, repo }, (entries) => {
      const created = []; const open = []; const finished = []; const stale = []; const staleMembers = [];
      const memberResults = [];
      // A repair on production is for one move or deploy: it is refused once that has ended, asked for
      // once per member and run, and never joins or repeats a red of main.
      const record = production && readProductionRepairs(state).records.find((one) => one.id === production.record);
      if (production && (!record || record.ended)) return { skipped: record ? `${recordName(record)} has ended` : `no record ${production.record}` };
      const ofTarget = production
        ? (entry) => entry.production === record.id && entry.run === String(production.run)
        : ofMain;
      for (const { file, command, check, suite } of members) {
        const failed = tests.filter(test => test.file === file);
        const explanation = explainRed({ file, tests: failed, command, check, suite, cut: cuts[file], output, first_red: firstReds[file] });
        const raw = failed[0]?.tap_diagnostic;
        // A check member is once-only on its key in any state: a finished one is returned, never made again.
        const pending = entries.find((entry) => ofTarget(entry) && entry.file === file &&
          (check || production || !FINISHED.includes(entry.state)));
        if (pending) {
          if (firstReds[file] && (!pending.first_red || (pending.first_red.kind !== 'at' && firstReds[file].kind === 'at'))) {
            pending.first_red = firstReds[file];
          }
          pending.explanation = explanationOf(pending);
          if (pending.explanation.message === 'no diagnostic recorded' && explanation.message !== 'no diagnostic recorded') {
            pending.explanation = { ...explanation, ...(pending.first_red ? { first_red: pending.first_red } : {}) };
            if (raw) pending.tap_diagnostic = raw;
            pending.output_path = explanation.output;
            if (cuts[file]) pending.cut = cuts[file];
          }
          const done = FINISHED.includes(pending.state);
          (done ? finished : open).push(pending.id);
          memberResults.push({ file, id: pending.id, status: done ? 'finished' : 'open' });
          continue;
        }
        const latest = entries.findLast((entry) => ofTarget(entry) && entry.file === file);
        if (!check && !production && latest?.state === 'landed' && latest.landed_commit && contains) {
          let includesRepair = null;
          try { includesRepair = contains(latest.landed_commit, base); } catch { /* unknown ancestry opens a fresh entry */ }
          if (includesRepair === false) {
            stale.push(latest.id);
            staleMembers.push({ id: latest.id, file, landed_commit: latest.landed_commit, pr: latest.pr });
            memberResults.push({ file, id: latest.id, status: 'finished' });
            continue;
          }
        }
        const id = randomUUID();
        entries.push({ id, file, tests: failed.map(({ tap_diagnostic, output_path, ...test }) => test), base,
          origin, explanation, output_path: explanation.output, ...(raw ? { tap_diagnostic: raw } : {}),
          ...(cuts[file] ? { cut: cuts[file] } : {}), ...(firstReds[file] ? { first_red: firstReds[file] } : {}),
          ...(command ? { command } : {}),
          ...(suite ? { suite: { name: suite.name, exit: suite.exit ?? null, verdict: [...(suite.verdict || [])], output_path: suite.output_path || null, sha: suite.sha || null } } : {}),
          ...(check ? { check: { part: check.part, why: check.why, sha: check.sha, started: check.started, verdict: check.verdict, taken_back: Boolean(check.taken_back),
            ...(check.output_path ? { output_path: check.output_path } : {}) } } : {}),
          finder: check?.finder || finder || (pr ? `round of ${repo}#${pr}` : 'the full run'),
          ...(production ? { production: record.id, run: String(production.run) } : {}),
          state: 'queued', failures: 0, created: now().toISOString() });
        if (production) lines.push(`mc: ${file} red on production (${recordName(record)}) — repair queued`);
        created.push(id);
        memberResults.push({ file, id, status: 'created' });
      }
      // `finished`: check members already made and since landed or dropped (a check member is once-only, in any state).
      return { created, open, ...(checks.length ? { finished } : {}), stale, ...(stale.length ? { stale_members: staleMembers } : {}),
        ...(production ? { production: record.id } : {}),
        ...(withMembers ? { member_results: memberResults } : {}) };
    });
    for (const line of lines) say(line);
    return delivered;
  } catch (error) { return { skipped: error?.message || String(error) }; }
}

/** Attach evidence to the exact entry returned by delivery, never create a mend. */
export function attributeMainRepair({ repo, id, firstRed, ...state }) {
  return updateMainMends({ repo, ...state }, entries => {
    const entry = entries.find(one => one.id === id);
    if (!entry) return false;
    // A repeat may have less evidence than the report that opened this entry.
    // Keep an existing exact attribution; a later exact one can improve a range.
    if (!entry.first_red || (entry.first_red.kind !== 'at' && firstRed.kind === 'at')) entry.first_red = firstRed;
    entry.explanation = explanationOf(entry);
    return true;
  });
}

/** The key of a check member: one per red part of one release's check. */
export const checkMemberKey = (part, started) => `check:${part}@${started}`;

/** The batch identity survives retries, new requests never join a used branch. */
export function mainMendBranch(repo, entries) {
  return entries[0].branch || `mend/${entries[0].production ? 'production' : 'main'}-${repo}-${createHash('sha256').update(entries.map((entry) => entry.id).sort().join('\n')).digest('hex').slice(0, 12)}`;
}

/**
 * Two attempts; a third is held for Martin, with the most recent session evidence. A repair on production
 * is dropped instead, which ends its move; the way back is held after three.
 */
export function failMainMend(entry, reason) {
  entry.failures = (entry.failures || 0) + 1;
  entry.reason = reason;
  if (entry.failures < (entry.back ? 3 : 2)) entry.state = 'queued';
  else if (!entry.production) entry.state = 'Martin';
  else {
    entry.state = 'dropped';
    entry.reason = `${reason} — dropped after two failures; last session log: ${entry.session_log || 'none'}`;
  }
}

/** mc publish records ownership BEFORE queueing: a fast merger may finish before the session. */
export function publishMainMend({ repo, branch, pr, ...state }) {
  if (!branch?.startsWith(`mend/main-${repo}-`) && !isBackBranch(branch)) return;
  return updateMainMends({ ...state, repo }, (entries) => {
    for (const entry of entries) if (entry.branch === branch && entry.state === 'running') {
      entry.pr = Number(pr); entry.state = 'published';
    }
  });
}

/**
 * A repair that landed on production: the entry, and the head on its move's or deploy's record. For a caller inside the main-mend hold.
 */
export function landOnProduction(state, entries, commit, now = () => new Date(), message = null) {
  const value = readProductionRepairs(state);
  for (const id of new Set(entries.map((entry) => entry.production))) {
    const record = value.records.find((one) => one.id === id);
    if (!record) continue;
    if (commit) record.head = commit;
    record.repairs.push({ commit, files: entries.filter((entry) => entry.production === id).map((entry) => entry.file), at: now().toISOString(), ...(message ? { message } : {}) });
  }
  writeProductionRepairs(state, value);
  for (const entry of entries) { entry.state = 'landed'; if (commit) entry.landed_commit = commit; }
}

/** The running rows of the session `owner`, by the tree it works in. */
const sessionRows = (entries, worktree) => entries.filter((entry) => entry.production && entry.state === 'running' && entry.worktree === worktree);

/**
 * `mc repo mend production reds`: what the test has found since, taken into the
 * session that is running (Martin, 2026-12-26). Taken under the state's lock, so
 * a red has one session: this one, or the next when this has ended.
 */
export function takeProductionReds({ worktree, root = workRoot(), ...options }) {
  const state = { ...options, root };
  const record = (id) => readProductionRepairs(state).records.find((one) => one.id === id && !one.ended);
  return updateMainMends({ ...state, repo: PRODUCTION_REPO }, (entries) => {
    const mine = sessionRows(entries, worktree);
    const [first] = mine.length ? mine : entries.filter((entry) => entry.production && entry.worktree === worktree).slice(-1);
    if (!first || !record(first.production)) return { ok: false, error: 'this tree has no repair on production under way' };
    const taken = entries.filter((entry) => entry.state === 'queued' && entry.production === first.production);
    for (const entry of taken) {
      Object.assign(entry, { state: 'running', branch: first.branch, worktree, owner: first.owner, session_log: first.session_log });
    }
    return { ok: true, taken, left: mine };
  });
}

/**
 * `mc repo mend production land [<member> …]`: HEAD onto `production`, forward
 * only, with no pull request and no review (Martin, 2026-12-26), and the members
 * it repairs landed; without members, all the session has. A head `production`
 * already holds lands what was measured before it and adds no repair.
 */
export function landProductionRepair({ worktree, members = [], git, push, root = workRoot(), now = () => new Date(), ...options }) {
  const state = { ...options, root };
  const no = (error) => ({ ok: false, error });
  const asked = (...args) => { const r = git(worktree, args); return r.status === 0 ? String(r.stdout ?? '').trim() : null; };
  if (asked('status', '--porcelain') !== '') return no('the tree has uncommitted changes — commit them first');
  if (asked('fetch', '--quiet', 'origin') === null) return no('git fetch origin failed — nothing landed; run it again');
  const head = asked('rev-parse', 'HEAD'); const held = asked('rev-parse', `origin/${PRODUCTION_BRANCH}`);
  if (!head || !held) return no(`HEAD or origin/${PRODUCTION_BRANCH} cannot be read`);
  const mine = sessionRows(readMainMends({ ...state, repo: PRODUCTION_REPO }), worktree);
  if (!mine.length) return no('this tree has no repair on production under way');
  const record = readProductionRepairs(state).records.find((one) => one.id === mine[0].production);
  if (!record || record.ended) return no('the move or deploy that asked for this repair has ended — nothing landed');
  const unknown = members.filter((member) => !mine.some((entry) => entry.file === member));
  if (unknown.length) return no(`not among this session's reds: ${unknown.join(', ')}`);
  const repaired = members.length ? mine.filter((entry) => members.includes(entry.file)) : mine;
  let message = null;
  if (head === held) {
    const measured = repaired.filter((entry) => entry.base === head);
    if (measured.length) return no(`nothing to land: production is at ${head.slice(0, 7)}, where ${measured.map((entry) => entry.file).join(', ')} was red`);
  } else {
    if (asked('merge-base', '--is-ancestor', held, head) === null) return no(`HEAD does not hold production's ${held.slice(0, 7)} — merge origin/${PRODUCTION_BRANCH} in, prove it again and land`);
    // What the session says it did is what the desk reads before a deploy.
    message = asked('log', '--reverse', '--no-merges', '--format=%B', `${held}..${head}`);
    const pushed = push({ path: worktree, sha: head });
    if (!pushed.ok) return no(`production was not moved: ${pushed.why || 'git push failed'}`);
  }
  // Already written: a repair before holds these too. A push whose writing was lost is written now, or the way back would miss it.
  const written = head === held && record.repairs.some((repair) => repair.commit === head);
  return updateMainMends({ ...state, repo: PRODUCTION_REPO }, (entries) => {
    const rows = sessionRows(entries, worktree);
    const landing = rows.filter((entry) => repaired.some((one) => one.id === entry.id));
    if (written) for (const entry of landing) Object.assign(entry, { state: 'landed', landed_commit: head, reason: `an earlier repair on production holds it at ${head.slice(0, 7)}` });
    else landOnProduction(state, landing, head, now, message);
    return { ok: true, head, repaired: landing, left: rows.filter((entry) => entry.state === 'running') };
  });
}

/** Transient requeues are handled by the merger, not counted as failed attempts. */
export function answerMainMend({ repo, pr, landed, reason, commit = null, root = workRoot(), ...options }) {
  const state = { ...options, root };
  return updateMainMends({ ...state, repo }, (entries) => {
    const answered = entries.filter((entry) => entry.pr === Number(pr) && ['published', 'running'].includes(entry.state));
    for (const entry of answered) {
      if (!landed) failMainMend(entry, reason);
      // The way back has landed only once production's head is in main's history, which the runner reads.
      else if (!entry.back) { entry.state = 'landed'; if (commit) entry.landed_commit = commit; }
    }
    return answered;
  });
}

/** What the desk found when it requeued a held repair, for the next session to start from. */
function answersOf(entries) {
  const lines = entries.filter((entry) => entry.answered?.verb === 'requeue' && entry.answered.reason)
    .map((entry) => `${entry.file}: ${entry.answered.reason} (${entry.answered.by}, ${entry.answered.at})`);
  return lines.length ? `The desk requeued this repair with what it found:\n${lines.join('\n')}\n` : '';
}

/** What a `check:` member asks of its session, in its own words (the production-repair role says how it is proved). */
function checkMemberText(entry) {
  const { sha = '', why = '', verdict = '', started = '', taken_back: back, output_path: output = null } = entry.check;
  // The full run's own member: no file or command could be named, so the run itself is what is red.
  if (entry.file.startsWith('full-run:')) {
    return `${entry.file} at base ${entry.base}:\n` +
      `the full run of ${String(sha).slice(0, 7)} (started ${started}) was ${why || 'red'} and names no file or command to repair. ` +
      `Whole output: ${output || verdict || '(not kept)'}. Read it, find the cause at base, repair it in ${entry.repo || 'the repository'}, and prove the repair with the gate on what you changed. Do not deploy.`;
  }
  return `${entry.file} at base ${entry.base}:\n` +
    `production's check after the deploy of ${String(sha).slice(0, 7)} (started ${started}) was red with ${why || 'no reason given'}. ` +
    `${back ? 'The release was taken back; production serves the version before it.' : 'The release was not taken back.'} ` +
    `Read the verdict ${verdict || '(its file is gone)'} and the check log beside it, find the cause at base, repair it in ${entry.repo || 'the repository'}, and prove the repair with the gate on what you changed. Do not deploy: the next deploy of a later green commit ships it.`;
}

/** What a `suite:` member asks of its session: the suite's verdict lines and its whole output, read before anything is run. */
function suiteMemberText(entry) {
  const { name, exit, verdict = [], output_path: output, sha } = entry.suite;
  return `${entry.file} at base ${entry.base}:\n` +
    `the gate suite ${name} was red${exit == null ? '' : ` (exit ${exit})`}${sha ? ` at ${String(sha).slice(0, 7)}` : ''}.\n` +
    (verdict.length ? `It said:\n${verdict.map((line) => `  ${line}`).join('\n')}\n` : 'It stated no verdict.\n') +
    `Whole output: ${output || '(not kept)'}. Read it before you run anything; repair the cause in ${entry.repo || 'the repository'} and prove it by running the suite's own command, then bare mc gate.`;
}

export function mainMendPrompt({ repo, entries, branch, worktree, history = [], root = mcHome(), exists = () => false, membersOnly = false }) {
  const files = entries.filter(entry => !entry.command && !entry.check && !entry.suite).map(entry => entry.file);
  const checks = [
    ...(files.length ? [`mc gate --fresh ${files.join(' ')}`] : []),
    ...entries.filter(entry => entry.command).map(entry => `mc gate --fresh --command ${entry.command.id || entry.command.packageScript}`),
  ];
  const proof = checks.length
    ? `Prove ${checks.join(' and ')} GREEN (none of these checks SETTLED), then bare mc gate.`
    : 'Prove the repair with mc gate on the files you changed (none of these checks SETTLED), then bare mc gate.';
  const pathFor = (entry) => mainRedPath(root, repo, entry.base);
  const testsFor = (entry) => (entry.tests || []).map((test) => {
    const detail = test.detail || [];
    const printed = new Set(detail.map(line => line.trim()));
    return [
      `  ${test.name ?? '(unnamed test)'}`, ...(test.at ? [`    at ${test.at}`] : []),
      ...(test.error || []).map(line => `    ${line}`), ...detail.map(line => `    ${line}`),
      ...(test.stack || []).filter(line => !printed.has(line.trim())).map(line => `    ${line}`),
    ].join('\n');
  }).join('\n');
  const memberText = (entry) => {
    if (entry.check) return checkMemberText({ ...entry, repo });
    if (entry.command) return `${entry.file} at base ${entry.base}:\n${JSON.stringify(entry.command, null, 2)}`;
    if (entry.suite) return suiteMemberText({ ...entry, repo });
    const record = pathFor(entry);
    const prior = history.filter(old => old.file === entry.file && FINISHED.includes(old.state)).map(old =>
      `Earlier ${old.file}: state ${old.state}; PR #${old.pr ?? 'none'}; landed_commit ${old.landed_commit || 'unknown'}; ${old.reason || 'no reason recorded'}`);
    return `${entry.file} at base ${entry.base}:\n${testsFor(entry)}\n` +
      `${exists(record) ? `Retained main-red record: ${record}` : `No retained main-red record: ${record}`}\n` +
      (prior.length ? `${prior.join('\n')}\n` : '');
  };
  if (membersOnly) return entries.map(memberText).join('\n');
  if (entries[0].back) return wayBackPrompt({ repo, entry: entries[0], branch, worktree });
  if (entries[0].production) return productionPrompt({ repo, entries, branch, worktree, checks, memberText });
  return `You are a main-red mend session, headless, with no goal. Work in ${worktree} on ${branch}.\n` +
    `Repair main's red in ${repo}, found by ${entries[0].finder}. Read the main-red section of your mend role; write no GOAL.json, LOG.md or proposal.\n` +
    entries.map(memberText).join('\n') +
    `\nRead where each assertion failed before you run anything. A red that is green alone at the same commit is not ended as unreproducible: when the recorded failure names a missing executable, browser, library or service, classify it as the main-red section says; otherwise the test depends on load, timing or order, and the repair is to the test or the code it exposes.\n` +
    `\nPrevious outcome: ${entries[0].reason || 'first attempt'}; session log: ${entries[0].session_log || 'none'}.\n` +
    answersOf(entries) +
    `${proof} No wide selection is required for landing. Commit and mc publish --title "Repair main's red: ${entries.map((entry) => entry.file).join(', ')}" --body-file <file in MC_SCRATCH>. The body records cause and gate evidence. End after publication; the runner records the outcome. Another red member is not yours.`;
}

/** The prompt of the one session on what is red on production; more reds reach it through `mc repo mend production reds`. */
function productionPrompt({ repo, entries, branch, worktree, memberText }) {
  const [first] = entries;
  return `You are the production repair, headless, with no goal. Work in ${worktree} on ${branch}, made from origin/production's head. Never merge main into it.\n` +
    `Red on ${repo}'s production so far, found by ${first.finder}:\n` +
    `${entries.map((entry) => `- ${entry.file}`).join('\n')}\n\n` +
    entries.map(memberText).join('\n') +
    `\nPrevious outcome: ${first.reason || 'first attempt'}; session log: ${first.session_log || 'none'}.\n` +
    answersOf(entries) +
    'The test may still be running and find more: `mc repo mend production reds` gives you them. ' +
    'Land each repair as soon as it is proved with `mc repo mend production land <member> …`: it goes straight onto production, with no pull request and no review. ' +
    'Before you end, ask for reds once more and repair what came.';
}

/** What the desk reads about a way back held after its tries. */
export const wayBackHeld = (repo, entry) => `the repairs of ${entry.move} are not back on main after ${entry.failures} tries — ${repo}#${entry.pr}`;

/** The mend of a way back that did not land: main comes into the branch, production's commits stay as they are. */
function wayBackPrompt({ repo, entry, branch, worktree }) {
  return `You are the production repair, headless, with no goal. Work in ${worktree} on ${branch}.\n` +
    `The repairs of ${entry.move} are on ${repo}'s production and have to come back to main through ${repo}#${entry.pr}, which did not land: ${entry.reason || 'no reason recorded'}.\n` +
    `Merge origin/main into ${branch} and repair the conflict or the red on top. Never rebase, amend, reset or force-push: ` +
    `${entry.back} must stay an ancestor of the branch, because main takes it with a merge commit.\n` +
    `Session log of the last try: ${entry.session_log || 'none'}.\n` +
    answersOf([entry]) +
    'This is the **way back**: read that section of your role; write no GOAL.json or LOG.md. Prove the repair with mc gate on the files you changed, then bare mc gate. ' +
    'Commit and mc publish --body-file <file in MC_SCRATCH>. End after publication; the runner records the outcome.';
}

/** Status readers retain unreadable-state evidence instead of calling it an empty queue. */
export function mainMendReading({ repo, ...state }) {
  try { return { entries: readMainMends({ repo, ...state, unfinished: true }), error: null }; }
  catch (error) { return { entries: [], error: error.message }; }
}

class Refusal extends Error {
  constructor(message, code) { super(message); this.code = code; }
}

/**
 * The desk's answer to a repair held on Martin: `requeue` or `drop`. Returns `{ ok: true, line }` or
 * `{ ok: false, code, error }` (2: refused, nothing written; 1: could not be done, the entry still reads Martin).
 * Every step is its own hold of the runner lock and none is nested, which the lock is not built for: the
 * state is read with no lock (readMainMends); the pull request is viewed, closed and confirmed with no lock
 * held; its merge-queue row is taken out under the `merges` hold; the state is written in one `updateMainMends`
 * hold, on the entry as read again there. `gh(cwd, args)` answers `{ ok, stdout, stderr }`.
 */
export function answerHeldMend({ root = workRoot(), repo, id, verb, reason, role, repoPath = null, now = () => new Date(),
  read = readTextOrNull, write = writeJsonAtomic, lock = realLock, gh = null, readQueue = readTextOrNull,
  writeQueue = (path, entries) => writeJsonAtomic(path, entries) }) {
  const state = { root, repo, read, write, lock };
  try {
    const text = String(reason ?? '').trim();
    if (!['requeue', 'drop'].includes(verb)) throw new Refusal(`mc repo mend <repo> <id> requeue|drop --reason "<text>": ${verb ?? 'no verb'} is not one`, 2);
    if (!text) throw new Refusal(`${verb} needs --reason "<text>": what the desk found, for the next session or the record`, 2);
    const label = `${repo}/${id}`;
    try { mainMendPath(root, repo); } catch { throw new Refusal(`${repo} is not a repository name`, 2); }
    let entries;
    try { entries = readMainMends(state); } catch (error) { throw new Refusal(`the main-red state of ${repo} cannot be read (${error.message})`, 1); }
    const found = entries.find((entry) => entry.id === id);
    if (!found) throw new Refusal(`no main-red entry ${label}`, 2);
    if (found.state !== 'Martin') throw new Refusal(`main-red ${label} reads ${found.state}, not Martin; only a held repair is answered`, 2);
    // Dropping it would leave production ahead of main for good: it is finished with a merge commit, or requeued.
    if (verb === 'drop' && found.back) throw new Refusal(`main-red ${label} is the way back from production and is not dropped: merge ${repo}#${found.pr} with a merge commit, or requeue it`, 2);
    const answered = () => ({ verb, by: role, at: now().toISOString(), reason: text });
    const stale = (entry) => new Refusal(`main-red ${label} now reads ${entry ? entry.state : 'nothing'}, not Martin; nothing was written`, 1);
    if (verb === 'requeue') {
      updateMainMends(state, (all) => {
        const entry = all.find((x) => x.id === id);
        if (entry?.state !== 'Martin') throw stale(entry);
        Object.assign(entry, { state: 'queued', failures: 0, answered: answered() });
      });
      return { ok: true, line: `main-red ${label} (${found.file}) requeued; the runner takes it at its next pick, on ${found.branch || 'its own branch'}` };
    }
    // drop: the pull request first, with no lock held.
    const pr = found.pr ? Number(found.pr) : null;
    const carriedBy = (all) => pr != null && all.some((x) => x.id !== id && Number(x.pr) === pr && UNFINISHED.includes(x.state));
    const shared = carriedBy(entries);
    let closed = false;
    if (pr != null && !shared) {
      if (!gh || !repoPath) throw new Refusal(`${repo} is not a repository mc knows; its pull request #${pr} cannot be checked`, 1);
      const view = () => { const r = gh(repoPath, ['pr', 'view', String(pr), '--json', 'state']); try { return r.ok ? JSON.parse(r.stdout || 'null')?.state ?? null : null; } catch { return null; } };
      let at = view();
      if (at == null) throw new Refusal(`GitHub could not say where ${repo}#${pr} stands; the entry still reads Martin`, 1);
      if (at === 'OPEN') {
        const result = gh(repoPath, ['pr', 'close', String(pr), '--comment', `The main-red repair of ${found.file} was dropped: ${text}`]);
        if (!result.ok) throw new Refusal(`GitHub could not close ${repo}#${pr} (${result.stderr?.trim() || 'close failed'}); the entry still reads Martin`, 1);
        at = view(); closed = true;
        if (at !== 'CLOSED' && at !== 'MERGED') throw new Refusal(`GitHub did not confirm ${repo}#${pr} closed; the entry still reads Martin`, 1);
      } else if (at !== 'CLOSED' && at !== 'MERGED') throw new Refusal(`GitHub returned an unknown state for ${repo}#${pr}; the entry still reads Martin`, 1);
      try {
        lock(root, () => {
          const path = mergesPath(root);
          writeQueue(path, dequeue(parseQueue(readQueue(path)), { repo, pr }));
        }, { name: 'merges' });
      } catch (error) { throw new Refusal(`the merge queue could not be updated (${error?.message || error}); the entry still reads Martin`, 1); }
    }
    updateMainMends(state, (all) => {
      const entry = all.find((x) => x.id === id);
      if (entry?.state !== 'Martin') throw stale(entry);
      if (shared && !carriedBy(all)) throw new Refusal(`main-red ${label} still reads Martin: ${repo}#${pr} was left open for another repair that no longer carries it; run the verb again`, 1);
      Object.assign(entry, { state: 'dropped', answered: answered() });
    });
    return { ok: true, line: `main-red ${label} (${found.file}) dropped${closed ? `; ${repo}#${pr} closed` : pr != null ? `; ${repo}#${pr} left ${shared ? 'open, another repair carries it' : 'as it was'}` : ''}` };
  } catch (error) {
    if (error instanceof Refusal) return { ok: false, code: error.code, error: error.message };
    return { ok: false, code: 1, error: error?.message || String(error) };
  }
}

/**
 * The one removal of a finished repair's worktree. A finished entry (landed or dropped) names the tree it used;
 * the tree goes, without force, unless an entry that is queued, running, published or Martin still names it, a
 * `runner/current-*.json` names it as its worktree (`currents()`, paths), or `busy(entry)` says its owner still
 * runs. A path that no longer exists is skipped: git is not called and nothing is reported. `git(cwd, args)`
 * answers `{ ok, stderr }`. Returns `{ removed, kept, inUse }`: `kept` is what git refused, with its stderr
 * (uncommitted work, a session still exiting), `inUse` what was left for the entry or session that still needs it.
 */
export function removeFinishedWorktrees({ root = workRoot(), repo, repoPath, git, exists, read = readTextOrNull, currents = null, busy = () => false }) {
  const result = { removed: [], kept: [], inUse: [] };
  let entries;
  try { entries = readMainMends({ root, repo, read }); } catch { return result; }
  const wanted = new Set(entries.filter((entry) => UNFINISHED.includes(entry.state) && entry.worktree).map((entry) => entry.worktree));
  for (const path of (currents ?? (() => currentWorktrees({ root, read })))()) if (path) wanted.add(path);
  const finished = entries.filter((entry) => FINISHED.includes(entry.state) && entry.worktree);
  for (const path of new Set(finished.map((entry) => entry.worktree))) {
    if (!exists(path)) continue;
    if (wanted.has(path) || finished.some((entry) => entry.worktree === path && busy(entry))) { result.inUse.push(path); continue; }
    const removed = git(repoPath, ['worktree', 'remove', path]);
    if (removed.ok) result.removed.push(path);
    else result.kept.push({ path, reason: removed.stderr?.trim() || 'git refused cleanup' });
  }
  return result;
}

/** The worktrees the runner's sessions are standing in: `runner/current-*.json`. */
function currentWorktrees({ root, read }) {
  let files = [];
  try { files = readdirSync(join(root, 'runner')).filter((file) => /^current-.+\.json$/u.test(file)); } catch { return []; }
  return files.map((file) => { try { return JSON.parse(read(join(root, 'runner', file)))?.worktree ?? null; } catch { return null; } });
}
