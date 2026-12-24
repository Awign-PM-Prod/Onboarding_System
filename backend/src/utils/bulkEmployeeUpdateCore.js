/**
 * Bulk Employee ID / LWD upload — pure rules only (routes/employees.js loads data and applies the plan).
 * Spec: docs/superpowers/specs/2026-12-24-staffio-pl-access-bulk-update-design.md (Part 6)
 */

export const BULK_TEMPLATE_HEADER = ['Employee Name', 'Mobile', 'Email', 'Employee ID', 'LWD', 'Exit Reason'];

const FIELD_BY_HEADER = {
  'employee name': 'name',
  mobile: 'mobile',
  email: 'email',
  'employee id': 'empCode',
  lwd: 'lwd',
  'exit reason': 'exitReason'
};
const REQUIRED_HEADERS = ['Mobile', 'Employee ID', 'LWD'];
const JOINED = new Set(['JOINED', 'JOINED_OTHER_DATE']);
// Letters, digits and . _ / - only: keeps Excel artefacts (1.23457E+11) and filter syntax out of codes.
const EMP_CODE_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,39}$/;

const str = (v) => (v == null ? '' : String(v).trim());

/** Header-only CSV (with BOM so Excel opens it as UTF-8). */
export function buildBulkTemplateCsv() {
  return `\uFEFF${BULK_TEMPLATE_HEADER.join(',')}\r\n`;
}

/** 10-digit Indian mobile, or null. Accepts +91 / 91 / 0 prefixes, spaces, dashes and Excel's trailing ".0". */
export function normalizeMobile(raw) {
  let s = str(raw);
  if (/e\+?\d+$/i.test(s)) return null; // 9.87654E+09: Excel already lost digits
  s = s.replace(/\.0+$/, '').replace(/[\s()+-]/g, '');
  if (!/^\d+$/.test(s)) return null;
  if (s.length === 12 && s.startsWith('91')) s = s.slice(2);
  else if (s.length === 11 && s.startsWith('0')) s = s.slice(1);
  return /^[6-9]\d{9}$/.test(s) ? s : null;
}

/** 'DD-MM-YYYY' (1- or 2-digit day and month) → 'YYYY-MM-DD', or null. */
export function parseDdMmYyyy(raw) {
  const m = /^(\d{1,2})-(\d{1,2})-(\d{4})$/.exec(str(raw));
  if (!m) return null;
  const [d, mo, y] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(Date.UTC(y, mo - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== mo - 1 || date.getUTCDate() !== d) return null;
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function ddMmYyyy(iso) {
  const [y, m, d] = String(iso).slice(0, 10).split('-');
  return `${d}-${m}-${y}`;
}

/** Attendance exit code: blank = Resigned (R); Abscond (AB); Termination (T); anything else null. */
export function parseExitReason(raw) {
  const s = str(raw).toLowerCase();
  if (!s || s === 'r' || s.startsWith('resign')) return 'R';
  if (s === 'ab' || s.startsWith('abscond')) return 'AB';
  if (s === 't' || s.startsWith('terminat')) return 'T';
  return null;
}

/**
 * Spreadsheet matrix (first row = headers) → { rows } or { error }.
 * Each row: { line, name, mobile, email, empCode, lwd, exitReason } as trimmed strings; blank rows skipped.
 */
export function rowsFromMatrix(matrix) {
  if (!Array.isArray(matrix) || matrix.length === 0) return { error: 'The file is empty.' };
  const headers = matrix[0].map((h) => str(h).replace(/^\uFEFF/, '').toLowerCase());
  const index = {};
  headers.forEach((h, i) => {
    const field = FIELD_BY_HEADER[h];
    if (field && index[field] === undefined) index[field] = i;
  });
  const missing = REQUIRED_HEADERS.filter((h) => index[FIELD_BY_HEADER[h.toLowerCase()]] === undefined);
  if (missing.length) {
    return { error: `The file must have the columns: ${BULK_TEMPLATE_HEADER.join(', ')}. Missing: ${missing.join(', ')}.` };
  }
  const rows = [];
  matrix.slice(1).forEach((cells, i) => {
    const get = (field) => (index[field] === undefined ? '' : str(cells?.[index[field]]));
    const r = {
      line: i + 2,
      name: get('name'),
      mobile: get('mobile'),
      email: get('email'),
      empCode: get('empCode'),
      lwd: get('lwd'),
      exitReason: get('exitReason')
    };
    if ([r.name, r.mobile, r.email, r.empCode, r.lwd, r.exitReason].some(Boolean)) rows.push(r);
  });
  return { rows };
}

/**
 * Short hash of what an upload will do (per row: employee, Employee ID change, LWD; plus warnings).
 * Preview returns it and apply refuses when it differs, so nothing changes that the uploader did not see.
 */
export function bulkPlanFingerprint(rows, warnings) {
  const text = JSON.stringify([
    rows.map((r) => [r.line, r.employeeId, r.status, r.empCode?.from ?? null, r.empCode?.to ?? null, r.lwd?.date ?? null, r.lwd?.exitCode ?? null]),
    warnings ?? []
  ]);
  // FNV-1a, two lanes (64 bits as hex) — enough to notice a changed plan; not a security hash.
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193 ^ text.length;
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ c, 0x85ebca6b) >>> 0;
  }
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
}

/**
 * Decide what each row does.
 * employeesByMobile: Map<10-digit mobile, { id, name, emp_code, joining_status, date_of_joining, joining_actual_date }>
 *   (employees currently in this client).
 * empCodeOwners: Map<code, employeeId> for every code in the file that some employee already has.
 * Returns [{ line, mobile, employeeId, name, empCode: {from,to}|null, lwd: {date, exitCode}|null,
 *            status: 'update'|'no_change'|'error', errors: string[] }]
 */
export function planBulkRows({ rows, employeesByMobile, empCodeOwners, today }) {
  const mobiles = rows.map((r) => normalizeMobile(r.mobile));
  const mobileCount = new Map();
  for (const m of mobiles) if (m) mobileCount.set(m, (mobileCount.get(m) ?? 0) + 1);
  const codeCount = new Map();
  for (const r of rows) if (r.empCode) codeCount.set(r.empCode, (codeCount.get(r.empCode) ?? 0) + 1);

  return rows.map((r, i) => {
    const errors = [];
    const mobile = mobiles[i];
    const employee = mobile ? employeesByMobile.get(mobile) : null;
    let empCode = null;
    let lwd = null;

    if (!mobile) errors.push('Mobile must be a 10-digit number.');
    else if ((mobileCount.get(mobile) ?? 0) > 1) errors.push('This mobile appears more than once in the file.');
    else if (!employee) errors.push('No employee with this mobile in this client.');

    if (employee && !errors.length) {
      const joined = JOINED.has(str(employee.joining_status).toUpperCase());
      const current = str(employee.emp_code);

      if (r.empCode && r.empCode !== current) {
        const owner = empCodeOwners.get(r.empCode);
        if (!EMP_CODE_RE.test(r.empCode) || /^\d+(\.\d+)?e\+?\d+$/i.test(r.empCode)) {
          errors.push('Employee ID can only use letters, digits and . _ / - (up to 40 characters).');
        } else if ((codeCount.get(r.empCode) ?? 0) > 1) errors.push(`Employee ID ${r.empCode} is used on more than one row.`);
        else if (owner && owner !== employee.id) {
          errors.push(`Employee ID ${r.empCode} already belongs to another employee.`);
        } else if (!joined) errors.push('Mark them Joined first, then add the Employee ID.');
        else empCode = { from: current || null, to: r.empCode };
      }

      if (r.lwd) {
        const date = parseDdMmYyyy(r.lwd);
        const exitCode = parseExitReason(r.exitReason);
        const doj = str(employee.joining_actual_date || employee.date_of_joining).slice(0, 10);
        if (!date) errors.push('LWD must be DD-MM-YYYY, for example 31-12-2026.');
        else if (date > today) errors.push('LWD cannot be in the future.');
        else if (!joined) errors.push('Only Joined employees can be given an LWD.');
        else if (doj && date < doj) errors.push(`LWD cannot be before the joining date (${ddMmYyyy(doj)}).`);
        else if (!exitCode) errors.push('Exit Reason must be Resigned, Abscond or Termination.');
        else lwd = { date, exitCode };
      }
    }

    const status = errors.length ? 'error' : empCode || lwd ? 'update' : 'no_change';
    return {
      line: r.line,
      mobile: mobile ?? r.mobile,
      employeeId: employee?.id ?? null,
      name: employee?.name ?? r.name,
      empCode: errors.length ? null : empCode,
      lwd: errors.length ? null : lwd,
      status,
      errors
    };
  });
}
