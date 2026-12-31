import { describe, expect, it } from 'vitest';
import {
  canPmAddEmployeeId,
  joiningAsksForEmpCode,
  showPmEmployeeIdColumn
} from './pmEmployeeId';

describe('PM Employee ID column', () => {
  it('shows only for the Program Manager on Onboarding in Progress employees', () => {
    expect(
      showPmEmployeeIdColumn({
        role: 'PROGRAM_MANAGER',
        tab: 'testing',
        subtab: 'employees'
      })
    ).toBe(true);
    expect(
      showPmEmployeeIdColumn({
        role: 'SUPER_ADMIN',
        tab: 'testing',
        subtab: 'employees'
      })
    ).toBe(false);
    expect(
      showPmEmployeeIdColumn({
        role: 'PROGRAM_MANAGER',
        tab: 'pl_reviewed',
        subtab: 'approved'
      })
    ).toBe(false);
  });

  it('lets PM add an ID only after PM approval and only once', () => {
    expect(canPmAddEmployeeId({ form_review_status: 'APPROVED', emp_code: '' })).toBe(true);
    expect(canPmAddEmployeeId({ form_review_status: 'APPROVED', emp_code: 'E100' })).toBe(false);
    expect(canPmAddEmployeeId({ form_review_status: 'PENDING', emp_code: '' })).toBe(false);
  });

  it('does not ask for Emp Code again when Joined already has an Employee ID', () => {
    expect(joiningAsksForEmpCode({ joiningStatus: 'JOINED', empCode: 'E100' })).toBe(false);
    expect(joiningAsksForEmpCode({ joiningStatus: 'JOINED', empCode: '' })).toBe(true);
  });
});
