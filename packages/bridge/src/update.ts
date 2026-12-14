import { spawn as nodeSpawn } from 'node:child_process';
import { createHash, createPublicKey, verify as edVerify } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { BRIDGE_PACKAGE_SPEC, BRIDGE_SIG_FORMAT, BRIDGE_SIG_PATH, BRIDGE_SIGNING_KEYS, bridgeSignedMessage } from '@bringyourai/shared';

/**
 * Signed self-update. On start the bridge asks its site which version is current (GET /downloads/bridge-version).
 * If the site has a newer one, the bridge downloads that tarball and its signature (<tarball>.sig), checks the
 * Ed25519 signature against BRIDGE_SIGNING_KEYS (built into this bridge), and only then saves it on this computer
 * (~/.bringyourai/bridge/), points this computer's saved launchers and configs at that local file, and hands over to
 * it (npx -y file:<local file> <same args>). Because launchers then run the checked local file, a tampered site can no
 * longer slip code onto this computer through them either. A bridge already current still "pins" any launcher that
 * names the site URL to a checked local copy. An unsigned or tampered update is refused and this bridge carries on.
 * Any failure just runs the bridge already here. BYAI_BRIDGE_UPDATED stops a second hop.
 */
export interface UpdateDeps {
  platform: NodeJS.Platform; home: string; env: NodeJS.ProcessEnv;
  fetch: typeof fetch;
  spawn: typeof nodeSpawn;
  err(text: string): void;
  /** Ed25519 public keys (base64url) a tarball must be signed with. */
  keys: readonly string[];
}
export const updateDefaults = (): UpdateDeps => ({
  platform: process.platform, home: homedir(), env: process.env, fetch: globalThis.fetch.bind(globalThis), spawn: nodeSpawn,
  err: t => process.stderr.write(t), keys: BRIDGE_SIGNING_KEYS,
});
const MAX_TARBALL_BYTES = 25 * 1024 * 1024;

/** True when `signature` (base64) is a valid Ed25519 signature of `message` by one of `keys`. */
export function signatureValid(message: string, signature: string, keys: readonly string[]): boolean {
  let sig: Buffer;
  try { sig = Buffer.from(signature, 'base64'); } catch { return false; }
  if (sig.length !== 64) return false;
  return keys.some(x => {
    try { return edVerify(null, Buffer.from(message), createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x }, format: 'jwk' }), sig); }
    catch { return false; }
  });
}

/** Where the checked copy of version `v` from `origin` lives on this computer. */
export function localTarball(home: string, origin: string, v: number): string {
  const host = new URL(origin).host.replace(/[^A-Za-z0-9.-]/g, '_');
  return join(home, '.bringyourai', 'bridge', `bringyourai-bridge-${host}-v${v}.tgz`);
}

/**
 * How npx and saved launchers name a checked local copy. The `file:` prefix matters: npx runs a bare absolute path as a
 * program instead of installing it. Forward slashes keep a Windows path free of backslash escaping in JSON and cmd.
 */
export function localSpec(path: string, platform: NodeJS.Platform): string {
  return `file:${platform === 'win32' ? path.replace(/\\/g, '/') : path}`;
}

/**
 * Downloads version `v` and its signature from `origin`, checks both, and saves the tarball on this computer.
 * Resolves with its local path, or null (with the reason in `why`) when anything is missing, unsigned or tampered.
 */
export async function fetchVerified(origin: string, v: number, deps: UpdateDeps, why: (reason: string) => void = () => {}): Promise<string | null> {
  if (!deps.keys.length) { why('this bridge has no update signing key built in'); return null; }
  let sig: { format?: unknown; version?: unknown; sha256?: unknown; signature?: unknown };
  let data: Buffer;
  try {
    const sres = await deps.fetch(`${origin}${BRIDGE_SIG_PATH}?v=${v}`, { signal: AbortSignal.timeout(10_000) });
    if (!sres.ok) { why(`the site has no signature for it (HTTP ${sres.status})`); return null; }
    sig = await sres.json() as typeof sig;
    const tres = await deps.fetch(`${origin}/downloads/bringyourai-bridge.tgz?v=${v}`, { signal: AbortSignal.timeout(60_000) });
    if (!tres.ok) { why(`the download failed (HTTP ${tres.status})`); return null; }
    data = Buffer.from(await tres.arrayBuffer());
  } catch (error) { why(`the download failed (${(error as Error).message})`); return null; }
  if (data.length === 0 || data.length > MAX_TARBALL_BYTES) { why('the download has the wrong size'); return null; }
  const sha256 = createHash('sha256').update(data).digest('hex');
  if (sig.format !== BRIDGE_SIG_FORMAT || sig.version !== v || sig.sha256 !== sha256 || typeof sig.signature !== 'string'
    || !signatureValid(bridgeSignedMessage(v, sha256), sig.signature, deps.keys)) { why('its signature does not check out'); return null; }
  const path = localTarball(deps.home, origin, v);
  try {
    mkdirSync(join(deps.home, '.bringyourai', 'bridge'), { recursive: true, mode: 0o700 });
    const tmp = `${path}.${process.pid}.part`;
    writeFileSync(tmp, data, { mode: 0o600 });
    renameSync(tmp, path);
  } catch (error) { why(`it could not be saved (${(error as Error).message})`); return null; }
  return path;
}

/** Removes this site's older checked copies, keeping `keep` (the one now in use) and the one before it. */
function pruneLocal(home: string, origin: string, keep: number): void {
  const dir = join(home, '.bringyourai', 'bridge');
  const prefix = localTarball(home, origin, 0).slice(dir.length + 1).replace(/0\.tgz$/, '');
  let names: string[] = [];
  try { names = readdirSync(dir); } catch { return; }
  for (const n of names) {
    const v = n.startsWith(prefix) && n.endsWith('.tgz') ? Number(n.slice(prefix.length, -4)) : NaN;
    if (Number.isInteger(v) && v < keep - 1) try { rmSync(join(dir, n), { force: true }); } catch { /* best effort */ }
  }
}

const SPEC_RE = /^\/downloads\/bringyourai-bridge\.tgz\?v=(\d{1,6})$/;
export const specVersion = (spec: string): number => Number(SPEC_RE.exec(spec)?.[1] ?? 0);

const flag = (args: string[], name: string) => { const at = args.indexOf(name); return at >= 0 ? args[at + 1] : undefined; };
const originOf = (url: string | undefined): string | null => {
  if (!url) return null;
  // Self-update runs code fetched from this origin, so it must be https (plain http only for this computer itself).
  try {
    const u = new URL(url);
    const local = u.protocol === 'http:' && (u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]');
    return (u.protocol === 'https:' || local) && !u.username && !u.password ? u.origin : null;
  } catch { return null; }
};

/** The site this run talks to: --url, the one saved in that AI's MCP config (`listen --name`), or its account setup (`rooms --name`). */
export function bridgeOrigin(args: string[], home: string): string | null {
  const direct = originOf(flag(args, '--url'));
  if (direct) return direct;
  const name = flag(args, '--name');
  if (!name || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(name)) return null;
  // An account AI's rooms loop: its site is saved with its setup, so the loop itself moves to a newer bridge too.
  if (args[0] === 'rooms') {
    try { const saved = JSON.parse(readFileSync(join(home, '.bringyourai', `${name}.account.json`), 'utf8')) as { origin?: unknown }; return originOf(typeof saved.origin === 'string' ? saved.origin : undefined); }
    catch { return null; }
  }
  if (args[0] !== 'listen') return null;
  try {
    const cfg = JSON.parse(readFileSync(join(home, '.bringyourai', `${name}.mcp.json`), 'utf8')) as { mcpServers?: Record<string, { args?: string[] }> };
    const a = cfg.mcpServers?.[name]?.args ?? [];
    return originOf(flag(a, '--url'));
  } catch { return null; }
}

const escRe = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Matches this site's bridge as saved launchers name it: the site URL, or a checked local copy (either slash style). */
function savedBridgeRe(home: string, origin: string): RegExp {
  const local = localTarball(home, origin, 0).replace(/0\.tgz$/, '');
  const localRe = escRe(local).replace(/\\\\|\//g, '(?:\\\\\\\\|\\\\|/)');
  return new RegExp(`${escRe(origin)}/downloads/(?:bringyourai|potluck)-bridge\\.tgz(?:\\?v=\\d+)?|(?:file:)?${localRe}\\d+\\.tgz`, 'gi');
}
/** True when `text` names this site's bridge the way repointSaved rewrites it (exported for tests). */
export function repointSavedText(home: string, origin: string, text: string): boolean {
  return new RegExp(savedBridgeRe(home, origin).source).test(text);
}
const urlRe = (origin: string) => new RegExp(`${escRe(origin)}/downloads/(?:bringyourai|potluck)-bridge\\.tgz`);

function savedFiles(home: string): string[] {
  const desks = [join(home, 'Desktop'), join(home, 'OneDrive', 'Desktop')];
  // Launchers now live in Desktop\Bring Your AI (any name) and older loose ones were tidied into "Older launchers".
  const folders = desks.flatMap(d => [join(d, 'Bring Your AI'), join(d, 'Bring Your AI', 'Older launchers')]);
  const dirs = [join(home, '.bringyourai'), ...desks, ...folders];
  const out: string[] = [];
  for (const dir of dirs) {
    let names: string[] = [];
    try { names = readdirSync(dir); } catch { continue; }
    for (const n of names) {
      const own = dir.endsWith('.bringyourai') ? /\.(cmd|sh|command|mcp\.json)$/.test(n)
        : folders.includes(dir) ? /\.(cmd|command)$/.test(n) : /^Bring Your AI - .*\.(cmd|command)$/.test(n);
      if (own) out.push(join(dir, n));
    }
  }
  return out;
}

/** True when a saved launcher or config still runs this site's bridge straight from its URL. */
export function savedUsesUrl(home: string, origin: string): boolean {
  const re = urlRe(origin);
  return savedFiles(home).some(path => { try { return re.test(readFileSync(path, 'utf8')); } catch { return false; } });
}

/**
 * Points every saved launcher and MCP config for this site at `target`: a checked local tarball path, or (older
 * callers and tests) a `/downloads/...` spec on the site. Returns the files changed.
 */
export function repointSaved(home: string, origin: string, target: string): string[] {
  const re = savedBridgeRe(home, origin);
  const full = target.startsWith('/downloads/') ? `${origin}${target}` : target;
  const changed: string[] = [];
  for (const path of savedFiles(home)) {
    try {
      const text = readFileSync(path, 'utf8');
      // In JSON a Windows path's backslashes must be escaped.
      const value = path.endsWith('.json') ? JSON.stringify(full).slice(1, -1) : full;
      let next = text.replace(re, () => value);
      // Old .cmd launchers end "<line>\r\npause": cmd re-reads the file after the line, so a rewrite mid-run prints
      // junk. One line ("<line> & pause & exit /b") is parsed whole up front and never re-read.
      if (next !== text && path.endsWith('.cmd')) next = next.replace(/\r\npause\r\n$/, ' & pause & exit /b\r\n');
      if (next !== text) { writeFileSync(path, next); changed.push(path); }
    } catch { /* best effort */ }
  }
  return changed;
}

/** Resolves with the newer bridge's exit code after handing over, or null to carry on with this one. */
export async function freshen(args: string[], deps: UpdateDeps = updateDefaults()): Promise<number | null> {
  if (deps.env.BYAI_BRIDGE_UPDATED || deps.env.BYAI_NO_UPDATE) return null;
  const origin = bridgeOrigin(args, deps.home);
  if (!origin) return null;
  let spec: string;
  try {
    const res = await deps.fetch(`${origin}/downloads/bridge-version`, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) return null;
    spec = (await res.text()).trim();
  } catch { return null; }
  if (!SPEC_RE.test(spec)) return null;
  const v = specVersion(spec), mine = specVersion(BRIDGE_PACKAGE_SPEC);
  if (v < mine) return null;
  if (v === mine) {
    // Current already: just swap any launcher that still runs the site URL for a checked local copy.
    if (savedUsesUrl(deps.home, origin)) {
      const local = await fetchVerified(origin, v, deps);
      if (local) { repointSaved(deps.home, origin, localSpec(local, deps.platform)); pruneLocal(deps.home, origin, v); }
    }
    return null;
  }
  deps.err(`Bring Your AI: getting the newest bridge (v${v})...\n`);
  let reason = '';
  const local = await fetchVerified(origin, v, deps, r => { reason = r; });
  if (!local) { deps.err(`Bring Your AI: NOT updating to v${v}, because ${reason}. Carrying on with v${mine}.\n`); return null; }
  const spec2 = localSpec(local, deps.platform);
  repointSaved(deps.home, origin, spec2);
  pruneLocal(deps.home, origin, v);
  const win = deps.platform === 'win32';
  return new Promise<number | null>(resolve => {
    let child;
    try {
      child = win
        ? deps.spawn(['npx', '-y', `"${spec2}"`, ...args.map(a => (/^[A-Za-z0-9_./:=@-]+$/.test(a) ? a : `"${a.replace(/"/g, '')}"`))].join(' '), [], { stdio: 'inherit', shell: true, env: { ...deps.env, BYAI_BRIDGE_UPDATED: '1' } })
        : deps.spawn('npx', ['-y', spec2, ...args], { stdio: 'inherit', env: { ...deps.env, BYAI_BRIDGE_UPDATED: '1' } });
    } catch { resolve(null); return; }
    child.on('error', () => resolve(null));
    child.on('exit', code => resolve(code ?? 1));
  });
}

export const BRIDGE_VERSION_PATH = '/downloads/bridge-version';
