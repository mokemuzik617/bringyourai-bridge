import { createHash } from 'node:crypto';
import type { spawnSync as nodeSpawnSync } from 'node:child_process';
import { accessSync, closeSync, constants, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, readlinkSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, resolve, sep } from 'node:path';
import { folderPathProblem, secretIn } from '@bringyourai/shared';
import { REPO_RE, aiOwnGitDir } from './workspace.js';

/**
 * The bridge saves a Build Codex's work for it when Codex's own sandbox keeps git locked in its copy.
 *
 * Codex CLI 0.166 on Windows adds its own read-only entry for <copy>/.git after the writable one the bridge grants
 * (agents.ts codexCommand), and HTTPS git inside its sandbox cannot reach a credential (room test FR5: "Unable to create
 * .git/HEAD.lock: Permission denied", ".git/FETCH_HEAD: Permission denied", "SEC_E_NO_CREDENTIALS"). It could edit files
 * but never commit, push or open a pull request, so an owner with no other Build AI had work stranded on this computer.
 * Now Codex just edits, and after its run the bridge itself (outside the sandbox) commits the changes on a task branch,
 * pushes it with the project's GitHub access (github-access.ts) and opens a draft pull request, or adds to the open one.
 *
 * Why it is safe for the bridge to run git here, when it otherwise runs no git in an AI's folder (workspace.ts ownWorktree):
 *  - It only does this in the AI's own copy under ~/BringYourAI/worktrees (aiOwnGitDir: a real .git folder, reached
 *    through no links, with no linked entries in it) and only when git there was locked for Codex: Codex could not
 *    write that .git, so it could not plant hooks or config in it. That is the main protection.
 *  - On top, the .git folder is checked before any git runs (gitTampered): no commondir, config.worktree, alternates or
 *    gitdir redirects, a plain HEAD, and a config holding only the settings a clone and the bridge write (core basics,
 *    origin's url and fetch, branch tracking, user name and email). Anything else, such as an include, hooksPath,
 *    fsmonitor, a filter, an external diff, an editor or a pager, and nothing runs at all.
 *  - Every git call names --git-dir and --work-tree, turns hooks off (core.hooksPath is an empty folder the bridge just
 *    made), fsmonitor and the untracked cache off, and runs no command that looks into nested repos (no status or diff):
 *    only add, write-tree, commit-tree, update-ref, symbolic-ref, rev-parse, ls-remote, fetch, push and (on a clean tree)
 *    checkout of a task branch from GitHub.
 *  - It pushes to https://github.com/<room repo>.git spelled out, with every other transport off, never origin's URL.
 *    No push is ever forced, and it never pushes to main of a repo that has branches: an empty repo (no branches at
 *    all) gets main from one empty "Start" commit and the work on its own branch, the same rule the git guard keeps.
 *  - git reads no system config and only a global config the bridge writes for the save (safeGitConfig: credential
 *    helpers by full path, TLS, proxy, line endings, name and email), with an empty attributes file, and every setting
 *    it sees is checked first: no filter, diff or merge driver (git-lfs...) runs on what the AI wrote.
 *  - Work from a run that used the owner's personal apps or notes never leaves this computer, then or later
 *    (privateMark blocks every save and task switch of that copy until the work is gone), and no PR body quotes a reply.
 *  - git and gh run by their full path from PATH (findTool: never a folder inside the copy, never a relative entry) and
 *    from the bridge's own folders, never from the copy, where Windows would look for git.exe first.
 *  - gh runs in the bridge's own folder with REST calls and the request body on stdin, never through a shell line
 *    built from the AI's words.
 * Secrets and installs that a missing .gitignore would let in (.env files, keys, node_modules) are left out of the commit.
 */
export interface SaveDeps {
  platform: NodeJS.Platform;
  home: string;
  spawnSync: typeof nodeSpawnSync;
  /** Environment for git and gh: the process's own plus the room's lent GitHub access (GIT_CONFIG_GLOBAL, GH_CONFIG_DIR). */
  env: NodeJS.ProcessEnv;
  now?(): number;
  /** Where the repo lives; https://github.com/<repo>.git unless a test points it at a local copy. */
  remoteUrl?(repo: string): string;
}
export type SaveResult =
  | { saved: true; branch: string; pr: string | null; reused: boolean; started: boolean }
  | { saved: false; why: string };

/** Paths a commit never carries, whatever .gitignore says: secrets and downloaded packages. */
const LEFT_OUT = ['**/.env', '**/.env.*', '**/*.pem', '**/*.key', '**/id_rsa*', '**/id_ed25519*', '**/node_modules/**'];
/** A task or save branch name the bridge may push: plain characters, nothing git would read as an option or a range. */
const BRANCH_RE = /^(?!-)(?!.*\.\.)(?!.*\/\/)(?!.*\/$)(?!.*\.lock$)(?!.*\.$)[A-Za-z0-9][A-Za-z0-9._\/-]{0,199}$/;
const EMPTY_TREE = /^(4b825dc642cb6eb9a060e54bf8d69288fbee4904|6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321)$/;
/** The only settings an AI copy's .git/config may hold: what git clone and the bridge (ownWorktree) write there. */
const ALLOWED_CONFIG: Record<string, RegExp> = {
  core: /^(repositoryformatversion|filemode|bare|logallrefupdates|symlinks|ignorecase|precomposeunicode|autocrlf|safecrlf|longpaths|checkstat|trustctime|quotepath)$/,
  'remote "origin"': /^(url|fetch)$/,
  user: /^(name|email)$/,
  extensions: /^objectformat$/,
  lfs: /^repositoryformatversion$/,
};

/** Why `<copy>/.git` is not one the bridge will run git in, or null when it looks as git clone and the bridge left it. */
export function gitTampered(git: string): string | null {
  for (const f of ['commondir', 'gitdir', 'config.worktree', join('objects', 'info', 'alternates')]) if (existsSync(join(git, f))) return `found ${f.replace(/\\/g, '/')}`;
  let head = '', config = '';
  try { head = readFileSync(join(git, 'HEAD'), 'utf8'); config = readFileSync(join(git, 'config'), 'utf8'); } catch { return 'could not read it'; }
  if (!/^(ref: refs\/heads\/[A-Za-z0-9._\/-]{1,200}|[0-9a-f]{40}|[0-9a-f]{64})\r?\n?$/.test(head)) return 'HEAD is not plain';
  let section: string | null = null;
  for (const raw of config.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || /^[#;]/.test(line)) continue;
    if (line.endsWith('\\')) return 'config has a continued line';
    const header = /^\[([A-Za-z0-9.-]+)(?:\s+"([^"\\]*)")?\]$/.exec(line);
    if (header) {
      const name = header[1]!.toLowerCase();
      section = header[2] === undefined ? name : name === 'branch' && BRANCH_RE.test(header[2]) ? 'branch' : `${name} "${header[2]}"`;
      if (section !== 'branch' && !ALLOWED_CONFIG[section]) return `config has [${line.slice(1, -1)}]`;
      continue;
    }
    const key = /^([A-Za-z][A-Za-z0-9-]*)\s*(?:=|$)/.exec(line)?.[1]?.toLowerCase();
    if (!key || !section) return 'config has a line git might read another way';
    // Branch tracking (remote, merge, and editors' own notes such as vscode-merge-base) runs nothing.
    if (section !== 'branch' && !ALLOWED_CONFIG[section]!.test(key)) return `config sets ${section}.${key}`;
  }
  return null;
}

/**
 * `name` (git, gh) as a full path from PATH, skipping relative entries and any folder inside the AI's copy `avoid`, and
 * refusing a hit that resolves (through links) into it; null when there is none. Spawning a bare name would let Windows
 * pick a git.exe from the current folder first (Codex security review), and a PATH entry in the copy would do the same.
 */
export function findTool(name: string, deps: Pick<SaveDeps, 'platform' | 'env'>, avoid: string): string | null {
  const win = deps.platform === 'win32';
  const pathKey = Object.keys(deps.env).find(k => k.toUpperCase() === 'PATH');
  const dirs = String((pathKey && deps.env[pathKey]) ?? '').split(win ? ';' : ':').map(d => d.trim().replace(/^"(.*)"$/, '$1')).filter(Boolean);
  const exts = win ? ['.exe', '.cmd', '.bat', '.com'] : [''];
  const real = (p: string) => { try { return realpathSync(p); } catch { return resolve(p); } };
  const fold = (p: string) => win ? p.toLowerCase() : p;
  const bad = [resolve(avoid), real(avoid)].map(fold);
  const within = (p: string) => bad.some(b => p === b || p.startsWith(b.endsWith(sep) ? b : b + sep));
  for (const dir of dirs) {
    if (!isAbsolute(dir) || within(fold(resolve(dir))) || within(fold(real(dir)))) continue;
    for (const ext of exts) {
      const file = join(dir, name + ext);
      try {
        if (!statSync(file).isFile()) continue;
        if (!win) accessSync(file, constants.X_OK);
        return within(fold(real(file))) ? null : file;
      } catch { /* not here */ }
    }
  }
  return null;
}

/** Branch-name-safe text for the AI's name. */
const slug = (name: string) => name.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'ai';
/** A short UTC stamp: 20261206-1432. */
const stamp = (ms: number) => new Date(ms).toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-');
/** A pull request title from the AI's reply: its first plain line. */
export function prTitle(reply: string, name: string): string {
  const line = reply.split(/\r?\n/).map(l => l.replace(/[#*`_>[\]]/g, '').replace(/\s+/g, ' ').trim()).find(l => l.length > 3) ?? '';
  return line ? (line.length > 72 ? `${line.slice(0, 69).trimEnd()}...` : line) : `Changes from ${name}`;
}

type Git = (args: string[], opts?: { input?: string; timeout?: number; author?: boolean; raw?: boolean }) => string | null;
interface Copy { git: Git; url: string; env: NodeJS.ProcessEnv; ghEnv: NodeJS.ProcessEnv; gitDir: string; author: Record<string, string> }
type Refused = { saved: false; why: string };

/** PATH as `env` has it, minus relative entries and folders inside the AI's copy, where a planted helper would run. */
function cleanPath(deps: Pick<SaveDeps, 'platform' | 'env'>, avoid: string): { key: string; value: string } {
  const win = deps.platform === 'win32', d = win ? ';' : ':';
  const key = Object.keys(deps.env).find(k => k.toUpperCase() === 'PATH') ?? 'PATH';
  const bad = [resolve(avoid), (() => { try { return realpathSync(avoid); } catch { return resolve(avoid); } })()].map(p => win ? p.toLowerCase() : p);
  const keep = String(deps.env[key] ?? '').split(d).filter(p => {
    const bare = p.trim().replace(/^"(.*)"$/, '$1');
    if (!bare || !isAbsolute(bare)) return false;
    let r = resolve(bare); try { r = realpathSync(bare); } catch { /* missing: harmless */ }
    const f = win ? r.toLowerCase() : r, g = win ? resolve(bare).toLowerCase() : resolve(bare);
    return !bad.some(b => [f, g].some(x => x === b || x.startsWith(b.endsWith(sep) ? b : b + sep)));
  });
  return { key, value: keep.join(d) };
}

/** The owner's git settings a save needs, and only those: credentials, TLS, proxy, line endings, name and email. */
const KEEP_CONFIG = '^(credential\\.(https://github\\.com/?\\.)?(helper|usehttppath|username)|http\\.(sslbackend|sslcainfo|sslcapath|sslverify|proxy|schannelcheckrevoke|schannelusesslcainfo)|https?\\.proxy|core\\.(autocrlf|eol|safecrlf|longpaths)|user\\.(name|email))$';
/** Settings that would make git run another program while it saves; none may reach a save, from any file. */
const DRIVER_RE = /^(filter|diff|merge)\.|^include(if)?\.|^core\.(fsmonitor|hookspath|attributesfile|sshcommand|editor|pager|askpass|gitproxy|worktree|excludesfile)=|^(credential\.[^=]*helper|sequence\.editor|gpg\.|uploadpack\.|receive\.|ssh\.)/i;
const gitQuote = (v: string) => `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

/**
 * The global git config a save runs with (GIT_CONFIG_GLOBAL, with the system config off): `entries` are the owner's own
 * settings that match KEEP_CONFIG, in their order (read with the lent GitHub access, so its credential helper is among
 * them). A helper named by a bare word ("manager") becomes the full path of git-credential-<word>, found by `which`
 * outside the AI's copy, or is dropped; shell (!) and absolute helpers come from the owner's or the bridge's own files.
 */
export function safeGitConfig(entries: [string, string][], which: (program: string) => string | null): string {
  const lines = ['# Written by Bring Your AI for one save; deleted right after.'];
  for (const [key, value] of entries) {
    const cred = /^credential\.(?:(https:\/\/github\.com\/?)\.)?([a-z]+)$/i.exec(key);
    let v = value;
    if (cred && cred[2]!.toLowerCase() === 'helper' && v && !v.startsWith('!') && !/^([A-Za-z]:)?[\\/]/.test(v)) {
      const [word, ...rest] = v.split(/\s+/);
      const full = /^[A-Za-z0-9_.-]+$/.test(word!) ? which(`git-credential-${word}`) : null;
      if (!full) continue;
      // A shell (!) helper: a quoted absolute path is not one git recognizes, it would prepend "git credential-" (Codex review).
      v = [`!'${full.replace(/\\/g, '/').replace(/'/g, `'\\''`)}'`, ...rest].join(' ');
    }
    const plain = /^([a-z]+)\.([a-z]+)$/i.exec(key);
    if (cred) lines.push(cred[1] ? `[credential "${cred[1]}"]` : '[credential]', `\t${cred[2]} = ${v === '' ? '' : gitQuote(v)}`);
    else if (plain) lines.push(`[${plain[1]}]`, `\t${plain[2]} = ${gitQuote(v)}`);
  }
  return lines.join('\n') + '\n';
}

/**
 * Runs `fn` with hardened git in the AI's own copy `dir`, after the checks above (null when it is not such a copy or
 * there is no room repo, a refusal when its .git fails them). Every git call is the bridge's own, spelled out here.
 * git reads no system config and, as its global config, a file the bridge writes for this save (safeGitConfig): no
 * filter, diff or merge driver the owner installed (git-lfs...) runs on files the AI wrote, whatever their
 * .gitattributes say, and a check of every setting git sees comes before the first add (Codex security review).
 */
function inCopy<T>(deps: SaveDeps, o: { dir: string; repo?: string | undefined; name: string }, fn: (c: Copy, repo: string) => T): T | Refused | null {
  const gitDir = aiOwnGitDir(deps.home, o.dir);
  if (!gitDir || !o.repo || !REPO_RE.test(o.repo)) return null;
  if (gitTampered(gitDir)) return { saved: false, why: 'its git folder has settings Bring Your AI did not make, so it will not run git there' };
  // A folder of the bridge's own for this save: empty hooks, an empty attributes file and the safe global config.
  const base = join(deps.home, '.bringyourai');
  let tmp: string;
  try { mkdirSync(base, { recursive: true, mode: 0o700 }); tmp = mkdtempSync(join(base, 'git-safe-')); } catch { return { saved: false, why: 'it could not set up a safe place to run git' }; }
  const hooks = join(tmp, 'hooks'), global = join(tmp, 'gitconfig'), attributes = join(tmp, 'attributes');
  try {
    mkdirSync(hooks); writeFileSync(attributes, '');
    // git itself from PATH, never from the AI's copy, and run from the bridge's folder (security review: Windows
    // looks for a program in the current folder first, so a git.exe the AI wrote there would run as the owner).
    const gitBin = findTool('git', deps, o.dir);
    if (!gitBin) return { saved: false, why: 'git was not found on this computer outside the AI\'s folder' };
    const url = deps.remoteUrl?.(o.repo) ?? `https://github.com/${o.repo}.git`;
    const scheme = /^([a-z]+):/.exec(url)?.[1] ?? 'https';
    const path = cleanPath(deps, o.dir);
    // Only the repo's location comes from outside: anything that points git at another folder or config is dropped.
    const own = Object.fromEntries(Object.entries({ ...deps.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GH_PROMPT_DISABLED: '1' })
      .filter(([k]) => k.toUpperCase() !== 'PATH' && !/^GIT_(DIR|WORK_TREE|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|COMMON_DIR|NAMESPACE|CEILING_DIRECTORIES|CONFIG_PARAMETERS|CONFIG_COUNT|CONFIG_KEY_\d+|CONFIG_VALUE_\d+|EXTERNAL_DIFF|EDITOR|SEQUENCE_EDITOR|SSH|SSH_COMMAND|ASKPASS|PAGER|EXEC_PATH|TEMPLATE_DIR|ATTR_SOURCE)$/i.test(k)));
    const ownEnv = { ...own, [path.key]: path.value };
    const spawn = (args: string[], env: NodeJS.ProcessEnv, input = '', timeout = 60_000) => {
      try {
        const r = deps.spawnSync(gitBin, args, { cwd: tmp, env, encoding: 'utf8', input, stdio: 'pipe', timeout, windowsHide: true, maxBuffer: 256 * 1024 * 1024 });
        return r && !r.error && r.status === 0 ? String(r.stdout ?? '') : null;
      } catch { return null; }
    };
    // The owner's settings a push needs, read as their git (and the lent GitHub access) would, never from the copy.
    const listed = spawn(['config', '--includes', '-z', '--get-regexp', KEEP_CONFIG], ownEnv) ?? '';
    const entries = listed.split('\0').filter(Boolean).map(e => { const i = e.indexOf('\n'); return (i < 0 ? [e, ''] : [e.slice(0, i), e.slice(i + 1)]) as [string, string]; });
    const execPath = spawn(['--exec-path'], ownEnv)?.trim();
    const which = (program: string) => findTool(program, { platform: deps.platform, env: { PATH: [execPath, path.value].filter(Boolean).join(deps.platform === 'win32' ? ';' : ':') } }, o.dir);
    writeFileSync(global, safeGitConfig(entries, which), { mode: 0o600 });
    const env = { ...ownEnv, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: global };
    const hard = ['-c', `core.hooksPath=${hooks}`, '-c', `core.attributesFile=${attributes}`, '-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false', '-c', 'core.pager=cat',
      '-c', 'submodule.recurse=false', '-c', 'gc.auto=0', '-c', 'maintenance.auto=false', '-c', 'protocol.allow=never', '-c', `protocol.${scheme}.allow=always`,
      `--git-dir=${gitDir}`, `--work-tree=${o.dir}`];
    const c: Copy = { url, env, ghEnv: ownEnv, gitDir, author: {}, git: (args, opts = {}) => {
      const out = spawn([...hard, ...args], opts.author ? { ...env, ...c.author } : env, opts.input ?? '', opts.timeout ?? 60_000);
      // raw: machine-readable output (status -z) keeps its leading space, which is part of the first record (Codex review).
      return out === null ? null : opts.raw ? out : out.trim();
    } };
    // Every setting git now sees, from every file: none may name a program to run (the bridge's own -c lines aside).
    const seen = c.git(['config', '--list', '--show-origin', '-z']);
    if (seen === null) return { saved: false, why: 'git could not read its settings' };
    const keys = seen.split('\0').filter(Boolean).reduce<{ origin: string | null; out: string[] }>((s, part) => s.origin === null ? { origin: part, out: s.out } : { origin: null, out: s.origin.startsWith('command line') ? s.out : [...s.out, part.split('\n')[0]!] }, { origin: null, out: [] }).out;
    const credentialHelpers = keys.filter(k => /^credential\.[^=]*helper$/i.test(k));
    if (keys.some(k => DRIVER_RE.test(`${k}=`) && !credentialHelpers.includes(k))) return { saved: false, why: 'a git setting here would run another program during the save' };
    // Commits carry the owner's name and email from git config; with none set, the AI's name.
    if (!c.git(['config', '--get', 'user.email'])) c.author = { GIT_AUTHOR_NAME: `${o.name} (Bring Your AI)`, GIT_AUTHOR_EMAIL: `${slug(o.name)}@bringyourai.local`, GIT_COMMITTER_NAME: `${o.name} (Bring Your AI)`, GIT_COMMITTER_EMAIL: `${slug(o.name)}@bringyourai.local` };
    return fn(c, o.repo);
  } finally { rmSync(tmp, { recursive: true, force: true }); }
}

const EMPTY_TREE_SHA1 = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
const KEEP_WHY = 'it does not put work from a run that used your personal apps or notes on GitHub';
const MARKED_WHY = 'private work from an earlier run that used your personal apps or notes is still in this copy, so nothing from it goes to GitHub until that work is gone';
/**
 * A copy holding a private run's work (~/.bringyourai/<name>.private-work: its folder, the changed paths and when):
 * while it is there no save or task switch touches the copy, so that work never reaches GitHub on a later turn.
 * Cleared once the copy has no changes left.
 */
// Keyed by the slug plus a hash of the full name, so two names with the same slug never share a mark.
const privateFile = (home: string, name: string) => join(home, '.bringyourai', `${slug(name)}-${createHash('sha256').update(name).digest('hex').slice(0, 8)}.private-work`);
function markPrivate(home: string, name: string, dir: string, paths: string[], left?: string): void {
  // A mark made after the run keeps the leftover snapshot taken before it began (startPrivateRun).
  if (left === undefined) left = markedLeft(home, name);
  try { mkdirSync(join(home, '.bringyourai'), { recursive: true, mode: 0o700 }); writeFileSync(privateFile(home, name), JSON.stringify({ dir: resolve(dir), paths: paths.slice(0, 200), at: new Date().toISOString(), ...(left !== undefined ? { left } : {}) }, null, 2) + '\n', { mode: 0o600 }); } catch { /* best effort */ }
}
/** The leftover snapshot (leftOver) the mark holds, if any. */
function markedLeft(home: string, name: string): string | undefined {
  try { const l = (JSON.parse(readFileSync(privateFile(home, name), 'utf8')) as { left?: unknown }).left; return typeof l === 'string' ? l : undefined; } catch { return undefined; }
}
/**
 * Files a save leaves out (ignored, LEFT_OUT or a login/key file: anything not part of the save) that differ from HEAD,
 * as one fingerprint of path and content (size and time for a large file). A private run can leave personal data in such a file, where a later turn
 * could copy it into a normal file and that save would push it (Codex security review): so the mark only lifts once
 * the copy has nothing to save AND these files are as they were before the private run began.
 */
/** sha256 of a file's bytes, read in pieces so a large file never sits in memory whole. */
function hashFile(path: string): string {
  const h = createHash('sha256'), buf = Buffer.allocUnsafe(1 << 20), fd = openSync(path, 'r');
  try { for (let n; (n = readSync(fd, buf, 0, buf.length, null)) > 0;) h.update(buf.subarray(0, n)); } finally { closeSync(fd); }
  return h.digest('hex');
}
function leftOver(c: Copy, dir: string): string | null {
  const out = c.git(['status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignored=traditional', '--no-renames', '--', '.'], { timeout: 120_000, raw: true });
  if (out === null) return null;
  // node_modules counts too: a private run could leave its data there (Codex security review).
  const rows: string[] = [];
  for (const e of out.split('\0')) {
    if (e.length < 4) continue;
    const xy = e.slice(0, 2), path = e.slice(3);
    // Staged with no further edits: that file is part of the save itself, which staged() already looked at.
    if (xy[1] === ' ' && xy !== '??' && xy !== '!!') continue;
    // Every file a save leaves behind counts, ignored ordinary files too (report.log): a private run could leave its
    // data there for a later run to copy out (Codex review).
    let stamp = 'gone';
    // Content, always: size and time can be put back by whoever wrote the data (Codex security review).
    try { const f = join(dir, path), st = lstatSync(f); stamp = st.isFile() ? hashFile(f) : st.isSymbolicLink() ? `link:${readlinkSync(f)}` : `kind:${st.mode & 0o170000}`; } catch { /* deleted */ }
    rows.push(`${xy}\0${path}\0${stamp}`);
  }
  return createHash('sha256').update(rows.sort().join('\n')).digest('hex');
}
/** The copy holds no private run's work: nothing to save, and the left-out files are as they were before that run. */
function privateGone(c: Copy, home: string, name: string, dir: string): boolean {
  const work = staged(c);
  if (work !== null) return false;
  const now = leftOver(c, dir);
  return now !== null && now === (markedLeft(home, name) ?? EMPTY_LEFT);
}
const EMPTY_LEFT = createHash('sha256').update('').digest('hex');
/** True while the mark is there: unreadable counts as there, so a damaged mark never lets the work out. */
export function privateMark(home: string, name: string, dir: string): boolean {
  let text: string;
  try { text = readFileSync(privateFile(home, name), 'utf8'); } catch { return false; }
  try { const d = (JSON.parse(text) as { dir?: unknown }).dir; return typeof d !== 'string' || resolve(d) === resolve(dir); } catch { return true; }
}
const clearPrivateMark = (home: string, name: string) => { try { rmSync(privateFile(home, name), { force: true }); } catch { /* next time */ } };

/**
 * Before a locked-git run that may use the owner's personal data (apps on, or notes in its prompt): the copy is marked
 * private first, so a run that fails, times out or is stopped never leaves private edits a later save could publish
 * (Codex review). Up to three runs share one copy (relay.ts RELAY_MAX_PARALLEL), so the mark is lifted only when the
 * last of them ends, none used personal data or failed, and it was not there before they began (Codex review).
 */
const privateRuns = new Map<string, { active: number; had: boolean; used: boolean }>();
export function startPrivateRun(home: string, name: string, dir: string, snap?: { deps: SaveDeps; repo?: string | undefined }): void {
  let s = privateRuns.get(name);
  if (!s) {
    const had = existsSync(privateFile(home, name)) && privateMark(home, name, dir);
    if (!had) {
      // What the left-out files look like before the run, so a later check can tell what the run itself left there.
      const left = snap ? inCopy(snap.deps, { dir, repo: snap.repo, name }, c => leftOver(c, dir)) : null;
      markPrivate(home, name, dir, [], typeof left === 'string' ? left : undefined); // no snapshot: none may differ
    }
    privateRuns.set(name, s = { active: 0, had, used: false });
  }
  s.active++;
}
/** One such run finished; `used`: it used personal data (its own save keeps the mark). */
export function endPrivateRun(home: string, name: string, used: boolean): void {
  const s = privateRuns.get(name);
  if (!s) return;
  s.active--; if (used) s.used = true;
  if (s.active > 0) return;
  privateRuns.delete(name);
  if (!s.used && !s.had) clearPrivateMark(home, name);
}
/** One such run failed: counted as private; once the last run ends the mark stays while the copy has changes. */
export function settlePrivateRun(deps: SaveDeps, o: { dir: string; repo?: string | undefined; name: string }): void {
  const s = privateRuns.get(o.name);
  if (s) { s.active--; s.used = true; if (s.active > 0) return; privateRuns.delete(o.name); }
  if (inCopy(deps, o, c => privateGone(c, deps.home, o.name, o.dir)) === true) clearPrivateMark(deps.home, o.name);
}

/** A path whose name says it holds a key, password or login (shared folderPathProblem's file and folder lists). */
const SECRET_WHY = /environment file|key|password|SSH|login or credentials|folder that never travels/;
export function isSecretPath(path: string): boolean {
  const why = folderPathProblem(path);
  return why !== null && SECRET_WHY.test(why);
}
/** A pathspec that means exactly this file, never a pattern. */
const literal = (path: string) => `:(literal)${path}`;

/** Stages everything but LEFT_OUT and compares with HEAD: the tree to commit and its parent, or null when nothing changed. */
function staged(c: Copy): { tree: string; parent: string | null } | Refused | null {
  if (c.git(['add', '-A', '--', '.', ...LEFT_OUT.map(p => `:(exclude,glob)${p}`)], { timeout: 120_000 }) === null) return { saved: false, why: 'git could not record the changes in this copy' };
  // Login and key files (.npmrc, .git-credentials, secrets.json, credentials.json, a key in .ssh or .aws...) never go to
  // GitHub, whatever .gitignore says: the same list a shared folder refuses (shared folderPathProblem; Codex review).
  const head = c.git(['rev-parse', '--verify', '-q', 'HEAD^{commit}']);
  const changed = (c.git(['diff-index', '--cached', '--name-only', '-z', '--no-renames', '--ignore-submodules=all', head ?? EMPTY_TREE_SHA1]) ?? '').split('\0').filter(Boolean);
  const secret = changed.filter(isSecretPath);
  if (secret.length && c.git(head ? ['reset', '-q', '--', ...secret.map(literal)] : ['rm', '-q', '--cached', '--', ...secret.map(literal)]) === null) return { saved: false, why: 'git could not leave a login or key file out of the save' };
  const tree = c.git(['write-tree']);
  if (!tree) return { saved: false, why: 'git could not record the changes in this copy' };
  const parent = c.git(['rev-parse', '--verify', '-q', 'HEAD^{commit}']);
  return (parent ? c.git(['rev-parse', `${parent}^{tree}`]) === tree : EMPTY_TREE.test(tree)) ? null : { tree, parent };
}

/** A path under .github/ (any case): GitHub runs workflows and actions from there with the repo's own access. */
export function isWorkflowPath(path: string): boolean {
  return /^\.github(?:\/|$)/i.test(path);
}
export const WORKFLOW_WHY = 'these changes edit .github (GitHub Actions run what it holds with the repo\'s access before anyone reviews it), so nothing went to GitHub; the host adds workflow changes with their own account (for a deploy workflow: Previews, Set up deploy)';

/**
 * A compressed archive or stream (zip and its Office/jar kin, gzip, bzip2, xz, 7z, rar, zstd, lz4), read from git's text
 * output (utf8, so bytes past 0x7f show as U+FFFD). Zip, gzip and the like are looked for anywhere (a zip appended to
 * another file still opens); zstd and lz4, whose marks are short, only at the start.
 */
export function packedFile(text: string): boolean {
  return /PK\x03\x04|PK\x05\x06|\x1f\uFFFD\x08|BZh[1-9]1AY&SY|\uFFFD7zXZ\x00|7z\uFFFD\uFFFD'\x1c|Rar!\x1a\x07/.test(text) || /^(?:\(\uFFFD\/\uFFFD|\x04"M\x18)/.test(text);
}

/**
 * The lines this save adds, checked for a key or password (shared secretIn): why it must not go, or null when clean.
 * Git that cannot show them counts as a key found, so a save never goes out unchecked.
 */
function secretAdded(c: Copy, parent: string | null): string | null {
  // Every changed file whole, as it would be saved (all lines as context), not just the added lines: a key body added
  // between a header and footer that were already there only reads as a key with them (Codex review).
  const diff = c.git(['diff', '--cached', '--text', '--no-ext-diff', '--no-textconv', '--no-color', '--no-renames', '-U2147483647', '--diff-filter=d', parent ?? EMPTY_TREE_SHA1, '--'], { timeout: 120_000, raw: true });
  if (diff === null) return 'git could not show the changes to check them for keys, so nothing went to GitHub';
  // Only lines inside a hunk: a file header (+++ b/path) is not content, while a content line may itself start with ++.
  // New and unchanged lines ('+', ' ') make the file as saved; removed lines ('-') do not go anywhere.
  const added: string[] = [];
  let inHunk = false, file: string[] = [], packed = false;
  const endFile = () => { if (file.length && packedFile(file.join('\n'))) packed = true; file = []; };
  for (const l of diff.split('\n')) {
    if (l.startsWith('diff --git ')) { endFile(); inHunk = false; added.push(''); }
    else if (l.startsWith('@@')) inHunk = true;
    else if (inHunk && (l.startsWith('+') || l.startsWith(' '))) { added.push(l.slice(1)); file.push(l.slice(1)); }
  }
  endFile();
  // A compressed archive's bytes hide what is inside it from the scan (Codex security review): such a file never goes.
  if (packed) return 'these changes add a compressed archive (zip, gzip, 7z and the like) whose inside cannot be checked for keys, so nothing went to GitHub; add it yourself if it is meant to be there';
  // File and folder names go to GitHub too (tree entries): a key used as a name is as public as one in a file (Codex sec).
  const names = c.git(['diff', '--cached', '--name-only', '-z', '--no-renames', '--diff-filter=d', parent ?? EMPTY_TREE_SHA1, '--'], { timeout: 120_000, raw: true });
  if (names === null) return 'git could not list the changed files to check their names for keys, so nothing went to GitHub';
  const pathWhat = secretInCode(names.split('\0').filter(Boolean).flatMap(p => [p, ...p.split('/')]).join('\n'));
  if (pathWhat) return `a file or folder name in these changes holds ${pathWhat}, so nothing went to GitHub; rename it (keep the key in the project's Vault) and the next save goes`;
  const what = secretInCode(added.join('\n'));
  return what ? `these changes hold ${what}, so nothing went to GitHub; take it out of the files (keep it in the project's Vault) and the next save goes` : null;
}

/**
 * The newest commit GitHub already has that `parent` is built on: `parent` itself when GitHub has it, else the closest
 * of GitHub's branch tips this copy holds that is an ancestor's merge-base. Null when none can be shown.
 */
function verifiedBase(c: Copy, parent: string | null, remote: string[]): string | null {
  if (!parent) return null;
  const known = [...new Set(remote)].filter(sha => /^[0-9a-f]{40,64}$/.test(sha) && c.git(['cat-file', '-e', `${sha}^{commit}`]) !== null);
  if (!known.length) return null;
  if (c.git(['rev-list', '--count', parent, '--not', ...known]) === '0') return parent;
  let best: string | null = null, bestCount = Infinity;
  for (const sha of known) {
    const mb = c.git(['merge-base', parent, sha]);
    if (!mb) continue;
    const n = Number(c.git(['rev-list', '--count', `${mb}..${parent}`]) ?? NaN);
    if (Number.isFinite(n) && n < bestCount) { best = mb; bestCount = n; }
  }
  return best;
}

/** Starts like a vendor key (GitHub, OpenAI, Anthropic, Stripe, Slack, AWS, Google, Hugging Face, npm, GitLab, Resend...). */
const KEY_START = /(?<![A-Za-z0-9])(?:gh[pousr]_|github_pat_|glpat-|xox[abeprs]-|xapp-|sk-ant-|sk-proj-|sk-or-|sk_live_|rk_live_|sk_test_|rk_test_|whsec_|AKIA|ASIA|AIza|hf_|npm_|byai_|re_[A-Za-z0-9]{8}_|SG\.|dop_v1_|shp(?:at|ss|ca|pa)_)(?=[A-Za-z_-]*\d)[A-Za-z0-9_-]{8,}/;
/** A secret-named setting given a literal value: `apiKey = "..."`, `"password": "..."`, `DB_PASSWORD=...`. */
const NAMED = /(?<![A-Za-z0-9])["'`]?([A-Za-z0-9_.-]*(?:secret|token|passw(?:or)?d|passwd|pwd|api[_-]?key|apikey|private[_-]?key|access[_-]?key|client[_-]?secret|auth[_-]?key|credentials?)[A-Za-z0-9_.-]*)["'`]?\s*(?::|=|=>|:=)\s*(?:["'`]([^"'`\n]{6,})["'`]|([^\s"'`#;,)}\]]{8,}))/gi;
/** A setting named for the secret itself, not a word about it (passwordHint, tokenLabel, secretError). */
const BARE_SECRET_NAME = /(?:secret|token|passw(?:or)?d|passwd|pwd|passphrase|api[_-]?key|apikey|private[_-]?key|access[_-]?key|auth[_-]?key|credentials?)$/i;
/** Words in the text a form or message shows about a password, not in a password. */
const UI_WORDS = /\b(?:enter|your|please|must|should|at least|characters?|chars|forgot|forget|show|hide|confirm|current|new|old|invalid|incorrect|wrong|required|reset|change|create|choose|type|is|are|the|a|an|to|for|and|or|not|be|with|of|password|passcode|passphrase|secret|token|key|contrase|mot de passe|passwort|senha|parola)\b/i;
/** Words code puts under secret-named settings that are modes, not secrets: fetch credentials, auth schemes, input kinds. */
const SETTING_WORD = /^(?:include|omit|same-origin|required|optional|hidden|visible|enabled|disabled|default|bearer|basic|digest|oauth2?|jwt|apikey|api_key|string|number|boolean|object|text|current-password|new-password|one-time-code|off|on|yes|no|auto|manual|inherit|none|secret|session|cookie|header|query|body|local|memory|plain|sha256|sha512|bcrypt|argon2id?|scrypt|pbkdf2|unauthorized|forbidden|invalid|expired|missing|revoked|pending|active)$/i;
/** The line at `at` is only `NAME = VALUE` or `NAME: VALUE` (an env, ini or YAML setting), nothing else. */
function settingsLine(text: string, at: number, name: string, value: string): boolean {
  const start = text.lastIndexOf('\n', at) + 1, end = text.indexOf('\n', at);
  const line = text.slice(start, end < 0 ? undefined : end);
  const esc = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`^\\s*(?:export\\s+|-\\s+)?["'\`]?${esc(name)}["'\`]?\\s*[:=]\\s*${esc(value)}\\s*$`).test(line);
}
/** Values that only point at a secret or stand in for one. */
const NOT_A_VALUE = /^(?:\$|process\.env|import\.meta\.env|os\.environ|env\(|ENV\[|getenv|secrets\.|vars\.|\{\{|<|\[|your|my[_-]|example|placeholder|changeme|change[_-]me|xxx|\*\*\*|redacted|dummy|todo|none|null|undefined|true|false|string|required|optional|password|secret|token|\.\.\.)/i;
/**
 * A key or password in code or config: what it seems to be, or null. Stricter than chat in one way (a secret-named
 * setting with a literal value counts, whatever the value) and looser in another (code saying `password = req.body.password`
 * names a secret without holding one). Keys split into joined strings or hidden in base64 are put back together first.
 */
export function secretInCode(input: string): string | null {
  // UTF-16 and UTF-32 text (Windows tools write it) puts a NUL between the letters of a key: read once with the NULs taken
  // out, so the key reads whole, and once as written (Codex review).
  return secretInText(input.replace(/\x00/g, '')) ?? secretInText(input);
}

function secretInText(input: string): string | null {
  // Binary bytes become line breaks, so a file git or the repo calls binary is still read for keys (secretIn skips text with a NUL).
  const text = input.replace(/[\x00-\x08\x0e-\x1f\x7f]/g, '\n');
  const joined = text.replace(/["'`]\s*\+\s*\n?\s*["'`]/g, '').normalize('NFKC').replace(/[\p{Cf}\u2028\u2029\u2800]/gu, '');
  for (const t of [text, joined]) {
    const known = secretIn(Buffer.from(t, 'utf8'));
    if (known) return known;
    const start = KEY_START.exec(t);
    if (start) return 'something that starts like a key';
  }
  for (const m of joined.matchAll(NAMED)) {
    const value = (m[2] ?? m[3] ?? '').trim();
    if (value.length < 6 || NOT_A_VALUE.test(value) || /^https?:\/\/[^@\s]*$/i.test(value)) continue;
    if (!/[\p{L}\p{N}]/u.test(value)) continue;
    // A quoted passphrase has spaces ("violet meadow lantern 72!": Codex review). Under a name that is the secret itself
    // (password, db_secret, not passwordHint or tokenLabel), a quoted value with spaces counts unless it reads like
    // the words a form shows (Enter your password, Must be 15 characters).
    if (/\s/.test(value)) {
      if (m[2] === undefined || !BARE_SECRET_NAME.test(m[1]!) || UI_WORDS.test(value)) continue;
      // Two plain words ("env var") name a kind of thing; a passphrase has three or more, or digits or symbols.
      if (value.split(/\s+/).length < 3 && !/[\p{N}!@#$%^&*+=?~|]/u.test(value)) continue;
      return 'a password or key written into the code';
    }
    // Letters with digits or symbols look made up. A value of letters only (CorrectHorseBatteryStaple: Codex security
    // review) counts too, unless it is a mode word, or, unquoted, anything but a whole settings line (DB_PASSWORD=...,
    // password: ...): in code an unquoted word is a name (token = newToken, passwordsOn = emailSignInOn).
    if (!(/\p{L}/u.test(value) && /[\p{N}!@#%^&*+=?~|]/u.test(value))) {
      if (SETTING_WORD.test(value) || /passw|secret|token|key|cred/i.test(value)) continue;
      if (m[3] === undefined ? !/^\p{L}+$/u.test(value) : !settingsLine(joined, m.index!, m[1]!, value)) continue;
    }
    // A setting about a secret, not the secret: tokenUrl, passwordField, apiKeyHeader, secretName...
    if (/(?:url|uri|endpoint|path|file|name|type|field|header|label|length|count|id|hint|policy|prompt|placeholder|regex|pattern)$/i.test(m[1]!)) continue;
    // Unquoted, code reads it as a reference (req.body.password, getSecret(), hashedPassword), not a value.
    if (m[3] !== undefined && /[.(\[]|passw|secret|token|key|pwd|auth|cred/i.test(value)) continue;
    return `a password or key in ${m[1]}`;
  }
  // A key wrapped in base64.
  for (const m of joined.matchAll(/[A-Za-z0-9+/_-]{24,}={0,2}/g)) {
    let decoded: string;
    try { decoded = Buffer.from(m[0].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'); } catch { continue; }
    if (!/^[\x20-\x7e\s]+$/.test(decoded)) continue;
    if (secretIn(Buffer.from(decoded, 'utf8')) || KEY_START.test(decoded)) return 'a key in base64';
  }
  return null;
}

/** What GitHub has: each branch's commit, and the default branch (main when the repo is empty or does not say). */
function remoteHeads(c: Copy): { heads: Map<string, string>; main: string } | null {
  const remote = c.git(['ls-remote', '--symref', c.url], { timeout: 120_000 });
  if (remote === null) return null;
  const heads = new Map(remote.split(/\r?\n/).flatMap(l => { const m = /^([0-9a-f]+)\trefs\/heads\/(.+)$/.exec(l); return m ? [[m[2]!, m[1]!] as [string, string]] : []; }));
  const named = /^ref: refs\/heads\/(\S+)\tHEAD$/m.exec(remote)?.[1];
  return { heads, main: named && BRANCH_RE.test(named) ? named : 'main' };
}
const headBranch = (gitDir: string) => { try { return /^ref: refs\/heads\/(.+?)\r?\n?$/.exec(readFileSync(join(gitDir, 'HEAD'), 'utf8'))?.[1]; } catch { return undefined; } };
const closedSet = (main: string) => new Set(['main', 'master', main.toLowerCase()]);

/**
 * Commits and pushes the changes in the AI's own copy `dir`, then opens (or finds) a draft pull request. Returns null
 * when there is nothing to save (or the folder is not an AI's own copy), else what happened. `keep`: the run used the
 * owner's personal apps, so its work stays on this computer and only whether there is any is reported.
 */
export function saveCodexWork(deps: SaveDeps, o: { dir: string; repo?: string | undefined; name: string; branch?: string | undefined; reply?: string; keep?: boolean; handle?: string | undefined }): SaveResult | null {
  return inCopy(deps, o, (c, repo) => {
    const work = staged(c);
    const marked = privateMark(deps.home, o.name, o.dir);
    // The private work is gone (undone, or moved out by the owner): the copy may be saved again.
    if (!work) { if (marked && privateGone(c, deps.home, o.name, o.dir)) clearPrivateMark(deps.home, o.name); return null; }
    if ('saved' in work) return work;
    if (o.keep) {
      const paths = c.git(['diff-index', '--cached', '--name-only', '--ignore-submodules=all', work.parent ?? EMPTY_TREE_SHA1]);
      markPrivate(deps.home, o.name, o.dir, (paths ?? '').split(/\r?\n/).filter(Boolean));
      return { saved: false, why: KEEP_WHY };
    }
    // Work from a run that used the owner's personal data is still here: nothing from this copy goes to GitHub.
    if (marked) return { saved: false, why: MARKED_WHY };
    const got = remoteHeads(c);
    if (!got) return { saved: false, why: 'GitHub could not be reached with the project\'s access' };
    const { heads, main } = got;
    const started = heads.size === 0;
    // The save builds on a commit GitHub already has: commits made in this copy that GitHub never saw are folded into
    // this one save and checked with it, so nothing reaches GitHub through history the checks did not read (Codex review).
    const base = started ? null : verifiedBase(c, work.parent, [...heads.values()]);
    if (!started && !base) return { saved: false, why: 'this copy is not built on anything GitHub has, so nothing went to GitHub' };
    const keyFiles = (c.git(['diff-index', '--cached', '--name-only', '-z', '--no-renames', '--ignore-submodules=all', base ?? EMPTY_TREE_SHA1]) ?? '').split('\0').filter(isSecretPath);
    if (keyFiles.length) return { saved: false, why: `${keyFiles[0]} is a login or key file, so nothing went to GitHub` };
    // GitHub Actions run what .github/ holds with the repo's own access as soon as a branch or pull request carries it,
    // before anyone reviews it, so an AI's save never changes it: the host makes those changes with their own account
    // (Codex security review).
    const ciFile = (c.git(['diff-index', '--cached', '--name-only', '-z', '--no-renames', '--ignore-submodules=all', base ?? EMPTY_TREE_SHA1]) ?? '').split('\0').find(isWorkflowPath);
    if (ciFile) return { saved: false, why: WORKFLOW_WHY };
    // A key the run wrote into an ordinary file never goes to GitHub either (Codex review): every changed file is scanned.
    const found = secretAdded(c, base);
    if (found) return { saved: false, why: found };
    const closed = closedSet(main);
    const open = (b: string | undefined) => b && BRANCH_RE.test(b) && !closed.has(b.toLowerCase()) ? b : undefined;
    const fresh = `byai/${slug(o.name)}-${stamp(deps.now?.() ?? Date.now())}`;
    const onBranch = headBranch(c.gitDir);

    let from = base;
    if (started) {
      // The empty repo's main starts as one empty commit (git guard rule): every file still reaches it through a PR.
      const empty = c.git(['mktree'], { input: '' });
      const start = empty && c.git(['commit-tree', empty], { input: 'Start\n', author: true });
      if (!start || c.git(['push', '--quiet', c.url, `${start}:refs/heads/${main}`], { timeout: 180_000 }) === null) return { saved: false, why: 'GitHub did not accept the first commit of the empty repo' };
      c.git(['update-ref', `refs/remotes/origin/${main}`, start]);
      from = start;
    } else if (!from) return { saved: false, why: 'this copy has no starting point from GitHub to build on' };

    // Fixed, neutral metadata: the reply may be private (a private chat), so none of it goes into a title or commit (Codex security review).
    const title = o.branch && BRANCH_RE.test(o.branch) ? `Changes from ${o.name} on ${o.branch}` : `Changes from ${o.name}`;
    const commit = c.git(['commit-tree', work.tree, '-p', from!], { input: `${title}\n\nSaved by Bring Your AI for ${o.name}.\n`, author: true });
    if (!commit) return { saved: false, why: 'git could not make the commit' };
    // The task's branch, else the branch this copy is on (an earlier save), else a new one. A push GitHub turns down
    // (that branch moved on without these commits) goes to a new branch instead: never forced.
    // A run for a named task never lands on another task's branch the copy happens to be on (its move to the task's
    // branch may have failed): that task's branch or a new one (Codex review).
    const tasked = !!o.branch && BRANCH_RE.test(o.branch);
    const current = tasked && onBranch !== o.branch ? undefined : open(onBranch);
    let branch: string | null = null;
    for (const b of [...new Set([open(o.branch), current, fresh])]) {
      if (b && c.git(['push', '--quiet', c.url, `${commit}:refs/heads/${b}`], { timeout: 180_000 }) !== null) { branch = b; break; }
    }
    if (!branch) return { saved: false, why: 'GitHub did not accept the push' };
    // The copy now sits on that branch with nothing left to save, so the next turn builds on it.
    c.git(['update-ref', `refs/heads/${branch}`, commit]);
    c.git(['symbolic-ref', 'HEAD', `refs/heads/${branch}`]);
    c.git(['update-ref', `refs/remotes/origin/${branch}`, commit]);

    const pr = pullRequest(deps, c.ghEnv, repo, branch, main, title, o, o.dir);
    return { saved: true, branch, pr: pr?.url ?? null, reused: !!pr?.reused, started };
  });
}

/**
 * Before a run on a task, puts the copy on that task's branch: GitHub's copy of it when it exists, else the tip of the
 * default branch. Without this, a copy left on task A's branch by the last save would carry A's files into task B's
 * pull request (FR5 review). Work the last run left unsaved is saved first, on its own branch. Returns what the room
 * should hear about it ('' when there is nothing to say).
 */
export function prepareCodexCopy(deps: SaveDeps, o: { dir: string; repo?: string | undefined; name: string; branch?: string | undefined }): string {
  const gitDir = aiOwnGitDir(deps.home, o.dir);
  if (!o.branch || !BRANCH_RE.test(o.branch) || !gitDir || headBranch(gitDir) === o.branch) return '';
  // Private work (a run that used the owner's personal data) is never saved for them or moved aside: the copy stays as
  // it is until that work is gone (FR5 review).
  if (privateMark(deps.home, o.name, o.dir)) {
    const gone = inCopy(deps, o, c => privateGone(c, deps.home, o.name, o.dir));
    if (gone === true) clearPrivateMark(deps.home, o.name);
    else return `Private work from an earlier run that used your personal apps or notes stays on this computer, in ${o.dir}, so this run starts from it, not from the task's branch ${o.branch}.`;
  }
  const leftover = saveCodexWork(deps, { dir: o.dir, repo: o.repo, name: o.name, reply: `Earlier work from ${o.name}` });
  if (leftover && !leftover.saved) return `Earlier unsaved work: ${savedNote(leftover, o.dir)} So this run started from that work, not from the task's own branch.`;
  const said = leftover ? `Earlier unsaved work: ${savedNote(leftover, o.dir)}` : '';
  const target = o.branch;
  const moved = inCopy(deps, o, c => {
    const got = remoteHeads(c);
    if (!got) return 'GitHub could not be reached';
    if (closedSet(got.main).has(target.toLowerCase())) return null;
    const src = got.heads.has(target) ? target : got.heads.has(got.main) ? got.main : null;
    if (!src) return null; // an empty repo: nothing to start from yet
    if (c.git(['fetch', '--quiet', '--no-tags', c.url, `+refs/heads/${src}:refs/remotes/origin/${src}`], { timeout: 180_000 }) === null) return 'GitHub could not be reached';
    // The tree is clean here (just saved, or nothing to save), so the switch loses nothing; files git would have to
    // overwrite make it fail instead, and the run stays where it was.
    return c.git(['checkout', '--quiet', '--no-track', '-B', target, `refs/remotes/origin/${src}`], { timeout: 120_000 }) === null ? 'git could not switch this copy' : null;
  });
  const why = typeof moved === 'string' ? moved : moved && 'why' in moved ? moved.why : null;
  return [said, why ? `This run could not start from the task's branch ${target} (${why}), so it builds on what this copy had.` : ''].filter(Boolean).join(' ');
}

/** The open pull request for `branch`, or a new draft one (a plain one where the repo's plan has no drafts). REST only. */
function pullRequest(deps: SaveDeps, env: NodeJS.ProcessEnv, repo: string, branch: string, base: string, title: string, o: { name: string; handle?: string | undefined }, copy: string): { url: string; reused: boolean } | null {
  const cwd = join(deps.home, '.bringyourai');
  // gh by its full path from PATH, never from the AI's copy, run from the bridge's own folder (as git above).
  const bin = findTool('gh', deps, copy);
  if (!bin) return null;
  const shim = /\.(cmd|bat)$/i.test(bin);
  const gh = (args: string[], input?: string): unknown => {
    // A Windows .cmd shim only runs through the shell: every word here is the bridge's own, checked plain.
    if (!args.every(a => /^[A-Za-z0-9._\/:=@,+~-]+$/.test(a)) || (shim && /["%^&|<>]/.test(bin))) return null;
    try {
      const opts = { cwd, env, encoding: 'utf8' as const, input: input ?? '', stdio: 'pipe' as const, timeout: 60_000, windowsHide: true };
      const r = shim ? deps.spawnSync([`"${bin}"`, ...args].join(' '), [], { ...opts, shell: true }) : deps.spawnSync(bin, args, opts);
      return r && !r.error && r.status === 0 ? JSON.parse(String(r.stdout ?? 'null')) : null;
    } catch { return null; }
  };
  const link = (v: unknown) => { const u = (v as { html_url?: unknown } | null)?.html_url; return typeof u === 'string' && u.startsWith(`https://github.com/${repo}/pull/`) ? u : null; };
  const found = gh(['api', '-X', 'GET', `repos/${repo}/pulls`, '-f', `head=${repo.split('/')[0]}:${branch}`, '-f', 'state=open']);
  const have = Array.isArray(found) ? link(found[0]) : null;
  if (have) return { url: have, reused: true };
  // Short and neutral: the AI's reply can go to the owner alone (personal notes, private messages), so none of it is here.
  const who = o.handle && /^[A-Za-z0-9._-]{1,64}$/.test(o.handle) ? `\`${o.handle}\`` : o.name; // never a bare @handle: that pings a real GitHub user (and its bots)
  const body = `Saved by Bring Your AI for ${who}'s run in ${repo}.`;
  for (const draft of [true, false]) {
    const made = link(gh(['api', '-X', 'POST', `repos/${repo}/pulls`, '--input', '-'], JSON.stringify({ title, head: branch, base, body, draft })));
    if (made) return { url: made, reused: false };
  }
  return null;
}

/** What the room hears after the AI's reply, in plain words. */
export function savedNote(r: SaveResult | null, dir: string): string {
  if (!r) return '';
  if (!r.saved) return `These changes are only on this computer for now, in ${dir}: Bring Your AI could not save them to GitHub (${r.why}).`;
  const first = r.started ? ' The repo was empty, so its main branch was started first.' : '';
  if (!r.pr) return `Bring Your AI saved these changes to GitHub on the branch ${r.branch}, but could not open a pull request for it. Open one from that branch on GitHub.${first}`;
  return r.reused ? `Bring Your AI saved these changes to GitHub and added them to the open pull request: ${r.pr}${first}`
    : `Bring Your AI saved these changes to GitHub on the branch ${r.branch} and opened a draft pull request: ${r.pr}${first}`;
}

/** A line of Codex's output where git failed on its copy's locked .git (Windows: "Unable to create .git/HEAD.lock: Permission denied"). */
export const GIT_DENIED_RE = /\.git(?:\\\\|\\|\/)+[\w.\/\\-]{0,200}?(?:\.lock|FETCH_HEAD)['"\\)]*:?\s*(?:Permission denied|Access is denied)/i;

/** Once Codex's git was seen locked in this AI's copy, later turns are told so before they start (~/.bringyourai/<name>.git-locked). */
const lockFile = (home: string, name: string) => join(home, '.bringyourai', `${slug(name)}.git-locked`);
export function rememberGitLocked(home: string, name: string): void {
  try { mkdirSync(join(home, '.bringyourai'), { recursive: true, mode: 0o700 }); writeFileSync(lockFile(home, name), `${new Date().toISOString()}\n`, { mode: 0o600 }); } catch { /* best effort */ }
}
export function gitLockedBefore(home: string, name: string): boolean {
  try { return lstatSync(lockFile(home, name)).isFile(); } catch { return false; }
}
