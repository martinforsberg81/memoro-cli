/** The durable record and calendar of desk signals passes. No session writes this store. */
import { join } from 'node:path';
import { homedir } from 'node:os';
import { martinDir, runnerDir } from './paths.js';
import { readDeskText } from './desk-budget.js';

export const signalsStatePath = env => join(runnerDir(env), 'signals.json');
export const signalsDir = env => join(martinDir(env), 'signals');
export const signalDay = date => date.toISOString().slice(0, 10);
export const earlierDay = (date, days) => signalDay(new Date(Date.parse(date) - days * 86_400_000));

export function readSignalsState(env, read = readDeskText) {
  const text = read(signalsStatePath(env));
  if (text == null) return { weekly: {}, critical: {}, interrupted: [] };
  const state = JSON.parse(text);
  if (!state.weekly || !state.critical || !Array.isArray(state.interrupted)) throw new Error('signals.json is unreadable');
  return state;
}

export function signalsPasses(state) {
  return [...Object.values(state.weekly), ...Object.values(state.critical), ...state.interrupted]
    .sort((a, b) => a.started_at.localeCompare(b.started_at));
}

export function signalsSince({ env, since, now, read = readDeskText }) {
  return signalsPasses(readSignalsState(env, read)).filter(pass => {
    // A live start has spent its date but has no news for the opening yet.
    if (!pass.ended_at) return false;
    const at = Date.parse(pass.updated_at || pass.ended_at);
    return at > Date.parse(since) && at <= now.getTime();
  }).map(({ before: _before, before_account: _account, ...pass }) => pass);
}

export function signalsLine(pass) {
  const label = `Signals: ${pass.kind} pass ${pass.date}`;
  const repairs = (pass.proposals || []).filter(x => x.repair?.outcome === 'released').length;
  const failed = (pass.proposals || []).filter(x => x.repair?.outcome === 'failed').length;
  if (!pass.ok) return `${label} failed — ${pass.reason || 'ended without an account'}${failed ? `, ${failed} repair failed` : ''}`;
  const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  const account = pass.account.startsWith(`${homedir()}/`) ? `~${pass.account.slice(homedir().length)}` : pass.account;
  if (pass.kind === 'critical') {
    const ordinary = pass.proposals.filter(x => !x.repair).length;
    return `${label} — ${count(pass.signals_read, 'critical signal')}, ${count(repairs, 'repair')} released${ordinary ? `, ${count(ordinary, 'proposal')} filed` : ''}${failed ? `, ${failed} repair failed` : ''} (${account})`;
  }
  return `${label} — ${count(pass.signals_read, 'signal')} read, ${count(repairs, 'repair')} released, ${count(pass.proposals.length, 'proposal')} filed${failed ? `, ${failed} repair failed` : ''} (${account})`;
}
