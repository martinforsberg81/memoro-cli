/**
 * What the runner does with legal cases: it takes an approved one towards memoro's main, and nothing else. No
 * model writes that step, so it runs whatever the daily ceiling says. Writing, reading and translating a text is
 * the desk's work (`legal-desk.js`); the runner starts none of it.
 */
import { listCases, readCase } from './legal-case.js';
import { LEGAL_STOPPED } from './legal-stopped.js';
import { publicationDue, publishApproval } from './legal-publish.js';

export const legalName = (name) => `legal:${name}`;

/** The candidates of one pick, on memoro. `taken` names what is in flight or already passed over. */
export function legalWork({ repos, taken = new Set(), env = process.env, now = new Date(), stopped = LEGAL_STOPPED }) {
  if (stopped || !repos.includes('memoro')) return [];
  let cases = [];
  try { cases = listCases(env); } catch { return []; }
  return cases.flatMap((found) => {
    const name = legalName(found.name);
    if (taken.has(name) || !publicationDue(found, now)) return [];
    return [{ name, repo: 'memoro', kind: 'legal', variant: null, since: found.updated, resumed: false, legalCase: found.name, priority: 0 }];
  });
}

/** One step of one approved case: `{ ran, line }`, where `line` is what the runner says of it. */
export async function legalStep(caseName, { env = process.env, now = () => new Date(), publish = {} } = {}) {
  const done = await publishApproval(caseName, { env, now, deps: publish });
  if (!done) return { ran: false, line: readCase(env, caseName) ? 'nothing to publish' : 'the case is gone' };
  const said = { landed: 'the approval is on memoro\'s main', queued: `pull request ${done.pr} is queued in memoro`,
    relocated: 'the old wording was found where it stands now', failed: `the pull request failed and is tried again — ${done.problem}` };
  return { ran: true, line: said[done.state] };
}
