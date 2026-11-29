// Every field the portal returns is kept. Three of them are sensitive: payees'
// bank account numbers and the phone numbers of the officials who prepared and
// approved a payment. Those are sealed: encrypted with a public key, so the
// pipeline (and anyone holding the R2 token) can write them but not read them.
// Only the private key, kept by the data owner and never in GitHub or R2, opens
// them. They are never shown publicly.
import { constants, createCipheriv, createDecipheriv, createPublicKey, privateDecrypt, publicEncrypt, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';

export const SEALED_LINE_FIELDS = ['account_no', 'maker_telephone', 'checker_telephone'];
const ALG = 'RSA-OAEP-256+A256GCM';
const KEY_FILE = new URL('../keys/sealing-public.pem', import.meta.url);

let publicKey;
function sealingKey() {
  if (publicKey) return publicKey;
  let pem = process.env.SEALING_PUBLIC_KEY;
  if (!pem) try { pem = readFileSync(KEY_FILE, 'utf8'); } catch {}
  if (!pem) throw new Error('no sealing key: run "node tools/make-sealing-key.mjs" once (keys/sealing-public.pem)');
  publicKey = createPublicKey(pem);
  return publicKey;
}

/** One voucher's sensitive fields, encrypted together with a fresh AES key. */
function seal(value) {
  const key = randomBytes(32), iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  const wrapped = publicEncrypt({ key: sealingKey(), padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, key);
  return { alg: ALG, key: wrapped.toString('base64'), iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') };
}

/** Opens a sealed block. Needs the private key; used only on the private side. */
export function unseal(sealed, privateKeyPem) {
  const key = privateDecrypt({ key: privateKeyPem, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, Buffer.from(sealed.key, 'base64'));
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(sealed.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(sealed.tag, 'base64'));
  return JSON.parse(Buffer.concat([decipher.update(Buffer.from(sealed.data, 'base64')), decipher.final()]).toString('utf8'));
}

/**
 * Keeps a voucher detail whole, with the sensitive fields of its lines moved
 * into one sealed block: sealed.lines[i] holds line i's sensitive fields.
 */
export function keepVoucherDetail(d) {
  if (!d) return d;
  const lines = d.paymentDetails ?? [];
  const sensitive = lines.map((line) => Object.fromEntries(SEALED_LINE_FIELDS.filter((f) => f in line).map((f) => [f, line[f]])));
  const open = lines.map((line) => Object.fromEntries(Object.entries(line).filter(([k]) => !SEALED_LINE_FIELDS.includes(k))));
  const anything = sensitive.some((s) => Object.keys(s).length > 0);
  return { ...d, paymentDetails: open, ...(anything ? { sealed: seal({ lines: sensitive }) } : {}) };
}
