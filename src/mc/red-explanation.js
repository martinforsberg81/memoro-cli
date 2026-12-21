/** The cause of a red, read from the measurement, never from another run. */
import { existsSync, readFileSync } from 'node:fs';

const NO_DIAGNOSTIC = 'no diagnostic recorded';
const oneLine = value => String(value ?? '').replace(/\s+/gu, ' ').trim();
const firstLine = lines => (lines || []).map(oneLine).find(Boolean);
const testOutput = (test, output) => test && Object.hasOwn(test, 'output_path') ? test.output_path : output ?? null;

/** The retained tail is already bounded by command-failure.js. npm's echo
 * and application log chatter are not the cause of the failure. */
export function commandExplanation(command) {
  const failure = command.failure;
  const detail = (failure?.tail || []).map(line => line.trim())
    .filter(line => line && line !== '--- stderr ---' && !line.startsWith('> ') && !/^\[(INFO|DEBUG|WARN)\]/u.test(line)).slice(0, 20);
  const message = detail[0] || firstLine(failure?.tests?.[0]?.error)
    || failure?.spec?.map(line => line.trim()).find(line => line.startsWith('✖ '))
    || (typeof failure === 'string' && !failure.startsWith('red in the full run of ') ? failure : NO_DIAGNOSTIC);
  return { id: command.id || command.packageScript, exit_code: command.exit_code ?? null,
    message, detail, output: typeof failure === 'string' && failure.startsWith('red in the full run of ') ? null : command.output_path ?? null };
}

/** Read the reporter's scalar as written, including multi-line YAML values.
 * The raw block remains on the entry; these are display values, not JS values. */
function diagnosticValue(block, key) {
  const lines = block || [];
  const start = lines.findIndex(line => /^\s*---\s*$/u.test(line));
  if (start === -1) return undefined;
  const indent = /^\s*/u.exec(lines[start])[0];
  const prefix = indent + key + ':';
  const index = lines.findIndex((line, i) => i > start && line.startsWith(prefix));
  if (index === -1) return undefined;
  const value = lines[index].slice(prefix.length).trim();
  if (value && !/^[|>][-+]?$/u.test(value)) return value;
  const body = [];
  for (const line of lines.slice(index + 1)) {
    if (line.trim() && /^\s*/u.exec(line)[0].length <= indent.length) break;
    body.push(line.trim());
  }
  return body.join('\n').trim();
}

export function explainRed({ file, tests = [], command, suite, check, cut, output, first_red }) {
  let explanation;
  if (cut) explanation = { message: cut, cut: true, output: command ? command.output_path ?? null : testOutput(tests[0], check?.output_path ?? output) };
  else if (command) explanation = commandExplanation(command);
  else if (suite || check) {
    const verdict = (suite || check).verdict;
    explanation = { message: check?.why || (Array.isArray(verdict) ? verdict.join('; ') : verdict)
      || NO_DIAGNOSTIC, output: (suite || check).output_path ?? (typeof check?.verdict === 'string' && check.verdict.startsWith('/') ? check.verdict : null) };
  } else {
    const [test, ...more] = tests;
    const at = test?.at && /:(\d+)(?::\d+)?$/u.exec(test.at);
    const raw = test?.tap_diagnostic;
    explanation = {
      ...(test?.name ? { file, ...(at ? { line: Number(at[1]) } : {}), name: test.name } : {}),
      message: firstLine(test?.error) || NO_DIAGNOSTIC,
      ...(raw ? Object.fromEntries(['expected', 'actual'].map(key => [key, diagnosticValue(raw, key)]).filter(([, value]) => value !== undefined)) : {}),
      ...(more.length ? { more: more.length } : {}),
      output: testOutput(test, output),
    };
  }
  return { ...explanation, ...(first_red ? { first_red } : {}) };
}

/** Old rows may have retained evidence but no explanation yet. */
export function explanationOf(entry) {
  return { ...(entry.explanation || explainRed({ ...entry, output: entry.output_path, tests: (entry.tests || []).map((test, i) => i === 0 && entry.tap_diagnostic ? { ...test, tap_diagnostic: entry.tap_diagnostic } : test) })), ...(entry.first_red ? { first_red: entry.first_red } : {}) };
}

export function redDetail(member, head, origin, explanation) {
  return { member, head, origin, explanation };
}

export function readRedReport(run) {
  if (!run?.red_report) return null;
  try {
    const report = JSON.parse(readFileSync(run.red_report, 'utf8'));
    return report?.commit === run.commit ? report : null;
  } catch { return null; }
}

const rank = row => row.member.startsWith('command:') ? 0 : 1;
export function orderedRedDetails(rows) {
  return [...rows].sort((a, b) => Number(b.origin === 'sweep') - Number(a.origin === 'sweep')
    || rank(a) - rank(b) || a.member.localeCompare(b.member));
}

export function firstRedWords(first, repo = 'memoro') {
  if (!first) return '';
  const short = commit => String(commit).slice(0, 7);
  if (first.kind === 'at') return `first red at ${short(first.commit)}${first.pr ? ` (${repo}#${first.pr})` : ''}`;
  if (first.kind === 'between') return `first red between ${first.range.map(short).join(' and ')}`;
  return `first seen at ${short(first.commit)}`;
}

export function redDetailLines(rows) {
  const sorted = orderedRedDetails(rows);
  const lines = sorted.slice(0, 5).map(({ member, explanation: e }) => {
    const subject = member.startsWith('command:') && e.exit_code != null ? `${member} (exit ${e.exit_code})`
      : e.line != null ? `${member}:${e.line}` : member;
    const values = ['expected', 'actual'].filter(key => Object.hasOwn(e, key)).map(key => `${key} ${oneLine(e[key])}`).join(', ');
    const cause = [e.name, e.cut ? `cut: ${oneLine(e.message)}` : oneLine(e.message), values].filter(Boolean).join(' — ')
      + (e.more ? ` (+${e.more} more failing)` : '');
    const output = e.output ? `${e.output}${existsSync(e.output) ? '' : ' (removed)'}` : 'none';
    return `mc:   ${[subject, cause, e.measured_head ? `measured at ${e.measured_head.slice(0, 7)}` : '', firstRedWords(e.first_red), `output ${output}`].filter(Boolean).join(' — ')}`;
  });
  if (sorted.length > 5) lines.push(`mc:   … and ${sorted.length - 5} more: mc deploy --json`);
  return lines;
}

/** One description per repair member, not the TAP parent suites that also
 * turn red. Use the same command selection as the mend handoff. */
export function failedCommandsOf(report) {
  return (report.extra_gates || []).filter(gate => !gate.ok && !gate.retry?.ok && !gate.unavailable
    && !(report.alone?.gates || []).some(alone => alone.name === gate.name && alone.outcome === 'passed'))
    .map(gate => {
      const alone = report.alone?.gates?.findLast(one => one.name === gate.name && one.outcome === 'failed');
      const final = alone?.measurement || (gate.retry?.failure ? gate.retry : gate);
      return { id: gate.id || gate.name, packageScript: gate.name, command: gate.command,
        exit_code: final.exit_code, failure: final.failure, output_path: final.output_path };
    });
}

export function commandCutsOf(report) {
  if (report.command_cuts) return report.command_cuts;
  const cuts = {};
  for (const gate of report.extra_gates || []) {
    const alone = report.alone?.gates?.findLast(one => one.name === gate.name);
    if (alone?.outcome === 'passed' || alone?.outcome === 'failed' || gate.retry?.ok) continue;
    const measured = gate.retry || gate;
    if (alone?.outcome === 'unmeasured' || measured.ran === false || measured.signal || measured.exit_code === 124) {
      cuts[`command:${gate.name}`] = report.reason || 'did not finish';
    }
  }
  return cuts;
}

export function detailsOfReport(report, head, origin = 'full') {
  const tests = report.candidate?.red_tests || [];
  const cuts = new Set([...(report.cut_files || []), ...(report.stalled_files || [])]);
  const files = [...new Set([...(report.candidate?.red_files || []), ...tests.map(test => test.file), ...cuts])].filter(Boolean);
  const commandCuts = commandCutsOf(report);
  return [
    ...files.map(file => redDetail(file, head, origin, explainRed({ file, tests: tests.filter(test => test.file === file),
      cut: cuts.has(file) ? report.reason || 'did not finish' : null, output: report.output_path }))),
    ...failedCommandsOf(report).map(command => redDetail(`command:${command.packageScript}`, head, origin, explainRed({ command, cut: commandCuts[`command:${command.packageScript}`] }))),
  ];
}

/** The exact report is preferred over a mend's older input. Legacy histories
 * have just names: use a retained entry when it belongs to that measurement,
 * otherwise say honestly that there was no diagnostic. */
export function detailsOfRun(run, mends = [], origin = 'full') {
  if (!run) return [];
  const report = readRedReport(run);
  const rows = Array.isArray(report?.red_details) ? report.red_details : report ? detailsOfReport(report, run.commit, origin) : [];
  const named = new Set([...(run.red || []), ...(run.cut_files || []), ...(run.stalled_files || [])]);
  for (const entry of mends) {
    const existing = rows.find(row => row.member === entry.file);
    if (entry.base !== run.commit) {
      // A sweep may have enriched a mend already open at a prior head.
      if (existing && entry.first_red && !entry.release_branch && !['landed', 'dropped'].includes(entry.state) && !existing.explanation.first_red) {
        existing.explanation.first_red = entry.first_red;
      }
      continue;
    }
    if (existing) {
      if (entry.first_red) existing.explanation.first_red = entry.first_red;
    } else if (named.has(entry.file) || entry.tests?.some(test => named.has(test.name))) {
      rows.push(redDetail(entry.file, run.commit, entry.origin || origin, explanationOf(entry)));
    }
  }
  for (const name of named) {
    // When the report gave file members, its assertion names (including TAP
    // parents) are already represented. Legacy rows may only have a name.
    if (rows.some(row => row.member === name) || (report && !name.startsWith('command:') &&
        (report.candidate?.red_tests || []).some(test => test.file && (test.name === name || test.name?.startsWith(name + ' › ') || test.file === name || name.endsWith('/' + test.file))))) continue;
    if (mends.some(entry => entry.base === run.commit && entry.tests?.some(test => test.name === name || test.name?.startsWith(name + ' › ')))) continue;
    const cut = [...(run.cut_files || []), ...(run.stalled_files || [])].includes(name);
    rows.push(redDetail(name, run.commit, origin, explainRed({ file: name, cut: cut ? run.reason || 'did not finish' : null })));
  }
  return orderedRedDetails(rows);
}

/** Keep measured evidence in preference to a compatibility fallback. */
export function mergeRedDetails(previous, next) {
  const rows = new Map((previous || []).map(row => [row.member, row]));
  for (const row of next) {
    const old = rows.get(row.member);
    if (old && old.head === row.head && row.explanation.message === NO_DIAGNOSTIC && old.explanation.message !== NO_DIAGNOSTIC) continue;
    if (old?.head === row.head && old.explanation.first_red && !row.explanation.first_red) {
      rows.set(row.member, { ...row, explanation: { ...row.explanation, first_red: old.explanation.first_red } });
    } else rows.set(row.member, row);
  }
  return orderedRedDetails([...rows.values()]);
}
