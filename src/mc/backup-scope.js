/**
 * What `mc backup` copies into mc-state, and what it leaves out: one table.
 *
 * Every top-level entry of the work root (`~/mc`), of `~/mc/martin`, of
 * `~/mc/runner` and of the mc home (`~/.memoro/mc`) has a disposition here
 * with its reason. `copy` goes to the repository, under the filters below;
 * `leave` is never read; `table` is a directory classified by its own table.
 * An entry this table does not name is not copied, and the run line and
 * `mc backup status` name it, so a new kind of record is a decision here
 * rather than a silent gain or loss.
 *
 * Inside a copied entry the files are text records. A binary file is copied
 * only where the entry names pictures (programme designs and horizons), and
 * no file over 50 MB is copied anywhere. A directory holding `.git` is a
 * worktree or checkout and is never entered; `node_modules`, `.wrangler` and
 * `shots/` are rebuildable or captures and are skipped wherever they are.
 */

import { closeSync, constants, openSync, readSync } from 'node:fs';
import { REPO_NAMES } from './repos.js';

/** No file over this size is copied: GitHub refuses files over 100 MB, and nothing this large is a record. */
export const SIZE_LIMIT_BYTES = 50 * 1024 * 1024;
export const BINARY_PROBE_BYTES = 8000;

/** The shared backup/tidy binary test; never follow a replaced path to a link or block on a FIFO. */
export function isBackupBinary(path) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const probe = Buffer.alloc(BINARY_PROBE_BYTES);
    const read = readSync(fd, probe, 0, probe.length, 0);
    return probe.subarray(0, read).includes(0);
  } finally { closeSync(fd); }
}

/**
 * A goal's code sits at `goals/<goal>/<repo>` (also under `goals/.archive/`).
 * A directory there named after a code repository, or after one with a suffix
 * (`memoro.incomplete-20261106`), is a copy of that code even when its `.git`
 * is gone: archiving leaves such copies, and their test fixtures read as keys.
 * The code is on GitHub and unpublished branches go as refs/unpublished/.
 */
export function isGoalCodeCopy(rel) {
  const parts = rel.split('/');
  const name = parts.at(-1);
  if (!REPO_NAMES.some((repo) => name === repo || name.startsWith(`${repo}.`))) return false;
  const goals = parts.at(-3) === 'goals' ? -3 : parts.at(-4) === 'goals' && parts.at(-3) === '.archive' ? -4 : 0;
  return goals !== 0;
}

/** Directory names never entered inside a copied entry. */
export const SKIPPED_DIRECTORIES = Object.freeze(['node_modules', '.wrangler', 'shots']);

/** File names that are runtime state wherever they are: locks and leases. */
export const RUNTIME_FILE = /(?:\.lock|\.lease|\.pid)$|^(?:WAKE|QUEUED|LOCK)$/u;

/** The extensions a picture has, the only binary files copied, and only where an entry names pictures. */
export const PICTURE_EXTENSIONS = Object.freeze(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'avif']);

/**
 * Files inside copied entries that hold live tokens. They are left out by
 * name; cleaning them is the memoro/trust proposal of 2026-12-11, not this table's.
 */
export const EXCLUDED_FILES = Object.freeze([
  { root: 'mc', path: 'archive/programs/network/goals/.archive/exploration-cost-budget/evidence/production-head-41d4fb9d60.json', reason: 'holds a production token (inventory 2026-12-11)' },
  { root: 'mc', path: 'archive/programs/network/goals/.archive/exploration-cost-budget/evidence/production-origin-main-e59ef8e4b7.json', reason: 'holds a production token (inventory 2026-12-11)' },
  { root: 'mc', path: 'archive/programs/language-teacher-at-level/evidence/2026-12-01-teacher-baseline/transcripts/grammar-run3.json', reason: 'holds a GitHub token (inventory 2026-12-11)' },
]);

const copy = (reason, extra = {}) => ({ disposition: 'copy', reason, ...extra });
const leave = (reason) => ({ disposition: 'leave', reason });
const table = (reason) => ({ disposition: 'table', reason });

const REBUILDABLE = 'rebuildable';
const RUNTIME = 'runtime state, not restored as it stands';

/**
 * The roots, each with its directory in the repository and its entries. A
 * name with `*` matches any run of characters within the entry name.
 */
export const BACKUP_SCOPE = Object.freeze({
  mc: {
    title: 'the work root (~/mc)',
    entries: {
      programs: copy('programmes: READMEs, goals, logs, designs, evidence text', { pictures: ['*/designs/'] }),
      archive: copy('archived programmes and goals'),
      areas: copy('area information and area proposals'),
      i18n: copy('the register of languages and markets (mc i18n)'),
      proposals: copy('proposals not yet in an area'),
      brief: copy('the briefs'),
      pm: copy('planning notes'),
      helper: copy('the helper\'s records'),
      manager: copy('manager notes'),
      'queue.md': copy('the queue'),
      martin: table('the desk: classified by its own table'),
      runner: table('the runner: classified by its own table'),
      work: leave(`goal worktrees, ${REBUILDABLE}`),
      repos: leave('code repositories: on GitHub; their unpublished branches go as refs/unpublished/'),
      self: leave(`mc's own checkout, ${REBUILDABLE}`),
      gate: leave(`gate checkouts, ${REBUILDABLE}`),
      'gate-cache': leave(`gate cache, ${REBUILDABLE}`),
      node_modules: leave(REBUILDABLE),
      'package.json': leave(`the work root's dependency install, ${REBUILDABLE}`),
      'package-lock.json': leave(`the work root's dependency install, ${REBUILDABLE}`),
      bin: leave(REBUILDABLE),
      npm: leave(REBUILDABLE),
      step: leave(`legacy step areas, ${REBUILDABLE}`),
      plan: leave('legacy plan area of layout 1, empty since layout 2'),
      status: leave(RUNTIME),
      intake: leave('the helper inbox: a queue, drained into records'),
      restricted: leave('restricted data: never leaves this computer'),
      'queue.md.bak-*': leave('a one-off copy of queue.md'),
    },
  },
  martin: {
    title: '~/mc/martin',
    parent: 'mc',
    entries: {
      items: copy('desk items'),
      lessons: copy('lessons'),
      horizons: copy('horizons and their pictures', { pictures: [''] }),
      designs: copy('designs and their pictures', { pictures: [''] }),
      'design-work': copy('design work text; its binary files stay'),
      'handoff-*.md': copy('handoffs'),
      work: leave(`desk worktrees, ${REBUILDABLE}`),
      'last-open.json': leave(RUNTIME),
    },
  },
  runner: {
    title: '~/mc/runner',
    parent: 'mc',
    entries: {
      'programme-turn': copy('programme turn records'),
      'archive-turn': copy('archive turn records'),
      'deploy-releases': copy('deploy release records'),
      'manager-turn': copy('manager turn records'),
      'layout.json': copy('the work root layout'),
      'models.json': copy('the model lists'),
      'billing.json': copy('the billing settings'),
      'learning.json': copy('the learning settings'),
      log: leave('session transcripts: never backed up'),
      scratch: leave(`session scratch, ${REBUILDABLE}`),
      deps: leave(REBUILDABLE),
      work: leave(REBUILDABLE),
      step: leave(REBUILDABLE),
      'gate-output': leave(REBUILDABLE),
      tidy: leave(REBUILDABLE),
      'too-slow': leave(REBUILDABLE),
      'gate-base': leave(REBUILDABLE),
      images: leave(`generated images in flight, ${REBUILDABLE}`),
      'runner.json': leave(RUNTIME),
      'merges.json': leave(RUNTIME),
      'waiting.json': leave(RUNTIME),
      'held.json': leave(RUNTIME),
      'unmergeable.json': leave(RUNTIME),
      'version.json': leave(RUNTIME),
      'prs.json': leave(`${RUNTIME}: a cache of GitHub`),
      'desk-cost.json': leave(`${RUNTIME}: a cache`),
      'billing-state.json': leave(RUNTIME),
      'model-capacity.json': leave(RUNTIME),
      'check-red.json': leave(RUNTIME),
      'current-memoro-cli.json': leave(RUNTIME),
      'deploy-check.json': leave(RUNTIME),
      'evaluations.json': leave(RUNTIME),
      'deploy-mend.json': leave(RUNTIME),
      'deploy-prepare.json': leave(RUNTIME),
      'production-branch.json': leave(RUNTIME),
      'deploy-release.json': leave(RUNTIME),
      'deploy-standing.json': leave(RUNTIME),
      'disk-pressure.json': leave(RUNTIME),
      'disk-pressure-events.json': leave(RUNTIME),
      'cleanup.json': leave(RUNTIME),
      'deploy-mend': leave(RUNTIME),
      'deploy-prepare': leave(RUNTIME),
      'main-mend': leave(RUNTIME),
      'merge-red': leave(RUNTIME),
      ask: leave(RUNTIME),
      'claude-background': leave(RUNTIME),
      'codex-sessions': leave(RUNTIME),
      foreground: leave(RUNTIME),
      'interactive-requests': leave(RUNTIME),
      'session-entrance': leave(`${RUNTIME}: locks`),
      'lifecycle.lock': leave(`${RUNTIME}: a lock`),
      'register.lock': leave(`${RUNTIME}: a lock`),
      'cleanup.lock': leave(`${RUNTIME}: a lock`),
      WAKE: leave(RUNTIME),
      QUEUED: leave(RUNTIME),
    },
  },
  'mc-home': {
    title: 'the mc home (~/.memoro/mc)',
    entries: {
      jev: copy('jev\'s decisions'),
      keys: copy('the key runs ledger'),
      'lanes.json': copy('the lane setting'),
      deps: copy('dependency readings'),
      'gate-rounds.jsonl': copy('the gate rounds ledger'),
      backup: leave('the backup\'s own clone of mc-state'),
      'backup.lock': leave(`${RUNTIME}: the backup's lock`),
      'backup-status.json': leave(`${RUNTIME}: the backup's last run`),
      'restored-from.json': leave('the restore\'s record: its homes go to the repository as ORIGIN-HOME'),
      shots: leave(REBUILDABLE),
      selection: leave(REBUILDABLE),
      'gate-evidence': leave(REBUILDABLE),
      'gate-greens.jsonl': leave(REBUILDABLE),
      'gate-output': leave(REBUILDABLE),
      deploy: leave(REBUILDABLE),
      build: leave(REBUILDABLE),
      'test-times': leave(REBUILDABLE),
      nightly: leave(REBUILDABLE),
      logs: leave(`${RUNTIME}: the rotating operations log`),
      'main-red': leave(RUNTIME),
      'repo-leases': leave(`${RUNTIME}: leases`),
      'dev-queue.json': leave(RUNTIME),
      'dev-servers': leave(RUNTIME),
      docker: leave(RUNTIME),
      'full-runs.json': leave(RUNTIME),
      'sweep-claims.json': leave(RUNTIME),
      'test-instructions': leave(RUNTIME),
      runner: leave(RUNTIME),
      'runtime-secret-names': leave(`${RUNTIME}: names of secrets`),
      'data-rights-cases': leave('personal data cases: never leave this computer'),
    },
  },
});

/** Where each root's copy lives in the repository. */
export const REPOSITORY_DIRECTORY = Object.freeze({ mc: 'mc', martin: 'mc/martin', runner: 'mc/runner', 'mc-home': 'memoro-mc' });

const nameMatches = (pattern, name) => (pattern.includes('*')
  ? new RegExp(`^${pattern.split('*').map((part) => part.replace(/[.+?^${}()|[\]\\]/gu, '\\$&')).join('.*')}$`, 'u').test(name)
  : pattern === name);

/** The table's line for one top-level entry of a root, or null when it names none. */
export function dispositionOf(root, name) {
  const entries = BACKUP_SCOPE[root].entries;
  if (Object.hasOwn(entries, name)) return { name, ...entries[name] };
  for (const [pattern, line] of Object.entries(entries)) if (pattern.includes('*') && nameMatches(pattern, name)) return { name: pattern, ...line };
  return null;
}

/** Whether a path inside a copied entry is a picture position: under a `pictures` prefix of that entry. */
export function picturesAllowed(line, relInEntry) {
  return (line.pictures ?? []).some((prefix) => {
    if (prefix === '') return true;
    const parts = prefix.replace(/\/$/u, '').split('/');
    const segments = relInEntry.split('/');
    return segments.length > parts.length && parts.every((part, index) => nameMatches(part, segments[index]));
  });
}

/** Whether a file at `rel` of `root` is one of the excluded token files. */
export function excludedFile(root, rel) {
  return EXCLUDED_FILES.some((file) => file.root === root && file.path === rel);
}
