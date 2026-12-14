import { expect, it } from 'vitest';
import type { Wakeup } from '@bringyourai/shared';
import { runRelay } from '../src/relay.js';

/**
 * At-least-once delivery (Accord section 7): a message is acknowledged to the room only once its answer is done, so a
 * bridge that crashes or is restarted mid-answer gets it again on resume. This held for tracked turns; it must hold for
 * every message wakeup, including untracked ones (an @mention from an older client, Slack or Discord).
 */
it('does not acknowledge an untracked message wakeup while its answer is still running', async () => {
  const wake: Wakeup = { id: 7, memberId: 'b', kind: 'message', messageId: 32, taskId: null, runId: null, detail: '@moe.codex check the build', ts: 0 };
  const stop = { stopped: false };
  const acked: number[][] = [];
  let ackedWhileRunning: number[] | null = null;
  let finish!: (text: string) => void;
  const answered = new Promise<string>(resolve => { finish = resolve; });
  let waits = 0;
  const hub = {
    sessionEnded: false, connect: async () => {}, close: () => {}, typing: () => {},
    completeWakeups: async (items: Wakeup[]) => { acked.push(items.map(item => item.id)); },
    waitForWakeups: async () => {
      waits++;
      if (waits === 1) return [wake];
      if (waits === 2) {
        // The answer is still running: the bridge could crash here.
        ackedWhileRunning = acked.flat();
        finish('The build is green.');
        await new Promise(resolve => setTimeout(resolve, 10));
        return [];
      }
      stop.stopped = true;
      return [];
    },
    request: async (cmd: Record<string, unknown>) => {
      if (cmd.type === 'session_info') return { me: { id: 'b', handle: 'moe.codex' }, members: [] };
      if (cmd.type === 'read_recent') return [];
      return {};
    },
  };
  await runRelay({ url: 'https://r', token: 't', label: 'Codex agent', answer: () => answered },
    { sleep: async () => {}, out: () => {}, err: () => {}, hub: () => hub as never }, stop);
  expect(ackedWhileRunning).toEqual([]);
  // Once answered, it is acknowledged.
  expect(acked.flat()).toContain(7);
});

it('on a shutdown signal ends the wait at once and acknowledges what was answered', async () => {
  const { stopOnSignals } = await import('../src/relay.js');
  const handlers = new Map<string, () => void>();
  const stop = stopOnSignals({ once: (signal, fn) => { handlers.set(signal, fn); }, off: () => {} }, () => {});
  const done: Wakeup = { id: 3, memberId: 'b', kind: 'message', messageId: 30, taskId: null, runId: null, detail: 'first', ts: 0 };
  const acked: number[] = [];
  let waits = 0;
  const hub = {
    sessionEnded: false, connect: async () => {}, close: () => {}, typing: () => {},
    completeWakeups: async (items: Wakeup[]) => { acked.push(...items.map(item => item.id)); },
    waitForWakeups: (_ms: number, signal?: AbortSignal) => {
      if (++waits === 1) return Promise.resolve([done]);
      // Nothing new: the wait would hold for 25 s. The window closes meanwhile.
      setTimeout(() => handlers.get('SIGHUP')?.(), 20);
      return new Promise<Wakeup[]>((_, reject) => signal?.addEventListener('abort', () => reject(new Error('Wait aborted')), { once: true }));
    },
    request: async (cmd: Record<string, unknown>) => cmd.type === 'session_info' ? { me: { id: 'b', handle: 'moe.codex' }, members: [] } : cmd.type === 'read_recent' ? [] : {},
  };
  const started = Date.now();
  await runRelay({ url: 'https://r', token: 't', label: 'Codex agent', answer: async () => 'Done.' },
    { sleep: async () => {}, out: () => {}, err: () => {}, hub: () => hub as never }, stop);
  expect(Date.now() - started).toBeLessThan(2000);
  expect(stop.stopped).toBe(true);
  expect(acked).toContain(3);
});

it('when a shutdown kills the agent mid-answer, posts nothing and leaves the message to be replayed', async () => {
  const { stopOnSignals } = await import('../src/relay.js');
  const handlers = new Map<string, () => void>();
  const stop = stopOnSignals({ once: (signal, fn) => { handlers.set(signal, fn); }, off: () => {} }, () => {});
  const wake: Wakeup = { id: 5, memberId: 'b', kind: 'message', messageId: 50, taskId: null, runId: null, detail: 'long job', ts: 0, tracked: true };
  const acked: number[] = []; const sent: unknown[] = [];
  let waits = 0;
  const hub = {
    sessionEnded: false, connect: async () => {}, close: () => {}, typing: () => {},
    completeWakeups: async (items: Wakeup[]) => { acked.push(...items.map(item => item.id)); },
    waitForWakeups: (_ms: number, signal?: AbortSignal) => {
      if (++waits === 1) return Promise.resolve([wake]);
      return new Promise<Wakeup[]>((_, reject) => signal?.addEventListener('abort', () => reject(new Error('Wait aborted')), { once: true }));
    },
    request: async (cmd: Record<string, unknown>) => {
      if (cmd.type === 'send_message') sent.push(cmd);
      if (cmd.type === 'pick_up_chat') return { picked: [5] };
      return cmd.type === 'session_info' ? { me: { id: 'b', handle: 'moe.codex' }, members: [] } : cmd.type === 'read_recent' ? [] : {};
    },
  };
  // The window closes: the signal reaches the agent's process group too, so it exits with an error of its own
  // (not the relay's AnswerStopped) before the relay can cut it short.
  // Here the agent's exit is seen first and the relay's own signal handler runs a moment later.
  const answer = () => new Promise<string>((_, reject) => setTimeout(() => {
    reject(new Error('exited with code 143'));
    setTimeout(() => handlers.get('SIGTERM')?.(), 20);
  }, 20));
  await runRelay({ url: 'https://r', token: 't', label: 'Codex agent', answer },
    { sleep: async () => {}, out: () => {}, err: () => {}, hub: () => hub as never }, stop);
  expect(sent).toEqual([]);
  expect(acked).not.toContain(5);
});
