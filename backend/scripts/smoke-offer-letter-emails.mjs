import assert from 'node:assert/strict';

process.env.SUPABASE_URL = 'https://example.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-key';

const captured = [];
globalThis.fetch = async (url, init) => {
  captured.push({ url, body: JSON.parse(init.body) });
  return new Response(JSON.stringify({ sent: [{ email: 'a@b.c', id: 'm1' }], failed: [] }), { status: 200 });
};

const { invokeResendEmail, invokeResendEmailBatch } = await import('../src/utils/sendEmail.js');
const { buildOfferLetterSentEmail, buildOfferLetterSignedEmail } = await import('../src/utils/offerLetterEmails.js');

// Attachments pass through to the edge function per recipient
const attachments = [{ filename: 'offer-letter.pdf', content: 'JVBERg==' }];
const res = await invokeResendEmail({ toEmail: 'a@b.c', subject: 's', html: '<p>x</p>', attachments });
assert.equal(res.ok, true);
assert.deepEqual(captured[0].body.recipients[0].attachments, attachments);

// Recipients without attachments are unchanged (no attachments key)
await invokeResendEmailBatch({ subject: 's', recipients: [{ email: 'c@d.e', html: '<p>y</p>' }] });
assert.equal('attachments' in captured[1].body.recipients[0], false);

// Malformed attachments are dropped
await invokeResendEmail({ toEmail: 'a@b.c', subject: 's', html: 'x', attachments: [{ filename: '', content: 'x' }, { filename: 'a.pdf' }] });
assert.equal('attachments' in captured[2].body.recipients[0], false);

// Sent email copy
const sent = buildOfferLetterSentEmail({ employeeName: 'Amit', statusLink: 'https://x/onboarding-status' });
assert.equal(sent.subject, 'Your offer letter from Awign');
assert.ok(sent.html.includes('https://x/onboarding-status'));
assert.ok(sent.html.includes('24 hours'));
assert.ok(sent.text.includes('https://x/onboarding-status'));
assert.ok(sent.text.includes('Amit'));

// Signed email copy
const signed = buildOfferLetterSignedEmail({ employeeName: 'Amit Das' });
assert.equal(signed.subject, 'Offer letter signed — Amit Das');
assert.ok(signed.text.includes('Amit Das'));

// HTML escaping
assert.ok(!buildOfferLetterSentEmail({ employeeName: '<b>x</b>', statusLink: 'https://x' }).html.includes('<b>x</b>'));
assert.ok(!buildOfferLetterSignedEmail({ employeeName: '<i>y</i>' }).html.includes('<i>y</i>'));

console.log('smoke-offer-letter-emails: ok');
