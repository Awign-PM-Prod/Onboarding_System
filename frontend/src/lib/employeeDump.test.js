import { describe, expect, it } from 'vitest';
import { EMPLOYEE_DUMP_STATUS_OPTIONS, employeeDumpFilename, visibleDumpErrors } from './employeeDump.js';

describe('visibleDumpErrors', () => {
  it('hides a download error once the filters change', () => {
    expect(
      visibleDumpErrors({
        filterKey: 'c2|',
        clientsError: '',
        countResult: { key: 'c2|', error: '' },
        downloadError: { key: 'c1|', message: 'Could not download the employee dump.' }
      })
    ).toEqual([]);
  });

  it('keeps a download error for the same filters', () => {
    expect(
      visibleDumpErrors({
        filterKey: 'c1|',
        clientsError: '',
        countResult: { key: 'c1|', error: '' },
        downloadError: { key: 'c1|', message: 'Boom' }
      })
    ).toEqual(['Boom']);
  });

  it('shows the clients error and the count error together', () => {
    expect(
      visibleDumpErrors({
        filterKey: '|',
        clientsError: 'Could not load clients.',
        countResult: { key: '|', error: 'Could not count employees.' },
        downloadError: null
      })
    ).toEqual(['Could not load clients.', 'Could not count employees.']);
  });

  it('ignores a count error from older filters while a new count loads', () => {
    expect(
      visibleDumpErrors({
        filterKey: 'c2|',
        clientsError: '',
        countResult: { key: 'c1|', error: 'Could not count employees.' },
        downloadError: null
      })
    ).toEqual([]);
  });
});

describe('employeeDumpFilename', () => {
  it('names an all-clients dump with the local date', () => {
    expect(employeeDumpFilename(null, new Date('2026-12-09T10:00:00'))).toBe(
      'employee-dump-all-clients-2026-12-09.csv'
    );
  });

  it('uses a filename-safe contract code for one client', () => {
    expect(employeeDumpFilename({ contract_code: 'AWG/BLR 01' }, new Date('2026-12-09T10:00:00'))).toBe(
      'employee-dump-AWG-BLR-01-2026-12-09.csv'
    );
  });
});

describe('EMPLOYEE_DUMP_STATUS_OPTIONS', () => {
  it('matches the backend status filter values', () => {
    expect(EMPLOYEE_DUMP_STATUS_OPTIONS.map((o) => o.value)).toEqual([
      '',
      'joined',
      'awaiting_joining',
      'not_joined',
      'exited'
    ]);
  });
});
