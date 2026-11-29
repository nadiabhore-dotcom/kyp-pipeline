// What is kept from each voucher detail. Everything the portal returns is kept
// except the fields listed here: payees' bank account numbers and the phone
// numbers of the officials who prepared and approved the payment. Nothing is
// lost by leaving them out, because the portal keeps serving them.
// Set KEEP_SENSITIVE_FIELDS=1 to keep these too (data owner's decision).
export const EXCLUDED_LINE_FIELDS = ['account_no', 'maker_telephone', 'checker_telephone'];
const KEEP_ALL = process.env.KEEP_SENSITIVE_FIELDS === '1';

export function keepVoucherDetail(d) {
  if (!d || KEEP_ALL) return d;
  return {
    ...d,
    paymentDetails: (d.paymentDetails ?? []).map((line) => {
      const kept = { ...line };
      for (const f of EXCLUDED_LINE_FIELDS) delete kept[f];
      return kept;
    }),
  };
}
