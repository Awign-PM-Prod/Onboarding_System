/**
 * Offer letter email copy. HTML is the inner body; the send-attendance-email edge function wraps it.
 * Spec: docs/superpowers/specs/2026-12-02-offer-letter-esign-design.md §6.5
 */

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

const P = 'font-size:15px;line-height:1.6;margin:0 0 14px;';

export function buildOfferLetterSentEmail({ employeeName, statusLink }) {
  const name = String(employeeName ?? '').trim();
  const link = String(statusLink ?? '').trim();
  const greeting = name ? `Hi ${escapeHtml(name)},` : 'Hi there,';
  const safeLink = escapeHtml(link);
  const html = `
    <p style="${P}">${greeting}</p>
    <p style="${P}">Congratulations! Your offer letter from Awign is attached to this email.</p>
    <p style="${P}">Please review it and sign it within <strong>24 hours</strong>. Log in with your mobile number to view and e-sign the letter:</p>
    <p style="margin:0 0 18px;">
      <a href="${safeLink}" style="display:inline-block;background:#111827;color:#ffffff;text-decoration:none;padding:10px 16px;border-radius:8px;font-size:14px;font-weight:600;">Review &amp; sign offer letter</a>
    </p>
    <p style="font-size:13px;line-height:1.5;color:#4b5563;margin:0 0 16px;">
      If the button does not work, open this link in your browser:<br />
      <a href="${safeLink}" style="color:#2563eb;word-break:break-all;">${safeLink}</a>
    </p>
    <p style="font-size:14px;line-height:1.6;margin:0;">Thank You.</p>
  `.trim();
  const text = [
    name ? `Hi ${name},` : 'Hi there,',
    '',
    'Congratulations! Your offer letter from Awign is attached to this email.',
    '',
    'Please review it and sign it within 24 hours. Log in with your mobile number to view and e-sign the letter:',
    link,
    '',
    'Thank You.'
  ].join('\n');
  return { subject: 'Your offer letter from Awign', html, text };
}

export function buildOfferLetterSignedEmail({ employeeName }) {
  const name = String(employeeName ?? '').trim();
  const html = `
    <p style="${P}">Hello,</p>
    <p style="${P}">The offer letter for <strong>${escapeHtml(name)}</strong> has been signed electronically.</p>
    <p style="${P}">The signed copy, including the signature audit page, is attached for your records.</p>
    <p style="font-size:14px;line-height:1.6;margin:0;">Thank You.</p>
  `.trim();
  const text = [
    'Hello,',
    '',
    `The offer letter for ${name} has been signed electronically.`,
    'The signed copy, including the signature audit page, is attached for your records.',
    '',
    'Thank You.'
  ].join('\n');
  return { subject: `Offer letter signed — ${name}`, html, text };
}
