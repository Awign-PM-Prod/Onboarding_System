import assert from 'node:assert/strict';
import {
  ACTIVITY_EXPORT_HEADERS,
  buildActivityLogCsv,
  buildActivityLogExportRow,
  parseActivityExportWindow
} from '../src/utils/activityLogExport.js';

function check(name, fn) {
  fn();
  console.log(`ok - ${name}`);
}

check('export window requires both date and time unless exporting all', () => {
  assert.equal(parseActivityExportWindow({}).error, 'Choose a time window, or export all logs.');
  assert.equal(parseActivityExportWindow({ export_all: '1' }).exportAll, true);
  const parsed = parseActivityExportWindow({
    from: '2026-12-31T13:00',
    to: '2026-12-31T14:00'
  });
  assert.equal(parsed.fromIso, '2026-12-31T07:30:00.000Z');
  assert.equal(parsed.toIso, '2026-12-31T08:30:59.999Z');
});

check('from must be on or before to', () => {
  assert.equal(
    parseActivityExportWindow({ from: '2026-12-31T15:00', to: '2026-12-31T14:00' }).error,
    'From date and time must be on or before To date and time.'
  );
});

check('csv row includes every detail field from one log', () => {
  const row = buildActivityLogExportRow({
    created_at: '2026-12-31T08:10:00.000Z',
    actor_name: 'Demo Super Admin',
    actor_role: 'SUPER_ADMIN',
    action: 'MASTER_REPORT_DOWNLOADED',
    summary: 'Downloaded master report (31 rows)',
    client_name: 'Acme',
    metadata: {
      row_count: 31,
      client_ids: ['c1', 'c2'],
      changes: ['Insurance: No → Yes'],
      employee_ids: ['e1']
    },
    employees: [{ id: 'e1', name: 'Rahul', emp_code: '' }]
  });
  assert.equal(row.Date, '31 Dec 2026');
  assert.equal(row.Time, '1:40 pm');
  assert.equal(row.Actor, 'Demo Super Admin');
  assert.equal(row.Role, 'Super Admin');
  assert.equal(row.Action, 'MASTER_REPORT_DOWNLOADED');
  assert.equal(row.Summary, 'Downloaded master report (31 rows)');
  assert.equal(row.Client, 'Acme');
  assert.equal(row['Changed fields'], 'Insurance: No → Yes');
  assert.equal(row['Employee Ids'], 'e1');
  assert.equal(row['Employee name'], 'Rahul');
  assert.equal(row['Employee ID'], '');
  assert.match(row['Other details'], /Row Count: 31/);
  assert.match(row['Other details'], /Client Ids: c1, c2/);
});

check('csv starts with the detail headers', () => {
  const csv = buildActivityLogCsv([]);
  assert.equal(csv.replace(/^\uFEFF/, '').split('\r\n')[0], ACTIVITY_EXPORT_HEADERS.join(','));
});
