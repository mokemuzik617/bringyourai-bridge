import { afterEach, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { KEY_GONE_EXIT, autostartFile, installBackground, keyGoneFile, runRunner, type BackgroundDeps } from '../src/background.js';
import { ROOM_KEY_REJECTED_EXIT } from '../src/hub-client.js';
import { runListen, runSetup, type ListenerDeps } from '../src/listener.js';
import { type AccountDeps, roomSeatName, runAccountConnect } from '../src/account.js';

// Bug sweep 2026-11-22, finding 2: a single-room AI whose room key is refused stops and says so, instead of retrying forever.
const homes: string[] = [];
afterEach(() => { for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true }); });
const home = () => { const h = mkdtempSync(join(tmpdir(), 'byai-sweep-')); homes.push(h); return h; };

function runnerDeps(h: string, exit: number) {
  let stop: () => void = () => {};
  const waits: number[] = [];
  const d: BackgroundDeps = { platform: 'linux', home: h, env: { PATH: '/usr/bin:/bin', XDG_CONFIG_HOME: join(h, '.config') }, spawn, spawnSync,
    out: () => {}, err: () => {}, now: Date.now, kill: (p, s) => process.kill(p, s), pid: 999_998, execPath: process.execPath,
    script: join(h, 'c.mjs'), onSignal: handler => { stop = handler; }, followMs: 0,
    sleep: ms => { waits.push(ms); if (waits.length >= 3) stop(); return Promise.resolve(); } };
  writeFileSync(d.script, `process.exit(${exit});\n`);
  return { d, waits };
}

it('the runner stops for good when a single room relay exits with the room-key-rejected code', async () => {
  const h = home();
  const { d, waits } = runnerDeps(h, ROOM_KEY_REJECTED_EXIT);
  installBackground(d, 'relay1', 'npx', ['connect', '--url', 'https://x.test', '--token', 't'.repeat(43), '--runtime', 'codex']);
  expect(await runRunner(['--name', 'relay1'], d)).toBe(KEY_GONE_EXIT);
  expect(waits).toEqual([]);
  expect(existsSync(keyGoneFile(h, 'relay1'))).toBe(true);
  expect(existsSync(autostartFile(d, 'relay1')!)).toBe(false);
});

it('an account AI rooms loop exiting with that code is still restarted (it gets its seats new keys itself)', async () => {
  const h = home();
  const { d, waits } = runnerDeps(h, ROOM_KEY_REJECTED_EXIT);
  installBackground(d, 'acct1', 'npx', ['rooms', '--name', 'acct1']);
  expect(await runRunner(['--name', 'acct1'], d)).toBe(0);
  expect(waits.length).toBe(3);
  expect(existsSync(keyGoneFile(h, 'acct1'))).toBe(false);
});

function listenDeps(idle: () => Response) {
  const children: EventEmitter[] = [];
  const clock = { t: 0 };
  const d = {
    platform: 'linux', home: home(), out: vi.fn(), err: vi.fn(), now: () => clock.t,
    spawnSync: vi.fn(() => ({ status: 0 })),
    spawn: vi.fn(() => { const c = new EventEmitter(); children.push(c); return c; }),
    idleFetch: vi.fn(async () => idle()),
  } as unknown as ListenerDeps & { spawn: ReturnType<typeof vi.fn>; err: ReturnType<typeof vi.fn> };
  runSetup(['--url', 'https://room.example.test', '--token', 't'.repeat(43), '--name', 'eai'], d);
  return { d, children, clock };
}
const refused = () => Response.json({ code: 'UNAUTHORIZED', message: 'Authentication required' }, { status: 401 });

it('a listener whose room key is refused never starts Claude Code and says to copy a fresh line', async () => {
  const { d } = listenDeps(refused);
  expect(await runListen(['--name', 'eai'], d)).toBe(KEY_GONE_EXIT);
  expect(d.spawn).not.toHaveBeenCalled();
  const err = d.err.mock.calls.join('');
  expect(err).toContain("This AI's project key was replaced or removed. Copy a fresh line from the project's Add an AI.");
  expect(err).not.toMatch(/not signed in/);
});

it('a key revoked while Claude Code listens stops the listener instead of restarting Claude Code', async () => {
  let answer = () => Response.json({ parked: false });
  const { d, children, clock } = listenDeps(() => answer());
  const done = runListen(['--name', 'eai'], d);
  await vi.waitFor(() => expect(d.spawn).toHaveBeenCalledTimes(1));
  answer = refused;
  clock.t += 30 * 60_000; children[0]!.emit('exit', 0, null);
  expect(await done).toBe(KEY_GONE_EXIT);
  expect(d.spawn).toHaveBeenCalledTimes(1);
  expect(d.err.mock.calls.join('')).toMatch(/project key was replaced or removed/);
});

it('an account AI asks for a new room key when a Claude Code seat says its key is gone', async () => {
  const h = home(); mkdirSync(join(h, 'Desktop'));
  const A = 'AAAAAAAAAAAAAAAAAAAAAA';
  const first = `byai_${'a'.repeat(43)}`, renewed = `byai_${'r'.repeat(43)}`;
  const replies = [
    { rooms: [{ roomId: A, name: 'HQ', repo: 'a/b', build: true, token: first }] },
    { rooms: [{ roomId: A, name: 'HQ', repo: 'a/b', build: true }] },
    { rooms: [{ roomId: A, name: 'HQ', repo: 'a/b', build: true, token: renewed }] },
  ];
  const asked: string[][] = [];
  const children: (EventEmitter & { argv: string[]; exitCode: number | null })[] = [];
  let round = 0;
  const d = {
    platform: 'linux', home: h, out: vi.fn(), err: vi.fn(), cwd: () => h,
    spawn: vi.fn(), spawnSync: vi.fn((cmd: string) => cmd === 'git' ? { status: 1 } : { status: 0, stdout: '' }),
    fetch: vi.fn(async (_u: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      if (body.probe) return new Response('{}');
      asked.push(body.have);
      return Response.json(replies[round++] ?? { rooms: [] });
    }),
    spawnSelf: vi.fn((argv: string[]) => {
      const c = Object.assign(new EventEmitter(), { argv, exitCode: null as number | null, pid: 100 + children.length, stdout: new EventEmitter(), stderr: new EventEmitter(),
        kill() { c.exitCode = 0; c.emit('exit', 0); } });
      children.push(c); return c as never;
    }),
    // After the first round the seat's listener finds its room key refused.
    sleep: async () => { if (round === 1) { children[0]!.exitCode = KEY_GONE_EXIT; children[0]!.emit('exit', KEY_GONE_EXIT); } },
    now: () => 1_000_000,
    stop: () => round >= replies.length,
  } as unknown as AccountDeps & { err: ReturnType<typeof vi.fn> };
  await runAccountConnect([], 'https://bringyourai.test', `byai_acct_${'k'.repeat(43)}`, 'cc-acct', d);
  // The refused room is left out of `have`, so the server hands out a fresh key, and the seat restarts with it.
  expect(asked[1]).toEqual([]);
  expect(d.err.mock.calls.join('')).toMatch(/Project key rejected/);
  expect(children).toHaveLength(2);
  expect(readFileSync(join(h, '.bringyourai', `${roomSeatName('cc-acct', A)}.mcp.json`), 'utf8')).toContain('r'.repeat(43));
});
