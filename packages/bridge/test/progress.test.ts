import { expect, it } from 'vitest';
import { LiveSteps, lineReader, plainCommand } from '../src/progress.js';

it('shows a command the way a person would type it: no shell wrapper, file names instead of long paths', () => {
  expect(plainCommand(`"C:\\\\Windows\\\\System32\\\\WindowsPowerShell\\\\v1.0\\\\powershell.exe" -Command "Get-Content -Raw -LiteralPath 'C:/Users/me/.codex/plugins/cache/x/SKILL.md'"`)).toBe("Get-Content -Raw -LiteralPath 'SKILL.md'");
  expect(plainCommand("bash -lc 'cat src/app.ts'")).toBe('cat src/app.ts');
  expect(plainCommand('cat /home/u/project/src/a.ts')).toBe('cat a.ts');
  expect(plainCommand('curl -H "Authorization: Bearer abc123" x')).not.toContain('abc123');
});

it('splits a stream into lines, including a last line with no newline', () => {
  const lines: string[] = [];
  const r = lineReader(l => lines.push(l));
  r.push('a\nb'); r.push('c\n\nd'); r.end();
  expect(lines).toEqual(['a', 'bc', 'd']);
});

it('keeps the reply itself out of the fold under it', () => {
  const s = new LiveSteps();
  s.thought('Plan'); s.step('Running ls', 'Ran ls'); s.note('Done.');
  expect(s.fold('Done.')).toBe('Plan\n\n› Ran ls');
  expect(new LiveSteps().fold('x')).toBeUndefined();
});

it('every relayed AI shows the live card: the bridge\'s own first steps, then whatever the agent streams', async () => {
  const { runRelay } = await import('../src/relay.js');
  const wake = { id: 9, memberId: 'b', kind: 'message' as const, messageId: 40, taskId: null, runId: null, detail: 'hi', ts: 0 };
  const shown: [string | null, string[]][] = []; const stop = { stopped: false }; let waits = 0;
  const hub = {
    sessionEnded: false, connect: async () => {}, close: () => {}, completeWakeups: async () => {}, typing: () => {},
    activity: (live: string | null, feed: string[] = []) => { shown.push([live, feed]); },
    waitForWakeups: async () => { if (waits++ > 0) { stop.stopped = true; return []; } return [wake]; },
    request: async (cmd: { type: string }) => cmd.type === 'session_info' ? { me: { id: 'b', handle: 'moe.grok' }, members: [] }
      : cmd.type === 'read_recent' ? [{ id: 40, authorId: 'h', text: 'hi', ts: 0, replyTo: null }] : null,
  };
  // An agent that streams nothing (a future one, or Grok today) still shows the bridge's steps.
  await runRelay({ url: 'https://r', token: 't', label: 'Grok agent', kind: 'Grok agent', answer: async (_m, ctx) => { ctx.progress?.('Reading a.ts', ['› Read a.ts']); return 'ok'; } },
    { sleep: async () => {}, out: () => {}, err: () => {}, hub: () => hub as never }, stop);
  expect(shown[0]![1]).toEqual(['› Caught up on the project (1 message)']);
  expect(shown[1]).toEqual(['Working on it', ['› Caught up on the project (1 message)', '› Handed the message to the Grok agent']]);
  expect(shown.at(-1)).toEqual(['Reading a.ts', ['› Caught up on the project (1 message)', '› Handed the message to the Grok agent', '› Read a.ts']]);
});

it('never shows a credential in the live card or the fold, even mid-stream', () => {
  const key = 'sk-proj-' + 'A1b2C3d4E5f6G7h8J9k0L1m2N3';
  const shown: string[][] = [];
  const s = new LiveSteps((_l, feed) => shown.push(feed));
  s.thought(`Using OPENAI_API_KEY=${key} to call the API`);
  s.note(`curl -H "Authorization: Bearer ${key}" https://api.example.test/v1?token=${key}`);
  for (const piece of ['The key is ', key.slice(0, 6), key.slice(6), ' done']) s.stream(piece);
  for (const feed of shown) for (const item of feed) { expect(item).not.toContain(key); expect(item).not.toContain(key.slice(0, 12)); }
  expect(s.fold()).not.toContain(key);
});

it('shows the live card only for a message the whole room can see', async () => {
  const { runRelay } = await import('../src/relay.js');
  const run = async (message: Record<string, unknown>, wakeExtra: Record<string, unknown> = {}) => {
    const wake = { id: 9, memberId: 'b', kind: 'message' as const, messageId: 40, taskId: null, runId: null, detail: 'hi', ts: 0, ...wakeExtra };
    const shown: string[][] = []; const sent: Record<string, unknown>[] = []; const stop = { stopped: false }; let waits = 0;
    const hub = {
      sessionEnded: false, connect: async () => {}, close: () => {}, completeWakeups: async () => {}, typing: () => {},
      activity: (_live: string | null, feed: string[] = []) => { shown.push(feed); },
      waitForWakeups: async () => { if (waits++ > 0) { stop.stopped = true; return []; } return [wake]; },
      request: async (cmd: { type: string }) => { if (cmd.type === 'send_message') sent.push(cmd as never);
        return cmd.type === 'session_info' ? { me: { id: 'b', handle: 'moe.codex' }, members: [] }
          : cmd.type === 'read_recent' ? [{ id: 40, authorId: 'h', text: 'hi', ts: 0, replyTo: null, ...message }] : null; },
    };
    await runRelay({ url: 'https://r', token: 't', label: 'Codex agent', kind: 'Codex agent',
      answer: async (_m, ctx) => { ctx.progress?.('Reading secret-plan.md', ['› Read secret-plan.md', 'the private draft']); return 'ok'; } },
      { sleep: async () => {}, out: () => {}, err: () => {}, hub: () => hub as never }, stop);
    return { shown: shown.flat().join('\n'), sent };
  };
  expect((await run({})).shown).toContain('secret-plan.md');
  // A private chat: the reply still goes to it, but nothing about the work reaches the room.
  const dm = await run({ to: ['b', 'h'] });
  expect(dm.shown).toBe('');
  expect(dm.sent).toEqual([expect.objectContaining({ text: 'ok', replyTo: 40 })]);
  expect((await run({}, { taskId: 5 })).shown).toBe('');
  expect((await run({}, { messageId: 99 })).shown).toBe('');
});

it('redacts a long streamed draft before trimming it, so a cut never hides a secret in a URL', () => {
  const shown: string[][] = [];
  const s = new LiveSteps((_l, feed) => shown.push(feed));
  // Review example: a link with a short secret in its query, then enough text that the card trims the draft.
  for (const piece of ['Opening https://example.test/long/path/call', 'back?code=shortsecret&value=yes ', ...Array(126).fill('x '), 'end']) s.stream(piece);
  for (const feed of shown) for (const item of feed) { expect(item).not.toContain('shortsecret'); expect(item).not.toContain('code='); }
  // Same for a note or thought longer than the card shows.
  s.note(`See https://example.test/cb?code=shortsecret ${'y '.repeat(400)}`);
  expect(JSON.stringify(shown.at(-1))).not.toContain('shortsecret');
  expect(s.fold()).not.toContain('shortsecret');
  // A draft longer than what is kept drops whole words at its start, never half a secret.
  const t = new LiveSteps((_l, feed) => shown.push(feed));
  t.stream(`token=${'a1'.repeat(30)} ` + 'z '.repeat(2100));
  expect(JSON.stringify(shown.at(-1))).not.toMatch(/a1a1/);
});
