import { expect, it, vi } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { installBackground, pidFile, runStop, runningPid, type BackgroundDeps } from '../src/background.js';

// Bug sweep 2026-11-22, finding 6: on Windows a stale runner pid file naming a reused pid is not trusted.
function deps(image: (pid: number) => string) {
  const home = mkdtempSync(join(tmpdir(), 'byai-sweep-'));
  const calls: string[][] = [];
  const d: BackgroundDeps = { platform: 'win32', home, env: { APPDATA: join(home, 'AppData') }, spawn: vi.fn() as never,
    spawnSync: ((cmd: string, args: string[]) => {
      calls.push([cmd, ...args]);
      if (cmd === 'tasklist') { const pid = Number(/PID eq (\d+)/.exec(args[1]!)?.[1]); return { status: 0, stdout: `"${image(pid)}","${pid}","Console","1","12,345 K"\r\n` }; }
      return { status: 0 };
    }) as never,
    out: () => {}, err: () => {}, now: Date.now, sleep: async () => {}, kill: (p, s) => process.kill(p, s),
    pid: 424242, execPath: process.execPath, script: '', onSignal: () => {}, followMs: 0 };
  installBackground(d, 'eai', 'npx', ['listen', '--name', 'eai']);
  return { d, calls, home };
}

it('a live pid that is not a Node process is not the runner: Stop never taskkills it', () => {
  const innocent = spawn('sleep', ['30']); // the old runner's pid, reused by an unrelated program after a reboot
  try {
    const { d, calls, home } = deps(() => 'chrome.exe');
    writeFileSync(pidFile(home, 'eai'), `${innocent.pid}\n`);
    expect(runningPid(d, 'eai')).toBeNull();
    runStop(['--name', 'eai'], d);
    expect(calls.filter(c => c[0] === 'taskkill')).toEqual([]);
  } finally { innocent.kill(); }
});

it('a live node.exe pid is still the runner', () => {
  const runner = spawn('sleep', ['30']);
  try {
    const { d, calls, home } = deps(() => 'node.exe');
    writeFileSync(pidFile(home, 'eai'), `${runner.pid}\n`);
    expect(runningPid(d, 'eai')).toBe(runner.pid);
    runStop(['--name', 'eai'], d);
    expect(calls).toContainEqual(['taskkill', '/pid', String(runner.pid), '/T', '/F']);
  } finally { runner.kill(); }
});
