import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { type AccountDeps, roomSeatName, runAccountConnect } from '../src/account.js';
import { ROOM_KEY_REJECTED_EXIT } from '../src/hub-client.js';

const O = 'https://bringyourai.test', KEY = `byai_acct_${'k'.repeat(43)}`;
const homes: string[] = [];
afterEach(() => { for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true }); });

type Reply = { status?: number; body?: unknown };
/** Fake server replies (one per round) and fake room listeners; each round ends after `rounds` polls. */
function setup(replies: Reply[], probe = 200) {
  const home = mkdtempSync(join(tmpdir(), 'byai-acct-')); homes.push(home); mkdirSync(join(home, 'Desktop'));
  const asked: { have: string[] }[] = [];
  const children: (EventEmitter & { argv: string[]; exitCode: number | null; kill: () => void; stdout: EventEmitter; stderr: EventEmitter; pid: number })[] = [];
  let round = 0;
  const d = {
    platform: 'linux', home, out: vi.fn(), err: vi.fn(), cwd: () => home,
    spawn: vi.fn(), spawnSync: vi.fn((cmd: string, argv: string[]) => cmd === 'git' ? { status: 1 } : ({ status: 0, stdout: '' })),
    fetch: vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      // connect's key check before setup: answered by `probe` (default: the key works), not counted as a round.
      if (body.probe) return new Response('{}', { status: probe });
      asked.push(body);
      const r = replies[round++] ?? { body: { rooms: [] } };
      return new Response(JSON.stringify(r.body ?? {}), { status: r.status ?? 200 });
    }),
    spawnSelf: vi.fn((argv: string[]) => {
      const c = Object.assign(new EventEmitter(), { argv, exitCode: null as number | null, pid: 100 + children.length, stdout: new EventEmitter(), stderr: new EventEmitter(),
        kill() { c.exitCode = 0; c.emit('exit', 0); } });
      children.push(c); return c as never;
    }),
    sleep: async () => {}, now: () => 1_000_000,
    stop: () => round >= replies.length,
  } as unknown as AccountDeps & { out: ReturnType<typeof vi.fn>; err: ReturnType<typeof vi.fn> };
  return { d, asked, children, home };
}
const room = (roomId: string, extra: object = {}) => ({ roomId, name: `Room ${roomId.slice(0, 2)}`, repo: 'a/b', build: true, ...extra });
const A = 'AAAAAAAAAAAAAAAAAAAAAA', B = 'BBBBBBBBBBBBBBBBBBBBBB';

it('one window joins every room it is given, each with its own key and listener, and keeps the account key private', async () => {
  const { d, asked, children, home } = setup([
    { body: { ai: { nickname: 'claude' }, rooms: [room(A, { token: `byai_${'a'.repeat(43)}` })] } },
    { body: { ai: { nickname: 'claude' }, rooms: [room(A), room(B, { token: `byai_${'b'.repeat(43)}`, build: false })] } },
    { body: { ai: { nickname: 'claude' }, rooms: [room(B, { build: false })] } },
  ]);
  expect(await runAccountConnect([], O, KEY, 'byai-acct-moe-claude', d)).toBe(0);
  expect(asked.map(a => a.have)).toEqual([[], [A], [A, B]]);
  const seatA = roomSeatName('byai-acct-moe-claude', A), seatB = roomSeatName('byai-acct-moe-claude', B);
  expect(children.map(c => c.argv)).toEqual([['listen', '--name', seatA, '--work'], ['listen', '--name', seatB]]);
  // Each room's key went into that room's own setup; the account key only into its own owner-only file.
  expect(readFileSync(join(home, '.bringyourai', `${seatA}.mcp.json`), 'utf8')).toContain('a'.repeat(43));
  expect(readFileSync(join(home, '.bringyourai', 'byai-acct-moe-claude.account.json'), 'utf8')).toContain(KEY);
  const launcher = readFileSync(join(home, 'Desktop', 'Bring Your AI', 'byai-acct-moe-claude.command'), 'utf8');
  expect(launcher).toContain('rooms --name byai-acct-moe-claude');
  expect(launcher).not.toContain(KEY);
  // Room A left the list: its listener stopped.
  expect(children[0]!.exitCode).toBe(0);
  expect(d.out.mock.calls.join('')).toMatch(/claude left a project/);
  expect(d.err.mock.calls.join('')).not.toMatch(/could not stay/);
  // 12-02 two-owner test: "joins every room you are in" was not true past the plan's limits; it says how to bring it in.
  expect(d.out.mock.calls.join('')).toMatch(/as many as your plan allows\. To put it in a project it skipped, open that project and choose Bring in/);
  expect(d.out.mock.calls.join('')).not.toMatch(/joins every room you are in/);
});

it('says why it stays out of a room, once, and stops everywhere when its key is replaced', async () => {
  const skipped = [{ roomId: B, name: 'HQ', reason: 'guest-ais-off' }];
  const { d, children } = setup([
    { body: { rooms: [room(A, { token: `byai_${'a'.repeat(43)}` })], skipped } },
    { body: { rooms: [room(A)], skipped } },
    { status: 401 },
  ]);
  // 4 (KEY_GONE_EXIT): the background runner stops for good instead of retrying a key that can never work.
  expect(await runAccountConnect([], O, KEY, 'n1', d)).toBe(4);
  expect(d.out.mock.calls.join('').match(/\[HQ\] not joining: the host keeps guests' AIs out/g)).toHaveLength(1);
  expect(children[0]!.exitCode).toBe(0);
  expect(d.err.mock.calls.join('')).toMatch(/key was replaced or removed/);
});

it('switches a room listener between Talk and Build when its owner changes it, and labels output by room', async () => {
  const { d, children } = setup([
    { body: { rooms: [room(A, { token: `byai_${'a'.repeat(43)}`, build: false })] } },
    { body: { rooms: [room(A, { build: true })] } },
  ]);
  await runAccountConnect([], O, KEY, 'n2', d);
  expect(children.map(c => c.argv.includes('--work'))).toEqual([false, true]);
  children[1]!.stdout.emit('data', 'listening\n');
  expect(d.out.mock.calls.join('')).toContain('[Room AA] listening');
  expect(existsSync(join(d.home, '.bringyourai', 'n2.account.json'))).toBe(true);
});

it('runs other runtimes as a relay per room with that room\'s key (no launcher per room), and steps out when paused', async () => {
  const { d, children } = setup([
    { body: { ai: { nickname: 'lead' }, rooms: [room(A, { token: `byai_${'a'.repeat(43)}`, build: false })] } },
    { body: { ai: { nickname: 'lead' }, paused: true, rooms: [] } },
    { body: { ai: { nickname: 'lead' }, paused: true, rooms: [] } },
  ]);
  expect(await runAccountConnect(['--runtime', 'hermes', '--profile', 'lead'], O, KEY, 'n3', d)).toBe(0);
  const seat = roomSeatName('n3', A);
  expect(children[0]!.argv).toEqual(['connect', '--url', O, '--token', `byai_${'a'.repeat(43)}`, '--runtime', 'hermes', '--name', seat, '--no-launcher', '--profile', 'lead']);
  expect(children[0]!.exitCode).toBe(0); // paused: its seat stopped
  expect(d.out.mock.calls.join('').match(/lead is paused/g)).toHaveLength(1);
  const saved = JSON.parse(readFileSync(join(d.home, '.bringyourai', 'n3.account.json'), 'utf8'));
  expect(saved).toMatchObject({ runtime: 'hermes', flags: { '--profile': 'lead' } });
  // A new line for it carries only the key: this computer's Hermes settings stay.
  const again = setup([{ body: { rooms: [] } }]);
  again.d.home = d.home;
  await runAccountConnect(['--runtime', 'hermes'], O, KEY, 'n3', again.d);
  expect(JSON.parse(readFileSync(join(d.home, '.bringyourai', 'n3.account.json'), 'utf8')).flags).toEqual({ '--profile': 'lead' });
});

it('gives Grok its own sandbox names from the AI\'s access', async () => {
  const { d, children } = setup([{ body: { rooms: [room(A, { token: `byai_${'a'.repeat(43)}`, build: false })] } }]);
  await runAccountConnect(['--runtime', 'grok'], O, KEY, 'n5', d);
  expect(children[0]!.argv.slice(-5)).toEqual(['--no-launcher', '--sandbox', 'read-only', '--repo', 'a/b']);
});

it('gives Gemini the same sandbox names as Grok from the AI\'s access', async () => {
  const { d, children } = setup([{ body: { rooms: [room(A, { token: `byai_${'a'.repeat(43)}`, build: true })] } }]);
  await runAccountConnect(['--runtime', 'gemini'], O, KEY, 'n6', d);
  expect(children[0]!.argv.slice(-5)).toEqual(['--no-launcher', '--sandbox', 'workspace', '--repo', 'a/b']);
});

it('gives Codex its sandbox from the AI\'s access and the room\'s repo', async () => {
  const { d, children } = setup([{ body: { rooms: [room(A, { token: `byai_${'a'.repeat(43)}`, build: true })] } }]);
  await runAccountConnect(['--runtime', 'codex'], O, KEY, 'n4', d);
  expect(children[0]!.argv.slice(-5)).toEqual(['--no-launcher', '--sandbox', 'workspace-write', '--repo', 'a/b']);
});

it('refreshes a rejected Codex room key without cycling the other room or retrying the stale key', async () => {
  const first = 'byai_first', renewed = 'byai_renewed', other = 'byai_other', afterCooldown = 'byai_after_cooldown';
  const { d, asked, children } = setup([
    { body: { rooms: [room(A, { token: first }), room(B, { token: other })] } },
    { body: { rooms: [room(A, { token: renewed }), room(B)] } },
    { body: { rooms: [room(A), room(B)] } },
    { body: { rooms: [room(A, { token: afterCooldown }), room(B)] } },
  ]);
  let polls = 0, now = 1_000_000;
  d.now = () => now;
  d.sleep = async () => {
    const child = [children[0], children[2]][polls++];
    if (!child) { now += 5 * 60_000; return; }
    child.exitCode = ROOM_KEY_REJECTED_EXIT;
    child.emit('exit', ROOM_KEY_REJECTED_EXIT);
  };
  await runAccountConnect(['--runtime', 'codex'], O, KEY, 'refresh-codex', d);
  expect(asked.map(request => request.have)).toEqual([[], [B], [A, B], [B]]);
  expect(children.map(({ argv }) => argv[argv.indexOf('--token') + 1])).toEqual([first, other, renewed, afterCooldown]);
  expect(d.err.mock.calls.join('')).toMatch(/Trying for a fresh key in 5 minutes/);
});

it('a line whose AI was removed or replaced says so and installs nothing (no runner, launcher or saved key)', async () => {
  const { d, asked, children, home } = setup([], 401);
  expect(await runAccountConnect([], O, KEY, 'gone', d)).toBe(4);
  expect(d.err.mock.calls.join('')).toMatch(/this setup line no longer works.*Nothing was installed/);
  expect(asked).toEqual([]);
  expect(children).toEqual([]);
  expect(existsSync(join(home, '.bringyourai', 'gone.account.json'))).toBe(false);
  expect(existsSync(join(home, 'Desktop', 'Bring Your AI'))).toBe(false);
});

it('checks the key before installing Antigravity: a refused line never runs the installer', async () => {
  const { d } = setup([], 401);
  expect(await runAccountConnect(['--runtime', 'antigravity'], O, KEY, 'gone-agy', d)).toBe(4);
  const ran = (d.spawnSync as ReturnType<typeof vi.fn>).mock.calls.map(c => [c[0], ...(c[1] ?? [])].join(' '));
  expect(ran.filter(c => /agy|antigravity|install/i.test(c))).toEqual([]);
});

it('carries on when the key check cannot reach the server (offline): the rooms loop retries by itself', async () => {
  const { d, home } = setup([{ body: { rooms: [] } }]);
  const real = d.fetch as ReturnType<typeof vi.fn>;
  const inner = real.getMockImplementation() as (url: string, init: RequestInit) => Promise<Response>;
  real.mockImplementation(async (url: string, init: RequestInit) => {
    if (JSON.parse(String(init.body)).probe) throw new TypeError('fetch failed');
    return inner(url, init);
  });
  expect(await runAccountConnect([], O, KEY, 'offline', d)).toBe(0);
  expect(existsSync(join(home, '.bringyourai', 'offline.account.json'))).toBe(true);
});

it('restarts a room listener when Personal tools move between Read only and Read and write', async () => {
  const { d, children } = setup([
    { body: { rooms: [room(A, { token: `byai_${'a'.repeat(43)}`, personal: true })] } },
    { body: { rooms: [room(A, { personal: true, personalWrite: true })] } },
    { body: { rooms: [room(A, { personal: true, personalWrite: true })] } },
  ]);
  await runAccountConnect([], O, KEY, 'n9', d);
  expect(children.map(c => [c.argv.includes('--personal'), c.argv.includes('--personal-write')])).toEqual([[true, false], [true, true]]);
  const codex = setup([{ body: { rooms: [room(B, { token: `byai_${'b'.repeat(43)}`, personal: true, personalWrite: true })] } }]);
  await runAccountConnect(['--runtime', 'codex'], O, KEY, 'n10', codex.d);
  expect(codex.children[0]!.argv).toEqual(expect.arrayContaining(['--personal', '--personal-write']));
});
