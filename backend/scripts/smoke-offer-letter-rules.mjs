import assert from 'node:assert/strict';
import {
  OFFER_LETTER_PLACEHOLDERS,
  SAMPLE_OFFER_LETTER_VALUES,
  formatLetterDate,
  salutationFromGender,
  computeLetterCtc,
  buildOfferLetterValues,
  findMissingValues,
  checkSendGates,
  changeDetectionInputs,
  detailsChanged,
  contentHash,
  letterState,
  assertSignable,
  parseSignaturePng,
  maskMobile,
  consumeSignOtp
} from '../src/utils/offerLetterRules.js';

const TINY_PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const pick = (o, keys) => Object.fromEntries(keys.map((k) => [k, o[k]]));

const employee = {
  name: 'Amit', designation: 'BDE', date_of_joining: '2026-11-23', pay_type: 'CTC', ctc_type: 'MONTHLY',
  ctc_value: 21214, state: 'West Bengal', zone: 'zone1', onboarding_status: 'Form Submitted', email: 'amit@example.com'
};
const form = {
  aad_name: 'Amit Das', aad_gender: 'M', pd_city: 'Chanchal', review_status: 'APPROVED', payroll_review_status: 'PAYROLL_APPROVED'
};
const client = {
  entity: 'NYKAA E- RETAIL LIMITED', contract_end_date: '2027-07-31', open_ended_contract: false,
  gratuity_applicable: false, insurance_applicable: true, insurance_amount: 257
};
const now = new Date('2026-11-23T05:00:00Z');
const tpl = { id: 't' };

// Placeholder catalogue
assert.deepEqual(OFFER_LETTER_PLACEHOLDERS.map((p) => p.name), [
  'letter_date', 'salutation', 'employee_name', 'designation', 'city', 'date_of_joining', 'contract_end_date',
  'contract_tenure', 'client_name', 'annual_ctc', 'monthly_ctc', 'employee_signature', 'signed_date'
]);
assert.deepEqual(OFFER_LETTER_PLACEHOLDERS.filter((p) => p.required).map((p) => p.name), ['employee_name', 'annual_ctc', 'employee_signature']);
assert.deepEqual(OFFER_LETTER_PLACEHOLDERS.filter((p) => p.mayBeEmpty).map((p) => p.name), ['salutation', 'employee_signature', 'signed_date']);
for (const p of OFFER_LETTER_PLACEHOLDERS) {
  if (!p.mayBeEmpty) assert.ok(SAMPLE_OFFER_LETTER_VALUES[p.name], `sample value for ${p.name}`);
}

// Dates and salutation
assert.equal(formatLetterDate('2026-11-23'), '23-November-2026');
assert.equal(formatLetterDate('2026-07-01'), '01-July-2026');
assert.equal(formatLetterDate(new Date('2026-11-22T19:00:00Z')), '23-November-2026'); // IST rollover
assert.equal(salutationFromGender('F'), 'Ms.');
assert.equal(salutationFromGender('Male'), 'Mr.');
assert.equal(salutationFromGender('female'), 'Ms.');
assert.equal(salutationFromGender(''), '');
assert.equal(salutationFromGender(null), '');

// CTC entered
assert.deepEqual(
  pick(computeLetterCtc({ employee, client, minWage: 11720 }), ['ok', 'ctcAnnual', 'ctcMonthly', 'source']),
  { ok: true, ctcAnnual: 254568, ctcMonthly: 21214, source: 'ENTERED' }
);
const annual = computeLetterCtc({ employee: { ...employee, ctc_type: 'ANNUAL', ctc_value: 254568 }, client, minWage: null });
assert.equal(annual.ctcAnnual, 254568);
assert.equal(annual.ctcMonthly, 21214);

// Net pay → calculated (gratuity on, insurance off) matches the sheet
const n = computeLetterCtc({
  employee: { ...employee, pay_type: 'NET_PAY', ctc_type: null, ctc_value: 35050 },
  client: { ...client, gratuity_applicable: true, insurance_applicable: false },
  minWage: 7200
});
assert.equal(n.ok, true);
assert.equal(n.source, 'CALCULATED');
assert.equal(n.ctcMonthly, 41812);
assert.equal(n.ctcAnnual, 501744);
assert.equal(n.breakdown.netPay, 35050);
assert.deepEqual(n.inputs, { netPayMonthly: 35050, minWage: 7200, gratuityApplicable: true, insuranceMonthly: 0 });
assert.match(
  computeLetterCtc({ employee: { ...employee, pay_type: 'NET_PAY', ctc_value: 20000 }, client, minWage: null }).error,
  /minimum wage not configured/i
);
assert.equal(computeLetterCtc({ employee: { ...employee, pay_type: null }, client, minWage: 1 }).ok, false);

// Values
const ctc = { ctcAnnual: 254568, ctcMonthly: 21214 };
const v = buildOfferLetterValues({ employee, form, client, ctc, now });
assert.equal(v.letter_date, '23-November-2026');
assert.equal(v.salutation, 'Mr.');
assert.equal(v.employee_name, 'Amit Das');
assert.equal(v.designation, 'BDE');
assert.equal(v.city, 'Chanchal');
assert.equal(v.date_of_joining, '23-November-2026');
assert.equal(v.contract_end_date, '31-July-2027');
assert.equal(v.contract_tenure, '23-November-2026 to 31-July-2027');
assert.equal(v.client_name, 'NYKAA E- RETAIL LIMITED');
assert.equal(v.annual_ctc, '254568.00');
assert.equal(v.monthly_ctc, '21214');
assert.equal(v.employee_signature, '');
assert.equal(v.signed_date, '');
const openEnded = buildOfferLetterValues({ employee, form, client: { ...client, open_ended_contract: true, contract_end_date: null }, ctc, now });
assert.equal(openEnded.contract_tenure, '23-November-2026 onwards');
assert.equal(openEnded.contract_end_date, 'Open-ended');
assert.deepEqual(findMissingValues({ ...v, city: '' }, ['city', 'salutation', 'employee_signature']), ['city']);
assert.deepEqual(findMissingValues({ ...v, city: '   ' }, ['city']), ['city']);
assert.deepEqual(findMissingValues(v, ['designation']), []);

// Gates
assert.deepEqual(checkSendGates({ employee, form, activeTemplate: tpl }), []);
assert.deepEqual(
  checkSendGates({ employee, form: { ...form, payroll_review_status: 'PENDING_PAYROLL_LEAD' }, activeTemplate: tpl }),
  ['Form must be approved by PM and PL first']
);
assert.deepEqual(
  checkSendGates({ employee, form: { ...form, review_status: 'CORRECTION_REQUESTED' }, activeTemplate: tpl }),
  ['Form must be approved by PM and PL first']
);
assert.ok(checkSendGates({ employee: { ...employee, onboarding_status: 'EXITED' }, form, activeTemplate: tpl }).includes('Employee has exited'));
assert.ok(checkSendGates({ employee, form, activeTemplate: null }).includes('No offer letter template uploaded yet'));
assert.ok(checkSendGates({ employee: { ...employee, email: ' ' }, form, activeTemplate: tpl }).includes('Employee email is missing'));
assert.ok(
  checkSendGates({ employee, form: { ...form, kyc_pan_verification_status: 'NAME_MISMATCH' }, activeTemplate: tpl })
    .includes('KYC name mismatch is not resolved')
);
assert.ok(checkSendGates({ employee, form: null, activeTemplate: tpl }).includes('Form must be approved by PM and PL first'));

// Change detection
const ci = changeDetectionInputs({ employee, form, client });
assert.equal(detailsChanged(ci, changeDetectionInputs({ employee, form, client })), false);
assert.equal(detailsChanged(ci, changeDetectionInputs({ employee: { ...employee, ctc_value: 99999 }, form, client })), true);
assert.equal(detailsChanged(ci, changeDetectionInputs({ employee: { ...employee, ctc_value: '21214' }, form, client })), false);
assert.equal(detailsChanged(ci, changeDetectionInputs({ employee, form: { ...form, pd_city: 'Malda' }, client })), true);
assert.equal(detailsChanged(ci, changeDetectionInputs({ employee, form, client: { ...client, contract_end_date: '2027-08-31' } })), true);
assert.equal(detailsChanged(ci, changeDetectionInputs({ employee, form, client: { ...client, gratuity_applicable: true } })), true);
assert.equal(detailsChanged(null, ci), false);

// Hash is key-order independent and sensitive to values/template
const h = contentHash({ templateId: 't', values: { a: '1', b: '2' } });
assert.match(h, /^[0-9a-f]{64}$/);
assert.equal(h, contentHash({ templateId: 't', values: { b: '2', a: '1' } }));
assert.notEqual(h, contentHash({ templateId: 't2', values: { a: '1', b: '2' } }));
assert.notEqual(h, contentHash({ templateId: 't', values: { a: '1', b: '3' } }));

// Signability (Review Focus 3)
const sent = { status: 'SENT', expires_at: '2026-11-24T05:00:00Z' };
assert.equal(letterState(null, now), 'NONE');
assert.equal(letterState(sent, new Date('2026-11-24T04:59:59Z')), 'SENT');
assert.equal(letterState(sent, new Date('2026-11-24T05:00:00Z')), 'EXPIRED');
assert.equal(letterState({ ...sent, status: 'SIGNED' }, new Date('2026-12-30T00:00:00Z')), 'SIGNED');
assert.equal(letterState({ ...sent, status: 'SUPERSEDED' }, now), 'NONE');
assert.match(assertSignable(sent, new Date('2026-11-24T05:00:00Z')), /expired/i);
assert.match(assertSignable({ ...sent, status: 'SIGNED' }, now), /already signed/i);
assert.match(assertSignable(null, now), /no offer letter/i);
assert.equal(assertSignable(sent, new Date('2026-11-23T06:00:00Z')), null);

// Signature payload (Review Focus 4)
const okSig = parseSignaturePng('data:image/png;base64,' + TINY_PNG_B64);
assert.equal(okSig.ok, true);
assert.ok(Buffer.isBuffer(okSig.buffer));
assert.equal(parseSignaturePng('data:image/jpeg;base64,/9j/4AAQ').ok, false);
assert.equal(parseSignaturePng('').ok, false);
assert.equal(parseSignaturePng(null).ok, false);
assert.equal(parseSignaturePng('data:image/png;base64,' + Buffer.from('not a png').toString('base64')).ok, false);
const big = Buffer.concat([Buffer.from(TINY_PNG_B64, 'base64'), Buffer.alloc(301 * 1024, 1)]);
assert.equal(parseSignaturePng('data:image/png;base64,' + big.toString('base64')).ok, false);
assert.equal(maskMobile('9876543210'), '******3210');
assert.equal(maskMobile(''), '');

// Final fix 1: the sign OTP is consumed synchronously — a second concurrent request cannot reuse it
const store = new Map([['k', { otp: '123456', expires: Date.now() + 60000, letterId: 'L1' }]]);
assert.deepEqual(consumeSignOtp(store, 'k', '000000'), { ok: false, error: 'Invalid OTP' });
assert.ok(store.has('k')); // a wrong guess does not burn the OTP
assert.deepEqual(consumeSignOtp(store, 'k', '123456'), { ok: true, letterId: 'L1' });
assert.equal(store.has('k'), false);
assert.deepEqual(consumeSignOtp(store, 'k', '123456'), { ok: false, error: 'OTP expired or not found. Request a new OTP.' });
const expiredStore = new Map([['k', { otp: '123456', expires: Date.now() - 1, letterId: 'L1' }]]);
assert.equal(consumeSignOtp(expiredStore, 'k', '123456').ok, false);
assert.equal(expiredStore.has('k'), false);

console.log('smoke-offer-letter-rules: ok');
