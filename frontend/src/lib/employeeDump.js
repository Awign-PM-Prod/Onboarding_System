/** Status filter values must match EMPLOYEE_DUMP_STATUS_FILTERS in backend/src/utils/employeeDump.js. */
export const EMPLOYEE_DUMP_STATUS_OPTIONS = [
  { value: '', label: 'All PL approved' },
  { value: 'joined', label: 'Joined' },
  { value: 'awaiting_joining', label: 'Awaiting joining' },
  { value: 'not_joined', label: 'Not joined / Absconded' },
  { value: 'exited', label: 'Exited' }
];

function localYmd(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function employeeDumpFilename(client, date = new Date()) {
  const code = String(client?.contract_code ?? '')
    .trim()
    .replace(/[^A-Za-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const scope = client ? code || 'client' : 'all-clients';
  return `employee-dump-${scope}-${localYmd(date)}.csv`;
}

/**
 * Error messages to show on the Employee Dump page. Count and download errors are tagged
 * with the filters they belong to, so a change of client or status clears them.
 */
export function visibleDumpErrors({ filterKey, clientsError, countResult, downloadError }) {
  const messages = [
    clientsError,
    countResult?.key === filterKey ? countResult?.error : '',
    downloadError?.key === filterKey ? downloadError?.message : ''
  ];
  return messages.filter(Boolean);
}

/** Picker search: name, mobile or Employee ID contains the query (case-insensitive). */
export function dumpEmployeeMatches(employee, query) {
  const q = String(query ?? '').trim().toLowerCase();
  if (!q) return true;
  return [employee?.name, employee?.mobile, employee?.emp_code]
    .map((v) => String(v ?? '').toLowerCase())
    .some((v) => v.includes(q));
}

/** Tick every id in `ids`, or untick them all when they are all ticked already. */
export function toggleIds(selected, ids) {
  const next = new Set(selected);
  const allIn = ids.length > 0 && ids.every((id) => next.has(id));
  for (const id of ids) {
    if (allIn) next.delete(id);
    else next.add(id);
  }
  return next;
}

/** employee_ids for the dump request: null when everyone listed is ticked (no need to send the list). */
export function dumpRequestEmployeeIds(employees, selected) {
  if (employees.length > 0 && employees.every((e) => selected.has(e.id))) return null;
  return employees.filter((e) => selected.has(e.id)).map((e) => e.id);
}
