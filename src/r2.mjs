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

  async function send(method, key, body, contentType) {
    const path = `/${bucket}/${key.split('/').map((s) => encodeURIComponent(s)).join('/')}`;
    const now = new Date().toISOString().replace(/[:-]|\.\d{3}/g, '');
    const day = now.slice(0, 8);
    const payloadHash = sha256(body ?? '');
    const headers = { host, 'x-amz-content-sha256': payloadHash, 'x-amz-date': now, ...(contentType ? { 'content-type': contentType } : {}) };
    const names = Object.keys(headers).sort();
    const canonical = [method, path, '', ...names.map((n) => `${n}:${headers[n]}`), '', names.join(';'), payloadHash].join('\n');
    const scope = `${day}/auto/s3/aws4_request`;
    const toSign = ['AWS4-HMAC-SHA256', now, scope, sha256(canonical)].join('\n');
    const signingKey = hmac(hmac(hmac(hmac(`AWS4${secret}`, day), 'auto'), 's3'), 'aws4_request');
    const signature = createHmac('sha256', signingKey).update(toSign).digest('hex');
    const { host: _h, ...sent } = headers;
    method === 'GET' ? counts.get++ : counts.put++;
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

  return {
    counts,
    /** An object's bytes, or null when it does not exist. */
    async get(key) {
      const res = await send('GET', key);
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`R2 GET ${key}: HTTP ${res.status}${await reason(res)}`);
      return Buffer.from(await res.arrayBuffer());
    },
    async put(key, body, contentType = 'application/octet-stream') {
      const res = await send('PUT', key, body, contentType);
      if (!res.ok) throw new Error(`R2 PUT ${key}: HTTP ${res.status}${await reason(res)}`);
    },
  };
}
