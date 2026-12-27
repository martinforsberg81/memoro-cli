/**
 * Sign-in to Memoro for one of mc's own commands (`mc me`).
 *
 * mc makes a verifier, prints the address of a page with the verifier's
 * SHA-256, and waits for the code that page shows an admitted account. The
 * code and the verifier are exchanged for a token that opens that command's
 * own door and nothing else. The verifier never leaves this process except in
 * the exchange, so a code works only in the terminal that printed the address.
 *
 * The server decides which tools exist and whose account each admits (memoro's
 * src/auth/tool-sign-in.js). Another command signs in this way by its own
 * `tool` and keychain `account` here, and one entry in that list.
 */
import { createHash, randomBytes } from 'node:crypto';
import { hostname, platform, release } from 'node:os';

import { setSecret } from '../lib/keychain.js';
import { promptLine } from '../lib/prompt.js';

const CODE_PATH = '/auth/code';
const EXCHANGE_PATH = '/api/auth/tool-code';
/** The code as the page shows it: twelve characters, with or without the hyphens. */
const CODE = /^[0-9A-Z]{12}$/u;
const TRIES = 3;

/** What the account's list of sign-ins calls this one. */
function thisComputer() {
  return {
    device_name: hostname().trim().replace(/\.local$/u, '').slice(0, 60) || 'unknown host',
    device_os: `${platform()} ${release()}`.slice(0, 16),
  };
}

/**
 * Print the address, take the code, keep the token under `account`. Returns
 * the exit code. Neither the verifier nor the token is ever printed.
 */
export async function signInTool({ tool, account, baseUrl, who, success }, { stdout, stderr, deps = {} }) {
  const say = (line, code) => { stderr.write(`mc: ${line}\n`); return code; };
  if (!(deps.interactive ?? process.stdin.isTTY)) return say('signing in needs a terminal to paste the code in', 2);

  const verifier = (deps.randomBytes || randomBytes)(32).toString('hex');
  const address = new URL(CODE_PATH, baseUrl);
  address.searchParams.set('tool', tool);
  address.searchParams.set('challenge', createHash('sha256').update(verifier).digest('hex'));
  stdout.write(`Open this address in your browser, signed in as ${who}:\n\n  ${address}\n\n`);

  for (let left = TRIES; left > 0; left -= 1) {
    const pasted = String(await (deps.promptLine || promptLine)('Your code: ') || '').replace(/[\s-]/gu, '').toUpperCase();
    if (!pasted) return say('no code was given — nothing was stored', 1);
    if (!CODE.test(pasted)) {
      say('that is not a code from the page', 1);
      continue;
    }
    const answer = await exchange(new URL(EXCHANGE_PATH, baseUrl), { tool, code: pasted, verifier, ...thisComputer() }, deps);
    if (answer.status === 201 && typeof answer.body?.token === 'string' && answer.body.token) {
      try {
        await (deps.setSecret || setSecret)(account, answer.body.token);
      } catch {
        return say('the key store did not keep the sign-in — nothing was stored', 1);
      }
      stdout.write(`${success}\n`);
      return 0;
    }
    if (answer.status === 0) return say('could not reach Memoro — nothing was stored', 1);
    if (answer.status === 404) return say('Memoro does not have this sign-in yet — try again after its next deploy', 2);
    if (answer.status === 429) return say('too many tries — sign in again in 15 minutes', 1);
    if (answer.status !== 401) return say(`Memoro answered HTTP ${answer.status} — nothing was stored`, 1);
    say('that code does not work: it is used, older than ten minutes, or from another terminal\'s address', 1);
    if (left > 1) stdout.write('Reload the page for a new code.\n');
  }
  return say('not signed in — nothing was stored', 1);
}

/** The code goes to the address mc was given and nowhere else: no redirect is followed. */
async function exchange(url, body, deps) {
  try {
    const response = await (deps.fetch || globalThis.fetch)(url.toString(), {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(20_000),
    });
    return { status: response.status, body: await response.json().catch(() => null) };
  } catch {
    return { status: 0, body: null };
  }
}
