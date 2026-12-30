export function canPmReuploadBankDoc({ role, form, fieldKey }) {
  if (role !== 'PROGRAM_MANAGER') return false;
  if (fieldKey !== 'kyc_bank_passbook_url') return false;
  if (String(form?.submission_status ?? '').trim() !== 'Submitted') return false;
  const review = String(form?.review_status ?? '').trim().toUpperCase();
  return !review || review === 'SUBMITTED' || review === 'APPROVED';
}

export function canPmReuploadBankDocOnList({ role, row }) {
  return canPmReuploadBankDoc({
    role,
    form: {
      submission_status: row?.form_submission_status,
      review_status: row?.form_review_status
    },
    fieldKey: 'kyc_bank_passbook_url'
  });
}
