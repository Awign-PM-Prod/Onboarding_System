import assert from 'node:assert/strict';
import { EMPLOYEE_DUMP_HEADERS, buildEmployeeDumpRow } from '../src/utils/employeeDump.js';
import {
  MASTER_REPORT_HEADERS,
  buildMasterReportCsv,
  buildMasterReportRow,
  parseMasterReportClientFilter
} from '../src/utils/masterReport.js';

function check(name, fn) {
  fn();
  console.log(`ok - ${name}`);
}

const ORIGINAL_HEADERS = [
  'client_name', 'contract_code', 'client_state', 'payroll_lead', 'program_manager',
  'emp_code', 'employee_name', 'mobile', 'email', 'onboarding_status',
  'form_submission_status', 'pm_review_status', 'payroll_review_status', 'pay_type', 'ctc_type',
  'ctc_value', 'employee_state', 'designation', 'date_of_joining', 'joining_status'
];

const client = {
  client_name: 'Acme',
  contract_code: 'C-001',
  state: 'Karnataka',
  contract_end_date: '2027-03-31',
  payroll_lead_name: 'PL One',
  program_manager: { name: 'PM One' }
};
const employee = {
  emp_code: 'E1',
  name: 'Amit Kumar Das',
  mobile: '9876543210',
  email: 'old@x.com',
  onboarding_status: 'Form Submitted',
  pay_type: 'MONTHLY',
  ctc_type: 'CTC',
  ctc_value: 0,
  state: null,
  region: 'North',
  designation: 'BDE',
  date_of_joining: '2026-11-20',
  joining_status: null
};
const form = {
  submission_status: 'SUBMITTED',
  review_status: 'PENDING',
  payroll_review_status: null,
  email: 'new@x.com',
  email_verified: true,
  aad_gender: 'F',
  aadhaar_number: '123412341234',
  kyc_pan_number: 'ABCDE1234F',
  kyc_account_number: '001122334455',
  pd_current_address: '12, MG Road'
};
const assignment = { assigned_at: '2026-11-18T05:00:00Z', left_at: null };

check('headers: the 20 original columns, then the 33 template columns', () => {
  // emp_code is already an original column, so the dump's Employee ID is not repeated.
  assert.deepEqual(MASTER_REPORT_HEADERS, [
    ...ORIGINAL_HEADERS,
    ...EMPLOYEE_DUMP_HEADERS.filter((h) => h !== 'Employee ID')
  ]);
  assert.equal(new Set(MASTER_REPORT_HEADERS).size, 53);
});

check('original columns keep their raw values', () => {
  const row = buildMasterReportRow({ employee, client, form, assignment });
  assert.deepEqual(
    ORIGINAL_HEADERS.map((h) => row[h]),
    ['Acme', 'C-001', 'Karnataka', 'PL One', 'PM One', 'E1', 'Amit Kumar Das', '9876543210', 'old@x.com',
      'Form Submitted', 'SUBMITTED', 'PENDING', '', 'MONTHLY', 'CTC', 0, '', 'BDE', '2026-11-20', '']
  );
});

check('employee not approved by PL still gets every template value', () => {
  const row = buildMasterReportRow({ employee, client, form, assignment });
  const dump = buildEmployeeDumpRow({ employee, client, form, assignment });
  for (const h of EMPLOYEE_DUMP_HEADERS.filter((x) => x !== 'Employee ID')) assert.equal(row[h], dump[h], h);
  assert.equal(row['Aadhar No'], '123412341234');
  assert.equal(row['Staffing Status'], 'Awaiting Joining');
});

check('no form and no assignment: blanks, no crash', () => {
  const row = buildMasterReportRow({ employee, client, form: undefined, assignment: undefined });
  assert.equal(row.form_submission_status, '');
  assert.equal(row['PAN No'], '');
  assert.equal(row['E-Mail ID'], 'old@x.com');
  assert.equal(row['First Name'], 'Amit');
});

check('Available employee is labelled Available', () => {
  const row = buildMasterReportRow({
    employee: { name: 'Bench', onboarding_status: 'AVAILABLE' }, client, form: null, assignment: null
  });
  assert.equal(row['Staffing Status'], 'Available');
});

check('csv: BOM, untouched original cells, Excel-safe template cells', () => {
  const row = buildMasterReportRow({
    employee: { ...employee, mobile: '+919876543210' },
    client,
    form: { ...form, pd_father_name: '=HYPERLINK("x")' },
    assignment
  });
  const csv = buildMasterReportCsv([row]);
  assert.ok(csv.startsWith('﻿client_name,contract_code,'));
  assert.ok(csv.includes(',+919876543210,')); // original mobile column as stored
  assert.ok(csv.includes('"=""123412341234"""')); // Aadhaar stays text
  assert.ok(csv.includes('"=""001122334455"""')); // leading zeros kept
  assert.ok(csv.includes(`"'=HYPERLINK(""x"")"`)); // typed text cannot run as a formula
  assert.ok(csv.includes('"12, MG Road"'));
  assert.equal(csv.trimEnd().split('\r\n').length, 2);
});

check('csv: header only when there are no rows', () => {
  assert.equal(buildMasterReportCsv([]).trimEnd().split('\r\n').length, 1);
});

check('csv: boolean true/false cells are written as Yes/No', () => {
  const row = buildMasterReportRow({ employee, client, form, assignment });
  row.joining_status = true;
  row.designation = false;
  const csv = buildMasterReportCsv([row]);
  assert.ok(csv.includes(',Yes,'));
  assert.ok(csv.includes(',No,'));
  assert.equal(csv.toLowerCase().includes('true'), false);
  assert.equal(csv.toLowerCase().includes('false'), false);
});

const CLIENT_A = '11111111-1111-4111-8111-111111111111';
const CLIENT_B = '22222222-2222-4222-8222-222222222222';

check('no client filter means every client in scope', () => {
  assert.deepEqual(parseMasterReportClientFilter({}), { clientIds: null });
});

check('single client_id still works', () => {
  assert.deepEqual(parseMasterReportClientFilter({ client_id: CLIENT_A }), { clientIds: [CLIENT_A] });
});

check('client_ids selects more than one client', () => {
  assert.deepEqual(
    parseMasterReportClientFilter({ client_ids: `${CLIENT_A},${CLIENT_B}` }),
    { clientIds: [CLIENT_A, CLIENT_B] }
  );
});

check('client_ids wins over client_id and drops duplicates', () => {
  assert.deepEqual(
    parseMasterReportClientFilter({ client_id: CLIENT_A, client_ids: `${CLIENT_B}, ${CLIENT_B}` }),
    { clientIds: [CLIENT_B] }
  );
});

check('empty or invalid client filters are rejected', () => {
  assert.equal(parseMasterReportClientFilter({ client_ids: '' }).error, 'Select at least one client.');
  assert.equal(parseMasterReportClientFilter({ client_ids: 'not-a-uuid' }).error, 'Invalid client id.');
  assert.equal(parseMasterReportClientFilter({ client_id: 'bad' }).error, 'Invalid client id.');
});
