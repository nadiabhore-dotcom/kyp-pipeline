// Creates the sealing key pair, once. The public half goes into keys/ (safe to
// publish: it can only lock). The private half is written outside the repo,
// readable only by you. Keep a copy in your password manager: without it the
// sealed fields cannot be opened (the portal still serves them, so nothing is
// lost for good). Prints no key material.
//   node tools/make-sealing-key.mjs
import { generateKeyPairSync } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const pub = new URL('../keys/sealing-public.pem', import.meta.url);
const dir = join(homedir(), '.kyp');
const priv = join(dir, 'sealing-private.pem');
if (existsSync(pub) || existsSync(priv)) { console.error('a sealing key already exists; not overwriting it'); process.exit(1); }
const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 3072 });
mkdirSync(dir, { recursive: true, mode: 0o700 });
writeFileSync(priv, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
writeFileSync(pub, publicKey.export({ type: 'spki', format: 'pem' }));
console.log('public key written to keys/sealing-public.pem (commit it)');
console.log('private key written to ~/.kyp/sealing-private.pem (back it up to your password manager)');
