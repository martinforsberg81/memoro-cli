/**
 * What the runner does with legal cases: which of them have something to do now, and one step of one. A case
 * being prepared waits out a broken run and the desk's daily ceiling; an approved one is taken towards memoro's
 * main whatever the ceiling says, since no model writes it.
 */
import { deskBudget } from './desk-budget.js';
import { listCases, PREPARING, readCase } from './legal-case.js';
import { prepareStep } from './legal-prepare.js';
import { publicationDue, publishApproval } from './legal-publish.js';

export const legalName = (name) => `legal:${name}`;

/** The candidates of one pick, on memoro. `taken` names what is in flight or already passed over. */
export function legalWork({ repos, taken = new Set(), env = process.env, now = new Date(), read }) {
  if (!repos.includes('memoro')) return [];
  let spent = null;
  const ceilingReached = () => {
    // Settings or a ledger that cannot be read start nothing that spends.
    if (spent === null) { try { spent = deskBudget({ env, now, read }).held; } catch { spent = true; } }
    return spent;
  };
  let cases = [];
  try { cases = listCases(env); } catch { return []; }
  return cases.flatMap((found) => {
    const name = legalName(found.name);
    if (taken.has(name)) return [];
    if (PREPARING.includes(found.stage)) {
      if (found.retry_after && Date.parse(found.retry_after) > now.getTime()) return [];
      // The translation is memoro's runtime on provider keys of its own, so only the readings stop at the ceiling.
      if (found.stage !== 'translate' && ceilingReached()) return [];
    } else if (!publicationDue(found, now)) return [];
    return [{ name, repo: 'memoro', kind: 'legal', variant: null, since: found.updated, resumed: false, legalCase: found.name, priority: 0 }];
  });
}

/** One step of one case: `{ ran, line }`, where `line` is what the runner says of it. */
export async function legalStep(caseName, { env = process.env, now = () => new Date(), tools, publish = {} } = {}) {
  const found = readCase(env, caseName);
  if (!found) return { ran: false, line: 'the case is gone' };
  if (found.stage === 'approved') {
    const done = await publishApproval(caseName, { env, now, deps: publish });
    if (!done) return { ran: false, line: 'nothing to publish' };
    const said = { landed: 'the approval is on memoro\'s main', queued: `pull request ${done.pr} is queued in memoro`,
      relocated: 'the old wording was found where it stands now', failed: `the pull request failed and is tried again — ${done.problem}` };
    return { ran: true, line: said[done.state] };
  }
  const done = await prepareStep(caseName, { env, now, ...(tools ? { tools } : {}) });
  if (!done.ran) return { ran: false, line: 'nothing to prepare' };
  return { ran: true, line: done.ok ? `${done.step} done, next is ${done.stage}` : `${done.step} is tried again — ${done.problem}` };
}
