import { describe, expect, it } from 'vitest';
import { aadhaarNumberError, canEditAadhaarNumber, formatAadhaarInput, hasAadhaarNumber } from './aadhaarNumber.js';

const VALID = '999941057058'; // UIDAI's published test number

describe('aadhaar number', () => {
  it('formats typed digits in groups of four and stops at 12', () => {
    expect(formatAadhaarInput('99994105705899')).toBe('9999 4105 7058');
    expect(formatAadhaarInput('9999a4')).toBe('9999 4');
    expect(formatAadhaarInput(null)).toBe('');
  });

  it('reports why a number is not usable', () => {
    expect(aadhaarNumberError('9999 4105 7058')).toBe('');
    expect(aadhaarNumberError('9999')).toMatch(/12-digit/);
    expect(aadhaarNumberError('999941057059')).toMatch(/not a valid/);
    expect(aadhaarNumberError('099941057058')).toMatch(/not a valid/);
  });

  it('knows when a form has a full number', () => {
    expect(hasAadhaarNumber({ aadhaar_number: VALID })).toBe(true);
    expect(hasAadhaarNumber({ aadhaar_number: '' })).toBe(false);
    expect(hasAadhaarNumber(null)).toBe(false);
  });

  it('can be edited until the Payroll Lead approves, or whenever missing', () => {
    expect(canEditAadhaarNumber({ submission_status: 'Submitted', aadhaar_number: VALID })).toBe(true);
    expect(canEditAadhaarNumber({ submission_status: 'Draft' })).toBe(false);
    expect(
      canEditAadhaarNumber({ submission_status: 'Submitted', payroll_review_status: 'PAYROLL_APPROVED', aadhaar_number: VALID })
    ).toBe(false);
    expect(canEditAadhaarNumber({ submission_status: 'Submitted', payroll_review_status: 'PAYROLL_APPROVED' })).toBe(true);
  });
});
