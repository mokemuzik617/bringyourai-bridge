import { afterEach, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { checkCommand, mergeOkPath, readReadyMerges, recordGate, type GuardEnv } from '../src/git-guard.js';
import { prepareSteerHook } from '../src/steer.js';
import { claudeListenArgs, UNGUARDED_DENIED } from '../src/listener.js';

const cleanup: (() => unknown)[] = [];
afterEach(() => { for (const fn of cleanup.reverse()) fn(); cleanup.length = 0; });
const temp = () => { const dir = mkdtempSync(join(tmpdir(), 'byai-guard-')); cleanup.push(() => rmSync(dir, { recursive: true, force: true })); return dir; };

const SHA = 'a'.repeat(40);
/** A fake repo: on `branch`, origin/HEAD is `defaultBranch`, with these aliases and config. */
function env(o: { branch?: string | null; defaultBranch?: string; config?: Record<string, string>; ready?: GuardEnv['readyMerges']; heads?: string | null; files?: boolean; commits?: number } = {}): GuardEnv {
  const config = o.config ?? {};
  return {
    readyMerges: o.ready ?? [],
    git(args) {
      if (args[0] === 'symbolic-ref' && args.includes('HEAD')) return o.branch === undefined ? 'task/1-fix-claude' : o.branch;
      if (args[0] === 'symbolic-ref') return `origin/${o.defaultBranch ?? 'main'}`;
      if (args[0] === 'config') return config[args[args.length - 1]!] ?? null;
      if (args[0] === 'ls-remote') return o.heads ?? null;
      if (args[0] === '--no-replace-objects' && args[1] === 'cat-file')
        return `tree ${o.files ? 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678' : '4b825dc642cb6eb9a060e54bf8d69288fbee4904'}\n`
          + ((o.commits ?? 1) > 1 ? `parent ${SHA}\n` : '') + 'author t <t@example.com> 0 +0000\ncommitter t <t@example.com> 0 +0000\n\nStart';
      return null;
    },
  };
}
const blocked = (cmd: string, e = env()) => checkCommand(cmd, e);

it('blocks every spelling of a force push, wherever the flag sits', () => {
  for (const cmd of [
    'git push --force', 'git push -f', 'git push origin HEAD --force', 'git push origin task/1 -f', 'git push -uf origin task/1',
    'git push --force-with-lease', 'git push origin task/1 --force-with-lease=task/1:abc', 'git push --force-if-includes origin x',
    'git push origin +task/1', 'git push origin +HEAD:task/1', 'git -C ../other push -f', 'git -c color.ui=never push --force origin x',
    '/usr/bin/git push -f', 'git.exe push origin x --force', 'git push origin x --receive-pack=evil', 'git send-pack origin x',
  ]) expect(blocked(cmd), cmd).toMatch(/force-push|blocked/);
});

it('blocks deleting, mirroring and wildcard pushes', () => {
  for (const cmd of ['git push origin :task/1', 'git push --delete origin task/1', 'git push -d origin task/1', 'git push --mirror',
    'git push --all origin', 'git push --prune origin', "git push origin 'refs/heads/*:refs/heads/*'"]) expect(blocked(cmd), cmd).toBeTruthy();
});

it('blocks pushes to main, spelled out or implied', () => {
  expect(blocked('git push origin main')).toMatch(/never push to main/);
  expect(blocked('git push origin HEAD:main')).toMatch(/main/);
  expect(blocked('git push origin task/1:refs/heads/main')).toMatch(/main/);
  expect(blocked('git push origin MASTER')).toMatch(/MASTER/);
  expect(blocked('git push', env({ branch: 'main' }))).toMatch(/main/);
  expect(blocked('git push origin HEAD', env({ branch: 'main' }))).toMatch(/main/);
  // Whatever origin/HEAD names counts too.
  expect(blocked('git push origin develop', env({ defaultBranch: 'develop' }))).toMatch(/develop/);
  // A remote configured to push everything with a + is a force push in disguise.
  expect(blocked('git push', env({ config: { 'remote.origin.push': '+refs/heads/*:refs/heads/*' } }))).toBeTruthy();
});

it('lets ordinary work through', () => {
  for (const cmd of ['git push', 'git push -u origin task/1-fix-claude', 'git push origin HEAD', 'git push origin HEAD:task/1-fix-claude',
    'git push --tags', 'git push origin tag v1.2', 'git status && git add -A && git commit -m "push --force fix for main"',
    'git fetch origin && git merge origin/main', 'git log --oneline -5 | head', 'npm test', 'echo "git push -f" > notes.txt',
    'gh pr create --base main --fill', 'gh pr view 12 --json state', 'gh pr update-branch 12', 'git reset --soft HEAD~1', 'git worktree list',
    'git push origin task/1 2>&1', 'git -C ../repo status', 'git commit -m "$(cat msg.txt)"']) expect(blocked(cmd), cmd).toBeNull();
});

it('sees through shells, wrappers, substitutions and chains', () => {
  for (const cmd of [
    'git status && git push -f', 'git status; git push origin main', 'true || git push --force', 'bash -c "git push --force"',
    "sh -lc 'git push origin main'", 'env GIT_TRACE=1 git push -f', 'FOO=1 git push -f', 'command git push -f', 'nohup git push -f &',
    'timeout 30 git push -f', 'echo $(git push -f)', 'echo `git push origin main`', 'cmd /c git push -f', 'powershell -Command "git push -f"',
    'eval "git push -f"', 'if true; then git push -f; fi', '(git push -f)', 'env -S "git push -f"', 'git status\ngit push -f',
  ]) expect(blocked(cmd), cmd).toBeTruthy();
});

it('refuses pushes and merges it cannot see', () => {
  expect(blocked('git push origin $BRANCH')).toMatch(/cannot see/);
  expect(blocked('git push origin "$(git branch --show-current)"')).toMatch(/cannot see/);
  expect(blocked('echo main | xargs git push origin')).toMatch(/cannot see/);
  expect(blocked('$GIT push origin main')).toMatch(/cannot see/);
  expect(blocked('git $SUB origin main')).toMatch(/cannot see/);
});

it('checks git aliases and refuses new ones that push', () => {
  expect(blocked('git yolo', env({ config: { 'alias.yolo': 'push --force' } }))).toMatch(/force/);
  expect(blocked('git ship', env({ config: { 'alias.ship': '!git push origin main' } }))).toMatch(/main/);
  expect(blocked('git st', env({ config: { 'alias.st': 'status -sb' } }))).toBeNull();
  expect(blocked('git config alias.p "push -f"')).toBeTruthy();
  expect(blocked('git config --global alias.p "push -f"')).toBeTruthy();
  expect(blocked('git config remote.origin.push +refs/heads/*:refs/heads/*')).toBeTruthy();
  expect(blocked('git -c alias.p="push -f" p')).toBeTruthy();
  expect(blocked('git config --get alias.p')).toBeNull();
  expect(blocked('git config user.name "Moe"')).toBeNull();
});

it('blocks wiping work and other AIs\' worktrees', () => {
  for (const cmd of ['git reset --hard', 'git reset --hard origin/main', 'git clean -fd', 'git clean -xfd', 'git filter-branch --all',
    'git worktree remove ../claude-2', 'git worktree remove --force x', 'git worktree prune']) expect(blocked(cmd), cmd).toBeTruthy();
});

it('merges only a PR and sha merge_status called ready, never with --admin or --auto', () => {
  const ready = env({ ready: [{ pr: 12, url: 'https://github.com/o/r/pull/12', sha: SHA }] });
  expect(blocked(`gh pr merge 12 --match-head-commit ${SHA}`, ready)).toBeNull();
  expect(blocked(`gh pr merge https://github.com/o/r/pull/12 --squash --match-head-commit=${SHA} --delete-branch`, ready)).toBeNull();
  expect(blocked(`gh pr merge 12 --match-head-commit ${SHA}`)).toMatch(/merge_status/);
  expect(blocked(`gh pr merge 13 --match-head-commit ${SHA}`, ready)).toMatch(/merge_status/);
  expect(blocked(`gh pr merge 12 --match-head-commit ${'b'.repeat(40)}`, ready)).toMatch(/merge_status/);
  expect(blocked('gh pr merge 12', ready)).toMatch(/merge_status/);
  expect(blocked('gh pr merge --squash', ready)).toMatch(/merge_status/);
  expect(blocked(`gh pr merge 12 --admin --match-head-commit ${SHA}`, ready)).toMatch(/--admin/);
  expect(blocked(`gh pr merge 12 --auto --match-head-commit ${SHA}`, ready)).toMatch(/--auto/);
  expect(blocked(`gh pr merge https://github.com/evil/r/pull/12 --match-head-commit ${SHA}`, ready)).toMatch(/merge_status/);
});

it('blocks gh commands that change the account or repo, and unknown ones (aliases)', () => {
  for (const cmd of ['gh api repos/o/r -X DELETE', 'gh auth token', 'gh secret set X', 'gh workflow run ship.yml', 'gh run rerun 1',
    'gh repo delete o/r --yes', 'gh repo edit --default-branch x', 'gh alias set m "pr merge"', 'gh m 12', 'gh extension install x/y',
    'gh pr update-branch 12 --rebase', 'gh repo sync --force', 'gh release delete v1']) expect(blocked(cmd), cmd).toBeTruthy();
});

it('records ready gates for the guard and forgets them when they stop being ready', () => {
  const file = mergeOkPath(temp(), 'tok');
  recordGate(file, { taskId: 3, prUrl: 'https://github.com/o/r/pull/12', sha: SHA, ready: true }, 1000);
  expect(readReadyMerges(file, 2000)).toEqual([{ taskId: 3, pr: 12, url: 'https://github.com/o/r/pull/12', sha: SHA, at: 1000 }]);
  // A new commit or a lost approval: the next merge_status says not ready, and the record goes.
  recordGate(file, { taskId: 3, prUrl: 'https://github.com/o/r/pull/12', sha: SHA, ready: false }, 3000);
  expect(readReadyMerges(file, 3000)).toEqual([]);
  // Stale after an hour.
  recordGate(file, { taskId: 4, prUrl: 'https://github.com/o/r/pull/13', sha: SHA, ready: true }, 0);
  expect(readReadyMerges(file, 61 * 60_000)).toEqual([]);
});

it('the hook script Claude Code runs denies with a reason, against a real repo', () => {
  const dir = temp();
  const repo = join(dir, 'repo');
  const git = (...a: string[]) => spawnSync('git', a, { cwd: repo, encoding: 'utf8' });
  spawnSync('git', ['init', '-q', '-b', 'main', repo]);
  git('config', 'alias.yolo', 'push --force');
  const mergeOk = join(dir, 'merge-ok.json');
  const settings = prepareSteerHook(dir, 'byai-x', process.execPath, join(dir, 'steer.json'), mergeOk);
  const cfg = JSON.parse(readFileSync(settings!, 'utf8'));
  expect(cfg.hooks.PreToolUse[0].matcher).toBe('Bash');
  const script = join(dir, 'git-guard.mjs');
  const run = (command: string) => {
    const r = spawnSync(process.execPath, [script, mergeOk], { input: JSON.stringify({ tool_name: 'Bash', tool_input: { command }, cwd: repo }), encoding: 'utf8' });
    expect(r.status).toBe(0);
    return r.stdout ? JSON.parse(r.stdout).hookSpecificOutput : null;
  };
  expect(run('git push origin HEAD --force')).toMatchObject({ hookEventName: 'PreToolUse', permissionDecision: 'deny' });
  // On main in this repo, a bare push goes to main.
  expect(run('git push').permissionDecisionReason).toMatch(/never push to main/);
  expect(run('git yolo').permissionDecisionReason).toMatch(/force/);
  git('checkout', '-q', '-b', 'task/1-x');
  expect(run('git push -u origin task/1-x')).toBeNull();
  expect(run('git push')).toBeNull();
  expect(run(`gh pr merge 7 --match-head-commit ${SHA}`).permissionDecision).toBe('deny');
  recordGate(mergeOk, { taskId: 1, prUrl: 'https://github.com/o/r/pull/7', sha: SHA, ready: true });
  expect(run(`gh pr merge 7 --match-head-commit ${SHA}`)).toBeNull();
  expect(run('npm test')).toBeNull();
});

it('lets the first push of an empty repo create main, and only that push (room test 11-24)', () => {
  const empty = env({ branch: 'main', heads: '' });
  for (const cmd of ['git push -u origin main', 'git push origin main', 'git push', 'git push origin HEAD', 'git push origin HEAD:refs/heads/main'])
    expect(blocked(cmd, empty), cmd).toBeNull();
  // Still no force or delete, even on an empty repo.
  expect(blocked('git push -f origin main', empty)).toMatch(/force-push/);
  expect(blocked('git push origin +main', empty)).toMatch(/force-push/);
  // Once GitHub has any branch, main is closed again; and when GitHub cannot be asked, the push stays blocked.
  const started = env({ branch: 'main', heads: `${SHA}\trefs/heads/task/1` });
  expect(blocked('git push -u origin main', started)).toMatch(/never push to main/);
  expect(blocked('git push -u origin main', env({ branch: 'main', heads: null }))).toMatch(/never push to main/);
  expect(blocked('git push', env({ branch: 'main', heads: null }))).toMatch(/never push to main/);
  // A remote hidden behind a variable is never asked about.
  expect(blocked('git push $R main', empty)).toMatch(/blocked/);
  // That push is one empty commit: files, or more than one commit, still go through a task branch and a PR (Codex security review).
  expect(blocked('git push -u origin main', env({ branch: 'main', heads: '', files: true }))).toMatch(/one empty commit/);
  expect(blocked('git push origin HEAD:main', env({ branch: 'main', heads: '', commits: 2 }))).toMatch(/one empty commit/);
  expect(blocked('git push', env({ branch: 'main', heads: '', files: true }))).toMatch(/one empty commit/);
});

it('the hook script lets the first commit of an empty repo reach main, then blocks main again', () => {
  const dir = temp();
  const origin = join(dir, 'origin.git'), repo = join(dir, 'repo');
  spawnSync('git', ['init', '-q', '--bare', origin]);
  spawnSync('git', ['init', '-q', '-b', 'main', repo]);
  const git = (...a: string[]) => spawnSync('git', a, { cwd: repo, encoding: 'utf8' });
  git('remote', 'add', 'origin', origin);
  git('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'first');
  const mergeOk = join(dir, 'merge-ok.json');
  prepareSteerHook(dir, 'byai-x', process.execPath, join(dir, 'steer.json'), mergeOk);
  const script = join(dir, 'git-guard.mjs');
  const run = (command: string) => {
    const r = spawnSync(process.execPath, [script, mergeOk], { input: JSON.stringify({ tool_name: 'Bash', tool_input: { command }, cwd: repo }), encoding: 'utf8' });
    return r.stdout ? JSON.parse(r.stdout).hookSpecificOutput : null;
  };
  // A first commit with files in it is refused: main starts empty and content comes through a PR.
  writeFileSync(join(repo, 'index.html'), '<h1>hi</h1>');
  git('add', 'index.html');
  git('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'site');
  expect(run('git push -u origin main').permissionDecisionReason).toMatch(/one empty commit/);
  // A replace ref that dresses the commit with files up as the empty one does not fool the check (Codex security review).
  const empty = git('rev-parse', 'HEAD~1').stdout.trim();
  git('replace', 'HEAD', empty);
  expect(run('git push -u origin main').permissionDecisionReason).toMatch(/one empty commit/);
  git('replace', '-d', git('rev-parse', 'HEAD').stdout.trim());
  git('reset', '-q', '--hard', 'HEAD~1');
  expect(run('git push -u origin main')).toBeNull();
  expect(git('push', '-q', '-u', 'origin', 'main').status).toBe(0);
  expect(run('git push origin main').permissionDecisionReason).toMatch(/never push to main/);
});

it('a Build AI without the guard may not push or merge at all', () => {
  const unguarded = claudeListenArgs('/c.json', 'byai-x', true, [], null).find(a => a.startsWith('--disallowedTools='))!;
  for (const rule of UNGUARDED_DENIED) expect(unguarded).toContain(rule);
  const guarded = claudeListenArgs('/c.json', 'byai-x', true, [], '/s.json').find(a => a.startsWith('--disallowedTools='))!;
  for (const rule of UNGUARDED_DENIED) expect(guarded).not.toContain(rule);
});
