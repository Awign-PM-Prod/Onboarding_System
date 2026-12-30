import { describe, expect, it } from 'vitest';
import {
  activityDetailEmployeeFields,
  employeeIdsFromActivityRow,
  formatActivityEmployeeLine,
  formatActivityEmployeesSummary
} from './activityLogEmployees.js';

describe('activity log employees', () => {
  it('reads employee ids from metadata and entity id', () => {
    expect(
      employeeIdsFromActivityRow({
        entity_type: 'employee',
        entity_id: 'emp-1',
        metadata: { employee_ids: ['emp-1', 'emp-2'] }
      })
    ).toEqual(['emp-1', 'emp-2']);
  });

  it('shows employee name and leaves Employee ID blank when missing', () => {
    expect(formatActivityEmployeeLine({ name: 'Sahil Vohra', emp_code: '' })).toBe(
      'Sahil Vohra · Employee ID:'
    );
  });

  it('shows Employee ID once it exists', () => {
    expect(formatActivityEmployeeLine({ name: 'Rahul', emp_code: 'E100' })).toBe(
      'Rahul · Employee ID: E100'
    );
  });

  it('lists every employee on a bulk row', () => {
    expect(
      formatActivityEmployeesSummary([
        { name: 'Rahul', emp_code: '' },
        { name: 'Sumit', emp_code: 'E200' }
      ])
    ).toBe('Rahul · Employee ID:; Sumit · Employee ID: E200');
  });

  it('adds employee name under Employee Ids in view details', () => {
    expect(
      activityDetailEmployeeFields({
        metadata: { employee_ids: ['emp-1'] },
        employees: [{ id: 'emp-1', name: 'Sahil Vohra', emp_code: '' }]
      })
    ).toEqual([
      { label: 'Employee Ids', value: 'emp-1' },
      { label: 'Employee name', value: 'Sahil Vohra' },
      { label: 'Employee ID', value: '' }
    ]);
  });
});
