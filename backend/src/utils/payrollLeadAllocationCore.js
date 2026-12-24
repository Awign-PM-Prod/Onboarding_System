/**
 * Payroll Lead allocation rules — pure functions only (data access is in clientPayrollLeads.js).
 *
 * A Payroll Lead sees and works on only the clients allocated to them; Super Admin sees every client.
 */

export const NOT_ALLOCATED_ERROR =
  'This client is not allocated to you. Only its allocated Payroll Lead can do this.';

const NAMES_IN_SUMMARY = 5;

export function canActAsLead(user, allocatedLeadIds) {
  if (!user) return false;
  if (user.role === 'SUPER_ADMIN') return true;
  return user.role === 'PAYROLL_LEAD' && (allocatedLeadIds ?? []).includes(user.id);
}

/** Client ids a user may open as a lead: null = every client (Super Admin), [] = none. */
export function leadScopeForUser(user, allocatedClientIds) {
  if (user?.role === 'SUPER_ADMIN') return null;
  if (user?.role === 'PAYROLL_LEAD') return [...(allocatedClientIds ?? [])];
  return [];
}

/** Reduce requested client ids to the ones that actually change. */
export function planAllocationChange({ current, add, remove }) {
  const before = new Set(current ?? []);
  const toAddAll = new Set(add ?? []);
  const toRemoveAll = new Set(remove ?? []);
  if ([...toAddAll].some((id) => toRemoveAll.has(id))) {
    throw new Error('A client cannot be both allocated and removed.');
  }
  return {
    toAdd: [...toAddAll].filter((id) => !before.has(id)),
    toRemove: [...toRemoveAll].filter((id) => before.has(id))
  };
}

/** "PL One, PL Two", or null when the client is unallocated. */
export function payrollLeadNames(leads) {
  const names = (leads ?? []).map((l) => l.name || l.email).filter(Boolean);
  return names.length ? names.join(', ') : null;
}

/** Who gets attendance mails: active allocated leads, else the Super Admin who created the client. */
export function attendanceLeadRecipients(leads, creator) {
  const active = (leads ?? []).filter((l) => l.active);
  if (active.length) return active;
  return creator?.role === 'SUPER_ADMIN' ? [creator] : [];
}

function listNames(names) {
  const shown = names.slice(0, NAMES_IN_SUMMARY).join(', ');
  const extra = names.length - NAMES_IN_SUMMARY;
  return extra > 0 ? `${shown} and ${extra} more` : shown;
}

export function describeAllocationChange(leadName, { added, removed }) {
  const parts = [];
  if (added.length) parts.push(`allocated ${listNames(added)} to Payroll Lead ${leadName}`);
  if (removed.length) parts.push(`removed ${listNames(removed)} from Payroll Lead ${leadName}`);
  const text = parts.join('; ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}
