// Upload a run's output to R2, inside the free tier.
//
//   node --env-file=.env src/upload.mjs --state 10 --out out [--prefix staging/] [--manifest manifest.json] [--dry-run] [--max-uploads 20000]
//
// --prefix puts everything under that folder of the bucket (staging/ for
// trial runs), so a trial never touches the live files.
//
// 1. Ask Cloudflare's analytics how much R2 has been used (costs nothing).
// 2. Read the state's manifest from R2 (one read) to see what is stored.
// 3. Upload only files whose content changed; timestamps alone don't count.
// 4. Stop before uploading if the plan would pass any cap or --max-uploads.
// 5. Write the merged manifest last, so it only ever lists complete files.
// Nothing is listed and nothing is deleted. Output is counts only.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { r2FromEnv } from './r2.mjs';
import { BUDGET, usage, assertWithinBudget, monthlyCost } from './usage.mjs';

// Exit 3 when a guard refused (budget, --max-uploads): the caller must stop.
// Exit 1 for anything else (network, R2): the caller may retry or move on.
const fail = (err) => {
  console.error(String(err?.message ?? err));
  process.exit(/^stopped:/.test(String(err?.message ?? '')) ? 3 : 1);
};
process.on('uncaughtException', fail);
process.on('unhandledRejection', fail);

const args = process.argv.slice(2);
const opt = (name, fallback) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : fallback; };
const STATE = opt('state');
const OUT = opt('out', 'out');
const DRY = args.includes('--dry-run');
const MAX_UPLOADS = Number(opt('max-uploads', 20000));
if (!/^\d{1,2}$/.test(STATE ?? '')) { console.error('--state <code> is required'); process.exit(2); }
const PREFIX = opt('prefix', '');
if (PREFIX && !/^[a-z0-9-]+\/$/.test(PREFIX)) { console.error('--prefix must look like staging/ (lowercase, ending in /)'); process.exit(2); }
const key = (path) => `${PREFIX}${STATE}/${path}`;
const { CF_USAGE_TOKEN, CF_ACCOUNT_ID } = process.env;
if (!CF_USAGE_TOKEN || !CF_ACCOUNT_ID) { console.error('CF_USAGE_TOKEN and CF_ACCOUNT_ID are required: uploads never run without the cost check'); process.exit(2); }

// --manifest: which local manifest lists this upload's files (the cycle keeps
// one per district so the next district can be fetched while this one uploads)
const MANIFEST = opt('manifest', 'manifest.json');
if (!/^manifest[\w.-]*\.json$/.test(MANIFEST)) { console.error('--manifest must be a manifest file name such as manifest-188.json'); process.exit(2); }
const local = JSON.parse(await readFile(join(OUT, STATE, MANIFEST), 'utf8'));
const r2 = r2FromEnv();

const used = await usage(CF_USAGE_TOKEN, CF_ACCOUNT_ID);
const remoteBytes = await r2.get(key('manifest.json'));
const remote = remoteBytes ? JSON.parse(remoteBytes.toString('utf8')) : null;

const changed = Object.entries(local.files).filter(([path, f]) => remote?.files?.[path]?.contentHash !== f.contentHash);
const unchanged = Object.keys(local.files).length - changed.length;
const planned = {
  classA: changed.length + 1, // the files, then the manifest
  classB: 0,                  // the manifest read is already counted in usage from here on
  storageBytes: changed.reduce((s, [, f]) => s + f.bytes, 0) + 64 * 1024, // upper bound: as if nothing were replaced
};
const gb = (b) => (b / 1e9).toFixed(4);
console.log(`R2 used in the last 31 days: ${gb(used.storageBytes)} GB stored, ${used.classA} Class A, ${used.classB} Class B (bill so far $${monthlyCost(used).total.toFixed(2)})`);
console.log(`${PREFIX || '(live) '}state ${STATE}: ${changed.length} files to upload, ${unchanged} unchanged${remote ? '' : ' (nothing stored yet)'}`);
const cost = assertWithinBudget(used, planned);
console.log(`after upload, at most: ${gb(used.storageBytes + planned.storageBytes)} GB, ${used.classA + planned.classA} Class A of ${BUDGET.classAMax}; month's bill at most $${cost.total.toFixed(2)} of the $${BUDGET.usdPerMonth} budget`);
if (changed.length > MAX_UPLOADS) throw new Error(`stopped: ${changed.length} files to upload is over --max-uploads ${MAX_UPLOADS}`);
if (DRY) { console.log('dry run: nothing uploaded'); process.exit(0); }

let next = 0, done = 0;
await Promise.all(Array.from({ length: 8 }, async () => {
  while (next < changed.length) {
    const [path] = changed[next++];
    await r2.put(key(path), await readFile(join(OUT, STATE, path)), 'application/gzip');
    if (++done % 500 === 0) console.log(`  ${done}/${changed.length} uploaded`);
  }
}));

// Several machines may upload to the same state at once, so the manifest is
// merged into whatever is stored right now and written only if nobody wrote
// it in between; otherwise it is re-read and merged again.
const uploadedAt = new Date().toISOString();
const mergeInto = (base) => {
  // Unchanged files keep the entry of the copy already stored
  const files = { ...(base?.files ?? {}) };
  for (const [path, f] of changed) files[path] = { ...f, uploadedAt };
  // Runs cover different districts, so each district keeps its own last check
  const districts = { ...(base?.districts ?? {}) };
  for (const d of local.districts ?? []) {
    districts[d] = { lastCheckedAt: local.finishedAt, planYears: local.planYears, totals: local.totals, failed: local.failed?.length ?? 0 };
  }
  return {
    format: local.format, state: STATE, sealedFields: local.sealedFields,
    files, districts, lastUploadAt: uploadedAt, lastUpload: { uploaded: changed.length, unchanged },
  };
};
let written = false;
for (let attempt = 0; attempt < 10 && !written; attempt++) {
  const current = await r2.getVersioned(key('manifest.json'));
  const base = current ? JSON.parse(current.bytes.toString('utf8')) : null;
  written = await r2.putIf(key('manifest.json'), Buffer.from(JSON.stringify(mergeInto(base))), 'application/json', current?.etag ?? null);
  if (!written) await new Promise((r) => setTimeout(r, 500 + Math.random() * 1500));
}
if (!written) throw new Error('the manifest kept changing under this upload; its files are stored and will be listed on the next run');
console.log(`uploaded ${changed.length} files and the manifest; R2 requests this run: ${r2.counts.put} writes, ${r2.counts.get} reads, ${r2.counts.retries ?? 0} retried after an R2 error`);
