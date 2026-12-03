import { describe, expect, it } from 'vitest';
import { canShowOfferLetter, offerLetterBadge, formatIstDate, formatIstDateTime } from './offerLetterStatus';

const approved = { form_review_status: 'APPROVED', form_payroll_review_status: 'PAYROLL_APPROVED', onboarding_status: 'Form Submitted' };
const now = new Date('2026-12-03T10:00:00Z');

describe('canShowOfferLetter', () => {
  it('needs PM and PL approval', () => {
    expect(canShowOfferLetter(approved)).toBe(true);
    expect(canShowOfferLetter({ ...approved, form_payroll_review_status: 'PENDING_PAYROLL_LEAD' })).toBe(false);
    expect(canShowOfferLetter({ ...approved, form_review_status: 'CORRECTION_REQUESTED' })).toBe(false);
  });
  it('hides for exited employees and missing rows', () => {
    expect(canShowOfferLetter({ ...approved, onboarding_status: 'EXITED' })).toBe(false);
    expect(canShowOfferLetter(null)).toBe(false);
  });
});

describe('IST formatting', () => {
  it('formats dates and times in IST', () => {
    expect(formatIstDate('2026-12-03T04:00:00Z')).toBe('03-Dec-2026');
    expect(formatIstDateTime('2026-12-03T10:42:00Z')).toBe('03-Dec-2026 4:12 PM');
    expect(formatIstDate('2026-12-02T19:00:00Z')).toBe('03-Dec-2026');
  });
});

describe('offerLetterBadge', () => {
  it('not sent', () => {
    expect(offerLetterBadge(null, now)).toMatchObject({ label: 'Offer: not sent', tone: 'slate', actions: ['preview'], changedWarning: false });
  });
  it('sent with hours left', () => {
    expect(offerLetterBadge({ status: 'SENT', sent_at: '2026-12-03T04:00:00Z', expires_at: '2026-12-04T04:00:00Z' }, now))
      .toMatchObject({ label: 'Sent · 03-Dec-2026 · expires in 18 h', tone: 'blue', actions: ['view', 'resend'] });
  });
  it('sent with under an hour left', () => {
    expect(offerLetterBadge({ status: 'SENT', sent_at: '2026-12-02T10:30:00Z', expires_at: '2026-12-03T10:30:00Z' }, now).label)
      .toBe('Sent · 02-Dec-2026 · expires in <1 h');
  });
  it('expired by time even if server said SENT', () => {
    expect(offerLetterBadge({ status: 'SENT', sent_at: '2026-12-01T04:00:00Z', expires_at: '2026-12-02T04:00:00Z' }, now))
      .toMatchObject({ label: 'Offer expired', tone: 'amber', actions: ['view', 'resend'] });
    expect(offerLetterBadge({ status: 'EXPIRED', sent_at: '2026-12-01T04:00:00Z', expires_at: '2026-12-02T04:00:00Z' }, now).label).toBe('Offer expired');
  });
  it('signed', () => {
    expect(offerLetterBadge({ status: 'SIGNED', signed_at: '2026-12-03T10:42:00Z' }, now))
      .toMatchObject({ label: 'Signed · 03-Dec-2026 4:12 PM', tone: 'green', actions: ['view', 'resend'] });
  });
  it('flags changed details', () => {
    expect(offerLetterBadge({ status: 'SIGNED', signed_at: '2026-12-03T10:42:00Z', details_changed: true }, now).changedWarning).toBe(true);
  });
});
