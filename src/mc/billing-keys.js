/**
 * The two provider keys that paid sessions run on, in this computer's key
 * store under fixed names. `mc keys billing set <provider>` puts one there;
 * the billing gateway opens it and no caller can name another account.
 */
import { deleteSecret, getSecret, setSecret } from '../lib/keychain.js';

export const BILLING_KEY_ACCOUNTS = Object.freeze({ claude: 'mc-anthropic-api-key', codex: 'mc-openai-api-key' });

export const missingBillingKey = (provider) => (
  `no ${provider} API key in this computer's key store — mc keys billing set ${provider}`
);

/** `{ ok, key }`, or `{ ok: false, reason, message }` with the one line that says what to do. */
export async function readBillingApiKey(provider, { deps = {} } = {}) {
  if (!Object.hasOwn(BILLING_KEY_ACCOUNTS, provider)) return { ok: false, reason: 'unknown-provider', message: `no API key is kept for ${provider}` };
  let key;
  try {
    key = String(await (deps.getSecret || getSecret)(BILLING_KEY_ACCOUNTS[provider]) || '').trim();
  } catch {
    return { ok: false, reason: 'key-unreadable', message: `the key store did not give the ${provider} API key` };
  }
  return key ? { ok: true, key } : { ok: false, reason: 'key-missing', message: missingBillingKey(provider) };
}

/** Keep one. Returns where it went: the platform's key store, or `file`. */
export async function storeBillingApiKey(provider, value, { deps = {} } = {}) {
  return (deps.setSecret || setSecret)(BILLING_KEY_ACCOUNTS[provider], value);
}

export async function forgetBillingApiKey(provider, { deps = {} } = {}) {
  return (deps.deleteSecret || deleteSecret)(BILLING_KEY_ACCOUNTS[provider]);
}
