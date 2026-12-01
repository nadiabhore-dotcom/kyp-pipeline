import test from 'node:test';
import assert from 'node:assert/strict';
import { adjust, setConcurrency, currentLimit } from '../src/portal.mjs';

test('the portal struggling halves the requests in flight, never below 4', () => {
  setConcurrency(16);
  assert.equal(adjust({ requests: 100, retries: 10 }), 8);
  assert.equal(adjust({ requests: 100, retries: 10 }), 4);
  assert.equal(adjust({ requests: 100, retries: 50 }), 4);
});

test('clean windows bring it back, never past the set concurrency', () => {
  setConcurrency(16);
  adjust({ requests: 100, retries: 10 });
  assert.equal(currentLimit(), 8);
  for (let i = 0; i < 10; i++) adjust({ requests: 50, retries: 0 });
  assert.equal(currentLimit(), 16);
});

test('a few retries in a busy window are not a reason to slow down', () => {
  setConcurrency(16);
  assert.equal(adjust({ requests: 200, retries: 5 }), 16);
  assert.equal(adjust({ requests: 10, retries: 5 }), 16); // too few requests to judge
});
