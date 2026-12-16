import assert from 'node:assert/strict';
import {
  aadhaarEditError,
  checkAadhaarNumber,
  hasAadhaarNumber,
  last4FromProviderUid
} from '../src/utils/aadhaarNumber.js';

function check(name, fn) {
  fn();
  console.log(`ok - ${name}`);
}

// UIDAI's published test number; passes the check digit.
const VALID = '999941057058';

check('checkAadhaarNumber: accepts a valid number, with or without spaces', () => {
  assert.deepEqual(checkAadhaarNumber(VALID), { ok: true, number: VALID });
  assert.deepEqual(checkAadhaarNumber('9999 4105 7058'), { ok: true, number: VALID });
});

check('checkAadhaarNumber: rejects wrong length, wrong start, typos', () => {
  assert.match(checkAadhaarNumber('').error, /12-digit/);
  assert.match(checkAadhaarNumber('XXXXXXXX7058').error, /12-digit/);
  assert.match(checkAadhaarNumber('9999410570581').error, /12-digit/);
  assert.match(checkAadhaarNumber('099941057058').error, /not a valid/);
  assert.match(checkAadhaarNumber('999941057059').error, /not a valid/); // one wrong digit
  assert.match(checkAadhaarNumber('999941050758').error, /not a valid/); // two digits swapped
});

check('checkAadhaarNumber: must end with the DigiLocker digits when known', () => {
  assert.equal(checkAadhaarNumber(VALID, '7058').ok, true);
  assert.match(checkAadhaarNumber(VALID, '1234').error, /does not match/);
  assert.equal(checkAadhaarNumber(VALID, null).ok, true);
});

check('last4FromProviderUid: masked or full numbers only', () => {
  assert.equal(last4FromProviderUid('XXXXXXXX7058'), '7058');
  assert.equal(last4FromProviderUid('xxxx-xxxx-7058'), '7058');
  assert.equal(last4FromProviderUid('**** **** 7058'), '7058');
  assert.equal(last4FromProviderUid('7058'), '7058');
  assert.equal(last4FromProviderUid(VALID), '7058');
  assert.equal(last4FromProviderUid('a3f9c27058'), null); // some other id
  assert.equal(last4FromProviderUid('12345678'), null);
  assert.equal(last4FromProviderUid(null), null);
});

check('hasAadhaarNumber: only a full saved number counts', () => {
  assert.equal(hasAadhaarNumber({ aadhaar_number: VALID }), true);
  assert.equal(hasAadhaarNumber({ aadhaar_number: '7058' }), false);
  assert.equal(hasAadhaarNumber({ aadhaar_number: null }), false);
  assert.equal(hasAadhaarNumber(null), false);
});

check('aadhaarEditError: submitted forms only; locked once approved with a number', () => {
  assert.match(aadhaarEditError({ submission_status: 'Draft' }), /submitted/);
  assert.equal(aadhaarEditError({ submission_status: 'Submitted' }), null);
  assert.equal(
    aadhaarEditError({ submission_status: 'Submitted', payroll_review_status: 'PENDING_PAYROLL_LEAD', aadhaar_number: VALID }),
    null
  );
  assert.match(
    aadhaarEditError({ submission_status: 'Submitted', payroll_review_status: 'PAYROLL_APPROVED', aadhaar_number: VALID }),
    /already approved/
  );
  // Approved earlier without a number: it can still be filled in.
  assert.equal(aadhaarEditError({ submission_status: 'Submitted', payroll_review_status: 'PAYROLL_APPROVED' }), null);
});
