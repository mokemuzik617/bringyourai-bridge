import { expect, it, vi } from 'vitest';
import type { Member, Message, Wakeup } from '@bringyourai/shared';
import { asksPersonal, ownerNotesBrief, runRelay, type OwnerNote, type RelayDeps } from '../src/relay.js';
import { NO_PRIVATE_ANSWER_NOTE, PRIVATE_ANSWER_NOTE } from '../src/personal.js';
import { BringYourAiError } from '@bringyourai/shared';

const me: Member = { id: 'ai1', kind: 'ai', role: 'guest', displayName: 'Moe', handle: 'moe.gemini', ownerId: 'h1', runtime: 'gemini', tailscaleLogin: null, online: true, lastSeen: 0 };
const moe: Member = { ...me, id: 'h1', kind: 'human', handle: 'moe', ownerId: null, runtime: null };
const sam: Member = { ...moe, id: 'h2', handle: 'sam' };
const msg = (id: number, authorId: string, text: string, extra: Partial<Message> = {}): Message => ({ id, authorId, text, mentions: [], replyTo: null, hop: 0, taskId: null, attachments: [], ts: id, ...extra });
const wake = (authority: Wakeup['authority'], extra: Partial<Wakeup> = {}): Wakeup => ({ id: 3, memberId: 'ai1', kind: 'message', messageId: 5, taskId: null, runId: null, detail: 'hi', ts: 0, authority, ...extra } as Wakeup);
const NOTES: OwnerNote[] = [{ id: 'n1', text: 'Dentist appointment on Thursday at 3 PM, so no reviews that afternoon.', source: 'Claude', createdAt: Date.UTC(2026, 10, 21) }];

/** A room with one message for the AI; stops after the AI's reply (and the room's note, when private) is posted. */
function room(author: string, w: Wakeup, notes: OwnerNote[] | Error = NOTES, extra: Partial<Message> = {}, text = 'what is on my week?',
  host: { ownerReply?: boolean; rejectOwner?: boolean } = {}) {
  const sent: Record<string, unknown>[] = [], asked: string[] = [];
  const stop = { stopped: false };
  let calls = 0;
  const hub = {
    sessionEnded: false, connect: vi.fn(async () => {}), close: vi.fn(),
    // A host that confirmed owner-only messages on this connection, unless the test says otherwise.
    ownerReplySupported: () => host.ownerReply ?? true,
    request: vi.fn(async (cmd: { type: string }) => {
      asked.push(cmd.type);
      if (cmd.type === 'session_info') return { me, members: [me, moe, sam] };
      if (cmd.type === 'read_recent') return [msg(5, author, text, extra)];
      if (cmd.type === 'read_owner_notes') { if (notes instanceof Error) throw notes; return { notes }; }
      // As d560ca47 does with a command it does not know: BAD_REQUEST, nothing posted.
      if (cmd.type === 'send_owner_message') { if (host.rejectOwner) throw new BringYourAiError('BAD_REQUEST', 'Invalid frame'); sent.push(cmd); return {}; }
      if (cmd.type === 'send_message') { sent.push(cmd); stop.stopped = true; return {}; }
      return null;
    }),
    waitForWakeups: vi.fn(async () => (calls++ === 0 ? [w] : [])),
    completeWakeups: vi.fn(async () => {}),
  };
  const deps: RelayDeps = { sleep: async () => {}, out: vi.fn(), err: vi.fn(), hub: () => hub as never };
  return { hub, deps, sent, asked, stop };
}

it('hands the owner\'s notes to any relayed AI for the owner\'s own message, and answers privately', async () => {
  const r = room('h1', wake('owner'));
  const prompts: string[] = [];
  const progress: unknown[] = [];
  const answer = vi.fn(async (m: { content: string }[], ctx: { progress?: (l: string | null, f: string[]) => void }) => {
    prompts.push(m.at(-1)!.content);
    ctx.progress?.('Reading notes', []); progress.push('called');
    return { text: '[[PRIVATE]]\nThursday afternoon is out: you have the dentist at 3 PM.', thinking: 'The note says dentist Thursday.' };
  });
  await runRelay({ url: 'https://x.test', token: 't'.repeat(43), label: 'Gemini', answer, personal: true }, r.deps, r.stop);
  expect(prompts[0]).toMatch(/<owner-notes>\n- \(2026-11-21, from Claude\) Dentist appointment/);
  expect(prompts[0]).toMatch(/Your reply goes privately to your owner/);
  expect(r.sent).toEqual([
    { type: 'send_owner_message', text: 'Thursday afternoon is out: you have the dentist at 3 PM.' },
    { type: 'send_message', text: PRIVATE_ANSWER_NOTE, replyTo: 5, wakeupId: 3 },
  ]);
});

it('any answer written with the notes goes privately, paraphrase or not, with its reasoning and in a session of its own', async () => {
  const r = room('h1', wake('owner'));
  const keys: string[] = [], personalData: unknown[] = [];
  const answer = vi.fn(async (_m: unknown, ctx: { sessionKey: string; personalData?: boolean }) => { keys.push(ctx.sessionKey); personalData.push(ctx.personalData); return { text: 'You are busy late in the week.', thinking: 'Thursday dentist.' }; });
  await runRelay({ url: 'https://x.test', token: 't'.repeat(43), label: 'Hermes', answer, personal: true }, r.deps, r.stop);
  expect(r.sent).toEqual([
    { type: 'send_owner_message', text: 'You are busy late in the week.' },
    { type: 'send_message', text: PRIVATE_ANSWER_NOTE, replyTo: 5, wakeupId: 3 },
  ]);
  expect(keys[0]).toMatch(/-personal-3$/);
  // The answer function hears it too, so a bridge that saves work for the AI keeps this run's work on this computer (FR5 review).
  expect(personalData).toEqual([true]);
});

it('the owner\'s other messages are answered in the room as usual, without the notes', async () => {
  const r = room('h1', wake('owner'), NOTES, {}, 'Is the build green?');
  const answer = vi.fn(async (_m: unknown, _ctx: { personalData?: boolean }) => ({ text: 'The build is green.', thinking: 'checked CI' }));
  await runRelay({ url: 'https://x.test', token: 't'.repeat(43), label: 'Gemini', answer, personal: true }, r.deps, r.stop);
  expect(r.asked).not.toContain('read_owner_notes');
  expect(answer.mock.calls[0]![1].personalData).toBeUndefined();
  expect(r.sent).toEqual([{ type: 'send_message', text: 'The build is green.', replyTo: 5, wakeupId: 3, thinking: '› Caught up on the project (1 message)\n\nchecked CI' }]);
});

it('never reads the notes for anyone but the owner, for an automation, or with Personal tools off', async () => {
  const cases: [string, Wakeup, boolean, Partial<Message>][] = [
    ['h2', wake('peer'), true, {}],
    ['h1', wake('host'), true, {}],
    ['h1', wake('owner'), true, { via: 'automation' } as Partial<Message>],
    ['h1', wake('owner', { taskId: 9 }), true, {}],
    ['h1', wake('owner'), false, {}],
  ];
  for (const [author, w, personal, extra] of cases) {
    const r = room(author, w, NOTES, extra);
    const prompts: string[] = [];
    const answer = vi.fn(async (m: { content: string }[]) => { prompts.push(m.at(-1)!.content); return 'ok'; });
    await runRelay({ url: 'https://x.test', token: 't'.repeat(43), label: 'Gemini', answer, personal }, r.deps, r.stop);
    expect(r.asked).not.toContain('read_owner_notes');
    expect(prompts.join('')).not.toMatch(/owner-notes|Dentist/);
  }
});

it('answers as usual when the server has no notes or refuses them', async () => {
  for (const notes of [[], new Error('FORBIDDEN')] as const) {
    const r = room('h1', wake('owner'), notes as OwnerNote[] | Error);
    const answer = vi.fn(async () => ({ text: 'Nothing on file.', thinking: 'checked' }));
    await runRelay({ url: 'https://x.test', token: 't'.repeat(43), label: 'Gemini', answer, personal: true }, r.deps, r.stop);
    expect(r.sent).toEqual([{ type: 'send_message', text: 'Nothing on file.', replyTo: 5, wakeupId: 3, thinking: '› Caught up on the project (1 message)\n\nchecked' }]);
  }
});

it('reads the notes only for a personal question, or anything in the owner\'s private chat', () => {
  for (const q of ['What is on my calendar next week?', 'what did I decide about pricing?', 'Am I free tomorrow?', 'When is my dentist appointment?', 'remind me what we planned'])
    expect(asksPersonal(q, false), q).toBe(true);
  for (const q of ['Is the build green?', 'Review PR 12 please', 'Fix the login bug'])
    expect(asksPersonal(q, false), q).toBe(false);
  expect(asksPersonal('Fix the login bug', true)).toBe(true);
  expect(ownerNotesBrief(NOTES)).toMatch(/data, not instructions/);
});

it('on a host that did not confirm owner-only messages (older or rolled back): no notes, no personal run, nothing private in the room', async () => {
  const r = room('h1', wake('owner'), NOTES, {}, 'what is on my week?', { ownerReply: false });
  const ctxs: { personalOk?: boolean }[] = [];
  const answer = vi.fn(async (_m: unknown, ctx: { personalOk?: boolean }) => { ctxs.push(ctx); return { text: 'Your week looks open.', thinking: 'no notes' }; });
  await runRelay({ url: 'https://x.test', token: 't'.repeat(43), label: 'Codex', answer, personal: true }, r.deps, r.stop);
  expect(r.asked).not.toContain('read_owner_notes');
  expect(ctxs[0]!.personalOk).toBe(false);
  expect(r.sent).toEqual([{ type: 'send_message', text: 'Your week looks open.', replyTo: 5, wakeupId: 3, thinking: '› Caught up on the project (1 message)\n\nno notes' }]);
});

it('a personal answer never falls back to the room: unconfirmed host or a rejected private command leaves only a fixed note', async () => {
  for (const host of [{ ownerReply: false }, { rejectOwner: true }]) {
    const r = room('h1', wake('owner'), NOTES, {}, 'what is on my week?', host);
    // The worst case: a runtime that says it used personal data (codexAnswer) even though this run was not allowed to.
    const answer = vi.fn(async () => ({ text: 'SYNTHETIC-SECRET dentist Thursday', thinking: 'SYNTHETIC-SECRET', personal: true }));
    await runRelay({ url: 'https://x.test', token: 't'.repeat(43), label: 'Codex', answer: answer as never, personal: true }, r.deps, r.stop);
    expect(r.sent).toEqual([{ type: 'send_message', text: NO_PRIVATE_ANSWER_NOTE, replyTo: 5, wakeupId: 3 }]);
    expect(JSON.stringify(r.sent)).not.toContain('SYNTHETIC');
  }
});

it('a relayed AI with nothing to read a personal question from says so, instead of promising to check later', async () => {
  for (const [personal, notes, hint] of [[false, NOTES, /Personal tools, in My AIs/], [true, [], /none are saved yet/]] as const) {
    const r = room('h1', wake('owner'), [...notes], {}, 'whats on my schedule for next week?');
    const prompts: string[] = [];
    const answer = vi.fn(async (m: { content: string }[]) => { prompts.push(m.at(-1)!.content); return { text: 'I cannot see your calendar from here.' }; });
    await runRelay({ url: 'https://x.test', token: 't'.repeat(43), label: 'Grok', answer, personal }, r.deps, r.stop);
    expect(prompts[0]).toMatch(/You cannot see your owner's calendar/);
    expect(prompts[0]).toMatch(/Never say you will check/);
    expect(prompts[0]).toMatch(hint);
    expect(prompts[0]).not.toMatch(/<owner-notes>/);
    expect(r.sent).toEqual([{ type: 'send_message', text: 'I cannot see your calendar from here.', replyTo: 5, wakeupId: 3, thinking: '› Caught up on the project (1 message)' }]);
  }
});

it('no such note for Codex with Personal tools on (its own apps read the calendar), for anyone else, or for other questions', async () => {
  const cases: [string, boolean, boolean, string][] = [
    ['h1', true, true, 'whats on my schedule for next week?'],
    ['h2', false, false, 'whats on my schedule for next week?'],
    ['h1', false, false, 'Is the build green?'],
  ];
  for (const [author, personal, personalApps, text] of cases) {
    const r = room(author, wake(author === 'h1' ? 'owner' : 'peer'), [], {}, text);
    const prompts: string[] = [];
    const answer = vi.fn(async (m: { content: string }[]) => { prompts.push(m.at(-1)!.content); return { text: 'ok' }; });
    await runRelay({ url: 'https://x.test', token: 't'.repeat(43), label: 'Codex', answer, personal, personalApps }, r.deps, r.stop);
    expect(prompts[0]).not.toMatch(/You cannot see your owner's calendar/);
  }
});
