// Fetch one state's panchayat finance records from eGramSwaraj into files.
//
//   node src/run.mjs --state 10 [--years 2020-2025] [--districts 188,189]
//                    [--max-panchayats 50] [--concurrency 16] [--out out] [--skip-details]
//
// --years are financial-year starting years (2024 means 2024-2025).
// Re-running is incremental: a voucher whose list entry is unchanged keeps its
// earlier details, and an empty answer never wipes records fetched before.
// Logs carry codes and counts only, never names or amounts per person.
import { districts, fundFlows, vouchers, voucherDetail } from './sources.mjs';
import { setConcurrency, stats, fy } from './portal.mjs';
import { keepVoucherDetail, EXCLUDED_LINE_FIELDS } from './fields.mjs';
import { FORMAT, readJsonGz, writeJsonGz, writeJson } from './store.mjs';

const args = process.argv.slice(2);
const opt = (name, fallback) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : fallback; };
const STATE = opt('state');
if (!/^\d{1,2}$/.test(STATE ?? '')) { console.error('--state <code> is required, e.g. --state 10'); process.exit(2); }
const OUT = opt('out', 'out');
const SKIP_DETAILS = args.includes('--skip-details');
const MAX_GPS = Number(opt('max-panchayats', 0)) || Infinity;
setConcurrency(Number(opt('concurrency', 16)));

const ist = new Date(Date.now() + 330 * 60 * 1000);
const currentFy = ist.getUTCMonth() >= 3 ? ist.getUTCFullYear() : ist.getUTCFullYear() - 1;
const [fromY, toY] = (opt('years', `2020-${currentFy}`)).split('-').map(Number);
const YEARS = Array.from({ length: toY - fromY + 1 }, (_, i) => fromY + i);

const balances = (r) => ['tied', 'untied'].every((p) =>
  Math.abs((+r[`${p}Ob`] || 0) + (+r[`${p}ReceiptDirect`] || 0) + (+r[`${p}ReceiptAuto`] || 0) - (+r[`${p}PaymentAmount`] || 0) - (+r[`${p}Ub`] || 0)) <= 1);

const startedAt = new Date().toISOString();
const manifest = {
  format: FORMAT, state: STATE, startedAt, years: YEARS.map(fy), excludedFields: EXCLUDED_LINE_FIELDS,
  fundFlows: {}, panchayats: { written: 0, failed: [] }, totals: {}, files: {},
};

// 1. Districts, and fund flows for every year (a few requests per year)
const wanted = opt('districts')?.split(',');
const allDistricts = await districts(STATE, YEARS.at(-1));
const scope = wanted ? allDistricts.filter((d) => wanted.includes(d.code)) : allDistricts;
manifest.districts = scope.map((d) => d.code);
console.log(`state ${STATE}: ${scope.length} districts, years ${YEARS.map(fy).join(', ')}`);

const panchayatIndex = new Map(); // lgdCode -> where it sits, from the latest year that lists it
for (const y of YEARS) {
  const ff = await fundFlows(STATE, y, scope.map((d) => d.code));
  const gpRows = Object.values(ff.gpByDistrict).flat();
  for (const [districtCode, rows] of Object.entries(ff.gpByDistrict)) {
    for (const r of rows) panchayatIndex.set(String(r.bpCode), {
      lgdCode: String(r.bpCode), name: r.bpName ?? null, blockCode: String(r.zpCode ?? ''), blockName: r.zpName ?? null,
      districtCode, districtName: scope.find((d) => d.code === districtCode)?.name ?? null,
    });
  }
  const file = await writeJsonGz(OUT, `${STATE}/fund-flows/${fy(y)}.json.gz`, { format: FORMAT, state: STATE, financialYear: fy(y), retrievedAt: new Date().toISOString(), ...ff });
  manifest.files[`fund-flows/${fy(y)}.json.gz`] = file.sha256;
  manifest.fundFlows[fy(y)] = {
    zp: ff.zp.length, bp: ff.bp.length, gp: gpRows.length,
    unbalanced: [...ff.zp, ...ff.bp, ...gpRows].filter((r) => !balances(r)).length,
  };
  console.log(`  fund flows ${fy(y)}: ${ff.zp.length} ZP, ${ff.bp.length} PS, ${gpRows.length} GP rows`);
}

// 2. Every panchayat: voucher lists per year, details for new or changed vouchers
const gps = [...panchayatIndex.values()].slice(0, MAX_GPS);
console.log(`panchayats: ${gps.length}`);
for (const y of YEARS) manifest.totals[fy(y)] = { vouchers: 0, amount: 0, withDetails: 0, lines: 0, keptFromBefore: 0 };

async function fetchPanchayat(gp) {
  const rel = `${STATE}/panchayats/${gp.lgdCode}.json.gz`;
  const prev = await readJsonGz(OUT, rel);
  const before = new Map();
  for (const [year, yv] of Object.entries(prev?.years ?? {})) for (const v of yv.vouchers) before.set(`${year}|${v.vId}`, v);

  const years = {};
  for (const y of YEARS) {
    const list = await vouchers(STATE, gp.lgdCode, y);
    const previous = prev?.years?.[fy(y)];
    if (!list.length && previous?.vouchers?.length) { years[fy(y)] = { ...previous, emptyAnswerKeptPrevious: true }; continue; }
    const entries = [];
    for (const v of list) {
      const vId = String(v.vId);
      const old = before.get(`${fy(y)}|${vId}`);
      const unchanged = old && JSON.stringify(old.list) === JSON.stringify(v);
      let details = unchanged ? old.details : null;
      let detailsRetrievedAt = unchanged ? old.detailsRetrievedAt : null;
      if (!details && !SKIP_DETAILS) {
        details = keepVoucherDetail(await voucherDetail(STATE, gp.lgdCode, fy(y), vId));
        detailsRetrievedAt = new Date().toISOString();
      }
      entries.push({ vId, list: v, details: details ?? null, detailsRetrievedAt });
    }
    years[fy(y)] = { vouchers: entries };
  }
  const file = await writeJsonGz(OUT, rel, { format: FORMAT, state: STATE, retrievedAt: new Date().toISOString(), panchayat: gp, years });
  manifest.files[`panchayats/${gp.lgdCode}.json.gz`] = file.sha256;
  for (const [year, yv] of Object.entries(years)) {
    const t = manifest.totals[year];
    if (yv.emptyAnswerKeptPrevious) t.keptFromBefore += yv.vouchers.length;
    for (const v of yv.vouchers) {
      t.vouchers++;
      t.amount += Number(v.list.amount) || 0;
      if (v.details) { t.withDetails++; t.lines += v.details.paymentDetails?.length ?? 0; }
    }
  }
}

let done = 0;
for (let i = 0; i < gps.length; i += 200) {
  await Promise.all(gps.slice(i, i + 200).map(async (gp) => {
    try { await fetchPanchayat(gp); manifest.panchayats.written++; } catch (err) {
      // A failed panchayat keeps its previous file; the run reports it
      manifest.panchayats.failed.push({ lgdCode: gp.lgdCode, error: String(err.message).slice(0, 200) });
    }
    if (++done % 100 === 0 || done === gps.length) console.log(`  ${done}/${gps.length} panchayats, ${stats.requests} requests`);
  }));
}

for (const t of Object.values(manifest.totals)) t.amount = Math.round(t.amount * 100) / 100;
manifest.finishedAt = new Date().toISOString();
manifest.requests = stats.requests;
manifest.retries = stats.retries;
await writeJson(OUT, `${STATE}/manifest.json`, manifest);
console.log(`done: ${manifest.panchayats.written} written, ${manifest.panchayats.failed.length} failed, ${stats.requests} requests, ${stats.retries} retries`);
for (const [year, t] of Object.entries(manifest.totals)) console.log(`  ${year}: ${t.vouchers} vouchers, ${t.withDetails} with details, ${t.lines} lines`);
if (manifest.panchayats.failed.length) process.exitCode = 1;
