// HTTP client for egramswaraj.gov.in's JSON endpoints: retries, a cap on
// requests in flight, and no identifying headers beyond a generic browser one.
const HOST = 'https://egramswaraj.gov.in';
const CONTROL_CHARS = /[\u0000-\u001f]+/g;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let inFlight = 0;
const waiting = [];
let limit = 16;
let ceiling = 16;
export const setConcurrency = (n) => { limit = n; ceiling = n; };
export const stats = { requests: 0, retries: 0, slowdowns: 0 };

// Easing off when the portal struggles: every 30 seconds, if more than 5% of
// that window's requests needed a retry, the number of requests in flight is
// halved (never below 4); after a clean window it creeps back up by 2, never
// past what --concurrency set. So a busy portal sees less of us, at once.
// At night in India (22:00 to 06:00 IST), when few people use the portal, the
// ceiling is KYP_NIGHT_FACTOR times --concurrency (default 2; 1 turns it off).
// The same easing off applies, and at 06:00 the limit drops back at once.
const FLOOR = 4;
const NIGHT_FACTOR = Math.max(1, Number(process.env.KYP_NIGHT_FACTOR ?? 2) || 1);
export const isNightInIndia = (now = new Date()) => {
  const m = (now.getUTCHours() * 60 + now.getUTCMinutes() + 330) % 1440; // IST is UTC+5:30
  return m >= 22 * 60 || m < 6 * 60;
};
export const ceilingAt = (now = new Date()) => (isNightInIndia(now) ? ceiling * NIGHT_FACTOR : ceiling);
const windowCount = { requests: 0, retries: 0 };
export function adjust(w = windowCount, now = new Date()) {
  const before = limit, top = ceilingAt(now);
  if (w.requests >= 20 && w.retries / w.requests > 0.05) limit = Math.max(FLOOR, Math.min(limit, Math.floor(limit / 2)));
  else if (w.retries === 0 && w.requests > 0) limit = Math.min(top, limit + 2);
  limit = Math.min(limit, top);
  w.requests = 0; w.retries = 0;
  if (limit < before) { stats.slowdowns++; console.log(`  portal struggling: easing off to ${limit} requests at a time`); }
  for (let i = inFlight; i < limit && waiting.length; i++) waiting.shift()?.();
  return limit;
}
export const currentLimit = () => limit;
setInterval(() => adjust(), 30000).unref();

async function slot(fn) {
  while (inFlight >= limit) await new Promise((r) => waiting.push(r));
  inFlight++;
  try { return await fn(); } finally {
    inFlight--;
    waiting.shift()?.();
  }
}

/** GET a JSON endpoint. An empty body is only trusted after a second empty answer. */
export function getJson(path, referer, timeoutMs = 90000) {
  return slot(async () => {
    let last, empties = 0;
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        stats.requests++;
        windowCount.requests++;
        // A hard deadline as well as the abort signal: a connection that stalled
        // mid-reply once outlived its signal by over ten minutes
        const ctrl = new AbortController();
        let timer;
        const deadline = new Promise((_, reject) => { timer = setTimeout(() => { ctrl.abort(); reject(new Error('timed out')); }, timeoutMs); });
        const body = await Promise.race([deadline, (async () => {
          const res = await fetch(HOST + path, {
            headers: { Accept: 'application/json, text/plain, */*', 'User-Agent': 'Mozilla/5.0', Referer: `${HOST}/${referer}` },
            signal: ctrl.signal,
          });
          if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
          return (await res.text()).trim();
        })()]).finally(() => clearTimeout(timer));
        if (!body) { if (++empties >= 2) return null; attempt--; await sleep(500); continue; }
        if (body[0] !== '[' && body[0] !== '{') throw new Error('non-JSON response');
        // Some records carry raw newlines inside strings, which JSON.parse rejects
        return JSON.parse(body.replace(CONTROL_CHARS, ' '));
      } catch (err) {
        last = err;
        stats.retries++;
        windowCount.retries++;
        await sleep(1500 * (attempt + 1));
      }
    }
    throw new Error(`${last.message} [${path.split('?')[0]}]`);
  });
}

/** Financial year label from its starting year: 2024 becomes "2024-2025" */
export const fy = (y) => `${y}-${y + 1}`;
