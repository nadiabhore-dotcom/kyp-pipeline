// The free-space guard that protects the other apps on the shared server.
//   node --test test/disk.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { assertFreeSpace, freeBytes } from '../src/disk.mjs';

test('stops below the floor, passes above it', () => {
  assert.throws(() => assertFreeSpace(9.9e9, 10), /below the 10 GB floor/);
  assert.equal(assertFreeSpace(10e9, 10), 10e9);
});

test('a free-space figure that is not a number stops the run', () => {
  assert.throws(() => assertFreeSpace(NaN, 10), /could not be measured/);
  assert.throws(() => assertFreeSpace(50e9, NaN), /could not be measured/);
});

test('free space of this machine can be measured', () => {
  assert.ok(freeBytes('.') > 0);
});
