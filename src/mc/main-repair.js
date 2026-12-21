/** Main's red is runner lane work, never a goal (Martin, 2026-11-13). */
import { createHash, randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { writeJsonAtomic } from './atomic-write.js';
import { readTextOrNull, WAITS_FOR_MAIN } from './goals.js';
import { dequeue, mergesPath, parseQueue } from './merge-queue.js';
import { realLock } from './runner-lock.js';
import { mcHome, workRoot } from './paths.js';
import { mainRedPath } from './selector-miss.js';
import { explainRed, explanationOf, mergeRedDetails, redDetail } from './red-explanation.js';
import { canRepairRelease, openRelease, writeRelease } from './deploy-release.js';

/** Final states: a later red of the file is a new entry, and the entry's worktree is the runner's to remove. */
export const FINISHED = ['landed', 'dropped'];
/** The states in which an entry still owns its branch, its pull request and its worktree. */
export const UNFINISHED = ['queued', 'running', 'published', 'Martin'];

export function mainMendPath(root, repo) {
  if (!/^[a-z0-9][a-z0-9-]*$/u.test(repo)) throw new Error(`invalid main-mend repository: ${repo}`);
  return join(root, 'runner', 'main-mend', `${repo}.json`);
}

export function readMainMends({ root = workRoot(), repo, read = readTextOrNull }) {
  const text = read(mainMendPath(root, repo));
  if (text == null) return [];
  const value = typeof text === 'string' ? JSON.parse(text) : text;
  if (value?.version !== 1 || !Array.isArray(value.entries)) throw new Error(`invalid main-mend state for ${repo}`);
  return value.entries;
}

/** A build waits for active repairs only; Martin, final and unreadable states do not hold it. */
export function mainRepairWaits(goal, state) {
  return goal.repos.flatMap((repo) => {
    try {
      const ids = readMainMends({ ...state, repo }).filter((entry) => !entry.release_branch && ['queued', 'running', 'published'].includes(entry.state)).map((entry) => entry.id);
      return ids.length ? [{ repo, ids }] : [];
    } catch { return []; } // The runner reports unreadable repair state when it picks main-red work.
  });
}

/** Only a ready build whose last entry records the runner's wait is held by those repairs. */
export function buildWaitsForMain(goal, state) {
  const last = goal.log.at(-1);
  const waiting = goal.stage === 'build' && goal.status === 'ready' && last?.tool === 'runner' && String(last.comment ?? '').startsWith(WAITS_FOR_MAIN);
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

export function requestMainRepair({ repo, base, files, tests = [], commands = [], checks = [], suites = [], pr = null, finder = null, withMembers = false, contains = null, now = () => new Date(), release = null, releaseStarted = null, early = false, origin = 'full', output = null, cuts = {}, firstReds = {}, root = workRoot(), ...options }) {
  const state = { ...options, root };
  try {
    const measuredHead = base;
    const red = [...new Set(files || [])].filter(Boolean).sort();
    let members = [...red.map(file => ({ file })), ...commands.map(command => ({
      file: `command:${command.packageScript}`, command,
    })), ...suites.filter((suite) => suite?.name).map(suite => ({ file: suiteMemberKey(suite.name), suite })),
    ...checks.map(check => ({ file: check.key, check }))];
    if (!repo || !base || !members.length) return { skipped: 'nothing to repair' };
    return updateMainMends({ ...state, repo }, (entries) => {
      // The runner lock also guards the cut. Read the release and update its
      // claims in the same critical section as the mend rows.
      const active = repo === 'memoro' ? openRelease(root, state.read) : null;
      if (release && (!canRepairRelease(active) || active.branch !== release ||
          (releaseStarted ? active.row.started !== releaseStarted : active.head !== base))) {
        return { skipped: 'no matching release head taking repairs' };
      }
      const claimed = new Set(active?.claimed_reds || []);
      if (release && active.head !== base) {
        // A run of an older head can still be reporting. Its claimed members
        // have already reached this release; only new names go to its current head.
        members = members.filter(({ file }) => !claimed.has(file) || !entries.some(entry => belongsToRelease(entry, active) && entry.file === file));
        if (!members.length) return { created: [], open: [], finished: [] };
        base = active.head;
      }
      const names = [...new Set(members.map(({ file }) => file))];
      if (!release && names.every((file) => claimed.has(file))) return { skipped: `all reds are claimed by ${active.branch}` };
      const created = []; const open = []; const finished = []; const stale = []; const staleMembers = [];
      const memberResults = [];
      const sameTarget = (entry) => release
        ? entry.release_branch === release && entry.release_started === active.row.started
        : !entry.release_branch;
      const details = [];
      for (const { file, command, check, suite } of members) {
        const failed = tests.filter(test => test.file === file);
        const explanation = explainRed({ file, tests: failed, command, check, suite, cut: cuts[file], output, first_red: firstReds[file] });
        const raw = failed[0]?.tap_diagnostic;
        // The mend target may have advanced while this run went on. Preserve
        // the measured head in the cause rather than claiming it ran the new tree.
        if (measuredHead !== base) explanation.measured_head = measuredHead;
        // A check member is once-only on its key in any state: a finished one is returned, never made again.
        const pending = entries.find((entry) => sameTarget(entry) && entry.file === file &&
          (check || !FINISHED.includes(entry.state) || (release && entry.base === base)));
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
          details.push(redDetail(file, base, origin, { ...explanation, ...(pending.first_red ? { first_red: pending.first_red } : {}) }));
          const done = FINISHED.includes(pending.state);
          (done ? finished : open).push(pending.id);
          memberResults.push({ file, id: pending.id, status: done ? 'finished' : 'open' });
          continue;
        }
        const latest = entries.findLast((entry) => sameTarget(entry) && entry.file === file);
        if (!check && latest?.state === 'landed' && latest.landed_commit && contains) {
          let includesRepair = null;
          try { includesRepair = contains(latest.landed_commit, base); } catch { /* unknown ancestry opens a fresh entry */ }
          if (includesRepair === false) {
            details.push(redDetail(file, base, origin, explanation));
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
          ...(release ? { release_branch: release, release_started: active.row.started } : {}),
          ...(command ? { command } : {}),
          ...(suite ? { suite: { name: suite.name, exit: suite.exit ?? null, verdict: [...(suite.verdict || [])], output_path: suite.output_path || null, sha: suite.sha || null } } : {}),
          ...(check ? { check: { part: check.part, why: check.why, sha: check.sha, started: check.started, verdict: check.verdict, taken_back: Boolean(check.taken_back),
            ...(check.output_path ? { output_path: check.output_path } : {}) } } : {}),
          finder: check?.finder || finder || (pr ? `round of ${repo}#${pr}` : 'the full run'),
          state: 'queued', failures: 0, created: now().toISOString() });
        details.push(redDetail(file, base, origin, explanation));
        created.push(id);
        memberResults.push({ file, id, status: 'created' });
      }
      if (release) {
        const measuring = early && active.activity?.kind === 'measurement' && active.activity.head === active.head;
        const nextState = measuring ? active.state : 'red';
        const reds = [...new Set([...(active.reds || []), ...names])];
        const previousDetails = (active.red_details || []).filter(row => !tests.some(test => test.file && test.file !== row.member &&
          (test.name === row.member || test.name?.startsWith(row.member + ' › '))));
        const red_details = mergeRedDetails(previousDetails, details);
        if (active.state !== nextState || JSON.stringify(red_details) !== JSON.stringify(active.red_details) ||
            reds.length !== active.reds.length || names.some(file => !claimed.has(file))) writeRelease(state.root, { ...active, state: nextState, state_at: active.state === nextState ? active.state_at : now().toISOString(),
          reds, red_details, claimed_reds: [...new Set([...claimed, ...names])] }, state.write);
      }
      // `finished`: check members already made and since landed or dropped (a check member is once-only, in any state).
      return { created, open, ...(checks.length || release ? { finished } : {}), stale, ...(stale.length ? { stale_members: staleMembers } : {}),
        ...(withMembers ? { member_results: memberResults } : {}) };
    });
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
    if (repo === 'memoro') {
      const active = openRelease(state.root || workRoot(), state.read);
      if (active?.head === entry.base && active.red_details?.some(row => row.member === entry.file && row.head === entry.base)) {
        const first_red = entry.first_red;
        const improve = old => !old || (old.kind !== 'at' && first_red.kind === 'at');
        for (const related of entries) if (belongsToRelease(related, active) && related.base === active.head && related.file === entry.file && improve(related.first_red)) {
          related.first_red = first_red;
          related.explanation = explanationOf(related);
        }
        const red_details = active.red_details.map(row => row.member === entry.file && improve(row.explanation.first_red)
          ? { ...row, explanation: { ...row.explanation, first_red } } : row);
        writeRelease(state.root || workRoot(), { ...active, red_details }, state.write);
      }
    }
    return true;
  });
}

export function belongsToRelease(entry, release) {
  return Boolean(release && entry.release_branch === release.branch && entry.release_started === release.row.started);
}

export function endReleaseMends({ release, reason, ...options }) {
  return updateMainMends({ repo: 'memoro', ...options }, (entries) => {
    for (const entry of entries) if (belongsToRelease(entry, release) && !FINISHED.includes(entry.state)) {
      Object.assign(entry, { state: 'dropped', reason });
    }
  });
}

/** The key of a check member: one per red part of one release's check. */
export const checkMemberKey = (part, started) => `check:${part}@${started}`;

/** The batch identity survives retries, new requests never join a used branch. */
export function mainMendBranch(repo, entries) {
  return entries[0].branch || `mend/main-${repo}-${createHash('sha256').update(entries.map((entry) => entry.id).sort().join('\n')).digest('hex').slice(0, 12)}`;
}

/** Two attempts; a third is held for Martin, with the most recent session evidence. */
export function failMainMend(entry, reason) {
  entry.failures = (entry.failures || 0) + 1;
  entry.state = entry.failures >= 2 ? 'Martin' : 'queued';
  entry.reason = reason;
}

/** mc publish records ownership BEFORE queueing: a fast merger may finish before the session. */
export function publishMainMend({ repo, branch, pr, ...state }) {
  if (!branch?.startsWith(`mend/main-${repo}-`)) return;
  return updateMainMends({ ...state, repo }, (entries) => {
    for (const entry of entries) if (entry.branch === branch && entry.state === 'running') {
      entry.pr = Number(pr); entry.state = 'published';
    }
  });
}

/** Transient requeues are handled by the merger, not counted as failed attempts. */
export function answerMainMend({ repo, pr, landed, reason, commit = null, baseBranch = null, final = false, now = () => new Date(), root = workRoot(), ...options }) {
  const state = { ...options, root };
  return updateMainMends({ ...state, repo }, (entries) => {
    const answered = entries.filter((entry) => entry.pr === Number(pr) && ['published', 'running'].includes(entry.state));
    const release = answered.some((entry) => entry.release_branch) ? openRelease(root, state.read) : null;
    const repair = answered.find((entry) => belongsToRelease(entry, release));
    // Write this first: recovery may hear about the same squash again, but it
    // must not miss the new head or move it backwards on an already noted PR.
    if (repair && landed && baseBranch === repair.release_branch && commit && !release.repairs.includes(Number(pr))) {
      writeRelease(state.root, { ...release, head: commit, state: 'measuring', state_at: now().toISOString(),
        previous_reds: [...new Set([...(release.previous_reds || []), ...(release.reds || []),
          ...entries.filter(entry => belongsToRelease(entry, release) && entry.base === release.head).map(entry => entry.file)])],
        sweep: null, reds: [], red_details: [], repairs: [...release.repairs, Number(pr)] }, state.write);
    }
    for (const entry of answered) {
      if (landed && (!entry.release_branch || baseBranch === entry.release_branch)) { entry.state = 'landed'; if (commit) entry.landed_commit = commit; }
      else if (final) { entry.state = 'dropped'; entry.reason = reason; }
      else failMainMend(entry, reason);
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

/** What a `check:` member asks of its session, in its own words (the mend role's main-red section says how it is proved). */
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

export function mainMendPrompt({ repo, entries, branch, worktree, history = [], root = mcHome(), exists = () => false }) {
  const release = entries[0].release_branch;
  const baseFlag = release ? ` --base ${release}` : '';
  const subject = release ? "the release's red" : "main's red";
  const scope = release ? `mc gate --base origin/${release}` : 'bare mc gate';
  const files = entries.filter(entry => !entry.command && !entry.check && !entry.suite).map(entry => entry.file);
  const checks = [
    ...(files.length ? [`mc gate --fresh ${files.join(' ')}`] : []),
    ...entries.filter(entry => entry.command).map(entry => `mc gate --fresh --command ${entry.command.id || entry.command.packageScript}`),
  ];
  const proof = checks.length
    ? `Prove ${checks.join(' and ')} GREEN (none of these checks SETTLED), then ${scope}.`
    : `Prove the repair with mc gate on the files you changed (none of these checks SETTLED), then ${scope}.`;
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
  return `You are a main-red mend session, headless, with no goal. Work in ${worktree} on ${branch}.\n` +
    `Repair ${subject} in ${repo}, found by ${entries[0].finder}. Read the main-red section of your mend role; write no GOAL.json, LOG.md or proposal.\n` +
    (release ? `Your base is origin/${release}, not main. Do not merge main or change the release's take-back reading.\n` : '') +
    entries.map(memberText).join('\n') +
    `\nRead where each assertion failed before you run anything. A red that is green alone at the same commit is not ended as unreproducible: when the recorded failure names a missing executable, browser, library or service, classify it as the main-red section says; otherwise the test depends on load, timing or order, and the repair is to the test or the code it exposes.\n` +
    `\nPrevious outcome: ${entries[0].reason || 'first attempt'}; session log: ${entries[0].session_log || 'none'}.\n` +
    answersOf(entries) +
    `${proof} No wide selection is required for landing. Commit and mc publish${baseFlag} --title "Repair ${subject}: ${entries.map((entry) => entry.file).join(', ')}" --body-file <file in MC_SCRATCH>. The body records cause and gate evidence. End after publication; the runner records the outcome. Another red member is not yours.`;
}

/** Status readers retain unreadable-state evidence instead of calling it an empty queue. */
export function mainMendReading({ repo, ...state }) {
  try { return { entries: readMainMends({ repo, ...state }).filter((entry) => !FINISHED.includes(entry.state)), error: null }; }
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
