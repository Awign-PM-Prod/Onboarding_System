/**
 * One-time update: employees who verified Aadhaar before names followed Aadhaar.
 *
 *   node scripts/sync-names-from-aadhaar.mjs                     list changes only (default)
 *   node scripts/sync-names-from-aadhaar.mjs --out=names.csv     also save the list
 *   node scripts/sync-names-from-aadhaar.mjs --apply             update the small differences
 *   node scripts/sync-names-from-aadhaar.mjs --apply --confirm=<employee id>,<employee id>
 *                                                                also update these drastic ones
 */
import { writeFileSync } from 'node:fs';
import Papa from 'papaparse';
import { supabaseAdmin } from '../src/supabase.js';
import { planNameUpdate } from '../src/utils/aadhaarNameSync.js';
import { fetchAllRows } from '../src/utils/supabasePaginate.js';

const args = process.argv.slice(2);
const option = (name) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? '';
const known = (a) => a === '--apply' || a.startsWith('--confirm=') || a.startsWith('--out=');
const unknown = args.filter((a) => !known(a));
if (unknown.length > 0) {
  console.error(`Unknown option: ${unknown.join(', ')}`);
  process.exit(1);
}
const apply = args.includes('--apply');
const confirmed = new Set(option('confirm').split(',').map((s) => s.trim()).filter(Boolean));
const outFile = option('out');

async function main() {
  const rows = await fetchAllRows(() =>
    supabaseAdmin
      .from('job_app_form')
      .select('employee_id, aad_name, aadhaar_verified, review_status, employees!inner(id, client_id, name, onboarding_status)')
      .eq('aadhaar_verified', true)
      .order('employee_id')
  );

  const changes = rows
    .map((form) => {
      const employee = Array.isArray(form.employees) ? form.employees[0] : form.employees;
      return { form, employee, plan: planNameUpdate(employee?.name, form) };
    })
    .filter((c) => c.plan.action !== 'none');
  const small = changes.filter((c) => c.plan.action === 'update');
  const drastic = changes.filter((c) => c.plan.action === 'confirm');

  const describe = (c) =>
    `  ${c.employee.id}  ${c.employee.name} -> ${c.plan.name}  [${c.employee.onboarding_status ?? '-'}, PM review: ${c.form.review_status ?? 'pending'}]`;
  console.log(`${rows.length} employees with verified Aadhaar, ${changes.length} names differ.`);
  console.log(`\nSmall differences (${small.length}), updated with --apply:`);
  for (const c of small) console.log(describe(c));
  console.log(`\nDrastic differences (${drastic.length}), updated only when listed in --confirm:`);
  for (const c of drastic) console.log(describe(c));

  const unmatched = [...confirmed].filter((id) => !drastic.some((c) => c.employee.id === id));
  if (unmatched.length > 0) {
    console.error(`\nThese --confirm ids are not in the drastic list: ${unmatched.join(', ')}`);
    return 1;
  }

  if (outFile) {
    const lines = [['Employee ID', 'Current name', 'Aadhaar name', 'Change', 'Onboarding status', 'PM review']];
    for (const c of changes) {
      lines.push([
        c.employee.id,
        c.employee.name,
        c.plan.name,
        c.plan.action === 'confirm' ? 'Drastic' : 'Small',
        c.employee.onboarding_status,
        c.form.review_status ?? 'Pending'
      ]);
    }
    writeFileSync(outFile, `\ufeff${Papa.unparse(lines, { escapeFormulae: true })}\r\n`);
    console.log(`\nSaved ${outFile}`);
  }

  if (!apply) {
    console.log('\nDry run: nothing was changed.');
    return 0;
  }

  let updated = 0;
  let failed = 0;
  for (const { employee, plan } of [...small, ...drastic.filter((c) => confirmed.has(c.employee.id))]) {
    try {
      // Skips the row if the name changed since it was listed.
      const { data, error } = await supabaseAdmin
        .from('employees')
        .update({ name: plan.name })
        .eq('id', employee.id)
        .eq('name', employee.name)
        .select('id');
      if (error) throw error;
      if (data.length === 0) throw new Error('name changed since it was listed, run again');
      const { error: formErr } = await supabaseAdmin
        .from('job_app_form')
        .update({ name: plan.name })
        .eq('employee_id', employee.id);
      if (formErr) throw formErr;
      const { error: logErr } = await supabaseAdmin.from('org_activity_logs').insert({
        action: 'EMPLOYEE_NAME_UPDATED',
        entity_type: 'employee',
        entity_id: employee.id,
        client_id: employee.client_id,
        summary: `Updated employee name from ${employee.name} to ${plan.name} (as per Aadhaar)`,
        metadata: { old_name: employee.name, new_name: plan.name, source: 'one_time_update' }
      });
      if (logErr) throw logErr;
      updated += 1;
    } catch (err) {
      failed += 1;
      console.error(`Failed ${employee.id}: ${err?.message || err}`);
    }
  }
  console.log(`\nUpdated ${updated}, failed ${failed}.`);
  return failed > 0 ? 1 : 0;
}

// exitCode rather than process.exit(): open connections must close cleanly on Windows.
process.exitCode = await main();
