// Catalogue admission is ordinary lane work. Main supplies the address list;
// the isolated plan reader writes only its validated descriptions or refusals.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { addBranchWorktree } from './goals.js';
import { withoutSessionIdentity } from './session-role.js';
import { billingRouteNow } from './billing-route.js';
import { run as authorRun } from './commands/open-sources.js';
import { baseUrl, memoroRoot, getJsonDefault, intakeDir, intakeArchiveRoot } from './helper-collect.js';
import { readAdminToken } from './admin-token.js';
import { writeFileAtomic, writeJsonAtomic } from './atomic-write.js';

const DATA = 'data/open-sources';
const digest = value => createHash('sha256').update(value).digest('hex').slice(0, 24);
const file = (folder, address) => `${DATA}/${folder}/${digest(address)}.json`;
const description = address => file('descriptions', address);
const refusal = address => file('rejections', address);
const reviewFile = episode => `${DATA}/reviews/${episode}.json`;
const BATCH = 8;
const identity = value => typeof value === 'string' && /^[a-f0-9]{24}$/.test(value);
const REASONS = new Set(['source_unavailable', 'known_answer_changed', 'catalogue_unavailable', 'catalogue_shape_changed']);

// Only the app's public-reference status projection is read. No response,
// address, key, or provider diagnostic from an admin response enters a prompt.
function healthRow(row) {
  if (!row || !identity(row.id) || !identity(row.revision) || !identity(row.root_revision) ||
      (row.parent_id !== null && !identity(row.parent_id)) || !REASONS.has(row.reason) ||
      !Number.isSafeInteger(row.failure_since) || row.failure_since <= 0 ||
      (row.parent_id === null && row.revision !== row.root_revision)) return null;
  const { id, parent_id, revision, root_revision, reason, failure_since } = row;
  return { id, parent_id, revision, root_revision, reason, failure_since };
}

export async function readSourceHealth({ env, after = '', getJson = getJsonDefault, token = readAdminToken(memoroRoot(env), env) }) {
  if (!token || (after && !identity(after))) return null;
  const url = new URL('/admin/open-sources/status', baseUrl(env));
  if (after) url.searchParams.set('after', after);
  const response = await getJson(url.toString(), token);
  const page = response?.json;
  if (!response?.ok || page?.ok !== true || !Array.isArray(page.sources) || page.sources.length > 100) return null;
  const rows = page.sources.map(healthRow);
  if (rows.some((row, i) => !row || row.id <= (i ? rows[i - 1]?.id : after))) return null;
  if (page.next !== null && (!rows.length || page.next !== rows.at(-1).id)) return null;
  return { rows, next: page.next };
}

// Runner chores own the bounded, sparing poll; lane selection reads the
// current page without doing network work. A failure is not an empty
// successful traversal and does not advance the cursor.
export function createSourceHealthPoll({ read, now = Date.now, onUnread = () => {} }) {
  let rows = [], after = '', checkedAt = -Infinity, unread = false;
  return {
    get rows() { return rows; },
    async poll() {
      const time = now();
      if (!read || time - checkedAt < 5 * 60_000) return;
      checkedAt = time;
      let page;
      try { page = await read(after); } catch { page = null; }
      rows = page?.rows || [];
      if (page) after = page.next || '';
      else if (!unread) onUnread();
      unread = !page;
    },
  };
}

// One line goes to the existing intake inbox for the desk, not a new
// proposal or goal. The episode filename survives retries and an intake
// archive; ordinary admissions keep their existing reporting path.
export function reportSourceReview(review, { env, exists = existsSync, list = readdirSync, write = writeFileAtomic }) {
  const name = `open-source-${review.episode}.md`;
  const target = join(intakeDir(env), name);
  // Check the inbox before listing archives: a concurrently archived
  // existing notice is already delivered, not a reason to redrop it.
  if (exists(target)) return;
  let archives;
  try { archives = list(intakeArchiveRoot(env)); } catch (error) { if (error.code !== 'ENOENT') throw error; archives = []; }
  if (exists(target) || archives.some(day => exists(join(intakeArchiveRoot(env), day, name)))) return;
  write(target, `Open source ${review.address}${review.child ? ` dataset #${review.id}` : ''} — off; ${review.reason} (public-source review).\n`);
}
export const SOURCE_AUTHOR_NAME = 'open-sources:author';

export function sourceAuthorBatch({ repo, git, root, merges = [], health = [] }) {
  if (!repo || merges.some(job => job.repo === repo.name && job.branch?.startsWith('sources/author-'))) return null;
  const list = git(repo.path, ['show', `origin/main:${DATA}/addresses.txt`]);
  if (!list.ok) return null; // catalogue not installed in this repository yet
  const tree = git(repo.path, ['ls-tree', '-r', '--name-only', 'origin/main', '--', `${DATA}/descriptions`, `${DATA}/rejections`, `${DATA}/reviews`]);
  if (!tree.ok) return null;
  const files = new Set(String(tree.stdout).split(/\r?\n/));
  const addresses = String(list.stdout).split(/\r?\n/).filter(Boolean);
  const byId = new Map(addresses.map(address => [digest(address), address]));
  const mainJson = file => {
    const result = git(repo.path, ['show', `origin/main:${file}`]);
    if (result.ok) try { return JSON.parse(result.stdout); } catch { /* not a receipt */ }
    return null;
  };
  const repairs = [];
  for (const raw of health) {
    const row = healthRow(raw);
    if (!row) continue;
    const episode = digest(JSON.stringify(row));
    if (files.has(reviewFile(episode))) continue;
    const address = byId.get(row.parent_id || row.id);
    if (!address || !files.has(description(address))) continue;
    const previous = mainJson(description(address));
    // The failure is of the released revision, not a newer description on
    // main waiting to be released, nor an address since removed.
    if (!previous || previous.address !== address || digest(JSON.stringify(previous)) !== row.root_revision) continue;
    if (row.parent_id && !previous.portal) continue;
    const repair = { episode, id: row.id, address, child: row.parent_id !== null, failureReason: row.reason, revision: row.revision, rootRevision: row.root_revision, failureSince: row.failure_since };
    if (!repair.child) { repairs.splice(0, repairs.length, repair); break; }
    repairs.push(repair);
    if (repairs.length >= BATCH) break;
  }
  // Old admissions refused a 401 before keyed candidates existed. Give those
  // public addresses exactly one reconsideration through the same author.
  const keyRefusals = !repairs.length && git(repo.path, ['grep', '-l', '-i', '-E',
    '(^|[^0-9])401([^0-9]|$)|(requires?|needs?) (an? )?(api |application )?key', 'origin/main', '--', `${DATA}/rejections`]);
  const keyFiles = new Set(keyRefusals?.ok ? String(keyRefusals.stdout).split(/\r?\n/).map(line => line.replace(/^origin\/main:/, '')) : []);
  if (!repairs.length) for (const address of addresses) {
    if (files.has(description(address)) || !keyFiles.has(refusal(address))) continue;
    const id = digest(address);
    const episode = digest(`key-reconsideration:${id}`);
    if (files.has(reviewFile(episode))) continue;
    const rejected = mainJson(refusal(address));
    if (rejected?.address === address && typeof rejected.reason === 'string' && /\b401\b|\b(?:requires?|needs?) (?:an? )?(?:api |application )?key\b/i.test(rejected.reason)) {
      repairs.push({ episode, id, address, child: false, key: true, failureReason: 'key_required' });
      break;
    }
  }
  const pending = repairs.length ? [] : addresses.filter(address => !files.has(description(address)) && !files.has(refusal(address))).slice(0, BATCH);
  if (!pending.length && !repairs.length) return null;
  const key = digest(repairs.length ? repairs.map(repair => repair.episode).join('\n') : pending.join('\n'));
  const branch = `sources/author-${key}`;
  // The merge queue, not a pushed ref, is the handoff. If publication stopped
  // between the push and the queue, recover that same branch and finish it.
  const start = git(repo.path, ['show-ref', '--verify', '--quiet', `refs/remotes/origin/${branch}`]).ok ? `origin/${branch}` : 'origin/main';
  return { pending, repairs, branch, start, path: join(root, 'runner', 'work', `sources-author-${key}`, repo.name) };
}

export async function runSourceAuthorWork({ repo, batch, git, attachDeps, env, say, stopped = () => false, exists = existsSync,
  read = path => readFileSync(path, 'utf8'), author = authorRun, gate, publish, billing = billingRouteNow,
  writeReview = writeJsonAtomic, report = reportSourceReview }) {
  const { branch, path, pending, repairs = [] } = batch;
  if (billing('codex', { env }).billing !== 'plan' || stopped()) return false;
  const fail = reason => { say(`open-sources: ${reason}`); return false; };
  if (!exists(path)) {
    const added = addBranchWorktree({ git, bare: repo.path, path, branch, start: batch.start });
    if (!added.ok) return fail(added.stderr || 'Could not make the catalogue worktree');
  }
  const askGit = args => {
    const result = git(path, args);
    if (!result.ok) throw new Error(result.stderr || `git ${args[0]} failed`);
    return String(result.stdout ?? '').trim();
  };
  if (askGit(['branch', '--show-current']) !== branch) return fail('Unexpected catalogue branch');
  const attached = await attachDeps(path);
  if (attached?.ok === false || stopped()) return fail(attached?.reason || 'Not starting the author');
  const childEnv = { ...withoutSessionIdentity(env), MC_HEADLESS: '1', MC_ROLE: 'source-author', MC_WORKAREA: path, MC_REPO: repo.name };
  delete childEnv.ADMIN_TOKEN;
  delete childEnv.OPEN_SOURCE_KEYS;
  const sink = { write: text => { for (const line of String(text).trim().split('\n').filter(Boolean)) say(`open-sources: ${line}`); return true; } };
  const left = pending.filter(address => !exists(join(path, description(address))) && !exists(join(path, refusal(address))));
  if (left.length && await author(['--repo', path], { env: childEnv, pending: left, stdout: sink, stderr: sink }) !== 0) return fail('Plan author did not finish; the batch remains pending');
  if (pending.some(address => !exists(join(path, description(address))) && !exists(join(path, refusal(address))))) return fail('Missing admission or refusal receipt');
  const reviewPath = repair => join(path, reviewFile(repair.episode));
  for (const repair of repairs) {
    if (stopped()) return false;
    if (exists(reviewPath(repair))) continue; // restart after authoring or after a failed gate
    const save = (address, outcome) => {
      if (address !== repair.address) throw new Error('Review of another address');
      writeReview(reviewPath(repair), { ...repair, ...outcome });
    };
    if (repair.child) {
      // The app has already tried a complete re-enumeration of this portal.
      // No model may author an individual dataset.
      save(repair.address, { outcome: 'unrepaired', reason: repair.failureReason });
    } else {
      const result = await author(['--repo', path], {
        env: childEnv, pending: [repair.address], refresh: [repair.address],
        repairReason: repair.key ? 'The previous admission needed authentication; reconsider the documented application key mechanism.' :
          `The app failed its known source question: ${repair.failureReason}. Reconsider the checked description and repair it if possible.`,
        onReview: save, stdout: sink, stderr: sink,
      });
      if (result !== 0 || !exists(reviewPath(repair))) return fail('Plan repair did not finish; the episode remains pending');
    }
  }
  const reviews = repairs.map(repair => JSON.parse(read(reviewPath(repair))));
  if (reviews.some((review, i) => review.episode !== repairs[i].episode || review.address !== repairs[i].address ||
      review.id !== repairs[i].id || review.child !== repairs[i].child || typeof review.reason !== 'string' || /[\r\n]/.test(review.reason) ||
      !['unrepaired', 'verified', 'waiting_key'].includes(review.outcome))) return fail('Invalid review receipt');
  const allowed = new Set([
    ...pending.flatMap(address => [description(address), refusal(address)]),
    ...repairs.flatMap(repair => [reviewFile(repair.episode), ...(!repair.child ? [description(repair.address), refusal(repair.address)] : [])]),
  ]);
  const changed = [...askGit(['diff', '--name-only', 'origin/main...HEAD']).split('\n'), ...askGit(['diff', '--name-only', 'HEAD']).split('\n'), ...askGit(['ls-files', '--others', '--exclude-standard']).split('\n')].filter(Boolean);
  if (changed.some(name => !allowed.has(name))) return fail('Catalogue author changed files outside its batch');
  if (askGit(['status', '--porcelain'])) {
    askGit(['add', '--', ...[...new Set(changed)]]);
    askGit(['commit', '-m', repairs.length ? 'Record open source maintenance reviews' : 'Record verified public source admissions']);
  }
  const head = askGit(['rev-parse', 'HEAD']);
  const checkLines = [];
  const checkSink = { write: text => { checkLines.push(String(text)); return sink.write(text); } };
  const gateRun = gate || (await import('./commands/gate.js')).run;
  const options = { cwd: path, env: childEnv, stdout: checkSink, stderr: checkSink };
  let result = await gateRun([], options);
  if (result === 3) result = await gateRun(['--wait'], options);
  if (result !== 0 || head !== askGit(['rev-parse', 'HEAD']) || askGit(['status', '--porcelain'])) return fail('Catalogue gate did not pass on the clean published head');
  const outcomes = pending.map(address => exists(join(path, description(address)))
    ? JSON.parse(read(join(path, description(address)))).auth
      ? `WAIT ${address} — requires an application key`
      : `IN ${address} — known answers passed`
    : `OUT ${address} — ${JSON.parse(read(join(path, refusal(address)))).reason}`);
  for (const review of reviews) {
    const label = review.child ? `${review.address} dataset #${review.id}` : review.address;
    const state = review.outcome === 'unrepaired' ? 'OFF' : review.outcome === 'waiting_key' ? 'WAIT' : 'IN';
    outcomes.push(`${state} ${label} — ${review.reason}`);
    if (review.outcome === 'unrepaired') await report(review, { env });
  }
  const body = [repairs.length ? 'Automatic public-source health reviews. Only checked replacements enter the next release; the app retains its own live source health.' :
    'New addresses in the open source library, worked out by the unattended subscription-plan reader. Only validated descriptions enter the app.',
    ...outcomes, 'Gate:', ...checkLines].join('\n\n');
  const publishRun = publish || (await import('./commands/publish.js')).run;
  return await publishRun(['--title', repairs.length ? 'Review failing open sources' : 'Admit checked open sources', '--body', body], { cwd: path, env: childEnv, stdout: sink, stderr: sink }) === 0;
}
