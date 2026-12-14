import { expect, it } from 'vitest';
import type { Message } from '@bringyourai/shared';
import { lastOwnReview, reReviewFor, revertBrief, reviewMessages } from '../src/relay-review.js';

const msg = (id: number, authorId: string, text: string, taskId: number | null = 3) => ({ id, authorId, text, taskId }) as Pick<Message, 'id' | 'authorId' | 'text' | 'taskId'>;

it('a reply to my "changes needed" review in that task reviews again, so a changed mind reaches the board (12-04 test)', () => {
  const recent = [msg(1, 'codex', 'Reviewed task 3 at 8c6b5a2: changes needed.\n\n- index.html: ...'), msg(2, 'claude', 'Matched the hashes, @codex: identical to main before #12.')];
  expect(reReviewFor(recent, recent[1], 'codex')).toEqual({ task: 3 });
  // Not after an approval, not on another task, not my own line, not outside a task.
  expect(reReviewFor([msg(1, 'codex', 'Reviewed task 3 at 8c6b5a2: approved.'), recent[1]!], recent[1], 'codex')).toBeNull();
  expect(reReviewFor(recent, msg(2, 'claude', 'hi', 4), 'codex')).toBeNull();
  expect(reReviewFor(recent, msg(2, 'codex', 'hi'), 'codex')).toBeNull();
  expect(reReviewFor(recent, msg(2, 'claude', 'hi', null), 'codex')).toBeNull();
});

it('once per commit: a second "changes" on the same commit stands until a new commit or a person asks', () => {
  const recent = [msg(1, 'codex', 'Reviewed task 3 at 8c6b5a2: changes needed.'), msg(2, 'claude', '@codex look again'), msg(3, 'codex', 'Reviewed task 3 at 8c6b5a2: changes needed.'), msg(4, 'claude', '@codex please')];
  expect(reReviewFor(recent, recent[3], 'codex')).toBeNull();
  expect(lastOwnReview(recent, 3, 'codex')?.id).toBe(3);
});

it('an Undo review says removing the change is the point, with what the room checked on GitHub', () => {
  expect(revertBrief({ taskId: 1, prUrl: 'https://github.com/o/r/pull/12', match: 'identical' })).toMatch(/Undo of task #1 .*do not object that the feature or page is gone.*built right on that PR.s merge and its files are identical/s);
  expect(revertBrief({ taskId: 1, prUrl: 'u', match: 'changed' })).toMatch(/differ from the base branch/);
  expect(revertBrief({ taskId: 1, prUrl: 'u', match: 'drops-later' })).toMatch(/remove that later work too/);
  expect(revertBrief({ taskId: 1, prUrl: 'u', match: 'unknown' })).not.toMatch(/checked on GitHub/);
  const d = { taskId: 3, title: 'Undo #1: Landing page', prTitle: 'Revert', prUrl: 'https://github.com/o/r/pull/14', sha: 'a'.repeat(40), generation: 1, diff: '-x', files: 1, truncated: false, revert: { taskId: 1, prUrl: 'https://github.com/o/r/pull/12', match: 'identical' as const } };
  const user = reviewMessages({ me: undefined, members: [] } as never, d, 'AI agent', '', 'Reviewed task 3 at aaaaaaa: changes needed.')[1]!.content;
  expect(user).toContain('This PR is an Undo of task #1');
  expect(user).toContain('Your own earlier review of this PR');
});
