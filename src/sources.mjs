// The CAPTCHA-free eGramSwaraj endpoints, returned as the portal sends them.
import { getJson, fy } from './portal.mjs';

const XVFC = '3287'; // XV Finance Commission
const recExp = (state, y) => `finYear=${fy(y)}&schemeCode=${XVFC}&stateCode=${state}`;

/** Districts (Zila Parishads) of a state. Their codes are eGramSwaraj's own, not LGD's. */
export async function districts(state, y) {
  const rows = (await getJson(`/recExpZpNew.do?${recExp(state, y)}`, 'RecExpReportNew.do')) ?? [];
  return rows.map((r) => ({ code: String(r.lBCode), name: r.localBodyNameEnglish ?? null }));
}

/**
 * Gram Panchayats of a district that kept XV Finance Commission accounts that
 * year. Gotcha: in these rows bp* describes the panchayat itself (bpCode is
 * its LGD code) and zp* describes its block.
 */
export async function panchayats(state, districtCode, y) {
  const rows = (await getJson(`/recExpVpNew.do?${recExp(state, y)}&districtCode=${districtCode}`, 'RecExpReportNew.do')) ?? [];
  return rows;
}

/** Fund flow rows of all three tiers for one financial year, raw. GP rows are grouped by district. */
export async function fundFlows(state, y, districtCodes) {
  const zp = (await getJson(`/recExpZpNew.do?${recExp(state, y)}`, 'RecExpReportNew.do')) ?? [];
  const bp = (await getJson(`/recExpBpNew.do?${recExp(state, y)}`, 'RecExpReportNew.do')) ?? [];
  const lists = await Promise.all(districtCodes.map((d) => panchayats(state, d, y)));
  const gpByDistrict = Object.fromEntries(districtCodes.map((d, i) => [d, lists[i]]));
  return { zp, bp, gpByDistrict };
}

/** Payment vouchers of one Gram Panchayat in one financial year, one per vId. */
export async function vouchers(state, lgdCode, y) {
  const list = (await getJson(`/getGPVoucherDetailsData.do?finYear=${fy(y)}&stateId=${state}&lgdCode=${lgdCode}`, 'voucherDetailsHeadTierWise.do')) ?? [];
  return [...new Map(list.map((v) => [String(v.vId), v])).values()];
}

/** Who was paid, for what, and who prepared and approved it, for one voucher. */
export function voucherDetail(state, lgdCode, financialYear, vId) {
  return getJson(`/getPayVoucherDetails.do?finYear=${financialYear}&expVid=${vId}&stateCode=${state}&localBodyCode=${lgdCode}`, 'getPaymentVoucherDetails.do');
}
