/**
 * What preparing a legal case reaches outside mc's own files for: a headless reading by a model in the role
 * `legal`, and memoro's main as a read-only copy. A test replaces both.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';

import { requireCapability, resolveLaunch } from '../adapters/index.js';
import { billingRouteNow, gatewayLaunch } from './billing-route.js';
import { caseDir, legalHome } from './legal-case.js';
import { chooseCandidate } from './model-choice.js';
import { readCapacity } from './model-capacity.js';
import { readModels } from './model-config.js';
import { runnerDir } from './paths.js';
import { profileArgs } from './portrait.js';
import { appendRun, readerWalk, realSession, walkStop } from './programme-review.js';
import { defaultRepos } from './repos.js';
import { instructionsFor, readCanonRole } from './roles.js';
import { headlessArgs, readSessionOutput, sessionAnswer, sessionFinished } from './run-plan.js';
import { scrubProviderApiKeysFromEnv } from './runtime-secrets.js';
import { withoutSessionIdentity } from './session-role.js';

export const LEGAL_ROLE = 'legal';
const STEP_LIMIT_MS = 30 * 60_000;
const SNAPSHOT_PATHS = ['src', 'public/js', 'public/lang', 'scripts', 'config', 'cap-config', 'migrations', 'tail-worker', 'docs/legal', 'docs/technical', 'package.json', 'wrangler.toml'];

/**
 * memoro here: `checkout` is mc's own worktree of it on main, which has the installed packages, and `path` what the
 * merger lands in. `MC_LEGAL_MEMORO` names another checkout for both.
 */
export function memoroRepo(env) {
  if (env.MC_LEGAL_MEMORO) return { checkout: env.MC_LEGAL_MEMORO, path: env.MC_LEGAL_MEMORO };
  const found = defaultRepos(env).find((repo) => repo.name === 'memoro');
  return found?.checkout && existsSync(found.checkout) ? { checkout: found.checkout, path: found.path } : null;
}

/** The ref the cases are read from: main, or `MC_LEGAL_REF` when they are read from another. */
export const memoroRef = (env) => env.MC_LEGAL_REF || 'origin/main';

export function gitIn(cwd, args, { timeout } = {}) {
  const done = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', maxBuffer: 1 << 28, timeout });
  return { ok: done.status === 0, stdout: done.stdout || '', stderr: done.stderr || done.error?.message || '' };
}

export function removeTree(dir) {
  spawnSync('chmod', ['-R', 'u+w', dir]);
  rmSync(dir, { recursive: true, force: true });
}

/** The repository's source at `sha` as a read-only copy in `dir`, replacing what stood there. */
export function readOnlyCopy(repo, sha, dir) {
  removeTree(dir);
  mkdirSync(dir, { recursive: true });
  const paths = SNAPSHOT_PATHS.filter((path) => gitIn(repo, ['cat-file', '-e', `${sha}:${path}`]).ok);
  const packed = spawnSync('git', ['-C', repo, 'archive', '--format=tar', sha, '--', ...paths], { maxBuffer: 1 << 29 });
  const unpacked = packed.status === 0 && spawnSync('tar', ['-xf', '-', '-C', dir], { input: packed.stdout }).status === 0;
  if (!unpacked) { removeTree(dir); throw new Error(`memoro at ${sha} could not be copied: ${String(packed.stderr || packed.error?.message || '').trim()}`); }
  if (existsSync(join(repo, 'node_modules'))) symlinkSync(join(repo, 'node_modules'), join(dir, 'node_modules'));
  spawnSync('chmod', ['-R', 'a-w', dir]);
}

/**
 * A read-only copy of memoro at the ref, one per commit, so a reading never runs in a live checkout.
 */
export function memoroSnapshot(env) {
  const repo = memoroRepo(env)?.checkout;
  if (!repo) throw new Error('memoro has no checkout here');
  gitIn(repo, ['fetch', '-q', 'origin', 'main']);
  const head = gitIn(repo, ['rev-parse', '--verify', `${memoroRef(env)}^{commit}`]);
  if (!head.ok) throw new Error(`memoro has no ${memoroRef(env)}: ${head.stderr.trim()}`);
  const sha = head.stdout.trim();
  const root = join(legalHome(env), '.snapshot');
  const dir = join(root, sha);
  if (existsSync(dir)) return { dir, repo, sha };
  const making = join(root, `.${sha}.${process.pid}`);
  readOnlyCopy(repo, sha, making);
  try { renameSync(making, dir); } catch (error) { removeTree(making); if (!existsSync(dir)) throw error; }
  for (const name of readdirSync(root)) if (/^[0-9a-f]{40}$/u.test(name) && name !== sha) removeTree(join(root, name));
  return { dir, repo, sha };
}

const textOrNull = (path) => { try { return readFileSync(path, 'utf8'); } catch { return null; } };

// The existing legal-text publisher also keeps its approved positions here.
// They are not outside-rule pages, nor are rule pages approvals of a text.
export function isTextPosition(text) {
  return /^# [^\n]+\n\n(?:Position: \S|No longer applies\. Martin decided otherwise with the case `)/u.test(text);
}

/** What a case starts from: the Privacy Policy, the Terms and the approved positions. */
export function memoroContext(env) {
  const { dir } = memoroSnapshot(env);
  const english = textOrNull(join(dir, 'public/lang/en-US.json'));
  if (english === null) throw new Error('memoro has no public/lang/en-US.json');
  const site = JSON.parse(english).site ?? {};
  let names = [];
  try { names = readdirSync(join(dir, 'docs/legal/positions')).filter((name) => name.endsWith('.md')).sort(); } catch { /* none yet */ }
  const pages = names.map((name) => ({ slug: name.slice(0, -3), text: readFileSync(join(dir, 'docs/legal/positions', name), 'utf8') }));
  return {
    dir,
    privacy: site.privacy ?? null,
    terms: site.terms ?? null,
    positions: pages.filter((page) => isTextPosition(page.text)),
    rules: pages.filter((page) => !isTextPosition(page.text)),
  };
}

/** The last fenced JSON block of an answer, or the answer when it is JSON itself. */
export function jsonAnswer(text) {
  const blocks = [...String(text).matchAll(/```(?:json)?[ \t]*\n([\s\S]*?)\n[ \t]*```/gu)];
  const body = blocks.length ? blocks.at(-1)[1] : String(text).trim();
  try {
    const value = JSON.parse(body);
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch { /* said below */ }
  throw new Error('the answer is not one JSON object');
}

/**
 * One headless reading in the role `legal`: a separate session, so a text is never read back in the conversation
 * that wrote it. `cls` is the model list it is chosen from. `avoid` names the tool the text was written in,
 * or the one that asks for a build to be checked: a reader on another tool is taken first, and one on the same
 * tool only when no other can run. A tool whose plan turns out to be spent is passed over (`spent`). Returns `{ answer, tool, model, other }`, `other` saying whether the reader
 * ran on another tool than `avoid`, and throws when no model can run or the session gave no answer.
 */
export async function askModel({ name, step, cls, prompt, avoid = null, spent = [], env, deps = {} }) {
  const now = deps.now ?? (() => new Date());
  const catalog = deps.catalog ?? readModels(env);
  const walk = (candidates) => readerWalk({
    cls, catalog: { ...catalog, [cls]: candidates }, capacity: deps.capacity ?? readCapacity({ root: runnerDir(env) }), now: now(), env,
    choose: deps.choose ?? chooseCandidate, launch: deps.launch ?? resolveLaunch, billing: deps.billingRoute ?? billingRouteNow,
  });
  const all = (catalog[cls] ?? []).filter((one) => !spent.includes(one.tool));
  const others = avoid ? all.filter((one) => one.tool !== avoid) : [];
  let walked = others.length ? walk(others) : null;
  if (!walked?.ok) walked = walk(all);
  if (!walked.ok) throw new Error(`no model can run: ${walkStop(walked)}`);
  const { candidate, launched, billing } = walked;
  const role = (deps.role ?? readCanonRole)(LEGAL_ROLE);
  if (!role?.overlay) throw new Error('the legal role is missing');
  const cwd = join(caseDir(env, name), 'work');
  mkdirSync(cwd, { recursive: true });
  const args = headlessArgs({ toolId: launched.id, adapter: launched.adapter, model: candidate.model, effort: candidate.effort,
    instructions: instructionsFor(launched.id, role.overlay), prompt: prompt.text, profileArgs, stream: false, cache: role.cache });
  const allowed = requireCapability(launched.id, 'ALLOWED_DIR');
  const at = allowed ? args.indexOf(allowed.before) : -1;
  if (at > 0 && prompt.dir) args.splice(at, 0, allowed.flag, prompt.dir);
  const spawned = gatewayLaunch({ provider: requireCapability(launched.id, 'BILLING_PROVIDER'), model: candidate.model, bin: launched.spec.bin, args, billing: billing.billing });
  const childEnv = withoutSessionIdentity(env);
  for (const key of ['MC_GOAL', 'MC_PROGRAMME', 'MC_REPO', 'MC_WORKAREA', 'MC_REVIEW_HEAD', 'MC_REVIEW_PR', 'MC_REVIEW_SEEN', 'MC_REVIEW_WRITE_BACK', 'MC_SESSION_STARTED', 'MC_SCRATCH', 'MC_PROGRAMME_REVIEW_TOKEN']) delete childEnv[key];
  Object.assign(childEnv, { MC_ROLE: LEGAL_ROLE, MC_HEADLESS: '1', MC_TOOL: candidate.tool, MC_MODEL: candidate.model });
  const started = now();
  let result;
  try { result = await (deps.session ?? realSession)({ ...spawned, cwd, env: scrubProviderApiKeysFromEnv(childEnv), timeoutMs: STEP_LIMIT_MS, group: true }); }
  catch (error) { result = { status: 1, stdout: '', stderr: error.message || String(error) }; }
  const summary = readSessionOutput({ toolId: launched.id, stdout: result.stdout || '', stderr: result.stderr || '', exitCode: result.status, timedOut: result.timedOut, now: now(), model: candidate.model });
  let answer = null;
  let problem = null;
  let unusable = false;
  if (!sessionFinished(result, summary)) {
    problem = result.timedOut ? `the ${step} reading did not end within its limit` : `the ${step} reading did not finish (${summary.note}, exit ${result.status})`;
    unusable = !summary.quota && !summary.interrupted && (result.timedOut || result.status === 0);
  }
  else { try { answer = jsonAnswer(sessionAnswer(launched.id, result.stdout)); } catch (error) { problem = `the ${step} reading: ${error.message}`; unusable = true; } }
  const row = { ...summary, ts: now().toISOString(), name: `legal:${name}`, kind: 'legal', exit: result.status ?? 1, seconds: Math.round((now().getTime() - started.getTime()) / 1000),
    pr: '-', note: problem ?? step, model: candidate.model, cls, tool: candidate.tool, effort: candidate.effort, billing: billing.billing };
  try { (deps.logRun ?? ((one) => appendRun(one, env)))(row); } catch { /* the reading stands; the ledger row is lost */ }
  // A plan can turn out to be spent only when it is asked: the next tool then reads instead.
  if (problem && summary.note === 'quota' && all.some((one) => one.tool !== candidate.tool)) {
    return askModel({ name, step, cls, prompt, avoid, spent: [...spent, candidate.tool], env, deps });
  }
  if (problem) throw Object.assign(new Error(problem), { code: unusable ? 'LEGAL_UNUSABLE' : 'LEGAL_UNAVAILABLE' });
  return { answer, tool: candidate.tool, model: candidate.model, other: avoid ? candidate.tool !== avoid : null };
}

/** The languages a legal text is translated to, from its English. */
export const TRANSLATED = ['sv-SE', 'da-DK', 'de-DE'];

/** Every language a legal text stands in, its English original first. */
export const LEGAL_LOCALES = ['en-US', ...TRANSLATED];

const FENCE = 'Answer with one JSON object in a ```json block, in exactly this shape:';

/**
 * The translation of a case's units: one session translates, and one more reads the translation against the English
 * and mends it, on another tool when one can run. Both are the ordinary readings of `askModel`. Returns
 * `{ translations, translationModel, reviewModel, changes }`, and throws when a session gives no answer.
 */
export async function translateUnits({ name, units, env, deps = {} }) {
  const ask = deps.ask ?? ((call) => askModel({ ...call, env, deps }));
  const { dir } = (deps.snapshot ?? memoroSnapshot)(env);
  const ground = `memoro me's source stands read-only in ${dir}. Read docs/technical/translating.md there first, and docs/technical/translating-german.md for German. The app's legal documents stand under site.terms, site.privacy and site.subprocessors in public/lang/<language>.json: use the words they use for the same thing.`;
  const rules = 'A translation says exactly what its English says, neither more nor less, sentence by sentence, with every tag and name as it stands. A unit with "previous" is a change of a text the app shows: a sentence the English left alone keeps its translation word for word, and only what the English changed is changed.';
  const given = JSON.stringify(units, null, 2);
  const shape = JSON.stringify({ translations: Object.fromEntries(TRANSLATED.map((locale) => [locale, { '<unit id>': '…' }])) });
  const first = await ask({ name, step: 'translation', cls: 'review', prompt: { dir, text: [
    `Translate each unit of this legal text from its English ("en") to ${TRANSLATED.join(', ')}.`, ground, rules, given, FENCE, shape].join('\n\n') } });
  const translations = Object.fromEntries(TRANSLATED.map((locale) => [locale, { ...first.answer?.translations?.[locale] }]));
  const second = await ask({ name, step: 'translation check', cls: 'review', avoid: first.tool, prompt: { dir, text: [
    `Read this translation of a legal text to ${TRANSLATED.join(', ')} against its English, which is right. Name only what is wrong: another meaning, something added or missing, wording that is not natural in the language, another word than the app's legal documents use for the same thing. Give each correction as the whole unit, corrected; answer with an empty list when nothing is wrong.`,
    ground, rules, given, `The translation:\n${JSON.stringify(translations, null, 2)}`, FENCE,
    '{ "corrections": [ { "locale": "…", "unit": "…", "text": "the whole unit", "why": "…" } ] }'].join('\n\n') } });
  if (!Array.isArray(second.answer?.corrections)) throw new Error('the translation check gave no list of corrections');
  const changes = second.answer.corrections;
  for (const one of changes) {
    if (typeof translations[one?.locale]?.[one?.unit] !== 'string' || typeof one.text !== 'string' || !one.text.trim()) throw new Error(`the translation check corrects ${one?.locale} ${one?.unit}, which is no unit of the text`);
    translations[one.locale][one.unit] = one.text;
  }
  return { translations, translationModel: `${first.tool} ${first.model}`, reviewModel: `${second.tool} ${second.model}`, changes };
}
