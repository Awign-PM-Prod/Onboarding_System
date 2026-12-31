import assert from 'node:assert/strict';
import {
  canPmAddEmployeeId,
  employeeIdError,
  joiningAsksForEmpCode
} from '../src/utils/pmEmployeeId.js';

function check(name, fn) {
  fn();
  console.log(`ok - ${name}`);
}

check('PM can add Employee ID only after PM approval and only when blank', () => {
  assert.equal(
    canPmAddEmployeeId({ role: 'PROGRAM_MANAGER', reviewStatus: 'APPROVED', empCode: '' }),
    true
  );
  assert.equal(
    canPmAddEmployeeId({ role: 'PROGRAM_MANAGER', reviewStatus: 'PENDING', empCode: '' }),
    false
  );
  assert.equal(
    canPmAddEmployeeId({ role: 'PROGRAM_MANAGER', reviewStatus: 'APPROVED', empCode: 'E100' }),
    false
  );
  assert.equal(
    canPmAddEmployeeId({ role: 'SUPER_ADMIN', reviewStatus: 'APPROVED', empCode: '' }),
    false
  );
});

check('Employee ID format matches the bulk upload rule', () => {
  assert.equal(employeeIdError('E-100'), null);
  assert.equal(employeeIdError(''), 'Employee ID is required.');
  assert.match(employeeIdError('bad id'), /letters, digits/);
});

check('Joined reuses a saved Employee ID and does not ask again', () => {
  assert.equal(joiningAsksForEmpCode({ joiningStatus: 'JOINED', empCode: 'E100' }), false);
  assert.equal(joiningAsksForEmpCode({ joiningStatus: 'JOINED_OTHER_DATE', empCode: 'E100' }), false);
  assert.equal(joiningAsksForEmpCode({ joiningStatus: 'JOINED', empCode: '' }), true);
  assert.equal(joiningAsksForEmpCode({ joiningStatus: 'NOT_JOINED', empCode: '' }), false);
});
