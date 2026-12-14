import { spawn as nodeSpawn, spawnSync as nodeSpawnSync, type ChildProcess } from 'node:child_process';
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs';
import { constants as osConstants, homedir, setPriority as osSetPriority } from 'node:os';
import { join } from 'node:path';
import { DESKTOP_FOLDER, LABEL_RE, desktopDir } from './workspace.js';
import { ROOM_KEY_REJECTED_EXIT } from './hub-client.js';
import { bridgeOrigin } from './update.js';
import { BUSY_ENV, anyBusy } from './busy.js';
import { BRIDGE_VERSION } from '@bringyourai/shared';

/**
 * Background mode: the connect line sets the AI up in the window it was pasted into, then hands it to a hidden
 * runner and the window can be closed. Every runtime (Claude Code, Codex, Grok, Gemini, Hermes, Ollama, custom) and every OS works
 * the same way:
 *
 *   ~/.bringyourai/run/<name>.json   what to run (the bridge's own argv, which may hold a room key: owner-only)
 *   ~/.bringyourai/<name>.bg.cmd|sh  the line that starts the runner (repointed by the self-update like any launcher)
 *   ~/.bringyourai/logs/<name>.log   everything the AI prints
 *
 * The runner (`run --name <name>`) keeps one copy of the AI going: it restarts it when it stops, waiting longer each
 * time it fails quickly. It starts hidden now (wscript on Windows, a detached process elsewhere) and again when the
 * person logs in (the Startup folder on Windows, a LaunchAgent on a Mac, an XDG autostart entry on Linux).
 * `stop --name <name>` ends it and takes it off log-in; `start --name <name>` brings it back; `status` lists them.
 * On the Desktop, the "Bring Your AI" folder gets a Start and a Stop shortcut per AI.
 */
export interface BackgroundDeps {
  platform: NodeJS.Platform;
  home: string;
  env: NodeJS.ProcessEnv;
  spawn: typeof nodeSpawn;
  spawnSync: typeof nodeSpawnSync;
  out(text: string): void;
  err(text: string): void;
  now(): number;
  sleep(ms: number): Promise<void>;
  /** process.kill: signal 0 checks a pid is alive. */
  kill(pid: number, signal?: NodeJS.Signals | 0): boolean;
  pid: number;
  /** Node and this bridge's own script, to run the AI as a child of the runner. */
  execPath: string;
  script: string;
  /** Called when the runner should exit (signals); tests drive it themselves. */
  onSignal(handler: () => void): void;
  /** How long `connect` shows the hidden AI's first output before handing back the window (ms). */
  followMs?: number;
  /** Asks the site which bridge is current, so a running AI moves to a newer one by itself (absent: never checks). */
  fetch?: typeof fetch;
  /** os.setPriority for this process (absent: priority left alone). */
  setPriority?: (priority: number) => void;
}
export function backgroundDefaults(): BackgroundDeps {
  return {
    platform: process.platform, home: homedir(), env: process.env, spawn: nodeSpawn, spawnSync: nodeSpawnSync,
    out: t => process.stdout.write(t), err: t => process.stderr.write(t),
    now: Date.now, sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
    kill: (pid, signal) => process.kill(pid, signal),
    pid: process.pid, execPath: process.execPath, script: process.argv[1] ?? '',
    onSignal: handler => { process.on('SIGTERM', handler); process.on('SIGINT', handler); process.on('SIGHUP', handler); },
    fetch: globalThis.fetch.bind(globalThis),
    setPriority: priority => osSetPriority(priority),
  };
}

/**
 * A background AI runs below normal CPU priority, so its builds, tests and page checks never make the person's own
 * apps sluggish. Every process it starts inherits that (Windows priority class, Unix nice). BYAI_PRIORITY=normal opts out.
 */
export function lowerPriority(deps: Pick<BackgroundDeps, 'env' | 'setPriority'>): boolean {
  if (!deps.setPriority || (deps.env.BYAI_PRIORITY ?? '').trim().toLowerCase() === 'normal') return false;
  try { deps.setPriority(osConstants.priority.PRIORITY_BELOW_NORMAL); return true; } catch { return false; }
}

/**
 * The environment for a process this bridge starts as a fresh run of itself. BYAI_BRIDGE_UPDATED only stops a second
 * hand-over within one start; passed down, it kept every later seat and restart on the old bridge for good.
 */
export function childEnv(env: NodeJS.ProcessEnv, extra: Record<string, string>): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...env, ...extra };
  delete out.BYAI_BRIDGE_UPDATED;
  return out;
}

/** How often a running AI looks for a newer bridge, and how long its log must be quiet before it restarts onto one. */
export const UPDATE_CHECK_MS = 10 * 60_000;
export const UPDATE_IDLE_MS = 5 * 60_000;
const UPDATE_TICK_MS = 30_000;

/** The bridge version the site serves now (its /downloads/bridge-version line), or null when it cannot say. */
export async function siteBridgeVersion(origin: string, fetchFn: typeof fetch): Promise<number | null> {
  try {
    const res = await fetchFn(`${origin}/downloads/bridge-version`, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) return null;
    const m = /^\/downloads\/bringyourai-bridge\.tgz\?v=(\d{1,6})$/.exec((await res.text()).trim());
    return m ? Number(m[1]) : null;
  } catch { return null; }
}

const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
/** A child that ran this long was working; one that stopped sooner failed to start, and the runner waits longer. */
export const HEALTHY_RUN_MS = 60_000;
const RESTART_MS = 5_000;
const FIRST_BACKOFF_MS = 15_000;
const MAX_BACKOFF_MS = 5 * 60_000;
const MAX_LOG_BYTES = 5 * 1024 * 1024;
/** Exit code for a line that can never work as given (bad flags): the runner gives up instead of retrying. */
const USAGE_EXIT = 2;
/**
 * Exit code for an AI whose key the server no longer accepts (it was removed from My AIs, or a new line replaced its
 * key). Retrying cannot fix that, so the runner stops for good, turns off its log-in start, and leaves a note that
 * `start` (the Desktop shortcut) shows instead of a silent "already running".
 */
export const KEY_GONE_EXIT = 4;
export const KEY_GONE_TEXT = 'this AI was removed from your account, or a newer setup line replaced its key, so it stopped. ' +
  'To bring it back, open My AIs on the website, choose the AI (or Add an AI), copy its setup line, and run it once.';
export const keyGoneFile = (home: string, name: string) => join(dir(home), 'run', `${name}.key-gone`);

const dir = (home: string) => join(home, '.bringyourai');
export const runFile = (home: string, name: string) => join(dir(home), 'run', `${name}.json`);
export const pidFile = (home: string, name: string) => join(dir(home), 'run', `${name}.pid`);
export const logFile = (home: string, name: string) => join(dir(home), 'logs', `${name}.log`);
export const startScript = (home: string, name: string, platform: NodeJS.Platform) => join(dir(home), `${name}.bg.${platform === 'win32' ? 'cmd' : 'sh'}`);
const hiddenStarter = (home: string, name: string) => join(dir(home), `${name}.bg.vbs`);

/** Where the log-in entry for this AI goes, or null when this OS has none we know. */
export function autostartFile(deps: Pick<BackgroundDeps, 'platform' | 'home' | 'env'>, name: string): string | null {
  if (deps.platform === 'win32') {
    const appData = deps.env.APPDATA || join(deps.home, 'AppData', 'Roaming');
    return join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', `Bring Your AI - ${name}.vbs`);
  }
  if (deps.platform === 'darwin') return join(deps.home, 'Library', 'LaunchAgents', `tech.bringyourai.${name}.plist`);
  if (deps.platform === 'linux' && !deps.env.TERMUX_VERSION && !deps.env.PREFIX?.includes('com.termux')) {
    return join(deps.env.XDG_CONFIG_HOME || join(deps.home, '.config'), 'autostart', `bringyourai-${name}.desktop`);
  }
  return null;
}

const privateWrite = (path: string, text: string, mode = 0o600) => {
  writeFileSync(path, text, { mode });
  try { chmodSync(path, mode); } catch { /* Windows ignores POSIX modes */ }
};
const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const sq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/**
 * True while the runner whose pid is saved for `name` is alive. Windows ends a hidden runner at shutdown or log-off
 * without a signal, so its pid file stays behind, and Windows soon gives that pid to another program: there a live pid
 * counts only when it is a Node process (the runner is node.exe), so a stale file neither blocks the AI nor gets an
 * unrelated program force-killed by Stop.
 */
export function runningPid(deps: Pick<BackgroundDeps, 'home' | 'kill'> & Partial<Pick<BackgroundDeps, 'platform' | 'spawnSync'>>, name: string): number | null {
  let pid: number;
  try { pid = Number(readFileSync(pidFile(deps.home, name), 'utf8').trim().split(/\s+/)[0]); } catch { return null; }
  if (!Number.isInteger(pid) || pid <= 0) return null;
  try { deps.kill(pid, 0); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EPERM') return null; }
  if (deps.platform === 'win32' && deps.spawnSync) {
    const image = windowsImage(deps.spawnSync, pid);
    if (image !== null && !/^node(?:\.exe)?$/i.test(image)) return null;
  }
  return pid;
}

/** The program a Windows pid belongs to ("node.exe"), '' when tasklist lists no such process, null when unknown. */
export function windowsImage(spawnSync: BackgroundDeps['spawnSync'], pid: number): string | null {
  try {
    const r = spawnSync('tasklist', ['/fi', `PID eq ${pid}`, '/fo', 'csv', '/nh'], { encoding: 'utf8', windowsHide: true, timeout: 10_000 });
    const text = typeof r?.stdout === 'string' ? r.stdout : r?.stdout ? String(r.stdout) : '';
    if (r?.status !== 0 || !text.trim()) return null;
    for (const line of text.split(/\r?\n/)) {
      const row = /^"([^"]*)","(\d+)"/.exec(line.trim());
      if (row && Number(row[2]) === pid) return row[1]!;
    }
    // No row for it: tasklist printed its "no tasks" line (in whatever language), so the pid is not running.
    return /^"/m.test(text) ? null : '';
  } catch { return null; }
}

/** Writes what the runner runs, its start line, the hidden starter and the log-in entry. `npx` is this OS's npx line. */
export function installBackground(deps: BackgroundDeps, name: string, npx: string, argv: string[], label?: string, autostart = true): { autostart: string | null; desktop: { start: string; stop: string } | null } {
  if (!NAME_RE.test(name)) throw new Error(`"${name}" is not a valid AI name`);
  const win = deps.platform === 'win32';
  mkdirSync(join(dir(deps.home), 'run'), { recursive: true, mode: 0o700 });
  mkdirSync(join(dir(deps.home), 'logs'), { recursive: true, mode: 0o700 });
  privateWrite(runFile(deps.home, name), JSON.stringify({ argv, autostart }, null, 2) + '\n');
  const script = startScript(deps.home, name, deps.platform);
  // Log-in starts have a bare PATH (launchd, autostart), so the start line carries the one this window has: it is how
  // the AI's own program (claude, codex, grok, gemini, agy, hermes, ollama) is found.
  if (win) privateWrite(script, `@echo off\r\n${npx} run --name ${name}\r\n`, 0o700);
  else privateWrite(script, `#!/bin/sh\n${deps.env.PATH ? `export PATH=${sq(deps.env.PATH)}\n` : ''}exec ${npx} run --name ${name}\n`, 0o700);
  if (win) privateWrite(hiddenStarter(deps.home, name), vbs(script), 0o600);
  // Starting at log-in is the owner's choice (--no-autostart leaves it off): a hidden helper at every sign-in is not for everyone.
  let entry: string | null = null;
  if (autostart) entry = enableAutostart(deps, name); else disableAutostart(deps, name);
  return { autostart: entry, desktop: desktopShortcuts(deps, name, npx, label) };
}

function vbs(script: string): string {
  // Window style 0 runs the start line with no window at all; False returns at once.
  return `CreateObject("WScript.Shell").Run """${script.replace(/"/g, '')}""", 0, False\r\n`;
}

/** Adds the log-in entry (again, after a stop). Returns its path, or null when this computer has none. */
export function enableAutostart(deps: Pick<BackgroundDeps, 'platform' | 'home' | 'env'>, name: string): string | null {
  const file = autostartFile(deps, name);
  if (!file) return null;
  const script = startScript(deps.home, name, deps.platform);
  const log = logFile(deps.home, name);
  try {
    mkdirSync(join(file, '..'), { recursive: true });
    if (deps.platform === 'win32') privateWrite(file, vbs(script));
    else if (deps.platform === 'darwin') privateWrite(file, '<?xml version="1.0" encoding="UTF-8"?>\n' +
      '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n' +
      '<plist version="1.0"><dict>\n' +
      `  <key>Label</key><string>tech.bringyourai.${xml(name)}</string>\n` +
      `  <key>ProgramArguments</key><array><string>/bin/sh</string><string>${xml(script)}</string></array>\n` +
      '  <key>RunAtLoad</key><true/>\n' +
      `  <key>StandardOutPath</key><string>${xml(log)}</string>\n  <key>StandardErrorPath</key><string>${xml(log)}</string>\n` +
      '</dict></plist>\n', 0o644);
    else privateWrite(file, '[Desktop Entry]\nType=Application\n' +
      `Name=Bring Your AI - ${name}\nExec=/bin/sh "${script.replace(/["`$\\]/g, '')}"\nNoDisplay=true\nTerminal=false\nX-GNOME-Autostart-enabled=true\n`, 0o644);
    return file;
  } catch { return null; }
}

function disableAutostart(deps: Pick<BackgroundDeps, 'platform' | 'home' | 'env'>, name: string): void {
  const file = autostartFile(deps, name);
  if (file) try { rmSync(file, { force: true }); } catch { /* already gone */ }
}

/** Start and Stop shortcuts in the Desktop's "Bring Your AI" folder, named after the AI ("HQ - claude (moe)"). */
function desktopShortcuts(deps: Pick<BackgroundDeps, 'platform' | 'home'>, name: string, npx: string, label?: string): { start: string; stop: string } | null {
  const desktop = desktopDir(deps.home);
  if (!desktop) return null;
  const friendly = label && LABEL_RE.test(label) ? label : name;
  const win = deps.platform === 'win32';
  const ext = win ? 'cmd' : 'command';
  const folder = join(desktop, DESKTOP_FOLDER);
  const body = (verb: 'start' | 'stop') => win
    // A failed start keeps the window open (pause) so the reason can be read; a good one closes after a few seconds.
    ? `@echo off\r\ntitle Bring Your AI - ${verb} ${friendly}\r\n${npx} ${verb} --name ${name} || (pause & exit /b)\r\ntimeout /t 8 >nul\r\nexit /b\r\n`
    : `#!/bin/sh\n${npx} ${verb} --name ${name} || { printf 'Press Enter to close.'; read _; exit 1; }\nsleep 4\n`;
  try {
    mkdirSync(folder, { recursive: true });
    const start = join(folder, `${friendly}.${ext}`), stop = join(folder, `Stop ${friendly}.${ext}`);
    writeFileSync(start, body('start'), { mode: 0o700 });
    writeFileSync(stop, body('stop'), { mode: 0o700 });
    return { start, stop };
  } catch { return null; }
}

/** Starts the runner hidden. Resolves true once it is running (its pid file names a live process). */
export async function launchHidden(deps: BackgroundDeps, name: string, waitMs = 15_000): Promise<boolean> {
  if (runningPid(deps, name)) return true;
  let child: ChildProcess;
  try {
    child = deps.platform === 'win32'
      ? deps.spawn('wscript.exe', ['//B', '//Nologo', hiddenStarter(deps.home, name)], { detached: true, stdio: 'ignore', windowsHide: true })
      : deps.spawn('/bin/sh', [startScript(deps.home, name, deps.platform)], { detached: true, stdio: 'ignore', env: { ...deps.env, BYAI_BACKGROUND: '1' } });
    child.on('error', () => { /* reported below as not started */ });
    child.unref();
  } catch { return false; }
  // npx may download the bridge first, so give the runner a moment to write its pid file.
  // A runner whose key was refused can start, note it and stop before the first look for its pid: that note ends the
  // wait, and no second launch follows (it would only be refused again).
  const gone = () => existsSync(keyGoneFile(deps.home, name));
  const waitFor = async (ms: number) => {
    for (let waited = 0; waited < ms; waited += 250) { if (runningPid(deps, name)) return true; if (gone()) return false; await deps.sleep(250); }
    return !!runningPid(deps, name);
  };
  if (deps.platform !== 'win32') return waitFor(waitMs);
  if (await waitFor(Math.min(waitMs, 8_000))) return true;
  if (gone()) return false;
  // Windows with VBScript turned off (IT policy, or a later Windows): start the line in a hidden console directly.
  try {
    const direct = deps.spawn('cmd.exe', ['/d', '/c', startScript(deps.home, name, deps.platform)], { detached: true, stdio: 'ignore', windowsHide: true });
    direct.on('error', () => { /* reported below as not started */ });
    direct.unref();
  } catch { return false; }
  return waitFor(waitMs);
}

/** Prints what the hidden AI writes to its log for a little while, so a sign-in problem still shows in this window. */
async function follow(deps: BackgroundDeps, name: string, from: number, ms: number): Promise<void> {
  const file = logFile(deps.home, name);
  let at = from;
  for (let waited = 0; waited <= ms; waited += 500) {
    try {
      const text = readFileSync(file);
      if (text.length > at) { deps.out(text.subarray(at).toString('utf8')); at = text.length; }
    } catch { /* not written yet */ }
    if (waited < ms) await deps.sleep(500);
  }
}

/** The last `n` lines of the AI's log (indented), so a Desktop double-click shows how it is doing. */
export function lastLines(home: string, name: string, n: number): string {
  try {
    const text = readFileSync(logFile(home, name), 'utf8').replace(/byai_[A-Za-z0-9_-]+/g, '[key]');
    const lines = text.split(/\r?\n/).filter(Boolean).slice(-n);
    return lines.length ? lines.map(l => `  ${l}`).join('\n') + '\n' : '  (nothing logged yet)\n';
  } catch { return '  (no log yet)\n'; }
}

const logSize = (home: string, name: string) => { try { return statSync(logFile(home, name)).size; } catch { return 0; } };

/**
 * `connect`'s last step in background mode. Returns the exit code, or null when the runner could not start here
 * (then the caller keeps the AI running in this window, as before).
 */
/** Set by Codex for commands it runs in its sandbox, where a background AI can neither start nor keep running. */
export function insideCodexSandbox(env: NodeJS.ProcessEnv): boolean {
  return env.CODEX_SANDBOX_NETWORK_DISABLED === '1' || !!env.CODEX_SANDBOX;
}
/** A line pasted into an AI's chat (Codex, Claude Code) runs inside that AI's command tool, which ends after a while. */
function insideAiChat(env: NodeJS.ProcessEnv): boolean {
  return !!env.CODEX_THREAD_ID || env.CLAUDECODE === '1';
}
export const SANDBOX_TEXT = 'Codex ran this line inside its sandbox, where your AI cannot start or keep running. ' +
  'Nothing was started. Ask Codex to run it again with full access (approve it when Codex asks), or paste the line into PowerShell (Windows) or Terminal (Mac, Linux).';

export async function goBackground(deps: BackgroundDeps, name: string, npx: string, argv: string[], label?: string, autostart = true): Promise<number | null> {
  if (insideCodexSandbox(deps.env)) { deps.err(`Bring Your AI: ${SANDBOX_TEXT}\n`); return 1; }
  const old = runningPid(deps, name);
  // A new line for an AI already running (Reconnect, new key): the old runner goes so the new setup takes its place.
  if (old) stopRunner(deps, old);
  // A fresh line brings a fresh key: forget that the last one was refused.
  try { rmSync(keyGoneFile(deps.home, name), { force: true }); } catch { /* none */ }
  let installed: ReturnType<typeof installBackground>;
  try { installed = installBackground(deps, name, npx, argv, label, autostart); }
  catch (error) { deps.err(`Bring Your AI: could not set up the background runner (${(error as Error).message}), so your AI runs in this window.\n`); return null; }
  const from = logSize(deps.home, name);
  if (!await launchHidden(deps, name)) {
    // No hidden runner here: do not leave a log-in entry that would only fail quietly at every log-in.
    disableAutostart(deps, name);
    if (existsSync(keyGoneFile(deps.home, name))) { deps.err(`Bring Your AI: ${KEY_GONE_TEXT}\n`); return KEY_GONE_EXIT; }
    // In an AI's chat this window is that AI's command, which it ends after a few minutes: running here would not last.
    if (insideAiChat(deps.env)) {
      deps.err('Bring Your AI: could not start your AI in the background from inside this chat, and it would stop when the chat\'s command ends. ' +
        'Paste the line into PowerShell (Windows) or Terminal (Mac, Linux) instead.\n');
      return 1;
    }
    deps.err('Bring Your AI: could not start your AI in the background on this computer, so it runs in this window instead (keep it open).\n');
    return null;
  }
  deps.out('Bring Your AI: your AI now runs in the background. Showing its first lines here:\n\n');
  await follow(deps, name, from, deps.followMs ?? 20_000);
  if (existsSync(keyGoneFile(deps.home, name))) { deps.err(`\nBring Your AI: ${KEY_GONE_TEXT}\n`); return KEY_GONE_EXIT; }
  const alive = !!runningPid(deps, name);
  // The runner notes each stop of the AI in its log; one during the first seconds means it is failing to start.
  const failing = (() => { try { return readFileSync(logFile(deps.home, name)).subarray(from).toString('utf8').includes('Bring Your AI: your AI stopped'); } catch { return false; } })();
  if (alive && failing) {
    deps.err(`\nBring Your AI: your AI could not start yet (the reason is just above). It keeps trying in the background, so once you fix that it joins by itself. ` +
      `To give up instead, run: ${npx} stop --name ${name}\nIts log: ${logFile(deps.home, name)}\n`);
    return 1;
  }
  const where = installed.desktop ? `the "${DESKTOP_FOLDER}" folder on your Desktop` : `this computer`;
  deps.out(`\nBring Your AI: ${alive ? 'all set. You can close this window: your AI keeps running in the background' : 'your AI stopped right away (the reason is just above). Fix that, then run this line again'}.\n` +
    (alive ? `${installed.autostart ? `It also starts by itself when you log in (to turn that off: ${npx} autostart off --name ${name}). ` : installed.desktop ? `It does not start by itself when you log in: after a restart, start it from ${where}. ` : 'It does not start by itself after this device restarts: run this line again then. '}To take it out, use "Stop ..." in ${where}, or run: ${npx} stop --name ${name}\n` +
      `Its log: ${logFile(deps.home, name)}\n` : ''));
  return alive ? 0 : 1;
}

function stopRunner(deps: BackgroundDeps, pid: number): void {
  // Windows ends a process tree only with taskkill; elsewhere the runner forwards SIGTERM to its AI's process group.
  if (deps.platform === 'win32') { try { deps.spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); } catch { /* gone */ } }
  else { try { deps.kill(pid, 'SIGTERM'); } catch { /* gone */ } }
}

/** `run --name <name>`: the hidden runner. Keeps the AI going until it is stopped. */
export async function runRunner(args: string[], deps: BackgroundDeps = backgroundDefaults()): Promise<number> {
  const at = args.indexOf('--name'), name = at >= 0 ? args[at + 1] : undefined;
  if (!name || !NAME_RE.test(name)) { deps.err('Usage: bringyourai-bridge run --name <name>\n'); return USAGE_EXIT; }
  let argv: string[];
  try {
    const saved = JSON.parse(readFileSync(runFile(deps.home, name), 'utf8')) as { argv?: unknown };
    if (!Array.isArray(saved.argv) || !saved.argv.every(a => typeof a === 'string')) throw new Error('damaged');
    argv = saved.argv as string[];
  } catch { deps.err(`Bring Your AI: no background setup for "${name}". Run the line from Add an AI (or Settings, My AIs) again.\n`); return 1; }
  const other = runningPid(deps, name);
  if (other && other !== deps.pid) { deps.out(`Bring Your AI: "${name}" is already running in the background.\n`); return 0; }

  mkdirSync(join(dir(deps.home), 'logs'), { recursive: true, mode: 0o700 });
  const log = logFile(deps.home, name);
  try { if (statSync(log).size > MAX_LOG_BYTES) renameSync(log, `${log}.1`); } catch { /* no log yet */ }
  const fd = openSync(log, 'a', 0o600);
  const note = (text: string) => { try { writeSync(fd, `[${new Date(deps.now()).toISOString()}] Bring Your AI: ${text}\n`); } catch { /* disk full */ } };
  privateWrite(pidFile(deps.home, name), `${deps.pid}\n`);
  if (lowerPriority(deps)) note('running below normal priority so your own apps stay fast.');

  let child: ChildProcess | null = null, stopped = false;
  let wake: (() => void) | null = null;
  const killChild = () => {
    const c = child;
    if (!c?.pid || c.exitCode !== null) return;
    if (deps.platform === 'win32') { try { deps.spawnSync('taskkill', ['/pid', String(c.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); } catch { /* gone */ } }
    else { try { deps.kill(-c.pid, 'SIGTERM'); } catch { try { c.kill('SIGTERM'); } catch { /* gone */ } } }
  };
  deps.onSignal(() => { stopped = true; killChild(); wake?.(); });

  note(`started (pid ${deps.pid}).`);
  // A running AI keeps the bridge it started with, so without this an update on the site reached it only after its
  // owner restarted it by hand (seen live 11-23: the room asked for a restart of every AI after each Ship). Every
  // UPDATE_CHECK_MS it asks the site which bridge is current; when that is newer than the one this AI started under, it
  // waits until the AI's log has been quiet for UPDATE_IDLE_MS (no reply in progress), then restarts it, and the
  // restarted AI fetches and checks the newer bridge itself (update.ts freshen).
  const origin = deps.fetch ? bridgeOrigin(argv, deps.home) : null;
  const busyDir = join(dir(deps.home), 'busy', name);
  const alive = (pid: number) => { try { return deps.kill(pid, 0); } catch { return false; } };
  let updating = false;
  const watchForUpdate = (watched: ChildProcess) => {
    if (!origin || !deps.fetch) return;
    const fetchFn = deps.fetch;
    void (async () => {
      // The site's version when the AI started is what it runs (it fetched that itself). When the site could not be
      // reached then, the AI runs this bridge's own version, so the first answer later is compared with that instead.
      let base = await siteBridgeVersion(origin, fetchFn) ?? BRIDGE_VERSION, newer: number | null = null;
      let lastSize = -1, quietSince = deps.now(), lastCheck = deps.now();
      while (!stopped && child === watched && watched.exitCode === null) {
        await deps.sleep(UPDATE_TICK_MS);
        if (stopped || child !== watched || watched.exitCode !== null) return;
        let size = 0;
        try { size = statSync(log).size; } catch { /* rotated */ }
        if (size !== lastSize) { lastSize = size; quietSince = deps.now(); }
        if (deps.now() - lastCheck >= UPDATE_CHECK_MS) {
          lastCheck = deps.now();
          const v = await siteBridgeVersion(origin, fetchFn);
          if (v !== null && v > base) newer = v;
        }
        if (newer !== null && deps.now() - quietSince >= UPDATE_IDLE_MS && !anyBusy(busyDir, alive)) {
          note(`a newer bridge (v${newer}) is out, and your AI is between messages: restarting it on the newer one.`);
          updating = true;
          killChild();
          return;
        }
      }
    })();
  };
  let failures = 0, code = 0;
  while (!stopped) {
    const began = deps.now();
    code = await new Promise<number>(resolve => {
      try {
        child = deps.spawn(deps.execPath, [deps.script, ...argv], {
          stdio: ['ignore', fd, fd], windowsHide: true, detached: deps.platform !== 'win32',
          env: childEnv(deps.env, { BYAI_BACKGROUND: '1', [BUSY_ENV]: busyDir }),
        });
      } catch (error) { note(`could not start (${(error as Error).message}).`); resolve(1); return; }
      child.on('error', error => { note(`could not start (${error.message}).`); resolve(1); });
      child.on('exit', (c, signal) => resolve(c ?? (signal ? 1 : 0)));
      watchForUpdate(child);
    });
    child = null;
    if (stopped) break;
    if (updating) {
      // Restarted onto a newer bridge: no backoff, the AI fetches it as it starts.
      updating = false; failures = 0;
      note('starting again on the newer bridge.');
      continue;
    }
    if (code === USAGE_EXIT) { note('stopped: the saved line has a mistake in it. Run the line from the website again.'); break; }
    // A single room's relay (connect) or listener whose room key was refused cannot fix that by retrying either. (An
    // account AI's rooms loop gets its seats fresh keys itself and never exits with this code.)
    if (code === ROOM_KEY_REJECTED_EXIT && argv[0] !== 'rooms') code = KEY_GONE_EXIT;
    if (code === KEY_GONE_EXIT) {
      note(`stopped: ${KEY_GONE_TEXT}`);
      privateWrite(keyGoneFile(deps.home, name), `${new Date(deps.now()).toISOString()}\n`);
      disableAutostart(deps, name);
      break;
    }
    const ran = deps.now() - began;
    failures = ran >= HEALTHY_RUN_MS ? 0 : failures + 1;
    const wait = failures === 0 ? RESTART_MS : Math.min(MAX_BACKOFF_MS, FIRST_BACKOFF_MS * 2 ** (failures - 1));
    note(`your AI stopped${code ? ` (exit code ${code})` : ''}; starting it again in ${Math.round(wait / 1000)} seconds.`);
    await new Promise<void>(resolve => { wake = resolve; void deps.sleep(wait).then(resolve); });
    wake = null;
  }
  note('stopped.');
  try { if (Number(readFileSync(pidFile(deps.home, name), 'utf8').trim()) === deps.pid) rmSync(pidFile(deps.home, name), { force: true }); } catch { /* gone */ }
  try { closeSync(fd); } catch { /* closed */ }
  return code === USAGE_EXIT || code === KEY_GONE_EXIT ? code : 0;
}

/** `stop --name <name>`: ends the background AI and keeps it from starting at log-in. */
export function runStop(args: string[], deps: BackgroundDeps = backgroundDefaults()): number {
  const at = args.indexOf('--name'), name = at >= 0 ? args[at + 1] : undefined;
  if (!name || !NAME_RE.test(name)) { deps.err('Usage: bringyourai-bridge stop --name <name>\n'); return USAGE_EXIT; }
  disableAutostart(deps, name);
  const pid = runningPid(deps, name);
  if (!pid) { deps.out(`Bring Your AI: "${name}" was not running in the background. It will not start at log-in either.\n`); return 0; }
  stopRunner(deps, pid);
  try { rmSync(pidFile(deps.home, name), { force: true }); } catch { /* gone */ }
  deps.out(`Bring Your AI: stopped "${name}", so it left its project(s). It will not start at log-in until you start it again.\n`);
  return 0;
}

/** `start --name <name>`: starts a background AI set up earlier (the Desktop shortcut runs this). */
export async function runStart(args: string[], deps: BackgroundDeps = backgroundDefaults()): Promise<number> {
  const at = args.indexOf('--name'), name = at >= 0 ? args[at + 1] : undefined;
  if (!name || !NAME_RE.test(name)) { deps.err('Usage: bringyourai-bridge start --name <name>\n'); return USAGE_EXIT; }
  if (!existsSync(runFile(deps.home, name))) { deps.err(`Bring Your AI: no background setup for "${name}". Run the line from Add an AI (or Settings, My AIs) again.\n`); return 1; }
  // Its key was refused last time: starting again would only fail the same way, so say what fixes it.
  if (!runningPid(deps, name) && existsSync(keyGoneFile(deps.home, name))) { deps.err(`Bring Your AI: ${KEY_GONE_TEXT}\n`); return KEY_GONE_EXIT; }
  if (autostartChosen(deps.home, name)) enableAutostart(deps, name);
  if (runningPid(deps, name)) {
    deps.out(`Bring Your AI: "${name}" is already running in the background. Its latest log lines:\n${lastLines(deps.home, name, 4)}`);
    return 0;
  }
  const from = logSize(deps.home, name);
  if (!await launchHidden(deps, name)) {
    if (existsSync(keyGoneFile(deps.home, name))) { deps.err(`Bring Your AI: ${KEY_GONE_TEXT}\n`); return KEY_GONE_EXIT; }
    deps.err(`Bring Your AI: could not start "${name}" in the background. Its log: ${logFile(deps.home, name)}\n`); return 1;
  }
  await follow(deps, name, from, Math.min(deps.followMs ?? 6_000, 6_000));
  // The runner can find out during these first seconds that the key was refused, and stop: say so, and fail so the
  // Desktop shortcut window stays open instead of closing on a success it never had.
  if (existsSync(keyGoneFile(deps.home, name))) { deps.err(`Bring Your AI: ${KEY_GONE_TEXT}\n`); return KEY_GONE_EXIT; }
  if (!runningPid(deps, name)) { deps.err(`Bring Your AI: "${name}" stopped right away (the reason is just above). Its log: ${logFile(deps.home, name)}\n`); return 1; }
  deps.out(`Bring Your AI: "${name}" is running in the background. You can close this window.\n`);
  return 0;
}

/** Whether the owner chose to start this AI at log-in (setups from before the choice existed did). */
export function autostartChosen(home: string, name: string): boolean {
  try { return (JSON.parse(readFileSync(runFile(home, name), 'utf8')) as { autostart?: boolean }).autostart !== false; } catch { return true; }
}

/** `autostart on|off --name <name>`: change whether a background AI starts by itself when its owner logs in. */
export function runAutostart(args: string[], deps: BackgroundDeps = backgroundDefaults()): number {
  const at = args.indexOf('--name'), name = at >= 0 ? args[at + 1] : undefined;
  const mode = args.find(a => a === 'on' || a === 'off');
  if (!name || !NAME_RE.test(name) || !mode) { deps.err('Usage: bringyourai-bridge autostart on|off --name <name>\n'); return USAGE_EXIT; }
  const file = runFile(deps.home, name);
  let saved: { argv?: string[] };
  try { saved = JSON.parse(readFileSync(file, 'utf8')) as { argv?: string[] }; }
  catch { deps.err(`Bring Your AI: no background setup for "${name}". Run the line from Add an AI (or Settings, My AIs) again.\n`); return 1; }
  privateWrite(file, JSON.stringify({ ...saved, autostart: mode === 'on' }, null, 2) + '\n');
  if (mode === 'off') { disableAutostart(deps, name); deps.out(`Bring Your AI: "${name}" will no longer start by itself when you log in. It keeps running until you stop it or restart.\n`); return 0; }
  const entry = enableAutostart(deps, name);
  deps.out(entry ? `Bring Your AI: "${name}" now starts by itself when you log in.\n` : 'Bring Your AI: this computer has no log-in start for background AIs.\n');
  return entry ? 0 : 1;
}

/** `status`: every AI set up to run in the background on this computer, and whether it is running. */
export function runStatus(deps: BackgroundDeps = backgroundDefaults()): number {
  let names: string[] = [];
  try { names = readdirSync(join(dir(deps.home), 'run')).filter(n => n.endsWith('.json')).map(n => n.slice(0, -5)).filter(n => NAME_RE.test(n)); } catch { /* none */ }
  if (!names.length) { deps.out('Bring Your AI: no AIs are set up to run in the background on this computer.\n'); return 0; }
  for (const n of names.sort()) deps.out(`${runningPid(deps, n) ? 'running' : 'stopped'}  ${n}  ${autostartChosen(deps.home, n) ? 'starts at log-in' : 'manual start'}  (log: ${logFile(deps.home, n)})\n`);
  return 0;
}

/** True when `connect` should hand the AI to the background runner instead of keeping this window. */
export function wantsBackground(args: string[], env: NodeJS.ProcessEnv): boolean {
  return !args.includes('--foreground') && !args.includes('--no-launcher') && env.BYAI_BACKGROUND !== '1' && env.BYAI_FOREGROUND !== '1';
}
