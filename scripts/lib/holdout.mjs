/**
 * Where holdout scenarios live: outside every repository and outside the state
 * directory, because a delegated run may read and write the state directory and
 * the agent implementing a change must never see the scenarios that judge it.
 * policy/guardrails.json lists the default root under `hidden`; the permission,
 * sandbox and guard rules generated from it keep agent sessions out.
 * AI_ESSENTIALS_HOLDOUT overrides the root so tests never touch the real one.
 */

import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { repoKey } from './repo.mjs';

/** @returns {string} Absolute path of the holdout root. */
export function holdoutRoot() {
  return process.env.AI_ESSENTIALS_HOLDOUT ?? join(homedir(), '.ai-essentials', 'holdout');
}

/**
 * @param {string} root Repository top level.
 * @param {string} branch
 * @returns {string} The branch's holdout directory, created on demand.
 */
export function holdoutDir(root, branch) {
  const dir = join(holdoutRoot(), repoKey(root).replaceAll('/', '__'), branch.replaceAll('/', '__'));
  mkdirSync(dir, { recursive: true });
  return dir;
}
