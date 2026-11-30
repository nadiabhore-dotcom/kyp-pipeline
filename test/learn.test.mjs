import test from 'node:test';
import assert from 'node:assert/strict';
import { sectionFrom, learn } from '../src/webservice.mjs';

test('a code learnt from one work page names the next work with that code', () => {
  const x = { activityCd: 1, activityStts: 176, focusArea: 424242, totalCost: 10, outputTyp: 1, fundList: [{ schemeCode: 777001, componentCode: 777002, amountTotal: 10 }] };
  assert.equal(sectionFrom(x), null);
  learn(x, { activityStts: 'WORK ONGOING', focusArea: 'Test area', fundAllocation: [{ schemeCode: 'State scheme', componentCode: 'State part', amountTotal: 10 }] });
  const s = sectionFrom({ ...x, activityCd: 2 });
  assert.equal(s.focusArea, 'Test area');
  assert.deepEqual(s.fundAllocation, [{ schemeCode: 'State scheme', componentCode: 'State part', amountTotal: 10 }]);
});

test('funding lines with equal amounts are not paired', () => {
  const x = { activityStts: 176, focusArea: null, fundList: [{ schemeCode: 888001, componentCode: 888002, amountTotal: 5 }, { schemeCode: 888003, componentCode: 888004, amountTotal: 5 }] };
  learn(x, { activityStts: 'WORK ONGOING', fundAllocation: [{ schemeCode: 'A', componentCode: 'a', amountTotal: 5 }, { schemeCode: 'B', componentCode: 'b', amountTotal: 5 }] });
  assert.equal(sectionFrom(x), null);
});
