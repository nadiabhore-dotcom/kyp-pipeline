// Shows R2 usage and this month's projected bill. Prints figures only, never credentials.
//   node --env-file=.env tools/r2-usage.mjs
import { BUDGET, verifyToken, usage, monthlyCost, assertWithinBudget } from '../src/usage.mjs';

const { CF_USAGE_TOKEN: token, CF_ACCOUNT_ID: account } = process.env;
if (!token || !account) { console.error('CF_USAGE_TOKEN and CF_ACCOUNT_ID must be set'); process.exit(2); }
const v = await verifyToken(token, account);
console.log(`usage token: ${v.valid ? `valid (${v.kind})` : 'NOT valid'}`);
if (!v.valid) process.exit(1);
const u = await usage(token, account);
const c = monthlyCost(u);
console.log('last 31 days:');
console.log(`  stored     ${(u.storageBytes / 1e9).toFixed(3)} GB in ${u.objects} objects (free 10 GB)  $${c.storage.toFixed(2)}`);
console.log(`  Class A    ${u.classA} (free 1,000,000; ceiling ${BUDGET.classAMax})  $${c.classA.toFixed(2)}`);
console.log(`  Class B    ${u.classB} (free 10,000,000)  $${c.classB.toFixed(2)}`);
console.log(`  free ops   ${u.freeOps} (deletes, never billed)`);
console.log(`  bill this month so far: $${c.total.toFixed(2)} of the $${BUDGET.usdPerMonth} budget (owner's limit Rs 500)`);
try { assertWithinBudget(u); console.log('verdict: within budget'); } catch (e) { console.log(`verdict: ${e.message}`); process.exitCode = 1; }
