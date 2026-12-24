/**
 * The name of memoro's `production` branch and what it refuses, for the doors
 * that only refuse. No imports: the merger's modules and `production-branch.js`
 * both read this, and the latter reads the gate, which reads the merger's.
 */
export const PRODUCTION_BRANCH = 'production';
export const PRODUCTION_REPO = 'memoro';
export const NO_PULLS = 'mc: production takes only the repairs mc asked for there — base this on main';

export const takesNoPulls = (repo, base) => repo === PRODUCTION_REPO && base === PRODUCTION_BRANCH;
