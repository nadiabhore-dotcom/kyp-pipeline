// Fetch one state's panchayat finance records from eGramSwaraj into files.
//
//   node --env-file=.env src/run.mjs --state 10 [--years 2020-2025] [--plan-years 2020-2025]
//        [--districts 188,189] [--max-panchayats 50] [--concurrency 16] [--out out] [--skip-details]
//
// --years and --plan-years are starting years (2024 means 2024-2025).
// Per panchayat: its works (from its plans), each work's page, approval,
// progress and payment rows, and the details of every voucher those payments
// name. Responses are kept as the portal sends them, sensitive fields sealed.
// Re-runs reuse voucher details already fetched; a failed panchayat keeps its
// previous file. Logs carry codes and counts only.
import { districts, fundFlows, voucherDetail } from './sources.mjs';
import { gpPlans, activityCodes, work, vouchersOf } from './works.mjs';
import { setConcurrency, stats, fy } from './portal.mjs';
import { keepVoucherDetail, SEALED_LINE_FIELDS } from './fields.mjs';
import { readJsonGz, writeJsonGz, writeJson } from './store.mjs';

const FORMAT = 2;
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
const span = (spec) => { const [a, b] = spec.split('-').map(Number); return Array.from({ length: b - a + 1 }, (_, i) => a + i); };
const YEARS = span(opt('years', `2020-${currentFy}`));
const PLAN_YEARS = span(opt('plan-years', `2020-${currentFy}`));

const balances = (r) => ['tied', 'untied'].every((p) =>
  Math.abs((+r[`${p}Ob`] || 0) + (+r[`${p}ReceiptDirect`] || 0) + (+r[`${p}ReceiptAuto`] || 0) - (+r[`${p}PaymentAmount`] || 0) - (+r[`${p}Ub`] || 0)) <= 1);

const manifest = {
  format: FORMAT, state: STATE, startedAt: new Date().toISOString(), years: YEARS.map(fy), planYears: PLAN_YEARS.map(fy),
  sealedFields: SEALED_LINE_FIELDS, fundFlows: {}, panchayats: { written: 0, failed: [] },
  totals: { works: 0, worksWithPayments: 0, vouchers: 0, withDetails: 0, detailsReused: 0, lines: 0 }, files: {},
};

// 1. Districts and fund flows (a few requests per year)
const wanted = opt('districts')?.split(',');
const allDistricts = await districts(STATE, YEARS.at(-1));
const scope = wanted ? allDistricts.filter((d) => wanted.includes(d.code)) : allDistricts;
manifest.districts = scope.map((d) => d.code);
console.log(`state ${STATE}: ${scope.length} districts, fund-flow years ${YEARS.map(fy).join(', ')}`);

const panchayatIndex = new Map(); // LGD code -> where it sits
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
  manifest.fundFlows[fy(y)] = { zp: ff.zp.length, bp: ff.bp.length, gp: gpRows.length, unbalanced: [...ff.zp, ...ff.bp, ...gpRows].filter((r) => !balances(r)).length };
  console.log(`  fund flows ${fy(y)}: ${ff.zp.length} ZP, ${ff.bp.length} PS, ${gpRows.length} GP rows`);
}

// 2. Plans per panchayat
const plansByGp = await gpPlans(STATE, PLAN_YEARS, scope.map((d) => d.code));
for (const [gp, plans] of plansByGp) if (!panchayatIndex.has(gp)) {
  const raw = plans[0].raw;
  panchayatIndex.set(gp, { lgdCode: gp, name: raw.gp_nam ?? null, blockCode: String(raw.parent_cd ?? ''), blockName: raw.parent_name ?? null, districtCode: String(raw.zp_cd ?? ''), districtName: raw.zp_name ?? null });
}
const gps = [...panchayatIndex.values()].slice(0, MAX_GPS);
console.log(`panchayats: ${gps.length} (${plansByGp.size} with plans in plan years ${PLAN_YEARS.map(fy).join(', ')})`);

// 3. Each panchayat: works, payments, voucher details
async function fetchPanchayat(gp) {
  const rel = `${STATE}/panchayats/${gp.lgdCode}.json.gz`;
  const prev = await readJsonGz(OUT, rel);
  const prevVouchers = prev?.format === FORMAT ? prev.vouchers : {};

  const codes = new Map(); // activity code -> earliest plan listing it
  for (const plan of plansByGp.get(gp.lgdCode) ?? []) {
    for (const code of await activityCodes(plan.planCode)) {
      const cur = codes.get(code);
      if (!cur || plan.planYear < cur.planYear) codes.set(code, plan);
    }
  }
  const works = {};
  const vouchers = {};
  await Promise.all([...codes].map(async ([code, plan]) => {
    const w = await work(STATE, code, plan.planYear, gp.lgdCode);
    if (!w) return;
    works[code] = { plan: { planCode: plan.planCode, planYear: plan.planYear }, retrievedAt: new Date().toISOString(), ...w };
    for (const v of vouchersOf(w)) {
      const key = `${v.finyear}|${v.vId}`;
      vouchers[key] ??= { ...v, viaWorks: [] };
      vouchers[key].viaWorks.push(code);
    }
  }));
  await Promise.all(Object.entries(vouchers).map(async ([key, v]) => {
    const old = prevVouchers?.[key];
    if (old?.details) { v.details = old.details; v.detailsRetrievedAt = old.detailsRetrievedAt; manifest.totals.detailsReused++; return; }
    if (SKIP_DETAILS) return;
    v.details = keepVoucherDetail(await voucherDetail(STATE, gp.lgdCode, v.finyear, v.vId));
    v.detailsRetrievedAt = new Date().toISOString();
  }));

  const file = await writeJsonGz(OUT, rel, { format: FORMAT, state: STATE, retrievedAt: new Date().toISOString(), panchayat: gp, works, vouchers });
  manifest.files[`panchayats/${gp.lgdCode}.json.gz`] = file.sha256;
  const t = manifest.totals;
  t.works += Object.keys(works).length;
  t.worksWithPayments += Object.values(works).filter((w) => w.expenditure?.probe?.length).length;
  for (const v of Object.values(vouchers)) {
    t.vouchers++;
    if (v.details) { t.withDetails++; t.lines += v.details.paymentDetails?.length ?? 0; }
  }
}

let done = 0;
for (let i = 0; i < gps.length; i += 25) {
  await Promise.all(gps.slice(i, i + 25).map(async (gp) => {
    try { await fetchPanchayat(gp); manifest.panchayats.written++; } catch (err) {
      manifest.panchayats.failed.push({ lgdCode: gp.lgdCode, error: String(err.message).slice(0, 200) });
    }
    if (++done % 10 === 0 || done === gps.length) console.log(`  ${done}/${gps.length} panchayats, ${stats.requests} requests`);
  }));
}

manifest.finishedAt = new Date().toISOString();
manifest.requests = stats.requests;
manifest.retries = stats.retries;
await writeJson(OUT, `${STATE}/manifest.json`, manifest);
const t = manifest.totals;
console.log(`done: ${manifest.panchayats.written} written, ${manifest.panchayats.failed.length} failed, ${stats.requests} requests, ${stats.retries} retries`);
console.log(`  ${t.works} works (${t.worksWithPayments} with payments), ${t.vouchers} vouchers, ${t.withDetails} with details (${t.detailsReused} reused), ${t.lines} payment lines`);
if (manifest.panchayats.failed.length) process.exitCode = 1;
