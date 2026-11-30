// Runs a cycle for each state in turn, all districts, with the same options.
//
//   node src/states.mjs --states 9,27,23 [--passes works,recent,all] [any cycle.mjs option except --state/--districts]
//
// --passes fills states in stages, each pass over every state before the next:
//   works   every work, no payment rows (--skip-payments)
//   recent  payment rows and vouchers for plan years 2023 onward (abandoned,
//           under-approval and acquisition works wait for the next pass)
//   all     the remaining payment rows, older years and the works waiting
// Without --passes, one cycle per state with the options given.
// In passes, each cycle resumes: districts a pass already finished are skipped,
// so the whole run can be restarted (after a code update) without repeating work.
// A guard stop (budget, upload cap, disk floor; cycle exit 3) stops everything.
import { spawn } from 'node:child_process';
import { join } from 'node:path';

const args = process.argv.slice(2);
const take = (name) => {
  const i = args.indexOf(`--${name}`);
  if (i < 0) return null;
  const v = args[i + 1];
  args.splice(i, 2);
  return v ?? '';
};
const states = String(take('states') ?? '').split(',').filter((s) => /^\d{1,2}$/.test(s));
if (!states.length) { console.error('--states <codes> is required, e.g. --states 9,27'); process.exit(2); }
if (args.includes('--state') || args.includes('--districts')) { console.error('--state and --districts are set per state here'); process.exit(2); }

const PASSES = { works: ['--skip-payments'], recent: ['--plan-years', '2023-2026', '--defer-rare'], all: [] };
const passSpec = take('passes');
const passes = passSpec ? passSpec.split(',') : [null];
if (passes.some((p) => p !== null && !PASSES[p])) { console.error(`--passes takes ${Object.keys(PASSES).join(', ')}`); process.exit(2); }

for (const pass of passes) {
  if (pass) console.log(`\n##### pass "${pass}" over ${states.length} state(s), ${new Date().toISOString()}`);
  for (const state of states) {
    console.log(`\n=== state ${state}${pass ? ` (${pass})` : ''}`);
    const code = await new Promise((resolve) => {
      const child = spawn(process.execPath, [join(import.meta.dirname, 'cycle.mjs'), '--state', state, '--districts', 'all', ...args, ...(pass ? [...PASSES[pass], '--resume'] : [])], { env: process.env, stdio: 'inherit' });
      child.on('close', (c) => resolve(c ?? 1));
    });
    console.log(`=== state ${state}: exit ${code}`);
    if (code === 3) { console.log('a guard stopped the cycle; no further states'); process.exit(3); }
  }
}
console.log(`\nall done, ${new Date().toISOString()}`);
