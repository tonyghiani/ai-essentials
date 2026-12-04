#!/usr/bin/env node
/**
 * Hidden acceptance scenarios for a change, written from its spec before the
 * code and judged after the implementing agent stops.
 *
 *   write --spec <SPEC.md> [--force] [--cwd <dir>]   write the branch's scenarios; prints count and requirement ids only
 *   judge [--base <ref>] [--print-score] [--cwd <dir>]
 *                                                    judge the branch against them; prints the mode, and the score only
 *                                                    with --print-score (ai-delegate, which reports to the user)
 *   score [--cwd <dir>]                              passed and total of the last judgement, or skipped
 *
 * The agent implementing the change runs with deny rules, a sandbox and a guard
 * pattern that keep it out of the holdout directory (`hidden` in
 * policy/guardrails.json). So the author and the judge are separate `claude -p`
 * processes started without user settings: those rules, and the user's hooks,
 * do not load there, and the holdout directory is added as a working directory.
 * Their output is counts, requirement ids and a mode, never scenario text or a
 * per-scenario verdict.
 *
 * The score reaches the user through ai-delegate's summary, the final report and
 * `ai-work line`, and only once the code is final. A failed scenario is never fed
 * back to the agent: a holdout the agent can iterate against stops being one. So
 * inside an unattended run (AI_ESSENTIALS_ENFORCE_LEDGER=1) only a plain `write`
 * is allowed; judging, scoring and rewriting wait for the wrapper, after the
 * agent has stopped.
 */

import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createServer } from 'node:net';
import { pathToFileURL } from 'node:url';
import { defaultBase, git, repoRoot } from '../lib/repo.mjs';
import { appStart, appStatus, appStop } from '../verify/app.mjs';
import { currentBranch, registeredBase } from '../work/branches.mjs';
import { ledgerEnforced } from '../work/tasks.mjs';
import { DIFF_FILE, RESULT_FILE, SCENARIOS_FILE, clearFinished, fileHash, holdoutScore, readScenarios, readWritten, writeMeta } from './store.mjs';

/** Caps agreed for the hidden processes: at most about 4 USD of holdout work per spec. */
const WRITE_CAPS = { maxTurns: 15, budgetUsd: 1 };
const JUDGE_CAPS = { maxTurns: 40, budgetUsd: 3 };
const CLAUDE_TIMEOUT_MS = 30 * 60 * 1000;
const MAX_SCENARIOS = 8;

/**
 * @param {string} message
 * @param {number} [code]
 * @returns {never}
 */
function fail(message, code = 1) {
  process.stderr.write(`ai-holdout: ${message}\n`);
  process.exit(code);
}

/**
 * @param {string} flag
 * @returns {string | undefined}
 */
function flagValue(flag) {
  const index = process.argv.indexOf(flag);
  return index === -1 ? undefined : process.argv[index + 1];
}

/** @param {Record<string, unknown>} value */
function print(value) {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

/** @returns {boolean} */
function claudeAvailable() {
  return spawnSync('claude', ['--version'], { encoding: 'utf8' }).status === 0;
}

/**
 * Run one hidden Claude process. User settings are left out so the deny rules
 * on the holdout directory and the user's hooks do not apply; project and local
 * settings of the repo still load.
 *
 * @param {{ root: string, dir: string, prompt: string, tools: string[], caps: { maxTurns: number, budgetUsd: number } }} options
 * @returns {{ ok: true, costUsd: number | null } | { ok: false, error: string }}
 */
function runHidden({ root, dir, prompt, tools, caps }) {
  const result = spawnSync(
    'claude',
    [
      '-p',
      '--setting-sources', 'project,local',
      '--add-dir', dir,
      '--permission-mode', 'acceptEdits',
      '--allowedTools', tools.join(','),
      '--max-turns', String(caps.maxTurns),
      '--max-budget-usd', String(caps.budgetUsd),
      '--output-format', 'json',
    ],
    { cwd: root, input: prompt, encoding: 'utf8', timeout: CLAUDE_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024 },
  );
  if (result.status !== 0) {
    return { ok: false, error: (result.stderr || result.error?.message || `claude exited ${result.status}`).trim().split('\n').slice(-3).join(' ') };
  }
  let costUsd = null;
  try {
    costUsd = JSON.parse(result.stdout).total_cost_usd ?? null;
  } catch {
    // A non-JSON result still means the run finished; the cost is only reported.
  }
  return { ok: true, costUsd };
}

/**
 * @param {{ spec: string, root: string, dir: string }} input
 * @returns {string}
 */
function writePrompt({ spec, root, dir }) {
  return [
    'You write hidden acceptance scenarios for a change that another agent will implement. That agent never sees them; a separate judge checks its work against them afterwards.',
    `Read the spec at ${spec}. Read code in ${root} only as far as you need to name real routes, endpoints or commands.`,
    `Write ${join(dir, SCENARIOS_FILE)} and nothing else. Change no other file.`,
    `One scenario per observable behaviour in the spec's Requirements and Edge cases, at most ${MAX_SCENARIOS}. Skip requirements nothing outside the code can observe (wording, docs, internal structure).`,
    'Describe behaviour from the outside, as a user or caller would see it. Do not reuse the names of tests or tasks from the spec.',
    'Use exactly this format for each scenario:',
    '',
    '## S<n> <short title>',
    '- covers: <requirement and edge-case ids from the spec, comma-separated>',
    '- given: <state before>',
    '- when: <action>',
    '- then: <observable result>',
    '- proof: <one curl command against the running app, writing {url} for its base URL; or code-read when no request can show it>',
    '',
    'Reply with only the word done.',
  ].join('\n');
}

/**
 * @param {{ root: string, dir: string, base: string, mode: 'api' | 'code-read', url: string | null }} input
 * @returns {string}
 */
function judgePrompt({ root, dir, base, mode, url }) {
  return [
    'You judge whether a change meets acceptance scenarios that the agent who made it never saw.',
    `Scenarios: ${join(dir, SCENARIOS_FILE)}. The change: ${join(dir, DIFF_FILE)} (git diff ${base}...HEAD) in the repository at ${root}.`,
    mode === 'api'
      ? `The app built from this change is running at ${url}. For each scenario with a curl proof, replace {url} with ${url}, run it, and judge from the response. When a scenario has no proof command or its call cannot run, judge it by reading the diff, the code it touches and its tests, and say so.`
      : 'No app is running. Judge each scenario by reading the diff, the code it touches and its tests.',
    'Verdicts: pass when the evidence shows the behaviour, fail when it shows otherwise, unclear when you cannot tell. Do not give the change the benefit of the doubt.',
    `Write ${join(dir, RESULT_FILE)} as JSON and change no other file:`,
    '{"scenarios":[{"id":"S1","verdict":"pass|fail|unclear","mode":"api|code-read","evidence":"<the command and what it returned, or the file and line that decides it>"}]}',
    'Reply with only the word done.',
  ].join('\n');
}

/** @param {string} root @param {string} branch */
function write(root, branch) {
  const specArg = flagValue('--spec');
  if (specArg === undefined || !existsSync(specArg)) {
    fail('write needs --spec pointing at the SPEC.md');
  }
  const spec = resolve(/** @type {string} */ (specArg));
  const existing = readScenarios(root, branch);
  if (existing.scenarios !== null && existing.scenarios.length > 0 && !process.argv.includes('--force')) {
    const specChanged = existing.meta !== null && existing.meta.specHash !== fileHash(spec);
    print({ ok: true, reused: true, count: existing.scenarios.length, covers: coverage(existing.scenarios), specChanged });
    return;
  }
  if (!claudeAvailable()) {
    print({ ok: false, skipped: true, reason: 'the claude CLI is not installed; holdouts need it whichever tool implements the change' });
    process.exit(2);
  }
  mkdirSync(existing.dir, { recursive: true });
  // A rewrite starts unfinished: no meta.json until it succeeds, and no score judged against the old scenarios.
  clearFinished(existing.dir);
  const run = runHidden({ root, dir: existing.dir, prompt: writePrompt({ spec, root, dir: existing.dir }), tools: ['Read', 'Grep', 'Glob', 'Write'], caps: WRITE_CAPS });
  const written = readWritten(existing.dir);
  if (!run.ok || written.length === 0) {
    // A half-written file must not pass for scenarios on the next run.
    rmSync(join(existing.dir, SCENARIOS_FILE), { force: true });
    fail(run.ok ? 'the author finished without writing any scenario' : run.error);
  }
  writeMeta(existing.dir, { spec, specHash: fileHash(spec), writtenAt: new Date().toISOString(), costUsd: run.costUsd });
  print({ ok: true, reused: false, count: written.length, covers: coverage(written), costUsd: run.costUsd });
}

/** @param {{ covers: string[] }[]} scenarios @returns {string[]} */
function coverage(scenarios) {
  return [...new Set(scenarios.flatMap((scenario) => scenario.covers))].sort();
}

/** @returns {Promise<number>} A port nothing listens on right now. */
async function freePort() {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  server.close();
  await once(server, 'close');
  return typeof address === 'object' && address !== null ? address.port : 0;
}

/**
 * Use this checkout's app when it runs, start it when the contract says how,
 * and judge by reading the code otherwise. `started` is true whenever a process
 * was launched, ready or not, because whoever launched it must stop it.
 *
 * @param {string} root
 * @param {{ appStatus: typeof appStatus, appStart: typeof appStart, freePort: () => Promise<number> }} [app]
 * @returns {Promise<{ mode: 'api' | 'code-read', url: string | null, reason: string | null, started: boolean }>}
 */
export async function pickMode(root, app = { appStatus, appStart, freePort }) {
  const status = await app.appStatus({ cwd: root });
  if (status.status === 'not-configured') {
    return { mode: 'code-read', url: null, reason: status.reason, started: false };
  }
  if (status.status === 'running-here' && status.url !== null) {
    return { mode: 'api', url: status.url, reason: null, started: false };
  }
  // Another checkout's instance serves other code; this change needs its own, beside it on a free port.
  const start = status.status === 'running-elsewhere'
    ? await app.appStart({ cwd: root, forceNew: true, port: await app.freePort() })
    : await app.appStart({ cwd: root });
  if (start.status === 'started' && start.ready !== false) {
    const after = await app.appStatus({ cwd: root });
    const url = 'url' in after ? after.url : null;
    return url === null
      ? { mode: 'code-read', url: null, reason: 'the app started but reported no URL', started: true }
      : { mode: 'api', url, reason: null, started: true };
  }
  const launched = start.status === 'started' || ('pid' in start && start.pid !== null);
  return { mode: 'code-read', url: null, reason: `app did not start (${start.status}${'reason' in start ? `: ${start.reason}` : ''})`, started: launched };
}

/** @param {string} root @param {string} branch */
async function judge(root, branch) {
  const { dir, scenarios, meta } = readScenarios(root, branch);
  if (scenarios === null || scenarios.length === 0) {
    print({ ok: true, skipped: true, reason: 'no scenarios for this branch; run ai-holdout write first' });
    return;
  }
  if (!claudeAvailable()) {
    print({ ok: false, skipped: true, reason: 'the claude CLI is not installed' });
    process.exit(2);
  }
  const base = flagValue('--base') ?? registeredBase(root, branch) ?? defaultBase(root) ?? 'HEAD';
  writeFileSync(join(dir, DIFF_FILE), git(root, ['diff', `${base}...HEAD`]) ?? '', 'utf8');
  rmSync(join(dir, RESULT_FILE), { force: true });
  const mode = await pickMode(root);
  // fail() exits at once, so the app this judge started is stopped before any failure is reported.
  let outcome;
  try {
    outcome = judgeRun({ root, dir, meta, base, mode });
  } catch {
    // The error text can quote the result file, which holds verdicts: never print it.
    outcome = { error: 'the judge run failed or wrote a result that is not valid JSON' };
  } finally {
    if (mode.started) {
      await appStop({ cwd: root });
    }
  }
  if ('error' in outcome) {
    // Whatever the hidden process left is not a judgement this command vouches for.
    rmSync(join(dir, RESULT_FILE), { force: true });
    fail(outcome.error);
  }
  const score = process.argv.includes('--print-score') ? { score: holdoutScore(root, branch) } : {};
  print({ ok: true, judged: true, scenarios: outcome.judged, mode: mode.mode, modeReason: mode.reason, costUsd: outcome.costUsd, ...score });
}

/**
 * @param {{ root: string, dir: string, meta: { spec?: string, specHash?: string } | null, base: string, mode: Awaited<ReturnType<typeof pickMode>> }} input
 * @returns {{ judged: number, costUsd: number | null } | { error: string }}
 */
function judgeRun({ root, dir, meta, base, mode }) {
  const run = runHidden({
    root,
    dir,
    prompt: judgePrompt({ root, dir, base, mode: mode.mode, url: mode.url }),
    tools: ['Read', 'Grep', 'Glob', 'Write', ...(mode.mode === 'api' ? ['Bash(curl *)'] : [])],
    caps: JUDGE_CAPS,
  });
  if (!run.ok) {
    return { error: run.error };
  }
  const resultPath = join(dir, RESULT_FILE);
  if (!existsSync(resultPath)) {
    return { error: 'the judge finished without writing a result' };
  }
  const result = JSON.parse(readFileSync(resultPath, 'utf8'));
  const specHash = meta?.spec !== undefined && existsSync(meta.spec) ? fileHash(meta.spec) : null;
  writeFileSync(
    resultPath,
    `${JSON.stringify({ judgedAt: new Date().toISOString(), specHash, specChangedSinceWrite: specHash !== null && specHash !== meta?.specHash, base, mode: mode.mode, modeReason: mode.reason, costUsd: run.costUsd, scenarios: result.scenarios }, null, 2)}\n`,
    'utf8',
  );
  return { judged: result.scenarios.length, costUsd: run.costUsd };
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const [command] = process.argv.slice(2);
  const rewrites = command === 'write' && process.argv.includes('--force');
  if (ledgerEnforced() && (command !== 'write' || rewrites)) {
    fail('inside an unattended run only a plain `ai-holdout write` is allowed; ai-delegate judges after the agent stops', 3);
  }
  const root = repoRoot(flagValue('--cwd') ?? process.cwd());
  const branch = root === null ? null : currentBranch(root);
  if (root === null || branch === null) {
    fail('not on a branch inside a git repository');
  }
  if (command === 'write') {
    write(/** @type {string} */ (root), /** @type {string} */ (branch));
  } else if (command === 'judge') {
    await judge(/** @type {string} */ (root), /** @type {string} */ (branch));
  } else if (command === 'score') {
    print(holdoutScore(/** @type {string} */ (root), /** @type {string} */ (branch)) ?? { skipped: true, reason: 'not judged' });
  } else {
    fail('usage: ai-holdout write --spec <SPEC.md> [--force] | ai-holdout judge [--base <ref>] | ai-holdout score  [--cwd <dir>]');
  }
}
