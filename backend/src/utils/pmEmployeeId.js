const EMP_CODE_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,39}$/;

export function normalizeEmployeeId(raw) {
  return String(raw ?? '').trim();
}

export function employeeIdError(raw) {
  const code = normalizeEmployeeId(raw);
  if (!code) return 'Employee ID is required.';
  if (!EMP_CODE_RE.test(code) || /^\d+(\.\d+)?e\+?\d+$/i.test(code)) {
    return 'Employee ID can only use letters, digits and . _ / - (up to 40 characters).';
  }
  return null;
}

export function canPmAddEmployeeId({ role, reviewStatus, empCode }) {
  if (String(role ?? '').trim().toUpperCase() !== 'PROGRAM_MANAGER') return false;
  if (String(reviewStatus ?? '').trim().toUpperCase() !== 'APPROVED') return false;
  return !normalizeEmployeeId(empCode);
}

export function joiningAsksForEmpCode({ joiningStatus, empCode }) {
  const status = String(joiningStatus ?? '').trim().toUpperCase();
  if (status !== 'JOINED' && status !== 'JOINED_OTHER_DATE') return false;
  return !normalizeEmployeeId(empCode);
}
