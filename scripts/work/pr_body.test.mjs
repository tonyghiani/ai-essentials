import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createBranch } from './branches.mjs';
import { stripProof, templateProblems, uiProofProblem, withProof } from './pr_body.mjs';
import { addTask, passTask } from './tasks.mjs';

const CLI = join(dirname(fileURLToPath(import.meta.url)), 'pr_body.mjs');
const DESCRIPTION =
  '## 📓 Summary\nBacks off between attempts.\n\n## ✅ Proof of done\nnode --test retry.test.mjs: 4 passed.\n\n## 🧪 Testing\n- Run the executor against a failing endpoint.\n';
const PROOF = '## ✅ Proof of done';

describe('templateProblems', () => {
  it('accepts a body that follows the template', () => {
    assert.deepEqual(templateProblems(DESCRIPTION), []);
  });

  it('reports a heading written without its icon', () => {
    assert.deepEqual(templateProblems('## Summary\nx\n\n## Testing\n- y\n'), ['"## 📓 Summary"', `"${PROOF}"`]);
  });

  it('reports a leftover title line above the summary', () => {
    assert.deepEqual(templateProblems(`> Fix the retry loop\n\n## 📓 Summary\nx\n\n${PROOF}\nran it\n`), ['"## 📓 Summary" as the first line']);
  });

  it('accepts a body with no testing section', () => {
    assert.deepEqual(templateProblems(`## 📓 Summary\nBacks off between attempts.\n\n${PROOF}\nran it\n`), []);
  });

  it('requires the proof section', () => {
    assert.deepEqual(templateProblems('## 📓 Summary\nx\n'), [`"${PROOF}"`]);
  });

  it('accepts one sentence saying why no proof applies', () => {
    const reason = 'A docs-only change, so there is nothing to run.';
    assert.deepEqual(templateProblems(`## 📓 Summary\nx\n\n${PROOF}\n${reason}\n\n## 🧪 Testing\n- y\n`), []);
  });

  it('refuses an empty or placeholder proof section', () => {
    for (const body of ['', 'N/A', 'none.', 'TBD']) {
      assert.equal(templateProblems(`## 📓 Summary\nx\n\n${PROOF}\n${body}\n\n## 🧪 Testing\n- y\n`).length, 1, body);
    }
  });
});

describe('withProof', () => {
  const bare = '## 📓 Summary\nx\n\n## 🧪 Testing\n- y\n';
  const passed = { title: 'retry', passes: true, evidence: 'node --test retry.test.mjs: 4 passed' };

  it('builds the section from passed tasks and the published links, right after the summary', () => {
    const body = withProof(bare, { tasks: [passed, { title: 'open', passes: false, evidence: null }], media: '![shot.png](https://x/shot.png)' });
    assert.deepEqual(templateProblems(body), []);
    assert.ok(body.indexOf(PROOF) < body.indexOf('## 🧪 Testing'));
    assert.match(body, /node --test retry\.test\.mjs: 4 passed/);
    assert.match(body, /!\[shot\.png\]/);
    assert.doesNotMatch(body, /open/);
  });

  it('keeps a proof section the description already carries', () => {
    const own = `## 📓 Summary\nx\n\n${PROOF}\nDocs only.\n`;
    assert.equal(withProof(own, { tasks: [passed], media: '' }), own);
  });

  it('adds nothing when the run recorded nothing, so the check still fails', () => {
    assert.deepEqual(templateProblems(withProof(bare, { tasks: [], media: '' })), [`"${PROOF}"`]);
  });
});

describe('uiProofProblem', () => {
  const withMedia = `## 📓 Summary\nx\n\n${PROOF}\n![after](/p/after.png)\n`;
  const withoutMedia = `## 📓 Summary\nx\n\n${PROOF}\nnode --test: 4 passed\n`;

  it('asks for a screenshot or recording when UI files change and the proof has none', () => {
    assert.match(String(uiProofProblem(['src/flyout.tsx', 'src/flyout.test.tsx'], withoutMedia)), /flyout\.tsx/);
  });

  it('accepts media, or one line giving the reason', () => {
    assert.equal(uiProofProblem(['src/flyout.tsx'], withMedia), null);
    const reason = `## 📓 Summary\nx\n\n${PROOF}\nNo screenshot or recording: the flyout needs a stack I cannot start.\n`;
    assert.equal(uiProofProblem(['src/flyout.tsx'], reason), null);
  });

  it('ignores changes that show nothing a user sees', () => {
    assert.equal(uiProofProblem(['src/flyout.test.tsx', 'src/api.ts', 'README.md'], withoutMedia), null);
  });
});

describe('stripProof', () => {
  it('removes the proof section and keeps the rest', () => {
    const body = `## 📓 Summary\nx\n\n${PROOF}\nran it\n\n## 🧪 Testing\n- y\n`;
    assert.equal(stripProof(body), '## 📓 Summary\nx\n\n## 🧪 Testing\n- y\n');
  });
});

describe('pr_body cli', () => {
  /** @type {{ base: string, repo: string, env: Record<string, string>, specDir: string }} */
  let ctx;
  let savedState;

  /** @param {string[]} args */
  function run(args) {
    return spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', env: { ...process.env, ...ctx.env } });
  }

  beforeEach(() => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), 'prbody-')));
    const repo = join(base, 'repo');
    mkdirSync(repo);
    for (const args of [['init', '-q', '-b', 'main'], ['config', 'user.email', 'a@example.com'], ['config', 'user.name', 'A']]) {
      spawnSync('git', args, { cwd: repo });
    }
    writeFileSync(join(repo, 'a.txt'), 'a\n');
    spawnSync('git', ['add', '.'], { cwd: repo });
    spawnSync('git', ['commit', '-q', '-m', 'init'], { cwd: repo });
    savedState = process.env.AI_ESSENTIALS_STATE;
    process.env.AI_ESSENTIALS_STATE = join(base, 'state');
    const created = createBranch({ cwd: repo, slug: 'retry-fix' });
    ctx = { base, repo, env: { AI_ESSENTIALS_STATE: join(base, 'state') }, specDir: created.specDir };
  });

  afterEach(() => {
    if (savedState === undefined) {
      delete process.env.AI_ESSENTIALS_STATE;
    } else {
      process.env.AI_ESSENTIALS_STATE = savedState;
    }
    rmSync(ctx.base, { recursive: true, force: true });
  });

  it('stages pr-body.md in the spec directory from the description', () => {
    writeFileSync(join(ctx.specDir, 'pr-description.md'), DESCRIPTION);
    const result = run(['--cwd', ctx.repo]);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(readFileSync(join(ctx.specDir, 'pr-body.md'), 'utf8'), DESCRIPTION);
  });

  it('refuses to stage a description that drifted from the template', () => {
    writeFileSync(join(ctx.specDir, 'pr-description.md'), '## Summary\nx\n');
    const result = run(['--cwd', ctx.repo]);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /pr-description-template/);
  });

  it('builds the proof section from the ledger when the description has none', () => {
    writeFileSync(join(ctx.specDir, 'pr-description.md'), '## 📓 Summary\nBacks off between attempts.\n');
    addTask(ctx.specDir, { id: 't1', title: 'retry' });
    passTask(ctx.specDir, { id: 't1', evidence: 'node --test retry.test.mjs: 4 passed' });
    const result = run(['--cwd', ctx.repo]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(readFileSync(join(ctx.specDir, 'pr-body.md'), 'utf8'), /## ✅ Proof of done[\s\S]*4 passed/);
  });

  it('refuses a description with no proof section when the run recorded nothing', () => {
    writeFileSync(join(ctx.specDir, 'pr-description.md'), '## 📓 Summary\nx\n');
    const result = run(['--cwd', ctx.repo]);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Proof of done/);
  });

  it('refuses to build when there is no description', () => {
    const result = run(['--cwd', ctx.repo]);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /No description/);
  });

  it('fails --check on a body without the icons and passes one that follows the template', () => {
    const bare = join(ctx.base, 'bare.md');
    writeFileSync(bare, '## Summary\nx\n\n## Testing\n- y\n');
    assert.notEqual(run(['--check', bare]).status, 0);
    const full = join(ctx.base, 'full.md');
    writeFileSync(full, DESCRIPTION);
    assert.equal(run(['--check', full]).status, 0);
  });
});
