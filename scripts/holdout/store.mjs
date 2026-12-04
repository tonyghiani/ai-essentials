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
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { holdoutDir } from '../lib/holdout.mjs';

/** The scenarios the author writes: `## S1` headings, each with a `- covers:` line. */
export const SCENARIOS_FILE = 'scenarios.md';
const META_FILE = 'meta.json';
/** The judge's verdict per scenario, rewritten by `ai-holdout judge` with mode and cost. */
export const RESULT_FILE = 'holdout.json';
/** The branch diff the judge reads. */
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
 *   `scenarios` is null until a write finished: meta.json is written last, and only with at least one scenario.
 */
export function readScenarios(root, branch) {
  const dir = holdoutDir(root, branch);
  const path = join(dir, SCENARIOS_FILE);
  const metaPath = join(dir, META_FILE);
  const meta = existsSync(metaPath) ? JSON.parse(readFileSync(metaPath, 'utf8')) : null;
  return {
    dir,
    scenarios: meta !== null && existsSync(path) ? parseScenarios(readFileSync(path, 'utf8')) : null,
    meta,
  };
}

/**
 * @param {string} dir
 * @returns {{ id: string, covers: string[] }[]} What the author just wrote, before meta.json marks the write finished.
 */
export function readWritten(dir) {
  const path = join(dir, SCENARIOS_FILE);
  return existsSync(path) ? parseScenarios(readFileSync(path, 'utf8')) : [];
}

/**
 * Forget the last finished write and its judgement, before a rewrite.
 *
 * @param {string} dir
 */
export function clearFinished(dir) {
  rmSync(join(dir, META_FILE), { force: true });
  rmSync(join(dir, RESULT_FILE), { force: true });
}

/**
 * @param {string} dir
 * @param {Record<string, unknown>} meta
 */
export function writeMeta(dir, meta) {
  writeFileSync(join(dir, META_FILE), `${JSON.stringify(meta, null, 2)}\n`, 'utf8');
}

/**
 * The total is the scenarios written, not the verdicts returned: a scenario the
 * judge skipped counts as not passed, and a verdict for an id nobody wrote counts
 * for nothing.
 *
 * @param {{ id: string }[]} scenarios
 * @param {Pick<IVerdict, 'id' | 'verdict'>[]} verdicts
 * @returns {{ passed: number, total: number }}
 */
export function scoreOf(scenarios, verdicts) {
  const passedIds = new Set(verdicts.filter((verdict) => verdict.verdict === 'pass').map((verdict) => verdict.id));
  return { passed: scenarios.filter((scenario) => passedIds.has(scenario.id)).length, total: scenarios.length };
}

/**
 * @param {string} root
 * @param {string} branch
 * @returns {{ passed: number, total: number, mode: string } | null} The branch's score, or null when it was never judged.
 */
export function holdoutScore(root, branch) {
  const { dir, scenarios } = readScenarios(root, branch);
  const path = join(dir, RESULT_FILE);
  if (scenarios === null || !existsSync(path)) {
    return null;
  }
  /** @type {IHoldoutResult} */
  let result;
  try {
    result = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    // A result the judge left half-written is no score; ai-work line must still print the rest.
    return null;
  }
  // Only a result the judge command finished carries its mode; a raw one from a killed run does not count.
  return typeof result.mode === 'string' && Array.isArray(result.scenarios) ? { ...scoreOf(scenarios, result.scenarios), mode: result.mode } : null;
}
