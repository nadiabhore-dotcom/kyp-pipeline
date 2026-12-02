import test from 'node:test';
import assert from 'node:assert/strict';
import { adjust, setConcurrency, currentLimit, isNightInIndia } from '../src/portal.mjs';

const DAY = new Date('2026-12-02T06:30:00Z'); // 12:00 IST
const NIGHT = new Date('2026-12-02T18:30:00Z'); // 00:00 IST

test('the portal struggling halves the requests in flight, never below 4', () => {
  setConcurrency(16);
  assert.equal(adjust({ requests: 100, retries: 10 }, DAY), 8);
  assert.equal(adjust({ requests: 100, retries: 10 }, DAY), 4);
  assert.equal(adjust({ requests: 100, retries: 50 }, DAY), 4);
});

test('clean windows bring it back, never past the set concurrency', () => {
  setConcurrency(16);
  adjust({ requests: 100, retries: 10 }, DAY);
  assert.equal(currentLimit(), 8);
  for (let i = 0; i < 10; i++) adjust({ requests: 50, retries: 0 }, DAY);
  assert.equal(currentLimit(), 16);
});

test('a few retries in a busy window are not a reason to slow down', () => {
  setConcurrency(16);
  assert.equal(adjust({ requests: 200, retries: 5 }, DAY), 16);
  assert.equal(adjust({ requests: 10, retries: 5 }, DAY), 16); // too few requests to judge
});

test('night in India is 22:00 to 06:00 IST', () => {
  assert.equal(isNightInIndia(new Date('2026-12-02T16:29:00Z')), false); // 21:59 IST
  assert.equal(isNightInIndia(new Date('2026-12-02T16:30:00Z')), true); // 22:00 IST
  assert.equal(isNightInIndia(new Date('2026-12-03T00:29:00Z')), true); // 05:59 IST
  assert.equal(isNightInIndia(new Date('2026-12-03T00:30:00Z')), false); // 06:00 IST
});

test('at night the requests climb to twice the set concurrency, and drop back at 06:00', () => {
  setConcurrency(16);
  for (let i = 0; i < 20; i++) adjust({ requests: 50, retries: 0 }, NIGHT);
  assert.equal(currentLimit(), 32);
  assert.equal(adjust({ requests: 100, retries: 10 }, NIGHT), 16); // still eases off when the portal struggles
  for (let i = 0; i < 20; i++) adjust({ requests: 50, retries: 0 }, NIGHT);
  assert.equal(adjust({ requests: 50, retries: 0 }, DAY), 16);
});
