import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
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
