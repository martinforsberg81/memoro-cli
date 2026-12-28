/** Weekly advisory reading. Exact versions from the same main lockfiles as
 * mc deps, plus memoro's copied libraries. OSV answers for a package/version,
 * rather than npm audit's aggregate update groups. No install or checkout. */
import { createHash } from 'node:crypto';
import { extname } from 'node:path';
import { defaultGit, compareVersions } from './deps.js';
import { defaultRepos } from './repos.js';

const OSV = 'https://api.osv.dev/v1';
const BATCH = 100;
const PARALLEL = 6;
const exact = /^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/u;
const hash = text => createHash('sha256').update(text).digest('hex');
const packageKey = ({ name, version }) => `${name}@${version}`;
const message = error => error?.message || String(error);

async function mapLimited(items, fn) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(PARALLEL, items.length) }, async () => {
    while (next < items.length) await fn(items[next++]);
  }));
}

async function osv(path, body) {
  const response = await fetch(`${OSV}/${path}`, {
    ...(body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(`OSV ${path}: HTTP ${response.status}`);
  return response.json();
}

/** A stale ref is not a successful weekly reading. Failure in the copied
 * list does not hide a successful lockfile reading, or vice versa. */
async function inventory(repo, git, unread, recordedExceptions) {
  const run = args => git(args, { cwd: repo.path });
  if ((await run(['fetch', 'origin', 'main', '--quiet'])).status !== 0) throw new Error('origin/main fetch failed');
  const head = await run(['rev-parse', 'origin/main']);
  if (head.status !== 0 || !head.stdout.trim()) throw new Error('origin/main is unreadable');
  const sha = head.stdout.trim();
  const show = async path => {
    const result = await run(['show', `${sha}:${path}`]);
    if (result.status !== 0) throw new Error(`${path} is unreadable`);
    return result.stdout;
  };
  const packages = new Map();
  const add = (pkg, location) => {
    if (!pkg.name || !exact.test(pkg.version)) throw new Error(`no exact npm name/version for ${location}`);
    const key = packageKey(pkg);
    if (!packages.has(key)) packages.set(key, { name: pkg.name, version: pkg.version, locations: [] });
    packages.get(key).locations.push(location);
  };
  try {
    const lock = JSON.parse(await show('package-lock.json'));
    if (!lock.packages || !Object.hasOwn(lock.packages, '')) throw new Error('not an npm package lock');
    for (const [path, pkg] of Object.entries(lock.packages)) {
      if (!path.includes('node_modules/') || pkg.link) continue;
      // npm aliases carry their true name in the entry.
      try { add({ name: pkg.name || path.split('node_modules/').at(-1), version: pkg.version }, path); }
      catch (error) { unread.push(`${repo.name}: ${message(error)}`); }
    }
  } catch (error) { unread.push(`${repo.name}: package-lock.json unread — ${message(error)}`); }
  if (repo.name === 'memoro') {
    try {
      const copied = JSON.parse(await show('config/copied-libraries.json'));
      if (!Array.isArray(copied.libraries) || !copied.libraries.length) throw new Error('missing library list');
      const roots = ['public/js/vendor', 'public/vendor', 'src/vendor', 'dockerfiles/sandbox/sandbox_programs/pdf/katex'];
      const listing = await run(['ls-tree', '-r', '--name-only', sha, '--', ...roots]);
      if (listing.status !== 0) throw new Error('copied file listing unread');
      const declared = new Set(copied.libraries.flatMap(library => Object.keys(library.files || {})));
      for (const path of listing.stdout.split('\n')) {
        if (['.js', '.mjs', '.cjs', '.css', '.wasm'].includes(extname(path)) &&
            path !== 'public/js/vendor/chart-loader.js' && !declared.has(path)) {
          unread.push(`${repo.name}: copied file ${path} not in advisory inventory`);
        }
      }
      await mapLimited(copied.libraries, async library => {
        try {
          const files = Object.entries(library.files || {});
          if (!files.length) throw new Error(`no copied files for ${library.name}`);
          for (const [path, digest] of files) {
            if (hash(await show(path)) !== digest) throw new Error(`${path}: copied bytes changed`);
          }
          const location = files.map(([path]) => path).join(', ');
          add(library, location);
          for (const pkg of library.embedded || []) add(pkg, `${library.name}@${library.version} inside ${location}`);
        } catch (error) { unread.push(`${repo.name}: ${library.name} copied inventory unread — ${message(error)}`); }
      });
    } catch (error) { unread.push(`${repo.name}: copied library inventory unread — ${message(error)}`); }
  }
  // The desk's recorded reachability finding is valid only while its cited
  // source bytes are unchanged. A devDependency alone is not evidence.
  const exceptions = [];
  for (const row of recordedExceptions.filter(row => row.repo === repo.name)) {
    try {
      const valid = await Promise.all(Object.entries(row.evidence).map(async ([path, digest]) => hash(await show(path)) === digest));
      if (valid.every(Boolean)) exceptions.push(row);
    } catch (error) { unread.push(`${repo.name}: reachability evidence unread — ${message(error)}`); }
  }
  return { repo: repo.name, sha, packages: [...packages.values()], exceptions };
}

function affectedFixes(advisory, pkg) {
  // The batch already matched this exact version. A fix before the installed
  // version belongs to a different affected interval.
  const affected = advisory.affected?.filter(row => row.package?.ecosystem === 'npm' && row.package.name === pkg.name);
  if (!affected?.length) throw new Error('advisory has no matching npm package');
  const fixes = [];
  for (const row of affected) for (const range of row.ranges || []) {
    if (range.type !== 'SEMVER') continue;
    let inside = false;
    for (const event of range.events || []) {
      if (event.introduced !== undefined) inside = event.introduced === '0' || compareVersions(event.introduced, pkg.version) <= 0;
      if (event.fixed !== undefined) {
        if (inside && exact.test(event.fixed) && compareVersions(event.fixed, pkg.version) > 0) fixes.push(event.fixed);
        inside = false;
      }
      if (event.last_affected !== undefined || event.limit !== undefined) inside = false;
    }
  }
  return [...new Set(fixes)].sort(compareVersions);
}

function signalFor(advisory, pkg, source) {
  if (advisory.withdrawn) return null;
  const severity = advisory.database_specific?.severity?.toLowerCase();
  if (!['low', 'moderate', 'medium', 'high', 'critical'].includes(severity)) throw new Error('severity unread');
  if (!['high', 'critical'].includes(severity)) return null;
  const fixes = affectedFixes(advisory, pkg);
  const exception = source.exceptions.find(row => row.name === pkg.name && row.version === pkg.version &&
    [advisory.id, ...(advisory.aliases || [])].includes(row.advisory));
  const status = exception ? 'unreachable' : fixes.length ? 'repair' : 'no-fix';
  const id = [advisory.id, ...(advisory.aliases || [])].find(x => x.startsWith('GHSA-')) || advisory.id;
  return {
    repo: source.repo, kind: 'dependency', key: `${packageKey(pkg)}/${id}/${status}`,
    package: pkg.name, version: pkg.version, advisory: id, severity, status, fixes,
    reason: exception?.reason || (fixes.length ? 'A fixed release is known' : 'No fixed release is recorded'),
    locations: pkg.locations, sha: source.sha, url: `https://osv.dev/vulnerability/${id}`,
  };
}

/** Validate the evidence cited by a signals reader at the exact scanned
 * commit, before accepting its no-data disposition. No working tree read. */
export async function verifyDependencyException({ env, repo, sha, evidence, repos = defaultRepos(env), git = defaultGit }) {
  const source = repos.find(row => row.name === repo);
  if (!source || !sha || !Object.keys(evidence || {}).length) return false;
  for (const [path, digest] of Object.entries(evidence)) {
    if (!/^[a-f0-9]{64}$/u.test(digest) || !path || path.startsWith('/') || path.split('/').includes('..')) return false;
    const result = await git(['show', `${sha}:${path}`], { cwd: source.path });
    if (result.status !== 0 || hash(result.stdout) !== digest) return false;
  }
  return true;
}

export async function readDependencySignals({ env = process.env, repos = defaultRepos(env), git = defaultGit, request = osv, exceptions = [] } = {}) {
  const unread = [];
  const sources = (await Promise.all(repos.map(async repo => {
    try { return await inventory(repo, git, unread, exceptions); }
    catch (error) { unread.push(`${repo.name}: dependency inventory unread — ${message(error)}`); return null; }
  }))).filter(Boolean);
  const unique = new Map();
  for (const source of sources) for (const pkg of source.packages) unique.set(packageKey(pkg), pkg);
  const packages = [...unique.values()];
  const batches = [];
  for (let i = 0; i < packages.length; i += BATCH) batches.push(packages.slice(i, i + BATCH));
  const matches = new Map();
  await mapLimited(batches, async batch => {
    try {
      const query = pkg => ({ package: { ecosystem: 'npm', name: pkg.name }, version: pkg.version });
      const result = await request('querybatch', { queries: batch.map(query) });
      if (!Array.isArray(result.results) || result.results.length !== batch.length) throw new Error('incomplete batch reply');
      for (let i = 0; i < batch.length; i++) {
        const pkg = batch[i];
        try {
          let page = result.results[i];
          const ids = new Set();
          const tokens = new Set();
          while (true) {
            if (!page || typeof page !== 'object' || Array.isArray(page) || Object.keys(page).some(key => !['vulns', 'next_page_token'].includes(key)) || (page.vulns !== undefined && !Array.isArray(page.vulns))) throw new Error('invalid package reply');
            for (const vuln of page.vulns || []) {
              if (typeof vuln.id !== 'string' || !vuln.id) throw new Error('advisory id unread');
              ids.add(vuln.id);
            }
            if (!page.next_page_token) break;
            if (tokens.has(page.next_page_token)) throw new Error('repeated page token');
            tokens.add(page.next_page_token);
            const next = await request('querybatch', { queries: [{ ...query(pkg), page_token: page.next_page_token }] });
            page = next.results?.[0];
          }
          matches.set(packageKey(pkg), ids);
        } catch (error) { unread.push(`OSV ${packageKey(pkg)} unread — ${message(error)}`); }
      }
    } catch (error) { unread.push(`OSV batch (${batch.map(packageKey).join(', ')}) unread — ${message(error)}`); }
  });
  const ids = [...new Set([...matches.values()].flatMap(set => [...set]))];
  const details = new Map();
  await mapLimited(ids, async id => {
    try {
      const detail = await request(`vulns/${encodeURIComponent(id)}`);
      if (detail.id !== id) throw new Error('advisory id mismatch');
      details.set(id, detail);
    } catch (error) { unread.push(`OSV advisory ${id} unread — ${message(error)}`); }
  });
  const signals = new Map();
  for (const source of sources) for (const pkg of source.packages) {
    for (const id of matches.get(packageKey(pkg)) || []) {
      if (!details.has(id)) continue;
      try {
        const row = signalFor(details.get(id), pkg, source);
        if (row) signals.set(`${row.repo}/${row.kind}/${row.key}`, row);
      } catch (error) { unread.push(`OSV ${id} for ${source.repo} ${packageKey(pkg)} unread — ${message(error)}`); }
    }
  }
  const readRepos = new Set(sources.map(source => source.repo));
  return {
    signals: [...signals.values()], unread: [...new Set(unread)].sort(), sources: sources.map(({ repo, sha }) => ({ repo, sha })),
    // An unread repository cannot establish that its exception changed.
    exceptions: [...exceptions.filter(row => !readRepos.has(row.repo)), ...sources.flatMap(source => source.exceptions)],
  };
}
