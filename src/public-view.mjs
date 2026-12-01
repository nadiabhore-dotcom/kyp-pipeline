// What the public website may show, and nothing more. Both the pipeline (for
// the summary files) and the website (for each body's page) use this module,
// so the rules live in one place:
// - every payee is named as eGramSwaraj publishes it, and marked as a firm or
//   body (ORGANISATION) or a person (INDIVIDUAL; names in scripts the rule does
//   not know count as individuals). Payee names are for a body's payment pages
//   only: the website keeps them out of its search and out of search engines
//   (decided 1 December 2026, replacing the earlier rule of hiding individuals);
// - officials who prepared and approved a payment (Maker and Checker) are
//   shown by name and role, as eGramSwaraj shows them;
// - bank account numbers and officials' phone numbers stay sealed and are
//   never read here; nothing else from the sealed block is used.
// Field names follow eGramSwaraj's own terms (Opening Balance, Receipts,
// Payments, Closing Balance; Tied and Untied grants).

const ORGANISATION = new RegExp(`\\b(${[
  'ENTERPRISES?', 'TRADERS?', 'TRADING', 'CONSTRUCTIONS?', 'UDYOG', 'AGENC(Y|IES)', 'SUPPL(Y|IERS?)', 'STORES?', 'BHANDAR',
  'PVT', 'PRIVATE', 'LTD', 'LIMITED', 'CORPORATION', 'COMPANY', 'INDUSTR(Y|IES)', 'WORKS', 'SERVICES?', 'SOLUTIONS?',
  'CENTRE', 'CENTER', 'HARDWARES?', 'ELECTRICALS?', 'ELECTRONICS', 'BUILDERS?', 'CONTRACTORS?', 'ASSOCIATES',
  'SONS', 'BROTHERS', 'MART', 'EMPORIUM', 'SHOP', 'DEPOT', 'FIRM', 'TECHNOLOG(Y|IES)', 'SYSTEMS?', 'INFRA\\w*',
  'BANK', 'POST OFFICE', 'DEPARTMENT', 'INCOME TAX', 'GST', 'TDS', 'BSPHCL', 'NBPDCL', 'SBPDCL', 'BSNL', 'SAMITI',
  'SOCIETY', 'TRUST', 'COMMITTEE', 'NIGAM', 'BOARD', 'OFFICE', 'GOVT', 'GOVERNMENT', 'EENT', 'BRICKS?', 'CEMENT',
  'STEELS?', 'MOTORS', 'AUTOMOBILES?', 'PRINTERS?', 'PRESS', 'MEDICALS?', 'PHARMA\\w*', 'CHEMISTS?', 'SOLAR',
  'STATIONERS?', 'STATIONERY', 'FURNITURES?', 'TENT HOUSE', 'DECORATORS?', 'CATERERS?', 'TRAVELS', 'TRANSPORTS?',
].join('|')})\\b|एंटरप्राइज|ट्रेडर्स|उद्योग|भंडार|कंस्ट्रक्शन|एजेंसी|सप्लायर`, 'i');

export const isOrganisation = (name) => ORGANISATION.test(String(name ?? ''));

// The portal writes some characters as "#47" (/) or "#38" (&)
export const cleanName = (s) => String(s ?? '')
  .replace(/<br\s*\/?>/gi, ', ')
  .replace(/#(\d{2,3})/g, (m, n) => (Number(n) >= 32 && Number(n) <= 126 ? String.fromCharCode(Number(n)) : m))
  .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '')
  .replace(/\s+/g, ' ').trim();

// Rupee sums rounded to the paisa (floating point adds noise such as .06000006)
export const paisa = (x) => Math.round(x * 100) / 100;
const num = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const dmy = (s) => { const m = String(s ?? '').match(/^(\d{2})\/(\d{2})\/(\d{4})$/); return m && m[3] !== '1900' ? `${m[3]}-${m[2]}-${m[1]}` : null; };

/**
 * Which payment lines make up a voucher's amount. Mode R lines are deductions
 * (tax etc.); PFMS status R/F is rejected or failed, I/A not yet paid.
 */
export function countedLines(lines, voucherAmount) {
  const idx = lines.map((p, n) => ({ n, amount: Number(p.amount) || 0, deduction: p.paymentmode === 'R', status: String(p.pfms_payment_status ?? '').trim() }));
  const rules = [
    (l) => !l.deduction && !['R', 'F', 'I', 'A'].includes(l.status),
    (l) => !l.deduction && !['R', 'F'].includes(l.status),
    (l) => l.deduction || !['R', 'F', 'I', 'A'].includes(l.status),
    (l) => l.deduction,
    (l) => !['R', 'F'].includes(l.status),
  ];
  for (const rule of rules) {
    const chosen = idx.filter(rule);
    if (chosen.length && Math.abs(chosen.reduce((s, l) => s + l.amount, 0) - voucherAmount) <= 1) return { matched: true, set: new Set(chosen.map((l) => l.n)) };
  }
  return { matched: false, set: new Set(idx.filter(rules[1]).map((l) => l.n)) };
}

/** One fund-flow row (XVFC) in eGramSwaraj's terms. */
export function fundFlowView(r) {
  if (!r) return null;
  const part = (p) => ({
    openingBalance: num(r[`${p}Ob`]), receipts: (num(r[`${p}ReceiptDirect`]) ?? 0) + (num(r[`${p}ReceiptAuto`]) ?? 0),
    payments: num(r[`${p}PaymentAmount`]), closingBalance: num(r[`${p}Ub`]),
  });
  const tied = part('tied'), untied = part('untied');
  const sum = (k) => paisa((tied[k] ?? 0) + (untied[k] ?? 0));
  return { scheme: cleanName(r.schemeName) || 'XV Finance Commission', tied, untied,
    total: { openingBalance: sum('openingBalance'), receipts: sum('receipts'), payments: sum('payments'), closingBalance: sum('closingBalance') } };
}

const STARTED = /^(WORK COMPLETED|WORK ONGOING|WORK SUSPENDED|ACQUISITION|WORK ABANDONED|UNDER APPROVAL)$/i;

/** A work as the public sees it. Paid is the sum of its payment rows. */
export function workView(code, w) {
  const s = w.section ?? {};
  const rows = w.expenditure?.probe ?? [];
  const paid = rows.reduce((t, r) => t + (Number(r.expenditureamount) || 0), 0);
  const approvals = Array.isArray(w.approval) ? w.approval : w.approval ? [w.approval] : [];
  // Progress stages carry dates; only a completed work's last stage date is its completion date
  const stages = w.progress?.physicalProgressAssetStageWebService ?? [];
  const lastStageOn = stages.map((x) => x.cmpltnDt).filter(Boolean).sort().at(-1) ?? null;
  // One spelling per status: older pages wrote "Activity Approved", the web service "ACTIVITY APPROVED"
  const status = cleanName(s.activityStts).toUpperCase() || null;
  // Admin approval: the web service nests amounts per scheme; older pages give one figure
  const sanctioned = (a) => {
    const parts = a.admApprovalSchemeWebService ?? [];
    if (parts.length) return parts.reduce((t, x) => t + (num(x.fndAllctnSchmTot ?? x.wrkAdmApprFndSnctnGen) ?? 0), 0);
    return num(a.wrkAdmFndSnctnd ?? a.fndAllctnSchmTot) ?? 0;
  };
  return {
    code: String(code), name: cleanName(s.activityName) || null, description: cleanName(s.activityDesc) || null,
    planYear: w.plan?.planYear ?? null, status, started: status ? STARTED.test(status) : false,
    statusUnresolved: (s.codesUnresolved ?? []).some((k) => k.startsWith('status:')) || undefined,
    focusArea: cleanName(s.focusArea) || null, estimatedCost: num(s.totalCost),
    funding: (s.fundAllocation ?? []).map((f) => ({ scheme: cleanName(f.schemeCode), component: cleanName(f.componentCode), amount: num(f.amountTotal) })),
    adminApproval: approvals.length ? {
      number: cleanName(approvals[0].wrkAdmApprNo) || null, date: approvals[0].wrkAdmApprSnctnOrdrDt ?? null,
      amount: approvals.reduce((t, a) => t + sanctioned(a), 0) || null,
      proposedCost: num(approvals[0].wrkProposedCost),
      authority: cleanName(approvals[0].wrkAdmApprIssAuthrty) || null,
    } : null,
    completedOn: /^WORK COMPLETED$/i.test(status ?? '') ? lastStageOn : null,
    lastStageOn: /^WORK COMPLETED$/i.test(status ?? '') ? undefined : lastStageOn,
    paid: rows.length ? paid : null, payments: rows.length,
  };
}

/** A voucher as the public sees it. Payee names are for payment pages only, never for search. */
export function voucherView(key, v) {
  const d = v.details;
  if (!d) return { key, financialYear: v.finyear, works: v.viaWorks ?? [], details: false };
  const lines = d.paymentDetails ?? [];
  const counted = countedLines(lines, Number(d.voucheramount) || 0);
  return {
    key, financialYear: v.finyear, voucherNo: cleanName(d.voucherno) || null, date: dmy(d.voucherdate), amount: num(d.voucheramount),
    purpose: cleanName(d.particulars) || null, grant: cleanName(d.schemename) || null,
    budgetHead: cleanName(d.minorDesc || d.majorDesc) || null, objectHead: cleanName(d.objectDesc) || null,
    works: v.viaWorks ?? [], details: true, reconciled: counted.matched,
    lines: lines.map((p, n) => {
      const payee = cleanName(p.received_from_desc);
      const org = isOrganisation(payee);
      return {
        amount: num(p.amount), kind: p.paymentmode === 'R' ? 'DEDUCTION' : 'PAYMENT', counted: counted.set.has(n),
        payeeType: org ? 'ORGANISATION' : 'INDIVIDUAL', payeeName: payee || null,
        preparedBy: cleanName(p.maker_name) || null, preparedByRole: cleanName(p.maker_designation) || null,
        approvedBy: cleanName(p.checker_name) || null, approvedByRole: cleanName(p.checker_designation) || null,
        paymentMode: p.paymentmode ?? null, status: p.pfms_payment_status ?? null,
      };
    }),
  };
}

/**
 * A body's public page data: who it is, its money per Financial Year, its
 * works and its vouchers. fundFlows maps "2024-2025" to that year's row.
 */
export function bodyView(file, fundFlows = {}) {
  const works = Object.entries(file.works ?? {}).map(([code, w]) => workView(code, w))
    .sort((a, b) => String(b.planYear).localeCompare(String(a.planYear)) || (b.estimatedCost ?? 0) - (a.estimatedCost ?? 0));
  const vouchers = Object.entries(file.vouchers ?? {}).map(([k, v]) => voucherView(k, v))
    .sort((a, b) => String(b.date ?? b.financialYear).localeCompare(String(a.date ?? a.financialYear)));
  const money = Object.fromEntries(Object.entries(fundFlows).sort().map(([fy, r]) => [fy, fundFlowView(r)]).filter(([, v]) => v));
  return {
    format: 1, body: { ...file.body, name: cleanName(file.body?.name) }, retrievedAt: file.retrievedAt ?? null,
    money, works, vouchers, summary: summarise(works, money),
  };
}

/** The figures a list or summary shows for a body. */
export function summarise(works, money = {}) {
  const byStatus = {};
  for (const w of works) byStatus[w.status ?? 'UNKNOWN'] = (byStatus[w.status ?? 'UNKNOWN'] ?? 0) + 1;
  const latestFy = Object.keys(money).sort().at(-1) ?? null;
  return {
    works: works.length, worksStarted: works.filter((w) => w.started).length, byStatus,
    estimatedCost: paisa(works.reduce((t, w) => t + (w.estimatedCost ?? 0), 0)),
    paidOnWorks: paisa(works.reduce((t, w) => t + (w.paid ?? 0), 0)),
    latestFinancialYear: latestFy, latest: latestFy ? money[latestFy].total : null,
  };
}
