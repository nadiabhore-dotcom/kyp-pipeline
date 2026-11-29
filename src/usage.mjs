// Cost guard. R2 has no spending cap, so before anything is uploaded this asks
// Cloudflare's analytics API (which costs no R2 operations) how much has been
// used, and refuses to go on near the free tier. Limits sit well below it:
// free is 10 GB stored, 1M Class A and 10M Class B operations a month.
export const CAPS = { storageBytes: 8e9, classA: 700_000, classB: 7_000_000 };

// From the R2 pricing page. Anything not listed is treated as Class A, the dearer class.
const CLASS_B = new Set(['HeadBucket', 'HeadObject', 'GetObject', 'UsageSummary', 'GetBucketEncryption', 'GetBucketLocation', 'GetBucketCors', 'GetBucketLifecycleConfiguration']);
const FREE = new Set(['DeleteObject', 'DeleteBucket', 'AbortMultipartUpload']);

const API = 'https://api.cloudflare.com/client/v4';

async function cf(token, path, body) {
  const res = await fetch(API + path, {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(60000),
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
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

/** Throws unless the planned work keeps every measure under its cap. */
export function assertWithinCaps(used, planned = {}) {
  const over = [];
  if (used.storageBytes + (planned.storageBytes ?? 0) > CAPS.storageBytes) over.push('storage');
  if (used.classA + (planned.classA ?? 0) > CAPS.classA) over.push('Class A operations');
  if (used.classB + (planned.classB ?? 0) > CAPS.classB) over.push('Class B operations');
  if (over.length) throw new Error(`stopped to stay inside the R2 free tier: ${over.join(', ')} would pass the cap`);
}
