import assert from 'node:assert/strict';
import {
  attachActivityEmployees,
  buildFormSubmissionActivity,
  collectActivityEmployeeIds
} from '../src/utils/activityLogEmployees.js';

function check(name, fn) {
  fn();
  console.log(`ok - ${name}`);
}

check('collectActivityEmployeeIds: metadata list and entity id', () => {
  assert.deepEqual(
    collectActivityEmployeeIds({
      entity_type: 'employee',
      entity_id: 'emp-1',
      metadata: { employee_ids: ['emp-1', 'emp-2'] }
    }),
    ['emp-1', 'emp-2']
  );
});

check('attachActivityEmployees: name with blank Employee ID', () => {
  const [row] = attachActivityEmployees(
    [
      {
        entity_type: 'employee',
        entity_id: 'emp-1',
        metadata: { employee_ids: ['emp-1'] }
      }
    ],
    [{ id: 'emp-1', name: 'Sahil Vohra', emp_code: null }]
  );
  assert.deepEqual(row.employees, [{ id: 'emp-1', name: 'Sahil Vohra', emp_code: '' }]);
});

check('attachActivityEmployees: keeps Employee ID when present', () => {
  const [row] = attachActivityEmployees(
    [
      {
        entity_type: 'employee',
        entity_id: 'emp-2',
        metadata: { employee_ids: ['emp-2'] }
      }
    ],
    [{ id: 'emp-2', name: 'Rahul', emp_code: ' E100 ' }]
  );
  assert.deepEqual(row.employees, [{ id: 'emp-2', name: 'Rahul', emp_code: 'E100' }]);
});

check('buildFormSubmissionActivity: first submit', () => {
  assert.deepEqual(
    buildFormSubmissionActivity({
      employee: { id: 'emp-1', name: 'Sahil Vohra', client_id: 'client-1', emp_code: null },
      correctionResubmit: false
    }),
    {
      actorUserId: null,
      actorRole: 'EMPLOYEE',
      actorName: 'Sahil Vohra',
      action: 'FORM_SUBMITTED',
      entityType: 'employee',
      entityId: 'emp-1',
      clientId: 'client-1',
      summary: 'Sahil Vohra submitted the onboarding form',
      metadata: {
        employee_ids: ['emp-1'],
        employee_name: 'Sahil Vohra',
        emp_code: '',
        correction_resubmit: false
      }
    }
  );
});

check('buildFormSubmissionActivity: correction resubmit', () => {
  const entry = buildFormSubmissionActivity({
    employee: { id: 'emp-1', name: 'Sahil Vohra', client_id: 'client-1', emp_code: 'E9' },
    correctionResubmit: true
  });
  assert.equal(entry.summary, 'Sahil Vohra resubmitted the onboarding form');
  assert.equal(entry.metadata.correction_resubmit, true);
  assert.equal(entry.metadata.emp_code, 'E9');
});

console.log('all ok');
