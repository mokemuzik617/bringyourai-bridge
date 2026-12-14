import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { Member, Message, Wakeup } from '@bringyourai/shared';
import { AnswerStopped, AnswerTimeout, askHttp, codexAnswer, commandAnswer, geminiAnswer, grokAnswer, httpAbort, type CommandDeps } from '../src/agents.js';
import { askHermes } from '../src/hermes.js';
import { RELAY_MAX_PARALLEL, asksToUndo, runRelay, type Answer } from '../src/relay.js';
import { STOP_CONTEXT, clearSteer, markSteerStop, prepareSteerHook, readSteer } from '../src/steer.js';

/**
 * Every way the bridge runs an AI ends a reply on Stop and on its time limit, along with everything the AI started.
 * The relay enforces both itself, so an AI added later that ignores the signal still cannot hold its seat.
 */
const temp = () => mkdtempSync(join(tmpdir(), 'byai-run-'));
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const gone = async (pid: number) => { for (let i = 0; i < 60 && alive(pid); i++) await new Promise(r => setTimeout(r, 50)); return !alive(pid); };

/** A stand-in agent program that starts a grandchild (like cmd > codex.js > codex.exe) and never answers. */
function hangingAgent() {
  const dir = temp(); const pidFile = join(dir, 'grandchild.pid'); const script = join(dir, 'agent.mjs');
  writeFileSync(script, `import { spawn } from 'node:child_process'; import { writeFileSync } from 'node:fs';
const g = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
writeFileSync(${JSON.stringify(pidFile)}, String(g.pid)); process.stdin?.resume?.(); setInterval(() => {}, 1000);`);
  // Whatever command line the adapter builds, run the stand-in with the same options (detached, shell, cwd...).
  const spawnFake = vi.fn((_cmd: string, _args: string[], opts: Parameters<typeof spawn>[2]) => spawn(process.execPath, [script], { ...opts, shell: false }));
  const deps: CommandDeps = { platform: process.platform, env: process.env, spawn: spawnFake as never, spawnSync, tmpdir: () => dir };
  const grandchild = async () => { for (let i = 0; i < 60 && !existsSync(pidFile); i++) await new Promise(r => setTimeout(r, 50)); return Number(readFileSync(pidFile, 'utf8')); };
  return { deps, dir, grandchild };
}

const me = { id: 'b', handle: 'moe.agent' } as Member;
const ctx = (signal: AbortSignal) => ({ sessionKey: 'k', wake: {} as Wakeup, info: { me }, signal });
const messages = [{ role: 'system' as const, content: 'sys' }, { role: 'user' as const, content: 'go' }];

describe.skipIf(process.platform === 'win32')('Stop ends the whole run for every program-based AI', () => {
  const adapters: Array<[string, (deps: CommandDeps, dir: string) => Answer]> = [
    ['Codex', (deps, dir) => codexAnswer({ workdir: dir, sandbox: 'workspace-write' }, deps)],
    ['Gemini', (deps, dir) => geminiAnswer({ workdir: dir }, deps)],
    ['Grok', (deps, dir) => grokAnswer({ workdir: dir }, deps) as Answer],
    ['a custom command', (deps, dir) => commandAnswer('my-agent', { workdir: dir }, deps) as Answer],
  ];
  for (const [name, make] of adapters) it(name, async () => {
    const { deps, dir, grandchild } = hangingAgent();
    const controller = new AbortController();
    const run = make(deps, dir)(messages, ctx(controller.signal));
    const pid = await grandchild();
    expect(alive(pid)).toBe(true);
    controller.abort(new AnswerStopped());
    await expect(run).rejects.toBeInstanceOf(AnswerStopped);
    expect(await gone(pid)).toBe(true);
  });

  it('the time limit ends it the same way, with AnswerTimeout', async () => {
    const { deps, dir, grandchild } = hangingAgent();
    const controller = new AbortController();
    const run = codexAnswer({ workdir: dir }, deps)(messages, ctx(controller.signal));
    const pid = await grandchild();
    controller.abort(new AnswerTimeout(600_000));
    await expect(run).rejects.toThrow('no answer after 10 min, so it was stopped');
    expect(await gone(pid)).toBe(true);
  });
});

describe('Stop ends the request for every API-based AI', () => {
  /** A fetch that never answers until its signal aborts, like a model still thinking. */
  const hangingFetch = vi.fn((_url: string, init: RequestInit) => new Promise<Response>((_, reject) => {
    init.signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true });
  }));
  it('OpenAI-compatible APIs (Ollama, LM Studio, OpenRouter...)', async () => {
    const controller = new AbortController();
    const run = askHttp(hangingFetch as never, { base: 'http://127.0.0.1:11434/v1', model: 'm' }, messages, controller.signal);
    controller.abort(new AnswerStopped());
    await expect(run).rejects.toBeInstanceOf(AnswerStopped);
  });
  it('Hermes', async () => {
    const controller = new AbortController();
    const run = askHermes({ fetch: hangingFetch as never }, { base: 'http://127.0.0.1:8642', key: 'k' } as never, messages, 's', controller.signal);
    controller.abort(new AnswerStopped());
    await expect(run).rejects.toBeInstanceOf(AnswerStopped);
  });
  it('a request that hits its own limit says so', () => {
    expect(httpAbort(new DOMException('t', 'TimeoutError'))).toBeInstanceOf(AnswerTimeout);
    const other = new Error('ECONNREFUSED');
    expect(httpAbort(other)).toBe(other);
  });
});

/** A room for the relay: `queue` holds the batches each wait hands over; `stop()` presses Stop in the room. */
function room(batches: Wakeup[][]) {
  const sent: Array<{ text: string; replyTo: number }> = [];
  const stop = { stopped: false };
  let onStopped: (() => void) | undefined;
  let onAskStopped: ((ids: number[]) => void) | undefined;
  const hub = {
    onAskStopped: (fn: (ids: number[]) => void) => { onAskStopped = fn; },
    sessionEnded: false, connect: async () => {}, close: () => {}, typing: vi.fn(),
    completeWakeups: vi.fn(async () => {}),
    onStopped: (fn: () => void) => { onStopped = fn; },
    waitForWakeups: async () => { const next = batches.shift(); if (next) return next; await new Promise(r => setTimeout(r, 10)); return []; },
    request: async (cmd: Record<string, unknown>) => {
      if (cmd.type === 'session_info') return { me, members: [] };
      if (cmd.type === 'read_recent') return [] as Message[];
      if (cmd.type === 'send_message') sent.push(cmd as never);
      return null;
    },
  };
  return { hub, sent, stop, pressStop: () => onStopped?.(), stopAsk: (ids: number[]) => onAskStopped?.(ids) };
}
const wake = (id: number, messageId: number): Wakeup => ({ id, memberId: 'b', kind: 'message', messageId, taskId: null, runId: null, detail: `m${messageId}`, ts: 0 });
const relayDeps = (hub: unknown, extra: Record<string, unknown> = {}) => ({ sleep: async () => {}, out: () => {}, err: vi.fn(), hub: () => hub as never, ...extra });
const until = async (check: () => boolean) => { for (let i = 0; i < 200 && !check(); i++) await new Promise(r => setTimeout(r, 10)); };

describe('the relay itself, for any AI (including ones added later)', () => {
  it('Stop frees the seat even when the AI ignores the signal, and posts nothing', async () => {
    const r = room([[wake(1, 10)]]);
    const deps = relayDeps(r.hub);
    let started = false;
    const deaf: Answer = () => { started = true; return new Promise(() => {}); }; // never answers, never listens
    const done = runRelay({ url: 'u', token: 't', label: 'AI agent', answer: deaf }, deps, r.stop);
    await until(() => started);
    r.pressStop();
    await until(() => (deps.err as ReturnType<typeof vi.fn>).mock.calls.length > 0);
    expect(deps.err).toHaveBeenCalledWith(expect.stringContaining('could not answer message #10 (stopped from the project)'));
    r.stop.stopped = true;
    await done;
    expect(r.sent).toEqual([]);
  });

  it('the time limit frees the seat for an AI that ignores the signal, and tells the room', async () => {
    const r = room([[wake(1, 11)]]);
    const done = runRelay({ url: 'u', token: 't', label: 'AI agent', answer: () => new Promise(() => {}) }, relayDeps(r.hub, { answerTimeoutMs: 30 }), r.stop);
    await until(() => r.sent.length > 0);
    r.stop.stopped = true;
    await done;
    expect(r.sent).toEqual([expect.objectContaining({ replyTo: 11, text: expect.stringContaining('took longer than 1 minute, so I stopped it') })]);
  });

  it('a new message is answered while a long one is still running, and the AI is told about the other run', async () => {
    const r = room([[wake(1, 20)], [wake(2, 21)]]);
    const prompts: string[] = [];
    let finishFirst: (v: string) => void = () => {};
    const answer: Answer = (m) => {
      prompts.push(m.at(-1)!.content);
      return prompts.length === 1 ? new Promise<string>(res => { finishFirst = res; }) : Promise.resolve('quick one');
    };
    const done = runRelay({ url: 'u', token: 't', label: 'AI agent', answer }, relayDeps(r.hub), r.stop);
    await until(() => r.sent.length === 1);
    expect(r.sent[0]).toMatchObject({ replyTo: 21, text: 'quick one' });
    expect(prompts[1]).toContain('You are also still working on message #20 in another run');
    // R21 room test: "where is it?" was answered as if the site were already attached.
    expect(prompts[1]).toContain('If this message asks about that work, say it is still in progress and will be posted when ready, not that it is attached or done.');
    finishFirst('long one');
    await until(() => r.sent.length === 2);
    expect(r.sent[1]).toMatchObject({ replyTo: 20, text: 'long one' });
    r.stop.stopped = true;
    await done;
  });

  // Room test FR5 A: "Undo it" sent while the change was still running got "I left the site alone", and nothing was undone.
  it('an undo sent while its change is still running waits for that run, then is told to revert it', async () => {
    const undo = { ...wake(2, 41), detail: "Hmm I don't like that. Undo it, put it back how it was before." };
    const r = room([[wake(1, 40)], [undo]]);
    const prompts: string[] = [];
    let finishFirst: (v: string) => void = () => {};
    const answer: Answer = (m) => {
      prompts.push(m.at(-1)!.content);
      return prompts.length === 1 ? new Promise<string>(res => { finishFirst = res; }) : Promise.resolve('Saturday hours are back to 9 to 5.');
    };
    const done = runRelay({ url: 'u', token: 't', label: 'AI agent', answer }, relayDeps(r.hub), r.stop);
    await until(() => prompts.length === 1);
    await new Promise(res => setTimeout(res, 60));
    expect(prompts).toHaveLength(1); // queued, not run beside the change it undoes
    finishFirst('Saturday hours added.');
    await until(() => r.sent.length === 2);
    expect(r.sent.map(m => m.replyTo)).toEqual([40, 41]);
    expect(prompts[1]).not.toContain('in another run');
    expect(prompts[1]).toContain('Your run on message #40 has finished, so its change is in now. This message asks to undo it');
    expect(asksToUndo('Add a back button')).toBe(false);
    r.stop.stopped = true;
    await done;
  });

  it(`works on at most ${RELAY_MAX_PARALLEL} at once, and never answers the same wakeup twice`, async () => {
    const r = room([[wake(1, 30), wake(2, 31), wake(3, 32), wake(4, 33)], [wake(1, 30)]]);
    const calls: string[] = []; const release: Array<() => void> = [];
    const answer: Answer = (m) => { calls.push(m.at(-1)!.content); return new Promise<string>(res => release.push(() => res('ok'))); };
    const done = runRelay({ url: 'u', token: 't', label: 'AI agent', answer }, relayDeps(r.hub), r.stop);
    await until(() => calls.length === RELAY_MAX_PARALLEL);
    await new Promise(res => setTimeout(res, 50));
    expect(calls).toHaveLength(RELAY_MAX_PARALLEL);
    release.shift()!();
    await until(() => calls.length === 4);
    for (const go of release.splice(0)) go();
    await until(() => r.sent.length === 4);
    await new Promise(res => setTimeout(res, 50));
    expect(r.sent.map(s => s.replyTo).sort()).toEqual([30, 31, 32, 33]);
    r.stop.stopped = true;
    for (const go of release.splice(0)) go();
    await done;
  });

  it('a person\'s "stop" to one ask ends only the run working on it', async () => {
    const r = room([[wake(1, 50), wake(2, 51)]]);
    const signals = new Map<string, AbortSignal>();
    const release: Array<() => void> = [];
    const answer: Answer = (m, c) => { signals.set(m.at(-1)!.content, c.signal!); return new Promise<string>(res => release.push(() => res('ok'))); };
    const done = runRelay({ url: 'u', token: 't', label: 'AI agent', answer }, relayDeps(r.hub), r.stop);
    await until(() => signals.size === 2);
    const [first, second] = [...signals.values()];
    r.stopAsk([1]);
    expect(first!.aborted).toBe(true);
    expect(first!.reason).toBeInstanceOf(AnswerStopped);
    expect(second!.aborted).toBe(false);
    for (const go of release.splice(0)) go();
    await until(() => r.sent.length === 1);
    expect(r.sent.map(s => s.replyTo)).toEqual([51]);
    r.stop.stopped = true;
    await done;
  });

  it('leaving the room ends replies still running instead of leaving them working unseen', async () => {
    const r = room([[wake(1, 40)]]);
    let signal: AbortSignal | undefined;
    const answer: Answer = (_m, c) => { signal = c.signal; return new Promise(() => {}); };
    const done = runRelay({ url: 'u', token: 't', label: 'AI agent', answer }, relayDeps(r.hub), r.stop);
    await until(() => signal !== undefined);
    r.stop.stopped = true;
    await done;
    expect(signal!.aborted).toBe(true);
    expect(signal!.reason).toBeInstanceOf(AnswerStopped);
  });
});

describe('Claude Code (MCP) AIs', () => {
  it('Stop reaches Claude at its next tool call, once, and clears when it waits again', () => {
    const dir = temp(); const file = join(dir, 'steer', 'x.json');
    prepareSteerHook(dir, 'byai-x', process.execPath, file);
    const run = () => spawnSync(process.execPath, [join(dir, 'steer-hook.mjs'), file], { input: '{}', encoding: 'utf8' });
    markSteerStop(file);
    expect(JSON.parse(run().stdout)).toEqual({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: STOP_CONTEXT } });
    expect(run().stdout).toBe('');
    markSteerStop(file);
    clearSteer(file);
    expect(readSteer(file).stop).toBeUndefined();
    expect(run().stdout).toBe('');
  });
});
