// Fetch one state's panchayat finance records from eGramSwaraj into files.
//
//   node --env-file=.env src/run.mjs --state 10 [--years 2020-2025] [--plan-years 2020-2025]
//        [--districts 188,189] [--max-panchayats 50] [--concurrency 16] [--out out] [--skip-details] [--skip-payments] [--defer-rare]
//
// --years and --plan-years are starting years (2024 means 2024-2025).
// Per body: its works, approvals and progress from the public web service
// (three requests per plan year), payment rows of started works, and the details of every voucher those payments
// name. Responses are kept as the portal sends them, sensitive fields sealed.
// A failed body keeps its previous file. Logs carry codes and counts only.
//
// Re-runs only fetch what can have changed (--full fetches everything):
// - a body's payment totals for this year and last come from the fund-flow
//   report (one request per district). If they moved, its active works and
//   recently planned works are fetched again;
// - otherwise each work is checked again once a month (--refresh-days),
//   spread over a week so a body's works don't all fall due together;
// - plan lists of this plan year and last are always fetched, older ones
//   monthly; new works are always fetched; voucher details are never
//   fetched twice.
import { districts, fundFlows, voucherDetail } from './sources.mjs';
import { gpPlans, upperPlans, payments, isStarted, vouchersOf } from './works.mjs';
import { bodyYear, sectionFrom, learn, loadLearnt, saveLearnt, unknownCodes, fallbackSection } from './webservice.mjs';
import { join } from 'node:path';
import { setConcurrency, stats, fy, getJson } from './portal.mjs';
import { keepVoucherDetail, SEALED_LINE_FIELDS } from './fields.mjs';
import { readJsonGz, writeJsonGz, writeJson } from './store.mjs';
import { ACTIVE, isDue, sameMoney as sameMoneyIn } from './refresh.mjs';
import { r2FromEnv } from './r2.mjs';
import { gunzipSync } from 'node:zlib';

// A crash (a dropped connection while listing districts, say) exits 2, so the
// cycle never mistakes it for exit 1, "done with some bodies failed"
const crash = (err) => { console.error(String(err?.stack ?? err)); process.exit(2); };
process.on('uncaughtException', crash);
process.on('unhandledRejection', crash);

const FORMAT = 4; // 4: works from the web service (wsYears); 3: one file per body under body
const args = process.argv.slice(2);
const opt = (name, fallback) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : fallback; };
const STATE = opt('state');
if (!/^\d{1,2}$/.test(STATE ?? '')) { console.error('--state <code> is required, e.g. --state 10'); process.exit(2); }
const OUT = opt('out', 'out');
// --remote-cache: when this machine has no copy of a body, read the one another
// machine stored in R2 (under --prefix), so work is never repeated across machines
const PREFIX = opt('prefix', '');
let remote = null;
if (args.includes('--remote-cache')) { try { remote = r2FromEnv(); } catch { remote = null; } }
async function storedCopy(rel) {
  const local = await readJsonGz(OUT, `${STATE}/${rel}`);
  if (local || !remote) return local;
  try {
    const bytes = await remote.get(`${PREFIX}${STATE}/${rel}`);
    return bytes ? JSON.parse(gunzipSync(bytes).toString('utf8')) : null;
  } catch { return null; } // no remote copy reachable: fetch as if new
}
const SKIP_DETAILS = args.includes('--skip-details');
// --skip-payments: works only, no payment rows (a later run without it fetches them)
const SKIP_PAYMENTS = args.includes('--skip-payments');
// --defer-rare: abandoned, under-approval and acquisition works (almost never
// paid: 214 of 68,577 in Bihar and Kerala) wait for the next full pass
const DEFER_RARE = args.includes('--defer-rare');
const RARELY_PAID = /^(WORK ABANDONED|UNDER APPROVAL|ACQUISITION)$/i;
const MAX_GPS = Number(opt('max-panchayats', 0)) || Infinity;
const FULL = args.includes('--full');
const REFRESH_DAYS = Number(opt('refresh-days', 30));
const BODY_LIMIT_MS = Number(opt('body-limit-min', 15)) * 60e3;
setConcurrency(Number(opt('concurrency', 16)));

const ist = new Date(Date.now() + 330 * 60 * 1000);
const currentFy = ist.getUTCMonth() >= 3 ? ist.getUTCFullYear() : ist.getUTCFullYear() - 1;
const span = (spec) => { const [a, b] = spec.split('-').map(Number); return Array.from({ length: b - a + 1 }, (_, i) => a + i); };
const YEARS = span(opt('years', `2020-${currentFy}`));
const PLAN_YEARS = span(opt('plan-years', `2020-${currentFy}`));

// Money moves in this financial year and the last; a body whose payment totals
// for those years are unchanged has made no new payments
const MONEY_YEARS = [fy(currentFy - 1), fy(currentFy)];
const money = new Map(); // "<tier>:<code>" -> { "<financial year>": total paid }
const noteMoney = (tier, code, year, r) => {
  if (!MONEY_YEARS.includes(year)) return;
  const k = `${tier}:${code}`;
  const paid = Number(r.totPaymentAmount ?? ((+r.tiedPaymentAmount || 0) + (+r.untiedPaymentAmount || 0)));
  money.set(k, { ...(money.get(k) ?? {}), [year]: paid });
};
const sameMoney = (a, b) => sameMoneyIn(a, b, MONEY_YEARS);
const due = (retrievedAt, code) => isDue(retrievedAt, code, REFRESH_DAYS);

const balances = (r) => ['tied', 'untied'].every((p) =>
  Math.abs((+r[`${p}Ob`] || 0) + (+r[`${p}ReceiptDirect`] || 0) + (+r[`${p}ReceiptAuto`] || 0) - (+r[`${p}PaymentAmount`] || 0) - (+r[`${p}Ub`] || 0)) <= 1);

const manifest = {
  format: FORMAT, state: STATE, startedAt: new Date().toISOString(), years: YEARS.map(fy), planYears: PLAN_YEARS.map(fy),
  sealedFields: SEALED_LINE_FIELDS, fundFlows: {}, totals: {}, failed: [], files: {},
};

// 1. Districts and fund flows (a few requests per year)
const wanted = opt('districts')?.split(',');
const allDistricts = await districts(STATE, YEARS.at(-1));
const scope = wanted ? allDistricts.filter((d) => wanted.includes(d.code)) : allDistricts;
manifest.districts = scope.map((d) => d.code);
console.log(`state ${STATE}: ${scope.length} districts, fund-flow years ${YEARS.map(fy).join(', ')}`);

const panchayatIndex = new Map(); // LGD code -> where it sits
// The money years are always fetched too (a few requests each), so the
// "has money moved" check works even when --years leaves them out
const FLOW_YEARS = [...new Set([...YEARS, currentFy - 1, currentFy])].sort((a, b) => a - b);
manifest.fundFlowYears = FLOW_YEARS.map(fy);
for (const y of FLOW_YEARS) {
  const ff = await fundFlows(STATE, y, scope.map((d) => d.code));
  const gpRows = Object.values(ff.gpByDistrict).flat();
  for (const r of ff.zp) noteMoney('ZILA_PARISHAD', r.lBCode, fy(y), r);
  for (const r of ff.bp) noteMoney('PANCHAYAT_SAMITI', r.bpCode, fy(y), r);
  for (const r of gpRows) noteMoney('GRAM_PANCHAYAT', r.bpCode, fy(y), r);
  for (const [districtCode, rows] of Object.entries(ff.gpByDistrict)) {
    for (const r of rows) panchayatIndex.set(String(r.bpCode), {
      lgdCode: String(r.bpCode), name: r.bpName ?? null, blockCode: String(r.zpCode ?? ''), blockName: r.zpName ?? null,
      districtCode, districtName: scope.find((d) => d.code === districtCode)?.name ?? null,
    });
  }
  // Statewide rows in one file, panchayat rows in one file per district, so
  // runs over different districts never overwrite each other's rows
  const at = new Date().toISOString();
  const upperRel = `fund-flows/${fy(y)}/upper.json.gz`;
  manifest.files[upperRel] = await writeJsonGz(OUT, `${STATE}/${upperRel}`, { format: FORMAT, state: STATE, financialYear: fy(y), retrievedAt: at, zp: ff.zp, bp: ff.bp });
  for (const [districtCode, rows] of Object.entries(ff.gpByDistrict)) {
    const rel = `fund-flows/${fy(y)}/districts/${districtCode}.json.gz`;
    manifest.files[rel] = await writeJsonGz(OUT, `${STATE}/${rel}`, { format: FORMAT, state: STATE, financialYear: fy(y), districtCode, retrievedAt: at, gp: rows });
  }
  manifest.fundFlows[fy(y)] = { zp: ff.zp.length, bp: ff.bp.length, gp: gpRows.length, unbalanced: [...ff.zp, ...ff.bp, ...gpRows].filter((r) => !balances(r)).length };
  console.log(`  fund flows ${fy(y)}: ${ff.zp.length} ZP, ${ff.bp.length} PS, ${gpRows.length} GP rows`);
}

// 2. Plans: Gram Panchayats, Panchayat Samitis and Zila Parishads in scope
const TIERS = (opt('tiers', 'gp,ps,zp')).split(',');
const districtCodes = scope.map((d) => d.code);
const bodies = []; // { tier, unit, body, plans, rel }
if (TIERS.includes('gp')) {
  const plansByGp = await gpPlans(STATE, PLAN_YEARS, districtCodes);
  for (const [gp, plans] of plansByGp) if (!panchayatIndex.has(gp)) {
    const raw = plans[0].raw;
    panchayatIndex.set(gp, { lgdCode: gp, name: raw.gp_nam ?? null, blockCode: String(raw.parent_cd ?? ''), blockName: raw.parent_name ?? null, districtCode: String(raw.zp_cd ?? ''), districtName: raw.zp_name ?? null });
  }
  const gps = [...panchayatIndex.values()].slice(0, MAX_GPS);
  for (const gp of gps) bodies.push({ tier: 'GRAM_PANCHAYAT', unit: gp.lgdCode, body: { tier: 'GRAM_PANCHAYAT', code: gp.lgdCode, ...gp }, plans: plansByGp.get(gp.lgdCode) ?? [], rel: `panchayats/${gp.lgdCode}.json.gz` });
}
const UPPER = [
  { key: 'ps', tier: 'PANCHAYAT_SAMITI', level: 2, dir: 'samitis' },
  { key: 'zp', tier: 'ZILA_PARISHAD', level: 1, dir: 'zila-parishads' },
];
for (const { key, tier, level, dir } of UPPER) {
  if (!TIERS.includes(key)) continue;
  for (const [code, b] of await upperPlans(STATE, PLAN_YEARS, districtCodes, level)) {
    bodies.push({ tier, unit: code, body: b.body, plans: b.plans, rel: `${dir}/${code}.json.gz` });
  }
}
const count = (t) => bodies.filter((b) => b.tier === t).length;
console.log(`bodies: ${count('GRAM_PANCHAYAT')} panchayats, ${count('PANCHAYAT_SAMITI')} samitis, ${count('ZILA_PARISHAD')} zila parishads (plan years ${PLAN_YEARS.map(fy).join(', ')})`);

// Code names learnt on earlier runs here, so each new code costs one page once
const LEARNT = join(OUT, 'learnt-codes.json');
loadLearnt(LEARNT);

// 3. Each body: works, payments, voucher details
const totals = (tier) => (manifest.totals[tier] ??= {
  bodies: 0, moneyMoved: 0, pagesFetched: 0, codesUnresolved: 0, paymentsSkipped: 0, works: 0, worksFetched: 0, worksReused: 0, worksFailed: 0, worksListed: 0,
  listsFetched: 0, listsReused: 0, listsFailed: 0, detailsFailed: 0,
  worksWithPayments: 0, vouchers: 0, withDetails: 0, detailsReused: 0, lines: 0,
});
manifest.totals = {};
manifest.failed = [];

async function fetchBody({ tier, unit, body, plans, rel }) {
  const stored = await storedCopy(rel);
  // Format 3 copies still give their payments and voucher details
  const prev = stored?.format === FORMAT || stored?.format === 3 ? stored : null;
  const prevVouchers = prev?.vouchers ?? {};
  // Counted here and added to the run's totals only once the file is saved
  const c = { moneyMoved: 0, pagesFetched: 0, codesUnresolved: 0, paymentsSkipped: 0, listsFetched: 0, listsReused: 0, listsFailed: 0, worksFetched: 0, worksReused: 0, worksFailed: 0, worksListed: 0, detailsReused: 0, detailsFailed: 0 };
  const moneyNow = money.get(`${tier}:${unit}`) ?? null;
  const moneyMoved = FULL || !sameMoney(moneyNow, prev?.money);
  if (moneyMoved) c.moneyMoved++;
  const recent = (planYear) => planYear >= MONEY_YEARS[0];

  // Works come from the public web service: three requests per plan year
  // give every work of the body with its status, cost and funding, plus its
  // approvals and physical progress. Plan years of this year and last are
  // asked every run, older ones when due or when money moved.
  const years = [...new Set(plans.map((p) => p.planYear))].sort();
  // Only the date of each year's check is kept; the works hold what was read
  const wsYears = {};
  const fetched = {};
  const keepOld = new Set(); // plan years whose stored works are kept as they are
  for (const planYear of years) {
    const old = prev?.wsYears?.[planYear];
    if (!FULL && old && !(old.paymentsPending && !SKIP_PAYMENTS && (old.paymentsPending !== 'rare' || !DEFER_RARE)) && !recent(planYear) && !moneyMoved && !due(old.retrievedAt, `${unit}:${planYear}`)) { wsYears[planYear] = old; keepOld.add(planYear); c.listsReused++; continue; }
    try {
      // The works-only pass asks for the works alone; approvals and progress
      // come with the payments, when the year is read again
      fetched[planYear] = await bodyYear(STATE, planYear.slice(0, 4), unit, !SKIP_PAYMENTS);
      // A year read with --skip-payments is read again by the next run that fetches payments
      wsYears[planYear] = { retrievedAt: new Date().toISOString(), works: fetched[planYear].activities.length, };
      c.listsFetched++;
    } catch {
      c.listsFailed++;
      if (old) { wsYears[planYear] = old; keepOld.add(planYear); }
    }
  }
  const works = {};
  const vouchers = {};
  const noteVouchers = (code, w) => {
    for (const v of vouchersOf(w)) {
      const key = `${v.finyear}|${v.vId}`;
      vouchers[key] ??= { ...v, viaWorks: [] };
      vouchers[key].viaWorks.push(code);
    }
  };
  // Not due, or the request failed: the year's stored works stand (a format 3
  // copy has none for the web service's years, so those are always asked)
  // Works of plan years this run does not cover (--plan-years) are kept too
  const covered = new Set(PLAN_YEARS.map(fy));
  for (const [code, w] of Object.entries(prev?.works ?? {})) {
    const y = w.plan?.planYear;
    if ((keepOld.has(y) || !covered.has(y)) && !works[code]) { works[code] = w; c.worksReused++; noteVouchers(code, w); }
  }
  for (const [y, v] of Object.entries(prev?.wsYears ?? {})) if (!covered.has(y)) wsYears[y] = v;
  const jobs = [];
  for (const [planYear, y] of Object.entries(fetched)) {
    const approvals = new Map(y.approvals.map((a) => [String(a.activityCd), a]));
    const progress = new Map(y.progress.map((p) => [String(p.activityCd), p]));
    for (const x of y.activities) {
      const code = String(x.activityCd);
      if (code in works) continue; // listed in two plan years: the earlier one holds it
      works[code] = null;
      // Not asked this time: keep what was stored
      const old = prev?.works?.[code];
      jobs.push({ code, planYear, x, approval: y.withDetails ? approvals.get(code) ?? null : old?.approval ?? null, progress: y.withDetails ? progress.get(code) ?? null : old?.progress ?? null });
    }
  }
  // A code with no known name: that work's page names it, and the name is
  // learnt, so one page usually covers every later work with the same code.
  // Done one at a time, before the parallel part, so learning can take effect.
  // A code whose page failed once is not asked for again in this body: some
  // works (status 185 in Madhya Pradesh) only ever get an HTML page back.
  const noPage = new Set();
  for (const j of jobs) {
    if (sectionFrom(j.x)) continue;
    const unknown = unknownCodes(j.x);
    if (unknown.length && unknown.every((k) => noPage.has(k))) continue;
    try { j.page = await getJson(`/activitySectionData.do?activityCd=${j.code}`); c.pagesFetched++; } catch { j.page = null; }
    if (j.page) learn(j.x, j.page); else for (const k of unknown) noPage.add(k);
  }
  const pendingYears = new Set(); // years with works whose payments wait for a later run
  await Promise.all(jobs.map(async ({ code, planYear, x, approval, progress, page }) => {
    const old = prev?.works?.[code];
    const oldStatus = String(old?.section?.activityStts ?? '').trim();
    // Without a page, the work is kept from the web service with its unknown codes marked
    const section = sectionFrom(x) ?? page ?? fallbackSection(x);
    if (section.codesUnresolved) c.codesUnresolved++;
    const status = String(section.activityStts ?? '').trim();
    // A status with no known name may be a started one: its payments are asked for too
    const mayBePaid = isStarted(status) || (section.codesUnresolved ?? []).some((k) => k.startsWith('status:'));
    let expenditure = null;
    if (mayBePaid) {
      const changed = status.toUpperCase() !== oldStatus.toUpperCase();
      const fetchIt = FULL || !old?.expenditure || changed || due(old.paymentsAt ?? old.retrievedAt, code) || (moneyMoved && (ACTIVE.test(status) || recent(planYear)));
      const defer = SKIP_PAYMENTS || (DEFER_RARE && RARELY_PAID.test(status) && !old?.expenditure);
      if (fetchIt && defer) { expenditure = old?.expenditure ?? null; c.paymentsSkipped++; if (!expenditure) pendingYears.add(planYear); }
      else if (fetchIt) {
        try { expenditure = await payments(STATE, code, planYear, unit, section.outputTypCd); c.worksFetched++; } catch { expenditure = null; }
        if (!expenditure) { c.worksFailed++; expenditure = old?.expenditure ?? null; }
      } else { expenditure = old.expenditure; c.worksReused++; }
    } else c.worksListed++;
    const fresh = expenditure && expenditure !== old?.expenditure;
    const w = { plan: { planCode: String(x.planCode), planYear }, retrievedAt: new Date().toISOString(), section, approval, progress, expenditure, paymentsAt: fresh ? new Date().toISOString() : (old?.paymentsAt ?? old?.retrievedAt ?? null) };
    works[code] = w;
    noteVouchers(code, w);
  }));
  for (const [k, w] of Object.entries(works)) if (!w) delete works[k];
  // Such a year is read again by the next run that fetches those payments
  // ('all' after a works-only run, 'rare' when only rarely-paid works wait)
  for (const y of pendingYears) if (wsYears[y]) wsYears[y] = { ...wsYears[y], paymentsPending: SKIP_PAYMENTS ? 'all' : 'rare' };
  await Promise.all(Object.entries(vouchers).map(async ([key, v]) => {
    const old = prevVouchers?.[key];
    if (old?.details) { v.details = old.details; v.detailsRetrievedAt = old.detailsRetrievedAt; c.detailsReused++; return; }
    if (SKIP_DETAILS) return;
    // One voucher the portal can't answer must not cost the whole body
    try {
      v.details = keepVoucherDetail(await voucherDetail(STATE, unit, v.finyear, v.vId));
      v.detailsRetrievedAt = new Date().toISOString();
    } catch (err) {
      v.details = null;
      v.detailsError = String(err.message).slice(0, 120);
      c.detailsFailed++;
    }
  }));

  const file = await writeJsonGz(OUT, `${STATE}/${rel}`, { format: FORMAT, state: STATE, retrievedAt: new Date().toISOString(), body, money: moneyNow, wsYears, works, vouchers });
  manifest.files[rel] = file;
  const t = totals(tier);
  for (const [k, n] of Object.entries(c)) t[k] += n;
  t.bodies++;
  t.works += Object.keys(works).length;
  t.worksWithPayments += Object.values(works).filter((w) => w.expenditure?.probe?.length).length;
  for (const v of Object.values(vouchers)) {
    t.vouchers++;
    if (v.details) { t.withDetails++; t.lines += v.details.paymentDetails?.length ?? 0; }
  }
}

// A rolling pool: a new body starts as soon as one finishes, so a slow body
// never leaves the request slots idle (fixed batches waited for their slowest)
let done = 0, next = 0;
await Promise.all(Array.from({ length: 25 }, async () => {
  while (next < bodies.length) {
    const b = bodies[next++];
    // A failed body keeps its previous file; the run reports it
    // A body that runs past 15 minutes is given up on (it keeps its previous
    // file and is fetched again next run), so one stuck body can't hold a district
    let limit;
    const watchdog = new Promise((_, reject) => { limit = setTimeout(() => reject(new Error('body took over 15 minutes; left for the next run')), BODY_LIMIT_MS); });
    try { await Promise.race([fetchBody(b), watchdog]); } catch (err) { manifest.failed.push({ tier: b.tier, code: b.unit, error: String(err.message).slice(0, 200) }); }
    finally { clearTimeout(limit); }
    // Retries are the portal pushing back: the signal to slow down
    if (++done % 10 === 0 || done === bodies.length) console.log(`  ${done}/${bodies.length} bodies, ${stats.requests} requests, ${stats.retries} retries`);
  }
}));

saveLearnt(LEARNT);
manifest.finishedAt = new Date().toISOString();
manifest.requests = stats.requests;
manifest.retries = stats.retries;
await writeJson(OUT, `${STATE}/manifest.json`, manifest);
console.log(`done: ${manifest.failed.length} failed, ${stats.requests} requests, ${stats.retries} retries, eased off ${stats.slowdowns} time(s)`);
for (const [tier, t] of Object.entries(manifest.totals)) {
  console.log(`  ${tier}: ${t.bodies} bodies (${t.moneyMoved} with money moved), ${t.works} works (${t.worksFetched} payments fetched, ${t.worksReused} reused, ${t.worksListed} not started, ${t.paymentsSkipped} payments left for later, ${t.pagesFetched} pages for unknown codes, ${t.codesUnresolved} with codes unresolved, ${t.worksFailed} failed; ${t.worksWithPayments} with payments), body-years ${t.listsFetched} fetched, ${t.listsReused} reused, ${t.listsFailed} failed`);
  console.log(`  ${''.padEnd(tier.length)}  ${t.vouchers} vouchers, ${t.withDetails} with details (${t.detailsReused} reused, ${t.detailsFailed} failed), ${t.lines} lines`);
}
// Exit as soon as the output is flushed: idle keep-alive connections and
// timers otherwise kept the process alive for minutes after the work was done
process.stdout.write('', () => process.exit(manifest.failed.length ? 1 : 0));
