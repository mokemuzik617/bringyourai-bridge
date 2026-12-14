import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import type { Wakeup } from '@bringyourai/shared';
import { AnswerTimeout, killTree, runCommand, type CommandDeps } from '../src/agents.js';
import { runRelay } from '../src/relay.js';

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

it.skipIf(process.platform === 'win32')('a timed-out agent is stopped with everything it started, not just the shell', async () => {
  // The shell starts node, which starts a grandchild (like cmd.exe > codex.js > codex.exe on Windows).
  const dir = mkdtempSync(join(tmpdir(), 'byai-timeout-'));
  const pidFile = join(dir, 'grandchild.pid');
  const script = join(dir, 'agent.mjs');
  writeFileSync(script, `import { spawn } from 'node:child_process'; import { writeFileSync } from 'node:fs';
const g = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
writeFileSync(${JSON.stringify(pidFile)}, String(g.pid)); setInterval(() => {}, 1000);`);
  const deps: CommandDeps = { platform: process.platform, env: process.env, spawn, spawnSync, tmpdir };
  const run = runCommand(`node ${script}`, '', { timeoutMs: 1500 }, deps);
  await expect(run).rejects.toBeInstanceOf(AnswerTimeout);
  await expect(run).rejects.toThrow('no answer after 2s, so it was stopped');
  expect(existsSync(pidFile)).toBe(true);
  const grandchild = Number(readFileSync(pidFile, 'utf8'));
  for (let i = 0; i < 40 && alive(grandchild); i++) await new Promise(r => setTimeout(r, 50));
  expect(alive(grandchild)).toBe(false);
});

it('on Windows ends the whole process tree with taskkill, and falls back to the child alone', () => {
  const child = { pid: 4242, kill: vi.fn(() => true) };
  const ok = vi.fn(() => ({ status: 0 }));
  killTree(child, { platform: 'win32', spawnSync: ok as never });
  expect(ok).toHaveBeenCalledWith('taskkill', ['/pid', '4242', '/T', '/F'], expect.objectContaining({ windowsHide: true }));
  expect(child.kill).not.toHaveBeenCalled();
  killTree(child, { platform: 'win32', spawnSync: vi.fn(() => ({ status: 128 })) as never });
  expect(child.kill).toHaveBeenCalledTimes(1);
  // Elsewhere: the child's process group.
  const kill = vi.fn();
  killTree(child, { platform: 'linux', spawnSync: ok as never }, kill);
  expect(kill).toHaveBeenCalledWith(-4242, 'SIGTERM');
});

it('tells the room when a reply ran out of time, instead of leaving it waiting', async () => {
  const wake: Wakeup = { id: 7, memberId: 'b', kind: 'message', messageId: 32, taskId: null, runId: null, detail: 'check the reactor', ts: 0 };
  const sent: Array<Record<string, unknown>> = [];
  const stop = { stopped: false };
  let waits = 0;
  const hub = {
    sessionEnded: false,
    connect: async () => {}, close: () => {}, typing: () => {},
    completeWakeups: async () => {},
    waitForWakeups: async () => { if (waits++ > 0) { stop.stopped = true; return []; } return [wake]; },
    request: async (cmd: Record<string, unknown>) => {
      if (cmd.type === 'session_info') return { me: { id: 'b', handle: 'moe.codex' }, members: [] };
      if (cmd.type === 'read_recent') return [];
      if (cmd.type === 'send_message') sent.push(cmd);
      return null;
    },
  };
  const err = vi.fn();
  const code = await runRelay({ url: 'https://r', token: 't', label: 'Codex agent', answer: async () => { throw new AnswerTimeout(600_000); } },
    { sleep: async () => {}, out: () => {}, err, hub: () => hub as never }, stop);
  expect(code).toBe(0);
  expect(err).toHaveBeenCalledWith(expect.stringContaining('could not answer message #32 (no answer after 10 min, so it was stopped)'));
  expect(sent).toEqual([expect.objectContaining({ replyTo: 32, wakeupId: 7, text: expect.stringContaining('longer than 10 minutes, so I stopped it') })]);
});

it('says nothing in the room for other failures', async () => {
  const wake: Wakeup = { id: 8, memberId: 'b', kind: 'message', messageId: 33, taskId: null, runId: null, detail: 'hi', ts: 0 };
  const sent: unknown[] = []; const stop = { stopped: false }; let waits = 0;
  const hub = {
    sessionEnded: false, connect: async () => {}, close: () => {}, completeWakeups: async () => {},
    waitForWakeups: async () => { if (waits++ > 0) { stop.stopped = true; return []; } return [wake]; },
    request: async (cmd: Record<string, unknown>) => { if (cmd.type === 'send_message') sent.push(cmd); return cmd.type === 'read_recent' ? [] : {}; },
  };
  await runRelay({ url: 'https://r', token: 't', label: 'Codex agent', answer: async () => { throw new Error('exited with code 1'); } },
    { sleep: async () => {}, out: () => {}, err: () => {}, hub: () => hub as never }, stop);
  expect(sent).toEqual([]);
});
