import { createHash, randomBytes } from 'node:crypto';
import { lstat, mkdir, readdir, readFile, rename, rm, writeFile, copyFile } from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';
import {
  FOLDER_LIMITS, folderPathProblem, isRiskyPath, isSha, proposalCanonical, secretIn,
  type FolderChange, type FolderFiles, type FolderPreview, type FolderProposal, type FolderStatus,
} from '@bringyourai/shared';

/**
 * A folder room's shared folder, on this computer (see @bringyourai/shared folder.ts for the rules).
 *
 * The host's computer holds the original. It lists the folder only when the host asks (names and sizes, never
 * contents), uploads only the list the host approved, keeps those same files in sync as the host's AIs edit them,
 * and writes an approved proposal only after checking nothing changed underneath it, with a backup first.
 * Everyone else's computer keeps its own copy: it downloads new versions without overwriting local edits, and its
 * AI sends its edits back as a proposal. Nothing here ever runs a file.
 */
export interface FolderApi {
  json<T>(method: string, path: string, body?: unknown): Promise<T>;
  put(sha: string, data: Buffer): Promise<void>;
  blob(sha: string): Promise<Buffer>;
}
interface Version { n: number; at: number; by: string; files: FolderFiles }
/** What this computer last knew: the version its folder matched, and a hash cache by path. */
export interface FolderState { n: number; files: FolderFiles; cache: Record<string, { mtimeMs: number; size: number; sha: string }>; conflicts?: string[]; held?: string[] }
type Log = (line: string) => void;

export function folderApi(origin: string, token: string, http: typeof fetch = fetch): FolderApi {
  const base = `${origin.replace(/\/$/, '')}/api/folder`;
  const auth = { authorization: `Bearer ${token}` };
  const check = async (res: Response) => {
    if (res.ok) return res;
    const body = await res.json().catch(() => null) as { code?: string; message?: string } | null;
    throw Object.assign(new Error(`${body?.code ?? `HTTP ${res.status}`}: ${body?.message ?? res.statusText}`), { status: res.status });
  };
  return {
    async json<T>(method: string, path: string, body?: unknown) {
      const res = await check(await http(`${base}${path}`, { method, headers: { ...auth, ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }));
      return await res.json() as T;
    },
    async put(sha, data) { await check(await http(`${base}/blobs/${sha}`, { method: 'PUT', headers: { ...auth, 'content-type': 'application/octet-stream' }, body: data })); },
    async blob(sha) {
      const data = Buffer.from(await (await check(await http(`${base}/blobs/${sha}`, { headers: auth }))).arrayBuffer());
      if (shaOf(data) !== sha) throw new Error('A downloaded file did not match its id');
      return data;
    },
  };
}

const shaOf = (data: Buffer | Uint8Array) => createHash('sha256').update(data).digest('hex');
export const folderStateKey = (origin: string, root: string) => createHash('sha256').update(`${origin}|${root}`).digest('hex').slice(0, 20);
export const folderStatePath = (home: string, key: string) => join(home, '.bringyourai', 'shared', `${key}.json`);
export async function loadState(path: string): Promise<FolderState> {
  try {
    const s = JSON.parse(await readFile(path, 'utf8')) as Partial<FolderState>;
    if (Number.isSafeInteger(s.n) && s.files && typeof s.files === 'object') return { n: s.n!, files: s.files, cache: s.cache ?? {}, ...(s.conflicts ? { conflicts: s.conflicts } : {}), ...(s.held ? { held: s.held } : {}) };
  } catch { /* first run */ }
  return { n: 0, files: {}, cache: {} };
}
export async function saveState(path: string, state: FolderState): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.${randomBytes(4).toString('hex')}.tmp`;
  await writeFile(tmp, JSON.stringify(state), { mode: 0o600 });
  await rename(tmp, path);
}

const rel = (root: string, abs: string) => relative(root, abs).split(sep).join('/');

/**
 * Lists what may be shared: plain files only (links and shortcuts are skipped), never key or tool folders, nothing
 * over the size caps, and no text file that looks like it holds a key. Contents are read here, on this computer, to
 * look for keys; only names and sizes leave it.
 */
export async function scanFolder(root: string): Promise<{ files: { path: string; size: number }[]; left: { path: string; reason: string }[] }> {
  const files: { path: string; size: number }[] = [], left: { path: string; reason: string }[] = [];
  let bytes = 0;
  const walk = async (dir: string, depth: number): Promise<void> => {
    let entries;
    try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
    entries.sort((a, b) => a.name < b.name ? -1 : 1);
    for (const e of entries) {
      const abs = join(dir, e.name), path = rel(root, abs);
      if (e.isSymbolicLink()) { left.push({ path, reason: 'a link or shortcut' }); continue; }
      if (e.isDirectory()) {
        const problem = folderPathProblem(`${path}/x`);
        if (problem) { left.push({ path: `${path}/`, reason: problem }); continue; }
        if (depth >= 20) { left.push({ path: `${path}/`, reason: 'too deep' }); continue; }
        await walk(abs, depth + 1); continue;
      }
      if (!e.isFile()) continue;
      const problem = folderPathProblem(path);
      if (problem) { left.push({ path, reason: problem }); continue; }
      const info = await lstat(abs).catch(() => null);
      if (!info?.isFile()) continue;
      if (info.size > FOLDER_LIMITS.fileBytes) { left.push({ path, reason: `over ${FOLDER_LIMITS.fileBytes / 1024 ** 2} MB` }); continue; }
      if (files.length >= FOLDER_LIMITS.files || bytes + info.size > FOLDER_LIMITS.totalBytes) { left.push({ path, reason: 'the folder is over the size cap' }); continue; }
      const secret = secretIn(await readFile(abs).catch(() => Buffer.alloc(0)));
      if (secret) { left.push({ path, reason: `looks like it holds ${secret}` }); continue; }
      files.push({ path, size: info.size }); bytes += info.size;
    }
  };
  await walk(root, 0);
  return { files, left: left.slice(0, 200) };
}

/** A file's sha on disk, or null when it is absent; throws when the path is a link or a folder. Cached by mtime and size. */
async function diskSha(root: string, path: string, state: FolderState): Promise<string | null> {
  await assertNoLinks(root, path);
  const abs = join(root, ...path.split('/'));
  const info = await lstat(abs).catch(() => null);
  if (!info) return null;
  if (!info.isFile()) throw new Error(`${path} is not a plain file`);
  const hit = state.cache[path];
  if (hit && hit.mtimeMs === info.mtimeMs && hit.size === info.size) return hit.sha;
  const sha = shaOf(await readFile(abs));
  state.cache[path] = { mtimeMs: info.mtimeMs, size: info.size, sha };
  return sha;
}
/** Refuses a path whose folders (inside the shared folder) include a link, so a write can never land outside it. */
async function assertNoLinks(root: string, path: string): Promise<void> {
  const problem = folderPathProblem(path);
  if (problem) throw new Error(`${path}: ${problem}`);
  const parts = path.split('/');
  let at = root;
  for (const p of parts) {
    at = join(at, p);
    const info = await lstat(at).catch(() => null);
    if (!info) return;
    if (info.isSymbolicLink()) throw new Error(`${path} goes through a link`);
  }
}
async function writeInside(root: string, path: string, data: Buffer): Promise<void> {
  await assertNoLinks(root, path);
  const abs = join(root, ...path.split('/'));
  await mkdir(dirname(abs), { recursive: true });
  await assertNoLinks(root, path);
  const tmp = `${abs}.byai-${randomBytes(4).toString('hex')}.tmp`;
  await writeFile(tmp, data);
  await rename(tmp, abs);
}
async function removeInside(root: string, path: string): Promise<void> {
  await assertNoLinks(root, path);
  await rm(join(root, ...path.split('/')), { force: true });
}
async function uploadMissing(api: FolderApi, contents: Map<string, Buffer>): Promise<void> {
  if (!contents.size) return;
  const { missing } = await api.json<{ missing: string[] }>('POST', '/missing', { shas: [...contents.keys()] });
  for (const sha of missing) await api.put(sha, contents.get(sha)!);
}
/** Reads a file to send: still shareable, a plain file, under the cap, and holding no key. Null when it may not go. */
async function readShareable(root: string, path: string): Promise<Buffer | null> {
  try { await assertNoLinks(root, path); } catch { return null; }
  const abs = join(root, ...path.split('/'));
  const info = await lstat(abs).catch(() => null);
  if (!info?.isFile() || info.size > FOLDER_LIMITS.fileBytes) return null;
  const data = await readFile(abs);
  return secretIn(data) ? null : data;
}

/** One pass on the host's computer: list when asked, upload an approved list, apply approved proposals, then sync edits. */
export async function hostTick(api: FolderApi, root: string, statePath: string, backups: string, log: Log): Promise<void> {
  const state = await loadState(statePath);
  const work = await api.json<{ list: boolean; share: FolderPreview | null; apply: FolderProposal[]; head: number }>('GET', '/work');
  if (work.list) {
    const found = await scanFolder(root);
    await api.json('POST', '/preview', found);
    log(`Listed ${found.files.length} files for the host to check (${found.left.length} left out). Nothing was sent yet.`);
  }
  if (work.share) {
    const files: FolderFiles = {}, contents = new Map<string, Buffer>();
    for (const f of work.share.files) {
      const data = await readShareable(root, f.path);
      if (!data) continue;
      const sha = shaOf(data);
      files[f.path] = { sha, size: data.length }; contents.set(sha, data);
    }
    await uploadMissing(api, contents);
    const made = await api.json<{ n: number }>('POST', '/versions', { preview: work.share.id, files });
    Object.assign(state, { n: made.n, files });
    log(`Shared ${Object.keys(files).length} files with the project (version ${made.n}).`);
  }
  for (const p of work.apply) await applyProposal(api, root, state, backups, p, log);
  if (!work.share && !work.apply.length && work.head > 0) await syncEdits(api, root, state, log);
  await saveState(statePath, state);
}

/** Writes one approved proposal into the original folder: only if each file is still what the proposal started from. */
async function applyProposal(api: FolderApi, root: string, state: FolderState, backups: string, summary: FolderProposal, log: Log): Promise<void> {
  const p = await api.json<FolderProposal>('GET', `/proposals/${summary.id}`);
  // The tap was for this exact digest; recompute it from the changes we are about to write.
  if (p.digest !== summary.digest || createHash('sha256').update(proposalCanonical(p.base, p.list)).digest('hex') !== p.digest) throw new Error(`Proposal ${p.id} does not match what the host approved`);
  const base = await api.json<Version>('GET', `/versions/${p.base}`).catch(() => null);
  const conflicts: string[] = [];
  for (const c of p.list) {
    let now: string | null;
    try { now = await diskSha(root, c.path, state); } catch { conflicts.push(c.path); continue; }
    // Already the proposed content counts as fine (a retry after a crash).
    if (now === c.sha) continue;
    if (!base || now !== (base.files[c.path]?.sha ?? null)) conflicts.push(c.path);
  }
  if (conflicts.length) {
    await api.json('POST', `/proposals/${p.id}/applied`, { digest: p.digest, conflicts });
    log(`Proposal ${p.id} was not applied: ${conflicts.length} files changed here since it was made.`);
    return;
  }
  const incoming = new Map<string, Buffer>();
  for (const c of p.list) if (c.sha && !incoming.has(c.sha)) incoming.set(c.sha, await api.blob(c.sha));
  // Backup first: every file this proposal touches, as it is now, in ~/.bringyourai/backups.
  const backup = join(backups, `${String(p.id).padStart(4, '0')}-${new Date().toISOString().replace(/[:.]/g, '-')}`);
  await mkdir(backup, { recursive: true, mode: 0o700 });
  const saved: string[] = [];
  for (const c of p.list) {
    const abs = join(root, ...c.path.split('/'));
    if (await lstat(abs).then(i => i.isFile(), () => false)) {
      const to = join(backup, ...c.path.split('/'));
      await mkdir(dirname(to), { recursive: true });
      await copyFile(abs, to); saved.push(c.path);
    }
  }
  await writeFile(join(backup, 'about.json'), JSON.stringify({ proposal: p.id, summary: p.summary, by: p.by, saved, changes: p.list }, null, 2));
  for (const c of p.list) {
    if (c.sha === null) await removeInside(root, c.path);
    else await writeInside(root, c.path, incoming.get(c.sha)!);
    delete state.cache[c.path];
  }
  const done = await api.json<{ status: string; appliedVersion?: number }>('POST', `/proposals/${p.id}/applied`, { digest: p.digest });
  if (done.appliedVersion) {
    const v = await api.json<Version>('GET', `/versions/${done.appliedVersion}`);
    Object.assign(state, { n: v.n, files: v.files });
  }
  log(`Applied proposal ${p.id} (${p.list.length} files). The old files are in ${backup}.`);
}

/** The host's AIs edit the original folder; files already shared follow along. New files wait for the host's tap. */
async function syncEdits(api: FolderApi, root: string, state: FolderState, log: Log): Promise<void> {
  if (!state.n || !Object.keys(state.files).length) {
    const head = await api.json<Version>('GET', '/versions/head').catch(() => null);
    if (!head) return;
    Object.assign(state, { n: head.n, files: head.files });
  }
  const next: FolderFiles = {}, contents = new Map<string, Buffer>();
  let changed = false;
  for (const [path, f] of Object.entries(state.files)) {
    let sha: string | null;
    try { sha = await diskSha(root, path, state); } catch { next[path] = f; continue; }
    if (sha === null) { changed = true; continue; }
    if (sha === f.sha) { next[path] = f; continue; }
    const data = await readShareable(root, path);
    // A file that now holds a key stays at its last shared version.
    if (!data || shaOf(data) !== sha) { next[path] = f; continue; }
    next[path] = { sha, size: data.length }; contents.set(sha, data); changed = true;
  }
  if (!changed) return;
  await uploadMissing(api, contents);
  const made = await api.json<{ n: number }>('POST', '/versions', { sync: true, files: next });
  Object.assign(state, { n: made.n, files: next });
  log(`Sent the project your latest edits (version ${made.n}).`);
}

/** Where a guest's computer parks runnable files from the room until its owner looks at them (see guestTick). */
export const heldPath = (statePath: string) => statePath.replace(/\.json$/, '') + '-held';

/**
 * One pass on a guest's computer: bring the room's latest version into this copy, file by file, without touching any
 * file edited here (those wait for a proposal). Returns the files that changed both here and in the room.
 *
 * Files that can run code on the next build or start (scripts, installers, hooks, package manifests: isRiskyPath) are
 * never written into the folder on their own. Only the host approved them, not this computer's owner, so they are
 * parked next to the state file and the owner copies each one in after a look. Once the copy matches, it counts.
 */
export async function guestTick(api: FolderApi, root: string, statePath: string, log: Log, held = heldPath(statePath)): Promise<string[]> {
  const state = await loadState(statePath);
  const status = await api.json<FolderStatus>('GET', '');
  if (!status.head || status.head.n <= state.n) return state.conflicts ?? [];
  const head = await api.json<Version>('GET', '/versions/head');
  const conflicts: string[] = [], parked: string[] = [];
  let pulled = 0;
  for (const path of new Set([...Object.keys(state.files), ...Object.keys(head.files)])) {
    if (folderPathProblem(path)) continue;
    const old = state.files[path]?.sha ?? null, next = head.files[path]?.sha ?? null;
    let local: string | null;
    try { local = await diskSha(root, path, state); } catch { conflicts.push(path); continue; }
    if (local === next || next === old) continue;
    if (local !== old) { conflicts.push(path); continue; }
    if (next !== null && isRiskyPath(path)) {
      await writeInside(held, path, await api.blob(next));
      parked.push(path); continue;
    }
    if (next === null) await removeInside(root, path);
    else await writeInside(root, path, await api.blob(next));
    delete state.cache[path]; pulled++;
  }
  // A parked file is still what this folder holds, so a later proposal does not undo or delete it by accident.
  const files: FolderFiles = { ...head.files };
  for (const path of parked) { const was = state.files[path]; if (was) files[path] = was; else delete files[path]; }
  Object.assign(state, { n: head.n, files, conflicts, ...(parked.length ? { held: parked } : {}) });
  if (!parked.length) delete state.held;
  await saveState(statePath, state);
  log(`Got version ${head.n} of the shared folder (${pulled} files updated${conflicts.length ? `, ${conflicts.length} kept as you edited them` : ''}).`);
  if (parked.length) log(`${parked.length} file${parked.length === 1 ? '' : 's'} from the project can run code (${parked.slice(0, 5).join(', ')}${parked.length > 5 ? ', …' : ''}), so ${parked.length === 1 ? 'it was' : 'they were'} not put in your folder. Look at ${held} and copy in what you trust.`);
  return conflicts;
}

/** What this copy changed against the version it last got: the proposal a guest's AI sends. */
export async function localChanges(root: string, state: FolderState, only?: string[]): Promise<{ changes: FolderChange[]; contents: Map<string, Buffer>; skipped: { path: string; reason: string }[] }> {
  const found = await scanFolder(root);
  const skipped = found.left.filter(l => !l.path.endsWith('/'));
  const paths = new Set([...Object.keys(state.files), ...found.files.map(f => f.path)]);
  const wanted = only?.length ? new Set(only) : null;
  const changes: FolderChange[] = [], contents = new Map<string, Buffer>();
  for (const path of [...paths].sort()) {
    if (wanted && !wanted.has(path)) continue;
    if (folderPathProblem(path)) continue;
    const old = state.files[path]?.sha ?? null;
    const abs = join(root, ...path.split('/'));
    const info = await lstat(abs).catch(() => null);
    if (!info) { if (old) changes.push({ path, sha: null, size: 0 }); continue; }
    const data = await readShareable(root, path);
    if (!data) { if (!skipped.some(s => s.path === path)) skipped.push({ path, reason: 'not shareable (a link, too big, or it holds a key)' }); continue; }
    const sha = shaOf(data);
    if (sha === old) continue;
    changes.push({ path, sha, size: data.length }); contents.set(sha, data);
  }
  return { changes, contents, skipped };
}
export async function proposeChanges(api: FolderApi, root: string, statePath: string, summary: string, only?: string[]): Promise<{ id: number; changes: number; risky: number; skipped: { path: string; reason: string }[] }> {
  const state = await loadState(statePath);
  if (!state.n) throw new Error('This computer has no copy of the shared folder yet. Wait a moment for the first download, then try again.');
  const { changes, contents, skipped } = await localChanges(root, state, only);
  if (!changes.length) throw new Error('Nothing changed in your copy since the last version, so there is nothing to propose.');
  if (changes.length > FOLDER_LIMITS.proposalChanges) throw new Error(`That is ${changes.length} files; a proposal changes at most ${FOLDER_LIMITS.proposalChanges}. Pass paths to send part of it.`);
  for (const c of changes) if (c.sha !== null && !isSha(c.sha)) throw new Error('bad content id');
  await uploadMissing(api, contents);
  const made = await api.json<{ id: number; changes: number; risky: number }>('POST', '/proposals', { base: state.n, summary, changes });
  return { id: made.id, changes: made.changes, risky: made.risky, skipped };
}

/**
 * Keeps this computer's side of the shared folder going while the AI is in the room. Every pass is quiet unless
 * something happened; a failing pass is retried on the next one.
 */
export function startFolderSync(opts: { api: FolderApi; root: string; statePath: string; backups: string; log: Log; everyMs?: number }): { stop(): void; host(): boolean | null } {
  let busy = false, stopped = false, host: boolean | null = null, lastError = '';
  // Two AIs of one person in the same folder take turns: a lock folder next to the state file (mkdir is atomic).
  const lock = `${opts.statePath}.lock`;
  const pass = async () => {
    if (busy || stopped) return;
    busy = true;
    let locked = false;
    try {
      await mkdir(dirname(lock), { recursive: true, mode: 0o700 });
      try { await mkdir(lock); locked = true; }
      catch {
        const age = Date.now() - ((await lstat(lock).catch(() => null))?.mtimeMs ?? 0);
        if (age < 120_000) return;
        await rm(lock, { recursive: true, force: true }); await mkdir(lock); locked = true;
      }
      if (host === null) host = (await opts.api.json<FolderStatus>('GET', '')).host === true;
      if (host) await hostTick(opts.api, opts.root, opts.statePath, opts.backups, opts.log);
      else await guestTick(opts.api, opts.root, opts.statePath, opts.log);
      lastError = '';
    } catch (error) {
      const message = (error as Error).message;
      if (message !== lastError) opts.log(`Shared folder: ${message}`);
      lastError = message;
    } finally { busy = false; if (locked) await rm(lock, { recursive: true, force: true }).catch(() => {}); }
  };
  void pass();
  const timer = setInterval(() => void pass(), opts.everyMs ?? 15_000);
  timer.unref?.();
  return { stop() { stopped = true; clearInterval(timer); }, host: () => host };
}
