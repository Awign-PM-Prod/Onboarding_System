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
