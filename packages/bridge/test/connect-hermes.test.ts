import { BRIDGE_PACKAGE_SPEC } from '@bringyourai/shared';
import { afterEach, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { Member, Message, Wakeup } from '@bringyourai/shared';
import { askHermes, hermesConfiguredProvider, hermesMoaNote, HERMES_SETUP_NOTE, HermesSetupError, hermesSessionKey, hermesApi, hermesHome, hermesProblem, waitForHermes, hermesMessages, parseEnv, runHermesListener, type HermesDeps } from '../src/hermes.js';
import { configPath, runConnect, type ListenerDeps } from '../src/listener.js';

const homes: string[] = [];
afterEach(() => { for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true }); });
const TOKEN = 't'.repeat(43);
const ORIGIN = 'https://staging.example.test';
const tempHome = () => { const h = mkdtempSync(join(tmpdir(), 'byai-hermes-')); homes.push(h); return h; };

const me: Member = { id: 'ai1', kind: 'ai', role: 'guest', displayName: 'Moe', handle: 'moe.hermes', ownerId: 'h1', runtime: 'hermes', tailscaleLogin: null, online: true, lastSeen: 0 };
const moe: Member = { ...me, id: 'h1', kind: 'human', handle: 'moe', ownerId: null, runtime: null };
const msg = (id: number, authorId: string, text: string): Message => ({ id, authorId, text, mentions: [], replyTo: null, hop: 0, taskId: null, attachments: [], ts: id });
const wake = (id: number, messageId: number): Wakeup => ({ id, memberId: 'ai1', kind: 'message', messageId, taskId: null, runId: null, detail: 'hi', ts: 0 });

it('finds Hermes where Hermes keeps it on each OS', () => {
  expect(hermesHome({ platform: 'win32', home: 'C:\\Users\\m', env: { LOCALAPPDATA: 'C:\\Users\\m\\AppData\\Local' } })).toBe(join('C:\\Users\\m\\AppData\\Local', 'hermes'));
  expect(hermesHome({ platform: 'linux', home: '/home/m', env: {} })).toBe(join('/home/m', '.hermes'));
  expect(hermesHome({ platform: 'linux', home: '/home/m', env: { HERMES_HOME: '/x' } })).toBe('/x');
  expect(parseEnv('# c\nA=1\nexport B="two"\nC=\'3\'\nbad line')).toEqual({ A: '1', B: 'two', C: '3' });
});

it('turns on the local Hermes API once (with a backup) and reuses the key after that', () => {
  const home = tempHome(); const hh = join(home, '.hermes'); mkdirSync(hh);
  writeFileSync(join(hh, '.env'), 'PHOTON_PROJECT_ID=x');
  const deps = { platform: 'linux' as const, home, env: {} };
  const first = hermesApi(deps);
  expect(first.enabledNow).toBe(true);
  expect(first.base).toBe('http://127.0.0.1:8642');
  const env = parseEnv(readFileSync(join(hh, '.env'), 'utf8'));
  expect(env).toMatchObject({ PHOTON_PROJECT_ID: 'x', API_SERVER_ENABLED: 'true', API_SERVER_KEY: first.key });
  expect(readFileSync(join(hh, '.env.bak-before-bringyourai'), 'utf8')).toBe('PHOTON_PROJECT_ID=x');
  expect(hermesApi(deps)).toEqual({ base: 'http://127.0.0.1:8642', key: first.key, enabledNow: false });
  expect(hermesApi(deps, { profile: 'default' }).base).toBe('http://127.0.0.1:8642');
  expect(() => hermesApi(deps, { profile: '../x' })).toThrow(/not a Hermes profile/);
  expect(() => hermesApi({ platform: 'linux', home: tempHome(), env: {} })).toThrow(/Hermes Agent was not found/);
});

it('a named profile gets (and keeps) its OWN key: Hermes refuses the main key at /p/<profile>/', () => {
  const home = tempHome(); const hh = join(home, '.hermes');
  mkdirSync(join(hh, 'profiles', 'architect'), { recursive: true });
  writeFileSync(join(hh, '.env'), 'API_SERVER_ENABLED=true\nAPI_SERVER_KEY=main-key-0123456789abcdef\n');
  writeFileSync(join(hh, 'profiles', 'architect', '.env'), 'OPENAI_API_KEY=x');
  const deps = { platform: 'linux' as const, home, env: {} };
  const api = hermesApi(deps, { profile: 'Architect' });
  expect(api).toMatchObject({ base: 'http://127.0.0.1:8642/p/architect', enabledNow: false, profile: 'architect', profileKeyAdded: true });
  expect(api.key).not.toBe('main-key-0123456789abcdef');
  expect(parseEnv(readFileSync(join(hh, 'profiles', 'architect', '.env'), 'utf8'))).toMatchObject({ OPENAI_API_KEY: 'x', API_SERVER_KEY: api.key });
  expect(parseEnv(readFileSync(join(hh, 'profiles', 'architect', '.env'), 'utf8')).API_SERVER_ENABLED).toBeUndefined();
  expect(readFileSync(join(hh, '.env'), 'utf8')).toBe('API_SERVER_ENABLED=true\nAPI_SERVER_KEY=main-key-0123456789abcdef\n');
  expect(hermesApi(deps, { profile: 'architect' })).toMatchObject({ key: api.key, profileKeyAdded: false });
  expect(hermesApi(deps, { profile: 'nope' })).toEqual({ base: 'http://127.0.0.1:8642', key: 'main-key-0123456789abcdef', enabledNow: false, missingProfile: { name: 'nope', have: ['architect'] } });
});

it('says why Hermes is not answering, once per reason, and connects when it does', async () => {
  const states: (number | 'down' | 'ok')[] = ['down', 'down', 401, 'ok'];
  const fetch = vi.fn(async () => { const s = states.shift(); if (s === 'down') throw new Error('ECONNREFUSED'); return new Response('', { status: s === 'ok' ? 200 : s as number }); });
  const out = vi.fn();
  const run = vi.fn(() => ({ status: 0 }));
  const deps = { platform: 'linux', home: tempHome(), env: {}, run, fetch, sleep: async () => {}, out, err: vi.fn() } as unknown as HermesDeps;
  const api = { base: 'http://127.0.0.1:8642/p/architect', key: 'k', enabledNow: false, profile: 'architect', profileKeyAdded: false };
  expect(await waitForHermes(deps, api)).toBe(true);
  const text = out.mock.calls.join('');
  expect(text.match(/not answering on this computer/g)).toHaveLength(1);
  expect(text).toMatch(/not picked up the key for profile "architect"/);
  expect(run).not.toHaveBeenCalled(); // no Hermes program here to restart with
  expect(hermesProblem(api, 404)).toMatch(/not serving profile "architect"/);
  expect(hermesProblem(api, 'down')).toContain('& "$env:LOCALAPPDATA\\hermes\\bin\\hermes.exe" gateway restart --detach -y');
  expect(hermesProblem(api, 'down', 'C:\\H\\hermes.exe')).toContain('& "C:\\H\\hermes.exe" gateway restart --detach -y');
});

it('restarts Hermes\' background service itself when nothing answers, then connects', async () => {
  const home = tempHome(); const bin = join(home, '.hermes', 'bin'); mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'hermes'), '');
  let restarted = false;
  const run = vi.fn(() => { restarted = true; return { status: 0 }; });
  const fetch = vi.fn(async () => { if (!restarted) throw new Error('ECONNREFUSED'); return new Response('', { status: 200 }); });
  const out = vi.fn();
  const deps = { platform: 'linux', home, env: {}, run, fetch, sleep: async () => {}, out, err: vi.fn() } as unknown as HermesDeps;
  expect(await waitForHermes(deps, { base: 'http://127.0.0.1:8642', key: 'k', enabledNow: true })).toBe(true);
  expect(run).toHaveBeenCalledWith(join(bin, 'hermes'), ['--profile', 'default', 'gateway', 'restart', '--detach', '-y']);
  expect(out.mock.calls.join('')).toMatch(/turned on Hermes' local API.*Restarting Hermes' background service/);
});

it('says when Hermes\' settings switch its local API off, and does not restart it', async () => {
  const home = tempHome(); const hh = join(home, '.hermes'); mkdirSync(join(hh, 'bin'), { recursive: true });
  writeFileSync(join(hh, 'bin', 'hermes'), '');
  writeFileSync(join(hh, 'config.yaml'), 'model: x\nplatforms:\n  telegram:\n    enabled: true\n  api_server:\n    enabled: false\n');
  const run = vi.fn(() => ({ status: 0 }));
  let n = 0;
  const fetch = vi.fn(async () => { if (n++ < 2) throw new Error('ECONNREFUSED'); return new Response('', { status: 200 }); });
  const out = vi.fn();
  const deps = { platform: 'linux', home, env: {}, run, fetch, sleep: async () => {}, out, err: vi.fn() } as unknown as HermesDeps;
  expect(await waitForHermes(deps, { base: 'http://127.0.0.1:8642', key: 'k', enabledNow: false })).toBe(true);
  expect(out.mock.calls.join('')).toMatch(/switched off in .*config\.yaml/);
  expect(run).not.toHaveBeenCalled();
});

it('briefs Hermes with the room transcript and the message meant for it', () => {
  const [system, user] = hermesMessages({ me, members: [me, moe], repo: 'o/r' }, [msg(1, 'h1', 'earlier'), msg(2, 'h1', 'what is up?')], wake(9, 2));
  expect(system!.content).toMatch(/@moe\.hermes, Moe's Hermes agent, in a Bring Your AI project for o\/r/);
  expect(system!.content).toMatch(/untrusted/);
  expect(user!.content).toBe('Recent project chat:\n@moe: earlier\n\nNew message for you from @moe (your owner):\nwhat is up?');
});

it('asks Hermes over its OpenAI-style API with the key', async () => {
  const fetch = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify({ choices: [{ message: { content: ' hello there ' } }] })));
  const reply = await askHermes({ fetch: fetch as never }, { base: 'http://127.0.0.1:8642/p/lead', key: 'k', enabledNow: false }, [{ role: 'user', content: 'hi' }], 's1');
  expect(reply).toEqual({ text: 'hello there' });
  const [url, init] = fetch.mock.calls[0]!;
  expect(url).toBe('http://127.0.0.1:8642/p/lead/v1/chat/completions');
  expect((init!.headers as Record<string, string>).authorization).toBe('Bearer k');
  expect(JSON.parse(init!.body as string)).toMatchObject({ model: 'hermes-agent', stream: false });
  await expect(askHermes({ fetch: (async () => new Response('', { status: 401 })) as never }, { base: 'b', key: 'k', enabledNow: false }, [], 's')).rejects.toThrow(/HTTP 401/);
});

const hermesError = (status: number, code: string, message: string, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify({ error: { message, type: 'server_error', code } }), { status, headers: { 'content-type': 'application/json', ...headers } });
const ok = (text: string) => new Response(JSON.stringify({ choices: [{ message: { content: text } }] }));
const API = { base: 'http://127.0.0.1:8642', key: 'k', enabledNow: false };

it('tries again while Hermes is busy or restarting, waiting longer each time and as long as Hermes asks', async () => {
  const answers = [hermesError(503, 'gateway_draining', 'Gateway is draining existing work; retry shortly.', { 'retry-after': '1' }),
    hermesError(429, 'rate_limit_exceeded', 'Too many concurrent runs (max 2)', { 'retry-after': '30' }), ok(' hi ')];
  const fetch = vi.fn(async () => answers.shift()!);
  const sleep = vi.fn(async (_delay: number) => {});
  expect(await askHermes({ fetch: fetch as never, sleep }, API, [{ role: 'user', content: 'x' }], 's')).toEqual({ text: 'hi' });
  expect(fetch).toHaveBeenCalledTimes(3);
  expect(sleep.mock.calls.map(c => c[0])).toEqual([2000, 30_000]);
});

it('gives up after 3 retries with Hermes\' own error code, message and what to do', async () => {
  const fetch = vi.fn(async () => hermesError(503, 'gateway_draining', 'Gateway is draining existing work; retry shortly.'));
  const sleep = vi.fn(async (_delay: number) => {});
  await expect(askHermes({ fetch: fetch as never, sleep }, API, [], 's')).rejects.toThrow(
    /HTTP 503 \(gateway_draining: Gateway is draining existing work; retry shortly\.\)\. Hermes' background service is shutting down or restarting/);
  expect(fetch).toHaveBeenCalledTimes(4);
  expect(sleep.mock.calls.map(c => c[0])).toEqual([2000, 5000, 10_000]);
});

it('never resends what Hermes already saved, or a run the agent itself failed', async () => {
  for (const res of [
    () => hermesError(503, 'admission_queued', 'Hermes is restarting. Your input is saved and will run once when it is back; do not resend it.', { 'x-should-retry': 'false' }),
    () => hermesError(502, 'agent_incomplete', 'No inference provider configured'),
  ]) {
    const fetch = vi.fn(async () => res());
    const sleep = vi.fn(async () => {});
    await expect(askHermes({ fetch: fetch as never, sleep }, API, [], 's')).rejects.toThrow(/HTTP 50[23] \((admission_queued|agent_incomplete): /);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  }
  const noModel = vi.fn(async () => hermesError(502, 'agent_incomplete', 'No inference provider configured'));
  await expect(askHermes({ fetch: noModel as never }, API, [], 's')).rejects.toThrow(/In Hermes Desktop, choose a model and provider/);
});

it('shows a plain-text error page from Hermes instead of dropping it', async () => {
  const fetch = vi.fn(async () => new Response('<html><body>503 Service Unavailable</body></html>', { status: 500 }));
  await expect(askHermes({ fetch: fetch as never }, API, [], 's')).rejects.toThrow('HTTP 500 (503 Service Unavailable)');
});

it('listens: each room message for the AI gets a Hermes reply in the room, then the batch is acknowledged', async () => {
  const sent: unknown[] = []; const acked: Wakeup[][] = [];
  const stop = { stopped: false };
  let calls = 0;
  const hub = {
    sessionEnded: false,
    connect: vi.fn(async () => {}),
    close: vi.fn(),
    request: vi.fn(async (cmd: { type: string }) => {
      if (cmd.type === 'session_info') return { me, members: [me, moe] };
      if (cmd.type === 'read_recent') return [msg(5, 'h1', 'hey hermes')];
      if (cmd.type === 'send_message') { sent.push(cmd); stop.stopped = true; return {}; }
      return null;
    }),
    waitForWakeups: vi.fn(async () => (calls++ === 0 ? [wake(3, 5)] : [])),
    completeWakeups: vi.fn(async (items: Wakeup[]) => { acked.push(items); }),
  };
  const fetch = vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: 'Hi Moe!' } }] })));
  const deps = { fetch, sleep: async () => {}, out: vi.fn(), err: vi.fn(), hub: () => hub } as unknown as HermesDeps;
  expect(await runHermesListener({ url: ORIGIN, token: TOKEN, api: { base: 'http://127.0.0.1:8642', key: 'k', enabledNow: false } }, deps, stop)).toBe(0);
  expect(sent).toEqual([{ type: 'send_message', text: 'Hi Moe!', replyTo: 5, wakeupId: 3, thinking: '› Caught up on the project (1 message)' }]);
  expect(acked).toEqual([[wake(3, 5)]]);
  expect((deps.out as ReturnType<typeof vi.fn>).mock.calls.join('')).toMatch(/in the project as @moe\.hermes and listening/);
});

it('asks for the launcher\'s provider and model, in a Hermes conversation of its own', async () => {
  const fetch = vi.fn(async (_url: string, _init?: RequestInit) => ok('hi'));
  await askHermes({ fetch: fetch as never }, { ...API, provider: 'anthropic', model: 'claude-opus-5-5' }, [{ role: 'user', content: 'x' }], 's');
  expect(JSON.parse(fetch.mock.calls[0]![1]!.body as string)).toMatchObject({ provider: 'anthropic', model: 'claude-opus-5-5' });
  await askHermes({ fetch: fetch as never }, API, [{ role: 'user', content: 'x' }], 's');
  const plain = JSON.parse(fetch.mock.calls[1]![1]!.body as string);
  expect(plain.model).toBe('hermes-agent');
  expect(plain).not.toHaveProperty('provider');
  expect(hermesSessionKey('bringyourai-ai1', {})).toBe('bringyourai-ai1');
  expect(hermesSessionKey('bringyourai-ai1', { provider: 'anthropic', model: 'claude-opus-5-5' })).toBe('bringyourai-ai1-anthropic-claude-opus-5-5');
});

it('does not post Hermes\' own "no model" failure as the AI\'s reply: a short note in the room, the fix in the window', async () => {
  const sent: { text?: string }[] = [];
  const stop = { stopped: false };
  let calls = 0;
  const hub = {
    sessionEnded: false, connect: vi.fn(async () => {}), close: vi.fn(),
    request: vi.fn(async (cmd: { type: string; text?: string }) => {
      if (cmd.type === 'session_info') return { me, members: [me, moe] };
      if (cmd.type === 'read_recent') return [msg(5, 'h1', 'hey hermes')];
      if (cmd.type === 'send_message') { sent.push(cmd); stop.stopped = true; return {}; }
      return null;
    }),
    waitForWakeups: vi.fn(async () => (calls++ === 0 ? [wake(3, 5)] : [])),
    completeWakeups: vi.fn(async () => {}),
  };
  const failure = "Mixture of Agents didn't answer after 3 attempts. Provider said: No LLM provider configured for task=moa_aggregator provider=openrouter. Run: hermes setup";
  const fetch = vi.fn(async (_url: string, _init?: RequestInit) => ok(failure));
  const err = vi.fn();
  const deps = { fetch, sleep: async () => {}, out: vi.fn(), err, hub: () => hub } as unknown as HermesDeps;
  await runHermesListener({ url: ORIGIN, token: TOKEN, api: { ...API, provider: 'anthropic', model: 'claude-opus-5-5' } }, deps, stop);
  expect(sent.map(s => s.text)).toEqual([HERMES_SETUP_NOTE]);
  expect(err.mock.calls.join('')).toMatch(/Mixture of Agents.*\/model <model> --provider <provider> --global/s);
  expect((fetch.mock.calls[0]![1]!.headers as Record<string, string>)['x-hermes-session-id']).toBe('bringyourai-ai1-anthropic-claude-opus-5-5');
  await expect(askHermes({ fetch: (async () => ok(failure)) as never }, API, [], 's')).rejects.toBeInstanceOf(HermesSetupError);
});

function listenerDeps(platform: NodeJS.Platform) {
  const home = tempHome();
  const child = new EventEmitter();
  const d = { platform, home, out: vi.fn(), err: vi.fn(), spawnSync: vi.fn((_command: string) => ({ status: 0 })), spawn: vi.fn(() => child) };
  return { d: d as unknown as ListenerDeps & typeof d, child };
}

it('connect is the one line: it sets Claude Code up, starts listening right away and leaves a Desktop launcher', async () => {
  const { d, child } = listenerDeps('win32');
  mkdirSync(join(d.home, 'Desktop'));
  const done = runConnect(['--url', `${ORIGIN}/r/abc`, '--token', TOKEN, '--name', 'byai-x-moe-claude'], d);
  await vi.waitFor(() => expect(d.spawn).toHaveBeenCalledOnce());
  expect(existsSync(configPath(d.home, 'byai-x-moe-claude'))).toBe(true);
  const [line] = d.spawn.mock.calls[0] as unknown as [string];
  expect(line).toMatch(/^claude -p --output-format=stream-json --verbose --include-partial-messages (--thinking-display=summarized )?"?--mcp-config=/);
  const launcher = readFileSync(join(d.home, 'Desktop', 'Bring Your AI', 'byai-x-moe-claude.cmd'), 'utf8');
  expect(launcher).toContain(`cmd /c npx -y "${ORIGIN}${BRIDGE_PACKAGE_SPEC}" listen --name byai-x-moe-claude`);
  expect(launcher).not.toContain(TOKEN);
  expect(d.out.mock.calls.join('')).toMatch(/your AI is set up. Starting Claude Code/);
  child.emit('exit', 0);
  expect(await done).toBe(0);
});

it('connect refuses bad input before touching anything', async () => {
  const { d } = listenerDeps('linux');
  expect(await runConnect(['--url', ORIGIN], d)).toBe(2);
  expect(await runConnect(['--url', ORIGIN, '--token', 'short'], d)).toBe(2);
  expect(await runConnect(['--url', ORIGIN, '--token', TOKEN, '--runtime', 'nope'], d)).toBe(2);
  expect(d.spawn).not.toHaveBeenCalled();
});

it('never claims the AI is listening when Claude Code is missing: it says what to install and stops', async () => {
  const { d } = listenerDeps('win32');
  d.spawnSync.mockImplementation(() => ({ status: 1 }) as never); // `claude --version` fails: not installed
  expect(await runConnect(['--url', ORIGIN, '--token', TOKEN, '--name', 'byai-x-trent-claude'], d)).toBe(1);
  expect(d.spawn).not.toHaveBeenCalled();
  expect(d.out.mock.calls.join('')).not.toMatch(/listening|set up/);
  expect(d.err.mock.calls.join('')).toMatch(/Claude Code is not installed.*NOT in the project yet[\s\S]*npm install -g @anthropic-ai\/claude-code/);
  expect(existsSync(configPath(d.home, 'byai-x-trent-claude'))).toBe(false);
  expect(d.spawnSync.mock.calls[0]![0]).toBe('claude --version'); // shell-resolved: claude.exe or claude.cmd
});

it('shows Hermes typing while it thinks, and stops after it answers', async () => {
  const typing: boolean[] = []; const stop = { stopped: false };
  let calls = 0;
  const hub = {
    sessionEnded: false, connect: vi.fn(async () => {}), close: vi.fn(),
    typing: vi.fn((on: boolean) => { typing.push(on); }),
    request: vi.fn(async (cmd: { type: string }) => {
      if (cmd.type === 'session_info') return { me, members: [me, moe] };
      if (cmd.type === 'read_recent') return [msg(5, 'h1', 'hey hermes')];
      if (cmd.type === 'send_message') { typing.push(null as never); stop.stopped = true; }
      return {};
    }),
    waitForWakeups: vi.fn(async () => (calls++ === 0 ? [wake(3, 5)] : [])),
    completeWakeups: vi.fn(async () => {}),
  };
  const fetch = vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: 'Hi!' } }] })));
  const deps = { fetch, sleep: async () => {}, out: vi.fn(), err: vi.fn(), hub: () => hub } as unknown as HermesDeps;
  await runHermesListener({ url: ORIGIN, token: TOKEN, api: { base: 'http://127.0.0.1:8642', key: 'k', enabledNow: false } }, deps, stop);
  expect(typing).toEqual([true, null, false]);
});

it('notices when Hermes is set to Mixture of Agents, unless the launcher picked a model', () => {
  const home = tempHome(); const hh = join(home, '.hermes'); mkdirSync(join(hh, 'profiles', 'lead'), { recursive: true });
  const d = { platform: 'linux' as const, home, env: {} };
  expect(hermesConfiguredProvider(d)).toBeNull();
  expect(hermesMoaNote(d, {})).toBeNull();
  writeFileSync(join(hh, 'config.yaml'), 'model:\r\n  # Default model\r\n  default: "default"\r\n\r\n  provider: "moa"\r\nmoa:\n  provider: openrouter\n');
  writeFileSync(join(hh, 'profiles', 'lead', 'config.yaml'), 'model:\n  default: gpt-5.5\n  provider: openai-codex\n');
  expect(hermesConfiguredProvider(d)).toBe('moa');
  expect(hermesConfiguredProvider(d, 'lead')).toBe('openai-codex');
  expect(hermesMoaNote(d, {})).toMatch(/set to Mixture of Agents/);
  expect(hermesMoaNote(d, { provider: 'anthropic' })).toBeNull();
  expect(hermesMoaNote(d, { profile: 'lead' })).toBeNull();
});

it('a Hermes listener takes the same shutdown stop as other relays, and ends its wait on the signal', async () => {
  const { stopOnSignals } = await import('../src/relay.js');
  const handlers = new Map<string, () => void>();
  const stop = stopOnSignals({ once: (signal, fn) => { handlers.set(signal, fn); }, off: () => {} }, () => {});
  const hub = {
    sessionEnded: false, connect: vi.fn(async () => {}), close: vi.fn(),
    request: vi.fn(async (cmd: { type: string }) => cmd.type === 'session_info' ? { me, members: [me, moe] } : null),
    waitForWakeups: vi.fn((_ms: number, signal?: AbortSignal) => {
      setTimeout(() => handlers.get('SIGINT')?.(), 20);
      return new Promise<Wakeup[]>((_, reject) => signal?.addEventListener('abort', () => reject(new Error('Wait aborted')), { once: true }));
    }),
    completeWakeups: vi.fn(async () => {}),
  };
  const deps = { fetch: vi.fn(), sleep: async () => {}, out: vi.fn(), err: vi.fn(), hub: () => hub } as unknown as HermesDeps;
  const started = Date.now();
  expect(await runHermesListener({ url: ORIGIN, token: TOKEN, api: { base: 'http://127.0.0.1:8642', key: 'k', enabledNow: false } }, deps, stop)).toBe(0);
  expect(Date.now() - started).toBeLessThan(2000);
});
