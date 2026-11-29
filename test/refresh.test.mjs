// When stored records are fetched again: mistakes here would leave data stale.
//   node --test test/refresh.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { ACTIVE, isDue, jitter, sameMoney } from '../src/refresh.mjs';

const DAY = 86400e3;
const now = Date.parse('2026-11-30T00:00:00Z');
const daysAgo = (d) => new Date(now - d * DAY).toISOString();

test('never fetched, or an unreadable date, is always due', () => {
  assert.equal(isDue(undefined, 'x', 30, now), true);
  assert.equal(isDue('not a date', 'x', 30, now), true);
});

test('due only after the refresh period plus the code\'s own jitter', () => {
  const code = '91929479';
  const j = jitter(code);
  assert.ok(j >= 0 && j <= 6);
  assert.equal(isDue(daysAgo(30 + j - 0.01), code, 30, now), false);
  assert.equal(isDue(daysAgo(30 + j + 0.01), code, 30, now), true);
});

test('jitter spreads codes across the week', () => {
  const spread = new Set(Array.from({ length: 200 }, (_, i) => jitter(String(90000000 + i))));
  assert.equal(spread.size, 7);
});

test('money is the same only when every year is present and equal', () => {
  const years = ['2025-2026', '2026-2027'];
  assert.equal(sameMoney({ '2025-2026': 5, '2026-2027': 7 }, { '2026-2027': 7, '2025-2026': 5 }, years), true);
  assert.equal(sameMoney({ '2025-2026': 5, '2026-2027': 8 }, { '2025-2026': 5, '2026-2027': 7 }, years), false);
  assert.equal(sameMoney({ '2025-2026': 5 }, { '2025-2026': 5 }, years), false); // a year missing counts as moved
  assert.equal(sameMoney(null, { '2025-2026': 5, '2026-2027': 7 }, years), false);
});

test('active statuses are the ones that can change any day', () => {
  for (const s of ['WORK ONGOING', 'Under Approval', 'ACQUISITION', 'WORK SUSPENDED']) assert.ok(ACTIVE.test(s), s);
  for (const s of ['WORK COMPLETED', 'WORK ABANDONED', 'ACTIVITY APPROVED', '']) assert.ok(!ACTIVE.test(s), s);
});
