/** Read the rules in the legal system of record, at the same ref as legal cases. */
import { gitIn, isTextPosition, memoroRef, memoroRepo } from './legal-session.js';

const ROOT = 'docs/legal/positions/';
const FIELDS = ['Rule', 'Applies', 'Asks', 'State', 'Due', 'Decided', 'Tried'];
const GROUPS = [
  ['Asks for something', ['not met', 'not settled']],
  ['Decided not to', ['decided not to']],
  ['Met', ['met']],
  ['Does not apply', ['not needed']],
];

export function rulePage(slug, text) {
  const lines = text.trimEnd().split('\n');
  const invalid = (why) => { throw new Error(`${slug}: ${why}`); };
  if (!/^# \S/u.test(lines[0]) || lines[1] !== '' || lines.length !== FIELDS.length + 2) invalid('expected a heading and seven rule lines');
  const fields = Object.fromEntries(FIELDS.map((field, i) => {
    const prefix = `- ${field}: `;
    const line = lines[i + 2];
    if (!line.startsWith(prefix) || !line.slice(prefix.length).trim()) invalid(`missing ${field}`);
    return [field.toLowerCase(), line.slice(prefix.length)];
  }));
  const [state, ...detail] = fields.state.split(' — ');
  if (!GROUPS.some(([, states]) => states.includes(state))) invalid(`unknown state ${state}`);
  return { ...fields, slug, text, state, detail: detail.join(' — ') };
}

/** Resolve a ref once; do not read a moving checkout or copy the whole repository. */
export function readRules(env) {
  const repo = memoroRepo(env)?.checkout;
  if (!repo) throw new Error('memoro has no checkout here');
  const git = (...args) => {
    const result = gitIn(repo, args);
    if (!result.ok) throw new Error(result.stderr.trim() || `git ${args[0]} failed`);
    return result.stdout;
  };
  const head = git('rev-parse', '--verify', `${memoroRef(env)}^{commit}`).trim();
  const files = git('ls-tree', '-r', '--name-only', '-z', head, '--', ROOT).split('\0').filter((file) => file.endsWith('.md'));
  return files.sort().flatMap((file) => {
    const text = git('show', `${head}:${file}`);
    return isTextPosition(text) ? [] : [rulePage(file.slice(ROOT.length, -3), text)];
  });
}

export function ruleList(pages) {
  if (!pages.length) return 'mc: no rules have been tried\n';
  const nameWidth = Math.max(...pages.map(({ slug }) => slug.length)) + 3;
  const row = (page) => {
    const name = `  ${page.slug.padEnd(nameWidth)}`;
    if (page.state === 'decided not to') return `${name}${page.decided} — ${page.detail}`;
    if (page.state === 'met' || page.state === 'not needed') return `${name}${page.detail}`;
    return `${name}${page.state.padEnd(15)}${page.due.padEnd(15)}${page.detail}`;
  };
  return GROUPS.flatMap(([heading, states]) => {
    const matching = pages.filter(({ state }) => states.includes(state));
    return matching.length ? [heading, ...matching.map(row)] : [];
  }).join('\n') + '\n';
}
