/**
 * When a follow-up is due it is an item at the desk (docs/technical/mc-plan.md, *Desk acts*).
 *
 * A follow-up is an open desk act of a ready programme, or of an open horizon (horizon-acts.js). The runner's chores
 * round works out which are due, with no model, and keeps one desk item of kind `follow-up` for each that is: opened when the act becomes due, withdrawn
 * when it is no longer due, opened again when it is due again, closed when the act is closed. Nothing is run here:
 * the desk does the follow-up in Martin's session. An act looked at again (`unclear`) is due on its `again` day; one
 * that waits for a failed act is stopped, never due, and named in the opening.
 *
 * What cannot be read is neither due nor not due: an unreadable deploy record, goal file or goal log, or a merge
 * commit GitHub or git does not answer for, opens nothing and withdraws nothing, is said once and is read again the
 * next round.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { actNames, addDays, deployedProgrammes, isDay, stoppedBy } from './act-conditions.js';
import { writeJsonAtomic } from './atomic-write.js';
import { DEPLOYED, deploysPath, isTakeBackRow, parseDeploys } from './deploys.js';
import { horizonsDir, readHorizons } from './desk-horizons.js';
import { FOLLOW_UP_KIND, deskItemId, followUpClosedBy, itemStore, readDeskItem } from './desk-items.js';
import { ARCHIVE_DIR, FINISHED, GOALS_DIR, GOAL_FILE, LOG_FILE, listDirsOf, parseGoal, parseLog, readTextOrNull } from './goals.js';
import { programmeHome, readHorizonActs } from './horizon-acts.js';
import { programsHome, workRoot } from './paths.js';
import { NAME_RE } from './plan-schema.js';
import { openActs, readRecord, recordedProgrammes } from './programme-record.js';
import { defaultRepos, gitDirOf } from './repos.js';
import { realLock } from './runner-lock.js';
import { stampedCommit } from './same-commit.js';

/** The repository the deploy record is about: a follow-up after a deploy waits for its pull requests. */
const DEPLOYED_REPO = 'memoro';
const RELATIVE_RE = /^(\d+)d$/u;
/** From this many days before the last day, its line says how many are left. */
const NEAR_DAYS = 3;

export const followUpsStatePath = (root) => join(root, 'runner', 'follow-ups.json');
/** Whose act it is, as the reference has it: a programme's name, or `horizon:<slug>`. */
export const followUpReference = (owner, n) => `follow-up:${owner}#${n}`;
const referenceOwner = ({ programme, horizon }) => (horizon ? `horizon:${horizon}` : programme);
/** Whose act it is, as a line says it. */
const ownerWords = ({ programme, horizon }) => (horizon ? `horizon ${horizon}` : programme);

const dayOf = (instant) => String(instant).slice(0, 10);
const daysBetween = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

/** What the last day of a due follow-up says on `today`: nothing, how near it is, or that it has passed. */
function lastDayWords(latest, today) {
  if (!latest) return '';
  const left = daysBetween(today, latest);
  if (left < 0) return `, last day ${latest} has passed`;
  return `, last day ${latest}${left <= NEAR_DAYS ? `, ${left} ${left === 1 ? 'day' : 'days'} left` : ''}`;
}

/** The follow-ups waiting at the desk among `items`, soonest last day first, then the longest due. */
export function dueFollowUps(items, now = new Date()) {
  const today = dayOf(now.toISOString());
  return items.filter((item) => item.kind === FOLLOW_UP_KIND && item.state === 'for-martin')
    .sort((a, b) => String(a.latest ?? '9999').localeCompare(String(b.latest ?? '9999'))
      || String(a.due_since).localeCompare(String(b.due_since))
      || ownerWords(a).localeCompare(ownerWords(b)) || a.act - b.act)
    .map((item) => ({
      id: item.id, programme: item.programme, horizon: item.horizon, act: item.act, text: item.text, good: item.good,
      due_since: item.due_since, latest: item.latest, page: item.page,
      late: Boolean(item.latest && item.latest < today),
      line: `${ownerWords(item)} act ${item.act}, due since ${item.due_since}${lastDayWords(item.latest, today)}: ${String(item.text).replace(/\s+/gu, ' ')}`,
    }));
}

/** The due day the open item of `act` has at the desk, or null when the act has none there. */
export function followUpDueSince({ env = process.env, programme, horizon, act }) {
  const item = readDeskItem(deskItemId(FOLLOW_UP_KIND, followUpReference(referenceOwner({ programme, horizon }), act.n), act.added), { env });
  return item && item.state !== 'closed' ? item.due_since ?? null : null;
}

/** Each open horizon with its acts, `acts` null when they cannot be read. */
function horizonActs({ env, read, exists }) {
  return readHorizons({ env, state: 'open' }).horizons.map(({ slug }) => {
    const held = readHorizonActs(join(horizonsDir(env), slug), { read, exists });
    return { horizon: slug, acts: held.status === 'valid' ? held.acts : null };
  });
}

/** The open acts that wait for a failed one, in every programme under `home` and every open horizon, the longest stopped first. */
export function stoppedFollowUps(home, { env = process.env, read = readTextOrNull, exists = existsSync } = {}) {
  const owners = recordedProgrammes(home).map((programme) => {
    const found = readRecord(join(home, programme), { read });
    return { programme, acts: found.status === 'valid' ? found.record.acts : null };
  });
  const out = [];
  for (const { acts, ...owner } of [...owners, ...horizonActs({ env, read, exists })]) {
    for (const act of openActs({ acts })) {
      const failed = stoppedBy(act, acts);
      if (!failed.length) continue;
      const since = acts.filter((one) => failed.includes(one.n)).map((one) => dayOf(one.closed)).sort()[0];
      out.push({ ...owner, act: act.n, failed, since,
        line: `${ownerWords(owner)} act ${act.n}, stopped since ${since}: ${actNames(failed)} failed` });
    }
  }
  return out.sort((a, b) => a.since.localeCompare(b.since) || ownerWords(a).localeCompare(ownerWords(b)) || a.act - b.act);
}

/** The goals of the programme in `at`, live and archived, or the problem that keeps them from being read. */
function programmeGoals({ at, programme, list, read, exists }) {
  const goals = [];
  for (const dir of [join(at, GOALS_DIR), join(at, GOALS_DIR, ARCHIVE_DIR)]) {
    for (const name of list(dir).filter((entry) => !entry.startsWith('.')).sort()) {
      const file = join(dir, name, GOAL_FILE);
      if (!exists(file)) continue;
      const goal = parseGoal(read(file) ?? '');
      if (goal.problems) return { problem: `follow-ups: ${programme}: the goal file of ${name} cannot be read` };
      goals.push({ ...goal, name, log: join(dir, name, LOG_FILE) });
    }
  }
  return { goals };
}

/** The day the last of `goals` was finished, by their logs: `{ day }`, or `{ unknown }`. */
function endOfBuild(programme, goals, read) {
  const ends = [];
  for (const goal of goals) {
    let at = null;
    for (const entry of parseLog(read(goal.log) ?? '')) at = FINISHED.includes(entry.stage) ? at ?? entry.at : null;
    if (at) ends.push(at);
    else if (goal.stage === 'done') return { unknown: `follow-ups: ${programme}: the log of ${goal.name} does not say when it was finished` };
  }
  return ends.length ? { day: dayOf(ends.sort().at(-1)) } : { unknown: `follow-ups: ${programme}: no goal log says when the build was finished` };
}

/**
 * The first release in the deploy record that carries all of `commits` and has not been taken back: `{ row, unsure }`.
 * A take-back puts production back to before the release it names, so it undoes that release and every one after
 * it; the next release that carries them counts. `unsure` is that git could not tell for some release.
 */
function carryingRelease(rows, commits, contains) {
  const merged = Math.max(...commits.map((one) => Date.parse(one.at) || 0));
  let row = null;
  let unsure = false;
  for (const one of rows) {
    if (isTakeBackRow(one)) {
      if (row && Date.parse(row.started) >= Date.parse(one.takes_back)) row = null;
      continue;
    }
    // A release that ended before the last of the merges cannot carry them.
    if (row || one.outcome !== DEPLOYED || !(Date.parse(one.ended) >= merged)) continue;
    const live = stampedCommit(one.live_commit || one.sha).sha;
    if (!live) continue;
    let all = true;
    for (const { commit } of commits) {
      const answer = contains(commit, live);
      if (answer === true) continue;
      all = false;
      if (answer === null) unsure = true;
      break;
    }
    if (all) row = one;
  }
  return { row, unsure };
}

/** The columns a deploy record must carry to be read. */
const NEEDED = ['started', 'ended', 'outcome', 'live_commit'];

/** The rows of the deploy record, `[]` when there is none yet, or null when it cannot be read. */
function deployRows({ env, read, exists }) {
  const path = deploysPath(env);
  if (!exists(path)) return [];
  let text;
  try { text = read(path); } catch { return null; }
  if (text === null || text === undefined) return null;
  const header = String(text).split('\n').find((line) => line.trim())?.split('\t');
  return header && !NEEDED.every((name) => header.includes(name)) ? null : parseDeploys(text);
}

/**
 * Whether one open act is due on `today`: `{ due: true, since, latest }`, `{ due: false }`, or `{ unknown }`.
 * `deployed(condition)` and `built()` answer when what a deploy condition names, and the build, were met:
 * null for not yet, `{ day }`, or `{ unknown }`.
 */
function judge(act, { acts, today, deployed, built }) {
  const met = [];
  let unknown = null;
  const take = (answer) => {
    if (answer?.unknown) unknown = answer.unknown;
    else if (answer) met.push(answer.day);
    return Boolean(answer);
  };
  const after = act.after ?? [];
  for (const value of after) {
    if (isDay(value)) met.push(value);
    else if (value.startsWith('act:')) {
      const other = acts.find((one) => one.n === Number(value.slice(4)));
      if (!other?.closed || other.outcome === 'fails') return { due: false };
      met.push(dayOf(other.closed));
    } else if (!take(deployed(value))) return { due: false };
  }
  if (!after.length && !take(built())) return { due: false };
  const last = met.sort().at(-1);
  const since = act.unclear?.again ?? (last ? addDays(last, act.days ?? 0) : null);
  if (since && today < since) return { due: false };
  if (unknown) return { unknown };
  const relative = RELATIVE_RE.exec(act.latest ?? '');
  return { due: true, since, latest: relative ? addDays(last, Number(relative[1])) : act.latest ?? null };
}

/**
 * One round: every open act of every ready programme is judged, and the follow-up items are made to agree. GitHub and
 * git are asked outside the lock; the items are written inside one hold of it, on the programme record as it reads
 * there. `githubHeld` names the repositories GitHub is not asked for just now. What cannot be read is said once, for
 * as long as it lasts, through `say`; the merge commits GitHub has answered for are kept beside that.
 */
export function followUpRound({
  env = process.env, home = programsHome(env), root = workRoot(env), repos = defaultRepos(env), git, gh, githubHeld = [],
  now = () => new Date(), read = readTextOrNull, exists = existsSync, list = listDirsOf, lock = realLock,
  write = writeJsonAtomic, writeState = writeJsonAtomic, say = () => {},
}) {
  const statePath = followUpsStatePath(root);
  let state;
  try { state = JSON.parse(read(statePath) ?? '{}') ?? {}; } catch { state = {}; }
  const merged = { ...state.merged };
  const problems = new Set();
  const today = dayOf(now().toISOString());
  const repo = repos.find((one) => one.name === DEPLOYED_REPO);
  const reachable = Boolean(repo) && exists(gitDirOf(repo));

  const answers = new Map();
  /** A pull request's merge: `{ commit, at }`, null when it was not merged, undefined when GitHub does not answer. */
  const mergeOf = (pr) => {
    const key = `${DEPLOYED_REPO}#${pr}`;
    if (merged[key]) return merged[key];
    if (answers.has(key)) return answers.get(key);
    let answer;
    if (reachable && !githubHeld.includes(DEPLOYED_REPO)) {
      let found = null;
      try {
        const asked = gh(repo.path, ['pr', 'view', String(pr), '--json', 'state,mergeCommit,mergedAt']);
        found = asked.ok ? JSON.parse(asked.stdout) : null;
      } catch { /* unanswered */ }
      if (found?.state === 'MERGED' && found.mergeCommit?.oid) answer = merged[key] = { commit: found.mergeCommit.oid, at: found.mergedAt ?? null };
      else if (found?.state === 'CLOSED' || found?.state === 'OPEN') answer = null;
    }
    answers.set(key, answer);
    return answer;
  };
  /** Whether the live commit holds `commit`: true, false, or null when git cannot tell. */
  const contains = (commit, live) => {
    if (!reachable) return null;
    const asked = git(repo.path, ['merge-base', '--is-ancestor', commit, live]);
    return asked.ok ? true : asked.status === 1 ? false : null;
  };

  let rows;
  const releaseOf = (programme, part, covered) => {
    const prs = [...new Set(covered.flatMap((goal) => goal.prs.filter((one) => one.repo === DEPLOYED_REPO).map((one) => one.pr)))];
    const commits = [];
    for (const pr of prs) {
      const merge = mergeOf(pr);
      if (merge === undefined) return { unknown: `follow-ups: GitHub did not answer for the merge commit of ${DEPLOYED_REPO}#${pr} — nothing that waits for it is opened until it does` };
      if (merge) commits.push(merge);
    }
    if (!commits.length) return endOfBuild(programme, covered, read);
    rows = rows === undefined ? deployRows({ env, read, exists }) : rows;
    if (rows === null) return { unknown: `follow-ups: the deploy record ${deploysPath(env)} cannot be read — nothing that waits for a deploy is opened until it can` };
    const { row, unsure } = carryingRelease(rows, commits, contains);
    if (row) return { day: dayOf(row.ended) };
    return unsure ? { unknown: `follow-ups: ${programme}${part === null ? '' : ` part ${part}`}: the ${DEPLOYED_REPO} repository cannot tell whether a release carries ${prs.map((pr) => `#${pr}`).join(', ')}` } : null;
  };

  /** The goals of the programme in `at`, read once a round. */
  const readGoals = new Map();
  const goalsIn = (programme, at) => {
    if (!readGoals.has(at)) readGoals.set(at, programmeGoals({ at, programme, list, read, exists }));
    return readGoals.get(at);
  };
  const finished = (covered) => covered.length > 0 && covered.every((goal) => FINISHED.includes(goal.stage));
  // The documentation goal writes the pages down: what a follow-up looks at is not waiting for it.
  const builtOf = (goals, part = null) => goals.filter((goal) => goal.documentation !== true && (part === null || goal.part === part));

  /** When every programme in `names` was out, live or archived: the last of their days; null while one is not. */
  const allOut = (names) => {
    const outs = names.map((name) => {
      const place = programmeHome(name, { env, home, list, exists });
      if (!place) return { unknown: `follow-ups: no programme ${name}, live or archived — nothing that waits for it is opened` };
      const { goals, problem } = goalsIn(name, place.dir);
      if (problem) return { unknown: problem };
      const covered = builtOf(goals);
      if (finished(covered)) return releaseOf(name, null, covered);
      return place.archived ? { unknown: `follow-ups: ${name} is archived without a finished goal for all it built — it is never out` } : null;
    });
    if (outs.includes(null)) return null;
    return outs.find((answer) => answer.unknown) ?? { day: outs.map((answer) => answer.day).sort().at(-1) };
  };

  const verdicts = [];
  const judgeAll = (owner, acts, deployed, built) => {
    for (const act of openActs({ acts })) {
      const verdict = judge(act, { acts, today, deployed, built });
      if (verdict.unknown) problems.add(verdict.unknown);
      else verdicts.push({ ...owner, act, ...verdict });
    }
  };
  for (const programme of list(home).filter((name) => NAME_RE.test(name)).sort()) {
    const found = readRecord(join(home, programme), { read });
    if (found.status !== 'valid' || found.record.state !== 'ready' || !openActs(found.record).length) continue;
    const theGoals = () => goalsIn(programme, join(home, programme));
    const deployed = (condition) => {
      if (theGoals().problem) return { unknown: theGoals().problem };
      const part = condition === 'deploy' ? null : Number(condition.slice('deploy:part-'.length));
      const covered = builtOf(theGoals().goals, part);
      return finished(covered) ? releaseOf(programme, part, covered) : null;
    };
    const built = () => {
      if (theGoals().problem) return { unknown: theGoals().problem };
      const all = theGoals().goals;
      return finished(all) && all.some((goal) => goal.stage === 'done') ? endOfBuild(programme, all, read) : null;
    };
    judgeAll({ programme }, found.record.acts, deployed, built);
  }
  // A horizon's act says what it waits for, so the build of none is asked for.
  for (const { horizon, acts } of horizonActs({ env, read, exists })) {
    if (acts === null) problems.add(`follow-ups: horizon ${horizon}: its desk acts cannot be read`);
    else judgeAll({ horizon }, acts, (condition) => allOut(deployedProgrammes(condition)), () => null);
  }

  const changes = lock(root, () => settle({ env, home, verdicts, now, read, exists, list, write }), { strict: true, name: 'follow-ups' });
  for (const { item, change, why } of changes) say(`follow-ups: ${ownerWords(item)} act ${item.act} ${change}${why ? ` — ${why}` : ''}`);

  const said = new Set(state.said ?? []);
  for (const problem of problems) if (!said.has(problem)) say(problem);
  const next = { merged, said: [...problems].sort() };
  if (JSON.stringify(next) !== JSON.stringify({ merged: state.merged ?? {}, said: state.said ?? [] })) writeState(statePath, next);
  return { changes, problems: [...problems] };
}

/** The writes of one round; the caller holds the lock. */
function settle({ env, home, verdicts, now, read, exists, list, write }) {
  const dir = itemStore(env);
  const items = new Map();
  for (const name of list(dir).filter((entry) => !entry.startsWith('.'))) {
    try {
      const item = JSON.parse(read(join(dir, name, 'item.json')));
      if (item?.kind === FOLLOW_UP_KIND) items.set(item.id, item);
    } catch { /* an unreadable item is left as it is */ }
  }
  const changes = [];
  const put = (item, change, why) => {
    write(join(dir, item.id, 'item.json'), item);
    items.set(item.id, item);
    if (change) changes.push({ item, change, why });
  };
  const close = (item, summary) => put({ ...item, state: 'closed', outcome: { by: 'source', at: now().toISOString(), summary } }, 'left the desk', summary);

  /** The open act `n` of `owner` as it reads now, or null when the owner holds no follow-up any more. */
  const heldAct = ({ programme, horizon }, n) => {
    let acts = null;
    if (horizon) acts = horizonActs({ env, read, exists }).find((one) => one.horizon === horizon)?.acts;
    else {
      const found = readRecord(join(home, programme), { read });
      if (found.status === 'valid' && found.record.state === 'ready') acts = found.record.acts;
    }
    return openActs({ acts }).find((one) => one.n === n) ?? null;
  };
  for (const { programme, horizon, act, due, since, latest } of verdicts) {
    // What is declared as it reads inside the lock: an act closed or changed while GitHub was asked is left to the next round.
    const held = heldAct({ programme, horizon }, act.n);
    if (!held || JSON.stringify(held) !== JSON.stringify(act)) continue;
    const reference = followUpReference(referenceOwner({ programme, horizon }), act.n);
    const id = deskItemId(FOLLOW_UP_KIND, reference, act.added);
    const prior = items.get(id);
    if (!due) {
      if (prior && prior.state !== 'closed') close(prior, `Desk act ${act.n} is not due.`);
      continue;
    }
    const owner = horizon ? { horizon } : { programme };
    const page = horizon ? join(horizonsDir(env), horizon, 'playback.md') : join(home, programme, 'README.md');
    const facts = { ...owner, act: act.n, text: act.text, good: act.good ?? null, due_since: since, latest, page };
    if (!prior || prior.state === 'closed') {
      put({
        schema: 'mc-desk-item', version: 1, id, kind: FOLLOW_UP_KIND, reference, source_at: act.added, opened_at: now().toISOString(),
        state: 'for-martin', sort: FOLLOW_UP_KIND, reversible: null, due_at: null, outcome: null, ...facts,
      }, 'is due — at the desk');
    } else if (Object.entries(facts).some(([key, value]) => prior[key] !== value)) put({ ...prior, ...facts });
  }

  for (const item of [...items.values()]) {
    if (item.state === 'closed') continue;
    const summary = followUpClosedBy(item, { env, home, read, exists });
    if (summary) close(item, summary);
  }
  return changes;
}
