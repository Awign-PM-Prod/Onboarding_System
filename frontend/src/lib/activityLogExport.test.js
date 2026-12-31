import { describe, expect, it } from 'vitest';
import { activityExportPlan, joinLocalDateTime, splitLocalDateTime } from './activityLogExport';

describe('activity log export plan', () => {
  it('warns when no date and time window is chosen', () => {
    expect(activityExportPlan({ from: '', to: '' })).toEqual({
      ok: false,
      warning: 'Choose a time window, or export all logs?'
    });
  });

  it('exports the chosen date and time window with current filters', () => {
    expect(
      activityExportPlan({
        from: '2026-12-31T13:00',
        to: '2026-12-31T14:00',
        actorRole: 'SUPER_ADMIN',
        action: 'MASTER_REPORT_DOWNLOADED'
      })
    ).toEqual({
      ok: true,
      exportAll: false,
      from: '2026-12-31T13:00',
      to: '2026-12-31T14:00',
      actor_role: 'SUPER_ADMIN',
      action: 'MASTER_REPORT_DOWNLOADED'
    });
  });

  it('joins a calendar date with a 12-hour time for the download window', () => {
    expect(joinLocalDateTime({ date: '2026-12-31', hour12: '2', minute: '38', period: 'PM' })).toBe(
      '2026-12-31T14:38'
    );
    expect(splitLocalDateTime('2026-12-31T14:38')).toEqual({
      date: '2026-12-31',
      hour12: '2',
      minute: '38',
      period: 'PM'
    });
  });

  it('can export all logs when the user confirms', () => {
    expect(activityExportPlan({ exportAll: true, actorRole: '', action: '' })).toEqual({
      ok: true,
      exportAll: true,
      actor_role: '',
      action: ''
    });
  });
});
