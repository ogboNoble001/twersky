const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeTermiiPhone, sendTermiiSms } = require('../src/services/termii');
const impromptuService = require('../src/services/impromptuService');

test('normalizeTermiiPhone formats Nigerian local and +234 numbers', () => {
  assert.equal(normalizeTermiiPhone('+2349150573885'), '2349150573885');
  assert.equal(normalizeTermiiPhone('09150573885'), '2349150573885');
  assert.equal(normalizeTermiiPhone('2349150573885'), '2349150573885');
  assert.equal(normalizeTermiiPhone(''), '');
});

test('sendTermiiSms skips cleanly when apiKey is missing', async () => {
  const res = await sendTermiiSms({ to: '2349150573885', sms: 'TWERSKY|IMP|1|CSC|Hall|123|Test', apiKey: '' });
  assert.deepEqual(res, { skipped: true, reason: 'termii_not_configured' });
});

test('sendTermiiSms posts expected JSON payload with dnd channel', async () => {
  let capturedUrl = null;
  let capturedOpts = null;

  const mockFetch = async (url, opts) => {
    capturedUrl = url;
    capturedOpts = opts;
    return {
      ok: true,
      status: 200,
      json: async () => ({ message_id: 'termii-msg-123' })
    };
  };

  const res = await sendTermiiSms({
    to: '09150573885',
    sms: 'TWERSKY|IMP|1|CSC301|Hall|123|Quiz',
    apiKey: 'test-termii-key',
    from: 'Twersky',
    channel: 'dnd',
    fetchFn: mockFetch
  });

  assert.equal(res.success, true);
  assert.equal(res.messageId, 'termii-msg-123');
  assert.equal(capturedUrl, 'https://api.ng.termii.com/api/sms/send');
  const body = JSON.parse(capturedOpts.body);
  assert.equal(body.to, '2349150573885');
  assert.equal(body.from, 'Twersky');
  assert.equal(body.channel, 'dnd');
  assert.equal(body.type, 'plain');
  assert.equal(body.api_key, 'test-termii-key');
});

test('sendTermiiSms returns failure cleanly on HTTP error', async () => {
  const mockFetch = async () => ({
    ok: false,
    status: 400,
    json: async () => ({ message: 'Insufficient balance' })
  });

  const res = await sendTermiiSms({
    to: '2349150573885',
    sms: 'TWERSKY|IMP|1|CSC301|Hall|123|Quiz',
    apiKey: 'test-termii-key',
    fetchFn: mockFetch
  });

  assert.equal(res.success, false);
  assert.equal(res.error, 'Insufficient balance');
});

test('processEscalations dispatches Stage 3 via Termii at T+5m after push_sent_at', async () => {
  const pushSentAt = new Date('2026-12-06T10:10:00.000Z');
  const nowAfter5m = new Date('2026-12-06T10:15:00.000Z');
  const updatedRows = [];
  const termiiCalls = [];

  const mockDb = {
    from(table) {
      let filterStatus = null;
      return {
        select() { return this; },
        eq(col, val) {
          if (table === 'impromptu_sessions' && col === 'status') filterStatus = val;
          return this;
        },
        lte() { return this; },
        then(resolve) {
          if (table === 'alert_recipients') {
            return resolve({
              data: [{ id: 'rec-1', phone_number: '2349150573885', role: 'receiver', is_active: true, fcm_token: 'tok-1' }],
              error: null
            });
          }
          if (table === 'impromptu_sessions' && filterStatus === 'push_sent_wait_ack') {
            return resolve({
              data: [{
                id: 'sess-1',
                deadline_id: 'dl-1',
                recipient_id: 'rec-1',
                status: 'push_sent_wait_ack',
                push_sent_at: pushSentAt.toISOString(),
                payload_snapshot: {
                  title: 'CSC 301 Quiz',
                  course_code: 'CSC 301',
                  due_at: '2026-12-06T12:00:00.000Z',
                  details: 'Hall of Mercy'
                }
              }],
              error: null
            });
          }
          return resolve({ data: [], error: null });
        },
        update(patch) {
          return {
            eq(col, val) {
              updatedRows.push({ id: val, patch });
              return Promise.resolve({ error: null });
            }
          };
        }
      };
    }
  };

  const esc = await impromptuService.processEscalations({
    now: nowAfter5m,
    supabaseClient: mockDb,
    termiiConfigured: true,
    sendTermiiSmsFn: async (args) => {
      termiiCalls.push(args);
      return { success: true, messageId: 'termii-ok-1' };
    }
  });

  assert.equal(esc.sms_dispatched, 1);
  assert.equal(termiiCalls.length, 1);
  assert.equal(termiiCalls[0].to, '2349150573885');
  assert.ok(termiiCalls[0].sms.startsWith('TWERSKY|IMP|sess-1|'));
  assert.equal(updatedRows[0].patch.status, 'sms_sent');
});
