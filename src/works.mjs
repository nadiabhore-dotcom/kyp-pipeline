// Works route: plans -> works -> each work's payments -> voucher IDs. All of it
// is CAPTCHA-free; the per-panchayat voucher list is not (since late 2026).
import { getJson, fy } from './portal.mjs';

const STARTED = /^(WORK COMPLETED|WORK ONGOING|WORK SUSPENDED|ACQUISITION|WORK ABANDONED|UNDER APPROVAL)$/i;

/** Gram Panchayat plans per plan year, grouped by the panchayat's LGD code (gp_cd). */
export async function gpPlans(state, planYears, districtCodes) {
  const want = new Set(districtCodes.map(String));
  const byGp = new Map();
  for (const y of planYears) {
    const parents = ((await getJson(`/getPlanZpData.do?stateCd=${state}&planYr=${y}&level=3`)) ?? []).filter((r) => want.has(String(r.zp_cd)));
    const lists = await Promise.all(parents.map((r) =>
      getJson(`/getPlanVpData.do?planYr=${y}&stateCd=${state}&zpCd=${r.zp_cd}&bpCd=${r.parent_cd || 0}&typCd=${r.local_body_typ_cd}&level=3`)));
    for (const p of lists.flat()) {
      if (!p?.plan_cd || !p.gp_cd) continue;
      const gp = String(p.gp_cd);
      if (!byGp.has(gp)) byGp.set(gp, []);
      byGp.get(gp).push({ planCode: String(p.plan_cd), planYear: fy(y), raw: p });
    }
  }
  return byGp;
}

/** Activity codes listed in a plan. Entries end in "(<code>)". */
export async function activityCodes(planCode) {
  const list = (await getJson(`/getActivityList.do?planCd=${planCode}&activityStts=0`)) ?? [];
  return list.map((e) => (String(e).match(/\((\d+)\)\s*$/) ?? [])[1]).filter(Boolean);
}

/**
 * The plan's works list can be filtered by status (codes from the portal's own
 * planWiseActivitiesDetails page, checked against stored work pages: each list
 * returned exactly the works with that status; 173 and 179 were found by
 * probing plans holding an ACQUISITION and a WORK SUSPENDED work). Works in none
 * of these lists have not started.
 */
export const STARTED_LISTS = { 173: 'ACQUISITION', 174: 'UNDER APPROVAL', 176: 'WORK ONGOING', 178: 'WORK COMPLETED', 179: 'WORK SUSPENDED', 180: 'WORK ABANDONED' };

const parseEntry = (e) => {
  const m = String(e).match(/^([\s\S]*)\((\d+)\)\s*$/);
  return m ? { code: m[2], name: m[1].trim() } : null;
};

/**
 * A plan's works: every code, each one's name from the list, and, with
 * withStatus, which ones have started and in what status. Seven requests with
 * status, one without.
 */
export async function planList(planCode, withStatus) {
  const all = ((await getJson(`/getActivityList.do?planCd=${planCode}&activityStts=0`)) ?? []).map(parseEntry).filter(Boolean);
  const out = { codes: all.map((a) => a.code), names: Object.fromEntries(all.map((a) => [a.code, a.name])), started: null };
  if (!withStatus) return out;
  out.started = {};
  for (const [stts, label] of Object.entries(STARTED_LISTS)) {
    for (const a of ((await getJson(`/getActivityList.do?planCd=${planCode}&activityStts=${stts}`)) ?? []).map(parseEntry).filter(Boolean)) out.started[a.code] = label;
  }
  return out;
}

/**
 * One work, raw: its page, approval and progress where they exist, and its
 * payment rows. Payment rows carry v_id and finyear, the keys for voucher details.
 */
export async function work(state, code, planYear, unitCode) {
  const section = await getJson(`/activitySectionData.do?activityCd=${code}`).catch(() => null);
  if (!section) return null;
  const status = String(section.activityStts ?? '').trim();
  const started = STARTED.test(status);
  const approval = started ? await getJson(`/admApprovalSectionData.do?activityCd=${code}`).catch(() => null) : null;
  const progress = /^WORK COMPLETED$/i.test(status) ? await getJson(`/physicalProgressSectionData.do?activityCd=${code}`).catch(() => null) : null;
  const expenditure = started ? await payments(state, code, planYear, unitCode, section.outputTypCd) : null;
  return { section, approval, progress, expenditure };
}

export const isStarted = (status) => STARTED.test(String(status ?? '').trim());

/**
 * A work's payment rows, two ways: without output type, every payment line
 * (older lines carry v_id 0); with it, the lines that name their voucher (v_id).
 * The second is only asked when the first finds payments.
 */
export async function payments(state, code, planYear, unitCode, outputTypCd) {
  const base = `/expenditureDetails.do?activityCd=${code}&planYr=${planYear.slice(0, 4)}&stateCd=${state}&plnUntCd=${unitCode}`;
  const probe = (await getJson(`${base}&outputType=0`)) ?? [];
  if (!probe.length || outputTypCd == null) return { probe, typed: [] };
  // Some works answer the typed query with an HTML page: keep the probe's rows then
  try {
    return { probe, typed: (await getJson(`${base}&outputType=${outputTypCd}`, 'planWiseActivitiesDetails.do', 120000)) ?? [] };
  } catch (err) {
    return { probe, typed: [], typedError: String(err.message).slice(0, 120) };
  }
}

/** Distinct vouchers named in a work's payment rows. */
export function vouchersOf(w) {
  const rows = [...(w?.expenditure?.typed ?? []), ...(w?.expenditure?.probe ?? [])];
  const out = new Map();
  for (const r of rows) {
    if (!r.v_id) continue;
    // Some rows lack finyear; the voucher number carries it ("XVFC/2024-25/P/344")
    const fromNo = String(r.voucherno ?? '').match(/(\d{4})-(\d{2})/);
    const finyear = r.finyear ? String(r.finyear) : fromNo ? `${fromNo[1]}-${Number(fromNo[1]) + 1}` : null;
    if (finyear) out.set(`${finyear}|${r.v_id}`, { finyear, vId: String(r.v_id) });
  }
  return [...out.values()];
}

/**
 * Panchayat Samiti (level 2) or Zila Parishad (level 1) plans per plan year,
 * grouped by the body's own code: a Samiti's is its block code (parent_cd), a
 * Zila Parishad's is its district code (zp_cd). Those same codes are the
 * plan unit for its works' payments and the local body code for voucher details.
 */
export async function upperPlans(state, planYears, districtCodes, level) {
  const want = new Set(districtCodes.map(String));
  const bodies = new Map();
  for (const y of planYears) {
    const parents = ((await getJson(`/getPlanZpData.do?stateCd=${state}&planYr=${y}&level=${level}`)) ?? []).filter((r) => want.has(String(r.zp_cd)));
    const lists = await Promise.all(parents.map((r) =>
      getJson(`/getPlanDetails.do?stateCd=${state}&planYr=${y}&level=${level}&zpCd=${r.zp_cd}&bpCd=${level === 2 ? (r.parent_cd || 0) : 0}&typCd=${r.local_body_typ_cd}`)));
    for (const p of lists.flat()) {
      if (!p?.plan_cd) continue;
      const code = String(level === 2 ? p.parent_cd : p.zp_cd);
      if (!code || code === 'null' || code === 'undefined' || (level === 2 && code === '0')) continue;
      if (!bodies.has(code)) bodies.set(code, {
        body: level === 2
          ? { tier: 'PANCHAYAT_SAMITI', code, name: p.parent_name ?? null, districtCode: String(p.zp_cd), districtName: p.zp_name ?? null }
          : { tier: 'ZILA_PARISHAD', code, name: p.zp_name ?? null, districtCode: code, districtName: p.zp_name ?? null },
        plans: [],
      });
      bodies.get(code).plans.push({ planCode: String(p.plan_cd), planYear: fy(y), raw: p });
    }
  }
  return bodies;
}
