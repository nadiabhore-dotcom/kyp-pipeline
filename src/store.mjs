// Output files. Locally they live under --out; in production the same layout is
// mirrored to the private R2 bucket. Files are gzipped JSON, written atomically.
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';

export const FORMAT = 1;

export async function readJsonGz(root, rel) {
  try { return JSON.parse(gunzipSync(await readFile(join(root, rel))).toString('utf8')); } catch { return null; }
}

// Fields that change on every run without the data changing: fetch times, and
// sealed blocks (each seal uses a fresh random key). A voucher's open fields
// (amount, payee, purpose and so on) still count, so a real change is caught.
const VOLATILE = new Set(['retrievedAt', 'detailsRetrievedAt', 'sealed']);
// Keys are sorted too: works are fetched in parallel and arrive in any order
const stripVolatile = (v) => Array.isArray(v) ? v.map(stripVolatile)
  : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).filter((k) => !VOLATILE.has(k)).sort().map((k) => [k, stripVolatile(v[k])]))
  : v;

/**
 * Hash of what a file says, ignoring when it was fetched and in what order.
 * Two runs that find the same data give the same contentHash, so the file is
 * not uploaded again.
 */
export const contentHash = (value) => createHash('sha256').update(JSON.stringify(stripVolatile(value))).digest('hex');

/** Writes gzipped JSON and returns its hashes and size for the manifest. */
export async function writeJsonGz(root, rel, value) {
  const file = join(root, rel);
  await mkdir(dirname(file), { recursive: true });
  const bytes = gzipSync(Buffer.from(JSON.stringify(value)), { level: 9 });
  await writeFile(`${file}.tmp`, bytes);
  await rename(`${file}.tmp`, file);
  return { sha256: createHash('sha256').update(bytes).digest('hex'), contentHash: contentHash(value), bytes: bytes.length };
}

export async function writeJson(root, rel, value) {
  const file = join(root, rel);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(`${file}.tmp`, `${JSON.stringify(value, null, 1)}\n`);
  await rename(`${file}.tmp`, file);
}
