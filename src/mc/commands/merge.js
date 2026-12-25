/**
 * `mc merge <repo> <pr>` — the one door through which a pull request lands.
 *
 * Without a flag it is the gate round that `mc repo merge` used to be
 * (repo.js still owns that code path; only the name moved). `--docs` lands a
 * documentation-only pull request once the tests that read documents are green — see docs-merge.js — and
 * a pull request GitHub lists as documents only is routed there without the
 * flag, landing in the call instead of queueing.
 *
 * `--admin` is Martin's alone: it lands one pull request past the gate, with
 * GitHub's admin override and no round, and books it (`runAdmin`).
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

import { writeJsonAtomic } from '../atomic-write.js';
import { runTool } from '../child-async.js';
import { docsMergeLines, docsOnly, prFiles, runDocsMerge } from '../docs-merge.js';
import { dequeue, mergesPath, parseQueue } from '../merge-queue.js';
import { beforeMergeLine, FINISHED, goalReferences, goalsBeforeMerge, programsGoals } from '../goals.js';
import { repairPrBinding } from '../repair-delivery.js';
import { NO_PULLS, takesNoPulls } from '../production-name.js';
import { isBackBranch } from '../production-repair.js';
import { programsHome, workRoot } from '../paths.js';
import { dropPr } from '../page-cache.js';
import { realLock } from '../runner-lock.js';
import { WATCH_TIMEOUT_MIN, followMerge } from '../merge-watch.js';
import { recordRound } from '../repo-round-log.js';
import { currentHolder } from '../work-identity.js';
import { scanArgs } from './flags.js';
import { gate, parseMergeArgs, resolveRepoPath } from './repo.js';
import { repoNameOf } from '../repos.js';
import { commandUsage } from '../command-help.js';

export async function run(argv, deps = {}) {
  const stdout = deps.stdout || process.stdout;
  const stderr = deps.stderr || process.stderr;
  // No repository can be called `watch` in `mc repo status`, so the word is free.
  if (argv[0] === 'watch') return runWatch(argv.slice(1), { stdout, stderr, ...deps });
  const opts = parseMergeArgs(argv, { docs: true, watch: true, admin: true });
  if (opts.error) {
    stderr.write(`mc: ${opts.error}\n`);
    stderr.write(usage());
    return 2;
  }
  // Before every other door: no criteria, no docs routing, no queue.
  if (opts.admin) return runAdmin(opts, { stdout, stderr, ...deps });
  // A goal's pull request reaches the merger, or lands, only in stage merge
  // (mc-goals.md, What a goal does not have): refused here, for every caller,
  // before the gate, the docs landing and the documents-only route.
  if (!opts.check) {
    const held = await goalBeforeMerge(opts, deps);
    if (held) {
      stderr.write(`mc: ${held.pr == null ? '' : `#${held.pr}: `}${beforeMergeLine(held.item)} — nothing was queued or landed\n`);
      return 1;
    }
  }
  // `--check` was the measurement wearing the merge verb's clothes. It still
  // works, and it says where the measurement lives now: a person asking "is
  // this red?" should not have to find it under the verb for landing things.
  if (opts.check && !opts.docs) stderr.write('mc: --check is now mc test <repo> <pr> — same round, running it\n');
  if (!opts.docs && (opts.check || opts.prs)) return (deps.gate || gate)(opts, { ...deps, stdout, stderr });

  if (opts.prs) { stderr.write('mc: --docs lands one pull request at a time\n'); return 2; }
  if (opts.check) { stderr.write('mc: --docs has nothing to check — it is the gate or it is documentation\n'); return 2; }
  const repoPath = await (deps.resolveRepoPath || resolveRepoPath)(opts.repo);
  if (!repoPath) {
    stderr.write(`mc: no repository called "${opts.repo}" — mc repo status lists the ones mc can see\n`);
    return 1;
  }
  // A pull request whose every file GitHub lists is a document under docs/
  // has no suite to run: its tests that read documents run first, and it lands as --docs would, in this call when they are green. Anything
  // else — gh could not say, one file outside docs/, a script — goes to the
  // merger as before.
  if (!opts.docs) {
    const files = (deps.prFiles || prFiles)(opts.pr, { repoPath, gh: deps.gh });
    if (!docsOnly(files)) return (deps.gate || gate)(opts, { ...deps, stdout, stderr, resolveRepo: async () => repoPath });
    stderr.write(`mc: #${opts.pr} changes only documents under docs/ (${files.length} file${files.length === 1 ? '' : 's'}, no script) — landing it as mc merge --docs, now, after the tests that read documents\n`);
  }
  const report = await (deps.runDocsMerge || runDocsMerge)({ repoPath, pr: opts.pr, gh: deps.gh,
    beforeMerge: repairDoor(repoPath, opts.pr, deps),
    measure: deps.measure, onProgress: (m) => stderr.write(`mc: ${m}\n`) });
  // The body is not kept in the round log.
  delete report.body;
  report.holder = currentHolder();
  recordRound(report, { mode: 'docs' });
  if (opts.json) { stdout.write(`${JSON.stringify(report, null, 2)}\n`); return report.ok ? 0 : 1; }
  for (const line of docsMergeLines(report)) stdout.write(`${line}\n`);
  return report.ok ? 0 : 1;
}

/** Hold the decision made before measurement, and re-read it before the squash. */
function repairDoor(repoPath, pr, deps) {
  const env = deps.env || process.env;
  let selected;
  return ({ branch, head }) => {
    const goals = deps.goalsOf ? deps.goalsOf() : goalReferences({ home: programsHome(env) });
    const revision = selected?.revision ?? env.MC_REPAIR_REVISION ?? undefined;
    const binding = repairPrBinding({ goals, repo: repoNameOf(repoPath), pr, branch, revision, read: deps.read });
    if (binding?.problem) return binding.problem;
    if (binding && binding.sha !== head) return 'the pull request is not at its authorized repair head';
    if (selected !== undefined && (selected?.revision !== binding?.revision || selected?.sha !== binding?.sha)) {
      return 'the repair merge handoff changed before landing';
    }
    selected = binding;
    return null;
  };
}

/**
 * The first pull request `opts` names that a goal before stage merge carries,
 * as `{ pr, item }` (`goalsBeforeMerge`), or null. The goals come from
 * `deps.goalsOf` (injected) or the programmes' own; a pull request not
 * registered on its goal is found by its head branch, which `gh` answers.
 * Nothing else is asked while no goal is open.
 */
async function goalBeforeMerge(opts, deps) {
  const numbers = opts.prs || (opts.pr == null ? [] : [opts.pr]);
  if (!numbers.length) return null;
  let goals;
  try { goals = deps.goalsOf ? deps.goalsOf() : programsGoals({ home: programsHome(deps.env || process.env) }); } catch { return null; }
  goals = goals.filter((goal) => goal.problems?.length || !FINISHED.includes(goal.stage));
  if (!goals.length) return null;
  const repoPath = await (deps.resolveRepoPath || resolveRepoPath)(opts.repo);
  const repo = repoPath ? repoNameOf(repoPath) : opts.repo;
  const gh = deps.gh || ((args, options) => spawnSync('gh', args, { cwd: options?.cwd, encoding: 'utf8' }));
  for (const pr of numbers) {
    let held = goalsBeforeMerge(goals, repo, pr);
    if (!held.length && repoPath) {
      let head = null;
      try {
        const answer = await gh(['pr', 'view', String(pr), '--json', 'headRefName'], { cwd: repoPath });
        if (answer && (answer.status === 0 || answer.ok === true)) head = JSON.parse(answer.stdout)?.headRefName || null;
      } catch { head = null; }
      if (head) held = goalsBeforeMerge(goals, repo, pr, head);
    }
    if (held.length) return { pr, item: held[0] };
  }
  return null;
}

/**
 * `mc merge <repo> <pr> --admin` — Martin's landing past the gate. A session
 * runs it only on his word. GitHub's admin override squashes the pull request
 * pinned to the head read here, and no round is formed. A round in flight on
 * it is the merger's to stop: its watch (`watchSubject`, merger.js) answers a
 * `landing` entry within a minute, so this never touches a round itself.
 *
 * Booked as the merger books a landing: the queue entry goes (a `landing` one
 * stays for that watch), the page drops the row, and the round log says
 * `admin`.
 */
async function runAdmin(opts, { stdout, stderr, ...deps }) {
  const repoPath = await (deps.resolveRepoPath || resolveRepoPath)(opts.repo);
  if (!repoPath) {
    stderr.write(`mc: no repository called "${opts.repo}" — mc repo status lists the ones mc can see\n`);
    return 1;
  }
  const gh = deps.gh || ((args) => runTool('gh', args, { cwd: repoPath }));
  const number = String(opts.pr);
  const view = ghJson(await gh(['pr', 'view', number, '--json', 'number,title,state,headRefOid,headRefName,baseRefName,body,mergeCommit']));
  if (!view) {
    stderr.write(`mc: gh could not read #${opts.pr}\n`);
    return 1;
  }
  if (takesNoPulls(repoNameOf(repoPath), view.baseRefName)) { stderr.write(`${NO_PULLS}\n`); return 2; }
  if (view.state !== 'OPEN' && view.state !== 'MERGED') {
    stderr.write(`mc: #${opts.pr} is closed, not merged — nothing to land\n`);
    return 1;
  }
  const problem = repairDoor(repoPath, opts.pr, deps)({ branch: view.headRefName, head: view.headRefOid });
  if (problem) { stderr.write(`mc: #${opts.pr}: ${problem} — nothing was merged or booked\n`); return 1; }
  let sha = view.mergeCommit?.oid || null;
  // The way back from production is merged with a merge commit, so that production's head is in main's history.
  const wayBack = isBackBranch(view.headRefName);
  if (view.state === 'MERGED') {
    stderr.write(`mc: #${opts.pr} was already merged as ${sha7(sha)} — booking it\n`);
  } else {
    // Pinned to the head read above: the squash lands that head and no other.
    if (!view.headRefOid) {
      stderr.write(`mc: gh could not read the head of #${opts.pr} — nothing merged\n`);
      return 1;
    }
    const merged = await gh(['pr', 'merge', number, wayBack ? '--merge' : '--squash', '--admin', '--subject', `${view.title} (#${view.number ?? opts.pr})`, '--match-head-commit', view.headRefOid]);
    const after = ghJson(await gh(['pr', 'view', number, '--json', 'state,mergeCommit']));
    // A read-back that failed is no answer either way: nothing is claimed.
    if (!after) {
      stderr.write(`mc: whether #${opts.pr} merged is UNKNOWN — gh could not read it back; check with gh pr view ${opts.pr}\n`);
      return 1;
    }
    if (after.state !== 'MERGED') {
      const last = String(merged?.stderr || '').trim().split('\n').pop();
      stderr.write(`mc: NOT merged — ${last || `gh could not merge #${opts.pr}`}\n`);
      return 1;
    }
    sha = after.mergeCommit?.oid || null;
  }

  // The queue, under the runner lock, as the merger writes it. The entry
  // is this pull request in this repository; `landing` is the merger's to answer.
  const root = deps.root || workRoot(deps.env || process.env);
  const io = { read: deps.read, write: deps.writeJson, lock: deps.lock };
  for (const key of Object.keys(io)) if (io[key] === undefined) delete io[key];
  const queuePath = mergesPath(root);
  const readText = (path) => { try { return readFileSync(path, 'utf8'); } catch { return null; } };
  const writeQueue = io.write || ((path, value) => writeJsonAtomic(path, value, { mode: 0o644 }));
  let entry = null;
  let queue = 'none';
  (io.lock || realLock)(root, () => {
    const entries = parseQueue((io.read || readText)(queuePath));
    entry = entries.find((item) => item.pr === opts.pr && (item.repo_path === repoPath || item.repo === repoNameOf(repoPath))) || null;
    if (!entry) return;
    if (entry.state === 'landing') { queue = 'landing'; return; }
    writeQueue(queuePath, dequeue(entries, { repo: entry.repo, pr: opts.pr }));
    queue = 'removed';
  }, { name: 'merges' });

  // The page drops the row at once; a page that cannot be written costs nothing.
  try { dropPr({ root, repo: repoNameOf(repoPath), number: opts.pr }); } catch { /* the page catches up on its own */ }

  const now = deps.now ? deps.now() : new Date();
  recordRound({ repo: repoPath, pr: { number: opts.pr }, ok: true, merged: true, merge_commit: sha, stopped_at: null, reason: null, holder: currentHolder(), started_at: now.toISOString() }, { mode: 'admin' });

  if (opts.json) {
    stdout.write(`${JSON.stringify({ ok: true, merged: true, merge_commit: sha, merged_into: view.baseRefName, queue }, null, 2)}\n`);
    return 0;
  }
  stdout.write(`mc: merged #${opts.pr} into ${view.baseRefName} as ${sha7(sha)} (${wayBack ? 'merge commit' : 'squash'}, --admin: no gate round)\n`);
  if (queue === 'landing') stdout.write(`mc: #${opts.pr} is landing in the merger's queue — the merger's round for it stops within a minute and books it\n`);
  return 0;
}

/** The JSON of a `gh` answer that succeeded, or null: an answer that failed is no answer. */
function ghJson(answer) {
  if (!answer || answer.status !== 0) return null;
  try { return JSON.parse(answer.stdout); } catch { return null; }
}

/** The short commit a line names, or nothing when there is none. */
const sha7 = (sha) => String(sha || '').slice(0, 7);

/** `mc merge watch <repo> <pr> [--timeout <min>] [--json]` — the arguments. */
export function parseWatchArgs(argv) {
  const scanned = scanArgs(argv, { booleans: ['--json'], strictValues: ['--timeout'] });
  const opts = { repo: null, pr: null, json: scanned.flags.json, timeoutMs: WATCH_TIMEOUT_MIN * 60_000 };
  if (scanned.error) return { ...opts, error: scanned.error };
  const [repo, number, ...rest] = scanned.positional;
  if (!repo) return { ...opts, error: 'which repository? mc merge watch <repo> <pr>' };
  if (number == null) return { ...opts, error: 'which pull request? mc merge watch <repo> <pr>' };
  if (rest.length) return { ...opts, error: 'mc merge watch follows one pull request — one call per pull request' };
  const pr = String(number).replace(/^#/u, '');
  if (!/^\d+$/u.test(pr)) return { ...opts, error: `"${number}" is not a pull request number` };
  if (scanned.flags.timeout !== null) {
    const minutes = Number(scanned.flags.timeout);
    if (!Number.isFinite(minutes) || minutes <= 0) return { ...opts, error: '--timeout needs a number of minutes' };
    opts.timeoutMs = Math.round(minutes * 60_000);
  }
  return { ...opts, repo, pr: Number(pr) };
}

async function runWatch(argv, { stdout, stderr, ...deps }) {
  const opts = parseWatchArgs(argv);
  if (opts.error) {
    stderr.write(`mc: ${opts.error}\n`);
    stderr.write(usage());
    return 2;
  }
  const repoPath = await (deps.resolveRepoPath || resolveRepoPath)(opts.repo);
  if (!repoPath) {
    stderr.write(`mc: no repository called "${opts.repo}" — mc repo status lists the ones mc can see\n`);
    return 2;
  }
  return followMerge({ repoPath, pr: opts.pr, timeoutMs: opts.timeoutMs, json: opts.json, stdout, deps });
}

export function usage() {
  return commandUsage('merge');
}
