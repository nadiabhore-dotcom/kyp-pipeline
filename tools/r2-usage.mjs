// Shows R2 usage against the free tier. Prints figures only, never credentials.
//   node --env-file=.env tools/r2-usage.mjs
import { CAPS, verifyToken, usage, assertWithinCaps } from '../src/usage.mjs';

const { CF_USAGE_TOKEN: token, CF_ACCOUNT_ID: account } = process.env;
if (!token || !account) { console.error('CF_USAGE_TOKEN and CF_ACCOUNT_ID must be set'); process.exit(2); }
const v = await verifyToken(token, account);
console.log(`usage token: ${v.valid ? `valid (${v.kind})` : 'NOT valid'}`);
if (!v.valid) process.exit(1);
const u = await usage(token, account);
const pct = (a, b) => `${((a / b) * 100).toFixed(2)}% of cap`;
console.log(`last 31 days:`);
console.log(`  stored     ${(u.storageBytes / 1e9).toFixed(3)} GB in ${u.objects} objects  (cap ${CAPS.storageBytes / 1e9} GB, free 10 GB; ${pct(u.storageBytes, CAPS.storageBytes)})`);
console.log(`  Class A    ${u.classA}  (cap ${CAPS.classA}, free 1,000,000; ${pct(u.classA, CAPS.classA)})`);
console.log(`  Class B    ${u.classB}  (cap ${CAPS.classB}, free 10,000,000; ${pct(u.classB, CAPS.classB)})`);
console.log(`  free ops   ${u.freeOps}  (deletes, never billed)`);
try { assertWithinCaps(u); console.log('verdict: within the caps, nothing billable'); } catch (e) { console.log(`verdict: ${e.message}`); process.exitCode = 1; }
