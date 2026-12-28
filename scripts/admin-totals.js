// Fixed trusted keys child: the totals credential is never read by the CLI
// parent, printed, or accepted in a command-line argument.
import { collectTotals, TOTAL_AREAS } from '../src/mc/admin-totals.js';
const [area, ...args] = process.argv.slice(2);
if (!TOTAL_AREAS.includes(area) || args.length > 1 || args.some(arg => arg !== '--json')) {
  process.stderr.write('mc: invalid totals request\n');
  process.exitCode = 2;
} else {
  process.exitCode = await collectTotals(area, process.env.ADMIN_TOTALS_KEY, { json: args.includes('--json') });
}
