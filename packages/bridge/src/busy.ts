import { mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * "This AI is answering right now", for the background runner's self-update (background.ts): it restarts an AI onto a
 * newer bridge only when no answer is in flight. A relayed CLI's progress goes to the room, not to the runner's log,
 * so a quiet log alone could not tell a silent long run from an idle AI. The runner names a folder in BYAI_BUSY_DIR;
 * a relay holds a file named by its pid there while any answer runs. Without that variable, nothing is written.
 */
export const BUSY_ENV = 'BYAI_BUSY_DIR';

export function markBusy(on: boolean, env: NodeJS.ProcessEnv = process.env, pid: number = process.pid): void {
  const dir = env[BUSY_ENV];
  if (!dir) return;
  const file = join(dir, String(pid));
  try {
    if (on) { mkdirSync(dir, { recursive: true, mode: 0o700 }); writeFileSync(file, `${Date.now()}\n`, { mode: 0o600 }); }
    else rmSync(file, { force: true });
  } catch { /* best effort: the log check still applies */ }
}

/** True while a live process in `dir` holds a busy file (a crashed one's file is ignored and cleared). */
export function anyBusy(dir: string, alive: (pid: number) => boolean): boolean {
  let names: string[] = [];
  try { names = readdirSync(dir); } catch { return false; }
  let busy = false;
  for (const n of names) {
    const pid = Number(n);
    if (!/^\d{1,10}$/.test(n) || !pid) continue;
    let live = false;
    try { live = alive(pid); } catch { live = false; }
    // A file older than a day outlived any answer's time limit: its process is gone, or was reused.
    try { if (Date.now() - statSync(join(dir, n)).mtimeMs > 24 * 3_600_000) live = false; } catch { continue; }
    if (live) busy = true;
    else try { rmSync(join(dir, n), { force: true }); } catch { /* gone */ }
  }
  return busy;
}
