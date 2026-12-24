/** Rule Y: classify local heads and preserve unlanded work before removing it. */
import { spawnSync } from 'node:child_process';
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { basename, join } from 'node:path';

import { BACKUP_REMOTE, configuredBackupRemote, gitTransport, scanBranchCommits } from './backup.js';
import { treeBytes } from './conversations.js';
import { run } from './git.js';
import { FINISHED, programsGoals } from './goals.js';
import { reposHome, programsHome, workRoot } from './paths.js';
import { projectSteps } from './project-convert.js';
import { GOAL_WORKTREE_LOCK, realLock } from './runner-lock.js';

const HEADS = 'refs/heads/';
const MAIN = 'refs/remotes/origin/main';
const AGE = 14 * 24 * 60 * 60 * 1000;
const DESK_LANDING_AGE = 3 * 24 * 60 * 60 * 1000;
const OID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u;
const REPO = /^[a-zA-Z0-9][a-zA-Z0-9._-]*\.git$/u;
const keep = (why) => ({ why });
const landed = (why) => ({ why, landed: true });
const reason = (error) => error?.message || String(error);
const readFailed = (error) => `read failed: ${reason(error)}`;

function lines(text) {
  return String(text).split('\n').filter(Boolean);
}

function git(cwd, args, statuses = [0], { write = false } = {}) {
  const result = run(cwd, args, { maxBuffer: 32 * 1024 * 1024, timeoutMs: 120_000 });
  if (result.error || !statuses.includes(result.status) || (!write && result.stderr?.trim())) {
    throw new Error(`git ${args[0]}: ${result.error?.code || lines(result.stderr || '').at(-1) || `exit ${result.status}`}`);
  }
  return result;
}

const output = (cwd, args) => git(cwd, args).stdout;
const ancestor = (cwd, tip, main) => git(cwd, ['merge-base', '--is-ancestor', tip, main], [0, 1]).status === 0;
const headRef = (ref) => typeof ref === 'string' && ref.startsWith(HEADS) && validBranch(ref.slice(HEADS.length));
const validBranch = (name) => typeof name === 'string' && !!name && !/[\u0000-\u0020\u007f~^:?*\[\\\ufffd]|\.\.|@\{|\/\/|^\/|(?:^|\/)\.|\.lock(?:\/|$)|[/.]$/u.test(name);

function directories(path, { hidden = false } = {}) {
  try {
    return readdirSync(path, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && (hidden || !entry.name.startsWith('.'))).map((entry) => entry.name).sort();
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

function optionalText(path) {
  try { return readFileSync(path, 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

function repositoryRoot(path) {
  const stat = lstatSync(path);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('not a regular repository directory');
  return `${stat.dev}:${stat.ino}`;
}

/** Branch targets are virtual paths: a packed head need not have a file at its path. */
export function outsideBranchRoots(path, repos) {
  const relative = typeof path === 'string' && path.startsWith(`${repos}/`) ? path.slice(repos.length + 1) : '';
  const [name, ...parts] = relative.split('/');
  if (!REPO.test(name) || !headRef(parts.join('/'))) return `not a head under ${repos}`;
  repositoryRoot(repos);
  repositoryRoot(join(repos, name));
  return null;
}

function heads(dir, merged) {
  const args = ['for-each-ref', '--format=%(refname)%09%(objectname)%09%(committerdate:unix)%09%(symref)'];
  if (merged) args.push(`--merged=${merged}`);
  args.push(HEADS);
  const seen = new Set();
  return lines(output(dir, args)).map((line) => {
    const [ref, tip, seconds, symref, extra] = line.split('\t');
    if (!headRef(ref) || !OID.test(tip) || seen.has(ref) || symref === undefined || extra !== undefined) throw new Error('ambiguous local heads');
    seen.add(ref);
    return { ref, tip, committed: seconds && /^\d+$/u.test(seconds) ? Number(seconds) * 1000 : NaN, symref };
  });
}

function worktreeInventory(dir) {
  const entries = [];
  const operations = new Set();
  const stanzas = output(dir, ['worktree', 'list', '--porcelain', '-z']).split('\0\0').filter(Boolean);
  if (!stanzas.length) throw new Error('missing worktree inventory');
  for (const stanza of stanzas) {
    const [path, ...fields] = stanza.split('\0');
    const branches = fields.filter((field) => field.startsWith('branch '));
    if (!path.startsWith('worktree ') || branches.length > 1 || (branches.length && !headRef(branches[0].slice(7))) ||
        (!branches.length && !fields.includes('bare') && !fields.includes('detached'))) throw new Error('ambiguous worktree inventory');
    if (!fields.includes('bare')) entries.push({
      checkout: path.slice(9), ref: branches[0]?.slice(7), head: fields.find((field) => field.startsWith('HEAD '))?.slice(5),
      unavailable: fields.some((field) => /^(?:locked|prunable)(?: |$)/u.test(field)),
    });
  }
  // A rebase or bisect can hold a branch while porcelain shows detached HEAD.
  const admin = join(dir, 'worktrees');
  for (const id of directories(admin, { hidden: true })) {
    const path = join(admin, id);
    for (const mode of ['rebase-merge', 'rebase-apply']) {
      const ref = optionalText(join(path, mode, 'head-name'))?.trimEnd();
      if (ref === undefined || ref === 'detached HEAD') continue;
      if (!headRef(ref)) throw new Error('ambiguous worktree rebase branch');
      operations.add(ref);
    }
    const bisect = optionalText(join(path, 'BISECT_START'))?.trimEnd();
    if (bisect && !OID.test(bisect)) {
      if (!validBranch(bisect)) throw new Error('ambiguous worktree bisect branch');
      operations.add(HEADS + bisect);
    }
    const updates = optionalText(join(path, 'rebase-merge', 'update-refs'));
    if (updates) {
      const records = lines(updates);
      if (records.length % 3) throw new Error('ambiguous pending rebase ref updates');
      for (let i = 0; i < records.length; i += 3) {
        if (!headRef(records[i]) || !OID.test(records[i + 1]) || !OID.test(records[i + 2])) throw new Error('ambiguous pending rebase ref update');
      operations.add(records[i]);
      }
    }
  }
  return { entries, operations };
}

function localHead(dir) {
  const result = git(dir, ['symbolic-ref', '-q', 'HEAD'], [0, 1]);
  if (result.status === 1) return null; // Detached bare HEAD.
  const ref = result.stdout.trim();
  if (!headRef(ref)) throw new Error('ambiguous repository HEAD');
  return ref;
}

function originDefault(dir) {
  const rows = lines(output(dir, ['ls-remote', '--symref', 'origin', 'HEAD', 'refs/heads/main']));
  const symbolic = rows.filter((row) => row.endsWith('\tHEAD') && row.startsWith('ref: '));
  const ref = symbolic[0]?.slice(5, -5);
  const tips = new Map();
  for (const row of rows.filter((line) => !line.startsWith('ref: '))) {
    const [tip, name, extra] = row.split('\t');
    if (!['HEAD', `${HEADS}main`].includes(name) || !OID.test(tip) || tips.has(name) || extra !== undefined) throw new Error('ambiguous origin ls-remote');
    tips.set(name, tip);
  }
  if (symbolic.length !== 1 || !headRef(ref) || !tips.has('HEAD') || !tips.has(`${HEADS}main`) ||
      (ref === `${HEADS}main` && tips.get('HEAD') !== tips.get(ref))) throw new Error('ambiguous origin default branch or main');
  return { ref, main: tips.get(`${HEADS}main`) };
}

const query = (openOnly) => `query($owner: String!, $name: String!, $endCursor: String) {
  repository(owner: $owner, name: $name) {
    pullRequests(first: 100, after: $endCursor, orderBy: {field: CREATED_AT, direction: ASC}${openOnly ? ', states: [OPEN]' : ''}) {
      totalCount
      nodes { number state headRefName headRefOid baseRefName mergedAt }
      pageInfo { hasNextPage endCursor }
    }
  }
}`;

function githubPulls(dir, { openOnly = false } = {}) {
  const url = output(dir, ['remote', 'get-url', 'origin']).trim();
  const repo = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+)\/([\w.-]+?)(?:\.git)?$/u.exec(url);
  if (!repo) throw new Error('origin does not identify a GitHub repository');
  const result = spawnSync('gh', ['api', '--hostname', 'github.com', 'graphql', '--paginate', '--slurp',
    '-f', `query=${query(openOnly)}`, '-f', `owner=${repo[1]}`, '-f', `name=${repo[2]}`],
  { cwd: dir, encoding: 'utf8', timeout: 480_000, maxBuffer: 24 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
  if (result.status !== 0 || result.error) throw new Error(`GitHub pull requests: ${result.error?.code || lines(result.stderr || '').at(-1) || `exit ${result.status}`}`);
  const pages = JSON.parse(result.stdout);
  if (!Array.isArray(pages) || !pages.length) throw new Error('missing GitHub pull request pages');
  const rows = [];
  for (const [i, page] of pages.entries()) {
    const pulls = page?.data?.repository?.pullRequests;
    if (page?.errors?.length || !Array.isArray(pulls?.nodes) || pulls.pageInfo?.hasNextPage !== (i < pages.length - 1)) {
      throw new Error('incomplete GitHub pull request inventory');
    }
    rows.push(...pulls.nodes);
    if (i === pages.length - 1 && pulls.totalCount !== rows.length) throw new Error('GitHub pull request count changed during the read');
  }
  return rows;
}

function pullIndex(rows) {
  if (!Array.isArray(rows)) throw new Error('unreadable GitHub pull requests');
  const open = new Set();
  const merged = new Map();
  const byNumber = new Map();
  for (const pr of rows) {
    if (!Number.isSafeInteger(pr?.number) || pr.number < 1 || byNumber.has(pr.number) ||
        !['OPEN', 'CLOSED', 'MERGED'].includes(pr.state) || !validBranch(pr.headRefName) ||
        (pr.state === 'MERGED' && (!OID.test(pr.headRefOid) || !validBranch(pr.baseRefName)))) {
      throw new Error('ambiguous GitHub pull requests');
    }
    const ref = HEADS + pr.headRefName;
    byNumber.set(pr.number, ref);
    if (pr.state === 'OPEN') open.add(ref);
    if (pr.state === 'MERGED' && pr.baseRefName === 'main' && (merged.get(pr.headRefOid)?.number || 0) < pr.number) {
      merged.set(pr.headRefOid, { number: pr.number, at: Date.parse(pr.mergedAt) });
    }
  }
  return { open, merged, byNumber };
}

/** A converted goal records its source project in LOG.md, not a branch in GOAL.json. */
function convertedBranch(goal) {
  const conversion = /^converted from project ([a-z0-9-]+)\/([a-z0-9-]+)(?:, step (\d+)| \(branch flow, steps [\d, ]+\)), phase /u
    .exec(goal.log[0]?.done || '');
  if (!conversion) return null;
  if (conversion[1] !== goal.programme) throw new Error('ambiguous converted goal owner');
  const dir = join(goal.dir, '..', '..', conversion[2]);
  const plan = JSON.parse(optionalText(join(dir, 'PLAN.json')));
  const state = JSON.parse(optionalText(join(dir, 'STATE.json')));
  if (!Array.isArray(plan?.steps)) throw new Error(`missing plan of converted goal ${goal.goal}`);
  const steps = projectSteps(plan, state);
  const step = conversion[3] ? steps[Number(conversion[3]) - 1] : [...steps].reverse().find((item) => item.branch);
  if (conversion[3] && !step) throw new Error(`missing step of converted goal ${goal.goal}`);
  return step?.branch ?? null;
}

function liveGoals(env) {
  const home = programsHome(env);
  const known = programsGoals({ home, list: directories, read: optionalText }).filter((goal) => !FINISHED.includes(goal.stage));
  // An unreadable record may own a non-canonical branch as well.
  const invalid = known.find((goal) => goal.problems.length);
  if (invalid) throw new Error(`unreadable goal ${invalid.programme}/${invalid.goal}`);
  return known;
}

function goalRefs(goals, name, pulls) {
  const refs = new Set();
  for (const goal of goals.filter((item) => item.repos.includes(name))) {
    refs.add(`${HEADS}goal/${goal.goal}`);
    const branch = convertedBranch(goal);
    if (branch) {
      if (!validBranch(branch)) throw new Error(`ambiguous branch of converted goal ${goal.goal}`);
      refs.add(HEADS + branch);
    }
    for (const { pr } of goal.prs.filter((item) => item.repo === name)) {
      const ref = pulls.byNumber.get(pr);
      if (!ref) throw new Error(`missing pull request #${pr} of live goal ${goal.goal}`);
      refs.add(ref);
    }
  }
  return refs;
}

function localHolds(dir, name, env, goals, pulls, inventory = worktreeInventory(dir)) {
  return { ...inventory, head: localHead(dir), goals: goalRefs(goals, name, pulls) };
}

function lastChange(dir, { ref, tip, committed }) {
  // Git can silently skip a corrupt last record and show an older entry or
  // nothing. Read the actual tail of the bare repository's file-backed log.
  const path = join(dir, 'logs', ref);
  let log;
  try {
    if (!lstatSync(path).isFile()) throw new Error('not a regular reflog');
    log = readFileSync(path, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    if (git(dir, ['reflog', 'exists', ref], [0, 1]).status === 0) throw new Error('reflog exists but its contents are unavailable');
    log = '';
  }
  // Only an absent or genuinely empty log has no activity to read.
  if (!log) {
    if (!Number.isFinite(committed)) throw new Error('missing commit date');
    return committed;
  }
  const last = log.slice(log.lastIndexOf('\n', log.length - 2) + 1, -1);
  const record = /^([0-9a-f]+) ([0-9a-f]+) [^<>\t\r\0]* <[^<>\t\r\0]*> (\d+) [+-]\d{4}(?:\t[^\r\0]*)?$/u.exec(last);
  const [, previous, current, seconds] = record ?? [];
  const at = Number(seconds) * 1000;
  if (!log.endsWith('\n') || previous?.length !== tip.length || current !== tip || !Number.isSafeInteger(at)) {
    throw new Error('ambiguous reflog tip or date');
  }
  return at;
}

function holdReason(ref, local, checkout) {
  if (local.operations.has(ref) || local.entries.some((item) => item.ref === ref && item.checkout !== checkout)) return 'worktree';
  if (local.head === ref) return 'repository HEAD';
  if (local.goals.has(ref)) return 'live goal';
  return null;
}

/** A branch's deletion verdict, before looking up or writing its archive. */
function branchVerdict(branch, { dir, local, pulls, mainAncestors, defaultRef, symrefs, now }) {
  const { ref, tip } = branch;
  const held = holdReason(ref, local, branch.checkout);
  if (held) return keep(held);
  if (ref === defaultRef || ref === `${HEADS}main`) return keep('default branch');
  if (pulls.open.has(ref)) return keep('open pull request');
  if (branch.symref || symrefs.has(ref)) return keep('symbolic ref');
  const pr = pulls.merged.get(tip);
  if (branch.checkout && pr) {
    if (!Number.isFinite(pr.at)) return keep('cannot establish pull request landing date');
    if (pr.at >= now - DESK_LANDING_AGE) return keep('landed within 3 days');
  }
  if (mainAncestors.get(ref) === tip) return landed('landed: ancestor of main');
  if (pr) return landed(`landed: merged as #${pr.number}`);
  const activity = lastChange(dir, branch);
  return activity > now - AGE ? keep('changed within 14 days') : { activity };
}

function archiveRefs(transport, dir, remote, pattern) {
  const listed = transport.lsRemote({ cwd: dir, remote, pattern });
  if (!listed?.ok) throw new Error(listed?.reason || 'could not list mc-state refs');
  if (!(listed.refs instanceof Map) || [...listed.refs.values()].some((tip) => !OID.test(tip))) throw new Error('ambiguous mc-state refs');
  return listed.refs;
}

function archiveRef(name, branch, archived) {
  const base = `refs/archived/${name}/${branch.ref.slice(HEADS.length)}`;
  const ref = archived.has(base) && archived.get(base) !== branch.tip ? `${base}@${branch.tip.slice(0, 7)}` : base;
  if (archived.has(ref) && archived.get(ref) !== branch.tip) throw new Error(`another tip already holds ${ref}`);
  return ref;
}

export function gatherBranches({ env, now, branchPulls = githubPulls, branchTransport = gitTransport(), deskScope = () => false, detachedScope = () => false }) {
  const targets = [];
  const kept = [];
  const repositories = new Map();
  const desk = { targets: [], kept: [] };
  const base = reposHome(env);
  let entries;
  try { entries = directories(base); }
  catch (error) { return { targets, kept: [{ path: base, rule: 'Y', why: readFailed(error) }], repositories, desk }; }
  for (const entry of entries.filter((entry) => REPO.test(entry))) {
    const dir = join(base, entry);
    const name = basename(entry, '.git');
    const keepBranch = (path, why) => kept.push({ path, rule: 'Y', why });
    const keepDesk = (path, why) => desk.kept.push({ path, rule: 'D', why });
    let branches = [];
    let checkouts = [];
    try {
      repositoryRoot(base);
      const identity = repositoryRoot(dir);
      if (output(dir, ['rev-parse', '--is-bare-repository']).trim() !== 'true') throw new Error('not a bare repository');
      const inventory = worktreeInventory(dir);
      checkouts = inventory.entries.filter(({ checkout }) => deskScope(checkout));
      branches = heads(dir);
      if (!branches.length && !checkouts.length) continue;
      const origin = originDefault(dir);
      const main = output(dir, ['rev-parse', '--verify', `${MAIN}^{commit}`]).trim();
      if (!OID.test(main) || (origin.main !== main && !ancestor(dir, main, origin.main))) throw new Error('origin/main is not confirmed by origin');
      const mainAncestors = new Map(heads(dir, main).map(({ ref, tip }) => [ref, tip]));
      const pulls = pullIndex(branchPulls(dir));
      const local = localHolds(dir, name, env, liveGoals(env), pulls, inventory);
      repositories.set(dir, { name, identity, pulls, main });
      const symrefs = new Set(branches.map(({ symref }) => symref).filter(Boolean));
      const ended = [];
      const target = (branch, more) => (branch.checkout ? desk.targets : targets).push({
        path: join(dir, branch.ref), kind: 'branch', rule: 'Y', bytes: 0, ...branch, ...more, identity, repo: dir,
      });
      const keepCandidate = (branch, why) => branch.checkout ? keepDesk(branch.checkout, why) : keepBranch(join(dir, branch.ref), why);
      const byRef = new Map(branches.map((branch) => [branch.ref, branch]));
      const deskBranches = checkouts.flatMap(({ checkout, ref, head, unavailable }) => {
        const branch = byRef.get(ref);
        // A desk worktree without a branch holds nothing of its own once main has its commit.
        if (!ref && !unavailable && detachedScope(checkout)) {
          try {
            if (!ancestor(dir, head, main)) keepDesk(checkout, 'detached checkout: commit is not in main');
            else desk.targets.push({ path: checkout, kind: 'branch', rule: 'Y', bytes: 0, checkout, tip: head, why: 'detached: commit is in main', identity, repo: dir });
          } catch (error) { keepDesk(checkout, readFailed(error)); }
          return [];
        }
        if (!ref || unavailable || !branch || head !== branch.tip) {
          keepDesk(checkout, !ref ? 'detached checkout' : 'locked, missing or ambiguous worktree registration');
          return [];
        }
        return [{ ...branch, checkout }];
      });
      for (const branch of [...branches, ...deskBranches]) {
        try {
          const verdict = branchVerdict(branch, { dir, local, pulls, mainAncestors, defaultRef: origin.ref, symrefs, now });
          if (verdict.landed) target(branch, { why: verdict.why });
          else if (verdict.why) keepCandidate(branch, verdict.why);
          else ended.push({ ...branch, activity: verdict.activity });
        } catch (error) { keepCandidate(branch, readFailed(error)); }
      }
      if (!ended.length) continue;
      try {
        // A stored ref is evidence of storage, not clearance under today's allow list.
        const matches = scanBranchCommits({ cwd: dir, tips: ended.map(({ tip }) => tip), repo: name });
        // One read per matched commit, not one per branch and match.
        const hits = new Map();
        for (const { sha, pattern } of matches) {
          for (const ref of lines(output(dir, ['for-each-ref', `--contains=${sha}`, '--format=%(refname)', HEADS]))) {
            if (!hits.has(ref)) hits.set(ref, pattern);
          }
        }
        const safe = ended.filter((branch) => {
          if (!hits.has(branch.ref)) return true;
          keepCandidate(branch, `matches ${hits.get(branch.ref)}`);
          return false;
        });
        if (!safe.length) continue;
        const remote = configuredBackupRemote(env) ?? BACKUP_REMOTE;
        const archived = archiveRefs(branchTransport, dir, remote, `refs/archived/${name}/*`);
        repositories.get(dir).archive = { remote, archived };
        for (const branch of safe) {
          try {
            const ref = archiveRef(name, branch, archived);
            target(branch, { archive: ref, why: `ended: keep in mc-state as ${ref} before deletion` });
          } catch (error) { keepCandidate(branch, readFailed(error)); }
        }
      } catch (error) {
        for (const branch of ended) {
          const alreadyKept = branch.checkout ? desk.kept.some((item) => item.path === branch.checkout) :
            kept.some((item) => item.path === join(dir, branch.ref));
          if (!alreadyKept) keepCandidate(branch, readFailed(error));
        }
      }
    } catch (error) {
      for (const path of branches.length ? branches.map(({ ref }) => join(dir, ref)) : [dir]) keepBranch(path, readFailed(error));
      for (const { checkout } of checkouts) keepDesk(checkout, readFailed(error));
    }
  }
  return { targets, kept, repositories, desk };
}

/**
 * Transfer the pinned tips of one repository, create-only, in one push, then
 * read mc-state once: even a successful push is not proof of storage, and a
 * failed batch may still have stored some. Each branch's outcome by its path.
 */
export function archiveBranches(branches, repo, transport) {
  const outcome = new Map();
  if (!branches.length) return outcome;
  const { name, archive: { remote, archived } } = repo;
  const cwd = branches[0].repo;
  const missing = new Set(branches.filter(({ tip, archive }) => archived.get(archive) !== tip).map(({ path }) => path));
  let pushFailure = null;
  if (missing.size) {
    const push = transport.push({ cwd, remote, createOnly: true,
      refspecs: branches.filter(({ path }) => missing.has(path)).map(({ tip, archive }) => `${tip}:${archive}`) });
    if (!push?.ok) pushFailure = `archive push failed: ${push?.reason || 'no reason given'}`;
  }
  let verified = null;
  let unreadable = null;
  try { verified = archiveRefs(transport, cwd, remote, `refs/archived/${name}/*`); }
  catch (error) { unreadable = reason(error); }
  for (const { path, tip, archive } of branches) {
    // A push that did not report success keeps every branch it carried, even
    // when the ref reads back: the next run finds the tip stored and deletes.
    if (pushFailure && missing.has(path)) outcome.set(path, { ok: false, why: pushFailure });
    else if (verified?.get(archive) === tip) outcome.set(path, { ok: true, why: `ended: kept in mc-state as ${archive}` });
    else outcome.set(path, { ok: false, why: `archive verification failed: ${unreadable || `${archive} does not hold the exact tip`}` });
  }
  return outcome;
}

function freshForge(dir, repo, branchPulls) {
  const origin = originDefault(dir);
  if (origin.main !== repo.main && !ancestor(dir, repo.main, origin.main)) throw new Error('origin/main changed before deletion');
  const open = pullIndex(branchPulls(dir, { openOnly: true }));
  return { origin, open, pulls: { ...repo.pulls, byNumber: new Map([...repo.pulls.byNumber, ...open.byNumber]) } };
}

/** D disregards only its own registration, and only while releasing that checkout. */
export function applyDeskWorktrees(ready, repositories, release, {
  env, branchPulls = githubPulls, branchTransport = gitTransport(),
  goalWorktreeLock = (fn) => realLock(workRoot(env), fn, { strict: true, name: 'tidy-desk', file: GOAL_WORKTREE_LOCK }),
}) {
  const pending = new Map();
  for (const item of ready) {
    const dir = item.branch.repo;
    if (!pending.has(dir)) pending.set(dir, []);
    pending.get(dir).push(item);
  }
  const applied = new Map();
  const refuse = (item, why) => applied.set(item.path, { path: item.path, ok: false, why });
  for (const [dir, items] of pending) {
    try {
      const repo = repositories.get(dir);
      if (repositoryRoot(dir) !== repo.identity) throw new Error('repository changed since the list');
      const archives = archiveBranches(items.map(({ branch }) => branch).filter(({ archive }) => archive), repo, branchTransport);
      const { origin, open, pulls } = freshForge(dir, repo, branchPulls);
      goalWorktreeLock(() => {
        const goals = liveGoals(env);
        for (const item of items) {
          const { branch } = item;
          const stored = branch.archive ? archives.get(branch.path) : { ok: true, why: branch.why };
          if (!stored.ok) { refuse(item, stored.why); continue; }
          try {
            const readLocal = () => {
              if (repositoryRoot(dir) !== repo.identity) throw new Error('repository changed since the list');
              return localHolds(dir, repo.name, env, goals, pulls);
            };
            // Without a branch nothing holds it, and every other detached checkout would match its missing name.
            const hold = (local, checkout) => (branch.ref && holdReason(branch.ref, local, checkout))
              || (branch.ref === origin.ref ? 'default branch' : null)
              || (open.open.has(branch.ref) ? 'open pull request' : null);
            const local = readLocal();
            const registrations = local.entries.filter(({ checkout }) => checkout === item.path);
            if (registrations.length !== 1 || registrations[0].ref !== branch.ref ||
                registrations[0].head !== branch.tip || registrations[0].unavailable) {
              throw new Error('worktree registration or tip changed');
            }
            const held = hold(local, item.path);
            if (held) throw new Error(held);
            if (branch.archive && lastChange(dir, branch) !== branch.activity) throw new Error('branch activity changed');
            applied.set(item.path, release(item, stored.why, () => hold(readLocal())));
          } catch (error) { refuse(item, `re-check: ${reason(error)}`); }
        }
      });
    } catch (error) {
      for (const item of items) if (!applied.has(item.path)) refuse(item, readFailed(error));
    }
  }
  return applied;
}

/** Apply only the fresh Y targets that still match the written list. */
export function applyBranches(listed, fresh, {
  env, now, branchPulls = githubPulls, branchTransport = gitTransport(),
  goalWorktreeLock = (fn) => realLock(workRoot(env), fn, { strict: true, name: 'tidy-branches', file: GOAL_WORKTREE_LOCK }),
}) {
  const holds = new Map(fresh?.targets.map((branch) => [branch.path, branch]));
  const kept = new Map(fresh?.kept.map((branch) => [branch.path, branch.why]));
  const results = new Map();
  const pending = new Map();
  const result = (path, ok, why) => results.set(path, { path, ok, why });
  const refuse = (path, why) => result(path, false, why);
  for (const branch of listed) {
    const { path } = branch;
    try {
      if (branch.rule !== 'Y') { refuse(path, 'refused: branch targets belong to rule Y'); continue; }
      const outside = outsideBranchRoots(path, reposHome(env));
      if (outside) { refuse(path, `refused: ${outside}`); continue; }
      const again = holds.get(path);
      if (!again) { refuse(path, `re-check: ${kept.get(path) || 'rule Y no longer holds'}`); continue; }
      if (again.tip !== branch.tip || again.identity !== branch.identity || Boolean(again.archive) !== Boolean(branch.archive) ||
          again.activity !== branch.activity) {
        refuse(path, 're-check: branch tip, repository, verdict or activity changed since the list');
        continue;
      }
      if (!pending.has(again.repo)) pending.set(again.repo, []);
      pending.get(again.repo).push(again);
    } catch (error) { refuse(path, readFailed(error)); }
  }
  const gc = [];
  for (const [dir, branches] of pending) {
    const repo = fresh.repositories.get(dir);
    const ready = [];
    try {
      if (repositoryRoot(dir) !== repo.identity) throw new Error('repository changed since the list');
      const archives = archiveBranches(branches.filter(({ archive }) => archive), repo, branchTransport);
      for (const branch of branches) {
        const stored = branch.archive ? archives.get(branch.path) : { ok: true, why: branch.why };
        if (stored.ok) ready.push({ ...branch, why: stored.why });
        else refuse(branch.path, stored.why);
      }
      if (!ready.length) continue;
      // The archive transfers can take time. Read the mutable forge holds again
      // before taking the local lease and deleting anything.
      const { origin, open, pulls } = freshForge(dir, repo, branchPulls);
      let removed = 0;
      goalWorktreeLock(() => {
        if (repositoryRoot(dir) !== repo.identity) throw new Error('repository changed since the list');
        const local = localHolds(dir, repo.name, env, liveGoals(env), pulls);
        for (const branch of ready) {
          const { path, ref, tip } = branch;
          const held = holdReason(ref, local) || (ref === origin.ref ? 'default branch' : null)
            || (open.open.has(ref) ? 'open pull request' : null);
          if (held) { refuse(path, `re-check: ${held}`); continue; }
          try {
            if (branch.archive && (lastChange(dir, branch) !== branch.activity || branch.activity > now - AGE)) {
              refuse(path, 're-check: branch activity changed before deletion');
              continue;
            }
            // No dereference, and a compare-and-delete even for packed refs.
            git(dir, ['update-ref', '--no-deref', '-d', ref, tip], [0], { write: true });
            result(path, true, branch.why);
            removed += 1;
          } catch (error) { refuse(path, `branch deletion refused: ${reason(error)}`); }
        }
      });
      if (removed) {
        const objects = join(dir, 'objects');
        const before = treeBytes(objects);
        try {
          // No explicit prune date: concurrent writers rely on Git's grace.
          git(dir, ['gc'], [0], { write: true });
          gc.push({ repo: repo.name, bytes: Math.max(0, before - treeBytes(objects)) });
        } catch (error) { gc.push({ repo: repo.name, bytes: 0, why: reason(error) }); }
      }
    } catch (error) {
      for (const branch of branches) if (!results.has(branch.path)) refuse(branch.path, readFailed(error));
    }
  }
  return { applied: [...results.values()], gc };
}

export function branchGcLine(gc = []) {
  if (!gc.length) return '';
  const bytes = gc.reduce((sum, item) => sum + item.bytes, 0);
  const failures = gc.filter((item) => item.why).map((item) => `${item.repo}: ${item.why}`);
  return `gc ${bytes} B${failures.length ? `; ${failures.join('; ')}` : ''}`;
}
