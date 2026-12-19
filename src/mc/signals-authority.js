/** The signals pass has a read allow-list, not the interactive desk's authority. */
export function signalsRefusal(argv, env = process.env) {
  if (env.MC_MARTIN_PASS !== 'signals') return null;
  const [verb, sub, id, action] = argv;
  const allowed =
    (verb === 'goal' && ['list', 'show', 'areas'].includes(sub))
    || (verb === 'programs' && ['list', 'show'].includes(sub))
    || (verb === 'proposals' && (sub === undefined || sub === '--json'))
    || verb === 'decisions'
    || (verb === 'hook' && ['session-start', 'pre-tool', 'stop'].includes(sub))
    || (verb === 'martin' && (
      ['get', 'brief', 'items', 'horizons', 'lessons', 'propose'].includes(sub)
      || (sub === 'item' && id && action === undefined)
      || (sub === 'ceiling' && id === undefined)
    ));
  const named = ['goal', 'programs', 'martin'].includes(verb) && sub ? `${verb} ${sub}` : verb || 'mc';
  return allowed ? null : `mc: ${named} is the interactive desk's — the signals pass leaves it for Martin\n`;
}
