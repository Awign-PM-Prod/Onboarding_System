/**
 * Offer letter orchestration: context loading, preview, send, listing summaries, signing.
 * Decisions live in the pure modules (offerLetterRules, salaryCalculator); this file does I/O.
 * Spec: docs/superpowers/specs/2026-12-02-offer-letter-esign-design.md §6, §9–§12
 */
import { randomUUID } from 'node:crypto';
import { supabaseAdmin } from '../supabase.js';
import {
  OFFER_LETTER_VALIDITY_MS,
  assertSignable,
  buildOfferLetterValues,
  changeDetectionInputs,
  checkSendGates,
  computeLetterCtc,
  contentHash,
  detailsChanged,
  findMissingValues,
  formatLetterDate,
  letterState,
  maskMobile
} from '../utils/offerLetterRules.js';
import { fillTemplate } from '../utils/offerLetterTemplate.js';
import { appendAuditPage, docxToPdf, sha256Hex } from '../utils/offerLetterPdf.js';
import {
  OFFER_LETTER_BUCKET,
  OFFER_LETTER_SIGNED_URL_TTL_SECONDS,
  letterObjectPaths
} from '../utils/offerLetterStorage.js';
import { buildOfferLetterSentEmail, buildOfferLetterSignedEmail } from '../utils/offerLetterEmails.js';
import { invokeResendEmail } from '../utils/sendEmail.js';
import { logMailSendEvents } from '../utils/mailSendEvents.js';
import { fetchMinMonthlyWage } from '../utils/wageMinimums.js';

const FRONTEND_URL = String(process.env.FRONTEND_URL || 'http://localhost:8088').trim() || 'http://localhost:8088';

function httpError(statusCode, message, extra = {}) {
  const err = new Error(message);
  err.statusCode = statusCode;
  Object.assign(err, extra);
  return err;
}

export function mapOfferLetterDbError(err) {
  // 23505: overlapping inserts; OL001: the current letter changed since the sender looked (create_offer_letter).
  if (err && (err.code === '23505' || err.code === 'OL001')) {
    return httpError(409, 'Offer letter was just sent by someone else — refresh');
  }
  return err;
}

export function summarizeLetterRow(row, { now, currentInputs } = {}) {
  if (!row) return null;
  const state = letterState(row, now ?? new Date());
  return {
    id: row.id,
    status: state === 'NONE' ? row.status : state,
    version: row.version,
    sent_at: row.sent_at,
    expires_at: row.expires_at,
    signed_at: row.signed_at ?? null,
    sent_by_role: row.sent_by_role,
    ctc_annual: Number(row.ctc_annual),
    ctc_source: row.ctc_source,
    details_changed: currentInputs ? detailsChanged(row.change_inputs, currentInputs) : false
  };
}

async function downloadObject(path) {
  const { data, error } = await supabaseAdmin.storage.from(OFFER_LETTER_BUCKET).download(path);
  if (error || !data) throw httpError(500, `Could not read ${path}`);
  return Buffer.from(await data.arrayBuffer());
}

async function uploadObject(path, buffer, contentType) {
  const { error } = await supabaseAdmin.storage
    .from(OFFER_LETTER_BUCKET)
    .upload(path, buffer, { contentType, upsert: false });
  if (error) throw error;
}

async function removeObjects(paths) {
  const list = paths.filter(Boolean);
  if (!list.length) return;
  try {
    await supabaseAdmin.storage.from(OFFER_LETTER_BUCKET).remove(list);
  } catch (err) {
    console.warn('[offer-letter] cleanup failed', err?.message || err);
  }
}

export async function createSignedUrl(path) {
  const { data, error } = await supabaseAdmin.storage
    .from(OFFER_LETTER_BUCKET)
    .createSignedUrl(path, OFFER_LETTER_SIGNED_URL_TTL_SECONDS);
  if (error || !data?.signedUrl) throw httpError(500, 'Could not create a link to the offer letter');
  return data.signedUrl;
}

export async function getActiveTemplate() {
  const { data, error } = await supabaseAdmin
    .from('offer_letter_templates')
    .select('*')
    .eq('is_active', true)
    .maybeSingle();
  if (error) throw error;
  return data ?? null;
}

export async function getTemplateById(id) {
  const { data, error } = await supabaseAdmin.from('offer_letter_templates').select('*').eq('id', id).maybeSingle();
  if (error) throw error;
  return data ?? null;
}

async function designationSkillLevel(clientId, designation) {
  const name = String(designation ?? '').trim().toLowerCase();
  if (!name) return 'UNSKILLED';
  const { data, error } = await supabaseAdmin.from('designations').select('name, skill_level').eq('client_id', clientId);
  if (error) throw error;
  const match = (data ?? []).find((d) => String(d.name).trim().toLowerCase() === name);
  return match?.skill_level || 'UNSKILLED';
}

export async function loadOfferLetterContext(employeeId, clientId) {
  const { data: employee, error: empErr } = await supabaseAdmin
    .from('employees')
    .select('*')
    .eq('id', employeeId)
    .maybeSingle();
  if (empErr) throw empErr;
  if (!employee || (clientId && employee.client_id !== clientId)) {
    throw httpError(404, 'Employee not found for this client');
  }
  const [{ data: form, error: formErr }, { data: client, error: clientErr }, activeTemplate] = await Promise.all([
    supabaseAdmin.from('job_app_form').select('*').eq('employee_id', employeeId).maybeSingle(),
    supabaseAdmin.from('clients').select('*').eq('id', employee.client_id).maybeSingle(),
    getActiveTemplate()
  ]);
  if (formErr) throw formErr;
  if (clientErr) throw clientErr;
  if (!client) throw httpError(404, 'Client not found');

  let minWage = null;
  if (String(employee.pay_type ?? '').toUpperCase() === 'NET_PAY') {
    const skillLevel = await designationSkillLevel(employee.client_id, employee.designation);
    minWage = await fetchMinMonthlyWage({ state: employee.state, zone: employee.zone, skillLevel });
  }
  return { employee, form: form ?? null, client, activeTemplate, minWage };
}

/** Values + CTC + blocking problems for the current data; optionally renders the PDF. */
async function buildDraft(ctx, now) {
  const problems = checkSendGates({ employee: ctx.employee, form: ctx.form, activeTemplate: ctx.activeTemplate });
  const ctc = computeLetterCtc({ employee: ctx.employee, client: ctx.client, minWage: ctx.minWage });
  if (!ctc.ok) problems.push(ctc.error);
  const values = buildOfferLetterValues({
    employee: ctx.employee,
    form: ctx.form,
    client: ctx.client,
    ctc: ctc.ok ? ctc : null,
    now
  });
  if (ctx.activeTemplate) {
    for (const name of findMissingValues(values, ctx.activeTemplate.placeholders ?? [])) {
      problems.push(`Missing value for {{${name}}}`);
    }
  }
  return { values, ctc, problems };
}

function ctcForResponse(ctc, employee) {
  if (!ctc?.ok) return null;
  return {
    annual: ctc.ctcAnnual,
    monthly: ctc.ctcMonthly,
    source: ctc.source,
    net_pay_monthly: ctc.source === 'CALCULATED' ? ctc.inputs.netPayMonthly : null,
    pay_type: String(employee?.pay_type ?? '').toUpperCase()
  };
}

async function renderLetterPdf(templateRow, values, signaturePng) {
  const docx = await downloadObject(templateRow.docx_path);
  const filled = await fillTemplate(docx, values, signaturePng ? { signaturePng } : {});
  return docxToPdf(filled);
}

export async function previewOfferLetter({ employeeId, clientId, withPdf = false, now = new Date() }) {
  const ctx = await loadOfferLetterContext(employeeId, clientId);
  const { values, ctc, problems } = await buildDraft(ctx, now);
  let pdf = null;
  if (withPdf && problems.length === 0) {
    pdf = await renderLetterPdf(ctx.activeTemplate, values, null);
  }
  return { values, ctc: ctcForResponse(ctc, ctx.employee), problems, pdf };
}

export async function getLatestOfferLetter(employeeId) {
  const { data, error } = await supabaseAdmin
    .from('offer_letters')
    .select('*')
    .eq('employee_id', employeeId)
    .neq('status', 'SUPERSEDED')
    .order('sent_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return data ?? null;
}

/**
 * expectedCurrentId: the current letter id the sender was looking at (null = none). When omitted, the
 * letter current at load time is used. A mismatch at insert time means someone else sent meanwhile → 409.
 */
export async function sendOfferLetter({ employeeId, clientId, actor, expectedCurrentId, now = new Date() }) {
  const ctx = await loadOfferLetterContext(employeeId, clientId);
  const expected =
    expectedCurrentId !== undefined ? expectedCurrentId || null : (await getLatestOfferLetter(employeeId))?.id ?? null;
  const { values, ctc, problems } = await buildDraft(ctx, now);
  if (problems.length) throw httpError(422, problems.join('; '), { problems });

  const pdf = await renderLetterPdf(ctx.activeTemplate, values, null);
  const letterId = randomUUID();
  const paths = letterObjectPaths(ctx.employee.id, letterId);
  await uploadObject(paths.pdf, pdf, 'application/pdf');

  const sentAt = now.toISOString();
  const { data: row, error } = await supabaseAdmin.rpc('create_offer_letter', {
    p: {
      id: letterId,
      expected_current_id: expected,
      employee_id: ctx.employee.id,
      client_id: ctx.employee.client_id,
      template_id: ctx.activeTemplate.id,
      sent_at: sentAt,
      sent_by: actor?.id ?? null,
      sent_by_role: String(actor?.role ?? ''),
      expires_at: new Date(now.getTime() + OFFER_LETTER_VALIDITY_MS).toISOString(),
      values,
      change_inputs: changeDetectionInputs(ctx),
      ctc_annual: ctc.ctcAnnual,
      ctc_source: ctc.source,
      salary_breakdown: ctc.breakdown ? { ...ctc.breakdown, inputs: ctc.inputs } : null,
      pdf_path: paths.pdf,
      content_hash: contentHash({ templateId: ctx.activeTemplate.id, values })
    }
  });
  if (error) {
    await removeObjects([paths.pdf]);
    throw mapOfferLetterDbError(error);
  }
  const letter = Array.isArray(row) ? row[0] : row;

  // Email failure never fails the send — the letter is still on the employee's status page.
  const mail = buildOfferLetterSentEmail({
    employeeName: values.employee_name,
    statusLink: `${FRONTEND_URL.replace(/\/+$/, '')}/onboarding-status`
  });
  let emailStatus = 'failed';
  let emailError = null;
  try {
    const res = await invokeResendEmail({
      toEmail: String(ctx.employee.email ?? '').trim(),
      toName: values.employee_name,
      subject: mail.subject,
      html: mail.html,
      text: mail.text,
      attachments: [{ filename: 'Offer-Letter.pdf', content: pdf.toString('base64') }],
      logLabel: 'offer-letter'
    });
    if (res?.ok) emailStatus = 'sent';
    else if (res?.skipped) {
      emailStatus = 'skipped';
      emailError = res.reason || null;
    } else emailError = res?.error ? String(res.error) : 'failed';
  } catch (err) {
    emailError = err?.message || String(err);
  }
  await supabaseAdmin.from('offer_letters').update({ email_status: emailStatus, email_error: emailError }).eq('id', letterId);
  await logMailSendEvents([
    {
      mail_type: 'offer_letter',
      send_kind: letter.version > 1 ? 'resend' : 'send',
      status: emailStatus,
      recipient_email: ctx.employee.email,
      recipient_name: values.employee_name,
      actor_user_id: actor?.id ?? null,
      client_id: ctx.employee.client_id,
      employee_id: ctx.employee.id,
      error: emailError,
      meta: { letter_id: letterId, version: letter.version }
    }
  ]);

  return { ...summarizeLetterRow(letter, { now }), email_status: emailStatus };
}

/** Current-letter summaries for a client's employee list (one query). */
export async function summarizeOfferLetters({ employees, formsByEmployeeId, client, now = new Date() }) {
  const ids = (employees ?? []).map((e) => e.id);
  const out = new Map();
  if (!ids.length) return out;
  const { data, error } = await supabaseAdmin
    .from('offer_letters')
    .select('id, employee_id, status, version, sent_at, expires_at, signed_at, sent_by_role, ctc_annual, ctc_source, change_inputs')
    .in('employee_id', ids)
    .neq('status', 'SUPERSEDED');
  if (error) throw error;
  const byEmployee = new Map((data ?? []).map((r) => [r.employee_id, r]));
  for (const emp of employees) {
    const row = byEmployee.get(emp.id);
    if (!row) continue;
    const currentInputs = changeDetectionInputs({ employee: emp, form: formsByEmployeeId.get(emp.id) ?? null, client });
    out.set(emp.id, summarizeLetterRow(row, { now, currentInputs }));
  }
  return out;
}

/** Latest letter + a short-lived link (signed copy once signed). */
export async function getOfferLetterWithUrl(employeeId, { now = new Date() } = {}) {
  const row = await getLatestOfferLetter(employeeId);
  if (!row) return { summary: null, url: null };
  const url = await createSignedUrl(row.status === 'SIGNED' && row.signed_pdf_path ? row.signed_pdf_path : row.pdf_path);
  return { summary: summarizeLetterRow(row, { now }), url };
}

function istTimestamp(date) {
  const time = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false
  }).format(date);
  return `${formatLetterDate(date)} ${time} IST`;
}

/**
 * Sign the employee's current letter. Re-renders from the letter's own template + stored values,
 * appends the audit page and stores the signed copy. Concurrent/duplicate signs are rejected.
 */
export async function signOfferLetter({ employeeId, signatureMethod, signaturePng, ip, userAgent, mobile, now = new Date() }) {
  const letter = await getLatestOfferLetter(employeeId);
  const blocked = assertSignable(letter, now);
  if (blocked) throw httpError(400, blocked);

  const template = await getTemplateById(letter.template_id);
  if (!template) throw httpError(500, 'Offer letter template is missing');
  const values = { ...letter.values, signed_date: formatLetterDate(now) };
  const rendered = await renderLetterPdf(template, values, signaturePng);
  const signedPdf = await appendAuditPage(rendered, {
    letterId: letter.id,
    letterVersion: letter.version,
    templateVersion: template.version,
    employeeName: values.employee_name,
    signerMobileMasked: maskMobile(mobile),
    signedAtIst: istTimestamp(now),
    ip,
    userAgent,
    signatureMethod,
    contentHash: letter.content_hash
  });

  const paths = letterObjectPaths(employeeId, letter.id, randomUUID());
  await uploadObject(paths.signature, signaturePng, 'image/png');
  await uploadObject(paths.signedPdf, signedPdf, 'application/pdf');

  const signedAt = now.toISOString();
  const { data: updated, error } = await supabaseAdmin
    .from('offer_letters')
    .update({
      status: 'SIGNED',
      signed_at: signedAt,
      signature_method: signatureMethod,
      signature_image_path: paths.signature,
      signed_pdf_path: paths.signedPdf,
      signed_pdf_hash: sha256Hex(signedPdf),
      signer_mobile: mobile,
      signer_ip: ip ?? null,
      signer_user_agent: userAgent ?? null
    })
    .eq('id', letter.id)
    .eq('status', 'SENT')
    .gt('expires_at', signedAt)
    .select();
  if (error) throw error;
  if (!updated || updated.length === 0) {
    await removeObjects([paths.signature, paths.signedPdf]);
    throw httpError(409, 'This offer letter was already signed or has expired');
  }
  const signedRow = updated[0];

  // Notify employee + the sender; failures are logged, never thrown.
  const { data: employee } = await supabaseAdmin
    .from('employees')
    .select('id, client_id, email')
    .eq('id', employeeId)
    .maybeSingle();
  const { data: sender } = letter.sent_by
    ? await supabaseAdmin.from('users').select('id, name, email').eq('id', letter.sent_by).maybeSingle()
    : { data: null };
  const mail = buildOfferLetterSignedEmail({ employeeName: values.employee_name });
  const attachment = [{ filename: 'Offer-Letter-Signed.pdf', content: signedPdf.toString('base64') }];
  const recipients = [
    { email: employee?.email, name: values.employee_name },
    { email: sender?.email, name: sender?.name ?? null }
  ].filter((r) => String(r.email ?? '').trim());
  const events = [];
  for (const r of recipients) {
    let status = 'failed';
    let errMsg = null;
    try {
      const res = await invokeResendEmail({
        toEmail: String(r.email).trim(),
        toName: r.name ?? '',
        subject: mail.subject,
        html: mail.html,
        text: mail.text,
        attachments: attachment,
        logLabel: 'offer-letter-signed'
      });
      if (res?.ok) status = 'sent';
      else if (res?.skipped) status = 'skipped';
      else errMsg = res?.error ? String(res.error) : 'failed';
    } catch (err) {
      errMsg = err?.message || String(err);
    }
    events.push({
      mail_type: 'offer_letter_signed',
      send_kind: 'send',
      status,
      recipient_email: r.email,
      recipient_name: r.name,
      client_id: employee?.client_id ?? letter.client_id,
      employee_id: employeeId,
      error: errMsg,
      meta: { letter_id: letter.id }
    });
  }
  await logMailSendEvents(events);

  return summarizeLetterRow(signedRow, { now });
}
