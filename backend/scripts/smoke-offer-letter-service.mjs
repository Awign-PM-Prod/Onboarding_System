import assert from 'node:assert/strict';

// The service imports the Supabase client, which requires env at import time.
process.env.SUPABASE_URL ||= 'https://example.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'service-key';
const { mapOfferLetterDbError, summarizeLetterRow } = await import('../src/services/offerLetterService.js');

// Review Focus 2: concurrent send → 409, not 500
const e = mapOfferLetterDbError({ code: '23505', message: 'duplicate key value violates unique constraint "offer_letters_one_current"' });
assert.equal(e.statusCode, 409);
assert.match(e.message, /just sent by someone else/);
const other = new Error('boom');
assert.equal(mapOfferLetterDbError(other), other);
// A different unique violation is not mislabelled
const otherUnique = { code: '23505', message: 'duplicate key value violates unique constraint "offer_letters_employee_id_version_key"' };
assert.equal(mapOfferLetterDbError(otherUnique).statusCode, 409);

// Summary shape for list/detail responses
const now = new Date('2026-12-03T10:00:00Z');
const row = {
  id: 'L1', status: 'SENT', sent_at: '2026-12-03T04:00:00Z', expires_at: '2026-12-04T04:00:00Z', signed_at: null,
  sent_by_role: 'PAYROLL_LEAD', version: 2, ctc_annual: '254568.00', ctc_source: 'ENTERED',
  change_inputs: { a: 1 }
};
assert.deepEqual(summarizeLetterRow(row, { now, currentInputs: { a: 1 } }), {
  id: 'L1', status: 'SENT', version: 2, sent_at: row.sent_at, expires_at: row.expires_at, signed_at: null,
  sent_by_role: 'PAYROLL_LEAD', ctc_annual: 254568, ctc_source: 'ENTERED', details_changed: false
});
assert.equal(summarizeLetterRow(row, { now: new Date('2026-12-05T00:00:00Z'), currentInputs: { a: 1 } }).status, 'EXPIRED');
assert.equal(summarizeLetterRow(row, { now, currentInputs: { a: 2 } }).details_changed, true);
assert.equal(summarizeLetterRow(null, { now }), null);

// Final fix 2: a stale/concurrent send (current letter changed since the sender looked) → 409
const stale = mapOfferLetterDbError({ code: 'OL001', message: 'offer letter changed' });
assert.equal(stale.statusCode, 409);
assert.match(stale.message, /just sent by someone else/);

// Final fix 1 (second guard): each signing attempt writes its own objects
const { letterObjectPaths } = await import('../src/utils/offerLetterStorage.js');
const a1 = letterObjectPaths('E', 'L', 'a1');
const a2 = letterObjectPaths('E', 'L', 'a2');
assert.equal(a1.pdf, 'E/L/offer-letter.pdf');
assert.notEqual(a1.signedPdf, a2.signedPdf);
assert.notEqual(a1.signature, a2.signature);
assert.ok(a1.signedPdf.startsWith('E/L/') && a1.signedPdf.includes('a1') && a1.signedPdf.endsWith('.pdf'));

console.log('smoke-offer-letter-service: ok');
