import { describe, expect, it } from 'vitest';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { lowerPriority } from '../src/background.js';
import {
  type BackgroundDeps, KEY_GONE_EXIT, autostartFile, installBackground, keyGoneFile, launchHidden, logFile, pidFile, runAutostart, runFile, runRunner, runStart, runStatus, runStop,
  startScript, wantsBackground,
} from '../src/background.js';
import { runConnect } from '../src/listener.js';

function fakeDeps(over: Partial<BackgroundDeps> = {}): BackgroundDeps & { said: string[] } {
  const home = mkdtempSync(join(tmpdir(), 'byai-bg-'));
  const said: string[] = [];
  return {
    platform: 'linux', home, env: { PATH: '/usr/bin:/bin', XDG_CONFIG_HOME: join(home, '.config') }, spawn, spawnSync,
    out: t => { said.push(t); }, err: t => { said.push(t); },
    now: Date.now, sleep: () => Promise.resolve(), kill: (pid, signal) => process.kill(pid, signal),
    pid: 999_999, execPath: process.execPath, script: '', onSignal: () => {}, followMs: 0,
    said, ...over,
  };
}

describe('background mode', () => {
  it('is the default for a pasted line, and off for account seats, --foreground and the runner itself', () => {
    expect(wantsBackground(['--url', 'x'], {})).toBe(true);
    expect(wantsBackground(['--foreground'], {})).toBe(false);
    expect(wantsBackground(['--no-launcher'], {})).toBe(false);
    expect(wantsBackground([], { BYAI_BACKGROUND: '1' })).toBe(false);
    expect(wantsBackground([], { BYAI_FOREGROUND: '1' })).toBe(false);
  });

  it('writes the run file owner-only and a start line that never holds the key', () => {
    const d = fakeDeps();
    installBackground(d, 'byai-room-moe-codex', "npx -y 'https://x.test/b.tgz'", ['connect', '--token', 'secret-token-1234567890'], 'HQ - codex (moe)');
    const run = runFile(d.home, 'byai-room-moe-codex');
    expect(JSON.parse(readFileSync(run, 'utf8')).argv).toContain('secret-token-1234567890');
    if (process.platform !== 'win32') expect((spawnSync('stat', ['-c', '%a', run]).stdout.toString().trim())).toBe('600');
    const script = readFileSync(startScript(d.home, 'byai-room-moe-codex', 'linux'), 'utf8');
    expect(script).toContain("export PATH='/usr/bin:/bin'");
    expect(script).toContain("exec npx -y 'https://x.test/b.tgz' run --name byai-room-moe-codex");
    expect(script).not.toContain('secret');
    const auto = readFileSync(autostartFile(d, 'byai-room-moe-codex')!, 'utf8');
    expect(auto).toContain('Exec=/bin/sh');
    expect(auto).not.toContain('secret');
  });

  it('starts at log-in from the Startup folder on Windows, hidden, and from a LaunchAgent on a Mac', () => {
    const w = fakeDeps({ platform: 'win32' });
    w.env.APPDATA = join(w.home, 'AppData', 'Roaming');
    installBackground(w, 'ai1', 'cmd /c npx -y "https://x.test/b.tgz"', ['rooms', '--name', 'ai1']);
    const vbs = readFileSync(autostartFile(w, 'ai1')!, 'utf8');
    expect(autostartFile(w, 'ai1')).toContain(join('Start Menu', 'Programs', 'Startup'));
    expect(vbs).toMatch(/\.Run """.*ai1\.bg\.cmd""", 0, False/);
    expect(readFileSync(startScript(w.home, 'ai1', 'win32'), 'utf8')).toBe('@echo off\r\ncmd /c npx -y "https://x.test/b.tgz" run --name ai1\r\n');
    const m = fakeDeps({ platform: 'darwin' });
    installBackground(m, 'ai2', "npx -y 'https://x.test/b.tgz'", ['rooms', '--name', 'ai2']);
    const plist = readFileSync(autostartFile(m, 'ai2')!, 'utf8');
    expect(plist).toContain('<key>RunAtLoad</key><true/>');
    expect(plist).toContain('ai2.bg.sh');
    // Termux has no log-in to hook.
    expect(autostartFile({ platform: 'linux', home: '/h', env: { TERMUX_VERSION: '0.118' } }, 'x')).toBeNull();
  });

  it('puts Start and Stop shortcuts in the Desktop folder', () => {
    const d = fakeDeps();
    mkdirSync(join(d.home, 'Desktop'));
    const r = installBackground(d, 'ai3', "npx -y 'u'", ['rooms', '--name', 'ai3'], 'HQ - claude (moe)');
    expect(r.desktop!.start).toBe(join(d.home, 'Desktop', 'Bring Your AI', 'HQ - claude (moe).command'));
    expect(readFileSync(r.desktop!.start, 'utf8')).toContain("npx -y 'u' start --name ai3");
    expect(readFileSync(r.desktop!.stop, 'utf8')).toContain("npx -y 'u' stop --name ai3");
    // On Windows a failed start leaves the window open (pause) so the reason can be read.
    const w = fakeDeps({ platform: 'win32' });
    mkdirSync(join(w.home, 'Desktop'));
    const rw = installBackground(w, 'ai3w', 'cmd /c npx -y "u"', [], 'HQ - codex (moe)');
    expect(readFileSync(rw.desktop!.start, 'utf8')).toContain('cmd /c npx -y "u" start --name ai3w || (pause & exit /b)\r\ntimeout /t 8 >nul\r\n');
  });

  it('the runner restarts a stopped AI, waits longer after quick failures, and gives up on a usage error', async () => {
    const waits: number[] = [];
    const d = fakeDeps();
    const child = join(d.home, 'ai.mjs');
    // Exits 1 twice, then 2 (a line that can never work).
    writeFileSync(child, "import {readFileSync,writeFileSync} from 'node:fs'; const f=process.argv[2]; let n=0; try{n=+readFileSync(f,'utf8')}catch{} writeFileSync(f,String(n+1)); console.log('run '+(n+1)+' bg='+process.env.BYAI_BACKGROUND); process.exit(n>=2?2:1);\n");
    d.script = child;
    d.sleep = ms => { waits.push(ms); return Promise.resolve(); };
    installBackground(d, 'ai4', 'npx', [join(d.home, 'count')]);
    expect(await runRunner(['--name', 'ai4'], d)).toBe(2);
    expect(waits).toEqual([15_000, 30_000]);
    const log = readFileSync(logFile(d.home, 'ai4'), 'utf8');
    expect(log).toContain('run 1 bg=1');
    expect(log).toContain('run 3 bg=1');
    expect(log).toContain('the saved line has a mistake in it');
    expect(existsSync(pidFile(d.home, 'ai4'))).toBe(false);
  });

  it('stops for good when the key is gone, and start (the Desktop shortcut) then says how to fix it', async () => {
    const waits: number[] = [];
    const d = fakeDeps();
    const child = join(d.home, 'gone.mjs');
    writeFileSync(child, 'process.exit(4);\n');
    d.script = child;
    d.sleep = ms => { waits.push(ms); return Promise.resolve(); };
    installBackground(d, 'ai10', 'npx', []);
    expect(existsSync(autostartFile(d, 'ai10')!)).toBe(true);
    expect(await runRunner(['--name', 'ai10'], d)).toBe(KEY_GONE_EXIT);
    // One try, no endless retries; no log-in start for a key that can never work.
    expect(waits).toEqual([]);
    expect(existsSync(autostartFile(d, 'ai10')!)).toBe(false);
    expect(existsSync(keyGoneFile(d.home, 'ai10'))).toBe(true);
    expect(readFileSync(logFile(d.home, 'ai10'), 'utf8')).toContain('removed from your account, or a newer setup line replaced its key');
    d.said.length = 0;
    d.spawn = (() => { throw new Error('must not launch'); }) as never;
    expect(await runStart(['--name', 'ai10'], d)).toBe(KEY_GONE_EXIT);
    expect(d.said.join('')).toMatch(/open My AIs on the website.*run it once/);
  });

  it('the first Start after a key was removed fails (shortcut window stays open) when the runner finds that out', async () => {
    const d = fakeDeps();
    installBackground(d, 'ai13', 'npx', []);
    // The hidden runner starts, is refused, notes it and stops, all within the first seconds Start is watching.
    d.spawn = (() => {
      writeFileSync(pidFile(d.home, 'ai13'), `${process.pid}\n`);
      writeFileSync(keyGoneFile(d.home, 'ai13'), 'x');
      return { on: () => {}, unref: () => {} };
    }) as never;
    expect(await runStart(['--name', 'ai13'], d)).toBe(KEY_GONE_EXIT);
    const said = d.said.join('');
    expect(said).toMatch(/removed from your account, or a newer setup line replaced its key/);
    expect(said).not.toContain('is running in the background');
  });

  it('a runner refused and gone before the first pid check: Start reports the removed key, with no second launch on Windows', async () => {
    const d = fakeDeps({ platform: 'win32' });
    d.env.APPDATA = join(d.home, 'AppData', 'Roaming');
    installBackground(d, 'ai17', 'cmd /c npx', []);
    let launches = 0;
    d.spawn = (() => { launches++; writeFileSync(keyGoneFile(d.home, 'ai17'), 'x'); return { on: () => {}, unref: () => {} }; }) as never;
    expect(await runStart(['--name', 'ai17'], d)).toBe(KEY_GONE_EXIT);
    expect(launches).toBe(1);
    expect(d.said.join('')).toMatch(/removed from your account, or a newer setup line replaced its key/);
    // The first setup run (connect) says the same instead of running the refused key in its window.
    const { goBackground } = await import('../src/background.js');
    const c = fakeDeps({ platform: 'win32' });
    c.env.APPDATA = join(c.home, 'AppData', 'Roaming');
    c.spawn = (() => { writeFileSync(keyGoneFile(c.home, 'ai18'), 'x'); return { on: () => {}, unref: () => {} }; }) as never;
    expect(await goBackground(c, 'ai18', 'cmd /c npx', [])).toBe(KEY_GONE_EXIT);
  });

  it('start on an AI that is already running shows its latest log lines (never the key)', async () => {
    const d = fakeDeps();
    installBackground(d, 'ai11', 'npx', []);
    writeFileSync(pidFile(d.home, 'ai11'), `${process.pid}\n`);
    mkdirSync(join(d.home, '.bringyourai', 'logs'), { recursive: true });
    writeFileSync(logFile(d.home, 'ai11'), `old line\n[HQ] key byai_${'x'.repeat(40)} used\n[HQ] claude is joining this room (Build).\n`);
    expect(await runStart(['--name', 'ai11'], d)).toBe(0);
    const said = d.said.join('');
    expect(said).toContain('already running in the background. Its latest log lines:');
    expect(said).toContain('  [HQ] claude is joining this room (Build).');
    expect(said).not.toContain('x'.repeat(40));
  });

  it('a new line clears the refused-key note', async () => {
    const d = fakeDeps({ platform: 'linux' });
    installBackground(d, 'ai12', 'npx', []);
    mkdirSync(join(d.home, '.bringyourai', 'run'), { recursive: true });
    writeFileSync(keyGoneFile(d.home, 'ai12'), 'x');
    d.spawn = (() => { throw new Error('no shell in tests'); }) as never;
    const { goBackground } = await import('../src/background.js');
    await goBackground(d, 'ai12', 'npx', []);
    expect(existsSync(keyGoneFile(d.home, 'ai12'))).toBe(false);
  });

  it('inside Codex\'s sandbox it starts nothing and says how to run the line instead', async () => {
    const { goBackground } = await import('../src/background.js');
    const d = fakeDeps({ platform: 'win32' });
    d.env.CODEX_SANDBOX_NETWORK_DISABLED = '1';
    d.spawn = (() => { throw new Error('must not launch'); }) as never;
    expect(await goBackground(d, 'ai14', 'npx', [])).toBe(1);
    expect(d.said.join('')).toMatch(/inside its sandbox.*full access.*PowerShell/);
    expect(existsSync(runFile(d.home, 'ai14'))).toBe(false);
  });

  it('pasted into an AI\'s chat, a background start that fails stops with advice instead of running in the chat\'s command', async () => {
    const { goBackground } = await import('../src/background.js');
    const d = fakeDeps({ platform: 'linux' });
    d.env.CODEX_THREAD_ID = 't1';
    d.spawn = (() => { throw new Error('blocked'); }) as never;
    expect(await goBackground(d, 'ai15', 'npx', [])).toBe(1);
    expect(d.said.join('')).toMatch(/from inside this chat.*PowerShell \(Windows\) or Terminal/);
    const plain = fakeDeps({ platform: 'linux' });
    plain.spawn = (() => { throw new Error('blocked'); }) as never;
    expect(await goBackground(plain, 'ai16', 'npx', [])).toBeNull();
  });

  it('a second runner for the same AI leaves the first alone', async () => {
    const d = fakeDeps();
    installBackground(d, 'ai5', 'npx', []);
    writeFileSync(pidFile(d.home, 'ai5'), `${process.pid}\n`);
    expect(await runRunner(['--name', 'ai5'], d)).toBe(0);
    expect(d.said.join('')).toContain('already running');
  });

  it('stop ends the runner and takes it off log-in; start puts it back', async () => {
    const d = fakeDeps();
    installBackground(d, 'ai6', 'npx', []);
    const victim = spawn(process.execPath, ['-e', 'setTimeout(()=>{}, 60000)'], { stdio: 'ignore' });
    await new Promise(r => victim.once('spawn', r));
    writeFileSync(pidFile(d.home, 'ai6'), `${victim.pid}\n`);
    const gone = new Promise(r => victim.once('exit', r));
    expect(runStop(['--name', 'ai6'], d)).toBe(0);
    await gone;
    expect(existsSync(autostartFile(d, 'ai6')!)).toBe(false);
    expect(d.said.join('')).toContain('stopped "ai6"');
    // start re-adds the log-in entry, then launches (here the fake start line fails fast, which start reports).
    d.spawn = (() => { throw new Error('no shell in tests'); }) as never;
    expect(await runStart(['--name', 'ai6'], d)).toBe(1);
    expect(existsSync(autostartFile(d, 'ai6')!)).toBe(true);
    runStatus(d);
    expect(d.said.join('')).toContain('stopped  ai6');
  });

  it('leaves log-in alone when the owner says no, keeps that choice on start, and autostart on|off changes it', async () => {
    const d = fakeDeps();
    const got = installBackground(d, 'ai9', 'npx', [], undefined, false);
    expect(got.autostart).toBeNull();
    expect(existsSync(autostartFile(d, 'ai9')!)).toBe(false);
    expect(JSON.parse(readFileSync(runFile(d.home, 'ai9'), 'utf8')).autostart).toBe(false);
    d.spawn = (() => { throw new Error('no shell in tests'); }) as never;
    await runStart(['--name', 'ai9'], d);
    expect(existsSync(autostartFile(d, 'ai9')!)).toBe(false);
    runStatus(d);
    expect(d.said.join('')).toContain('manual start');
    expect(runAutostart(['on', '--name', 'ai9'], d)).toBe(0);
    expect(existsSync(autostartFile(d, 'ai9')!)).toBe(true);
    expect(runAutostart(['off', '--name', 'ai9'], d)).toBe(0);
    expect(existsSync(autostartFile(d, 'ai9')!)).toBe(false);
    expect(JSON.parse(readFileSync(runFile(d.home, 'ai9'), 'utf8')).argv).toEqual([]);
    expect(runAutostart(['maybe', '--name', 'ai9'], d)).not.toBe(0);
  });

  it('launches the real runner hidden and detached (end to end, Linux)', async () => {
    if (process.platform === 'win32') return;
    const d = fakeDeps({ sleep: ms => new Promise(r => setTimeout(r, ms)), pid: process.pid });
    // A stand-in bridge: `run` writes the pid file like the real runner, then waits to be stopped.
    const bridge = join(d.home, 'bridge.mjs');
    writeFileSync(bridge, `import {writeFileSync} from 'node:fs'; writeFileSync(${JSON.stringify(pidFile(d.home, 'ai7'))}, process.pid+'\\n'); process.on('SIGTERM',()=>process.exit(0)); setInterval(()=>{}, 1000);\n`);
    installBackground(d, 'ai7', `${process.execPath} ${bridge}`, []);
    expect(await launchHidden(d, 'ai7', 10_000)).toBe(true);
    const pid = Number(readFileSync(pidFile(d.home, 'ai7'), 'utf8'));
    expect(pid).not.toBe(process.pid);
    expect(runStop(['--name', 'ai7'], d)).toBe(0);
  });
});

describe('connect hands every runtime to the background runner', () => {
  const base = (bg: BackgroundDeps) => ({
    platform: 'linux' as const, home: bg.home, spawn, spawnSync: (() => ({ status: 0 })) as never,
    out: bg.out, err: bg.err, background: bg,
  });
  it('a Codex line saves a relay argv with the key, launches hidden, and hands the window back', async () => {
    const bg = fakeDeps();
    const launched: string[][] = [];
    bg.spawn = ((cmd: string, argv: string[]) => {
      launched.push([cmd, ...argv]);
      // The hidden runner comes up: its pid file names a live process.
      writeFileSync(pidFile(bg.home, 'byai-r-moe-codex'), `${process.pid}\n`);
      return { on() { return this; }, unref() {} };
    }) as never;
    const ok = (() => ({ status: 0, stdout: '' })) as never;
    const code = await runConnect(['--url', 'https://bringyourai.tech', '--token', 'tok_abcdefghijklmnop', '--runtime', 'codex', '--name', 'byai-r-moe-codex', '--sandbox', 'read-only'],
      { ...base(bg), spawnSync: ok }, undefined, { command: { platform: 'linux', env: {}, spawn, spawnSync: ok, tmpdir } });
    expect(code).toBe(0);
    const argv = JSON.parse(readFileSync(runFile(bg.home, 'byai-r-moe-codex'), 'utf8')).argv as string[];
    expect(argv.slice(0, 2)).toEqual(['connect', '--url']);
    expect(argv).toContain('tok_abcdefghijklmnop');
    expect(argv).toContain('--no-launcher');
    expect(argv).toEqual(expect.arrayContaining(['--runtime', 'codex', '--sandbox', 'read-only']));
    expect(launched[0]).toEqual(['/bin/sh', startScript(bg.home, 'byai-r-moe-codex', 'linux')]);
    expect(bg.said.join('')).toContain('You can close this window');
  });

  it('a Claude Code line hands `listen` to the runner', async () => {
    const bg = fakeDeps();
    bg.spawn = (() => { writeFileSync(pidFile(bg.home, 'byai-r-moe-claude'), `${process.pid}\n`); return { on() { return this; }, unref() {} }; }) as never;
    const code = await runConnect(['--url', 'https://bringyourai.tech', '--token', 'tok_abcdefghijklmnop', '--name', 'byai-r-moe-claude', '--work'],
      { ...base(bg), spawnSync: (() => ({ status: 0, stdout: '' })) as never, cwd: () => bg.home });
    expect(code).toBe(0);
    expect(JSON.parse(readFileSync(runFile(bg.home, 'byai-r-moe-claude'), 'utf8')).argv).toEqual(['listen', '--name', 'byai-r-moe-claude', '--work']);
  });
});

describe('when the hidden runner cannot start', () => {
  it('connect falls back to the window and leaves no log-in entry behind', async () => {
    const { goBackground } = await import('../src/background.js');
    const bg = fakeDeps();
    bg.spawn = (() => { throw new Error('no wscript here'); }) as never;
    expect(await goBackground(bg, 'ai8', 'npx', ['rooms', '--name', 'ai8'])).toBeNull();
    expect(existsSync(autostartFile(bg, 'ai8')!)).toBe(false);
    expect(bg.said.join('')).toContain('runs in this window instead');
  });
});

describe('self-update while running', () => {
  it('restarts a quiet AI once the site serves a newer bridge, and never passes the hand-over marker down', async () => {
    const { childEnv, UPDATE_CHECK_MS } = await import('../src/background.js');
    const d = fakeDeps();
    const child = join(d.home, 'ai.mjs');
    // First run stays up quietly (a room seat waiting for messages); the second exits 2 so the test ends.
    writeFileSync(child, "import {readFileSync,writeFileSync} from 'node:fs'; const f=process.argv[2]; let n=0; try{n=+readFileSync(f,'utf8')}catch{} writeFileSync(f,String(n+1)); console.log('run '+(n+1)+' marker='+(process.env.BYAI_BRIDGE_UPDATED??'none')); if(n>=1) process.exit(2); setTimeout(()=>{}, 120000);\n");
    d.script = child;
    d.env.BYAI_BRIDGE_UPDATED = '1';
    let clock = 1_000_000;
    d.now = () => clock;
    d.sleep = async () => { clock += 60_000; await new Promise(r => setTimeout(r, 20)); };
    // The site serves v85 when the AI starts, and v86 from the next check on.
    let asked = 0;
    d.fetch = (async () => new Response(`/downloads/bringyourai-bridge.tgz?v=${asked++ === 0 ? 85 : 86}`)) as never;
    installBackground(d, 'ai20', 'npx', [join(d.home, 'count'), '--url', 'https://x.test']);
    expect(await runRunner(['--name', 'ai20'], d)).toBe(2);
    const log = readFileSync(logFile(d.home, 'ai20'), 'utf8');
    expect(log).toContain('a newer bridge (v86) is out');
    expect(log).toContain('run 2 marker=none');
    expect(log).toContain('run 1 marker=none');
    expect(UPDATE_CHECK_MS).toBe(600_000);
    expect(childEnv({ A: '1', BYAI_BRIDGE_UPDATED: '1' }, { B: '2' })).toEqual({ A: '1', B: '2' });
  }, 20_000);

  it('does not restart an AI that is busy (its log keeps growing), and never checks without a site to ask', async () => {
    const d = fakeDeps();
    const child = join(d.home, 'busy.mjs');
    writeFileSync(child, "let i=0; const t=setInterval(()=>{console.log('step '+(++i)); if(i>40){clearInterval(t); process.exit(2);}}, 15);\n");
    d.script = child;
    let clock = 1_000_000;
    d.now = () => clock;
    d.sleep = async () => { clock += 60_000; await new Promise(r => setTimeout(r, 20)); };
    let served = 85;
    d.fetch = (async () => new Response(`/downloads/bringyourai-bridge.tgz?v=${served++}`)) as never;
    installBackground(d, 'ai21', 'npx', ['connect', '--url', 'https://x.test']);
    expect(await runRunner(['--name', 'ai21'], d)).toBe(2);
    expect(readFileSync(logFile(d.home, 'ai21'), 'utf8')).not.toContain('a newer bridge');
  }, 20_000);
});

describe('busy markers', () => {
  it('a relay holds a busy file only while answering, and a dead process\'s file does not count', async () => {
    const { markBusy, anyBusy, BUSY_ENV } = await import('../src/busy.js');
    const dir = join(mkdtempSync(join(tmpdir(), 'byai-busy-')), 'busy', 'ai');
    const env = { [BUSY_ENV]: dir };
    markBusy(true, env, 4242);
    expect(anyBusy(dir, pid => pid === 4242)).toBe(true);
    expect(anyBusy(dir, () => false)).toBe(false);
    expect(existsSync(join(dir, '4242'))).toBe(false);
    markBusy(true, env, 4243); markBusy(false, env, 4243);
    expect(anyBusy(dir, () => true)).toBe(false);
    markBusy(true, {}, 1);
    expect(existsSync(join(dir, '1'))).toBe(false);
  });

  it('the runner waits while an answer is in flight even when the log is quiet', async () => {
    const { BUSY_ENV } = await import('../src/busy.js');
    const d = fakeDeps();
    const child = join(d.home, 'quiet-busy.mjs');
    // Holds a busy marker for its whole (quiet) life, then exits 2. The marker is named for a process that outlives the
    // child (the test runner), so the answer still reads as in flight right up to the exit and the test cannot race it.
    writeFileSync(child, `import {mkdirSync,writeFileSync} from 'node:fs'; const dir=process.env.${BUSY_ENV}; mkdirSync(dir,{recursive:true}); writeFileSync(dir+'/'+process.ppid,'1'); setTimeout(()=>process.exit(2), 1500);\n`);
    d.script = child;
    let clock = 1_000_000;
    d.now = () => clock;
    d.sleep = async () => { clock += 60_000; await new Promise(r => setTimeout(r, 20)); };
    // v86 shows up only once the answer is under way, so the test never races the child's start.
    const busyDir = join(d.home, '.bringyourai', 'busy', 'ai22');
    const answering = () => { try { return readdirSync(busyDir).length > 0; } catch { return false; } };
    d.fetch = (async () => new Response(`/downloads/bringyourai-bridge.tgz?v=${answering() ? 86 : 85}`)) as never;
    installBackground(d, 'ai22', 'npx', ['--url', 'https://x.test']);
    expect(await runRunner(['--name', 'ai22'], d)).toBe(2);
    expect(readFileSync(logFile(d.home, 'ai22'), 'utf8')).not.toContain('a newer bridge');
  }, 20_000);
});

describe('lowerPriority', () => {
  it('runs a background AI below normal priority so its children inherit it', () => {
    const seen: number[] = [];
    expect(lowerPriority({ env: {}, setPriority: p => { seen.push(p); } })).toBe(true);
    expect(seen).toEqual([10]); // os.constants.priority.PRIORITY_BELOW_NORMAL
  });
  it('leaves priority alone when the person opts out, or when it cannot be changed', () => {
    const seen: number[] = [];
    expect(lowerPriority({ env: { BYAI_PRIORITY: 'Normal' }, setPriority: p => { seen.push(p); } })).toBe(false);
    expect(lowerPriority({ env: {}, setPriority: () => { throw new Error('EACCES'); } })).toBe(false);
    expect(lowerPriority({ env: {} })).toBe(false);
    expect(seen).toEqual([]);
  });
});
