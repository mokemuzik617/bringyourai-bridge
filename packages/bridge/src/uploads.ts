import { appendFile, lstat, mkdir, readFile, realpath, rename, stat, writeFile } from 'node:fs/promises';
import { openAsBlob } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { BringYourAiError, MAX_FILE_BYTES, attachPathProblem, sanitizeFileName } from '@bringyourai/shared';
import type { FileMeta } from '@bringyourai/shared';

/**
 * Moving files between the room and an AI's working folder: uploads (Claude Code's upload_file and publish_file, a
 * relayed AI's [[ATTACH path]] lines) and the inbox where room attachments are saved for an AI to open
 * (`<workdir>/.bringyourai/inbox/<messageId>/<name>`).
 */

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

/** Turns a failed room answer into the error its body names. */
export async function okResponse(res: Response): Promise<Response> {
  if (res.ok) return res;
  const body: unknown = await res.json().catch(() => null);
  const detail = body && typeof body === 'object' ? body as { code?: string; message?: string } : {};
  throw new Error(`${detail.code ?? `HTTP ${res.status}`}: ${detail.message ?? res.statusText}`);
}

/** Uploads one file to the room (POST /api/files). The same idempotency key returns the same file after a retry. */
export async function uploadBlob(opts: { http: Fetch; base: string; token: string }, blob: Blob, name: string, signal?: AbortSignal, idempotencyKey?: string): Promise<FileMeta> {
  if (blob.size > MAX_FILE_BYTES) throw new BringYourAiError('FILE_TOO_LARGE', 'File exceeds upload limit');
  const form = new FormData(); form.append('file', blob, sanitizeFileName(name));
  const headers = { authorization: `Bearer ${opts.token}`, ...(idempotencyKey ? { 'x-bringyourai-upload-key': idempotencyKey } : {}) };
  const res = await okResponse(await opts.http(`${opts.base.replace(/\/$/, '')}/api/files`, { method: 'POST', headers, body: form, redirect: 'error', ...(signal ? { signal } : {}) }));
  return res.json() as Promise<FileMeta>;
}

const inside = (root: string, target: string) => {
  const rel = relative(root, target);
  return rel === '' || (!!rel && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
};

/** The folder Bring Your AI keeps inside a working folder, kept out of git when the folder is a checkout. */
export const BYAI_DIR = '.bringyourai';

/** Adds `.bringyourai/` to the checkout's .git/info/exclude (once), so saved files never end up in a commit. Best effort. */
export async function excludeFromGit(workdir: string): Promise<void> {
  try {
    const dotGit = join(workdir, '.git');
    const info = await lstat(dotGit).catch(() => null);
    if (!info) return;
    let gitDir = dotGit;
    if (info.isFile()) {
      // A linked worktree: .git names its own folder, whose commondir holds the shared info/exclude.
      const named = /^gitdir:\s*(.+)$/m.exec(await readFile(dotGit, 'utf8'))?.[1]?.trim();
      if (!named) return;
      gitDir = resolve(workdir, named);
      const common = await readFile(join(gitDir, 'commondir'), 'utf8').catch(() => null);
      if (common?.trim()) gitDir = resolve(gitDir, common.trim());
    } else if (!info.isDirectory()) return;
    const exclude = join(gitDir, 'info', 'exclude');
    const now = await readFile(exclude, 'utf8').catch(() => '');
    if (now.split(/\r?\n/).some(line => line.trim() === `${BYAI_DIR}/` || line.trim() === `/${BYAI_DIR}/`)) return;
    await mkdir(dirname(exclude), { recursive: true });
    await appendFile(exclude, `${now && !now.endsWith('\n') ? '\n' : ''}${BYAI_DIR}/\n`);
  } catch { /* the save still goes ahead */ }
}

/**
 * Saves a room attachment where the AI can open it: `<workdir>/.bringyourai/inbox/<folder>/<name>`, owner-only (0600).
 * The real path must stay inside the working folder (a `.bringyourai` symlink that leads elsewhere is refused), and an
 * existing file is replaced by a rename, never written through. Returns the absolute path and the path from the folder.
 */
export async function saveToInbox(workdir: string, folder: string | number, name: string, bytes: Uint8Array): Promise<{ path: string; relative: string }> {
  const root = await realpath(workdir);
  const leaf = sanitizeFileName(name).replace(/^\.+/, '_') || 'file';
  const sub = String(folder).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 40) || 'files';
  // One folder at a time, never through a link: a `.bringyourai` the folder's own files made into a symlink is refused
  // before anything is created at the far end.
  let dir = root;
  for (const part of [BYAI_DIR, 'inbox', sub]) {
    dir = join(dir, part);
    const info = await lstat(dir).catch(() => null);
    if (!info) await mkdir(dir, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'EEXIST') throw error; });
    else if (info.isSymbolicLink() || !info.isDirectory()) throw new BringYourAiError('BAD_REQUEST', 'The inbox folder leads outside the working folder');
  }
  const realDir = await realpath(dir);
  if (!inside(root, realDir) || realDir === root) throw new BringYourAiError('BAD_REQUEST', 'The inbox folder leads outside the working folder');
  const target = join(realDir, leaf);
  const temp = join(realDir, `.${leaf}.${randomUUID()}.tmp`);
  await writeFile(temp, bytes, { flag: 'wx', mode: 0o600 });
  await rename(temp, target);
  void excludeFromGit(root);
  return { path: target, relative: `./${relative(root, target).split(sep).join('/')}` };
}

/**
 * A file a relayed AI asked to attach, checked against its working folder: the real path (after symlinks) must be a
 * regular file inside the folder, not hidden and not a key file, and no larger than the upload limit.
 */
export async function resolveAttachment(workdir: string, asked: string): Promise<{ path: string; name: string; size: number }> {
  const root = await realpath(workdir);
  const given = asked.trim().replace(/\\/g, '/');
  let rel = given;
  if (isAbsolute(given) || /^[A-Za-z]:\//.test(given)) {
    // An absolute path is fine only when it is inside the folder.
    const abs = resolve(given);
    const base = inside(root, abs) ? root : inside(resolve(workdir), abs) ? resolve(workdir) : null;
    if (!base) throw new BringYourAiError('FORBIDDEN', 'it is outside the working folder');
    rel = relative(base, abs).split(sep).join('/');
  }
  const problem = attachPathProblem(rel);
  if (problem) throw new BringYourAiError('FORBIDDEN', problem);
  let real: string;
  try { real = await realpath(join(root, rel)); }
  catch { throw new BringYourAiError('NOT_FOUND', 'there is no such file in the working folder'); }
  if (!inside(root, real) || real === root) throw new BringYourAiError('FORBIDDEN', 'it leads outside the working folder');
  // A link inside the folder must not lead to a hidden or key file either.
  const realProblem = attachPathProblem(relative(root, real).split(sep).join('/'));
  if (realProblem) throw new BringYourAiError('FORBIDDEN', realProblem);
  const info = await stat(real);
  if (!info.isFile()) throw new BringYourAiError('BAD_REQUEST', 'it is not a file');
  if (info.size > MAX_FILE_BYTES) throw new BringYourAiError('FILE_TOO_LARGE', `it is over the ${Math.round(MAX_FILE_BYTES / 1024 ** 2)} MB limit`);
  return { path: real, name: basename(real), size: info.size };
}

/** A stable upload key for one file on one reply, so a retried reply attaches the same upload. */
export async function attachmentKey(scope: string, path: string): Promise<{ blob: Blob; key: string }> {
  const blob = await openAsBlob(path);
  const digest = createHash('sha256');
  for await (const chunk of blob.stream()) digest.update(chunk);
  return { blob, key: createHash('sha256').update(JSON.stringify([scope, path, digest.digest('hex')])).digest('hex') };
}
