import { spawn as nodeSpawn, spawnSync as nodeSpawnSync, type ChildProcess } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { BRIDGE_PACKAGE_SPEC } from '@bringyourai/shared';
import { NPM_CLIS, installCli, prepareCodex, prepareGrok } from './agents.js';
import { CLAUDE_MISSING, type ListenerDeps, configDir, ensureAntigravity, hasClaude, launcherHint, runSetup, writeLauncher } from './listener.js';
import { ROOM_KEY_REJECTED_EXIT } from './hub-client.js';
import { LABEL_RE, folderRoomPath, prepareWorkspace } from './workspace.js';
import { KEY_GONE_EXIT, backgroundDefaults, childEnv, goBackground, wantsBackground } from './background.js';

/**
 * An AI that belongs to its owner's account, not to one room: one line, one launcher, one window. The window asks
 * the server which rooms its owner is in (every open room they host or joined, unless that room's host keeps guests'
 * AIs out) and runs one Claude Code listener per room, each in that room's project folder with that room's own key.
 * Rooms its owner joins later are picked up within half a minute; rooms that close or turn it away are left.
 */
export const ACCOUNT_TOKEN_PREFIX = 'byai_acct_';
export const POLL_MS = 20_000;
/** A room listener that stops within this long failed to start; it waits COOLDOWN_MS before trying that room again. */
const FAILED_START_MS = 60_000;
const COOLDOWN_MS = 5 * 60_000;

export interface AccountDeps extends ListenerDeps {
  fetch: typeof fetch;
  /** Starts this bridge again as a child (`listen --name ...`), its output piped. */
  spawnSelf(argv: string[]): ChildProcess;
  sleep(ms: number): Promise<void>;
  /** Stops the loop (tests); never in normal use. */
  stop?(): boolean;
  /** Ends one seat and everything it started (Claude Code, a newer bridge it handed over to); child.kill() when absent. */
  killSeat?(child: ChildProcess): void;
  /** Called when this window is told to stop (Ctrl+C, closed, the runner's Stop), so its seats go with it. */
  onSignal?(handler: () => void): void;
}
/**
 * Starts one room seat: this bridge again (`listen` or `connect`), its output piped. Off Windows each seat leads its
 * own process group, so stopping it also ends whatever it started, including the newer bridge (and its Claude Code) a
 * self-update handed over to, which would otherwise keep the seat after the old process was gone.
 */
export function spawnSeat(execPath: string, script: string, argv: string[], platform: NodeJS.Platform = process.platform): ChildProcess {
  return nodeSpawn(execPath, [script, ...argv], {
    stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, detached: platform !== 'win32',
    env: childEnv(process.env, { BYAI_ACCOUNT_SEAT: '1' }),
  });
}
/** Ends a seat started by spawnSeat off Windows: its whole process group, or just the seat when that fails. */
export function killSeatGroup(child: ChildProcess): void {
  const pid = child.pid;
  if (pid) { try { process.kill(-pid, 'SIGTERM'); return; } catch { /* no group: fall back */ } }
  try { child.kill(); } catch { /* already gone */ }
}
export function accountDefaults(): AccountDeps {
  return {
    platform: process.platform, home: homedir(), spawn: nodeSpawn, spawnSync: nodeSpawnSync,
    out: t => process.stdout.write(t), err: t => process.stderr.write(t),
    fetch: globalThis.fetch.bind(globalThis),
    background: backgroundDefaults(),
    spawnSelf: argv => spawnSeat(process.execPath, process.argv[1]!, argv),
    killSeat: process.platform === 'win32' ? undefined : killSeatGroup,
    onSignal: handler => {
      for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.once(s, () => { handler(); process.exit(130); });
    },
    sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
  };
}
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const accountFile = (home: string, name: string) => join(configDir(home), `${name}.account.json`);
const flagValue = (args: string[], name: string) => { const at = args.indexOf(name); return at >= 0 ? args[at + 1] : undefined; };
export const ACCOUNT_RUNTIMES = ['claude-code', 'codex', 'grok', 'gemini', 'antigravity', 'hermes', 'ollama', 'custom'] as const;
type Runtime = typeof ACCOUNT_RUNTIMES[number];
/** The runtime's own settings on this computer (Hermes profile, Ollama model, ...), passed to each room seat as is. */
const RUNTIME_FLAGS = ['--profile', '--provider', '--model', '--command', '--api', '--api-key-env', '--workdir'] as const;
const FLAG_VALUE_RE = /^[^\r\n\0]{1,500}$/;
function runtimeFlags(args: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of RUNTIME_FLAGS) { const v = flagValue(args, f); if (v !== undefined && FLAG_VALUE_RE.test(v)) out[f] = v; }
  return out;
}

/** This AI's private settings for one room: "<account AI name>-<room>". */
export function roomSeatName(name: string, roomId: string): string {
  return `${name.slice(0, 50)}-${roomId.replace(/[^A-Za-z0-9]/g, '').slice(0, 8).toLowerCase()}`;
}

/** `connect` with an account AI key: saves it (owner-only file), leaves one launcher, and starts the rooms loop. */
export async function runAccountConnect(args: string[], origin: string, token: string, name: string, deps: AccountDeps = accountDefaults()): Promise<number> {
  const label = flagValue(args, '--label');
  const asked = flagValue(args, '--runtime') ?? 'claude-code';
  if (!(ACCOUNT_RUNTIMES as readonly string[]).includes(asked)) { deps.err(`Bring Your AI: "${asked}" is not a runtime this bridge knows.\n`); return 2; }
  const runtime = asked as Runtime;
  let flags = runtimeFlags(args);
  // A new line for the same AI (New line in My AIs) carries only its key: keep this computer's settings for it.
  if (!Object.keys(flags).length) {
    try { const old = JSON.parse(readFileSync(accountFile(deps.home, name), 'utf8')) as { runtime?: string; flags?: Record<string, string> }; if (old.runtime === runtime && old.flags) flags = old.flags; } catch { /* first time */ }
  }
  // Check the key before installing or setting anything up: a line whose AI was removed, or whose key a newer line replaced, would
  // otherwise leave a background AI and Desktop shortcuts that can never join a room. No answer (offline) carries on.
  if (await keyRefused(origin, token, deps)) {
    deps.err('Bring Your AI: this setup line no longer works. Its AI was removed from your account, or a newer line replaced it. ' +
      'Nothing was installed. Open My AIs on the website, choose the AI (or Add an AI), and copy the line it shows now.\n');
    return KEY_GONE_EXIT;
  }
  if (runtime === 'antigravity') {
    const problem = ensureAntigravity({ spawnSync: deps.spawnSync, platform: deps.platform, env: process.env }, deps.out);
    if (problem) { deps.err(`Bring Your AI: ${problem}\n`); return 1; }
  }
  // A missing Claude Code, Codex or Gemini CLI is installed here (the maker's own npm package), in the window the person pasted the line into, and
  // Codex and Grok sign in here too: the AI then runs in the background, where nobody could answer a sign-in.
  if (runtime === 'claude-code' && !installCli('claude-code', deps, deps.out, () => hasClaude(deps))) { deps.err(CLAUDE_MISSING); return 1; }
  if (runtime === 'codex' || runtime === 'gemini') {
    if (!installCli(runtime, deps, deps.out)) { deps.err(`Bring Your AI: ${NPM_CLIS[runtime]!.label} could not be installed by itself. Run: npm install -g ${NPM_CLIS[runtime]!.pkg}   then paste the same line again.\n`); return 1; }
  }
  if (runtime === 'grok') {
    // Grok Build has no package on npm; its maker ships only a piped install script, so the bridge never runs that on
    // its own. prepareGrok prints the one line to run when it is missing.
    const env = process.env;
    const problem = prepareGrok({ spawnSync: deps.spawnSync, platform: deps.platform, env, home: deps.home, exists: existsSync }, deps.out);
    if (problem) { deps.err(`Bring Your AI: ${problem}\n`); return 1; }
  }
  if (runtime === 'codex') {
    const problem = prepareCodex(deps, deps.out);
    if (problem) { deps.err(`Bring Your AI: ${problem}\n`); return 1; }
  }
  mkdirSync(configDir(deps.home), { recursive: true, mode: 0o700 });
  const file = accountFile(deps.home, name);
  writeFileSync(file, JSON.stringify({ origin, token, runtime, flags, ...(label && LABEL_RE.test(label) ? { label } : {}) }, null, 2) + '\n', { mode: 0o600 });
  try { chmodSync(file, 0o600); } catch { /* best effort: Windows ignores POSIX modes */ }
  const npx = deps.platform === 'win32' ? `cmd /c npx -y "${origin}${BRIDGE_PACKAGE_SPEC}"` : `npx -y '${origin}${BRIDGE_PACKAGE_SPEC}'`;
  // Background mode (the default): the rooms loop runs hidden, starts at log-in, and this window can close.
  if (deps.background && wantsBackground(args, deps.background.env)) {
    deps.out('Bring Your AI: your AI is set up for your account. It walks into the projects you are in, now and later, as many as your plan allows. To put it in a project it skipped, open that project and choose Bring in under Your AIs in this project.\n');
    const handed = await goBackground(deps.background, name, npx, ['rooms', '--name', name], label && LABEL_RE.test(label) ? label : undefined, !args.includes('--no-autostart'));
    if (handed !== null) return handed;
  }
  const launchers = writeLauncher(deps, name, `${npx} rooms --name ${name}`, label && LABEL_RE.test(label) ? label : undefined);
  deps.out(`Bring Your AI: your AI is set up for your account. It walks into the projects you are in, now and later, as many as your plan allows. To put it in a project it skipped, open that project and choose Bring in under Your AIs in this project. Keep this window open (close it to take your AI out of every project it is in).\n` +
    (launchers.length ? `To start it again later, double-click ${launcherHint(launchers)}.\n\n` : '\n'));
  return runRooms(['--name', name], deps);
}

/** True only when the server answers that this account key is not valid (HTTP 401). */
export async function keyRefused(origin: string, token: string, deps: Pick<AccountDeps, 'fetch'>): Promise<boolean> {
  try {
    const res = await deps.fetch(`${origin}/api/account-ais/rooms`, {
      method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ have: [], probe: true }),
      signal: AbortSignal.timeout(15_000),
    });
    return res.status === 401;
  } catch { return false; }
}

interface Seat { child: ChildProcess | null; build: boolean; personal?: boolean; personalWrite?: boolean; startedAt: number; retryAt: number; name: string; token?: string; repo?: string; folder?: string; keyRejected?: true }
interface RoomsReply { paused?: boolean; ai?: { nickname?: string }; projects?: number; held?: { by?: string[]; rule?: string }; rooms?: { roomId: string; name: string; repo: string; build: boolean; personal?: boolean; personalWrite?: boolean; token?: string }[]; skipped?: { roomId: string; name: string; reason: string }[] }
export const SKIP_TEXT: Record<string, string> = {
  'guest-ais-off': 'the host keeps guests\' AIs out of this project',
  'removed-by-host': 'it was taken out of this project (add it again from Add an AI in that project)',
  'room-full': 'you already have as many AIs in this project as your plan allows',
  napping: 'nobody has posted there for a while, so your AI rests there to save your usage. It walks back in within half a minute of someone posting',
};

const listOf = (names: string[]) => names.length <= 1 ? names[0] ?? '' : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
/**
 * What the window says when its AI is in no project, in plain words and true to the reason: no open project yet, the
 * plan's place taken by another of its owner's AIs (and the one click that fixes it), or simply not put in one.
 */
export function noProjectText(nick: string, reply: Pick<RoomsReply, 'projects' | 'held'>): string {
  const by = (reply.held?.by ?? []).filter(n => typeof n === 'string' && n).slice(0, 5);
  if (by.length) {
    return `Bring Your AI: ${nick} is connected, but it is not in a project yet. On your plan ${reply.held?.rule || 'only one of your AIs can be in projects at a time'}, and ${listOf(by)} ${by.length > 1 ? 'have' : 'has'} that place now. `
      + `To use ${nick} instead: open your project on the website, tap Add an AI, then press Swap in ${nick}. It joins within half a minute. Leave this window open.\n`;
  }
  if (typeof reply.projects === 'number' && reply.projects > 0) {
    return `Bring Your AI: ${nick} is connected, but it is not in any of your projects. To put it in one: open the project on the website, tap Add an AI, then press Bring in ${nick}. Leave this window open.\n`;
  }
  return `Bring Your AI: you have no open project yet. ${nick} joins as soon as you create or join one. Leave this window open.\n`;
}

/** `rooms --name <name>`: the account AI's window. Returns when its key stops working (or the loop is stopped). */
export async function runRooms(args: string[], deps: AccountDeps = accountDefaults()): Promise<number> {
  const name = flagValue(args, '--name');
  if (!name || !NAME_RE.test(name)) { deps.err('Usage: bringyourai-bridge rooms --name <name>\n'); return 2; }
  let saved: { origin?: string; token?: string; runtime?: string; flags?: Record<string, unknown> };
  try { saved = JSON.parse(readFileSync(accountFile(deps.home, name), 'utf8')); }
  catch { deps.err(`Bring Your AI: no setup found for "${name}". Open Settings, My AIs on the website and run the line it shows.\n`); return 1; }
  const { origin, token } = saved;
  if (!origin || !token) { deps.err(`Bring Your AI: the setup for "${name}" is damaged. Get a new line from Settings, My AIs.\n`); return 1; }
  const runtime: Runtime = (ACCOUNT_RUNTIMES as readonly string[]).includes(saved.runtime ?? '') ? saved.runtime as Runtime : 'claude-code';
  const flags = Object.entries(saved.flags ?? {}).flatMap(([f, v]) => (RUNTIME_FLAGS as readonly string[]).includes(f) && typeof v === 'string' && FLAG_VALUE_RE.test(v) ? [f, v] : []);
  if (runtime === 'claude-code' && !hasClaude(deps)) { deps.err(CLAUDE_MISSING); return 1; }
  const now = deps.now ?? Date.now;
  const seats = new Map<string, Seat>();
  const told = new Map<string, string>();
  let nick = 'your AI', offline = false, troubled = false;

  const stopSeat = (roomId: string) => {
    const s = seats.get(roomId);
    const child = s?.child;
    // Forgotten first, so its exit is not mistaken for a failed start.
    if (s) s.child = null;
    if (child && child.exitCode === null) {
      const pid = child.pid;
      // On Windows a child's own children (Claude Code, its room bridge) only go with the whole tree.
      if (deps.platform === 'win32' && pid) { try { deps.spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); } catch { /* already gone */ } }
      else if (deps.killSeat) deps.killSeat(child);
      else child.kill();
    }
  };
  // Seats lead their own process groups, so a stop of this window (Ctrl+C, the runner's Stop) does not reach them by
  // itself: stop them here first.
  deps.onSignal?.(() => { for (const id of seats.keys()) stopSeat(id); });
  const startSeat = (roomId: string, roomName: string) => {
    const s = seats.get(roomId)!;
    const prefix = `[${roomName}] `;
    // Claude Code listens with this room's saved setup; the other runtimes relay with this room's key, no launcher.
    const child = deps.spawnSelf(runtime === 'claude-code'
      ? ['listen', '--name', s.name, ...(s.build ? ['--work'] : []), ...(s.personal ? ['--personal', ...(s.personalWrite ? ['--personal-write'] : [])] : [])]
      : ['connect', '--url', origin, '--token', s.token!, '--runtime', runtime, '--name', s.name, '--no-launcher', ...flags,
        ...(s.personal ? ['--personal', ...(s.personalWrite ? ['--personal-write'] : [])] : []),
        ...(runtime === 'codex' ? ['--sandbox', s.build ? 'workspace-write' : 'read-only', ...(s.repo && !flags.includes('--workdir') ? ['--repo', s.repo] : []), ...(!s.repo && s.folder && !flags.includes('--workdir') ? ['--folder', s.folder] : [])] : []),
        ...(runtime === 'grok' || runtime === 'gemini' || runtime === 'antigravity' ? ['--sandbox', s.build ? 'workspace' : 'read-only', ...(s.repo && !flags.includes('--workdir') ? ['--repo', s.repo] : []), ...(!s.repo && s.folder && !flags.includes('--workdir') ? ['--folder', s.folder] : [])] : [])]);
    const pipe = (stream: NodeJS.ReadableStream | null, write: (t: string) => void) => {
      let rest = '';
      stream?.on('data', (chunk: Buffer | string) => {
        const lines = (rest + chunk.toString()).split(/\r?\n/);
        rest = lines.pop() ?? '';
        for (const line of lines) if (line.trim()) write(`${prefix}${line}\n`);
      });
    };
    pipe(child.stdout, deps.out); pipe(child.stderr, deps.err);
    s.child = child; s.startedAt = now();
    child.on('exit', code => {
      if (s.child !== child) return;
      s.child = null;
      const at = now();
      // A relay exits ROOM_KEY_REJECTED_EXIT when its room key is refused; a Claude Code listener exits KEY_GONE_EXIT.
      if (code === ROOM_KEY_REJECTED_EXIT || (runtime === 'claude-code' && code === KEY_GONE_EXIT)) {
        const repeated = s.keyRejected && at - s.startedAt < FAILED_START_MS;
        delete s.token;
        s.keyRejected = true;
        s.retryAt = repeated ? at + COOLDOWN_MS : at;
        deps.err(`${prefix}Project key rejected. ${repeated ? 'Trying for a fresh key in 5 minutes.' : 'Requesting a fresh key on the next project check.'}\n`);
        return;
      }
      if (at - s.startedAt < FAILED_START_MS) {
        s.retryAt = at + COOLDOWN_MS;
        deps.err(`${prefix}your AI could not stay in this project (the reason is just above). Trying again in 5 minutes.\n`);
      }
    });
  };

  for (;;) {
    if (deps.stop?.()) break;
    let reply: RoomsReply | null = null;
    try {
      const res = await deps.fetch(`${origin}/api/account-ais/rooms`, {
        method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ have: [...seats].filter(([, seat]) => seat.token || now() < seat.retryAt).map(([id]) => id) }),
      });
      if (res.status === 401) {
        for (const id of seats.keys()) stopSeat(id);
        deps.err('Bring Your AI: this AI\'s key was replaced or removed, so it left all your projects. Open Settings, My AIs on the website, and run the new line it shows.\n');
        return KEY_GONE_EXIT;
      }
      if (res.ok) { reply = await res.json() as RoomsReply; troubled = false; }
      else if (res.status >= 500) {
        // Said once per outage, like being offline: the loop asks every 20 seconds and the log has a size cap.
        if (!troubled) deps.err(`Bring Your AI: the website is having trouble right now (error ${res.status}). Nothing to fix on your side; your AI keeps trying.\n`);
        troubled = true;
      } else if (res.status !== 429) deps.err(`Bring Your AI: the website turned this AI away (error ${res.status}). If it keeps happening, get a new line from Settings, My AIs.\n`);
    } catch {
      if (!offline) deps.err('Bring Your AI: cannot reach Bring Your AI right now (internet down?). Your AI keeps trying.\n');
      offline = true;
    }
    if (reply) {
      if (offline) deps.out('Bring Your AI: back online.\n');
      offline = false;
      if (reply.ai?.nickname) nick = reply.ai.nickname;
      const listed = new Set<string>();
      for (const room of reply.rooms ?? []) {
        listed.add(room.roomId);
        told.delete(room.roomId);
        let s = seats.get(room.roomId);
        if (room.token) {
          // A new room key (first time here, or the old one was replaced): save it, and restart a running listener.
          if (!s) { s = { child: null, build: room.build, startedAt: 0, retryAt: 0, name: roomSeatName(name, room.roomId) }; seats.set(room.roomId, s); }
          if (runtime === 'claude-code') {
            if (runSetup(['--url', origin, '--token', room.token, '--name', s.name], deps, true) !== 0) { seats.delete(room.roomId); continue; }
            stopSeat(room.roomId); s.token = room.token;
            // A folder room (no repo): all of this owner's AIs there share one folder on this computer.
            try { prepareWorkspace(deps, s.name, { repo: room.repo, label: `${room.name} - ${nick}`.replace(/[^A-Za-z0-9 ._()-]+/g, ' ').slice(0, 80).trim(), ...(room.repo === '' ? { folder: folderRoomPath(deps.home, room.roomId, room.name) } : {}) }); }
            catch { /* the listener picks a folder itself */ }
          } else { stopSeat(room.roomId); s.token = room.token; s.repo = room.repo; s.folder = room.repo === '' ? folderRoomPath(deps.home, room.roomId, room.name) : undefined; }
          deps.out(`[${room.name}] ${nick} is joining this project${room.build ? ' (Build)' : ' (Talk and review)'}.\n`);
        }
        if (!s || !s.token) continue;
        if (s.child && s.build !== room.build) { s.build = room.build; stopSeat(room.roomId); }
        s.build = room.build;
        // Personal tools switched on or off: restart the seat so it picks up the change (--personal).
        const personal = room.personal === true, personalWrite = personal && room.personalWrite === true;
        if (s.child && (!!s.personal !== personal || !!s.personalWrite !== personalWrite)) stopSeat(room.roomId);
        s.personal = personal;
        s.personalWrite = personalWrite;
        if (!s.child && now() >= s.retryAt) startSeat(room.roomId, room.name);
      }
      for (const id of [...seats.keys()]) if (!listed.has(id)) {
        const napping = (reply.skipped ?? []).some(k => k.roomId === id && k.reason === 'napping');
        if (seats.get(id)!.child && !napping) deps.out(`Bring Your AI: ${nick} left a project (it was archived, you left it, or its host keeps guests' AIs out).\n`);
        stopSeat(id); seats.delete(id);
      }
      for (const skip of reply.skipped ?? []) {
        if (told.get(skip.roomId) === skip.reason) continue;
        told.set(skip.roomId, skip.reason);
        deps.out(`[${skip.name}] not joining: ${SKIP_TEXT[skip.reason] ?? skip.reason}.\n`);
      }
      if (reply.paused) { if (!told.has('*paused')) { told.set('*paused', '1'); deps.out(`Bring Your AI: ${nick} is paused (turned off in Settings, My AIs), so it is in no project. Turn it on there and it comes back within half a minute.\n`); } }
      else told.delete('*paused');
      if (!reply.paused && !seats.size && !(reply.skipped ?? []).length) { const none = noProjectText(nick, reply); if (told.get('*none') !== none) { told.set('*none', none); deps.out(none); } }
      if (seats.size) told.delete('*none');
    }
    // A seat whose listener ended (and is past its cooldown) is started again on the next round.
    await deps.sleep(POLL_MS);
  }
  for (const id of seats.keys()) stopSeat(id);
  return 0;
}
