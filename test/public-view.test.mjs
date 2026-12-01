import test from 'node:test';
import assert from 'node:assert/strict';
import { bodyView, voucherView, isOrganisation, fundFlowView } from '../src/public-view.mjs';

const voucher = {
  finyear: '2024-2025', viaWorks: ['1'],
  details: {
    voucherno: 'XVFC/2024-25/P/1', voucherdate: '18/06/2024', voucheramount: 1500, particulars: 'Wages and bricks',
    schemename: 'XV Finance Commission<br>Tied Grant', minorDesc: 'Installation of Street light',
    paymentDetails: [
      { amount: 1000, paymentmode: 'O', pfms_payment_status: 'C', received_from_desc: 'Ramesh Kumar', maker_name: 'A', maker_designation: 'PANCHAYAT SACHIV', checker_name: 'B', checker_designation: 'MUKHIYA', account_no: '123', maker_telephone: '999' },
      { amount: 500, paymentmode: 'O', pfms_payment_status: 'C', received_from_desc: 'Shiv Bricks Udyog' },
    ],
    sealed: { alg: 'x', key: 'y', data: 'z' },
  },
};

test('individual payees are counted but never named; organisations are named', () => {
  const v = voucherView('2024-2025|1', voucher);
  assert.equal(v.lines[0].payeeType, 'INDIVIDUAL');
  assert.equal(v.lines[0].payeeName, null);
  assert.equal(v.lines[1].payeeName, 'Shiv Bricks Udyog');
  assert.equal(v.reconciled, true);
  assert.equal(v.date, '2024-06-18');
  assert.equal(v.grant, 'XV Finance Commission, Tied Grant');
});

test('bank accounts, phones and the sealed block never reach the public view', () => {
  const out = JSON.stringify(bodyView({ body: { name: 'X' }, works: {}, vouchers: { k: voucher } }));
  for (const banned of ['account_no', 'telephone', 'sealed', '"123"', '"999"', 'Ramesh']) assert.ok(!out.includes(banned), banned);
});

test('names in scripts the rule does not know are treated as individuals', () => {
  assert.equal(isOrganisation('முருகன்'), false);
  assert.equal(isOrganisation('ITI LIMITED'), true);
});

test('fund flows use eGramSwaraj terms and add tied and untied', () => {
  const f = fundFlowView({ tiedOb: 10, tiedReceiptDirect: 5, tiedReceiptAuto: 5, tiedPaymentAmount: 12, tiedUb: 8, untiedOb: 1, untiedReceiptDirect: 0, untiedReceiptAuto: 2, untiedPaymentAmount: 1, untiedUb: 2 });
  assert.deepEqual(f.total, { openingBalance: 11, receipts: 12, payments: 13, closingBalance: 10 });
});
