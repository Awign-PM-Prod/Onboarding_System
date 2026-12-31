const LOCAL_RE = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::\d{2})?$/;
const IST_OFFSET = '+05:30';

export const ACTIVITY_EXPORT_HEADERS = [
  'Date',
  'Time',
  'Actor',
  'Role',
  'Action',
  'Summary',
  'Client',
  'Changed fields',
  'Employee Ids',
  'Employee name',
  'Employee ID',
  'Other details'
];

const ROLE_LABELS = {
  PAYROLL_LEAD: 'Payroll Lead',
  PROGRAM_MANAGER: 'Program Manager',
  SUPER_ADMIN: 'Super Admin',
  PAYROLL_HEAD: 'Payroll Head',
  EMPLOYEE: 'Employee'
};

const META_SKIP_KEYS = new Set([
  'changes',
  'policy_change_count',
  'employee_ids',
  'employee_name',
  'emp_code'
]);

function csvCell(value) {
  const s = value == null ? '' : String(value);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function metaLabel(key) {
  return String(key || '')
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function formatMetaValue(value) {
  if (value == null || value === '') return '';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (Array.isArray(value)) {
    if (value.length === 0) return '';
    if (value.every((v) => typeof v !== 'object' || v == null)) return value.map(String).join(', ');
    return value
      .map((item) => {
        if (item && typeof item === 'object') {
          return Object.entries(item)
            .map(([k, v]) => `${metaLabel(k)}: ${v}`)
            .join(', ');
        }
        return String(item);
      })
      .join('; ');
  }
  if (typeof value === 'object') {
    return Object.entries(value)
      .map(([k, v]) => `${metaLabel(k)}: ${v}`)
      .join(', ');
  }
  return String(value);
}

function istParts(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return { date: '', time: '' };
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true
  }).formatToParts(d);
  const get = (type) => parts.find((p) => p.type === type)?.value || '';
  return {
    date: `${get('day')} ${get('month')} ${get('year')}`,
    time: `${get('hour')}:${get('minute')} ${get('dayPeriod')}`.toLowerCase()
  };
}

function localToUtcIso(local, endOfMinute = false) {
  const match = LOCAL_RE.exec(String(local ?? '').trim());
  if (!match) return null;
  const seconds = endOfMinute ? '59.999' : '00.000';
  const ms = Date.parse(`${match[1]}T${match[2]}:${match[3]}:${seconds}${IST_OFFSET}`);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString();
}

export function parseActivityExportWindow(query = {}) {
  const exportAll = String(query.export_all ?? '').trim() === '1';
  if (exportAll) return { exportAll: true, fromIso: null, toIso: null };
  const from = String(query.from ?? '').trim();
  const to = String(query.to ?? '').trim();
  if (!from || !to) return { error: 'Choose a time window, or export all logs.' };
  const fromIso = localToUtcIso(from, false);
  const toIso = localToUtcIso(to, true);
  if (!fromIso || !toIso) return { error: 'from and to must be date and time.' };
  if (fromIso > toIso) return { error: 'From date and time must be on or before To date and time.' };
  return { exportAll: false, fromIso, toIso };
}

function employeeIds(row) {
  const metaIds = Array.isArray(row?.metadata?.employee_ids) ? row.metadata.employee_ids : [];
  const extra = [];
  if (row?.metadata?.employee_id) extra.push(row.metadata.employee_id);
  if (String(row?.entity_type ?? '') === 'employee' && row?.entity_id) extra.push(row.entity_id);
  return [...metaIds, ...extra].map((id) => String(id ?? '').trim()).filter(Boolean);
}

export function buildActivityLogExportRow(row, { changes } = {}) {
  const when = istParts(row?.created_at);
  const employees = Array.isArray(row?.employees) ? row.employees : [];
  const changeLines = Array.isArray(changes)
    ? changes
    : Array.isArray(row?.metadata?.changes)
      ? row.metadata.changes
      : [];
  const other = Object.entries(row?.metadata && typeof row.metadata === 'object' ? row.metadata : {})
    .filter(([key, value]) => !META_SKIP_KEYS.has(key) && value != null && value !== '')
    .map(([key, value]) => `${metaLabel(key)}: ${formatMetaValue(value)}`)
    .filter((line) => !line.endsWith(': '))
    .join('; ');

  return {
    Date: when.date,
    Time: when.time,
    Actor: row?.actor_name || 'Unknown',
    Role: ROLE_LABELS[row?.actor_role] || row?.actor_role || '',
    Action: row?.action || '',
    Summary: row?.summary || '',
    Client: row?.client_name || '',
    'Changed fields': changeLines.map((line) => String(line || '').trim()).filter(Boolean).join('; '),
    'Employee Ids': employeeIds(row).join(', '),
    'Employee name': employees.map((e) => String(e?.name ?? '').trim()).filter(Boolean).join(', '),
    'Employee ID': employees.map((e) => String(e?.emp_code ?? '').trim()).join(', '),
    'Other details': other
  };
}

export function buildActivityLogCsv(rows) {
  const lines = [ACTIVITY_EXPORT_HEADERS.join(',')];
  for (const row of rows || []) {
    lines.push(ACTIVITY_EXPORT_HEADERS.map((h) => csvCell(row?.[h])).join(','));
  }
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}
