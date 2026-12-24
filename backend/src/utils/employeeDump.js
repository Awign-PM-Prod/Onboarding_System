/**
 * Employee Dump — row mapping and CSV for the Super Admin employee data export.
 * Spec: docs/superpowers/specs/2026-12-09-employee-dump-design.md
 *
 * Pure functions only: the route in routes/superAdmin.js loads the data.
 */
import { salutationFromGender } from './offerLetterRules.js';

export const EMPLOYEE_DUMP_HEADERS = [
  'Client Contract Code',
  'Working Country',
  'Working State',
  'Working Location',
  'Client Name',
  'Employee ID',
  'Salutation',
  'First Name',
  'Middle Name',
  'Last Name',
  'E-Mail ID',
  'Mobile No',
  'Phone No (Alternate Mobile No)',
  'Gender',
  'Date of Birth',
  'Designation',
  'PAN No',
  'Name as per PAN',
  'Aadhar No',
  'Name as per Aadhar',
  'UAN No',
  'Bank Account No',
  'IFSC Code',
  'Date of Joining',
  'Staffing Start Date',
  'Staffing End Date',
  'Staffing Status',
  'Father Name',
  'Present Address 1',
  'Present State',
  'Present City',
  'Present Pin Code',
  'Billing Cost Center',
  'Employment type'
];

/** '' = all PL-approved employees. */
export const EMPLOYEE_DUMP_STATUS_FILTERS = ['', 'joined', 'awaiting_joining', 'not_joined', 'exited'];

/** Columns of job_app_form the dump reads (route selects exactly these). */
export const EMPLOYEE_DUMP_FORM_COLUMNS = [
  'employee_id',
  'review_status',
  'payroll_review_status',
  'email',
  'email_verified',
  'pd_secondary_mobile',
  'aad_gender',
  'aad_dob',
  'kyc_pan_number',
  'kyc_pan_api_name',
  'kyc_pan_ocr_name',
  'aadhaar_number',
  'aad_name',
  'bp_pf_uan_number',
  'kyc_account_number',
  'kyc_ifsc_code',
  'pd_father_name',
  'pd_current_address',
  'pd_current_state',
  'pd_current_city',
  'pd_current_pincode'
];

const WORKING_COUNTRY = 'India';
const BILLING_COST_CENTER = 'Awign Enterprises Pvt. Ltd.';
const EMPLOYMENT_TYPE = 'Contractual';
const GENDER_LABEL = { M: 'Male', F: 'Female', X: 'Other' };
const JOINED_STATUSES = new Set(['JOINED', 'JOINED_OTHER_DATE']);

const str = (v) => (v == null ? '' : String(v).trim());
const firstNonEmpty = (...values) => values.map(str).find(Boolean) ?? '';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DUMP_FORMATS = new Set(['', 'csv', 'count']);

export function isUuid(value) {
  return typeof value === 'string' && UUID_RE.test(value.trim());
}

/**
 * Validate GET /employee-dump query params.
 * Returns { clientId, status, wantCount } or { error } (→ 400).
 */
export function parseEmployeeDumpQuery(query) {
  const q = query || {};
  const one = (v) => (Array.isArray(v) ? null : str(v));

  const status = one(q.status);
  if (status == null || !EMPLOYEE_DUMP_STATUS_FILTERS.includes(status)) return { error: 'Invalid status filter.' };

  const format = one(q.format);
  if (format == null || !DUMP_FORMATS.has(format.toLowerCase())) return { error: 'Invalid format. Use count or csv.' };

  const clientId = one(q.client_id);
  if (clientId == null || (clientId && !UUID_RE.test(clientId))) return { error: 'Invalid client_id.' };

  return { clientId: clientId || null, status, wantCount: format.toLowerCase() === 'count' };
}

const DUMP_ID_LIST_MAX = 5000;

/**
 * Validate POST /employee-dump body: { client_ids: [], employee_ids?: [], status, format }.
 * client_ids [] = every client; employee_ids omitted = every employee of those clients.
 * Returns { clientIds, employeeIds, status, wantCount } or { error } (→ 400).
 */
export function parseEmployeeDumpBody(body) {
  const b = body || {};
  const status = str(b.status);
  if (!EMPLOYEE_DUMP_STATUS_FILTERS.includes(status)) return { error: 'Invalid status filter.' };
  const format = str(b.format).toLowerCase();
  if (format && !DUMP_FORMATS.has(format)) return { error: 'Invalid format. Use count or csv.' };

  const idList = (v) => (v == null ? [] : Array.isArray(v) ? v.map(str) : null);
  const clientIds = idList(b.client_ids);
  if (!clientIds || clientIds.length > DUMP_ID_LIST_MAX || clientIds.some((id) => !UUID_RE.test(id))) {
    return { error: 'Invalid client id.' };
  }
  let employeeIds = null;
  if (b.employee_ids != null) {
    employeeIds = idList(b.employee_ids);
    if (!employeeIds || employeeIds.length > DUMP_ID_LIST_MAX || employeeIds.some((id) => !UUID_RE.test(id))) {
      return { error: 'Invalid employee id.' };
    }
    if (employeeIds.length === 0) return { error: 'Select at least one employee.' };
  }
  return { clientIds: [...new Set(clientIds)], employeeIds, status, wantCount: format === 'count' };
}

export function isPlApproved(form) {
  if (!form) return false;
  return str(form.review_status) === 'APPROVED' && str(form.payroll_review_status) === 'PAYROLL_APPROVED';
}

export function splitName(name) {
  const parts = str(name).split(/\s+/).filter(Boolean);
  if (parts.length === 0) return { first: '', middle: '', last: '' };
  if (parts.length === 1) return { first: parts[0], middle: '', last: '' };
  return { first: parts[0], middle: parts.slice(1, -1).join(' '), last: parts[parts.length - 1] };
}

export function staffingStatus(employee) {
  if (str(employee?.onboarding_status).toUpperCase() === 'EXITED') return 'Exited';
  const joining = str(employee?.joining_status).toUpperCase();
  if (JOINED_STATUSES.has(joining)) return 'Joined';
  if (joining === 'NOT_JOINED') return 'Not Joined';
  if (joining === 'JOINED_ABSCONDED') return 'Absconded';
  return 'Awaiting Joining';
}

export function matchesStatusFilter(employee, filter) {
  if (str(employee?.onboarding_status).toUpperCase() === 'AVAILABLE') return false;
  const status = staffingStatus(employee);
  switch (str(filter)) {
    case '':
      return true;
    case 'joined':
      return status === 'Joined';
    case 'awaiting_joining':
      return status === 'Awaiting Joining';
    case 'not_joined':
      return status === 'Not Joined' || status === 'Absconded';
    case 'exited':
      return status === 'Exited';
    default:
      return false;
  }
}

const IST_DATE = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kolkata',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric'
});

export function formatDumpDate(value) {
  const s = str(value);
  if (!s) return '';
  const plain = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (plain) return `${plain[3]}-${plain[2]}-${plain[1]}`;
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return '';
  const parts = Object.fromEntries(IST_DATE.formatToParts(d).map((p) => [p.type, p.value]));
  return `${parts.day}-${parts.month}-${parts.year}`;
}

function effectiveJoiningDate(employee) {
  if (str(employee?.joining_status).toUpperCase() === 'JOINED_OTHER_DATE' && str(employee?.joining_actual_date)) {
    return employee.joining_actual_date;
  }
  return employee?.date_of_joining ?? null;
}

/** '+91 98765-43210' / '919876543210' → '9876543210'; anything else is left as stored. */
function tenDigitMobile(value) {
  const raw = str(value);
  const digits = raw.replace(/\D/g, '');
  if (digits.length === 10) return digits;
  if (digits.length === 12 && digits.startsWith('91')) return digits.slice(2);
  return raw;
}

function pickEmail(employee, form) {
  if (form?.email_verified && str(form?.email)) return str(form.email);
  return firstNonEmpty(employee?.email, form?.email);
}

export function buildEmployeeDumpRow({ employee, client, form, assignment }) {
  const f = form || {};
  const name = splitName(employee?.name);
  const doj = formatDumpDate(effectiveJoiningDate(employee));

  const values = {
    'Client Contract Code': str(client?.contract_code),
    'Working Country': WORKING_COUNTRY,
    'Working State': firstNonEmpty(employee?.state, client?.state),
    'Working Location': str(employee?.region),
    'Client Name': str(client?.client_name),
    // Exit clears employees.emp_code; the closed assignment keeps a copy.
    'Employee ID': firstNonEmpty(employee?.emp_code, assignment?.emp_code),
    Salutation: salutationFromGender(f.aad_gender),
    'First Name': name.first,
    'Middle Name': name.middle,
    'Last Name': name.last,
    'E-Mail ID': pickEmail(employee, form),
    'Mobile No': tenDigitMobile(employee?.mobile),
    'Phone No (Alternate Mobile No)': tenDigitMobile(f.pd_secondary_mobile),
    Gender: GENDER_LABEL[str(f.aad_gender).toUpperCase()] ?? '',
    'Date of Birth': formatDumpDate(f.aad_dob),
    Designation: str(employee?.designation),
    'PAN No': str(f.kyc_pan_number),
    'Name as per PAN': firstNonEmpty(f.kyc_pan_api_name, f.kyc_pan_ocr_name),
    'Aadhar No': str(f.aadhaar_number),
    'Name as per Aadhar': str(f.aad_name),
    'UAN No': firstNonEmpty(f.bp_pf_uan_number, employee?.payroll_pf_uan_number),
    'Bank Account No': str(f.kyc_account_number),
    'IFSC Code': str(f.kyc_ifsc_code),
    'Date of Joining': doj,
    'Staffing Start Date': formatDumpDate(assignment?.assigned_at) || doj,
    'Staffing End Date': formatDumpDate(assignment?.left_at) || formatDumpDate(client?.contract_end_date),
    'Staffing Status': staffingStatus(employee),
    'Father Name': str(f.pd_father_name),
    'Present Address 1': str(f.pd_current_address),
    'Present State': str(f.pd_current_state),
    'Present City': str(f.pd_current_city),
    'Present Pin Code': str(f.pd_current_pincode),
    'Billing Cost Center': BILLING_COST_CENTER,
    'Employment type': EMPLOYMENT_TYPE
  };

  return Object.fromEntries(EMPLOYEE_DUMP_HEADERS.map((h) => [h, values[h] ?? '']));
}

/**
 * Excel-safe CSV cell:
 * long or zero-led digit strings stay text (no 1.23E+11, no lost leading zeros),
 * typed text cannot run as a formula, and special characters are quoted.
 */
export function excelSafeCsvCell(value) {
  let s = str(value);
  if (/^(\d{12,}|0\d+)$/.test(s)) s = `="${s}"`;
  else if (/^[=+\-@]/.test(s)) s = `'${s}`;
  if (/[",\n\r]/.test(s)) s = `"${s.replace(/"/g, '""')}"`;
  return s;
}

export function buildEmployeeDumpCsv(rows) {
  const lines = [EMPLOYEE_DUMP_HEADERS.map(excelSafeCsvCell).join(',')];
  for (const row of rows || []) {
    lines.push(EMPLOYEE_DUMP_HEADERS.map((h) => excelSafeCsvCell(row?.[h])).join(','));
  }
  return `﻿${lines.join('\r\n')}\r\n`;
}
