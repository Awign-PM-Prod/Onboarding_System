import { describe, expect, it } from 'vitest';
import { dumpEmployeeMatches, dumpRequestEmployeeIds, toggleIds } from './employeeDump';

const list = [
  { id: 'a', name: 'Ravi Kumar', mobile: '9876543210', emp_code: 'E100', client_name: 'Acme' },
  { id: 'b', name: 'Sita Devi', mobile: '9123456780', emp_code: '', client_name: 'Beta' }
];

describe('employee dump picker', () => {
  it('matches by name, mobile or Employee ID, case-insensitive', () => {
    expect(list.filter((e) => dumpEmployeeMatches(e, 'ravi')).map((e) => e.id)).toEqual(['a']);
    expect(list.filter((e) => dumpEmployeeMatches(e, '91234')).map((e) => e.id)).toEqual(['b']);
    expect(list.filter((e) => dumpEmployeeMatches(e, 'e100')).map((e) => e.id)).toEqual(['a']);
    expect(list.filter((e) => dumpEmployeeMatches(e, '  ')).map((e) => e.id)).toEqual(['a', 'b']);
  });

  it('toggleIds adds when any are missing, removes when all are present', () => {
    expect([...toggleIds(new Set(['a']), ['a', 'b'])].sort()).toEqual(['a', 'b']);
    expect([...toggleIds(new Set(['a', 'b']), ['a', 'b'])]).toEqual([]);
    expect([...toggleIds(new Set(['a', 'b']), ['b'])]).toEqual(['a']);
  });

  it('sends employee ids only when not everyone is ticked', () => {
    expect(dumpRequestEmployeeIds(list, new Set(['a', 'b']))).toBeNull();
    expect(dumpRequestEmployeeIds(list, new Set(['b']))).toEqual(['b']);
    expect(dumpRequestEmployeeIds(list, new Set())).toEqual([]);
  });
});
