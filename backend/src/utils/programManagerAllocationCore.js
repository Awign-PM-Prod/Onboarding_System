const NAMES_IN_SUMMARY = 5;

function listNames(names) {
  const shown = names.slice(0, NAMES_IN_SUMMARY).join(', ');
  const extra = names.length - NAMES_IN_SUMMARY;
  return extra > 0 ? `${shown} and ${extra} more` : shown;
}

/** Keep the current primary PM when that person is still assigned; otherwise the first remaining PM. */
export function nextPrimaryProgramManagerId({ currentPrimaryId, remainingIds }) {
  const remaining = [...new Set((remainingIds ?? []).map((id) => String(id).trim()).filter(Boolean))];
  if (!remaining.length) return null;
  if (currentPrimaryId && remaining.includes(currentPrimaryId)) return currentPrimaryId;
  return remaining[0];
}

/** Clients that would have no Program Manager if this PM is removed from them. */
export function clientIdsLosingLastPm({ removeClientIds, pmId, pmsByClient }) {
  return (removeClientIds ?? []).filter((clientId) => {
    const remaining = (pmsByClient.get(clientId) ?? []).filter((pm) => pm.id !== pmId);
    return remaining.length === 0;
  });
}

export function describePmAllocationChange(pmName, { added, removed }) {
  const parts = [];
  if (added.length) parts.push(`allocated ${listNames(added)} to Program Manager ${pmName}`);
  if (removed.length) parts.push(`removed ${listNames(removed)} from Program Manager ${pmName}`);
  const text = parts.join('; ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}
