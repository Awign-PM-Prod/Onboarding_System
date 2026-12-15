import assert from 'node:assert/strict';
import {
  attendanceLeadRecipients,
  canActAsLead,
  describeAllocationChange,
  payrollLeadNames,
  planAllocationChange
} from '../src/utils/payrollLeadAllocationCore.js';

function check(name, fn) {
  fn();
  console.log(`ok - ${name}`);
}

const PL1 = { id: 'pl-1', name: 'PL One', email: 'pl1@x.com', role: 'PAYROLL_LEAD' };
const PL2 = { id: 'pl-2', name: 'PL Two', email: 'pl2@x.com', role: 'PAYROLL_LEAD' };
const SA = { id: 'sa-1', name: 'Admin', email: 'sa@x.com', role: 'SUPER_ADMIN' };

check('canActAsLead: only allocated Payroll Leads and Super Admin', () => {
  assert.equal(canActAsLead(PL1, ['pl-1', 'pl-2']), true);
  assert.equal(canActAsLead(PL2, ['pl-1']), false);
  assert.equal(canActAsLead(PL1, []), false);
  assert.equal(canActAsLead(SA, []), true);
  assert.equal(canActAsLead({ id: 'pl-1', role: 'PROGRAM_MANAGER' }, ['pl-1']), false);
  assert.equal(canActAsLead(null, ['pl-1']), false);
});

check('planAllocationChange: ignores no-ops and duplicates', () => {
  assert.deepEqual(
    planAllocationChange({ current: ['a', 'b'], add: ['b', 'c', 'c'], remove: ['a', 'z'] }),
    { toAdd: ['c'], toRemove: ['a'] }
  );
  assert.deepEqual(planAllocationChange({ current: [], add: undefined, remove: null }), { toAdd: [], toRemove: [] });
});

check('planAllocationChange: the same client cannot be added and removed', () => {
  assert.throws(() => planAllocationChange({ current: [], add: ['a'], remove: ['a'] }), /both/);
});

check('payrollLeadNames: joined names, null when unallocated', () => {
  assert.equal(payrollLeadNames([PL1, PL2]), 'PL One, PL Two');
  assert.equal(payrollLeadNames([{ id: 'x', name: null, email: 'x@x.com' }]), 'x@x.com');
  assert.equal(payrollLeadNames([]), null);
  assert.equal(payrollLeadNames(undefined), null);
});

check('attendanceLeadRecipients: active allocated leads', () => {
  const leads = [{ ...PL1, active: true }, { ...PL2, active: false }];
  assert.deepEqual(attendanceLeadRecipients(leads, PL2).map((u) => u.id), ['pl-1']);
});

check('attendanceLeadRecipients: falls back to a Super Admin creator only', () => {
  assert.deepEqual(attendanceLeadRecipients([], SA).map((u) => u.id), ['sa-1']);
  assert.deepEqual(attendanceLeadRecipients([], PL1), []);
  assert.deepEqual(attendanceLeadRecipients([], null), []);
});

check('describeAllocationChange: names the clients, shortens long lists', () => {
  assert.equal(
    describeAllocationChange('PL One', { added: ['Acme'], removed: ['Beta', 'Gamma'] }),
    'Allocated Acme to Payroll Lead PL One; removed Beta, Gamma from Payroll Lead PL One'
  );
  assert.equal(
    describeAllocationChange('PL One', { added: ['A', 'B', 'C', 'D', 'E', 'F', 'G'], removed: [] }),
    'Allocated A, B, C, D, E and 2 more to Payroll Lead PL One'
  );
});
