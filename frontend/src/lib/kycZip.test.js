import { describe, expect, it } from 'vitest';
import { kycDownloadErrorMessage, kycZipFilename, withDownloadingId, withoutDownloadingId } from './kycZip.js';

describe('kycZipFilename', () => {
  it('prefixes the client name with KYC_', () => {
    expect(kycZipFilename('BLINK COMMERCE PRIVATE LIMITED')).toBe('KYC_BLINK COMMERCE PRIVATE LIMITED.zip');
  });

  it('replaces characters that are not allowed in file names', () => {
    expect(kycZipFilename('A/B: "C"')).toBe('KYC_A-B- -C-.zip');
  });

  it('removes invisible and bidi characters', () => {
    expect(kycZipFilename('Ac\u202Eme\u200B')).toBe('KYC_Acme.zip');
  });

  it('falls back when the client name is empty', () => {
    expect(kycZipFilename('  ')).toBe('KYC_client.zip');
    expect(kycZipFilename(null)).toBe('KYC_client.zip');
  });
});

describe('kycDownloadErrorMessage', () => {
  it('explains an interrupted download instead of a raw network error', () => {
    expect(kycDownloadErrorMessage(new TypeError('Failed to fetch'))).toBe(
      'The KYC download was interrupted before it finished. Please try again.'
    );
  });

  it('keeps server messages such as "No PL-approved employees"', () => {
    expect(kycDownloadErrorMessage(new Error('No PL-approved employees for this client.'))).toBe(
      'No PL-approved employees for this client.'
    );
  });

  it('falls back to a generic message', () => {
    expect(kycDownloadErrorMessage(null)).toBe('Could not download KYC documents.');
  });
});

describe('downloading ids (one spinner per row)', () => {
  it('finishing one download keeps the other row spinning', () => {
    let ids = [];
    ids = withDownloadingId(ids, 'A');
    ids = withDownloadingId(ids, 'B');
    ids = withoutDownloadingId(ids, 'A');
    expect(ids).toEqual(['B']);
  });

  it('does not add the same row twice', () => {
    expect(withDownloadingId(['A'], 'A')).toEqual(['A']);
  });
});
