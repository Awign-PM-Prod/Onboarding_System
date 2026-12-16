/**
 * PAN / bank name-mismatch fallback.
 *
 * VERIFIED      – provider name matched the Aadhaar name.
 * NAME_MISMATCH – provider confirmed the document but the name differs; the
 *                 candidate may submit and the PM must verify manually.
 * PM_VERIFIED   – the PM compared the details and approved.
 */
export const KYC_STATUS_VERIFIED = 'VERIFIED';
export const KYC_STATUS_NAME_MISMATCH = 'NAME_MISMATCH';
export const KYC_STATUS_PM_VERIFIED = 'PM_VERIFIED';

export const KYC_MISMATCH_DOCS = /** @type {const} */ (['pan', 'bank']);

export function kycDocStatus(form, doc) {
  const key = doc === 'pan' ? 'kyc_pan_verification_status' : 'kyc_bank_verification_status';
  return String(form?.[key] ?? '').trim().toUpperCase();
}

/**
 * How a document was verified: 'API' | 'PM' | 'UNVERIFIED' | null (not verified yet).
 * Forms verified before statuses existed have only the boolean flag: those are API.
 */
export function kycVerificationType(form, doc) {
  const status = kycDocStatus(form, doc);
  if (status === KYC_STATUS_PM_VERIFIED) return 'PM';
  if (status === KYC_STATUS_NAME_MISMATCH) return 'UNVERIFIED';
  if (status === KYC_STATUS_VERIFIED) return 'API';
  const legacyFlag = doc === 'pan' ? form?.kyc_pan_verified : form?.kyc_bank_verified;
  return legacyFlag === true ? 'API' : null;
}

export const KYC_VERIFICATION_TYPE_LABEL = {
  API: 'Verified by API',
  PM: 'Verified manually by PM',
  UNVERIFIED: 'Unverified (name mismatch)',
};

/** Docs ('pan' | 'bank') still awaiting PM manual verification. */
export function kycUnverifiedDocs(form) {
  return KYC_MISMATCH_DOCS.filter((doc) => kycDocStatus(form, doc) === KYC_STATUS_NAME_MISMATCH);
}

/** Columns reset whenever a fresh provider check runs for PAN. */
export function clearedPanMismatchFields() {
  return {
    kyc_pan_api_name: null,
    kyc_pan_ocr_number: null,
    kyc_pan_ocr_name: null,
    kyc_pan_ocr_source_url: null,
    kyc_pan_pm_verified_by: null,
    kyc_pan_pm_verified_at: null,
  };
}

/** Columns reset whenever a fresh provider check runs for the bank account. */
export function clearedBankMismatchFields() {
  return {
    kyc_bank_api_name: null,
    kyc_bank_ocr_account_number: null,
    kyc_bank_ocr_ifsc: null,
    kyc_bank_ocr_name: null,
    kyc_bank_ocr_source_url: null,
    kyc_bank_pm_verified_by: null,
    kyc_bank_pm_verified_at: null,
  };
}

/** Full reset (form re-initiation). */
export function clearedKycMismatchFields() {
  return {
    kyc_pan_verification_status: null,
    kyc_bank_verification_status: null,
    ...clearedPanMismatchFields(),
    ...clearedBankMismatchFields(),
  };
}

/**
 * Registry names and OCR values are for PM review only. They are never sent to
 * the candidate, so entering someone else's PAN/account does not reveal the
 * registered holder's name.
 */
const INTERNAL_REVIEW_FIELDS = [
  'kyc_pan_api_name',
  'kyc_pan_ocr_number',
  'kyc_pan_ocr_name',
  'kyc_pan_ocr_source_url',
  'kyc_pan_pm_verified_by',
  'kyc_pan_pm_verified_at',
  'kyc_bank_api_name',
  'kyc_bank_ocr_account_number',
  'kyc_bank_ocr_ifsc',
  'kyc_bank_ocr_name',
  'kyc_bank_ocr_source_url',
  'kyc_bank_pm_verified_by',
  'kyc_bank_pm_verified_at',
  'aad_last4',
];

export function stripInternalKycReviewFields(form) {
  if (!form || typeof form !== 'object') return form;
  const out = { ...form };
  for (const key of INTERNAL_REVIEW_FIELDS) delete out[key];
  return out;
}

export function isImageStorageUrl(url) {
  const safe = String(url ?? '').toLowerCase().split('#')[0].split('?')[0];
  return /\.(jpe?g|png|webp|gif|bmp|heic|heif)$/.test(safe);
}

export function maskTail(value, visible = 4) {
  const s = String(value ?? '').replace(/\s/g, '');
  if (!s) return '';
  if (s.length <= visible) return s;
  return `${'X'.repeat(s.length - visible)}${s.slice(-visible)}`;
}
