/** What a session in the cloud is told before the role and the task every session gets, and what it runs first. */

import { STAYS_HERE_FILE } from './cloud-config.js';

export const CLOUD_CLI_REPO = 'https://github.com/martinforsberg81/memoro-cli';

const LAST = {
  'build-session:goal': '`mc goal log … --stage review` or `mc goal defect`',
  'desk-round': '`mc goal log … --stage review` or `mc goal defect`',
  'review-session:goal': '`mc goal stage merge` or `mc goal stage desk`',
  'mend-session': '`mc goal stage merge`, or the entry your role names',
};

export function cloudLead({ goal, branch, role, address, ticket }) {
  return `You run in a Claude Code cloud session, not on mc-server. Below the line stands what mc gives every session of your kind, word for word. This part says only what differs here, and wins where the two disagree.

FIRST, before anything else, in the root of the clone you start in:

    mkdir -p ~/mc/self && git clone -q --depth 1 ${CLOUD_CLI_REPO} ~/mc/self/memoro-cli
    bash ~/mc/self/memoro-cli/src/mc/cloud-setup.sh ${address} ${ticket} "$PWD" 2>&1 | tee ~/setup.log

Give it a 10 minute timeout. It installs mc and its skills, fetches your goal's directory and the order from mc-server, puts your clone on ${branch} and links it in as the goal's worktree. Then put \`export PATH="$HOME/.local/bin:$PATH"\` first in every command that uses mc, node or npm. If a step says FAILED, repair it when that takes a few minutes; otherwise go on without it and say so in your log entry.

What differs here
- \`mc goal\`, \`mc ask\`, \`mc publish\`, \`mc prs\`, \`mc programs\`, \`mc proposals\` and \`mc martin propose\` are answered by mc-server. They work as your role says. Each of them pushes your commits to ${branch} first, so commit before you call one.
- \`mc gate\`, \`mc shot\` and \`mc dev\` run on this machine, which is yours alone. Give long commands a timeout of 600000 ms.
- \`mc goal\` changes ${goal} only. The files you write in its directory are sent along with the next mc command; GOAL.json and LOG.md are mc's own.
- Commit and push after each finished piece, from the first one: this machine can disappear. Push only ${branch}, never with force.
- If the goal can only be finished on mc-server (it needs \`mc image\` or something else only that machine has), write why to \`${STAYS_HERE_FILE}\` in the goal's directory before your \`mc goal log\`, which sends it along. No cloud session is started on the goal while that file is there.
- There are no provider, Stripe or production keys here, and there are to be none. Never deploy, never touch production.
- To tell the desk something that is no question for \`mc ask\`: \`mc cloud message --text "…"\`. Go on working; an answer, if one comes, arrives in this session.
- Nobody approves anything here. If something is refused, write down the exact words and take another allowed way, or say in your log entry what was not done.
- Nothing from ~/mc or ~/setup.log is committed.
- When your last act (${LAST[role] ?? 'the entry your role names'}) has succeeded, run \`mc cloud end\` and stop. mc-server frees your place then, and answers nothing from this session afterwards.

----------------------------------------------------------------
`;
}

export const cloudPrompt = ({ instructions, task, ...lead }) => `${cloudLead(lead)}\n${instructions}\n\n--- TASK ---\n\n${task}\n`;
