import { isClientActive } from './clientStatus.js';

const hasPm = (client, pmId) => (client.program_managers ?? []).some((p) => p.id === pmId);
const hasActivePm = (client, exceptId = null) =>
  (client.program_managers ?? []).some((p) => p.active && p.id !== exceptId);

export function clientIdsForPm(clients, pmId) {
  return clients.filter((c) => hasPm(c, pmId)).map((c) => c.id);
}

export function clientCountForPm(clients, pmId) {
  return clientIdsForPm(clients, pmId).length;
}

/** Active clients with no Program Manager who can log in. */
export function clientsWithoutActivePm(clients) {
  return clients.filter((c) => isClientActive(c) && !hasActivePm(c));
}

/** Active clients that saving this selection would leave without an active Program Manager. */
export function clientsLeftWithoutPm(clients, pmId, selected) {
  return clients.filter(
    (c) => isClientActive(c) && hasPm(c, pmId) && !selected.has(c.id) && !hasActivePm(c, pmId)
  );
}

/** A client must keep at least one Program Manager. */
export function canSavePmAllocation(orphanedClients) {
  return (orphanedClients ?? []).length === 0;
}

/** @param {{ query: string, view: 'ALL' | 'SELECTED' | 'UNALLOCATED', selected: Set<string> }} filter */
export function filterPmAllocationClients(clients, { query, view, selected }) {
  const q = String(query ?? '').trim().toLowerCase();
  return clients.filter((c) => {
    if (view === 'SELECTED' && !selected.has(c.id)) return false;
    if (view === 'UNALLOCATED' && hasActivePm(c)) return false;
    if (!q) return true;
    return [c.client_name, c.contract_code, ...(c.program_managers ?? []).map((p) => p.name || p.email)]
      .filter(Boolean)
      .some((text) => text.toLowerCase().includes(q));
  });
}
