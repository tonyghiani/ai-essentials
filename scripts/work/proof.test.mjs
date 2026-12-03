import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { createBranch } from './branches.mjs';
import { attachPlan, ghSupportsAttach, proofMarkdown, proofUrl, publishProof, PROOF_BRANCH, shellQuote } from './proof.mjs';

/**
 * @param {string} cwd
 * @param {string[]} args
 */
function git(cwd, args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

describe('proof links', () => {
  it('pins a github blob link to the commit and encodes the path', () => {
    assert.equal(
      proofUrl('git@github.com:acme/widgets.git', 'abc123', 'feat-x/before shot.png'),
      'https://github.com/acme/widgets/blob/abc123/feat-x/before%20shot.png?raw=true',
    );
  });

  it('gives no link for a host with another URL shape', () => {
    assert.equal(proofUrl('https://gitlab.com/o/r.git', 'abc123', 'a.png'), null);
  });

  it('embeds images and links recordings', () => {
    assert.equal(
      proofMarkdown([
        { name: 'after.png', url: 'https://x/after.png' },
        { name: 'walkthrough.mp4', url: 'https://x/walkthrough.mp4' },
      ]),
      '![after.png](https://x/after.png)\n\n[walkthrough.mp4](https://x/walkthrough.mp4)',
    );
  });
});

describe('attach route', () => {
  it('needs gh 2.99.0 or later', () => {
    assert.equal(ghSupportsAttach('gh version 2.106.0 (2026-11-25)'), true);
    assert.equal(ghSupportsAttach('gh version 2.99.0 (2026-09-01)'), true);
    assert.equal(ghSupportsAttach('gh version 2.92.0 (2026-04-28)'), false);
    assert.equal(ghSupportsAttach('not gh'), false);
  });

  it('references images and video by path, inlines a short report, and says what it left out', () => {
    const plan = attachPlan([
      { name: 'after.png', path: '/p/after.png', bytes: 10 },
      { name: 'walkthrough.webm', path: '/p/walkthrough.webm', bytes: 10 },
      { name: 'api.txt', path: '/p/api.txt', bytes: 10, text: 'HTTP/1.1 200 OK\n' },
      { name: 'huge.png', path: '/p/huge.png', bytes: 11 * 1024 * 1024 },
      { name: 'log.txt', path: '/p/log.txt', bytes: 9000, text: 'x'.repeat(9000) },
    ]);
    assert.deepEqual(plan.attach, ['/p/after.png#after', '/p/walkthrough.webm']);
    assert.match(plan.markdown, /^!\[after\]\(\/p\/after\.png\)\n\n!\[\]\(\/p\/walkthrough\.webm\)\n\n\*\*api\.txt\*\*/);
    assert.match(plan.markdown, /HTTP\/1\.1 200 OK/);
    assert.equal(plan.skipped.length, 2);
  });

  it('quotes a value for the shell', () => {
    assert.equal(shellQuote("/p/it's.png#it's"), "'/p/it'\\''s.png#it'\\''s'");
  });
});

describe('ai-proof apply', () => {
  const CLI = join(dirname(fileURLToPath(import.meta.url)), 'proof.mjs');
  /** @type {{ base: string, repo: string, specDir: string, fake: string, live: string, calls: string, env: Record<string, string> }} */
  let ctx;

  beforeEach(() => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), 'apply-')));
    const repo = join(base, 'repo');
    mkdirSync(repo);
    git(repo, ['init', '-q', '-b', 'main']);
    git(repo, ['commit', '-q', '--allow-empty', '-m', 'init']);
    const state = join(base, 'state');
    process.env.AI_ESSENTIALS_STATE = state;
    const created = createBranch({ cwd: repo, slug: 'shot' });
    const live = join(base, 'live.json');
    const calls = join(base, 'calls.txt');
    writeFileSync(live, JSON.stringify({ body: '## 📓 Summary\nFlyout copy.\n\n## 🧪 Testing\n- Open it.\n' }));
    // A stand-in gh: reports a new enough version, serves the live body, and on edit swaps each local path for an uploaded URL.
    const fake = join(base, 'gh');
    writeFileSync(
      fake,
      `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args[0] === '--version') { console.log('gh version 2.106.0 (2026-11-25)'); process.exit(0); }
if (args[1] === 'view') { process.stdout.write(fs.readFileSync(${JSON.stringify(live)}, 'utf8')); process.exit(0); }
fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify(args) + '\\n');
const attach = args.flatMap((a, i) => (args[i - 1] === '--attach' ? [a] : []));
let body = fs.readFileSync(args[args.indexOf('--body-file') + 1], 'utf8');
for (const a of attach) body = body.replaceAll(a.split('#')[0], 'https://github.com/user-attachments/assets/abc');
fs.writeFileSync(${JSON.stringify(live)}, JSON.stringify({ body }));
`,
    );
    chmodSync(fake, 0o755);
    ctx = { base, repo, specDir: created.specDir, fake, live, calls, env: { AI_ESSENTIALS_STATE: state, AI_PROOF_GH: fake } };
  });

  afterEach(() => {
    delete process.env.AI_ESSENTIALS_STATE;
    rmSync(ctx.base, { recursive: true, force: true });
  });

  it('backs up the live body, uploads the files with the edit and checks the result', () => {
    const proof = join(ctx.specDir, 'proof');
    mkdirSync(proof, { recursive: true });
    writeFileSync(join(proof, 'after.png'), 'png');
    const result = spawnSync(process.execPath, [CLI, 'apply', '12', '--cwd', ctx.repo], { encoding: 'utf8', env: { ...process.env, ...ctx.env } });
    assert.equal(result.status, 0, result.stderr);

    const [args] = readFileSync(ctx.calls, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
    assert.deepEqual(args.slice(0, 3), ['pr', 'edit', '12']);
    assert.ok(args.includes('--attach'));
    const body = JSON.parse(readFileSync(ctx.live, 'utf8')).body;
    assert.match(body, /## ✅ Proof of done\n!\[after\]\(https:\/\/github\.com\/user-attachments\/assets\/abc\)/);
    const backups = readdirSync(ctx.specDir).filter((name) => name.startsWith('live-body-before-proof-'));
    assert.equal(backups.length, 1);
    assert.match(readFileSync(join(ctx.specDir, backups[0]), 'utf8'), /Flyout copy\./);
  });

  it('leaves the PR alone when there is no proof to build the section from', () => {
    const result = spawnSync(process.execPath, [CLI, 'apply', '12', '--cwd', ctx.repo], { encoding: 'utf8', env: { ...process.env, ...ctx.env } });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /The PR is unchanged/);
    assert.equal(existsSync(ctx.calls), false);
  });
});

describe('publishProof', () => {
  /** @type {{ base: string, repo: string, remote: string, proof: string }} */
  let ctx;

  beforeEach(() => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), 'proof-')));
    const repo = join(base, 'repo');
    const remote = join(base, 'remote.git');
    const proof = join(base, 'proof');
    mkdirSync(repo);
    mkdirSync(proof);
    git(base, ['init', '-q', '--bare', remote]);
    for (const args of [['init', '-q', '-b', 'main'], ['config', 'user.email', 'a@example.com'], ['config', 'user.name', 'A']]) {
      git(repo, args);
    }
    writeFileSync(join(repo, 'a.txt'), 'a\n');
    git(repo, ['add', '.']);
    git(repo, ['commit', '-q', '-m', 'init']);
    git(repo, ['remote', 'add', 'origin', remote]);
    ctx = { base, repo, remote, proof };
  });

  afterEach(() => {
    rmSync(ctx.base, { recursive: true, force: true });
  });

  it('pushes each work branch to its own folder and keeps the earlier ones', () => {
    writeFileSync(join(ctx.proof, 'after.png'), 'png-1');
    const first = publishProof({ root: ctx.repo, remote: 'origin', workBranch: 'marco/fix-a', dir: ctx.proof });
    assert.equal(first.ok, true);

    writeFileSync(join(ctx.proof, 'after.png'), 'png-2');
    const second = publishProof({ root: ctx.repo, remote: 'origin', workBranch: 'marco/fix-b', dir: ctx.proof });
    assert.equal(second.ok, true);

    const files = git(ctx.remote, ['ls-tree', '-r', '--name-only', PROOF_BRANCH]).split('\n');
    assert.deepEqual(files, ['marco-fix-a/after.png', 'marco-fix-b/after.png']);
    // The first PR's link points at its own commit, so it still shows its own image.
    const firstSha = /** @type {{ sha: string }} */ (first).sha;
    assert.equal(git(ctx.remote, ['show', `${firstSha}:marco-fix-a/after.png`]), 'png-1');
  });

  it('leaves the working tree, index and current branch alone', () => {
    writeFileSync(join(ctx.proof, 'after.png'), 'png');
    publishProof({ root: ctx.repo, remote: 'origin', workBranch: 'marco/fix-a', dir: ctx.proof });
    assert.equal(git(ctx.repo, ['status', '--porcelain']), '');
    assert.equal(git(ctx.repo, ['rev-parse', '--abbrev-ref', 'HEAD']), 'main');
  });

  it('says what to do when there is nothing to publish', () => {
    const result = publishProof({ root: ctx.repo, remote: 'origin', workBranch: 'marco/fix-a', dir: ctx.proof });
    assert.equal(result.ok, false);
    assert.match(/** @type {{ reason: string }} */ (result).reason, /save the screenshots/);
  });
});
