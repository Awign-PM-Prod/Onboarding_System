import { supabaseAdmin } from '../supabase.js';

/**
 * Super Admin state wage minimum (monthly) for state × zone × skill level, without any client cushion.
 * Kept out of wageConfig.js so that module stays DB-free (it is mirrored in the frontend).
 * @returns {Promise<number|null>} null when not configured
 */
export async function fetchMinMonthlyWage({ state, zone, skillLevel }) {
  const s = String(state ?? '').trim();
  if (!s) return null;
  const { data, error } = await supabaseAdmin
    .from('state_wage_minimums')
    .select('min_monthly_ctc')
    .eq('state', s)
    .eq('zone', zone || 'zone1')
    .eq('skill_level', skillLevel || 'UNSKILLED')
    .maybeSingle();
  if (error) throw error;
  if (!data || data.min_monthly_ctc == null) return null;
  const value = Number(data.min_monthly_ctc);
  return Number.isFinite(value) ? value : null;
}
