#!/usr/bin/env node
/**
 * Proof of done that a reviewer can open: screenshots, recordings and reports
 * the agent saved while verifying, published so a PR body can link them.
 *
 *   dir     [--cwd <dir>]                         print the folder to save proof files in
 *   publish [--cwd <dir>] [--remote <name>]       push the folder to the proof branch, write proof.md
 *
 * GitHub has no API for attaching a file to a PR body, so the files go to a
 * branch of the repository itself (`ai-proof`, one folder per work branch),
 * pushed with git plumbing: a temporary index and `commit-tree`, so the working
 * tree, the index and the current branch are never touched. Links point at the
 * commit, not the branch, so an old PR keeps showing its images after the
 * branch moves on. Only the spec directory's `proof/` folder is published, and
 * the push is never forced.
 *
 * The remote is `--remote`, then AI_PROOF_REMOTE, then the remote the work
 * branch tracks, then remote.pushDefault, then origin.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { git, normalizeRemote, repoRoot } from '../lib/repo.mjs';
import { currentBranch, specDir } from './branches.mjs';

export const PROOF_BRANCH = 'ai-proof';
const PROOF_FOLDER = 'proof';
const PROOF_MARKDOWN = 'proof.md';
const GIT_TIMEOUT_MS = 120_000;
const IMAGE = /\.(png|jpe?g|gif|webp|svg)$/i;

/**
 * @param {string} specDirPath
 * @returns {string} The folder an agent saves proof files in; created on demand.
 */
export function proofDir(specDirPath) {
  const dir = join(specDirPath, PROOF_FOLDER);
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** @param {string} specDirPath @returns {string} Where publish writes the markdown for the PR body. */
export function proofMarkdownPath(specDirPath) {
  return join(specDirPath, PROOF_MARKDOWN);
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
    fail('Usage: ai-proof dir | ai-proof publish [--remote <name>] [--cwd <dir>]');
  }
}
