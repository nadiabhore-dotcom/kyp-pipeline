// Checks that every eGramSwaraj endpoint the pipeline uses answers from this
// machine, and how fast. Read-only, needs no secrets, prints status and timings
// only (CI logs of a public repository are public).
//   node tools/probe-portal.mjs
import { getJson } from '../src/portal.mjs';

// A known Bihar district, work and voucher (all public identifiers)
const CHECKS = [
  ['fund flows, districts', '/recExpZpNew.do?finYear=2024-2025&schemeCode=3287&stateCode=10', 'RecExpReportNew.do'],
  ['fund flows, panchayats', '/recExpVpNew.do?finYear=2024-2025&schemeCode=3287&stateCode=10&districtCode=188', 'RecExpReportNew.do'],
  ['plan list', '/getPlanZpData.do?stateCd=10&planYr=2024&level=3', 'planWiseActivitiesDetails.do'],
  ['work page', '/activitySectionData.do?activityCd=91929479', 'planWiseActivitiesDetails.do'],
  ['work payments', '/expenditureDetails.do?activityCd=91929479&planYr=2024&stateCd=10&plnUntCd=98306&outputType=0', 'planWiseActivitiesDetails.do'],
  ['voucher details', '/getPayVoucherDetails.do?finYear=2024-2025&expVid=224792&stateCode=10&localBodyCode=95818', 'getPaymentVoucherDetails.do'],
];

let failed = 0;
for (const [name, path, referer] of CHECKS) {
  const t = Date.now();
  try {
    const d = await getJson(path, referer, 60000);
    const size = Array.isArray(d) ? `${d.length} rows` : d ? 'object' : 'empty';
    console.log(`OK    ${name.padEnd(24)} ${String(Date.now() - t).padStart(6)} ms  ${size}`);
  } catch (err) {
    failed++;
    console.log(`FAIL  ${name.padEnd(24)} ${String(Date.now() - t).padStart(6)} ms  ${String(err.message).slice(0, 80)}`);
  }
}
console.log(failed ? `${failed} endpoint(s) refused this machine` : 'all endpoints answer this machine');
process.exitCode = failed ? 1 : 0;
