import { describe, expect, it } from 'vitest';
import { offerLetterCardState } from './offerLetterCard';

const sent = { status: 'SENT', sent_at: '2026-12-02T09:40:00Z', expires_at: '2026-12-03T09:40:00Z' };

describe('offerLetterCardState', () => {
  it('hidden until a letter is sent', () => {
    expect(offerLetterCardState(null, new Date('2026-12-02T10:00:00Z'))).toEqual({ kind: 'hidden', subtitle: '' });
  });
  it('sign while within 24 hours', () => {
    expect(offerLetterCardState(sent, new Date('2026-12-02T10:00:00Z'))).toEqual({
      kind: 'sign',
      subtitle: 'Sent on 02-Dec-2026 · Sign by 03-Dec-2026 3:10 PM'
    });
  });
  it('expired at or after the deadline', () => {
    const expired = { kind: 'expired', subtitle: 'This offer has expired. Please contact your Program Manager.' };
    expect(offerLetterCardState(sent, new Date('2026-12-03T09:40:00Z'))).toEqual(expired);
    expect(offerLetterCardState({ ...sent, status: 'EXPIRED' }, new Date('2026-12-02T10:00:00Z'))).toEqual(expired);
  });
  it('signed', () => {
    expect(offerLetterCardState({ ...sent, status: 'SIGNED', signed_at: '2026-12-03T10:42:00Z' }, new Date('2026-12-05T00:00:00Z')))
      .toEqual({ kind: 'signed', subtitle: 'Signed on 03-Dec-2026 4:12 PM' });
  });
});
