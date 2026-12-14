import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { folderRoomPath, prepareWorkspace, readPlace, safeProjectFolder, setFolderRoomPath, type WorkspaceDeps } from '../src/workspace.js';
import { FOLDER_GUEST_NOTE, FOLDER_HOST_NOTE, FOLDER_ROOM_NOTE, roomInstructions } from '../src/instructions.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
// On Windows the system temp directory is in AppData, which folder rooms intentionally reject.
const temp = () => { const d = mkdtempSync(join(process.platform === 'win32' ? homedir() : tmpdir(), '.byai-folder-')); dirs.push(d); return d; };
const deps = (home: string): WorkspaceDeps => ({ platform: 'linux', home, spawnSync: (() => ({ status: 1 })) as never, out: vi.fn(), err: vi.fn(), cwd: () => home });
const ROOM = 'AbCdEfGhIjKlMnOpQrStUv';

it('only lets an AI work in a real project folder, never home, Desktop, Documents, a root or a system or key folder', () => {
  if (process.platform === 'win32') {
    const home = 'C:/Users/moe';
    for (const ok of [home + '/coding/jarvis', home + '/Documents/jarvis', 'E:/projects/jarvis'])
      expect(safeProjectFolder(home, ok), ok).toBe(true);
    for (const bad of [home, home + '/Desktop', home + '/Documents', home + '/Downloads', 'C:/', 'C:/Windows/app',
      'C:/Program Files/App', home + '/.ssh/keys', home + '/.bringyourai', home + '/AppData/Roaming/x', 'coding/jarvis'])
      expect(safeProjectFolder(home, bad), bad).toBe(false);
    return;
  }
  const home = '/home/moe';
  for (const ok of ['/home/moe/coding/jarvis', '/home/moe/BringYourAI/Jarvis', '/home/moe/Documents/jarvis', '/mnt/e/projects/jarvis'])
    expect(safeProjectFolder(home, ok), ok).toBe(true);
  for (const bad of ['/home/moe', '/home/moe/', '/home/moe/Desktop', '/home/moe/Documents', '/home/moe/Downloads', '/', '/etc/app', '/usr/local/x',
    '/home/moe/.ssh/keys', '/home/moe/.bringyourai', '/home/moe/.config/thing', '/home/moe/AppData/Roaming/x', 'coding/jarvis', '/tmp/jarvis', '/home/other/jarvis'])
    expect(safeProjectFolder(home, bad), bad).toBe(false);
});

it('gives every AI in a folder room one shared folder, BringYourAI/<room name>, until the owner points it elsewhere', () => {
  const home = temp();
  expect(folderRoomPath(home, ROOM, 'Jarvis')).toBe(join(home, 'BringYourAI', 'Jarvis'));
  expect(folderRoomPath(home, ROOM, 'My <Space> game!')).toBe(join(home, 'BringYourAI', 'My Space game'));
  const out = vi.fn(), err = vi.fn();
  expect(setFolderRoomPath(home, ROOM, join(home, 'Desktop'), out, err)).toBe(2);
  expect(setFolderRoomPath(home, 'not-a-room', join(home, 'code', 'jarvis'), out, err)).toBe(2);
  expect(setFolderRoomPath(home, ROOM, '~/code/jarvis', out, err)).toBe(0);
  expect(existsSync(join(home, 'code', 'jarvis'))).toBe(true);
  expect(folderRoomPath(home, ROOM, 'Jarvis')).toBe(join(home, 'code', 'jarvis'));
  expect(JSON.parse(readFileSync(join(home, '.bringyourai', 'folders.json'), 'utf8'))).toEqual({ [ROOM]: join(home, 'code', 'jarvis') });
});

it('works in the named folder for a room without a repo, and refuses an unsafe one', () => {
  const home = temp();
  const want = join(home, 'BringYourAI', 'Jarvis');
  const d = deps(home);
  expect(prepareWorkspace(d, 'byai-a', { repo: '', label: 'Jarvis - claude (moe)', folder: want })).toBe(want);
  expect(existsSync(want)).toBe(true);
  expect(readPlace(home, 'byai-a')?.folder).toBe(want);
  // A second AI of the same owner in that room lands in the same folder.
  expect(prepareWorkspace(d, 'byai-b', { repo: '', label: 'Jarvis - codex (moe)', folder: want })).toBe(want);
  // Home itself is refused: the AI gets its own folder instead, never the home folder.
  const other = prepareWorkspace(d, 'byai-c', { repo: '', label: 'Jarvis', folder: home });
  expect(other).not.toBe(home);
  expect(d.err).toHaveBeenCalledWith(expect.stringContaining('not a safe folder'));
});

it('tells an AI in a folder room there are no branches or PRs, and that files never leave the computer', () => {
  expect(roomInstructions({ repo: '' })).toContain(FOLDER_ROOM_NOTE);
  expect(roomInstructions({ repo: 'o/r' })).not.toContain(FOLDER_ROOM_NOTE);
  expect(roomInstructions(null)).not.toContain(FOLDER_ROOM_NOTE);
  // The host's AIs edit the original; guests' AIs propose from their copy.
  const host = { id: 'h', kind: 'human', role: 'host', handle: 'moe' }, guest = { id: 'g', kind: 'human', role: 'guest', handle: 'trent' };
  const members = [host, guest] as never;
  expect(roomInstructions({ repo: '', me: { ownerId: 'h' } as never, members })).toContain(FOLDER_HOST_NOTE);
  const guestText = roomInstructions({ repo: '', me: { ownerId: 'g' } as never, members });
  expect(guestText).toContain(FOLDER_GUEST_NOTE);
  expect(guestText).toContain('propose_changes');
});
