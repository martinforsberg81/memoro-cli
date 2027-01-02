/**
 * What each repository needs before its suite means anything.
 *
 * A gate worktree is a fresh checkout with no `node_modules` in it. For some
 * repositories that is fine and the suite runs; for others the suite cannot run
 * at all, or — far worse — runs a *subset* and reports a summary anyway. Two
 * such runs, one per side, produce two small red sets that match, and the gate
 * calls that green.
 *
 * The unfinished-run guard catches the first case and not the second, which is
 * why this file exists. It is a table of declarations, not a heuristic:
 *
 * The obvious heuristic — "it has dependencies, so install them" — still
 * cannot be read off a manifest. A repository can need a build step that has
 * nothing to do with `npm install`, and a manifest can name a package no test
 * file reaches. But the example this file gave for the second half was *this*
 * repository, and it was false: the entry below declared `prepare: null` beside
 * three dependencies, one of them native, on the strength of gate rounds that
 * had every one of them run the same five-files-short suite. So the shape this
 * table has actually got wrong is a null next to declared dependencies that
 * nothing installs, and `repo-gate-table.test.js` now reads the shipped entry
 * against `package.json` rather than against a sentence about it.
 *
 * So the rule is: what a repository needs is written down, or the round stops.
 * Never guessed, never attempted in hope. A guess that works nine times and
 * quietly produces a green from an incomplete suite on the tenth is worse than
 * a stop, because the stop is visible and the green is not.
 *
 * Two things can be *proved* rather than declared, and both carve-outs are
 * narrow on purpose. A repository with nothing to install has nothing that
 * could be missing. And a repository whose tree mc itself keeps above the
 * candidate — `shared-deps.js`, one `node_modules` at the work root that the
 * gate's worktree and every workarea resolve through — has nothing for the
 * *round* to install: `prepare` says what the round must run, not whether the
 * suite has dependencies. The second one is only safe because it is not taken
 * on trust: `repo-gate.js` asks whether every declared name actually resolves
 * from the candidate, and stops when one does not.
 *
 * There are therefore three answers a declaration can give about preparation,
 * not two. `null` is a claim that none is needed and carries its evidence.
 * A command is a claim that this is what to run, and carries where that was
 * decided. `UNKNOWN` is the honest third: something about this repository is
 * known — which gates it needs, where it logs — and this part is not. It stops
 * the round exactly as hard as no entry at all, because a partial declaration
 * that let a round proceed would be the guess wearing a uniform.
 *
 * Written down, but not necessarily *here*. There are three places, read in
 * this order: what mc ships in this file, what a repository writes in its own
 * `.mc/test.json`, and what an operator writes in `~/mc/repo-gates.json`. The
 * middle layer is the one that was missing: how memoro tests itself is a fact
 * about memoro, and holding it in mc's source made every change to it a
 * memoro-cli release — two places answering one question about one repository,
 * which this file has already paid for once (the memoro entry said UNKNOWN for
 * a day while the operator table beside it carried the measurement). The rule
 * is unchanged; only the address is.
 *
 * The same rule reaches one field further than preparation. `--full` asks for
 * a repository's *whole* suite, and mc used to read that off `package.json`:
 * `npm test`, verbatim, on the argument that mc must not keep a second
 * definition of somebody else's suite. The argument holds; the assumption
 * under it did not. memoro's `npm test` is `node scripts/testing/ci.mjs`, a
 * diff-selector — and with no pull request to diff against, `--full` measured
 * `origin/main` against `origin/main` and ran 6 files of 2,018 while calling
 * it the whole suite. So `suite` is declared here beside `select`, and the
 * narrow rule that makes the old guess impossible is in `repo-gate.js`: a
 * declaration carrying `select` and no `suite` may not answer a `--full`. A
 * repository that declares a selector has said, by declaring one, that its
 * `npm test` is not the whole thing. One with no `select` is unaffected and
 * keeps `npm test`.
 *
 * And a `prepare_why` may never carry a provenance that does not exist. This
 * rule is written rather than tested because its content cannot be checked by
 * code: a string saying "declared by the PM" looks identical whether or not
 * anybody declared it. It got in here once — a `npm ci` for memoro attributed
 * to an order nobody gave — and it was worse than leaving the field blank,
 * because a false explanation looks reviewed. If a `source` names a decision,
 * that decision has to be findable in the decision log or in a written order.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, matchesGlob } from 'node:path';

import { mcHome, workRoot } from './paths.js';
import { repoNameOf } from './repos.js';
import { scriptTestTimeout, timeoutMs, timeoutValues } from './gate-local.js';

/** Preparation that is deliberately not known, as opposed to not needed. */
export const UNKNOWN = 'unknown';

/**
 * The declarations mc ships with.
 *
 * `merge_log` sits beside `runs.tsv` in `runner/log/`, one file per
 * repository. It used to be two arbitrary places: memoro's in
 * `pm/decisions/merge-log.md`, from when a resident PM kept the record, and
 * memoro-cli's in `large-scale-llm-project/merge-log.md` — a *workarea*, which
 * `mc run` is free to close. mc writing its own records into somebody's role
 * home and into a folder it can remove is the same mistake twice; the merge
 * log is a record of rounds, and rounds are logged under `runner/log/`.
 *
 * Data, not logic. Each entry says three things: what has to happen before the
 * suite can be believed, which gates beyond the suite the repository requires,
 * and where its merges are written down. `prepare: null` is a claim — that the
 * suite runs from a clean worktree — and `prepare_why` is the evidence for it,
 * because an unexplained null is indistinguishable from a forgotten one.
 */
export const SHIPPED = Object.freeze({
  'memoro-cli': Object.freeze({
    // Nothing for the *round* to run, because the tree is the environment's.
    // The candidate stands under the work root (`paths.js`: `WORK_GATE` beside
    // `SHARED_DEPS`), so node's own parent walk finds `~/mc/node_modules` two
    // directories above it, the same tree every workarea resolves. The `npm
    // ci` this entry carried from 2026-09-02 was true and was a second copy of
    // a tree the candidate could already see.
    //
    // This null is not the old one. That one was a sentence — "verified across
    // every gate round" — and it was false for months while the five
    // `src/runtime/session-host/` test files went unrun and uncounted, because
    // nothing measured it. (Those files are gone: #561 deleted that world on
    // 2026-09-03, and no test file imports the three declared packages today.
    // The entry has to stay honest for the day one does again.) `repo-gate.js`
    // now asks `dependencyTree` whether every declared name resolves from the
    // candidate, walking the parents as node does, and stops the round when
    // one does not. The field says what the round must run; the measurement
    // says whether the suite can run at all.
    prepare: null,
    prepare_why: 'nothing to install: mc keeps one tree at <work root>/node_modules (shared-deps.js) and '
      + 'builds the candidate at <work root>/gate/<repo>/candidate, so the three declared packages '
      + 'resolve by node\'s parent walk with no node_modules inside the checkout. Measured 2026-09-03 '
      + 'on the gate round for #570: the whole suite in such a candidate is 143 files, 1538 tests, '
      + '0 fail in 74.5 s, with no npm ci. Re-run it: mc test memoro-cli <pr> --full — and the round '
      + 'measures the resolution itself, so a package that stops resolving stops the round rather '
      + 'than shrinking the suite',
    // Merge and bare session gates ask for the test files the change adds
    // or modifies. Wide and full plans are separate declarations so neither
    // can silently replace that scope.
    select: 'node scripts/affected-tests.js --base-ref origin/main',
    select_whole: 'node scripts/affected-tests.js --whole-selection --base-ref origin/main',
    select_full: 'node scripts/affected-tests.js --full',
    select_changed_path: true,
    select_changed_path_why: 'scripts/affected-tests.js:39,383 accepts repeatable --changed-path with --base-ref. '
      + 'Measured 2026-11-09: 16 of 55 green merge rounds since 2026-11-05 that reused nothing '
      + 'had valid same-version whole-selection head greens and identical files, but lacked this declaration '
      + '(mc/evidence/2026-11-09-merge-rounds/measurement.md, The last five days and its reuse analysis)',
    select_why: 'measured 2026-08-30 on this repository\'s own gate work: 17 of 257 test files, '
      + '241 tests in 25 s, against 2,353 tests in ~100 s for the whole suite — twice, once a side. '
      + 'It fails closed to the full suite whenever a changed path is not source it can trace',
    // Its `npm test` really is everything, so `suite` says so rather than
    // exempting this repository from the rule. The declaration is the point:
    // "npm test happens to be the whole suite here" and "mc assumes npm test
    // is always the whole suite" produce the same command and are not the
    // same claim, and only the first one is checkable.
    suite: 'npm test',
    suite_why: 'its test script is `node --test --import ./tests/_isolate-home.mjs --test-timeout=30000 '
      + '"tests/**/*.test.js"` — a glob over the whole tree, not a selector; read off package.json 2026-11-01. '
      + 'Since 2026-11-13 it takes `--test-concurrency=$MC_TEST_LANES` when that is set, so a whole-suite round '
      + 'runs at its lanes (node refuses --test-concurrency in NODE_OPTIONS)',
    extra_gates: Object.freeze([]),
    merge_log: Object.freeze({ under: 'work-root', path: 'runner/log/merge-memoro-cli.md' }),
    // The flags its own `test` script gives node, stated rather than parsed.
    // The per-test ceiling is a ratchet (Martin, 2026-11-01 and 2026-11-03: a
    // test over one second is misbuilt and is rebuilt, not rerun). It started
    // at 300 s on 2026-11-01, when the slowest test measured 151 s alone (~380
    // git processes); the autonomy tests went the same day and the slowest left
    // is branch-landed at 29 s, so 60 s; with git out of the suite the slowest
    // test fits 30 s on a loaded machine (2026-11-01), so 30 s. It cannot read
    // 1000 yet: measured 2026-11-03 at three lanes on a loaded machine, 164
    // tests in 31 files take over 1 s (the slowest 8.1 s), and a round cuts
    // each of them red (`reached the stall guard — rebuild`, repo-gate.js), so nothing would
    // land. Goal mc/tests-under-1s rebuilds them file by file and lowers this
    // as it goes, until it reads 1000. Node cuts the test, not its describe
    // block, and the round goes on; a test cut is kept in
    // `~/mc/runner/too-slow/memoro-cli.tsv` (`recordTooSlow`) until it passes.
    pr_tests_flags: Object.freeze(['--import', './tests/_isolate-home.mjs', '--test-timeout=30000']),
    // The whole suite took 128 s in a session's gate on 2026-11-01, so nothing
    // here is costly enough to leave to the merge round.
    session_whole: true,
    // Measured: the whole suite took 128 s in a session gate on 2026-11-01, and
    // on 2026-11-03 it took 247 s and 273 s with the machine quiet and 568 s
    // under load (merge and session rounds, LOG.md). A 5 min ceiling turned
    // those rounds red under ordinary load, so the ceiling is 15 min: well
    // above the slowest measured round, and still a bound on a stuck one.
    round_timeout_ms: 900_000,
    round_timeout_why: 'measured 2026-11-01 (128 s in a session gate) and 2026-11-03 (247 s and 273 s quiet, 568 s under load): 15 min is above the slowest measured round and bounds a stuck one',
  }),
  memoro: Object.freeze({
    round_timeout_ms: 1_200_000,
    round_timeout_why: 'set 2026-11-06 by Martin to 20 min (was 15 min, set 2026-11-03 after round #14760 held the lane for over 30 min): memoro #14946 reaches 778 test files and its suite took 768 s and 817 s under load, so 15 min turned it red with no red test',
    // Measured, not guessed (D-0089, delivered 2026-08-18; declared by the PM
    // in the operator table 2026-08-21, shipped here 2026-08-22). A clean
    // checkout without `npm ci`: exit 1, ~30 files fail with
    // ERR_MODULE_NOT_FOUND (typescript, fflate). With it, 6.6 s: the contract
    // suite 2352/2352 in 146 s — repeated with PLAYWRIGHT_BROWSERS_PATH at an
    // empty directory, identical, so no browser is needed; CI runs the same
    // two steps. This shipped entry existed as UNKNOWN beside the measured
    // override for a day, and mc's own reading of itself quoted the stale
    // half: two places answering one question about one repository.
    prepare: 'npm ci',
    prepare_why: 'measured in D-0089: without npm ci ~30 files fail with ERR_MODULE_NOT_FOUND; '
      + 'with it the contract suite is 2352/2352, no browser binaries involved (verified with an '
      + 'empty PLAYWRIGHT_BROWSERS_PATH); matches .github/workflows/msr-contract.yml',
    // The repository owns all three scopes. Change scope includes the small
    // mandatory core and no commands; full scope keeps every file and command.
    select: 'node scripts/testing/ci.mjs --list --json --base-ref origin/main',
    select_whole: 'node scripts/testing/ci.mjs --list --json --whole-selection --base-ref origin/main',
    select_full: 'node scripts/testing/ci.mjs --list --json --full',
    select_reached: 'node scripts/testing/ci.mjs --list --json --importers --base-ref origin/main',
    select_why: 'measured 2026-08-30: a documentation diff selected 332 files and 6 of them were '
      + 'the diff\'s; 326 were the always-on msr-contract profile. With that profile bound to its '
      + 'own surface and pin-following closing the blindness it covered, the same diff selects 6',
    // The selector answers for explicit paths too (`--changed-path`, which
    // ci.mjs takes beside `--list` and in place of the diff against
    // `--base-ref`), so a round can ask what main's movement since a green
    // `mc gate` reaches and rerun only that (ruling 47).
    select_changed_path: true,
    select_changed_path_why: 'scripts/testing/ci.mjs parseCiArgs takes repeatable --changed-path with --list, '
      + 'and explicit paths replace the base-ref diff (read 2026-10-18); 502 of 513 rounds since 2026-10-10 '
      + 'missed the exact-tree reuse because origin/main had moved',
    // The whole suite, which `npm test` here is not: `ci.mjs` selects by diff,
    // so a `--full` round with no pull request diffed origin/main against
    // itself and ran the 6 mandatory-core files as if they were everything.
    // `test:full` is `node scripts/testing/run.mjs --profile full`, which
    // takes the registry rather than a diff.
    suite: 'npm run test:full',
    suite_why: 'measured 2026-09-02 on an Apple M1 (8 cores, 8 GB, machine not idle): '
      + '`npm run test:full` is 2,018 files and 17,928 tests in 337.42 s wall (~808 s of CPU across '
      + '7 lanes), with six tests red on main. The same day `node scripts/testing/ci.mjs --list '
      + '--base-ref HEAD` reported 0 changed paths and 6 selected files — which is what --full ran '
      + 'while `npm test` was assumed to be the whole suite',
    // No extra gates. `msr contract` was one until 2026-08-30, and it was the
    // same 326 files the suite already ran — `test:msr:contract` globs exactly
    // the `msr-contract` profile, so the round paid for that suite four times
    // over: both sides of `npm test`, then both sides of the gate. memoro's own
    // gate-consolidation plan says the same thing from its end — the contract
    // suite belongs inside `npm run ci`, not beside it.
    extra_gates: Object.freeze([]),
    // memoro declares its derived artefacts in its own .mc/test.json, where
    // their reasons now live (mc/memoro-derived-in-repository, 2026-11). mc
    // ships none for memoro, so there is no second copy to go stale.
    merge_log: Object.freeze({ under: 'work-root', path: 'runner/log/merge-memoro.md' }),
    // Measured 2026-08-23: memoro's runner (scripts/testing/runner.mjs) runs
    // `node --test --import ./tests/_helpers/browser-paths.mjs`, which
    // rewrites `/js/…` imports; 3 of 1962 test files import that way. The
    // 14 files from one night's merged PRs gave 123/123 with and without the
    // import — so the gate's bare runs were right, and the three are the gap.
    pr_tests_flags: Object.freeze(['--import', './tests/_helpers/browser-paths.mjs']),
    // One-line notes `mc deps` prints under its groups (ruling 29). The script
    // is memoro's own — it keeps a 6 h cache in `~/.cache/memoro` and gives
    // the network 5 s — and prints one line such as
    // `wrangler 4.116.0 → 4.149.0 (33 minor behind; D=2 S=1)`.
    deps_notes: Object.freeze([
      Object.freeze({ name: 'wrangler', argv: Object.freeze(['node', 'scripts/check-wrangler.mjs', '--summary']) }),
    ]),
    sweep: Object.freeze({
      files: Object.freeze([
        'tests/architecture/**',
      ]),
      gates: Object.freeze([
        'sql-budgets', 'i18n-source', 'i18n-locale', 'i18n-catalogs',
        'css-lint', 'css-tokens', 'css-tokens-all', 'check-validators',
        'migration-collisions', 'migration-collisions-full', 'legal-gate',
        'legal-gate-full', 'bsqlite-pin', 'repository-audits', 'd1-audits',
      ]),
    }),
    sweep_why: 'Measured 2026-12-20: architecture files and command gates accounted for 318 of 578 main reds since December 1; exclude browser and PostgreSQL commands for their cost; the initial list measured a median of 375 s at two lanes, exhausting the optional script and UI members under the sizing rule.',
    // The tests and command gates known to flip red-then-green under load
    // with no change (ruling 44 § 5). A red only in these is run once more
    // alone on the candidate before it is red. Not a quarantine: nothing here
    // is skipped, and a file that flips often is a proposal, not a longer list.
    // The JSC start-up budget was a test in core-bundle-jsc.test.js until
    // memoro #12987 (2026-10-08) made it the command gate below.
    retry_once: Object.freeze({
      files: Object.freeze([
        'tests/architecture/css-dead-rules.test.js',
        'tests/scripts/build-bundle.test.js',
      ]),
      gates: Object.freeze(['sql:pr-ci', 'core:startup:jsc:check']),
    }),
    // Ratchets and snapshots: red when a change moved a pinned number, not when
    // it broke something, and 95 % of the red pull requests landed later
    // (Martin, 2026-11-01). The most often red of that kind in the 2 483
    // merge rounds of 2026-10-02 to 2026-11-01. They run in the whole suite on
    // main, in a pull request that edits the test itself, and when nothing else
    // was selected.
    main_only: Object.freeze([
      'tests/architecture/core-bundle-size.test.js',
      'tests/architecture/css-dead-rules.test.js',
      'tests/architecture/outside-ui-reach.test.js',
      'tests/architecture/reduce-first-coverage.test.js',
      'tests/scripts/sql-budget-delta.test.mjs',
      'tests/scripts/sql-operating-budgets.test.mjs',
    ]),
    retry_once_why: 'measured in gate-rounds.jsonl to 2026-10-16: fast red-then-green flips with no change — '
      + 'the JSC start-up budget 19 (2026-10-07, now `core:startup:jsc:check`), the `sql:pr-ci` command gate 15, '
      + 'dead-CSS 6 (css-dead-rules.test.js), build-bundle.test.js under load (#13470 at load ~38); '
      + 'the file-killed and red-under-load retries caught none of them',
  }),
});

/** Where an operator can add or override a declaration without a release. */
export function tablePath(root = mcHome()) {
  return join(root, 'repo-gates.json');
}

/** Where a repository writes its own half of the declaration, in its own tree. */
export function repoDeclarationPath(repoPath) {
  return join(repoPath, '.mc', 'test.json');
}

/**
 * The repository's own declaration, if it has written one.
 *
 * Three answers, and the third is why this is not a one-liner. Absent means
 * the repository has said nothing and the shipped table answers alone — the
 * case that has to keep behaving exactly as it did. Present and readable is a
 * layer. Present and unreadable is a **stop**: a file that will not parse is a
 * repository that tried to say something mc could not hear, and falling back
 * to the shipped table there would run a round on an instruction somebody
 * believes they replaced. That is the same failure as a partial declaration,
 * and it stops exactly as hard.
 *
 * The operator's file at `~/mc/repo-gates.json` deliberately keeps the
 * opposite behaviour — a broken file there hides no declaration, because it is
 * additions on top of one. Here the file *is* the repository's declaration.
 */
function readRepoDeclaration(repoPath) {
  const path = repoDeclarationPath(repoPath);
  if (!existsSync(path)) return { present: false, entry: null };
  let parsed = null;
  try { parsed = JSON.parse(readFileSync(path, 'utf8')); } catch (error) {
    return { present: true, entry: null, error: `it could not be read as JSON (${error.message})` };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { present: true, entry: null, error: 'it does not hold a JSON object of declaration fields' };
  }
  return { present: true, entry: parsed };
}

/** Which of the three files each field of a declaration came from. */
function layerSources({ shipped, own, override }) {
  const sources = {};
  for (const field of Object.keys(shipped || {})) sources[field] = 'shipped';
  for (const field of Object.keys(own || {})) sources[field] = 'repository';
  for (const field of Object.keys(override || {})) sources[field] = 'override';
  return sources;
}

/**
 * The declaration for a repository, or the reason there is none.
 *
 * `ok: false` is a stop, and the round has to treat it as one. The caller is
 * not offered a default to fall back on, because a default is the guess this
 * whole file exists to refuse.
 *
 * Three layers, in order: what mc ships, what the repository writes in
 * `.mc/test.json`, what the operator writes in `~/mc/repo-gates.json`. The
 * middle one exists because how memoro tests itself is a fact about memoro,
 * and holding it here made every change to it a memoro-cli release. The
 * operator's file stays the last word — it is how a machine-local fact gets in
 * without a release at all.
 *
 * Both upper layers merge **field by field**, the same way. A layer states
 * the fields it changes and keeps the rest of what is below it; `null` is how
 * it says a field is not wanted. The operator's file used to replace the whole
 * entry instead, and that is D-0135: an override written to change one fact
 * dropped every field it did not repeat — `extra_gates` on 2026-08-22,
 * `pr_tests_flags` on 2026-08-24, both in silence. A warning naming the
 * dropped fields ("DECLARATION SHADOWED") followed; by 2026-11 it would have
 * named fourteen, almost everything the shipped entry gained since August.
 * The rule that cannot drop a field in silence is the one that has no hole to
 * warn about (2026-11-03).
 *
 * Who the repository is and which tree declares it are two answers, not one.
 * `repoPath` names the repository — the shipped and operator layers are
 * looked up by its name, `memoro` for `~/mc/repos/memoro.git` as for a
 * checkout. `contentDir` is the tree whose `.mc/test.json` and `package.json`
 * are read: the worktree a session measures, the final candidate a round
 * measures. It defaults to `repoPath`. A bare repository has no
 * `.mc/test.json` of its own, and reading it there is how Memoro's declared
 * 1000 ms timeout went missing from every gate (timeout-enforcement-plan.md).
 *
 * The test timeout is the one field that is not plain precedence
 * (`timeoutPolicy`): a layer whose `pr_tests_flags` wins keeps its loaders,
 * but cannot drop or loosen the measured tree's own timeout in silence.
 * Every `ok: false` that carries a reason is a stop for a session too (`kind`
 * `malformed`, `timeout` or `invalid`). The one that is not is `undeclared`: a
 * repository with no declaration at all, which falls back to the test script.
 */
export function declarationFor(repoPath, { root = mcHome(), env = process.env, contentDir = repoPath } = {}) {
  const name = basenameOf(repoPath);
  const own = readRepoDeclaration(contentDir);
  if (own.error) {
    return {
      ok: false,
      name,
      kind: 'malformed',
      reason: `${name} declares itself in ${repoDeclarationPath(contentDir)}, but ${own.error}. `
        + 'mc will not fall back to what it ships when a repository has tried to say something else — '
        + 'that would run the round on an instruction somebody believes they replaced. '
        + 'Fix that file, or delete it and let the shipped table answer.',
    };
  }

  const shipped = SHIPPED[name];
  const overrides = readOverrides(root);
  const overridden = overrides[name];
  // The repository's layer on top of the shipped one, then the operator's on
  // top of both — each field by field.
  const layers = [shipped, own.entry, overridden].filter(Boolean);
  const declared = layers.length ? Object.assign({}, ...layers) : undefined;

  // A repository file can declare a repository mc ships nothing for — and
  // then it has to state its preparation, like any other declaration. Saying
  // `select` and nothing else is exactly the partial declaration this file
  // refuses, and without this it would quietly mean "prepare: null".
  if (own.entry && !overridden && !shipped && !('prepare' in declared) && !nothingToInstall(contentDir).proven) {
    return {
      ok: false,
      name,
      kind: 'invalid',
      known: normalise(declared, env),
      reason: `${name} declares itself in ${repoDeclarationPath(contentDir)}, but says nothing about `
        + 'its preparation — and mc ships no entry for it, so nothing else does either. '
        + 'Add "prepare" and "prepare_why" to that file: a command, or null with the evidence '
        + 'that its suite runs from a clean checkout.',
    };
  }

  if (declared) {
    // A partial declaration stops exactly as hard as a missing one. What is
    // known about the rest is reported anyway, so whoever writes the missing
    // half can see what they are completing.
    if (declared.prepare === UNKNOWN) {
      return {
        ok: false,
        name,
        kind: 'invalid',
        known: normalise({ ...declared, prepare: null }, env),
        reason: `${name} is declared, but its preparation step is not: ${declared.prepare_why || 'no reason recorded'}. `
          + `What is known about it — ${describeKnown(declared)} — is not enough to run a round on. `
          + `Complete it where the fact belongs — in the repository, ${repoDeclarationPath(contentDir)}: `
          + '{"prepare": "<command>", "prepare_why": "<where that was decided>"}, '
          + `or, if it is a fact about this machine, in ${tablePath(root)}: `
          + `{"${name}": {"prepare": "<command>", "prepare_why": "<where that was decided>"}} `
          + '— or "prepare": null with the evidence that its suite runs from a clean checkout.',
      };
    }
    // A retry list the round cannot read would retry nothing in silence.
    if (declared.retry_once != null && !validRetryOnce(declared.retry_once)) {
      return {
        ok: false,
        name,
        kind: 'invalid',
        reason: `${name} declares retry_once ${JSON.stringify(declared.retry_once)}, which is not `
          + '{"files": ["<test file>", …], "gates": ["<package script>", …]} — each list optional, every entry a path or a script name.',
      };
    }
    if (declared.sweep != null && (!validRetryOnce(declared.sweep)
      || typeof declared.sweep_why !== 'string' || !declared.sweep_why.trim())) {
      return { ok: false, name, kind: 'invalid',
        reason: `${name} must declare sweep as {"files": ["<pattern>"], "gates": ["<id>"]} and a nonempty sweep_why` };
    }
    // A repository-wide ceiling is safety policy, not an optional selector
    // field: a layer above can tune it, and one that says `null` is a stop,
    // never a round without a ceiling.
    if (declared.round_timeout_ms !== undefined
      && (!(Number.isInteger(declared.round_timeout_ms) && declared.round_timeout_ms > 0)
        || typeof declared.round_timeout_why !== 'string' || !declared.round_timeout_why.trim())) {
      return {
        ok: false,
        name,
        kind: 'invalid',
        reason: `${name} must declare a positive integer round_timeout_ms and round_timeout_why in its repository gate table — a gate without a measured ceiling may hold its lane indefinitely`,
      };
    }
    if (declared.engines != null && !(Object.getPrototypeOf(declared.engines) === Object.prototype
      && Object.values(declared.engines).every((flags) => Array.isArray(flags) && flags.length && flags.every((flag) => typeof flag === 'string' && flag)))) {
      return { ok: false, name, kind: 'invalid',
        reason: `${name} must declare engines as {"<name>": ["<node flag>", …]}` };
    }
    // A switch the round cannot read as one would switch nothing in silence.
    if (declared.select_changed_path != null && typeof declared.select_changed_path !== 'boolean') {
      return {
        ok: false,
        name,
        kind: 'invalid',
        reason: `${name} declares select_changed_path ${JSON.stringify(declared.select_changed_path)}, which is not `
          + 'true or false — true says its `select` command takes `--changed-path <path>` (repeatable) in place of its diff.',
      };
    }
    const declaration = normalise(declared, env);
    // Which of the three files each field came from. A reader who disagrees
    // with a declaration has to know which one to edit, and "it is declared"
    // does not say that once there are three places it could be declared in.
    const sources = layerSources({ shipped, own: own.entry, override: overridden });
    const policy = timeoutPolicy({ name, flags: declaration.pr_tests_flags, layer: sources.pr_tests_flags, own: own.entry, contentDir, root });
    if (!policy.ok) return { ok: false, name, kind: 'timeout', reason: policy.reason };
    declaration.pr_tests_flags = policy.flags;
    return {
      ok: true,
      name,
      declaration,
      source: 'declared',
      sources,
      // The line a gate prints when it applied the measured tree's timeout to
      // a winning array that stated none; null when nothing was inherited.
      notice: policy.notice,
      // The timeout the measured tree declares, and where: null when it declares none.
      timeout: policy.reference,
    };
  }

  // No entry. The only thing that lets a round proceed anyway is proof that
  // preparation could not have been needed.
  const nothing = nothingToInstall(contentDir);
  if (nothing.proven) {
    return {
      ok: true,
      name,
      source: 'nothing-to-install',
      declaration: normalise({ prepare: null, prepare_why: nothing.why, extra_gates: [], merge_log: null }, env),
    };
  }

  return {
    ok: false,
    name,
    kind: 'undeclared',
    reason: `${name} has no gate declaration, and ${nothing.why} — so mc cannot tell whether its suite `
      + `needs anything installed first. Declare it in the repository itself, ${repoDeclarationPath(contentDir)}: `
      + '{"prepare": "<command>", "prepare_why": "<where that was decided>"} '
      + `— or, for a fact about this machine rather than about the repository, in ${tablePath(root)}: `
      + '{"' + name + '": {"prepare": "<command>", "prepare_why": "<where that was decided>"}}. '
      + 'Either way "prepare": null with a "prepare_why" says the suite runs from a clean checkout. '
      + 'mc suggests no command here on purpose: the one it would suggest is the guess this refusal exists to prevent.',
  };
}

/**
 * The measured tree's own per-test timeout, the floor every layer above it
 * is held to: the `--test-timeout` in its `.mc/test.json` `pr_tests_flags`
 * when that states one, otherwise a parseable one in its `package.json`
 * `test` script. `{ ms, source }`, null when the tree states none, or
 * `{ error }` when its own declaration states one that is not one positive
 * number.
 */
function referenceTimeout(own, contentDir) {
  const values = Array.isArray(own?.pr_tests_flags) ? timeoutValues(own.pr_tests_flags.map(String)) : [];
  const path = repoDeclarationPath(contentDir);
  if (values.length) {
    const ms = values.length === 1 ? timeoutMs(values[0]) : null;
    if (ms === null) return { error: `${path} declares ${values.map((value) => `--test-timeout=${value}`).join(' ')} — exactly one positive --test-timeout or none` };
    return { ms, source: path };
  }
  let script = null;
  try { script = JSON.parse(readFileSync(join(contentDir, 'package.json'), 'utf8'))?.scripts?.test ?? null; } catch { return null; }
  const ms = scriptTestTimeout(script);
  return ms === null ? null : { ms, source: `${join(contentDir, 'package.json')} scripts.test` };
}

/** The file a layer is, as a person editing it would look for it. */
function layerWhere(layer, { name, contentDir, root }) {
  if (layer === 'override') return `the operator override ${tablePath(root)}`;
  if (layer === 'repository') return `the repository's ${repoDeclarationPath(contentDir)}`;
  return `mc's shipped gate table entry for ${name} (src/mc/repo-gate-table.js)`;
}

/**
 * The winning `pr_tests_flags`, held to the measured tree's timeout
 * (timeout-enforcement-plan.md contract A, with the 2026-11-07 planning
 * amendment). Precedence is unchanged for every flag but this one:
 *
 * - The tree states no timeout: the array as declared, and a session or
 *   round without one falls back exactly as before (script, else
 *   `TEST_TIMEOUT_MS`).
 * - No layer states an array, or an empty one when the reference is the
 *   script's: unchanged — the script fallback carries the script's timeout.
 * - The winning array states none: the reference is appended, and `notice`
 *   names the reference and the layer whose array left it out. Loaders stay;
 *   nothing else is merged in.
 * - It states a larger value, 0, Infinity, a word, or more than one: a stop,
 *   naming both sources and values, before any test is spawned.
 * - An equal or tighter value stands as written.
 */
function timeoutPolicy({ name, flags, layer, own, contentDir, root }) {
  const reference = referenceTimeout(own, contentDir);
  if (reference?.error) {
    return { ok: false, reason: `timeout policy: ${reference.error}; nothing was run. Fix that file.` };
  }
  if (!reference || !layer || (!flags.length && !reference.source.endsWith('.mc/test.json'))) {
    return { ok: true, flags, notice: null, reference };
  }
  const wanted = `--test-timeout=${reference.ms}`;
  const where = layerWhere(layer, { name, contentDir, root });
  const values = timeoutValues(flags);
  if (!values.length) {
    return {
      ok: true,
      flags: [...flags, wanted],
      notice: `timeout policy: ${wanted} from ${reference.source} — pr_tests_flags from ${where} states no --test-timeout`,
      reference,
    };
  }
  const stated = values.map((value) => `--test-timeout=${value}`).join(' ');
  const ms = values.length === 1 ? timeoutMs(values[0]) : null;
  if (ms !== null && ms <= reference.ms) return { ok: true, flags, notice: null, reference };
  const why = values.length > 1 ? 'more than one --test-timeout'
    : ms === null ? 'not a positive number of milliseconds' : 'looser than the measured tree';
  return {
    ok: false,
    reason: `timeout policy: pr_tests_flags from ${where} states ${stated} (${why}), but ${reference.source} `
      + `declares ${wanted} — nothing was run. A layer may tighten the repository's timeout, never loosen or `
      + `drop it: state at most ${wanted} there, or none and the repository's applies.`,
  };
}

/**
 * Can it be proved that nothing needs installing?
 *
 * Only one shape proves it: a manifest that asks for nothing. Anything else —
 * dependencies present, no manifest at all, a manifest that will not parse — is
 * unproven, and unproven is not the same as fine.
 */
function nothingToInstall(repoPath) {
  const manifest = join(repoPath, 'package.json');
  if (!existsSync(manifest)) {
    return { proven: false, why: 'it has no package.json for mc to reason about' };
  }
  let parsed = null;
  try { parsed = JSON.parse(readFileSync(manifest, 'utf8')); } catch {
    return { proven: false, why: 'its package.json could not be read' };
  }
  const wanted = [
    ...Object.keys(parsed?.dependencies || {}),
    ...Object.keys(parsed?.devDependencies || {}),
  ];
  if (wanted.length) {
    return { proven: false, why: `it declares ${wanted.length} dependenc${wanted.length === 1 ? 'y' : 'ies'}` };
  }
  return { proven: true, why: 'its package.json declares no dependencies at all, so nothing can be missing' };
}

/** A declaration with every field present, and the log path resolved. */
function normalise(entry, env) {
  return {
    prepare: entry.prepare ?? null,
    prepare_why: entry.prepare_why ?? null,
    // How this repository lists the test files a change reaches: a command
    // that prints JSON carrying a `files` array, run in the candidate
    // worktree. Declaring it turns the round from two full suites into the
    // reached files measured on both sides; not declaring it keeps the full
    // suite, which is the right answer for a repository whose suite is small
    // enough to run whole.
    //
    // Both sides run the CANDIDATE's list, never each side's own. A repository
    // that selects by diff answers "nothing changed" on the baseline, and a
    // round that let each side choose would compare 56 files against 6 and
    // report main's own red as this change's doing.
    select: entry.select ?? null,
    // The optional wide, per-diff plan and the complete full plan. The
    // ordinary selector measures only the change; neither is a landing gate.
    select_whole: entry.select_whole ?? null,
    select_full: entry.select_full ?? null,
    // The change scope and the tests that import a changed source: the run
    // after repairs on `production` asks for it, and no merge.
    ...(entry.select_reached ? { select_reached: entry.select_reached } : {}),
    select_why: entry.select_why ?? null,
    // Whether `select` answers for explicit paths: the same command with
    // ` --changed-path <p>` appended once per path, printing the same JSON.
    // It lets a round reuse a green `mc gate` measured before main moved and
    // rerun only what main's movement reaches (ruling 47). Off unless said.
    select_changed_path: entry.select_changed_path === true,
    select_changed_path_why: entry.select_changed_path_why ?? null,
    // What this repository calls its *whole* suite, for `--full`. Not read off
    // `package.json` any more: `npm test` is a selector in at least one of the
    // two repositories mc knows, and a selector run with nothing to select
    // against reports a handful of files as the whole tree.
    //
    // `null` is only safe where nothing else claims to narrow. `repo-gate.js`
    // refuses a `--full` for a declaration that has `select` and not this;
    // a repository with neither keeps `npm test`, which is what it always was.
    suite: entry.suite ?? null,
    suite_why: entry.suite_why ?? null,
    // What a branch runs when it is freshened against a new main —
    // `repo-freshen.js` has described this path since it was written, and the
    // field it names has been `undefined` for every repository, so the path
    // never ran. Present here so a repository can answer; no shipped entry
    // fills it, because what it should hold for memoro is a live question:
    // ruling 4 said `npm run ci`, and that is 554.7 s, ruled out 2026-08-31.
    affected: entry.affected ?? null,
    // Paths whose test files must not run beside each other. mc runs a
    // repository's selected files itself rather than through the repository's
    // own runner, which is the faster of the two — and which means it does not
    // see the resource class memoro's `buildExecutionBatches` knows and its
    // `printablePlan` does not report. Until a selection carries that per
    // file, a repository can say here which paths it will not survive being
    // run seven-wide.
    //
    // `null` and `[]` are different answers on purpose: `null` is "this
    // repository has not said", `[]` is "it has said, and nothing is serial".
    // A round that wants to report the honest first one needs it expressible.
    serial_paths: Array.isArray(entry.serial_paths) ? entry.serial_paths.map(String) : null,
    extra_gates: (entry.extra_gates || []).map((gate) => ({
      name: gate.name || gate.command,
      command: gate.command,
    })),
    // Commands that regenerate files which are a function of the whole tree,
    // and the paths they write (`repo-derived.js`). Run after the base is
    // merged — in the gate's candidate and in the branch freshened for its
    // landing — and committed when dirt stays inside `paths`.
    derived: (entry.derived || []).map((item) => ({
      command: String(item.command),
      paths: (item.paths || []).map(String),
    })),
    merge_log: resolveLog(entry.merge_log, env),
    // The node flags the pull request's own tests run with (D-0157). Empty
    // means "read them off a `node --test` test script, or none": a guess,
    // and for memoro the wrong one — its runner is ci.mjs and adds
    // `--import ./tests/_helpers/browser-paths.mjs`, which three of its test
    // files cannot run without. Declared here, the round measures with the
    // repository's own environment rather than an inference about it.
    pr_tests_flags: Array.isArray(entry.pr_tests_flags) ? entry.pr_tests_flags.map(String) : [],
    // Named alternatives a test file can run on (`mc gate --engine <name>`),
    // each the node flags put before the repository's own.
    engines: Object.fromEntries(Object.entries(entry.engines || {}).map(([engine, flags]) => [engine, flags.map(String)])),
    // Repository-owned instrumentation needed only by the full plan.
    full_tests_imports: Array.isArray(entry.full_tests_imports) ? entry.full_tests_imports.map(String) : [],
    // Commands whose first line of stdout `mc deps` prints as a note of its
    // own — run in the primary checkout, because the script is the
    // repository's. Not part of any round.
    deps_notes: Array.isArray(entry.deps_notes)
      ? entry.deps_notes.map(({ name, argv }) => ({ name: String(name), argv: argv.map(String) }))
      : [],
    // The test files and selected command gates a red in which is run once
    // more alone before it is red (ruling 44 § 5). Nothing declared retries
    // nothing.
    retry_once: {
      files: Array.isArray(entry.retry_once?.files) ? entry.retry_once.files.map(String) : [],
      gates: Array.isArray(entry.retry_once?.gates) ? entry.retry_once.gates.map(String) : [],
    },
    ...(entry.sweep != null ? { sweep: {
      files: [...(entry.sweep.files || [])], gates: [...(entry.sweep.gates || [])],
    }, sweep_why: entry.sweep_why } : {}),
    retry_once_why: entry.retry_once_why ?? null,
    round_timeout_ms: entry.round_timeout_ms ?? null,
    round_timeout_why: entry.round_timeout_why ?? null,
    // Legacy declaration retained for configuration/receipt compatibility.
    session_whole: entry.session_whole === true,
    // The test files a pull request's selection leaves to the run on main.
    main_only: Array.isArray(entry.main_only) ? entry.main_only.map(String) : [],
  };
}

/**
 * Discovery reads the declaration at a local main commit, including a bare
 * repository's .mc/test.json. Execution validates the actual prepared tree.
 */
export function declaresSweep(repoPath, { root = mcHome(), treeDeclaration = null } = {}) {
  const name = basenameOf(repoPath);
  const own = treeDeclaration === null ? readRepoDeclaration(repoPath).entry : treeDeclaration;
  const entry = Object.assign({}, SHIPPED[name], own, readOverrides(root)[name]);
  return entry.sweep != null;
}

/** Narrow only the already-resolved full plan. The selector still owns the
 * invocation, classes and order. Explicit members are used for red replay. */
export function expandSweep(selection, sweep, members = null) {
  const files = new Set();
  const commands = new Set();
  const leftOut = [];
  for (const pattern of members === null ? sweep?.files || [] : members.filter(name => !name.startsWith('command:'))) {
    const matches = selection.files.filter(file => members === null ? matchesGlob(file, pattern) : file === pattern);
    if (!matches.length) leftOut.push(pattern);
    matches.forEach(file => files.add(file));
  }
  for (const id of members === null ? sweep?.gates || [] : members.filter(name => name.startsWith('command:'))) {
    const matches = selection.commands.filter(command => members === null
      ? (command.id || command.packageScript) === id : `command:${command.packageScript}` === id);
    if (!matches.length) leftOut.push(id);
    matches.forEach(command => commands.add(command));
  }
  const picked = { files: [...new Set(selection.files.filter(file => files.has(file)))],
    commands: selection.commands.filter(command => commands.has(command)) };
  return { ...picked, leftOut, members: [...picked.files, ...picked.commands.map(command => `command:${command.packageScript}`)] };
}

/**
 * What the run after repairs measures out of the full plan: the members named
 * and `changed`, the core and the tests the difference reaches; and the declared
 * sweep (the rule check) as `rules`, when changes of main came in after the whole test. A named member the plan no longer has is
 * left out and named.
 */
export function joinPicked(selection, changed, named, rules = null) {
  const files = new Set([...named.files, ...(rules?.files || []), ...(changed?.files || [])]);
  const commands = new Map([...named.commands, ...(rules?.commands || []), ...(changed?.commands || [])]
    .map((command) => [command.packageScript, command]));
  const planned = new Map(selection.commands.map((command) => [command.packageScript, command]));
  const picked = { files: selection.files.filter((file) => files.has(file)),
    commands: [...commands.keys()].filter((name) => planned.has(name)).map((name) => planned.get(name)) };
  return { ...picked, leftOut: named.leftOut,
    members: [...picked.files, ...picked.commands.map((command) => `command:${command.packageScript}`)] };
}

/** `{ files?: string[], gates?: string[] }` and nothing else. */
function validRetryOnce(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  if (Object.keys(value).some((key) => key !== 'files' && key !== 'gates')) return false;
  return ['files', 'gates'].every((key) => value[key] === undefined
    || (Array.isArray(value[key]) && value[key].every((item) => typeof item === 'string' && item.length > 0)));
}

/**
 * The lane a repository's rounds run in: its own, by name, so two rounds of one
 * repository exclude each other and two repositories do not. A checkout and a
 * bare clone of one repository are one lane.
 */
export function gateLanes({ root = mcHome() } = {}) {
  return [...new Set([...Object.keys(SHIPPED), ...Object.keys(readOverrides(root))])];
}

export function gateLaneOf(repo) {
  return basenameOf(repo || '').replace(/\.git$/u, '');
}

/**
 * Where the merge log lives, if anywhere.
 *
 * Written relative to the work root rather than absolutely, so a declaration
 * shipped in the source does not carry one machine's home directory in it.
 */
function resolveLog(log, env) {
  if (!log) return null;
  if (typeof log === 'string') return log;
  if (log.under === 'work-root') return join(workRoot(env), log.path);
  return log.path || null;
}

function readOverrides(root) {
  try { return JSON.parse(readFileSync(tablePath(root), 'utf8')) || {}; } catch { return {}; }
}

/** What an incomplete entry does say, for the person completing it. */
function describeKnown(entry) {
  const parts = [];
  const gates = (entry.extra_gates || []).map((gate) => (gate.source ? `${gate.name} (${gate.source})` : gate.name));
  parts.push(gates.length ? `extra gates: ${gates.join(', ')}` : 'no extra gates');
  parts.push(entry.merge_log ? 'a merge log' : 'no merge log');
  return parts.join('; ');
}

/** The repository's name: a bare `memoro-cli.git` is `memoro-cli` (repos.js). */
function basenameOf(path) {
  return repoNameOf(path);
}
