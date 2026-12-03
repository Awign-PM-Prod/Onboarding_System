const { supabaseAdmin: db } = await import(new URL('../backend/src/supabase.js', import.meta.url));
const ok = (label, pass, extra = '') => console.log(`${pass ? 'PASS' : 'FAIL'}  ${label}${extra ? '  — ' + extra : ''}`);

let r = await db.from('offer_letter_templates').select('id, version, is_active', { count: 'exact' });
ok('table offer_letter_templates', !r.error, r.error?.message ?? `${r.count} template(s), active: ${r.data?.find(t => t.is_active)?.version ?? 'none'}`);
r = await db.from('offer_letters').select('id', { count: 'exact', head: true });
ok('table offer_letters', !r.error, r.error?.message ?? `${r.count} letter(s)`);
r = await db.from('clients').select('id, gratuity_applicable').limit(1);
ok('column clients.gratuity_applicable', !r.error, r.error?.message ?? '');
r = await db.from('job_app_form').select('employee_id, kyc_pan_verification_status, kyc_bank_verification_status').limit(1);
ok('KYC name-mismatch columns (job_app_form)', !r.error, r.error?.message ?? '');

// RPC exists: call with an employee id that does not exist → must fail on the insert (FK), writing nothing.
r = await db.rpc('create_offer_letter', { p: {
  id: '00000000-0000-0000-0000-000000000001', employee_id: '00000000-0000-0000-0000-000000000000',
  client_id: '00000000-0000-0000-0000-000000000000', template_id: '00000000-0000-0000-0000-000000000000',
  sent_at: new Date().toISOString(), sent_by_role: 'CHECK', expires_at: new Date().toISOString(),
  values: {}, change_inputs: {}, ctc_annual: 1, ctc_source: 'ENTERED', pdf_path: 'x', content_hash: 'x', expected_current_id: null } });
const fnMissing = /could not find the function|does not exist/i.test(r.error?.message ?? '');
ok('function create_offer_letter', !fnMissing && !!r.error, fnMissing ? r.error.message : `rejected test call as expected (${r.error?.code})`);

const { data: buckets, error: bErr } = await db.storage.listBuckets();
const b = buckets?.find(x => x.id === 'offer-letters');
ok('storage bucket offer-letters (private)', !bErr && b && b.public === false, bErr?.message ?? (b ? `public=${b.public}` : 'missing'));
