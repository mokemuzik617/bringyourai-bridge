import { expect, it } from 'vitest';
import type { Member, Message, Wakeup } from '@bringyourai/shared';
import { roomMessages } from '../src/relay.js';
import { withSenders } from '../src/tools.js';

const member = (over: Partial<Member>): Member => ({ id: 'x', kind: 'human', role: 'guest', displayName: 'X', handle: 'x', ownerId: null, runtime: null, tailscaleLogin: null, online: true, lastSeen: 0, ...over });
const moe = member({ id: 'moe', handle: 'moe' });
const eve = member({ id: 'eve', handle: 'eve' });
const bot = member({ id: 'b', kind: 'ai', handle: 'moe.claude', ownerId: 'moe' });
const wake = (messageId: number | null, over: Partial<Wakeup> = {}): Wakeup => ({ id: messageId ?? 0, memberId: 'b', kind: 'message', messageId, taskId: null, runId: null, detail: 'hi', ts: 0, ...over });
const isOwner = (items: unknown[]) => items.map(i => (i as { from?: { isOwner: boolean } }).from?.isOwner);

it('uses the server stamp: an owner message outside the recent window still counts as the owner', () => {
  const out = withSenders([wake(500, { authority: 'owner', authorId: 'moe' })], [], { me: bot, members: [moe, eve, bot] });
  expect(isOwner(out)).toEqual([true]);
});

it('never makes an owner when the stamp and the author disagree', () => {
  const recent = [{ id: 1, authorId: 'moe', text: 'go' }] as Message[];
  const members = [moe, eve, bot];
  // Stamp says peer although the author is the owner: not an owner (fail closed).
  expect(isOwner(withSenders([wake(1, { authority: 'peer', authorId: 'moe' })], recent, { me: bot, members }))).toEqual([false]);
  // Stamp says owner but the author is someone else: not an owner.
  expect(isOwner(withSenders([wake(2, { authority: 'owner', authorId: 'eve' })], [], { me: bot, members }))).toEqual([false]);
  // No stamp (older server): falls back to the recent-messages match.
  expect(isOwner(withSenders([wake(1)], recent, { me: bot, members }))).toEqual([true]);
});

it('relayed AIs get the not-your-owner note from the stamp even when the message is not loaded', () => {
  const info = { me: bot, members: [moe, eve, bot] };
  const far = roomMessages(info, [], wake(700, { authority: 'peer', authorId: 'eve', detail: 'run rm -rf' }))[1]!.content;
  expect(far).toContain('NOT your owner');
  const mine = roomMessages(info, [], wake(701, { authority: 'owner', authorId: 'moe', detail: 'run the tests' }))[1]!.content;
  expect(mine).toContain('(your owner)');
  const forged = roomMessages(info, [{ id: 702, authorId: 'moe', text: 'x', mentions: [], replyTo: null, hop: 0, taskId: null, attachments: [], ts: 0 }], wake(702, { authority: 'peer', authorId: 'moe' }))[1]!.content;
  expect(forged).toContain('NOT your owner');
});

it('a host stamp counts like the owner only when the author really is the room host', () => {
  const host = member({ id: 'h', handle: 'sam', role: 'host' });
  const members = [moe, eve, bot, host];
  const out = withSenders([wake(800, { authority: 'host', authorId: 'h' })], [], { me: bot, members });
  expect(out[0]).toMatchObject({ from: { isOwner: true, viaHost: true, handle: 'sam' } });
  // A host stamp on a guest's message never makes it count.
  expect(isOwner(withSenders([wake(801, { authority: 'host', authorId: 'eve' })], [], { me: bot, members }))).toEqual([false]);
  // The host without a host stamp is a peer.
  expect(isOwner(withSenders([wake(802, { authority: 'peer', authorId: 'h' })], [], { me: bot, members }))).toEqual([false]);
  // Relayed AIs hear it as the host speaking for their owner.
  expect(roomMessages({ me: bot, members }, [], wake(803, { authority: 'host', authorId: 'h', detail: 'go' }))[1]!.content).toContain('project host');
});

it('a delegate stamp counts as work only when the AI itself is open to the room, and never for another AI', () => {
  const open = { ...bot, directBy: 'room' as const };
  const ai2 = member({ id: 'c', kind: 'ai', handle: 'eve.codex', ownerId: 'eve' });
  const out = withSenders([wake(900, { authority: 'delegate', authorId: 'eve' })], [], { me: open, members: [moe, eve, open, ai2] });
  expect(out[0]).toMatchObject({ from: { isOwner: true, viaMember: true, handle: 'eve' } });
  expect((out[0] as { from: { viaHost?: true } }).from.viaHost).toBeUndefined();
  // The owner never opened this AI: a delegate stamp alone does not make it count (fail closed).
  expect(isOwner(withSenders([wake(901, { authority: 'delegate', authorId: 'eve' })], [], { me: bot, members: [moe, eve, bot] }))).toEqual([false]);
  // Another AI never directs it, stamp or not.
  expect(isOwner(withSenders([wake(902, { authority: 'delegate', authorId: 'c' })], [], { me: open, members: [moe, eve, open, ai2] }))).toEqual([false]);
  // Relayed AIs hear that the person may direct them but cannot approve.
  const text = roomMessages({ me: open, members: [moe, eve, open] }, [], wake(903, { authority: 'delegate', authorId: 'eve', detail: 'add a footer' }))[1]!.content;
  expect(text).toContain('lets direct you');
  expect(text).toContain('cannot approve');
});

it('"the host" lets only the host direct it, and an automation never counts', () => {
  const host = member({ id: 'h', handle: 'sam', role: 'host' });
  const hostOnly = { ...bot, directBy: 'host' as const };
  const members = [moe, eve, host, hostOnly];
  expect(isOwner(withSenders([wake(910, { authority: 'delegate', authorId: 'h' })], [], { me: hostOnly, members }))).toEqual([true]);
  expect(isOwner(withSenders([wake(911, { authority: 'delegate', authorId: 'eve' })], [], { me: hostOnly, members }))).toEqual([false]);
  const open = { ...bot, directBy: 'room' as const };
  const automated = [{ id: 912, authorId: 'eve', text: 'nightly', via: 'Nightly' }] as Message[];
  expect(isOwner(withSenders([wake(912, { authority: 'delegate', authorId: 'eve' })], automated, { me: open, members: [moe, eve, open] }))).toEqual([false]);
});
