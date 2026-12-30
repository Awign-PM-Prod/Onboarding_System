import { supabaseAdmin } from '../supabase.js';

const MESSAGE_TYPES = new Set(['onboarding', 'mobile_correction']);
const SEND_KINDS = new Set(['send', 'resend']);
const STATUSES = new Set(['sent', 'failed', 'skipped']);
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

export function normalizeWhatsappSendEvent(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const message_type = String(raw.message_type ?? '').trim();
  const send_kind = String(raw.send_kind ?? '').trim();
  const status = String(raw.status ?? '').trim();
  if (!MESSAGE_TYPES.has(message_type) || !SEND_KINDS.has(send_kind) || !STATUSES.has(status)) {
    return null;
  }
  return {
    message_type,
    send_kind,
    status,
    recipient_mobile: String(raw.recipient_mobile ?? '').trim(),
    recipient_name: raw.recipient_name != null ? String(raw.recipient_name).trim() || null : null,
    actor_user_id: raw.actor_user_id || null,
    client_id: raw.client_id || null,
    employee_id: raw.employee_id || null,
    error: raw.error != null ? String(raw.error).trim() || null : null,
    meta: raw.meta && typeof raw.meta === 'object' ? raw.meta : null
  };
}

export async function logWhatsappSendEvents(rows) {
  const list = (Array.isArray(rows) ? rows : []).map(normalizeWhatsappSendEvent).filter(Boolean);
  if (list.length === 0) return;
  try {
    const { error } = await supabaseAdmin.from('whatsapp_send_events').insert(list);
    if (error) {
      console.warn('[whatsapp_send_events] insert failed', error.message || error);
    }
  } catch (err) {
    console.warn('[whatsapp_send_events] insert failed', err?.message || err);
  }
}

export function parseWhatsappTrackerFilters(query = {}) {
  const fromRaw = String(query.from ?? '').trim();
  const toRaw = String(query.to ?? '').trim();
  const messageType = String(query.message_type ?? query.mail_type ?? '').trim() || null;
  const sendKind = String(query.send_kind ?? '').trim() || null;
  const status = String(query.status ?? '').trim() || null;

  if (fromRaw && !ISO_DAY.test(fromRaw)) return { error: 'from must be YYYY-MM-DD.' };
  if (toRaw && !ISO_DAY.test(toRaw)) return { error: 'to must be YYYY-MM-DD.' };
  if (fromRaw && toRaw && fromRaw > toRaw) return { error: 'from must be on or before to.' };
  if (messageType && !MESSAGE_TYPES.has(messageType)) {
    return { error: 'message_type must be onboarding or mobile_correction.' };
  }
  if (sendKind && !SEND_KINDS.has(sendKind)) return { error: 'send_kind must be send or resend.' };
  if (status && !STATUSES.has(status)) return { error: 'status must be sent, failed, or skipped.' };

  return { fromRaw, toRaw, messageType, sendKind, status };
}

export function applyWhatsappTrackerFilters(query, { fromRaw, toRaw, messageType, sendKind, status }) {
  let q = query;
  if (messageType) q = q.eq('message_type', messageType);
  if (sendKind) q = q.eq('send_kind', sendKind);
  if (status) q = q.eq('status', status);
  if (fromRaw) q = q.gte('created_at', `${fromRaw}T00:00:00.000Z`);
  if (toRaw) q = q.lte('created_at', `${toRaw}T23:59:59.999Z`);
  return q;
}

function emptyTypeStats() {
  return { total: 0, send: 0, resend: 0 };
}

export function summarizeWhatsappTrackerStats(rows) {
  const by_type = {
    onboarding: emptyTypeStats(),
    mobile_correction: emptyTypeStats()
  };
  const by_status = { sent: 0, failed: 0, skipped: 0 };
  let total = 0;
  let send = 0;
  let resend = 0;

  for (const row of rows ?? []) {
    total += 1;
    if (row.send_kind === 'send') send += 1;
    else if (row.send_kind === 'resend') resend += 1;
    if (by_status[row.status] != null) by_status[row.status] += 1;
    const typeBucket = by_type[row.message_type];
    if (typeBucket) {
      typeBucket.total += 1;
      if (row.send_kind === 'send') typeBucket.send += 1;
      else if (row.send_kind === 'resend') typeBucket.resend += 1;
    }
  }

  return { total, send, resend, by_type, by_status };
}
