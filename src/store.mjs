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

/** Writes gzipped JSON and returns its sha256, so a manifest can prove what it lists. */
export async function writeJsonGz(root, rel, value) {
  const file = join(root, rel);
  await mkdir(dirname(file), { recursive: true });
  const bytes = gzipSync(Buffer.from(JSON.stringify(value)), { level: 9 });
  await writeFile(`${file}.tmp`, bytes);
  await rename(`${file}.tmp`, file);
  return { sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length };
}

export async function writeJson(root, rel, value) {
  const file = join(root, rel);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(`${file}.tmp`, `${JSON.stringify(value, null, 1)}\n`);
  await rename(`${file}.tmp`, file);
}
