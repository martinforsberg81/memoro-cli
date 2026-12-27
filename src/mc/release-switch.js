/**
 * Whether memoro is released by tag (docs/technical/mc-deploy.md, "Release by tag").
 *
 * The machine's switch is a file in mc's own home and not a variable: the runner, every
 * session and a restart of the machine read the same answer, and a gate the runner starts
 * runs its tests in a home of its own, where the switch is off. The variable turns it on
 * for one process, and is how memoro's scripts are told.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { mcHome } from './paths.js';

export const TAG_VARIABLE = 'MEMORO_RELEASE_BY_TAG';
export const releaseSwitch = (env = process.env) => join(mcHome(env), 'release-by-tag');
export const tagMode = (env = process.env) => env[TAG_VARIABLE] === '1' || existsSync(releaseSwitch(env));
