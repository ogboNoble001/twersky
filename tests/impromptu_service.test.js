require('dotenv').config();
const { test, describe, after } = require('node:test');
const assert = require('node:assert/strict');
const supabase = require('../src/db/client');
const fcm = require('../src/services/fcm');
const impromptuService = require('../src/services/impromptuService');

const createdDeadlineIds = [];
const createdRecipientIds = [];

async function createTestDeadline(overrides = {}) {
  const now = new Date();
  const defaultDue = new Date(now.getTime() + 4 * 60 * 60 * 1000).toISOString();
  const payload = {
    title: 'CSC 301 Impromptu Test',
    course_code: 'CSC 301',
    type: 'test',
    details: 'Bring calculator to LT1',
    due_at: defaultDue,
    deadline_timestamp: defaultDue,
    date_text: 'in 4 hours',
    status: 'active',
    confidence: 'confirmed',
    metadata: { venue: 'LT1' },
    ...overrides
  };

  const { data, error } = await supabase
    .from('deadlines')
    .insert(payload)
    .select('*')
    .single();

  if (error) throw new Error(`Failed to insert test deadline: ${error.message}`);
  createdDeadlineIds.push(data.id);
  return data;
}

async function createTestRecipient(overrides = {}) {
  const uniqueSuffix = `${Date.now()}${Math.floor(Math.random() * 10000)}`;
  const payload = {
    label: `Test Receiver ${uniqueSuffix}`,
    phone_number: `234800${uniqueSuffix.slice(-7)}`,
    fcm_token: `fcm-token-${uniqueSuffix}`,
    device_id: `device-${uniqueSuffix}`,
    role: 'receiver',
    subscribed_types: ['test', 'exam'],
    is_active: true,
    ...overrides
  };

  const { data, error } = await supabase
    .from('alert_recipients')
    .insert(payload)
    .select('*')
    .single();

  if (error) throw new Error(`Failed to insert test recipient: ${error.message}`);
  createdRecipientIds.push(data.id);
  return data;
}

after(async () => {
  if (createdDeadlineIds.length > 0) {
    await supabase.from('impromptu_sessions').delete().in('deadline_id', createdDeadlineIds);
    await supabase.from('deadlines').delete().in('id', createdDeadlineIds);
  }
  if (createdRecipientIds.length > 0) {
    await supabase.from('impromptu_sessions').delete().in('recipient_id', createdRecipientIds);
    await supabase.from('alert_recipients').delete().in('id', createdRecipientIds);
  }
});

describe('fcm service', () => {
  test('sendDataPush returns skipped cleanly when FIREBASE_SERVICE_ACCOUNT_JSON is unset', async () => {
    const prev = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
    delete process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
    try {
      const res = await fcm.sendDataPush({
        fcmToken: 'dummy-token',
        data: { session_id: 'abc' },
        priority: 'high'
      });
      assert.equal(res.skipped, true);
      assert.equal(res.reason, 'fcm_not_configured');
    } finally {
      if (prev !== undefined) process.env.FIREBASE_SERVICE_ACCOUNT_JSON = prev;
    }
  });
});

describe('impromptuService window & formatting', () => {
  test('isWithinImpromptuWindow enforces type, status, and 0 <= due_at - now <= 12h', () => {
    const now = new Date('2026-12-05T10:00:00.000Z');
    const in6h = new Date(now.getTime() + 6 * 3600 * 1000).toISOString();
    const in12h = new Date(now.getTime() + 12 * 3600 * 1000).toISOString();
    const in13h = new Date(now.getTime() + 13 * 3600 * 1000).toISOString();
    const past1m = new Date(now.getTime() - 60 * 1000).toISOString();

    assert.equal(impromptuService.isWithinImpromptuWindow({ type: 'test', status: 'active', due_at: in6h }, now), true);
    assert.equal(impromptuService.isWithinImpromptuWindow({ type: 'exam', status: 'pending', due_at: in12h }, now), true);
    assert.equal(impromptuService.isWithinImpromptuWindow({ type: 'test', status: 'active', due_at: past1m }, now), false);
    assert.equal(impromptuService.isWithinImpromptuWindow({ type: 'test', status: 'active', due_at: in13h }, now), false);

    for (const nonExamType of ['assignment', 'report', 'lab', 'other']) {
      assert.equal(
        impromptuService.isWithinImpromptuWindow({ type: nonExamType, status: 'active', due_at: in6h }, now),
        false
      );
    }

    assert.equal(impromptuService.isWithinImpromptuWindow({ type: 'test', status: 'done', due_at: in6h }, now), false);
  });

  test('formatCompactSms produces TWERSKY|IMP|<id>|<course>|<venue>|<epoch>|<summary> <= 160 chars', () => {
    const sms = impromptuService.formatCompactSms({
      id: '11111111-2222-3333-4444-555555555555',
      payload_snapshot: {
        course_code: 'CSC 301',
        venue: 'Main Auditorium Hall',
        due_at: '2026-12-05T14:00:00.000Z',
        title: 'Very long impromptu test title that keeps going on and on with extra details about chapters 1 through 12 and calculator requirements'
      }
    });

    assert.ok(sms.startsWith('TWERSKY|IMP|11111111-2222-3333-4444-555555555555|CSC 301|Main Auditorium Hall|'));
    assert.ok(sms.length <= 160, `Expected <= 160 chars, got ${sms.length}`);
    const parts = sms.split('|');
    assert.equal(parts.length, 7);
  });
});

describe('impromptuService 3-stage escalation & reply flows', () => {
  test('evaluateDeadlineTrigger ignores out-of-window, non-test/exam, and minor title/date_text updates', async () => {
    const now = new Date('2026-12-05T10:00:00.000Z');
    const recipient = await createTestRecipient();
    const sentMessages = [];
    const mockSend = async (chatId, text) => {
      sentMessages.push({ chatId, text });
      return { key: { id: 'wamid-mock-1' } };
    };

    const assignmentDeadline = await createTestDeadline({
      type: 'assignment',
      due_at: new Date(now.getTime() + 2 * 3600 * 1000).toISOString()
    });
    const resAssign = await impromptuService.evaluateDeadlineTrigger(
      { deadline: assignmentDeadline, isNew: true, dueAtChanged: false, detailsChanged: false },
      { now, sendTextMessageFn: mockSend }
    );
    assert.equal(resAssign.triggered, 0);

    const farTest = await createTestDeadline({
      type: 'test',
      due_at: new Date(now.getTime() + 20 * 3600 * 1000).toISOString()
    });
    const resFar = await impromptuService.evaluateDeadlineTrigger(
      { deadline: farTest, isNew: true, dueAtChanged: false, detailsChanged: false },
      { now, sendTextMessageFn: mockSend }
    );
    assert.equal(resFar.triggered, 0);

    const pastTest = await createTestDeadline({
      type: 'exam',
      due_at: new Date(now.getTime() - 10 * 60000).toISOString()
    });
    const resPast = await impromptuService.evaluateDeadlineTrigger(
      { deadline: pastTest, isNew: true, dueAtChanged: false, detailsChanged: false },
      { now, sendTextMessageFn: mockSend }
    );
    assert.equal(resPast.triggered, 0);

    const validTest = await createTestDeadline({
      type: 'test',
      due_at: new Date(now.getTime() + 3 * 3600 * 1000).toISOString()
    });
    const resValid = await impromptuService.evaluateDeadlineTrigger(
      { deadline: validTest, isNew: true, dueAtChanged: false, detailsChanged: false },
      { now, sendTextMessageFn: mockSend }
    );
    assert.ok(resValid.triggered >= 1);
    const mySession = resValid.sessions.find(s => s.recipient_id === recipient.id);
    assert.ok(mySession, 'Should create session for test recipient');
    assert.equal(mySession.status, 'whatsapp_wait');
    assert.equal(mySession.whatsapp_message_id, 'wamid-mock-1');
    assert.ok(
      sentMessages.some(m => m.text.includes('If you do not reply within 10 minutes, I will send an alarm reminder through the Twersky app.')),
      'Stage 1 WhatsApp alert must include explicit 10-minute warning'
    );

    await impromptuService.recordAction(mySession.id, { action: 'seen_explicitly' });

    const resMinorEdit = await impromptuService.evaluateDeadlineTrigger(
      {
        deadline: { ...validTest, title: 'Updated minor title', date_text: 'today afternoon' },
        isNew: false,
        dueAtChanged: false,
        detailsChanged: false
      },
      { now, sendTextMessageFn: mockSend }
    );
    assert.equal(resMinorEdit.triggered, 0);
  });

  test('Stage 2 (T+10m) -> FCM push, ackDelivery prevents Stage 3, and Stage 3 (T+30m) -> SMS bridge', async () => {
    const t0 = new Date('2026-12-05T10:00:00.000Z');
    const receiverA = await createTestRecipient({ label: 'Receiver A' });
    const receiverB = await createTestRecipient({ label: 'Receiver B' });
    const bridge = await createTestRecipient({
      label: 'SMS Bridge',
      role: 'sms_bridge',
      fcm_token: 'bridge-fcm-token-123'
    });

    const deadline = await createTestDeadline({
      type: 'exam',
      due_at: new Date(t0.getTime() + 5 * 3600 * 1000).toISOString()
    });

    const mockSendWa = async () => ({ key: { id: `wa-${Math.random()}` } });
    const triggerRes = await impromptuService.evaluateDeadlineTrigger(
      { deadline, isNew: true, dueAtChanged: false, detailsChanged: false },
      { now: t0, sendTextMessageFn: mockSendWa }
    );

    const sessionA = triggerRes.sessions.find(s => s.recipient_id === receiverA.id);
    const sessionB = triggerRes.sessions.find(s => s.recipient_id === receiverB.id);
    assert.ok(sessionA && sessionB);

    const pushCalls = [];
    const mockSendPush = async (payload) => {
      pushCalls.push(payload);
      return { success: true, messageId: 'fcm-1' };
    };

    // At T+9m: should NOT escalate yet
    const t9 = new Date(t0.getTime() + 9 * 60000);
    const esc9 = await impromptuService.processEscalations({ now: t9, sendPushFn: mockSendPush });
    assert.equal(esc9.pushes_sent, 0);
    assert.equal(esc9.sms_dispatched, 0);

    // At T+10m: both A and B escalate to push_sent_wait_ack
    const t10 = new Date(t0.getTime() + 10 * 60000);
    const esc10 = await impromptuService.processEscalations({ now: t10, sendPushFn: mockSendPush });
    assert.ok(esc10.pushes_sent >= 2);
    assert.ok(pushCalls.some(p => p.fcmToken === receiverA.fcm_token));
    assert.ok(pushCalls.some(p => p.fcmToken === receiverB.fcm_token));

    // Receiver A acks delivery before T+30m
    const ackedA = await impromptuService.ackDelivery(sessionA.id);
    assert.equal(ackedA.status, 'push_acked');
    assert.ok(ackedA.push_acked_at);

    // At T+30m (+20m after push_sent_at): only B dispatches SMS via bridge; A is NOT dispatched
    pushCalls.length = 0;
    const t30 = new Date(t0.getTime() + 30 * 60000);
    const esc30 = await impromptuService.processEscalations({ now: t30, sendPushFn: mockSendPush });
    assert.ok(esc30.sms_dispatched >= 1);
    assert.ok(pushCalls.some(p => p.fcmToken === bridge.fcm_token && p.data?.session_id === sessionB.id));
    assert.ok(!pushCalls.some(p => p.data?.session_id === sessionA.id), 'Acked session A must not dispatch SMS');

    const { data: bRow } = await supabase.from('impromptu_sessions').select('*').eq('id', sessionB.id).single();
    assert.equal(bRow.status, 'sms_sent');
    assert.ok(bRow.sms_sent_at);
  });

  test('recordAction handles snoozed, evasion_detected, cancelled_by_user, and seen_explicitly', async () => {
    const t0 = new Date('2026-12-05T10:00:00.000Z');
    const receiver = await createTestRecipient();
    const deadline = await createTestDeadline({
      type: 'test',
      due_at: new Date(t0.getTime() + 4 * 3600 * 1000).toISOString()
    });

    const res = await impromptuService.evaluateDeadlineTrigger(
      { deadline, isNew: true },
      { now: t0, sendTextMessageFn: async () => ({ key: { id: 'wa-act-1' } }) }
    );
    const session = res.sessions.find(s => s.recipient_id === receiver.id);

    const evaded = await impromptuService.recordAction(session.id, { action: 'evasion_detected' });
    assert.equal(evaded.evasion_count, 1);
    assert.equal(evaded.resolved_at, null);

    const snoozed = await impromptuService.recordAction(session.id, { action: 'snoozed', snooze_minutes: 7 });
    assert.equal(snoozed.status, 'snoozed');
    assert.ok(snoozed.snooze_until);

    const cancelled = await impromptuService.recordAction(session.id, { action: 'cancelled_by_user' });
    assert.equal(cancelled.status, 'cancelled_by_user');
    assert.ok(cancelled.resolved_at);
  });

  test('handleWhatsappReply closes only on explicit keyword or matching quotedMessageId, ignores casual DMs', async () => {
    const t0 = new Date('2026-12-05T10:00:00.000Z');
    const receiver = await createTestRecipient({ phone_number: '2348099988776' });
    const deadline = await createTestDeadline({
      type: 'test',
      due_at: new Date(t0.getTime() + 3 * 3600 * 1000).toISOString()
    });

    const res = await impromptuService.evaluateDeadlineTrigger(
      { deadline, isNew: true },
      { now: t0, sendTextMessageFn: async () => ({ key: { id: 'wamid-reply-test-1' } }) }
    );
    const session = res.sessions.find(s => s.recipient_id === receiver.id);
    assert.ok(session);

    // Casual DM must NOT close
    const casual = await impromptuService.handleWhatsappReply({
      senderPhone: '2348099988776@c.us',
      body: 'how are you',
      quotedMessageId: null
    });
    assert.equal(casual.matched, false);
    assert.equal(casual.closed_count, 0);

    // Explicit keyword closes
    const explicit = await impromptuService.handleWhatsappReply({
      senderPhone: '2348099988776@c.us',
      body: 'got it',
      quotedMessageId: null
    });
    assert.equal(explicit.matched, true);
    assert.ok(explicit.closed_count >= 1);

    // Second test for quotedMessageId match
    const deadline2 = await createTestDeadline({
      type: 'exam',
      due_at: new Date(t0.getTime() + 3 * 3600 * 1000).toISOString()
    });
    const res2 = await impromptuService.evaluateDeadlineTrigger(
      { deadline: deadline2, isNew: true },
      { now: t0, sendTextMessageFn: async () => ({ key: { id: 'wamid-quote-match-2' } }) }
    );
    const session2 = res2.sessions.find(s => s.recipient_id === receiver.id);
    assert.ok(session2);

    const quotedReply = await impromptuService.handleWhatsappReply({
      senderPhone: '2348099988776@c.us',
      body: 'thanks',
      quotedMessageId: 'wamid-quote-match-2'
    });
    assert.equal(quotedReply.matched, true);
    assert.equal(quotedReply.closed_count, 1);
  });

  test('getPendingSmsDispatches and markSmsDispatched work for polling SMS bridge', async () => {
    const t0 = new Date('2026-12-05T10:00:00.000Z');
    const receiver = await createTestRecipient();
    const deadline = await createTestDeadline({
      type: 'exam',
      due_at: new Date(t0.getTime() + 3 * 3600 * 1000).toISOString()
    });

    const res = await impromptuService.evaluateDeadlineTrigger(
      { deadline, isNew: true },
      { now: t0, sendTextMessageFn: async () => ({ key: { id: 'wamid-poll-1' } }) }
    );
    const session = res.sessions.find(s => s.recipient_id === receiver.id);

    // Move to push_sent_wait_ack at T+10m
    await impromptuService.processEscalations({
      now: new Date(t0.getTime() + 10 * 60000),
      sendPushFn: async () => ({ success: true })
    });

    const pendingAt30 = await impromptuService.getPendingSmsDispatches({
      now: new Date(t0.getTime() + 30 * 60000)
    });
    const found = pendingAt30.find(p => p.id === session.id);
    assert.ok(found, 'Session should appear in getPendingSmsDispatches at T+30m');
    assert.ok(found.sms_body.startsWith('TWERSKY|IMP|'));

    const dispatched = await impromptuService.markSmsDispatched(session.id);
    assert.equal(dispatched.status, 'sms_sent');
    assert.ok(dispatched.sms_sent_at);
  });

  test('Stage 3 leaves push_sent_wait_ack when bridge push fails/skips, and evasion_detected preserves Stage 3 eligibility', async () => {
    const t0 = new Date('2026-12-05T10:00:00.000Z');
    const receiver = await createTestRecipient();
    const bridge = await createTestRecipient({
      label: 'Flaky Bridge',
      role: 'sms_bridge',
      fcm_token: 'flaky-bridge-token'
    });
    const deadline = await createTestDeadline({
      type: 'test',
      due_at: new Date(t0.getTime() + 4 * 3600 * 1000).toISOString()
    });

    const res = await impromptuService.evaluateDeadlineTrigger(
      { deadline, isNew: true },
      { now: t0, sendTextMessageFn: async () => ({ key: { id: 'wa-fix-1' } }) }
    );
    const session = res.sessions.find(s => s.recipient_id === receiver.id);

    // Move to push_sent_wait_ack at T+10m
    await impromptuService.processEscalations({
      now: new Date(t0.getTime() + 10 * 60000),
      sendPushFn: async () => ({ success: true })
    });

    // Evasion detected while in push_sent_wait_ack must keep status = push_sent_wait_ack
    const evaded = await impromptuService.recordAction(session.id, { action: 'evasion_detected' });
    assert.equal(evaded.evasion_count, 1);
    assert.equal(evaded.status, 'push_sent_wait_ack');

    // At T+30m, if all bridge pushes return skipped/error, status must stay push_sent_wait_ack
    const t30 = new Date(t0.getTime() + 30 * 60000);
    const failedEsc = await impromptuService.processEscalations({
      now: t30,
      sendPushFn: async () => ({ skipped: true, reason: 'fcm_not_configured' })
    });
    assert.equal(failedEsc.sms_dispatched, 0);

    const { data: stillWaiting } = await supabase
      .from('impromptu_sessions')
      .select('*')
      .eq('id', session.id)
      .single();
    assert.equal(stillWaiting.status, 'push_sent_wait_ack');

    // Polling still sees it as pending
    const pending = await impromptuService.getPendingSmsDispatches({ now: t30 });
    assert.ok(pending.some(p => p.id === session.id));

    // Once bridge push succeeds, Stage 3 transitions it to sms_sent
    const okEsc = await impromptuService.processEscalations({
      now: t30,
      sendPushFn: async ({ fcmToken }) => (fcmToken === bridge.fcm_token ? { success: true } : { skipped: true })
    });
    assert.ok(okEsc.sms_dispatched >= 1);

    const { data: sentRow } = await supabase
      .from('impromptu_sessions')
      .select('*')
      .eq('id', session.id)
      .single();
    assert.equal(sentRow.status, 'sms_sent');
  });
});
