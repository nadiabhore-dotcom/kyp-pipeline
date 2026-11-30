// Runs a cycle for each state in turn, all districts, with the same options.
//
//   node src/states.mjs --states 9,27,23 [any cycle.mjs option except --state/--districts]
//
// A guard stop (budget, upload cap, disk floor; cycle exit 3) stops the whole run.
import { spawn } from 'node:child_process';
import { join } from 'node:path';

const args = process.argv.slice(2);
const i = args.indexOf('--states');
const states = i >= 0 ? String(args[i + 1] ?? '').split(',').filter((s) => /^\d{1,2}$/.test(s)) : [];
if (!states.length) { console.error('--states <codes> is required, e.g. --states 9,27'); process.exit(2); }
const rest = args.filter((_, k) => k !== i && k !== i + 1);
if (rest.includes('--state') || rest.includes('--districts')) { console.error('--state and --districts are set per state here'); process.exit(2); }

for (const state of states) {
  console.log(`\n=== state ${state}`);
  const code = await new Promise((resolve) => {
    const child = spawn(process.execPath, [join(import.meta.dirname, 'cycle.mjs'), '--state', state, '--districts', 'all', ...rest], { env: process.env, stdio: 'inherit' });
    child.on('close', (c) => resolve(c ?? 1));
  });
  console.log(`=== state ${state}: exit ${code}`);
  // Exit 3 is a guard (budget, upload cap, disk) refusing: that stops everything
  if (code === 3) { console.log('a guard stopped the cycle; no further states'); process.exit(3); }
}
