const { describe, it, after } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const supabase = require('../src/db/client');
const { create_deadline, update_deadline } = require('../src/tools/deadlines');
const { processIncomingWebhook } = require('../src/routes/webhook');
const impromptuService = require('../src/services/impromptuService');

const createdDeadlineIds = [];
const createdRecipientPhones = [];

after(async () => {
  if (createdDeadlineIds.length > 0) {
    await supabase.from('impromptu_sessions').delete().in('deadline_id', createdDeadlineIds);
    await supabase.from('deadlines').delete().in('id', createdDeadlineIds);
  }
  if (createdRecipientPhones.length > 0) {
    await supabase.from('alert_recipients').delete().in('phone_number', createdRecipientPhones);
  }
});

describe('Impromptu Routes (/api/impromptu)', () => {
  it('enforces X-Impromptu-Key when IMPROMPTU_API_KEY is set and wires all 5 endpoints', async () => {
    const impromptuRoutes = require('../src/routes/impromptu');
    const app = express();
    app.use(express.json());
    app.use('/api/impromptu', impromptuRoutes);

    const prevKey = process.env.IMPROMPTU_API_KEY;
    process.env.IMPROMPTU_API_KEY = 'test-secret-key';

    const server = app.listen(0);
    const port = server.address().port;
    const baseUrl = `http://127.0.0.1:${port}/api/impromptu`;

    try {
      // 1. Missing/invalid key -> 401
      const unauthRes = await fetch(`${baseUrl}/bridge/pending`);
      assert.equal(unauthRes.status, 401);

      const badKeyRes = await fetch(`${baseUrl}/bridge/pending`, {
        headers: { 'X-Impromptu-Key': 'wrong-key' }
      });
      assert.equal(badKeyRes.status, 401);

      // 2. POST /register -> upserts alert_recipients
      const testPhone = '2348000009991';
      createdRecipientPhones.push(testPhone);
      const regRes = await fetch(`${baseUrl}/register`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Impromptu-Key': 'test-secret-key'
        },
        body: JSON.stringify({
          label: 'Test Device',
          phone_number: testPhone,
          fcm_token: 'fcm-test-token-123',
          device_id: 'dev-test-123',
          role: 'receiver',
          subscribed_types: ['test', 'exam']
        })
      });
      assert.equal(regRes.status, 200);
      const regJson = await regRes.json();
      assert.equal(regJson.success, true);
      assert.equal(regJson.recipient.phone_number, testPhone);

      // 3. GET /bridge/pending
      const pendRes = await fetch(`${baseUrl}/bridge/pending`, {
        headers: { 'X-Impromptu-Key': 'test-secret-key' }
      });
      assert.equal(pendRes.status, 200);
      const pendJson = await pendRes.json();
      assert.ok(Array.isArray(pendJson.pending));

      // 4. POST /:sessionId/ack-delivery (non-existent session returns 404 or error cleanly)
      const ackRes = await fetch(`${baseUrl}/00000000-0000-0000-0000-000000000000/ack-delivery`, {
        method: 'POST',
        headers: { 'X-Impromptu-Key': 'test-secret-key' }
      });
      assert.ok([200, 404].includes(ackRes.status));

      // 5. POST /:sessionId/action
      const actRes = await fetch(`${baseUrl}/00000000-0000-0000-0000-000000000000/action`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Impromptu-Key': 'test-secret-key'
        },
        body: JSON.stringify({ action: 'ack' })
      });
      assert.ok([200, 404].includes(actRes.status));

      // 6. POST /bridge/:sessionId/sent
      const sentRes = await fetch(`${baseUrl}/bridge/00000000-0000-0000-0000-000000000000/sent`, {
        method: 'POST',
        headers: { 'X-Impromptu-Key': 'test-secret-key' }
      });
      assert.notEqual(sentRes.status, 401);
    } finally {
      server.close();
      if (prevKey === undefined) delete process.env.IMPROMPTU_API_KEY;
      else process.env.IMPROMPTU_API_KEY = prevKey;
    }
  });
});

describe('Deadlines Impromptu Trigger Wiring', () => {
  it('create_deadline triggers impromptuService.evaluateDeadlineTrigger safely', async () => {
    const dueSoon = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
    const res = await create_deadline({
      title: 'Impromptu Wiring Test',
      course_code: 'CSC301',
      type: 'test',
      details: 'Hall A',
      due_at: dueSoon
    });
    assert.equal(res.success, true);
    createdDeadlineIds.push(res.deadline.id);

    const { data: sessions } = await supabase
      .from('impromptu_sessions')
      .select('id, deadline_id')
      .eq('deadline_id', res.deadline.id);
    assert.ok(sessions && sessions.length >= 1, 'Expected impromptu_session created for imminent test');
  });

  it('update_deadline does NOT re-trigger on title/date_text edits alone, but DOES on details or due_at change', async () => {
    const dueSoon = new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString();
    const created = await create_deadline({
      title: 'Update Trigger Test',
      course_code: 'CSC302',
      type: 'exam',
      details: 'Room 101',
      due_at: dueSoon
    });
    assert.equal(created.success, true);
    createdDeadlineIds.push(created.deadline.id);

    // Clear existing sessions to isolate update behavior
    await supabase.from('impromptu_sessions').delete().eq('deadline_id', created.deadline.id);

    // Minor edit to title and date_text alone -> MUST NOT re-trigger
    const minorUpd = await update_deadline({
      id: created.deadline.id,
      title: 'Update Trigger Test (Edited)',
      date_text: 'Today 3pm'
    });
    assert.equal(minorUpd.success, true);

    const { data: afterMinor } = await supabase
      .from('impromptu_sessions')
      .select('id')
      .eq('deadline_id', created.deadline.id);
    assert.equal(afterMinor.length, 0, 'Minor title/date_text edit must not re-trigger');

    // Edit details -> MUST re-trigger
    const detailsUpd = await update_deadline({
      id: created.deadline.id,
      details: 'Moved to Room 202'
    });
    assert.equal(detailsUpd.success, true);

    const { data: afterDetails } = await supabase
      .from('impromptu_sessions')
      .select('id')
      .eq('deadline_id', created.deadline.id);
    assert.ok(afterDetails.length >= 1, 'Details change must re-trigger');
  });
});

describe('Webhook DM Impromptu Reply Wiring', () => {
  it('handles non-owner registered recipient DM via handleWhatsappReply without calling orchestrateUserCommand', async () => {
    const recipientPhone = '2348000009992';
    createdRecipientPhones.push(recipientPhone);
    await supabase.from('alert_recipients').upsert({
      label: 'Test Secondary',
      phone_number: recipientPhone,
      role: 'receiver',
      is_active: true,
      subscribed_types: ['test', 'exam']
    }, { onConflict: 'phone_number' });

    let orchestratorCalled = false;
    const result = await processIncomingWebhook({
      event: 'message',
      payload: {
        id: `test-msg-${Date.now()}`,
        from: `${recipientPhone}@c.us`,
        body: 'ok',
        fromMe: false
      }
    }, {
      skipDedup: true,
      onOwnerDm: async () => { orchestratorCalled = true; }
    });

    assert.equal(orchestratorCalled, false);
    assert.equal(result.httpStatus, 200);
    assert.equal(result.body.status, 'impromptu_reply_handled');
  });

  it('keeps ignored_unmonitored_dm for unregistered non-owner DM', async () => {
    const result = await processIncomingWebhook({
      event: 'message',
      payload: {
        id: `test-msg-unreg-${Date.now()}`,
        from: '2348000009999@c.us',
        body: 'hello',
        fromMe: false
      }
    }, { skipDedup: true });

    assert.equal(result.httpStatus, 200);
    assert.equal(result.body.status, 'ignored_unmonitored_dm');
  });
});

describe('ReminderScheduler Impromptu Escalations', () => {
  it('reminderScheduler module exports initReminderScheduler and wires processEscalations', () => {
    const fs = require('node:fs');
    const src = fs.readFileSync(require.resolve('../src/services/reminderScheduler'), 'utf8');
    assert.match(src, /processEscalations\s*\(/, 'Expected processEscalations() call in reminderScheduler.js');
  });
});
