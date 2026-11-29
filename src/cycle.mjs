// Runs districts one after another: fetch, then upload, checking free disk
// before each. Built for a server shared with other apps.
//
//   node src/cycle.mjs --state 10 --districts 188,189|all [--years 2020-2026]
//        [--plan-years 2020-2026] [--prefix staging/] [--min-free-gb 10] [--fetch-only] [--out out]
//        [--full] [--refresh-days 30]
//
// --fetch-only fetches and keeps files locally without uploading (the dry run).
// A budget refusal or an upload error stops the whole cycle; a district whose
// fetch fails is reported and the cycle moves on.
import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { districts as listDistricts } from './sources.mjs';
import { freeBytes, assertFreeSpace } from './disk.mjs';

const args = process.argv.slice(2);
const opt = (name, fallback) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : fallback; };
const STATE = opt('state');
if (!/^\d{1,2}$/.test(STATE ?? '')) { console.error('--state <code> is required'); process.exit(2); }
const OUT = opt('out', 'out');
const MIN_FREE_GB = Number(opt('min-free-gb', 10));
const FETCH_ONLY = args.includes('--fetch-only');
const passthrough = [
  ...['years', 'plan-years', 'concurrency', 'tiers', 'max-panchayats', 'refresh-days'].flatMap((n) => (opt(n) ? [`--${n}`, opt(n)] : [])),
  ...(args.includes('--full') ? ['--full'] : []),
];
const prefix = opt('prefix') ? ['--prefix', opt('prefix')] : [];

const ist = new Date(Date.now() + 330 * 60 * 1000);
const currentFy = ist.getUTCMonth() >= 3 ? ist.getUTCFullYear() : ist.getUTCFullYear() - 1;
const spec = opt('districts');
if (!spec) { console.error('--districts <codes> or --districts all is required'); process.exit(2); }
const codes = spec === 'all' ? (await listDistricts(STATE, currentFy)).map((d) => d.code) : spec.split(',');

mkdirSync(OUT, { recursive: true });
const node = (script, extra) => spawnSync(process.execPath, [join(import.meta.dirname, script), ...extra], { stdio: 'inherit', env: process.env });
const summary = { fetched: [], failed: [] };

console.log(`cycle: state ${STATE}, ${codes.length} district(s), ${FETCH_ONLY ? 'fetch only (no upload)' : `upload to ${opt('prefix') || 'live'}`}`);
for (const [i, code] of codes.entries()) {
  assertFreeSpace(freeBytes(OUT), MIN_FREE_GB);
  console.log(`\n[${i + 1}/${codes.length}] district ${code}`);
  // A manifest left by the previous district must never be uploaded as this one's
  rmSync(join(OUT, STATE, 'manifest.json'), { force: true });
  const fetched = node('run.mjs', ['--state', STATE, '--districts', code, '--out', OUT, ...passthrough]);
  if (fetched.status !== 0 && fetched.status !== 1) { summary.failed.push(code); console.log(`  fetch of district ${code} failed (exit ${fetched.status}); moving on`); continue; }
  if (fetched.status === 1) console.log('  some bodies failed and kept their previous files');
  summary.fetched.push(code);
  if (FETCH_ONLY) continue;
  const uploaded = node('upload.mjs', ['--state', STATE, '--out', OUT, ...prefix]);
  if (uploaded.status !== 0) { console.log(`\ncycle stopped at district ${code}: the upload step refused or failed`); process.exit(1); }
}
console.log(`\ncycle done: ${summary.fetched.length} district(s) fetched, ${summary.failed.length} failed${summary.failed.length ? ` (${summary.failed.join(', ')})` : ''}; ${(freeBytes(OUT) / 1e9).toFixed(1)} GB free`);
if (summary.failed.length) process.exitCode = 1;
