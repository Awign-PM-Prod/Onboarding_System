import { isClientActive } from './clientStatus.js';

const hasLead = (client, leadId) => (client.payroll_leads ?? []).some((l) => l.id === leadId);
const hasActiveLead = (client, exceptId = null) =>
  (client.payroll_leads ?? []).some((l) => l.active && l.id !== exceptId);

export function clientIdsForLead(clients, leadId) {
  return clients.filter((c) => hasLead(c, leadId)).map((c) => c.id);
}

export function clientCountForLead(clients, leadId) {
  return clientIdsForLead(clients, leadId).length;
}

/** Active clients nobody but Super Admin can approve for: no lead, or only leads with revoked access. */
export function clientsWithoutActiveLead(clients) {
  return clients.filter((c) => isClientActive(c) && !hasActiveLead(c));
}

export function allocationDiff(initialIds, selected) {
  const before = new Set(initialIds);
  return {
    add: [...selected].filter((id) => !before.has(id)),
    remove: initialIds.filter((id) => !selected.has(id))
  };
}

/** Active clients that saving this selection would leave without an active lead. */
export function clientsLeftWithoutLead(clients, leadId, selected) {
  return clients.filter(
    (c) => isClientActive(c) && hasLead(c, leadId) && !selected.has(c.id) && !hasActiveLead(c, leadId)
  );
}

/** @param {{ query: string, view: 'ALL' | 'SELECTED' | 'UNALLOCATED', selected: Set<string> }} filter */
export function filterAllocationClients(clients, { query, view, selected }) {
  const q = String(query ?? '').trim().toLowerCase();
  return clients.filter((c) => {
    if (view === 'SELECTED' && !selected.has(c.id)) return false;
    if (view === 'UNALLOCATED' && hasActiveLead(c)) return false;
    if (!q) return true;
    return [c.client_name, c.contract_code, ...(c.payroll_leads ?? []).map((l) => l.name || l.email)]
      .filter(Boolean)
      .some((text) => text.toLowerCase().includes(q));
  });
}

/** A Payroll Lead looking at a client that is not allocated to them. */
export function isViewOnlyForLead(client) {
  return client?.can_act_as_lead === false;
}
