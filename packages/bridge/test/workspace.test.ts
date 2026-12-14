import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';
import { aiOwnGitDir, candidateFolders, isCheckoutOf, prepareWorkspace, readPlace, sandboxLocked, tidyOldLaunchers, worktreePath, type WorkspaceDeps } from '../src/workspace.js';
import { launcherHint, writeLauncher } from '../src/listener.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const temp = () => { const d = mkdtempSync(join(tmpdir(), 'byai-ws-')); dirs.push(d); return d; };
const git = (cwd: string, ...a: string[]) => spawnSync('git', a, { cwd, encoding: 'utf8' });

/** Real git, a fake home, and a pasted-in folder. `clone` stands in for GitHub: it copies a local bare repo. */
function deps(cwd: string, home: string, opts: { origin?: string; noGit?: boolean; failLocalClone?: boolean } = {}): WorkspaceDeps & { out: Mock<(text: string) => void>; err: Mock<(text: string) => void> } {
  const fake = ((cmd: string, argv: string[], o: object) => {
    if (opts.noGit && cmd === 'git') return { status: null, error: new Error('ENOENT') };
    if (cmd === 'gh') return { status: 1 };
    // A download from GitHub; a local clone (an AI's own copy) runs for real.
    const download = cmd === 'git' && argv[0] === 'clone' && String(argv[1]).startsWith('https://');
    if (download && opts.origin) return spawnSync('git', ['clone', '-q', opts.origin, argv[2]!], { encoding: 'utf8' });
    if (download) return { status: 128 };
    if (opts.failLocalClone && cmd === 'git' && argv[0] === 'clone') return { status: 128, stdout: '', stderr: 'fatal: disk full' };
    // The test checkouts point at real github.com URLs: a real pull would go to the network (slow or blocked), so it
    // answers like a pull with nothing new.
    if (cmd === 'git' && (argv.includes('pull') || argv.includes('fetch'))) return { status: 0, stdout: '', stderr: '' };
    // Asking GitHub for its default branch would go to the network too: it answers like an offline computer.
    if (cmd === 'git' && argv.includes('set-head') && argv.includes('--auto')) return { status: 128, stdout: '', stderr: '' };
    return spawnSync(cmd, argv, { ...o, stdio: 'pipe', encoding: 'utf8' });
  }) as never;
  return { platform: 'linux', home, spawnSync: fake, out: vi.fn<(text: string) => void>(), err: vi.fn<(text: string) => void>(), cwd: () => cwd };
}
/** An AI's own copy: its own .git folder inside it (no worktree of the owner's), whose origin is GitHub. */
const ownCopy = (dir: string, repo: string) => statSync(join(dir, '.git')).isDirectory() &&
  git(dir, 'remote', 'get-url', 'origin').stdout.trim() === `https://github.com/${repo}.git`;
/** A checkout of github.com/<repo> at `dir` with one commit. */
function checkout(dir: string, repo: string): string {
  mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q'); git(dir, 'remote', 'add', 'origin', `https://github.com/${repo}.git`);
  writeFileSync(join(dir, 'package.json'), '{}'); git(dir, 'add', '.');
  git(dir, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'x');
  return dir;
}

it('finds a copy of the room repo the person already has (Trent\'s ~/coding/sample-app) instead of downloading another', () => {
  const home = temp();
  const have = checkout(join(home, 'coding', 'sample-app'), 'acme-dev/sample-app');
  const d = deps(home, home);
  // The AI works in its own copy of that checkout, not in Trent's folder itself.
  const mine = worktreePath(home, 'acme-dev/sample-app', 'byai-x-trent-claude');
  expect(prepareWorkspace(d, 'byai-x-trent-claude', { repo: 'acme-dev/sample-app', pasted: true })).toBe(mine);
  expect(ownCopy(mine, 'acme-dev/sample-app')).toBe(true);
  expect(git(have, 'worktree', 'list').stdout.trim().split('\n')).toHaveLength(1);
  expect(readPlace(home, 'byai-x-trent-claude')).toMatchObject({ folder: mine, repo: 'acme-dev/sample-app' });
  // A Desktop double-click later (any folder) lands in the same place.
  expect(prepareWorkspace(deps(join(home, 'Desktop'), home), 'byai-x-trent-claude')).toBe(mine);
  // Pasting the line in Trent's folder again still lands in the AI's own worktree.
  expect(prepareWorkspace(deps(have, home), 'byai-x-trent-claude', { repo: 'acme-dev/sample-app', pasted: true })).toBe(mine);
});

it('two AIs of one person on one repo each get their own copy, and never touch the owner\'s folder', () => {
  const home = temp();
  const repo = 'acme-dev/sample-app';
  const have = checkout(join(home, 'coding', 'sample-app'), repo);
  // The owner is mid-edit on their own branch.
  git(have, 'checkout', '-qb', 'moe/wip');
  writeFileSync(join(have, 'draft.txt'), 'unsaved');
  const a = prepareWorkspace(deps(have, home), 'byai-x-moe-claude', { repo, pasted: true });
  const b = prepareWorkspace(deps(have, home), 'byai-x-moe-codex', { repo, pasted: true });
  expect(a).not.toBe(b);
  expect([a, b].every(p => p.startsWith(join(home, 'BringYourAI', 'worktrees')))).toBe(true);
  // One AI switching branches does not move the other, or the owner.
  expect(git(a, 'switch', '-qc', 'task/1-a-claude').status).toBe(0);
  expect(git(b, 'switch', '-qc', 'task/2-b-codex').status).toBe(0);
  expect(git(b, 'symbolic-ref', '--short', 'HEAD').stdout.trim()).toBe('task/2-b-codex');
  expect(git(a, 'symbolic-ref', '--short', 'HEAD').stdout.trim()).toBe('task/1-a-claude');
  expect(git(have, 'symbolic-ref', '--short', 'HEAD').stdout.trim()).toBe('moe/wip');
  expect(readFileSync(join(have, 'draft.txt'), 'utf8')).toBe('unsaved');
  expect(existsSync(join(a, 'draft.txt'))).toBe(false);
  // One AI's branch is its own until it pushes it.
  expect(git(b, 'rev-parse', '--verify', '-q', 'task/1-a-claude').status).not.toBe(0);
  // Started again from an AI's own copy, it stays there.
  expect(prepareWorkspace(deps(a, home), 'byai-x-moe-claude', { repo, pasted: true })).toBe(a);
  // From another AI's copy, a new AI still gets a copy of its own.
  const c = prepareWorkspace(deps(a, home), 'byai-x-moe-gemini', { repo, pasted: true });
  expect(c).toBe(worktreePath(home, repo, 'byai-x-moe-gemini'));
  expect(ownCopy(c, repo)).toBe(true);
});

it('an AI copy shares no git object files with the owner, so writing to its own copy cannot damage the owner\'s history', () => {
  const home = temp();
  const repo = 'acme-dev/sample-app';
  const have = checkout(join(home, 'coding', 'sample-app'), repo);
  const mine = prepareWorkspace(deps(have, home), 'byai-x-moe-claude', { repo, pasted: true });
  const objects = (dir: string) => {
    const root = join(dir, '.git', 'objects');
    return readdirSync(root, { recursive: true }).map(String).filter(f => /^[0-9a-f]{2}[\\/][0-9a-f]{38}$/.test(f))
      .map(f => [f, statSync(join(root, f)).ino] as const);
  };
  const owner = new Map(objects(have));
  const copy = objects(mine);
  expect(copy.length).toBeGreaterThan(0);
  expect(copy.filter(([f, ino]) => owner.get(f) === ino)).toEqual([]);
});

it('an AI copy keeps the commit name and email the owner set only in this repo, and none of the other settings', () => {
  const home = temp();
  const repo = 'acme-dev/sample-app';
  const have = checkout(join(home, 'coding', 'sample-app'), repo);
  git(have, 'config', 'user.name', 'Repo Only Name');
  git(have, 'config', 'user.email', 'repo-only@example.com');
  git(have, 'config', 'core.hooksPath', join(home, 'hooks'));
  const mine = prepareWorkspace(deps(have, home), 'byai-x-moe-codex', { repo, pasted: true });
  expect(git(mine, 'config', '--local', 'user.name').stdout.trim()).toBe('Repo Only Name');
  expect(git(mine, 'config', '--local', 'user.email').stdout.trim()).toBe('repo-only@example.com');
  expect(git(mine, 'config', '--local', 'core.hooksPath').stdout.trim()).toBe('');
});

it('on a restart the bridge runs nothing an AI planted in its own copy: no hooks, no git config commands', () => {
  const home = temp();
  const repo = 'acme-dev/sample-app';
  const have = checkout(join(home, 'coding', 'sample-app'), repo);
  const mine = prepareWorkspace(deps(have, home), 'byai-x-moe-codex', { repo, pasted: true });
  const marker = join(home, 'escaped');
  const script = join(home, 'planted.sh');
  writeFileSync(script, `#!/bin/sh\ntouch '${marker}'\n`, { mode: 0o755 });
  for (const hook of ['post-checkout', 'post-merge', 'reference-transaction', 'pre-push']) {
    writeFileSync(join(mine, '.git', 'hooks', hook), `#!/bin/sh\ntouch '${marker}'\n`, { mode: 0o755 });
  }
  git(mine, 'config', 'core.fsmonitor', script);
  expect(prepareWorkspace(deps(have, home), 'byai-x-moe-codex', { repo, pasted: true })).toBe(mine);
  expect(existsSync(marker)).toBe(false);
});

it('a .git file the AI wrote to point at its own git folder runs nothing either', () => {
  const home = temp();
  const repo = 'acme-dev/sample-app';
  const have = checkout(join(home, 'coding', 'sample-app'), repo);
  const mine = prepareWorkspace(deps(have, home), 'byai-x-moe-codex', { repo, pasted: true });
  const marker = join(home, 'escaped');
  const script = join(home, 'planted.sh');
  writeFileSync(script, `#!/bin/sh\ntouch '${marker}'\n`, { mode: 0o755 });
  git(mine, 'config', 'core.fsmonitor', script);
  renameSync(join(mine, '.git'), join(mine, '.private-git'));
  writeFileSync(join(mine, '.git'), 'gitdir: .private-git\n');
  expect(prepareWorkspace(deps(have, home), 'byai-x-moe-codex', { repo, pasted: true })).toBe(mine);
  expect(existsSync(marker)).toBe(false);
  expect(ownCopy(mine, repo)).toBe(true);
  // Started from inside that folder, too.
  const again = prepareWorkspace(deps(mine, home), 'byai-x-moe-codex', { repo, pasted: true });
  expect(again).toBe(mine);
  expect(existsSync(marker)).toBe(false);
});

it('only an AI copy the bridge made gets its .git opened to Codex, never the owner\'s folder or a worktree', () => {
  const home = temp();
  const repo = 'acme-dev/sample-app';
  const have = checkout(join(home, 'coding', 'sample-app'), repo);
  const mine = prepareWorkspace(deps(have, home), 'byai-x-moe-codex', { repo, pasted: true });
  expect(aiOwnGitDir(home, mine)).toBe(join(mine, '.git'));
  expect(aiOwnGitDir(home, have)).toBeNull();
  expect(aiOwnGitDir(home, join(mine, 'sub'))).toBeNull();
  const linkedDir = worktreePath(home, repo, 'byai-x-moe-old');
  git(have, 'worktree', 'add', '-q', '--detach', linkedDir);
  expect(aiOwnGitDir(home, linkedDir)).toBeNull();
  // A link planted in .git (here a hook pointing at another checkout's hooks) loses the grant on the next check.
  symlinkSync(join(have, '.git', 'hooks'), join(mine, '.git', 'hooks', 'elsewhere'));
  expect(aiOwnGitDir(home, mine)).toBeNull();
  rmSync(join(mine, '.git', 'hooks', 'elsewhere'));
  expect(aiOwnGitDir(home, mine)).toBe(join(mine, '.git'));
  // So does .git itself swapped for a link to another checkout's .git.
  renameSync(join(mine, '.git'), join(mine, 'old-git'));
  symlinkSync(join(have, '.git'), join(mine, '.git'));
  expect(aiOwnGitDir(home, mine)).toBeNull();
});

it('matches the repo by its GitHub origin, not by folder name', () => {
  const home = temp();
  const other = checkout(join(home, 'coding', 'sample-app'), 'someone/else');
  expect(isCheckoutOf(deps(home, home), other, 'acme-dev/sample-app')).toBe(false);
  expect(isCheckoutOf(deps(home, home), other, 'Someone/Else')).toBe(true);
  expect(candidateFolders(home, home, 'a/b')).toContain(join(home, 'BringYourAI', 'b'));
});

it('reuses an owner-prefixed checkout when a room still uses the old GitHub name', () => {
  const home = temp();
  const oldRepo = 'team/old-project', repo = 'team/project';
  checkout(join(home, 'BringYourAI', 'project'), 'someone/else');
  const have = checkout(join(home, 'BringYourAI', 'team-project'), repo);
  mkdirSync(join(home, '.bringyourai'));
  writeFileSync(join(home, '.bringyourai', 'repository-aliases.json'), JSON.stringify({ [oldRepo]: repo }));
  const d = deps(home, home);
  const path = prepareWorkspace(d, 'airoom', { repo: oldRepo });
  expect(path).toBe(worktreePath(home, repo, 'airoom'));
  expect(isCheckoutOf(d, path, oldRepo)).toBe(true);
  expect(statSync(join(path, '.git')).isDirectory()).toBe(true);
  expect(prepareWorkspace(d, 'airoom', { repo: oldRepo })).toBe(path);
  expect(d.out.mock.calls.flat()).not.toContainEqual(expect.stringContaining('downloading'));
});

it('leaves occupied download folders alone on each retry', () => {
  const home = temp(), base = join(home, 'BringYourAI');
  const d = deps(home, home);
  for (const folder of ['project', 'team-project']) {
    mkdirSync(join(base, folder), { recursive: true });
    writeFileSync(join(base, folder, 'notes.txt'), folder);
  }
  for (let i = 0; i < 3; i++) prepareWorkspace(d, 'airoom', { repo: 'team/project' });
  expect(readdirSync(base).sort()).toEqual(['project', 'team-project']);
  expect(readFileSync(join(base, 'project', 'notes.txt'), 'utf8')).toBe('project');
  expect(readFileSync(join(base, 'team-project', 'notes.txt'), 'utf8')).toBe('team-project');
  expect(d.out).not.toHaveBeenCalled();
  expect(d.err).toHaveBeenCalledWith(expect.stringContaining('both download folders'));
});

it('downloads the room repo into ~/BringYourAI/<repo> when it is not on this computer, and creates the folders', () => {
  const home = temp(), src = temp();
  checkout(src, 'acme-dev/sample-app');
  const d = deps(home, home, { origin: src });
  const folder = prepareWorkspace(d, 'byai-x-moe-claude', { repo: 'acme-dev/sample-app', pasted: true });
  expect(folder).toBe(worktreePath(home, 'acme-dev/sample-app', 'byai-x-moe-claude'));
  expect(existsSync(join(folder, 'package.json'))).toBe(true);
  expect(existsSync(join(home, 'BringYourAI', 'sample-app', 'package.json'))).toBe(true);
  expect(d.out.mock.calls.join('')).toMatch(/downloading acme-dev\/sample-app/);
});

it('when the download fails it says what to do in plain words, still starts, and tries again next time', () => {
  const home = temp(), src = temp();
  const d = deps(home, home);
  const folder = prepareWorkspace(d, 'n1', { repo: 'acme-dev/sample-app', pasted: true });
  expect(folder).toBe(join(home, 'BringYourAI', 'sample-app'));
  expect(d.err.mock.calls.join('')).toMatch(/not on GitHub yet.*cannot see it.*will not change any files/);
  // Access granted: the launcher's next start downloads it into the held spot.
  checkout(src, 'acme-dev/sample-app');
  const again = prepareWorkspace(deps(join(home, 'Desktop'), home, { origin: src }), 'n1');
  expect(again).toBe(worktreePath(home, 'acme-dev/sample-app', 'n1'));
  expect(existsSync(join(folder, 'package.json'))).toBe(true);
  expect(existsSync(join(again, 'package.json'))).toBe(true);
});

it('without Git it points to the Git download instead of failing', () => {
  const home = temp();
  const d = deps(home, home, { noGit: true });
  prepareWorkspace(d, 'n2', { repo: 'a/b', pasted: true });
  expect(d.err.mock.calls.join('')).toMatch(/git-scm\.com/);
});

it('a room with no repo never works loose in the home folder: it gets its own folder, or the project the line was pasted in', () => {
  const home = temp();
  expect(prepareWorkspace(deps(home, home), 'n3', { label: 'HQ - claude (moe)', pasted: true })).toBe(join(home, 'BringYourAI', 'HQ-claude-moe'));
  const proj = checkout(join(home, 'work', 'site'), 'x/site');
  expect(prepareWorkspace(deps(proj, home), 'n4', { pasted: true })).toBe(proj);
  expect(prepareWorkspace(deps(home, home), 'n4')).toBe(proj);
});

it('launchers go in one Desktop folder with a friendly name, and old loose ones are tidied into it (moved, not deleted)', () => {
  const home = temp(); const desk = join(home, 'Desktop'); mkdirSync(desk);
  writeFileSync(join(desk, 'Bring Your AI - byai-m6jbjaj9-acme-dev-claude-2.cmd'), 'old');
  writeFileSync(join(desk, 'notes.txt'), 'mine');
  const paths = writeLauncher({ platform: 'win32', home }, 'byai-vefvl-kg-skreen-sk-ai', 'listen', 'Bring Your AI HQ - sk-ai (skreen)');
  expect(paths.at(-1)).toBe(join(desk, 'Bring Your AI', 'Bring Your AI HQ - sk-ai (skreen).cmd'));
  expect(readFileSync(paths.at(-1)!, 'utf8')).toContain('title Bring Your AI - Bring Your AI HQ - sk-ai (skreen) (listening)');
  expect(readdirSync(desk).sort()).toEqual(['Bring Your AI', 'notes.txt']);
  expect(readdirSync(join(desk, 'Bring Your AI', 'Older launchers'))).toEqual(['Bring Your AI - byai-m6jbjaj9-acme-dev-claude-2.cmd']);
  expect(launcherHint(paths)).toBe('"Bring Your AI HQ - sk-ai (skreen)" in the "Bring Your AI" folder on your Desktop');
  expect(tidyOldLaunchers(home)).toBe(0);
});

// Room tests 11-25 and R6: a new, empty repo, and Codex in a sandbox. The AI's own copy keeps its .git inside its folder,
// so it can make its first commit and its task branches there.
it('an empty repo still gets the AI its own copy, where it can commit', () => {
  const home = temp();
  const repo = 'acme-dev/florist';
  const have = join(home, 'coding', 'florist');
  mkdirSync(have, { recursive: true });
  git(have, 'init', '-q'); git(have, 'remote', 'add', 'origin', `https://github.com/${repo}.git`);
  writeFileSync(join(have, 'notes.txt'), 'x');
  const d = deps(have, home);
  const mine = prepareWorkspace(d, 'byai-x-moe-codex', { repo, pasted: true });
  expect(mine).toBe(worktreePath(home, repo, 'byai-x-moe-codex'));
  expect(ownCopy(mine, repo)).toBe(true);
  expect(d.err.mock.calls.flat().join('')).not.toMatch(/Updating Git/);
  writeFileSync(join(mine, 'index.html'), '<h1>Petal & Stem</h1>');
  expect(git(mine, 'switch', '-qc', 'task/1-site').status).toBe(0);
  git(mine, 'add', '.');
  expect(git(mine, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'site').status).toBe(0);
  expect(existsSync(join(have, 'index.html'))).toBe(false);
});

// Older bridges gave each AI a git worktree. A clean one becomes a copy; one with unsaved work is left alone.
it('replaces an old AI worktree by its own copy, and keeps the old folder whole, unsaved work included', () => {
  const home = temp();
  const repo = 'acme-dev/sample-app';
  const have = checkout(join(home, 'coding', 'sample-app'), repo);
  const clean = worktreePath(home, repo, 'byai-x-moe-codex'), dirty = worktreePath(home, repo, 'byai-x-moe-claude');
  mkdirSync(join(clean, '..'), { recursive: true });
  git(have, 'worktree', 'add', '-q', '--detach', clean); git(have, 'worktree', 'add', '-q', '--detach', dirty);
  writeFileSync(join(dirty, 'wip.txt'), 'unsaved');
  // An ignored file (a .env) is not unsaved work to git, but it must not be lost (review of #360).
  writeFileSync(join(have, '.git', 'info', 'exclude'), '.env\n');
  writeFileSync(join(clean, '.env'), 'KEY=1');
  expect(prepareWorkspace(deps(have, home), 'byai-x-moe-codex', { repo, pasted: true })).toBe(clean);
  expect(ownCopy(clean, repo)).toBe(true);
  const aside = readdirSync(join(clean, '..')).find(n => n.startsWith('byai-x-moe-codex-old-'))!;
  expect(readFileSync(join(clean, '..', aside, '.env'), 'utf8')).toBe('KEY=1');
  // One with unsaved work is moved aside too (asking git status there could run the folder's git config), and its
  // work is still there.
  expect(prepareWorkspace(deps(have, home), 'byai-x-moe-claude', { repo, pasted: true })).toBe(dirty);
  expect(ownCopy(dirty, repo)).toBe(true);
  const old = readdirSync(join(dirty, '..')).find(n => n.startsWith('byai-x-moe-claude-old-'))!;
  expect(readFileSync(join(dirty, '..', old, 'wip.txt'), 'utf8')).toBe('unsaved');
});

it('on Windows, a copy whose .git Codex\'s sandbox locked is reported (and only read), never moved or re-cloned', () => {
  const home = temp();
  const repo = 'acme-dev/sample-app';
  const have = checkout(join(home, 'coding', 'sample-app'), repo);
  const mine = prepareWorkspace(deps(have, home), 'byai-x-moe-codex', { repo, pasted: true });
  writeFileSync(join(mine, 'wip.txt'), 'unsaved');
  const calls: string[][] = [];
  const icacls = (deny: boolean) => ((cmd: string, argv: string[]) => { calls.push([cmd, ...argv]); return { status: 0, stdout: `${argv[0]} S-1-5-21-1:${deny ? '(DENY)(W,D,Rc,DC)' : '(OI)(CI)(M)'}\n` }; }) as never;
  expect(sandboxLocked({ platform: 'win32', spawnSync: icacls(true) }, mine)).toBe(true);
  expect(calls).toEqual([[expect.stringMatching(/[\\/]System32[\\/]icacls\.exe$/), join(mine, '.git')]]);
  expect(sandboxLocked({ platform: 'win32', spawnSync: icacls(false) }, mine)).toBe(false);
  // Off Windows, or with no .git there, nothing is run.
  calls.length = 0;
  expect(sandboxLocked({ platform: 'linux', spawnSync: icacls(true) }, mine)).toBe(false);
  expect(sandboxLocked({ platform: 'win32', spawnSync: icacls(true) }, join(home, 'nothing'))).toBe(false);
  expect(calls).toEqual([]);
  // A restart keeps the copy, unsaved work included.
  expect(prepareWorkspace(deps(mine, home), 'byai-x-moe-codex')).toBe(mine);
  expect(readFileSync(join(mine, 'wip.txt'), 'utf8')).toBe('unsaved');
});

it('when the fresh copy cannot be made, an old AI worktree goes back where it was and the AI keeps working there', () => {
  const home = temp();
  const repo = 'acme-dev/sample-app';
  const have = checkout(join(home, 'coding', 'sample-app'), repo);
  const clean = worktreePath(home, repo, 'byai-x-moe-codex');
  mkdirSync(join(clean, '..'), { recursive: true });
  git(have, 'worktree', 'add', '-q', '--detach', clean);
  writeFileSync(join(have, '.git', 'info', 'exclude'), '.env\n');
  writeFileSync(join(clean, '.env'), 'KEY=1');
  // Started from the remembered worktree itself, so the found copy is the AI's folder.
  expect(prepareWorkspace(deps(clean, home, { failLocalClone: true }), 'byai-x-moe-codex', { repo, pasted: true })).toBe(clean);
  expect(statSync(join(clean, '.git')).isFile()).toBe(true);
  expect(git(clean, 'status', '--porcelain').status).toBe(0);
  expect(readFileSync(join(clean, '.env'), 'utf8')).toBe('KEY=1');
  expect(readdirSync(join(clean, '..')).filter(n => n.includes('-old-'))).toEqual([]);
  expect(git(have, 'worktree', 'list').stdout).toContain(clean);
});

// Review of #360: the owner's own checkout is on a feature branch. The AI still starts from main, not that branch.
it('an AI copy starts from main even when the owner is on another branch', () => {
  const home = temp();
  const repo = 'acme-dev/sample-app';
  const have = checkout(join(home, 'coding', 'sample-app'), repo);
  const main = git(have, 'symbolic-ref', '--short', 'HEAD').stdout.trim();
  git(have, 'update-ref', `refs/remotes/origin/${main}`, 'HEAD');
  git(have, 'checkout', '-qb', 'owner-wip');
  writeFileSync(join(have, 'wip.txt'), 'x'); git(have, 'add', '.');
  git(have, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'wip');
  const mine = prepareWorkspace(deps(have, home), 'byai-x-moe-codex', { repo, pasted: true });
  expect(existsSync(join(mine, 'wip.txt'))).toBe(false);
});
