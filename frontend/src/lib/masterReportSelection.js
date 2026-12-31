export const MASTER_REPORT_SELECT_WARNING =
  'Select at least one client, or click Select all and then Master report to download every client.';

export function toggleClientId(selected, clientId) {
  const next = new Set(selected);
  if (next.has(clientId)) next.delete(clientId);
  else next.add(clientId);
  return next;
}

/** Tick the clients currently on screen. Clients hidden by a filter stay ticked. */
export function selectVisibleClients(selected, visibleIds) {
  const next = new Set(selected);
  for (const id of visibleIds) next.add(id);
  return next;
}

export function untickAllClients() {
  return new Set();
}

export function allVisibleSelected(selected, visibleIds) {
  return visibleIds.length > 0 && visibleIds.every((id) => selected.has(id));
}

export function masterReportDownloadPlan(selected) {
  const clientIds = [...selected];
  if (clientIds.length === 0) {
    return { ok: false, warning: MASTER_REPORT_SELECT_WARNING };
  }
  return { ok: true, clientIds };
}
