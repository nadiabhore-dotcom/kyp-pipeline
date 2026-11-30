// Minimal client for Cloudflare R2's S3 API: GET and PUT one object, signed
// with AWS Signature Version 4. Deliberately no list call: listing a bucket is
// a billed Class A operation, so the manifest says what is there instead.
import { createHash, createHmac } from 'node:crypto';

const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const hmac = (key, data) => createHmac('sha256', key).update(data).digest();

export function r2FromEnv(env = process.env) {
  const { R2_ACCESS_KEY_ID: keyId, R2_SECRET_ACCESS_KEY: secret, R2_ENDPOINT: endpoint, R2_BUCKET: bucket } = env;
  if (!keyId || !secret || !endpoint || !bucket) throw new Error('R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_ENDPOINT and R2_BUCKET must be set');
  const host = new URL(endpoint).host;
  const counts = { get: 0, put: 0 };

  async function send(method, key, body, contentType, extra = {}) {
    const path = `/${bucket}/${key.split('/').map((s) => encodeURIComponent(s)).join('/')}`;
    const now = new Date().toISOString().replace(/[:-]|\.\d{3}/g, '');
    const day = now.slice(0, 8);
    const payloadHash = sha256(body ?? '');
    const headers = { host, 'x-amz-content-sha256': payloadHash, 'x-amz-date': now, ...(contentType ? { 'content-type': contentType } : {}), ...extra };
    const names = Object.keys(headers).sort();
    const canonical = [method, path, '', ...names.map((n) => `${n}:${headers[n]}`), '', names.join(';'), payloadHash].join('\n');
    const scope = `${day}/auto/s3/aws4_request`;
    const toSign = ['AWS4-HMAC-SHA256', now, scope, sha256(canonical)].join('\n');
    const signingKey = hmac(hmac(hmac(hmac(`AWS4${secret}`, day), 'auto'), 's3'), 'aws4_request');
    const signature = createHmac('sha256', signingKey).update(toSign).digest('hex');
    const { host: _h, ...sent } = headers;
    if (method === 'GET') counts.get++; else if (method === 'PUT') counts.put++;
    return fetch(`https://${host}${path}`, {
      method, body,
      headers: { ...sent, authorization: `AWS4-HMAC-SHA256 Credential=${keyId}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}` },
      signal: AbortSignal.timeout(120000),
    });
  }

  // R2 explains refusals in XML; keep only its error code and message
  const reason = async (res) => {
    const xml = await res.text().catch(() => '');
    const code = (xml.match(/<Code>([^<]*)<\/Code>/) ?? [])[1];
    const message = (xml.match(/<Message>([^<]*)<\/Message>/) ?? [])[1];
    return code ? ` ${code}${message ? `: ${message}` : ''}` : '';
  };

  // R2 sometimes answers 5xx (often 503) or drops a connection with no posted
  // incident; Cloudflare's advice is to retry with growing pauses. Each retry
  // is one more billed operation, counted in `counts`.
  const RETRY_WAITS = [1000, 2000, 4000, 8000, 16000];
  async function withRetry(method, key, body, contentType, extra) {
    let lastError;
    for (let attempt = 0; attempt <= RETRY_WAITS.length; attempt++) {
      if (attempt) { counts.retries = (counts.retries ?? 0) + 1; await new Promise((r) => setTimeout(r, RETRY_WAITS[attempt - 1])); }
      let res;
      try { res = await send(method, key, body, contentType, extra); } catch (err) { lastError = err; continue; }
      if (res.status >= 500) { lastError = new Error(`R2 ${method} ${key}: HTTP ${res.status}${await reason(res)}`); continue; }
      return res;
    }
    throw lastError;
  }

  return {
    counts,
    /** An object's bytes, or null when it does not exist. */
    async get(key) {
      const res = await withRetry('GET', key);
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`R2 GET ${key}: HTTP ${res.status}${await reason(res)}`);
      return Buffer.from(await res.arrayBuffer());
    },
    async put(key, body, contentType = 'application/octet-stream') {
      const res = await withRetry('PUT', key, body, contentType);
      if (!res.ok) throw new Error(`R2 PUT ${key}: HTTP ${res.status}${await reason(res)}`);
    },
    /** An object's bytes and version tag (ETag), or null when it does not exist. */
    async getVersioned(key) {
      const res = await withRetry('GET', key);
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`R2 GET ${key}: HTTP ${res.status}${await reason(res)}`);
      // JSON is served compressed with a weak tag (W/"..."); If-Match needs the strong form
      const etag = (res.headers.get('etag') ?? '').replace(/^W\//, '') || null;
      return { bytes: Buffer.from(await res.arrayBuffer()), etag };
    },
    /**
     * Writes only if the object is still at version `ifMatch`, or, with
     * ifMatch null, only if it does not exist yet. Returns false when another
     * writer got there first, so the caller re-reads and tries again.
     */
    async putIf(key, body, contentType, ifMatch) {
      const res = await withRetry('PUT', key, body, contentType, ifMatch ? { 'if-match': ifMatch } : { 'if-none-match': '*' });
      if (res.status === 412) return false;
      if (!res.ok) throw new Error(`R2 PUT ${key}: HTTP ${res.status}${await reason(res)}`);
      return true;
    },
    /** Removes an object; deletes are free on R2. */
    async del(key) {
      const res = await withRetry('DELETE', key);
      if (!res.ok && res.status !== 404) throw new Error(`R2 DELETE ${key}: HTTP ${res.status}${await reason(res)}`);
    },
  };
}
