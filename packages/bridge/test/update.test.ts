import { afterEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash, createPublicKey, generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { BRIDGE_PACKAGE_SPEC, BRIDGE_SIG_FORMAT, bridgeSignedMessage } from '@bringyourai/shared';
import { bridgeOrigin, freshen, localSpec, localTarball, repointSaved, repointSavedText, specVersion, type UpdateDeps } from '../src/update.js';

const homes: string[] = [];
afterEach(() => { for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true }); });
const tempHome = () => { const h = mkdtempSync(join(tmpdir(), 'byai-upd-')); homes.push(h); return h; };
const O = 'https://staging.example.test';
const MINE = specVersion(BRIDGE_PACKAGE_SPEC);
const newer = `/downloads/bringyourai-bridge.tgz?v=${MINE + 1}`;

// A throwaway signing key, and a second one that is NOT trusted.
const good = generateKeyPairSync('ed25519'), rogue = generateKeyPairSync('ed25519');
const pub = (k: KeyObject) => createPublicKey(k).export({ format: 'jwk' }).x as string;
const TRUSTED = [pub(good.privateKey)];
const TARBALL = Buffer.from('pretend this is a gzipped bridge');
function sigFor(v: number, data: Buffer = TARBALL, key: KeyObject = good.privateKey) {
  const sha256 = createHash('sha256').update(data).digest('hex');
  return { format: BRIDGE_SIG_FORMAT, version: v, sha256, signature: sign(null, Buffer.from(bridgeSignedMessage(v, sha256)), key).toString('base64') };
}

/** A fake site: `version` answers /downloads/bridge-version; `sig`/`tarball` answer the update downloads. */
function deps(home: string, version: string | Error, opts: { platform?: NodeJS.Platform; sig?: unknown; tarball?: Buffer; keys?: string[] } = {}) {
  const child = new EventEmitter();
  const v = typeof version === 'string' ? specVersion(version) : 0;
  const d = {
    platform: opts.platform ?? 'linux', home, env: {}, err: vi.fn(), keys: opts.keys ?? TRUSTED,
    fetch: vi.fn(async (url: string) => {
      if (version instanceof Error) throw version;
      if (url.endsWith('/downloads/bridge-version')) return new Response(version);
      if (url.includes('.tgz.sig')) return opts.sig === null ? new Response('nope', { status: 404 }) : Response.json(opts.sig ?? sigFor(v));
      if (url.includes('.tgz?v=')) return new Response(opts.tarball ?? TARBALL);
      return new Response('?', { status: 404 });
    }),
    spawn: vi.fn((_command: string) => { queueMicrotask(() => child.emit('exit', 0)); return child; }),
  };
  return d as unknown as UpdateDeps & typeof d;
}

it('hands over to a newer, correctly signed bridge saved on this computer, and points saved launchers at that copy', async () => {
  const home = tempHome(); const cfg = join(home, '.bringyourai'); mkdirSync(cfg); mkdirSync(join(home, 'Desktop'));
  writeFileSync(join(cfg, 'a-hermes.cmd'), `@echo off\r\ncmd /c npx -y "${O}/downloads/bringyourai-bridge.tgz?v=6" connect --url ${O} --token t\r\npause\r\n`);
  writeFileSync(join(cfg, 'a.mcp.json'), JSON.stringify({ mcpServers: { a: { command: 'npx', args: ['-y', `${O}/downloads/potluck-bridge.tgz`, '--url', O, '--token', 't'] } } }));
  writeFileSync(join(home, 'Desktop', 'Bring Your AI - a.cmd'), `cmd /c npx -y "${O}/downloads/bringyourai-bridge.tgz?v=7" listen --name a\r\n`);
  writeFileSync(join(home, 'Desktop', 'notes.cmd'), `${O}/downloads/bringyourai-bridge.tgz?v=7`);
  const d = deps(home, newer);
  expect(await freshen(['connect', '--url', `${O}/r/x`, '--token', 't', '--runtime', 'hermes'], d)).toBe(0);
  const file = localTarball(home, O, MINE + 1), local = localSpec(file, 'linux');
  expect(readFileSync(file)).toEqual(TARBALL);
  expect(d.spawn).toHaveBeenCalledWith('npx', ['-y', local, 'connect', '--url', `${O}/r/x`, '--token', 't', '--runtime', 'hermes'], expect.objectContaining({ stdio: 'inherit', env: expect.objectContaining({ BYAI_BRIDGE_UPDATED: '1' }) }));
  expect(readFileSync(join(cfg, 'a-hermes.cmd'), 'utf8')).toContain(`"${local}" connect`);
  expect(readFileSync(join(cfg, 'a-hermes.cmd'), 'utf8')).toMatch(/--token t & pause & exit \/b\r\n$/); // one line, never re-read mid-run
  expect(JSON.parse(readFileSync(join(cfg, 'a.mcp.json'), 'utf8')).mcpServers.a.args[1]).toBe(local);
  expect(readFileSync(join(home, 'Desktop', 'Bring Your AI - a.cmd'), 'utf8')).toContain(local);
  expect(readFileSync(join(home, 'Desktop', 'notes.cmd'), 'utf8')).toContain('?v=7'); // not ours
  // The next update replaces the local copy in place too.
  const v2 = localSpec(localTarball(home, O, MINE + 2), 'linux');
  expect(repointSaved(home, O, v2).length).toBe(3);
  expect(JSON.parse(readFileSync(join(cfg, 'a.mcp.json'), 'utf8')).mcpServers.a.args[1]).toBe(v2);
});

describe('refuses an update that is not signed by a trusted key', () => {
  const cases: [string, Parameters<typeof deps>[2]][] = [
    ['no signature on the site', { sig: null }],
    ['signed by an untrusted key', { sig: sigFor(MINE + 1, TARBALL, rogue.privateKey) }],
    ['the tarball was swapped after signing', { tarball: Buffer.from('evil payload') }],
    ['a signature for an older version replayed', { sig: sigFor(MINE) }],
    ['a garbled signature', { sig: { ...sigFor(MINE + 1), signature: 'AAAA' } }],
    ['no key built into this bridge', { keys: [] }],
  ];
  for (const [name, opts] of cases) it(name, async () => {
    const home = tempHome(); const cfg = join(home, '.bringyourai'); mkdirSync(cfg);
    const launcher = `npx -y '${O}${BRIDGE_PACKAGE_SPEC}' listen --name a\n`;
    writeFileSync(join(cfg, 'a.sh'), launcher);
    const d = deps(home, newer, opts);
    expect(await freshen(['connect', '--url', O, '--token', 't'], d)).toBeNull();
    expect(d.spawn).not.toHaveBeenCalled();
    expect(existsSync(localTarball(home, O, MINE + 1))).toBe(false);
    expect(readFileSync(join(cfg, 'a.sh'), 'utf8')).toBe(launcher);
    expect(d.err).toHaveBeenCalledWith(expect.stringMatching(/NOT updating/));
  });
});

it('when already current, swaps launchers that run the site URL for a checked local copy', async () => {
  const home = tempHome(); const cfg = join(home, '.bringyourai'); mkdirSync(cfg);
  writeFileSync(join(cfg, 'a.sh'), `npx -y '${O}${BRIDGE_PACKAGE_SPEC}' listen --name a\n`);
  const d = deps(home, BRIDGE_PACKAGE_SPEC);
  expect(await freshen(['connect', '--url', O, '--token', 't'], d)).toBeNull();
  expect(d.spawn).not.toHaveBeenCalled();
  expect(readFileSync(join(cfg, 'a.sh'), 'utf8')).toBe(`npx -y '${localSpec(localTarball(home, O, MINE), 'linux')}' listen --name a\n`);
  // Nothing left to pin: no more downloads.
  const again = deps(home, BRIDGE_PACKAGE_SPEC);
  await freshen(['connect', '--url', O, '--token', 't'], again);
  expect(again.fetch).toHaveBeenCalledTimes(1);
});

it('carries on with this bridge when the site is unreachable, older, or it already handed over', async () => {
  const home = tempHome();
  for (const d of [deps(home, BRIDGE_PACKAGE_SPEC), deps(home, new Error('offline')), deps(home, '<html>'), deps(home, '/downloads/bringyourai-bridge.tgz?v=1')]) {
    expect(await freshen(['connect', '--url', O, '--token', 't'], d)).toBeNull();
    expect(d.spawn).not.toHaveBeenCalled();
  }
  const d = deps(home, newer); d.env.BYAI_BRIDGE_UPDATED = '1';
  expect(await freshen(['--url', O, '--token', 't'], d)).toBeNull();
  expect(d.fetch).not.toHaveBeenCalled();
});

it('finds the site for `listen` in the saved config, and quotes for cmd on Windows', async () => {
  const home = tempHome(); const cfg = join(home, '.bringyourai'); mkdirSync(cfg);
  writeFileSync(join(cfg, 'a.mcp.json'), JSON.stringify({ mcpServers: { a: { command: 'cmd', args: ['/c', 'npx', '-y', `${O}${BRIDGE_PACKAGE_SPEC}`, '--url', O, '--token', 't'] } } }));
  expect(bridgeOrigin(['listen', '--name', 'a'], home)).toBe(O);
  expect(bridgeOrigin(['listen', '--name', '../x'], home)).toBeNull();
  // An account AI's rooms loop finds its site in its account setup, so it moves to a newer bridge too.
  writeFileSync(join(cfg, 'acct.account.json'), JSON.stringify({ origin: O, token: 't' }));
  expect(bridgeOrigin(['rooms', '--name', 'acct'], home)).toBe(O);
  expect(bridgeOrigin(['rooms', '--name', 'missing'], home)).toBeNull();
  const d = deps(home, newer, { platform: 'win32' });
  expect(await freshen(['listen', '--name', 'a'], d)).toBe(0);
  const local = localSpec(localTarball(home, O, MINE + 1), 'win32');
  expect(d.spawn.mock.calls[0]![0]).toBe(`npx -y "${local}" listen --name a`);
  expect(repointSaved(home, O, local)).toEqual([]); // already repointed
});

it('names local copies with file: (forward slashes on Windows) and finds them again in launchers and configs', () => {
  expect(localSpec('C:\\Users\\Ana Lee\\.bringyourai\\bridge\\b-v15.tgz', 'win32')).toBe('file:C:/Users/Ana Lee/.bringyourai/bridge/b-v15.tgz');
  expect(localSpec('/home/ana/.bringyourai/bridge/b-v15.tgz', 'linux')).toBe('file:/home/ana/.bringyourai/bridge/b-v15.tgz');
  const home = '/home/ana';
  const local = localTarball(home, O, 15);
  expect(repointSavedText(home, O, `npx -y 'file:${local}' listen`)).toBe(true);
  expect(repointSavedText(home, O, JSON.stringify({ a: local.replace(/\//g, '\\') }))).toBe(true);
  expect(repointSavedText(home, O, `npx -y 'file:/home/ana/.bringyourai/bridge/bringyourai-bridge-other.example-v15.tgz'`)).toBe(false);
});

describe('bridgeOrigin only trusts https for self-update', () => {
  it('ignores plain http sites, except this computer', () => {
    expect(bridgeOrigin(['connect', '--url', 'http://evil.example'], '/nohome')).toBeNull();
    expect(bridgeOrigin(['connect', '--url', 'https://staging.example.test'], '/nohome')).toBe('https://staging.example.test');
    expect(bridgeOrigin(['connect', '--url', 'http://127.0.0.1:8080'], '/nohome')).toBe('http://127.0.0.1:8080');
    expect(bridgeOrigin(['connect', '--url', 'http://localhost:8080'], '/nohome')).toBe('http://localhost:8080');
  });
});
