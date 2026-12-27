// Stable OS-keychain account identifiers. Kept in a dependency-light module
// so trusted custody code does not import command, prompt, or tool adapters.
export const PRIMARY_AUTH_TOKEN_ACCOUNT = 'memoro-api-token';

// The program Memoro knows the primary token by: it opens the vault's addresses
// and nothing else.
export const VAULT_CLIENT = 'mc-vault';

export const ACCOUNTS = Object.freeze({
  TOKEN: PRIMARY_AUTH_TOKEN_ACCOUNT,
  PRIMARY_AUTH_TOKEN: PRIMARY_AUTH_TOKEN_ACCOUNT,
});
