/**
 * Aadhaar number rules — pure functions only.
 *
 * DigiLocker verifies the person but returns only a masked number, so the full number is typed in
 * by the employee (KYC step) or by the PM / PL (review screen) and checked here.
 */

export const AADHAAR_MISSING_ERROR =
  'Aadhaar number is missing. Enter the 12-digit number from the Aadhaar card before approving.';

// Verhoeff check digit (the scheme UIDAI uses): catches any single wrong digit and swapped neighbours.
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

function checkDigitOk(number) {
  return [...number].reverse().reduce((c, digit, i) => D[c][P[i % 8][Number(digit)]], 0) === 0;
}

/** @returns {{ ok: true, number: string } | { ok: false, error: string }} */
export function checkAadhaarNumber(raw, last4 = null) {
  const number = String(raw ?? '').replace(/[\s-]/g, '');
  if (!/^\d{12}$/.test(number)) return { ok: false, error: 'Enter the 12-digit Aadhaar number.' };
  if (!/^[2-9]/.test(number) || !checkDigitOk(number)) {
    return { ok: false, error: 'This is not a valid Aadhaar number. Please check the digits.' };
  }
  if (last4 && !number.endsWith(last4)) {
    return {
      ok: false,
      error: 'This number does not match the Aadhaar verified through DigiLocker. Please check the digits.'
    };
  }
  return { ok: true, number };
}

/** Last 4 digits from a masked (XXXXXXXX1234) or full number; null for anything else. */
export function last4FromProviderUid(raw) {
  const uid = String(raw ?? '').replace(/[\s-]/g, '');
  return /^(\d{12}|[x*•#.]*\d{4})$/i.test(uid) ? uid.slice(-4) : null;
}

export function hasAadhaarNumber(form) {
  return /^\d{12}$/.test(String(form?.aadhaar_number ?? '').trim());
}

/** Why PM / PL cannot enter or correct the number on this form, or null when they can. */
export function aadhaarEditError(form) {
  if (form?.submission_status !== 'Submitted') {
    return 'The Aadhaar number can be entered after the employee has submitted the form.';
  }
  if (hasAadhaarNumber(form) && form.payroll_review_status === 'PAYROLL_APPROVED') {
    return 'This application is already approved, so its Aadhaar number cannot be changed.';
  }
  return null;
}

export const AADHAAR_LAST4_MISMATCH = 'AADHAAR_LAST4_MISMATCH';

/**
 * Why the employee may not confirm a corrected number now, or null when they may: only right after a
 * DigiLocker last-4 mismatch (details saved, unverified, no number) and while the form is still editable.
 */
export function confirmNumberError(form, editLockError) {
  if (editLockError) return editLockError;
  const ok =
    form?.aadhaar_verified === false &&
    !hasAadhaarNumber(form) &&
    Boolean(String(form?.aad_name ?? '').trim()) &&
    /^\d{4}$/.test(String(form?.aad_last4 ?? '').trim());
  return ok ? null : 'Please verify your Aadhaar via DigiLocker first.';
}

/**
 * Typed number (saved when DigiLocker started) vs the last 4 digits DigiLocker returned.
 * @returns {'match' | 'mismatch' | 'no_last4' | 'no_number'}
 */
export function digilockerNumberDecision(storedNumber, uidLast4) {
  const number = String(storedNumber ?? '').trim();
  if (!/^\d{12}$/.test(number)) return 'no_number';
  if (!uidLast4) return 'no_last4';
  return number.endsWith(uidLast4) ? 'match' : 'mismatch';
}
