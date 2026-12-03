const { supabaseAdmin: db } = await import(new URL('../backend/src/supabase.js', import.meta.url));
const { data: forms, error } = await db.from('job_app_form')
  .select('employee_id').eq('review_status', 'APPROVED').eq('payroll_review_status', 'PAYROLL_APPROVED');
if (error) throw error;
const ids = forms.map(f => f.employee_id);
console.log('PM+PL approved employees:', ids.length);
if (ids.length) {
  const { data: emps } = await db.from('employees').select('id, client_id, email, pay_type, onboarding_status').in('id', ids.slice(0, 200));
  const mask = (e) => { const [u, d] = String(e || '').split('@'); return u ? `${u.slice(0, 2)}***@${d ?? ''}` : '(no email)'; };
  const active = emps.filter(e => e.onboarding_status !== 'EXITED');
  console.log('not exited:', active.length, '| pay types:', JSON.stringify(active.reduce((a, e) => (a[e.pay_type] = (a[e.pay_type] || 0) + 1, a), {})));
  const awign = active.filter(e => /@awign\.(com|in)$/i.test(e.email || ''));
  console.log('with an @awign email:', awign.length, awign.slice(0, 5).map(e => `${e.id.slice(0, 8)} ${mask(e.email)} ${e.pay_type}`).join(' | '));
}
