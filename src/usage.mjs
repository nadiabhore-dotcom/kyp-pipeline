// Cost guard. R2 has no spending cap, so before anything is uploaded this asks
// Cloudflare's analytics API (which costs no R2 operations) how much has been
// used, projects the month's bill with R2's own rules, and refuses work that
// would pass the budget.
//
// Prices (R2 pricing page, checked 2026-11-29), Standard storage:
//   storage $0.015 per GB-month over 10 GB, Class A $4.50 per million over
//   1M, Class B $0.36 per million over 10M. Usage is rounded UP to the next
//   unit: 1.1 GB bills as 2 GB, and one request past a free million bills a
//   whole million.
// The owner's limit is Rs 500 a month. The default budget of $3 leaves room for
// 18% GST and the rupee falling as far as Rs 140 to the dollar.
// Class A gets its own ceiling at the free million, because the first billed
// million alone ($4.50, about Rs 470 with GST) would nearly use up the whole
// limit. Raised from 900,000 to the full free million on 1 December 2026 for
// the national fill; R2_CLASS_A_MAX can lower it, never raise it past free.
export const PRICES = { storagePerGB: 0.015, classAPerM: 4.5, classBPerM: 0.36, freeGB: 10, freeA: 1e6, freeB: 10e6 };
export const BUDGET = {
  usdPerMonth: Number(process.env.R2_BUDGET_USD ?? 3),
  classAMax: Math.min(Number(process.env.R2_CLASS_A_MAX ?? PRICES.freeA), PRICES.freeA),
};

/** The month's bill in dollars for a given usage, with R2's rounding. */
export function monthlyCost({ storageBytes = 0, classA = 0, classB = 0 }) {
  const gb = Math.ceil(storageBytes / 1e9);
  const storage = Math.max(0, gb - PRICES.freeGB) * PRICES.storagePerGB;
  const a = Math.ceil(Math.max(0, classA - PRICES.freeA) / 1e6) * PRICES.classAPerM;
  const b = Math.ceil(Math.max(0, classB - PRICES.freeB) / 1e6) * PRICES.classBPerM;
  // Floating point turns 200 x 0.015 into 3.0000000000000004; bills are exact to the cent
  const exact = (x) => Math.round(x * 1e4) / 1e4;
  return { storage: exact(storage), classA: exact(a), classB: exact(b), total: exact(storage + a + b) };
}

// From the R2 pricing page. Anything not listed is treated as Class A, the dearer class.
const CLASS_B = new Set(['HeadBucket', 'HeadObject', 'GetObject', 'UsageSummary', 'GetBucketEncryption', 'GetBucketLocation', 'GetBucketCors', 'GetBucketLifecycleConfiguration']);
const FREE = new Set(['DeleteObject', 'DeleteBucket', 'AbortMultipartUpload']);

const API = 'https://api.cloudflare.com/client/v4';

// A passing network error or a 5xx from Cloudflare is retried; anything else
// is returned to the caller as it is
async function cf(token, path, body) {
  let last;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const res = await fetch(API + path, {
        method: body ? 'POST' : 'GET',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(60000),
      });
      if (res.status >= 500) throw new Error(`Cloudflare API HTTP ${res.status}`);
      return { status: res.status, json: await res.json().catch(() => ({})) };
    } catch (err) {
      last = err;
      await new Promise((r) => setTimeout(r, 5000 * (attempt + 1)));
    }
  }
  throw last;
}

export async function verifyToken(token, account) {
  for (const path of [`/accounts/${account}/tokens/verify`, '/user/tokens/verify']) {
    const { json } = await cf(token, path);
    if (json.success) return { valid: true, kind: path.startsWith('/accounts') ? 'account token' : 'personal token' };
  }
  return { valid: false };
}

/**
 * Usage over the last 31 days. Any billing month that ends today lies inside
 * that window, so this never undercounts, whatever day the billing cycle starts.
 * Stored size is the latest reading, an upper bound for the month's average.
 */
export async function usage(token, account) {
  const end = new Date();
  const start = new Date(end.getTime() - 31 * 86400e3);
  const query = `query R2Usage($account: string!, $start: Time, $end: Time) {
    viewer { accounts(filter: { accountTag: $account }) {
      ops: r2OperationsAdaptiveGroups(limit: 1000, filter: { datetime_geq: $start, datetime_leq: $end }) {
        sum { requests } dimensions { actionType }
      }
      storage: r2StorageAdaptiveGroups(limit: 1000, filter: { datetime_geq: $start, datetime_leq: $end }, orderBy: [datetime_DESC]) {
        max { payloadSize metadataSize objectCount } dimensions { datetime bucketName }
      }
    } }
  }`;
  const { json } = await cf(token, '/graphql', { query, variables: { account, start: start.toISOString(), end: end.toISOString() } });
  if (json.errors?.length) throw new Error(`analytics query failed: ${json.errors.map((e) => e.message).join('; ')}`);
  const acct = json.data?.viewer?.accounts?.[0];
  if (!acct) throw new Error('analytics returned no account (check the account ID and token permission)');
  let classA = 0, classB = 0, free = 0;
  for (const g of acct.ops) {
    const n = g.sum.requests;
    if (FREE.has(g.dimensions.actionType)) free += n;
    else if (CLASS_B.has(g.dimensions.actionType)) classB += n;
    else classA += n;
  }
  const latest = new Map(); // newest reading per bucket (rows arrive newest first)
  for (const g of acct.storage) if (!latest.has(g.dimensions.bucketName)) latest.set(g.dimensions.bucketName, g.max);
  const storageBytes = [...latest.values()].reduce((s, m) => s + m.payloadSize + m.metadataSize, 0);
  const objects = [...latest.values()].reduce((s, m) => s + m.objectCount, 0);
  return { since: start.toISOString(), storageBytes, objects, classA, classB, freeOps: free };
}

/** Throws unless the planned work keeps the month inside the budget; returns the projected bill. */
export function assertWithinBudget(used, planned = {}) {
  const after = {
    storageBytes: (used.storageBytes ?? 0) + (planned.storageBytes ?? 0),
    classA: (used.classA ?? 0) + (planned.classA ?? 0),
    classB: (used.classB ?? 0) + (planned.classB ?? 0),
  };
  // Fail closed: a figure that isn't a number (NaN slips past every comparison) stops the run
  for (const [k, v] of Object.entries(after)) if (!Number.isFinite(v) || v < 0) throw new Error(`stopped: usage figure ${k} is not a valid number`);
  if (!Number.isFinite(BUDGET.usdPerMonth) || BUDGET.usdPerMonth < 0) throw new Error('stopped: R2_BUDGET_USD is not a valid number');
  if (!Number.isFinite(BUDGET.classAMax) || BUDGET.classAMax < 0) throw new Error('stopped: R2_CLASS_A_MAX is not a valid number');
  if (after.classA > BUDGET.classAMax) throw new Error(`stopped: ${after.classA} Class A operations this month would pass the ceiling of ${BUDGET.classAMax}`);
  const cost = monthlyCost(after);
  if (cost.total > BUDGET.usdPerMonth) throw new Error(`stopped: this month's R2 bill would reach $${cost.total.toFixed(2)}, over the $${BUDGET.usdPerMonth} budget`);
  return cost;
}
