// Catalogue admission is ordinary lane work. Main supplies the address list;
// the isolated plan reader writes only its validated descriptions or refusals.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { addBranchWorktree } from './goals.js';
import { withoutSessionIdentity } from './session-role.js';
import { billingRouteNow } from './billing-route.js';
import { run as authorRun } from './commands/open-sources.js';

const DATA = 'data/open-sources';
const digest = value => createHash('sha256').update(value).digest('hex').slice(0, 24);
const file = (folder, address) => `${DATA}/${folder}/${digest(address)}.json`;
const description = address => file('descriptions', address);
const refusal = address => file('rejections', address);
const BATCH = 8;
export const SOURCE_AUTHOR_NAME = 'open-sources:author';

export function sourceAuthorBatch({ repo, git, root, merges = [] }) {
  if (!repo || merges.some(job => job.repo === repo.name && job.branch?.startsWith('sources/author-'))) return null;
  const list = git(repo.path, ['show', `origin/main:${DATA}/addresses.txt`]);
  if (!list.ok) return null; // catalogue not installed in this repository yet
  const tree = git(repo.path, ['ls-tree', '-r', '--name-only', 'origin/main', '--', `${DATA}/descriptions`, `${DATA}/rejections`]);
  if (!tree.ok) return null;
  const files = new Set(String(tree.stdout).split(/\r?\n/));
  const pending = String(list.stdout).split(/\r?\n/).filter(address => address && !files.has(description(address)) && !files.has(refusal(address))).slice(0, BATCH);
  if (!pending.length) return null;
  const key = digest(pending.join('\n'));
  const branch = `sources/author-${key}`;
  // The merge queue, not a pushed ref, is the handoff. If publication stopped
  // between the push and the queue, recover that same branch and finish it.
  const start = git(repo.path, ['show-ref', '--verify', '--quiet', `refs/remotes/origin/${branch}`]).ok ? `origin/${branch}` : 'origin/main';
  return { pending, branch, start, path: join(root, 'runner', 'work', `sources-author-${key}`, repo.name) };
}

export async function runSourceAuthorWork({ repo, batch, git, attachDeps, env, say, stopped = () => false, exists = existsSync,
  read = path => readFileSync(path, 'utf8'), author = authorRun, gate, publish, billing = billingRouteNow }) {
  const { branch, path, pending } = batch;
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
  const sink = { write: text => { for (const line of String(text).trim().split('\n').filter(Boolean)) say(`open-sources: ${line}`); return true; } };
  const left = pending.filter(address => !exists(join(path, description(address))) && !exists(join(path, refusal(address))));
  if (left.length && await author(['--repo', path], { env: childEnv, pending: left, stdout: sink, stderr: sink }) !== 0) return fail('Plan author did not finish; the batch remains pending');
  if (pending.some(address => !exists(join(path, description(address))) && !exists(join(path, refusal(address))))) return fail('Missing admission or refusal receipt');
  const allowed = new Set(pending.flatMap(address => [description(address), refusal(address)]));
  const changed = [...askGit(['diff', '--name-only', 'origin/main...HEAD']).split('\n'), ...askGit(['diff', '--name-only', 'HEAD']).split('\n'), ...askGit(['ls-files', '--others', '--exclude-standard']).split('\n')].filter(Boolean);
  if (changed.some(name => !allowed.has(name))) return fail('Catalogue author changed files outside its batch');
  if (askGit(['status', '--porcelain'])) {
    askGit(['add', '--', ...[...new Set(changed)]]);
    askGit(['commit', '-m', 'Record verified public source admissions']);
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
  const body = ['New addresses in the open source library, worked out by the unattended subscription-plan reader. Only validated descriptions enter the app.', ...outcomes, 'Gate:', ...checkLines].join('\n\n');
  const publishRun = publish || (await import('./commands/publish.js')).run;
  return await publishRun(['--title', 'Admit checked open sources', '--body', body], { cwd: path, env: childEnv, stdout: sink, stderr: sink }) === 0;
}
