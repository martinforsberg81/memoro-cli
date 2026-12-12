/**
 * Text that `mc backup`'s secret scan lets through.
 *
 * The scan stops a push when a commit it would send adds a line that looks
 * like a credential (src/mc/backup.js, SECRET_PATTERNS). When the match is not
 * one — an example in a document, a test fixture — it is allowed here: the
 * path as the repository has it (`mc/programs/…` for the records, the file's
 * path in its repository with `repo` set for an unpublished branch), the
 * pattern's name, and why. `*` in a path matches any run of characters.
 *
 * Every entry is read by a reviewer: a reason that does not say why the text
 * is no credential is no reason.
 */
export const BACKUP_ALLOW = Object.freeze([
  {
    path: 'mc/archive/programs/mc-server/goals/.archive/codex-app-server-sessions/LOG.md',
    pattern: 'credential-assignment',
    reason: 'OPENAI_API_KEY=sk-fake-live-check is a fake sentinel the live check seeded to prove the key is scrubbed; no provider issued it',
  },
]);
