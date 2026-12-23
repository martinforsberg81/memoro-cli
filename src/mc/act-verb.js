/**
 * The words of `add`, `set`, `done` and `drop` on desk acts, the same for a programme's (`mc programs act
 * <programme>`) and a horizon's (`mc martin horizon act <slug>`): what a call takes and refuses, the change it asks
 * for and what is printed. A `kind` says what differs:
 * `{ verb, usage, isAfter, forms, missing?(sub, flags) }`.
 */
import { CONDITION_KEYS, OUTCOMES, actNames, isDay, isLatest, stoppedBy, whenWords } from './act-conditions.js';
import { actLine, openActs } from './programme-record.js';

export const ACT_FLAGS = Object.freeze({
  strictValues: ['--text', '--evidence', '--reason', '--days', '--latest', '--good', '--outcome', '--to', '--again'],
  repeatable: ['--after'],
});

/** The usage line of `command`, whose `--after` takes `after`. */
export const actUsage = (command, after) => `use ${command} [add --text "<what the desk does>" | set <n> | done <n> --evidence "<where the receipts are>" [--outcome holds|fails|unclear] | drop <n> --reason "<why>"] — done --outcome fails takes --to <proposal or programme>, unclear --again <YYYY-MM-DD> and may take --latest; add and set take --after ${after} (more than once), --days <n>, --latest <n>d|<YYYY-MM-DD> and --good "<what result counts as good>"`;

const CONDITION_FLAGS = CONDITION_KEYS.map((key) => `--${key}`);

/** What the condition flags of `add` and `set` refuse: a form that is not one. */
function conditionFlagsCheck({ after, days, latest, good }, { isAfter, forms }) {
  const wrong = after.find((value) => !isAfter(value));
  if (wrong !== undefined) return `--after takes ${forms}, not "${wrong}"`;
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

/** What a call refuses after the scan: a malformed call, an option missing or one that does not belong to the subverb. */
export function actCheck({ sub, number, flags }, kind) {
  const conditions = CONDITION_KEYS.filter((flag) => (flag === 'after' ? flags.after.length : flags[flag] !== null));
  const given = [...['text', 'evidence', 'reason', 'outcome', 'to', 'again'].filter((flag) => flags[flag] !== null), ...conditions];
  if (sub === undefined) return given.length ? kind.usage : null;
  const takes = { add: ['text', ...CONDITION_KEYS], set: CONDITION_KEYS, done: ['evidence', 'outcome', 'to', 'again', 'latest'], drop: ['reason'] }[sub];
  if (!takes) return `${kind.verb} has no ${sub} — ${kind.usage}`;
  if (sub === 'add' ? number !== undefined : !/^[1-9]\d{0,5}$/u.test(number ?? '')) return kind.usage;
  if (given.some((flag) => !takes.includes(flag))) return `${kind.verb} ${sub} takes ${sub === 'drop' ? '--reason only' : takes.map((flag) => `--${flag}`).join(', ')}`;
  const conditionCheck = () => kind.missing?.(sub, flags) ?? conditionFlagsCheck(flags, kind);
  if (sub === 'set') return conditions.length ? conditionCheck() : `${kind.verb} set needs at least one of ${CONDITION_FLAGS.join(', ')}`;
  const wants = takes[0];
  if (!actLine(flags[wants]?.trim() ?? '')) return `${kind.verb} ${sub} needs --${wants} "<one line>"${sub === 'done' ? ' — where the receipts of the act are' : sub === 'drop' ? ' — why it is not done' : ''}`;
  return sub === 'add' ? conditionCheck() : sub === 'done' ? outcomeFlagsCheck(flags) : null;
}

/** The change a checked call asks for (`changedActs`); where a failed result went (`to`) is the caller's to add. */
export function actChange(sub, number, flags) {
  const when = {
    ...(flags.after.length ? { after: flags.after } : {}),
    ...(flags.days === null ? {} : { days: Number(flags.days) }),
    ...(flags.latest === null ? {} : { latest: flags.latest }),
    ...(flags.good === null ? {} : { good: flags.good.trim() }),
  };
  if (sub === 'add') return { add: flags.text.trim(), when };
  if (sub === 'set') return { set: Number(number), when };
  if (sub === 'drop') return { drop: Number(number), reason: flags.reason.trim() };
  return {
    done: Number(number), evidence: flags.evidence.trim(), outcome: flags.outcome ?? undefined,
    again: flags.again ?? undefined, latest: flags.latest ?? undefined,
  };
}

/**
 * What a change prints: the number of an added act, else `<name> · desk act <n> <what it is now>`, and after a failed
 * result each open act of `acts` that it stops.
 */
export function actAnswer({ sub, flags, act, acts, name, command }) {
  if (sub === 'add') return `${act.n}\n`;
  const said = sub === 'set' ? 'set'
    : flags.outcome === 'unclear' ? `open · again ${act.unclear.again}`
      : `${act.state}${act.outcome === undefined ? '' : ` · ${act.outcome}`}`;
  const stopped = act.outcome !== 'fails' ? [] : openActs({ acts }).filter((one) => stoppedBy(one, acts).includes(act.n));
  return [`mc: ${name} · desk act ${act.n} ${said}\n`,
    ...stopped.map((one) => `mc: act ${one.n} is stopped, it waits for act ${act.n} — ${command} set ${one.n} or drop ${one.n}\n`)].join('');
}

/**
 * The listed acts. One that says when it is due (`after`, `days`, `latest`, `good`, or an unclear result's new day)
 * has that before its text; one that says none of it reads as it always did. A stopped act has what stopped it there.
 */
export function actLines(acts, { horizon = false } = {}) {
  return acts.map((act) => {
    const failed = stoppedBy(act, acts);
    const when = failed.length ? `stopped: ${actNames(failed)} failed` : whenWords(act, { horizon });
    const head = when ? `${act.n} · ${act.state} · ${when} — ` : `${act.n}. ${act.state.padEnd(7)} `;
    const good = act.good === undefined ? '' : ` — good: ${act.good}`;
    const looked = act.unclear ? ` — unclear ${act.unclear.at.slice(0, 10)}: ${act.unclear.evidence}` : '';
    const found = act.outcome === undefined ? '' : ` — ${act.outcome}${act.to === undefined ? '' : `, to ${act.to}`}`;
    const closed = act.state === 'done' ? `${found} — evidence: ${act.evidence}` : act.state === 'dropped' ? ` — dropped: ${act.reason}` : '';
    return `  ${head}${act.text}${good}${looked}${closed}\n`;
  }).join('');
}
