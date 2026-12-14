import { closeSync, lstatSync, openSync, opendirSync, readSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

/**
 * The task folder's own setup, read from its files: which package manager its lockfile belongs to, the exact install
 * and test lines that respect that lockfile, and the runtime versions it declares. AIs are told this so a build uses
 * the repo's dependencies (pnpm stays pnpm, a locked install stays locked) instead of whatever the AI reaches for
 * first; every AI has its own worktree, so parallel branches each install their own versions side by side.
 *
 * Only the folder itself and its direct subfolders are read (a repo with web/ and api/ gets one entry each). Folders
 * that hold installed dependencies or build output are skipped, symlinks are never followed, each folder is listed up
 * to MAX_ENTRIES names and each file read up to MAX_READ bytes. The answer is cached per folder while the folder and
 * its subfolders keep their modification times (and for at most CACHE_MS), since it is read for every relayed message.
 * Nothing here runs a command. Every install and test line given is one the Build AI's allowlist (listener.ts
 * TOOLCHAINS) lets it run; a subfolder project gets the tool's own folder option (npm --prefix, cargo --manifest-path,
 * ...) instead of "cd web && ...". Where a tool has no such option, the line is given as a manual step.
 */
export interface ProjectSetup {
  /** '.' for the folder itself, else the subfolder name. */
  dir: string;
  label: string;
  manager: string;
  lockfile?: string;
  install?: string;
  test?: string;
  /** What the project asks for, with where it says so: "Node >=22 (package.json engines)". */
  engines: string[];
  /** One extra line, when the project has no installer at all (plain PHP). */
  hint?: string;
  /** Lines that must run from inside the subfolder (the tool has no folder option): they ask before running. */
  manual?: string[];
  /** False when the tool's version cannot be shown to have its folder option (go -C needs Go 1.20, poetry --directory 1.4). */
  folderOption?: false;
}

const SKIP = new Set(['node_modules', 'vendor', '.git', 'dist', 'build', 'target', '.venv', 'venv', '__pycache__', '.next', 'out', 'coverage', 'bin', 'obj']);
const MAX_SUBDIRS = 40;
const MAX_ENTRIES = 300;
const MAX_READ = 200_000;
const CACHE_MS = 60_000;

type Kind = 'file' | 'dir' | 'other';
type Files = { has(name: string): boolean; isDir(name: string): boolean; read(name: string): string | null; names: string[] };
function kindOf(path: string): Kind | null {
  try { const st = lstatSync(path); return st.isFile() ? 'file' : st.isDirectory() ? 'dir' : 'other'; } catch { return null; }
}
function readCapped(path: string): string | null {
  let fd: number | undefined;
  try {
    fd = openSync(path, 'r');
    const buf = Buffer.alloc(MAX_READ);
    let n = 0;
    for (let got = -1; got !== 0 && n < MAX_READ;) { got = readSync(fd, buf, n, MAX_READ - n, null); n += got; }
    return buf.subarray(0, n).toString('utf8');
  } catch { return null; } finally { if (fd !== undefined) try { closeSync(fd); } catch { /* closed */ } }
}
/** Up to MAX_ENTRIES names of a folder, symlinks marked as neither file nor folder. A crowded folder still finds named files. */
function files(dir: string): Files | null {
  const kinds = new Map<string, Kind>();
  let truncated = false;
  let d;
  try { d = opendirSync(dir); } catch { return null; }
  try {
    for (let e = d.readSync(); e; e = d.readSync()) {
      if (kinds.size >= MAX_ENTRIES) { truncated = true; break; }
      const kind: Kind | null = e.isSymbolicLink() ? 'other' : e.isFile() ? 'file' : e.isDirectory() ? 'dir' : kindOf(join(dir, e.name));
      if (kind) kinds.set(e.name, kind);
    }
  } catch { /* a folder that vanished while listing */ } finally { try { d.closeSync(); } catch { /* closed */ } }
  const kind = (name: string): Kind | undefined => {
    const k = kinds.get(name);
    if (k || !truncated || name.includes('/') || name.includes('\\')) return k;
    const found = kindOf(join(dir, name));
    if (found) kinds.set(name, found);
    return found ?? undefined;
  };
  return {
    names: [...kinds.keys()],
    has: name => kind(name) !== undefined && kind(name) !== 'other',
    isDir: name => kind(name) === 'dir',
    read: name => kind(name) === 'file' ? readCapped(join(dir, name)) : null,
  };
}
const json = (text: string | null): Record<string, unknown> | null => {
  if (!text) return null;
  try { const v = JSON.parse(text) as unknown; return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null; } catch { return null; }
};
/** True when a dotted version is at least `min`; false when there is none to read. */
function atLeast(version: string | undefined, min: number[]): boolean {
  if (!version) return false;
  const parts = version.split('.').map(n => Number.parseInt(n, 10));
  for (let i = 0; i < min.length; i++) { const p = parts[i] ?? 0; if (Number.isNaN(p)) return false; if (p !== min[i]) return p > min[i]!; }
  return true;
}
const firstLine = (text: string | null) => text?.split(/\r?\n/).map(l => l.trim()).find(l => l && !l.startsWith('#')) ?? null;
const clean = (v: string) => v.replace(/[^\w.<>=~^*|, @+-]/g, '').slice(0, 40).trim();

function node(f: Files): ProjectSetup | null {
  if (!f.has('package.json')) return null;
  const pkg = json(f.read('package.json')) ?? {};
  const declared = typeof pkg.packageManager === 'string' ? /^(npm|pnpm|yarn|bun)@/.exec(pkg.packageManager)?.[1] : undefined;
  let manager: string, lockfile: string | undefined, install: string;
  if (f.has('pnpm-lock.yaml')) { manager = 'pnpm'; lockfile = 'pnpm-lock.yaml'; install = 'pnpm install --frozen-lockfile'; }
  else if (f.has('bun.lock') || f.has('bun.lockb')) { manager = 'bun'; lockfile = f.has('bun.lock') ? 'bun.lock' : 'bun.lockb'; install = 'bun install --frozen-lockfile'; }
  else if (f.has('yarn.lock')) { manager = 'yarn'; lockfile = 'yarn.lock'; install = f.has('.yarnrc.yml') ? 'yarn install --immutable' : 'yarn install --frozen-lockfile'; }
  else if (f.has('package-lock.json') || f.has('npm-shrinkwrap.json')) { manager = 'npm'; lockfile = f.has('package-lock.json') ? 'package-lock.json' : 'npm-shrinkwrap.json'; install = 'npm ci'; }
  else { manager = declared ?? 'npm'; install = `${manager} install`; }
  const scripts = pkg.scripts && typeof pkg.scripts === 'object' ? pkg.scripts as Record<string, unknown> : {};
  const engines: string[] = [];
  const e = pkg.engines && typeof pkg.engines === 'object' ? pkg.engines as Record<string, unknown> : {};
  if (typeof e.node === 'string') engines.push(`Node ${clean(e.node)} (package.json engines)`);
  if (typeof pkg.packageManager === 'string' && declared) engines.push(`${clean(pkg.packageManager)} (package.json packageManager)`);
  for (const file of ['.nvmrc', '.node-version']) { const v = firstLine(f.read(file)); if (v) engines.push(`Node ${clean(v)} (${file})`); }
  // Yarn 2+ (a .yarnrc.yml) has no --cwd folder option; Yarn 1 does.
  const berry = manager === 'yarn' && f.has('.yarnrc.yml');
  return { dir: '.', label: 'Node', manager, ...(lockfile ? { lockfile } : {}), install, ...(typeof scripts.test === 'string' ? { test: `${manager} test` } : {}), engines, ...(berry ? { folderOption: false as const } : {}) };
}

function python(f: Files): ProjectSetup | null {
  const markers = ['pyproject.toml', 'requirements.txt', 'setup.py', 'setup.cfg', 'Pipfile'];
  if (!markers.some(m => f.has(m))) return null;
  const pyproject = f.read('pyproject.toml') ?? '';
  let manager: string, lockfile: string | undefined, install: string, test: string;
  if (f.has('uv.lock')) { manager = 'uv'; lockfile = 'uv.lock'; install = 'uv sync --frozen'; test = 'uv run pytest'; }
  else if (f.has('poetry.lock')) { manager = 'poetry'; lockfile = 'poetry.lock'; install = 'poetry install'; test = 'poetry run pytest'; }
  else if (f.has('Pipfile')) { manager = 'pipenv'; lockfile = f.has('Pipfile.lock') ? 'Pipfile.lock' : undefined; install = lockfile ? 'pipenv install --deploy' : 'pipenv install'; test = 'pipenv run pytest'; }
  else if (f.has('requirements.txt')) { manager = 'pip'; install = 'python -m pip install -r requirements.txt'; test = 'python -m pytest'; }
  else { manager = 'pip'; install = 'python -m pip install -e .'; test = 'python -m pytest'; }
  const engines: string[] = [];
  const req = /^\s*requires-python\s*=\s*["']([^"']+)["']/m.exec(pyproject)?.[1];
  if (req) engines.push(`Python ${clean(req)} (pyproject.toml)`);
  const pinned = firstLine(f.read('.python-version'));
  if (pinned) engines.push(`Python ${clean(pinned)} (.python-version)`);
  // poetry.lock names the Poetry that wrote it; --directory arrived in 1.4.
  const poetryOk = manager !== 'poetry' || atLeast(/@generated by Poetry (\d+(?:\.\d+)*)/.exec(f.read('poetry.lock') ?? '')?.[1], [1, 4]);
  return { dir: '.', label: 'Python', manager, ...(lockfile ? { lockfile } : {}), install, test, engines, ...(poetryOk ? {} : { folderOption: false as const }),
    ...(manager === 'pip' ? { hint: 'Install into a virtual environment in this folder (python -m venv .venv), never into the system Python.' } : {}) };
}

function php(f: Files, sub: (name: string) => Files | null, win: boolean): ProjectSetup | null {
  if (f.has('composer.json')) {
    const composer = json(f.read('composer.json')) ?? {};
    const req = composer.require && typeof composer.require === 'object' ? (composer.require as Record<string, unknown>).php : undefined;
    const scripts = composer.scripts && typeof composer.scripts === 'object' ? composer.scripts as Record<string, unknown> : {};
    return { dir: '.', label: 'PHP', manager: 'composer', ...(f.has('composer.lock') ? { lockfile: 'composer.lock' } : {}), install: 'composer install',
      ...(scripts.test ? { test: 'composer test' } : f.has('phpunit.xml') || f.has('phpunit.xml.dist') ? { test: win ? 'vendor\\bin\\phpunit' : 'vendor/bin/phpunit' } : {}),
      engines: typeof req === 'string' ? [`PHP ${clean(req)} (composer.json)`] : [] };
  }
  // A plain PHP site (no composer.json): its code is often all in a subfolder such as includes/.
  const phpHere = (x: Files) => x.names.some(n => n.endsWith('.php'));
  if (!phpHere(f) && !f.names.some(n => !SKIP.has(n) && !n.startsWith('.') && f.isDir(n) && !!sub(n) && phpHere(sub(n)!))) return null;
  return { dir: '.', label: 'PHP', manager: 'none', engines: [], hint: 'It has no composer.json, so there is nothing to install: check changed files with php -l <file>.' };
}

function simple(f: Files, win: boolean): ProjectSetup | null {
  if (f.has('Cargo.toml')) {
    const locked = f.has('Cargo.lock');
    const toolchain = firstLine(f.read('rust-toolchain')) ?? /channel\s*=\s*"([^"]+)"/.exec(f.read('rust-toolchain.toml') ?? '')?.[1];
    return { dir: '.', label: 'Rust', manager: 'cargo', ...(locked ? { lockfile: 'Cargo.lock' } : {}), install: locked ? 'cargo fetch --locked' : 'cargo fetch',
      test: locked ? 'cargo test --locked' : 'cargo test', engines: toolchain ? [`Rust ${clean(toolchain)} (rust-toolchain)`] : [] };
  }
  if (f.has('go.mod')) {
    const mod = f.read('go.mod') ?? '';
    const go = /^go\s+(\S+)/m.exec(mod)?.[1], tool = /^toolchain\s+(\S+)/m.exec(mod)?.[1];
    // go -C arrived in Go 1.20; the go directive is the oldest Go the module builds with.
    return { dir: '.', label: 'Go', manager: 'go', ...(f.has('go.sum') ? { lockfile: 'go.sum' } : {}), install: 'go mod download', test: 'go test ./...',
      ...(atLeast(go, [1, 20]) ? {} : { folderOption: false as const }),
      engines: [...(go ? [`Go ${clean(go)} (go.mod)`] : []), ...(tool ? [`${clean(tool)} (go.mod toolchain)`] : [])] };
  }
  if (f.has('Gemfile')) {
    const v = firstLine(f.read('.ruby-version'));
    return { dir: '.', label: 'Ruby', manager: 'bundler', ...(f.has('Gemfile.lock') ? { lockfile: 'Gemfile.lock' } : {}), install: 'bundle install',
      test: f.has('.rspec') ? 'bundle exec rspec' : 'bundle exec rake test', engines: v ? [`Ruby ${clean(v)} (.ruby-version)`] : [] };
  }
  if (f.has('pom.xml')) return { dir: '.', label: 'Java', manager: 'maven', test: f.has('mvnw') || f.has('mvnw.cmd') ? (win ? 'mvnw.cmd test' : './mvnw test') : 'mvn test', engines: [] };
  if (f.has('build.gradle') || f.has('build.gradle.kts')) return { dir: '.', label: 'Java', manager: 'gradle', test: f.has('gradlew') || f.has('gradlew.bat') ? (win ? 'gradlew.bat test' : './gradlew test') : 'gradle test', engines: [] };
  if (f.names.some(n => /\.(sln|csproj|fsproj|vbproj)$/.test(n))) {
    const sdk = /"version"\s*:\s*"([^"]+)"/.exec(f.read('global.json') ?? '')?.[1];
    return { dir: '.', label: '.NET', manager: 'dotnet', ...(f.has('packages.lock.json') ? { lockfile: 'packages.lock.json' } : {}),
      install: f.has('packages.lock.json') ? 'dotnet restore --locked-mode' : 'dotnet restore', test: 'dotnet test', engines: sdk ? [`.NET SDK ${clean(sdk)} (global.json)`] : [] };
  }
  return null;
}

function setupsIn(dir: string, f: Files, win: boolean): ProjectSetup[] {
  const sub = (name: string) => f.isDir(name) ? files(join(dir, name)) : null;
  const found = [node(f), python(f), simple(f, win)].filter((s): s is ProjectSetup => !!s);
  const p = php(f, sub, win);
  if (p && (p.manager === 'composer' || !found.length)) found.push(p);
  // asdf / mise pins apply to every toolchain in the folder.
  for (const line of (f.read('.tool-versions') ?? '').split(/\r?\n/)) {
    const [tool, version] = line.trim().split(/\s+/);
    if (!tool || !version || tool.startsWith('#')) continue;
    const label = ({ nodejs: 'Node', python: 'Python', ruby: 'Ruby', golang: 'Go', rust: 'Rust', php: 'PHP', java: 'Java' } as Record<string, string>)[tool];
    const target = found.find(s => s.label === label);
    if (target) target.engines.push(`${label} ${clean(version)} (.tool-versions)`);
  }
  return found;
}

/** The home folder, a drive root or a catch-all folder in home is not a project: its subfolders are unrelated things. */
function broadFolder(root: string, home: string): boolean {
  const norm = (p: string) => resolve(p).toLowerCase().replace(/\\/g, '/').replace(/\/+$/, '');
  const d = norm(root), h = norm(home);
  if (d.length <= 3 || d === h) return true;
  if (!d.startsWith(`${h}/`)) return false;
  // Desktop, Documents, Downloads, OneDrive (also "OneDrive - Company") and the Desktop and Documents OneDrive keeps.
  return /^(desktop|documents|downloads|onedrive[^/]*|onedrive[^/]*\/(desktop|documents))$/.test(d.slice(h.length + 1));
}

/**
 * The same step for a project in subfolder `d`, run from the repo root with the tool's folder option in its documented
 * global position (`pnpm --dir web install`, `go -C api test ./...`). The Build AI is allowed exactly these lines
 * (listener.ts setupTools). Null where the tool has no such option: then it is a manual step that asks first.
 */
const RELOCATE: [RegExp, (d: string, rest: string) => string][] = [
  [/^npm (ci|install|test)$/, (d, m) => `npm --prefix ${d} ${m}`],
  [/^pnpm (install --frozen-lockfile|install|test)$/, (d, m) => `pnpm --dir ${d} ${m}`],
  [/^yarn (install --frozen-lockfile|test)$/, (d, m) => `yarn --cwd ${d} ${m}`],
  [/^bun (install --frozen-lockfile|install)$/, (d, m) => `bun --cwd ${d} ${m}`],
  [/^bun test$/, d => `bun --cwd ${d} run test`],
  [/^uv (sync --frozen|run pytest)$/, (d, m) => `uv --directory ${d} ${m}`],
  [/^poetry (install|run pytest)$/, (d, m) => `poetry --directory ${d} ${m}`],
  [/^go (mod download|test \.\/\.\.\.)$/, (d, m) => `go -C ${d} ${m}`],
  [/^python -m pip install -r requirements\.txt$/, d => `python -m pip install -r ${d}/requirements.txt`],
  [/^python -m pip install -e \.$/, d => `python -m pip install -e ${d}`],
  [/^python -m pytest$/, d => `python -m pytest ${d}`],
  [/^composer (install|test)$/, (d, m) => `composer --working-dir=${d} ${m}`],
  // --manifest-path belongs to each cargo command (it is not a global option), so it goes after the command.
  [/^cargo (fetch|fetch --locked|test|test --locked)$/, (d, m) => `cargo ${m} --manifest-path ${d}/Cargo.toml`],
  [/^bundle install$/, d => `bundle install --gemfile=${d}/Gemfile`],
  [/^(?:\.\/mvnw|mvnw\.cmd|mvn) test$/, d => `mvn -f ${d}/pom.xml test`],
  [/^(?:\.\/gradlew|gradlew\.bat|gradle) test$/, d => `gradle -p ${d} test`],
  [/^dotnet (restore --locked-mode|restore|test)$/, (d, m) => `dotnet ${m} ${d}`],
];
/** A folder name that is safe inside a command line and an allowlist rule (no spaces, quotes, commas or globs). */
const PLAIN_FOLDER = /^[A-Za-z0-9._-]{1,80}$/;
function relocate(command: string, d: string): string | null {
  if (!PLAIN_FOLDER.test(d)) return null;
  for (const [re, to] of RELOCATE) { const m = re.exec(command); if (m) return to(d, m[1] ?? ''); }
  return null;
}
function inSubfolder(s: ProjectSetup, d: string): ProjectSetup {
  const { folderOption, ...rest } = s;
  const out: ProjectSetup = { ...rest, dir: d, engines: [...s.engines] };
  const manual: string[] = [];
  for (const key of ['install', 'test'] as const) {
    const line = s[key];
    if (!line) continue;
    const moved = folderOption === false ? null : relocate(line, d);
    if (moved) out[key] = moved; else { delete out[key]; manual.push(line); }
  }
  if (manual.length) out.manual = manual;
  return out;
}

const cache = new Map<string, { sig: string; at: number; result: ProjectSetup[] }>();
function signature(root: string, top: Files): string {
  const mtime = (p: string) => { try { return String(statSync(p).mtimeMs); } catch { return '-'; } };
  return [mtime(root), ...top.names.filter(n => top.isDir(n) && !SKIP.has(n) && !n.startsWith('.')).sort().slice(0, MAX_SUBDIRS * 4).map(n => `${n}:${mtime(join(root, n))}`)].join('|');
}

/** The projects in `root` and its direct subfolders, the folder itself first, then subfolders by name. */
export function projectSetups(root: string, home = homedir(), platform: NodeJS.Platform = process.platform): ProjectSetup[] {
  if (broadFolder(root, home)) return [];
  const top = files(root);
  if (!top) return [];
  const key = `${platform}\0${resolve(root)}`, sig = signature(root, top), now = Date.now();
  const hit = cache.get(key);
  if (hit && hit.sig === sig && now - hit.at < CACHE_MS) return hit.result.map(s => ({ ...s, engines: [...s.engines] }));
  const result = scan(root, top, platform === 'win32');
  if (cache.size >= 64) cache.delete(cache.keys().next().value!);
  cache.set(key, { sig, at: now, result });
  return result.map(s => ({ ...s, engines: [...s.engines] }));
}
function scan(root: string, top: Files, win: boolean): ProjectSetup[] {
  const here = setupsIn(root, top, win);
  // A JavaScript workspace installs once from the top: its packages are not separate projects.
  if (top.has('pnpm-workspace.yaml') || json(top.read('package.json'))?.workspaces) return here.map(({ folderOption: _f, ...rest }) => rest);
  const real = here.filter(s => s.manager !== 'none');
  const subs = top.names.filter(n => !SKIP.has(n) && !n.startsWith('.') && top.isDir(n)).sort().slice(0, MAX_SUBDIRS * 4);
  const nested: ProjectSetup[] = [];
  for (const name of subs) {
    const f = files(join(root, name));
    if (!f) continue;
    // Same toolchain as the top: part of the top project (its own lockfile decides). Another one: its own project.
    for (const s of setupsIn(join(root, name), f, win)) if (s.manager !== 'none' && !real.some(r => r.label === s.label)) nested.push(inSubfolder(s, name));
    if (nested.length >= MAX_SUBDIRS) break;
  }
  const strip = (list: ProjectSetup[]) => list.map(({ folderOption: _f, ...rest }) => rest);
  return real.length || nested.length ? strip([...real, ...nested]) : strip(here);
}

/**
 * What an AI is told about the folder it builds in: one line per project with the install and test lines that keep
 * its lockfile, and the versions it declares. Empty when the folder holds no project.
 */
export function projectSetupNote(root: string): string {
  const setups = projectSetups(root);
  if (!setups.length) return '';
  const lines = setups.map(s => {
    const where = s.dir === '.' ? 'This folder' : `In ${s.dir}/`;
    const how = s.manager === 'none' ? `${s.label}` : `${s.label} with ${s.manager}${s.lockfile ? ` (${s.lockfile})` : ' (no lockfile)'}`;
    const steps = [s.install && `install with \`${s.install}\``, s.test && `test with \`${s.test}\``].filter(Boolean).join(', ');
    const wants = s.engines.length ? `; it asks for ${s.engines.join(', ')}` : '';
    const manual = s.manual?.length ? ` From inside ${s.dir}/ (this one asks before it runs): ${s.manual.map(m => `\`${m}\``).join(', ')}.` : '';
    return `${where}: ${how}${steps ? `: ${steps}` : ''}${wants}.${manual}${s.hint ? ` ${s.hint}` : ''}`;
  });
  return 'Project setup, read from the repo\'s own files: ' + lines.join(' ') + ' ' +
    'When you build or test, use exactly these lines, from the top of your own worktree, so your branch gets its own dependencies. ' +
    'Do not switch package managers, install globally, or update or regenerate a lockfile unless the task asks for it. ' +
    'If this computer\'s version (node --version, python --version, ...) differs from what the project asks for, say so in the project instead of changing it.';
}
