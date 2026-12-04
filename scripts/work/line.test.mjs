import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { findFollowUp, measurePr } from './line.mjs';

const SELF = 'marco';
const OPENED = '2026-11-10T10:00:00Z';

/**
 * @param {Partial<{ id: number, login: string, type: string, at: string, line: number | null, replyTo: number, subjectType: string, body: string }>} options
 */
function reviewComment({ id = 1, login = 'review-helper[bot]', type = 'Bot', at = '2026-11-10T11:00:00Z', line = 4, replyTo, subjectType = 'line', body = '' } = {}) {
  return { id, user: { login, type }, created_at: at, line, original_line: 4, in_reply_to_id: replyTo, subject_type: subjectType, body };
}

describe('measurePr', () => {
  it('counts only commits after the PR opened, and splits bot comments by what happened to them', () => {
    const pr = {
      createdAt: OPENED,
      mergedAt: '2026-11-11T22:00:00Z',
      commits: [{ committedDate: '2026-11-10T09:00:00Z' }, { committedDate: '2026-11-10T12:00:00Z' }, { committedDate: '2026-11-11T08:00:00Z' }],
    };
    const comments = [
      reviewComment({ id: 1, line: null }),
      reviewComment({ id: 2 }),
      reviewComment({ id: 3, login: SELF, type: 'User', replyTo: 2 }),
      reviewComment({ id: 4 }),
      reviewComment({ id: 5, login: 'teammate', type: 'User' }),
      reviewComment({ id: 6, login: 'other-tool[bot]', type: 'User' }),
      reviewComment({ id: 7, replyTo: 2 }),
      reviewComment({ id: 8, line: null, subjectType: 'file' }),
      reviewComment({ id: 9 }),
      reviewComment({ id: 10, login: SELF, type: 'User', replyTo: 9, body: 'Good catch, fixed in 1a2b3c4 by moving the check up.' }),
      reviewComment({ id: 11, login: SELF, type: 'User', replyTo: 9, body: 'Also covered by the new test.' }),
    ];

    assert.deepEqual(measurePr({ pr, reviewComments: comments, self: SELF }), {
      commitsAfterOpen: 2,
      bot: { total: 5, accepted: 2, pushedBack: 1 },
      humanInline: 1,
      openToMergeDays: 1.5,
    });
  });

  it('reports no merge time for a PR that is still open', () => {
    assert.equal(measurePr({ pr: { createdAt: OPENED, mergedAt: null, commits: [] }, reviewComments: [], self: SELF }).openToMergeDays, null);
  });
});

describe('findFollowUp', () => {
  const MERGED = { number: 100, title: 'Skip empty rules', mergedAt: '2026-11-01T00:00:00Z', files: [{ path: 'src/a.ts' }, { path: 'src/b.ts' }] };

  /** @param {Partial<{ number: number, title: string, mergedAt: string, files: { path: string }[] }>} options */
  function later({ number = 200, title = 'Fix the executor retry', mergedAt = '2026-11-26T00:00:00Z', files = [{ path: 'src/b.ts' }] } = {}) {
    return { number, title, mergedAt, files };
  }

  it('flags a later PR touching a shared file on day 25, and not on day 26', () => {
    assert.equal(findFollowUp(MERGED, [later()]), 200);
    assert.equal(findFollowUp(MERGED, [later({ mergedAt: '2026-11-26T00:00:01Z' })]), null);
  });

  it('ignores later PRs with no shared file, earlier ones, and ones that are not fixes', () => {
    assert.equal(findFollowUp(MERGED, [later({ files: [{ path: 'src/c.ts' }] })]), null);
    assert.equal(findFollowUp(MERGED, [later({ mergedAt: '2026-10-31T00:00:00Z' })]), null);
    assert.equal(findFollowUp(MERGED, [later({ title: 'Add the next workflow step' })]), null);
  });

  it('flags a revert that names the PR even when it lists no files, and not one naming a longer number', () => {
    assert.equal(findFollowUp(MERGED, [later({ number: 300, title: 'Revert "Skip empty rules" (#100)', files: [] })]), 300);
    assert.equal(findFollowUp(MERGED, [later({ number: 300, title: 'Revert "Retry rules" (#1001)', files: [] })]), null);
    assert.equal(findFollowUp(MERGED, [later({ number: 300, title: 'Revert "Skip empty rules"', files: [] })]), 300);
  });
});
