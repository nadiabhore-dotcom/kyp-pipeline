// eGramSwaraj's public web services (NIC "Web Services Document v3.0"): one
// request returns every work of one local body for one plan year, with its
// status, cost, output type and funding. A local body is a Gram Panchayat (its
// LGD code), a block panchayat (block code) or a district panchayat (district
// code). Checked against the per-work pages on 10,062 works in Bihar and
// Kerala: same works, status, output type, cost and funding on every one.
import { readFileSync } from 'node:fs';
import { getJson } from './portal.mjs';

// Code -> name, learnt from works fetched both ways. A code not listed here
// is resolved by fetching that one work's page instead.
const CODES = JSON.parse(readFileSync(new URL('./ws-codes.json', import.meta.url), 'utf8'));

const ws = (method, state, year, body) => getJson(`/webservice/${method}/${state}/${year}/${body}`, 'index.jsp', 120000);

/** Works, admin approvals and physical progress of one body for one plan year (three requests). */
export async function bodyYear(state, year, body) {
  const [activities, approvals, progress] = await Promise.all([
    ws('getLbApprovedActivityData', state, year, body),
    ws('getLbAdmApprovalData', state, year, body),
    ws('getLbPhysicalProgressData', state, year, body),
  ]);
  return { activities: activities ?? [], approvals: approvals ?? [], progress: progress ?? [] };
}

/**
 * The fields the work page gives (as named there) from a web-service record,
 * or null when one of its codes has no known name.
 */
export function sectionFrom(x) {
  const status = CODES.status[String(x.activityStts)];
  const focusArea = x.focusArea == null ? null : CODES.focusArea[String(x.focusArea)];
  const funds = (x.fundList ?? []).map((f) => ({
    schemeCode: CODES.scheme[String(f.schemeCode)], componentCode: CODES.component[String(f.componentCode)], amountTotal: f.amountTotal,
  }));
  if (!status || (x.focusArea != null && !focusArea) || funds.some((f) => !f.schemeCode || !f.componentCode)) return null;
  return {
    activityCd: x.activityCd, activityName: x.activityName, activityDesc: x.activityDesc, activityStts: status,
    focusArea, totalCost: x.totalCost, fundAllocation: funds, outputTypCd: x.outputTyp, fromWebService: true,
  };
}
