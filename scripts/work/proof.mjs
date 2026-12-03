#!/usr/bin/env node
/**
 * Proof of done that a reviewer can open: screenshots, recordings and reports
 * the agent saved while verifying, ready to go into a PR body.
 *
 *   dir     [--cwd <dir>]                         print the folder to save proof files in
 *   attach  [--cwd <dir>]                         write proof.md and print the `--attach` flags for gh
 *   apply   <pr> [--repo <o/r>] [--dry-run]       rebuild an open PR's body with its proof and upload the files
 *   publish [--cwd <dir>] [--remote <name>]       fallback: push the folder to a proof branch, write proof.md
 *
 * `attach` is the normal route. GitHub CLI 2.99.0 added `--attach` to its PR
 * create, edit and comment commands: it uploads a local image or video and
 * rewrites a Markdown reference to that path into the uploaded asset, so the PR
 * shows it inline (a video as a player). proof.md references the files by
 * absolute path and the flags name the same paths. A text report is inlined as a
 * code block, since only images and video can be attached.
 *
 * `publish` is for a gh older than 2.99.0. It has no upload API behind it, so
 * the files go to a branch of the repository itself (`ai-proof`, one folder per
 * work branch), pushed with git plumbing: a temporary index and `commit-tree`,
 * so the working tree, the index and the current branch are never touched.
 * Links point at the commit, not the branch, so an old PR keeps showing its
 * images after the branch moves on. The push is never forced.
 *
 * The remote is `--remote`, then AI_PROOF_REMOTE, then the remote the work
 * branch tracks, then remote.pushDefault, then origin.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { changedFiles, git, normalizeRemote, repoRoot } from '../lib/repo.mjs';
import { currentBranch, specDir } from './branches.mjs';
import { proofMarkdownPath, stripProof, templateProblems, uiProofProblem, withProof } from './pr_body.mjs';
import { readLedger } from './tasks.mjs';

export const PROOF_BRANCH = 'ai-proof';
const PROOF_FOLDER = 'proof';
const GIT_TIMEOUT_MS = 120_000;
const IMAGE = /\.(png|jpe?g|gif|webp|svg)$/i;
const VIDEO = /\.(mp4|mov|webm)$/i;
/** First gh release with `--attach`. */
const MIN_GH_ATTACH = [2, 99, 0];
/** A text report longer than this is a summary's job, not a PR body's. */
const MAX_INLINE_REPORT_CHARS = 4000;
const MEGABYTE = 1024 * 1024;
const MAX_IMAGE_BYTES = 10 * MEGABYTE;
const MAX_VIDEO_BYTES = 100 * MEGABYTE;

/**
 * @param {string} specDirPath
 * @returns {string} The folder an agent saves proof files in; created on demand.
 */
export function proofDir(specDirPath) {
  const dir = join(specDirPath, PROOF_FOLDER);
  mkdirSync(dir, { recursive: true });
  return dir;
}

/**
 * Files of the proof folder, in a stable order. Dotfiles and folders are not proof.
 *
 * @param {string} dir
 * @returns {string[]}
 */
export function proofFiles(dir) {
  if (!existsSync(dir)) {
    return [];
  }
  return readdirSync(dir)
    .filter((name) => !name.startsWith('.') && statSync(join(dir, name)).isFile())
    .sort();
}

/**
 * The link a PR body can embed. `?raw=true` makes the blob URL serve the file,
 * which GitHub renders inline for an image when the viewer can read the repo.
 *
 * @param {string} remoteUrl
 * @param {string} sha
 * @param {string} path
 * @returns {string | null} Null when the remote is not on a host with this URL shape.
 */
export function proofUrl(remoteUrl, sha, path) {
  const normalized = normalizeRemote(remoteUrl);
  if (normalized === null || !normalized.startsWith('github.com/')) {
    return null;
  }
  const encoded = path.split('/').map(encodeURIComponent).join('/');
  return `https://${normalized}/blob/${sha}/${encoded}?raw=true`;
}

/**
 * Markdown for the PR body: an image is embedded, anything else (a recording,
 * a report) is a link, because GitHub only plays video from its own uploads.
 *
 * @param {Array<{ name: string, url: string }>} entries
 * @returns {string}
 */
export function proofMarkdown(entries) {
  return entries
    .map(({ name, url }) => (IMAGE.test(name) ? `![${name}](${url})` : `[${name}](${url})`))
    .join('\n\n');
}

/**
 * @param {string} versionOutput What `gh --version` printed.
 * @returns {boolean} True when this gh has `--attach`.
 */
export function ghSupportsAttach(versionOutput) {
  const match = /gh version (\d+)\.(\d+)\.(\d+)/.exec(versionOutput);
  if (match === null) {
    return false;
  }
  const version = [Number(match[1]), Number(match[2]), Number(match[3])];
  for (let index = 0; index < MIN_GH_ATTACH.length; index += 1) {
    if (version[index] !== MIN_GH_ATTACH[index]) {
      return version[index] > MIN_GH_ATTACH[index];
    }
  }
  return true;
}

/**
 * What a PR body gets for the proof files when `gh --attach` uploads them: an
 * image or video references its path, which gh rewrites to the uploaded asset;
 * a short text report is inlined; anything else is left out and reported.
 *
 * @param {Array<{ name: string, path: string, text?: string, bytes: number }>} files
 * @returns {{ markdown: string, attach: string[], skipped: string[] }}
 */
export function attachPlan(files) {
  /** @type {string[]} */
  const blocks = [];
  /** @type {string[]} */
  const attach = [];
  /** @type {string[]} */
  const skipped = [];
  for (const { name, path, text, bytes } of files) {
    const isImage = IMAGE.test(name);
    if (isImage || VIDEO.test(name)) {
      const limit = isImage ? MAX_IMAGE_BYTES : MAX_VIDEO_BYTES;
      if (bytes > limit) {
        skipped.push(`${name} (over ${limit / MEGABYTE} MB, which GitHub refuses)`);
        continue;
      }
      const alt = name.replace(/\.[^.]+$/, '');
      // An image takes its alt text from the flag; a video has none and its reference stands alone.
      attach.push(isImage ? `${path}#${alt}` : path);
      blocks.push(isImage ? `![${alt}](${path})` : `![](${path})`);
    } else if (text !== undefined && text.length <= MAX_INLINE_REPORT_CHARS) {
      blocks.push(`**${name}**\n\n\`\`\`\`text\n${text.trimEnd()}\n\`\`\`\``);
    } else {
      skipped.push(`${name} (not an image or video, and too long to inline; put its result lines in the ledger evidence)`);
    }
  }
  return { markdown: blocks.join('\n\n'), attach, skipped };
}

/**
 * @param {string} value
 * @returns {string} The value in single quotes, safe in a POSIX shell.
 */
export function shellQuote(value) {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

/**
 * @param {string} cwd
 * @param {string[]} args
 * @param {Record<string, string>} [env]
 * @returns {{ ok: boolean, out: string, err: string }}
 */
function run(cwd, args, env = {}) {
  const result = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, ...env },
    timeout: GIT_TIMEOUT_MS,
  });
  return { ok: result.status === 0, out: (result.stdout ?? '').trim(), err: (result.stderr ?? '').trim() };
}

/**
 * @param {string} root
 * @param {string} branch
 * @param {string | undefined} requested
 * @returns {string}
 */
function pickRemote(root, branch, requested) {
  return (
    requested ??
    process.env.AI_PROOF_REMOTE ??
    git(root, ['config', '--get', `branch.${branch}.remote`]) ??
    git(root, ['config', '--get', 'remote.pushDefault']) ??
    'origin'
  );
}

/**
 * Add the proof files to the proof branch of `remote` as one commit on top of
 * what is already there, and push it.
 *
 * @param {{ root: string, remote: string, workBranch: string, dir: string }} options
 * @returns {{ ok: true, sha: string, entries: Array<{ name: string, path: string, url: string | null }> } | { ok: false, reason: string }}
 */
export function publishProof({ root, remote, workBranch, dir }) {
  const names = proofFiles(dir);
  if (names.length === 0) {
    return { ok: false, reason: `no files in ${dir}; save the screenshots, recordings or report there first` };
  }
  const folder = workBranch.replaceAll('/', '-');
  const scratch = mkdtempSync(join(tmpdir(), 'ai-proof-'));
  const env = { GIT_INDEX_FILE: join(scratch, 'index') };
  try {
    let sha = null;
    // The push can lose a race with another PR's proof; take the new tip and build again, once.
    for (let attempt = 0; attempt < 2 && sha === null; attempt += 1) {
      rmSync(env.GIT_INDEX_FILE, { force: true });
      const fetched = run(root, ['fetch', '--quiet', remote, PROOF_BRANCH]);
      const parent = fetched.ok ? run(root, ['rev-parse', 'FETCH_HEAD']).out : null;
      if (parent !== null && !run(root, ['read-tree', parent], env).ok) {
        return { ok: false, reason: `could not read ${PROOF_BRANCH} from ${remote}` };
      }
      for (const name of names) {
        const blob = run(root, ['hash-object', '-w', join(dir, name)]);
        const added = blob.ok && run(root, ['update-index', '--add', '--cacheinfo', `100644,${blob.out},${folder}/${name}`], env);
        if (!blob.ok || !added.ok) {
          return { ok: false, reason: `could not stage ${name}: ${blob.ok ? added.err : blob.err}` };
        }
      }
      const tree = run(root, ['write-tree'], env);
      const parentArgs = parent === null ? [] : ['-p', parent];
      const commit = tree.ok ? run(root, ['commit-tree', tree.out, ...parentArgs, '-m', `proof: ${workBranch}`]) : tree;
      if (!commit.ok) {
        return { ok: false, reason: `could not commit the proof: ${commit.err}` };
      }
      const pushed = run(root, ['push', '--quiet', remote, `${commit.out}:refs/heads/${PROOF_BRANCH}`]);
      if (pushed.ok) {
        sha = commit.out;
      } else if (attempt === 1) {
        return { ok: false, reason: `push to ${remote} refused: ${pushed.err}` };
      }
    }
    const remoteUrl = git(root, ['remote', 'get-url', remote]) ?? '';
    const entries = names.map((name) => {
      const path = `${folder}/${name}`;
      return { name, path, url: proofUrl(remoteUrl, /** @type {string} */ (sha), path) };
    });
    return { ok: true, sha: /** @type {string} */ (sha), entries };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** @returns {string} The gh binary; AI_PROOF_GH lets a test stand in for it. */
function ghBinary() {
  return process.env.AI_PROOF_GH ?? 'gh';
}

/** Stops the command unless this gh can upload with --attach. */
function requireAttach() {
  const version = spawnSync(ghBinary(), ['--version'], { encoding: 'utf8' });
  if (version.status !== 0 || !ghSupportsAttach(version.stdout)) {
    fail('ai-proof: this gh has no --attach (it needs 2.99.0 or later). Upgrade it, or run ai-proof publish to link the files from a proof branch instead.');
  }
}

/**
 * Write proof.md from the proof folder and report what was left out.
 *
 * @param {string} spec
 * @returns {ReturnType<typeof attachPlan>}
 */
function stagePlan(spec) {
  const dir = proofDir(spec);
  const files = proofFiles(dir).map((name) => {
    const path = join(dir, name);
    const isMedia = IMAGE.test(name) || VIDEO.test(name);
    return { name, path, bytes: statSync(path).size, text: isMedia ? undefined : readTextFile(path) };
  });
  const plan = attachPlan(files);
  writeFileSync(proofMarkdownPath(spec), plan.markdown === '' ? '' : `${plan.markdown}\n`, 'utf8');
  for (const note of plan.skipped) {
    process.stderr.write(`ai-proof: left out ${note}.\n`);
  }
  return plan;
}

/**
 * Backfill an open PR: save its live body, rebuild the description with the
 * proof, replace the body and upload the files in one `gh` call, then read the
 * PR back and check the result. The old body stays in the spec directory.
 *
 * @param {{ root: string, spec: string }} options
 */
function applyToPr({ root, spec }) {
  const pr = process.argv.slice(3).find((arg, index, all) => !arg.startsWith('--') && all[index - 1] !== '--repo' && all[index - 1] !== '--description');
  if (pr === undefined) {
    fail('Usage: ai-proof apply <pr number or url> [--repo owner/name] [--description <file>] [--dry-run]');
  }
  const repoFlags = flagValue('--repo') === undefined ? [] : ['-R', /** @type {string} */ (flagValue('--repo'))];
  const view = () => {
    const result = spawnSync(ghBinary(), ['pr', 'view', /** @type {string} */ (pr), ...repoFlags, '--json', 'body'], { encoding: 'utf8' });
    if (result.status !== 0) {
      fail(`ai-proof: could not read PR ${pr}: ${(result.stderr ?? '').trim()}`);
    }
    return /** @type {string} */ (JSON.parse(result.stdout).body);
  };
  const live = view();
  const backup = join(spec, `live-body-before-proof-${Date.now()}.md`);
  writeFileSync(backup, live, 'utf8');

  const descriptionFile = flagValue('--description') ?? join(spec, 'pr-description.md');
  const source = existsSync(descriptionFile) ? readFileSync(descriptionFile, 'utf8') : live;
  const hasFiles = proofFiles(proofDir(spec)).length > 0;
  // New proof files replace the section the PR has now; with none, the section stays as written.
  const base = hasFiles ? stripProof(source) : source;
  const plan = stagePlan(spec);
  const body = withProof(base, { tasks: readLedger(spec).tasks, media: plan.markdown });
  const problems = templateProblems(body);
  const uiProblem = uiProofProblem(changedFiles(root), body);
  if (problems.length > 0 || uiProblem !== null) {
    fail(`ai-proof: the new body is not ready: ${[...problems.map((problem) => `missing ${problem}`), uiProblem].filter(Boolean).join('; ')}. The PR is unchanged.`);
  }
  const bodyFile = join(spec, 'pr-body.md');
  writeFileSync(bodyFile, `${body.trimEnd()}\n`, 'utf8');
  if (process.argv.includes('--dry-run')) {
    process.stdout.write(`${JSON.stringify({ pr, bodyFile, backup, attach: plan.attach, edited: false }, null, 2)}\n`);
    return;
  }

  const attachFlags = plan.attach.flatMap((value) => ['--attach', value]);
  const edit = spawnSync(ghBinary(), ['pr', 'edit', pr, ...repoFlags, '--body-file', bodyFile, ...attachFlags], { encoding: 'utf8' });
  if (edit.status !== 0) {
    fail(`ai-proof: gh could not edit PR ${pr}: ${(edit.stderr ?? '').trim()}. The previous body is saved at ${backup}.`);
  }
  const after = view();
  const uploaded = after.split('github.com/user-attachments/').length - 1;
  const checks = [
    [after.indexOf('## 📓 Summary') !== -1 && after.indexOf('## ✅ Proof of done') > after.indexOf('## 📓 Summary'), 'the summary and proof headings are in order'],
    [!after.includes(proofDir(spec)), 'no local proof path is left in the body'],
    [uploaded >= plan.attach.length, `${plan.attach.length} uploaded asset URL(s) are present (found ${uploaded})`],
  ];
  const failed = checks.filter(([ok]) => !ok).map(([, what]) => what);
  if (failed.length > 0) {
    fail(`ai-proof: PR ${pr} was edited but failed its check: ${failed.join('; ')}. The previous body is saved at ${backup}.`);
  }
  process.stdout.write(`${JSON.stringify({ pr, backup, attached: plan.attach.length, uploadedAssets: uploaded }, null, 2)}\n`);
}

/**
 * @param {string} path
 * @returns {string | undefined} The file as text, or undefined when it is binary.
 */
function readTextFile(path) {
  const text = readFileSync(path, 'utf8');
  return text.includes('\u0000') ? undefined : text;
}

/**
 * @param {string} flag
 * @returns {string | undefined}
 */
function flagValue(flag) {
  const index = process.argv.indexOf(flag);
  return index === -1 ? undefined : process.argv[index + 1];
}

/**
 * @param {string} message
 * @returns {never}
 */
function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const [command] = process.argv.slice(2);
  const root = repoRoot(flagValue('--cwd') ?? process.cwd());
  const branch = root === null ? null : currentBranch(root);
  if (root === null || branch === null) {
    fail('Not on a branch inside a git repository.');
  }
  const spec = specDir(/** @type {string} */ (root), /** @type {string} */ (branch));
  if (command === 'dir') {
    process.stdout.write(`${proofDir(spec)}\n`);
  } else if (command === 'attach') {
    requireAttach();
    const plan = stagePlan(spec);
    process.stdout.write(`${plan.attach.map((value) => `--attach ${shellQuote(value)}`).join(' ')}\n`);
  } else if (command === 'apply') {
    requireAttach();
    applyToPr({ root: /** @type {string} */ (root), spec });
  } else if (command === 'publish') {
    const remote = pickRemote(/** @type {string} */ (root), /** @type {string} */ (branch), flagValue('--remote'));
    const result = publishProof({
      root: /** @type {string} */ (root),
      remote,
      workBranch: /** @type {string} */ (branch),
      dir: proofDir(spec),
    });
    if (!result.ok) {
      fail(`ai-proof: ${result.reason}`);
    }
    const published = /** @type {Extract<typeof result, { ok: true }>} */ (result);
    const linked = published.entries.filter((entry) => entry.url !== null);
    const markdown = proofMarkdown(linked.map((entry) => ({ name: entry.name, url: /** @type {string} */ (entry.url) })));
    writeFileSync(proofMarkdownPath(spec), markdown === '' ? '' : `${markdown}\n`, 'utf8');
    process.stdout.write(
      `${JSON.stringify({ remote, branch: PROOF_BRANCH, commit: published.sha, files: published.entries, markdown: proofMarkdownPath(spec) }, null, 2)}\n`,
    );
    if (linked.length < published.entries.length) {
      process.stderr.write(`ai-proof: ${remote} is not a github.com remote, so these files have no link; reference them by path on ${PROOF_BRANCH}.\n`);
    }
  } else {
    fail('Usage: ai-proof dir | ai-proof attach | ai-proof apply <pr> | ai-proof publish [--remote <name>] [--cwd <dir>]');
  }
}
