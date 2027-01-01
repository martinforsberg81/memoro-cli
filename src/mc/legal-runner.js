/**
 * The runner prepares and counter-reads outside rules and takes stored approvals towards memoro's main.
 * Model readings respect the desk ceiling; publishing a stored rule decision does not require a model.
 * The desk still writes, reads and translates legal texts (`legal-desk.js`).
 */
import { listCases, readCase } from './legal-case.js';
import { readRuleStep, ruleWorkDue } from './legal-rule-case.js';
import { deskBudget } from './desk-budget.js';
import { publicationDue, publishApproval } from './legal-publish.js';

export const legalName = (name) => `legal:${name}`;

/** The candidates of one pick, on memoro. `taken` names what is in flight or already passed over. */
export function legalWork({ repos, taken = new Set(), env = process.env, now = new Date() }) {
  if (!repos.includes('memoro')) return [];
  let cases = [];
  try { cases = listCases(env); } catch { return []; }
  return cases.flatMap((found) => {
    const name = legalName(found.name);
    if (taken.has(name)) return [];
    if (!publicationDue(found, now)) {
      if (!ruleWorkDue(found, now)) return [];
      try { if (deskBudget({ env, now }).held) return []; } catch { return []; }
    }
    return [{ name, repo: 'memoro', kind: 'legal', variant: null, since: found.updated, resumed: false, legalCase: found.name, priority: 0 }];
  });
}

/** One step of one legal case: `{ ran, line }`, where `line` is what the runner says of it. */
export async function legalStep(caseName, { env = process.env, now = () => new Date(), publish = {}, rules = {} } = {}) {
  const found = readCase(env, caseName);
  if (found && ruleWorkDue(found, now())) {
    try { if (deskBudget({ env, now: now() }).held) return { ran: false, line: 'desk ceiling reached' }; }
    catch (error) { return { ran: false, line: `desk ceiling unreadable — ${error.message}` }; }
    return readRuleStep(caseName, { env, now, deps: rules });
  }
  const done = await publishApproval(caseName, { env, now, deps: publish });
  if (!done) return { ran: false, line: readCase(env, caseName) ? 'nothing to publish' : 'the case is gone' };
  const said = { landed: 'the approval is on memoro\'s main', queued: `pull request ${done.pr} is queued in memoro`,
    relocated: 'the old wording was found where it stands now', failed: `the pull request failed and is tried again — ${done.problem}` };
  return { ran: true, line: said[done.state] };
}
