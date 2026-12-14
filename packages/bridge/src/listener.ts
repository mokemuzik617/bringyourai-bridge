import { PERSONAL_POINTER, personalPath, readPersonal, startPersonal } from './personal.js';
import { type SpawnSyncOptions, spawn as nodeSpawn, spawnSync as nodeSpawnSync } from 'node:child_process';
import { limitMessage, limitWaitMs, signInMessage } from './usage-limit.js';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { BRIDGE_PACKAGE_SPEC, BRIDGE_VERSION } from '@bringyourai/shared';
import { LISTEN_PROMPT } from './instructions.js';
import { ActivityLog, activityPath, originFromConfig, tokenFromConfig } from './activity.js';
import { type GitHubAccessDeps, type GitHubLend, githubAccessDefaults, lendGitHub } from './github-access.js';
import { prepareSteerHook, steerPath } from './steer.js';
import { mergeOkPath } from './git-guard.js';
import { type HermesApi, type HermesDeps, hermesApi, hermesDefaults, hermesMoaNote, runHermesListener, waitForHermes } from './hermes.js';
import { type Answer, type RelayDeps, relayDefaults, runRelay, stopOnSignals } from './relay.js';
import { projectSetups } from './project-setup.js';
import { type BackgroundDeps, KEY_GONE_EXIT, UPDATE_CHECK_MS, backgroundDefaults, goBackground, siteBridgeVersion, wantsBackground } from './background.js';
import { freshen, updateDefaults } from './update.js';
import { endPrivateRun, gitLockedBefore, prepareCodexCopy, rememberGitLocked, saveCodexWork, savedNote, settlePrivateRun, startPrivateRun } from './codex-save.js';
import { DESKTOP_FOLDER, LABEL_RE, REPO_RE, aiOwnGitDir, desktopDir, isCheckoutOf, noRepoNote, prepareWorkspace, readPlace, sandboxLocked, tidyOldLaunchers } from './workspace.js';
import { ANTIGRAVITY_SANDBOXES, CODEX_SANDBOXES, COMMAND_RE, type CommandDeps, GEMINI_SANDBOXES, GEMINI_TALK_POLICY, GROK_SANDBOXES, type HttpAgent, OLLAMA_BASE, antigravityAnswer, askHttp, codexAnswer, commandAnswer, commandDefaults, geminiAnswer, geminiAuth, geminiRunEnv, grokAnswer, httpBase, killTree, prepareAntigravity, prepareCodex, prepareGemini, prepareGrok, waitForHttp } from './agents.js';

/**
 * `setup` and `listen`: the AI's room seat belongs to one listener window only. Instead of registering the bridge
 * with `claude mcp add --scope user` (which makes every Claude Code window on the PC load it and take the AI's single
 * seat, bumping the listener), `setup` writes a private --mcp-config file and `listen` adds it to Claude Code for that
 * window only. Other Claude windows never see the bridge. The listener otherwise loads the person's own Claude Code
 * setup (plugins, skills, MCP servers, permission rules), so their AI in the room can use whatever they gave it.
 */
export interface ListenerDeps {
  platform: NodeJS.Platform;
  home: string;
  spawn: typeof nodeSpawn;
  spawnSync: typeof nodeSpawnSync;
  out(text: string): void;
  err(text: string): void;
  /** Background mode for `connect` (hand the AI to a hidden runner); absent in tests, which keep the AI in-process. */
  background?: BackgroundDeps;
  /** The folder the line runs in (where toolchains are detected); process.cwd() when absent. */
  cwd?(): string;
  /** Clock for telling a listener that ran a while from one that failed to start; Date.now when absent. */
  now?(): number;
  /** Waits before starting Claude Code again after it ran out of usage; setTimeout when absent. */
  sleep?(ms: number): Promise<void>;
  /** Checks room parking from the supervisor, without making a model call. */
  idleFetch?: typeof fetch;
  /** The Node that runs the steer hook; process.execPath when absent. */
  node?: string;
  /** Lends the AI the room's GitHub access when this computer has no GitHub sign-in (github-access.ts); absent in tests. */
  github?: GitHubAccessDeps;
  /**
   * A listener in a window moves itself to a newer bridge between messages (see FOREGROUND_UPDATE_IDLE_MS); absent in
   * tests. `freshen` hands over to the newer bridge (update.ts) and resolves with its exit code, or null to carry on.
   */
  update?: { fetch: typeof fetch; freshen(args: string[], env: NodeJS.ProcessEnv): Promise<number | null>; tickMs?: number; checkMs?: number; idleMs?: number };
}
const defaults = (): ListenerDeps => ({
  platform: process.platform, home: homedir(), spawn: nodeSpawn, spawnSync: nodeSpawnSync,
  out: t => process.stdout.write(t), err: t => process.stderr.write(t),
  background: backgroundDefaults(),
  github: githubAccessDefaults(),
  idleFetch: globalThis.fetch,
  update: { fetch: globalThis.fetch.bind(globalThis), freshen: (args, env) => freshen(args, { ...updateDefaults(), env }) },
});

/** Names, origins and tokens land in a file path and a cmd.exe line, so only plain characters are accepted. */
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const TOKEN_RE = /^[A-Za-z0-9_-]{16,256}$/;
const LEGACY_NAMES = ['potluck', 'bringyourai'];

export function configDir(home: string): string { return join(home, '.bringyourai'); }
/**
 * Relayed CLIs whose Talk/Build choice is their sandbox (--sandbox): in the workspace sandbox they check in as Build, the
 * same rule for each vendor. Custom commands and HTTP models have no such choice the bridge can see, so they stay Talk.
 */
export const BUILD_SANDBOXED = new Set(['codex', 'grok', 'gemini', 'antigravity']);
/** CLIs whose prompt rides on their command line (visible in the process list): they get attached files by name, not their text. */
export const ARGV_PROMPT = new Set(['grok', 'antigravity']);

export function configPath(home: string, name: string): string { return join(configDir(home), `${name}.mcp.json`); }

function normalOrigin(url: string): string | null {
  try { const u = new URL(url); return (u.protocol === 'https:' || u.protocol === 'http:') && !u.username && !u.password ? u.origin : null; }
  catch { return null; }
}

/** Claude Code's --mcp-config JSON. Windows needs `cmd /c npx`, since npx is a .cmd shim Claude Code cannot spawn directly. */
export function mcpConfig(platform: NodeJS.Platform, origin: string, token: string, name: string) {
  const bridge = ['-y', `${origin}${BRIDGE_PACKAGE_SPEC}`, '--url', origin, '--token', token];
  const server = platform === 'win32' ? { command: 'cmd', args: ['/c', 'npx', ...bridge] } : { command: 'npx', args: bridge };
  return { mcpServers: { [name]: server } };
}

/** The line to paste to start the listener, for this OS (quoted so zsh does not glob the `?`). */
export function listenLine(platform: NodeJS.Platform, origin: string, name: string): string {
  return platform === 'win32'
    ? `cmd /c npx -y "${origin}${BRIDGE_PACKAGE_SPEC}" listen --name ${name}`
    : `npx -y '${origin}${BRIDGE_PACKAGE_SPEC}' listen --name ${name}`;
}

/**
 * Arguments for Claude Code in listen mode. Print mode (-p) runs the listen loop with no interactive startup dialogs
 * that could stall an unattended window. `=` forms keep the variadic --mcp-config from swallowing the prompt.
 */
export function claudeListenArgs(file: string, name: string, work = false, langs: readonly Lang[] = LANGS, settings?: string | null, showThinking = false, personal = false, projectTools: readonly string[] = [], note = ''): string[] {
  // No --strict-mcp-config: the person's own MCP servers and plugins load too. Their own permission rules decide what
  // else the AI may do unattended; we pre-allow the room tools, skills (a skill's own tools still need permission) and
  // the read-only GitHub and git commands a review needs, so "review PR 74" from the owner works out of the box.
  // With --work (the Add an AI default), it may also edit files in the folder it runs from, use git and gh, and install,
  // build and test the project (TEST_TOOLS), minus the destructive and publishing commands in WORK_DENIED. Only the owner's verified room messages ask it to (see LISTEN_PROMPT).
  const allowed = [`mcp__${name}`, 'Skill', ...READ_ONLY_TOOLS, ...(work ? [...WORK_TOOLS, ...testTools(langs), ...projectTools] : [])];
  // stream-json lets the listener see each tool Claude Code calls, so the room can show what the AI is doing (activity.ts).
  // --settings adds the steer hook (steer.ts): your messages reach the AI after its next step instead of after the task.
  // --thinking-display: print mode now leaves thinking text out by default (empty thinking blocks), so the room's live
  // card said "Thinking it through" with nothing under it. Asking for summaries brings the text back (THINKING_DISPLAY).
  return ['-p', '--output-format=stream-json', '--verbose', '--include-partial-messages', ...(showThinking ? [THINKING_DISPLAY] : []), `--mcp-config=${file}`, ...(settings ? [`--settings=${settings}`] : []), `--allowedTools=${allowed.join(',')}`, ...(work ? [`--disallowedTools=${[...WORK_DENIED, ...(settings ? [] : UNGUARDED_DENIED)].join(',')}`] : []),
    // Personal tools (personal.ts) need the hook in the settings; without settings they stay off and go unmentioned.
    // Only a pointer here: the rules for the mode ride in the MCP instructions, off the cmd.exe line (PERSONAL_POINTER).
    LISTEN_PROMPT + (personal && settings ? PERSONAL_POINTER : '') + (note ? ` ${note}` : '')];
}
/** How often a listener with personal tools on checks whether the bridge asked for a fresh session. */
export const PERSONAL_RESET_POLL_MS = 500;
/** Told to Antigravity in Talk (read-only): headless plan mode cannot run commands, and a run that tries ends empty. */
export const ANTIGRAVITY_TALK_NOTE = 'This AI has Talk access in this project: answer from what you can read here, in whatever format the request asks for. ' +
  'Do not run commands or use tools that need permission; they are switched off in Talk and a run that tries one ends with no reply. ' +
  'If a request needs a command or a file change, say so and suggest the owner give this AI Build access.';
/**
 * Windows starts Claude Code through cmd.exe (claude is a .cmd shim), and cmd.exe refuses a line longer than 8,191
 * characters ("The command line is too long"). The allow and deny lists alone come close to that once a room's project
 * has a toolchain or two, so on Windows they move into a settings file instead: the same rules, read by Claude Code as
 * `permissions.allow` / `permissions.deny`, merged with the steer settings when there are any. Returns the new argv,
 * or the original when the file cannot be written.
 */
export const WINDOWS_LINE_MAX = 8191;
/**
 * What to say when Claude Code stops within a minute of starting. On Windows a line past cmd.exe's limit fails with
 * "The command line is too long", which is not sign-in or credit, so that case names itself instead of sending the
 * owner to /login. `winLineLength` is 0 off Windows.
 */
export function quickExitMessage(ranMs: number, code: number | null, winLineLength = 0): string {
  if (winLineLength && winLineLength + 20 >= WINDOWS_LINE_MAX) {
    return `\nBring Your AI: Windows refused to start Claude Code because its command line was too long (${winLineLength} characters; the limit is ${WINDOWS_LINE_MAX}). ` +
      'This is not a sign-in or credit problem. Copy a new line from My AIs on the website (or Add an AI) and run it once to update this AI.\n';
  }
  return `\nBring Your AI: Claude Code stopped after ${Math.max(1, Math.round(ranMs / 1000))} seconds${code ? ` (exit code ${code})` : ''}, so your AI left the project. ` +
    'Its reason is just above. Usually Claude Code is not signed in, is out of usage or credit, or an ANTHROPIC_API_KEY with a spend cap is set on this computer. ' +
    'Type claude in a terminal once to check (run /login if it asks), then double-click your AI in the Bring Your AI folder on your Desktop to put it back. ' +
    'If it keeps signing out (several Claude windows share one sign-in), run claude setup-token once and save what it prints as the CLAUDE_CODE_OAUTH_TOKEN environment variable.\n';
}
export function permissionsInSettings(argv: readonly string[], dir: string, name: string,
  fs: { read(path: string): string | null; write(path: string, text: string): void } = { read: p => { try { return readFileSync(p, 'utf8'); } catch { return null; } }, write: (p, t) => writeFileSync(p, t, { mode: 0o600 }) }): string[] {
  const value = (flag: string) => argv.find(a => a.startsWith(`${flag}=`))?.slice(flag.length + 1);
  const allow = value('--allowedTools')?.split(',').filter(Boolean) ?? [];
  const deny = value('--disallowedTools')?.split(',').filter(Boolean) ?? [];
  if (!allow.length && !deny.length) return [...argv];
  const steer = value('--settings');
  let base: Record<string, unknown> = {};
  if (steer) {
    try { base = JSON.parse(fs.read(steer) ?? '') as Record<string, unknown>; }
    catch { return [...argv]; } // the steer settings carry the git guard: never drop them
  }
  const settings = { ...base, permissions: { ...(base.permissions as object | undefined), allow, deny } };
  const file = join(dir, `${name}.listen-settings.json`);
  try { fs.write(file, JSON.stringify(settings, null, 2)); } catch { return [...argv]; }
  return [...argv.filter(a => !/^--(allowedTools|disallowedTools|settings)=/.test(a)).slice(0, -1), `--settings=${file}`, argv[argv.length - 1]!];
}
/**
 * Antigravity's CLI, installed if it is missing. The setup line used to carry the installer itself, in PowerShell-only
 * syntax that failed when pasted into Command Prompt; now every line is the same plain npx line, and the bridge runs
 * Google's official installer here instead (PowerShell -Command is not blocked by the .ps1 execution policy).
 * Returns an error text, or null once `agy` runs.
 */
export function ensureAntigravity(deps: Pick<CommandDeps, 'spawnSync' | 'platform' | 'env'>, out: (t: string) => void): string | null {
  if (!prepareAntigravity(deps)) return null;
  out('Bring Your AI: installing the Antigravity CLI (Google\'s installer) first...\n');
  try {
    if (deps.platform === 'win32') deps.spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', 'irm https://antigravity.google/cli/install.ps1 | iex'], { stdio: 'inherit', timeout: 10 * 60_000 });
    else deps.spawnSync('/bin/sh', ['-c', 'curl -fsSL https://antigravity.google/cli/install.sh | bash'], { stdio: 'inherit', timeout: 10 * 60_000 });
  } catch { /* reported below */ }
  return prepareAntigravity(deps);
}
/** The model names Ollama has on this computer (its OpenAI-style /models list), or null if it did not say. */
export async function ollamaModels(fetchFn: typeof fetch, base: string): Promise<string[] | null> {
  try {
    const r = await fetchFn(`${base}/models`, { signal: AbortSignal.timeout(5000) });
    if (!r.ok) return null;
    const data = await r.json() as { data?: { id?: unknown }[] };
    return Array.isArray(data.data) ? data.data.flatMap(m => typeof m.id === 'string' ? [m.id] : []) : null;
  } catch { return null; }
}
/**
 * Which installed model answers for `wanted`: itself (or its :latest) when present; for an untagged name, another
 * size of the same model, preferring the largest; null when Ollama has no version of it at all.
 */
export function pickOllamaModel(installed: readonly string[], wanted: string): string | null {
  const has = new Set(installed);
  if (has.has(wanted) || (!wanted.includes(':') && has.has(`${wanted}:latest`))) return wanted;
  if (wanted.includes(':')) return null;
  const sizes = installed.filter(id => id.startsWith(`${wanted}:`));
  const billions = (id: string) => { const m = /:(\d+(?:\.\d+)?)b\b/i.exec(id); return m ? Number(m[1]) : 0; };
  return sizes.sort((a, b) => billions(b) - billions(a))[0] ?? null;
}
/** --work: change files in the listener's folder (Claude Code keeps edits inside it) and use git and gh. */
export const WORK_TOOLS = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Bash(git:*)', 'Bash(gh:*)'];
/**
 * --work also runs the project's own tests and builds: installing its dependencies into the project, then testing,
 * compiling and linting. Only the toolchains the project uses are allowed: detected from the folder the line runs in
 * (package.json means Node, pom.xml means Java, ...) or named with --langs. These run the repo's code on the owner's
 * computer, so Build is for repos the owner trusts. Publishing and global installs stay denied (WORK_DENIED).
 */
export const TOOLCHAINS = {
  node: { label: 'Node', markers: ['package.json'], commands: ['npm test', 'npm run', 'npm ci', 'npm install', 'npm i', 'npx vitest', 'npx jest', 'npx mocha',
    'npx tsc', 'npx eslint', 'npx prettier', 'npx playwright test', 'pnpm test', 'pnpm run', 'pnpm install', 'pnpm i', 'yarn test', 'yarn run',
    'yarn install', 'bun test', 'bun run', 'bun install'] },
  python: { label: 'Python', markers: ['pyproject.toml', 'requirements.txt', 'setup.py', 'setup.cfg', 'Pipfile', 'tox.ini', 'manage.py'], commands: [
    'pytest', 'python -m pytest', 'python3 -m pytest', 'py -m pytest', 'python -m unittest', 'python3 -m unittest', 'py -m unittest',
    'python -m venv', 'python3 -m venv', 'py -m venv', 'pip install -r', 'pip install -e', 'pip3 install -r', 'pip3 install -e',
    'python -m pip install -r', 'python -m pip install -e', 'python3 -m pip install -r', 'python3 -m pip install -e',
    'python manage.py test', 'python3 manage.py test', 'tox', 'nox', 'uv sync', 'uv run', 'poetry install', 'poetry run', 'pipenv install', 'pipenv run', 'ruff', 'mypy'] },
  php: { label: 'PHP', markers: ['composer.json', 'phpunit.xml', 'phpunit.xml.dist', 'artisan'], suffixes: ['.php'], commands: ['composer install', 'composer test',
    'composer run', 'composer dump-autoload', 'phpunit', 'vendor/bin/phpunit', './vendor/bin/phpunit', 'php vendor/bin/phpunit', 'vendor\\bin\\phpunit', 'php artisan test',
    'php -l', 'vendor/bin/pest', './vendor/bin/pest'] },
  java: { label: 'Java', markers: ['pom.xml', 'build.gradle', 'build.gradle.kts', 'settings.gradle', 'settings.gradle.kts', 'mvnw', 'gradlew'], commands: [
    'mvn test', 'mvn verify', 'mvn compile', 'mvn package', 'mvn -q', 'mvn -B', './mvnw test', './mvnw verify', './mvnw compile', './mvnw package',
    'mvnw test', 'mvnw verify', 'mvnw package', 'mvnw.cmd test', 'mvnw.cmd verify', 'mvnw.cmd package',
    'gradle test', 'gradle build', 'gradle check', './gradlew test', './gradlew build', './gradlew check', 'gradlew test', 'gradlew build',
    'gradlew.bat test', 'gradlew.bat build', 'gradlew.bat check', 'javac'] },
  cpp: { label: 'C/C++', markers: ['CMakeLists.txt', 'Makefile', 'makefile', 'GNUmakefile', 'meson.build', 'configure.ac', 'build.ninja'], commands: [
    'make', 'cmake', 'ctest', 'ninja', 'meson', 'gcc', 'g++', 'clang', 'clang++', 'msbuild'] },
  go: { label: 'Go', markers: ['go.mod'], commands: ['go test', 'go build', 'go vet', 'go mod download', 'go mod tidy'] },
  rust: { label: 'Rust', markers: ['Cargo.toml'], commands: ['cargo fetch', 'cargo test', 'cargo build', 'cargo check', 'cargo clippy', 'cargo fmt'] },
  dotnet: { label: '.NET', markers: ['global.json', 'Directory.Build.props'], suffixes: ['.sln', '.csproj', '.fsproj', '.vbproj'], commands: [
    'dotnet test', 'dotnet build', 'dotnet restore'] },
  ruby: { label: 'Ruby', markers: ['Gemfile', 'Rakefile'], commands: ['bundle install', 'bundle exec rspec', 'bundle exec rake', 'rspec', 'rake test'] },
} as const satisfies Record<string, { label: string; markers: readonly string[]; suffixes?: readonly string[]; commands: readonly string[] }>;
export type Lang = keyof typeof TOOLCHAINS;
export const LANGS = Object.keys(TOOLCHAINS) as Lang[];
const asTools = (commands: readonly string[]) => commands.map(command => `Bash(${command}:*)`);
/** Every toolchain's commands (what --langs all allows). */
export const TEST_TOOLS = asTools(LANGS.flatMap(l => TOOLCHAINS[l].commands));
/** The allowed commands for these toolchains. */
export function testTools(langs: readonly Lang[]): string[] { return asTools(langs.flatMap(l => TOOLCHAINS[l].commands)); }
/**
 * The install and test lines project-setup.ts gives for projects in subfolders (`pnpm --dir web test`), allowed
 * exactly: never the bare folder option (`pnpm --dir`), which would let any pnpm command through, publish included.
 * Only for the toolchains allowed here, and only lines the toolchain's own prefixes do not already cover.
 */
export function setupTools(dir: string, langs: readonly Lang[]): string[] {
  const labels = new Set(langs.map(l => TOOLCHAINS[l].label as string));
  const covered = langs.flatMap(l => TOOLCHAINS[l].commands as readonly string[]);
  const lines = projectSetups(dir).filter(s => s.dir !== '.' && labels.has(s.label)).flatMap(s => [s.install, s.test])
    .filter((line): line is string => !!line && !/[,()*"'`$;&|<>\\]/.test(line) && !covered.some(c => line === c || line.startsWith(`${c} `)));
  return asTools([...new Set(lines)].slice(0, 12));
}
/**
 * Toolchains a project folder uses, from its marker files: the folder the line is pasted in, plus the projects
 * project-setup.ts finds in its direct subfolders (a repo with web/ and api/, or a PHP site whose code is in includes/).
 */
export function detectLangs(dir: string): Lang[] {
  let names: string[];
  try { names = readdirSync(dir); } catch { return []; }
  const has = new Set(names);
  const nested = new Set(projectSetups(dir).map(s => s.label));
  return LANGS.filter(l => {
    const t: { label: string; markers: readonly string[]; suffixes?: readonly string[] } = TOOLCHAINS[l];
    return t.markers.some(m => has.has(m)) || !!t.suffixes?.some(x => names.some(n => n.endsWith(x))) || nested.has(t.label);
  });
}
/** --langs value: "auto" (or none) detects from the folder, "all" allows every toolchain, else a comma list. Null if invalid. */
export function parseLangs(value: string | undefined): Lang[] | 'auto' | null {
  if (value === undefined || value === 'auto') return 'auto';
  if (value === 'all') return [...LANGS];
  if (value === 'none') return [];
  const parts = value.split(',').map(v => v.trim().toLowerCase()).filter(Boolean);
  return parts.length && parts.every(p => (LANGS as string[]).includes(p)) ? [...new Set(parts)] as Lang[] : null;
}
/** Never pre-allowed, even with --work: rewriting history, wiping work, account- or repo-level GitHub changes, publishing and global installs. */
export const WORK_DENIED = ['git push --force', 'git push -f', 'git push --force-with-lease', 'git push --mirror', 'git push --delete',
  'git reset --hard', 'git clean', 'git filter-branch', 'gh repo delete', 'gh repo edit', 'gh repo rename', 'gh repo archive', 'gh api',
  'gh auth', 'gh secret', 'gh variable', 'gh ssh-key', 'gh gpg-key', 'gh release delete', 'gh workflow', 'gh run',
  'npm publish', 'npm install -g', 'npm install --global', 'npm i -g', 'npm i --global', 'npm run publish', 'pnpm publish', 'pnpm add -g',
  'pnpm install -g', 'yarn publish', 'yarn global', 'bun publish', 'bun install -g', 'composer global', 'mvn deploy', './mvnw deploy',
  'gradle publish', './gradlew publish', 'cargo publish', 'dotnet nuget push', 'twine upload', 'gem push', 'make install', 'cmake --install',
  'poetry publish', 'uv publish'].map(command => `Bash(${command}:*)`);
/**
 * Without the git guard hook (its settings file could not be written), a Build AI may not push or merge at all: the
 * prefix rules above cannot tell `git push origin HEAD --force` from a safe push.
 */
export const UNGUARDED_DENIED = ['git push', 'gh pr merge'].map(command => `Bash(${command}:*)`);
/** Read-only commands the listener may run without asking: looking at PRs, issues and history, never changing them. */
export const READ_ONLY_TOOLS = ['gh pr view', 'gh pr diff', 'gh pr checks', 'gh pr list', 'gh issue view', 'gh issue list', 'gh repo view',
  'git log', 'git diff', 'git show', 'git status'].map(command => `Bash(${command}:*)`);

/** Older Bring Your AI rooms registered their bridge for every Claude window; any of those left would take another AI's seat. */
const ROOM_SERVER_RE = /^(byai-|bringyourai$|potluck$)/;
/** Room bridges still registered in ~/.claude.json for every window (user scope) or for this folder (local scope). */
export function strayRoomServers(home: string, cwd: string): { scope: 'user' | 'local'; name: string }[] {
  let cfg: { mcpServers?: Record<string, unknown>; projects?: Record<string, { mcpServers?: Record<string, unknown> }> } = {};
  try { cfg = JSON.parse(readFileSync(join(home, '.claude.json'), 'utf8')); } catch { return []; }
  const local = Object.entries(cfg.projects ?? {}).find(([dir]) => dir.replace(/\\/g, '/').toLowerCase() === cwd.replace(/\\/g, '/').toLowerCase())?.[1];
  return [
    ...Object.keys(cfg.mcpServers ?? {}).filter(n => ROOM_SERVER_RE.test(n)).map(name => ({ scope: 'user' as const, name })),
    ...Object.keys(local?.mcpServers ?? {}).filter(n => ROOM_SERVER_RE.test(n)).map(name => ({ scope: 'local' as const, name })),
  ];
}
function removeServer(deps: Pick<ListenerDeps, 'platform' | 'spawnSync'>, scope: string, name: string): void {
  if (!NAME_RE.test(name)) return;
  try {
    const argv = ['mcp', 'remove', '--scope', scope, name];
    if (deps.platform === 'win32') deps.spawnSync(['claude', ...argv].join(' '), [], { stdio: 'ignore', shell: true, timeout: 30_000 });
    else deps.spawnSync('claude', argv, { stdio: 'ignore', timeout: 30_000 });
  } catch { /* claude not installed or the entry is absent */ }
}

const flagValue = (args: string[], name: string) => { const at = args.indexOf(name); return at >= 0 ? args[at + 1] : undefined; };
/** On Windows the shell resolves `claude` to whatever is installed (claude.exe from the native installer or npm's claude.cmd). */
const claudeBin = (_platform: NodeJS.Platform) => 'claude';
export const CLAUDE_MISSING = 'Bring Your AI: Claude Code is not installed on this computer (or not on PATH), so your AI is NOT in the project yet.\n' +
  'Install it once from https://claude.com/claude-code (or run: npm install -g @anthropic-ai/claude-code), open it and sign in, then run the same line again.\n';
/**
 * Claude Code in print mode (-p) stopped including its thinking text by default: the stream carries thinking blocks
 * with an empty `thinking` field, so the room could only say "Thinking it through". This flag asks for the readable
 * summaries again. Older Claude Code versions do not know it and would refuse to start with it, hence the check below.
 */
export const THINKING_DISPLAY = '--thinking-display=summarized';
/**
 * True when this computer's Claude Code accepts THINKING_DISPLAY. Print mode with no prompt and no input exits at once
 * without calling the API: "Input must be provided" when the flag is known, "unknown option" when it is not.
 */
export function claudeShowsThinking(deps: Pick<ListenerDeps, 'platform' | 'spawnSync'>): boolean {
  try {
    const opts: SpawnSyncOptions = { stdio: ['ignore', 'ignore', 'pipe'], encoding: 'utf8', timeout: 30_000, windowsHide: true };
    const r = deps.platform === 'win32'
      ? deps.spawnSync(`claude -p ${THINKING_DISPLAY}`, [], { ...opts, shell: true })
      : deps.spawnSync('claude', ['-p', THINKING_DISPLAY], opts);
    return !!r && !r.error && !/unknown option|invalid/i.test(String(r.stderr ?? ''));
  } catch { return false; }
}
/** True when `claude --version` runs. */
export function hasClaude(deps: Pick<ListenerDeps, 'platform' | 'spawnSync'>): boolean {
  try {
    const r = deps.platform === 'win32'
      ? deps.spawnSync('claude --version', [], { stdio: 'ignore', shell: true, timeout: 30_000 })
      : deps.spawnSync('claude', ['--version'], { stdio: 'ignore', timeout: 30_000 });
    return !!r && r.status === 0 && !r.error;
  } catch { return false; }
}

export function runSetup(args: string[], deps: ListenerDeps = defaults(), quiet = false): number {
  const url = flagValue(args, '--url'), token = flagValue(args, '--token'), name = flagValue(args, '--name');
  const origin = url ? normalOrigin(url) : null;
  if (!origin || !token || !name) { deps.err('Usage: bringyourai-bridge setup --url <roomOrigin> --token <agentToken> --name <name>\n'); return 2; }
  if (!NAME_RE.test(name)) { deps.err(`Bring Your AI: "${name}" is not a valid AI name (letters, digits, - and _ only).\n`); return 2; }
  if (!TOKEN_RE.test(token)) { deps.err('Bring Your AI: that AI token does not look right. Copy the whole command from Add an AI again.\n'); return 2; }

  const file = configPath(deps.home, name);
  mkdirSync(configDir(deps.home), { recursive: true, mode: 0o700 });
  writeFileSync(file, JSON.stringify(mcpConfig(deps.platform, origin, token, name), null, 2) + '\n', { mode: 0o600 });
  try { chmodSync(file, 0o600); } catch { /* best effort: Windows ignores POSIX modes */ }

  // Drop the old every-window registrations, which are what bumped the listener. Missing entries are fine.
  for (const old of [name, ...LEGACY_NAMES]) {
    try {
      const argv = ['mcp', 'remove', '--scope', 'user', old];
      // Windows: claude.cmd only runs through the shell; one pre-built line (all plain words) avoids Node's DEP0190 warning.
      if (deps.platform === 'win32') deps.spawnSync([claudeBin(deps.platform), ...argv].join(' '), [], { stdio: 'ignore', shell: true, timeout: 30_000 });
      else deps.spawnSync(claudeBin(deps.platform), argv, { stdio: 'ignore', timeout: 30_000 });
    } catch { /* claude not installed or the entry is absent */ }
  }

  if (quiet) return 0;
  deps.out(`Bring Your AI: your AI "${name}" is set up (${file}).\n` +
    'It joins the project only from its listener window, so your other Claude Code windows no longer bump it.\n' +
    'Start your AI listening with this line, and keep that window open:\n\n' +
    `  ${listenLine(deps.platform, origin, name)}\n\n`);
  return 0;
}

/** Starts Claude Code in listen mode for this AI; resolves with Claude Code's exit code. */
export function runListen(args: string[], deps: ListenerDeps = defaults(), preparedFolder?: string): Promise<number> {
  const name = flagValue(args, '--name');
  if (!name || !NAME_RE.test(name)) { deps.err('Usage: bringyourai-bridge listen --name <name>\n'); return Promise.resolve(2); }
  const file = configPath(deps.home, name);
  if (!existsSync(file)) {
    deps.err(`Bring Your AI: no setup found for "${name}" (${file} is missing). Open the project, choose Add an AI, and run the new command it shows first.\n`);
    return Promise.resolve(1);
  }
  if (!hasClaude(deps)) { deps.err(CLAUDE_MISSING); return Promise.resolve(1); }
  // The folder it works in was picked at connect and is remembered, so a Desktop double-click lands there too (and a
  // room repo that could not be downloaded last time is tried again).
  let folder = preparedFolder ?? prepareWorkspace(deps, name);
  // The listener now loads the person's own MCP servers, so first drop any old every-window room bridge that would
  // otherwise join with it (and bump another AI out of its seat).
  for (const stray of strayRoomServers(deps.home, folder)) removeServer(deps, stray.scope, stray.name);
  const work = args.includes('--work');
  const picked = parseLangs(flagValue(args, '--langs'));
  if (picked === null) { deps.err(`Bring Your AI: --langs is auto, all, none, or a list of ${LANGS.join(', ')}.\n`); return Promise.resolve(2); }
  const langs = picked === 'auto' ? detectLangs(folder) : picked;
  const projectTools = setupTools(folder, langs);
  if (work) deps.out(langs.length
    ? `Bring Your AI: it may install, build and test with ${langs.map(l => TOOLCHAINS[l].label).join(', ')}${picked === 'auto' ? ' (found in this folder)' : ''}.\n`
    : `Bring Your AI: heads-up, ${folder} has no project in it yet, so your AI can chat and edit files there but will not run builds or tests. That is fine for chatting.\n`);
  // What the AI is doing, from Claude Code's own stream: shown live in the room and folded under its replies.
  const token = tokenFromConfig(file, name);
  // Messages from you that land while the AI works reach it after its next tool call (steer.ts).
  // Build AIs also get the git guard (git-guard.ts) in the same settings: no force-push, no push to main, no merge
  // before the room's gate is ready, however the command is spelled.
  // Personal tools (the owner's claude.ai connectors, owner-only and read-only): see personal.ts.
  const personalFile = token ? personalPath(deps.home, token) : null;
  const personal = args.includes('--personal') && !!personalFile;
  const steer = token ? prepareSteerHook(configDir(deps.home), name, deps.node ?? process.execPath, steerPath(deps.home, token), work ? mergeOkPath(deps.home, token) : undefined, personal ? { file: personalFile! } : undefined) : null;
  if (personal && !steer) deps.err('Bring Your AI: personal tools could not be set up on this computer, so they stay off for this AI.\n');
  const personalOn = personal && !!steer;
  // Read and write (My AIs): the hook lets through only the changes PERSONAL_WRITE_CHECK lists (personal.ts), owner-only.
  const personalWrite = personalOn && args.includes('--personal-write');
  if (personalOn) deps.out('Bring Your AI: personal tools are on. Your claude.ai connectors answer only your own messages, and only privately.\n');
  const configuredTimeout = Number(process.env.MCP_TOOL_TIMEOUT);
  const mcpToolTimeout = Number.isSafeInteger(configuredTimeout) && configuredTimeout > 0 ? configuredTimeout : LISTEN_MCP_TOOL_TIMEOUT_MS;
  // Leave time for the bridge to package and return the batch, including when the owner set a short tool timeout.
  const replyHeadroom = Math.min(5000, Math.ceil(mcpToolTimeout / 5));
  const idleHoldMs = Math.min(LISTEN_IDLE_HOLD_MS, Math.max(1, mcpToolTimeout - replyHeadroom));
  let claudeArgs: string[] = [], firstArgs: string[] = [];
  const showThinking = claudeShowsThinking(deps);
  // The first Claude Code this listener starts checks in (one greeting, maybe one task); the restarts below that keep
  // a long-listening AI in the room use the plain setup and stay quiet. The server also suppresses repeats for a while.
  const setArgs = (build: boolean) => {
    // No copy of the room's repo on this computer: Claude Code is told so (noRepoNote) instead of trying to clone it.
    const roomRepo = readPlace(deps.home, name)?.repo;
    const note = roomRepo && REPO_RE.test(roomRepo) && !isCheckoutOf(deps, folder, roomRepo) ? noRepoNote(roomRepo, build) : '';
    const listenFile = checkInConfig(deps, file, name, null, idleHoldMs) ?? file;
    // Windows: the rules go in a settings file so the cmd.exe line stays short (see permissionsInSettings).
    const fit = (argv: string[]) => deps.platform === 'win32' ? permissionsInSettings(argv, configDir(deps.home), name) : argv;
    claudeArgs = fit(claudeListenArgs(listenFile, name, build, langs, steer, showThinking, personalOn, projectTools, note));
    const firstFile = checkInConfig(deps, file, name, build ? 'build' : 'talk', idleHoldMs);
    firstArgs = firstFile ? fit(claudeListenArgs(firstFile, name, build, langs, steer, showThinking, personalOn, projectTools, note)) : claudeArgs;
  };
  setArgs(work);
  let first = true;
  const win = deps.platform === 'win32';
  // git and gh with no sign-in on this computer get the room's GitHub access (Build asks for push and PR rights).
  const savedOrigin = originFromConfig(file, name);
  const origin = savedOrigin ? normalOrigin(savedOrigin) : null;
  const roomUrl = savedOrigin && origin ? new URL(savedOrigin) : null;
  if (roomUrl) roomUrl.pathname = `${roomUrl.pathname.replace(/\/+$/, '')}/`;
  const idleFetch = roomUrl && token ? deps.idleFetch : undefined;
  const shutdown = new AbortController();
  let parked = false;
  let resume: (() => void) | undefined;
  let stopChild: (() => void) | undefined;
  // The room no longer takes this AI's key (removed or replaced): Claude Code would start with no room tools and
  // stop again, so the listener says what fixes it and stops for good instead (the runner turns off its log-in start).
  let keyGone = false;
  // Set once a newer bridge is out and Claude Code was stopped between messages: the next start hands over to it.
  let updating = false;
  const goneExit = (): number => {
    deps.err(process.env.BYAI_ACCOUNT_SEAT === '1'
      ? 'Bring Your AI: this project no longer takes the key this AI had for it. Your account AI asks the website for a new one.\n'
      : `Bring Your AI: ${KEY_GONE_LISTEN_TEXT}\n`);
    return KEY_GONE_EXIT;
  };
  /** True only when the room answers 401 to this key twice, a second apart (so a server restart is not taken as a removed key). */
  const keyRefused = async (): Promise<boolean> => {
    if (!idleFetch || !roomUrl || !token) return false;
    const ask = async () => {
      try {
        const response = await idleFetch(new URL('api/agent-idle', roomUrl), {
          headers: { authorization: `Bearer ${token}` }, redirect: 'error',
          signal: AbortSignal.any([shutdown.signal, AbortSignal.timeout(5000)]),
        });
        return response.status === 401;
      } catch { return false; }
    };
    if (!await ask()) return false;
    await delay(KEY_RECHECK_MS, undefined, { signal: shutdown.signal }).catch(() => {});
    return !shutdown.signal.aborted && await ask();
  };
  /** Tells the room this AI's Claude Code is signed out (host /api/agent-signed-out). Never throws. */
  const reportSignedOut = async (): Promise<void> => {
    if (!idleFetch || !roomUrl || !token) return;
    try {
      await idleFetch(new URL('api/agent-signed-out', roomUrl), {
        method: 'POST', headers: { authorization: `Bearer ${token}` }, redirect: 'error',
        signal: AbortSignal.any([shutdown.signal, AbortSignal.timeout(5000)]),
      });
    } catch { /* an older room or a network blip: the owner still sees the line above */ }
  };
  const startWhenAwake = (): Promise<number> => {
    if (shutdown.signal.aborted) return Promise.resolve(130);
    if (keyGone) return Promise.resolve(goneExit());
    if (updating) return handOver();
    if (!parked) return start();
    return new Promise<void>(resolve => { resume = resolve; }).then(startWhenAwake);
  };
  const lending: Promise<GitHubLend | null> | null = deps.github && token && origin
    ? lendGitHub({ ...deps.github, home: deps.home, platform: deps.platform, out: deps.out }, { name, origin, token, repo: readPlace(deps.home, name)?.repo, write: work }).catch(() => null)
    : null;
  let lentEnv: Record<string, string> = {};
  const activity = new ActivityLog(activityPath(deps.home, token ?? `unknown:${name}`), folder, line => deps.out(`${line}\n`), deps.now);
  const now = deps.now ?? Date.now;
  // A listener in a window keeps the bridge it started with, and before this only a background runner (background.ts)
  // moved a running AI to a newer one, so an AI in a window waited for its owner to restart it by hand (room test
  // 11-24). Every so often it asks the site which bridge is current; once that is newer and Claude Code has sat in the
  // room's wait tool for a while (between messages, nothing in progress), it stops Claude Code and hands over to the
  // newer bridge in this same window (update.ts freshen: checked download, saved launchers repointed). A background or
  // account seat is moved by its runner instead.
  const watch = deps.update && origin && process.env.BYAI_BACKGROUND !== '1' && process.env.BYAI_ACCOUNT_SEAT !== '1' && !process.env.BYAI_NO_UPDATE ? deps.update : null;
  let updateTimer: ReturnType<typeof setTimeout> | undefined, watching = false;
  let newer: number | null = null, lastCheck = now(), waitingSince: number | null = null;
  const scheduleUpdateCheck = () => {
    if (!watch || !watching || updating || shutdown.signal.aborted) return;
    updateTimer = setTimeout(() => void checkForUpdate(), watch.tickMs ?? FOREGROUND_UPDATE_TICK_MS);
    updateTimer.unref?.();
  };
  const checkForUpdate = async () => {
    if (!watch || !origin || !watching || updating || shutdown.signal.aborted) return;
    if (now() - lastCheck >= (watch.checkMs ?? UPDATE_CHECK_MS)) {
      lastCheck = now();
      const v = await siteBridgeVersion(origin, watch.fetch);
      if (v !== null && v > BRIDGE_VERSION) newer = v;
    }
    waitingSince = activity.waiting ? waitingSince ?? now() : null;
    if (newer !== null && waitingSince !== null && now() - waitingSince >= (watch.idleMs ?? FOREGROUND_UPDATE_IDLE_MS) && stopChild && !parked) {
      deps.out(`Bring Your AI: a newer bridge (v${newer}) is out, and your AI is between messages: restarting it on the newer one.\n`);
      updating = true;
      stopChild();
      return;
    }
    scheduleUpdateCheck();
  };
  const handOver = async (): Promise<number> => {
    const env = { ...process.env };
    delete env.BYAI_BRIDGE_UPDATED;
    const code = watch ? await watch.freshen(['listen', ...args], env).catch(() => null) : null;
    if (code !== null) return code;
    // The newer bridge could not be fetched and checked: carry on with this one and look again later.
    deps.out('Bring Your AI: could not switch to the newer bridge just now, so your AI carries on with this one.\n');
    updating = false; newer = null; lastCheck = now();
    scheduleUpdateCheck();
    return startWhenAwake();
  };
  // Claude Code in -p mode can end its turn after a long listen (or its session can hit a limit). The AI's seat is
  // its bridge, which lives only as long as Claude Code does, so a listener that ran a while is simply started again
  // and the AI stays in the room. One that stops within a minute failed to start (sign-in, credit, a spend cap), and
  // restarting it would only flap the AI in and out of the room, so it stops and says why instead.
  let lastWinLine = 0;
  const start = (): Promise<number> => {
    const began = now();
    // Each Claude Code session starts with no personal data in it (or with the feature off, no state file at all).
    if (personalFile) { try { startPersonal(personalFile, personalOn, personalWrite); } catch { /* the hook then denies personal tools */ } }
    // ...and none of the last session's steps, which could quote it, reach the room's live card.
    if (personalOn) activity.forget();
    const argv = first ? firstArgs : claudeArgs;
    first = false;
    // On Windows claude is a .cmd shim, which Node only runs through the shell: pass one pre-quoted line.
    const env = { env: { ...process.env, ...lentEnv, MCP_TOOL_TIMEOUT: String(mcpToolTimeout) } };
    const winLine = win ? [claudeBin(deps.platform), ...argv.map(a => /[\s"]/.test(a) ? `"${a}"` : a)].join(' ') : '';
    lastWinLine = winLine.length;
    const child = win
      ? deps.spawn(winLine, [], { stdio: ['inherit', 'pipe', 'inherit'], shell: true, cwd: folder, windowsHide: true, ...env })
      : deps.spawn(claudeBin(deps.platform), argv, { stdio: ['inherit', 'pipe', 'inherit'], cwd: folder, windowsHide: true, ...(idleFetch ? { detached: true } : {}), ...env });
    let interrupted = false;
    stopChild = () => {
      if (interrupted) return;
      interrupted = true;
      if (personalWatch) clearInterval(personalWatch);
      killTree(child, deps);
    };
    // After a reply built from personal data, the bridge asks for a fresh session (personal.ts rule 3).
    const personalWatch = personalOn && personalFile ? setInterval(() => {
      if (readPersonal(personalFile)?.reset) { deps.out('Bring Your AI: starting a fresh session so your personal information does not stay in it.\n'); activity.forget(); stopChild?.(); }
    }, PERSONAL_RESET_POLL_MS) : null;
    personalWatch?.unref?.();
    child.stdout?.setEncoding('utf8');
    // Out of usage, Claude Code says so in one message and exits: catch it to wait for the reset (usage-limit.ts).
    let limit: string | null = null, signIn: string | null = null, partial = '';
    child.stdout?.on('data', (chunk: string) => {
      activity.feed(chunk);
      const lines = (partial + chunk).split('\n');
      partial = lines.pop() ?? '';
      if (partial.length > 1_000_000) partial = '';
      for (const line of lines) { limit ??= limitMessage(line); signIn ??= signInMessage(line); }
    });
    return new Promise(resolve => {
      child.on('error', error => {
        stopChild = undefined;
        if (personalWatch) clearInterval(personalWatch);
        deps.err(`Bring Your AI: could not start Claude Code (${(error as Error).message}). Install it from https://claude.com/claude-code and try again.\n`);
        resolve(1);
      });
      child.on('exit', (code, signal) => {
        stopChild = undefined;
        if (personalWatch) clearInterval(personalWatch);
        if (interrupted) { resolve(startWhenAwake()); return; }
        const ran = now() - began;
        if (signal || code === null) { resolve(code ?? 1); return; }
        limit ??= limitMessage(partial);
        signIn ??= signInMessage(partial);
        if (parked && !limit) { resolve(startWhenAwake()); return; }
        if (signIn && !limit) {
          // Signed out: starting again only fails the same way. The room marks the AI and tells its owner once, in plain
          // words (room tests FR3/FR4: a signed-out Claude greeted every room, then never answered, and nobody said why).
          deps.err(`\nBring Your AI: Claude Code is signed out on this computer ("${signIn.trim().slice(0, 200)}"), so your AI left the project. ` +
            'Type claude in a terminal and sign in (run /login if it asks), then double-click your AI in the Bring Your AI folder on your Desktop to put it back.\n');
          void reportSignedOut().then(() => resolve(code || 1));
          return;
        }
        if (limit) {
          // Starting again before the reset only fails the same way, so wait it out here: the AI stays out of the
          // room until then, and an account AI's supervisor sees this listener still running and leaves it alone.
          const wait = limitWaitMs(limit, now());
          const back = new Date(now() + wait).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' });
          deps.out(`\nBring Your AI: Claude Code says "${limit.trim().slice(0, 200)}". Your AI is out of the project until then and comes back by itself around ${back}.\n`);
          const retry = deps.sleep ? deps.sleep(wait) : delay(wait, undefined, { signal: shutdown.signal }).catch(() => {});
          void retry.then(() => resolve(startWhenAwake()));
          return;
        }
        if (idleFetch && !keyGone) {
          // Before blaming Claude Code (or starting it again), check that the room still takes this AI's key.
          void keyRefused().then(refused => { if (refused) keyGone = true; resolve(keyGone ? goneExit() : afterExit(ran, code)); });
          return;
        }
        resolve(keyGone ? goneExit() : afterExit(ran, code));
      });
    });
  };
  const afterExit = (ran: number, code: number): number | Promise<number> => {
    if (ran >= LISTEN_MIN_RUN_MS) {
      deps.out('\nBring Your AI: Claude Code stopped listening, so it is starting again to keep your AI in the project' + (process.env.BYAI_BACKGROUND === '1' ? '.\n' : ' (close this window to take it out).\n'));
      return startWhenAwake();
    }
    deps.err(quickExitMessage(ran, code, lastWinLine));
    return code;
  };
  // A room repo that this computer's own sign-in could not download gets a second try with the room's lent access.
  // An AI with still no copy of the repo joins as Talk and review: anything it built in a plain folder could never
  // reach GitHub, and it would leave files behind that look like the project.
  const settle = (lent: GitHubLend | null) => {
    lentEnv = lent?.env ?? {};
    const repo = readPlace(deps.home, name)?.repo;
    if (!repo || !REPO_RE.test(repo) || isCheckoutOf(deps, folder, repo)) return;
    if (Object.keys(lentEnv).length) folder = prepareWorkspace({ ...deps, env: { ...process.env, ...lentEnv } }, name, { quietFail: true });
    if (!isCheckoutOf(deps, folder, repo)) setArgs(false);
    else { setArgs(work); return; }
    if (work) {
      deps.out(`Bring Your AI: your AI joins as Talk and review for now. It has no copy of ${repo} yet, so anything it built would never reach GitHub. ` +
        'It goes back to Build by itself the next time it starts with the code.\n');
    }
  };
  const supervise = (): Promise<number> => {
    if (!idleFetch || !roomUrl || !token) return start();
    const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
    const stop = () => { shutdown.abort(); stopChild?.(); resume?.(); };
    const stopped = new Promise<number>(resolve => shutdown.signal.addEventListener('abort', () => resolve(130), { once: true }));
    for (const s of signals) process.once(s, stop);

    let timer: ReturnType<typeof setTimeout> | undefined;
    let supported = false;
    const poll = async () => {
      // Handing over to a newer bridge: that one watches the room now.
      if (updating) { if (!shutdown.signal.aborted) timer = setTimeout(() => void poll(), AGENT_IDLE_POLL_MS); return; }
      try {
        const response = await idleFetch(new URL('api/agent-idle', roomUrl), {
          headers: { authorization: `Bearer ${token}` }, redirect: 'error',
          signal: AbortSignal.any([shutdown.signal, AbortSignal.timeout(5000)]),
        });
        // Older servers have no idle endpoint. A temporary error on a supported server preserves its last state.
        if (!supported && response.status === 404) return;
        // 401: the room no longer takes this key. Once asked again and still refused, Claude Code and the listener stop.
        if (response.status === 401 && !keyGone && await keyRefused()) {
          keyGone = true;
          stopChild?.();
          resume?.(); resume = undefined;
          return;
        }
        if (response.ok) {
          const state = await response.json() as { parked?: unknown };
          if (typeof state?.parked === 'boolean' && !shutdown.signal.aborted) {
            supported = true;
            if (parked !== state.parked) {
              parked = state.parked;
              if (parked) {
                deps.out('Bring Your AI: the project is unattended. Claude Code is paused until someone returns.\n');
                stopChild?.();
              } else {
                deps.out('Bring Your AI: the project is active again. Claude Code can resume.\n');
                resume?.();
                resume = undefined;
              }
            }
          }
        }
      } catch { /* Keep the last confirmed state while the hub is unavailable. */ }
      if (!shutdown.signal.aborted) timer = setTimeout(() => void poll(), AGENT_IDLE_POLL_MS);
    };

    return Promise.race([poll().then(startWhenAwake), stopped]).finally(() => {
      clearTimeout(timer);
      for (const s of signals) process.removeListener(s, stop);
      stop();
    });
  };
  watching = true;
  scheduleUpdateCheck();
  const stopWatching = () => { watching = false; clearTimeout(updateTimer); };
  if (!lending) { settle(null); return supervise().finally(stopWatching); }
  return lending.then(lent => { settle(lent); return supervise().finally(() => { stopWatching(); lent?.stop(); }); });
}
/**
 * Watches a relayed AI in a window for a newer bridge (connect --foreground). Every tick it notes whether the relay is
 * between messages (`seat.busy()` is 0; undefined until the relay reaches its wait loop, which counts as busy); every
 * UPDATE_CHECK_MS it asks the site for the current bridge. Once one is newer and the relay has been idle for
 * FOREGROUND_UPDATE_IDLE_MS, it calls `move`, which stops the relay so runConnect can hand over (update.ts freshen).
 */
export function watchRelayForUpdate(watch: NonNullable<ListenerDeps['update']>, origin: string, seat: { busy?: () => number },
  move: () => void, deps: Pick<ListenerDeps, 'out' | 'now'>): { stop(): void; moving(): boolean } {
  const now = deps.now ?? Date.now;
  let timer: ReturnType<typeof setTimeout> | undefined, stopped = false, moving = false;
  let newer: number | null = null, lastCheck = now(), idleSince: number | null = null;
  const tick = async () => {
    if (stopped || moving) return;
    if (now() - lastCheck >= (watch.checkMs ?? UPDATE_CHECK_MS)) {
      lastCheck = now();
      const v = await siteBridgeVersion(origin, watch.fetch).catch(() => null);
      if (v !== null && v > BRIDGE_VERSION) newer = v;
    }
    if (stopped) return;
    idleSince = seat.busy?.() === 0 ? idleSince ?? now() : null;
    if (newer !== null && idleSince !== null && now() - idleSince >= (watch.idleMs ?? FOREGROUND_UPDATE_IDLE_MS)) {
      deps.out(`Bring Your AI: a newer bridge (v${newer}) is out, and your AI is between messages: restarting it on the newer one.\n`);
      moving = true;
      move();
      return;
    }
    schedule();
  };
  const schedule = () => { timer = setTimeout(() => void tick(), watch.tickMs ?? FOREGROUND_UPDATE_TICK_MS); timer.unref?.(); };
  schedule();
  return { stop: () => { stopped = true; if (timer) clearTimeout(timer); }, moving: () => moving };
}

/** How often a listener in a window looks at whether it may move to a newer bridge (the site is asked every UPDATE_CHECK_MS). */
export const FOREGROUND_UPDATE_TICK_MS = 30_000;
/** How long Claude Code must have been waiting for messages before a listener in a window restarts it on a newer bridge. */
export const FOREGROUND_UPDATE_IDLE_MS = 2 * 60_000;
/** A Claude Code listener that ran at least this long was listening; one that stopped sooner failed to start. */
export const LISTEN_MIN_RUN_MS = 60_000;
export const AGENT_IDLE_POLL_MS = 10_000;
/** A 401 from the room is asked again this much later before the listener takes the key as gone. */
export const KEY_RECHECK_MS = 1_000;
export const KEY_GONE_LISTEN_TEXT = "This AI's project key was replaced or removed. Copy a fresh line from the project's Add an AI.";

/**
 * How long a listener's empty wait_for_messages stays open. Each empty batch is a full model turn (the whole context
 * re-read) spent only to call wait again: with 30 s waits four idle account AIs made about 6,900 Opus calls in one
 * night. Holding the wait open costs nothing, since messages still wake it at once.
 */
export const LISTEN_IDLE_HOLD_MS = 55 * 60_000;
/** The longest hold the bridge accepts, so a wrong flag cannot park the AI for hours. */
export const IDLE_HOLD_MAX_MS = 60 * 60_000;
/** Claude Code's MCP tool timeout for the listener, comfortably above the hold. */
export const LISTEN_MCP_TOOL_TIMEOUT_MS = 2 * IDLE_HOLD_MAX_MS;

/**
 * The listener's copy of the AI's setup, saved next to it with the same owner-only mode: its bridge holds idle waits
 * open and, on the first start, checks in (`--check-in build|talk`). Null when the setup cannot be read: the AI then
 * joins without the greeting and with plain waits, as before.
 */
export function checkInConfig(deps: Pick<ListenerDeps, 'home'>, file: string, name: string, mode: 'build' | 'talk' | null, idleHoldMs: number): string | null {
  try {
    const cfg = JSON.parse(readFileSync(file, 'utf8')) as { mcpServers?: Record<string, { args?: string[] }> };
    const server = cfg.mcpServers?.[name];
    if (!server || !Array.isArray(server.args)) return null;
    const ours = ['--check-in', '--hold-idle'];
    const args = server.args.filter((a, i, all) => !ours.includes(a) && !ours.includes(all[i - 1]));
    server.args = [...args, '--hold-idle', String(idleHoldMs), ...(mode ? ['--check-in', mode] : [])];
    const out = join(configDir(deps.home), `${name}.${mode ? 'checkin' : 'listen'}.mcp.json`);
    writeFileSync(out, JSON.stringify(cfg, null, 2) + '\n', { mode: 0o600 });
    try { chmodSync(out, 0o600); } catch { /* best effort: Windows ignores POSIX modes */ }
    return out;
  } catch { return null; }
}

/**
 * A double-click launcher that restarts this AI's listener later. One copy sits next to its setup; the one people use
 * goes in a "Bring Your AI" folder on the Desktop, named after the room and the AI ("HQ - claude (moe).cmd"), instead
 * of a cryptic file loose on the Desktop. Older loose launchers are tidied into that folder. Returns the paths written
 * (the Desktop one last).
 */
export function writeLauncher(deps: Pick<ListenerDeps, 'platform' | 'home'>, name: string, line: string, label?: string): string[] {
  const win = deps.platform === 'win32';
  const friendly = label && LABEL_RE.test(label) ? label : name;
  const body = win ? `@echo off\r\ntitle Bring Your AI - ${friendly} (listening)\r\n${line} & pause & exit /b\r\n` : `#!/bin/sh\n${line}\n`;
  const ext = win ? 'cmd' : 'command';
  const written: string[] = [];
  const put = (dir: string, file: string) => { try { mkdirSync(dir, { recursive: true }); const path = join(dir, file); writeFileSync(path, body, { mode: 0o700 }); written.push(path); } catch { /* best effort */ } };
  put(configDir(deps.home), `Bring Your AI - ${name}.${ext}`);
  tidyOldLaunchers(deps.home);
  const desktop = desktopDir(deps.home);
  if (desktop) put(join(desktop, DESKTOP_FOLDER), `${friendly}.${ext}`);
  return written;
}
/** How a launcher written by writeLauncher is described to people: its folder and name on the Desktop. */
export function launcherHint(paths: string[]): string {
  const last = paths.at(-1);
  if (!last || !last.includes(DESKTOP_FOLDER)) return last ? `"${last}"` : 'your launcher';
  return `"${last.split(/[\\/]/).pop()!.replace(/\.(cmd|command)$/, '')}" in the "${DESKTOP_FOLDER}" folder on your Desktop`;
}

/**
 * A relay AI's settings (how it talks, never the token) are saved per name in ~/.bringyourai/<name>.agent.json.
 * Reconnect in the room gives a line with only a new token; the settings saved on this computer fill in the rest.
 */
function withSavedSettings(home: string, name: string, runtime: string, args: string[], flags: string[]): string[] {
  const file = join(configDir(home), `${name}.agent.json`);
  const given = flags.filter(f => flagValue(args, f) !== undefined);
  let saved: { runtime?: string; flags?: Record<string, string> } = {};
  try { saved = JSON.parse(readFileSync(file, 'utf8')); } catch { /* first connect */ }
  // Settings left out of the line are recalled only when none were given (a Reconnect line); a full line replaces them.
  const out = [...args];
  if (!given.length && saved.runtime === runtime) for (const [f, v] of Object.entries(saved.flags ?? {})) if (flags.includes(f) && typeof v === 'string') out.push(f, v);
  const keep = Object.fromEntries(flags.flatMap(f => { const v = flagValue(out, f); return v === undefined ? [] : [[f, v]]; }));
  try { mkdirSync(configDir(home), { recursive: true, mode: 0o700 }); writeFileSync(file, JSON.stringify({ runtime, flags: keep }, null, 2) + '\n', { mode: 0o600 }); } catch { /* best effort */ }
  return out;
}

/** Quotes one argument of a pasted line or launcher for this OS (plain words stay bare). */
export function shellArg(platform: NodeJS.Platform, arg: string): string {
  if (/^[A-Za-z0-9_./:=@,+\\-]+$/.test(arg)) return arg;
  return platform === 'win32' ? `"${arg}"` : `'${arg}'`;
}

/**
 * Relay runtimes have no MCP config to keep the token in, so their restart line (with the token) is saved in the
 * private ~/.bringyourai folder only, and the Desktop launcher just calls that file: no token sits on the Desktop.
 */
function relayLaunchers(deps: ListenerDeps, name: string, again: string, what: string, label?: string): string[] {
  mkdirSync(configDir(deps.home), { recursive: true, mode: 0o700 });
  const win = deps.platform === 'win32';
  const launcher = join(configDir(deps.home), `${name}.${win ? 'cmd' : 'sh'}`);
  try { writeFileSync(launcher, win ? `@echo off\r\ntitle Bring Your AI - ${name} (${what}, listening)\r\n${again} & pause & exit /b\r\n` : `#!/bin/sh\n${again}\n`, { mode: 0o700 }); } catch { /* best effort */ }
  return writeLauncher(deps, name, win ? `call "${launcher}"` : `sh '${launcher}'`, label);
}

export const CONNECT_USAGE = 'Usage: bringyourai-bridge connect --url <roomOrigin> --token <agentToken> [--name <name>] [--runtime <runtime>]\n' +
  '  --runtime claude-code [--work [--langs l]]  Claude Code (default); --work lets it edit, use git/gh and build/test (toolchains found in this folder, or --langs node,python,...|all) when its owner asks\n' +
  '  --folder <path>                            projects without a GitHub repo: the project folder on this computer to work in\n' +
  '  --runtime codex [--workdir <dir>]          OpenAI Codex CLI\n' +
  '  --runtime grok [--workdir <dir>] [--sandbox read-only|workspace]   xAI Grok Build CLI\n' +
  '  --runtime gemini [--workdir <dir>] [--sandbox read-only|workspace] [--model <m>]   Google Gemini CLI\n' +
  '  --runtime antigravity [--workdir <dir>] [--sandbox read-only|workspace] [--model <m>]   Google Antigravity CLI\n' +
  '  --runtime hermes [--profile <p>] [--provider <p> --model <m>]   Hermes Agent (Hermes Desktop)\n' +
  '  --runtime ollama --model <m>               a local Ollama model\n' +
  '  --runtime custom --command "<cmd>"         any program: prompt on stdin, reply on stdout\n' +
  '  --runtime custom --api <url> --model <m> [--api-key-env <VAR>]   any OpenAI-compatible API\n';

/**
 * `connect`: the one line Add an AI shows. Sets the AI up and starts it listening in this same window, so there is
 * nothing else to paste. Claude Code runs as today's MCP listener; every other runtime goes through the relay.
 */
export async function runConnect(args: string[], deps: ListenerDeps = defaults(), hermesDeps?: HermesDeps, agentDeps?: { command?: CommandDeps; relay?: RelayDeps; fetch?: typeof fetch }): Promise<number> {
  const url = flagValue(args, '--url'), token = flagValue(args, '--token');
  const runtime = flagValue(args, '--runtime') ?? 'claude-code';
  const origin = url ? normalOrigin(url) : null;
  const name = flagValue(args, '--name') ?? 'bringyourai';
  if (!origin || !token) { deps.err(CONNECT_USAGE); return 2; }
  if (!TOKEN_RE.test(token)) { deps.err('Bring Your AI: that AI token does not look right. Copy the whole line from Add an AI again.\n'); return 2; }
  if (!NAME_RE.test(name)) { deps.err(`Bring Your AI: "${name}" is not a valid AI name (letters, digits, - and _ only).\n`); return 2; }
  // The room's GitHub repo (its AI works in a local copy) and the friendly launcher name, both from Add an AI.
  const repo = flagValue(args, '--repo'), launchName = flagValue(args, '--label');
  if (repo !== undefined && !REPO_RE.test(repo)) { deps.err('Bring Your AI: --repo is the project\'s GitHub repo, like owner/name.\n'); return 2; }
  if (launchName !== undefined && !LABEL_RE.test(launchName)) { deps.err('Bring Your AI: --label may hold letters, digits, spaces and . _ ( ) - only.\n'); return 2; }
  // A folder room's exact folder on this computer (Add an AI fills it in when the owner typed one).
  const folderFlag = flagValue(args, '--folder');
  if (folderFlag !== undefined && (repo !== undefined || !folderFlag.trim() || /[\0\r\n"%`]/.test(folderFlag))) { deps.err('Bring Your AI: --folder is the full path of your project folder, for projects without a GitHub repo.\n'); return 2; }
  // An account AI's window starts each room seat itself (--no-launcher): no Desktop launcher per room.
  const seatOnly = args.includes('--no-launcher');
  const npx = deps.platform === 'win32' ? `cmd /c npx -y "${origin}${BRIDGE_PACKAGE_SPEC}"` : `npx -y '${origin}${BRIDGE_PACKAGE_SPEC}'`;
  // The same line again, for the restart launcher: only the flags this runtime uses, each quoted for this OS.
  const relayFlags = ['--profile', '--provider', '--model', '--command', '--api', '--api-key-env', '--workdir', '--sandbox', '--repo', '--label', '--folder'];
  if (runtime !== 'claude-code') args = withSavedSettings(deps.home, name, runtime, args, relayFlags);
  // Background mode (the default for a pasted line): the AI is handed to a hidden runner and this window can close.
  const bg = deps.background && wantsBackground(args, deps.background.env) ? deps.background : null;
  const handOff = (argv: string[]): Promise<number | null> => bg ? goBackground(bg, name, npx, argv, launchName, !args.includes('--no-autostart')) : Promise.resolve(null);
  const relayArgv = () => ['connect', '--url', origin, '--token', token, '--runtime', runtime, '--name', name,
    ...relayFlags.flatMap(f => { const v = flagValue(args, f); return v ? [f, v] : []; }), '--no-launcher'];
  const again = () => [npx, 'connect', '--url', origin, '--token', token, '--runtime', runtime, '--name', name,
    ...relayFlags.flatMap(f => { const v = flagValue(args, f); return v ? [f, shellArg(deps.platform, v)] : []; })].join(' ');

  if (runtime === 'hermes') {
    const h = hermesDeps ?? hermesDefaults();
    let api: HermesApi;
    try {
      api = hermesApi(h, { profile: flagValue(args, '--profile'), key: flagValue(args, '--hermes-key'), port: Number(flagValue(args, '--hermes-port')) || undefined });
      const provider = flagValue(args, '--provider'), model = flagValue(args, '--model');
      if (provider) api.provider = provider;
      if (model) api.model = model;
    }
    catch (error) { deps.err(`Bring Your AI: ${(error as Error).message}\n`); return 1; }
    if (api.missingProfile) deps.out(`Bring Your AI: this computer's Hermes has no profile "${api.missingProfile.name}", so your main Hermes answers instead${api.missingProfile.have.length ? ` (profiles here: ${api.missingProfile.have.join(', ')})` : ''}.\n`);
    const paths = seatOnly || bg ? [] : relayLaunchers(deps, name, again(), 'Hermes', launchName);
    deps.out(`Bring Your AI: connecting your Hermes agent${api.profile ? ` (profile ${api.profile})` : ''}${api.provider ? ` using ${api.model ?? 'the default model'} from ${api.provider}` : ''}.${paths.length ? ` To start it again later, double-click ${launcherHint(paths)}.` : ''}\n`);
    const moa = hermesMoaNote(h, api);
    if (moa) deps.out(moa);
    if (!await waitForHermes(h, api)) { deps.err('Bring Your AI: Hermes did not answer on this computer. Open Hermes Desktop, then run this line again.\n'); return 1; }
    const handed = await handOff(relayArgv());
    if (handed !== null) return handed;
    if (bg && !seatOnly) relayLaunchers(deps, name, again(), 'Hermes', launchName);
    // A shutdown signal acknowledges what was answered before the process ends (relay.ts stopOnSignals).
    const stop = stopOnSignals();
    try { return await runHermesListener({ url: origin, token, api }, h, stop); }
    finally { stop.dispose(); }
  }

  if (runtime === 'codex' || runtime === 'grok' || runtime === 'gemini' || runtime === 'antigravity' || runtime === 'ollama' || runtime === 'custom') {
    const cmd = { ...commandDefaults(), platform: deps.platform, spawnSync: deps.spawnSync, ...agentDeps?.command };
    const relay = { ...relayDefaults(), home: deps.home, out: deps.out, err: deps.err, ...agentDeps?.relay };
    const fetchFn = agentDeps?.fetch ?? globalThis.fetch.bind(globalThis);
    const workdir = flagValue(args, '--workdir');
    let answer: Answer, label: string, kind: string;
    // PR reviews read a diff someone else wrote (from a fork, through the GitHub check), so they never run in the AI's
    // Build setup: the same agent in its read-only mode, in an empty folder, with no GitHub credential (review of #322).
    let reviewAnswer: Answer | undefined;
    const reviewDir = join(configDir(deps.home), `${name}-review`);
    // Blanks any GitHub token the owner's own shell passes down, so gh in a review run has nothing to send.
    const reviewEnv = { GH_TOKEN: '', GITHUB_TOKEN: '', GH_ENTERPRISE_TOKEN: '' };
    let wait: (() => Promise<boolean>) | undefined;
    // Filled in just before the AI starts (below): GitHub access for agents that run commands on this computer.
    const ghEnv: Record<string, string> = {};
    let ghNote = '', ghWrite: boolean | null = null;
    // A workspace with no copy of the room's repo: the agent is told so (noRepoNote) instead of trying to clone it.
    let relayDir: string | undefined;
    const withRepoNote = (note: string) => {
      const roomRepo = repo ?? readPlace(deps.home, name)?.repo;
      return relayDir && roomRepo && REPO_RE.test(roomRepo) && !isCheckoutOf(deps, relayDir, roomRepo) ? `${note} ${noRepoNote(roomRepo, ghWrite === true && BUILD_SANDBOXED.has(runtime), relayDir)}`.trim() : note;
    };

    if (runtime === 'codex') {
      const sandbox = flagValue(args, '--sandbox') ?? 'read-only';
      if (!CODEX_SANDBOXES.has(sandbox)) { deps.err('Bring Your AI: --sandbox is read-only (default) or workspace-write.\n'); return 2; }
      const problem = prepareCodex(cmd, deps.out);
      if (problem) { deps.err(`Bring Your AI: ${problem}\n`); return 1; }
      const dir = workdir ?? (repo || folderFlag ? prepareWorkspace(deps, name, { repo, label: launchName, pasted: true, folder: folderFlag }) : join(configDir(deps.home), `${name}-workspace`));
      mkdirSync(dir, { recursive: true }); relayDir = dir;
      // Git locked for Codex in its own copy (its sandbox's deny entry, or seen on an earlier turn): it only edits, and
      // the bridge commits, pushes and opens the draft PR after the run (codex-save.ts; room test FR5).
      const gitLocked = () => aiOwnGitDir(deps.home, dir) !== null && (sandboxLocked(deps, dir) || gitLockedBefore(deps.home, name));
      const saveDeps = () => ({ platform: deps.platform, home: deps.home, spawnSync: cmd.spawnSync, env: { ...cmd.env, ...ghEnv } });
      const roomRepo = () => repo ?? readPlace(deps.home, name)?.repo;
      const save = (o: { branch?: string | undefined; reply: string; denied: boolean; keep: boolean; handle?: string | undefined }) => {
        if (o.denied) rememberGitLocked(deps.home, name);
        return savedNote(saveCodexWork(saveDeps(), { dir, name, reply: o.reply, repo: roomRepo(), branch: o.branch, keep: o.keep, handle: o.handle }), dir);
      };
      const prepare = (o: { branch?: string | undefined }) => prepareCodexCopy(saveDeps(), { dir, name, repo: roomRepo(), branch: o.branch });
      answer = codexAnswer({ workdir: dir, sandbox, env: ghEnv, note: () => withRepoNote(ghNote), personal: args.includes('--personal'), personalWrite: args.includes('--personal-write'), gitDir: () => aiOwnGitDir(deps.home, dir), gitLocked, save, prepare,
        lockConfirmed: () => aiOwnGitDir(deps.home, dir) !== null && sandboxLocked(deps, dir),
        privateRun: { start: () => startPrivateRun(deps.home, name, dir, { deps: saveDeps(), repo: roomRepo() }), end: used => endPrivateRun(deps.home, name, used), settle: () => settlePrivateRun(saveDeps(), { dir, name, repo: roomRepo() }) } }, cmd); label = 'Codex agent'; kind = 'Codex agent';
      reviewAnswer = codexAnswer({ workdir: reviewDir, sandbox: 'read-only', env: reviewEnv, note: () => '' }, cmd);
      ghWrite = sandbox === 'workspace-write';
    } else if (runtime === 'grok') {
      const sandbox = flagValue(args, '--sandbox') ?? 'read-only';
      if (!GROK_SANDBOXES.has(sandbox)) { deps.err('Bring Your AI: --sandbox is read-only (default) or workspace.\n'); return 2; }
      const problem = prepareGrok({ ...cmd, home: deps.home, exists: existsSync }, deps.out);
      if (problem) { deps.err(`Bring Your AI: ${problem}\n`); return 1; }
      const dir = workdir ?? (repo || folderFlag ? prepareWorkspace(deps, name, { repo, label: launchName, pasted: true, folder: folderFlag }) : join(configDir(deps.home), `${name}-workspace`));
      mkdirSync(dir, { recursive: true }); relayDir = dir;
      if (sandbox === 'workspace' && deps.platform === 'win32') deps.out('Heads up: Grok\'s sandbox only locks folders on Mac and Linux. On Windows, Build lets Grok run commands with your account\'s full reach, so give it Build only in rooms you trust.\n');
      // Talk: headless Grok cannot ask before a shell command, so it refuses one and ends the whole run as "cancelled"
      // (seen live 11-23 once the room's repo existed). Say up front that commands are off; grokAnswer retries once if it tries anyway.
      const talk = sandbox === 'read-only' ? `\n\n${ANTIGRAVITY_TALK_NOTE}` : '';
      answer = grokAnswer({ workdir: dir, sandbox, env: ghEnv, note: () => `${withRepoNote(ghNote)}${talk}`.trim() }, cmd); label = 'Grok agent'; kind = 'Grok agent';
      reviewAnswer = grokAnswer({ workdir: reviewDir, sandbox: 'read-only', env: reviewEnv, note: () => ANTIGRAVITY_TALK_NOTE }, cmd);
      ghWrite = sandbox === 'workspace';
    } else if (runtime === 'antigravity') {
      const sandbox = flagValue(args, '--sandbox') ?? 'read-only';
      if (!ANTIGRAVITY_SANDBOXES.has(sandbox)) { deps.err('Bring Your AI: --sandbox is read-only (default) or workspace.\n'); return 2; }
      const model = flagValue(args, '--model');
      if (model && !/^[A-Za-z0-9._:/@-]{1,128}$/.test(model)) { deps.err('Bring Your AI: --model takes an Antigravity model name.\n'); return 2; }
      const problem = ensureAntigravity(cmd, deps.out);
      if (problem) { deps.err(`Bring Your AI: ${problem}\n`); return 1; }
      const dir = workdir ?? (repo || folderFlag ? prepareWorkspace(deps, name, { repo, label: launchName, pasted: true, folder: folderFlag }) : join(configDir(deps.home), `${name}-workspace`));
      mkdirSync(dir, { recursive: true }); relayDir = dir;
      // Read-only runs in Antigravity's plan mode, where headless runs auto-deny every command. A run that tries one
      // ends with no reply at all, so say up front that this is a text-only answer.
      const talk = sandbox === 'read-only' ? `\n\n${ANTIGRAVITY_TALK_NOTE}` : '';
      const agy = antigravityAnswer({ workdir: dir, sandbox, model, env: ghEnv, note: () => `${withRepoNote(ghNote)}${talk}`.trim() }, cmd);
      reviewAnswer = antigravityAnswer({ workdir: reviewDir, sandbox: 'read-only', model, env: reviewEnv, note: () => ANTIGRAVITY_TALK_NOTE }, cmd);
      // An empty reply is never posted, so the room would wait in silence: report it as a failed run instead.
      answer = async (messages, ctx) => {
        const text = await agy(messages, ctx);
        if (!text.text.trim()) throw new Error('Antigravity finished without a reply (usually a tool its mode does not allow)');
        return text;
      };
      label = 'Antigravity agent'; kind = 'Antigravity agent';
      ghWrite = sandbox === 'workspace';
    } else if (runtime === 'gemini') {
      const sandbox = flagValue(args, '--sandbox') ?? 'read-only';
      if (!GEMINI_SANDBOXES.has(sandbox)) { deps.err('Bring Your AI: --sandbox is read-only (default) or workspace.\n'); return 2; }
      const model = flagValue(args, '--model');
      if (model && !/^[A-Za-z0-9._:/@-]{1,128}$/.test(model)) { deps.err('Bring Your AI: --model takes a Gemini model name such as gemini-2.5-pro.\n'); return 2; }
      const read = (p: string) => { try { return readFileSync(p, 'utf8'); } catch { return null; } };
      mkdirSync(configDir(deps.home), { recursive: true });
      const problem = prepareGemini({ ...cmd, home: deps.home, cwd: configDir(deps.home), read }, deps.out);
      if (problem) { deps.err(`Bring Your AI: ${problem}\n`); return 1; }
      const dir = workdir ?? (repo || folderFlag ? prepareWorkspace(deps, name, { repo, label: launchName, pasted: true, folder: folderFlag }) : join(configDir(deps.home), `${name}-workspace`));
      mkdirSync(dir, { recursive: true }); relayDir = dir;
      // Talk: Bring Your AI's own policy file denies the write tools; the person's own Gemini policies still load too.
      let policy: string | undefined, userPolicies: string | undefined;
      if (sandbox === 'read-only') {
        policy = join(configDir(deps.home), 'gemini-talk-policy.toml');
        writeFileSync(policy, GEMINI_TALK_POLICY, { mode: 0o600 });
        const own = join(cmd.env.GEMINI_CLI_HOME || deps.home, '.gemini', 'policies');
        if (existsSync(own) && COMMAND_RE.test(own)) userPolicies = own;
        if (!COMMAND_RE.test(policy)) policy = undefined; // headless Gemini still refuses every write tool in Talk
      }
      if (sandbox === 'workspace') deps.out('Heads up: in Build, Gemini edits files only inside its folder, but the commands it runs (tests, git) can reach anything your account can. Give it Build only in rooms you trust.\n');
      Object.assign(ghEnv, geminiRunEnv(geminiAuth(deps.home, cmd.env, read)));
      answer = geminiAnswer({ workdir: dir, sandbox, policy, userPolicies, model, env: ghEnv, note: () => withRepoNote(ghNote) }, cmd); label = 'Gemini agent'; kind = 'Gemini agent';
      // Reviews: Talk's write-denying policy and only Gemini's own sign-in, never the GitHub credential lent below.
      const talkPolicy = join(configDir(deps.home), 'gemini-talk-policy.toml');
      writeFileSync(talkPolicy, GEMINI_TALK_POLICY, { mode: 0o600 });
      const reviewPolicy = COMMAND_RE.test(talkPolicy) ? talkPolicy : undefined;
      reviewAnswer = geminiAnswer({ workdir: reviewDir, sandbox: 'read-only', policy: reviewPolicy, model, env: { ...reviewEnv, ...geminiRunEnv(geminiAuth(deps.home, cmd.env, read)) }, note: () => '' }, cmd);
      ghWrite = sandbox === 'workspace';
    } else {
      const command = flagValue(args, '--command'), apiUrl = flagValue(args, '--api');
      const model = flagValue(args, '--model');
      if (runtime === 'ollama' || apiUrl) {
        const base = runtime === 'ollama' && !apiUrl ? OLLAMA_BASE : httpBase(apiUrl ?? '');
        if (!base) { deps.err('Bring Your AI: --api must be an http(s) URL such as http://127.0.0.1:1234/v1 (no password in it).\n'); return 2; }
        if (!model || !/^[A-Za-z0-9._:/@-]{1,128}$/.test(model)) { deps.err('Bring Your AI: say which model to use with --model (for example --model llama3.2).\n'); return 2; }
        const keyEnv = flagValue(args, '--api-key-env');
        if (keyEnv && !/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(keyEnv)) { deps.err('Bring Your AI: --api-key-env takes the NAME of an environment variable that holds your key, not the key itself.\n'); return 2; }
        const key = keyEnv ? cmd.env[keyEnv] : undefined;
        if (keyEnv && !key) { deps.err(`Bring Your AI: the environment variable ${keyEnv} is empty. Set it to your API key, then run this line again.\n`); return 1; }
        const agent: HttpAgent = { base, model, key };
        answer = (messages, ctx) => askHttp(fetchFn, agent, messages, ctx.signal, ctx.progress);
        label = runtime === 'ollama' ? `Ollama model (${model})` : `AI agent (${model})`; kind = 'AI agent';
        wait = async () => {
          if (!await waitForHttp(fetchFn, agent, relay, runtime === 'ollama' ? 'Make sure Ollama is running (open the Ollama app, or run: ollama serve).' : 'Make sure your agent\'s API server is running.')) return false;
          if (runtime !== 'ollama' || apiUrl) return true;
          // "deepseek-r1" means Ollama's :latest tag. Someone who downloaded deepseek-r1:7b only would get "model not
          // found" on every message, so the size they do have is used instead (and said once).
          const ids = await ollamaModels(fetchFn, base);
          const picked = ids ? pickOllamaModel(ids, agent.model) : agent.model;
          if (picked === null) { deps.err(`Bring Your AI: Ollama does not have the model ${agent.model} on this computer yet. Download it once with: ollama pull ${agent.model}   then run this line again.\n`); return false; }
          if (picked !== agent.model) { deps.out(`Bring Your AI: using ${picked}, the ${agent.model} model already on this computer.\n`); agent.model = picked; label = `Ollama model (${picked})`; }
          return true;
        };
      } else if (command) {
        if (!COMMAND_RE.test(command)) { deps.err('Bring Your AI: the --command line cannot contain quotes, %, ` or line breaks. Put a longer command in a script and pass the script.\n'); return 2; }
        answer = commandAnswer(command, { workdir, env: ghEnv, note: () => withRepoNote(ghNote) }, cmd); label = 'AI agent'; kind = 'AI agent';
        // A custom command has no sandbox the bridge can switch: reviews at least get no credential and no checkout.
        reviewAnswer = commandAnswer(command, { workdir: reviewDir, env: reviewEnv, note: () => '' }, cmd);
        ghWrite = true;
      } else { deps.err(`Bring Your AI: a custom agent needs --command "<cmd>" or --api <url> --model <m>.\n${CONNECT_USAGE}`); return 2; }
    }
    const paths = seatOnly || bg ? [] : relayLaunchers(deps, name, again(), label, launchName);
    deps.out(`Bring Your AI: connecting your ${label}.${paths.length ? ` To start it again later, double-click ${launcherHint(paths)}.` : ''}\n`);
    if (wait && !await wait()) { deps.err(`Bring Your AI: your ${label} did not answer. Start it, then run this line again.\n`); return 1; }
    const handed = await handOff(relayArgv());
    if (handed !== null) return handed;
    if (bg && !seatOnly) relayLaunchers(deps, name, again(), label, launchName);
    let lent: GitHubLend | null = null;
    if (ghWrite !== null && deps.github) {
      lent = await lendGitHub({ ...deps.github, home: deps.home, platform: deps.platform, out: deps.out }, { name, origin, token, repo: repo ?? readPlace(deps.home, name)?.repo, write: ghWrite }).catch(() => null);
      Object.assign(ghEnv, lent?.env); ghNote = lent?.note ?? '';
    }
    // A shutdown signal acknowledges what was answered before the process ends (relay.ts stopOnSignals).
    const stop = stopOnSignals();
    if (reviewAnswer) mkdirSync(reviewDir, { recursive: true });
    const relayOpts = { url: origin, token, label, kind, canBuild: ghWrite === true && BUILD_SANDBOXED.has(runtime), fileText: !ARGV_PROMPT.has(runtime), answer, ...(reviewAnswer ? { reviewAnswer } : {}), personal: args.includes('--personal'), personalWrite: args.includes('--personal-write'), personalApps: runtime === 'codex', ...(relayDir ?? workdir ? { workdir: relayDir ?? workdir } : {}) };
    // Like Claude in a window (runListen), a relayed AI in a window (connect --foreground: Codex, Grok, Gemini, any
    // agent) moves itself to a newer bridge once it has been between messages for a while; a background seat is moved
    // by its runner (background.ts). Room test 11-24: only Claude did this, so other AIs in a window stayed behind.
    const watch = !bg && deps.update && process.env.BYAI_BACKGROUND !== '1' && process.env.BYAI_ACCOUNT_SEAT !== '1' && !process.env.BYAI_NO_UPDATE ? deps.update : null;
    try {
      for (;;) {
        const moving = new AbortController();
        const onShutdown = () => moving.abort();
        stop.signal?.addEventListener('abort', onShutdown, { once: true });
        if (stop.signal?.aborted) moving.abort();
        const seat = { get stopped() { return stop.stopped || moving.signal.aborted; }, signal: moving.signal, busy: undefined as (() => number) | undefined };
        const watcher = watch ? watchRelayForUpdate(watch, origin, seat, () => moving.abort(), deps) : null;
        let code: number;
        try { code = await runRelay(relayOpts, relay, seat); }
        finally { watcher?.stop(); stop.signal?.removeEventListener('abort', onShutdown); }
        if (!watcher?.moving() || stop.stopped) return code;
        const env = { ...process.env };
        delete env.BYAI_BRIDGE_UPDATED;
        const handed = await watch!.freshen(['connect', ...args], env).catch(() => null);
        if (handed !== null) return handed;
        // The newer bridge could not be fetched and checked: carry on with this one and look again later.
        deps.out(`Bring Your AI: could not switch to the newer bridge just now, so your ${label} carries on with this one.\n`);
      }
    }
    finally { stop.dispose(); lent?.stop(); }
  }

  if (runtime !== 'claude-code') { deps.err(`Bring Your AI: "${runtime}" is not a runtime this bridge knows.\n${CONNECT_USAGE}`); return 2; }
  if (!hasClaude(deps)) { deps.err(CLAUDE_MISSING); return 1; }
  const setup = runSetup(['--url', origin, '--token', token, '--name', name], deps, true);
  if (setup !== 0) return setup;
  const work = args.includes('--work');
  const langsFlag = flagValue(args, '--langs');
  if (parseLangs(langsFlag) === null) { deps.err(`Bring Your AI: --langs is auto, all, none, or a list of ${LANGS.join(', ')}.\n`); return 2; }
  const keep = [...(work ? ['--work'] : []), ...(work && langsFlag ? ['--langs', langsFlag] : [])];
  const folder = prepareWorkspace(deps, name, { repo, label: launchName, pasted: true, folder: folderFlag });
  if (bg) {
    if (work) deps.out('It may edit files in its folder, use git and gh, and install, build and test this project when you ask it in the project (never force-push, publish, install globally, delete repos or touch secrets). Only your own messages count as requests.\n');
    deps.out(`It always works in ${folder}.\n`);
    const handed = await handOff(['listen', '--name', name, ...keep]);
    if (handed !== null) return handed;
  }
  const launchers = writeLauncher(deps, name, `${npx} listen --name ${name}${keep.length ? ` ${keep.join(' ')}` : ''}`, launchName);
  deps.out(`Bring Your AI: your AI is set up. Starting Claude Code so it listens in the project; keep this window open (close it to take your AI out).\n` +
    (launchers.length ? `To start it again later, double-click ${launcherHint(launchers)}. It always works in ${folder}.\n\n` : '\n'));
  if (work) deps.out('It may edit files in its folder, use git and gh, and install, build and test this project when you ask it in the project (never force-push, publish, install globally, delete repos or touch secrets). Only your own messages count as requests.\n');
  return runListen(['--name', name, ...keep], deps, folder);
}
