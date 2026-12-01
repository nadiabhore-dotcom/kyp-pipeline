// eGramSwaraj's public web services (NIC "Web Services Document v3.0"): one
// request returns every work of one local body for one plan year, with its
// status, cost, output type and funding. A local body is a Gram Panchayat (its
// LGD code), a block panchayat (block code) or a district panchayat (district
// code). Checked against the per-work pages on 10,062 works in Bihar and
// Kerala: same works, status, output type, cost and funding on every one.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { getJson } from './portal.mjs';
import { CODES } from './ws-codes.mjs';

// Code -> name, learnt from works fetched both ways. A code not listed here
// is resolved by fetching that one work's page instead (see ws-codes.mjs).

const ws = (method, state, year, body) => getJson(`/webservice/${method}/${state}/${year}/${body}`, 'index.jsp', 120000);

/**
 * Works of one body for one plan year, and with withDetails their admin
 * approvals and physical progress too (one request, or three).
 */
export async function bodyYear(state, year, body, withDetails = true) {
  const [activities, approvals, progress] = await Promise.all([
    ws('getLbApprovedActivityData', state, year, body),
    withDetails ? ws('getLbAdmApprovalData', state, year, body) : null,
    withDetails ? ws('getLbPhysicalProgressData', state, year, body) : null,
  ]);
  return { activities: activities ?? [], approvals: approvals ?? [], progress: progress ?? [], withDetails };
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

/**
 * Learns code names from a work read both ways, so the next work with the
 * same code needs no page. Funding lines are paired only when their amounts
 * tell them apart.
 */
export function learn(x, section) {
  let learnt = 0;
  const put = (table, code, name) => {
    if (code == null || !name || CODES[table][String(code)]) return;
    CODES[table][String(code)] = String(name).trim();
    learnt++;
  };
  put('status', x.activityStts, section.activityStts && String(section.activityStts).trim().toUpperCase());
  put('focusArea', x.focusArea, section.focusArea);
  const a = [...(x.fundList ?? [])].sort((p, q) => q.amountTotal - p.amountTotal);
  const b = [...(section.fundAllocation ?? [])].sort((p, q) => q.amountTotal - p.amountTotal);
  const distinct = new Set(a.map((f) => Number(f.amountTotal))).size === a.length;
  if (a.length && a.length === b.length && distinct && a.every((f, i) => Number(f.amountTotal) === Number(b[i].amountTotal))) {
    a.forEach((f, i) => { put('scheme', f.schemeCode, b[i].schemeCode); put('component', f.componentCode, b[i].componentCode); });
  }
  return learnt;
}

/** Codes learnt on earlier runs on this machine (kept beside the output). */
export function loadLearnt(path) {
  try {
    const saved = JSON.parse(readFileSync(path, 'utf8'));
    for (const t of Object.keys(CODES)) for (const [k, v] of Object.entries(saved[t] ?? {})) CODES[t][k] ??= v;
  } catch { /* none yet */ }
}
export function saveLearnt(path) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(CODES));
}

/** Which codes of a record have no known name, e.g. ['status:185']. */
export function unknownCodes(x) {
  const out = [];
  if (!CODES.status[String(x.activityStts)]) out.push(`status:${x.activityStts}`);
  if (x.focusArea != null && !CODES.focusArea[String(x.focusArea)]) out.push(`focusArea:${x.focusArea}`);
  for (const f of x.fundList ?? []) {
    if (!CODES.scheme[String(f.schemeCode)]) out.push(`scheme:${f.schemeCode}`);
    if (!CODES.component[String(f.componentCode)]) out.push(`component:${f.componentCode}`);
  }
  return [...new Set(out)];
}

/**
 * The work page fields when its page can't be had (the portal answers some
 * works, such as status 185 in Madhya Pradesh, with an HTML page): known
 * names as usual, unknown ones as "CODE <n>", listed in codesUnresolved.
 */
export function fallbackSection(x) {
  const name = (table, code) => code == null ? null : CODES[table][String(code)] ?? `CODE ${code}`;
  return {
    activityCd: x.activityCd, activityName: x.activityName, activityDesc: x.activityDesc, activityStts: name('status', x.activityStts),
    focusArea: name('focusArea', x.focusArea), totalCost: x.totalCost,
    fundAllocation: (x.fundList ?? []).map((f) => ({ schemeCode: name('scheme', f.schemeCode), componentCode: name('component', f.componentCode), amountTotal: f.amountTotal })),
    outputTypCd: x.outputTyp, fromWebService: true, codesUnresolved: unknownCodes(x),
  };
}
