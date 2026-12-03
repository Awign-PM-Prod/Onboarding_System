/**
 * How a PAN / bank account was verified: 'API' | 'PM' | 'UNVERIFIED' | null.
 * Mirrors backend utils/kycNameMismatch.js kycVerificationType. Forms verified
 * before statuses existed only have the boolean flag: those count as API.
 */
export function kycVerificationType(form, doc) {
  const statusKey = doc === 'pan' ? 'kyc_pan_verification_status' : 'kyc_bank_verification_status';
  const status = String(form?.[statusKey] ?? '').trim().toUpperCase();
  if (status === 'PM_VERIFIED') return 'PM';
  if (status === 'NAME_MISMATCH') return 'UNVERIFIED';
  if (status === 'VERIFIED') return 'API';
  const legacyFlag = doc === 'pan' ? form?.kyc_pan_verified : form?.kyc_bank_verified;
  return legacyFlag === true ? 'API' : null;
}
