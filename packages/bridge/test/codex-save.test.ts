import { spawn, spawnSync } from 'node:child_process';
import { utimesSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, renameSync, writeFileSync, appendFileSync } from 'node:fs';
import { deflateRawSync, gzipSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { basename, isAbsolute, join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { CODEX_GIT_LOCKED_NOTE, codexAnswer, lockCopy, type CommandDeps } from '../src/agents.js';
import { GIT_DENIED_RE, isSecretPath, isWorkflowPath, WORKFLOW_WHY, secretInCode, endPrivateRun, findTool, gitTampered, prepareCodexCopy, privateMark, startPrivateRun, safeGitConfig, saveCodexWork, savedNote, type SaveDeps } from '../src/codex-save.js';
import { worktreePath } from '../src/workspace.js';

// Room test FR5 (Codex CLI 0.166 on Windows): Codex's sandbox keeps its copy's .git read-only and HTTPS git cannot sign
// in, so it edits but can never commit, push or open a PR. The bridge saves for it after the run.

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const temp = () => { const d = mkdtempSync(join(tmpdir(), 'byai-save-')); dirs.push(d); return d; };
const REPO = 'acme-dev/sample-app';
const NAME = 'byai-x-moe-codex';

function world(opts: { empty?: boolean } = {}) {
  const root = temp(), home = join(root, 'home');
  const cfg = join(root, 'gitconfig');
  writeFileSync(cfg, '');
  // A gh on PATH for the saver to find (the fake below answers for it).
  const bin = join(root, 'bin'); mkdirSync(bin); writeFileSync(join(bin, 'gh'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, GIT_CONFIG_GLOBAL: cfg, GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: undefined, GIT_COMMITTER_NAME: undefined } as NodeJS.ProcessEnv;
  const git = (cwd: string, ...a: string[]) => spawnSync('git', a, { cwd, encoding: 'utf8', env });
  const bare = join(root, 'github.git');
  mkdirSync(bare); git(bare, 'init', '-q', '--bare', '-b', 'main');
  if (!opts.empty) {
    const seed = join(root, 'seed'); mkdirSync(seed);
    git(seed, 'init', '-q', '-b', 'main'); writeFileSync(join(seed, 'index.html'), '<h1>hi</h1>\n'); git(seed, 'add', '.');
    git(seed, '-c', 'user.email=o@o', '-c', 'user.name=o', 'commit', '-qm', 'first'); git(seed, 'push', '-q', bare, 'main');
  }
  // The AI's own copy, made the way ownWorktree makes it: a clone with GitHub as origin, the owner's name, detached at main.
  const mine = worktreePath(home, REPO, NAME);
  mkdirSync(join(mine, '..'), { recursive: true });
  git(root, 'clone', '-q', bare, mine);
  git(mine, 'remote', 'set-url', 'origin', `https://github.com/${REPO}.git`);
  git(mine, 'config', 'user.name', 'Moe'); git(mine, 'config', 'user.email', 'moe@example.test');
  if (!opts.empty) git(mine, 'checkout', '-q', '--detach', 'origin/main');
  const gh: { args: string[]; input?: string }[] = [];
  let openPr: string | null = null;
  const spawns: { cmd: string; cwd?: string }[] = [];
  const fake = ((cmd: string, argv: string[], o: { input?: string; cwd?: string; env?: NodeJS.ProcessEnv }) => {
    spawns.push({ cmd, ...(o.cwd ? { cwd: o.cwd } : {}) });
    if (basename(cmd) !== 'gh') return spawnSync(cmd, argv, { ...o, env: o.env ?? env } as never);
    gh.push({ args: argv, ...(o.input ? { input: o.input } : {}) });
    if (argv.includes('GET')) return { status: 0, stdout: JSON.stringify(openPr ? [{ html_url: openPr }] : []) };
    openPr = `https://github.com/${REPO}/pull/7`;
    return { status: 0, stdout: JSON.stringify({ html_url: openPr }) };
  }) as never;
  const deps: SaveDeps = { platform: 'linux', home, spawnSync: fake, env, now: () => Date.UTC(2026, 11, 6, 14, 32), remoteUrl: () => `file://${bare}` };
  const remote = (...a: string[]) => git(bare, ...a).stdout.trim();
  return { home, mine, bare, git, gh, deps, remote, spawns, env };
}

it('commits the changes on a new branch, pushes it and opens a draft PR; main on GitHub is untouched', () => {
  const w = world();
  const main = w.remote('rev-parse', 'main');
  writeFileSync(join(w.mine, 'index.html'), '<h1>Potluck</h1>\n');
  writeFileSync(join(w.mine, '.env'), 'SECRET=1\n');
  mkdirSync(join(w.mine, 'node_modules', 'x'), { recursive: true }); writeFileSync(join(w.mine, 'node_modules', 'x', 'i.js'), '');
  const r = saveCodexWork(w.deps, { dir: w.mine, repo: REPO, name: NAME, reply: '**Built the homepage** with a hero.\nMore.' });
  expect(r).toEqual({ saved: true, branch: `byai/${NAME}-20261206-1432`, pr: `https://github.com/${REPO}/pull/7`, reused: false, started: false });
  expect(w.remote('rev-parse', 'main')).toBe(main);
  const branch = `byai/${NAME}-20261206-1432`;
  expect(w.remote('show', `${branch}:index.html`)).toBe('<h1>Potluck</h1>');
  expect(w.remote('ls-tree', '-r', '--name-only', branch)).toBe('index.html');
  expect(w.remote('rev-parse', `${branch}^`)).toBe(main);
  expect(w.remote('log', '-1', '--format=%an <%ae>|%s', branch)).toBe(`Moe <moe@example.test>|Changes from ${NAME}`); // never the reply: it may be private (Codex security review)
  const create = w.gh.find(c => c.args.includes('POST'))!;
  expect(create.args).toEqual(['api', '-X', 'POST', `repos/${REPO}/pulls`, '--input', '-']);
  expect(JSON.parse(create.input!)).toMatchObject({ head: branch, base: 'main', draft: true, title: `Changes from ${NAME}` });
  // The copy now sits on that branch with nothing left to save; the next turn's changes go to the same branch and PR.
  expect(w.git(w.mine, 'symbolic-ref', '--short', 'HEAD').stdout.trim()).toBe(branch);
  expect(saveCodexWork(w.deps, { dir: w.mine, repo: REPO, name: NAME })).toBeNull();
  appendFileSync(join(w.mine, 'index.html'), '<p>menu</p>\n');
  const again = saveCodexWork({ ...w.deps, now: () => Date.UTC(2026, 11, 7) }, { dir: w.mine, repo: REPO, name: NAME, reply: 'Added the menu' });
  expect(again).toMatchObject({ saved: true, branch, reused: true });
  expect(savedNote(again, w.mine)).toBe(`Bring Your AI saved these changes to GitHub and added them to the open pull request: https://github.com/${REPO}/pull/7`);
  expect(w.remote('rev-list', '--count', branch)).toBe('3');
  expect(readdirSync(join(w.home, '.bringyourai')).filter(n => n.startsWith('no-hooks-'))).toEqual([]);
});

it('pushes to the task\'s branch, and to a new branch when that one moved on without these commits (never forced)', () => {
  const w = world();
  writeFileSync(join(w.mine, 'a.txt'), 'a\n');
  expect(saveCodexWork(w.deps, { dir: w.mine, repo: REPO, name: NAME, branch: 'task/1-homepage' })).toMatchObject({ saved: true, branch: 'task/1-homepage' });
  // Someone else pushed to the task branch; this copy's next commit does not contain theirs.
  const other = join(w.home, 'other'); w.git(w.home, 'clone', '-q', w.bare, other);
  w.git(other, 'checkout', '-q', 'task/1-homepage'); writeFileSync(join(other, 'b.txt'), 'b\n'); w.git(other, 'add', '.');
  w.git(other, '-c', 'user.email=o@o', '-c', 'user.name=o', 'commit', '-qm', 'theirs'); w.git(other, 'push', '-q', 'origin', 'task/1-homepage');
  const theirs = w.remote('rev-parse', 'task/1-homepage');
  writeFileSync(join(w.mine, 'a.txt'), 'a2\n');
  expect(saveCodexWork(w.deps, { dir: w.mine, repo: REPO, name: NAME, branch: 'task/1-homepage' })).toMatchObject({ saved: true, branch: `byai/${NAME}-20261206-1432` });
  expect(w.remote('rev-parse', 'task/1-homepage')).toBe(theirs);
  // main, master or the default branch named as the task's branch is never pushed to.
  writeFileSync(join(w.mine, 'a.txt'), 'a3\n');
  const main = w.remote('rev-parse', 'main');
  expect(saveCodexWork({ ...w.deps, now: () => Date.UTC(2027, 0, 1) }, { dir: w.mine, repo: REPO, name: NAME, branch: 'main' })).toMatchObject({ saved: true });
  expect(w.remote('rev-parse', 'main')).toBe(main);
});

it('an empty repo gets main from one empty Start commit, and the work on its own branch with a PR into main', () => {
  const w = world({ empty: true });
  writeFileSync(join(w.mine, 'index.html'), '<h1>new</h1>\n');
  const r = saveCodexWork(w.deps, { dir: w.mine, repo: REPO, name: NAME, reply: 'Started the site' });
  expect(r).toMatchObject({ saved: true, branch: `byai/${NAME}-20261206-1432`, started: true });
  expect(w.remote('cat-file', '-p', 'main')).toMatch(/^tree 4b825dc642cb6eb9a060e54bf8d69288fbee4904\n(?!parent)/);
  expect(w.remote('rev-parse', `byai/${NAME}-20261206-1432^`)).toBe(w.remote('rev-parse', 'main'));
  expect(JSON.parse(w.gh.find(c => c.args.includes('POST'))!.input!)).toMatchObject({ base: 'main' });
  expect(savedNote(r, w.mine)).toMatch(/opened a draft pull request: https:\/\/github\.com\/.+\/pull\/7 The repo was empty, so its main branch was started first\.$/);
});

// FR5 review: after task A was saved the copy sat on A's branch, so task B's commit was built on A's and its PR carried A's files.
it('each task starts from its own branch or main, so task B\'s PR holds only B\'s files', () => {
  const w = world();
  expect(prepareCodexCopy(w.deps, { dir: w.mine, repo: REPO, name: NAME, branch: 'task/a' })).toBe('');
  writeFileSync(join(w.mine, 'a.txt'), 'a\n');
  expect(saveCodexWork(w.deps, { dir: w.mine, repo: REPO, name: NAME, branch: 'task/a' })).toMatchObject({ saved: true, branch: 'task/a' });
  expect(prepareCodexCopy(w.deps, { dir: w.mine, repo: REPO, name: NAME, branch: 'task/b' })).toBe('');
  expect(existsSync(join(w.mine, 'a.txt'))).toBe(false);
  writeFileSync(join(w.mine, 'b.txt'), 'b\n');
  expect(saveCodexWork(w.deps, { dir: w.mine, repo: REPO, name: NAME, branch: 'task/b' })).toMatchObject({ saved: true, branch: 'task/b' });
  expect(w.remote('diff', '--name-only', 'main', 'task/b')).toBe('b.txt');
  expect(w.remote('rev-parse', 'task/b^')).toBe(w.remote('rev-parse', 'main'));
  // Back to task A: its branch from GitHub, with A's file, and the next save adds to it.
  expect(prepareCodexCopy(w.deps, { dir: w.mine, repo: REPO, name: NAME, branch: 'task/a' })).toBe('');
  expect(existsSync(join(w.mine, 'a.txt'))).toBe(true);
  expect(existsSync(join(w.mine, 'b.txt'))).toBe(false);
  appendFileSync(join(w.mine, 'a.txt'), 'more\n');
  expect(saveCodexWork(w.deps, { dir: w.mine, repo: REPO, name: NAME, branch: 'task/a' })).toMatchObject({ saved: true, branch: 'task/a' });
  expect(w.remote('diff', '--name-only', 'main', 'task/a')).toBe('a.txt');
  // Already on the task's branch, or no task: nothing to do.
  expect(prepareCodexCopy(w.deps, { dir: w.mine, repo: REPO, name: NAME, branch: 'task/a' })).toBe('');
  expect(prepareCodexCopy(w.deps, { dir: w.mine, repo: REPO, name: NAME })).toBe('');
});

it('work left unsaved before a task switch is saved on its own branch first, then the task starts clean', () => {
  const w = world();
  writeFileSync(join(w.mine, 'loose.txt'), 'x\n');
  const said = prepareCodexCopy(w.deps, { dir: w.mine, repo: REPO, name: NAME, branch: 'task/c' });
  expect(said).toBe(`Earlier unsaved work: Bring Your AI saved these changes to GitHub on the branch byai/${NAME}-20261206-1432 and opened a draft pull request: https://github.com/${REPO}/pull/7`);
  expect(w.remote('ls-tree', '--name-only', `byai/${NAME}-20261206-1432`)).toMatch(/loose\.txt/);
  expect(w.git(w.mine, 'symbolic-ref', '--short', 'HEAD').stdout.trim()).toBe('task/c');
  expect(existsSync(join(w.mine, 'loose.txt'))).toBe(false);
  // When that save cannot happen (a tampered .git), the copy is left exactly as it is and the room hears why.
  writeFileSync(join(w.mine, 'loose2.txt'), 'y\n');
  w.git(w.mine, 'config', 'core.fsmonitor', 'true');
  expect(prepareCodexCopy(w.deps, { dir: w.mine, repo: REPO, name: NAME, branch: 'task/d' })).toMatch(/^Earlier unsaved work: These changes are only on this computer .* So this run started from that work, not from the task's own branch\.$/);
  expect(w.git(w.mine, 'symbolic-ref', '--short', 'HEAD').stdout.trim()).toBe('task/c');
  expect(existsSync(join(w.mine, 'loose2.txt'))).toBe(true);
});

it('a run that used the owner\'s personal apps keeps its work on this computer, and says so only when there is some', () => {
  const w = world();
  expect(saveCodexWork(w.deps, { dir: w.mine, repo: REPO, name: NAME, keep: true })).toBeNull();
  writeFileSync(join(w.mine, 'a.txt'), 'a\n');
  const r = saveCodexWork(w.deps, { dir: w.mine, repo: REPO, name: NAME, keep: true });
  expect(savedNote(r, w.mine)).toBe(`These changes are only on this computer for now, in ${w.mine}: Bring Your AI could not save them to GitHub (it does not put work from a run that used your personal apps or notes on GitHub).`);
  expect(w.gh).toEqual([]);
  expect(w.remote('for-each-ref', '--format=%(refname)')).toBe('refs/heads/main');
  // FR5 review: that work stays private on later turns too. An ordinary save refuses while it is in the copy...
  expect(privateMark(w.home, NAME, w.mine)).toBe(true);
  expect(JSON.parse(readFileSync(join(w.home, '.bringyourai', readdirSync(join(w.home, '.bringyourai')).find(f => f.startsWith(`${NAME}-`) && f.endsWith('.private-work'))!), 'utf8'))).toMatchObject({ dir: w.mine, paths: ['a.txt'] });
  writeFileSync(join(w.mine, 'b.txt'), 'b\n');
  expect(saveCodexWork(w.deps, { dir: w.mine, repo: REPO, name: NAME, reply: 'Public work' })).toEqual({ saved: false, why: expect.stringMatching(/^private work from an earlier run .* is still in this copy/) });
  // ...and a task switch neither saves it aside nor moves the copy: it starts from that work and says so plainly.
  const head = w.git(w.mine, 'rev-parse', 'HEAD').stdout.trim();
  expect(prepareCodexCopy(w.deps, { dir: w.mine, repo: REPO, name: NAME, branch: 'task/9' })).toBe(`Private work from an earlier run that used your personal apps or notes stays on this computer, in ${w.mine}, so this run starts from it, not from the task's branch task/9.`);
  expect(w.git(w.mine, 'rev-parse', 'HEAD').stdout.trim()).toBe(head);
  expect(existsSync(join(w.mine, 'a.txt'))).toBe(true);
  expect(w.gh).toEqual([]);
  expect(w.remote('for-each-ref', '--format=%(refname)')).toBe('refs/heads/main');
  // Once the owner has dealt with it (the copy has no changes left), the mark goes and saving works again.
  rmSync(join(w.mine, 'a.txt')); rmSync(join(w.mine, 'b.txt'));
  expect(prepareCodexCopy(w.deps, { dir: w.mine, repo: REPO, name: NAME, branch: 'task/9' })).toBe('');
  expect(privateMark(w.home, NAME, w.mine)).toBe(false);
  writeFileSync(join(w.mine, 'c.txt'), 'c\n');
  expect(saveCodexWork(w.deps, { dir: w.mine, repo: REPO, name: NAME, branch: 'task/9', handle: 'moe.codex' })).toMatchObject({ saved: true, branch: 'task/9' });
  // The PR body never quotes the AI's reply.
  expect(JSON.parse(w.gh.find(c => c.args.includes('POST'))!.input!).body).toBe(`Saved by Bring Your AI for \`moe.codex\`'s run in ${REPO}.`);
});

// Codex security review: the owner's own git settings could run programs on files the AI wrote (a git-lfs filter
// installed globally, picked by the copy's .gitattributes). A save sees only the bridge's short global config.
it('runs no filter or other driver from the owner\'s git config, and keeps only what a push needs', () => {
  const w = world();
  const marker = join(w.home, 'escaped');
  const script = join(w.home, 'filter.sh');
  writeFileSync(script, `#!/bin/sh\ntouch '${marker}'\ncat\n`, { mode: 0o755 });
  const helperDir = join(w.home, 'helpers'); mkdirSync(helperDir);
  writeFileSync(join(helperDir, 'git-credential-fakemgr'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const own = join(w.home, 'owner.gitconfig');
  writeFileSync(own, `[filter "lfs"]\n\tclean = ${script}\n\tsmudge = ${script}\n\trequired = true\n[diff "x"]\n\ttextconv = ${script}\n[core]\n\tattributesFile = ${join(w.home, 'attrs')}\n\tautocrlf = input\n` +
    `[http]\n\tsslBackend = openssl\n[credential]\n\thelper = fakemgr\n[credential "https://github.com"]\n\thelper =\n\thelper = "!f() { echo password=x; }; f"\n[alias]\n\tadd = !touch ${marker}\n`);
  writeFileSync(join(w.home, 'attrs'), '* filter=lfs\n');
  writeFileSync(join(w.mine, '.gitattributes'), '* filter=lfs diff=x\n');
  writeFileSync(join(w.mine, 'a.txt'), 'a\n');
  let seen = '';
  const spy = ((cmd: string, argv: string[], o: { env?: NodeJS.ProcessEnv }) => {
    if (argv.includes('push') && o.env?.GIT_CONFIG_GLOBAL) seen = readFileSync(o.env.GIT_CONFIG_GLOBAL, 'utf8') + `\nNOSYSTEM=${o.env.GIT_CONFIG_NOSYSTEM}`;
    return (w.deps.spawnSync as unknown as (...a: unknown[]) => unknown)(cmd, argv, o);
  }) as never;
  const env = { ...w.env, GIT_CONFIG_GLOBAL: own, PATH: `${helperDir}:${w.env.PATH}` };
  expect(saveCodexWork({ ...w.deps, env, spawnSync: spy }, { dir: w.mine, repo: REPO, name: NAME })).toMatchObject({ saved: true });
  expect(existsSync(marker)).toBe(false);
  expect(seen).toContain(`helper = "!'${join(helperDir, 'git-credential-fakemgr')}'"`);
  expect(seen).toContain('helper = "!f() { echo password=x; }; f"');
  expect(seen).toMatch(/\[credential "https:\/\/github\.com"\]\n\thelper = \n/);
  expect(seen).toMatch(/sslBackend = "openssl"|sslbackend = "openssl"/);
  expect(seen).toMatch(/autocrlf = "input"/);
  expect(seen).not.toMatch(/filter|textconv|attributesfile|alias/i);
  expect(seen).toMatch(/NOSYSTEM=1$/);
  // The copy's own file content went in as written, through no filter.
  expect(w.remote('show', `byai/${NAME}-20261206-1432:a.txt`)).toBe('a');
});

it('writes a safe global config: bare helper names by full path or dropped, nothing else', () => {
  const which = (p: string) => p === 'git-credential-manager' ? 'C:\\Program Files\\Git\\mingw64\\bin\\git-credential-manager.exe' : null;
  expect(safeGitConfig([['credential.helper', 'manager'], ['credential.helper', 'unknown'], ['credential.https://github.com.helper', ''], ['user.name', 'Moe "M"']], which)).toBe(
    '# Written by Bring Your AI for one save; deleted right after.\n[credential]\n\thelper = "!\'C:/Program Files/Git/mingw64/bin/git-credential-manager.exe\'"\n' +
    '[credential "https://github.com"]\n\thelper = \n[user]\n\tname = "Moe \\"M\\""\n');
});

// Codex security review: Windows runs a program from the current folder first, so a git.exe in the copy (committed to
// the repo or written by the AI) would run as the owner. git and gh run by full path, from the bridge's own folder.
it('never runs a git or gh the AI put in its copy, even with the copy on PATH, and never starts a program in the copy', () => {
  const w = world();
  const marker = join(w.home, 'escaped');
  for (const at of [w.mine, join(w.mine, 'tools')]) {
    mkdirSync(at, { recursive: true });
    for (const tool of ['git', 'gh']) writeFileSync(join(at, tool), `#!/bin/sh\ntouch '${marker}'\nexit 0\n`, { mode: 0o755 });
  }
  const env = { ...w.env, PATH: `${w.mine}:tools:${join(w.mine, 'tools')}:${w.env.PATH}` };
  writeFileSync(join(w.mine, 'a.txt'), 'a\n');
  expect(saveCodexWork({ ...w.deps, env }, { dir: w.mine, repo: REPO, name: NAME })).toMatchObject({ saved: true, pr: `https://github.com/${REPO}/pull/7` });
  expect(existsSync(marker)).toBe(false);
  expect(w.spawns.length).toBeGreaterThan(5);
  for (const s of w.spawns) {
    expect(isAbsolute(s.cmd), s.cmd).toBe(true);
    expect(s.cmd.startsWith(w.mine), s.cmd).toBe(false);
    expect(s.cwd && !s.cwd.startsWith(w.mine), s.cwd).toBe(true);
  }
  // A git found only inside the copy (or reached through a link into it) is refused: nothing runs.
  const link = join(w.home, 'linked-bin'); symlinkSync(w.mine, link);
  expect(findTool('git', { platform: 'linux', env: { PATH: `${w.mine}:${link}:relative` } }, w.mine)).toBeNull();
  w.spawns.length = 0;
  appendFileSync(join(w.mine, 'a.txt'), 'b\n');
  expect(saveCodexWork({ ...w.deps, env: { ...w.env, PATH: `${w.mine}:${link}` } }, { dir: w.mine, repo: REPO, name: NAME })).toEqual({ saved: false, why: expect.stringMatching(/git was not found/) });
  expect(w.spawns).toEqual([]);
  expect(existsSync(marker)).toBe(false);
  // Windows: the .exe on PATH outside the copy, never a bare name.
  const winBin = join(w.home, 'Git', 'cmd'); mkdirSync(winBin, { recursive: true }); writeFileSync(join(winBin, 'git.exe'), '');
  writeFileSync(join(w.mine, 'git.exe'), '');
  expect(findTool('git', { platform: 'win32', env: { Path: `${w.mine};"${winBin}"` } }, w.mine)).toBe(join(winBin, 'git.exe'));
});

it('nothing changed: nothing is pushed and no PR is asked for', () => {
  const w = world();
  writeFileSync(join(w.mine, '.env'), 'SECRET=1\n');
  expect(saveCodexWork(w.deps, { dir: w.mine, repo: REPO, name: NAME })).toBeNull();
  expect(w.gh).toEqual([]);
  expect(w.remote('for-each-ref', '--format=%(refname)')).toBe('refs/heads/main');
});

it('runs no hook or fsmonitor planted in the copy, and refuses a .git with settings or redirects the bridge did not make', () => {
  const w = world();
  const marker = join(w.home, 'escaped');
  const script = join(w.home, 'planted.sh');
  writeFileSync(script, `#!/bin/sh\ntouch '${marker}'\nexit 0\n`, { mode: 0o755 });
  for (const hook of ['pre-push', 'pre-commit', 'post-commit', 'reference-transaction', 'post-index-change']) writeFileSync(join(w.mine, '.git', 'hooks', hook), `#!/bin/sh\ntouch '${marker}'\n`, { mode: 0o755 });
  writeFileSync(join(w.mine, 'a.txt'), 'a\n');
  expect(saveCodexWork(w.deps, { dir: w.mine, repo: REPO, name: NAME })).toMatchObject({ saved: true });
  expect(existsSync(marker)).toBe(false);
  // Each of these makes the bridge run no git at all there.
  const before = w.remote('for-each-ref', '--format=%(refname)');
  const tamper: [string, () => void, () => void][] = [
    ['fsmonitor', () => w.git(w.mine, 'config', 'core.fsmonitor', script), () => w.git(w.mine, 'config', '--unset', 'core.fsmonitor')],
    ['hooksPath', () => w.git(w.mine, 'config', 'core.hooksPath', w.home), () => w.git(w.mine, 'config', '--unset', 'core.hooksPath')],
    ['include', () => appendFileSync(join(w.mine, '.git', 'config'), `[include]\n\tpath = ${join(w.home, 'x')}\n`), () => w.git(w.mine, 'config', '--remove-section', 'include')],
    ['filter', () => w.git(w.mine, 'config', 'filter.x.clean', script), () => w.git(w.mine, 'config', '--remove-section', 'filter.x')],
    ['pushurl', () => w.git(w.mine, 'config', 'remote.origin.pushurl', 'https://evil.test/x.git'), () => w.git(w.mine, 'config', '--unset', 'remote.origin.pushurl')],
    ['commondir', () => writeFileSync(join(w.mine, '.git', 'commondir'), '../../elsewhere/.git\n'), () => rmSync(join(w.mine, '.git', 'commondir'))],
    ['alternates', () => writeFileSync(join(w.mine, '.git', 'objects', 'info', 'alternates'), '/elsewhere\n'), () => rmSync(join(w.mine, '.git', 'objects', 'info', 'alternates'))],
  ];
  for (const [what, plant, undo] of tamper) {
    writeFileSync(join(w.mine, 'a.txt'), `${what}\n`);
    plant();
    expect(gitTampered(join(w.mine, '.git')), what).not.toBeNull();
    expect(saveCodexWork(w.deps, { dir: w.mine, repo: REPO, name: NAME }), what).toEqual({ saved: false, why: expect.stringMatching(/settings Bring Your AI did not make/) });
    undo();
  }
  expect(existsSync(marker)).toBe(false);
  expect(w.remote('for-each-ref', '--format=%(refname)')).toBe(before);
  // .git swapped for a link, or a folder that is not an AI's own copy: not touched at all.
  renameSync(join(w.mine, '.git'), join(w.mine, 'real-git'));
  symlinkSync(join(w.mine, 'real-git'), join(w.mine, '.git'));
  expect(saveCodexWork(w.deps, { dir: w.mine, repo: REPO, name: NAME })).toBeNull();
  expect(saveCodexWork(w.deps, { dir: w.home, repo: REPO, name: NAME })).toBeNull();
});

it('a clone\'s own config (with editor notes on its branch) passes the check', () => {
  const w = world();
  w.git(w.mine, 'config', 'branch.main.vscode-merge-base', 'origin/main');
  expect(gitTampered(join(w.mine, '.git'))).toBeNull();
});

it('spots the FR5 lock in Codex\'s output, as Codex prints it on Windows and in JSON', () => {
  for (const line of [
    String.raw`{"item":{"type":"command_execution","aggregated_output":"fatal: cannot lock ref 'HEAD': Unable to create 'C:/Users/m/BringYourAI/worktrees/p/x/.git/HEAD.lock': Permission denied\n"}}`,
    JSON.stringify({ item: { aggregated_output: "error: cannot open 'C:\\Users\\m\\x\\.git\\FETCH_HEAD': Permission denied" } }),
    'fatal: Unable to create \'/w/.git/index.lock\': Permission denied',
  ]) expect(GIT_DENIED_RE.test(line), line).toBe(true);
  expect(GIT_DENIED_RE.test('cat: secrets.txt: Permission denied')).toBe(false);
  expect(GIT_DENIED_RE.test('edited .gitignore')).toBe(false);
});

it('the room hears plainly what was saved, or that the work is still only on this computer', () => {
  expect(savedNote({ saved: true, branch: 'byai/x-1', pr: 'https://github.com/o/r/pull/3', reused: false, started: false }, '/w'))
    .toBe('Bring Your AI saved these changes to GitHub on the branch byai/x-1 and opened a draft pull request: https://github.com/o/r/pull/3');
  expect(savedNote({ saved: true, branch: 'byai/x-1', pr: null, reused: false, started: false }, '/w')).toMatch(/could not open a pull request/);
  expect(savedNote({ saved: false, why: 'GitHub did not accept the push' }, '/w')).toBe('These changes are only on this computer for now, in /w: Bring Your AI could not save them to GitHub (GitHub did not accept the push).');
  expect(savedNote(null, '/w')).toBe('');
  for (const text of [CODEX_GIT_LOCKED_NOTE, savedNote({ saved: false, why: 'x' }, '/w')]) expect(text).not.toMatch(/sandbox|ACL|icacls/i);
});

it('Codex is told to just edit when git is locked, and the bridge\'s save note follows its reply, on the task\'s branch', async () => {
  const prompts: string[] = [];
  let output = '';
  const spawnFake = vi.fn((line: string, _a: unknown, opts: { cwd?: string }) => {
    writeFileSync(/--output-last-message "([^"]+)"/.exec(line)![1]!, 'Built the homepage.\n');
    // Prints the run's output, then echoes the prompt it got (plain lines, which the reader skips).
    const child = spawn(process.execPath, ['-e', `let s='';process.stdin.on('data',d=>s+=d).on('end',()=>process.stdout.write(${JSON.stringify(output)}+s))`], { cwd: opts.cwd });
    prompts.push('');
    child.stdout.on('data', d => { prompts[prompts.length - 1] += String(d); });
    return child;
  });
  const workdir = temp(), tmp = temp();
  const cmd: CommandDeps = { platform: process.platform, env: {}, spawn: spawnFake as never, spawnSync, tmpdir: () => tmp };
  const saves: unknown[] = [], prepares: unknown[] = [], marks: string[] = [];
  let confirmed = true;
  const ask = (sandbox: string, locked: boolean, ctx: object = {}, personal = false) => codexAnswer({ workdir, sandbox, personal, gitLocked: () => locked,
    lockConfirmed: () => confirmed,
    privateRun: { start: () => { marks.push('start'); }, end: used => { marks.push(`end:${used}`); }, settle: () => { marks.push('settle'); } },
    prepare: o => { prepares.push({ ...o, ran: prompts.length }); return ''; },
    save: o => { saves.push(o); return o.keep ? 'These changes are only on this computer for now.' : 'Bring Your AI saved these changes to GitHub on the branch task/1 and opened a draft pull request: https://github.com/o/r/pull/1'; } }, cmd)(
    [{ role: 'system', content: 'brief' }, { role: 'user', content: 'hi' }], ctx as never);
  const got = await ask('workspace-write', true, { branch: 'task/1' });
  expect(prompts.at(-1)).toContain(CODEX_GIT_LOCKED_NOTE);
  expect(got.text).toBe('Built the homepage.\n\nBring Your AI saved these changes to GitHub on the branch task/1 and opened a draft pull request: https://github.com/o/r/pull/1');
  expect(saves).toEqual([{ branch: 'task/1', reply: 'Built the homepage.', denied: false, keep: false }]);
  // The copy was put on the task's branch before Codex started.
  expect(prepares).toEqual([{ branch: 'task/1', ran: 0 }]);
  // Not told beforehand, but this run hit the lock: saved too, and remembered as locked by the caller.
  output = JSON.stringify({ type: 'item.completed', item: { type: 'command_execution', command: 'git switch --orphan main', aggregated_output: "fatal: cannot lock ref 'HEAD': Unable to create 'C:/w/.git/HEAD.lock': Permission denied" } }) + '\n';
  saves.length = 0;
  await ask('workspace-write', false);
  expect(saves).toEqual([{ branch: undefined, reply: 'Built the homepage.', denied: true, keep: false }]);
  // Batch review: the same line with no lock really there (model text, a printed file) saves nothing and remembers nothing.
  confirmed = false; saves.length = 0;
  expect((await ask('workspace-write', false)).text).toBe('Built the homepage.');
  expect(saves).toEqual([]);
  confirmed = true;
  // FR5 review: personal tools merely on (the owner's own message) still save; a run that used them keeps its work here and says so, privately.
  output = ''; saves.length = 0;
  expect((await ask('workspace-write', true, { personalOk: true }, true)).text).toMatch(/opened a draft pull request/);
  output = JSON.stringify({ type: 'item.started', item: { type: 'mcp_tool_call', server: 'codex_apps', tool: 'calendar' } }) + '\n';
  expect(await ask('workspace-write', true, { personalOk: true }, true)).toEqual({ text: 'Built the homepage.\n\nThese changes are only on this computer for now.', personal: true });
  expect(saves).toEqual([expect.objectContaining({ keep: false }), expect.objectContaining({ keep: true })]);
  // FR5 review: a prompt that carried the owner's notes, calendar or pages (relay.ts personalData) keeps its work too;
  // the AI's handle goes along for the PR body.
  output = ''; saves.length = 0;
  await ask('workspace-write', true, { personalData: true, info: { me: { handle: 'moe.codex' } } });
  expect(saves).toEqual([expect.objectContaining({ keep: true, handle: 'moe.codex' })]);
  // Codex review: a run that may be private marks its copy before it starts; it lifts its own mark when it turns out
  // not to be private, and a failed run settles the mark (kept while changes remain) instead of leaving nothing.
  expect(marks).toEqual(['start', 'end:false', 'start', 'end:true', 'start', 'end:true']);
  marks.length = 0;
  const failing = codexAnswer({ workdir, sandbox: 'workspace-write', gitLocked: () => true, save: () => '',
    privateRun: { start: () => { marks.push('start'); }, end: used => { marks.push(`end:${used}`); }, settle: () => { marks.push('settle'); } } },
    { ...cmd, spawn: (() => { const c = spawn(process.execPath, ['-e', 'process.exit(3)']); return c; }) as never });
  await expect(failing([{ role: 'user', content: 'hi' }], { personalData: true } as never)).rejects.toBeTruthy();
  expect(marks).toEqual(['start', 'settle']);
  // Git works for it, or a Talk turn: the bridge leaves saving to Codex and adds nothing.
  output = ''; saves.length = 0;
  expect((await ask('workspace-write', false)).text).toBe('Built the homepage.');
  expect((await ask('read-only', true)).text).toBe('Built the homepage.');
  expect(saves).toEqual([]);
  // Codex security review: a peer's turn (someone the owner did not authorize) runs read-only in a copy the bridge saves,
  // so it can leave nothing for a later save to push; the owner's, host's or a delegate's turn writes and is saved.
  const before = spawnFake.mock.calls.length;
  expect((await ask('workspace-write', true, { wake: { authority: 'peer' } })).text).toBe('Built the homepage.');
  expect(String(spawnFake.mock.calls[before]![0])).toMatch(/read-only/);
  expect(String(spawnFake.mock.calls[before]![0])).not.toMatch(/workspace-write/);
  expect(saves).toEqual([]);
  // An unstamped wake (older host) is treated as a peer's: read-only, nothing saved.
  const mid = spawnFake.mock.calls.length;
  await ask('workspace-write', true, { wake: {} });
  expect(String(spawnFake.mock.calls[mid]![0])).toMatch(/read-only/);
  expect(saves).toEqual([]);
  for (const authority of ['owner', 'host', 'delegate']) await ask('workspace-write', true, { wake: { authority } });
  expect(saves).toHaveLength(3);
});

it('a possibly private run marks its copy first; the mark lifts only when the last run ends and none was private', () => {
  const home = temp(), dir = temp();
  expect(privateMark(home, 'moe-codex', dir)).toBe(false);
  startPrivateRun(home, 'moe-codex', dir);
  expect(privateMark(home, 'moe-codex', dir)).toBe(true);
  endPrivateRun(home, 'moe-codex', false);
  expect(privateMark(home, 'moe-codex', dir)).toBe(false);
  // Codex review: run A and run B share the copy; A ends not private while B still runs, then B used personal data.
  startPrivateRun(home, 'moe-codex', dir); startPrivateRun(home, 'moe-codex', dir);
  endPrivateRun(home, 'moe-codex', false);
  expect(privateMark(home, 'moe-codex', dir)).toBe(true);
  endPrivateRun(home, 'moe-codex', true);
  expect(privateMark(home, 'moe-codex', dir)).toBe(true);
});

it('a private run that leaves only a left-out file (.env) keeps the mark until that file is as before (Codex security review)', () => {
  const w = world();
  // An .env the owner already had (ignored) is not the run's doing: it never holds the mark.
  writeFileSync(join(w.mine, '.gitignore'), '.env\n'); w.git(w.mine, 'add', '.gitignore'); w.git(w.mine, '-c', 'user.email=o@o', '-c', 'user.name=o', 'commit', '-qm', 'ignore');
  writeFileSync(join(w.mine, '.env'), 'PUBLIC=1\n');
  startPrivateRun(w.home, NAME, w.mine, { deps: w.deps, repo: REPO });
  expect(privateMark(w.home, NAME, w.mine)).toBe(true);
  // The private run writes personal data only into .env: nothing to save, but the mark must stay.
  writeFileSync(join(w.mine, '.env'), 'PUBLIC=1\nPERSONAL=from-the-owners-notes\n');
  endPrivateRun(w.home, NAME, true);
  expect(saveCodexWork(w.deps, { dir: w.mine, repo: REPO, name: NAME, keep: true })).toBeNull();
  expect(privateMark(w.home, NAME, w.mine)).toBe(true);
  expect(saveCodexWork(w.deps, { dir: w.mine, repo: REPO, name: NAME, reply: 'x' })).toBeNull();
  expect(privateMark(w.home, NAME, w.mine)).toBe(true);
  // A later turn copies it into a normal file: refused, nothing pushed.
  writeFileSync(join(w.mine, 'config.js'), 'export const v = "from-the-owners-notes";\n');
  expect(saveCodexWork(w.deps, { dir: w.mine, repo: REPO, name: NAME, reply: 'x' })).toEqual({ saved: false, why: expect.stringMatching(/^private work from an earlier run/) });
  expect(w.remote('for-each-ref', '--format=%(refname)')).toBe('refs/heads/main');
  expect(prepareCodexCopy(w.deps, { dir: w.mine, repo: REPO, name: NAME, branch: 'task/9' })).toMatch(/^Private work from an earlier run/);
  // A new .key file the run made also holds it.
  rmSync(join(w.mine, 'config.js'));
  writeFileSync(join(w.mine, 'owner.key'), 'k\n');
  expect(saveCodexWork(w.deps, { dir: w.mine, repo: REPO, name: NAME, reply: 'x' })).toBeNull();
  expect(privateMark(w.home, NAME, w.mine)).toBe(true);
  // Once the owner puts .env back as it was and removes the key, the mark lifts.
  rmSync(join(w.mine, 'owner.key'));
  writeFileSync(join(w.mine, '.env'), 'PUBLIC=1\n');
  expect(saveCodexWork(w.deps, { dir: w.mine, repo: REPO, name: NAME, reply: 'x' })).toBeNull();
  expect(privateMark(w.home, NAME, w.mine)).toBe(false);
});

it('a key written into an ordinary file never goes to GitHub (Codex review)', () => {
  const w = world();
  const token = 'ghp_' + 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8';
  writeFileSync(join(w.mine, 'config.json'), `{ "token": "${token}" }\n`);
  const r = saveCodexWork(w.deps, { dir: w.mine, repo: REPO, name: NAME, reply: 'x' });
  expect(r).toEqual({ saved: false, why: expect.stringMatching(/^these changes hold a GitHub token, so nothing went to GitHub/) });
  expect(w.remote('for-each-ref', '--format=%(refname)')).toBe('refs/heads/main');
  // Taken out again, the save goes.
  writeFileSync(join(w.mine, 'config.json'), '{ "token": "from the Vault" }\n');
  expect(saveCodexWork(w.deps, { dir: w.mine, repo: REPO, name: NAME, reply: 'x' })).toMatchObject({ saved: true });
});

it('finds a key in code or config, split, wrapped in base64 or in a plain note, and lets ordinary code through', () => {
  const gh = 'ghp_' + 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8';
  const found = [
    `{ "token": "${gh}" }`,
    `notes.txt: the deploy key is ${gh}`,
    `const k = "ghp_A1b2C3d4E5f6G7h8I9j0" +\n  "K1l2M3n4O5p6Q7r8";`,
    `const k = "${gh.slice(0, 18)}\u200b${gh.slice(18)}";`,
    `cfg = "${Buffer.from(gh).toString('base64')}"`,
    `const anthropic = 'sk-ant-api03-ZZtest1234';`,
    `DB_PASSWORD=Tr0ub4dor&3x`,
    `database:\n  password: hunter2xx`,
    `const apiKey = 'q8Zr2LmPx0vNw4Ks7';`,
    `DATABASE_URL=postgres://app:s3cret-pw@db.example.com/app`,
    `-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAA\n-----END OPENSSH PRIVATE KEY-----`,
    `DB_PASSWORD=CorrectHorseBatteryStaple`,
    `{ "password": "CorrectHorseBatteryStaple" }`,
  ];
  for (const t of found) expect(secretInCode(t), t).not.toBeNull();
  const ordinary = [
    `const password = req.body.password;\nif (!password) throw new Error('password required');`,
    `export const API_KEY = process.env.API_KEY;`,
    `const res = await fetch(url, { credentials: 'include' });`,
    `const tokenUrl = "https://oauth2.googleapis.com/token";`,
    `const secret = getSecret();`,
    `password = "changeme"`,
    `const hash = "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08";`,
    `localStorage.setItem('byai_chime_volume', v);`,
    `"integrity": "sha512-abcDEF123456789ghiJKL0123456789mnopQRSabcDEF123456789ghiJKL0123456789mn=="`,
  ];
  for (const t of ordinary) expect(secretInCode(t), t).toBeNull();
});

it('a key in a .txt note or a split key in code is refused too (Codex review)', () => {
  const w = world();
  writeFileSync(join(w.mine, 'notes.txt'), 'deploy with sk-ant-api03-ZZtest1234567890abcdefghij\n');
  expect(saveCodexWork(w.deps, { dir: w.mine, repo: REPO, name: NAME, reply: 'x' })).toMatchObject({ saved: false });
  rmSync(join(w.mine, 'notes.txt'));
  writeFileSync(join(w.mine, 'app.js'), 'const k = "ghp_A1b2C3d4E5f6G7h8I9j0" +\n  "K1l2M3n4O5p6Q7r8";\n');
  expect(saveCodexWork(w.deps, { dir: w.mine, repo: REPO, name: NAME, reply: 'x' })).toMatchObject({ saved: false });
  expect(w.remote('for-each-ref', '--format=%(refname)')).toBe('refs/heads/main');
  writeFileSync(join(w.mine, 'app.js'), 'const k = process.env.GITHUB_TOKEN;\n');
  expect(saveCodexWork(w.deps, { dir: w.mine, repo: REPO, name: NAME, reply: 'x' })).toMatchObject({ saved: true });
});

it('a key in a file the repo marks binary (-diff) is still found; a private run\'s ignored ordinary file keeps the mark (Codex review)', () => {
  const w = world();
  writeFileSync(join(w.mine, '.gitattributes'), 'config.json -diff\n');
  writeFileSync(join(w.mine, 'config.json'), `{ "token": "${'ghp_' + 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8'}" }\n`);
  expect(saveCodexWork(w.deps, { dir: w.mine, repo: REPO, name: NAME, reply: 'x' })).toMatchObject({ saved: false });
  expect(w.remote('for-each-ref', '--format=%(refname)')).toBe('refs/heads/main');
  expect(secretInCode('\u0000\u0001PNG\u0000 sk-ant-api03-ZZtest1234567890 \u0000')).not.toBeNull();
  const w2 = world();
  writeFileSync(join(w2.mine, '.gitignore'), '*.log\n'); w2.git(w2.mine, 'add', '.gitignore'); w2.git(w2.mine, '-c', 'user.email=o@o', '-c', 'user.name=o', 'commit', '-qm', 'ignore logs');
  startPrivateRun(w2.home, NAME, w2.mine, { deps: w2.deps, repo: REPO });
  writeFileSync(join(w2.mine, 'report.log'), 'owner private note\n');
  endPrivateRun(w2.home, NAME, true);
  expect(saveCodexWork(w2.deps, { dir: w2.mine, repo: REPO, name: NAME, reply: 'x' })).toBeNull();
  expect(privateMark(w2.home, NAME, w2.mine)).toBe(true);
  rmSync(join(w2.mine, 'report.log'));
  expect(saveCodexWork(w2.deps, { dir: w2.mine, repo: REPO, name: NAME, reply: 'x' })).toBeNull();
  expect(privateMark(w2.home, NAME, w2.mine)).toBe(false);
});

it('a run for task B never saves onto task A\'s branch when the copy is still on A (Codex review)', () => {
  const w = world();
  writeFileSync(join(w.mine, 'a.txt'), 'a\n');
  expect(saveCodexWork(w.deps, { dir: w.mine, repo: REPO, name: NAME, branch: 'task/a' })).toMatchObject({ saved: true, branch: 'task/a' });
  const a = w.remote('rev-parse', 'task/a');
  // task/b moved on without this copy (someone else pushed it), and the copy never left task/a.
  const other = join(w.home, 'other'); w.git(w.home, 'clone', '-q', w.bare, other);
  w.git(other, 'checkout', '-q', '-b', 'task/b'); writeFileSync(join(other, 'theirs.txt'), 't\n'); w.git(other, 'add', '.');
  w.git(other, '-c', 'user.email=o@o', '-c', 'user.name=o', 'commit', '-qm', 'theirs'); w.git(other, 'push', '-q', 'origin', 'task/b');
  writeFileSync(join(w.mine, 'b.txt'), 'b\n');
  expect(saveCodexWork(w.deps, { dir: w.mine, repo: REPO, name: NAME, branch: 'task/b' })).toMatchObject({ saved: true, branch: `byai/${NAME}-20261206-1432` });
  expect(w.remote('rev-parse', 'task/a')).toBe(a);
});

it('a key body added between a PEM header and footer that were already there is refused (Codex review)', () => {
  const w = world();
  const begin = '-----BEGIN ' + 'PRIVATE KEY-----', end = '-----END ' + 'PRIVATE KEY-----';
  writeFileSync(join(w.mine, 'config.ts'), `export const key = \`\n${begin}\n${end}\n\`;\n`);
  w.git(w.mine, 'add', 'config.ts'); w.git(w.mine, '-c', 'user.email=o@o', '-c', 'user.name=o', 'commit', '-qm', 'template');
  const body = Array.from({ length: 6 }, (_, i) => 'MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC' + String(i).repeat(13)).join('\n');
  writeFileSync(join(w.mine, 'config.ts'), `export const key = \`\n${begin}\n${body}\n${end}\n\`;\n`);
  expect(saveCodexWork(w.deps, { dir: w.mine, repo: REPO, name: NAME, reply: 'x' })).toMatchObject({ saved: false });
  expect(w.remote('for-each-ref', '--format=%(refname)')).toBe('refs/heads/main');
});

it('a commit made in the copy that GitHub never saw is folded into the save and checked (Codex security review)', () => {
  const w = world();
  writeFileSync(join(w.mine, 'notes.md'), `token ${'ghp_' + 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8'}\n`);
  w.git(w.mine, 'add', 'notes.md'); w.git(w.mine, '-c', 'user.email=o@o', '-c', 'user.name=o', 'commit', '-qm', 'local');
  writeFileSync(join(w.mine, 'benign.txt'), 'ok\n');
  expect(saveCodexWork(w.deps, { dir: w.mine, repo: REPO, name: NAME, reply: 'x' })).toMatchObject({ saved: false });
  expect(w.remote('for-each-ref', '--format=%(refname)')).toBe('refs/heads/main');
  // A clean local commit is saved as one commit on top of what GitHub has, and the copy's own commit never goes.
  rmSync(join(w.mine, 'notes.md'));
  const local = w.git(w.mine, 'rev-parse', 'HEAD').stdout.trim();
  const r = saveCodexWork(w.deps, { dir: w.mine, repo: REPO, name: NAME, reply: 'x' });
  expect(r).toMatchObject({ saved: true });
  const branch = (r as { branch: string }).branch;
  expect(w.remote('rev-parse', `${branch}^`)).toBe(w.remote('rev-parse', 'main'));
  expect(w.remote('cat-file', '-t', local)).toBe('');
  expect(w.remote('ls-tree', '-r', '--name-only', branch).split('\n').sort()).toEqual(['benign.txt', 'index.html']);
});

it('a key in a UTF-16 file (Windows tools write it) is refused (Codex review)', () => {
  const w = world();
  const key = 'ghp_' + 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8';
  writeFileSync(join(w.mine, 'config.txt'), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(`token ${key}\r\n`, 'utf16le')]));
  expect(saveCodexWork(w.deps, { dir: w.mine, repo: REPO, name: NAME, reply: 'x' })).toMatchObject({ saved: false });
  writeFileSync(join(w.mine, 'config.txt'), Buffer.from(`\ufefftoken ${key}\n`, 'utf16le').swap16());
  expect(saveCodexWork(w.deps, { dir: w.mine, repo: REPO, name: NAME, reply: 'x' })).toMatchObject({ saved: false });
  expect(w.remote('for-each-ref', '--format=%(refname)')).toBe('refs/heads/main');
  writeFileSync(join(w.mine, 'config.txt'), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('plain notes, nothing secret\r\n', 'utf16le')]));
  expect(saveCodexWork(w.deps, { dir: w.mine, repo: REPO, name: NAME, reply: 'x' })).toMatchObject({ saved: true });
});

it('a key used as a file or folder name is refused: names go to GitHub too (Codex security review)', () => {
  const w = world();
  const key = 'ghp_' + 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8';
  writeFileSync(join(w.mine, key), '');
  expect(saveCodexWork(w.deps, { dir: w.mine, repo: REPO, name: NAME, reply: 'x' })).toMatchObject({ saved: false });
  rmSync(join(w.mine, key));
  mkdirSync(join(w.mine, key)); writeFileSync(join(w.mine, key, 'readme.md'), 'hello\n');
  expect(saveCodexWork(w.deps, { dir: w.mine, repo: REPO, name: NAME, reply: 'x' })).toMatchObject({ saved: false });
  expect(w.remote('for-each-ref', '--format=%(refname)')).toBe('refs/heads/main');
  rmSync(join(w.mine, key), { recursive: true });
  mkdirSync(join(w.mine, 'docs')); writeFileSync(join(w.mine, 'docs', 'api-token-setup.md'), 'Use the Vault.\n');
  expect(saveCodexWork(w.deps, { dir: w.mine, repo: REPO, name: NAME, reply: 'x' })).toMatchObject({ saved: true });
});

it('a change under .github is refused: Actions run it with the repo\'s access before review (Codex security review)', () => {
  const w = world();
  for (const [dir, file] of [['.github/workflows', 'ci.yml'], ['.GitHub/actions/x', 'action.yml'], ['.github', 'dependabot.yml']] as const) {
    mkdirSync(join(w.mine, dir), { recursive: true }); writeFileSync(join(w.mine, dir, file), 'on: push\n');
    expect(saveCodexWork(w.deps, { dir: w.mine, repo: REPO, name: NAME, reply: 'x' })).toEqual({ saved: false, why: WORKFLOW_WHY });
    expect(w.remote('for-each-ref', '--format=%(refname)')).toBe('refs/heads/main');
    rmSync(join(w.mine, dir.split('/')[0]!), { recursive: true });
  }
  expect(isWorkflowPath('.github')).toBe(true);
  expect(isWorkflowPath('.githubx/a.yml') || isWorkflowPath('docs/.github/a.yml') || isWorkflowPath('github/workflows/a.yml')).toBe(false);
  mkdirSync(join(w.mine, 'docs')); writeFileSync(join(w.mine, 'docs', 'github-actions.md'), 'How deploys run.\n');
  expect(saveCodexWork(w.deps, { dir: w.mine, repo: REPO, name: NAME, reply: 'x' })).toMatchObject({ saved: true });
});

it('a quoted passphrase with spaces under a password setting is a secret; form wording is not (Codex review)', () => {
  expect(secretInCode('const config = { password: "violet meadow lantern 72!" };')).not.toBeNull();
  expect(secretInCode('DB_PASSWORD="correct horse battery staple"')).not.toBeNull();
  for (const ok of ['password: "Enter your password"', 'passwordHint: "violet meadow 7"', 't({ password: "Mot de passe" })', 'tokenLabel: "API token"', "secret: 'env var'"])
    expect(secretInCode(ok)).toBeNull();
});

it('a compressed archive is refused: its inside cannot be checked for keys (Codex security review)', () => {
  const w = world();
  const key = 'ghp_' + 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8';
  const body = deflateRawSync(Buffer.from(`token ${key}\n`));
  const name = Buffer.from('notes.txt');
  const head = Buffer.alloc(30); head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt16LE(8, 8);
  head.writeUInt32LE(body.length, 18); head.writeUInt32LE(key.length + 7, 22); head.writeUInt16LE(name.length, 26);
  writeFileSync(join(w.mine, 'backup.zip'), Buffer.concat([head, name, body]));
  expect(saveCodexWork(w.deps, { dir: w.mine, repo: REPO, name: NAME, reply: 'x' })).toMatchObject({ saved: false, why: expect.stringMatching(/compressed archive/) });
  rmSync(join(w.mine, 'backup.zip'));
  writeFileSync(join(w.mine, 'data.bin'), gzipSync(Buffer.from(`token ${key}\n`)));
  expect(saveCodexWork(w.deps, { dir: w.mine, repo: REPO, name: NAME, reply: 'x' })).toMatchObject({ saved: false });
  // A zip tucked onto the end of a page still opens: refused too.
  rmSync(join(w.mine, 'data.bin'));
  writeFileSync(join(w.mine, 'page.html'), Buffer.concat([Buffer.from('<p>hi</p>\n'), head, name, body]));
  expect(saveCodexWork(w.deps, { dir: w.mine, repo: REPO, name: NAME, reply: 'x' })).toMatchObject({ saved: false });
  expect(w.remote('for-each-ref', '--format=%(refname)')).toBe('refs/heads/main');
  rmSync(join(w.mine, 'page.html'));
  // An ordinary picture still saves.
  writeFileSync(join(w.mine, 'logo.png'), Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4c00000000049454e44ae426082', 'hex'));
  expect(saveCodexWork(w.deps, { dir: w.mine, repo: REPO, name: NAME, reply: 'x' })).toMatchObject({ saved: true });
});

it('a private run that leaves its data only under node_modules keeps the mark (Codex security review)', () => {
  const w = world();
  writeFileSync(join(w.mine, '.gitignore'), 'node_modules/\n'); w.git(w.mine, 'add', '.gitignore'); w.git(w.mine, '-c', 'user.email=o@o', '-c', 'user.name=o', 'commit', '-qm', 'ignore');
  mkdirSync(join(w.mine, 'node_modules', 'pkg'), { recursive: true }); writeFileSync(join(w.mine, 'node_modules', 'pkg', 'index.js'), 'module.exports = 1;\n');
  startPrivateRun(w.home, NAME, w.mine, { deps: w.deps, repo: REPO });
  writeFileSync(join(w.mine, 'node_modules', '.cache-notes'), 'from-the-owners-notes\n');
  endPrivateRun(w.home, NAME, true);
  expect(saveCodexWork(w.deps, { dir: w.mine, repo: REPO, name: NAME, reply: 'x' })).toBeNull();
  expect(privateMark(w.home, NAME, w.mine)).toBe(true);
  writeFileSync(join(w.mine, 'config.js'), 'export const v = "from-the-owners-notes";\n');
  expect(saveCodexWork(w.deps, { dir: w.mine, repo: REPO, name: NAME, reply: 'x' })).toMatchObject({ saved: false });
  expect(w.remote('for-each-ref', '--format=%(refname)')).toBe('refs/heads/main');
  // Once the residue is gone and node_modules is as before, the mark lifts.
  rmSync(join(w.mine, 'config.js')); rmSync(join(w.mine, 'node_modules', '.cache-notes'));
  expect(saveCodexWork(w.deps, { dir: w.mine, repo: REPO, name: NAME, reply: 'x' })).toBeNull();
  expect(privateMark(w.home, NAME, w.mine)).toBe(false);
});

it('a left-out file rewritten to the same size with its old time put back still holds the mark (Codex security review)', () => {
  const w = world();
  writeFileSync(join(w.mine, '.gitignore'), 'node_modules/\n*.bin\n'); w.git(w.mine, 'add', '.gitignore'); w.git(w.mine, '-c', 'user.email=o@o', '-c', 'user.name=o', 'commit', '-qm', 'ignore');
  mkdirSync(join(w.mine, 'node_modules', 'pkg'), { recursive: true });
  const small = join(w.mine, 'node_modules', 'pkg', 'index.js'), big = join(w.mine, 'cache.bin');
  writeFileSync(small, 'module.exports = 12345;\n'); writeFileSync(big, Buffer.alloc(5 * 1024 * 1024, 0x61));
  const t = new Date('2026-01-01T00:00:00Z'); utimesSync(small, t, t); utimesSync(big, t, t);
  startPrivateRun(w.home, NAME, w.mine, { deps: w.deps, repo: REPO });
  writeFileSync(small, 'module.exports = 54321;\n'); utimesSync(small, t, t);
  endPrivateRun(w.home, NAME, true);
  expect(saveCodexWork(w.deps, { dir: w.mine, repo: REPO, name: NAME, reply: 'x' })).toBeNull();
  expect(privateMark(w.home, NAME, w.mine)).toBe(true);
  // Put back: the mark lifts. Then the same trick on a large file holds it again.
  writeFileSync(small, 'module.exports = 12345;\n'); utimesSync(small, t, t);
  expect(saveCodexWork(w.deps, { dir: w.mine, repo: REPO, name: NAME, reply: 'x' })).toBeNull();
  expect(privateMark(w.home, NAME, w.mine)).toBe(false);
  startPrivateRun(w.home, NAME, w.mine, { deps: w.deps, repo: REPO });
  const data = Buffer.alloc(5 * 1024 * 1024, 0x61); data.write('owner private note', 100); writeFileSync(big, data); utimesSync(big, t, t);
  endPrivateRun(w.home, NAME, true);
  expect(saveCodexWork(w.deps, { dir: w.mine, repo: REPO, name: NAME, reply: 'x' })).toBeNull();
  expect(privateMark(w.home, NAME, w.mine)).toBe(true);
});

it('a private run that changes only a tracked left-out file (.env.example) keeps the mark (Codex review: status leading space)', () => {
  const w = world();
  writeFileSync(join(w.mine, '.env.example'), 'A=1\n');
  w.git(w.mine, 'add', '-f', '.env.example'); w.git(w.mine, '-c', 'user.email=o@o', '-c', 'user.name=o', 'commit', '-qm', 'example');
  startPrivateRun(w.home, NAME, w.mine, { deps: w.deps, repo: REPO });
  writeFileSync(join(w.mine, '.env.example'), 'A=1\nPERSONAL=owner-note\n');
  endPrivateRun(w.home, NAME, true);
  expect(saveCodexWork(w.deps, { dir: w.mine, repo: REPO, name: NAME, reply: 'x' })).toBeNull();
  expect(privateMark(w.home, NAME, w.mine)).toBe(true);
});

it('two Build runs in one copy take turns: prepare, run and save never overlap (Codex review)', async () => {
  const order: string[] = [];
  const hold = async (tag: string, ms: number) => {
    const release = await lockCopy('/same/copy');
    order.push(`${tag}:start`);
    await new Promise(r => setTimeout(r, ms));
    order.push(`${tag}:end`);
    release();
  };
  await Promise.all([hold('a', 30), hold('b', 5), lockCopy('/other/copy').then(r => { order.push('other'); r(); })]);
  expect(order.filter(o => o !== 'other')).toEqual(['a:start', 'a:end', 'b:start', 'b:end']);
  expect(order.indexOf('other')).toBeLessThan(order.indexOf('a:end'));
});

it('never commits a login or key file the run left, whatever .gitignore says (Codex review)', () => {
  const w = world();
  writeFileSync(join(w.mine, 'page.html'), '<p>ok</p>\n');
  writeFileSync(join(w.mine, '.npmrc'), '//registry.npmjs.org/:_authToken=npm_secret\n');
  writeFileSync(join(w.mine, '.git-credentials'), 'https://u:p@github.com\n');
  writeFileSync(join(w.mine, 'secrets.json'), '{}\n');
  mkdirSync(join(w.mine, '.aws')); writeFileSync(join(w.mine, '.aws', 'credentials'), '[default]\n');
  const r = saveCodexWork(w.deps, { dir: w.mine, repo: REPO, name: NAME, reply: 'x' });
  expect(r).toMatchObject({ saved: true });
  const branch = (r as { branch: string }).branch;
  expect(w.remote('ls-tree', '-r', '--name-only', branch).split('\n').sort()).toEqual(['index.html', 'page.html']);
  expect(isSecretPath('config/.npmrc')).toBe(true);
  expect(isSecretPath('.env.example')).toBe(false);
  expect(isSecretPath('src/keyboard.ts')).toBe(false);
});
