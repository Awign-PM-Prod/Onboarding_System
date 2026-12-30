import { describe, expect, it } from 'vitest';
import {
  COMMUNICATION_CHANNELS,
  recipientContact,
  typeOptionsForChannel
} from './communicationTracker.js';

describe('communication tracker', () => {
  it('keeps email types on the email channel', () => {
    expect(typeOptionsForChannel('email').map((o) => o.value)).toEqual([
      '',
      'onboarding',
      'staff_invite',
      'offer_letter',
      'offer_letter_signed'
    ]);
  });

  it('keeps whatsapp types on the whatsapp channel', () => {
    expect(typeOptionsForChannel('whatsapp').map((o) => o.value)).toEqual([
      '',
      'onboarding',
      'mobile_correction'
    ]);
  });

  it('shows email on the email channel and mobile on the whatsapp channel', () => {
    expect(recipientContact('email', { recipient_email: 'a@x.com', recipient_mobile: '9999999999' })).toBe(
      'a@x.com'
    );
    expect(
      recipientContact('whatsapp', { recipient_email: 'a@x.com', recipient_mobile: '9999999999' })
    ).toBe('9999999999');
  });

  it('uses a two-way channel toggle', () => {
    expect(COMMUNICATION_CHANNELS.map((c) => c.value)).toEqual(['email', 'whatsapp']);
  });
});
