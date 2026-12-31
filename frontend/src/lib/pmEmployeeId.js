export function showPmEmployeeIdColumn({ role, tab, subtab }) {
  return role === 'PROGRAM_MANAGER' && tab === 'testing' && subtab === 'employees';
}

export function canPmAddEmployeeId(row) {
  const approved = String(row?.form_review_status ?? '').trim().toUpperCase() === 'APPROVED';
  const existing = String(row?.emp_code ?? '').trim();
  return approved && !existing;
}

export function joiningAsksForEmpCode({ joiningStatus, empCode }) {
  const status = String(joiningStatus ?? '').trim().toUpperCase();
  if (status !== 'JOINED' && status !== 'JOINED_OTHER_DATE') return false;
  return !String(empCode ?? '').trim();
}
