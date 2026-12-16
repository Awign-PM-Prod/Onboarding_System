// Same rules as backend/src/utils/aadhaarNumber.js; the server has the final say.

const D = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
  [1, 2, 3, 4, 0, 6, 7, 8, 9, 5],
  [2, 3, 4, 0, 1, 7, 8, 9, 5, 6],
  [3, 4, 0, 1, 2, 8, 9, 5, 6, 7],
  [4, 0, 1, 2, 3, 9, 5, 6, 7, 8],
  [5, 9, 8, 7, 6, 0, 4, 3, 2, 1],
  [6, 5, 9, 8, 7, 1, 0, 4, 3, 2],
  [7, 6, 5, 9, 8, 2, 1, 0, 4, 3],
  [8, 7, 6, 5, 9, 3, 2, 1, 0, 4],
  [9, 8, 7, 6, 5, 4, 3, 2, 1, 0]
];
const P = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
  [1, 5, 7, 6, 2, 8, 3, 0, 9, 4],
  [5, 8, 0, 3, 7, 9, 6, 1, 4, 2],
  [8, 9, 1, 6, 0, 4, 3, 5, 2, 7],
  [9, 4, 5, 3, 1, 2, 6, 8, 7, 0],
  [4, 2, 8, 6, 5, 7, 3, 9, 0, 1],
  [2, 7, 9, 3, 8, 0, 6, 4, 1, 5],
  [7, 0, 4, 6, 9, 1, 3, 2, 5, 8]
];

export function aadhaarDigits(raw) {
  return String(raw ?? '').replace(/\D/g, '').slice(0, 12);
}

/** "999941057058" → "9999 4105 7058", as printed on the card. */
export function formatAadhaarInput(raw) {
  return aadhaarDigits(raw).replace(/(\d{4})(?=\d)/g, '$1 ');
}

/** Empty string when the number is usable. */
export function aadhaarNumberError(raw) {
  const number = aadhaarDigits(raw);
  if (number.length !== 12) return 'Enter the 12-digit Aadhaar number.';
  const checkDigitOk =
    [...number].reverse().reduce((c, digit, i) => D[c][P[i % 8][Number(digit)]], 0) === 0;
  if (!/^[2-9]/.test(number) || !checkDigitOk) {
    return 'This is not a valid Aadhaar number. Please check the digits.';
  }
  return '';
}

export function hasAadhaarNumber(form) {
  return /^\d{12}$/.test(String(form?.aadhaar_number ?? '').trim());
}

/** PM / PL can fill a missing number any time, or correct one until the Payroll Lead approves. */
export function canEditAadhaarNumber(form) {
  if (form?.submission_status !== 'Submitted') return false;
  return !hasAadhaarNumber(form) || form.payroll_review_status !== 'PAYROLL_APPROVED';
}
