import assert from 'node:assert/strict';
import { leadScopeForUser } from '../src/utils/payrollLeadAllocationCore.js';

function check(name, fn) {
  fn();
  console.log(`ok - ${name}`);
}

check('leadScopeForUser: Super Admin sees every client', () => {
  assert.equal(leadScopeForUser({ id: 'sa', role: 'SUPER_ADMIN' }, ['c1']), null);
});

check('leadScopeForUser: Payroll Lead sees only allocated clients', () => {
  assert.deepEqual(leadScopeForUser({ id: 'pl', role: 'PAYROLL_LEAD' }, ['c1', 'c2']), ['c1', 'c2']);
});

check('leadScopeForUser: Payroll Lead with no allocations sees nothing (never "all")', () => {
  assert.deepEqual(leadScopeForUser({ id: 'pl', role: 'PAYROLL_LEAD' }, []), []);
  assert.deepEqual(leadScopeForUser({ id: 'pl', role: 'PAYROLL_LEAD' }, null), []);
});

check('leadScopeForUser: other roles get no lead access', () => {
  assert.deepEqual(leadScopeForUser({ id: 'pm', role: 'PROGRAM_MANAGER' }, ['c1']), []);
  assert.deepEqual(leadScopeForUser(null, ['c1']), []);
});

console.log('pl-client-scope smoke: all passed');
