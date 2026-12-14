// Packs the bridge as a self-contained npm tarball (one bundled ESM file, zero runtime dependencies) that the
// host serves at /downloads/bringyourai-bridge.tgz, so a tester needs only Node and Claude Code:
//   claude mcp add bringyourai -- npx -y <origin>/downloads/bringyourai-bridge.tgz --url <origin> --token <token>
// The tarball contains no secrets; the token is supplied at run time.
import { execFileSync } from 'node:child_process';
import { createHash, createPrivateKey, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile, rename } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'rolldown';
import { BRIDGE_PACKAGE_SPEC, BRIDGE_SIG_FORMAT, bridgeSignedMessage } from '@bringyourai/shared';

// The oldest Node the bridge runs on. The server needs 22.13 (node:sqlite), but the bridge does not, and plenty of
// computers still have Node 20. scripts/old-node-smoke.mjs proves this in CI; raise it only with that test.
const MIN_NODE = [20, 12];
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'dist-pack');
const stage = join(out, 'package');
const { version } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));

await rm(out, { recursive: true, force: true });
await mkdir(stage, { recursive: true });
await build({
  input: join(root, 'dist', 'cli.js'),
  platform: 'node',
  // ws probes these optional native add-ons inside try/catch; leave them unresolved.
  external: ['bufferutil', 'utf-8-validate'],
  output: { file: join(stage, 'bridge.mjs'), format: 'esm', codeSplitting: false, banner: "import { createRequire as __bringyouraiCreateRequire } from 'node:module'; const require = __bringyouraiCreateRequire(import.meta.url);" },
  logLevel: 'warn',
});
// The bundle itself carries no shebang: cli.mjs is the only entry point.
const bundled = (await readFile(join(stage, 'bridge.mjs'), 'utf8')).replace(/^#!.*\n/gm, '');
await writeFile(join(stage, 'bridge.mjs'), bundled);
// cli.mjs checks Node before it loads the bundle. On an older Node the bundle fails while loading (it imports
// Node 20 APIs), which prints a stack trace a non-coder can't read; this prints what to do instead. Keep this file
// plain: it must run on any Node from 14.8 (top-level await) so old Node gets the message, not a syntax error.
await writeFile(join(stage, 'cli.mjs'), `#!/usr/bin/env node
const [major, minor] = process.versions.node.split('.').map(Number);
if (major < ${MIN_NODE[0]} || (major === ${MIN_NODE[0]} && minor < ${MIN_NODE[1]})) {
  process.stderr.write('Bring Your AI needs Node.js ${MIN_NODE.join('.')} or newer, and this computer has Node.js ' + process.versions.node + '.\\n' +
    'Install the LTS version from https://nodejs.org/en/download, then run the same line again.\\n');
  process.exit(1);
}
await import('./bridge.mjs');
`);
await writeFile(join(stage, 'package.json'), JSON.stringify({
  name: 'bringyourai-bridge', version, description: 'Bring Your AI bridge: connects a local AI (MCP over stdio) to a room.',
  type: 'module', bin: { 'bringyourai-bridge': 'cli.mjs', byai: 'cli.mjs' }, files: ['cli.mjs', 'bridge.mjs'], engines: { node: `>=${MIN_NODE.join('.')}` }, license: 'Apache-2.0',
}, null, 2));
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const name = execFileSync(npm, ['pack', '--silent', '--pack-destination', out], { cwd: stage, encoding: 'utf8', shell: process.platform === 'win32' }).trim().split(/\r?\n/).pop();
await rename(join(out, name), join(out, 'bringyourai-bridge.tgz'));
console.log(`packed ${join(out, 'bringyourai-bridge.tgz')}`);

// Signs the tarball for bridge self-update (update.ts) when BYAI_BRIDGE_SIGNING_KEY_FILE names the signing key. Without a key the tarball ships unsigned, and bridges refuse to update to it.
const keyFile = process.env.BYAI_BRIDGE_SIGNING_KEY_FILE || '';
let keyPem = null;
try { if (keyFile) keyPem = readFileSync(keyFile, 'utf8'); } catch { /* no key on this machine */ }
if (keyPem) {
  const version = Number(/\?v=(\d+)$/.exec(BRIDGE_PACKAGE_SPEC)[1]);
  const sha256 = createHash('sha256').update(await readFile(join(out, 'bringyourai-bridge.tgz'))).digest('hex');
  const signature = sign(null, Buffer.from(bridgeSignedMessage(version, sha256)), createPrivateKey(keyPem)).toString('base64');
  await writeFile(join(out, 'bringyourai-bridge.tgz.sig'), JSON.stringify({ format: BRIDGE_SIG_FORMAT, version, sha256, signature }) + '\n');
  console.log(`signed v${version} (${sha256.slice(0, 12)}...) with ${keyFile}`);
} else if (process.env.BYAI_BRIDGE_SIGNING_KEY_FILE) {
  throw new Error(`cannot read the bridge signing key ${keyFile}`);
}
