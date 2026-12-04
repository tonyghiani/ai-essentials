import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { pickMode } from './cli.mjs';

const CLI = fileURLToPath(new URL('./cli.mjs', import.meta.url));

describe('ai-holdout inside an unattended run', () => {
  it('refuses to judge, score or rewrite, so the implementing agent never iterates against its holdout', () => {
    for (const args of [['judge'], ['judge', '--print-score'], ['score'], ['write', '--force', '--spec', 'SPEC.md']]) {
      const result = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', env: { ...process.env, AI_ESSENTIALS_ENFORCE_LEDGER: '1' } });
      assert.equal(result.status, 3, `${args.join(' ')}: ${result.stderr}`);
    }
  });
});

const ROOT = '/repo';
const PORT = 41234;

/**
 * App functions that answer from fixed results and record every start.
 *
 * @param {{ status: Record<string, unknown>, start?: Record<string, unknown>, after?: Record<string, unknown> }} answers
 */
function makeApp({ status, start = { status: 'started', ready: true }, after = { status: 'running-here', url: 'http://localhost:5601' } }) {
  const starts = [];
  let statusCalls = 0;
  return {
    starts,
    appStatus: async () => (statusCalls++ === 0 ? status : after),
    appStart: async (options) => {
      starts.push(options);
      return start;
    },
    freePort: async () => PORT,
  };
}

describe('pickMode', () => {
  it('uses an instance already running from this checkout and never claims it as started', async () => {
    const app = makeApp({ status: { status: 'running-here', url: 'http://localhost:5601' } });

    assert.deepEqual(await pickMode(ROOT, app), { mode: 'api', url: 'http://localhost:5601', reason: null, started: false });
    assert.equal(app.starts.length, 0);
  });

  it("starts this checkout on a free port beside another checkout's instance", async () => {
    const app = makeApp({ status: { status: 'running-elsewhere', url: 'http://localhost:5601' } });

    const mode = await pickMode(ROOT, app);

    assert.deepEqual(app.starts, [{ cwd: ROOT, forceNew: true, port: PORT }]);
    assert.equal(mode.started, true);
  });

  it('marks an app that timed out before it was ready as started, so the judge stops it', async () => {
    const app = makeApp({ status: { status: 'stopped' }, start: { status: 'start-timeout', reason: 'not ready in 180s', pid: 4242 } });

    assert.deepEqual(await pickMode(ROOT, app), {
      mode: 'code-read',
      url: null,
      reason: 'app did not start (start-timeout: not ready in 180s)',
      started: true,
    });
  });
});
