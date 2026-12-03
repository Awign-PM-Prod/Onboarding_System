/** Offer letter status for PM / PL employee tables. Times are shown in IST. */

function parts(value, withTime) {
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  const opts = { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric' };
  if (withTime) Object.assign(opts, { hour: 'numeric', minute: '2-digit', hour12: true });
  return Object.fromEntries(new Intl.DateTimeFormat('en-GB', opts).formatToParts(d).map((p) => [p.type, p.value]));
}

/** 03-Dec-2026 */
export function formatIstDate(value) {
  const p = parts(value, false);
  return p ? `${p.day}-${p.month}-${p.year}` : '';
}

/** 03-Dec-2026 4:12 PM */
export function formatIstDateTime(value) {
  const p = parts(value, true);
  if (!p) return '';
  return `${p.day}-${p.month}-${p.year} ${Number(p.hour)}:${p.minute} ${String(p.dayPeriod).toUpperCase()}`;
}

/** Offer letter actions appear only after both PM and PL approved, and never for exited employees. */
export function canShowOfferLetter(row) {
  if (!row) return false;
  const pm = String(row.form_review_status ?? '').trim().toUpperCase();
  const pl = String(row.form_payroll_review_status ?? '').trim().toUpperCase();
  const exited = String(row.onboarding_status ?? '').trim().toUpperCase() === 'EXITED';
  return pm === 'APPROVED' && pl === 'PAYROLL_APPROVED' && !exited;
}

/**
 * @returns {{ label: string, tone: 'slate'|'blue'|'amber'|'green', actions: Array<'preview'|'view'|'resend'>, changedWarning: boolean }}
 */
export function offerLetterBadge(summary, now = new Date()) {
  if (!summary) return { label: 'Offer: not sent', tone: 'slate', actions: ['preview'], changedWarning: false };
  const changedWarning = summary.details_changed === true;
  if (summary.status === 'SIGNED') {
    return { label: `Signed · ${formatIstDateTime(summary.signed_at)}`, tone: 'green', actions: ['view', 'resend'], changedWarning };
  }
  const expiresMs = new Date(summary.expires_at).getTime();
  const remainingMs = expiresMs - now.getTime();
  if (summary.status === 'EXPIRED' || !Number.isFinite(remainingMs) || remainingMs <= 0) {
    return { label: 'Offer expired', tone: 'amber', actions: ['view', 'resend'], changedWarning };
  }
  const hours = Math.floor(remainingMs / 3_600_000);
  const left = hours >= 1 ? `${hours} h` : '<1 h';
  return {
    label: `Sent · ${formatIstDate(summary.sent_at)} · expires in ${left}`,
    tone: 'blue',
    actions: ['view', 'resend'],
    changedWarning
  };
}
