import { expect, it } from 'vitest';
import { applyClaims, roomMessages, usageLimitUntil } from '../src/relay.js';
import { conversationOnly } from '@bringyourai/shared';

const hub = (calls: unknown[] = []) => ({ request: async (c: unknown) => { calls.push(c); return { branch: 'task/1' }; } }) as never;

it('a long unclosed [[CLAIM line is read in linear time, never freezing the bridge', async () => {
  const started = Date.now();
  for (const n of [40, 400, 4000]) await applyClaims(hub(), `Sure:\n[[CLAIM #${'1'.repeat(n)}]`, true, []);
  await applyClaims(hub(), `[[CLAIM ${'#1 '.repeat(2000)}`, true, []);
  expect(Date.now() - started).toBeLessThan(500);
});

it('still reads a list of claims: separated by spaces, commas or "or"', async () => {
  const calls: { taskId?: number }[] = [];
  const out = await applyClaims(hub(calls), 'Picking.\n[[CLAIM #3, #4 or #5]]', true, []);
  expect(calls.map(c => c.taskId)).toEqual([3]);
  expect(out).toContain('Took task #3');
});

it('drops only AI-written bookkeeping from the history, never a person\'s message', () => {
  const lines = [
    { id: 1, authorId: 'ai', text: 'Hi everyone, codex here. Mention me when you need me.' },
    { id: 2, authorId: 'moe', text: 'Hi everyone, Moe here. Grok owns the pricing page from now on.' },
    { id: 3, authorId: 'moe', text: 'Hey all, the deploy is in. Do not touch prod tonight.' },
  ];
  const kept = conversationOnly(lines, m => m.authorId === 'ai');
  expect(kept.map(m => m.id)).toEqual([2, 3]);
  const members = [{ id: 'moe', kind: 'human', handle: 'moe', displayName: 'Moe', role: 'host' }, { id: 'ai', kind: 'ai', handle: 'moe.codex', displayName: 'codex', ownerId: 'moe', role: 'guest' }];
  const msgs = roomMessages({ me: members[1] as never, members: members as never, repo: 'a/b' }, [...lines, { id: 9, authorId: 'moe', text: 'go' }] as never,
    { id: 1, kind: 'message', messageId: 9, detail: '', authority: 'owner', authorId: 'moe', taskId: null } as never);
  expect(msgs[1]!.content).toContain('Grok owns the pricing page');
  expect(msgs[1]!.content).not.toContain('Mention me when you need me');
});

it('a short burst of throttling never marks the AI out of usage; a plan that ran out does', () => {
  expect(usageLimitUntil('Error: 429 Too Many Requests', 0)).toBeNull();
  expect(usageLimitUntil('rate limit exceeded, retry in 20s', 0)).toBeNull();
  expect(usageLimitUntil('Individual quota reached. Resets in 2h', 0)).toBeGreaterThan(0);
  expect(usageLimitUntil('You have reached your free Grok Build usage limit for now.', 0)).toBeGreaterThan(0);
});
