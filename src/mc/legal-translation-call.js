/**
 * What memoro's translation runtime runs for each model call (`LEGAL_TRANSLATION_COMMAND`): the call as JSON on
 * stdin, its answer as JSON on stdout, given by a session on a plan. `MC_LEGAL_CASE` names the case.
 */
import { answerTranslationCall } from './legal-session.js';

let input = '';
for await (const chunk of process.stdin) input += chunk;
try {
  process.stdout.write(JSON.stringify(await answerTranslationCall(JSON.parse(input), { name: process.env.MC_LEGAL_CASE, env: process.env })));
} catch (error) {
  process.stderr.write(`${error.message || error}\n`);
  process.exitCode = 1;
}
