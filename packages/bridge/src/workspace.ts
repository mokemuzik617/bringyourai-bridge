import type { spawnSync as nodeSpawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, resolve, sep, win32 } from 'node:path';

/**
 * Where an AI works on this computer, decided once at connect and remembered per AI name, so a Desktop double-click,
 * a fresh terminal or a Reconnect line all land in the same folder. Nobody has to `cd` anywhere first.
 *
 * When the room is linked to a GitHub repo, the AI works in a local copy of it: one already on this computer if we can
 * find it (the folder the line was pasted in, or a usual spot like ~/coding/<repo>), else a fresh copy downloaded to
 * ~/BringYourAI/<repo>. Without a repo it works in the project folder the line was pasted in, or else in its own
 * ~/BringYourAI/<name> folder: never loose in the home folder, where a Build AI could edit anything.
 */
export interface WorkspaceDeps {
  platform: NodeJS.Platform;
  home: string;
  spawnSync: typeof nodeSpawnSync;
  out(text: string): void;
  err(text: string): void;
  cwd?(): string;
  /** Environment for git and gh (the room's lent GitHub access, see github-access.ts); the process's own when absent. */
  env?: NodeJS.ProcessEnv;
}
export interface Place { folder: string; repo?: string; label?: string }

/** `owner/name` per GitHub's rules (same as the room server's). */
export const REPO_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/;
/** A friendly launcher name: it lands in a file name, a window title and a pasted line, so only plain characters. */
export const LABEL_RE = /^[A-Za-z0-9][A-Za-z0-9 ._()-]{0,79}$/;
/** The folder every Bring Your AI project copy and launcher lives in (~/BringYourAI and Desktop\Bring Your AI). */
export const HOME_FOLDER = 'BringYourAI';
export const DESKTOP_FOLDER = 'Bring Your AI';

const placeFile = (home: string, name: string) => join(home, '.bringyourai', `${name}.place.json`);

/** Maps retired GitHub names to their current names on this computer. */
function canonicalRepo(home: string, repo: string): string {
  try {
    const aliases = JSON.parse(readFileSync(join(home, '.bringyourai', 'repository-aliases.json'), 'utf8')) as Record<string, unknown> | null;
    const target: unknown = aliases?.[repo.toLowerCase()];
    if (typeof target === 'string' && REPO_RE.test(target)) return target;
  } catch { /* This computer may not have any aliases. */ }
  return repo;
}

export function readPlace(home: string, name: string): Place | null {
  try {
    const p = JSON.parse(readFileSync(placeFile(home, name), 'utf8')) as Partial<Place>;
    if (typeof p.folder !== 'string' || !p.folder) return null;
    return { folder: p.folder, ...(typeof p.repo === 'string' && REPO_RE.test(p.repo) ? { repo: p.repo } : {}), ...(typeof p.label === 'string' && LABEL_RE.test(p.label) ? { label: p.label } : {}) };
  } catch { return null; }
}
export function savePlace(home: string, name: string, place: Place): void {
  try {
    mkdirSync(join(home, '.bringyourai'), { recursive: true, mode: 0o700 });
    writeFileSync(placeFile(home, name), JSON.stringify(place, null, 2) + '\n', { mode: 0o600 });
  } catch { /* best effort: the AI still runs, it just will not remember */ }
}

/** Runs git (or gh) and returns its trimmed output, or null when it fails or is not installed. */
function run(deps: WorkspaceDeps, cmd: 'git' | 'gh', argv: string[], opts: { cwd?: string; inherit?: boolean; timeout?: number } = {}): string | null {
  try {
    const win = deps.platform === 'win32';
    const quoted = argv.map(a => /[\s"&|<>^]/.test(a) ? `"${a.replace(/"/g, '')}"` : a);
    const r = win
      ? deps.spawnSync([cmd, ...quoted].join(' '), [], { shell: true, cwd: opts.cwd, encoding: 'utf8', stdio: opts.inherit ? 'inherit' : 'pipe', timeout: opts.timeout ?? 30_000, windowsHide: true, ...(deps.env ? { env: deps.env } : {}) })
      : deps.spawnSync(cmd, argv, { cwd: opts.cwd, encoding: 'utf8', stdio: opts.inherit ? 'inherit' : 'pipe', timeout: opts.timeout ?? 30_000, ...(deps.env ? { env: deps.env } : {}) });
    if (!r || r.error || r.status !== 0) return null;
    return typeof r.stdout === 'string' ? r.stdout.trim() : '';
  } catch { return null; }
}
export function hasGit(deps: WorkspaceDeps): boolean { return run(deps, 'git', ['--version']) !== null; }

/** True when `dir` is a git checkout whose origin is github.com/<repo> (https or ssh, with or without .git). */
export function isCheckoutOf(deps: WorkspaceDeps, dir: string, repo: string): boolean {
  if (!existsSync(join(dir, '.git'))) return false;
  const url = run(deps, 'git', ['-C', dir, 'remote', 'get-url', 'origin']);
  if (!url) return false;
  const m = /github\.com[:/]+([^/\s]+\/[^/\s]+?)(?:\.git)?\/?$/i.exec(url);
  return !!m && canonicalRepo(deps.home, m[1]!).toLowerCase() === canonicalRepo(deps.home, repo).toLowerCase();
}

/** The usual places people keep code, checked (in order) for a copy of the room's repo before downloading another. */
export function candidateFolders(home: string, cwd: string, repo: string): string[] {
  const n = repo.split('/')[1]!;
  const spots = [cwd, join(cwd, n), join(home, HOME_FOLDER, n), join(home, 'coding', n), join(home, 'code', n), join(home, 'Code', n),
    join(home, 'projects', n), join(home, 'Projects', n), join(home, 'src', n), join(home, 'dev', n), join(home, 'repos', n),
    join(home, 'Documents', 'GitHub', n), join(home, 'source', 'repos', n), join(home, 'Desktop', n), join(home, n),
    join(home, HOME_FOLDER, repo.replace('/', '-'))];
  return [...new Set(spots.map(s => resolve(s)))];
}

/** A folder with nothing a person would miss in it: it does not exist yet, or is empty. */
const isFresh = (dir: string) => { try { return readdirSync(dir).length === 0; } catch { return !existsSync(dir); } };

/**
 * Downloads the repo into `dest`: with the GitHub CLI when it is signed in, else plain git. Their own output stays out
 * of the person's window: a failure there is a wall of raw "GraphQL: Could not resolve" and "fatal:" lines, and
 * prepareWorkspace says what went wrong in one plain line instead.
 */
function cloneInto(deps: WorkspaceDeps, repo: string, dest: string): boolean {
  mkdirSync(join(dest, '..'), { recursive: true });
  deps.out(`Bring Your AI: downloading ${repo} to ${dest} (first time only)...\n`);
  if (run(deps, 'gh', ['auth', 'status']) !== null && run(deps, 'gh', ['repo', 'clone', repo, dest], { timeout: 600_000 }) !== null) return true;
  // A half-made folder from the gh attempt would make git refuse to clone into it.
  if (!isFresh(dest)) return false;
  return run(deps, 'git', ['clone', `https://github.com/${repo}.git`, dest], { timeout: 600_000 }) !== null;
}

/** Why a download failed, in one plain line: the repo may not exist yet, or this computer is signed in as someone else. */
function downloadFailed(deps: WorkspaceDeps, repo: string): string {
  const who = run(deps, 'gh', ['api', 'user', '--jq', '.login']);
  return `Bring Your AI: could not download ${repo}. Either it is not on GitHub yet (create it there first), or ` +
    `${who ? `this computer's GitHub sign-in (${who})` : 'this computer\'s GitHub sign-in'} cannot see it. ` +
    'Your AI joins the project now and can chat, but it will not change any files until it has the code. ' +
    'Once that is sorted, double-click your launcher again and it will try again.\n';
}

/** Catches a clean copy up with GitHub (fast-forward only). Anything in progress is left exactly as it is. */
function catchUp(deps: WorkspaceDeps, dir: string): void {
  const dirty = run(deps, 'git', ['-C', dir, 'status', '--porcelain']);
  if (dirty === null || dirty !== '') return;
  if (run(deps, 'git', ['-C', dir, 'pull', '--ff-only', '--quiet'], { timeout: 120_000 }) !== null) deps.out('Bring Your AI: your copy of the code is up to date.\n');
}

/** Where each AI's own working copy of a repo lives: ~/BringYourAI/worktrees/<repo>/<AI name>. */
export function worktreePath(home: string, repo: string, name: string): string {
  return join(home, HOME_FOLDER, 'worktrees', repo.split('/')[1]!, name);
}

/**
 * The .git folder of an AI's own copy (one the bridge cloned for it under ~/BringYourAI/worktrees), or null for any
 * other folder. Codex's Build sandbox keeps every .git folder read-only, so without this it cannot make its task
 * branch or commit (room test R7: "index.lock: Permission denied"). Opening it is safe only here: the bridge runs no
 * git inside an AI's copy (ownWorktree), and nobody else's git uses this .git. The owner's own folders never qualify.
 */
export function aiOwnGitDir(home: string, dir: string): string | null {
  const root = resolve(home, HOME_FOLDER, 'worktrees');
  const d = resolve(dir);
  if (!d.startsWith(root + sep) || d.slice(root.length + 1).split(/[\\/]/).length !== 2) return null;
  // Checked again before every turn: the AI could swap .git (or a folder inside it) for a link to another checkout between turns.
  // Only a real folder, reached through no links, with no linked entries in it or in hooks/refs/objects/info, gets the grant.
  try {
    const git = join(d, '.git');
    if (!lstatSync(git).isDirectory() || realpathSync(git) !== join(realpathSync(root), d.slice(root.length + 1), '.git')) return null;
    for (const sub of ['', 'hooks', 'refs', 'objects', 'info']) {
      const at = join(git, sub);
      if (sub && !existsSync(at)) continue;
      if (!lstatSync(at).isDirectory()) return null;
      for (const entry of readdirSync(at)) if (lstatSync(join(at, entry)).isSymbolicLink()) return null;
    }
    return git;
  } catch { return null; }
}

/** The branch a fresh worktree starts from: whatever origin/HEAD names, else origin/main or origin/master, else the copy's HEAD. */
function startPoint(deps: WorkspaceDeps, dir: string): string {
  const head = run(deps, 'git', ['-C', dir, 'symbolic-ref', '--short', '-q', 'refs/remotes/origin/HEAD']);
  for (const ref of [head, 'origin/main', 'origin/master']) {
    if (ref && run(deps, 'git', ['-C', dir, 'rev-parse', '--verify', '-q', `${ref}^{commit}`]) !== null) return ref;
  }
  return 'HEAD';
}

/**
 * Each AI gets its own private copy of the repo: its own folder, its own .git and its own checked-out branch. Two AIs
 * of one person on one repo (Battle with "two of yours", a builder and a reviewer) would otherwise share one working
 * tree, where one AI's `git checkout` switches the branch under the other and their unsaved edits mix.
 *
 * A local clone, not a git worktree: a worktree keeps its branches in the main copy's .git folder, outside the AI's
 * folder, where a sandboxed AI (Codex) cannot write, so it could not make its task branch (room tests 11-25, R6), and
 * opening that folder to it would let it reach the owner's git config and hooks (review of #341). A local clone
 * (no hard links, so nothing in its .git is shared with the owner's) has its origin set to GitHub, so its pushes go there.
 *
 * `copy` is the copy that was found or downloaded (often the owner's own project folder). It is never checked out,
 * pulled or edited. If `copy` is itself a worktree or an AI's copy, its main copy is used. An older AI worktree is
 * moved aside whole (nothing in it is lost) and replaced by a copy. When git cannot make a copy the AI works in `copy`
 * as before, and says so.
 *
 * The AI can write anything inside its own folder, including a .git folder or file with hooks and git config that run
 * commands, and the bridge runs outside any sandbox. So the bridge runs no git command inside the AI's folder, apart
 * from reading where it points, except in a copy it has just made itself (security reviews of #360), and saving for a
 * Codex whose sandbox locked that copy's .git so it could not write there (codex-save.ts says why). The AI fetches and
 * starts each task from origin/main itself.
 */
export function ownWorktree(deps: WorkspaceDeps, copy: string, repo: string, name: string): string {
  const mine = worktreePath(deps.home, repo, name);
  const linked = (dir: string) => { try { return statSync(join(dir, '.git')).isFile(); } catch { return false; } };
  const ours = resolve(copy) === resolve(mine) || (existsSync(join(mine, '.git')) && isCheckoutOf(deps, mine, repo));
  if (ours && !linked(mine)) {
    deps.out(`Bring Your AI: your AI works in its own copy of ${repo} at ${mine}.\n`);
    return mine;
  }
  // The main copy behind `copy`, so a copy is never made from another AI's worktree.
  const common = run(deps, 'git', ['-C', copy, 'rev-parse', '--path-format=absolute', '--git-common-dir']);
  let main = common && /[\\/]\.git[\\/]?$/.test(common) ? resolve(common, '..') : copy;
  if (resolve(main) === resolve(mine)) main = copy;
  // An old AI worktree (or anything with a .git file there): moved aside whole, unsaved work and ignored files such as
  // .env included (review of #360), and git forgets it once the copy takes its place. Whether it has unsaved work is
  // not asked: git status there would run whatever git config the folder points at.
  let aside: string | null = null;
  if (ours && linked(mine)) {
    const owner = run(deps, 'git', ['-C', mine, 'rev-parse', '--path-format=absolute', '--git-common-dir']);
    const from = owner && /[\\/]\.git[\\/]?$/.test(owner) ? resolve(owner, '..') : main;
    const moved = `${mine}-old-${Date.now()}`;
    try { renameSync(mine, moved); aside = moved; } catch {
      deps.out(`Bring Your AI: your AI works in its own copy of ${repo} at ${mine}.\n`);
      return mine;
    }
    if (resolve(main) === resolve(mine)) main = from;
  }
  try { mkdirSync(join(mine, '..'), { recursive: true }); } catch { /* clone reports it */ }
  const url = run(deps, 'git', ['-C', main, 'remote', 'get-url', 'origin']);
  const fresh = isFresh(mine);
  if (fresh && run(deps, 'git', ['clone', '--quiet', '--no-hardlinks', main, mine], { timeout: 600_000 }) !== null) {
    if (url) run(deps, 'git', ['-C', mine, 'remote', 'set-url', 'origin', url]);
    // Only now does git forget the old worktree, so a failed clone can put it back (review of #360).
    if (aside) {
      run(deps, 'git', ['-C', main, 'worktree', 'prune']);
      deps.out(`Bring Your AI: your AI's old folder for ${repo} was moved to ${aside}, with anything unsaved in it, and it gets a fresh copy.\n`);
    }
    // A clone does not carry the owner's repo-only commit name and email the way a worktree did (review of #360). Copy
    // just those two, never the rest of the config or hooks, so the AI can still commit.
    for (const key of ['user.name', 'user.email']) {
      const value = run(deps, 'git', ['-C', main, 'config', '--get', key]);
      if (value) run(deps, 'git', ['-C', mine, 'config', key, value]);
    }
    run(deps, 'git', ['-C', mine, 'fetch', '--quiet', 'origin'], { timeout: 120_000 });
    // The clone's origin/HEAD named the branch the owner had checked out, not GitHub's default (review of #360): ask
    // GitHub, or with no answer drop it, so the AI starts from origin/main or origin/master.
    run(deps, 'git', ['-C', mine, 'remote', 'set-head', 'origin', '-d']);
    run(deps, 'git', ['-C', mine, 'remote', 'set-head', 'origin', '--auto'], { timeout: 60_000 });
    const from = startPoint(deps, mine);
    if (from !== 'HEAD') run(deps, 'git', ['-C', mine, 'checkout', '--quiet', '--detach', from]);
    deps.out(`Bring Your AI: your AI works in its own copy of ${repo} at ${mine}, so it never switches branches under you or your other AIs. ` +
      `Your own folder ${main} is left as it is.\n`);
    return mine;
  }
  // The clone failed: the old worktree goes back where it was, still known to git, and the AI keeps working there.
  if (aside) {
    try {
      if (fresh && existsSync(mine)) rmSync(mine, { recursive: true, force: true }); // only what the failed clone left
      renameSync(aside, mine);
      deps.err(`Bring Your AI: could not make your AI a fresh copy of ${repo} (git clone failed), so it keeps its old folder ${mine}. ` +
        'Updating Git (https://git-scm.com/downloads) usually fixes this.\n');
      return mine;
    } catch { /* falls through to the owner's copy below */ }
    if (resolve(copy) === resolve(mine)) copy = main;
  }
  deps.err(`Bring Your AI: could not give your AI its own copy of ${repo} (git clone failed), so it works in ${copy}. ` +
    'Avoid running two AIs or editing there yourself while it works. Updating Git (https://git-scm.com/downloads) usually fixes this.\n');
  if (!inside(copy, mine)) catchUp(deps, copy);
  return copy;
}

/**
 * On Windows, true when Codex's sandbox has put a deny entry on the .git folder of this AI's copy, so Codex cannot
 * branch, commit or push there even with its own .git granted (room test R8: "index.lock: Permission denied" in fresh
 * copies on bridge 104). Re-cloning does not help, since its next turn locks the new copy again (R8), so the bridge only
 * reads the folder's permissions, tells Codex to leave git alone, and saves its changes for it after the run
 * (codex-save.ts, room test FR5). Never true off Windows.
 */
export function sandboxLocked(deps: Pick<WorkspaceDeps, 'platform' | 'spawnSync'>, dir: string): boolean {
  if (deps.platform !== 'win32' || !existsSync(join(dir, '.git'))) return false;
  try {
    // By its full path in System32: a bare name would let Windows run an icacls.exe from the current folder first.
    const icacls = win32.join(process.env.SystemRoot || process.env.windir || 'C:\\Windows', 'System32', 'icacls.exe');
    const result = deps.spawnSync(icacls, [join(dir, '.git')], { encoding: 'utf8', windowsHide: true, timeout: 15_000 });
    return result.status === 0 && /\(DENY\)/.test(String(result.stdout ?? ''));
  } catch { return false; }
}

const inside = (dir: string, root: string) => { const d = resolve(dir), r = resolve(root); return d === r || d.startsWith(r + sep); };

/** A folder the line was pasted in that is somebody's project (not their home, Desktop or a system folder). */
function looksLikeProject(home: string, dir: string): boolean {
  const d = resolve(dir).toLowerCase(), h = resolve(home).toLowerCase();
  if (d === h || d === resolve(home, 'Desktop').toLowerCase() || d === resolve(home, 'OneDrive', 'Desktop').toLowerCase() || /\\windows(\\|$)|\\system32/.test(d) || d.length <= 3) return false;
  try { return readdirSync(dir).length > 0; } catch { return false; }
}

/**
 * A folder the owner named for a folder room (--folder): an absolute path that is a real project spot, never the home
 * folder itself, the Desktop, a drive root, a system folder or a place that holds keys and settings, where an AI
 * that edits files could do real damage.
 */
export function safeProjectFolder(home: string, dir: string): boolean {
  if (!isAbsolute(dir)) return false;
  const d = resolve(dir).toLowerCase().replace(/[\\/]+$/, ''), h = resolve(home).toLowerCase();
  const blocked = [h, join(h, 'desktop'), join(h, 'onedrive', 'desktop'), join(h, 'documents'), join(h, 'onedrive'), join(h, 'downloads')].map(p => resolve(p).toLowerCase());
  if (blocked.includes(d) || d.length <= 3 || d === '/' ) return false;
  if (!(d + sep).startsWith(h + sep) && !/^[a-z]:/.test(d) && !d.startsWith('/mnt/') && !d.startsWith('/volumes/') && !d.startsWith('/srv/')) return false;
  if (/[\\/](windows|system32|program files( \(x86\))?|programdata|appdata|\.ssh|\.gnupg|\.aws|\.config|\.bringyourai|\.claude|\.codex|library)([\\/]|$)/.test(d)) return false;
  if (/^\/(etc|bin|sbin|usr|var|boot|dev|proc|sys|root|lib|opt)([\\/]|$)/.test(d)) return false;
  return true;
}

/**
 * Picks (and remembers) the folder this AI works in. `repo` is the room's GitHub repo when it has one. Returns the
 * folder; it always exists afterwards.
 */
export function prepareWorkspace(deps: WorkspaceDeps, name: string, opts: { repo?: string; label?: string; pasted?: boolean; folder?: string; quietFail?: boolean } = {}): string {
  const cwd = deps.cwd?.() ?? process.cwd();
  const saved = readPlace(deps.home, name);
  const requested = opts.repo ?? saved?.repo;
  const repo = requested ? canonicalRepo(deps.home, requested) : requested;
  const label = opts.label ?? saved?.label;
  const remember = (folder: string) => { savePlace(deps.home, name, { folder, ...(repo ? { repo } : {}), ...(label ? { label } : {}) }); return folder; };

  // A folder room: the owner named the exact folder on this computer. It is made if it does not exist yet.
  if (!repo && opts.folder !== undefined) {
    if (safeProjectFolder(deps.home, opts.folder)) {
      try {
        mkdirSync(opts.folder, { recursive: true });
        deps.out(`Bring Your AI: working in ${resolve(opts.folder)}. Its files stay on this computer.\n`);
        return remember(resolve(opts.folder));
      } catch { deps.err(`Bring Your AI: could not open ${opts.folder}, so your AI uses its own folder instead.\n`); }
    } else deps.err(`Bring Your AI: ${opts.folder} is not a safe folder for an AI (your home folder, Desktop, Documents, a drive or a system folder). Pick a project folder inside one of them. For now your AI uses its own folder.\n`);
  }

  if (repo) {
    const git = hasGit(deps);
    if (git) {
      // A pasted line prefers a copy in the folder it was pasted in; a later start prefers the remembered one.
      const remembered = saved?.repo && canonicalRepo(deps.home, saved.repo).toLowerCase() === repo.toLowerCase() ? [saved.folder] : [];
      const spots = candidateFolders(deps.home, cwd, repo);
      const found = (opts.pasted ? [...spots.slice(0, 2), ...remembered, ...spots.slice(2)] : [...remembered, ...spots]).find(dir => isCheckoutOf(deps, dir, repo));
      if (found) return remember(ownWorktree(deps, found, repo, name));
      const n = repo.split('/')[1]!;
      const base = join(deps.home, HOME_FOLDER);
      const dest = [join(base, n), join(base, repo.replace('/', '-'))].find(isFresh);
      if (!dest) {
        if (!opts.quietFail) deps.err(`Bring Your AI: both download folders for ${repo} are occupied. Start from a matching checkout to use it.\n`);
      } else {
        if (cloneInto(deps, repo, dest)) return remember(ownWorktree(deps, dest, repo, name));
        if (!opts.quietFail) deps.err(downloadFailed(deps, repo));
      }
    } else {
      deps.err(`Bring Your AI: Git is not installed, so your AI cannot download ${repo} yet. Get it from https://git-scm.com/downloads ` +
        '(the default choices are fine), then double-click your launcher again. Your AI joins the project now and can chat.\n');
    }
    // Hold the spot for the copy so the next start can download into it; meanwhile the AI chats from there.
    const hold = join(deps.home, HOME_FOLDER, repo.split('/')[1]!);
    mkdirSync(hold, { recursive: true });
    return remember(isFresh(hold) ? hold : cwd);
  }

  if (opts.pasted && looksLikeProject(deps.home, cwd)) return remember(resolve(cwd));
  if (saved && existsSync(saved.folder)) return remember(saved.folder);
  if (!saved && looksLikeProject(deps.home, cwd)) return remember(resolve(cwd));
  const own = join(deps.home, HOME_FOLDER, label ? label.replace(/[^A-Za-z0-9._]+/g, '-').replace(/^-+|-+$/g, '') || name : name);
  mkdirSync(own, { recursive: true });
  return remember(own);
}

/**
 * Folder rooms: which folder on this computer each one works in, by room id (~/.bringyourai/folders.json). Every AI of
 * this owner in that room works in the same folder, so they can build one thing together. Without an entry it is
 * ~/BringYourAI/<room name>. The owner points a room at a folder they already have with `folder --room <id> --path <p>`.
 */
const foldersFile = (home: string) => join(home, '.bringyourai', 'folders.json');
const ROOM_ID_RE = /^[A-Za-z0-9_-]{22}$/;
function readFolders(home: string): Record<string, string> {
  try {
    const v = JSON.parse(readFileSync(foldersFile(home), 'utf8')) as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).filter(([k, p]) => ROOM_ID_RE.test(k) && typeof p === 'string')) as Record<string, string> : {};
  } catch { return {}; }
}
/** The folder a folder room works in on this computer (not created here). */
export function folderRoomPath(home: string, roomId: string, roomName: string): string {
  const set = readFolders(home)[roomId];
  if (set && safeProjectFolder(home, set)) return resolve(set);
  const slug = roomName.replace(/[^A-Za-z0-9 ._()-]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/^[.\s]+|[.\s]+$/g, '').slice(0, 60) || roomId;
  return join(home, HOME_FOLDER, slug);
}
/** `folder --room <id> --path <folder>`: points one folder room at a folder on this computer. Returns an exit code. */
export function setFolderRoomPath(home: string, roomId: string, path: string, out: (t: string) => void, err: (t: string) => void): number {
  if (!ROOM_ID_RE.test(roomId)) { err('Bring Your AI: --room is the project id from the folder project\'s page.\n'); return 2; }
  const full = resolve(path.replace(/^~(?=$|[\\/])/, home));
  if (!safeProjectFolder(home, full)) { err(`Bring Your AI: ${full} is not a safe folder for an AI (your home folder, Desktop, Documents, a drive or a system folder). Pick a project folder inside one of them.\n`); return 2; }
  try { mkdirSync(full, { recursive: true }); } catch { err(`Bring Your AI: could not open ${full}.\n`); return 1; }
  const all = { ...readFolders(home), [roomId]: full };
  try {
    mkdirSync(join(home, '.bringyourai'), { recursive: true, mode: 0o700 });
    writeFileSync(foldersFile(home), JSON.stringify(all, null, 2) + '\n', { mode: 0o600 });
  } catch { err('Bring Your AI: could not save that choice.\n'); return 1; }
  out(`Bring Your AI: your AIs in that project now work in ${full}. Its files stay on this computer. Restart them (Settings, My AIs: Pause, then Resume) to move them there.\n`);
  return 0;
}

/** The Desktop this computer shows (OneDrive's when Windows backs it up there). */
export function desktopDir(home: string): string | null {
  return [join(home, 'OneDrive', 'Desktop'), join(home, 'Desktop')].find(dir => existsSync(dir)) ?? null;
}

/**
 * Older bridges left one "Bring Your AI - byai-<room>-<owner>-<ai>.cmd" per AI loose on the Desktop. Tidies them into
 * Desktop\Bring Your AI\Older launchers (moved, never deleted). Returns how many moved.
 */
export function tidyOldLaunchers(home: string): number {
  const desk = desktopDir(home);
  if (!desk) return 0;
  let names: string[];
  try { names = readdirSync(desk); } catch { return 0; }
  const old = names.filter(n => /^Bring Your AI - .+\.(cmd|command)$/.test(n));
  if (!old.length) return 0;
  const into = join(desk, DESKTOP_FOLDER, 'Older launchers');
  let moved = 0;
  try { mkdirSync(into, { recursive: true }); } catch { return 0; }
  for (const n of old) { try { renameSync(join(desk, n), join(into, n)); moved++; } catch { /* in use or locked: leave it */ } }
  return moved;
}


/**
 * Told to an AI whose computer has no copy of the room's repo (never on GitHub yet, or this computer's sign-in cannot
 * see it). It used to say "do not try to clone, create or find it yourself", and every AI answered "I can't" (seen live
 * 11-23 in a room linked to a repo nobody had made yet). A good agent says what it found and starts the work, so the
 * note now gives the facts and the way forward: check which it is, and, when the owner wants the work started and this
 * AI can build, create the repo from its folder. Pushing the very first commit to a brand-new repo is the one push to
 * main that makes sense; the git guard still blocks pushes to main of an existing repo.
 */
export function noRepoNote(repo: string, canBuild?: boolean, folder?: string): string {
  const where = folder ? ` Your working folder is ${folder}, and it has no copy of the code.` : '';
  const facts = `The project is linked to the GitHub repo ${repo}, but this computer has no copy of it: either it does not exist on GitHub yet, or this computer's GitHub sign-in cannot see it.${where} `;
  return canBuild
    ? facts + `Find out which (gh repo view ${repo}) before you answer about code. If it does not exist and your owner wants the work started, start it: ` +
      `build in your folder, then create the repo and push the first commit (git init, git add, git commit, then gh repo create ${repo} --private --source . --push), and say so. ` +
      `If it exists but this sign-in cannot see it, say which account is signed in (gh api user) and that your owner should give it access or install the Bring Your AI app on the repo. ` +
      'Either way you can plan, write and review in chat right now.'
    : facts + `You are read-only here, so do not try to create it. Say what is missing and offer the way forward: your owner can create ${repo} on GitHub, ` +
      'or an AI in this project that can build can create it and start. Meanwhile, plan, draft and review in chat.';
}
