import assert from 'node:assert/strict';
import {
  EMPLOYEE_DUMP_HEADERS,
  EMPLOYEE_DUMP_STATUS_FILTERS,
  isPlApproved,
  splitName,
  staffingStatus,
  matchesStatusFilter,
  formatDumpDate,
  buildEmployeeDumpRow,
  buildEmployeeDumpCsv,
  parseEmployeeDumpQuery,
  parseEmployeeDumpBody
} from '../src/utils/employeeDump.js';

function check(name, fn) {
  fn();
  console.log(`ok - ${name}`);
}

check('headers: 33 template columns plus Employee ID after Client Name', () => {
  assert.equal(EMPLOYEE_DUMP_HEADERS.length, 34);
  assert.equal(EMPLOYEE_DUMP_HEADERS[0], 'Client Contract Code');
  assert.equal(EMPLOYEE_DUMP_HEADERS[4], 'Client Name');
  assert.equal(EMPLOYEE_DUMP_HEADERS[5], 'Employee ID');
  assert.equal(EMPLOYEE_DUMP_HEADERS[33], 'Employment type');
});

check('status filters', () => {
  assert.deepEqual(EMPLOYEE_DUMP_STATUS_FILTERS, ['', 'joined', 'awaiting_joining', 'not_joined', 'exited']);
});

check('splitName', () => {
  assert.deepEqual(splitName('  Amit  '), { first: 'Amit', middle: '', last: '' });
  assert.deepEqual(splitName('Amit Das'), { first: 'Amit', middle: '', last: 'Das' });
  assert.deepEqual(splitName('Amit Kumar Ravi Das'), { first: 'Amit', middle: 'Kumar Ravi', last: 'Das' });
  assert.deepEqual(splitName(null), { first: '', middle: '', last: '' });
});

check('staffingStatus', () => {
  assert.equal(staffingStatus({ onboarding_status: 'EXITED', joining_status: null }), 'Exited');
  assert.equal(staffingStatus({ onboarding_status: 'Form Submitted', joining_status: 'JOINED_OTHER_DATE' }), 'Joined');
  assert.equal(staffingStatus({ onboarding_status: 'Form Submitted', joining_status: 'NOT_JOINED' }), 'Not Joined');
  assert.equal(staffingStatus({ onboarding_status: 'Form Submitted', joining_status: 'JOINED_ABSCONDED' }), 'Absconded');
  assert.equal(staffingStatus({ onboarding_status: 'Form Submitted', joining_status: null }), 'Awaiting Joining');
});

check('isPlApproved: PM approved and PL approved only', () => {
  assert.equal(isPlApproved({ review_status: 'APPROVED', payroll_review_status: 'PAYROLL_APPROVED' }), true);
  assert.equal(isPlApproved({ review_status: 'APPROVED', payroll_review_status: 'PENDING_PAYROLL_LEAD' }), false);
  assert.equal(isPlApproved({ review_status: 'CORRECTION_REQUESTED', payroll_review_status: 'PAYROLL_APPROVED' }), false);
  assert.equal(isPlApproved({ review_status: 'APPROVED', payroll_review_status: 'PAYROLL_REJECTED' }), false);
  assert.equal(isPlApproved(null), false);
});

check('matchesStatusFilter', () => {
  assert.equal(matchesStatusFilter({ onboarding_status: 'FORM_SENT', joining_status: null }, ''), true);
  assert.equal(matchesStatusFilter({ onboarding_status: 'AVAILABLE', joining_status: null }, ''), false);
  assert.equal(matchesStatusFilter({ onboarding_status: 'Form Submitted', joining_status: 'JOINED' }, 'joined'), true);
  assert.equal(
    matchesStatusFilter({ onboarding_status: 'Form Submitted', joining_status: 'JOINED_ABSCONDED' }, 'not_joined'),
    true
  );
  assert.equal(
    matchesStatusFilter({ onboarding_status: 'Form Submitted', joining_status: null }, 'awaiting_joining'),
    true
  );
  assert.equal(matchesStatusFilter({ onboarding_status: 'EXITED', joining_status: null }, 'awaiting_joining'), false);
  assert.equal(matchesStatusFilter({ onboarding_status: 'EXITED', joining_status: null }, 'exited'), true);
});

check('formatDumpDate', () => {
  assert.equal(formatDumpDate('2026-11-23'), '23-11-2026');
  assert.equal(formatDumpDate('2026-11-30T20:00:00Z'), '01-12-2026'); // IST is +05:30
  assert.equal(formatDumpDate(null), '');
});

const employee = {
  name: 'Amit Kumar Das',
  mobile: '9876543210',
  email: 'old@x.com',
  state: null,
  region: 'North',
  designation: 'BDE',
  date_of_joining: '2026-11-20',
  joining_status: 'JOINED_OTHER_DATE',
  joining_actual_date: '2026-11-23',
  onboarding_status: 'Form Submitted',
  payroll_pf_uan_number: '100200300400'
};
const client = { contract_code: 'C-001', client_name: 'Acme', state: 'Karnataka', contract_end_date: '2027-03-31' };
const form = {
  email: 'new@x.com',
  email_verified: true,
  pd_secondary_mobile: '9123456780',
  aad_gender: 'F',
  aad_dob: '1999-01-05',
  kyc_pan_number: 'ABCDE1234F',
  kyc_pan_api_name: null,
  kyc_pan_ocr_name: 'AMIT K DAS',
  aadhaar_number: '123412341234',
  aad_name: 'Amit Kumar Das',
  bp_pf_uan_number: null,
  kyc_account_number: '001122334455',
  kyc_ifsc_code: 'HDFC0000001',
  pd_father_name: 'Ravi Das',
  pd_current_address: '12, MG Road',
  pd_current_state: 'Karnataka',
  pd_current_city: 'Bengaluru',
  pd_current_pincode: '560001'
};
const row = buildEmployeeDumpRow({
  employee,
  client,
  form,
  assignment: { assigned_at: '2026-11-18T05:00:00Z', left_at: null }
});

check('buildEmployeeDumpRow: full row', () => {
  assert.equal(row['Client Contract Code'], 'C-001');
  assert.equal(row['Client Name'], 'Acme');
  assert.equal(row['Working Country'], 'India');
  assert.equal(row['Working State'], 'Karnataka'); // falls back to client.state
  assert.equal(row['Working Location'], 'North');
  assert.equal(row['Salutation'], 'Ms.');
  assert.equal(row['First Name'], 'Amit');
  assert.equal(row['Middle Name'], 'Kumar');
  assert.equal(row['Last Name'], 'Das');
  assert.equal(row['E-Mail ID'], 'new@x.com'); // verified form email wins
  assert.equal(row['Mobile No'], '9876543210');
  assert.equal(row['Phone No (Alternate Mobile No)'], '9123456780');
  assert.equal(row['Gender'], 'Female');
  assert.equal(row['Date of Birth'], '05-01-1999');
  assert.equal(row['Designation'], 'BDE');
  assert.equal(row['PAN No'], 'ABCDE1234F');
  assert.equal(row['Name as per PAN'], 'AMIT K DAS'); // OCR fallback
  assert.equal(row['Aadhar No'], '123412341234');
  assert.equal(row['Name as per Aadhar'], 'Amit Kumar Das');
  assert.equal(row['UAN No'], '100200300400'); // payroll UAN fallback
  assert.equal(row['Bank Account No'], '001122334455');
  assert.equal(row['IFSC Code'], 'HDFC0000001');
  assert.equal(row['Date of Joining'], '23-11-2026'); // actual date for JOINED_OTHER_DATE
  assert.equal(row['Staffing Start Date'], '18-11-2026');
  assert.equal(row['Staffing End Date'], '31-03-2027'); // contract end, since left_at is null
  assert.equal(row['Staffing Status'], 'Joined');
  assert.equal(row['Father Name'], 'Ravi Das');
  assert.equal(row['Present Address 1'], '12, MG Road');
  assert.equal(row['Present State'], 'Karnataka');
  assert.equal(row['Present City'], 'Bengaluru');
  assert.equal(row['Present Pin Code'], '560001');
  assert.equal(row['Billing Cost Center'], 'Awign Enterprises Pvt. Ltd.');
  assert.equal(row['Employment type'], 'Contractual');
  assert.deepEqual(Object.keys(row), EMPLOYEE_DUMP_HEADERS);
});

check('buildEmployeeDumpRow: fallbacks with missing form values and no assignment', () => {
  const bare = buildEmployeeDumpRow({
    employee: { ...employee, email: 'e@x.com' },
    client,
    form: { ...form, email: null, email_verified: false, kyc_pan_number: null },
    assignment: null
  });
  assert.equal(bare['E-Mail ID'], 'e@x.com');
  assert.equal(bare['PAN No'], '');
  assert.equal(bare['Staffing Start Date'], '23-11-2026'); // falls back to Date of Joining
});

check('buildEmployeeDumpRow: null form does not crash', () => {
  const r = buildEmployeeDumpRow({ employee, client, form: null, assignment: null });
  assert.equal(r['PAN No'], '');
  assert.equal(r['Salutation'], '');
  assert.equal(r['E-Mail ID'], 'old@x.com');
});

check('buildEmployeeDumpCsv: BOM, quoting, formula guard, long digits as text', () => {
  const csv = buildEmployeeDumpCsv([
    { ...row, 'Present Address 1': 'Flat 2, "Rose" Apts\nMG Road', 'Father Name': '=HYPERLINK("x")' }
  ]);
  assert.ok(csv.startsWith('﻿Client Contract Code,Working Country,'));
  assert.ok(csv.includes('"Flat 2, ""Rose"" Apts\nMG Road"'));
  assert.ok(csv.includes(`"'=HYPERLINK(""x"")"`));
  assert.ok(csv.includes('"=""123412341234"""')); // Aadhaar kept as text
  assert.ok(csv.includes(',9876543210,')); // 10-digit mobile left as-is
  assert.ok(csv.includes('Employment type\r\n'));
});

check('buildEmployeeDumpCsv: short account number with a leading zero stays text', () => {
  const csv = buildEmployeeDumpCsv([{ ...row, 'Bank Account No': '0012345678' }]);
  assert.ok(csv.includes('"=""0012345678"""'));
  assert.ok(csv.includes(',560001,')); // pin code without a leading zero left as-is
});

check('buildEmployeeDumpRow: +91 / 91 prefixed phones become 10 digits', () => {
  const r = buildEmployeeDumpRow({
    employee: { ...employee, mobile: '+91 98765-43210' },
    client,
    form: { ...form, pd_secondary_mobile: '919123456780' },
    assignment: null
  });
  assert.equal(r['Mobile No'], '9876543210');
  assert.equal(r['Phone No (Alternate Mobile No)'], '9123456780');
  const odd = buildEmployeeDumpRow({ employee: { ...employee, mobile: '12345' }, client, form, assignment: null });
  assert.equal(odd['Mobile No'], '12345'); // not a recognisable Indian mobile: left as stored
});

const UUID = '3f2b8c1e-9a4d-4e6b-8f7a-1c2d3e4f5a6b';

check('parseEmployeeDumpQuery: valid queries', () => {
  assert.deepEqual(parseEmployeeDumpQuery({}), { clientId: null, status: '', wantCount: false });
  assert.deepEqual(parseEmployeeDumpQuery({ client_id: ` ${UUID} `, status: 'joined', format: 'COUNT' }), {
    clientId: UUID,
    status: 'joined',
    wantCount: true
  });
  assert.deepEqual(parseEmployeeDumpQuery({ format: 'csv', client_id: '' }), {
    clientId: null,
    status: '',
    wantCount: false
  });
});

check('parseEmployeeDumpQuery: rejects bad input with a message', () => {
  assert.deepEqual(parseEmployeeDumpQuery({ status: 'bogus' }), { error: 'Invalid status filter.' });
  assert.deepEqual(parseEmployeeDumpQuery({ format: 'json' }), { error: 'Invalid format. Use count or csv.' });
  assert.deepEqual(parseEmployeeDumpQuery({ client_id: 'not-a-uuid' }), { error: 'Invalid client_id.' });
  assert.deepEqual(parseEmployeeDumpQuery({ client_id: [UUID, UUID] }), { error: 'Invalid client_id.' });
  assert.deepEqual(parseEmployeeDumpQuery({ status: ['joined', 'exited'] }), { error: 'Invalid status filter.' });
});


check('Employee ID: current code, else the code saved when they exited', () => {
  assert.equal(buildEmployeeDumpRow({ employee: { emp_code: 'E9' }, client: {}, form: {}, assignment: null })['Employee ID'], 'E9');
  assert.equal(
    buildEmployeeDumpRow({ employee: { emp_code: null }, client: {}, form: {}, assignment: { emp_code: 'OLD7' } })['Employee ID'],
    'OLD7'
  );
  assert.equal(buildEmployeeDumpRow({ employee: {}, client: {}, form: {}, assignment: null })['Employee ID'], '');
});

check('parseEmployeeDumpBody: clients, optional ticked employees', () => {
  const U2 = '22222222-2222-4222-8222-222222222222';
  assert.deepEqual(parseEmployeeDumpBody({ client_ids: [UUID], status: 'joined', format: 'count' }), {
    clientIds: [UUID],
    employeeIds: null,
    status: 'joined',
    wantCount: true
  });
  assert.deepEqual(parseEmployeeDumpBody({ client_ids: [UUID, U2], employee_ids: [U2] }), {
    clientIds: [UUID, U2],
    employeeIds: [U2],
    status: '',
    wantCount: false
  });
  assert.deepEqual(parseEmployeeDumpBody({}), { clientIds: [], employeeIds: null, status: '', wantCount: false });
  assert.deepEqual(parseEmployeeDumpBody({ client_ids: ['nope'] }), { error: 'Invalid client id.' });
  assert.deepEqual(parseEmployeeDumpBody({ client_ids: [UUID], employee_ids: ['x'] }), { error: 'Invalid employee id.' });
  assert.deepEqual(parseEmployeeDumpBody({ client_ids: [UUID], employee_ids: [] }), {
    error: 'Select at least one employee.'
  });
  assert.deepEqual(parseEmployeeDumpBody({ status: 'bogus' }), { error: 'Invalid status filter.' });
});

console.log('employee-dump smoke: all passed');
