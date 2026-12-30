export const COMMUNICATION_CHANNELS = [
  { value: 'email', label: 'Email' },
  { value: 'whatsapp', label: 'WhatsApp' }
];

const EMAIL_TYPE_OPTIONS = [
  { value: '', label: 'All types' },
  { value: 'onboarding', label: 'Onboarding' },
  { value: 'staff_invite', label: 'Staff invite' },
  { value: 'offer_letter', label: 'Offer letter' },
  { value: 'offer_letter_signed', label: 'Offer letter signed' }
];

const WHATSAPP_TYPE_OPTIONS = [
  { value: '', label: 'All types' },
  { value: 'onboarding', label: 'Onboarding' },
  { value: 'mobile_correction', label: 'Mobile correction' }
];

export function typeOptionsForChannel(channel) {
  return channel === 'whatsapp' ? WHATSAPP_TYPE_OPTIONS : EMAIL_TYPE_OPTIONS;
}

export function recipientContact(channel, row) {
  if (channel === 'whatsapp') return String(row?.recipient_mobile ?? '').trim();
  return String(row?.recipient_email ?? '').trim();
}
