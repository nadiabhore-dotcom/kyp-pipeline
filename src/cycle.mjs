// Runs districts one after another: fetch, then upload, checking free disk
// before each. Built for a server shared with other apps, running unattended.
//
//   node src/cycle.mjs --state 10 --districts 188,189|all [--years 2020-2026]
//        [--plan-years 2020-2026] [--prefix staging/] [--min-free-gb 10] [--fetch-only] [--out out]
//        [--full] [--skip-payments] [--skip-details] [--defer-rare] [--drop-local] [--resume] [--refresh-days 30] [--fetch-timeout-min 120] [--upload-timeout-min 30]
//
// --fetch-only fetches and keeps files locally without uploading (the dry run).
//
// Exit codes: 0 finished, 1 finished with failures, 3 stopped by a guard.
//
// How it heals itself:
// - a guard's refusal (budget, upload cap) stops the cycle: that is protection;
// - below the disk floor it waits up to an hour for space, then stops;
// - a district whose fetch fails or runs past its time limit is recorded and skipped;
// - a failed upload is retried once after a pause, then recorded and skipped.
// How it reports: with R2 settings present, it writes <prefix>status/<state>.json
// (current district and step, done, failed, last output lines) every two
// minutes and at every step, so its state can be read without logging in.
// Output is codes and counts only, so the status file is too.
import { spawn } from 'node:child_process';
import { mkdirSync, rmSync, readFileSync, renameSync, existsSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { districts as listDistricts } from './sources.mjs';
import { freeBytes, assertFreeSpace } from './disk.mjs';
import { r2FromEnv } from './r2.mjs';

const args = process.argv.slice(2);
const opt = (name, fallback) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : fallback; };
const STATE = opt('state');
if (!/^\d{1,2}$/.test(STATE ?? '')) { console.error('--state <code> is required'); process.exit(2); }
const OUT = opt('out', 'out');
const MIN_FREE_GB = Number(opt('min-free-gb', 10));
const FETCH_ONLY = args.includes('--fetch-only');
const FETCH_TIMEOUT_MS = Number(opt('fetch-timeout-min', 120)) * 60e3;
const UPLOAD_TIMEOUT_MS = Number(opt('upload-timeout-min', 30)) * 60e3;
const PREFIX = opt('prefix', '');
// --resume: skip districts this same pass already finished (read from the
// status file), so a restart after a code update repeats no work
const RESUME = args.includes('--resume');
// --drop-local: once a district is uploaded, delete its local files; later
// runs read them back from R2 (--remote-cache), so the disk holds one district at a time
const DROP_LOCAL = args.includes('--drop-local');
const passthrough = [
  ...['years', 'plan-years', 'concurrency', 'tiers', 'max-panchayats', 'refresh-days'].flatMap((n) => (opt(n) ? [`--${n}`, opt(n)] : [])),
  ...['--full', '--skip-payments', '--skip-details', '--defer-rare'].filter((f) => args.includes(f)),
];

const ist = new Date(Date.now() + 330 * 60 * 1000);
const currentFy = ist.getUTCMonth() >= 3 ? ist.getUTCFullYear() : ist.getUTCFullYear() - 1;
const spec = opt('districts');
if (!spec) { console.error('--districts <codes> or --districts all is required'); process.exit(2); }
// eGramSwaraj sometimes answers the district list with nothing (Chhattisgarh and
// Jharkhand on 4 December 2026, so a whole pass "finished" with 0 districts).
// An empty list is never trusted: ask again, then for the two years before, and
// stop with an error if every answer is empty.
async function allDistricts() {
  for (const fy of [currentFy, currentFy, currentFy - 1, currentFy - 2]) {
    const list = await listDistricts(STATE, fy).catch(() => []);
    if (list.length) return list.map((d) => d.code);
  }
  console.error(`state ${STATE}: eGramSwaraj listed no districts for ${currentFy - 2} to ${currentFy}; stopping rather than finishing an empty pass`);
  process.exit(2);
}
const codes = spec === 'all' ? await allDistricts() : spec.split(',');
mkdirSync(OUT, { recursive: true });

// ── Status file ─────────────────────────────────────────────────────────────
let r2 = null;
try { r2 = FETCH_ONLY ? null : r2FromEnv(); } catch { r2 = null; }
// What this pass is: the options that shape what gets fetched
// (how many requests are in flight does not change what a pass fetches)
const passKey = JSON.stringify(passthrough.filter((a, k, all) => a !== '--concurrency' && all[k - 1] !== '--concurrency'));
const status = {
  state: STATE, prefix: PREFIX || null, host: hostname(), startedAt: new Date().toISOString(), passKey,
  districts: codes.length, done: [], failed: [], current: null, lastLines: [], finishedAt: null, outcome: 'running',
};
const finishedBefore = new Set();
// Every pass's progress is kept (status.passes, by passKey), so running one
// pass never erases what another pass had done
status.passes = {};
let prior = null;
if (r2) { try { prior = JSON.parse((await r2.get(`${PREFIX}status/${STATE}.json`)).toString('utf8')); } catch { prior = null; } }
if (prior) {
  status.passes = { ...(prior.passes ?? {}) };
  // The file's top level describes the pass that last ran
  if (prior.passKey !== undefined && !status.passes[prior.passKey]) status.passes[prior.passKey] = { startedAt: prior.startedAt, done: prior.done ?? [], outcome: prior.outcome };
}
if (RESUME && prior) {
  const mine = status.passes[passKey]
    // Status files written before passKey existed (30 November 2026) count as the same pass
    ?? (prior.passKey === undefined && Date.parse(prior.startedAt) < Date.parse('2026-12-01T00:00:00Z') ? { startedAt: prior.startedAt, done: prior.done ?? [] } : null);
  if (mine && (Date.now() - Date.parse(mine.startedAt)) / 864e5 < 4) {
    for (const d of mine.done ?? []) if (codes.includes(d.code)) { finishedBefore.add(d.code); status.done.push(d); }
    status.startedAt = mine.startedAt;
  }
  if (finishedBefore.size) console.log(`resuming: ${finishedBefore.size} district(s) already done in this pass`);
}
async function report() {
  if (!r2) return;
  status.updatedAt = new Date().toISOString();
  status.passes[passKey] = { startedAt: status.startedAt, done: status.done, outcome: status.outcome };
  try { status.freeGb = Number((freeBytes(OUT) / 1e9).toFixed(1)); } catch {}
  // Never let a status write break the cycle
  try { await r2.put(`${PREFIX}status/${STATE}.json`, Buffer.from(JSON.stringify(status)), 'application/json'); } catch {}
}
const heartbeat = setInterval(report, 120e3);

// ── Child steps with a time limit; their output is passed through and kept ──
function step(script, extra, timeoutMs) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [join(import.meta.dirname, script), ...extra], { env: process.env });
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGTERM'); setTimeout(() => child.kill('SIGKILL'), 10e3).unref(); }, timeoutMs);
    const keep = (chunk, stream) => {
      stream.write(chunk);
      for (const line of String(chunk).split('\n').map((l) => l.trim()).filter(Boolean)) {
        status.lastLines.push(line.slice(0, 200));
        if (status.lastLines.length > 12) status.lastLines.shift();
      }
    };
    child.stdout.on('data', (c) => keep(c, process.stdout));
    child.stderr.on('data', (c) => keep(c, process.stderr));
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, timedOut }); });
  });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// One small request to the portal's own home page, the cheapest sign it can be reached
async function portalUp() {
  try { const res = await fetch('https://egramswaraj.gov.in/', { method: 'HEAD', signal: AbortSignal.timeout(30000) }); return res.status < 500; } catch { return false; }
}

async function finish(outcome, exitCode) {
  clearInterval(heartbeat);
  status.current = null;
  status.outcome = outcome;
  status.finishedAt = new Date().toISOString();
  await report();
  console.log(`\ncycle ${outcome}: ${status.done.length} district(s) done, ${status.failed.length} failed${status.failed.length ? ` (${status.failed.map((f) => f.code).join(', ')})` : ''}`);
  process.exit(exitCode);
}

console.log(`cycle: state ${STATE}, ${codes.length} district(s), ${FETCH_ONLY ? 'fetch only (no upload)' : `upload to ${PREFIX || 'live'}`}`);
await report();

// A district's upload runs while the next district is fetched (uploads took
// 30 to 40% of each district's time). One upload at a time, each from its own
// manifest file; a guard's refusal is seen at the latest one district later.
const uploadArgs = (manifest) => ['--state', STATE, '--out', OUT, '--manifest', manifest, ...(PREFIX ? ['--prefix', PREFIX] : [])];
async function uploadDistrict(code) {
  const manifest = `manifest-${code}.json`;
  let uploaded = await step('upload.mjs', uploadArgs(manifest), UPLOAD_TIMEOUT_MS);
  if (uploaded.code === 3) return { code, guard: true };
  if (uploaded.code !== 0) {
    console.log(`  upload of district ${code} failed${uploaded.timedOut ? ' (time limit)' : ''}; retrying in a minute`);
    await sleep(60e3);
    uploaded = await step('upload.mjs', uploadArgs(manifest), UPLOAD_TIMEOUT_MS);
    if (uploaded.code === 3) return { code, guard: true };
  }
  if (uploaded.code !== 0) {
    status.failed.push({ code, reason: `upload failed twice${uploaded.timedOut ? ' (time limit)' : ''}`, at: new Date().toISOString() });
    console.log(`  district ${code}: upload failed twice; moving on (its files stay local and go up next time)`);
    return { code };
  }
  // The website's summary files for this district, from the files still on disk;
  // a failure here never costs the district (it is published again next pass)
  const published = await step('publish.mjs', ['--state', STATE, '--out', OUT, '--manifest', manifest, ...(PREFIX ? ['--prefix', PREFIX] : [])], UPLOAD_TIMEOUT_MS);
  if (published.code !== 0) console.log(`  district ${code}: summary files not published (exit ${published.code}); next pass publishes them`);
  if (DROP_LOCAL) {
    try {
      const m = JSON.parse(readFileSync(join(OUT, STATE, manifest), 'utf8'));
      for (const rel of Object.keys(m.files ?? {})) if (!rel.startsWith('fund-flows/')) rmSync(join(OUT, STATE, rel), { force: true });
    } catch (err) { console.log(`  could not drop local files of district ${code}: ${String(err.message).slice(0, 120)}`); }
  }
  rmSync(join(OUT, STATE, manifest), { force: true });
  status.done.push({ code, at: new Date().toISOString() });
  status.uploading = null;
  await report();
  return { code };
}
let pending = null; // the upload in flight
async function settle() {
  if (!pending) return;
  const r = await pending;
  pending = null;
  if (r.guard) {
    console.log(`\nA guard refused the upload at district ${r.code}; stopping the cycle`);
    status.failed.push({ code: r.code, reason: 'a guard refused the upload', at: new Date().toISOString() });
    await finish('stopped by a guard', 3);
  }
}

async function runDistrict(code, label) {
  // Low disk can be brief (other apps' caches come and go): wait for space,
  // checking every 5 minutes for up to an hour, before stopping
  for (let wait = 0; ; wait++) {
    try { assertFreeSpace(freeBytes(OUT), MIN_FREE_GB); break; } catch (err) {
      if (wait >= 12) {
        console.log(String(err.message));
        await settle();
        await finish('stopped by the disk guard', 3);
      }
      if (wait === 0) console.log(`${String(err.message)}; waiting for space (checking every 5 minutes, up to an hour)`);
      status.current = { code, step: 'waiting for disk space', since: new Date().toISOString() };
      await report();
      await sleep(5 * 60e3);
    }
  }
  // No internet (the Mac asleep, a dropped line): wait for the portal to answer
  // again, checking every 2 minutes for up to 12 hours, instead of failing
  // district after district while the line is down
  for (let wait = 0; !(await portalUp()); wait++) {
    if (wait === 0) console.log(`  the portal cannot be reached; waiting for the connection (checking every 2 minutes)`);
    if (wait >= 360) { await settle(); await finish('stopped: no connection for 12 hours', 1); }
    status.current = { code, step: 'waiting for the network', since: new Date().toISOString() };
    await report();
    await sleep(2 * 60e3);
  }
  console.log(`\n${label} district ${code}`);
  status.current = { code, step: 'fetch', since: new Date().toISOString() };
  await report();

  // A manifest left by the previous district must never be uploaded as this one's
  rmSync(join(OUT, STATE, 'manifest.json'), { force: true });
  // When uploading, reuse what another machine already stored for this state
  const shared = FETCH_ONLY ? [] : ['--remote-cache', '--prefix', PREFIX];
  const fetched = await step('run.mjs', ['--state', STATE, '--districts', code, '--out', OUT, ...shared, ...passthrough], FETCH_TIMEOUT_MS);
  if (fetched.timedOut || (fetched.code !== 0 && fetched.code !== 1)) {
    const reason = fetched.timedOut ? `fetch passed its ${FETCH_TIMEOUT_MS / 60e3}-minute limit` : `fetch failed (exit ${fetched.code})`;
    console.log(`  district ${code}: ${reason}; moving on`);
    status.failed.push({ code, reason, at: new Date().toISOString() });
    return;
  }
  if (fetched.code === 1) console.log('  some bodies failed and kept their previous files');
  if (FETCH_ONLY) { status.done.push({ code, at: new Date().toISOString() }); return; }

  // Wait for the previous district's upload, then start this one's and move on
  await settle();
  // A fetch that died before writing its manifest (a dropped connection, say)
  // is a failed district, never "done with some failures"
  if (!existsSync(join(OUT, STATE, 'manifest.json'))) {
    console.log(`  district ${code}: the fetch wrote no manifest; moving on`);
    status.failed.push({ code, reason: 'fetch wrote no manifest', at: new Date().toISOString() });
    return;
  }
  renameSync(join(OUT, STATE, 'manifest.json'), join(OUT, STATE, `manifest-${code}.json`));
  status.uploading = { code, since: new Date().toISOString() };
  pending = uploadDistrict(code);
}

for (const [i, code] of codes.entries()) {
  if (finishedBefore.has(code)) continue;
  await runDistrict(code, `[${i + 1}/${codes.length}]`);
}
await settle();
// A failed district (a dropped connection, a timeout) is tried once more at
// the end; one that fails again stays failed and is fetched by the next pass
const retry = status.failed.filter((f) => !/guard/i.test(f.reason)).map((f) => f.code);
if (retry.length) {
  console.log(`\nretrying ${retry.length} failed district(s): ${retry.join(', ')}`);
  status.failed = status.failed.filter((f) => !retry.includes(f.code));
  for (const code of retry) await runDistrict(code, '[retry]');
}
await settle();
status.current = null;
await finish(status.failed.length ? 'finished with failures' : 'finished', status.failed.length ? 1 : 0);
