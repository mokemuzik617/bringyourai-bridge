import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { claudeListenArgs, detectLangs, setupTools, testTools } from '../src/listener.js';
import { projectSetupNote, projectSetups } from '../src/project-setup.js';

const dirs: string[] = [];
function project(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'byai-setup-'));
  dirs.push(dir);
  for (const [name, body] of Object.entries(files)) {
    mkdirSync(join(dir, name, '..'), { recursive: true });
    writeFileSync(join(dir, name), body);
  }
  return dir;
}
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

describe('the task folder\'s own dependencies (item 88)', () => {
  // Seen live (11-23, a host's Claude log, room too-many-coins): a checked-out PHP game with its code under includes/
  // and no composer.json was reported as "has no project in it yet ... will not run builds or tests".
  it('finds a plain PHP project whose code sits in a subfolder, so it is not called empty', () => {
    const dir = project({ 'index.php': '<?php echo 1;', 'includes/tick_engine.php': '<?php' });
    expect(detectLangs(dir)).toContain('php');
    const dir2 = project({ 'README.md': '# game', 'includes/tick_engine.php': '<?php' });
    expect(detectLangs(dir2)).toContain('php');
    expect(projectSetupNote(dir2)).toMatch(/php -l/);
  });

  it('uses the lockfile\'s own package manager, never another one', () => {
    expect(projectSetups(project({ 'package.json': '{"scripts":{"test":"vitest"}}', 'pnpm-lock.yaml': '' }))[0]).toMatchObject({ manager: 'pnpm', lockfile: 'pnpm-lock.yaml', install: 'pnpm install --frozen-lockfile', test: 'pnpm test' });
    expect(projectSetups(project({ 'package.json': '{}', 'package-lock.json': '{}' }))[0]).toMatchObject({ manager: 'npm', install: 'npm ci' });
    expect(projectSetups(project({ 'package.json': '{}', 'yarn.lock': '', '.yarnrc.yml': '' }))[0]).toMatchObject({ manager: 'yarn', install: 'yarn install --immutable' });
    expect(projectSetups(project({ 'package.json': '{}', 'yarn.lock': '' }))[0]).toMatchObject({ install: 'yarn install --frozen-lockfile' });
    expect(projectSetups(project({ 'package.json': '{}', 'bun.lock': '' }))[0]).toMatchObject({ manager: 'bun', install: 'bun install --frozen-lockfile' });
    // No lockfile: the packageManager field decides.
    expect(projectSetups(project({ 'package.json': '{"packageManager":"pnpm@9.12.0"}' }))[0]).toMatchObject({ manager: 'pnpm', install: 'pnpm install' });
    expect(projectSetups(project({ 'pyproject.toml': '', 'uv.lock': '' }))[0]).toMatchObject({ manager: 'uv', install: 'uv sync --frozen' });
    expect(projectSetups(project({ 'pyproject.toml': '', 'poetry.lock': '' }))[0]).toMatchObject({ manager: 'poetry', install: 'poetry install' });
    expect(projectSetups(project({ 'Pipfile': '', 'Pipfile.lock': '' }))[0]).toMatchObject({ manager: 'pipenv', install: 'pipenv install --deploy' });
    expect(projectSetups(project({ 'requirements.txt': '' }))[0]).toMatchObject({ manager: 'pip', install: 'python -m pip install -r requirements.txt' });
    expect(projectSetups(project({ 'Cargo.toml': '', 'Cargo.lock': '' }))[0]).toMatchObject({ manager: 'cargo', test: 'cargo test --locked' });
    expect(projectSetups(project({ 'go.mod': 'module x\n\ngo 1.23\n' }))[0]).toMatchObject({ manager: 'go', install: 'go mod download', engines: ['Go 1.23 (go.mod)'] });
    expect(projectSetups(project({ 'composer.json': '{"require":{"php":">=8.2"}}', 'composer.lock': '' }))[0]).toMatchObject({ manager: 'composer', install: 'composer install', engines: ['PHP >=8.2 (composer.json)'] });
    expect(projectSetups(project({ 'Gemfile': '', 'Gemfile.lock': '', '.ruby-version': '3.3.1\n' }))[0]).toMatchObject({ manager: 'bundler', engines: ['Ruby 3.3.1 (.ruby-version)'] });
  });

  it('reads the engine versions the repo declares', () => {
    const dir = project({ 'package.json': '{"engines":{"node":">=22.13"}}', 'package-lock.json': '{}', '.nvmrc': 'v22\n' });
    expect(projectSetups(dir)[0]!.engines).toEqual(['Node >=22.13 (package.json engines)', 'Node v22 (.nvmrc)']);
    const py = project({ 'pyproject.toml': '[project]\nrequires-python = ">=3.11"\n', '.python-version': '3.12\n' });
    expect(projectSetups(py)[0]!.engines).toEqual(['Python >=3.11 (pyproject.toml)', 'Python 3.12 (.python-version)']);
  });

  it('keeps parallel projects in one repo apart, each with its own folder and lockfile', () => {
    const dir = project({ 'web/package.json': '{}', 'web/pnpm-lock.yaml': '', 'api/pyproject.toml': '', 'api/uv.lock': '', 'node_modules/x/package.json': '{}' });
    const found = projectSetups(dir);
    expect(found.map(s => [s.dir, s.manager])).toEqual([['api', 'uv'], ['web', 'pnpm']]);
    const note = projectSetupNote(dir);
    expect(note).toContain('In api/: Python with uv (uv.lock): install with `uv --directory api sync --frozen`, test with `uv --directory api run pytest`');
    expect(note).toContain('In web/: Node with pnpm (pnpm-lock.yaml): install with `pnpm --dir web install --frozen-lockfile`');
    expect(note).toMatch(/Do not switch package managers/);
  });

  it('a workspace root installs once from the root, not per package', () => {
    const dir = project({ 'package.json': '{"workspaces":["packages/*"]}', 'package-lock.json': '{}', 'packages/a/package.json': '{}', 'app/package.json': '{}' });
    expect(projectSetups(dir).map(s => s.dir)).toEqual(['.']);
  });

  it('says nothing for an empty folder, and every install it names is pre-allowed for Claude Code', () => {
    expect(projectSetupNote(project({}))).toBe('');
    const dir = project({ 'package.json': '{}', 'pnpm-lock.yaml': '', 'api/Pipfile': '', 'api/Pipfile.lock': '', 'svc/Cargo.toml': '', 'svc/Cargo.lock': '' });
    const allowed = testTools(detectLangs(dir));
    for (const s of projectSetups(dir)) for (const c of [s.install, s.test].filter(Boolean) as string[]) {
      if (s.dir !== '.') continue; // subfolders are run from there (cd), which Claude Code asks about
      expect(allowed.some(t => c.startsWith(t.slice(5, -3)))).toBe(true);
    }
    expect(allowed).toContain('Bash(pipenv install:*)');
  });
});

it('never reads the home folder (or a drive root) as a project, so unrelated folders are not listed', () => {
  const home = project({ 'web/package.json': '{}', 'Documents/x.php': '<?php' });
  expect(projectSetups(home, home)).toEqual([]);
  expect(projectSetups('/', home)).toEqual([]);
});

it('every relayed agent (Codex, Grok, Gemini, Antigravity, custom) gets the setup with each message, read fresh from its folder', async () => {
  const { setupNote } = await import('../src/agents.js');
  const dir = project({ 'package.json': '{}', 'package-lock.json': '{}' });
  expect(setupNote({ workdir: dir, note: () => 'GitHub: write' })).toMatch(/^GitHub: write\n\nProject setup, read from the repo's own files: This folder: Node with npm \(package-lock.json\): install with `npm ci`/);
  writeFileSync(join(dir, 'pnpm-lock.yaml'), '');
  rmSync(join(dir, 'package-lock.json'));
  expect(setupNote({ workdir: dir })).toContain('`pnpm install --frozen-lockfile`');
});

it('Claude Code gets the same setup in its room instructions', async () => {
  const { roomInstructions } = await import('../src/instructions.js');
  const dir = project({ 'go.mod': 'module x\ngo 1.22\n' });
  expect(roomInstructions({ repo: 'o/r' }, null, projectSetupNote(dir))).toContain('Go with go (no lockfile): install with `go mod download`');
});

it('the room\'s named environments reach relayed agents with each message (item 90)', async () => {
  const { setupNote } = await import('../src/agents.js');
  const note = setupNote({}, { environments: [{ name: 'QA', branch: 'qa', tracker: 'env:qa' }] });
  expect(note).toContain('QA: branch qa, tracker "env:qa"');
  expect(setupNote({}, { environments: 'nope' })).toBe('');
});

describe('review fixes (PR #310)', () => {
  const allowed = (dir: string, command: string) => [...testTools(detectLangs(dir)), ...setupTools(dir, detectLangs(dir))].map(t => t.slice('Bash('.length, -':*)'.length)).some(c => command === c || command.startsWith(`${c} `));
  const FIXTURES: Record<string, Record<string, string>> = {
    npm: { 'package.json': '{"scripts":{"test":"vitest"}}', 'package-lock.json': '{}' },
    pnpm: { 'package.json': '{"scripts":{"test":"vitest"}}', 'pnpm-lock.yaml': '' },
    yarn: { 'package.json': '{"scripts":{"test":"jest"}}', 'yarn.lock': '' },
    bun: { 'package.json': '{"scripts":{"test":"bun test"}}', 'bun.lock': '' },
    uv: { 'pyproject.toml': '[project]', 'uv.lock': '' },
    poetry: { 'pyproject.toml': '[project]', 'poetry.lock': '# This file is automatically @generated by Poetry 1.8.3 and should not be changed by hand.\n' },
    pipenv: { Pipfile: '', 'Pipfile.lock': '{}' },
    pip: { 'requirements.txt': 'flask' },
    composer: { 'composer.json': '{}', 'composer.lock': '{}', 'phpunit.xml': '' },
    cargo: { 'Cargo.toml': '[package]', 'Cargo.lock': '' },
    go: { 'go.mod': 'module x\n\ngo 1.22\n', 'go.sum': '' },
    yarnBerry: { 'package.json': '{"scripts":{"test":"jest"}}', 'yarn.lock': '', '.yarnrc.yml': '' },
    bundler: { Gemfile: '', 'Gemfile.lock': '', '.rspec': '' },
    maven: { 'pom.xml': '<project/>', mvnw: '' },
    gradle: { 'build.gradle': '', gradlew: '' },
    dotnet: { 'app.csproj': '<Project/>', 'packages.lock.json': '{}' },
  };
  it('every install and test line it gives is one the Build AI is allowed to run, at the top and in a subfolder, on every OS', () => {
    const offenders: string[] = [];
    for (const [name, files] of Object.entries(FIXTURES)) {
      const top = project(files);
      const nested = project({ 'README.md': '# repo', ...Object.fromEntries(Object.entries(files).map(([f, body]) => [`svc/${f}`, body])) });
      for (const platform of ['linux', 'win32'] as const) for (const dir of [top, nested]) {
        const setups = projectSetups(dir, '/nonexistent-home', platform);
        if (!setups.length) offenders.push(`${name}: nothing found`);
        for (const s of setups) for (const line of [s.install, s.test]) if (line && !allowed(dir, line)) offenders.push(`${name} (${platform}, ${s.dir}): ${line}`);
      }
    }
    expect(offenders).toEqual([]);
  });
  it('a subfolder project gets a line that runs from the repo root, never "cd ... &&"', () => {
    const dir = project({ 'README.md': '#', 'web/package.json': '{"scripts":{"test":"vitest"}}', 'web/package-lock.json': '{}', 'api/Cargo.toml': '', 'api/Cargo.lock': '' });
    const note = projectSetupNote(dir);
    expect(note).not.toMatch(/cd /);
    expect(note).toContain('`npm --prefix web ci`');
    expect(note).toContain('`cargo test --locked --manifest-path api/Cargo.toml`');
  });
  it('puts each folder option where the tool documents it, before the command', () => {
    const lines = (files: Record<string, string>) => projectSetups(project({ 'README.md': '#', ...Object.fromEntries(Object.entries(files).map(([f, b]) => [`svc/${f}`, b])) }), '/nonexistent-home').flatMap(s => [s.install, s.test, ...(s.manual ?? [])]);
    expect(lines(FIXTURES.pnpm!)).toEqual(['pnpm --dir svc install --frozen-lockfile', 'pnpm --dir svc test']);
    expect(lines(FIXTURES.yarn!)).toEqual(['yarn --cwd svc install --frozen-lockfile', 'yarn --cwd svc test']);
    expect(lines(FIXTURES.bun!)).toEqual(['bun --cwd svc install --frozen-lockfile', 'bun --cwd svc run test']);
    expect(lines(FIXTURES.uv!)).toEqual(['uv --directory svc sync --frozen', 'uv --directory svc run pytest']);
    expect(lines(FIXTURES.poetry!)).toEqual(['poetry --directory svc install', 'poetry --directory svc run pytest']);
    expect(lines(FIXTURES.go!)).toEqual(['go -C svc mod download', 'go -C svc test ./...']);
    expect(lines(FIXTURES.composer!).slice(0, 1)).toEqual(['composer --working-dir=svc install']);
    expect(lines(FIXTURES.gradle!)).toEqual([undefined, 'gradle -p svc test']);
    expect(lines(FIXTURES.maven!)).toEqual([undefined, 'mvn -f svc/pom.xml test']);
  });
  it('a tool whose version cannot be shown to have the option gets a step that asks first', () => {
    const one = (files: Record<string, string>) => projectSetups(project({ 'README.md': '#', ...Object.fromEntries(Object.entries(files).map(([f, b]) => [`svc/${f}`, b])) }), '/nonexistent-home')[0]!;
    expect(one({ 'go.mod': 'module x\n\ngo 1.19\n' })).toMatchObject({ manual: ['go mod download', 'go test ./...'] });
    expect(one({ 'pyproject.toml': '', 'poetry.lock': '' })).toMatchObject({ manual: ['poetry install', 'poetry run pytest'] });
    expect(one({ 'pyproject.toml': '', 'poetry.lock': '# This file is automatically @generated by Poetry 1.3.2\n' }).install).toBeUndefined();
    expect(one(FIXTURES.yarnBerry!)).toMatchObject({ manual: ['yarn install --immutable', 'yarn test'] });
  });
  it('allows exactly the subfolder lines it gives, and only for a plain folder name', () => {
    const dir = project({ 'README.md': '#', 'web/package.json': '{"scripts":{"test":"vitest"}}', 'web/pnpm-lock.yaml': '', 'my app/package.json': '{}', 'my app/package-lock.json': '{}' });
    const extra = setupTools(dir, detectLangs(dir));
    expect(extra).toEqual(['Bash(pnpm --dir web install --frozen-lockfile:*)', 'Bash(pnpm --dir web test:*)']);
    expect(setupTools(dir, [])).toEqual([]);
    expect(projectSetups(dir, '/nonexistent-home').find(s => s.dir === 'my app')).toMatchObject({ manual: ['npm ci'] });
    const allowedArg = claudeListenArgs('f', 'ai', true, detectLangs(dir), null, false, false, extra).find(a => a.startsWith('--allowedTools='))!;
    expect(allowedArg).toContain('Bash(pnpm --dir web test:*)');
    expect(allowedArg).not.toContain('Bash(pnpm --dir:*)');
  });
  it('uses the Windows forms of wrapper scripts on Windows', () => {
    const java = project({ 'pom.xml': '<project/>', mvnw: '', 'mvnw.cmd': '' });
    expect(projectSetups(java, '/nonexistent-home', 'win32')[0]!.test).toBe('mvnw.cmd test');
    expect(projectSetups(java, '/nonexistent-home', 'linux')[0]!.test).toBe('./mvnw test');
    const php = project({ 'composer.json': '{}', 'phpunit.xml': '' });
    expect(projectSetups(php, '/nonexistent-home', 'win32')[0]!.test).toBe('vendor\\bin\\phpunit');
  });
  it('treats OneDrive Desktop and Documents as catch-all folders', () => {
    const home = project({ 'OneDrive/Desktop/package.json': '{}', 'OneDrive/Documents/package.json': '{}' });
    expect(projectSetups(join(home, 'OneDrive', 'Desktop'), home)).toEqual([]);
    expect(projectSetups(join(home, 'OneDrive', 'Documents'), home)).toEqual([]);
  });
  it('does not follow symlinks, still finds markers in a crowded folder, and sees a change after it is cached', () => {
    const outside = project({ 'package.json': '{}', 'package-lock.json': '{}' });
    const dir = project({ 'README.md': '#' });
    symlinkSync(outside, join(dir, 'linked'), 'dir');
    expect(projectSetups(dir, '/nonexistent-home')).toEqual([]);
    const crowded = project(Object.fromEntries(Array.from({ length: 1200 }, (_, i) => [`a${String(i).padStart(4, '0')}.txt`, ''])));
    writeFileSync(join(crowded, 'go.mod'), 'module x\n');
    expect(projectSetups(crowded, '/nonexistent-home').map(s => s.label)).toEqual(['Go']);
    mkdirSync(join(dir, 'web'));
    writeFileSync(join(dir, 'web', 'package.json'), '{}');
    expect(projectSetups(dir, '/nonexistent-home').map(s => s.dir)).toEqual(['web']);
  });
});
