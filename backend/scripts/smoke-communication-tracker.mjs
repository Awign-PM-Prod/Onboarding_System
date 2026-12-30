import assert from 'node:assert/strict';
import {
  normalizeWhatsappSendEvent,
  parseWhatsappTrackerFilters,
  summarizeWhatsappTrackerStats
} from '../src/utils/whatsappSendEvents.js';

function check(name, fn) {
  fn();
  console.log(`ok - ${name}`);
}

check('normalizeWhatsappSendEvent: accepts onboarding send', () => {
  assert.deepEqual(
    normalizeWhatsappSendEvent({
      message_type: 'onboarding',
      send_kind: 'send',
      status: 'sent',
      recipient_mobile: ' 9999999999 ',
      recipient_name: ' Ada ',
      employee_id: 'emp-1'
    }),
    {
      message_type: 'onboarding',
      send_kind: 'send',
      status: 'sent',
      recipient_mobile: '9999999999',
      recipient_name: 'Ada',
      actor_user_id: null,
      client_id: null,
      employee_id: 'emp-1',
      error: null,
      meta: null
    }
  );
});

check('normalizeWhatsappSendEvent: rejects email-only types', () => {
  assert.equal(
    normalizeWhatsappSendEvent({
      message_type: 'staff_invite',
      send_kind: 'send',
      status: 'sent',
      recipient_mobile: '9999999999'
    }),
    null
  );
});

check('parseWhatsappTrackerFilters: allows whatsapp types only', () => {
  assert.equal(parseWhatsappTrackerFilters({ message_type: 'offer_letter' }).error.includes('message_type'), true);
  assert.equal(parseWhatsappTrackerFilters({ message_type: 'mobile_correction' }).messageType, 'mobile_correction');
});

check('summarizeWhatsappTrackerStats: counts send, resend and types', () => {
  const stats = summarizeWhatsappTrackerStats([
    { message_type: 'onboarding', send_kind: 'send', status: 'sent' },
    { message_type: 'onboarding', send_kind: 'resend', status: 'failed' },
    { message_type: 'mobile_correction', send_kind: 'resend', status: 'skipped' }
  ]);
  assert.equal(stats.total, 3);
  assert.equal(stats.send, 1);
  assert.equal(stats.resend, 2);
  assert.equal(stats.by_type.onboarding.total, 2);
  assert.equal(stats.by_type.mobile_correction.resend, 1);
  assert.equal(stats.by_status.failed, 1);
});
