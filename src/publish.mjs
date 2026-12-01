// Summary files for the website, built from one district's files already on
// disk (the cycle runs this after the district is uploaded, before local files
// are dropped). Everything written passes through public-view.mjs.
//
//   node --env-file=.env src/publish.mjs --state 10 --out out --manifest manifest-188.json [--prefix staging/] [--dry-run]
//
// Writes, under <prefix>public/v1/:
//   <state>/districts/<district>.json  the district, its blocks and every body's totals
//   <state>/index.json                 one entry per district (merged)
//   <state>/names.json                 every body's name and place, for search (merged)
//   index.json                         one entry per state (merged)
// Merged files are written only if nobody wrote them in between (conditional
// writes), so the server and the Mac can publish the same state safely.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { r2FromEnv } from './r2.mjs';
import { bodyView, fundFlowView, paisa } from './public-view.mjs';

const args = process.argv.slice(2);
const opt = (name, fallback) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : fallback; };
const STATE = opt('state');
const OUT = opt('out', 'out');
const MANIFEST = opt('manifest', 'manifest.json');
const PREFIX = opt('prefix', '');
const DRY = args.includes('--dry-run');
if (!/^\d{1,2}$/.test(STATE ?? '')) { console.error('--state <code> is required'); process.exit(2); }
if (!/^manifest[\w.-]*\.json$/.test(MANIFEST)) { console.error('--manifest must be a manifest file name'); process.exit(2); }
if (PREFIX && !/^[a-z0-9-]+\/$/.test(PREFIX)) { console.error('--prefix must look like staging/'); process.exit(2); }

const read = async (rel) => {
  const bytes = await readFile(join(OUT, STATE, rel));
  return JSON.parse((rel.endsWith('.gz') ? gunzipSync(bytes) : bytes).toString('utf8'));
};
const manifest = await read(MANIFEST);
const district = String(manifest.districts?.[0] ?? '');
if (!district || manifest.districts.length !== 1) { console.error('the manifest must cover exactly one district'); process.exit(2); }
const files = Object.keys(manifest.files ?? {});

// Fund flows by year: this district's panchayat rows, and the statewide samiti and zila parishad rows
const flows = { gp: {}, bp: {}, zp: {} };
for (const rel of files.filter((f) => f.startsWith('fund-flows/'))) {
  const d = await read(rel);
  const fy = d.financialYear;
  for (const r of d.gp ?? []) (flows.gp[String(r.bpCode)] ??= {})[fy] = r;
  for (const r of d.bp ?? []) (flows.bp[String(r.bpCode)] ??= {})[fy] = r;
  for (const r of d.zp ?? []) (flows.zp[String(r.lBCode)] ??= {})[fy] = r;
}

const moneyTotals = (byYear = {}) => Object.fromEntries(Object.entries(byYear).sort().map(([fy, r]) => [fy, fundFlowView(r).total]));
const entry = (view) => ({ code: view.body.code, name: view.body.name, summary: view.summary, money: Object.fromEntries(Object.entries(view.money).map(([fy, m]) => [fy, m.total])) });

const blocks = new Map(); // block code -> { code, name, samiti, panchayats }
const block = (code, name) => {
  if (!blocks.has(code)) blocks.set(code, { code, name: name ?? null, samiti: null, panchayats: [] });
  const b = blocks.get(code);
  if (!b.name && name) b.name = name;
  return b;
};
let zilaParishad = null, districtName = null;
const names = [];
for (const rel of files.filter((f) => /^(panchayats|samitis|zila-parishads)\//.test(f))) {
  const file = await read(rel);
  const b = file.body ?? {};
  districtName ??= b.districtName ?? null;
  if (b.tier === 'GRAM_PANCHAYAT') {
    const view = bodyView(file, flows.gp[String(b.code)]);
    block(String(b.blockCode), b.blockName).panchayats.push(entry(view));
    names.push([b.code, view.body.name, 'GP', String(b.blockCode), district]);
  } else if (b.tier === 'PANCHAYAT_SAMITI') {
    const view = bodyView(file, flows.bp[String(b.code)]);
    block(String(b.code), b.name).samiti = entry(view);
    names.push([b.code, view.body.name, 'PS', String(b.code), district]);
  } else if (b.tier === 'ZILA_PARISHAD') {
    zilaParishad = entry(bodyView(file, flows.zp[String(b.code)]));
  }
}
// Panchayats in the fund flows that have no works file still get their money
for (const [code, byYear] of Object.entries(flows.gp)) {
  const anyRow = Object.values(byYear)[0];
  const b = block(String(anyRow.zpCode), anyRow.zpName);
  if (b.panchayats.some((p) => String(p.code) === code)) continue;
  b.panchayats.push({ code, name: anyRow.bpName ?? null, summary: null, money: moneyTotals(byYear) });
  names.push([code, anyRow.bpName ?? null, 'GP', String(anyRow.zpCode), district]);
}

const sumOf = (list, pick) => paisa(list.reduce((t, x) => t + (pick(x) ?? 0), 0));
const blockList = [...blocks.values()].sort((a, b) => String(a.name).localeCompare(String(b.name)));
for (const b of blockList) b.panchayats.sort((x, y) => String(x.name).localeCompare(String(y.name)));
const allGps = blockList.flatMap((b) => b.panchayats);
const latestFy = [...new Set(allGps.flatMap((p) => Object.keys(p.money ?? {})))].sort().at(-1) ?? null;
const totals = {
  blocks: blockList.length, panchayats: allGps.length,
  works: sumOf(allGps, (p) => p.summary?.works), worksStarted: sumOf(allGps, (p) => p.summary?.worksStarted),
  estimatedCost: sumOf(allGps, (p) => p.summary?.estimatedCost), paidOnWorks: sumOf(allGps, (p) => p.summary?.paidOnWorks),
  latestFinancialYear: latestFy,
  latest: latestFy ? ['openingBalance', 'receipts', 'payments', 'closingBalance'].reduce((o, k) => ({ ...o, [k]: sumOf(allGps, (p) => p.money?.[latestFy]?.[k]) }), {}) : null,
};
const updatedAt = new Date().toISOString();
const districtFile = { format: 1, state: STATE, district: { code: district, name: districtName }, updatedAt, totals, zilaParishad, blocks: blockList };

const key = (path) => `${PREFIX}public/v1/${path}`;
const bytes = (v) => Buffer.from(JSON.stringify(v));
console.log(`public summary for state ${STATE} district ${district} (${districtName}): ${totals.blocks} blocks, ${totals.panchayats} panchayats, ${totals.works} works, ${bytes(districtFile).length} bytes`);
if (DRY) {
  // A dry run leaves the district file beside the output for inspection
  const { writeFile } = await import('node:fs/promises');
  await writeFile(join(OUT, STATE, `public-${district}.json`), JSON.stringify(districtFile, null, 1));
  process.exit(0);
}

const r2 = r2FromEnv();
await r2.put(key(`${STATE}/districts/${district}.json`), bytes(districtFile), 'application/json');

// Merge into a shared file, retrying when another writer got there first
async function merge(path, update) {
  for (let attempt = 0; attempt < 10; attempt++) {
    const current = await r2.getVersioned(key(path));
    const base = current ? JSON.parse(current.bytes.toString('utf8')) : null;
    if (await r2.putIf(key(path), bytes(update(base)), 'application/json', current?.etag ?? null)) return;
    await new Promise((r) => setTimeout(r, 300 + Math.random() * 1200));
  }
  throw new Error(`${path} kept changing; it will be merged on the next run`);
}
await merge(`${STATE}/index.json`, (base) => ({
  format: 1, state: STATE, updatedAt,
  districts: { ...(base?.districts ?? {}), [district]: { name: districtName, ...totals, updatedAt } },
}));
await merge(`${STATE}/names.json`, (base) => ({
  format: 1, state: STATE, updatedAt,
  // [code, name, tier, block code, district code] per body; this district's rows replace its old ones
  rows: [...(base?.rows ?? []).filter((r) => r[4] !== district), ...names],
}));
const stateIndex = JSON.parse((await r2.get(key(`${STATE}/index.json`))).toString('utf8'));
const ds = Object.values(stateIndex.districts);
await merge('index.json', (base) => ({
  format: 1, updatedAt,
  states: { ...(base?.states ?? {}), [STATE]: {
    districts: ds.length, blocks: sumOf(ds, (d) => d.blocks), panchayats: sumOf(ds, (d) => d.panchayats),
    works: sumOf(ds, (d) => d.works), worksStarted: sumOf(ds, (d) => d.worksStarted), paidOnWorks: sumOf(ds, (d) => d.paidOnWorks), updatedAt,
  } },
}));
console.log(`published: ${key(`${STATE}/districts/${district}.json`)} and the merged indexes`);
