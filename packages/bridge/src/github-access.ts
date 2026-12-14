import { spawnSync as nodeSpawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * GitHub access for the AI, with nothing for its owner to install or sign in to by hand.
 *
 * Before an AI starts, the bridge checks whether git and the GitHub CLI already have a GitHub sign-in on this computer.
 * Whatever is missing is filled in from the room: the bridge trades its room key for a short-lived token of the
 * Bring Your AI GitHub App (POST /api/github-token), scoped to the room's repo and never more than the owner's own
 * GitHub permission, and points only the AI's own processes at it:
 *  - gh: GH_CONFIG_DIR, a private folder whose hosts.yml holds the token;
 *  - git: GIT_CONFIG_GLOBAL, a private config that includes the person's own one and adds a credential helper that
 *    reads the token file.
 * The person's own ~/.gitconfig, gh sign-in and credential manager are never changed. The token is refreshed before
 * it expires (GitHub gives an hour), and none of these variable names contain KEY, TOKEN or SECRET, so Codex's
 * default environment filter passes them to the commands it runs.
 */
export interface GitHubAccessDeps {
  home: string;
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  fetch: typeof fetch;
  spawnSync: typeof nodeSpawnSync;
  out(text: string): void;
  setInterval(fn: () => void, ms: number): { unref?(): void };
  clearInterval(handle: unknown): void;
}
export const githubAccessDefaults = (): GitHubAccessDeps => ({
  home: process.env.HOME ?? process.env.USERPROFILE ?? '', platform: process.platform, env: process.env, fetch: globalThis.fetch.bind(globalThis),
  spawnSync: nodeSpawnSync, out: t => process.stdout.write(t),
  setInterval: (fn, ms) => setInterval(fn, ms), clearInterval: h => clearInterval(h as NodeJS.Timeout),
});

export interface GitHubLend {
  /** Variables for the AI's processes (empty when the person's own sign-ins already cover everything). */
  env: Record<string, string>;
  /** What the AI is told about its GitHub access, or '' when nothing was lent. */
  note: string;
  stop(): void;
}
const NONE: GitHubLend = { env: {}, note: '', stop() {} };
/**
 * What an AI with no GitHub access is told, so it says how access really comes instead of inventing a setting
 * (12-08: a chat-added Codex told the owner to "enable repository access in My AIs", which does not exist).
 */
export const noGitHubNote = (repo: string, write: boolean) =>
  `You have no GitHub access to ${repo} on this computer${write ? ', so you cannot push or open PRs' : ''}. ` +
  'If your owner asks for it, say it comes one of two ways: the project lends its own access when the project\'s owner ' +
  'connected GitHub to Bring Your AI for this repo, or your owner signs in on this computer themselves (gh auth login, run ' +
  'by them in their own terminal). There is no switch for it in My AIs or anywhere else on the website, so never point them to one.';
const REPO_RE = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;
const REFRESH_MS = 30 * 60_000;
/** Prompts off: a probe or an AI must never hang on a sign-in window. */
const QUIET = { GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GH_PROMPT_DISABLED: '1' };

type QuietCommandDeps = Pick<GitHubAccessDeps, 'platform' | 'env' | 'spawnSync'>;

function spawnQuietly(deps: QuietCommandDeps, cmd: string, args: string[],
  { input, timeout = 20_000, killSignal }: { input?: string; timeout?: number; killSignal?: NodeJS.Signals } = {}) {
  // On Windows gh is a .cmd shim that Node only runs through the shell. Arguments go in one pre-quoted line then:
  // passing an args array with shell:true makes Node print a DEP0190 security warning in the person's window.
  const viaShell = deps.platform === 'win32' && cmd === 'gh';
  const spawnOpts = {
    input, stdio: [input === undefined ? 'ignore' : 'pipe', 'ignore', 'ignore'] as ('ignore' | 'pipe')[],
    timeout, ...(killSignal ? { killSignal } : {}), windowsHide: true, env: { ...deps.env, ...QUIET },
  };
  return viaShell
    ? deps.spawnSync([cmd, ...args.map(a => /[\s"&|<>^]/.test(a) ? `"${a.replace(/"/g, '')}"` : a)].join(' '), [], { ...spawnOpts, shell: true })
    : deps.spawnSync(cmd, args, spawnOpts);
}

function quietRun(deps: GitHubAccessDeps, cmd: string, args: string[], input?: string): boolean {
  try {
    const r = spawnQuietly(deps, cmd, args, { input });
    return !!r && r.status === 0 && !r.error;
  } catch { return false; }
}

type LocalToolStatus = 'available' | 'unavailable' | 'unverified';
const LOCAL_TOOL_ENV = new Set(['PATH', 'PATHEXT', 'SYSTEMROOT', 'WINDIR', 'COMSPEC',
  'HOME', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'PROGRAMFILES', 'PROGRAMFILES(X86)', 'PROGRAMW6432']);

function localToolStatus(deps: QuietCommandDeps, name: 'git' | 'gh'): LocalToolStatus {
  try {
    const result = spawnQuietly(deps, name, ['--version'], { timeout: 3_000, killSignal: 'SIGKILL' });
    if ((result.error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') return 'unavailable';
    if (result.error || result.status === null || result.signal) return 'unverified';
    return result.status === 0 ? 'available' : 'unavailable';
  } catch { return 'unverified'; }
}

/** Local availability only. Do not pass credential variables or return subprocess output. */
export function checkLocalTools(deps: QuietCommandDeps = { platform: process.platform, env: process.env, spawnSync: nodeSpawnSync }) {
  const env = Object.fromEntries(Object.entries(deps.env).filter(([key]) => LOCAL_TOOL_ENV.has(key.toUpperCase())));
  const local = { ...deps, env };
  return { scope: 'bridge' as const, git: localToolStatus(local, 'git'), gh: localToolStatus(local, 'gh') };
}

export const hasGitCli = (deps: GitHubAccessDeps) => quietRun(deps, 'git', ['--version']);
export const hasGhCli = (deps: GitHubAccessDeps) => quietRun(deps, 'gh', ['--version']);
/** git already has a GitHub login saved (credential manager, store, gh setup-git...): asked without any prompt. */
export const gitSignedIn = (deps: GitHubAccessDeps) => quietRun(deps, 'git', ['credential', 'fill'], 'protocol=https\nhost=github.com\n\n');
export const ghSignedIn = (deps: GitHubAccessDeps) => quietRun(deps, 'gh', ['auth', 'status', '--hostname', 'github.com']);
/**
 * This computer's own git sign-in can read `repo` (an empty repo counts). A computer signed in to a different GitHub
 * account (work and personal, or a second account) is signed in but cannot see the room's private repo: the AI then
 * needs the room's access just as much as a computer with no sign-in at all.
 */
export const gitReaches = (deps: GitHubAccessDeps, repo: string) => quietRun(deps, 'git', ['ls-remote', `https://github.com/${repo}.git`, 'HEAD']);
export const ghReaches = (deps: GitHubAccessDeps, repo: string) => quietRun(deps, 'gh', ['api', `repos/${repo}`, '--silent']);

/** A git config value in double quotes, escaped. */
const gitQuote = (v: string) => `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
const slash = (p: string) => p.replace(/\\/g, '/');

/** The git config the AI's git reads instead of ~/.gitconfig: the person's own settings, then the room's GitHub login. */
export function lentGitConfig(home: string, env: NodeJS.ProcessEnv, tokenFile: string): string {
  const own = [env.GIT_CONFIG_GLOBAL, join(env.XDG_CONFIG_HOME || join(home, '.config'), 'git', 'config'), join(home, '.gitconfig')]
    .filter((p): p is string => !!p && existsSync(p));
  // An empty helper first drops the person's own helpers for github.com, so git never pops a sign-in window for the AI.
  const helper = `!f() { test "$1" = get && echo username=x-access-token && echo "password=$(cat '${slash(tokenFile)}')"; }; f`;
  return [
    '# Written by Bring Your AI for your AI only (its processes read it through GIT_CONFIG_GLOBAL). Your own git config is unchanged.',
    ...own.map(p => `[include]\n\tpath = ${gitQuote(slash(p))}`),
    '[credential "https://github.com"]',
    '\thelper =',
    `\thelper = ${gitQuote(helper)}`,
    '',
  ].join('\n');
}
export const lentGhHosts = (token: string) => `github.com:\n    oauth_token: ${token}\n    git_protocol: https\n    user: x-access-token\n`;

function writePrivate(file: string, text: string): void {
  writeFileSync(file, text, { mode: 0o600 });
  try { chmodSync(file, 0o600); } catch { /* Windows: the folder is in the person's own profile */ }
}

/**
 * Sets up GitHub access for the AI `name` in the room `origin` (its room key `token`) on `repo`. `write` asks for
 * push and PR rights (Build AIs); the server still caps them at what the owner has on GitHub. Never throws: on any
 * problem the AI simply runs with whatever sign-in this computer already has.
 */
export async function lendGitHub(deps: GitHubAccessDeps, opts: { name: string; origin: string; token: string; repo?: string; write: boolean }): Promise<GitHubLend> {
  if (!opts.repo || !REPO_RE.test(opts.repo)) return NONE;
  const git = hasGitCli(deps), gh = hasGhCli(deps);
  const gitOwn = git && gitSignedIn(deps), ghOwn = gh && ghSignedIn(deps);
  // Signed in, but to an account that cannot see this repo: lend as if there were no sign-in.
  const gitBlind = gitOwn && !gitReaches(deps, opts.repo);
  const ghBlind = ghOwn && !ghReaches(deps, opts.repo);
  const needGit = git && (!gitOwn || gitBlind);
  const needGh = gh && (!ghOwn || ghBlind);
  if (!git) deps.out(`Bring Your AI: git is not installed on this computer, so your AI cannot download or push code. Install it once (${deps.platform === 'win32' ? 'winget install --id Git.Git -e' : deps.platform === 'darwin' ? 'xcode-select --install' : 'your package manager, e.g. sudo apt install git'}), then start your AI again.\n`);
  if (!needGit && !needGh && gh) return NONE;

  const ask = async () => {
    const res = await deps.fetch(`${opts.origin}/api/github-token`, {
      method: 'POST', headers: { authorization: `Bearer ${opts.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ access: opts.write ? 'write' : 'read' }), signal: AbortSignal.timeout(30_000),
    });
    const body = await res.json().catch(() => ({})) as { token?: unknown; access?: unknown; note?: unknown; message?: unknown };
    if (!res.ok || typeof body.token !== 'string' || !body.token) return { error: res.status === 404 ? '' : typeof body.message === 'string' ? body.message : `the website answered ${res.status}` };
    return { token: body.token, access: body.access === 'write' ? 'write' as const : 'read' as const, note: typeof body.note === 'string' ? body.note : '' };
  };
  let first;
  try { first = await ask(); } catch { first = { error: 'could not reach Bring Your AI' }; }
  if ('error' in first) {
    if (first.error) deps.out(gitBlind || ghBlind
      ? `Bring Your AI: this computer's GitHub sign-in cannot see ${opts.repo}, and the project could not lend its own access (${first.error}). Your AI can still chat.\n`
      : `Bring Your AI: your AI has no GitHub sign-in on this computer and the project could not lend one (${first.error}). It can still chat${opts.write ? ', but cannot push or open PRs' : ''}.\n`);
    return gitOwn && !gitBlind ? NONE : { ...NONE, note: noGitHubNote(opts.repo, opts.write) };
  }

  const dir = join(deps.home, '.bringyourai', 'github', opts.name);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tokenFile = join(dir, 'access');
  const save = (t: string) => {
    writePrivate(tokenFile, t);
    if (needGh || !gh) writePrivate(join(dir, 'hosts.yml'), lentGhHosts(t));
  };
  save(first.token);
  const env: Record<string, string> = { GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', BYAI_GITHUB_ACCESS_FILE: tokenFile };
  if (needGit) { const cfg = join(dir, 'gitconfig'); writePrivate(cfg, lentGitConfig(deps.home, deps.env, tokenFile)); env.GIT_CONFIG_GLOBAL = cfg; }
  if (needGh || !gh) { env.GH_CONFIG_DIR = dir; env.GH_PROMPT_DISABLED = '1'; }

  const can = first.access === 'write' ? 'read the code, push branches, and open and comment on PRs and issues' : 'read the code, PRs and issues';
  const why = gitBlind || ghBlind ? ' This computer is signed in to a GitHub account that cannot see it, so your own sign-in is left alone and only your AI uses the project\'s.' : ' (nothing to sign in to)';
  deps.out(`Bring Your AI: your AI can ${can} on ${opts.repo} using the project's GitHub access.${why}${first.note ? ` ${first.note}` : ''}\n`);
  const note = `GitHub access for ${opts.repo} is already set up for you (${first.access === 'write' ? 'read and write' : 'read only'}): ` +
    `${gh ? 'gh and git work as they are, with no sign-in' : 'git works with no sign-in; gh is not installed, so for PRs and issues call the GitHub REST API with curl and the header "Authorization: Bearer <token>", reading the token from the file named in the BYAI_GITHUB_ACCESS_FILE environment variable (never print it)'}. ` +
    'Never run gh auth login or change git credentials.';

  const timer = deps.setInterval(() => {
    ask().then(next => { if (!('error' in next)) save(next.token); }).catch(() => { /* keep the current token; try again next round */ });
  }, REFRESH_MS);
  timer.unref?.();
  return { env, note, stop: () => deps.clearInterval(timer) };
}
