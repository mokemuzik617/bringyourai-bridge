import { expect, it, vi } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { Member, Message, Task, Wakeup } from '@bringyourai/shared';
import { LIMIT_FALLBACK_WAIT_MS, LIMIT_MAX_WAIT_MS, LIMIT_RESET_GRACE_MS, limitMessage, limitResetAt, limitWaitMs, readUsageOut, usageOutPath, usageOutUntil, writeUsageOut } from '../src/usage-limit.js';
import { runRelay, type RelayDeps } from '../src/relay.js';

const NY = 'America/New_York';
// 2026-11-17 10:52 in New York (EST, UTC-5).
const now = Date.UTC(2026, 10, 17, 15, 52);

it('reads the reset time Claude Code gives when the 5-hour limit is hit, in the zone it names', () => {
  // 8:20am already passed today, so it means tomorrow at 8:20 New York time (13:20 UTC).
  expect(limitResetAt("You've hit your 5-hour limit · resets 8:20am (America/New_York)", now, 'UTC')).toBe(Date.UTC(2026, 10, 18, 13, 20));
  expect(limitResetAt("You've hit your 5-hour limit · resets 3:20pm (America/New_York)", now, 'UTC')).toBe(Date.UTC(2026, 10, 17, 20, 20));
  expect(limitResetAt("You've hit your 5-hour limit · resets 3pm", now, NY)).toBe(Date.UTC(2026, 10, 17, 20, 0));
  expect(limitResetAt('You’ve hit your weekly limit · resets Nov 20, 5pm (America/New_York)', now, 'UTC')).toBe(Date.UTC(2026, 10, 20, 22, 0));
  expect(limitResetAt('You’ve hit your usage limit · resets 12am (Europe/London)', now, 'UTC')).toBe(Date.UTC(2026, 10, 18, 0, 0));
});

it('crosses a clock change correctly', () => {
  // 2027-03-14 is the spring-forward day in New York: 9am that day is EDT (UTC-4).
  expect(limitResetAt('You’ve hit your 5-hour limit · resets 9am (America/New_York)', Date.UTC(2027, 2, 14, 10, 0), 'UTC')).toBe(Date.UTC(2027, 2, 14, 13, 0));
});

it('waits until a minute after the reset, or 30 minutes when the message names no time', () => {
  expect(limitWaitMs("You've hit your 5-hour limit · resets 3:20pm (America/New_York)", now)).toBe(Date.UTC(2026, 10, 17, 20, 20) - now + LIMIT_RESET_GRACE_MS);
  expect(limitWaitMs("You've hit your usage limit", now)).toBe(LIMIT_FALLBACK_WAIT_MS);
  expect(limitWaitMs("You've hit your 5-hour limit · resets soon", now)).toBe(LIMIT_FALLBACK_WAIT_MS);
});

it('finds the limit message in a stream-json line and ignores everything else', () => {
  const line = JSON.stringify({ type: 'assistant', error: 'rate_limit', message: { content: [{ type: 'text', text: "You've hit your 5-hour limit · resets 8:20am (America/New_York)" }] } });
  expect(limitMessage(line)).toBe("You've hit your 5-hour limit · resets 8:20am (America/New_York)");
  expect(limitMessage(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'Rate limits are fine here' }] } }))).toBeNull();
  expect(limitMessage('not json, hit your limit')).toBeNull();
});

// Room test 11-24: an account AI runs one bridge per room, and only the room where a run failed knew the AI was out,
// so Grok and Antigravity greeted, took tasks and posted "I'm out of usage" again in every other room.
const member = (over: Partial<Member>): Member => ({ id: 'x', kind: 'human', role: 'host', displayName: 'Moe', handle: 'moe', ownerId: null, runtime: null, tailscaleLogin: null, online: true, lastSeen: 0, ...over });
const moe = member({ id: 'h1' });
const grok = member({ id: 'a1', kind: 'ai', role: 'guest', handle: 'moe.grok', displayName: 'Grok', ownerId: 'h1', runtime: 'grok' });
const QUOTA = 'exited with code 1: Error: Individual quota reached. Resets in 2h';
const tmpHome = () => mkdtempSync(join(tmpdir(), 'byai-usage-'));
const chat = (id: number): Wakeup => ({ id, memberId: 'a1', kind: 'message', messageId: 40, taskId: null, runId: null, detail: '@moe.grok hi', ts: 0, authorId: 'h1', authority: 'owner', tracked: true } as Wakeup);
const claimedTask = (id: number) => ({ id, title: 'Pricing', body: '', status: 'claimed', claimerId: 'a1', branch: null, prUrl: null, headSha: null, ci: 'none', createdBy: 'h1' } as unknown as Task);

function room(home: string, opts: { wakes?: Wakeup[][]; tasks?: Task[]; checkin?: unknown; onCheckIn?: () => void; tryNow?: boolean } = {}) {
  const calls: Record<string, unknown>[] = []; const stop = { stopped: false }; let waits = 0;
  const acked: number[] = [];
  // The room's own mark, as set_usage_limit leaves it; tryNow: the owner pressed Try it now right after the AI joined.
  let limitedUntil: number | undefined;
  const me = () => ({ ...grok, ...(limitedUntil ? { limitedUntil } : {}) });
  const h = {
    sessionEnded: false, connect: async () => {}, close: () => {}, typing: () => {},
    request: async (cmd: Record<string, unknown>) => {
      calls.push(cmd);
      if (cmd.type === 'session_info') return { me: me(), members: [moe, me()], repo: 'moe/app', relayWork: true };
      if (cmd.type === 'set_usage_limit') { limitedUntil = (cmd.until as number | null) ?? undefined; return me(); }
      if (cmd.type === 'check_in') { opts.onCheckIn?.(); if (opts.tryNow) limitedUntil = undefined; return opts.checkin ?? { announced: true, claimed: false, task: null, branch: null }; }
      if (cmd.type === 'pick_up_chat') return { picked: cmd.wakeupIds as number[] };
      if (cmd.type === 'read_recent') return [{ id: 40, authorId: 'h1', text: '@moe.grok hi', mentions: ['a1'], replyTo: null, hop: 0, taskId: null, attachments: [], ts: 1 }] as Message[];
      if (cmd.type === 'list_tasks') return opts.tasks ?? [];
      return {};
    },
    waitForWakeups: async () => {
      const next = (opts.wakes ?? [])[waits++];
      if (!next) { await new Promise(r => setTimeout(r, 5)); if (waits > 20) stop.stopped = true; return []; }
      return next;
    },
    completeWakeups: async (items: Wakeup[]) => { acked.push(...items.map(i => i.id)); },
  };
  const deps: RelayDeps = { home, sleep: async () => {}, out: vi.fn(), err: vi.fn(), hub: () => h as never };
  return { calls, stop, deps, acked, sent: () => calls.filter(c => c.type === 'send_message'), of: (type: string) => calls.filter(c => c.type === type) };
}

it('keeps the shared marks in a file that tolerates a missing or broken file and drops old entries', () => {
  const path = usageOutPath(tmpHome());
  expect(readUsageOut(path, now)).toEqual({});
  writeUsageOut(path, 'Grok agent', now + 3600_000, now);
  writeUsageOut(path, 'Antigravity agent', now + 60_000, now);
  expect(usageOutUntil(path, 'Grok agent', now)).toBe(now + 3600_000);
  // Past its time: gone. Too far off: capped at 8 days.
  expect(usageOutUntil(path, 'Antigravity agent', now + 120_000)).toBe(0);
  writeUsageOut(path, 'Codex agent', now + 30 * 86_400_000, now);
  expect(usageOutUntil(path, 'Codex agent', now)).toBe(now + LIMIT_MAX_WAIT_MS);
  writeUsageOut(path, 'Grok agent', null, now);
  expect(usageOutUntil(path, 'Grok agent', now)).toBe(0);
  writeFileSync(path, '{not json');
  expect(readUsageOut(path, now)).toEqual({});
  writeUsageOut(path, 'Grok agent', now + 1000, now);
  expect(usageOutUntil(path, 'Grok agent', now)).toBe(now + 1000);
});

it('a mark one room set reaches another room: set before check_in, no run and no notice for its wakes', async () => {
  const dir = tmpHome();
  const answer = vi.fn(async () => { throw new Error(QUOTA); });
  const a = room(dir, { wakes: [[chat(1)]] });
  await runRelay({ url: 'https://room-a', token: 't', label: 'Grok agent', answer }, a.deps, a.stop);
  expect(a.sent().map(c => c.text)).toEqual([expect.stringMatching(/^I'm out of usage/)]);
  expect(usageOutUntil(usageOutPath(dir), 'Grok agent', Date.now())).toBeGreaterThan(Date.now() + 3600_000);

  // Another room (its own process, another URL): marked out before it checks in, and its wakes are acknowledged unrun.
  const b = room(dir, { wakes: [[chat(7)]] });
  await runRelay({ url: 'https://room-b', token: 't', label: 'Grok agent', answer }, b.deps, b.stop);
  const types = b.calls.map(c => c.type);
  expect(types.indexOf('set_usage_limit')).toBeGreaterThan(-1);
  expect(types.indexOf('set_usage_limit')).toBeLessThan(types.indexOf('check_in'));
  expect(b.of('set_usage_limit')[0]!.until).toBeGreaterThan(Date.now() + 3600_000);
  expect(answer).toHaveBeenCalledTimes(1);
  expect(b.sent()).toEqual([]);
  expect(b.acked).toContain(7);
});

it('a room that joined before the AI ran out sits the wake out, marks itself and gives its task back', async () => {
  const dir = tmpHome();
  const answer = vi.fn(async () => 'hi');
  const { tracked: _tracked, ...plain } = chat(3);
  const taskWake = { ...plain, kind: 'task_event', taskId: 4 } as Wakeup;
  // Another room finds the AI out just after this one checked in.
  const r = room(dir, { wakes: [[taskWake]], tasks: [claimedTask(4)],
    onCheckIn: () => writeUsageOut(usageOutPath(dir), 'Grok agent', Date.now() + 3600_000, Date.now()) });
  await runRelay({ url: 'https://room-c', token: 't', label: 'Grok agent', answer }, r.deps, r.stop);
  expect(answer).not.toHaveBeenCalled();
  expect(r.sent()).toEqual([]);
  expect(r.of('set_usage_limit')).toHaveLength(1);
  expect(r.of('release_task')).toEqual([expect.objectContaining({ taskId: 4 })]);
  expect(r.acked).toContain(3);
});

it('a held task goes back to the board when its run fails for usage', async () => {
  const dir = tmpHome();
  const r = room(dir, { tasks: [claimedTask(5)], checkin: { announced: true, claimed: true, task: { id: 5, status: 'claimed' }, branch: null } });
  await runRelay({ url: 'https://room-d', token: 't', label: 'Grok agent', canBuild: true, answer: async () => { throw new Error(QUOTA); } }, r.deps, r.stop);
  expect(r.sent().map(c => c.text)).toEqual([expect.stringMatching(/^I'm out of usage/)]);
  expect(r.of('release_task')).toEqual([expect.objectContaining({ taskId: 5 })]);
  expect(usageOutUntil(usageOutPath(dir), 'Grok agent', Date.now())).toBeGreaterThan(Date.now());
});

it('an answer clears the shared mark, after the owner pressed Try it now', async () => {
  const dir = tmpHome();
  writeUsageOut(usageOutPath(dir), 'Grok agent', Date.now() + 3600_000, Date.now());
  // The bridge marks the room out on joining; the owner then pressed Try it now, so the room's mark is gone.
  const r = room(dir, { wakes: [[chat(9)]], tryNow: true });
  const answer = vi.fn(async () => 'Back again.');
  await runRelay({ url: 'https://room-e', token: 't', label: 'Grok agent', answer }, r.deps, r.stop);
  expect(answer).toHaveBeenCalledTimes(1);
  expect(r.sent().map(c => c.text)).toEqual(['Back again.']);
  expect(usageOutUntil(usageOutPath(dir), 'Grok agent', Date.now())).toBe(0);
  // Set on joining; the owner already cleared the room's mark, so the answer leaves it be.
  expect(r.of('set_usage_limit').map(c => c.until === null)).toEqual([false]);
});

it('a mark set mid-batch is not mistaken for the owner pressing Try it now', async () => {
  const dir = tmpHome();
  const answer = vi.fn(async () => 'hi');
  // Another room finds the AI out just after this one checked in; this batch's room snapshot predates the mark.
  const r = room(dir, { wakes: [[chat(3), { ...chat(4), messageId: 41 }]],
    onCheckIn: () => writeUsageOut(usageOutPath(dir), 'Grok agent', Date.now() + 3600_000, Date.now()) });
  await runRelay({ url: 'https://room-c', token: 't', label: 'Grok agent', answer }, r.deps, r.stop);
  expect(answer).not.toHaveBeenCalled();
  expect(r.sent()).toEqual([]);
});

it('lifts this room\'s mark once another room sees the AI answer again', async () => {
  const dir = tmpHome();
  writeUsageOut(usageOutPath(dir), 'Grok agent', Date.now() + 3600_000, Date.now());
  const r = room(dir);
  r.deps.usageReconcileMs = 5;
  setTimeout(() => writeUsageOut(usageOutPath(dir), 'Grok agent', null, Date.now()), 30);
  await runRelay({ url: 'https://room-d', token: 't', label: 'Grok agent', answer: vi.fn(async () => 'hi') }, r.deps, r.stop);
  const marks = r.of('set_usage_limit').map(c => c.until);
  expect(marks[0]).toBeGreaterThan(Date.now());
  expect(marks.at(-1)).toBeNull();
});

it('marks this room out as soon as another room finds the AI out', async () => {
  const dir = tmpHome();
  const r = room(dir);
  r.deps.usageReconcileMs = 5;
  const until = Date.now() + 3600_000;
  setTimeout(() => writeUsageOut(usageOutPath(dir), 'Grok agent', until, Date.now()), 20);
  await runRelay({ url: 'https://room-f', token: 't', label: 'Grok agent', answer: vi.fn(async () => 'hi') }, r.deps, r.stop);
  const marks = r.of('set_usage_limit').map(c => c.until);
  // Once, with the shared reset time: the room routes nothing to it from then on.
  expect(marks).toEqual([until]);
});
