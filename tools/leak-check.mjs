#!/usr/bin/env node
// Leak guard for this public repository. Refuses a commit (and fails CI) when
// a file or a commit identity could expose personal data, credentials, an
// email address, an IP address, a local path, or a data file.
//
//   node tools/leak-check.mjs          # files staged for commit + git identity
//   node tools/leak-check.mjs --all    # every tracked file + every commit's author
//
// A line that is a deliberate false positive can carry the marker
// "leak-check: allow" (say why next to it).
import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';

const ALL = process.argv.includes('--all');
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' });
const files = (ALL ? git('ls-files', '-z') : git('diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z'))
  .split('\0').filter(Boolean);

const NOREPLY = /@users\.noreply\.github\.com$/i;
const MAX_BYTES = 512 * 1024;
const CONFIG_JSON = new Set(['package.json', 'package-lock.json', 'tsconfig.json']);
const DATA_EXT = /\.(json|ndjson|csv|tsv|xlsx?|parquet|gz|zip|sqlite|db|log|pdf)$/i;

const RULES = [
  ['email address', /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g, (m) => !NOREPLY.test(m)],
  ['Indian mobile number', /(?<![0-9])[6-9][0-9]{9}(?![0-9])/g, () => true],
  ['IP address', /(?<![0-9.])(25[0-5]|2[0-4][0-9]|1?[0-9]?[0-9])(\.(25[0-5]|2[0-4][0-9]|1?[0-9]?[0-9])){3}(?![0-9.])/g,
    (m) => !['127.0.0.1', '0.0.0.0'].includes(m)],
  ['absolute local path', /(\/Users\/[^/\s'"`]+|\/home\/[^/\s'"`]+|[A-Za-z]:\\Users\\[^\\\s'"`]+)/g, () => true],
  ['private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/g, () => true],
  ['hard-coded secret', /(secret|token|password|passwd|api[_-]?key)["']?\s*[:=]\s*["'][^"'\s$]{8,}["']/gi, () => true],
  ['connection string with a password', /[a-z]+:\/\/[^\s:/@]+:[^\s@/]+@/gi, () => true],
];

const problems = [];
for (const f of files) {
  if (f === 'tools/leak-check.mjs') continue; // holds the patterns themselves
  const base = f.split('/').pop();
  if (DATA_EXT.test(f) && !(base.endsWith('.json') && (CONFIG_JSON.has(base) || f.startsWith('.github/')))) {
    problems.push(`${f}: data files never belong in this repository`);
    continue;
  }
  let size = 0;
  try { size = statSync(f).size; } catch { continue; }
  if (size > MAX_BYTES) { problems.push(`${f}: ${Math.round(size / 1024)} KB, too large for code`); continue; }
  const text = readFileSync(f, 'utf8');
  if (text.includes('\0')) { problems.push(`${f}: binary file`); continue; }
  text.split('\n').forEach((line, i) => {
    if (line.includes('leak-check: allow')) return;
    for (const [what, re, counts] of RULES) {
      for (const m of line.match(re) ?? []) if (counts(m)) problems.push(`${f}:${i + 1}: ${what}`);
    }
  });
}

// Commit identities are public too
const identities = ALL
  ? git('log', '--format=%ae%n%ce').split('\n').filter(Boolean)
  : [git('config', 'user.email').trim()];
// GitHub signs its own commits (pull request test merges, merges made on
// github.com) as noreply@github.com: GitHub's system address, nobody's own
const GITHUB_SYSTEM = 'noreply@github.com';
for (const e of new Set(identities)) if (!NOREPLY.test(e) && e.toLowerCase() !== GITHUB_SYSTEM) problems.push(`commit identity uses a real email address (use the GitHub noreply address)`);

if (problems.length) {
  console.error(`leak-check: refused, ${problems.length} problem${problems.length === 1 ? '' : 's'}`);
  for (const p of [...new Set(problems)]) console.error(`  ${p}`);
  process.exit(1);
}
console.log(`leak-check: ${files.length} file${files.length === 1 ? '' : 's'} clean`);
