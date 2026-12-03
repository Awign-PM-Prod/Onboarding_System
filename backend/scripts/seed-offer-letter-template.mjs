/**
 * One-time: load the seed offer letter template (v1) into Supabase and make it active.
 * Skips if any template already exists.
 *
 * Usage (from backend/, after migration 20261203120000_offer_letters.sql is applied):
 *   node scripts/seed-offer-letter-template.mjs
 *   node scripts/seed-offer-letter-template.mjs --by <super-admin-user-id>
 */
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { supabaseAdmin } from '../src/supabase.js';
import { scanTemplatePlaceholders, validateTemplatePlaceholders } from '../src/utils/offerLetterTemplate.js';
import { OFFER_LETTER_BUCKET, templateObjectPath } from '../src/utils/offerLetterStorage.js';

const here = dirname(fileURLToPath(import.meta.url));
const FILE = join(here, '..', 'src', 'templates', 'offer-letter', 'offer-letter-v1.docx');

function argValue(flag) {
  const i = process.argv.indexOf(flag);
  return i >= 0 ? process.argv[i + 1] : null;
}

const { count, error: countErr } = await supabaseAdmin
  .from('offer_letter_templates')
  .select('id', { count: 'exact', head: true });
if (countErr) throw countErr;
if ((count ?? 0) > 0) {
  console.log('Template already present, skipping');
  process.exit(0);
}

let uploadedBy = argValue('--by');
if (!uploadedBy) {
  const { data: admin, error } = await supabaseAdmin
    .from('users')
    .select('id')
    .eq('role', 'SUPER_ADMIN')
    .order('created_at', { ascending: true })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  uploadedBy = admin?.id ?? null;
}

const docx = await readFile(FILE);
const placeholders = await scanTemplatePlaceholders(docx);
const check = validateTemplatePlaceholders(placeholders);
if (!check.ok) {
  console.error('Seed template is invalid', check);
  process.exit(1);
}

const path = templateObjectPath(1);
const { error: upErr } = await supabaseAdmin.storage.from(OFFER_LETTER_BUCKET).upload(path, docx, {
  contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  upsert: true
});
if (upErr) throw upErr;

const now = new Date().toISOString();
const { error: insErr } = await supabaseAdmin.from('offer_letter_templates').insert({
  version: 1,
  docx_path: path,
  placeholders,
  original_filename: 'offer-letter-v1.docx',
  is_active: true,
  uploaded_by: uploadedBy,
  uploaded_at: now,
  activated_by: uploadedBy,
  activated_at: now
});
if (insErr) throw insErr;

console.log('Seeded offer letter template v1');
