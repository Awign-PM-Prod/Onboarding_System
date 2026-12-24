import { supabaseAdmin } from '../supabase.js';
import { listClientIdsForProgramManager } from './clientProgramManagers.js';
import { listClientIdsForPayrollLead } from './clientPayrollLeads.js';
import { leadScopeForUser } from './payrollLeadAllocationCore.js';

export async function loadUserRole(userId) {
  const { data, error } = await supabaseAdmin
    .from('users')
    .select('id, name, email, role')
    .eq('id', userId)
    .maybeSingle();
  if (error) throw error;
  return data;
}

export function isSuperAdminRole(role) {
  return role === 'SUPER_ADMIN';
}

/** Super Admin (any client) or a Payroll Lead allocated to this client. */
export async function canAccessClientAsLead(user, clientId) {
  if (!user || !clientId) return false;
  if (isSuperAdminRole(user.role)) return true;
  if (user.role !== 'PAYROLL_LEAD') return false;
  const { data, error } = await supabaseAdmin
    .from('client_payroll_leads')
    .select('client_id')
    .eq('client_id', clientId)
    .eq('payroll_lead_id', user.id)
    .maybeSingle();
  if (error) throw error;
  return Boolean(data);
}

/** Client ids a user may open as a lead: null = every client (Super Admin), [] = none. */
export async function leadClientScope(user) {
  if (user?.role !== 'PAYROLL_LEAD') return leadScopeForUser(user, []);
  return leadScopeForUser(user, await listClientIdsForPayrollLead(user.id));
}

/** Client IDs the caller may manage as PM, allocated PL, or Super Admin (all). */
export async function listAccessibleClientIds(userId) {
  const user = await loadUserRole(userId);
  if (!user) return { user: null, clientIds: [] };

  if (isSuperAdminRole(user.role)) {
    const { data, error } = await supabaseAdmin.from('clients').select('id');
    if (error) throw error;
    return { user, clientIds: (data ?? []).map((c) => c.id) };
  }
  if (user.role === 'PAYROLL_LEAD') {
    return { user, clientIds: await listClientIdsForPayrollLead(user.id) };
  }

  const clientIds = await listClientIdsForProgramManager(userId);
  return { user, clientIds };
}
