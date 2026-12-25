/**
 * The runner's pass over the repairs on `production`: stop what belongs to a
 * move or deploy that has ended, close what was dropped, and bring
 * `production`'s head back into main's history through one merge-commit pull
 * request. Every step is written before the next is asked of GitHub, so a
 * restart or an unreachable GitHub only defers it to the next pass.
 */
import { randomUUID } from 'node:crypto';
import { FINISHED, landOnProduction, readMainMends, updateMainMends } from './main-repair.js';
import { dequeue, mergesPath, parseQueue } from './merge-queue.js';
import { PRODUCTION_BRANCH, PRODUCTION_REPO } from './production-name.js';
import { backBranch, readProductionRepairs, recordName, updateProductionRepairs } from './production-repair.js';
import { explainRed } from './red-explanation.js';

export function settleProductionRepairs(deps) {
  const { root, read, write, lock, say } = deps;
  const state = { root, read, write, lock };
  const mends = () => readMainMends({ ...state, repo: PRODUCTION_REPO });
  try {
    const value = readProductionRepairs(state);
    if (!value.records.length && !value.backs.length) return;
    stopEnded(deps, state, mends, value);
    closeDropped(deps, state, mends);
    openBacks(deps, state, mends);
    followBacks(deps, state, mends);
  } catch (error) { say(`${PRODUCTION_REPO}: the repairs on ${PRODUCTION_BRANCH} could not be settled — ${error.message}`); }
}

const answer = (result) => { try { return JSON.parse(result.stdout); } catch { return null; } };
const viewPr = (deps, pr) => {
  const seen = deps.gh(deps.repoPath, ['pr', 'view', String(pr), '--json', 'state,mergeCommit']);
  return seen.ok ? answer(seen) : null;
};

/** A repair still under way when its move or deploy ends is stopped; one GitHub has merged is landed. */
function stopEnded(deps, state, mends, value) {
  const over = (entry) => {
    const record = value.records.find((one) => one.id === entry.production);
    return !record || record.ended ? { record } : null;
  };
  const unfinished = mends().filter((entry) => entry.production && !FINISHED.includes(entry.state) && over(entry));
  if (!unfinished.length) return;
  const merged = new Map();
  for (const pr of new Set(unfinished.map((entry) => entry.pr).filter(Boolean))) {
    const seen = viewPr(deps, pr);
    if (seen?.state === 'MERGED') merged.set(pr, seen.mergeCommit?.oid || null);
  }
  const stopped = updateMainMends({ ...state, repo: PRODUCTION_REPO }, (entries) => {
    const due = entries.filter((entry) => unfinished.some((one) => one.id === entry.id) && !FINISHED.includes(entry.state));
    for (const [pr, commit] of merged) {
      const landed = due.filter((entry) => entry.pr === pr);
      if (landed.length) landOnProduction(state, landed, pr, commit, deps.now);
    }
    return due.filter((entry) => !merged.has(entry.pr)).map((entry) => {
      const running = entry.state === 'running';
      const { record } = over(entry);
      entry.state = 'dropped';
      entry.reason = `the ${record?.kind || 'move'} ended`;
      return { file: entry.file, owner: running ? entry.owner : null, kind: record?.kind || 'move' };
    });
  });
  const owners = new Set(stopped.map((one) => one.owner).filter(Boolean));
  for (const session of owners.size ? deps.sessions() : []) {
    if (!owners.has(session?.name) || !session.session_pid) continue;
    try { deps.kill(session.session_pid, 'SIGTERM'); } catch { /* already gone */ }
  }
  for (const one of stopped) deps.say(`mc: ${one.file} was still red when the ${one.kind} ended — the next ${one.kind} finds it`);
}

/** A dropped repair leaves no open pull request and no row in the merger's queue. */
function closeDropped(deps, state, mends) {
  const open = mends().filter((entry) => entry.production && entry.state === 'dropped' && !entry.pr_closed && (entry.pr || entry.branch));
  for (const branch of new Set(open.map((entry) => entry.branch))) {
    const batch = open.filter((entry) => entry.branch === branch);
    let pr = batch.find((entry) => entry.pr)?.pr || null;
    if (!pr) {
      const listed = deps.gh(deps.repoPath, ['pr', 'list', '--head', branch, '--state', 'open', '--json', 'number']);
      const rows = listed.ok ? answer(listed) : null;
      if (!rows) continue;
      pr = rows[0]?.number || null;
    }
    let seen = pr ? viewPr(deps, pr) : null;
    if (pr && !seen) continue;
    if (seen?.state === 'OPEN') {
      deps.gh(deps.repoPath, ['pr', 'close', String(pr), '--comment', `Closed by mc: ${batch[0].reason}`]);
      seen = viewPr(deps, pr);
      if (!seen || seen.state === 'OPEN') { deps.say(`${PRODUCTION_REPO}#${pr}: the dropped repair's pull request could not be closed — tried again at the next pass`); continue; }
    }
    if (pr) dequeueRows(state, pr);
    updateMainMends({ ...state, repo: PRODUCTION_REPO }, (entries) => {
      const rows = entries.filter((entry) => batch.some((one) => one.id === entry.id));
      for (const entry of rows) { entry.pr_closed = true; if (pr) entry.pr = pr; }
      // Merged before it could be closed: it is on production, so the way back carries it.
      if (seen?.state === 'MERGED') landOnProduction(state, rows, pr, seen.mergeCommit?.oid || null, deps.now);
    });
  }
}

function dequeueRows({ root, read, write, lock }, pr) {
  lock(root, () => {
    const queue = parseQueue(read(mergesPath(root)));
    const left = dequeue(queue, { repo: PRODUCTION_REPO, pr });
    if (left.length !== queue.length) write(mergesPath(root), left);
  }, { name: 'merges', strict: true });
}

const inMain = (deps, head) => deps.git(deps.repoPath, ['merge-base', '--is-ancestor', head, 'origin/main']).ok;
const fetched = (deps) => {
  const result = deps.git(deps.repoPath, ['fetch', '--quiet', 'origin']);
  if (!result.ok) deps.say(`${PRODUCTION_REPO}: the way back from ${PRODUCTION_BRANCH} waits — git fetch failed`);
  return result.ok;
};

/** One way back per `production` head, for every ended record whose repairs are not yet covered by one. */
function openBacks(deps, state, mends) {
  const entries = mends();
  const due = readProductionRepairs(state).records.filter((record) => record.ended && record.repairs.length > (record.returned || 0) &&
    !entries.some((entry) => entry.production === record.id && !FINISHED.includes(entry.state)));
  if (!due.length || !fetched(deps)) return;
  const resolved = deps.git(deps.repoPath, ['rev-parse', `origin/${PRODUCTION_BRANCH}`]);
  const head = resolved.ok ? resolved.stdout.trim() : '';
  if (!head) return;
  const already = inMain(deps, head);
  updateProductionRepairs(state, (value) => {
    const records = value.records.filter((record) => due.some((one) => one.id === record.id));
    for (const record of records) record.returned = due.find((one) => one.id === record.id).repairs.length;
    if (already || !records.length || value.backs.some((back) => back.head === head)) return;
    value.backs.push({ head, branch: backBranch(head), move: recordName(records.at(-1), { date: true }),
      repairs: records.flatMap((record) => record.repairs.map((repair) => repair.pr)), pr: null, state: 'open', since: deps.now().toISOString() });
  });
}

/** Each way back that is not in main's history: its pull request, its place in the queue and its mend. */
function followBacks(deps, state, mends) {
  const open = readProductionRepairs(state).backs.filter((back) => back.state !== 'landed');
  if (!open.length || !fetched(deps)) return;
  for (const back of open) {
    const mine = () => mends().filter((entry) => entry.back === back.head && !FINISHED.includes(entry.state));
    const note = (change) => updateProductionRepairs(state, (value) => change(value.backs.find((one) => one.head === back.head)));
    // Only production's head in main's history counts: a squashed landing leaves production unable to move.
    if (inMain(deps, back.head)) {
      if (mine().length) updateMainMends({ ...state, repo: PRODUCTION_REPO }, (entries) => {
        for (const entry of entries) if (entry.back === back.head) entry.state = 'landed';
      });
      note((row) => { row.state = 'landed'; });
      continue;
    }
    if (!back.pr) {
      const pr = openPr(deps, back);
      if (!pr) continue;
      note((row) => { row.pr = pr; });
      back.pr = pr;
      if (mine().length) updateMainMends({ ...state, repo: PRODUCTION_REPO }, (entries) => {
        for (const entry of entries) if (entry.back === back.head && !FINISHED.includes(entry.state)) entry.pr = pr;
      });
      deps.say(`mc: the repairs go back to main through ${PRODUCTION_REPO}#${pr} (a merge commit)`);
    }
    const seen = viewPr(deps, back.pr);
    if (!seen) continue;
    const mend = mine()[0];
    if (seen.state !== 'OPEN') {
      // Closed, or squashed: opened again, unless the desk holds it.
      if (mend?.state !== 'Martin') note((row) => { row.pr = null; });
      continue;
    }
    // A mend queued, running or held owns the pull request; a published one is the merger's to answer.
    if (mend) continue;
    const job = deps.pendingMerges(deps.root).find((one) => one.repo === PRODUCTION_REPO && Number(one.pr) === back.pr);
    if (!job) {
      try { deps.queueMerge({ root: deps.root, repo: PRODUCTION_REPO, repoPath: deps.repoPath, pr: back.pr, branch: back.branch, holder: { name: 'the way back' }, now: deps.now() }); }
      catch (error) { deps.say(`${PRODUCTION_REPO}#${back.pr}: the way back could not be queued — ${error.message}`); }
    } else if (job.state === 'red') {
      const file = `way-back:${back.head.slice(0, 12)}`;
      updateMainMends({ ...state, repo: PRODUCTION_REPO }, (entries) => {
        entries.push({ id: randomUUID(), file, tests: [], base: back.head, back: back.head, move: back.move, branch: back.branch, pr: back.pr,
          origin: 'full', explanation: explainRed({ file, tests: [] }), finder: `round of ${PRODUCTION_REPO}#${back.pr}`,
          reason: job.reason || 'the round said nothing', state: 'queued', failures: 0, created: deps.now().toISOString() });
      });
    }
  }
}

/** The branch cut at `production`'s head, pushed, and its pull request against main, found or made. */
function openPr(deps, back) {
  const failed = (what, result) => { deps.say(`${PRODUCTION_REPO}: the way back waits — ${what} failed: ${String(result.stderr || '').trim() || 'no answer'}`); return null; };
  const remote = deps.git(deps.repoPath, ['ls-remote', '--heads', 'origin', back.branch]);
  if (!remote.ok) return failed('git ls-remote', remote);
  if (!remote.stdout.trim()) {
    const pushed = deps.git(deps.repoPath, ['push', 'origin', `${back.head}:refs/heads/${back.branch}`]);
    if (!pushed.ok) return failed('git push', pushed);
  }
  const listed = deps.gh(deps.repoPath, ['pr', 'list', '--head', back.branch, '--base', 'main', '--state', 'open', '--json', 'number']);
  const rows = listed.ok ? answer(listed) : null;
  if (!rows) return failed('gh pr list', listed);
  if (rows[0]?.number) return Number(rows[0].number);
  const made = deps.gh(deps.repoPath, ['pr', 'create', '--base', 'main', '--head', back.branch,
    '--title', `The repairs of ${back.move} go back to main`,
    '--body', `Repairs landed on ${PRODUCTION_BRANCH}: ${back.repairs.map((pr) => `#${pr}`).join(', ')}.\n\nMerged with a merge commit, so that ${PRODUCTION_BRANCH}'s head becomes part of main. Never squash it.`]);
  const number = /\/pull\/(\d+)/u.exec(made.stdout || '')?.[1];
  return made.ok && number ? Number(number) : failed('gh pr create', made);
}
