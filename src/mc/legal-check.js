/**
 * Whether the statements a legal text was approved with hold in memoro's code: one reading by a separate session, asked
 * for when the approved words are to be placed and the code has changed since the case's own reading (`legal-publish.js`).
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const approvalPath = (name) => `docs/legal/approvals/${name}.md`;

/** Why a statement cannot rest on the file, or null. A language file or a document changes without the app doing so. */
export function fileProblem(file) {
  if (typeof file !== 'string' || !file || file.startsWith('/') || file.split('/').includes('..')) return `${file} is no file in memoro`;
  return /^(?:public\/lang|docs)\//u.test(file) ? `${file} is a language file or a document, not code` : null;
}

/** The hash of a file, or null when the file is not there. */
export function fileHash(root, file) {
  let content;
  try { content = readFileSync(join(root, file), 'utf8'); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  return createHash('sha256').update(content).digest('hex');
}

/**
 * One reading of the code in `dir` by a separate session: does each statement hold, and which files make it so.
 * `avoid` is the tool the text was written in, passed by while another can run.
 */
export async function readStatements({ name, statements, units = [], dir, ask, avoid = null }) {
  const listed = statements.map(({ id, statement, files }) => ({ id, statement, files: Array.isArray(files) ? files : Object.keys(files ?? {}) }));
  const { answer } = await ask({ name, step: 'check', cls: 'review', avoid, prompt: { dir, text: [
    'STEP: check',
    `These statements were approved with a text memoro me shows about a permission or about its users' data. The build is copied, read-only, at ${dir}. For each statement, find in the code what makes it true and judge whether it holds as the code stands. It holds only when the code does what it says on every path a user can take; one the code does not yet carry out does not hold. Name under "files" the source files whose behaviour makes it true: the smallest set, never a language file or a document.`,
    '', 'Answer with one JSON object in a ```json block: { "statements": [ { "id": "S1", "holds": true | false, "files": [ "src/…" ], "why": "where it is done, or what the code does instead" } ] }', '',
    '## The statements', '', JSON.stringify(listed, null, 1), '',
    '## The approved text', '', JSON.stringify(units.map((unit) => unit['en-US']), null, 1), '',
  ].join('\n') } });
  const results = new Map((Array.isArray(answer.statements) ? answer.statements : []).map((one) => [one?.id, one]));
  return {
    statements: listed.map(({ id }) => {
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
      return { id, holds: result.holds };
    }),
  };
}
