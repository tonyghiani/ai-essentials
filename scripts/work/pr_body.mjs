#!/usr/bin/env node
/**
 * Validate and stage the body of a draft PR. The body is the description written
 * with the pr-description-template skill; this refuses one that drifted from the
 * template (no summary heading, something above it, no proof of done).
 *
 * A description without a proof section gets one built from what the run
 * recorded: the evidence on the passed ledger tasks and proof.md, the markdown
 * `ai-proof attach` (or publish) wrote. A description that carries its own section keeps it,
 * which is how a change with nothing to run says why in one sentence.
 *
 *   node scripts/work/pr_body.mjs [--cwd <dir>] [--description <file>] [--out <file>]
 *   node scripts/work/pr_body.mjs --check <file>
 *
 * Defaults come from the spec directory of the current branch:
 *   pr-description.md  in,  pr-body.md  out.
 *
 * The template is checked here, by code, because a request in a skill gets
 * paraphrased whenever an agent takes the shortest path to a PR. Two other layers
 * back it up: open-draft-pr runs --check before pushing, and the guard hook refuses
 * a PR from an agent branch whose body lacks the template headings.
 */

import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { changedFiles, repoRoot } from '../lib/repo.mjs';
import { currentBranch, specDir } from './branches.mjs';
import { readLedger } from './tasks.mjs';

/**
 * @param {string} specDirPath
 * @returns {string} Where `ai-proof` writes the markdown for the PR body.
 */
export function proofMarkdownPath(specDirPath) {
  return join(specDirPath, 'proof.md');
}

const SUMMARY = '## 📓 Summary';
const PROOF = '## ✅ Proof of done';

/** Headings the pr-description-template skill requires, icons included. Screenshots and testing are optional and not checked. */
export const TEMPLATE_HEADINGS = [SUMMARY, PROOF];

/** A section body that says nothing, such as "N/A": the reason proof does not apply is the content. */
const PLACEHOLDER = /^(n\/?a|none|tbd|todo|-|\.\.\.)\.?$/i;

/** Files a user sees. Tests, stories, snapshots and mocks change no pixels. */
const UI_FILE = /\.(tsx|jsx|css|scss|html|vue|svelte)$/;
const NOT_UI_FILE = /(\.(test|spec|stories)\.|__snapshots__|__mocks__|\.d\.ts$)/;
/** The one line that excuses a UI change from showing a screenshot or recording. */
const NO_UI_PROOF = /^No screenshot or recording:\s*\S/m;
const MEDIA_IN_PROOF = /!\[[^\]]*\]\(|github\.com\/user-attachments\//;

/**
 * A change to files a user sees needs a screenshot or recording in its proof, or
 * one line saying why not.
 *
 * @param {string[]} files Repo-relative paths the change touches.
 * @param {string} description The description with its proof section built in.
 * @returns {string | null} What is missing, or null.
 */
export function uiProofProblem(files, description) {
  const ui = files.filter((file) => UI_FILE.test(file) && !NOT_UI_FILE.test(file));
  if (ui.length === 0) {
    return null;
  }
  const proof = proofSection(description.split('\n').map((line) => line.trim())) ?? '';
  if (MEDIA_IN_PROOF.test(proof) || NO_UI_PROOF.test(proof)) {
    return null;
  }
  return `the change touches UI files (${ui.slice(0, 3).join(', ')}${ui.length > 3 ? ', ...' : ''}) but the proof has no screenshot or recording; save one with ai-proof dir, or add a line "No screenshot or recording: <reason>" to the proof section`;
}

/**
 * @param {string} description
 * @returns {string} The description without its proof section, so a new one can be built.
 */
export function stripProof(description) {
  const lines = description.split('\n');
  const start = lines.findIndex((line) => line.trim() === PROOF);
  if (start === -1) {
    return description;
  }
  const next = lines.findIndex((line, index) => index > start && line.startsWith('## '));
  const kept = next === -1 ? lines.slice(0, start) : [...lines.slice(0, start), ...lines.slice(next)];
  return `${kept.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd()}\n`;
}

/**
 * @param {string[]} lines Trimmed lines of the description.
 * @returns {string | null} The text under the proof heading, or null without the heading.
 */
function proofSection(lines) {
  const start = lines.indexOf(PROOF);
  if (start === -1) {
    return null;
  }
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => line.startsWith('## '));
  return (end === -1 ? rest : rest.slice(0, end)).join('\n').trim();
}

/**
 * @param {string} text
 * @returns {string[]} What the body is missing; empty when it follows the template.
 */
export function templateProblems(text) {
  const lines = text.split('\n').map((line) => line.trim());
  const firstLine = lines.find((line) => line !== '') ?? '';
  /** @type {string[]} */
  const problems = [];
  if (firstLine !== SUMMARY) {
    problems.push(lines.includes(SUMMARY) ? `"${SUMMARY}" as the first line` : `"${SUMMARY}"`);
  }
  const proof = proofSection(lines);
  if (proof === null) {
    problems.push(`"${PROOF}"`);
  } else if (proof === '' || PLACEHOLDER.test(proof)) {
    problems.push(`text under "${PROOF}" (the evidence, or one sentence on why no proof applies)`);
  }
  return problems;
}

/**
 * Build the proof section from the run's records and put it after the summary,
 * before the first other section. A description that already has the heading is
 * returned as written.
 *
 * @param {string} description
 * @param {{ tasks: Array<{ title: string, evidence: string | null, passes: boolean }>, media: string }} records
 * @returns {string} The description, with a proof section when there was something to build it from.
 */
export function withProof(description, { tasks, media }) {
  if (description.split('\n').some((line) => line.trim() === PROOF)) {
    return description;
  }
  const evidence = tasks
    .filter((task) => task.passes && task.evidence !== null)
    .map((task) => `**${task.title}**\n\n\`\`\`\`text\n${task.evidence}\n\`\`\`\``);
  const parts = [...evidence, media.trim()].filter((part) => part !== '');
  if (parts.length === 0) {
    return description;
  }
  const section = `${PROOF}\n${parts.join('\n\n')}\n`;
  const lines = description.trimEnd().split('\n');
  const summaryAt = lines.findIndex((line) => line.trim() === SUMMARY);
  const next = lines.findIndex((line, index) => index > summaryAt && line.startsWith('## '));
  if (summaryAt === -1 || next === -1) {
    return `${description.trimEnd()}\n\n${section}`;
  }
  return `${lines.slice(0, next).join('\n')}\n\n${section}\n${lines.slice(next).join('\n')}\n`;
}

/**
 * @param {string} flag
 * @returns {string | undefined}
 */
function flagValue(flag) {
  const index = process.argv.indexOf(flag);
  return index === -1 ? undefined : process.argv[index + 1];
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const checkIndex = process.argv.indexOf('--check');
  if (checkIndex !== -1) {
    const file = process.argv[checkIndex + 1];
    if (file === undefined || !existsSync(file)) {
      process.stderr.write(`PR body not found: ${file ?? '(no file given)'}\n`);
      process.exit(1);
    }
    const problems = templateProblems(readFileSync(file, 'utf8'));
    if (problems.length > 0) {
      process.stderr.write(`${file} does not follow the pr-description-template: missing ${problems.join(', ')}.\n`);
      process.exit(1);
    }
    process.stdout.write(`ok: ${file}\n`);
    process.exit(0);
  }

  const cwd = flagValue('--cwd') ?? process.cwd();
  const root = repoRoot(cwd);
  const branch = root === null ? null : currentBranch(root);
  if (root === null || branch === null) {
    process.stderr.write('Not on a branch inside a git repository.\n');
    process.exit(1);
  }
  const dir = specDir(root, branch);
  const descriptionFile = flagValue('--description') ?? join(dir, 'pr-description.md');
  if (!existsSync(descriptionFile)) {
    process.stderr.write(`No description at ${descriptionFile}. Write it with the pr-description-template skill first.\n`);
    process.exit(1);
  }
  const media = existsSync(proofMarkdownPath(dir)) ? readFileSync(proofMarkdownPath(dir), 'utf8') : '';
  const description = withProof(readFileSync(descriptionFile, 'utf8'), { tasks: readLedger(dir).tasks, media });
  const problems = templateProblems(description);
  if (problems.length > 0) {
    process.stderr.write(`${descriptionFile} does not follow the pr-description-template: missing ${problems.join(', ')}.\n`);
    process.exit(1);
  }
  const uiProblem = uiProofProblem(changedFiles(/** @type {string} */ (root)), description);
  if (uiProblem !== null) {
    process.stderr.write(`ai-pr-body: ${uiProblem}.\n`);
    process.exit(1);
  }
  const out = flagValue('--out') ?? join(dir, 'pr-body.md');
  writeFileSync(out, `${description.trimEnd()}\n`, 'utf8');
  process.stdout.write(`${out}\n`);
}
