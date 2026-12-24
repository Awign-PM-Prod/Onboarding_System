/**
 * Master report — one row per employee for the Super Admin CSV on the All Clients page.
 * Spec: docs/superpowers/specs/2026-12-15-master-report-columns-design.md
 *
 * Pure functions only: the route in routes/superAdmin.js loads the data.
 */
import { EMPLOYEE_DUMP_HEADERS, buildEmployeeDumpRow, excelSafeCsvCell } from './employeeDump.js';

const BASE_HEADERS = [
  'client_name',
  'contract_code',
  'client_state',
  'payroll_lead',
  'program_manager',
  'emp_code',
  'employee_name',
  'mobile',
  'email',
  'onboarding_status',
  'form_submission_status',
  'pm_review_status',
  'payroll_review_status',
  'pay_type',
  'ctc_type',
  'ctc_value',
  'employee_state',
  'designation',
  'date_of_joining',
  'joining_status'
];

// emp_code is already a base column, so the dump's Employee ID is not repeated.
const DUMP_HEADERS_IN_REPORT = EMPLOYEE_DUMP_HEADERS.filter((h) => h !== 'Employee ID');
export const MASTER_REPORT_HEADERS = [...BASE_HEADERS, ...DUMP_HEADERS_IN_REPORT];

export function buildMasterReportRow({ employee, client, form, assignment }) {
  const row = {
    client_name: client?.client_name ?? '',
    contract_code: client?.contract_code ?? '',
    client_state: client?.state ?? '',
    payroll_lead: client?.payroll_lead_name ?? '',
    program_manager: client?.program_manager?.name ?? '',
    // Exit clears employees.emp_code; the closed assignment keeps a copy.
    emp_code: employee.emp_code || assignment?.emp_code || '',
    employee_name: employee.name ?? '',
    mobile: employee.mobile ?? '',
    email: employee.email ?? '',
    onboarding_status: employee.onboarding_status ?? '',
    form_submission_status: form?.submission_status ?? '',
    pm_review_status: form?.review_status ?? '',
    payroll_review_status: form?.payroll_review_status ?? '',
    pay_type: employee.pay_type ?? '',
    ctc_type: employee.ctc_type ?? '',
    ctc_value: employee.ctc_value ?? '',
    employee_state: employee.state ?? '',
    designation: employee.designation ?? '',
    date_of_joining: employee.date_of_joining ?? '',
    joining_status: employee.joining_status ?? '',
    ...buildEmployeeDumpRow({ employee, client, form, assignment })
  };
  // The dump never contains AVAILABLE employees, so its status label does not cover them.
  if (employee.onboarding_status === 'AVAILABLE') row['Staffing Status'] = 'Available';
  return row;
}

/** Original columns are written exactly as stored; only the added columns get Excel-safe cells. */
function plainCsvCell(value) {
  const s = value == null ? '' : String(value);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function buildMasterReportCsv(rows) {
  const lines = [MASTER_REPORT_HEADERS.join(',')];
  for (const row of rows) {
    lines.push(
      [
        ...BASE_HEADERS.map((h) => plainCsvCell(row[h])),
        ...DUMP_HEADERS_IN_REPORT.map((h) => excelSafeCsvCell(row[h]))
      ].join(',')
    );
  }
  return `﻿${lines.join('\r\n')}\r\n`;
}
