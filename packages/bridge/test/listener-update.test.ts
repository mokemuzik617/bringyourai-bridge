import { afterEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { BRIDGE_VERSION } from '@bringyourai/shared';
import { FOREGROUND_UPDATE_IDLE_MS, FOREGROUND_UPDATE_TICK_MS, runListen, runSetup, watchRelayForUpdate, type ListenerDeps } from '../src/listener.js';

const homes: string[] = [];
afterEach(() => { for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true }); vi.unstubAllEnvs(); vi.useRealTimers(); });
const TOKEN = 't'.repeat(43);
const ORIGIN = 'https://staging.example.test';
const NAME = 'byai-m6jbjaj9-me-claude';

function claude() {
  const stdout = Object.assign(new EventEmitter(), { setEncoding: () => {} });
  return Object.assign(new EventEmitter(), { stdout, pid: undefined, kill: vi.fn(() => true) });
}
const waiting = JSON.stringify({ type: 'assistant', message: { id: 'm1', content: [{ type: 'tool_use', id: 'w1', name: `mcp__${NAME}__wait_for_messages`, input: {} }] } }) + '\n';

function setup(siteVersion: number, freshen = vi.fn(async () => 7 as number | null)) {
  const home = mkdtempSync(join(tmpdir(), 'byai-home-')); homes.push(home);
  const first = claude(), second = claude();
  const spawn = vi.fn().mockReturnValueOnce(first).mockReturnValueOnce(second);
  const fetch = vi.fn(async () => new Response(`/downloads/bringyourai-bridge.tgz?v=${siteVersion}`));
  const d = {
    platform: 'linux', home, out: vi.fn(), err: vi.fn(),
    spawnSync: vi.fn((): unknown => ({ status: 0 })), spawn,
    update: { fetch, freshen, tickMs: FOREGROUND_UPDATE_TICK_MS, checkMs: 0 },
  } as unknown as ListenerDeps & { out: ReturnType<typeof vi.fn> };
  runSetup(['--url', ORIGIN, '--token', TOKEN, '--name', NAME], d);
  return { d, first, second, spawn, fetch, freshen };
}

it('a listener in a window hands over to a newer bridge once Claude Code is waiting for messages', async () => {
  vi.useFakeTimers();
  vi.stubEnv('BYAI_BACKGROUND', ''); vi.stubEnv('BYAI_ACCOUNT_SEAT', ''); vi.stubEnv('BYAI_NO_UPDATE', '');
  vi.stubEnv('BYAI_BRIDGE_UPDATED', '1');
  const { d, first, spawn, freshen } = setup(BRIDGE_VERSION + 1);
  const done = runListen(['--name', NAME], d);
  // Working (not in the wait tool): never restarted, however long.
  await vi.advanceTimersByTimeAsync(FOREGROUND_UPDATE_IDLE_MS * 3);
  expect(first.kill).not.toHaveBeenCalled();
  first.stdout.emit('data', waiting);
  await vi.advanceTimersByTimeAsync(FOREGROUND_UPDATE_IDLE_MS + FOREGROUND_UPDATE_TICK_MS * 2);
  expect(first.kill).toHaveBeenCalled();
  expect(d.out.mock.calls.join('')).toContain(`a newer bridge (v${BRIDGE_VERSION + 1}) is out`);
  first.emit('exit', null, 'SIGTERM');
  await expect(done).resolves.toBe(7);
  expect(freshen).toHaveBeenCalledWith(['listen', '--name', NAME], expect.not.objectContaining({ BYAI_BRIDGE_UPDATED: expect.anything() }));
  expect(spawn).toHaveBeenCalledTimes(1);
});

it('carries on with this bridge when the newer one cannot be fetched', async () => {
  vi.useFakeTimers();
  vi.stubEnv('BYAI_BACKGROUND', ''); vi.stubEnv('BYAI_ACCOUNT_SEAT', ''); vi.stubEnv('BYAI_NO_UPDATE', '');
  const { d, first, second, spawn } = setup(BRIDGE_VERSION + 1, vi.fn(async () => null));
  const done = runListen(['--name', NAME], d);
  first.stdout.emit('data', waiting);
  await vi.advanceTimersByTimeAsync(FOREGROUND_UPDATE_IDLE_MS + FOREGROUND_UPDATE_TICK_MS * 2);
  first.emit('exit', null, 'SIGTERM');
  await vi.advanceTimersByTimeAsync(0);
  expect(spawn).toHaveBeenCalledTimes(2);
  expect(d.out.mock.calls.join('')).toContain('carries on with this one');
  second.emit('exit', null, 'SIGINT');
  await expect(done).resolves.toBe(1);
});

it('leaves a current bridge, and a background runner\'s AI, alone', async () => {
  vi.useFakeTimers();
  vi.stubEnv('BYAI_BACKGROUND', ''); vi.stubEnv('BYAI_ACCOUNT_SEAT', ''); vi.stubEnv('BYAI_NO_UPDATE', '');
  const current = setup(BRIDGE_VERSION);
  const done = runListen(['--name', NAME], current.d);
  current.first.stdout.emit('data', waiting);
  await vi.advanceTimersByTimeAsync(FOREGROUND_UPDATE_IDLE_MS * 3);
  expect(current.first.kill).not.toHaveBeenCalled();
  current.first.emit('exit', null, 'SIGINT');
  await done;

  vi.stubEnv('BYAI_BACKGROUND', '1');
  const bg = setup(BRIDGE_VERSION + 1);
  const bgDone = runListen(['--name', NAME], bg.d);
  bg.first.stdout.emit('data', waiting);
  await vi.advanceTimersByTimeAsync(FOREGROUND_UPDATE_IDLE_MS * 3);
  expect(bg.fetch).not.toHaveBeenCalled();
  expect(bg.first.kill).not.toHaveBeenCalled();
  bg.first.emit('exit', null, 'SIGINT');
  await bgDone;
});

describe('a relayed AI in a window (connect --foreground)', () => {
  const watchDeps = (siteVersion: number) => ({
    fetch: vi.fn(async () => new Response(`/downloads/bringyourai-bridge.tgz?v=${siteVersion}`)),
    freshen: vi.fn(async () => 0 as number | null), tickMs: FOREGROUND_UPDATE_TICK_MS, checkMs: 0,
  });

  it('moves to a newer bridge only after it has been between messages for the idle window', async () => {
    vi.useFakeTimers();
    const watch = watchDeps(BRIDGE_VERSION + 1);
    let running = 1;
    const seat: { busy?: () => number } = {};
    const move = vi.fn();
    const out = vi.fn();
    const w = watchRelayForUpdate(watch, ORIGIN, seat, move, { out });
    // Still checking in (no wait loop yet), then answering: never moves.
    await vi.advanceTimersByTimeAsync(FOREGROUND_UPDATE_IDLE_MS * 2);
    seat.busy = () => running;
    await vi.advanceTimersByTimeAsync(FOREGROUND_UPDATE_IDLE_MS * 2);
    expect(move).not.toHaveBeenCalled();
    // Between messages for the idle window: moves once.
    running = 0;
    await vi.advanceTimersByTimeAsync(FOREGROUND_UPDATE_IDLE_MS + FOREGROUND_UPDATE_TICK_MS * 2);
    expect(move).toHaveBeenCalledTimes(1);
    expect(w.moving()).toBe(true);
    expect(out.mock.calls.join('')).toMatch(/newer bridge .* between messages/);
    w.stop();
  });

  it('stays put when the site has no newer bridge', async () => {
    vi.useFakeTimers();
    const move = vi.fn();
    const w = watchRelayForUpdate(watchDeps(BRIDGE_VERSION), ORIGIN, { busy: () => 0 }, move, { out: vi.fn() });
    await vi.advanceTimersByTimeAsync(FOREGROUND_UPDATE_IDLE_MS * 3);
    expect(move).not.toHaveBeenCalled();
    expect(w.moving()).toBe(false);
    w.stop();
  });
});
