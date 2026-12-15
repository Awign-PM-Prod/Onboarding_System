import { supabaseAdmin } from '../supabase.js';
import { fetchAllRows, fetchAllRowsByIds } from './supabasePaginate.js';
import { attendanceLeadRecipients, canActAsLead } from './payrollLeadAllocationCore.js';

/** Map of client id → [{ id, name, email, active }], every requested id present. */
export async function fetchPayrollLeadsByClientIds(clientIds) {
  const ids = [...new Set((clientIds ?? []).filter(Boolean))];
  const byClient = new Map(ids.map((id) => [id, []]));
  if (!ids.length) return byClient;

  const rows = await fetchAllRowsByIds(
    (idChunk) =>
      supabaseAdmin
        .from('client_payroll_leads')
        .select(
          'client_id, payroll_lead_id, payroll_lead:payroll_lead_id(id, name, email, access_revoked_at)'
        )
        .in('client_id', idChunk)
        .order('client_id', { ascending: true })
        .order('created_at', { ascending: true })
        .order('payroll_lead_id', { ascending: true }),
    ids
  );

  for (const row of rows) {
    byClient.get(row.client_id)?.push({
      id: row.payroll_lead_id,
      name: row.payroll_lead?.name ?? null,
      email: row.payroll_lead?.email ?? null,
      active: Boolean(row.payroll_lead) && !row.payroll_lead.access_revoked_at
    });
  }
  return byClient;
}

export async function listClientIdsForPayrollLead(userId) {
  const rows = await fetchAllRows(() =>
    supabaseAdmin
      .from('client_payroll_leads')
      .select('client_id')
      .eq('payroll_lead_id', userId)
      .order('client_id', { ascending: true })
  );
  return rows.map((r) => r.client_id);
}

/** May this user ({ id, role }) approve / reject / lock for the client? */
export async function canReviewClientAsLead(user, clientId) {
  if (user?.role !== 'PAYROLL_LEAD') return canActAsLead(user, []);
  const { data, error } = await supabaseAdmin
    .from('client_payroll_leads')
    .select('payroll_lead_id')
    .eq('client_id', clientId)
    .eq('payroll_lead_id', user.id)
    .maybeSingle();
  if (error) throw error;
  return canActAsLead(user, data ? [data.payroll_lead_id] : []);
}

export async function allocateClientsToPayrollLead(payrollLeadId, clientIds, allocatedBy) {
  if (!clientIds.length) return;
  const { error } = await supabaseAdmin.from('client_payroll_leads').upsert(
    clientIds.map((client_id) => ({
      client_id,
      payroll_lead_id: payrollLeadId,
      allocated_by: allocatedBy ?? null
    })),
    { onConflict: 'client_id,payroll_lead_id', ignoreDuplicates: true }
  );
  if (error) throw error;
}

export async function removeClientsFromPayrollLead(payrollLeadId, clientIds) {
  for (let i = 0; i < clientIds.length; i += 200) {
    const { error } = await supabaseAdmin
      .from('client_payroll_leads')
      .delete()
      .eq('payroll_lead_id', payrollLeadId)
      .in('client_id', clientIds.slice(i, i + 200));
    if (error) throw error;
  }
}

/** Recipients for "attendance resubmitted" / "edit access requested" mails. */
export async function listAttendanceLeadRecipients(client) {
  try {
    const [leadsByClient, creatorRes] = await Promise.all([
      fetchPayrollLeadsByClientIds([client.id]),
      supabaseAdmin
        .from('users')
        .select('id, name, email, role')
        .eq('id', client.created_by)
        .maybeSingle()
    ]);
    if (creatorRes.error) throw creatorRes.error;
    return attendanceLeadRecipients(leadsByClient.get(client.id), creatorRes.data).filter((u) => u.email);
  } catch (err) {
    // The sheet is already saved at this point; a lookup failure must only cost the mail.
    console.warn('[attendance-email] Payroll Lead lookup failed', err?.message || err);
    return [];
  }
}
