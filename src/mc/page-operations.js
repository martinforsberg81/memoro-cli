/** Repository-specific operational views; a port is an address, never a PR cell. */
import { mergeFailureSummary } from './merge-red.js';
import { deployBar } from './deploy-progress.js';
import { checkWords } from './deploy-check.js';
import { clip, width } from './status-render.js';
import { ageWords } from './page-cache.js';
import { clipCell, duration, stateTone } from './page-grid.js';

const one = (value) => String(value ?? '').replace(/[\r\n\t]+/gu, ' ').trim();
const age = (value) => value == null ? 'age unknown' : `${ageWords(value)} ago`;

/** Wrap detail text so a narrow terminal still exposes the whole stop reason. */
export function detail(lines, c, wide, indent, value, tone = ['grey']) {
  const room = wide - indent;
  let rest = one(value);
  while (rest) {
    let end = rest.length <= room ? rest.length : rest.lastIndexOf(' ', room);
    if (end <= 0) end = Math.min(room, rest.length);
    lines.push(`${' '.repeat(indent)}${c(rest.slice(0, end), ...tone)}`);
    rest = rest.slice(end).trimStart();
  }
}

/**
 * The one frame of the page (docs/technical/mc-ui.md, The frame). Its top rule holds the title and the facts, with the
 * section's key at the right; rows are indented under it; a bottom rule closes it. A frame with nothing to show beyond
 * its title is its top rule alone. The rules are orange, as DESK's are; the rounded session frames are the one other
 * component and are drawn by their own functions.
 *
 * `facts` is a string, or parts `{ text, styles, sep }` joined by ` · `; a part's `sep` replaces what goes before it
 * (for the first part, what follows the two spaces after the title).
 * They give way to the width: clipped to what the rule leaves, grey when clipped.
 */
export function frameTop(c, wide, title, facts = '', key = '') {
  const parts = (Array.isArray(facts) ? facts : [{ text: facts, styles: ['grey'] }]).filter((part) => part && part.text);
  const hint = key && wide - width(title) - width(key) >= 10 ? ` ${key} ` : '';
  const room = Math.max(0, wide - 8 - width(title) - width(hint) - 2);
  const sep = (part, index) => part.sep ?? (index ? ' · ' : '');
  const plain = parts.map((part, index) => `${sep(part, index)}${part.text}`).join('');
  const shown = !plain ? ''
    : width(plain) > room ? `  ${c(clip(plain, Math.max(1, room)), 'grey')}`
      : `  ${parts.map((part, index) => `${sep(part, index) ? c(sep(part, index), 'grey') : ''}${part.styles?.length ? c(part.text, ...part.styles) : part.text}`).join('')}`;
  const used = width(title) + (plain ? 2 + Math.min(width(plain), Math.max(1, room)) : 0);
  const rule = '─'.repeat(Math.max(0, wide - used - width(hint) - 7));
  return `  ${c('┌─ ', 'orange')}${c(title, 'bold')}${shown}${c(` ${rule}`, 'orange')}${hint ? c(hint, 'grey') : ''}${c('┐', 'orange')}`;
}

/** A frame's top rule, pushed. `summary` is its facts; the old name stays for the sections that draw it. */
export function panelHeading(lines, c, wide, name, summary = '', verb = '') {
  lines.push(frameTop(c, wide, name, summary, verb));
}

export function panelEnd(lines, c, wide) {
  lines.push(`  ${c('└' + '─'.repeat(wide - 4) + '┘', 'orange')}`);
}

/**
 * The bottom rule of the frame whose top rule is `lines[top]`, drawn only when
 * something was drawn under that rule: a frame with nothing beyond its title is
 * its top rule alone.
 */
export function frameEnd(lines, c, wide, top) {
  if (lines.length > top + 1) panelEnd(lines, c, wide);
}

const shortPath = (path) => String(path || '').replace(/^\/(?:Users|home)\/[^/]+/u, '~').replace(/^~\/mc\/programs\//u, '');

export function devLines(lines, c, wide, dev, expand) {
  const servers = dev?.servers || [];
  const queue = dev?.queue || [];
  panelHeading(lines, c, wide, 'DEV', !dev ? 'not read' : servers.length || dev?.queued
    ? [`${dev.running} running`, `${dev.leased} leased`, dev.starting && `${dev.starting} starting`, dev.queued && `${dev.queued} queued`].filter(Boolean).join(' · ')
    : 'none running', 'mc dev list');
  for (const server of servers) {
    const kind = String(server.kind || 'slot').toUpperCase().padEnd(5);
    const address = server.port ? `:${server.port}` : server.url || 'address unknown';
    const state = server.state || 'unknown';
    const stage = one(server.holder?.kind);
    const label = ['build', 'desk', 'review'].includes(stage) ? stage.toUpperCase() : stage;
    const prefix = `    ${kind} ${clipCell(address, 8).padEnd(8)} `;
    const stateCell = clipCell(state, 8).padEnd(8);
    const stageCell = clipCell(label, 7).padEnd(7);
    const warning = server.holder_gone ? ' · holder gone' : '';
    const pidText = server.pid ? `pid ${server.pid}` : '';
    const inlinePid = pidText && wide - prefix.length - stateCell.length - stageCell.length - 2 - warning.length - pidText.length - 3 >= 4;
    const pidSuffix = inlinePid ? ` · ${pidText}` : '';
    const room = wide - prefix.length - stateCell.length - stageCell.length - 2 - warning.length - pidSuffix.length;
    const name = clipCell(server.holder?.name || '', room);
    lines.push(`${c(prefix, 'grey')}${c(stateCell, ...stateTone(state))} ${c(stageCell, ...(server.holder_gone ? ['grey'] : []))} ${c(name, ...(server.holder_gone ? ['grey'] : []))}${warning ? ' · ' + c('holder gone', 'yellow') : ''}${c(pidSuffix, 'grey')}`.trimEnd());
    if (pidText && !inlinePid) detail(lines, c, wide, 6, pidText);
    if (expand) {
      detail(lines, c, wide, 12, [server.url, server.service, server.progress && `last used ${server.progress} ago`].filter(Boolean).join(' · '));
      detail(lines, c, wide, 12, [server.branch, shortPath(server.worktree)].filter(Boolean).join(' · '));
    }
  }
  if (queue.length) {
    detail(lines, c, wide, 4, `QUEUE · ${queue.length} waiting`, ['yellow']);
    const shown = expand ? queue : queue.slice(0, 3);
    for (const item of shown) {
      detail(lines, c, wide, 6, `${item.name || 'unknown holder'} · waited ${duration(item.waited_seconds)}`, ['yellow']);
      if (expand) detail(lines, c, wide, 8, [item.service, item.gate && 'gate', shortPath(item.worktree)].filter(Boolean).join(' · '));
    }
    if (shown.length < queue.length) detail(lines, c, wide, 6, `▸ ${queue.length - shown.length} more`);
  } else if (dev?.queued) detail(lines, c, wide, 4, `${dev.queued} queued · details unavailable`, ['yellow']);
}

/** Align operation labels and status; continuation lines stay in the status column. */
function operation(lines, c, wide, label, status = '', tone = ['grey'], { indent = 6, labelWide = 20 } = {}) {
  if (label.length > labelWide) {
    detail(lines, c, wide, indent, label, tone);
    if (status) detail(lines, c, wide, indent + labelWide + 3, status, tone);
    return;
  }
  const prefix = `${' '.repeat(indent)}${label.padEnd(labelWide)}   `;
  const wrapped = [];
  detail(wrapped, c, wide, prefix.length, status, tone);
  if (wrapped.length) {
    lines.push(c(prefix, ...tone) + wrapped[0].slice(prefix.length));
    lines.push(...wrapped.slice(1));
  } else detail(lines, c, wide, indent, label, tone);
}

/** Session-shaped frame with wrapped contents and a state-coloured border. */
function operationFrame(lines, c, wide, tone, draw) {
  const body = [];
  draw(body, wide - 4);
  const indent = 6;
  const room = Math.max(0, ...body.map(line => width(line) - indent));
  const prefix = ' '.repeat(indent);
  const rule = '─'.repeat(room + 2);
  lines.push(`${prefix}${c(`╭${rule}╮`, tone)}`);
  for (const line of body) lines.push(`${prefix}${c('│', tone)} ${line.slice(indent)}${' '.repeat(room - (width(line) - indent))} ${c('│', tone)}`);
  lines.push(`${prefix}${c(`╰${rule}╯`, tone)}`);
}

/** A phase marker, never a percentage: prepare, gate, then land. */
function mergeBar(state) {
  return { rebase: '[●··]', gate: '[━●·]', landing: '[━━●]' }[state] || '[···]';
}

export function mergesLines(lines, c, wide, merges, expand) {
  panelHeading(lines, c, wide, 'MERGE & DEPLOY', '', 'mc merge · mc deploy');
  for (const [index, repo] of (merges?.repos || []).entries()) {
    if (index) lines.push('');
    const active = repo.landings || [];
    const reds = repo.reds || [];
    const waiting = repo.waiting || [];
    const shown = waiting;
    const refs = shown.flatMap((item) => (item.prs || []).map((pr) => `#${pr.number}`));
    const unknown = shown.filter((item) => !item.prs?.length).length;
    detail(lines, c, wide, 4, `${repo.repo} · ${waiting.length} in queue`, ['orange', 'bold']);
    detail(lines, c, wide, 6, `Queue: ${refs.join(' ')}${unknown ? ` · ${unknown} PR unknown` : ''}`.trimEnd() + (!waiting.length ? ' empty' : ''));
    if (repo.pause) operation(lines, c, wide, 'paused', repo.pause.reason || repo.pause.kind, ['red']);
    if (repo.merger_stopped) operation(lines, c, wide, 'merger stopped', 'queue waiting', ['red']);
    if (!active.length && !repo.pause && !repo.merger_stopped) {
      const due = waiting.some((item) => !item.retry);
      operation(lines, c, wide, due ? 'waiting' : waiting.length ? 'scheduled retry' : 'idle',
        due ? 'ready for merger' : waiting.length ? 'deferred until retry eligibility' : 'no merge running');
    }
    for (const item of waiting.filter((entry) => entry.retry)) {
      const retry = item.retry;
      const eligible = new Date(retry.eligible_at).toLocaleString(undefined, {
        year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', timeZoneName: 'short',
      });
      const secs = retry.remaining_seconds;
      const remaining = secs >= 3600 ? `${Math.floor(secs / 3600)}h ${Math.floor((secs % 3600) / 60)}m`
        : secs >= 60 ? `${Math.floor(secs / 60)}m ${secs % 60}s` : `${secs}s`;
      detail(lines, c, wide, 6, `#${item.pr} retry delayed · ${retry.category}: ${retry.explanation}`, ['yellow']);
      detail(lines, c, wide, 8, `Eligible ${eligible} (in ${remaining}) · requeue ${retry.requeues}, offline ${retry.offline}`, ['yellow']);
      detail(lines, c, wide, 8, retry.next, ['yellow']);
      detail(lines, c, wide, 8, `Retry now: ${retry.retry_now}`, ['yellow']);
    }
    for (const item of active) {
      const refs = (item.prs || []).map((pr) => `#${pr.number}`).join(', ') || 'PR unknown';
      const label = `merging ${refs}`;
      const status = [item.state || 'unknown', item.progress, item.pid && `pid ${item.pid}`].filter(Boolean).join(' · ');
      operationFrame(lines, c, wide, 'green', (body, room) => {
        detail(body, c, room, 6, `${label} · ${status}`);
        detail(body, c, room, 6, `${mergeBar(item.phase ? item.state : null)} · ${item.phase || 'progress unknown'}`);
        if (item.batch_of) detail(body, c, room, 6, `with #${item.batch_of}`);
        if (expand) {
          detail(body, c, room, 6, item.name || item.title || '');
          if (item.title && item.title !== item.name) detail(body, c, room, 6, item.title);
          if (item.queue_age_seconds != null) detail(body, c, room, 6, `queued ${duration(item.queue_age_seconds)}`);
        }
      });
    }
    if (reds.length) {
      for (const item of reds) {
        const refs = (item.prs || []).map((pr) => `#${pr.number}`).join(', ') || 'PR unknown';
        const recovery = item.recovery || {};
        const status = recovery.state === 'running'
          ? ['recovery running', recovery.elapsed_seconds != null && duration(recovery.elapsed_seconds), recovery.tool, recovery.model,
            recovery.pid && `pid ${recovery.pid}`].filter(Boolean).join(' · ')
          : recovery.state === 'Martin' ? 'waits on Martin'
          : recovery.state === 'waiting' ? 'waiting for recovery' : 'no recovery session';
        operationFrame(lines, c, wide, 'red', (body, room) => {
          detail(body, c, room, 6, `failed ${refs}   ${[status, item.progress && `failed ${item.progress} ago`].filter(Boolean).join(' · ')}`, ['red']);
          detail(body, c, room, 6, mergeFailureSummary(item.said || item.reason), ['red']);
        });
      }
    }
    if (expand) {
      for (const item of waiting) {
        const refs = (item.prs || []).map((pr) => `#${pr.number}`).join(', ') || 'PR unknown';
        operation(lines, c, wide, refs, `${item.state || 'unknown'}${item.progress ? ` · ${item.progress}` : ''}`, stateTone(item.state));
        detail(lines, c, wide, 8, item.name || item.title || '');
      }
      detail(lines, c, wide, 6, `${repo.day_count || 0} merges in 24 h${repo.last ? ` · last ${age(repo.last.age_seconds)}${repo.last.pr ? ` · #${repo.last.pr}` : ''}` : ' · no landing yet'}`);
    }
  }
  if (expand) detail(lines, c, wide, 4, 'Merge stages: [●··] prepare · [━●·] gate · [━━●] land; not a percentage');
}

export function deployLines(lines, c, wide, production, expand) {
  detail(lines, c, wide, 4, 'DEPLOY · memoro · mc deploy', ['orange', 'bold']);
  const p = production || {};
  operation(lines, c, wide, 'LIVE', p.live
    ? `${p.live.short || p.live.commit || 'unknown'} · ${p.live.source === 'deploy' ? 'verified by deploy' : 'observed'} ${age(p.live.age_seconds)}`
    : 'unknown · no version reading', p.differs ? ['yellow'] : []);
  operation(lines, c, wide, 'RECORDED', p.sha
    ? `${p.short} · deployed ${age(p.age_seconds)} · ${checkWords(p, { checking: p.checking })}${p.evaluation ? ` · ${p.evaluation}` : ''}`
    : 'none', p.check === 'red' ? ['red'] : p.check === 'could-not-run' ? ['yellow'] : []);
  const attempt = p.running || p.failed || (p.attempt?.outcome === 'deployed' ? null : p.attempt);
  if (attempt) {
    const state = p.running ? (p.running.late ? 'no end recorded' : 'running') : p.failed ? 'failed' : attempt.outcome || 'unknown';
    operationFrame(lines, c, wide, p.running?.late || state === 'refused' ? 'yellow' : state === 'failed' ? 'red' : p.running ? 'green' : 'grey', (body, room) => {
      const identity = `ATTEMPT   ${attempt.short || 'unknown'} · ${state}`;
      const pid = p.running && !p.running.late && attempt.pid ? ` · pid ${attempt.pid}` : '';
      const header = `${identity} · ${age(attempt.age_seconds)}${pid}`;
      detail(body, c, room, 6, width(header) <= room - 6 ? header : `${identity}${pid}`);
      const progress = p.progress;
      const step = attempt.stopped_at || progress?.step || 'progress unknown';
      detail(body, c, room, 6, `${deployBar(progress?.stage, state)} · ${step}`,
        state === 'failed' ? ['red'] : ['grey']);
      // A refusal says why in the verdict lines it was given, and where the whole output is.
      if (!p.running && attempt.note) detail(body, c, room, 6, attempt.note, state === 'failed' ? ['red'] : ['yellow']);
      if (!p.running && attempt.output_path && !String(attempt.note || '').includes(attempt.output_path)) {
        detail(body, c, room, 6, `whole output: ${attempt.output_path}`, ['grey']);
      }
    });
  }
  // The preparation: the full run and the suites before the deployer, in a
  // process of its own — a lost terminal does not stop it.
  const prep = p.preparation;
  if (prep && !(prep.state === 'done' && p.sha === prep.sha)) {
    // A stopped one is a person's decision, not a fault: yellow, not red.
    const tone = prep.state === 'running' ? 'green' : prep.state === 'done' ? 'green' : prep.state === 'stopped' ? 'yellow' : 'red';
    operationFrame(lines, c, wide, tone, (body, room) => {
      const states = {
        running: `PREPARING ${prep.short} · ${prep.stage_words}`,
        done: prep.rehearsal_state && prep.rehearsal_state !== 'green'
          ? `PREPARED  ${prep.short} · done, not shipped`
          : `PREPARED  ${prep.short} · done, \`mc deploy\` ships it`,
        failed: `PREPARATION FAILED ${prep.short}`,
        interrupted: `PREPARATION INTERRUPTED ${prep.short} · \`mc deploy\` starts a new one`,
        stopped: `PREPARATION STOPPED ${prep.short}${prep.reason ? ` · ${prep.reason}` : ''} · \`mc deploy\` starts a new one`,
      };
      const pid = prep.state === 'running' && prep.pid ? ` · pid ${prep.pid}` : '';
      const since = prep.age_seconds == null ? '' : ` · started ${age(prep.age_seconds)}`;
      detail(body, c, room, 6, `${states[prep.state] || prep.state}${since}${pid}`);
      if (prep.holds) detail(body, c, room, 6, prep.holds);
      if (prep.error) detail(body, c, room, 6, prep.error, ['red']);
      if (prep.rehearsal) detail(body, c, room, 6, prep.rehearsal, prep.rehearsal_state === 'red' ? ['red'] : prep.rehearsal_state === 'could-not-run' ? ['yellow'] : []);
      if (prep.output_dir && prep.state !== 'done') detail(body, c, room, 6, `whole output of each suite: ${prep.output_dir}`, ['grey']);
      if (prep.state === 'running' && prep.progress) {
        detail(body, c, room, 6, `${prep.progress}${prep.progress_age_seconds == null ? '' : ` · said ${age(prep.progress_age_seconds)}`}`);
      }
    });
  }
  // The typed deploy that waits on a round, or why it shipped nothing.
  const standing = p.standing;
  if (standing) {
    const first = lines.length;
    operationFrame(lines, c, wide, ['withdrawn', 'nothing', 'paused'].includes(standing.state) ? 'yellow' : 'green', (body, room) => {
      detail(body, c, room, 6, standing.link && c('x', 'blue') !== 'x' ? standing.line.replace(standing.link, 'open GitHub') : standing.line);
    });
    if (standing.link && c('x', 'blue') !== 'x') {
      for (let i = first; i < lines.length; i++) lines[i] = lines[i].replace('open GitHub', `\u001b]8;;${standing.link}\u001b\\open GitHub\u001b]8;;\u001b\\`);
    }
  }
  for (const round of p.interrupted || []) {
    detail(lines, c, wide, 4,
      `interrupted gate round · ${round.repo || 'unknown'} ${round.mode || ''} · pid ${round.pid ?? '?'} ended without an end record · started ${age(round.age_seconds)}`.replace(/ {2,}/gu, ' '),
      ['yellow']);
  }
  if (!attempt && !(prep && prep.state === 'running') && !['waiting', 'preparing', 'release'].includes(standing?.state)) operation(lines, c, wide, 'idle', 'no deploy running');
  if (p.differs) detail(lines, c, wide, 4, 'version mismatch · live and recorded commits differ', ['yellow']);
  if (expand) {
    if (p.build) detail(lines, c, wide, 4, `recorded build ${p.build}${p.at ? ` · ${p.at}` : ''}`);
    if (p.live?.build) detail(lines, c, wide, 4, `live build ${p.live.build}`);
  }
}
