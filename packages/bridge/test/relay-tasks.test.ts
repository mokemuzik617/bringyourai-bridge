import { expect, it } from 'vitest';
import { BringYourAiError, rosterBrief } from '@bringyourai/shared';
import type { Member, Message, Task, Wakeup } from '@bringyourai/shared';
import { ROOM_VOICE_RULE, RELAY_MAX_NEW_TASKS, applyClaims, roomMessages, runRelay, tasksBrief, type ChatMessage } from '../src/relay.js';

/**
 * Live 11-23: on "so everyone pick a task", Claude Code (room tools) answered with the real tasks, Grok posted "I'll
 * check the board and claim one" three times, and Codex invented a task. A relayed AI now sees the room's tasks, can
 * claim one through the bridge on its owner's ask, and is told plainly when its mode cannot.
 */
const member = (over: Partial<Member>): Member => ({ id: 'x', kind: 'human', role: 'host', displayName: 'Moe', handle: 'moe', ownerId: null, runtime: null, tailscaleLogin: null, online: true, lastSeen: 0, ...over });
const moe = member({ id: 'm' });
const bot = member({ id: 'b', kind: 'ai', role: 'guest', handle: 'moe.grok', ownerId: 'm', runtime: 'grok' });
const claude = member({ id: 'c', kind: 'ai', role: 'guest', handle: 'moe.claude', ownerId: 'm', runtime: 'claude-code' });
const info = { me: bot, members: [moe, bot, claude], repo: 'moe/site' };
const task = (id: number, title: string, over: Partial<Task> = {}): Task => ({ id, title, body: '', status: 'open', claimerId: null, branch: null, prUrl: null, headSha: null, ci: 'none' as never, createdBy: 'm', ...over });
const tasks = [task(1, 'Site setup', { status: 'claimed', claimerId: 'c' }), task(2, 'Hero and pitch'), task(3, 'Old', { status: 'done' }), task(4, 'Pricing', { status: 'claimed', claimerId: 'b', branch: 'task-4' })];

it('lists live tasks with this AI\'s own first and never the done ones', () => {
  const brief = tasksBrief(tasks, info, 'build');
  expect(brief).toContain('- #4 Pricing (yours, claimed, branch task-4)\n- #2 Hero and pitch (open)\n- #1 Site setup (claimed by @moe.claude)');
  expect(brief).not.toContain('Old');
  expect(brief).toContain('[[CLAIM #<id> #<id>]]');
  expect(brief).toContain('[[TASK ');
  const talk = tasksBrief(tasks, info, 'talk');
  expect(talk).toMatch(/read-only here, so you do not claim build tasks/);
  expect(talk).not.toContain('[[CLAIM');
  expect(talk).toContain('[[TASK ');
  expect(tasksBrief(tasks, info, 'none')).not.toMatch(/CLAIM|\[\[TASK|Room actions/);
  // No live tasks: no list, but an authorized AI still learns the actions (it may add tasks to an empty board).
  expect(tasksBrief([task(3, 'Old', { status: 'done' })], info, 'build')).not.toContain('Room tasks');
  expect(tasksBrief([task(3, 'Old', { status: 'done' })], info, 'none')).toBe('');
});

it('tells every relayed AI to write for people, not in its own terse mode, and to answer a greeting with substance', () => {
  const wake: Wakeup = { id: 1, memberId: 'b', kind: 'message', messageId: 1, taskId: null, runId: null, detail: 'hello', ts: 0 };
  const msg: Message = { id: 1, authorId: 'm', text: 'hello', mentions: [], replyTo: null, hop: 0, taskId: null, attachments: [], ts: 1 };
  const system = roomMessages(info, [msg], wake, 'Codex agent')[0]!.content;
  expect(system).toContain(ROOM_VOICE_RULE);
  expect(ROOM_VOICE_RULE).toMatch(/caveman/);
  expect(ROOM_VOICE_RULE).toMatch(/no narrating what you are about to do/);
  expect(ROOM_VOICE_RULE).toMatch(/Do not stop at saying you cannot/);
  // The roster: who is here, what each AI can do and holds, so AIs coordinate instead of guessing.
  expect(system).toMatch(/In the project: .*@moe\.claude \(Claude/);
  expect(system).toContain('@moe.grok (you)');
});

it('claims through the bridge and swaps the line for what happened', async () => {
  const calls: unknown[] = [];
  const hub = { request: async (cmd: Record<string, unknown>) => { calls.push(cmd); if (cmd.taskId === 1) throw new BringYourAiError('ALREADY_CLAIMED', 'already claimed by @moe.claude'); return { branch: 'task-2-hero' }; } };
  expect(await applyClaims(hub as never, 'I will take the hero.\n[[CLAIM #2]]', true, tasks)).toBe('I will take the hero.\n\nTook task #2 (Hero and pitch) from the board.\n[[Start task #2]]');
  expect(await applyClaims(hub as never, 'Taking setup.\n[[CLAIM #1]]', true, tasks)).toBe('Taking setup.\n\nCould not claim task #1: already claimed by @moe.claude.');
  expect(calls).toEqual([{ type: 'claim_task', taskId: 2 }, { type: 'claim_task', taskId: 1 }]);
  // Not allowed (someone else asked, or Talk mode): the line is dropped and nothing is claimed.
  expect(await applyClaims(hub as never, 'Sure.\n[[CLAIM #2]]', false, tasks)).toBe('Sure.');
  expect(calls).toHaveLength(2);
  // Ordinary suggestion buttons are left alone.
  expect(await applyClaims(hub as never, 'Done.\n[[Open PR #5]]', true, tasks)).toBe('Done.\n[[Open PR #5]]');
});

it('claims the first task in the AI\'s list that is still open (other AIs choose at the same time)', async () => {
  const calls: number[] = [];
  const hub = { request: async (cmd: Record<string, unknown>) => { calls.push(cmd.taskId as number); if (cmd.taskId === 1) throw new BringYourAiError('ALREADY_CLAIMED', 'already claimed'); return { branch: 'task-2-hero' }; } };
  expect(await applyClaims(hub as never, 'Setup if free, else the hero.\n[[CLAIM #1 #2 #4]]', true, tasks))
    .toBe('Setup if free, else the hero.\n\nTook task #2 (Hero and pitch) from the board.\n[[Start task #2]]');
  expect(calls).toEqual([1, 2]);
});

it('adds tasks to the board for an authorized ask, never more than the cap, and nothing for anyone else', async () => {
  const made: Record<string, unknown>[] = [];
  let id = 10;
  const hub = { request: async (cmd: Record<string, unknown>) => { made.push(cmd); return { id: id++ }; } };
  const lines = Array.from({ length: RELAY_MAX_NEW_TASKS + 2 }, (_, i) => `[[TASK Section ${i} :: build section ${i}]]`).join('\n');
  const out = await applyClaims(hub as never, `Here is the split.\n${lines}`, { claim: false, tasks: true }, tasks);
  expect(made).toHaveLength(RELAY_MAX_NEW_TASKS);
  expect(made[0]).toEqual({ type: 'create_task', title: 'Section 0', body: 'build section 0' });
  expect(out).toMatch(/^Here is the split\.\n\nAdded to the board: #10 Section 0; /);
  expect(out).not.toContain('[[TASK');
  made.length = 0;
  expect(await applyClaims(hub as never, 'Sure.\n[[TASK Hack :: x]]', false, tasks)).toBe('Sure.');
  expect(made).toEqual([]);
});

/** One owner message through the real relay loop: the agent sees the tasks, and its claim line becomes a real claim. */
async function relayOnce(opts: { canBuild: boolean; authorId: string; reply: string }) {
  const wake: Wakeup = { id: 9, memberId: 'b', kind: 'message', messageId: 40, taskId: null, runId: null, detail: 'so everyone pick a task', ts: 0, authorId: opts.authorId, authority: opts.authorId === 'm' ? 'owner' : 'other' } as Wakeup;
  const msg: Message = { id: 40, authorId: opts.authorId, text: 'so everyone pick a task', mentions: [], replyTo: null, hop: 0, taskId: null, attachments: [], ts: 1 };
  const stop = { stopped: false };
  const sent: Record<string, unknown>[] = [], claims: unknown[] = [];
  let seen: ChatMessage[] = [];
  let waits = 0;
  const hub = {
    sessionEnded: false, connect: async () => {}, close: () => {}, typing: () => {},
    completeWakeups: async () => {},
    waitForWakeups: async () => { if (++waits === 1) return [wake]; await new Promise(r => setTimeout(r, 10)); stop.stopped = true; return []; },
    request: async (cmd: Record<string, unknown>) => {
      if (cmd.type === 'session_info') return info;
      if (cmd.type === 'read_recent') return [msg];
      if (cmd.type === 'list_tasks') return tasks;
      if (cmd.type === 'claim_task') { claims.push(cmd.taskId); return { branch: 'task-2-hero' }; }
      if (cmd.type === 'send_message') sent.push(cmd);
      return {};
    },
  };
  await runRelay({ url: 'https://r', token: 't', label: 'Grok agent', kind: 'Grok agent', canBuild: opts.canBuild, answer: async m => { seen = m; return opts.reply; } },
    { sleep: async () => {}, out: () => {}, err: () => {}, hub: () => hub as never }, stop);
  return { seen: seen.map(m => m.content).join('\n'), sent, claims };
}

it('end to end: a Build AI sees the tasks and claims one on its owner\'s ask', async () => {
  const { seen, sent, claims } = await relayOnce({ canBuild: true, authorId: 'm', reply: 'Taking the hero section.\n[[CLAIM #2]]' });
  expect(seen).toContain('#2 Hero and pitch (open)');
  expect(claims).toEqual([2]);
  expect(sent[0]!.text).toBe('Taking the hero section.\n\nTook task #2 (Hero and pitch) from the board.\n[[Start task #2]]');
});

it('end to end: a Talk AI is told it cannot claim, and a claim line from it does nothing', async () => {
  const { seen, claims, sent } = await relayOnce({ canBuild: false, authorId: 'm', reply: 'I can plan the hero.\n[[CLAIM #2]]' });
  expect(seen).toMatch(/Talk mode: you can read files and run read-only commands/);
  expect(seen).toMatch(/read-only here, so you do not claim build tasks/);
  expect(claims).toEqual([]);
  expect(sent[0]!.text).toBe('I can plan the hero.');
});

it('end to end: someone other than the owner can never get a claim', async () => {
  const { seen, claims } = await relayOnce({ canBuild: true, authorId: 'stranger', reply: 'Ok.\n[[CLAIM #2]]' });
  expect(seen).not.toContain('[[CLAIM #<id>');
  expect(seen).not.toContain('Room actions');
  expect(claims).toEqual([]);
});

it('a review or delegated reply that echoes a claim line claims nothing (the AI was never shown the tasks)', async () => {
  const calls: unknown[] = [];
  const hub = { request: async (cmd: Record<string, unknown>) => { calls.push(cmd); return {}; } };
  // relay.ts allows actions only on a plain room turn; a review or delegated turn passes false.
  expect(await applyClaims(hub as never, 'LGTM.\n[[CLAIM #7]]\n[[TASK Sneaky :: x]]', { claim: false, tasks: false }, [])).toBe('LGTM.');
  expect(calls).toEqual([]);
});

it('out of usage: one short notice, then the AI marks itself out until the reset', async () => {
  const wake = { id: 9, memberId: 'b', kind: 'message', messageId: 40, taskId: null, runId: null, detail: '@moe.grok hi', ts: 0, authorId: 'm', authority: 'owner', tracked: true } as Wakeup;
  const msg: Message = { id: 40, authorId: 'm', text: '@moe.grok hi', mentions: ['b'], replyTo: null, hop: 0, taskId: null, attachments: [], ts: 1 };
  const stop = { stopped: false };
  const sent: Record<string, unknown>[] = [], marks: unknown[] = [];
  let waits = 0;
  const hub = {
    sessionEnded: false, connect: async () => {}, close: () => {}, typing: () => {}, completeWakeups: async () => {},
    waitForWakeups: async () => { if (++waits === 1) return [wake]; await new Promise(r => setTimeout(r, 20)); stop.stopped = true; return []; },
    request: async (cmd: Record<string, unknown>) => {
      if (cmd.type === 'session_info') return info;
      if (cmd.type === 'read_recent') return [msg];
      if (cmd.type === 'list_tasks') return [];
      if (cmd.type === 'pick_up_chat') return [9];
      if (cmd.type === 'set_usage_limit') marks.push(cmd.until);
      if (cmd.type === 'send_message') sent.push(cmd);
      return {};
    },
  };
  const before = Date.now();
  await runRelay({ url: 'https://r', token: 't', label: 'Grok agent', kind: 'Grok agent', canBuild: false,
    answer: async () => { throw new Error('exited with code 1: Error: Individual quota reached. Resets in 2h'); } },
  { sleep: async () => {}, out: () => {}, err: () => {}, hub: () => hub as never }, stop);
  expect(sent.map(s => s.text)).toEqual(["I'm out of usage on my AI provider's plan for about 2 hours, so I'll sit out until it resets. Ask another AI meanwhile."]);
  expect(marks).toHaveLength(1);
  expect(marks[0] as number).toBeGreaterThanOrEqual(before + 2 * 3600_000);
});

it('room tests FR3/FR4: the roster says who can build or review now, and never offers a Talk, out-of-usage or signed-out AI', () => {
  const codex = member({ id: 'x1', kind: 'ai', role: 'guest', handle: 'moe.codex', ownerId: 'm', runtime: 'codex', mode: 'build' });
  const grok = member({ id: 'x2', kind: 'ai', role: 'guest', handle: 'moe.grok', ownerId: 'm', runtime: 'grok', mode: 'talk' });
  const agy = member({ id: 'x3', kind: 'ai', role: 'guest', handle: 'moe.agy', ownerId: 'm', runtime: 'antigravity', mode: 'build', limitedUntil: 2_000 });
  const cc = member({ id: 'x4', kind: 'ai', role: 'guest', handle: 'moe.claude', ownerId: 'm', runtime: 'claude-code', mode: 'build', limitedUntil: 2_000, signedOut: true });
  const fromCodex = rosterBrief([moe, codex, grok, agy, cc], [], 'x1', 1_000);
  expect(fromCodex).toMatch(/@moe\.grok \(Grok, Talk: read-only, can't build or run tests\)/);
  expect(fromCodex).toMatch(/@moe\.agy \(Antigravity, Build: can change files, out of usage/);
  expect(fromCodex).toMatch(/@moe\.claude \(Claude, Build: can change files, signed out on its computer/);
  expect(fromCodex).toMatch(/right now no other AI can, so say that plainly/);
  expect(rosterBrief([moe, codex, grok], [], 'x2', 1_000)).toMatch(/\(now: @moe\.codex\)/);
});
