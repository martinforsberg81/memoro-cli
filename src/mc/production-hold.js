/**
 * What keeps `production` still: the version on it is not green yet, or it is
 * green and has not had its answer. Main is not moved over it (Martin, 2026-12-26: "Main får INTE flyttas
 * till prod när vi har en pågående deploy process som är pausad i väntan på
 * besked från desken"; 2027-01-02: "Vi får absolut inte fortsätta kopiera in
 * main till prod"). Design: docs/technical/mc-deploy.md, "While a version is not green or waits".
 */
import { onlyFullRun, openRequest, readDeployMends } from './deploy-repair.js';
import { DEPLOYED, readDeploys } from './deploys.js';
import { deskItemId, PRODUCTION_REPAIRED_KIND, productionRepairedReference, readDeskItem } from './desk-items.js';
import { moveEnded, readMoves, shortSha } from './move-record.js';
import { mcHome, workRoot } from './paths.js';
import { readProductionRepairs, repairsIn } from './production-repair.js';

/**
 * `{ sha, why }` while main may not be moved to `production`, or null. A version
 * whose move ended untested holds it until it is tested, and carries `untested`:
 * what `production` has is tested and repaired again, with nothing taken from
 * main. The last version tested holds it while the desk has not said whether its repairs ship
 * (a deploy started since, or its item closed, is the answer), and while a
 * technical stop of its deploy is being repaired. A state that cannot be read throws:
 * the caller moves nothing on it.
 */
export function productionHold({ env = process.env, root = workRoot(env), historyRoot = mcHome(env) } = {}) {
  const moves = readMoves({ root: historyRoot });
  const last = moves.filter((move) => moveEnded(move) && move.head).at(-1);
  if (!last) return null;
  const sha = last.head;
  if (last.state !== 'tested') return { sha, untested: true, why: `${shortSha(sha)} is there and is not tested green yet` };
  const mend = openRequest(readDeployMends({ root }));
  if (mend && !onlyFullRun(mend) && mend.rows.some((row) => row.sha === sha)) {
    return { sha, why: `the deploy of ${shortSha(sha)} is being repaired` };
  }
  if (!repairsIn(last, { moves, records: readProductionRepairs({ root }).records }).length) return null;
  const since = Date.parse(last.ended_at);
  if (readDeploys(env).some((row) => row.outcome === DEPLOYED && Date.parse(row.started) >= since)) return null;
  const item = readDeskItem(deskItemId(PRODUCTION_REPAIRED_KIND, productionRepairedReference(sha), last.ended_at), { env });
  if (item?.state === 'closed') return null;
  return { sha, why: `${shortSha(sha)} is repaired and green, and waits for the desk's answer` };
}
