/**
 * What a session in the cloud may have this server run, and what it may write beside its goal.
 *
 * The list is closed: a verb that is not here is refused before anything is started. What is allowed still meets the
 * verb's own rules for the session's role (`mc goal` refuses a build that would send itself to merge, and so on); this
 * only decides which questions reach it, and that a write names no other goal.
 */
const GOAL_READS = new Set(['show', 'list', 'areas']);
/** `pr` is not here: `mc publish` records the session's own pull request, and one it names itself would be queued with the goal. */
const GOAL_WRITES = new Set(['log', 'stage', 'blocked', 'ready', 'defect', 'criterion', 'evidence', 'item', 'set', 'obligation', 'document']);
const GOAL_ID = /^[a-z0-9][a-z0-9-]*\/[a-z0-9][a-z0-9-]*$/u;
/** The roles whose verdict is the merge itself; for every other role the merger is not reachable from the cloud. */
const MERGE_ROLES = new Set(['review-session:goal', 'mend-session']);

/** The verbs the cloud's mc sends here instead of running them itself. */
export const FORWARDED = new Set(['goal', 'ask', 'publish', 'prs', 'martin', 'programs', 'proposals']);

/** Every goal the arguments name: a word of its own, or what `--goal` is given. The value of any other flag is text. */
function goalsNamed(args) {
  return args.filter((arg, index) => {
    const flag = index > 0 && args[index - 1].startsWith('--') ? args[index - 1] : null;
    return flag === '--goal' || (!flag && GOAL_ID.test(arg));
  });
}

/** A document this server opens by its path: one in the goal, the order, a repository or the programmes; never another file here. */
function opensOutside(argv, root) {
  return argv.find((arg, index) => {
    if (!['--document', '--path'].includes(argv[index - 1])) return false;
    if (arg.split('/').includes('..') || arg.startsWith('~')) return true;
    return arg.startsWith('/') && !['programs', 'repos'].some((dir) => arg.startsWith(`${root}/${dir}/`));
  });
}

/** Why `argv` is not run for `record`, or null. `root` is this server's work root. */
export function cloudRefusal(argv, record, { root = '' } = {}) {
  const [verb, sub, ...rest] = argv;
  if (!FORWARDED.has(verb)) return `mc ${verb ?? ''} is not run for a session in the cloud`;
  const outside = opensOutside(argv, root);
  if (outside) return `${outside} is not a document of the goal, the programmes or a repository`;
  const at = argv.find((arg, index) => argv[index - 1] === '--at' && !/^[A-Za-z0-9][A-Za-z0-9._/~^-]*$/u.test(arg));
  if (at !== undefined) return `${at} is no revision`;
  const own = record.goal;
  const others = goalsNamed([sub ?? '', ...rest]).filter((name) => name !== own);
  if (verb === 'goal') {
    if (GOAL_READS.has(sub)) return null;
    if (!GOAL_WRITES.has(sub)) return `mc goal ${sub ?? ''} is not run for a session in the cloud`;
    if (others.length) return `this session is on ${own} and cannot change ${others[0]}`;
    const merges = (sub === 'stage' && rest.includes('merge')) || rest.some((arg, index) => arg === '--stage=merge' || (arg === 'merge' && rest[index - 1] === '--stage'));
    if (merges && !MERGE_ROLES.has(record.role)) return `${record.role} does not send a goal to merge`;
    return null;
  }
  if (verb === 'ask') return sub === 'answer' ? 'mc ask answer is the reader\'s' : others.length ? `this session is on ${own} and cannot ask for ${others[0]}` : null;
  if (verb === 'publish') {
    if (!argv.includes('--no-merge') && !MERGE_ROLES.has(record.role)) return 'from the cloud, publish with --no-merge';
    return others.length ? `this session is on ${own} and cannot publish for ${others[0]}` : null;
  }
  if (verb === 'martin') return sub === 'propose' && !others.length ? null : `mc martin ${sub ?? ''} is not run for a session in the cloud`;
  if (verb === 'programs') return ['list', 'show'].includes(sub) ? null : `mc programs ${sub ?? ''} is not run for a session in the cloud`;
  if (verb === 'proposals') return sub === undefined || sub.startsWith('--') ? null : `mc proposals ${sub} is not run for a session in the cloud`;
  return null;
}

/** The files mc itself keeps in a goal's directory: read from here, never taken from a session. */
const MC_FILES = new Set(['GOAL.json', 'LOG.md', 'ORDER-BEFORE.md']);

/** Whether a session may write `path`, relative to its goal's directory: no way out, nothing hidden, none of mc's own files, no worktree. */
export function cloudMayWrite(path, { repos = [] } = {}) {
  if (typeof path !== 'string' || !path || path.length > 300 || path.includes('\0') || path.includes('\\') || path.startsWith('/')) return false;
  const parts = path.split('/');
  if (parts.some((part) => !part || part === '..' || part.startsWith('.'))) return false;
  return !(parts.length === 1 && MC_FILES.has(path)) && !repos.includes(parts[0]);
}
