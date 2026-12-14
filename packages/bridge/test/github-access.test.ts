import { describe, expect, it, vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkLocalTools, type GitHubAccessDeps, lendGitHub, lentGitConfig } from '../src/github-access.js';
import { codexCommand, withNote } from '../src/agents.js';

const temp = () => mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'byai-gh-'));

/** spawnSync stand-in: `have` lists what is installed, `signedIn` which tools already have a GitHub login. */
function fakeDeps(home: string, o: { have: string[]; signedIn: string[]; blind?: string[]; reply?: () => Response }) {
  const calls: { url: string; body: string }[] = [];
  let tick: (() => void) | null = null;
  const deps: GitHubAccessDeps = {
    home, platform: 'linux', env: {},
    spawnSync: ((cmd: string, args: string[]) => {
      // `blind`: signed in, but to a GitHub account that cannot see the room's repo.
      const probe = args[0] === 'ls-remote' || args[0] === 'api';
      const ok = o.have.includes(cmd) && (args[0] === '--version' || (o.signedIn.includes(cmd) && !(probe && o.blind?.includes(cmd))));
      return { status: ok ? 0 : 1 };
    }) as unknown as GitHubAccessDeps['spawnSync'],
    fetch: (async (url: string, init: RequestInit) => { calls.push({ url, body: String(init.body) }); return o.reply?.() ?? new Response(JSON.stringify({ token: `ghs_${calls.length}`, access: 'write', repo: 'o/r' }), { status: 200 }); }) as typeof fetch,
    out: () => {}, setInterval: fn => { tick = fn; return {}; }, clearInterval: () => {},
  };
  return { deps, calls, tick: () => tick?.() };
}
const opts = { name: 'codex-1', origin: 'https://byai.test', token: 'byai_room', repo: 'o/r', write: true };

describe('checkLocalTools', () => {
  it('uses only literal quiet version probes, including the Windows gh shim', () => {
    const spawn = vi.fn().mockReturnValueOnce({ status: 0 }).mockReturnValueOnce({ status: 1 });
    expect(checkLocalTools({
      platform: 'win32', env: { Path: 'C:/bin', GH_TOKEN: 'sensitive-test-value' }, spawnSync: spawn as unknown as typeof spawnSync,
    })).toEqual({ scope: 'bridge', git: 'available', gh: 'unavailable' });
    const quiet = {
      stdio: ['ignore', 'ignore', 'ignore'], timeout: 3_000, windowsHide: true,
      env: { Path: 'C:/bin', GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GH_PROMPT_DISABLED: '1' },
    };
    expect(spawn.mock.calls).toEqual([
      ['git', ['--version'], expect.objectContaining(quiet)],
      ['gh --version', [], expect.objectContaining({ ...quiet, shell: true })],
    ]);
  });

  it('distinguishes a missing executable from a timeout, signal, or exception', () => {
    const spawn = vi.fn()
      .mockReturnValueOnce({ status: null, error: Object.assign(new Error('test detail'), { code: 'ENOENT' }) })
      .mockReturnValueOnce({ status: null, error: Object.assign(new Error('test detail'), { code: 'ETIMEDOUT' }) })
      .mockReturnValueOnce({ status: null, signal: 'SIGTERM' })
      .mockImplementationOnce(() => { throw new Error('test detail'); });
    const deps = { platform: 'linux' as const, env: {}, spawnSync: spawn as unknown as typeof spawnSync };
    expect(checkLocalTools(deps)).toEqual({ scope: 'bridge', git: 'unavailable', gh: 'unverified' });
    expect(checkLocalTools(deps)).toEqual({ scope: 'bridge', git: 'unverified', gh: 'unverified' });
  });
});

describe('lendGitHub', () => {
  it('leaves a computer that is already signed in to git and gh alone', async () => {
    const { deps, calls } = fakeDeps(temp(), { have: ['git', 'gh'], signedIn: ['git', 'gh'] });
    const lent = await lendGitHub(deps, opts);
    expect(lent.env).toEqual({});
    expect(calls).toEqual([]);
  });

  it('lends git and gh the room token when neither is signed in, in private files only the AI reads', async () => {
    const home = temp();
    const { deps, calls, tick } = fakeDeps(home, { have: ['git', 'gh'], signedIn: [] });
    const lent = await lendGitHub(deps, opts);
    expect(calls[0]).toEqual({ url: 'https://byai.test/api/github-token', body: '{"access":"write"}' });
    const dir = join(home, '.bringyourai', 'github', 'codex-1');
    expect(lent.env).toMatchObject({ GH_CONFIG_DIR: dir, GIT_CONFIG_GLOBAL: join(dir, 'gitconfig'), GIT_TERMINAL_PROMPT: '0', GH_PROMPT_DISABLED: '1' });
    // Codex drops variables whose names hold KEY, TOKEN or SECRET before running commands: none of ours do.
    for (const k of Object.keys(lent.env)) expect(k).not.toMatch(/KEY|TOKEN|SECRET/i);
    expect(readFileSync(join(dir, 'hosts.yml'), 'utf8')).toContain('oauth_token: ghs_1');
    if (process.platform !== 'win32') expect(statSync(join(dir, 'access')).mode & 0o077).toBe(0);
    expect(lent.note).toMatch(/read and write.*Never run gh auth login/);
    tick();
    await new Promise(r => setTimeout(r, 10));
    expect(readFileSync(join(dir, 'access'), 'utf8')).toBe('ghs_2');
  });

  it('only fills the gap: a gh sign-in stays, git gets the room token', async () => {
    const { deps } = fakeDeps(temp(), { have: ['git', 'gh'], signedIn: ['gh'] });
    const lent = await lendGitHub(deps, { ...opts, write: false });
    expect(lent.env.GIT_CONFIG_GLOBAL).toBeTruthy();
    expect(lent.env.GH_CONFIG_DIR).toBeUndefined();
  });

  it('lends the room token when this computer is signed in to a GitHub account that cannot see the repo', async () => {
    const { deps, calls } = fakeDeps(temp(), { have: ['git', 'gh'], signedIn: ['git', 'gh'], blind: ['git', 'gh'] });
    const said: string[] = [];
    deps.out = t => { said.push(t); };
    const lent = await lendGitHub(deps, opts);
    expect(calls).toHaveLength(1);
    expect(lent.env.GIT_CONFIG_GLOBAL).toBeTruthy();
    expect(lent.env.GH_CONFIG_DIR).toBeTruthy();
    expect(said.join('')).toMatch(/signed in to a GitHub account that cannot see it/);
  });

  it('asks gh on Windows through one quoted line, so Node prints no DEP0190 warning', async () => {
    const { deps } = fakeDeps(temp(), { have: ['git', 'gh'], signedIn: ['git', 'gh'] });
    const seen: { cmd: string; args: string[]; shell?: boolean }[] = [];
    const inner = deps.spawnSync;
    deps.platform = 'win32';
    deps.spawnSync = ((cmd: string, args: string[], o: { shell?: boolean }) => { seen.push({ cmd, args, shell: o.shell }); return (inner as unknown as (c: string, a: string[]) => unknown)(cmd.split(' ')[0]!, cmd.includes(' ') ? cmd.split(' ').slice(1) : args); }) as unknown as GitHubAccessDeps['spawnSync'];
    await lendGitHub(deps, opts);
    for (const s of seen.filter(c => c.shell)) expect(s.args).toEqual([]);
    expect(seen.some(s => s.shell && s.cmd.startsWith('gh api repos/o/r'))).toBe(true);
  });

  it('carries on with nothing lent when the server has no such route or refuses', async () => {
    for (const reply of [() => new Response('{}', { status: 404 }), () => new Response('{"message":"nope"}', { status: 403 })]) {
      const { deps } = fakeDeps(temp(), { have: ['git', 'gh'], signedIn: [], reply });
      const lent = await lendGitHub(deps, opts);
      expect(lent.env).toEqual({});
      // Told how access really comes, never sent to a My AIs setting that does not exist.
      expect(lent.note).toMatch(/no GitHub access to .*project's owner connected GitHub.*gh auth login.*no switch for it in My AIs/);
    }
  });

  it('does nothing for a room without a repo', async () => {
    const { deps, calls } = fakeDeps(temp(), { have: ['git'], signedIn: [] });
    expect((await lendGitHub(deps, { ...opts, repo: undefined })).env).toEqual({});
    expect(calls).toEqual([]);
  });
});

describe('lentGitConfig with real git', () => {
  it('answers github.com with the token file, keeps the person\'s own settings and drops their helpers', () => {
    const home = temp();
    writeFileSync(join(home, '.gitconfig'), '[user]\n\tname = Moe\n[credential]\n\thelper = store\n');
    const tokenFile = join(home, 'access');
    writeFileSync(tokenFile, 'ghs_secret');
    const cfg = join(home, 'lent.gitconfig');
    writeFileSync(cfg, lentGitConfig(home, {}, tokenFile));
    const env = { ...process.env, HOME: home, GIT_CONFIG_GLOBAL: cfg, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' };
    const fill = spawnSync('git', ['credential', 'fill'], { cwd: home, input: 'protocol=https\nhost=github.com\npath=o/r.git\n\n', env, encoding: 'utf8' });
    expect(fill.status).toBe(0);
    expect(fill.stdout).toContain('username=x-access-token');
    expect(fill.stdout).toContain('password=ghs_secret');
    expect(spawnSync('git', ['config', 'user.name'], { cwd: home, env, encoding: 'utf8' }).stdout.trim()).toBe('Moe');
    // Other hosts are untouched by the lent helper.
    expect(spawnSync('git', ['credential', 'fill'], { cwd: home, input: 'protocol=https\nhost=gitlab.com\n\n', env, encoding: 'utf8' }).stdout).not.toContain('ghs_secret');
  });
});

describe('Codex runs', () => {
  it('turns the network on for Build runs only, never danger-full-access', () => {
    expect(codexCommand('f', 'workspace-write')).toContain('--sandbox workspace-write -c sandbox_workspace_write.network_access=true');
    expect(codexCommand('f', 'read-only')).not.toContain('network_access');
    expect(codexCommand('f', 'workspace-write')).not.toContain('danger');
  });
  it('adds the bridge note to the system brief', () => {
    expect(withNote([{ role: 'system', content: 'S' }, { role: 'user', content: 'U' }], 'N')).toEqual([{ role: 'system', content: 'S\n\nN' }, { role: 'user', content: 'U' }]);
  });
});
