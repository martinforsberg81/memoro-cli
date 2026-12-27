#!/usr/bin/env node
// The advisory evaluation is a runner-owned production operation.
if (process.env.MC_HEADLESS === '1') {
  process.stderr.write('deploy-evaluation-run.js is started by the runner and refused to a headless session.\n');
  process.exit(2);
}
const { executeEvaluation, runWorldAtDeploy } = await import('./deploy-evaluation.js');
const controller = new AbortController();
const stop = () => controller.abort();
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
try {
  await executeEvaluation(JSON.parse(process.argv[2] || '{}'), {
    run: (row, env) => runWorldAtDeploy(row, env, { signal: controller.signal }),
  });
} finally {
  process.off('SIGTERM', stop);
  process.off('SIGINT', stop);
}
