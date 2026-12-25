/**
 * Whether the statements a case was approved with hold in memoro as it is built: one reading of the committed
 * code, and a receipt with the hashes of the files it read. memoro's `legal:gate` holds every later change of
 * those files against the receipt.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { caseDir } from './legal-case.js';
import { askModel, gitIn, readOnlyCopy, removeTree } from './legal-session.js';

export const REGISTER = 'docs/legal/register.json';
const GATE = 'scripts/legal-publication-gate.mjs';
const NOWHERE = /^No registered text says: (.+)$/mu;

export const approvalPath = (name) => `docs/legal/approvals/${name}.md`;
export const receiptPath = (name) => `docs/legal/receipts/${name}.json`;

/** Why a statement cannot rest on the file, or null. A language file or a document changes without the app doing so. */
export function fileProblem(file) {
  if (typeof file !== 'string' || !file || file.startsWith('/') || file.split('/').includes('..')) return `${file} is no file in memoro`;
  return /^(?:public\/lang|docs)\//u.test(file) ? `${file} is a language file or a document, not code` : null;
}

/** The hash memoro's gate computes of a file, or null when the file is not there. */
export function fileHash(root, file) {
  let content;
  try { content = readFileSync(join(root, file), 'utf8'); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  return createHash('sha256').update(content).digest('hex');
}

/** The `## As data` block of an approval record, or null. */
export function recordData(text) {
  const block = /```json\n([\s\S]*?)\n```/u.exec(text.slice(text.lastIndexOf('\n## As data')));
  try { return JSON.parse(block[1]); } catch { return null; }
}

/** memoro's register follows the record: `--adopt` holds the case's texts to it, `--hold` keeps them as they stand. */
export function runGate(tree, args) {
  const done = spawnSync(process.execPath, [join(tree, GATE), ...args], { cwd: tree, encoding: 'utf8' });
  if (done.status !== 0) throw new Error(`memoro's legal gate: ${String(done.stderr || done.stdout || done.error?.message).trim().slice(-300)}`);
  return done.stdout;
}

export function writeReceipt(tree, name, { approval, checked, now }) {
  mkdirSync(join(tree, 'docs/legal/receipts'), { recursive: true });
  const statements = checked.statements.map(({ id, files }) => ({ id, holds: true, files }));
  writeFileSync(join(tree, receiptPath(name)), `${JSON.stringify({ case: name, approval, checked: now.toISOString(), by: checked.by, statements }, null, 2)}\n`);
}

/**
 * One reading of the code in `dir` by a separate session: does each statement hold, and which files make it so.
 * `avoid` is the tool of the session that asks, passed by while another can run; `by.other` says whether another
 * did, and is null when that tool is not known. The files a statement already names stay watched, since the gate
 * watches them too.
 */
export async function readStatements({ name, statements, units = [], dir, ask, avoid = null }) {
  const listed = statements.map(({ id, statement, files }) => ({ id, statement, files: Array.isArray(files) ? files : Object.keys(files ?? {}) }));
  const { answer, tool, model, other = null } = await ask({ name, step: 'check', cls: 'review', avoid, prompt: { dir, text: [
    'STEP: check',
    `These statements were approved with a text memoro me shows about a permission or about its users' data. The build is copied, read-only, at ${dir}. For each statement, find in the code what makes it true and judge whether it holds as the code stands. It holds only when the code does what it says on every path a user can take; one the code does not yet carry out does not hold. Name under "files" the source files whose behaviour makes it true: the smallest set, never a language file or a document.`,
    '', 'Answer with one JSON object in a ```json block: { "statements": [ { "id": "S1", "holds": true | false, "files": [ "src/…" ], "why": "where it is done, or what the code does instead" } ] }', '',
    '## The statements', '', JSON.stringify(listed, null, 1), '',
    '## The approved text', '', JSON.stringify(units.map((unit) => unit['en-US']), null, 1), '',
  ].join('\n') } });
  const results = new Map((Array.isArray(answer.statements) ? answer.statements : []).map((one) => [one?.id, one]));
  return {
    by: { tool, model, other },
    statements: listed.map(({ id, statement, files }) => {
      const result = results.get(id);
      if (typeof result?.holds !== 'boolean') throw new Error(`the check does not say whether ${id} holds`);
      const read = Array.isArray(result.files) ? result.files : [];
      if (result.holds) {
        if (!read.length) throw new Error(`the check names no file for ${id}`);
        for (const file of read) {
          const problem = fileProblem(file) ?? (existsSync(join(dir, file)) ? null : `${file} is not in memoro`);
          if (problem) throw new Error(`the check of ${id}: ${problem}`);
        }
      }
      const watched = [...new Set([...files, ...read.filter((file) => !fileProblem(file))])];
      return { id, statement, holds: result.holds, why: String(result.why ?? '').trim(), files: Object.fromEntries(watched.map((file) => [file, fileHash(dir, file)])) };
    }),
  };
}

/**
 * `mc legal check <case>`, in the memoro checkout that holds the finished build. Returns `{ refused }` when it
 * cannot be checked, `{ failed }` with the statements that do not hold, or `{ written }` with the files to commit.
 * A check that does not end clean leaves the checkout as it was.
 */
export async function checkBuild(name, { env, cwd, avoid = null, now = () => new Date(), ask = (call) => askModel({ ...call, env }) }) {
  const top = gitIn(cwd, ['rev-parse', '--show-toplevel']);
  const root = top.stdout.trim();
  if (!top.ok || !existsSync(join(root, REGISTER))) return { refused: 'run it in the memoro checkout that holds the build' };
  if (!existsSync(join(root, approvalPath(name)))) return { refused: `there is no approval record ${approvalPath(name)} here — a text is approved in mc legal before it is built` };
  const record = recordData(readFileSync(join(root, approvalPath(name)), 'utf8'));
  if (!record) return { refused: `${approvalPath(name)} has no readable data` };
  if (gitIn(root, ['status', '--porcelain']).stdout.trim()) return { refused: 'commit the build first: the statements are checked against what is committed' };

  const register = readFileSync(join(root, REGISTER), 'utf8');
  let kept = false;
  try {
    const nowhere = NOWHERE.exec(runGate(root, ['--adopt', name]))?.[1];
    if (nowhere) return { refused: `no registered key or passage says the approved text of ${nowhere} in every language — place the text and add its key to the case's entry in ${REGISTER}` };
    if (!record.statements?.length) { kept = true; return { written: [REGISTER] }; }
    const dir = join(caseDir(env, name), 'work', 'build');
    mkdirSync(join(dir, '..'), { recursive: true });
    readOnlyCopy(root, gitIn(root, ['rev-parse', 'HEAD']).stdout.trim(), dir);
    let checked;
    try { checked = await readStatements({ name, statements: record.statements, units: record.units, dir, ask, avoid }); }
    finally { removeTree(dir); }
    const failed = checked.statements.filter((one) => !one.holds);
    if (failed.length) return { failed };
    writeReceipt(root, name, { approval: record.approval, checked, now: now() });
    kept = true;
    return { written: [receiptPath(name), REGISTER], by: checked.by };
  } finally {
    if (!kept) writeFileSync(join(root, REGISTER), register);
  }
}
