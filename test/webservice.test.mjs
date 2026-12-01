import test from 'node:test';
import assert from 'node:assert/strict';
import { sectionFrom } from '../src/webservice.mjs';

const record = {
  activityCd: 1, activityName: 'Drain', activityDesc: 'Drain near school', activityStts: 176, focusArea: 56, totalCost: 200000, outputTyp: 104, planCode: 9,
  fundList: [{ schemeCode: 1769, componentCode: 4249, amountTotal: 200000 }],
};

test('a web-service record gives the work page fields, with names for codes', () => {
  const s = sectionFrom(record);
  assert.equal(s.activityStts, 'WORK ONGOING');
  assert.equal(s.outputTypCd, 104);
  assert.equal(s.totalCost, 200000);
  assert.deepEqual(s.fundAllocation, [{ schemeCode: 'XV Finance Commission', componentCode: 'Tied Grant', amountTotal: 200000 }]);
  assert.equal(typeof s.focusArea, 'string');
});

test('an unknown code gives null, so the work page is fetched instead', () => {
  assert.equal(sectionFrom({ ...record, focusArea: 999999 }), null);
  assert.equal(sectionFrom({ ...record, activityStts: 1 }), null);
  assert.equal(sectionFrom({ ...record, fundList: [{ schemeCode: 1, componentCode: 4249, amountTotal: 1 }] }), null);
});

test('a work whose page never comes is kept from the web service, unknown codes marked', async () => {
  const { fallbackSection, unknownCodes } = await import('../src/webservice.mjs');
  const x = { ...record, activityStts: 185 };
  assert.deepEqual(unknownCodes(x), ['status:185']);
  const s = fallbackSection(x);
  assert.equal(s.activityStts, 'CODE 185');
  assert.deepEqual(s.codesUnresolved, ['status:185']);
  assert.deepEqual(s.fundAllocation, [{ schemeCode: 'XV Finance Commission', componentCode: 'Tied Grant', amountTotal: 200000 }]);
});
