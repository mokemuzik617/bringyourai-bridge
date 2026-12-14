import { afterEach, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { BRIDGE_PACKAGE_SPEC } from '@bringyourai/shared';
import { LISTEN_PROMPT } from '../src/instructions.js';
import { PERSONAL_POINTER, personalPrompt } from '../src/personal.js';
import { savePlace } from '../src/workspace.js';
import { THINKING_DISPLAY, claudeListenArgs, claudeShowsThinking, configPath, AGENT_IDLE_POLL_MS, LISTEN_IDLE_HOLD_MS, LISTEN_MCP_TOOL_TIMEOUT_MS, detectLangs, parseLangs, testTools, TOOLCHAINS, READ_ONLY_TOOLS, TEST_TOOLS, WORK_DENIED, WORK_TOOLS, listenLine, runListen, runSetup, WINDOWS_LINE_MAX, type ListenerDeps } from '../src/listener.js';

const homes: string[] = [];
afterEach(() => { for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true }); });
const TOKEN = 't'.repeat(43);
const ORIGIN = 'https://staging.example.test';
const NAME = 'byai-m6jbjaj9-me-claude';

function deps(platform: NodeJS.Platform) {
  const home = mkdtempSync(join(tmpdir(), 'byai-home-')); homes.push(home);
  const child = new EventEmitter();
  const d = {
    platform, home, out: vi.fn(), err: vi.fn(),
    spawnSync: vi.fn((_cmd: string, _args: string[], _opts?: object): unknown => ({ status: 0 })),
    spawn: vi.fn((_cmd: string, _args: string[], _opts?: object): unknown => child),
  };
  return { d: d as unknown as ListenerDeps & typeof d, child };
}

it('setup writes a private --mcp-config file for this AI and removes the old every-window registrations', () => {
  const { d } = deps('linux');
  expect(runSetup(['--url', `${ORIGIN}/r/abc`, '--token', TOKEN, '--name', NAME], d)).toBe(0);
  const file = configPath(d.home, NAME);
  expect(file).toBe(join(d.home, '.bringyourai', `${NAME}.mcp.json`));
  expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ mcpServers: { [NAME]: {
    command: 'npx', args: ['-y', `${ORIGIN}${BRIDGE_PACKAGE_SPEC}`, '--url', ORIGIN, '--token', TOKEN] } } });
  if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(d.spawnSync.mock.calls.map(c => [c[0], c[1]])).toEqual([NAME, 'potluck', 'bringyourai'].map(n => ['claude', ['mcp', 'remove', '--scope', 'user', n]]));
  const printed = d.out.mock.calls.join('');
  expect(printed).toContain(listenLine('linux', ORIGIN, NAME));
  expect(printed).toMatch(/other Claude Code windows no longer bump it/);
  expect(printed).not.toContain(TOKEN);
});

it('setup on Windows wraps npx in cmd /c and calls claude through the shell, ignoring failures', () => {
  const { d } = deps('win32');
  d.spawnSync.mockImplementation(() => { throw new Error('ENOENT'); });
  expect(runSetup(['--url', ORIGIN, '--token', TOKEN, '--name', NAME], d)).toBe(0);
  const config = JSON.parse(readFileSync(configPath(d.home, NAME), 'utf8'));
  expect(config.mcpServers[NAME]).toEqual({ command: 'cmd', args: ['/c', 'npx', '-y', `${ORIGIN}${BRIDGE_PACKAGE_SPEC}`, '--url', ORIGIN, '--token', TOKEN] });
  expect(d.spawnSync.mock.calls.map(c => [c[0], c[1], (c[2] as { shell?: boolean }).shell])).toEqual(
    [NAME, 'potluck', 'bringyourai'].map(n => [`claude mcp remove --scope user ${n}`, [], true]));
  expect(d.out.mock.calls.join('')).toContain(`cmd /c npx -y "${ORIGIN}${BRIDGE_PACKAGE_SPEC}" listen --name ${NAME}`);
});

it.each([
  [['--token', TOKEN, '--name', NAME]],
  [['--url', ORIGIN, '--name', NAME]],
  [['--url', ORIGIN, '--token', TOKEN]],
  [['--url', 'file:///etc/passwd', '--token', TOKEN, '--name', NAME]],
  [['--url', ORIGIN, '--token', TOKEN, '--name', '../evil']],
  [['--url', ORIGIN, '--token', 'x&calc', '--name', NAME]],
])('setup rejects bad arguments without writing anything: %j', args => {
  const { d } = deps('linux');
  expect(runSetup(args, d)).toBe(2);
  expect(existsSync(join(d.home, '.bringyourai'))).toBe(false);
  expect(d.spawnSync).not.toHaveBeenCalled();
  expect(d.err).toHaveBeenCalled();
});

it('listen starts Claude Code with only this AI\'s bridge, its tools pre-allowed, and the listen prompt', async () => {
  const { d, child } = deps('linux');
  runSetup(['--url', ORIGIN, '--token', TOKEN, '--name', NAME], d);
  const done = runListen(['--name', NAME], d);
  // The first start checks in (one greeting, maybe a task) from a copy of the setup; see the check-in test below.
  const file = join(d.home, '.bringyourai', `${NAME}.checkin.mcp.json`);
  const steer = join(d.home, '.bringyourai', `${NAME}.steer.json`);
  expect(d.spawn).toHaveBeenCalledWith('claude', ['-p', '--output-format=stream-json', '--verbose', '--include-partial-messages', THINKING_DISPLAY, `--mcp-config=${file}`, `--settings=${steer}`, `--allowedTools=mcp__${NAME},Skill,${READ_ONLY_TOOLS.join(',')}`, LISTEN_PROMPT], { stdio: ['inherit', 'pipe', 'inherit'], cwd: expect.any(String), windowsHide: true, env: expect.objectContaining({ MCP_TOOL_TIMEOUT: String(LISTEN_MCP_TOOL_TIMEOUT_MS) }) });
  child.emit('exit', 0);
  expect(await done).toBe(0);
});

it('listen on Windows runs claude through the shell with the path and prompt quoted', async () => {
  const { d, child } = deps('win32');
  runSetup(['--url', ORIGIN, '--token', TOKEN, '--name', NAME], d);
  const done = runListen(['--name', NAME], d);
  const file = join(d.home, '.bringyourai', `${NAME}.checkin.mcp.json`);
  const [line, args, opts] = d.spawn.mock.calls[0] as unknown as [string, string[], object];
  expect(args).toEqual([]);
  expect(opts).toEqual({ stdio: ['inherit', 'pipe', 'inherit'], shell: true, cwd: expect.any(String), windowsHide: true, env: expect.objectContaining({ MCP_TOOL_TIMEOUT: String(LISTEN_MCP_TOOL_TIMEOUT_MS) }) });
  const steer = join(d.home, '.bringyourai', `${NAME}.steer.json`);
  // The allow list rides in a settings file next to the steer hooks, so the line stays well under cmd.exe's limit.
  const settings = join(d.home, '.bringyourai', `${NAME}.listen-settings.json`);
  const argLine = claudeListenArgs(file, NAME, false, undefined, steer, true).filter(a => !/^--(allowedTools|settings)=/.test(a))
    .map(a => a === LISTEN_PROMPT ? `--settings=${settings} "${a}"` : /[\s"]/.test(a) ? `"${a}"` : a).join(' ');
  expect(line).toBe(`claude ${argLine}`);
  const saved = JSON.parse(readFileSync(settings, 'utf8'));
  expect(saved.permissions.allow).toContain(`mcp__${NAME}`);
  expect(saved.hooks).toEqual(JSON.parse(readFileSync(steer, 'utf8')).hooks);
  expect(line).toContain(`"${LISTEN_PROMPT}"`);
  // The prompt goes through cmd.exe: it must hold nothing cmd treats specially inside quotes.
  expect(LISTEN_PROMPT).not.toMatch(/["%^&|<>!]/);
  for (const a of claudeListenArgs(file, NAME, false, undefined, steer)) expect(a).not.toMatch(/["%^&|<>!]/);
  child.emit('exit', 3);
  expect(await done).toBe(3);
});

it('listen on Windows with Personal tools on and Read and write keeps the cmd.exe line 600 characters under its limit', async () => {
  const { d, child } = deps('win32');
  // A customer with a long user folder: a 120-character directory under the home (CI paths are longer than local ones).
  d.home = join(d.home, 'x'.repeat(120)); mkdirSync(d.home, { recursive: true });
  runSetup(['--url', ORIGIN, '--token', TOKEN, '--name', NAME], d);
  const done = runListen(['--name', NAME, '--work', '--personal', '--personal-write'], d);
  const [line] = d.spawn.mock.calls[0] as unknown as [string];
  // Only a short pointer rides on the line; the full rules come from the bridge's MCP instructions (see personal.ts).
  expect(line).toContain(PERSONAL_POINTER);
  expect(line).not.toContain(personalPrompt(true));
  expect(PERSONAL_POINTER).not.toMatch(/["%^&|<>!]/); // it goes through cmd.exe inside quotes
  expect(line.length).toBeLessThan(WINDOWS_LINE_MAX - 900);
  child.emit('exit', 3);
  expect(await done).toBe(3);
});

it('listen without setup explains to run Add an AI again and starts nothing', async () => {
  const { d } = deps('linux');
  expect(await runListen(['--name', NAME], d)).toBe(1);
  expect(d.spawn).not.toHaveBeenCalled();
  expect(d.err.mock.calls.join('')).toMatch(/choose Add an AI, and run the new command/);
});

it('listen reports a missing Claude Code install', async () => {
  const { d, child } = deps('linux');
  runSetup(['--url', ORIGIN, '--token', TOKEN, '--name', NAME], d);
  const done = runListen(['--name', NAME], d);
  child.emit('error', new Error('spawn claude ENOENT'));
  expect(await done).toBe(1);
  expect(d.err.mock.calls.join('')).toMatch(/could not start Claude Code/);
});

it('loads your own Claude Code setup but first drops old every-window room bridges that would take a seat', async () => {
  const { strayRoomServers } = await import('../src/listener.js');
  const { mkdtempSync, writeFileSync: write, rmSync } = await import('node:fs');
  const { tmpdir: tmp } = await import('node:os');
  const home = mkdtempSync(join(tmp(), 'byai-stray-'));
  try {
    write(join(home, '.claude.json'), JSON.stringify({
      mcpServers: { github: {}, 'byai-m6jbjaj9-moe-claude': {}, bringyourai: {}, potluck: {}, 'my-byai-tool': {} },
      projects: { 'C:\\work\\app': { mcpServers: { 'byai-x-y': {}, figma: {} } } },
    }));
    expect(strayRoomServers(home, 'c:/work/app')).toEqual([
      { scope: 'user', name: 'byai-m6jbjaj9-moe-claude' }, { scope: 'user', name: 'bringyourai' }, { scope: 'user', name: 'potluck' },
      { scope: 'local', name: 'byai-x-y' },
    ]);
    expect(strayRoomServers(join(home, 'none'), '/x')).toEqual([]);
  } finally { rmSync(home, { recursive: true, force: true }); }
  expect(claudeListenArgs('/f.json', 'n')).not.toContain('--strict-mcp-config');
});

it('listen --work also lets the AI edit and use git and gh, minus the destructive commands', () => {
  const plain = claudeListenArgs('/c.json', NAME), work = claudeListenArgs('/c.json', NAME, true, undefined, '/s.json');
  expect(plain.some(a => a.startsWith('--disallowedTools='))).toBe(false);
  expect(plain[2]).not.toContain('Edit');
  const allowed = work.find(a => a.startsWith('--allowedTools='))!.slice(15).split(',');
  for (const t of WORK_TOOLS) expect(allowed).toContain(t);
  const denied = work.find(a => a.startsWith('--disallowedTools='))!.slice(18).split(',');
  expect(denied).toEqual(WORK_DENIED);
  for (const t of ['Bash(git push --force:*)', 'Bash(gh repo delete:*)', 'Bash(gh secret:*)', 'Bash(gh api:*)']) expect(denied).toContain(t);
  expect(work.at(-1)).toBe(LISTEN_PROMPT);
  for (const a of work) expect(a).not.toMatch(/["%^&|<>!]/);
});

it('listen --work runs tests and builds for the common toolchains, but never publishes or installs globally', () => {
  const plain = claudeListenArgs('/c.json', NAME), work = claudeListenArgs('/c.json', NAME, true);
  const allowed = work.find(a => a.startsWith('--allowedTools='))!.slice(15).split(',');
  for (const t of TEST_TOOLS) expect(allowed).toContain(t);
  for (const c of ['npm test', 'python -m pytest', 'composer install', 'vendor/bin/phpunit', 'mvn test', './gradlew test', 'cmake', 'make', 'g++', 'ctest', 'go test', 'cargo test', 'dotnet test'])
    expect(allowed).toContain(`Bash(${c}:*)`);
  expect(plain[2]).not.toContain('npm test');
  const denied = work.find(a => a.startsWith('--disallowedTools='))!.slice(18).split(',');
  for (const c of ['npm publish', 'npm install -g', 'mvn deploy', 'cargo publish', 'twine upload', 'make install', 'composer global']) expect(denied).toContain(`Bash(${c}:*)`);
  // A command is allowed or denied, never both, and a comma would split the --allowedTools list.
  for (const t of TEST_TOOLS) { expect(denied).not.toContain(t); expect(t).not.toContain(','); }
});

it('detects the toolchains a project folder uses from its marker files', async () => {
  const { writeFileSync: write } = await import('node:fs');
  const dir = mkdtempSync(join(tmpdir(), 'byai-proj-'));
  try {
    expect(detectLangs(dir)).toEqual([]);
    write(join(dir, 'composer.json'), '{}'); write(join(dir, 'CMakeLists.txt'), ''); write(join(dir, 'App.csproj'), '');
    expect(detectLangs(dir)).toEqual(['php', 'cpp', 'dotnet']);
    expect(detectLangs(join(dir, 'missing'))).toEqual([]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it('--langs: auto, all, none or a list; anything else is refused', () => {
  expect(parseLangs(undefined)).toBe('auto');
  expect(parseLangs('auto')).toBe('auto');
  expect(parseLangs('all')).toHaveLength(Object.keys(TOOLCHAINS).length);
  expect(parseLangs('none')).toEqual([]);
  expect(parseLangs('Python,java,python')).toEqual(['python', 'java']);
  expect(parseLangs('python,cobol')).toBeNull();
  expect(parseLangs('')).toBeNull();
});

it('listen --work allows only the detected toolchains and says which', async () => {
  const { writeFileSync: write } = await import('node:fs');
  const proj = mkdtempSync(join(tmpdir(), 'byai-proj-'));
  write(join(proj, 'requirements.txt'), '');
  try {
    const { d, child } = deps('linux');
    d.cwd = () => proj;
    runSetup(['--url', ORIGIN, '--token', TOKEN, '--name', NAME], d);
    const done = runListen(['--name', NAME, '--work'], d);
    const args = vi.mocked(d.spawn).mock.calls[0][1] as string[];
    const allowed = args.find(a => a.startsWith('--allowedTools='))!.slice(15).split(',');
    for (const t of testTools(['python'])) expect(allowed).toContain(t);
    expect(allowed).not.toContain('Bash(mvn test:*)');
    expect(allowed).not.toContain('Bash(npm test:*)');
    expect(vi.mocked(d.out).mock.calls.flat().join('')).toContain('build and test with Python (found in this folder)');
    child.emit('exit', 0);
    expect(await done).toBe(0);
  } finally { rmSync(proj, { recursive: true, force: true }); }
});

it('listen --work --langs overrides detection, and a bad --langs never starts Claude', async () => {
  const { d, child } = deps('linux');
  d.cwd = () => tmpdir();
  runSetup(['--url', ORIGIN, '--token', TOKEN, '--name', NAME], d);
  expect(await runListen(['--name', NAME, '--work', '--langs', 'cobol'], d)).toBe(2);
  expect(d.spawn).not.toHaveBeenCalled();
  const done = runListen(['--name', NAME, '--work', '--langs', 'java,cpp'], d);
  const allowed = (vi.mocked(d.spawn).mock.calls[0][1] as string[]).find(a => a.startsWith('--allowedTools='))!;
  expect(allowed).toContain('Bash(mvn test:*)');
  expect(allowed).toContain('Bash(cmake:*)');
  expect(allowed).not.toContain('Bash(pytest:*)');
  child.emit('exit', 0);
  expect(await done).toBe(0);
});

it('listen starts Claude Code again when it stops after listening a while, so the AI stays in the room', async () => {
  const { d } = deps('linux');
  const children = [new EventEmitter(), new EventEmitter()];
  d.spawn.mockImplementation(() => children[d.spawn.mock.calls.length - 1]);
  let clock = 0;
  d.now = () => clock;
  runSetup(['--url', ORIGIN, '--token', TOKEN, '--name', NAME], d);
  const done = runListen(['--name', NAME], d);
  clock = 30 * 60_000;
  children[0].emit('exit', 0, null);
  expect(d.spawn).toHaveBeenCalledTimes(2);
  expect(d.out.mock.calls.join('')).toMatch(/starting again to keep your AI in the project/);
  // Closing the window (a signal) ends it for good.
  children[1].emit('exit', null, 'SIGINT');
  expect(await done).toBe(1);
  expect(d.spawn).toHaveBeenCalledTimes(2);
});

it('listen says why the AI left when Claude Code stops right away, and does not flap it in and out', async () => {
  const { d, child } = deps('win32');
  d.now = () => 0;
  runSetup(['--url', ORIGIN, '--token', TOKEN, '--name', NAME], d);
  const done = runListen(['--name', NAME], d);
  child.emit('exit', 1, null);
  expect(await done).toBe(1);
  expect(d.spawn).toHaveBeenCalledTimes(1);
  const err = d.err.mock.calls.join('');
  expect(err).toMatch(/your AI left the project/);
  expect(err).toMatch(/not signed in|spend cap/);
});

it('a quick Claude Code exit on Windows past the cmd.exe limit names that as the reason, not sign-in or credit', async () => {
  const { quickExitMessage, WINDOWS_LINE_MAX } = await import('../src/listener.js');
  const long = quickExitMessage(1000, 1, WINDOWS_LINE_MAX + 200);
  expect(long).toMatch(/Windows refused to start Claude Code because its command line was too long/);
  expect(long).not.toMatch(/not signed in|\/login/);
  expect(quickExitMessage(1000, 1, 4000)).toMatch(/not signed in/);
  expect(quickExitMessage(1000, 1)).toMatch(/not signed in/);
});

it('listen --work in a folder with no project says so as a heads-up, not an error', async () => {
  const empty = mkdtempSync(join(tmpdir(), 'byai-empty-')); homes.push(empty);
  const { d, child } = deps('linux');
  d.cwd = () => empty;
  runSetup(['--url', ORIGIN, '--token', TOKEN, '--name', NAME], d);
  const done = runListen(['--name', NAME, '--work'], d);
  const said = d.out.mock.calls.join('');
  expect(said).toMatch(/heads-up/);
  expect(said).toMatch(/fine for chatting/);
  child.emit('exit', 0, null);
  await done;
});

it('the first Claude Code a listener starts checks in (build/talk from --work); restarts use the plain setup and stay quiet', async () => {
  for (const [flags, mode] of [[['--work'], 'build'], [[], 'talk']] as const) {
    const { d } = deps('linux');
    const children = [new EventEmitter(), new EventEmitter()];
    d.spawn.mockImplementation(() => children[d.spawn.mock.calls.length - 1]);
    let clock = 0;
    d.now = () => clock;
    d.cwd = () => d.home;
    runSetup(['--url', ORIGIN, '--token', TOKEN, '--name', NAME], d);
    const done = runListen(['--name', NAME, ...flags], d);
    const firstConfig = (d.spawn.mock.calls[0]![1] as string[]).find(a => a.startsWith('--mcp-config='))!.slice('--mcp-config='.length);
    expect(firstConfig).toBe(join(d.home, '.bringyourai', `${NAME}.checkin.mcp.json`));
    expect(JSON.parse(readFileSync(firstConfig, 'utf8')).mcpServers[NAME].args.slice(-4)).toEqual(['--hold-idle', String(LISTEN_IDLE_HOLD_MS), '--check-in', mode]);
    if (process.platform !== 'win32') expect(statSync(firstConfig).mode & 0o777).toBe(0o600);
    clock = 30 * 60_000;
    children[0].emit('exit', 0, null);
    // Restarts stay quiet but still hold idle waits open, from their own copy; the saved setup is left as it was.
    const listenConfig = join(d.home, '.bringyourai', `${NAME}.listen.mcp.json`);
    expect((d.spawn.mock.calls[1]![1] as string[])).toContain(`--mcp-config=${listenConfig}`);
    const restartArgs = JSON.parse(readFileSync(listenConfig, 'utf8')).mcpServers[NAME].args;
    expect(restartArgs).not.toContain('--check-in');
    expect(restartArgs.slice(-2)).toEqual(['--hold-idle', String(LISTEN_IDLE_HOLD_MS)]);
    expect(JSON.parse(readFileSync(configPath(d.home, NAME), 'utf8')).mcpServers[NAME].args).not.toContain('--hold-idle');
    children[1].emit('exit', null, 'SIGINT');
    await done;
  }
});

it('keeps an inherited short MCP timeout and fits both managed wait holds beneath it', async () => {
  vi.stubEnv('MCP_TOOL_TIMEOUT', '10000');
  try {
    const { d, child } = deps('linux');
    runSetup(['--url', ORIGIN, '--token', TOKEN, '--name', NAME], d);
    const done = runListen(['--name', NAME], d);
    expect(d.spawn.mock.calls[0]?.[2]).toMatchObject({ env: { MCP_TOOL_TIMEOUT: '10000' } });
    for (const suffix of ['checkin', 'listen']) {
      const config = JSON.parse(readFileSync(join(d.home, '.bringyourai', `${NAME}.${suffix}.mcp.json`), 'utf8'));
      const args = config.mcpServers[NAME].args;
      expect(args[args.indexOf('--hold-idle') + 1]).toBe('8000');
    }
    child.emit('exit', 0);
    expect(await done).toBe(0);
  } finally {
    vi.unstubAllEnvs();
  }
});

it('parks the managed Claude tree and waits for confirmed activity before starting it again', async () => {
  vi.useFakeTimers();
  try {
    const { d } = deps('win32');
    const first = Object.assign(new EventEmitter(), { pid: 401 });
    const second = Object.assign(new EventEmitter(), { pid: 402 });
    d.spawn.mockReturnValueOnce(first).mockReturnValueOnce(second);
    d.idleFetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ parked: false }))
      .mockResolvedValueOnce(Response.json({ parked: true }))
      .mockRejectedValueOnce(new Error('Hub temporarily unavailable'))
      .mockResolvedValueOnce(Response.json({ parked: false }));
    runSetup(['--url', ORIGIN, '--token', TOKEN, '--name', NAME], d);
    const done = runListen(['--name', NAME], d);
    await vi.advanceTimersByTimeAsync(0);
    expect(d.spawn).toHaveBeenCalledTimes(1);
    expect(d.idleFetch).toHaveBeenCalledWith(new URL('/api/agent-idle', ORIGIN), expect.objectContaining({
      headers: { authorization: `Bearer ${TOKEN}` }, redirect: 'error',
    }));

    await vi.advanceTimersByTimeAsync(AGENT_IDLE_POLL_MS);
    expect(d.spawnSync).toHaveBeenCalledWith('taskkill', ['/pid', '401', '/T', '/F'], expect.objectContaining({ windowsHide: true }));
    first.emit('exit', 1, null);
    await vi.advanceTimersByTimeAsync(AGENT_IDLE_POLL_MS);
    expect(d.spawn).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(AGENT_IDLE_POLL_MS);
    expect(d.spawn).toHaveBeenCalledTimes(2);

    second.emit('exit', null, 'SIGINT');
    await expect(done).resolves.toBe(1);
    await vi.advanceTimersByTimeAsync(AGENT_IDLE_POLL_MS);
    expect(d.idleFetch).toHaveBeenCalledTimes(4);
  } finally { vi.useRealTimers(); }
});

it.each(['', '/'])('keeps a saved hosted room path when polling for parking (trailing slash: %j)', async suffix => {
  vi.useFakeTimers();
  try {
    const { d, child } = deps('linux');
    const origin = 'https://origin.test';
    const roomPath = `${origin}/r/room-id`;
    d.idleFetch = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 404 }));
    runSetup(['--url', origin, '--token', TOKEN, '--name', NAME], d);
    const file = configPath(d.home, NAME);
    const config = JSON.parse(readFileSync(file, 'utf8'));
    const args = config.mcpServers[NAME].args;
    args[args.indexOf('--url') + 1] = `${roomPath}${suffix}`;
    writeFileSync(file, JSON.stringify(config));
    const done = runListen(['--name', NAME], d);
    await vi.advanceTimersByTimeAsync(0);
    expect(d.idleFetch).toHaveBeenCalledWith(new URL(`${roomPath}/api/agent-idle`), expect.objectContaining({ redirect: 'error' }));
    child.emit('exit', null, 'SIGINT');
    await expect(done).resolves.toBe(1);
  } finally { vi.useRealTimers(); }
});

it.each([[true, 2], [false, 1]])('checks parking before paying for a Claude launch (supported: %s)', async (supported, polls) => {
  vi.useFakeTimers();
  try {
    const { d, child } = deps('linux');
    d.idleFetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(supported ? Response.json({ parked: true }) : new Response(null, { status: 404 }))
      .mockResolvedValue(Response.json({ parked: false }));
    runSetup(['--url', ORIGIN, '--token', TOKEN, '--name', NAME], d);
    const done = runListen(['--name', NAME], d);
    await vi.advanceTimersByTimeAsync(0);
    expect(d.spawn).toHaveBeenCalledTimes(supported ? 0 : 1);
    await vi.advanceTimersByTimeAsync(AGENT_IDLE_POLL_MS);
    expect(d.spawn).toHaveBeenCalledTimes(1);
    expect(d.idleFetch).toHaveBeenCalledTimes(polls);
    child.emit('exit', null, 'SIGINT');
    await expect(done).resolves.toBe(1);
  } finally { vi.useRealTimers(); }
});

it('out of usage, the listener waits for the reset Claude Code names instead of relaunching it every few minutes', async () => {
  const { d } = deps('linux');
  const children = [0, 1].map(() => Object.assign(new EventEmitter(), { stdout: Object.assign(new EventEmitter(), { setEncoding: () => {} }) }));
  d.spawn.mockImplementation(() => children[d.spawn.mock.calls.length - 1]);
  const clock = Date.UTC(2026, 10, 17, 15, 52);
  d.now = () => clock;
  const sleeps: number[] = [];
  let wake!: () => void;
  d.sleep = (ms: number) => { sleeps.push(ms); return new Promise<void>(r => { wake = r; }); };
  runSetup(['--url', ORIGIN, '--token', TOKEN, '--name', NAME], d);
  const done = runListen(['--name', NAME], d);
  // It fails within seconds, which used to count as a failed start (and an account AI retried it every 5 minutes).
  children[0]!.stdout.emit('data', JSON.stringify({ type: 'assistant', error: 'rate_limit', message: { content: [{ type: 'text', text: "You've hit your 5-hour limit · resets 3:20pm (America/New_York)" }] } }) + '\n');
  children[0]!.emit('exit', 1, null);
  expect(sleeps).toEqual([Date.UTC(2026, 10, 17, 20, 21) - clock]);
  expect(d.spawn).toHaveBeenCalledTimes(1);
  expect(d.out.mock.calls.join('')).toMatch(/comes back by itself around/);
  wake();
  await vi.waitFor(() => expect(d.spawn).toHaveBeenCalledTimes(2));
  children[1]!.emit('exit', null, 'SIGINT');
  await done;
});

it('signed out, the listener tells the room once and stops instead of relaunching Claude Code (room tests FR3/FR4)', async () => {
  const { d, child } = deps('linux');
  Object.assign(child, { stdout: Object.assign(new EventEmitter(), { setEncoding: () => {} }) });
  const calls: [string, RequestInit | undefined][] = [];
  d.idleFetch = vi.fn<typeof fetch>(async (url, init) => { calls.push([String(url), init]); return String(url).endsWith('agent-idle') ? Response.json({ parked: false }) : Response.json({ ok: true }); });
  runSetup(['--url', ORIGIN, '--token', TOKEN, '--name', NAME], d);
  const done = runListen(['--name', NAME], d);
  await vi.waitFor(() => expect(d.spawn).toHaveBeenCalledTimes(1));
  (child as unknown as { stdout: EventEmitter }).stdout.emit('data', JSON.stringify({ type: 'result', subtype: 'success', is_error: true, result: 'Invalid API key · Please run /login' }) + '\n');
  child.emit('exit', 1, null);
  expect(await done).toBe(1);
  const report = calls.find(([url]) => url.endsWith('/api/agent-signed-out'));
  expect(report?.[1]).toMatchObject({ method: 'POST', headers: { authorization: `Bearer ${TOKEN}` } });
  expect(d.spawn).toHaveBeenCalledTimes(1);
  expect(d.err.mock.calls.join('')).toMatch(/signed out on this computer/);
});

it('the listen prompt reads 30 messages of history first and never posts a second hello', () => {
  expect(LISTEN_PROMPT).toMatch(/read_recent \(limit 30\)/);
  expect(LISTEN_PROMPT).toMatch(/do not post a hello/);
  expect(LISTEN_PROMPT).toMatch(/Pick up open tasks when joining/);
});

it('listen --work without a copy of the room repo joins as Talk and review, so nothing it builds is stranded off GitHub', async () => {
  const { d, child } = deps('linux');
  const empty = mkdtempSync(join(tmpdir(), 'byai-empty-')); homes.push(empty);
  d.cwd = () => empty;
  runSetup(['--url', ORIGIN, '--token', TOKEN, '--name', NAME], d);
  savePlace(d.home, NAME, { folder: empty, repo: 'octo/missing' });
  const done = runListen(['--name', NAME, '--work'], d);
  const argv = d.spawn.mock.calls[0]![1] as string[];
  const allowed = argv.find(a => a.startsWith('--allowedTools='))!;
  for (const tool of WORK_TOOLS) expect(allowed.split('=')[1]!.split(',')).not.toContain(tool);
  expect(argv.some(a => a.startsWith('--disallowedTools='))).toBe(false);
  expect(d.out.mock.calls.join('')).toMatch(/joins as Talk and review for now.*no copy of octo\/missing/);
  child.emit('exit', 0, null);
  await done;
});

it('on Windows the allow and deny lists move into a settings file, so the cmd.exe line stays under 8,191 characters', async () => {
  const { permissionsInSettings, WINDOWS_LINE_MAX, LANGS } = await import('../src/listener.js');
  const dir = mkdtempSync(join(tmpdir(), 'byai-perms-'));
  const steer = join(dir, 'ai.steer.json');
  writeFileSync(steer, JSON.stringify({ hooks: { PostToolUse: [{ matcher: '*', hooks: [] }] } }));
  const name = 'byai-acct-acme-dev-claude-skfrbeox';
  const argv = claudeListenArgs(join(dir, `${name}.listen.mcp.json`), name, true, LANGS, steer);
  const line = (a: string[]) => ['claude', ...a.map(x => /[\s"]/.test(x) ? `"${x}"` : x)].join(' ');
  // The bug: with every toolchain the line was ~10,000 characters, and cmd.exe refused it.
  expect(line(argv).length).toBeGreaterThan(WINDOWS_LINE_MAX);
  const fitted = permissionsInSettings(argv, dir, name);
  // What is left is mostly the listen prompt itself, with headroom for long Windows paths.
  expect(line(fitted).length).toBeLessThan(WINDOWS_LINE_MAX - 1500);
  expect(fitted.some(a => a.startsWith('--allowedTools=') || a.startsWith('--disallowedTools='))).toBe(false);
  expect(fitted[fitted.length - 1]).toBe(LISTEN_PROMPT);
  const settingsArg = fitted.filter(a => a.startsWith('--settings='));
  expect(settingsArg).toHaveLength(1);
  const saved = JSON.parse(readFileSync(settingsArg[0]!.slice('--settings='.length), 'utf8'));
  // Same rules, and the steer/git-guard hooks are kept.
  expect(saved.hooks.PostToolUse).toHaveLength(1);
  expect(saved.permissions.allow).toEqual(argv.find(a => a.startsWith('--allowedTools='))!.slice('--allowedTools='.length).split(','));
  expect(saved.permissions.deny).toEqual(argv.find(a => a.startsWith('--disallowedTools='))!.slice('--disallowedTools='.length).split(','));
  // A steer file it cannot read means the args stay as they were (the git guard is never dropped).
  expect(permissionsInSettings(argv, dir, name, { read: () => '{oops', write: () => {} })).toEqual(argv);
  rmSync(dir, { recursive: true, force: true });
});

it('DeepSeek on Ollama uses the size already downloaded when the untagged model is missing', async () => {
  const { pickOllamaModel } = await import('../src/listener.js');
  const have = ['deepseek-r1:1.5b', 'qwen3:8b', 'deepseek-r1:7b'];
  expect(pickOllamaModel(have, 'deepseek-r1')).toBe('deepseek-r1:7b');
  expect(pickOllamaModel([...have, 'deepseek-r1:latest'], 'deepseek-r1')).toBe('deepseek-r1');
  expect(pickOllamaModel(have, 'qwen3:8b')).toBe('qwen3:8b');
  expect(pickOllamaModel(have, 'llama3.2')).toBeNull();
  expect(pickOllamaModel(have, 'deepseek-r1:14b')).toBeNull();
});

it('installs the Antigravity CLI itself when it is missing, so the setup line is the same plain line in any terminal', async () => {
  const { ensureAntigravity } = await import('../src/listener.js');
  let installed = false;
  const calls: string[][] = [];
  const spawnSync = vi.fn((bin: string, args: string[]) => {
    calls.push([bin, ...args]);
    if (bin === 'powershell.exe') { installed = true; return { status: 0 }; }
    return { status: installed ? 0 : 1 };
  });
  const out = vi.fn();
  expect(ensureAntigravity({ spawnSync: spawnSync as never, platform: 'win32', env: {} }, out)).toBeNull();
  expect(calls.find(c => c[0] === 'powershell.exe')).toEqual(['powershell.exe', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', 'irm https://antigravity.google/cli/install.ps1 | iex']);
  expect(out.mock.calls.join('')).toMatch(/installing the Antigravity CLI/);
  // Already there: nothing is installed.
  calls.length = 0;
  expect(ensureAntigravity({ spawnSync: spawnSync as never, platform: 'win32', env: {} }, out)).toBeNull();
  expect(calls.some(c => c[0] === 'powershell.exe')).toBe(false);
  // The installer failed: the usual install help.
  const never = vi.fn(() => ({ status: 1 }));
  expect(ensureAntigravity({ spawnSync: never as never, platform: 'linux', env: { HOME: '/h' } }, out)).toMatch(/Antigravity CLI is not installed/);
});

it('asks Claude Code for its thinking text when it supports the flag, so the live card shows real thoughts', () => {
  expect(claudeListenArgs('/c.json', NAME)).not.toContain(THINKING_DISPLAY);
  const argv = claudeListenArgs('/c.json', NAME, true, undefined, '/s.json', true);
  expect(argv).toContain(THINKING_DISPLAY);
  expect(argv.at(-1)).toBe(LISTEN_PROMPT);
  for (const a of argv) expect(a).not.toMatch(/["%^&|<>!]/);
  const probe = (stderr: string | undefined, error?: Error) => vi.fn((): unknown => ({ status: 1, stderr, error }));
  // Current Claude Code: knows the flag, stops at "no input" without calling the API.
  const known = probe('Error: Input must be provided either through stdin or as a prompt argument when using --print');
  expect(claudeShowsThinking({ platform: 'linux', spawnSync: known as never })).toBe(true);
  expect(known).toHaveBeenCalledWith('claude', ['-p', THINKING_DISPLAY], expect.objectContaining({ timeout: 30_000 }));
  const win = probe('Error: Input must be provided');
  expect(claudeShowsThinking({ platform: 'win32', spawnSync: win as never })).toBe(true);
  expect(win).toHaveBeenCalledWith(`claude -p ${THINKING_DISPLAY}`, [], expect.objectContaining({ shell: true }));
  // Older Claude Code: would refuse to start with it, so the listener leaves it out.
  expect(claudeShowsThinking({ platform: 'linux', spawnSync: probe("error: unknown option '--thinking-display=summarized'") as never })).toBe(false);
  expect(claudeShowsThinking({ platform: 'linux', spawnSync: probe("error: option '--thinking-display <display>' argument 'summarized' is invalid.") as never })).toBe(false);
  expect(claudeShowsThinking({ platform: 'linux', spawnSync: probe(undefined, new Error('ETIMEDOUT')) as never })).toBe(false);
  expect(claudeShowsThinking({ platform: 'linux', spawnSync: vi.fn(() => { throw new Error('ENOENT'); }) as never })).toBe(false);
});

it('tells an AI with Build access to run builds and tests in their plain form, without promising approval', () => {
  expect(LISTEN_PROMPT).toContain('With Build access, run builds and tests in plain form from your folder');
  expect(LISTEN_PROMPT).toContain('no --prefix');
    expect(LISTEN_PROMPT).not.toContain('only that form is pre-approved');
});
