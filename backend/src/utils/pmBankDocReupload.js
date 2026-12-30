import {
  KYC_STATUS_NAME_MISMATCH,
  clearedBankMismatchFields,
  isImageStorageUrl,
} from './kycNameMismatch.js';
import { namesLikelyMatch } from './nameMatch.js';

export const BANK_DOC_MAX_BYTES = 5 * 1024 * 1024;

export function pmBankDocReuploadError({ role, form }) {
  if (role !== 'PROGRAM_MANAGER') {
    return 'Only a Program Manager can re-upload the bank document.';
  }
  if (String(form?.submission_status ?? '').trim() !== 'Submitted') {
    return 'Only submitted applications can have the bank document replaced.';
  }
  const review = String(form?.review_status ?? '').trim().toUpperCase();
  if (review && review !== 'SUBMITTED' && review !== 'APPROVED') {
    return 'Bank document can be re-uploaded only while the form is waiting for PM review, PM approved, or PL approved.';
  }
  return null;
}

export function isAllowedBankDocUpload(file) {
  const mime = String(file?.mimetype || '').toLowerCase();
  if (mime.startsWith('image/')) return true;
  if (mime === 'application/pdf') return true;
  if (mime === 'application/msword') return true;
  if (mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') return true;
  const name = String(file?.originalname || '').toLowerCase();
  return /\.(pdf|doc|docx|jpe?g|png|gif|webp|heic|heif|bmp)$/.test(name);
}

export function bankDocLooksLikeImage(file) {
  const mime = String(file?.mimetype || '').toLowerCase();
  const name = String(file?.originalname || '').toLowerCase();
  return mime.startsWith('image/') || /\.(jpe?g|png|gif|webp|heic|heif|bmp)$/.test(name);
}

function digitsOnly(value) {
  return String(value ?? '').replace(/\D/g, '');
}

function normalizeIfsc(value) {
  return String(value ?? '').replace(/\s/g, '').toUpperCase();
}

export function bankOcrMismatchesForm(form, ocr) {
  if (!ocr || typeof ocr !== 'object') return false;
  const ocrAccount = digitsOnly(ocr.account_number);
  const formAccount = digitsOnly(form?.kyc_account_number);
  if (ocrAccount && formAccount && ocrAccount !== formAccount) return true;

  const ocrIfsc = normalizeIfsc(ocr.ifsc_code);
  const formIfsc = normalizeIfsc(form?.kyc_ifsc_code);
  if (ocrIfsc && formIfsc && ocrIfsc !== formIfsc) return true;

  const ocrName = String(ocr.full_name ?? '').trim();
  if (ocrName) {
    const holder = String(form?.kyc_account_holder_name ?? '').trim();
    const aadhaarName = String(form?.aad_name ?? '').trim();
    const matchesHolder = holder ? namesLikelyMatch(holder, ocrName) : false;
    const matchesAadhaar = aadhaarName ? namesLikelyMatch(aadhaarName, ocrName) : false;
    if (!matchesHolder && !matchesAadhaar) return true;
  }
  return false;
}

export function bankDocumentRecheckPatch({ form, newUrl, isImage, ocr }) {
  const patch = {
    kyc_bank_passbook_url: newUrl,
    ...clearedBankMismatchFields(),
  };

  const ocrAccount = digitsOnly(ocr?.account_number);
  const ocrIfsc = normalizeIfsc(ocr?.ifsc_code);
  const ocrName = String(ocr?.full_name ?? '').trim();

  if (isImage && isImageStorageUrl(newUrl)) {
    patch.kyc_bank_ocr_account_number = ocrAccount || null;
    patch.kyc_bank_ocr_ifsc = ocrIfsc || null;
    patch.kyc_bank_ocr_name = ocrName || null;
    patch.kyc_bank_ocr_source_url = newUrl;
  }

  if (ocrAccount) patch.kyc_account_number = ocrAccount;
  if (ocrIfsc) patch.kyc_ifsc_code = ocrIfsc;
  if (ocrName) patch.kyc_account_holder_name = ocrName;

  const detailsChanged =
    (ocrAccount && ocrAccount !== digitsOnly(form?.kyc_account_number)) ||
    (ocrIfsc && ocrIfsc !== normalizeIfsc(form?.kyc_ifsc_code)) ||
    (ocrName && ocrName !== String(form?.kyc_account_holder_name ?? '').trim());

  if (detailsChanged || bankOcrMismatchesForm({ ...form, ...patch }, ocr)) {
    patch.kyc_bank_verified = false;
    if (ocrName) {
      const aadhaarName = String(form?.aad_name ?? '').trim();
      if (aadhaarName && !namesLikelyMatch(aadhaarName, ocrName)) {
        patch.kyc_bank_verification_status = KYC_STATUS_NAME_MISMATCH;
      }
    }
  }

  return patch;
}

export function storagePathFromPublicUrl(fileUrl, bucket = 'kyc-documents') {
  const rawUrl = String(fileUrl ?? '').trim();
  if (!rawUrl) return null;
  try {
    const parsed = new URL(rawUrl);
    const marker = `/storage/v1/object/public/${bucket}/`;
    const idx = parsed.pathname.indexOf(marker);
    if (idx === -1) return null;
    const pathPart = parsed.pathname.slice(idx + marker.length);
    const normalized = decodeURIComponent(pathPart).replace(/^\/+/, '').trim();
    return normalized || null;
  } catch {
    return null;
  }
}
