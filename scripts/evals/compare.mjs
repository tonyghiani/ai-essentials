/**
 * Before-and-after comparison of two real eval runs, so a setup change is kept
 * only when no task gets worse. The eval scripts take `--compare <report>` or
 * `--compare latest` (the newest saved report of the same kind) and print which
 * tasks regressed, i.e. passed fewer of their trials than in the baseline.
 *
 * A regression can show up in one trial of two, so `--compare` defaults to two
 * trials per task when `--trials` is not given.
 *
 * @typedef {{ passAt1: number }} IReportRow
 * @typedef {{ key: string, before: number | null, after: number | null, status: 'regressed' | 'fixed' | 'same' | 'new' | 'dropped' }} IComparison
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { stateDir } from '../lib/state.mjs';

export const COMPARE_DEFAULT_TRIALS = 2;

/**
 * @template {IReportRow} T
 * @param {T[]} before
 * @param {T[]} after
 * @param {(row: T) => string} keyOf
 * @returns {IComparison[]} One row per task in either report, regressions first.
 */
export function compareReports(before, after, keyOf) {
  const old = new Map(before.map((row) => [keyOf(row), row.passAt1]));
  const now = new Map(after.map((row) => [keyOf(row), row.passAt1]));
  const keys = [...new Set([...old.keys(), ...now.keys()])];
  const order = { regressed: 0, fixed: 1, new: 2, dropped: 3, same: 4 };
  return keys
    .map((key) => {
      const was = old.get(key) ?? null;
      const is = now.get(key) ?? null;
      /** @type {IComparison['status']} */
      let status = 'same';
      if (was === null) {
        status = 'new';
      } else if (is === null) {
        status = 'dropped';
      } else if (is < was) {
        status = 'regressed';
      } else if (is > was) {
        status = 'fixed';
      }
      return { key, before: was, after: is, status };
    })
    .sort((a, b) => order[a.status] - order[b.status]);
}

/**
 * @param {string} spec A report path, or `latest` for the newest saved report ending in `-<suffix>.json`.
 * @param {string} suffix
 * @returns {{ path: string, rows: IReportRow[] }}
 */
export function loadBaseline(spec, suffix) {
  let path = spec;
  if (spec === 'latest') {
    const dir = join(stateDir(), 'evals');
    const names = existsSync(dir) ? readdirSync(dir).filter((name) => name.endsWith(`-${suffix}.json`)).sort() : [];
    if (names.length === 0) {
      throw new Error(`no saved ${suffix} report to compare with; run once without --compare first`);
    }
    path = join(dir, names[names.length - 1]);
  }
  return { path, rows: JSON.parse(readFileSync(path, 'utf8')) };
}

/**
 * @param {string} baselinePath
 * @param {IComparison[]} rows
 * @returns {boolean} True when no task regressed.
 */
export function printComparison(baselinePath, rows) {
  const rate = (/** @type {number | null} */ value) => (value === null ? '  -  ' : value.toFixed(2));
  process.stdout.write(`\ncompared with ${baselinePath}\n`);
  for (const row of rows.filter((row) => row.status !== 'same')) {
    process.stdout.write(`${row.status.padEnd(9)} ${rate(row.before)} -> ${rate(row.after)}  ${row.key}\n`);
  }
  const regressed = rows.filter((row) => row.status === 'regressed').length;
  process.stdout.write(`${regressed} regressed, ${rows.filter((row) => row.status === 'same').length} unchanged\n`);
  return regressed === 0;
}
