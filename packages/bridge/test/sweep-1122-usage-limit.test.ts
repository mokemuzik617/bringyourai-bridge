import { expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { runListen, runSetup, type ListenerDeps } from '../src/listener.js';
import { limitMessage } from '../src/usage-limit.js';

// Bug sweep 2026-11-22, finding 3: only Claude Code's own error lines count as the usage limit, never room text.
const roomText = JSON.stringify([{ id: 9, authorId: 'h1', text: "Did you hit your usage limit? You've hit your weekly limit · resets Nov 29 9am" }]);

it('room messages in tool results and the AI quoting them are not the usage limit', () => {
  expect(limitMessage(JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'x', content: [{ type: 'text', text: roomText }] }] } }))).toBeNull();
  expect(limitMessage(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'Sam asked: did you hit your usage limit?' }] } }))).toBeNull();
  expect(limitMessage(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'Told Sam I did not hit your usage limit.' }))).toBeNull();
  // Claude Code's own: the rate-limited assistant message and the error result.
  expect(limitMessage(JSON.stringify({ type: 'assistant', error: 'rate_limit', message: { content: [{ type: 'text', text: "You've hit your 5-hour limit · resets 8:20am (America/New_York)" }] } })))
    .toBe("You've hit your 5-hour limit · resets 8:20am (America/New_York)");
  expect(limitMessage(JSON.stringify({ type: 'result', subtype: 'success', is_error: true, result: "You've hit your 5-hour limit · resets 3pm" }))).toBe("You've hit your 5-hour limit · resets 3pm");
});

it('a room message quoting "hit your usage limit" does not park the listener', async () => {
  const home = mkdtempSync(join(tmpdir(), 'byai-sweep-'));
  const children = [0, 1].map(() => Object.assign(new EventEmitter(), { stdout: Object.assign(new EventEmitter(), { setEncoding: () => {} }) }));
  let n = 0; let clock = Date.UTC(2026, 10, 22, 12);
  const sleeps: number[] = [];
  const d = { platform: 'linux', home, out: vi.fn(), err: vi.fn(), now: () => clock,
    spawnSync: vi.fn(() => ({ status: 0 })), spawn: vi.fn(() => children[n++]),
    sleep: (ms: number) => { sleeps.push(ms); return new Promise<void>(() => {}); } } as unknown as ListenerDeps;
  runSetup(['--url', 'https://room.example.test', '--token', 't'.repeat(43), '--name', 'eai'], d);
  void runListen(['--name', 'eai'], d);
  children[0]!.stdout.emit('data', JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'x', content: [{ type: 'text', text: roomText }] }] } }) + '\n');
  children[0]!.stdout.emit('data', JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: `Sam quoted: ${roomText}` }] } }) + '\n');
  clock += 50 * 60_000; // listened a long while, then the turn ended normally
  children[0]!.emit('exit', 0, null);
  await vi.waitFor(() => expect(n).toBe(2));
  expect(sleeps).toEqual([]);
});
