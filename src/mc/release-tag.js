/** GitHub execution of the existing standing deploy. The host can mark a
 * tested commit and follow an approved tag; it cannot create that tag. */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exportAtRev } from './export-at-rev.js';
import { randomUUID } from 'node:crypto';
import { getSecret } from '../lib/keychain.js';
import { ghCommand } from './commands/publish.js';
import { tryGit } from './git.js';
import { workRoot, mcHome } from './paths.js';
import { processAlive } from './lease-owner.js';
import { readStanding, updateStanding, standingActive, standingHolder } from './deploy-standing.js';
import { recordEnd, readDeploys, DEPLOYED, FAILED, versionCells } from './deploys.js';
import { takeBackCells } from './take-back.js';
import { closeDeployCycle, deployRed, startMove } from './move.js';
import { takeBeforeReading } from './deploy-check.js';
import { requestDeployRepair } from './deploy-repair.js';
import { removeShippedChecks } from './release-checks.js';
import { openBranchPr } from './deploy-branch.js';
import { run as mergeRun } from './commands/merge.js';
import { scrubRuntimeSecretsFromEnv } from './runtime-secrets.js';
import { baseUrl } from './helper-collect.js';
import { notifyDetached } from './notify.js';

const REPO = 'martinforsberg81/memoro';
const short = sha => String(sha || '').slice(0, 7);
export const releaseBusy = r => r?.state === 'running' || r?.state === 'retrying';
const active = r => r?.state === 'waiting' || releaseBusy(r);
const line = (r, message) => { if (r.lines.at(-1) !== message) r.lines.push(message); };

export function tagGithub(path, gh = args => ghCommand(args, path)) {
  function api(endpoint, args = [], { missing = false, raw = false } = {}) {
    const result = gh(['api', `repos/${REPO}/${endpoint}`, ...args]);
    if (!result.ok) {
      if (missing && /HTTP 404\b/.test(result.text || '')) return null;
      throw new Error('GitHub release request failed');
    }
    return raw ? result.stdout : result.stdout?.trim() ? JSON.parse(result.stdout) : null;
  }
  return {
    tag: tag => api(`git/ref/tags/${tag}`, [], { missing: true }),
    branch: name => api(`git/ref/heads/${name}`, [], { missing: true }),
    makeBranch: (name, sha) => api('git/refs', ['-X', 'POST', '-f', `ref=refs/heads/${name}`, '-f', `sha=${sha}`]),
    mark: (sha, tag, state) => api(`statuses/${sha}`, ['-X', 'POST', '-f', `state=${state}`, '-f', 'context=mc/release', '-f', `description=${tag}`]),
    runs(tag, act = false) {
      const workflow = act ? 'production-act.yml' : 'release-app.yml';
      const result = api(`actions/workflows/${workflow}/runs?branch=${tag}&event=${act ? 'workflow_dispatch' : 'push'}&per_page=100`);
      if (!Array.isArray(result?.workflow_runs)) throw new Error('GitHub release runs unreadable');
      // Part 3 names chapter dispatches "Production act <request>".
      // An empty request is the take-back; don't attach to a chapter run
      // simply because it started on the same live tag.
      return result.workflow_runs.filter(run => run.head_branch === tag &&
        (!act || !String(run.display_title || '').trim().startsWith('Production act ')));
    },
    receipt(tag, run) {
      const release = api(`releases/tags/${tag}`, [], { missing: true });
      const asset = release?.assets?.find(a => a.name === `result-${run.id}-${run.run_attempt}.json`);
      if (!asset) return null;
      const raw = api(`releases/assets/${asset.id}`, ['-H', 'Accept: application/octet-stream'], { raw: true });
      try { return JSON.parse(raw); } catch { return null; }
    },
    rerun: run => api(`actions/runs/${run.id}/rerun`, ['-X', 'POST']),
    takeBack: tag => api('actions/workflows/production-act.yml/dispatches', ['-X', 'POST', '-f', `ref=${tag}`, '-f', 'inputs[act]=take-back', '-f', 'inputs[arguments]={}']),
  };
}

/** The kept dictionary key is passed only to Part 1's metadata bridge. */
export async function tagControl(path, env, area, verb, input, owner, deps = {}) {
  const get = deps.getSecret || getSecret;
  const [token, account] = await Promise.all([get('cloudflare-d1-edit-token'), get('cloudflare-account-id')]);
  if (!token || !account) throw new Error('no database key is kept — mc language key set');
  const childEnv = Object.fromEntries(Object.entries(scrubRuntimeSecretsFromEnv(env)).filter(([key]) => !key.startsWith('CLOUDFLARE_') && key !== 'MEMORO_DICTIONARY_API_TOKEN'));
  const dir = mkdtempSync(join(tmpdir(), 'mc-release-control-'));
  try {
    if ((deps.exportTree || exportAtRev)(path, 'origin/main', 'scripts/release', dir)) throw new Error('release control bridge unavailable');
    const result = (deps.spawn || spawnSync)('node', ['scripts/release/host-control.mjs', area, verb, ...(owner ? [owner] : [])], {
      cwd: dir, env: { ...childEnv, CLOUDFLARE_API_TOKEN: token, CLOUDFLARE_ACCOUNT_ID: account }, encoding: 'utf8',
      input: input === undefined ? undefined : JSON.stringify(input), timeout: 60_000,
    });
    if (result.status !== 0) throw new Error('release control unavailable');
    return JSON.parse(result.stdout);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

export function prepareTag({ root, path, plan, opts, holder, cells, reading, body, standing, deps = {} }) {
  const github = deps.github || tagGithub(path, deps.gh);
  const git = deps.git || tryGit;
  const now = deps.now || (() => new Date());
  let retryRun = null;
  const prepared = updateStanding({ root, lock: deps.lock }, record => {
    const previous = record.release;
    if (standing && (record.deploy?.id !== standing.id || !standingActive(record.deploy))) throw new Error('the standing deploy was withdrawn');
    const target = opts.rehearseOnly ? 'staging' : 'app';
    if (previous?.sha === plan.sha && previous.target === target && previous.state === 'technical' && deps.retry) {
      const run = github.runs(previous.tag).find(r => String(r.id) === previous.runId);
      if (!run || run.status !== 'completed') throw new Error('the stopped release run is unavailable');
      retryRun = run;
      Object.assign(previous, { state: 'retrying', retried: true, retryAttempt: run.run_attempt, retryRequestedAt: now().toISOString(), holder, started: now().toISOString() });
      line(previous, `the release of ${short(previous.sha)} was repaired — running the same tag again`);
      record.deploy = { ...record.deploy, id: previous.id, runner_holder: holder, state: 'release', lines: previous.lines };
      return previous;
    }
    // A repair can leave the commit as it was (the fault was outside it): tested again, it gets a new tag and link.
    const repaired = previous?.state === 'red' && standing && record.deploy.follow_ids?.includes(previous.id);
    if (!repaired && previous?.sha === plan.sha && previous.target === target && ['red', 'technical', 'stopped'].includes(previous.state)) throw new Error('the release stopped; a newer tested version or its existing repair is needed');
    if (active(previous)) {
      if (previous.sha === plan.sha && previous.target === target) {
        if (standing && previous.id !== standing.id) {
          previous.id = standing.id;
          record.deploy = { ...record.deploy, state: 'release', lines: previous.lines, sha: previous.sha };
        }
        return previous;
      }
      if (releaseBusy(previous) || github.tag(previous.tag)) throw new Error('a pressed release is still running — mc deploy --follow');
      if (previous.sha === plan.sha || git(path, ['merge-base', '--is-ancestor', previous.sha, plan.sha]) === null) throw new Error('the waiting release is not older — mc deploy --follow');
    }
    const date = now().toISOString().slice(0, 10);
    let number = previous?.tag?.includes(`-${date}-`) ? Number(previous.tag.split('-')[5]) + 1 : 1;
    let tag;
    for (; number < 1000; number++) {
      tag = `release-${target}-${date}-${number}-${short(plan.sha)}`;
      if (!github.tag(tag) && !github.branch(`mc-${tag}`)) break;
    }
    if (number === 1000) throw new Error('no release tag available');
    const branch = `mc-${tag}`;
    github.makeBranch(branch, plan.sha);
    if (github.branch(branch)?.object?.sha !== plan.sha) throw new Error('release branch is not at the tested commit');
    if (active(previous) || previous?.state === 'technical') github.mark(previous.sha, previous.tag, 'failure');
    github.mark(plan.sha, tag, 'success');
    const url = `https://github.com/${REPO}/releases/new?${new URLSearchParams({ tag, target: branch, title: `memoro ${short(plan.sha)}`, body })}`;
    const id = standing?.id || randomUUID();
    const lines = record.deploy?.id === id ? [...record.deploy.lines] : [];
    const release = { id, tag, target, sha: plan.sha, branch, url, cells, reading, holder, path, state: 'waiting',
      prepared: now().toISOString(), lines, without: opts.withoutRehearsal || '' };
    line(release, active(previous) ? `${short(previous.sha)} was replaced by ${short(plan.sha)} before it was released — press to release: ${url}` : `${short(plan.sha)} is tested and ready — press to release: ${url}`);
    record.release = release;
    record.deploy = { ...(record.deploy?.id === id ? record.deploy : { id, holder, runner_holder: holder, typed_at: release.prepared }),
      state: 'release', sha: plan.sha, lines: release.lines };
    return release;
  });
  if (retryRun) github.rerun(retryRun);
  return prepared;
}

function changeRelease(root, release, edit, lock) {
  return updateStanding({ root, lock }, record => {
    if (record.release?.tag !== release.tag) return null;
    edit(record.release, record);
    if (record.deploy?.id === release.id && record.release.state !== 'red') {
      record.deploy.lines = record.release.lines;
      record.deploy.state = active(record.release) ? 'release' : record.release.state === 'shipped' ? 'shipped' : 'nothing';
      if (!active(record.release)) record.deploy.ended_at = new Date().toISOString();
    }
    return record.release;
  });
}

function validReceipt(receipt, release, run, act = false) {
  return receipt?.schema_version === 1 && receipt.tag === release.tag && String(receipt.run_id) === String(run.id) && receipt.attempt === run.run_attempt &&
    (act ? receipt.act === 'take-back' : receipt.sha === release.sha) && ['production-untouched', 'databases-changed', 'shipped'].includes(receipt.phase);
}

async function clearDictionary(path, env, deps) {
  const control = deps.control || ((area, verb, input, owner) => tagControl(path, env, area, verb, input, owner));
  for (const row of await control('dictionary', 'rows')) {
    const match = /^dictionary:(\d+):[a-zA-Z0-9-]+$/.exec(row.owner);
    if (match && (deps.alive || processAlive)(Number(match[1])) === false) await control('dictionary', 'release', undefined, row.owner);
  }
  return !(await control('dictionary', 'rows')).some(row => row.kind === 'dictionary');
}

/** One runner tick. Only an observed run is ever rerun. */
export async function releaseTick({ env = process.env, root = workRoot(env), historyRoot = mcHome(env), deps = {}, say = () => {} }) {
  let release = readStanding({ root }).release;
  if (!active(release)) return { step: 'none' };
  const github = deps.github || tagGithub(release.path);
  const lock = deps.lock;
  const save = edit => changeRelease(root, release, edit, lock);
  if (!github.tag(release.tag)) {
    // Written before it is sent: a runner that stops in between leaves a missed notification, never a repeated one.
    if (!release.notifiedAt && save(r => { r.notifiedAt = new Date().toISOString(); })) {
      (deps.notify || notifyDetached)({ text: `memoro ${short(release.sha)} är testad och väntar på att du släpper den.`, url: release.url }, { env });
    }
    return { step: 'wait' };
  }
  const runs = github.runs(release.tag).filter(run => run.head_sha === release.sha);
  const run = release.runId ? runs.find(run => String(run.id) === release.runId) : runs.at(-1);
  if (!run) {
    if (!release.pressedAt) {
      save(r => { r.pressedAt = new Date().toISOString(); r.state = 'running'; line(r, `${r.tag} was made — waiting for GitHub's run`); });
    } else if (Date.now() - Date.parse(release.pressedAt) > 5 * 60000) {
      save(r => { r.state = 'stopped'; line(r, `GitHub has no run of ${r.tag} at the tested commit — no release result; inspect the tag before another release`); });
      return { step: 'stopped' };
    }
    return { step: 'wait' };
  }
  if (!release.runId) {
    release = save(r => {
      r.runId = String(run.id); r.started = run.created_at || r.prepared; r.state = 'running';
      line(r, `${r.tag} made by Martin ${r.started.slice(11, 16)} — ${r.target === 'staging' ? 'rehearsing on staging' : 'GitHub is releasing it'}`);
    });
    if (!release) return { step: 'replaced' };
    if (release.target === 'app' && run.status !== 'completed') await (deps.beforeReading || takeBeforeReading)({ path: release.path, sha: release.sha, started: release.started, env });
  }
  if (run.status !== 'completed') return { step: 'running' };
  const retryLost = Boolean(release.retryAttempt && run.run_attempt <= release.retryAttempt);
  if (retryLost) {
    // The intent was persisted before the request. Do not send a second
    // request on a lost response: GitHub's run attempt may not be visible yet.
    if (Date.now() - Date.parse(release.retryRequestedAt) < 120000) return { step: 'rerunning' };
    // After the grace period the result is unknown. Use the same stopped
    // path as an interrupted run, including the live/database reading.
  }
  let receipt = retryLost ? null : github.receipt(release.tag, run);
  if (!validReceipt(receipt, release, run) || (receipt.ok && release.target === 'app' && (receipt.phase !== 'shipped' || receipt.live_after !== release.sha))) receipt = null;
  if (receipt?.ok && run.conclusion === 'success') {
    if (release.target === 'app') {
      const version = await (deps.fetchVersion || fetchLive)(env).catch(() => null);
      const live = version?.commit_full || version?.commit;
      if (receipt.live_after !== release.sha) throw new Error('the successful receipt does not identify the released commit');
      const key = { started: release.started, sha: release.sha };
      const build = live && release.sha.startsWith(live) ? version.build || version.build_number || '' : '';
      const note = `deployed ${short(release.sha)} as build ${build || '?'}${build ? '' : ' — live version readback unavailable or differs; the GitHub receipt confirms the ship'}`;
      if (!readDeploys(env).some(row => row.started === key.started && row.sha === key.sha && row.outcome === DEPLOYED)) {
        recordEnd(key, { ...release.cells, ...takeBackCells(release.reading), holder: release.holder, outcome: DEPLOYED,
          live_commit: release.sha, live_build: build, build, rehearsal: receipt.rehearsal?.state || '',
          rehearsal_why: (receipt.rehearsal?.missing || []).join(', '), note,
          ...versionCells({ before: receipt.versions_before, made: receipt.versions_after }) }, env);
      }
      if (receipt.pin_branch) await (deps.openPin || publishPin)(release, receipt.pin_branch);
      if (receipt.rehearsal?.state === 'green') {
        const control = deps.control || ((area, verb, input) => tagControl(release.path, env, area, verb, input));
        await (deps.removeChecks || removeShippedChecks)({ root, worktree: release.path, sha: release.sha, green: receipt.rehearsal.green || [],
          repo: 'memoro', env, git: tryGit, gh: args => ghCommand(args, release.path), merge: mergeRun, stdout: process.stdout, stderr: process.stderr,
          readRecord: async () => (await control('rehearsal', 'read')).release_checks,
          keepRecord: next => control('rehearsal', 'patch', { release_checks: next }) });
      }
      save((r, record) => { r.state = 'shipped'; line(r, note); record.lastRelease = { ...r, receipt }; });
    } else save(r => { r.state = 'shipped'; line(r, `${short(r.sha)} rehearsed on staging — production unchanged`); });
    closeDeployCycle(release.id, { root: historyRoot, mendRoot: root, env, lock });
    say(readStanding({ root }).release.lines.at(-1));
    return { step: 'shipped' };
  }
  const reason = retryLost ? 'retry-not-acknowledged' : receipt?.reason || 'no-result';
  const step = receipt?.stopped_step ? `${receipt.stopped_step}${receipt.stopped_migration ? ` (${receipt.stopped_migration})` : ''}` : '';
  const at = step ? ` at ${step}` : '';
  if (reason === 'dictionary-run-active') {
    if (!await clearDictionary(release.path, env, deps)) return { step: 'wait-dictionary' };
    if (!save(r => { r.retryAttempt = run.run_attempt; r.retryRequestedAt = new Date().toISOString(); r.state = 'retrying'; })) return { step: 'replaced' };
    github.rerun(run);
    return { step: 'rerun' };
  }
  if (receipt?.rehearsal?.state === 'red' && receipt.phase === 'production-untouched' && release.target === 'app') {
    const why = [receipt.rehearsal.step, receipt.rehearsal.migration, ...(receipt.rehearsal.checks || [])].filter(Boolean).join(' — ') || 'checks';
    const check = { key: `rehearsal:${release.tag}`, part: 'rehearsal', why, sha: release.sha, started: release.started, verdict: [why] };
    const repairId = randomUUID();
    const git = deps.git || tryGit;
    git(release.path, ['fetch', 'origin', 'production', '--quiet']);
    const held = git(release.path, ['rev-parse', '--verify', '--quiet', 'refs/remotes/origin/production']);
    // A waiting link deliberately does not hold moves. If production has
    // moved on, test/repair what it holds now, just as the old deploy does.
    const made = held && held !== release.sha
      ? (deps.startMove || startMove)({ root: historyRoot, lock }, { why: 'deploy', source: 'production' })
      : (deps.deployRed || deployRed)({ deploy: repairId, head: release.sha, checks: [check] }, { root: historyRoot, mendRoot: root, env, lock });
    if (!made.refused) {
      github.mark(release.sha, release.tag, 'failure');
      save((r, record) => {
        r.state = 'red'; line(r, `the release of ${short(r.sha)} stopped: rehearsal red (${why}) — production unchanged, repaired on production`);
        record.deploy = { ...record.deploy, id: repairId, follow_ids: [...(record.deploy?.follow_ids || []), r.id], move: made.move.id, state: 'waiting', sha: null, lines: r.lines, runner_holder: standingHolder(r.holder, new Date().toISOString()) };
      });
      return { step: 'repairing' };
    }
  }
  const midway = !receipt || receipt.phase !== 'production-untouched';
  const technical = ['no-result', 'release-operation-failed', 'production-deploy-stopped', 'not-started', 'rehearsal-could-not-run', 'rehearsal-state-unavailable'].includes(reason);
  if (technical && !midway && !release.retried && release.target === 'app') {
    const why = `the release of ${short(release.sha)} stopped: ${reason}${at} — production unchanged; a repair and one retry (https://github.com/${REPO}/actions/runs/${run.id})`;
    const row = recordEnd({ started: release.started, sha: release.sha }, { ...release.cells, holder: release.holder, outcome: FAILED,
      stopped_at: step || reason, note: why }, env);
    const repair = (deps.requestRepair || requestDeployRepair)({ row, holder: release.holder, root });
    save(r => { r.state = repair.skipped ? 'stopped' : 'technical'; line(r, why); });
    return { step: 'repairing' };
  }
  if ((midway || technical) && !release.retried && !retryLost) {
    if (!save(r => { r.state = 'retrying'; r.retried = true; r.retryAttempt = run.run_attempt; r.retryRequestedAt = new Date().toISOString(); r.priorReceipt = receipt;
      line(r, `the release of ${short(r.sha)} stopped${midway ? `${at} after the databases changed` : `: ${reason}${at}`} — running it again`); })) return { step: 'replaced' };
    github.rerun(run);
    return { step: 'rerun' };
  }
  receipt ??= release.priorReceipt ? { ...release.priorReceipt, live_after: null, uncertain: true } : null;
  const version = receipt?.live_after ? null : await (deps.fetchVersion || fetchLive)(env).catch(() => null);
  const live = receipt?.live_after || version?.commit_full || version?.commit;
  const applied = receipt?.migrations_applied || [], remaining = receipt?.migrations_not_applied || [];
  const observed = `${live ? `${short(live)} is live` : 'what is live is unknown'}, ${remaining.length ? `${applied.length} of ${applied.length + remaining.length} migrations are in; not applied: ${remaining.join(', ')}` : applied.length ? `migrations confirmed: ${applied.join(', ')}` : 'no migrations confirmed'}${receipt?.uncertain || !receipt ? '; database state uncertain' : ''}`;
  const why = `the release of ${short(release.sha)} stopped${retryLost ? '; retry not acknowledged' : release.retried ? ' twice' : ''}${midway ? `${at} after the databases changed — ${observed}` : `: ${reason}${at} — production unchanged`}`;
  if (release.target === 'app') recordEnd({ started: release.started, sha: release.sha }, { ...release.cells, ...takeBackCells(release.reading), holder: release.holder,
    outcome: FAILED, stopped_at: step || reason, live_commit: receipt?.live_after, note: why, ...versionCells({ before: receipt?.versions_before, made: receipt?.versions_after }) }, env);
  save((r, record) => {
    r.state = 'stopped'; line(r, why);
    // Part 1 can take back a partial release that actually replaced the main
    // Worker. The local receipt names it instead of the earlier successful row.
    if (release.target === 'app' && live === release.sha && receipt?.versions_before && receipt?.versions_after) record.lastRelease = { ...r, receipt };
  });
  closeDeployCycle(release.id, { root: historyRoot, mendRoot: root, env, lock });
  say(why);
  return { step: 'stopped' };
}

async function fetchLive(env) {
  const response = await fetch(`${baseUrl(env)}/api/version`, { cache: 'no-store', signal: AbortSignal.timeout(15000) });
  return response.ok ? response.json() : null;
}
async function publishPin(release, branch) {
  const pr = await openBranchPr({ worktree: release.path, branch, short: short(release.sha), repo: 'memoro', git: tryGit,
    gh: args => ghCommand(args, release.path), merge: mergeRun, stdout: process.stdout, stderr: process.stderr, recover: true });
  if (!pr.queued) process.stderr.write(`mc: the pin branch ${branch} was not queued — ${pr.error || 'unknown error'}\n`);
}

const handTakeBack = release => Object.entries(release.receipt.versions_before || {}).map(([worker, id]) =>
  `${worker}: choose ${id || 'the version before this release'} on https://dash.cloudflare.com/?to=/:account/workers/services/view/${worker}/production/deployments`).join('; ');

/** The same act for the typed take-back and the automatic red-check reaction.
 * A durable act intent survives a terminal leaving. GitHub's ledger admits
 * only the last serving release and supplies its original versions. */
export async function tagTakeBack({ by, started, dryRun, despite, env, deps = {}, say = () => {} }) {
  const root = deps.root || workRoot(env);
  const last = readStanding({ root }).lastRelease;
  const rows = readDeploys(env);
  const deployed = rows.filter(r => r.outcome === DEPLOYED).at(-1);
  const row = last?.state === 'stopped' && by !== 'runner' ? rows.findLast(r => r.sha === last.sha && r.started === last.started) : deployed;
  const refusal = why => ({ status: 'refused', code: 'reading-no', why });
  if (!last || !row || row.sha !== last.sha || (by === 'runner' && (row.started !== started || row.check !== 'red'))) return refusal('no latest serving release by tag can be taken back');
  if (row.take_back !== 'yes') return refusal('this release cannot be taken back by the approved act');
  const returnsTo = { sha: last.receipt.live_before };
  const workers = Object.entries(last.receipt.versions_before).map(([worker, to]) => ({ worker, from: last.receipt.versions_after[worker], to }));
  if (dryRun) return { status: 'dry-run', ok: true, release: row, returnsTo, workers };
  const github = deps.github || tagGithub(last.path);
  const existing = readStanding({ root }).act;
  if (existing?.tag !== last.tag || existing.state === 'stopped') {
    const known = github.runs(last.tag, true).map(run => String(run.id));
    const actStarted = new Date().toISOString();
    await (deps.beforeReading || takeBeforeReading)({ path: last.path, sha: returnsTo.sha, started: actStarted, env });
    updateStanding({ root, lock: deps.lock }, record => {
      if (record.lastRelease?.tag !== last.tag) throw new Error('latest release changed');
      if (record.act?.tag === last.tag && record.act.state !== 'stopped') return;
      record.act = { tag: last.tag, started: actStarted, state: 'dispatching', known, release: last, by };
    });
  }
  for (;;) {
    const act = await actTick({ root, env, deps: { ...deps, github } });
    if (act?.state === 'done') return { status: 'taken-back', row: act.row, release: row, returnsTo, workers };
    if (act?.state === 'stopped') return { status: 'failed', release: row, returnsTo, workers, why: act.why };
    say(`mc: following take-back at ${last.tag}`);
    await (deps.sleep || (ms => new Promise(resolve => setTimeout(resolve, ms))))(5000);
  }
}

export async function actTick({ env = process.env, root = workRoot(env), deps = {} } = {}) {
  const act = readStanding({ root }).act;
  if (!act || ['done', 'stopped'].includes(act.state)) return act;
  const release = act.release;
  const github = deps.github || tagGithub(release.path);
  const save = patch => updateStanding({ root, lock: deps.lock }, record => {
    if (record.act?.started !== act.started) return null;
    Object.assign(record.act, patch);
    return record.act;
  });
  const runs = github.runs(act.tag, true).filter(run => !act.known.includes(String(run.id)));
  const run = act.runId ? runs.find(r => String(r.id) === act.runId) : runs.at(-1);
  if (!run) {
    if (act.state === 'dispatching') {
      // The workflow's take-back is idempotent, including on loss of this
      // request's response. Later ticks first look for the accepted dispatch.
      return updateStanding({ root, lock: deps.lock }, record => {
        if (record.act?.started !== act.started || record.act.state !== 'dispatching') return record.act;
        github.takeBack(act.tag);
        record.act.state = 'running';
        return record.act;
      });
    }
    if (Date.now() - Date.parse(act.started) > 120000) return save({ state: 'stopped', why: `take-back run not found — ${handTakeBack(release)}` });
    return act;
  }
  if (!act.runId) save({ runId: String(run.id) });
  if (run.status !== 'completed') return act;
  if (act.retryAttempt && run.run_attempt <= act.retryAttempt) {
    if (Date.now() - Date.parse(act.retryRequestedAt) > 120000) return save({ state: 'stopped', why: `take-back retry not acknowledged — ${handTakeBack(release)}` });
    return act;
  }
  const receipt = github.receipt(act.tag, run);
  if (validReceipt(receipt, release, run, true) && receipt.reason === 'dictionary-run-active') {
    if (!await clearDictionary(release.path, env, deps)) return act;
    if (save({ retryAttempt: run.run_attempt, retryRequestedAt: new Date().toISOString() })) github.rerun(run);
    return act;
  }
  if (validReceipt(receipt, release, run, true) && receipt.ok && run.conclusion === 'success') {
    const version = await (deps.fetchVersion || fetchLive)(env).catch(() => null);
    const sha = release.receipt.live_before;
    const build = version && sha.startsWith(version.commit_full || version.commit || '!') ? version.build || '' : '';
    const key = { started: act.started, sha };
    const note = `${short(release.sha)} is taken back — ${short(sha)} is live again`;
    const row = recordEnd(key, { outcome: DEPLOYED, holder: 'mc deploy take-back', build, live_commit: sha, live_build: build, note,
      takes_back: release.started, takes_back_sha: release.sha, takes_back_why: 'take-back by tag',
      take_back: 'no', take_back_why: 'a take-back is not taken back by itself',
      ...versionCells({ before: receipt.versions_before, made: receipt.versions_after }) }, env);
    return save({ state: 'done', row });
  }
  return save({ state: 'stopped', why: `the take-back of ${short(release.sha)} stopped — ${receipt?.reason || 'no result'}; ${handTakeBack(release)}` });
}
