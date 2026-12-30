import { describe, expect, it } from 'vitest';
import { canPmReuploadBankDoc, canPmReuploadBankDocOnList } from './pmBankDocReupload.js';

const waitingForm = {
  submission_status: 'Submitted',
  review_status: 'SUBMITTED',
};

describe('PM bank document re-upload button', () => {
  it('shows for a Program Manager on the bank document while waiting for review, after PM approval, and after PL approval', () => {
    expect(
      canPmReuploadBankDoc({
        role: 'PROGRAM_MANAGER',
        form: waitingForm,
        fieldKey: 'kyc_bank_passbook_url',
      })
    ).toBe(true);
    expect(
      canPmReuploadBankDoc({
        role: 'PROGRAM_MANAGER',
        form: { ...waitingForm, review_status: 'APPROVED' },
        fieldKey: 'kyc_bank_passbook_url',
      })
    ).toBe(true);
    expect(
      canPmReuploadBankDoc({
        role: 'PROGRAM_MANAGER',
        form: {
          ...waitingForm,
          review_status: 'APPROVED',
          payroll_review_status: 'PAYROLL_APPROVED',
        },
        fieldKey: 'kyc_bank_passbook_url',
      })
    ).toBe(true);
  });

  it('hides for Super Admin and for other documents', () => {
    expect(
      canPmReuploadBankDoc({
        role: 'SUPER_ADMIN',
        form: waitingForm,
        fieldKey: 'kyc_bank_passbook_url',
      })
    ).toBe(false);
    expect(
      canPmReuploadBankDoc({
        role: 'PROGRAM_MANAGER',
        form: waitingForm,
        fieldKey: 'kyc_pan_card_url',
      })
    ).toBe(false);
  });

  it('hides for form sent, PM rejected, and correction requested', () => {
    expect(
      canPmReuploadBankDoc({
        role: 'PROGRAM_MANAGER',
        form: { submission_status: null, review_status: null },
        fieldKey: 'kyc_bank_passbook_url',
      })
    ).toBe(false);
    expect(
      canPmReuploadBankDoc({
        role: 'PROGRAM_MANAGER',
        form: { ...waitingForm, review_status: 'REJECTED' },
        fieldKey: 'kyc_bank_passbook_url',
      })
    ).toBe(false);
    expect(
      canPmReuploadBankDoc({
        role: 'PROGRAM_MANAGER',
        form: { ...waitingForm, review_status: 'CORRECTION_REQUESTED' },
        fieldKey: 'kyc_bank_passbook_url',
      })
    ).toBe(false);
  });
});

describe('PM bank document re-upload on the Employees list', () => {
  it('shows for waiting review, PM approved, and PL approved rows', () => {
    expect(
      canPmReuploadBankDocOnList({
        role: 'PROGRAM_MANAGER',
        row: { form_submission_status: 'Submitted', form_review_status: 'SUBMITTED' }
      })
    ).toBe(true);
    expect(
      canPmReuploadBankDocOnList({
        role: 'PROGRAM_MANAGER',
        row: { form_submission_status: 'Submitted', form_review_status: 'APPROVED' }
      })
    ).toBe(true);
    expect(
      canPmReuploadBankDocOnList({
        role: 'PROGRAM_MANAGER',
        row: {
          form_submission_status: 'Submitted',
          form_review_status: 'APPROVED',
          form_payroll_review_status: 'PAYROLL_APPROVED'
        }
      })
    ).toBe(true);
  });

  it('hides when the employee has not filled the form yet', () => {
    expect(
      canPmReuploadBankDocOnList({
        role: 'PROGRAM_MANAGER',
        row: { form_submission_status: null, form_review_status: null }
      })
    ).toBe(false);
  });

  it('hides for Super Admin, form sent, and PM rejected rows', () => {
    expect(
      canPmReuploadBankDocOnList({
        role: 'SUPER_ADMIN',
        row: { form_submission_status: 'Submitted', form_review_status: 'SUBMITTED' }
      })
    ).toBe(false);
    expect(
      canPmReuploadBankDocOnList({
        role: 'PROGRAM_MANAGER',
        row: { form_submission_status: null, form_review_status: null }
      })
    ).toBe(false);
    expect(
      canPmReuploadBankDocOnList({
        role: 'PROGRAM_MANAGER',
        row: { form_submission_status: 'Submitted', form_review_status: 'REJECTED' }
      })
    ).toBe(false);
  });
});
