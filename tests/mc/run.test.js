import { readSignalsState, signalsLine, signalsStatePath } from '../../src/mc/signals-state.js';
import { readDependencySignals } from '../../src/mc/dependency-signals.js';
import { collectSignals, digestSignals, writeSignals } from '../../src/mc/helper-signals.js';
import { parseState } from '../../src/mc/helper-collect.js';
import { failureCountSignals } from '../../src/mc/helper-failure-counts.js';
import { createDiskPressure } from '../../src/mc/disk-pressure.js';
import { mcCleanup, pressureSteps } from '../../src/mc/disk-admission.js';
import { runCleanup } from '../../src/mc/cleanup-run.js';
import { createCleanup, liveCleanup } from '../../src/mc/cleanup.js';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { getPriority } from 'node:os';
import { tidyCommand } from '../../src/mc/commands/tidy.js';
import * as codexAdapter from '../../src/adapters/codex.js';
import { effortArgs as codexEffortArgs } from '../../src/adapters/codex.js';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { attemptDeadline, deployCheckTick, killGroup, statePath as deployCheckState, writeVerdictFile } from '../../src/mc/deploy-check.js';
import { DEPLOYED as DEPLOY_ROW, readDeploys, recordEnd, recordStart } from '../../src/mc/deploys.js';
import { answerHeldDeployMend, publishDeployMend, readDeployMends, recordRepaired, requestDeployRepair } from '../../src/mc/deploy-repair.js';
import { answerHeldMend, answerMainMend, publishMainMend, readMainMends, requestMainRepair, takeProductionReds, updateMainMends } from '../../src/mc/main-repair.js';
import { endRepairRecord, openRepairRecord } from '../../src/mc/production-repair.js';
import { MEMORY_MIN_FREE_PERCENT, RUNNER_LOG_MAX_BYTES, createRunner, dockerNote, realDeps, runLoop, UPDATE_POLL_MS } from '../../src/mc/run.js';
import { newRecord, readRecord, writeRecord } from '../../src/mc/programme-record.js';
import { interruptedRepairCut } from '../../src/mc/repair-cut.js';
import { repairSnapshot } from '../../src/mc/repair-manifest.js';
import { repairGoalAdmission } from '../../src/mc/repair-reconcile.js';
import { REPAIR_HANDOFF } from '../../src/mc/repair-delivery.js';
import { freeMemoryPercent } from '../../src/mc/dev-servers.js';
import { rotateIfLarge } from '../../src/mc/logger.js';
import { COOLDOWN_MS, EVENTS_KEEP, POLL_MS } from '../../src/mc/disk-pressure.js';
import { MOVE_POLL_MS, startMove } from '../../src/mc/move.js';
import { PREPARATION_SCHEMA, preparationPath } from '../../src/mc/deploy-prepare-record.js';
import { STANDING_SCHEMA, standingPath } from '../../src/mc/deploy-standing.js';
import { SESSION_CARE_MS } from '../../src/mc/session-priority.js';
import { buildSessionCount, noProgressStreak, parseGoal, parseLog, redMergeText, STAGES } from '../../src/mc/goals.js';
import { seenAreas, trippedAreas } from '../../src/mc/review-verdict.js';
import { mcCheckout, startRunner } from '../../src/mc/run-control.js';
import { learningMarkerPath } from '../../src/mc/desk-learning.js';
import { billingRoute, RESERVE_DISABLED_EXIT, RESERVE_UNAVAILABLE_EXIT } from '../../src/mc/billing-route.js';
import { collectClaudeCapacity, makeClaudeUsageReader } from '../../src/mc/claude-capacity.js';
import { TIDY_KIND, tsvHeader, tsvRow } from '../../src/mc/run-plan.js';
import * as claudeAdapter from '../../src/adapters/claude-code.js';
import * as agyAdapter from '../../src/adapters/antigravity-cli.js';
import { expandRoleIncludes, sharedRoleText, textDigest } from '../../src/mc/roles.js';
import { applyObservation, applyRefusal, normaliseCapacity, observeClaudeStream, providerAt } from '../../src/mc/model-capacity.js';
import { DEFAULT_CATALOG } from '../../src/mc/model-config.js';
import { claudeHostMissing } from '../../src/mc/claude-host.js';

/** The catalog these runner cases run on: the build list is claude opus then codex sol, as `large` was; the role lists are the defaults. */
const TEST_CATALOG = { ...DEFAULT_CATALOG, build: [{ tool: 'claude', model: 'opus', effort: 'medium' }, { tool: 'codex', model: 'gpt-6.2-sol', effort: 'high' }] };
import { goalField, goalJson, goalJsonV2, withGoal } from './_helpers/goal-file.js';
import { run as goalCommand } from '../../src/mc/commands/goal.js';
import { run as martinCommand } from '../../src/mc/commands/martin.js';
import { deskBudget, deskSettingsPath } from '../../src/mc/desk-budget.js';
import { readCanonRole } from '../../src/mc/roles.js';
import { LOCK_HELD } from '../../src/mc/runner-lock.js';
import { deskItemId, itemDirectory, writeDeskItem, listDeskItems, syncDeskItems } from '../../src/mc/desk-items.js';
import { readStanding } from '../../src/mc/deploy-standing.js';
import { prepareTag, releaseTick } from '../../src/mc/release-tag.js';
import { deskItemQuestion } from '../../src/mc/desk-items.js';
import { addLesson, lessonsDir, listLessons, renderLesson } from '../../src/mc/desk-lessons.js';
import { run as learningCommand } from '../../src/mc/commands/learning.js';
import { run as programmesCommand } from '../../src/mc/commands/programs.js';
import { run as gitRun } from '../../src/mc/git.js';
import { diagnoseGithub, githubFailures } from '../../src/mc/github-backoff.js';
import { githubLine } from '../../src/mc/page-render.js';
import { lessonsReading } from '../../src/mc/page-maintenance.js';
import { openFilesIn } from '../../src/mc/standing.js';
import { fixture as decisionLane, result as decisionResult } from './_helpers/decision-fixture.js';

/**
 * The project a path under the fixture's root belongs to: `/w/step/<p>/…`
 * (ruling 39) or `/w/<p>/…`, an area from before `step/`.
 */
const areaOf = (path) => { const parts = String(path).split('/'); return parts[2] === 'step' ? parts[3] : parts[2]; };

/**
 * A plan of `plans` as `~/mc/programs/` holds it: naming its repository in
 * `repo`, written first so the plan's own text stays as the test wrote it. A
 * text that is not a JSON object names none.
 */
const namingRepo = (text, repo) => (/^\s*\{/u.test(text) ? text.replace(/^\s*\{/u, `{\n  "repo": ${JSON.stringify(repo)},`) : text);

/** The capacity snapshot a fixture holds in memory (ruling 59), read and written whole as model-capacity.js does on disk. */
function capacityHandle(initial = null) {
  let state = normaliseCapacity(initial);
  return { read: () => state, write: (next) => { state = normaliseCapacity(next); } };
}
/** The instant a fixture's clock starts at, and the snapshots below are observed at. */
const ROUTING_NOW = new Date('2026-08-29T10:00:00Z');
const windowAt = (fraction) => ({ fraction_used: fraction, resets_at: '2026-08-29T13:00:00Z' });
const LUNA = [{ id: 'gpt-6-luna', efforts: ['high'] }];
/** What each provider was seen to have, as the runner holds it at ROUTING_NOW: its usage fraction, and a refusal until an instant. */
function capacityWith({ claude = null, codex = null, refuse = {} } = {}) {
  let state = normaliseCapacity(null);
  if (claude !== null) state = applyObservation(state, 'claude', { windows: { five_hour: windowAt(claude), seven_day: windowAt(claude) } }, ROUTING_NOW);
  if (codex !== null) state = applyObservation(state, 'codex', { windows: { primary: windowAt(codex), secondary: windowAt(codex) }, models: LUNA }, ROUTING_NOW);
  for (const [provider, until] of Object.entries(refuse)) state = applyRefusal(state, provider, until);
  return state;
}

/**
 * A whole runner on fakes: a work root in memory, two repositories whose
 * plans (`plans`, per repository) are under `/w/programs/prog/`, git/gh/tmux
 * answered from tables, and a "session" that returns what the test says.
 * Nothing starts, nothing is written outside `files`.
 */
function fixture({ root = '/w', plans = {}, queue = '', session, gh = {}, dirty = [], unmerged = [], live = [], areas = {}, conflicts = {}, mergeRefused = [], headFiles = {}, mergeLeft = [], roles = true, livePids = [], now = '2026-08-29T10:00:00Z', runs = null, collect = okCollect, helperTurn = okTurn, inbox = [], projectLog = {}, archive = {}, landed = [], removeFails = [], heads = {}, openPrs = {}, prsFail = [], refs = {}, fetchFails = [], rounds = {}, rebaseFails = [], prFiles = {}, block = {}, commitFails = [], conflicted = [], merged = {}, tips = {}, mergeRows = {}, stopResults = {}, revList = {}, notInMain = [], gateBusy = [], attach = { ok: true, state: 'attached', why: 'reused' }, nightly = async () => ({ at: null, started: [], running: [], waiting: [], stopped: false, done: Promise.resolve([]) }), capacity = null } = {}) {
  const files = { [`${root}/queue.md`]: queue };
  if (runs != null) files[`${root}/runner/log/runs.tsv`] = runs;
  const dirs = new Set([root]);
  // `~/mc/intake/` as the drain finds it. `decisions-archive/` is there in
  // reality and is a directory, so the fixture keeps one: a drain that took it
  // would archive an archive.
  if (inbox.length) {
    dirs.add(`${root}/intake`);
    dirs.add(`${root}/intake/decisions-archive`);
    files[`${root}/intake/decisions-archive/mc-2.md`] = '# an answered decision';
    for (const name of inbox) files[`${root}/intake/${name}`] = `# ${name}`;
  }
  const env = { MC_WORK_ROOT: root, MC_REPOS_HOME: '/home' };
  const repos = { memoro: '/home/memoro', 'memoro-cli': '/home/memoro-cli' };
  for (const repo of Object.keys(repos)) files[`${repos[repo]}/.git`] = '';
  // Areas that already exist: name -> { repo, planText } — the plan is on the branch too.
  for (const [name, area] of Object.entries(areas)) {
    files[`${root}/${name}/${area.repo}/.git`] = '';
    dirs.add(`${root}/${name}`);
    // The checkout itself, not only its `.git`: `runStep` asks whether the
    // worktree is there before it makes one, and an area whose directory does
    // not exist was quietly re-created from origin/main — which overwrote the
    // very plan the fixture had put on its branch.
    dirs.add(`${root}/${name}/${area.repo}`);
    if (area.plan) {
      files[`${root}/${name}/${area.repo}/docs/project/${area.programme}/${name}/PLAN.json`] = area.plan;
      dirs.add(`${root}/${name}/${area.repo}/docs/project`);
    }
    for (const [file, text] of Object.entries(area.decisions || {})) {
      files[`${root}/${name}/decisions/${file}`] = text;
      dirs.add(`${root}/${name}/decisions`);
    }
  }
  // `plans` as `/w/programs/prog/<project>/PLAN.json`, read at every call so a
  // test that changes `plans` mid-run changes what the runner reads; a file the
  // test or the runner wrote at that path wins.
  const held = () => {
    const out = {};
    for (const [repoName, projects] of Object.entries(plans)) {
      for (const [project, text] of Object.entries(projects || {})) {
        if (text != null) out[`${root}/programs/prog/${project}/PLAN.json`] = namingRepo(text, repoName);
      }
    }
    return out;
  };
  const log = [];
  const aborted = new Set();
  const calls = { stopped: [], git: [], gh: [], sessions: [], added: [], removed: [], collects: [], turns: [], rm: [], moved: [], rmdirs: [], rmScratch: [], checkouts: [], rounds: [], docsRounds: [], ticks: [], shelved: [], attached: [], sweeps: [] };
  /** `/w/runner/archive/<repo>` — the worktree the runner archives in. */
  const archiveRoot = `${root}/runner/archive`;
  /** `/w/runner/block/<repo>` — and the one it writes a blocked step in. */
  const blockRoot = `${root}/runner/block`;
  // A snapshot of the work root taken inside every session call — the only
  // way to see the files that exist only while a step is in flight.
  const duringSession = [];
  // A scratch directory's mtime, by path; one not named here is as old as `now`.
  const scratchAges = {};
  const sweepAnswer = () => ({ removed: [], kept: [] });
  const sweepHook = { answer: null };
  const deps = {
    env,
    // The runner and tidy share this short owner/allocation lock. Fixture
    // work stays synchronous while exercising the same critical sections.
    lock: (_root, fn) => fn(),
    now: () => new Date(now),
    sleep: async () => {},
    // What `lanes.json` says, from the fixture rather than from the machine
    // running the suite: `runLoop` reads it at start, and without this a test
    // would answer to whatever `mc run lanes` was last set to on this laptop.
    laneCount: () => ({ lanes: 2 }),
    // Stay-awake from the fixture too: the real one spawns `caffeinate -w` and
    // runs `pmset`, and every unattended runLoop here left a caffeinate behind
    // for as long as the test file lived (17 in one hung run, 2026-10-19).
    keepAwake: () => ({ ok: true, pid: 0, flags: [], note: 'fixture' }),
    onACPower: () => true,
    tmuxHas: (name) => live.includes(name.replace(/^mc-/u, '')),
    // The liveness test the loop's own refusal uses. A table, not `ps`: a
    // fixture pid that happened to be a real process on the machine running
    // the suite would make these tests answer to something outside them.
    alive: (pid) => livePids.includes(Number(pid)),
    exists: (p) => p in files || dirs.has(p) || p in held(),
    read: (p) => files[p] ?? held()[p] ?? null,
    list: (p) => {
      // `step/<p>` is listed as `step`, as a directory listing would.
      if (p === root) return [...new Set(Object.keys(areas).map((name) => name.split('/')[0]))];
      const prefix = `${p}/`;
      const seen = new Set();
      for (const key of [...Object.keys(files), ...Object.keys(held())]) if (key.startsWith(prefix)) seen.add(key.slice(prefix.length).split('/')[0]);
      return [...seen];
    },
    // Files only — what `readdirSync(dir, { withFileTypes: true })` filtered to
    // `isFile()` answers, so the drain never takes a directory for an item.
    files: (p) => {
      const prefix = `${p}/`;
      return Object.keys(files)
        .filter((key) => key.startsWith(prefix) && !key.slice(prefix.length).includes('/'))
        .map((key) => key.slice(prefix.length))
        .filter((name) => !dirs.has(`${p}/${name}`));
    },
    write: (p, t) => { files[p] = t; },
    append: (p, t) => { files[p] = (files[p] || '') + t; },
    // Closing a workarea moves everything it kept and then takes the empty
    // folder: both are recorded, so a test can say what was moved where.
    move: (from, to) => {
      const prefix = `${from}/`;
      let moved = false;
      for (const key of Object.keys(files)) {
        if (key !== from && !key.startsWith(prefix)) continue;
        files[key === from ? to : to + key.slice(from.length)] = files[key];
        delete files[key];
        moved = true;
      }
      for (const dir of [...dirs]) if (dir === from || dir.startsWith(prefix)) { dirs.delete(dir); dirs.add(to + dir.slice(from.length)); moved = true; }
      calls.moved.push([from, to]);
      return moved;
    },
    rmdir: (p) => {
      dirs.delete(p);
      calls.rmdirs.push(p);
      return true;
    },
    // A closing workarea's dev servers: recorded with how many git calls had
    // been made, so a test can say the stop came before `git worktree remove`.
    stopServersUnder: (path, options) => {
      calls.stopped.push({ path, reason: options?.reason, gitCallsBefore: calls.git.length });
      return stopResults[path] || { stopped: [], failed: [] };
    },
    writeJson: (p, v) => { files[p] = `${JSON.stringify(v, null, 2)}\n`; },
    remove: (p) => { if (!(p in files)) return false; delete files[p]; calls.removed.push(p); return true; },
    // The scratch directories of `/w/runner/scratch/`, with an age each.
    mkdir: (p) => { dirs.add(p); },
    // The end-of-session sweep of this session's exports (scratch.js). What it saw is recorded at the call: the end marker and the
    // finalized log of this session, so a test can say the cleaner ran after both. Answered empty unless a test says otherwise.
    sweepExports: async (scratch) => {
      const marker = JSON.parse(files[`${scratch}/.mc-scratch.json`] || 'null');
      const stem = scratch.split('/').at(-1);
      calls.sweeps.push({ scratch, ended: Boolean(marker?.ended), logged: `/w/runner/log/${stem}.jsonl` in files });
      return sweepHook.answer ? sweepHook.answer(scratch) : sweepAnswer(scratch);
    },
    scratchDirs: (p) => [...dirs].filter((d) => d.startsWith(`${p}/`) && !d.slice(p.length + 1).includes('/'))
      .map((d) => ({ name: d.slice(p.length + 1), mtimeMs: scratchAges[d] ?? Date.parse(now) })),
    rmTree: (p) => { dirs.delete(p); calls.rmScratch.push(p); return true; },
    // The archive moves a done project's directory: recorded here, not moved, as the fixture's files are not the disk's.
    shelve: (dir, programme, project) => { calls.shelved.push([dir, programme, project]); return `/w/archive/projects/${programme}/${project}`; },
    // The model catalog and the capacity snapshot (ruling 59): the defaults, and the snapshot a test
    // starts from, read and written back through `deps.capacity`.
    catalog: () => structuredClone(TEST_CATALOG),
    capacity: capacityHandle(capacity),
    pid: 4242,
    addWorktree: ({ name, repo }) => {
      const repoName = repo.split('/').at(-1);
      const project = name.split('/').at(-1);
      calls.added.push(name);
      files[`${root}/${name}/${repoName}/.git`] = '';
      dirs.add(`${root}/${name}`);
      const text = plans[repoName]?.[project];
      if (text) {
        files[`${root}/${name}/${repoName}/docs/project/prog/${project}/PLAN.json`] = text;
        dirs.add(`${root}/${name}/${repoName}/docs/project`);
      }
      return { ok: true, path: `${root}/${name}/${repoName}` };
    },
    // The attach before a step, faked: `calls.attached` says where it ran and how
    // many sessions had been launched by then.
    attachDeps: async (worktree) => { calls.attached.push({ worktree, sessionsBefore: calls.sessions.length }); return attach; },
    collect: async (options) => { calls.collects.push(options); return collect(options); },
    helperTurn: async (options) => { calls.turns.push(options); return helperTurn(options); },
    // The full runs' pass, faked: what proves it ran is `calls.ticks` and its row.
    nightlyTick: async (options) => { calls.ticks.push(options); return nightly(options); },
    // The one door, faked (ruling 30): the merger's queue. What the real
    // `queueMerge` writes first — the step `landing` with its pull request —
    // is written here into the fixture's register; the job itself is
    // `calls.rounds`. No merger runs: what it answers is each test's to say.
    queueMerge: (options) => {
      calls.rounds.push(options);
      void rounds;
      if (options.step) {
        const at = `${root}/runner/projects/${options.step.project}.json`;
        const entry = JSON.parse(files[at]);
        entry.steps[options.step.index] = { ...entry.steps[options.step.index], status: 'landing', pr: options.pr, session: null };
        files[at] = JSON.stringify(entry);
      }
      return { place: 0, merger: { pid: 9, started: true }, already: false };
    },
    docsMerge: async (options) => {
      calls.docsRounds.push(options);
      // Two docs pull requests go through this door — the archive's and the
      // blocked step's — and they are told apart by the worktree they were
      // opened in, so a test can refuse one without refusing the other.
      const table = options.repoPath.startsWith(`${blockRoot}/`) ? block : archive;
      const a = table[Object.keys(table).find((r) => options.repoPath.endsWith(`/${r}`)) || ''] || {};
      return a.mergeFails
        ? { ok: false, merged: false, stopped_at: 'merge', reason: 'nope', pr: { number: options.pr } }
        : { ok: true, merged: true, merged_into: 'main', pr: { number: options.pr } };
    },
    // The repositories whose gate lane a round holds (gate-lock.js): none unless a test says so.
    gateBusy: (name) => gateBusy.includes(name),
    role: (kind) => (roles ? { name: kind, overlay: `ROLE ${kind}` } : null),
    // `modelArgs` guards on a missing model exactly as both real adapters do:
    // no model named means no flag, not `--model null`. Effort and advisor
    // are the claude adapter's own, so a step's argument list here is the
    // one claude gets.
    launch: (tool) => ({
      ok: true, id: tool === 'codex' ? 'codex' : 'claude-code', shortName: tool,
      adapter: tool === 'codex'
        ? { modelArgs: (m) => (m ? ['--model', m] : []) }
        : { modelArgs: (m) => (m ? ['--model', m] : []), effortArgs: claudeAdapter.effortArgs, advisorArgs: claudeAdapter.advisorArgs },
      spec: { bin: `/bin/${tool}` },
    }),
    session: (call) => { calls.sessions.push(call); duringSession.push(structuredClone(files)); return session(call); },
    log: (line) => log.push(line),
    git: (cwd, args) => {
      calls.git.push([cwd, ...args]);
      const repoName = Object.keys(repos).find((r) => cwd === repos[r]);
      // The branch's own last committed copy of a file. Nothing in the runner
      // reads this any more (`planOf` lost `fromHead` on 2026-09-08); it is
      // kept so a test can assert that HEAD is not read at all.
      if (args[0] === 'show' && String(args[1]).startsWith('HEAD:')) {
        const at = args[1].slice('HEAD:'.length);
        const held = (headFiles[areaOf(cwd)] || {})[at];
        return { ok: true, stdout: held ?? files[`${cwd}/${at}`] ?? '' };
      }
      if (args[0] === 'ls-tree' && repoName) {
        return { ok: true, stdout: Object.keys(plans[repoName] || {}).map((n) => `docs/project/prog/${n}/PLAN.json`).join('\n') };
      }
      if (args[0] === 'show' && repoName) {
        // The project log is read straight off origin/main at the end of a
        // round: it is what says a folder was a project once its plan has gone.
        if (args[1].endsWith(':docs/project/project_log.md')) {
          return { ok: true, stdout: projectLog[repoName] ?? '' };
        }
        const name = args[1].split('/').at(-2);
        return { ok: true, stdout: (plans[repoName] || {})[name] };
      }
      // `git worktree add -b <branch> <path> origin/main` in a repository:
      // origin/main checked out, which here is its plans and its project log.
      // `git worktree remove <path>` — the checkout is handed back, so its
      // files go with it and the folder above is left holding its filing.
      // `--force` is the archive worktree being taken down, which the archive
      // tests read the files of afterwards; only a workarea's is emptied here.
      if (args[0] === 'worktree' && args[1] === 'remove' && args[2] !== '--force') {
        const prefix = `${args.at(-1)}/`;
        for (const key of Object.keys(files)) if (key.startsWith(prefix)) delete files[key];
        for (const dir of [...dirs]) if (dir === args.at(-1) || dir.startsWith(prefix)) dirs.delete(dir);
        return { ok: !removeFails.includes(areaOf(args.at(-1))), stdout: '' };
      }
      if (args[0] === 'worktree' && args[1] === 'add' && repoName) {
        const path = args[4];
        for (const [name, text] of Object.entries(plans[repoName] || {})) files[`${path}/docs/project/prog/${name}/PLAN.json`] = text;
        files[`${path}/docs/project/project_log.md`] = projectLog[repoName] ?? '';
        return { ok: true, stdout: '' };
      }
      if (args[0] === 'rm') {
        const prefix = `${cwd}/${args.at(-1)}/`;
        calls.rm.push(args.at(-1));
        for (const key of Object.keys(files)) if (key.startsWith(prefix)) delete files[key];
        return { ok: true, stdout: '' };
      }
      if (args[0] === 'remote') return { ok: true, stdout: `git@github.com:o/${repoName || 'r'}.git` };
      if (args[0] === 'log') return { ok: true, stdout: 'abc1234' };
      // A merge left in a workarea is a dirty worktree too — `UU` is what
      // `git status --porcelain` writes for a path it stopped on, and the
      // round skips the project on it exactly as it does on a modified file.
      if (args[0] === 'status') {
        // A merge in progress with its rows as git writes them; once aborted,
        // only what a merge does not own is left — a worktree change or an
        // untracked file (second column not blank), never a staged row.
        const rows = mergeRows[areaOf(cwd)];
        if (rows) {
          const left = aborted.has(cwd) ? rows.filter((row) => row[1] !== ' ' && !/^(?:DD|AU|UD|UA|DU|AA|UU)/u.test(row)) : rows;
          return { ok: true, stdout: left.join('\n') };
        }
        if (unmerged.some((d) => cwd.includes(`/${d}/`))) return { ok: true, stdout: 'UU canon/roles/step.md\n?? scratch.md' };
        return { ok: true, stdout: dirty.some((d) => cwd.includes(`/${d}/`)) ? ' M x' : '' };
      }
      // A fetch a workarea cannot do: `syncMain` gives up on it, and no
      // reading of the files could have known beforehand.
      if (args[0] === 'fetch' && fetchFails.includes(areaOf(cwd))) return { ok: false, stdout: '', stderr: 'could not read from remote' };
      if (args[0] === 'merge' && args[1] === '--abort') { aborted.add(cwd); return { ok: true, stdout: '' }; }
      if (args[0] === 'merge' && args.includes('origin/main')) {
        const name = areaOf(cwd);
        if (mergeRefused.includes(name)) return { ok: false, stdout: '', stderr: 'fatal: refusing to merge unrelated histories' };
        return conflicts[name] ? { ok: false, stdout: '', stderr: 'CONFLICT' } : { ok: true, stdout: '' };
      }
      if (args[0] === 'diff') return { ok: true, stdout: (conflicts[areaOf(cwd)] || []).join('\n') };
      // `rev-parse -q --verify MERGE_HEAD` asks whether the session left the
      // merge unfinished — `mergeLeft` names the workareas where it did, and
      // the answer is otherwise no. `rev-parse origin/main^{tree}` is
      // branchLanded's base.
      if (args[0] === 'rev-parse') {
        if (args.at(-1) === 'MERGE_HEAD') return { ok: mergeLeft.includes(areaOf(cwd)) || (areaOf(cwd) in mergeRows && !aborted.has(cwd)), stdout: 'mergehead' };
        if (args[1] === 'origin/main^{tree}') return { ok: true, stdout: 'basetree' };
        // `rev-parse --abbrev-ref HEAD` in a workarea's checkout: the branch
        // it actually sits on. `heads` names the ones that are not the folder.
        if (args[1] === '--abbrev-ref') {
          const head = heads[areaOf(cwd)];
          return head ? { ok: true, stdout: head } : { ok: false, stdout: '' };
        }
        // `rev-parse -q --verify refs/heads/<b>` — has this workarea that
        // branch at all? The same `refs` table the checkout below answers
        // from, so the round and the reading cannot be told two things.
        if (args.includes('--verify')) {
          const ref = String(args.at(-1)).replace(/^refs\/heads\//u, '');
          return { ok: (refs[areaOf(cwd)] || [areaOf(cwd)]).includes(ref), stdout: 'deadbee' };
        }
        // `rev-parse HEAD` of a goal worktree (the progress reading of a build session): by default
        // every reading is a new commit, so a session in an ordinary test is one that made progress.
        // A test of the stop on no progress answers it itself (`noProgressFixture`).
        if (args.join(' ') === 'rev-parse HEAD') return { ok: true, stdout: `moved-${calls.git.length}\n` };
        // `rev-parse <branch>`: the tip `freshBranch` compares to the merged head.
        if (args.length === 2) return { ok: true, stdout: tips[args[1]] || `tip-${args[1]}` };
        return { ok: false, stdout: '' };
      }
      if (args[0] === 'merge-tree' && conflicted.includes(args.at(-1))) return { ok: false, stdout: 'CONFLICT' };
      if (args[0] === 'merge-tree') return { ok: true, stdout: landed.includes(args.at(-1)) ? 'basetree' : 'othertree' };
      // Where a stacked branch left its base, and the replay onto the squash
      // that landed under it. `rebaseFails` names the branches that conflict.
      // A branch's commits that the merged head lacks (`rev-list`, the range
      // `<head>...<branch>`), and which of them origin/main already has by
      // patch. `revList` answers the first, `notInMain` the second.
      if (args[0] === 'rev-list') { const range = args.find((a) => a.includes('...')); if (range in revList) return { ok: true, stdout: revList[range] }; }
      if (args[0] === 'merge-base' && args[1] === '--is-ancestor' && notInMain.includes(args[2])) return { ok: false, stdout: '' };
      if (args[0] === 'merge-base') return { ok: true, stdout: `forked-${args.at(-1)}` };
      if (args[0] === 'rebase') return { ok: !rebaseFails.includes(args.at(-1)), stdout: '', stderr: 'CONFLICT' };
      // The branches that already exist, local and on the remote — what
      // `<name>-<n>` has to step over. `refs` names them per workarea.
      if (args[0] === 'for-each-ref') return { ok: true, stdout: (refs[areaOf(cwd)] || []).join('\n') };
      if (args[0] === 'ls-remote') return { ok: true, stdout: (refs[areaOf(cwd)] || []).map((b) => `deadbee\trefs/heads/${b}`).join('\n') };
      if (args[0] === 'checkout' && args.includes('-b')) { calls.checkouts.push([cwd, args[args.indexOf('-b') + 1]]); heads[areaOf(cwd)] = args[args.indexOf('-b') + 1]; return { ok: true, stdout: '' }; }
      // `git checkout -q <branch>` — the repair path standing on the branch its
      // pull request is on. It works when the workarea has that branch, which
      // is the one fact `refs` holds.
      if (args[0] === 'checkout' && args.length === 3 && args[1] === '-q') {
        const area = areaOf(cwd);
        if (!(refs[area] || [area]).includes(args[2])) return { ok: false, stdout: '', stderr: `error: pathspec '${args[2]}' did not match` };
        calls.checkouts.push([cwd, args[2]]);
        heads[area] = args[2];
        return { ok: true, stdout: '' };
      }
      // A commit this workarea will not make — the merge of origin/main
      // resolved and refused, which is a fact about the workarea and blocks the
      // step. Named per workarea, so the block's own commit is never the one
      // that fails.
      if (args[0] === 'commit' && commitFails.includes(areaOf(cwd))) {
        return { ok: false, stdout: '', stderr: 'error: could not commit' };
      }
      // `git branch --show-current`: the branch the workarea stands on, which
      // is the folder's name unless `heads` says otherwise.
      if (args[0] === 'branch') return { ok: true, stdout: heads[areaOf(cwd)] || areaOf(cwd) };
      return { ok: true, stdout: '', stderr: '' };
    },
    gh: (cwd, args) => {
      calls.gh.push([cwd, ...args]);
      // The archive PR: opened in `/w/runner/archive/<repo>`, and asked for
      // in the repository itself ("is one still open from an earlier round?").
      const repoName = Object.keys(repos).find((r) => cwd === repos[r]);
      if (repoName) {
        // Which files a merged pull request changed, asked of GitHub in the
        // repository itself after the gate landed it — `prFiles` per number,
        // and a pull request nobody named changed nothing interesting.
        if (args[1] === 'view' && args.includes('files')) {
          return { ok: true, stdout: (prFiles[Number(args[2])] || ['README.md']).join('\n') };
        }
        // The round's own question: every open PR of the repository, asked
        // once beside the fetch in `queue()`.
        if (args.includes('--limit')) {
          if (prsFail.includes(repoName)) return { ok: false, stdout: '', stderr: 'gh: not logged in' };
          return { ok: true, stdout: JSON.stringify(openPrs[repoName] || []) };
        }
        const stale = archive[repoName]?.openFromEarlierRound;
        return { ok: true, stdout: stale ? String(stale) : '' };
      }
      if (cwd.startsWith(`${archiveRoot}/`) || cwd.startsWith(`${blockRoot}/`)) {
        const inBlock = cwd.startsWith(`${blockRoot}/`);
        const table = inBlock ? block : archive;
        const a = table[cwd.slice((inBlock ? blockRoot : archiveRoot).length + 1)] || {};
        const number = a.number ?? (inBlock ? 950 : 900);
        if (args[1] === 'create') return a.createFails ? { ok: false, stdout: '', stderr: 'no' } : { ok: true, stdout: `https://github.com/o/r/pull/${number}\n` };
        if (args[1] === 'list') return { ok: true, stdout: String(number) };
        if (args[1] === 'view' && args.includes('mergeable')) return { ok: true, stdout: 'MERGEABLE' };
        if (args[1] === 'view' && args.includes('title')) return { ok: true, stdout: 'Archive' };
        if (args[1] === 'merge') return a.mergeFails ? { ok: false, stdout: '', stderr: 'nope' } : { ok: true, stdout: '' };
        return { ok: true, stdout: '' };
      }
      // A workarea's own checkout: what this project has open *now*, asked
      // again after the session because the session is what changed it.
      // `gh[name]` is one pull request or a stack of them; a head nobody named
      // is the branch the workarea stands on.
      const name = areaOf(cwd);
      // What GitHub says merged from a branch: `merged[branch]` is the list, or
      // the word 'fails' for a `gh` that cannot answer.
      if (args[1] === 'list' && args.includes('merged')) {
        const answer = merged[args[args.indexOf('--head') + 1]];
        if (answer === 'fails') return { ok: false, stdout: '', stderr: 'gh: not logged in' };
        return { ok: true, stdout: JSON.stringify(answer || []) };
      }
      const opened = [gh[name]].flat().filter(Boolean).map((pr) => ({
        number: pr.number,
        title: pr.title || 't',
        isDraft: Boolean(pr.isDraft),
        headRefName: pr.head || heads[name] || name,
        baseRefName: pr.base || 'main',
      }));
      if (args[1] === 'list') return { ok: true, stdout: JSON.stringify(opened) };
      if (args[1] === 'edit') return { ok: true, stdout: '' };
      return { ok: true, stdout: '' };
    },
  };
  return { deps, files, dirs, scratchAges, log, calls, root, duringSession, sweepHook };
}

test('chores syncs a waiting goal item without adding a run row', async (t) => {
  const runLog='ts\tname\tkind\texit\tseconds\tpr\tturns\tinput\toutput\tcache_read\tcache_write\tsession\tnote\tland_seconds\tmodel\tclass\ttool\teffort\tbilling\tcost\n2026-08-29T09:00:00Z\thelper\thelper\t0\t0\t-\t-\t-\t-\t-\t-\t-\tsuccess,memoro,1-new\t-\t-\t-\t-\t-\t-\t-\n2026-08-29T09:00:00Z\thelper\thelper\t0\t0\t-\t-\t-\t-\t-\t-\t-\tsuccess,memoro-cli,1-new\t-\t-\t-\t-\t-\t-\t-\n';
  const f=fixture({runs:runLog}); const physical=mkdtempSync(join(tmpdir(),'mc-chores-desk-')); t.after(()=>rmSync(physical,{recursive:true,force:true}));
  const env={MC_WORK_ROOT:join(physical,'mc'),MC_HOME:join(physical,'mc-home')}; const home=join(env.MC_WORK_ROOT,'programs');
  const dir=join(home,'alpha','goals','waiting'); mkdirSync(dir,{recursive:true});
  const at='2026-11-14T10:00:00Z'; writeFileSync(join(dir,'GOAL.json'),goalJson({status:'Martin'}));
  writeFileSync(join(dir,'LOG.md'),`## ${at} · person · build · Martin\n\nComment: Martin is asked: Which option?\nOption a: A\nOption b: B\nRecommended: a\n`);
  f.deps.syncDeskItems=()=>syncDeskItems({env,home,now:()=>new Date(at)});
  const before=f.files[`${f.root}/runner/log/runs.tsv`] ?? null;
  const callsBefore=f.calls.sessions.length;
  await createRunner({deps:f.deps}).chores();
  const [item]=listDeskItems({env}); assert.equal(item.reference,'alpha/waiting'); assert.equal(item.state,'new');
  assert.equal(f.files[`${f.root}/runner/log/runs.tsv`] ?? null,before);
  assert.deepEqual(f.calls.sessions.slice(callsBefore),[], 'chores starts no session');
});

test('chores prepares no desk item: a new item waits as it is (Martin, 2026-11-21)', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'mc-prepare-round-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const f = fixture({ root });
  f.deps.env.MC_HOME = join(root, 'mc-home');
  const at = '2026-08-29T01:00:00Z';
  const item = { id: deskItemId('goal', 'example/item', at), kind: 'goal', reference: 'example/item', source_at: at, state: 'new' };
  f.deps.syncDeskItems = () => writeDeskItem(item, { env: f.deps.env });
  f.deps.deskPrepare = { billingRoute: () => ({ billing: 'plan' }), session: async () => assert.fail('no preparation turn') };
  const runner = createRunner({ deps: f.deps });
  await runner.chores();
  assert.equal(runner.runDeskPreparation, undefined, 'the runner has no preparation pass');
  assert.deepEqual(listDeskItems({ env: f.deps.env }).map(row => [row.id, row.state]), [[item.id, 'new']]);
});

/** A learning pass fixture: a real lessons store under a physical root, a fake session, the runner's own clock (2026-08-29T10:00Z). */
function learningFixture(t, { ages = [] } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'mc-learning-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const f = fixture({ root }); f.deps.env.MC_HOME = join(root, 'mc-home');
  const calls = [];
  f.deps.deskLearning = {
    launch: () => ({ ok: true, id: 'claude-code', spec: { bin: '/fake/claude' }, adapter: claudeAdapter }),
    billingRoute: () => ({ billing: 'plan' }),
    session: async call => { calls.push(call); return { status: 0, stdout: JSON.stringify({ type: 'result', num_turns: 1, total_cost_usd: 0.5 }), stderr: '' }; },
  };
  const parts = { happened: 'An item reached Martin that was not his.', rule: 'A rule that would have stopped it.', where: 'canon/roles/decision.md' };
  const add = (daysOld, n) => addLesson({ env: f.deps.env, kind: 'wrong-question', parts, by: 'decision', slug: `l${n}`, now: new Date(f.deps.now().getTime() - daysOld * 86_400_000) });
  ages.forEach((age, n) => assert.ok(add(age, n).lesson));
  const rows = runner => String(f.files[runner.paths.runs] ?? '').split('\n').map(line => line.split('\t')).filter(row => row[2] === 'learning');
  return { f, calls, add, rows, root };
}

test('chores starts no learning session with four open lessons, the youngest a day old', async (t) => {
  const l = learningFixture(t, { ages: [1, 2, 3, 4] });
  const runner = createRunner({ deps: l.f.deps });
  await runner.chores();
  assert.deepEqual(l.calls, []);
  assert.deepEqual(l.rows(runner), []);
});

test('chores starts one learning session with five open lessons: its role, headless, the first decision candidate, the lessons directory, a runs row', async (t) => {
  const l = learningFixture(t, { ages: [1, 1, 1, 1, 1] });
  const runner = createRunner({ deps: l.f.deps });
  await runner.chores();
  assert.equal(l.calls.length, 1);
  const [call] = l.calls;
  assert.equal(call.env.MC_ROLE, 'learning'); assert.equal(call.env.MC_HEADLESS, '1');
  assert.deepEqual([call.env.MC_TOOL, call.env.MC_MODEL], [TEST_CATALOG.decision[0].tool, TEST_CATALOG.decision[0].model], 'the first usable decision candidate');
  for (const name of ['MC_GOAL', 'MC_PROGRAMME']) assert.equal(call.env[name], undefined);
  assert.equal(call.cwd, join(l.root, 'martin', 'lessons'));
  assert.ok(call.args[call.args.indexOf('--append-system-prompt') + 1].includes(readCanonRole('learning').overlay), "the role's words");
  assert.deepEqual(l.rows(runner).map(row => [row[1], row[2], row[3]]), [['learning', 'learning', '0']]);
});

test('a learning pass sets aside a first decision candidate whose billing reads unavailable, or whose tool cannot launch, says it once and runs on the next one that routeClass chooses', async (t) => {
  const [first, second] = TEST_CATALOG.decision;
  assert.deepEqual([first.tool, second.tool], ['claude', 'codex'], 'the case needs two tools');
  const codexLaunch = { ok: true, id: 'codex', spec: { bin: '/fake/codex' }, adapter: codexAdapter };
  for (const [name, extra, why] of [
    ['billing', { billingRoute: (provider) => (provider === 'claude' ? { billing: 'unavailable', why: 'claude has no plan left' } : { billing: 'plan' }), launch: (tool) => (tool === 'codex' ? codexLaunch : { ok: true, id: 'claude-code', spec: { bin: '/fake/claude' }, adapter: claudeAdapter }) }, 'claude has no plan left'],
    ['launch', { launch: (tool) => (tool === 'codex' ? codexLaunch : { ok: false, hint: 'claude is not installed' }) }, 'claude is not installed'],
  ]) {
    const l = learningFixture(t, { ages: [1, 1, 1, 1, 1] });
    Object.assign(l.f.deps.deskLearning, extra);
    const runner = createRunner({ deps: l.f.deps });
    await runner.chores();
    assert.deepEqual(l.calls.map((call) => [call.env.MC_TOOL, call.env.MC_MODEL]), [[second.tool, second.model]], `${name}: the second candidate runs, chosen by routeClass without the first`);
    const said = l.f.log.filter((line) => line.includes('cannot read'));
    assert.equal(said.length, 1, `${name}: said once`);
    assert.ok(said[0].endsWith(`mc: learning pass: ${first.tool}:${first.model} cannot read — ${why}; trying the next reader`), said[0]);
  }
});

test('a learning pass with every decision candidate set aside starts no session and its stop names each candidate and why', async (t) => {
  const [first, second] = TEST_CATALOG.decision;
  const l = learningFixture(t, { ages: [1, 1, 1, 1, 1] });
  l.f.deps.deskLearning.launch = (tool) => (tool === 'codex' ? { ok: true, id: 'codex', spec: { bin: '/fake/codex' }, adapter: codexAdapter } : { ok: false, hint: 'claude is not installed' });
  l.f.deps.deskLearning.billingRoute = () => ({ billing: 'unavailable', why: 'codex has no plan left' });
  const runner = createRunner({ deps: l.f.deps });
  await runner.chores();
  assert.deepEqual(l.calls, []);
  assert.equal(l.f.log.filter((line) => line.includes('cannot read')).length, 2, 'each set-aside candidate is said once');
  const stop = `no reader can run: ${first.tool} ${first.model}: claude is not installed; ${second.tool} ${second.model}: codex has no plan left`;
  assert.ok(l.f.log.some((line) => line.includes(stop)), `the stop names the list: ${l.f.log.filter((line) => /learning/u.test(line)).join(' | ')}`);
});

test('chores starts one learning session when one lesson is seven days old, and none at six days', async (t) => {
  const young = learningFixture(t, { ages: [6] }), old = learningFixture(t, { ages: [7] });
  await createRunner({ deps: young.f.deps }).chores();
  await createRunner({ deps: old.f.deps }).chores();
  assert.deepEqual([young.calls.length, old.calls.length], [0, 1]);
});

test('a second chores round the same UTC day starts no second learning session, and the next day does', async (t) => {
  const l = learningFixture(t, { ages: [1, 1, 1, 1, 1] });
  const runner = createRunner({ deps: l.f.deps });
  await runner.chores(); await runner.chores();
  assert.equal(l.calls.length, 1);
  const next = createRunner({ deps: { ...l.f.deps, now: () => new Date('2026-08-30T00:05:00Z') } });
  await next.chores();
  assert.equal(l.calls.length, 2);
});

test('a reached desk ceiling starts no learning session, and a reached ceiling is lifted by off', async (t) => {
  const l = learningFixture(t, { ages: [1, 1, 1, 1, 1] });
  const runner = createRunner({ deps: l.f.deps });
  l.f.files[runner.paths.runs] = 'ts\tkind\tcost\n2026-08-29T01:00:00Z\tdecision\t2\n';
  l.f.files[deskSettingsPath(l.f.deps.env)] = JSON.stringify({ ceiling_usd_per_day: 2 });
  await runner.chores();
  assert.deepEqual(l.calls, []);
  l.f.files[deskSettingsPath(l.f.deps.env)] = JSON.stringify({ ceiling_usd_per_day: null });
  await runner.chores();
  assert.equal(l.calls.length, 1);
});

test('chores marks a carried lesson landed with the goal\'s pull request once its goal is done, and opens it again when the goal is dropped', async (t) => {
  const l = learningFixture(t, { ages: [1, 1] });
  const home = join(l.root, 'programs');
  const goalDir = name => { const dir = join(home, 'mc', 'goals', name); mkdirSync(dir, { recursive: true }); return dir; };
  for (const [name, stage] of [['made', 'done'], ['gone', 'dropped']]) {
    writeFileSync(join(goalDir(name), 'GOAL.json'), withGoal(goalJson({ stage, status: 'ready' }), { prs: ['memoro-cli#1501', 'memoro-cli#1507'] }));
    writeFileSync(join(goalDir(name), 'LOG.md'), '');
  }
  const [first, second] = listLessons({ env: l.f.deps.env });
  Object.assign(first, { state: 'in-goal', goal: 'mc/made', carried_at: '2026-08-28T10:00:00Z' });
  Object.assign(second, { state: 'in-goal', goal: 'mc/gone', carried_at: '2026-08-28T10:00:00Z' });
  const dir = lessonsDir(l.f.deps.env);
  for (const lesson of [first, second]) writeFileSync(join(dir, `${lesson.name}.md`), renderLesson(lesson));
  l.f.deps.list = path => { try { return readdirSync(path); } catch { return []; } };
  l.f.deps.read = path => { try { return readFileSync(path, 'utf8'); } catch { return l.f.files[path] ?? null; } };
  await createRunner({ deps: l.f.deps }).chores();
  const after = Object.fromEntries(listLessons({ env: l.f.deps.env }).map(x => [x.goal ?? x.name, x]));
  assert.equal(after['mc/made'].state, 'landed');
  assert.deepEqual([after['mc/made'].landed_at, after['mc/made'].pr], ['2026-08-29T10:00:00.000Z', 'memoro-cli#1507'], "the goal's last registered pull request");
  const reopened = listLessons({ env: l.f.deps.env }).find(x => x.name === second.name);
  assert.deepEqual([reopened.state, reopened.goal], ['open', null]);
});

const AREA = 'memoro-cli/system';
const AREA_PAGE = 'docs/technical/areas/system.md';
const HELD = 'Keep the original design (Martin, 2026-11-18).';
const INTRO = 'The system source area.';
const STALE_AREA = `# System\n\n${INTRO}\n\n## Aim\n\nKeep work bounded.\n\n## Closer\n\nA measured baseline.\n\n## Decisions\n\n${HELD}\n\n## Store\n\nThe source records eight attempts.\n\n10. The retry limit\n\n    It was eight attempts.\n`;
const SOURCE = 'src/actual.mjs';
const CORRECTION = 'The source records three attempts (see [the source](../../../src/actual.mjs)).';

/** Area worktree/branch/diff/push through the repository model, with GitHub and gate/merger at their boundaries. */
function areaLearningFixture(t, ages, extraAreas = []) {
  const l = learningFixture(t, { ages });
  const checkout = join(l.root, 'memoro-cli');
  const upstream = join(l.root, 'upstream', 'memoro-cli.git');
  const git = (path, args) => {
    const r = gitRun(path, args);
    return { ...r, ok: r.status === 0 };
  };
  const g = (path, args) => {
    const r = git(path, args);
    assert.equal(r.ok, true, `git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  g(l.root, ['init', '-q', '--bare', '--initial-branch=main', upstream]);
  g(l.root, ['init', '-q', '--initial-branch=main', checkout]);
  for (const [key, value] of [['user.name', 'Fixture'], ['user.email', 'test@example.invalid'], ['commit.gpgsign', 'false'], ['core.hooksPath', '/dev/null']]) g(checkout, ['config', key, value]);
  const put = (file, content) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, content); };
  put(join(checkout, AREA_PAGE), STALE_AREA);
  put(join(checkout, '.mc/areas.json'), JSON.stringify({ schema_version: 1,
    areas: ['system', ...extraAreas].map(id => ({ id, name: id, covers: 'mc', paths: ['src/'], questions: [], standards: [], page: AREA_PAGE })),
  }));
  put(join(checkout, SOURCE), 'export const attempts = 3;\n');
  put(join(checkout, 'docs/technical/command.md'), 'An ordinary standard.\n');
  g(checkout, ['add', '.']); g(checkout, ['commit', '-qm', 'Seed source and stale area']);
  g(checkout, ['remote', 'add', 'origin', upstream]); g(checkout, ['push', '-qu', 'origin', 'main']);
  l.f.deps.env.MC_REPOS_HOME = l.root;
  const repos = [{ name: 'memoro-cli', path: checkout }];
  const remote = new Map(), queued = [], gates = [];
  const originalGh = l.f.deps.gh;
  function gh(path, args) {
    const ok = value => ({ ok: true, stdout: JSON.stringify(value) });
    const [_, action, number] = args;
    if (args[0] !== 'pr') return originalGh(path, args);
    if (action === 'create') {
      const branch = args[args.indexOf('--head') + 1], n = remote.size + 1;
      const url = `https://example.invalid/fixture/pull/${n}`;
      const headRefOid = g(checkout, ['rev-parse', `refs/remotes/origin/${branch}`]);
      remote.set(n, { number: n, branch, state: 'OPEN', url, headRefOid, baseRefName: args[args.indexOf('--base') + 1] });
      return { ok: true, stdout: url };
    }
    if (action === 'list' && args.includes('--head')) return ok([...remote.values()].filter(pr => pr.branch === args[args.indexOf('--head') + 1] && (pr.state === 'OPEN' || args.includes('all'))));
    if (action === 'view' && remote.has(Number(number))) return ok(remote.get(Number(number)));
    return originalGh(path, args);
  }
  l.f.deps.gh = gh;
  const options = { repos, git, gh, queue: job => queued.push(job), gate: async (_argv, o) => { gates.push(g(o.cwd, ['rev-parse', 'HEAD'])); return 0; } };
  l.f.deps.deskLearning.queue = options.queue;
  // No host process inspection: the fixture owns its checkouts and simulates occupants at this boundary.
  l.f.deps.deskLearning.cwds = () => Object.assign([{ pid: 1234, cwd: l.root }], { complete: true });
  l.f.deps.deskLearning.openIn = () => [];
  const result = JSON.stringify({ type: 'result', num_turns: 1, total_cost_usd: 0.01 });
  let clock = l.f.deps.now();
  const now = () => clock;
  const next = () => { clock = new Date(clock.getTime() + 86_400_000); };
  const chores = () => createRunner({ deps: { ...l.f.deps, now } }).chores();
  const act = async (handler, argv, env, extra = {}) => {
    let stdout = '', stderr = '';
    const code = await handler(argv, { ...options, ...extra, env, now, stdout: { write: s => { stdout += s; } }, stderr: { write: s => { stderr += s; } } });
    return { code, stdout, stderr };
  };
  const session = (work) => async (call) => {
    l.calls.push(call);
    // Propagate fixture assertions without leaving a provider-boundary error as the only signal.
    try { await work(call.env, call.args); }
    catch (error) { failures.push(error); return { status: 1, stdout: result, stderr: error.message }; }
    return { status: 0, stdout: result, stderr: '' };
  };
  const failures = [];
  const manual = async (work) => {
    const answer = await act(learningCommand, [], l.f.deps.env, { ...l.f.deps.deskLearning, logRun: () => {}, session: session(work) });
    if (failures.length) throw failures.shift();
    return answer;
  };
  const schedule = (work) => { l.f.deps.deskLearning.session = session(work); };
  async function area(env, id = 'system') {
    const r = await act(learningCommand, ['area', `memoro-cli/${id}`], env);
    assert.equal(r.code, 0, r.stderr);
    return r.stdout.split(' · ')[0];
  }
  async function change(env, lesson, file, content, publishDeps) {
    const cwd = await area(env);
    put(join(cwd, file), content);
    g(cwd, ['add', file]); g(cwd, ['commit', '-qm', 'Correct the area fact']);
    return act(learningCommand, ['publish', AREA, '--lesson', lesson, '--source', `origin/main:${SOURCE}`], env, { cwd, publishDeps });
  }
  const lessons = () => listLessons({ env: l.f.deps.env });
  const brief = () => act(martinCommand, ['brief'], l.f.deps.env, { home: join(l.root, 'programs'), syncDeps: { reportIssue: () => {} } });
  const list = async (state) => JSON.parse((await act(martinCommand, ['lessons', '--state', state, '--json'], l.f.deps.env)).stdout);
  return { ...l, checkout, g, now, next, chores, options, act, manual, schedule, area, change, lessons, brief, list, remote, queued, gates, put, failures };
}

test('learning publishes a sourced area correction, then ordinary chores confirm its merge with no session due', async (t) => {
  const l = areaLearningFixture(t, [16]);
  const [lesson] = l.lessons();
  l.schedule(async (env) => {
    assert.match(l.g(l.checkout, ['show', `origin/main:${SOURCE}`]), /attempts = 3/u);
    const answer = await l.change(env, lesson.name, AREA_PAGE, STALE_AREA
      .replace('The source records eight attempts.', CORRECTION)
      .replace('    It was eight attempts.', '    It is three attempts.'));
    assert.equal(answer.code, 0, answer.stderr);
    assert.match(answer.stdout, /system — update published in .*\/pull\/1/u);
    assert.doesNotMatch(answer.stdout, /on main/u);
  });
  await l.chores();
  assert.deepEqual(l.failures, []);
  assert.equal(l.calls.length, 1);
  assert.deepEqual(l.queued.map(({ repo, pr }) => [repo, pr]), [['memoro-cli', 1]]);
  assert.deepEqual(l.gates, [l.remote.get(1).headRefOid]);
  assert.doesNotMatch(l.g(l.checkout, ['worktree', 'list', '--porcelain']), /learning\//u, 'scheduled publication releases its checkout');
  assert.equal(l.g(l.checkout, ['branch', '--list', 'learning/*']), '', 'the local branch is retired');
  assert.equal(l.g(l.checkout, ['rev-parse', `origin/${l.remote.get(1).branch}`]), l.remote.get(1).headRefOid, 'the published branch remains');
  assert.equal(l.lessons()[0].learning.source, `origin/main:${SOURCE}`);
  assert.deepEqual((await l.list('publication-pending')).map(x => x.name), [lesson.name]);
  assert.deepEqual(await l.list('landed'), []);
  assert.match((await l.brief()).stdout, /Area learning: 1 publication pending\./u);
  assert.equal(lessonsReading({ lessons: l.lessons(), now: l.now() }).summary, '0 open · 0 in a goal · 0 late · 0 landed this week');
  const pr = l.remote.get(1);
  l.g(l.checkout, ['merge', '--ff-only', pr.headRefOid]);
  l.g(l.checkout, ['push', '-q', 'origin', 'main']);
  assert.match(l.g(l.checkout, ['show', `origin/main:${AREA_PAGE}`]), /three attempts \(see \[the source\]/u);
  assert.match(l.g(l.checkout, ['show', `origin/main:${AREA_PAGE}`]), /10\. The retry limit\n\n    It is three attempts\./u);
  assert.ok(l.g(l.checkout, ['show', `origin/main:${AREA_PAGE}`]).includes(HELD));
  pr.state = 'MERGED'; pr.mergedAt = l.now().toISOString();
  l.next();
  await l.chores();
  assert.equal(l.calls.length, 1, 'the merge was recorded without a learning session');
  assert.deepEqual((await l.list('landed')).map(x => [x.name, x.pr, x.learning.source]), [[lesson.name, 'memoro-cli#1', `origin/main:${SOURCE}`]]);
  assert.match((await l.brief()).stdout, /Area learning: 1 correction landed\./u);
  assert.equal(lessonsReading({ lessons: l.lessons(), now: l.now() }).summary, '0 open · 0 in a goal · 0 late · 1 landed this week');
  assert.ok(l.f.log.some(line => /system — update on main in .*\/pull\/1/u.test(line)));
});

test('learning guards both entrances and records accurate, held, repair and legacy dispositions in one projection', async (t) => {
  const l = areaLearningFixture(t, [20, 19, 18, 17, 16, 15]);
  const [accurate, held, defect, unsupported, asGoal, legacy] = l.lessons();
  const link = `## Vad den säger\nBehåll A.\n\n## Vad som föreslås\nByt till B.\n\n## Vad som hittades\nEtt fall strider mot A.\n`;
  const env = l.f.deps.env;
  l.put(join(lessonsDir(env), `${asGoal.name}.md`), renderLesson({ ...asGoal, state: 'in-goal', goal: 'fixture/old-order' }));
  assert.equal((await l.act(martinCommand, ['lesson', 'brief', legacy.name, '--text', 'legacy text', '--file', '-'], env, { readStdin: () => link })).code, 0);
  const manual = await l.manual(async (child, args) => {
    assert.equal(child.MC_HEADLESS, '1');
    assert.ok(args[args.indexOf('--append-system-prompt') + 1].includes(readCanonRole('learning').overlay));
    const indented = await l.change(child, accurate.name, AREA_PAGE, `    ${STALE_AREA}`);
    assert.equal(indented.code, 2, 'terminal: the opening heading must not turn into code');
    assert.match(indented.stderr, /changes its Markdown structure or raw HTML/u);
    const codeBlock = await l.change(child, accurate.name, AREA_PAGE, STALE_AREA.replace(INTRO, `    ${INTRO}`));
    assert.equal(codeBlock.code, 2, 'terminal: four columns turn the introductory prose into code');
    assert.match(codeBlock.stderr, /changes its Markdown structure or raw HTML/u);
    const afterEmptyItem = await l.change(child, accurate.name, AREA_PAGE, STALE_AREA.replace(INTRO, `+\n\n    ${INTRO}`));
    assert.equal(afterEmptyItem.code, 2, 'terminal: a blank line ends the empty item before the indented code');
    assert.match(afterEmptyItem.stderr, /changes its Markdown structure or raw HTML/u);
    const refused = await l.change(child, accurate.name, 'docs/technical/command.md', 'Rewrite the standard.\n');
    assert.equal(refused.code, 2, refused.stderr);
    assert.match(refused.stderr, /not an edit to the declared area page/u);
    assert.equal((await l.act(learningCommand, ['record', accurate.name, '--accurate', SOURCE], child)).code, 0);
  });
  assert.equal(manual.code, 0, manual.stderr);
  assert.match(manual.stdout, /learning worktree .* — its branch .* is not published/u);
  assert.match(manual.stdout, /mc: no area information to update\n$/u);
  l.schedule(async (child) => {
    const indented = await l.change(child, held.name, AREA_PAGE, `    ${STALE_AREA}`);
    assert.equal(indented.code, 2, 'scheduled: the opening heading must not turn into code');
    assert.match(indented.stderr, /changes its Markdown structure or raw HTML/u);
    const codeBlock = await l.change(child, held.name, AREA_PAGE, STALE_AREA.replace(INTRO, `  \t${INTRO}`));
    assert.equal(codeBlock.code, 2, 'scheduled: a tab advances the prose to the four-column code boundary');
    assert.match(codeBlock.stderr, /changes its Markdown structure or raw HTML/u);
    // The old line scanner reads the same Decisions heading and body despite the fence.
    const fenced = STALE_AREA.replace('## Decisions', '~~~markdown\n## Decisions').replace('## Store', '## Store\n~~~');
    const hidden = await l.change(child, held.name, AREA_PAGE, fenced);
    assert.equal(hidden.code, 2, hidden.stderr);
    assert.match(hidden.stderr, /changes its Markdown structure or raw HTML/u);
    const collapsed = STALE_AREA.replace('## Decisions', '<details>\n\n## Decisions').replace('## Store\n\n', '## Store\n\n</details>\n\n');
    const wrapped = await l.change(child, held.name, AREA_PAGE, collapsed);
    assert.equal(wrapped.code, 2, wrapped.stderr);
    assert.match(wrapped.stderr, /changes its Markdown structure or raw HTML/u);
    const refused = await l.change(child, held.name, AREA_PAGE, STALE_AREA.replace(HELD, 'Replace the decision.'));
    assert.equal(refused.code, 2, refused.stderr);
    assert.match(refused.stderr, /changes its ## Decisions/u);
    const brief = await l.act(martinCommand, ['propose', '--text', `${AREA_PAGE}#Decisions`, '--file', '-'], child, { readStdin: () => link });
    assert.equal(brief.code, 0, brief.stderr);
    for (const argv of [['record', held.name, '--held', brief.stdout.trim()], ['record', unsupported.name, '--missing', 'Need a reproducible source.']]) {
      assert.equal((await l.act(learningCommand, argv, child)).code, 0, argv.join(' '));
    }
    const proposal = join(env.MC_WORK_ROOT, 'areas', AREA, 'proposals', '2026-08-29-mc-defect.md');
    l.put(proposal, 'The code retries when it should stop. Evidence: src/actual.mjs.\n');
    assert.equal((await l.act(learningCommand, ['record', defect.name, '--proposal', proposal], child)).code, 0);
    assert.equal((await l.act(goalCommand, ['new', 'fixture/not-allowed', '--repo', 'memoro-cli', '--title', 'Do not order'], child)).code, 2);
    assert.equal((await l.act(programmesCommand, ['create', 'not-allowed', '--end', 'Do not order'], child)).code, 2);
  });
  await l.chores();
  assert.deepEqual(l.failures, []);
  assert.deepEqual(l.queued, []);
  assert.equal(l.remote.size, 0);
  assert.deepEqual(l.gates, [], 'policy refuses before gate or publication');
  assert.equal(l.g(l.checkout, ['show', `origin/main:${AREA_PAGE}`]), STALE_AREA.trim());
  const rows = l.lessons().map(x => [x.name, x.learning?.state]);
  assert.deepEqual(rows, [[accurate.name, 'already-accurate'], [held.name, 'held-decision'], [defect.name, 'repair-proposal'],
    [unsupported.name, 'insufficient-evidence'], [asGoal.name, undefined], [legacy.name, 'held-decision']]);
  assert.deepEqual((await l.list('open')).map(x => x.name), [unsupported.name]);
  assert.deepEqual((await l.list('in-goal')).map(x => [x.name, x.goal]), [[asGoal.name, 'fixture/old-order']]);
  assert.deepEqual((await l.list('held-decision')).map(x => x.name), [held.name, legacy.name]);
  assert.ok(l.f.log.some(x => /mc: holding decision at the desk/u.test(x)));
  assert.ok(l.f.log.some(x => /mc: repair proposal .*defect\.md/u.test(x)));
  const account = (await l.brief()).stdout;
  assert.match(account, /Area learning: 1 already accurate, 1 repair proposal, 2 held decisions\./u);
  assert.match(account, /In a goal that has not landed: 1, oldest 16 days/u);
  assert.match(account, new RegExp(`Late .*: ${unsupported.name} \\(open, 17 days\\)\\.`, 'u'));
  const maintenance = lessonsReading({ lessons: l.lessons(), now: l.now() });
  assert.equal(maintenance.summary, '1 open · 1 in a goal · 1 late · 0 landed this week');
  assert.deepEqual(maintenance.groups.slice(0, 2).map(x => x.items), [[unsupported.name], [asGoal.name]]);
});

test('learning refuses a correction when the current main page changed only in outer whitespace', async (t) => {
  const l = areaLearningFixture(t, [1]);
  const [lesson] = l.lessons();
  const result = await l.manual(async (child) => {
    const cwd = await l.area(child);
    l.put(join(l.checkout, AREA_PAGE), `\n${STALE_AREA}`);
    l.g(l.checkout, ['commit', '-qam', 'Add a leading newline to the area page']);
    l.g(l.checkout, ['push', '-q', 'origin', 'main']);
    l.g(cwd, ['fetch', '-q', 'origin']);
    // The repository model does not merge nonoverlapping edits within one
    // file. Supply the clean conflict-check result to exercise the next guard.
    const refused = await l.change(child, lesson.name, AREA_PAGE, STALE_AREA.replace('The source records eight attempts.', CORRECTION),
      { mainCheck: () => ({ fetch: { ok: true }, paths: [] }) });
    assert.equal(refused.code, 2, 'a clean merge is not permission to publish against a stale page');
    assert.match(refused.stderr, /changed on origin\/main — integrate current main/u);
  });
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(l.gates, []);
  assert.equal(l.remote.size, 0);
});

test('learning retires an empty terminal checkout but retains dirty, unpushed, occupied, uncertain and unowned checkouts', async (t) => {
  const retained = ['dirty', 'unpushed', 'occupied', 'detached', 'open-file', 'unknown', 'malformed', 'timeout'];
  const l = areaLearningFixture(t, [1], retained);
  const paths = {};
  const scans = [];
  l.f.deps.deskLearning.cwds = () => Object.assign([
    { pid: 1234, cwd: join(paths.occupied, 'src') },
    { pid: 5678, cwd: l.root },
  ], { complete: true });
  l.f.deps.deskLearning.openIn = path => openFilesIn(path, { run: (bin, args) => {
    scans.push({ path, bin, args });
    if (path === paths['open-file']) return { status: 1, stdout: 'p5678\n', stderr: '' };
    if (path === paths.unknown) return { status: 1, stdout: '', stderr: 'lsof: cannot read directory' };
    if (path === paths.malformed) return { status: 1, stdout: 'p1e3\n', stderr: '' };
    if (path === paths.timeout) return { status: null, stdout: '', stderr: '', error: { code: 'ETIMEDOUT' } };
    return { status: 1, stdout: '', stderr: '' };
  } });
  const branches = {};
  const answer = await l.manual(async child => {
    for (const id of ['system', ...retained]) {
      paths[id] = await l.area(child, id);
      branches[id] = l.g(paths[id], ['branch', '--show-current']);
    }
    l.g(l.checkout, ['config', 'status.showUntrackedFiles', 'no']);
    l.put(join(paths.dirty, 'notes.md'), 'Keep the uncommitted evidence.\n');
    l.g(paths.unpushed, ['commit', '--allow-empty', '-qm', 'Local investigation']);
    l.g(paths.detached, ['checkout', '--detach', 'HEAD']);
  });
  assert.equal(answer.code, 0, answer.stderr);
  assert.deepEqual(scans.map(({ path }) => path).sort(), ['system', 'open-file', 'unknown', 'malformed', 'timeout'].map(id => paths[id]).sort());
  for (const { path, bin, args } of scans) assert.deepEqual([bin, ...args], ['lsof', '-nP', '+w', '-Fp', '+D', path]);
  assert.equal(existsSync(dirname(paths.system)), false);
  const registered = l.g(l.checkout, ['worktree', 'list', '--porcelain']);
  assert.ok(!registered.includes(paths.system));
  assert.deepEqual(l.g(l.checkout, ['branch', '--list', 'learning/*']).split('\n').map(line => line.trim()).sort(),
    Object.entries(branches).filter(([id]) => id !== 'system').map(([, branch]) => branch).sort());
  for (const [id, reason] of [['dirty', /uncommitted work/u], ['unpushed', /not published/u],
    ['occupied', /no process stands in it/u], ['detached', /could not verify its registered path and branch/u],
    ['open-file', /files are open in it \(PIDs: 5678\)/u], ['unknown', /could not establish that no files are open in it/u],
    ['malformed', /could not establish that no files are open in it/u], ['timeout', /could not establish that no files are open in it/u]]) {
    assert.ok(registered.includes(paths[id]), registered);
    const report = answer.stdout.split('\n').find(line => line.includes(paths[id]));
    assert.ok(report, answer.stdout);
    assert.match(report, reason);
  }
  assert.ok(existsSync(join(paths['open-file'], SOURCE)));
  assert.equal(readFileSync(join(paths.dirty, 'notes.md'), 'utf8'), 'Keep the uncommitted evidence.\n');
  assert.equal(l.g(paths.unpushed, ['log', '-1', '--format=%s']), 'Local investigation');
});

test('closed unmerged learning publications get one scheduled retry and then wait for a manual run', async (t) => {
  const l = areaLearningFixture(t, [1]);
  const [lesson] = l.lessons();
  const correct = async env => {
    const answer = await l.change(env, lesson.name, AREA_PAGE, STALE_AREA.replace('The source records eight attempts.', CORRECTION));
    assert.equal(answer.code, 0, answer.stderr);
  };
  assert.equal((await l.manual(correct)).code, 0);
  l.remote.get(1).state = 'CLOSED';
  l.schedule(correct);
  await l.chores();
  assert.deepEqual(l.failures, []);
  assert.equal(l.calls.length, 2, 'a single young failed lesson is sufficient');
  l.remote.get(2).state = 'CLOSED';
  l.next(); await l.chores();
  assert.equal(l.calls.length, 2, 'the same evidence does not trigger another scheduled retry');
  const [failed] = l.lessons();
  assert.deepEqual([failed.learning.state, failed.learning.attempts, failed.learning.reference], ['publication-failed', 2, 'memoro-cli#2']);
  assert.match((await l.brief()).stdout, /Area learning: 1 publication failed; correction pending\./u);
  assert.deepEqual(await l.list('landed'), []);
  assert.equal(lessonsReading({ lessons: l.lessons(), now: l.now() }).summary, '0 open · 0 in a goal · 0 late · 0 landed this week');
  assert.ok(l.f.log.some(x => /system — retry pending; run mc learning/u.test(x)));
  assert.equal((await l.manual(correct)).code, 0);
  assert.deepEqual(l.queued.map(job => job.pr), [1, 2, 3]);
});

test('unchanged insufficient evidence stays open but only changed evidence on the same lesson wakes learning again', async (t) => {
  const l = learningFixture(t, { ages: [] });
  const env = l.f.deps.env;
  const at = '2026-08-03T10:00:00.000Z';
  const id = deskItemId('text', 'text:area', at);
  const item = { id, kind: 'text', reference: 'text:area', text: 'area', sort: 'text', state: 'for-martin', at };
  writeDeskItem(item, { env });
  const prepared = join(itemDirectory(item, env), 'prepared.md');
  writeFileSync(prepared, 'The report lacks a source.\n');
  const { lesson } = addLesson({ env, kind: 'review-finding', item: id, parts: { happened: 'A fact might be stale.', rule: 'Check the source.', where: AREA_PAGE }, by: 'decision', now: new Date(at) });
  const records = [];
  let clock;
  l.f.deps.deskLearning.session = async (call) => {
    l.calls.push(call);
    const status = await learningCommand(['record', lesson.name, '--missing', 'Need the source revision.'], {
      env: call.env, now: () => clock, stdout: { write: () => {} }, stderr: { write: () => {} },
    });
    records.push(status);
    return { status, stdout: JSON.stringify({ type: 'result' }), stderr: '' };
  };
  const chores = day => {
    clock = new Date(`2026-08-${day}T10:00:00Z`);
    return createRunner({ deps: { ...l.f.deps, now: () => clock } }).chores();
  };
  await chores(29);
  const [first] = listLessons({ env, state: 'open' });
  assert.equal(first.learning.state, 'insufficient-evidence');
  writeFileSync(prepared, '\nThe report lacks a source. \n');
  await chores(30);
  assert.deepEqual(records, [0]);
  assert.deepEqual(listLessons({ env, state: 'open' })[0].learning, first.learning, 'unchanged evidence does not write another disposition');
  writeFileSync(prepared, 'The report now names src/actual.mjs, but not its revision.\n');
  await chores(31);
  assert.deepEqual(records, [0, 0]);
  const [second] = listLessons({ env, state: 'open' });
  assert.equal(second.name, lesson.name);
  assert.notEqual(first.learning.evidence, second.learning.evidence);
});

/** The helper's two halves, faked: a digest that was written and a turn that ran. */
const okCollect = async () => ({
  path: '/w/intake/errors-2026-08-29.md',
  text: '# digest',
  data: {
    delta: { first: false, fingerprints: [{ fingerprint: 'abc', count: 41, loud: true }], failing: [] },
    errors: { rows: [{ fingerprint: 'abc' }] },
    notes: [],
    analysis: {}, provider: {}, health: {}, deploy: {},
  },
});
const okTurn = async () => ({
  ok: true, status: 0, note: 'success', turns: '3', session: 'hsid',
  input: '10', output: '20', cacheRead: '30', cacheWrite: '40',
  wrote: [{ file: '2026-08-29-a.md', title: 'A' }], waiting: [{ file: '2026-08-29-a.md' }], groundNotes: [],
});

/** runs.tsv rows as objects, header and all. */
function runRows(files) {
  const tsv = files['/w/runner/log/runs.tsv'] || '';
  const lines = tsv.split('\n').filter(Boolean);
  if (!lines.length) return [];
  const header = lines[0].split('\t');
  return lines.slice(1).map((line) => Object.fromEntries(line.split('\t').map((cell, i) => [header[i], cell])));
}

/**
 * A plan as the runner now reads it: `PLAN.json`, one step, and a status that
 * belongs to the step rather than to the file. `plan()` is every fixture below
 * — the frontmatter strings these replaced could say `status: ready` while
 * saying nothing a session could act on, which is the fault the schema exists
 * to stop.
 */
function plan({ status = 'ready', title = 'The one step', done_when = 'do x', runner, steps, documents = [], met = status === 'done' } = {}) {
  const stopped = status === 'blocked';
  return JSON.stringify({
    schema: 'mc-plan',
    version: 1,
    goal: ['One thing is true when this is done.'],
    contract: ['Not without Martin.'],
    out_of_scope: ['Everything else.'],
    success_criteria: [{ met, criterion: 'It is done.', check: 'The row is in runs.tsv.' }],
    documents,
    ...(runner ? { runner } : {}),
    steps: steps || [{
      title,
      status,
      done_when,
      instruction: status === 'done' ? [] : ['Do the one step.'],
      pr: null,
      blocked_by: stopped ? { kind: 'decision', name: 'prog-1' } : null,
    }],
  }, null, 2);
}

const ready = plan();

/**
 * What the lane records about the text its session is running on. `kind` has
 * always named the role; this names the revision — the digest is over the
 * assembled instructions, `all-sessions.md` and the overlay joined the
 * way `instructionsFor` joins them, and `text_digest` is over the role's own
 * body alone. `mc roles check build-session:goal` holds both against the files on disk, so a
 * role edited during an hour-long session is something a person can see.
 */
const goalRole = {
  name: 'build-session:goal',
  source: 'canon',
  digest: textDigest(`${expandRoleIncludes(sharedRoleText())}\n\n---\n\nROLE build-session:goal`),
  text_digest: textDigest('ROLE build-session:goal'),
};
const okSession = (json = {}) => () => ({ status: 0, stdout: JSON.stringify({ subtype: 'success', num_turns: 4, session_id: 'sid', usage: { input_tokens: 1, output_tokens: 2, cache_read_input_tokens: 3, cache_creation_input_tokens: 4 }, ...json }), stderr: '', timedOut: false });

/**
 * One lane, driven to a standstill: `pass` takes one step and returns, because
 * the world it picked from is stale the moment a step has run, so a lane loop
 * calls it again. This is that loop without the sleeping — every step that
 * lane would take before it had to wait for something.
 */
async function lane(runner, repo = null) {
  let ran = 0;
  // What this lane already has an answer for. A live lane carries `last`
  // instead and re-reads the world every ten minutes; here there is no clock,
  // so a name that has had its step is not asked for a second one — which is
  // what a round did, once per name.
  const taken = new Set();
  for (;;) {
    const r = await runner.pass({ repo, passed: taken });
    ran += r.ran || 0;
    if (r.stop || !r.ran) return { ran, stop: Boolean(r.stop) };
    taken.add(r.name);
  }
}

/**
 * An unattended run that ends: the first session writes STOP, so the loop
 * takes one step and leaves. There is no `--rounds 1` to bound a run with any
 * more (2026-09-08), and `--once` is a different thing — it holds no
 * caffeinate and runs no chores.
 */
function stopAfterAStep(f) {
  const inner = f.deps.session;
  f.deps.session = (call) => { f.files['/w/runner/STOP'] = ''; return inner(call); };
}

/**
 * What a round was, driven by hand: the chores, then every step both lanes
 * would take. The runner has no round any more (2026-09-08) — the loop is
 * `chores()` on its own clock beside one lane loop per repository — and the
 * tests that used to drive one drive this.
 */
async function round(runner, { chores = true } = {}) {
  if (chores) await runner.chores();
  const results = await Promise.all(runner.repos.map((repo) => lane(runner, repo.name)));
  return { ran: results.reduce((n, r) => n + r.ran, 0), stop: results.some((r) => r.stop) };
}

/* ------------------------------------------------------------------ goals */

const GOALS = '/w/programs/prog/goals';
const goalLog = (...stamps) => stamps.map((at) => `## ${at} · claude opus · build · ready\n\nDone: arbete\n`).join('\n');
/** The log of a goal a review sent back to build: the build's word, then the review's move to build (a repair is next). */
const rejectedLog = (built = '2026-08-28T09:00Z', rejected = '2026-08-28T10:00Z') => `## ${built} · claude opus · review · ready · by build\n\nDone: gjort\n\n## ${rejected} · claude opus · build · ready · by review\n\nComment: rejected, round 1\n`;
const VERDICT = 'head: memoro abc1234\ncriterion 1: NOT OK — the case is missing\nchange: OK\n';
const runnerEntry = (at) => `## ${at} · runner · build · ready\n\nComment: session ended without a log entry (exit 1, 3 s)\n`;

/**
 * A fixture holding goals under `prog`: `{ name: { stage, status, log, repos, worktree } }`.
 * The worktree is there unless `worktree: false`. The router reads a claude plan
 * with room, so a goal's class has a candidate. `after` writes a GOAL.json from
 * before phases and stages: no phase, no stage, `legacy` its one status.
 */
function goalFixture(goals, options = {}) {
  const f = fixture({ capacity: capacityWith({ claude: 0.1 }), session: (call) => f.answer(call), ...options });
  f.answer = okSession();
  for (const [name, { stage = 'build', status = 'ready', legacy: old = null, log = '', repos = 'memoro', worktree = true, phase = 1, after = null, prs = [], verdict = null }] of Object.entries(goals)) {
    const text = goalJson({ stage, status, phase, repos: repos.split(',').map((one) => one.trim()), title: name, goal: [], prs });
    const { phase: _phase, stage: _stage, ...legacy } = JSON.parse(text);
    f.files[`${GOALS}/${name}/GOAL.json`] = after === null ? text : `${JSON.stringify({ ...legacy, status: old, after: after ? after.split(',').map((one) => one.trim()) : [] }, null, 2)}\n`;
    f.files[`${GOALS}/${name}/LOG.md`] = log;
    if (verdict !== null) f.files[`${GOALS}/${name}/REVIEW.md`] = verdict;
    if (worktree) for (const repo of repos.split(',')) f.dirs.add(`${GOALS}/${name}/${repo.trim()}`);
  }
  return f;
}

/**
 * A session that finishes its goal, as `mc goal done` does: the goal is not
 * picked again, so a lane that ran it has nothing left to take.
 */
const endsGoal = (f, inner = okSession()) => (call) => {
  const name = String(call.env?.MC_GOAL || '').split('/')[1];
  const path = `${GOALS}/${name}/GOAL.json`;
  if (f.files[path]) f.files[path] = withGoal(f.files[path], { stage: 'done', status: 'ready' });
  return inner(call);
};

/** A session that says its piece, as `mc goal log` does. */
const logsItself = (f, name, inner = okSession()) => (call) => {
  const path = `${GOALS}/${name}/LOG.md`;
  f.files[path] = `${f.files[path]}\n${goalLog('2026-08-29T10:00Z')}`;
  return inner(call);
};

test('a goal session is started with MC_SCRATCH naming an existing directory under the runner scratch dir', async () => {
  const f = goalFixture({ alpha: {} });
  const seen = [];
  f.answer = (call) => {
    seen.push({ scratch: call.env.MC_SCRATCH, existed: f.dirs.has(call.env.MC_SCRATCH), marker: JSON.parse(f.files[`${call.env.MC_SCRATCH}/.mc-scratch.json`]) });
    return okSession()(call);
  };
  await createRunner({ deps: f.deps }).pass();
  assert.equal(seen.length, 1);
  assert.match(seen[0].scratch, /^\/w\/runner\/scratch\/goal-prog-alpha-\d{8}T\d{6}Z$/u);
  assert.equal(seen[0].existed, true, 'the directory exists when the session starts');
  // Its ownership record (tidy rule S): no end while the session runs, the end and exit after.
  const { stem, ...during } = seen[0].marker;
  assert.equal(stem, seen[0].scratch.split('/').at(-1));
  assert.deepEqual(during, { schema: 'mc-scratch', version: 1, owner: 'runner', runner_pid: 4242, session: 'goal:prog/alpha', kind: 'build', started: '2026-08-29T10:00:00Z' });
  const after = JSON.parse(f.files[`${seen[0].scratch}/.mc-scratch.json`]);
  assert.deepEqual([after.started, after.ended, after.exit], ['2026-08-29T10:00:00Z', '2026-08-29T10:00:00Z', 0]);
});

test('a scratch directory that cannot be made is said, and the session starts without MC_SCRATCH', async () => {
  const f = goalFixture({ alpha: {} });
  f.deps.mkdir = () => { throw new Error('EACCES'); };
  await createRunner({ deps: f.deps }).pass();
  assert.equal(f.calls.sessions.length, 1);
  assert.equal('MC_SCRATCH' in f.calls.sessions[0].env, false);
  assert.equal(f.calls.sessions[0].env.MC_GOAL, 'prog/alpha');
  assert.match(f.files['/w/runner/log/runner.log'], /goal:prog\/alpha: no scratch directory .*EACCES/u);
});

test('the session end: the end marker and finalized logs are written first, then this session\'s own scratch is swept, once', async () => {
  const f = goalFixture({ alpha: {} });
  const events = [];
  const write = f.deps.write;
  f.deps.write = (path, text) => {
    write(path, text);
    if (path.endsWith('.jsonl') && path.includes('/runner/log/')) events.push('finalized logs');
  };
  const writeJson = f.deps.writeJson;
  f.deps.writeJson = (path, value) => {
    writeJson(path, value);
    if (path.endsWith('/.mc-scratch.json') && value.ended) events.push('end marker');
  };
  f.sweepHook.answer = (scratch) => {
    events.push('scoped cleanup');
    const stem = scratch.split('/').at(-1);
    assert.ok(f.files[`/w/runner/log/${stem}.jsonl`], 'finalized log bytes exist before cleanup');
    return { removed: [], kept: [] };
  };
  await createRunner({ deps: f.deps }).pass();
  assert.deepEqual(events, ['end marker', 'finalized logs', 'scoped cleanup']);
  assert.equal(f.calls.sessions.length, 1);
  const scratch = f.calls.sessions[0].env.MC_SCRATCH;
  assert.deepEqual(f.calls.sweeps, [{ scratch, ended: true, logged: true }], 'only this session, after its end marker and its finalized log');
  assert.doesNotMatch(f.files['/w/runner/log/runner.log'], /scratch/u, 'an empty sweep reports nothing');
});

test('a failed session and an interrupted-but-resolved one are swept by the same rule, after their logs', async () => {
  for (const answer of [
    () => ({ status: 1, stdout: '', stderr: 'boom', timedOut: false }),
    () => ({ status: null, stdout: '', stderr: '', timedOut: true }),
  ]) {
    const f = goalFixture({ alpha: {} });
    f.answer = answer;
    await createRunner({ deps: f.deps }).pass();
    const scratch = f.calls.sessions[0].env.MC_SCRATCH;
    assert.deepEqual(f.calls.sweeps, [{ scratch, ended: true, logged: true }]);
  }
});

test('a cleanup that is refused or fails is recorded as cleanup: the session, the goal and the log entries are those of a clean run', async () => {
  const clean = goalFixture({ alpha: {} });
  await createRunner({ deps: clean.deps }).pass();
  for (const failure of [
    { answer: { error: 'sweep exited 1: scratch is busy' } },
    { throws: new Error('spawn E2BIG') },
  ]) {
    const f = goalFixture({ alpha: {} });
    f.sweepHook.answer = failure.throws ? () => { throw failure.throws; } : () => failure.answer;
    await createRunner({ deps: f.deps }).pass();
    assert.deepEqual(goalEntries(f), goalEntries(clean), 'the goal log is the same');
    assert.equal(f.calls.sessions.length, clean.calls.sessions.length, 'the same sessions ran');
    const lines = (fx) => fx.files['/w/runner/log/runner.log'].split('\n').filter((line) => !/scratch/u.test(line));
    assert.deepEqual(lines(f), lines(clean), 'the runner log says the same about the session as a clean run');
    assert.match(f.files['/w/runner/log/runner.log'], /scratch cleanup not completed — .*; its exports stay for the next tidy/u);
  }
});

/* ------------------------------------------------ the deploy check chore (deploy-check.js) */

test('deploy check: the chore pass asks the tick once, with the runner\'s clock and liveness, and says its notes in the log', async () => {
  const f = fixture({ now: '2026-09-19T10:00:00Z' });
  const asked = [];
  f.deps.deployCheckTick = async (options) => { asked.push(options); return { notes: ['started the check of 1a2b3c4 (pid 7)'], started: { pid: 7 } }; };
  await createRunner({ deps: f.deps }).chores();
  assert.equal(asked.length, 1);
  assert.equal(asked[0].now(), Date.parse('2026-09-19T10:00:00Z'));
  assert.equal(typeof asked[0].alive, 'function');
  assert.equal(asked[0].stopRequested(), false);
  assert.equal(asked[0].updateRequested(), false);
  assert.match(f.files['/w/runner/log/runner.log'], /deploy check: started the check of 1a2b3c4 \(pid 7\)/u);
});

test('the advisory evaluation is a separate chore; its refusal cannot stop the deploy check', async () => {
  const f = fixture({ now: '2026-09-19T10:00:00Z' });
  const calls = [];
  f.deps.evaluationTick = options => {
    calls.push('evaluation');
    assert.equal(options.now(), Date.parse('2026-09-19T10:00:00Z'));
    throw new Error('evaluation ledger unavailable');
  };
  f.deps.deployCheckTick = () => { calls.push('check'); return { notes: [] }; };
  await createRunner({ deps: f.deps }).chores();
  assert.deepEqual(calls, ['evaluation', 'check']);
  assert.match(f.files['/w/runner/log/runner.log'], /evaluation: the pass failed — evaluation ledger unavailable/u);
  assert.equal(typeof realDeps({ MC_WORK_ROOT: '/nowhere', MC_HOME: '/nowhere' }).evaluationTick, 'function');
});

test('deploy check: a tick that throws is said, never stops the pass, and is asked again on the next', async () => {
  const f = fixture();
  let calls = 0;
  f.deps.deployCheckTick = async () => { calls += 1; throw new Error('deploys.tsv is unreadable'); };
  const runner = createRunner({ deps: f.deps });
  await runner.chores();
  await runner.chores();
  assert.equal(calls, 2);
  assert.match(f.files['/w/runner/log/runner.log'], /deploy check: the pass failed — deploys\.tsv is unreadable\. Asked again on the next chore pass\./u);
});

test('deploy check: nothing is asked under STOP or UPDATE, and a fixture without the dependency checks nothing', async () => {
  for (const order of ['STOP', 'UPDATE']) {
    const f = fixture();
    let calls = 0;
    f.deps.deployCheckTick = async () => { calls += 1; return { notes: [] }; };
    f.files[`/w/runner/${order}`] = '';
    await createRunner({ deps: f.deps }).chores();
    assert.equal(calls, 0, order);
  }
  const bare = fixture();
  delete bare.deps.deployCheckTick;
  await createRunner({ deps: bare.deps }).chores();
  assert.doesNotMatch(bare.files['/w/runner/log/runner.log'] || '', /deploy check/u);
  assert.equal(typeof realDeps({ MC_WORK_ROOT: '/nowhere', MC_HOME: '/nowhere' }).deployCheckTick, 'function', 'the real runner has the chore');
});

/* ------------------------------------------------ the take-back fallback (take-back-run.js) */

test('take back: the chore pass starts with the fallback — before the log rotates, the helper day and the desk turns', async () => {
  const f = fixture({ now: '2026-09-19T10:00:00Z' });
  const order = [];
  f.deps.takeBackTick = (options) => { order.push('take-back'); return { notes: ['rows: reaction started (pid 9)'], started: ['x'], seen: options }; };
  f.deps.rotate = () => { order.push('rotate'); };
  f.deps.syncDeskItems = () => { order.push('desk'); };
  f.deps.deployCheckTick = async () => { order.push('deploy-check'); return { notes: [] }; };
  await createRunner({ deps: f.deps }).chores();
  assert.equal(order[0], 'take-back', 'the reaction to a red is the first step');
  assert.ok(order.indexOf('desk') > 0 && order.indexOf('rotate') > 0);
  assert.ok(order.indexOf('take-back') < order.indexOf('rotate') && order.indexOf('take-back') < order.indexOf('desk'));
  assert.match(f.files['/w/runner/log/runner.log'], /take back: rows: reaction started \(pid 9\)/u);
});

test('take back: the tick is asked once with the runner\'s liveness and STOP/UPDATE, a throw is said and never stops the pass, nothing is asked under STOP', async () => {
  const f = fixture();
  const asked = [];
  f.deps.takeBackTick = (options) => { asked.push(options); throw new Error('the red ledger is unreadable'); };
  const runner = createRunner({ deps: f.deps });
  await runner.chores();
  await runner.chores();
  assert.equal(asked.length, 2);
  assert.equal(typeof asked[0].alive, 'function');
  assert.equal(asked[0].stopRequested(), false);
  assert.match(f.files['/w/runner/log/runner.log'], /take back: the pass failed — the red ledger is unreadable/u);
  for (const order of ['STOP', 'UPDATE']) {
    const g = fixture();
    let calls = 0;
    g.deps.takeBackTick = () => { calls += 1; return { notes: [] }; };
    g.files[`/w/runner/${order}`] = '';
    await createRunner({ deps: g.deps }).chores();
    assert.equal(calls, 0, order);
  }
  assert.equal(typeof realDeps({ MC_WORK_ROOT: '/nowhere', MC_HOME: '/nowhere' }).takeBackTick, 'function', 'the real runner has the chore');
});

/**
 * The real tick through the runner's chore pass: its process boundaries are
 * faked (what it started, killed), its work root is a temporary directory and
 * the runner's clock is the fixture's. Each rule of the chore is one case.
 */
function checkChore(t, { now = '2026-11-15T12:10:00Z', alive = () => false, running = () => null, from = '2026-11-15T11:00:00.000Z' } = {}) {
  const f = fixture({ now });
  const root = mkdtempSync(join(tmpdir(), 'mc-run-deploy-check-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'runner', 'log'), { recursive: true });
  writeFileSync(join(root, 'runner', 'layout.json'), JSON.stringify({ schema: 'mc-layout', version: 2 }));
  const env = { MC_WORK_ROOT: root };
  const seen = { started: [], killed: [] };
  const state = { alive, running };
  if (from) writeFileSync(deployCheckState(env), JSON.stringify({ from }));
  f.deps.alive = (pid) => state.alive(pid);
  f.deps.deployCheckTick = (options) => deployCheckTick({
    env, ...options,
    running: () => state.running(),
    kill: (pid) => { seen.killed.push(pid); },
    start: (job) => { seen.started.push(job); return { pid: 4000 + seen.started.length, log: '/log' }; },
  });
  const deployed = (started, sha, ended) => {
    const key = recordStart({ sha, started, pid: 1 }, env);
    recordEnd(key, { ended, outcome: DEPLOY_ROW, live_commit: sha.slice(0, 7) }, env);
    return key;
  };
  const read = () => readDeploys(env);
  const attempt = () => JSON.parse(readFileSync(deployCheckState(env), 'utf8')).attempt;
  return { f, env, seen, state, deployed, read, attempt, runner: createRunner({ deps: f.deps }) };
}
const SHA_A = '0123456789abcdef0123456789abcdef01234567';
const SHA_B = 'fedcba9876543210fedcba9876543210fedcba98';

test('deploy check: a chore pass starts the check of the oldest due row, one at a time, and a pass while it lives starts nothing', async (t) => {
  const c = checkChore(t, { alive: () => true });
  const first = c.deployed('2026-11-15T12:00:00.000Z', SHA_A, '2026-11-15T12:02:00.000Z');
  await c.runner.chores();
  assert.deepEqual(c.seen.started, [{ started: first.started, sha: SHA_A }]);
  assert.equal(c.attempt().pid, 4001);
  await c.runner.chores();
  assert.equal(c.seen.started.length, 1, 'the attempt is alive: nothing is started');
  assert.equal(c.read()[0].check, '');
});

test('deploy check: a row that ended before `from` stays empty, and `from` is written on the first pass and never moved', async (t) => {
  const c = checkChore(t, { from: null });
  c.deployed('2026-11-15T10:00:00.000Z', SHA_A, '2026-11-15T10:05:00.000Z');
  await c.runner.chores();
  assert.equal(JSON.parse(readFileSync(deployCheckState(c.env), 'utf8')).from, '2026-11-15T12:10:00.000Z');
  await c.runner.chores();
  assert.deepEqual(c.seen.started, []);
  assert.equal(c.read()[0].check, '', 'not checked');
});

test('deploy check: a due row a later deploy superseded is written could-not-run without a start, and the later one is started', async (t) => {
  const c = checkChore(t);
  c.deployed('2026-11-15T12:00:00.000Z', SHA_A, '2026-11-15T12:02:00.000Z');
  const second = c.deployed('2026-11-15T12:05:00.000Z', SHA_B, '2026-11-15T12:07:00.000Z');
  await c.runner.chores();
  assert.deepEqual([c.read()[0].check, c.read()[0].check_why], ['could-not-run', 'superseded by fedcba9 before it was checked']);
  assert.deepEqual(c.seen.started, [{ started: second.started, sha: SHA_B }]);
});

test('deploy check: nothing starts while a deploy runs; and the pass, asked again, starts the row', async (t) => {
  const c = checkChore(t);
  c.deployed('2026-11-15T12:00:00.000Z', SHA_A, '2026-11-15T12:02:00.000Z');
  c.state.running = () => ({ started: '2026-11-15T12:09:00.000Z' });
  await c.runner.chores();
  assert.deepEqual(c.seen.started, []);
  assert.equal(c.read()[0].check, '');
  c.state.running = () => null;
  await c.runner.chores();
  assert.equal(c.seen.started.length, 1);
});

test('deploy check: an attempt that died without a verdict is written could-not-run with its pid and is not started again', async (t) => {
  const c = checkChore(t);
  const row = c.deployed('2026-11-15T12:00:00.000Z', SHA_A, '2026-11-15T12:02:00.000Z');
  writeFileSync(deployCheckState(c.env), JSON.stringify({ from: '2026-11-15T11:00:00.000Z', attempt: { key: { started: row.started, sha: SHA_A }, pid: 4321, started_at: '2026-11-15T12:02:00.000Z', deadline: Date.parse('2026-11-15T14:00:00.000Z') } }));
  await c.runner.chores();
  assert.deepEqual([c.read()[0].check, c.read()[0].check_why], ['could-not-run', 'the check ended without a verdict (pid 4321)']);
  assert.deepEqual(c.seen.started, []);
  assert.equal(c.attempt(), null);
  await c.runner.chores();
  assert.deepEqual(c.seen.started, [], 'not retried against production');
});

test('deploy check: an attempt alive past its deadline is killed by its pid, written could-not-run, and the next due row starts on a later pass', async (t) => {
  const c = checkChore(t, { now: '2026-11-15T13:40:00Z', alive: () => true });
  const first = c.deployed('2026-11-15T12:00:00.000Z', SHA_A, '2026-11-15T12:02:00.000Z');
  const second = c.deployed('2026-11-15T13:00:00.000Z', SHA_B, '2026-11-15T13:02:00.000Z');
  writeFileSync(deployCheckState(c.env), JSON.stringify({ from: '2026-11-15T11:00:00.000Z', attempt: { key: { started: first.started, sha: SHA_A }, pid: 4321, started_at: '2026-11-15T12:02:00.000Z', deadline: attemptDeadline({ startedAt: Date.parse('2026-11-15T12:02:00.000Z'), ended: '2026-11-15T12:02:00.000Z' }) } }));
  assert.ok(Date.parse('2026-11-15T13:40:00Z') > attemptDeadline({ startedAt: Date.parse('2026-11-15T12:02:00.000Z'), ended: '2026-11-15T12:02:00.000Z' }));
  await c.runner.chores();
  assert.deepEqual(c.seen.killed, [4321]);
  assert.deepEqual([c.read()[0].check, c.read()[0].check_why], ['could-not-run', 'the check passed its deadline (pid 4321)']);
  assert.deepEqual(c.seen.started, [], 'the slot is free, but the next row waits for a later pass');
  await c.runner.chores();
  assert.deepEqual(c.seen.started, [{ started: second.started, sha: SHA_B }]);
});

test('deploy check: the kill reaches the attempt\'s process group, and the process alone when it has no group', (t) => {
  const calls = [];
  t.mock.method(process, 'kill', (pid, signal) => { calls.push([pid, signal]); if (pid < 0) throw new Error('ESRCH'); return true; });
  assert.equal(killGroup(4321), true);
  assert.deepEqual(calls, [[-4321, 'SIGKILL'], [4321, 'SIGKILL']]);
  calls.length = 0;
  process.kill.mock.restore();
  t.mock.method(process, 'kill', (pid, signal) => { calls.push([pid, signal]); return true; });
  assert.equal(killGroup(4321), true);
  assert.deepEqual(calls, [[-4321, 'SIGKILL']], 'the group is enough');
});

test('deploy check: a verdict file whose row has no check is written into it, and nothing is started for that row', async (t) => {
  const c = checkChore(t);
  const row = c.deployed('2026-11-15T12:00:00.000Z', SHA_A, '2026-11-15T12:02:00.000Z');
  writeVerdictFile(c.env, row, { check: 'red', check_at: '2026-11-15T12:40:00.000Z', check_why: 'database: down', parts: [] });
  await c.runner.chores();
  const after = c.read()[0];
  assert.deepEqual([after.check, after.check_at, after.check_why], ['red', '2026-11-15T12:40:00.000Z', 'database: down']);
  assert.deepEqual(c.seen.started, []);
  assert.match(c.f.files['/w/runner/log/runner.log'], /deploy check: .*restored from its file/u);
});

test('the chore pass removes no scratch directory by age: what goes from scratch is tidy rule S\'s, on proof', async () => {
  const f = fixture({ now: '2026-09-19T10:00:00Z' });
  const now = Date.parse('2026-09-19T10:00:00Z');
  f.dirs.add('/w/runner/scratch/old-20260910T090000Z');
  f.scratchAges['/w/runner/scratch/old-20260910T090000Z'] = now - 9 * 24 * 60 * 60 * 1000;
  await createRunner({ deps: f.deps }).chores();
  assert.deepEqual(f.calls.rmScratch, []);
  assert.ok(f.dirs.has('/w/runner/scratch/old-20260910T090000Z'));
  assert.doesNotMatch(f.files['/w/runner/log/runner.log'] || '', /scratch:/u);
});

/* ------------------------------------------------ disk pressure (disk-pressure.js) */

/**
 * The cleanup's process, run in this one: the runner starts it through its
 * `cleanup` door, and the work is `cleanup-run.js` itself over the fixture's
 * files and its stand-ins for tidy's rules and Docker. A launched cleanup is
 * alive until it has ended; `settle` waits for every one started, and a held
 * one (`disk.gate`) stays going until it opens.
 */
function cleanupBeside(f) {
  const going = new Map();
  // `die` is the process gone where it stands: its claim stays, and nothing of its end is written.
  const beside = { started: [], die: (pid) => going.delete(pid), settle: async () => { while (going.size) await Promise.all(going.values()); } };
  const others = f.deps.alive;
  f.deps.alive = (pid) => going.has(Number(pid)) || others(pid);
  const stamp = () => f.deps.now().toISOString().replace(/\.\d{3}Z$/u, 'Z');
  const say = (line) => f.deps.append('/w/runner/log/runner.log', `${stamp()}  ${line}\n`);
  const row = (entry) => {
    const path = '/w/runner/log/runs.tsv';
    f.files[path] = `${f.files[path] ?? `${tsvHeader()}\n`}${tsvRow(entry)}\n`;
  };
  async function run() {
    const path = '/w/runner/cleanup.json';
    const claim = JSON.parse(f.files[path]);
    const progress = (patch) => {
      const now = JSON.parse(f.files[path]);
      f.files[path] = JSON.stringify({ ...now, progress: { ...now.progress, ...patch, at: stamp() } });
    };
    const disk = createDiskPressure({
      path: '/w/runner/scratch', stateDir: '/w/runner', freeBytes: f.deps.freeBytes, read: f.deps.read,
      writeJson: (at, value) => { f.files[at] = JSON.stringify(value); }, now: f.deps.now, pid: claim.pid, alive: f.deps.alive, identity: (pid) => f.deps.cleanup.identity(pid),
      lock: (fn) => fn(), say,
      steps: pressureSteps({ env: f.deps.env, docker: claim.docker !== false, progress, tidy: (options) => f.deps.pressureTidy(options), images: (options) => f.deps.pressureDocker(options) }),
    });
    await runCleanup({ claim, progress, doors: { now: () => f.deps.now().getTime(), say, row, disk, tidy: (options) => f.deps.tidy(options), docker: async () => null } });
    delete f.files[path];
  }
  f.deps.cleanup = {
    identity: () => null,
    kill: (pid) => { going.delete(Math.abs(pid)); },
    launch: (spec) => {
      const pid = 70000 + beside.started.length;
      beside.started.push({ pid, ...spec });
      going.set(pid, new Promise((resolve) => { setImmediate(resolve); }).then(run).finally(() => going.delete(pid)));
      return pid;
    },
  };
  return beside;
}

/**
 * The disk as the fixture's statfs reads it, and the pressure pass's two
 * halves faked on it: each frees what the test says, which the next reading
 * sees, while its estimate may say more.
 */
function onDisk(f, free, { tidyFrees = 0, tidyEstimate = tidyFrees, dockerFrees = 0, docker = { up: true, pruned: [{ what: 'images', ok: true, reclaimed: '0B', detail: null }] } } = {}) {
  const disk = { free, steps: [], read: [], tidyFrees, dockerFrees, docker, gate: null, beside: cleanupBeside(f) };
  f.deps.freeBytes = (path) => { disk.read.push(path); if (disk.free instanceof Error) throw disk.free; return disk.free; };
  f.deps.pressureTidy = async () => {
    disk.steps.push('tidy');
    if (disk.gate) await disk.gate;
    disk.free += disk.tidyFrees;
    return {
      list: { targets: [{ path: '/w/runner/scratch/s/wt', bytes: tidyEstimate }], kept: [{ path: '/w/runner/scratch/legacy/wt', rule: 'S', why: 'its scratch directory has no ownership record — legacy scratch is kept' }] },
      outcome: { removed: 1, applied: [] },
    };
  };
  f.deps.pressureDocker = async () => { disk.steps.push('docker'); disk.free += disk.dockerFrees; return disk.docker; };
  return disk;
}
/** The events a pass wrote; the others say who was refused. */
const passEvents = (f) => pressureEvents(f).filter((event) => event.steps.length);
const pressureState = (f) => JSON.parse(f.files['/w/runner/disk-pressure.json'] ?? 'null');
const pressureEvents = (f) => JSON.parse(f.files['/w/runner/disk-pressure-events.json'] ?? '[]');
const GBYTES = 1e9;

test('cleanup starts below 30 GB while admission stays at 20 GB and preserves cleanup cooldown', async () => {
  const files = new Map(); let free = 30e9; let passes = 0;
  const policy = createDiskPressure({ path: '/disk', stateDir: '/state', pid: 1,
    freeBytes: () => free, read: (path) => files.get(path), writeJson: (path, value) => files.set(path, JSON.stringify(value)),
    now: () => Date.parse('2026-11-06T12:00:00Z'),
    steps: [{ name: 'tidy', run: async () => { passes += 1; return {}; } }],
  });
  await policy.poll(); assert.equal(passes, 0, '30 GB does not trigger cleanup');
  free = 30e9 - 1; await policy.poll(); assert.equal(passes, 1, 'cleanup begins below 30 GB');
  const cooldown = policy.readState().cooldown_until; assert.ok(cooldown);
  for (const amount of [25e9, 20e9]) {
    free = amount; assert.equal((await policy.admit()).admitted, true, `${amount} admits work`);
    assert.equal(policy.readState().cooldown_until, cooldown, 'admission does not clear cleanup pressure');
  }
  free = 20e9 - 1; assert.equal((await policy.admit()).admitted, false, 'below 20 GB still refuses');
  assert.equal(passes, 1, 'cooldown prevents repeated unsuccessful cleanup');
});

test('shared admission excludes other policy instances through allocation/start, and lock failure refuses', async () => {
  for (const otherPid of [1, 2]) {
    const files = new Map();
    let free = 20e9;
    const options = { path: '/disk', stateDir: '/state', freeBytes: () => free,
      read: (p) => files.get(p), writeJson: (p, v) => files.set(p, JSON.stringify(v)), alive: () => true };
    const first = createDiskPressure({ ...options, pid: 1 });
    const second = createDiskPressure({ ...options, pid: otherPid });
    const admitted = await first.admit({ hold: true });
    assert.equal(admitted.admitted, true);
    const contended = await second.admit({ hold: true });
    assert.deepEqual([contended.admitted, contended.busy], [false, true], 'live admission contention is a retryable wait, not a disk shortage');
    free = 19e9; // the admitted allocation consumed space before releasing
    admitted.release();
    assert.equal((await second.admit()).admitted, false);
    free = 20e9;
    assert.equal((await second.admit()).admitted, true);
  }
  const failed = createDiskPressure({ path: '/disk', stateDir: '/state', freeBytes: () => 50e9,
    read: () => null, writeJson: () => assert.fail('must not write without exclusion'), lock: () => { throw new Error('held'); } });
  assert.match((await failed.admit()).reason, /lock unavailable/u);
});

test('a release that meets a busy lock does not throw, and is tried again until the lease is gone', async () => {
  const files = new Map(); const retries = []; let busy = false;
  const policy = createDiskPressure({ path: '/disk', stateDir: '/state', pid: 1, freeBytes: () => 50e9,
    read: (p) => files.get(p), writeJson: (p, v) => files.set(p, JSON.stringify(v)), later: (fn) => retries.push(fn),
    lock: (fn) => { if (busy) throw new Error('the runner lock is held'); return fn(); } });
  const admitted = await policy.admit({ hold: true });
  busy = true;
  admitted.release();
  retries.shift()();
  busy = false;
  assert.equal((await policy.admit()).busy, true, 'the lease stands until a retry is written');
  retries.shift()();
  assert.equal(policy.readState().admission_lease, null);
  assert.equal((await policy.admit()).admitted, true);
  assert.deepEqual(retries, [], 'a written release is not tried again');
});

test('runner holds admission during dependency allocation and rechecks before spawning', async () => {
  const f = goalFixture({ alpha: {} });
  const disk = onDisk(f, 20e9);
  let heldAtAllocation = false;
  f.deps.attachDeps = async () => {
    heldAtAllocation = pressureState(f)?.admission_lease?.trigger === 'session:start';
    disk.free = 19e9;
    return { ok: true };
  };
  assert.equal((await createRunner({ deps: f.deps }).pass()).waited, 'skipped:disk');
  assert.equal(f.calls.sessions.length, 0);
  assert.equal(heldAtAllocation, true, 'allocation happens only while admission is held');
  assert.equal(pressureState(f).admission_lease, null);
  assert.equal(pressureEvents(f).at(-1).admission.admitted, false);
});

test('runner distinguishes admission contention at pass entry and final launch from disk shortage', async () => {
  const f = goalFixture({ a: {}, b: {} });
  const disk = onDisk(f, 33e9);
  let release;
  const allocation = new Promise((resolve) => { release = resolve; });
  f.deps.attachDeps = async () => { await allocation; return { ok: true }; };
  const runner = createRunner({ deps: f.deps });
  const first = runner.pass({ lane: 0 });
  const second = runner.pass({ lane: 1 });
  try {
    await turns();
    assert.equal((await second).waited, 'skipped:disk-busy', 'simultaneous passes contend at final launch');
    assert.equal((await runner.pass({ lane: 1 })).waited, 'skipped:disk-busy', 'a later pass contends at entry');
    assert.equal(f.files['/w/runner/disk.json'], undefined, 'contention does not claim insufficient disk');
    assert.equal(f.calls.sessions.length, 0, 'allocation remains exclusive');
    disk.free = 19e9;
  } finally { release(); }
  assert.equal((await first).waited, 'skipped:disk', 'fresh recheck refuses the consumed disk space');
  assert.equal(pressureState(f).admission_lease, null);
});

test('runLoop: STOP and UPDATE interrupt admission contention without taking a live owner lease', async () => {
  for (const order of ['STOP', 'UPDATE']) {
    const f = goalFixture({ a: {} }, { livePids: [777] });
    onDisk(f, 33e9);
    const owner = { pid: 777, token: 'live', since: '2026-08-29T09:59:00Z' };
    f.files['/w/runner/disk-pressure.json'] = JSON.stringify({ admission_lease: owner });
    const sleeps = [];
    const handovers = [];
    f.deps.sleep = async (ms) => {
      sleeps.push(ms);
      f.files[`/w/runner/${order}`] = '';
      await new Promise((resolve) => setImmediate(resolve));
    };
    f.deps.handOver = async (options) => { handovers.push(options); delete f.files['/w/runner/UPDATE']; return { ok: true }; };
    assert.equal(await runLoop({ deps: f.deps }), 0);
    assert.deepEqual(f.calls.sessions, []);
    assert.deepEqual(pressureState(f).admission_lease, owner, 'a live owner is never reclaimed');
    assert.ok(sleeps.includes(1000), 'contention uses short retry waits');
    assert.equal(handovers.length, order === 'UPDATE' ? 1 : 0);
  }
});

test('STOP and UPDATE during allocation cancel spawn and release admission and the lane slot', async () => {
  for (const order of ['STOP', 'UPDATE']) {
    const f = goalFixture({ a: {} });
    onDisk(f, 33e9);
    f.deps.laneCount = () => ({ lanes: 1 });
    f.deps.attachDeps = async () => { f.files[`/w/runner/${order}`] = ''; return { ok: true }; };
    const runner = createRunner({ deps: f.deps });
    await runner.pass();
    assert.deepEqual(f.calls.sessions, []);
    assert.equal(pressureState(f).admission_lease, null);
    assert.equal(f.files['/w/runner/current-memoro.json'], undefined);
    delete f.files[`/w/runner/${order}`];
    // STOP is sticky within a runner; a fresh runner proves restart recovery.
    f.deps.attachDeps = async () => ({ ok: true });
    const resumed = order === 'STOP' ? createRunner({ deps: f.deps }) : runner;
    assert.equal((await resumed.pass()).ran, 1);
    assert.deepEqual(f.calls.sessions.map((call) => call.env.MC_GOAL), ['prog/a']);
  }
});

test('runLoop: reboot admission contention fills all 15 lanes promptly without duplicate starts', async (t) => {
  const names = Array.from({ length: 15 }, (_, i) => `work-${i}`);
  const f = goalFixture(Object.fromEntries(names.map((name) => [name, {}])));
  onDisk(f, 33e9);
  // Persisted records from the dead runner survive reboot. Its lease and lane
  // must be recovered, without changing the configured total.
  f.files['/w/runner/disk-pressure.json'] = JSON.stringify({ admission_lease: { pid: 777, token: 'old' } });
  f.files['/w/runner/current-memoro.json'] = JSON.stringify({ pid: 777, lane: 0, name: 'goal:prog/work-0' });
  f.deps.laneCount = () => ({ lanes: 15 });
  const sleeps = [];
  const starts = [];
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  f.answer = async (call) => { starts.push(call.env.MC_GOAL); await held; return endsGoal(f)(call); };
  // Ten-minute naps stay asleep; short retry timers advance deterministically.
  // No real model, process, filesystem, or elapsed-time wait is needed.
  const wake = [];
  f.deps.sleep = (ms) => {
    sleeps.push(ms);
    return new Promise((resolve) => {
      if (ms < UPDATE_POLL_MS) setImmediate(resolve);
      else wake.push(resolve);
    });
  };
  const stop = () => { f.files['/w/runner/STOP'] = ''; release(); for (const resolve of wake.splice(0)) resolve(); };
  t.after(stop);
  const run = runLoop({ deps: f.deps });
  await turns(100);
  try {
    assert.deepEqual([...starts].sort(), names.map((name) => `prog/${name}`).sort(), 'every configured lane starts a distinct goal before the idle sleep expires');
    assert.ok(sleeps.some((ms) => ms > 0 && ms <= 1000), 'contention retries within one second');
    assert.equal(pressureState(f).admission_lease, null, 'spawn releases admission while sessions remain active');
    assert.equal(f.deps.laneCount().lanes, 15);
  } finally { stop(); await run; }
});

test('pending cleanup stays exclusive while sessions start at 20 GB or above', async () => {
  const files = new Map();
  let free = 19e9;
  let release;
  const pending = new Promise((resolve) => { release = resolve; });
  const removed = [];
  const options = { path: '/disk', stateDir: '/state', pid: 1, alive: () => true,
    freeBytes: () => free, read: (p) => files.get(p), writeJson: (p, v) => files.set(p, JSON.stringify(v)),
    steps: [{ name: 'tidy', run: async () => { removed.push('safe'); await pending; free = 40e9; return {}; } }] };
  const first = createDiskPressure(options);
  const second = createDiskPressure(options);
  const pass = first.admit();
  await Promise.resolve();
  assert.equal((await second.poll()).relief.skipped, 'busy');
  assert.equal((await second.admit()).admitted, false, 'below 20 GB waits');
  for (const policy of [first, second]) {
    for (const amount of [20e9, 25e9, 30e9]) {
      free = amount;
      const admitted = await policy.admit({ hold: true });
      assert.equal(admitted.admitted, true, `${amount} starts while cleanup is pending`);
      assert.equal((await admitted.recheck()).admitted, true);
      free = 20e9 - 1;
      assert.equal((await admitted.recheck()).admitted, false, 'recheck still protects the floor');
      admitted.release();
    }
  }
  assert.deepEqual(removed, ['safe']);
  release();
  assert.equal((await pass).admitted, true, 'the original start also uses reclaimed space');
  assert.equal((await second.admit()).admitted, true);
});

test('at exactly 20 GB a session starts, and a healthy disk runs no cleanup or diagnostic event', async () => {
  const f = goalFixture({ alpha: {} });
  const disk = onDisk(f, 20e9);
  f.files['/w/runner/disk.json'] = JSON.stringify({ line: 'disk: 1.0 GB free — no session started' });
  const r = await createRunner({ deps: f.deps }).pass();
  assert.equal(r.ran, 1);
  assert.deepEqual(disk.steps, []);
  assert.deepEqual([...new Set(disk.read)], ['/w/runner/scratch'], 'the volume read is the one MC_SCRATCH is made on');
  assert.equal(pressureState(f).admission_lease, null);
  assert.equal(pressureState(f).last_cleanup, undefined);
  assert.deepEqual(pressureEvents(f), []);
  assert.equal('/w/runner/disk.json' in f.files, false, 'the page line goes');
  assert.doesNotMatch(f.files['/w/runner/log/runner.log'], /disk:/u);
});

test('20 GB minus one byte runs one pressure pass before the session, stops at 40 GB, and records measured beside estimated', async () => {
  const f = goalFixture({ alpha: {} });
  const disk = onDisk(f, 20e9 - 1, { tidyFrees: 22 * GBYTES, tidyEstimate: 30 * GBYTES });
  const runner = createRunner({ deps: f.deps });
  const refused = await runner.pass();
  assert.deepEqual([refused.ran, refused.waited, disk.steps], [0, 'skipped:disk', []], 'the pass does not wait for the cleanup');
  await disk.beside.settle();
  assert.equal((await runner.pass()).ran, 1);
  assert.deepEqual(disk.steps, ['tidy'], 'at 40 GB Docker is not asked');
  const [event] = passEvents(f);
  assert.deepEqual({
    trigger: event.trigger, before: event.before_bytes, after: event.after_bytes, delta: event.measured_delta_bytes, estimate: event.estimate_bytes,
    outcome: event.outcome, steps: event.steps.map((step) => step.name), shortfall: event.shortfall_bytes,
  }, {
    trigger: 'session:lane', before: 20e9 - 1, after: 20e9 - 1 + 22 * GBYTES, delta: 22 * GBYTES, estimate: 30 * GBYTES,
    outcome: 'recovered', steps: ['archive', 'tidy'], shortfall: 0,
  });
  assert.equal(event.steps[1].kept[0].why, 'its scratch directory has no ownership record — legacy scratch is kept');
  const state = pressureState(f);
  assert.deepEqual([state.status, state.cooldown_until, state.last_cleanup.outcome, state.lease], ['healthy', null, 'recovered', null]);
  assert.match(f.files['/w/runner/log/runner.log'], /disk: 19\.9 GB free, below 30\.0 GB \(session:lane\) — cleanup started beside the work, pid 70000$/mu);
  assert.match(f.files['/w/runner/log/runner.log'], /disk: pressure pass \(session:lane\) recovered/u);
});

test('below 20 GB with safe candidates exhausted: refused with free bytes and reason, a persisted cooldown a restart obeys, a pass again after it', async () => {
  let clock = Date.parse('2026-08-29T10:00:00Z');
  const f = goalFixture({ alpha: {} });
  f.deps.now = () => new Date(clock);
  const disk = onDisk(f, 15 * GBYTES, { tidyFrees: GBYTES });
  const r = await createRunner({ deps: f.deps }).pass();
  assert.deepEqual([r.ran, r.waited, f.calls.sessions.length], [0, 'skipped:disk', 0]);
  await disk.beside.settle();
  assert.deepEqual(disk.steps, ['tidy', 'docker'], 'every safe step, then it stops');
  let state = pressureState(f);
  assert.deepEqual(
    [state.status, state.available_bytes, state.shortfall_bytes, state.cooldown_until, state.last_cleanup.outcome],
    ['pressure', 16 * GBYTES, 24 * GBYTES, '2026-08-29T10:05:00.000Z', 'shortfall'],
  );

  // A restart: a new runner on the same files, within the five minutes.
  clock += COOLDOWN_MS - 1000;
  const again = await createRunner({ deps: f.deps }).pass();
  assert.equal(again.waited, 'skipped:disk');
  assert.equal(disk.steps.length, 2, 'the cooldown survives the restart: no second pass');
  assert.match(JSON.parse(f.files['/w/runner/disk.json']).line, /the last pressure pass could not restore it \(shortfall\), next pass after 2026-08-29T10:05:00\.000Z$/u);
  assert.equal(pressureEvents(f).at(-1).outcome, 'cooldown');

  // After it, a pass that restores the pressure line admits, short of 40 GB.
  clock += 1000;
  disk.tidyFrees = 5 * GBYTES;
  assert.equal((await createRunner({ deps: f.deps }).pass()).waited, 'skipped:disk');
  await disk.beside.settle();
  const after = await createRunner({ deps: f.deps }).pass();
  assert.equal(after.ran, 1);
  state = pressureState(f);
  assert.deepEqual([state.status, state.cooldown_until, state.last_cleanup.outcome, state.shortfall_bytes], ['pressure', '2026-08-29T10:10:00.000Z', 'shortfall', 19 * GBYTES]);
  assert.equal('/w/runner/disk.json' in f.files, false);
});

test('a disk that cannot be read refuses new sessions, shows it, and runs no pass; a reading clears it', async () => {
  const f = goalFixture({ alpha: {} });
  const disk = onDisk(f, new Error('EIO'));
  const runner = createRunner({ deps: f.deps });
  assert.equal((await runner.pass()).waited, 'skipped:disk');
  assert.deepEqual([disk.steps, f.calls.sessions.length, pressureState(f).status], [[], 0, 'unknown']);
  assert.equal(JSON.parse(f.files['/w/runner/disk.json']).line, 'disk: unknown free — no session started: free space could not be measured');
  assert.equal(pressureEvents(f).at(-1).outcome, 'unknown');
  disk.free = 50 * GBYTES;
  assert.equal((await runner.pass()).ran, 1);
  assert.equal(pressureState(f).status, 'healthy');
});

test('two lanes asking at once start one cleanup, neither waits for it, and each decides on a later reading', async () => {
  for (const [frees, ran] of [[2 * GBYTES, [1]], [0, [0]]]) {
    const f = goalFixture({ alpha: {}, beta: {} });
    const disk = onDisk(f, 19 * GBYTES, { tidyFrees: frees });
    let open;
    disk.gate = new Promise((resolve) => { open = resolve; });
    const runner = createRunner({ deps: f.deps });
    const results = await Promise.all([runner.pass({ lane: 0 }), runner.pass({ lane: 1 })]);
    assert.deepEqual(results.map((r) => r.waited), ['skipped:disk', 'skipped:disk'], 'neither waits while the cleanup is held');
    open();
    await disk.beside.settle();
    assert.equal(disk.beside.started.length, 1, 'one cleanup for both');
    assert.deepEqual(disk.steps.filter((step) => step === 'tidy'), ['tidy']);
    assert.equal((await runner.pass({ lane: 0 })).ran, ran[0], 'the lane remeasures and starts on a later pass');
  }
});

/** A deploy's own disk policy over the fixture, as `mcDiskPressure` builds it: its cleanup is the same claim. */
function deployPolicy(f, beside, said) {
  const cleanup = createCleanup({
    root: '/w', read: f.deps.read, write: f.deps.writeJson, remove: f.deps.remove, mkdir: () => {}, lock: (fn) => fn(),
    now: () => f.deps.now().getTime(), pid: 4243, alive: f.deps.alive, identity: () => null, launch: f.deps.cleanup.launch, say: (line) => said.push(line),
  });
  const policy = createDiskPressure({
    path: '/w/runner/scratch', stateDir: '/w/runner', freeBytes: f.deps.freeBytes, read: f.deps.read, writeJson: f.deps.writeJson,
    now: f.deps.now, pid: 4243, alive: f.deps.alive, lock: (fn) => fn(), say: (line) => said.push(line),
    cleanup: { current: cleanup.current, start: ({ trigger, available }) => cleanup.start({ kind: 'for space', trigger, before_bytes: available }) },
  });
  const turn = () => new Promise((resolve) => { setImmediate(resolve); });
  return { cleanup, admit: () => policy.admitWaiting({ trigger: 'deploy', what: 'the deploy script', hold: true, sleep: turn, clock: () => 0, say: (line) => said.push(line) }) };
}

test('a cleanup that never ends holds up nothing: a session starts, the chores finish and the disk is read again', async () => {
  for (const held of ['for space', 'daily']) {
    const f = goalFixture({ alpha: {} });
    const disk = onDisk(f, held === 'daily' ? 50 * GBYTES : 25 * GBYTES);
    const never = new Promise(() => {});
    disk.gate = never;
    f.deps.tidy = () => never;
    const runner = createRunner({ deps: f.deps });
    if (held === 'daily') await runner.chores();
    else await runner.diskTick();
    assert.deepEqual(disk.beside.started.map((one) => one.kind), [held]);
    disk.free = 25 * GBYTES;
    assert.equal((await runner.pass()).ran, 1, `${held}: a session starts`);
    await runner.chores();
    const reads = disk.read.length;
    await runner.diskTick();
    assert.ok(disk.read.length > reads, `${held}: a second reading`);
    assert.equal(disk.beside.started.length, 1);
    assert.equal(JSON.parse(f.files['/w/runner/cleanup.json']).kind, held, 'and it is still going');
  }
});

test('the daily cleanup, one for space, a deploy and mc tidy --apply at the same time give one process', async () => {
  for (const first of ['the runner', 'the deploy', 'mc tidy']) {
    const f = goalFixture({ alpha: {} }, { livePids: [4243] });
    const disk = onDisk(f, 19 * GBYTES, { tidyFrees: 2 * GBYTES });
    let open;
    disk.gate = new Promise((resolve) => { open = resolve; });
    const tidy = f.deps.tidy;
    f.deps.tidy = async (options) => { await disk.gate; disk.free += disk.tidyFrees; return tidy(options); };
    const runner = createRunner({ deps: f.deps });
    const said = [];
    const deploy = deployPolicy(f, disk.beside, said);
    const out = [];
    const err = [];
    let byHand = 0;
    const hand = () => tidyCommand({ apply: true, days: 14 }, {
      stdout: { write: (text) => { out.push(text); } }, stderr: { write: (text) => { err.push(text); } }, env: f.deps.env, disk: () => null, cleanup: deploy.cleanup,
      tidy: () => { byHand += 1; return { list: { targets: [], kept: [] }, listPath: '/w/runner/tidy/list.json', outcome: { removed: 0, applied: [] } }; },
      docker: async () => { await disk.gate; disk.free += disk.tidyFrees; return null; },
    });
    const askers = { 'the runner': () => Promise.all([runner.chores(), runner.diskTick()]), 'the deploy': () => deploy.admit(), 'mc tidy': hand };
    const order = [first, ...Object.keys(askers).filter((name) => name !== first)];
    const asked = Object.fromEntries(order.map((name) => [name, askers[name]()]));
    await new Promise((resolve) => { setImmediate(resolve); });
    await new Promise((resolve) => { setImmediate(resolve); });
    assert.equal(disk.beside.started.length + byHand, 1, `${first} first: one process`);
    if (first === 'mc tidy') assert.equal(err.length, 0);
    else {
      assert.equal(await asked['mc tidy'], 1);
      assert.match(err.join(''), /^mc: a cleanup is already going \((for space|daily), pid 70000, since 10:00\) — nothing was started; its output is in .*\/runner\/log\/tidy\.log\n$/u);
    }
    open();
    const admitted = await asked['the deploy'];
    await Promise.all(Object.values(asked));
    await disk.beside.settle();
    assert.equal(admitted.admitted, true, `${first} first: the deploy goes on once there is room`);
    assert.equal(disk.beside.started.length + byHand, 1, `${first} first: and still one`);
  }
});

test('a cleanup that dies mid-way releases its claim, leaves one failed daily row and lets the next start; a new runner during it starts none', async () => {
  const f = goalFixture({ alpha: {} });
  const disk = onDisk(f, 50 * GBYTES);
  const never = new Promise(() => {});
  disk.gate = never;
  f.deps.tidy = () => never;
  await createRunner({ deps: f.deps }).chores();
  const after = createRunner({ deps: f.deps });
  await after.chores();
  assert.equal(disk.beside.started.length, 1, 'the new runner starts no second one');
  assert.deepEqual(runRows(f.files).filter((row) => row.kind === 'tidy'), [], 'and writes no row for one still going');

  disk.beside.die(70000);
  await after.diskTick();
  assert.equal('/w/runner/cleanup.json' in f.files, false);
  await after.chores();
  await createRunner({ deps: f.deps }).chores();
  assert.deepEqual(runRows(f.files).filter((row) => row.kind === 'tidy').map((row) => row.exit), ['1'], 'one failed row, and no second try today');
  assert.match(f.files['/w/runner/log/runner.log'], /tidy \(daily\): failed — the cleanup's process ended without a result; next try tomorrow/u);

  disk.free = 25 * GBYTES;
  await after.diskTick();
  assert.deepEqual(disk.beside.started.map((one) => one.kind), ['daily', 'for space']);
});

test('a cleanup another live process is going means none is started here; a dead one is released and tried again after the pause', async () => {
  let clock = Date.parse('2026-08-29T10:00:00Z');
  const f = goalFixture({ alpha: {} }, { livePids: [777] });
  f.deps.now = () => new Date(clock);
  const disk = onDisk(f, 19 * GBYTES, { tidyFrees: 2 * GBYTES });
  f.files['/w/runner/cleanup.json'] = JSON.stringify({ pid: 777, token: 'other', kind: 'for space', since: '2026-08-29T09:59:00Z', trigger: 'deploy', progress: { at: '2026-08-29T09:59:00Z' } });
  assert.equal((await createRunner({ deps: f.deps }).pass()).waited, 'skipped:disk');
  assert.deepEqual([disk.steps, disk.beside.started], [[], []]);
  assert.match(JSON.parse(f.files['/w/runner/disk.json']).line, /pid 777 is reclaiming space now/u);

  const alive = f.deps.alive;
  f.deps.alive = (pid) => pid !== 777 && alive(pid);
  assert.equal((await createRunner({ deps: f.deps }).pass()).waited, 'skipped:disk');
  assert.deepEqual([disk.beside.started, '/w/runner/cleanup.json' in f.files], [[], false]);
  assert.match(f.files['/w/runner/log/runner.log'], /disk: cleanup pid 777 ended without a result — next pass after 2026-08-29T10:05Z/u);

  clock += COOLDOWN_MS;
  await createRunner({ deps: f.deps }).pass();
  await disk.beside.settle();
  assert.equal((await createRunner({ deps: f.deps }).pass()).ran, 1);
  assert.deepEqual([disk.steps, pressureState(f).lease], [['tidy', 'docker'], null]);
});

test('a dead cleanup for space whose number another process now has holds nothing: the next one runs its steps', async () => {
  for (const next of ['another number', 'the same number']) {
    let clock = Date.parse('2026-08-29T10:00:00Z');
    const reused = next === 'the same number' ? 70001 : 70000;
    const f = goalFixture({ alpha: {} });
    f.deps.now = () => new Date(clock);
    const disk = onDisk(f, 15 * GBYTES, { tidyFrees: 10 * GBYTES });
    let boot = 'before';
    f.deps.cleanup.identity = (pid) => ({ bootId: boot, starttime: String(pid), state: 'S' });
    disk.gate = new Promise(() => {});
    await createRunner({ deps: f.deps }).diskTick();
    await turns();
    assert.deepEqual([disk.steps, pressureState(f).lease.pid], [['tidy'], 70000], 'killed in its first step, holding the pass');

    // The server restarts: the cleanup is gone, and its number goes to a process that is not mc's.
    disk.beside.die(70000);
    boot = 'after';
    disk.gate = null;
    const others = f.deps.alive;
    f.deps.alive = (pid) => pid === reused || others(pid);
    f.files['/w/runner/disk-pressure.json'] = JSON.stringify({ ...pressureState(f), lease: { ...pressureState(f).lease, pid: reused } });
    const runner = createRunner({ deps: f.deps });
    await runner.diskTick();
    assert.equal('/w/runner/cleanup.json' in f.files, false, 'its claim is released');
    clock += COOLDOWN_MS;
    await runner.diskTick();
    await disk.beside.settle();
    assert.deepEqual(disk.steps, ['tidy', 'tidy', 'docker'], `${next}: the next cleanup runs`);
    assert.deepEqual([pressureState(f).lease, passEvents(f).at(-1).after_bytes], [null, 25 * GBYTES]);
    assert.equal((await runner.pass()).ran, 1);
  }
});

test('a cleanup for space that finds the pass held says that nothing was tidied, and the ordinary pause follows', async () => {
  const f = goalFixture({ alpha: {} }, { livePids: [777] });
  const disk = onDisk(f, 15 * GBYTES);
  f.files['/w/runner/disk-pressure.json'] = JSON.stringify({ lease: { pid: 777, token: 'other' } });
  const runner = createRunner({ deps: f.deps });
  await runner.diskTick();
  await disk.beside.settle();
  assert.match(f.files['/w/runner/log/runner.log'], /disk: pressure pass \(monitor\) failed — pid 777 holds the pressure pass; nothing was tidied; next pass after 2026-08-29T10:05Z$/mu);
  await runner.diskTick();
  assert.deepEqual([disk.steps, disk.beside.started.length], [[], 1], 'the pause holds the next one');
});

test('the event history keeps the newest EVENTS_KEEP: the oldest goes when one more is written', async () => {
  const f = goalFixture({ alpha: {} });
  onDisk(f, new Error('EIO'));
  f.files['/w/runner/disk-pressure-events.json'] = JSON.stringify(Array.from({ length: EVENTS_KEEP }, (_, n) => ({ at: `old-${n}` })));
  await createRunner({ deps: f.deps }).pass();
  const events = pressureEvents(f);
  assert.equal(EVENTS_KEEP, 100);
  assert.deepEqual([events.length, events[0].at, events.at(-2).at, events.at(-1).outcome], [100, 'old-1', 'old-99', 'unknown']);
});

test('a failed Docker prune makes a failed pass, not a file-only success, and the cooldown says so', async () => {
  const f = goalFixture({ alpha: {} });
  const disk = onDisk(f, 15 * GBYTES, { docker: { up: true, pruned: [{ what: 'images', ok: false, reclaimed: null, detail: 'daemon busy' }] } });
  await createRunner({ deps: f.deps }).pass();
  await disk.beside.settle();
  const [event] = passEvents(f);
  assert.deepEqual([event.failed, event.errors, event.outcome], [true, ['docker-images: images: daemon busy'], 'no-progress']);
  assert.deepEqual([pressureState(f).last_cleanup.failed, pressureState(f).cooldown_why], [true, 'no-progress, a step failed']);
  assert.match(f.files['/w/runner/log/runner.log'], /failed: docker-images: images: daemon busy/u);
});

test('the monitor reads the disk every minute on its own timer and relieves pressure while a session and a chore are still running', async () => {
  const f = goalFixture({ alpha: {} });
  f.deps.laneCount = () => ({ lanes: 1 });
  const disk = onDisk(f, 35 * GBYTES, { tidyFrees: 10 * GBYTES });
  const timers = [];
  f.deps.every = (ms, fn) => { const timer = { ms, fn, stopped: false }; timers.push(timer); return () => { timer.stopped = true; }; };
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  let entered;
  const inSession = new Promise((resolve) => { entered = resolve; });
  f.answer = async (call) => { entered(); await held; return okSession()(call); };
  // A chore that does not end either: the monitor must not wait behind it.
  f.deps.reapDevServers = async () => { await held; return []; };
  const loop = runLoop({ deps: f.deps, awake: false });
  await inSession;
  assert.deepEqual(timers.map((timer) => timer.ms), [POLL_MS]);
  assert.equal(POLL_MS, 60_000);
  await timers[0].fn();
  assert.deepEqual([pressureState(f).last_cleanup, disk.steps], [undefined, []], 'healthy: no cleanup');
  disk.free = 18 * GBYTES;
  await timers[0].fn();
  await disk.beside.settle();
  assert.deepEqual(disk.steps, ['tidy', 'docker']);
  const [event] = passEvents(f);
  assert.deepEqual([event.trigger, event.before_bytes, event.after_bytes, event.outcome], ['monitor', 18 * GBYTES, 28 * GBYTES, 'shortfall']);
  assert.equal(f.calls.sessions.length, 1, 'the session in flight goes on');
  f.files['/w/runner/STOP'] = '';
  release();
  assert.equal(await loop, 0);
  assert.equal(timers[0].stopped, true, 'the timer stops with the runner');
});

const doneAnHourAgo = '## 2026-09-01T09:00Z · claude opus · done · ready\n\nDone: arbete\n';

test('the pressure pass archives a goal done an hour ago, and a refused one stays with its reason', async () => {
  const f = goalFixture({
    fresh: { stage: 'done', log: doneAnHourAgo },
    held: { stage: 'done', log: doneAnHourAgo },
    work: {},
  }, { now: '2026-09-01T10:00:00Z', dirty: ['held'] });
  const disk = onDisk(f, 15 * GBYTES);
  assert.ok(f.files[`${GOALS}/fresh/GOAL.json`], 'nothing has run yet');
  await createRunner({ deps: f.deps }).pass();
  await disk.beside.settle();
  assert.equal(f.files[`${GOALS}/fresh/GOAL.json`], undefined, 'archived by the pressure pass');
  assert.equal(goalField(f.files['/w/programs/prog/goals/.archive/fresh/GOAL.json'], 'stage'), 'done');
  assert.equal(goalField(f.files[`${GOALS}/held/GOAL.json`], 'stage'), 'done', 'refused: it stays, and stays done');
  assert.equal(goalField(f.files[`${GOALS}/work/GOAL.json`], 'stage'), 'build', 'a goal not finished is never archived');
  const [archive] = passEvents(f)[0].steps;
  assert.deepEqual([archive.name, archive.removed], ['archive', 1]);
  assert.match(archive.kept[0].why, /^not archived — memoro's worktree has uncommitted changes/u);
  assert.match(f.files['/w/runner/log/runner.log'], /fresh: done — archived to \/w\/programs\/prog\/goals\/\.archive\/fresh$/mu);
});

/**
 * 2026-10-10: one step session, three plan sessions and the brief left 30 %
 * free and swap nearly full on 8 GB. Under 20 % free a pass starts nothing,
 * says why once, and leaves the line for the page.
 */
test('under 20 % free memory no session launches, the line is said once and left for the page', async () => {
  const f = goalFixture({ alpha: {} });
  f.deps.freeMemoryPercent = () => freeMemoryPercent(undefined, {
    platform: 'linux', readFile: () => 'MemAvailable: 19 kB\nMemFree: 90 kB\nMemTotal: 100 kB\n',
  });
  const r = await createRunner({ deps: f.deps }).pass();
  assert.equal(r.ran, 0);
  assert.equal(r.waited, 'skipped:memory');
  assert.equal(f.calls.sessions.length, 0, 'no session is launched');
  const said = f.files['/w/runner/log/runner.log'].split('\n').filter((line) => /memory:/u.test(line));
  assert.equal(said.length, 1);
  assert.match(said[0], /memory: 19% free, below 20% — no session started$/u);
  const written = JSON.parse(f.files['/w/runner/memory.json']);
  assert.equal(written.free_percent, 19);
  assert.equal(written.line, 'memory: 19% free, below 20% — no session started');
});

test('at 20 % free memory a session launches, and the memory line is taken off the page', async () => {
  const f = goalFixture({ alpha: {} });
  f.files['/w/runner/memory.json'] = JSON.stringify({ line: 'memory: 12% free, below 20% — no session started' });
  f.deps.freeMemoryPercent = () => freeMemoryPercent(undefined, {
    platform: 'linux', readFile: () => 'MemAvailable: 20 kB\nMemTotal: 100 kB\n',
  });
  const r = await createRunner({ deps: f.deps }).pass();
  assert.equal(r.ran, 1);
  assert.equal(f.calls.sessions.length, 1);
  assert.equal('/w/runner/memory.json' in f.files, false);
  assert.doesNotMatch(f.files['/w/runner/log/runner.log'], /memory:/u);
});

test('a memory reading that cannot be had is room: a session launches', async () => {
  const f = goalFixture({ alpha: {} });
  f.deps.freeMemoryPercent = () => null;
  const r = await createRunner({ deps: f.deps }).pass();
  assert.equal(r.ran, 1);
  assert.equal(f.calls.sessions.length, 1);
  assert.doesNotMatch(f.files['/w/runner/log/runner.log'], /memory:/u);
});

test('the chore pass runs the reaper every pass and says what it removed', async () => {
  const f = fixture();
  let passes = 0;
  f.deps.reapDevServers = async () => {
    passes += 1;
    return [{ pid: 10, kind: 'server', done: 'reaped' }, { pid: 11, kind: 'esbuild', done: 'reaped' }];
  };
  const runner = createRunner({ deps: f.deps });
  await runner.chores();
  await createRunner({ deps: f.deps }).chores(); // A fresh runner process reconciles the persisted goal.
  assert.equal(passes, 2);
  assert.match(f.files['/w/runner/log/runner.log'], /reap: 2 orphaned dev process\(es\) removed/u);
});

test('a reaper that throws is said, and the chore pass goes on', async () => {
  const f = fixture({ now: '2026-09-19T10:00:00Z' });
  const beside = cleanupBeside(f);
  let tidied = 0;
  f.deps.tidy = async () => { tidied += 1; return { outcome: { freed: 0, removed: 0, kept: 0 } }; };
  f.deps.reapDevServers = async () => { throw new Error('ps exited 1'); };
  await createRunner({ deps: f.deps }).chores();
  await beside.settle();
  assert.match(f.files['/w/runner/log/runner.log'], /reap: failed — ps exited 1/u);
  assert.equal(tidied, 1, 'the daily tidy after it still ran');
});

test('the chore pass runs the docker sweep and says its line', async () => {
  const f = fixture();
  let passes = 0;
  f.deps.dockerSweep = async () => {
    passes += 1;
    return { line: 'docker: swept 1 lease(s) whose pid is gone' };
  };
  const runner = createRunner({ deps: f.deps });
  await runner.chores();
  await runner.chores();
  assert.equal(passes, 2);
  assert.match(f.files['/w/runner/log/runner.log'], /docker: swept 1 lease\(s\) whose pid is gone/u);
});

test('a docker sweep with nothing to say says nothing', async () => {
  const f = fixture();
  f.deps.dockerSweep = async () => ({ line: null });
  await createRunner({ deps: f.deps }).chores();
  assert.doesNotMatch(f.files['/w/runner/log/runner.log'] ?? '', /docker:/u);
});

test('a docker sweep that throws is said, and the chore pass goes on', async () => {
  const f = fixture({ now: '2026-09-19T10:00:00Z' });
  const beside = cleanupBeside(f);
  let tidied = 0;
  f.deps.tidy = async () => { tidied += 1; return { outcome: { freed: 0, removed: 0, kept: 0 } }; };
  f.deps.dockerSweep = async () => { throw new Error('orbctl status timed out'); };
  await createRunner({ deps: f.deps }).chores();
  await beside.settle();
  assert.match(f.files['/w/runner/log/runner.log'], /docker: sweep failed — orbctl status timed out/u);
  assert.equal(tidied, 1, 'the daily tidy after it still ran');
});

/**
 * A locked keychain made every ask hang and leave a modal behind, one more
 * each round (2026-09-20). A repository whose ask failed is left alone for
 * 1, 2, 5 and then 15 minutes, and is asked on the first pass after; the
 * first answer clears it.
 */
test('a repository GitHub could not be asked is asked again after 1, 2, 5, 15 and 15 minutes, and a success clears it', () => {
  const f = fixture();
  let clock = Date.parse('2026-08-29T10:00:00Z');
  f.deps.now = () => new Date(clock);
  let failures = 5;
  const gh = f.deps.gh;
  f.deps.gh = (cwd, args) => {
    if (cwd === '/home/memoro' && args.includes('--limit') && failures > 0) {
      failures -= 1;
      gh(cwd, args);
      return { ok: false, stdout: '', stderr: 'error connecting to api.github.com' };
    }
    return gh(cwd, args);
  };
  f.deps.diagnoseGithub = () => ({ cause: 'keychain' });
  const runner = createRunner({ deps: f.deps });
  const asks = [];
  // One round a minute for forty minutes.
  for (let minute = 0; minute <= 40; minute += 1) {
    const before = f.calls.gh.filter((c) => c[0] === '/home/memoro' && c.includes('--limit')).length;
    const world = runner.askGithub();
    const after = f.calls.gh.filter((c) => c[0] === '/home/memoro' && c.includes('--limit')).length;
    if (after > before) asks.push(minute);
    assert.equal(world.prsFailed.includes('memoro'), minute < 38, `minute ${minute}`);
    clock += 60_000;
  }
  // Failures at 0, 1, 3, 8, 23; the fifth set a 15-minute wait, the sixth ask
  // answers at 38 — then every round asks again.
  assert.deepEqual(asks, [0, 1, 3, 8, 23, 38, 39, 40]);
  assert.equal(f.files['/w/runner/github.json'], undefined, 'the first answer clears the record');
  const log = f.files['/w/runner/log/runner.log'];
  assert.match(log, /memoro: GitHub could not be asked what is open \(error connecting to api\.github\.com\) — keychain locked, run: security unlock-keychain/u);
  assert.match(log, /10:02:00Z {2}memoro: GitHub not asked — 2 failure\(s\) since 2026-08-29T10:00:00Z, next ask at 2026-08-29T10:03:00Z/u);
  assert.match(log, /memoro: GitHub answers again after 5 failure\(s\) since 2026-08-29T10:00:00Z/u);
});

test('the record a failed ask leaves is what the page reads', () => {
  const f = fixture({ prsFail: ['memoro'] });
  f.deps.diagnoseGithub = () => ({ cause: 'token' });
  createRunner({ deps: f.deps }).askGithub();
  assert.deepEqual(JSON.parse(f.files['/w/runner/github.json']), {
    memoro: {
      since: '2026-08-29T10:00:00Z', last: '2026-08-29T10:00:00Z', attempts: 1,
      error: 'gh: not logged in', cause: 'token', next_ask: '2026-08-29T10:01:00Z',
    },
  });
});

test('a key GitHub refuses gives the page its line, and nobody is told to sign in with gh auth login', () => {
  const f = fixture();
  let said = 'mc: app key refused (GitHub answered 401) — put a new key in ~/.memoro/github-app/';
  const gh = f.deps.gh;
  f.deps.gh = (cwd, args) => (cwd === '/home/memoro' && args.includes('--limit') ? { ok: false, stdout: '', stderr: `${said}\n` } : gh(cwd, args));
  f.deps.diagnoseGithub = (error) => diagnoseGithub({ error, app: true, run: () => ({ ok: false }) });
  const line = () => {
    createRunner({ deps: f.deps }).askGithub();
    return githubFailures(JSON.parse(f.files['/w/runner/github.json']), { now: f.deps.now() }).map(githubLine);
  };
  assert.deepEqual(line(), ['GitHub unreachable for memoro since 10:00Z (app key refused) — put a new key in ~/.memoro/github-app/']);
  // GitHub away while the app is on: the error itself, and no command.
  said = "mc: error connecting to api.github.com for the app's token (ENOTFOUND)";
  f.deps.now = () => new Date('2026-08-29T10:05:00Z');
  assert.deepEqual(line(), [`GitHub unreachable for memoro since 10:00Z (${said})`]);
});

test('the chores ask GitHub once per repository, beside the fetch they already pay for', async () => {
  const f = fixture();
  const runner = createRunner({ deps: f.deps });
  const asked = runner.askGithub();
  const lists = f.calls.gh.filter((c) => c.includes('--limit'));
  assert.deepEqual(lists.map((c) => c[0]), ['/home/memoro', '/home/memoro-cli']);
  assert.deepEqual(asked.prs, []);
  assert.deepEqual(asked.prsFailed, []);
});

/**
 * The landing is `mc merge`'s own round and nothing else: the old way landed
 * without the gate and never read the base.
 */
test('run.js has no gh pr merge left in it', () => {
  const source = readFileSync(new URL('../../src/mc/run.js', import.meta.url), 'utf8');
  assert.equal(/\[\s*'pr',\s*'merge'/u.test(source), false, 'the runner lands through mc merge and nothing else');
});

/* ------------------------------------------------- work classes (ruling 59) */

test('both subscriptions are read at startup, due at 15 minutes, and a failed attempt is suppressed', async () => {
  let clock = ROUTING_NOW.getTime();
  const f = fixture({ session: okSession() });
  f.deps.now = () => new Date(clock);
  const reads = { claude: [], codex: [] };
  let timer;
  let interval;
  let releaseCodex;
  f.deps.every = (ms, fn) => { interval = ms; timer = fn; return () => { timer = null; }; };
  f.deps.refreshCodex = async () => {
    reads.codex.push(clock);
    if (reads.codex.length === 2) return new Promise((resolve) => { releaseCodex = () => resolve({ ok: false, why: 'codex vanished' }); });
    const next = applyObservation(f.deps.capacity.read(), 'codex', { windows: { primary: windowAt(0.1), secondary: null }, models: LUNA }, new Date(clock));
    f.deps.capacity.write(next);
    return { ok: true, why: null, state: next };
  };
  const claudeAnswers = [{ ok: false, why: 'login unavailable' }, { ok: true, unread: { five_hour: 'absent' } }, { ok: true, unread: {} }];
  f.deps.refreshClaude = async () => { reads.claude.push(clock); return claudeAnswers[reads.claude.length - 1]; };
  const runner = createRunner({ deps: f.deps });
  runner.startCapacityTicker();
  const flush = async () => { await Promise.resolve(); await Promise.resolve(); };
  await flush();
  assert.deepEqual(reads, { claude: [clock], codex: [clock] }, 'startup polls both providers without chores');
  assert.equal(interval, 15 * 60 * 1000);
  clock += 14 * 60 * 1000;
  timer(); await flush();
  assert.deepEqual(reads.codex, [ROUTING_NOW.getTime()], 'no attempt before fifteen minutes');
  clock += 60 * 1000;
  timer(); await flush();
  assert.equal(reads.codex.length, 2, 'the attempt is due exactly at fifteen minutes');
  timer(); await flush();
  assert.equal(reads.codex.length, 2, 'an in-flight provider read is single-flight');
  releaseCodex(); await flush();
  timer(); await flush();
  assert.equal(reads.codex.length, 2, 'failed attempt is suppressed for fifteen minutes');
  assert.equal(reads.claude.length, 2, 'Claude has its own fifteen-minute attempt window');
  const log = () => f.files['/w/runner/log/runner.log'];
  assert.match(log(), /codex capacity read — its subscription windows are noted$/mu, 'the Codex success line is as before');
  assert.match(log(), /claude capacity read — its subscription windows are noted; not read: five_hour \(absent\)$/mu, 'a read that did not validate a window names it');
  clock += 15 * 60 * 1000;
  f.files['/w/runner/UPDATE'] = '';
  timer(); await flush();
  assert.equal(reads.claude.length, 2, 'a pending UPDATE pauses reads');
  assert.ok(timer, 'an UPDATE alone does not stop the ticker: a failed handover keeps polling');
  delete f.files['/w/runner/UPDATE'];
  timer(); await flush();
  assert.equal(reads.claude.length, 3, 'polling resumes once the UPDATE is gone');
  await flush(); await flush();
  const claudeLines = log().split('\n').filter((line) => line.includes('claude capacity'));
  assert.match(claudeLines.at(-1), /claude capacity read — its subscription windows are noted$/u, 'a read that validated both windows carries no note');
  assert.equal(log().split('\n').filter((line) => line.includes('noted; not read:')).length, 1, 'only the read that did not validate a window carries the note');
  f.files['/w/runner/STOP'] = '';
  timer();
  assert.equal(timer, null, 'STOP stops the independent ticker');
});

/*
 * 2026-11-24: claude refused at 18:58:49 with its five-hour window at 101 %
 * until 21:20 (tests/fixtures/claude/README); its usage read at 19:30 carried
 * no five-hour window and a seven-day one at 76 %, and the refusal held anyway.
 */
const REJECTED_STREAM = readFileSync(new URL('../fixtures/claude/five-hour-rejected-20261124T184900Z.jsonl', import.meta.url), 'utf8');
const REJECTED_UNTIL = '2026-11-24T21:20:00.000Z';

test('a clean claude usage read in the ticker lifts the held quota refusal and the plan refusal, and runner.log says so', async () => {
  const clock = new Date('2026-11-24T19:30:00.000Z');
  const f = fixture({ session: okSession() });
  f.deps.now = () => new Date(clock);
  const seen = new Date('2026-11-24T18:59:02.000Z');
  f.deps.capacity.write(applyRefusal(observeClaudeStream(null, REJECTED_STREAM, seen), 'claude', REJECTED_UNTIL, null, seen, 'quota'));
  let billing = { plan: { refused_until: REJECTED_UNTIL }, credits: {} };
  f.deps.billing = { readMode: () => 'plan', readState: () => billing, patchState: (patch) => { billing = { ...billing, plan: { ...billing.plan, ...patch.plan } }; }, readApi: () => ({ claude: false, codex: false }) };
  const body = JSON.stringify({ seven_day: { utilization: 76, resets_at: '2026-11-27T13:00:00Z' } });
  const collect = () => collectClaudeCapacity({
    credentials: () => 'fixture-login',
    fetch: async () => ({ status: 200, ok: true, headers: {}, body: new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode(body)); controller.close(); } }) }),
  });
  f.deps.refreshClaude = makeClaudeUsageReader({ env: {}, now: f.deps.now, collect, lock: (_root, fn) => fn(), capacity: f.deps.capacity, billing: f.deps.billing });
  f.deps.refreshCodex = async () => ({ ok: false, why: 'not in this case' });
  f.deps.every = () => () => {};
  const route = () => billingRoute({ provider: 'claude', capacity: f.deps.capacity.read(), state: billing, api: { claude: false }, now: clock });
  assert.equal(route().why, `plan refused until ${REJECTED_UNTIL}; API off`, 'held before the read');
  createRunner({ deps: f.deps }).startCapacityTicker();
  for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve));
  const claude = f.deps.capacity.read().providers.claude;
  assert.equal(route().billing, 'plan');
  assert.deepEqual([claude.refusal_until, billing.plan.refused_until], [null, null], 'both refusals are lifted');
  assert.equal(claude.windows.five_hour, null, 'the absent five-hour window replaces the held 101 %');
  assert.match(f.files['/w/runner/log/runner.log'], /claude capacity read — its subscription windows are noted; not read: five_hour \(absent\)$/mu);
  assert.match(f.files['/w/runner/log/runner.log'], new RegExp(`claude usable again — its usage read shows no spent window \\(the quota refusal until ${REJECTED_UNTIL.replace(/\./gu, '\\.')} is lifted\\)$`, 'mu'));
});

test('the usage ticker proceeds while a chore waits on its helper turn', async () => {
  let clock = ROUTING_NOW.getTime();
  let releaseTurn;
  const f = fixture({ inbox: ['suggestion-a.md'] });
  f.deps.catalogSuggestion = () => new Promise((resolve) => { releaseTurn = resolve; });
  f.deps.now = () => new Date(clock);
  let timer;
  f.deps.every = (ms, fn) => { if (ms === 15 * 60 * 1000) timer = fn; return () => { timer = null; }; };
  const attempts = { claude: 0, codex: 0 };
  f.deps.refreshClaude = async () => { attempts.claude += 1; return { ok: true }; };
  f.deps.refreshCodex = async () => { attempts.codex += 1; return { ok: true }; };
  const runner = createRunner({ deps: f.deps });
  const stop = runner.startCapacityTicker();
  const flush = async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); };
  await flush();
  const chores = runner.runIntakeDrain();
  await flush();
  assert.equal(typeof releaseTurn, 'function', 'the suggestion catalogue is still in flight');
  clock += 15 * 60 * 1000;
  timer();
  await flush();
  assert.deepEqual(attempts, { claude: 2, codex: 2 }, 'both collectors make their due attempt while chores remain blocked');
  releaseTurn({ ok: true, summary: 'done' });
  await chores;
  stop();
  assert.equal(timer, null, 'the independent ticker is stopped after its drain test ends');
});

test('STOP file: the loop exits after the session it is in, and the next start removes the STOP it left', async () => {
  const f = goalFixture({ a: {}, b: {} });
  f.answer = (call) => { f.files['/w/runner/STOP'] = ''; return okSession()(call); };
  f.deps.laneCount = () => ({ lanes: 1 });
  assert.equal(await runLoop({ deps: f.deps }), 0);
  assert.equal(f.calls.sessions.length, 1);
  assert.match(f.files['/w/runner/log/runner.log'], /lane 1: STOP — goal:prog\/a has ended, this lane takes nothing more; nothing else is in flight/u);
  assert.match(f.files['/w/runner/log/runner.log'], /runner exit on STOP — pid 4242 has ended; mc run start starts the next/u);
  // A foreground `mc run` is the same switch as `mc run start`: the STOP a
  // stopped runner left is removed and said, not a refusal.
  f.answer = okSession();
  assert.equal(await runLoop({ once: true, deps: f.deps }), 0);
  assert.equal('/w/runner/STOP' in f.files, false);
  assert.match(f.files['/w/runner/log/runner.log'], /removed the STOP the last stop left/u);
});

// A successor that finds STOP was stopped during its own handover, and obeys.
test('STOP file: a successor started into a STOP does not start', async () => {
  const f = goalFixture({ a: {} }, { livePids: [7777] });
  f.files['/w/runner/runner.json'] = `${JSON.stringify({ pid: 7777, started: '2026-08-29T06:33:25Z' })}\n`;
  f.files['/w/runner/STOP'] = '';
  f.deps.env = { ...f.deps.env, MC_RUN_SUCCESSOR_OF: '7777' };
  assert.equal(await runLoop({ once: true, deps: f.deps }), 2);
  assert.equal(f.calls.sessions.length, 0);
  assert.match(f.files['/w/runner/log/runner.log'], /a stop came during the handover/u);
});

/**
 * `runner.json` as a claim that is checked. Measured 2026-09-02: two runners
 * were alive in one work root and each handed `runner-open-prs` step 3 to a
 * session in the same worktree, 100 seconds apart — because `markRunner()`
 * writes the file without ever reading it, so the second runner overwrote the
 * first and nothing anywhere said two were running.
 */
test('runLoop: a second runner refuses to start while the first is alive, and names the pid', async () => {
  const f = goalFixture({ a: {} }, { livePids: [7777] });
  f.files['/w/runner/runner.json'] = `${JSON.stringify({ pid: 7777, started: '2026-08-29T06:33:25Z' }, null, 2)}\n`;
  assert.equal(await runLoop({ once: true, deps: f.deps }), 2);
  assert.equal(f.calls.sessions.length, 0, 'a refused runner started a session anyway');
  const log = f.files['/w/runner/log/runner.log'];
  assert.match(log, /a runner is already running — pid 7777, started 2026-08-29T06:33:25Z/u);
  assert.match(log, /mc run stop ends it · mc run --update restarts it on the newest code/u);
  assert.equal(/runner start \(mc run/u.test(log), false, 'it announced a start it did not make');
  // The holder's own file is left exactly as it was: the refusal must not be
  // the thing that makes the first runner invisible.
  assert.deepEqual(JSON.parse(f.files['/w/runner/runner.json']), { pid: 7777, started: '2026-08-29T06:33:25Z' });
});

/**
 * A runner executes the code it was spawned with, not what the checkout holds
 * now, so the page can only say *an update is available* if the runner said
 * what it is. `rev-parse --short HEAD` in mc's own checkout, once, at the start.
 */
test('createRunner: runner.json names the commit the runner started on, when mc runs from a checkout', () => {
  const f = fixture({ session: okSession() });
  const checkout = mcCheckout({ exists: () => true });
  const git = f.deps.git;
  f.deps.git = (cwd, args) => (cwd === checkout && args.join(' ') === 'rev-parse --short HEAD'
    ? { ok: true, stdout: 'abc1234\n' } : git(cwd, args));
  createRunner({ deps: f.deps }).markRunner();
  assert.equal(JSON.parse(f.files['/w/runner/runner.json']).commit, undefined, 'no checkout, no commit — and no git asked');

  f.files[`${checkout}/.git`] = '';
  createRunner({ deps: f.deps }).markRunner();
  assert.equal(JSON.parse(f.files['/w/runner/runner.json']).commit, 'abc1234');
});

test('runLoop: --once is refused by the same check — one worktree, one session', async () => {
  const f = goalFixture({ a: {} }, { livePids: [7777] });
  f.files['/w/runner/runner.json'] = `${JSON.stringify({ pid: 7777 }, null, 2)}\n`;
  assert.equal(await runLoop({ once: true, deps: f.deps }), 2);
  assert.equal(f.calls.sessions.length, 0);
  assert.match(f.files['/w/runner/log/runner.log'], /a runner is already running — pid 7777\n/u);
});

test('Linux direct --once refuses unreadable existing owner state', async () => {
  const f = goalFixture({ a: {} }, { livePids: [7777] });
  f.deps.platform = 'linux';
  f.deps.lifecycleLock = (_root, transition) => transition();
  f.files['/w/runner/runner.json'] = `${JSON.stringify({ pid: 7777, generation: 'G', bootId: 'boot', starttime: '77' })}\n`;
  f.deps.read = (path) => path === '/w/runner/runner.json' ? null : f.files[path] ?? null;

  assert.equal(await runLoop({ once: true, deps: f.deps }), 2);
  assert.deepEqual(f.calls.sessions, [], 'direct one-shot execution started without checking existing ownership');
  assert.ok('/w/runner/runner.json' in f.files, 'unreadable owner state was erased');
  assert.match(f.files['/w/runner/log/runner.log'], /runner\.json is unreadable — refusing Linux runner admission/u);
});

test('runLoop: a runner.json naming a pid that is gone is cleared, not a wall', async () => {
  const f = goalFixture({ a: {} });
  f.files['/w/runner/runner.json'] = `${JSON.stringify({ pid: 7777, started: '2026-08-29T06:33:25Z' }, null, 2)}\n`;
  f.files['/w/runner/current-memoro.json'] = '{}';
  assert.equal(await runLoop({ once: true, deps: f.deps }), 0);
  assert.equal(f.calls.sessions.length, 1, "a killed runner's leftovers stopped the next one from running");
  assert.match(f.files['/w/runner/log/runner.log'], /cleared runner\.json — the pid it named \(7777\) is gone/u);
  assert.equal('/w/runner/current-memoro.json' in f.files, false, 'the killed runner\'s in-flight file outlived it');
});

test('a lane file naming a dead pid is moved to runner/log and said once', () => {
  const f = fixture({ session: okSession(), livePids: [7000] });
  f.files['/w/runner/current-memoro-2.json'] = JSON.stringify({ name: 'msr-core-residue', step: 4, pid: 41100, lane: 2 });
  f.files['/w/runner/current-memoro-1.json'] = JSON.stringify({ name: 'a', step: 1, pid: 7000, lane: 1 });
  const runner = createRunner({ deps: f.deps });
  const held = runner.stepsHeld();
  assert.equal(held.length, 1);
  assert.equal(held[0].pid, 7000);
  assert.equal(held[0].other, true);
  assert.equal('/w/runner/current-memoro-2.json' in f.files, false);
  assert.equal(f.files['/w/runner/log/dead-current-memoro-2-41100.json'], JSON.stringify({ name: 'msr-core-residue', step: 4, pid: 41100, lane: 2 }));
  assert.deepEqual(f.calls.moved, [['/w/runner/current-memoro-2.json', '/w/runner/log/dead-current-memoro-2-41100.json']]);
  assert.match(f.files['/w/runner/log/runner.log'], /lane file current-memoro-2\.json names pid 41100, which is gone — msr-core-residue; moved to log\/dead-current-memoro-2-41100\.json/u);
  runner.stepsHeld();
  assert.equal(f.files['/w/runner/log/runner.log'].match(/lane file current-memoro-2\.json/gu).length, 1);
});

test('a lane file with no pid is not swept', () => {
  const f = fixture({ session: okSession() });
  f.files['/w/runner/current-memoro.json'] = '{}';
  const held = createRunner({ deps: f.deps }).stepsHeld();
  assert.equal(held.length, 1);
  assert.equal(held[0].pid, null);
  assert.equal(held[0].other, false);
  assert.equal('/w/runner/current-memoro.json' in f.files, true);
  assert.deepEqual(f.calls.moved, []);
});

/**
 * Landing a pull request is enough (Martin, 2026-10-18): the chore pass reads
 * origin/main of mc's own checkout — fetched by `askGithub()` a moment before —
 * and a runner behind it writes UPDATE itself, on a checkout that is clean and
 * fast-forwards. Once per origin/main sha.
 */
function newCodeFixture({ status = '', ff = true } = {}) {
  const f = fixture({});
  const checkout = mcCheckout({ exists: () => true });
  f.files[`${checkout}/.git`] = '';
  const git = f.deps.git;
  f.deps.git = (cwd, args) => {
    if (cwd !== checkout) return git(cwd, args);
    const said = args.join(' ');
    if (said === 'rev-parse --short HEAD') return { ok: true, stdout: 'aaa1111\n' };
    if (said === 'rev-parse --short origin/main') return { ok: true, stdout: 'bbb2222\n' };
    if (said === 'status --porcelain') return { ok: true, stdout: status };
    if (said === 'merge-base --is-ancestor HEAD origin/main') return { ok: ff, stdout: '' };
    return git(cwd, args);
  };
  const runner = createRunner({ deps: f.deps });
  runner.markRunner();
  return { f, runner };
}

test('a runner whose origin/main moved writes UPDATE itself, once', async () => {
  const { f, runner } = newCodeFixture();
  await runner.chores();
  assert.ok('/w/runner/UPDATE' in f.files, 'no UPDATE written for new code on origin/main');
  const said = /update: origin\/main is bbb2222 and this runner is on aaa1111 — UPDATE written by the runner/gu;
  assert.equal(f.files['/w/runner/log/runner.log'].match(said)?.length, 1);
  // The handover removes it; the same origin/main is not news a second time.
  delete f.files['/w/runner/UPDATE'];
  await runner.chores();
  assert.equal('/w/runner/UPDATE' in f.files, false, 'UPDATE written again for the same origin/main');
  assert.equal(f.files['/w/runner/log/runner.log'].match(said)?.length, 1);
});

test('a dirty checkout is said once and not handed over', async () => {
  const { f, runner } = newCodeFixture({ status: ' M x.js\n' });
  await runner.chores();
  await runner.chores();
  assert.equal('/w/runner/UPDATE' in f.files, false, 'a dirty checkout was handed over');
  assert.equal(f.files['/w/runner/log/runner.log'].match(/has uncommitted changes — not handing over/gu)?.length, 1);
});

test('a checkout that has diverged from origin/main is not handed over', async () => {
  const { f, runner } = newCodeFixture({ ff: false });
  await runner.chores();
  assert.equal('/w/runner/UPDATE' in f.files, false);
  assert.match(f.files['/w/runner/log/runner.log'], /has diverged from origin\/main — not handing over/u);
});

/**
 * `mc run start` on a stopping runner, from that runner's side: runner.json
 * comes to name another live pid while a step is in flight. The runner takes
 * nothing new, says who took over, finishes its step, and leaves the
 * successor's runner.json where it is (run-control.js `takeOver`).
 */
test('taken over: a runner whose runner.json names another pid finishes its session and leaves the file alone', async () => {
  const f = goalFixture({ a: {}, b: {} }, { livePids: [9001] });
  f.answer = async (call) => {
    f.files['/w/runner/runner.json'] = `${JSON.stringify({ pid: 9001, started: '2026-08-29T10:00:00Z', predecessor: { pid: 4242 } })}\n`;
    for (let i = 0; i < 20; i += 1) await new Promise((resolve) => { setImmediate(resolve); });
    return okSession()(call);
  };
  f.deps.sleep = () => new Promise((resolve) => { setImmediate(resolve); });
  f.deps.handOver = async () => { throw new Error('a runner taken over spawned a successor of its own'); };
  f.deps.laneCount = () => ({ lanes: 1 });
  assert.equal(await runLoop({ deps: f.deps }), 0);
  assert.equal(f.calls.sessions.length, 1, 'the runner taken over started another session');
  const log = f.files['/w/runner/log/runner.log'];
  assert.match(log, /taken over by pid 9001 — finishing 1 session\(s\) in flight, taking nothing new[\s\S]*goal:prog\/a: build done[\s\S]*every session pid 4242 held has ended — exiting/u);
  assert.equal(f.calls.removed.includes('/w/runner/runner.json'), false, "the old runner removed the new one's runner.json");
  assert.match(f.files['/w/runner/runner.json'], /"pid":9001/u);
});

// The start that spawned a runner writes runner.json with its pid before the
// runner has loaded; the runner finds itself there and starts, beside the
// predecessor that file names.
test('runLoop: runner.json already naming this pid is the start that spawned it, not a second runner', async () => {
  const f = goalFixture({ a: {} }, { livePids: [7777] });
  f.files['/w/runner/runner.json'] = `${JSON.stringify({ pid: 4242, started: '2026-08-29T10:00:00Z', args: ['--once'], predecessor: { pid: 7777, started: 'T0' } })}\n`;
  f.deps.env = { ...f.deps.env, MC_RUN_SUCCESSOR_OF: '7777' };
  assert.equal(await runLoop({ once: true, deps: f.deps }), 0);
  assert.equal(f.calls.sessions.length, 1);
  assert.match(f.files['/w/runner/log/runner.log'], /taking over from pid 7777/u);
});

// An idle lane's ten minutes are slices: a STOP is read within one.
test('runLoop: an idle lane reads STOP within a slice, not after its whole sleep', async () => {
  const f = fixture({ session: okSession() });
  const slept = [];
  f.deps.sleep = async (ms) => {
    slept.push(ms);
    if (slept.length === 3) f.files['/w/runner/STOP'] = '';
    await new Promise((resolve) => { setImmediate(resolve); });
  };
  assert.equal(await runLoop({ deps: f.deps }), 0);
  assert.ok(slept.every((ms) => ms <= 30_000), `a sleep longer than a slice: ${slept.join(', ')}`);
  assert.ok(slept.length < 20, `the runner slept on after STOP: ${slept.length} slices`);
});

/**
 * `mc run --update` from the runner's side, after ruling 28: the successor is
 * started at once, while the session is still in flight, and this runner only
 * finishes the session it is in — it is never cut short for the update.
 */
test('UPDATE file: the handover happens while the session is in flight, and the old runner exits after it', async () => {
  const f = goalFixture({ a: {} }, { livePids: [9001] });
  const stoppedIntervals = [];
  f.deps.every = (ms) => () => stoppedIntervals.push(ms);
  f.deps.refreshClaude = async () => ({ ok: false, why: 'fixture' });
  f.deps.refreshCodex = async () => ({ ok: false, why: 'fixture' });
  const events = [];
  f.answer = async (call) => {
    f.files['/w/runner/UPDATE'] = '';
    // Hold the session open until the handover has happened beside it.
    for (let i = 0; i < 50 && events.length === 0; i += 1) await new Promise((resolve) => { setImmediate(resolve); });
    events.push('session ends');
    return okSession()(call);
  };
  f.deps.sleep = () => new Promise((resolve) => { setImmediate(resolve); });
  const handovers = [];
  f.deps.handOver = async ({ paths, say, predecessor, finishing }) => {
    handovers.push({ update: paths.update, predecessor, finishing });
    events.push('handed over');
    // The successor writes its own files the moment it starts.
    f.files['/w/runner/runner.json'] = `${JSON.stringify({ pid: 9001, started: '2026-08-29T10:00:00Z', predecessor: { pid: 4242 } })}\n`;
    f.files['/w/runner/current-memoro-cli.json'] = `${JSON.stringify({ name: 'z', pid: 9001, lane: 0 })}\n`;
    say(`update: handed over to pid 9001 — finishing ${finishing} session(s) in flight, taking nothing new`);
    return { ok: true, pid: 9001 };
  };
  assert.equal(await runLoop({ deps: f.deps, awake: false }), 0);
  assert.ok(stoppedIntervals.includes(15 * 60 * 1000), 'the predecessor stops polling when its successor takes over');
  assert.equal(f.calls.sessions.length, 1);
  assert.deepEqual(handovers, [{ update: '/w/runner/UPDATE', predecessor: 4242, finishing: 1 }], 'one handover for the runner, not one per loop');
  assert.deepEqual(events, ['handed over', 'session ends'], 'the handover waited for the session to end');
  const log = f.files['/w/runner/log/runner.log'];
  assert.match(log, /handed over to pid 9001 — finishing 1 session\(s\) in flight, taking nothing new[\s\S]*goal:prog\/a: build done[\s\S]*every session pid 4242 held has ended — exiting/u);
  // The successor's files are its own: this runner leaves without touching them.
  assert.equal(f.calls.removed.includes('/w/runner/runner.json'), false, 'the old runner removed runner.json on its way out');
  assert.equal(f.calls.removed.includes('/w/runner/current-memoro-cli.json'), false, "the old runner removed the successor's lane file");
  assert.match(f.files['/w/runner/runner.json'], /"pid":9001/u);
});

test('UPDATE file: the successor starts beside its live predecessor, and runner.json names both', async () => {
  // The handover starts a second `mc run` while the first is still alive, on
  // purpose. The successor's start accepts that one live holder because the
  // environment it was spawned with names it. This drives the real `handOver`
  // and starts a real successor loop from `respawn`.
  const f = goalFixture({ a: {} }, { livePids: [4242, 9001] });
  const inner = f.deps.session;
  // The predecessor's session asks for the update and stays in flight until
  // its successor has had its pick.
  let finish = null;
  const finished = new Promise((resolve) => { finish = resolve; });
  f.answer = async (call) => { f.files['/w/runner/UPDATE'] = ''; await finished; return okSession()(call); };
  f.deps.sleep = () => new Promise((resolve) => { setImmediate(resolve); });
  let successor = null;
  let spawnedWith = null;
  let successorFile = null;
  f.deps.respawn = (opts) => {
    spawnedWith = opts;
    const writeJson = (p, v) => { if (p === '/w/runner/runner.json' && successorFile === null) successorFile = v; f.deps.writeJson(p, v); };
    successor = runLoop({ once: true, deps: { ...f.deps, pid: 9001, session: inner, writeJson, env: { ...f.deps.env, ...opts.env } } });
    successor.finally(() => finish());
    return 9001;
  };
  assert.equal(await runLoop({ deps: f.deps }), 0);
  assert.deepEqual(spawnedWith, { env: { MC_RUN_SUCCESSOR_OF: '4242' } });
  assert.equal(await successor, 0, 'the successor refused to start');
  const log = f.files['/w/runner/log/runner.log'];
  assert.equal(/a runner is already running/u.test(log), false, 'the handover tripped the holder refusal');
  assert.match(log, /update: taking over from pid 4242/u);
  assert.equal(successorFile.pid, 9001);
  assert.equal(successorFile.predecessor.pid, 4242, 'runner.json did not name the runner still finishing');
  // The predecessor's session in flight is claimed: the successor did not start it again.
  assert.equal(f.calls.sessions.length, 1, 'the successor started the goal its predecessor holds');
});

test('a STOP after reserved child publication stays sticky and prevents admission', async () => {
  const f = fixture({ livePids: [4242] });
  const owner = { pid: 4242, generation: 'reserved-g1', bootId: 'boot', starttime: '42', started: '2026-08-29T10:00:00Z' };
  f.files['/w/runner/runner.json'] = `${JSON.stringify(owner)}\n`;
  f.files['/w/runner/STOP'] = 'stopped\n';
  const code = await runLoop({ deps: {
    ...f.deps,
    platform: 'linux',
    identity: () => ({ bootId: 'boot', starttime: '42' }),
    lifecycleLock: (_root, transition) => transition(),
    env: { ...f.deps.env, MC_RUN_RESERVED_GENERATION: owner.generation },
  } });
  assert.equal(code, 2);
  assert.equal(f.files['/w/runner/STOP'], 'stopped\n', 'the reserved child cleared a later STOP');
  assert.equal(f.files['/w/runner/runner.json'], undefined, 'the rejected reservation remains published');
  assert.deepEqual(f.calls.sessions, [], 'a stopped reserved child admitted work');
});

test('a losing reserved child cannot remove a newer explicit owner at admission', async () => {
  const f = fixture();
  const reservation = { pid: 4242, generation: 'reserved-g1', bootId: 'boot', starttime: '42' };
  f.files['/w/runner/runner.json'] = `${JSON.stringify(reservation)}\n`;
  f.files['/w/runner/STOP'] = 'stopped\n';
  let gates = 0;
  const code = await runLoop({ deps: {
    ...f.deps,
    platform: 'linux',
    identity: () => ({ bootId: 'boot', starttime: '42' }),
    lifecycleLock: async (_root, transition) => {
      gates += 1;
      if (gates === 1) {
        f.files['/w/runner/runner.json'] = `${JSON.stringify({ pid: 5252, generation: 'explicit-g2', bootId: 'boot', starttime: '52' })}\n`;
      }
      return transition();
    },
    env: { ...f.deps.env, MC_RUN_RESERVED_GENERATION: reservation.generation },
  } });

  assert.equal(code, 2);
  assert.equal(gates, 1, 'the losing child did not validate under the lifecycle gate');
  assert.deepEqual(JSON.parse(f.files['/w/runner/runner.json']), { pid: 5252, generation: 'explicit-g2', bootId: 'boot', starttime: '52' });
  assert.equal(f.files['/w/runner/STOP'], 'stopped\n', 'the rejected child removed STOP');
  assert.deepEqual(f.calls.sessions, [], 'the rejected child admitted work');
});

test('Linux owner pruning removes only verified dead drainers under the matching generation', async () => {
  const f = fixture();
  f.deps.platform = 'linux';
  f.deps.lifecycleLock = (_root, transition) => transition();
  f.deps.alive = (pid) => Number(pid) === 200 || Number(pid) === 4242;
  f.deps.identity = (pid) => Number(pid) === 4242 ? { bootId: 'boot-c', starttime: '4242' } : null;
  const runner = createRunner({ deps: f.deps });
  const a = { pid: 100, generation: 'A', bootId: 'boot-a', starttime: '100' };
  const b = { pid: 200, generation: 'B' }; // legacy live identity: retain, never guess it dead
  runner.markRunner({ generation: 'C', predecessor: a, drainers: [a, b] });
  await runner.dropPredecessor();
  const current = JSON.parse(f.files['/w/runner/runner.json']);
  assert.deepEqual(current.drainers, [b], 'verified-dead A is pruned while unverifiable live B is preserved');
  assert.equal(current.predecessor, undefined, 'the dead immediate predecessor is not retained');
});

test('Linux C successor retains an A drainer through B and does not claim A’s in-flight work again', async () => {
  const f = goalFixture({ a: {} }, { livePids: [100, 200, 300] });
  f.deps.platform = 'linux';
  f.deps.pid = 300;
  f.deps.identity = (pid) => ({ bootId: 'boot', starttime: String(pid) });
  f.deps.lifecycleLock = (_root, transition) => transition();
  f.deps.env = { ...f.deps.env, MC_RUN_RESERVED_GENERATION: 'C', MC_RUN_SUCCESSOR_OF: '200' };
  const owner = {
    pid: 300, generation: 'C', bootId: 'boot', starttime: '300', takeover: true,
    predecessor: { pid: 200, generation: 'B', bootId: 'boot', starttime: '200' },
    drainers: [{ pid: 100, generation: 'A', bootId: 'boot', starttime: '100' }, { pid: 200, generation: 'B', bootId: 'boot', starttime: '200' }],
  };
  f.files['/w/runner/runner.json'] = `${JSON.stringify(owner)}\n`;
  f.files['/w/runner/current-memoro.json'] = `${JSON.stringify({ name: 'goal:prog/a', pid: 100, lane: 0, generation: 'A', bootId: 'boot', starttime: '100' })}\n`;

  assert.equal(await runLoop({ once: true, deps: f.deps }), 0);

  assert.deepEqual(f.calls.sessions, [], 'C started a goal already in flight under A');
  assert.ok('/w/runner/current-memoro.json' in f.files, 'A’s live session record was removed by C');
  assert.match(f.files['/w/runner/log/runner.log'], /once: nothing to run/u, 'C did not observe the inherited A session');
  assert.deepEqual(JSON.parse(f.files['/w/runner/runner.json']).drainers.map((owner) => owner.generation), ['A', 'B'], 'idle C exit forgot its live draining owners');
});

function linuxLifecycleFixture() {
  const f = fixture({ livePids: [100, 200, 4242, 9001] });
  f.deps.platform = 'linux';
  f.deps.identity = (pid) => ({ bootId: 'boot', starttime: String(pid) });
  f.deps.lifecycleLock = async (_root, transition) => transition();
  return f;
}
const linuxOwner = (pid, generation) => ({ pid, generation, started: null, bootId: 'boot', starttime: String(pid) });

test('Linux runLoop admits once with source checkout HEAD, and tolerates failed or absent HEAD lookup', async () => {
  const checkout = mcCheckout({ exists: () => true });
  const admitted = async ({ gitResult, hasCheckout }) => {
    const f = goalFixture({ a: {} }, { livePids: [4242] });
    f.deps.platform = 'linux';
    f.deps.identity = pid => ({ bootId: 'boot', starttime: String(pid) });
    f.deps.lifecycleLock = async (_root, transition) => transition();
    if (hasCheckout) f.files[`${checkout}/.git`] = '';
    const git = f.deps.git;
    let headLookups = 0;
    f.deps.git = (cwd, args) => cwd === checkout && args.join(' ') === 'rev-parse --short HEAD'
      ? (headLookups += 1, gitResult) : git(cwd, args);
    const owners = [];
    const writeJson = f.deps.writeJson;
    f.deps.writeJson = (path, value) => {
      writeJson(path, value);
      if (path === '/w/runner/runner.json') owners.push(value);
    };
    assert.equal(await runLoop({ once: true, deps: f.deps }), 0);
    assert.equal(f.calls.sessions.length, 1, 'one goal session was admitted');
    assert.equal(owners.length, 1, 'one owner record was published');
    assert.equal(owners[0].pid, 4242);
    assert.equal(owners[0].bootId, 'boot');
    assert.equal(owners[0].starttime, '4242');
    assert.equal(owners[0].commit ?? null, hasCheckout && gitResult?.ok ? String(gitResult.stdout ?? '').trimEnd() || null : null);
    return { f, owners, headLookups };
  };

  const known = await admitted({ gitResult: { ok: true, stdout: '2051d17\n' }, hasCheckout: true });
  assert.equal(known.owners[0].commit, '2051d17');
  assert.equal(known.headLookups, 1, 'the source checkout HEAD was inspected once');
  await admitted({ gitResult: { ok: false, stdout: 'ignored' }, hasCheckout: true });
  const absent = await admitted({ gitResult: { ok: true, stdout: 'must not be read' }, hasCheckout: false });
  assert.equal(absent.headLookups, 0, 'no checkout means no Git inspection');
});

test('Linux real runLoop UPDATE publishes and admits its successor while held work completes', async () => {
  const f = goalFixture({ a: {} }, { livePids: [4242, 9001] });
  let tail = Promise.resolve();
  const gate = (_root, transition) => { const result = tail.then(transition); tail = result.catch(() => {}); return result; };
  Object.assign(f.deps, { platform: 'linux', identity: pid => ({ bootId: 'boot', starttime: String(pid) }), lifecycleLock: gate });
  let finish;
  const finished = new Promise(resolve => { finish = resolve; });
  let started;
  const sessionStarted = new Promise(resolve => { started = resolve; });
  f.answer = async call => { started(); f.files['/w/runner/UPDATE'] = ''; await finished; return okSession()(call); };
  f.deps.sleep = () => new Promise(resolve => setImmediate(resolve));
  let successor, published;
  const write = f.deps.write;
  f.deps.write = (path, value) => { write(path, value); if (path === '/w/runner/runner.json' && JSON.parse(value).pid === 9001) published = JSON.parse(value); };
  f.deps.respawn = ({ env }) => {
    successor = runLoop({ once: true, awake: false, deps: { ...f.deps, pid: 9001, env: { ...f.deps.env, ...env } } });
    successor.finally(finish);
    return 9001;
  };
  const running = runLoop({ deps: f.deps, awake: false });
  await sessionStarted;
  for (let i = 0; i < 100 && !successor; i += 1) await new Promise(resolve => setImmediate(resolve));
  if (!successor) { f.files['/w/runner/STOP'] = ''; finish(); await running; }
  assert.ok(successor, 'real Linux update never spawned a successor');
  assert.equal(await running, 0);
  assert.equal(await successor, 0, 'real Linux handover never admitted its successor');
  assert.equal(published.pid, 9001);
  assert.equal(published.predecessor.pid, 4242);
  assert.deepEqual(published.drainers.map(p => p.pid), [4242]);
  assert.equal(f.calls.sessions.length, 1, 'successor duplicated held work');
});

test('Linux direct --once holds ownership against competing manual and automatic claims', async () => {
  const f = goalFixture({ a: {} }, { livePids: [4242] });
  let tail = Promise.resolve();
  const gate = (_root, transition) => { const result = tail.then(transition); tail = result.catch(() => {}); return result; };
  Object.assign(f.deps, { platform: 'linux', identity: pid => ({ bootId: 'boot', starttime: String(pid) }), lifecycleLock: gate });
  let entered, finish;
  const sessionStarted = new Promise(resolve => { entered = resolve; });
  const sessionEnd = new Promise(resolve => { finish = resolve; });
  f.answer = async call => { entered(); await sessionEnd; return okSession()(call); };
  const direct = runLoop({ once: true, deps: f.deps });
  await sessionStarted;
  const current = f.files['/w/runner/runner.json'];
  assert.equal(await runLoop({ once: true, deps: { ...f.deps, pid: 9001 } }), 2, 'a competing direct --once bypassed ownership');
  let spawned = false;
  const control = { ...f.deps, env: { ...f.deps.env, MC_RUN_SYSTEMD_CONTEXT: 'scope' }, spawn: () => { spawned = true; return 9001; } };
  const [manual, boot] = await Promise.all([startRunner({ root: '/w', deps: control }), startRunner({ root: '/w', argv: ['--if-was-running'], deps: control })]);
  assert.equal(manual.ok, false);
  assert.equal(boot.pid, undefined);
  assert.equal(spawned, false);
  assert.equal(f.files['/w/runner/runner.json'], current);
  finish();
  assert.equal(await direct, 0);
  assert.equal(f.calls.sessions.length, 1);
});

test('Linux STOP after explicit direct claim remains sticky before its first work admission', async () => {
  const f = goalFixture({ a: {} }, { livePids: [4242] });
  Object.assign(f.deps, { platform: 'linux', identity: pid => ({ bootId: 'boot', starttime: String(pid) }) });
  let first = true;
  f.deps.lifecycleLock = async (_root, transition) => {
    const result = transition();
    if (first) { first = false; f.files['/w/runner/STOP'] = 'after claim'; }
    return result;
  };
  assert.equal(await runLoop({ once: true, deps: f.deps }), 0);
  assert.equal(f.files['/w/runner/STOP'], 'after claim');
  assert.deepEqual(f.calls.sessions, [], 'explicit claim erased or ignored a later STOP');
});

test('Linux exit cleanup is gated, keeps lane-less live drainers and leaves later owners untouched', async () => {
  const f = linuxLifecycleFixture();
  const runner = createRunner({ deps: f.deps });
  const a = linuxOwner(100, 'A');
  runner.markRunner({ generation: 'C', drainers: [a] });
  let release;
  f.deps.lifecycleLock = (_root, transition) => new Promise((resolve) => { release = () => resolve(transition()); });
  const exiting = runner.clearRunner();
  assert.equal(typeof release, 'function', 'exit cleanup bypassed the lifecycle gate');
  assert.deepEqual(JSON.parse(f.files['/w/runner/runner.json']).drainers, [a]);
  release(); await exiting;
  assert.deepEqual(JSON.parse(f.files['/w/runner/runner.json']).drainers, [a], 'a lane-less live drainer disappeared when C exited');
  const lateExit = runner.clearRunner();
  const next = linuxOwner(9001, 'D');
  f.files['/w/runner/runner.json'] = JSON.stringify(next);
  f.files['/w/runner/current-memoro.json'] = JSON.stringify({ ...next, lane: 0 });
  release(); await lateExit;
  assert.deepEqual(JSON.parse(f.files['/w/runner/runner.json']), next, 'late C cleanup deleted D');
  assert.deepEqual(JSON.parse(f.files['/w/runner/current-memoro.json']), { ...next, lane: 0 });
});

test('Linux generation loss permanently revokes admission even if the unseen successor is dead', () => {
  const f = linuxLifecycleFixture();
  const runner = createRunner({ deps: f.deps });
  runner.markRunner({ generation: 'A' });
  const original = f.files['/w/runner/runner.json'];
  f.files['/w/runner/runner.json'] = JSON.stringify(linuxOwner(7777, 'C'));
  assert.equal(runner.updateRequested(), true, 'A became entitled again because unseen C had died');
  f.files['/w/runner/runner.json'] = original;
  assert.equal(runner.updateRequested(), true, 'restoring an old record restored lost authority');
});

test('Linux missing or corrupt state never restores an admitted owner’s authority', () => {
  for (const value of [undefined, '{broken']) {
    const f = linuxLifecycleFixture();
    const runner = createRunner({ deps: f.deps });
    runner.markRunner({ generation: 'A' });
    if (value === undefined) delete f.files['/w/runner/runner.json'];
    else f.files['/w/runner/runner.json'] = value;
    assert.equal(runner.updateRequested(), true, 'loss of ownership state reopened admission');
  }
});

test('Linux rejected reserved child retains live drainers under STOP without admitting work', async () => {
  const f = linuxLifecycleFixture();
  const a = linuxOwner(100, 'A');
  f.files['/w/runner/runner.json'] = JSON.stringify({ ...linuxOwner(4242, 'C'), drainers: [a] });
  f.files['/w/runner/STOP'] = 'later stop';
  f.deps.env.MC_RUN_RESERVED_GENERATION = 'C';
  assert.equal(await runLoop({ once: true, deps: f.deps }), 2);
  assert.deepEqual(JSON.parse(f.files['/w/runner/runner.json'] || 'null')?.drainers, [a], 'STOP rejection forgot A');
  assert.equal(f.files['/w/runner/STOP'], 'later stop');
  assert.deepEqual(f.calls.sessions, []);
});

test('Linux direct claim over a dead newest owner inherits drainers and preserves live foreign current files', async () => {
  const f = linuxLifecycleFixture();
  const a = linuxOwner(100, 'A');
  const current = { ...a, name: 'goal:fixture/held', lane: 0 };
  f.files['/w/runner/runner.json'] = JSON.stringify({ ...linuxOwner(7777, 'C'), drainers: [a] });
  f.files['/w/runner/current-memoro.json'] = JSON.stringify(current);
  assert.equal(await runLoop({ once: true, deps: f.deps }), 0);
  assert.deepEqual(JSON.parse(f.files['/w/runner/runner.json']).drainers, [a]);
  assert.deepEqual(JSON.parse(f.files['/w/runner/current-memoro.json'] || 'null'), current, 'claim erased unrelated live lane');
});

test('a successor lane waits while its predecessor holds the lane file, skips that goal, then starts it', async () => {
  const f = goalFixture({ a: {}, b: {} }, { livePids: [4242, 7000] });
  f.deps.laneCount = () => ({ lanes: 2 });
  f.deps.env = { ...f.deps.env, MC_RUN_SUCCESSOR_OF: '7000' };
  f.files['/w/runner/runner.json'] = `${JSON.stringify({ pid: 7000, started: '2026-08-29T09:00:00Z' })}\n`;
  f.files['/w/runner/current-memoro-1.json'] = `${JSON.stringify({ name: 'goal:prog/a', step: null, pid: 7000, lane: 1 })}\n`;
  const started = [];
  let polls = 0;
  f.answer = (call) => {
    if (!call.env.MC_GOAL) return okSession()(call);
    started.push(call.env.MC_GOAL.split('/')[1]);
    return endsGoal(f)(call);
  };
  let sleeps = 0;
  f.deps.sleep = async (ms) => {
    sleeps += 1;
    if (started.length >= 2 || sleeps > 500) f.files['/w/runner/STOP'] = '';
    if (ms !== UPDATE_POLL_MS) return;
    polls += 1;
    // Lane 2 has waited a few polls; the predecessor's session ends.
    if (polls === 3) delete f.files['/w/runner/current-memoro-1.json'];
  };
  assert.equal(await runLoop({ deps: f.deps }), 0);
  const log = f.files['/w/runner/log/runner.log'];
  assert.equal(log.split('\n').filter((line) => line.includes('lane 2: waiting for pid 7000 to finish goal:prog/a')).length, 1, `said once:\n${log}`);
  // Lane 0 took b, not the a its predecessor held; once the file was gone,
  // a was taken.
  assert.equal(started[0], 'b', `the predecessor's project was not claimed: ${started.join(', ')}`);
  assert.ok(started.includes('a'), `lane 1 never started once the file was gone: ${started.join(', ')}`);
});

/**
 * A handover that cannot start its successor used to end the process with
 * runner.json just re-marked — the page said a runner was running while none
 * was. The loop keeps going instead, and the next pick happens.
 */
test('UPDATE file: a handover that does not start keeps this runner going, and the next pick happens', async () => {
  const f = goalFixture({ a: {} });
  f.files['/w/runner/UPDATE'] = '';
  const handovers = [];
  f.deps.handOver = async ({ say }) => { handovers.push('try'); say('update: the new runner did not start'); return { ok: false }; };
  let held = null;
  f.answer = (call) => {
    held = { runner: '/w/runner/runner.json' in f.files, update: '/w/runner/UPDATE' in f.files };
    f.files['/w/runner/STOP'] = '';
    return okSession()(call);
  };
  assert.equal(await runLoop({ deps: f.deps }), 0);
  assert.deepEqual(handovers, ['try'], 'the drain did not reach the handover, or tried it twice');
  assert.equal(f.calls.sessions.length, 1, 'no pick happened after the failed handover');
  assert.deepEqual(held, { runner: true, update: false }, 'the session ran with no runner.json, or under the UPDATE that failed');
  const log = f.files['/w/runner/log/runner.log'];
  assert.match(log, /update: could not hand over — this runner keeps going on [^;]+; mc run --update to try again[\s\S]*goal:prog\/a: build done[\s\S]*runner exit on STOP/u);
  assert.equal(/runner exit — the update did not hand over/u.test(log), false);
});

/**
 * `--once` is one session: one lane over every repository, and out.
 * `--rounds N` is gone with the round (2026-09-08) — the flag is answered
 * by name in `parseRunArgs`, and this is what is left of the pair.
 */
test('runLoop: --once takes the first goal that could start and exits', async () => {
  const g = goalFixture({ a: {}, b: {} });
  assert.equal(await runLoop({ once: true, deps: g.deps }), 0);
  assert.deepEqual(g.calls.sessions.map((call) => call.cwd), [`${GOALS}/a/memoro`]);
  assert.match(g.files['/w/runner/log/runner.log'], /once: next — goal:prog\/a \(build goal\)\n[\s\S]*once: exiting/u);

  // Nothing to run is not a failure and not a silence: the one line says so.
  const empty = fixture({ session: okSession() });
  assert.equal(await runLoop({ once: true, deps: empty.deps }), 0);
  assert.equal(empty.calls.sessions.length, 0);
  assert.match(empty.files['/w/runner/log/runner.log'], /once: nothing to run/u);
});

test('current-<repo>.json exists only while the session is in flight, and runner.json only while the loop runs', async () => {
  const f = goalFixture({ alpha: {} });
  assert.equal(await runLoop({ once: true, deps: f.deps }), 0);

  const during = f.duringSession[0];
  const current = JSON.parse(during['/w/runner/current-memoro.json']);
  const { model, effort, advisor } = current;
  assert.ok(model, 'the model the class was routed to');
  assert.deepEqual(current, {
    name: 'goal:prog/alpha', step: null, kind: 'build', variant: 'goal', programme: 'prog', repo: 'memoro', lane: 0, tool: 'claude', model, effort, advisor, billing: 'plan', check_in_minutes: 60, check_ins: 0,
    started: '2026-08-29T10:00:00Z', pid: 4242, worktree: `${GOALS}/alpha/memoro`, role: goalRole,
  });
  assert.deepEqual(JSON.parse(during['/w/runner/runner.json']), { pid: 4242, started: '2026-08-29T10:00:00Z', args: [], takeover: true });

  // ...and both are gone once the session and the loop are over.
  assert.equal('/w/runner/current-memoro.json' in f.files, false);
  assert.equal('/w/runner/runner.json' in f.files, false);
});

test('a check-in is counted in the current file while the session runs', async () => {
  let seen = null;
  let said = null;
  const f = goalFixture({ alpha: {} });
  f.answer = (call) => {
    call.checkIn(60, 1);
    said = call.checkIn(120, 2);
    seen = JSON.parse(f.files['/w/runner/current-memoro.json']);
    return okSession()(call);
  };
  await createRunner({ deps: f.deps }).pass();
  assert.deepEqual([seen.check_in_minutes, seen.check_ins], [60, 2]);
  assert.match(f.files['/w/runner/log/runner.log'], /goal:prog\/alpha: check-in 1 at 60 min\n.*goal:prog\/alpha: check-in 2 at 120 min/u);
  assert.match(said, /running for 120 minutes \(this is check-in number 2\)[\s\S]*still moving the goal/u, "the goal's own check-in");
});

test('the current file is removed even when the session throws', async () => {
  const f = goalFixture({ alpha: {} });
  f.answer = () => { throw new Error('boom'); };
  const runner = createRunner({ deps: f.deps });
  await assert.rejects(runner.pass(), /boom/u);
  assert.equal(JSON.parse(f.duringSession[0]['/w/runner/current-memoro.json']).name, 'goal:prog/alpha');
  assert.equal('/w/runner/current-memoro.json' in f.files, false);
});

/* ---------------------------------------------------------------- lanes */

/**
 * Two lanes inside the one `mc run` process: a goal of memoro and a goal of
 * memoro-cli never touch — different worktrees, different PRs — so both run
 * at once.
 */
test('two lanes: a memoro goal and a memoro-cli goal are in flight at the same time', async () => {
  const inFlight = new Set();
  const seen = [];
  let release = () => {};
  const both = new Promise((resolve) => { release = resolve; });
  const f = goalFixture({ alpha: {}, beta: { repos: 'memoro-cli' } });
  f.answer = async (call) => {
    inFlight.add(call.cwd);
    seen.push([...inFlight].sort());
    if (inFlight.size === 2) release();
    await both;
    inFlight.delete(call.cwd);
    return okSession()();
  };
  const guard = setTimeout(release, 5000);
  await round(createRunner({ deps: f.deps }));
  clearTimeout(guard);

  assert.deepEqual(seen.at(-1), [`${GOALS}/alpha/memoro`, `${GOALS}/beta/memoro-cli`], 'both sessions were running at once');
  // And each lane said so in its own file, both present at the same moment.
  const during = f.duringSession.at(-1);
  assert.equal(JSON.parse(during['/w/runner/current-memoro.json']).name, 'goal:prog/alpha');
  assert.equal(JSON.parse(during['/w/runner/current-memoro-cli.json']).name, 'goal:prog/beta');
  // Each lane says what it took, and the two lines are the two lanes.
  assert.match(f.files['/w/runner/log/runner.log'], /memoro: next — goal:prog\/alpha[\s\S]*memoro-cli: next — goal:prog\/beta/u);
});

test('STOP ends both lanes after the session each is in', async () => {
  const f = goalFixture({ a: {}, a2: {}, b: { repos: 'memoro-cli' }, b2: { repos: 'memoro-cli' } });
  const bothStarted = Promise.withResolvers();
  let started = 0;
  f.answer = async (call) => {
    started += 1;
    if (started === 2) { f.files['/w/runner/STOP'] = ''; bothStarted.resolve(); }
    await bothStarted.promise;
    return okSession()(call);
  };
  assert.equal(await runLoop({ deps: f.deps }), 0);
  assert.equal(f.calls.sessions.length, 2, 'one session in each lane, and no more');
  assert.deepEqual(f.calls.sessions.map((call) => call.cwd).sort(), [`${GOALS}/a/memoro`, `${GOALS}/b/memoro-cli`]);
  assert.match(f.files['/w/runner/log/runner.log'], /: STOP — goal:prog\/a has ended, this lane takes nothing more/u);
  assert.match(f.files['/w/runner/log/runner.log'], /: STOP — goal:prog\/b has ended, this lane takes nothing more/u);
});

/* ------------------------------------------------------------- the helper */

/**
 * The collect is one of the two things in a round that are not steps. It opens
 * no worktree, touches no branch and calls no model: what proves it ran is its
 * rows in runs.tsv, and those rows are also the gate — there is no second stamp
 * file to fall out of step with them.
 */
test('the collect runs once per calendar day, logged as kind helper with helper in the name', async () => {
  const f = fixture({ session: okSession() });
  const runner = createRunner({ deps: f.deps });
  await round(runner);
  const first = runRows(f.files).filter((r) => r.kind === 'helper');
  // One row per repository: memoro's production is the deployed service,
  // memoro-cli's is this machine, and a single row could not say which of
  // them failed.
  assert.equal(first.length, 2);
  assert.deepEqual(
    first.map((r) => ({ name: r.name, exit: r.exit, pr: r.pr, note: r.note })),
    [
      { name: 'helper', exit: '0', pr: '-', note: 'success,memoro,1-new' },
      { name: 'helper', exit: '0', pr: '-', note: 'success,memoro-cli,1-new' },
    ],
  );
  // The outcome first and the repository after, because `summariseRuns` reads a
  // note that does not start with `success` as a failure — and every helper row
  // written before 2026-09-05 read `memoro,success,…`, which it counted as one.
  assert.equal(first[0].turns, '-', 'no model runs in the collect half');
  assert.deepEqual(f.calls.collects.map((c) => c.repo), ['memoro', 'memoro-cli']);

  await round(runner);
  assert.equal(runRows(f.files).filter((r) => r.kind === 'helper').length, 2, 'a second round the same day does not run it again');
  assert.equal(f.calls.collects.length, 2);
  assert.ok(f.log.some((line) => /already ran today/u.test(line)) === false, 'the gate is silent — nobody reads a skip line');
});

test('the helper waits for 05:00Z, and runs in the first round after it', async () => {
  const early = fixture({ now: '2026-08-29T04:59:00Z' });
  await round(createRunner({ deps: early.deps }));
  assert.equal(early.calls.collects.length, 0);
  assert.deepEqual(runRows(early.files).filter((r) => r.kind === 'helper'), []);

  const late = fixture({ now: '2026-08-29T05:00:00Z' });
  await round(createRunner({ deps: late.deps }));
  assert.equal(late.calls.collects.length, 2, 'both repositories, once the day has started');
});

test('yesterday\'s helper row does not count as today\'s', async () => {
  const yesterday = 'ts\tname\tkind\texit\tseconds\tpr\tturns\tinput\toutput\tcache_read\tcache_write\tsession\tnote\n'
    + '2026-08-28T06:00:00Z\thelper\thelper\t0\t120\t-\t3\t-\t-\t-\t-\t-\tsuccess,0-proposals\n';
  const f = fixture({ runs: yesterday });
  await round(createRunner({ deps: f.deps }));
  assert.equal(f.calls.collects.length, 2);
  assert.equal(runRows(f.files).filter((r) => r.kind === 'helper').length, 3, 'yesterday\'s one row plus today\'s two');
});

/**
 * A failed collect is a logged fact, not a retry loop: production being
 * unreachable at 05:00 must not cost twenty attempts before noon.
 */
test('a failed collect is logged and never retried within the day', async () => {
  const f = fixture({ collect: async () => { throw new Error('wrangler is not logged in'); } });
  const runner = createRunner({ deps: f.deps });
  await round(runner);
  const rows = runRows(f.files).filter((r) => r.kind === 'helper');
  assert.deepEqual(rows.map((r) => r.note), ['collect-failed,memoro', 'collect-failed,memoro-cli']);
  assert.deepEqual(rows.map((r) => r.exit), ['1', '1']);
  assert.ok(f.log.some((line) => /memoro: the collect step failed — wrangler is not logged in/u.test(line)));

  await round(runner);
  assert.equal(f.calls.collects.length, 2, 'both were tried once; neither is retried today');
});

/**
 * One repository failing must not silence the other. memoro's collect needs
 * wrangler and the network; memoro-cli's reads four files on this disk. They
 * do not share a failure domain, and the digest has always reported per
 * section rather than failing as a unit for exactly that reason.
 */
test('a repository whose collect throws does not cost the other its digest', async () => {
  const f = fixture({
    collect: async (options) => {
      if (options.repo === 'memoro') throw new Error('wrangler is not logged in');
      return { path: '/w/intake/errors-memoro-cli-2026-08-29.md', text: '# mc itself', repo: 'memoro-cli', data: { delta: { first: true, fingerprints: [], failing: [] }, errors: { rows: [] }, notes: [] } };
    },
  });
  await round(createRunner({ deps: f.deps }));
  const rows = runRows(f.files).filter((r) => r.kind === 'helper');
  assert.deepEqual(rows.map((r) => r.note), ['collect-failed,memoro', 'success,memoro-cli,first-digest']);
  assert.ok(f.log.some((line) => /memoro: the collect step failed/u.test(line)));
});

test('--once is one session, no collect and no drain', async () => {
  const f = goalFixture({ alpha: {} }, { inbox: ['errors-memoro-2026-08-28.md'] });
  assert.equal(await runLoop({ once: true, deps: f.deps }), 0);
  assert.equal(f.calls.sessions.length, 1);
  assert.equal(f.calls.collects.length, 0, '--once exists to watch one session, not to call production');
  assert.equal(f.calls.turns.length, 0);
  assert.deepEqual(runRows(f.files).map((r) => r.kind), ['build-goal']);
});

test('a STOP file stops the collect and the drain as well as the sessions', async () => {
  const f = fixture({ inbox: ['errors-memoro-2026-08-28.md'] });
  f.files['/w/runner/STOP'] = '';
  await round(createRunner({ deps: f.deps }));
  assert.equal(f.calls.collects.length, 0);
  assert.equal(f.calls.turns.length, 0);
});

/* --------------------------------------------------- the daily deps reading */

/**
 * `mc deps` of every repository, once a day, on the nightly's cadence and by
 * its own row — before the tick, so a tick a STOP ends does not leave it
 * unread. A fixture without `readDeps` reads nothing.
 */
const depsRowAt = (ts) => `${ts}\tdeps\tdeps\t0\t60\t-\t-\t-\t-\t-\t-\t-\tsuccess,2-read\n`;
const DEPS_HEADER = 'ts\tname\tkind\texit\tseconds\tpr\tturns\tinput\toutput\tcache_read\tcache_write\tsession\tnote\n';

test('the deps are read once a day, every repository, before the nightly tick', async () => {
  const f = fixture({ now: '2026-08-29T10:00:00Z', runs: DEPS_HEADER + depsRowAt('2026-08-28T09:00:00Z') });
  const read = [];
  f.deps.readDeps = async ({ repoPath, repo }) => {
    read.push({ repo, repoPath, ticks: f.calls.ticks.length });
    return { reading: { sha: 'abc1234def', audit: { counts: { critical: 0, high: 12 } } } };
  };
  await createRunner({ deps: f.deps }).chores();
  assert.deepEqual(read, [
    { repo: 'memoro', repoPath: '/home/memoro', ticks: 0 },
    { repo: 'memoro-cli', repoPath: '/home/memoro-cli', ticks: 0 },
  ]);
  const rows = runRows(f.files).filter((r) => r.kind === 'deps');
  assert.equal(rows.length, 2, 'the old row and the new one');
  assert.deepEqual({ exit: rows[1].exit, note: rows[1].note }, { exit: '0', note: 'success,2-read' });
  assert.match(f.files['/w/runner/log/runner.log'], /deps: memoro at abc1234 — 0 critical, 12 high/u);

  const recent = fixture({ now: '2026-08-29T10:00:00Z', runs: DEPS_HEADER + depsRowAt('2026-08-29T08:00:00Z') });
  recent.deps.readDeps = async () => { throw new Error('read 2 h after the last'); };
  await createRunner({ deps: recent.deps }).chores();
  assert.equal(runRows(recent.files).filter((r) => r.kind === 'deps').length, 1, 'no second row');
});

/* ------------------------------------------------------------- mc tidy */

/**
 * `mc tidy --apply` once a day by its own `TIDY_KIND` row, and after a lane
 * skipped for disk at most once an hour. A fixture without a `cleanup` door runs none.
 */
const tidyRowAt = (ts) => `${ts}\t${TIDY_KIND}\t${TIDY_KIND}\t0\t3\t-\t-\t-\t-\t-\t-\t-\tfreed=0,items=0,kept=0\n`;
const tidied = (outcome) => async () => ({ outcome });

test('tidy runs once a day by its own row, and notes what it freed', async () => {
  const f = fixture({ now: '2026-08-29T10:00:00Z', runs: DEPS_HEADER + tidyRowAt('2026-08-28T09:00:00Z') });
  let calls = 0;
  f.deps.tidy = async () => { calls += 1; return tidied({ freed: 2.5e9, removed: 40, kept: 1 })(); };
  const beside = cleanupBeside(f);
  const runner = createRunner({ deps: f.deps });
  await runner.chores();
  await beside.settle();
  await runner.chores();
  assert.equal(beside.started.length, 1);
  assert.equal(calls, 1, 'the second pass finds today\'s row');
  const rows = runRows(f.files).filter((r) => r.kind === TIDY_KIND);
  assert.equal(rows.length, 2, 'the old row and the new one');
  assert.deepEqual({ exit: rows[1].exit, note: rows[1].note }, { exit: '0', note: 'freed=2500000000,items=40,kept=1' });
  assert.match(f.files['/w/runner/log/runner.log'], /tidy \(daily\): freed 2\.50 GB in 40 items, kept 1 on re-check/u);
});

test('the tidy line says what Docker reclaimed, and nothing when Docker was down', async () => {
  const f = fixture({ now: '2026-08-29T10:00:00Z', runs: DEPS_HEADER + tidyRowAt('2026-08-28T09:00:00Z') });
  f.deps.tidy = async () => ({
    outcome: { freed: 0, removed: 0, kept: 0 },
    docker: { up: true, pruned: [{ what: 'images', ok: false, detail: 'busy' }] },
  });
  const beside = cleanupBeside(f);
  await createRunner({ deps: f.deps }).chores();
  await beside.settle();
  assert.match(f.files['/w/runner/log/runner.log'], /kept 0 on re-check · docker: images failed — busy/u);
  assert.equal(dockerNote({ up: false, pruned: [] }), '');
  assert.equal(dockerNote(null), '');
});

test('runner.log is rotated once per chore pass, at RUNNER_LOG_MAX_BYTES', async () => {
  const f = fixture({});
  const asked = [];
  f.deps.rotate = (path, maxBytes) => { asked.push({ path, maxBytes }); return false; };
  const runner = createRunner({ deps: f.deps });
  await runner.chores();
  assert.deepEqual(asked, [{ path: '/w/runner/log/runner.log', maxBytes: RUNNER_LOG_MAX_BYTES }]);
  assert.equal(RUNNER_LOG_MAX_BYTES, 32 * 1024 * 1024);
});

test('rotateIfLarge moves a file over the limit to .1 and leaves a smaller one', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mc-rotate-'));
  try {
    const path = join(dir, 'runner.log');
    writeFileSync(path, 'x'.repeat(10));
    assert.equal(rotateIfLarge(path, 11), false);
    assert.equal(readFileSync(path, 'utf8').length, 10);
    assert.equal(rotateIfLarge(path, 10), true);
    assert.equal(readFileSync(`${path}.1`, 'utf8').length, 10);
    assert.equal(rotateIfLarge(path, 10), false, 'nothing there is nothing to rotate');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a repository whose deps cannot be read is named in the row, and the others are read', async () => {
  const f = fixture({});
  f.deps.readDeps = async ({ repo }) => {
    if (repo === 'memoro') throw new Error('npm audit printed no JSON');
    return { reading: { sha: 'abc1234def', audit: { counts: {} } } };
  };
  await createRunner({ deps: f.deps }).chores();
  const [row] = runRows(f.files).filter((r) => r.kind === 'deps');
  assert.deepEqual({ exit: row.exit, note: row.note }, { exit: '1', note: 'failed,memoro' });
  assert.match(f.files['/w/runner/log/runner.log'], /deps: memoro not read — npm audit printed no JSON/u);
});

/* ------------------------------------------------------- the full runs */

/**
 * The full runs are the last thing a chore pass does, and they follow main
 * (Martin, 2026-11-15): every pass asks (`fullRunTick`), whatever the clock says
 * about the last pass, and starts the repositories whose main moved, with the
 * map that keeps one run per repository across passes, and does not wait for the
 * runs. A row goes in runs.tsv only for a pass that started one, as the record
 * of what the pass did and not as a gate; STOP is asked before it, and the runs
 * in flight are ended before the runner leaves.
 */
const NIGHTLY_HEADER = 'ts\tname\tkind\texit\tseconds\tpr\tturns\tinput\toutput\tcache_read\tcache_write\tsession\tnote\n';
const nightlyRowAt = (ts) => `${ts}\tnightly\tnightly\t0\t1\t-\t-\t-\t-\t-\t-\t-\tstarted,memoro\n`;

test('a chore pass asks for the full runs a minute after a pass that started one: no day gate', async () => {
  const f = fixture({
    now: '2026-08-29T10:00:00Z',
    runs: NIGHTLY_HEADER + nightlyRowAt('2026-08-29T09:59:00Z'),
    nightly: async () => ({ started: [{ repo: 'memoro', why: 'main moved to bbbbbbb since the measurement of aaaaaaa' }], running: [], waiting: [], stopped: false, done: Promise.resolve([]) }),
  });
  await createRunner({ deps: f.deps }).chores();
  assert.equal(f.calls.ticks.length, 1, 'the pass asked, though the last row is a minute old');
  assert.equal(typeof f.calls.ticks[0].shouldStop, 'function');
  assert.ok(f.calls.ticks[0].running instanceof Map);
  const rows = runRows(f.files).filter((r) => r.kind === 'nightly');
  assert.deepEqual(rows.slice(1).map((row) => ({ name: row.name, exit: row.exit, pr: row.pr, note: row.note })),
    [{ name: 'nightly', exit: '0', pr: '-', note: 'started,memoro' }], 'the row is the record of the pass that started a run');
});

test('every chore pass asks for the full runs again, whether or not the last one started any', async () => {
  const f = fixture({ nightly: async () => ({ started: [], running: [], waiting: [{ repo: 'memoro', why: 'main is still aaaaaaa' }], stopped: false, done: Promise.resolve([]) }) });
  const runner = createRunner({ deps: f.deps });
  await runner.chores();
  await runner.chores();
  assert.equal(f.calls.ticks.length, 2);
  assert.deepEqual(runRows(f.files).filter((r) => r.kind === 'nightly'), [], 'a pass that started nothing writes no row');
});

test('a pass that started nothing writes no row', async () => {
  const f = fixture({ nightly: async () => ({ started: [], running: ['memoro'], waiting: [], stopped: false, done: Promise.resolve([]) }) });
  await createRunner({ deps: f.deps }).chores();
  assert.equal(f.calls.ticks.length, 1);
  assert.deepEqual(runRows(f.files).filter((r) => r.kind === 'nightly'), []);
});

test('a STOP file means no full run: the suite is never started', async () => {
  const f = fixture({});
  f.files['/w/runner/STOP'] = '';
  await round(createRunner({ deps: f.deps }));
  assert.equal(f.calls.ticks.length, 0);
  assert.deepEqual(runRows(f.files).filter((r) => r.kind === 'nightly'), []);
});

test('a pass that throws is a failed row', async () => {
  const f = fixture({ nightly: async () => { throw new Error('disk full'); } });
  const runner = createRunner({ deps: f.deps });
  await runner.chores();
  const rows = runRows(f.files).filter((r) => r.kind === 'nightly');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].exit, '1');
  assert.equal(rows[0].note, 'tick-failed,disk full');
});

test('the runs in flight are ended through their signal before the runner leaves', async () => {
  let release = null;
  const f = fixture({
    nightly: async ({ running, signal }) => {
      const run = new Promise((resolve) => { release = resolve; signal.addEventListener('abort', () => resolve([]), { once: true }); });
      running.set('/home/memoro', run);
      return { started: [{ repo: 'memoro', why: 'never measured' }], running: [], waiting: [], stopped: false, done: run };
    },
  });
  const runner = createRunner({ deps: f.deps });
  await runner.chores();
  const [{ signal, running }] = f.calls.ticks;
  assert.equal(signal.aborted, false, 'the chore pass did not wait for the run');
  await runner.settleFullRuns();
  assert.equal(signal.aborted, true);
  assert.equal(typeof release, 'function');
  assert.equal(running.size, 1, 'the map is the pass\'s to empty, not the runner\'s');
});

test('a runner tick follows a typed release link without holding the move', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'mc-tag-runner-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const f = fixture({ root });
  const sha = 'a'.repeat(40);
  const branches = new Map();
  let pressed = false, calls = 0;
  const github = {
    branch: name => branches.has(name) ? { object: { sha } } : null,
    makeBranch: name => branches.set(name, sha),
    tag: () => pressed ? {} : null, mark: () => {},
    runs: () => { calls++; return [{ id: 1, head_sha: sha, run_attempt: 1, status: 'in_progress', created_at: '2026-12-26T14:00:00Z' }]; },
  };
  const env = { MC_HOME: root, MC_WORK_ROOT: root, MEMORO_RELEASE_BY_TAG: '1' };
  const prepared = prepareTag({ root, path: '/fake/memoro', plan: { sha }, opts: {}, holder: 'test', cells: {}, reading: {}, body: 'tested', deps: { github } });
  let moves = 0;
  f.deps.moveTick = () => { moves++; return { step: 'none' }; };
  f.deps.standingTick = () => releaseTick({ env, deps: { github, notify: () => {}, beforeReading: async () => {} } });
  const runner = createRunner({ deps: f.deps });
  await runner.runStanding();
  assert.equal(calls, 0);
  assert.equal(readStanding({ root }).release.tag, prepared.tag);
  pressed = true;
  await runner.runStanding();
  assert.equal(calls, 1);
  assert.equal(readStanding({ root }).release.state, 'running');
  await runner.runMove();
  assert.equal(moves, 1);
});

test('the chores take the move\'s step, and it starts no full run of memoro', async () => {
  const f = fixture({});
  const steps = [];
  f.deps.moveTick = (options) => { steps.push(options); return { step: 'none' }; };
  let carried = 0;
  f.deps.standingTick = async () => { carried += 1; return { step: 'none' }; };
  const runner = createRunner({ deps: f.deps });
  await runner.chores();
  assert.equal(carried, 1, 'the standing deploy is carried: no terminal is needed');
  assert.equal(steps.length, 1);
  assert.equal(steps[0].repo.name, 'memoro', 'memoro is the repository that is moved');
  assert.equal(steps[0].running, f.calls.ticks[0].running, 'the move\'s test is held with the other full runs');
  assert.deepEqual([steps[0].signal, steps[0].handover], [f.calls.ticks[0].signal, f.calls.ticks[0].handover]);
  assert.equal(f.calls.ticks[0].moveRepo, 'memoro');
  f.files['/w/runner/STOP'] = '';
  assert.equal(runner.runMove(), null);
  assert.equal(runner.runStanding(), null);
  assert.deepEqual([steps.length, carried], [1, 1], 'a stopping runner takes no step');
});

test('the runner moves nothing to production while a deploy is prepared, ships or stands on a tested version', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'mc-run-move-busy-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'runner', 'log'), { recursive: true });
  const env = { MC_WORK_ROOT: root, MC_HOME: root };
  const now = () => new Date('2027-01-05T12:00:00.000Z');
  const started = now().toISOString();
  startMove({ root }, { why: 'schedule', now });
  /** What the waiting move asked git for: nothing while a deploy is in progress. */
  const asked = () => {
    const calls = [];
    realDeps(env).moveTick({ root, repo: { name: 'memoro', path: root }, now, git: (_path, args) => { calls.push(args[0]); return { status: 1 }; } });
    return calls;
  };
  const free = () => assert.deepEqual(asked(), ['fetch'], 'nothing is in progress: the move goes on');
  free();
  const preparation = { schema: PREPARATION_SCHEMA, sha: SHA_A, started, pid: process.pid };
  writeFileSync(preparationPath(root), JSON.stringify(preparation));
  assert.deepEqual(asked(), [], 'a preparation runs');
  writeFileSync(preparationPath(root), JSON.stringify({ ...preparation, ended: started }));
  free();
  const row = recordStart({ sha: SHA_A, started, pid: process.pid }, env);
  assert.deepEqual(asked(), [], 'a deploy runs');
  recordEnd(row, { ended: started, outcome: DEPLOY_ROW, live_commit: SHA_A.slice(0, 7) }, env);
  free();
  const standing = (state) => writeFileSync(standingPath(root), JSON.stringify({ schema: STANDING_SCHEMA, version: 1, refused: [], deploy: { id: 'one', move: 'm', lines: [], state } }));
  standing('preparing');
  assert.deepEqual(asked(), [], 'a standing deploy ships');
  standing('shipped');
  free();
});

test('memoro\'s main is not repaired: a queued repair is dropped, a running one is left, and no goal waits for either', async () => {
  const f = noProgressFixture('memoro');
  f.deps.moveTick = () => ({ step: 'none' });
  f.files[`${GOALS}/stuck/LOG.md`] += waitLog();
  const rows = [['m1', 'queued'], ['m2', 'published']].map(([id, state]) => ({ id, state, repo: 'memoro', file: `tests/${id}.test.js`, branch: `main-red/${id}`, owner: `main-red:${id}`, base: 'main-head', worktree: null, pr: null }));
  f.files['/w/runner/main-mend/memoro.json'] = JSON.stringify({ version: 1, entries: rows });
  const pick = createRunner({ deps: f.deps }).nextWork();
  assert.equal(pick.kind, 'build', 'the goal is not held');
  const after = JSON.parse(f.files['/w/runner/main-mend/memoro.json']).entries;
  assert.deepEqual(after.map((entry) => entry.state), ['dropped', 'published']);
  assert.match(after[0].answered.reason, /main is no longer repaired/u);
});

test('a queued job starts the merger when it is announced; one another live merger holds starts none', () => {
  const f = goalFixture({ alpha: {} });
  const starts = [];
  const timers = [];
  let line = [];
  f.deps.pendingMerges = () => line;
  f.deps.startMerger = () => { starts.push(1); return { pid: 77 }; };
  f.deps.after = (ms, fn) => { timers.push({ ms, fn }); return () => {}; };
  f.deps.alive = (pid) => pid === 4242;
  const runner = createRunner({ deps: f.deps });
  line = [{ repo: 'memoro', pr: 31, state: 'landing', merger: 4242 }];
  runner.wakeMerger();
  assert.equal(starts.length, 0, 'held by a live merger');
  line = [{ repo: 'memoro', pr: 31, state: 'landing', merger: 4243 }];
  runner.wakeMerger();
  assert.equal(starts.length, 1, 'its merger is dead');
  line = [{ repo: 'memoro', pr: 32, state: 'queued', not_before: new Date(f.deps.now().getTime() + 60_000).toISOString() }];
  runner.wakeMerger();
  assert.equal(starts.length, 1, 'not before its time');
  assert.deepEqual(timers.map((timer) => timer.ms), [60_000]);
  line = [{ repo: 'memoro', pr: 32, state: 'queued' }];
  timers[0].fn();
  assert.equal(starts.length, 2);
});

test('the move and the care of the sessions run on timers of their own, stopped with the runner', async () => {
  const f = goalFixture({ alpha: {} });
  f.deps.laneCount = () => ({ lanes: 1 });
  const timers = [];
  f.deps.every = (ms, fn) => { const timer = { ms, fn, stopped: false }; timers.push(timer); return () => { timer.stopped = true; }; };
  let steps = 0;
  f.deps.moveTick = () => { steps += 1; return { step: 'wait' }; };
  f.deps.lowerBrowsers = async () => ['app-chromium-7.scope'];
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  let entered;
  const inSession = new Promise((resolve) => { entered = resolve; });
  f.answer = async (call) => { entered(); await held; return okSession()(call); };
  const loop = runLoop({ deps: f.deps, awake: false });
  await inSession;
  try {
    assert.deepEqual(timers.map((timer) => timer.ms), [POLL_MS, MOVE_POLL_MS, SESSION_CARE_MS]);
    const before = steps;
    timers[1].fn();
    assert.equal(steps, before + 1, 'a step is taken while a session runs');
    await timers[2].fn();
    assert.match(f.files['/w/runner/log/runner.log'], /sessions: app-chromium-7\.scope at a lower CPU weight/u);
  } finally {
    f.files['/w/runner/STOP'] = '';
    release();
  }
  assert.equal(await loop, 0);
  assert.deepEqual(timers.map((timer) => timer.stopped), [true, true, true]);
});

/**
 * mc-tests/full-run-survives-handover. A runner handover does not end a full
 * run the runner is measuring: the predecessor finishes it like a session, and
 * says so. A run that only waits for another, or follows it, is dropped by the
 * handover signal; STOP ends everything through the stop signal.
 */
const MEASURED = { repo: 'memoro', sha: 'abc1234def5678', since: '2026-08-29T09:00:00Z' };

/**
 * A full-run pass that starts one run the runner measures, writes UPDATE (or
 * STOP) while that run is in flight, and records what each signal said when
 * the run was released. The run ends only when `release()` is called.
 */
function measuringNightly(f, { order = 'UPDATE', extra = [] } = {}) {
  const seen = { run: null, release: null, stop: null, handover: null, waiting: [] };
  let started = false;
  const nightly = async ({ running, signal, handover }) => {
    if (started) return { started: [], running: ['memoro'], waiting: [], stopped: false, done: Promise.resolve([]) };
    started = true;
    seen.stop = signal;
    seen.handover = handover;
    const make = (props, watch) => {
      let end = null;
      const run = new Promise((resolve) => { end = resolve; if (watch) signal.addEventListener('abort', () => resolve([]), { once: true }); });
      Object.assign(run, props);
      return { run, end };
    };
    const measuring = make({ measuring: true, ...MEASURED }, true);
    seen.run = measuring.run;
    seen.release = () => { measuring.end([]); };
    measuring.run.finally(() => running.delete('/home/memoro'));
    running.set('/home/memoro', measuring.run);
    for (const [index, name] of extra.entries()) {
      // A run that only waits for another: the handover signal ends it.
      const waits = make({}, false);
      handover.addEventListener('abort', () => { seen.waiting.push(name); waits.end([]); }, { once: true });
      waits.run.finally(() => running.delete(`/home/${name}-${index}`));
      running.set(`/home/${name}-${index}`, waits.run);
    }
    f.files[`/w/runner/${order}`] = '';
    return { started: [{ repo: 'memoro', why: 'never measured' }], running: [], waiting: [], stopped: false, done: measuring.run };
  };
  return { nightly, seen };
}

/** A sleep that yields a macrotask; `each` runs on every poll, with the poll's number. */
function pollsWith(f, each) {
  let polls = 0;
  f.deps.sleep = () => new Promise((resolve) => { setImmediate(() => { polls += 1; each(polls); resolve(); }); });
}

test('full run: an UPDATE does not end a run the runner measures — it is finished like a session, said by the handover and the drain line', async () => {
  const f = goalFixture({}, { livePids: [4242] });
  const probe = measuringNightly(f, { extra: ['follower'] });
  f.deps.nightlyTick = async (options) => { f.calls.ticks.push(options); return probe.nightly(options); };
  const { seen } = probe;
  const handovers = [];
  f.deps.handOver = async ({ say, finishing, runs }) => {
    handovers.push({ finishing, runs });
    say(`update: handed over to pid 9001 — finishing ${runs.length} full run in flight, taking nothing new`);
    return { ok: true, pid: 9001 };
  };
  let at = null;
  const clock = new Date('2026-08-29T10:00:00Z').getTime();
  let now = clock;
  f.deps.now = () => new Date(now);
  pollsWith(f, (polls) => {
    now += UPDATE_POLL_MS;
    if (polls === 40) {
      at = { stop: seen.stop.aborted, handover: seen.handover.aborted, followers: seen.waiting.slice() };
      now += 15 * 60 * 1000;
    }
    if (polls === 45) seen.release();
  });
  assert.equal(await runLoop({ deps: f.deps }), 0);
  assert.deepEqual(handovers, [{ finishing: 0, runs: [MEASURED] }], 'the handover names the full run the runner measures');
  assert.deepEqual(at, { stop: false, handover: true, followers: ['follower'] },
    'forty polls after the handover the run was still measuring: the stop signal untouched, the handover signal fired, the follower dropped');
  const log = f.files['/w/runner/log/runner.log'];
  assert.match(log, /update: pid 4242 still waiting on a full run of memoro at abc1234 since 2026-08-29T09:00:00Z/u, 'the drain line names the run');
  assert.doesNotMatch(log, /full run: ending \d+ runs? in flight before the runner leaves/u, 'the handover did not settle the runs');
  assert.match(log, /every session pid 4242 held has ended — exiting/u);
  assert.equal(seen.stop.aborted, false, 'the stop signal was never fired: the round was not cut short');
  assert.equal(f.calls.removed.includes('/w/runner/runner.json'), false, "the old runner left the successor's runner.json alone");
});

test('full run: after an UPDATE the runner does not exit while the run it measures is in flight', async () => {
  const f = goalFixture({}, { livePids: [4242] });
  const probe = measuringNightly(f);
  f.deps.nightlyTick = async (options) => { f.calls.ticks.push(options); return probe.nightly(options); };
  f.deps.handOver = async () => ({ ok: true, pid: 9001 });
  const events = [];
  pollsWith(f, (polls) => {
    events.push(`poll ${polls}`);
    if (polls === 5) { events.push('release'); probe.seen.release(); }
  });
  assert.equal(await runLoop({ deps: f.deps }), 0);
  assert.ok(events.includes('release'), `the runner left before the run it measures had ended: ${events.join(', ')}`);
  assert.equal(probe.seen.stop.aborted, false);
});

test('full run: a STOP during the drain of a measured run ends it through the stop signal and exits on STOP', async () => {
  const f = goalFixture({}, { livePids: [4242] });
  const probe = measuringNightly(f, { extra: ['follower'] });
  f.deps.nightlyTick = async (options) => { f.calls.ticks.push(options); return probe.nightly(options); };
  f.deps.handOver = async () => ({ ok: true, pid: 9001 });
  let aborted = null;
  pollsWith(f, (polls) => {
    if (polls === 10) f.files['/w/runner/STOP'] = '';
    if (polls === 10) aborted = { stop: probe.seen.stop.aborted, handover: probe.seen.handover.aborted };
  });
  assert.equal(await runLoop({ deps: f.deps }), 0);
  assert.deepEqual(aborted, { stop: false, handover: true }, 'until STOP the round went on');
  assert.equal(probe.seen.stop.aborted, true, 'STOP fired the stop signal, which reaches the measuring round');
  assert.deepEqual(probe.seen.waiting, ['follower']);
  const log = f.files['/w/runner/log/runner.log'];
  assert.match(log, /full run: ending 1 run in flight before the runner leaves/u);
  assert.match(log, /runner exit on STOP — pid 4242 has ended/u, 'the runner exits on STOP, not on a finished drain');
  assert.doesNotMatch(log, /every session pid 4242 held has ended — exiting/u);
});

test('full run: a STOP with no UPDATE ends a measuring and a waiting run alike through both signals, and exits on STOP', async () => {
  const f = goalFixture({}, { livePids: [4242] });
  const probe = measuringNightly(f, { order: 'STOP', extra: ['follower'] });
  f.deps.nightlyTick = async (options) => { f.calls.ticks.push(options); return probe.nightly(options); };
  const handovers = [];
  f.deps.handOver = async () => { handovers.push('handed over'); return { ok: true, pid: 9001 }; };
  pollsWith(f, () => {});
  // The measuring run ends only through the stop signal, the waiting one only
  // through the handover signal: the loop resolves only if both fired.
  const exit = await runLoop({ deps: f.deps });
  const settled = { stop: probe.seen.stop.aborted, handover: probe.seen.handover.aborted, followers: probe.seen.waiting.slice() };
  assert.equal(exit, 0);
  assert.deepEqual(handovers, [], 'STOP alone hands nothing over');
  assert.deepEqual(settled, { stop: true, handover: true, followers: ['follower'] },
    'settleFullRuns fired both signals: the stop signal ended the measuring round, the handover signal the waiting run');
  const log = f.files['/w/runner/log/runner.log'];
  assert.match(log, /full run: ending 2 runs in flight before the runner leaves/u, 'both runs were in the map when STOP settled them');
  assert.match(log, /chores: STOP — exiting/u);
  assert.match(log, /runner exit on STOP/u);
});

test('full run: a runner taken over by another still finishes the run it measures, and says so', async () => {
  const f = goalFixture({}, { livePids: [4242, 9001] });
  const probe = measuringNightly(f, { order: 'NOTHING' });
  f.deps.nightlyTick = async (options) => { f.calls.ticks.push(options); return probe.nightly(options); };
  pollsWith(f, (polls) => {
    // The successor (started by `mc run --update` from elsewhere) names this runner as its predecessor.
    if (polls === 3) f.files['/w/runner/runner.json'] = `${JSON.stringify({ pid: 9001, started: '2026-08-29T10:00:00Z', predecessor: { pid: 4242 } })}\n`;
    if (polls === 12) probe.seen.release();
  });
  assert.equal(await runLoop({ deps: f.deps }), 0);
  const log = f.files['/w/runner/log/runner.log'];
  assert.match(log, /taken over by pid 9001 — finishing a full run of memoro at abc1234 since 2026-08-29T09:00:00Z, taking nothing new/u);
  assert.equal(probe.seen.handover.aborted, true);
  assert.equal(probe.seen.stop.aborted, false);
});

/* -------------------------------------------------------------- the drain */


const inboxLeft = (files) => Object.keys(files)
  .filter((key) => key.startsWith('/w/intake/') && !key.slice('/w/intake/'.length).includes('/'))
  .map((key) => key.slice('/w/intake/'.length))
  .sort();

test('the runner\'s drain gives no file a model turn: it catalogues app suggestions and leaves every other file in the inbox', async () => {
  const f = fixture({ inbox: ['note-from-martin.md', 'errors-memoro-2026-08-26.md', 'suggestion-abc.md'] });
  const catalogued = [];
  f.deps.catalogSuggestion = async ({ file }) => { catalogued.push(file); return { ok: true, note: 'catalogued', wrote: [], waiting: [] }; };
  await createRunner({ deps: f.deps }).runIntakeDrain();
  assert.deepEqual(f.calls.turns, [], 'no intake turn (Martin, 2026-11-21)');
  assert.deepEqual(catalogued, ['suggestion-abc.md']);
  // The suggestion's own archive move takes the real suggestions lock, which this in-memory root has not; helper-turn's tests hold it.
  assert.deepEqual(inboxLeft(f.files).filter((name) => !name.startsWith('suggestion-')), ['errors-memoro-2026-08-26.md', 'note-from-martin.md'], 'the rest waits for a person');
  assert.deepEqual(runRows(f.files).filter((r) => r.kind === 'intake').map((r) => r.name), ['suggestion-abc.md']);
  assert.equal(f.files['/w/intake/decisions-archive/mc-2.md'], '# an answered decision');
});

/* ----------------------------------------------------------- archiving */

/**
 * A plan that reaches `done` is archived (Martin, 2026-08-29: "När en plan
 * är DONE ska den arkiveras. Punkt."). The runner used to answer a done plan
 * with a skip line and nothing else — measured on 2026-08-29, ten directories
 * under `docs/project/` in the two repositories held a plan that said `done`,
 * and `docs/plans/`, the directory `docs/project/` replaced, had reached 656
 * files the same way.
 */

/* ------------------------------------------------- programmes (ruling 48) */

/* ------------------------------------------------------------- closing */

/* --------------------------------------------------------------- queue */

/**
 * The runner holds the machine awake — for a real run, not for a watched one.
 *
 * The rules live in stay-awake.js and are asserted there. What this asserts is
 * the wiring: that the loop actually asks, that it asks once, before the first
 * round rather than after it, and that `--once` — a person watching a single
 * step — does not hold anything.
 */
test('runLoop: an unattended run holds the machine awake; --once does not', async () => {
  const held = [];
  const f = goalFixture({ a: {} });
  f.deps.keepAwake = (options) => {
    held.push({ ...options, stepsSoFar: f.calls.sessions.length });
    return { ok: true, pid: 9, flags: ['-i', '-m', '-s'], note: 'held' };
  };
  f.deps.onACPower = () => true;
  stopAfterAStep(f);
  assert.equal(await runLoop({ deps: f.deps }), 0);
  assert.equal(held.length, 1, 'asked once, not once per session');
  assert.equal(held[0].pid, process.pid);
  assert.equal(held[0].onAC, true);
  assert.equal(held[0].stepsSoFar, 0, 'held before the first session, not after it');
  assert.match(f.files['/w/runner/log/runner.log'], /staying awake \(caffeinate -i -m -s pid 9\)/u);

  const g = goalFixture({ a: {} });
  const watched = [];
  g.deps.keepAwake = (options) => { watched.push(options); return { ok: true, pid: 9, flags: [], note: '' }; };
  assert.equal(await runLoop({ once: true, deps: g.deps }), 0);
  assert.deepEqual(watched, [], '--once is somebody watching; it holds nothing');
});

test('runLoop: a machine that will not stay awake still runs, and says so', async () => {
  const f = goalFixture({ a: {} });
  f.deps.keepAwake = () => ({ ok: false, reason: 'caffeinate-missing', flags: [], note: 'caffeinate could not be run' });
  f.deps.onACPower = () => null;
  stopAfterAStep(f);
  assert.equal(await runLoop({ deps: f.deps }), 0, 'the run is not blocked by it');
  assert.equal(f.calls.sessions.length, 1);
  assert.match(f.files['/w/runner/log/runner.log'], /NOT staying awake \(caffeinate-missing\)/u);
});

test('runLoop: --no-caffeinate is obeyed', async () => {
  const f = goalFixture({ a: {} });
  const asked = [];
  f.deps.keepAwake = (options) => { asked.push(options); return { ok: true, pid: 1, flags: [], note: '' }; };
  stopAfterAStep(f);
  assert.equal(await runLoop({ awake: false, deps: f.deps }), 0);
  assert.deepEqual(asked, []);
});

/**
 * A runner whose lane total the test changes while it runs, against a session
 * that blocks until the test lets it go and then finishes its goal. `starts`
 * is every goal a session was started for, in order.
 */
function liveLanes(names, per) {
  const f = goalFixture(Object.fromEntries(names.map((name) => [name, {}])));
  const starts = [];
  let release = null;
  const held = new Promise((resolve) => { release = resolve; });
  f.answer = async (call) => {
    if (!call.env.MC_GOAL) return okSession()(call);
    starts.push(call.env.MC_GOAL.split('/')[1]);
    await held;
    return endsGoal(f)(call);
  };
  f.deps.sleep = () => new Promise((resolve) => { setImmediate(resolve); });
  f.deps.laneCount = () => ({ lanes: per() });
  return { f, starts, release };
}

test('runLoop: a total raised while the runner runs starts the new lane', async (t) => {
  const turns = async (n = 40) => { for (let i = 0; i < n; i += 1) await new Promise((resolve) => { setImmediate(resolve); }); };
  let per = 1;
  const { f, starts, release } = liveLanes(['a', 'b'], () => per);
  // A failed assert must not leave the loop polling for a STOP nobody writes:
  // the file then never exits, and the merger's round waits on it for hours.
  t.after(() => { f.files['/w/runner/STOP'] = ''; release(); });
  const run = runLoop({ deps: f.deps });
  await turns();
  assert.deepEqual(starts, ['a'], 'one lane, one session');

  per = 2;
  await turns(80);
  assert.deepEqual(starts, ['a', 'b'], `the new lane took the next goal: ${starts.join(', ')}`);
  const log = f.files['/w/runner/log/runner.log'];
  assert.match(log, /lanes: 2 in total now — lane 2 started/u);
  assert.match(log, /lane 2: next — goal:prog\/b /u);

  f.files['/w/runner/STOP'] = '';
  release();
  assert.equal(await run, 0);
});

test('runLoop: a total lowered while the runner runs ends the lane above it after its session', async (t) => {
  const turns = async (n = 40) => { for (let i = 0; i < n; i += 1) await new Promise((resolve) => { setImmediate(resolve); }); };
  let per = 2;
  const { f, starts, release } = liveLanes(['a', 'b', 'c'], () => per);
  // A failed assert must not leave the loop polling for a STOP nobody writes:
  // the file then never exits, and the merger's round waits on it for hours.
  t.after(() => { f.files['/w/runner/STOP'] = ''; release(); });
  const run = runLoop({ deps: f.deps });
  await turns();
  assert.deepEqual(starts, ['a', 'b'], 'two lanes, two sessions');

  per = 1;
  release();
  await turns(120);
  const log = f.files['/w/runner/log/runner.log'];
  assert.match(log, /lane 2: lanes is now 1 — this lane exits/u);
  assert.doesNotMatch(log, /lane 2: next — goal:prog\/c /u, 'the retired lane started nothing more');
  assert.equal(starts.filter((n) => n === 'c').length, 1, `c ran once, on the lane that stayed: ${starts.join(', ')}`);
  assert.equal(starts.filter((n) => n === 'b').length, 1, 'the session the retired lane was in finished, once');

  f.files['/w/runner/STOP'] = '';
  assert.equal(await run, 0);
});

/* ------------------------------------------------------ the total lane cap */

/** Real turns of the event loop, so a polling lane yields to a running one. */
const turns = async (n = 40) => { for (let i = 0; i < n; i += 1) await new Promise((resolve) => { setImmediate(resolve); }); };

/**
 * Four open goals over two repositories — a lane loop for each, every one of
 * them with a goal to run — against a session that blocks until
 * the test lets it go. `peak` is the most that were ever in flight at once,
 * which is the number both of these tests are about.
 */
function laneRace({ total }) {
  const f = goalFixture({ a: {}, b: {}, c: { repos: 'memoro-cli' }, d: { repos: 'memoro-cli' } });
  const state = { starts: [], live: 0, peak: 0 };
  let release = null;
  const held = new Promise((resolve) => { release = resolve; });
  f.answer = async (call) => {
    if (!call.env.MC_GOAL) return okSession()(call);
    state.starts.push(call.env.MC_GOAL.split('/')[1]);
    state.live += 1;
    state.peak = Math.max(state.peak, state.live);
    await held;
    try { return await endsGoal(f)(call); } finally { state.live -= 1; }
  };
  // A sleep that yields a macrotask, not a resolved promise: a lane held back
  // by the cap polls, and a no-op sleep would spin the microtask queue and
  // starve the sessions it is waiting for.
  f.deps.sleep = () => new Promise((resolve) => { setImmediate(resolve); });
  f.deps.laneCount = () => ({ lanes: total });
  return { f, state, release: () => release(), stop: () => { f.files['/w/runner/STOP'] = ''; } };
}

/**
 * An operator who sets no total gets what they always got: two repositories
 * at `lanes 2` is four sessions at once, and nothing counts anything. This is
 * the picture that started the project — six rows in the RUNNER block from a
 * setting that says three.
 */
test('runLoop: lanes 4 — four lanes over two repositories, four sessions at once', async (t) => {
  const r = laneRace({ total: 4 });
  // A failed assert must not leave the loop polling for a STOP nobody writes:
  // the file then never exits, and the merger's round waits on it for hours.
  t.after(() => { r.stop(); r.release(); });
  const run = runLoop({ deps: r.f.deps });
  await turns();
  assert.equal(r.state.peak, 4, `four sessions in flight at once: ${r.state.starts.join(', ')}`);
  r.stop();
  r.release();
  assert.equal(await run, 0);
  const log = r.f.files['/w/runner/log/runner.log'];
  assert.match(log, /lanes: 4 in total, across every repository/u);
  assert.doesNotMatch(log, /waiting for a lane/u, 'nothing was held back');
  assert.equal(r.f.files['/w/runner/waiting.json'], undefined, 'a lane with a free slot never enqueues');
});

/**
 * A lock kept by somebody else past the wait threw out of one lane, ended the loop and cleared the lane files of the
 * sessions the others were in: the next runner started the same goals again (2026-12-27). The loop goes on instead.
 */
test('runLoop: a lock somebody else keeps ends neither the loop nor the record of the other lanes\' sessions', async (t) => {
  const r = laneRace({ total: 2 });
  t.after(() => { r.stop(); r.release(); });
  let launches = 0;
  const { launch } = r.f.deps;
  r.f.deps.launch = (tool) => {
    launches += 1;
    if (launches === 2) throw Object.assign(new Error('the runner lock is held by pid 7 — try again'), { code: LOCK_HELD });
    return launch(tool);
  };
  const run = runLoop({ deps: r.f.deps });
  run.catch(() => {});
  await turns(200);
  assert.ok(launches > 2, 'one lane met the held lock and asked again');
  assert.equal(Object.keys(r.f.files).filter((path) => /\/runner\/current-/u.test(path)).length, 2, 'the session under way keeps its file, and the lane asked again and took the next goal');
  r.stop();
  r.release();
  assert.equal(await run, 0);
});

/**
 * The other half of a cap: the slot comes back. One held lane, one waiting,
 * and the wait ends when the session does — with no line per attempt, only
 * the one that says the waiting began.
 */
test('a lane held back by the total goes through when the slot frees', async () => {
  const f = goalFixture({ a: {}, b: {} });
  const starts = [];
  let release = null;
  const held = new Promise((resolve) => { release = resolve; });
  f.answer = async (call) => { starts.push(call.env.MC_GOAL.split('/')[1]); await held; return okSession()(call); };
  f.deps.sleep = () => new Promise((resolve) => { setImmediate(resolve); });
  f.deps.laneCount = () => ({ lanes: 1 });
  const runner = createRunner({ deps: f.deps });
  const first = runner.pass({ repo: 'memoro', lane: 0 });
  await turns(4);
  const second = runner.pass({ repo: 'memoro', lane: 1 });
  await turns();
  assert.deepEqual(starts, ['a'], 'the second lane is held back by the total');
  const waiting = f.files['/w/runner/log/runner.log'].match(/waiting for a lane/gu) || [];
  assert.equal(waiting.length, 1, `one line for the wait, not one per attempt: ${waiting.length}`);
  release();
  assert.equal((await first).name, 'goal:prog/a');
  assert.equal((await second).name, 'goal:prog/b');
  assert.deepEqual(starts, ['a', 'b'], 'the freed slot was taken');
});

/**
 * `mc run lanes --total` applies to the next start, not the next restart: the
 * total is read each time a slot is taken. Lowered, it holds the next start;
 * raised, the lane that was waiting goes.
 */
test('a later lane does not overtake a waiter for a machine slot', async t => {
  const f = goalFixture({ a: {}, b: {}, c: { repos: 'memoro-cli' } });
  f.deps.laneCount = () => ({ lanes: 1 });
  const sleeps = [];
  f.deps.sleep = () => new Promise(resolve => sleeps.push(resolve));
  const starts = [];
  let release;
  const held = new Promise(resolve => { release = resolve; });
  f.answer = async call => {
    const name = call.env.MC_GOAL.split('/')[1]; starts.push(name);
    if (name === 'a') await held;
    return okSession()(call);
  };
  t.after(() => { f.files['/w/runner/STOP'] = ''; release(); for (const wake of sleeps.splice(0)) wake(); });
  const runner = createRunner({ deps: f.deps });
  const first = runner.pass({ repo: 'memoro', lane: 0 });
  await turns();
  const second = runner.pass({ repo: 'memoro', lane: 1 });
  await turns();
  const waiting = () => JSON.parse(f.files['/w/runner/waiting.json']).waiters;
  assert.deepEqual(waiting().map(({ name, repo, lane }) => ({ name, repo, lane })), [{ name: 'goal:prog/b', repo: 'memoro', lane: 1 }]);
  assert.ok(waiting()[0].pid); assert.ok(Date.parse(waiting()[0].since));
  release(); await first;
  // The old waiter has not polled yet. A newcomer sees the free slot first.
  const later = runner.pass({ repo: 'memoro-cli', lane: 0 });
  await turns();
  assert.deepEqual(starts, ['a'], 'c must not take the free slot ahead of b');
  assert.deepEqual(waiting().map(item => item.name), ['goal:prog/b', 'goal:prog/c']);
  sleeps.shift()(); await second;
  sleeps.shift()(); await later;
  assert.deepEqual(starts, ['a', 'b', 'c']);
  assert.deepEqual(waiting(), []);
});

test('a total changed while the runner runs applies to the next slot', async () => {
  const f = goalFixture({ a: {}, b: {} });
  let total = 2;
  f.deps.laneCount = () => ({ lanes: total });
  const starts = [];
  let release = null;
  const held = new Promise((resolve) => { release = resolve; });
  f.answer = async (call) => { starts.push(call.env.MC_GOAL.split('/')[1]); await held; return okSession()(call); };
  f.deps.sleep = () => new Promise((resolve) => { setImmediate(resolve); });
  const runner = createRunner({ deps: f.deps });
  const first = runner.pass({ repo: 'memoro', lane: 0 });
  await turns(4);
  total = 1;
  const second = runner.pass({ repo: 'memoro', lane: 1 });
  await turns();
  assert.deepEqual(starts, ['a'], 'a lowered total holds the next start');
  assert.match(f.files['/w/runner/log/runner.log'], /goal:prog\/b: 1 of 1 sessions in flight on this machine — waiting for a lane/u);
  total = 2;
  await turns();
  assert.deepEqual(starts, ['a', 'b'], 'a raised total lets the waiting lane go');
  release();
  assert.equal((await first).ran, 1);
  assert.equal((await second).ran, 1);
});

/**
 * Another runner's sessions count against the total while its lane files exist:
 * after a handover the predecessor finishes what it holds, and the successor
 * must not start beside it past the cap. Its file going is the slot coming back.
 */
test('a live predecessor\'s sessions count against the total', async () => {
  const f = goalFixture({ a: {} }, { livePids: [7000] });
  f.files['/w/runner/current-memoro-cli.json'] = JSON.stringify({ name: 'z', step: null, pid: 7000, lane: 0 });
  f.deps.laneCount = () => ({ lanes: 1 });
  f.deps.sleep = () => new Promise((resolve) => { setImmediate(resolve); });
  const runner = createRunner({ deps: f.deps });
  const a = runner.pass({ repo: 'memoro', lane: 0 });
  await turns();
  assert.equal(f.calls.sessions.length, 0, 'the predecessor holds the one slot');
  assert.match(f.files['/w/runner/log/runner.log'], /goal:prog\/a: 1 of 1 sessions in flight on this machine — waiting for a lane/u);
  delete f.files['/w/runner/current-memoro-cli.json'];
  await turns();
  assert.equal(f.calls.sessions.length, 1, 'the slot came back when the predecessor\'s file went');
  assert.equal((await a).ran, 1);
});

/** A dead runner's lane file is swept by `stepsHeld` and counts for nothing. */
test('a dead runner\'s lane file does not count against the total', async () => {
  const f = goalFixture({ a: {} }, { livePids: [] });
  f.files['/w/runner/current-memoro-cli.json'] = JSON.stringify({ name: 'z', step: null, pid: 7001, lane: 0 });
  f.deps.laneCount = () => ({ lanes: 1 });
  f.deps.sleep = () => new Promise((resolve) => { setImmediate(resolve); });
  const runner = createRunner({ deps: f.deps });
  assert.equal((await runner.pass({ repo: 'memoro', lane: 0 })).ran, 1);
  assert.equal(f.calls.sessions.length, 1, 'the session started without waiting');
  assert.doesNotMatch(f.files['/w/runner/log/runner.log'], /waiting for a lane/u);
});

/**
 * A lane waiting for a slot when an UPDATE arrives starts nothing. The drain
 * is meant to end within one session's length: a lane that waited out
 * somebody else's session and then launched its own would make it two.
 */
test('a lane waiting for a slot gives the wait up on UPDATE, and starts no session', async () => {
  const f = goalFixture({ a: {}, b: {} });
  const starts = [];
  let release = null;
  const held = new Promise((resolve) => { release = resolve; });
  f.answer = async (call) => { starts.push(call.env.MC_GOAL.split('/')[1]); await held; return okSession()(call); };
  f.deps.sleep = () => new Promise((resolve) => { setImmediate(resolve); });
  f.deps.laneCount = () => ({ lanes: 1 });
  const runner = createRunner({ deps: f.deps });
  const first = runner.pass({ repo: 'memoro', lane: 0 });
  await turns(4);
  const second = runner.pass({ repo: 'memoro', lane: 1 });
  await turns();
  f.files['/w/runner/UPDATE'] = '';
  assert.equal((await second).ran, 0);
  release();
  await first;
  assert.deepEqual(starts, ['a'], 'the waiting lane never launched');
  assert.deepEqual(JSON.parse(f.files['/w/runner/waiting.json']).waiters, []);
  assert.match(f.files['/w/runner/log/runner.log'], /goal:prog\/b: UPDATE while waiting for a lane — starting no session, skip/u);
});

/**
 * UPDATE hands over at once (ruling 28), and the old runner takes no new
 * session from that moment: a goal that opens while it finishes is the
 * successor's. Before, the update drained — the handover waited for the quiet
 * moment, and every idle lane sat for the busy lane's whole session.
 */
test('runLoop: an UPDATE hands over at once — the old runner starts no session, finishes the one in flight, then exits', async () => {
  const f = goalFixture({ a: {} });
  const events = [];
  let ticks = 0;
  f.answer = async (call) => {
    const name = call.env.MC_GOAL.split('/')[1];
    events.push(`${name}: start`);
    if (name === 'a') {
      // Mid-session: an update is asked for, and a memoro-cli goal opens.
      // The idle lanes see both, and start nothing.
      f.files['/w/runner/UPDATE'] = '';
      f.files[`${GOALS}/x/GOAL.json`] = goalJson({ status: 'open', repos: ['memoro-cli'], title: 'x', goal: [] });
      f.files[`${GOALS}/x/LOG.md`] = '';
      f.dirs.add(`${GOALS}/x/memoro-cli`);
      // Let the other loops poll a few times.
      while (ticks < 6) await new Promise((resolve) => { setImmediate(resolve); });
    }
    events.push(`${name}: end`);
    return endsGoal(f)(call);
  };
  // A sleep that yields a macrotask, not a resolved promise: the polling
  // loops would otherwise spin in microtasks and starve the `setImmediate` the
  // session is waiting on.
  f.deps.sleep = () => new Promise((resolve) => { setImmediate(() => { ticks += 1; resolve(); }); });
  const handovers = [];
  f.deps.handOver = async ({ say }) => { handovers.push(events.slice()); say('update: handed over to pid 9001 — finishing 1 session(s) in flight, taking nothing new'); return { ok: true, pid: 9001 }; };
  assert.equal(await runLoop({ deps: f.deps }), 0);
  assert.equal(events.indexOf('x: start'), -1, `the old runner started a session after the update: ${events.join(', ')}`);
  assert.equal(handovers.length, 1, 'the update handed over once');
  assert.deepEqual(handovers[0], ['a: start'], 'the handover waited for the session in flight');
  assert.deepEqual(events, ['a: start', 'a: end']);
  assert.match(f.files['/w/runner/log/runner.log'], /handed over to pid 9001[\s\S]*goal:prog\/a: build done[\s\S]*every session pid 4242 held has ended — exiting/u);
});

/**
 * 2026-10-05: a drain said one line when it began and nothing again until the
 * handover 42 minutes later. After the handover the old runner says every ten
 * minutes what it still holds — one line for the runner, however many loops
 * are polling.
 */
test('runLoop: an old runner finishing a long session says what it holds every ten minutes, once for the runner', async () => {
  const f = goalFixture({ a: {} }, { livePids: [4242] });
  const t0 = new Date('2026-08-26T12:00:00Z').getTime();
  let clock = t0;
  f.deps.now = () => new Date(clock);
  // Each poll is half a minute on the clock, and a macrotask so the session
  // below gets its turn.
  f.deps.sleep = (ms) => new Promise((resolve) => { setImmediate(() => { clock += Math.min(ms, UPDATE_POLL_MS); resolve(); }); });
  f.answer = async (call) => {
    f.files['/w/runner/UPDATE'] = `${new Date(clock).toISOString()}\n`;
    const asked = clock;
    while (clock - asked < 15 * 60 * 1000) await new Promise((resolve) => { setImmediate(resolve); });
    return endsGoal(f)(call);
  };
  f.deps.handOver = async ({ say }) => { say('update: handed over to pid 9001 — this runner is done'); return { ok: true, pid: 9001 }; };
  assert.equal(await runLoop({ deps: f.deps }), 0);
  const log = f.files['/w/runner/log/runner.log'];
  const ticks = log.split('\n').filter((line) => line.includes(' still waiting on'));
  assert.equal(ticks.length, 1, `one line per ten minutes for the runner, not per loop:\n${ticks.join('\n')}`);
  assert.match(ticks[0], /update: pid 4242 still waiting on goal prog\/a \(memoro#1, [^)]+\)$/u);
  assert.match(log, /handed over to pid 9001[\s\S]*update: pid 4242 still waiting on goal prog\/a/u);
});

/**
 * 2026-10-07: a STOP written three seconds after a handover was read by every
 * lane but the one already in a step, and removed before that lane looked.
 * Eleven lanes and the chore loop had exited without a word; the runner ran
 * on for twenty minutes on one lane. STOP ends the runner: once a lane has
 * read it the run is stopping, whether or not the file is still there — and
 * every lane that leaves says so.
 */
test('runLoop: a STOP read by one lane and then removed still ends the runner, and each lane says it left', async () => {
  const f = goalFixture({ a: {} });
  // Three lanes: the first takes the only goal; the other two find nothing,
  // sleep, and read STOP when they look again.
  f.deps.laneCount = () => ({ lanes: 3 });
  f.answer = async (call) => {
    // While lane 1's session runs: STOP appears, lanes 2 and 3 and the chore
    // loop read it, and it is removed again before this session ends.
    f.files['/w/runner/STOP'] = '';
    await new Promise((resolve) => { setTimeout(resolve, 20); });
    delete f.files['/w/runner/STOP'];
    return okSession()(call);
  };
  assert.equal(await runLoop({ deps: f.deps }), 0);
  const log = f.files['/w/runner/log/runner.log'];
  assert.match(log, /lane 2: STOP — this lane exits; the runner still finishes goal:prog\/a/u, 'the lane that read STOP says so');
  assert.match(log, /lane 3: STOP — this lane exits/u);
  assert.match(log, /chores: STOP — exiting/u);
  assert.match(log, /runner exit on STOP/u, 'the runner exits although STOP is gone');
  assert.equal(f.calls.sessions.length, 1);
  assert.equal(f.files['/w/runner/runner.json'], undefined);
});

/**
 * The attach before a goal's session: in the goal's worktree, before the
 * session is launched. A failed attach is said, and the session runs anyway.
 */
test('a goal session attaches its worktree\'s dependencies once, before the session', async () => {
  const f = goalFixture({ c: {} });
  await createRunner({ deps: f.deps }).pass();
  assert.equal(f.calls.attached.length, 1);
  assert.equal(f.calls.attached[0].worktree, `${GOALS}/c/memoro`);
  assert.equal(f.calls.attached[0].sessionsBefore, 0, 'the attach came before the session was launched');
  assert.equal(f.calls.sessions.length, 1);
});

test('a failed attach is said, and the session still runs', async () => {
  const f = goalFixture({ c: {} }, { attach: { ok: false, state: 'failed', why: 'npm error boom' } });
  await createRunner({ deps: f.deps }).pass();
  assert.equal(f.calls.sessions.length, 1, 'the session is launched all the same');
  assert.match(f.files['/w/runner/log/runner.log'], /goal:prog\/c: dependencies could not be attached — npm error boom/u);
});

test('one live runner rereads provider priority for fresh build launches', async () => {
  const f = goalFixture({ flexible: {} });
  let priority = 'codex';
  f.deps.catalog = () => ({ ...structuredClone(TEST_CATALOG), providerPriority: priority,
    build: [TEST_CATALOG.build[0], { tool: 'codex', model: 'gpt-6-luna', effort: 'high' }],
  });
  f.deps.capacity.write(capacityWith({ claude: 0.1, codex: 0.9 }));
  const runner = createRunner({ deps: f.deps });
  await runner.pass({ repo: 'memoro' });
  assert.deepEqual([f.calls.sessions.at(-1).env.MC_TOOL, f.calls.sessions.at(-1).env.MC_MODEL], ['codex', 'gpt-6-luna']);
  priority = 'claude';
  await runner.pass({ repo: 'memoro' });
  assert.deepEqual([f.calls.sessions.at(-1).env.MC_TOOL, f.calls.sessions.at(-1).env.MC_MODEL], ['claude', 'opus']);
});

/** The `rate_limit_event` as it stood in `~/mc/runner/log/*.jsonl` on 2026-10-11. */
const WINDOWS_EVENT = JSON.stringify({
  type: 'rate_limit_event',
  rate_limit_info: {
    status: 'allowed_warning', resetsAt: 1792155600, rateLimitType: 'seven_day', utilization: 0.59,
    unifiedWindows: { five_hour: { utilization: 0.08, resetsAt: 1791721200 }, seven_day: { utilization: 0.59, resetsAt: 1792155600 } },
  },
});

test('a claude session whose stream carries the plan windows records them in the billing state', async () => {
  const f = goalFixture({ r: {} });
  const patches = [];
  f.deps.billing = { readMode: () => 'plan', readState: () => ({}), patchState: (patch) => { patches.push(patch); } };
  f.answer = (call) => {
    const answer = okSession({ type: 'result' })(call);
    return { ...answer, stdout: `${WINDOWS_EVENT}\n${answer.stdout}` };
  };
  await createRunner({ deps: f.deps }).pass();
  assert.equal(patches.length, 1);
  assert.equal(patches[0].plan.seven_day.utilization, 0.59);
  assert.equal(patches[0].plan.seven_day.resets_at, new Date(1792155600 * 1000).toISOString());
  assert.equal(patches[0].plan.five_hour.utilization, 0.08);
  assert.equal(patches[0].plan.seen, '2026-08-29T10:00:00Z');
  const claude = f.deps.capacity.read().providers.claude;
  assert.equal(claude.windows.seven_day?.fraction_used, 0.59, 'the stream windows reach the capacity snapshot too');
  assert.equal(claude.windows.five_hour?.fraction_used, 0.08);
  assert.doesNotMatch(f.files['/w/runner/log/runner.log'] || '', /capacity not recorded/u);
});

test('a codex session records no plan windows, and neither does a claude stream without them', async () => {
  for (const codex of [true, false]) {
    const f = goalFixture({ r: {} });
    // A catalog whose large class is codex alone routes the goal to codex.
    if (codex) f.deps.catalog = () => ({ ...TEST_CATALOG, build: [{ tool: 'codex', model: 'gpt-6.2-sol', effort: 'high' }] });
    if (codex) f.deps.capacity.write(capacityWith({ claude: 0.1, codex: 0.1 }));
    const patches = [];
    f.deps.billing = { readMode: () => 'plan', readState: () => ({}), patchState: (patch) => { patches.push(patch); } };
    f.answer = (call) => {
      const answer = okSession({ type: 'result' })(call);
      return codex ? { ...answer, stdout: `${WINDOWS_EVENT}\n${answer.stdout}` } : answer;
    };
    await createRunner({ deps: f.deps }).pass();
    assert.equal(f.calls.sessions.length, 1);
    assert.deepEqual(patches, [], codex ? 'codex' : 'no event');
  }
});

test('realDeps carries the billing files the runner reads and writes', () => {
  const deps = realDeps({});
  assert.equal(typeof deps.billing.readState, 'function');
  assert.equal(typeof deps.billing.patchState, 'function');
});

/** A runner on `mode`, its key reader stubbed and counted, its session capturing its options. */
function onBilling(mode, { key = { ok: true, key: 'sk-ant-test-key' }, stdout = '' } = {}) {
  const f = goalFixture({ r: {} });
  f.deps.billing = { readMode: () => mode, readState: () => ({}), patchState: () => {} };
  const reads = [];
  f.deps.creditKey = async () => { reads.push(1); return key; };
  const calls = [];
  f.answer = (call) => {
    calls.push({ call, current: JSON.parse(f.files['/w/runner/current-memoro.json']) });
    const answer = okSession({ type: 'result' })(call);
    return { ...answer, stdout: `${stdout}${answer.stdout}` };
  };
  return { f, reads, calls };
}

test('a full Claude plan launches through the gateway without exposing its key', async () => {
  const { f, reads, calls } = onBilling('plan');
  f.deps.capacity.read = () => capacityWith({ claude: 1 });
  await createRunner({ deps: f.deps }).pass();
  assert.equal(reads.length, 0, 'the runner never decrypts the key');
  const [{ call, current }] = calls;
  assert.equal(call.bin, process.execPath);
  assert.ok(call.args.some((arg) => arg.endsWith('/billing-gateway-session.js')));
  assert.deepEqual(call.args.slice(1, 5), ['--runner-admission', 'claude', 'opus', '/bin/claude']);
  assert.equal(call.env.ANTHROPIC_API_KEY, undefined);
  assert.equal(current.billing, 'credits');
  assert.doesNotMatch(JSON.stringify(f.files), /sk-ant-test-key/u);
});

test('an available plan launches directly and removes ambient provider keys', async () => {
  const { f, reads, calls } = onBilling('credits');
  f.deps.env = { ...f.deps.env, ANTHROPIC_API_KEY: 'from-the-runner' };
  await createRunner({ deps: f.deps }).pass();
  assert.equal(reads.length, 0);
  const [{ call, current }] = calls;
  assert.equal(call.bin, '/bin/claude');
  assert.equal('ANTHROPIC_API_KEY' in call.env, false);
  assert.deepEqual(call.unsetEnv, ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_API_KEY', 'OPENAI_API_KEY', 'MC_CODEX_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY']);
  assert.equal(current.billing, 'plan');
});

test('an agy goal session launches without the Gemini keys or its own dropped variable, and a Claude one keeps AGY_ADC_AUTH out of its drop list', async () => {
  const { f, calls } = onBilling('plan');
  f.deps.env = { ...f.deps.env, GEMINI_API_KEY: 'g-from-the-runner', GOOGLE_API_KEY: 'o-from-the-runner', AGY_ADC_AUTH: 'adc' };
  f.deps.catalog = () => ({ ...structuredClone(TEST_CATALOG), build: [{ tool: 'agy', model: 'gemini-4-argon-high', effort: 'high' }] });
  const launch = f.deps.launch;
  f.deps.launch = (tool) => (tool === 'agy' ? { ok: true, id: 'antigravity-cli', shortName: 'agy', adapter: agyAdapter, spec: { bin: '/bin/agy' } } : launch(tool));
  await createRunner({ deps: f.deps }).pass();
  const [{ call }] = calls;
  assert.equal(call.bin, '/bin/agy');
  for (const name of ['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'AGY_ADC_AUTH']) {
    assert.equal(name in call.env, false, `${name} is not in the child's environment`);
    assert.ok(call.unsetEnv.includes(name), `${name} is unset at the launch`);
  }

  const other = onBilling('plan');
  other.f.deps.env = { ...other.f.deps.env, AGY_ADC_AUTH: 'adc' };
  await createRunner({ deps: other.f.deps }).pass();
  assert.equal(other.calls[0].call.unsetEnv.includes('AGY_ADC_AUTH'), false, 'another tool\'s launch drops only its own');
});

test('a full Codex plan uses the same gateway route', async () => {
  const { f, calls } = onBilling('plan');
  f.deps.catalog = () => ({ ...TEST_CATALOG, build: [{ tool: 'codex', model: 'gpt-6.2-sol', effort: 'high' }] });
  f.deps.capacity.read = () => capacityWith({ codex: 1 });
  await createRunner({ deps: f.deps }).pass();
  assert.equal(calls[0].call.bin, process.execPath);
  assert.ok(calls[0].call.args.includes('codex'));
  assert.equal(calls[0].current.billing, 'credits');
  assert.equal(calls[0].call.env.OPENAI_API_KEY, undefined);
});

/**
 * A runner on `mode` whose billing state is held in memory and patched the
 * way `patchBillingState` does, its first session ending on `first`, every
 * later one ending well.
 */
function onRefusal(mode, first, { state = {} } = {}) {
  const f = goalFixture({ r: {} });
  const billing = { plan: {}, credits: {}, ...state };
  f.deps.billing = {
    readMode: () => mode,
    readState: () => billing,
    patchState: (patch) => { billing.plan = { ...billing.plan, ...(patch.plan || {}) }; billing.credits = { ...billing.credits, ...(patch.credits || {}) }; },
  };
  f.deps.creditKey = async () => ({ ok: true, key: 'sk-ant-test-key' });
  const slept = [];
  f.deps.sleep = async (ms) => { slept.push(ms); };
  const calls = [];
  f.answer = (call) => {
    calls.push({ call });
    return calls.length === 1 ? first(call) : okSession({ type: 'result' })(call);
  };
  return { f, billing, slept, calls };
}

/** A session the API ended: an error result with the API's own words. */
const apiEndedSession = (result, extra = {}) => () => ({ status: 0, stdout: JSON.stringify({ type: 'result', subtype: 'success', is_error: true, num_turns: 44, session_id: 'sid-1', terminal_reason: 'api_error', result, usage: { input_tokens: 5, output_tokens: 6, cache_read_input_tokens: 7, cache_creation_input_tokens: 8 }, ...extra }), stderr: '', timedOut: false });

/** An API-ended session as a stream: its init line, then the result. */
const streamed = (ended) => (call) => {
  const answer = ended(call);
  return { ...answer, stdout: `${JSON.stringify({ type: 'system', subtype: 'init', session_id: 'sid-1' })}\n${answer.stdout}\n` };
};
const REFUSED_429 = streamed(apiEndedSession("You've hit your 5-hour limit · resets 3pm (UTC)", { api_error_status: 429 }));
const CREDIT_LOW = streamed(apiEndedSession('Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.', { api_error_status: 400 }));

test('a plan refusal is recorded and hands the next launch to the API reserve', async () => {
  const { f, billing, slept, calls } = onRefusal('plan', REFUSED_429);
  await createRunner({ deps: f.deps }).pass();
  assert.equal(billing.plan.refused_until, '2026-08-29T15:00:00.000Z');
  assert.equal(f.deps.capacity.read().providers.claude.refusal_until, '2026-08-29T15:00:00.000Z', 'the refusal reaches the capacity snapshot the chooser reads');
  assert.doesNotMatch(f.files['/w/runner/log/runner.log'] || '', /capacity not recorded/u);
  assert.equal(calls.length, 1, 'the refused session is not relaunched: the goal is picked again');
  assert.deepEqual(slept, [], 'no lane sleeps on it');
  const r = await createRunner({ deps: f.deps }).pass();
  assert.equal(r.ran, 1);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].call.bin, process.execPath, 'the next launch goes through the gateway, on the API reserve');
});

test('a session refusal records its cause: a quota as quota, a refused login as login', async () => {
  const quota = onRefusal('plan', REFUSED_429);
  await createRunner({ deps: quota.f.deps }).pass();
  assert.equal(quota.f.deps.capacity.read().providers.claude.refusal_cause, 'quota');
  assert.equal(quota.f.deps.capacity.read().providers.claude.refusal_since, quota.f.deps.now().toISOString(), 'first seen when it was read');
  const login = onRefusal('plan', streamed(apiEndedSession('Not logged in · Please run /login', { api_error_status: null, num_turns: 1 })));
  await createRunner({ deps: login.f.deps }).pass();
  assert.ok(login.f.deps.capacity.read().providers.claude.refusal_until);
  assert.equal(login.f.deps.capacity.read().providers.claude.refusal_cause, 'login');
});

test('an API credit refusal is recorded without exposing the key', async () => {
  const { f, billing, calls } = onRefusal('credits', CREDIT_LOW);
  f.deps.capacity.read = () => capacityWith({ claude: 1 });
  await createRunner({ deps: f.deps }).pass();
  assert.equal(calls[0].call.bin, process.execPath);
  assert.equal(calls[0].call.env.ANTHROPIC_API_KEY, undefined);
  assert.equal(billing.credits.why, 'credit balance too low');
  assert.doesNotMatch(JSON.stringify(f.files), /sk-ant-test-key/u);
});

test('a repair-owned order admits neither goal delivery nor planning even with an ordinary ready state', async () => {
  const f = goalFixture({ build: {}, plan: { stage: 'draft' } });
  const record = {
    schema: 'mc-programme', version: 2, horizon: null, end: 'An existing command works again.',
    state: 'ready', created: '2026-08-28T10:00:00Z', created_by: 'repair',
    repair: { sources: [{ kind: 'proposal', path: '/w/proposal.md', key: 'a'.repeat(64), digest: 'b'.repeat(64) }] },
  };
  f.files['/w/programs/prog/PROGRAMME.json'] = JSON.stringify(record);
  f.files['/w/programs/prog/README.md'] = '## Parts\n\n### Part 1 — Restore the command\n';
  const result = await createRunner({ deps: f.deps }).pass({ repo: 'memoro' });
  assert.equal(result.ran, 0);
  assert.deepEqual(f.calls.sessions, []);
  assert.equal(where(f, 'build'), 'build · ready');
});

test('a lane with no runnable step starts the oldest open goal', async () => {
  const f = goalFixture({
    newer: { log: goalLog('2026-08-20T10:00Z', '2026-08-28T10:00Z') },
    older: { log: goalLog('2026-08-27T10:00Z') },
  });
  f.answer = logsItself(f, 'older');
  const runner = createRunner({ deps: f.deps });

  const r = await runner.pass({ repo: 'memoro', lane: 1, tag: 'memoro#2' });

  assert.equal(r.ran, 1);
  assert.equal(r.name, 'goal:prog/older');
  assert.equal(r.step, null);
  const [call] = f.calls.sessions;
  assert.equal(f.calls.sessions.length, 1);
  assert.equal(call.cwd, `${GOALS}/older/memoro`);
  assert.equal(call.env.MC_ROLE, 'build-session:goal');
  assert.equal(call.env.MC_HEADLESS, '1', 'a goal session is headless: the hook refuses Martin\'s acts');
  assert.equal(call.env.MC_PROGRAMME, 'prog');
  assert.equal(call.env.MC_GOAL, 'prog/older');
  assert.equal(call.env.MC_REPO, 'memoro');
  assert.equal(call.env.MC_WORKAREA, `${GOALS}/older/memoro`);
  assert.equal(call.env.MC_TOOL, 'claude');
  assert.ok(call.env.MC_MODEL);
  assert.ok(call.env.MC_SCRATCH.startsWith('/w/runner/scratch/goal-prog-older-'));
  assert.equal('MC_STEP' in call.env, false);
  assert.equal('MC_PROJECT' in call.env, false);
  assert.match(call.prompt, /`\/w\/programs\/prog\/goals\/older`/u);
  assert.match(call.prompt, /`goal\/older`/u);
  // The brief is the goal as `mc goal show` renders it (`renderGoalText`).
  assert.match(call.prompt, /The goal, as `mc goal show` renders it:\n\n# older\n\nGOAL\n  none yet\n/u);
  assert.match(call.prompt, /\nCRITERIA 0\/1\n  1 ✗ it works\n      check: a test$/u);
  assert.equal(call.prompt.split('\n\n')[0].includes('\n'), false, 'where the goal is, in one paragraph, before the brief');
  assert.match(call.args.join('\n'), /ROLE build-session:goal/u);

  // Its current file stood for as long as the session did, and is gone.
  const during = JSON.parse(f.duringSession[0]['/w/runner/current-memoro-1.json']);
  assert.equal(during.name, 'goal:prog/older');
  assert.equal(during.step, null);
  assert.equal(during.kind, 'build');
  assert.equal(during.variant, 'goal');
  assert.equal('/w/runner/current-memoro-1.json' in f.files, false);

  const [row] = runRows(f.files);
  assert.equal(row.name, 'goal:prog/older');
  assert.equal(row.kind, 'build-goal');
  assert.equal(row.class, 'build');
  assert.equal(row.note, 'success');
  assert.deepEqual(Object.keys(f.files).filter((path) => path.startsWith('/w/runner/projects/')), [], 'nothing in the register');
});

test('the runner starts no project step: a lane beside a ready step takes the goal, and with none starts nothing', async () => {
  const f = goalFixture({ waiting: { log: goalLog('2026-08-27T10:00Z') } }, { plans: { memoro: { alpha: ready } } });
  f.answer = logsItself(f, 'waiting');
  const runner = createRunner({ deps: f.deps });
  const r = await runner.pass({ repo: 'memoro' });
  assert.equal(r.name, 'goal:prog/waiting');
  assert.equal(f.calls.sessions.length, 1);
  assert.equal(f.calls.sessions[0].cwd, `${GOALS}/waiting/memoro`);
  assert.equal('MC_STEP' in f.calls.sessions[0].env, false);

  const alone = fixture({ plans: { memoro: { alpha: ready } }, session: okSession() });
  const none = await createRunner({ deps: alone.deps }).pass({ repo: 'memoro' });
  assert.equal(none.ran, 0);
  assert.equal(alone.calls.sessions.length, 0, 'a ready step is never started');
});

test('a goal of another repository is not this lane\'s', async () => {
  const f = goalFixture({ theirs: { repos: 'memoro-cli, memoro' } });
  const r = await createRunner({ deps: f.deps }).pass({ repo: 'memoro' });
  assert.equal(r.ran, 0);
  assert.equal(f.calls.sessions.length, 0);
});

test('a goal with a current file is not started twice', async () => {
  const f = goalFixture({ busy: {}, free: { log: goalLog('2026-08-28T10:00Z') } });
  f.files['/w/runner/current-memoro-1.json'] = JSON.stringify({ name: 'goal:prog/busy', step: null, pid: 4242 });
  f.answer = logsItself(f, 'free');
  const runner = createRunner({ deps: f.deps });

  assert.equal((await runner.pass({ repo: 'memoro' })).name, 'goal:prog/free');

  delete f.files[`${GOALS}/free/GOAL.json`];
  const r = await runner.pass({ repo: 'memoro' });
  assert.equal(r.ran, 0, 'one goal left, and it is running: nothing to start');
  assert.deepEqual(f.calls.sessions.map((call) => call.env.MC_GOAL ?? null), ['prog/free'], 'busy never gets another goal session');
});

test('two lanes picking in one moment do not start one goal twice', async () => {
  const f = goalFixture({ only: {} });
  let open = null;
  f.answer = logsItself(f, 'only', () => new Promise((resolve) => { open = () => resolve(okSession()()); }));
  const runner = createRunner({ deps: f.deps });
  const first = runner.pass({ repo: 'memoro', lane: 0 });
  const second = await runner.pass({ repo: 'memoro', lane: 1 });
  assert.equal(second.ran, 0);
  for (let wait = 0; !open && wait < 50; wait += 1) await new Promise((resolve) => { setImmediate(resolve); });
  open();
  assert.equal((await first).ran, 1);
  assert.equal(f.calls.sessions.length, 1);
});

test('three build sessions without a log entry leave the goal in build for Martin', async () => {
  const f = goalFixture({ mute: { log: goalLog('2026-08-20T10:00Z') } });
  f.answer = () => ({ status: 1, stdout: '', stderr: '', timedOut: false });
  const runner = createRunner({ deps: f.deps });
  const entries = () => parseLog(f.files[`${GOALS}/mute/LOG.md`]);
  const where = () => ['stage', 'status'].map((key) => goalField(f.files[`${GOALS}/mute/GOAL.json`], key)).join(' · ');

  await runner.pass({ repo: 'memoro' });
  assert.equal(entries().length, 2);
  assert.deepEqual([entries()[1].tool, entries()[1].stage, entries()[1].status], ['runner', 'build', 'ready']);
  assert.match(entries()[1].comment, /^session ended without a log entry \(exit 1, 0 s\)$/u);
  assert.equal(where(), 'build · ready');
  assert.match(runRows(f.files)[0].note, /,no-log$/u);

  await runner.pass({ repo: 'memoro' });
  assert.equal(where(), 'build · ready', 'two are not three');
  await runner.pass({ repo: 'memoro' });
  assert.equal(where(), 'build · Martin');
  assert.match(entries().at(-1).comment, /^three sessions ended without a word — see the logs under runner\/log$/u);

  assert.equal((await runner.pass({ repo: 'memoro' })).ran, 0);
  assert.equal(f.calls.sessions.length, 3);
  assert.equal(runRows(f.files).length, 3);
});

/* ------------------------------------------------ build sessions without progress (the runner's stop) */

/**
 * A goal `stuck` in build whose worktree HEAD the test moves: `f.heads.stuck` is what `rev-parse HEAD` answers there,
 * `f.headsUnreadable` makes it fail. A build session is `builds(f, { commit, meet })`: it says its piece with a Next,
 * and commits (moves HEAD) or meets the criterion when told to.
 */
function noProgressFixture(repo = 'memoro') {
  const f = goalFixture({ stuck: { log: goalLog('2026-08-20T10:00Z'), repos: repo } });
  f.heads = { stuck: 0 };
  f.headsUnreadable = false;
  const git = f.deps.git;
  f.deps.git = (cwd, args) => {
    if (cwd === `${GOALS}/stuck/${repo}` && args.join(' ') === 'rev-parse HEAD') {
      return f.headsUnreadable ? { ok: false, stdout: '', stderr: 'fatal: not a git repository' } : { ok: true, stdout: `head-${f.heads.stuck}\n` };
    }
    return git(cwd, args);
  };
  return f;
}
const builds = (f, { commit = false, meet = false, inner = okSession() } = {}) => (call) => {
  if (commit) f.heads.stuck += 1;
  if (meet) f.files[`${GOALS}/stuck/GOAL.json`] = withGoal(f.files[`${GOALS}/stuck/GOAL.json`], { success_criteria: [{ criterion: 'it works', check: 'a test', met: true }] });
  f.files[`${GOALS}/stuck/LOG.md`] = `${f.files[`${GOALS}/stuck/LOG.md`]}\n## 2026-08-29T10:00Z · claude opus · build · ready\n\nDone: arbete\nNext: next ${f.calls.sessions.length}\n`;
  return inner(call);
};
const silentSession = () => ({ status: 1, stdout: '', stderr: '', timedOut: false });
const stuckEntries = (f) => parseLog(f.files[`${GOALS}/stuck/LOG.md`]);
const stuckWhere = (f) => ['stage', 'status'].map((key) => goalField(f.files[`${GOALS}/stuck/GOAL.json`], key)).join(' · ');
const stuckPass = async (f, answer, repo = 'memoro') => { f.answer = answer; return createRunner({ deps: f.deps }).pass({ repo }); };
const noProgressEntries = (f) => stuckEntries(f).filter((entry) => entry.tool === 'runner' && /^no progress this session/u.test(entry.comment));

test('three build sessions that meet nothing and commit nothing stop the goal with one entry the desk reads, and no fourth starts', async () => {
  const f = noProgressFixture();
  for (const n of [1, 2]) {
    await stuckPass(f, builds(f));
    assert.equal(stuckWhere(f), 'build · ready');
    assert.equal(noProgressEntries(f).length, n);
  }
  assert.match(noProgressEntries(f)[1].comment, /^no progress this session \(2 of 3\): met 0 of 1 criteria, heads memoro head-0 unchanged$/u);
  await stuckPass(f, builds(f));
  assert.equal(stuckWhere(f), 'build · Martin');
  const stop = stuckEntries(f).at(-1);
  assert.deepEqual([stop.tool, stop.stage, stop.status], ['runner', 'build', 'Martin']);
  assert.equal(noProgressEntries(f).length, 2, 'the third is the stop, not another no-progress entry');
  assert.deepEqual(stop.comment.split('\n'), [
    'no progress: three build sessions in a row met no criterion and committed nothing',
    'Heads: memoro head-0',
    'Criteria: met 0 of 1 criteria',
    'Last Next: next 3',
  ]);
  const before = f.calls.sessions.length;
  assert.equal((await stuckPass(f, builds(f))).ran, 0, 'a goal that reads Martin is not picked');
  assert.equal(f.calls.sessions.length, before, 'no fourth session');
  // Every entry of this log shares one minute with the stop: the desk still reads the stop's line.
  assert.equal(stuckEntries(f).filter((entry) => entry.at === stop.at).length > 1, true, 'the stop shares its minute with another entry');
  const item = { kind: 'goal', reference: 'prog/stuck', source_at: stop.at };
  assert.equal(deskItemQuestion(item, { home: '/w/programs', read: (path) => f.files[path] ?? null }), 'no progress: three build sessions in a row met no criterion and committed nothing');
});

test('a session that commits or meets a criterion, and any change of stage or status, starts the no-progress count again', async () => {
  // Two goals, each under the five-session cap (BUILD_SESSION_LIMIT): one commits, one meets a criterion.
  const f = noProgressFixture();
  await stuckPass(f, builds(f));
  await stuckPass(f, builds(f));
  await stuckPass(f, builds(f, { commit: true }));
  assert.equal(stuckEntries(f).at(-1).tool, 'runner');
  assert.match(stuckEntries(f).at(-1).comment, /^progress again: met 0 of 1 criteria \(0 before\), heads memoro head-1 /u);
  await stuckPass(f, builds(f));
  assert.match(stuckEntries(f).at(-1).comment, /^no progress this session \(1 of 3\)/u);
  const g = noProgressFixture();
  await stuckPass(g, builds(g));
  await stuckPass(g, builds(g, { meet: true }));
  assert.match(stuckEntries(g).at(-1).comment, /^progress again: met 1 of 1 criteria \(0 before\)/u);
  await stuckPass(g, builds(g));
  await stuckPass(g, builds(g));
  assert.equal(stuckWhere(g), 'build · ready', 'two since the last progress are not three');
  // A change of status between them starts it again: Martin, then ready, by a person.
  g.files[`${GOALS}/stuck/LOG.md`] += '\n## 2026-08-29T10:00Z · person · build · Martin\n\nComment: looked at it\n\n## 2026-08-29T10:00Z · person · build · ready\n\nComment: amended\n';
  await stuckPass(g, builds(g));
  await stuckPass(g, builds(g));
  assert.equal(stuckWhere(g), 'build · ready');
  assert.equal(noProgressEntries(g).length, 5);
  await stuckPass(g, builds(g));
  assert.equal(stuckWhere(g), 'build · Martin', 'the third since the last change stops it');
  assert.match(stuckEntries(g).at(-1).comment, /^no progress: three build sessions in a row/u);
});

test('the fifth build session stops a goal that commits every time, and the desk setting it ready starts the count again', async () => {
  const f = noProgressFixture();
  for (const n of [1, 2, 3, 4]) {
    await stuckPass(f, builds(f, { commit: true }));
    assert.equal(stuckWhere(f), 'build · ready');
    assert.equal(stuckEntries(f).at(-1).comment, `build session (${n} of 5): met 0 of 1 criteria, heads memoro head-${n}`);
  }
  await stuckPass(f, builds(f, { commit: true }));
  assert.equal(stuckWhere(f), 'build · Martin');
  const stop = stuckEntries(f).at(-1);
  assert.deepEqual([stop.tool, stop.stage, stop.status], ['runner', 'build', 'Martin']);
  assert.deepEqual(stop.comment.split('\n'), [
    'no progress: five build sessions without the goal leaving build',
    'Heads: memoro head-5',
    'Criteria: met 0 of 1 criteria',
    'Last Next: next 5',
  ]);
  const before = f.calls.sessions.length;
  assert.equal((await stuckPass(f, builds(f, { commit: true }))).ran, 0, 'no sixth session');
  assert.equal(f.calls.sessions.length, before);
  const item = { kind: 'goal', reference: 'prog/stuck', source_at: stop.at };
  assert.equal(deskItemQuestion(item, { home: '/w/programs', read: (path) => f.files[path] ?? null }), 'no progress: five build sessions without the goal leaving build');
  f.files[`${GOALS}/stuck/LOG.md`] += '\n## 2026-08-29T10:00Z · claude opus · build · ready · by decision\n\nComment: amended\n';
  f.files[`${GOALS}/stuck/GOAL.json`] = withGoal(f.files[`${GOALS}/stuck/GOAL.json`], { status: 'ready' });
  await stuckPass(f, builds(f, { commit: true }));
  assert.equal(stuckWhere(f), 'build · ready');
  assert.match(stuckEntries(f).at(-1).comment, /^build session \(1 of 5\)/u);
});

test('sessions without a log entry are skipped by the no-progress count, and the no-progress entries are skipped by the three-silent rule', async () => {
  const f = noProgressFixture();
  await stuckPass(f, builds(f));
  await stuckPass(f, silentSession);
  await stuckPass(f, builds(f));
  await stuckPass(f, silentSession);
  assert.equal(stuckWhere(f), 'build · ready', 'two no-progress sessions with a silent one between are not three');
  await stuckPass(f, builds(f));
  assert.equal(stuckWhere(f), 'build · Martin', 'no-progress, silent, no-progress, silent, no-progress stops it');

  const g = noProgressFixture();
  await stuckPass(g, builds(g));
  await stuckPass(g, silentSession);
  await stuckPass(g, silentSession);
  assert.equal(stuckWhere(g), 'build · ready', 'a no-progress session followed by two silent ones does not stop');
  await stuckPass(g, silentSession);
  assert.equal(stuckWhere(g), 'build · Martin', 'three silent sessions with nothing between still stop');
});

/* ------------------------------------------------ a model that declines the work (passed by, not briefed) */

/** The stuck goal on a build list of two usable candidates, claude:opus first. A pass rewrites capacity as a session may spend it. */
function declineFixture() {
  const f = noProgressFixture();
  f.deps.catalog = () => ({ ...structuredClone(TEST_CATALOG), providerPriority: 'claude',
    build: [TEST_CATALOG.build[0], { tool: 'codex', model: 'gpt-6-luna', effort: 'high' }],
  });
  f.pass = async (answer) => { f.deps.capacity.write(capacityWith({ claude: 0.1, codex: 0.9 })); return stuckPass(f, answer); };
  f.launched = () => { const { env } = f.calls.sessions.at(-1); return `${env.MC_TOOL}:${env.MC_MODEL}`; };
  return f;
}
/** A build session that judges the work beyond itself: one entry beginning `declined:`, nothing committed, nothing met. */
const declines = (f) => (call) => {
  f.files[`${GOALS}/stuck/LOG.md`] += `\n## 2026-08-29T10:00Z · ${call.env.MC_TOOL} ${call.env.MC_MODEL} · build · ready\n\nComment: declined: the migration needs more than I can hold\n`;
  return okSession()(call);
};
const declineEntries = (f) => stuckEntries(f).filter((entry) => entry.tool === 'runner' && / declined the work — /u.test(entry.comment));
const countsOf = (f) => ({ streak: noProgressStreak(stuckEntries(f)), sessions: buildSessionCount(stuckEntries(f)) });

test('a build that declines leaves both counts as they were, the runner says so, and the next build launches on another candidate', async () => {
  const f = declineFixture();
  await f.pass(builds(f));
  assert.equal(f.launched(), 'claude:opus');
  const counts = countsOf(f);
  assert.deepEqual(counts, { streak: 1, sessions: 1 });
  await f.pass(declines(f));
  assert.equal(f.launched(), 'claude:opus');
  assert.equal(stuckWhere(f), 'build · ready');
  const entry = stuckEntries(f).at(-1);
  assert.deepEqual([entry.tool, entry.stage, entry.status], ['runner', 'build', 'ready']);
  assert.equal(entry.comment.split('\n')[0], 'claude:opus declined the work — the next build goes to another model');
  assert.deepEqual(countsOf(f), counts, 'the declining session counts toward neither stop');
  assert.equal(noProgressEntries(f).length, 1, 'no no-progress entry for the decline');
  await f.pass(builds(f));
  assert.equal(f.launched(), 'codex:gpt-6-luna', 'the next build passes the declined model by');
  assert.match(stuckEntries(f).at(-1).comment, /^no progress this session \(2 of 3\)/u, 'the count goes on from before the decline');
  await f.pass(builds(f));
  assert.equal(f.launched(), 'codex:gpt-6-luna', 'still passed by while the text holds');
  assert.equal(stuckWhere(f), 'build · Martin', 'three no-progress builds stop it, the decline between them not one of them');
  assert.match(stuckEntries(f).at(-1).comment, /^no progress: three build sessions in a row/u);
});

test('with every build candidate declined the goal stops with the no-progress entry the decision pass reads, and launches nothing', async () => {
  const f = declineFixture();
  await f.pass(declines(f));
  await f.pass(declines(f));
  assert.deepEqual(f.calls.sessions.map(({ env }) => `${env.MC_TOOL}:${env.MC_MODEL}`), ['claude:opus', 'codex:gpt-6-luna']);
  assert.equal(stuckWhere(f), 'build · ready', 'the second decline is answered like the first');
  assert.deepEqual(countsOf(f), { streak: 0, sessions: 0 });
  const before = f.calls.sessions.length;
  const pass = await f.pass(declines(f));
  assert.equal(pass.ran, 0);
  assert.equal(f.calls.sessions.length, before, 'no session on a model that declined');
  assert.equal(stuckWhere(f), 'build · Martin');
  const stop = stuckEntries(f).at(-1);
  assert.deepEqual([stop.tool, stop.stage, stop.status], ['runner', 'build', 'Martin']);
  assert.equal(stop.comment, 'no progress: every build model declined — claude:opus, codex:gpt-6-luna');
  const item = { kind: 'goal', reference: 'prog/stuck', source_at: stop.at };
  assert.equal(deskItemQuestion(item, { home: '/w/programs', read: (path) => f.files[path] ?? null }), stop.comment);
});

// Fault protected: a decline, a defect or the runner's own move is charged to the round at the desk, which stops before it has begun.
test('the round at the desk starts its counts anew: a model that declined the build is asked again, and neither the build\'s last session nor the runner\'s move is one of the round\'s', async () => {
  const f = declineFixture();
  await f.pass(declines(f));
  await f.pass((call) => {
    f.files[`${GOALS}/stuck/LOG.md`] += '\n## 2026-08-29T11:00Z · codex gpt-6-luna · desk · ready · by build\n\nComment: goal defect: Solution — it names a sheet the app does not have\n';
    f.files[`${GOALS}/stuck/GOAL.json`] = withGoal(f.files[`${GOALS}/stuck/GOAL.json`], { stage: 'desk', status: 'ready' });
    return okSession()(call);
  });
  assert.equal(stuckWhere(f), 'desk · ready');
  assert.equal(buildSessionCount(stuckEntries(f), 'desk'), 0, 'the build that reported it is no session of the round');
  f.deps.catalog = () => ({ ...structuredClone(TEST_CATALOG), providerPriority: 'claude', finish: [TEST_CATALOG.build[0]] });
  await f.pass(silentSession);
  assert.deepEqual([f.calls.sessions.at(-1).env.MC_ROLE, f.launched()], ['desk-round', 'claude:opus']);

  const g = goalFixture({ mute: { stage: 'finish', log: goalLog('2026-08-20T10:00Z') } });
  g.answer = () => ({ status: 1, stdout: '', stderr: '', timedOut: false });
  const runner = createRunner({ deps: g.deps });
  const where = () => ['stage', 'status'].map((key) => goalField(g.files[`${GOALS}/mute/GOAL.json`], key)).join(' · ');
  for (const [n, stands] of [[1, 'desk · ready'], [2, 'desk · ready'], [3, 'desk · Martin']]) { await runner.pass({ repo: 'memoro' }); assert.equal(where(), stands, `silent session ${n}`); }
});

test('an amended goal text makes a declined model eligible again; meeting a criterion does not', async () => {
  const f = declineFixture();
  await f.pass(declines(f));
  f.files[`${GOALS}/stuck/GOAL.json`] = withGoal(f.files[`${GOALS}/stuck/GOAL.json`], { success_criteria: [{ criterion: 'it works', check: 'a test', met: true }] });
  await f.pass(builds(f));
  assert.equal(f.launched(), 'codex:gpt-6-luna', 'a criterion met is no change of the text');
  f.files[`${GOALS}/stuck/GOAL.json`] = withGoal(f.files[`${GOALS}/stuck/GOAL.json`], { title: 'Make the goal plain, in two steps' });
  await f.pass(builds(f));
  assert.equal(f.launched(), 'claude:opus', 'the text changed since the decline');
  assert.equal(declineEntries(f).length, 1);
});

test('a quota or offline ending and a HEAD that cannot be read are not counted, and do not start the count again', async () => {
  const f = noProgressFixture();
  let clock = Date.parse('2026-11-07T12:00:00Z');
  f.deps.now = () => new Date(clock);
  const pass = async (answer) => { clock += 3_600_000; f.deps.capacity.write(capacityWith({ claude: 0.1 })); return stuckPass(f, answer); };
  await pass(builds(f));
  await pass(builds(f));
  const runnerEntries = () => stuckEntries(f).filter((entry) => entry.tool === 'runner').length;
  const had = runnerEntries();
  await pass(builds(f, { inner: REFUSED_429 }));
  assert.equal(runnerEntries(), had, 'a quota ending writes no runner entry');
  await pass(builds(f, { inner: UNREACHABLE }));
  assert.equal(runnerEntries(), had, 'an offline ending writes no runner entry');
  f.headsUnreadable = true;
  await pass(builds(f));
  assert.equal(stuckWhere(f), 'build · ready');
  assert.match(stuckEntries(f).at(-1).comment, /^session not counted for progress: HEAD of memoro cannot be read \(fatal: not a git repository\)$/u);
  assert.equal(noProgressEntries(f).length, 2);
  f.headsUnreadable = false;
  await pass(builds(f));
  assert.equal(stuckWhere(f), 'build · Martin', 'the third counted session stops it: none of those between was counted or started the count');
});

/* ------------------------------------------------ a session without progress during a main-red repair (the wait) */

/** The repository these follow: its main is repaired, as memoro's is not. */
const FOLLOWED = 'memoro-cli';
/** `~/mc/runner/main-mend/memoro-cli.json` of the fixture: the rows `state` names, by `id`. */
const mendRows = (f, rows) => { f.files[`/w/runner/main-mend/${FOLLOWED}.json`] = JSON.stringify({ version: 1, entries: rows.map(([id, state]) => ({ id, state, repo: FOLLOWED, file: 'tests/red.test.js', branch: `main-red/${id}`, owner: `main-red:${id}`, base: 'main-head', worktree: null, pr: null })) }); };
/** The runner's wait entry a session without progress during a repair leaves (`afterBuild`), as LOG.md holds it. */
const waitLog = (ids = 'm1') => `\n## 2026-08-29T10:00Z · runner · build · ready\n\nComment: session not counted for progress: main-red repair unfinished in ${FOLLOWED} (${ids}) — no session starts on this goal until it has ended\n`;
/** The runner's lines about the hold on `stuck`, the way `say` writes them to runner.log. */
const holdSaid = (f) => (f.files['/w/runner/log/runner.log'] ?? '').split('\n').filter((line) => /stuck: waits for main's repair/u.test(line)).length;

test('a build session without progress during a main-red repair is not counted, even at two, and the goal waits for the repair', async () => {
  const f = noProgressFixture(FOLLOWED);
  await stuckPass(f, builds(f), FOLLOWED);
  await stuckPass(f, builds(f), FOLLOWED);
  assert.equal(noProgressEntries(f).length, 2);
  mendRows(f, [['m1', 'published']]);
  await stuckPass(f, builds(f), FOLLOWED);
  assert.equal(stuckWhere(f), 'build · ready', 'two no-progress sessions and one during the repair are not three');
  assert.equal(noProgressEntries(f).length, 2, 'the session during the repair writes no no-progress entry');
  const wait = stuckEntries(f).at(-1);
  assert.deepEqual([wait.tool, wait.stage, wait.status], ['runner', 'build', 'ready']);
  assert.equal(wait.comment, 'session not counted for progress: main-red repair unfinished in memoro-cli (m1) — no session starts on this goal until it has ended');
  assert.equal((await stuckPass(f, builds(f), FOLLOWED)).ran, 0, 'the goal is held while the repair stays published');
});

test('a goal that waits for a main-red repair is not offered while the repair is queued or published, says so once, and is offered again when it ends', async () => {
  const f = noProgressFixture(FOLLOWED);
  f.files[`${GOALS}/stuck/LOG.md`] += waitLog();
  mendRows(f, [['m1', 'published']]);
  // One runner, as the daemon is: its hold is said once per goal while it lasts.
  const runner = createRunner({ deps: f.deps });
  assert.ok(!runner.nextWork(), 'no pick while the repair is published');
  f.answer = builds(f);
  assert.equal((await runner.pass({ repo: FOLLOWED })).ran, 0, 'no session starts on the goal');
  assert.equal(f.calls.sessions.length, 0);
  assert.equal(holdSaid(f), 1, 'the hold is said once while it lasts');

  mendRows(f, [['m1', 'queued']]);
  const mend = runner.nextWork();
  assert.equal(mend.kind, 'mend', 'the queued repair is the pick itself');
  assert.ok(!runner.nextWork({ passed: new Set([mend.name]) }), 'no pick for the goal while the repair is queued');
  assert.equal(holdSaid(f), 1, 'the same repair, still held: not said again');

  for (const state of ['landed', 'dropped', 'Martin']) {
    mendRows(f, [['m1', state]]);
    const pick = createRunner({ deps: f.deps }).nextWork();
    assert.equal(pick.kind, 'build', `${state}: the goal is offered again`);
    assert.match(pick.name, /stuck$/u);
  }
  assert.equal(holdSaid(f), 1, 'released, nothing is said');
});

test('a goal whose last entry is not the main-red repair wait is offered whatever the repair state', async () => {
  const f = noProgressFixture(FOLLOWED);
  mendRows(f, [['m1', 'published']]);
  assert.match(createRunner({ deps: f.deps }).nextWork().name, /stuck$/u, 'published: offered');
  mendRows(f, [['m1', 'queued']]);
  const mend = createRunner({ deps: f.deps }).nextWork();
  assert.equal(mend.kind, 'mend');
  assert.match(createRunner({ deps: f.deps }).nextWork({ passed: new Set([mend.name]) }).name, /stuck$/u, 'queued: offered behind the repair');
  assert.equal(holdSaid(f), 0, 'nothing is held, so nothing is said');
});

test('a main-red repair that has ended does not hold a session without progress: the count is as today', async () => {
  for (const state of ['landed', 'dropped', 'Martin']) {
    const f = noProgressFixture(FOLLOWED);
    await stuckPass(f, builds(f), FOLLOWED);
    mendRows(f, [['m1', state]]);
    await stuckPass(f, builds(f), FOLLOWED);
    assert.match(stuckEntries(f).at(-1).comment, /^no progress this session \(2 of 3\): met 0 of 1 criteria, heads memoro-cli head-0 unchanged$/u, state);
    await stuckPass(f, builds(f), FOLLOWED);
    assert.equal(stuckWhere(f), 'build · Martin', `${state}: the third session without progress stops the goal`);
    assert.match(stuckEntries(f).at(-1).comment, /^no progress: three build sessions in a row/u, state);
  }
});

test('an unreadable main-red repair state does not hold a session without progress: the count is as today', async () => {
  const f = noProgressFixture(FOLLOWED);
  await stuckPass(f, builds(f), FOLLOWED);
  f.files[`/w/runner/main-mend/${FOLLOWED}.json`] = '{ not json';
  await stuckPass(f, builds(f), FOLLOWED);
  assert.match(stuckEntries(f).at(-1).comment, /^no progress this session \(2 of 3\)/u);
  await stuckPass(f, builds(f), FOLLOWED);
  assert.equal(stuckWhere(f), 'build · Martin', 'the unreadable state is no wait: the third session stops the goal');
});

test('a session that makes progress during a main-red repair is not held and writes no wait entry', async () => {
  const f = noProgressFixture(FOLLOWED);
  mendRows(f, [['m1', 'published']]);
  await stuckPass(f, builds(f, { commit: true }), FOLLOWED);
  assert.equal(stuckEntries(f).some((entry) => /^session not counted/u.test(String(entry.comment))), false, 'progress writes no wait');
  assert.equal(stuckWhere(f), 'build · ready');
  assert.equal((await stuckPass(f, builds(f), FOLLOWED)).ran, 1, 'the goal is offered again: its last entry is a session\'s own');
});

test('memoro\'s main is not repaired, so no goal waits for a repair of it', () => {
  const f = noProgressFixture();
  f.files[`${GOALS}/stuck/LOG.md`] += waitLog().replace(FOLLOWED, 'memoro');
  f.files['/w/runner/main-mend/memoro.json'] = JSON.stringify({ version: 1, entries: [{ id: 'm1', state: 'published', repo: 'memoro', file: 'tests/red.test.js', owner: 'main-red:m1', base: 'main-head' }] });
  assert.match(createRunner({ deps: f.deps }).nextWork().name, /stuck$/u);
  assert.equal(holdSaid(f), 0);
});

/** The result of an API the runner cannot reach (2026-11-06): ten retries, then this, with no tokens. */
const UNREACHABLE = streamed(apiEndedSession("API Error: Can't reach the API server — check your internet or DNS (ENOTFOUND)", { api_error: 'connection_failed', api_error_status: null, num_turns: 1, usage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } }));

test('an unreachable API holds every launch with a growing wait, writes no goal entry or refusal, and an ordinary ending clears the hold', async () => {
  const f = goalFixture({ mute: { log: goalLog('2026-08-20T10:00Z') } });
  let clock = Date.parse('2026-11-07T12:00:00Z');
  f.deps.now = () => new Date(clock);
  const patches = [];
  f.deps.billing = { readMode: () => 'plan', readState: () => ({ plan: {}, credits: {} }), patchState: (patch) => { patches.push(patch); } };
  f.answer = UNREACHABLE;
  const runner = createRunner({ deps: f.deps });
  const runnerLog = () => f.files['/w/runner/log/runner.log'] || '';
  const holdLines = () => runnerLog().split('\n').filter((line) => /API server cannot be reached|API answers again/u.test(line));
  const entries = () => parseLog(f.files[`${GOALS}/mute/LOG.md`]);
  const where = () => ['stage', 'status'].map((key) => goalField(f.files[`${GOALS}/mute/GOAL.json`], key)).join(' · ');

  // The first offline ending: the goal is left as it was, and nothing is refused.
  assert.equal((await runner.pass({ repo: 'memoro' })).ran, 1);
  assert.equal(f.calls.sessions.length, 1);
  assert.equal(entries().length, 1, 'no runner entry: an offline ending answers nothing about the goal');
  assert.equal(where(), 'build · ready');
  assert.deepEqual(patches, [], 'no provider or API-reserve refusal is recorded for it');
  assert.equal(f.deps.capacity.read().providers.claude.refusal_until ?? null, null);
  assert.equal(holdLines().length, 1);
  assert.match(holdLines()[0], /until 2026-11-07T12:01:00Z \(n=1, 60 s\)$/u);
  assert.equal(runRows(f.files).length, 1);
  assert.match(runRows(f.files)[0].note, /^offline,no-log$/u);

  // A tick inside that minute launches nothing and says nothing about the goal.
  const before = runnerLog();
  clock += 30_000;
  assert.equal((await runner.pass({ repo: 'memoro' })).ran, 0);
  assert.equal(f.calls.sessions.length, 1, 'a tick inside the hold launches nothing');
  assert.equal(runnerLog(), before, 'and writes no line for the goal');

  // Once the hold has passed, one session launches; a second offline ending doubles the wait.
  clock = Date.parse('2026-11-07T12:01:00Z');
  assert.equal((await runner.pass({ repo: 'memoro' })).ran, 1);
  assert.equal(f.calls.sessions.length, 2);
  assert.match(holdLines().at(-1), /until 2026-11-07T12:03:00Z \(n=2, 120 s\)$/u);

  // A third in a row: the goal is still build · ready, and no entry says why.
  clock = Date.parse('2026-11-07T12:03:00Z');
  assert.equal((await runner.pass({ repo: 'memoro' })).ran, 1);
  assert.match(holdLines().at(-1), /until 2026-11-07T12:07:00Z \(n=3, 240 s\)$/u);
  assert.equal(where(), 'build · ready', 'three offline endings in a row do not move the goal to finish');
  assert.equal(entries().length, 1);
  assert.equal(runRows(f.files).length, 3);
  assert.ok(runRows(f.files).every((row) => /^offline/u.test(row.note)));

  // An ordinary ending clears the hold, with one line, and the next tick launches without waiting.
  clock = Date.parse('2026-11-07T12:07:00Z');
  f.answer = logsItself(f, 'mute');
  assert.equal((await runner.pass({ repo: 'memoro' })).ran, 1);
  assert.equal(entries().filter((entry) => entry.tool !== 'runner').length, 2, 'the ordinary session wrote its own entry');
  assert.equal(holdLines().filter((line) => /API answers again/u.test(line)).length, 1, 'one line when it clears');
  assert.equal((await runner.pass({ repo: 'memoro' })).ran, 1, 'the next tick launches at once');
  assert.equal(f.calls.sessions.length, 5);
  assert.equal(holdLines().length, 4, 'three set lines and one clear line, nothing else');
});

test('a session that started before the offline hold ends without clearing it; one started after the hold clears it', async t => {
  const f = goalFixture({ a: {}, b: {} });
  let clock = Date.parse('2026-11-07T12:00:00Z');
  f.deps.now = () => new Date(clock);
  let release;
  const held = new Promise(resolve => { release = resolve; });
  f.answer = async call => {
    const name = call.env.MC_GOAL.split('/')[1];
    if (name === 'a' && f.calls.sessions.length === 1) {
      await held;
      return logsItself(f, 'a')(call);
    }
    return UNREACHABLE(call);
  };
  t.after(() => { f.files['/w/runner/STOP'] = ''; release(); });
  const runner = createRunner({ deps: f.deps });
  const runnerLog = () => f.files['/w/runner/log/runner.log'] || '';
  const holdLines = () => runnerLog().split('\n').filter(line => /API server cannot be reached|API answers again|started before the offline hold was set/u.test(line));

  const first = runner.pass({ repo: 'memoro', lane: 0 });
  await turns();
  assert.equal(f.calls.sessions.length, 1, 'lane 0 has started a and is held open');
  clock += 1_000;
  assert.equal((await runner.pass({ repo: 'memoro', lane: 1 })).ran, 1, 'lane 1 ends b offline');
  assert.equal(f.calls.sessions.length, 2);
  assert.equal(holdLines().filter(line => /\(n=1, 60 s\)$/u.test(line)).length, 1);

  release();
  await first;
  assert.equal(holdLines().filter(line => /API answers again/u.test(line)).length, 0);
  assert.equal(holdLines().filter(line => /started before the offline hold was set — its ending does not clear the hold/u.test(line)).length, 1);
  const count = f.calls.sessions.length;
  clock += 30_000;
  assert.equal((await runner.pass({ repo: 'memoro', lane: 0 })).ran, 0);
  assert.equal(f.calls.sessions.length, count, 'a tick inside the hold launches nothing');

  clock = Date.parse('2026-11-07T12:01:01Z');
  assert.equal((await runner.pass({ repo: 'memoro', lane: 0 })).ran, 1);
  assert.equal(f.calls.sessions.length, count + 1);
  assert.equal(holdLines().filter(line => /\(n=2, 120 s\)$/u.test(line)).length, 1, 'the count was not reset by the older session');

  clock = Date.parse('2026-11-07T12:03:02Z');
  f.answer = logsItself(f, 'a');
  assert.equal((await runner.pass({ repo: 'memoro', lane: 0 })).ran, 1);
  assert.equal(holdLines().filter(line => /API answers again/u.test(line)).length, 1);
  assert.equal((await runner.pass({ repo: 'memoro', lane: 0 })).ran, 1, 'the next tick launches at once');
});

/* ------------------------------------------------------- archive a finished goal */

/** A goal's one entry, made by a session, with the status it set. */
const finishedLog = (at, stage) => `## ${at} · claude opus · ${stage} · ready\n\nDone: arbete\n`;
const ARCHIVE_NOW = '2026-09-01T10:00:00Z';

test('the chores archive every finished goal at their pass, however recent, and a goal without a stage timestamp too', async (t) => {
  const f = goalFixture({
    late: { stage: 'done', log: finishedLog('2026-08-31T10:00Z', 'done') },
    early: { stage: 'done', log: finishedLog('2026-09-01T09:59Z', 'done') },
    'hand-set': { stage: 'done', log: '' },
    open: {},
    'dropped-one': { stage: 'dropped', log: '' },
  }, { now: ARCHIVE_NOW });
  let at = performance.now();
  const runner = createRunner({ deps: f.deps });
  const firstStartupMs = performance.now() - at;
  at = performance.now();
  await runner.chores();
  const firstRoundMs = performance.now() - at;
  at = performance.now();
  const restarted = createRunner({ deps: f.deps });
  const restartStartupMs = performance.now() - at;
  at = performance.now();
  await restarted.chores(); // A new runner instance reconciles the persisted dropped goal after restart.
  const restartRoundMs = performance.now() - at;
  t.diagnostic(`fixture timing: startup ${firstStartupMs.toFixed(3)} ms; archive round ${firstRoundMs.toFixed(3)} ms; restart startup ${restartStartupMs.toFixed(3)} ms; restart archive round ${restartRoundMs.toFixed(3)} ms`);
  assert.equal(f.files[`${GOALS}/late/GOAL.json`], undefined, 'the goal left the goals');
  assert.equal(goalField(f.files['/w/programs/prog/goals/.archive/late/GOAL.json'], 'stage'), 'done', 'in goals/.archive/');
  assert.equal(f.files[`${GOALS}/late/memoro`], undefined, 'its worktree is gone with it');
  assert.ok(f.calls.git.some((call) => call[0] === '/home/memoro' && call.slice(1).join(' ') === `worktree remove ${GOALS}/late/memoro`), 'removed through git');
  assert.ok(f.calls.git.some((call) => call[0] === '/home/memoro' && call.slice(1).join(' ') === 'branch -D goal/late'), 'its branch is deleted through git');
  assert.match(f.files['/w/programs/prog/goals/goal_log.md'], /^\| 2026-09-01 \| late \| done \|/mu, 'one row in goal_log.md');
  assert.match(f.files['/w/programs/prog/goals/goal_log.md'], /^\| 2026-09-01 \| dropped-one \| dropped \|/mu, 'a dropped goal the same');
  assert.equal((f.files['/w/programs/prog/goals/goal_log.md'].match(/dropped-one/gu) ?? []).length, 1, 'repeat reconciliation does not duplicate archive history');
  assert.equal(f.files[`${GOALS}/early/GOAL.json`], undefined, 'done a minute ago: archived at the same pass, no hold');
  assert.equal(f.files[`${GOALS}/hand-set/GOAL.json`], undefined, 'a done goal whose log does not say when: archived too');
  assert.equal(goalField(f.files[`${GOALS}/open/GOAL.json`], 'stage'), 'build', 'a goal not finished stays');
});

test('when the runner archives the last goal of phase 1, phase 2 is phase 1 and phase 3 phase 2', async () => {
  const f = goalFixture({
    late: { stage: 'done', log: finishedLog('2026-08-31T10:00Z', 'done') },
    next: { phase: 2 },
    after: { phase: 3 },
  }, { now: ARCHIVE_NOW });
  await createRunner({ deps: f.deps }).chores();
  assert.equal(f.files[`${GOALS}/late/GOAL.json`], undefined, 'archived');
  assert.equal(goalField(f.files[`${GOALS}/next/GOAL.json`], 'phase'), 1);
  assert.equal(goalField(f.files[`${GOALS}/after/GOAL.json`], 'phase'), 2);
  assert.ok(f.log.some((line) => /goal:prog\/next: phase 2 → 1/u.test(line)));
});

test('a goal the archive refuses stays, and the refusal is written into its log once, not at every pass', async () => {
  const f = goalFixture({ held: { stage: 'done', log: finishedLog('2026-08-31T10:00Z', 'done') } }, { now: ARCHIVE_NOW, dirty: ['held'] });
  const runner = createRunner({ deps: f.deps });
  await runner.chores();
  await runner.chores();
  assert.equal(goalField(f.files[`${GOALS}/held/GOAL.json`], 'stage'), 'done', 'it stays where it is');
  assert.equal(f.files['/w/programs/prog/goals/goal_log.md'], undefined, 'nothing is archived');
  const runnerLines = parseLog(f.files[`${GOALS}/held/LOG.md`]).filter((entry) => entry.tool === 'runner');
  assert.equal(runnerLines.length, 1, 'said once, though two passes ran');
  assert.deepEqual([runnerLines[0].stage, runnerLines[0].done], ['done', null]);
  assert.match(runnerLines[0].comment, /^not archived — memoro's worktree has uncommitted changes \(/u);
});

test('a goal another process archives after the pass listed it is passed over: its directory is not made again', async () => {
  const f = goalFixture({ late: { stage: 'done', log: finishedLog('2026-08-31T10:00Z', 'done') } }, { now: ARCHIVE_NOW });
  f.deps.lock = (_root, fn, { name } = {}) => {
    // The other runner held the lock first and archived the goal.
    if (name === 'goal-archive') for (const path of Object.keys(f.files)) if (path.startsWith(`${GOALS}/late/`)) delete f.files[path];
    return fn();
  };
  await createRunner({ deps: f.deps }).chores();
  assert.deepEqual(Object.keys(f.files).filter((path) => path.startsWith(`${GOALS}/late`)), []);
  assert.ok(f.calls.git.every((call) => !call.join(' ').includes('worktree remove')), 'no worktree is touched');
});

test('a goal is left as it is while another process holds the archive lock', async () => {
  const f = goalFixture({ late: { stage: 'done', log: finishedLog('2026-08-31T10:00Z', 'done') } }, { now: ARCHIVE_NOW });
  f.deps.lock = (_root, fn, { name } = {}) => { if (name === 'goal-archive') throw new Error('held'); return fn(); };
  const log = f.files[`${GOALS}/late/LOG.md`];
  await createRunner({ deps: f.deps }).chores();
  assert.equal(goalField(f.files[`${GOALS}/late/GOAL.json`], 'stage'), 'done');
  assert.equal(f.files[`${GOALS}/late/LOG.md`], log, 'nothing is written into its log');
});

test('a finished goal a live session owns is left at the pass with no log entry, and archived at the pass after the session ends', async () => {
  const f = goalFixture({
    owned: { stage: 'done', log: finishedLog('2026-09-01T09:59Z', 'done') },
    free: { stage: 'done', log: finishedLog('2026-09-01T09:59Z', 'done') },
  }, { now: ARCHIVE_NOW });
  f.deps.alive = (pid) => pid === 4242;
  f.files['/w/runner/current-memoro.json'] = JSON.stringify({ name: 'goal:prog/owned', pid: 4242, lane: 0 });
  const runner = createRunner({ deps: f.deps });
  await runner.chores();
  assert.equal(f.files[`${GOALS}/free/GOAL.json`], undefined, 'the goal no session owns is archived');
  assert.equal(goalField(f.files[`${GOALS}/owned/GOAL.json`], 'stage'), 'done', 'the owned one stays');
  assert.equal(f.files[`${GOALS}/owned/LOG.md`].match(/runner/gu), null, 'and nothing is written into its log');
  assert.ok(!/owned: .*not archived/u.test(f.files['/w/runner/log/runner.log'] ?? ''), 'nor said in the runner log');
  assert.ok(f.calls.git.every((call) => !call.join(' ').includes('goal/owned')), 'its branch and worktrees are not touched');
  delete f.files['/w/runner/current-memoro.json'];
  await runner.chores();
  assert.equal(f.files[`${GOALS}/owned/GOAL.json`], undefined, 'the session ended: archived at the next pass');
  assert.equal(goalField(f.files['/w/programs/prog/goals/.archive/owned/GOAL.json'], 'stage'), 'done');
});

/* ------------------------------------------------------- finish on finish, mend on blocked and on a red in merge */

/** A finish or mend session that writes its entry and leaves the goal in `stage` · `status`, as `mc goal stage` does. */
const plans = (f, name, stage, status = 'ready', inner = okSession()) => (call) => {
  const dir = `${GOALS}/${name}`;
  f.files[`${dir}/LOG.md`] = `${f.files[`${dir}/LOG.md`]}\n## 2026-08-29T11:00Z · claude opus · ${stage} · ${status}\n\nComment: finished it\n`;
  f.files[`${dir}/GOAL.json`] = withGoal(f.files[`${dir}/GOAL.json`], { stage, status });
  return inner(call);
};
const redMerge = `## 2026-08-28T10:00Z · runner · merge · ready\n\nDone: ${redMergeText(31)}\nComment: red: 2 tests red — one mend session takes it and queues it again\n`;
const where = (f, name) => ['stage', 'status'].map((key) => goalField(f.files[`${GOALS}/${name}/GOAL.json`], key)).join(' · ');

test('only a build routes on the goal\'s class: finish and mend run on their own lists, never on fast, in the goal\'s worktree', async () => {
  const HAIKU_ONLY = { ...structuredClone(TEST_CATALOG), build: [{ tool: 'claude', model: 'haiku', effort: 'high' }] };
  // repair (the finish list): opus high / sol high; mend: sonnet medium / sol medium (TEST_CATALOG), whichever has room.
  for (const [stage, role, claudeModel] of [['repair', 'desk-round', 'opus'], ['merge', 'mend-session', 'opus']]) {
    for (const tool of ['claude', 'codex']) {
      const f = goalFixture({ stuck: stage === 'merge' ? { stage, log: redMerge } : { stage: 'build', verdict: VERDICT, log: rejectedLog() } });
      f.deps.catalog = () => structuredClone(HAIKU_ONLY);
      let capacity = capacityWith({ claude: tool === 'claude' ? 0.1 : 0.9 });
      capacity = applyObservation(capacity, 'codex', {
        windows: { primary: windowAt(tool === 'codex' ? 0.1 : 0.9) },
        models: [{ id: 'gpt-6.2-sol', efforts: ['high', 'medium'] }],
      }, ROUTING_NOW);
      f.deps.capacity.write(capacity);
      const launch = f.deps.launch;
      f.deps.launch = (tool) => {
        const selected = launch(tool);
        if (tool === 'codex') selected.adapter.effortArgs = codexEffortArgs;
        return selected;
      };
      f.answer = plans(f, 'stuck', stage === 'repair' ? 'review' : stage, 'blocked');
      const result = await createRunner({ deps: f.deps }).pass({ repo: 'memoro' });
      assert.equal(result.ran, 1, `${stage} on ${tool}`);
      const [call] = f.calls.sessions;
      assert.equal(call.env.MC_ROLE, role);
      assert.equal(call.env.MC_MODEL, tool === 'claude' ? claudeModel : 'gpt-6.2-sol', `${stage} runs on its own list`);
      assert.equal(call.env.MC_TOOL, tool);
      assert.equal(call.cwd, `${GOALS}/stuck/memoro`, 'in the goal\'s worktree, not the programme directory');
      assert.deepEqual([call.env.MC_REPO, call.env.MC_WORKAREA], ['memoro', `${GOALS}/stuck/memoro`]);
      assert.equal('MC_PLAN_REASON' in call.env, false, 'no headless plan reason any more');
    }
  }
  const built = goalFixture({ b: { stage: 'build' } });
  built.deps.catalog = () => structuredClone(HAIKU_ONLY);
  built.deps.capacity.write(capacityWith({ claude: 0.1 }));
  await createRunner({ deps: built.deps }).pass({ repo: 'memoro' });
  assert.equal(built.calls.sessions[0].env.MC_MODEL, 'haiku', 'a build follows the build list');
});

test('a repair whose finish list has no usable subscription never borrows a class: its own API reserve, or it waits', async () => {
  const f = goalFixture({ stuck: { stage: 'build', verdict: VERDICT, log: rejectedLog() } });
  f.deps.catalog = () => ({ ...structuredClone(TEST_CATALOG), finish: [{ tool: 'codex', model: 'gpt-6.2-sol', effort: 'high' }] });
  f.deps.capacity.write(capacityWith({ claude: 0.1 }));
  f.answer = plans(f, 'stuck', 'review');
  assert.equal((await createRunner({ deps: f.deps }).pass({ repo: 'memoro' })).ran, 1);
  assert.deepEqual([f.calls.sessions[0].env.MC_TOOL, f.calls.sessions[0].env.MC_MODEL], ['codex', 'gpt-6.2-sol'], 'the repair\'s own reserve, though haiku has room');
  const off = goalFixture({ stuck: { stage: 'build', verdict: VERDICT, log: rejectedLog() } });
  off.deps.catalog = f.deps.catalog;
  off.deps.capacity.write(capacityWith({ claude: 0.1 }));
  off.deps.billing = { ...off.deps.billing, readApi: () => ({ claude: true, codex: false }) };
  assert.equal((await createRunner({ deps: off.deps }).pass({ repo: 'memoro' })).ran, 0);
  assert.equal(off.calls.sessions.length, 0, 'with its API off it waits; no session on haiku');
});

/** The goal's stage and status as they were when the first session ran. */
const during0 = (f, name) => ['stage', 'status'].map((key) => goalField(f.duringSession[0][`${GOALS}/${name}/GOAL.json`], key)).join(' · ');

test('a rejected goal starts one round at the desk: the desk-round role, in the goal\'s worktree, told to read REVIEW.md and the NOT OK ids; one a review left in build is moved to the desk first', async () => {
  const f = goalFixture({ stuck: { stage: 'build', verdict: VERDICT, log: rejectedLog() } });
  const repair = plans(f, 'stuck', 'review');
  f.answer = (call) => {
    call.onSpawn?.(98765);
    assert.equal(JSON.parse(f.files['/w/runner/current-memoro-1.json']).session_pid, 98765);
    return repair(call);
  };
  const runner = createRunner({ deps: f.deps });
  const r = await runner.pass({ repo: 'memoro', lane: 1 });
  assert.equal(r.ran, 1);
  assert.equal(r.name, 'goal:prog/stuck');
  const [call] = f.calls.sessions;
  assert.equal(call.env.MC_ROLE, 'desk-round');
  assert.equal(during0(f, 'stuck'), 'desk · ready', 'moved before the session starts');
  assert.equal(call.env.MC_HEADLESS, '1');
  assert.equal(call.env.MC_GOAL, 'prog/stuck');
  assert.equal(call.cwd, `${GOALS}/stuck/memoro`, 'in the goal\'s worktree');
  assert.equal(call.env.MC_WORKAREA, `${GOALS}/stuck/memoro`);
  assert.equal('MC_REVIEW_HEAD' in call.env, false);
  assert.match(call.prompt, /This is the goal's round at the desk\. A review rejected it\. Read \/w\/programs\/prog\/goals\/stuck\/REVIEW\.md\. The NOT OK items are:\ncriterion 1: NOT OK — the case is missing/u);
  assert.doesNotMatch(call.prompt, /change: OK/u, 'only the NOT OK ids');
  const during = JSON.parse(f.duringSession[0]['/w/runner/current-memoro-1.json']);
  assert.deepEqual([during.name, during.kind, during.variant], ['goal:prog/stuck', 'repair', null]);
  assert.equal(runRows(f.files)[0].kind, 'repair');
  assert.equal(where(f, 'stuck'), 'review · ready');
  assert.equal((await runner.pass({ repo: 'memoro' })).ran, 0, 'the repair ended in review: nothing more starts for the desk');
});

test('a goal in finish · ready goes to the desk with a log entry before any session, with REVIEW.md or without', async () => {
  const withReview = goalFixture({ stuck: { stage: 'finish', verdict: VERDICT, log: '## 2026-08-28T10:00Z · codex sol · finish · ready\n\nDone: review\n' } });
  withReview.answer = (call) => { withReview.seenWhere = where(withReview, 'stuck'); return plans(withReview, 'stuck', 'review')(call); };
  await createRunner({ deps: withReview.deps }).pass({ repo: 'memoro' });
  assert.equal(withReview.seenWhere, 'desk · ready', 'already at the desk when the session starts');
  const entries = goalEntries(withReview, 'stuck');
  assert.deepEqual([entries.at(-2).tool, entries.at(-2).stage, entries.at(-2).status], ['runner', 'desk', 'ready']);
  assert.match(entries.at(-2).comment, /in finish, a stage no session is started on any more — goes to the desk, which repairs what REVIEW\.md names/u);
  assert.equal(withReview.calls.sessions[0].env.MC_ROLE, 'desk-round');
  assert.match(withReview.calls.sessions[0].prompt, /This is the goal's round at the desk/u);
  assert.equal(runRows(withReview.files)[0].kind, 'repair');

  const old = goalFixture({ stuck: { stage: 'finish', verdict: 'Found: it is slow.\n', log: '## 2026-08-28T10:00Z · codex sol · finish · ready\n\nDone: review\n' } });
  old.answer = plans(old, 'stuck', 'review');
  await createRunner({ deps: old.deps }).pass({ repo: 'memoro' });
  assert.match(old.calls.sessions[0].prompt, /It came here with this word: in finish, a stage no session/u);

  const without = goalFixture({ stuck: { stage: 'finish', log: '## 2026-08-28T10:00Z · codex sol · finish · ready\n\nDone: gone\n' } });
  without.answer = plans(without, 'stuck', 'review');
  await createRunner({ deps: without.deps }).pass({ repo: 'memoro' });
  assert.equal(goalEntries(without, 'stuck').at(-2).comment, 'in finish, a stage no session is started on any more — goes to the desk');
  assert.equal(without.calls.sessions[0].env.MC_ROLE, 'desk-round');
  assert.equal(runRows(without.files)[0].kind, 'repair');
});

test('one runner applies changed provider priority to finish and mend launches', async () => {
  const f = goalFixture({ stuck: { stage: 'build', verdict: VERDICT, log: rejectedLog() } });
  let priority = 'codex';
  f.deps.catalog = () => ({ ...TEST_CATALOG, providerPriority: priority });
  let capacity = capacityWith({ claude: 0.1 });
  capacity = applyObservation(capacity, 'codex', { windows: { primary: windowAt(0.9) }, models: [{ id: 'gpt-6.2-sol', efforts: ['high'] }] }, ROUTING_NOW);
  f.deps.capacity.write(capacity);
  const runner = createRunner({ deps: f.deps });
  await runner.pass({ repo: 'memoro' });
  assert.deepEqual([f.calls.sessions.at(-1).env.MC_ROLE, f.calls.sessions.at(-1).env.MC_TOOL, f.calls.sessions.at(-1).env.MC_MODEL], ['desk-round', 'codex', 'gpt-6.2-sol']);
  f.files[`${GOALS}/stuck/GOAL.json`] = withGoal(f.files[`${GOALS}/stuck/GOAL.json`], { stage: 'build', status: 'blocked' });
  priority = 'claude';
  assert.equal((await runner.pass({ repo: 'memoro' })).ran, 0, 'legacy blocked work migrates without launching');
  assert.equal(where(f, 'stuck'), 'build · Martin');
  assert.equal(f.calls.sessions.length, 1);
});

test('a repair that moves the goal to review leaves it to the review: the runner adds no entry and starts no build after it', async () => {
  const f = goalFixture({ stuck: { stage: 'build', verdict: VERDICT, log: rejectedLog() } });
  f.answer = plans(f, 'stuck', 'review');
  const runner = createRunner({ deps: f.deps });
  await runner.pass({ repo: 'memoro' });
  assert.equal(where(f, 'stuck'), 'review · ready');
  assert.equal(parseLog(f.files[`${GOALS}/stuck/LOG.md`]).at(-1).tool, 'claude', 'no runner entry after it');
  assert.equal(f.calls.sessions.length, 1);
});

test('a red in merge starts mend; completed ready recovery stays ready even before queue restoration', async () => {
  const f = goalFixture({ red: { stage: 'merge', log: redMerge } });
  f.files[`${GOALS}/red/GOAL.json`] = withGoal(f.files[`${GOALS}/red/GOAL.json`], { prs: ['memoro#31'] });
  let line = [];
  f.deps.pendingMerges = () => line;
  f.answer = (call) => { line = [{ repo: 'memoro', pr: 31, state: 'queued' }]; return okSession()(call); };
  const runner = createRunner({ deps: f.deps });
  assert.equal((await runner.pass({ repo: 'memoro' })).ran, 1);
  assert.equal(f.calls.sessions[0].env.MC_ROLE, 'mend-session');
  assert.match(f.calls.sessions[0].prompt, /^You mend the goal prog\/red, headless — it is in merge and the merger did not land it: .*queue it again with mc goal stage merge\. The last word on it: merger answered red on #31/u);
  assert.equal(where(f, 'red'), 'merge · ready');
  assert.equal(parseLog(f.files[`${GOALS}/red/LOG.md`]).at(-1).done, 'mend session took the red; the pull request is in the merger\'s line again');
  assert.equal((await runner.pass({ repo: 'memoro' })).ran, 0, 'the red is taken: no second session');

  const g = goalFixture({ red: { stage: 'merge', log: redMerge } });
  g.files[`${GOALS}/red/GOAL.json`] = withGoal(g.files[`${GOALS}/red/GOAL.json`], { prs: ['memoro#31'] });
  g.deps.pendingMerges = () => [{ repo: 'memoro', pr: 31, state: 'red' }];
  g.answer = plans(g, 'red', 'merge');
  await createRunner({ deps: g.deps }).pass({ repo: 'memoro' });
  assert.equal(where(g, 'red'), 'merge · ready', 'a completed repair does not become a new failure');
  assert.equal((await createRunner({ deps: g.deps }).pass({ repo: 'memoro' })).ran, 0,
    'ready recovery is delivered, not mended again');
  assert.deepEqual(g.calls.rounds.map(({ repo, pr }) => [repo, pr]), [['memoro', 31]],
    'the prior red queue entry is replaced by delivery of the repaired goal');
});

test('a Martin goal, in any stage, and a goal in draft, start nothing', async () => {
  const goals = Object.fromEntries(STAGES.map((stage) => [`in-${stage}`, { stage, status: 'Martin' }]));
  const f = goalFixture({ ...goals, planned: { stage: 'draft' } });
  assert.equal((await createRunner({ deps: f.deps }).pass({ repo: 'memoro' })).ran, 0);
  assert.equal(f.calls.sessions.length, 0);
});

test('a session with a word between runner entries keeps the goal in build', async () => {
  const log = [runnerEntry('2026-08-20T10:00Z'), goalLog('2026-08-21T10:00Z'), runnerEntry('2026-08-22T10:00Z')].join('\n');
  const f = goalFixture({ goal: { log } });
  f.answer = () => ({ status: 1, stdout: '', stderr: '', timedOut: false });
  await createRunner({ deps: f.deps }).pass({ repo: 'memoro' });
  assert.equal(where(f, 'goal'), 'build · ready');
  assert.equal(parseLog(f.files[`${GOALS}/goal/LOG.md`]).length, 4);
});

test('a goal in phase 2 is not started while a goal in phase 1 is in draft, build, review, finish or merge, and is once phase 1 is done or dropped', async () => {
  for (const stage of ['draft', 'build', 'review', 'finish', 'merge']) {
    // The phase-1 goal is on another repository, so this lane could not take it itself.
    const f = goalFixture({ first: { stage, repos: 'elsewhere' }, second: { phase: 2 } });
    assert.equal((await createRunner({ deps: f.deps }).pass({ repo: 'memoro' })).ran, 0, `phase 1 ${stage}`);
    assert.equal(f.calls.sessions.length, 0);
    assert.equal(where(f, 'second'), 'build · ready', 'it keeps its stage');
    assert.equal(f.files[`${GOALS}/second/LOG.md`], '', 'and nothing is written while it waits');
  }
  const f = goalFixture({ first: { stage: 'done', repos: 'elsewhere' }, gone: { stage: 'dropped', repos: 'elsewhere' }, second: { phase: 2 } });
  f.answer = logsItself(f, 'second');
  const r = await createRunner({ deps: f.deps }).pass({ repo: 'memoro' });
  assert.equal(r.name, 'goal:prog/second', 'phase 1 done or dropped: phase 2 starts');
  assert.ok(f.calls.git.some((call) => call[0] === `${GOALS}/second/memoro` && call.slice(1).join(' ') === 'rev-list --count origin/main..HEAD'), 'its unbuilt branch is looked at against origin/main before its first build');
});

test('a goal whose only build-stage entry is its plan\'s is remade from origin/main before its first build; a build\'s entry is not remade over', async () => {
  // rev-list --count: the branch has no commits of its own, and main is two ahead of it.
  const counted = (f) => {
    const git = f.deps.git;
    f.deps.git = (cwd, args) => (args[0] === 'rev-list' && args.includes('--count')
      ? { ok: true, stdout: args.at(-1) === 'origin/main..HEAD' ? '0\n' : '2\n' } : git(cwd, args));
    return f;
  };
  const reset = (f) => f.calls.git.some((call) => call[0] === `${GOALS}/planned/memoro` && call.slice(1).join(' ') === 'reset -q --keep origin/main');
  const planned = counted(goalFixture({ planned: { log: '## 2026-08-20T10:00Z · claude opus · build · ready · by plan\n\nDone: the plan\n' } }));
  let resetBeforeSession = null;
  planned.answer = (call) => { resetBeforeSession = reset(planned); return okSession()(call); };
  await createRunner({ deps: planned.deps }).pass({ repo: 'memoro' });
  assert.equal(resetBeforeSession, true, 'remade before the session starts');
  assert.ok(planned.log.some((line) => /goal:prog\/planned: memoro goal\/planned remade from origin\/main — it had no commits of its own, and main has 2 more/u.test(line)));

  const built = counted(goalFixture({ planned: { log: '## 2026-08-20T10:00Z · claude opus · build · ready · by build\n\nDone: built\n' } }));
  await createRunner({ deps: built.deps }).pass({ repo: 'memoro' });
  assert.equal(reset(built), false, 'a build\'s own entry: the branch is not moved');
});

test('two goals in one phase run side by side, while the next phase waits', async () => {
  const f = goalFixture({ a: { log: goalLog('2026-08-20T10:00Z') }, b: { log: goalLog('2026-08-21T10:00Z') }, later: { phase: 2 } });
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const started = [];
  f.answer = async (call) => { started.push(call.env.MC_GOAL); if (started.length === 2) release(); await gate; return okSession()(call); };
  const runner = createRunner({ deps: f.deps });
  const both = Promise.all([runner.pass({ repo: 'memoro', lane: 1, tag: 'memoro#1' }), runner.pass({ repo: 'memoro', lane: 2, tag: 'memoro#2' })]);
  const results = await both;
  assert.deepEqual(started.sort(), ['prog/a', 'prog/b'], 'both phase-1 goals had a session at once');
  assert.deepEqual(results.map((r) => r.name).sort(), ['goal:prog/a', 'goal:prog/b']);
});

test('the runner gives goals written before phases and stages a phase by the depth of the chain and a stage from their status', async () => {
  const f = goalFixture({
    first: { legacy: 'blocked', after: '', repos: 'elsewhere' },
    second: { legacy: 'waiting', after: 'prog/first' },
    third: { legacy: 'waiting', after: 'prog/second' },
    judged: { legacy: 'review', after: '', repos: 'elsewhere' },
  });
  assert.equal((await createRunner({ deps: f.deps }).pass({ repo: 'memoro' })).ran, 0, 'phase 1 is still blocked');
  assert.deepEqual(['first', 'second', 'third', 'judged'].map((name) => [goalField(f.files[`${GOALS}/${name}/GOAL.json`], 'phase'), where(f, name)]), [[1, 'build · Martin'], [2, 'build · ready'], [3, 'build · ready'], [1, 'review · ready']]);
  const [entry] = parseLog(f.files[`${GOALS}/third/LOG.md`]);
  assert.deepEqual([entry.tool, entry.stage, entry.status, entry.done], ['runner', 'build', 'ready', 'build · ready, from waiting; phase 3, from after prog/second']);
  assert.ok(f.log.some((line) => /goal:prog\/third: phase 3, build · ready \(was waiting\)/u.test(line)));
});

test('the runner recovers missing PR jobs for an existing merge decision without resetting a red job', async () => {
  const f = goalFixture({ multi: { stage: 'merge' }, building: { stage: 'build', status: 'Martin' } });
  f.files[`${GOALS}/multi/GOAL.json`] = withGoal(f.files[`${GOALS}/multi/GOAL.json`], { repos: ['memoro', 'memoro-cli'], prs: ['memoro#14804', 'memoro-cli#31'] });
  f.files[`${GOALS}/building/GOAL.json`] = withGoal(f.files[`${GOALS}/building/GOAL.json`], { prs: ['memoro#99'] });
  const pending = [{ repo: 'memoro-cli', pr: 31, state: 'red' }];
  f.deps.pendingMerges = () => pending;
  f.deps.queueMerge = (job) => { f.calls.rounds.push(job); pending.push({ ...job, state: 'queued' }); };
  const gh = f.deps.gh;
  f.deps.gh = (cwd, args) => args[0] === 'pr' && args[1] === 'view' && args.at(-1) === 'state'
    ? { ok: true, stdout: JSON.stringify({ state: 'OPEN' }) } : gh(cwd, args);
  const runner = createRunner({ deps: f.deps });
  await runner.pass({ repo: 'memoro' });
  assert.deepEqual(f.calls.rounds.map(({ repo, pr }) => [repo, pr]), [['memoro', 14804]]);
  assert.equal(where(f, 'building'), 'build · Martin');
  assert.equal(pending[0].state, 'red');
  f.deps.now = () => new Date('2026-08-29T10:06:00Z');
  await runner.pass({ repo: 'memoro' });
  assert.deepEqual(f.calls.rounds.map(({ repo, pr }) => [repo, pr]), [['memoro', 14804]], 'no duplicate execution');
});

test('a goal whose every pull request (prs) has landed or closed is set done by the runner, at most every five minutes', async () => {
  const f = goalFixture({ asc: { stage: 'merge', status: 'Martin' }, open: { stage: 'merge', status: 'Martin' }, gone: { stage: 'dropped' } });
  const withPrs = (name, prs) => { f.files[`${GOALS}/${name}/GOAL.json`] = withGoal(f.files[`${GOALS}/${name}/GOAL.json`], { prs: prs.split(',').map((one) => one.trim()) }); };
  withPrs('asc', 'memoro#14761, memoro#14756');
  withPrs('open', 'memoro#20');
  withPrs('gone', 'memoro#30');
  const states = { 14761: 'OPEN', 14756: 'MERGED', 20: 'OPEN', 30: 'MERGED' };
  const asked = [];
  const gh = f.deps.gh;
  f.deps.gh = (cwd, args) => {
    if (args[0] === 'pr' && args[1] === 'view' && args.at(-1) === 'state') {
      asked.push(Number(args[2]));
      return { ok: true, stdout: JSON.stringify({ state: states[args[2]] }) };
    }
    return gh(cwd, args);
  };
  const runner = createRunner({ deps: f.deps });
  await runner.pass({ repo: 'memoro' });
  assert.equal(where(f, 'asc'), 'merge · Martin', 'memoro#14761 is still open');
  assert.equal(asked.includes(30), false, 'a dropped goal is not asked about');

  states[14761] = 'MERGED';
  await runner.pass({ repo: 'memoro' });
  assert.equal(where(f, 'asc'), 'merge · Martin', 'not asked again within five minutes');

  f.deps.now = () => new Date('2026-08-29T10:06:00Z');
  await runner.pass({ repo: 'memoro' });
  assert.equal(goalField(f.files[`${GOALS}/asc/GOAL.json`], 'stage'), 'done');
  const entry = parseLog(f.files[`${GOALS}/asc/LOG.md`]).at(-1);
  assert.deepEqual([entry.tool, entry.stage, entry.done], ['runner', 'done', 'landed memoro#14761, memoro#14756']);
  assert.equal(where(f, 'open'), 'merge · Martin', 'memoro#20 is open');
});

test('a closed pull request is never queued: the goal is done once the others have landed, and the closed one is named', async () => {
  const f = goalFixture({ shut: { stage: 'merge', status: 'ready' } });
  f.files[`${GOALS}/shut/GOAL.json`] = withGoal(f.files[`${GOALS}/shut/GOAL.json`], { prs: ['memoro#1', 'memoro#2'] });
  const states = { 1: 'MERGED', 2: 'CLOSED' };
  const gh = f.deps.gh;
  f.deps.gh = (cwd, args) => (args[0] === 'pr' && args[1] === 'view' && args.at(-1) === 'state'
    ? { ok: true, stdout: JSON.stringify({ state: states[args[2]] }) } : gh(cwd, args));
  await createRunner({ deps: f.deps }).pass({ repo: 'memoro' });
  assert.equal(f.calls.rounds.some(({ pr }) => pr === 2), false, 'memoro#2 is not queued');
  assert.equal(goalField(f.files[`${GOALS}/shut/GOAL.json`], 'stage'), 'done');
  const entry = parseLog(f.files[`${GOALS}/shut/LOG.md`]).at(-1);
  assert.deepEqual([entry.tool, entry.stage, entry.done, entry.comment], ['runner', 'done', 'landed memoro#1', 'closed without landing: memoro#2']);
});

test('a merged pull request with no landed entry is not queued again, and the goal is done', async () => {
  const f = goalFixture({ outside: { stage: 'merge', prs: ['memoro#1', 'memoro#2'] } });
  const states = { 1: 'MERGED', 2: 'OPEN' };
  const asked = [];
  const gh = f.deps.gh;
  f.deps.gh = (cwd, args) => {
    if (args[0] === 'pr' && args[1] === 'view' && args.at(-1) === 'state') {
      asked.push(Number(args[2]));
      return { ok: true, stdout: JSON.stringify({ state: states[args[2]] }) };
    }
    return gh(cwd, args);
  };
  const runner = createRunner({ deps: f.deps });
  await runner.pass({ repo: 'memoro' });
  assert.deepEqual(f.calls.rounds.map(({ repo, pr }) => [repo, pr]), [['memoro', 2]]);
  assert.deepEqual(asked, [1, 2], 'one state call per pull request per pass');
  assert.equal(where(f, 'outside'), 'merge · ready', 'the other pull request is open');
  assert.ok(f.log.some((line) => line.includes('prog/outside: memoro#1 already merged — not queued')));

  states[2] = 'MERGED';
  f.deps.now = () => new Date('2026-08-29T10:06:00Z');
  await runner.pass({ repo: 'memoro' });
  assert.deepEqual(f.calls.rounds.map(({ repo, pr }) => [repo, pr]), [['memoro', 2]], 'no additional round');
  assert.deepEqual(asked, [1, 2, 1, 2]);
  assert.equal(where(f, 'outside'), 'done · ready');
  assert.equal(parseLog(f.files[`${GOALS}/outside/LOG.md`]).at(-1).done, 'landed memoro#1, memoro#2');
});

test('a goal whose every pull request is closed without merging is set merge · Martin once, with the closed ones named, and nothing further is written', async () => {
  const f = goalFixture({ shut: { stage: 'merge', prs: ['memoro#1', 'memoro#2'] } });
  const gh = f.deps.gh;
  f.deps.gh = (cwd, args) => (args[0] === 'pr' && args[1] === 'view' && args.at(-1) === 'state'
    ? { ok: true, stdout: '{"state":"CLOSED"}' } : gh(cwd, args));
  const runner = createRunner({ deps: f.deps });
  await runner.pass({ repo: 'memoro' });
  const firstState = where(f, 'shut');
  const entries = parseLog(f.files[`${GOALS}/shut/LOG.md`]);
  const said = f.log.filter((line) => line.includes('prog/shut:'));
  const before = [f.files[`${GOALS}/shut/GOAL.json`], f.files[`${GOALS}/shut/LOG.md`]];

  f.deps.now = () => new Date('2026-08-29T10:06:00Z');
  await runner.pass({ repo: 'memoro' });
  assert.equal(firstState, 'merge · Martin', `first-pass state; runner said across both passes: ${f.log.filter((line) => line.includes('prog/shut:')).join('\n')}`);
  assert.deepEqual(entries.map(({ tool, stage, status }) => [tool, stage, status]), [['runner', 'merge', 'Martin']]);
  assert.equal(entries.at(-1).comment, 'every pull request closed without merging: memoro#1, memoro#2 — nothing to land; a person opens a new one (mc goal pr) and sets it ready, or drops the goal');
  assert.deepEqual(f.calls.rounds, []);
  assert.equal(said.length, 1, 'the state entry says it, not the recovery loop');
  assert.deepEqual([f.files[`${GOALS}/shut/GOAL.json`], f.files[`${GOALS}/shut/LOG.md`]], before, 'both files byte-identical');
  assert.deepEqual(f.log.filter((line) => line.includes('prog/shut:')), said, 'nothing further said');

  // One additional settle pass checks the boundary; the other repository's
  // lane leaves these goals' session-owned stages/statuses alone.
  const boundaries = [
    ['open', 'merge', 'ready', ['CLOSED', 'OPEN']],
    ['unknown', 'merge', 'ready', ['CLOSED', null]],
    ['building', 'build', 'ready', ['CLOSED', 'CLOSED']],
    ['blocked', 'merge', 'blocked', ['CLOSED', 'CLOSED']],
    ['already', 'merge', 'Martin', ['CLOSED', 'CLOSED']],
    ['empty', 'merge', 'ready', []],
  ];
  const states = {};
  const other = goalFixture(Object.fromEntries(boundaries.map(([name, stage, status, answers], index) => {
    const prs = answers.map((state, i) => {
      const pr = 10 + index * 2 + i;
      states[pr] = state;
      return `memoro#${pr}`;
    });
    return [name, { stage, status, prs }];
  })));
  const otherGh = other.deps.gh;
  other.deps.gh = (cwd, args) => (args[0] === 'pr' && args[1] === 'view' && args.at(-1) === 'state'
    ? { ok: true, stdout: JSON.stringify({ state: states[args[2]] }) } : otherGh(cwd, args));
  const unchanged = boundaries.map(([name]) => [other.files[`${GOALS}/${name}/GOAL.json`], other.files[`${GOALS}/${name}/LOG.md`]]);
  await createRunner({ deps: other.deps }).pass({ repo: 'memoro-cli' });
  assert.deepEqual(boundaries.map(([name]) => [other.files[`${GOALS}/${name}/GOAL.json`], other.files[`${GOALS}/${name}/LOG.md`]]), unchanged);
});

test('a Martin or done goal is never started', async () => {
  const f = goalFixture({ stuck: { status: 'Martin' }, finished: { stage: 'done' } });
  f.files[`${GOALS}/broken/GOAL.json`] = 'no front matter\n';
  const r = await createRunner({ deps: f.deps }).pass({ repo: 'memoro' });
  assert.equal(r.ran, 0);
  assert.equal(f.calls.sessions.length, 0);
});

test('a goal that has lost its worktree gets it back on its branch, and says so', async () => {
  const f = goalFixture({ lost: { worktree: false } });
  f.answer = logsItself(f, 'lost');
  await createRunner({ deps: f.deps }).pass({ repo: 'memoro' });
  const add = f.calls.git.find(([cwd, ...args]) => cwd === '/home/memoro' && args[0] === 'worktree' && args[1] === 'add');
  assert.ok(add.includes(`${GOALS}/lost/memoro`));
  assert.ok(add.includes('goal/lost'));
  assert.ok(f.log.some((line) => /goal:prog\/lost: .* is not a worktree — creating it on goal\/lost/u.test(line)));
  assert.equal(f.calls.sessions.length, 1);
});

/**
 * Records each `worktree add` the runner makes, with the path it adds and how
 * many sessions had started by then: the order the runner's own proof rests on.
 */
function sessionsAtAdd(f) {
  const adds = [];
  const { git } = f.deps;
  f.deps.git = (cwd, args) => {
    if (args[0] === 'worktree' && args[1] === 'add') adds.push({ cwd, args, path: args.find((arg) => arg.startsWith('/w/')), sessionsBefore: f.calls.sessions.length });
    return git(cwd, args);
  };
  return adds;
}

/** The fixture's git with no branch yet: `show-ref` finds none, so a goal's branch is made from origin/main. */
function noBranches(f) {
  const { git } = f.deps;
  f.deps.git = (cwd, args) => (args[0] === 'show-ref' ? { ok: false, stdout: '', stderr: '' } : git(cwd, args));
}

test('a build session on a goal with no worktree makes it on goal/<goal> before the session starts', async () => {
  const f = goalFixture({ fresh: { worktree: false } });
  noBranches(f);
  const adds = sessionsAtAdd(f);
  assert.equal((await createRunner({ deps: f.deps }).pass({ repo: 'memoro' })).ran, 1);
  const [goalAdd] = adds.filter((add) => add.path === `${GOALS}/fresh/memoro`);
  assert.deepEqual([goalAdd.cwd, goalAdd.args], ['/home/memoro', ['worktree', 'add', '-q', '-b', 'goal/fresh', `${GOALS}/fresh/memoro`, 'origin/main']]);
  assert.equal(goalAdd.sessionsBefore, 0, 'made before the session');
  assert.equal(f.calls.sessions.length, 1);
});

test('a repair session on a goal with no worktree makes the goal\'s worktree before it starts, and no planning checkout', async () => {
  const f = goalFixture({ stuck: { stage: 'build', worktree: false, verdict: VERDICT, log: rejectedLog() } });
  noBranches(f);
  f.dirs.add('/home/memoro');
  const adds = sessionsAtAdd(f);
  assert.equal((await createRunner({ deps: f.deps }).pass({ repo: 'memoro' })).ran, 1);
  const goalAdd = adds.find((add) => add.path === `${GOALS}/stuck/memoro`);
  assert.deepEqual(goalAdd?.args, ['worktree', 'add', '-q', '-b', 'goal/stuck', `${GOALS}/stuck/memoro`, 'origin/main']);
  assert.equal(goalAdd.sessionsBefore, 0);
  assert.equal(adds.some((add) => add.path === '/w/programs/prog/memoro'), false, 'the runner makes no plan/<programme> checkout: mc plan does');
  assert.equal(f.calls.sessions[0].cwd, `${GOALS}/stuck/memoro`, 'the repair session stands in the goal\'s worktree');
});

test('a released goal worktree comes back on its own existing branch, as it was: added without -b, after a prune', async () => {
  const f = goalFixture({ lost: { worktree: false } });
  const { git } = f.deps;
  f.deps.git = (cwd, args) => (args[0] === 'show-ref' ? { ok: true, stdout: '', stderr: '' } : git(cwd, args));
  const adds = sessionsAtAdd(f);
  await createRunner({ deps: f.deps }).pass({ repo: 'memoro' });
  const [goalAdd] = adds.filter((add) => add.path === `${GOALS}/lost/memoro`);
  assert.deepEqual(goalAdd.args, ['worktree', 'add', '-q', `${GOALS}/lost/memoro`, 'goal/lost']);
});

test('a goal whose worktree cannot be added starts no session, and its log says why', async () => {
  const f = goalFixture({ lost: { worktree: false } });
  const { git } = f.deps;
  f.deps.git = (cwd, args) => (args[0] === 'worktree' && args.includes(`${GOALS}/lost/memoro`) ? { ok: false, stdout: '', stderr: 'branch in use' } : git(cwd, args));
  const r = await createRunner({ deps: f.deps }).pass({ repo: 'memoro' });
  assert.equal(r.ran, 0);
  assert.equal(f.calls.sessions.length, 0);
  const last = parseLog(f.files[`${GOALS}/lost/LOG.md`]).at(-1);
  assert.deepEqual([last.tool, last.comment], ['runner', 'no session started: memoro\'s worktree could not be made (branch in use)']);
});

test('a goal whose worktree was deleted is pruned from git before its branch is added again', async () => {
  const f = goalFixture({ lost: { worktree: false } });
  f.answer = logsItself(f, 'lost');
  const { git } = f.deps;
  // The branch outlives the directory, and git still has the worktree registered.
  f.deps.git = (cwd, args) => (args[0] === 'show-ref' ? { ok: true, stdout: '', stderr: '' } : git(cwd, args));
  await createRunner({ deps: f.deps }).pass({ repo: 'memoro' });
  const at = (verb) => f.calls.git.findIndex(([cwd, ...args]) => cwd === '/home/memoro' && args[0] === 'worktree' && args[1] === verb);
  assert.ok(at('prune') >= 0, 'pruned');
  assert.ok(at('prune') < at('add'), 'before the add');
  assert.equal(f.calls.git[at('add')].at(-1), 'goal/lost');
  assert.equal(f.calls.sessions.length, 1);
});

test('a goal keeps no slot once its session has ended', async () => {
  const f = goalFixture({ capped: {}, other: {} });
  f.deps.laneCount = () => ({ lanes: 1 });
  // The first pick passes over the other goal, so capped runs; the second
  // takes the other goal and the machine's one slot without a wait.
  f.answer = logsItself(f, 'capped');
  const runner = createRunner({ deps: f.deps });
  assert.equal((await runner.pass({ repo: 'memoro', passed: ['goal:prog/other'] })).name, 'goal:prog/capped');
  f.answer = logsItself(f, 'other');
  assert.equal((await runner.pass({ repo: 'memoro', lane: 1, passed: ['goal:prog/capped'] })).name, 'goal:prog/other');
  assert.equal(f.log.some((line) => /waiting for a lane/u.test(line)), false);
});

/* ---------------------------------------------------------- goal reviews */

const HEAD = 'abc1234def5678';
const builtBy = (who, at = '2026-08-28T10:00Z') => `## ${at} · ${who} · review · ready\n\nDone: built it\n`;

/** A goal in review; `gh pr list --head` answers from `openByRepo`, or with `pr` open at `head` (null: none). */
function reviewFixture({ log = builtBy('codex gpt-6.2-sol'), pr = 31, head = HEAD, goal = {}, goals = {}, openByRepo } = {}) {
  const f = goalFixture({ judged: { stage: 'review', log, ...goal }, ...goals });
  const { gh } = f.deps;
  f.head = head;
  f.deps.gh = (cwd, args) => {
    if (args.includes('--head')) {
      f.calls.gh.push([cwd, ...args]);
      const open = openByRepo ? openByRepo[cwd.split('/').at(-1)] : pr === null ? [] : [{ number: pr, headRefOid: f.head }];
      return { ok: true, stdout: JSON.stringify(open ?? []) };
    }
    return gh(cwd, args);
  };
  return f;
}

/** A review session that decides, as `mc goal stage merge|build` does: its one-line entry and the stage; a move to build is a rejection, with REVIEW.md left. */
const judges = (f, stage, inner = okSession()) => (call) => {
  const path = `${GOALS}/judged/LOG.md`;
  f.files[path] = `${f.files[path]}\n## 2026-08-29T10:00Z · claude opus · ${stage} · ready${stage === 'desk' ? ' · by review' : ''}\n\nDone: ${stage}; proposals/2026-08-29-mc-x.md\n`;
  if (stage === 'desk') f.files[`${GOALS}/judged/REVIEW.md`] = VERDICT;
  f.files[`${GOALS}/judged/GOAL.json`] = withGoal(f.files[`${GOALS}/judged/GOAL.json`], { stage, status: 'ready' });
  return inner(call);
};
const goalEntries = (f, name = 'judged') => parseLog(f.files[`${GOALS}/${name}/LOG.md`]);

const LOCKED_RESERVE = Object.freeze({ status: RESERVE_UNAVAILABLE_EXIT, stdout: '', stderr: 'mc: claude API reserve unavailable — no claude API key in this computer\'s key store — mc keys billing set claude' });
const CLAUDE_RESERVE = Object.freeze({ tool: 'claude', model: 'sonnet', effort: 'high' });
const CODEX_RESERVE = Object.freeze({ tool: 'codex', model: 'gpt-6-luna', effort: 'high' });
function reserveFixture(f, lists, api = {}) {
  f.deps.catalog = () => ({ ...TEST_CATALOG, ...lists });
  f.deps.capacity.write(capacityWith({ claude: 1, codex: 1 }));
  f.deps.billing = { ...f.deps.billing, readApi: () => api };
  return f;
}

test('a locked API reserve spends no build or review retry and reopens only after the hold', async () => {
  for (const [kind, f, goal, list] of [
    ['build', goalFixture({ checking: {} }), 'checking', 'build'],
    ['review', reviewFixture(), 'judged', 'review'],
  ]) {
    reserveFixture(f, { [list]: [CLAUDE_RESERVE] });
    let now = ROUTING_NOW.getTime();
    f.deps.now = () => new Date(now);
    f.answer = () => LOCKED_RESERVE;
    const runner = createRunner({ deps: f.deps });
    const previous = goalEntries(f, goal);
    assert.equal((await runner.pass()).ran, 0);
    assert.ok(f.calls.sessions[0].args.includes('--runner-admission'));
    assert.equal(f.calls.sessions.length, 1);
    assert.equal((await runner.pass()).ran, 0);
    assert.equal(f.calls.sessions.length, 1, 'the unstartable reserve is held on the next pick');
    assert.deepEqual(goalEntries(f, goal), previous);
    assert.equal(where(f, goal), `${kind} · ready`);

    f.deps.capacity.write(capacityWith({ claude: 0.2, codex: 1 }));
    f.answer = () => ({ ...LOCKED_RESERVE, stderr: '' });
    assert.equal((await runner.pass()).ran, 1, 'a direct tool exit with this number is still a session failure');
    assert.equal(f.calls.sessions.length, 2, 'the same provider can run on its plan during the hold');
    assert.equal(f.calls.sessions.at(-1).args.includes('--runner-admission'), false);
    f.deps.capacity.write(capacityWith({ claude: 1, codex: 1 }));
    f.answer = () => LOCKED_RESERVE;
    now += 60_000;
    assert.equal((await runner.pass()).ran, 0);
    assert.equal(f.calls.sessions.length, 3, 'the next ordinary pick can try the expired reserve');
    assert.equal(f.calls.sessions.at(-1).args.includes('--runner-admission'), true);
  }
});

test('API first launches a runner session on the key while the plan has room, and a held key sends it back to the plan', async () => {
  const f = reserveFixture(goalFixture({ checking: {} }), { build: [CLAUDE_RESERVE] }, { claude: 'first', codex: false });
  f.deps.capacity.write(capacityWith({ claude: 0.2, codex: 1 }));
  f.answer = () => LOCKED_RESERVE;
  const runner = createRunner({ deps: f.deps });
  assert.equal((await runner.pass()).ran, 0);
  assert.equal(f.calls.sessions.length, 1);
  assert.ok(f.calls.sessions[0].args.includes('--runner-admission'), 'the plan has room, and the launch went to the key');
  f.answer = () => ({ status: 0, stdout: '', stderr: '' });
  await runner.pass();
  assert.equal(f.calls.sessions.length, 2, 'the held key does not make the work wait');
  assert.equal(f.calls.sessions[1].args.includes('--runner-admission'), false, 'it runs on the plan');
});

test('a plan pick that rereads as credits cannot launch a held API reserve', async () => {
  const f = reserveFixture(goalFixture({ resume: {} }), { build: [CLAUDE_RESERVE] });
  f.answer = () => LOCKED_RESERVE;
  const runner = createRunner({ deps: f.deps });
  assert.equal((await runner.pass()).ran, 0);
  assert.equal(f.calls.sessions.length, 1);
  f.deps.capacity.write(capacityWith({ claude: 0.2 }));
  const resolve = f.deps.launch;
  f.deps.launch = tool => {
    f.deps.capacity.write(capacityWith({ claude: 1 }));
    return resolve(tool);
  };
  assert.equal((await runner.pass()).ran, 0);
  assert.equal(f.calls.sessions.length, 1, 'no wrapper gets the late credits launch');
  assert.equal(where(f, 'resume'), 'build · ready');
  assert.deepEqual(goalEntries(f, 'resume'), []);
});

test('the runner skips a review limit stop even if its desk item still says new', async () => {
  const at = '2026-08-29T09:00:00Z';
  const log = `## ${at} · claude · review · Martin · by review

Comment: no progress: review repair limit reached on a failed review after the desk's round. Failed: bugs. See REVIEW.md.
`;
  const f = goalFixture({ held: { stage: 'review', status: 'Martin', log } });
  const id = deskItemId('goal', 'prog/held', at);
  const item = { id, kind: 'goal', reference: 'prog/held', source_at: at, state: 'new' };
  f.files[join(itemDirectory(item, f.deps.env), 'item.json')] = JSON.stringify(item);
  wireDesk(f);
  assert.deepEqual(await createRunner({ deps: f.deps }).decisionOne(id), {
    ran: 0, reason: 'item is not eligible or is already held',
  });
  assert.equal(f.calls.sessions.length, 0);
});

// Fault protected: the unattended decision pass takes what the desk's round left for Martin, and settles it for him.
test('the decision pass never takes what the desk\'s round left for Martin, nor a goal without a pull request after it; the same defect in build is still its own', async () => {
  const at = '2026-08-29T09:00:00Z';
  const defect = 'goal defect: Solution — the sheet he asked for hides the tool he named';
  for (const [stage, ran, comment = defect] of [['desk', 0], ['build', 1], ['review', 0, 'in review without an open pull request after its round at the desk — the desk must inspect it']]) {
    const f = goalFixture({ held: { stage, status: 'Martin', log: `## ${at} · claude · ${stage} · Martin · by desk\n\nComment: ${comment}\n` } });
    const id = deskItemId('goal', 'prog/held', at);
    const item = { id, kind: 'goal', reference: 'prog/held', source_at: at, state: 'new' };
    f.files[join(itemDirectory(item, f.deps.env), 'item.json')] = JSON.stringify(item);
    wireDesk(f);
    assert.equal((await createRunner({ deps: f.deps }).decisionOne(id)).ran, ran, stage);
    assert.equal(f.calls.sessions.length, ran, stage);
  }
});

test('a goal in build that the runner returned for want of a pull request, before 2026-12-26, gets the desk\'s round and no build', async () => {
  const f = goalFixture({ back: { stage: 'build', status: 'ready', log: '## 2026-08-29T08:00Z · claude · review · ready · by build\n\nDone: built\n\n## 2026-08-29T09:00Z · runner · build · ready\n\nComment: in review without an open pull request — goal/back returns to build\n' } });
  await createRunner({ deps: f.deps }).pass({ repo: 'memoro' });
  assert.deepEqual(f.calls.sessions.map((call) => call.env.MC_ROLE), ['desk-round']);
});

test('decision reconsideration can use another enabled reserve, and an explicitly off reserve waits', async () => {
  const f = reserveFixture(goalFixture({ held: { status: 'Martin' } }), { decision: [CLAUDE_RESERVE, CODEX_RESERVE] });
  const at = '2026-08-29T09:00:00Z';
  const id = deskItemId('goal', 'prog/held', at);
  const item = { id, kind: 'goal', reference: 'prog/held', source_at: at, state: 'prepared' };
  const path = join(itemDirectory(item, f.deps.env), 'item.json');
  f.files[path] = JSON.stringify(item);
  wireDesk(f);
  const api = { claude: true, codex: false };
  f.deps.billing.readApi = () => api;
  f.answer = () => LOCKED_RESERVE;
  const runner = createRunner({ deps: f.deps });
  const first = await runner.decisionOne(id);
  assert.equal(first.ran, 0);
  assert.match(first.reason, /claude API reserve unavailable before launch/u);
  assert.equal(JSON.parse(f.files[path]).decision_failures, undefined);
  const waiting = await runner.decisionOne(id);
  assert.equal(waiting.ran, 0);
  assert.match(waiting.reason, /codex API off/u);
  assert.equal(f.calls.sessions.length, 1);
  api.codex = true;
  f.answer = call => {
    f.files[path] = JSON.stringify({ ...item, state: 'closed' });
    return okSession()(call);
  };
  assert.equal((await runner.decisionOne(id)).ran, 1);
  assert.deepEqual(f.calls.sessions.map(call => call.env.MC_TOOL), ['claude', 'codex']);
  assert.equal(f.calls.sessions[1].args.includes('--runner-admission'), true);
  assert.equal(f.log.some(line => line.includes('decision session exited')), false);
});

test('under auto priority, build and main-red mend pass over an API-off provider for an enabled Claude API reserve', async () => {
  const build = reserveFixture(goalFixture({ resume: {} }), { build: [CODEX_RESERVE, CLAUDE_RESERVE] });
  build.deps.billing.readApi = () => ({ codex: false, claude: 'first' });
  build.answer = okSession();
  const buildRun = await createRunner({ deps: build.deps }).pass({ repo: 'memoro' });
  assert.equal(buildRun.ran, 1);
  assert.equal(build.calls.sessions.length, 1);
  assert.equal(build.calls.sessions[0].env.MC_TOOL, 'claude');
  assert.match(build.calls.sessions[0].args[0], /billing-gateway-session\.js$/u);

  const main = reserveFixture(mainRedFixture(), { mend: [CODEX_RESERVE, CLAUDE_RESERVE] });
  main.deps.billing.readApi = () => ({ codex: false, claude: 'first' });
  main.answer = okSession();
  const mendRun = await createRunner({ deps: main.deps }).pass({ repo: 'memoro' });
  assert.equal(mendRun.ran, 1);
  assert.equal(main.calls.sessions.length, 1);
  assert.equal(main.calls.sessions[0].env.MC_TOOL, 'claude');
  assert.match(main.calls.sessions[0].args[0], /billing-gateway-session\.js$/u);
});

// Retired with the planning session (2026-11-21): 'a reserve refusal during a switch race spends no planning attempt'
// protected that an API reserve refused at the planning session's launch counted no failure against the programme.
// No session cuts an order now, so no launch can be refused.

test('a locked reserve returns both goal-less mends to their queues without spending an attempt', async () => {
  const main = mainRedFixture(), deploy = deployMendFixture();
  for (const [f, entries] of [[main, main.mainEntries], [deploy, deploy.entries]]) {
    reserveFixture(f, { mend: [CLAUDE_RESERVE] });
    f.answer = () => LOCKED_RESERVE;
    const runner = createRunner({ deps: f.deps });
    assert.equal((await runner.pass()).ran, 0);
    assert.equal(f.calls.sessions.length, 1);
    assert.ok(entries().length > 0);
    for (const entry of entries()) assert.deepEqual([entry.state, entry.failures ?? 0, entry.owner], ['queued', 0, undefined]);
    assert.equal((await runner.pass()).ran, 0);
    assert.equal(f.calls.sessions.length, 1);
  }
});

test('an API reserve refused as unusable waits until its recorded retry time instead of looping', async () => {
  const f = reserveFixture(mainRedFixture(), { mend: [CODEX_RESERVE, CLAUDE_RESERVE] }, { claude: 'first', codex: false });
  const state = { plan: {}, credits: {} };
  f.deps.billing = {
    ...f.deps.billing,
    readState: () => state,
    patchState: (patch) => {
      if (patch.plan) state.plan = { ...state.plan, ...patch.plan };
      if (patch.credits) state.credits = { ...state.credits, ...patch.credits };
    },
  };
  let now = ROUTING_NOW.getTime();
  f.deps.now = () => new Date(now);
  const retryDate = new Date(now + 48 * 60 * 60 * 1000).toISOString().slice(0, 10);
  f.answer = streamed(apiEndedSession(
    `API Error: 400 You have reached your specified workspace API usage limits. You will regain access on ${retryDate} at 00:00 UTC.`,
    { api_error_status: 400 },
  ));
  const runner = createRunner({ deps: f.deps });
  assert.equal((await runner.pass({ repo: 'memoro' })).ran, 1);
  assert.equal(f.calls.sessions.length, 1);
  assert.equal(state.credits.why, 'workspace API usage limit reached');
  assert.equal(state.credits.unusable_until, `${retryDate}T00:00:00.000Z`);

  // Next pick must not relaunch Claude while credits.unusable_until is in the future.
  assert.equal((await runner.pass({ repo: 'memoro' })).ran, 0);
  assert.equal(f.calls.sessions.length, 1, 'unusable Claude API reserve is not retried while held');
  assert.match(f.log.at(-1), /claude API reserve unusable until/u);
  for (const entry of f.mainEntries()) assert.deepEqual([entry.state, entry.failures ?? 0], ['queued', 0]);

  // Enabling Codex API falls over to Codex's reserve while Claude's stays unusable.
  f.deps.billing.readApi = () => ({ claude: 'first', codex: true });
  f.answer = okSession();
  assert.equal((await runner.pass({ repo: 'memoro' })).ran, 1);
  assert.equal(f.calls.sessions.length, 2);
  assert.equal(f.calls.sessions[1].env.MC_TOOL, 'codex');

  // Once the unusable mark expires, Claude's API reserve can run again.
  f.deps.billing.readApi = () => ({ claude: 'first', codex: false });
  now = Date.parse(state.credits.unusable_until) + 1000;
  assert.equal((await runner.pass({ repo: 'memoro' })).ran, 1);
  assert.equal(f.calls.sessions.length, 3);
  assert.equal(f.calls.sessions[2].env.MC_TOOL, 'claude');
});

test('a locked reserve leaves scheduled learning eligible', async t => {
  const l = learningFixture(t, { ages: [7] });
  const { f } = l;
  reserveFixture(f, { build: [CLAUDE_RESERVE], decision: [CLAUDE_RESERVE] });
  const marker = learningMarkerPath(f.deps.env);
  const at = '2026-08-28T09:00:00Z';
  f.deps.syncDeskItems = () => {};
  let now = ROUTING_NOW.getTime();
  f.deps.now = () => new Date(now);
  let learnings = 0;
  f.deps.deskLearning.billingRoute = () => ({ billing: 'credits' });
  f.deps.deskLearning.session = async () => { learnings++; return LOCKED_RESERVE; };
  mkdirSync(dirname(marker), { recursive: true });
  writeFileSync(marker, JSON.stringify({ started_at: at, reason: 'prior day' }));
  const runner = createRunner({ deps: f.deps });
  now += 60_000;
  // A denied attempt may provisionally write today's marker but restores yesterday's bytes.
  await runner.chores();
  assert.equal(learnings, 1);
  assert.deepEqual(JSON.parse(readFileSync(marker, 'utf8')), { started_at: at, reason: 'prior day' });
});

test('a review releases its lane after merge handoff so the next assignment can start', async () => {
  for (const stage of ['review']) {
    const f = reviewFixture({ goals: { next: {} } });
    f.files[`${GOALS}/judged/GOAL.json`] = withGoal(f.files[`${GOALS}/judged/GOAL.json`], { stage, prs: ['memoro#31'] });
    f.files[`${GOALS}/judged/REVIEW.md`] = `head: memoro ${HEAD}\ncriterion 1: OK\n`;
    f.deps.laneCount = () => ({ lanes: 1 });
    let starts = 0;
    f.answer = async (call) => {
      starts += 1;
      if (starts > 1) return logsItself(f, 'next')(call);
      assert.equal(call.handoff(), false);
      const queued = [];
      const rc = await goalCommand(['stage', 'merge'], {
        ...f.deps, env: call.env, home: '/w/programs', known: () => ['/home/memoro'],
        stdout: { write() {} }, stderr: { write() {} },
        queue: (job) => { queued.push([job.repo, job.pr]); assert.equal(call.handoff(), false); },
      });
      assert.equal(rc, 0);
      assert.deepEqual(queued, [['memoro', 31]]);
      assert.equal(call.handoff(), true, 'only a completed queue handoff ends the session');
      return { ...okSession()(call), handedOff: true };
    };
    const runner = createRunner({ deps: f.deps });
    assert.equal((await runner.pass({ lane: 1 })).name, 'goal:prog/judged');
    assert.deepEqual(runner.stepsHeld(), []);
    assert.equal((await runner.pass({ lane: 1 })).name, 'goal:prog/next');
    assert.equal(starts, 2);
    assert.equal(where(f, 'judged'), 'merge · ready');
    assert.equal(f.log.some((line) => /waiting for a lane/u.test(line)), false);
  }
});

test('a goal in review gets a review session: the goal-review role, the review model, its pull request and head', async () => {
  const f = reviewFixture({
    // Repository order, not PR registration order or the lane that asks first.
    goal: { repos: 'memoro,memoro-cli', prs: ['memoro-cli#47', 'memoro#31'] },
    openByRepo: {
      memoro: [{ number: 31, headRefOid: HEAD }],
      'memoro-cli': [{ number: 47, headRefOid: 'def5678abc1234' }],
    },
  });
  f.answer = judges(f, 'merge');
  const runner = createRunner({ deps: f.deps });
  assert.equal((await runner.pass({ repo: 'memoro-cli' })).ran, 0);
  const r = await runner.pass({ repo: 'memoro' });
  assert.equal(r.name, 'goal:prog/judged');
  const [call] = f.calls.sessions;
  assert.equal(call.env.MC_ROLE, 'review-session:goal');
  assert.equal(call.env.MC_REPO, 'memoro');
  assert.equal(call.env.MC_GOAL, 'prog/judged');
  assert.equal(call.env.MC_MODEL, TEST_CATALOG.review[0].model);
  assert.match(call.args.join('\n'), /ROLE review-session:goal/u);
  assert.match(call.prompt, /pull request is #31, at head abc1234def5678/u);
  assert.equal(call.env.MC_REVIEW_HEAD, HEAD, 'the head its mc goal stage merge queues');
  assert.equal(call.env.MC_REVIEW_PR, '31');
  assert.ok(Number.isFinite(Date.parse(call.env.MC_SESSION_STARTED)), 'when it began, for the Stop hook');
  assert.match(call.prompt.split('\n')[0], /Your role says the rest\. The goal has a text and criteria of its own: the section "A goal with criteria of its own" of your role applies\.$/u, 'the first line says where; the brief follows');
  assert.match(call.prompt, /\nCRITERIA 0\/1\n  1 ✗ it works\n      check: a test/u, 'the review is briefed with the goal as mc goal show renders it');
});

test('a review with a PR registered only in the second repository starts there on that PR', async () => {
  const f = reviewFixture({
    goal: { repos: 'memoro-cli,memoro', prs: ['memoro#31'] },
    openByRepo: { memoro: [{ number: 31, headRefOid: HEAD }] },
  });
  f.answer = judges(f, 'merge');
  const runner = createRunner({ deps: f.deps });
  assert.equal((await runner.pass({ repo: 'memoro-cli' })).ran, 0);
  assert.equal(where(f, 'judged'), 'review · ready', 'the first repository lane leaves it for the second');
  assert.equal((await runner.pass({ repo: 'memoro', lane: 1 })).name, 'goal:prog/judged');
  const [call] = f.calls.sessions;
  const cwd = `${GOALS}/judged/memoro`;
  assert.equal(call.cwd, cwd);
  assert.equal(call.env.MC_WORKAREA, cwd);
  assert.equal(call.env.MC_REPO, 'memoro');
  assert.equal(call.env.MC_REVIEW_PR, '31');
  assert.equal(call.env.MC_REVIEW_HEAD, HEAD);
  assert.match(call.prompt, /pull request is #31, at head abc1234def5678/u);
  const current = Object.entries(f.duringSession[0]).find(([path]) => path.includes('/current-'));
  const { repo, lane, worktree } = JSON.parse(current[1]);
  assert.deepEqual({ repo, lane, worktree }, { repo: 'memoro', lane: 1, worktree: cwd });
});

test('a review with no open PR in its registered repository goes to the desk, not to another repository', async () => {
  const f = reviewFixture({
    goal: { repos: 'memoro-cli,memoro', prs: ['memoro#31'] },
    openByRepo: { 'memoro-cli': [{ number: 47, headRefOid: 'def5678abc1234' }] },
  });
  f.answer = judges(f, 'merge');
  const runner = createRunner({ deps: f.deps });
  await runner.pass();
  assert.equal(where(f, 'judged'), 'desk · ready');
  assert.match(goalEntries(f).at(-1).comment, /^in review without an open pull request/u);
  assert.deepEqual(f.calls.sessions, []);
  assert.deepEqual(f.calls.gh.filter(([, ...args]) => args.includes('--head')).map(([repo]) => repo), ['/home/memoro']);
});

test('a goal whose every review candidate is its build model is reviewed on that model, not left waiting', async () => {
  // The review catalog's model and the build session's are the same: claude opus.
  const only = TEST_CATALOG.review.find((candidate) => candidate.tool === 'claude');
  const sameModel = builtBy(`claude ${only.model}`, '2026-08-20T10:00Z');
  const f = reviewFixture({ log: sameModel });
  f.deps.catalog = () => ({ ...structuredClone(TEST_CATALOG), review: [only] });
  f.answer = judges(f, 'merge');
  const r = await createRunner({ deps: f.deps }).pass({ repo: 'memoro' });
  assert.equal(r.name, 'goal:prog/judged');
  const [call] = f.calls.sessions;
  assert.equal(call.env.MC_ROLE, 'review-session:goal');
  assert.deepEqual([call.env.MC_TOOL, call.env.MC_MODEL], ['claude', only.model]);
  assert.equal(f.log.some((line) => /its review waits/u.test(line)), false);
  assert.ok(f.log.some((line) => /review starting .*preferred \(review candidate 1 — claude opus built it, and no other candidate can run on its plan\)/u.test(line)));
});

test('a review\'s own entry is no build entry: the build entry before it is the model passed over', async () => {
  // Built on codex sol, then a review that died: sol is still the builder,
  // so the next review passes sol (candidate 1) for opus (candidate 2).
  const reviewed = `${builtBy('codex gpt-6.2-sol', '2026-08-20T10:00Z')}\n## 2026-08-21T10:00Z · runner · review · ready\n\nComment: the review ended with the goal still in review — a review runs again\n`;
  const f = reviewList(reviewFixture({ log: reviewed }));
  f.deps.capacity.write(capacityWith({ claude: 0.1, codex: 0.1 }));
  f.answer = judges(f, 'merge');
  await createRunner({ deps: f.deps }).pass({ repo: 'memoro' });
  assert.deepEqual([f.calls.sessions[0].env.MC_TOOL, f.calls.sessions[0].env.MC_MODEL], ['claude', 'opus']);
});

test('a goal built on the second review candidate is reviewed on it when the first one\'s plan is spent and its API is off', async () => {
  const f = reviewList(reviewFixture({ log: builtBy('claude opus') }));
  f.deps.capacity.write(capacityWith({ claude: 0.1, codex: 1 }));
  f.answer = judges(f, 'merge');
  assert.equal((await createRunner({ deps: f.deps }).pass({ repo: 'memoro' })).name, 'goal:prog/judged');
  const [call] = f.calls.sessions;
  assert.equal(call.env.MC_ROLE, 'review-session:goal');
  assert.deepEqual([call.env.MC_TOOL, call.env.MC_MODEL], ['claude', 'opus']);
  assert.equal(f.log.some((line) => /its review waits/u.test(line)), false);
});

const SOL_REVIEW = { tool: 'codex', model: 'gpt-6.2-sol', effort: 'high' };
const OPUS_REVIEW = { tool: 'claude', model: 'opus', effort: 'high' };
const LUNA_REVIEW = { tool: 'codex', model: 'gpt-6-luna', effort: 'high' };
/** A catalog whose review list is codex sol then claude opus, and a billing whose codex API is `codexApi`. */
function reviewList(f, { codexApi = false } = {}) {
  f.deps.catalog = () => ({ ...structuredClone(TEST_CATALOG), review: [SOL_REVIEW, OPUS_REVIEW] });
  f.deps.billing = { readMode: () => 'plan', readState: () => ({}), patchState: () => {}, readApi: () => ({ claude: false, codex: codexApi }) };
  return f;
}

test('a goal review passes a first candidate at 100 % with its API off for the next on plan', async () => {
  const f = reviewList(reviewFixture({ log: builtBy('claude haiku') }));
  f.deps.capacity.write(capacityWith({ claude: 0.1, codex: 1 }));
  f.answer = judges(f, 'merge');
  assert.equal((await createRunner({ deps: f.deps }).pass({ repo: 'memoro' })).name, 'goal:prog/judged');
  const [call] = f.calls.sessions;
  assert.equal(call.env.MC_ROLE, 'review-session:goal');
  assert.deepEqual([call.env.MC_TOOL, call.env.MC_MODEL], ['claude', 'opus']);
  assert.equal(f.log.some((line) => /its review waits/u.test(line)), false);
});

test('a goal built on the first review candidate is reviewed by the next one when both have plan left', async () => {
  const f = reviewList(reviewFixture({ log: builtBy('codex gpt-6.2-sol') }));
  f.deps.capacity.write(capacityWith({ claude: 0.1, codex: 0.1 }));
  f.answer = judges(f, 'merge');
  await createRunner({ deps: f.deps }).pass({ repo: 'memoro' });
  assert.deepEqual([f.calls.sessions[0].env.MC_TOOL, f.calls.sessions[0].env.MC_MODEL], ['claude', 'opus']);
  assert.ok(f.log.some((line) => /review starting .* review list: preferred \(review candidate 2 — codex gpt-6\.2-sol built it\)/u.test(line)));
});

test('goal review rereads the catalog: priority outranks headroom when the first candidate built it, and the first choice outranks priority', async () => {
  const f = reviewFixture({ log: builtBy('codex gpt-6-luna') });
  let priority = 'codex';
  f.deps.catalog = () => ({ ...structuredClone(TEST_CATALOG), providerPriority: priority, review: [LUNA_REVIEW, OPUS_REVIEW] });
  f.deps.capacity.write(capacityWith({ claude: 0.1, codex: 0.9 }));
  f.answer = judges(f, 'review');
  const runner = createRunner({ deps: f.deps });
  await runner.pass({ repo: 'memoro' });
  const call = f.calls.sessions[0];
  assert.deepEqual([call.env.MC_TOOL, call.env.MC_MODEL], ['codex', 'gpt-6-luna']);
  assert.ok(f.log.some((line) => /codex provider priority/u.test(line)));
  priority = 'claude';
  f.answer = judges(f, 'merge');
  await runner.pass({ repo: 'memoro' });
  // The catalog's first candidate runs whenever it can: a changed priority no longer outranks it.
  assert.deepEqual(f.calls.sessions.map(c => [c.env.MC_TOOL, c.env.MC_MODEL]), [['codex', 'gpt-6-luna'], ['codex', 'gpt-6-luna']]);
  assert.ok(f.log.some((line) => /review candidate 1, the first choice/u.test(line)));
});

test('a goal review with no candidate on plan goes to the API reserve, and waits while that API is off', async () => {
  const f = reviewList(reviewFixture({ log: builtBy('claude haiku') }));
  f.deps.catalog = () => ({ ...structuredClone(TEST_CATALOG), providerPriority: 'codex', review: [SOL_REVIEW, OPUS_REVIEW] });
  f.deps.capacity.write(capacityWith({ claude: 0.1, codex: 1, refuse: { claude: '2026-08-29T13:00:00Z' } }));
  assert.equal((await createRunner({ deps: f.deps }).pass({ repo: 'memoro' })).ran, 0);
  assert.equal(f.calls.sessions.length, 0);
  assert.ok(f.log.some((line) => /goal:prog\/judged: its review waits — .*codex API off.*claude API off/u.test(line)));
});

test('a review decides: merge is the merger\'s — the runner queues nothing and reads nothing, and starts no session after it', async () => {
  const f = reviewFixture();
  f.answer = judges(f, 'merge');
  const runner = createRunner({ deps: f.deps });
  await runner.pass({ repo: 'memoro' });
  assert.equal(f.calls.rounds.length, 0, 'mc goal stage merge queued it; the runner does not');
  assert.equal(where(f, 'judged'), 'merge · ready');
  assert.equal(goalEntries(f).at(-1).tool, 'claude', 'no runner entry after a review that decided');
  assert.equal((await runner.pass({ repo: 'memoro' })).ran, 0, 'no second review');
  assert.equal(f.calls.sessions.length, 1);
});

test('a rejected goal gets the desk\'s round next, never to a second review first', async () => {
  const f = reviewFixture();
  f.answer = judges(f, 'desk');
  const runner = createRunner({ deps: f.deps });
  await runner.pass({ repo: 'memoro' });
  assert.equal(where(f, 'judged'), 'desk · ready');
  assert.ok(f.files[`${GOALS}/judged/REVIEW.md`], 'REVIEW.md is left');
  f.answer = plans(f, 'judged', 'review');
  assert.equal((await runner.pass({ repo: 'memoro' })).ran, 1);
  const repair = f.calls.sessions.at(-1);
  assert.equal(repair.env.MC_ROLE, 'desk-round');
  assert.match(repair.prompt, /A review rejected it\./u);
  assert.deepEqual(f.calls.sessions.map((call) => call.env.MC_ROLE), ['review-session:goal', 'desk-round']);
  assert.equal(runRows(f.files).at(-1).kind, 'repair');
});

/** A review that wrote a LOG.md entry of its own and ended with the goal still in review, its exit `status`. */
const writesThenDies = (f, status = 1) => () => {
  const path = `${GOALS}/judged/LOG.md`;
  f.files[path] = `${f.files[path]}\n## 2026-08-29T10:00Z · claude opus · review · ready\n\nComment: reading the diff\n`;
  return { status, stdout: '', stderr: '', timedOut: false };
};

test('a review that wrote an entry and dies leaves review · ready with its ending named, and a review runs again; a second that dies waits on Martin', async () => {
  const f = reviewFixture();
  f.answer = writesThenDies(f);
  const runner = createRunner({ deps: f.deps });
  await runner.pass({ repo: 'memoro' });
  assert.equal(where(f, 'judged'), 'review · ready');
  assert.match(goalEntries(f).at(-1).comment, /^the review ended with the goal still in review \(no-json, 0 s\) — a review runs again$/u);
  assert.equal((await runner.pass({ repo: 'memoro' })).ran, 1);
  assert.equal(f.calls.sessions.at(-1).env.MC_ROLE, 'review-session:goal');
  assert.equal(where(f, 'judged'), 'review · Martin');
  assert.match(goalEntries(f).at(-1).comment, /^the review ended with the goal still in review \(no-json, 0 s\), a second time — review recovery cannot continue$/u);
  assert.equal((await runner.pass({ repo: 'memoro' })).ran, 0);
  assert.equal(f.calls.sessions.length, 2);
});

/** The review endings that cut a review short when it wrote nothing: each the first candidate's (`model`), with the list it heads. */
const OPUS_FIRST = [OPUS_REVIEW, LUNA_REVIEW];
const CUT_SHORT_ENDINGS = [
  { why: 'a quota', list: OPUS_FIRST, provider: 'claude', answer: REFUSED_429, note: 'quota' },
  { why: 'a login refusal', list: OPUS_FIRST, provider: 'claude', answer: streamed(apiEndedSession('Not logged in · Please run /login', { api_error_status: null, num_turns: 1 })), note: 'interrupted' },
  { why: 'an offline ending', list: OPUS_FIRST, provider: 'claude', answer: UNREACHABLE, note: 'offline' },
  { why: 'a non-zero exit', list: OPUS_FIRST, provider: 'claude', answer: () => ({ status: 1, stdout: '', stderr: '', timedOut: false }), note: 'no-json' },
  { why: 'a codex non-zero exit', list: [LUNA_REVIEW, OPUS_REVIEW], provider: 'codex', answer: () => ({ status: 1, stdout: '', stderr: 'stream disconnected', timedOut: false }), note: 'failed', turns: '-' },
];

test('a review cut short by its provider writes nothing and runs again; its model, cut short twice in a row, is set aside and another reviews', async () => {
  for (const { why, list, provider, answer, note, turns } of CUT_SHORT_ENDINGS) {
    const [first, second] = list;
    const f = reviewFixture({ log: builtBy('claude haiku') });
    f.deps.catalog = () => ({ ...structuredClone(TEST_CATALOG), review: list });
    f.deps.billing = { readMode: () => 'plan', readState: () => ({}), patchState: () => {}, readApi: () => ({ claude: false, codex: false }) };
    let clock = ROUTING_NOW.getTime();
    f.deps.now = () => new Date(clock);
    f.deps.capacity.write(capacityWith({ claude: 0.1, codex: 0.1 }));
    f.answer = (call) => (call.env.MC_MODEL === first.model ? answer(call) : judges(f, 'merge')(call));
    const runner = createRunner({ deps: f.deps });
    const logBefore = f.files[`${GOALS}/judged/LOG.md`];
    // The provider answers again before the next pick: its own refusal (a quota, a login) is lifted, nothing else.
    const next = async () => {
      clock += 5 * 60_000;
      f.deps.capacity.write(applyRefusal(f.deps.capacity.read(), provider, null));
      return runner.pass({ repo: 'memoro' });
    };
    assert.equal((await runner.pass({ repo: 'memoro' })).ran, 1, why);
    for (const round of [1, 2]) {
      if (round === 2) assert.equal((await next()).ran, 1, why);
      assert.deepEqual([f.calls.sessions.at(-1).env.MC_TOOL, f.calls.sessions.at(-1).env.MC_MODEL], [first.tool, first.model], `${why}: review ${round} is the first candidate's`);
      assert.equal(where(f, 'judged'), 'review · ready', `${why}: review ${round}`);
      assert.equal(f.files[`${GOALS}/judged/LOG.md`], logBefore, `${why}: review ${round} leaves no entry, from afterReview or goalWithoutWord`);
      assert.equal(f.log.filter((line) => line.includes(`goal:prog/judged: review cut short by ${first.tool}:${first.model} (${note}, 0 s) — no answer about the goal, it runs again`)).length, round, why);
      assert.match(runRows(f.files).at(-1).note, new RegExp(`^${note},no-log$`, 'u'), why);
      if (turns) assert.equal(runRows(f.files).at(-1).turns, turns, why);
    }
    assert.ok(f.log.some((line) => line.endsWith(`${first.tool}:${first.model} set aside until 2026-08-29T10:35:00Z — two sessions cut short in a row`)), why);
    assert.equal((await next()).ran, 1, why);
    assert.deepEqual([f.calls.sessions.at(-1).env.MC_TOOL, f.calls.sessions.at(-1).env.MC_MODEL], [second.tool, second.model], `${why}: the third review is another model's`);
    assert.equal(f.calls.sessions.filter((call) => call.env.MC_MODEL === first.model).length, 2, `${why}: the set-aside model is not launched a third time`);
    assert.equal(where(f, 'judged'), 'merge · ready', `${why}: the goal never waits on Martin`);
  }
});

test('a review of the same model that is not cut short resets its count: one cut short after it does not set it aside', async () => {
  const f = reviewFixture({ log: builtBy('claude haiku') });
  f.deps.catalog = () => ({ ...structuredClone(TEST_CATALOG), review: [OPUS_REVIEW] });
  f.deps.capacity.write(capacityWith({ claude: 0.1, codex: 0.1 }));
  const runner = createRunner({ deps: f.deps });
  const fails = () => ({ status: 1, stdout: '', stderr: '', timedOut: false });
  f.answer = fails;
  await runner.pass({ repo: 'memoro' });
  f.answer = writesThenDies(f);
  await runner.pass({ repo: 'memoro' });
  assert.match(goalEntries(f).at(-1).comment, /^the review ended with the goal still in review \(no-json, 0 s\) — a review runs again$/u);
  f.answer = fails;
  await runner.pass({ repo: 'memoro' });
  assert.equal(f.log.some((line) => /set aside/u.test(line)), false, 'a cut-short, a written, a cut-short: never two in a row');
  assert.equal(where(f, 'judged'), 'review · ready');
  assert.deepEqual(f.calls.sessions.map((call) => call.env.MC_MODEL), ['opus', 'opus', 'opus']);
  assert.deepEqual(f.deps.capacity.read().providers.claude.model_cut_short, { opus: 1 }, 'the count beside the refusals holds the last cut-short alone');
  assert.equal(f.deps.capacity.read().providers.claude.model_refusals.opus, undefined);
});

/** Claude's answers to the tool calls the host refused, as the 2026-11-13 streams and their `.json.err` have them. */
const HOST_REFUSALS = [
  { tool: 'Bash', text: 'This command requires approval' },
  { tool: 'Read', text: "Claude requested permissions to read from /home/martin/mc/programs/prog/goals/mute/LOG.md, but you haven't granted it yet." },
  { tool: 'Bash', text: 'This Bash command contains multiple operations. The following part requires approval: mc goal show prog/mute' },
];
const UNTRUSTED_ERR = 'Ignoring 80 permissions.allow entries from .claude/settings.json: this workspace has not been trusted. Run Claude Code interactively here once and accept the trust dialog, or set projects["/home/martin/mc/repos/memoro.git"].hasTrustDialogAccepted: true in /home/martin/.claude.json.\n';
/**
 * A claude session whose every tool call the host refused: it wrote nothing, and exited 0. `results` are its tool
 * results; one marked `allowed` is a result the host let through.
 */
const hostRefusedSession = (results = HOST_REFUSALS) => () => {
  const id = (i) => `toolu_refused_${i}`;
  const events = [
    { type: 'system', subtype: 'init', session_id: 'sid-host' },
    ...results.flatMap(({ tool, text, allowed = false }, i) => [
      { type: 'assistant', message: { content: [{ type: 'tool_use', id: id(i), name: tool, input: {} }] } },
      { type: 'user', message: { content: [{ type: 'tool_result', content: text, is_error: !allowed, tool_use_id: id(i) }] } },
    ]),
    { type: 'result', subtype: 'success', is_error: false, num_turns: results.length + 1, session_id: 'sid-host', result: 'I could not run any tool.', usage: { input_tokens: 1, output_tokens: 2, cache_read_input_tokens: 3, cache_creation_input_tokens: 4 },
      permission_denials: results.flatMap(({ tool, allowed = false }, i) => (allowed ? [] : [{ tool_name: tool, tool_use_id: id(i), tool_input: {} }])) },
  ];
  return { status: 0, stdout: `${events.map((event) => JSON.stringify(event)).join('\n')}\n`, stderr: UNTRUSTED_ERR, timedOut: false };
};
/** Build on claude opus, else codex luna, on plan only, both with room. */
function hostRouted(f) {
  f.deps.catalog = () => ({ ...structuredClone(TEST_CATALOG), build: [{ tool: 'claude', model: 'opus', effort: 'high' }, { tool: 'codex', model: 'gpt-6-luna', effort: 'high' }] });
  f.deps.billing = { readMode: () => 'plan', readState: () => ({}), patchState: () => {}, readApi: () => ({ claude: false, codex: false }) };
  f.deps.capacity.write(capacityWith({ claude: 0.1, codex: 0.1 }));
  return f;
}

test('a claude session whose every tool the host refused is host-refused: no entry, no step toward the silent builds, a claude refusal, and a codex goal still launches', async () => {
  const f = hostRouted(goalFixture({ mute: { log: goalLog('2026-08-20T10:00Z') } }));
  let clock = ROUTING_NOW.getTime();
  f.deps.now = () => new Date(clock);
  f.answer = (call) => (call.env.MC_TOOL === 'claude' ? hostRefusedSession()(call) : logsItself(f, 'mute')(call));
  const runner = createRunner({ deps: f.deps });
  const logBefore = f.files[`${GOALS}/mute/LOG.md`];
  // Three refused builds, the claude refusal lifted before each: three silent builds would set the goal Martin.
  for (const round of [1, 2, 3]) {
    if (round > 1) { clock += 5 * 60_000; f.deps.capacity.write(applyRefusal(f.deps.capacity.read(), 'claude', null)); }
    assert.equal((await runner.pass({ repo: 'memoro' })).ran, 1);
    assert.equal(f.calls.sessions.at(-1).env.MC_TOOL, 'claude', `build ${round} is claude's`);
    assert.equal(runRows(f.files).at(-1).note, 'host-refused', `build ${round}`);
    assert.equal(f.files[`${GOALS}/mute/LOG.md`], logBefore, `build ${round} leaves no runner entry`);
    assert.equal(where(f, 'mute'), 'build · ready', `build ${round}`);
    assert.equal(f.log.filter((line) => line.includes('goal:prog/mute: build refused every tool by the host — no answer about the goal, it runs again')).length, round);
    assert.equal(f.deps.capacity.read().providers.claude.refusal_until, new Date(clock + 60_000 * 2 ** (round - 1)).toISOString(), `build ${round} refuses claude for the offline backoff, doubling`);
  }
  assert.equal(buildSessionCount(parseLog(f.files[`${GOALS}/mute/LOG.md`])), buildSessionCount(parseLog(logBefore)), 'the build count is unchanged');
  assert.equal(f.log.filter((line) => line.endsWith('claude set aside — the host refuses its tools: every tool call of goal:prog/mute was refused')).length, 1, 'said once, when it starts');
  // Claude is refused: the goal's next build runs on codex.
  assert.equal((await runner.pass({ repo: 'memoro' })).ran, 1);
  assert.deepEqual([f.calls.sessions.at(-1).env.MC_TOOL, f.calls.sessions.at(-1).env.MC_MODEL], ['codex', 'gpt-6-luna']);
  assert.equal(runRows(f.files).at(-1).note.includes('host-refused'), false);
  assert.equal(f.calls.sessions.filter((call) => call.env.MC_TOOL === 'claude').length, 3);
  assert.equal(f.log.some((line) => / set aside until /u.test(line)), false, 'host-refused builds set no model aside');
  assert.deepEqual(f.deps.capacity.read().providers.claude.model_cut_short ?? {}, {}, 'and leave the cut-short count alone');
});

/** Codex's revoked login of 2026-11-22, as its stream and stderr have it: a `login` interruption. */
const CODEX_LOGIN = () => {
  const recorded = (name) => readFileSync(new URL(`../fixtures/codex/revoked-login-20261122T101009Z.${name}`, import.meta.url), 'utf8');
  return { status: 1, stdout: recorded('jsonl'), stderr: recorded('json.err'), timedOut: false };
};
/** A Claude stream the API ended with a 500: none of quota, login or offline, so the reader names it `server`. */
const SERVER_500 = streamed(apiEndedSession('API Error: 500 {"type":"error","error":{"type":"api_error","message":"Internal server error"}}', { api_error_status: 500 }));
const OPUS_BUILD = { tool: 'claude', model: 'opus', effort: 'high' };
const LUNA_BUILD = { tool: 'codex', model: 'gpt-6-luna', effort: 'high' };
/** The provider endings that cut a build short: the first candidate's ending (`claude`, or codex's login), with the list it heads. */
const BUILD_CUT_SHORT = [
  { why: 'a quota', list: [OPUS_BUILD, LUNA_BUILD], claude: REFUSED_429 },
  { why: 'a codex login refusal', list: [LUNA_BUILD, OPUS_BUILD], claude: REFUSED_429 },
  { why: 'a claude server interruption', list: [OPUS_BUILD, LUNA_BUILD], claude: SERVER_500 },
];

test('a build cut short by its provider writes no entry and is no step toward the silent-build stop; two of one model in a row set it aside', async () => {
  for (const { why, list, claude } of BUILD_CUT_SHORT) {
    const [first, second] = list;
    const f = hostRouted(goalFixture({ mute: { log: goalLog('2026-08-20T10:00Z') } }));
    f.deps.catalog = () => ({ ...structuredClone(TEST_CATALOG), build: list });
    let clock = ROUTING_NOW.getTime();
    f.deps.now = () => new Date(clock);
    // Every build writes nothing: claude's ends on the case's ending, codex's on its revoked login.
    f.answer = (call) => (call.env.MC_TOOL === 'codex' ? CODEX_LOGIN() : claude(call));
    const runner = createRunner({ deps: f.deps });
    const logBefore = f.files[`${GOALS}/mute/LOG.md`];
    for (const round of [1, 2, 3]) {
      // The provider answers again before the next pick: its own refusal is lifted, a model set aside is not.
      if (round > 1) {
        clock += 5 * 60_000;
        f.deps.capacity.write(applyRefusal(applyRefusal(f.deps.capacity.read(), 'claude', null), 'codex', null));
      }
      assert.equal((await runner.pass({ repo: 'memoro' })).ran, 1, `${why}: build ${round}`);
      const model = round < 3 ? first : second;
      assert.deepEqual([f.calls.sessions.at(-1).env.MC_TOOL, f.calls.sessions.at(-1).env.MC_MODEL], [model.tool, model.model], `${why}: build ${round} is ${model.model}'s`);
      assert.equal(where(f, 'mute'), 'build · ready', `${why}: build ${round}`);
      assert.equal(f.files[`${GOALS}/mute/LOG.md`], logBefore, `${why}: build ${round} leaves no runner entry`);
      const note = runRows(f.files).at(-1).note.replace(/,no-log$/u, '');
      assert.equal(f.log.filter((line) => line.endsWith(`goal:prog/mute: build cut short by ${model.tool}:${model.model} (${note}, 0 s) — no answer about the goal, it runs again`)).length,
        round < 3 ? round : 1, `${why}: build ${round} says it was cut short`);
    }
    assert.equal(f.log.filter((line) => line.endsWith(`${first.tool}:${first.model} set aside until 2026-08-29T10:35:00Z — two sessions cut short in a row`)).length, 1, `${why}: the second sets ${first.model} aside`);
    assert.deepEqual(f.deps.capacity.read().providers[first.tool].model_set_aside, [first.model], `${why}: marked as set aside, so no usage read lifts it`);
    assert.equal(f.calls.sessions.length, 3, why);
    assert.equal(buildSessionCount(parseLog(f.files[`${GOALS}/mute/LOG.md`])), buildSessionCount(parseLog(logBefore)), `${why}: the build count is unchanged`);
  }
});

test('a claude session with one tool result the host allowed, or one that wrote its entry, is not host-refused', async () => {
  for (const [why, answer] of [
    ['one allowed result', () => hostRefusedSession([...HOST_REFUSALS, { tool: 'Read', text: '1\tconst a = 1;', allowed: true }])],
    ['an entry written', (f) => logsItself(f, 'mute', hostRefusedSession())],
  ]) {
    const f = hostRouted(goalFixture({ mute: { log: goalLog('2026-08-20T10:00Z') } }));
    f.answer = answer(f);
    await createRunner({ deps: f.deps }).pass({ repo: 'memoro' });
    assert.notEqual(runRows(f.files).at(-1).note, 'host-refused', why);
    assert.equal(f.deps.capacity.read().providers.claude.refusal_until, null, why);
    assert.equal(f.log.some((line) => /claude set aside/u.test(line)), false, why);
  }
});

/** The live host's Claude settings (2026-11-24): unscoped Bash and Read, and its additional directories. */
const LIVE_SETTINGS = { permissions: { allow: ['Bash', 'Read', 'Edit', 'Write', 'Glob', 'Grep', 'WebFetch', 'WebSearch'], additionalDirectories: ['/h/mc', '/h/.memoro', '/h/.claude/skills', '/tmp'] } };
const HOST_ENV = { HOME: '/h', MC_WORK_ROOT: '/h/mc' };
const trustedConfig = (...untrusted) => ({ projects: Object.fromEntries(['memoro', 'memoro-cli'].map((repo) => [`/h/mc/repos/${repo}.git`, { hasTrustDialogAccepted: !untrusted.includes(repo) }])) });
/** A host whose `~/.claude/settings.json` and `~/.claude.json` are the mutable `host.settings` and `host.config`. */
function hostFiles(host) {
  return {
    env: HOST_ENV,
    read: (path) => (path === '/h/.claude/settings.json' ? (host.settings == null ? null : JSON.stringify(host.settings))
      : path === '/h/.claude.json' ? JSON.stringify(host.config) : null),
    list: (dir) => (dir === '/h/mc/repos' ? ['memoro-cli.git', 'memoro.git', 'README'] : []),
  };
}

test('the host check reads what a headless claude launch relies on: Bash, reading ~/mc and the skills, and every repository trusted', () => {
  const missing = (settings, config = trustedConfig()) => claudeHostMissing(hostFiles({ settings, config }));
  assert.equal(missing(LIVE_SETTINGS), null, 'the live host\'s shape passes');
  assert.equal(missing({ permissions: { allow: ['Bash', 'Read(~/mc/**)', 'Read(//h/.claude/skills/**)'] } }), null, 'scoped reads that cover both pass');
  assert.equal(missing({ permissions: { allow: ['Read'] } }), '~/.claude/settings.json does not allow Bash');
  assert.equal(missing({ permissions: { allow: ['Bash', 'Read'], deny: ['Bash'] } }), '~/.claude/settings.json does not allow Bash');
  assert.equal(missing({ permissions: { allow: ['Bash', 'Read(~/mc/**)'] } }), '~/.claude/settings.json does not allow reading ~/mc and ~/.claude/skills');
  assert.equal(missing({}), '~/.claude/settings.json does not allow Bash; ~/.claude/settings.json does not allow reading ~/mc and ~/.claude/skills', 'no permissions block, as on 2026-11-13');
  assert.equal(missing(null), '~/.claude/settings.json cannot be read');
  assert.equal(missing(LIVE_SETTINGS, trustedConfig('memoro')), '~/mc/repos/memoro.git is not trusted in ~/.claude.json');
});

test('settings without Bash, or an untrusted repository, refuse claude before launch with the line; a fixed file clears it, and the live shape refuses nothing', async () => {
  const f = hostRouted(goalFixture({ a: {}, b: {}, c: {}, d: {}, e: {} }));
  f.answer = endsGoal(f);
  const host = { settings: { permissions: { allow: ['Read', 'Edit'] } }, config: trustedConfig() };
  f.deps.claudeHost = () => claudeHostMissing(hostFiles(host));
  const runner = createRunner({ deps: f.deps });
  const tools = () => f.calls.sessions.map((call) => call.env.MC_TOOL);
  const setAside = (what) => f.log.filter((line) => line.endsWith(`claude set aside — the host refuses its tools: ${what}`)).length;
  const usable = () => f.log.filter((line) => line.endsWith('claude usable again — the host allows its tools')).length;

  await runner.pass({ repo: 'memoro' });
  await runner.pass({ repo: 'memoro' });
  assert.deepEqual(tools(), ['codex', 'codex'], 'no claude session is spent');
  assert.equal(setAside('~/.claude/settings.json does not allow Bash'), 1, 'said once, when it starts');
  assert.ok(f.deps.capacity.read().providers.claude.refusal_until);

  host.settings = LIVE_SETTINGS;
  await runner.pass({ repo: 'memoro' });
  assert.equal(tools().at(-1), 'claude', 'the fixed file: claude launches again');
  assert.equal(usable(), 1);
  assert.equal(f.deps.capacity.read().providers.claude.refusal_until, null);

  host.config = trustedConfig('memoro-cli');
  await runner.pass({ repo: 'memoro' });
  assert.equal(tools().at(-1), 'codex');
  assert.equal(setAside('~/mc/repos/memoro-cli.git is not trusted in ~/.claude.json'), 1);

  host.config = trustedConfig();
  await runner.pass({ repo: 'memoro' });
  assert.equal(tools().at(-1), 'claude');
  assert.equal(usable(), 2);
  assert.deepEqual(tools(), ['codex', 'codex', 'claude', 'codex', 'claude']);
});

test('a passing host check clears only the refusal it set: a claude quota refusal stays', async () => {
  const f = hostRouted(goalFixture({ a: {}, b: {} }));
  f.answer = endsGoal(f);
  f.deps.claudeHost = () => claudeHostMissing(hostFiles({ settings: LIVE_SETTINGS, config: trustedConfig() }));
  f.deps.capacity.write(applyRefusal(f.deps.capacity.read(), 'claude', '2026-08-29T13:00:00Z'));
  await createRunner({ deps: f.deps }).pass({ repo: 'memoro' });
  assert.equal(f.calls.sessions.at(-1).env.MC_TOOL, 'codex');
  assert.equal(f.deps.capacity.read().providers.claude.refusal_until, '2026-08-29T13:00:00Z');
  assert.equal(f.log.some((line) => /claude (set aside|usable again)/u.test(line)), false);
});

test('a host check refusal records the cause host, and a later quota refusal over it leaves host', async () => {
  const f = hostRouted(goalFixture({ a: {}, b: {} }));
  f.answer = endsGoal(f);
  f.deps.claudeHost = () => claudeHostMissing(hostFiles({ settings: { permissions: { allow: ['Read'] } }, config: trustedConfig() }));
  await createRunner({ deps: f.deps }).pass({ repo: 'memoro' });
  const held = f.deps.capacity.read().providers.claude;
  assert.equal(held.refusal_cause, 'host');
  const later = new Date(Date.parse(held.refusal_until) + 3_600_000).toISOString();
  f.deps.capacity.write(applyRefusal(f.deps.capacity.read(), 'claude', later, null, f.deps.now(), 'quota'));
  const after = f.deps.capacity.read().providers.claude;
  assert.deepEqual([after.refusal_cause, after.refusal_until, after.refusal_since], ['host', held.refusal_until, held.refusal_since]);
});

/** A held claude quota refusal ending five hours from now, and settings that refuse claude: `{ f, host, quota, runner }`. */
function hostOverQuota() {
  const f = hostRouted(goalFixture({ a: {}, b: {}, c: {} }));
  f.answer = endsGoal(f);
  const host = { settings: { permissions: { allow: ['Read'] } }, config: trustedConfig() };
  f.deps.claudeHost = () => claudeHostMissing(hostFiles(host));
  const seen = f.deps.now();
  const quota = new Date(seen.getTime() + 5 * 3_600_000).toISOString();
  f.deps.capacity.write(applyRefusal(f.deps.capacity.read(), 'claude', quota, null, seen, 'quota'));
  return { f, host, quota, seen: seen.toISOString(), runner: createRunner({ deps: f.deps }) };
}

test('a host check refusal over a later quota refusal takes the cause host, and a clean usage read leaves claude refused by the host', async () => {
  const { f, host, runner } = hostOverQuota();
  await runner.pass({ repo: 'memoro' });
  assert.equal(f.deps.capacity.read().providers.claude.refusal_cause, 'host', 'the host refusal is recorded over the quota');
  const at = f.deps.now();
  // Below codex's 10 %, so the chooser's headroom does not decide the last launch.
  const sevenDay = { fraction_used: 0.05, resets_at: new Date(at.getTime() + 3 * 86_400_000).toISOString() };
  f.deps.refreshClaude = makeClaudeUsageReader({ env: {}, now: f.deps.now, collect: async () => ({ ok: true, windows: { five_hour: null, seven_day: sevenDay }, unread: { five_hour: 'absent' } }), lock: (_root, fn) => fn(), capacity: f.deps.capacity, billing: f.deps.billing });
  f.deps.refreshCodex = async () => ({ ok: false, why: 'not in this case' });
  f.deps.every = () => () => {};
  // Claude last read twenty minutes ago, so the ticker's read is due.
  const held = f.deps.capacity.read();
  f.deps.capacity.write(applyObservation(held, 'claude', { windows: held.providers.claude.windows }, new Date(at.getTime() - 20 * 60_000)));
  runner.startCapacityTicker();
  for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve));
  assert.match(f.files['/w/runner/log/runner.log'], /claude capacity read — its subscription windows are noted; not read: five_hour \(absent\)$/mu);
  const read = providerAt(f.deps.capacity.read(), 'claude', f.deps.now());
  assert.equal(read.refusal_cause, 'host', 'the clean read leaves the host refusal');
  assert.equal(f.log.some((line) => line.includes('claude usable again — its usage read')), false, 'claude is not said usable while the host refuses it');
  await runner.pass({ repo: 'memoro' });
  assert.deepEqual(f.calls.sessions.map((call) => call.env.MC_TOOL), ['codex', 'codex'], 'no claude session is spent on the host refusal');
  host.settings = LIVE_SETTINGS;
  await runner.pass({ repo: 'memoro' });
  assert.equal(f.calls.sessions.at(-1).env.MC_TOOL, 'claude', 'the read lifted the quota under it: the passing check leaves claude usable');
  assert.equal(f.deps.capacity.read().providers.claude.refusal_until, null);
});

test('a passing host check brings back the quota refusal the host refusal was written over', async () => {
  const { f, host, quota, seen, runner } = hostOverQuota();
  await runner.pass({ repo: 'memoro' });
  assert.equal(f.deps.capacity.read().providers.claude.refusal_cause, 'host');
  host.settings = LIVE_SETTINGS;
  await runner.pass({ repo: 'memoro' });
  const claude = f.deps.capacity.read().providers.claude;
  assert.deepEqual([claude.refusal_until, claude.refusal_cause, claude.refusal_since], [quota, 'quota', seen], 'the quota refusal is back, its end and first instant whole');
  assert.deepEqual(f.calls.sessions.map((call) => call.env.MC_TOOL), ['codex', 'codex']);
});

/** Makes `worktree`'s `git status --porcelain` answer `tree.lines`, as a fault left in it would; `tree` is mutable. */
function dirtyTree(f, worktree, lines = []) {
  const tree = { lines };
  const git = f.deps.git;
  f.deps.git = (cwd, args) => (cwd === worktree && args.join(' ') === 'status --porcelain'
    ? { ok: true, stdout: tree.lines.map((line) => `${line}\n`).join(''), stderr: '' }
    : git(cwd, args));
  return tree;
}

test('a review on a dirty goal worktree starts no session: the goal is review · Martin, its reason naming the worktree and the changed paths; clean, it is reviewed', async () => {
  const f = reviewFixture();
  f.answer = judges(f, 'merge');
  const worktree = `${GOALS}/judged/memoro`;
  const tree = dirtyTree(f, worktree, [' M src/mc/runner-lock.js', '?? probe.js']);
  const runner = createRunner({ deps: f.deps });
  await runner.pass({ repo: 'memoro' });
  assert.equal(f.calls.sessions.length, 0, 'no session of any kind starts on the dirty tree');
  assert.equal(where(f, 'judged'), 'review · Martin');
  const reason = goalEntries(f).at(-1).comment;
  assert.match(reason, /^the review did not start: /u);
  assert.ok(reason.includes(worktree) && reason.includes('src/mc/runner-lock.js') && reason.includes('probe.js'), reason);
  tree.lines = [];
  f.files[`${GOALS}/judged/GOAL.json`] = withGoal(f.files[`${GOALS}/judged/GOAL.json`], { stage: 'review', status: 'ready' });
  await runner.pass({ repo: 'memoro' });
  assert.equal(f.calls.sessions.length, 1);
  assert.equal(f.calls.sessions[0].env.MC_ROLE, 'review-session:goal', 'a clean tree is reviewed as before');
});

test('a review that dies with its tree left dirty logs the dirty paths in the entry the runner writes', async () => {
  const f = reviewFixture();
  const tree = dirtyTree(f, `${GOALS}/judged/memoro`);
  const dies = writesThenDies(f);
  f.answer = () => {
    tree.lines = [' M src/mc/runner-lock.js'];
    return dies();
  };
  await createRunner({ deps: f.deps }).pass({ repo: 'memoro' });
  assert.equal(where(f, 'judged'), 'review · ready');
  assert.match(goalEntries(f).at(-1).comment, /^the review ended with the goal still in review \(no-json, 0 s\) — a review runs again; worktree not clean — .*src\/mc\/runner-lock\.js$/u);
});

test('a review without a pull request goes once to the desk, then stops for Martin; a review entry between them gives no second round', async () => {
  const f = reviewFixture({ pr: null });
  const runner = createRunner({ deps: f.deps });
  const ready = () => {
    f.files[`${GOALS}/judged/GOAL.json`] = withGoal(f.files[`${GOALS}/judged/GOAL.json`], { stage: 'review', status: 'ready' });
    f.files[`${GOALS}/judged/LOG.md`] += '\n## 2026-08-29T09:59Z · codex model · review · ready · by desk\n\nDone: published\n';
  };
  await runner.pass({ repo: 'memoro' });
  assert.equal(f.calls.sessions.filter((call) => call.env.MC_ROLE === 'review-session:goal').length, 0);
  assert.equal(where(f, 'judged'), 'desk · ready');
  assert.match(goalEntries(f).at(-1).comment, /^in review without an open pull request/u);
  ready();
  await runner.pass({ repo: 'memoro' });
  assert.equal(where(f, 'judged'), 'review · Martin');
  assert.match(goalEntries(f).at(-1).comment, /^in review without an open pull request after its round at the desk/u);
  f.files[`${GOALS}/judged/LOG.md`] += '\n## 2026-08-29T10:00Z · codex model · review · ready · by review\n\nDone: reviewed\n';
  ready();
  await runner.pass({ repo: 'memoro' });
  assert.equal(where(f, 'judged'), 'review · Martin');
});

test('a review after a rejection is told the first review\'s heads and failed items; the first review, and one after an old-form REVIEW.md, is not', async () => {
  const prompts = [];
  for (const verdict of [VERDICT, null, 'Found: the page is slow.\n']) {
    const f = reviewFixture({ log: verdict === null ? builtBy('codex gpt-6.2-sol') : `${rejectedLog()}\n${builtBy('codex gpt-6.2-sol')}` });
    if (verdict !== null) f.files[`${GOALS}/judged/REVIEW.md`] = verdict;
    await createRunner({ deps: f.deps }).pass({ repo: 'memoro' });
    prompts.push(f.calls.sessions.find((call) => call.env.MC_ROLE === 'review-session:goal').prompt);
  }
  assert.match(prompts[0], /The previous review judged:\nhead: memoro abc1234\nIts NOT OK items:\ncriterion 1: NOT OK — the case is missing/u);
  assert.doesNotMatch(prompts[1], /previous review/u, 'a first review is a whole review');
  assert.doesNotMatch(prompts[2], /previous review/u, 'an old REVIEW.md without a head line gives a whole review');
});

test('a goal a person moved to merge and back after a rejection is not a repair: it is built as any build, on its class', async () => {
  const moved = `${rejectedLog()}\n## 2026-08-28T11:00Z · person · merge · ready\n\nDone: merged by hand\n\n## 2026-08-28T12:00Z · person · build · ready\n\nDone: back to build\n`;
  const f = goalFixture({ stuck: { stage: 'build', verdict: VERDICT, log: moved } });
  f.answer = plans(f, 'stuck', 'review');
  await createRunner({ deps: f.deps }).pass({ repo: 'memoro' });
  assert.equal(f.calls.sessions[0].env.MC_ROLE, 'build-session:goal');
  assert.doesNotMatch(f.calls.sessions[0].prompt, /repair build/u);
  assert.equal(runRows(f.files)[0].kind, 'build-goal');
  const plain = goalFixture({ stuck: { stage: 'build', log: '## 2026-08-28T09:00Z · claude opus · build · ready\n\nDone: begun\n' } });
  plain.answer = plans(plain, 'stuck', 'review');
  await createRunner({ deps: plain.deps }).pass({ repo: 'memoro' });
  assert.equal(runRows(plain.files)[0].kind, 'build-goal', 'a build with no rejection is routed on its class');
});

/* The untouched areas the branch changed, listed in the review prompt by the function the move out of review checks with. */
const OPS_AREAS = (paths, more = [], seen = false) => JSON.stringify({ schema_version: 1, areas: [{ id: 'ops', name: 'Operations', covers: 'deploys', standards: ['docs/technical/ops.md'], paths, questions: [{ when: 'always', ask: 'Does anything deploy?' }], ...(seen ? { seen: true } : {}) }, ...more] });
function trippedReview({ repos = ['memoro'], obligations, paths = { memoro: ['src/ops'] }, diffs = {}, sources = [], seen = false }) {
  const f = reviewFixture();
  f.files[`${GOALS}/judged/GOAL.json`] = goalJsonV2({ stage: 'review', repos, obligations });
  for (const repo of repos.slice(1)) f.dirs.add(`${GOALS}/judged/${repo}`);
  const base = f.deps.git;
  f.deps.git = (cwd, args) => {
    const repo = repos.find((one) => cwd === `${GOALS}/judged/${one}`);
    if (repo && args[0] === 'show' && args[1] === 'origin/main:.mc/areas.json') return { ok: true, stdout: OPS_AREAS(paths[repo] ?? [], sources, seen) };
    if (repo && args[0] === 'diff') return { ok: true, stdout: (diffs[repo] ?? []).join('\n') };
    if (repo && repo !== repos[0] && args[0] === 'rev-parse' && args[1] === 'HEAD') return { ok: true, stdout: 'second0head\n' };
    return base(cwd, args);
  };
  return f;
}
const untouchedOps = (repo) => ({ area: `${repo}/ops`, stand: 'untouched', text: 'Nothing deploys.' });
const reviewPrompt = async (f) => {
  await createRunner({ deps: f.deps }).pass({ repo: 'memoro' });
  if (!f.calls.sessions.length) throw new Error(`no session: ${f.log.join(' | ')}`);
  return f.calls.sessions.find((call) => call.env.MC_ROLE === 'review-session:goal').prompt;
};

test('the review prompt lists an untouched area a diff file is under, with the file, and none for a diff that touches no such path', async () => {
  const hit = await reviewPrompt(trippedReview({ obligations: [untouchedOps('memoro')], diffs: { memoro: ['src/ops/deploy.js', 'src/other.js'] } }));
  assert.match(hit, /write an `untouched <area>` line for each:\nmemoro\/ops: src\/ops\/deploy\.js\b(?!, src\/other)/u);
  const miss = await reviewPrompt(trippedReview({ obligations: [untouchedOps('memoro')], diffs: { memoro: ['src/other.js', 'README.md'] } }));
  assert.doesNotMatch(miss, /write an `untouched <area>` line/u);
});

test('a source area with a diff file under its paths is not in the review prompt\'s list, also when the goal holds an older untouched stand on it', async () => {
  const games = { id: 'games', name: 'Games', covers: 'the games', standards: [], paths: ['src/games'], questions: [], page: 'docs/areas/games.md' };
  const prompt = await reviewPrompt(trippedReview({
    obligations: [untouchedOps('memoro'), { area: 'memoro/games', stand: 'untouched', text: 'An older stand.' }], sources: [games],
    diffs: { memoro: ['src/ops/deploy.js', 'src/games/play.js'] },
  }));
  assert.match(prompt, /write an `untouched <area>` line for each:\nmemoro\/ops: src\/ops\/deploy\.js\n/u);
  assert.doesNotMatch(prompt, /memoro\/games: /u);
});

test('a file under a touched area\'s paths is not listed; a second repository\'s file under an untouched area is', async () => {
  const touched = await reviewPrompt(trippedReview({
    obligations: [{ area: 'memoro/ops', stand: 'touched', text: 'It deploys.', standard: 'memoro/docs/technical/ops.md#Deploy' }],
    diffs: { memoro: ['src/ops/deploy.js'] },
  }));
  assert.doesNotMatch(touched, /write an `untouched <area>` line/u);
  const two = await reviewPrompt(trippedReview({
    repos: ['memoro', 'memoro-cli'], obligations: [untouchedOps('memoro-cli')], paths: { memoro: ['src/ops'], 'memoro-cli': ['lib/ops'] },
    diffs: { memoro: ['src/ops/own.js'], 'memoro-cli': ['lib/ops/other.js'] },
  }));
  assert.match(two, /memoro-cli\/ops: lib\/ops\/other\.js/u);
  assert.doesNotMatch(two, /^memoro\/ops: /mu);
});

test('the prompt\'s list of tripped areas and the move out of review\'s check come from one function', async () => {
  const f = trippedReview({ obligations: [untouchedOps('memoro')], diffs: { memoro: ['src/ops/deploy.js'] } });
  const prompt = await reviewPrompt(f);
  const goal = parseGoal(f.files[`${GOALS}/judged/GOAL.json`]);
  const found = trippedAreas({ goal, dir: `${GOALS}/judged`, head: HEAD, git: f.deps.git, exists: () => true });
  assert.deepEqual(found.tripped, [{ area: 'memoro/ops', repo: 'memoro', files: ['src/ops/deploy.js'] }]);
  assert.ok(prompt.includes(`${found.tripped[0].area}: ${found.tripped[0].files.join(', ')}`), 'the prompt lists what the function returns');
  // The move to merge asks the same function: without the line it names the area the prompt listed.
  f.files[`${GOALS}/judged/REVIEW.md`] = `head: memoro ${HEAD}\ncriterion 1: OK\n`;
  const out = [];
  const rc = await goalCommand(['stage', 'merge'], {
    ...f.deps, env: { ...f.calls.sessions.find((call) => call.env.MC_ROLE === 'review-session:goal').env }, home: '/w/programs', known: () => ['/home/memoro'],
    stdout: { write() {} }, stderr: { write: (text) => out.push(text) }, queue: () => {},
  });
  assert.equal(rc, 2, out.join(''));
  assert.match(out.join(''), /no line for untouched memoro\/ops/u);
});

/* The areas judged as the user sees it: one list, asked once at the launch, in the prompt and in MC_REVIEW_SEEN. */
const touchedOps = (repo) => ({ area: `${repo}/ops`, stand: 'touched', text: 'It deploys.', standard: `${repo}/docs/technical/ops.md#Deploy` });
const reviewSession = (f) => f.calls.sessions.find((call) => call.env.MC_ROLE === 'review-session:goal');

test('a review of a goal touched on an area that declares seen is told to write a seen line for it, and MC_REVIEW_SEEN names the same area; an untouched area the branch changed is listed too', async () => {
  const f = trippedReview({ seen: true, obligations: [touchedOps('memoro')], diffs: { memoro: ['src/ops/deploy.js'] } });
  const prompt = await reviewPrompt(f);
  assert.match(prompt, /judged as the user sees it; write a `seen <area>` line for each/u);
  assert.match(prompt, /seen memoro\/ops: OK — shots\/<name>\.png/u);
  assert.equal(reviewSession(f).env.MC_REVIEW_SEEN, 'memoro/ops');
  const tripped = trippedReview({ seen: true, obligations: [untouchedOps('memoro')], diffs: { memoro: ['src/ops/deploy.js'] } });
  const trippedPrompt = await reviewPrompt(tripped);
  assert.match(trippedPrompt, /write an `untouched <area>` line for each:\nmemoro\/ops: src\/ops\/deploy\.js/u);
  assert.match(trippedPrompt, /seen memoro\/ops: OK/u);
  assert.equal(reviewSession(tripped).env.MC_REVIEW_SEEN, 'memoro/ops');
});

test('a review with no area that declares seen, or whose stand on it asks none, has no seen text in its prompt and no MC_REVIEW_SEEN key', async () => {
  for (const f of [
    trippedReview({ obligations: [touchedOps('memoro')], diffs: { memoro: ['src/ops/deploy.js'] } }),
    trippedReview({ seen: true, obligations: [untouchedOps('memoro')], diffs: { memoro: ['src/other.js'] } }),
    trippedReview({ seen: true, obligations: [{ area: 'memoro/other', stand: 'untouched', text: 'x' }], diffs: {} }),
  ]) {
    const prompt = await reviewPrompt(f);
    assert.doesNotMatch(prompt, /judged as the user sees it|`seen <area>`|seen memoro\/ops/u);
    assert.equal('MC_REVIEW_SEEN' in reviewSession(f).env, false);
  }
});

test('the prompt\'s seen areas, the session\'s MC_REVIEW_SEEN and the move out of review\'s check come from one list: the env handed to the move refuses a missing seen line and asks none without it', async () => {
  const f = trippedReview({ seen: true, obligations: [touchedOps('memoro')], diffs: { memoro: ['src/ops/deploy.js'] } });
  const prompt = await reviewPrompt(f);
  const goal = parseGoal(f.files[`${GOALS}/judged/GOAL.json`]);
  const found = seenAreas({ goal, dir: `${GOALS}/judged`, tripped: [], git: f.deps.git, exists: () => true });
  assert.deepEqual(found.seen, ['memoro/ops']);
  assert.ok(prompt.includes(`seen ${found.seen[0]}: OK`), 'the prompt names what the function returns');
  assert.equal(reviewSession(f).env.MC_REVIEW_SEEN, found.seen.join(' '));
  const verdict = `head: memoro ${HEAD}\ncriterion 1: OK\nV1: OK\nobligation memoro/ops: OK\nchange: OK\nout-of-scope: OK\nprotection: OK\nbugs: OK\n`;
  const move = async (env) => {
    const out = [];
    const rc = await goalCommand(['stage', 'merge'], { ...f.deps, env, home: '/w/programs', known: () => ['/home/memoro'], stdout: { write() {} }, stderr: { write: (text) => out.push(text) }, queue: () => {} });
    return { rc, text: out.join('') };
  };
  f.files[`${GOALS}/judged/REVIEW.md`] = verdict;
  const env = { ...reviewSession(f).env };
  const refused = await move(env);
  assert.equal(refused.rc, 2, refused.text);
  assert.match(refused.text, /no line for seen memoro\/ops/u);
  const { MC_REVIEW_SEEN, ...without } = env;
  assert.doesNotMatch((await move(without)).text, /seen memoro\/ops/u, 'a review started without the list is asked none');
});

/* The write-back line: asked of a version 2 goal's review when its programme has a record; the prompt and MC_REVIEW_WRITE_BACK say the same. */
test('a review of a version 2 goal whose programme has a record is told to write the write-back line and carries MC_REVIEW_WRITE_BACK; the move out of review asks for it', async () => {
  const f = trippedReview({ obligations: [touchedOps('memoro')], diffs: { memoro: ['src/ops/deploy.js'] } });
  f.files[`${PROG}/PROGRAMME.json`] = plainText();
  const prompt = await reviewPrompt(f);
  assert.match(prompt, /holds one `write-back` line/u);
  assert.match(prompt, /write-back: OK — <repo>\/docs\/technical\/<page>\.md § <section>/u);
  assert.match(prompt, /write-back: OK — none — <reason>/u);
  assert.match(prompt, /write-back: NOT OK — <what the goal made true that no page says>/u);
  assert.equal(reviewSession(f).env.MC_REVIEW_WRITE_BACK, '1');
  const verdict = `head: memoro ${HEAD}\ncriterion 1: OK\nV1: OK\nobligation memoro/ops: OK\nchange: OK\nout-of-scope: OK\nprotection: OK\nbugs: OK\n`;
  f.files[`${GOALS}/judged/REVIEW.md`] = verdict;
  const out = [];
  const rc = await goalCommand(['stage', 'merge'], { ...f.deps, env: { ...reviewSession(f).env }, home: '/w/programs', known: () => ['/home/memoro'], stdout: { write() {} }, stderr: { write: (text) => out.push(text) }, queue: () => {} });
  assert.equal(rc, 2, out.join(''));
  assert.match(out.join(''), /no line for write-back/u, 'the move asks what the launch said');
});

test('a review of a goal whose programme has no record, or a version 1 goal is told nothing of write-back and has no MC_REVIEW_WRITE_BACK', async () => {
  const none = trippedReview({ obligations: [touchedOps('memoro')], diffs: {} });
  const v1 = reviewFixture();
  v1.files[`${PROG}/PROGRAMME.json`] = plainText();
  for (const f of [none, v1]) {
    const prompt = await reviewPrompt(f);
    assert.doesNotMatch(prompt, /write-back/u);
    assert.equal('MC_REVIEW_WRITE_BACK' in reviewSession(f).env, false);
  }
});

/* ---------------------------------------------------------------- no loop */

test('a goal driven through a red review, a red merge and a moved head reaches merge · blocked in six sessions, its stage going back only by a review\'s rejection', async () => {
  const f = reviewFixture({ log: '' });
  f.files[`${GOALS}/judged/GOAL.json`] = withGoal(f.files[`${GOALS}/judged/GOAL.json`], { stage: 'build', prs: ['memoro#31'] });
  let line = [];
  f.deps.pendingMerges = () => line;
  const runner = createRunner({ deps: f.deps });
  const seen = [];
  const note = () => seen.push(where(f, 'judged'));
  const rank = (stage) => Math.min(STAGES.indexOf(stage), STAGES.indexOf('done'));
  /** What the merger writes when it does not land the goal's pull request (merger.js `tellGoal`). */
  const mergerAnswers = (kind) => {
    const blocked = parseLog(f.files[`${GOALS}/judged/LOG.md`]).some((entry) => entry.tool === 'runner' && entry.stage === 'merge' && /^merger answered/u.test(entry.done ?? ''));
    line = [];
    f.files[`${GOALS}/judged/LOG.md`] += `\n## 2026-08-30T10:00Z · runner · merge · ${blocked ? 'blocked' : 'ready'}\n\nDone: ${redMergeText(31, kind)}\n`;
    f.files[`${GOALS}/judged/GOAL.json`] = withGoal(f.files[`${GOALS}/judged/GOAL.json`], { stage: 'merge', status: blocked ? 'blocked' : 'ready' });
  };
  // 1. The build session ends the task: review.
  f.answer = (call) => { f.files[`${GOALS}/judged/LOG.md`] += `\n${builtBy('codex gpt-6.2-sol')}`; f.files[`${GOALS}/judged/GOAL.json`] = withGoal(f.files[`${GOALS}/judged/GOAL.json`], { stage: 'review' }); return okSession()(call); };
  await runner.pass({ repo: 'memoro' }); note();
  // 2. The review is red: the desk, with REVIEW.md.
  f.answer = judges(f, 'desk');
  await runner.pass({ repo: 'memoro' }); note();
  // 3. The desk's round fixes and publishes: review again.
  f.answer = plans(f, 'judged', 'review');
  await runner.pass({ repo: 'memoro' }); note();
  // 3b. The second review is green: merge, queued.
  f.answer = (call) => { line = [{ repo: 'memoro', pr: 31, state: 'queued' }]; return judges(f, 'merge')(call); };
  await runner.pass({ repo: 'memoro' }); note();
  assert.equal((await runner.pass({ repo: 'memoro' })).ran, 0, 'in the merger\'s line, nothing starts');
  // 4. The merger answers red: one mend session takes it and queues again.
  mergerAnswers('red'); note();
  f.answer = (call) => { line = [{ repo: 'memoro', pr: 31, state: 'queued' }]; return okSession()(call); };
  await runner.pass({ repo: 'memoro' }); note();
  // 5. The head moved past the one judged: the second answer in merge blocks it.
  mergerAnswers('moved'); note();
  f.answer = plans(f, 'judged', 'merge', 'Martin');
  assert.equal((await runner.pass({ repo: 'memoro' })).ran, 1);
  assert.equal(f.calls.sessions.at(-1).env.MC_ROLE, 'mend-session');
  assert.equal(where(f, 'judged'), 'merge · Martin');
  for (let i = 0; i < 5; i += 1) assert.equal((await runner.pass({ repo: 'memoro' })).ran, 0, `pass ${i + 1} after it starts nothing`);

  assert.deepEqual(seen, ['review · ready', 'desk · ready', 'review · ready', 'merge · ready', 'merge · ready', 'merge · ready', 'merge · blocked']);
  const stages = parseLog(f.files[`${GOALS}/judged/LOG.md`]).map((entry) => entry.stage).filter(Boolean);
  for (let i = 1; i < stages.length; i += 1) assert.ok(rank(stages[i]) >= rank(stages[i - 1]) || (stages[i - 1] === 'review' && stages[i] === 'desk'), `${stages[i - 1]} → ${stages[i]} goes back`);
  assert.deepEqual(f.calls.sessions.map((call) => call.env.MC_ROLE), ['build-session:goal', 'review-session:goal', 'desk-round', 'review-session:goal', 'mend-session', 'mend-session'], 'one round at the desk and two mends; the one step back is the review\'s rejection');
});

test('legacy pre-merge blocks migrate to Martin; a queued merge block never relaunches', async () => {
  for (const stage of ['draft', 'build', 'desk', 'review', 'finish']) {
    const f = goalFixture({ stuck: { stage, status: 'blocked' } });
    const runner = createRunner({ deps: f.deps });
    assert.equal((await runner.pass({ repo: 'memoro' })).ran, 0, stage);
    assert.equal(f.calls.sessions.length, 0, 'no diagnostic session');
    assert.equal(where(f, 'stuck'), `${stage} · Martin`, stage);
    assert.match(goalEntries(f, 'stuck').at(-1).comment, /legacy .* reconciled to Martin; existing obstacle and evidence are retained above/u);
  }
  const queued = goalFixture({ stuck: { stage: 'merge', status: 'blocked' } });
  queued.files[`${GOALS}/stuck/GOAL.json`] = withGoal(queued.files[`${GOALS}/stuck/GOAL.json`], { prs: ['memoro#31'] });
  queued.deps.pendingMerges = () => [{ repo: 'memoro', pr: 31, state: 'queued' }];
  assert.equal((await createRunner({ deps: queued.deps }).pass({ repo: 'memoro' })).ran, 0);
  assert.equal(queued.calls.sessions.length, 0, 'queued PR remains merger-owned');
  assert.equal(where(queued, 'stuck'), 'merge · blocked');
});


test('legacy blocked build reconciles once and does not consume a session lane', async () => {
  const f = goalFixture({ stuck: { status: 'blocked' } });
  const runner = createRunner({ deps: f.deps });
  assert.equal((await runner.pass()).ran, 0);
  assert.equal(where(f, 'stuck'), 'build · Martin');
  assert.equal(f.calls.sessions.length, 0);
  assert.equal((await createRunner({ deps: f.deps }).pass()).ran, 0);
  assert.equal(f.calls.sessions.length, 0);
});

/** The hold `mc goal hold` writes, as the runner reads it. */
const HOLD = (at = '2026-11-01T19:00Z') => JSON.stringify({ by: 'plan', tool: 'claude', at, reason: 'the fix is taken over here' });

test('a held goal gets no build session, a held one left in finish stays there, and the runner says so once', async () => {
  for (const stage of ['build', 'finish']) {
    const held = goalFixture({ held: { stage } });
    held.files[`${GOALS}/held/.hold.json`] = HOLD();
    // One runner across both passes, as a runner process is: the say is once for the hold, not once a pass.
    const runner = createRunner({ deps: held.deps });
    const logBefore = held.files[`${GOALS}/held/LOG.md`];
    assert.equal((await runner.pass({ repo: 'memoro' })).ran, 0, `${stage}: nothing starts`);
    assert.equal((await runner.pass({ repo: 'memoro' })).ran, 0, `${stage}: nothing starts on the next pass`);
    assert.equal(held.calls.sessions.length, 0, `${stage}: no session`);
    assert.equal(where(held, 'held'), `${stage} · ready`, `${stage}: stage and status stay`);
    assert.equal(held.files[`${GOALS}/held/LOG.md`], logBefore, `${stage}: no new log entry`);
    assert.equal(held.log.filter((line) => line.includes('prog/held: held by plan since 2026-11-01T19:00Z')).length, 1, `${stage}: said once`);

    // The same goal unheld gets its session, so the hold is what kept it back.
    const free = goalFixture({ free: { stage } });
    assert.equal((await createRunner({ deps: free.deps }).pass({ repo: 'memoro' })).ran, 1, `${stage}: unheld, it gets a session`);
  }
});

test('a held goal in review gets no review session; released, its review starts', async () => {
  const f = reviewFixture();
  f.files[`${GOALS}/judged/.hold.json`] = HOLD();
  const runner = createRunner({ deps: f.deps });
  assert.equal((await runner.pass({ repo: 'memoro' })).ran, 0, 'held: nothing starts');
  assert.equal(f.calls.sessions.length, 0, 'no review session');
  assert.equal(where(f, 'judged'), 'review · ready', 'stage and status stay');
  delete f.files[`${GOALS}/judged/.hold.json`];
  assert.equal((await runner.pass({ repo: 'memoro' })).ran, 1, 'released: the review starts');
  assert.equal(f.calls.sessions[0].env.MC_ROLE, 'review-session:goal');
});

test('a release starts the held goal again, and each new hold is said again', async () => {
  const f = goalFixture({ held: { stage: 'build' } });
  f.files[`${GOALS}/held/.hold.json`] = HOLD('2026-11-01T19:00Z');
  const runner = createRunner({ deps: f.deps });
  assert.equal((await runner.pass({ repo: 'memoro' })).ran, 0);
  delete f.files[`${GOALS}/held/.hold.json`];
  assert.equal((await runner.pass({ repo: 'memoro' })).ran, 1, 'released: a session starts');
  const started = f.calls.sessions.length;
  f.files[`${GOALS}/held/.hold.json`] = HOLD('2026-11-01T22:00Z');
  assert.equal((await runner.pass({ repo: 'memoro' })).ran, 0, 'held again: none starts');
  assert.equal(f.calls.sessions.length, started, 'no session after the new hold');
  assert.equal(f.log.filter((line) => line.includes('prog/held: held by plan since')).length, 2, 'said once for each hold');
});

test('a held blocked goal still reconciles to Martin outside merge, with the comment an unheld one gets, and no session starts', async () => {
  const f = goalFixture({ stuck: { status: 'blocked' } });
  f.files[`${GOALS}/stuck/.hold.json`] = HOLD();
  assert.equal((await createRunner({ deps: f.deps }).pass({ repo: 'memoro' })).ran, 0);
  assert.equal(where(f, 'stuck'), 'build · Martin');
  assert.equal(f.calls.sessions.length, 0);

  const unheld = goalFixture({ stuck: { status: 'blocked' } });
  assert.equal((await createRunner({ deps: unheld.deps }).pass({ repo: 'memoro' })).ran, 0);
  const entry = (fixture) => { const { at: _at, ...rest } = goalEntries(fixture, 'stuck').at(-1); return rest; };
  assert.deepEqual(entry(f), entry(unheld), 'the same reconcile entry, held or not');
  assert.match(entry(f).comment, /legacy .* reconciled to Martin/u);
});

test('a held merge · blocked goal gets no mend session; unheld, it does', async () => {
  const mergeBlocked = () => {
    const f = goalFixture({ stuck: { stage: 'merge', status: 'blocked' } });
    f.files[`${GOALS}/stuck/GOAL.json`] = withGoal(f.files[`${GOALS}/stuck/GOAL.json`], { prs: ['memoro#31'] });
    f.deps.pendingMerges = () => [];
    return f;
  };
  const held = mergeBlocked();
  held.files[`${GOALS}/stuck/.hold.json`] = HOLD();
  assert.equal((await createRunner({ deps: held.deps }).pass({ repo: 'memoro' })).ran, 0, 'held: nothing starts');
  assert.equal(held.calls.sessions.length, 0, 'no mend session');
  assert.equal(where(held, 'stuck'), 'merge · blocked', 'stage and status stay');

  const free = mergeBlocked();
  assert.equal((await createRunner({ deps: free.deps }).pass({ repo: 'memoro' })).ran, 1, 'unheld: a session starts');
  assert.equal(free.calls.sessions[0].env.MC_ROLE, 'mend-session');
});

test('a held Martin goal with a prepared desk item gets no decision session; unheld, it does', async () => {
  const decisionFixture = () => {
    const f = goalFixture({ held: { stage: 'build', status: 'Martin' } });
    const at = '2026-08-29T09:00:00Z';
    const item = { id: deskItemId('goal', 'prog/held', at), kind: 'goal', reference: 'prog/held', source_at: at, state: 'prepared' };
    f.deps.deskItems = { list: () => [item], read: (id) => (id === item.id ? item : null) };
    return f;
  };
  const held = decisionFixture();
  held.files[`${GOALS}/held/.hold.json`] = HOLD();
  const runner = createRunner({ deps: held.deps });
  assert.equal((await runner.pass({ repo: 'memoro' })).ran, 0, 'held: nothing starts');
  assert.equal((await runner.pass({ repo: 'memoro' })).ran, 0, 'held: nothing starts on the next pass');
  assert.equal(held.calls.sessions.length, 0, 'no decision session');
  assert.equal(where(held, 'held'), 'build · Martin', 'stage and status stay');

  const free = decisionFixture();
  assert.equal((await createRunner({ deps: free.deps }).pass({ repo: 'memoro' })).ran, 1, 'unheld: the decision starts');
  assert.equal(free.calls.sessions[0].env.MC_ROLE, 'decision');
});

// goal-routes Part 3: the desk and the decision pass never change one goal at once. The fault protected: a decision
// session that ends on a goal the desk took over meanwhile counted a failure and could set the goal `Martin`, and a goal
// held between the pick and the spawn still got its session. Real runner and store, fake tool session (decision-fixture.js).
/** A goal item one unsettled ending from the limit, on a goal in `build · ready`: an ending that counted would make it `for-martin` and the goal `Martin`. */
const lastAttempt = (t) => {
  const f = decisionLane(t);
  const item = f.add('alpha/first', { decision_failures: [{ at: '2026-11-14T10:05:00Z', reason: 'an earlier session exited', state: 'prepared' }] });
  const dir = join(f.root, 'programs', 'alpha', 'goals', 'first');
  writeFileSync(join(dir, 'GOAL.json'), goalJson({ status: 'ready' }));
  const status = () => JSON.parse(readFileSync(join(dir, 'GOAL.json'), 'utf8')).status;
  return { f, item, dir, status };
};
const DESK_HOLD = JSON.stringify({ by: 'martin', tool: 'claude', at: '2026-11-14T12:00Z', reason: 'the desk takes it over' });

test('a decision session that ends on a goal the desk held meanwhile records no decision failure and sets no status; the hold signals the session\'s pid, never the runner\'s', async (t) => {
  const { f, item, dir, status } = lastAttempt(t);
  const signals = [];
  const out = [];
  let claim = null;
  let code = null;
  f.deps.session = async (call) => {
    call.onSpawn(5555);
    claim = JSON.parse(readFileSync(join(dir, '.decision.json'), 'utf8'));
    code = await goalCommand(['hold', 'alpha/first', '--reason', 'the desk takes it over'], { env: { ...f.env, MC_ROLE: 'martin', MC_TOOL: 'claude' }, now: () => new Date('2026-11-14T12:00:00Z'),
      stdout: { write: (text) => out.push(text) }, stderr: { write: (text) => out.push(text) }, kill: (target, signal) => signals.push([target, signal]) });
    return { status: 143, stdout: '', stderr: 'terminated' };
  };
  assert.equal((await f.runner().pass()).ran, 1);
  const ended = f.state(item);
  assert.deepEqual([ended.state, ended.decision_failures.length], ['prepared', 1], 'no decision failure is recorded');
  assert.equal(status(), 'ready', 'no Martin status');
  assert.equal(existsSync(join(dir, '.decision.json')), false, 'the claim is gone with the pass');
  assert.deepEqual(claim, { pid: process.pid, item: item.id, since: '2026-11-14T12:00:00Z', session_pid: 5555 }, 'the claim names when it was taken and the session it spawned');
  assert.equal(code, 0, out.join(''));
  assert.match(out.join(''), /; the decision session \(pid 5555\) was stopped\n$/u);
  assert.deepEqual(signals, [[5555, 'SIGTERM']], 'the session, never the runner');
});

test('a goal held between the pick and the spawn starts no decision session and counts nothing', async (t) => {
  const { f, item, dir, status } = lastAttempt(t);
  f.deps.attachDeps = async () => { writeFileSync(join(dir, '.hold.json'), DESK_HOLD); return { ok: true }; };
  f.deps.session = () => assert.fail('a held goal starts no decision session');
  assert.equal((await f.runner().pass()).ran, 0);
  assert.deepEqual([f.state(item).state, f.state(item).decision_failures.length], ['prepared', 1]);
  assert.equal(status(), 'ready');
  // Unheld, the same item gets its session and an ending counts as before.
  rmSync(join(dir, '.hold.json'));
  f.deps.attachDeps = async () => ({ ok: true });
  f.deps.session = async () => decisionResult;
  assert.equal((await f.runner().pass()).ran, 1);
  assert.equal(f.state(item).state, 'for-martin');
  assert.equal(status(), 'Martin');
});

test('a decision session ended by a server interruption leaves the goal as it was and counts no decision failure', async (t) => {
  const { f, item, dir, status } = lastAttempt(t);
  const lines = [];
  f.deps.log = (line) => lines.push(line);
  const before = { log: readFileSync(join(dir, 'LOG.md'), 'utf8'), goal: readFileSync(join(dir, 'GOAL.json'), 'utf8') };
  f.deps.session = async (call) => SERVER_500(call);
  assert.equal((await f.runner().pass()).ran, 1);
  assert.deepEqual([f.state(item).state, f.state(item).decision_failures.length], ['prepared', 1], 'no decision failure is recorded');
  assert.equal(status(), 'ready', 'one failure from the limit, and still no Martin status');
  assert.deepEqual({ log: readFileSync(join(dir, 'LOG.md'), 'utf8'), goal: readFileSync(join(dir, 'GOAL.json'), 'utf8') }, before, 'the goal is as it was');
  assert.equal(lines.filter((line) => /goal:alpha\/first: decision cut short by claude:[^ ]+ \(interrupted, 0 s\) — no answer about the goal, it runs again$/u.test(line)).length, 1, lines.join('\n'));
});

test('multiple legacy blocked goals reconcile without duplicate diagnostic launches across lanes', async () => {
  const f = goalFixture({ a: { status: 'blocked' }, b: { status: 'blocked' } });
  f.deps.laneCount = () => ({ lanes: 2 });
  const runner = createRunner({ deps: f.deps });
  const [one, two] = await Promise.all([runner.pass({ lane: 1 }), runner.pass({ lane: 2 })]);
  assert.equal(one.ran + two.ran, 0);
  assert.equal(f.calls.sessions.length, 0);
  assert.equal(where(f, 'a'), 'build · Martin');
  assert.equal(where(f, 'b'), 'build · Martin');
});

test('programme priority is reread live within a stage; blocked recovery, review and phase eligibility take precedence', () => {
  const f = goalFixture({ older: { log: goalLog('2026-08-27T10:00Z') } });
  const base = '/w/programs/preferred';
  f.files[`${base}/goals/new/GOAL.json`] = goalJson({ repos: ['memoro'] });
  f.files[`${base}/goals/new/LOG.md`] = goalLog('2026-08-28T10:00Z');
  const runner = createRunner({ deps: f.deps });
  assert.equal(runner.nextWork().name, 'goal:prog/older');
  f.files[`${base}/PRIORITY.json`] = JSON.stringify({ priority: 10 });
  assert.equal(runner.nextWork().name, 'goal:preferred/new');
  f.files[`${GOALS}/older/GOAL.json`] = withGoal(f.files[`${GOALS}/older/GOAL.json`], { stage: 'review' });
  assert.equal(runner.nextWork().name, 'goal:prog/older', 'review precedes even a preferred build');
  f.files[`${base}/goals/new/GOAL.json`] = withGoal(f.files[`${base}/goals/new/GOAL.json`], { status: 'blocked' });
  assert.equal(runner.nextWork().name, 'goal:prog/older', 'legacy blocked is reconciled; review remains eligible');
  f.files[`${base}/goals/new/GOAL.json`] = withGoal(f.files[`${base}/goals/new/GOAL.json`], { phase: 2 });
  f.files[`${base}/goals/first/GOAL.json`] = goalJson({ repos: ['memoro'], stage: 'draft' });
  assert.equal(runner.nextWork().name, 'goal:prog/older', 'priority does not bypass phases');
  f.files[`${GOALS}/older/GOAL.json`] = withGoal(f.files[`${GOALS}/older/GOAL.json`], { stage: 'build' });
  f.files[`${base}/PRIORITY.json`] = JSON.stringify({ priority: 0 });
  delete f.files[`${base}/goals/first/GOAL.json`];
  f.files[`${base}/goals/new/GOAL.json`] = withGoal(f.files[`${base}/goals/new/GOAL.json`], { phase: 1, status: 'ready' });
  assert.equal(runner.nextWork().name, 'goal:prog/older', 'reset restores oldest first');
});


// Martin, 2026-11-21: the plan session runs once, as the programme turn, and leaves every goal in build. A draft
// that got a session of its own sat behind running builds; the fault protected against is a session on a draft.
test('a draft · ready goal starts no session: alone, beside finished goals, and in an open phase beside a build of its programme', async () => {
  for (const [label, others, record] of [
    ['alone', {}, undefined],
    ['beside finished goals', { done: { stage: 'done' }, gone: { stage: 'dropped' } }, undefined],
    ['a stated programme, its phase open', { done: { stage: 'done' } }, statedText()],
  ]) {
    const f = goalFixture({ a: { stage: 'draft' }, ...others });
    if (record) f.files[RECORD_AT] = record;
    const runner = createRunner({ deps: f.deps });
    assert.equal(runner.nextWork(), null, `${label}: nothing to pick`);
    assert.equal((await runner.pass()).ran, 0, label);
    assert.equal(f.calls.sessions.length, 0, `${label}: no session`);
    assert.equal(where(f, 'a'), 'draft · ready', `${label}: the draft is as it was`);
    assert.equal(f.files[`${GOALS}/a/LOG.md`], '', `${label}: nothing is written on it`);
  }
  // Beside a build in a stated programme with no dependency: the build starts, and a second lane takes nothing.
  const f = goalFixture({ building: {}, d2: { stage: 'draft', phase: 2 } });
  f.files[RECORD_AT] = statedText();
  const { started, release } = gated(f);
  const runner = createRunner({ deps: f.deps });
  const running = lanes(runner, 2);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(started, ['prog/building'], 'only the build runs');
  release();
  await Promise.all(running);
  assert.equal(where(f, 'd2'), 'draft · ready');
});

/* ------------------------------------------- a hold written while a session runs, or between the pick and its start */

/** A session that writes the hold `mc goal hold` writes while it runs, then answers as `inner` does. */
const holdsMidSession = (f, name, inner = okSession()) => (call) => {
  f.files[`${GOALS}/${name}/.hold.json`] = HOLD();
  return inner(call);
};

test('a build that ends on a held goal without an entry of its own leaves it build · ready with no runner entry', async () => {
  const bare = goalFixture({ a: {} });
  bare.answer = holdsMidSession(bare, 'a');
  const before = bare.files[`${GOALS}/a/LOG.md`];
  assert.equal((await createRunner({ deps: bare.deps }).pass()).ran, 1);
  assert.equal(where(bare, 'a'), 'build · ready');
  assert.equal(bare.files[`${GOALS}/a/LOG.md`], before, 'no entry of its own, no runner entry');
});

test('a build that ends on a held goal with an entry of its own and no progress gets no no-progress entry', async () => {
  // Unheld, a build that writes its own entry, meets nothing and commits nothing gets a no-progress entry (afterBuild).
  const free = noProgressFixture();
  await stuckPass(free, builds(free));
  assert.equal(noProgressEntries(free).length, 1, 'unheld: the runner writes its no-progress entry');
  const held = noProgressFixture();
  const heldBefore = stuckEntries(held).length;
  await stuckPass(held, (call) => { held.files[`${GOALS}/stuck/.hold.json`] = HOLD(); return builds(held)(call); });
  assert.equal(stuckWhere(held), 'build · ready');
  assert.equal(stuckEntries(held).length, heldBefore + 1, 'its own entry is the only new one');
  assert.equal(stuckEntries(held).filter((entry) => entry.tool === 'runner').length, 0, 'no runner entry: no no-progress entry');
});

/** A rejected goal `stuck` in build whose worktree HEAD stays put, so a repair that commits nothing makes no progress. */
function repairFixture() {
  const f = goalFixture({ stuck: { stage: 'build', verdict: VERDICT, log: rejectedLog() } });
  const git = f.deps.git;
  f.deps.git = (cwd, args) => (cwd === `${GOALS}/stuck/memoro` && args.join(' ') === 'rev-parse HEAD' ? { ok: true, stdout: 'head-0\n' } : git(cwd, args));
  return f;
}

test('a round at the desk that ends on a held goal leaves it at the desk with no runner entry', async () => {
  const free = repairFixture();
  free.answer = logsItself(free, 'stuck');
  assert.equal((await createRunner({ deps: free.deps }).pass({ repo: 'memoro' })).ran, 1);
  assert.match(free.calls.sessions[0].prompt, /REVIEW\.md/u, 'a repair session');
  assert.equal(goalEntries(free, 'stuck').at(-1).tool, 'runner', 'unheld: the runner writes its no-progress entry');
  assert.match(goalEntries(free, 'stuck').at(-1).comment, /^no progress this session/u);

  const f = repairFixture();
  f.answer = (call) => { f.files[`${GOALS}/stuck/.hold.json`] = HOLD(); return logsItself(f, 'stuck')(call); };
  const before = goalEntries(f, 'stuck').length;
  assert.equal((await createRunner({ deps: f.deps }).pass({ repo: 'memoro' })).ran, 1);
  assert.match(f.calls.sessions[0].prompt, /REVIEW\.md/u, 'a repair session');
  assert.equal(where(f, 'stuck'), 'desk · ready', 'stage and status stay');
  assert.equal(goalEntries(f, 'stuck').length, before + 2, 'the move to the desk before it, its own entry, and no runner entry after it');
  assert.notEqual(goalEntries(f, 'stuck').at(-1).tool, 'runner');
});

test('a review that ends on a held goal leaves it review · ready with no runner entry', async () => {
  const f = reviewFixture();
  f.answer = holdsMidSession(f, 'judged');
  const before = goalEntries(f).length;
  assert.equal((await createRunner({ deps: f.deps }).pass({ repo: 'memoro' })).ran, 1);
  assert.equal(where(f, 'judged'), 'review · ready');
  assert.equal(goalEntries(f).length, before, 'no runner entry');
});

/**
 * A mend on the red goal `red`: its session puts the pull request in the merger's line again, sets the status
 * `left` when given (`blocked`: the obstacle unresolved), and writes the hold when `hold`. Returns the fixture after one pass.
 */
async function mendPass({ hold = false, left = null } = {}) {
  const f = goalFixture({ red: { stage: 'merge', log: redMerge } });
  f.files[`${GOALS}/red/GOAL.json`] = withGoal(f.files[`${GOALS}/red/GOAL.json`], { prs: ['memoro#31'] });
  let line = [{ repo: 'memoro', pr: 31, state: 'red' }];
  f.deps.pendingMerges = () => line;
  f.answer = (call) => {
    line = [{ repo: 'memoro', pr: 31, state: 'queued' }];
    if (left) f.files[`${GOALS}/red/GOAL.json`] = withGoal(f.files[`${GOALS}/red/GOAL.json`], { status: left });
    if (hold) f.files[`${GOALS}/red/.hold.json`] = HOLD();
    return okSession()(call);
  };
  f.logBefore = f.files[`${GOALS}/red/LOG.md`];
  assert.equal((await createRunner({ deps: f.deps }).pass({ repo: 'memoro' })).ran, 1);
  assert.equal(f.calls.sessions[0].env.MC_ROLE, 'mend-session');
  return f;
}

test('a mend that ends on a held goal leaves it merge · ready and its log as it was', async () => {
  // Unheld, a mend that leaves the goal as it was, its pull request queued again, gets the runner's entry (afterMend).
  const free = await mendPass();
  assert.equal(parseLog(free.files[`${GOALS}/red/LOG.md`]).at(-1).done, 'mend session took the red; the pull request is in the merger\'s line again');
  const f = await mendPass({ hold: true });
  assert.equal(where(f, 'red'), 'merge · ready');
  assert.equal(f.files[`${GOALS}/red/LOG.md`], f.logBefore, 'no mend entry, no runner entry');

  // Unheld, a mend that leaves the goal blocked is set Martin (B2's shape); held, its status stays as the session left it.
  const freeBlocked = await mendPass({ left: 'blocked' });
  assert.equal(where(freeBlocked, 'red'), 'merge · Martin', 'unheld: the runner sets Martin');
  const blocked = await mendPass({ hold: true, left: 'blocked' });
  assert.equal(where(blocked, 'red'), 'merge · blocked', 'no status change');
  assert.equal(blocked.files[`${GOALS}/red/LOG.md`], blocked.logBefore, 'no runner entry');
});

test('a hold written while the dependencies attach starts no session: the goal stays as it was, with no entry, and the line says why', async () => {
  const f = goalFixture({ a: {} });
  f.deps.attachDeps = async () => { f.files[`${GOALS}/a/.hold.json`] = HOLD(); return { ok: true }; };
  const before = f.files[`${GOALS}/a/LOG.md`];
  assert.equal((await createRunner({ deps: f.deps }).pass()).ran, 0);
  assert.equal(f.calls.sessions.length, 0, 'no session');
  assert.equal(where(f, 'a'), 'build · ready');
  assert.equal(f.files[`${GOALS}/a/LOG.md`], before, 'no new entry');
  assert.ok(f.log.some((line) => line.includes('prog/a: held by plan') && line.includes('no session is started')), f.log.join('\n'));
});

test('a hold written during a review admission, after the pick, starts no session and writes no entry', async () => {
  const f = reviewFixture();
  const worktree = `${GOALS}/judged/memoro`;
  dirtyTree(f, worktree, [' M src/x.js']);
  const git = f.deps.git;
  let statusReads = 0;
  f.deps.git = (cwd, args) => {
    if (cwd === worktree && args.join(' ') === 'status --porcelain') statusReads += 1;
    return git(cwd, args);
  };
  // The first disk reading is the top of the pass, before the pick; the runner's own line for the pick comes next, so the first reading after it is the admission (run.js, before the start check).
  let written = false;
  f.deps.freeBytes = () => {
    if (!written && f.log.some((line) => /next — goal:prog\/judged/u.test(line))) { written = true; f.files[`${GOALS}/judged/.hold.json`] = HOLD(); }
    return 50e9;
  };
  const before = goalEntries(f).length;
  assert.equal((await createRunner({ deps: f.deps }).pass({ repo: 'memoro' })).ran, 0);
  assert.equal(written, true, 'the hold was written at the admission');
  assert.equal(f.calls.sessions.length, 0, 'no review session');
  assert.equal(where(f, 'judged'), 'review · ready');
  assert.equal(goalEntries(f).length, before, 'no new entry');
  assert.equal(statusReads, 0, 'the held goal\'s worktree status was not read after the hold');
});

test('a hold written while a review worktree is read starts no session and writes no entry', async () => {
  const f = reviewFixture();
  const worktree = `${GOALS}/judged/memoro`;
  const git = f.deps.git;
  let read = 0;
  f.deps.git = (cwd, args) => {
    if (cwd === worktree && args.join(' ') === 'status --porcelain') {
      read += 1;
      f.files[`${GOALS}/judged/.hold.json`] = HOLD();
      return { ok: true, stdout: ' M src/x.js\n', stderr: '' };
    }
    return git(cwd, args);
  };
  const before = goalEntries(f).length;
  assert.equal((await createRunner({ deps: f.deps }).pass({ repo: 'memoro' })).ran, 0);
  assert.equal(read, 1, 'the worktree was read, after admission');
  assert.equal(f.calls.sessions.length, 0, 'no review session');
  assert.equal(where(f, 'judged'), 'review · ready');
  assert.equal(goalEntries(f).length, before, 'no new entry');
});

/** Main-red requests use the same real state transitions with the runner fixture's IO. */
function mainRedFixture(goals = {}) {
  const f = goalFixture(goals);
  f.mainState = { root: '/w', repo: 'memoro', read: f.deps.read, write: f.deps.writeJson, lock: f.deps.lock };
  requestMainRepair({ ...f.mainState, base: 'main-head', files: ['tests/red.test.js', 'tests/other-red.test.js'], tests: [{ file: 'tests/red.test.js', name: 'red assertion', error: ['missing browser'] }], now: f.deps.now });
  const git = f.deps.git;
  const branches = new Set();
  f.deps.git = (cwd, args) => {
    if (args[0] === 'show-ref') return { ok: branches.has(args.at(-1)), stdout: '' };
    if (args[0] === 'worktree' && args[1] === 'add') {
      const path = args.at(-2);
      f.dirs.add(path);
      if (args.includes('-b')) branches.add(`refs/heads/${args[4]}`);
    }
    return git(cwd, args);
  };
  f.mainEntries = () => readMainMends(f.mainState);
  return f;
}

test('a queued main-red request precedes build, review and finish, launches goal-less mend from origin/main and records publication', async () => {
  const f = mainRedFixture({ build: {}, review: { stage: 'review' }, finish: { stage: 'finish' } });
  const runner = createRunner({ deps: f.deps });
  const pick = runner.nextWork();
  assert.equal(pick.kind, 'mend');
  assert.deepEqual(pick.mainMend.map((entry) => entry.file), ['tests/other-red.test.js', 'tests/red.test.js']);
  f.answer = (call) => {
    assert.equal(call.env.MC_ROLE, 'mend-session');
    assert.equal(call.env.MC_GOAL, undefined);
    assert.equal(call.env.MC_PROGRAMME, undefined);
    assert.equal(call.env.MC_MODEL, 'opus', 'the mend list default, not the build list');
    assert.ok(call.unsetEnv.includes('MC_GOAL'));
    assert.match(call.prompt, /You are a main-red mend session/u);
    assert.match(call.prompt, /missing browser/u);
    assert.match(call.prompt, /mc gate --fresh/u);
    assert.match(call.prompt, /then bare mc gate/u);
    assert.doesNotMatch(call.prompt, /mc gate --whole-selection/u);
    assert.ok(f.mainEntries().every((entry) => entry.state === 'running'));
    assert.equal(runner.nextWork()?.name === pick.name, false, 'a second lane cannot take the same batch');
    publishMainMend({ ...f.mainState, branch: pick.branch, pr: 42 });
    return okSession()(call);
  };
  const pass = await runner.pass();
  assert.equal(pass.ran, 1);
  assert.match(pick.branch, /^mend\/main-memoro-[a-f0-9]+$/u);
  const added = f.calls.git.find((call) => call[1] === 'worktree' && call[2] === 'add');
  assert.deepEqual(added, ['/home/memoro', 'worktree', 'add', '-q', '-b', pick.branch, f.calls.sessions[0].cwd, 'origin/main']);
  assert.deepEqual(f.mainEntries().map((entry) => [entry.state, entry.pr]), [['published', 42], ['published', 42]]);
  assert.equal(f.files['/w/programs/main-health/goals'], undefined);
  assert.equal(Object.keys(f.files).some((path) => path.startsWith('/w/programs/main-health/')), false);
});

test('the third main-red attempt waits on Martin with its session log and keeps the same branch', async () => {
  const f = mainRedFixture();
  const runner = createRunner({ deps: f.deps });
  const branch = runner.nextWork().branch;
  // First attempt publishes, but its ordinary merge fails. It rejoins the mend rank.
  f.answer = (call) => { publishMainMend({ ...f.mainState, branch, pr: 42 }); return okSession()(call); };
  await runner.pass();
  answerMainMend({ ...f.mainState, pr: 42, landed: false, reason: 'candidate red' });
  assert.ok(f.mainEntries().every((entry) => entry.state === 'queued' && entry.failures === 1));
  f.answer = okSession(); // The one recovery ends without publication.
  await runner.pass();
  assert.ok(f.mainEntries().every((entry) => entry.state === 'Martin' && entry.failures === 2));
  assert.equal((await runner.pass()).ran, 0, 'the third attempt waits on Martin');
  assert.deepEqual(f.mainEntries().map((entry) => entry.branch), [branch, branch]);
  assert.ok(f.mainEntries().every((entry) => entry.session_log === f.calls.sessions.at(-1).logPath));
  assert.equal(new Set(f.calls.sessions.map((call) => call.cwd)).size, 1);
  assert.equal(f.calls.git.filter((call) => call[1] === 'worktree' && call[2] === 'add').length, 1);
  assert.equal(runner.nextWork(), null, 'Martin starts no third session');
  assert.equal(f.calls.sessions.length, 2);
});

test('a requeued main-red repair is offered again on its own branch with no failures, and its prompt carries the desk\'s reason', async () => {
  const f = mainRedFixture();
  const runner = createRunner({ deps: f.deps });
  const branch = runner.nextWork().branch;
  f.answer = (call) => { publishMainMend({ ...f.mainState, branch, pr: 42 }); return okSession()(call); };
  await runner.pass();
  answerMainMend({ ...f.mainState, pr: 42, landed: false, reason: 'candidate red' });
  f.answer = okSession();
  await runner.pass();
  assert.ok(f.mainEntries().every((entry) => entry.state === 'Martin' && entry.failures === 2));
  const [{ pr, session_log: sessionLog, worktree }] = f.mainEntries();
  for (const { id } of f.mainEntries()) {
    const answered = answerHeldMend({ ...f.mainState, id, verb: 'requeue', reason: 'the browser is installed now', role: 'martin', now: f.deps.now });
    assert.equal(answered.ok, true, answered.error);
  }
  assert.ok(f.mainEntries().every((entry) => entry.state === 'queued' && entry.failures === 0 && entry.branch === branch && entry.worktree === worktree && entry.pr === pr && entry.session_log === sessionLog && entry.answered.verb === 'requeue'));
  const again = runner.nextWork();
  assert.equal(again.kind, 'mend');
  assert.equal(again.branch, branch, 'offered on the same branch');
  f.answer = (call) => { assert.match(call.prompt, /the browser is installed now/u); return okSession()(call); };
  await runner.pass();
  assert.ok(f.mainEntries().every((entry) => entry.state === 'queued' && entry.failures === 1), 'one more failure is one more attempt, not the third that ends at Martin');
  assert.equal(f.calls.git.filter((call) => call[1] === 'worktree' && call[2] === 'add').length, 1, 'the branch and its worktree are the ones it had');
  assert.equal(new Set(f.calls.sessions.map((call) => call.cwd)).size, 1);
  assert.equal(f.calls.sessions.length, 3);
});

/** A fake record of a move, and the reds two of its runs saw on production. */
function productionRedFixture(...runs) {
  const f = mainRedFixture();
  f.mainState.write(join('/w', 'runner', 'main-mend', 'memoro.json'), { version: 1, entries: [] });
  openRepairRecord({ ...f.mainState, id: 'move-1', at: f.deps.now().toISOString() });
  for (const [run, file] of runs) {
    requestMainRepair({ ...f.mainState, base: `head-${run}`, files: [file], production: { record: 'move-1', run }, now: f.deps.now });
  }
  return f;
}

test('a repair for a move starts from production\'s head and is the only one while it runs: later reds are its own', async () => {
  const f = productionRedFixture(['run-1', 'tests/red.test.js'], ['run-1', 'tests/other-red.test.js']);
  const runner = createRunner({ deps: f.deps });
  const first = runner.nextWork();
  assert.deepEqual(first.mainMend.map((entry) => [entry.production, entry.run, entry.file]), [['move-1', 'run-1', 'tests/red.test.js'], ['move-1', 'run-1', 'tests/other-red.test.js']]);
  f.answer = (call) => {
    assert.equal(call.env.MC_ROLE, 'production-repair');
    assert.match(call.prompt, /made from origin\/production's head\. Never merge main into it\./u);
    assert.match(call.prompt, /mc repo mend production land/u);
    requestMainRepair({ ...f.mainState, base: 'head-run-1', files: ['tests/later.test.js'], production: { record: 'move-1', run: 'run-1' }, now: f.deps.now });
    assert.equal(runner.nextWork(), null, 'no second session while this one runs');
    const { taken } = takeProductionReds({ ...f.mainState, worktree: call.cwd });
    assert.deepEqual(taken.map((entry) => entry.file), ['tests/later.test.js']);
    // It lands two and leaves the third.
    updateMainMends(f.mainState, (entries) => { for (const entry of entries.slice(0, 2)) Object.assign(entry, { state: 'landed', landed_commit: 'abcdef0123' }); });
    return okSession()(call);
  };
  assert.equal((await runner.pass()).ran, 1);
  const added = f.calls.git.find((call) => call[1] === 'worktree' && call[2] === 'add');
  assert.deepEqual(added, ['/home/memoro', 'worktree', 'add', '-q', '-b', first.branch, f.calls.sessions[0].cwd, 'origin/production']);
  assert.match(first.branch, /^mend\/production-memoro-[a-f0-9]+$/u);
  const second = runner.nextWork();
  assert.deepEqual(second.mainMend.map((entry) => [entry.file, entry.failures]), [['tests/later.test.js', 1]], 'what it left is the next one\'s');
  assert.ok(f.log.some((line) => line.includes('mc: repaired on production by one session: tests/red.test.js, tests/other-red.test.js — production at abcdef0')), f.log.join('\n'));
});

test('a repair for a move that finds its red already repaired on production is no failure, and only then', async () => {
  const repaired = { 'rev-parse HEAD': { ok: true, stdout: 'repaired-head\n' }, 'status --porcelain': { ok: true, stdout: '' } };
  const no = { ok: false, stdout: '' };
  const cases = [
    ['repaired since', {}, okSession(), ['landed', 0, 'repaired-head']],
    ['production still at the measured commit', { 'rev-parse HEAD': { ok: true, stdout: 'head-run-1\n' } }, okSession(), ['queued', 1, undefined]],
    ['changes left uncommitted', { 'status --porcelain': { ok: true, stdout: ' M src/x.js\n' } }, okSession(), ['queued', 1, undefined]],
    ['commits never published', { 'merge-base --is-ancestor repaired-head origin/production': no }, okSession(), ['queued', 1, undefined]],
    ['a session that failed', {}, (call) => ({ ...okSession()(call), status: 1 }), ['queued', 1, undefined]],
  ];
  for (const [name, answers, session, expected] of cases) {
    const f = productionRedFixture(['run-1', 'tests/red.test.js']);
    const git = f.deps.git;
    f.deps.git = (cwd, args) => {
      const key = args.join(' ');
      if (cwd.includes('mend-production-memoro-')) {
        const answer = { ...repaired, ...answers }[key];
        if (answer) return answer;
        if (args[0] === 'merge-base') return { ok: true, stdout: '' };
      }
      return git(cwd, args);
    };
    f.answer = session;
    assert.equal((await createRunner({ deps: f.deps }).pass()).ran, 1, name);
    assert.deepEqual(f.mainEntries().map((entry) => [entry.state, entry.failures, entry.landed_commit]), [expected], name);
  }
});

test('a repair still running when its move ends is stopped, and no further session starts on it', async () => {
  const f = productionRedFixture(['run-1', 'tests/red.test.js']);
  const killed = [];
  f.deps.killSession = (pid, signal) => killed.push([pid, signal]);
  f.answer = (call) => {
    call.onSpawn(4242);
    endRepairRecord({ ...f.mainState, id: 'move-1', now: f.deps.now });
    // Another pass, as the runner makes while the session is still at work.
    createRunner({ deps: f.deps }).nextWork();
    assert.deepEqual(killed, [[4242, 'SIGTERM']]);
    assert.deepEqual(f.mainEntries().map((entry) => [entry.state, entry.reason]), [['dropped', 'the move ended']]);
    return okSession()(call);
  };
  const runner = createRunner({ deps: f.deps });
  assert.equal((await runner.pass()).ran, 1);
  assert.deepEqual(f.mainEntries().map((entry) => entry.state), ['dropped']);
  assert.equal(runner.nextWork(), null);
  assert.ok(f.log.some((line) => line.endsWith('mc: tests/red.test.js was still red when the move ended — the next move finds it')), f.log.join('\n'));
});

test('the mend of the way back starts from its own branch', async () => {
  const f = mainRedFixture();
  f.mainState.write(join('/w', 'runner', 'main-mend', 'memoro.json'), { version: 1, entries: [
    { id: 'back-1', state: 'queued', file: 'the way back', back: 'abcdef012345', branch: 'mend/back-abcdef012345', pr: 17310, failures: 0, created: f.deps.now().toISOString() },
  ] });
  await createRunner({ deps: f.deps }).pass();
  const added = f.calls.git.find((call) => call[1] === 'worktree' && call[2] === 'add');
  assert.deepEqual(added.slice(-3), ['mend/back-abcdef012345', f.calls.sessions[0].cwd, 'origin/mend/back-abcdef012345']);
});

/** Two finished repairs\' trees and what shares them, with the runner's own sweep (`settleMainMends`) reading them. */
function sharedTreeFixture(states) {
  const f = mainRedFixture();
  const paths = ['/w/mend/shared', '/w/mend/alone'];
  paths.forEach((path) => f.dirs.add(path));
  updateMainMends(f.mainState, (entries) => {
    entries.push(...states.map(([state, worktree], i) => ({ ...entries[0], id: `extra${i}`, file: `tests/extra${i}.test.js`, state, worktree, owner: `main-red:extra${i}` })));
    entries.splice(0, 2); // the fixture's own two queued requests are not part of this case
  });
  return f;
}
const removals = (f) => f.calls.git.filter((call) => call[1] === 'worktree' && call[2] === 'remove').map((call) => call.at(-1));

test('the runner removes the tree of a landed and of a dropped repair, once, and not one an unfinished repair still names', async () => {
  const f = sharedTreeFixture([['landed', '/w/mend/shared'], ['Martin', '/w/mend/shared'], ['dropped', '/w/mend/alone'], ['landed', '/w/mend/alone']]);
  await createRunner({ deps: f.deps }).pass();
  assert.deepEqual(removals(f), ['/w/mend/alone'], 'the shared tree stays for the repair on Martin');
  assert.ok(f.dirs.has('/w/mend/shared'));
});

test('the runner removes a shared tree once the last repair that named it is finished, and says what git would not remove', async () => {
  const f = sharedTreeFixture([['landed', '/w/mend/shared'], ['dropped', '/w/mend/shared'], ['landed', '/w/mend/alone']]);
  const git = f.deps.git;
  f.deps.git = (cwd, args) => (args[1] === 'remove' && args.at(-1) === '/w/mend/alone' ? { ...git(cwd, args), ok: false, stderr: 'has uncommitted work' } : git(cwd, args));
  await createRunner({ deps: f.deps }).pass();
  assert.deepEqual(removals(f).sort(), ['/w/mend/alone', '/w/mend/shared']);
  assert.ok(f.calls.git.every((call) => call[1] !== 'worktree' || call[2] !== 'remove' || !call.includes('--force')), 'never forced');
  assert.match(f.files['/w/runner/log/runner.log'], /finished main-red worktree retained at \/w\/mend\/alone — has uncommitted work/u);
});

test('a session ending sweeps the finished repairs\' trees by the same rule', async () => {
  const f = mainRedFixture();
  f.dirs.add('/w/mend/old');
  updateMainMends(f.mainState, (entries) => { entries.push({ ...entries[0], id: 'old1', file: 'tests/old.test.js', state: 'dropped', worktree: '/w/mend/old', owner: 'main-red:old1' }); });
  f.answer = (call) => { publishMainMend({ ...f.mainState, branch: runner.nextWorkBranch, pr: 42 }); return okSession()(call); };
  const runner = createRunner({ deps: f.deps });
  runner.nextWorkBranch = runner.nextWork().branch;
  await runner.pass();
  assert.deepEqual(removals(f), ['/w/mend/old']);
  assert.ok(f.dirs.has(f.calls.sessions[0].cwd), 'its own, still unfinished tree is not touched');
});

test('a build session on a version 2 goal is handed the goal as `mc goal show` renders it: its parts in order, with each id', async () => {
  const f = goalFixture({ older: { log: goalLog('2026-08-27T10:00Z') } });
  f.files[`${GOALS}/older/GOAL.json`] = goalJsonV2({ title: 'older', repos: ['memoro'] });
  f.answer = logsItself(f, 'older');
  const r = await createRunner({ deps: f.deps }).pass({ repo: 'memoro', lane: 1, tag: 'memoro#2' });
  assert.equal(r.name, 'goal:prog/older');
  const [call] = f.calls.sessions;
  assert.match(call.prompt, /The goal, as `mc goal show` renders it:\n\n# older\n\nAIM\n  Why the goal exists\.\n\nOUTCOME\n/u);
  assert.match(call.prompt, /\nPROBLEM\n  B1 The brief is one prose field\.\n      basis: measured\n\nPREMISES\n  P1 /u);
  assert.match(call.prompt, /\nOBLIGATIONS\n  Documentation · touched — mc-goals\.md says both versions\.\n      standard: memoro-cli\/docs\/technical\/mc-goals\.md#GOAL\.json\n/u);
  assert.match(call.prompt, /\nCRITERIA 0\/1\n  1 ✗ it works\n      check: a test\n      evidence: the gate log\n/u);
});


/* ------------------------------------------------------------ sessions in the cloud (docs/technical/mc-cloud.md) */

/** A runner whose cloud is on: `made` is every record it made, and the capacity both tools need. */
function cloudFixture(goals, { lanes: count = 1, kinds = ['build'] } = {}) {
  const f = goalFixture(goals);
  f.deps.capacity.write(applyObservation(capacityWith({ claude: 0.1 }), 'codex', { windows: { primary: windowAt(0.1) }, models: [{ id: 'gpt-6.2-sol', efforts: ['high'] }] }, ROUTING_NOW));
  f.made = [];
  f.deps.cloud = () => ({ ready: true, lanes: count, kinds, address: 'https://door.example', environment: 'env_1' });
  f.deps.cloudSession = (fields) => { f.made.push(fields); return { record: { id: `id${f.made.length}` }, ticket: `id${f.made.length}.secret` }; };
  return f;
}
const cloudPass = (runner, lane = 1000) => runner.pass({ lane, tag: `cloud lane ${lane - 999}`, cloud: true });

test('a cloud lane pushes the goal\'s branch and starts it there with the role and task a session here gets, on a tool that can run there', async () => {
  const f = cloudFixture({ far: {} });
  f.deps.catalog = () => ({ ...structuredClone(TEST_CATALOG), build: [{ tool: 'codex', model: 'gpt-6.2-sol', effort: 'high' }, { tool: 'claude', model: 'sonnet', effort: 'high' }] });
  let prompt = '';
  let current = null;
  f.answer = (call) => {
    prompt = f.files[call.args[call.args.indexOf('--prompt') + 1]];
    current = Object.entries(f.files).filter(([path]) => path.startsWith('/w/runner/current-')).map(([, text]) => JSON.parse(text));
    return okSession()(call);
  };
  assert.equal((await cloudPass(createRunner({ deps: f.deps }))).name, 'goal:prog/far', f.log.join('\n'));
  const [call] = f.calls.sessions;
  assert.deepEqual(call.args.slice(1, 4), ['cloud', 'watch', 'id1']);
  assert.equal(call.args[call.args.indexOf('--model') + 1], 'sonnet', 'codex stands first here and cannot run there');
  assert.ok(f.calls.git.some(([, verb, ...rest]) => verb === 'push' && rest.at(-1).startsWith('HEAD:refs/heads/')), 'the cloud clones what GitHub has');
  assert.equal(f.made[0].goal, 'prog/far');
  assert.match(prompt, /ROLE build-session:goal/u);
  assert.match(prompt, /The goal, as `mc goal show` renders it/u);
  assert.ok(prompt.includes('https://door.example id1.secret'));
  assert.equal(current[0].cloud, true);
  assert.equal(f.calls.attached.length, 0, 'this machine installs nothing for it');
});

test('the cloud takes only the kinds that are allowed, and a goal it could not start is left for this machine', async () => {
  const review = cloudFixture({ far: { stage: 'review', prs: [{ repo: 'memoro', number: 7 }] } });
  assert.equal((await cloudPass(createRunner({ deps: review.deps }))).ran, 0);
  assert.equal(review.calls.sessions.length, 0, 'a review is not allowed there');

  const f = cloudFixture({ far: {} });
  f.answer = () => ({ status: 1, stdout: '{"type":"system","subtype":"cloud_not_started","error":"no terminal"}\n', stderr: 'mc: the cloud session was not started: no terminal' });
  const runner = createRunner({ deps: f.deps });
  assert.equal((await cloudPass(runner)).ran, 0);
  assert.equal(f.files[`${GOALS}/far/LOG.md`], '', 'nothing is written on the goal');
  f.answer = okSession();
  assert.equal((await cloudPass(runner)).ran, 0, 'an outage is not tried on goal after goal');
  assert.equal((await runner.pass({ lane: 0, tag: 'lane 1' })).name, 'goal:prog/far');
});

test('a goal marked as one for mc-server is not started in the cloud, and a lane here takes it', async () => {
  const f = cloudFixture({ far: {} });
  f.files[`${GOALS}/far/STAYS-ON-MC-SERVER.md`] = 'needs mc image';
  f.answer = okSession();
  const runner = createRunner({ deps: f.deps });
  assert.equal((await cloudPass(runner)).ran, 0);
  assert.equal(f.made.length, 0);
  assert.equal((await runner.pass({ lane: 0, tag: 'lane 1' })).name, 'goal:prog/far');
});

test('sessions in the cloud and sessions here take no place from each other, and the cloud stops at its own number', async () => {
  const f = cloudFixture({ a: {}, b: {}, c: {} }, { lanes: 1 });
  f.deps.laneCount = () => ({ lanes: 1 });
  const { started, release } = gated(f);
  const runner = createRunner({ deps: f.deps });
  const far = cloudPass(runner);
  await new Promise((resolve) => setImmediate(resolve));
  const here = runner.pass({ lane: 0, tag: 'lane 1' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(started.length, 2, 'one there and one here at once, at one place each');
  const more = cloudPass(runner, 1001);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(started.length, 2, 'the one place in the cloud is taken');
  release();
  await Promise.all([far, here, more]);
});

/**
 * A stopped deploy's repair on the runner's fakes: the request is the real file, the session, GitHub, git and the
 * deploy command are the fixture's. `retries` is every call of the deploy command the runner made, `rows` the
 * deploy record it reads, `contains` whether main holds the landed memoro merge, `standing` the standing deploy
 * and `move` the move in progress.
 */
const DEPLOY_STARTED = '2026-08-29T09:00:00.000Z';
function deployMendFixture({ started = DEPLOY_STARTED } = {}) {
  const f = goalFixture({});
  f.deployState = { root: '/w', read: f.deps.read, write: f.deps.writeJson, lock: f.deps.lock };
  requestDeployRepair({ ...f.deployState, row: { started, sha: 'a'.repeat(40), stopped_at: 'deployer', note: 'wrangler fell over' }, holder: 'martin@laptop', now: f.deps.now, mkdir: () => {}, copy: () => {} });
  f.entries = () => readDeployMends(f.deployState);
  f.rows = []; f.retries = []; f.contains = true; f.prStates = {}; f.standing = null; f.move = null;
  f.deps.deploys = () => f.rows;
  f.deps.standingDeploy = () => f.standing;
  f.deps.openMove = () => f.move;
  f.retryAnswer = (options) => { f.rows.push({ holder: options.holder.name, outcome: 'deployed', started: '2026-08-29T10:00:00.000Z', ended: '2026-08-29T10:05:00.000Z' }); return 0; };
  f.deps.deployRun = async (argv, options) => { f.retries.push({ argv, options }); return f.retryAnswer(options); };
  const git = f.deps.git; const gh = f.deps.gh; const branches = new Set();
  f.deps.git = (cwd, args) => {
    if (args[0] === 'show-ref') return { ok: branches.has(args.at(-1)), stdout: '' };
    if (args[0] === 'merge-base' && args[1] === '--is-ancestor') return { ok: f.contains, stdout: '' };
    if (args[0] === 'worktree' && args[1] === 'add') { f.dirs.add(args.at(-2)); if (args.includes('-b')) branches.add(`refs/heads/${args[4]}`); }
    return git(cwd, args);
  };
  f.deps.gh = (cwd, args) => {
    if (args[0] === 'pr' && args[1] === 'view' && args.includes('state')) return { ok: true, stdout: JSON.stringify({ state: f.prStates[args[2]] || 'MERGED' }) };
    if (args[0] === 'pr' && args[1] === 'view' && args.includes('mergeCommit')) return { ok: true, stdout: JSON.stringify({ mergeCommit: { oid: `merge${args[2]}0000000000` } }) };
    return gh(cwd, args);
  };
  f.runner = createRunner({ deps: f.deps });
  f.publishes = (...prs) => (call) => { for (const [repo, pr] of prs) publishDeployMend({ ...f.deployState, repo, branch: f.entries()[0].branch, pr }); return okSession()(call); };
  return f;
}

test('a queued deploy repair is offered at the main-red mend\'s rank and launches a goal-less mend session in both worktrees', async () => {
  const f = deployMendFixture();
  const pick = f.runner.nextWork();
  assert.equal(pick.kind, 'mend');
  assert.equal(pick.deployMend.id, f.entries()[0].id);
  assert.match(pick.branch, /^mend\/deploy-[a-f0-9]{12}$/u);
  f.answer = (call) => {
    assert.equal(call.env.MC_ROLE, 'mend-session');
    assert.equal(call.env.MC_HEADLESS, '1');
    assert.equal(call.env.MC_DEPLOY_MEND, pick.deployMend.id);
    assert.equal(call.env.MC_GOAL, undefined);
    assert.equal(call.env.MC_MODEL, 'opus', 'the mend list default');
    assert.match(call.prompt, /wrangler fell over/u);
    assert.match(call.prompt, /Never run mc deploy/u);
    assert.equal(f.entries()[0].state, 'running');
    assert.equal(f.runner.nextWork()?.name === pick.name, false, 'a second lane cannot take it');
    return okSession()(call);
  };
  assert.equal((await f.runner.pass()).ran, 1);
  const added = f.calls.git.filter((call) => call[1] === 'worktree' && call[2] === 'add');
  assert.deepEqual(added.map((call) => call[0]).sort(), ['/home/memoro', '/home/memoro-cli']);
  assert.ok(added.every((call) => call.includes(pick.branch)), 'both trees are on the repair branch');
});

/** The endings that cut a goal-less mend short when it published nothing, each with the note its line carries. */
const MEND_CUT_SHORT = [
  { why: 'a quota', answer: REFUSED_429, note: 'quota' },
  { why: 'an offline ending', answer: UNREACHABLE, note: 'offline' },
  { why: 'a login refusal', answer: streamed(apiEndedSession('Not logged in · Please run /login', { api_error_status: null, num_turns: 1 })), note: 'interrupted' },
  { why: 'a server interruption', answer: SERVER_500, note: 'interrupted' },
  { why: 'a host refusal', answer: hostRefusedSession(), note: 'host-refused' },
];

test('a main-red mend and a deploy mend cut short by their provider are back in their queues with no attempt spent', async () => {
  for (const { why, answer, note } of MEND_CUT_SHORT) {
    const main = mainRedFixture(), deploy = deployMendFixture();
    for (const [f, entries, kind] of [[main, main.mainEntries, 'main-red mend'], [deploy, deploy.entries, 'deploy mend']]) {
      f.answer = answer;
      assert.equal((await createRunner({ deps: f.deps }).pass()).ran, 1, `${why}: ${kind}`);
      assert.equal(f.calls.sessions.length, 1, `${why}: ${kind}`);
      assert.ok(entries().length > 0);
      for (const entry of entries()) assert.deepEqual([entry.state, entry.failures ?? 0, entry.owner], ['queued', 0, undefined], `${why}: ${kind}`);
      assert.equal(f.log.filter((line) => new RegExp(`: ${kind} cut short by claude:opus \\(${note}[^)]*, 0 s\\) — back in the queue, no attempt spent$`, 'u').test(line)).length, 1, `${why}: ${kind}\n${f.log.join('\n')}`);
    }
  }
});

test('a deploy repair asked for a release before the branch was removed is closed, and no session starts', async () => {
  const f = deployMendFixture();
  updateDeployMendsFor(f, (entry) => { entry.rows[0].release = { branch: 'release/1705ee0' }; });
  assert.equal(f.runner.nextWork(), null, 'it is offered to no session');
  await f.runner.settleDeployMends();
  assert.deepEqual([f.entries()[0].state, f.entries()[0].reason], ['dropped', 'the release branch is gone']);
  assert.equal(f.calls.sessions.length, 0);
});

test('two attempts that publish nothing put a deploy repair on Martin, and no third session starts', async () => {
  const f = deployMendFixture();
  assert.equal((await f.runner.pass()).ran, 1);
  assert.deepEqual([f.entries()[0].state, f.entries()[0].failures], ['queued', 1]);
  assert.equal((await f.runner.pass()).ran, 1);
  assert.deepEqual([f.entries()[0].state, f.entries()[0].failures], ['Martin', 2]);
  assert.match(f.entries()[0].reason, /without a published PR or repaired/u);
  assert.equal(f.runner.nextWork(), null);
  assert.equal(f.calls.sessions.length, 2);
  assert.equal(f.retries.length, 0, 'nothing was repaired, so nothing is retried');
});

test('a repair whose memoro pull request landed is retried once, as the runner, through the deploy command', async () => {
  const f = deployMendFixture();
  f.answer = f.publishes(['memoro', 7]);
  await f.runner.pass();
  assert.equal(f.entries()[0].state, 'published');
  await f.runner.settleDeployMends();
  assert.equal(f.entries()[0].state, 'deployed');
  assert.equal(f.retries.length, 1);
  const [{ argv, options }] = f.retries;
  assert.deepEqual(argv, []);
  assert.equal(options.holder.name, `runner for martin@laptop, ${DEPLOY_STARTED}`);
  assert.equal(options.retry, true);
  assert.equal(options.env.MC_HEADLESS, undefined, 'the runner is the deployer of the retry');
  assert.equal(typeof options.onStop, 'function');
  assert.deepEqual([options.needs, options.version], [['merge70000000000'], undefined], 'a memoro repair needs a green that holds it');
  await f.runner.settleDeployMends();
  assert.equal(f.retries.length, 1, 'once');
});

/** The retry command standing on a move: the standing deploy is recorded and the command returns. */
const standsOnMove = (f) => (options) => {
  f.standing = { id: 'standing-1', runner_holder: options.holder.name, state: 'waiting', lines: ['standing on the move'] };
  options.onStand(f.standing);
  return 0;
};

/** How a standing retry ends: what the deploy record and the standing deploy then read, and the request's end. */
for (const [name, row, ended, state] of [
  ['shipped', { outcome: 'deployed' }, { state: 'shipped' }, ['deployed', undefined]],
  ['a move that ended untested', null, { state: 'nothing' }, ['stopped', 'nothing shipped: no green']],
  ['a deployer that failed', { outcome: 'failed' }, { state: 'nothing' }, ['Martin', 'the retry stopped: nothing shipped: no green']],
  ['a technical stop before the deployer', null, { state: 'nothing', technical: true }, ['Martin', 'the retry stopped: nothing shipped: no green']],
]) {
  test(`a retry that stands on a move is settled when the standing deploy ends: ${name}`, async () => {
    const f = deployMendFixture();
    f.retryAnswer = standsOnMove(f);
    f.answer = f.publishes(['memoro', 7]);
    await f.runner.pass();
    await f.runner.settleDeployMends();
    await f.runner.settleDeployMends();
    assert.deepEqual([f.entries()[0].state, f.entries()[0].standing], ['retrying', 'standing-1'], 'open while the deploy stands');
    Object.assign(f.standing, ended, { lines: ['nothing shipped: no green'] });
    if (row) f.rows.push({ holder: f.standing.runner_holder, started: '2026-08-29T10:00:00.000Z', ended: '2026-08-29T10:05:00.000Z', ...row });
    await f.runner.settleDeployMends();
    assert.deepEqual([f.entries()[0].state, f.entries()[0].reason], state);
    assert.equal(f.retries.length, 1, 'the one retry');
  });
}

test('a runner that died after the retry stood on a move leaves it open, and takes up its end', async () => {
  const f = deployMendFixture();
  f.answer = f.publishes(['memoro', 7]);
  await f.runner.pass();
  updateDeployMendsFor(f, (entry) => Object.assign(entry, { state: 'retrying', retried: true, retry_owner: 999999 }));
  f.standing = { id: 'standing-1', runner_holder: `runner for martin@laptop, ${DEPLOY_STARTED}`, state: 'preparing', lines: ['standing on the move'] };
  await f.runner.settleDeployMends();
  assert.equal(f.entries()[0].state, 'retrying');
  f.standing.state = 'shipped';
  f.rows.push({ holder: f.standing.runner_holder, outcome: 'deployed', started: '2026-08-29T10:00:00.000Z', ended: '2026-08-29T10:05:00.000Z' });
  await f.runner.settleDeployMends();
  assert.equal(f.entries()[0].state, 'deployed');
  assert.equal(f.retries.length, 0, 'not started again');
});

test('a memoro repair\'s retry waits while a typed deploy stands or the move in progress lacks the repair', async () => {
  const f = deployMendFixture();
  f.answer = f.publishes(['memoro', 7]);
  await f.runner.pass();
  f.standing = { id: 'typed', runner_holder: 'runner for someone', state: 'waiting', lines: ['joining'] };
  await f.runner.settleDeployMends();
  assert.deepEqual([f.entries()[0].state, f.entries()[0].wait_reason], ['repaired', 'a typed deploy stands']);
  f.standing = null;
  f.move = { head: 'b'.repeat(40) };
  const git = f.deps.git;
  f.deps.git = (cwd, args) => (args[1] === '--is-ancestor' && args[3] === 'b'.repeat(40) ? { ok: false, stdout: '' } : git(cwd, args));
  await f.runner.settleDeployMends();
  assert.deepEqual([f.entries()[0].state, f.entries()[0].wait_reason], ['repaired', 'the move in progress does not hold the repair']);
  assert.equal(f.retries.length, 0);
  f.move = null;
  await f.runner.settleDeployMends();
  assert.equal(f.retries.length, 1);
});

test('the session saying repaired is a repair too, and the retry follows', async () => {
  const f = deployMendFixture();
  f.answer = (call) => {
    const done = recordRepaired({ ...f.deployState, id: call.env.MC_DEPLOY_MEND, reason: 'removed a stale lock', role: call.env.MC_ROLE, named: call.env.MC_DEPLOY_MEND });
    assert.equal(done.ok, true, done.error);
    return okSession()(call);
  };
  await f.runner.pass();
  assert.equal(f.entries()[0].state, 'repaired');
  await f.runner.settleDeployMends();
  assert.equal(f.entries()[0].state, 'deployed');
  assert.equal(f.retries.length, 1);
  const [{ options }] = f.retries;
  assert.deepEqual([options.version, options.needs], ['a'.repeat(40), undefined], 'a repair outside memoro retries the same version');
});

test('the retry waits until main holds the landed memoro merge, and starts when it does', async () => {
  const f = deployMendFixture();
  f.answer = f.publishes(['memoro', 7]);
  await f.runner.pass();
  f.contains = false;
  await f.runner.settleDeployMends();
  assert.equal(f.retries.length, 0, 'main does not hold the repair: no retry');
  assert.deepEqual([f.entries()[0].state, f.entries()[0].waiting], ['repaired', 'green']);
  f.contains = true;
  await f.runner.settleDeployMends();
  assert.equal(f.retries.length, 1);
  assert.equal(f.entries()[0].state, 'deployed');
});

test('a landed repair of the runner\'s own code waits for the handover, and the retry is not started before it', async () => {
  const f = deployMendFixture();
  f.answer = f.publishes(['memoro-cli', 8]);
  await f.runner.pass();
  await f.runner.settleDeployMends();
  assert.equal(f.retries.length, 0);
  assert.deepEqual([f.entries()[0].state, f.entries()[0].waiting], ['repaired', 'handover']);
});

test('a request whose newest stop is older than 24 hours is repaired and not retried', async () => {
  const f = deployMendFixture({ started: '2026-08-27T09:00:00.000Z' });
  f.answer = f.publishes(['memoro', 7]);
  await f.runner.pass();
  await f.runner.settleDeployMends();
  assert.equal(f.retries.length, 0);
  assert.equal(f.entries()[0].state, 'not-retried');
  assert.match(f.entries()[0].reason, /24 hours/u);
});

test('a deploy that shipped since the stop ends the request unretried', async () => {
  const f = deployMendFixture();
  f.rows.push({ holder: 'someone', outcome: 'deployed', started: '2026-08-29T09:30:00.000Z', ended: '2026-08-29T09:40:00.000Z' });
  f.answer = f.publishes(['memoro', 7]);
  await f.runner.pass();
  await f.runner.settleDeployMends();
  assert.equal(f.retries.length, 0);
  assert.match(f.entries()[0].reason, /shipped since/u);
});

test('a pull request closed without merging is a failed attempt: the request is offered again', async () => {
  const f = deployMendFixture();
  f.answer = f.publishes(['memoro', 7]);
  await f.runner.pass();
  f.prStates['7'] = 'CLOSED';
  await f.runner.settleDeployMends();
  assert.deepEqual([f.entries()[0].state, f.entries()[0].failures], ['queued', 1]);
  assert.equal(f.retries.length, 0);
});

test('a retry that stops technically is never a new request and never a second retry: the request waits on Martin', async () => {
  const f = deployMendFixture();
  f.retryAnswer = (options) => {
    options.onStop({ row: { note: 'wrangler fell over again' }, code: '', technical: true });
    f.rows.push({ holder: options.holder.name, outcome: 'failed', started: '2026-08-29T10:00:00.000Z', note: 'wrangler fell over again' });
    return 1;
  };
  f.answer = f.publishes(['memoro', 7]);
  await f.runner.pass();
  await f.runner.settleDeployMends();
  assert.equal(f.entries().length, 1, 'no new request from a retry\'s stop');
  assert.deepEqual([f.entries()[0].state, f.entries()[0].failures, f.entries()[0].retried], ['Martin', 1, true]);
  assert.match(f.entries()[0].reason, /the retry stopped: wrangler fell over again/u);
  assert.equal(f.runner.nextWork(), null, 'no second mend session');
  await f.runner.pass();
  await f.runner.settleDeployMends();
  assert.equal(f.calls.sessions.length, 1);
  assert.equal(f.retries.length, 1, 'one retry, and then nothing more');
});

test('a request the desk requeues after its spent retry is mended again but never retried again', async () => {
  const f = deployMendFixture();
  f.retryAnswer = (options) => {
    options.onStop({ row: { note: 'wrangler fell over again' }, code: '', technical: true });
    f.rows.push({ holder: options.holder.name, outcome: 'failed', started: '2026-08-29T10:00:00.000Z', note: 'wrangler fell over again' });
    return 1;
  };
  f.answer = f.publishes(['memoro', 7]);
  await f.runner.pass();
  await f.runner.settleDeployMends();
  assert.equal(f.entries()[0].state, 'Martin');
  assert.equal(answerHeldDeployMend({ ...f.deployState, id: f.entries()[0].id, verb: 'requeue', reason: 'the cause is known now', role: 'person' }).ok, true);
  f.answer = f.publishes(['memoro', 9]);
  await f.runner.pass();
  await f.runner.settleDeployMends();
  assert.equal(f.entries()[0].state, 'not-retried');
  assert.match(f.entries()[0].reason, /one retry/u);
  assert.equal(f.retries.length, 1);
});

test('a retry that stops for a reason that is not technical ends the request', async () => {
  const f = deployMendFixture();
  f.retryAnswer = (options) => {
    options.onStop({ row: { note: 'the gate is red' }, code: 'red', technical: false });
    f.rows.push({ holder: options.holder.name, outcome: 'refused', started: '2026-08-29T10:00:00.000Z', note: 'the gate is red' });
    return 1;
  };
  f.answer = f.publishes(['memoro', 7]);
  await f.runner.pass();
  await f.runner.settleDeployMends();
  assert.deepEqual([f.entries()[0].state, f.entries()[0].reason], ['stopped', 'the gate is red']);
  assert.equal(f.retries.length, 1);
});

test('a retry the runner died in the middle of is settled from the deploy record, not repeated', async () => {
  const f = deployMendFixture();
  f.answer = f.publishes(['memoro', 7]);
  await f.runner.pass();
  updateDeployMendsFor(f, (entry) => Object.assign(entry, { state: 'retrying', retry_owner: 999999 }));
  f.rows.push({ holder: `runner for martin@laptop, ${DEPLOY_STARTED}`, outcome: 'deployed', started: '2026-08-29T10:00:00.000Z', ended: '2026-08-29T10:05:00.000Z' });
  await f.runner.settleDeployMends();
  assert.equal(f.entries()[0].state, 'deployed');
  assert.equal(f.retries.length, 0, 'not started a second time');
});

for (const [name, row] of [['a failed row', { outcome: 'failed', note: 'wrangler fell over again' }], ['no row at all', null]]) {
  test(`a retry the runner died in the middle of, with ${name}, waits on Martin and is never started again`, async () => {
    const f = deployMendFixture();
    f.answer = f.publishes(['memoro', 7]);
    await f.runner.pass();
    updateDeployMendsFor(f, (entry) => Object.assign(entry, { state: 'retrying', retried: true, retry_owner: 999999 }));
    if (row) f.rows.push({ holder: `runner for martin@laptop, ${DEPLOY_STARTED}`, started: '2026-08-29T10:00:00.000Z', ended: '2026-08-29T10:05:00.000Z', ...row });
    await f.runner.settleDeployMends();
    assert.equal(f.entries()[0].state, 'Martin');
    assert.match(f.entries()[0].reason, new RegExp(`runner ended during the retry; its deploy row reads ${row ? 'failed' : 'nothing'}`, 'u'));
    await f.runner.settleDeployMends();
    assert.equal(f.retries.length, 0, 'not started again');
    assert.equal(f.runner.nextWork(), null);
  });
}
function updateDeployMendsFor(f, change) { const entries = f.entries(); change(entries[0]); f.deps.writeJson('/w/runner/deploy-mend.json', { version: 1, entries }); }

/* ------------------------------------- a programme whose record states its phases */

const RECORD_AT = '/w/programs/prog/PROGRAMME.json';
const statedText = (after) => `${JSON.stringify({ schema: 'mc-programme', version: 1, horizon: null, end: 'Done when it holds.', state: 'open', created: '2026-11-14T10:20:30Z', created_by: 'person', phases: after === undefined ? { order: 'stated' } : { order: 'stated', after } }, null, 2)}\n`;
const plainText = () => `${JSON.stringify({ schema: 'mc-programme', version: 1, horizon: null, end: 'Done when it holds.', state: 'open', created: '2026-11-14T10:20:30Z', created_by: 'person' }, null, 2)}\n`;
/** Sessions that wait on `gate`, noting each goal they were started for. */
function gated(f) {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const started = [];
  f.answer = async (call) => { started.push(call.env.MC_GOAL); await gate; return okSession()(call); };
  return { started, release };
}
const lanes = (runner, n) => Array.from({ length: n }, (_, i) => runner.pass({ repo: 'memoro', lane: i + 1, tag: `memoro#${i + 1}` }));

test('a programme that states no dependency runs its phases side by side; a held goal and one on Martin stay out', async () => {
  const f = goalFixture({ one: {}, two: { phase: 2 }, held: { phase: 3 }, asks: { phase: 3, status: 'Martin' } });
  f.files[RECORD_AT] = statedText();
  f.files[`${GOALS}/held/.hold.json`] = HOLD();
  const { started, release } = gated(f);
  const runner = createRunner({ deps: f.deps });
  const both = lanes(runner, 2);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual([...started].sort(), ['prog/one', 'prog/two'], 'phases 1 and 2 had a session each at once');
  assert.equal((await runner.pass({ repo: 'memoro', lane: 3, tag: 'memoro#3' })).ran, 0, 'the held goal and the one waiting on Martin get none');
  release();
  await both;
  assert.deepEqual([...started].sort(), ['prog/one', 'prog/two']);
  assert.equal(where(f, 'held'), 'build · ready');
  assert.equal(where(f, 'asks'), 'build · Martin');
});

test('a dependency stated while a phase-1 session runs keeps the phase-2 goal back, with its stage and log as they were, until phase 1 is done', async () => {
  const f = goalFixture({ one: {}, two: { phase: 2 } });
  f.files[RECORD_AT] = statedText();
  const { started, release } = gated(f);
  const runner = createRunner({ deps: f.deps });
  const first = runner.pass({ repo: 'memoro', lane: 1, tag: 'memoro#1' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(started, ['prog/one'], 'a session on phase 1 is running');
  f.files[RECORD_AT] = statedText({ 2: [1] });
  const logBefore = f.files[`${GOALS}/two/LOG.md`];
  const second = runner.pass({ repo: 'memoro', lane: 2, tag: 'memoro#2' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(started, ['prog/one'], 'phase 2 waits now: no session starts on it');
  assert.equal((await second).ran, 0);
  assert.equal(where(f, 'two'), 'build · ready');
  assert.equal(f.files[`${GOALS}/two/LOG.md`], logBefore);
  release();
  await first;
  f.files[`${GOALS}/one/GOAL.json`] = withGoal(f.files[`${GOALS}/one/GOAL.json`], { stage: 'done' });
  f.answer = okSession();
  const next = await runner.pass({ repo: 'memoro', lane: 1, tag: 'memoro#1' });
  assert.equal(next.name, 'goal:prog/two', 'phase 1 done: phase 2 starts');
});

test('a record that is not JSON, or states a cycle, starts no session in its programme, plan session included, and is said once; another programme goes on', async () => {
  for (const [kind, text] of [['not JSON', '{ not json'], ['a cycle', statedText({ 2: [3], 3: [2] })]]) {
    const f = goalFixture({ one: {}, two: { phase: 2 }, draft: { stage: 'draft', phase: 3 } });
    f.files[RECORD_AT] = text;
    f.files[`/w/programs/other/goals/go/GOAL.json`] = goalJson({ repos: ['memoro'], title: 'go', goal: [] });
    f.files[`/w/programs/other/goals/go/LOG.md`] = '';
    f.dirs.add('/w/programs/other/goals/go/memoro');
    f.files[`${GOALS}/draft/GOAL.json`] = withGoal(f.files[`${GOALS}/draft/GOAL.json`], { success_criteria: [] });
    const runner = createRunner({ deps: f.deps });
    const otherFile = '/w/programs/other/goals/go/GOAL.json';
    f.answer = (call) => { f.files[otherFile] = withGoal(f.files[otherFile], { stage: 'done' }); return okSession()(call); };
    const results = [await runner.pass({ repo: 'memoro' }), await runner.pass({ repo: 'memoro' })];
    assert.deepEqual(f.calls.sessions.map((call) => call.env.MC_GOAL), ['other/go'], `${kind}: only the other programme's goal starts`);
    assert.equal(results[0].name, 'goal:other/go', kind);
    assert.equal(f.log.filter((line) => /prog: its record .* is invalid/u.test(line)).length, 1, `${kind}: said once`);
    for (const name of ['one', 'two', 'draft']) assert.equal(f.files[`${GOALS}/${name}/LOG.md`], '', `${kind}: nothing is written into ${name}`);
  }
});

test('a record without phases is today\'s order: the phase-2 goal gets no session while phase 1 is in build', async () => {
  const f = goalFixture({ first: { repos: 'elsewhere' }, second: { phase: 2 } });
  f.files[RECORD_AT] = plainText();
  assert.equal((await createRunner({ deps: f.deps }).pass({ repo: 'memoro' })).ran, 0);
  assert.equal(f.calls.sessions.length, 0);
  assert.equal(f.files[`${GOALS}/second/LOG.md`], '');
});

test('when the runner archives the last goal of phase 1 in a stated programme, the goals and the stated dependency keep to their phases', async () => {
  const f = goalFixture({
    late: { stage: 'done', log: finishedLog('2026-08-31T10:00Z', 'done') },
    next: { phase: 2 },
    after: { phase: 3 },
  }, { now: ARCHIVE_NOW });
  f.files[RECORD_AT] = statedText({ 3: [2] });
  await createRunner({ deps: f.deps }).chores();
  assert.equal(f.files[`${GOALS}/late/GOAL.json`], undefined, 'archived');
  assert.equal(goalField(f.files[`${GOALS}/next/GOAL.json`], 'phase'), 1);
  assert.equal(goalField(f.files[`${GOALS}/after/GOAL.json`], 'phase'), 2);
  assert.deepEqual(JSON.parse(f.files[RECORD_AT]).phases, { order: 'stated', after: { 2: [1] } });
});

/* ------------------------------------------------------------ the cut of a ready order */

const PROG = '/w/programs/prog';
const TURN_STATE = '/w/runner/programme-turn/prog.json';
/** The order the runner cuts: README.md with two parts, the second waiting for the first. */
const README_MD = '# prog\n\nEnd: Done when it holds.\n\nRepositories: memoro.\n\n## Parts\n\n### Part 1 — One\n\nSolution: the first thing.\n\n### Part 2 — Two\n\nSolution: the second thing.\n\n## Order\n\nOne, then two.\n';
const README_AT = `${PROG}/README.md`;
const recordWith = (changes) => `${JSON.stringify({ ...JSON.parse(plainText()), version: 2, state: 'ready', ...changes }, null, 2)}\n`;
/** The record `mc programs state prog ready` leaves for README_MD: ready, its dependencies written from the order's parts, the last goal's among them. */
const READY = recordWith({ phases: { order: 'stated', after: { 2: [1], 3: [2] } } });

/** A programme `prog` with a record and a README and no goal, as the cut finds it; `goals` are goals it already holds. */
function programmeFixture({ record = plainText(), readme = true, goals = {}, ...options } = {}) {
  const f = goalFixture(goals, options);
  if (record !== null) f.files[RECORD_AT] = record;
  if (readme) f.files[README_AT] = typeof readme === 'string' ? readme : README_MD;
  return f;
}
/** The desk's items as the runner's fake store reads them out of the fixture's files. */
function wireDesk(f) {
  const items = () => Object.entries(f.files).filter(([path]) => /^\/w\/martin\/items\/[^/]+\/item\.json$/u.test(path)).map(([, text]) => JSON.parse(text));
  f.deps.deskItems = { list: items, read: (id) => items().find((item) => item.id === id) ?? null };
  return items;
}
/** Goals of the old form the programme already holds, as a planning session wrote them: each names `parts` of README.md by its document. */
function writesGoals(f, goals) {
  for (const [name, { stage = 'draft', phase = 1, parts = [1, 2], status = 'ready' }] of Object.entries(goals)) {
    const documents = parts.length ? [{ label: `Part ${parts.join(', ')}`, path: README_AT }] : [];
    const text = goalJson({ stage, status, phase, repos: ['memoro'], title: name, goal: [], prs: [], documents });
    f.files[`${GOALS}/${name}/GOAL.json`] = stage === 'draft' ? withGoal(text, { success_criteria: [] }) : text;
    f.files[`${GOALS}/${name}/LOG.md`] = '';
    f.dirs.add(`${GOALS}/${name}/memoro`);
  }
}
const turnState = (f) => JSON.parse(f.files[TURN_STATE]);
/** The live goals of `prog` now, by name, each as `[name, '<stage> · <status>', phase, part]`; the last goal, Documentation, has no part. */
const goalsNow = (f) => [...new Set(Object.keys(f.files).filter((path) => path.startsWith(`${GOALS}/`) && path.endsWith('/GOAL.json') && !path.includes('/.archive/')).map((path) => path.slice(GOALS.length + 1).split('/')[0]))]
  .sort().map((name) => { const goal = parseGoal(f.files[`${GOALS}/${name}/GOAL.json`]); return [name, `${goal.stage} · ${goal.status}`, goal.phase, goal.part]; });
const said = (f, text) => f.log.filter((line) => line.includes(text)).length;

// The runner reconciles a repair release with its cut (mc-run.md, "Repair releases"). This order's one goal is of the
// old form, written with a contract before the cut became code, so every rule of an authored goal holds for it and the
// cut makes no goal. The verb `mc programs reconcile` and the planner's identity are gone; the fixture's writes of the
// goal stand in for a desk that took the order over.
test('runner keeps a stale or unreconciled repair release out of build and settlement; an authored goal whose released design changed needs a new contract before the cut reconciles', async t => {
  const root = mkdtempSync(join(tmpdir(), 'mc-runner-repair-release-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'programs');
  const dir = join(home, 'prog');
  const goalDir = join(dir, 'goals', 'restore');
  const pagePath = join(dir, 'README.md');
  const design = join(dir, 'designs', 'part-1', 'design.md');
  const recordPath = join(dir, 'PROGRAMME.json');
  const goalPath = join(goalDir, 'GOAL.json');
  const logPath = join(goalDir, 'LOG.md');
  const revision = 'b833c806-2932-46f3-81d6-ec21b75d8aad';
  const nextRevision = '88c2e348-d3e4-4a85-8270-cdfad7c64b6b';
  const oldDesign = 'Put row B before row A.';
  const newDesign = 'Put row A before row B.';
  const page = '# prog\n\nRepositories: memoro.\n\n## Parts\n\n### Part 1 — Restore order\n\n[Design](designs/part-1/design.md)\n';
  mkdirSync(goalDir, { recursive: true });
  mkdirSync(dirname(design), { recursive: true });
  writeFileSync(pagePath, page);
  writeFileSync(design, oldDesign);
  const before = goalJson({ stage: 'build', status: 'ready', title: 'Restore order',
    contract: [oldDesign], repos: ['memoro'], documents: [{ label: 'Part 1', path: pagePath }], prs: [] });
  writeFileSync(goalPath, before);
  const record = newRecord({ end: 'Order is restored.', createdBy: 'repair', repair: {
    sources: [{ kind: 'proposal', path: '/evidence/proposal.md', key: 'a'.repeat(64), digest: 'b'.repeat(64) }],
    release: { revision, manifest: repairSnapshot(dir).manifest },
  } });
  writeRecord(dir, { ...record, state: 'ready' });
  let expectedContract = oldDesign;
  const f = fixture({ root, capacity: capacityWith({ claude: 0.1 }), session: async call => {
    assert.equal(call.env.MC_ROLE, 'build-session:goal', 'no session plans or reconciles');
    assert.deepEqual(parseGoal(f.files[goalPath]).contract, [expectedContract]);
    f.files[logPath] = goalLog('2026-08-29T10:00Z');
    return okSession()(call);
  } });
  f.dirs.add(join(goalDir, 'memoro'));
  Object.assign(f.files, { [pagePath]: page, [recordPath]: readFileSync(recordPath, 'utf8'), [goalPath]: before, [logPath]: '' });
  const runner = createRunner({ deps: f.deps });
  /** The record as the runner reads and writes it. */
  const recorded = () => JSON.parse(f.files[recordPath]);
  const failures = () => JSON.parse(f.files[join(root, 'runner', 'programme-turn', 'prog.json')] ?? '{"failures":[]}').failures.map((failure) => failure.reason);

  writeFileSync(design, 'An unreviewed edit.');
  assert.equal((await runner.pass({ repo: 'memoro' })).ran, 0);
  assert.equal(f.calls.sessions.length, 0);
  assert.equal(f.files[goalPath], before);
  assert.equal(recorded().repair.reconciled, undefined, 'a stale release is not reconciled');

  // A current release nobody has reconciled: the runner's cut records it, and the goal builds in the same pass.
  writeFileSync(design, oldDesign);
  const built = await runner.pass({ repo: 'memoro' });
  assert.equal(recorded().repair.reconciled?.revision, revision, f.log.join('\n'));
  assert.equal(built.name, 'goal:prog/restore', f.log.join('\n'));
  assert.equal(f.calls.sessions.at(-1).env.MC_REPAIR_REVISION, revision);
  assert.deepEqual(f.deps.list(join(dir, 'goals')), ['restore'], 'an order whose goals are all of the old form gets no goal from the cut');
  assert.equal(recorded().phases, undefined, 'and keeps the dependencies its record states');

  writeFileSync(design, newDesign);
  const calls = f.calls.sessions.length;
  assert.equal((await runner.pass({ repo: 'memoro' })).ran, 0);
  assert.equal(f.calls.sessions.length, calls);
  // An independent reading and release are exercised in programme-review.test.js.
  // Supply that release here while keeping the real previous cut and runnable goal.
  const issued = recorded();
  issued.repair.release = { revision: nextRevision, manifest: repairSnapshot(dir).manifest };
  f.files[recordPath] = JSON.stringify(issued);
  assert.equal(runner.nextWork(), null, 'the old runnable goal cannot build under the new release');
  assert.deepEqual(failures(), ['the cut could not be made: restore: the released part changed — update its contract, take back its criterion marks and return it to draft or build before reconciliation']);
  assert.equal(recorded().repair.reconciled.revision, revision, 'the new release is not reconciled over an unchanged authored contract');
  const updated = withGoal(before, { contract: [newDesign] });
  f.files[goalPath] = updated;
  expectedContract = newDesign;
  assert.equal((await runner.pass({ repo: 'memoro' })).name, 'goal:prog/restore');
  assert.equal(recorded().repair.reconciled.revision, nextRevision);
  assert.equal(f.calls.sessions.at(-1).env.MC_REPAIR_REVISION, nextRevision);

  const merged = withGoal(updated, { stage: 'merge', status: 'ready', prs: ['memoro#31'] });
  f.files[goalPath] = merged;
  f.files[join(goalDir, REPAIR_HANDOFF)] = JSON.stringify({ revision: nextRevision, prs: [{ repo: 'memoro', pr: 31, sha: 'a'.repeat(40) }] });
  const gh = f.deps.gh;
  f.deps.gh = (cwd, args) => args[1] === 'view' && args[2] === '31' && args.includes('state')
    ? { ok: true, stdout: JSON.stringify({ state: 'MERGED' }) } : gh(cwd, args);
  let time = Date.parse('2026-08-29T11:00:00Z');
  f.deps.now = () => new Date(time);
  const recovery = createRunner({ deps: f.deps });
  writeFileSync(design, 'A later unreviewed edit.');
  recovery.nextWork();
  assert.equal(f.files[goalPath], merged, 'a late GitHub result must not settle the obsolete delivery');
  writeFileSync(design, newDesign);
  time += 60 * 60_000;
  recovery.nextWork();
  assert.equal(parseGoal(f.files[goalPath]).stage, 'done');
});

/* A released repair order `prog` as the runner's cut finds it. A release binds files on disk, so the page is under a
 * real directory and in the runner's files; the record is the runner's. `release(revision, page)` leaves what an
 * independent reading and `mc programs release` leave (programme-review.test.js exercises those): the page as it now
 * is, bound by a new release that names the goals of an earlier cut that never reconciled. */
const REPAIR_PAGE = '# prog\n\nRepositories: memoro.\n\n## Parts\n\n### Part 1 — One\n\nSolution: the first thing.\n\n### Part 2 — Two\n\nSolution: the second thing.\n';
const RELEASES = ['b833c806-2932-46f3-81d6-ec21b75d8aad', '88c2e348-d3e4-4a85-8270-cdfad7c64b6b'];
function repairOrder(t) {
  const root = mkdtempSync(join(tmpdir(), 'mc-runner-repair-cut-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, 'programs', 'prog');
  const pagePath = join(dir, 'README.md');
  const recordPath = join(dir, 'PROGRAMME.json');
  mkdirSync(dir, { recursive: true });
  const f = fixture({ root, capacity: capacityWith({ claude: 0.1 }), session: (call) => f.answer(call) });
  f.answer = okSession();
  f.files[recordPath] = JSON.stringify({ ...newRecord({ end: 'Order is restored.', createdBy: 'repair', repair: {
    sources: [{ kind: 'proposal', path: '/evidence/proposal.md', key: 'a'.repeat(64), digest: 'b'.repeat(64) }] } }), state: 'ready' });
  const record = () => JSON.parse(f.files[recordPath]);
  const release = (revision, page = REPAIR_PAGE) => {
    writeFileSync(pagePath, page);
    f.files[pagePath] = page;
    const { repair, ...rest } = record();
    const interrupted = interruptedRepairCut(dir, repair, { list: f.deps.list, read: f.deps.read });
    f.files[recordPath] = JSON.stringify({ ...rest, repair: { ...repair, release: { revision, manifest: repairSnapshot(dir).manifest, ...interrupted } } });
  };
  const goalFile = (name) => join(dir, 'goals', name, 'GOAL.json');
  const goals = () => f.deps.list(join(dir, 'goals')).sort().map((name) => { const goal = parseGoal(f.files[goalFile(name)]); return [name, `${goal.stage} · ${goal.status}`, goal.phase, goal.part]; });
  const entries = (name) => parseLog(f.files[join(dir, 'goals', name, 'LOG.md')]);
  const failures = () => JSON.parse(f.files[join(root, 'runner', 'programme-turn', 'prog.json')] ?? '{"failures":[]}').failures.map((failure) => failure.reason);
  const admitted = (name, revision) => repairGoalAdmission(dir, name, { read: f.deps.read, revision });
  return { f, dir, pagePath, recordPath, record, release, goalFile, goals, entries, failures, admitted, runner: createRunner({ deps: f.deps }) };
}

// Order: repair releases are cut by code. Fault replayed: `cutOrders` made to return after `cutParts` without recording
// the reconciliation (`return { made }` for a repair release too): the three goals are cut, and the first assertion,
// on `record().repair.reconciled`, fails (undefined is not the released revision).
test('the cut of a released repair order: one pass makes a goal per released part and the documentation goal, records the release as reconciled with the order its parts give, and starts the first part; a later release that changes a part leaves its unfinished goal as it is and gives the next session the new text', async (t) => {
  const o = repairOrder(t);
  const [first, second] = RELEASES;
  o.release(first);
  const started = await o.runner.pass({ repo: 'memoro' });
  assert.deepEqual([o.record().repair.reconciled?.revision, o.record().repair.reconciled?.reason], [first, 'cut by code: one goal per released part'], o.f.log.join('\n'));
  assert.deepEqual(o.goals(), [['one', 'build · ready', 1, 1], ['prog-documentation', 'build · ready', 3, undefined], ['two', 'build · ready', 2, 2]]);
  assert.deepEqual(o.record().repair.reconciled.parts.map(([number]) => number), [1, 2]);
  assert.deepEqual(o.record().repair.reconciled.goals.map(([name, , parts]) => [name, parts]).sort(), [['one', [1]], ['prog-documentation', []], ['two', [2]]], 'the documentation goal is reconciled though it names no part');
  assert.deepEqual(o.record().phases, { order: 'stated', after: { 2: [1], 3: [2] } }, 'the same write states what each part waits for');
  assert.deepEqual(parseGoal(o.f.files[o.goalFile('two')]).documents, [{ label: 'Part 2', path: o.pagePath }], 'a goal points at the programme\'s README.md');
  assert.equal(said(o.f, 'programme:prog: cut — Part 1 is prog/one, Part 2 is prog/two, Documentation is prog/prog-documentation, in build · ready'), 1);
  assert.equal(started.name, 'goal:prog/one', 'a goal session is admitted in that pass');
  assert.equal(o.f.calls.sessions[0].env.MC_REPAIR_REVISION, first);
  assert.ok(o.f.calls.sessions[0].prompt.includes('PART 1 — One, as README.md has it now\n\n### Part 1 — One\n\nSolution: the first thing.'), o.f.calls.sessions[0].prompt);
  assert.equal(o.admitted('prog-documentation', first).release.revision, first);
  assert.deepEqual(o.failures(), []);

  // A second release changes both parts. Part 1's goal is unfinished in build: its file is not touched. Part 2's goal
  // is in review (the fixture puts it there): its judged work was built from the old part, so it returns to build.
  o.f.files[o.goalFile('two')] = withGoal(o.f.files[o.goalFile('two')], { stage: 'review' });
  const untouched = o.f.files[o.goalFile('one')];
  o.release(second, REPAIR_PAGE.replace('Solution: the first thing.', 'Solution: the first thing, said better.').replace('Solution: the second thing.', 'Solution: another second thing.'));
  assert.match(o.admitted('one').problems[0], /prog is not reconciled for this repair release/u, 'released and not yet cut: nothing is admitted');
  o.runner.nextWork();
  assert.equal(o.record().repair.reconciled.revision, second, o.f.log.join('\n'));
  assert.equal(o.f.files[o.goalFile('one')], untouched, 'a changed part asks nothing of its unfinished goal');
  assert.deepEqual(o.goals().map(([name, state]) => [name, state]), [['one', 'build · ready'], ['prog-documentation', 'build · ready'], ['two', 'build · ready']], 'no second goal is cut for a changed part');
  assert.deepEqual([o.entries('two').at(-1).tool, o.entries('two').at(-1).comment], ['runner', 'its released part changed — back to build']);
  assert.match(o.admitted('one', first).problems[0], /different repair release/u);
  assert.equal((await o.runner.pass({ repo: 'memoro' })).name, 'goal:prog/one');
  const next = o.f.calls.sessions.at(-1);
  assert.equal(next.env.MC_REPAIR_REVISION, second);
  assert.ok(next.prompt.includes('### Part 1 — One\n\nSolution: the first thing, said better.'), next.prompt);
  assert.equal(next.prompt.includes('Solution: the first thing.'), false, 'the earlier wording is gone');
  assert.deepEqual(o.failures(), []);
});

test('the cut of a released repair order: a release that removes a part reconciles and leaves that part\'s goal unstarted for the desk to drop', async (t) => {
  const o = repairOrder(t);
  const [first, second] = RELEASES;
  o.release(first);
  o.runner.nextWork();
  const left = o.f.files[o.goalFile('two')];
  o.release(second, REPAIR_PAGE.replace(/### Part 2 — Two[\s\S]*$/u, ''));
  o.runner.nextWork();
  assert.equal(o.record().repair.reconciled.revision, second, o.f.log.join('\n'));
  assert.deepEqual(o.record().repair.reconciled.goals.map(([name]) => name).sort(), ['one', 'prog-documentation'], 'the goal of the removed part is not among the reconciled goals');
  assert.deepEqual(o.record().phases.after, { 2: [1] }, 'the documentation goal waits for the one part that is left');
  assert.equal(o.f.files[o.goalFile('two')], left, 'nothing is dropped or rewritten by code');
  assert.deepEqual(o.failures(), []);
  // Part 1 is built and lands; the documentation goal follows; the goal whose part left never starts.
  assert.equal((await o.runner.pass({ repo: 'memoro' })).name, 'goal:prog/one');
  o.f.files[o.goalFile('one')] = withGoal(o.f.files[o.goalFile('one')], { stage: 'done' });
  assert.equal((await o.runner.pass({ repo: 'memoro' })).name, 'goal:prog/prog-documentation');
  o.f.files[o.goalFile('prog-documentation')] = withGoal(o.f.files[o.goalFile('prog-documentation')], { stage: 'done' });
  assert.equal((await o.runner.pass({ repo: 'memoro' })).ran, 0);
  assert.deepEqual(o.f.calls.sessions.map((call) => call.env.MC_GOAL), ['prog/one', 'prog/prog-documentation']);
  assert.equal(said(o.f, 'goal:prog/two: two is not reconciled for this repair release — no session is started'), 1);
});

test('the cut of a released repair order: a cut whose reconciliation is not recorded is a failure and admits no session; the next release reconciles the goals that cut left', async (t) => {
  const o = repairOrder(t);
  const [first, second] = RELEASES;
  o.release(first);
  const { write } = o.f.deps;
  let full = true;
  o.f.deps.write = (path, text) => { if (full && path === o.recordPath) throw new Error('no space left on device'); return write(path, text); };
  assert.equal((await o.runner.pass({ repo: 'memoro' })).ran, 0);
  assert.deepEqual(o.goals().map(([name]) => name), ['one', 'prog-documentation', 'two'], 'the goals were cut');
  assert.equal(o.record().repair.reconciled, undefined);
  assert.deepEqual(o.failures(), ['the cut could not be made: no space left on device']);
  assert.deepEqual(o.f.calls.sessions, [], 'delivery admission refuses every goal of a release that is not reconciled');
  assert.equal(said(o.f, 'goal:prog/one: prog is not reconciled for this repair release — no session is started'), 1);
  assert.match(o.admitted('one', first).problems[0], /prog is not reconciled for this repair release/u);
  // The order is released again before any cut reconciled: the release names the goals of the cut that never did.
  full = false;
  o.release(second);
  assert.deepEqual(o.record().repair.release.unreconciled.map(([name]) => name).sort(), ['one', 'prog-documentation', 'two']);
  assert.equal((await o.runner.pass({ repo: 'memoro' })).name, 'goal:prog/one', o.f.log.join('\n'));
  assert.equal(o.record().repair.reconciled.revision, second);
  assert.deepEqual(o.goals().map(([name]) => name), ['one', 'prog-documentation', 'two'], 'and no goal is cut twice');
  assert.equal(o.failures().length, 1, 'nothing more failed');
});

const draftRecordText = () => `${JSON.stringify({ ...JSON.parse(plainText()), version: 2, state: 'draft' }, null, 2)}\n`;

for (const kind of ['build', 'review', 'mend']) {
  const waitingFixture = () => {
    const f = kind === 'review' ? reviewFixture() : goalFixture({ waiting: { stage: kind === 'mend' ? 'merge' : 'build', status: kind === 'mend' ? 'blocked' : 'ready', prs: kind === 'mend' ? ['memoro#31'] : [] } });
    f.deps.pendingMerges = () => [];
    return f;
  };
  test(`programme draft holds ${kind} starts until ready without changing goal bytes`, async () => {
    const f = waitingFixture();
    f.files[RECORD_AT] = draftRecordText();
    const before = Object.fromEntries(Object.entries(f.files).filter(([path]) => path.startsWith(GOALS)));
    const runner = createRunner({ deps: f.deps });
    assert.equal((await runner.pass({ repo: 'memoro' })).ran, 0, kind);
    assert.equal((await runner.pass({ repo: 'memoro' })).ran, 0, 'still draft');
    assert.equal(f.calls.sessions.length, 0, 'no session');
    assert.deepEqual(Object.fromEntries(Object.entries(f.files).filter(([path]) => path.startsWith(GOALS))), before);
    assert.equal(f.log.filter(line => line.includes('prog is draft — no session is started')).length, 1, 'one wait line');
    f.files[RECORD_AT] = plainText();
    assert.equal((await runner.pass({ repo: 'memoro' })).ran, 1, 'legacy open remains admitted');
    assert.equal(f.calls.sessions[0].env.MC_ROLE, { build: 'build-session:goal', review: 'review-session:goal', mend: 'mend-session' }[kind]);
  });

  test(`programme state draft during ${kind} admission cancels only the unstarted session`, async () => {
    const f = waitingFixture();
    f.files[RECORD_AT] = plainText();
    f.deps.attachDeps = async () => { f.files[RECORD_AT] = draftRecordText(); return { ok: true }; };
    const before = Object.fromEntries(Object.entries(f.files).filter(([path]) => path.startsWith(GOALS)));
    assert.equal((await createRunner({ deps: f.deps }).pass({ repo: 'memoro' })).ran, 0);
    assert.equal(f.calls.sessions.length, 0, 'no session after draft during allocation');
    assert.deepEqual(Object.fromEntries(Object.entries(f.files).filter(([path]) => path.startsWith(GOALS))), before);
  });
}

test('programme draft leaves a running build free to finish and a queued merge free to land', async () => {
  const build = goalFixture({ building: {} });
  build.files[RECORD_AT] = plainText();
  build.answer = (call) => { build.files[RECORD_AT] = draftRecordText(); return endsGoal(build)(call); };
  assert.equal((await createRunner({ deps: build.deps }).pass({ repo: 'memoro' })).ran, 1);
  assert.equal(where(build, 'building'), 'done · ready', 'running session finished its own work');

  const f = goalFixture({ queued: { stage: 'merge', prs: ['memoro#31'] } });
  f.files[RECORD_AT] = draftRecordText();
  f.deps.pendingMerges = () => [{ repo: 'memoro', pr: 31, state: 'queued' }];
  const gh = f.deps.gh;
  let merged = false;
  f.deps.gh = (cwd, args) => args[0] === 'pr' && args[1] === 'view' && args.includes('state')
    ? { ok: true, stdout: JSON.stringify({ state: merged ? 'MERGED' : 'OPEN' }) } : gh(cwd, args);
  const runner = createRunner({ deps: f.deps });
  assert.equal((await runner.pass({ repo: 'memoro' })).ran, 0);
  assert.equal(where(f, 'queued'), 'merge · ready', 'queue remains merger-owned, not a mend');
  merged = true; // The merger/GitHub boundary reports its landed job; the runner never performs Git merges.
  f.deps.now = () => new Date('2026-08-29T10:06:00Z');
  assert.equal((await runner.pass({ repo: 'memoro' })).ran, 0);
  assert.equal(where(f, 'queued'), 'done · ready');
  assert.equal(f.calls.sessions.length, 0);
  assert.match(goalEntries(f, 'queued').at(-1).done, /landed memoro#31/u);
});

// Order mc-parts-are-goals, Part 1. Fault replayed: `cutParts` made to skip a part that has no goal (the last one):
// the three goals asserted here are then two, and the assertion on `goalsNow` fails.
test('the cut: one pass of a ready order of three parts, the third in parallel with the second, leaves a goal per part and the documentation goal in build · ready with every model route unavailable and launches no session; the second and third start only when the first is done, and the documentation goal when all three are', async () => {
  const three = README_MD.replace('## Order', '### Part 3 — Three\n\nIn parallel with the previous part.\n\n## Order');
  // Every plan is spent and every API is off: no list has a route.
  const f = programmeFixture({ record: recordWith({ phases: { order: 'stated', after: { 2: [1], 3: [1], 4: [2, 3] } } }), readme: three, capacity: capacityWith({ claude: 1, codex: 1 }) });
  f.deps.billing = { ...f.deps.billing, readApi: () => ({ claude: false, codex: false }) };
  const runner = createRunner({ deps: f.deps });
  assert.equal((await runner.pass({ repo: 'memoro' })).ran, 0, 'no route: nothing runs');
  assert.deepEqual(goalsNow(f), [['one', 'build · ready', 1, 1], ['prog-documentation', 'build · ready', 4, undefined], ['three', 'build · ready', 3, 3], ['two', 'build · ready', 2, 2]]);
  assert.deepEqual(f.calls.sessions, [], 'no session, of kind plan or of any other');
  assert.deepEqual(runRows(f.files), [], 'and no runs.tsv row');
  assert.equal(Object.keys(f.files).some((path) => path.startsWith('/w/runner/current-')), false, 'no lane file');
  assert.equal(said(f, 'programme:prog: cut — Part 1 is prog/one, Part 2 is prog/two, Part 3 is prog/three, Documentation is prog/prog-documentation, in build · ready'), 1);
  const two = parseGoal(f.files[`${GOALS}/two/GOAL.json`]);
  assert.deepEqual([two.title, two.repos, two.success_criteria, two.documents], ['Two', ['memoro'], [], [{ label: 'Part 2', path: README_AT }]]);
  assert.deepEqual(goalEntries(f, 'two').map((entry) => [entry.tool, entry.stage, entry.status, entry.done]), [['runner', 'build', 'ready', 'cut from Part 2 of README.md']]);
  assert.equal(JSON.parse(f.files[RECORD_AT]).state, 'ready', 'the record is as it was');
  await runner.pass({ repo: 'memoro' });
  assert.equal(goalsNow(f).length, 4, 'a second pass cuts nothing more');
  assert.equal(f.files[TURN_STATE], undefined, 'and nothing failed');

  // With a route: Part 1 runs alone, and Parts 2 and 3 start side by side once it is done.
  f.deps.capacity.write(capacityWith({ claude: 0.1 }));
  const first = gated(f);
  const alone = lanes(runner, 3);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(first.started, ['prog/one'], 'the parts that wait are not started');
  first.release();
  await Promise.all(alone);
  assert.deepEqual(first.started, ['prog/one']);
  f.files[`${GOALS}/one/GOAL.json`] = withGoal(f.files[`${GOALS}/one/GOAL.json`], { stage: 'done' });
  const next = gated(f);
  const beside = lanes(runner, 3);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual([...next.started].sort(), ['prog/three', 'prog/two'], 'Part 1 done: Parts 2 and 3 start, side by side, and the documentation goal waits for both');
  next.release();
  await Promise.all(beside);
  // Every part done: the documentation goal starts, and its session is given its task and the order whole.
  f.files[`${GOALS}/two/GOAL.json`] = withGoal(f.files[`${GOALS}/two/GOAL.json`], { stage: 'done' });
  assert.equal(runner.nextWork().name, 'goal:prog/three', 'one part of the last group is still to finish');
  f.files[`${GOALS}/three/GOAL.json`] = withGoal(f.files[`${GOALS}/three/GOAL.json`], { stage: 'done' });
  f.answer = okSession();
  assert.equal((await runner.pass({ repo: 'memoro' })).name, 'goal:prog/prog-documentation');
  const last = f.calls.sessions.at(-1).prompt;
  assert.ok(last.includes('The goal is the last goal of an order, Documentation: your role applies as written, and its section "A goal with criteria of its own" does not.'), last);
  assert.ok(last.includes(`This is its task, and after it the order as README.md has it now:\n\nDOCUMENTATION — the last goal of programme prog\n\nEvery part of the order has landed. Read the order below, the LOG.md of every goal of the programme (in ${PROG}/goals/.archive/ and goals/)`), last);
  assert.ok(last.trimEnd().endsWith(three.trimEnd()), 'the order whole, every part in it');
  assert.equal(f.calls.sessions.every((call) => call.env.MC_ROLE === 'build-session:goal'), true, 'every session is a build of a goal');
});

test('a session on a goal that is a part is given the part byte for byte as README.md has it then, and the edited part the next time', async () => {
  const f = programmeFixture({ record: READY });
  const runner = createRunner({ deps: f.deps });
  assert.equal((await runner.pass({ repo: 'memoro' })).name, 'goal:prog/one');
  const [first] = f.calls.sessions;
  const part = '### Part 1 — One\n\nSolution: the first thing.';
  assert.ok(first.prompt.includes(`PART 1 — One, as README.md has it now\n\n${part}\n\n# prog\n\nEnd: Done when it holds.\n\nRepositories: memoro.\n\n## Parts\n`), first.prompt);
  assert.ok(first.prompt.trimEnd().endsWith('## Order\n\nOne, then two.'), 'the sections outside the parts follow, to the end');
  assert.equal(first.prompt.includes('### Part 2'), false, 'no other part is given');
  assert.ok(first.prompt.includes('The goal is a part of an order: your role applies as written, and its section "A goal with criteria of its own" does not.'));
  assert.doesNotMatch(first.prompt, /as `mc goal show` renders it|CRITERIA|none yet/u, 'no rendered goal: it holds no text');
  const edited = 'Solution: the first thing, said better.\n\nDesign: Terminal text.';
  f.files[README_AT] = README_MD.replace('Solution: the first thing.', edited);
  assert.equal((await runner.pass({ repo: 'memoro' })).name, 'goal:prog/one');
  const second = f.calls.sessions[1];
  assert.ok(second.prompt.includes(`PART 1 — One, as README.md has it now\n\n### Part 1 — One\n\n${edited}\n\n# prog`), second.prompt);
  assert.equal(second.prompt.includes('Solution: the first thing.'), false, 'the earlier wording is gone');
  assert.deepEqual(goalsNow(f).map(([name]) => name), ['one', 'prog-documentation', 'two'], 'an edited part gets no second goal');
});

// Fault protected: the round corrects its order and the review after it has nothing to compare the correction with.
test('the desk\'s round on a part is told why the goal came there, and README.md as it was is kept beside the goal; a build keeps no copy', async () => {
  const f = programmeFixture({ record: READY });
  const runner = createRunner({ deps: f.deps });
  await runner.pass({ repo: 'memoro' });
  const before = `${GOALS}/one/ORDER-BEFORE.md`;
  assert.equal(f.files[before], undefined, 'a build changes no order');
  f.files[`${GOALS}/one/GOAL.json`] = withGoal(f.files[`${GOALS}/one/GOAL.json`], { stage: 'desk' });
  f.files[`${GOALS}/one/LOG.md`] += '\n## 2026-08-29T10:00Z · codex sol · desk · ready · by build\n\nComment: goal defect: Solution — it asks for a second store beside the one in src/store.js\n';
  assert.equal((await runner.pass({ repo: 'memoro' })).name, 'goal:prog/one');
  const round = f.calls.sessions.at(-1);
  assert.equal(round.env.MC_ROLE, 'desk-round');
  assert.match(round.prompt, /This is the goal's round at the desk\. It came here with this word: goal defect: Solution — it asks for a second store/u);
  const kept = f.files[before];
  assert.match(kept, /^<!-- README\.md as it was when prog\/one came to the desk, 2026-08-29T10:00Z -->\n/u);
  assert.equal(kept.split('\n').slice(1).join('\n'), README_MD);
  // Fault protected: a second session of the round keeps the README the first one changed, and the review sees no change.
  f.files['/w/programs/prog/README.md'] = README_MD.replace('# ', '# Corrected ');
  assert.equal((await runner.pass({ repo: 'memoro' })).name, 'goal:prog/one');
  assert.equal(f.calls.sessions.at(-1).env.MC_ROLE, 'desk-round');
  assert.equal(f.files[before], kept);
});

test('a model that declined a goal cut from an order is passed by while the order is unchanged, and is eligible again after a line is added under ## Decided', async () => {
  const readme = README_MD.replace('## Order\n', '## Decided\n\n- One comes first.\n\n## Order\n');
  const f = programmeFixture({ record: READY, readme });
  f.deps.catalog = () => ({ ...structuredClone(TEST_CATALOG), providerPriority: 'claude',
    build: [TEST_CATALOG.build[0], { tool: 'codex', model: 'gpt-6-luna', effort: 'high' }],
  });
  const pass = async (answer) => { f.deps.capacity.write(capacityWith({ claude: 0.1, codex: 0.9 })); f.answer = answer; return createRunner({ deps: f.deps }).pass({ repo: 'memoro' }); };
  const launched = () => { const { env } = f.calls.sessions.at(-1); return `${env.MC_TOOL}:${env.MC_MODEL}`; };
  const log = `${GOALS}/one/LOG.md`;
  const entry = (call, body) => { f.files[log] = `${f.files[log] ?? ''}\n## 2026-08-29T10:00Z · ${call.env.MC_TOOL} ${call.env.MC_MODEL} · build · ready\n\n${body}\n`; return okSession()(call); };
  const declinesPart = (call) => entry(call, 'Comment: declined: the part needs more than I can hold');
  const buildsPart = (call) => entry(call, `Done: arbete\nNext: next ${f.calls.sessions.length}`);
  assert.equal((await pass(declinesPart)).name, 'goal:prog/one');
  assert.equal(launched(), 'claude:opus');
  assert.equal((await pass(buildsPart)).name, 'goal:prog/one');
  assert.equal(launched(), 'codex:gpt-6-luna', 'passed by while the order is unchanged');
  f.files[README_AT] = readme.replace('- One comes first.\n', '- One comes first.\n- One keeps the old wording.\n');
  assert.equal((await pass(buildsPart)).name, 'goal:prog/one');
  assert.equal(launched(), 'claude:opus', 'a line under ## Decided is a new text for the declined model');
});

test('a goal whose part has left the order starts no session, said once, and is not dropped; restored, it starts; a landed goal\'s edited part is not cut again', async () => {
  const f = programmeFixture({ record: READY });
  const runner = createRunner({ deps: f.deps });
  runner.nextWork();
  assert.deepEqual(goalsNow(f).map(([name]) => name), ['one', 'prog-documentation', 'two']);
  f.files[README_AT] = README_MD.replace(/### Part 1 — One[\s\S]*?(?=### Part 2)/u, '');
  assert.equal((await runner.pass({ repo: 'memoro' })).ran, 0);
  assert.equal((await runner.pass({ repo: 'memoro' })).ran, 0);
  assert.deepEqual(f.calls.sessions, [], 'no session on it, and Part 2 still waits for it');
  assert.equal(said(f, 'goal:prog/one: its part has left the order — restore Part 1 in README.md or drop the goal — no session is started'), 1);
  assert.deepEqual(goalsNow(f).map(([name, state]) => [name, state]), [['one', 'build · ready'], ['prog-documentation', 'build · ready'], ['two', 'build · ready']], 'nothing is dropped by code');
  f.files[README_AT] = README_MD;
  assert.equal((await runner.pass({ repo: 'memoro' })).name, 'goal:prog/one', 'restored: it starts');
  // Landed, then its part is edited: nothing is cut again, and nothing starts on it.
  f.files[`${GOALS}/one/GOAL.json`] = withGoal(f.files[`${GOALS}/one/GOAL.json`], { stage: 'done' });
  f.files[README_AT] = README_MD.replace('Solution: the first thing.', 'Solution: something else.');
  assert.equal(runner.nextWork().name, 'goal:prog/two');
  assert.deepEqual(goalsNow(f).map(([name]) => name), ['one', 'prog-documentation', 'two']);
});

// Why a programme is not due is `programmeDue`'s, covered case by case in programme-turn.test.js. Here: what the
// runner does with that answer through its own seams (its desk items, its horizon reader, its log), one case each.
test('the cut: nothing is cut for a programme that is not due, and what the desk must do is said once while it lasts', async () => {
  const withHorizon = recordWith({ ...JSON.parse(READY), horizon: 'h' });
  const table = [
    ['a record in state draft', (f) => { f.files[RECORD_AT] = draftRecordText(); }, null],
    ['an open desk item of kind programme', (f) => { wireDesk(f); f.files['/w/martin/items/x/item.json'] = JSON.stringify({ id: 'x', kind: 'programme', reference: 'programme:prog', state: 'for-martin', sort: 'mechanical', reversible: false, due_at: null }); }, null],
    ['a horizon that is reached', (f) => { f.files[RECORD_AT] = withHorizon; f.deps.horizon = () => ({ state: 'reached' }); }, 'prog: its horizon h reads reached — the programme is not cut while that lasts'],
    ['a record that does not state the order the parts give', (f) => { f.files[RECORD_AT] = plainText(); }, 'prog: its record does not state the order its parts give — the desk sets it ready again'],
  ];
  for (const [kind, make, line] of table) {
    const f = programmeFixture({ record: READY });
    make(f);
    const runner = createRunner({ deps: f.deps });
    assert.equal((await runner.pass({ repo: 'memoro' })).ran, 0, kind);
    runner.nextWork(); runner.nextWork();
    assert.deepEqual(goalsNow(f), [], `${kind}: no goal is made`);
    assert.deepEqual(f.calls.sessions, [], `${kind}: no session`);
    assert.equal(f.files[TURN_STATE], undefined, `${kind}: nothing counted`);
    if (line) assert.equal(said(f, line), 1, `${kind}: said once over three picks`);
    assert.equal(said(f, 'programme:prog'), 0, `${kind}: and nothing else is said of the cut`);
  }
});

test('the cut: a goal of the old form keeps its part and only the part without a goal is cut; an order is cut and a goal started in one pass', async () => {
  // An old order whose first part has a goal a planning session wrote: once it is set ready again, Part 2 alone is cut.
  const mixed = programmeFixture({ record: READY });
  writesGoals(mixed, { first: { stage: 'build', status: 'Martin', parts: [1] } });
  const kept = mixed.files[`${GOALS}/first/GOAL.json`];
  createRunner({ deps: mixed.deps }).nextWork();
  assert.deepEqual(goalsNow(mixed), [['first', 'build · Martin', 1, undefined], ['prog-documentation', 'build · ready', 3, undefined], ['two', 'build · ready', 2, 2]]);
  assert.equal(mixed.files[`${GOALS}/first/GOAL.json`], kept, 'the goal of the old form keeps its form');
  // An order beside another programme's build: the order is cut and the goal that waited longest starts, in one pass.
  const both = programmeFixture({ record: READY });
  both.files['/w/programs/other/goals/go/GOAL.json'] = goalJson({ repos: ['memoro'], title: 'go', goal: [] });
  both.files['/w/programs/other/goals/go/LOG.md'] = '';
  both.dirs.add('/w/programs/other/goals/go/memoro');
  assert.equal((await createRunner({ deps: both.deps }).pass({ repo: 'memoro' })).name, 'goal:other/go');
  assert.deepEqual(goalsNow(both).map(([name]) => name), ['one', 'prog-documentation', 'two'], 'the order was cut in that pass');
});

test('the cut: a cut that cannot be made is counted, the second opens a prepared item, a closed one lets it be tried again, two more open a for-martin brief, and a repaired order is cut', async () => {
  const f = programmeFixture({ record: READY, readme: README_MD.replace('Repositories: memoro.', 'Repositories: nowhere.') });
  const items = wireDesk(f);
  let clock = Date.parse('2026-11-15T09:00:00Z');
  f.deps.now = () => new Date(clock += 60_000);
  const runner = createRunner({ deps: f.deps });
  runner.nextWork();
  assert.deepEqual(turnState(f).failures.map((failure) => [failure.reason, failure.log]), [['the cut could not be made: Repositories: nowhere is not a repository mc knows', null]]);
  assert.deepEqual(items(), [], 'the first failure opens nothing and the next pass may try again');
  runner.nextWork();
  assert.equal(turnState(f).failures.length, 2);
  const [first] = items();
  assert.deepEqual([first.kind, first.reference, first.state, first.sort, first.reversible, first.due_at], ['programme', 'programme:prog', 'prepared', 'mechanical', null, null]);
  const dir = itemDirectory(first, f.deps.env);
  assert.ok(f.files[`${dir}/prepared.md`].includes('the cut could not be made: Repositories: nowhere is not a repository mc knows'), 'prepared.md names the reason');
  assert.equal(said(f, `programme:prog: the cut failed 2 times — desk item ${first.id} (prepared) opened`), 1);
  // The item is the decision lane's; nothing is cut or counted while it is open.
  runner.nextWork(); runner.nextWork();
  assert.equal(turnState(f).failures.length, 2, 'no cut is tried while the item is open');
  // Closed by decision: the cut is tried again; two more failures open a for-martin item.
  f.files[`${dir}/item.json`] = JSON.stringify({ ...first, state: 'closed', outcome: { by: 'decision', at: '2026-11-15T10:00:00Z' } });
  runner.nextWork();
  assert.deepEqual([turnState(f).failures.length, items().length], [3, 1], 'one failure since the item opens nothing');
  runner.nextWork();
  const second = items().find((item) => item.id !== first.id);
  assert.deepEqual([second.kind, second.state, second.sort, second.reversible, second.due_at], ['programme', 'for-martin', 'mechanical', false, null]);
  const brief = f.files[`${itemDirectory(second, f.deps.env)}/brief.md`];
  assert.match(brief, /## Vad det gäller/u);
  assert.match(brief, /## Rekommendation och skäl/u);
  assert.equal(`${itemDirectory(second, f.deps.env)}/prepared.md` in f.files, false);
  assert.equal(turnState(f).items.length, 2);
  runner.nextWork();
  assert.equal(turnState(f).failures.length, 4, 'and nothing is tried while that is open');
  assert.deepEqual(goalsNow(f), [], 'no goal was made by any of it');
  // The order repaired and the item closed: the cut is made, and nothing more is counted.
  f.files[`${itemDirectory(second, f.deps.env)}/item.json`] = JSON.stringify({ ...second, state: 'closed' });
  f.files[README_AT] = README_MD;
  runner.nextWork();
  assert.deepEqual(goalsNow(f).map(([name]) => name), ['one', 'prog-documentation', 'two']);
  assert.equal(turnState(f).failures.length, 4);
  assert.deepEqual(f.calls.sessions, []);
});

test('the cut: a part added to a cut order is cut once the record states the order its parts give; the parts\' goals are left as they are and the documentation goal moves after the new part', async () => {
  const f = programmeFixture({ record: READY });
  const runner = createRunner({ deps: f.deps });
  runner.nextWork();
  const before = Object.fromEntries(Object.entries(f.files).filter(([path]) => path.startsWith(GOALS) && !path.includes('/prog-documentation/')));
  f.files[README_AT] = README_MD.replace('## Order', '### Part 3 — Three\n\n## Order');
  runner.nextWork(); runner.nextWork();
  assert.deepEqual(goalsNow(f).map(([name]) => name), ['one', 'prog-documentation', 'two'], 'not cut before the order is set ready again');
  assert.equal(said(f, 'prog: its record does not state the order its parts give — the desk sets it ready again'), 1);
  f.files[RECORD_AT] = recordWith({ phases: { order: 'stated', after: { 2: [1], 3: [2], 4: [3] } } });
  runner.nextWork();
  assert.deepEqual(goalsNow(f), [['one', 'build · ready', 1, 1], ['prog-documentation', 'build · ready', 4, undefined], ['three', 'build · ready', 3, 3], ['two', 'build · ready', 2, 2]], 'the documentation goal is in the phase after the new part, so it waits for it');
  for (const [path, text] of Object.entries(before)) assert.equal(f.files[path], text, `${path} is as it was`);
  assert.equal(f.files[TURN_STATE], undefined, 'nothing failed');
});

test('the cut: an unreadable state file cuts nothing and is said once', async () => {
  for (const text of ['{ not json', JSON.stringify({ schema: 'mc-programme-turn', version: 1, programme: 'other', failures: [], items: [] })]) {
    const f = programmeFixture({ record: READY });
    f.files[TURN_STATE] = text;
    const runner = createRunner({ deps: f.deps });
    assert.equal((await runner.pass({ repo: 'memoro' })).ran, 0);
    await runner.pass({ repo: 'memoro' });
    assert.deepEqual(goalsNow(f), []);
    assert.equal(said(f, 'prog: runner/programme-turn/prog.json is unreadable'), 1, 'said once');
    assert.equal(f.files[TURN_STATE], text, 'left as it was');
  }
});

test('the runner archives a landed part without renumbering: each goal keeps its part\'s number as its phase, the record its dependencies, and the part that waited starts', async () => {
  const f = programmeFixture({ record: READY, now: ARCHIVE_NOW });
  const runner = createRunner({ deps: f.deps });
  runner.nextWork();
  f.files[`${GOALS}/one/GOAL.json`] = withGoal(f.files[`${GOALS}/one/GOAL.json`], { stage: 'done' });
  f.files[`${GOALS}/one/LOG.md`] = finishedLog('2026-08-31T10:00Z', 'done');
  await runner.chores();
  assert.equal(f.files[`${GOALS}/one/GOAL.json`], undefined, 'the landed part is archived');
  assert.deepEqual(goalsNow(f), [['prog-documentation', 'build · ready', 3, undefined], ['two', 'build · ready', 2, 2]], 'Part 2 is still phase 2, and no second goal is cut for Part 1');
  assert.deepEqual(JSON.parse(f.files[RECORD_AT]).phases, { order: 'stated', after: { 2: [1], 3: [2] } }, 'the record states what the order says');
  assert.equal(runner.nextWork().name, 'goal:prog/two', 'a phase whose goals are all archived is done');
});

// Retired with the planning session (order mc-parts-are-goals, Part 1; 2026-11-21). Each protected a rule of a session
// the runner no longer starts:
// - 'programme turn: an open programme whose parts are not yet cut gets one turn at the next pick, sequential and stated
//   alike': that one headless plan session was launched per due programme, with its claim, lane file, environment and
//   runs.tsv row. Replaced by the first test of this section: no session and no row.
// - 'programme turn: a goal left in draft is a failure naming it, and the turn is due again until the draft is in build,
//   held, decision-claimed or Martin's': that a draft the session left failed the turn and called it back. The cut
//   writes every goal in build; a draft is its writer's.
// - 'programme turn: a programme whose state becomes draft while running is not cut and counts no failure' and
//   'programme turn: the completion reads the record again under its lock — a settled record is not written, and a phase
//   written meanwhile is kept': the reading after a session that ran for minutes. The cut reads what is due again under
//   the lock and writes no record.
// - 'programme turn: a partial cut counts a failure; the next turn cuts the rest and the failure stands alone': a session
//   that named only some parts. The cut makes a goal for every part that has none, or throws and is counted.
// - 'programme turn: a quota, an offline and a refused-login ending write no failure, and a missing state file reads as
//   none' and 'programme turn: on agy the turn asks the registry — no check-in, its own provider refused on a login
//   ending, and no failure counted': provider endings of the session's launch counted nothing against the programme.
// - The four read-checkout tests ('read checkouts over three served repositories …', 'a leftover read checkout that is
//   clean and reachable is removed and made again …', 'a read checkout that holds work is retained …', 'another failure
//   to add a read checkout is a setup failure, and a failing fetch counts nothing'): that a checkout holding work was
//   never removed or reset, and that a fetch that failed counted nothing. The cut reads no code and makes no checkout.

/* ------------------------------------------------------------ the manager's curation turn */

const AREAS_FILE = JSON.stringify({ schema_version: 1, areas: [{ id: 'system', name: 'The system', covers: 'x', standards: [], paths: [], questions: [], page: 'docs/technical/areas/system.md' }] });
const CURATION_STATE = '/w/runner/manager-turn/curation.json';
const curationSeed = (started, bases = { memoro: 'a1', 'memoro-cli': 'b1' }) => JSON.stringify({ schema: 'mc-manager-turn', version: 1, kind: 'curation', started, bases });

/**
 * A runner with the manager's curation turn in view: both repositories declaring the source area `system`, origin/main
 * of each at the commit `world.heads` names, and the desk's items read out of the fixture's files. Nothing else is due:
 * no goal and no programme. `seedCuration` holds the turn back by a recent start.
 */
function managerFixture({ declaring = ['memoro', 'memoro-cli'], now = '2026-11-15T09:00:00Z', seedCuration = false, ...options } = {}) {
  const f = goalFixture({}, { now, ...options });
  const items = wireDesk(f);
  const world = { heads: { memoro: 'a1', 'memoro-cli': 'b1' }, ahead: {}, dirty: [], published: [], addFails: {} };
  f.world = world;
  if (seedCuration) f.files[CURATION_STATE] = curationSeed('2026-11-25T00:00:00Z');
  const base = f.deps.git;
  const repoOf = (path) => String(path).split('/').at(-1);
  f.deps.git = (cwd, args) => {
    const repo = repoOf(cwd);
    const inRepo = cwd === `/home/${repo}`;
    if (inRepo && args[0] === 'show' && args[1] === 'origin/main:.mc/areas.json') {
      f.calls.git.push([cwd, ...args]);
      return declaring.includes(repo) ? { ok: true, stdout: AREAS_FILE } : { ok: false, stdout: '', stderr: 'fatal: path .mc/areas.json exists on disk, but not in origin/main' };
    }
    if (inRepo && args.join(' ') === 'rev-parse --verify -q origin/main') { f.calls.git.push([cwd, ...args]); return { ok: true, stdout: `${world.heads[repo]}\n` }; }
    if (args[0] === 'worktree' && args[1] === 'add' && (args.includes('--detach') || args.includes('-b'))) {
      f.calls.git.push([cwd, ...args]);
      const path = args.at(-2);
      if (repoOf(path) in world.addFails) return { ok: false, stdout: '', stderr: `fatal: ${world.addFails[repoOf(path)]}` };
      f.dirs.add(path);
      return { ok: true, stdout: '' };
    }
    const inTree = String(cwd).startsWith('/w/runner/work/manager-');
    if (inTree && args[0] === 'status') { f.calls.git.push([cwd, ...args]); return { ok: true, stdout: world.dirty.includes(repoOf(cwd)) ? ' M x' : '' }; }
    if (inTree && args[0] === 'merge-base') { f.calls.git.push([cwd, ...args]); return { ok: true, stdout: '' }; }
    if (inTree && args[0] === 'rev-list') { f.calls.git.push([cwd, ...args]); return { ok: true, stdout: `${world.ahead[repoOf(cwd)] ?? 0}\n` }; }
    if (inTree && args[0] === 'rev-parse' && args.includes('--verify') && String(args.at(-1)).startsWith('origin/manager/')) { f.calls.git.push([cwd, ...args]); return { ok: world.published.includes(repoOf(cwd)), stdout: 'tip\n' }; }
    if (args[0] === 'branch' && args[1] === '-D') { f.calls.git.push([cwd, ...args]); return { ok: true, stdout: '' }; }
    return base(cwd, args);
  };
  return { f, items, world };
}
const managerSessions = (f) => f.calls.sessions.filter((call) => call.env.MC_ROLE === 'manager');
const managerRows = (f) => runRows(f.files).filter((row) => row.kind === 'manager');
/** What a horizon session leaves: a programme record naming `slug`, as `mc programs create` writes it. */
test('curation turn: due at once with no state, in a worktree per declaring repository from origin/main, the cadence and the bases written, nothing opened on the desk', async () => {
  const { f, items, world } = managerFixture();
  let clock = Date.parse('2026-11-15T09:00:00Z');
  f.deps.now = () => new Date(clock);
  const runner = createRunner({ deps: f.deps });
  assert.equal(runner.nextWork().name, 'manager');
  const seen = {};
  f.answer = (call) => { seen.state = JSON.parse(f.files[CURATION_STATE]); seen.trees = f.calls.git.filter((git) => git[1] === 'worktree' && git[2] === 'add' && git.includes('-b')); return okSession()(call); };
  assert.equal((await runner.pass({ repo: 'memoro' })).ran, 1);
  const [call] = managerSessions(f);
  assert.deepEqual([call.env.MC_ROLE, call.env.MC_HEADLESS, 'MC_HORIZON' in call.env], ['manager', '1', false]);
  assert.ok(call.unsetEnv.includes('MC_HORIZON'));
  assert.match(call.cwd, /^\/w\/runner\/work\/manager-curation\/\d{8}T\d{6}Z$/u);
  assert.equal(seen.trees.length, 2);
  for (const tree of seen.trees) { assert.match(tree[5], /^manager\/curation-\d{8}T\d{6}Z$/u); assert.equal(tree.at(-1), 'origin/main'); }
  assert.deepEqual([seen.state.kind, seen.state.started, seen.state.bases], ['curation', '2026-11-15T09:00:00Z', {}], 'the cadence runs from the start, the bases are what the last success read');
  assert.deepEqual(JSON.parse(f.files[CURATION_STATE]).bases, world.heads, 'a success stores the commits it read');
  assert.match(managerRows(f)[0].note, /,curated$/u);
  assert.equal(managerRows(f)[0].name, 'manager:curation');
  assert.deepEqual(items(), []);
  assert.match(call.prompt, /Proposals in the areas, oldest first/u);
  // Not due again inside the 24 hours, whatever moved; after them only when main moved.
  world.heads.memoro = 'a2';
  clock += 23 * 3_600_000;
  assert.notEqual(runner.nextWork()?.name, 'manager');
  clock += 2 * 3_600_000;
  assert.equal(runner.nextWork().name, 'manager');
  world.heads.memoro = 'a1';
  clock += 120_000;
  assert.notEqual(runner.nextWork()?.name, 'manager', 'main has not moved past what the last curation read');
});

test('curation turn: a failed turn waits for the cadence and opens no item; a provider ending gives the cadence back; a published or empty worktree is removed, another kept and said once', async () => {
  const failed = managerFixture();
  failed.f.answer = () => ({ status: 1, stdout: '', stderr: 'boom', timedOut: false });
  const runner = createRunner({ deps: failed.f.deps });
  await runner.pass({ repo: 'memoro' });
  assert.match(managerRows(failed.f)[0].note, /^curation session exited 1/u);
  assert.ok(failed.f.log.some((line) => /manager:curation: curation failed/u.test(line)));
  assert.equal(JSON.parse(failed.f.files[CURATION_STATE]).started, '2026-11-15T09:00:00Z');
  assert.deepEqual(JSON.parse(failed.f.files[CURATION_STATE]).bases, {}, 'the bases stay what the last success read');
  assert.deepEqual(failed.items(), []);
  assert.notEqual(runner.nextWork()?.name, 'manager', 'bounded by the cadence');

  // A setup failure that is not the network's starts no session, spends the cadence and is said once, not every pick.
  const setup = managerFixture();
  setup.world.addFails = { 'memoro-cli': 'a branch named manager/curation-x already exists' };
  const setupRunner = createRunner({ deps: setup.f.deps });
  await setupRunner.pass({ repo: 'memoro' });
  assert.equal(managerSessions(setup.f).length, 0, 'no session');
  assert.deepEqual([JSON.parse(setup.f.files[CURATION_STATE]).started, JSON.parse(setup.f.files[CURATION_STATE]).bases], ['2026-11-15T09:00:00Z', {}]);
  assert.notEqual(setupRunner.nextWork()?.name, 'manager', 'bounded by the cadence');
  await setupRunner.pass({ repo: 'memoro' });
  assert.equal(setup.f.log.filter((line) => /manager:curation: no session started — setup:/u.test(line)).length, 1, 'said once');
  assert.deepEqual(setup.items(), []);

  const quota = managerFixture();
  quota.f.answer = REFUSED_429;
  await createRunner({ deps: quota.f.deps }).pass({ repo: 'memoro' });
  assert.equal(JSON.parse(quota.f.files[CURATION_STATE]).started, null, 'a provider ending gives the cadence back');

  const locked = managerFixture({ now: ROUTING_NOW.toISOString() });
  const prior = curationSeed('2026-08-27T09:00:00Z', { memoro: 'previous' });
  locked.f.files[CURATION_STATE] = prior;
  reserveFixture(locked.f, { build: [CLAUDE_RESERVE] });
  locked.f.answer = () => LOCKED_RESERVE;
  await createRunner({ deps: locked.f.deps }).pass({ repo: 'memoro' });
  assert.equal(managerSessions(locked.f).length, 1);
  assert.equal(locked.f.files[CURATION_STATE], prior);
  assert.match(managerRows(locked.f)[0].note, /reserve unavailable before launch/u);

  // memoro's branch is published, memoro-cli's holds a commit that is not.
  const trees = managerFixture();
  trees.world.ahead = { memoro: 1, 'memoro-cli': 1 };
  trees.world.published = ['memoro'];
  await createRunner({ deps: trees.f.deps }).pass({ repo: 'memoro' });
  const stamped = (repo) => trees.f.calls.git.find((git) => git[1] === 'worktree' && git[2] === 'add' && git.at(-2).endsWith(`/${repo}`)).at(-2);
  assert.equal(trees.f.dirs.has(stamped('memoro')), false, 'the published worktree is removed');
  assert.equal(trees.f.dirs.has(stamped('memoro-cli')), true, 'the unpublished one is kept');
  assert.equal(trees.f.log.filter((line) => line.includes(`worktree ${stamped('memoro-cli')} was kept`)).length, 1, 'said once');
  assert.equal(trees.f.calls.git.some((git) => git[1] === 'worktree' && git[2] === 'remove' && git.at(-1) === stamped('memoro-cli')), false);
  assert.deepEqual(trees.items(), []);

  // Nothing to change: both empty, both removed, and it is a success.
  const empty = managerFixture();
  await createRunner({ deps: empty.f.deps }).pass({ repo: 'memoro' });
  assert.match(managerRows(empty.f)[0].note, /,curated$/u);
  assert.deepEqual([...empty.f.dirs].filter((dir) => /^\/w\/runner\/work\/manager-curation\/[^/]+\/[^/]+$/u.test(dir)), []);
});

test('curation turn: a turn the host refused, or a server interruption ended, gives the cadence back as it was', async () => {
  for (const { why, answer, note } of [{ why: 'a host refusal', answer: hostRefusedSession(), note: 'host-refused' }, { why: 'a server interruption', answer: SERVER_500, note: 'interrupted' }]) {
    const { f, items } = managerFixture();
    const prior = curationSeed('2026-11-13T09:00:00Z', { memoro: 'previous' });
    f.files[CURATION_STATE] = prior;
    f.answer = answer;
    const runner = createRunner({ deps: f.deps });
    assert.equal(runner.nextWork().name, 'manager', `${why}: the turn is due`);
    await runner.pass({ repo: 'memoro' });
    assert.equal(managerSessions(f).length, 1, why);
    assert.deepEqual(JSON.parse(f.files[CURATION_STATE]), JSON.parse(prior), `${why}: the curation state is what it was before`);
    assert.equal(f.log.filter((line) => new RegExp(`manager:curation: curation cut short by claude:[^ ]+ \\(${note}[^)]*\\) — the cadence is given back$`, 'u').test(line)).length, 1, `${why}\n${f.log.join('\n')}`);
    assert.equal(f.log.some((line) => /curation failed/u.test(line)), false, why);
    assert.deepEqual(items(), [], why);
    assert.equal(runner.nextWork().name, 'manager', `${why}: still due`);
  }
});

test('curation turn: an unreadable state starts no turn and is said once; the turn holds one claim and runs one session', async () => {
  const { f } = managerFixture();
  f.files[CURATION_STATE] = '{ not json';
  const runner = createRunner({ deps: f.deps });
  assert.notEqual(runner.nextWork()?.name, 'manager');
  await runner.pass({ repo: 'memoro' }); await runner.pass({ repo: 'memoro' });
  assert.deepEqual(managerSessions(f), []);
  assert.equal(f.log.filter((line) => /runner\/manager-turn\/curation\.json is unreadable/u.test(line)).length, 1);
  assert.equal(f.files[CURATION_STATE], '{ not json');

  const due = managerFixture();
  const second = createRunner({ deps: due.f.deps });
  assert.equal(second.nextWork().name, 'manager');
  second.claims.add('manager');
  assert.notEqual(second.nextWork()?.name, 'manager', 'one claim: never side by side');
  second.claims.delete('manager');
  await second.pass({ repo: 'memoro' });
  await second.pass({ repo: 'memoro' });
  assert.deepEqual(managerSessions(due.f).map((call) => call.env.MC_HORIZON ?? null), [null], 'one curation session, then the cadence holds it');
});

/* ------------------------------------------------------------ the programme archive turn */

const ARCHIVE_STATE = '/w/runner/archive-turn/prog.json';
const ARCHIVED_TO = '/w/programs-archived/prog';
const archiveState = (f) => JSON.parse(f.files[ARCHIVE_STATE]);

/**
 * A programme `prog` with a record whose only goal `g1` is archived as done, and an archive that moves the record to
 * ARCHIVED_TO as `archiveProgramme` does. `archived` is each archive call with what the fence said. No session is wired:
 * the archive starts none (Martin, 2026-11-21).
 */
function archiveFixture({ record = plainText(), archiveRc = 0, dropped = false, readme = '# prog\n\nEnd: Done when it holds.\n', ...options } = {}) {
  const f = programmeFixture({ record, readme, ...options });
  f.files[`${GOALS}/.archive/g1/GOAL.json`] = goalJson({ stage: dropped ? 'dropped' : 'done', status: 'ready', repos: ['memoro'], title: 'g1', goal: [], prs: [] });
  f.files[`${GOALS}/.archive/g1/LOG.md`] = '';
  f.archived = [];
  f.rc = { archive: archiveRc };
  f.deps.archiveProgramme = async (programme, options) => {
    f.archived.push({ programme, fence: options.fence(), area: options.areaName });
    if (f.rc.archive !== 0) return f.rc.archive;
    f.files[`${ARCHIVED_TO}/PROGRAMME.json`] = f.files[RECORD_AT];
    delete f.files[RECORD_AT];
    options.onShelved(ARCHIVED_TO);
    return 0;
  };
  f.answer = () => assert.fail('the archive starts no session');
  return f;
}
const archiveRunnable = (runner) => runner.nextWork()?.name === 'archive:prog';

test('programme archive: a programme whose goals are all merged is archived by the runner with no session, and its record reads done', async () => {
  const f = archiveFixture();
  const items = wireDesk(f);
  const runner = createRunner({ deps: f.deps });
  assert.equal(runner.nextWork().name, 'archive:prog', 'the archive is the pick');
  const result = await runner.pass({ repo: 'memoro' });
  assert.deepEqual([result.ran, result.name], [1, 'archive:prog']);
  assert.deepEqual(f.calls.sessions, [], 'no model session');
  assert.deepEqual(f.archived.map((one) => [one.programme, one.fence]), [['prog', null]], 'archived once, the fence clear');
  assert.equal(JSON.parse(f.files[`${ARCHIVED_TO}/PROGRAMME.json`]).state, 'done', 'the record at the destination reads done');
  assert.equal(archiveState(f).destination, null);
  assert.deepEqual(items(), [], 'no desk item');
  assert.equal(runner.claims.has('archive:prog'), false);
  assert.equal(archiveRunnable(runner), false, 'and nothing is due once it has moved');
});

test('programme archive: a failed archive is tried again, and the record write retries alone at the kept destination, a write that throws opening one item and holding while it is open', async () => {
  const f = archiveFixture({ archiveRc: 1 });
  const items = wireDesk(f);
  let clock = Date.parse('2026-11-15T09:00:00Z');
  f.deps.now = () => new Date(clock += 60_000);
  const runner = createRunner({ deps: f.deps });
  await runner.pass({ repo: 'memoro' });
  assert.deepEqual(items(), [], 'the first failure opens nothing');
  assert.equal(archiveState(f).failures.length, 1);
  assert.equal(archiveRunnable(runner), true);
  // The archive moves the directory, then the record write fails: the destination stays in the state.
  f.rc.archive = 0;
  const write = f.deps.write;
  f.deps.write = (path, text) => { if (path === `${ARCHIVED_TO}/PROGRAMME.json`) { const error = new Error('ENOSPC: no space left on device'); error.code = 'ENOSPC'; throw error; } write(path, text); };
  await runner.pass({ repo: 'memoro' });
  assert.equal(archiveState(f).destination, ARCHIVED_TO, 'the destination is recorded before the record is written');
  assert.equal(JSON.parse(f.files[`${ARCHIVED_TO}/PROGRAMME.json`]).state, 'open');
  // The write that threw is the second failure: the item opens, and while it is open the write is not tried again.
  const closeByDecision = (item) => { f.files[`${itemDirectory(item, f.deps.env)}/item.json`] = JSON.stringify({ ...item, state: 'closed', outcome: { by: 'decision', at: '2026-11-15T23:00:00Z' } }); };
  const [first] = items();
  assert.deepEqual([first.kind, first.state, first.sort], ['archive', 'for-martin', 'mechanical']);
  assert.equal(runner.nextWork(), null, 'nothing is due while the item is open, though a destination is pending');
  // Closed by decision with the disk still full: the write alone is tried in state mode, throws, and the lane goes on.
  closeByDecision(first);
  assert.equal(runner.nextWork().name, 'archive:prog', 'the state alone is due although the programme directory is gone');
  const thrown = await runner.pass({ repo: 'memoro' });
  assert.equal(thrown.ran, 0, 'a write that throws in state mode is a counted failure, never a throw out of the pass');
  assert.match(archiveState(f).failures.at(-1).reason, /could not be set to done: ENOSPC/u);
  await runner.pass({ repo: 'memoro' });
  const opened = items().filter((item) => item.state !== 'closed');
  assert.equal(opened.length, 1, 'the second failure since the decision opens one item');
  assert.equal(runner.nextWork(), null, 'and nothing more while it is open');
  await runner.pass({ repo: 'memoro' });
  assert.equal(items().length, 2, 'no further item while it stands');
  closeByDecision(opened[0]);
  f.deps.write = write;
  const result = await runner.pass({ repo: 'memoro' });
  assert.deepEqual([result.ran, result.name], [1, 'archive:prog']);
  assert.equal(f.archived.length, 2, 'the archive is not run again: the write alone');
  assert.deepEqual(f.calls.sessions, []);
  assert.equal(JSON.parse(f.files[`${ARCHIVED_TO}/PROGRAMME.json`]).state, 'done');
  assert.equal(archiveState(f).destination, null);
  assert.equal(archiveRunnable(runner), false);
});

test('programme archive: a legacy programme\'s proposals move to memoro-cli/system before the archive when its record names no page-area', async () => {
  const f = archiveFixture();
  f.files[`${PROG}/proposals/idea.md`] = 'An idea\n';
  const runner = createRunner({ deps: f.deps });
  await runner.pass({ repo: 'memoro' });
  assert.equal(f.archived.length, 1);
  assert.equal(`${PROG}/proposals/idea.md` in f.files, false, 'moved out of the programme');
  assert.match(f.files['/w/areas/memoro-cli/system/proposals/idea.md'], /^From programme prog/u, 'into memoro-cli/system, naming the programme');
  assert.equal('/w/proposals/idea.md' in f.files, false, 'never into the old ownerless root');
});

test('programme archive: a legacy programme\'s proposals move to the page-area its record\'s area names', async () => {
  const f = archiveFixture({ record: recordWith({ area: 'memoro/keys', version: 2 }) });
  const git = f.deps.git;
  const declared = JSON.stringify({ schema_version: 1, areas: [{ id: 'keys', name: 'Keys', covers: 'Keys.', standards: [], paths: [], questions: [], page: 'docs/technical/areas/trust.md' }] });
  f.deps.git = (cwd, args) => (args.join(' ') === 'show origin/main:.mc/areas.json' ? (String(cwd).includes('memoro-cli') ? { ok: false, stdout: '', stderr: 'fatal: path does not exist in origin/main' } : { ok: true, stdout: declared, stderr: '' }) : git(cwd, args));
  f.files[`${PROG}/proposals/idea.md`] = 'An idea\n';
  const runner = createRunner({ deps: f.deps });
  await runner.pass({ repo: 'memoro' });
  assert.equal(f.archived.length, 1);
  assert.match(f.files['/w/areas/memoro/trust/proposals/idea.md'] ?? '', /^From programme prog/u, Object.keys(f.files).filter((path) => path.endsWith('idea.md')).join(', '));
});

test('programme archive: no turn for a programme without a record, with a live goal, with every goal dropped, or whose record reads done; nothing is archived', async () => {
  const table = [
    ['no record', (f) => { delete f.files[RECORD_AT]; }],
    ['an invalid record', (f) => { f.files[RECORD_AT] = '{ not json'; }],
    ['a record in state done', (f) => { f.files[RECORD_AT] = recordWith({ state: 'done' }); }],
    ['a live goal beside the archived one', (f) => { f.files[`${GOALS}/live/GOAL.json`] = goalJson({ stage: 'draft', status: 'Martin', repos: ['memoro'], title: 'x', goal: [], prs: [] }); }],
    ['every goal dropped', (f) => { f.files[`${GOALS}/.archive/g1/GOAL.json`] = goalJson({ stage: 'dropped', status: 'ready', repos: ['memoro'], title: 'g1', goal: [], prs: [] }); }],
    ['no archived goal', (f) => { delete f.files[`${GOALS}/.archive/g1/GOAL.json`]; }],
  ];
  for (const [kind, make] of table) {
    const f = archiveFixture();
    make(f);
    const runner = createRunner({ deps: f.deps });
    assert.equal(archiveRunnable(runner), false, `${kind}: no candidate`);
    await runner.pass({ repo: 'memoro' });
    assert.deepEqual([f.calls.sessions.length, f.archived.length], [0, 0], `${kind}: no session, no archive`);
    assert.equal(f.files[ARCHIVE_STATE], undefined, `${kind}: nothing counted`);
  }
  // A failed archive is no licence: a goal that appeared since stops the retry.
  const kept = archiveFixture({ archiveRc: 1 });
  const runner = createRunner({ deps: kept.deps });
  await runner.pass({ repo: 'memoro' });
  assert.equal(archiveState(kept).failures.length, 1);
  kept.files[`${GOALS}/late/GOAL.json`] = goalJson({ stage: 'draft', status: 'Martin', repos: ['memoro'], title: 'late', goal: [], prs: [] });
  assert.equal(archiveRunnable(runner), false);
  await runner.pass({ repo: 'memoro' });
  assert.equal(kept.archived.length, 1, 'the retry is not made while a goal is live');
});

test('programme archive: mixed versions — an older state file reads as nothing recorded, an unreadable one starts no turn and is said once, a programme already moved is no candidate', async () => {
  const older = archiveFixture();
  older.files[ARCHIVE_STATE] = JSON.stringify({ schema: 'mc-archive-turn', version: 0, programme: 'prog', failures: [{ x: 1 }] });
  const first = createRunner({ deps: older.deps });
  assert.equal(archiveRunnable(first), true, 'the older state is no failures: the programme is archived');
  assert.equal((await first.pass({ repo: 'memoro' })).ran, 1);
  assert.equal(older.archived.length, 1);
  const bad = archiveFixture();
  bad.files[ARCHIVE_STATE] = '{ not json';
  const second = createRunner({ deps: bad.deps });
  await second.pass({ repo: 'memoro' }); await second.pass({ repo: 'memoro' });
  assert.deepEqual([bad.calls.sessions.length, bad.archived.length], [0, 0]);
  assert.equal(bad.log.filter((line) => /runner\/archive-turn\/prog\.json is unreadable/u.test(line)).length, 1, 'said once while it lasts');
  // A programme an older runner or `mc plan --archive` moved is no longer in the programmes home: no candidate.
  const moved = archiveFixture();
  moved.files[`${ARCHIVED_TO}/PROGRAMME.json`] = moved.files[RECORD_AT];
  for (const path of Object.keys(moved.files)) if (path.startsWith(`${PROG}/`)) delete moved.files[path];
  assert.equal(archiveRunnable(createRunner({ deps: moved.deps })), false);
});


const SIGNAL_DATE = '2026-12-21';
const SIGNAL_KEY = 'memoro/fingerprint/example';
function signalsFixture(t, { crash = false, repair = false } = {}) {
  const l = learningFixture(t);
  const { f, root } = l;
  const env = f.deps.env;
  let clock = new Date(`${SIGNAL_DATE}T05:59:00Z`);
  f.deps.now = () => clock;
  const at = text => { clock = new Date(text); };
  const path = join(root, 'runner', 'log', 'intake', SIGNAL_DATE, `signals-memoro-${SIGNAL_DATE}.jsonl`);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify({ repo: 'memoro', kind: 'fingerprint', key: 'example', area: 'memoro/delivery', count: 25, critical: false }) + '\n');
  const proposal = join(root, 'areas', 'memoro', 'delivery', 'proposals', `${SIGNAL_DATE}-memoro-fault.md`);
  const calls = [], repairs = [];
  const state = () => readSignalsState(env);
  f.deps.deskSignals = {
    ...f.deps.deskLearning,
    readDependencySignals: async () => ({ signals: [], unread: [], sources: [] }),
    session: async call => {
      calls.push(call);
      assert.equal(state().weekly['2026-W52'].started_at, clock.toISOString(), 'start is durable before the model');
      if (repair || crash) {
        mkdirSync(dirname(proposal), { recursive: true });
        writeFileSync(proposal, `# A fault\nSignal keys: ${JSON.stringify([SIGNAL_KEY])}\n${repair ? `Repair: taken by the signals pass of ${SIGNAL_DATE}\n` : ''}`);
      }
      if (!crash) writeFileSync(join(call.cwd, `${SIGNAL_DATE}-weekly.md`), `- ${SIGNAL_KEY} — ${repair ? 'repair ' + proposal : 'covered by a live goal'}\n`);
      return { status: crash ? 1 : 0, stdout: JSON.stringify({ type: 'result', num_turns: 1, total_cost_usd: 0.5 }), stderr: '' };
    },
    repair: async (args, { stdout }) => { repairs.push(args); stdout.write('mc: repair programme fixed is released — the runner cuts its goals\n'); return 0; },
  };
  return { ...l, at, env, state, signalCalls: calls, repairs, proposal, path, runner: createRunner({ deps: f.deps }) };
}

test('signals chore starts after 06 UTC once per ISO week; an earlier critical pass is not its start', async t => {
  const s = signalsFixture(t);
  const initial = s.state();
  initial.critical[SIGNAL_DATE] = { kind: 'critical', date: SIGNAL_DATE, week: '2026-W52',
    started_at: `${SIGNAL_DATE}T05:00:00Z`, ended_at: `${SIGNAL_DATE}T05:01:00Z`, ok: true, proposals: [], signals_read: 1 };
  writeFileSync(signalsStatePath(s.env), JSON.stringify(initial));
  await s.runner.chores();
  assert.equal(s.signalCalls.length, 0);
  s.at(`${SIGNAL_DATE}T06:00:00Z`);
  await s.runner.chores();
  await s.runner.chores();
  const [call] = s.signalCalls;
  assert.equal(s.signalCalls.length, 1);
  assert.equal(call.cwd, join(s.root, 'martin', 'signals'));
  assert.deepEqual([call.env.MC_ROLE, call.env.MC_HEADLESS, call.env.MC_MARTIN_PASS, call.env.MC_MODEL, call.timeoutMs],
    ['martin', '1', 'signals', TEST_CATALOG.decision[0].model, 60 * 60_000]);
  assert.ok(call.args.some(x => x.includes(s.state().weekly['2026-W52'].input)));
  assert.ok(readFileSync(s.state().weekly['2026-W52'].input, 'utf8').includes(s.path));
  assert.ok(call.args.every(x => !x.includes(s.path)), 'the offered ground is in a file, not the process arguments');
  const pass = s.state().weekly['2026-W52'];
  assert.equal(pass.ok, true);
  assert.deepEqual(pass.keys, [SIGNAL_KEY]);
  assert.equal(pass.signals_read, 1);
  assert.equal(Object.keys(s.state().critical).length, 1);
  const runs = String(s.f.files[s.runner.paths.runs]).split('\n').map(line => line.split('\t')).filter(row => row[2] === 'signals');
  assert.deepEqual(runs.map(row => [row[1], row[3]]), [[`signals:weekly:${SIGNAL_DATE}`, '0']]);
});

test('signals crash spends the weekly start and records the proposal even without an account', async t => {
  const s = signalsFixture(t, { crash: true });
  s.at(`${SIGNAL_DATE}T06:01:00Z`);
  await s.runner.chores();
  await s.runner.chores();
  const pass = s.state().weekly['2026-W52'];
  assert.equal(s.signalCalls.length, 1);
  assert.equal(pass.ok, false);
  assert.match(pass.reason, /without an account/u);
  assert.deepEqual(pass.proposals.map(x => [x.path, x.keys]), [[s.proposal, [SIGNAL_KEY]]]);
  // The next weekly pass must include the missed week.
  s.at('2026-12-28T06:01:00Z');
  s.f.deps.deskSignals.session = async call => {
    assert.ok(readFileSync(s.state().weekly['2026-W53'].input, 'utf8').includes(s.path), 'the failed week is read again');
    writeFileSync(join(call.cwd, '2026-12-28-weekly.md'), `- ${SIGNAL_KEY} — already proposed\n`);
    return { status: 0 };
  };
  await s.runner.chores();
  assert.equal(s.state().weekly['2026-W53'].ok, true);
});

test('signals quota removes the weekly start, preserving filed keys for the next attempt', async t => {
  const s = signalsFixture(t);
  s.at(`${SIGNAL_DATE}T06:00:00Z`);
  const original = s.f.deps.deskSignals.session;
  s.f.deps.deskSignals.session = async call => {
    mkdirSync(dirname(s.proposal), { recursive: true });
    writeFileSync(s.proposal, `# Fault\nSignal keys: ${JSON.stringify([SIGNAL_KEY])}\n`);
    return { status: 1, stderr: 'rate limit exceeded', stdout: '' };
  };
  await s.runner.chores();
  assert.equal(s.state().weekly['2026-W52'], undefined);
  assert.deepEqual(s.state().interrupted[0].proposals.map(x => x.keys), [[SIGNAL_KEY]]);
  s.f.deps.deskSignals.session = async call => {
    assert.ok(readFileSync(s.state().weekly['2026-W52'].input, 'utf8').includes(`Already filed this ISO week, even by a pass without an account — file no proposal for these keys: ${JSON.stringify([SIGNAL_KEY])}`));
    return original(call);
  };
  s.at(`${SIGNAL_DATE}T15:00:00Z`);
  await s.runner.chores();
  assert.equal(s.state().weekly['2026-W52'].ok, true);
});

test('signals and runner repair costs hold the pass at the daily ceiling; ordinary goal repairs do not count', async t => {
  const s = signalsFixture(t);
  s.at(`${SIGNAL_DATE}T06:00:00Z`);
  s.f.files[deskSettingsPath(s.env)] = JSON.stringify({ ceiling_usd_per_day: 2 });
  s.f.files[s.runner.paths.runs] = `ts\tname\tkind\tcost\n${SIGNAL_DATE}T01:00:00Z\tsignals:critical:x\tsignals\t1\n${SIGNAL_DATE}T02:00:00Z\tsignals-repair:x\trepair\t1\n${SIGNAL_DATE}T03:00:00Z\tgoal:p/g\trepair\t5\n`;
  await s.runner.chores();
  assert.equal(s.signalCalls.length, 0);
  assert.equal(s.state().weekly['2026-W52'], undefined);
  s.f.files[deskSettingsPath(s.env)] = JSON.stringify({ ceiling_usd_per_day: 3 });
  await s.runner.chores();
  assert.equal(s.signalCalls.length, 1);
});

test('signals repair delivery calls the existing entrance once for a released proposal and never repeats it', async t => {
  const s = signalsFixture(t, { repair: true });
  s.at(`${SIGNAL_DATE}T06:00:00Z`);
  await s.runner.chores();
  await s.runner.chores();
  assert.deepEqual(s.repairs, [['--proposal', s.proposal]]);
  assert.deepEqual(s.state().weekly['2026-W52'].proposals[0].repair.outcome, 'released');
});

test('signals repair delivery resumes an interrupted draft on successive chores and ends failed at three attempts', async t => {
  const s = signalsFixture(t, { repair: true });
  s.at(`${SIGNAL_DATE}T06:00:00Z`);
  s.f.deps.deskSignals.repair = async (args, { stdout }) => {
    s.repairs.push(args);
    if (args[0] === '--proposal') stdout.write('mc: repair programme fixed is draft — source p\n');
    return 1;
  };
  for (let attempt = 1; attempt <= 4; attempt++) {
    await s.runner.chores();
    const mark = s.state().weekly['2026-W52'].proposals[0].repair;
    assert.equal(mark.attempts, Math.min(attempt, 3));
    assert.equal(mark.outcome, attempt >= 3 ? 'failed' : null);
  }
  assert.deepEqual(s.repairs, [['--proposal', s.proposal], ['--resume', 'fixed'], ['--resume', 'fixed']]);
});


test('a signals repair mark stays pending when the completed pass spent the ceiling, then is delivered when admitted', async t => {
  const s = signalsFixture(t, { repair: true });
  s.at(`${SIGNAL_DATE}T06:00:00Z`);
  s.f.files[deskSettingsPath(s.env)] = JSON.stringify({ ceiling_usd_per_day: 0.1 });
  await s.runner.chores();
  const mark = () => s.state().weekly['2026-W52'].proposals[0].repair;
  assert.equal(mark().attempts, 0);
  assert.deepEqual(s.repairs, []);
  s.f.files[deskSettingsPath(s.env)] = JSON.stringify({ ceiling_usd_per_day: null });
  await s.runner.chores();
  assert.deepEqual(s.repairs, [['--proposal', s.proposal]]);
  assert.equal(mark().outcome, 'released');
});

const NIGHTLY_KEYS = ['nightly-tasks-failed', 'operations-action-scheduler.nightly'];
const NIGHTLY_IDS = NIGHTLY_KEYS.map(key => `memoro/condition/${key}`);

function criticalFixture(t) {
  const s = signalsFixture(t);
  // The earlier Monday weekly starts have already been spent. A later Monday
  // is exercised separately, without mistaking a weekly catch-up for a critical run.
  const state = s.state();
  for (const [week, date] of [['2026-W50', '2026-12-07'], ['2026-W51', '2026-12-14']]) {
    state.weekly[week] = { kind: 'weekly', date, week, started_at: `${date}T06:00:00Z`,
      ended_at: `${date}T06:01:00Z`, ok: true, proposals: [] };
  }
  writeFileSync(signalsStatePath(s.env), JSON.stringify(state));
  const intake = join(s.root, 'runner', 'log', 'intake');
  const writeDay = (date, rows) => writeSignals({
    path: join(intake, date, `signals-memoro-${date}.jsonl`), rows,
  }, new Date(`${date}T05:00:00Z`));
  const step = async date => {
    s.at(`${date}T05:01:00Z`);
    await s.runner.chores();
  };
  const passes = [];
  s.f.deps.deskSignals.session = async call => {
    const state = s.state();
    const pass = [...Object.values(state.critical), ...Object.values(state.weekly)].find(x => !x.ended_at);
    assert.ok(pass, 'start recorded before the session');
    s.signalCalls.push(call);
    passes.push(pass);
    writeFileSync(pass.account, pass.keys.map(key => `- ${key} — considered against current work\n`).join(''));
    return { status: 0 };
  };
  return { ...s, intake, writeDay, step, passes };
}

// State blocks from the eye's December 14–17 digest archive. Use the actual Part 1
// signal reader/writer, not a fixture with critical=true supplied by the test.
async function decemberConditions(s) {
  let history = [];
  for (const [date, block] of [
    ['2026-12-14', 'fingerprint 10e3f94c 147\nfingerprint 564e2d33 684'],
    ['2026-12-15', 'failing nightly-tasks-failed\nfailing operations-action-scheduler.nightly'],
    ['2026-12-16', ''],
    ['2026-12-17', 'failing nightly-tasks-failed\nfailing operations-action-scheduler.nightly'],
  ]) {
    const text = `<!-- mc-helper:state v1\n${block}\n-->\n`;
    const state = parseState(text);
    const now = new Date(`${date}T05:00:00Z`);
    if (date !== '2026-12-14') {
      const signals = digestSignals({ repo: 'memoro', now, fingerprints: [], failing: state.failing, history, threshold: 20 });
      writeSignals(await collectSignals({ env: s.env, now, repo: 'memoro', root: s.intake, signals,
        deps: { areas: async () => ({ problem: 'stubbed area reading' }) } }), now);
    }
    history.unshift({ day: date, text, state });
  }
}

test('signals critical chore spends December 15 once, not the recovered conditions on December 17 or a quiet day', async t => {
  const s = criticalFixture(t);
  await decemberConditions(s);
  const background = 'memoro/fingerprint/background';
  s.writeDay('2026-12-14', [{ repo: 'memoro', kind: 'fingerprint', key: 'background', critical: false }]);
  const session = s.f.deps.deskSignals.session;
  const proposal = join(dirname(s.proposal), '2026-12-15-nightly.md');
  s.f.deps.deskSignals.session = async call => {
    const result = await session(call);
    if (s.passes.at(-1).kind === 'critical') {
      mkdirSync(dirname(proposal), { recursive: true });
      writeFileSync(proposal, `# Nightly failure\nSignal keys: ${JSON.stringify(NIGHTLY_IDS)}\nRepair: taken by the signals pass of 2026-12-15\n`);
    }
    return result;
  };
  await s.step('2026-12-15');
  await s.step('2026-12-15');
  await s.step('2026-12-16');
  await s.step('2026-12-17');
  assert.deepEqual(s.passes.map(pass => [pass.kind, pass.date, pass.keys]), [['critical', '2026-12-15', NIGHTLY_IDS]]);
  const pass = s.state().critical['2026-12-15'];
  assert.equal(pass.ok, true);
  assert.deepEqual(pass.accounted_keys, NIGHTLY_IDS);
  assert.equal(pass.account, join(s.root, 'martin', 'signals', '2026-12-15-critical.md'));
  const input = readFileSync(pass.input, 'utf8');
  assert.ok(input.indexOf('Read today\'s admitted critical signals FIRST') < input.indexOf('Signals files (read each in full'));
  assert.match(input, /All other signals.*ground only/u);
  assert.ok(input.includes(join(s.intake, '2026-12-14', 'signals-memoro-2026-12-14.jsonl')));
  assert.ok(!pass.keys.includes(background));
  assert.deepEqual(s.repairs, [['--proposal', proposal]]);
  assert.equal(pass.proposals[0].repair.outcome, 'released');
  assert.equal(signalsLine(pass),
    `Signals: critical pass 2026-12-15 — 2 critical signals, 1 repair released (${pass.account})`);
  s.at('2026-12-21T06:01:00Z');
  await s.runner.chores();
  const weekly = s.state().weekly['2026-W52'];
  assert.ok(weekly.ok);
  assert.ok(weekly.keys.includes(SIGNAL_KEY));
  assert.ok(weekly.keys.includes(NIGHTLY_IDS[0]));
  const weeklyInput = readFileSync(weekly.input, 'utf8');
  assert.ok(weeklyInput.includes(pass.account));
  assert.ok(weeklyInput.includes(`do not plan these keys again: ${JSON.stringify(NIGHTLY_IDS)}`));
});

test('signals critical quiet period uses the last admitted daily increase, and expires after seven days', async t => {
  const s = criticalFixture(t);
  const row = (key, increase, kind = 'fingerprint') => ({ repo: 'memoro', kind, key, increase, critical: true });
  const condition = row('d1-unreachable', 1, 'condition');
  for (const [date, rows] of [
    ['2026-12-08', [row('a', 20), condition]],
    ['2026-12-09', [row('a', 39), condition]],
    ['2026-12-10', [row('a', 40), condition]],
    ['2026-12-11', [row('a', 79), condition]],
    ['2026-12-12', [row('a', 80), condition]],
    ['2026-12-15', [row('a', 20), condition]],
    ['2026-12-19', [row('a', 20), condition]],
  ]) {
    s.writeDay(date, rows);
    await s.step(date);
  }
  const a = 'memoro/fingerprint/a', d1 = 'memoro/condition/d1-unreachable';
  assert.deepEqual(s.passes.map(pass => [pass.date, pass.keys]), [
    ['2026-12-08', [a, d1]], ['2026-12-10', [a]], ['2026-12-12', [a]], ['2026-12-15', [d1]], ['2026-12-19', [a]],
  ]);
});

test('signals critical ceiling refusal leaves the day unspent and the next weekly account records it', async t => {
  const s = criticalFixture(t);
  await decemberConditions(s);
  s.f.files[deskSettingsPath(s.env)] = JSON.stringify({ ceiling_usd_per_day: 0 });
  await s.step('2026-12-15');
  assert.deepEqual(s.passes, []);
  assert.deepEqual(s.state().critical, {});
  s.f.files[deskSettingsPath(s.env)] = JSON.stringify({ ceiling_usd_per_day: null });
  s.at('2026-12-21T06:01:00Z');
  await s.runner.chores();
  const pass = s.state().weekly['2026-W52'];
  assert.deepEqual(s.passes.map(x => [x.kind, x.date]), [['weekly', '2026-12-21']]);
  assert.ok(pass.ok);
  assert.ok(readFileSync(pass.account, 'utf8').includes(`- 2026-12-15: ${NIGHTLY_IDS.join(', ')} — desk ceiling holds turns`));
});

test('signals critical quota leaves the start retryable, but a crash spends it and the quiet period', async t => {
  const s = criticalFixture(t);
  await decemberConditions(s);
  let calls = 0;
  s.f.deps.deskSignals.session = async () => ++calls === 1
    ? { status: 1, stderr: 'rate limit exceeded' }
    : { status: 1, stderr: 'crash' };
  await s.step('2026-12-15');
  assert.deepEqual(s.state().critical, {});
  assert.deepEqual(s.state().interrupted[0].keys, NIGHTLY_IDS);
  s.at('2026-12-15T15:00:00Z');
  await s.runner.chores();
  assert.equal(s.state().critical['2026-12-15'].ok, false);
  await s.runner.chores();
  await s.step('2026-12-17');
  assert.equal(calls, 2);
  assert.deepEqual(Object.keys(s.state().critical), ['2026-12-15']);
});

test('signals a critical analytics row from the failure counts starts the same-day pass', async t => {
  const s = criticalFixture(t);
  // Part 4's own rule over its December 19 example: 30 answers against a prior mean of 8.
  const windowCounts = (day, n) => ({ day, state: { windowCounts: new Map([['analytics', new Map(n ? [['http_5xx:mail.list', n]] : [])]]) } });
  const history = [windowCounts('2026-12-12', 12), windowCounts('2026-12-13', 0), windowCounts('2026-12-18', 12)];
  const analytics = count => failureCountSignals({ repo: 'memoro', threshold: 20, now: new Date('2026-12-19T05:00:00Z'), history,
    sources: { analytics: { counts: [{ key: 'http_5xx:mail.list', count, operational: true, line: 'mail.list 503 UPSTREAM' }] } } });
  const rows = analytics(30);
  assert.deepEqual(rows.map(row => [row.kind, row.critical]), [['analytics', true]]);
  s.writeDay('2026-12-19', rows);
  await s.step('2026-12-19');
  const key = 'memoro/analytics/http_5xx:mail.list';
  const pass = s.state().critical['2026-12-19'];
  assert.ok(pass, 'a critical pass started on the analytics mark');
  assert.deepEqual(pass.keys, [key]);
  assert.equal(pass.ok, true);
  // Within seven days the same count is quiet; it is a count, so a doubled increase starts again.
  s.writeDay('2026-12-20', analytics(30));
  await s.step('2026-12-20');
  assert.equal(s.state().critical['2026-12-20'], undefined);
  s.writeDay('2026-12-21', analytics(60));
  await s.step('2026-12-21');
  assert.deepEqual(s.state().critical['2026-12-21']?.keys, [key]);
});

test('signals critical crash after a successful weekly start widens the next weekly reading only', async t => {
  const s = criticalFixture(t);
  const initial = s.state();
  // A manual Monday weekly pass completed before the daily collect.
  initial.weekly['2026-W51'].started_at = '2026-12-14T04:00:00Z';
  initial.weekly['2026-W51'].ended_at = '2026-12-14T04:01:00Z';
  writeFileSync(signalsStatePath(s.env), JSON.stringify(initial));
  const missed = 'memoro/condition/d1-unreachable';
  const missedFile = join(s.intake, '2026-12-14', 'signals-memoro-2026-12-14.jsonl');
  s.writeDay('2026-12-14', [{ repo: 'memoro', kind: 'condition', key: 'd1-unreachable', critical: true }]);
  const session = s.f.deps.deskSignals.session;
  s.f.deps.deskSignals.session = async () => ({ status: 1, stderr: 'crash' });
  await s.step('2026-12-14');
  const crashed = s.state().critical['2026-12-14'];
  assert.equal(crashed.ok, false);
  assert.match(crashed.reason, /without an account/u);
  assert.deepEqual(crashed.keys, [missed]);

  // A later successful critical pass must not erase the outstanding failure.
  await decemberConditions(s);
  s.f.deps.deskSignals.session = session;
  await s.step('2026-12-15');
  assert.equal(s.state().critical['2026-12-15'].ok, true);
  s.at('2026-12-21T06:01:00Z');
  await s.runner.chores();
  const weekly = s.state().weekly['2026-W52'];
  const input = readFileSync(weekly.input, 'utf8');
  assert.match(input, /Read the material from 2026-12-08 through 2026-12-21 UTC/u);
  assert.ok(input.includes(missedFile), 'the missed Monday file is offered again');
  assert.deepEqual(weekly.keys, [missed, ...NIGHTLY_IDS, SIGNAL_KEY].sort());
  assert.ok(input.includes(`do not plan these keys again: ${JSON.stringify(NIGHTLY_IDS)}`), 'the accounted keys, not the missed key, are excluded');
  assert.equal(weekly.ok, true);

  // A quota ending does not spend the critical start or widen the reading.
  const quota = 'memoro/condition/health-worker';
  s.writeDay('2026-12-22', [{ repo: 'memoro', kind: 'condition', key: 'health-worker', critical: true }]);
  s.f.deps.deskSignals.session = async () => ({ status: 1, stderr: 'rate limit exceeded' });
  await s.step('2026-12-22');
  assert.equal(s.state().critical['2026-12-22'], undefined);
  assert.deepEqual(s.state().interrupted[0].keys, [quota]);
  s.f.deps.deskSignals.session = session;
  s.at('2026-12-28T06:01:00Z');
  await s.runner.chores();
  const following = s.state().weekly['2026-W53'];
  const followingInput = readFileSync(following.input, 'utf8');
  assert.match(followingInput, /Read the material from 2026-12-22 through 2026-12-28 UTC/u);
  assert.deepEqual(following.keys, [quota]);
  assert.equal(following.ok, true);
});

// Real processes, each in a work root of its own, with a stand-in that removes nothing: the claim,
// the priority, the row and the release are the cleanup's own (`cleanup-run.js`).
test('the cleanup is a process of its own: at nice 10, its result written after its starter stopped or was killed, its claim free once it is killed', async (t) => {
  const roots = [];
  const pids = [];
  t.after(() => {
    for (const pid of pids) try { process.kill(pid, 'SIGKILL'); } catch { /* ended */ }
    for (const root of roots) rmSync(root, { recursive: true, force: true });
  });
  const module = (name) => JSON.stringify(new URL(`../../src/mc/${name}`, import.meta.url).href);
  const until = async (holds, what) => {
    for (let n = 0; !holds(); n += 1) {
      assert.ok(n < 2000, what);
      await new Promise((resolve) => { setTimeout(resolve, 10); });
    }
  };
  /** A starter of its own starts the stand-in's cleanup, and is then `stopped` or `killed`. */
  async function start(end, kind = 'daily') {
    const root = mkdtempSync(join(tmpdir(), 'mc-cleanup-process-'));
    roots.push(root);
    const standIn = join(root, 'stand-in.mjs');
    // The gate's lane already runs at nice 10, which a child inherits: the stand-in also notes what
    // priority the process asks for itself.
    writeFileSync(standIn, `
import { appendFileSync, existsSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import { main, realDoors } from ${module('cleanup-run.js')};
const set = os.setPriority;
os.setPriority = (id, value) => { appendFileSync(${JSON.stringify(join(root, 'priority'))}, id + ' ' + value + '\\n'); return set(id, value); };
syncBuiltinESMExports();
const tidy = async () => {
  while (!existsSync(${JSON.stringify(join(root, 'finish'))})) await new Promise((resolve) => setTimeout(resolve, 10));
  return { list: { targets: [], kept: [] }, outcome: { removed: 3, freed: 7, kept: 0 } };
};
// Every door that removes is replaced.
process.exitCode = await main({ doors: (given) => ({ ...realDoors(given), tidy, docker: async () => null, disk: { relieve: tidy, died: () => '' } }) });
`);
    const starterPath = join(root, 'starter.mjs');
    writeFileSync(starterPath, `
import { launchCleanup } from ${module('cleanup.js')};
import { mcCleanup } from ${module('disk-admission.js')};
const root = process.env.MC_WORK_ROOT;
const { holder } = mcCleanup({ launch: (spec) => launchCleanup(spec, { root, script: () => ${JSON.stringify(standIn)} }) }).start({ kind: process.argv[3] });
process.stdout.write(holder.pid + '\\n');
if (process.argv[2] === 'killed') setInterval(() => {}, 1000);
`);
    const starter = spawn(process.execPath, [starterPath, end, kind], { env: { ...process.env, MC_WORK_ROOT: root }, stdio: ['ignore', 'pipe', 'inherit'] });
    pids.push(starter.pid);
    const exited = once(starter, 'exit');
    const pid = Number(String((await once(starter.stdout, 'data'))[0]).trim());
    pids.push(pid);
    if (end === 'killed') starter.kill('SIGKILL');
    await exited;
    const claim = join(root, 'runner', 'cleanup.json');
    const rows = () => {
      const path = join(root, 'runner', 'log', 'runs.tsv');
      return runRows({ '/w/runner/log/runs.tsv': existsSync(path) ? readFileSync(path, 'utf8') : '' }).filter((row) => row.kind === 'tidy').map((row) => [row.exit, row.note]);
    };
    const asked = () => readFileSync(join(root, 'priority'), 'utf8').split('\n').includes(`${pid} 10`);
    return { root, pid, claim, rows, asked, finish: () => writeFileSync(join(root, 'finish'), '') };
  }

  await Promise.all(['stopped', 'killed'].map(async (end) => {
    const cleanup = await start(end);
    await until(() => getPriority(cleanup.pid) === Math.max(10, getPriority(process.pid)), 'the cleanup runs at nice 10');
    assert.equal(liveCleanup(cleanup.root)?.pid, cleanup.pid, `its claim holds with its starter ${end}`);
    cleanup.finish();
    await until(() => !existsSync(cleanup.claim), 'it releases its claim');
    assert.deepEqual(cleanup.rows(), [['0', 'freed=7,items=3,kept=0']], `its starter ${end}: its own row`);
    assert.ok(cleanup.asked(), 'it puts itself at nice 10');
  }).concat(['daily', 'for space'].map(async (kind) => {
    const cleanup = await start('stopped', kind);
    assert.equal(liveCleanup(cleanup.root)?.pid, cleanup.pid);
    process.kill(cleanup.pid, 'SIGKILL');
    await until(() => liveCleanup(cleanup.root) === null, 'the claim is free once it is killed');
    // As the runner and `mc` release it: with the real locks, and the disk policy's pause.
    assert.equal(mcCleanup({ env: { ...process.env, MC_WORK_ROOT: cleanup.root } }).current(), null);
    assert.equal(existsSync(cleanup.claim), false, `${kind}: released`);
    const state = join(cleanup.root, 'runner', 'disk-pressure.json');
    assert.deepEqual([cleanup.rows().map(([exit]) => exit), existsSync(state) && Boolean(JSON.parse(readFileSync(state, 'utf8')).cooldown_until)],
      kind === 'daily' ? [['1'], false] : [[], true], `${kind}: the failed row it owed, or the pause before the next try`);
  })));
});

// The cut only adds an i18n goal for a declared repository, after its parts; it does not read or translate texts itself.
const I18N_GOAL = 'prog-i18n';
const I18N_DIR = `${GOALS}/${I18N_GOAL}`;
const I18N_RECEIPT = `${I18N_DIR}/.i18n-completion.json`;
const PRIVACY_KEYS = [
  'site.privacy.sections.thirdPartyData.text', 'site.privacy.sections.legalBases.text',
  'site.privacy.lastUpdated', 'site.privacy.reconsentNotes.privacy-2026-12-28',
].sort();

/** Substitute only git, GitHub, the register and the status process at their
 * boundaries. The cut, issued brief, log handoff, retry and state move are real. */
function translationFixture({ declared = true, languages = ['de-DE', 'sv-SE'] } = {}) {
  const declaration = JSON.stringify({ schema_version: 1, status: ['node', 'scripts/status.mjs'], guide: 'docs/technical/i18n.md' });
  const f = programmeFixture({ record: READY, capacity: capacityWith({ claude: 0.1 }) });
  const state = { declared, main: 'main-a', head: 'main-a', dirty: false, open: false, ahead: false,
    unread: null, languages, changed: [], missing: {}, absent: [], statusCalls: [], ff: [] };
  const git = f.deps.git;
  const ok = stdout => ({ ok: true, stdout });
  const fail = stderr => ({ ok: false, stdout: '', stderr });
  f.deps.git = (cwd, args) => {
    if (args[0] === 'show' && args[1].endsWith(':.mc/i18n.json')) return state.declared && !cwd.endsWith('memoro-cli') ? ok(declaration) : fail("fatal: path '.mc/i18n.json' does not exist in 'origin/main'");
    if (args[0] === 'diff-tree') return ok('public/js/order-call.js\0');
    if (cwd === `${I18N_DIR}/memoro`) {
      if (args[0] === 'status') return ok(state.dirty ? ' M public/lang/de-DE.json' : '');
      if (args[0] === 'rev-parse' && args[1] === '--abbrev-ref') return ok(`goal/${I18N_GOAL}`);
      if (args.join(' ') === 'rev-parse HEAD') return ok(state.head);
      if (args.join(' ') === 'rev-parse origin/main') return ok(state.main);
      if (args[0] === 'fetch') return state.unread === 'fetch' ? fail('fetch unavailable') : ok('');
      if (args[0] === 'rev-list' && args.length === 2) return ok(state.ahead ? 'local-commit' : '');
      if (args[0] === 'merge' && args[1] === '--ff-only') { state.ff.push(args[2]); state.head = args[2]; return ok(''); }
      if (args[0] === 'diff' && args.includes('-z')) return ok(state.changed.join('\0'));
    }
    return git(cwd, args);
  };
  const gh = f.deps.gh;
  f.deps.gh = (cwd, args) => {
    if (args[0] === 'pr' && args[1] === 'list' && args.includes('--head') && args.includes(`goal/${I18N_GOAL}`)) {
      if (state.unread === 'GitHub') return fail('GitHub unavailable');
      return ok(JSON.stringify(state.open ? [{ number: 31, headRefOid: state.head }] : []));
    }
    if (args[0] === 'pr' && args[1] === 'view' && args[2] === '17') return ok(JSON.stringify({ state: 'MERGED', mergeCommit: { oid: 'landed-part' } }));
    if (args[0] === 'pr' && args[1] === 'view' && args[2] === '31') return ok(JSON.stringify({ state: 'OPEN' }));
    return gh(cwd, args);
  };
  f.deps.i18nRegister = () => state.unread === 'register' ? { error: 'register unavailable' } : { register: {
    parts: [], entries: [...state.languages.map(id => ({ id, kind: 'language', name: id, state: 'working' })),
      { id: 'en-US', kind: 'language', name: 'English', state: 'working' },
      { id: 'ar-AE', kind: 'language', name: 'Arabic', state: 'planned' }],
  } };
  f.deps.i18nStatus = async ({ sha, status }) => {
    state.statusCalls.push({ sha, status });
    if (state.unread === 'status') return { error: 'status unavailable' };
    const counted = Object.fromEntries(state.languages.filter(id => !state.absent.includes(id)).map(id => [id, state.missing[id] ?? { missing: 0, selectable: true }]));
    return { pending: 31752, languages: { ...counted, 'ar-AE': { missing: 31752, selectable: false } } };
  };
  const runner = createRunner({ deps: f.deps });
  const landParts = () => {
    for (const name of ['one', 'two', 'prog-documentation']) f.files[`${GOALS}/${name}/GOAL.json`] = withGoal(f.files[`${GOALS}/${name}/GOAL.json`], { stage: 'done' });
    f.files[`${GOALS}/one/GOAL.json`] = withGoal(f.files[`${GOALS}/one/GOAL.json`], { prs: ['memoro#17'] });
  };
  const receipt = () => JSON.parse(f.files[I18N_RECEIPT] ?? '{}');
  const submit = ({ english = true, check = state.languages, after = () => {}, edit = () => {} } = {}) => call => {
    const issued = receipt().issued;
    const report = { ticket: issued?.ticket, checks: { memoro: Object.fromEntries(check.map(id => [id, {
      result: state.absent.includes(id) ? 'unavailable' : 'checked',
      evidence: state.absent.includes(id) ? 'Not named in status' : `i18n:validate and text checks passed for ${id} at ${state.head}`,
      inputs: [], excludedLegalDocumentKeys: state.missing[id]?.excludedLegalDocumentKeys ?? [],
    }])) } };
    if (english) report.english = { evidence: 'Read the whole English and landed calls; no corrections.', inputs: { memoro: ['public/js/order-call.js'] } };
    edit(report);
    f.files[`${I18N_DIR}/LOG.md`] += `\n## 2026-08-29T10:00Z · claude opus · build · ready · by build\n\nDone: i18n completion submitted\nComment: ${JSON.stringify(report)}\n`;
    after();
    return okSession()(call);
  };
  const pass = (use = runner) => use.pass({ repo: 'memoro' });
  const end = () => goalEntries(f, I18N_GOAL).at(-1);
  return { f, state, runner, pass, landParts, receipt, submit, end };
}

test('the cut adds the i18n goal beside documentation only when origin/main declares it', async () => {
  const { f, runner, state, landParts, pass } = translationFixture({ declared: false });
  runner.nextWork();
  assert.deepEqual(goalsNow(f).map(([name]) => name), ['one', 'prog-documentation', 'two']);
  assert.equal(f.calls.sessions.length, 0);
  state.declared = true;
  runner.nextWork(); runner.nextWork();
  assert.deepEqual(goalsNow(f), [['one', 'build · ready', 1, 1], ['prog-documentation', 'build · ready', 3, undefined], ['prog-i18n', 'build · ready', 3, undefined], ['two', 'build · ready', 2, 2]]);
  assert.equal(f.calls.sessions.length, 0);
  landParts();
  assert.equal((await pass()).name, 'goal:prog/prog-i18n');
  assert.match(f.calls.sessions[0].prompt, /The goal is the translation of an order, i18n/u);
  assert.match(f.calls.sessions[0].prompt, /`site\.terms`, `site\.privacy`, `site\.subprocessors`, `onboarding\.steps\.consent`\) are never translated here/u);
  assert.match(f.calls.sessions[0].prompt, /short legal text \(under `legal`\) is translated/u);
  assert.match(f.calls.sessions[0].prompt, /zero or entirely accounted for by distinct `excludedLegalDocumentKeys`/u);
  assert.match(f.calls.sessions[0].prompt, /mc goal log --done "i18n completion submitted"/u);
});

test('one verified i18n build completes both legacy zero and legal-only pending with its text evidence', async () => {
  for (const keys of [[], PRIVACY_KEYS]) {
    const t = translationFixture({ languages: ['de-DE', 'sv-SE', 'da-DK'] });
    t.runner.nextWork(); t.landParts();
    t.state.absent = ['da-DK'];
    if (keys.length) t.state.missing['de-DE'] = { missing: keys.length, selectable: true, excludedLegalDocumentKeys: keys };
    t.f.answer = t.submit();
    assert.equal((await t.pass()).ran, 1);
    assert.equal(where(t.f, I18N_GOAL), 'done · ready');
    assert.equal(t.end().done, 'Verified i18n completion without changes');
    const proof = JSON.parse(t.end().comment);
    assert.deepEqual(proof.revisions, { memoro: 'main-a' });
    assert.deepEqual(proof.targets, ['de-DE', 'sv-SE', 'da-DK']);
    assert.deepEqual(proof.results.memoro['de-DE'], { result: 'checked', excludedLegalDocumentKeys: keys, missing: keys.length, evidence: 'i18n:validate and text checks passed for de-DE at main-a', checkedAt: 'main-a' });
    assert.equal(proof.results.memoro['da-DK'].result, 'unavailable');
    assert.equal(proof.english.evidence, 'Read the whole English and landed calls; no corrections.');
    assert.equal(proof.english.landed[0].prs[0].sha, 'landed-part');
    assert.deepEqual(t.state.statusCalls.map(call => call.sha), ['main-a']);
    assert.equal((await t.pass()).ran, 0);
    assert.equal(t.f.calls.sessions.length, 1);
    assert.deepEqual(t.f.calls.rounds, []);
  }
});

test('i18n completion will not bypass eligible pending texts, local changes or an open PR', async () => {
  for (const fault of ['eligible', 'legacy positive', 'duplicate', 'dirty', 'ahead', 'open', 'registered open', 'missing English']) {
    const t = translationFixture();
    t.runner.nextWork(); t.landParts();
    if (fault === 'eligible') t.state.missing['de-DE'] = { missing: 5, selectable: true, excludedLegalDocumentKeys: PRIVACY_KEYS };
    if (fault === 'legacy positive') t.state.missing['de-DE'] = { missing: 4, selectable: true };
    if (fault === 'duplicate') t.state.missing['de-DE'] = { missing: 2, selectable: true, excludedLegalDocumentKeys: [PRIVACY_KEYS[0], PRIVACY_KEYS[0]] };
    t.f.answer = t.submit({ english: fault !== 'missing English', edit: report => {
      if (fault === 'duplicate') report.checks.memoro['de-DE'].excludedLegalDocumentKeys = [PRIVACY_KEYS[0]];
    }, after: () => {
      if (['dirty', 'ahead', 'open'].includes(fault)) t.state[fault] = true;
      if (fault === 'ahead') t.state.head = 'local-commit';
      if (fault === 'registered open') t.f.files[`${I18N_DIR}/GOAL.json`] = withGoal(t.f.files[`${I18N_DIR}/GOAL.json`], { prs: ['memoro#31'] });
    } });
    assert.equal((await t.pass()).ran, 1, fault);
    assert.equal(where(t.f, I18N_GOAL), 'build · ready', fault);
    assert.match(t.f.files[`${I18N_DIR}/LOG.md`], /i18n completion reopens:/u, fault);
    assert.match(t.end().comment, /^(?:no progress this session|build session)/u, fault);
  }
  // An actual translation follows the ordinary review path even if it also
  // has an issued no-change brief.
  const t = translationFixture();
  t.runner.nextWork(); t.landParts();
  t.f.answer = t.submit({ after: () => {
    t.state.open = true; t.state.head = 'translated'; t.state.ahead = true;
    t.f.files[`${I18N_DIR}/GOAL.json`] = withGoal(t.f.files[`${I18N_DIR}/GOAL.json`], { stage: 'review', prs: ['memoro#31'] });
  } });
  assert.equal((await t.pass()).ran, 1);
  assert.equal(where(t.f, I18N_GOAL), 'review · ready');
  assert.equal(t.state.statusCalls.length, 0);
  assert.equal(t.f.calls.sessions.length, 1);
});

test('main advancing reopens only the affected i18n check and retains the other checks', async () => {
  const t = translationFixture();
  t.runner.nextWork(); t.landParts();
  t.f.answer = t.submit({ after: () => { t.state.main = 'main-b'; t.state.changed = ['public/lang/de-DE.json', 'config/i18n-translated-from.json']; } });
  assert.equal((await t.pass()).ran, 1);
  assert.equal(where(t.f, I18N_GOAL), 'build · ready');
  assert.deepEqual(t.state.ff, ['main-b']);
  assert.deepEqual(t.state.statusCalls.map(call => call.sha), ['main-b']);
  assert.equal(t.receipt().evidence.english.revisions.memoro, 'main-a');
  assert.equal(t.receipt().evidence.checks.memoro['sv-SE'].revision, 'main-a');
  assert.equal(t.receipt().evidence.checks.memoro['de-DE'], undefined);
  t.f.answer = t.submit({ english: false, check: ['de-DE'] });
  assert.equal((await t.pass()).ran, 1);
  assert.match(t.f.calls.sessions[1].prompt, /do not repeat: English read, memoro\/sv-SE/u);
  assert.equal(where(t.f, I18N_GOAL), 'done · ready');
  const proof = JSON.parse(t.end().comment);
  assert.equal(proof.revisions.memoro, 'main-b');
  assert.equal(proof.results.memoro['sv-SE'].checkedAt, 'main-a');
  assert.equal(proof.results.memoro['de-DE'].checkedAt, 'main-b');
});

test('an unrelated main change reuses the whole read, but a changed order call site reopens the English', async () => {
  for (const path of ['unrelated.md', 'public/js/order-call.js']) {
    const t = translationFixture();
    t.runner.nextWork(); t.landParts();
    t.f.answer = t.submit({ after: () => { t.state.main = 'main-b'; t.state.changed = [path]; } });
    assert.equal((await t.pass()).ran, 1);
    assert.deepEqual(t.state.ff, ['main-b']);
    assert.deepEqual(t.state.statusCalls.map(call => call.sha), ['main-b']);
    if (path === 'unrelated.md') assert.equal(where(t.f, I18N_GOAL), 'done · ready');
    else {
      assert.equal(where(t.f, I18N_GOAL), 'build · ready');
      assert.equal(t.receipt().evidence.english, undefined);
      assert.deepEqual(Object.keys(t.receipt().evidence.checks.memoro), ['de-DE', 'sv-SE']);
      t.f.answer = t.submit({ check: [] });
      assert.equal((await t.pass()).ran, 1);
      assert.equal(where(t.f, I18N_GOAL), 'done · ready');
    }
  }
});

test('i18n evidence is scoped to the issued order, targets, chapter texts and check inputs', async () => {
  for (const change of ['order', 'target', 'chapter', 'check']) {
    const t = translationFixture();
    t.runner.nextWork(); t.landParts();
    t.f.answer = t.submit({ after: () => {
      if (change === 'order') t.f.files[README_AT] = README_MD.replace('the first thing', 'the first changed thing');
      if (change === 'target') t.state.languages = [...t.state.languages, 'da-DK'];
      if (change === 'chapter' || change === 'check') {
        t.state.main = 'main-b';
        t.state.changed = [change === 'chapter' ? 'docs/language/chapters/fr/a1/texts/de-DE.json' : 'scripts/i18n-validate.mjs'];
      }
    } });
    assert.equal((await t.pass()).ran, 1, change);
    assert.equal(where(t.f, I18N_GOAL), 'build · ready', change);
    const kept = t.receipt().evidence;
    assert.equal(Boolean(kept.english), change !== 'order', change);
    assert.deepEqual(Object.keys(kept.checks.memoro), change === 'chapter' ? ['sv-SE'] : change === 'check' ? [] : ['de-DE', 'sv-SE'], change);
    t.f.answer = t.submit({ english: change === 'order', check: change === 'target' ? ['da-DK'] : change === 'chapter' ? ['de-DE'] : change === 'check' ? ['de-DE', 'sv-SE'] : [] });
    assert.equal((await t.pass()).ran, 1, change);
    assert.equal(where(t.f, I18N_GOAL), 'done · ready', change);
  }
  // An authored goal, even with a receipt and submission in its directory,
  // cannot use the special runner-cut i18n stage transition.
  const t = translationFixture();
  t.runner.nextWork(); t.landParts();
  t.f.answer = t.submit({ after: () => { t.state.unread = 'status'; } });
  await t.pass();
  t.f.files[`${I18N_DIR}/LOG.md`] = t.f.files[`${I18N_DIR}/LOG.md`].replace('cut as the translation of README.md', 'created by the desk');
  t.state.unread = null;
  t.f.answer = logsItself(t.f, I18N_GOAL);
  assert.equal((await t.pass()).ran, 1);
  assert.equal(where(t.f, I18N_GOAL), 'build · ready');
});

test('unread i18n verification dependencies wait and retry the retained submission after a runner restart', async () => {
  for (const source of ['register', 'GitHub', 'fetch', 'status']) {
    const t = translationFixture();
    t.runner.nextWork(); t.landParts();
    t.f.answer = t.submit({ after: () => { t.state.unread = source; } });
    assert.equal((await t.pass()).ran, 1, source);
    assert.equal(where(t.f, I18N_GOAL), 'build · ready', source);
    assert.match(t.end().comment, new RegExp(`i18n completion waits:.*${source}`, 'u'), source);
    const retained = t.f.files[I18N_RECEIPT];
    const retry = createRunner({ deps: t.f.deps });
    assert.equal((await t.pass(retry)).ran, 0, source);
    assert.equal(t.f.files[I18N_RECEIPT], retained, source);
    assert.equal(t.f.calls.sessions.length, 1, source);
    assert.equal(goalEntries(t.f, I18N_GOAL).filter(entry => entry.comment?.startsWith('i18n completion waits:')).length, 1, source);
    t.state.unread = null;
    assert.equal((await t.pass(retry)).ran, 0, source);
    assert.equal(where(t.f, I18N_GOAL), 'done · ready', source);
    assert.equal(t.f.calls.sessions.length, 1, source);
    assert.equal(JSON.parse(t.end().comment).results.memoro['de-DE'].checkedAt, 'main-a', source);
  }
});


// The actual runner/weekly pass and existing repair entrance; the registry
// reader's recorded answers and the desk model are the external boundaries.
test('weekly dependency signals survive both failed passes and unread sources, then deliver exactly one repair', async t => {
  const s = signalsFixture(t);
  const row = { repo: 'memoro', kind: 'dependency', key: 'inner@2.0.0/GHSA-recorded/repair', package: 'inner', version: '2.0.0', advisory: 'GHSA-recorded', status: 'repair', fixes: ['2.1.0'] };
  const key = `${row.repo}/${row.kind}/${row.key}`;
  const dates = ['2026-12-21', '2026-12-28', '2027-01-04', '2027-01-11'];
  const weeks = ['2026-W52', '2026-W53', '2027-W01', '2027-W02'];
  let reads = 0;
  const copied = 'public/js/vendor/example.js';
  const bytes = 'recorded bundle bytes';
  const files = {
    'package-lock.json': JSON.stringify({ packages: { '': {} } }),
    'config/copied-libraries.json': JSON.stringify({ libraries: [{ name: 'outer', version: '1.0.0', files: { [copied]: createHash('sha256').update(bytes).digest('hex') }, embedded: [{ name: 'inner', version: '2.0.0' }] }] }),
    [copied]: bytes,
  };
  s.f.deps.deskSignals.readDependencySignals = async () => {
    reads++;
    return readDependencySignals({
      repos: [{ name: 'memoro', path: '/recorded' }],
      git: async args => {
        if (args[0] === 'fetch') return { status: 0 };
        if (args[0] === 'rev-parse') return { status: 0, stdout: 'recorded-sha\n' };
        if (args[0] === 'ls-tree') return { status: 0, stdout: `${copied}\n` };
        const text = files[args[1]?.replace('recorded-sha:', '')];
        return { status: text === undefined ? 1 : 0, stdout: text };
      },
      request: async (path, body) => {
        if (reads === 2) throw new Error('timeout');
        if (path === 'querybatch') return { results: body.queries.map(q => q.package.name === 'inner' && q.version === '2.0.0' ? { vulns: [{ id: row.advisory }] } : {}) };
        assert.equal(path, `vulns/${row.advisory}`);
        return { id: row.advisory, database_specific: { severity: 'HIGH' }, affected: [{ package: { ecosystem: 'npm', name: row.package }, ranges: [{ type: 'SEMVER', events: [{ introduced: '0' }, { fixed: '2.1.0' }] }] }] };
      },
    });
  };
  s.f.deps.deskSignals.session = async call => {
    const pass = s.state().weekly[weeks[reads - 1]];
    assert.ok(pass, 'the weekly state is durable before the model');
    const offered = readFileSync(pass.input, 'utf8');
    if (reads <= 3) {
      assert.ok(pass.keys.includes(key));
      assert.ok(offered.includes('2.1.0'));
      assert.ok(offered.includes(`outer@1.0.0 inside ${copied}`));
    } else assert.ok(!pass.keys.includes(key));
    if (reads === 1) return { status: 1 };
    if (reads === 2) {
      assert.match(offered, /OSV batch .* unread — timeout/u);
      // A nominally complete account that did not hand off a repair is not
      // enough to consume the dependency. The unread reason is retained.
      writeFileSync(pass.account, pass.keys.map(k => `- ${k} — read`).join('\n') + '\n');
      return { status: 0 };
    }
    if (reads === 3) {
      mkdirSync(dirname(s.proposal), { recursive: true });
      writeFileSync(s.proposal, `# Dependency fault\nSignal keys: ${JSON.stringify([key])}\nRepair: taken by the signals pass of ${pass.date}\n`);
      return { status: 1 }; // A crash after filing must not file again next week.
    }
    writeFileSync(pass.account, pass.keys.map(k => `- ${k} — covered by the existing repair`).join('\n') || 'No signals.');
    return { status: 0 };
  };
  for (const date of dates) {
    s.at(`${date}T06:01:00Z`);
    await s.runner.chores();
    await s.runner.chores();
  }
  const state = s.state();
  assert.equal(reads, 4);
  assert.equal(state.weekly[weeks[0]].ok, false);
  assert.equal(state.weekly[weeks[1]].ok, false);
  assert.ok(state.weekly[weeks[1]].keys.includes(key), 'failed source did not erase pending dependency');
  assert.ok(!state.weekly[weeks[3]].keys.includes(key), 'measured repair is never signalled again');
  assert.match(readFileSync(state.weekly[weeks[1]].account, 'utf8'), /Unread dependency sources\n- OSV batch .* unread — timeout/u);
  assert.deepEqual(state.weekly[weeks[2]].proposals.map(p => [p.keys, p.repair.outcome]), [[[key], 'released']]);
  assert.equal(state.weekly[weeks[3]].ok, true);
  assert.deepEqual(s.repairs, [['--proposal', s.proposal]]);
});

test('weekly dependency notes are consumed once; a withdrawn and later restored fix follows the source', async t => {
  const s = signalsFixture(t);
  const base = { repo: 'memoro', kind: 'dependency', package: 'inner', version: '2.0.0', advisory: 'GHSA-recorded' };
  const note = { ...base, key: 'inner@2.0.0/GHSA-recorded/no-fix', status: 'no-fix', fixes: [], reason: 'No fixed release is recorded' };
  const fixed = { ...base, key: 'inner@2.0.0/GHSA-recorded/repair', status: 'repair', fixes: ['2.1.0'] };
  const ids = row => `${row.repo}/${row.kind}/${row.key}`;
  const weeks = ['2026-W52', '2026-W53', '2027-W01', '2027-W02'];
  const dates = ['2026-12-21', '2026-12-28', '2027-01-04', '2027-01-11'];
  let reads = 0;
  s.f.deps.deskSignals.readDependencySignals = async () => ({ signals: [++reads === 2 || reads === 3 ? note : fixed], sources: [], unread: [] });
  s.f.deps.deskSignals.session = async () => {
    const pass = s.state().weekly[weeks[reads - 1]];
    const keys = pass.keys.filter(k => k.includes('/dependency/'));
    assert.deepEqual(keys, reads === 2 ? [ids(note)] : reads === 3 ? [] : [ids(fixed)]);
    if (reads === 1) return { status: 1 };
    if (reads === 4) {
      mkdirSync(dirname(s.proposal), { recursive: true });
      writeFileSync(s.proposal, `# Dependency fault\nSignal keys: ${JSON.stringify([ids(fixed)])}\nRepair: taken by the signals pass of ${pass.date}\n`);
    }
    writeFileSync(pass.account, pass.keys.map(k => `- ${k} — ${reads === 4 ? 'repair ' + s.proposal : 'no fixed release'}`).join('\n') || 'No signals.');
    return { status: 0 };
  };
  for (const date of dates) {
    s.at(`${date}T06:01:00Z`);
    await s.runner.chores();
  }
  assert.deepEqual(weeks.map(week => s.state().weekly[week].ok), [false, true, true, true]);
  assert.match(readFileSync(s.state().weekly[weeks[1]].account, 'utf8'), /inner@2\.0\.0 \(GHSA-recorded\): No fixed release is recorded/u);
  assert.deepEqual(s.repairs, [['--proposal', s.proposal]]);
});

test('weekly dependency reachability is noted once and reopens when its source evidence changes', async t => {
  const s = signalsFixture(t);
  const row = { repo: 'memoro', kind: 'dependency', key: 'inner@2.0.0/GHSA-recorded/repair', package: 'inner', version: '2.0.0', advisory: 'GHSA-recorded', status: 'repair', fixes: ['2.1.0'], sha: 'scan-sha' };
  const key = `${row.repo}/${row.kind}/${row.key}`;
  const note = { reason: 'Used only by the isolated formatter', evidence: { 'src/formatter.js': 'a'.repeat(64) } };
  const dates = ['2026-12-21', '2026-12-28', '2027-01-04'];
  const weeks = ['2026-W52', '2026-W53', '2027-W01'];
  let reads = 0;
  const checks = [];
  s.f.deps.deskSignals.verifyDependencyException = async input => { checks.push(input); return true; };
  s.f.deps.deskSignals.readDependencySignals = async ({ exceptions }) => {
    reads++;
    if (reads === 1) assert.deepEqual(exceptions, []);
    else assert.deepEqual(exceptions.map(x => [x.key, x.reason, x.evidence]), [[key, note.reason, note.evidence]]);
    return reads === 2 ? { signals: [{ ...row, key: row.key.replace('/repair', '/unreachable'), status: 'unreachable', reason: note.reason }], unread: [], sources: [], exceptions } : { signals: [row], unread: [], sources: [], exceptions: [] };
  };
  s.f.deps.deskSignals.session = async () => {
    const pass = s.state().weekly[weeks[reads - 1]];
    assert.deepEqual(pass.keys.filter(k => k.includes('/dependency/')), reads === 2 ? [] : [key]);
    if (reads === 3) {
      mkdirSync(dirname(s.proposal), { recursive: true });
      writeFileSync(s.proposal, `# Dependency fault\nSignal keys: ${JSON.stringify([key])}\nRepair: taken by the signals pass of ${pass.date}\n`);
    }
    writeFileSync(pass.account, pass.keys.map(k => `- ${k} — ${k === key && reads === 1 ? 'unreachable ' + JSON.stringify(note) : 'repair existing fault'}`).join('\n') || 'No signals.');
    return { status: 0 };
  };
  for (const date of dates) {
    s.at(`${date}T06:01:00Z`);
    await s.runner.chores();
  }
  assert.deepEqual(checks.map(x => [x.repo, x.sha, x.evidence]), [['memoro', 'scan-sha', note.evidence]]);
  assert.deepEqual(weeks.map(week => s.state().weekly[week].ok), [true, true, true]);
  assert.deepEqual(s.repairs, [['--proposal', s.proposal]]);
});
