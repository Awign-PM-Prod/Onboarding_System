import { formatIstDate, formatIstDateTime } from './offerLetterStatus';

export const OFFER_EXPIRED_MESSAGE = 'This offer has expired. Please contact your Program Manager.';

/**
 * What the employee's Offer Letter card shows on /onboarding-status.
 * @returns {{ kind: 'hidden'|'sign'|'expired'|'signed', subtitle: string }}
 */
export function offerLetterCardState(letter, now = new Date()) {
  if (!letter) return { kind: 'hidden', subtitle: '' };
  if (letter.status === 'SIGNED') {
    return { kind: 'signed', subtitle: `Signed on ${formatIstDateTime(letter.signed_at)}` };
  }
  const expires = new Date(letter.expires_at).getTime();
  if (letter.status === 'EXPIRED' || !Number.isFinite(expires) || now.getTime() >= expires) {
    return { kind: 'expired', subtitle: OFFER_EXPIRED_MESSAGE };
  }
  return {
    kind: 'sign',
    subtitle: `Sent on ${formatIstDate(letter.sent_at)} · Sign by ${formatIstDateTime(letter.expires_at)}`
  };
}
