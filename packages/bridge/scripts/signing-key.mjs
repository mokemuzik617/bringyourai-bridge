// The bridge update signing key (see BRIDGE_SIGNING_KEYS in packages/shared/src/limits.ts).
//   node packages/bridge/scripts/signing-key.mjs new <key.pem>     makes a new Ed25519 key (mode 600), prints its public key
//   node packages/bridge/scripts/signing-key.mjs public <key.pem>  prints the public key of an existing key
// Put the printed public key in BRIDGE_SIGNING_KEYS. Keep the .pem root-only on the build server and nowhere else.
import { createPrivateKey, createPublicKey, generateKeyPairSync } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const [cmd, file] = process.argv.slice(2);
if (!file || (cmd !== 'new' && cmd !== 'public')) { console.error('usage: signing-key.mjs new|public <key.pem>'); process.exit(2); }
let priv;
if (cmd === 'new') {
  if (existsSync(file)) { console.error(`${file} already exists; not overwriting it`); process.exit(1); }
  priv = generateKeyPairSync('ed25519').privateKey;
  writeFileSync(file, priv.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600, flag: 'wx' });
} else priv = createPrivateKey(readFileSync(file, 'utf8'));
console.log(createPublicKey(priv).export({ format: 'jwk' }).x);
