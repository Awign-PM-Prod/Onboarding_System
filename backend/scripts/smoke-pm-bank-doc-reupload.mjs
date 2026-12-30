import assert from 'node:assert/strict';
import {
  bankDocumentRecheckPatch,
  isAllowedBankDocUpload,
  pmBankDocReuploadError,
} from '../src/utils/pmBankDocReupload.js';

function check(name, fn) {
  fn();
  console.log(`ok - ${name}`);
}

const waitingForm = {
  submission_status: 'Submitted',
  review_status: 'SUBMITTED',
  kyc_account_number: '123456789012',
  kyc_ifsc_code: 'HDFC0001234',
  kyc_account_holder_name: 'SUBIN JACOB P',
  aad_name: 'SUBIN JACOB P',
  kyc_bank_verification_status: 'VERIFIED',
  kyc_bank_verified: true,
};

check('PM can re-upload while waiting for review, after PM approval, and after PL approval', () => {
  assert.equal(pmBankDocReuploadError({ role: 'PROGRAM_MANAGER', form: waitingForm }), null);
  assert.equal(
    pmBankDocReuploadError({ role: 'PROGRAM_MANAGER', form: { ...waitingForm, review_status: '' } }),
    null
  );
  assert.equal(
    pmBankDocReuploadError({
      role: 'PROGRAM_MANAGER',
      form: { ...waitingForm, review_status: 'APPROVED' },
    }),
    null
  );
  assert.equal(
    pmBankDocReuploadError({
      role: 'PROGRAM_MANAGER',
      form: { ...waitingForm, review_status: 'APPROVED', payroll_review_status: 'PAYROLL_APPROVED' },
    }),
    null
  );
});

check('Super Admin, Payroll Lead, and other roles cannot re-upload', () => {
  assert.match(pmBankDocReuploadError({ role: 'SUPER_ADMIN', form: waitingForm }), /Program Manager/);
  assert.match(pmBankDocReuploadError({ role: 'PAYROLL_LEAD', form: waitingForm }), /Program Manager/);
});

check('re-upload is blocked for form sent, PM rejected, or correction request', () => {
  assert.match(
    pmBankDocReuploadError({
      role: 'PROGRAM_MANAGER',
      form: { ...waitingForm, review_status: 'REJECTED' },
    }),
    /PM review/
  );
  assert.match(
    pmBankDocReuploadError({
      role: 'PROGRAM_MANAGER',
      form: { ...waitingForm, review_status: 'CORRECTION_REQUESTED' },
    }),
    /PM review/
  );
  assert.match(
    pmBankDocReuploadError({
      role: 'PROGRAM_MANAGER',
      form: { ...waitingForm, submission_status: 'Draft' },
    }),
    /submitted/
  );
});

check('bank document accepts image, PDF, and Word files', () => {
  assert.equal(isAllowedBankDocUpload({ mimetype: 'image/jpeg', originalname: 'cheque.jpg' }), true);
  assert.equal(isAllowedBankDocUpload({ mimetype: 'application/pdf', originalname: 'passbook.pdf' }), true);
  assert.equal(
    isAllowedBankDocUpload({
      mimetype: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      originalname: 'statement.docx',
    }),
    true
  );
  assert.equal(isAllowedBankDocUpload({ mimetype: 'text/plain', originalname: 'notes.txt' }), false);
});

check('re-upload stores only the new bank details from the new document', () => {
  const patch = bankDocumentRecheckPatch({
    form: waitingForm,
    newUrl: 'https://example.com/new-cheque.webp',
    isImage: true,
    ocr: {
      account_number: '555566667777',
      ifsc_code: 'SBIN0001234',
      full_name: 'NEW HOLDER',
    },
  });
  assert.equal(patch.kyc_bank_passbook_url, 'https://example.com/new-cheque.webp');
  assert.equal(patch.kyc_account_number, '555566667777');
  assert.equal(patch.kyc_ifsc_code, 'SBIN0001234');
  assert.equal(patch.kyc_account_holder_name, 'NEW HOLDER');
  assert.equal(patch.kyc_bank_ocr_account_number, '555566667777');
  assert.equal(patch.kyc_bank_ocr_ifsc, 'SBIN0001234');
  assert.equal(patch.kyc_bank_ocr_name, 'NEW HOLDER');
  assert.equal(patch.kyc_bank_ocr_source_url, 'https://example.com/new-cheque.webp');
  assert.equal(patch.kyc_bank_verified, false);
});

check('OCR mismatch on the new document flags the bank check for PM review', () => {
  const patch = bankDocumentRecheckPatch({
    form: waitingForm,
    newUrl: 'https://example.com/other-cheque.webp',
    isImage: true,
    ocr: {
      account_number: '999999999999',
      ifsc_code: 'HDFC0001234',
      full_name: 'SOMEONE ELSE',
    },
  });
  assert.equal(patch.kyc_bank_verification_status, 'NAME_MISMATCH');
  assert.equal(patch.kyc_bank_verified, false);
  assert.equal(patch.kyc_bank_ocr_account_number, '999999999999');
  assert.equal(patch.kyc_bank_pm_verified_by, null);
});

check('old OCR bank details are cleared when the new document has no readable details', () => {
  const patch = bankDocumentRecheckPatch({
    form: {
      ...waitingForm,
      kyc_bank_ocr_account_number: '123456789012',
      kyc_bank_ocr_ifsc: 'HDFC0001234',
      kyc_bank_ocr_name: 'SUBIN JACOB P',
      kyc_bank_ocr_source_url: 'https://example.com/old-cheque.webp',
    },
    newUrl: 'https://example.com/new-statement.pdf',
    isImage: false,
    ocr: null,
  });
  assert.equal(patch.kyc_bank_passbook_url, 'https://example.com/new-statement.pdf');
  assert.equal(patch.kyc_bank_ocr_account_number, null);
  assert.equal(patch.kyc_bank_ocr_ifsc, null);
  assert.equal(patch.kyc_bank_ocr_name, null);
  assert.equal(patch.kyc_bank_ocr_source_url, null);
  assert.equal(patch.kyc_account_number, undefined);
});
