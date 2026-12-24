import assert from 'node:assert/strict';
import {
  BULK_TEMPLATE_HEADER,
  buildBulkTemplateCsv,
  normalizeMobile,
  parseDdMmYyyy,
  parseExitReason,
  planBulkRows,
  rowsFromMatrix
} from '../src/utils/bulkEmployeeUpdateCore.js';

function check(name, fn) {
  fn();
  console.log(`ok - ${name}`);
}

const TODAY = '2026-12-24';
const joined = (id, extra = {}) => ({
  id,
  name: `Emp ${id}`,
  emp_code: `E-${id}`,
  joining_status: 'JOINED',
  date_of_joining: '2026-06-01',
  joining_actual_date: null,
  ...extra
});
const employeesByMobile = new Map([
  ['9876543210', joined('a')],
  ['9123456780', joined('b')],
  ['9000000001', joined('c', { joining_status: 'PENDING', emp_code: null })],
  ['9000000002', joined('d', { joining_actual_date: '2026-11-10' })]
]);
const plan = (rows, owners = new Map()) =>
  planBulkRows({ rows, employeesByMobile, empCodeOwners: owners, today: TODAY });
const row = (line, fields) => ({ line, name: '', mobile: '', email: '', empCode: '', lwd: '', exitReason: '', ...fields });

check('template: header row only, exact columns', () => {
  assert.deepEqual(BULK_TEMPLATE_HEADER, ['Employee Name', 'Mobile', 'Email', 'Employee ID', 'LWD', 'Exit Reason']);
  assert.equal(buildBulkTemplateCsv().trim(), 'Employee Name,Mobile,Email,Employee ID,LWD,Exit Reason');
});

check('normalizeMobile: Excel and +91 formats', () => {
  assert.equal(normalizeMobile('+91 98765 43210'), '9876543210');
  assert.equal(normalizeMobile('9876543210.0'), '9876543210');
  assert.equal(normalizeMobile('919876543210'), '9876543210');
  assert.equal(normalizeMobile('09876543210'), '9876543210');
  assert.equal(normalizeMobile('98765-43210'), '9876543210');
  assert.equal(normalizeMobile('9.87654E+09'), null);
  assert.equal(normalizeMobile('12345'), null);
});

check('parseDdMmYyyy: DD-MM-YYYY only, real dates', () => {
  assert.equal(parseDdMmYyyy('05-12-2026'), '2026-12-05');
  assert.equal(parseDdMmYyyy('5-1-2026'), '2026-01-05');
  assert.equal(parseDdMmYyyy('31/12/2026'), null);
  assert.equal(parseDdMmYyyy('2026-12-05'), null);
  assert.equal(parseDdMmYyyy('31-02-2026'), null);
});

check('parseExitReason: blank = Resigned, names and codes, unknown = null', () => {
  assert.equal(parseExitReason(''), 'R');
  assert.equal(parseExitReason('Resigned'), 'R');
  assert.equal(parseExitReason('abscond'), 'AB');
  assert.equal(parseExitReason('AB'), 'AB');
  assert.equal(parseExitReason('Termination'), 'T');
  assert.equal(parseExitReason('left'), null);
});

check('rowsFromMatrix: maps headers case-insensitively, skips blank rows, Exit Reason optional', () => {
  const out = rowsFromMatrix([
    ['employee name', 'MOBILE', 'Email', 'Employee ID', 'LWD'],
    ['Ravi', '9876543210', '', 'E9', ''],
    ['', '', '', '', '']
  ]);
  assert.equal(out.rows.length, 1);
  assert.deepEqual(out.rows[0], row(2, { name: 'Ravi', mobile: '9876543210', empCode: 'E9' }));
  assert.match(rowsFromMatrix([['Name', 'Phone']]).error, /Mobile/);
  assert.match(rowsFromMatrix([]).error, /empty/i);
});

check('planBulkRows: unknown and duplicate mobiles are errors', () => {
  const [unknown] = plan([row(2, { mobile: '9999999999', empCode: 'X' })]);
  assert.equal(unknown.status, 'error');
  assert.match(unknown.errors[0], /No employee with this mobile/);
  const dup = plan([row(2, { mobile: '9876543210', empCode: 'N1' }), row(3, { mobile: '+91 9876543210', empCode: 'N2' })]);
  assert.deepEqual(dup.map((r) => r.status), ['error', 'error']);
  assert.match(dup[0].errors.join(' '), /more than once/);
});

check('planBulkRows: Employee ID rules', () => {
  const [same] = plan([row(2, { mobile: '9876543210', empCode: 'E-a' })]);
  assert.equal(same.status, 'no_change');
  assert.equal(same.empCode, null);

  const [change] = plan([row(2, { mobile: '9876543210', empCode: 'NEW1' })]);
  assert.equal(change.status, 'update');
  assert.deepEqual(change.empCode, { from: 'E-a', to: 'NEW1' });

  const [taken] = plan([row(2, { mobile: '9876543210', empCode: 'E-b' })], new Map([['E-b', 'b']]));
  assert.equal(taken.status, 'error');
  assert.match(taken.errors[0], /Employee ID E-b already belongs to another employee/);

  const twice = plan([row(2, { mobile: '9876543210', empCode: 'Z1' }), row(3, { mobile: '9123456780', empCode: 'Z1' })]);
  assert.deepEqual(twice.map((r) => r.status), ['error', 'error']);
  assert.match(twice[1].errors[0], /more than one row/);

  const [notJoined] = plan([row(2, { mobile: '9000000001', empCode: 'P1' })]);
  assert.equal(notJoined.status, 'error');
  assert.match(notJoined.errors[0], /Mark them Joined first/);
});

check('planBulkRows: LWD rules', () => {
  const [ok] = plan([row(2, { mobile: '9876543210', lwd: '20-12-2026', exitReason: 'abscond' })]);
  assert.equal(ok.status, 'update');
  assert.deepEqual(ok.lwd, { date: '2026-12-20', exitCode: 'AB' });

  const [slash] = plan([row(2, { mobile: '9876543210', lwd: '31/12/2026' })]);
  assert.match(slash.errors[0], /LWD must be DD-MM-YYYY/);

  const [future] = plan([row(2, { mobile: '9876543210', lwd: '25-12-2026' })]);
  assert.match(future.errors[0], /future/);

  const [beforeDoj] = plan([row(2, { mobile: '9000000002', lwd: '01-11-2026' })]);
  assert.match(beforeDoj.errors[0], /before the joining date \(10-11-2026\)/);

  const [notJoined] = plan([row(2, { mobile: '9000000001', lwd: '20-12-2026' })]);
  assert.match(notJoined.errors[0], /Only Joined employees/);

  const [badReason] = plan([row(2, { mobile: '9876543210', lwd: '20-12-2026', exitReason: 'left' })]);
  assert.match(badReason.errors[0], /Exit Reason must be Resigned, Abscond or Termination/);

  const [blankReason] = plan([row(2, { mobile: '9876543210', lwd: '20-12-2026' })]);
  assert.equal(blankReason.lwd.exitCode, 'R');
});

check('planBulkRows: Employee ID and LWD on one row', () => {
  const [both] = plan([row(2, { mobile: '9123456780', empCode: 'B2', lwd: '01-12-2026', exitReason: 'Termination' })]);
  assert.equal(both.status, 'update');
  assert.deepEqual(both.empCode, { from: 'E-b', to: 'B2' });
  assert.deepEqual(both.lwd, { date: '2026-12-01', exitCode: 'T' });
  assert.equal(both.employeeId, 'b');
  assert.equal(both.line, 2);
});

check('planBulkRows: empty Employee ID and LWD = no change', () => {
  const [nothing] = plan([row(2, { mobile: '9876543210' })]);
  assert.equal(nothing.status, 'no_change');
});


const { bulkPlanFingerprint } = await import('../src/utils/bulkEmployeeUpdateCore.js');

check('planBulkRows: Employee ID must be letters, digits and . _ / - only', () => {
  for (const bad of ['Z,emp_code.not.is.null', 'EMP(12)', '1.23457E+11', 'A B', '"x"']) {
    const [r] = plan([row(2, { mobile: '9876543210', empCode: bad })]);
    assert.equal(r.status, 'error', bad);
    assert.match(r.errors[0], /Employee ID can only use letters, digits/, bad);
  }
  for (const good of ['AWG/101', 'E-77', 'emp_9.1']) {
    const [r] = plan([row(2, { mobile: '9876543210', empCode: good })]);
    assert.equal(r.status, 'update', good);
  }
});

check('bulkPlanFingerprint: same plan, same print; any change in what will happen changes it', () => {
  const a = plan([row(2, { mobile: '9876543210', empCode: 'NEW1', lwd: '20-12-2026' })]);
  const b = plan([row(2, { mobile: '9876543210', empCode: 'NEW1', lwd: '20-12-2026' })]);
  assert.equal(bulkPlanFingerprint(a, []), bulkPlanFingerprint(b, []));
  const changedFrom = a.map((r) => ({ ...r, empCode: { ...r.empCode, from: 'E9' } }));
  assert.notEqual(bulkPlanFingerprint(a, []), bulkPlanFingerprint(changedFrom, []));
  assert.notEqual(bulkPlanFingerprint(a, []), bulkPlanFingerprint(a, ['Attendance for Dec 2026 is locked']));
  assert.match(bulkPlanFingerprint(a, []), /^[0-9a-f]{16,}$/);
});

console.log('bulk-employee-update smoke: all passed');
