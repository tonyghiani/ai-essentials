import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseScenarios, scoreOf } from './store.mjs';

describe('scoreOf', () => {
  it('counts a scenario the judge skipped as not passed and ignores verdicts for ids nobody wrote', () => {
    const scenarios = [{ id: 'S1' }, { id: 'S2' }, { id: 'S3' }];
    const verdicts = [
      { id: 'S1', verdict: 'pass' },
      { id: 'S2', verdict: 'fail' },
      { id: 'S9', verdict: 'pass' },
    ];

    assert.deepEqual(scoreOf(scenarios, verdicts), { passed: 1, total: 3 });
  });
});

describe('parseScenarios', () => {
  it('returns each scenario id with the requirement ids it covers, skipping headings that are not scenarios', () => {
    const markdown = [
      '# Holdout',
      '## S1 Empty rule skips the step',
      '- covers: R1, E2',
      '- then: no error is logged',
      '## Notes for the judge',
      '- covers: R9',
      '## S2 Unknown rule',
      '- covers: E3',
      '## S3 No covers line',
    ].join('\n');

    assert.deepEqual(parseScenarios(markdown), [
      { id: 'S1', covers: ['R1', 'E2'] },
      { id: 'S2', covers: ['E3'] },
      { id: 'S3', covers: [] },
    ]);
  });
});
