/**
 * Text that `mc backup`'s secret scan lets through.
 *
 * The scan stops a push when a commit it would send adds a line that looks
 * like a credential or a remote D1 query result (src/mc/backup.js,
 * SECRET_PATTERNS). When the match is neither — an example in a document, a
 * test fixture — it is allowed here: the path as the repository has it
 * (`mc/programs/…` for the records, the file's path in its repository with
 * `repo` set for an unpublished branch), the pattern's name, and why. `*` in
 * a path matches any run of characters.
 *
 * Every entry is read by a reviewer: a reason that does not say why the text
 * is no credential and no production data is no reason.
 */
export const BACKUP_ALLOW = Object.freeze([
  {
    path: 'mc/archive/programs/mc-server/goals/.archive/codex-app-server-sessions/LOG.md',
    pattern: 'credential-assignment',
    reason: 'OPENAI_API_KEY=sk-fake-live-check is a fake sentinel the live check seeded to prove the key is scrubbed; no provider issued it',
  },
  {
    path: 'mc/programs/postgres-migration/evidence/2026-12-06-alternatives/raw/d1/docs/d1-llms-full.txt',
    pattern: 'd1-remote-result',
    reason: 'a saved copy of Cloudflare\'s public D1 documentation; the match is the example response it prints beside its sample Customers query (served_by miniflare.db), no result of a query of ours',
  },
  {
    path: 'mc/programs/postgres-migration/evidence/2026-12-06-alternatives/raw/f/docs/api_resources_d1_subresources_database_methods_query.md',
    pattern: 'd1-remote-result',
    reason: 'a saved copy of Cloudflare\'s public API reference, "Query D1 Database"; the matches are its example response bodies with placeholder values, no result of a query of ours',
  },
  {
    path: 'mc/programs/postgres-migration/evidence/2026-12-06-alternatives/raw/f/docs/api_resources_d1_subresources_database_methods_raw.md',
    pattern: 'd1-remote-result',
    reason: 'a saved copy of Cloudflare\'s public API reference, "Raw D1 Database query"; the matches are its example response bodies with placeholder values, no result of a query of ours',
  },
  {
    path: 'mc/programs/postgres-migration/evidence/2026-12-06-alternatives/raw/d1/bench/seal-and-head.json',
    pattern: 'd1-remote-result',
    reason: 'results of the 2026-12-06 bench against the throwaway databases bench-0001 and bench-0002, which held generated rows only; every result is empty or a single count, no production data',
  },
]);
