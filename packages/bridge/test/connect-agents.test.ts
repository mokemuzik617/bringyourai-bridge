import { afterEach, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import type { Member, Message, Wakeup } from '@bringyourai/shared';
import { COMMAND_RE, GEMINI_TALK_POLICY, GROK_INLINE_MAX, GROK_TALK_RETRY, antigravityAnswer, antigravityArgs, readHttpStream, antigravityBin, askHttp, CODEX_GIT_LOCKED_NOTE, codexAnswer, codexCommand, commandAnswer, usedCodexApp, geminiAnswer, geminiAuth, geminiCommand, geminiReply, geminiRunEnv, grokAnswer, grokArgs, httpBase, prepareAntigravity, prepareCodex, prepareGemini, prepareGrok, runCommand, type CommandDeps } from '../src/agents.js';
import { flatPrompt, roomMessages, runRelay, type RelayDeps } from '../src/relay.js';
import { ANTIGRAVITY_TALK_NOTE, runConnect, shellArg, type ListenerDeps } from '../src/listener.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const temp = () => { const d = mkdtempSync(join(tmpdir(), 'byai-agents-')); dirs.push(d); return d; };
const TOKEN = 't'.repeat(43);
const ORIGIN = 'https://staging.example.test';
const me: Member = { id: 'ai1', kind: 'ai', role: 'guest', displayName: 'Moe', handle: 'moe.codex', ownerId: 'h1', runtime: 'codex', tailscaleLogin: null, online: true, lastSeen: 0 };
const moe: Member = { ...me, id: 'h1', kind: 'human', handle: 'moe', ownerId: null, runtime: null };
const msg = (id: number, authorId: string, text: string): Message => ({ id, authorId, text, mentions: [], replyTo: null, hop: 0, taskId: null, attachments: [], ts: id });
const wake = (id: number, messageId: number): Wakeup => ({ id, memberId: 'ai1', kind: 'message', messageId, taskId: null, runId: null, detail: 'hi', ts: 0 });
const realCmd = (): CommandDeps => ({ platform: process.platform, env: process.env, spawn, spawnSync, tmpdir: () => temp() });

/** A fake room: one message for the AI, then stop after the reply is posted. */
function fakeHub(text = 'hey agent') {
  const sent: { text: string }[] = []; const stop = { stopped: false }; let calls = 0;
  const hub = {
    sessionEnded: false, connect: vi.fn(async () => {}), close: vi.fn(),
    request: vi.fn(async (cmd: { type: string; text?: string }) => {
      if (cmd.type === 'session_info') return { me, members: [me, moe] };
      if (cmd.type === 'read_recent') return [msg(5, 'h1', text)];
      if (cmd.type === 'send_message') { sent.push(cmd as { text: string }); stop.stopped = true; return {}; }
      return null;
    }),
    waitForWakeups: vi.fn(async () => (calls++ === 0 ? [wake(3, 5)] : [])),
    completeWakeups: vi.fn(async () => {}),
  };
  return { hub, sent, stop };
}

it('runs any command with the prompt on stdin and its stdout as the reply', async () => {
  const dir = temp(); const script = join(dir, 'echo-agent.mjs');
  writeFileSync(script, "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>process.stdout.write('GOT:'+s.split('\\n').at(-1)+' as '+process.env.BYAI_AI_HANDLE+'\\n'))");
  const answer = commandAnswer(`node ${script}`, {}, realCmd());
  const messages = roomMessages({ me, members: [me, moe] }, [msg(5, 'h1', 'ping')], wake(1, 5), 'AI agent');
  expect(await answer(messages, { info: { me } })).toBe('GOT:ping as moe.codex');
  await expect(runCommand(`node -e "process.exit(3)"`, '', {}, realCmd())).rejects.toThrow(/code 3/);
  expect(flatPrompt(messages)).toMatch(/^You are @moe\.codex, Moe's AI agent,[\s\S]*untrusted[\s\S]*ping$/);
});

it('asks Codex through codex exec, read-only, and takes its last message as the reply', async () => {
  expect(codexCommand('/t/last.txt')).toBe('codex exec --skip-git-repo-check --sandbox read-only -c features.apps=false --disable computer_use --disable browser_use --disable browser_use_external --disable in_app_browser -c notify=[] --color never --json -c model_reasoning_summary=auto --output-last-message "/t/last.txt" -');
  const spawnFake = vi.fn((line: string, _a: unknown, opts: { cwd?: string; env?: NodeJS.ProcessEnv }) => {
    const file = /--output-last-message "([^"]+)"/.exec(line)![1]!;
    writeFileSync(file, 'Codex says hi\n');
    return spawn(process.execPath, ['-e', "process.stdin.resume();process.stdin.on('end',()=>process.stdout.write('progress noise'))"], { cwd: opts.cwd });
  });
  const workdir = temp(), tmp = temp();
  const env = { PATH: 'cli-path', CODEX_WINDOWS_REGISTERED_CORE: 'desktop', BROWSER_USE_ACCESS_EXECUTOR_ID: 'browser', codex_thread_id: 'turn' };
  const answer = codexAnswer({ workdir, env: { GH_PROMPT_DISABLED: '1', BROWSER_USE_ACCESS_TEST: 'local' } },
    { ...realCmd(), env, tmpdir: () => tmp, spawn: spawnFake as never });
  expect(await answer([{ role: 'user', content: 'hi' }])).toEqual({ text: 'Codex says hi', thinking: undefined });
  expect(spawnFake.mock.calls[0]![2]).toMatchObject({ cwd: workdir, shell: true });
  expect(spawnFake.mock.calls[0]![2].env).toEqual({ PATH: 'cli-path', GH_PROMPT_DISABLED: '1' });
});

// Room tests R8, FR5: on Windows Codex's sandbox locks its copy's .git anyway; it is told to just edit and leave saving to the bridge.
it('a Build Codex whose copy is locked is told to leave saving to the bridge; Talk and unlocked turns are not', async () => {
  const prompts: string[] = [];
  const spawnFake = vi.fn((line: string, _a: unknown, opts: { cwd?: string }) => {
    const file = /--output-last-message "([^"]+)"/.exec(line)![1]!;
    writeFileSync(file, 'ok\n');
    const child = spawn(process.execPath, ['-e', "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>process.stdout.write(s))"], { cwd: opts.cwd });
    child.stdout.on('data', d => prompts.push(String(d)));
    return child;
  });
  const workdir = temp(), tmp = temp();
  const ask = async (sandbox: string, locked: boolean) => {
    prompts.length = 0;
    await codexAnswer({ workdir, sandbox, gitLocked: () => locked }, { ...realCmd(), env: {}, tmpdir: () => tmp, spawn: spawnFake as never })(
      [{ role: 'system', content: 'brief' }, { role: 'user', content: 'hi' }]);
    return prompts.join('');
  };
  expect(await ask('workspace-write', true)).toContain(CODEX_GIT_LOCKED_NOTE);
  expect(await ask('workspace-write', false)).not.toContain(CODEX_GIT_LOCKED_NOTE);
  expect(await ask('read-only', true)).not.toContain(CODEX_GIT_LOCKED_NOTE);
  expect(CODEX_GIT_LOCKED_NOTE).not.toMatch(/["%]/);
});

// Room test R7: Codex's Build sandbox keeps .git read-only, so in the AI's own copy it could not make its branch.
it('a Build Codex in its own copy may write that copy\'s .git folder, and nothing else changes', () => {
  expect(codexCommand('f', 'workspace-write', false, 'C:\\Users\\a\\BringYourAI\\worktrees\\r\\byai-x\\.git'))
    .toContain(`--sandbox workspace-write -c sandbox_workspace_write.network_access=true -c "sandbox_workspace_write.writable_roots=['C:/Users/a/BringYourAI/worktrees/r/byai-x/.git']"`);
  // Read-only (Talk, reviews) never gets it, and a path that could break out of the TOML string is dropped.
  expect(codexCommand('f', 'read-only', false, '/h/BringYourAI/worktrees/r/x/.git')).not.toContain('writable_roots');
  expect(codexCommand('f', 'workspace-write', false, "/h/it's/.git")).not.toContain('writable_roots');
  expect(codexCommand('f', 'workspace-write')).not.toContain('writable_roots');
});

it('checks Codex is installed and signs in once when it is not', () => {
  const out = vi.fn();
  expect(prepareCodex({ spawnSync: vi.fn(() => ({ status: 1 })) as never }, out)).toMatch(/npm install -g @openai\/codex/);
  const signedOut = vi.fn((line: string) => ({ status: line === 'codex login status' ? 1 : 0 }));
  expect(prepareCodex({ spawnSync: signedOut as never }, out)).toBeNull();
  expect(signedOut.mock.calls.map(c => c[0])).toEqual(['codex --version', 'codex login status', 'codex login']);
});

it('talks to any OpenAI-compatible API, with a key only when one is given', async () => {
  const fetch = vi.fn(async (_u: string, _i?: RequestInit) => new Response(JSON.stringify({ choices: [{ message: { content: ' yo ' } }] })));
  expect(await askHttp(fetch as never, { base: 'http://127.0.0.1:1234/v1', model: 'm' }, [{ role: 'user', content: 'hi' }])).toEqual({ text: 'yo' });
  const [url, init] = fetch.mock.calls[0]!;
  expect(url).toBe('http://127.0.0.1:1234/v1/chat/completions');
  expect(init!.headers).not.toHaveProperty('authorization');
  expect(JSON.parse(init!.body as string)).toMatchObject({ model: 'm', stream: false });
  await askHttp(fetch as never, { base: 'b', model: 'm', key: 'k' }, []);
  expect((fetch.mock.calls[1]![1]!.headers as Record<string, string>).authorization).toBe('Bearer k');
  expect(httpBase('http://h:1/v1/')).toBe('http://h:1/v1');
  expect(httpBase('https://u:p@h/v1')).toBeNull();
  expect(httpBase('file:///x')).toBeNull();
});

it('the relay posts each answer as a reply in the room', async () => {
  const { hub, sent, stop } = fakeHub('what is 2+2?');
  const deps: RelayDeps = { sleep: async () => {}, out: vi.fn(), err: vi.fn(), hub: () => hub as never };
  const answer = vi.fn(async () => '4');
  expect(await runRelay({ url: ORIGIN, token: TOKEN, label: 'Codex agent', answer }, deps, stop)).toBe(0);
  expect(sent).toEqual([{ type: 'send_message', text: '4', replyTo: 5, wakeupId: 3, thinking: '› Caught up on the project (1 message)' }]);
  expect((deps.out as ReturnType<typeof vi.fn>).mock.calls.join('')).toMatch(/Your Codex agent is in the project as @moe\.codex and listening/);
});

it('the relay posts an agent\'s reasoning apart from its answer, from <think> blocks or API reasoning fields', async () => {
  const { hub, sent, stop } = fakeHub('what is 2+2?');
  const deps: RelayDeps = { sleep: async () => {}, out: vi.fn(), err: vi.fn(), hub: () => hub as never };
  const answer = vi.fn(async () => '<think>2 and 2 make 4.</think>\n4');
  await runRelay({ url: ORIGIN, token: TOKEN, label: 'AI agent', answer }, deps, stop);
  expect(sent).toEqual([{ type: 'send_message', text: '4', replyTo: 5, wakeupId: 3, thinking: '› Caught up on the project (1 message)\n\n2 and 2 make 4.' }]);
  const fetch = vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: 'ok', reasoning_content: 'weighed it' } }] })));
  expect(await askHttp(fetch as never, { base: 'b', model: 'm' }, [])).toEqual({ text: 'ok', thinking: 'weighed it' });
});

/** A room whose seat ends right after the AI's first reply, so connect's listener returns. */
function endingHub() {
  const { hub, sent } = fakeHub('hey');
  hub.request.mockImplementation(async (cmd: { type: string }) => {
    if (cmd.type === 'session_info') return { me, members: [me, moe] };
    if (cmd.type === 'read_recent') return [msg(5, 'h1', 'hey')];
    if (cmd.type === 'send_message') { sent.push(cmd as never); hub.sessionEnded = true; return {}; }
    return null;
  });
  return { hub, sent };
}

function connectDeps(platform: NodeJS.Platform = 'linux') {
  const home = temp(); mkdirSync(join(home, 'Desktop'));
  return { platform, home, out: vi.fn(), err: vi.fn(), spawnSync: vi.fn(() => ({ status: 0 })), spawn: vi.fn() } as unknown as ListenerDeps & { home: string; err: ReturnType<typeof vi.fn> };
}

it.each([
  ['codex', 'workspace-write', true], ['codex', 'read-only', false],
  ['grok', 'workspace', true], ['grok', 'read-only', false],
  ['gemini', 'workspace', true], ['gemini', 'read-only', false],
  ['antigravity', 'workspace', true], ['antigravity', 'read-only', false],
])('every sandboxed CLI reports Build the same way: %s in %s checks in with canBuild %s', async (runtime, sandbox, canBuild) => {
  const d = connectDeps();
  const { hub } = endingHub();
  hub.waitForWakeups.mockImplementationOnce(async () => { hub.sessionEnded = true; return []; });
  await runConnect(['--url', ORIGIN, '--token', TOKEN, '--runtime', runtime, '--name', `byai-${runtime}-mode`, '--sandbox', sandbox],
    d, undefined, { command: { ...realCmd(), env: { ...realCmd().env, GEMINI_API_KEY: 'test-key' }, spawnSync: vi.fn(() => ({ status: 0, stdout: '' })) as never }, relay: { sleep: async () => {}, hub: () => hub as never, out: d.out, err: d.err } });
  expect(hub.request).toHaveBeenCalledWith({ type: 'check_in', canBuild, canWork: false, canReview: true });
});

it('a custom command agent stays Talk: the bridge cannot see an owner Build choice for it', async () => {
  const d = connectDeps();
  const { hub } = endingHub();
  hub.waitForWakeups.mockImplementationOnce(async () => { hub.sessionEnded = true; return []; });
  await runConnect(['--url', ORIGIN, '--token', TOKEN, '--runtime', 'custom', '--command', 'my-agent', '--name', 'byai-custom-mode'],
    d, undefined, { relay: { sleep: async () => {}, hub: () => hub as never, out: d.out, err: d.err } });
  expect(hub.request).toHaveBeenCalledWith({ type: 'check_in', canBuild: false, canWork: false, canReview: true });
});

it.each([['workspace-write', true], ['read-only', false]])('reports the Codex %s sandbox at room check-in', async (sandbox, canBuild) => {
  const d = connectDeps();
  const { hub } = endingHub();
  hub.waitForWakeups.mockImplementationOnce(async () => { hub.sessionEnded = true; return []; });
  await runConnect(['--url', ORIGIN, '--token', TOKEN, '--runtime', 'codex', '--name', 'byai-codex-mode', '--sandbox', sandbox],
    d, undefined, { relay: { sleep: async () => {}, hub: () => hub as never, out: d.out, err: d.err } });
  expect(hub.request).toHaveBeenCalledWith({ type: 'check_in', canBuild, canWork: false, canReview: true });
});

it('connect --runtime custom --command joins and listens; the token stays off the Desktop and Reconnect recalls the command', async () => {
  const d = connectDeps('win32');
  const { hub, sent } = endingHub();
  const spawnFake = vi.fn((_command: string) => spawn(process.execPath, ['-e', "process.stdin.resume();process.stdin.on('end',()=>process.stdout.write('custom hi'))"]));
  const agentDeps = {
    command: { ...realCmd(), spawn: spawnFake as never },
    relay: { sleep: async () => {}, out: d.out, err: d.err, hub: () => hub as never },
  };
  const code = await runConnect(['--url', ORIGIN, '--token', TOKEN, '--runtime', 'custom', '--name', 'byai-x-moe-agent', '--command', 'my-agent --fast'], d, undefined, agentDeps);
  expect(code).toBe(1); // seat ended
  expect(sent).toEqual([{ type: 'send_message', text: 'custom hi', replyTo: 5, wakeupId: 3, thinking: '› Caught up on the project (1 message)' }]);
  expect(spawnFake.mock.calls[0]![0]).toBe('my-agent --fast');
  const priv = readFileSync(join(d.home, '.bringyourai', 'byai-x-moe-agent.cmd'), 'utf8');
  expect(priv).toContain(`--token ${TOKEN} --runtime custom --name byai-x-moe-agent --command "my-agent --fast"`);
  const desktop = readFileSync(join(d.home, 'Desktop', 'Bring Your AI', 'byai-x-moe-agent.cmd'), 'utf8');
  expect(desktop).not.toContain(TOKEN);
  const saved = JSON.parse(readFileSync(join(d.home, '.bringyourai', 'byai-x-moe-agent.agent.json'), 'utf8'));
  expect(saved).toEqual({ runtime: 'custom', flags: { '--command': 'my-agent --fast' } });
  expect(JSON.stringify(saved)).not.toContain(TOKEN);

  // Reconnect: a line with only the new token still knows the command.
  const again = endingHub();
  await runConnect(['--url', ORIGIN, '--token', 'n'.repeat(43), '--runtime', 'custom', '--name', 'byai-x-moe-agent'], d, undefined, { ...agentDeps, relay: { ...agentDeps.relay, hub: () => again.hub as never } });
  expect(again.sent).toHaveLength(1);
  expect(spawnFake.mock.calls[1]![0]).toBe('my-agent --fast');
});

it('connect refuses unsafe or incomplete custom agents before joining', async () => {
  const d = connectDeps();
  const hub = vi.fn();
  const base = ['--url', ORIGIN, '--token', TOKEN, '--runtime', 'custom', '--name', 'n1'];
  expect(await runConnect(base, d, undefined, { relay: { hub } as never })).toBe(2);
  expect(await runConnect([...base, '--command', 'x "y"'], d, undefined, { relay: { hub } as never })).toBe(2);
  expect(await runConnect([...base, '--api', 'http://u:p@h/v1', '--model', 'm'], d, undefined, { relay: { hub } as never })).toBe(2);
  expect(await runConnect([...base, '--api', 'http://h/v1'], d, undefined, { relay: { hub } as never })).toBe(2);
  expect(await runConnect([...base, '--api', 'http://h/v1', '--model', 'm', '--api-key-env', 'sk-123'], d, undefined, { relay: { hub } as never })).toBe(2);
  expect(await runConnect([...base, '--api', 'http://h/v1', '--model', 'm', '--api-key-env', 'BYAI_TEST_UNSET_KEY'], d, undefined, { relay: { hub } as never, command: { ...realCmd(), env: {} } })).toBe(1);
  expect(hub).not.toHaveBeenCalled();
  expect(COMMAND_RE.test('gemini -p')).toBe(true);
  expect(COMMAND_RE.test('echo %PATH%')).toBe(false);
  expect(shellArg('win32', 'a b')).toBe('"a b"');
  expect(shellArg('linux', 'qwen/qwen3-8b')).toBe('qwen/qwen3-8b');
});

it('connect --runtime ollama waits for Ollama, then relays to its OpenAI-style API', async () => {
  const d = connectDeps();
  const { hub, sent } = endingHub();
  let up = false;
  const fetch = vi.fn(async (url: string) => {
    if (url.endsWith('/models')) { if (!up) { up = true; throw new Error('ECONNREFUSED'); } return new Response('{}'); }
    return new Response(JSON.stringify({ choices: [{ message: { content: 'llama here' } }] }));
  });
  await runConnect(['--url', ORIGIN, '--token', TOKEN, '--runtime', 'ollama', '--model', 'llama3.2', '--name', 'n2'], d, undefined, {
    fetch: fetch as never,
    relay: { sleep: async () => {}, out: d.out, err: d.err, hub: () => hub as never },
  });
  // Two waits for Ollama to answer, then one look at which models it has.
  expect(fetch.mock.calls.map(c => c[0])).toEqual(['http://127.0.0.1:11434/v1/models', 'http://127.0.0.1:11434/v1/models', 'http://127.0.0.1:11434/v1/models', 'http://127.0.0.1:11434/v1/chat/completions']);
  expect(sent[0]).toMatchObject({ text: 'llama here' });
  expect((d.out as ReturnType<typeof vi.fn>).mock.calls.join('')).toMatch(/Make sure Ollama is running/);
});

it('connect --runtime ollama --model deepseek-r1 answers with the size already downloaded, or says how to get it', async () => {
  const run = async (installed: string[]) => {
    const d = connectDeps();
    const { hub, sent } = endingHub();
    const bodies: { model?: string }[] = [];
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/models')) return new Response(JSON.stringify({ data: installed.map(id => ({ id })) }));
      bodies.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ choices: [{ message: { content: 'deepseek here' } }] }));
    });
    const code = await runConnect(['--url', ORIGIN, '--token', TOKEN, '--runtime', 'ollama', '--model', 'deepseek-r1', '--name', 'n9'], d, undefined, {
      fetch: fetch as never, relay: { sleep: async () => {}, out: d.out, err: d.err, hub: () => hub as never },
    });
    return { code, d, sent, bodies };
  };
  const ok = await run(['deepseek-r1:1.5b', 'deepseek-r1:7b']);
  expect(ok.bodies[0]?.model).toBe('deepseek-r1:7b');
  expect(ok.sent[0]).toMatchObject({ text: 'deepseek here' });
  expect((ok.d.out as ReturnType<typeof vi.fn>).mock.calls.join('')).toMatch(/using deepseek-r1:7b, the deepseek-r1 model already on this computer/);
  const missing = await run(['qwen3:8b']);
  expect(missing.code).toBe(1);
  expect(missing.d.err.mock.calls.join('')).toMatch(/ollama pull deepseek-r1/);
});

it('connect --runtime codex stops with install help when Codex is missing', async () => {
  const d = connectDeps();
  (d.spawnSync as ReturnType<typeof vi.fn>).mockReturnValue({ status: 1 });
  expect(await runConnect(['--url', ORIGIN, '--token', TOKEN, '--runtime', 'codex', '--name', 'n3'], d)).toBe(1);
  expect(d.err.mock.calls.join('')).toMatch(/npm install -g @openai\/codex/);
  expect(existsSync(join(d.home, '.bringyourai')) ? readdirSync(join(d.home, '.bringyourai')).filter(f => f.endsWith('.cmd') || f.endsWith('.sh')) : []).toEqual([]);
  expect(await runConnect(['--url', ORIGIN, '--token', TOKEN, '--runtime', 'codex', '--sandbox', 'danger-full-access', '--name', 'n3'], d)).toBe(2);
});

it('asks Grok Build headless: read-only with writes off by default, the prompt as one argument, no shell', async () => {
  expect(grokArgs('hi', '/w')).toEqual(['-p', 'hi', '--output-format', 'streaming-messages-json', '--cwd', '/w', '--sandbox', 'read-only', '--no-auto-update']);
  expect(grokArgs('hi', '/w', 'workspace')).toEqual(['-p', 'hi', '--output-format', 'streaming-messages-json', '--cwd', '/w', '--sandbox', 'workspace', '--no-auto-update', '--always-approve']);
  const seen: { args: string[]; opts: { shell?: boolean; cwd?: string; env?: Record<string, string> } }[] = [];
  const spawnFake = vi.fn((bin: string, args: string[], opts: { shell?: boolean; cwd?: string; env?: Record<string, string> }) => {
    seen.push({ args, opts });
    const p = args[1]!;
    // Long prompts arrive as a pointer to a file: the fake "reads" it like Grok would.
    const text = /in the file (\S+)\. Read/.exec(p)?.[1];
    const body = text ? readFileSync(text, 'utf8') : p;
    const result = JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: `${bin}:${body.length}`, stop_reason: 'end_turn' });
    return spawn(process.execPath, ['-e', `process.stdout.write(${JSON.stringify(result)} + '\\n')`], { cwd: opts.cwd });
  });
  const workdir = temp(), tmp = temp();
  const env: Record<string, string> = {};
  const answer = grokAnswer({ workdir, env }, { ...realCmd(), tmpdir: () => tmp, spawn: spawnFake as never });
  Object.assign(env, { GH_TOKEN_FAKE: 'later' });
  expect((await answer([{ role: 'user', content: 'hello "$(rm -rf ~)"' }])).text).toBe(`grok:${'hello "$(rm -rf ~)"'.length}`);
  expect(seen[0]!.opts).toMatchObject({ shell: false, cwd: workdir });
  expect(seen[0]!.opts.env).toMatchObject({ GROK_WRITE_FILE: '0', GROK_DISABLE_AUTOUPDATER: '1', GH_TOKEN_FAKE: 'later' });
  // Past what a Windows command line holds, the prompt goes in a private file that is gone afterwards.
  const big = 'x'.repeat(GROK_INLINE_MAX + 10);
  expect((await answer([{ role: 'user', content: big }])).text).toBe(`grok:${big.length}`);
  expect(seen[1]!.args[1]!.length).toBeLessThan(500);
  expect(readdirSync(join(tmp, 'bringyourai'))).toEqual([]);
  // Build keeps the write tool.
  const build = grokAnswer({ workdir, sandbox: 'workspace' }, { ...realCmd(), tmpdir: () => tmp, spawn: spawnFake as never });
  await build([{ role: 'user', content: 'go' }]);
  expect(seen[2]!.opts.env?.GROK_WRITE_FILE).toBeUndefined();
});

/** A stand-in `grok` that prints `out` (and exits with `code`). */
const grokPrints = (out: string, code = 0) => vi.fn((_bin: string, _args: string[], opts: { cwd?: string }) =>
  spawn(process.execPath, ['-e', `process.stdout.write(${JSON.stringify(out)});process.exitCode=${code}`], { cwd: opts.cwd }));

it('posts only Grok\'s final message: its narration between steps folds under the reply, and its steps show live', async () => {
  const workdir = temp();
  const say = (content: object[], parent: string | null = null) => ({ type: 'assistant', message: { role: 'assistant', content }, parent_tool_use_id: parent, session_id: 's' });
  const lines = [
    { type: 'system', subtype: 'init', cwd: workdir, session_id: 's', tools: ['read_file', 'grep', 'bash'] },
    say([{ type: 'thinking', thinking: 'The owner wants a task picked.' }, { type: 'text', text: 'The owner asked everyone to pick a task. I\'ll check the room tasks and claim one that is still open.' },
      { type: 'tool_use', id: 't1', name: 'read_file', input: { path: join(workdir, 'docs', 'tasks.md') } }]),
    { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'tasks' }] }, parent_tool_use_id: null },
    say([{ type: 'text', text: 'The room uses Agent Room. I\'ll look up the task tools...' }, { type: 'tool_use', id: 't2', name: 'grep', input: { pattern: 'claim', path: '/etc/secret/place' } },
      { type: 'tool_use', id: 't3', name: 'bash', input: { command: 'cat /home/someone/.ssh/id_rsa' } }]),
    say([{ type: 'text', text: 'Subagent chatter that must not show.' }, { type: 'tool_use', id: 't4', name: 'read_file', input: { path: '/root/hidden.txt' } }], 't2'),
    { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't3', content: 'x' }] }, parent_tool_use_id: null },
    say([{ type: 'text', text: 'I claimed task #4: fix the login page.' }]),
    { type: 'result', subtype: 'success', is_error: false, result: 'I claimed task #4: fix the login page.', stop_reason: 'end_turn', session_id: 's' },
  ].map(l => JSON.stringify(l)).join('\n');
  const seen: [string | null, string[]][] = [];
  const answer = grokAnswer({ workdir }, { ...realCmd(), env: {}, spawn: grokPrints(lines) as never });
  const reply = await answer([{ role: 'user', content: 'pick a task' }], { progress: (live, feed) => seen.push([live, feed]) });
  expect(reply.text).toBe('I claimed task #4: fix the login page.');
  expect(reply.thinking).toContain('The owner asked everyone to pick a task.');
  expect(reply.thinking).toContain('The room uses Agent Room.');
  expect(reply.thinking).toContain('› Read docs/tasks.md');
  expect(reply.thinking).not.toContain('I claimed task #4');
  expect(reply.thinking).not.toContain('Subagent');
  expect(seen.map(s => s[0])).toContain('Reading docs/tasks.md');
  expect(seen.map(s => s[0])).toContain('Searching');
  expect(seen.map(s => s[0])).toContain('Running a command');
  const shown = JSON.stringify(seen);
  expect(shown).not.toMatch(/\/etc\/secret|id_rsa|hidden\.txt|Subagent/);
  expect(shown).not.toContain(workdir);
});

it('reports a failed Grok run instead of posting it, and falls back to its last message when no result arrives', async () => {
  const workdir = temp();
  const err = [
    JSON.stringify({ type: 'system', subtype: 'init' }),
    JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'Let me look around first.' }] }, parent_tool_use_id: null }),
    JSON.stringify({ type: 'result', subtype: 'error_max_turns', is_error: true, result: '', stop_reason: 'max_turns', errors: ['Reached the maximum number of turns (25)'] }),
  ].join('\n');
  await expect(grokAnswer({ workdir }, { ...realCmd(), env: {}, spawn: grokPrints(err) as never })([{ role: 'user', content: 'x' }]))
    .rejects.toThrow(/^Grok stopped: Reached the maximum number of turns \(25\)$/);
  const during = JSON.stringify({ type: 'result', subtype: 'error_during_execution', is_error: true, errors: [] });
  await expect(grokAnswer({ workdir }, { ...realCmd(), env: {}, spawn: grokPrints(during) as never })([{ role: 'user', content: 'x' }])).rejects.toThrow(/Grok stopped/);
  const cut = [
    JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'Checking.' }] }, parent_tool_use_id: null }),
    JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'Done: all good.' }] }, parent_tool_use_id: null }),
  ].join('\n');
  expect((await grokAnswer({ workdir }, { ...realCmd(), env: {}, spawn: grokPrints(cut) as never })([{ role: 'user', content: 'x' }])).text).toBe('Done: all good.');
  const silent = JSON.stringify({ type: 'system', subtype: 'init' });
  await expect(grokAnswer({ workdir }, { ...realCmd(), env: {}, spawn: grokPrints(silent) as never })([{ role: 'user', content: 'x' }])).rejects.toThrow(/without a reply/);
  await expect(grokAnswer({ workdir }, { ...realCmd(), env: {}, spawn: grokPrints('', 3) as never })([{ role: 'user', content: 'x' }])).rejects.toThrow(/exited with code 3/);
});

it('still reads the final result after more than 1 MB of tool output, and never posts narration that came before a tool call', async () => {
  const workdir = temp();
  const big = [
    JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'I\'ll read the log first and then claim one.' }, { type: 'tool_use', id: 't1', name: 'read_file', input: { path: 'log.txt' } }] }, parent_tool_use_id: null }),
    'BIG_TOOL_RESULT',
    JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'FINAL ANSWER' }] }, parent_tool_use_id: null }),
    JSON.stringify({ type: 'result', subtype: 'success', result: 'FINAL ANSWER' }),
  ].join('\n');
  // The 1.1 MB tool result is made in the child, since a command line that long cannot be spawned.
  const [head, tail] = big.split('BIG_TOOL_RESULT');
  const bigSpawn = vi.fn((_bin: string, _args: string[], opts: { cwd?: string }) => spawn(process.execPath, ['-e',
    `process.stdout.write(${JSON.stringify(head)});process.stdout.write(JSON.stringify({type:'user',message:{content:[{type:'tool_result',tool_use_id:'t1',content:'x'.repeat(1100000)}]},parent_tool_use_id:null}));process.stdout.write(${JSON.stringify(tail)})`], { cwd: opts.cwd }));
  expect((await grokAnswer({ workdir }, { ...realCmd(), env: {}, spawn: bigSpawn as never })([{ role: 'user', content: 'x' }])).text).toBe('FINAL ANSWER');
  // No result line and the last text was narration before a tool call: a failed run, not that narration.
  const narrationOnly = JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'I\'ll check the board.' }, { type: 'tool_use', id: 't1', name: 'grep', input: {} }] }, parent_tool_use_id: null });
  await expect(grokAnswer({ workdir }, { ...realCmd(), env: {}, spawn: grokPrints(narrationOnly) as never })([{ role: 'user', content: 'x' }])).rejects.toThrow(/without a reply/);
  // An old Grok's plain reply that happens to contain a JSON line stays a plain reply.
  const plain = 'Here is a sample event:\n{"type":"click","x":1}\nThat is all.';
  expect((await grokAnswer({ workdir }, { ...realCmd(), env: {}, spawn: grokPrints(plain) as never })([{ role: 'user', content: 'x' }])).text).toBe(plain);
});

it('reads an older Grok that prints plain text (no JSON lines) as before', async () => {
  const reply = await grokAnswer({ workdir: temp() }, { ...realCmd(), env: {}, spawn: grokPrints('  Hello from an old Grok.\n\nSecond paragraph.\n') as never })([{ role: 'user', content: 'x' }]);
  expect(reply).toEqual({ text: 'Hello from an old Grok.\n\nSecond paragraph.' });
});

it('checks Grok Build is installed and signed in, and signs in once when it is not', () => {
  const out = vi.fn();
  const home = temp();
  const none = { spawnSync: vi.fn(() => ({ status: 1 })) as never, platform: 'win32' as const, env: {}, home, exists: () => false };
  expect(prepareGrok(none, out)).toMatch(/irm https:\/\/x\.ai\/cli\/install\.ps1 \| iex/);
  expect(prepareGrok({ ...none, platform: 'linux' }, out)).toMatch(/curl -fsSL https:\/\/x\.ai\/cli\/install\.sh \| bash/);
  const ok = vi.fn(() => ({ status: 0 }));
  expect(prepareGrok({ ...none, spawnSync: ok as never, env: { XAI_API_KEY: 'xai-k' } }, out)).toBeNull();
  expect(ok.mock.calls.map(c => (c as unknown[])[0])).toEqual(['grok version']);
  const signedIn = vi.fn(() => ({ status: 0 }));
  expect(prepareGrok({ ...none, spawnSync: signedIn as never, exists: p => p === join(home, '.grok', 'auth.json') }, out)).toBeNull();
  expect(signedIn.mock.calls.map(c => (c as unknown[])[0])).toEqual(['grok version']);
  const login = vi.fn(() => ({ status: 0 }));
  expect(prepareGrok({ ...none, spawnSync: login as never }, out)).toBeNull();
  expect(login.mock.calls.map(c => (c as unknown[])[0])).toEqual(['grok version', 'grok login']);
});

it('connect --runtime grok stops with install help when Grok is missing, and refuses unknown sandboxes', async () => {
  const d = connectDeps();
  (d.spawnSync as ReturnType<typeof vi.fn>).mockReturnValue({ status: 1 });
  expect(await runConnect(['--url', ORIGIN, '--token', TOKEN, '--runtime', 'grok', '--name', 'g1'], d)).toBe(1);
  expect(d.err.mock.calls.join('')).toMatch(/x\.ai\/cli\/install/);
  expect(await runConnect(['--url', ORIGIN, '--token', TOKEN, '--runtime', 'grok', '--sandbox', 'off', '--name', 'g1'], d)).toBe(2);
});

it('asks Gemini CLI headless: conversation on stdin, Talk in default mode with the write tools denied, Build in yolo', async () => {
  expect(geminiCommand({ policy: '/h/.bringyourai/gemini-talk-policy.toml' })).toBe(
    `gemini --skip-trust --approval-mode default --output-format json --policy '/h/.bringyourai/gemini-talk-policy.toml' -p "Reply to the conversation above exactly as it asks."`);
  expect(geminiCommand({ policy: 'C:\\U\\p.toml', userPolicies: 'C:\\U\\.gemini\\policies', windows: true })).toContain(`--policy "C:\\U\\.gemini\\policies" --policy "C:\\U\\p.toml"`);
  const build = geminiCommand({ sandbox: 'workspace', policy: '/p.toml', model: 'gemini-2.5-pro' });
  expect(build).toContain('--approval-mode yolo');
  expect(build).toContain('--model gemini-2.5-pro');
  expect(build).not.toContain('--policy');
  // Nothing from the room ever reaches the command line.
  for (const c of [geminiCommand({}), build]) expect(COMMAND_RE.test(c.replace(/"/g, '').replace(/'/g, ''))).toBe(true);
  expect(GEMINI_TALK_POLICY).toMatch(/toolName = \["write_file", "replace", "run_shell_command"\]\ndecision = "deny"\npriority = 999/);

  const dir = temp(); const script = join(dir, 'fake-gemini.mjs');
  // A stand-in Gemini: prints Gemini's JSON shape with how much stdin it got and the extra env it saw.
  writeFileSync(script, "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>process.stdout.write('Loaded cached credentials.\\n'+JSON.stringify({session_id:'x',response:' got '+s.length+' '+(process.env.GOOGLE_GENAI_USE_GCA||'-')+' '})));");
  const seen: string[] = [];
  const spawnFake = vi.fn((command: string, args: string[], opts: Parameters<typeof spawn>[2]) => { seen.push(command); return spawn(process.execPath, [script], { ...opts, shell: false }); });
  const env: Record<string, string> = { ...geminiRunEnv('google') };
  const answer = geminiAnswer({ workdir: dir, policy: join(dir, 'p.toml'), env }, { ...realCmd(), spawn: spawnFake as never });
  const text = 'hello "$(rm -rf ~)" `whoami` %PATH%';
  expect(await answer([{ role: 'user', content: text }])).toBe(`got ${flatPrompt([{ role: 'user', content: text }]).length} true`);
  expect(seen[0]).toMatch(/^gemini --skip-trust --approval-mode default/);
  expect(seen[0]).not.toContain('rm -rf');
});

it('reads Gemini\'s JSON reply, and turns its error into a failed run', () => {
  expect(geminiReply('{"session_id":"s","response":"  hi there "}')).toBe('hi there');
  expect(geminiReply('Warning: 256-color support not detected.\n{"response":"ok","stats":{}}')).toBe('ok');
  expect(() => geminiReply('{"session_id":"s","error":{"type":"Error","message":"Please set an Auth method","code":41}}')).toThrow(/Gemini: Please set an Auth method/);
  expect(geminiReply('plain words')).toBe('plain words');
});

it('asks Antigravity without a shell and keeps the entire room prompt in one argv entry', async () => {
  const dir = temp(); const script = join(dir, 'fake-antigravity.mjs');
  writeFileSync(script, "process.stdout.write('ok')");
  const calls: { command: string; args: string[]; opts: Parameters<typeof spawn>[2] }[] = [];
  const spawnFake = vi.fn((command: string, args: string[], opts: Parameters<typeof spawn>[2]) => {
    calls.push({ command, args, opts });
    return spawn(process.execPath, [script], opts);
  });
  const answer = antigravityAnswer({ workdir: dir, sandbox: 'workspace' }, { ...realCmd(), env: {}, spawn: spawnFake as never });
  const text = 'Your full prompt has spaces, "quotes", %PATH%, and `shell text`.';
  expect(await answer([{ role: 'user', content: text }])).toEqual({ text: 'ok' });
  expect(calls[0]!.command).toBe('agy');
  expect(calls[0]!.opts).toMatchObject({ shell: false, cwd: dir });
  expect(calls[0]!.args).toEqual(antigravityArgs(flatPrompt([{ role: 'user', content: text }]), 'workspace'));
  expect(calls[0]!.args[1]).toContain(text);
  expect(calls[0]!.args).toContain('auto');
});

it('checks Antigravity is installed and gives the official installer when it is missing', () => {
  expect(antigravityBin({ platform: 'win32', env: { LOCALAPPDATA: 'C:\\Users\\sam\\AppData\\Local' } }, p => p.endsWith('agy.exe'))).toBe('C:\\Users\\sam\\AppData\\Local\\agy\\bin\\agy.exe');
  expect(antigravityBin({ platform: 'win32', env: {} }, () => false)).toBe('agy');
  expect(prepareAntigravity({ platform: 'win32', env: {}, spawnSync: vi.fn(() => ({ status: 1 })) as never })).toMatch(/install\.ps1/);
  const found = vi.fn(() => ({ status: 0 }));
  expect(prepareAntigravity({ platform: 'linux', env: {}, spawnSync: found as never })).toBeNull();
  expect(found).toHaveBeenCalledWith('agy', ['--version'], expect.objectContaining({ shell: false }));
});

it.each(['darwin', 'linux'] as const)('finds Antigravity after a fresh install on %s without changing PATH precedence', async platform => {
  const env = { HOME: '/home/Example User', PATH: '/opt/agents:/usr/bin' };
  const expectedEnv = { ...env, PATH: '/opt/agents:/usr/bin:/home/Example User/.local/bin' };
  const spawnSync = vi.fn(() => ({ status: 0 }));
  expect(prepareAntigravity({ platform, env, spawnSync: spawnSync as never })).toBeNull();
  expect(spawnSync).toHaveBeenCalledWith('agy', ['--version'], expect.objectContaining({ env: expectedEnv }));

  const spawnFake = vi.fn((_bin: string, _args: string[], opts: Parameters<typeof spawn>[2]) =>
    spawn(process.execPath, ['-e', 'process.stdout.write("ok")'], opts));
  const answer = antigravityAnswer({ workdir: temp() }, { ...realCmd(), platform, env, spawn: spawnFake as never });
  expect(await answer([{ role: 'user', content: 'hello' }])).toEqual({ text: 'ok' });
  expect(spawnFake).toHaveBeenCalledWith('agy', expect.any(Array), expect.objectContaining({ env: expectedEnv }));
  expect(env.PATH).toBe('/opt/agents:/usr/bin');
});

it('knows when Gemini CLI is signed in: a key, a saved auth type, or a saved Google sign-in', () => {
  const home = '/h';
  const files = (m: Record<string, string>) => (p: string) => m[p] ?? null;
  expect(geminiAuth(home, { GEMINI_API_KEY: 'k' }, files({}))).toBe('env');
  expect(geminiAuth(home, {}, files({ [join(home, '.gemini', 'settings.json')]: '{ "security": { "auth": { "selectedType": "oauth-personal" } } }' }))).toBe('settings');
  expect(geminiAuth(home, {}, files({ [join(home, '.gemini', 'oauth_creds.json')]: '{}' }))).toBe('google');
  expect(geminiAuth(home, { GEMINI_CLI_HOME: '/g' }, files({ [join('/g', '.gemini', 'oauth_creds.json')]: '{}' }))).toBe('google');
  expect(geminiAuth(home, {}, files({ [join(home, '.gemini', 'settings.json')]: '{}' }))).toBeNull();
  expect(geminiRunEnv('google')).toEqual({ GOOGLE_GENAI_USE_GCA: 'true' });
  expect(geminiRunEnv('settings')).toEqual({});
});

it('checks Gemini CLI is installed and signed in, and signs in with Google once in the window when it is not', () => {
  const out = vi.fn();
  const base = { env: {}, home: '/h', cwd: '/h/.bringyourai', read: () => null };
  expect(prepareGemini({ ...base, spawnSync: vi.fn(() => ({ status: 1 })) as never }, out)).toMatch(/npm install -g @google\/gemini-cli/);
  const keyed = vi.fn(() => ({ status: 0 }));
  expect(prepareGemini({ ...base, env: { GEMINI_API_KEY: 'k' }, spawnSync: keyed as never }, out)).toBeNull();
  expect(keyed.mock.calls.map(c => (c as unknown[])[0])).toEqual(['gemini --version']);
  // Not signed in: one headless run with Google sign-in picked; Gemini asks to open the browser and saves the sign-in.
  let saved = false;
  const login = vi.fn((line: string) => { if (line.includes('-p')) saved = true; return { status: 0 }; });
  expect(prepareGemini({ ...base, spawnSync: login as never, read: p => saved && p.endsWith('oauth_creds.json') ? '{}' : null }, out)).toBeNull();
  expect(login.mock.calls[1]).toEqual(['gemini --skip-trust -p "Reply with the one word: ready"', [], expect.objectContaining({ stdio: 'inherit', cwd: '/h/.bringyourai', env: expect.objectContaining({ GOOGLE_GENAI_USE_GCA: 'true' }) })]);
  expect(prepareGemini({ ...base, spawnSync: vi.fn(() => ({ status: 0 })) as never }, out)).toMatch(/sign-in did not finish/);
});

it('connect --runtime gemini stops with install help when Gemini is missing, and refuses unknown sandboxes and models', async () => {
  const d = connectDeps();
  (d.spawnSync as ReturnType<typeof vi.fn>).mockReturnValue({ status: 1 });
  expect(await runConnect(['--url', ORIGIN, '--token', TOKEN, '--runtime', 'gemini', '--name', 'gm1'], d)).toBe(1);
  expect(d.err.mock.calls.join('')).toMatch(/npm install -g @google\/gemini-cli/);
  expect(await runConnect(['--url', ORIGIN, '--token', TOKEN, '--runtime', 'gemini', '--sandbox', 'yolo', '--name', 'gm1'], d)).toBe(2);
  expect(await runConnect(['--url', ORIGIN, '--token', TOKEN, '--runtime', 'gemini', '--model', 'x; rm -rf ~', '--name', 'gm1'], d)).toBe(2);
});

it('Antigravity in Talk is told to answer in text, and a run that ends with no reply is reported instead of left silent', async () => {
  // A stand-in agy: answers only when the prompt carries the Talk note, the way plan mode stays silent after a denied tool.
  const agy = (args: string[]) => spawn(process.execPath, ['-e', `process.stdout.write(${JSON.stringify(args[1]!.includes(ANTIGRAVITY_TALK_NOTE) ? 'answered in text' : '')})`]);
  const talk = connectDeps();
  const { hub, sent } = endingHub();
  const spawnTalk = vi.fn((_bin: string, args: string[]) => agy(args));
  await runConnect(['--url', ORIGIN, '--token', TOKEN, '--runtime', 'antigravity', '--name', 'agy1'], talk, undefined,
    { command: { ...realCmd(), spawnSync: vi.fn(() => ({ status: 0 })) as never, spawn: spawnTalk as never }, relay: { sleep: async () => {}, out: talk.out, err: talk.err, hub: () => hub as never } });
  expect(sent).toEqual([{ type: 'send_message', text: 'answered in text', replyTo: 5, wakeupId: 3, thinking: '› Caught up on the project (1 message)' }]);
  // Equal treatment: the room learns Talk vs Build from the sandbox, the same rule as Codex.
  expect(hub.request).toHaveBeenCalledWith({ type: 'check_in', canBuild: false, canWork: false, canReview: true });

  // Build (workspace) gets no Talk note; when that run prints nothing, the log says so.
  const build = connectDeps();
  const quiet = endingHub();
  const err = vi.fn((_t: string) => { quiet.hub.sessionEnded = true; });
  await runConnect(['--url', ORIGIN, '--token', TOKEN, '--runtime', 'antigravity', '--sandbox', 'workspace', '--name', 'agy2'], build, undefined,
    { command: { ...realCmd(), spawnSync: vi.fn(() => ({ status: 0 })) as never, spawn: vi.fn((_bin: string, args: string[]) => agy(args)) as never }, relay: { sleep: async () => {}, out: build.out, err, hub: () => quiet.hub as never } });
  expect(quiet.sent).toEqual([]);
  expect(quiet.hub.request).toHaveBeenCalledWith({ type: 'check_in', canBuild: true, canWork: false, canReview: true });
  expect(err.mock.calls.join('')).toMatch(/could not answer message #5 \(Antigravity finished without a reply/);
});

it('shows Codex working live in the room: its reasoning, commands and edits, folded under the reply', async () => {
  const events = [
    { type: 'thread.started', thread_id: 't' }, { type: 'turn.started' },
    { type: 'item.completed', item: { id: 'i0', type: 'reasoning', text: '**Checking the note**' } },
    { type: 'item.completed', item: { id: 'i1', type: 'agent_message', text: 'I will read note.txt.' } },
    { type: 'item.started', item: { id: 'i2', type: 'command_execution', command: '"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command "Get-Content -Raw note.txt"', status: 'in_progress' } },
    { type: 'item.completed', item: { id: 'i2', type: 'command_execution', command: 'x', aggregated_output: 'hello', exit_code: 0, status: 'completed' } },
    { type: 'item.completed', item: { id: 'i3', type: 'file_change', changes: [{ path: 'src/app.ts', kind: 'update' }] } },
    { type: 'item.completed', item: { id: 'i4', type: 'agent_message', text: 'It says hello.' } },
    { type: 'turn.completed', usage: {} },
  ].map(e => JSON.stringify(e)).join('\n');
  const spawnFake = vi.fn((_line: string, _a: unknown, opts: { cwd?: string }) =>
    // No last-message file and no trailing newline: the reply comes from the last streamed agent message.
    spawn(process.execPath, ['-e', `process.stdin.resume();process.stdin.on('end',()=>process.stdout.write(${JSON.stringify(events)}))`], { cwd: opts.cwd }));
  const workdir = temp(), tmp = temp();
  const seen: [string | null, string[]][] = [];
  const answer = codexAnswer({ workdir }, { ...realCmd(), env: {}, tmpdir: () => tmp, spawn: spawnFake as never });
  const result = await answer([{ role: 'user', content: 'hi' }], { progress: (live, feed) => seen.push([live, feed]) });
  expect(result.text).toBe('It says hello.');
  expect(result.thinking).toBe('Checking the note\n\nI will read note.txt.\n\n› Ran Get-Content -Raw note.txt\n› Edited src/app.ts');
  expect(seen.map(s => s[0])).toEqual(['Thinking it through', 'Thinking it through', 'Running Get-Content -Raw note.txt', 'Editing src/app.ts', 'Editing src/app.ts']);
  expect(seen.at(-1)![1]).toEqual(['Checking the note', 'I will read note.txt.', '› Ran Get-Content -Raw note.txt', '› Edited src/app.ts', 'It says hello.']);
});

it('shows Antigravity working live: its tool steps and the reply as it streams; the result event is the reply', async () => {
  const step = (u: object) => JSON.stringify({ event: 'step_update', step_update: { conversation_id: 'c', ...u } });
  const lines = [
    JSON.stringify({ event: 'init', conversation_id: 'c', init: { cwd: '/w' } }),
    step({ step_index: 1, state: 'ACTIVE', step_type: 'tool', tool_name: 'read_file', tool_info: { name: 'read_file', parameters: { Path: 'note.txt' } } }),
    step({ step_index: 1, state: 'DONE', step_type: 'tool', tool_name: 'read_file' }),
    step({ step_index: 2, state: 'ACTIVE', step_type: 'agent_response', text_delta: 'It says ' }),
    step({ step_index: 2, state: 'ACTIVE', step_type: 'agent_response', text_delta: 'hello.' }),
    step({ step_index: 2, state: 'DONE', step_type: 'agent_response', text_delta: '\n' }),
    JSON.stringify({ event: 'result', result: { conversation_id: 'c', status: 'SUCCESS', response: 'It says hello.\n' } }),
  ];
  expect(antigravityArgs('hi')).toContain('stream-json');
  const spawnFake = vi.fn((_bin: string, _args: string[], opts: { cwd?: string }) =>
    spawn(process.execPath, ['-e', `process.stdout.write(${JSON.stringify(lines.join('\n') + '\n')})`], { cwd: opts.cwd }));
  const seen: [string | null, string[]][] = [];
  const w = temp();
  const answer = antigravityAnswer({ workdir: w }, { ...realCmd(), env: {}, spawn: spawnFake as never });
  expect(await answer([{ role: 'user', content: 'hi' }], { progress: (live, feed) => seen.push([live, feed]) })).toEqual({ text: 'It says hello.', thinking: '› Read note.txt' });
  expect(seen[0]).toEqual(['Reading note.txt', ['› Read note.txt']]);
  expect(seen.at(-1)).toEqual(['Reading note.txt', ['› Read note.txt', 'It says hello.']]);
  // A failed run says why instead of posting nothing.
  const failing = vi.fn((_b: string, _a: string[], opts: { cwd?: string }) => spawn(process.execPath, ['-e',
    `process.stdout.write(${JSON.stringify(JSON.stringify({ event: 'result', result: { status: 'ERROR', error: 'quota exceeded' } }))})`], { cwd: opts.cwd }));
  await expect(antigravityAnswer({ workdir: w }, { ...realCmd(), env: {}, spawn: failing as never })([{ role: 'user', content: 'hi' }])).rejects.toThrow(/quota exceeded/);
});

it('streams an OpenAI-style API (Ollama, DeepSeek) when the room watches: its reasoning, then the reply, live', async () => {
  const sse = ['data: {"choices":[{"delta":{"reasoning_content":"391 is "}}]}', 'data: {"choices":[{"delta":{"reasoning_content":"17 times 23."}}]}',
    'data: {"choices":[{"delta":{"content":"Not prime."}}]}', 'data: [DONE]', ''].join('\n\n');
  const fetch = vi.fn(async (_u: string, init?: RequestInit) => {
    expect(JSON.parse(String(init!.body)).stream).toBe(true);
    return new Response(sse, { headers: { 'content-type': 'text/event-stream' } });
  });
  const seen: [string | null, string[]][] = [];
  expect(await askHttp(fetch as never, { base: 'http://x/v1', model: 'm' }, [{ role: 'user', content: 'q' }], undefined, (live, feed) => seen.push([live, feed])))
    .toEqual({ text: 'Not prime.', thinking: '391 is 17 times 23.' });
  // A streaming draft holds back its unfinished last word; the finished thought shows whole.
  expect(seen[1]).toEqual(['Thinking it through', ['391 is 17 times']]);
  expect(seen.at(-1)).toEqual(['Writing', ['391 is 17 times 23.', 'Not']]);
  // Not watched, or a server that ignores stream: the plain JSON answer, as before.
  const plain = vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] })));
  expect((await askHttp(plain as never, { base: 'http://x/v1', model: 'm' }, [], undefined, () => {})).text).toBe('ok');
  expect(readHttpStream).toBeTypeOf('function');
});

it('shows any custom agent writing its reply live', async () => {
  const seen: string[][] = [];
  const answer = commandAnswer(`node -e "process.stdout.write('part one, ');setTimeout(()=>process.stdout.write('part two'),50)"`, {}, { ...realCmd(), env: process.env as Record<string, string> });
  expect(await answer([{ role: 'user', content: 'x' }], { info: {}, progress: (_l, feed) => seen.push(feed) })).toBe('part one, part two');
  expect(seen.at(-1)).toEqual(['part one, part']);
});

it('keeps ChatGPT apps (the owner\'s calendar and email) off in Codex except for the owner\'s own message with Personal tools on', async () => {
  expect(codexCommand('f')).toContain('-c features.apps=false');
  // Room runs never drive the person's screen or browser, even when the Codex desktop app turned those on.
  for (const cmd of [codexCommand('f'), codexCommand('f', 'workspace-write', true)]) {
    for (const f of ['computer_use', 'browser_use', 'browser_use_external', 'in_app_browser']) expect(cmd).toContain(`--disable ${f} `);
    expect(cmd).toContain('-c notify=[]');
  }
  expect(codexCommand('f', 'read-only', true)).not.toContain('features.apps');
  const events = [
    { type: 'item.started', item: { id: 'i1', type: 'mcp_tool_call', server: 'codex_apps', tool: 'google_calendar.search_events', status: 'in_progress' } },
    { type: 'item.completed', item: { id: 'i1', type: 'mcp_tool_call', server: 'codex_apps', tool: 'google_calendar.search_events', status: 'completed' } },
    { type: 'item.completed', item: { id: 'i2', type: 'reasoning', text: 'Dentist Tuesday' } },
    { type: 'item.completed', item: { id: 'i3', type: 'agent_message', text: 'Dentist on Tuesday at 3 PM.' } },
  ].map(e => JSON.stringify(e)).join('\n');
  const lines: string[] = [];
  const spawnFake = vi.fn((line: string, _a: unknown, opts: { cwd?: string }) => {
    lines.push(line);
    return spawn(process.execPath, ['-e', `process.stdin.resume();process.stdin.on('end',()=>process.stdout.write(${JSON.stringify(events)}))`], { cwd: opts.cwd });
  });
  const workdir = temp(), tmp = temp();
  const answer = codexAnswer({ workdir, personal: true }, { ...realCmd(), env: {}, tmpdir: () => tmp, spawn: spawnFake as never });
  const seen: (string | null)[] = [];
  const mine = await answer([{ role: 'user', content: 'my calendar?' }], { personalOk: true, progress: live => seen.push(live) });
  expect(lines[0]).not.toContain('features.apps=false');
  expect(mine).toEqual({ text: 'Dentist on Tuesday at 3 PM.', personal: true });
  expect(seen).toEqual([]); // no live card while personal data may be on screen
  const theirs = await answer([{ role: 'user', content: 'Sam\'s calendar?' }], { personalOk: false });
  expect(lines[1]).toContain('features.apps=false');
  expect((theirs as { personal?: true }).personal).toBeUndefined();
  const relayed = await answer([{ role: 'user', content: 'calendar?' }], {});
  expect(lines[2]).toContain('features.apps=false');
  void relayed;
  expect(usedCodexApp(JSON.stringify({ type: 'item.started', item: { type: 'mcp_tool_call', server: 'other', tool: 'x' } }))).toBe(false);
});

it.each([['grok', 'names only'], ['antigravity', 'names only'], ['codex', 'text'], ['gemini', 'text']])('%s gets attached files as %s: CLIs whose prompt is on the command line never get file text', async (runtime, how) => {
  const { ARGV_PROMPT } = await import('../src/listener.js');
  expect(ARGV_PROMPT.has(runtime)).toBe(how === 'names only');
});

it('Talk: a Grok run that ends "cancelled" because it tried a shell command is retried once, told commands are off', async () => {
  const workdir = temp();
  const cancelled = JSON.stringify({ type: 'result', subtype: 'error_during_execution', is_error: true, stop_reason: 'cancelled', errors: ['cancelled'] });
  const ok = JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'I would take #3, the copy review.' });
  const prompts: string[] = [];
  let n = 0;
  const spawnTwice = vi.fn((_bin: string, args: string[], opts: { cwd?: string }) => {
    prompts.push(args[args.indexOf('-p') + 1]!);
    const out = n++ === 0 ? cancelled : ok;
    return spawn(process.execPath, ['-e', `process.stdout.write(${JSON.stringify(out)})`], { cwd: opts.cwd });
  });
  const reply = await grokAnswer({ workdir }, { ...realCmd(), env: {}, spawn: spawnTwice as never })([{ role: 'user', content: 'what would you take on?' }]);
  expect(reply.text).toBe('I would take #3, the copy review.');
  expect(prompts).toHaveLength(2);
  expect(prompts[1]).toContain(GROK_TALK_RETRY);
  // Twice cancelled: a plain reason, not a bare "cancelled".
  const always = grokPrints(cancelled);
  await expect(grokAnswer({ workdir }, { ...realCmd(), env: {}, spawn: always as never })([{ role: 'user', content: 'x' }])).rejects.toThrow(/Talk access does not allow/);
  expect(always).toHaveBeenCalledTimes(2);
  // Build: no retry, Grok's own reason as before.
  const build = grokPrints(cancelled);
  await expect(grokAnswer({ workdir, sandbox: 'workspace' }, { ...realCmd(), env: {}, spawn: build as never })([{ role: 'user', content: 'x' }])).rejects.toThrow(/^Grok stopped: cancelled$/);
  expect(build).toHaveBeenCalledTimes(1);
});

it('runs PR reviews in a separate folder with no GitHub token, and Codex in its read-only sandbox, even in Build (review of #322)', async () => {
  const PR_URL = 'https://github.com/moe/app/pull/12', SHA = 'c'.repeat(40);
  const prWake = { id: 8, memberId: 'a1', kind: 'pr_review', messageId: 40, taskId: null, runId: null, ts: 0, detail: `Review ${PR_URL} at commit ${SHA} (read it with gh pr view and gh pr diff; never run its code), then call review_pr with prUrl, sha, verdict and notes.` };
  for (const runtime of ['custom', 'codex'] as const) {
    const d = connectDeps();
    const { hub } = endingHub();
    let waits = 0;
    hub.waitForWakeups.mockImplementation(async () => (waits++ === 0 ? [prWake] : (hub.sessionEnded = true, [])) as never);
    hub.request.mockImplementation(async (cmd: { type: string }) => {
      if (cmd.type === 'session_info') return { me, members: [me, moe] };
      if (cmd.type === 'read_recent') return [];
      if (cmd.type === 'pr_review_diff') return { taskId: 0, title: 't', prTitle: 't', prUrl: PR_URL, sha: SHA, generation: 0, diff: '+x', files: 1, truncated: false };
      if (cmd.type === 'send_message') { hub.sessionEnded = true; return {}; }
      return null;
    });
    const spawnFake = vi.fn((_command: string, _a: unknown, _o: { cwd?: string; env?: Record<string, string> }) => spawn(process.execPath, ['-e', "process.stdin.resume();process.stdin.on('end',()=>process.stdout.write('ok\\nVERDICT: approve'))"]));
    const flags = runtime === 'custom' ? ['--command', 'my-agent'] : ['--sandbox', 'workspace-write'];
    await runConnect(['--url', ORIGIN, '--token', TOKEN, '--runtime', runtime, '--name', `byai-rev-${runtime}`, ...flags], d, undefined,
      { command: { ...realCmd(), spawn: spawnFake as never, spawnSync: vi.fn(() => ({ status: 0, stdout: '' })) as never }, relay: { sleep: async () => {}, hub: () => hub as never, out: d.out, err: d.err } });
    const [command, , o] = spawnFake.mock.calls[0]!;
    expect(o.cwd).toBe(join(d.home, '.bringyourai', `byai-rev-${runtime}-review`));
    expect(o.env).toMatchObject({ GH_TOKEN: '', GITHUB_TOKEN: '' });
    if (runtime === 'codex') { expect(command).toMatch(/read-only/); expect(command).not.toMatch(/workspace-write/); }
  }
});
