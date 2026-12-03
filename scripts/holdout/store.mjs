/**
 * Files in a branch's holdout directory, and the only views of them that leave
 * it: counts, requirement ids and a score. Scenario text and per-scenario
 * verdicts stay inside, because the agent implementing the change can see
 * anything a command prints.
 *
 *   scenarios.md   written by `ai-holdout write`
 *   meta.json      spec hash and when the scenarios were written
 *   diff.patch     the change the judge reads
 *   holdout.json   written by `ai-holdout judge`
 *
 * @typedef {{ id: string, verdict: 'pass' | 'fail' | 'unclear', mode: 'api' | 'code-read', evidence: string }} IVerdict
 * @typedef {{ judgedAt: string, specHash: string | null, base: string, mode: 'api' | 'code-read', modeReason: string | null, scenarios: IVerdict[] }} IHoldoutResult
 */

import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { holdoutDir } from '../lib/holdout.mjs';

export const SCENARIOS_FILE = 'scenarios.md';
export const META_FILE = 'meta.json';
export const RESULT_FILE = 'holdout.json';
export const DIFF_FILE = 'diff.patch';

const SCENARIO_HEADING = /^## (S\d+)\b/;
const COVERS_LINE = /^- covers:\s*(.*)$/i;

/**
 * @param {string} markdown
 * @returns {{ id: string, covers: string[] }[]}
 */
export function parseScenarios(markdown) {
  /** @type {{ id: string, covers: string[] }[]} */
  const scenarios = [];
  let current = null;
  for (const line of markdown.split('\n')) {
    const heading = SCENARIO_HEADING.exec(line);
    if (heading !== null) {
      current = { id: heading[1], covers: [] };
      scenarios.push(current);
    } else if (line.startsWith('## ')) {
      current = null;
    } else if (current !== null) {
      const covers = COVERS_LINE.exec(line);
      if (covers !== null) {
        current.covers = covers[1].split(',').map((id) => id.trim()).filter(Boolean);
      }
    }
  }
  return scenarios;
}

/**
 * @param {string} path
 * @returns {string} sha256 of the file, so a judge can tell the spec changed after the scenarios were written.
 */
export function fileHash(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

/**
 * @param {string} root
 * @param {string} branch
 * @returns {{ dir: string, scenarios: { id: string, covers: string[] }[] | null, meta: { specHash: string, spec: string, writtenAt: string } | null }}
 */
export function readScenarios(root, branch) {
  const dir = holdoutDir(root, branch);
  const path = join(dir, SCENARIOS_FILE);
  const metaPath = join(dir, META_FILE);
  return {
    dir,
    scenarios: existsSync(path) ? parseScenarios(readFileSync(path, 'utf8')) : null,
    meta: existsSync(metaPath) ? JSON.parse(readFileSync(metaPath, 'utf8')) : null,
  };
}

/**
 * @param {string} dir
 * @param {Record<string, unknown>} meta
 */
export function writeMeta(dir, meta) {
  writeFileSync(join(dir, META_FILE), `${JSON.stringify(meta, null, 2)}\n`, 'utf8');
}

/**
 * @param {string} root
 * @param {string} branch
 * @returns {{ passed: number, total: number, mode: string } | null} The branch's score, or null when it was never judged.
 */
export function holdoutScore(root, branch) {
  const path = join(holdoutDir(root, branch), RESULT_FILE);
  if (!existsSync(path)) {
    return null;
  }
  /** @type {IHoldoutResult} */
  const result = JSON.parse(readFileSync(path, 'utf8'));
  return {
    passed: result.scenarios.filter((scenario) => scenario.verdict === 'pass').length,
    total: result.scenarios.length,
    mode: result.mode,
  };
}
