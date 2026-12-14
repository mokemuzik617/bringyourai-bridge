import { afterEach, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type AccountDeps, killSeatGroup, runAccountConnect, spawnSeat } from '../src/account.js';

// Bug sweep 2026-11-22, findings 4 and 8: stopping an account AI's seat ends everything it started; 5xx is said once.
const homes: string[] = [];
afterEach(() => { for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true }); });
const home = () => { const h = mkdtempSync(join(tmpdir(), 'byai-sweep-')); homes.push(h); mkdirSync(join(h, 'Desktop')); return h; };
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

it.skipIf(process.platform === 'win32')('stopping a seat also ends the newer bridge a self-update handed over to', async () => {
  const h = home();
  const pidFile = join(h, 'grandchild.pid');
  // Mimics freshen(): the seat (older bridge) starts the newer one with stdio inherit and just waits for it.
  const seat = join(h, 'seat.cjs');
  writeFileSync(seat, `const {spawn}=require('node:child_process');const fs=require('node:fs');` +
    `const g=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'inherit'});fs.writeFileSync(${JSON.stringify(pidFile)},String(g.pid));g.on('exit',c=>process.exit(c??1));`);
  const replies = [
    { rooms: [{ roomId: 'AAAAAAAAAAAAAAAAAAAAAA', name: 'HQ', repo: 'a/b', build: true, token: `byai_${'a'.repeat(43)}` }] },
    { rooms: [] }, // the room naps or is left: the seat is stopped
  ];
  let round = 0;
  const d = {
    platform: 'linux', home: h, out: vi.fn(), err: vi.fn(), cwd: () => h,
    spawn: vi.fn(), spawnSync: vi.fn((cmd: string) => cmd === 'git' ? { status: 1 } : { status: 0, stdout: '' }),
    fetch: vi.fn(async (_u: string, init: RequestInit) => {
      if (JSON.parse(String(init.body)).probe) return new Response('{}');
      return Response.json(replies[round++] ?? { rooms: [] });
    }),
    spawnSelf: (argv: string[]) => spawnSeat(process.execPath, seat, argv),
    killSeat: killSeatGroup,
    sleep: async () => { await new Promise(r => setTimeout(r, 800)); }, now: () => 1_000_000,
    stop: () => round >= replies.length,
  } as unknown as AccountDeps;
  await runAccountConnect([], 'https://bringyourai.test', `byai_acct_${'k'.repeat(43)}`, 'seatacct', d);
  const g = Number(readFileSync(pidFile, 'utf8'));
  await vi.waitFor(() => expect(alive(g)).toBe(false), { timeout: 3000 });
  try { process.kill(g, 'SIGKILL'); } catch { /* gone */ }
});

it('says the website is having trouble once per outage, not every 20 seconds', async () => {
  const h = home();
  const replies: { status: number; body?: unknown }[] = [{ status: 503 }, { status: 502 }, { status: 500 }, { status: 200, body: { rooms: [] } }, { status: 503 }];
  let round = 0;
  const d = {
    platform: 'linux', home: h, out: vi.fn(), err: vi.fn(), cwd: () => h,
    spawn: vi.fn(), spawnSync: vi.fn(() => ({ status: 0, stdout: '' })),
    fetch: vi.fn(async (_u: string, init: RequestInit) => {
      if (JSON.parse(String(init.body)).probe) return new Response('{}');
      const r = replies[round++]!;
      return new Response(JSON.stringify(r.body ?? {}), { status: r.status });
    }),
    spawnSelf: vi.fn(), sleep: async () => {}, now: () => 1_000_000,
    stop: () => round >= replies.length,
  } as unknown as AccountDeps & { err: ReturnType<typeof vi.fn> };
  await runAccountConnect([], 'https://bringyourai.test', `byai_acct_${'k'.repeat(43)}`, 'outage', d);
  // Once for the first outage, once more after it came back and failed again.
  expect(d.err.mock.calls.join('').match(/having trouble right now/g)).toHaveLength(2);
});
