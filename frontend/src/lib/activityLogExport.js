export const ACTIVITY_EXPORT_WARNING = 'Choose a time window, or export all logs?';

export function splitLocalDateTime(value) {
  const raw = String(value ?? '').trim();
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})/.exec(raw);
  if (!match) return { date: '', hour12: '12', minute: '00', period: 'AM' };
  const hour24 = Number(match[2]);
  const period = hour24 >= 12 ? 'PM' : 'AM';
  const hour12 = String(hour24 % 12 || 12);
  return { date: match[1], hour12, minute: match[3], period };
}

export function joinLocalDateTime({ date, hour12, minute, period }) {
  if (!date) return '';
  let hour = Number(hour12);
  if (!Number.isFinite(hour) || hour < 1 || hour > 12) hour = 12;
  const mins = String(minute ?? '00').padStart(2, '0');
  if (period === 'PM' && hour !== 12) hour += 12;
  if (period !== 'PM' && hour === 12) hour = 0;
  return `${date}T${String(hour).padStart(2, '0')}:${mins}`;
}

export function activityExportPlan({
  from = '',
  to = '',
  actorRole = '',
  action = '',
  exportAll = false
} = {}) {
  if (exportAll) {
    return {
      ok: true,
      exportAll: true,
      actor_role: actorRole || '',
      action: action || ''
    };
  }
  if (!from || !to) {
    return { ok: false, warning: ACTIVITY_EXPORT_WARNING };
  }
  return {
    ok: true,
    exportAll: false,
    from,
    to,
    actor_role: actorRole || '',
    action: action || ''
  };
}
