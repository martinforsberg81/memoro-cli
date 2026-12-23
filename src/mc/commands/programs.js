/**
 * `mc programs` — the programmes mc knows, every one of them.
 *
 *   mc programs list [--json]    one line per programme, sorted by name
 *   mc programs priority <programme>... --set <n>    prefer work within a stage
 *   mc programs create <programme> --end "…" [--horizon <slug> | --area <repo>/<id>] [--purpose "…"] [--from-proposal <path>]    a new programme with its record
 *   mc programs record <programme> --end "…" [--horizon <slug>]    the record of an existing one
 *   mc programs state <programme> draft|ready [--no-acts]    set draft or ready (interactive Martin only); ready writes the order the parts give into the record and releases the desk's holds on its unfinished goals; ready asks for the desk acts first
 *   mc programs act <programme> [add --text "…" | set <n> | done <n> --evidence "…" | drop <n> --reason "…"]    the desk acts after the build that hold the archive; add and set take what an act waits for (--after, --days, --latest, --good), done what was found (--outcome holds|fails|unclear, --to, --again, --latest)
 *   mc programs review <programme>    one independent advisory reading of the current document
 *   mc programs after <programme> <phase> <phase>… | --none    what a phase of a stated programme waits for
 *   mc programs show <programme> [--json]    one programme's record
 *   mc programs archive <programme>    a programme that is over, off main and off this machine (a person, or Martin at the desk)
 *
 * The page draws only the programmes with work on them and folds the dormant
 * ones — no goal — into one line that points here. This is the
 * whole list, read from the same sources and through the same collector
 * (`readProgrammes`, page-collect.js), so a programme is active or dormant
 * here exactly when it is on the page. `mc programs` alone prints the usage.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { areasHome } from '../area-proposals.js';
import { CONDITION_KEYS, OUTCOMES, actNames, isAfter, isDay, isLatest, stoppedBy, whenWords } from '../act-conditions.js';
import { followUpDueSince } from '../follow-ups.js';
import { planAreaName, programsHome, workRoot } from '../paths.js';
import { wakeRunner } from '../run-control.js';
import { deskProposalOwner } from '../repair-draft.js';
import { readAreas } from '../areas.js';
import { run as runGit } from '../git.js';
import { repoNameOf } from '../repos.js';
import { knownRepositories, releaseWorkArea } from '../work-area.js';
import { archiveProgramme } from '../archive-programme.js';
import { defaultRepos } from '../brief-collect.js';
import { runDocsMerge } from '../docs-merge.js';
import { setProgrammePriorities, validPriority } from '../programme-priority.js';
import {
  AREA_RE, RECORD_FILE, actLine, changeActs, changePhases, changeProgrammeRecord, createProgramme, cycleOf, newRecord, openActs, openActsReason, readRecord, recordPage, recordPageTemplate, recordView, setRecordState, writeRecord,
} from '../programme-record.js';
import { GOAL_FILE, HOLD_FILE, appendEntry, listDirsOf, logStamp, parseGoal, programsGoals, readHold, readTextOrNull } from '../goals.js';
import { NAME_RE } from '../plan-schema.js';
import { reservedRoleHint, reservedRoleName } from '../roles.js';
import { normalizeSessionRole, personCommandRefusal } from '../session-role.js';
import { readProgrammes } from '../page-collect.js';
import { statusRollup } from '../page-render.js';
import { scanArgs } from './flags.js';
import { commandUsage } from '../command-help.js';
import { writeFileAtomic } from '../atomic-write.js';
import { realLock } from '../runner-lock.js';
import { programmeRepositories, programmeReviewCall } from '../programme-review.js';
import { beginRepairReview, repairReviewCall } from '../repair-review.js';
import { isDesk, releaseRepair, repairReleaseState } from '../repair-release.js';
import { setDeskRepairState } from '../repair-reconcile.js';
import { disposeRepair, REPAIR_DISPOSITIONS, stopRepair } from '../repair-stop.js';
import { countedGoals, goalParts, isDocumentationPart, partName, partSections, partsOrder, unreadablePartHeadings } from '../programme-turn.js';
import { cutFromOrder } from '../goal-parts.js';

export function usage() {
  return commandUsage('programs');
}

/** The forms the handler reads, and what it refuses after the scan (help-routes walks them). */
export const ROUTES = {
  '': { booleans: ['--json'], check: ({ flags }) => (flags.json ? 'mc programs --json needs list' : null) },
  list: { booleans: ['--json'], check: ({ positional }) => (positional.length ? `mc programs list takes no ${positional[0]}` : null) },
  priority: { strictValues: ['--set'], check: ({ positional, flags }) => (
    !positional.length ? 'mc programs priority needs at least one programme'
      : flags.set === null || !/^\d+$/u.test(flags.set) || !validPriority(Number(flags.set))
        ? 'mc programs priority needs --set <n>, a non-negative safe whole number' : null
  ) },
  create: { strictValues: ['--end', '--horizon', '--area', '--purpose', '--from-proposal'], check: (scanned) => writeCheck('create', scanned) },
  record: { strictValues: ['--end', '--horizon'], check: (scanned) => writeCheck('record', scanned) },
  state: { booleans: ['--no-acts'], check: ({ positional, flags }) => stateCheck(positional)
    ?? (flags['no-acts'] && positional[1] !== 'ready' ? '--no-acts goes with ready' : null) },
  act: { strictValues: ['--text', '--evidence', '--reason', '--days', '--latest', '--good', '--outcome', '--to', '--again'], repeatable: ['--after'], check: (scanned) => actCheck(scanned) },
  review: { check: ({ positional }) => programmeNameCheck('review', positional) },
  release: { check: ({ positional }) => programmeNameCheck('release', positional) },
  'repair-stop': { strictValues: ['--title', '--summary', '--item'], check: ({ positional, flags }) => programmeNameCheck('repair-stop', positional)
    ?? (!flags.title?.trim() || !flags.summary?.trim() ? 'mc programs repair-stop needs --title and --summary' : null) },
  disposition: { strictValues: ['--reason'], check: ({ positional, flags }) => positional.length === 2 && NAME_RE.test(positional[0])
    && REPAIR_DISPOSITIONS.includes(positional[1]) && flags.reason?.trim() ? null
    : 'use mc programs disposition <programme> decline|return|takeover --reason "<text>"' },
  after: { booleans: ['--none'], check: (scanned) => afterCheck(scanned) },
  show: { booleans: ['--json'], check: ({ positional }) => (
    positional.length !== 1 ? 'mc programs show needs one programme'
      : NAME_RE.test(positional[0]) ? null : `"${positional[0]}" is not a programme name: lower-case letters, digits and hyphens, at most 64, starting with a letter or digit`
  ) },
  archive: { check: ({ positional }) => (
    !positional.length ? 'archive which programme? mc programs archive <programme>'
      : positional.length > 1 ? `unexpected argument ${positional[1]}` : null
  ) },
  '*': { booleans: ['--json'], check: ({ positional }) => `mc programs has no ${positional[0]}` },
};

const VERBS = ['list', 'priority', 'create', 'record', 'state', 'act', 'after', 'show', 'review', 'release', 'repair-stop', 'disposition', 'archive'];

function stateCheck(positional) {
  if (positional.length !== 2) return 'mc programs state needs <programme> draft|ready';
  const [name, target] = positional;
  if (!NAME_RE.test(name)) return `"${name}" is not a programme name: lower-case letters, digits and hyphens, at most 64, starting with a letter or digit`;
  if (target !== 'draft' && target !== 'ready') return 'mc programs state needs draft or ready';
  return null;
}

const ACT_USAGE = 'use mc programs act <programme> [add --text "<what the desk does>" | set <n> | done <n> --evidence "<where the receipts are>" [--outcome holds|fails|unclear] | drop <n> --reason "<why>"] — done --outcome fails takes --to <proposal or programme>, unclear --again <YYYY-MM-DD> and may take --latest; add and set take --after deploy|deploy:part-<n>|<YYYY-MM-DD>|act:<n> (more than once), --days <n>, --latest <n>d|<YYYY-MM-DD> and --good "<what result counts as good>"';
const CONDITION_FLAGS = CONDITION_KEYS.map((key) => `--${key}`);

/** What the condition flags of `add` and `set` refuse: a form that is not one. */
function conditionFlagsCheck({ after, days, latest, good }) {
  const wrong = after.find((value) => !isAfter(value));
  if (wrong !== undefined) return `--after takes deploy, deploy:part-<n>, <YYYY-MM-DD> or act:<n>, not "${wrong}"`;
  if (days !== null && !(/^\d{1,4}$/u.test(days))) return `--days takes a whole number of days, not "${days}"`;
  if (latest !== null && !isLatest(latest)) return `--latest takes <n>d or <YYYY-MM-DD>, not "${latest}"`;
  if (good !== null && !actLine(good.trim())) return '--good needs "<one line>" — what result counts as good';
  return null;
}

/** What `done` refuses in what was found: each flag belongs to one outcome, and that outcome needs it. */
function outcomeFlagsCheck({ outcome, to, again, latest }) {
  if (outcome !== null && !OUTCOMES.includes(outcome)) return `--outcome takes ${OUTCOMES.join(', ')}, not "${outcome}"`;
  if (to !== null && outcome !== 'fails') return '--to goes with --outcome fails';
  if ((again !== null || latest !== null) && outcome !== 'unclear') return '--again and --latest go with --outcome unclear';
  if (outcome === 'fails' && !to?.trim()) return 'a result that fails needs somewhere to go — add --to <proposal or programme>';
  if (outcome === 'unclear' && again === null) return 'an unclear result needs a day to look again — add --again <YYYY-MM-DD>';
  if (again !== null && !isDay(again)) return `--again takes <YYYY-MM-DD>, not "${again}"`;
  if (latest !== null && !isLatest(latest)) return `--latest takes <n>d or <YYYY-MM-DD>, not "${latest}"`;
  return null;
}

/** What `act` refuses after the scan: a malformed call, an option missing or one that does not belong to the subverb. */
function actCheck({ positional, flags }) {
  const [name, sub, number, ...rest] = positional;
  if (name === undefined || !NAME_RE.test(name) || rest.length) return ACT_USAGE;
  const conditions = CONDITION_KEYS.filter((flag) => (flag === 'after' ? flags.after.length : flags[flag] !== null));
  const given = [...['text', 'evidence', 'reason', 'outcome', 'to', 'again'].filter((flag) => flags[flag] !== null), ...conditions];
  if (sub === undefined) return given.length ? ACT_USAGE : null;
  const takes = { add: ['text', ...CONDITION_KEYS], set: CONDITION_KEYS, done: ['evidence', 'outcome', 'to', 'again', 'latest'], drop: ['reason'] }[sub];
  if (!takes) return `mc programs act has no ${sub} — ${ACT_USAGE}`;
  if (sub === 'add' ? number !== undefined : !/^[1-9]\d{0,5}$/u.test(number ?? '')) return ACT_USAGE;
  if (given.some((flag) => !takes.includes(flag))) return `mc programs act ${sub} takes ${sub === 'drop' ? '--reason only' : takes.map((flag) => `--${flag}`).join(', ')}`;
  if (sub === 'set') return conditions.length ? conditionFlagsCheck(flags) : `mc programs act set needs at least one of ${CONDITION_FLAGS.join(', ')}`;
  const wants = takes[0];
  if (!actLine(flags[wants]?.trim() ?? '')) return `mc programs act ${sub} needs --${wants} "<one line>"${sub === 'done' ? ' — where the receipts of the act are' : sub === 'drop' ? ' — why it is not done' : ''}`;
  return sub === 'add' ? conditionFlagsCheck(flags) : sub === 'done' ? outcomeFlagsCheck(flags) : null;
}

function programmeNameCheck(verb, positional) {
  return positional.length !== 1 || !NAME_RE.test(positional[0] ?? '') ? `mc programs ${verb} needs one programme name` : null;
}

const PHASE_RE = /^[1-9]\d{0,8}$/u;

/** What `after` refuses after the scan, before it reads or writes anything: a malformed call. */
function afterCheck({ positional, flags }) {
  const [name, ...phases] = positional;
  if (name === undefined) return 'mc programs after needs a programme, the phase that waits and the phases it waits for, or --none';
  if (!NAME_RE.test(name)) return `"${name}" is not a programme name: lower-case letters, digits and hyphens, at most 64, starting with a letter or digit`;
  const [waiting, ...named] = phases;
  if (waiting === undefined) return 'mc programs after needs the phase that waits';
  for (const word of phases) if (!PHASE_RE.test(word)) return `"${word}" is not a phase — a whole number from 1`;
  if (flags.none && named.length) return 'mc programs after takes the phases it waits for or --none, not both';
  if (!flags.none && !named.length) return 'mc programs after needs the phases the phase waits for, or --none';
  if (named.includes(waiting)) return `phase ${waiting} cannot wait for itself`;
  return null;
}

/** What `create` and `record` refuse after the scan, before they read or write anything. */
function writeCheck(verb, { positional, flags }) {
  if (positional.length !== 1) return `mc programs ${verb} needs one programme name`;
  const [name] = positional;
  if (!NAME_RE.test(name)) return `"${name}" is not a programme name: lower-case letters, digits and hyphens, at most 64, starting with a letter or digit`;
  if (reservedRoleName(name)) return reservedRoleHint(name);
  if (verb === 'record' && flags.end === null && flags.horizon === null) return 'mc programs record needs --end "<a sentence saying when the programme is done>", --horizon <slug|none>, or both';
  if (verb === 'create' && flags.end === null) return `mc programs ${verb} needs --end "<a sentence saying when the programme is done>"`;
  if (flags.end !== null && !flags.end.trim()) return `mc programs ${verb} needs --end "<a sentence saying when the programme is done>"`;
  if (verb === 'record' && flags.horizon === 'none') return null;
  if (flags.horizon !== null && !NAME_RE.test(flags.horizon)) return `--horizon "${flags.horizon}" is not a slug: lower-case letters, digits and hyphens, at most 64, starting with a letter or digit`;
  if (verb === 'record') {
    for (const flag of ['area', 'purpose', 'from-proposal']) if (flags[flag] !== undefined && flags[flag] !== null) return `mc programs record takes no --${flag}; mc programs create does`;
    return null;
  }
  if (flags.area !== null && !AREA_RE.test(flags.area)) return `--area "${flags.area}" is not <repo>/<id>: a repository and an area it declares, lower-case letters, digits and hyphens`;
  if (flags.area !== null && flags.horizon !== null) return 'mc programs create takes --horizon or --area, not both: a programme serves a horizon or repairs an area';
  if (flags.purpose !== null && !flags.purpose.trim()) return 'mc programs create --purpose needs the text of What it is for';
  if (flags['from-proposal'] !== null && flags.area === null) return 'mc programs create --from-proposal needs --area <repo>/<id>: a proposal becomes an area repair';
  return null;
}

/**
 * Who writes a record, from the environment alone — `MC_ROLE` through
 * `normalizeSessionRole`, else `MC_GOAL` for a build session, else a person:
 * a person and the interactive Martin role. Every other role, including the
 * manager and any unattended role, is refused.
 */
export function recordWriter(env) {
  if (env.MC_HEADLESS === '1') {
    return { refusal: 'unattended sessions cannot create a programme or write a record' };
  }
  const role = env.MC_ROLE ? normalizeSessionRole(env.MC_ROLE) : null;
  if (!role && !env.MC_GOAL) return { by: 'person' };
  if (role === 'martin') return { by: 'martin' };
  const named = role || 'build-session:goal';
  return { refusal: `the ${named} role cannot create a programme or write a record — only Martin at the desk and a person may` };
}

/**
 * Who states what a phase waits for, from the environment alone, as the
 * record's own verbs read it: a person, the interactive Martin role and the
 * manager, the last also headless. Every other role is refused, and so is a caller with
 * `MC_GOAL` and no `MC_ROLE`.
 */
export function afterWriter(env) {
  const role = env.MC_ROLE ? normalizeSessionRole(env.MC_ROLE) : null;
  if (role === 'manager') return { by: role };
  const writer = recordWriter(env);
  if (!writer.refusal) return writer;
  if (role === 'martin') return { refusal: 'the Martin role is interactive-only; unattended sessions cannot state what a phase waits for' };
  const named = role || 'build-session:goal';
  return { refusal: `the ${named} role cannot state what a phase waits for — the manager, interactive Martin and a person may` };
}

export async function run(argv, deps = {}) {
  const stdout = deps.stdout || process.stdout;
  const stderr = deps.stderr || process.stderr;
  const [verb] = argv.filter((word) => !word.startsWith('-'));
  const route = verb === undefined ? ROUTES[''] : (ROUTES[verb] || ROUTES['*']);
  const scanned = scanArgs(VERBS.includes(verb) ? argv.filter((word, at) => at !== argv.indexOf(verb)) : argv, route);
  if (!scanned.error && verb === undefined && !scanned.flags.json) { stdout.write(usage()); return 0; }
  const error = scanned.error || route.check(scanned);
  if (error) { stderr.write(`mc: ${error}\n${usage()}`); return 2; }
  const env = deps.env || process.env;
  if (env.MC_ROLE === 'learning' && ![undefined, 'list', 'show'].includes(verb)) {
    stderr.write('mc: the learning role does not write programmes — record a repair proposal with mc learning record\n'); return 2;
  }
  if (verb === 'create' || verb === 'record') return writeVerb(verb, scanned, { ...deps, env, stdout, stderr });
  if (verb === 'state') return stateVerb(scanned, { ...deps, env, stdout, stderr });
  if (verb === 'act') return actVerb(scanned, { ...deps, env, stdout, stderr });
  if (verb === 'review') return reviewVerb(scanned, { ...deps, env, stdout, stderr });
  if (verb === 'release') return releaseVerb(scanned, { ...deps, env, stdout, stderr });
  if (verb === 'repair-stop') return stopVerb(scanned, { ...deps, env, stdout, stderr });
  if (verb === 'disposition') return dispositionVerb(scanned, { ...deps, env, stdout, stderr });
  if (verb === 'after') return afterVerb(scanned, { ...deps, env, stdout, stderr });
  if (verb === 'show') return showVerb(scanned, { env, stdout, stderr });
  if (verb === 'archive') return archiveVerb(scanned, { ...deps, env, stdout, stderr });

  const read = deps.read || (() => readProgrammes({ env }));
  const home = programsHome(env);
  const listing = programmesListing(read(), { record: (name) => {
    const dir = join(home, name);
    const result = readRecord(dir);
    const view = recordView(result);
    if (view?.repair && view.state === 'ready' && view.repair.disposition?.action !== 'decline'
        && !repairReleaseState(dir, result.record)?.release) return { ...view, needs_review: true };
    return view;
  } });
  if (verb === 'priority') {
    try {
      const result = setProgrammePriorities(scanned.positional, Number(scanned.flags.set), {
        home, known: listing.programmes.map((item) => item.name),
      });
      if (!result.ok) { stderr.write(`mc: ${result.reason}\n`); return 2; }
      for (const name of result.programmes) stdout.write(`${name}: priority ${result.priority}\n`);
      return 0;
    } catch (error) { stderr.write(`mc: could not set programme priority: ${error.message}\n`); return 1; }
  }
  if (scanned.flags.json) { stdout.write(`${JSON.stringify(listing, null, 2)}\n`); return 0; }
  stdout.write(listingText(listing));
  return 0;
}

/**
 * Every programme as one record: the page's group, reduced to the facts this
 * list says. The repositories are the tree's (`homes`, where the programme is
 * a directory) and every goal's, so a dormant programme still
 * says where it lives.
 */
export function programmesListing({ section, homes = {} }, { record = () => null } = {}) {
  const programmes = (section.programmes || []).map((group) => ({
    name: group.programme,
    priority: group.priority || 0,
    state: group.dormant ? 'dormant' : 'active',
    dormant: Boolean(group.dormant),
    repos: [...new Set([
      ...(homes[group.programme] || []),
      ...(group.goals || []).flatMap((goal) => goal.repos || []),
    ].filter(Boolean))].sort(),
    goals: (group.goals || []).length,
    statuses: Object.fromEntries(statusRollup(group.statuses)),
    record: record(group.programme),
  })).sort((a, b) => a.name.localeCompare(b.name));
  const dormant = programmes.filter((item) => item.dormant).length;
  return { active: programmes.length - dormant, dormant, programmes };
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** The last cell of a line whose programme has a record. */
function recordCell(record, name) {
  if (record.problems) return 'record invalid';
  if (record.repair && record.state === 'Martin') return `${name} · Martin`;
  if (record.needs_review) return `${name} · ready (needs review)`;
  const open = openActs(record).length;
  return `record ${record.state} · ${record.horizon ? `horizon ${record.horizon}` : 'no horizon'}${open ? ` · acts open ${open}` : ''}`;
}

/** The cells of one programme's line, in the page's words. */
function cells(item) {
  const rollup = statusRollup(item.statuses).map(([status, n]) => `${status} ${n}`).join(' · ');
  return [
    item.name,
    item.state,
    `priority ${item.priority}`,
    item.repos.join(',') || '—',
    item.goals ? `${plural(item.goals, 'goal')}${rollup ? ` · ${rollup}` : ''}` : 'no goal',
    ...(item.record ? [recordCell(item.record, item.name)] : []),
  ];
}

/**
 * One list sorted by name with a state column, rather than active first: the
 * name is what somebody arriving from the page's dormant line looks for, and
 * the column still says the verdict at a glance.
 */
export function listingText(listing) {
  const rows = listing.programmes.map(cells);
  const widths = rows.reduce((out, row) => row.map((cell, i) => Math.max(out[i] || 0, cell.length)), []);
  const lines = rows.map((row) => `  ${row.map((cell, i) => (i === row.length - 1 ? cell : cell.padEnd(widths[i]))).join('  ')}`.trimEnd());
  return `programmes — ${listing.active} active · ${listing.dormant} dormant\n${lines.map((line) => `${line}\n`).join('')}`;
}

/** `git -C <cwd> <args>` as `{ ok, stdout, stderr }`, the shape `readAreas` reads. */
function gitIn(cwd, args) {
  const r = runGit(undefined, ['-C', cwd, ...args]);
  return { ok: r.status === 0, stdout: r.stdout || '', stderr: r.stderr || '' };
}

/**
 * The proposal `--from-proposal` names, as a real path to a file directly in an area's
 * `~/mc/areas/<repo>/<area>/proposals/`, with where it is archived once ordered, or why not.
 */
function proposalIn(given, { env, flag = '--from-proposal' }) {
  let path;
  try { path = realpathSync(given); } catch { return { error: `${flag} ${given} is not a file` }; }
  if (!statSync(path).isFile()) return { error: `${flag} ${given} is not a file` };
  // A proposal is a file directly in an area's proposals folder; one under its archive/ has been decided already.
  const home = realOr(areasHome(env));
  const parts = path.startsWith(home + sep) ? path.slice(home.length + 1).split(sep) : null;
  if (parts?.length !== 4 || parts[2] !== 'proposals') return { error: `${flag} ${given} is not a proposal: it must be a file directly in an area's ${areasHome(env)}/<repo>/<area>/proposals/` };
  const archived = join(dirname(path), 'archive', basename(path));
  return { path, area: `${parts[0]}/${parts[1]}`, archived };
}

/**
 * Where `--to` says a failed result goes: the name of a programme that exists, or the real path of an area's proposal
 * (`proposalIn`), or why it is neither.
 */
function findingTarget(given, { env }) {
  if (NAME_RE.test(given)) {
    try { if (statSync(join(programsHome(env), given)).isDirectory()) return { to: given }; } catch { /* not a programme */ }
  }
  const proposal = proposalIn(given, { env, flag: '--to' });
  return proposal.error ? { error: `${proposal.error}, and no programme has that name` } : { to: proposal.path };
}

function realOr(path) {
  try { return realpathSync(path); } catch { return path; }
}

/**
 * Why `area` (`<repo>/<id>`) is not an area a known repository declares at its origin/main, or null. A repository
 * mc does not know, one whose declaration cannot be read and one that does not declare the id are all refused.
 */
function areaRefusal(area, { env, git = gitIn, known = () => knownRepositories(env) }) {
  const [repo, id] = area.split('/');
  const path = known().find((one) => repoNameOf(one) === repo);
  if (!path) return `${repo} is not a repository mc knows — ${known().map(repoNameOf).join(', ')}`;
  const read = readAreas(path, { git, repo });
  if (!read.ok) return read.reason;
  if (!read.areas.some((one) => one.id === id)) return `${repo} declares no area ${id}${read.areas.length ? ` — ${read.areas.map((one) => `${repo}/${one.id}`).join(', ')}` : ' (it declares none)'}`;
  return null;
}

/**
 * `create` and `record`: the caller is checked first; the whole request is validated before the first write.
 * Created only by a person or interactive Martin; create makes a draft.
 */
function writeVerb(verb, { positional, flags }, { env, stdout, stderr, read, canon, now = new Date(), git, known, lock = realLock }) {
  const writer = recordWriter(env);
  if (writer.refusal) { stderr.write(`mc: ${writer.refusal}\n`); return 2; }
  const [name] = positional;
  const home = programsHome(env);
  const dir = join(home, name);
  const problem = (text) => { stderr.write(`mc: ${text}\n`); return 1; };
  try {
    if (verb === 'record') {
      if (!existsSync(dir)) return problem(`no programme ${name} — ${dir} does not exist; mc programs create ${name} --end "…" makes a new one`);
      const horizon = flags.horizon === 'none' ? null : flags.horizon;
      if (existsSync(join(dir, RECORD_FILE))) {
        // A record that is there: its end and horizon are changed, every other key as it was.
        const outcome = changeProgrammeRecord(dir, (record) => ({
          ...record,
          ...(flags.end !== null ? { end: flags.end.trim() } : {}),
          ...(flags.horizon !== null ? { horizon } : {}),
        }), { root: workRoot(env), lock }, 'programme-record');
        if (!outcome.ok) return problem(`could not change ${name}'s record: ${outcome.problems.join('; ') || outcome.status}`);
        const said = [flags.end !== null ? `end "${outcome.record.end}"` : null, flags.horizon !== null ? `horizon ${outcome.record.horizon ?? 'none'}` : null].filter(Boolean).join(', ');
        stdout.write(`${name}: record ${outcome.changed ? 'changed' : 'already reads so'} — ${said}\n`);
        return 0;
      }
      if (flags.end === null) return problem(`${name} has no record — mc programs record ${name} --end "…" gives it one`);
      writeRecord(dir, newRecord({ horizon, end: flags.end.trim(), createdBy: writer.by, now }));
      stdout.write(`${name}: record written to ${join(dir, RECORD_FILE)} — state draft\n`);
      return 0;
    }
    const create = () => {
      if (flags.area !== null) {
        const refused = areaRefusal(flags.area, { env, git, known });
        if (refused) return problem(refused);
      }
      let proposal = null;
      if (flags['from-proposal'] !== null) {
        proposal = proposalIn(flags['from-proposal'], { env });
        if (proposal.error) {
          const previous = deskProposalOwner(resolve(flags['from-proposal']), env);
          if (typeof previous === 'string') { stdout.write(`source already ordered in ${previous}\n`); return 0; }
          return problem(proposal.error);
        }
        const owner = deskProposalOwner(proposal.path, env);
        if (typeof owner === 'string') { stdout.write(`source already ordered in ${owner}\n`); return 0; }
        if (owner?.ambiguous) return problem('the proposal may belong to an existing repair order; nothing was made');
        if (existsSync(proposal.archived)) return problem(`--from-proposal ${flags['from-proposal']}: ${proposal.archived} exists already — the proposal was decided once; nothing was made`);
      }
      const exists = existsSync(dir) || (read ? read() : readProgrammes({ env })).section.programmes.some((group) => group.programme === name);
      if (exists) return problem(`programme ${name} exists — mc programs record ${name} --end "…" gives a directory without a record its record, and mc programs show ${name} prints what it has`);
      const template = recordPageTemplate({ ...(canon ? { canon } : {}), area: flags.area });
      if (template === null) return problem(`could not read the programme page template (canon/tasks/references/${flags.area ? 'repair-page.md' : 'programme-document.md'}) — nothing was made`);
      const page = recordPage(template, { name, end: flags.end, horizon: flags.horizon, area: flags.area, purpose: flags.purpose, proposal: proposal?.archived ?? null });
      const record = newRecord({ horizon: flags.horizon, area: flags.area, end: flags.end.trim(), createdBy: writer.by, now, stated: true });
      mkdirSync(home, { recursive: true });
      createProgramme(dir, page, record);
      stdout.write(`${name}: programme made at ${dir} — record state ${record.state}, phases stated, page README.md to fill in; mc goal new ${name}/<goal> makes its first goal\n`);
      if (proposal) {
        // Ordered is decided: the proposal goes to its area's archive under the line that says so.
        try {
          mkdirSync(dirname(proposal.archived), { recursive: true });
          writeFileSync(proposal.archived, `Utfall: ordered in programme ${name}\n\n${readFileSync(proposal.path, 'utf8')}`, { flag: 'wx' });
          unlinkSync(proposal.path);
        } catch (error) { return problem(`${name} is made, but the proposal ${proposal.path} was not archived at ${proposal.archived}: ${error.message}`); }
        stdout.write(`${name}: the proposal is archived at ${proposal.archived} (area ${proposal.area})\n`);
      }
      return 0;
    };
    return flags['from-proposal'] === null ? create()
      : lock(workRoot(env), create, { strict: true, name: 'desk-proposal-order' });
  } catch (error) {
    if (error.code === 'EEXIST' && verb === 'record') return problem(`${name} already has a record (${join(dir, RECORD_FILE)}) — mc programs show ${name} prints it; it is not replaced`);
    if (error.code === 'EEXIST') return problem(`programme ${name} exists — mc programs record ${name} --end "…" gives a directory without a record its record, and mc programs show ${name} prints what it has`);
    return problem(`could not write ${name}: ${error.message}`);
  }
}

/** `state`: sets a programme's state to draft or ready. Interactive Martin only. */
function stateVerb({ positional, flags = {} }, { env, stdout, stderr, lock, now = new Date() }) {
  if (env.MC_ROLE !== 'martin' || env.MC_HEADLESS === '1') {
    stderr.write('mc: only Martin at the desk sets a programme state — mc martin opens the desk\n');
    return 2;
  }
  const [name, targetState] = positional;
  const home = programsHome(env);
  const dir = join(home, name);
  if (!existsSync(dir)) {
    stderr.write(`mc: no programme ${name} — ${dir} does not exist\n`);
    return 1;
  }
  const at = now instanceof Date ? now : new Date();
  try {
    const found = readRecord(dir).record;
    // A part of an order waits for the part before it unless it says it runs in parallel with it: ready writes the
    // record's dependencies from that in the same write. A repair-owned order is released by its own verbs and is not read here,
    // and a programme whose goals were written in the old form keeps the dependencies stated for its phases.
    // A goal dropped before the order's ready_at no longer counts (`countedGoals`): it is left out here too. From draft
    // that instant is now; a record that already reads ready keeps the one it has (`setRecordState`).
    const againReady = targetState === 'ready' && found?.state === 'ready' && !found.repair?.desk;
    const written = targetState === 'ready'
      ? countedGoals({ home, programme: name, list: listDirsOf, read: readTextOrNull, readyAt: againReady ? found.ready_at ?? null : at.toISOString() })
      : goalParts({ home, programme: name, list: listDirsOf, read: readTextOrNull });
    const oldForm = written.some(({ named }) => named.size > 0) && !written.some(({ goal }) => cutFromOrder(goal));
    const readsParts = targetState === 'ready' && found && !found.repair && !oldForm;
    const order = readsParts ? readTextOrNull(join(dir, 'README.md')) ?? '' : '';
    if (readsParts && refusesDocumentationParts(name, order, stderr)) return 1;
    const given = readsParts ? partsOrder(order) : null;
    const unknown = given?.outside ? unknownOutside(name, given.outside, home) : [];
    if (unknown.length) {
      for (const problem of unknown) stderr.write(`mc: ${problem}\n`);
      stderr.write(`mc: ${name} is not set ready — correct its Waits for line in README.md\n`);
      return 1;
    }
    const outcome = found?.repair?.desk
      ? setDeskRepairState(dir, targetState, env, { lock })
      : setRecordState(dir, targetState, { root: workRoot(env), lock, now: at, ...(given ? { after: given.after, outside: given.outside } : {}),
        // A desk order answers whether a desk act follows its build before it is ready; a repair-owned one is released by its own verbs.
        ...(found && !found.repair ? { acts: true, noActs: Boolean(flags['no-acts']) } : {}) });
    if (!outcome.ok) {
      for (const problem of outcome.problems.length ? outcome.problems : [`${name} has no valid record — mc programs show ${name}`]) stderr.write(`mc: ${problem}\n`);
      return 1;
    }
    stdout.write(`mc: ${name} · state ${targetState}\n`);
    if (againReady) stdout.write(`  already ready since ${outcome.record.ready_at ?? '—'} — its dependencies are rewritten; a dropped goal stays dropped (set it draft, then ready, to cut its part again)\n`);
    if (targetState === 'ready') {
      const { released, kept } = releaseDeskHolds(dir, { env, now: at });
      for (const goal of released) stdout.write(`  ${name}/${goal.name} released (held since ${goal.hold.at ?? '—'}: ${goal.hold.reason ?? '—'})\n`);
      for (const goal of kept) stdout.write(`  ${name}/${goal.name} still held by ${goal.hold.by ?? '—'} — mc goal release ${name}/${goal.name} frees it\n`);
      wakeRunner(workRoot(env));
    }
    return 0;
  } catch (error) {
    stderr.write(`mc: could not set ${name} state: ${error.message}\n`);
    return 1;
  }
}

/**
 * What an order's parts name outside it that is not there, one sentence each: its own programme, a programme with no
 * directory under `home`, and a part its order's README.md does not have. What `state ready` refuses, so a misspelt
 * name never stands as a wait that no goal can meet.
 */
function unknownOutside(name, outside, home) {
  const problems = [];
  for (const [phase, refs] of Object.entries(outside)) {
    for (const ref of refs) {
      const [programme, part] = ref.split('#');
      const at = `Part ${phase} waits for ${programme}${part ? ` part ${part}` : ''}`;
      if (programme === name) { problems.push(`${at}: its own programme — a wait inside the order is its order of parts`); continue; }
      if (!existsSync(join(home, programme))) { problems.push(`${at}: there is no programme ${programme}`); continue; }
      if (part && !partSections(readTextOrNull(join(home, programme, 'README.md')) ?? '').some(([number]) => number === Number(part))) {
        problems.push(`${at}: ${programme}'s README.md has no Part ${part}`);
      }
    }
  }
  return problems;
}

/**
 * The holds on a programme's unfinished goals when Martin sets it ready: a hold the desk (`by: martin`) placed is
 * released, with the log entry `mc goal release` writes, since setting the order ready is his word that its work
 * goes on; a creation hold and a hold by anyone else are kept and named. A finished or unreadable goal is left alone.
 */
export function releaseDeskHolds(dir, { env = {}, now = new Date(), read = readTextOrNull, write = writeFileAtomic, remove = unlinkSync } = {}) {
  const released = [];
  const kept = [];
  const goalsDir = join(dir, 'goals');
  for (const name of listDirsOf(goalsDir)) {
    const goalDir = join(goalsDir, name);
    const hold = readHold(goalDir, read);
    if (!hold) continue;
    const text = read(join(goalDir, GOAL_FILE));
    const goal = text === null ? null : parseGoal(text);
    if (!goal || goal.problems || ['done', 'dropped'].includes(goal.stage)) continue;
    if (hold.by !== 'martin' || hold.created) { kept.push({ name, hold }); continue; }
    const comment = `released: held by ${hold.by} since ${hold.at ?? '—'} (${hold.reason ?? '—'}) — the programme was set ready`;
    appendEntry({ dir: goalDir, entry: { at: logStamp(now), tool: env.MC_TOOL || 'person', model: env.MC_MODEL || null, role: 'martin', stage: goal.stage, status: goal.status, done: null, comment, next: null }, read, write });
    remove(join(goalDir, HOLD_FILE));
    released.push({ name, hold });
  }
  return { released, kept };
}

/** `show`: one programme's record, or that it has none. Any caller may read. */
function showVerb({ positional, flags }, { env, stdout, stderr }) {
  const [name] = positional;
  const dir = join(programsHome(env), name);
  if (!existsSync(dir)) { stderr.write(`mc: no programme ${name} — ${dir} does not exist\n`); return 1; }
  const found = readRecord(dir);
  const view = recordView(found);
  if (flags.json) { stdout.write(`${JSON.stringify({ name, record: view }, null, 2)}\n`); return found.status === 'invalid' ? 1 : 0; }
  if (found.status === 'none') { stdout.write(`${name} has no record — mc programs record ${name} --end "…" gives it one\n`); return 0; }
  if (found.status === 'invalid') {
    stderr.write(`mc: ${name} has an invalid record (${join(dir, RECORD_FILE)}):\n${found.problems.map((text) => `  ${text}\n`).join('')}`);
    return 1;
  }
  const { horizon, end, state, ready_at: readyAt, created, created_by: by, phases, area, acts } = found.record;
  const ready = readyAt ? `  ready at ${readyAt.slice(0, 10)} ${readyAt.slice(11, 16)}Z\n` : '';
  stdout.write(`${name}\n  horizon  ${horizon ?? 'none'}\n${area ? `  area     ${area}\n` : ''}  end      ${end}\n  state    ${state}\n${ready}  created  ${created} by ${by}\n`);
  if (phases) {
    stdout.write('  phases: stated\n');
    for (const [phase, waits] of Object.entries(phases.after ?? {})) stdout.write(`  phase ${phase} after ${phaseWords(waits)}\n`);
    for (const [phase, refs] of Object.entries(phases.outside ?? {})) stdout.write(`  phase ${phase} after ${refs.map((ref) => ref.replace('#', ' part ')).join(', ')}\n`);
  }
  if (acts) stdout.write(acts.length ? `  desk acts:\n${actLines(acts)}` : '  desk acts: none after the build\n');
  return 0;
}

/**
 * One line per desk act, as `show` and `act` print them. An act that says what it waits for, by when or what is good
 * has that before its text; one that says none of it reads as it always did. A stopped act has what stopped it there.
 */
function actLines(acts) {
  return acts.map((act) => {
    const failed = stoppedBy(act, acts);
    const when = failed.length ? `stopped: ${actNames(failed)} failed` : whenWords(act);
    const head = when ? `${act.n} · ${act.state} · ${when} — ` : `${act.n}. ${act.state.padEnd(7)} `;
    const good = act.good === undefined ? '' : ` — good: ${act.good}`;
    const looked = act.unclear ? ` — unclear ${act.unclear.at.slice(0, 10)}: ${act.unclear.evidence}` : '';
    const found = act.outcome === undefined ? '' : ` — ${act.outcome}${act.to === undefined ? '' : `, to ${act.to}`}`;
    const closed = act.state === 'done' ? `${found} — evidence: ${act.evidence}` : act.state === 'dropped' ? ` — dropped: ${act.reason}` : '';
    return `  ${head}${act.text}${good}${looked}${closed}\n`;
  }).join('');
}

/**
 * `act`: the desk acts of an order, what the desk does after the build (a production release, a purge, a migration).
 * The runner does not archive a programme while one is open. Written by a person or interactive Martin, as the record is;
 * listed by anyone.
 */
function actVerb({ positional: [name, sub, number], flags }, { env, stdout, stderr, lock, now = new Date() }) {
  const dir = join(programsHome(env), name);
  const refuse = (text, code = 1) => { stderr.write(`mc: ${text}\n`); return code; };
  if (sub !== undefined) {
    const writer = recordWriter(env);
    if (writer.refusal) return refuse(writer.refusal.replace('create a programme or write a record', 'declare or close a desk act'), 2);
  }
  if (!existsSync(dir)) return refuse(`no programme ${name} — ${dir} does not exist`);
  if (sub === undefined) {
    const found = readRecord(dir);
    if (found.status === 'none') return refuse(`${name} has no record, so it has no desk acts`);
    if (found.status === 'invalid') return refuse(`${name} has an invalid record — mc programs show ${name} says what is wrong`);
    const { acts } = found.record;
    stdout.write(acts === undefined ? `${name}: no desk act declared — mc programs act ${name} add --text "…" declares one\n`
      : acts.length ? `${name}: desk acts\n${actLines(acts)}` : `${name}: no desk act after the build\n`);
    return 0;
  }
  const when = {
    ...(flags.after.length ? { after: flags.after } : {}),
    ...(flags.days === null ? {} : { days: Number(flags.days) }),
    ...(flags.latest === null ? {} : { latest: flags.latest }),
    ...(flags.good === null ? {} : { good: flags.good.trim() }),
  };
  const change = sub === 'add' ? { add: flags.text.trim(), when }
    : sub === 'set' ? { set: Number(number), when }
      : sub === 'done' ? {
        done: Number(number), evidence: flags.evidence.trim(), outcome: flags.outcome ?? undefined,
        again: flags.again ?? undefined, latest: flags.latest ?? undefined,
      }
        : { drop: Number(number), reason: flags.reason.trim() };
  if (sub === 'done' && flags.to !== null) {
    const target = findingTarget(flags.to.trim(), { env });
    if (target.error) return refuse(target.error);
    change.to = target.to;
  }
  const dueSince = (act) => followUpDueSince({ env, programme: name, act });
  let outcome;
  try { outcome = changeActs(dir, change, { root: workRoot(env), lock, now, dueSince }); } catch (error) { return refuse(`could not change ${name}'s desk acts: ${error.message}`); }
  if (!outcome.ok) return refuse(outcome.status === 'none' ? `${name} has no record — mc programs record ${name} --end "…" gives it one` : outcome.problems.join('; ') || outcome.status, outcome.usage ? 2 : 1);
  const { act } = outcome;
  const said = sub === 'set' ? 'set'
    : flags.outcome === 'unclear' ? `open · again ${act.unclear.again}`
      : `${act.state}${act.outcome === undefined ? '' : ` · ${act.outcome}`}`;
  stdout.write(sub === 'add' ? `${act.n}\n` : `mc: ${name} · desk act ${act.n} ${said}\n`);
  if (act.outcome === 'fails') {
    for (const waiting of openActs(outcome.record).filter((one) => stoppedBy(one, outcome.record.acts).includes(act.n))) {
      stdout.write(`mc: act ${waiting.n} is stopped, it waits for act ${act.n} — mc programs act ${name} set ${waiting.n} or drop ${waiting.n}\n`);
    }
  }
  if (sub !== 'add' && !openActs(outcome.record).length) wakeRunner(workRoot(env));
  return 0;
}

const phaseWords = (phases) => `phase ${phases.join(', ')}`;

/**
 * `after`: the first phase waits for the phases after it, replacing what it
 * waited for, or for none (`--none`). The caller is checked before anything is
 * read; the whole statement is checked against the record and the programme's
 * goals before the one write, a change of `phases` in the record
 * (`changePhases`) that touches nothing else.
 */
function afterVerb({ positional, flags }, { env, stdout, stderr, read, lock }) {
  const writer = afterWriter(env);
  if (writer.refusal) { stderr.write(`mc: ${writer.refusal}\n`); return 2; }
  const [name, waitingWord, ...words] = positional;
  const waiting = Number(waitingWord);
  const named = [...new Set(words.map(Number))].sort((a, b) => a - b);
  const home = programsHome(env);
  const dir = join(home, name);
  const refuse = (text) => { stderr.write(`mc: ${text}\n`); return 1; };
  if (!existsSync(dir)) return refuse(`no programme ${name} — ${dir} does not exist`);
  const found = readRecord(dir);
  if (found.status === 'none') return refuse(`${name} has no record, so its phases run in sequence — mc goal phase orders its goals`);
  if (found.status === 'invalid') return refuse(`${name} has an invalid record — mc programs show ${name} says what is wrong; nothing is changed`);
  if (found.record.phases === undefined) return refuse(`${name}'s record does not state its phases, so they run in sequence — mc goal phase orders its goals`);
  const goals = programsGoals({ home, list: (path) => (path === home ? [name] : listDirsOf(path)), ...(read ? { read } : {}) })
    .filter((goal) => goal.programme === name && goal.problems.length === 0);
  // The manager states waits only between phases that hold goals; a person and interactive Martin write any phase,
  // and anyone may remove what a phase waits for.
  for (const phase of writer.by === 'manager' && named.length ? [waiting, ...named] : []) {
    if (!goals.some((goal) => goal.phase === phase)) return refuse(`${name} has no goal in phase ${phase} — a phase waits and is waited for only where it has a goal`);
  }
  const stated = (phases) => {
    const after = { ...(phases.after ?? {}) };
    delete after[waiting];
    if (named.length) after[waiting] = named;
    const keys = Object.keys(after).sort((a, b) => Number(a) - Number(b));
    return { ...phases, ...(keys.length || phases.after !== undefined ? { after: Object.fromEntries(keys.map((key) => [key, after[key]])) } : {}) };
  };
  const cycle = cycleOf(stated(found.record.phases).after);
  if (cycle) return refuse(`phases ${cycle.join(', ')} would wait for one another in a cycle — nothing is changed`);
  let outcome;
  try { outcome = changePhases(dir, stated, { root: workRoot(env), lock }); } catch (error) {
    return refuse(`could not change ${name}'s record: ${error.message}`);
  }
  if (!outcome.ok) return refuse(`could not change ${name}'s record: ${outcome.problems.join('; ')}`);
  stdout.write(`mc: ${name} · phase ${waiting} · ${named.length ? `after ${phaseWords(named)}` : 'waits for no phase'}\n`);
  return 0;
}

/** The names the tree's programmes have had: looser than `NAME_RE`, so an old programme can still be archived. */
const ARCHIVE_NAME = /^[A-Za-z0-9._-]{1,64}$/u;

function sh(cmd, args, { cwd } = {}) {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', maxBuffer: 64 << 20 });
  return { ok: r.status === 0, stdout: r.stdout || '', stderr: r.stderr || '' };
}

/** `git -C <cwd> <args>` with room for a whole tree's listing, as `{ ok, stdout, stderr }`. */
function gitWide(cwd, args) {
  const r = runGit(undefined, ['-C', cwd, ...args], { maxBuffer: 64 << 20 });
  return { ok: r.status === 0, stdout: r.stdout || '', stderr: r.stderr || '' };
}

/**
 * `archive`: a programme that is over, off main in both repositories and its directory released
 * (archive-programme.js). Never triggered, only typed. It opens no session, so a person may run it and Martin at
 * the desk on his word; every other session, and the headless Martin role, is refused.
 */
function archiveVerb({ positional: [programme] }, deps) {
  const { env, stdout, stderr } = deps;
  const deskArchive = env.MC_ROLE === 'martin' && env.MC_HEADLESS !== '1';
  const refusal = deskArchive ? null : personCommandRefusal('mc programs archive', { cwd: deps.cwd || process.cwd(), env });
  if (refusal) { stderr.write(`mc: ${refusal}\n`); return 1; }
  const repos = deps.repos || defaultRepos(env);
  if (!ARCHIVE_NAME.test(programme)) { stderr.write(`mc: not a valid programme name: ${programme}\n`); return 1; }
  if (reservedRoleName(programme)) { stderr.write(`mc: ${reservedRoleHint(programme)}\n`); return 1; }
  const programmeDir = join(programsHome(env), programme);
  const waiting = openActs(readRecord(programmeDir).record);
  if (waiting.length) {
    stderr.write(`mc: ${programme} is not archived — nothing was touched: ${openActsReason({ acts: waiting })}\n`);
    stderr.write(`mc: run the act, then mc programs act ${programme} done <n> --evidence "<where the receipts are>", or mc programs act ${programme} drop <n> --reason "<why>"\n`);
    return 1;
  }
  const repair = repairReleaseState(programmeDir, readRecord(programmeDir).record);
  const repairRefusal = repair?.problems?.[0] ?? (repair ? 'repair orders use ordinary runner archival after current write-back' : null);
  if (repairRefusal) { stderr.write(`mc: ${repairRefusal}\n`); return 1; }
  const areaName = planAreaName(programme, { root: workRoot(env) });
  return archiveProgramme(programme, {
    repos, env, areaName, areaPath: join(workRoot(env), areaName), stdout, stderr,
    deps: {
      git: deps.git || gitWide,
      gh: deps.gh || ((cwd, args) => sh('gh', args, { cwd })),
      docsMerge: deps.docsMerge || runDocsMerge,
      release: deps.release || releaseWorkArea,
    },
  });
}

/** Only Martin at the desk commissions a programme reading: no headless role, the manager included, and no other session. */
function reviewAuthor(env) {
  return Boolean(env.MC_ROLE) && normalizeSessionRole(env.MC_ROLE) === 'martin' && env.MC_HEADLESS !== '1';
}

function releaseVerb({ positional: [name] }, { env, stdout, stderr, lock, authorAlive }) {
  try {
    const result = releaseRepair(join(programsHome(env), name), env, { lock, alive: authorAlive });
    if (!result.ok) {
      stderr.write(`mc: ${result.problems[0] ?? `${name} is not a repair-owned programme`}\n`);
      return 1;
    }
    stdout.write(`mc: repair programme ${name} is released — the runner cuts its goals\n`);
    wakeRunner(workRoot(env));
    return 0;
  } catch (error) { stderr.write(`mc: repair release ${name}: ${error.message}\n`); return 1; }
}

function stopVerb({ positional: [name], flags }, { env, stdout, stderr, lock, authorAlive, now }) {
  try {
    const result = stopRepair(join(programsHome(env), name), env,
      { title: flags.title, summary: flags.summary, item: flags.item }, { lock, alive: authorAlive, now: now?.() });
    if (!result.ok) { stderr.write(`mc: ${result.problems[0] ?? `no valid record for ${name}`}\n`); return 1; }
    stdout.write(`mc: repair programme ${name} is at Martin (item ${result.record.repair.stop_item})\n`);
    return 0;
  } catch (error) { stderr.write(`mc: could not stop ${name}: ${error.message}\n`); return 1; }
}

function dispositionVerb({ positional: [name, action], flags }, { env, stdout, stderr, lock, now, readPr, wake = () => wakeRunner(workRoot(env)) }) {
  if (!isDesk(env)) { stderr.write('mc: only interactive Martin may dispose of a repair stop — mc martin opens the desk\n'); return 2; }
  try {
    const result = disposeRepair(join(programsHome(env), name), env,
      { action, reason: flags.reason.trim() }, { lock, now: now?.(), readPr });
    if (!result.ok) { stderr.write(`mc: ${result.problems[0] ?? `no valid record for ${name}`}\n`); return 1; }
    const words = { decline: 'declined', return: 'returned to repair', takeover: 'taken over by Martin' };
    stdout.write(`mc: ${name} — ${words[action]}\n`);
    wake();
    return 0;
  } catch (error) { stderr.write(`mc: could not dispose of ${name}: ${error.message}\n`); return 1; }
}

// The cut adds the documentation goal itself (`cutParts`): a part named Documentation would be a second one.
function refusesDocumentationParts(name, order, stderr) {
  const unreadable = unreadablePartHeadings(order);
  for (const line of unreadable) stderr.write(`mc: ${name}: "${line}" under ## Parts is not "### Part <n> — <name>" — the cut makes no goal for it; write the heading in that form\n`);
  const parts = partSections(order).filter(([, section]) => isDocumentationPart(partName(section)));
  for (const [number] of parts) stderr.write(`mc: ${name}: Part ${number} is named Documentation — the cut adds the documentation goal itself; name its pages under Order and remove the part\n`);
  return parts.length > 0 || unreadable.length > 0;
}

async function reviewVerb({ positional: [name] }, deps) {
  const { env, stdout, stderr } = deps;
  const target = { name, dir: join(programsHome(env), name) };
  const ctx = { env, stdout, stderr, read: readTextOrNull, write: writeFileAtomic, remove: unlinkSync,
    lock: deps.lock ?? realLock, now: deps.now ?? (() => new Date()), alive: deps.alive };
  const record = readRecord(target.dir, { read: ctx.read });
  const repair = record.status === 'valid' && Boolean(record.record.repair && !record.record.repair.desk);
  if (!repair && !reviewAuthor(env)) { stderr.write('mc: only Martin at the desk calls a programme reading — mc martin opens the desk\n'); return 2; }
  try {
    const reviewDeps = deps.review ?? {};
    const attempt = repair ? beginRepairReview({ target, ctx, deps: reviewDeps }) : null;
    const text = attempt ? attempt.snapshot.text : ctx.read(join(target.dir, 'README.md'));
    if (text === null) { stderr.write(`mc: ${name} has no README.md to read\n`); return 2; }
    // The same refusal as ready, before a reading is spent on an order ready would refuse.
    if (!attempt && refusesDocumentationParts(name, text, stderr)) return 1;
    const known = (deps.known ?? (() => knownRepositories(env)))().map((path) => ({ repo: repoNameOf(path), path }));
    const found = programmeRepositories(text, known);
    if (found.error) { stderr.write(`mc: ${found.error}\n`); return 2; }
    return await (attempt ? repairReviewCall({ target, ctx, repos: found.repos, ...attempt, deps: reviewDeps })
      : programmeReviewCall({ target, ctx, text, repos: found.repos, deps: reviewDeps }));
  }
  catch (error) { stderr.write(`mc: programme-review ${name}: ${error.message}\n`); return 2; }
}
