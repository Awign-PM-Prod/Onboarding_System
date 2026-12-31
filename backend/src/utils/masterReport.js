/**
 * Master report — one row per employee for the Super Admin CSV on the All Clients page.
 * Spec: docs/superpowers/specs/2026-12-15-master-report-columns-design.md
 *
 * Pure functions only: the route in routes/superAdmin.js loads the data.
 */
import { EMPLOYEE_DUMP_HEADERS, buildEmployeeDumpRow, excelSafeCsvCell } from './employeeDump.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function splitClientIds(raw) {
  return String(raw ?? '')
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean);
}

/**
 * Read ?client_id= or ?client_ids=a,b.
 * No filter → { clientIds: null } (every client in the caller's scope).
 * Invalid or empty client_ids → { error }.
 */
export function parseMasterReportClientFilter(query = {}) {
  if (query.client_ids != null) {
    const clientIds = [...new Set(splitClientIds(query.client_ids))];
    if (clientIds.length === 0) return { error: 'Select at least one client.' };
    if (clientIds.some((id) => !UUID_RE.test(id))) return { error: 'Invalid client id.' };
    return { clientIds };
  }
  const single = String(query.client_id ?? '').trim();
  if (!single) return { clientIds: null };
  if (!UUID_RE.test(single)) return { error: 'Invalid client id.' };
  return { clientIds: [single] };
}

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

/** Boolean flags are written as Yes/No so Excel does not show TRUE/FALSE. */
export function csvYesNo(value) {
  if (value === true || value === false) return value ? 'Yes' : 'No';
  if (typeof value === 'string') {
    const s = value.trim().toLowerCase();
    if (s === 'true') return 'Yes';
    if (s === 'false') return 'No';
  }
  return value;
}

/** Original columns are written exactly as stored; only the added columns get Excel-safe cells. */
function plainCsvCell(value) {
  const s = value == null ? '' : String(csvYesNo(value));
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function buildMasterReportCsv(rows) {
  const lines = [MASTER_REPORT_HEADERS.join(',')];
  for (const row of rows) {
    lines.push(
      [
        ...BASE_HEADERS.map((h) => plainCsvCell(row[h])),
        ...DUMP_HEADERS_IN_REPORT.map((h) => excelSafeCsvCell(csvYesNo(row[h])))
      ].join(',')
    );
  }
  return `﻿${lines.join('\r\n')}\r\n`;
}
