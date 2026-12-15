import { describe, expect, it } from 'vitest';
import {
  allocationDiff,
  clientCountForLead,
  clientIdsForLead,
  clientsLeftWithoutLead,
  clientsWithoutActiveLead,
  filterAllocationClients,
  isViewOnlyForLead
} from './payrollLeadAllocation.js';

const lead = (id, active = true) => ({ id, name: `Lead ${id}`, email: `${id}@x.com`, active });
const clients = [
  { id: 'a', client_name: 'Acme', contract_code: 'C-1', is_active: true, payroll_leads: [lead('1')] },
  { id: 'b', client_name: 'Beta', contract_code: 'C-2', is_active: true, payroll_leads: [lead('1'), lead('2')] },
  { id: 'c', client_name: 'Gamma', contract_code: 'C-3', is_active: true, payroll_leads: [] },
  { id: 'd', client_name: 'Delta', contract_code: 'C-4', is_active: true, payroll_leads: [lead('3', false)] },
  { id: 'e', client_name: 'Old', contract_code: 'C-5', is_active: false, payroll_leads: [] }
];
const ids = (list) => list.map((c) => c.id);

describe('payroll lead allocation', () => {
  it('lists and counts the clients of one lead', () => {
    expect(clientIdsForLead(clients, '1')).toEqual(['a', 'b']);
    expect(clientCountForLead(clients, '2')).toBe(1);
    expect(clientCountForLead(clients, 'nobody')).toBe(0);
  });

  it('flags active clients with no lead who can log in', () => {
    expect(ids(clientsWithoutActiveLead(clients))).toEqual(['c', 'd']);
  });

  it('sends only what changed', () => {
    expect(allocationDiff(['a', 'b'], new Set(['b', 'c']))).toEqual({ add: ['c'], remove: ['a'] });
    expect(allocationDiff(['a'], new Set(['a']))).toEqual({ add: [], remove: [] });
  });

  it('warns about clients that would lose their only active lead', () => {
    expect(ids(clientsLeftWithoutLead(clients, '1', new Set()))).toEqual(['a']);
    expect(ids(clientsLeftWithoutLead(clients, '1', new Set(['a'])))).toEqual([]);
  });

  it('filters by text and by allocation', () => {
    const selected = new Set(['a', 'c']);
    expect(ids(filterAllocationClients(clients, { query: 'c-2', view: 'ALL', selected }))).toEqual(['b']);
    expect(ids(filterAllocationClients(clients, { query: 'lead 2', view: 'ALL', selected }))).toEqual(['b']);
    expect(ids(filterAllocationClients(clients, { query: '', view: 'SELECTED', selected }))).toEqual(['a', 'c']);
    expect(ids(filterAllocationClients(clients, { query: '', view: 'UNALLOCATED', selected }))).toEqual(['c', 'd', 'e']);
  });

  it('is view only when the server says the lead cannot act', () => {
    expect(isViewOnlyForLead({ can_act_as_lead: false })).toBe(true);
    expect(isViewOnlyForLead({ can_act_as_lead: true })).toBe(false);
    expect(isViewOnlyForLead(null)).toBe(false);
  });
});
