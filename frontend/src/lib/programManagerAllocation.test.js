import { describe, expect, it } from 'vitest';
import {
  canSavePmAllocation,
  clientCountForPm,
  clientIdsForPm,
  clientsLeftWithoutPm,
  clientsWithoutActivePm,
  filterPmAllocationClients
} from './programManagerAllocation.js';

const pm = (id, active = true) => ({ id, name: `PM ${id}`, email: `${id}@x.com`, active });
const clients = [
  { id: 'a', client_name: 'Acme', contract_code: 'C-1', is_active: true, program_managers: [pm('1')] },
  { id: 'b', client_name: 'Beta', contract_code: 'C-2', is_active: true, program_managers: [pm('1'), pm('2')] },
  { id: 'c', client_name: 'Gamma', contract_code: 'C-3', is_active: true, program_managers: [] },
  { id: 'd', client_name: 'Delta', contract_code: 'C-4', is_active: true, program_managers: [pm('3', false)] },
  { id: 'e', client_name: 'Old', contract_code: 'C-5', is_active: false, program_managers: [] }
];
const ids = (list) => list.map((c) => c.id);

describe('program manager allocation', () => {
  it('lists and counts the clients of one program manager', () => {
    expect(clientIdsForPm(clients, '1')).toEqual(['a', 'b']);
    expect(clientCountForPm(clients, '2')).toBe(1);
    expect(clientCountForPm(clients, 'nobody')).toBe(0);
  });

  it('flags active clients with no program manager who can log in', () => {
    expect(ids(clientsWithoutActivePm(clients))).toEqual(['c', 'd']);
  });

  it('warns about clients that would lose their only active program manager', () => {
    expect(ids(clientsLeftWithoutPm(clients, '1', new Set()))).toEqual(['a']);
    expect(ids(clientsLeftWithoutPm(clients, '1', new Set(['a'])))).toEqual([]);
    expect(ids(clientsLeftWithoutPm(clients, '1', new Set(['b'])))).toEqual(['a']);
  });

  it('does not warn when another active program manager remains on the client', () => {
    expect(ids(clientsLeftWithoutPm(clients, '2', new Set()))).toEqual([]);
  });

  it('blocks save when a client would lose its last program manager', () => {
    expect(canSavePmAllocation(clientsLeftWithoutPm(clients, '1', new Set(['b'])))).toBe(false);
    expect(canSavePmAllocation(clientsLeftWithoutPm(clients, '2', new Set()))).toBe(true);
  });

  it('filters by text and by allocation', () => {
    const selected = new Set(['a', 'c']);
    expect(ids(filterPmAllocationClients(clients, { query: 'c-2', view: 'ALL', selected }))).toEqual(['b']);
    expect(ids(filterPmAllocationClients(clients, { query: 'pm 2', view: 'ALL', selected }))).toEqual(['b']);
    expect(ids(filterPmAllocationClients(clients, { query: '', view: 'SELECTED', selected }))).toEqual(['a', 'c']);
    expect(ids(filterPmAllocationClients(clients, { query: '', view: 'UNALLOCATED', selected }))).toEqual(['c', 'd', 'e']);
  });
});
