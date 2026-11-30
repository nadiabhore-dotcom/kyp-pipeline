// The cost guard's arithmetic, against R2's published rules and the Rs 500 limit.
//   node --test
import test from 'node:test';
import assert from 'node:assert/strict';
import { monthlyCost, assertWithinBudget } from '../src/usage.mjs';

const allowed = (u) => { try { assertWithinBudget(u); return true; } catch { return false; } };

test('inside the free tier costs nothing', () => {
  assert.equal(monthlyCost({ storageBytes: 7e6, classA: 300, classB: 20 }).total, 0);
  assert.equal(monthlyCost({ storageBytes: 10e9, classA: 1e6, classB: 10e6 }).total, 0);
});

test('usage is rounded up to the next unit', () => {
  // 10.1 GB bills as 11 GB: one GB over the free 10
  assert.equal(monthlyCost({ storageBytes: 10.1e9 }).storage, 0.015);
  // one request past a free million bills a whole million
  assert.equal(monthlyCost({ classA: 1e6 + 1 }).classA, 4.5);
  assert.equal(monthlyCost({ classB: 10e6 + 1 }).classB, 0.36);
});

test('all of India raw (about 40 GB) fits the budget', () => {
  const u = { storageBytes: 40e9, classA: 300e3, classB: 2e6 };
  assert.ok(Math.abs(monthlyCost(u).total - 0.45) < 1e-9);
  assert.ok(allowed(u));
});

test('the first billed million of writes is refused, even with storage free', () => {
  assert.equal(allowed({ storageBytes: 1e9, classA: 1e6 + 1 }), false);
  assert.equal(allowed({ storageBytes: 1e9, classA: 1_000_001 }), false); // the ceiling is the free million
  assert.equal(allowed({ storageBytes: 1e9, classA: 1_000_000 }), true);
});

test('storage alone is refused once the bill would pass $3', () => {
  assert.equal(allowed({ storageBytes: 210e9 }), true);  // 200 GB over: $3.00
  assert.equal(allowed({ storageBytes: 211e9 }), false); // 201 GB over: $3.015
});

test('a figure that is not a number stops the run instead of passing', () => {
  assert.throws(() => assertWithinBudget({ storageBytes: 1e9, classA: NaN, classB: 0 }), /not a valid number/);
  assert.throws(() => assertWithinBudget({ storageBytes: 1e9, classA: 0, classB: 0 }, { classA: Number('x') }), /not a valid number/);
});

test('planned work counts toward the bill before it runs', () => {
  assert.throws(() => assertWithinBudget({ storageBytes: 0, classA: 999_000, classB: 0 }, { classA: 2000 }), /ceiling/);
});

test('a bad Class A ceiling stops uploads instead of switching the check off', async () => {
  const { execFileSync } = await import('node:child_process');
  const run = (value) => execFileSync(process.execPath, ['--input-type=module', '-e',
    "import { assertWithinBudget } from './src/usage.mjs'; try { assertWithinBudget({ storageBytes: 0, classA: 1, classB: 0 }); console.log('ran'); } catch (e) { console.log(e.message); }"],
    { env: { ...process.env, R2_CLASS_A_MAX: value }, encoding: 'utf8' }).trim();
  assert.match(run('abc'), /R2_CLASS_A_MAX is not a valid number/);
  assert.equal(run('5000000'), 'ran'); // can't be raised past the free million, but works
});
