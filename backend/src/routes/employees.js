import { randomUUID } from 'crypto';
import { Router } from 'express';
import multer from 'multer';
import Papa from 'papaparse';
import readXlsxFile, { parseExcelDate } from 'read-excel-file/node';
import { supabaseAdmin } from '../supabase.js';
import { buildJobAppFormExportCsv } from '../jobAppFormExport.js';
import { normalizeIndianState } from '../utils/indianStates.js';
import { logOrgActivityFromReq } from '../utils/orgActivityLog.js';
import { applyCushion, normalizeRegionName, normalizeWageZone } from '../utils/wageConfig.js';
import { canAccessClientAsLead, listAccessibleClientIds } from '../utils/roleAccess.js';
import { isProgramManagerForClient } from '../utils/clientProgramManagers.js';
import { canReviewClientAsLead } from '../utils/clientPayrollLeads.js';
import { NOT_ALLOCATED_ERROR } from '../utils/payrollLeadAllocationCore.js';
import { fetchAllRows } from '../utils/supabasePaginate.js';
import {
  bulkPlanFingerprint,
  buildBulkTemplateCsv,
  normalizeMobile as normalizeBulkMobile,
  planBulkRows,
  rowsFromMatrix
} from '../utils/bulkEmployeeUpdateCore.js';
import { statusFromExitCode } from '../utils/attendanceLwd.js';
import {
  canPmAddEmployeeId,
  employeeIdError,
  normalizeEmployeeId
} from '../utils/pmEmployeeId.js';
import { applyAttendanceRowChanges, canUserEditSheet, removeEmployeesFromLaterSheets } from './attendance.js';
import { invokeResendEmail } from '../utils/sendEmail.js';
import { logMailSendEvents } from '../utils/mailSendEvents.js';
import { logWhatsappSendEvents } from '../utils/whatsappSendEvents.js';
import { fetchMinMonthlyWage } from '../utils/wageMinimums.js';
import {
  getOfferLetterWithUrl,
  previewOfferLetter,
  sendOfferLetter,
  summarizeOfferLetters
} from '../services/offerLetterService.js';
import {
  clientTypeOrDefault,
  isNonComplianceClient,
  isStatutoryOnboardingField
} from '../utils/clientType.js';
import {
  SALARY_CHANGE_BUCKET,
  SALARY_CHANGE_SIGNED_URL_SECONDS,
  cancelPendingSalaryChangeRequests,
  describeSalary,
  emptySalaryChangeFlags,
  fetchJobAppReviewStatus,
  hasExistingPayFields,
  inspectSalaryAttachment,
  isPmApprovedReviewStatus,
  salaryFieldsChanged,
  validateSalaryFields
} from '../utils/salaryChange.js';
import {
  DOJ_UNLOCK_CLEAR,
  JOINING_STATUS_UNLOCK_CLEAR,
  ensureDojUnlockValid,
  ensureJoiningStatusUnlockValid,
} from '../utils/unlockTtl.js';
import { isOnboardingTestIdentity } from '../utils/onboardingTestIdentity.js';
import {
  KYC_STATUS_NAME_MISMATCH,
  KYC_STATUS_PM_VERIFIED,
  clearedKycMismatchFields,
  kycDocStatus,
  kycUnverifiedDocs,
  kycVerificationType,
} from '../utils/kycNameMismatch.js';
import { planNameUpdate, planRehireName } from '../utils/aadhaarNameSync.js';
import {
  AADHAAR_MISSING_ERROR,
  aadhaarEditError,
  checkAadhaarNumber,
  hasAadhaarNumber
} from '../utils/aadhaarNumber.js';
import { compressKycImageBuffer } from '../utils/kycImageCompress.js';
import { ocrStoredBankPassbook } from '../utils/kycStoredBankOcr.js';
import {
  BANK_DOC_MAX_BYTES,
  bankDocLooksLikeImage,
  bankDocumentRecheckPatch,
  isAllowedBankDocUpload,
  pmBankDocReuploadError,
  storagePathFromPublicUrl,
} from '../utils/pmBankDocReupload.js';

const router = Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 }
});
const bankPassbookUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: BANK_DOC_MAX_BYTES },
  fileFilter: (_req, file, cb) => {
    if (!isAllowedBankDocUpload(file)) {
      cb(new Error('File must be an image, PDF, or Word document (.doc / .docx)'));
      return;
    }
    cb(null, true);
  },
});

function extForBankDocument(mime, originalname) {
  const m = String(mime || '').toLowerCase();
  if (m === 'application/pdf') return 'pdf';
  if (m === 'application/msword') return 'doc';
  if (m === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') return 'docx';
  const match = /\.([a-z0-9]+)$/i.exec(String(originalname || ''));
  return match ? match[1].toLowerCase().slice(0, 8) : 'bin';
}

function contentTypeForBankDocument(mime, originalname) {
  const m = String(mime || '').toLowerCase();
  if (m && m !== 'application/octet-stream') return mime;
  const ext = extForBankDocument(mime, originalname);
  if (ext === 'pdf') return 'application/pdf';
  if (ext === 'doc') return 'application/msword';
  if (ext === 'docx') return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  return mime || 'application/octet-stream';
}
const SEND_ONBOARDING_EMAIL_EDGE_FUNCTION =
  process.env.SEND_ONBOARDING_EMAIL_EDGE_FUNCTION || 'send-onboarding-email';
const SEND_ONBOARDING_WHATSAPP_EDGE_FUNCTION =
  process.env.SEND_ONBOARDING_WHATSAPP_EDGE_FUNCTION || 'send-onboarding-whatsapp';
const SEND_REVIEW_STATUS_EMAIL_EDGE_FUNCTION =
  process.env.SEND_REVIEW_STATUS_EMAIL_EDGE_FUNCTION || 'send-attendance-email';
const WHATSAPP_COUNTRY_CODE = String(process.env.WHATSAPP_COUNTRY_CODE || '91').replace(/\D/g, '') || '91';
const FRONTEND_URL = String(process.env.FRONTEND_URL || 'http://localhost:8088').trim() || 'http://localhost:8088';
const ONBOARDING_EMAIL_SUBJECT = 'Complete your onboarding with Awign';
const REVIEW_CORRECTION_EMAIL_SUBJECT = 'Action required: correct your onboarding form';
const REVIEW_REJECT_EMAIL_SUBJECT = 'Update on your onboarding application';
const REVIEW_BOTH_APPROVED_EMAIL_SUBJECT = 'Your onboarding application has been approved';

function buildOnboardingFormLink(employeeId) {
  const trimmedId = String(employeeId ?? '').trim();
  if (!trimmedId) return `${FRONTEND_URL.replace(/\/+$/, '')}/onboardingform`;
  try {
    const url = new URL('/onboardingform', FRONTEND_URL);
    url.searchParams.set('employee_id', trimmedId);
    return url.toString();
  } catch {
    const base = FRONTEND_URL.replace(/\/+$/, '');
    return `${base}/onboardingform?employee_id=${encodeURIComponent(trimmedId)}`;
  }
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function buildReviewStatusEmail({ kind, name, reason, formLink }) {
  const safeName = escapeHtml(name || 'there');
  const safeReason = escapeHtml(reason || 'No reason provided.');
  const safeLink = escapeHtml(formLink || '');

  if (kind === 'CORRECTION_REQUESTED') {
    return {
      subject: REVIEW_CORRECTION_EMAIL_SUBJECT,
      html: `
        <p>Hi ${safeName},</p>
        <p>Your onboarding application needs corrections before it can proceed.</p>
        <p><strong>Reason:</strong> ${safeReason}</p>
        <p>Please open your form, update the marked fields, and resubmit.</p>
        <p><a href="${safeLink}">Open onboarding form</a></p>
        <p>- Team Awign</p>
      `.trim(),
      text: [
        `Hi ${name || 'there'},`,
        '',
        'Your onboarding application needs corrections before it can proceed.',
        `Reason: ${reason || 'No reason provided.'}`,
        '',
        'Please open your form, update the marked fields, and resubmit.',
        formLink || '',
        '',
        '- Team Awign'
      ].join('\n')
    };
  }

  if (kind === 'PM_REJECTED') {
    return {
      subject: REVIEW_REJECT_EMAIL_SUBJECT,
      html: `
        <p>Hi ${safeName},</p>
        <p>Your onboarding application has been rejected by the Program Manager.</p>
        <p><strong>Reason:</strong> ${safeReason}</p>
        <p>If you have questions, please contact your Program Manager.</p>
        <p>- Team Awign</p>
      `.trim(),
      text: [
        `Hi ${name || 'there'},`,
        '',
        'Your onboarding application has been rejected by the Program Manager.',
        `Reason: ${reason || 'No reason provided.'}`,
        '',
        'If you have questions, please contact your Program Manager.',
        '',
        '- Team Awign'
      ].join('\n')
    };
  }

  if (kind === 'PL_REJECTED') {
    return {
      subject: REVIEW_REJECT_EMAIL_SUBJECT,
      html: `
        <p>Hi ${safeName},</p>
        <p>Your onboarding application has been rejected by the Payroll Lead.</p>
        <p><strong>Reason:</strong> ${safeReason}</p>
        <p>Your Program Manager will follow up. Please wait for further instructions before making changes.</p>
        <p>- Team Awign</p>
      `.trim(),
      text: [
        `Hi ${name || 'there'},`,
        '',
        'Your onboarding application has been rejected by the Payroll Lead.',
        `Reason: ${reason || 'No reason provided.'}`,
        '',
        'Your Program Manager will follow up. Please wait for further instructions before making changes.',
        '',
        '- Team Awign'
      ].join('\n')
    };
  }

  // BOTH_APPROVED
  return {
    subject: REVIEW_BOTH_APPROVED_EMAIL_SUBJECT,
    html: `
      <p>Hi ${safeName},</p>
      <p>Good news — your onboarding application has been approved by both the Program Manager and the Payroll Lead.</p>
      <p>No further action is required from you at this time.</p>
      <p>- Team Awign</p>
    `.trim(),
    text: [
      `Hi ${name || 'there'},`,
      '',
      'Good news — your onboarding application has been approved by both the Program Manager and the Payroll Lead.',
      '',
      'No further action is required from you at this time.',
      '',
      '- Team Awign'
    ].join('\n')
  };
}

async function invokeReviewStatusEmail({ toEmail, toName, subject, html, text }) {
  return invokeResendEmail({
    toEmail,
    toName,
    subject,
    html,
    text,
    edgeFunction: SEND_REVIEW_STATUS_EMAIL_EDGE_FUNCTION,
    logLabel: 'review-status-email'
  });
}

async function notifyEmployeeReviewStatus({ employee, formEmail, kind, reason, employeeId }) {
  const toEmail = String(employee?.email || formEmail || '').trim();
  const toName = String(employee?.name || '').trim();
  if (!toEmail) {
    console.warn('[review-status-email] No recipient email; skipping', { employeeId, kind });
    return { skipped: true, reason: 'no_recipient' };
  }
  const formLink = kind === 'CORRECTION_REQUESTED' ? buildOnboardingFormLink(employeeId) : null;
  const content = buildReviewStatusEmail({ kind, name: toName, reason, formLink });
  return invokeReviewStatusEmail({
    toEmail,
    toName,
    subject: content.subject,
    html: content.html,
    text: content.text
  });
}

async function invokeSendOnboardingEmailEdge({ recipients }) {
  const supabaseUrl = String(process.env.SUPABASE_URL ?? '').trim();
  const serviceRoleKey = String(process.env.SUPABASE_SERVICE_ROLE_KEY ?? '').trim();
  if (!supabaseUrl || !serviceRoleKey) {
    throw new Error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required to invoke edge functions.');
  }
  const endpoint = `${supabaseUrl}/functions/v1/${encodeURIComponent(SEND_ONBOARDING_EMAIL_EDGE_FUNCTION)}`;
  const resp = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${serviceRoleKey}`,
      apikey: serviceRoleKey,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      subject: ONBOARDING_EMAIL_SUBJECT,
      recipients
    })
  });
  const raw = await resp.text();
  let body = null;
  try {
    body = raw ? JSON.parse(raw) : null;
  } catch {
    body = null;
  }
  if (!resp.ok) {
    const msg = body?.error || body?.message || `Edge function failed (${resp.status})`;
    const err = new Error(msg);
    err.details = body?.upstream ?? body ?? null;
    throw err;
  }
  return body ?? {};
}

function formatWhatsAppNumber(rawMobile) {
  const digits = String(rawMobile ?? '').replace(/\D/g, '');
  if (!digits) return null;
  const targetLength = WHATSAPP_COUNTRY_CODE.length + 10;
  if (digits.startsWith(WHATSAPP_COUNTRY_CODE) && digits.length === targetLength) {
    return digits;
  }
  const localTenDigits = digits.length >= 10 ? digits.slice(-10) : digits;
  if (localTenDigits.length !== 10) return null;
  return `${WHATSAPP_COUNTRY_CODE}${localTenDigits}`;
}

async function invokeSendOnboardingWhatsappEdge({ recipients }) {
  const supabaseUrl = String(process.env.SUPABASE_URL ?? '').trim();
  const serviceRoleKey = String(process.env.SUPABASE_SERVICE_ROLE_KEY ?? '').trim();
  if (!supabaseUrl || !serviceRoleKey) {
    throw new Error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required to invoke edge functions.');
  }
  const endpoint = `${supabaseUrl}/functions/v1/${encodeURIComponent(SEND_ONBOARDING_WHATSAPP_EDGE_FUNCTION)}`;
  const resp = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${serviceRoleKey}`,
      apikey: serviceRoleKey,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ recipients })
  });
  const raw = await resp.text();
  let body = null;
  try {
    body = raw ? JSON.parse(raw) : null;
  } catch {
    body = null;
  }
  if (!resp.ok) {
    const msg = body?.error || body?.message || `Edge function failed (${resp.status})`;
    const err = new Error(msg);
    err.details = body?.upstream ?? body ?? null;
    throw err;
  }
  return body ?? {};
}

/** Send onboarding form email + WhatsApp for employee rows that already have links. */
async function dispatchOnboardingFormNotifications(
  rows,
  { sendKind = 'send', actorUserId = null } = {}
) {
  const skippedRecipients = [];
  const emailRecipients = [];
  const skippedWhatsappRecipients = [];
  const whatsappRecipients = [];
  const rowByEmployeeId = new Map();
  for (const row of rows) {
    const trimmedName = String(row.name ?? '').trim();
    const employeeLink = buildOnboardingFormLink(row.id);
    const email = String(row.email ?? '').trim();
    rowByEmployeeId.set(String(row.id), row);
    if (!email) {
      skippedRecipients.push({
        employee_id: row.id,
        reason: 'no_email'
      });
    } else {
      emailRecipients.push({
        employee_id: row.id,
        name: trimmedName,
        email,
        link: employeeLink
      });
    }

    const to = formatWhatsAppNumber(row.mobile);
    if (!to) {
      skippedWhatsappRecipients.push({
        employee_id: row.id,
        reason: 'no_mobile'
      });
    } else {
      whatsappRecipients.push({
        employee_id: row.id,
        name: trimmedName,
        empid: String(row.id),
        to
      });
    }
  }

  let emailedRecipients = [];
  let emailFailedRecipients = [];
  if (emailRecipients.length > 0) {
    try {
      const emailResult = await invokeSendOnboardingEmailEdge({ recipients: emailRecipients });
      const sent = Array.isArray(emailResult?.sent) ? emailResult.sent : [];
      const failed = Array.isArray(emailResult?.failed) ? emailResult.failed : [];
      emailedRecipients = sent
        .map((item) => ({
          employee_id: String(item.employee_id ?? '').trim(),
          email: String(item.email ?? '').trim()
        }))
        .filter((item) => Boolean(item.employee_id));
      emailFailedRecipients = failed
        .map((item) => ({
          employee_id: String(item.employee_id ?? '').trim(),
          email: String(item.email ?? '').trim(),
          error: String(item.error ?? 'Email send failed').trim()
        }))
        .filter((item) => Boolean(item.employee_id));
      if (emailedRecipients.length === 0 && emailFailedRecipients.length === 0) {
        emailedRecipients = emailRecipients.map((r) => ({ employee_id: r.employee_id, email: r.email }));
      }
    } catch (sendErr) {
      const reason = String(sendErr?.message || 'Email service unavailable');
      emailFailedRecipients = emailRecipients.map((r) => ({
        employee_id: r.employee_id,
        email: r.email,
        error: reason
      }));
    }
  }

  const kind = sendKind === 'resend' ? 'resend' : 'send';
  const mailRows = [];
  for (const item of skippedRecipients) {
    const emp = rowByEmployeeId.get(String(item.employee_id));
    mailRows.push({
      mail_type: 'onboarding',
      send_kind: kind,
      status: 'skipped',
      recipient_email: String(emp?.email ?? '').trim(),
      recipient_name: String(emp?.name ?? '').trim() || null,
      actor_user_id: actorUserId || null,
      client_id: emp?.client_id || null,
      employee_id: item.employee_id,
      error: String(item.reason ?? 'skipped')
    });
  }
  for (const item of emailedRecipients) {
    const emp = rowByEmployeeId.get(String(item.employee_id));
    mailRows.push({
      mail_type: 'onboarding',
      send_kind: kind,
      status: 'sent',
      recipient_email: String(item.email || emp?.email || '').trim(),
      recipient_name: String(emp?.name ?? '').trim() || null,
      actor_user_id: actorUserId || null,
      client_id: emp?.client_id || null,
      employee_id: item.employee_id
    });
  }
  for (const item of emailFailedRecipients) {
    const emp = rowByEmployeeId.get(String(item.employee_id));
    mailRows.push({
      mail_type: 'onboarding',
      send_kind: kind,
      status: 'failed',
      recipient_email: String(item.email || emp?.email || '').trim(),
      recipient_name: String(emp?.name ?? '').trim() || null,
      actor_user_id: actorUserId || null,
      client_id: emp?.client_id || null,
      employee_id: item.employee_id,
      error: String(item.error ?? 'Email send failed')
    });
  }
  await logMailSendEvents(mailRows);

  let whatsappSentRecipients = [];
  let whatsappFailedRecipients = [];
  if (whatsappRecipients.length > 0) {
    try {
      const whatsappResult = await invokeSendOnboardingWhatsappEdge({ recipients: whatsappRecipients });
      const sent = Array.isArray(whatsappResult?.sent) ? whatsappResult.sent : [];
      const failed = Array.isArray(whatsappResult?.failed) ? whatsappResult.failed : [];
      whatsappSentRecipients = sent
        .map((item) => ({
          employee_id: String(item.employee_id ?? '').trim(),
          to: String(item.to ?? '').trim()
        }))
        .filter((item) => Boolean(item.employee_id));
      whatsappFailedRecipients = failed
        .map((item) => ({
          employee_id: String(item.employee_id ?? '').trim(),
          to: String(item.to ?? '').trim(),
          error: String(item.error ?? 'WhatsApp send failed').trim()
        }))
        .filter((item) => Boolean(item.employee_id));
      if (whatsappSentRecipients.length === 0 && whatsappFailedRecipients.length === 0) {
        whatsappSentRecipients = whatsappRecipients.map((r) => ({
          employee_id: r.employee_id,
          to: r.to
        }));
      }
    } catch (sendErr) {
      const reason = String(sendErr?.message || 'WhatsApp service unavailable');
      whatsappFailedRecipients = whatsappRecipients.map((r) => ({
        employee_id: r.employee_id,
        to: r.to,
        error: reason
      }));
    }
  }

  const whatsappRows = [];
  for (const item of skippedWhatsappRecipients) {
    const emp = rowByEmployeeId.get(String(item.employee_id));
    whatsappRows.push({
      message_type: 'onboarding',
      send_kind: kind,
      status: 'skipped',
      recipient_mobile: String(emp?.mobile ?? '').trim(),
      recipient_name: String(emp?.name ?? '').trim() || null,
      actor_user_id: actorUserId || null,
      client_id: emp?.client_id || null,
      employee_id: item.employee_id,
      error: String(item.reason ?? 'skipped')
    });
  }
  for (const item of whatsappSentRecipients) {
    const emp = rowByEmployeeId.get(String(item.employee_id));
    whatsappRows.push({
      message_type: 'onboarding',
      send_kind: kind,
      status: 'sent',
      recipient_mobile: String(item.to || emp?.mobile || '').trim(),
      recipient_name: String(emp?.name ?? '').trim() || null,
      actor_user_id: actorUserId || null,
      client_id: emp?.client_id || null,
      employee_id: item.employee_id
    });
  }
  for (const item of whatsappFailedRecipients) {
    const emp = rowByEmployeeId.get(String(item.employee_id));
    whatsappRows.push({
      message_type: 'onboarding',
      send_kind: kind,
      status: 'failed',
      recipient_mobile: String(item.to || emp?.mobile || '').trim(),
      recipient_name: String(emp?.name ?? '').trim() || null,
      actor_user_id: actorUserId || null,
      client_id: emp?.client_id || null,
      employee_id: item.employee_id,
      error: String(item.error ?? 'WhatsApp send failed')
    });
  }
  await logWhatsappSendEvents(whatsappRows);

  return {
    emailed: emailedRecipients.length,
    emailed_employee_ids: emailedRecipients.map((r) => r.employee_id),
    skipped: skippedRecipients.length,
    skipped_recipients: skippedRecipients,
    failed: emailFailedRecipients.length,
    failed_recipients: emailFailedRecipients,
    whatsapp_sent: whatsappSentRecipients.length,
    whatsapp_sent_employee_ids: whatsappSentRecipients.map((r) => r.employee_id),
    whatsapp_skipped: skippedWhatsappRecipients.length,
    whatsapp_skipped_recipients: skippedWhatsappRecipients,
    whatsapp_failed: whatsappFailedRecipients.length,
    whatsapp_failed_recipients: whatsappFailedRecipients
  };
}

async function fetchOwnedClient(req, clientId) {
  const { data: userRow, error: uErr } = await supabaseAdmin
    .from('users')
    .select('role')
    .eq('id', req.user.id)
    .maybeSingle();
  if (uErr) throw uErr;
  if (userRow?.role) req.user.role = userRow.role;

  const { data, error } = await supabaseAdmin
    .from('clients')
    .select('id, program_manager_id, created_by, client_type')
    .eq('id', clientId)
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;
  if (userRow?.role === 'SUPER_ADMIN') return data;
  if (userRow?.role === 'PAYROLL_LEAD') {
    return (await canAccessClientAsLead({ id: req.user.id, role: userRow.role }, clientId)) ? data : null;
  }
  const ownedByPm = await isProgramManagerForClient(req.user.id, clientId);
  return ownedByPm ? data : null;
}

async function fetchPayrollLeadOwnedClient(req, clientId) {
  const { data: userRow, error: uErr } = await supabaseAdmin
    .from('users')
    .select('role')
    .eq('id', req.user.id)
    .maybeSingle();
  if (uErr) throw uErr;
  if (userRow?.role) req.user.role = userRow.role;
  if (userRow?.role !== 'PAYROLL_LEAD' && userRow?.role !== 'SUPER_ADMIN') return null;
  const { data, error } = await supabaseAdmin
    .from('clients')
    .select('id, created_by, client_type')
    .eq('id', clientId)
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;
  if (!(await canAccessClientAsLead({ id: req.user.id, role: userRow.role }, clientId))) return null;
  return data;
}

async function fetchProgramManagerOwnedClient(req, clientId) {
  const { data: userRow, error: uErr } = await supabaseAdmin
    .from('users')
    .select('role')
    .eq('id', req.user.id)
    .maybeSingle();
  if (uErr) throw uErr;
  if (userRow?.role) req.user.role = userRow.role;
  if (userRow?.role !== 'PROGRAM_MANAGER' && userRow?.role !== 'SUPER_ADMIN') return null;
  const { data, error } = await supabaseAdmin
    .from('clients')
    .select('id, program_manager_id')
    .eq('id', clientId)
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;
  if (userRow.role === 'SUPER_ADMIN') return data;
  if (!(await isProgramManagerForClient(req.user.id, clientId))) return null;
  return data;
}

function isSuperAdminDualApprovedForm(form, roleByUserId) {
  if (!form) return false;
  if (String(form.review_status ?? '').trim().toUpperCase() !== 'APPROVED') return false;
  if (String(form.payroll_review_status ?? '').trim().toUpperCase() !== 'PAYROLL_APPROVED') return false;
  const pmBy = form.reviewed_by;
  const plBy = form.payroll_reviewed_by;
  if (!pmBy || !plBy || pmBy !== plBy) return false;
  return roleByUserId.get(pmBy) === 'SUPER_ADMIN';
}

async function fetchClientDesignationMap(clientId) {
  const { data, error } = await supabaseAdmin
    .from('designations')
    .select('name, skill_level')
    .eq('client_id', clientId);
  if (error) throw error;
  const byName = new Map();
  for (const d of data ?? []) {
    byName.set(String(d.name).toLowerCase(), {
      name: d.name,
      skill_level: d.skill_level || 'UNSKILLED'
    });
  }
  return byName;
}

async function fetchClientDesignations(clientId) {
  const map = await fetchClientDesignationMap(clientId);
  return new Set(map.keys());
}

async function fetchClientWageSettings(clientId) {
  const { data, error } = await supabaseAdmin
    .from('clients')
    .select('zone_dependency, cushion_type, cushion_value')
    .eq('id', clientId)
    .maybeSingle();
  if (error) throw error;
  return {
    zoneDependency: Boolean(data?.zone_dependency),
    cushionType: data?.cushion_type ?? null,
    cushionValue: data?.cushion_value ?? null
  };
}

function validateRoleDetails(raw, designationMap, { zoneDependency = false } = {}) {
  const errors = [];
  const designation = String(raw.designation ?? '').trim();
  const doj = String(raw.date_of_joining ?? '').trim();
  const payType = String(raw.pay_type ?? '').trim().toUpperCase();
  const ctcTypeRaw = String(raw.ctc_type ?? '').trim().toUpperCase();
  const ctcValueRaw = raw.ctc_value;
  const state = normalizeIndianState(raw.state);

  if (!designation) errors.push('designation required');
  if (!doj) errors.push('date_of_joining (expected date of joining) required');
  if (!['CTC', 'NET_PAY'].includes(payType)) errors.push('pay_type must be CTC or NET_PAY');

  let ctcType = null;
  if (payType === 'CTC') {
    ctcType = ctcTypeRaw;
    if (!['MONTHLY', 'ANNUAL'].includes(ctcType)) {
      errors.push('ctc_type must be MONTHLY or ANNUAL for CTC');
    }
  }

  const ctcValue = Number(ctcValueRaw);
  if (!Number.isFinite(ctcValue) || ctcValue < 0) errors.push('ctc_value must be a non-negative number');
  if (doj && Number.isNaN(Date.parse(doj))) errors.push('date_of_joining must be a valid date');
  if (!state) errors.push('state is required and must be a valid Indian state/UT');

  const desigMeta = designation ? designationMap.get(designation.toLowerCase()) : null;
  if (designation && !desigMeta) {
    errors.push(`designation "${designation}" is not defined on this client`);
  }

  let region = null;
  if (zoneDependency) {
    region = normalizeRegionName(raw.region);
    if (!region) errors.push('region is required');
  }

  if (errors.length) return { errors };
  return {
    roleDetails: {
      designation,
      date_of_joining: doj,
      pay_type: payType,
      ctc_type: ctcType,
      ctc_value: ctcValue,
      state,
      region,
      zone: null
    },
    skill_level: desigMeta?.skill_level || 'UNSKILLED',
    zoneDependency
  };
}

/** Resolve zone from state_region_zones when zone dependency is on. Mutates roleDetails.zone. */
async function resolveRoleDetailsZone(validation) {
  if (!validation?.roleDetails) return validation;
  if (!validation.zoneDependency) {
    validation.roleDetails.zone = null;
    validation.roleDetails.region = null;
    return validation;
  }

  const { state, region } = validation.roleDetails;
  const { data, error } = await supabaseAdmin
    .from('state_region_zones')
    .select('region, zone')
    .eq('state', state);
  if (error) throw error;

  const regionKey = String(region).toLowerCase();
  const match = (data ?? []).find((r) => String(r.region).toLowerCase() === regionKey);
  if (!match) {
    return {
      errors: [`region "${region}" is not configured for ${state}`]
    };
  }

  const zone = normalizeWageZone(match.zone);
  if (!zone) {
    return { errors: [`Configured zone for region "${region}" is invalid`] };
  }

  // Persist the canonical region name from config.
  validation.roleDetails.region = match.region;
  validation.roleDetails.zone = zone;
  return validation;
}

/** Monthly CTC floor from Super Admin state_wage_minimums + optional client cushion. Net Pay is not checked. */
async function assertCtcMeetsWageMinimum(roleDetails, skillLevel, { cushionType = null, cushionValue = null } = {}) {
  if (!roleDetails || roleDetails.pay_type !== 'CTC') return null;
  const state = roleDetails.state;
  if (!state) return null;

  const zone = roleDetails.zone || 'zone1';
  const skill_level = skillLevel || 'UNSKILLED';

  const baseMin = await fetchMinMonthlyWage({ state, zone, skillLevel: skill_level });
  if (baseMin == null) return null;
  const floor = applyCushion(baseMin, cushionType, cushionValue);
  if (floor == null || !Number.isFinite(floor)) return null;

  let monthly = Number(roleDetails.ctc_value);
  if (!Number.isFinite(monthly)) {
    return `ctc_value must meet minimum monthly CTC of ${floor} for ${state}`;
  }
  if (String(roleDetails.ctc_type).toUpperCase() === 'ANNUAL') monthly = monthly / 12;

  if (monthly < floor) {
    return `Monthly CTC must be at least ${floor} for ${state} / ${zone} / ${skill_level} (got effective monthly ${monthly})`;
  }
  return null;
}

async function assertSalaryMeetsWageMinimumForEmployee(employee, salaryFields) {
  const designationMap = await fetchClientDesignationMap(employee.client_id);
  const wageSettings = await fetchClientWageSettings(employee.client_id);
  const desigMeta = designationMap.get(String(employee.designation ?? '').toLowerCase());
  return assertCtcMeetsWageMinimum(
    {
      ...salaryFields,
      state: employee.state,
      zone: employee.zone || 'zone1'
    },
    desigMeta?.skill_level || 'UNSKILLED',
    { cushionType: wageSettings.cushionType, cushionValue: wageSettings.cushionValue }
  );
}

function salaryAttachmentUpload(req, res, next) {
  upload.single('file')(req, res, (err) => {
    if (err) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(400).json({ error: 'Attachment must be 5 MB or smaller' });
      }
      return res.status(400).json({ error: err.message || 'Could not upload file' });
    }
    next();
  });
}

const REVIEWABLE_JOB_FORM_FIELDS = [
  'name',
  'mobile',
  'email',
  'email_verified',
  'pd_secondary_mobile',
  'pd_secondary_mobile_verified',
  'aadhaar_number',
  'aad_profile_photo',
  'aad_care_of',
  'aad_dob',
  'aad_gender',
  'aad_address',
  'aad_state',
  'aad_district',
  'aad_pincode',
  'pd_alternate_number',
  'pd_emergency_contact_name',
  'pd_emergency_contact_relation',
  'pd_current_address_same_as_aadhaar',
  'pd_current_address',
  'pd_marital_status',
  'pd_driving_license',
  'pd_driving_license_url',
  'pd_city',
  'pd_age',
  'qual_highest_qualification',
  'qual_highest_qualification_doc_url',
  'qual_education_certificate_url',
  'qual_additional_certificates_url',
  'kyc_aadhar_front_url',
  'kyc_aadhar_back_url',
  'kyc_pan_number',
  'kyc_pan_card_url',
  'kyc_account_holder_name',
  'kyc_account_number',
  'kyc_ifsc_code',
  'kyc_bank_passbook_url',
  'bp_passport_photo_url',
  'bp_esic_number',
  'bp_pf_uan_number',
  'bp_pf_uan_face_auth_screenshot_url',
  'bp_police_verification_url',
  'bp_nominee_name',
  'bp_nominee_relation',
  'bp_nominee_mobile',
];
const CORRECTION_EDITABLE_FIELDS = new Set([
  'email',
  'pd_secondary_mobile',
  'pd_alternate_number',
  'pd_emergency_contact_name',
  'pd_emergency_contact_relation',
  'pd_current_address_same_as_aadhaar',
  'pd_current_address',
  'pd_marital_status',
  'pd_driving_license',
  'pd_driving_license_url',
  'qual_highest_qualification',
  'qual_highest_qualification_doc_url',
  'qual_education_certificate_url',
  'qual_additional_certificates_url',
  'kyc_aadhar_front_url',
  'kyc_aadhar_back_url',
  'kyc_pan_number',
  'kyc_pan_card_url',
  'kyc_account_holder_name',
  'kyc_account_number',
  'kyc_ifsc_code',
  'kyc_bank_passbook_url',
  'bp_passport_photo_url',
  'bp_esic_number',
  'bp_pf_uan_number',
  'bp_pf_uan_face_auth_screenshot_url',
  'bp_police_verification_url',
  'bp_nominee_name',
  'bp_nominee_relation',
  'bp_nominee_mobile',
]);
const REVIEW_DECISIONS = new Set(['APPROVED', 'REJECTED', 'CORRECTION_REQUESTED']);
const PAYROLL_FORM_REVIEW_DECISIONS = new Set(['APPROVED', 'REJECTED']);
const JOINING_STATUSES = new Set([
  'JOINED',
  'NOT_JOINED',
  'JOINED_OTHER_DATE',
  'JOINED_ABSCONDED'
]);
const UAN_REGEX = /^\d{12}$/;
const ESIC_REGEX = /^\d{10}$/;

function normalizeDigits(raw) {
  return String(raw ?? '').replace(/\D/g, '');
}

function isJoinedStatus(joiningStatus) {
  const s = String(joiningStatus ?? '').trim().toUpperCase();
  return s === 'JOINED' || s === 'JOINED_OTHER_DATE';
}

function normalizeRejectedFields(raw) {
  if (!Array.isArray(raw)) return [];
  const uniq = new Set();
  for (const f of raw) {
    const key = String(f ?? '').trim();
    if (!key || !REVIEWABLE_JOB_FORM_FIELDS.includes(key)) continue;
    uniq.add(key);
  }
  return Array.from(uniq);
}

/**
 * Hard-reset form + employee Aadhaar for the live onboarding test identity
 * so Digilocker / form can be re-run on the same employee row.
 */
async function resetTestIdentityOnboarding(employeeIds) {
  const ids = Array.from(
    new Set((employeeIds ?? []).map((id) => String(id ?? '').trim()).filter(Boolean))
  );
  if (!ids.length) return;

  const now = new Date().toISOString();
  const { error: formErr } = await supabaseAdmin
    .from('job_app_form')
    .update(buildReinitiateFormResetPayload(now))
    .in('employee_id', ids);
  if (formErr) throw formErr;

  const { error: empErr } = await supabaseAdmin
    .from('employees')
    .update({
      onboarding_initiated: true,
      onboarding_status: 'FORM_SENT',
      aadhaar_number: null,
    })
    .in('id', ids);
  if (empErr) throw empErr;

  console.log(
    `[employees] Reset onboarding test identity for ${ids.length} employee(s): ${ids.join(',')}`
  );
}

/**
 * Reuse same-client employee when create payload is the configured test pair.
 * @returns {Promise<{ employee: object } | { conflict: string } | null>}
 */
async function tryReuseOnboardingTestIdentity({ payload, clientId }) {
  if (!payload || !isOnboardingTestIdentity(payload.mobile, payload.email)) return null;

  const existing = await fetchEmployeeByMobileOrEmail(payload.mobile, payload.email);
  if (!existing) return null;
  if (!isOnboardingTestIdentity(existing.mobile, existing.email)) return null;

  const name = String(payload.name ?? '').trim();
  const movingClient =
    String(existing.client_id ?? '') !== String(clientId ?? '') && Boolean(clientId);

  // Park tester in AVAILABLE with job fields cleared — required by
  // employees_stage_job_fields_consistency (previous bug left role fields set).
  const updates = {
    ...buildEngagementClearFields(),
    client_id: clientId || existing.client_id,
    onboarding_status: 'AVAILABLE',
    aadhaar_number: null,
  };
  if (name) updates.name = name;

  const { data, error } = await supabaseAdmin
    .from('employees')
    .update(updates)
    .eq('id', existing.id)
    .select()
    .maybeSingle();
  if (error) throw error;
  const employee = data ?? { ...existing, ...updates };

  const now = new Date().toISOString();
  const { error: formResetErr } = await supabaseAdmin
    .from('job_app_form')
    .update({
      ...buildReinitiateFormResetPayload(now),
      client_id: employee.client_id,
      name: employee.name,
      mobile: employee.mobile,
      email: employee.email ?? null,
    })
    .eq('employee_id', employee.id);
  if (formResetErr) throw formResetErr;

  console.log(
    movingClient
      ? `[employees] Moved + reset onboarding test identity employee ${employee.id} → client ${clientId}`
      : `[employees] Reused + reset onboarding test identity employee ${employee.id}`
  );
  return { employee };
}

function buildReinitiateFormResetPayload(nowIso) {
  return {
    email: null,
    email_verified: false,
    pd_secondary_mobile: null,
    pd_secondary_mobile_verified: false,
    aadhaar_number: null,
    aadhaar_verified: false,
    aad_last4: null,
    aad_otp_session_id: null,
    aad_otp_transaction_id: null,
    aad_otp_requested_at: null,
    aad_profile_photo: null,
    aad_name: null,
    aad_care_of: null,
    aad_dob: null,
    aad_gender: null,
    aad_address: null,
    aad_state: null,
    aad_district: null,
    aad_pincode: null,
    pd_alternate_number: null,
    pd_city: null,
    pd_age: null,
    pd_marital_status: null,
    pd_driving_license: null,
    pd_driving_license_url: null,
    pd_emergency_contact_name: null,
    pd_emergency_contact_relation: null,
    pd_current_address_same_as_aadhaar: null,
    pd_current_address: null,
    qual_highest_qualification: null,
    qual_highest_qualification_doc_url: null,
    qual_education_certificate_url: null,
    qual_additional_certificates_url: [],
    kyc_aadhar_front_url: null,
    kyc_aadhar_back_url: null,
    kyc_pan_number: null,
    kyc_pan_verified: false,
    kyc_pan_card_url: null,
    kyc_account_holder_name: null,
    kyc_account_number: null,
    kyc_ifsc_code: null,
    kyc_bank_ifsc_details: null,
    kyc_bank_verified: false,
    kyc_bank_branch_confirmed: false,
    kyc_bank_passbook_url: null,
    bp_passport_photo_url: null,
    bp_esic_number: null,
    bp_pf_uan_number: null,
    bp_pf_uan_face_auth_screenshot_url: null,
    bp_police_verification_url: null,
    bp_nominee_name: null,
    bp_nominee_relation: null,
    bp_nominee_mobile: null,
    submission_status: null,
    submission_attempt_count: 1,
    review_status: null,
    editable_fields: [],
    review_reason: null,
    reviewed_by: null,
    reviewed_at: null,
    payroll_review_status: null,
    payroll_review_reason: null,
    payroll_reviewed_by: null,
    payroll_reviewed_at: null,
    ...clearedKycMismatchFields(),
    updated_at: nowIso,
  };
}

/** Soft-reopen form for rehire: keep KYC/personal data, clear review/submit workflow only. */
function buildRehireFormReopenPayload(nowIso) {
  return {
    submission_status: null,
    submission_attempt_count: 1,
    review_status: null,
    editable_fields: [],
    review_reason: null,
    reviewed_by: null,
    reviewed_at: null,
    payroll_review_status: null,
    payroll_review_reason: null,
    payroll_reviewed_by: null,
    payroll_reviewed_at: null,
    updated_at: nowIso,
  };
}

function buildEngagementClearFields() {
  return {
    designation: null,
    date_of_joining: null,
    pay_type: null,
    ctc_type: null,
    ctc_value: null,
    state: null,
    zone: null,
    region: null,
    emp_code: null,
    onboarding_initiated: false,
    joining_status: null,
    joining_actual_date: null,
    joining_status_change_count: 0,
    joining_status_set_at: null,
    joining_status_set_by: null,
    joining_status_updated_at: null,
    joining_status_updated_by: null,
    doj_extend_unlock: false,
    doj_extend_max_date: null,
    doj_extend_unlock_expires_at: null,
    joining_status_unlock: false,
    joining_status_unlock_expires_at: null,
    payroll_pf_uan_number: null,
    payroll_esic_number: null,
    payroll_numbers_updated_at: null,
    payroll_numbers_updated_by: null,
  };
}

async function employeeHasActiveAssignment(employeeId) {
  const id = String(employeeId ?? '').trim();
  if (!id) return false;
  const { data, error } = await supabaseAdmin
    .from('employee_project_assignments')
    .select('id')
    .eq('employee_id', id)
    .eq('assignment_status', 'ACTIVE')
    .limit(1);
  if (error) throw error;
  return (data ?? []).length > 0;
}

async function fetchEmployeeByMobileOrEmail(mobile, email) {
  const normalizedMobile = String(mobile ?? '').trim();
  const normalizedEmail = normalizeEmployeeEmail(email);
  if (normalizedMobile) {
    const { data, error } = await supabaseAdmin
      .from('employees')
      .select('id, name, mobile, email, client_id, onboarding_status, aadhaar_number, reference_id')
      .eq('mobile', normalizedMobile)
      .maybeSingle();
    if (error) throw error;
    if (data) return data;
  }
  if (normalizedEmail) {
    const { data, error } = await supabaseAdmin
      .from('employees')
      .select('id, name, mobile, email, client_id, onboarding_status, aadhaar_number, reference_id')
      .eq('email', normalizedEmail)
      .maybeSingle();
    if (error) throw error;
    if (data) return data;
  }
  return null;
}

async function buildRehireCandidateSummary(employeeRow) {
  if (!employeeRow?.id) return null;
  const { data: form, error: formErr } = await supabaseAdmin
    .from('job_app_form')
    .select('aadhaar_number, kyc_pan_number, kyc_aadhar_front_url, kyc_pan_card_url')
    .eq('employee_id', employeeRow.id)
    .maybeSingle();
  if (formErr) throw formErr;
  const hasKyc = Boolean(
    form?.aadhaar_number ||
      form?.kyc_pan_number ||
      form?.kyc_aadhar_front_url ||
      form?.kyc_pan_card_url ||
      employeeRow.aadhaar_number
  );
  return {
    id: employeeRow.id,
    name: employeeRow.name ?? null,
    mobile: employeeRow.mobile ?? null,
    email: employeeRow.email ?? null,
    reference_id: employeeRow.reference_id ?? null,
    last_client_id: employeeRow.client_id ?? null,
    onboarding_status: employeeRow.onboarding_status ?? null,
    has_kyc: hasKyc,
  };
}

async function findRehireCandidateByContacts({ mobile, email }) {
  const row = await fetchEmployeeByMobileOrEmail(mobile, email);
  if (!row) return null;
  if (String(row.onboarding_status ?? '').trim().toUpperCase() !== 'EXITED') return null;
  if (await employeeHasActiveAssignment(row.id)) return null;
  return buildRehireCandidateSummary(row);
}

async function ensureActiveAssignmentHistory(rows) {
  const normalized = (rows ?? [])
    .map((row) => ({
      employee_id: String(row?.id ?? '').trim(),
      client_id: String(row?.client_id ?? '').trim(),
    }))
    .filter((row) => row.employee_id && row.client_id);
  if (normalized.length === 0) return;

  const employeeIds = normalized.map((row) => row.employee_id);
  const { data: existing, error: existingErr } = await supabaseAdmin
    .from('employee_project_assignments')
    .select('employee_id, client_id, assignment_status')
    .in('employee_id', employeeIds)
    .eq('assignment_status', 'ACTIVE');
  if (existingErr) throw existingErr;

  const activeByEmployee = new Map();
  for (const row of existing ?? []) {
    activeByEmployee.set(String(row.employee_id), String(row.client_id));
  }

  const toInsert = normalized
    .filter((row) => !activeByEmployee.has(row.employee_id))
    .map((row) => ({
      employee_id: row.employee_id,
      client_id: row.client_id,
      assignment_status: 'ACTIVE',
    }));
  if (toInsert.length === 0) return;

  const { error: insErr } = await supabaseAdmin
    .from('employee_project_assignments')
    .insert(toInsert);
  if (insErr) throw insErr;
}

function hasProvidedReviewValue(v) {
  if (v === null || v === undefined) return false;
  if (typeof v === 'string') return v.trim().length > 0;
  if (Array.isArray(v)) return v.some((x) => typeof x === 'string' && x.trim());
  return true;
}

function normalizeJoiningDate(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const d = new Date(`${s}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return null;
  return s;
}

/**
 * First set (no status): always allowed.
 * Later changes: only when Super Admin unlock is still valid.
 */
function validateJoiningTransition(currentStatus, { unlockValid = false } = {}) {
  const curr = String(currentStatus ?? '').trim().toUpperCase();
  if (!curr) return { ok: true };
  if (unlockValid) return { ok: true };
  return {
    ok: false,
    message:
      'Joining status is locked after the first set. Request Super Admin approval to change it.',
  };
}

async function nextPayrollReviewCycle(jobAppFormId) {
  const { data: rows, error } = await supabaseAdmin
    .from('job_app_form_payroll_reviews')
    .select('cycle_no')
    .eq('job_app_form_id', jobAppFormId)
    .order('cycle_no', { ascending: false })
    .limit(1);
  if (error) throw error;
  const max = rows?.[0]?.cycle_no;
  return Number(max ?? 0) + 1;
}

function normalizeEmployeeEmail(raw) {
  return String(raw ?? '').trim().toLowerCase();
}

function uniqueContactConflictMessage(error) {
  if (!error || error.code !== '23505') return null;
  const msg = String(error.message ?? error.details ?? '').toLowerCase();
  if (msg.includes('employees_email_unique') || /\bemail\b/.test(msg)) {
    return 'email already exists';
  }
  if (msg.includes('employees_mobile_unique') || /\bmobile\b/.test(msg)) {
    return 'mobile already exists';
  }
  return null;
}

// Returns a Set of mobile values that already exist in the employees table
// for the given mobile list. Used to skip duplicates during batch inserts.
async function fetchExistingMobiles(mobiles) {
  if (!mobiles.length) return new Set();
  const { data, error } = await supabaseAdmin
    .from('employees')
    .select('mobile')
    .in('mobile', mobiles);
  if (error) throw error;
  return new Set(data.map(r => r.mobile));
}

// Returns a Set of lowercased emails that already exist in the employees table.
async function fetchExistingEmails(emails) {
  const normalized = [...new Set((emails || []).map(normalizeEmployeeEmail).filter(Boolean))];
  if (!normalized.length) return new Set();
  const { data, error } = await supabaseAdmin
    .from('employees')
    .select('email')
    .in('email', normalized);
  if (error) throw error;
  return new Set((data ?? []).map((r) => normalizeEmployeeEmail(r.email)).filter(Boolean));
}

/**
 * Drop rows whose mobile or email already exists in the DB or earlier in this list.
 */
function rejectDuplicateContacts(validated, { existingMobiles, existingEmails, errorKey, sourceKey, scopeLabel }) {
  const seenMobiles = new Set();
  const seenEmails = new Set();
  const toInsert = [];
  const errors = [];

  for (const v of validated) {
    const mobile = v.payload.mobile;
    const email = v.payload.email;
    const rowErrors = [];

    if (existingMobiles.has(mobile)) {
      rowErrors.push(`mobile "${mobile}" already exists`);
    } else if (seenMobiles.has(mobile)) {
      rowErrors.push(`mobile "${mobile}" is duplicated in this ${scopeLabel}`);
    }

    if (existingEmails.has(email)) {
      rowErrors.push(`email "${email}" already exists`);
    } else if (seenEmails.has(email)) {
      rowErrors.push(`email "${email}" is duplicated in this ${scopeLabel}`);
    }

    if (rowErrors.length) {
      errors.push({ [errorKey]: v[sourceKey], errors: rowErrors });
      continue;
    }

    seenMobiles.add(mobile);
    seenEmails.add(email);
    toInsert.push(v.payload);
  }

  return { toInsert, errors };
}

async function fetchExistingEmpCodes(codes) {
  const cleaned = (codes ?? []).map((c) => String(c ?? '').trim()).filter(Boolean);
  if (!cleaned.length) return new Set();
  const { data, error } = await supabaseAdmin
    .from('employees')
    .select('emp_code')
    .in('emp_code', cleaned);
  if (error) throw error;
  return new Set((data ?? []).map((r) => r.emp_code).filter(Boolean));
}

const REFERENCE_ID_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function buildReferenceIdToken() {
  const now = new Date();
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  const d = String(now.getUTCDate()).padStart(2, '0');
  let suffix = '';
  for (let i = 0; i < 6; i += 1) {
    suffix += REFERENCE_ID_ALPHABET[Math.floor(Math.random() * REFERENCE_ID_ALPHABET.length)];
  }
  return `APP-${y}${m}${d}-${suffix}`;
}

async function allocateReferenceIds(count) {
  const needed = Math.max(0, Number(count) || 0);
  if (needed === 0) return [];

  const allocated = [];
  const seen = new Set();
  let guard = 0;
  while (allocated.length < needed && guard < needed * 20 + 50) {
    guard += 1;
    const candidate = buildReferenceIdToken();
    if (seen.has(candidate)) continue;
    seen.add(candidate);
    allocated.push(candidate);
  }
  if (allocated.length < needed) {
    throw new Error('Could not allocate unique reference ids');
  }

  const { data, error } = await supabaseAdmin
    .from('employees')
    .select('reference_id')
    .in('reference_id', allocated);
  if (error) throw error;
  const existing = new Set((data ?? []).map((r) => r.reference_id).filter(Boolean));
  if (existing.size === 0) return allocated;

  const fresh = allocated.filter((id) => !existing.has(id));
  if (fresh.length === needed) return fresh;
  const more = await allocateReferenceIds(needed - fresh.length);
  return [...fresh, ...more];
}

function requiresEmpCodeForJoiningStatus(status) {
  const s = String(status ?? '').trim().toUpperCase();
  return s === 'JOINED' || s === 'JOINED_OTHER_DATE';
}

function normalizeEmpCode(raw) {
  return String(raw ?? '').trim();
}

async function assertEmpCodeAvailable(empCode, { excludeEmployeeId = null } = {}) {
  const code = normalizeEmpCode(empCode);
  if (!code) return { ok: false, error: 'emp_code is required for Joined status.' };
  let query = supabaseAdmin.from('employees').select('id').eq('emp_code', code).limit(1);
  if (excludeEmployeeId) query = query.neq('id', excludeEmployeeId);
  const { data, error } = await query;
  if (error) throw error;
  if ((data ?? []).length > 0) {
    return { ok: false, error: `emp_code "${code}" already exists`, status: 409 };
  }
  return { ok: true, empCode: code };
}

function validateEmployeeRow(raw, designationSet) {
  const errors = [];
  const name = String(raw.name ?? '').trim();
  const mobile = String(raw.mobile ?? '').trim();
  const email = normalizeEmployeeEmail(raw.email);
  const designation = String(raw.designation ?? '').trim();
  const doj = String(raw.date_of_joining ?? '').trim();
  const ctcType = String(raw.ctc_type ?? '').trim().toUpperCase();
  const ctcValueRaw = raw.ctc_value;

  if (!name) errors.push('name required');
  if (!mobile) errors.push('mobile required');
  if (!email) errors.push('email required');
  if (designation && !designationSet.has(designation.toLowerCase())) {
    errors.push(`designation "${designation}" is not defined on this client`);
  }
  if (doj && Number.isNaN(Date.parse(doj))) errors.push('date_of_joining must be a valid date');

  const hasCtcType = ctcType.length > 0;
  const hasCtcValue = String(ctcValueRaw ?? '').trim().length > 0;
  if (hasCtcType && !['MONTHLY', 'ANNUAL'].includes(ctcType)) {
    errors.push('ctc_type must be MONTHLY or ANNUAL');
  }
  if (hasCtcType !== hasCtcValue) {
    errors.push('ctc_type and ctc_value must be provided together');
  }

  let ctcValue = null;
  if (hasCtcValue) {
    ctcValue = Number(ctcValueRaw);
    if (!Number.isFinite(ctcValue) || ctcValue < 0) {
      errors.push('ctc_value must be a non-negative number');
    }
  }

  if (errors.length) return { errors };
  return {
    row: {
      name,
      mobile,
      email,
      emp_code: null,
      designation: designation || null,
      date_of_joining: doj || null,
      ctc_type: hasCtcType ? ctcType : null,
      ctc_value: ctcValue
    }
  };
}

function excelDateToISO(value) {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === 'number' && Number.isFinite(value)) {
    const d = parseExcelDate(value);
    if (!Number.isNaN(d.getTime())) return d.toISOString().slice(0, 10);
  }
  return String(value ?? '').trim();
}

async function rowsFromSpreadsheet(buffer, isCsv) {
  if (isCsv) {
    const { data, errors } = Papa.parse(buffer.toString('utf8'), {
      header: true,
      skipEmptyLines: 'greedy',
      transformHeader: (h) => normalizeHeaderKey(String(h ?? ''))
    });
    const fatal = errors.find((e) => e.type === 'Quotes' || e.type === 'FieldMismatch');
    if (fatal) throw new Error(`CSV parse error: ${fatal.message}`);
    return (data || []).map((row) => {
      const out = {};
      for (const [k, v] of Object.entries(row)) {
        if (!k) continue;
        out[k] = v ?? '';
      }
      return out;
    });
  }

  const matrix = await readXlsxFile(buffer);
  if (!matrix.length) return [];
  const headers = matrix[0].map((c) => normalizeHeaderKey(String(c ?? '')));
  return matrix.slice(1).map((row) => {
    const out = {};
    for (let i = 0; i < headers.length; i++) {
      const h = headers[i];
      if (!h) continue;
      out[h] = row[i] ?? '';
    }
    return out;
  });
}

function normalizeHeaderKey(k) {
  return String(k).toLowerCase().replace(/\s+/g, '_').replace(/[^a-z0-9_]/g, '');
}

router.get('/', async (req, res, next) => {
  try {
    const clientId = req.query.client_id;
    if (!clientId) return res.status(400).json({ error: 'client_id query param required' });

    const owned = await fetchOwnedClient(req, clientId);
    if (!owned) return res.status(403).json({ error: 'Not authorized for this client' });

    const { data, error } = await supabaseAdmin
      .from('employees')
      .select('*')
      .eq('client_id', clientId)
      .neq('onboarding_status', 'EXITED')
      .order('created_at', { ascending: false });
    if (error) throw error;
    const rows = data ?? [];
    const employeeIds = rows.map((r) => r.id);
    let formMap = new Map();
    let pmUserNameById = new Map();
    let reviewerRoleById = new Map();
    if (employeeIds.length > 0) {
      const { data: forms, error: formErr } = await supabaseAdmin
        .from('job_app_form')
        .select('employee_id, aad_name, aad_gender, pd_city, submission_status, review_status, review_reason, reviewed_at, payroll_review_status, payroll_review_reason, payroll_reviewed_at, reviewed_by, payroll_reviewed_by, bp_pf_uan_number, bp_esic_number, kyc_pan_verified, kyc_bank_verified, kyc_pan_verification_status, kyc_bank_verification_status')
        .in('employee_id', employeeIds);
      if (formErr) throw formErr;
      formMap = new Map((forms ?? []).map((f) => [f.employee_id, f]));
      const reviewedByIds = Array.from(
        new Set(
          (forms ?? [])
            .flatMap((f) => [f.reviewed_by, f.payroll_reviewed_by])
            .filter((id) => typeof id === 'string' && id)
        )
      );
      if (reviewedByIds.length > 0) {
        const { data: pmUsers, error: pmUsersErr } = await supabaseAdmin
          .from('users')
          .select('id, name, role')
          .in('id', reviewedByIds);
        if (pmUsersErr) throw pmUsersErr;
        pmUserNameById = new Map((pmUsers ?? []).map((u) => [u.id, u.name ?? null]));
        reviewerRoleById = new Map((pmUsers ?? []).map((u) => [u.id, u.role ?? null]));
      }
    }
    const out = rows.map((r) => {
      const f = formMap.get(r.id);
      return {
        ...r,
        form_submission_status: f?.submission_status ?? null,
        form_review_status: f?.review_status ?? null,
        form_review_reason: f?.review_reason ?? null,
        form_reviewed_at: f?.reviewed_at ?? null,
        form_reviewed_by: f?.reviewed_by ?? null,
        form_payroll_review_status: f?.payroll_review_status ?? null,
        form_payroll_review_reason: f?.payroll_review_reason ?? null,
        form_payroll_reviewed_at: f?.payroll_reviewed_at ?? null,
        form_payroll_reviewed_by: f?.payroll_reviewed_by ?? null,
        form_pm_approver_name: f?.reviewed_by ? pmUserNameById.get(f.reviewed_by) ?? null : null,
        form_superadmin_dual_approved: isSuperAdminDualApprovedForm(f, reviewerRoleById),
        form_bp_pf_uan_number: f?.bp_pf_uan_number ?? null,
        form_bp_esic_number: f?.bp_esic_number ?? null,
        // 'pan' | 'bank' with a name mismatch still awaiting PM manual verification
        form_kyc_unverified: f ? kycUnverifiedDocs(f) : [],
        // How PAN / bank were verified: 'API' | 'PM' | 'UNVERIFIED' | null
        form_kyc_verification: {
          pan: f ? kycVerificationType(f, 'pan') : null,
          bank: f ? kycVerificationType(f, 'bank') : null
        }
      };
    });

    if (employeeIds.length > 0) {
      // Offer letter status per employee (PM / PL tables). Best-effort so the list never breaks.
      try {
        const { data: clientRow, error: clientRowErr } = await supabaseAdmin
          .from('clients')
          .select('*')
          .eq('id', clientId)
          .maybeSingle();
        if (clientRowErr) throw clientRowErr;
        const summaries = await summarizeOfferLetters({
          employees: rows,
          formsByEmployeeId: formMap,
          client: clientRow
        });
        for (const row of out) row.offer_letter = summaries.get(row.id) ?? null;
      } catch (offerErr) {
        console.warn('[employees] offer_letter enrich skipped:', offerErr?.message || offerErr);
        for (const row of out) row.offer_letter = null;
      }
    }

    if (employeeIds.length > 0) {
      try {
        const { data: pendingReqs, error: pendingErr } = await supabaseAdmin
          .from('doj_extend_requests')
          .select('id, employee_id, status, reason, created_at')
          .in('employee_id', employeeIds)
          .eq('status', 'PENDING');
        if (pendingErr) throw pendingErr;
        const pendingByEmployee = new Map((pendingReqs ?? []).map((r) => [r.employee_id, r]));
        for (const row of out) {
          const pending = pendingByEmployee.get(row.id);
          row.doj_extend_request_pending = Boolean(pending);
          row.doj_extend_request_id = pending?.id ?? null;
          row.doj_extend_request_reason = pending?.reason ?? null;
        }
      } catch (pendingLoadErr) {
        console.warn('[employees] doj_extend_requests enrich skipped:', pendingLoadErr?.message || pendingLoadErr);
        for (const row of out) {
          row.doj_extend_request_pending = false;
          row.doj_extend_request_id = null;
          row.doj_extend_request_reason = null;
        }
      }

      try {
        const { data: pendingStatusReqs, error: pendingStatusErr } = await supabaseAdmin
          .from('joining_status_change_requests')
          .select('id, employee_id, status, reason, created_at')
          .in('employee_id', employeeIds)
          .eq('status', 'PENDING');
        if (pendingStatusErr) throw pendingStatusErr;
        const pendingStatusByEmployee = new Map(
          (pendingStatusReqs ?? []).map((r) => [r.employee_id, r])
        );
        for (const row of out) {
          const pending = pendingStatusByEmployee.get(row.id);
          row.joining_status_change_request_pending = Boolean(pending);
          row.joining_status_change_request_id = pending?.id ?? null;
          row.joining_status_change_request_reason = pending?.reason ?? null;
        }
      } catch (pendingStatusLoadErr) {
        console.warn(
          '[employees] joining_status_change_requests enrich skipped:',
          pendingStatusLoadErr?.message || pendingStatusLoadErr
        );
        for (const row of out) {
          row.joining_status_change_request_pending = false;
          row.joining_status_change_request_id = null;
          row.joining_status_change_request_reason = null;
        }
      }

      try {
        const { data: pendingSalaryReqs, error: pendingSalaryErr } = await supabaseAdmin
          .from('employee_salary_change_requests')
          .select(
            'id, employee_id, reason, created_at, to_pay_type, to_ctc_type, to_ctc_value'
          )
          .in('employee_id', employeeIds)
          .eq('status', 'PENDING');
        if (pendingSalaryErr) throw pendingSalaryErr;
        const pendingSalaryByEmployee = new Map(
          (pendingSalaryReqs ?? []).map((r) => [r.employee_id, r])
        );
        for (const row of out) {
          const pending = pendingSalaryByEmployee.get(row.id);
          row.salary_change_request_pending = Boolean(pending);
          row.salary_change_request_id = pending?.id ?? null;
          row.salary_change_request_reason = pending?.reason ?? null;
          row.salary_change_to_pay_type = pending?.to_pay_type ?? null;
          row.salary_change_to_ctc_type = pending?.to_ctc_type ?? null;
          row.salary_change_to_ctc_value = pending?.to_ctc_value ?? null;
          row.salary_change_requested_at = pending?.created_at ?? null;
        }
      } catch (pendingSalaryLoadErr) {
        console.warn(
          '[employees] employee_salary_change_requests enrich skipped:',
          pendingSalaryLoadErr?.message || pendingSalaryLoadErr
        );
        for (const row of out) {
          Object.assign(row, emptySalaryChangeFlags());
        }
      }

      // Lazy-expire unused unlocks so list reflects locked state.
      for (const row of out) {
        if (row.doj_extend_unlock) {
          const check = await ensureDojUnlockValid(row);
          if (check.expired) {
            Object.assign(row, DOJ_UNLOCK_CLEAR);
          }
        }
        if (row.joining_status_unlock) {
          const check = await ensureJoiningStatusUnlockValid(row);
          if (check.expired) {
            Object.assign(row, JOINING_STATUS_UNLOCK_CLEAR);
          }
        }
      }
    } else {
      for (const row of out) {
        row.doj_extend_request_pending = false;
        row.doj_extend_request_id = null;
        row.doj_extend_request_reason = null;
        row.joining_status_change_request_pending = false;
        row.joining_status_change_request_id = null;
        row.joining_status_change_request_reason = null;
        Object.assign(row, emptySalaryChangeFlags());
      }
    }

    res.json(out);
  } catch (err) {
    next(err);
  }
});

router.get('/salary-change-requests', async (req, res, next) => {
  try {
    const clientId = String(req.query.client_id ?? '').trim();
    if (!clientId) return res.status(400).json({ error: 'client_id query param required' });
    const owned = await fetchOwnedClient(req, clientId);
    if (!owned) return res.status(403).json({ error: 'Not authorized for this client' });

    const statusFilter = String(req.query.status ?? 'PENDING').trim().toUpperCase();
    const allowedStatus = new Set(['PENDING', 'APPROVED', 'REJECTED', 'CANCELED']);
    if (!allowedStatus.has(statusFilter)) {
      return res.status(400).json({ error: 'status must be PENDING, APPROVED, REJECTED, or CANCELED' });
    }

    const { data: requests, error } = await supabaseAdmin
      .from('employee_salary_change_requests')
      .select(
        'id, employee_id, client_id, requested_by, from_pay_type, from_ctc_type, from_ctc_value, to_pay_type, to_ctc_type, to_ctc_value, reason, document_name, document_mime, status, reviewed_by, reviewed_at, review_note, created_at, updated_at'
      )
      .eq('client_id', clientId)
      .eq('status', statusFilter)
      .order('created_at', { ascending: false });
    if (error) throw error;

    const rows = requests ?? [];
    const employeeIds = [...new Set(rows.map((r) => r.employee_id).filter(Boolean))];
    const userIds = [
      ...new Set(rows.flatMap((r) => [r.requested_by, r.reviewed_by]).filter(Boolean))
    ];

    let employeeById = new Map();
    if (employeeIds.length > 0) {
      const { data: employees, error: empErr } = await supabaseAdmin
        .from('employees')
        .select('id, name, emp_code, reference_id, designation, pay_type, ctc_type, ctc_value')
        .in('id', employeeIds);
      if (empErr) throw empErr;
      employeeById = new Map((employees ?? []).map((e) => [e.id, e]));
    }

    let userById = new Map();
    if (userIds.length > 0) {
      const { data: users, error: userErr } = await supabaseAdmin
        .from('users')
        .select('id, name')
        .in('id', userIds);
      if (userErr) throw userErr;
      userById = new Map((users ?? []).map((u) => [u.id, u.name ?? null]));
    }

    res.json(
      rows.map((row) => {
        const employee = employeeById.get(row.employee_id);
        return {
          ...row,
          employee_name: employee?.name ?? null,
          employee_emp_code: employee?.emp_code ?? null,
          employee_reference_id: employee?.reference_id ?? null,
          employee_designation: employee?.designation ?? null,
          current_pay_type: employee?.pay_type ?? row.from_pay_type,
          current_ctc_type: employee?.ctc_type ?? row.from_ctc_type,
          current_ctc_value: employee?.ctc_value ?? row.from_ctc_value,
          requested_by_name: userById.get(row.requested_by) ?? null,
          reviewed_by_name: row.reviewed_by ? userById.get(row.reviewed_by) ?? null : null
        };
      })
    );
  } catch (err) {
    next(err);
  }
});

router.get('/salary-change-requests/:requestId/document', async (req, res, next) => {
  try {
    const requestId = String(req.params.requestId ?? '').trim();
    const { data: row, error } = await supabaseAdmin
      .from('employee_salary_change_requests')
      .select('id, client_id, document_path, document_name, document_mime')
      .eq('id', requestId)
      .maybeSingle();
    if (error) throw error;
    if (!row) return res.status(404).json({ error: 'Salary change request not found' });

    const owned = await fetchOwnedClient(req, row.client_id);
    if (!owned) return res.status(403).json({ error: 'Not authorized for this request' });

    const { data: signed, error: signErr } = await supabaseAdmin.storage
      .from(SALARY_CHANGE_BUCKET)
      .createSignedUrl(row.document_path, SALARY_CHANGE_SIGNED_URL_SECONDS);
    if (signErr) throw signErr;
    if (!signed?.signedUrl) {
      return res.status(500).json({ error: 'Could not create document link' });
    }

    res.json({
      url: signed.signedUrl,
      document_name: row.document_name,
      document_mime: row.document_mime
    });
  } catch (err) {
    next(err);
  }
});

router.post('/salary-change-requests/:requestId/review', async (req, res, next) => {
  try {
    const requestId = String(req.params.requestId ?? '').trim();
    const decision = String(req.body?.decision_status ?? '').trim().toUpperCase();
    const reviewNote = String(req.body?.review_note ?? '').trim();
    if (!['APPROVED', 'REJECTED'].includes(decision)) {
      return res.status(400).json({ error: 'decision_status must be APPROVED or REJECTED' });
    }
    if (decision === 'REJECTED' && !reviewNote) {
      return res.status(400).json({ error: 'review_note is required when rejecting' });
    }

    const { data: row, error: rowErr } = await supabaseAdmin
      .from('employee_salary_change_requests')
      .select('*')
      .eq('id', requestId)
      .maybeSingle();
    if (rowErr) throw rowErr;
    if (!row) return res.status(404).json({ error: 'Salary change request not found' });
    if (row.status !== 'PENDING') {
      return res.status(400).json({ error: 'Only pending salary change requests can be reviewed' });
    }

    const ownedPl = await fetchPayrollLeadOwnedClient(req, row.client_id);
    if (!ownedPl) return res.status(403).json({ error: 'Not authorized for this client' });
    if (!(await canReviewClientAsLead({ id: req.user.id, role: req.user.role }, row.client_id))) {
      return res.status(403).json({ error: NOT_ALLOCATED_ERROR });
    }

    const now = new Date().toISOString();
    if (decision === 'APPROVED') {
      const { data: employee, error: empErr } = await supabaseAdmin
        .from('employees')
        .select('id, client_id, name, designation, pay_type, ctc_type, ctc_value, state, zone')
        .eq('id', row.employee_id)
        .maybeSingle();
      if (empErr) throw empErr;
      if (!employee) return res.status(404).json({ error: 'Employee not found' });

      const salaryFields = {
        pay_type: row.to_pay_type,
        ctc_type: row.to_ctc_type,
        ctc_value: Number(row.to_ctc_value)
      };
      const minErr = await assertSalaryMeetsWageMinimumForEmployee(employee, salaryFields);
      if (minErr) return res.status(400).json({ error: minErr, details: [minErr] });

      const { error: empUpdateErr } = await supabaseAdmin
        .from('employees')
        .update(salaryFields)
        .eq('id', employee.id);
      if (empUpdateErr) throw empUpdateErr;
    }

    const { data: updated, error: updErr } = await supabaseAdmin
      .from('employee_salary_change_requests')
      .update({
        status: decision,
        reviewed_by: req.user.id,
        reviewed_at: now,
        review_note: reviewNote || null,
        updated_at: now
      })
      .eq('id', requestId)
      .eq('status', 'PENDING')
      .select('*')
      .maybeSingle();
    if (updErr) throw updErr;
    if (!updated) {
      return res.status(409).json({ error: 'Salary change request was already reviewed' });
    }

    await logOrgActivityFromReq(req, {
      action: decision === 'APPROVED' ? 'SALARY_CHANGE_APPROVED' : 'SALARY_CHANGE_REJECTED',
      entityType: 'employee',
      entityId: row.employee_id,
      clientId: row.client_id,
      summary:
        decision === 'APPROVED'
          ? `Approved salary change to ${describeSalary(row.to_pay_type, row.to_ctc_type, row.to_ctc_value)}`
          : `Rejected salary change request (${reviewNote})`,
      metadata: {
        request_id: requestId,
        from_pay_type: row.from_pay_type,
        from_ctc_type: row.from_ctc_type,
        from_ctc_value: row.from_ctc_value,
        to_pay_type: row.to_pay_type,
        to_ctc_type: row.to_ctc_type,
        to_ctc_value: row.to_ctc_value,
        review_note: reviewNote || null
      }
    });

    res.json(updated);
  } catch (err) {
    next(err);
  }
});

router.post('/salary-change-requests/:requestId/cancel', async (req, res, next) => {
  try {
    const requestId = String(req.params.requestId ?? '').trim();
    const { data: row, error: rowErr } = await supabaseAdmin
      .from('employee_salary_change_requests')
      .select('id, client_id, employee_id, requested_by, status, to_pay_type, to_ctc_type, to_ctc_value')
      .eq('id', requestId)
      .maybeSingle();
    if (rowErr) throw rowErr;
    if (!row) return res.status(404).json({ error: 'Salary change request not found' });
    if (row.status !== 'PENDING') {
      return res.status(400).json({ error: 'Only pending salary change requests can be canceled' });
    }

    const owned = await fetchOwnedClient(req, row.client_id);
    if (!owned) return res.status(403).json({ error: 'Not authorized for this request' });
    // A Payroll Lead who is not allocated here may only cancel a request they raised themselves.
    if (
      req.user.role === 'PAYROLL_LEAD' &&
      row.requested_by !== req.user.id &&
      !(await canReviewClientAsLead({ id: req.user.id, role: req.user.role }, row.client_id))
    ) {
      return res.status(403).json({ error: NOT_ALLOCATED_ERROR });
    }

    const now = new Date().toISOString();
    const { data: updated, error: updErr } = await supabaseAdmin
      .from('employee_salary_change_requests')
      .update({
        status: 'CANCELED',
        reviewed_by: req.user.id,
        reviewed_at: now,
        review_note: 'Canceled by requester',
        updated_at: now
      })
      .eq('id', requestId)
      .eq('status', 'PENDING')
      .select('*')
      .maybeSingle();
    if (updErr) throw updErr;
    if (!updated) {
      return res.status(409).json({ error: 'Salary change request was already reviewed' });
    }

    await logOrgActivityFromReq(req, {
      action: 'SALARY_CHANGE_REQUESTED',
      entityType: 'employee',
      entityId: row.employee_id,
      clientId: row.client_id,
      summary: `Canceled salary change request for ${describeSalary(row.to_pay_type, row.to_ctc_type, row.to_ctc_value)}`,
      metadata: { request_id: requestId, canceled: true }
    });

    res.json(updated);
  } catch (err) {
    next(err);
  }
});

router.put('/:id/salary', async (req, res, next) => {
  try {
    const employeeId = req.params.id;
    const { data: row, error: rowErr } = await supabaseAdmin
      .from('employees')
      .select('id, client_id, name, designation, pay_type, ctc_type, ctc_value, state, zone, onboarding_status')
      .eq('id', employeeId)
      .maybeSingle();
    if (rowErr) throw rowErr;
    if (!row) return res.status(404).json({ error: 'Employee not found' });

    const owned = await fetchOwnedClient(req, row.client_id);
    if (!owned) return res.status(403).json({ error: 'Not authorized for this employee' });
    if (!hasExistingPayFields(row)) {
      return res.status(400).json({ error: 'Set role details before editing salary' });
    }

    const reviewStatus = await fetchJobAppReviewStatus(employeeId);
    const isSuperAdminDirect = req.user.role === 'SUPER_ADMIN';
    if (isPmApprovedReviewStatus(reviewStatus) && !isSuperAdminDirect) {
      return res.status(400).json({
        error: 'Salary changes after PM approval require a Payroll Lead request with a supporting attachment'
      });
    }

    const validation = validateSalaryFields(req.body || {});
    if (validation.errors) {
      return res.status(400).json({ error: 'Validation failed', details: validation.errors });
    }
    if (!salaryFieldsChanged(row, validation.salaryFields)) {
      return res.status(400).json({ error: 'New salary must differ from the current salary' });
    }

    const minErr = await assertSalaryMeetsWageMinimumForEmployee(row, validation.salaryFields);
    if (minErr) return res.status(400).json({ error: minErr, details: [minErr] });

    const { data: updated, error } = await supabaseAdmin
      .from('employees')
      .update(validation.salaryFields)
      .eq('id', employeeId)
      .select('*')
      .maybeSingle();
    if (error) throw error;

    await logOrgActivityFromReq(req, {
      action: 'SALARY_UPDATED',
      entityType: 'employee',
      entityId: employeeId,
      clientId: row.client_id,
      summary: `Updated salary for ${updated?.name || row.name || employeeId} to ${describeSalary(
        validation.salaryFields.pay_type,
        validation.salaryFields.ctc_type,
        validation.salaryFields.ctc_value
      )}`,
      metadata: {
        from_pay_type: row.pay_type,
        from_ctc_type: row.ctc_type,
        from_ctc_value: row.ctc_value,
        to_pay_type: validation.salaryFields.pay_type,
        to_ctc_type: validation.salaryFields.ctc_type,
        to_ctc_value: validation.salaryFields.ctc_value,
        direct_by_super_admin: isSuperAdminDirect
      }
    });

    res.json(updated);
  } catch (err) {
    next(err);
  }
});

router.post('/:id/salary-change-request', salaryAttachmentUpload, async (req, res, next) => {
  try {
    const employeeId = req.params.id;
    const { data: row, error: rowErr } = await supabaseAdmin
      .from('employees')
      .select('id, client_id, name, designation, pay_type, ctc_type, ctc_value, state, zone')
      .eq('id', employeeId)
      .maybeSingle();
    if (rowErr) throw rowErr;
    if (!row) return res.status(404).json({ error: 'Employee not found' });

    const owned = await fetchOwnedClient(req, row.client_id);
    if (!owned) return res.status(403).json({ error: 'Not authorized for this employee' });
    if (!hasExistingPayFields(row)) {
      return res.status(400).json({ error: 'Set role details before requesting a salary change' });
    }

    const reviewStatus = await fetchJobAppReviewStatus(employeeId);
    if (!isPmApprovedReviewStatus(reviewStatus)) {
      return res.status(400).json({
        error: 'Salary can be edited directly until the application is PM approved'
      });
    }

    const { data: existingPending, error: pendingErr } = await supabaseAdmin
      .from('employee_salary_change_requests')
      .select('id')
      .eq('employee_id', employeeId)
      .eq('status', 'PENDING')
      .maybeSingle();
    if (pendingErr) throw pendingErr;
    if (existingPending) {
      return res.status(409).json({ error: 'A salary change request is already pending for this employee' });
    }

    const validation = validateSalaryFields(req.body || {});
    if (validation.errors) {
      return res.status(400).json({ error: 'Validation failed', details: validation.errors });
    }
    if (!salaryFieldsChanged(row, validation.salaryFields)) {
      return res.status(400).json({ error: 'New salary must differ from the current salary' });
    }

    const minErr = await assertSalaryMeetsWageMinimumForEmployee(row, validation.salaryFields);
    if (minErr) return res.status(400).json({ error: minErr, details: [minErr] });

    const attachment = inspectSalaryAttachment(req.file);
    if (attachment.error) return res.status(400).json({ error: attachment.error });

    const reason = String(req.body?.reason ?? '').trim() || null;
    const requestId = randomUUID();
    const objectPath = `${row.client_id}/${employeeId}/${requestId}/${attachment.safeName}`;

    const { error: upErr } = await supabaseAdmin.storage
      .from(SALARY_CHANGE_BUCKET)
      .upload(objectPath, req.file.buffer, {
        contentType: attachment.mime,
        upsert: false
      });
    if (upErr) throw upErr;

    const { data: created, error: insertErr } = await supabaseAdmin
      .from('employee_salary_change_requests')
      .insert({
        id: requestId,
        employee_id: employeeId,
        client_id: row.client_id,
        requested_by: req.user.id,
        from_pay_type: row.pay_type,
        from_ctc_type: row.ctc_type,
        from_ctc_value: row.ctc_value,
        to_pay_type: validation.salaryFields.pay_type,
        to_ctc_type: validation.salaryFields.ctc_type,
        to_ctc_value: validation.salaryFields.ctc_value,
        reason,
        document_path: objectPath,
        document_name: attachment.originalName,
        document_mime: attachment.mime,
        status: 'PENDING'
      })
      .select('*')
      .maybeSingle();
    if (insertErr) {
      await supabaseAdmin.storage.from(SALARY_CHANGE_BUCKET).remove([objectPath]);
      throw insertErr;
    }

    await logOrgActivityFromReq(req, {
      action: 'SALARY_CHANGE_REQUESTED',
      entityType: 'employee',
      entityId: employeeId,
      clientId: row.client_id,
      summary: `Requested salary change for ${row.name || employeeId} to ${describeSalary(
        validation.salaryFields.pay_type,
        validation.salaryFields.ctc_type,
        validation.salaryFields.ctc_value
      )}`,
      metadata: {
        request_id: requestId,
        from_pay_type: row.pay_type,
        from_ctc_type: row.ctc_type,
        from_ctc_value: row.ctc_value,
        to_pay_type: validation.salaryFields.pay_type,
        to_ctc_type: validation.salaryFields.ctc_type,
        to_ctc_value: validation.salaryFields.ctc_value,
        document_name: attachment.originalName
      }
    });

    res.status(201).json(created);
  } catch (err) {
    next(err);
  }
});

router.post('/', async (req, res, next) => {
  try {
    const body = req.body || {};
    const clientId = body.client_id;
    const isBatch = Array.isArray(body.employees);
    const list = isBatch ? body.employees : [body];

    if (!clientId) return res.status(400).json({ error: 'client_id required' });

    const owned = await fetchOwnedClient(req, clientId);
    if (!owned) return res.status(403).json({ error: 'Not authorized for this client' });

    const designationSet = await fetchClientDesignations(clientId);

    const validated = [];
    const errors = [];
    list.forEach((raw, idx) => {
      const result = validateEmployeeRow(raw, designationSet);
      if (result.errors) {
        errors.push({ index: idx, errors: result.errors });
      } else {
        const normalizedRow = {
          ...result.row,
          designation: null,
          date_of_joining: null,
          pay_type: null,
          ctc_type: null,
          ctc_value: null,
          state: null,
          zone: null,
          region: null,
          emp_code: null
        };
        validated.push({
          source_index: idx,
          payload: {
            ...normalizedRow,
            client_id: clientId,
            created_by: req.user.id,
            onboarding_status: 'AVAILABLE'
          }
        });
      }
    });

    // Live test identity: reuse same-client row instead of duplicate errors.
    const reusedRows = [];
    const validatedForInsert = [];
    for (const v of validated) {
      const reuse = await tryReuseOnboardingTestIdentity({
        payload: v.payload,
        clientId,
      });
      if (reuse?.conflict) {
        errors.push({ index: v.source_index, errors: [reuse.conflict] });
        continue;
      }
      if (reuse?.employee) {
        reusedRows.push(reuse.employee);
        continue;
      }
      validatedForInsert.push(v);
    }

    // Skip rows whose mobile or email already exists in the DB or appears earlier
    // in this same batch. Each skipped row is reported in `errors`.
    const existingMobiles = await fetchExistingMobiles(validatedForInsert.map(v => v.payload.mobile));
    const existingEmails = await fetchExistingEmails(validatedForInsert.map(v => v.payload.email));
    const { toInsert, errors: duplicateErrors } = rejectDuplicateContacts(validatedForInsert, {
      existingMobiles,
      existingEmails,
      errorKey: 'index',
      sourceKey: 'source_index',
      scopeLabel: 'batch'
    });
    errors.push(...duplicateErrors);

    // Single-row request with a duplicate -> 409 for a clearer UX.
    // If the match is an exited (rehireable) employee, return REHIRE_CANDIDATE.
    if (!isBatch && toInsert.length === 0 && reusedRows.length === 0 && errors.length > 0) {
      const firstErr = errors[0].errors[0];
      if (/already exists/.test(firstErr)) {
        const candidatePayload = validated[0]?.payload;
        const rehireCandidate = await findRehireCandidateByContacts({
          mobile: candidatePayload?.mobile,
          email: candidatePayload?.email
        });
        if (rehireCandidate) {
          return res.status(409).json({
            error: 'This person already exists and can be rehired.',
            code: 'REHIRE_CANDIDATE',
            employee: rehireCandidate
          });
        }
        return res.status(409).json({ error: firstErr });
      }
      return res.status(400).json({ error: firstErr });
    }

    if (errors.length && toInsert.length === 0 && reusedRows.length === 0) {
      return res.status(400).json({ error: 'Validation failed', details: errors });
    }

    if (!isBatch && toInsert.length === 0 && reusedRows.length === 1 && errors.length === 0) {
      return res.status(200).json({
        inserted: 0,
        reused: 1,
        skipped: 0,
        errors: [],
        rows: reusedRows
      });
    }

    let inserted = [];
    if (toInsert.length) {
      const referenceIds = await allocateReferenceIds(toInsert.length);
      const rowsWithRef = toInsert.map((row, i) => ({
        ...row,
        reference_id: referenceIds[i],
        emp_code: null
      }));
      const { data, error } = await supabaseAdmin
        .from('employees')
        .insert(rowsWithRef)
        .select();
      if (error) {
        const conflict = uniqueContactConflictMessage(error);
        if (conflict) {
          if (!isBatch && toInsert.length === 1) {
            const row = toInsert[0];
            const rehireCandidate = await findRehireCandidateByContacts({
              mobile: row?.mobile,
              email: row?.email
            });
            if (rehireCandidate) {
              return res.status(409).json({
                error: 'This person already exists and can be rehired.',
                code: 'REHIRE_CANDIDATE',
                employee: rehireCandidate
              });
            }
          }
          return res.status(409).json({ error: conflict });
        }
        throw error;
      }
      inserted = data;
      await ensureActiveAssignmentHistory(inserted);
    }

    if (inserted.length) {
      const clientIdForLog = inserted[0]?.client_id ?? null;
      await logOrgActivityFromReq(req, {
        action: 'EMPLOYEE_CREATED',
        entityType: 'employee',
        entityId: inserted.length === 1 ? inserted[0].id : null,
        clientId: clientIdForLog,
        summary: `Created ${inserted.length} employee(s)`,
        metadata: { count: inserted.length, employee_ids: inserted.map((r) => r.id) }
      });
    }

    const rowsOut = [...inserted, ...reusedRows];
    res.status(errors.length ? 207 : 201).json({
      inserted: inserted.length,
      reused: reusedRows.length,
      skipped: errors.length,
      errors,
      rows: rowsOut
    });
  } catch (err) {
    next(err);
  }
});

router.post('/bulk-upload', upload.single('file'), async (req, res, next) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'file is required (.xlsx or .csv)' });
    const clientId = req.body.client_id;
    if (!clientId) return res.status(400).json({ error: 'client_id required' });

    const owned = await fetchOwnedClient(req, clientId);
    if (!owned) return res.status(403).json({ error: 'Not authorized for this client' });

    const originalName = (req.file.originalname || '').toLowerCase();
    const mime = (req.file.mimetype || '').toLowerCase();
    const isCsv = originalName.endsWith('.csv') || mime === 'text/csv' || mime === 'application/csv';
    const isXlsx = originalName.endsWith('.xlsx')
      || mime === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      || mime === 'application/vnd.ms-excel';
    if (!isCsv && !isXlsx) {
      return res.status(400).json({ error: 'Only .xlsx and .csv files are supported' });
    }

    let rowsRaw;
    try {
      rowsRaw = await rowsFromSpreadsheet(req.file.buffer, isCsv);
    } catch (parseErr) {
      return res.status(400).json({ error: parseErr.message || 'Could not read spreadsheet' });
    }
    if (!rowsRaw.length) return res.status(400).json({ error: 'Empty workbook' });

    const normalized = rowsRaw.map((row) => {
      const out = { ...row };
      if (out.date_of_joining !== undefined) {
        out.date_of_joining = excelDateToISO(out.date_of_joining);
      }
      return out;
    });

    const designationSet = await fetchClientDesignations(clientId);

    const validated = [];
    const errors = [];
    normalized.forEach((raw, idx) => {
      const result = validateEmployeeRow(raw, designationSet);
      if (result.errors) {
        errors.push({ row: idx + 2, errors: result.errors });
      } else {
        const normalizedRow = {
          ...result.row,
          designation: null,
          date_of_joining: null,
          pay_type: null,
          ctc_type: null,
          ctc_value: null,
          state: null,
          zone: null,
          region: null,
          emp_code: null
        };
        validated.push({
          source_row: idx + 2,
          payload: {
            ...normalizedRow,
            client_id: clientId,
            created_by: req.user.id,
            onboarding_status: 'AVAILABLE'
          }
        });
      }
    });

    const reusedRows = [];
    const validatedForInsert = [];
    for (const v of validated) {
      const reuse = await tryReuseOnboardingTestIdentity({
        payload: v.payload,
        clientId,
      });
      if (reuse?.conflict) {
        errors.push({ row: v.source_row, errors: [reuse.conflict] });
        continue;
      }
      if (reuse?.employee) {
        reusedRows.push(reuse.employee);
        continue;
      }
      validatedForInsert.push(v);
    }

    // Skip rows whose mobile or email already exists in the DB or appears earlier
    // in this same file. Reported in `errors` with the original spreadsheet row.
    const existingMobiles = await fetchExistingMobiles(validatedForInsert.map(v => v.payload.mobile));
    const existingEmails = await fetchExistingEmails(validatedForInsert.map(v => v.payload.email));
    const { toInsert, errors: duplicateErrors } = rejectDuplicateContacts(validatedForInsert, {
      existingMobiles,
      existingEmails,
      errorKey: 'row',
      sourceKey: 'source_row',
      scopeLabel: 'file'
    });
    errors.push(...duplicateErrors);

    let inserted = 0;
    if (toInsert.length) {
      const referenceIds = await allocateReferenceIds(toInsert.length);
      const rowsWithRef = toInsert.map((row, i) => ({
        ...row,
        reference_id: referenceIds[i],
        emp_code: null
      }));
      const { data, error } = await supabaseAdmin
        .from('employees')
        .insert(rowsWithRef)
        .select('id, client_id');
      if (error) {
        const conflict = uniqueContactConflictMessage(error);
        if (conflict) return res.status(409).json({ error: conflict });
        throw error;
      }
      await ensureActiveAssignmentHistory(data ?? []);
      inserted = toInsert.length;
    }

    res.json({
      inserted,
      reused: reusedRows.length,
      skipped: errors.length,
      errors
    });
  } catch (err) {
    next(err);
  }
});

router.post('/initiate-onboarding', async (req, res, next) => {
  try {
    const ids = Array.isArray(req.body?.employee_ids) ? req.body.employee_ids : [];
    if (ids.length === 0) return res.status(400).json({ error: 'employee_ids required (non-empty array)' });

    const { user, clientIds: ownedClientIds } = await listAccessibleClientIds(req.user.id);
    if (!user) return res.status(403).json({ error: 'User profile not found' });
    req.user.role = user.role;
    if (ownedClientIds.length === 0) {
      return res.status(403).json({ error: 'No clients accessible to you' });
    }

    const { data: candidates, error: fetchErr } = await supabaseAdmin
      .from('employees')
      .select('id, onboarding_status, client_id, name, email, mobile')
      .in('id', ids)
      .in('client_id', ownedClientIds);
    if (fetchErr) throw fetchErr;

    const testResetIds = [];
    const validIds = [];
    for (const row of candidates ?? []) {
      const status = String(row.onboarding_status ?? '').trim().toUpperCase();
      if (status === 'EXITED') continue;
      if (isOnboardingTestIdentity(row.mobile, row.email)) {
        testResetIds.push(row.id);
        validIds.push(row.id);
        continue;
      }
      if (row.onboarding_status === 'ROLE_ASSIGNED') {
        validIds.push(row.id);
      }
    }
    if (validIds.length === 0) {
      return res.status(400).json({ error: 'No ROLE_ASSIGNED employees selected' });
    }

    if (testResetIds.length) {
      await resetTestIdentityOnboarding(testResetIds);
    }

    const initiateClientId =
      (candidates ?? []).find((row) => validIds.includes(row.id))?.client_id ?? null;
    const { data: updated, error } = await supabaseAdmin
      .from('employees')
      .update({ onboarding_initiated: true, onboarding_status: 'FORM_SENT' })
      .in('id', validIds)
      .select('id, name, email, mobile, client_id');
    if (error) throw error;
    const updatedRows = updated ?? [];
    const delivery = await dispatchOnboardingFormNotifications(updatedRows, {
      sendKind: 'send',
      actorUserId: req.user?.id ?? null
    });

    if (updatedRows.length) {
      await logOrgActivityFromReq(req, {
        action: 'ONBOARDING_INITIATED',
        entityType: 'employee',
        entityId: updatedRows.length === 1 ? updatedRows[0].id : null,
        clientId: initiateClientId,
        summary: `Initiated onboarding for ${updatedRows.length} employee(s)`,
        metadata: {
          employee_ids: updatedRows.map((r) => r.id),
          test_identity_reset: testResetIds,
        }
      });
    }

    res.json({
      updated: updatedRows.length,
      employee_ids: updatedRows.map((r) => r.id),
      test_identity_reset: testResetIds.length,
      ...delivery
    });
  } catch (err) {
    next(err);
  }
});

/**
 * Resend onboarding email + WhatsApp for initiated employees (including already submitted).
 * Does not reset form data or change status (except live onboarding test identity).
 */
router.post('/resend-onboarding', async (req, res, next) => {
  try {
    const ids = Array.isArray(req.body?.employee_ids) ? req.body.employee_ids : [];
    if (ids.length === 0) return res.status(400).json({ error: 'employee_ids required (non-empty array)' });

    const { user, clientIds: ownedClientIds } = await listAccessibleClientIds(req.user.id);
    if (!user) return res.status(403).json({ error: 'User profile not found' });
    req.user.role = user.role;
    if (ownedClientIds.length === 0) {
      return res.status(403).json({ error: 'No clients accessible to you' });
    }

    const uniqueIds = Array.from(new Set(ids.map((x) => String(x ?? '').trim()).filter(Boolean)));
    if (uniqueIds.length === 0) {
      return res.status(400).json({ error: 'employee_ids required (non-empty array)' });
    }

    const { data: candidates, error: fetchErr } = await supabaseAdmin
      .from('employees')
      .select('id, name, email, mobile, client_id, onboarding_initiated, onboarding_status')
      .in('id', uniqueIds)
      .in('client_id', ownedClientIds);
    if (fetchErr) throw fetchErr;

    const testIdentityRows = (candidates ?? []).filter((row) => {
      const status = String(row.onboarding_status ?? '').trim().toUpperCase();
      return status !== 'EXITED' && isOnboardingTestIdentity(row.mobile, row.email);
    });

    const normalEligibleRows = (candidates ?? []).filter((row) => {
      const status = String(row.onboarding_status ?? '').trim().toUpperCase();
      if (status === 'EXITED') return false;
      if (isOnboardingTestIdentity(row.mobile, row.email)) return false;
      return (
        Boolean(row.onboarding_initiated) ||
        status === 'FORM_SENT'
      );
    });

    if (testIdentityRows.length) {
      await resetTestIdentityOnboarding(testIdentityRows.map((row) => row.id));
    }

    const eligibleById = new Map();
    for (const row of [...normalEligibleRows, ...testIdentityRows]) {
      eligibleById.set(String(row.id), row);
    }
    const eligibleRows = Array.from(eligibleById.values());

    if (eligibleRows.length === 0) {
      return res.status(400).json({
        error: 'No initiated employees selected.'
      });
    }

    const delivery = await dispatchOnboardingFormNotifications(eligibleRows, {
      sendKind: 'resend',
      actorUserId: req.user?.id ?? null
    });
    const resendClientId = eligibleRows[0]?.client_id ?? null;

    await logOrgActivityFromReq(req, {
      action: 'ONBOARDING_RESENT',
      entityType: 'employee',
      entityId: eligibleRows.length === 1 ? eligibleRows[0].id : null,
      clientId: resendClientId,
      summary: `Resent onboarding link for ${eligibleRows.length} employee(s)`,
      metadata: {
        employee_ids: eligibleRows.map((r) => r.id),
        test_identity_reset: testIdentityRows.map((r) => r.id),
      }
    });

    res.json({
      updated: eligibleRows.length,
      employee_ids: eligibleRows.map((r) => r.id),
      skipped_ineligible: uniqueIds.length - eligibleRows.length,
      test_identity_reset: testIdentityRows.length,
      ...delivery
    });
  } catch (err) {
    next(err);
  }
});

router.post('/reinitiate-rejected-onboarding', async (req, res, next) => {
  try {
    const clientId = String(req.body?.client_id ?? '').trim();
    const ids = Array.isArray(req.body?.employee_ids) ? req.body.employee_ids : [];
    if (!clientId) return res.status(400).json({ error: 'client_id is required.' });
    if (ids.length === 0) return res.status(400).json({ error: 'employee_ids required (non-empty array)' });

    const ownedPm = await fetchProgramManagerOwnedClient(req, clientId);
    if (!ownedPm) return res.status(403).json({ error: 'Not authorized for this client' });

    const uniqueIds = Array.from(new Set(ids.map((x) => String(x ?? '').trim()).filter(Boolean)));
    if (uniqueIds.length === 0) {
      return res.status(400).json({ error: 'employee_ids required (non-empty array)' });
    }

    const { data: employees, error: empErr } = await supabaseAdmin
      .from('employees')
      .select('id')
      .eq('client_id', clientId)
      .in('id', uniqueIds);
    if (empErr) throw empErr;

    const eligibleEmployeeIds = (employees ?? []).map((row) => row.id);
    if (eligibleEmployeeIds.length === 0) {
      return res.status(404).json({ error: 'No matching employees found for this client.' });
    }

    const { data: forms, error: formsErr } = await supabaseAdmin
      .from('job_app_form')
      .select('id, employee_id, review_status, payroll_review_status')
      .eq('client_id', clientId)
      .in('employee_id', eligibleEmployeeIds);
    if (formsErr) throw formsErr;

    const resettableForms = (forms ?? []).filter((row) => {
      const pmRejected = String(row.review_status ?? '').trim().toUpperCase() === 'REJECTED';
      const plRejected = String(row.payroll_review_status ?? '').trim().toUpperCase() === 'PAYROLL_REJECTED';
      return pmRejected || plRejected;
    });
    if (resettableForms.length === 0) {
      return res.status(400).json({
        error: 'Only PM Rejected or PL Rejected employees can be re-initiated.',
      });
    }

    const resettableFormIds = resettableForms.map((row) => row.id);
    const resettableEmployeeIds = resettableForms.map((row) => row.employee_id);
    const now = new Date().toISOString();

    const { error: resetFormErr } = await supabaseAdmin
      .from('job_app_form')
      .update(buildReinitiateFormResetPayload(now))
      .in('id', resettableFormIds);
    if (resetFormErr) throw resetFormErr;

    const { error: resetEmpErr } = await supabaseAdmin
      .from('employees')
      .update({
        onboarding_initiated: true,
        onboarding_status: 'FORM_SENT',
        aadhaar_number: null,
      })
      .in('id', resettableEmployeeIds);
    if (resetEmpErr) throw resetEmpErr;

    return res.json({
      updated: resettableEmployeeIds.length,
      employee_ids: resettableEmployeeIds,
      skipped: uniqueIds.length - resettableEmployeeIds.length,
    });
  } catch (err) {
    next(err);
  }
});

router.post('/:id/transfer-project', async (req, res, next) => {
  try {
    const employeeId = String(req.params.id ?? '').trim();
    const sourceClientId = String(req.body?.client_id ?? '').trim();
    const targetClientId = String(req.body?.target_client_id ?? '').trim();
    const transferReason = String(req.body?.reason ?? '').trim() || 'TRANSFERRED';

    if (!employeeId) return res.status(400).json({ error: 'employee id is required.' });
    if (!sourceClientId) return res.status(400).json({ error: 'client_id is required.' });
    if (!targetClientId) return res.status(400).json({ error: 'target_client_id is required.' });
    if (sourceClientId === targetClientId) {
      return res.status(400).json({ error: 'Target project must be different from current project.' });
    }

    const ownedSource = await fetchProgramManagerOwnedClient(req, sourceClientId);
    if (!ownedSource) return res.status(403).json({ error: 'Not authorized for source client.' });
    const ownedTarget = await fetchProgramManagerOwnedClient(req, targetClientId);
    if (!ownedTarget) return res.status(403).json({ error: 'Not authorized for target client.' });

    const { data: employeeRow, error: employeeErr } = await supabaseAdmin
      .from('employees')
      .select('id, client_id, name, mobile, emp_code')
      .eq('id', employeeId)
      .maybeSingle();
    if (employeeErr) throw employeeErr;
    if (!employeeRow || String(employeeRow.client_id ?? '') !== sourceClientId) {
      return res.status(404).json({ error: 'Employee not found in source project.' });
    }

    const now = new Date().toISOString();
    await ensureActiveAssignmentHistory([{ id: employeeRow.id, client_id: sourceClientId }]);

    const { data: activeAssignRows, error: activeAssignErr } = await supabaseAdmin
      .from('employee_project_assignments')
      .select('id, client_id')
      .eq('employee_id', employeeId)
      .eq('assignment_status', 'ACTIVE')
      .limit(1);
    if (activeAssignErr) throw activeAssignErr;
    const activeAssignment = (activeAssignRows ?? [])[0] ?? null;
    if (!activeAssignment || String(activeAssignment.client_id ?? '') !== sourceClientId) {
      return res.status(400).json({ error: 'Employee does not have an active assignment in the selected source project.' });
    }

    const { error: closeAssignErr } = await supabaseAdmin
      .from('employee_project_assignments')
      .update({
        assignment_status: 'INACTIVE',
        left_at: now,
        left_reason: transferReason,
        transferred_by: req.user.id,
        // The transfer clears employees.emp_code; keep the Employee ID they had here.
        emp_code: employeeRow.emp_code ?? null,
        updated_at: now,
      })
      .eq('id', activeAssignment.id);
    if (closeAssignErr) throw closeAssignErr;

    const { error: createAssignErr } = await supabaseAdmin
      .from('employee_project_assignments')
      .upsert({
        employee_id: employeeId,
        client_id: targetClientId,
        assignment_status: 'ACTIVE',
        assigned_at: now,
        left_at: null,
        left_reason: null,
        transferred_by: req.user.id,
        updated_at: now,
      }, { onConflict: 'employee_id,client_id' });
    if (createAssignErr) throw createAssignErr;

    const { data: updatedEmployee, error: employeeUpdateErr } = await supabaseAdmin
      .from('employees')
      .update({
        client_id: targetClientId,
        designation: null,
        date_of_joining: null,
        pay_type: null,
        ctc_type: null,
        ctc_value: null,
        state: null,
        emp_code: null,
        onboarding_initiated: false,
        onboarding_status: 'AVAILABLE',
        aadhaar_number: null,
        joining_status: null,
        joining_actual_date: null,
        joining_status_change_count: 0,
        joining_status_set_at: null,
        joining_status_set_by: null,
        joining_status_updated_at: null,
        joining_status_updated_by: null,
        doj_extend_unlock: false,
        doj_extend_max_date: null,
        doj_extend_unlock_expires_at: null,
        joining_status_unlock: false,
        joining_status_unlock_expires_at: null,
        payroll_pf_uan_number: null,
        payroll_esic_number: null,
        payroll_numbers_updated_at: null,
        payroll_numbers_updated_by: null,
      })
      .eq('id', employeeId)
      .select('*')
      .maybeSingle();
    if (employeeUpdateErr) throw employeeUpdateErr;

    const { data: formRow, error: formErr } = await supabaseAdmin
      .from('job_app_form')
      .select('id')
      .eq('employee_id', employeeId)
      .maybeSingle();
    if (formErr) throw formErr;
    if (formRow?.id) {
      const { error: resetFormErr } = await supabaseAdmin
        .from('job_app_form')
        .update({
          ...buildReinitiateFormResetPayload(now),
          client_id: targetClientId,
          name: String(employeeRow.name ?? '').trim() || null,
          mobile: String(employeeRow.mobile ?? '').trim() || null,
        })
        .eq('id', formRow.id);
      if (resetFormErr) throw resetFormErr;
    }

    await cancelPendingSalaryChangeRequests(employeeId, {
      reviewedBy: req.user.id,
      reviewNote: 'Canceled because the employee was transferred to another project'
    });

    return res.json({
      employee: updatedEmployee,
      transfer: {
        from_client_id: sourceClientId,
        to_client_id: targetClientId,
        transferred_at: now,
      },
    });
  } catch (err) {
    next(err);
  }
});

router.get('/rehire-lookup', async (req, res, next) => {
  try {
    const mobile = String(req.query.mobile ?? '').trim();
    const email = normalizeEmployeeEmail(req.query.email);
    if (!mobile && !email) {
      return res.status(400).json({ error: 'mobile or email query param required' });
    }

    const { user, clientIds: ownedClientIds } = await listAccessibleClientIds(req.user.id);
    if (!user) return res.status(403).json({ error: 'User profile not found' });
    req.user.role = user.role;
    if (ownedClientIds.length === 0) {
      return res.status(403).json({ error: 'No clients accessible to you' });
    }

    const candidate = await findRehireCandidateByContacts({ mobile, email });
    if (!candidate) {
      return res.json({ candidate: null });
    }
    return res.json({ candidate });
  } catch (err) {
    next(err);
  }
});

/**
 * Mark an employee Exited from a client: closes the active assignment, clears the engagement fields and
 * cancels pending salary changes. Used by the PM exit and the bulk LWD upload so both behave the same.
 * Exiting clears employees.emp_code (the attendance roster relies on that), so the Employee ID — and the
 * LWD when given — are kept on the closed assignment. Throws errors with .status (400 / 404).
 */
async function exitEmployeeFromClient({ employeeId, clientId: sourceClientId, reason: exitReason, actorUserId, lastWorkingDay = null }) {
  const fail = (status, message) => Object.assign(new Error(message), { status });
  const { data: employeeRow, error: employeeErr } = await supabaseAdmin
    .from('employees')
    .select('id, client_id, name, mobile, onboarding_status, emp_code')
    .eq('id', employeeId)
    .maybeSingle();
  if (employeeErr) throw employeeErr;
  if (!employeeRow || String(employeeRow.client_id ?? '') !== sourceClientId) {
    throw fail(404, 'Employee not found in this project.');
  }
  if (String(employeeRow.onboarding_status ?? '').trim().toUpperCase() === 'EXITED') {
    throw fail(400, 'Employee is already exited.');
  }

  const now = new Date().toISOString();
  await ensureActiveAssignmentHistory([{ id: employeeRow.id, client_id: sourceClientId }]);

  const { data: activeAssignRows, error: activeAssignErr } = await supabaseAdmin
    .from('employee_project_assignments')
    .select('id, client_id')
    .eq('employee_id', employeeId)
    .eq('assignment_status', 'ACTIVE')
    .limit(1);
  if (activeAssignErr) throw activeAssignErr;
  const activeAssignment = (activeAssignRows ?? [])[0] ?? null;
  if (!activeAssignment || String(activeAssignment.client_id ?? '') !== sourceClientId) {
    throw fail(400, 'Employee does not have an active assignment in the selected project.');
  }

  const { error: closeAssignErr } = await supabaseAdmin
    .from('employee_project_assignments')
    .update({
      assignment_status: 'INACTIVE',
      left_at: now,
      left_reason: exitReason,
      transferred_by: actorUserId,
      emp_code: employeeRow.emp_code ?? null,
      ...(lastWorkingDay ? { last_working_day: lastWorkingDay } : {}),
      updated_at: now,
    })
    .eq('id', activeAssignment.id);
  if (closeAssignErr) throw closeAssignErr;

  const { data: updatedEmployee, error: employeeUpdateErr } = await supabaseAdmin
    .from('employees')
    .update({
      ...buildEngagementClearFields(),
      onboarding_status: 'EXITED',
    })
    .eq('id', employeeId)
    .select('*')
    .maybeSingle();
  if (employeeUpdateErr) throw employeeUpdateErr;

  await cancelPendingSalaryChangeRequests(employeeId, {
    reviewedBy: actorUserId,
    reviewNote: 'Canceled because the employee exited the project'
  });

  return { employee: updatedEmployee, employeeName: employeeRow.name, exitedAt: now };
}

router.post('/:id/exit-project', async (req, res, next) => {
  try {
    const employeeId = String(req.params.id ?? '').trim();
    const sourceClientId = String(req.body?.client_id ?? '').trim();
    const exitReason = String(req.body?.reason ?? '').trim();

    if (!employeeId) return res.status(400).json({ error: 'employee id is required.' });
    if (!sourceClientId) return res.status(400).json({ error: 'client_id is required.' });
    if (!exitReason) return res.status(400).json({ error: 'reason is required.' });

    const ownedSource = await fetchProgramManagerOwnedClient(req, sourceClientId);
    if (!ownedSource) return res.status(403).json({ error: 'Not authorized for this client.' });

    let exited;
    try {
      exited = await exitEmployeeFromClient({
        employeeId,
        clientId: sourceClientId,
        reason: exitReason,
        actorUserId: req.user.id
      });
    } catch (err) {
      if (err.status) return res.status(err.status).json({ error: err.message });
      throw err;
    }
    const { employee: updatedEmployee, employeeName, exitedAt: now } = exited;

    await logOrgActivityFromReq(req, {
      action: 'EMPLOYEE_EXITED',
      entityType: 'employee',
      entityId: employeeId,
      clientId: sourceClientId,
      summary: `Marked ${employeeName || 'employee'} as exited`,
      metadata: { reason: exitReason }
    });

    return res.json({
      employee: updatedEmployee,
      exit: {
        client_id: sourceClientId,
        exited_at: now,
        reason: exitReason,
      },
    });
  } catch (err) {
    next(err);
  }
});

router.post('/:id/rehire', async (req, res, next) => {
  try {
    const employeeId = String(req.params.id ?? '').trim();
    const targetClientId = String(req.body?.target_client_id ?? req.body?.client_id ?? '').trim();
    const nextName = String(req.body?.name ?? '').trim();
    const nextEmailRaw = req.body?.email;
    const nextEmail =
      nextEmailRaw == null || String(nextEmailRaw).trim() === ''
        ? null
        : normalizeEmployeeEmail(nextEmailRaw);

    if (!employeeId) return res.status(400).json({ error: 'employee id is required.' });
    if (!targetClientId) return res.status(400).json({ error: 'target_client_id is required.' });

    const ownedTarget = await fetchProgramManagerOwnedClient(req, targetClientId);
    if (!ownedTarget) return res.status(403).json({ error: 'Not authorized for target client.' });

    const { data: employeeRow, error: employeeErr } = await supabaseAdmin
      .from('employees')
      .select('id, client_id, name, mobile, email, onboarding_status')
      .eq('id', employeeId)
      .maybeSingle();
    if (employeeErr) throw employeeErr;
    if (!employeeRow) return res.status(404).json({ error: 'Employee not found.' });

    if (String(employeeRow.onboarding_status ?? '').trim().toUpperCase() !== 'EXITED') {
      return res.status(400).json({ error: 'Only exited employees can be rehired.' });
    }
    if (await employeeHasActiveAssignment(employeeId)) {
      return res.status(400).json({
        error: 'Employee still has an active project assignment. Exit or transfer them first.'
      });
    }

    if (nextEmail && nextEmail !== normalizeEmployeeEmail(employeeRow.email)) {
      const { data: emailOwner, error: emailErr } = await supabaseAdmin
        .from('employees')
        .select('id')
        .eq('email', nextEmail)
        .neq('id', employeeId)
        .maybeSingle();
      if (emailErr) throw emailErr;
      if (emailOwner) {
        return res.status(409).json({ error: 'email already exists' });
      }
    }

    const now = new Date().toISOString();

    const { error: createAssignErr } = await supabaseAdmin
      .from('employee_project_assignments')
      .upsert({
        employee_id: employeeId,
        client_id: targetClientId,
        assignment_status: 'ACTIVE',
        assigned_at: now,
        left_at: null,
        left_reason: null,
        transferred_by: req.user.id,
        updated_at: now,
      }, { onConflict: 'employee_id,client_id' });
    if (createAssignErr) throw createAssignErr;

    const employeeUpdate = {
      ...buildEngagementClearFields(),
      client_id: targetClientId,
      onboarding_status: 'AVAILABLE',
    };
    const { data: verifiedForm, error: verifiedFormErr } = await supabaseAdmin
      .from('job_app_form')
      .select('aadhaar_verified, aad_name')
      .eq('employee_id', employeeId)
      .maybeSingle();
    if (verifiedFormErr) throw verifiedFormErr;
    const rehireName = planRehireName({
      currentName: employeeRow.name,
      typedName: nextName,
      form: verifiedForm,
    });
    if (rehireName) employeeUpdate.name = rehireName;
    if (nextEmail) employeeUpdate.email = nextEmail;

    const { data: updatedEmployee, error: employeeUpdateErr } = await supabaseAdmin
      .from('employees')
      .update(employeeUpdate)
      .eq('id', employeeId)
      .select('*')
      .maybeSingle();
    if (employeeUpdateErr) {
      const conflict = uniqueContactConflictMessage(employeeUpdateErr);
      if (conflict) return res.status(409).json({ error: conflict });
      throw employeeUpdateErr;
    }

    const { data: formRow, error: formErr } = await supabaseAdmin
      .from('job_app_form')
      .select('id')
      .eq('employee_id', employeeId)
      .maybeSingle();
    if (formErr) throw formErr;
    if (formRow?.id) {
      const formUpdate = {
        ...buildRehireFormReopenPayload(now),
        client_id: targetClientId,
        name: String(updatedEmployee?.name ?? employeeRow.name ?? '').trim() || null,
        mobile: String(updatedEmployee?.mobile ?? employeeRow.mobile ?? '').trim() || null,
      };
      if (nextEmail) formUpdate.email = nextEmail;
      const { error: reopenFormErr } = await supabaseAdmin
        .from('job_app_form')
        .update(formUpdate)
        .eq('id', formRow.id);
      if (reopenFormErr) throw reopenFormErr;
    }

    await logOrgActivityFromReq(req, {
      action: 'EMPLOYEE_REHIRED',
      entityType: 'employee',
      entityId: employeeId,
      clientId: targetClientId,
      summary: `Rehired ${updatedEmployee?.name || employeeRow.name || 'employee'}`,
      metadata: {
        from_client_id: employeeRow.client_id,
        to_client_id: targetClientId
      }
    });

    return res.json({
      employee: updatedEmployee,
      rehire: {
        from_client_id: employeeRow.client_id,
        to_client_id: targetClientId,
        rehired_at: now,
      },
    });
  } catch (err) {
    next(err);
  }
});

router.post('/role-details', async (req, res, next) => {
  try {
    const ids = Array.isArray(req.body?.employee_ids) ? req.body.employee_ids : [];
    if (ids.length === 0) return res.status(400).json({ error: 'employee_ids required (non-empty array)' });
    const { designation, date_of_joining, pay_type, ctc_type, ctc_value, state } = req.body || {};

    const { user, clientIds: ownedClientIds } = await listAccessibleClientIds(req.user.id);
    if (!user) return res.status(403).json({ error: 'User profile not found' });
    req.user.role = user.role;
    if (ownedClientIds.length === 0) {
      return res.status(403).json({ error: 'No clients accessible to you' });
    }

    const { data: candidates, error: empErr } = await supabaseAdmin
      .from('employees')
      .select('id, client_id, onboarding_status')
      .in('id', ids)
      .in('client_id', ownedClientIds);
    if (empErr) throw empErr;
    if (!candidates.length) {
      return res.status(404).json({ error: 'No matching employees found in your clients' });
    }
    const availableRows = candidates.filter((row) => row.onboarding_status === 'AVAILABLE');
    if (!availableRows.length) {
      return res.status(400).json({ error: 'Selected employees must be in AVAILABLE status' });
    }

    const clientId = availableRows[0].client_id;
    const sameClient = availableRows.every((row) => row.client_id === clientId);
    if (!sameClient) {
      return res.status(400).json({ error: 'Bulk role details require employees from the same client' });
    }

    const designationMap = await fetchClientDesignationMap(clientId);
    const wageSettings = await fetchClientWageSettings(clientId);
    let validation = validateRoleDetails(
      { designation, date_of_joining, pay_type, ctc_type, ctc_value, state, region: req.body?.region },
      designationMap,
      { zoneDependency: wageSettings.zoneDependency }
    );
    if (validation.errors) {
      return res.status(400).json({ error: 'Validation failed', details: validation.errors });
    }
    validation = await resolveRoleDetailsZone(validation);
    if (validation.errors) {
      return res.status(400).json({ error: 'Validation failed', details: validation.errors });
    }

    const minErr = await assertCtcMeetsWageMinimum(
      validation.roleDetails,
      validation.skill_level,
      { cushionType: wageSettings.cushionType, cushionValue: wageSettings.cushionValue }
    );
    if (minErr) {
      return res.status(400).json({ error: minErr, details: [minErr] });
    }

    const { data: updated, error } = await supabaseAdmin
      .from('employees')
      .update({ ...validation.roleDetails, onboarding_status: 'ROLE_ASSIGNED' })
      .in('id', availableRows.map((row) => row.id))
      .select('id');
    if (error) throw error;

    await logOrgActivityFromReq(req, {
      action: 'ROLE_DETAILS_SET',
      entityType: 'employee',
      entityId: updated.length === 1 ? updated[0].id : null,
      clientId,
      summary: `Set role details for ${updated.length} employee(s)`,
      metadata: {
        employee_ids: updated.map((r) => r.id),
        designation: validation.roleDetails.designation,
        state: validation.roleDetails.state,
        region: validation.roleDetails.region,
        zone: validation.roleDetails.zone,
        skill_level: validation.skill_level,
        pay_type: validation.roleDetails.pay_type
      }
    });

    res.json({ updated: updated.length, employee_ids: updated.map((r) => r.id) });
  } catch (err) {
    next(err);
  }
});

router.post('/joining-status/bulk', async (req, res, next) => {
  try {
    const clientId = String(req.body?.client_id ?? '').trim();
    const ids = Array.isArray(req.body?.employee_ids) ? req.body.employee_ids : [];
    const joiningStatus = String(req.body?.joining_status ?? '').trim().toUpperCase();
    const joiningDate = normalizeJoiningDate(req.body?.joining_actual_date);

    if (!clientId) return res.status(400).json({ error: 'client_id is required.' });
    if (ids.length === 0) return res.status(400).json({ error: 'employee_ids required (non-empty array)' });
    if (!JOINING_STATUSES.has(joiningStatus)) {
      return res.status(400).json({
        error: 'joining_status must be JOINED, NOT_JOINED, JOINED_OTHER_DATE, or JOINED_ABSCONDED.'
      });
    }
    if (joiningStatus === 'JOINED_OTHER_DATE' && !joiningDate) {
      return res.status(400).json({ error: 'joining_actual_date is required for JOINED_OTHER_DATE (YYYY-MM-DD).' });
    }
    if (requiresEmpCodeForJoiningStatus(joiningStatus)) {
      return res.status(400).json({
        error: 'Bulk update is not allowed for Joined statuses. Set joining status and Emp Code per employee.'
      });
    }

    const ownedPm = await fetchProgramManagerOwnedClient(req, clientId);
    if (!ownedPm) return res.status(403).json({ error: 'Not authorized for this client' });
    const isSuperAdminDirect = req.user.role === 'SUPER_ADMIN';

    const { data: employees, error: empErr } = await supabaseAdmin
      .from('employees')
      .select(
        'id, client_id, joining_status, joining_status_change_count, joining_status_unlock, joining_status_unlock_expires_at, emp_code'
      )
      .in('id', ids)
      .eq('client_id', clientId);
    if (empErr) throw empErr;
    if (!employees?.length) {
      return res.status(404).json({ error: 'No matching employees found for this client' });
    }

    const employeeIds = employees.map((e) => e.id);
    const { data: forms, error: formsErr } = await supabaseAdmin
      .from('job_app_form')
      .select('employee_id, review_status, payroll_review_status')
      .in('employee_id', employeeIds);
    if (formsErr) throw formsErr;
    const formByEmployeeId = new Map((forms ?? []).map((f) => [f.employee_id, f]));

    const failed = [];
    const updatedIds = [];
    const now = new Date().toISOString();

    for (const row of employees) {
      const form = formByEmployeeId.get(row.id);
      if (!form || form.review_status !== 'APPROVED' || form.payroll_review_status !== 'PAYROLL_APPROVED') {
        failed.push({
          employee_id: row.id,
          error: 'Joining status can only be updated for employees approved by Payroll Lead.'
        });
        continue;
      }

      const currentCount = Number(row.joining_status_change_count ?? 0);
      const currentStatus = String(row.joining_status ?? '').trim().toUpperCase();
      if (!isSuperAdminDirect && (currentCount > 0 || currentStatus)) {
        failed.push({
          employee_id: row.id,
          error: 'Bulk joining status is allowed only for first-time status setting.'
        });
        continue;
      }
      if (isSuperAdminDirect && currentStatus && joiningStatus === currentStatus) {
        failed.push({
          employee_id: row.id,
          error: 'New joining status must be different from the current status.'
        });
        continue;
      }

      const transition = validateJoiningTransition(row.joining_status, {
        unlockValid: isSuperAdminDirect
      });
      if (!transition.ok) {
        failed.push({ employee_id: row.id, error: transition.message });
        continue;
      }

      const nextCount = currentCount + 1;
      const payload = {
        joining_status: joiningStatus,
        joining_actual_date: joiningStatus === 'JOINED_OTHER_DATE' ? joiningDate : null,
        joining_status_change_count: nextCount,
        joining_status_updated_at: now,
        joining_status_updated_by: req.user.id
      };
      if (isSuperAdminDirect && currentStatus) {
        Object.assign(payload, JOINING_STATUS_UNLOCK_CLEAR);
      }
      if (currentCount === 0) {
        payload.joining_status_set_at = now;
        payload.joining_status_set_by = req.user.id;
      }

      const { error: upErr } = await supabaseAdmin
        .from('employees')
        .update(payload)
        .eq('id', row.id)
        .eq('client_id', clientId);
      if (upErr) {
        failed.push({ employee_id: row.id, error: upErr.message || 'Could not update joining status.' });
        continue;
      }
      updatedIds.push(row.id);
    }

    return res.json({
      updated: updatedIds.length,
      employee_ids: updatedIds,
      failed
    });
  } catch (err) {
    next(err);
  }
});

// POST /api/employees/:id/employee-id { client_id, emp_code }
// Program Manager may add Employee ID once, after PM approval. Later edits stay on Joined / bulk update.
router.post('/:id/employee-id', async (req, res, next) => {
  try {
    const employeeId = req.params.id;
    const clientId = String(req.body?.client_id ?? '').trim();
    const empCode = normalizeEmployeeId(req.body?.emp_code);
    if (!clientId) return res.status(400).json({ error: 'client_id is required.' });
    const formatError = employeeIdError(empCode);
    if (formatError) return res.status(400).json({ error: formatError });

    const ownedPm = await fetchProgramManagerOwnedClient(req, clientId);
    if (!ownedPm) return res.status(403).json({ error: 'Not authorized for this client' });
    if (req.user.role !== 'PROGRAM_MANAGER') {
      return res.status(403).json({ error: 'Only the Program Manager can add Employee ID here.' });
    }

    const { data: row, error: empErr } = await supabaseAdmin
      .from('employees')
      .select('id, client_id, name, emp_code')
      .eq('id', employeeId)
      .eq('client_id', clientId)
      .maybeSingle();
    if (empErr) throw empErr;
    if (!row) return res.status(404).json({ error: 'Employee not found for this client' });

    const { data: form, error: formErr } = await supabaseAdmin
      .from('job_app_form')
      .select('review_status')
      .eq('employee_id', employeeId)
      .maybeSingle();
    if (formErr) throw formErr;
    if (!canPmAddEmployeeId({
      role: req.user.role,
      reviewStatus: form?.review_status,
      empCode: row.emp_code
    })) {
      if (normalizeEmployeeId(row.emp_code)) {
        return res.status(400).json({ error: 'Employee ID is already set and cannot be changed here.' });
      }
      return res.status(400).json({ error: 'Employee ID can be added only after PM approval.' });
    }

    const availability = await assertEmpCodeAvailable(empCode, { excludeEmployeeId: row.id });
    if (!availability.ok) {
      return res.status(availability.status || 400).json({ error: availability.error });
    }

    const { data: updated, error: upErr } = await supabaseAdmin
      .from('employees')
      .update({ emp_code: availability.empCode, updated_at: new Date().toISOString() })
      .eq('id', row.id)
      .eq('client_id', clientId)
      .select('id, name, emp_code')
      .maybeSingle();
    if (upErr) {
      if (String(upErr.message ?? '').toLowerCase().includes('emp_code') || upErr.code === '23505') {
        return res.status(409).json({ error: `emp_code "${availability.empCode}" already exists` });
      }
      throw upErr;
    }
    if (!updated) {
      return res.status(409).json({ error: 'Employee ID is already set and cannot be changed here.' });
    }

    await logOrgActivityFromReq(req, {
      action: 'EMPLOYEE_ID_UPDATED',
      entityType: 'employee',
      entityId: row.id,
      clientId,
      summary: `Employee ID of ${updated.name || row.name || 'employee'} set to ${updated.emp_code}`,
      metadata: { from: null, to: updated.emp_code }
    });

    return res.json({ employee: updated });
  } catch (err) {
    next(err);
  }
});

router.post('/:id/joining-status', async (req, res, next) => {
  try {
    const employeeId = req.params.id;
    const clientId = String(req.body?.client_id ?? '').trim();
    const joiningStatus = String(req.body?.joining_status ?? '').trim().toUpperCase();
    const joiningDate = normalizeJoiningDate(req.body?.joining_actual_date);
    const empCodeInput = normalizeEmpCode(req.body?.emp_code);

    if (!clientId) return res.status(400).json({ error: 'client_id is required.' });
    if (!JOINING_STATUSES.has(joiningStatus)) {
      return res.status(400).json({
        error: 'joining_status must be JOINED, NOT_JOINED, JOINED_OTHER_DATE, or JOINED_ABSCONDED.'
      });
    }
    if (joiningStatus === 'JOINED_OTHER_DATE' && !joiningDate) {
      return res.status(400).json({ error: 'joining_actual_date is required for JOINED_OTHER_DATE (YYYY-MM-DD).' });
    }

    const ownedPm = await fetchProgramManagerOwnedClient(req, clientId);
    if (!ownedPm) return res.status(403).json({ error: 'Not authorized for this client' });
    const isSuperAdminDirect = req.user.role === 'SUPER_ADMIN';

    const { data: row, error: empErr } = await supabaseAdmin
      .from('employees')
      .select(
        'id, client_id, name, joining_status, joining_status_change_count, joining_status_unlock, joining_status_unlock_expires_at, emp_code'
      )
      .eq('id', employeeId)
      .eq('client_id', clientId)
      .maybeSingle();
    if (empErr) throw empErr;
    if (!row) return res.status(404).json({ error: 'Employee not found for this client' });

    const { data: form, error: formErr } = await supabaseAdmin
      .from('job_app_form')
      .select('review_status, payroll_review_status')
      .eq('employee_id', employeeId)
      .maybeSingle();
    if (formErr) throw formErr;
    if (!form || form.review_status !== 'APPROVED' || form.payroll_review_status !== 'PAYROLL_APPROVED') {
      return res.status(400).json({
        error: 'Joining status can only be updated for employees approved by Payroll Lead.'
      });
    }

    const unlockCheck = await ensureJoiningStatusUnlockValid(row);
    const unlockValid = isSuperAdminDirect || unlockCheck.valid;
    const currentStatus = String(row.joining_status ?? '').trim().toUpperCase();
    if (currentStatus && joiningStatus === currentStatus) {
      return res.status(400).json({ error: 'New joining status must be different from the current status.' });
    }

    const transition = validateJoiningTransition(row.joining_status, { unlockValid });
    if (!transition.ok) {
      return res.status(400).json({ error: transition.message });
    }
    if (!isSuperAdminDirect && unlockCheck.expired && currentStatus) {
      return res.status(400).json({
        error: 'Joining status unlock expired. Request Super Admin approval again.',
      });
    }

    let empCodeToSet = null;
    if (requiresEmpCodeForJoiningStatus(joiningStatus)) {
      const existingCode = normalizeEmpCode(row.emp_code);
      const codeToCheck = empCodeInput || existingCode;
      const availability = await assertEmpCodeAvailable(codeToCheck, { excludeEmployeeId: row.id });
      if (!availability.ok) {
        return res.status(availability.status || 400).json({ error: availability.error });
      }
      empCodeToSet = availability.empCode;
    }

    const currentCount = Number(row.joining_status_change_count ?? 0);
    const nextCount = currentCount + 1;
    const now = new Date().toISOString();
    const payload = {
      joining_status: joiningStatus,
      joining_actual_date: joiningStatus === 'JOINED_OTHER_DATE' ? joiningDate : null,
      joining_status_change_count: nextCount,
      joining_status_updated_at: now,
      joining_status_updated_by: req.user.id,
    };
    if (unlockValid) {
      Object.assign(payload, JOINING_STATUS_UNLOCK_CLEAR);
    }
    if (empCodeToSet) {
      payload.emp_code = empCodeToSet;
    }
    if (currentCount === 0) {
      payload.joining_status_set_at = now;
      payload.joining_status_set_by = req.user.id;
    }

    let updateQuery = supabaseAdmin
      .from('employees')
      .update(payload)
      .eq('id', row.id)
      .eq('client_id', clientId);
    // PM unlock path requires the unlock flag still set; Super Admin can write without it.
    if (unlockValid && !isSuperAdminDirect) {
      updateQuery = updateQuery.eq('joining_status_unlock', true);
    }

    const { data: updated, error: upErr } = await updateQuery.select('*').maybeSingle();
    if (upErr) {
      if (String(upErr.message ?? '').toLowerCase().includes('emp_code') || upErr.code === '23505') {
        return res.status(409).json({ error: `emp_code "${empCodeToSet}" already exists` });
      }
      throw upErr;
    }
    if (!updated) {
      return res.status(409).json({
        error: unlockValid && !isSuperAdminDirect
          ? 'Could not update joining status (unlock may have expired).'
          : 'Could not update joining status.',
      });
    }

    await logOrgActivityFromReq(req, {
      action: 'JOINING_STATUS_UPDATED',
      entityType: 'employee',
      entityId: row.id,
      clientId,
      summary: `Joining status set to ${joiningStatus} for employee ${updated?.name || row.id}`,
      metadata: {
        joining_status: joiningStatus,
        via_unlock: unlockValid && !isSuperAdminDirect,
        direct_by_super_admin: isSuperAdminDirect
      }
    });

    return res.json({ employee: updated });
  } catch (err) {
    next(err);
  }
});

router.post('/joining-status-change-request/bulk', async (req, res, next) => {
  try {
    const clientId = String(req.body?.client_id ?? '').trim();
    const ids = Array.isArray(req.body?.employee_ids)
      ? [...new Set(req.body.employee_ids.map((id) => String(id ?? '').trim()).filter(Boolean))]
      : [];
    const reason = String(req.body?.reason ?? '').trim() || null;

    if (!clientId) return res.status(400).json({ error: 'client_id is required.' });
    if (ids.length === 0) return res.status(400).json({ error: 'employee_ids required (non-empty array)' });

    const ownedPm = await fetchProgramManagerOwnedClient(req, clientId);
    if (!ownedPm) return res.status(403).json({ error: 'Not authorized for this client' });

    const { data: employees, error: empErr } = await supabaseAdmin
      .from('employees')
      .select(
        'id, client_id, name, joining_status, joining_status_unlock, joining_status_unlock_expires_at'
      )
      .in('id', ids)
      .eq('client_id', clientId);
    if (empErr) throw empErr;
    if (!employees?.length) {
      return res.status(404).json({ error: 'No matching employees found for this client' });
    }

    const employeeIds = employees.map((e) => e.id);
    const [{ data: forms, error: formsErr }, { data: pendingReqs, error: pendingErr }] = await Promise.all([
      supabaseAdmin
        .from('job_app_form')
        .select('employee_id, review_status, payroll_review_status')
        .in('employee_id', employeeIds),
      supabaseAdmin
        .from('joining_status_change_requests')
        .select('id, employee_id')
        .in('employee_id', employeeIds)
        .eq('status', 'PENDING'),
    ]);
    if (formsErr) throw formsErr;
    if (pendingErr) throw pendingErr;

    const formByEmployeeId = new Map((forms ?? []).map((f) => [f.employee_id, f]));
    const pendingByEmployeeId = new Set((pendingReqs ?? []).map((r) => r.employee_id));

    const failed = [];
    const updatedIds = [];
    const now = new Date().toISOString();

    for (const row of employees) {
      const form = formByEmployeeId.get(row.id);
      if (!form || form.review_status !== 'APPROVED' || form.payroll_review_status !== 'PAYROLL_APPROVED') {
        failed.push({
          employee_id: row.id,
          error: 'Joining status change can only be requested for employees approved by Payroll Lead.',
        });
        continue;
      }
      if (!String(row.joining_status ?? '').trim()) {
        failed.push({
          employee_id: row.id,
          error: 'Joining status has not been set yet. Set it first without a request.',
        });
        continue;
      }

      const unlockCheck = await ensureJoiningStatusUnlockValid(row);
      if (unlockCheck.valid) {
        failed.push({
          employee_id: row.id,
          error: 'Joining status is already unlocked for this employee. Change it first.',
        });
        continue;
      }
      if (pendingByEmployeeId.has(row.id)) {
        failed.push({
          employee_id: row.id,
          error: 'A joining status change request is already pending for this employee.',
        });
        continue;
      }

      const { data: created, error: insErr } = await supabaseAdmin
        .from('joining_status_change_requests')
        .insert({
          employee_id: row.id,
          client_id: clientId,
          requested_by: req.user.id,
          reason,
          status: 'PENDING',
          created_at: now,
          updated_at: now,
        })
        .select('id')
        .maybeSingle();
      if (insErr) {
        failed.push({
          employee_id: row.id,
          error:
            insErr.code === '23505'
              ? 'A joining status change request is already pending for this employee.'
              : insErr.message || 'Could not create joining status change request.',
        });
        continue;
      }

      updatedIds.push(row.id);
      pendingByEmployeeId.add(row.id);

      await logOrgActivityFromReq(req, {
        action: 'JOINING_STATUS_CHANGE_REQUESTED',
        entityType: 'employee',
        entityId: row.id,
        clientId,
        summary: `Requested joining status change unlock for ${row.name || row.id}`,
        metadata: {
          request_id: created?.id,
          current_joining_status: row.joining_status,
          reason,
          bulk: true,
        },
      });
    }

    return res.json({
      updated: updatedIds.length,
      employee_ids: updatedIds,
      failed,
    });
  } catch (err) {
    next(err);
  }
});

router.post('/:id/joining-status-change-request', async (req, res, next) => {
  try {
    const employeeId = req.params.id;
    const clientId = String(req.body?.client_id ?? '').trim();
    const reason = String(req.body?.reason ?? '').trim() || null;

    if (!clientId) return res.status(400).json({ error: 'client_id is required.' });

    const ownedPm = await fetchProgramManagerOwnedClient(req, clientId);
    if (!ownedPm) return res.status(403).json({ error: 'Not authorized for this client' });

    const { data: row, error: empErr } = await supabaseAdmin
      .from('employees')
      .select(
        'id, client_id, name, joining_status, joining_status_unlock, joining_status_unlock_expires_at'
      )
      .eq('id', employeeId)
      .eq('client_id', clientId)
      .maybeSingle();
    if (empErr) throw empErr;
    if (!row) return res.status(404).json({ error: 'Employee not found for this client' });
    if (!String(row.joining_status ?? '').trim()) {
      return res.status(400).json({
        error: 'Joining status has not been set yet. Set it first without a request.',
      });
    }

    const unlockCheck = await ensureJoiningStatusUnlockValid(row);
    if (unlockCheck.valid) {
      return res.status(400).json({
        error: 'Joining status is already unlocked for this employee. Change it first.',
      });
    }

    const { data: form, error: formErr } = await supabaseAdmin
      .from('job_app_form')
      .select('review_status, payroll_review_status')
      .eq('employee_id', employeeId)
      .maybeSingle();
    if (formErr) throw formErr;
    if (!form || form.review_status !== 'APPROVED' || form.payroll_review_status !== 'PAYROLL_APPROVED') {
      return res.status(400).json({
        error: 'Joining status change can only be requested for employees approved by Payroll Lead.',
      });
    }

    const { data: existingPending, error: pendingErr } = await supabaseAdmin
      .from('joining_status_change_requests')
      .select('id')
      .eq('employee_id', employeeId)
      .eq('status', 'PENDING')
      .maybeSingle();
    if (pendingErr) throw pendingErr;
    if (existingPending) {
      return res.status(409).json({
        error: 'A joining status change request is already pending for this employee.',
      });
    }

    const now = new Date().toISOString();
    const { data: created, error: insErr } = await supabaseAdmin
      .from('joining_status_change_requests')
      .insert({
        employee_id: employeeId,
        client_id: clientId,
        requested_by: req.user.id,
        reason,
        status: 'PENDING',
        created_at: now,
        updated_at: now,
      })
      .select('*')
      .maybeSingle();
    if (insErr) {
      if (insErr.code === '23505') {
        return res.status(409).json({
          error: 'A joining status change request is already pending for this employee.',
        });
      }
      throw insErr;
    }

    await logOrgActivityFromReq(req, {
      action: 'JOINING_STATUS_CHANGE_REQUESTED',
      entityType: 'employee',
      entityId: employeeId,
      clientId,
      summary: `Requested joining status change unlock for ${row.name || employeeId}`,
      metadata: {
        request_id: created?.id,
        current_joining_status: row.joining_status,
        reason,
      },
    });

    return res.status(201).json({ request: created });
  } catch (err) {
    next(err);
  }
});

router.post('/doj-extend-request/bulk', async (req, res, next) => {
  try {
    const clientId = String(req.body?.client_id ?? '').trim();
    const ids = Array.isArray(req.body?.employee_ids)
      ? [...new Set(req.body.employee_ids.map((id) => String(id ?? '').trim()).filter(Boolean))]
      : [];
    const reason = String(req.body?.reason ?? '').trim() || null;

    if (!clientId) return res.status(400).json({ error: 'client_id is required.' });
    if (ids.length === 0) return res.status(400).json({ error: 'employee_ids required (non-empty array)' });

    const ownedPm = await fetchProgramManagerOwnedClient(req, clientId);
    if (!ownedPm) return res.status(403).json({ error: 'Not authorized for this client' });

    const { data: employees, error: empErr } = await supabaseAdmin
      .from('employees')
      .select(
        'id, client_id, name, date_of_joining, doj_extend_unlock, doj_extend_unlock_expires_at'
      )
      .in('id', ids)
      .eq('client_id', clientId);
    if (empErr) throw empErr;
    if (!employees?.length) {
      return res.status(404).json({ error: 'No matching employees found for this client' });
    }

    const employeeIds = employees.map((e) => e.id);
    const [{ data: forms, error: formsErr }, { data: pendingReqs, error: pendingErr }] = await Promise.all([
      supabaseAdmin
        .from('job_app_form')
        .select('employee_id, review_status, payroll_review_status')
        .in('employee_id', employeeIds),
      supabaseAdmin
        .from('doj_extend_requests')
        .select('id, employee_id')
        .in('employee_id', employeeIds)
        .eq('status', 'PENDING'),
    ]);
    if (formsErr) throw formsErr;
    if (pendingErr) throw pendingErr;

    const formByEmployeeId = new Map((forms ?? []).map((f) => [f.employee_id, f]));
    const pendingByEmployeeId = new Set((pendingReqs ?? []).map((r) => r.employee_id));

    const failed = [];
    const updatedIds = [];
    const now = new Date().toISOString();

    for (const row of employees) {
      const form = formByEmployeeId.get(row.id);
      if (!form || form.review_status !== 'APPROVED' || form.payroll_review_status !== 'PAYROLL_APPROVED') {
        failed.push({
          employee_id: row.id,
          error: 'Extend DOJ can only be requested for employees approved by Payroll Lead.'
        });
        continue;
      }
      if (!row.date_of_joining) {
        failed.push({
          employee_id: row.id,
          error: 'Employee has no expected date of joining to extend.'
        });
        continue;
      }
      {
        const unlockCheck = await ensureDojUnlockValid(row);
        if (unlockCheck.valid) {
          failed.push({
            employee_id: row.id,
            error: 'DOJ is already unlocked for this employee. Set the new Extended DOJ first.'
          });
          continue;
        }
      }
      if (pendingByEmployeeId.has(row.id)) {
        failed.push({
          employee_id: row.id,
          error: 'An Extend DOJ request is already pending for this employee.'
        });
        continue;
      }

      const { data: created, error: insErr } = await supabaseAdmin
        .from('doj_extend_requests')
        .insert({
          employee_id: row.id,
          client_id: clientId,
          requested_by: req.user.id,
          reason,
          status: 'PENDING',
          created_at: now,
          updated_at: now,
        })
        .select('id')
        .maybeSingle();
      if (insErr) {
        failed.push({
          employee_id: row.id,
          error:
            insErr.code === '23505'
              ? 'An Extend DOJ request is already pending for this employee.'
              : insErr.message || 'Could not create Extend DOJ request.'
        });
        continue;
      }

      updatedIds.push(row.id);
      pendingByEmployeeId.add(row.id);

      await logOrgActivityFromReq(req, {
        action: 'DOJ_EXTEND_REQUESTED',
        entityType: 'employee',
        entityId: row.id,
        clientId,
        summary: `Requested Extend DOJ for ${row.name || row.id}`,
        metadata: {
          request_id: created?.id,
          current_date_of_joining: row.date_of_joining,
          reason,
          bulk: true
        }
      });
    }

    return res.json({
      updated: updatedIds.length,
      employee_ids: updatedIds,
      failed
    });
  } catch (err) {
    next(err);
  }
});

router.post('/:id/doj-extend-request', async (req, res, next) => {
  try {
    const employeeId = req.params.id;
    const clientId = String(req.body?.client_id ?? '').trim();
    const reason = String(req.body?.reason ?? '').trim() || null;

    if (!clientId) return res.status(400).json({ error: 'client_id is required.' });

    const ownedPm = await fetchProgramManagerOwnedClient(req, clientId);
    if (!ownedPm) return res.status(403).json({ error: 'Not authorized for this client' });

    const { data: row, error: empErr } = await supabaseAdmin
      .from('employees')
      .select(
        'id, client_id, name, date_of_joining, doj_extend_unlock, doj_extend_unlock_expires_at'
      )
      .eq('id', employeeId)
      .eq('client_id', clientId)
      .maybeSingle();
    if (empErr) throw empErr;
    if (!row) return res.status(404).json({ error: 'Employee not found for this client' });
    if (!row.date_of_joining) {
      return res.status(400).json({ error: 'Employee has no expected date of joining to extend.' });
    }
    {
      const unlockCheck = await ensureDojUnlockValid(row);
      if (unlockCheck.valid) {
        return res.status(400).json({
          error: 'DOJ is already unlocked for this employee. Set the new Extended DOJ first.'
        });
      }
    }

    const { data: form, error: formErr } = await supabaseAdmin
      .from('job_app_form')
      .select('review_status, payroll_review_status')
      .eq('employee_id', employeeId)
      .maybeSingle();
    if (formErr) throw formErr;
    if (!form || form.review_status !== 'APPROVED' || form.payroll_review_status !== 'PAYROLL_APPROVED') {
      return res.status(400).json({
        error: 'Extend DOJ can only be requested for employees approved by Payroll Lead.'
      });
    }

    const { data: existingPending, error: pendingErr } = await supabaseAdmin
      .from('doj_extend_requests')
      .select('id')
      .eq('employee_id', employeeId)
      .eq('status', 'PENDING')
      .maybeSingle();
    if (pendingErr) throw pendingErr;
    if (existingPending) {
      return res.status(409).json({ error: 'An Extend DOJ request is already pending for this employee.' });
    }

    const now = new Date().toISOString();
    const { data: created, error: insErr } = await supabaseAdmin
      .from('doj_extend_requests')
      .insert({
        employee_id: employeeId,
        client_id: clientId,
        requested_by: req.user.id,
        reason,
        status: 'PENDING',
        created_at: now,
        updated_at: now,
      })
      .select('*')
      .maybeSingle();
    if (insErr) {
      if (insErr.code === '23505') {
        return res.status(409).json({ error: 'An Extend DOJ request is already pending for this employee.' });
      }
      throw insErr;
    }

    await logOrgActivityFromReq(req, {
      action: 'DOJ_EXTEND_REQUESTED',
      entityType: 'employee',
      entityId: employeeId,
      clientId,
      summary: `Requested Extend DOJ for ${row.name || employeeId}`,
      metadata: {
        request_id: created?.id,
        current_date_of_joining: row.date_of_joining,
        reason
      }
    });

    return res.status(201).json({ request: created });
  } catch (err) {
    next(err);
  }
});

router.put('/:id/extended-doj', async (req, res, next) => {
  try {
    const employeeId = req.params.id;
    const clientId = String(req.body?.client_id ?? '').trim();
    const nextDoj = normalizeJoiningDate(req.body?.date_of_joining);

    if (!clientId) return res.status(400).json({ error: 'client_id is required.' });
    if (!nextDoj) {
      return res.status(400).json({ error: 'date_of_joining is required (YYYY-MM-DD).' });
    }

    const ownedPm = await fetchProgramManagerOwnedClient(req, clientId);
    if (!ownedPm) return res.status(403).json({ error: 'Not authorized for this client' });
    const isSuperAdminDirect = req.user.role === 'SUPER_ADMIN';

    const { data: row, error: empErr } = await supabaseAdmin
      .from('employees')
      .select(
        'id, client_id, name, date_of_joining, doj_extend_unlock, doj_extend_max_date, doj_extend_unlock_expires_at, onboarding_status'
      )
      .eq('id', employeeId)
      .eq('client_id', clientId)
      .maybeSingle();
    if (empErr) throw empErr;
    if (!row) return res.status(404).json({ error: 'Employee not found for this client' });

    if (!isSuperAdminDirect) {
      const unlockCheck = await ensureDojUnlockValid(row);
      if (!unlockCheck.valid) {
        return res.status(400).json({
          error: unlockCheck.expired
            ? 'Extended DOJ unlock expired. Request Super Admin approval again.'
            : 'Extended DOJ is locked for this employee. Request Super Admin approval first.',
        });
      }
    }
    if (row.onboarding_status === 'AVAILABLE') {
      return res.status(400).json({ error: 'Cannot extend DOJ for AVAILABLE employees via this path.' });
    }
    if (nextDoj === String(row.date_of_joining ?? '').trim()) {
      return res.status(400).json({ error: 'New date of joining must be different from the current date.' });
    }
    const maxAllowed = String(row.doj_extend_max_date ?? '').trim();
    if (!isSuperAdminDirect) {
      if (!maxAllowed) {
        return res.status(400).json({
          error: 'Max allowed DOJ is missing on this unlock. Ask Super Admin to re-approve.',
        });
      }
      if (nextDoj > maxAllowed) {
        return res.status(400).json({
          error: `New date of joining must be on or before the max allowed DOJ (${maxAllowed}).`,
        });
      }
    }

    const now = new Date().toISOString();
    let updateQuery = supabaseAdmin
      .from('employees')
      .update({
        date_of_joining: nextDoj,
        ...DOJ_UNLOCK_CLEAR,
        joining_status: null,
        joining_actual_date: null,
        joining_status_change_count: 0,
        joining_status_set_at: null,
        joining_status_set_by: null,
        joining_status_updated_at: null,
        joining_status_updated_by: null,
        ...JOINING_STATUS_UNLOCK_CLEAR,
      })
      .eq('id', employeeId)
      .eq('client_id', clientId);
    if (!isSuperAdminDirect) {
      updateQuery = updateQuery.eq('doj_extend_unlock', true);
    }
    const { data: updated, error: upErr } = await updateQuery.select('*').maybeSingle();
    if (upErr) throw upErr;
    if (!updated) {
      return res.status(409).json({
        error: isSuperAdminDirect
          ? 'Could not update Extended DOJ.'
          : 'Could not update Extended DOJ (unlock may have expired).'
      });
    }

    await logOrgActivityFromReq(req, {
      action: 'DOJ_EXTENDED',
      entityType: 'employee',
      entityId: employeeId,
      clientId,
      summary: `Extended DOJ for ${row.name || employeeId} from ${row.date_of_joining} to ${nextDoj}`,
      metadata: {
        old_date_of_joining: row.date_of_joining,
        new_date_of_joining: nextDoj,
        max_allowed_doj: isSuperAdminDirect ? null : maxAllowed,
        direct_by_super_admin: isSuperAdminDirect
      }
    });

    return res.json({ employee: updated });
  } catch (err) {
    next(err);
  }
});

router.post('/job-app-forms/export', async (req, res, next) => {
  try {
    const clientId = String(req.body?.client_id ?? '').trim();
    const employeeIds = Array.isArray(req.body?.employee_ids)
      ? [...new Set(req.body.employee_ids.map((id) => String(id ?? '').trim()).filter(Boolean))]
      : [];

    if (!clientId) {
      return res.status(400).json({ error: 'client_id is required.' });
    }
    if (employeeIds.length === 0) {
      return res.status(400).json({ error: 'At least one employee_id is required.' });
    }
    if (employeeIds.length > 500) {
      return res.status(400).json({ error: 'Cannot export more than 500 employees at once.' });
    }

    const owned = await fetchOwnedClient(req, clientId);
    if (!owned) return res.status(403).json({ error: 'Not authorized for this client' });

    const { data: employees, error: empErr } = await supabaseAdmin
      .from('employees')
      .select('id, client_id, name, mobile, email, reference_id, emp_code, designation, date_of_joining, pay_type, ctc_type, ctc_value, state')
      .eq('client_id', clientId)
      .in('id', employeeIds);
    if (empErr) throw empErr;

    const employeeRows = employees ?? [];
    if (employeeRows.length === 0) {
      return res.status(400).json({ error: 'No matching employees found for this client.' });
    }

    const foundIds = employeeRows.map((e) => e.id);
    const { data: forms, error: formErr } = await supabaseAdmin
      .from('job_app_form')
      .select('*')
      .in('employee_id', foundIds);
    if (formErr) throw formErr;

    const employeesById = new Map(employeeRows.map((e) => [e.id, e]));
    const formsByEmployeeId = new Map((forms ?? []).map((f) => [f.employee_id, f]));
    const order = employeeIds.filter((id) => employeesById.has(id));

    const csv = buildJobAppFormExportCsv(employeesById, formsByEmployeeId, order);
    const safeName = String(owned.id).slice(0, 8);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="onboarding-responses-${safeName}.csv"`
    );
    return res.send(csv);
  } catch (err) {
    next(err);
  }
});

router.get('/identity-numbers/export', async (req, res, next) => {
  try {
    const clientId = String(req.query?.client_id ?? '').trim();
    if (!clientId) return res.status(400).json({ error: 'client_id query param required' });

    const ownedPl = await fetchPayrollLeadOwnedClient(req, clientId);
    if (!ownedPl) return res.status(403).json({ error: 'Not authorized for this client' });

    const { data: employees, error: empErr } = await supabaseAdmin
      .from('employees')
      .select('*')
      .eq('client_id', clientId)
      .order('created_at', { ascending: false });
    if (empErr) throw empErr;
    const rows = employees ?? [];
    if (rows.length === 0) {
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="uan-esic-template.csv"');
      return res.send('employee_id,client_id,name,mobile,email,joining_status,joining_actual_date,effective_pf_uan_number,effective_esic_number\n');
    }

    const employeeIds = rows.map((r) => r.id);
    const { data: forms, error: formErr } = await supabaseAdmin
      .from('job_app_form')
      .select('employee_id, review_status, payroll_review_status, bp_pf_uan_number, bp_esic_number')
      .in('employee_id', employeeIds);
    if (formErr) throw formErr;
    const formMap = new Map((forms ?? []).map((f) => [f.employee_id, f]));

    const exportRows = rows
      .filter((r) => {
        const form = formMap.get(r.id);
        return (
          form &&
          form.review_status === 'APPROVED' &&
          form.payroll_review_status === 'PAYROLL_APPROVED' &&
          isJoinedStatus(r.joining_status)
        );
      })
      .map((r) => {
        const form = formMap.get(r.id) || {};
        return {
          employee_id: r.id,
          client_id: r.client_id,
          name: r.name ?? '',
          mobile: r.mobile ?? '',
          email: r.email ?? '',
          reference_id: r.reference_id ?? '',
          emp_code: r.emp_code ?? '',
          designation: r.designation ?? '',
          date_of_joining: r.date_of_joining ?? '',
          pay_type: r.pay_type ?? '',
          ctc_type: r.ctc_type ?? '',
          ctc_value: r.ctc_value ?? '',
          onboarding_status: r.onboarding_status ?? '',
          joining_status: r.joining_status ?? '',
          joining_actual_date: r.joining_actual_date ?? '',
          form_review_status: form.review_status ?? '',
          form_payroll_review_status: form.payroll_review_status ?? '',
          effective_pf_uan_number: String(form.bp_pf_uan_number ?? '').trim() || String(r.payroll_pf_uan_number ?? '').trim(),
          effective_esic_number: String(form.bp_esic_number ?? '').trim() || String(r.payroll_esic_number ?? '').trim()
        };
      });

    const csv = Papa.unparse(exportRows);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="uan-esic-template.csv"');
    return res.send(csv);
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------------------------
// Bulk Employee ID / LWD upload (PM of the client, allocated PL, Super Admin).
// Template: Employee Name, Mobile, Email, Employee ID, LWD (DD-MM-YYYY), Exit Reason.
// ---------------------------------------------------------------------------------------------

/** Today in India (YYYY-MM-DD): an LWD may not be after it. */
function todayInIndia() {
  return new Date(Date.now() + 330 * 60 * 1000).toISOString().slice(0, 10);
}

function isoToDdMmYyyy(iso) {
  const [y, m, d] = String(iso).slice(0, 10).split('-');
  return `${d}-${m}-${y}`;
}

/** Uploaded .csv / .xlsx → matrix of trimmed strings (Excel dates become DD-MM-YYYY). */
async function readBulkUpdateMatrix(file) {
  if (!file?.buffer) return { error: 'Choose a .csv or .xlsx file to upload.' };
  const name = String(file.originalname || '').toLowerCase();
  const mime = String(file.mimetype || '').toLowerCase();
  const isCsv = name.endsWith('.csv') || mime === 'text/csv' || mime === 'application/csv';
  const isXlsx = name.endsWith('.xlsx') || mime === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  if (!isCsv && !isXlsx) return { error: 'Only .csv and .xlsx files are supported.' };
  const cell = (v) => {
    if (v instanceof Date && !Number.isNaN(v.getTime())) return isoToDdMmYyyy(v.toISOString());
    return v == null ? '' : String(v).trim();
  };
  try {
    if (isCsv) {
      // Keep blank lines so preview row numbers match the spreadsheet (rowsFromMatrix skips them).
      const { data, errors } = Papa.parse(file.buffer.toString('utf8'), { header: false, skipEmptyLines: false });
      const fatal = (errors || []).find((e) => e.type === 'Quotes');
      if (fatal) return { error: `CSV parse error: ${fatal.message}` };
      return { matrix: (data || []).map((r) => r.map(cell)) };
    }
    const rows = await readXlsxFile(file.buffer);
    return { matrix: rows.map((r) => r.map(cell)) };
  } catch (err) {
    return { error: err?.message || 'Could not read the file.' };
  }
}

/**
 * Attendance sheets of the client this user may edit right now (same rule as the attendance page:
 * unlocked, and for a PM only when the sheet's edit scope lets them). Returns Map<sheetId, sheet>.
 */
async function editableAttendanceSheets(clientId, user) {
  const { data: sheets, error } = await supabaseAdmin
    .from('attendance_sheets')
    .select('*')
    .eq('client_id', clientId)
    .eq('locked', false);
  if (error) throw error;
  const ids = (sheets ?? []).map((s) => s.id);
  const grantsBySheet = new Map();
  if (ids.length) {
    const { data: grants, error: gErr } = await supabaseAdmin
      .from('attendance_edit_grants')
      .select('sheet_id, user_id')
      .in('sheet_id', ids);
    if (gErr) throw gErr;
    for (const g of grants ?? []) {
      if (!grantsBySheet.has(g.sheet_id)) grantsBySheet.set(g.sheet_id, []);
      grantsBySheet.get(g.sheet_id).push(g.user_id);
    }
  }
  const access = {
    isPl: user.role === 'SUPER_ADMIN' || user.role === 'PAYROLL_LEAD',
    isPm: user.role === 'PROGRAM_MANAGER',
    user: { id: user.id }
  };
  return new Map(
    (sheets ?? [])
      .filter((s) => canUserEditSheet(s, access, grantsBySheet.get(s.id) ?? []))
      .map((s) => [s.id, s])
  );
}

/** The client's attendance sheet for the calendar month of an LWD (grids are calendar months). */
async function attendanceSheetForLwd(clientId, lwdIso) {
  const { data, error } = await supabaseAdmin
    .from('attendance_sheets')
    .select('*')
    .eq('client_id', clientId)
    .eq('attendance_month', `${lwdIso.slice(0, 7)}-01`)
    .maybeSingle();
  if (error) throw error;
  return data;
}

function monthLabel(iso) {
  return new Date(`${iso.slice(0, 7)}-01T00:00:00Z`).toLocaleDateString('en-GB', {
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC'
  });
}

/** Read + validate an upload for a client → { rows, summary, warnings, fingerprint, editableSheets } or { error }. */
async function planBulkEmployeeUpdate(clientId, file, user) {
  const read = await readBulkUpdateMatrix(file);
  if (read.error) return { error: read.error };
  const parsed = rowsFromMatrix(read.matrix);
  if (parsed.error) return { error: parsed.error };
  if (parsed.rows.length === 0) return { error: 'The file has no employee rows.' };
  if (parsed.rows.length > 2000) return { error: 'Upload at most 2000 rows at a time.' };

  const employees = await fetchAllRows(() =>
    supabaseAdmin
      .from('employees')
      .select('id, name, mobile, emp_code, joining_status, date_of_joining, joining_actual_date, onboarding_status')
      .eq('client_id', clientId)
      .neq('onboarding_status', 'EXITED')
      .order('id', { ascending: true })
  );
  const employeesByMobile = new Map();
  for (const e of employees) {
    const m = normalizeBulkMobile(e.mobile);
    if (m) employeesByMobile.set(m, e);
  }

  const codes = [...new Set(parsed.rows.map((r) => r.empCode).filter(Boolean))];
  const empCodeOwners = new Map();
  for (let i = 0; i < codes.length; i += 200) {
    const { data, error } = await supabaseAdmin
      .from('employees')
      .select('id, emp_code')
      .in('emp_code', codes.slice(i, i + 200));
    if (error) throw error;
    for (const r of data ?? []) empCodeOwners.set(r.emp_code, r.id);
  }

  const rows = planBulkRows({ rows: parsed.rows, employeesByMobile, empCodeOwners, today: todayInIndia() });

  const editableSheets = await editableAttendanceSheets(clientId, user);
  const warnings = [];
  const months = [...new Set(rows.filter((r) => r.lwd).map((r) => r.lwd.date.slice(0, 7)))];
  for (const ym of months) {
    const sheet = await attendanceSheetForLwd(clientId, `${ym}-01`);
    if (sheet && !editableSheets.has(sheet.id)) {
      warnings.push(
        sheet.locked
          ? `Attendance for ${monthLabel(ym)} is locked — ask to unlock to apply the LWD there. The employees will still be marked Exited.`
          : `You cannot edit attendance for ${monthLabel(ym)}, so the LWD will not be written there. The employees will still be marked Exited.`
      );
    }
  }
  const summary = {
    update: rows.filter((r) => r.status === 'update').length,
    no_change: rows.filter((r) => r.status === 'no_change').length,
    error: rows.filter((r) => r.status === 'error').length
  };
  return { rows, summary, warnings, fingerprint: bulkPlanFingerprint(rows, warnings), editableSheets };
}

// GET /api/employees/bulk-update/template — header row only.
router.get('/bulk-update/template', (_req, res) => {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="employee-update-template.csv"');
  res.send(buildBulkTemplateCsv());
});

// POST /api/employees/bulk-update/preview (multipart: file, client_id)
router.post('/bulk-update/preview', upload.single('file'), async (req, res, next) => {
  try {
    const clientId = String(req.body?.client_id ?? '').trim();
    if (!clientId) return res.status(400).json({ error: 'client_id is required.' });
    const owned = await fetchOwnedClient(req, clientId);
    if (!owned) return res.status(403).json({ error: 'Not authorized for this client' });
    const planned = await planBulkEmployeeUpdate(clientId, req.file, { id: req.user.id, role: req.user.role });
    if (planned.error) return res.status(400).json({ error: planned.error });
    const { editableSheets: _sheets, ...body } = planned;
    return res.json(body);
  } catch (err) {
    next(err);
  }
});

// POST /api/employees/bulk-update/apply (multipart: file, client_id)
// Re-validates on the server; refuses if any row has an error. Rows are applied one by one, so a row
// that fails while applying is reported in `failed` and the others still go through.
router.post('/bulk-update/apply', upload.single('file'), async (req, res, next) => {
  try {
    const clientId = String(req.body?.client_id ?? '').trim();
    if (!clientId) return res.status(400).json({ error: 'client_id is required.' });
    const owned = await fetchOwnedClient(req, clientId);
    if (!owned) return res.status(403).json({ error: 'Not authorized for this client' });
    const planned = await planBulkEmployeeUpdate(clientId, req.file, { id: req.user.id, role: req.user.role });
    if (planned.error) return res.status(400).json({ error: planned.error });
    const { editableSheets, ...plannedBody } = planned;
    if (planned.summary.error > 0) {
      return res.status(409).json({ error: 'Some rows have errors. Fix them and upload the file again.', ...plannedBody });
    }
    // Apply exactly what the preview showed: if anything changed since, show the new preview instead.
    if (String(req.body?.fingerprint ?? '') !== planned.fingerprint) {
      return res.status(409).json({
        error: 'Something changed since the preview. Check the updated preview and apply again.',
        code: 'BULK_PLAN_CHANGED',
        ...plannedBody
      });
    }

    const actorUserId = req.user.id;
    const actorRole = req.user.role;
    const unlockedSheetIds = [...editableSheets.keys()];

    let updatedIds = 0;
    let exited = 0;
    const failed = [];
    for (const row of planned.rows.filter((r) => r.status === 'update')) {
      try {
        let currentCode = null;
        if (row.empCode) {
          const { error: codeErr } = await supabaseAdmin
            .from('employees')
            .update({ emp_code: row.empCode.to, updated_at: new Date().toISOString() })
            .eq('id', row.employeeId);
          if (codeErr) {
            if (codeErr.code === '23505') throw Object.assign(new Error(`Employee ID ${row.empCode.to} already exists.`), { status: 409 });
            throw codeErr;
          }
          // Attendance rows are keyed by the code: move the sheets this user can edit to the new one.
          // Rows linked to the employee first; unlinked rows only by the old code.
          if (unlockedSheetIds.length) {
            const stamp = { emp_code: row.empCode.to, updated_at: new Date().toISOString() };
            const { error: attErr } = await supabaseAdmin
              .from('attendance_rows')
              .update(stamp)
              .in('sheet_id', unlockedSheetIds)
              .eq('employee_id', row.employeeId);
            if (attErr) throw attErr;
            if (row.empCode.from) {
              const { error: att2Err } = await supabaseAdmin
                .from('attendance_rows')
                .update(stamp)
                .in('sheet_id', unlockedSheetIds)
                .is('employee_id', null)
                .eq('emp_code', row.empCode.from);
              if (att2Err) throw att2Err;
            }
          }
          updatedIds += 1;
          await logOrgActivityFromReq(req, {
            action: 'EMPLOYEE_ID_UPDATED',
            entityType: 'employee',
            entityId: row.employeeId,
            clientId,
            summary: `Employee ID of ${row.name || 'employee'}: ${row.empCode.from || '—'} → ${row.empCode.to} (bulk upload)`,
            metadata: { from: row.empCode.from, to: row.empCode.to }
          });
          currentCode = row.empCode.to;
        }

        if (row.lwd) {
          const { date, exitCode } = row.lwd;
          const statusLabel = statusFromExitCode(exitCode);
          if (!currentCode) {
            const { data: emp, error: empErr } = await supabaseAdmin
              .from('employees')
              .select('emp_code')
              .eq('id', row.employeeId)
              .maybeSingle();
            if (empErr) throw empErr;
            currentCode = emp?.emp_code ?? null;
          }
          const monthSheet = await attendanceSheetForLwd(clientId, date);
          const sheet = monthSheet && editableSheets.has(monthSheet.id) ? monthSheet : null;
          let attendanceRow = null;
          if (sheet) {
            // The employee's own row first; an unlinked row only by their code.
            const { data: byId, error: byIdErr } = await supabaseAdmin
              .from('attendance_rows')
              .select('id')
              .eq('sheet_id', sheet.id)
              .eq('employee_id', row.employeeId)
              .limit(1);
            if (byIdErr) throw byIdErr;
            attendanceRow = (byId ?? [])[0] ?? null;
            if (!attendanceRow && currentCode) {
              const { data: byCode, error: byCodeErr } = await supabaseAdmin
                .from('attendance_rows')
                .select('id')
                .eq('sheet_id', sheet.id)
                .is('employee_id', null)
                .eq('emp_code', currentCode)
                .limit(1);
              if (byCodeErr) throw byCodeErr;
              attendanceRow = (byCode ?? [])[0] ?? null;
            }
          }
          if (attendanceRow) {
            // Same path as editing the LWD on the attendance sheet: marks after it go, the exit code is
            // stamped, paid days are recalculated and later unlocked sheets drop the employee.
            await applyAttendanceRowChanges({
              clientId,
              sheet,
              changes: [{ row_id: attendanceRow.id, lwd: date, status_label: statusLabel }],
              actorUserId,
              actorRole
            });
          } else if (currentCode) {
            await removeEmployeesFromLaterSheets({
              clientId,
              exits: [{ emp_code: currentCode, lwd: date, status_label: statusLabel }],
              actorUserId,
              actorRole
            });
          }

          const reason = `Last working day ${isoToDdMmYyyy(date)} (bulk upload)`;
          await exitEmployeeFromClient({
            employeeId: row.employeeId,
            clientId,
            reason,
            actorUserId,
            lastWorkingDay: date
          });
          exited += 1;
          await logOrgActivityFromReq(req, {
            action: 'EMPLOYEE_EXITED',
            entityType: 'employee',
            entityId: row.employeeId,
            clientId,
            summary: `Marked ${row.name || 'employee'} as exited (LWD ${isoToDdMmYyyy(date)}, ${statusLabel})`,
            metadata: { reason, last_working_day: date, exit_code: exitCode, source: 'bulk_upload' }
          });
        }
      } catch (err) {
        if (!err?.status) console.error('[employees/bulk-update/apply]', err?.message || err);
        failed.push({ line: row.line, name: row.name, error: err?.status ? err.message : 'Could not apply this row.' });
      }
    }

    await logOrgActivityFromReq(req, {
      action: 'EMPLOYEE_BULK_UPDATE',
      entityType: 'employees',
      clientId,
      summary: `Bulk update: ${updatedIds} Employee ID(s) updated, ${exited} employee(s) exited${failed.length ? `, ${failed.length} failed` : ''}`,
      metadata: { updated_ids: updatedIds, exited, failed: failed.length, rows: planned.rows.length }
    });

    return res.json({ updated: updatedIds, exited, failed, warnings: planned.warnings });
  } catch (err) {
    next(err);
  }
});

router.post('/identity-numbers/import', upload.single('file'), async (req, res, next) => {
  try {
    const clientId = String(req.body?.client_id ?? '').trim();
    if (!clientId) return res.status(400).json({ error: 'client_id is required.' });
    if (!req.file?.buffer) return res.status(400).json({ error: 'CSV file is required.' });

    const ownedPl = await fetchPayrollLeadOwnedClient(req, clientId);
    if (!ownedPl) return res.status(403).json({ error: 'Not authorized for this client' });

    const { data: parsed, errors } = Papa.parse(req.file.buffer.toString('utf8'), {
      header: true,
      skipEmptyLines: 'greedy'
    });
    const fatal = (errors || []).find((e) => e.type === 'Quotes' || e.type === 'FieldMismatch');
    if (fatal) return res.status(400).json({ error: `CSV parse error: ${fatal.message}` });
    const rows = Array.isArray(parsed) ? parsed : [];
    if (rows.length === 0) return res.status(400).json({ error: 'CSV has no data rows.' });

    const employeeIds = Array.from(
      new Set(rows.map((r) => String(r.employee_id ?? '').trim()).filter(Boolean))
    );
    if (employeeIds.length === 0) return res.status(400).json({ error: 'employee_id column is required in CSV.' });

    const { data: employees, error: empErr } = await supabaseAdmin
      .from('employees')
      .select('id, client_id, joining_status, payroll_pf_uan_number, payroll_esic_number')
      .in('id', employeeIds)
      .eq('client_id', clientId);
    if (empErr) throw empErr;
    const employeeMap = new Map((employees ?? []).map((e) => [e.id, e]));

    const { data: forms, error: formErr } = await supabaseAdmin
      .from('job_app_form')
      .select('employee_id, review_status, payroll_review_status, bp_pf_uan_number, bp_esic_number')
      .in('employee_id', employeeIds);
    if (formErr) throw formErr;
    const formMap = new Map((forms ?? []).map((f) => [f.employee_id, f]));

    let updated = 0;
    const failed = [];
    const now = new Date().toISOString();

    for (let i = 0; i < rows.length; i++) {
      const csvRow = rows[i] || {};
      const employeeId = String(csvRow.employee_id ?? '').trim();
      if (!employeeId) {
        failed.push({ row: i + 2, error: 'employee_id is missing.' });
        continue;
      }
      const emp = employeeMap.get(employeeId);
      if (!emp) {
        failed.push({ row: i + 2, employee_id: employeeId, error: 'Employee not found for this client.' });
        continue;
      }
      const form = formMap.get(employeeId);
      if (!form || form.review_status !== 'APPROVED' || form.payroll_review_status !== 'PAYROLL_APPROVED') {
        failed.push({ row: i + 2, employee_id: employeeId, error: 'Employee is not approved by Payroll Lead.' });
        continue;
      }
      if (!isJoinedStatus(emp.joining_status)) {
        failed.push({ row: i + 2, employee_id: employeeId, error: 'Employee joining status is not eligible.' });
        continue;
      }

      const csvUan = normalizeDigits(
        csvRow.effective_pf_uan_number ??
        csvRow.effective_uan_number ??
        csvRow.pf_uan_number ??
        csvRow.uan_number ??
        csvRow.uan
      );
      const csvEsic = normalizeDigits(
        csvRow.effective_esic_number ??
        csvRow.effective_esic ??
        csvRow.esic_number ??
        csvRow.esic
      );
      const formUan = String(form.bp_pf_uan_number ?? '').trim();
      const formEsic = String(form.bp_esic_number ?? '').trim();

      if (csvUan && !UAN_REGEX.test(csvUan)) {
        failed.push({ row: i + 2, employee_id: employeeId, error: 'Payroll UAN must be 12 digits.' });
        continue;
      }
      if (csvEsic && !ESIC_REGEX.test(csvEsic)) {
        failed.push({ row: i + 2, employee_id: employeeId, error: 'Payroll ESIC must be 10 digits.' });
        continue;
      }

      const existingPayrollUan = String(emp.payroll_pf_uan_number ?? '').trim();
      const existingPayrollEsic = String(emp.payroll_esic_number ?? '').trim();
      const nextPayrollUan = formUan ? (existingPayrollUan || null) : (csvUan || existingPayrollUan || null);
      const nextPayrollEsic = formEsic ? (existingPayrollEsic || null) : (csvEsic || existingPayrollEsic || null);
      const effectiveUan = formUan || nextPayrollUan;
      const effectiveEsic = formEsic || nextPayrollEsic;
      if (
        !isNonComplianceClient(ownedPl.client_type) &&
        (!effectiveUan || !effectiveEsic)
      ) {
        failed.push({
          row: i + 2,
          employee_id: employeeId,
          error: 'Missing UAN/ESIC. Provide missing numbers in CSV.'
        });
        continue;
      }

      const changed =
        String(emp.payroll_pf_uan_number ?? '').trim() !== String(nextPayrollUan ?? '').trim() ||
        String(emp.payroll_esic_number ?? '').trim() !== String(nextPayrollEsic ?? '').trim();
      if (!changed) continue;

      const { error: upErr } = await supabaseAdmin
        .from('employees')
        .update({
          payroll_pf_uan_number: nextPayrollUan,
          payroll_esic_number: nextPayrollEsic,
          payroll_numbers_updated_at: now,
          payroll_numbers_updated_by: req.user.id
        })
        .eq('id', employeeId)
        .eq('client_id', clientId);
      if (upErr) {
        failed.push({ row: i + 2, employee_id: employeeId, error: upErr.message || 'Update failed.' });
        continue;
      }
      updated += 1;
    }

    return res.json({ updated, failed, total_rows: rows.length });
  } catch (err) {
    next(err);
  }
});

router.post('/:id/payroll-identity-numbers', async (req, res, next) => {
  try {
    const employeeId = req.params.id;
    const clientId = String(req.body?.client_id ?? '').trim();
    const pfUanRaw = String(req.body?.payroll_pf_uan_number ?? '').trim();
    const esicRaw = String(req.body?.payroll_esic_number ?? '').trim();
    const payrollPfUan = pfUanRaw ? pfUanRaw.replace(/\s/g, '') : null;
    const payrollEsic = esicRaw ? esicRaw.replace(/\s/g, '') : null;

    if (!clientId) return res.status(400).json({ error: 'client_id is required.' });
    const ownedPl = await fetchPayrollLeadOwnedClient(req, clientId);
    if (!ownedPl) return res.status(403).json({ error: 'Not authorized for this client' });

    const { data: emp, error: empErr } = await supabaseAdmin
      .from('employees')
      .select('id, client_id, joining_status')
      .eq('id', employeeId)
      .eq('client_id', clientId)
      .maybeSingle();
    if (empErr) throw empErr;
    if (!emp) return res.status(404).json({ error: 'Employee not found for this client' });

    const joiningStatus = String(emp.joining_status ?? '').trim().toUpperCase();
    if (joiningStatus !== 'JOINED' && joiningStatus !== 'JOINED_OTHER_DATE') {
      return res.status(400).json({ error: 'Identity numbers can only be updated for joined employees.' });
    }

    const { data: form, error: formErr } = await supabaseAdmin
      .from('job_app_form')
      .select('review_status, payroll_review_status, bp_pf_uan_number, bp_esic_number')
      .eq('employee_id', employeeId)
      .maybeSingle();
    if (formErr) throw formErr;
    if (!form || form.review_status !== 'APPROVED' || form.payroll_review_status !== 'PAYROLL_APPROVED') {
      return res.status(400).json({ error: 'Employee must be approved by Payroll Lead.' });
    }

    const formPfUan = String(form.bp_pf_uan_number ?? '').trim();
    const formEsic = String(form.bp_esic_number ?? '').trim();
    const effectivePfUan = formPfUan || payrollPfUan || null;
    const effectiveEsic = formEsic || payrollEsic || null;
    if (
      !isNonComplianceClient(ownedPl.client_type) &&
      (!effectivePfUan || !effectiveEsic)
    ) {
      return res.status(400).json({
        error: 'Both UAN and ESIC are required. Provide missing values if employee has not supplied them.'
      });
    }

    if (payrollPfUan && !UAN_REGEX.test(payrollPfUan)) {
      return res.status(400).json({ error: 'Payroll UAN must be exactly 12 digits.' });
    }
    if (payrollEsic && !ESIC_REGEX.test(payrollEsic)) {
      return res.status(400).json({ error: 'Payroll ESIC number must be exactly 10 digits.' });
    }

    const now = new Date().toISOString();
    const { data: updated, error: upErr } = await supabaseAdmin
      .from('employees')
      .update({
        payroll_pf_uan_number: payrollPfUan,
        payroll_esic_number: payrollEsic,
        payroll_numbers_updated_at: now,
        payroll_numbers_updated_by: req.user.id
      })
      .eq('id', emp.id)
      .eq('client_id', clientId)
      .select('*')
      .maybeSingle();
    if (upErr) throw upErr;

    return res.json({ employee: updated });
  } catch (err) {
    next(err);
  }
});

// ---------- Offer letters (PM / PL / Super Admin) ----------

async function requireOfferLetterAccess(req, res, clientId) {
  if (!clientId) {
    res.status(400).json({ error: 'client_id is required' });
    return null;
  }
  const owned = await fetchOwnedClient(req, clientId);
  if (!owned) {
    res.status(403).json({ error: 'Not authorized for this client' });
    return null;
  }
  return owned;
}

function sendServiceError(res, next, err) {
  if (err?.statusCode) {
    return res.status(err.statusCode).json({ error: err.message, ...(err.problems ? { problems: err.problems } : {}) });
  }
  return next(err);
}

router.get('/:id/offer-letter/preview', async (req, res, next) => {
  try {
    const clientId = String(req.query.client_id ?? '').trim();
    if (!(await requireOfferLetterAccess(req, res, clientId))) return;
    const out = await previewOfferLetter({ employeeId: req.params.id, clientId, withPdf: false });
    return res.json({ values: out.values, ctc: out.ctc, problems: out.problems });
  } catch (err) {
    return sendServiceError(res, next, err);
  }
});

router.get('/:id/offer-letter/preview.pdf', async (req, res, next) => {
  try {
    const clientId = String(req.query.client_id ?? '').trim();
    if (!(await requireOfferLetterAccess(req, res, clientId))) return;
    const out = await previewOfferLetter({ employeeId: req.params.id, clientId, withPdf: true });
    if (out.problems.length) return res.status(422).json({ error: out.problems.join('; '), problems: out.problems });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'inline; filename="offer-letter-preview.pdf"');
    res.setHeader('Cache-Control', 'no-store');
    return res.send(out.pdf);
  } catch (err) {
    return sendServiceError(res, next, err);
  }
});

router.post('/:id/offer-letter/send', async (req, res, next) => {
  try {
    const clientId = String(req.body?.client_id ?? '').trim();
    if (!(await requireOfferLetterAccess(req, res, clientId))) return;
    const hasExpected = Object.prototype.hasOwnProperty.call(req.body ?? {}, 'expected_current_id');
    const summary = await sendOfferLetter({
      employeeId: req.params.id,
      clientId,
      actor: { id: req.user.id, role: req.user.role },
      // The letter the sender was looking at; a newer one sent meanwhile → 409.
      expectedCurrentId: hasExpected ? String(req.body.expected_current_id ?? '').trim() || null : undefined
    });
    return res.json(summary);
  } catch (err) {
    return sendServiceError(res, next, err);
  }
});

router.get('/:id/offer-letter', async (req, res, next) => {
  try {
    const clientId = String(req.query.client_id ?? '').trim();
    if (!(await requireOfferLetterAccess(req, res, clientId))) return;
    const { data: emp, error: empErr } = await supabaseAdmin
      .from('employees')
      .select('id, client_id')
      .eq('id', req.params.id)
      .maybeSingle();
    if (empErr) throw empErr;
    if (!emp || emp.client_id !== clientId) return res.status(404).json({ error: 'Employee not found for this client' });
    return res.json(await getOfferLetterWithUrl(req.params.id));
  } catch (err) {
    return sendServiceError(res, next, err);
  }
});

router.get('/:id/job-app-form', async (req, res, next) => {
  try {
    const employeeId = req.params.id;
    const clientId = req.query.client_id;
    const payrollReview =
      String(req.query.payroll_review ?? '').trim() === '1' ||
      String(req.query.payroll_review ?? '').toLowerCase() === 'true';

    if (!clientId) {
      return res.status(400).json({ error: 'client_id query param required' });
    }

    const owned = await fetchOwnedClient(req, clientId);
    if (!owned) return res.status(403).json({ error: 'Not authorized for this client' });

    const { data: emp, error: empErr } = await supabaseAdmin
      .from('employees')
      .select('id, client_id, name')
      .eq('id', employeeId)
      .maybeSingle();
    if (empErr) throw empErr;
    if (!emp || emp.client_id !== clientId) {
      return res.status(404).json({ error: 'Employee not found for this client' });
    }

    const { data: form, error: formErr } = await supabaseAdmin
      .from('job_app_form')
      .select('*')
      .eq('employee_id', employeeId)
      .maybeSingle();
    if (formErr) throw formErr;
    if (!form) {
      return res.status(404).json({ error: 'Application form not found for this employee' });
    }

    let previousCorrectionRejectedFields = [];
    if (!payrollReview) {
      const attemptNo = Number(form.submission_attempt_count ?? 1);
      if (attemptNo > 1) {
        const { data: prevCorrection, error: prevErr } = await supabaseAdmin
          .from('job_app_form_reviews')
          .select('rejected_fields')
          .eq('employee_id', employeeId)
          .eq('decision_status', 'CORRECTION_REQUESTED')
          .eq('attempt_no', attemptNo - 1)
          .order('reviewed_at', { ascending: false })
          .limit(1)
          .maybeSingle();
        if (prevErr) throw prevErr;
        if (Array.isArray(prevCorrection?.rejected_fields)) {
          previousCorrectionRejectedFields = prevCorrection.rejected_fields;
        }
      }
    }

    let pmApprover = null;
    if (form.reviewed_by) {
      const { data: pmUser, error: pmUserErr } = await supabaseAdmin
        .from('users')
        .select('id, name')
        .eq('id', form.reviewed_by)
        .maybeSingle();
      if (pmUserErr) throw pmUserErr;
      if (pmUser) {
        pmApprover = { id: pmUser.id, name: pmUser.name };
      }
    }

    const kycVerifierIds = [form.kyc_pan_pm_verified_by, form.kyc_bank_pm_verified_by].filter(
      (v) => typeof v === 'string' && v
    );
    let kycVerifierNameById = new Map();
    if (kycVerifierIds.length > 0) {
      const { data: verifiers, error: verifiersErr } = await supabaseAdmin
        .from('users')
        .select('id, name')
        .in('id', Array.from(new Set(kycVerifierIds)));
      if (verifiersErr) throw verifiersErr;
      kycVerifierNameById = new Map((verifiers ?? []).map((u) => [u.id, u.name ?? null]));
    }

    const namePlan = planNameUpdate(emp.name, form);
    const nameChangePending =
      namePlan.action === 'confirm' && String(form.review_status ?? '').trim().toUpperCase() !== 'APPROVED'
        ? { current_name: emp.name, aadhaar_name: namePlan.name }
        : null;

    res.json({
      employee: { id: emp.id, name: emp.name },
      form: {
        ...form,
        name_change_pending: nameChangePending,
        client_type: clientTypeOrDefault(owned.client_type),
        kyc_pan_pm_verified_by_name: kycVerifierNameById.get(form.kyc_pan_pm_verified_by) ?? null,
        kyc_bank_pm_verified_by_name: kycVerifierNameById.get(form.kyc_bank_pm_verified_by) ?? null
      },
      previous_correction_rejected_fields: previousCorrectionRejectedFields,
      pm_approver: pmApprover
    });
  } catch (err) {
    next(err);
  }
});

// PM replaces the bank document while waiting for review, or after PM / PL approval.
router.post('/:id/bank-passbook', (req, res, next) => {
  bankPassbookUpload.single('file')(req, res, (err) => {
    if (err) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(400).json({ error: 'File must be 5 MB or smaller' });
      }
      return res.status(400).json({ error: err.message || 'Invalid upload' });
    }
    next();
  });
}, async (req, res, next) => {
  try {
    const employeeId = req.params.id;
    const clientId = String(req.body?.client_id ?? '').trim();
    if (!clientId) return res.status(400).json({ error: 'client_id is required.' });
    if (!req.file?.buffer) return res.status(400).json({ error: 'No file uploaded' });

    const owned = await fetchOwnedClient(req, clientId);
    if (!owned) return res.status(403).json({ error: 'Not authorized for this client' });

    const { data: emp, error: empErr } = await supabaseAdmin
      .from('employees')
      .select('id, client_id, name')
      .eq('id', employeeId)
      .maybeSingle();
    if (empErr) throw empErr;
    if (!emp || emp.client_id !== clientId) {
      return res.status(404).json({ error: 'Employee not found for this client' });
    }

    const { data: form, error: formErr } = await supabaseAdmin
      .from('job_app_form')
      .select('*')
      .eq('employee_id', employeeId)
      .maybeSingle();
    if (formErr) throw formErr;
    if (!form) return res.status(404).json({ error: 'Application form not found for this employee' });

    const eligibilityError = pmBankDocReuploadError({ role: req.user.role, form });
    if (eligibilityError) return res.status(403).json({ error: eligibilityError });

    const looksLikeImage = bankDocLooksLikeImage(req.file);
    if (kycDocStatus(form, 'bank') === KYC_STATUS_NAME_MISMATCH && !looksLikeImage) {
      return res.status(400).json({
        error: 'Please upload a clear photo (JPG, PNG or WEBP) of the passbook front page or a cancelled cheque.',
      });
    }

    let storedBuffer;
    let contentType;
    let ext;
    if (!looksLikeImage) {
      storedBuffer = req.file.buffer;
      ext = extForBankDocument(req.file.mimetype, req.file.originalname);
      contentType = contentTypeForBankDocument(req.file.mimetype, req.file.originalname);
    } else {
      let compressed;
      try {
        compressed = await compressKycImageBuffer(req.file.buffer);
      } catch (compressErr) {
        return res.status(400).json({
          error: compressErr.message || 'Could not process image. Try a clearer photo.',
        });
      }
      storedBuffer = compressed.buffer;
      contentType = compressed.contentType;
      ext = compressed.ext;
    }

    const objectPath = `onboarding/${emp.id}/bank_passbook/${Date.now()}.${ext}`;
    const { error: upErr } = await supabaseAdmin.storage
      .from('kyc-documents')
      .upload(objectPath, storedBuffer, { contentType, upsert: false });
    if (upErr) throw upErr;

    const { data: pub } = supabaseAdmin.storage.from('kyc-documents').getPublicUrl(objectPath);
    const publicUrl = pub?.publicUrl;
    if (!publicUrl) return res.status(500).json({ error: 'Could not resolve file URL' });

    let ocr = null;
    if (looksLikeImage) {
      try {
        ocr = await ocrStoredBankPassbook(publicUrl);
      } catch (ocrErr) {
        console.warn('[pm-bank-reupload] OCR failed', {
          employeeId,
          error: ocrErr?.message || ocrErr,
        });
      }
    }

    const patch = {
      ...bankDocumentRecheckPatch({
        form,
        newUrl: publicUrl,
        isImage: looksLikeImage,
        ocr,
      }),
      updated_at: new Date().toISOString(),
    };

    const { data: updatedForm, error: updErr } = await supabaseAdmin
      .from('job_app_form')
      .update(patch)
      .eq('id', form.id)
      .select()
      .maybeSingle();
    if (updErr) throw updErr;

    const previousPath = storagePathFromPublicUrl(form.kyc_bank_passbook_url);
    if (previousPath) {
      const { error: removeErr } = await supabaseAdmin.storage.from('kyc-documents').remove([previousPath]);
      if (removeErr) {
        console.warn('[pm-bank-reupload] Could not delete previous bank document', {
          employeeId,
          error: removeErr.message || removeErr,
        });
      }
    }

    await logOrgActivityFromReq(req, {
      action: 'EMPLOYEE_BANK_DOC_REUPLOADED',
      entityType: 'employee',
      entityId: employeeId,
      clientId,
      summary: `Re-uploaded bank document for ${emp.name || employeeId}`,
      metadata: {
        new_url: publicUrl,
      },
    });

    return res.json({ form: updatedForm, url: publicUrl });
  } catch (err) {
    next(err);
  }
});

// PM, allocated PL or Super Admin enters the number from the uploaded Aadhaar card.
router.post('/:id/aadhaar-number', async (req, res, next) => {
  try {
    const employeeId = req.params.id;
    const clientId = String(req.body?.client_id ?? '').trim();
    if (!clientId) return res.status(400).json({ error: 'client_id is required.' });

    const owned = await fetchOwnedClient(req, clientId);
    if (!owned) return res.status(403).json({ error: 'Not authorized for this client' });
    if (
      req.user.role === 'PAYROLL_LEAD' &&
      !(await canReviewClientAsLead({ id: req.user.id, role: req.user.role }, clientId))
    ) {
      return res.status(403).json({ error: NOT_ALLOCATED_ERROR });
    }

    const { data: emp, error: empErr } = await supabaseAdmin
      .from('employees')
      .select('id, client_id, name')
      .eq('id', employeeId)
      .maybeSingle();
    if (empErr) throw empErr;
    if (!emp || emp.client_id !== clientId) {
      return res.status(404).json({ error: 'Employee not found for this client' });
    }

    const { data: form, error: formErr } = await supabaseAdmin
      .from('job_app_form')
      .select('id, aadhaar_number, aad_last4, submission_status, payroll_review_status')
      .eq('employee_id', employeeId)
      .maybeSingle();
    if (formErr) throw formErr;
    if (!form) return res.status(404).json({ error: 'Application form not found for this employee' });

    const editError = aadhaarEditError(form);
    if (editError) return res.status(400).json({ error: editError });
    const check = checkAadhaarNumber(req.body?.aadhaar_number, form.aad_last4);
    if (!check.ok) return res.status(400).json({ error: check.error });

    const replaced = hasAadhaarNumber(form);
    if (check.number !== form.aadhaar_number) {
      const { error: updErr } = await supabaseAdmin
        .from('job_app_form')
        .update({ aadhaar_number: check.number, updated_at: new Date().toISOString() })
        .eq('id', form.id);
      if (updErr) throw updErr;

      const ending = check.number.slice(-4);
      await logOrgActivityFromReq(req, {
        action: 'EMPLOYEE_AADHAAR_ENTERED',
        entityType: 'employee',
        entityId: employeeId,
        clientId,
        summary: `${replaced ? 'Corrected' : 'Entered'} Aadhaar number (ending ${ending}) for ${emp.name || employeeId}`,
        metadata: { aadhaar_last4: ending, replaced }
      });
    }

    return res.json({ aadhaar_number: check.number });
  } catch (err) {
    next(err);
  }
});

router.post('/:id/form-review', async (req, res, next) => {
  try {
    const employeeId = req.params.id;
    const clientId = String(req.body?.client_id ?? '').trim();
    const decisionStatus = String(req.body?.decision_status ?? '').trim().toUpperCase();
    const reasonRaw = String(req.body?.decision_reason ?? '');
    const decisionReason = reasonRaw.trim();
    const fieldMarks = req.body?.field_marks ?? {};

    if (!clientId) {
      return res.status(400).json({ error: 'client_id is required.' });
    }
    if (!REVIEW_DECISIONS.has(decisionStatus)) {
      return res.status(400).json({ error: 'decision_status must be APPROVED, REJECTED, or CORRECTION_REQUESTED.' });
    }
    if (!fieldMarks || typeof fieldMarks !== 'object' || Array.isArray(fieldMarks)) {
      return res.status(400).json({ error: 'field_marks must be an object keyed by form field names.' });
    }

    const owned = await fetchOwnedClient(req, clientId);
    if (!owned) return res.status(403).json({ error: 'Not authorized for this client' });

    const { data: emp, error: empErr } = await supabaseAdmin
      .from('employees')
      .select('id, client_id, name, email')
      .eq('id', employeeId)
      .maybeSingle();
    if (empErr) throw empErr;
    if (!emp || emp.client_id !== clientId) {
      return res.status(404).json({ error: 'Employee not found for this client' });
    }

    const { data: form, error: formErr } = await supabaseAdmin
      .from('job_app_form')
      .select('*')
      .eq('employee_id', employeeId)
      .maybeSingle();
    if (formErr) throw formErr;
    if (!form) {
      return res.status(404).json({ error: 'Application form not found for this employee' });
    }
    if (form.submission_status !== 'Submitted') {
      return res.status(400).json({ error: 'Only submitted applications can be reviewed.' });
    }
    const reviewStatusCurrent = String(form.review_status ?? '').trim().toUpperCase();
    const alreadyPmApproved = reviewStatusCurrent === 'APPROVED';
    // After PM (and possibly PL) approval, allow reject / send-for-correction so data can be fixed later.
    if (reviewStatusCurrent === 'REJECTED') {
      return res.status(400).json({ error: 'Application is already rejected.' });
    }
    if (alreadyPmApproved && decisionStatus === 'APPROVED') {
      return res.status(400).json({ error: 'Application is already approved.' });
    }
    if (
      alreadyPmApproved &&
      decisionStatus !== 'CORRECTION_REQUESTED' &&
      decisionStatus !== 'REJECTED'
    ) {
      return res.status(400).json({ error: 'Application is already approved.' });
    }

    const skipStatutory = isNonComplianceClient(owned.client_type);
    const markErrors = [];
    const incorrectFromMarks = [];
    const requiredMarkedFields = REVIEWABLE_JOB_FORM_FIELDS.filter(
      (key) =>
        CORRECTION_EDITABLE_FIELDS.has(key) &&
        hasProvidedReviewValue(form[key]) &&
        !(skipStatutory && isStatutoryOnboardingField(key))
    );
    for (const key of requiredMarkedFields) {
      const mark = String(fieldMarks[key] ?? '').trim().toLowerCase();
      if (mark !== 'correct' && mark !== 'incorrect') {
        markErrors.push(key);
      } else if (mark === 'incorrect') {
        incorrectFromMarks.push(key);
      }
    }
    if (markErrors.length > 0) {
      return res.status(400).json({
        error: 'Please mark every field before taking action.',
        details: { unmarked_fields: markErrors }
      });
    }

    const rejectedFieldsInput = normalizeRejectedFields(req.body?.rejected_fields);
    const incorrectSet = new Set(incorrectFromMarks);
    const rejectedFields =
      rejectedFieldsInput.length > 0
        ? rejectedFieldsInput
        : incorrectFromMarks;
    const correctionEligibleRejectedFields = rejectedFields.filter(
      (f) => CORRECTION_EDITABLE_FIELDS.has(f) && !(skipStatutory && isStatutoryOnboardingField(f))
    );

    // PAN / bank flagged NAME_MISMATCH: approving means the PM verified them manually.
    const kycUnverified = kycUnverifiedDocs(form);
    // Drastic name change from Aadhaar: approving means the PM confirmed it is the same person.
    const namePlan = planNameUpdate(emp.name, form);
    if (decisionStatus === 'APPROVED') {
      // A Super Admin's approval is also the Payroll Lead approval, which needs the number.
      if (req.user.role === 'SUPER_ADMIN' && !hasAadhaarNumber(form)) {
        return res.status(400).json({ error: AADHAAR_MISSING_ERROR, code: 'AADHAAR_NUMBER_MISSING' });
      }
      if (incorrectFromMarks.length > 0) {
        return res.status(400).json({
          error: 'Please verify this field first.',
          details: { incorrect_fields: incorrectFromMarks }
        });
      }
      const confirmedRaw = Array.isArray(req.body?.kyc_mismatch_confirmed) ? req.body.kyc_mismatch_confirmed : [];
      const confirmed = new Set(confirmedRaw.map((d) => String(d ?? '').trim().toLowerCase()));
      const notConfirmed = kycUnverified.filter((d) => !confirmed.has(d));
      if (notConfirmed.length > 0) {
        return res.status(400).json({
          error: `Confirm you have manually verified the ${notConfirmed
            .map((d) => (d === 'pan' ? 'PAN' : 'bank account'))
            .join(' and ')} details before approving.`,
          details: { kyc_unverified: notConfirmed }
        });
      }
      if (namePlan.action === 'confirm' && req.body?.name_change_confirmed !== true) {
        return res.status(400).json({
          error: `Confirm that ${emp.name} and ${namePlan.name} (Aadhaar name) are the same person before approving.`,
          details: { name_change_pending: { current_name: emp.name, aadhaar_name: namePlan.name } }
        });
      }
    }
    if (decisionStatus === 'REJECTED' && !decisionReason) {
      return res.status(400).json({ error: 'Reason is required when rejecting an application.' });
    }
    if (decisionStatus === 'CORRECTION_REQUESTED') {
      const attemptNo = Number(form.submission_attempt_count ?? 1);
      // Post-approval corrections are allowed even after max attempts (data fixes later in the lifecycle).
      if (!alreadyPmApproved && attemptNo >= 3) {
        return res.status(400).json({
          error: 'Maximum submission attempts reached. You can only approve or reject this application now.'
        });
      }
      if (!decisionReason) {
        return res.status(400).json({ error: 'Reason is required when requesting correction.' });
      }
      if (rejectedFields.length === 0) {
        return res.status(400).json({ error: 'Mark at least one field as incorrect to request correction.' });
      }
      if (correctionEligibleRejectedFields.length === 0) {
        return res.status(400).json({
          error: 'Request correction can only be raised on employee-editable fields.'
        });
      }
      // If marks include incorrect fields, rejected fields must be a subset.
      // If marks parsing misses for some reason, still accept explicit rejected_fields payload.
      if (incorrectFromMarks.length > 0 && rejectedFields.some((f) => !incorrectSet.has(f))) {
        return res.status(400).json({
          error: 'Rejected fields must be selected from the incorrect-marked fields only.'
        });
      }
    }

    const now = new Date().toISOString();
    const reviewStatus = decisionStatus;
    const nextEditableFields = decisionStatus === 'CORRECTION_REQUESTED' ? correctionEligibleRejectedFields : [];
    const nextReason = decisionStatus === 'APPROVED' ? null : decisionReason || null;

    // Before the approval is saved, so a failure here can simply be retried.
    const applyAadhaarName = decisionStatus === 'APPROVED' && namePlan.action !== 'none';
    if (applyAadhaarName) {
      const oldName = emp.name;
      const { error: nameErr } = await supabaseAdmin
        .from('employees')
        .update({ name: namePlan.name })
        .eq('id', employeeId);
      if (nameErr) throw nameErr;
      emp.name = namePlan.name;
      await logOrgActivityFromReq(req, {
        action: 'EMPLOYEE_NAME_UPDATED',
        entityType: 'employee',
        entityId: employeeId,
        clientId: form.client_id,
        summary: `Updated employee name from ${oldName || '(blank)'} to ${namePlan.name} (as per Aadhaar)`,
        metadata: {
          old_name: oldName ?? null,
          new_name: namePlan.name,
          source: 'review',
          confirmed_by_reviewer: namePlan.action === 'confirm'
        }
      });
    }

    const { error: reviewInsertErr } = await supabaseAdmin
      .from('job_app_form_reviews')
      .insert({
        job_app_form_id: form.id,
        employee_id: form.employee_id,
        client_id: form.client_id,
        attempt_no: form.submission_attempt_count ?? 1,
        decision_status: decisionStatus,
        rejected_fields: rejectedFields,
        decision_reason: nextReason,
        reviewed_by: req.user.id,
        reviewed_at: now
      });
    if (reviewInsertErr) throw reviewInsertErr;

    const isSuperAdminDualApprove =
      req.user.role === 'SUPER_ADMIN' && decisionStatus === 'APPROVED' && !alreadyPmApproved;

    if (isSuperAdminDualApprove) {
      const cycleNo = await nextPayrollReviewCycle(form.id);
      const { error: payrollReviewInsertErr } = await supabaseAdmin.from('job_app_form_payroll_reviews').insert({
        job_app_form_id: form.id,
        employee_id: form.employee_id,
        client_id: form.client_id,
        cycle_no: cycleNo,
        decision_status: 'APPROVED',
        rejected_fields: [],
        decision_reason: null,
        reviewed_by: req.user.id,
        reviewed_at: now,
      });
      if (payrollReviewInsertErr) throw payrollReviewInsertErr;
    }

    const formUpdatePayload = {
      review_status: reviewStatus,
      editable_fields: nextEditableFields,
      review_reason: nextReason,
      reviewed_by: req.user.id,
      reviewed_at: now,
      updated_at: now
    };
    if (applyAadhaarName) formUpdatePayload.name = namePlan.name;
    if (decisionStatus === 'APPROVED') {
      if (kycUnverified.includes('pan')) {
        formUpdatePayload.kyc_pan_verification_status = KYC_STATUS_PM_VERIFIED;
        formUpdatePayload.kyc_pan_pm_verified_by = req.user.id;
        formUpdatePayload.kyc_pan_pm_verified_at = now;
      }
      if (kycUnverified.includes('bank')) {
        formUpdatePayload.kyc_bank_verification_status = KYC_STATUS_PM_VERIFIED;
        formUpdatePayload.kyc_bank_pm_verified_by = req.user.id;
        formUpdatePayload.kyc_bank_pm_verified_at = now;
      }
      if (req.user.role === 'SUPER_ADMIN') {
        formUpdatePayload.payroll_review_status = 'PAYROLL_APPROVED';
        formUpdatePayload.payroll_review_reason = null;
        formUpdatePayload.payroll_reviewed_by = req.user.id;
        formUpdatePayload.payroll_reviewed_at = now;
      } else {
        formUpdatePayload.payroll_review_status = 'PENDING_PAYROLL_LEAD';
        formUpdatePayload.payroll_review_reason = null;
        formUpdatePayload.payroll_reviewed_by = null;
        formUpdatePayload.payroll_reviewed_at = null;
      }
    }
    // Re-open for employee edits: clear any PM/PL approval trail so PL queue stays correct.
    if (decisionStatus === 'CORRECTION_REQUESTED' || (alreadyPmApproved && decisionStatus === 'REJECTED')) {
      formUpdatePayload.payroll_review_status = null;
      formUpdatePayload.payroll_review_reason = null;
      formUpdatePayload.payroll_reviewed_by = null;
      formUpdatePayload.payroll_reviewed_at = null;
    }

    const { data: updatedForm, error: upErr } = await supabaseAdmin
      .from('job_app_form')
      .update(formUpdatePayload)
      .eq('id', form.id)
      .select('*')
      .maybeSingle();
    if (upErr) throw upErr;

    // Correction request moves the employee back to FORM_SENT for resubmission.
    if (decisionStatus === 'CORRECTION_REQUESTED') {
      const { error: empUpdateErr } = await supabaseAdmin
        .from('employees')
        .update({ onboarding_status: 'FORM_SENT' })
        .eq('id', employeeId);
      if (empUpdateErr) throw empUpdateErr;
    }

    if (decisionStatus === 'REJECTED' || decisionStatus === 'CORRECTION_REQUESTED') {
      try {
        await notifyEmployeeReviewStatus({
          employee: emp,
          formEmail: form.email,
          kind: decisionStatus === 'CORRECTION_REQUESTED' ? 'CORRECTION_REQUESTED' : 'PM_REJECTED',
          reason: nextReason,
          employeeId
        });
      } catch (emailErr) {
        console.warn('[review-status-email] PM review notify failed', emailErr?.message || emailErr);
      }
    } else if (isSuperAdminDualApprove) {
      try {
        await notifyEmployeeReviewStatus({
          employee: emp,
          formEmail: form.email,
          kind: 'BOTH_APPROVED',
          reason: null,
          employeeId
        });
      } catch (emailErr) {
        console.warn('[review-status-email] SA dual approve notify failed', emailErr?.message || emailErr);
      }
    }

    await logOrgActivityFromReq(req, {
      action: isSuperAdminDualApprove ? 'SA_REVIEW' : 'PM_REVIEW',
      entityType: 'employee',
      entityId: employeeId,
      clientId: form.client_id,
      summary: isSuperAdminDualApprove
        ? `Super Admin dual-approved employee ${emp?.name || employeeId}`
        : `PM ${decisionStatus} for employee ${emp?.name || employeeId}`,
      metadata: {
        decision_status: decisionStatus,
        dual_approve: isSuperAdminDualApprove,
        ...(decisionStatus === 'APPROVED' && kycUnverified.length > 0
          ? { kyc_manually_verified: kycUnverified }
          : {})
      }
    });

    return res.json({ form: updatedForm });
  } catch (err) {
    next(err);
  }
});

router.post('/:id/payroll-form-review', async (req, res, next) => {
  try {
    const employeeId = req.params.id;
    const clientId = String(req.body?.client_id ?? '').trim();
    const decisionStatus = String(req.body?.decision_status ?? '').trim().toUpperCase();
    const reasonRaw = String(req.body?.decision_reason ?? '');
    const decisionReason = reasonRaw.trim();
    const fieldMarks = req.body?.field_marks ?? {};

    if (!clientId) {
      return res.status(400).json({ error: 'client_id is required.' });
    }
    if (!PAYROLL_FORM_REVIEW_DECISIONS.has(decisionStatus)) {
      return res.status(400).json({ error: 'decision_status must be APPROVED or REJECTED.' });
    }
    if (!fieldMarks || typeof fieldMarks !== 'object' || Array.isArray(fieldMarks)) {
      return res.status(400).json({ error: 'field_marks must be an object keyed by form field names.' });
    }

    const ownedPl = await fetchPayrollLeadOwnedClient(req, clientId);
    if (!ownedPl) return res.status(403).json({ error: 'Not authorized for this client' });
    if (!(await canReviewClientAsLead({ id: req.user.id, role: req.user.role }, clientId))) {
      return res.status(403).json({ error: NOT_ALLOCATED_ERROR });
    }

    const { data: emp, error: empErr } = await supabaseAdmin
      .from('employees')
      .select('id, client_id, name, email')
      .eq('id', employeeId)
      .maybeSingle();
    if (empErr) throw empErr;
    if (!emp || emp.client_id !== clientId) {
      return res.status(404).json({ error: 'Employee not found for this client' });
    }

    const { data: formFull, error: fullErr } = await supabaseAdmin
      .from('job_app_form')
      .select('*')
      .eq('employee_id', employeeId)
      .maybeSingle();
    if (fullErr) throw fullErr;
    if (!formFull) {
      return res.status(404).json({ error: 'Application form not found for this employee' });
    }
    if (formFull.submission_status !== 'Submitted') {
      return res.status(400).json({ error: 'Only submitted applications can be reviewed.' });
    }
    if (formFull.review_status !== 'APPROVED') {
      return res.status(400).json({ error: 'Application must be approved by Program Manager first.' });
    }

    const payrollStatusCurrent = String(formFull.payroll_review_status ?? '').trim();
    const awaitingPl = payrollStatusCurrent === 'PENDING_PAYROLL_LEAD';
    // After PL approval, keep the record re-openable so PL can reject / mark incorrect later.
    const postApprovalReject =
      payrollStatusCurrent === 'PAYROLL_APPROVED' && decisionStatus === 'REJECTED';
    if (!awaitingPl && !postApprovalReject) {
      if (payrollStatusCurrent === 'PAYROLL_APPROVED') {
        return res.status(400).json({
          error: 'Application is already approved by Payroll Lead. You can reject it for correction.',
        });
      }
      return res.status(400).json({
        error: 'Application is not awaiting Payroll Lead review.',
      });
    }

    if (decisionStatus === 'REJECTED' && !decisionReason) {
      return res.status(400).json({ error: 'Reason is required when rejecting an application.' });
    }

    if (decisionStatus === 'APPROVED') {
      if (!hasAadhaarNumber(formFull)) {
        return res.status(400).json({ error: AADHAAR_MISSING_ERROR, code: 'AADHAAR_NUMBER_MISSING' });
      }
    }

    const skipStatutory = isNonComplianceClient(ownedPl.client_type);
    const markErrors = [];
    const incorrectFromMarks = [];
    const requiredMarkedFields = REVIEWABLE_JOB_FORM_FIELDS.filter(
      (key) =>
        CORRECTION_EDITABLE_FIELDS.has(key) &&
        hasProvidedReviewValue(formFull[key]) &&
        !(skipStatutory && isStatutoryOnboardingField(key))
    );
    if (decisionStatus === 'APPROVED') {
      for (const key of requiredMarkedFields) {
        const mark = String(fieldMarks[key] ?? '').trim().toLowerCase();
        if (mark !== 'correct' && mark !== 'incorrect') {
          markErrors.push(key);
        } else if (mark === 'incorrect') {
          incorrectFromMarks.push(key);
        }
      }
      if (markErrors.length > 0) {
        return res.status(400).json({
          error: 'Please mark every field before taking action.',
          details: { unmarked_fields: markErrors },
        });
      }
      if (incorrectFromMarks.length > 0) {
        return res.status(400).json({
          error: 'Please verify this field first.',
          details: { incorrect_fields: incorrectFromMarks },
        });
      }
    }

    const now = new Date().toISOString();
    const payrollReason = decisionStatus === 'APPROVED' ? null : decisionReason || null;
    const payrollStatus = decisionStatus === 'APPROVED' ? 'PAYROLL_APPROVED' : 'PAYROLL_REJECTED';
    const cycleNo = await nextPayrollReviewCycle(formFull.id);

    const { error: reviewInsertErr } = await supabaseAdmin.from('job_app_form_payroll_reviews').insert({
      job_app_form_id: formFull.id,
      employee_id: formFull.employee_id,
      client_id: formFull.client_id,
      cycle_no: cycleNo,
      decision_status: decisionStatus,
      rejected_fields: [],
      decision_reason: payrollReason,
      reviewed_by: req.user.id,
      reviewed_at: now,
    });
    if (reviewInsertErr) throw reviewInsertErr;

    const { data: updatedForm, error: upErr } = await supabaseAdmin
      .from('job_app_form')
      .update({
        payroll_review_status: payrollStatus,
        payroll_review_reason: payrollReason,
        payroll_reviewed_by: req.user.id,
        payroll_reviewed_at: now,
        updated_at: now,
      })
      .eq('id', formFull.id)
      .select('*')
      .maybeSingle();
    if (upErr) throw upErr;

    if (decisionStatus === 'REJECTED' || decisionStatus === 'APPROVED') {
      try {
        await notifyEmployeeReviewStatus({
          employee: emp,
          formEmail: formFull.email,
          kind: decisionStatus === 'APPROVED' ? 'BOTH_APPROVED' : 'PL_REJECTED',
          reason: payrollReason,
          employeeId
        });
      } catch (emailErr) {
        console.warn('[review-status-email] PL review notify failed', emailErr?.message || emailErr);
      }
    }

    await logOrgActivityFromReq(req, {
      action: 'PL_REVIEW',
      entityType: 'employee',
      entityId: employeeId,
      clientId: formFull.client_id,
      summary: `PL ${decisionStatus} for employee ${emp?.name || employeeId}`,
      metadata: { decision_status: decisionStatus, payroll_status: payrollStatus }
    });

    return res.json({ form: updatedForm });
  } catch (err) {
    next(err);
  }
});

router.post('/:id/payroll-reset-to-pl', async (req, res, next) => {
  try {
    const employeeId = req.params.id;
    const clientId = String(req.body?.client_id ?? '').trim();
    if (!clientId) {
      return res.status(400).json({ error: 'client_id is required.' });
    }

    const ownedPm = await fetchProgramManagerOwnedClient(req, clientId);
    if (!ownedPm) return res.status(403).json({ error: 'Not authorized for this client' });

    const { data: emp, error: empErr } = await supabaseAdmin
      .from('employees')
      .select('id, client_id')
      .eq('id', employeeId)
      .maybeSingle();
    if (empErr) throw empErr;
    if (!emp || emp.client_id !== clientId) {
      return res.status(404).json({ error: 'Employee not found for this client' });
    }

    const { data: formRow, error: formErr } = await supabaseAdmin
      .from('job_app_form')
      .select('id, employee_id, review_status, payroll_review_status')
      .eq('employee_id', employeeId)
      .maybeSingle();
    if (formErr) throw formErr;
    if (!formRow) {
      return res.status(404).json({ error: 'Application form not found for this employee' });
    }
    if (formRow.review_status !== 'APPROVED') {
      return res.status(400).json({ error: 'Application is not approved by Program Manager.' });
    }
    if (formRow.payroll_review_status !== 'PAYROLL_REJECTED') {
      return res.status(400).json({ error: 'Application was not rejected by Payroll Lead.' });
    }

    const now = new Date().toISOString();
    const { data: updatedForm, error: upErr } = await supabaseAdmin
      .from('job_app_form')
      .update({
        payroll_review_status: 'PENDING_PAYROLL_LEAD',
        payroll_review_reason: null,
        payroll_reviewed_by: null,
        payroll_reviewed_at: null,
        updated_at: now,
      })
      .eq('id', formRow.id)
      .select('*')
      .maybeSingle();
    if (upErr) throw upErr;

    return res.json({ form: updatedForm });
  } catch (err) {
    next(err);
  }
});

router.put('/:id/role-details', async (req, res, next) => {
  try {
    const employeeId = req.params.id;
    const { data: row, error: rowErr } = await supabaseAdmin
      .from('employees')
      .select('id, client_id, onboarding_status')
      .eq('id', employeeId)
      .maybeSingle();
    if (rowErr) throw rowErr;
    if (!row) return res.status(404).json({ error: 'Employee not found' });

    const owned = await fetchOwnedClient(req, row.client_id);
    if (!owned) return res.status(403).json({ error: 'Not authorized for this employee' });
    if (row.onboarding_status !== 'AVAILABLE') {
      return res.status(400).json({ error: 'Only AVAILABLE employees can be role-specified' });
    }

    const designationMap = await fetchClientDesignationMap(row.client_id);
    const wageSettings = await fetchClientWageSettings(row.client_id);
    let validation = validateRoleDetails(req.body || {}, designationMap, {
      zoneDependency: wageSettings.zoneDependency
    });
    if (validation.errors) {
      return res.status(400).json({ error: 'Validation failed', details: validation.errors });
    }
    validation = await resolveRoleDetailsZone(validation);
    if (validation.errors) {
      return res.status(400).json({ error: 'Validation failed', details: validation.errors });
    }

    const minErr = await assertCtcMeetsWageMinimum(
      validation.roleDetails,
      validation.skill_level,
      { cushionType: wageSettings.cushionType, cushionValue: wageSettings.cushionValue }
    );
    if (minErr) {
      return res.status(400).json({ error: minErr, details: [minErr] });
    }

    const { data: updated, error } = await supabaseAdmin
      .from('employees')
      .update({ ...validation.roleDetails, onboarding_status: 'ROLE_ASSIGNED' })
      .eq('id', employeeId)
      .select('*')
      .maybeSingle();
    if (error) throw error;

    await logOrgActivityFromReq(req, {
      action: 'ROLE_DETAILS_SET',
      entityType: 'employee',
      entityId: employeeId,
      clientId: row.client_id,
      summary: `Set role details for employee ${updated?.name || employeeId}`,
      metadata: {
        designation: validation.roleDetails.designation,
        state: validation.roleDetails.state,
        region: validation.roleDetails.region,
        zone: validation.roleDetails.zone,
        skill_level: validation.skill_level,
        pay_type: validation.roleDetails.pay_type
      }
    });

    res.json(updated);
  } catch (err) {
    next(err);
  }
});

function normalizeTenDigitMobile(raw) {
  const digits = String(raw ?? '').replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith(WHATSAPP_COUNTRY_CODE)) return digits.slice(-10);
  return digits;
}

async function resendOnboardingWhatsapp(employee) {
  const to = formatWhatsAppNumber(employee.mobile);
  if (!to) return { status: 'skipped', reason: 'no_mobile' };
  try {
    const result = await invokeSendOnboardingWhatsappEdge({
      recipients: [
        {
          employee_id: employee.id,
          name: String(employee.name ?? '').trim(),
          empid: String(employee.id),
          to
        }
      ]
    });
    const failed = Array.isArray(result?.failed) ? result.failed : [];
    if (failed.length > 0) {
      return { status: 'failed', error: String(failed[0]?.error ?? 'WhatsApp send failed') };
    }
    return { status: 'sent', to };
  } catch (sendErr) {
    return { status: 'failed', error: String(sendErr?.message || 'WhatsApp service unavailable') };
  }
}

router.put('/:id/mobile', async (req, res, next) => {
  try {
    const employeeId = req.params.id;
    const mobile = normalizeTenDigitMobile(req.body?.mobile);
    if (!/^\d{10}$/.test(mobile)) {
      return res.status(400).json({ error: 'Mobile number must be exactly 10 digits.' });
    }

    const { data: row, error: rowErr } = await supabaseAdmin
      .from('employees')
      .select('id, client_id, name, mobile, email, onboarding_initiated')
      .eq('id', employeeId)
      .maybeSingle();
    if (rowErr) throw rowErr;
    if (!row) return res.status(404).json({ error: 'Employee not found' });

    const owned = await fetchOwnedClient(req, row.client_id);
    if (!owned) return res.status(403).json({ error: 'Not authorized for this employee' });
    if (req.user.role !== 'PROGRAM_MANAGER' && req.user.role !== 'SUPER_ADMIN') {
      return res.status(403).json({ error: 'Only a Program Manager or Super Admin can correct mobile numbers.' });
    }

    if (row.mobile === mobile) {
      return res.status(400).json({ error: 'New mobile number is the same as the current one.' });
    }

    const { data: form, error: formErr } = await supabaseAdmin
      .from('job_app_form')
      .select('employee_id, submission_status')
      .eq('employee_id', employeeId)
      .maybeSingle();
    if (formErr) throw formErr;
    const isTestEmployee = isOnboardingTestIdentity(row.mobile, row.email);
    if (!isTestEmployee && String(form?.submission_status ?? '') === 'Submitted') {
      return res.status(409).json({
        error: 'The employee has already submitted the onboarding form; the mobile number can no longer be changed.'
      });
    }

    const { data: clash, error: clashErr } = await supabaseAdmin
      .from('employees')
      .select('id')
      .eq('mobile', mobile)
      .neq('id', employeeId)
      .limit(1);
    if (clashErr) throw clashErr;
    if ((clash ?? []).length > 0) {
      return res.status(409).json({ error: `Mobile "${mobile}" is already used by another employee.` });
    }

    const { data: updated, error: updErr } = await supabaseAdmin
      .from('employees')
      .update({ mobile })
      .eq('id', employeeId)
      .select('*')
      .maybeSingle();
    if (updErr) {
      const conflict = uniqueContactConflictMessage(updErr);
      if (conflict) return res.status(409).json({ error: conflict });
      throw updErr;
    }

    if (form) {
      const { error: formUpdErr } = await supabaseAdmin
        .from('job_app_form')
        .update({ mobile, updated_at: new Date().toISOString() })
        .eq('employee_id', employeeId);
      if (formUpdErr) throw formUpdErr;
    }

    const whatsapp = row.onboarding_initiated
      ? await resendOnboardingWhatsapp(updated)
      : { status: 'not_applicable' };

    if (row.onboarding_initiated) {
      await logWhatsappSendEvents([
        {
          message_type: 'mobile_correction',
          send_kind: 'resend',
          status: whatsapp.status === 'sent' || whatsapp.status === 'failed' || whatsapp.status === 'skipped'
            ? whatsapp.status
            : 'failed',
          recipient_mobile: String(updated?.mobile ?? mobile).trim(),
          recipient_name: String(updated?.name ?? row.name ?? '').trim() || null,
          actor_user_id: req.user?.id ?? null,
          client_id: row.client_id,
          employee_id: employeeId,
          error: whatsapp.error || whatsapp.reason || null
        }
      ]);
    }

    await logOrgActivityFromReq(req, {
      action: 'EMPLOYEE_MOBILE_UPDATED',
      entityType: 'employee',
      entityId: employeeId,
      clientId: row.client_id,
      summary: `Corrected mobile for ${row.name || employeeId}`,
      metadata: {
        old_mobile: row.mobile,
        new_mobile: mobile,
        whatsapp_resend: whatsapp.status
      }
    });

    res.json({ employee: updated, whatsapp });
  } catch (err) {
    next(err);
  }
});

export default router;
